// Stockpile store and Have queries. A stockpile and its items are LOCAL rows: a name, the settings, a place list and the type
// ids and targets the user typed. They never hold a character id or name, an item id, or a quantity taken from holdings. The stockpile's characters are
// `owner_ref` rows `stockpile:<id>` (so the host's owner delete takes them); how many there were when saved is `ui_state` `stockpile-n:<id>`.
// Have, Missing and the other quantities below are computed at read time and never stored.
import type { SqlValue } from '../ports.js';
import type { StockpileDef, PlaceRef } from '../logic/stockpile.js';
import type { NamedQuery, Statement, WriteBatch } from './queries.js';

export const stockpileRef = (id: number): string => `stockpile:${id}`;
export const stockpileCountKey = (id: number): string => `stockpile-n:${id}`;

const UPSERT_UI = 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value';

// ---- reads ----------------------------------------------------------------------------------------------------------------------

/** `stockpile.list`: every stockpile, by name (the host orders by the keyset, and `name` is unique and not null). */
export function stockpilesQuery(): NamedQuery {
  return {
    name: 'stockpile.list', keyset: ['name'], params: [],
    sql: 'SELECT id, name, multiplier, near_pct, places, count_jobs, count_sell_orders, count_buy_orders, updated_at FROM stockpile',
  };
}

/** A row of `stockpile.list` as a StockpileDef (a damaged place list reads as every place). */
export function defOfRow(r: readonly SqlValue[]): StockpileDef {
  return {
    id: Number(r[0]), name: String(r[1]), multiplier: Number(r[2]), nearPct: Number(r[3]), places: parsePlaces(r[4]),
    countJobs: Number(r[5]) !== 0, countSell: Number(r[6]) !== 0, countBuy: Number(r[7]) !== 0,
  };
}

function parsePlaces(v: SqlValue | undefined): PlaceRef[] {
  try {
    const a: unknown = JSON.parse(String(v ?? '[]'));
    if (!Array.isArray(a)) return [];
    return a.filter((p): p is PlaceRef => typeof p === 'object' && p !== null && ['place', 'system', 'region'].includes((p as PlaceRef).kind)
      && Number.isInteger((p as PlaceRef).id) && (p as PlaceRef).id >= 1).map((p) => ({ kind: p.kind, id: p.id }));
  } catch { return []; }
}

/** `stockpile.items`: the items (type id, target) of one stockpile. */
export function stockpileItemsQuery(id: number): NamedQuery {
  return { name: 'stockpile.items', keyset: ['type_id'], params: [id], sql: 'SELECT type_id, target FROM stockpile_item WHERE stockpile_id = ?1' };
}

/** `stockpile.members`: the characters of one stockpile (its `owner_ref` rows). */
export function stockpileMembersQuery(id: number): NamedQuery {
  return { name: 'stockpile.members', keyset: ['owner_char_id'], params: [stockpileRef(id)], sql: "SELECT owner_char_id FROM owner_ref WHERE ref = ?1 AND holder_kind = 'char'" };
}

/** `stockpile.counts`: the member counts written at save time (`stockpile-n:<id>` -> n). */
export function stockpileCountsQuery(): NamedQuery {
  return { name: 'stockpile.counts', keyset: ['key'], params: [], sql: "SELECT key, value FROM ui_state WHERE key LIKE 'stockpile-n:%'" };
}

// ---- writes ---------------------------------------------------------------------------------------------------------------------

const delRefs = (id: number): Statement => ({ sql: 'DELETE FROM owner_ref WHERE ref = ?1', params: [stockpileRef(id)] });

/**
 * `stockpile.save`: upsert of the stockpile; its `owner_ref` rows replaced by `members` (none when `members` is null: every character); `stockpile-n:<id>` =
 * the member count (removed when `members` is null). An empty list is not allowed: it would read as "no characters" and the editor must refuse it (null is
 * "every character"), so this function throws on `[]` instead of writing a stockpile with zero members.
 * `create`: a plain INSERT, so an id that is taken fails the write (and writes nothing) instead of overwriting the other stockpile.
 */
export function stockpileSave(d: StockpileDef, members: readonly number[] | null, now: number, create = false): WriteBatch {
  if (members !== null && members.length === 0) throw new RangeError('stockpile.save: an empty member list is not allowed (use null for every character)');
  const ids = members === null ? [] : [...new Set(members)];
  return {
    name: 'stockpile.save',
    statements: [
      {
        sql: `INSERT INTO stockpile (id, name, multiplier, near_pct, places, count_jobs, count_sell_orders, count_buy_orders, updated_at)
 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)${create ? '' : `
 ON CONFLICT (id) DO UPDATE SET name = excluded.name, multiplier = excluded.multiplier, near_pct = excluded.near_pct, places = excluded.places,
  count_jobs = excluded.count_jobs, count_sell_orders = excluded.count_sell_orders, count_buy_orders = excluded.count_buy_orders, updated_at = excluded.updated_at`}`,
        params: [d.id, d.name, d.multiplier, d.nearPct, JSON.stringify(d.places.map((p) => ({ kind: p.kind, id: p.id }))), d.countJobs ? 1 : 0,
          d.countSell ? 1 : 0, d.countBuy ? 1 : 0, now],
      },
      delRefs(d.id),
      ...ids.map((c): Statement => ({
        sql: "INSERT OR IGNORE INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?1, ?2, 'char', ?1)", params: [c, stockpileRef(d.id)],
      })),
      members === null
        ? { sql: 'DELETE FROM ui_state WHERE key = ?1', params: [stockpileCountKey(d.id)] }
        : { sql: UPSERT_UI, params: [stockpileCountKey(d.id), String(ids.length)] },
    ],
  };
}

/** `stockpile.target`: sets (or adds) the target of one item. */
export function stockpileTargetSet(id: number, typeId: number, target: number): WriteBatch {
  return {
    name: 'stockpile.target',
    statements: [{
      sql: `INSERT INTO stockpile_item (stockpile_id, type_id, target) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM stockpile WHERE id = ?1)
 ON CONFLICT (stockpile_id, type_id) DO UPDATE SET target = excluded.target`,
      params: [id, typeId, target],
    }],
  };
}

/** `stockpile.item.remove`. */
export function stockpileItemRemove(id: number, typeId: number): WriteBatch {
  return { name: 'stockpile.item.remove', statements: [{ sql: 'DELETE FROM stockpile_item WHERE stockpile_id = ?1 AND type_id = ?2', params: [id, typeId] }] };
}

/** `stockpile.delete`: the stockpile, its items, its refs and its count, in one write. */
export function stockpileDelete(id: number): WriteBatch {
  return {
    name: 'stockpile.delete',
    statements: [
      { sql: 'DELETE FROM stockpile_item WHERE stockpile_id = ?1', params: [id] },
      { sql: 'DELETE FROM stockpile WHERE id = ?1', params: [id] },
      delRefs(id),
      { sql: 'DELETE FROM ui_state WHERE key = ?1', params: [stockpileCountKey(id)] },
    ],
  };
}

// ---- quantities (read time, per type) -------------------------------------------------------------------------------------------

const J = (a: readonly number[]): string => JSON.stringify(a);
/** Fitted-module flags of the column `col` in SQL: FITTED_FLAG of logic/stockpile.ts written as GLOBs (test/stockpile-store.test.ts keeps the two in step). */
export const fittedSql = (col: string): string =>
  `(${['HiSlot', 'MedSlot', 'LoSlot', 'RigSlot', 'SubSystemSlot'].map((s) => `${col} GLOB '${s}[0-9]*'`).join(' OR ')})`;
const FITTED_SQL = fittedSql('location_flag');

/** `?3` is the roots as JSON, `?4` is 1 when every place counts. */
const rootsClause = (col: string): string => `(?4 = 1 OR ${col} IN (SELECT value FROM json_each(?3)))`;
const args = (owners: readonly number[], typeIds: readonly number[], roots: readonly number[] | null): SqlValue[] => [J(owners), J(typeIds), J(roots ?? []), roots === null ? 1 : 0];

/** `stockpile.have`: SUM(quantity) per type of the listed characters' own holdings (`holder_kind = 'char'`), fitted modules left out, in the roots (the item's root place). */
export function haveQuery(owners: readonly number[], typeIds: readonly number[], roots: readonly number[] | null): NamedQuery {
  return {
    name: 'stockpile.have', keyset: ['type_id'], params: args(owners, typeIds, roots),
    sql: `SELECT type_id, SUM(quantity) FROM asset WHERE holder_kind = 'char' AND owner_char_id IN (SELECT value FROM json_each(?1))
 AND type_id IN (SELECT value FROM json_each(?2)) AND NOT ${FITTED_SQL} AND ${rootsClause('root_id')} GROUP BY type_id`,
  };
}

const orderQty = (name: string, buy: 0 | 1) => (owners: readonly number[], typeIds: readonly number[], roots: readonly number[] | null): NamedQuery => ({
  name, keyset: ['type_id'], params: args(owners, typeIds, roots),
  sql: `SELECT type_id, SUM(volume_remain) FROM market_order WHERE state = 'open' AND is_corporation = 0 AND holder_id = owner_char_id AND is_buy = ${buy}
 AND owner_char_id IN (SELECT value FROM json_each(?1)) AND type_id IN (SELECT value FROM json_each(?2)) AND ${rootsClause('location_id')} GROUP BY type_id`,
});
/** `stockpile.sell`: units on the listed characters' open sell orders, per type, at the roots. */
export const sellQtyQuery = orderQty('stockpile.sell', 0);
/** `stockpile.buy`: units wanted on their open buy orders, per type, at the roots. */
export const buyQtyQuery = orderQty('stockpile.buy', 1);

/**
 * `stockpile.jobs`: units in the listed characters' running manufacturing jobs (`activity_id = 1`, status active, paused or ready), per product type.
 * Units = runs times the units one run of the job's blueprint makes. `perRun` maps blueprint type id to `[product type id, quantity]` (`TypesPack.manufacturingFor`,
 * the pack key `manufacturing`). The quantity applies only to a job whose product is the pack product of its blueprint. A job whose blueprint is not in the map
 * (no blueprint type from ESI, no pack) or whose product differs from the pack product (a blueprint with several products) keeps runs times 1:
 * it can be under-counted, never over-counted.
 * `industry_job` has `holder_id` beside `owner_char_id` (equal for personal jobs); the corporation's jobs (`holder_id` = the corporation) do not count as a character's own.
 */
export function jobQtyQuery(owners: readonly number[], typeIds: readonly number[], roots: readonly number[] | null, perRun: Readonly<Record<number, readonly [number, number]>> = {}): NamedQuery {
  return {
    name: 'stockpile.jobs', keyset: ['product_type_id'], params: [...args(owners, typeIds, roots), JSON.stringify(perRun)],
    sql: `SELECT product_type_id, SUM(COALESCE(runs, 0) * COALESCE((SELECT CAST(json_extract(value, '$[1]') AS INTEGER) FROM json_each(?5) WHERE key = CAST(blueprint_type_id AS TEXT) AND json_extract(value, '$[0]') = product_type_id), 1)) FROM industry_job WHERE activity_id = 1 AND status IN ('active','paused','ready') AND holder_id = owner_char_id
 AND owner_char_id IN (SELECT value FROM json_each(?1)) AND product_type_id IN (SELECT value FROM json_each(?2))
 AND ${rootsClause('COALESCE(output_location_id, station_id)')} GROUP BY product_type_id`,
  };
}
