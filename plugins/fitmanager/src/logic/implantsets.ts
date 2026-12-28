// Custom implant sets: the sets a person builds and names. A row holds type ids and the set's own name, nothing else: no owner,
// no character, no clone, no location. The store seam is `LibraryStore.implantSets` (host store table `implant_sets`, stand-in
// object store of the same name). Pure validation plus a small CRUD that goes through that seam.
import type { Crud } from '../store/types.js';

/** An implant sits in slot 1..10. */
export const SLOT_MIN = 1;
export const SLOT_MAX = 10;
/** Limits: 100 sets, names of 1..50 characters. */
export const MAX_SETS = 100;
export const MAX_NAME = 50;

/** A saved set. `slots` maps a slot number (as a key "1".."10") to an implant type id. Nothing else is ever in a row. */
export interface ImplantSet {
  /** Row format version. */
  v: 1;
  id: string;
  name: string;
  slots: Record<string, number>;
  createdAt: string;
  updatedAt: string;
}
/** What the builder hands in: a name and the picks, as a map or as [slot, typeId] pairs. Extra keys are ignored. */
export interface ImplantSetDraft { name: string; slots: Record<string, number> | ReadonlyArray<readonly [number, number]> }

/** `nameRequired`: empty after cleaning (control and format characters, zero-width spaces and bidi marks are removed first). `empty`: no implant picked (a set holds at least one). `nameTooLong`: over 50 characters. `nameTaken`: another set has it (case does not matter). `limit`: 100 sets exist. `badSlot`: not an integer 1..10. `slotTwice`: a slot given twice. `badType`: not a positive integer id. `typeTwice`: one implant in two slots. `notFound`: update of an id that is not there. */
export type SetErrorCode = 'nameRequired' | 'empty' | 'nameTooLong' | 'nameTaken' | 'limit' | 'badSlot' | 'slotTwice' | 'badType' | 'typeTwice' | 'notFound';
export type SetResult = { ok: true; set: ImplantSet } | { ok: false; error: SetErrorCode };

/** Type ids are positive int32 values (what ESI and the engine use). */
export const MAX_TYPE_ID = 2147483647;
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= MAX_TYPE_ID;
const isSlot = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= SLOT_MIN && n <= SLOT_MAX;
const lengthOf = (s: string): number => [...s].length;
// Tab, line feed and carriage return separate words, so they become a space; every other control (Cc), format (Cf: zero-width spaces, bidi overrides) and the
// line and paragraph separators U+2028/U+2029 are removed. Then NFC, so a composed and a decomposed spelling are one name.
export const clean = (name: string): string => name.replace(/[\t\n\r]/g, ' ').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').normalize('NFC').trim();
export const sameName = (a: string, b: string): boolean => clean(a).toLowerCase() === clean(b).toLowerCase();
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const isStamp = (v: unknown): v is string => typeof v === 'string' && v.length <= 30 && ISO_UTC.test(v) && !Number.isNaN(Date.parse(v));
const wallClock = (): string => new Date().toISOString();

/** The picks as a sorted list of [slot, typeId], or the first error. */
export function normalizeSlots(slots: ImplantSetDraft['slots']): { ok: true; pairs: Array<[number, number]> } | { ok: false; error: SetErrorCode } {
  const raw: Array<[unknown, unknown]> = Array.isArray(slots) ? (slots as ReadonlyArray<readonly [unknown, unknown]>).map((p) => [p?.[0], p?.[1]]) : slots && typeof slots === 'object' ? Object.entries(slots).map(([k, v]) => [/^\d+$/.test(k) ? Number(k) : NaN, v]) : [];
  const bySlot = new Map<number, number>(); const types = new Set<number>();
  for (const [s, t] of raw) {
    if (!isSlot(s)) return { ok: false, error: 'badSlot' };
    if (bySlot.has(s)) return { ok: false, error: 'slotTwice' };
    if (!isId(t)) return { ok: false, error: 'badType' };
    if (types.has(t)) return { ok: false, error: 'typeTwice' };
    bySlot.set(s, t); types.add(t);
  }
  return { ok: true, pairs: [...bySlot].sort((a, b) => a[0] - b[0]) };
}

/** Checks a draft against the sets that exist (`others`: every set except the one being edited). The row it returns has exactly the six known keys. */
export function buildSet(draft: ImplantSetDraft, others: readonly ImplantSet[], meta: { id: string; createdAt: string; updatedAt: string }, opts: { isNew: boolean }): SetResult {
  const name = typeof draft?.name === 'string' ? clean(draft.name) : '';
  if (name === '') return { ok: false, error: 'nameRequired' };
  if (lengthOf(name) > MAX_NAME) return { ok: false, error: 'nameTooLong' };
  if (others.some((o) => sameName(o.name, name))) return { ok: false, error: 'nameTaken' };
  if (opts.isNew && others.length >= MAX_SETS) return { ok: false, error: 'limit' };
  const s = normalizeSlots(draft.slots);
  if (!s.ok) return s;
  if (s.pairs.length === 0) return { ok: false, error: 'empty' };   // old empty rows are dropped on read; a new one cannot be made
  return { ok: true, set: { v: 1, id: meta.id, name, slots: Object.fromEntries(s.pairs.map(([slot, t]) => [String(slot), t])), createdAt: meta.createdAt, updatedAt: meta.updatedAt } };
}

/**
 * A row as the store hands it back, rebuilt from the known fields only; null when it is not a set. Any other field is dropped. A time stamp that is not an
 * ISO-8601 UTC string of at most 30 characters is replaced by `now()`. An empty set is not a set (null): old empty rows are dropped on read and on restore, and the write path refuses them.
 */
export function sanitizeSet(v: unknown, now: () => string = wallClock): ImplantSet | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || r.id === '' || r.id.length > 100 || typeof r.name !== 'string') return null;
  const name = clean(r.name);
  if (name === '' || lengthOf(name) > MAX_NAME) return null;
  const s = normalizeSlots((typeof r.slots === 'object' && r.slots !== null ? r.slots : {}) as Record<string, number>);
  if (!s.ok || s.pairs.length === 0) return null;                   // a set holds at least one implant: an empty old row is not a set (no 'Infinity' range in My sets)
  const t = now();
  return { v: 1, id: r.id, name, slots: Object.fromEntries(s.pairs.map(([slot, ty]) => [String(slot), ty])), createdAt: isStamp(r.createdAt) ? r.createdAt : t, updatedAt: isStamp(r.updatedAt) ? r.updatedAt : t };
}

/** The type ids of a set in slot order (what the engine gets). */
export const implantsOf = (set: Pick<ImplantSet, 'slots'>): number[] => Object.entries(set.slots).sort((a, b) => Number(a[0]) - Number(b[0])).map(([, t]) => t);

/**
 * The rows to write when a backup brings sets back: malformed rows and ids that exist are left out, a name that clashes gets " (2)", " (3)" ... (cut to 50
 * characters), and nothing goes past 100 sets in all.
 */
export function restoreSets(existing: readonly ImplantSet[], incoming: unknown): ImplantSet[] {
  if (!Array.isArray(incoming)) return [];
  const ids = new Set(existing.map((s) => s.id)); const names = existing.map((s) => s.name);
  const out: ImplantSet[] = [];
  for (const raw of incoming) {
    if (existing.length + out.length >= MAX_SETS) break;
    const s = sanitizeSet(raw);
    if (!s || ids.has(s.id)) continue;
    let name = s.name;
    for (let n = 2; names.some((x) => sameName(x, name)); n++) { const suffix = ` (${n})`; name = `${[...s.name].slice(0, MAX_NAME - suffix.length).join('')}${suffix}`; }
    ids.add(s.id); names.push(name); out.push({ ...s, name });
  }
  return out;
}

export interface ImplantSetsDeps {
  store: Crud<ImplantSet, null>;
  now?: () => string;
  newId?: () => string;
}
export interface ImplantSetsApi {
  /** Every saved set, by name. Rows that are not sets are left out. */
  list(): Promise<ImplantSet[]>;
  get(id: string): Promise<ImplantSet | null>;
  create(draft: ImplantSetDraft): Promise<SetResult>;
  /** Changes name and picks; the id and createdAt stay. */
  update(id: string, draft: ImplantSetDraft): Promise<SetResult>;
  remove(id: string): Promise<void>;
}

// One queue per store: create, update and remove run one after another, so the name check and the 100-set limit see every earlier write. Keyed by the store
// object, so two APIs over one store share it.
const queues = new WeakMap<object, Promise<unknown>>();

export function createImplantSets(deps: ImplantSetsDeps): ImplantSetsApi {
  const now = deps.now ?? ((): string => new Date().toISOString());
  const newId = deps.newId ?? ((): string => `is-${globalThis.crypto.randomUUID()}`);
  const list = async (): Promise<ImplantSet[]> => (await deps.store.list()).map((r) => sanitizeSet(r, now)).filter((s): s is ImplantSet => s !== null).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = (queues.get(deps.store) ?? Promise.resolve()).then(fn);
    queues.set(deps.store, run.then(() => undefined, () => undefined));
    return run;
  };
  return {
    list,
    async get(id) { return sanitizeSet(await deps.store.get(id), now); },
    create: (draft) => serial(async () => {
      const t = now();
      const r = buildSet(draft, await list(), { id: newId(), createdAt: t, updatedAt: t }, { isNew: true });
      if (r.ok) await deps.store.put(r.set, null);
      return r;
    }),
    update: (id, draft) => serial(async () => {
      const all = await list(); const old = all.find((s) => s.id === id);
      if (!old) return { ok: false, error: 'notFound' } as const;
      const r = buildSet(draft, all.filter((s) => s.id !== id), { id, createdAt: old.createdAt, updatedAt: now() }, { isNew: false });
      if (r.ok) await deps.store.put(r.set, null);
      return r;
    }),
    remove: (id) => serial(() => deps.store.remove(id)),
  };
}
