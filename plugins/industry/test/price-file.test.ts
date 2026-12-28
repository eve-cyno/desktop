// The price cache over the public order-book file: which books come from it, when a newer one is taken, and what is still read from ESI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams } from '@eve-cyno/plugin-api';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { FakeData, JITA_REGION, JITA_STATION, OrdersBook, codedError, depthFile, hubTable, order } from './fakes/data.js';
import type { Order } from './fakes/data.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { ESTIMATE_WAIT_MS, PriceCache, freshUntil } from '../src/prices/cache.js';
import { toPriceEntry } from '../src/prices/entry.js';

const CHAR = 90000001;
const NOW = Date.parse('2026-12-27T12:10:00Z');
const MIN = 60_000;
const JITA = { region: JITA_REGION, station: JITA_STATION };
const PERIMETER = { region: JITA_REGION, station: 60000001 };
const AMARR = { region: 10000043, station: 60008494 };
const IDS = [34, 35, 36, 37];
/** ESI's price of a type is 10 more than the file's, so the source of a book shows. */
const fileOrders = (ids: readonly number[], plus = 0): Order[] => ids.flatMap((t) => [
  order({ order_id: t * 10, type_id: t, price: t + plus, volume_remain: 100 }), order({ order_id: t * 10 + 1, type_id: t, price: t - 1 + plus, volume_remain: 7, is_buy_order: true })]);

function rig(o: { ids?: readonly number[]; latencyMs?: number; asOf?: number; depth?: unknown } = {}) {
  const clock = new FakeClock(NOW);
  const broker = new FakeBroker(clock, o.latencyMs ?? 100, { orderShare: true });
  const book = new OrdersBook(clock, broker);
  const ids = o.ids ?? IDS;
  for (const region of [JITA_REGION, AMARR.region]) for (const t of ids) book.set(t, [[...fileOrders([t], 10), ...fileOrders([t], 20).map((x) => ({ ...x, order_id: x.order_id + 5, location_id: PERIMETER.station })),
    ...fileOrders([t], 30).map((x) => ({ ...x, order_id: x.order_id + 7, location_id: AMARR.station }))]], region);
  const gw = new EsiGateway({ esi: book.port(), clock, timer: clock, orderShare: true });
  const data = new FakeData(clock, hubTable(Object.fromEntries(ids.map((t) => [t, t - 0.5]))));
  data.depth = 'depth' in o ? o.depth : depthFile(fileOrders(ids), { asOf: o.asOf ?? NOW - 5 * MIN });
  const cache = new PriceCache({ gateway: gw, data, clock, timer: clock, characterId: CHAR });
  const events: number[][] = [];
  cache.on((t) => events.push([...t]));
  /** The lowest sell held for a type, in ISK. */
  const sell = (t: number): number | undefined => { const d = cache.cell(t)?.depth; return d?.ladder[0] === undefined ? undefined : Number(d.ladder[0].price) / 100; };
  const at = (m: { region: number; station: number }, t: number): number | undefined => { const d = cache.marketCell(m, t)?.depth; return d?.ladder[0] === undefined ? undefined : Number(d.ladder[0].price) / 100; };
  const done = async (p: Promise<unknown>, ms = 60_000): Promise<void> => { let over = false; void p.then(() => { over = true; }); for (let i = 0; i < ms / 100 && !over; i++) await clock.advance(100); assert.ok(over, 'the request ended'); };
  return { clock, broker, book, gw, data, cache, events, sell, at, done, ids };
}
/** Ends without the clock moving. */
async function now(p: Promise<unknown>): Promise<void> { let over = false; void p.then(() => { over = true; }); for (let i = 0; i < 10 && !over; i++) await settle(); assert.ok(over, 'the request ended at once'); }
const newer = { newer: true } as const;

test('the books of the hub come from the file: one read of it, no order call, every type ready to be priced', async () => {
  const r = rig();
  await now(r.cache.request(IDS));
  assert.equal(r.broker.calls.length, 0);
  assert.equal(r.data.depthCalls, 1);
  for (const t of IDS) {
    const c = r.cache.cell(t)!;
    assert.deepEqual([c.state, c.pending, r.sell(t)], ['depth', false, t]);
    assert.equal(c.depth!.fetchedAt, new Date(NOW - 5 * MIN).toISOString());
    assert.equal(toPriceEntry(c, NOW)?.source, 'depth');
  }
  assert.deepEqual(r.cache.settledCount(IDS), { n: 4, m: 4 });
  assert.equal(r.clock.pending(), 0, 'no timer is left');
});

test('requestQuick and a market at the hub station read the file too; another station of the region reads ESI', async () => {
  const r = rig();
  await now(r.cache.requestQuick(IDS));
  await now(r.cache.requestMarket(JITA, IDS));
  assert.equal(r.broker.calls.length, 0);
  assert.deepEqual(IDS.map((t) => r.at(JITA, t)), IDS);
  await r.done(r.cache.requestMarket(PERIMETER, IDS));
  assert.equal(r.broker.calls.length, 4);
  assert.deepEqual(IDS.map((t) => r.at(PERIMETER, t)), IDS.map((t) => t + 20));
  assert.equal(r.data.depthCalls, 1);
});

test('a type with no order in the file has no price and is not asked; a type the file leaves out is read from ESI', async () => {
  const r = rig({ depth: depthFile(fileOrders([34, 35]), { asOf: NOW - MIN, skip: [36] }) });
  await r.done(r.cache.request([34, 36, 37]));
  assert.deepEqual(r.broker.calls.map((x) => x.query?.type_id), [36]);
  assert.equal(r.sell(36), 46);
  const c = r.cache.cell(37)!;
  assert.deepEqual([c.state, c.depthReason, toPriceEntry(c, NOW)], ['depth', 'no_sell_orders', null]);
});

for (const [name, set] of [
  ['an older host', (d: FakeData) => { d.depth = undefined; }],
  ['404', (d: FakeData) => { d.depthReject = codedError('not_found'); }],
  ['a damaged file', (d: FakeData) => { d.depth = '{"format":'; }],
  ['a file 31 minutes old', (d: FakeData) => { d.depth = depthFile(fileOrders(IDS), { asOf: NOW - 31 * MIN }); }],
  ['a file 6 minutes ahead', (d: FakeData) => { d.depth = depthFile(fileOrders(IDS), { asOf: NOW + 6 * MIN }); }],
] as const) test(`${name}: every type is read from ESI, once, without a wait`, async () => {
  const r = rig();
  set(r.data);
  const p = r.cache.request(IDS);
  await settle();
  assert.equal(r.broker.calls.length, 4, 'asked at once');
  await r.done(p);
  assert.deepEqual(IDS.map(r.sell), IDS.map((t) => t + 10));
  assert.equal(r.broker.calls.length, 4);
});

test('the file and the estimate share one wait of 3 s, then ESI is read; a file that never answers holds nothing more, not the next request either', async () => {
  const r = rig();
  r.data.depthDelayMs = Infinity;
  const p = r.cache.request([34]);
  await r.clock.advance(ESTIMATE_WAIT_MS - 1);
  assert.equal(r.broker.calls.length, 0);
  assert.equal(r.cache.cell(34)!.pending, true, 'its book is being read');
  await r.clock.advance(1);
  assert.equal(r.broker.calls.length, 1);
  await r.done(p);
  assert.equal(r.sell(34), 44);
  const q = r.cache.request([35]), m = r.cache.requestMarket(JITA, [36]);
  await r.clock.advance(1);
  assert.equal(r.broker.calls.length, 3, 'the same read of the file is not waited for again');
  await r.done(Promise.all([q, m]));
});

test('a request in the middle of the wait waits only for the rest of it', async () => {
  const r = rig();
  r.data.depthDelayMs = Infinity;
  void r.cache.request([34]);
  await r.clock.advance(2_000);
  void r.cache.requestMarket(JITA, [35]);
  await r.clock.advance(999);
  assert.equal(r.broker.calls.length, 0);
  await r.clock.advance(1);
  assert.equal(r.broker.calls.length, 2);
});

test('a file after 3 s: the waiting calls it covers are withdrawn, those out finish, and every type has a book', async () => {
  const ids = Array.from({ length: 170 }, (_, i) => 100 + i);
  const r = rig({ ids, latencyMs: 1_000 });
  r.data.depthDelayMs = 5_000;
  const p = r.cache.request(ids);
  await r.clock.advance(4_999);
  const out = r.broker.calls.length;
  assert.ok(out >= 4 && out < 20, `${out} calls went out`);
  const landed = ids.filter((t) => r.sell(t) === t + 10).length;
  assert.ok(landed > 0);
  await r.clock.advance(1);
  await now(p);
  assert.equal(r.gw.waiting(), 0, 'nothing waits any more');
  await r.clock.advance(60_000);
  assert.equal(r.broker.calls.length, out, 'no further call');
  assert.equal(ids.filter((t) => r.sell(t) === t + 10).length, landed, 'a book read before the file is kept');
  assert.equal(ids.filter((t) => r.sell(t) === t).length, 170 - landed);
  assert.ok(ids.every((t) => { const c = r.cache.cell(t)!; return !c.pending && c.error === undefined && c.state === 'depth'; }));
});

test('a read shared by two stations is withdrawn only when the file serves both', async () => {
  const r = rig({ ids: Array.from({ length: 12 }, (_, i) => 100 + i), latencyMs: 2_000 });
  r.data.depthDelayMs = 4_000;
  const a = r.cache.request(r.ids);
  const b = r.cache.requestMarket(PERIMETER, [110, 111]);
  await r.done(Promise.all([a, b]));
  assert.deepEqual([r.at(PERIMETER, 110), r.at(PERIMETER, 111)], [130, 131]);
  assert.deepEqual([r.sell(109), r.cache.cell(109)!.pending], [109, false]);
  // the calls: Perimeter's two at once, then the hub's until the file came; the rest of the hub's never
  const asked = new Set(r.broker.calls.map((x) => x.query?.type_id));
  assert.ok(asked.has(110) && asked.has(111) && !asked.has(109), [...asked].join());
  // the other order: the shared read is still waiting when the file lands
  const s = rig({ ids: Array.from({ length: 12 }, (_, i) => 100 + i), latencyMs: 2_000 });
  s.data.depthDelayMs = 4_000;
  const c = s.cache.request(s.ids);
  await s.clock.advance(3_500);
  const d = s.cache.requestMarket(PERIMETER, [111]);
  await s.clock.advance(600);
  assert.deepEqual([s.sell(111), s.at(PERIMETER, 111)], [111, undefined], 'the hub has the file, the station still waits');
  await s.done(Promise.all([c, d]));
  assert.equal(s.at(PERIMETER, 111), 131);
  assert.ok(!s.broker.calls.some((x) => x.query?.type_id === 110));
});

test('a call withdrawn is no failure: a station asked right after reads the type anew', async () => {
  const r = rig({ ids: Array.from({ length: 12 }, (_, i) => 100 + i), latencyMs: 2_000 });
  r.data.depthDelayMs = 4_000;
  const p = r.cache.request(r.ids);
  await r.clock.advance(4_000);
  await r.done(Promise.all([p, r.cache.requestMarket(PERIMETER, [111])]));
  assert.deepEqual([r.at(PERIMETER, 111), r.cache.marketCell(PERIMETER, 111)!.error], [131, undefined]);
});

test('a call that is out when the file lands and then fails leaves the file\'s book and no error', async () => {
  const r = rig({ latencyMs: 3_000 });
  r.data.depthDelayMs = 4_000;
  for (const t of IDS) r.book.status.set(t, 504);
  void r.cache.request(IDS);
  await r.clock.advance(20_000);
  for (const t of IDS) assert.deepEqual([r.sell(t), r.cache.cell(t)!.error, r.cache.cell(t)!.pending], [t, undefined, false]);
});

test('a newer file is taken only when it is asked for; without that the held book stays until its own time', async () => {
  const r = rig();
  await now(r.cache.request(IDS));
  await now(r.cache.requestMarket(JITA, IDS));
  await r.clock.advance(12 * MIN); // the file says a new one is due 15 minutes after the first
  r.data.depth = depthFile(fileOrders(IDS, 1), { asOf: NOW + 11 * MIN });
  await now(r.cache.request(IDS)); await now(r.cache.requestQuick(IDS)); await now(r.cache.requestMarket(JITA, IDS));
  assert.deepEqual(IDS.map(r.sell), IDS);
  assert.equal(r.data.depthCalls, 1);
  await now(r.cache.request(IDS, newer));
  assert.deepEqual(IDS.map(r.sell), IDS.map((t) => t + 1));
  assert.deepEqual(IDS.map((t) => r.at(JITA, t)), IDS, 'each request changes only what it asks for');
  await now(r.cache.requestMarket(JITA, IDS, newer));
  assert.deepEqual(IDS.map((t) => r.at(JITA, t)), IDS.map((t) => t + 1));
  assert.equal(r.broker.calls.length, 0);
});

test('requestQuick takes a newer file when asked; one that comes after the 3 s leaves the held books as they are', async () => {
  const r = rig();
  await now(r.cache.request(IDS));
  await r.clock.advance(12 * MIN);
  r.data.depth = depthFile(fileOrders(IDS, 1), { asOf: NOW + 11 * MIN });
  r.data.depthDelayMs = 4_000;
  await r.done(r.cache.requestQuick(IDS, newer));
  await r.clock.advance(10_000);
  assert.deepEqual(IDS.map(r.sell), IDS, 'late');
  await now(r.cache.requestQuick(IDS, newer));
  assert.deepEqual(IDS.map(r.sell), IDS.map((t) => t + 1));
  assert.equal(r.broker.calls.length, 0);
});

test('a file never replaces a book read later than its asOf, held or past its age', async () => {
  const q = rig({ depth: '{"format":' });
  await q.done(q.cache.request(IDS));
  q.data.depth = depthFile(fileOrders(IDS), { asOf: NOW - 5 * MIN });
  await q.clock.advance(2 * MIN);
  await now(q.cache.request(IDS, newer));
  assert.deepEqual(IDS.map(q.sell), IDS.map((t) => t + 10), 'the file is older than the books');
  const calls = q.broker.calls.length;
  await q.clock.advance(15 * MIN); // past the age of an ESI book; the file (asOf 12:05) is still good until 12:35
  const p = q.cache.request(IDS);
  await q.done(p);
  assert.equal(q.broker.calls.length, calls + 4, 'the books are read again, not replaced by an older one');
});

test('a book from the file is used for 30 minutes from its asOf', async () => {
  const r = rig();
  await now(r.cache.request(IDS));
  assert.equal(freshUntil(r.cache.cell(34)!.depth!), NOW + 25 * MIN);
  await r.clock.advance(25 * MIN - 1);
  assert.equal(r.cache.cell(34)!.state, 'depth');
  await r.clock.advance(1);
  assert.notEqual(r.cache.cell(34)!.state, 'depth');
  await r.done(r.cache.request(IDS));
  assert.equal(r.broker.calls.length, 4, 'the held file is too old: ESI');
});

test('a request that asks for nothing newer takes the next file once the held one is past its 30 minutes, not before and not ahead of its next build', async () => {
  const r = rig({ depth: depthFile(fileOrders(IDS), { asOf: NOW - 5 * MIN, nextBuildAt: NOW + 40 * MIN }) });
  await now(r.cache.request(IDS));
  r.data.depth = depthFile(fileOrders(IDS, 1), { asOf: NOW + 10 * MIN });
  await r.clock.advance(24 * MIN);
  await now(r.cache.request([...IDS, 38]));
  assert.equal(r.data.depthCalls, 1, 'the held file is still good');
  await r.clock.advance(2 * MIN);
  await r.done(r.cache.request([34]));
  assert.deepEqual([r.data.depthCalls, r.broker.calls.length], [1, 1], 'no newer one can be there yet: ESI');
  r.data.depth = depthFile(fileOrders(IDS, 2), { asOf: NOW + 55 * MIN });
  await r.clock.advance(34 * MIN); // an hour after the first plan
  await now(r.cache.request(IDS));
  assert.deepEqual([r.data.depthCalls, r.broker.calls.length], [2, 1], 'one read of the file, no order call');
  assert.deepEqual(IDS.map(r.sell), IDS.map((t) => t + 2));
});

test('a server that has stopped building is asked once a minute for the next file, and ESI is read meanwhile', async () => {
  const r = rig();
  await now(r.cache.request(IDS));
  await r.clock.advance(60 * MIN);
  await r.done(r.cache.request([34]));
  await r.done(r.cache.request([35]));
  assert.deepEqual([r.data.depthCalls, r.broker.calls.length], [2, 2]);
  await r.clock.advance(MIN);
  r.data.depth = depthFile(fileOrders(IDS, 1), { asOf: NOW + 60 * MIN });
  await now(r.cache.request([36]));
  assert.deepEqual([r.data.depthCalls, r.broker.calls.length, r.sell(36)], [3, 2, 37]);
});

test('a held region read later than the file serves the hub, with no call', async () => {
  const r = rig();
  await r.done(r.cache.requestMarket(PERIMETER, [34]));
  await now(r.cache.request([34]));
  assert.equal(r.broker.calls.length, 1);
  assert.equal(r.sell(34), 44);
});

test('a type that failed or was too large before is served by a file that comes later', async () => {
  const r = rig({ depth: '{"format":' });
  r.book.status.set(34, 500); r.book.pagesOverride.set(35, 11);
  await r.done(r.cache.request([34, 35]));
  assert.deepEqual([r.cache.cell(34)!.state, r.cache.cell(35)!.depthReason], ['failed', 'depth_too_large']);
  r.data.depth = depthFile(fileOrders(IDS), { asOf: NOW - MIN });
  await r.done(r.cache.request([34, 35], newer));
  for (const t of [34, 35]) { const c = r.cache.cell(t)!; assert.deepEqual([r.sell(t), c.error, c.depthReason, c.state], [t, undefined, undefined, 'depth']); }
});

test('a change of hub mixes nothing: a file that lands after it fills no cell of the other hub, and each hub reads its own section', async () => {
  const both = [...fileOrders(IDS), ...fileOrders(IDS, 50).map((x) => ({ ...x, order_id: x.order_id + 9, location_id: AMARR.station }))];
  const r = rig({ depth: depthFile(both, { asOf: NOW - MIN, hubs: ['jita', 'amarr'] }) });
  r.data.depthDelayMs = 1_000;
  const p = r.cache.request(IDS);
  await r.clock.advance(500);
  r.cache.useHub('amarr');
  const q = r.cache.request(IDS);
  await r.done(Promise.all([p, q]));
  assert.deepEqual(IDS.map(r.sell), IDS.map((t) => t + 50));
  r.cache.useHub('jita');
  await r.done(r.cache.request(IDS));
  assert.deepEqual(IDS.map(r.sell), IDS);
  await r.done(r.cache.requestMarket(AMARR, IDS));
  assert.deepEqual(IDS.map((t) => r.at(AMARR, t)), IDS.map((t) => t + 50));
  assert.equal(r.broker.calls.length, 0);
});

test('a hub the file has no section for is read from ESI', async () => {
  const r = rig();
  await r.done(r.cache.requestMarket(AMARR, [34]));
  assert.equal(r.at(AMARR, 34), 64);
  assert.equal(r.broker.calls.length, 1);
});

test('while the file is on its way a type without an estimate counts as not read', async () => {
  const r = rig();
  r.data.table = hubTable({});
  r.data.depthDelayMs = 2_000;
  const p = r.cache.request(IDS);
  await r.clock.advance(1_000);
  assert.deepEqual(r.cache.readCount(IDS), { n: 0, m: 4 });
  assert.deepEqual(r.cache.settledCount(IDS), { n: 0, m: 4 });
  await r.done(p);
  assert.deepEqual(r.cache.readCount(IDS), { n: 4, m: 4 });
});

test('the calls carry a signal only for the order books', async () => {
  const seen: Array<[number, EsiGetParams, unknown]> = [];
  const r = rig({ depth: undefined });
  const cache = new PriceCache({ gateway: { get: (lane, p, o) => { seen.push([lane, p, o?.signal]); return r.gw.get(lane, p, o); } }, data: r.data, clock: r.clock, timer: r.clock, characterId: CHAR });
  await r.done(cache.request([34]));
  assert.ok(seen.length === 1 && seen[0]![2] instanceof AbortSignal);
});

test('a call that fails in the same moment as the file lands leaves the file\'s book', async () => {
  const r = rig({ latencyMs: 1_000 });
  r.data.depthDelayMs = 4_000; // the calls go at 3 s and end at 4 s, in the same step of the clock
  for (const t of IDS) r.book.status.set(t, 504);
  void r.cache.request(IDS);
  await r.clock.advance(4_000);
  for (const t of IDS) { const c = r.cache.cell(t)!; assert.deepEqual([r.sell(t), c.error, c.pending, c.state], [t, undefined, false, 'depth']); }
});
