// The Assets consumer: `assets.stock` and `assets.industry` through the host's `services.call`.
//
// Every answer is an Avail: the value, or a state the wizard shows. Nothing is thrown into the UI. The refusal text selects the state:
//   `sharing is off in Assets`              -> sharing-off   (the user turned the service's sharing off in Assets)
//   `Assets answers built-in plugins only`  -> not-official  (a developer-folder or sideloaded copy of Industry)
//   `Assets cannot open its data`           -> no-data
//   anything else (a failed read, a too-large answer (blueprints asks for its types in halves first), no consent, no provider, a timeout, an answer of an unknown shape) -> failed;
//   a host refusal whose text is a bare method name (`services.call`) reads as NOT_AVAILABLE with its code
//
// The services take at most 1000 type ids and 100 places per call, so larger asks are split and the answers merged. Each answer is
// checked against the shapes of types.ts before it is passed on: the engine snapshots are built from it.
import type { Avail, BlueprintRow, BlueprintsResult, CorpMarker, Holder, JobRow, JobsResult, PlacesResult, StockAtResult, StockPlace, StockRowResult, UnavailableState } from './types.js';
import { ASSETS_MESSAGES, MAX_PLACES, MAX_TYPE_IDS } from './types.js';

/** The subset of the host's ServicesNamespace the consumer calls. */
export interface ServicesPort { call(p: { interface: string; method: string; params?: unknown }): Promise<unknown> }

/** Narrows a call: `holders` defaults to the characters only; `characterIds` narrows the counted characters, never widens them. */
export interface CallOpts { readonly holders?: readonly Holder[]; readonly characterIds?: readonly number[] }
export interface JobsOpts extends CallOpts { readonly activeOnly?: boolean; readonly sinceMs?: number }

export interface AssetsSource {
  places(opts?: CallOpts): Promise<Avail<PlacesResult>>;
  /** The stock of `typeIds` at the root places `placeIds`. No type or no place asks nothing and answers no rows. */
  stockAt(typeIds: readonly number[], placeIds: readonly number[], opts?: CallOpts): Promise<Avail<StockAtResult>>;
  /** Every blueprint, or those of `typeIds`. */
  blueprints(typeIds?: readonly number[], opts?: CallOpts): Promise<Avail<BlueprintsResult>>;
  jobs(opts?: JobsOpts): Promise<Avail<JobsResult>>;
}

export const STOCK_IFACE = 'assets.stock';
export const INDUSTRY_IFACE = 'assets.industry';
/** The failed state's text when the host gives the plugin no services namespace. */
export const NO_SERVICES = 'the host offers no services to Industry';
/** The failed state's text for an answer the plugin cannot read. */
export const BAD_ANSWER = 'Assets answered in a shape Industry cannot read';

// ---- refusals

type Unavailable = { ok: false; state: UnavailableState; message: string };

/** The failed state's text when the host refuses the call with only the method name as its text (`services.call`); the code follows in parentheses. */
export const NOT_AVAILABLE = 'Assets is not available to Industry';

function unavailable(e: unknown): Unavailable {
  const raw = (e as { message?: unknown } | null)?.message;
  const code = (e as { code?: unknown } | null)?.code;
  const bare = typeof raw === 'string' && /^[\w.]+$/.test(raw);
  const message = bare ? `${NOT_AVAILABLE}${typeof code === 'string' && code !== '' ? ` (${code})` : ''}.`
    : typeof raw === 'string' && raw !== '' ? raw : 'Assets did not answer';
  const state: UnavailableState = message === ASSETS_MESSAGES.sharingOff ? 'sharing-off'
    : message === ASSETS_MESSAGES.builtInOnly ? 'not-official'
      : message === ASSETS_MESSAGES.noData ? 'no-data' : 'failed';
  return { ok: false, state, message };
}

class BadAnswer extends Error { constructor() { super(BAD_ANSWER); } }

// ---- shape checks: the host checks the provider's result schema; the consumer checks again what it reads.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isCount = (v: unknown): v is number => isInt(v) && v >= 0;
const isIntOrNull = (v: unknown): boolean => v === null || isInt(v);
const isIdOrNull = (v: unknown): boolean => v === null || isId(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';
const HOLDERS: readonly unknown[] = ['char', 'corp'];
const MARKERS: readonly unknown[] = ['shared', 'sharing-off', 'none'];
const PLACE_KINDS: readonly unknown[] = ['station', 'system', 'structure', 'no_access', 'named', 'unknown'];
const isFlagClass = (v: unknown): boolean => v === 'hangar' || v === 'container' || v === 'ship' || v === 'deliveries' || (typeof v === 'string' && /^corp-division-[1-7]$/.test(v));
const owned = (r: Obj): boolean => HOLDERS.includes(r.holder) && isStr(r.ownerKey);

const isStockRow = (r: unknown): r is StockRowResult => isObj(r) && isId(r.typeId) && isId(r.placeId) && owned(r) && isFlagClass(r.flagClass) && isCount(r.quantity);
const isPlace = (r: unknown): r is StockPlace => isObj(r) && isId(r.placeId) && typeof r.name === 'string' && isIdOrNull(r.systemId)
  && PLACE_KINDS.includes(r.kind) && Array.isArray(r.holderKinds) && r.holderKinds.every((h) => HOLDERS.includes(h));
const isBlueprint = (r: unknown): r is BlueprintRow => isObj(r) && isId(r.typeId) && (r.kind === 'original' || r.kind === 'copy') && isId(r.quantity)
  && isIntOrNull(r.me) && isIntOrNull(r.te) && isIntOrNull(r.runs) && isId(r.placeId) && owned(r) && isStr(r.itemKey);
const isJob = (r: unknown): r is JobRow => isObj(r) && isId(r.jobId) && isInt(r.activity) && isIdOrNull(r.blueprintTypeId) && isIdOrNull(r.productTypeId)
  && isIntOrNull(r.runs) && isIntOrNull(r.licensedRuns) && isStr(r.status) && isIntOrNull(r.startAt) && isIntOrNull(r.endAt)
  && (r.completedAt === undefined || isInt(r.completedAt)) && (r.successfulRuns === undefined || isIntOrNull(r.successfulRuns))
  && isIdOrNull(r.facilityId) && isIdOrNull(r.placeId) && owned(r) && typeof r.installedByCountedCharacter === 'boolean'
  && (r.installerId === undefined || isId(r.installerId));

/** `{asOf, <key>: rows, corp?}` with every row passing `row`, or BadAnswer. */
function readList<R>(v: unknown, key: 'rows' | 'places', row: (r: unknown) => r is R): { asOf: number | null; list: R[]; corp?: CorpMarker } {
  if (!isObj(v) || !(v.asOf === null || isInt(v.asOf))) throw new BadAnswer();
  const list = v[key];
  if (!Array.isArray(list) || !list.every(row)) throw new BadAnswer();
  if (v.corp !== undefined && !MARKERS.includes(v.corp)) throw new BadAnswer();
  return { asOf: v.asOf, list, ...(v.corp === undefined ? {} : { corp: v.corp as CorpMarker }) };
}

/**
 * Assets 1.1.0 `asOfByOwner`: absent (a 1.0.0 provider), or owner keys to a read time >= 0 or null; anything else is BadAnswer.
 * The map has no prototype, and a `__proto__` key is BadAnswer: no owner id is spelled so.
 */
function readByOwner(v: unknown): Record<string, number | null> | undefined {
  if (!isObj(v) || v.asOfByOwner === undefined) return undefined;
  const m = v.asOfByOwner;
  if (!isObj(m)) throw new BadAnswer();
  const out = Object.create(null) as Record<string, number | null>;
  for (const [k, t] of Object.entries(m)) {
    if (k === '' || k === '__proto__' || !(t === null || isCount(t))) throw new BadAnswer();
    out[k] = t;
  }
  return out;
}

// ---- merging chunked answers

const chunks = <T>(a: readonly T[], n: number): T[][] => { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
const uniq = (a: readonly number[]): number[] => [...new Set(a)];
/** The oldest time; null only when every chunk has none. */
const olderOf = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));
/** The least shared marker over the chunks: sharing-off before none before shared. */
const MARKER_RANK: Record<CorpMarker, number> = { 'sharing-off': 0, none: 1, shared: 2 };
const leastMarker = (a: CorpMarker | undefined, b: CorpMarker | undefined): CorpMarker | undefined =>
  (a === undefined ? b : b === undefined ? a : MARKER_RANK[a] <= MARKER_RANK[b] ? a : b);
/**
 * The per-owner times over the chunks: each owner's oldest time, as `olderOf` does for asOf. A chunk without the field leaves it out of
 * the whole answer, so an owner never gets a time that some chunk's rows were not read at. One race is accepted: a sync that finishes
 * between two chunk calls can give an owner a later time than the first chunk's rows were read at (rare; the next read corrects it).
 */
function mergeByOwner(parts: readonly (Record<string, number | null> | undefined)[]): Record<string, number | null> | undefined {
  if (parts.length === 0 || parts.some((p) => p === undefined)) return undefined;
  const out = new Map<string, number | null>();
  for (const p of parts as Record<string, number | null>[]) {
    for (const [k, t] of Object.entries(p)) out.set(k, out.has(k) ? olderOf(out.get(k)!, t) : t);
  }
  return Object.fromEntries(out);
}

interface Merged<R> { asOf: number | null; rows: R[]; corp?: CorpMarker }
function merge<R>(parts: readonly { asOf: number | null; list: R[]; corp?: CorpMarker }[]): Merged<R> {
  let asOf: number | null = null;
  let corp: CorpMarker | undefined;
  const rows: R[] = [];
  for (const p of parts) { asOf = olderOf(asOf, p.asOf); corp = leastMarker(corp, p.corp); for (const r of p.list) rows.push(r); }
  return { asOf, rows, ...(corp === undefined ? {} : { corp }) };
}

/**
 * Whether a failed answer is a real answer that nobody is there to give blueprints: sharing off, a copy Assets does not serve, no data, Assets not
 * installed, off or not consented (the host's `not_permitted` refusal) or without the method (`not_found`) or the host with no services at all. Every other failure (a crash,
 * `service unavailable`, a rate limit, a timeout, an answer of a shape Industry cannot read) is a read that did not land.
 */
export const assetsAbsent = (r: { state: UnavailableState; message: string }): boolean =>
  r.state === 'sharing-off' || r.state === 'not-official' || r.state === 'no-data' || r.message === NO_SERVICES || r.message === `${NOT_AVAILABLE} (not_permitted).` || r.message === `${NOT_AVAILABLE} (not_found).`;

/**
 * The type ids of the blueprints an answer lists, for a re-price. Null is a real answer that names none (assetsAbsent); a failed read throws, so the
 * re-price sees no answer and is refused (track/input.ts assets_silent) instead of being stored without its formulas.
 */
export function ownedTypes(b: Avail<BlueprintsResult>): ReadonlySet<number> | null {
  if (b.ok) return new Set(b.value.rows.map((x) => x.typeId));
  if (assetsAbsent(b)) return null;
  throw new Error(b.message);
}

/** The most characters one Assets call names (its schema: 1 to 100). */
const MAX_CHARACTERS = 100;

/**
 * Which of `typeIds` the characters, or a corporation whose data the player shares with Industry, hold a blueprint of, for a re-price. With no character there is nobody to ask for, and Assets is not called (its schema
 * refuses an empty list, which would read as a failure that no retry can end): null, as every other real "no blueprints" answer.
 */
export async function readOwnedTypes(assets: Pick<AssetsSource, 'blueprints'>, typeIds: readonly number[], characterIds: readonly number[]): Promise<ReadonlySet<number> | null> {
  const owned = new Set<number>();
  let answered = false;
  for (const part of chunks(uniq(characterIds), MAX_CHARACTERS)) {
    const types = ownedTypes(await assets.blueprints([...typeIds], { characterIds: part, holders: ['char', 'corp'] }));
    if (types === null) return null;
    answered = true;
    for (const t of types) owned.add(t);
  }
  return answered ? owned : null;
}

/** Builds the consumer over the host's services namespace; `undefined` (no namespace) answers the failed state. */
export function createAssetsSource(services: ServicesPort | undefined): AssetsSource {
  async function ask<T>(iface: string, method: string, params: Obj, read: (v: unknown) => T): Promise<T> {
    if (services === undefined) throw new Error(NO_SERVICES);
    return read(await services.call({ interface: iface, method, params }));
  }
  /** Runs `body`, turning every refusal into its state. */
  async function avail<T>(body: () => Promise<T>): Promise<Avail<T>> {
    try { return { ok: true, value: await body() }; } catch (e) { return unavailable(e); }
  }
  const base = (o: CallOpts | undefined): Obj => ({
    ...(o?.holders === undefined ? {} : { holders: [...o.holders] }),
    ...(o?.characterIds === undefined ? {} : { characterIds: [...o.characterIds] }),
  });

  return {
    places: (opts) => avail(async () => {
      const p = await ask(STOCK_IFACE, 'places', base(opts), (v) => readList(v, 'places', isPlace));
      return { asOf: p.asOf, places: p.list, ...(p.corp === undefined ? {} : { corp: p.corp }) };
    }),

    stockAt: (typeIds, placeIds, opts) => avail(async () => {
      const types = uniq(typeIds), places = uniq(placeIds);
      if (types.length === 0 || places.length === 0) return { asOf: null, rows: [] };
      const parts = [];
      const owners = [];
      for (const t of chunks(types, MAX_TYPE_IDS)) for (const pl of chunks(places, MAX_PLACES)) {
        const params = { typeIds: t, places: pl.map((id) => ({ kind: 'place', id })), ...base(opts) };
        const part = await ask(STOCK_IFACE, 'stockAt', params, (v) => ({ list: readList(v, 'rows', isStockRow), byOwner: readByOwner(v) }));
        parts.push(part.list);
        owners.push(part.byOwner);
      }
      const byOwner = mergeByOwner(owners);
      return { ...merge(parts), ...(byOwner === undefined ? {} : { asOfByOwner: byOwner }) };
    }),

    blueprints: (typeIds, opts) => avail(async () => {
      const read = (v: unknown): ReturnType<typeof readList<BlueprintRow>> => readList(v, 'rows', isBlueprint);
      if (typeIds === undefined) return merge([await ask(INDUSTRY_IFACE, 'blueprints', base(opts), read)]);
      const types = uniq(typeIds);
      if (types.length === 0) return { asOf: null, rows: [] };
      type Part = ReturnType<typeof read>;
      // Assets refuses an answer above 240 KiB, about 1,600 rows: many copies of a few types. The same types are asked again in halves.
      const part = async (t: number[]): Promise<Part[]> => {
        try { return [await ask(INDUSTRY_IFACE, 'blueprints', { typeIds: t, ...base(opts) }, read)]; } catch (e) {
          if (t.length < 2 || (e as { message?: unknown } | null)?.message !== ASSETS_MESSAGES.industryTooLarge) throw e;
          const half = Math.ceil(t.length / 2);
          return [...await part(t.slice(0, half)), ...await part(t.slice(half))];
        }
      };
      const parts: Part[] = [];
      for (const t of chunks(types, MAX_TYPE_IDS)) parts.push(...await part(t));
      const m = merge(parts);
      // An item key is an ordinal within one answer; over several parts they are numbered again so they stay unique.
      return parts.length === 1 ? m : { ...m, rows: m.rows.map((r, i) => ({ ...r, itemKey: `b${i + 1}` })) };
    }),

    jobs: (opts) => avail(async () => {
      const params = {
        ...base(opts),
        ...(opts?.activeOnly === undefined ? {} : { activeOnly: opts.activeOnly }),
        ...(opts?.sinceMs === undefined ? {} : { sinceMs: opts.sinceMs }),
      };
      return merge([await ask(INDUSTRY_IFACE, 'jobs', params, (v) => readList(v, 'rows', isJob))]);
    }),
  };
}
