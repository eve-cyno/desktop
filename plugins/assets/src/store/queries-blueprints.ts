// Every SQL text of the blueprint area: the `blueprint` table (owned by the reading character, holder_kind 'char' or 'corp'),
// the page reads of the Blueprints tab, the asset-row fallback of a character without `blueprint details` and the sync state of both kinds.
// Every INSERT carries the owner-exists guard (queries.ts ownerLive). A page of ESI is upserted as it arrives; the rows the whole read did not list go in a
// separate delete at the end (blueprintStaleDeletes), so a failed or partial read never removes a blueprint.
import type { SqlValue } from '../ports.js';
import { ownerLive, type NamedQuery, type Statement, type WriteBatch } from './queries.js';

/** One blueprint as ESI sends it. `quantity`: -1 original, -2 copy, n > 0 a stack of n originals. */
export interface BlueprintRec { itemId: number; typeId: number; locationId: number; locationFlag: string; quantity: number; me: number; te: number; runs: number }
export type BlueprintHolder = 'char' | 'corp';

/** Rows per statement (11 values each): a page of ESI's 1000 rows is two statements. */
const CHUNK = 500;
/** Item ids per delete statement: about 11 bytes each in the JSON parameter, far under the store's 1.5 MB write cap. */
const DELETE_CHUNK = 20_000;

/** `blueprint.page`: the rows of one page (or the whole read) of a holder, upserted. */
export function blueprintUpserts(owner: number, kind: BlueprintHolder, holder: number, rows: readonly BlueprintRec[]): WriteBatch {
  const statements: Statement[] = [];
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const params: SqlValue[] = [];
    for (const r of chunk) params.push(owner, kind, holder, r.itemId, r.typeId, r.locationId, r.locationFlag, r.quantity, r.me, r.te, r.runs);
    statements.push({
      sql: `INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs)
 SELECT * FROM (VALUES ${Array(chunk.length).fill('(?,?,?,?,?,?,?,?,?,?,?)').join(',')}) WHERE ${ownerLive('?')}
 ON CONFLICT (owner_char_id, holder_kind, holder_id, item_id) DO UPDATE SET type_id = excluded.type_id, location_id = excluded.location_id,
  location_flag = excluded.location_flag, quantity = excluded.quantity, me = excluded.me, te = excluded.te, runs = excluded.runs`,
      params: [...params, owner],
    });
  }
  return { name: 'blueprint.page', statements };
}

/** `blueprint.ids`: the item ids stored for one holder of one owner (the run compares them with what the read listed). */
export function blueprintIdsQuery(owner: number, kind: BlueprintHolder, holder: number): NamedQuery {
  return { name: 'blueprint.ids', sql: 'SELECT item_id FROM blueprint WHERE owner_char_id = ?1 AND holder_kind = ?2 AND holder_id = ?3', params: [owner, kind, holder], keyset: ['item_id'] };
}

/** `blueprint.stale`: deletes the given item ids of one holder of one owner, in statements of at most DELETE_CHUNK ids. */
export function blueprintStaleDeletes(owner: number, kind: BlueprintHolder, holder: number, ids: readonly number[]): WriteBatch {
  const statements: Statement[] = [];
  for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
    statements.push({
      sql: 'DELETE FROM blueprint WHERE owner_char_id = ?1 AND holder_kind = ?2 AND holder_id = ?3 AND item_id IN (SELECT value FROM json_each(?4))',
      params: [owner, kind, holder, JSON.stringify(ids.slice(i, i + DELETE_CHUNK))],
    });
  }
  return { name: 'blueprint.stale', statements };
}

const listed = (param: number, col: string): string => `${col} IN (SELECT value FROM json_each(?${param}))`;
const arr = (a: readonly number[]): string => JSON.stringify([...a]);
const COLS = `b.owner_char_id, b.holder_id, b.item_id, b.type_id, b.location_id, b.location_flag, b.quantity, b.me, b.te, b.runs, p.average, p.adjusted, c.isk AS custom`;
/** A copy has its own custom price (variant 'copy', as the Worth reads); `copy` is the SQL condition that says a row is a copy. */
const joins = (copy: string): string => `LEFT JOIN price p ON p.type_id = b.type_id LEFT JOIN custom_price c ON c.type_id = b.type_id AND c.variant = CASE WHEN ${copy} THEN 'copy' ELSE 'item' END`;
const JOINS = joins('b.quantity = -2');

/** `blueprints.personal`: the stored blueprints of the listed characters (their own: holder = owner). */
export function blueprintsPersonalQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'blueprints.personal',
    sql: `SELECT ${COLS} FROM blueprint b ${JOINS} WHERE b.holder_kind = 'char' AND ${listed(1, 'b.owner_char_id')}`,
    params: [arr(owners)], keyset: ['owner_char_id', 'holder_id', 'item_id'],
  };
}

/** `blueprints.corp`: the stored blueprints of the corporations `corps`, read by listed characters (`readers`). */
export function blueprintsCorpQuery(readers: readonly number[], corps: readonly number[]): NamedQuery {
  return {
    name: 'blueprints.corp',
    sql: `SELECT ${COLS} FROM blueprint b ${JOINS} WHERE b.holder_kind = 'corp' AND ${listed(1, 'b.owner_char_id')} AND ${listed(2, 'b.holder_id')}`,
    params: [arr(readers), arr(corps)], keyset: ['owner_char_id', 'holder_id', 'item_id'],
  };
}

/**
 * `blueprints.fallback`: the asset rows of the blueprint types (`types`: the pack's category 9) of characters that hold no blueprint detail.
 * The columns of `blueprints.personal`, with `quantity` -2 for a copy and -1 otherwise, and `me`, `te`, `runs` null (not known).
 */
export function blueprintsFallbackQuery(owners: readonly number[], types: readonly number[]): NamedQuery {
  return {
    name: 'blueprints.fallback',
    sql: `SELECT b.owner_char_id, b.holder_id, b.item_id, b.type_id, b.location_id, b.location_flag,
  CASE WHEN b.is_copy = 1 THEN -2 WHEN b.is_singleton = 1 THEN -1 ELSE b.quantity END AS quantity, NULL AS me, NULL AS te, NULL AS runs, p.average, p.adjusted, c.isk AS custom
 FROM asset b ${joins('b.is_copy = 1')} WHERE b.holder_kind = 'char' AND ${listed(1, 'b.owner_char_id')} AND ${listed(2, 'b.type_id')}`,
    params: [arr(owners), arr(types)], keyset: ['owner_char_id', 'holder_id', 'item_id'],
  };
}

/**
 * `blueprints.chain`: the asset rows a blueprint's `location_id` leads through (a container, an office, a ship), up to the row that sits at a station:
 * (owner, holder, item, parent location, flag, type, name). Container places resolve through this tree. Only the blueprints of `owners` (the listed
 * characters and, for a corporation scope, its readers) start a walk: the tree of an unlisted character is never read.
 */
export function blueprintChainQuery(owners: readonly number[]): NamedQuery {
  const pick = 'a.owner_char_id, a.holder_id, a.item_id, a.location_id, a.location_flag, a.type_id';
  return {
    name: 'blueprints.chain',
    sql: `WITH RECURSIVE ch(owner_char_id, holder_id, item_id, location_id, location_flag, type_id) AS (
  SELECT ${pick} FROM asset a JOIN blueprint b ON a.owner_char_id = b.owner_char_id AND a.holder_id = b.holder_id AND a.item_id = b.location_id
   WHERE ${listed(1, 'b.owner_char_id')}
  UNION
  SELECT ${pick} FROM asset a JOIN ch ON a.owner_char_id = ch.owner_char_id AND a.holder_id = ch.holder_id AND a.item_id = ch.location_id)
 SELECT ch.owner_char_id, ch.holder_id, ch.item_id, ch.location_id, ch.location_flag, ch.type_id, n.name
 FROM ch LEFT JOIN item_name n ON n.owner_char_id = ch.owner_char_id AND n.holder_id = ch.holder_id AND n.item_id = ch.item_id`,
    params: [arr(owners)], keyset: ['owner_char_id', 'holder_id', 'item_id'],
  };
}

/** `blueprints.fallbackChain`: the same for the asset fallback (its containers are asset rows too, so the chain starts at the asset rows of the listed owners' blueprint types). */
export function blueprintFallbackChainQuery(owners: readonly number[], types: readonly number[]): NamedQuery {
  const pick = 'a.owner_char_id, a.holder_id, a.item_id, a.location_id, a.location_flag, a.type_id';
  return {
    name: 'blueprints.fallbackChain',
    sql: `WITH RECURSIVE ch(owner_char_id, holder_id, item_id, location_id, location_flag, type_id) AS (
  SELECT ${pick} FROM asset a JOIN asset b ON a.owner_char_id = b.owner_char_id AND a.holder_id = b.holder_id AND a.item_id = b.location_id
   WHERE b.holder_kind = 'char' AND ${listed(1, 'b.owner_char_id')} AND ${listed(2, 'b.type_id')}
  UNION
  SELECT ${pick} FROM asset a JOIN ch ON a.owner_char_id = ch.owner_char_id AND a.holder_id = ch.holder_id AND a.item_id = ch.location_id)
 SELECT ch.owner_char_id, ch.holder_id, ch.item_id, ch.location_id, ch.location_flag, ch.type_id, n.name
 FROM ch LEFT JOIN item_name n ON n.owner_char_id = ch.owner_char_id AND n.holder_id = ch.holder_id AND n.item_id = ch.item_id`,
    params: [arr(owners), arr(types)], keyset: ['owner_char_id', 'holder_id', 'item_id'],
  };
}

/** `blueprints.states`: the `blueprints` jobs of the listed characters (who is not granted, who needs re-authorising, who read incompletely). */
export function blueprintStatesQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'blueprints.states',
    sql: `SELECT owner_char_id, subject_id, state, last_ok_at FROM sync_state WHERE kind = 'blueprints' AND ${listed(1, 'owner_char_id')}`,
    params: [arr(owners)], keyset: ['owner_char_id', 'subject_id'],
  };
}

/** `blueprints.corpStates`: the `corp_blueprints` jobs of the corporations `corps` (state, error code), whoever reads them. */
export function blueprintCorpStatesQuery(corps: readonly number[]): NamedQuery {
  return {
    name: 'blueprints.corpStates',
    sql: `SELECT owner_char_id, subject_id, state, error_code, last_ok_at FROM sync_state WHERE kind = 'corp_blueprints' AND ${listed(1, 'subject_id')}`,
    params: [arr(corps)], keyset: ['owner_char_id', 'subject_id'],
  };
}
