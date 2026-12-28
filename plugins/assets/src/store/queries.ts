import type { SqlValue } from '../ports.js';
import type { Store } from './store.js';

// Every SQL statement by name.
export interface Statement { sql: string; params: SqlValue[] }
export interface WriteBatch { name: string; statements: Statement[] }
/**
 * `keyset` (1 to 4 unique, non-NULL output columns; the host orders by them and pages by cursor) is required for any query that can return more
 * than one page, i.e. more than 10 000 rows or 1 MiB: without it the host answers one page and `more: true` with no cursor, and the store throws.
 * `limit` caps the rows of one page (the host's default is 10 000).
 */
export interface NamedQuery { name: string; sql: string; params: SqlValue[]; keyset?: string[]; limit?: number }

export interface StageRow {
  owner_char_id: number; run_id: number; holder_kind: string; holder_id: number; item_id: number; type_id: number; quantity: number;
  location_id: number; location_type: string; location_flag: string; is_singleton: number; is_copy: number;
}
/**
 * `etag`: the digest of the pages' ETags (logic/pages.ts pagesDigest). `rows`: the rows the run read, which the stage must still hold when the
 * swap runs. `cursor`: the run's cache horizon (logic/pages.ts cacheHorizon), kept in `sync_state.cursor`.
 */
export interface SwapOutcome {
  at: number; dataAsOf: number | null; pages: number; etag: string | null; nextDueAt: number; rows: number; cursor: number | null;
  /** The job kind whose `sync_state` row the swap writes: `assets` (default) or, for a corporation holder, `corp_assets`. */
  kind?: 'assets' | 'corp_assets';
  /** Statements run in the swap's transaction right after the guard: a corporation's swap deletes the holder's rows of every other owner here. */
  replace?: readonly Statement[];
}

const STAGE_CHUNK = 500;
const STAGE_COLS = 12;
const ROW_MARKS = `(${Array(STAGE_COLS).fill('?').join(',')})`;

/** `assets.stage.clear`: DELETE FROM asset_stage for (owner, holder). */
export function stageClear(owner: number, holder: number): WriteBatch {
  return { name: 'assets.stage.clear', statements: [{ sql: 'DELETE FROM asset_stage WHERE owner_char_id = ?1 AND holder_id = ?2', params: [owner, holder] }] };
}

/** `assets.stage.page`: INSERT OR IGNORE INTO asset_stage, chunks of at most 500 rows per statement. */
export function stageInsert(rows: StageRow[]): WriteBatch {
  const statements: Statement[] = [];
  for (let i = 0; i < rows.length; i += STAGE_CHUNK) {
    const chunk = rows.slice(i, i + STAGE_CHUNK);
    const params: SqlValue[] = [];
    for (const r of chunk) params.push(r.owner_char_id, r.run_id, r.holder_kind, r.holder_id, r.item_id, r.type_id, r.quantity,
      r.location_id, r.location_type, r.location_flag, r.is_singleton, r.is_copy);
    statements.push({
      sql: `INSERT OR IGNORE INTO asset_stage (owner_char_id, run_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy) VALUES ${Array(chunk.length).fill(ROW_MARKS).join(',')}`,
      params,
    });
  }
  return { name: 'assets.stage.page', statements };
}

/** `assets.stage.count`: one row, one column, the number of staged rows of (owner, run, holder). */
export function stageCount(owner: number, runId: number, holder: number): NamedQuery {
  return { name: 'assets.stage.count', sql: 'SELECT count(*) FROM asset_stage WHERE owner_char_id = ?1 AND run_id = ?2 AND holder_id = ?3', params: [owner, runId, holder] };
}

/**
 * The swap's first statement: the run's count check is a read outside the transaction, so another writer could change the stage between
 * the two. Inside the transaction, a stage count other than the rows read inserts a NULL into `meta.value` (NOT NULL): the statement fails and
 * the whole swap rolls back, the old rows stand. The store reports it as `bad_params` with this text in the message (isSwapGuardError).
 */
export const SWAP_GUARD_SQL = `INSERT INTO meta (key, value) SELECT 'swap_guard', NULL
 WHERE (SELECT count(*) FROM asset_stage WHERE owner_char_id = ?1 AND run_id = ?3 AND holder_id = ?2) <> ?4`;
const SWAP_GUARD_FAILED = 'NOT NULL constraint failed: meta.value';
/** The swap failed at its guard: the stage did not hold the rows the run read (a conflict, not a store fault). */
export function isSwapGuardError(e: unknown): boolean {
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === 'string' && m.includes(SWAP_GUARD_FAILED);
}

/**
 * The owner-exists guard of the owned writes (removal leaves nothing behind). A run or a value point that ends after the host's per-owner
 * delete or the removal guard's `owner.delete` must not write that owner's rows back. The owner exists while it has a sync_state row: the engine
 * seeds them before any run, an owner delete takes them all. Each guarded INSERT reads its values through `SELECT … WHERE ownerLive(p)` in the same
 * statement, so the check and the write are one step; with no owner it inserts nothing and does not fail (the run ends as if it had written).
 * `p` is the SQL text of the parameter that holds the owner id (`?1`, or `?` after the row values). The swap's two `INSERT INTO asset … SELECT` carry
 * it too: an owner delete that lands before the run's first stage write leaves a stage the run fills again (clear, then the pages), so the count
 * matches and SWAP_GUARD_SQL passes; without the guard the swap would bring the deleted owner's assets back.
 */
export const ownerLive = (p: string): string => `EXISTS (SELECT 1 FROM sync_state WHERE owner_char_id = ${p})`;

/**
 * `assets.swap`: the one transaction, led by the guard. Params of the last statement: ?1 owner, ?2 holder, ?3 run, ?4 at,
 * ?5 dataAsOf, ?6 pages, ?7 etag (the pages digest), ?8 nextDueAt, ?9 cursor.
 */
export function swapStatements(owner: number, holder: number, runId: number, o: SwapOutcome): WriteBatch {
  const oh: SqlValue[] = [owner, holder];
  const ohr: SqlValue[] = [owner, holder, runId];
  return {
    name: 'assets.swap',
    statements: [
      { sql: SWAP_GUARD_SQL, params: [owner, holder, runId, o.rows] },
      ...(o.replace ?? []),
      { sql: 'DELETE FROM asset WHERE owner_char_id = ?1 AND holder_id = ?2', params: oh },
      // The tree: roots are rows whose container is not an item of the same snapshot; the rest hang below, down to depth 16.
      // A cycle or a chain deeper than 16 is never reached and falls to the next statement as an 'unknown' root.
      { sql: `WITH RECURSIVE t(item_id, root_id, root_type, depth) AS (
  SELECT s.item_id, s.location_id, s.location_type, 0 FROM asset_stage s
   WHERE s.owner_char_id = ?1 AND s.run_id = ?3 AND s.holder_id = ?2
     AND (s.location_type <> 'item' OR NOT EXISTS (SELECT 1 FROM asset_stage p
          WHERE p.owner_char_id = ?1 AND p.run_id = ?3 AND p.holder_id = ?2 AND p.item_id = s.location_id))
  UNION ALL
  SELECT c.item_id, t.root_id, t.root_type, t.depth + 1 FROM t CROSS JOIN asset_stage c INDEXED BY asset_stage_loc
    ON c.owner_char_id = ?1 AND c.run_id = ?3 AND c.holder_id = ?2 AND c.location_type = 'item' AND c.location_id = t.item_id
   WHERE t.depth < 16)
INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy,
  parent_item_id, root_id, root_type, depth)
 SELECT s.owner_char_id, s.holder_kind, s.holder_id, s.item_id, s.type_id, s.quantity, s.location_id, s.location_type,
  s.location_flag, s.is_singleton, s.is_copy, CASE WHEN t.depth = 0 THEN NULL ELSE s.location_id END, t.root_id, t.root_type, t.depth
 FROM t CROSS JOIN asset_stage s
 WHERE s.owner_char_id = ?1 AND s.run_id = ?3 AND s.holder_id = ?2 AND s.item_id = t.item_id AND ${ownerLive('?1')}`, params: ohr },
      // Both inserts name their columns: a later ADD COLUMN must not shift the swap (a bare INSERT ... SELECT breaks on the new column).
      { sql: `INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy,
  parent_item_id, root_id, root_type, depth)
 SELECT owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag,
  is_singleton, is_copy, NULL, location_id, 'unknown', 0 FROM asset_stage s
 WHERE s.owner_char_id = ?1 AND s.run_id = ?3 AND s.holder_id = ?2
   AND NOT EXISTS (SELECT 1 FROM asset a WHERE a.owner_char_id = ?1 AND a.holder_id = ?2 AND a.item_id = s.item_id) AND ${ownerLive('?1')}`, params: ohr },
      { sql: `DELETE FROM item_name WHERE owner_char_id = ?1 AND holder_id = ?2
   AND NOT EXISTS (SELECT 1 FROM asset a WHERE a.owner_char_id = ?1 AND a.holder_id = ?2 AND a.item_id = item_name.item_id)`, params: oh },
      // Scoped to the swapping holder too, so another holder of the same owner and run id keeps its stage rows.
      { sql: 'DELETE FROM asset_stage WHERE owner_char_id = ?1 AND run_id = ?3 AND holder_id = ?2', params: ohr },
      { sql: `UPDATE sync_state SET state = 'ok', last_ok_at = ?4, last_try_at = ?4, data_as_of = ?5, pages = ?6, etag = ?7,
  error_code = NULL, error_note = NULL, fails = 0, next_due_at = ?8, cursor = ?9
 WHERE owner_char_id = ?1 AND kind = ?10 AND subject_id = ?2`, params: [owner, holder, runId, o.at, o.dataAsOf, o.pages, o.etag, o.nextDueAt, o.cursor, o.kind ?? 'assets'] },
    ],
  };
}

/** Start-up statements: clear every stage (the asset stage and the price stage), seed the price book row. */
export function startupStatements(): WriteBatch {
  return {
    name: 'store.startup',
    statements: [
      { sql: 'DELETE FROM asset_stage', params: [] },
      { sql: 'DELETE FROM price_stage', params: [] },
      { sql: 'DELETE FROM hub_stage', params: [] },
      { sql: "INSERT OR IGNORE INTO price_book (id, source, next_due_at) VALUES (1, 'esi_average', 0)", params: [] },
    ],
  };
}

// The hub table swap: `hub_book` and `hub_price` are replaced in ONE store write, only after the whole table parsed. A 100 000-row table
// does not fit one write under the store cap, so the rows are staged first in `hub_stage` (the price_stage pattern: each stage write measured under the cap),
// then one small write deletes both tables, copies the stage in, writes the book row and clears the stage. A failed stage or swap leaves the old rows.
export interface HubBook { version: string; builtAt: number; nextBuildAt: number; fetchedAt: number }
export interface HubPriceRow { hub: string; typeId: number; sell: number | null; buy: number | null; sellVolume: number; buyVolume: number; asOf: number }

const HUB_CHUNK = 100; // 7 params a row: well under the host's parameter limit
const STAGE_BATCH_BYTES = 1_000_000; // under WRITE_MAX_BYTES (store.ts)

/** The stage writes: the first clears an earlier failed run's rows; each batch stays under STAGE_BATCH_BYTES. */
export function hubStageBatches(rows: readonly HubPriceRow[]): WriteBatch[] {
  const out: WriteBatch[] = [];
  let cur: Statement[] = [{ sql: 'DELETE FROM hub_stage', params: [] }];
  let bytes = cur[0]!.sql.length;
  for (let i = 0; i < rows.length; i += HUB_CHUNK) {
    const chunk = rows.slice(i, i + HUB_CHUNK);
    const st: Statement = {
      sql: `INSERT INTO hub_stage (hub, type_id, sell, buy, sell_volume, buy_volume, as_of) VALUES ${chunk.map((_, k) => `(${[1, 2, 3, 4, 5, 6, 7].map((c) => `?${k * 7 + c}`).join(', ')})`).join(', ')}`,
      params: chunk.flatMap((r) => [r.hub, r.typeId, r.sell, r.buy, r.sellVolume, r.buyVolume, r.asOf]),
    };
    const size = st.sql.length + JSON.stringify(st.params).length;
    if (cur.length > 0 && bytes + size > STAGE_BATCH_BYTES) { out.push({ name: 'hub.stage', statements: cur }); cur = []; bytes = 0; }
    cur.push(st);
    bytes += size;
  }
  if (cur.length > 0) out.push({ name: 'hub.stage', statements: cur });
  return out;
}

/** The one write that replaces `hub_book` and `hub_price` from the stage. */
export function hubSwapBatch(book: HubBook): WriteBatch {
  return {
    name: 'hub.replace',
    statements: [
      { sql: 'DELETE FROM hub_price', params: [] },
      { sql: 'DELETE FROM hub_book', params: [] },
      { sql: 'INSERT INTO hub_price (hub, type_id, sell, buy, sell_volume, buy_volume, as_of) SELECT hub, type_id, sell, buy, sell_volume, buy_volume, as_of FROM hub_stage', params: [] },
      { sql: 'INSERT INTO hub_book (id, version, built_at, next_build_at, fetched_at) VALUES (1, ?1, ?2, ?3, ?4)', params: [book.version, book.builtAt, book.nextBuildAt, book.fetchedAt] },
      { sql: 'DELETE FROM hub_stage', params: [] },
    ],
  };
}

/**
 * Stages the rows, then swaps them in with one write. The caller passes a table that parsed in full; a throw leaves the old rows in place. An empty list throws (it would
 * wipe `hub_price` and write a book row). Callers must run it single-flight: two overlapping runs would interleave their stage writes (the caller enforces it).
 */
export async function replaceHubTable(store: Store, book: HubBook, rows: readonly HubPriceRow[]): Promise<void> {
  if (rows.length === 0) throw new Error('replaceHubTable: no rows (an empty hub table never replaces the stored one)');
  for (const b of hubStageBatches(rows)) await store.write(b.name, b.statements);
  const s = hubSwapBatch(book);
  await store.write(s.name, s.statements);
}
