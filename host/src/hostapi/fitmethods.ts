// The host methods of the `fit` namespace. `pick` builds a fresh object from checked fields; `FitCaps`
// limits each plugin; engine errors pass through a closed table. Every refusal of `pick` is `bad_params` (or `too_large`) with the message
// `<path>: <reason>`, so the plugin sees which field was wrong. The engine re-checks what only the SDE can tell (a type id that exists, a ship hull).
import { FIT_CALL_MS, FitEngineError } from '../fitengine';
import type { FitEngineLike, FitMethod } from '../fitengine';
import { isHostError } from '../errors';
import { TokenBuckets } from '../tokenbucket';
import type { CallCtx, Dispatcher } from './registry';
import { fail as hostFail, keepWhole } from './registry';
import type { ApiErrorCode } from '../errors';
import { FitJobs } from './fitjobs';

export const FIT_RATE_PER_SECOND = 50;
export const FIT_MAX_IN_FLIGHT = 4;
export const FIT_CALL_TIMEOUT_MS = FIT_CALL_MS;

/** A host error of the fit bridge: `toApiError` keeps its message whole, so the plugin sees the field name (`text: at most 1 MiB`, `fit: timed out`). */
const fail = (code: ApiErrorCode, message: string): Error & { code: ApiErrorCode } => keepWhole(hostFail(code, message));

const MAX_ID = 2 ** 31 - 1;
const MAX_TEXT_BYTES = 1024 * 1024;
const GROUPS = ['high', 'mid', 'low', 'rig', 'subsystem', 'service'] as const;
const STATES = ['online', 'offline', 'overheat'] as const;
const CATEGORIES = ['ship', 'module', 'charge', 'drone', 'implant', 'subsystem'] as const;
const SKILL_KINDS = ['allV', 'allZero', 'levels'] as const;
const SKILL_BASES = ['allV', 'allZero'] as const;
const SOLVE_KINDS = ['refit', 'downgrade', 'convert'] as const;
const STATS = ['dps', 'ehp'] as const;
const BASELINES = ['flown', 'designed'] as const;
const FROMS = ['request', 'fallback'] as const;
const MAX_PRICES = 512;
const MAX_SKILL_QUERY_IDS = 512;
const MAX_JOB_PAIRS = 5000;
const MAX_REF_BYTES = 128;
const MAX_PAGE_LIMIT = 50;
const JOB_ID = /^[0-9a-f]{32}$/;
/**
 * C0 control characters other than tab, line feed and carriage return. JSON writes each as six bytes (`\u0001`), so a
 * 1 MiB `text` of them would be a 6 MiB request line; no EFT text and no job ref needs them.
 */
const C0_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;
const NAME_CONTROL = /[\u0000-\u001F]/g;
const MSG_CONTROL = 'control characters other than tab, line feed and carriage return';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (path: string, reason: string) => fail('bad_params', `${path}: ${reason}`);
const join = (base: string, key: string): string => (base ? `${base}.${key}` : key);

/** The object at `path`, with no key outside `allowed` (an own `__proto__` key is one). `lenient`: unknown keys are ignored (ESI's shape may grow). */
function object(v: unknown, path: string, allowed: readonly string[], lenient = false): Obj {
  if (!isObj(v)) throw bad(path || 'params', 'must be an object');
  if (!lenient) for (const k of Object.keys(v)) if (!allowed.includes(k)) throw bad(join(path, k), 'not a field of this method');
  return v;
}
function int(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad(path, `must be an integer ${min}..${max}`);
  return v;
}
/** Like `str`, but the limit counts UTF-8 bytes: the engine limits `query` and `cursor` in bytes (cynod/internal/engine/search.go). */
function strBytes(v: unknown, path: string, maxBytes: number): string {
  if (typeof v !== 'string') throw bad(path, 'must be a string');
  if (Buffer.byteLength(v, 'utf8') > maxBytes) throw bad(path, `at most ${maxBytes} bytes`);
  return v;
}
const typeId = (v: unknown, path: string): number => int(v, path, 1, MAX_ID);
function str(v: unknown, path: string, maxChars: number, minChars = 0): string {
  if (typeof v !== 'string') throw bad(path, 'must be a string');
  if (v.length > maxChars) throw bad(path, `at most ${maxChars} characters`);
  if (v.length < minChars) throw bad(path, `at least ${minChars} characters`);
  return v;
}
function oneOf<T extends string>(v: unknown, path: string, list: readonly T[]): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw bad(path, `must be one of ${list.join(', ')}`);
  return v as T;
}
function list(v: unknown, path: string, max: number, min = 0): unknown[] {
  if (!Array.isArray(v)) throw bad(path, 'must be an array');
  if (v.length > max) throw bad(path, `at most ${max} entries`);
  if (v.length < min) throw bad(path, `at least ${min} entries`);
  return v;
}

function pickModule(v: unknown, path: string, seen: Map<string, Set<number>>): Obj {
  const m = object(v, path, ['group', 'index', 'typeId', 'chargeTypeId', 'state', 'mutated']);
  const group = oneOf(m.group, `${path}.group`, GROUPS);
  const index = m.index === null ? null : int(m.index, `${path}.index`, 0, 63);
  if (index !== null) {
    const used = seen.get(group) ?? new Set<number>();
    if (used.has(index)) throw bad(`${path}.index`, `used twice in group ${group}`);
    used.add(index); seen.set(group, used);
  }
  const out: Obj = { group, index, typeId: typeId(m.typeId, `${path}.typeId`) };
  if (m.chargeTypeId !== undefined) out.chargeTypeId = typeId(m.chargeTypeId, `${path}.chargeTypeId`);
  out.state = oneOf(m.state, `${path}.state`, STATES);
  if (m.mutated !== undefined) { if (typeof m.mutated !== 'boolean') throw bad(`${path}.mutated`, 'must be a boolean'); out.mutated = m.mutated; }
  return out;
}

/** An `EngineFit` at `path`, rebuilt field by field. */
function pickFit(v: unknown, path: string): Obj {
  if (v === undefined) throw bad(path, 'is required');
  const f = object(v, path, ['hullTypeId', 'modules', 'drones', 'cargo', 'implants']);
  const hullTypeId = typeId(f.hullTypeId, `${path}.hullTypeId`);
  const seen = new Map<string, Set<number>>();
  const modules = list(f.modules, `${path}.modules`, 64).map((m, i) => pickModule(m, `${path}.modules[${i}]`, seen));
  const drones = list(f.drones, `${path}.drones`, 64).map((d, i) => {
    const p = `${path}.drones[${i}]`;
    const o = object(d, p, ['typeId', 'quantity', 'active']);
    const quantity = int(o.quantity, `${p}.quantity`, 1, MAX_ID);
    return { typeId: typeId(o.typeId, `${p}.typeId`), quantity, active: int(o.active, `${p}.active`, 0, quantity) };
  });
  const cargo = list(f.cargo, `${path}.cargo`, 1024).map((c, i) => {
    const p = `${path}.cargo[${i}]`;
    const o = object(c, p, ['typeId', 'quantity']);
    return { typeId: typeId(o.typeId, `${p}.typeId`), quantity: int(o.quantity, `${p}.quantity`, 1, MAX_ID) };
  });
  const implants = list(f.implants, `${path}.implants`, 32).map((id, i) => typeId(id, `${path}.implants[${i}]`));
  return { hullTypeId, modules, drones, cargo, implants };
}

export interface PickedSkills { kind: 'allV' | 'allZero' | 'levels'; levels?: Array<[number, number]>; base?: 'allV' | 'allZero'; implants?: number[] }
/** At most 1,000 `levels` pairs, no id twice; at most 10 implants (the pilot's active clone). */
const MAX_SKILL_PAIRS = 1000;
const MAX_SKILL_IMPLANTS = 10;
/**
 * `SkillInput` (API 1.16.0): `allV`, `allZero` or `levels`, each with optional `implants`. Rebuilt field by field. `levels` and `base` (1.18.0: `allV` or `allZero`, the level of an unlisted skill) belong to kind `levels` alone.
 * What only the SDE can tell (an unknown skill or implant id) is the engine's: it ignores the id and counts it in `skillsIgnored`.
 */
function pickSkills(v: unknown, path = 'skills'): PickedSkills {
  if (v === undefined) throw bad(path, 'is required');
  const s = object(v, path, ['kind', 'levels', 'base', 'implants']);
  const kind = oneOf(s.kind, `${path}.kind`, SKILL_KINDS);
  const out: PickedSkills = { kind };
  if (kind === 'levels') {
    const seen = new Set<number>();
    out.levels = list(s.levels, `${path}.levels`, MAX_SKILL_PAIRS).map((pair, i) => {
      const p = `${path}.levels[${i}]`;
      const a = list(pair, p, 2, 2);
      const id = typeId(a[0], p);
      const level = int(a[1], p, 0, 5);
      if (seen.has(id)) throw bad(p, 'skill id listed twice');
      seen.add(id);
      return [id, level] as [number, number];
    });
  } else if (s.levels !== undefined) throw bad(`${path}.levels`, 'only with kind levels');
  if (s.base !== undefined) {
    if (kind !== 'levels') throw bad(`${path}.base`, 'only with kind levels');
    out.base = oneOf(s.base, `${path}.base`, SKILL_BASES);
  }
  if (s.implants !== undefined) out.implants = list(s.implants, `${path}.implants`, MAX_SKILL_IMPLANTS).map((id, i) => typeId(id, `${path}.implants[${i}]`));
  return out;
}

// One `pick` per method.
export const pickNone = (raw: unknown): undefined => {
  if (raw === undefined || raw === null) return undefined;
  object(raw, '', []);
  return undefined;
};
export const pickParse = (raw: unknown): { text: string } => {
  const o = object(raw, '', ['text']);
  if (typeof o.text !== 'string') throw bad('text', 'must be a string');
  if (Buffer.byteLength(o.text, 'utf8') > MAX_TEXT_BYTES) throw fail('too_large', 'text: at most 1 MiB');
  if (C0_CONTROL.test(o.text)) throw bad('text', MSG_CONTROL);
  return { text: o.text };
};
export const pickRender = (raw: unknown): { fit: unknown; name: string; format: 'eft' } => {
  const o = object(raw, '', ['fit', 'name', 'format']);
  const fit = pickFit(o.fit, 'fit');
  const name = str(o.name, 'name', 200).replace(NAME_CONTROL, ' '); // the name is one header line: every C0 control (tab, LF and CR too) becomes a space, so render output never trips parse's refusal
  if (o.format !== 'eft') throw bad('format', 'must be eft');
  return { fit, name, format: 'eft' };
};
export const pickHash = (raw: unknown): { fit: unknown } => {
  const o = object(raw, '', ['fit']);
  return { fit: pickFit(o.fit, 'fit') };
};
export const pickSearchItems = (raw: unknown): Record<string, unknown> => {
  const o = object(raw, '', ['query', 'category', 'slot', 'metaGroups', 'fitsHull', 'implantSlot', 'subsystemSlot', 'limit', 'cursor']);
  if (o.limit === undefined) throw bad('limit', 'is required');
  const out: Obj = { limit: int(o.limit, 'limit', 1, 200) };
  if (o.query !== undefined) out.query = strBytes(o.query, 'query', 100);
  if (o.category !== undefined) out.category = oneOf(o.category, 'category', CATEGORIES);
  if (o.slot !== undefined) out.slot = oneOf(o.slot, 'slot', GROUPS);
  if (o.metaGroups !== undefined) out.metaGroups = list(o.metaGroups, 'metaGroups', 16).map((g, i) => int(g, `metaGroups[${i}]`, 1, MAX_ID));
  if (o.fitsHull !== undefined) out.fitsHull = typeId(o.fitsHull, 'fitsHull');
  if (o.implantSlot !== undefined) out.implantSlot = int(o.implantSlot, 'implantSlot', 1, 10);   // 1.20.0
  if (o.subsystemSlot !== undefined) out.subsystemSlot = oneOf(o.subsystemSlot, 'subsystemSlot', ['core', 'defensive', 'offensive', 'propulsion']);   // 1.20.0
  if (o.cursor !== undefined) out.cursor = strBytes(o.cursor, 'cursor', 100);
  return out;
};
export const pickItemInfo = (raw: unknown): { typeIds: number[] } => {
  const o = object(raw, '', ['typeIds']);
  if (!Array.isArray(o.typeIds)) throw bad('typeIds', 'must be an array');
  if (o.typeIds.length > 512) throw fail('too_large', 'typeIds: at most 512');
  const ids = list(o.typeIds, 'typeIds', 512, 1).map((id, i) => typeId(id, `typeIds[${i}]`));
  return { typeIds: ids };
};
/** A damage pattern id (lower-case start, inner capitals allowed: `rogueDrones`); the engine knows the list (and says `bad_params` at `options.damagePattern` for an id it does not have). */
const damagePattern = (v: unknown, path: string): string => {
  const id = str(v, path, 32, 1);
  if (!/^[a-z][A-Za-z0-9_]*$/.test(id)) throw bad(path, 'must be a damage pattern id');
  return id;
};
const WEIGHT_KEYS = ['em', 'thermal', 'kinetic', 'explosive'] as const;
/** `FitDamageWeights`: exactly the four keys, each a finite number. The engine does the rest (negative, a sum of 0, both a pattern and weights: `bad_params`). */
const damageWeights = (v: unknown, path: string): Obj => {
  const w = object(v, path, WEIGHT_KEYS);
  const out: Obj = {};
  for (const k of WEIGHT_KEYS) {
    const x = w[k];
    if (x === undefined) throw bad(join(path, k), 'is required');
    if (typeof x !== 'number' || !Number.isFinite(x)) throw bad(join(path, k), 'must be a finite number');
    out[k] = x;
  }
  return out;
};
const bool = (v: unknown, path: string): boolean => { if (typeof v !== 'boolean') throw bad(path, 'must be a boolean'); return v; };
/** `FitEvaluateOptions`; `prices` joins them for a solve. */
function pickOptions(v: unknown, path: string, withPrices: boolean): Obj {
  const op = object(v, path, withPrices ? ['defaultAmmo', 'damagePattern', 'damageWeights', 'prices'] : ['defaultAmmo', 'damagePattern', 'damageWeights']);
  const out: Obj = {};
  if (op.defaultAmmo !== undefined) out.defaultAmmo = bool(op.defaultAmmo, join(path, 'defaultAmmo'));
  if (op.damagePattern !== undefined) out.damagePattern = damagePattern(op.damagePattern, join(path, 'damagePattern'));
  if (op.damageWeights !== undefined) out.damageWeights = damageWeights(op.damageWeights, join(path, 'damageWeights'));
  if (op.prices !== undefined) {
    const seen = new Set<number>();
    out.prices = list(op.prices, join(path, 'prices'), MAX_PRICES).map((pair, i) => {
      const p = `${join(path, 'prices')}[${i}]`;
      const a = list(pair, p, 2, 2);
      const id = typeId(a[0], p);
      const isk = a[1];
      if (typeof isk !== 'number' || !Number.isFinite(isk) || isk < 0) throw bad(p, 'must be a type id and a price of 0 or more');
      if (seen.has(id)) throw bad(p, 'type id listed twice');
      seen.add(id);
      return [id, isk] as [number, number];
    });
  }
  return out;
}
export const pickEvaluate = (raw: unknown): { fit: unknown; skills: PickedSkills; options?: Obj } => {
  const o = object(raw, '', ['fit', 'skills', 'options']);
  const fit = pickFit(o.fit, 'fit');
  const skills = pickSkills(o.skills);
  if (o.options === undefined) return { fit, skills };
  return { fit, skills, options: pickOptions(o.options, 'options', false) };
};
export const pickValidate = (raw: unknown): { fit: unknown; skills: PickedSkills; options?: { train?: boolean } } => {
  const o = object(raw, '', ['fit', 'skills', 'options']);
  const fit = pickFit(o.fit, 'fit');
  const skills = pickSkills(o.skills);
  if (o.options === undefined) return { fit, skills };
  const op = object(o.options, 'options', ['train']);
  const options: { train?: boolean } = {};
  if (op.train !== undefined) options.train = bool(op.train, 'options.train');
  return { fit, skills, options };
};
/** A list of 1 to 512 type ids. Over 512 is `bad_params` here, as the engine says it for these two methods (`itemInfo` says `too_large`). */
const skillQueryIds = (v: unknown): number[] => list(v, 'typeIds', MAX_SKILL_QUERY_IDS, 1).map((id, i) => typeId(id, `typeIds[${i}]`));
export const pickRequiredSkills = (raw: unknown): { typeIds: number[] } => {
  const o = object(raw, '', ['typeIds']);
  return { typeIds: skillQueryIds(o.typeIds) };
};
export const pickCanUse = (raw: unknown): { skills: PickedSkills; typeIds: number[] } => {
  const o = object(raw, '', ['skills', 'typeIds']);
  return { skills: pickSkills(o.skills), typeIds: skillQueryIds(o.typeIds) };
};
/** `FitSolvePolicy`: all five fields are required; at most one gate per stat; `atLeast` 0 to 100. */
function pickPolicy(v: unknown, path: string): Obj {
  if (v === undefined) throw bad(path, 'is required');
  const p = object(v, path, ['gates', 'baseline', 'allowT2toT1', 'allowRigChanges', 'from']);
  const seen = new Set<string>();
  const gates = list(p.gates, `${path}.gates`, 2).map((g, i) => {
    const gp = `${path}.gates[${i}]`;
    const o = object(g, gp, ['stat', 'atLeast']);
    const stat = oneOf(o.stat, `${gp}.stat`, STATS);
    if (seen.has(stat)) throw bad(`${gp}.stat`, 'listed twice');
    seen.add(stat);
    const atLeast = o.atLeast;
    if (typeof atLeast !== 'number' || !Number.isFinite(atLeast) || atLeast < 0 || atLeast > 100) throw bad(`${gp}.atLeast`, 'must be a number 0..100');
    return { stat, atLeast };
  });
  return { gates, baseline: oneOf(p.baseline, `${path}.baseline`, BASELINES), allowT2toT1: bool(p.allowT2toT1, `${path}.allowT2toT1`),
    allowRigChanges: bool(p.allowRigChanges, `${path}.allowRigChanges`), from: oneOf(p.from, `${path}.from`, FROMS) };
}
const optionsOf = (v: unknown, path: string): Obj | undefined => (v === undefined ? undefined : pickOptions(v, path, true));
export const pickSolve = (raw: unknown): Record<string, unknown> => {
  const o = object(raw, '', ['kind', 'fit', 'skills', 'policy', 'target', 'options']);
  const kind = oneOf(o.kind, 'kind', SOLVE_KINDS);
  const out: Obj = { kind, fit: pickFit(o.fit, 'fit'), skills: pickSkills(o.skills), policy: pickPolicy(o.policy, 'policy') };
  if (kind === 'convert') {
    if (o.target === undefined) throw bad('target', 'required for kind convert');
    out.target = { hullTypeId: typeId(object(o.target, 'target', ['hullTypeId']).hullTypeId, 'target.hullTypeId') };
  } else if (o.target !== undefined) throw bad('target', 'only with kind convert');
  const options = optionsOf(o.options, 'options');
  if (options) out.options = options;
  return out;
};
/** `jobId`: what the engine hands out, 32 lower-case hex digits. */
const jobId = (v: unknown): string => {
  if (typeof v !== 'string' || !JOB_ID.test(v)) throw bad('jobId', 'not a job id');
  return v;
};
export const pickJobStart = (raw: unknown): { spec: Record<string, unknown> } => {
  const o = object(raw, '', ['spec']);
  if (o.spec === undefined) throw bad('spec', 'is required');
  const s = object(o.spec, 'spec', ['kind', 'fits', 'hulls', 'skills', 'policy', 'options']);
  if (s.kind !== 'convert') throw bad('spec.kind', 'must be convert');
  // More than MAX_JOB_PAIRS pairs is `too_large` whichever list is long (the engine answers the same), so there is no per-list cap below the product: a list
  // cannot be longer than the 2 MiB the dispatcher admits for the whole request (checked before `pick`), and the product of any two such lists is a number.
  const fits = list(s.fits, 'spec.fits', Infinity, 1);
  const hullIds = list(s.hulls, 'spec.hulls', Infinity, 1);
  if (fits.length * hullIds.length > MAX_JOB_PAIRS) throw fail('too_large', `spec: at most ${MAX_JOB_PAIRS} pairs (fits x hulls)`);
  const refs = new Set<string>();
  const outFits = fits.map((f, i) => {
    const p = `spec.fits[${i}]`;
    const x = object(f, p, ['ref', 'fit']);
    const ref = strBytes(x.ref, `${p}.ref`, MAX_REF_BYTES);
    if (ref === '') throw bad(`${p}.ref`, `must be 1 to ${MAX_REF_BYTES} bytes`);
    if (C0_CONTROL.test(ref)) throw bad(`${p}.ref`, MSG_CONTROL);
    if (refs.has(ref)) throw bad(`${p}.ref`, 'listed twice');
    refs.add(ref);
    return { ref, fit: pickFit(x.fit, `${p}.fit`) };
  });
  const seenHull = new Set<number>();
  const hulls = hullIds.map((h, i) => {
    const id = typeId(h, `spec.hulls[${i}]`);
    if (seenHull.has(id)) throw bad(`spec.hulls[${i}]`, 'listed twice');
    seenHull.add(id);
    return id;
  });
  const spec: Obj = { kind: 'convert', fits: outFits, hulls, skills: pickSkills(s.skills, 'spec.skills'), policy: pickPolicy(s.policy, 'spec.policy') };
  const options = optionsOf(s.options, 'spec.options');
  if (options) spec.options = options;
  return { spec };
};
export const pickJobId = (raw: unknown): { jobId: string } => {
  const o = object(raw, '', ['jobId']);
  return { jobId: jobId(o.jobId) };
};
export const pickJobPage = (raw: unknown): { jobId: string; cursor?: string; limit: number } => {
  const o = object(raw, '', ['jobId', 'cursor', 'limit']);
  const id = jobId(o.jobId);
  if (o.limit === undefined) throw bad('limit', 'is required');
  const out: { jobId: string; cursor?: string; limit: number } = { jobId: id, limit: int(o.limit, 'limit', 0, MAX_PAGE_LIMIT) };
  if (o.cursor !== undefined) out.cursor = strBytes(o.cursor, 'cursor', 100);
  return out;
};
export const pickFromEsi = (raw: unknown): { fitting: unknown } => {
  const o = object(raw, '', ['fitting']);
  if (o.fitting === undefined) throw bad('fitting', 'is required');
  const f = object(o.fitting, 'fitting', [], true);        // ESI's shape may grow: unknown keys of the fitting and its items are dropped
  const fitting: Obj = {};
  if (f.fitting_id !== undefined) fitting.fitting_id = int(f.fitting_id, 'fitting.fitting_id', 0, Number.MAX_SAFE_INTEGER);
  fitting.name = str(f.name, 'fitting.name', 256);
  fitting.description = str(f.description, 'fitting.description', 4096);
  fitting.ship_type_id = typeId(f.ship_type_id, 'fitting.ship_type_id');
  fitting.items = list(f.items, 'fitting.items', 1024).map((it, i) => {
    const p = `fitting.items[${i}]`;
    const x = object(it, p, [], true);
    return { type_id: typeId(x.type_id, `${p}.type_id`), flag: str(x.flag, `${p}.flag`, 64, 1), quantity: int(x.quantity, `${p}.quantity`, 1, MAX_ID) };
  });
  return { fitting };
};
export const pickToEsi = (raw: unknown): { fit: unknown; name: string; description: string } => {
  const o = object(raw, '', ['fit', 'name', 'description']);
  const fit = pickFit(o.fit, 'fit');
  return { fit, name: str(o.name, 'name', 1000), description: str(o.description, 'description', 10000) };
};
/** 1.21.0: `implants` is 1 to 10 type ids (each a positive int32); an empty list or an eleventh id is `bad_params`; an unknown field is refused. */
export const pickImplantBonuses = (raw: unknown): { implants: number[] } => {
  const o = object(raw, '', ['implants']);
  return { implants: list(o.implants, 'implants', 10, 1).map((id, i) => typeId(id, `implants[${i}]`)) };
};
/** The pick of a method by its bare name. */
export const FIT_PICKS: Record<FitMethod, (raw: unknown) => unknown> = {
  info: pickNone, parse: pickParse, render: pickRender, hash: pickHash, searchItems: pickSearchItems,
  itemInfo: pickItemInfo, evaluate: pickEvaluate, validate: pickValidate, fromEsi: pickFromEsi, toEsi: pickToEsi,
  requiredSkills: pickRequiredSkills, canUse: pickCanUse, solve: pickSolve, jobStart: pickJobStart, jobStatus: pickJobId, jobPage: pickJobPage, jobCancel: pickJobId,
  implantSets: pickNone, implantBonuses: pickImplantBonuses,
};

/** Per-plugin limits (4.5): 50 calls a second, 4 in flight. Never queues: a call over a cap fails at once with `rate_limited`. */
export class FitCaps {
  private buckets: TokenBuckets;
  private inFlight = new Map<string, { n: number }>();
  constructor(now: () => number = Date.now) { this.buckets = new TokenBuckets(FIT_RATE_PER_SECOND, now); }
  /** Takes a token and an in-flight slot for `pluginId` (throws `rate_limited` otherwise); the returned function frees the slot (idempotent). */
  begin(pluginId: string): () => void {
    if (!this.buckets.take(pluginId)) throw fail('rate_limited', `fit: at most ${FIT_RATE_PER_SECOND} calls a second`);
    // A slot is released against the record it was taken from, so a release after `forget` cannot free a slot of the plugin's next life.
    const rec = this.inFlight.get(pluginId) ?? { n: 0 };
    if (rec.n >= FIT_MAX_IN_FLIGHT) throw fail('rate_limited', `fit: at most ${FIT_MAX_IN_FLIGHT} calls in flight`);
    rec.n++;
    this.inFlight.set(pluginId, rec);
    let done = false;
    return () => { if (!done) { done = true; rec.n--; } };
  }
  /**
   * The page stopped or reloaded, or the plugin was unloaded: drops its bucket and in-flight count. The caps are per page generation: a job call (`jobStart`,
   * `jobStatus`, `jobPage`, `jobCancel`) survives `forget` while its slot is gone, so the old page's job call may run beside four of the new
   * page's. The release of the old slot is against its own record and never frees a slot of the new count.
   */
  forget(pluginId: string): void { this.buckets.delete(pluginId); this.inFlight.delete(pluginId); }
}

const BAD_PARAMS_SHAPE = /^[A-Za-z0-9_.[\]]+: /;
/** The closed error table of 4.6: what a plugin sees of whatever the engine bridge threw. Host errors pass as they are; engine errors by code. */
export function mapFitError(err: unknown): Error {
  if (isHostError(err)) return keepWhole(err as Error);
  if (err instanceof FitEngineError) {
    // The engine's own text passes when it starts with a field path (`spec.fits[2].ref: listed twice`): it names a field of the request, never a path or a name
    // of this computer. Any other text is replaced by a fixed one.
    const shaped = BAD_PARAMS_SHAPE.test(err.message);
    const text = err.message.slice(0, 200);
    switch (err.code) {
      case 'bad_params': return shaped ? fail('bad_params', text) : fail('bad_params', 'fit: the engine refused the parameters');
      case 'too_large': return shaped ? fail('too_large', text) : fail('too_large', 'fit: result is larger than 4 MiB');
      case 'not_found': return fail('not_found', 'jobId: no such job');
      case 'rate_limited': return shaped ? fail('rate_limited', text) : fail('rate_limited', 'fit: too many jobs are waiting');
    }
  }
  return fail('internal', 'the fitting engine failed');
}

export interface FitHandle {
  /** The plugin's page stopped or reloaded (or the plugin was unloaded): drops its caps and its engine calls but the job calls. Its jobs stay. */
  forget(pluginId: string): void;
  /** Drops every job of the plugin in the engine and forgets them: uninstall, the `fit` grant withdrawn, Characters revoked or narrowed. Never rejects. */
  purge(pluginId: string): Promise<void>;
  /** The job records (the supervisor's hold check feeds `noteHeld` through `FitEngineLike.onJobsHeld`). */
  readonly jobs: FitJobs;
}
/** Registers `fit.info` ... `fit.jobCancel` (feature `fit`). Returns the handle `plugins.ts` calls on unload: `forget` drops the plugin's caps and calls `engine.forget`. `opts.now` is for tests. */
export function registerFitMethods(d: Dispatcher, engine: FitEngineLike, opts: { now?: () => number } = {}): FitHandle {
  const caps = new FitCaps(opts.now);
  const jobs = new FitJobs(engine);
  engine.onJobsHeld?.(resp => jobs.noteHeld(resp));   // every answer of the supervisor's hold check updates the job records
  const guarded = async (ctx: CallCtx, call: () => Promise<unknown>): Promise<unknown> => {
    const release = caps.begin(ctx.manifest.id);
    try { return await call(); } catch (e) { throw mapFitError(e); } finally { release(); }
  };
  const runOf = (method: FitMethod, ctx: CallCtx, p: unknown): Promise<unknown> => {
    const pluginId = ctx.manifest.id;
    switch (method) {
      case 'info': return engine.info(pluginId);
      case 'jobStart': return jobs.start(pluginId, p);
      case 'jobStatus': return jobs.status(pluginId, p as { jobId: string });
      case 'jobPage': return jobs.page(pluginId, p);
      case 'jobCancel': return jobs.cancel(pluginId, p as { jobId: string });
      default: return engine.call(method, p, { pluginId, timeoutMs: FIT_CALL_TIMEOUT_MS });
    }
  };
  for (const method of (Object.keys(FIT_PICKS) as FitMethod[])) {
    d.register<unknown, unknown>({ name: `fit.${method}`, feature: 'fit', pick: FIT_PICKS[method], run: (ctx, p) => guarded(ctx, () => runOf(method, ctx, p)) });
  }
  return {
    forget(pluginId: string) { caps.forget(pluginId); jobs.forget(pluginId); engine.forget(pluginId); },
    purge: (pluginId: string) => jobs.purge(pluginId),
    jobs,
  };
}
