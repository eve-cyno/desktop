import { createHash } from 'node:crypto';
import { FakeDb } from './fakes/db.js';
import type { SqlValue } from '../src/ports.js';
import { openStore, type Store } from '../src/store/store.js';
import { stageCount, stageInsert, swapStatements, type StageRow, type SwapOutcome } from '../src/store/queries.js';
import type { AssetRow } from './fixtures/assets.js';

// Shared by schema.test.ts, swap.test.ts and swap-tree-sql.test.ts.
export const OWNER = 9001;
export const HOLDER = 9001;
export const RUN = 1_700_000_000_000;
/** Without `rows`, swap() passes the rows staged for (owner, run, holder), as the run does after its count check. */
export type TestOutcome = Omit<SwapOutcome, 'rows'> & { rows?: number };
export const OUTCOME: TestOutcome = { at: RUN + 5000, dataAsOf: RUN - 1000, pages: 2, etag: 'etag-1', nextDueAt: RUN + 3_700_000, cursor: RUN + 3_600_000 };
export type DbRow = Record<string, SqlValue>;

export async function openFresh(): Promise<{ db: FakeDb; store: Store }> {
  const db = new FakeDb();
  const store = await openStore(db);
  return { db, store };
}

export function stageRows(rows: AssetRow[], owner = OWNER, holder = HOLDER, run = RUN): StageRow[] {
  return rows.map((r) => ({
    owner_char_id: owner, run_id: run, holder_kind: 'char', holder_id: holder, item_id: r.item_id, type_id: r.type_id, quantity: r.quantity,
    location_id: r.location_id, location_type: r.location_type, location_flag: r.location_flag, is_singleton: r.is_singleton ? 1 : 0, is_copy: r.is_blueprint_copy ? 1 : 0,
  }));
}

export function seedSync(db: FakeDb, owner = OWNER, holder = HOLDER, state = 'incomplete', fails = 2): void {
  db.raw.prepare(`INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, data_as_of, etag, pages, error_code, error_note, fails)
    VALUES (?, 'assets', ?, ?, 1, 111, 222, 333, 'old', 7, 'e_old', 'page 3 of 7', ?)`).run(owner, holder, state, fails);
}

/** Stages `rows`, one write per 5 000 rows: the store never splits a batch (the real sync stages one ESI page of 1 000 rows per write). */
export async function stage(store: Store, rows: StageRow[]): Promise<void> {
  for (let i = 0; i < Math.max(rows.length, 1); i += 5_000) {
    const b = stageInsert(rows.slice(i, i + 5_000));
    if (b.statements.length > 0) await store.write(b.name, b.statements);
  }
}
export async function swap(store: Store, owner = OWNER, holder = HOLDER, run = RUN, outcome: TestOutcome = OUTCOME): Promise<void> {
  const rows = outcome.rows ?? Number((await store.all(stageCount(owner, run, holder))).rows[0]?.[0]);
  const b = swapStatements(owner, holder, run, { ...outcome, rows });
  await store.write(b.name, b.statements);
}

export function assetRows(db: FakeDb, owner?: number, holder?: number): DbRow[] {
  const where = owner === undefined ? '' : holder === undefined ? ' WHERE owner_char_id = ?' : ' WHERE owner_char_id = ? AND holder_id = ?';
  const params = [owner, holder].filter((x): x is number => x !== undefined);
  return db.raw.prepare(`SELECT * FROM asset${where} ORDER BY owner_char_id, holder_id, item_id`).all(...params) as DbRow[];
}
export function stageCountRaw(db: FakeDb, owner: number): number {
  return (db.raw.prepare('SELECT count(*) AS n FROM asset_stage WHERE owner_char_id = ?').get(owner) as { n: number }).n;
}
/** A byte-identity hash of `asset` (SELECT * ORDER BY). */
export function assetHash(db: FakeDb): string {
  return createHash('sha256').update(JSON.stringify(assetRows(db))).digest('hex');
}
/** Plain old rows that a swap must replace. */
export function seedOldAssets(db: FakeDb, owner: number, holder: number, itemIds: number[]): void {
  const ins = db.raw.prepare(`INSERT INTO asset VALUES (?, 'char', ?, ?, 34, 5, 60003760, 'station', 'Hangar', 0, 0, NULL, 60003760, 'station', 0)`);
  for (const id of itemIds) ins.run(owner, holder, id);
}
