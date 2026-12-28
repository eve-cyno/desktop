// The order history runner: paged upsert with ESI's final state, history wins, incomplete after a
// failed page, scope_missing for this kind only, no rows for an owner without a sync_state row. Fake ESI and the real store engine; virtual time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent } from '../src/sync/events.js';
import type { Runner } from '../src/sync/runners.js';
import { jobsRunner } from '../src/sync/market-run.js';
import { ordersHistoryPath, ordersHistoryRunner } from '../src/sync/orders-history-run.js';
import { ordersHistoryUpserts, type OrderHistoryRec } from '../src/store/queries-market.js';
import { TIMER_S } from '../src/logic/scheduler.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_JOBS, SCOPE_ORDERS, type EsiOrderHistory } from './fakes/esi.js';
import { NOW, orderRow } from './fixtures/business.js';
import { ordersHistoryFixture } from './fixtures/m2.js';
import { pressStart } from './helpers/rig.js';

const A = 9001;
const MIN = 60_000;
const HIST = /\/orders\/history$/;

interface Call { at: number; path: string; query: Record<string, string | number | boolean> | undefined }
interface Rig { h: FakeHost; engine: Engine; events: EngineEvent[]; calls: Call[] }
async function rig(o: { runners?: Runner[]; scopes?: string[]; history?: Record<number, EsiOrderHistory[]> } = {}): Promise<Rig> {
  const h = fakeHost({ start: NOW, characters: [{ id: A, name: 'Alpha' }], esi: { orderHistory: o.history ?? ordersHistoryFixture() } });
  h.esi.account(A, { scopes: o.scopes ?? [SCOPE_ORDERS], business: {} });
  const store = await openStore(h.db);
  await pressStart(h);
  const calls: Call[] = [];
  const esi: EsiPort = {
    get: p => { calls.push({ at: h.clock.now(), path: p.path, query: p.query }); return h.esi.get(p); },
    lookup: p => h.esi.lookup(p),
  };
  const engine = new Engine({ store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: o.runners ?? [ordersHistoryRunner] });
  const events: EngineEvent[] = [];
  engine.events.on(e => events.push(e));
  return { h, engine, events, calls };
}
async function advance(r: Rig, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000);
}
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map(x => ({ ...x }));
const count = (r: Rig, where = '1'): number => Number(all(r, `SELECT count(*) AS n FROM market_order WHERE ${where}`)[0]!.n);
const stateOf = (r: Rig, kind: string) => {
  const x = all(r, `SELECT * FROM sync_state WHERE owner_char_id = ${A} AND kind = '${kind}'`)[0];
  assert.ok(x, `sync_state ${kind}`);
  return x as { state: string; next_due_at: number; last_try_at: number | null; fails: number; error_code: string | null; error_note: string | null; pages: number | null };
};
const reads = (r: Rig, from = 0): Call[] => r.calls.filter(x => x.at >= from && HIST.test(x.path));

function seedOrder(r: Rig, id: number, state: string, firstSeen: number, price: number): void {
  r.h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total,
    min_volume, order_range, duration, issued_at, escrow, state, first_seen_at, last_seen_at, is_corporation) VALUES (?1, ?1, ?2, 1, 1, 1, ?3, 0, 5, 10, NULL, NULL, 90, 1, NULL, ?4, ?5, ?5, 0)`)
    .run(A, id, price, state, firstSeen);
}

test('ordersHistoryPath has no trailing slash; the runner is orders_history, 3600 s, per character', () => {
  assert.equal(ordersHistoryPath(A), `/characters/${A}/orders/history`);
  assert.equal(ordersHistoryRunner.kind, 'orders_history');
  assert.equal(ordersHistoryRunner.timerS, 3600);
  assert.equal(ordersHistoryRunner.scope, 'character');
  assert.equal(ordersHistoryRunner.subjectOf(A), A);
  assert.equal(TIMER_S.orders_history, 3600);
});

test('3 pages are upserted: final states come from ESI and is_corporation is kept', async () => {
  const r = await rig();
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(reads(r).map(x => x.query?.page), [1, 2, 3]);
  assert.equal(count(r), 120);
  assert.equal(count(r, "state = 'cancelled'"), 30);
  assert.equal(count(r, "state = 'expired'"), 90);
  assert.equal(count(r, 'is_corporation = 1'), 12);
  const o = all(r, 'SELECT * FROM market_order WHERE order_id = 7003')[0]!; // index 2: cancelled, price 112, volume_remain 4
  assert.equal(o.state, 'cancelled');
  assert.equal(o.price, 112);
  assert.equal(o.holder_id, A);
  assert.equal(o.first_seen_at, o.last_seen_at);
  const st = stateOf(r, 'orders_history');
  assert.equal(st.state, 'ok');
  assert.equal(st.pages, 3);
  r.engine.stop();
});

test('page 2 fails: page 1 stays, the state is incomplete, the next run reads every page', async () => {
  const r = await rig();
  r.h.esi.fault({ path: HIST, page: 2, times: 1 }, { status: 503 });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(count(r), 50, 'page 1 stays');
  let st = stateOf(r, 'orders_history');
  assert.equal(st.state, 'incomplete');
  assert.equal(st.error_code, '503');
  assert.equal(st.error_note, 'page 2 of 3');
  assert.equal(st.fails, 1);
  const end = r.events.filter((e): e is Extract<EngineEvent, { type: 'run-end' }> => e.type === 'run-end').at(-1)!;
  assert.equal(end.incomplete, true);
  const t1 = r.h.clock.now();
  await advance(r, 2 * MIN);
  assert.deepEqual(reads(r, t1).map(x => x.query?.page), [1, 2, 3]);
  assert.equal(count(r), 120);
  st = stateOf(r, 'orders_history');
  assert.equal(st.state, 'ok');
  assert.equal(st.fails, 0);
  r.engine.stop();
});

test('an open row that history lists becomes cancelled with history\'s fields; a gone row never in history stays gone; first_seen_at is kept', async () => {
  const r = await rig();
  seedOrder(r, 7003, 'open', 1000, 999);   // history: cancelled, price 112
  seedOrder(r, 5555, 'gone', 1000, 50);    // never in history
  seedOrder(r, 7001, 'expired', 1000, 1);  // history says expired with its own price: history wins
  await r.engine.start();
  await advance(r, 10_000);
  const rows = all(r, 'SELECT order_id, state, price, first_seen_at, last_seen_at FROM market_order WHERE order_id IN (7001, 7003, 5555) ORDER BY order_id');
  const [a, b, c] = rows as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
  assert.equal(a.order_id, 5555);
  assert.equal(a.state, 'gone');
  assert.equal(a.last_seen_at, 1000, 'untouched');
  assert.equal(b.order_id, 7001);
  assert.equal(b.state, 'expired');
  assert.equal(b.price, 110);
  assert.equal(b.first_seen_at, 1000);
  assert.ok(Number(b.last_seen_at) > 1000);
  assert.equal(c.order_id, 7003);
  assert.equal(c.state, 'cancelled');
  assert.equal(c.price, 112);
  assert.equal(c.first_seen_at, 1000);
  assert.ok(Number(c.last_seen_at) >= NOW);
  r.engine.stop();
});

test('page 2 answers 404: the read ends there, page 1 stays and the state is ok', async () => {
  const r = await rig();
  r.h.esi.fault({ path: HIST, page: 2, times: 1 }, { status: 404 });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(reads(r).map(x => x.query?.page), [1, 2]);
  assert.equal(count(r), 50, 'page 1 kept');
  const st = stateOf(r, 'orders_history');
  assert.equal(st.state, 'ok');
  assert.equal(st.error_code, null);
  r.engine.stop();
});

test('history overwrites is_corporation of an existing row (on conflict)', async () => {
  const r = await rig();
  seedOrder(r, 7010, 'open', 1000, 1); // history: i = 9, is_corporation true; the seeded row says personal
  assert.equal(count(r, 'order_id = 7010 AND is_corporation = 0'), 1);
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(count(r, 'order_id = 7010 AND is_corporation = 1'), 1);
  assert.equal(count(r, 'order_id = 7010'), 1);
  r.engine.stop();
});

test('last_seen_at never goes backwards', async () => {
  const r = await rig();
  seedOrder(r, 7003, 'open', 1000, 9);
  r.h.db.raw.prepare('UPDATE market_order SET last_seen_at = ?1 WHERE order_id = 7003').run(NOW * 2);
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(all(r, 'SELECT last_seen_at FROM market_order WHERE order_id = 7003')[0]!.last_seen_at, NOW * 2);
  r.engine.stop();
});

test('a missing scope gives scope_missing for this kind only', async () => {
  const r = await rig({ runners: [ordersHistoryRunner, jobsRunner], scopes: [SCOPE_JOBS] });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(stateOf(r, 'orders_history').state, 'scope_missing');
  assert.equal(stateOf(r, 'jobs').state, 'ok');
  assert.equal(count(r), 0);
  r.engine.stop();
});

test('an owner without a sync_state row gets no rows', async () => {
  const h = fakeHost({ start: NOW, characters: [{ id: A, name: 'Alpha' }] });
  const store = await openStore(h.db);
  const rec: OrderHistoryRec = {
    orderId: 1, typeId: 34, locationId: 60003760, regionId: 10000002, price: 5, isBuy: false, volumeRemain: 0, volumeTotal: 1, minVolume: null, range: null,
    duration: 90, issuedAt: NOW, escrow: null, isCorporation: false, state: 'expired',
  };
  for (const b of ordersHistoryUpserts(A, [rec], NOW)) await store.write(b.name, b.statements);
  assert.equal(Number((h.db.raw.prepare('SELECT count(*) AS n FROM market_order').get() as { n: number }).n), 0);
  h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) VALUES (?1, 'orders_history', ?1, 'never', 0)").run(A);
  for (const b of ordersHistoryUpserts(A, [rec], NOW)) await store.write(b.name, b.statements);
  assert.equal(Number((h.db.raw.prepare('SELECT count(*) AS n FROM market_order').get() as { n: number }).n), 1);
});

test('a row without a boolean is_corporation is skipped, the rest is applied, the run ends ok with a note', async () => {
  const rows: EsiOrderHistory[] = [
    { ...orderRow(1), state: 'expired' },
    { ...orderRow(2), state: 'cancelled', is_corporation: undefined } as unknown as EsiOrderHistory,
  ];
  const r = await rig({ history: { [A]: rows } });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(all(r, 'SELECT order_id FROM market_order').map(x => x.order_id), [1]);
  const st = stateOf(r, 'orders_history');
  assert.equal(st.state, 'ok');
  assert.equal(st.error_note, 'skipped 1 of 2');
  r.engine.stop();
});
