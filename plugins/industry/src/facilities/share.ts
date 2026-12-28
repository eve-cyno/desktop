// The facility share code: `evecyno-facilities:1:<base64url of JSON {"profiles": [...]}>`. Pure: no DOM,
// no clipboard, no files. A pasted code is untrusted input from a stranger, so the decoder checks the size before it decodes, reads only the
// known profile fields one by one into fresh objects (never a spread of the input, so `__proto__` or `constructor` can never be copied),
// checks every field as the store does (validateFacility) with its own bounds, and then the share rule (systems, hulls, rigs). An import
// checks every profile before the first write and removes what it wrote when a later write fails.
import type { FacilityField, FacilityProfile, FieldSource } from './model.js';
import { ACTIVITIES } from '../store/schema.js';
import type { ActivityId } from '../store/schema.js';
import { validateFacility } from '../store/validate.js';
import { isUuid7 } from '../store/uuid7.js';
import { SYSTEMS } from './systems.data.js';
import { upwellHull } from './hulls.js';
import { isService, SERVICES } from './services.js';
import { freeLabel, labelKey, labelProblem, labelReason } from './label.js';
import { STORE_FAILED, storeMessageText } from './format.js';

export const SHARE_PREFIX = 'evecyno-facilities:';
export const SHARE_VERSION = 1;
/** The longest code read, in characters (every valid character is ASCII, so also bytes); checked before any decoding. */
export const SHARE_CODE_MAX = 64 * 1024;
/** The most profiles one code may carry. */
export const SHARE_PROFILES_MAX = 50;
/** Wormhole (J-space) system ids: not in the bundled SYSTEMS list, always null-sec. */
export const WORMHOLE_MIN = 31_000_000;
export const WORMHOLE_MAX = 31_999_999;

// The store's bounds (store/validate.ts facilityShape), repeated here so the reader never builds an object the store would refuse.
const RIGS_MAX = 3;
const SERVICES_MAX = SERVICES.length;
/** NPC station ids (the SDE's 60000000 range, and 61000000-63999999 that older outposts used); a structure id is far above. */
export const STATION_MIN = 60_000_000;
export const STATION_MAX = 63_999_999;
/** Upwell structure ids start here: the editor, the share code and the ESI reads (corp.ts, used.ts) all take this bound. */
export const STRUCTURE_ID_MIN = 1_000_000_000_000;
const E4_MAX = 10_000;
const TYPE_ID_MAX = 2_147_483_647;

/** The fields a share code carries, in the order it writes them: every profile field, never `id`, `source` or `prefilledAt`. */
export const SHARE_FIELDS = [
  'label', 'kind', 'systemId', 'stationId', 'structureTypeId', 'structureId', 'security', 'rigTypeIds', 'services', 'taxE4',
  'activityTaxE4', 'costIndexE4', 'sovUpgradeConfirmed', 'exordium', 'rigOverlap',
] as const satisfies readonly FacilityField[];

/** A profile as a share code carries it. */
export type SharedProfile = Omit<FacilityProfile, 'id' | 'source' | 'prefilledAt'>;
/** What the share rule reads of the engine catalog: the hulls with their rig size and the rigs with theirs (model.ts Catalog fits). */
export type ShareCatalog = {
  structures: readonly { typeId: number; rigSize: number; name?: string }[];
  rigs?: readonly { typeId: number; size: number }[];
};
/**
 * Why a share step failed, for a caller that words it itself: the frame of the code (not-facilities, too-long, other-version, too-many,
 * damaged), a profile (bad-value, unknown-system, unknown-structure, unknown-rig), an export (none-chosen, too-big) or an import write
 * (no-id; write-failed when nothing stayed behind, write-left when some written profiles could not be removed).
 */
export type ShareReason = 'not-facilities' | 'too-long' | 'other-version' | 'too-many' | 'damaged' | 'bad-value' | 'unknown-system'
  | 'unknown-structure' | 'unknown-rig' | 'none-chosen' | 'too-big' | 'no-id' | 'write-failed' | 'write-left';
export type ShareResult<T> = { ok: true; value: T } | { ok: false; error: string; reason: ShareReason };
/** The Store calls an import makes (store/store.ts Store fits). */
export type ShareStore = {
  listFacilities(): FacilityProfile[];
  putFacility(f: FacilityProfile): Promise<void>;
  deleteFacility(id: string): Promise<boolean>;
};
export type ImportDeps = { store: ShareStore; catalog: ShareCatalog; newId: () => string };

const ok = <T>(value: T): ShareResult<T> => ({ ok: true, value });
const fail = <T>(error: string, reason: ShareReason): ShareResult<T> => ({ ok: false, error, reason });

/** A refusal inside the reader; decodeCode turns it into a result. */
class Refusal extends Error {
  constructor(message: string, readonly reason: ShareReason) { super(message); }
}
const refuse = (message: string, reason: ShareReason = 'bad-value'): never => { throw new Refusal(message, reason); };

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isField = (k: string): k is (typeof SHARE_FIELDS)[number] => (SHARE_FIELDS as readonly string[]).includes(k);
const isActivity = (k: string): k is ActivityId => (ACTIVITIES as readonly string[]).includes(k);
/** A key or value from the input, made safe and short for an error line. */
const shown = (s: string): string => JSON.stringify(s.length > 40 ? `${s.slice(0, 40)}…` : s);

// ---- base64url (RFC 4648 section 5, no padding) ----

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const LOOKUP = (() => {
  const t = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) t[ALPHABET.charCodeAt(i)] = i;
  return t;
})();

function toBase64url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += ALPHABET[n >> 18]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]! + ALPHABET[n & 63]!;
  }
  if (i + 1 === bytes.length) {
    const n = bytes[i]! << 16;
    out += ALPHABET[n >> 18]! + ALPHABET[(n >> 12) & 63]!;
  } else if (i + 2 === bytes.length) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += ALPHABET[n >> 18]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]!;
  }
  return out;
}

/** Strict: only the url alphabet, no padding, no leftover character, unused trailing bits zero. Null when the text is not that. */
function fromBase64url(s: string): Uint8Array | null {
  if (s.length === 0 || s.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let buf = 0;
  let bits = 0;
  let j = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? LOOKUP[c]! : -1;
    if (v < 0) return null;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (buf >> bits) & 0xff;
      buf &= (1 << bits) - 1;
    }
  }
  return buf === 0 ? out : null;
}

// ---- the profile reader ----

function int(v: unknown, where: string, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) refuse(`${where}: ${field} must be a whole number from ${min} to ${max}.`);
  return v as number;
}
function intList(v: unknown, where: string, field: string, maxItems: number): number[] {
  if (!Array.isArray(v) || v.length > maxItems) refuse(`${where}: ${field} must be a list of at most ${maxItems} type ids.`);
  const out: number[] = [];
  for (const x of v as unknown[]) out.push(int(x, where, field, 1, TYPE_ID_MAX));
  return out;
}
function bool(v: unknown, where: string, field: string): boolean {
  if (typeof v !== 'boolean') refuse(`${where}: ${field} must be true or false.`);
  return v as boolean;
}
function oneOf<T extends string>(v: unknown, values: readonly T[], where: string, field: string): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) refuse(`${where}: ${field} must be one of ${values.join(', ')}.`);
  return v as T;
}
/** A per-activity record: known activity keys only, each a number 0..10000, copied in ACTIVITIES order into a fresh object. */
function activityRecord(v: unknown, where: string, field: string): Partial<Record<ActivityId, number>> {
  if (!isPlain(v)) refuse(`${where}: ${field} must be a map of activity to value.`);
  const rec = v as Record<string, unknown>;
  for (const k of Object.keys(rec)) if (!isActivity(k)) refuse(`${where}: ${field} has ${shown(k)}, which is not an activity id.`);
  const out: Partial<Record<ActivityId, number>> = {};
  for (const a of ACTIVITIES) if (Object.hasOwn(rec, a)) out[a] = int(rec[a], where, `${field}.${a}`, 0, E4_MAX);
  return out;
}
/** A label as the editor saves it (label.ts labelProblem): trimmed, something visible, no invisible or control character but the permitted ones. */
function label(v: unknown, where: string): string {
  const p = labelProblem(v);
  if (p !== null) refuse(`${where}: ${labelReason(p)}.`);
  return v as string;
}
/** The known service ids, each at most once. */
function services(v: unknown, where: string): number[] {
  const list = intList(v, where, 'services', SERVICES_MAX);
  for (const [i, id] of list.entries()) {
    if (!isService(id)) refuse(`${where}: services has ${id}, which is not one of the ${SERVICES.length} structure services.`);
    if (list.indexOf(id) !== i) refuse(`${where}: services lists ${id} twice.`);
  }
  return list;
}

/** Reads one profile from parsed JSON: known fields only, each checked, into a fresh object. Throws a Refusal. */
function readProfile(v: unknown, where: string): SharedProfile {
  if (!isPlain(v)) return refuse(`${where} is not a profile.`);
  for (const k of Object.keys(v)) if (!isField(k)) refuse(`${where}: ${shown(k)} is not a profile field.`);
  for (const k of ['label', 'kind', 'systemId', 'security', 'rigTypeIds'] as const) if (!Object.hasOwn(v, k)) refuse(`${where}: ${k} is required.`);
  const has = (k: (typeof SHARE_FIELDS)[number]): boolean => Object.hasOwn(v, k);
  const p: SharedProfile = {
    label: label(v.label, where),
    kind: oneOf(v.kind, ['structure', 'npc'] as const, where, 'kind'),
    systemId: int(v.systemId, where, 'systemId', 1, Number.MAX_SAFE_INTEGER),
    security: oneOf(v.security, ['high', 'low', 'null'] as const, where, 'security'),
    rigTypeIds: intList(v.rigTypeIds, where, 'rigTypeIds', RIGS_MAX),
  };
  if (has('stationId')) p.stationId = int(v.stationId, where, 'stationId', STATION_MIN, STATION_MAX);
  if (has('structureTypeId')) p.structureTypeId = int(v.structureTypeId, where, 'structureTypeId', 1, TYPE_ID_MAX);
  if (has('structureId')) p.structureId = int(v.structureId, where, 'structureId', STRUCTURE_ID_MIN, Number.MAX_SAFE_INTEGER);
  if (has('services')) p.services = services(v.services, where);
  if (has('taxE4')) p.taxE4 = int(v.taxE4, where, 'taxE4', 0, E4_MAX);
  if (has('activityTaxE4')) p.activityTaxE4 = activityRecord(v.activityTaxE4, where, 'activityTaxE4');
  if (has('costIndexE4')) p.costIndexE4 = activityRecord(v.costIndexE4, where, 'costIndexE4');
  if (has('sovUpgradeConfirmed')) p.sovUpgradeConfirmed = bool(v.sovUpgradeConfirmed, where, 'sovUpgradeConfirmed');
  if (has('exordium')) p.exordium = bool(v.exordium, where, 'exordium');
  if (has('rigOverlap')) p.rigOverlap = oneOf(v.rigOverlap, ['multiply', 'sum', 'strongest'] as const, where, 'rigOverlap');
  // The store's own check, for what ties the fields together (an NPC station has a station and no structure, and so on).
  const problems = validateFacility({ ...p, id: '00000000-0000-7000-8000-000000000000', source: {} });
  if (problems.length) {
    const first = problems[0]!;
    refuse(`${where}: ${first.path.replace(/^\$\./, '')} ${first.reason}.`);
  }
  return p;
}

let systemIds: Set<number> | null = null;
const knownSystem = (id: number): boolean => (systemIds ??= new Set(SYSTEMS.map((s) => s[0]))).has(id);
const SIZE_NAMES: Readonly<Record<number, string>> = { 1: 'S', 2: 'M', 3: 'L', 4: 'XL' };
const sizeName = (n: number): string => SIZE_NAMES[n] ?? String(n);

/** The share rule on a read profile; returns the reason it cannot be shared, or null. Forces a wormhole's security to null. */
function shareRule(p: SharedProfile, catalog: ShareCatalog): readonly [string, ShareReason] | null {
  const wormhole = p.systemId >= WORMHOLE_MIN && p.systemId <= WORMHOLE_MAX;
  if (!wormhole && !knownSystem(p.systemId)) return [`system ${p.systemId} is not a known solar system`, 'unknown-system'];
  if (wormhole) {
    if (p.security !== 'null') return [`system ${p.systemId} is a wormhole system, so its security is null, not ${p.security}`, 'bad-value'];
    p.security = 'null';
  }
  let hullSize: number | undefined;
  if (p.kind === 'structure') {
    const typeId = p.structureTypeId!;
    hullSize = catalog.structures.find((s) => s.typeId === typeId)?.rigSize ?? upwellHull(typeId)?.rigSize;
    if (hullSize === undefined) return ['its structure type is not one Industry knows', 'unknown-structure'];
  }
  for (const r of p.rigTypeIds) {
    if (hullSize === undefined) return ['an NPC station takes no rigs', 'unknown-rig'];
    const rig = catalog.rigs?.find((x) => x.typeId === r);
    if (rig === undefined) return [`rig ${r} is not a rig Industry knows`, 'unknown-rig'];
    if (rig.size !== hullSize) return [`rig ${r} is size ${sizeName(rig.size)}, but the hull takes size ${sizeName(hullSize)}`, 'unknown-rig'];
  }
  return null;
}

/** Reads and checks one profile, refusing with `where` in the message. */
function checkProfile(v: unknown, where: string, catalog: ShareCatalog): SharedProfile {
  const p = readProfile(v, where);
  const why = shareRule(p, catalog);
  if (why !== null) refuse(`${where}: ${why[0]}.`, why[1]);
  return p;
}

// ---- names: what the import preview shows and what replaces an ESI label ----

let systemNames: Map<number, string> | null = null;
const isWormhole = (id: number): boolean => id >= WORMHOLE_MIN && id <= WORMHOLE_MAX;
/** A system's name as the import preview shows it: the bundled list's name, "Wormhole system N", or "System N". */
export function shareSystemName(id: number): string {
  return (systemNames ??= new Map(SYSTEMS.map((s) => [s[0], s[1]]))).get(id) ?? (isWormhole(id) ? `Wormhole system ${id}` : `System ${id}`);
}
/** A profile's structure type as the import preview shows it: "NPC station", the catalog's or the Upwell list's name, or "Structure type N". */
export function shareTypeName(p: { kind: string; structureTypeId?: number | undefined }, catalog: ShareCatalog): string {
  if (p.kind === 'npc') return 'NPC station';
  const typeId = p.structureTypeId ?? 0;
  return catalog.structures.find((s) => s.typeId === typeId)?.name ?? upwellHull(typeId)?.name ?? `Structure type ${typeId}`;
}

/**
 * Label privacy: a label ESI filled is a corporation structure's name, which a code without the structure ID must
 * not carry. True when the code leaves the structure ID out and the stored label's source is 'esi'; a 'user' label is never replaced.
 */
export function hidesLabel(p: FacilityProfile, omitStructureId: boolean): boolean {
  return omitStructureId && p.source?.label === 'esi';
}
/**
 * The label that travels in place of a hidden one: `<type> in <system>`, the names the import preview shows. A name the label rule would
 * refuse (too long, an invisible or control character) gives way to its id form, so the code always imports.
 */
export function standInLabel(p: FacilityProfile, catalog: ShareCatalog): string {
  const type = shareTypeName(p, catalog);
  const system = shareSystemName(p.systemId);
  const typeId = p.kind === 'npc' ? type : `Structure type ${p.structureTypeId ?? 0}`;
  for (const l of [`${type} in ${system}`, `${typeId} in ${system}`]) if (labelProblem(l) === null) return l;
  return `${typeId} in System ${p.systemId}`;
}

// ---- export ----

/** The shareable fields of a stored profile, copied one by one (JSON-safe); a hidden label is replaced, the stored profile is not touched. */
function toShared(p: FacilityProfile, omitStructureId: boolean, catalog: ShareCatalog): Record<string, unknown> {
  const src = p as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of SHARE_FIELDS) {
    if (f === 'structureId' && omitStructureId) continue;
    if (f === 'label' && hidesLabel(p, omitStructureId)) { out.label = standInLabel(p, catalog); continue; }
    if (Object.hasOwn(src, f) && src[f] !== undefined) out[f] = src[f];
  }
  return JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
}

const named = (p: FacilityProfile): string => (typeof p.label === 'string' && p.label !== '' ? shown(p.label) : 'A profile without a name');

/** Why a stored profile cannot travel in a share code, or null when it can. */
export function shareProblem(p: FacilityProfile, catalog: ShareCatalog): string | null {
  try { checkProfile(toShared(p, false, catalog), named(p), catalog); return null; } catch (e) {
    return e instanceof Refusal ? e.message : 'This profile cannot be shared.';
  }
}

/**
 * The share code of one or more stored profiles. Each profile passes the same check an import makes, so every code this gives imports.
 * `omitStructureId` leaves the structure ID out (the export view offers it).
 */
export function exportCode(profiles: readonly FacilityProfile[], catalog: ShareCatalog, o: { omitStructureId?: boolean } = {}): ShareResult<string> {
  if (profiles.length === 0) return fail('Choose at least one profile to share.', 'none-chosen');
  if (profiles.length > SHARE_PROFILES_MAX) return fail(`At most ${SHARE_PROFILES_MAX} profiles fit in one share code; ${profiles.length} are chosen.`, 'too-many');
  const out: Record<string, unknown>[] = [];
  for (const p of profiles) {
    const s = toShared(p, o.omitStructureId === true, catalog);
    try { checkProfile(s, named(p), catalog); } catch (e) {
      return e instanceof Refusal ? fail(`${e.message.replace(/\.$/, '')}, so it cannot be shared.`, e.reason) : fail('A profile cannot be shared.', 'bad-value');
    }
    out.push(s);
  }
  const code = `${SHARE_PREFIX}${SHARE_VERSION}:${toBase64url(new TextEncoder().encode(JSON.stringify({ profiles: out })))}`;
  // A guard only: the share bounds keep 50 profiles well under 64 KiB (test: the heaviest 50 profiles fit).
  if (code.length > SHARE_CODE_MAX) return fail('These profiles make a share code over 64 KiB. Share fewer at once.', 'too-big');
  return ok(code);
}

// ---- decode ----

const NOT_A_CODE = `This is not a facilities share code. A code starts with ${SHARE_PREFIX}${SHARE_VERSION}:`;
const DAMAGED = (what: string): string => `This share code is damaged (${what}). Copy it again in full.`;

function decode(code: unknown, catalog: ShareCatalog): SharedProfile[] {
  if (typeof code !== 'string') return refuse(NOT_A_CODE, 'not-facilities');
  if (code.length > SHARE_CODE_MAX) return refuse('This share code is too long: a code is at most 64 KiB.', 'too-long');
  const text = code.trim();
  if (!text.startsWith(SHARE_PREFIX)) return refuse(NOT_A_CODE, 'not-facilities');
  const rest = text.slice(SHARE_PREFIX.length);
  const colon = rest.indexOf(':');
  const version = colon < 0 ? '' : rest.slice(0, colon);
  if (!/^[1-9][0-9]{0,5}$/.test(version)) return refuse(NOT_A_CODE, 'not-facilities');
  if (version !== String(SHARE_VERSION)) {
    return refuse(`This share code is version ${version}; this Industry reads version ${SHARE_VERSION}. Update Industry to import it.`, 'other-version');
  }
  const body = rest.slice(colon + 1);
  if (body.length === 0) return refuse(DAMAGED('it is empty after the prefix'), 'damaged');
  const bytes = fromBase64url(body);
  if (bytes === null) return refuse(DAMAGED('not base64url'), 'damaged');
  let json: string;
  try { json = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return refuse(DAMAGED('not UTF-8 text'), 'damaged'); }
  let root: unknown;
  try { root = JSON.parse(json); } catch { return refuse(DAMAGED('not JSON'), 'damaged'); }
  if (!isPlain(root)) return refuse('This share code holds no profile list.', 'damaged');
  for (const k of Object.keys(root)) if (k !== 'profiles') refuse(`This share code holds ${shown(k)}, which is not part of a share code.`, 'damaged');
  const list = root.profiles;
  if (!Array.isArray(list)) return refuse('This share code holds no profile list.', 'damaged');
  if (list.length === 0) return refuse('This share code holds no profiles.', 'damaged');
  if (list.length > SHARE_PROFILES_MAX) return refuse(`This share code holds ${list.length} profiles; at most ${SHARE_PROFILES_MAX} can be imported at once.`, 'too-many');
  return list.map((v, i) => checkProfile(v, `Profile ${i + 1}`, catalog));
}

/** Reads a pasted share code: every profile checked, or one clear error. Never throws. */
export function decodeCode(code: unknown, catalog: ShareCatalog): ShareResult<SharedProfile[]> {
  try { return ok(decode(code, catalog)); } catch (e) {
    return e instanceof Refusal ? fail(e.message, e.reason) : fail('This share code could not be read.', 'damaged');
  }
}

// ---- import ----

/**
 * The stored profiles an import writes: a new id each (never one the store or this import already holds), a free label, `source` 'user'
 * on every field present. Each one passes the store's check. Writes nothing.
 */
export function planImport(shared: readonly SharedProfile[], existing: readonly FacilityProfile[], newId: () => string): ShareResult<FacilityProfile[]> {
  const ids = new Set(existing.map((p) => p.id));
  const labels = new Set(existing.map((p) => labelKey(p.label)));
  const out: FacilityProfile[] = [];
  for (const s of shared) {
    let id: string;
    try { id = newId(); } catch { return fail('No new profile id could be made, so nothing was imported.', 'no-id'); }
    if (!isUuid7(id) || ids.has(id)) return fail('No new profile id could be made, so nothing was imported.', 'no-id');
    ids.add(id);
    const src = s as unknown as Record<string, unknown>;
    const rec: Record<string, unknown> = { id };
    const source: Partial<Record<FacilityField, FieldSource>> = {};
    for (const f of SHARE_FIELDS) {
      const v = Object.hasOwn(src, f) ? src[f] : undefined;
      if (v === undefined) continue;
      rec[f] = Array.isArray(v) ? [...(v as number[])] : typeof v === 'object' && v !== null ? { ...(v as Record<ActivityId, number>) } : v;
      source[f] = 'user';
    }
    rec.label = freeLabel(s.label, (k) => labels.has(k));
    labels.add(labelKey(rec.label as string));
    rec.source = source;
    const p = rec as unknown as FacilityProfile;
    const problems = validateFacility(p, id);
    if (problems.length) return fail(`${shown(s.label)} cannot be imported: ${problems[0]!.path.replace(/^\$\./, '')} ${problems[0]!.reason}.`, 'bad-value');
    out.push(p);
  }
  return ok(out);
}

const reason = (e: unknown): string => {
  const said = storeMessageText(e), m = said.replace(/\.$/, '');
  return said === STORE_FAILED ? 'EVE-Cyno could not store a profile' : m.length > 200 ? `${m.slice(0, 200)}…` : m;
};

/** Whether the store still holds `id`; when the list cannot be read, assume it does (never a false "nothing was imported"). */
function stillThere(store: ShareStore, id: string): boolean {
  try { return store.listFacilities().some((f) => f.id === id); } catch { return true; }
}

/**
 * Writes checked profiles, one by one. When a write fails, the ones already written are removed again, and so is the failed one (a write
 * can land and still report a failure; its id is fresh, so deleting it touches nothing else, and a delete of a missing key is harmless). The
 * error says whether any could not be removed: the failed profile counts only when the store does hold it.
 */
export async function writeImport(profiles: readonly FacilityProfile[], store: ShareStore): Promise<ShareResult<FacilityProfile[]>> {
  const written: string[] = [];
  for (const p of profiles) {
    try { await store.putFacility(p); written.push(p.id); } catch (e) {
      let left = 0;
      try { await store.deleteFacility(p.id); } catch { if (stillThere(store, p.id)) left++; }
      for (const id of written.reverse()) { try { await store.deleteFacility(id); } catch { left++; } }
      const why = reason(e);
      return left === 0
        ? fail(`Import failed: ${why}. Nothing was imported.`, 'write-failed')
        : fail(`Import failed: ${why}. ${left} imported profile${left === 1 ? '' : 's'} could not be removed; delete ${left === 1 ? 'it' : 'them'} by hand.`, 'write-left');
    }
  }
  return ok([...profiles]);
}

/** Decodes a pasted code, checks every profile, then writes them all or none. Returns the profiles written. */
export async function importCode(code: unknown, deps: ImportDeps): Promise<ShareResult<FacilityProfile[]>> {
  const d = decodeCode(code, deps.catalog);
  if (!d.ok) return d;
  let existing: FacilityProfile[];
  try { existing = deps.store.listFacilities(); } catch { return fail('The saved profiles could not be read, so nothing was imported.', 'write-failed'); }
  const plan = planImport(d.value, existing, deps.newId);
  if (!plan.ok) return plan;
  return writeImport(plan.value, deps.store);
}
