// SQL of the `assets.industry` service: its reads and nothing else. Character rows are the counted owners' own;
// corporation rows are exactly those of the (corporation, reader) pairs of service/corp-scope.ts, so a former reader's leftover rows never count,
// and the reader is never selected. The item ids these reads select are the service's sort key and never leave it: an answer row carries an ordinal itemKey instead.
// queries-blueprints.ts is not reused: its reads join the price tables for the Blueprints page and keep the raw location, where this service needs the
// root place of each blueprint.
import type { SqlValue } from '../ports.js';
import type { NamedQuery } from './queries.js';
import { okStructureSql, realPlaceSql } from './queries-stock.js';

/** The host's largest page (store-core MAX_LIMIT). */
const PAGE_ROWS = 100_000;

const J = (a: readonly (number | string)[]): string => JSON.stringify(a);

/** The root of asset row `a` when it is a real place (queries-stock.ts realPlaceSql), else NULL. */
const placeOf = (a: string): string => `CASE WHEN ${realPlaceSql(`${a}.root_type`, `${a}.root_id`)} THEN ${a}.root_id END`;

/** `(<holder>, <owner>)` is one of the `[corp, reader]` pairs of the JSON parameter `p`. */
const inPairs = (holder: string, owner: string, p: string): string =>
  `EXISTS (SELECT 1 FROM json_each(${p}) j WHERE json_extract(j.value, '$[0]') = ${holder} AND json_extract(j.value, '$[1]') = ${owner})`;

/**
 * `industry.blueprints`: `owner_char_id, item_id, type_id, quantity, me, te, runs, place_id` of the personal blueprints of `owners` (holder_kind
 * 'char'), of `typeIds` (null: every type). ESI's location_id is a station or structure, or the container or ship the blueprint sits in, so the place
 * is the root of the blueprint's own asset row, else the root of the asset row it sits in, else location_id itself only when location_flag is 'Hangar'
 * (straight in a station or structure hangar). A blueprint in a container or ship neither of whose rows is stored (assets never synced, or bought after
 * the last snapshot) is dropped: its location_id is an item id, which never leaves Assets. `owners` may be empty (no rows).
 * Only 'Hangar' falls back to location_id: by its flag it sits straight in a station or structure hangar. Every other flag drops without an asset row,
 * 'Deliveries' and 'AssetSafety' included: the blueprints route carries no location_type, a structure id and an item id share
 * one number range, and an AssetSafety location is the wrap item, so nothing proves such a location_id is no item id. The asset read stores those
 * blueprints too, so with a current asset snapshot their own row places them.
 */
export function industryBlueprintsQuery(owners: readonly number[], typeIds: readonly number[] | null): NamedQuery {
  const params: SqlValue[] = [J(owners), J(typeIds ?? []), typeIds === null ? 1 : 0];
  return {
    name: 'industry.blueprints', keyset: ['owner_char_id', 'item_id'], limit: PAGE_ROWS, params,
    sql: `SELECT owner_char_id, item_id, type_id, quantity, me, te, runs, place_id FROM (
 SELECT b.owner_char_id AS owner_char_id, b.item_id AS item_id, b.type_id AS type_id, b.quantity AS quantity, b.me AS me, b.te AS te,
 b.runs AS runs, COALESCE(${placeOf('s')}, ${placeOf('l')}, CASE WHEN s.item_id IS NULL AND l.item_id IS NULL AND b.location_flag = 'Hangar'
 AND (b.location_id BETWEEN 60000000 AND 63999999 OR ${okStructureSql('b.location_id')}) THEN b.location_id END) AS place_id
 FROM blueprint b
 LEFT JOIN asset s ON s.owner_char_id = b.owner_char_id AND s.holder_id = b.holder_id AND s.item_id = b.item_id
 LEFT JOIN asset l ON l.owner_char_id = b.owner_char_id AND l.holder_id = b.holder_id AND l.item_id = b.location_id
 WHERE b.holder_kind = 'char' AND b.holder_id = b.owner_char_id AND b.owner_char_id IN (SELECT value FROM json_each(?1))
 AND (?3 = 1 OR b.type_id IN (SELECT value FROM json_each(?2)))
 ) WHERE place_id IS NOT NULL`,
  };
}

/**
 * `industry.blueprintFallback`: `owner_char_id, item_id, type_id, quantity, root_id` of the character-held asset rows of `types` (the blueprint
 * types), for the owners of `owners` whose `blueprints` sync_state is scope_missing and who have no personal blueprint row. `quantity` is in ESI's
 * blueprint terms: -2 a copy, -1 an assembled original, else the stack size. ME, TE and runs are unknown there. `owners` and `types` may be empty.
 */
export function industryBlueprintFallbackQuery(owners: readonly number[], types: readonly number[]): NamedQuery {
  return {
    name: 'industry.blueprintFallback', keyset: ['owner_char_id', 'item_id'], limit: PAGE_ROWS, params: [J(owners), J(types)],
    sql: `SELECT a.owner_char_id AS owner_char_id, a.item_id AS item_id, a.type_id AS type_id,
 (CASE WHEN a.is_copy = 1 THEN -2 WHEN a.is_singleton = 1 THEN -1 ELSE a.quantity END) AS quantity, a.root_id AS root_id
 FROM asset a
 WHERE a.holder_kind = 'char' AND a.holder_id = a.owner_char_id AND a.owner_char_id IN (SELECT value FROM json_each(?1))
 AND a.type_id IN (SELECT value FROM json_each(?2))
 AND EXISTS (SELECT 1 FROM sync_state z WHERE z.owner_char_id = a.owner_char_id AND z.kind = 'blueprints' AND z.state = 'scope_missing')
 AND NOT EXISTS (SELECT 1 FROM blueprint b WHERE b.owner_char_id = a.owner_char_id AND b.holder_kind = 'char' AND b.holder_id = b.owner_char_id)
 AND ${realPlaceSql('a.root_type', 'a.root_id')}`,
  };
}

/**
 * `industry.corpBlueprints`: `holder_id, item_id, type_id, quantity, me, te, runs, place_id` of the corporation blueprints of the `[corp, reader]` pairs
 * `pairsJson`, of `typeIds` (null: every type). ESI's location_id of a corporation blueprint is an office, container or ship (an item id), so the place is
 * only ever the root of an asset row of that corporation in the `corp_assets` snapshot of `assetPairsJson` (`[corp, reader]` of that kind): the
 * blueprint's own row, else the row it sits in. A blueprint neither of whose rows is there is dropped; location_id itself is never the place,
 * whatever the flag ('CorpDeliveries', 'AssetSafety' and 'Hangar' included: nothing proves such a location_id is no item id; see industryBlueprintsQuery).
 */
export function industryCorpBlueprintsQuery(pairsJson: string, assetPairsJson: string, typeIds: readonly number[] | null): NamedQuery {
  const params: SqlValue[] = [pairsJson, assetPairsJson, J(typeIds ?? []), typeIds === null ? 1 : 0];
  return {
    name: 'industry.corpBlueprints', keyset: ['holder_id', 'item_id'], limit: PAGE_ROWS, params,
    sql: `SELECT holder_id, item_id, type_id, quantity, me, te, runs, place_id FROM (
 SELECT b.holder_id AS holder_id, b.item_id AS item_id, b.type_id AS type_id, b.quantity AS quantity, b.me AS me, b.te AS te, b.runs AS runs,
 COALESCE(${placeOf('s')}, ${placeOf('l')}) AS place_id
 FROM blueprint b
 LEFT JOIN (SELECT json_extract(value, '$[0]') AS corp, json_extract(value, '$[1]') AS reader FROM json_each(?2)) ar ON ar.corp = b.holder_id
 LEFT JOIN asset s ON s.owner_char_id = ar.reader AND s.holder_kind = 'corp' AND s.holder_id = b.holder_id AND s.item_id = b.item_id
 LEFT JOIN asset l ON l.owner_char_id = ar.reader AND l.holder_kind = 'corp' AND l.holder_id = b.holder_id AND l.item_id = b.location_id
 WHERE b.holder_kind = 'corp' AND ${inPairs('b.holder_id', 'b.owner_char_id', '?1')}
 AND (?4 = 1 OR b.type_id IN (SELECT value FROM json_each(?3)))
 ) WHERE place_id IS NOT NULL`,
  };
}

/** The statuses of a job that is not over. */
export const ACTIVE_JOB_STATUSES: readonly string[] = ['active', 'paused', 'ready'];

/**
 * `industry.jobs`: the personal jobs (holder = owner) of `owners`: `owner_char_id, job_id, activity_id, status, blueprint_type_id, product_type_id, runs,
 * licensed_runs, start_at, end_at, completed_at, successful_runs, facility_id, station_id, installer_id`. Never cost or probability. `activeOnly`: only
 * ACTIVE_JOB_STATUSES. `sinceMs` (null: every stored job): the active ones, and the others whose COALESCE(completed_at, end_at, start_at) >= sinceMs.
 */
export function industryJobsQuery(owners: readonly number[], o: { activeOnly: boolean; sinceMs: number | null }): NamedQuery {
  const params: SqlValue[] = [J(owners), J(ACTIVE_JOB_STATUSES), o.activeOnly ? 1 : 0, o.sinceMs ?? 0, o.sinceMs === null ? 1 : 0];
  return {
    name: 'industry.jobs', keyset: ['owner_char_id', 'job_id'], limit: PAGE_ROWS, params,
    sql: `SELECT owner_char_id, job_id, activity_id, status, blueprint_type_id, product_type_id, runs, licensed_runs, start_at, end_at, completed_at,
 successful_runs, facility_id, station_id, installer_id
 FROM industry_job
 WHERE holder_id = owner_char_id AND owner_char_id IN (SELECT value FROM json_each(?1))
 AND (status IN (SELECT value FROM json_each(?2))
   OR (?3 = 0 AND (?5 = 1 OR COALESCE(completed_at, end_at, start_at) >= ?4)))`,
  };
}

/**
 * `industry.corpJobs`: the corporation jobs (holder = the corporation, not the owner) of the `[corp, reader]` pairs `pairsJson`, with the columns of
 * industryJobsQuery but `holder_id` first in place of the owner (the reader is never selected), under the same `activeOnly` and `sinceMs` rules.
 */
export function industryCorpJobsQuery(pairsJson: string, o: { activeOnly: boolean; sinceMs: number | null }): NamedQuery {
  const params: SqlValue[] = [pairsJson, J(ACTIVE_JOB_STATUSES), o.activeOnly ? 1 : 0, o.sinceMs ?? 0, o.sinceMs === null ? 1 : 0];
  return {
    name: 'industry.corpJobs', keyset: ['holder_id', 'job_id'], limit: PAGE_ROWS, params,
    sql: `SELECT holder_id, job_id, activity_id, status, blueprint_type_id, product_type_id, runs, licensed_runs, start_at, end_at, completed_at,
 successful_runs, facility_id, station_id, installer_id
 FROM industry_job
 WHERE holder_id <> owner_char_id AND ${inPairs('holder_id', 'owner_char_id', '?1')}
 AND (status IN (SELECT value FROM json_each(?2))
   OR (?3 = 0 AND (?5 = 1 OR COALESCE(completed_at, end_at, start_at) >= ?4)))`,
  };
}
