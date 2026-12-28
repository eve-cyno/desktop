// SQL of the worth area: the reads a value point needs and its one write (`value_point`).
// The queries read rows, they decide nothing: every worth rule (which order or contract counts, which price applies) lives in logic/worth.ts and
// logic/prices.ts, which sync/valuepoint.ts feeds with these rows. Only the grouping of asset rows by (type, copy) happens here, and the
// joins that bring each group's market and custom price along.
import { NULL_LINE_BIT, type LineKey } from '../logic/worth.js';

export { NULL_LINE_BIT };
import type { SqlValue } from '../ports.js';
import { ownerLive, type NamedQuery, type WriteBatch } from './queries.js';

/** `worth.book`: one row, `fetched_at` of the price book (NULL: no book yet). */
export function bookQuery(): NamedQuery {
  return { name: 'worth.book', sql: 'SELECT fetched_at FROM price_book WHERE id = 1', params: [] };
}

/** `worth.snapshot`: the holder's asset snapshot, one row `data_as_of` (D_h) when the holder has one (`last_ok_at` set), else none. */
export function snapshotQuery(owner: number, holder: number, corp = false): NamedQuery {
  return {
    name: corp ? 'worth.snapshotCorp' : 'worth.snapshot',
    sql: `SELECT data_as_of FROM sync_state WHERE owner_char_id = ?1 AND kind = '${corp ? 'corp_assets' : 'assets'}' AND subject_id = ?2 AND last_ok_at IS NOT NULL`,
    params: [owner, holder],
  };
}

/** `worth.holdersCorp`: every (reader, corporation) with a corporation asset snapshot. */
export function corpHoldersQuery(): NamedQuery {
  return {
    name: 'worth.holdersCorp',
    sql: "SELECT owner_char_id, subject_id FROM sync_state s WHERE kind = 'corp_assets' AND last_ok_at IS NOT NULL AND EXISTS (SELECT 1 FROM corp_link l WHERE l.owner_char_id = s.owner_char_id AND l.corporation_id = s.subject_id AND l.is_reader = 1)",
    params: [], keyset: ['owner_char_id', 'subject_id'],
  };
}

/**
 * `worth.syncedCorp`: the business kinds of the corporation that have synced (`corp_wallets` and `corp_orders`; a corporation has no contracts line of its own). The subject
 * is the corporation: the reader's other kinds say nothing about it.
 */
export function syncedCorpKindsQuery(owner: number, corp: number): NamedQuery {
  return {
    name: 'worth.syncedCorp',
    sql: "SELECT DISTINCT kind FROM sync_state WHERE owner_char_id = ?1 AND subject_id = ?2 AND kind IN ('corp_wallets', 'corp_orders') AND last_ok_at IS NOT NULL",
    params: [owner, corp],
  };
}

/** `worth.holders`: every (owner, holder) with an asset snapshot. */
export function holdersQuery(): NamedQuery {
  return {
    name: 'worth.holders',
    sql: "SELECT owner_char_id, subject_id FROM sync_state WHERE kind = 'assets' AND last_ok_at IS NOT NULL",
    params: [], keyset: ['owner_char_id', 'subject_id'],
  };
}

/**
 * `worth.synced`: the business kinds of the owner that have synced at least once (`wallet`, `orders`, `contracts`). A line whose kind is absent
 * has no data (null). One row per kind and character (holder = owner), so the subject is not matched.
 */
export function syncedKindsQuery(owner: number): NamedQuery {
  return {
    name: 'worth.synced',
    sql: "SELECT DISTINCT kind FROM sync_state WHERE owner_char_id = ?1 AND kind IN ('wallet', 'orders', 'contracts') AND last_ok_at IS NOT NULL",
    params: [owner],
  };
}

/**
 * `worth.assets`: the holder's asset rows grouped by (type_id, is_copy): `quantity` = SUM(quantity), `n` = COUNT(*), with the type's
 * `average` and `adjusted` and the custom price of the group's variant (`copy` for copies, else `item`), NULL where there is none.
 */
export function assetGroupsQuery(owner: number, holder: number): NamedQuery {
  return {
    name: 'worth.assets',
    sql: `SELECT g.type_id, g.is_copy, g.quantity, g.n, p.average, p.adjusted, c.isk AS custom
 FROM (SELECT type_id, is_copy, SUM(quantity) AS quantity, COUNT(*) AS n FROM asset WHERE owner_char_id = ?1 AND holder_id = ?2
       GROUP BY type_id, is_copy) g
 LEFT JOIN price p ON p.type_id = g.type_id
 LEFT JOIN custom_price c ON c.type_id = g.type_id AND c.variant = CASE WHEN g.is_copy <> 0 THEN 'copy' ELSE 'item' END`,
    params: [owner, holder], keyset: ['type_id', 'is_copy'],
  };
}

/** `worth.wallet`: one row, `n` wallet rows of the holder and the SUM of their balances. */
export function walletQuery(owner: number, holder: number): NamedQuery {
  return {
    name: 'worth.wallet',
    sql: 'SELECT COUNT(*) AS n, COALESCE(SUM(balance), 0) AS balance FROM wallet WHERE owner_char_id = ?1 AND holder_id = ?2',
    params: [owner, holder],
  };
}

/**
 * `worth.orders`: the OPEN `market_order` rows of the holder (Worth counts nothing else: a `gone` order is closed, and `expired` or `cancelled` ones come from orders_history), with the type's prices and its custom `item` price. Rows map through
 * logic/worth.ts orderRowOf (value point) or worker/worth.ts worthOrderOf (the Worker, which also reads `location_id`).
 */
export function ordersQuery(owner: number, holder: number): NamedQuery {
  return {
    name: 'worth.orders',
    sql: `SELECT o.order_id, o.type_id, o.is_buy, o.volume_remain, o.escrow, o.issued_at, o.state, o.is_corporation, o.location_id, p.average, p.adjusted,
  c.isk AS custom
 FROM market_order o
 LEFT JOIN price p ON p.type_id = o.type_id
 LEFT JOIN custom_price c ON c.type_id = o.type_id AND c.variant = 'item'
 WHERE o.owner_char_id = ?1 AND o.holder_id = ?2 AND o.state = 'open'`,
    params: [owner, holder], keyset: ['order_id'],
  };
}

/**
 * The contracts Worth counts (logic/worth.ts computeWorth, contractpace inWorth): outstanding, issued by the holder, not for a corporation, an item
 * exchange or an auction. Both reads filter in SQL with it, so finished, courier, foreign and corporation rows (and their items) never leave the store.
 * `k` is the alias of the contract table.
 */
const COUNTED = (k: string): string => `${k}.status = 'outstanding' AND ${k}.issuer_id = ${k}.holder_id AND COALESCE(${k}.for_corporation, 0) = 0
 AND ${k}.contract_type IN ('item_exchange', 'auction')`;

/** `worth.contracts`: the `contract` rows of the holder that Worth counts (COUNTED). Rows map through contractRowOf / worthContractOf as orders do. */
export function contractsQuery(owner: number, holder: number): NamedQuery {
  return {
    name: 'worth.contracts',
    sql: `SELECT contract_id, contract_type, status, issuer_id, assignee_id, acceptor_id, for_corporation, price, buyout, issued_at, expires_at, start_location_id, items_state
 FROM contract k WHERE k.owner_char_id = ?1 AND k.holder_id = ?2 AND ${COUNTED('k')}`,
    params: [owner, holder], keyset: ['contract_id'],
  };
}

/**
 * `worth.contract_items`: the included item rows (`is_included = 1`) of the holder's counted contracts (COUNTED) whose items are known (`items_state = 'ok'`), with the type's
 * prices and the custom price of the row's variant (`copy` when `raw_quantity = -2`, else `item`). `is_copy` is that test. Rows map through
 * logic/worth.ts contractItemsOf; contractRowOf pairs them with their contract (a known contract with no included row has an empty list).
 */
export function contractItemsQuery(owner: number, holder: number): NamedQuery {
  return {
    name: 'worth.contract_items',
    sql: `SELECT i.contract_id, i.record_id, i.type_id, i.quantity, i.is_included, CASE WHEN i.raw_quantity = -2 THEN 1 ELSE 0 END AS is_copy, p.average, p.adjusted,
  c.isk AS custom
 FROM contract_item i
 JOIN contract k ON k.owner_char_id = i.owner_char_id AND k.holder_id = i.holder_id AND k.contract_id = i.contract_id AND k.items_state = 'ok' AND ${COUNTED('k')}
 LEFT JOIN price p ON p.type_id = i.type_id
 LEFT JOIN custom_price c ON c.type_id = i.type_id AND c.variant = CASE WHEN i.raw_quantity = -2 THEN 'copy' ELSE 'item' END
 WHERE i.owner_char_id = ?1 AND i.holder_id = ?2 AND i.is_included = 1`,
    params: [owner, holder], keyset: ['contract_id', 'record_id'],
  };
}

/** One value point as stored (schema v3). ISK in REAL, counts in rows, times in epoch ms. */
export interface ValuePointRow {
  ownerCharId: number; holderKind: 'char' | 'corp'; holderId: number; takenAt: number; tier: 'hour' | 'day';
  itemsIsk: number; walletIsk: number; sellOrdersIsk: number; escrowIsk: number; contractsIsk: number;
  /** Items rows of the holder and how many of them are priced. */
  items: number; priced: number;
  /** Counted open personal sell-order rows and how many of them are priced. */
  sellItems: number; sellPriced: number;
  /** Schema v5: included item rows of the contracts the point valued by their items, and how many of them are priced (0 for points of v1-v4). */
  contractItems: number; contractPriced: number;
  /** Bitmask of the lines that were null (never synced) when the point was taken (NULL_LINE_BIT); their ISK columns hold 0. */
  nullLines: number;
  priceAsOf: number | null;
}


/**
 * `value.point`: one statement, one transaction. A second point of the same holder in the same millisecond replaces the first. A point of an owner
 * deleted while it was taken writes nothing (queries.ts ownerLive).
 */
export function valuePointWrite(r: ValuePointRow): WriteBatch {
  const params: SqlValue[] = [r.ownerCharId, r.holderKind, r.holderId, r.takenAt, r.tier, r.itemsIsk, r.walletIsk, r.sellOrdersIsk, r.escrowIsk,
    r.contractsIsk, r.items, r.priced, r.sellItems, r.sellPriced, r.priceAsOf, r.nullLines, r.contractItems, r.contractPriced];
  return {
    name: 'value.point',
    statements: [{
      sql: `INSERT OR REPLACE INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk,
  contracts_isk, items, priced, sell_items, sell_priced, price_as_of, null_lines, contract_items, contract_priced) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
  ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18 WHERE ${ownerLive('?1')}`,
      params,
    }],
  };
}

// ---- custom prices (`custom_price`: a local table, no owner id) -------------------------------------------------
/** `prices.custom.list`: every custom price (the host orders by the keyset). */
export function customPricesQuery(): NamedQuery {
  return { name: 'prices.custom.list', sql: 'SELECT type_id, variant, isk, set_at FROM custom_price', params: [], keyset: ['type_id', 'variant'] };
}

/** `prices.custom.set`: one price per (type, variant); a second save replaces the first. Value points already written are not touched. */
export function customPriceSet(typeId: number, variant: 'item' | 'copy', isk: number, setAt: number): WriteBatch {
  return {
    name: 'prices.custom.set',
    statements: [{ sql: 'INSERT OR REPLACE INTO custom_price (type_id, variant, isk, set_at) VALUES (?1, ?2, ?3, ?4)', params: [typeId, variant, isk, setAt] }],
  };
}

/** `prices.custom.remove` */
export function customPriceRemove(typeId: number, variant: 'item' | 'copy'): WriteBatch {
  return { name: 'prices.custom.remove', statements: [{ sql: 'DELETE FROM custom_price WHERE type_id = ?1 AND variant = ?2', params: [typeId, variant] }] };
}

// ---- the latest value points (pages/surface-feed.ts, the tile) -----------------------------------------------------------------
/** `value.latest`: the newest point of every character holder (the tile's worth: personal; corporation points are for the corporation views). A tie between an hour and a day point of one holder returns both rows; the reader keeps the first. */
export function latestPointsQuery(): NamedQuery {
  return {
    name: 'value.latest',
    sql: `SELECT v.owner_char_id, v.holder_kind, v.holder_id, v.taken_at, v.tier, v.items_isk, v.wallet_isk, v.sell_orders_isk, v.escrow_isk, v.contracts_isk,
  v.items, v.priced, v.sell_items, v.sell_priced, v.price_as_of, v.null_lines, v.contract_items, v.contract_priced
 FROM value_point v
 WHERE v.holder_kind = 'char' AND v.taken_at = (SELECT MAX(w.taken_at) FROM value_point w WHERE w.owner_char_id = v.owner_char_id AND w.holder_kind = v.holder_kind AND w.holder_id = v.holder_id)
 ORDER BY v.owner_char_id, v.holder_kind, v.holder_id, v.tier`,
    params: [], limit: 1000,
  };
}

/** One row of `value.latest` as a ValuePointRow. */
export function pointFromRow(r: readonly SqlValue[]): ValuePointRow {
  const n = (v: SqlValue | undefined): number => Number(v);
  return {
    ownerCharId: n(r[0]), holderKind: r[1] === 'corp' ? 'corp' : 'char', holderId: n(r[2]), takenAt: n(r[3]), tier: r[4] === 'day' ? 'day' : 'hour',
    itemsIsk: n(r[5]), walletIsk: n(r[6]), sellOrdersIsk: n(r[7]), escrowIsk: n(r[8]), contractsIsk: n(r[9]),
    items: n(r[10]), priced: n(r[11]), sellItems: n(r[12]), sellPriced: n(r[13]), priceAsOf: r[14] === null || r[14] === undefined ? null : n(r[14]), nullLines: n(r[15]),
    contractItems: n(r[16]), contractPriced: n(r[17]),
  };
}
