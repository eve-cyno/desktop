import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stageClear, stageCount, stageInsert, swapStatements } from '../src/store/queries.js';
import { characterA, generate } from './fixtures/assets.js';
import { HOLDER, OUTCOME, OWNER, RUN, assetHash, assetRows, openFresh, seedOldAssets, seedSync, stage, stageCountRaw, stageRows, swap } from './store-util.js';

// The sync invariants and the swap.
const A = characterA();
const OTHER_OWNER = 9002, OTHER_HOLDER = 9100;
const syncRow = (db: ReturnType<typeof Object>, owner = OWNER) => (db as any).raw.prepare("SELECT * FROM sync_state WHERE owner_char_id = ? AND kind = 'assets'").get(owner) as Record<string, unknown>;

test('swapStatements: one write named assets.swap, the guard, then six statements in the order of 6.5', () => {
  const b = swapStatements(OWNER, HOLDER, RUN, { ...OUTCOME, rows: 42 });
  assert.equal(b.name, 'assets.swap');
  const sql = b.statements.map((s) => s.sql.replace(/\s+/g, ' ').trim());
  assert.equal(sql.length, 7);
  assert.match(sql[0]!, /^INSERT INTO meta \(key, value\) SELECT 'swap_guard', NULL WHERE \(SELECT count\(\*\) FROM asset_stage WHERE owner_char_id = \?1 AND run_id = \?3 AND holder_id = \?2\) <> \?4$/);
  assert.deepEqual(b.statements[0]!.params, [OWNER, HOLDER, RUN, 42], 'the guard compares with the rows the run read');
  assert.match(sql[1]!, /^DELETE FROM asset WHERE owner_char_id = \?1 AND holder_id = \?2$/);
  // both inserts name their columns, so a later ADD COLUMN cannot shift them
  const cols = '\\(owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy, parent_item_id, root_id, root_type, depth\\)';
  assert.match(sql[2]!, new RegExp(`^WITH RECURSIVE .*INSERT INTO asset ${cols} SELECT`));
  assert.match(sql[3]!, new RegExp(`^INSERT INTO asset ${cols} SELECT .*'unknown', 0 FROM asset_stage`));
  assert.ok(sql.every((s) => !/INSERT INTO asset SELECT/.test(s)));
  assert.match(sql[4]!, /^DELETE FROM item_name WHERE owner_char_id = \?1 AND holder_id = \?2/);
  assert.match(sql[5]!, /^DELETE FROM asset_stage WHERE owner_char_id = \?1 AND run_id = \?3/);
  assert.match(sql[6]!, /^UPDATE sync_state SET state = 'ok'.* etag = \?7,.* cursor = \?9 WHERE/);
  for (const s of b.statements) assert.ok(Array.isArray(s.params));
});

test('the swap guard: a stage that lost a row after the count check (another writer) rolls the whole swap back; the old rows stand', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  seedOldAssets(db, OWNER, HOLDER, [10, 11, 12]);
  await stage(store, stageRows(A));
  const h = assetHash(db);
  const before = syncRow(db);
  // the run counted A.length staged rows; then a second writer deletes one before the swap's transaction starts
  db.raw.prepare('DELETE FROM asset_stage WHERE owner_char_id = ? AND item_id = ?').run(OWNER, A[5]!.item_id);
  await assert.rejects(swap(store, OWNER, HOLDER, RUN, { ...OUTCOME, rows: A.length }), (e: { code?: string; message?: string }) => {
    assert.equal(e.code, 'bad_params');
    assert.match(String(e.message), /NOT NULL constraint failed: meta\.value/);
    return true;
  });
  assert.equal(assetHash(db), h, 'asset is byte-identical');
  assert.deepEqual(syncRow(db), before, 'sync_state stands');
  assert.equal(stageCountRaw(db, OWNER), A.length - 1, 'the stage was not deleted either');
  assert.equal(db.raw.prepare("SELECT count(*) AS n FROM meta WHERE key = 'swap_guard'").get()!.n, 0, 'the guard leaves no row');
  // a stage that gained a row trips it the same way; the exact count passes and leaves no meta row
  await stage(store, stageRows(A.slice(5, 7)));
  await assert.rejects(swap(store, OWNER, HOLDER, RUN, { ...OUTCOME, rows: A.length - 2 }), { code: 'bad_params' });
  await swap(store, OWNER, HOLDER, RUN, { ...OUTCOME, rows: A.length });
  assert.equal(assetRows(db, OWNER, HOLDER).length, A.length);
  assert.equal(db.raw.prepare("SELECT count(*) AS n FROM meta WHERE key = 'swap_guard'").get()!.n, 0);
});

test('a complete snapshot replaces the holder\'s rows: old rows gone, every staged row present', async () => {
  const { db, store } = await openFresh();
  seedOldAssets(db, OWNER, HOLDER, [555, 556]);
  seedSync(db);
  await stage(store, stageRows(A));
  await swap(store);
  const rows = assetRows(db, OWNER, HOLDER);
  assert.equal(rows.length, A.length);
  assert.ok(!rows.some((r) => r.item_id === 555 || r.item_id === 556));
  assert.deepEqual(rows.map((r) => r.item_id).sort((a, b) => Number(a) - Number(b)), A.map((r) => r.item_id).sort((a, b) => a - b));
  const mammoth = rows.find((r) => r.item_id === 1001)!;
  assert.equal(mammoth.holder_kind, 'char');
  assert.equal(mammoth.is_singleton, 1);
  assert.equal(rows.find((r) => r.item_id === 1031)!.is_copy, 1);
  assert.equal(rows.find((r) => r.item_id === 1)!.is_copy, 0);
  assert.equal(rows.find((r) => r.item_id === 1)!.quantity, 120000);
});

test('the swap sets sync_state to ok with the run\'s figures and clears the error', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  seedSync(db, OTHER_OWNER, OTHER_HOLDER);
  await stage(store, stageRows(A));
  await swap(store);
  const s = syncRow(db);
  assert.equal(s.state, 'ok');
  assert.equal(s.last_ok_at, OUTCOME.at);
  assert.equal(s.last_try_at, OUTCOME.at);
  assert.equal(s.data_as_of, OUTCOME.dataAsOf);
  assert.equal(s.pages, 2);
  assert.equal(s.etag, 'etag-1');
  assert.equal(s.error_code, null);
  assert.equal(s.error_note, null);
  assert.equal(s.fails, 0);
  assert.equal(s.next_due_at, OUTCOME.nextDueAt);
  const o = syncRow(db, OTHER_OWNER);
  assert.equal(o.state, 'incomplete');
  assert.equal(o.fails, 2);
  assert.equal(o.etag, 'old');
});

test('the swap is one logged write named assets.swap; no other write named otherwise touches asset (INV1)', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  db.writes.length = 0;
  await stage(store, stageRows(A));
  await swap(store);
  assert.equal(db.writes.filter((w) => w.name === 'assets.swap').length, 1);
  const swapW = db.writes.find((w) => w.name === 'assets.swap')!;
  assert.equal(swapW.sql.length, 7);
  for (const w of db.writes) {
    if (w.name === 'assets.swap') continue;
    assert.ok(!w.sql.some((s) => /\b(INSERT\s+(OR\s+\w+\s+)?INTO|DELETE\s+FROM|UPDATE)\s+asset\b(?!_)/i.test(s)), `write ${w.name} must not touch asset`);
  }
});

test('after the swap asset_stage has no row for the owner and run; another owner\'s stage rows stay', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  await stage(store, stageRows(A));
  await stage(store, stageRows(generate(30, 3), OTHER_OWNER, OTHER_HOLDER));
  assert.equal(stageCountRaw(db, OWNER), A.length);
  await swap(store);
  assert.equal(stageCountRaw(db, OWNER), 0);
  assert.equal(stageCountRaw(db, OTHER_OWNER), 30);
  assert.equal((await store.all(stageCount(OWNER, RUN, HOLDER))).rows[0]![0], 0);
});

test('other holders\' and other owners\' asset rows are untouched by a swap', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  seedOldAssets(db, OWNER, 7777, [1, 2, 3]);          // same owner, another holder (a corporation)
  seedOldAssets(db, OTHER_OWNER, OTHER_HOLDER, [1, 2]); // another owner; item ids may equal ours
  const keepOwner = assetRows(db, OTHER_OWNER);
  const keepHolder = assetRows(db, OWNER, 7777);
  await stage(store, stageRows(A));
  await swap(store);
  assert.deepEqual(assetRows(db, OTHER_OWNER), keepOwner);
  assert.deepEqual(assetRows(db, OWNER, 7777), keepHolder);
  assert.equal(assetRows(db, OWNER, HOLDER).length, A.length);
});

test('item_name rows of vanished items go; names of kept items and of other holders stay', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  const ins = db.raw.prepare('INSERT INTO item_name VALUES (?, ?, ?, ?, 1)');
  ins.run(OWNER, HOLDER, 1001, 'My Mammoth'); // still in the list
  ins.run(OWNER, HOLDER, 4242, 'Gone');       // not in the new list
  ins.run(OWNER, 7777, 4242, 'Corp ship');    // another holder
  ins.run(OTHER_OWNER, HOLDER, 4242, 'Other');
  await stage(store, stageRows(A));
  await swap(store);
  const names = db.raw.prepare('SELECT owner_char_id, holder_id, item_id FROM item_name ORDER BY 1, 2, 3').all();
  assert.deepEqual(names.map((r) => Object.values(r)), [[OWNER, 7777, 4242], [OWNER, HOLDER, 1001], [OTHER_OWNER, HOLDER, 4242]]);
});

test('an empty snapshot swaps an empty list: the holder then owns nothing (S05)', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  seedOldAssets(db, OWNER, HOLDER, [1, 2, 3]);
  await swap(store); // nothing staged
  assert.equal(assetRows(db, OWNER, HOLDER).length, 0);
  assert.equal(syncRow(db).state, 'ok');
});

test('partial sync keeps the old rows: pages staged, no swap, asset hash unchanged (INV3)', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  seedOldAssets(db, OWNER, HOLDER, [10, 11, 12]);
  const h = assetHash(db);
  await stage(store, stageRows(A.slice(0, 20)));
  assert.equal(stageCountRaw(db, OWNER), 20);
  assert.equal(assetHash(db), h);
  const c = stageClear(OWNER, HOLDER);
  assert.equal(c.name, 'assets.stage.clear');
  await store.write(c.name, c.statements);
  assert.equal(stageCountRaw(db, OWNER), 0);
  assert.equal(assetHash(db), h);
  assert.equal(syncRow(db).state, 'incomplete', 'a failed run does not mark the job ok');
});

test('stageClear removes only (owner, holder) stage rows', async () => {
  const { db, store } = await openFresh();
  await stage(store, stageRows(generate(10, 1)));
  await stage(store, stageRows(generate(10, 2), OWNER, 7777));
  await stage(store, stageRows(generate(10, 4), OTHER_OWNER, OTHER_HOLDER));
  const c = stageClear(OWNER, HOLDER);
  await store.write(c.name, c.statements);
  assert.equal(stageCountRaw(db, OWNER), 10);
  assert.equal(stageCountRaw(db, OTHER_OWNER), 10);
});

test('a swap write that fails rolls back: asset, stage and sync_state stand as before (INV3)', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  seedOldAssets(db, OWNER, HOLDER, [10, 11, 12]);
  await stage(store, stageRows(A));
  const h = assetHash(db);
  const before = syncRow(db);
  // The fault matches the tree INSERT's SQL, not the write's name: a swap split over several writes would have committed the DELETE of the old
  // rows before it, and the hash below would differ. One transaction refuses all of it.
  db.failNext({ match: /^WITH RECURSIVE/, code: 'timeout' });
  await assert.rejects(swap(store), { code: 'timeout' });
  assert.equal(assetHash(db), h);
  assert.deepEqual(syncRow(db), before);
  assert.equal(stageCountRaw(db, OWNER), A.length, 'the run clears its stage afterwards; the swap did not');
  const c = stageClear(OWNER, HOLDER);
  await store.write(c.name, c.statements);
  assert.equal(stageCountRaw(db, OWNER), 0);
});

test('stageInsert is INSERT OR IGNORE: a duplicate item id is dropped, so staged count < rows read', async () => {
  const { db, store } = await openFresh();
  const rows = stageRows(A);
  const withDup = [...rows, { ...rows[3]! }, { ...rows[7]!, quantity: 999 }];
  const b = stageInsert(withDup);
  assert.equal(b.name, 'assets.stage.page');
  assert.ok(b.statements.every((s) => /^\s*INSERT OR IGNORE INTO asset_stage/i.test(s.sql)));
  await store.write(b.name, b.statements); // must not throw
  const staged = (await store.all(stageCount(OWNER, RUN, HOLDER))).rows[0]![0];
  assert.equal(staged, rows.length);
  assert.ok(Number(staged) < withDup.length, 'engine compares staged with rowsSeen and fails with conflict');
  const kept = db.raw.prepare('SELECT quantity FROM asset_stage WHERE item_id = ?').get(rows[7]!.item_id) as { quantity: number };
  assert.equal(kept.quantity, rows[7]!.quantity, 'the first copy wins');
});

test('without duplicates the staged count equals the rows read, across pages', async () => {
  const { store } = await openFresh();
  const all = stageRows(generate(1234, 5));
  let read = 0;
  for (let i = 0; i < all.length; i += 400) { const page = all.slice(i, i + 400); read += page.length; await stage(store, page); }
  assert.equal((await store.all(stageCount(OWNER, RUN, HOLDER))).rows[0]![0], read);
  assert.equal(read, 1234);
});

test('stageInsert chunks at 500 rows per statement and binds twelve params per row', () => {
  const rows = stageRows(generate(1234, 6));
  const b = stageInsert(rows);
  assert.equal(b.statements.length, 3);
  assert.deepEqual(b.statements.map((s) => s.params.length), [500 * 12, 500 * 12, 234 * 12]);
  assert.equal(stageInsert([]).statements.length, 0);
});

test('stageCount counts one (owner, run, holder) only', async () => {
  const { store } = await openFresh();
  await stage(store, stageRows(generate(15, 8)));
  await stage(store, stageRows(generate(9, 9), OWNER, HOLDER, RUN + 1));
  await stage(store, stageRows(generate(7, 10), OWNER, 7777));
  const q = stageCount(OWNER, RUN, HOLDER);
  assert.equal(q.name, 'assets.stage.count');
  assert.equal((await store.all(q)).rows[0]![0], 15);
  assert.equal((await store.all(stageCount(OWNER, RUN + 1, HOLDER))).rows[0]![0], 9);
});
