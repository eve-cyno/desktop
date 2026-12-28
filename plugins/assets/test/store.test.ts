import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DbPort } from '../src/ports.js';
import { WRITE_MAX_BYTES, openStore } from '../src/store/store.js';
import { outcomeOfError } from '../src/sync/runners.js';
import { holderRows } from '../src/pages/list-loader.js';
import { generate } from './fixtures/assets.js';
import { OUTCOME, RUN, openFresh, seedSync, stage, stageRows, swap } from './store-util.js';

// The store pages with `keyset` and never truncates; a write is one transaction and is never split.
const Q = { name: 'test.rows', sql: 'SELECT item_id, type_id FROM asset WHERE owner_char_id = ?1 AND holder_id = ?2', params: [9001, 9001] };

async function seeded(n: number) {
  const o = await openFresh();
  seedSync(o.db); // the owner exists (the engine seeds its sync_state rows before any run): the swap writes only for a live owner
  await stage(o.store, stageRows(generate(n, 3)));
  await swap(o.store);
  return o;
}

test('C1: all() follows the keyset cursor: 25 000 rows come back, in key order, none twice', async () => {
  const { store } = await seeded(25_000);
  const r = await store.all({ ...Q, keyset: ['item_id'] });
  assert.equal(r.rows.length, 25_000);
  assert.deepEqual(r.columns, ['item_id', 'type_id']);
  for (let i = 1; i < r.rows.length; i++) assert.ok((r.rows[i]![0] as number) > (r.rows[i - 1]![0] as number));
});

test('C1: pages() yields one page per host answer (10 000 rows at most), 25 000 rows make three', async () => {
  const { store } = await seeded(25_000);
  const sizes: number[] = [];
  for await (const p of store.pages({ ...Q, keyset: ['item_id'] })) sizes.push(p.rows.length);
  assert.deepEqual(sizes, [10_000, 10_000, 5_000]);
  const small: number[] = [];
  for await (const p of store.pages({ ...Q, keyset: ['item_id'], limit: 7_000 })) small.push(p.rows.length);
  assert.deepEqual(small, [7_000, 7_000, 7_000, 4_000]);
});

test('C1: the list loader query pages by item_id and has no ORDER BY of its own', () => {
  const q = holderRows(9001, 9001);
  assert.deepEqual(q.keyset, ['item_id']);
  assert.ok(!/ORDER BY/i.test(q.sql));
});

test('C1 regression: a query with no keyset that passes one page throws instead of ending on the first page (the host answers more: true, cursor: null)', async () => {
  const { store } = await seeded(10_001);
  await assert.rejects(store.all(Q), (e: Error & { code?: string }) => e.code === 'internal' && /test\.rows/.test(e.message) && /keyset/.test(e.message));
  await assert.rejects(async () => { for await (const p of store.pages(Q)) assert.ok(p.rows.length > 0); }, /keyset/);
  // under one page the same query is fine
  const { store: small } = await seeded(9_999);
  assert.equal((await small.all(Q)).rows.length, 9_999);
});

test('C1 regression on a bare port: more: true with cursor: null throws before the page is handed out; more: false ends the loop', async () => {
  const port = (more: boolean): DbPort => ({
    migrate: async () => ({ ran: true, from: 0, to: 1 }), write: async () => ({ changes: [] }), usage: async () => ({ bytes: 0, quotaBytes: 1 }),
    query: async () => ({ columns: ['a'], rows: [[1]], more, cursor: null }),
  });
  const cut = await openStore(port(true));
  const seen: number[] = [];
  await assert.rejects(async () => { for await (const p of cut.pages({ name: 'x', sql: 'SELECT 1', params: [] })) seen.push(p.rows.length); }, { code: 'internal' });
  assert.deepEqual(seen, [], 'the truncated page is not delivered');
  const whole = await openStore(port(false));
  assert.deepEqual((await whole.all({ name: 'x', sql: 'SELECT 1', params: [] })).rows, [[1]]);
});

test('M2 #25: more: true with cursor: null throws on the first answer; the loop never asks again (a sixth call fails the test)', async () => {
  let calls = 0;
  const port: DbPort = {
    migrate: async () => ({ ran: true, from: 0, to: 1 }), write: async () => ({ changes: [] }), usage: async () => ({ bytes: 0, quotaBytes: 1 }),
    query: async () => {
      if (++calls > 5) throw new Error(`store looped: ${calls} db.query calls after more: true with no cursor`);
      return { columns: ['a'], rows: [[1]], more: true, cursor: null };
    },
  };
  const store = await openStore(port);
  const before = calls;
  await assert.rejects(store.all({ name: 'x', sql: 'SELECT 1', params: [] }), { code: 'internal' });
  assert.ok(calls - before <= 1, `${calls - before} db.query calls`);
});

test('write(): one batch is one db.write (no split, INV1/INV11); over the limit it throws too_large and sends nothing', async () => {
  const { db, store } = await openFresh();
  const before = db.writes.length;
  const stmt = (n: number) => ({ sql: 'INSERT INTO ui_state (key, value) VALUES (?1, ?2)', params: [`k${n}`, 'x'.repeat(10_000)] });
  const ok = Array.from({ length: 140 }, (_, i) => stmt(i)); // about 1.4 MB
  const changes = await store.write('test.big', ok);
  assert.equal(changes.length, 140);
  assert.equal(db.writes.length, before + 1, 'one transaction');
  const over = Array.from({ length: 160 }, (_, i) => stmt(1000 + i)); // about 1.6 MB
  await assert.rejects(store.write('test.over', over), (e: Error & { code?: string }) => e.code === 'too_large' && /test\.over/.test(e.message));
  assert.equal(db.writes.length, before + 1, 'nothing reached the host');
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM ui_state').get() as { n: number }).n, 140);
  assert.ok(WRITE_MAX_BYTES <= 2 * 1024 * 1024);
});

test('write() of nothing resolves to no changes without a call', async () => {
  const { db, store } = await openFresh();
  const before = db.writes.length;
  assert.deepEqual(await store.write('test.none', []), []);
  assert.equal(db.writes.length, before);
});

test('the real guard accepts every statement of the swap, the stage and the start-up (one statement per entry, INDEXED BY, CROSS JOIN, WITH RECURSIVE)', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  await stage(store, stageRows(generate(2_000, 5)));
  await swap(store, 9001, 9001, RUN, OUTCOME);
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM asset').get() as { n: number }).n, 2_000);
});

// ---- the store marks what it throws, and outcomeOfError carries the store's code (storeCode), not the raw one --------------------------
test('R3: an error the store threw reaches outcomeOfError with its store code: a host call-limit refusal is `busy`, an error without a code `internal`; an error from elsewhere carries none', async () => {
  const { db, store } = await openFresh();
  const write = (): Promise<unknown> => store.write('stub.write', [{ sql: 'DELETE FROM meta WHERE key = ?1', params: ['none'] }]).then(() => null, (e: unknown) => e);
  db.failNext({ match: 'stub.write', code: 'rate_limited' });
  const limited = await write();
  assert.deepEqual(outcomeOfError(limited), { kind: 'reject', code: 'rate_limited', message: 'injected fault', store: 'busy' });
  // a db port that rejects with a plain error (no code): the store's code is `internal` (openStore's start-up write is the first write it sends)
  const plain = { migrate: db.migrate.bind(db), query: db.query.bind(db), write: async () => { throw new Error('boom'); } } as unknown as DbPort;
  const bare = await openStore(plain).then(() => null, (e: unknown) => e);
  assert.deepEqual(outcomeOfError(bare), { kind: 'reject', code: 'internal', message: 'boom', store: 'internal' });
  assert.deepEqual(outcomeOfError(Object.assign(new Error('nope'), { code: 'bad_params' })), { kind: 'reject', code: 'bad_params', message: 'nope' }, 'not from a store: no store code');
});
