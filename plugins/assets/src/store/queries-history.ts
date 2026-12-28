// SQL of the History tab: the last value point of each holder per bucket, in the window. The bucket rule is the one of logic/history.ts:
// an hourly point at or after the cutoff goes to its UTC hour, every other point to its UTC day. The window function runs inside the store, so the rows that cross
// the store IPC are one per holder and bucket, not every stored point.
import type { SqlValue } from '../ports.js';
import type { HistPoint } from '../logic/history.js';
import type { NamedQuery } from './queries.js';

const HOUR_START = 'taken_at / 3600000 * 3600000';
const DAY_START = 'taken_at / 86400000 * 86400000';
const IS_HOUR = "(tier = 'hour' AND taken_at >= ?3 AND ?4 = 0)";

/**
 * `history.points`: ?1 the listed owners (JSON array), ?2 `from` (already minus the 3 h carry), ?3 the cutoff of the applied window (`cutoffOf`), ?4 `daily`.
 * One resolution per range (logic/history.ts): `daily` (ranges `1y` and `all`) returns the last point of each holder per UTC day and nothing hourly, so a year
 * of hourly points never crosses the store; the other ranges return hour buckets where hourly points are kept. `hr` (1 hour bucket, 0 day bucket) is part of the keyset: an hour bucket and a day bucket can start at the same instant when the cutoff falls in the
 * first hour of a UTC day.
 */
export function historyQuery(owners: readonly number[], from: number, cutoff: number, daily = false): NamedQuery {
  return {
    name: 'history.points',
    sql: `SELECT bucket, hr, owner_char_id, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk, contracts_isk, null_lines,
  items, priced, sell_items, sell_priced, contract_items, contract_priced
 FROM (SELECT v.*, CASE WHEN ${IS_HOUR} THEN ${HOUR_START} ELSE ${DAY_START} END AS bucket, CASE WHEN ${IS_HOUR} THEN 1 ELSE 0 END AS hr,
  ROW_NUMBER() OVER (PARTITION BY owner_char_id, holder_id, ${IS_HOUR}, CASE WHEN ${IS_HOUR} THEN ${HOUR_START} ELSE ${DAY_START} END ORDER BY taken_at DESC) AS rn
  FROM value_point v WHERE holder_kind = 'char' AND owner_char_id IN (SELECT value FROM json_each(?1)) AND taken_at >= ?2) WHERE rn = 1`,
    params: [JSON.stringify(owners), from, cutoff, daily ? 1 : 0],
    keyset: ['bucket', 'owner_char_id', 'holder_id', 'hr'],
  };
}

/** One row of `history.points` as a HistPoint. */
export function pointFromHistoryRow(r: readonly SqlValue[]): HistPoint {
  const n = (v: SqlValue | undefined): number => Number(v);
  return {
    holder: n(r[3]), takenAt: n(r[4]), tier: r[5] === 'day' ? 'day' : 'hour',
    lines: { items: n(r[6]), wallet: n(r[7]), sellOrders: n(r[8]), escrow: n(r[9]), contracts: n(r[10]) },
    nullLines: n(r[11]), items: n(r[12]), priced: n(r[13]), sellItems: n(r[14]), sellPriced: n(r[15]), contractItems: n(r[16]), contractPriced: n(r[17]),
  };
}

/**
 * `history.span`: how many distinct hours of value points the owners have in all, and the earliest point. The too-short check is about the history, not the chosen range, so
 * a range that holds fewer than two points keeps its Range control while older points exist.
 */
export function historySpanQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'history.span',
    sql: "SELECT COUNT(DISTINCT taken_at / 3600000) AS hours, MIN(taken_at) AS first FROM value_point WHERE holder_kind = 'char' AND owner_char_id IN (SELECT value FROM json_each(?1))",
    params: [JSON.stringify(owners)], keyset: ['hours'],
  };
}
