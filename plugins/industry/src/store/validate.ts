// Strict validators for every stored family. A value passes only with known fields of the right type: an unknown field is a
// problem, never passed through. Each validator returns the problems found ([] = valid); the Store refuses a write with any.
import { keyFamily } from './keys.js';
import { FACTS_CHUNK_MAX, fitsChunk } from './budget.js';
import { ACTIVITIES, BLOCKED_CHOICES, ESI_FIELDS, FACT_KINDS, HUBS, PLAN_INPUT_KEYS, PLAN_OUTPUT_KEYS } from './schema.js';
import { isUuid7 } from './uuid7.js';
import { STAGES } from './stages.js';
import { ISK_DIGITS_MAX, isIsk } from './isk.js';
import { LABEL_MAX } from '../facilities/label.js';

export type Problem = { path: string; reason: string };
type Check = (v: unknown, path: string, out: Problem[]) => void;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

const int = (min: number, max: number = Number.MAX_SAFE_INTEGER): Check => (v, p, out) => {
  if (!Number.isSafeInteger(v) || (v as number) < min || (v as number) > max) out.push({ path: p, reason: `an integer ${min}..${max}` });
};
const str = (min: number, max: number): Check => (v, p, out) => {
  if (typeof v !== 'string' || v.length < min || v.length > max) out.push({ path: p, reason: `a string of ${min}..${max} characters` });
};
const bool: Check = (v, p, out) => { if (typeof v !== 'boolean') out.push({ path: p, reason: 'a boolean' }); };
const oneOf = (values: readonly unknown[]): Check => (v, p, out) => {
  if (!values.includes(v)) out.push({ path: p, reason: `one of ${values.join('|')}` });
};
/** ISK in hundredths as a decimal string (isk.ts): never a number, which loses exactness above 2^53. */
const isk: Check = (v, p, out) => {
  if (!isIsk(v)) out.push({ path: p, reason: `an ISK decimal string of 1..${ISK_DIGITS_MAX} digits, no sign or leading zero` });
};
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const iso: Check = (v, p, out) => {
  if (typeof v !== 'string' || !ISO_RE.test(v) || Number.isNaN(Date.parse(v))) out.push({ path: p, reason: 'an ISO 8601 UTC time' });
};
const uuid: Check = (v, p, out) => { if (!isUuid7(v)) out.push({ path: p, reason: 'a UUIDv7' }); };
const arr = (item: Check, max: number, min = 0): Check => (v, p, out) => {
  if (!Array.isArray(v) || v.length < min || v.length > max) { out.push({ path: p, reason: `an array of ${min}..${max} items` }); return; }
  v.forEach((x, i) => item(x, `${p}[${i}]`, out));
};
const record = (keyOk: (k: string) => boolean, keyReason: string, value: Check, max = 100_000): Check => (v, p, out) => {
  if (!isObj(v)) { out.push({ path: p, reason: 'an object' }); return; }
  const ks = Object.keys(v);
  if (ks.length > max) out.push({ path: p, reason: `at most ${max} entries` });
  for (const k of ks) {
    if (!keyOk(k)) out.push({ path: `${p}.${k}`, reason: keyReason });
    else value(v[k], `${p}.${k}`, out);
  }
};
const TYPE_ID_RE = /^[1-9][0-9]{0,9}$/;
const typeIdKey = (k: string): boolean => TYPE_ID_RE.test(k);
const activityKey = (k: string): boolean => (ACTIVITIES as readonly string[]).includes(k);

type Fields = Record<string, Check>;
/** A strict object: every required field present, optional fields checked when present, any other field refused. */
const obj = (required: Fields, optional: Fields = {}, unknownReason = 'an unknown field'): Check => (v, p, out) => {
  if (!isObj(v)) { out.push({ path: p, reason: 'an object' }); return; }
  for (const [k, c] of Object.entries(required)) {
    if (!Object.hasOwn(v, k)) out.push({ path: `${p}.${k}`, reason: 'required' });
    else c(v[k], `${p}.${k}`, out);
  }
  for (const [k, c] of Object.entries(optional)) if (Object.hasOwn(v, k)) c(v[k], `${p}.${k}`, out);
  for (const k of Object.keys(v)) if (!Object.hasOwn(required, k) && !Object.hasOwn(optional, k)) out.push({ path: `${p}.${k}`, reason: unknownReason });
};

const run = (c: Check, v: unknown): Problem[] => { const out: Problem[] = []; c(v, '$', out); return out; };

// ---- meta ----
const metaCheck = obj(
  { schema: int(1), createdAt: iso, quotaBytesSeen: int(0) },
  { lastReset: obj({ at: iso, reason: str(1, 200) }) },
);
export const validateMeta = (v: unknown): Problem[] => run(metaCheck, v);

// ---- settings ----
/** The most pilots a slot-limit map names. */
export const SLOT_LIMITS_MAX = 64;
/** The most slots one kind may hold in a limit; the Defaults panel refuses a cell above it. */
export const SLOT_MAX = 500;
const CHAR_ID_RE = /^[1-9][0-9]{0,15}$/;
const charIdKey = (k: string): boolean => CHAR_ID_RE.test(k) && Number.isSafeInteger(Number(k));
/** Character id -> slots per kind, each 0..500; a kind left out is not limited. Shared by Settings.defaults and a project's assume. */
const slotLimits = record(charIdKey, 'a character id', obj({}, { manufacturing: int(0, SLOT_MAX), science: int(0, SLOT_MAX), reactions: int(0, SLOT_MAX) }), SLOT_LIMITS_MAX);
/** What a new project copies; the haul values are the fixed-point integers of prices/basis.ts Haul. */
const defaultsCheck = obj({}, {
  side: oneOf(['sell', 'buy']),
  haul: obj({}, { rateH: int(0), feeE4: int(0, 10_000), maxM3E4: int(0), minRewardH: int(0) }),
  slotLimits,
});
const settingsCheck = obj({}, {
  priceBasis: oneOf(['depth', 'estimate']),
  ownPrices: record(typeIdKey, 'a type id', isk),
  blacklist: arr(int(1), 10_000),
  inventionConfidence: int(0, 10_000),
  defaultFacility: record(activityKey, 'an activity id', uuid),
  assist: bool,
  priority: arr(uuid, 1000),
  notifications: obj({}, { jobFinished: bool, stepUnblocked: bool, stockShort: bool }),
  hub: oneOf(HUBS),
  defaults: defaultsCheck,
});
export const validateSettings = (v: unknown): Problem[] => run(settingsCheck, v);

// ---- market (my market) ----
/** The longest ESI name kept, in code points. */
export const MARKET_NAME_MAX = 100;
/** The longest ESI name kept, in UTF-8 bytes once JSON-encoded (quotes excluded): keeps the whole `market` entry under 300 bytes. */
export const MARKET_NAME_BYTES_MAX = 160;
// Refuses every character the host's display-text rule (host/src/manifest.ts CONTROL) refuses: control, format (bidi,
// zero-width), line or paragraph separator, private-use, surrogate, unassigned, braille blank and default-ignorable. It is
// stricter than the host, which lets U+FE0E/U+FE0F and U+200D through inside emoji: those are refused here. At least one
// visible character is required.
const NAME_REFUSED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}\p{Cn}\u2800\p{Default_Ignorable_Code_Point}]/u;
const NAME_VISIBLE = /[\p{L}\p{N}\p{S}\p{P}]/u;
/** The stored size of one name: UTF-8 bytes once JSON-encoded, quotes excluded. Additive over code points. */
const nameBytes = (s: string): number => new TextEncoder().encode(JSON.stringify(s)).length - 2;
const esiName: Check = (v, p, out) => {
  const ok = typeof v === 'string' && [...v].length <= MARKET_NAME_MAX && !NAME_REFUSED.test(v) && NAME_VISIBLE.test(v)
    && nameBytes(v) <= MARKET_NAME_BYTES_MAX;
  if (!ok) {
    out.push({ path: p, reason: `a name of 1..${MARKET_NAME_MAX} characters (${MARKET_NAME_BYTES_MAX} bytes) with a visible character and no control, bidi or invisible character` });
  }
};
/**
 * A name `validateMarket` accepts, made from a raw ESI station or structure name, so a name the validator refuses never
 * blocks picking that market: refused characters are dropped, the rest trimmed and cut to MARKET_NAME_MAX code points and
 * MARKET_NAME_BYTES_MAX bytes on whole code points (never half a surrogate pair), then trimmed again. When nothing visible
 * is left (or `raw` is not a string) the name is "Station <id>" or "Structure <id>".
 */
export function marketName(raw: string, id: number, kind: 'station' | 'structure'): string {
  const fallback = `${kind === 'station' ? 'Station' : 'Structure'} ${id}`;
  if (typeof raw !== 'string') return fallback;
  const kept = [...raw].filter(c => !NAME_REFUSED.test(c)).join('').trim();
  let out = '';
  let count = 0;
  let bytes = 0;
  for (const c of kept) {
    const b = nameBytes(c);
    if (count + 1 > MARKET_NAME_MAX || bytes + b > MARKET_NAME_BYTES_MAX) break;
    out += c;
    count += 1;
    bytes += b;
  }
  out = out.trim();
  return NAME_VISIBLE.test(out) ? out : fallback;
}
const id = int(1);
const MARKET_KINDS: Record<string, Check> = {
  hub: obj({ v: oneOf([1]), kind: oneOf(['hub']), hub: oneOf(HUBS) }),
  station: obj({ v: oneOf([1]), kind: oneOf(['station']), stationId: id, systemId: id, regionId: id, name: esiName }),
  structure: obj({ v: oneOf([1]), kind: oneOf(['structure']), structureId: id, name: esiName, characterId: id }),
};
const marketCheck: Check = (v, p, out) => {
  if (!isObj(v)) { out.push({ path: p, reason: 'an object' }); return; }
  const k = v.kind;
  if (typeof k !== 'string' || !Object.hasOwn(MARKET_KINDS, k)) { out.push({ path: `${p}.kind`, reason: `one of ${Object.keys(MARKET_KINDS).join('|')}` }); return; }
  MARKET_KINDS[k]!(v, p, out);
};
/** One MyMarket value (schema.ts): v 1, a known kind, only that kind's fields. */
export const validateMarket = (v: unknown): Problem[] => run(marketCheck, v);

// ---- facility ----
const SOURCE_FIELDS = [
  'label', 'kind', 'structureTypeId', 'structureId', 'stationId', 'systemId', 'security', 'services', 'rigTypeIds', 'taxE4',
  'activityTaxE4', 'costIndexE4', 'sovUpgradeConfirmed', 'exordium', 'rigOverlap',
] as const;
const facilityShape = obj({
  id: uuid,
  label: str(1, LABEL_MAX),
  kind: oneOf(['structure', 'npc']),
  systemId: int(1),
  security: oneOf(['high', 'low', 'null']),
  rigTypeIds: arr(int(1), 3),
  source: record(k => (SOURCE_FIELDS as readonly string[]).includes(k), 'a profile field', oneOf(['esi', 'user', 'sde'])),
}, {
  structureTypeId: int(1),
  structureId: int(1),
  stationId: int(1),
  services: arr(int(1), 50),
  taxE4: int(0, 10_000),
  activityTaxE4: record(activityKey, 'an activity id', int(0, 10_000)),
  costIndexE4: record(activityKey, 'an activity id', int(0, 10_000)),
  sovUpgradeConfirmed: bool,
  exordium: bool,
  rigOverlap: oneOf(['multiply', 'sum', 'strongest']),
  prefilledAt: iso,
});
export function validateFacility(v: unknown, keyId?: string): Problem[] {
  const out = run(facilityShape, v);
  if (out.length || !isObj(v)) return out;
  if (keyId !== undefined && v.id !== keyId) out.push({ path: '$.id', reason: 'the id in the key' });
  if (v.kind === 'npc') {
    if (v.stationId === undefined) out.push({ path: '$.stationId', reason: 'required for an NPC station' });
    for (const k of ['structureTypeId', 'structureId'] as const) if (v[k] !== undefined) out.push({ path: `$.${k}`, reason: 'not for an NPC station' });
  } else {
    if (v.structureTypeId === undefined) out.push({ path: '$.structureTypeId', reason: 'required for a structure' });
    if (v.stationId !== undefined) out.push({ path: '$.stationId', reason: 'not for a structure' });
  }
  const source = v.source as Record<string, string>;
  for (const [k, s] of Object.entries(source)) {
    if (s === 'esi' && !(ESI_FIELDS as readonly string[]).includes(k)) out.push({ path: `$.source.${k}`, reason: 'not a field ESI fills' });
  }
  return out;
}

// ---- project index ----
/** The card summary's bounds: the wizard's quantity cap, and room for any plan the engine answers. */
const QTY_MAX = 1_000_000_000_000;
const TARGETS_MAX = 10_000;
const JOBS_MAX = 10_000_000;
/** More item types than the game has. */
const TYPES_MAX = 10_000_000;
const summaryShape = obj({ derived: oneOf([true]), asOf: iso }, {
  progressPct: int(0, 100), finishAt: iso, finishAtLeast: oneOf([true]), costSoFar: isk, costTotal: isk,
  stages: arr(obj({ kind: oneOf(STAGES), done: int(0, JOBS_MAX), total: int(0, JOBS_MAX) }), STAGES.length),
  qty: int(1, QTY_MAX), targetCount: int(1, TARGETS_MAX), jobsTotal: int(0, JOBS_MAX),
  costLacks: obj({}, { books: int(1, TYPES_MAX), formulas: int(1, TYPES_MAX) }),
});
type StageRow = { kind: (typeof STAGES)[number]; done: number; total: number };
/** The shape, then what ties the fields together: stages unique and in stage order, done within total, totals within jobsTotal. */
const summaryCheck: Check = (v, p, out) => {
  const before = out.length;
  summaryShape(v, p, out);
  if (out.length > before || !isObj(v)) return;
  let last = -1;
  let sum = 0;
  ((v.stages ?? []) as StageRow[]).forEach((s, i) => {
    const at = STAGES.indexOf(s.kind);
    if (at <= last) out.push({ path: `${p}.stages[${i}].kind`, reason: 'each stage once, in C8 order' });
    last = Math.max(last, at);
    if (s.done > s.total) out.push({ path: `${p}.stages[${i}].done`, reason: 'at most the stage total' });
    sum += s.total;
  });
  if (typeof v.jobsTotal === 'number' && sum > v.jobsTotal) out.push({ path: `${p}.stages`, reason: 'stage totals of at most jobsTotal' });
  if (v.qty !== undefined && typeof v.targetCount === 'number' && v.targetCount > 1) {
    out.push({ path: `${p}.qty`, reason: 'only for a project of one target' });
  }
  if (isObj(v.costLacks)) {
    if (Object.keys(v.costLacks).length === 0) out.push({ path: `${p}.costLacks`, reason: 'at least one count' });
    if (v.costTotal === undefined) out.push({ path: `${p}.costLacks`, reason: 'only beside costTotal' });
  }
};
const entryCheck = obj({
  id: uuid,
  name: str(1, 100),
  status: oneOf(['active', 'paused', 'done', 'archived']),
  priority: int(0),
  headRev: int(0),
  createdAt: iso,
  summary: summaryCheck,
});
export function validateProjectIndex(v: unknown): Problem[] {
  const out = run(arr(entryCheck, 1000), v);
  if (!out.length && Array.isArray(v)) {
    const seen = new Set<unknown>();
    v.forEach((e: { id: unknown }, i) => { if (seen.has(e.id)) out.push({ path: `$[${i}].id`, reason: 'a unique project id' }); seen.add(e.id); });
  }
  return out;
}

// ---- revision ----
const SKILLS_REFUSED = 'never stored: skills are live and sent with each plan';
const OUTPUT = new Set<string>(PLAN_OUTPUT_KEYS);
const INPUT = new Set<string>(PLAN_INPUT_KEYS);
/** How deep the input scan goes; a deeper input is refused (no plan input nests this far, and the scan stays bounded). */
const INPUT_DEPTH_MAX = 64;
/**
 * Plan output nested anywhere inside the input. Below the top level a key is derived only when its value is an object or an array:
 * engine input fields share names with output keys and hold scalars (split.jobs and splits[k].jobs are numbers). `targets` is an
 * input key too, so it is never flagged.
 */
function scanNested(v: unknown, p: string, depth: number, out: Problem[]): void {
  if (typeof v !== 'object' || v === null) return;
  if (depth > INPUT_DEPTH_MAX) { out.push({ path: p, reason: `nested too deeply (more than ${INPUT_DEPTH_MAX} levels)` }); return; }
  if (Array.isArray(v)) { v.forEach((x, i) => scanNested(x, `${p}[${i}]`, depth + 1, out)); return; }
  for (const [k, x] of Object.entries(v)) {
    if (k === 'skills' && typeof x === 'object' && x !== null) out.push({ path: `${p}.${k}`, reason: SKILLS_REFUSED });
    else if (OUTPUT.has(k) && !INPUT.has(k) && typeof x === 'object' && x !== null) out.push({ path: `${p}.${k}`, reason: 'derived: plan output is never stored' });
    else scanNested(x, `${p}.${k}`, depth + 1, out);
  }
}
/** A plan input object: engine input keys only (minus `refused`, each with its reason), with no plan output nested anywhere. */
const planInput = (refused: Readonly<Record<string, string>> = {}): Check => (v, p, out) => {
  if (!isObj(v)) { out.push({ path: p, reason: 'an object' }); return; }
  for (const k of Object.keys(v)) {
    if (Object.hasOwn(refused, k)) { out.push({ path: `${p}.${k}`, reason: refused[k]! }); continue; }
    const shape = INPUT_SHAPES[k];
    if (shape) { shape(v[k], `${p}.${k}`, out); continue; }
    if (INPUT.has(k)) { scanNested(v[k], `${p}.${k}`, 1, out); continue; }
    out.push({ path: `${p}.${k}`, reason: OUTPUT.has(k) ? 'derived: plan output is never stored' : 'not a plan input field' });
  }
};
const FROZEN_REFUSED = 'never in an input: stored in basis.frozen (C18)';

// ---- assignmentUnit and assistPins: the engine's shapes at 2.2.0 (plan_assign.go decodePins, plan_input.go AssignmentUnit) ----
/** Engine maxAssistPins and maxAssignmentUnits. */
export const ASSIST_PINS_MAX = 10_000;
export const ASSIGNMENT_UNITS_MAX = 10_000;
/** The longest member name, in UTF-8 bytes (the engine's AssistInput bound). */
export const MEMBER_BYTES_MAX = 64;
/** Engine maxReadyAt: the latest startAfter, in seconds from the plan's start. */
const READY_AT_MAX = 1_000_000_000_000;
// isNodeKey and isJobId call nodeKey and jobKey of the basis section below only when a value is checked, after the module has loaded.
const isNodeKey = (k: string): boolean => nodeKey(ACTIVITIES)(k);
const isJobId = (k: string): boolean => jobKey(k);
const isStage = (k: string): boolean => (STAGES as readonly string[]).includes(k);
const member: Check = (v, p, out) => {
  if (typeof v !== 'string' || v.length === 0 || new TextEncoder().encode(v).length > MEMBER_BYTES_MAX) {
    out.push({ path: p, reason: `a string of 1..${MEMBER_BYTES_MAX} bytes (UTF-8)` });
  }
};
const pinTarget: Check = (v, p, out) => {
  if (typeof v !== 'string' || !(isJobId(v) || isNodeKey(v) || isStage(v))) {
    out.push({ path: p, reason: `a job id <typeId>:<activity>:<ordinal>, a node key <typeId>:<activity> or a stage (${STAGES.join('|')})` });
  }
};
const INPUT_SHAPES: Readonly<Record<string, Check>> = {
  assignmentUnit: record((k) => isNodeKey(k) || isStage(k), `a node key <typeId>:<activity> or a stage (${STAGES.join('|')})`,
    obj({ member }, { characterId: int(1) }), ASSIGNMENT_UNITS_MAX),
  assistPins: arr(obj({ target: pinTarget, characterId: int(1) }, { startAfter: int(0, READY_AT_MAX) }), ASSIST_PINS_MAX),
};
/** The input of a revision or a draft: never live skills, never the frozen decisions (they belong to the basis). */
const STORED_INPUT_REFUSED = { skills: SKILLS_REFUSED, frozen: FROZEN_REFUSED } as const;

// ---- the basis: the engine's own bounds at 2.2.0 (track.go validateRevision, plan_frozen.go validateFrozen) ----
const INT32_TOP = 2_147_483_647;
/** Engine maxTrackClaims, maxTrackJobs, maxJobsPerNode and maxFrozenCopies (= maxSnapBlueprints). */
export const BASIS_CLAIMS_MAX = 20_000;
export const BASIS_CARRIED_MAX = 5_000;
const RUN_CAPS_PER_NODE_MAX = 100_000;
const FROZEN_COPIES_MAX = 1_000_000;
/** Engine maxWIPOrdinal: the highest job ordinal a carried key may name. */
const JOB_ORDINAL_MAX = 1_000_000_000_000;
const ACT = ACTIVITIES.join('|');
const JOB_KEY_RE = new RegExp(`^([1-9][0-9]{0,9}):(${ACT}):([1-9][0-9]{0,12})$`);
/** A job key the engine takes, `<typeId>:<activity>:<ordinal>` (engine validJobKey). */
export const jobKey = (k: string): boolean => {
  const m = JOB_KEY_RE.exec(k);
  return m !== null && Number(m[1]) <= INT32_TOP && Number(m[3]) <= JOB_ORDINAL_MAX;
};
const nodeKey = (acts: readonly string[]) => (k: string): boolean => {
  const m = /^([1-9][0-9]{0,9}):([0-9]+)$/.exec(k);
  return m !== null && Number(m[1]) <= INT32_TOP && acts.includes(m[2]!);
};
const bpKey = (k: string): boolean => typeIdKey(k) && Number(k) <= INT32_TOP;
const levels = { me: int(0, 10), te: int(0, 20) };
const ownedShape = obj({}, { original: obj(levels), copies: arr(obj({ runs: int(1), ...levels }), FROZEN_COPIES_MAX, 1) });
/** What a plan used of one owned blueprint: the original or one or more copies, never both and never neither (engine FrozenOwned). */
const owned: Check = (v, p, out) => {
  const before = out.length;
  ownedShape(v, p, out);
  if (out.length > before || !isObj(v)) return;
  if (Object.hasOwn(v, 'original') === Object.hasOwn(v, 'copies')) out.push({ path: p, reason: 'exactly one of original or copies' });
};
const frozenShape = obj({
  attempts: record(nodeKey(['8']), 'an invention node key <typeId>:8', int(0)),
  runCaps: record(nodeKey(['1', '11']), 'a manufacturing or reaction node key <typeId>:1|11', arr(int(1), RUN_CAPS_PER_NODE_MAX, 1)),
  blueprints: record(bpKey, 'a blueprint type id', owned),
});
const frozen: Check = (v, p, out) => {
  const before = out.length;
  frozenShape(v, p, out);
  if (out.length > before || !isObj(v)) return;
  let copies = 0;
  for (const o of Object.values(v.blueprints as Record<string, { copies?: unknown[] }>)) copies += o.copies?.length ?? 0;
  if (copies > FROZEN_COPIES_MAX) out.push({ path: `${p}.blueprints`, reason: `at most ${FROZEN_COPIES_MAX} copies in all` });
};
// quantity > 0: the engine's stockTaken never emits a zero claim (plan_stock.go cut keeps only take > 0).
const claim = obj({ typeId: int(1, INT32_TOP), place: int(0), quantity: int(1) });
const claims: Check = (v, p, out) => {
  const before = out.length;
  arr(claim, BASIS_CLAIMS_MAX)(v, p, out);
  if (out.length > before) return;
  const seen = new Map<string, number>();
  (v as { typeId: number; place: number }[]).forEach((c, i) => {
    const k = `${c.place}:${c.typeId}`;
    if (seen.has(k)) out.push({ path: `${p}[${i}]`, reason: `repeats the place and type of claims[${seen.get(k)}]` });
    else seen.set(k, i);
  });
};
/** null in an early revision; otherwise all three fields, every map kept even when empty. */
const basisShape = obj({
  claims,
  carried: record(jobKey, 'a job key <typeId>:<activity>:<ordinal>', int(0), BASIS_CARRIED_MAX),
  frozen,
});
const basis: Check = (v, p, out) => { if (v !== null) basisShape(v, p, out); };

/** Engine TrackRevision.takenFacts bounds (track.go maxTrackFacts, maxFactBytes): at most 10000 ids of 1..256 UTF-8 bytes. */
export const TAKEN_FACTS_MAX = 10_000;
const FACT_ID_BYTES_MAX = 256;
const factId: Check = (v, p, out) => {
  const n = typeof v === 'string' ? new TextEncoder().encode(v).length : 0;
  if (n < 1 || n > FACT_ID_BYTES_MAX) out.push({ path: p, reason: `a string of 1..${FACT_ID_BYTES_MAX} UTF-8 bytes` });
};
/** Engine TrackRevision.jobFloors bounds (track.go maxTrackJobs, validJobKey): at most 5000 job keys, each floor an integer >= 0. */
export const JOB_FLOORS_MAX = 5_000;
/** The most pilots one project spreads its jobs over. */
export const SPREAD_PILOTS_MAX = 1_000;
const jobId: Check = (v, p, out) => {
  if (typeof v !== 'string' || !isJobId(v)) out.push({ path: p, reason: 'a job id <typeId>:<activity>:<ordinal>' });
};
/** A project's assumptions (schema 3): longest job 1 h to 30 d, slot limits, the invention skill triple, and (schema 4) the spread. */
const assume = obj({ longestJobS: int(3600, 2_592_000), fromSlots: bool }, {
  slotLimits,
  invention: obj({ science1: int(0, 5), science2: int(0, 5), encryption: int(0, 5), fromSkills: bool }),
  spread: obj({ pilots: arr(int(1), SPREAD_PILOTS_MAX), own: arr(jobId, ASSIST_PINS_MAX) }),
});
const revOptional: Fields = {
  assume,
  takenFacts: arr(factId, TAKEN_FACTS_MAX),
  jobFloors: record(jobKey, 'a job key <typeId>:<activity>:<ordinal>', int(0), JOB_FLOORS_MAX),
};

const revShape: Fields = {
  id: uuid, rev: int(1), baseRev: (v, p, out) => { if (v !== null) int(1)(v, p, out); }, createdAt: int(0),
  basis,
  sdeBuild: str(1, 64), engineVersion: str(1, 64),
  inputsHash: (v, p, out) => { if (typeof v !== 'string' || !/^[0-9a-f]{16,128}$/.test(v)) out.push({ path: p, reason: 'a lowercase hex digest' }); },
  input: planInput(STORED_INPUT_REFUSED),
};
export function validateRevision(v: unknown, keyId?: string, keyN?: number): Problem[] {
  const out: Problem[] = [];
  if (isObj(v)) {
    for (const k of Object.keys(v)) {
      if (!Object.hasOwn(revShape, k) && !Object.hasOwn(revOptional, k)) out.push({ path: `$.${k}`, reason: OUTPUT.has(k) ? 'derived: plan output is never stored' : 'an unknown field' });
    }
    for (const [k, c] of Object.entries(revShape)) {
      if (!Object.hasOwn(v, k)) out.push({ path: `$.${k}`, reason: 'required' });
      else c(v[k], `$.${k}`, out);
    }
    for (const [k, c] of Object.entries(revOptional)) if (Object.hasOwn(v, k)) c(v[k], `$.${k}`, out);
    if (!out.length) {
      if (keyId !== undefined && v.id !== keyId) out.push({ path: '$.id', reason: 'the id in the key' });
      if (keyN !== undefined && v.rev !== keyN) out.push({ path: '$.rev', reason: 'the revision in the key' });
      if (v.baseRev !== null && (v.baseRev as number) >= (v.rev as number)) out.push({ path: '$.baseRev', reason: 'an earlier revision' });
    }
  } else out.push({ path: '$', reason: 'an object' });
  return out;
}

// ---- facts ----
/** The step a fact names, `buy:<typeId>` or `haul:<typeId>:<fromPlaceId>:<toPlaceId>` (type ids are int32, place ids int64). */
const STEP_RE = /^(buy:[1-9]\d{0,9}|haul:[1-9]\d{0,9}:[1-9]\d{0,18}:[1-9]\d{0,18})$/;
const INT32_MAX = 2147483647n;
const INT64_MAX = 9223372036854775807n;
const inRange = (s: string): boolean => {
  const [, type, ...places] = s.split(':');
  return BigInt(type!) <= INT32_MAX && places.every((x) => BigInt(x) <= INT64_MAX);
};
const step: Check = (v, p, out) => {
  if (typeof v !== 'string' || !STEP_RE.test(v) || !inRange(v)) out.push({ path: p, reason: 'buy:<typeId> or haul:<typeId>:<from>:<to>' });
};
const factShape = obj({ id: uuid, at: iso, kind: oneOf(FACT_KINDS) }, {
  jobKey: str(1, 200), nodeKey: str(1, 200), quantity: int(0), esiJobId: int(1), ref: uuid, note: str(0, 500), step,
  choice: oneOf(BLOCKED_CHOICES),
});
export function validateFact(v: unknown): Problem[] {
  const out = run(factShape, v);
  if (out.length || !isObj(v)) return out;
  if (v.kind === 'correction' && v.ref === undefined) out.push({ path: '$.ref', reason: 'required for a correction' });
  if (v.kind === 'blocked_choice') {
    for (const k of ['jobKey', 'nodeKey', 'choice'] as const) if (v[k] === undefined) out.push({ path: `$.${k}`, reason: 'required for a blocked_choice' });
  } else if (v.choice !== undefined) out.push({ path: '$.choice', reason: 'only on a blocked_choice' });
  return out;
}
export function validateFactsChunk(v: unknown): Problem[] {
  if (!Array.isArray(v) || v.length < 1) return [{ path: '$', reason: 'an array of at least one fact' }];
  const out: Problem[] = [];
  v.forEach((f, i) => { for (const p of validateFact(f)) out.push({ path: p.path.replace('$', `$[${i}]`), reason: p.reason }); });
  if (!out.length && !fitsChunk(new TextEncoder().encode(JSON.stringify(v)).length)) out.push({ path: '$', reason: `at most ${FACTS_CHUNK_MAX} bytes` });
  return out;
}

// ---- draft ----
/** A Where-step selector, as PlanInput.assign names one: a whole activity or a job group. */
const SELECTOR_RE = /^(activity:(1|3|4|5|8|11)|group:[1-9][0-9]{0,9})$/;
/** The most characters of pasted text a draft keeps. */
export const DRAFT_PASTE_CAP = 20_000;
const draftShape = obj({
  v: oneOf([1]),
  step: int(1, 7),
  savedAt: iso,
  name: str(0, 100),
  input: planInput(STORED_INPUT_REFUSED),
  picks: obj({
    placeIds: arr(int(1), 10_000),
    characterIds: arr(int(1), 1000),
    groupProfiles: record(k => SELECTOR_RE.test(k), 'an activity:<id> or group:<groupId> selector', uuid, 10_000),
  }, { paste: str(0, DRAFT_PASTE_CAP), fmt: oneOf(['multibuy', 'eft']) }),
}, { ord: oneOf([2, 3]), assume });
/** null (no wizard in progress, as an earlier version wrote it) or one wizard draft. */
export const validateDraft = (v: unknown): Problem[] => (v === null ? [] : run(draftShape, v));

/** Validates a stored value by its key. Quarantined values are kept as they are; a key of no family is not the Store's. */
export function validateStored(key: string, v: unknown): Problem[] | 'not_owned' {
  const f = keyFamily(key);
  if (!f) return 'not_owned';
  switch (f.family) {
    case 'meta': return validateMeta(v);
    case 'settings': return validateSettings(v);
    case 'proj:index': return validateProjectIndex(v);
    case 'wizard:draft': return validateDraft(v);
    case 'market': return validateMarket(v);
    case 'quarantine': return [];
    case 'fac': return validateFacility(v, f.id);
    case 'rev': return validateRevision(v, f.id, f.n);
    case 'facts': return validateFactsChunk(v);
  }
}
