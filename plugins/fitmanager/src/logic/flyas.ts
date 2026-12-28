// Fly as: one fit shown as All skills V, All skills 0 and every granted character, one badge and four numbers per pilot.
// PRIVACY: skills, implants and every per-pilot result live in PAGE MEMORY ONLY, in this module's maps. Nothing here reaches the store, `storage`, a log or a
// message; the cache is keyed by the fit's hash and the pilot and dropped at the page end. The chosen pilot is page memory too (never in ui:v1).
// Two kinds of object: the SESSION (one per page: the chosen pilot, the result cache, the engine) and the STRIPS (the editor's and the library's: each shows its own fit).
import type { EngineClient, EngineFit, Evaluation, FitCanUse, FitSkillReq, SkillInput } from '../engine/types.js';
import type { LibraryRow } from './model.js';
import type { CharacterRef, SkillSource, SourceChoice } from './skillsource.js';
import { faceOf } from './skillsource.js';
import { implantKey } from './implantchoice.js';
import { flyResult, type FlyBadge } from './skillbadges.js';
import { trainingListOrOwn } from './trainlist.js';
import { formatNumber, plural } from './format.js';
import { t } from './strings.js';

export type PilotKey = string;
export const ALL_V: PilotKey = 'allV';
export const ALL_ZERO: PilotKey = 'allZero';
const charKey = (id: number): PilotKey => `c${id}`;
const charId = (key: PilotKey): number | null => (key.startsWith('c') ? Number(key.slice(1)) : null);
const choiceOf = (key: PilotKey): SourceChoice => (key === ALL_V ? { kind: 'allV' } : key === ALL_ZERO ? { kind: 'allZero' } : { kind: 'character', characterId: charId(key)! });

/** One resource cell: the share of the capacity in percent (null without capacity); `over`: above 100 (the view adds the glyph and the word "over"). */
export interface Cell { pct: number | null; over: boolean }
/** `can`, `temporary` (an expert system), `doesNotFit`, `cannot`: the order of the badge (Cannot fly, Does not fit, Can fly: temporary, Can fly). */
export type FlyKind = 'can' | 'temporary' | 'doesNotFit' | 'cannot';
export interface PilotResult { kind: FlyKind; badge: FlyBadge; dps: string; ehp: string; cpu: Cell; pg: Cell; missing: number }
/** `ready`: a result. `computing`: Checking. `reading`: Reading skills. `unavailable`: the engine stopped or failed. `notAllowed`, `reauth`, `error` (`notRead` chip). `idle`: not read yet and the strip is closed. */
export type RowState = 'ready' | 'computing' | 'reading' | 'unavailable' | 'notAllowed' | 'reauth' | 'error' | 'idle';
/** A state word on a row (Not allowed, Re-authorise, Not read): the icon is the view's glyph for the tone. */
export interface RowChip { text: string; tone: 'warn' | 'bad'; icon: 'blocked' | 'warn' | 'bad' }
export interface PilotRow {
  key: PilotKey; kind: 'allV' | 'allZero' | 'character'; label: string; face: string;
  /** The line under the name: "as of {time}", or "Reading skills…" while `state` is `reading`. */
  asOf: string | null;
  state: RowState; result: PilotResult | null; chip: RowChip | null;
  /** Enter, Space or a click shows the fit as this pilot. */
  selectable: boolean;
  /** The pilot the rail shows for this fit (the chosen one, else the one Skills names). */
  shown: boolean;
  /** `result` is the last one of this pilot (an earlier fit or earlier skills) while the new one is computing: the views dim it instead of showing "…" or "–". */
  stale?: boolean;
}

const dash = (): string => t('fm.fa.7.dash');
const num = (o: unknown, key: string): string => {
  const v = (o as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === 'number' ? formatNumber(v) : dash();
};
function cellOf(u: { used: number; capacity: number }): Cell {
  if (!(u.capacity > 0)) return { pct: null, over: false };
  const pct = Math.round((u.used / u.capacity) * 100);
  return { pct, over: pct > 100 };
}

export interface FlyAsDeps {
  engine: Pick<EngineClient, 'state' | 'onState' | 'hash' | 'evaluate' | 'canUse' | 'requiredSkills' | 'info'>;
  source: SkillSource;
  formatTime(ms: number): string;
  /** The granted characters in the order of characters.list(). */
  characters(): readonly CharacterRef[];
  /** The plugin API has no characters-changed event, so the picker re-reads the list when it opens. The caller updates what `characters()` returns. */
  refreshCharacters?(): Promise<void>;
}

export interface Summary { k: number; n: number; text: string }
/** One column of Compare all: a character with a result, from the strip's cache. The evaluation is page memory like the result; nothing here is stored. */
export interface FlyColumn { key: PilotKey; label: string; face: string; /** The column label: "{name} · as of {time}". */ sub: string; result: PilotResult; evaluation: Evaluation }
/** A line under the rows. */
export interface StripMessage { id: 'FA-7' | 'FA-8' | 'FA-9' | 'FA-10'; tone: 'warn' | 'bad'; role: 'status' | 'alert'; text: string; action: { label: string; run(): void } | null }
export interface FlyStrip {
  /** The fit this strip shows (the open fit, or the library's focused fit); null shows nothing. A changed fit recomputes the shown pilot first. */
  setFit(fit: EngineFit | null, id?: string | null): void;
  fit(): EngineFit | null;
  /** False while there is nothing to show: no fit, or no engine. */
  available(): boolean;
  open(): boolean;
  setOpen(open: boolean): void;
  /** The rows in strip order (before the filter). */
  rows(): PilotRow[];
  /** From ten granted characters the strip has a filter field and the chip "Can fly only". */
  filtering(): boolean;
  filter(): string;
  setFilter(text: string): void;
  canFlyOnly(): boolean;
  setCanFlyOnly(on: boolean): void;
  /** The filter and the chip are cleared ("Clear filter"). */
  clearFilter(): void;
  /** The rows the list shows: `rows()` narrowed by the filter text (a part of the label, any case) and by Can fly only. Without `filtering()` all of them. */
  visibleRows(): PilotRow[];
  /** The pilot the rail shows for this fit, or null (What if has no row). */
  shown(): PilotRow | null;
  /** Every character that has a result for the shown fit, in strip order, from the cache (nothing is evaluated again). */
  comparison(): FlyColumn[];
  /** "{k} of {n} characters can fly it": k counts Can fly and Can fly: temporary, n the characters that have results; null when n is 0. */
  summary(): Summary | null;
  /** True while the numbers of the shown pilot include implants (the choice or the pilot's own clone): the strip carries Estimated for them too. */
  shownHasImplants(): boolean;
  /** The lines under the rows: the engine stopped, reading skills not allowed, a token without the scope, a read that failed. */
  messages(): StripMessage[];
  /** Resolves when every started computation has ended. */
  settled(): Promise<void>;
  onChange(fn: () => void): () => void;
  /** The screen-reader line of this strip ("Checking {n} pilots.", "Still showing {label}."); the session's lines are `FlyAs.live()`, said by the rail. */
  live(): string;
  destroy(): void;
}
/** What the rail says while a pilot is chosen. `label` is the pilot's plain name; the rail header shows `SkillSource.label()` (with its "as of" time) with the chip. */
export interface RailNote { label: string; chip: string; line: string; sr: string; /** The Skills label of the line, for the "with {implants}" wording of the rail. */ source: string }
export interface FlyAs {
  strip(): FlyStrip;
  /** The chosen pilot: it stays from fit to fit until Reset, ends with a removed or no longer granted pilot and with the page. Null follows Skills. */
  chosen(): PilotKey | null;
  /** Shows the open fits as this pilot. False when that pilot cannot be computed (a character whose skills are not held). Writes nothing: not the fit, not the Skills choice. */
  choose(key: PilotKey): boolean;
  /** Back to the Skills choice. */
  reset(): void;
  /** The numbers behind the cached results changed (the damage pattern of the EHP): drops them and computes the shown strips again. */
  invalidate(): void;
  /** The rail's pilot chip and line, or null when no pilot is chosen. */
  note(): RailNote | null;
  /**
   * `fits:<character>`: whether this character can fly the fit (Can fly or Can fly: temporary, the badge order), from the same cache the strips read;
   * a fit not cached is evaluated once at idle priority and cached. `null`: it cannot tell (not a granted character, skills not held, the engine not ready, a failed call).
   */
  canFly(fit: EngineFit, characterId: number): Promise<boolean | null>;
  /** Re-checks the chosen pilot against the granted characters. The page calls it when the characters change. */
  check(): void;
  /** The latest polite line of the session ("Showing {label}." and the roster changes). */
  live(): string;
  onChange(fn: () => void): () => void;
  /** Page start: everything held is dropped. */
  start(): void;
  /** Page end: everything held is dropped. */
  stop(): void;
}

interface Pilot { key: PilotKey; kind: PilotRow['kind']; label: string; id: number | null }
const MAX_CACHE = 600;
/** The number of granted characters from which the filter and the Can fly only chip appear. */
export const FILTER_FROM = 10;
/** The list is windowed from this many rows. */
export const WINDOW_FROM = 40;
/** The height of a pilot row in the list (CSS: min-height 40 plus the 1 px line): the windowed list reserves this much per row it does not mount. */
export const ROW_PX = 41;

/** The rows to mount of a windowed list: a screen and a margin around the scroll position, plus the focused row. `total` below WINDOW_FROM mounts all. */
export function windowOf(a: { total: number; scrollTop: number; viewport: number; focusIndex?: number }): { indices: number[]; before: number; after: number } {
  if (a.total < WINDOW_FROM) return { indices: Array.from({ length: a.total }, (_, i) => i), before: 0, after: 0 };
  const first = Math.max(0, Math.floor(a.scrollTop / ROW_PX) - 10);
  const end = Math.min(a.total, first + Math.ceil(a.viewport / ROW_PX) + 20);
  const indices: number[] = [];
  for (let i = first; i < end; i++) indices.push(i);
  const f = a.focusIndex;
  const extra = f !== undefined && f >= 0 && f < a.total && (f < first || f >= end) ? f : null;
  return { indices: extra === null ? indices : extra < first ? [extra, ...indices] : [...indices, extra], before: first * ROW_PX, after: (a.total - end) * ROW_PX };
}

export function createFlyAs(deps: FlyAsDeps): FlyAs {
  const { engine, source } = deps;
  const cache = new Map<string, PilotResult>();                       // `${fit hash}|${pilot id}` -> result; page memory only
  const lastOf = new Map<PilotKey, { fitId: string | null; result: PilotResult }>();   // the latest result of each pilot, with the fit it was for: shown dimmed while the next one of the SAME fit computes (never one fit's verdict on another)
  const evals = new Map<string, Evaluation>();                        // the same keys -> the evaluation behind the result (Compare all); page memory only
  const required = new Map<string, FitSkillReq | null>();             // fit hash -> merged requirement closure (for "Can fly: temporary")
  const strips = new Set<StripImpl>();

  const pilots = (): Pilot[] => [
    { key: ALL_V, kind: 'allV', label: t('fm.ed.9.allV'), id: null },
    { key: ALL_ZERO, kind: 'allZero', label: t('fm.ed.9.allZero'), id: null },
    ...deps.characters().map((c): Pilot => ({ key: charKey(c.id), kind: 'character', label: c.name, id: c.id })),
  ];
  /**
   * The cache id of a pilot: a character's carries the time of the snapshot, so a new read computes again. Every pilot's carries the implants of its input as the
   * sorted type ids, never their count (two different sets of six are two results), so a new implant choice or a new clone computes again.
   */
  function pilotId(p: Pilot, withChoice = true): string | null {
    const input = withChoice ? source.inputFor(choiceOf(p.key)) : source.baseInputFor(choiceOf(p.key));
    if (input === null) return null;
    const imp = implantKey(input.implants ?? []);
    if (p.id === null) return imp === '' ? p.key : `${p.key}/${imp}`;
    const snap = source.snapshot(p.id);
    return snap === null ? null : `${p.key}@${snap.asOf}/${imp}`;
  }

  const typeIds = (fit: EngineFit): number[] => [...new Set([fit.hullTypeId, ...fit.modules.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId])), ...fit.drones.map((d) => d.typeId)])];

  async function hashOf(fit: EngineFit): Promise<string> {
    try { return (await engine.hash(fit, 'now')).hash; } catch { return JSON.stringify(fit); }
  }
  function remember(key: string, c: { result: PilotResult; ev: Evaluation }, pilot?: PilotKey, fitId: string | null = null): void {
    cache.set(key, c.result); evals.set(key, c.ev);
    if (pilot !== undefined) lastOf.set(pilot, { fitId, result: c.result });
    while (cache.size > MAX_CACHE) { const old = cache.keys().next().value as string; cache.delete(old); evals.delete(old); }
  }

  /** The requirement closure of the fit's types, merged: needed only for pilots with an expert-system skill. */
  async function requiredOf(hash: string, ids: number[]): Promise<FitSkillReq | null> {
    if (required.has(hash)) return required.get(hash) ?? null;
    let merged: FitSkillReq | null = null;
    try {
      const r = await engine.requiredSkills(ids, 'idle');
      const all = new Map<number, number>(); const direct = new Map<number, number>();
      const fold = (into: Map<number, number>, list: ReadonlyArray<readonly [number, number]>): void => { for (const [id, lv] of list) into.set(id, Math.max(into.get(id) ?? 0, lv)); };
      for (const item of r.items) { fold(all, item.all); fold(direct, item.direct); }
      const listOf = (m: Map<number, number>): FitSkillReq['all'] => [...m].map(([id, lv]) => [id, lv as 0 | 1 | 2 | 3 | 4 | 5] as [number, never]) as FitSkillReq['all'];
      merged = { typeId: ids[0] ?? 0, direct: listOf(direct) as FitSkillReq['direct'], all: listOf(all) };
    } catch { merged = null; }
    required.set(hash, merged);
    return merged;
  }

  /** One pilot's result for one fit: evaluate (numbers and violations) and canUse (the skills of the hull, modules, charges and drones). */
  async function compute(fit: EngineFit, hash: string, ids: number[], p: Pilot, input: SkillInput, prio: 'now' | 'idle'): Promise<{ result: PilotResult; ev: Evaluation }> {
    const [ev, cu] = await Promise.all([engine.evaluate(fit, input, undefined, prio), engine.canUse(input, ids, prio)]);
    const missing = new Map<number, { typeId: number; needs: FitCanUse['missing'][number]['needs']; has: FitCanUse['missing'][number]['has'] }>();
    for (const item of cu.items) for (const m of item.missing) { const was = missing.get(m.typeId); if (was === undefined || m.needs > was.needs) missing.set(m.typeId, m); }
    const ok = cu.items.every((i) => i.ok);
    // canUse names only the own skills; the user sees the training list (data rule withPrereqs), so the count is the list.
    const use: FitCanUse = { typeId: fit.hullTypeId, ok, missing: await trainingListOrOwn(engine, input, [...missing.values()], prio) };
    const temporary = p.id === null ? [] : source.snapshot(p.id)?.temporary ?? [];
    const req = use.ok && temporary.length > 0 ? await requiredOf(hash, ids) : null;
    const fly = flyResult(use, { ...(req === null ? {} : { required: req }), temporary, nameOf: String });
    const kind: FlyKind = fly.kind === 'cannot' ? 'cannot' : ev.violations.length > 0 ? 'doesNotFit' : fly.kind === 'temporary' ? 'temporary' : 'can';
    const badge: FlyBadge = kind === 'doesNotFit' ? { tone: 'bad', icon: '×', text: t('fm.bd.doesNotFit') } : fly.badge;
    return { ev, result: { kind, badge, dps: num(ev.stats.dps, 'total'), ehp: num(ev.stats.tank, 'ehp'), cpu: cellOf(ev.resources.cpu), pg: cellOf(ev.resources.pg), missing: use.missing.length } };
  }

  let chosenKey: PilotKey | null = null;                              // page memory; never stored
  let sessionLive = '';
  const sessionListeners = new Set<() => void>();
  const emitSession = (): void => { for (const f of [...sessionListeners]) f(); for (const s of [...strips]) s.changed(); };
  const pilotLabel = (key: PilotKey): string => (key === ALL_V ? t('fm.ed.9.allV') : key === ALL_ZERO ? t('fm.ed.9.allZero') : deps.characters().find((c) => charKey(c.id) === key)?.name ?? '');
  /** A character that is no longer granted (or whose skills can no longer be read) ends the choice, with one polite line. */
  function check(): void {
    if (chosenKey === null) return;
    const id = charId(chosenKey);
    if (id === null) return;
    if (deps.characters().some((c) => c.id === id) && source.access() === 'granted') return;
    chosenKey = null; source.setShown(null);
    sessionLive = t('fm.fa.18', { source: source.skillsLabel().text });
    emitSession();
  }

  class StripImpl implements FlyStrip {
    private fitNow: EngineFit | null = null;
    private fitKey = '';
    private fitId: string | null = null;
    private isOpen = false;
    private hash: string | null = null;
    private gen = 0;
    private failed = new Set<string>();
    private listeners = new Set<() => void>();
    private running = new Set<Promise<void>>();
    private liveText = '';
    private text = ''; private flyOnly = false;
    private pendingAtStart = 0;
    private busy = false;
    private again = false;
    constructor() { strips.add(this); }

    private emit(): void { for (const f of [...this.listeners]) f(); }
    onChange(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
    fit(): EngineFit | null { return this.fitNow; }
    live(): string { return this.liveText; }
    available(): boolean { return this.fitNow !== null && engine.state() !== 'absent'; }
    open(): boolean { return this.isOpen; }

    setFit(fit: EngineFit | null, id: string | null = null): void {
      this.fitId = id;
      const key = fit === null ? '' : JSON.stringify(fit);
      if (key === this.fitKey) return;
      const was = this.fitNow;
      this.fitKey = key; this.fitNow = fit === null ? null : structuredClone(fit);
      this.hash = null; this.failed.clear(); this.gen++;
      this.recompute();
      if (was !== null && fit !== null && chosenKey !== null) this.liveText = t('fm.fa.17.sr', { label: pilotLabel(chosenKey) });   // another fit opened while a pilot is chosen
      this.emit();
    }
    setOpen(open: boolean): void {
      if (open === this.isOpen) return;
      this.isOpen = open;
      if (open) this.readAll();
      this.recompute();
      this.emit();
      if (open && deps.refreshCharacters) void deps.refreshCharacters().then(() => { if (!this.isOpen) return; check(); this.refresh(); }, () => undefined);
    }

    filtering(): boolean { return deps.characters().length >= FILTER_FROM; }
    filter(): string { return this.text; }
    setFilter(text: string): void { if (text === this.text) return; this.text = text; this.emit(); }
    canFlyOnly(): boolean { return this.flyOnly; }
    setCanFlyOnly(on: boolean): void { if (on === this.flyOnly) return; this.flyOnly = on; this.emit(); }
    clearFilter(): void { if (this.text === '' && !this.flyOnly) return; this.text = ''; this.flyOnly = false; this.emit(); }
    visibleRows(): PilotRow[] {
      const all = this.rows();
      if (!this.filtering()) return all;
      const q = this.text.trim().toLowerCase();
      return all.filter((r) => (q === '' || r.label.toLowerCase().includes(q)) && (!this.flyOnly || (r.result !== null && (r.result.kind === 'can' || r.result.kind === 'temporary'))));
    }

    /** Opening the strip reads the skills of every character not read yet (one ESI call each). A character that failed is read again only by Retry. */
    private readAll(): void {
      if (source.access() !== 'granted') return;
      for (const c of deps.characters()) if (source.state(c.id).kind === 'idle') void source.read(c.id);
    }

    messages(): StripMessage[] {
      if (!this.available() || this.fitNow === null || !this.isOpen) return [];                  // the lines belong to the open list
      const out: StripMessage[] = [];
      if (engine.state() === 'stopped') out.push({ id: 'FA-7', tone: 'bad', role: 'alert', text: t('fm.fa.7.line'), action: { label: t('fm.ed.4.act.retry'), run: () => { void engine.info().catch(() => undefined); } } });
      const chars = this.rows().filter((r) => r.kind === 'character');
      if (chars.some((r) => r.state === 'notAllowed')) {
        const ask = source.access() === 'declined' ? { label: t('fm.sk.d.act.allow'), run: () => { void source.allow(); } } : null;
        out.push({ id: 'FA-8', tone: 'warn', role: 'status', text: t('fm.fa.8.line'), action: ask });
      }
      for (const r of chars.filter((x) => x.state === 'reauth')) out.push({ id: 'FA-9', tone: 'warn', role: 'status', text: t('fm.sk.5', { name: r.label }), action: null });
      const failed = chars.filter((x) => x.state === 'error');
      if (failed.length > 0) {
        const text = failed.length === 1 ? t('fm.fa.10.one', { name: failed[0]!.label }) : t('fm.fa.10.other', { n: failed.length });
        out.push({ id: 'FA-10', tone: 'bad', role: 'alert', text, action: { label: t('fm.sk.4.act.retry'), run: () => { for (const r of failed) void source.read(charId(r.key)!); } } });
      }
      return out;
    }

    /** The pilot rows: the cache decides `ready`; the source decides the character states. */
    rows(): PilotRow[] {
      const shownKey = this.shownKey();
      const ready = engine.state() === 'ready';
      return pilots().map((p): PilotRow => {
        const base = { key: p.key, kind: p.kind, label: p.label, face: p.id === null ? p.key === ALL_V ? 'V' : '0' : faceOf(p.label), shown: p.key === shownKey };
        const hold = (state: RowState, chip: RowChip | null, asOf: string | null, selectable: boolean): PilotRow => ({ ...base, asOf, state, result: null, chip, selectable });
        let asOf: string | null = null;
        if (p.id !== null) {
          const st = source.state(p.id);
          if (source.access() !== 'granted' || st.kind === 'declined' || st.kind === 'notAllowed') return hold('notAllowed', { text: t('fm.chip.notAllowed'), tone: 'warn', icon: 'blocked' }, null, false);
          if (st.kind === 'reauth') return hold('reauth', { text: t('fm.chip.reauth'), tone: 'warn', icon: 'warn' }, null, false);
          if (st.kind === 'error') return hold('error', { text: t('fm.chip.notRead'), tone: 'bad', icon: 'bad' }, null, false);
          if (st.kind === 'reading') return hold('reading', null, t('fm.sk.3'), false);
          if (st.kind === 'idle') return this.isOpen ? hold('reading', null, t('fm.sk.3'), false) : hold('idle', null, null, false);
          const snap = source.snapshot(p.id);
          asOf = snap === null ? null : t('fm.sk.1.asOf', { time: deps.formatTime(snap.asOf) });
        }
        if (engine.state() === 'stopped') return { ...hold('unavailable', null, asOf, true) };
        const id = pilotId(p);
        const result = this.hash === null || id === null ? undefined : cache.get(`${this.hash}|${id}`);
        if (result !== undefined) return { ...base, asOf, state: 'ready', result, chip: null, selectable: true };
        const failedHere = id !== null && this.failed.has(id);
        const lastE = failedHere ? undefined : lastOf.get(p.key);
        const last = lastE !== undefined && lastE.fitId === this.fitId ? lastE.result : undefined;
        return { ...base, asOf, state: failedHere ? 'unavailable' : 'computing', result: last ?? null, ...(last === undefined ? {} : { stale: true }), chip: null, selectable: ready || failedHere };
      });
    }

    /** The pilot of the rail: the chosen one, else the one the Skills choice names (What if has no row). */
    private shownKey(): PilotKey | null {
      const c = source.shown() ?? source.choice();
      return c.kind === 'allV' ? ALL_V : c.kind === 'allZero' ? ALL_ZERO : c.kind === 'character' ? charKey(c.characterId) : null;
    }
    shown(): PilotRow | null { return this.rows().find((r) => r.shown) ?? null; }

    comparison(): FlyColumn[] {
      if (this.hash === null) return [];
      const out: FlyColumn[] = [];
      for (const row of this.rows()) {
        if (row.kind !== 'character' || row.result === null) continue;
        const p = pilots().find((x) => x.key === row.key); const id = p === undefined ? null : pilotId(p);
        const ev = id === null ? undefined : evals.get(`${this.hash}|${id}`);
        const snap = p?.id == null ? null : source.snapshot(p.id);
        if (ev === undefined || snap === null) continue;
        out.push({ key: row.key, label: row.label, face: row.face, sub: t('fm.ed.9.char', { name: row.label, time: deps.formatTime(snap.asOf) }), result: row.result, evaluation: structuredClone(ev) });
      }
      return out;
    }

    shownHasImplants(): boolean {
      const c = source.shown() ?? source.choice();
      if (c.kind === 'whatIf') return false;
      return (source.inputFor(c)?.implants?.length ?? 0) > 0;
    }

    summary(): Summary | null {
      const chars = this.rows().filter((r) => r.kind === 'character' && r.result !== null);
      if (chars.length === 0) return null;
      const k = chars.filter((r) => r.result!.kind === 'can' || r.result!.kind === 'temporary').length;
      const n = chars.length;
      return { k, n, text: t(plural(n, { one: 'fm.fa.1.summary.one', other: 'fm.fa.1.summary.other' }) as 'fm.fa.1.summary.one', { k, n }) };
    }

    /** Starts the computations this strip needs: the shown pilot first (priority now), then the others (the idle queue, one at a time). */
    private recompute(): void {
      if (this.fitNow === null || engine.state() !== 'ready') return;
      if (this.hash === null) {
        const pending = this.rows().filter((r) => r.state === 'computing').length;
        this.pendingAtStart = pending;
        if (pending > 0) this.liveText = t('fm.fa.5.sr', { n: pending });
      }
      if (this.busy) { this.again = true; return; }       // one run at a time per strip: it goes round again for what changed meanwhile
      this.busy = true;
      const p: Promise<void> = (async () => {
        try {
          do {
            this.again = false;
            const fit = this.fitNow;
            if (fit === null || engine.state() !== 'ready') break;
            await this.run(fit, this.gen);
          } while (this.again);
        } catch { /* a failed pilot is marked in run(); anything else leaves the cells as they are */ } finally { this.busy = false; }
      })().then(() => { this.running.delete(p); });
      this.running.add(p);
    }
    private async run(fit: EngineFit, gen: number): Promise<void> {
      const hash = await hashOf(fit);
      if (gen !== this.gen) return;
      this.hash = hash;
      const ids = typeIds(fit);
      const wanted = (): Array<{ p: Pilot; id: string; input: SkillInput }> => {
        const shownKey = this.shownKey();
        const out: Array<{ p: Pilot; id: string; input: SkillInput }> = [];
        for (const p of pilots()) {
          const id = pilotId(p); const input = source.inputFor(choiceOf(p.key));
          if (id === null || input === null || cache.has(`${hash}|${id}`)) continue;
          out.push({ p, id, input });
        }
        return out.sort((a, b) => Number(b.p.key === shownKey) - Number(a.p.key === shownKey));
      };
      const first = wanted();
      this.emit();
      for (let todo = first; todo.length > 0 && gen === this.gen; todo = wanted().filter((w) => !this.failed.has(w.id))) {
        const w = todo[0]!;
        try {
          const prio = w.p.key === this.shownKey() ? 'now' : 'idle';
          const r = await compute(fit, hash, ids, w.p, w.input, prio);
          if (gen !== this.gen) return;
          remember(`${hash}|${w.id}`, r, w.p.key, this.fitId);
        } catch {
          if (gen !== this.gen) return;
          this.failed.add(w.id);
        }
        this.emit();
      }
      if (gen === this.gen && this.liveText === t('fm.fa.5.sr', { n: this.pendingAtStart })) { this.liveText = ''; this.emit(); }
    }

    /** Called when the source, the characters or the engine changed: computes what is now computable. */
    refresh(): void { if (this.isOpen) this.readAll(); this.recompute(); this.emit(); }
    changed(): void { this.emit(); }

    async settled(): Promise<void> { while (this.running.size > 0) await Promise.all([...this.running]); }
    destroy(): void { this.gen++; this.listeners.clear(); strips.delete(this); }
  }

  const offSource = source.onChange(() => { check(); for (const s of [...strips]) s.refresh(); });
  const offEngine = engine.onState(() => { for (const s of [...strips]) s.refresh(); });
  return {
    strip: () => new StripImpl(),
    chosen() { check(); return chosenKey; },
    choose(key) {
      const p = pilots().find((x) => x.key === key);
      if (p === undefined || source.inputFor(choiceOf(key)) === null || (p.id !== null && source.access() !== 'granted')) return false;
      chosenKey = key; sessionLive = t('fm.fa.3.sr', { label: p.label });
      source.setShown(choiceOf(key));
      emitSession();
      return true;
    },
    reset() {
      if (chosenKey === null) return;
      chosenKey = null; sessionLive = '';
      source.setShown(null);
      emitSession();
    },
    note() {
      check();
      if (chosenKey === null) return null;
      const label = pilotLabel(chosenKey);
      return { label, chip: t('fm.fa.15.label'), line: t('fm.fa.3.line', { label, source: source.skillsLabel().text }), sr: t('fm.fa.3.sr', { label }), source: source.skillsLabel().text };
    },
    check,
    async canFly(fit, characterId) {
      const p = pilots().find((x) => x.id === characterId);
      if (p === undefined || source.access() !== 'granted' || engine.state() !== 'ready') return null;
      // fits:<name> (like the tree badges): the pilot's own implants, never the implant choice; the key carries those implants.
      const input = source.baseInputFor(choiceOf(p.key)); const id = pilotId(p, false);
      if (input === null || id === null) return null;
      try {
        const hash = await hashOf(fit);
        const key = `${hash}|${id}`;     // the id carries the pilot's own implants: the same key as the strip while the choice is active, another while it is not
        let r = cache.get(key);
        if (r === undefined) { const c = await compute(fit, hash, typeIds(fit), p, input, 'idle'); remember(key, c); r = c.result; }
        return r.kind === 'can' || r.kind === 'temporary';
      } catch { return null; }
    },
    live: () => sessionLive,
    onChange(fn) { sessionListeners.add(fn); return () => { sessionListeners.delete(fn); }; },
    invalidate() { cache.clear(); evals.clear(); for (const s of [...strips]) s.refresh(); },
    start() { cache.clear(); evals.clear(); lastOf.clear(); required.clear(); chosenKey = null; sessionLive = ''; source.setShown(null); },
    stop() { cache.clear(); evals.clear(); lastOf.clear(); required.clear(); chosenKey = null; offSource(); offEngine(); },
  };
}

// ---- the strip at the foot of the library tree ----------------------------------------------------------------------------------------------------------

export interface LibraryFlyDeps {
  flyas: FlyAs;
  /** The body of a stored fit (name and engine fit), or null when it is gone. */
  load(id: string): Promise<{ name: string; fit: EngineFit } | null>;
  /** Opens a fit in the editor (Enter on a pilot). */
  open(row: LibraryRow): Promise<void>;
  clock: { setTimeout(fn: () => void, ms: number): number; clearTimeout(h: number | undefined): void };
  /** Fast arrowing queues no evaluation: the focused row is followed after this wait (about 150 ms). */
  delayMs?: number;
}
export interface LibraryFly {
  strip: FlyStrip;
  /** Whether the strip is on screen (the pane header's Fly as button and the strip's close button switch it). */
  shown(): boolean;
  setShown(on: boolean): void;
  /** The tree's focused row; `null` for a row that is not a fit. A fit is followed after `delayMs`. */
  focus(row: LibraryRow | null): void;
  /** The followed fit's name, or null when the focused row is not a fit ("Pick a fit to see who can fly it."). */
  fitName(): string | null;
  /** Enter on a pilot: shows the fit as that pilot (it stays for the next fits) and opens it in the editor. False when that pilot cannot be chosen. */
  openAs(key: PilotKey): Promise<boolean>;
  onChange(fn: () => void): () => void;
  destroy(): void;
}
export const FOLLOW_MS = 150;

export function createLibraryFly(deps: LibraryFlyDeps): LibraryFly {
  const strip = deps.flyas.strip();
  const delay = deps.delayMs ?? FOLLOW_MS;
  const listeners = new Set<() => void>();
  const emit = (): void => { for (const f of [...listeners]) f(); };
  let isShown = false; let row: LibraryRow | null = null; let name: string | null = null; let followed: string | null = null;
  let timer: number | undefined; let token = 0;
  const follow = (): void => {
    deps.clock.clearTimeout(timer); timer = undefined;
    const mine = ++token;
    if (!isShown || row === null) { followed = null; name = null; strip.setFit(null); emit(); return; }
    if (row.id === followed) return;
    const target = row;
    timer = deps.clock.setTimeout(() => {
      timer = undefined;
      void deps.load(target.id).then((b) => {
        if (mine !== token) return;
        followed = b === null ? null : target.id; name = b?.name ?? null;
        strip.setFit(b?.fit ?? null, b === null ? null : target.id); emit();
      }, () => { if (mine === token) { followed = null; name = null; strip.setFit(null); emit(); } });
    }, delay);
  };
  return {
    strip,
    shown: () => isShown,
    setShown(on) {
      if (on === isShown) return;
      isShown = on;
      if (on) strip.setOpen(true);
      follow(); emit();
    },
    focus(next) { if ((next?.id ?? null) === (row?.id ?? null)) return; row = next; follow(); },
    fitName: () => name,
    async openAs(key) {
      if (row === null || !deps.flyas.choose(key)) return false;
      await deps.open(row);
      return true;
    },
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    destroy() { deps.clock.clearTimeout(timer); token++; listeners.clear(); strip.destroy(); },
  };
}
