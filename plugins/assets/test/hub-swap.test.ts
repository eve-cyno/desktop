import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openFresh } from './store-util.js';
import { hubStageBatches, replaceHubTable, type HubBook, type HubPriceRow } from '../src/store/queries.js';
import { WRITE_MAX_BYTES } from '../src/store/store.js';

// The hub table replaces hub_book and hub_price in ONE write (stage first, as the price book does), and a failure leaves the old rows.
const book = (v: string): HubBook => ({ version: v, builtAt: 100, nextBuildAt: 200, fetchedAt: 150 });
const rows = (n: number, tag: number): HubPriceRow[] =>
  Array.from({ length: n }, (_, i) => ({ hub: ['jita', 'amarr', 'dodixie', 'rens', 'hek'][i % 5]!, typeId: 1000 + Math.floor(i / 5), sell: tag + i, buy: i % 3 === 0 ? null : tag - i, sellVolume: i, buyVolume: 2 * i, asOf: 90 }));
const n = (db: { raw: { prepare(s: string): { get(): unknown } } }, t: string) => (db.raw.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;

test('replaceHubTable replaces both tables, swaps in one write, leaves the stage empty', async () => {
  const { db, store } = await openFresh();
  await replaceHubTable(store, book('a'), rows(50, 10));
  assert.equal(n(db, 'hub_price'), 50);
  const writes: string[] = [];
  const orig = store.write.bind(store);
  store.write = async (name, st) => { writes.push(name); return orig(name, st); };
  await replaceHubTable(store, book('b'), rows(20, 500));
  assert.deepEqual(writes, ['hub.stage', 'hub.replace'], 'one swap write');
  assert.equal(n(db, 'hub_price'), 20);
  assert.equal(n(db, 'hub_book'), 1);
  assert.equal(n(db, 'hub_stage'), 0);
  assert.deepEqual({ ...(db.raw.prepare('SELECT * FROM hub_book').get() as object) }, { id: 1, version: 'b', built_at: 100, next_build_at: 200, fetched_at: 150 });
  assert.deepEqual({ ...(db.raw.prepare("SELECT sell, buy FROM hub_price WHERE hub = 'jita' AND type_id = 1000").get() as object) }, { sell: 500, buy: null });
});

test('a failed swap write leaves the old hub_book and hub_price rows', async () => {
  const { db, store } = await openFresh();
  await replaceHubTable(store, book('old'), rows(30, 10));
  db.failNext({ match: 'hub.replace', code: 'internal' });
  await assert.rejects(replaceHubTable(store, book('new'), rows(40, 900)), { code: 'internal' });
  assert.equal(n(db, 'hub_price'), 30);
  assert.equal((db.raw.prepare('SELECT version FROM hub_book').get() as { version: string }).version, 'old');
  assert.equal((db.raw.prepare("SELECT sell FROM hub_price WHERE hub = 'jita' AND type_id = 1000").get() as { sell: number }).sell, 10);
  // the next run clears the leftover stage and succeeds
  await replaceHubTable(store, book('new'), rows(40, 900));
  assert.equal(n(db, 'hub_price'), 40);
  assert.equal(n(db, 'hub_stage'), 0);
});

test('a failed stage write leaves the old rows too', async () => {
  const { db, store } = await openFresh();
  await replaceHubTable(store, book('old'), rows(30, 10));
  db.failNext({ match: 'hub.stage', code: 'internal' });
  await assert.rejects(replaceHubTable(store, book('new'), rows(40, 900)), { code: 'internal' });
  assert.equal(n(db, 'hub_price'), 30);
  assert.equal((db.raw.prepare('SELECT version FROM hub_book').get() as { version: string }).version, 'old');
});

test('100 000 rows: every stage write stays under the store cap and the swap takes them all', async () => {
  const { db, store } = await openFresh();
  const r = rows(100_000, 1);
  const batches = hubStageBatches(r);
  assert.ok(batches.length > 1);
  for (const b of batches) assert.ok(b.statements.reduce((s, x) => s + x.sql.length + JSON.stringify(x.params).length, 0) <= WRITE_MAX_BYTES);
  await replaceHubTable(store, book('big'), r);
  assert.equal(n(db, 'hub_price'), 100_000);
  assert.equal(n(db, 'hub_stage'), 0);
});

test('an empty row list throws and leaves the old rows and the book', async () => {
  const { db, store } = await openFresh();
  await replaceHubTable(store, book('old'), rows(30, 10));
  await assert.rejects(replaceHubTable(store, book('new'), []), /no rows/);
  assert.equal(n(db, 'hub_price'), 30);
  assert.equal((db.raw.prepare('SELECT version FROM hub_book').get() as { version: string }).version, 'old');
});
