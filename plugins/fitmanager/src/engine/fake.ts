// The fake engine: implements the whole EngineClient over the fixture table of faketypes.ts. Development builds and tests only
// (a release build has neither the flag nor this file). Hash text, ESI flags and the slot and charge rules follow the engine's contract; the numbers come from
// a fixed formula over table attributes, so they repeat and mean nothing. No timers: validate and evaluate answer at once.
import type {
  EngineClient, EngineError, EngineFit, EngineMeta, EngineState, Evaluation, EsiFitting, FitCanUse, FitImplantBonusItem, FitImplantSet, FitImplantSetFactor, FitImplantTotal, FitJobResult, FitJobSpec, FitJobState, FitJobStatus, FitSkillReq, FitSolveChange,
  FitSolveNumbers, FitSolveResult, FitSolveWarning, ImplantBonusesResult, ItemInfo, ItemRow, ModuleState, ParsedFit, SkillInput, SkillLevel, SlotGroup, SolveParams, StatBlock, Use, Violation,
} from './types.js';
import { classifyEftLine, goTrim, type EftLine } from '../logic/eftlines.js';
import { damageShares, ehpFactor, UNIFORM_SHARES } from './fakesplits.js';
import { type FakeType, FAKE_SET_KEYS, FAKE_TYPES, SKILL, chargeIdsFor, chargeLegal, skillClosure, typeById, typeByName } from './faketypes.js';

const META: EngineMeta = { version: 'fake-0.1', sdeVersion: 'fake-sde-1', hashVersion: 0, demo: true };
const ENGINE = { version: META.version, sdeVersion: META.sdeVersion, hashVersion: META.hashVersion };

/**
 * The fake never changes its meta by itself; a test calls changeMeta to announce a new sdeVersion or hashVersion (hash results keep META's).
 * Jobs finish inside jobStart (no timers). With `manualJobs` a job stays queued until a test calls advanceJobs, and endJobs ends the running job as expired or lost.
 */
export type FakeEngine = EngineClient & {
  changeMeta(next: Partial<Pick<EngineMeta, 'sdeVersion' | 'hashVersion'>>): void;
  advanceJobs(pairs?: number): void;
  endJobs(state: 'expired' | 'lost'): void;
};
export interface FakeEngineOptions { manualJobs?: boolean; now?: () => number }
const GROUPS: SlotGroup[] = ['high', 'mid', 'low', 'rig', 'subsystem', 'service'];
type Mod = EngineFit['modules'][number];

function fail(code: EngineError['code'], message: string): Error & EngineError {
  return Object.assign(new Error(message), { code });
}

// ---------------------------------------------------------------- EFT

const QTY = /^(.*\S)\s+x(\d+)$/i;

interface Builder { name: string; line: number; fit: EngineFit; comments: string[]; unresolved: Array<{ line: number; text: string }>; warnings: string[] }

/** One fit from its header line (`classifyEftLine`, the real engine's rule); `comments` and `lost` are what came before the first header. */
function newBuilder(h: EftLine, line: number, comments: string[], lost: Array<{ line: number; text: string }>): Builder {
  const hull = typeByName(h.hull ?? '');
  const b: Builder = { name: h.name ?? '', line, fit: { hullTypeId: hull?.hull ? hull.typeId : 0, modules: [], drones: [], cargo: [], implants: [] }, comments: [...comments], unresolved: [...lost], warnings: [] };
  if (!hull?.hull) b.unresolved.push({ line, text: h.text });
  return b;
}

function addLine(b: Builder, raw: string, line: number): void {
  let text = raw.trim();
  let state: ModuleState = 'online';
  let mutated = false;
  for (let again = true; again;) {
    again = false;
    const s = /\s+\/(OFFLINE|OVERHEAT)$/i.exec(text);
    if (s) { state = s[1].toUpperCase() === 'OFFLINE' ? 'offline' : 'overheat'; text = text.slice(0, s.index).trim(); again = true; }
    const m = /\s*\[MUTATED\]$/i.exec(text);
    if (m) { mutated = true; text = text.slice(0, m.index).trim(); again = true; }
  }
  let qty = 1;
  const q = QTY.exec(text);
  if (q && !typeByName(text)) { qty = Math.max(1, Number(q[2])); text = q[1]; }
  let item = typeByName(text);
  let charge: FakeType | undefined;
  let chargeBad = false;
  if (!item) {
    const comma = text.indexOf(',');
    if (comma > 0) {
      item = typeByName(text.slice(0, comma));
      if (item) { charge = typeByName(text.slice(comma + 1)); chargeBad = !charge; }
    }
  }
  if (!item || item.category === 'Ship') { b.unresolved.push({ line, text: raw.trim() }); return; }
  if (chargeBad) { b.warnings.push(`Line ${line}: the charge is not known; the module was kept without it.`); }
  if (mutated) b.warnings.push(`Line ${line}: ${item.name} is mutated; the rolled attributes are not modelled.`);
  if (item.slot) {
    for (let i = 0; i < qty; i++) b.fit.modules.push({ group: item.slot, index: null, typeId: item.typeId, ...(charge ? { chargeTypeId: charge.typeId } : {}), state, ...(mutated ? { mutated: true } : {}) });
  } else if (item.category === 'Drone') b.fit.drones.push({ typeId: item.typeId, quantity: qty, active: qty });
  else if (item.category === 'Implant') b.fit.implants.push(item.typeId);
  else b.fit.cargo.push({ typeId: item.typeId, quantity: qty });
}

/** The real engine's reading of a text (cynod handleParse): a text with no header line gives no fit, and the lines before the first header go to the first fit. */
async function parseText(text: string): Promise<ParsedFit[]> {
  const out: Builder[] = [];
  let cur: Builder | null = null;
  const early: string[] = [];
  const lost: Array<{ line: number; text: string }> = [];
  text.split('\n').forEach((raw, i) => {
    const line = i + 1;
    const l = classifyEftLine(raw);
    switch (l.kind) {
      case 'blank': case 'fence': case 'placeholder': return;
      case 'comment': (cur ? cur.comments : early).push(goTrim(l.text.slice(2))); return;
      case 'header': cur = newBuilder(l, line, out.length === 0 ? early : [], out.length === 0 ? lost : []); out.push(cur); return;
      default: if (cur) addLine(cur, l.text, line); else lost.push({ line, text: l.text });
    }
  });
  return Promise.all(out.map(async ({ name, line, fit, comments, unresolved, warnings }): Promise<ParsedFit> => {
    const base = { name, fit, comments, unresolved, warnings, line };
    return fit.hullTypeId === 0 ? base : { ...base, ...(await hashes(fit)) };
  }));
}

const STATE_SUFFIX: Record<ModuleState, string> = { online: '', offline: ' /OFFLINE', overheat: ' /OVERHEAT' };
const nameOf = (id: number): string => typeById(id)?.name ?? `Unknown #${id}`;

function renderText(fit: EngineFit, name: string): string {
  const hull = typeById(fit.hullTypeId);
  const head = `[${hull?.hull ? hull.name : `Unknown hull #${fit.hullTypeId}`}, ${name.replace(/[\r\n]+/g, ' ')}]`;
  const blocks: string[] = [];
  for (const g of ['low', 'mid', 'high', 'rig', 'subsystem', 'service'] as SlotGroup[]) {
    const mods = fit.modules.filter((m) => m.group === g).sort((a, b) => (a.index ?? 1e9) - (b.index ?? 1e9));
    if (mods.length) blocks.push(mods.map((m) => `${nameOf(m.typeId)}${m.chargeTypeId ? `, ${nameOf(m.chargeTypeId)}` : ''}${STATE_SUFFIX[m.state]}`).join('\n'));
  }
  const xn = (n: string, q: number): string => (q > 1 ? `${n} x${q}` : n);
  if (fit.drones.length) blocks.push(fit.drones.map((d) => xn(nameOf(d.typeId), d.quantity)).join('\n'));
  if (fit.implants.length) blocks.push(fit.implants.map(nameOf).join('\n'));
  if (fit.cargo.length) blocks.push(fit.cargo.map((c) => xn(nameOf(c.typeId), c.quantity)).join('\n'));
  return [head, ...blocks].join('\n\n');
}

// ---------------------------------------------------------------- hash (f0: the engine's canonical text under SHA-256)

const HASH_GROUP: Record<SlotGroup, string> = { high: 'hi', mid: 'med', low: 'low', rig: 'rig', subsystem: 'sub', service: 'svc' };
const HASH_ORDER = ['hi', 'med', 'low', 'rig', 'sub', 'svc', 'drone', 'cargo', 'implant'];

export function canonicalText(fit: EngineFit): string {
  const counts = new Map<string, number>();
  const bump = (group: string, item: number, charge: string, state: string, n: number): void => {
    const k = [group, `#${item}`, charge, state].join('|');
    counts.set(k, (counts.get(k) ?? 0) + n);
  };
  for (const m of fit.modules) bump(HASH_GROUP[m.group], m.typeId, m.chargeTypeId ? `#${m.chargeTypeId}` : '', m.state, 1);
  for (const d of fit.drones) bump('drone', d.typeId, '', '', d.quantity);
  for (const c of fit.cargo) bump('cargo', c.typeId, '', '', c.quantity);
  for (const i of fit.implants) bump('implant', i, '', '', 1);
  const lines = [...counts].map(([k, n]) => `${k}|${n}`).sort((a, b) => {
    const ga = HASH_ORDER.indexOf(a.slice(0, a.indexOf('|'))); const gb = HASH_ORDER.indexOf(b.slice(0, b.indexOf('|')));
    return ga - gb || (a < b ? -1 : a > b ? 1 : 0);
  });
  return [`#${fit.hullTypeId}`, ...lines].join('\n');
}

/** Digests in flight. subtle.digest finishes on a worker thread, so a test clock cannot know by counting ticks that it is done; it waits on this. */
let digestsInFlight = 0;
export const fakeDigestsInFlight = (): number => digestsInFlight;

async function hashFit(fit: EngineFit): Promise<{ hash: string; hashVersion: number }> {
  digestsInFlight++;
  let digest: ArrayBuffer;
  try { digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalText(fit))); } finally { digestsInFlight--; }
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { hash: `f0:${hex}`, hashVersion: META.hashVersion };
}

// ---------------------------------------------------------------- ESI

const FLAG_PREFIX: Partial<Record<SlotGroup, string>> = { high: 'HiSlot', mid: 'MedSlot', low: 'LoSlot', rig: 'RigSlot', subsystem: 'SubSystemSlot' };
const FLAG_MAX: Partial<Record<SlotGroup, number>> = { high: 8, mid: 8, low: 8, rig: 3, subsystem: 4 };
const FLAG_RE = /^(HiSlot|MedSlot|LoSlot|RigSlot|SubSystemSlot)(\d+)$/;
const FLAG_GROUP: Record<string, SlotGroup> = { HiSlot: 'high', MedSlot: 'mid', LoSlot: 'low', RigSlot: 'rig', SubSystemSlot: 'subsystem' };

function toEsiBody(fit: EngineFit, name: string, description: string): ReturnType<EngineClient['toEsi']> extends Promise<infer R> ? R : never {
  const items: Array<{ type_id: number; flag: string; quantity: number }> = [];
  const dropped: Array<{ typeId: number; reason: string }> = [];
  const cargo = new Map<number, number>();
  for (const c of fit.cargo) cargo.set(c.typeId, (cargo.get(c.typeId) ?? 0) + c.quantity);
  for (const g of GROUPS) {
    const mods = fit.modules.filter((m) => m.group === g);
    const prefix = FLAG_PREFIX[g];
    const max = FLAG_MAX[g] ?? 0;
    if (!prefix) { for (const m of mods) dropped.push({ typeId: m.typeId, reason: 'service slots have no ESI flag' }); continue; }
    const taken = new Set<number>();
    const placed = new Map<Mod, number>();
    for (const m of mods) if (m.index !== null && m.index >= 0 && m.index < max && !taken.has(m.index)) { taken.add(m.index); placed.set(m, m.index); }
    let free = 0;
    for (const m of mods) {
      if (placed.has(m)) continue;
      if (m.index !== null && (m.index < 0 || m.index >= max)) { dropped.push({ typeId: m.typeId, reason: 'slot index out of range' }); continue; }
      while (taken.has(free)) free++;
      if (free >= max) { dropped.push({ typeId: m.typeId, reason: 'slot index out of range' }); continue; }
      taken.add(free); placed.set(m, free);
    }
    for (const [m, i] of [...placed].sort((a, b) => a[1] - b[1])) {
      items.push({ type_id: m.typeId, flag: `${prefix}${i}`, quantity: 1 });
      if (m.chargeTypeId) cargo.set(m.chargeTypeId, (cargo.get(m.chargeTypeId) ?? 0) + 1);
    }
  }
  for (const d of fit.drones) items.push({ type_id: d.typeId, flag: 'DroneBay', quantity: d.quantity });
  for (const [type_id, quantity] of cargo) items.push({ type_id, flag: 'Cargo', quantity });
  for (const i of fit.implants) dropped.push({ typeId: i, reason: 'implants cannot be saved to a game fitting' });
  const truncated = { name: name.length > 50, description: description.length > 500 };
  return { body: { name: name.slice(0, 50), description: description.slice(0, 500), ship_type_id: fit.hullTypeId, items }, dropped, truncated };
}

function fromEsiFitting(f: EsiFitting): Omit<Awaited<ReturnType<EngineClient['fromEsi']>>, 'hash' | 'hashVersion' | 'designKey'> {
  const fit: EngineFit = { hullTypeId: f.ship_type_id, modules: [], drones: [], cargo: [], implants: [] };
  const unmapped: Array<{ typeId: number; flag: string }> = [];
  for (const it of f.items) {
    const m = FLAG_RE.exec(it.flag);
    if (m) {
      const group = FLAG_GROUP[m[1]];
      const idx = Number(m[2]);
      if (idx < (FLAG_MAX[group] ?? 0)) fit.modules.push({ group, index: idx, typeId: it.type_id, state: 'online' });
      else unmapped.push({ typeId: it.type_id, flag: it.flag });
    } else if (it.flag === 'DroneBay') fit.drones.push({ typeId: it.type_id, quantity: it.quantity, active: it.quantity });
    else if (it.flag === 'Cargo') fit.cargo.push({ typeId: it.type_id, quantity: it.quantity });
    else unmapped.push({ typeId: it.type_id, flag: it.flag });
  }
  return { fit, name: f.name, description: f.description, unmapped };
}

/** toEsi -> fromEsi (fitting_id 0) -> hash: what the plugin once did with three calls, and what the real engine answers as designKey. */
async function designKeyOf(fit: EngineFit): Promise<string> {
  const body = toEsiBody(fit, '', '').body as { ship_type_id: number; items: EsiFitting['items'] };
  return (await hashFit(fromEsiFitting({ fitting_id: 0, name: '', description: '', ship_type_id: body.ship_type_id, items: body.items }).fit)).hash;
}

/** The `hash` answer: the hash, its version and the design key. */
async function hashes(fit: EngineFit): Promise<{ hash: string; hashVersion: number; designKey: string }> {
  const [h, designKey] = await Promise.all([hashFit(fit), designKeyOf(fit)]);
  return { ...h, designKey };
}

// ---------------------------------------------------------------- skills (1.16.0)

type Levels = (skillTypeId: number) => number;
interface Pilot { level: Levels; plain: boolean; ignored: number; implants: number[]; unknownImplants: number[] }
const ALLV: SkillInput = { kind: 'allV' };
const MAX_PAIRS = 1000;
const MAX_IMPLANTS = 10;

/** The pilot of a SkillInput as the engine reads it: a skill missing from `levels` counts 0, or V when `base` is `allV` (API 1.18.0; `base` on another kind or any other value is bad_params); an id the table does not know is ignored and counted; a malformed input is bad_params. */
function pilotOf(skills: SkillInput): Pilot {
  const k = (skills as { kind?: unknown } | null | undefined)?.kind;
  if (k !== 'allV' && k !== 'allZero' && k !== 'levels') throw fail('bad_params', 'skills.kind must be allV, allZero or levels');
  const baseOf = (skills as { base?: unknown }).base;
  if (baseOf !== undefined && (k !== 'levels' || (baseOf !== 'allV' && baseOf !== 'allZero'))) throw fail('bad_params', 'skills.base: allV or allZero, only with kind levels');
  const implantIds = skills.implants ?? [];
  if (!Array.isArray(implantIds) || implantIds.length > MAX_IMPLANTS || implantIds.some((i) => !Number.isInteger(i))) throw fail('bad_params', `implants: at most ${MAX_IMPLANTS} type ids`);
  const implants = implantIds.filter((i) => typeById(i)?.category === 'Implant');
  const unknownImplants = implantIds.filter((i) => typeById(i)?.category !== 'Implant');
  let ignored = unknownImplants.length;
  let level: Levels = () => (k === 'allV' ? 5 : 0);
  if (skills.kind === 'levels') {
    if (!Array.isArray(skills.levels) || skills.levels.length > MAX_PAIRS) throw fail('bad_params', `levels: at most ${MAX_PAIRS} pairs`);
    const m = new Map<number, number>();
    for (const [id, lv] of skills.levels) {
      if (!Number.isInteger(id) || !Number.isInteger(lv) || lv < 0 || lv > 5) throw fail('bad_params', 'levels: [typeId, 0..5] pairs');
      if (m.has(id)) throw fail('bad_params', 'levels: a skill id twice');
      m.set(id, lv);
      if (typeById(id)?.category !== 'Skill') ignored++;
    }
    const rest = baseOf === 'allV' ? 5 : 0;
    level = (id) => m.get(id) ?? rest;
  }
  return { level, plain: skills.kind !== 'levels' && implants.length === 0 && unknownImplants.length === 0, ignored, implants, unknownImplants };
}

/** The unmet requirements of a type's own list at the pilot's levels (the real engine, data 102b8f3: a missing prerequisite of a trained skill is no violation): every skill once with its highest need. */
function missingFor(t: FakeType, level: Levels): FitCanUse['missing'] {
  const own = new Map<number, number>();
  for (const [id, need] of t.needs ?? []) own.set(id, Math.max(need, own.get(id) ?? 0));
  return [...own].filter(([id, need]) => level(id) < need).map(([id, need]) => ({ typeId: id, needs: need as SkillLevel, has: level(id) as SkillLevel }));
}
/** The solver's training list (data `withPrereqs`): the missing skills, then the unmet prerequisites of those skills (the type's own `needs`), a skill twice at its higher level. */
function trainList(missed: FitCanUse['missing'], level: Levels): FitCanUse['missing'] {
  const out = missed.map((m) => ({ ...m }));
  for (const m of missed) {
    for (const [id, need] of skillClosure(typeById(m.typeId)?.needs ?? [])) {
      if (level(id) >= need) continue;
      const y = out.find((z) => z.typeId === id);
      if (!y) out.push({ typeId: id, needs: need as SkillLevel, has: level(id) as SkillLevel }); else if (need > y.needs) y.needs = need as SkillLevel;
    }
  }
  return out;
}
/** Hull capacity under the pilot: the CPU and power grid skills give 5 % a level; level V is the table's own number. */
const skillFactor = (level: Levels, skillTypeId: number): number => (1 + 0.05 * level(skillTypeId)) / 1.25;
function checkIds(typeIds: number[], max: number): void {
  if (!Array.isArray(typeIds) || typeIds.length > max || typeIds.some((i) => !Number.isInteger(i))) throw fail('too_large', `at most ${max} type ids`);
}

// ---------------------------------------------------------------- numbers and rules

const r2 = (n: number): number => Math.round(n * 100) / 100;
const use = (used: number, capacity: number): Use => ({ used: r2(used), capacity: r2(capacity) });

interface Analysis {
  resources: Evaluation['resources']; violations: Violation[]; perModule: Evaluation['perModule'];
  hull: FakeType | undefined; active: Array<{ m: Mod; t: FakeType }>;
}

function sorted(mods: Mod[]): Mod[] { return [...mods].sort((a, b) => (a.index ?? 1e9) - (b.index ?? 1e9)); }
/** The soft class (within 5 %) stays for allV and allZero without implants; resource violations are hard under `levels` and under any implants. */
const severity = (usedN: number, cap: number, plain: boolean): 'hard' | 'soft' => (plain && usedN <= cap * 1.05 ? 'soft' : 'hard');

function analyse(fit: EngineFit, pilot: Pilot, train = false): Analysis {
  const hullT = typeById(fit.hullTypeId);
  const hull = hullT?.hull;
  const violations: Violation[] = [];
  const zero = use(0, 0);
  const slots = Object.fromEntries(GROUPS.map((g) => [g, zero])) as Record<SlotGroup, Use>;
  const resources: Evaluation['resources'] = { cpu: zero, pg: zero, calibration: zero, turrets: zero, launchers: zero, droneBandwidth: zero, droneBay: zero, slots };
  if (!hull) {
    violations.push({ code: 'unknownItem', severity: 'hard', subject: { typeId: fit.hullTypeId } });
    return { resources, violations, perModule: [], hull: undefined, active: [] };
  }
  const known: Array<{ m: Mod; t: FakeType }> = [];
  for (const m of fit.modules) {
    const t = typeById(m.typeId);
    if (!t) violations.push({ code: 'unknownItem', severity: 'hard', subject: { typeId: m.typeId, group: m.group, index: m.index } });
    else known.push({ m, t });
  }
  const bonus = (k: 'high' | 'mid' | 'low' | 'turrets' | 'launchers' | 'cpu' | 'pg'): number => known.reduce((n, { m, t }) => n + (m.group === 'subsystem' ? t.sub?.[k] ?? 0 : 0), 0);
  const cap = { high: hull.high + bonus('high'), mid: hull.mid + bonus('mid'), low: hull.low + bonus('low'), rig: hull.rig, subsystem: hull.cls === 'Strategic Cruiser' ? 4 : 0, service: 0 };
  for (const g of GROUPS) {
    const mods = sorted(fit.modules.filter((m) => m.group === g));
    slots[g] = use(mods.length, cap[g]);
    if (mods.length > cap[g]) {
      const first = mods[cap[g]];
      violations.push({ code: 'slots', severity: 'hard', subject: { typeId: first.typeId, group: g, index: first.index }, use: slots[g] });
    }
  }
  if (hull.cls === 'Strategic Cruiser') {      // one subsystem of each kind, like the game: a missing kind (one violation per empty slot) and every further module of a kind, both hard
    const seen = new Set<string>(); const dup = new Set<string>();
    for (const { m, t } of known) {
      if (m.group !== 'subsystem') continue;
      if (seen.has(t.group) && !dup.has(t.group)) { dup.add(t.group); violations.push({ code: 'subsystemDuplicate', severity: 'hard', subject: { typeId: t.typeId, group: 'subsystem', index: m.index } }); }
      seen.add(t.group);
    }
    // like the real check (data fit/check.go), nothing is said of a hull with no module at all
    if (fit.modules.length > 0) for (const k of ['Core', 'Defensive', 'Offensive', 'Propulsion']) if (!seen.has(`${k} Subsystem`)) violations.push({ code: 'subsystemMissing', severity: 'hard' });      // one per empty slot, like the data engine
  }
  const drawing = known.filter(({ m }) => m.state !== 'offline');
  const consumers = (key: 'cpu' | 'pg'): Array<{ typeId: number; amount: number }> => {
    const by = new Map<number, number>();
    for (const { t } of drawing) by.set(t.typeId, (by.get(t.typeId) ?? 0) + t[key]);
    return [...by].map(([typeId, amount]) => ({ typeId, amount })).filter((c) => c.amount > 0).sort((a, b) => b.amount - a.amount || a.typeId - b.typeId).slice(0, 3);
  };
  for (const key of ['cpu', 'pg'] as const) {
    const skillId = key === 'cpu' ? SKILL.cpuManagement : SKILL.powerGridManagement;
    const capAt = (lv: Levels): number => hull[key] * skillFactor(lv, skillId) + bonus(key);
    const u = use(drawing.reduce((n, { t }) => n + t[key], 0), capAt(pilot.level));
    resources[key] = u;
    if (u.used > u.capacity) {
      const v: Violation = { code: key, severity: severity(u.used, u.capacity, pilot.plain), use: u, consumers: consumers(key) };
      if (train) {   // the one skill that lifts this resource: the lowest level above the pilot's that clears the violation, and what it adds
        for (let lv = pilot.level(skillId) + 1; lv <= 5; lv++) {
          if (u.used <= capAt((id) => (id === skillId ? lv : pilot.level(id)))) { v.train = [{ skillTypeId: skillId, level: lv as SkillLevel, gain: r2(capAt((id) => (id === skillId ? lv : pilot.level(id))) - u.capacity) }]; break; }
        }
      }
      violations.push(v);
    }
  }
  const rigs = known.filter(({ m }) => m.group === 'rig');
  resources.calibration = use(rigs.reduce((n, { t }) => n + (t.calibration ?? 0), 0), hull.calibration);
  if (resources.calibration.used > resources.calibration.capacity) {
    violations.push({ code: 'calibration', severity: 'hard', use: resources.calibration, consumers: rigs.map(({ t }) => ({ typeId: t.typeId, amount: t.calibration ?? 0 })).slice(0, 3) });
  }
  const points: Array<['turret' | 'launcher', 'turrets' | 'launchers']> = [['turret', 'turrets'], ['launcher', 'launchers']];
  for (const [hp, code] of points) {
    const u = use(known.filter(({ t }) => t.hardpoint === hp).length, hull[code] + bonus(code));
    resources[code] = u;
    if (u.used > u.capacity) violations.push({ code, severity: 'hard', use: u });
  }
  for (const { m, t } of known) {
    if (!m.chargeTypeId) continue;
    const c = typeById(m.chargeTypeId);
    if (!c) violations.push({ code: 'unknownItem', severity: 'hard', subject: { typeId: m.chargeTypeId } });
    else if (c.category !== 'Charge' || !chargeLegal(t, c)) violations.push({ code: 'charge', severity: 'hard', subject: { typeId: t.typeId, group: m.group, index: m.index } });
  }
  for (const { m, t } of known) {   // a module the pilot cannot use: the first unmet requirement of its closure
    const miss = missingFor(t, pilot.level)[0];
    if (miss) violations.push({ code: 'skill', severity: 'hard', subject: { typeId: t.typeId, group: m.group, index: m.index }, skill: miss });
  }
  resources.droneBandwidth = use(fit.drones.reduce((n, d) => n + d.active * (typeById(d.typeId)?.bandwidth ?? 0), 0), hull.droneBandwidth);
  resources.droneBay = use(fit.drones.reduce((n, d) => n + d.quantity * (typeById(d.typeId)?.volume ?? 0), 0), hull.droneBay);
  for (const d of fit.drones) if (!typeById(d.typeId)) violations.push({ code: 'unknownItem', severity: 'hard', subject: { typeId: d.typeId } });
  for (const c of fit.cargo) if (!typeById(c.typeId)) violations.push({ code: 'unknownItem', severity: 'hard', subject: { typeId: c.typeId } });
  const perModule = fit.modules.map((m): Evaluation['perModule'][number] => {
    const t = typeById(m.typeId);
    const on = !!t && m.state !== 'offline';
    return { typeId: m.typeId, group: m.group, index: m.index, cpu: on ? t.cpu : 0, pg: on ? t.pg : 0, ...(on && t.cap !== undefined ? { capPerSec: t.cap } : {}) };
  });
  return { resources, violations, perModule, hull: hullT, active: drawing };
}

function evaluateFit(fit: EngineFit, skills: SkillInput, defaultAmmo: boolean, shares: readonly [number, number, number, number] = UNIFORM_SHARES): Evaluation {
  const pilot = pilotOf(skills);
  const a = analyse(fit, pilot);
  const estimated: Evaluation['flags']['estimated'] = [];
  const unmodelled: Evaluation['flags']['unmodelled'] = [];
  const h = a.hull?.hull;
  let volley = 0; let usedDefault: string | null = null;
  const perWeapon = new Map<string, { theoretical: number; optimal: number | null }>();
  for (const { m, t } of a.active) {
    if (!t.hardpoint) continue;
    let charge = m.chargeTypeId ? typeById(m.chargeTypeId) : undefined;
    if (!charge && defaultAmmo) {
      charge = typeById(chargeIdsFor(t)[0] ?? -1);
      if (charge && !usedDefault) usedDefault = charge.name;
    }
    const mv = ((t.volley ?? 0) + (charge?.volley ?? 0)) * (m.state === 'overheat' ? 1.1 : 1);
    volley += mv;
    const w = perWeapon.get(t.name) ?? { theoretical: 0, optimal: null };
    w.theoretical += mv / 4;
    if (t.hardpoint === 'turret' && t.range !== undefined) w.optimal = t.range;
    perWeapon.set(t.name, w);
  }
  const implantGain = 1 + 0.01 * pilot.implants.length;   // the pilot's active clone (SkillInput.implants); the fit's own implant lines never apply
  const droneDps = fit.drones.reduce((n, d) => n + d.active * (typeById(d.typeId)?.volley ?? 0), 0) * implantGain;
  const weaponDps = volley / 4 * implantGain;
  const capUse = a.active.reduce((n, { t }) => n + (t.cap ?? 0), 0);
  const capacity = h?.capacitor ?? 0;
  const hp = (h?.hp ?? 0) + a.active.reduce((n, { t }) => n + (t.hp ?? 0), 0);
  // No capacitor at all but a cap use: it is empty at once (0 s), not stable.
  const recharge = capacity / 10 * (1 + 0.25 * a.active.filter(({ t }) => t.name === 'Cap Recharger II').length);   // each Cap Recharger II adds a quarter
  const secondsToEmpty = capacity === 0 && capUse > 0 ? 0 : capUse > recharge && capacity > 0 ? r2(capacity / (capUse - recharge)) : null;
  const layer = (hp: number): { hp: number; resists: { em: number; therm: number; kin: number; exp: number } } => ({ hp, resists: { em: 0, therm: 0, kin: 0, exp: 0 } });
  const active = fit.drones.reduce((n, d) => n + d.active, 0);
  const speed = (h?.speed ?? 0) * (1 + a.active.reduce((n, { t }) => n + (t.speedBonus ?? 0), 0));
  if (usedDefault) estimated.push({ block: 'dps', reason: `Default ammo assumed: ${usedDefault}.` });
  estimated.push({ block: 'capacitor', reason: 'Capacitor: approximate, no time simulation.' });
  // The fixture table has no align, signature, scan resolution, lock count or sensor values: sent as 0 and flagged, as the real engine does for what it cannot compute.
  estimated.push({ block: 'navigation', reason: 'not computable for this fit' }, { block: 'targeting', reason: 'not computable for this fit' });
  if (skills.kind !== 'allV') {
    for (const block of ['dps', 'tank', 'capacitor', 'navigation', 'targeting', 'drones', 'range'] as StatBlock[]) {
      estimated.push({ block, reason: 'Real-skill numbers are not yet checked against reference numbers.' });
    }
  }
  for (const id of pilot.unknownImplants) unmodelled.push({ what: `Implant ${id} is not in this engine's data`, affects: ['dps', 'tank', 'capacitor', 'navigation', 'targeting'] });
  if (fit.modules.some((m) => m.mutated)) unmodelled.push({ what: 'Mutated module rolls', affects: ['dps', 'tank', 'range'] });
  return {
    engine: ENGINE, skills: skills.kind, skillsIgnored: pilot.ignored, resources: a.resources, perModule: a.perModule, violations: a.violations,
    stats: {
      dps: {
        total: r2(weaponDps + droneDps), weapons: r2(weaponDps), drones: r2(droneDps), applied: r2(weaponDps + droneDps),
        perWeapon: [...perWeapon].map(([weapon, w]) => ({ weapon, theoretical: r2(w.theoretical), applied: r2(w.theoretical) })),
      },
      volley: r2(volley),
      tank: { ehp: r2(hp * ehpFactor(shares)), shield: layer(0), armor: layer(0), hull: layer(r2(hp)), activeRepPerSec: 0, repair: { shield: 0, armor: 0, hull: 0, sustained: { shield: 0, armor: 0, hull: 0 }, remote: { shield: 0, armor: 0, hull: 0, capacitor: 0 } } },
      capacitor: { capacity, rechargeSec: capacity > 0 ? 300 : 0, stable: secondsToEmpty === null, stablePct: secondsToEmpty === null ? 100 : 0, secondsToEmpty,
        deltaGJps: r2(recharge - capUse), deltaPct: recharge > 0 ? r2(100 * (recharge - capUse) / recharge) : 0 },
      navigation: { speed: r2(speed), alignTime: 0, signatureRadius: 0 },
      targeting: { lockRange: h?.lockRange ?? 0, scanResolution: 0, maxLockedTargets: 0, sensorStrength: 0 },
      drones: {
        dps: r2(droneDps), volley: r2(droneDps), bandwidthUsed: a.resources.droneBandwidth.used, bandwidthAvail: a.resources.droneBandwidth.capacity,
        bayUsed: a.resources.droneBay.used, bayAvail: a.resources.droneBay.capacity, inBay: fit.drones.reduce((n, d) => n + d.quantity, 0),
        active, maxActive: 5, activeTypeIds: fit.drones.flatMap((d) => Array<number>(d.active).fill(d.typeId)),
      },
      range: [...perWeapon].filter(([, w]) => w.optimal !== null).map(([weapon, w]) => ({ weapon, optimal: w.optimal!, falloff: 0 })),
    },
    flags: { estimated, unmodelled },
  };
}

// ---------------------------------------------------------------- catalogue

const toRow = (t: FakeType): ItemRow => ({ typeId: t.typeId, name: t.name, group: t.group, slot: t.slot, metaTier: t.metaTier, cpu: t.cpu, pg: t.pg, ...(t.calibration !== undefined ? { calibration: t.calibration } : {}), ...(t.race !== undefined ? { race: t.race } : {}), ...(t.hull !== undefined ? { hullSlots: t.hull.high + t.hull.mid + t.hull.low + t.hull.rig } : {}), ...(t.category === 'Implant' && t.implantSlot !== undefined ? { implantSlot: t.implantSlot } : {}) });
const toInfo = (t: FakeType): ItemInfo => ({
  typeId: t.typeId, name: t.name, group: t.group, category: t.category, slot: t.slot, hardpoint: t.hardpoint, rigSize: t.rigSize,
  chargeTypeIds: t.slot ? chargeIdsFor(t) : [], canOverheat: t.canOverheat, metaTier: t.metaTier, alphaLegal: t.alphaLegal ?? t.metaTier <= 1,
  implantSlot: t.category === 'Implant' ? t.implantSlot ?? null : null,
});

// The fixture's implant sets, in the engine's order: family, then grade high, mid, low (the ungraded set last). Ids are "<key>:<grade>" ("none" without a grade).
const GRADES = ['high', 'mid', 'low'] as const;
function buildSets(): FitImplantSet[] {
  const out: FitImplantSet[] = [];
  const make = (key: number, family: string, grade: (typeof GRADES)[number] | null): void => {
    const prefix = grade === null ? family : `${grade[0]!.toUpperCase()}${grade.slice(1)}-grade ${family}`;
    const members = FAKE_TYPES.filter((t) => t.category === 'Implant' && t.implantSlot !== undefined && t.name.startsWith(`${prefix} `))
      .sort((a, b) => a.implantSlot! - b.implantSlot! || a.typeId - b.typeId)
      .map((t) => ({ typeId: t.typeId, name: t.name, slot: t.implantSlot!, modelled: true }));
    out.push({ id: `${key}:${grade ?? 'none'}`, family, grade, name: prefix, slots: [...new Set(members.map((m) => m.slot))], members });
  };
  for (const family of ['Amulet', 'Crystal'] as const) for (const g of GRADES) make(FAKE_SET_KEYS[family], family, g);
  make(FAKE_SET_KEYS.Genolution, 'Genolution', null);
  return out;
}
const SETS = buildSets();

// Implant bonuses (API 1.21.0). Only the Crystal members are modelled. Alpha to Epsilon (slots 1 to 5) each give a velocity bonus (attribute 20, percent) that grows with the
// grade; Omega (slot 6) carries the set key (attribute 1550, no SDE name, no unit) whose value multiplies the bonuses of the chosen Crystal members. Any other implant is known
// but not modelled (a row with no bonuses); a booster or an id no type has is `unknown`.
const BONUS_ATTR = 20;
const KEY_ATTR = 1550;
const CRYSTAL_GRADE: Record<string, { bonus: number; key: number }> = { High: { bonus: 3, key: 1.5 }, Mid: { bonus: 2, key: 1.25 }, Low: { bonus: 1, key: 1.1 } };
const r4 = (n: number): number => Math.round(n * 10000) / 10000;
const crystalOf = (t: FakeType): { grade: { bonus: number; key: number }; omega: boolean } | undefined => {
  const m = /^(High|Mid|Low)-grade Crystal (Alpha|Beta|Gamma|Delta|Epsilon|Omega)$/.exec(t.name);
  return m ? { grade: CRYSTAL_GRADE[m[1]!]!, omega: m[2] === 'Omega' } : undefined;
};
function implantBonuses(ids: number[]): ImplantBonusesResult {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 10) throw fail('bad_params', 'implants: 1 to 10 entries');
  if (ids.some((i) => !Number.isInteger(i) || i < 1 || i > 2147483647)) throw fail('bad_params', 'implants: each entry is an integer from 1 to 2147483647');
  const unknown: number[] = []; const ignored: number[] = [];
  const kept: FakeType[] = []; const slots = new Set<number>(); const odd = new Set<number>();
  for (const id of ids) {
    const t = typeById(id);
    if (!t || t.category !== 'Implant' || t.group === 'Booster') { if (!odd.has(id)) { odd.add(id); unknown.push(id); } continue; }   // unknown once each
    if (!crystalOf(t)) {   // known, not modelled: the first is kept and claims no slot, a repeat is ignored
      if (odd.has(id)) { ignored.push(id); continue; }
      odd.add(id);
    } else if (t.implantSlot !== undefined) {   // the first modelled implant per slot wins
      if (slots.has(t.implantSlot)) { ignored.push(id); continue; }
      slots.add(t.implantSlot);
    }
    kept.push(t);
  }
  const carriers = kept.filter((t) => crystalOf(t)?.omega);
  const factor = r4(carriers.reduce((f, t) => f * crystalOf(t)!.grade.key, 1));
  const items: FitImplantBonusItem[] = kept.map((t) => {
    const c = crystalOf(t);
    const bonuses: FitImplantBonusItem['bonuses'] = [];
    if (c && c.omega) bonuses.push({ attributeId: KEY_ATTR, name: '', unitId: null, unit: '', base: c.grade.key, value: c.grade.key, setKey: true });
    else if (c) bonuses.push({ attributeId: BONUS_ATTR, name: 'Ship Velocity Bonus', unitId: 105, unit: '%', base: c.grade.bonus, value: r4(c.grade.bonus * factor), setKey: false });
    return { typeId: t.typeId, name: t.name, slot: t.implantSlot ?? null, modelled: c !== undefined, bonuses };
  });
  const givers = items.filter((i) => i.bonuses.some((b) => !b.setKey));
  // Totals are told apart by target, as the engine's are: odd-slot givers act on the ship, even-slot givers on the drone skills (one attribute, up to two totals).
  const shipSide = givers.filter((i) => (i.slot ?? 1) % 2 === 1);
  const droneSide = givers.filter((i) => (i.slot ?? 1) % 2 === 0);
  const totalOf = (from: FitImplantBonusItem[], targets: FitImplantTotal['targets']): FitImplantTotal[] => from.length === 0 ? [] : [{
    attributeId: BONUS_ATTR, name: 'Ship Velocity Bonus', unitId: 105, unit: '%', combine: 'percent',
    value: r4((from.reduce((p, i) => p * (1 + i.bonuses[0]!.value / 100), 1) - 1) * 100), typeIds: from.map((i) => i.typeId), targets,
  }];
  const totals: FitImplantTotal[] = [...totalOf(shipSide, [{ kind: 'ship' }]), ...totalOf(droneSide, [{ kind: 'skill', name: 'Drones' }, { kind: 'skill', name: 'Drone Interfacing' }])];
  const sets: FitImplantSetFactor[] = carriers.length === 0 ? [] : [{ setKey: FAKE_SET_KEYS.Crystal, family: 'Crystal', typeIds: carriers.map((t) => t.typeId), factor }];
  return { items, totals, sets, unknown, ignored };
}
const CATALOGUE = [...FAKE_TYPES].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.typeId - b.typeId));

function search(q: Parameters<EngineClient['searchItems']>[0]): { items: ItemRow[]; cursor?: string } {
  if (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 200) throw fail('bad_params', 'limit must be an integer from 1 to 200');
  let offset = 0;
  if (q.cursor !== undefined) {
    offset = /^\d+$/.test(q.cursor) ? Number(q.cursor) : -1;
    if (offset < 0) throw fail('bad_params', 'cursor is not one this engine issued');
  }
  const hull = q.fitsHull === undefined ? undefined : typeById(q.fitsHull);
  if (q.fitsHull !== undefined && !hull?.hull) throw fail('bad_params', 'fitsHull is not a hull');
  if (q.implantSlot !== undefined && (!Number.isInteger(q.implantSlot) || q.implantSlot < 1 || q.implantSlot > 10)) throw fail('bad_params', 'implantSlot must be an integer from 1 to 10');
  if (q.subsystemSlot !== undefined && !['core', 'defensive', 'offensive', 'propulsion'].includes(q.subsystemSlot)) throw fail('bad_params', 'subsystemSlot must be core, defensive, offensive or propulsion');
  const slot = q.slot ?? (q.subsystemSlot !== undefined ? 'subsystem' : undefined);   // subsystemSlot implies slot subsystem
  const words = (q.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const cat = q.category?.toLowerCase();
  const all = CATALOGUE.filter((t) => {
    if (words.some((w) => !t.name.toLowerCase().includes(w))) return false;
    if (cat && t.category.toLowerCase() !== cat) return false;
    if (slot && t.slot !== slot) return false;
    if (q.subsystemSlot !== undefined && t.group !== `${q.subsystemSlot[0]!.toUpperCase()}${q.subsystemSlot.slice(1)} Subsystem`) return false;
    if (q.implantSlot !== undefined && (t.category !== 'Implant' || t.implantSlot !== q.implantSlot)) return false;
    if (q.metaGroups && !q.metaGroups.includes(t.metaTier)) return false;
    if (hull?.hull) {
      if (!t.slot) return false;
      if (t.slot === 'rig' && t.rigSize !== hull.hull.rigSize) return false;
      if (t.slot === 'subsystem' && !t.name.startsWith(hull.name)) return false;
    }
    return true;
  });
  const items = all.slice(offset, offset + q.limit).map(toRow);
  return offset + q.limit < all.length ? { items, cursor: String(offset + q.limit) } : { items };
}

// ---------------------------------------------------------------- solver and jobs (1.16.0)
// Not the real solver: a deterministic stand-in with the contract's shape. A module the pilot cannot use is replaced by the best usable line of a lower meta level
// in its group (or emptied); `downgrade` also steps every line down; `convert` moves the fit onto the target hull and drops what its slots cannot hold. Resource
// violations are never repaired: the fake answers `no_candidate`. Warnings always come back, empty when there is none.

const SOLVE_KINDS = ['refit', 'downgrade', 'convert'];
const MAX_PAIRS_PER_JOB = 5000;
const MAX_JOB_MS = 600_000;
const EVAL_MS = 2;
const WORKERS = 4;
const EVALS = { refit: 40, downgrade: 60, convert: 120 };
const JOB_KEEP_MS = 30 * 60_000;

function checkPolicy(p: SolveParams['policy']): void {
  const stats = new Set<string>();
  for (const g of p?.gates ?? []) {
    if ((g.stat !== 'dps' && g.stat !== 'ehp') || stats.has(g.stat) || !(g.atLeast >= 0 && g.atLeast <= 100)) throw fail('bad_params', 'policy.gates: dps or ehp once each, atLeast 0 to 100');
    stats.add(g.stat);
  }
  if (!p || (p.baseline !== 'flown' && p.baseline !== 'designed')) throw fail('bad_params', 'policy.baseline must be flown or designed');
}
const numbersOf = (ev: Evaluation): FitSolveNumbers => ({
  dps: ev.stats.dps.total, ehp: ev.stats.tank.ehp, capStable: ev.stats.capacitor.stable, valid: !ev.violations.some((v) => v.severity === 'hard'),
});

const badParams = (message: string): Error => fail('bad_params', message);

function solveFit(p: SolveParams): FitSolveResult {
  const shares = damageShares(p.options, badParams);
  if (!SOLVE_KINDS.includes(p.kind)) throw fail('bad_params', 'kind must be refit, downgrade or convert');
  if (p.kind === 'convert' ? !typeById(p.target?.hullTypeId ?? -1)?.hull : p.target !== undefined) throw fail('bad_params', p.kind === 'convert' ? 'convert needs target.hullTypeId, a hull' : 'target is for convert only');
  checkPolicy(p.policy);
  const pilot = pilotOf(p.skills);
  if (!typeById(p.fit.hullTypeId)?.hull) throw fail('bad_params', 'fit.hullTypeId is not a hull');
  const designed = evaluateFit(p.fit, ALLV, true, shares);
  const flown = evaluateFit(p.fit, p.skills, true, shares);
  const base = { designed: numbersOf(designed), flown: numbersOf(flown) };
  const baseline = { ...base, used: p.policy.baseline };
  const done = (status: FitSolveResult['status'], more: Partial<FitSolveResult>): FitSolveResult => ({
    status, changes: [], baseline, warnings: [], capped: false, evaluations: 1 + (p.kind === 'refit' ? 1 : 3), skillsIgnored: pilot.ignored, policy: p.policy, engine: ENGINE, ...more,
  });

  const usable = (t: FakeType): boolean => missingFor(t, pilot.level).length === 0;
  const lower = (t: FakeType): FakeType | undefined => FAKE_TYPES
    .filter((c) => c.category === 'Module' && c.slot === t.slot && c.group === t.group && c.rigSize === t.rigSize && c.metaTier < t.metaTier && usable(c))
    .sort((a, b) => b.metaTier - a.metaTier)[0];
  let modules = p.fit.modules.map((m) => ({ ...m }));
  const changes: FitSolveChange[] = [];
  const missed: FitCanUse['missing'] = [];   // what the pilot lacks for the lines that changed
  const hullId = p.kind === 'convert' ? p.target!.hullTypeId : p.fit.hullTypeId;
  if (p.kind === 'convert') {
    const caps = analyse({ ...p.fit, hullTypeId: hullId, modules: [] }, pilotOf(ALLV)).resources.slots;
    const seen = new Map<SlotGroup, number>();
    modules = sorted(modules).filter((m) => {
      const n = (seen.get(m.group) ?? 0) + 1;
      seen.set(m.group, n);
      if (n <= caps[m.group].capacity) return true;
      changes.push({ group: m.group, index: m.index, from: m.typeId, to: null, downgrade: true });
      return false;
    });
  }
  modules = modules.map((m) => {
    const t = typeById(m.typeId);
    if (!t) return m;
    const lacking = missingFor(t, pilot.level);
    const step = lacking.length > 0 || (p.kind === 'downgrade' && t.metaTier >= 2);
    const to = step ? lower(t) : undefined;
    if (!step || (lacking.length === 0 && !to)) return m;
    for (const x of lacking) {
      const y = missed.find((z) => z.typeId === x.typeId);
      if (!y) missed.push({ ...x }); else if (x.needs > y.needs) y.needs = x.needs;
    }
    const charge = m.chargeTypeId ? typeById(m.chargeTypeId) : undefined;
    const keep = !!(to && charge && chargeLegal(to, charge));
    changes.push({ group: m.group, index: m.index, from: t.typeId, to: to?.typeId ?? null, downgrade: true, ...(charge && !keep ? { chargeFrom: charge.typeId, chargeTo: null } : {}) });
    if (!to) return null;
    const { chargeTypeId: _c, ...rest } = m;
    return { ...rest, typeId: to.typeId, ...(keep ? { chargeTypeId: m.chargeTypeId! } : {}) };
  }).filter((m): m is Mod => m !== null);
  const fit: EngineFit = { ...p.fit, hullTypeId: hullId, modules };
  const ev = evaluateFit(fit, p.skills, true, shares);
  const result = numbersOf(ev);
  const hard = ev.violations.find((v) => v.severity === 'hard');
  const train = trainList(missed, pilot.level).slice(0, 3).map((x) => ({ skillTypeId: x.typeId, level: x.needs }));
  if (hard) {
    return done('no_candidate', { binding: { code: hard.code, ...(hard.use ? { use: hard.use } : {}), ...(hard.skill ? { skill: { typeId: hard.skill.typeId, needs: hard.skill.needs as SkillLevel, has: hard.skill.has as SkillLevel } } : {}) },
      ...(hard.skill ? { train: [{ skillTypeId: hard.skill.typeId, level: hard.skill.needs as SkillLevel, lifts: 'binding' as const }] } : {}) });
  }
  const was = flown.stats.capacitor; const now = ev.stats.capacitor;
  if (was.stable && !now.stable) return done('no_candidate', { binding: { code: 'capacitor' } });
  const ref = base[p.policy.baseline];
  for (const g of p.policy.gates) {
    const reached = ref[g.stat] === 0 ? 100 : Math.round((result[g.stat] / ref[g.stat]) * 100);
    if (reached < g.atLeast) return done('no_candidate', { binding: { code: 'gate', stat: g.stat, reached, atLeast: g.atLeast } });
  }
  const warnings: FitSolveWarning[] = [];
  for (const m of modules) {
    const t = typeById(m.typeId);
    if (t && t.metaTier >= 4) warnings.push({ code: 'officer', group: m.group, index: m.index, typeId: t.typeId, message: `${t.name} is an Officer module.` });
  }
  if (!was.stable && !now.stable && (now.secondsToEmpty ?? 0) < (was.secondsToEmpty ?? 0) * 0.9) {
    warnings.push({ code: 'capacitor', message: 'The capacitor runs out sooner than the fit you fly now.', train });
  }
  return done(changes.some((c) => c.downgrade) ? 'ok_with_downgrades' : 'ok', { fit, changes, result, warnings });
}

interface Job {
  id: string; spec: FitJobSpec; total: number; done: number; state: FitJobState; results: FitJobResult[]; acked: number; issued: number | null;
  counts: FitJobStatus['counts']; failure?: string; endedAt?: number;
}

export function createFakeEngine(opts: FakeEngineOptions = {}): FakeEngine {
  const ready: EngineState = 'ready';
  const clock = opts.now ?? Date.now;
  const jobs = new Map<string, Job>();
  let jobSeq = 0;
  let meta: EngineMeta = META;
  const live = (j: Job): boolean => j.state === 'queued' || j.state === 'running';
  const statusOf = (j: Job): FitJobStatus => ({
    jobId: j.id, state: j.state, total: j.total, done: j.done, counts: { ...j.counts }, unread: j.results.length - j.acked, estimateMs: j.total * Math.ceil(EVAL_MS * EVALS.convert / WORKERS),
    ...(j.failure ? { failure: j.failure } : {}),
    ...(j.endedAt !== undefined ? { endedAt: j.endedAt, expiresAt: j.endedAt + JOB_KEEP_MS } : {}), engine: ENGINE,
  });
  const jobOf = (id: string): Job => { const j = jobs.get(id); if (!j) throw fail('not_found', 'unknown job'); return j; };
  /** Runs up to `n` pairs of the live job (fits outer, hulls inner); a pair that throws ends the job as failed. */
  const step = (j: Job, n: number): void => {
    if (!live(j)) return;
    j.state = 'running';
    while (n-- > 0 && j.done < j.total) {
      const fi = Math.floor(j.done / j.spec.hulls.length); const hull = j.spec.hulls[j.done % j.spec.hulls.length]!;
      const f = j.spec.fits[fi]!;
      try {
        const { engine: _e, closest: _c, ...solve } = solveFit({ kind: 'convert', fit: f.fit, skills: j.spec.skills, policy: j.spec.policy, target: { hullTypeId: hull }, ...(j.spec.options ? { options: j.spec.options } : {}) });
        j.results.push({ ref: f.ref, hullTypeId: hull, solve });
        j.counts[solve.status === 'ok_with_downgrades' ? 'ok_with_downgrades' : solve.status]++;
      } catch (e) {
        j.state = 'failed'; j.failure = `pair ${j.done + 1} (fits[${fi}]): ${(e as EngineError).code}: ${(e as Error).message}`; j.endedAt = clock();
        return;
      }
      j.done++;
    }
    if (j.done >= j.total) { j.state = 'done'; j.endedAt = clock(); }
  };
  const metaFns = new Set<(m: EngineMeta, p: EngineMeta) => void>();
  return {
    onMetaChange: (fn) => { metaFns.add(fn); return () => { metaFns.delete(fn); }; },
    changeMeta(next) { const previous = meta; meta = { ...meta, ...next }; for (const fn of [...metaFns]) fn(meta, previous); },
    state: () => ready,
    onState: () => () => undefined,
    meta: () => meta,
    advanceJobs(pairs = Infinity) { for (const j of jobs.values()) step(j, pairs); },
    endJobs(state) { for (const j of jobs.values()) if (live(j)) { j.state = state; j.endedAt = clock(); } },
    info: async () => ({ ...ENGINE, state: 'ready' as const, engine: ENGINE, evalMs: EVAL_MS, workers: WORKERS, evaluationsPerSolve: EVALS, maxJobMs: MAX_JOB_MS }),
    parse: async (text) => {
      if (text.length > 1024 * 1024) throw fail('too_large', 'text is over 1 MiB');
      return { fits: await parseText(text) };
    },
    render: async (fit, name) => {
      if (name.length > 200) throw fail('bad_params', 'name: at most 200 characters');
      return renderText(fit, name);
    },
    hash: async (fit) => hashes(fit),
    validate: async (fit, skills, _p, options) => {
      const pilot = pilotOf(skills);
      const a = analyse(fit, pilot, options?.train === true && skills.kind === 'levels');
      return { resources: a.resources, violations: a.violations, skillsIgnored: pilot.ignored, engine: ENGINE };
    },
    evaluate: async (fit, skills, options) => evaluateFit(fit, skills, options?.defaultAmmo !== false, damageShares(options, badParams)),
    searchItems: async (q) => search(q),
    itemInfo: async (ids) => {
      if (ids.length > 512) throw fail('too_large', 'itemInfo takes at most 512 ids');
      const m = new Map<number, ItemInfo>();
      for (const id of ids) { const t = typeById(id); if (t) m.set(id, toInfo(t)); }
      return m;
    },
    fromEsi: async (f) => { const r = fromEsiFitting(f); return { ...r, ...(await hashes(r.fit)) }; },
    toEsi: async (fit, name, description) => toEsiBody(fit, name, description),
    requiredSkills: async (typeIds) => {
      checkIds(typeIds, 512);
      const items: FitSkillReq[] = []; const unknown: number[] = [];
      for (const id of typeIds) {
        const t = typeById(id);
        if (!t) { unknown.push(id); continue; }
        items.push({ typeId: id, direct: (t.needs ?? []).map(([s, l]) => [s, l as SkillLevel]), all: skillClosure(t.needs ?? []).map(([s, l]) => [s, l as SkillLevel]) });
      }
      return { items, unknown };
    },
    canUse: async (skills, typeIds) => {
      const pilot = pilotOf(skills);
      checkIds(typeIds, 512);
      const items: FitCanUse[] = []; const unknown: number[] = [];
      for (const id of typeIds) {
        const t = typeById(id);
        if (!t) { unknown.push(id); continue; }
        const missing = missingFor(t, pilot.level);
        items.push({ typeId: id, ok: missing.length === 0, missing });
      }
      return { items, unknown, skillsIgnored: pilot.ignored };
    },
    solve: async (p) => solveFit(p),
    jobStart: async (spec) => {
      pilotOf(spec.skills);
      checkPolicy(spec.policy);
      damageShares(spec.options, badParams);
      const refs = new Set<string>();
      if (spec.kind !== 'convert' || !Array.isArray(spec.fits) || spec.fits.length === 0 || !Array.isArray(spec.hulls) || spec.hulls.length === 0) throw fail('bad_params', 'a convert job needs fits and hulls');
      for (const f of spec.fits) {
        if (typeof f.ref !== 'string' || f.ref.length === 0 || new TextEncoder().encode(f.ref).length > 128 || refs.has(f.ref)) throw fail('bad_params', 'ref: 1 to 128 bytes, once per spec');
        refs.add(f.ref);
      }
      if (spec.hulls.some((h) => !typeById(h)?.hull)) throw fail('bad_params', 'hulls: type ids of hulls');
      const pairs = spec.fits.length * spec.hulls.length;
      const estimateMs = pairs * Math.ceil(EVAL_MS * EVALS.convert / WORKERS);
      if (pairs > MAX_PAIRS_PER_JOB || estimateMs > MAX_JOB_MS) throw fail('too_large', `at most ${MAX_PAIRS_PER_JOB} pairs and ${MAX_JOB_MS} ms`);
      if ([...jobs.values()].some(live)) throw fail('rate_limited', 'one job at a time');
      const j: Job = { id: `job-${++jobSeq}`, spec, total: pairs, done: 0, state: 'queued', results: [], acked: 0, issued: null, counts: { ok: 0, ok_with_downgrades: 0, no_candidate: 0, uncertain: 0 } };
      jobs.set(j.id, j);
      if (!opts.manualJobs) step(j, Infinity);
      return { jobId: j.id, pairs, estimateMs };
    },
    jobStatus: async (jobId) => statusOf(jobOf(jobId)),
    jobPage: async (jobId, limit, cursor) => {
      const j = jobOf(jobId);
      if (j.state === 'expired' || j.state === 'lost') throw fail('not_found', 'the job has expired or was lost');
      if (!Number.isInteger(limit) || limit < 0 || limit > 50) throw fail('bad_params', 'limit: 0 to 50');
      if (cursor !== undefined) {
        const n = /^c(\d+)$/.exec(cursor) ? Number(cursor.slice(1)) : -1;
        if (n < 0 || n !== j.issued) throw fail('bad_params', 'cursor is not the one this job issued last');
        j.acked = n;       // naming the cursor acknowledges everything before it
      }
      const results = j.results.slice(j.acked, j.acked + limit);
      j.issued = j.acked + results.length;
      return { results, cursor: `c${j.issued}` };
    },
    jobCancel: async (jobId) => {
      const j = jobOf(jobId);
      if (live(j)) { j.state = 'cancelled'; j.endedAt = clock(); }
      return statusOf(j);
    },
    implantSets: async () => ({ sets: structuredClone(SETS) }),
    implantBonuses: async (implants) => implantBonuses(implants),
  };
}
