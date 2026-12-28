// SQL of the `assets.stock` service: its reads and nothing else. Character rows are `holder_kind = 'char'` of the counted
// owners; corporation rows are `holder_kind = 'corp'` of exactly the (corporation, reader) pairs of service/corp-scope.ts, so a former reader's
// leftover rows never count. Fitted modules never count (the GLOBs of queries-stockpile.ts fittedSql). No item id, parent id or name column is selected:
// a row's place is its root, and where it sits in that place is a flag key the service turns into a coarse class (logic/flagclass.ts).
import type { SqlValue } from '../ports.js';
import type { NamedQuery } from './queries.js';
import { fittedSql } from './queries-stockpile.js';

/** The host's largest page (store-core MAX_LIMIT): a grouped read re-runs per page, so fewer pages cost less. */
const PAGE_ROWS = 100_000;

const J = (a: readonly number[]): string => JSON.stringify(a);

/**
 * The root `<id>` of type `<type>` is a real place: a station, a solar system, or a root ESI named an item or 'other' whose
 * structure lookup answered ok. Every other root is left out of every answer: an 'unknown' root is a container or ship the swap could not reach
 * (queries.ts swapStatements), and an 'item' or 'other' root with no ok structure row may be another player's ship (a ship parked in a carrier's ship
 * bay) or an item id that is no structure. A forbidden row is no place either: ESI's 403 cannot be told apart from a lookup of a foreign ship id. A
 * user's own place name never makes a root a place here.
 *
 * Known cost: a 5xx on a structure's re-lookup turns its row from 'ok' into 'error' for the 15-minute retry window, so stock at that structure briefly
 * drops out of stockAt, places and blueprints until the next ok lookup.
 */
export const realPlaceSql = (type: string, id: string): string => `(${type} IN ('station', 'solar_system') OR (${type} IN ('item', 'other')
 AND ${okStructureSql(id)}))`;

/** Some character's structure lookup of `<id>` answered ok. */
export const okStructureSql = (id: string): string => `EXISTS (SELECT 1 FROM structure rp WHERE rp.structure_id = ${id} AND rp.state = 'ok')`;

/** `(a.holder_id, a.owner_char_id)` is one of the `[corp, reader]` pairs of the JSON parameter `p`. */
const inPairs = (a: string, p: string): string => `EXISTS (SELECT 1 FROM json_each(${p}) j WHERE json_extract(j.value, '$[0]') = ${a}.holder_id AND json_extract(j.value, '$[1]') = ${a}.owner_char_id)`;

/**
 * `stock.rows`: `type_id, root_id, owner_char_id, flag_key, quantity` = SUM(quantity) per type, root, owner and flag key over the character-held, non-fitted
 * rows of `owners` and `typeIds`, in `roots` (null: every root), at a real place (realPlaceSql). `flag_key` is `<0|1>:<parent flag>:<own flag>` (1: the row sits in another item; the parent
 * flag is empty when there is none or the parent is not held), one column because the host's keyset takes at most four. `owners` may be empty (no rows).
 */
export function stockRowsQuery(owners: readonly number[], typeIds: readonly number[], roots: readonly number[] | null): NamedQuery {
  const params: SqlValue[] = [J(owners), J(typeIds), J(roots ?? []), roots === null ? 1 : 0];
  return {
    name: 'stock.rows', keyset: ['type_id', 'root_id', 'owner_char_id', 'flag_key'], limit: PAGE_ROWS, params,
    sql: `SELECT a.type_id AS type_id, a.root_id AS root_id, a.owner_char_id AS owner_char_id,
 (CASE WHEN a.parent_item_id IS NULL THEN '0' ELSE '1' END) || ':' || COALESCE(p.location_flag, '') || ':' || a.location_flag AS flag_key, SUM(a.quantity) AS quantity
 FROM asset a LEFT JOIN asset p ON p.owner_char_id = a.owner_char_id AND p.holder_id = a.holder_id AND p.item_id = a.parent_item_id
 WHERE a.holder_kind = 'char' AND a.owner_char_id IN (SELECT value FROM json_each(?1)) AND a.type_id IN (SELECT value FROM json_each(?2))
 AND NOT ${fittedSql('a.location_flag')} AND (?4 = 1 OR a.root_id IN (SELECT value FROM json_each(?3))) AND ${realPlaceSql('a.root_type', 'a.root_id')}
 GROUP BY a.type_id, a.root_id, a.owner_char_id, flag_key`,
  };
}

/** `stock.roots`: `root_id, root_type` of every real place (realPlaceSql) where some character-held, non-fitted row of `owners` sits. `owners` may be empty (no rows). */
export function placeRootsQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'stock.roots', keyset: ['root_id', 'root_type'], limit: PAGE_ROWS, params: [J(owners)],
    sql: `SELECT DISTINCT root_id, root_type FROM asset WHERE holder_kind = 'char' AND owner_char_id IN (SELECT value FROM json_each(?1))
 AND NOT ${fittedSql('location_flag')} AND ${realPlaceSql('root_type', 'root_id')}`,
  };
}

/**
 * `stock.corpRows`: `type_id, root_id, holder_id, flag_key, quantity` as stockRowsQuery, over the corporation-held, non-fitted rows of the `[corp, reader]`
 * pairs `pairsJson` (service/corp-scope.ts pairsJson). The owner column is the corporation (`holder_id`); the reader is never selected.
 */
export function corpStockRowsQuery(pairsJson: string, typeIds: readonly number[], roots: readonly number[] | null): NamedQuery {
  const params: SqlValue[] = [pairsJson, J(typeIds), J(roots ?? []), roots === null ? 1 : 0];
  return {
    name: 'stock.corpRows', keyset: ['type_id', 'root_id', 'holder_id', 'flag_key'], limit: PAGE_ROWS, params,
    sql: `SELECT a.type_id AS type_id, a.root_id AS root_id, a.holder_id AS holder_id,
 (CASE WHEN a.parent_item_id IS NULL THEN '0' ELSE '1' END) || ':' || COALESCE(p.location_flag, '') || ':' || a.location_flag AS flag_key, SUM(a.quantity) AS quantity
 FROM asset a LEFT JOIN asset p ON p.owner_char_id = a.owner_char_id AND p.holder_id = a.holder_id AND p.item_id = a.parent_item_id
 WHERE a.holder_kind = 'corp' AND ${inPairs('a', '?1')} AND a.type_id IN (SELECT value FROM json_each(?2))
 AND NOT ${fittedSql('a.location_flag')} AND (?4 = 1 OR a.root_id IN (SELECT value FROM json_each(?3))) AND ${realPlaceSql('a.root_type', 'a.root_id')}
 GROUP BY a.type_id, a.root_id, a.holder_id, flag_key`,
  };
}

/** `stock.corpRoots`: `root_id, root_type` of every real place (realPlaceSql) where some corporation-held, non-fitted row of the `[corp, reader]` pairs `pairsJson` sits. */
export function corpPlaceRootsQuery(pairsJson: string): NamedQuery {
  return {
    name: 'stock.corpRoots', keyset: ['root_id', 'root_type'], limit: PAGE_ROWS, params: [pairsJson],
    sql: `SELECT DISTINCT a.root_id AS root_id, a.root_type AS root_type FROM asset a WHERE a.holder_kind = 'corp' AND ${inPairs('a', '?1')}
 AND NOT ${fittedSql('a.location_flag')} AND ${realPlaceSql('a.root_type', 'a.root_id')}`,
  };
}
