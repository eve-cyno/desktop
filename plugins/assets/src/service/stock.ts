// The `assets.stock` service 1.1.0 (an additive minor version): how many of some types the counted characters hold, per place,
// owner and coarse flag class, and which places hold anything. Industry reads it to plan where to build; nothing else does (service/accept.ts).
//
// Every method runs the shared check order of service/common.ts; the sharing setting is `shareStock` (only the boolean true is on; absent, which the
// host answers for a stored value it could not check, or any other value is off), the sync_state kind `assets`. Beyond the shared refusals:
//   - params the schema should have refused (the handler never trusts the broker)            -> bad_params  `params do not match the method`
//   - a `system` or `region` filter, or `places`, with no item data (no packs port, or it fails) -> unavailable `item data is not ready`
//   - an answer above ANSWER_MAX_BYTES                                                          -> unavailable `answer too large; ask for fewer types or places`
// No message holds a digit. The log gets exactly one line per call: `assets.stock.<method> ok` or `assets.stock.<method> <code>`.
//
// Characters counted: C of service/common.ts countedCharacters (ctx ∩ the host's list ∩ an `assets` sync_state row, then ∩ params.characterIds).
// `asOf` is the oldest `last_ok_at` over C and, when corporation rows are answered, over their `corp_assets` snapshots; null when there is none.
// `asOfByOwner` (1.1.0, stockAt only) splits that per owner key: each counted character's `last_ok_at` (null without one) and, when corporation rows are
// read, `corp-<id>` at its snapshot. `{}` when nobody counts. `asOf` is the least of its non-null values. The reader's id is never a key.
// Fitted modules are never stock.
//
// Corporation rows: only when `holders` holds 'corp', `shareCorp` is the boolean true, and the corporation is in the scope of
// service/corp-scope.ts over C (kind `corp_assets`). Such a row has `holder: 'corp'`, `ownerKey: 'corp-<id>'`, and a division class where the row or its
// parent sits in `CorpSAG1` to `CorpSAG7`. An answer whose `holders` hold 'corp' carries the `corp` marker ('shared', 'sharing-off', 'none'); one without
// carries none. Character rows come before corporation rows at the same type and place.
//
// Never in an answer: an item id, a parent id, an ESI flag, a character name, a container or ship name. A row carries a type, a root place, the owner as a
// string key, a flag class and a quantity; a place carries its id, its label (classifyRoot, as the Assets pages word it), its system, its kind.
// A row whose owner gives no ownerKey (corp-scope.ts ownerKeyOf) is left out: the host refuses `pattern` in a contributed schema, so the service keeps the shape.
import type { ServicesPort, SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import { corpPlaceRootsQuery, corpStockRowsQuery, placeRootsQuery, stockRowsQuery } from '../store/queries-stock.js';
import { loadStructureRows } from '../sync/structures-run.js';
import { flagClass, type FlagClass } from '../logic/flagclass.js';
import { rootSet, type PlaceRef, type PlaceWorld } from '../logic/stockpile.js';
import type { PlaceKind } from '../logic/places.js';
import { classifyRoots, packTables, type Packs } from '../pages/list-feed.js';
import {
  SERVICE_MESSAGES, countedCharacters, refusal, serviceKernel, type Checked, type Handler, type ServiceDeps, type Synced,
} from './common.js';
import { corpGateFor, corpPart, olderOf, ownerKeyOf, pairsJson, type CorpMarker } from './corp-scope.js';

/** The interface id in plugin.json `contributes.services`. */
export const STOCK_IFACE = 'assets.stock';
/** The methods of STOCK_IFACE, in the order `register` hands them to the host. */
export const STOCK_METHODS = ['stockAt', 'places'] as const;
export type StockMethod = typeof STOCK_METHODS[number];

/** The fixed texts of every refusal. None holds a digit. */
export const STOCK_MESSAGES = {
  ...SERVICE_MESSAGES,
  badParams: 'params do not match the method',
  notReady: 'item data is not ready',
  tooLarge: 'answer too large; ask for fewer types or places',
} as const;

export type Holder = 'char' | 'corp';

/** One row of `stockAt`: the quantity of one type at one place, held by one owner, in one flag class. */
export interface StockRowResult {
  readonly typeId: number; readonly placeId: number; readonly holder: Holder; readonly ownerKey: string; readonly flagClass: FlagClass; readonly quantity: number;
}
/** `corp` only when the call's `holders` hold 'corp'. `asOfByOwner` is new in 1.1.0 (always sent by this service; optional in the contract). */
export interface StockAtResult {
  readonly asOf: number | null; readonly asOfByOwner?: Readonly<Record<string, number | null>>; readonly rows: readonly StockRowResult[]; readonly corp?: CorpMarker;
}
/** One place of `places`. */
export interface StockPlace {
  readonly placeId: number; readonly name: string; readonly systemId: number | null; readonly kind: PlaceKind; readonly holderKinds: readonly Holder[];
}
export interface PlacesResult { readonly asOf: number | null; readonly places: readonly StockPlace[]; readonly corp?: CorpMarker }

/** The shared deps, and the item data (`sde.types`, `sde.universe`) a system or region filter and the place names need. Absent or failing: not ready. */
export type StockDeps = ServiceDeps & { packs?: () => Promise<Packs> };

export interface StockService {
  /** `{ typeIds, places?, holders?, characterIds? }` -> StockAtResult. */
  stockAt: Handler<StockAtResult>;
  /** `{ holders?, characterIds? }` -> PlacesResult. */
  places: Handler<PlacesResult>;
  /** Hands the handlers to `services.handle` for STOCK_IFACE. The page calls it in `startPage`, before any await. */
  register(services: ServicesPort): void;
}

// ---- params: the schema's rules again, by hand.
interface Params { typeIds: readonly number[]; places: readonly PlaceRef[]; holders: readonly Holder[]; characterIds: readonly number[] | null }
const PARAM_KEYS: Record<StockMethod, readonly string[]> = { stockAt: ['typeIds', 'places', 'holders', 'characterIds'], places: ['holders', 'characterIds'] };
const MAX_TYPE_IDS = 1000;
const MAX_CHARACTER_IDS = 100;
const MAX_PLACES = 100;
const PLACE_KINDS: readonly string[] = ['place', 'system', 'region'];
const HOLDERS: readonly string[] = ['char', 'corp'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1;
const unique = (a: readonly unknown[]): boolean => new Set(a).size === a.length;

function parseParams(method: StockMethod, params: unknown): Params {
  const bad = (): never => { throw refusal('bad_params', STOCK_MESSAGES.badParams); };
  if (!isObject(params)) return bad();
  if (Object.keys(params).some((k) => !PARAM_KEYS[method].includes(k))) return bad();
  const ids = (v: unknown, max: number): number[] => (Array.isArray(v) && v.length >= 1 && v.length <= max && v.every(isId) && unique(v) ? v as number[] : bad());
  const typeIds = method === 'stockAt' ? ids(params.typeIds, MAX_TYPE_IDS) : [];
  const characterIds = 'characterIds' in params ? ids(params.characterIds, MAX_CHARACTER_IDS) : null;
  let places: PlaceRef[] = [];
  if ('places' in params) {
    const v = params.places;
    if (!Array.isArray(v) || v.length > MAX_PLACES) return bad();
    places = v.map((x) => (isObject(x) && Object.keys(x).every((k) => k === 'kind' || k === 'id') && PLACE_KINDS.includes(x.kind as string) && isId(x.id)
      ? { kind: x.kind as PlaceRef['kind'], id: x.id } : bad()));
  }
  let holders: Holder[] = ['char'];
  if ('holders' in params) {
    const v = params.holders;
    if (!Array.isArray(v) || v.length < 1 || !v.every((h) => HOLDERS.includes(h as string)) || !unique(v)) return bad();
    holders = v as Holder[];
  }
  return { typeIds, places, holders, characterIds };
}

// ---- reads

const num = (v: SqlValue | undefined): number => Number(v);

/** The oldest `last_ok_at` over `members`; null when none has one. */
function asOfOf(members: readonly number[], synced: ReadonlyMap<number, Synced>): number | null {
  let out: number | null = null;
  for (const id of members) {
    const t = synced.get(id)?.lastOkAt ?? null;
    if (t !== null && (out === null || t < out)) out = t;
  }
  return out;
}

/** Each counted character's `last_ok_at` (null without one) under its owner key; an id that gives no key is left out. */
function asOfByOwnerOf(members: readonly number[], synced: ReadonlyMap<number, Synced>): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const id of members) {
    const k = ownerKeyOf('char', id);
    if (k !== null) out[k] = synced.get(id)?.lastOkAt ?? null;
  }
  return out;
}

/** `<0|1>:<parent flag>:<own flag>` (queries-stock.ts) as the class of a row of `holderKind`; null for a fitted slot. */
function classOfKey(key: string, holderKind: Holder): FlagClass | null {
  const a = key.indexOf(':'), b = key.indexOf(':', a + 1);
  const parent = key.slice(a + 1, b);
  return flagClass({ hasParent: key.slice(0, a) === '1', parentFlag: parent === '' ? null : parent, flag: key.slice(b + 1), holderKind });
}

const HOLDER_RANK: Record<Holder, number> = { char: 0, corp: 1 };

/** Builds the handlers over `deps`. Nothing runs until a call arrives. */
export function createStockService(deps: StockDeps): StockService {
  const kernel = serviceKernel(STOCK_IFACE, deps);

  /** The item data, or `item data is not ready`. */
  async function packs(): Promise<Packs> {
    if (deps.packs === undefined) throw refusal('unavailable', STOCK_MESSAGES.notReady);
    // A port that throws instead of rejecting is the same failure (wrapped, so the throw never escapes as `internal`).
    return Promise.resolve().then(() => deps.packs!()).catch(() => { throw refusal('unavailable', STOCK_MESSAGES.notReady); });
  }
  /** The characters the host lists now: whose structure lookups may name or locate a place. */
  async function listed(): Promise<Set<number>> {
    const list = await deps.characters.list().catch(() => { throw refusal('internal', SERVICE_MESSAGES.queryFailed); });
    return new Set(list.map((c) => c.id));
  }

  /** The roots a places filter counts in; null: every root. A place filter needs no item data; a system or region does. */
  async function rootsOf(store: Store, places: readonly PlaceRef[]): Promise<number[] | null> {
    if (places.every((p) => p.kind === 'place')) return rootSet(places, { stationsBySystem: new Map(), structuresBySystem: new Map(), systemsByRegion: new Map() });
    const t = packTables(await packs());
    const owners = await listed();
    const structures = new Map<number, number[]>();
    for (const s of await loadStructureRows(store)) {
      if (s.state !== 'ok' || s.systemId === null || !owners.has(s.ownerCharId)) continue;
      (structures.get(s.systemId) ?? structures.set(s.systemId, []).get(s.systemId)!).push(s.structureId);
    }
    const world: PlaceWorld = { stationsBySystem: t.stations, structuresBySystem: structures, systemsByRegion: t.regions };
    return rootSet(places, world);
  }

  async function stockAt(c: Checked<Params>): Promise<StockAtResult> {
    const members = await countedCharacters(c.synced, deps.characters, c.ctx, c.p.characterIds);
    const gate = await corpGateFor(deps.permissions, c.settings, c.p.holders, deps.clock.now());
    const corp = await corpPart(c.store, c.settings, c.p.holders, members, 'corp_assets', gate);
    const marked = (r: { asOf: number | null; asOfByOwner: Record<string, number | null>; rows: StockRowResult[] }): StockAtResult =>
      (corp === null ? r : { ...r, corp: corp.marker });
    if (members.length === 0) return marked({ asOf: null, asOfByOwner: {}, rows: [] });
    let asOf = asOfOf(members, c.synced);
    const asOfByOwner = asOfByOwnerOf(members, c.synced);
    const wantChar = c.p.holders.includes('char');
    if (!wantChar && corp?.scope == null) return marked({ asOf, asOfByOwner, rows: [] });
    const roots = await rootsOf(c.store, c.p.places);
    const sums = new Map<string, { typeId: number; placeId: number; holder: Holder; owner: number; flagClass: FlagClass; quantity: number }>();
    const add = (holder: Holder, r: readonly SqlValue[]): void => {
      const cls = classOfKey(String(r[3]), holder);
      if (cls === null) return;
      const typeId = num(r[0]), placeId = num(r[1]), owner = num(r[2]);
      const k = `${typeId}:${placeId}:${holder}:${owner}:${cls}`;
      const had = sums.get(k);
      if (had) had.quantity += num(r[4]);
      else sums.set(k, { typeId, placeId, holder, owner, flagClass: cls, quantity: num(r[4]) });
    };
    if (wantChar) for (const r of (await c.store.all(stockRowsQuery(members, c.p.typeIds, roots))).rows) add('char', r);
    if (corp?.scope) {
      for (const r of (await c.store.all(corpStockRowsQuery(pairsJson(corp.scope.pairs), c.p.typeIds, roots))).rows) add('corp', r);
      asOf = olderOf(asOf, corp.scope.asOf);
      for (const p of corp.scope.pairs) {
        const k = ownerKeyOf('corp', p.corp);
        if (k !== null) asOfByOwner[k] = olderOf(asOfByOwner[k] ?? null, p.at);
      }
    }
    const rows = [...sums.values()].filter((s) => s.quantity > 0)
      .sort((a, b) => a.typeId - b.typeId || a.placeId - b.placeId || HOLDER_RANK[a.holder] - HOLDER_RANK[b.holder] || a.owner - b.owner
        || (a.flagClass < b.flagClass ? -1 : a.flagClass > b.flagClass ? 1 : 0))
      .flatMap((s): StockRowResult[] => {
        const ownerKey = ownerKeyOf(s.holder, s.owner); // null: an owner that is not a positive safe integer, the row is left out
        return ownerKey === null ? [] : [{ typeId: s.typeId, placeId: s.placeId, holder: s.holder, ownerKey, flagClass: s.flagClass, quantity: s.quantity }];
      });
    return marked({ asOf, asOfByOwner, rows });
  }

  async function places(c: Checked<Params>): Promise<PlacesResult> {
    const members = await countedCharacters(c.synced, deps.characters, c.ctx, c.p.characterIds);
    const gate = await corpGateFor(deps.permissions, c.settings, c.p.holders, deps.clock.now());
    const corp = await corpPart(c.store, c.settings, c.p.holders, members, 'corp_assets', gate);
    const marked = (r: { asOf: number | null; places: StockPlace[] }): PlacesResult => (corp === null ? r : { ...r, corp: corp.marker });
    if (members.length === 0) return marked({ asOf: null, places: [] });
    let asOf = asOfOf(members, c.synced);
    const wantChar = c.p.holders.includes('char');
    if (!wantChar && corp?.scope == null) return marked({ asOf, places: [] });
    const pk = await packs();
    const found = new Map<number, { rootType: string; kinds: Set<Holder> }>();
    const add = (holder: Holder, r: readonly SqlValue[]): void => {
      const id = num(r[0]);
      const had = found.get(id);
      if (had) had.kinds.add(holder);
      else found.set(id, { rootType: String(r[1]), kinds: new Set([holder]) });
    };
    if (wantChar) for (const r of (await c.store.all(placeRootsQuery(members))).rows) add('char', r);
    if (corp?.scope) {
      for (const r of (await c.store.all(corpPlaceRootsQuery(pairsJson(corp.scope.pairs)))).rows) add('corp', r);
      asOf = olderOf(asOf, corp.scope.asOf);
    }
    const roots = [...found.entries()].map(([id, f]) => ({ id, rootType: f.rootType })).sort((a, b) => a.id - b.id);
    const named = await classifyRoots(c.store, pk, await listed(), roots);
    const kindsOf = (id: number): Holder[] => (['char', 'corp'] as const).filter((h) => found.get(id)?.kinds.has(h));
    return marked({ asOf, places: named.map((p): StockPlace => ({ placeId: p.id, name: p.label, systemId: p.systemId, kind: p.kind, holderKinds: kindsOf(p.id) })) });
  }

  function handler<R>(method: StockMethod, body: (c: Checked<Params>) => Promise<R>): Handler<R> {
    return kernel.method(method, {
      gate: (s) => s.shareStock === true,
      kind: 'assets',
      parse: (params) => parseParams(method, params),
      body,
      tooLarge: { code: 'unavailable', message: STOCK_MESSAGES.tooLarge },
    });
  }

  const svc: StockService = {
    stockAt: handler('stockAt', stockAt),
    places: handler('places', places),
    register(services: ServicesPort): void {
      for (const m of STOCK_METHODS) services.handle(STOCK_IFACE, m, (params, consumer, ctx) => svc[m](params, consumer, ctx));
    },
  };
  return svc;
}
