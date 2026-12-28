// The price basis and the held hub table, read from and written to the store. `price_basis` and `price_hub` are the plugin's own local data in
// `meta`, not settings. A stored value that is not one of the known words reads as the default. Times in `hub_price.as_of` are unix seconds.
import { DEFAULT_BASIS, DEFAULT_HUB, parseBasis, parseHub, sideOf, type HubKey, type HubPriceCtx, type PriceBasis } from '../logic/prices.js';
import type { NamedQuery, WriteBatch } from './queries.js';
import type { Store } from './store.js';

export const BASIS_KEY = 'price_basis';
export const HUB_META_KEY = 'price_hub';

export const basisQuery: NamedQuery = { name: 'basis.read', sql: `SELECT key, value FROM meta WHERE key IN ('${BASIS_KEY}', '${HUB_META_KEY}')`, params: [], keyset: ['key'] };

/** The chosen basis and hub from the `basisQuery` rows; absent or invalid values are the defaults. */
export function basisOf(rows: readonly (readonly unknown[])[]): { basis: PriceBasis; hub: HubKey } {
  let basis: PriceBasis = DEFAULT_BASIS, hub: HubKey = DEFAULT_HUB;
  for (const [k, v] of rows) { if (k === BASIS_KEY) basis = parseBasis(v); else if (k === HUB_META_KEY) hub = parseHub(v); }
  return { basis, hub };
}

/** One write that stores both choices. */
export function setBasisBatch(basis: PriceBasis, hub: HubKey): WriteBatch {
  return {
    name: 'basis.set',
    statements: [
      { sql: `INSERT OR REPLACE INTO meta (key, value) VALUES ('${BASIS_KEY}', ?1)`, params: [basis] },
      { sql: `INSERT OR REPLACE INTO meta (key, value) VALUES ('${HUB_META_KEY}', ?1)`, params: [hub] },
    ],
  };
}

/**
 * What the Worker needs of the hub table, for the chosen hub only: `asOf` in ms, the ids and the price of the chosen side (NaN = no price on that side).
 * `table` null = no table held, or the held one has no rows for this hub.
 */
export interface HubFeed {
  basis: Exclude<PriceBasis, 'esi_average'>;
  hub: HubKey;
  table: { asOf: number; typeIds: Int32Array; price: Float64Array } | null;
}

/** Reads the basis and, for a hub basis, the chosen hub's rows. null = the ESI basis (no hub query is made then). */
export async function readHubFeed(store: Pick<Store, 'all'>): Promise<HubFeed | null> {
  const { basis, hub } = basisOf((await store.all(basisQuery)).rows);
  const side = sideOf(basis);
  if (side === null) return null;
  const col = side === 'sell' ? 'sell' : 'buy';
  const r = await store.all({ name: 'basis.hubRows', sql: `SELECT type_id, ${col}, as_of FROM hub_price WHERE hub = ?1`, params: [hub], keyset: ['type_id'] });
  if (r.rows.length === 0) return { basis: basis as HubFeed['basis'], hub, table: null };
  const typeIds = new Int32Array(r.rows.length), price = new Float64Array(r.rows.length);
  let asOf = 0;
  r.rows.forEach((x, i) => { typeIds[i] = Number(x[0]); price[i] = x[1] === null ? Number.NaN : Number(x[1]); asOf = Number(x[2]) * 1000; });
  return { basis: basis as HubFeed['basis'], hub, table: { asOf, typeIds, price } };
}

/** The type index of a feed's table, built once per table object: a feed is read for each page load and the table holds ~12.5k types. */
const indexOf = new WeakMap<object, Map<number, number>>();

/** The price rule's hub context from a feed (null = the ESI basis). */
export function hubCtxOf(feed: HubFeed | null | undefined): HubPriceCtx | null {
  if (!feed) return null;
  const side = sideOf(feed.basis)!;
  if (feed.table === null) return { key: feed.hub, side, table: null };
  let at = indexOf.get(feed.table);
  if (at === undefined) {
    const m = new Map<number, number>();
    feed.table.typeIds.forEach((t, i) => m.set(t, i));
    indexOf.set(feed.table, m);
    at = m;
  }
  const idx = at;
  const { price, asOf } = feed.table;
  return { key: feed.hub, side, table: { asOf, price: (t) => { const i = idx.get(t); return i === undefined || Number.isNaN(price[i]!) ? null : price[i]!; } } };
}
