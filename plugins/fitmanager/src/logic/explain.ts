// "Why it does not fit", module browser deltas and the polite summary after an edit.
// Every engine call that nobody waits for goes through the idle queue at priority 'idle'.
import type { EngineClient, EngineFit, Evaluation, ItemRow, SkillInput, SlotGroup, Violation } from '../engine/types.js';
import { statsFromEvaluation } from './compare.js';
import { decimal1, formatNumber } from './format.js';
import type { IdleQueue } from './idle.js';
import { levelText } from './skillbadges.js';
import { t } from './strings.js';

type ResourceCode = 'cpu' | 'pg' | 'calibration';
const RESOURCE_CODES: readonly string[] = ['cpu', 'pg', 'calibration'];
const DASH = (): string => t('fm.ed.22.unavailable');

/** "+0.9 %", "−1.6 %", "±0.0 %" (zero at one decimal), "–" when there is no base. */
export function signedPercent(pct: number | null): string {
  if (pct === null) return DASH();
  const r = Math.round(Math.abs(pct) * 10) / 10;
  if (r === 0) return '±0.0 %';
  return `${pct > 0 ? '+' : '−'}${decimal1(r)} %`;
}

const pctChange = (from: number | undefined, to: number | undefined): number | null =>
  from === undefined || to === undefined || from === 0 ? null : ((to - from) / from) * 100;
const round2 = (n: number): number => Math.round(n * 100) / 100;
/** Texts with a unit that may be empty (Calibration has none) must not leave a dangling space. */
const tidy = (s: string, unit: string): string => (unit === '' ? s.replace(/ {2}/g, ' ').replace(/ \.$/, '.') : s);

/** A task whose signal is aborted by the time it reaches the front of the queue never calls the engine. */
const idleEval = (engine: EngineClient, queue: IdleQueue, fit: EngineFit, skills: SkillInput, signal?: AbortSignal): Promise<Evaluation> =>
  queue.run(() => (signal?.aborted ? Promise.reject(new Error('superseded')) : engine.evaluate(fit, skills, undefined, 'idle')), 'idle');
const alive = (signal?: AbortSignal): void => { if (signal?.aborted) throw new Error('superseded'); };

// ------------------------------------------------------------------ why it does not fit

export interface WhyModel {
  resource: ResourceCode; resourceLabel: string; unit: string; over: number; overText: string;
  consumers: Array<{ typeId: number; name: string; amount: number; share: number; shareText: string }>;
  checking: boolean; checkingText: string | null;
  changes: Array<{ from: string; to: string; saved: number; dps: number | null; ehp: number | null; text: string }>;
  none: boolean; noneText: string | null;
  /** Under a character (kind `levels`): the skills that lift the resource, from `validate` with `options.train`; empty before the engine answered and for allV and allZero. */
  train: Array<{ skill: string; level: number; gain: number; text: string }>;
}

export async function explainResource(
  deps: { engine: EngineClient; queue: IdleQueue; skills: SkillInput; signal?: AbortSignal }, fit: EngineFit, violation: Violation, perModule?: Evaluation['perModule'],
): Promise<{ initial: WhyModel; done: Promise<WhyModel> }> {
  const { engine, queue, skills, signal } = deps;
  const code = violation.code;
  if (!RESOURCE_CODES.includes(code) || !violation.use) throw new Error(`explain: ${code} is not a resource violation`);
  const resource = code as ResourceCode;
  const use = violation.use;
  const resourceLabel = t(`fm.res.${resource}`);
  const unit = t(`fm.un.${resource}`);
  const over = round2(use.used - use.capacity);

  // The engine's violation lists only its few heaviest single modules (three), so seven launchers of 37 tf each can fall behind three extenders of 45 to 120 tf and
  // the table would leave out the biggest consumer (56 % of the total). The evaluation's per-module loads are every consumer; the violation's list is the fallback
  // (calibration has no per-module load there).
  const loads = resource === 'cpu' || resource === 'pg' ? (perModule ?? []).map((m) => ({ typeId: m.typeId, amount: m[resource] })).filter((m) => m.amount > 0).sort((a, b) => b.amount - a.amount) : [];
  const consumerList = loads.length > 0 ? loads : violation.consumers ?? [];
  const consumerIds = new Set((violation.consumers ?? []).map((c) => c.typeId));     // the single changes are tried on the engine's heaviest modules, as before
  const shownIds = new Set(consumerList.map((c) => c.typeId));
  const fitIds = fit.modules.map((m) => m.typeId);
  const info = await engine.itemInfo([...new Set([...consumerIds, ...shownIds, ...fitIds])]);
  const nameOf = (typeId: number): string => info.get(typeId)?.name ?? String(typeId);

  const initial: WhyModel = {
    resource, resourceLabel, unit, over, overText: tidy(t('fm.ed.21.over', { resource: resourceLabel, over: formatNumber(over), unit }), unit),
    consumers: consumerList.map((c) => {
      const share = use.used === 0 ? 0 : c.amount / use.used;
      return { typeId: c.typeId, name: nameOf(c.typeId), amount: c.amount, share, shareText: `${Math.round(share * 100)} %` };
    }),
    checking: true, checkingText: t('fm.ed.21.checking'), changes: [], none: false, noneText: null, train: [],
  };

  /** Train lines: only under a character; a failed call leaves the rest of the panel. */
  const trainLines = async (): Promise<WhyModel['train']> => {
    if (skills.kind !== 'levels') return [];
    try {
      const r = await queue.run(() => (signal?.aborted ? Promise.reject(new Error('superseded')) : engine.validate(fit, skills, 'idle', { train: true })), 'idle');
      const lines = r.violations.find((x) => x.code === code)?.train ?? [];
      if (lines.length === 0) return [];
      const names = await engine.itemInfo([...new Set(lines.map((l) => l.skillTypeId))]);
      return lines.map((l) => {
        const skill = names.get(l.skillTypeId)?.name ?? String(l.skillTypeId);
        return { skill, level: l.level, gain: l.gain, text: tidy(t('fm.ed.21.train', { skill, level: levelText(l.level), resource: resourceLabel, gain: formatNumber(round2(l.gain)), unit }), unit) };
      });
    } catch { return []; }
  };

  const done = (async (): Promise<WhyModel> => {
    const trainP = trainLines();
    const base = await idleEval(engine, queue, fit, skills, signal);
    const baseStats = statsFromEvaluation(base);
    const withinCapacity = (ev: Evaluation): boolean => ev.resources[resource].used <= ev.resources[resource].capacity;
    const costOf = (r: ItemRow): number => (resource === 'calibration' ? r.calibration ?? 0 : r[resource]);

    // one module per consumer type: removing it, or swapping in a lighter variant of its group
    const tries: Array<{ fromId: number; toId: number | null; toName: string; fit: EngineFit }> = [];
    for (const typeId of consumerIds) {
      const mods = fit.modules.filter((m) => m.typeId === typeId);
      const target = mods[0];
      const own = info.get(typeId);
      if (!target || !own) continue;
      const without = fit.modules.filter((m) => m !== target);
      tries.push({ fromId: typeId, toId: null, toName: t('fm.ed.21.emptySlot'), fit: { ...fit, modules: without } });
      if (!own.slot) continue;
      alive(signal);
      const rows: ItemRow[] = [];   // the host caps one page at 200: follow the cursor
      for (let cursor: string | undefined, page = 0; page < 20; page++) {
        const got = await engine.searchItems({ slot: own.slot, fitsHull: fit.hullTypeId, limit: 200, ...(cursor !== undefined ? { cursor } : {}) });
        alive(signal);
        rows.push(...got.items);
        cursor = got.cursor;
        if (cursor === undefined) break;
      }
      const found = { items: rows };
      const current = found.items.find((r) => r.typeId === typeId);
      const consumer = (violation.consumers ?? []).find((c) => c.typeId === typeId);
      const currentCost = current ? costOf(current) : (consumer?.amount ?? 0) / mods.length;
      for (const row of found.items) {
        if (row.typeId === typeId || row.group !== own.group || costOf(row) >= currentCost) continue;
        tries.push({ fromId: typeId, toId: row.typeId, toName: row.name, fit: { ...fit, modules: fit.modules.map((m) => (m === target ? { ...m, typeId: row.typeId } : m)) } });
      }
    }

    const evaluated = await Promise.all(tries.map(async (c) => ({ c, ev: await idleEval(engine, queue, c.fit, skills, signal) })));
    const changes = evaluated.filter(({ ev }) => withinCapacity(ev)).map(({ c, ev }) => {
      const s = statsFromEvaluation(ev);
      const dps = pctChange(baseStats.dps, s.dps);
      const ehp = pctChange(baseStats.ehp, s.ehp);
      const saved = round2(use.used - ev.resources[resource].used);
      const from = nameOf(c.fromId);
      const to = c.toName;
      const text = tidy(t('fm.ed.21.change', { from, to, resource: resourceLabel, saved: formatNumber(saved), unit, d: signedPercent(dps), e: signedPercent(ehp) }), unit);
      return { from, to, saved, dps, ehp, text };
    });
    const key = (n: number | null): number => n ?? -Infinity;
    changes.sort((a, b) => key(b.dps) - key(a.dps) || key(b.ehp) - key(a.ehp) || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
    const best = changes.slice(0, 5);
    return {
      ...initial, changes: best, checking: false, checkingText: null, train: await trainP,
      none: best.length === 0, noneText: best.length === 0 ? t('fm.ed.21.none', { resource: resourceLabel }) : null,
    };
  })();
  return { initial, done };
}

// ------------------------------------------------------------------ module browser deltas

export interface DeltaRow {
  typeId: number; name: string; cpu: number; pg: number; state: 'computing' | 'ready' | 'unavailable' | 'full';
  dDps: number | null; dEhp: number | null; note: string | null;
}
interface Stats { dps?: number; ehp?: number }
interface BaseEntry extends Stats { capacity: Record<string, number> }

/** Results by fit and skill source; share one cache between tables so a reopened drawer costs no engine call. */
export interface DeltaCache { base: Map<string, BaseEntry>; evals: Map<string, Stats> }
export function createDeltaCache(): DeltaCache { return { base: new Map(), evals: new Map() }; }

/** A synchronous key of everything the engine reads (the engine's own hash is asynchronous, and a cached row must be ready at once). */
function fitKey(fit: EngineFit, skillSource: string): string {
  const mods = [...fit.modules].sort((a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : (a.index ?? -1) - (b.index ?? -1)))
    .map((m) => [m.group, m.index, m.typeId, m.chargeTypeId ?? 0, m.state, m.mutated ? 1 : 0]);
  return JSON.stringify([skillSource, fit.hullTypeId, mods, fit.drones, fit.cargo, fit.implants]);
}

export interface DeltaTable {
  request(fit: EngineFit, selected: { group: SlotGroup; index: number } | null, candidates: ItemRow[], signal?: AbortSignal): { rows: DeltaRow[]; done: Promise<DeltaRow[]> };
}

export function createDeltaTable(deps: { engine: EngineClient; queue: IdleQueue; skills: SkillInput; skillSource: string; cache?: DeltaCache }): DeltaTable {
  const { engine, queue, skills, skillSource } = deps;
  const cache = deps.cache ?? createDeltaCache();

  return {
    request(fit, selected, candidates, signal) {
      const blank = (c: ItemRow, state: DeltaRow['state'], note: string | null = null): DeltaRow =>
        ({ typeId: c.typeId, name: c.name, cpu: c.cpu, pg: c.pg, state, dDps: null, dEhp: null, note });
      if (engine.state() === 'stopped') {
        const rows = candidates.map((c) => blank(c, 'unavailable'));
        return { rows, done: Promise.resolve(rows) };
      }
      const baseKey = fitKey(fit, skillSource);

      /** the fit with the candidate placed, or null when its group has no free slot (capacity from the open fit's evaluation) */
      const place = (c: ItemRow, base: BaseEntry): EngineFit | null => {
        const group = c.slot;
        if (!group) return null;
        const mod = { group, typeId: c.typeId, state: 'online' as const };
        if (selected && selected.group === group) {
          const kept = fit.modules.filter((m) => !(m.group === group && m.index === selected.index));
          return { ...fit, modules: [...kept, { ...mod, index: selected.index }] };
        }
        const taken = new Set(fit.modules.filter((m) => m.group === group).map((m) => m.index));
        let free = -1;
        for (let i = 0; i < (base.capacity[group] ?? 0); i++) if (!taken.has(i)) { free = i; break; }
        return free < 0 ? null : { ...fit, modules: [...fit.modules, { ...mod, index: free }] };
      };
      const ready = (c: ItemRow, base: BaseEntry, s: Stats): DeltaRow =>
        ({ ...blank(c, 'ready'), dDps: pctChange(base.dps, s.dps), dEhp: pctChange(base.ehp, s.ehp) });

      /** a row settled without the engine: full, or cached; otherwise null */
      const settle = (c: ItemRow, base: BaseEntry): DeltaRow | null => {
        if (!c.slot) return blank(c, 'unavailable');
        const placed = place(c, base);
        if (!placed) return blank(c, 'full', t('fm.ed.16', { slot: c.slot }));
        const hit = cache.evals.get(fitKey(placed, skillSource));
        return hit ? ready(c, base, hit) : null;
      };

      const cachedBase = cache.base.get(baseKey);
      const rows = candidates.map((c) => (cachedBase && settle(c, cachedBase)) || blank(c, 'computing'));

      const done = (async (): Promise<DeltaRow[]> => {
        let base = cachedBase;
        if (!base) {
          try {
            const ev = await idleEval(engine, queue, fit, skills, signal);
            const slots = ev.resources.slots;
            base = { ...statsFromEvaluation(ev), capacity: Object.fromEntries(Object.entries(slots).map(([g, u]) => [g, u.capacity])) };
            cache.base.set(baseKey, base);
          } catch { return candidates.map((c) => blank(c, 'unavailable')); }
        }
        const b = base;
        return Promise.all(candidates.map(async (c, i): Promise<DeltaRow> => {
          if (rows[i]!.state !== 'computing') return rows[i]!;
          const settled = settle(c, b);
          if (settled) return settled;
          const placed = place(c, b)!;
          try {
            const s = statsFromEvaluation(await idleEval(engine, queue, placed, skills, signal));
            cache.evals.set(fitKey(placed, skillSource), s);
            return ready(c, b, s);
          } catch { return blank(c, 'unavailable'); }
        }));
      })();
      return { rows, done };
    },
  };
}

/** "…" while computing, "–" when unavailable, full or without a value, else the signed percentage. */
export function deltaText(row: DeltaRow, col: 'dps' | 'ehp'): string {
  if (row.state === 'computing') return t('fm.ed.22.computing');
  const v = col === 'dps' ? row.dDps : row.dEhp;
  return row.state !== 'ready' || v === null ? DASH() : signedPercent(v);
}

/** dps and ehp descending, cpu and name ascending; rows that are not ready last (except by name); ties by name; a new array. */
export function sortDeltas(rows: DeltaRow[], by: 'dps' | 'ehp' | 'cpu' | 'name'): DeltaRow[] {
  const byName = (a: DeltaRow, b: DeltaRow): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const val = (r: DeltaRow): number => (by === 'dps' ? -(r.dDps ?? -Infinity) : by === 'ehp' ? -(r.dEhp ?? -Infinity) : r.cpu);
  return [...rows].sort((a, b) => {
    if (by === 'name') return byName(a, b);
    const la = a.state === 'ready' ? 0 : 1; const lb = b.state === 'ready' ? 0 : 1;
    if (la !== lb) return la - lb;
    const x = val(a); const y = val(b);
    return (x === y ? 0 : x < y ? -1 : 1) || byName(a, b);
  });
}

// ------------------------------------------------------------------ polite summary

/** The one polite live-region line after an edit: "CPU 412 of 450, DPS 512, does not fit: powergrid". */
export function editSummary(ev: Evaluation): string {
  const base = t('fm.ed.sum', { used: formatNumber(ev.resources.cpu.used), capacity: formatNumber(ev.resources.cpu.capacity), dps: formatNumber(Math.round(statsFromEvaluation(ev).dps ?? 0)) });
  const label = (code: Violation['code']): string => (code === 'cpu' || code === 'pg' || code === 'calibration' || code === 'turrets' || code === 'launchers' || code === 'slots'
    || code === 'droneBandwidth' || code === 'droneBay' ? t(`fm.res.${code}`) : t('fm.res.other')).toLowerCase();
  const what = [...new Set(ev.violations.filter((v) => v.severity === 'hard').map((v) => label(v.code)))];
  return what.length === 0 ? base : t('fm.ed.sum.nofit', { summary: base, what: what.join(', ') });
}
