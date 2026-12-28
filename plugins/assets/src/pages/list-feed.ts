// What the page tells the list Worker besides the rows: the packs for `init`, the holder table, the place roots and the price book. Each reader turns
// store rows into the protocol's message; none of them touches the DOM or the Worker.
import type { DataPort } from '../ports.js';
import type { Store } from '../store/store.js';
import { loadStructureRows } from '../sync/structures-run.js';
import { classifyRoot, type Place, type PlaceRoot, type StructureInfo } from '../logic/places.js';
import { decodeTypes, type TypesPack } from '../logic/typespack.js';
import { decodeUniverse, type Universe } from '../logic/universepack.js';
import { clip } from '../logic/format.js';
import { divisionLabel } from '../logic/corp.js';
import { S22 } from '../strings.js';
import { readCorporations } from './corp-feed.js';
import type { PriceCtx } from '../logic/worth.js';
import { hubCtxOf, readHubFeed } from '../store/hub-basis.js';
import { MAX_PLACE_NAME } from '../view/placename.js';
import { MAX_TEXT, type HolderMsg, type PlaceRootMsg, type PricesMsg } from '../worker/protocol.js';

export interface Packs { types: TypesPack; universe: Universe; typesBytes: Uint8Array; universeBytes: Uint8Array }

/** Reads and decodes `sde.types` and `sde.universe` once. A failure is not cached, so the next call asks again. */
export function packsLoader(data: DataPort): () => Promise<Packs> {
  let memo: Promise<Packs> | null = null;
  return () => {
    memo ??= Promise.all([data.getPack({ id: 'sde.types' }), data.getPack({ id: 'sde.universe' })])
      .then(([t, u]) => ({ types: decodeTypes(t.bytes, t.version), universe: decodeUniverse(u.bytes, u.version), typesBytes: t.bytes, universeBytes: u.bytes }));
    memo.catch(() => { memo = null; });
    return memo;
  };
}

/** A copy of the bytes as an ArrayBuffer the `init` message can own (the page keeps its own for a fallback replay). */
export const bufferOf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer as ArrayBuffer;

/** A holder of the list and what the page needs beyond the Worker's table: its row in the loader and the time of the next asset run. */
export interface HolderInfo extends HolderMsg {
  ownerCharId: number; holderId: number; nextDueAt: number;
  /** A corporation holder (`ownerId` and `holderId` are the corporation, `ownerCharId` its reader); the labels of its hangar flags (the loader's `corp`). */
  corp?: { flagLabels: ReadonlyMap<string, string> };
}

// A holder is an owner's assets with a completed snapshot (`last_ok_at` is set by the swap). `attention`: the owner has a row that needs the user: a lost token of any kind, or a missing scope of an asset kind (a business scope never granted does not count).
const HOLDERS_SQL = `SELECT s.owner_char_id, s.subject_id, s.data_as_of, s.next_due_at,
  EXISTS (SELECT 1 FROM sync_state x WHERE x.owner_char_id = s.owner_char_id AND (x.state = 'reauth' OR (x.state = 'scope_missing' AND x.kind IN ('assets', 'asset_names', 'structures'))))
 FROM sync_state s WHERE s.kind = 'assets' AND s.last_ok_at IS NOT NULL ORDER BY s.owner_char_id, s.subject_id`;

// A corporation holder is its reader's `corp_assets` snapshot (subject = the corporation); the rows are `asset` with `holder_kind 'corp'` (queries-corp.ts).
const CORP_HOLDERS_SQL = `SELECT owner_char_id, subject_id, data_as_of, next_due_at FROM sync_state s WHERE kind = 'corp_assets' AND last_ok_at IS NOT NULL
  AND EXISTS (SELECT 1 FROM corp_link l WHERE l.owner_char_id = s.owner_char_id AND l.corporation_id = s.subject_id AND l.is_reader = 1) ORDER BY owner_char_id, subject_id`; // one holder per corporation: its reader's (a former reader's kept row is no holder)

/**
 * The holders with a snapshot whose owner the host still lists, in a stable order: a holder known in `prev` keeps its index (the Worker's table and the loader
 * use it), a new one gets the next free index. The characters come first, then the corporations in the order of the scope menu; a corporation holder shows as
 * `Corp: <name>`, with the corporation as its owner id, and is left out until its name is known.
 */
export async function readHolders(store: Pick<Store, 'all'>, chars: ReadonlyArray<{ id: number; name: string }>, prev: readonly HolderInfo[] = []): Promise<HolderInfo[]> {
  const names = new Map(chars.map((c) => [c.id, c.name]));
  const [r, cr, world] = await Promise.all([
    store.all({ name: 'list.holders', sql: HOLDERS_SQL, params: [] }),
    store.all({ name: 'list.corpHolders', sql: CORP_HOLDERS_SQL, params: [], keyset: ['owner_char_id', 'subject_id'] }),
    readCorporations(store, chars, false),
  ]);
  const used = new Set<number>();
  const rows = r.rows.filter((x) => names.has(Number(x[0])));
  const rank = new Map(world.entries.map((e, i) => [e.id, i]));
  const corpRows = cr.rows.filter((x) => names.has(Number(x[0])) && rank.has(Number(x[1])));
  const known = (owner: number, holder: number): HolderInfo | undefined => prev.find((p) => p.ownerCharId === owner && p.holderId === holder);
  for (const x of [...rows, ...corpRows]) { const k = known(Number(x[0]), Number(x[1])); if (k) used.add(k.idx); }
  let next = 0;
  const free = (): number => { while (used.has(next)) next++; used.add(next); return next; };
  const people = rows.map((x): HolderInfo => {
    const owner = Number(x[0]), holder = Number(x[1]);
    return {
      idx: known(owner, holder)?.idx ?? free(), ownerId: owner, ownerCharId: owner, holderId: holder, name: names.get(owner)!,
      attention: Number(x[4]) === 1, dataAsOf: x[2] === null ? null : Number(x[2]), nextDueAt: Number(x[3]),
    };
  });
  const corps = corpRows.map((x): HolderInfo => {
    const owner = Number(x[0]), corp = Number(x[1]);
    const hangar = world.hangar.get(corp);
    return {
      idx: known(owner, corp)?.idx ?? free(), ownerId: corp, ownerCharId: owner, holderId: corp, name: S22.corp(world.names.get(corp)!),
      attention: false, dataAsOf: x[2] === null ? null : Number(x[2]), nextDueAt: Number(x[3]), corpRank: rank.get(corp)!,
      corp: { flagLabels: new Map([1, 2, 3, 4, 5, 6, 7].map((n) => [`CorpSAG${n}`, divisionLabel(hangar?.get(n), n)] as const)) },
    };
  }).sort((a, b) => a.corpRank! - b.corpRank!);
  return [...people, ...corps];
}

/**
 * The roots of every held item, classified (station, system, structure, your name, no access, unknown) with their labels; the Worker has no other way to
 * word a place. Only the structure rows of `owners` (the characters the host lists now) count: a hidden owner's lookup never names a place.
 */
export async function readPlaces(store: Pick<Store, 'all'>, packs: Packs, owners: Iterable<number>): Promise<PlaceRootMsg[]> {
  const roots = await store.all({ name: 'list.roots', sql: 'SELECT DISTINCT root_id, root_type FROM asset', params: [], keyset: ['root_id', 'root_type'] }); // a corporation's roots too (its office places)
  return classifyRoots(store, packs, owners, roots.rows.map((x) => ({ id: Number(x[0]), rootType: String(x[1]) })));
}

/**
 * `roots` classified as readPlaces does, in the order given, each label cut to MAX_TEXT units. Only the structure rows of `owners` count. Also the
 * `places` answer of `assets.stock` (service/stock.ts), so a place is named the same on the Assets pages and to a consumer.
 */
export async function classifyRoots(store: Pick<Store, 'all'>, packs: Packs, owners: Iterable<number>, roots: readonly PlaceRoot[]): Promise<Place[]> {
  const listed = new Set(owners);
  const [structs, named] = await Promise.all([
    loadStructureRows(store),
    store.all({ name: 'list.placeNames', sql: 'SELECT location_id, name, system_id FROM place_name', params: [], keyset: ['location_id'] }),
  ]);
  const structures = new Map<number, StructureInfo>();
  for (const s of structs) {
    if (!listed.has(s.ownerCharId)) continue;
    const have = structures.get(s.structureId);
    if (have?.state === 'ok') continue; // an `ok` row of any listed character wins
    if (!have || s.state === 'ok' || (s.state === 'forbidden' && have.state !== 'forbidden')) structures.set(s.structureId, { state: s.state, name: s.name, systemId: s.systemId });
  }
  // a label is limited to MAX_TEXT units (the `places` message is refused above it): a stored name is cut so its suffix survives, any other label is cut after it is built
  const placeNames = new Map(named.rows.map((x) => [Number(x[0]), { name: clip(String(x[1]), MAX_PLACE_NAME), systemId: x[2] === null ? null : Number(x[2]) }]));
  const stations = new Map<number, { name: string; systemId: number }>();
  for (const r of roots) { const st = packs.types.station(r.id); if (st) stations.set(r.id, st); }
  const ctx = { stations, systems: new Set(packs.universe.systemIds()), structures, placeNames, systemName: (id: number) => packs.universe.system(id)?.name };
  return roots.map((r) => {
    const p = classifyRoot(r, ctx);
    return { ...p, label: clip(p.label, MAX_TEXT) };
  });
}

const tables = new WeakMap<Packs, PackTables>();
export interface PackTables { stations: Map<number, number[]>; regions: Map<number, number[]> }
/** The place tables of the packs (the NPC stations of each system, the systems of each region), built once per decoded pack. */
export function packTables(packs: Packs): PackTables {
  let w = tables.get(packs);
  if (!w) {
    const stations = new Map<number, number[]>(), regions = new Map<number, number[]>();
    for (const id of packs.types.stationIds()) {
      const s = packs.types.station(id);
      if (s) (stations.get(s.systemId) ?? stations.set(s.systemId, []).get(s.systemId)!).push(id);
    }
    for (const id of packs.universe.systemIds()) {
      const s = packs.universe.system(id);
      if (s) (regions.get(s.regionId) ?? regions.set(s.regionId, []).get(s.regionId)!).push(id);
    }
    tables.set(packs, w = { stations, regions });
  }
  return w;
}

export interface PriceFeed { msg: PricesMsg; customSetAt: Map<string, number> }

/** The price rule's context from a `prices` feed (a missing average or adjusted price, NaN in the message, is null). */
export function priceCtxOf(feed: PriceFeed | null, now: number, staleHours: number): PriceCtx {
  const prices = new Map<number, { average: number | null; adjusted: number | null }>();
  const custom = new Map<string, number>();
  if (feed) {
    const m = feed.msg;
    m.typeIds.forEach((t, i) => prices.set(t, { average: Number.isNaN(m.average[i]!) ? null : m.average[i]!, adjusted: Number.isNaN(m.adjusted[i]!) ? null : m.adjusted[i]! }));
    for (const c of m.custom) custom.set(`${c.typeId}:${c.variant}`, c.isk);
  }
  return { book: feed?.msg.fetchedAt == null ? null : { fetchedAt: feed.msg.fetchedAt }, prices, custom: (t, v) => custom.get(`${t}:${v}`), now, staleHours, hub: hubCtxOf(feed?.msg.hub) };
}

/** The price book, the user's custom prices and the stale limit, as the `prices` message. A missing average or adjusted price is NaN (the engine reads `> 0`). */
export async function readPrices(store: Pick<Store, 'all'>, staleHours: number): Promise<PriceFeed> {
  const [book, prices, custom, hub] = await Promise.all([
    store.all({ name: 'list.priceBook', sql: 'SELECT fetched_at, error_code FROM price_book WHERE id = 1', params: [] }),
    store.all({ name: 'list.prices', sql: 'SELECT type_id, average, adjusted FROM price', params: [], keyset: ['type_id'] }),
    store.all({ name: 'list.customPrices', sql: 'SELECT type_id, variant, isk, set_at FROM custom_price', params: [], keyset: ['type_id', 'variant'] }),
    readHubFeed(store),
  ]);
  const n = prices.rows.length;
  const typeIds = new Int32Array(n), average = new Float64Array(n), adjusted = new Float64Array(n);
  prices.rows.forEach((x, i) => { typeIds[i] = Number(x[0]); average[i] = x[1] === null ? Number.NaN : Number(x[1]); adjusted[i] = x[2] === null ? Number.NaN : Number(x[2]); });
  const b = book.rows[0];
  const customSetAt = new Map<string, number>();
  for (const x of custom.rows) customSetAt.set(`${Number(x[0])}:${String(x[1])}`, Number(x[3]));
  return {
    customSetAt,
    msg: {
      type: 'prices', typeIds, average, adjusted, fetchedAt: b && b[0] !== null ? Number(b[0]) : null, staleHours,
      failed: b !== undefined && b[1] !== null,
      ...(hub ? { hub } : {}),
      custom: custom.rows.map((x) => ({ typeId: Number(x[0]), variant: String(x[1]), isk: Number(x[2]), setAt: Number(x[3]) })),
    },
  };
}
