// SQL of the `assets.owned` service: its three reads and nothing else. Every read selects named columns only: no item id,
// location, parent, root, flag or name column is ever read here, so none can reach an answer. Only character holders count (`holder_kind = 'char'`);
// corporation holdings are in no answer. The queries read rows; which characters count is src/service/common.ts, how the rows add up src/service/owned.ts.
import type { NamedQuery } from './queries.js';

/** The host's largest page (store-core MAX_LIMIT): a grouped read re-runs per page, so fewer pages cost less. */
const PAGE_ROWS = 100_000;

const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/**
 * `service.synced`: every sync_state row of `kind` (default `assets`), `owner_char_id, subject_id, last_ok_at, data_as_of`. An owner with such a row is
 * one Assets reads; `last_ok_at` set means it has a complete snapshot, `data_as_of` is that snapshot's time. Every Assets service counts its
 * characters from this read (service/common.ts).
 */
export function syncedOwnersQuery(kind = 'assets'): NamedQuery {
  return {
    name: 'service.synced',
    sql: 'SELECT owner_char_id, subject_id, last_ok_at, data_as_of FROM sync_state WHERE kind = ?',
    params: [kind], keyset: ['owner_char_id', 'subject_id'],
  };
}

/**
 * `owned.sums`: `owner_char_id, type_id, quantity` = SUM(quantity) over every character-held row of each asked type, wherever it is (hangar, ship,
 * container, fitted, Asset Safety, deliveries; originals and copies alike), only where the sum is above 0. `owners` and `typeIds` are not empty.
 */
export function ownedSumsQuery(owners: readonly number[], typeIds: readonly number[]): NamedQuery {
  return {
    name: 'owned.sums',
    sql: `SELECT owner_char_id, type_id, SUM(quantity) AS quantity FROM asset
 WHERE holder_kind = 'char' AND owner_char_id IN (${marks(owners.length)}) AND type_id IN (${marks(typeIds.length)})
 GROUP BY owner_char_id, type_id HAVING SUM(quantity) > 0`,
    params: [...owners, ...typeIds], keyset: ['owner_char_id', 'type_id'], limit: PAGE_ROWS,
  };
}

/**
 * `owned.points`: the latest character-holder `value_point` of each (owner, holder) of `owners` (whichever tier is latest): the five ISK lines, the
 * Items and sell-order row counts, the price book time, `null_lines` and the contract item row counts (v5) (NULL_LINE_BIT: the lines stored as 0 that had no data). `owners` is not empty.
 */
export function latestPointsQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'owned.points',
    sql: `SELECT v.owner_char_id, v.holder_id, v.taken_at, v.items_isk, v.wallet_isk, v.sell_orders_isk, v.escrow_isk, v.contracts_isk,
 v.items, v.priced, v.sell_items, v.sell_priced, v.price_as_of, v.null_lines, v.contract_items, v.contract_priced
 FROM value_point v
 JOIN (SELECT owner_char_id, holder_id, MAX(taken_at) AS latest FROM value_point
       WHERE holder_kind = 'char' AND owner_char_id IN (${marks(owners.length)}) GROUP BY owner_char_id, holder_id) m
   ON v.owner_char_id = m.owner_char_id AND v.holder_id = m.holder_id AND v.taken_at = m.latest
 WHERE v.holder_kind = 'char'`,
    params: [...owners], keyset: ['owner_char_id', 'holder_id'],
  };
}
