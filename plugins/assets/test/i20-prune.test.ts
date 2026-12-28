// On the db fake over the real store engine, the prune write deletes only finished business rows older than the cutoff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDb } from './fakes/db.js';
import { openStore } from '../src/store/store.js';
import { pruneCutoff, prunedOf } from '../src/logic/prune.js';
import { pruneWrite } from '../src/store/queries-prune.js';

const NOW = Date.parse('2026-08-31T00:00:00Z');
const OLD = Date.parse('2025-01-01T00:00:00Z'), NEW = Date.parse('2026-06-01T00:00:00Z');
const O = 1, H = 1;

async function seeded(): Promise<FakeDb> {
  const db = new FakeDb();
  await openStore(db);
  const r = db.raw;
  const j = r.prepare('INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type) VALUES (?, ?, 1, ?, ?, ?)');
  j.run(O, H, 1, OLD, 'x'); j.run(O, H, 2, NEW, 'x');
  const t = r.prepare('INSERT INTO txn (owner_char_id, holder_id, division, id, at, type_id, quantity, unit_price, is_buy) VALUES (?, ?, 1, ?, ?, 34, 1, 1, 0)');
  t.run(O, H, 1, OLD); t.run(O, H, 2, NEW);
  const m = r.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, issued_at, state,
    first_seen_at, last_seen_at) VALUES (?, ?, ?, 34, 1, 1, 0, 1, 1, ?, ?, ?, ?)`);
  m.run(O, H, 1, OLD, 'expired', OLD, OLD); m.run(O, H, 2, NEW, 'expired', NEW, NEW);
  m.run(O, H, 3, OLD, 'open', OLD, OLD); m.run(O, H, 4, null, 'cancelled', OLD, OLD);
  const jb = r.prepare(`INSERT INTO industry_job (owner_char_id, holder_id, job_id, activity_id, status, start_at, end_at, completed_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)`);
  jb.run(O, H, 1, 'delivered', OLD, OLD, OLD); jb.run(O, H, 2, 'delivered', NEW, NEW, NEW);
  jb.run(O, H, 3, 'active', OLD, OLD, null); jb.run(O, H, 4, 'cancelled', OLD, null, null);
  jb.run(O, H, 5, 'ready', OLD, OLD, null); jb.run(O, H, 6, 'paused', OLD, OLD, null);
  const c = r.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issued_at, expires_at, completed_at) VALUES (?, ?, ?, 'item_exchange', ?, ?, ?, ?)`);
  c.run(O, H, 1, 'finished', OLD, OLD, OLD); c.run(O, H, 2, 'finished', NEW, NEW, NEW);
  c.run(O, H, 3, 'outstanding', OLD, OLD, null); c.run(O, H, 4, 'in_progress', OLD, OLD, null);
  const ci = r.prepare('INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, is_included) VALUES (?, ?, ?, 1, 34, 1, 1)');
  for (const id of [1, 2, 3, 4]) ci.run(O, H, id);
  const v = r.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk, contracts_isk, items, priced, price_as_of)
    VALUES (?, 'char', ?, ?, 'day', 1, 0, 0, 0, 0, 1, 1, NULL)`);
  v.run(O, H, OLD); v.run(O, H, NEW);
  return db;
}
const count = (db: FakeDb, table: string): number => Number((db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
const ids = (db: FakeDb, sql: string): number[] => (db.raw.prepare(sql).all() as { id: number }[]).map((r) => Number(r.id));

test('I20: 1y deletes only the older finished rows; open orders, outstanding contracts, active jobs and every value point stay', async () => {
  const db = await seeded();
  const before = await db.usage();
  const cut = pruneCutoff('1y', NOW);
  const { changes } = await db.write({ statements: pruneWrite(cut).statements }, 'history.prune');
  assert.deepEqual(ids(db, 'SELECT id FROM journal'), [2]);
  assert.deepEqual(ids(db, 'SELECT id FROM txn'), [2]);
  assert.deepEqual(ids(db, 'SELECT order_id AS id FROM market_order ORDER BY 1'), [2, 3]);
  assert.deepEqual(ids(db, 'SELECT job_id AS id FROM industry_job ORDER BY 1'), [2, 3, 5, 6], 'ready and paused jobs are unfinished and stay');
  assert.deepEqual(ids(db, 'SELECT contract_id AS id FROM contract ORDER BY 1'), [2, 3, 4]);
  assert.deepEqual(ids(db, 'SELECT contract_id AS id FROM contract_item ORDER BY 1'), [2, 3, 4], 'items go with their contract only');
  assert.equal(count(db, 'value_point'), 2, 'value points are never pruned');
  assert.deepEqual(changes, [1, 1, 2, 2, 1, 1]);
  assert.equal(prunedOf(changes), 7, 'prunedOf counts business rows (journal, txn, orders, jobs, contracts), not the contract items that go with them');
  const after = await db.usage();
  // Small delete: SQLite keeps freed pages in the file, so the size may not drop. Nothing may be claimed from it.
  console.log(`I20 small delete usage bytes before=${before.bytes} after=${after.bytes} dropped=${after.bytes < before.bytes}`);
  assert.ok(after.bytes <= before.bytes, 'a delete never grows the file');
});

test('I20: a delete that frees whole pages drops the measured size (T8.2 shows the size line only when bytes fell)', async () => {
  const db = await seeded();
  const ins = db.raw.prepare('INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type) VALUES (?, ?, 1, ?, ?, ?)');
  db.raw.exec('BEGIN');
  for (let i = 100; i < 20_100; i++) ins.run(O, H, i, OLD, 'bulk_row_to_fill_pages');
  db.raw.exec('COMMIT');
  const before = await db.usage();
  await db.write({ statements: pruneWrite(pruneCutoff('1y', NOW)).statements }, 'history.prune');
  const after = await db.usage();
  console.log(`I20 bulk delete usage bytes before=${before.bytes} after=${after.bytes} dropped=${after.bytes < before.bytes}`);
  assert.ok(after.bytes < before.bytes, 'freed pages are measured as a smaller size');
});

test('I20 (review B1): the same contract under two characters: the finished old one goes, the outstanding one keeps its items', async () => {
  const db = await seeded();
  const r = db.raw;
  r.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issued_at, expires_at, completed_at, items_state)
    VALUES (1, 1, 77, 'item_exchange', 'finished', ?, ?, ?, 'ok')`).run(OLD, OLD, OLD);
  r.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issued_at, expires_at, completed_at, items_state)
    VALUES (2, 2, 77, 'item_exchange', 'outstanding', ?, ?, NULL, 'ok')`).run(OLD, OLD);
  const ci = r.prepare('INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, is_included) VALUES (?, ?, 77, 1, 34, 1, 1)');
  ci.run(1, 1); ci.run(2, 2);
  await db.write({ statements: pruneWrite(pruneCutoff('1y', NOW)).statements }, 'history.prune');
  const rows = r.prepare('SELECT owner_char_id AS o FROM contract_item WHERE contract_id = 77').all() as { o: number }[];
  assert.deepEqual(rows.map((x) => Number(x.o)), [2], 'owner 2 keeps its items; owner 1 items went with their contract');
  assert.equal(count(db, 'contract'), 4, 'contracts 2, 3, 4 and owner 2 contract 77 stay');
});

test('I20: a cutoff older than every row deletes nothing', async () => {
  const db = await seeded();
  const { changes } = await db.write({ statements: pruneWrite(Date.parse('2020-01-01T00:00:00Z')).statements }, 'history.prune');
  assert.equal(prunedOf(changes), 0);
  assert.equal(count(db, 'journal'), 2);
});
