import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { FakeBroker, FakeClock, SERVER_BURST, settle } from './fakes/esi.js';
import { BURST, ORDER_BURST, RATE_PER_SECOND, TokenBucket, apiAtLeast } from '../src/prices/bucket.js';
import { readFileSync } from 'node:fs';
import { FAILED_MAX, FAILED_WINDOW_MS, closeSlot, freeSlot, resetBudgetForTests, takeSlot } from '../src/facilities/budget.js';
import { CALL_TIMEOUT_MS, EsiGateway, MARKET_ORDER_SHARE_API, MAX_IN_FLIGHT, SHARE_MESSAGE, isPausedError, isRateError } from '../src/prices/gateway.js';
import type { Lane } from '../src/prices/gateway.js';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AS_OF, FakeData, JITA_STATION, OrdersBook, hubTable, order } from './fakes/data.js';
import { HubEstimates, hubOf, toHundredths } from '../src/prices/hubs.js';
import type { Estimate } from '../src/prices/hubs.js';
import { MAX_PAGES, MIN_EXPIRY_MS, stationDepth } from '../src/prices/depth.js';
import { DEPTH_REUSE_MS, ESTIMATE_WAIT_MS, FAILED_RETRY_MS, MAX_HELD_ORDERS, PriceCache, ageMs } from '../src/prices/cache.js';
import type { PriceCell } from '../src/prices/cache.js';
import { bidOf, marketReady } from '../src/prices/basis.js';
import { resetVolumesForTests, VOLUME_FAILED, volumesOf } from '../src/prices/volume.js';
import { noEntryWhy, toPriceEntry } from '../src/prices/entry.js';
import { ADJUSTED_TTL_MS, FeeSource, buildIndices, float32Text, securityClass } from '../src/prices/fees.js';
import {
  MAX_HELD_STRUCTURES, MAX_STRUCTURE_PAGES, NO_ACCESS_MS, PAGES_IN_FLIGHT, STRUCTURE_FRESH_MS, STRUCTURE_GONE_MS, STRUCTURE_MARKETS_SCOPE,
  STRUCTURE_FAILED_SHARE, STRUCTURE_RETRY_MS, StructureMarkets,
} from '../src/prices/structure.js';

const CHAR = 90000001;
const depth = (typeId: number): EsiGetParams => ({ characterId: CHAR, path: '/markets/10000002/orders', query: { type_id: typeId, page: 1 } });
const system = (id: number): EsiGetParams => ({ characterId: CHAR, path: `/universe/systems/${id}` });
const ADJUSTED: EsiGetParams = { characterId: CHAR, path: '/markets/prices' };
const INDICES: EsiGetParams = { characterId: CHAR, path: '/industry/systems' };

function rig(o: { latencyMs?: number; capacity?: number; orderShare?: boolean } = {}) {
  const clock = new FakeClock(0);
  const broker = new FakeBroker(clock, o.latencyMs ?? 0, { orderShare: o.orderShare === true });
  const bucket = new TokenBucket(clock, o.capacity === undefined ? {} : { capacity: o.capacity });
  const gw = new EsiGateway({ esi: broker, clock, timer: clock, bucket, ...(o.orderShare === undefined ? {} : { orderShare: o.orderShare }) });
  return { clock, broker, bucket, gw };
}

/** The answers of jobs that must have settled already; a job still waiting fails the test instead of hanging it. */
const settled = <T>(jobs: Promise<T>[]): Promise<T[]> =>
  Promise.race([Promise.all(jobs), settle().then((): never => { throw new Error('a job is still waiting'); })]);

const laneOf = (path: string): Lane =>
  path.startsWith('/universe/') ? 1 : path === '/markets/prices' || path === '/industry/systems' ? 2 : 3;

/** The broker's ErrorBudget and ErrorWindow (budget.go; pinned by test/budget-share.test.ts). */
const BROKER_ERRORS = 30, BROKER_ERROR_MS = 60_000;
/** A gateway over an ESI whose every answer is `status(path)`, `out` ms later; the calls that failed, as the broker counts them. */
function failingEsi(status: (path: string) => number, out: (path: string) => number = () => 100) {
  const clock = new FakeClock(0), failedAt: number[] = [], sent: string[] = [];
  const gw = new EsiGateway({ clock, timer: clock, esi: {
    get: (p) => new Promise((res) => {
      sent.push(p.path);
      clock.set(() => {
        const st = status(p.path);
        if (st >= 400 && !(st === 403 && p.path.startsWith('/universe/structures/'))) failedAt.push(clock.now());
        res({ status: st, body: null, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false });
      }, out(p.path));
    }),
  } });
  const worst = (): number => Math.max(0, ...failedAt.map((t) => failedAt.filter((x) => x >= t && x < t + BROKER_ERROR_MS).length));
  return { clock, gw, failedAt, sent, worst };
}
const skillsOf = (id: number): EsiGetParams => ({ characterId: id, path: `/characters/${id}/skills` });

test('KI-54: with ESI down every read of the plugin together stays under the broker\'s 30 errors a minute, and the books leave room for skills and fees', async () => {
  const x = failingEsi(() => 502);
  const books = Array.from({ length: 100 }, (_, i) => x.gw.get(3, depth(34 + i)));
  void Promise.allSettled(books);
  await x.clock.advance(30_000);
  assert.ok(x.failedAt.length >= 10 && x.failedAt.length < 20, `${x.failedAt.length} books failed, the rest wait`);
  // The player opens a wizard: job fees, then the skills of 45 pilots, each from a bucket of its own.
  const fees = [x.gw.get(2, ADJUSTED), x.gw.get(2, INDICES)];
  const reads = Array.from({ length: 45 }, (_, i) => x.gw.get(1, skillsOf(90_000_000 + i), { bucket: new TokenBucket(x.clock) }).then((r) => r.status, (e: { code?: string }) => e.code));
  void Promise.allSettled(fees);
  await x.clock.advance(5_000);
  const got = await settled(reads);
  assert.ok(got.filter((r) => r === 502).length >= 5, 'pilots are still asked');
  assert.ok(got.every((r) => r === 502 || r === 'esi_paused'), 'the others fail at once, as in the broker\'s own pause');
  for (let i = 0; i < 10; i++) await x.clock.advance(60_000);
  assert.ok(x.worst() < BROKER_ERRORS, `at most ${x.worst()} errors in a minute`);
  await settled([...books, ...fees].map((p) => p.catch(() => null)));
  x.gw.dispose();
});

test('gateway: a job marked first goes before the others of its lane, never before a higher lane, and keeps its place when it is refused', async () => {
  const clock = new FakeClock(0), sent: string[] = [];
  let refuse = 1;
  const gw = new EsiGateway({ clock, timer: clock, bucket: new TokenBucket(clock, { capacity: 1 }), esi: { get: async (p) => {
    sent.push(p.path);
    if (p.path === '/a' && refuse-- > 0) throw Object.assign(new Error('plugin rate share exhausted'), { code: 'rate_limited' });
    return { status: 200 } as unknown as EsiResult;
  } } });
  const own = new TokenBucket(clock), ask = (path: string): EsiGetParams => ({ characterId: CHAR, path });
  const jobs = [gw.get(3, ask('/1')), gw.get(3, ask('/2')), gw.get(3, ask('/a'), { bucket: own, first: true }), gw.get(3, ask('/b'), { bucket: own, first: true }), gw.get(1, ask('/lookup'))];
  await clock.advance(60_000);
  await settled(jobs);
  // /b was out already when /a was refused.
  assert.deepEqual(sent.filter((x, i) => sent.lastIndexOf(x) === i), ['/lookup', '/b', '/a', '/1', '/2']);
  assert.equal(sent.filter((x) => x === '/a').length, 2);
  gw.dispose();
});

/**
 * 106 hub books and a structure Home of `pages` pages (0: none) through one gateway, every call out for `ms`. As src/prices/structure.ts reads it: page 1,
 * then the others, at most PAGES_IN_FLIGHT out at once, from a bucket of its own, here `spent` (the structure was just read) or full. The times are seconds.
 */
async function bigHome(o: { pages: number; ms: number; spent?: boolean; first?: boolean }) {
  const clock = new FakeClock(0), books: number[] = [], own: number[] = [];
  let out = 0, most = 0, waited = 0;
  const shared = new TokenBucket(clock), bucket = new TokenBucket(clock);
  if (o.spent) bucket.empty();
  const gw = new EsiGateway({ clock, timer: clock, bucket: shared, esi: { get: (p) => new Promise((res) => {
    most = Math.max(most, ++out);
    clock.set(() => { out--; (p.path.includes('/structures/') ? own : books).push(clock.now() / 1000); res({ status: 200 } as unknown as EsiResult); }, o.ms);
  }) } });
  const jobs = Array.from({ length: 106 }, (_, i) => gw.get(3, depth(34 + i)));
  const page = (n: number): Promise<EsiResult> => gw.get(3, { characterId: CHAR, path: '/markets/structures/1', query: { page: n } }, { bucket, first: o.first ?? true });
  let next = 2;
  const line = async (): Promise<void> => { while (next <= o.pages) await page(next++); };
  const home = o.pages === 0 ? Promise.resolve() : page(1).then(() => Promise.all(Array.from({ length: PAGES_IN_FLIGHT }, line)));
  for (let t = 0; t < 250_000; t += 50) {
    await clock.advance(50);
    // A book has a token and a slot, and still waits.
    if (gw.waiting(3) > 1 && out < MAX_IN_FLIGHT && shared.tokens() > 0) waited += 0.05;
  }
  await settled<unknown>([...jobs, home]);
  gw.dispose();
  return { firstBook: books[0]!, books20: books[19]!, allBooks: books.at(-1)!, firstPage: own[0] ?? 0, allPages: own.at(-1) ?? 0, calls: books.length + own.length, most, waited: Math.round(waited * 100) / 100 };
}

for (const spent of [false, true]) test(`gateway: the pages of a structure of 30 pages hold no hub book back while they wait for their own bucket, ${spent ? 'spent by an earlier read' : 'full at the start'}`, async (t) => {
  for (const ms of [100, 300, 900]) {
    const alone = await bigHome({ pages: 0, ms }), last = await bigHome({ pages: MAX_STRUCTURE_PAGES, ms, spent, first: false }), x = await bigHome({ pages: MAX_STRUCTURE_PAGES, ms, spent });
    for (const [name, r] of [['no Home', alone], ['pages after the books', last], ['pages first', x]] as const) t.diagnostic(`${ms} ms a call, ${name}: ${JSON.stringify(r)}`);
    assert.equal(x.calls, 106 + MAX_STRUCTURE_PAGES);
    assert.ok(x.most <= MAX_IN_FLIGHT);
    assert.equal(x.waited, 0, 'books wait for the bucket of the structure');
    assert.equal(x.firstBook, alone.firstBook);
    assert.ok(x.allBooks <= alone.allBooks, `the books take ${x.allBooks} s, ${alone.allBooks} s without a Home`);
    assert.ok(x.firstPage <= (spent ? 1 + ms / 1000 : 0) + ms / 1000, 'the first page goes as soon as its bucket has a token and a call has come back');
  }
});

test('KI-54: a call that hangs counts as failed, and an answer in time does not', async () => {
  let ms = 60_000;
  const x = failingEsi((p) => (p.startsWith('/characters') ? 502 : 200), () => ms);
  const hung = Array.from({ length: 60 }, (_, i) => x.gw.get(1, skillsOf(1 + i), { bucket: new TokenBucket(x.clock) }).then(() => 'ok', (e: { code?: string }) => e.code));
  for (let i = 0; i < 40; i++) await x.clock.advance(10_000);
  await settled(hung);
  assert.ok(x.worst() < BROKER_ERRORS);
  // ESI is well: 200 books in a row are never held back.
  ms = 10;
  await x.clock.advance(200_000);
  const books = Array.from({ length: 200 }, (_, i) => x.gw.get(3, depth(34 + i)));
  await x.clock.advance(200_000);
  assert.ok((await settled(books)).every((r) => r.status === 200));
  x.gw.dispose();
});

test('KI-54: a refused structure is counted apart by the broker, so it takes no room from the other reads', async () => {
  const x = failingEsi((p) => (p.startsWith('/universe/structures/') ? 403 : 200));
  const all = [...Array.from({ length: 40 }, (_, i) => x.gw.get(1, { characterId: 1, path: `/universe/structures/${1e12 + i}` }, { bucket: new TokenBucket(x.clock) })), x.gw.get(1, skillsOf(1))];
  await x.clock.advance(5_000);
  assert.deepEqual((await settled(all)).map((r) => r.status), [...Array<number>(40).fill(403), 200]);
  x.gw.dispose();
});

test('a job of a higher lane goes at its own time, not at that of the wait of a lower one', async () => {
  const x = failingEsi((p) => (p.startsWith('/markets') ? 502 : 200));
  void Promise.allSettled(Array.from({ length: 30 }, (_, i) => x.gw.get(3, depth(34 + i))));
  await x.clock.advance(30_000);
  const own = new TokenBucket(x.clock, { capacity: 1 });
  const two = [x.gw.get(1, skillsOf(1), { bucket: own }), x.gw.get(1, skillsOf(1), { bucket: own })];
  await x.clock.advance(own.periodMs + 300);
  await settled(two);
  x.gw.dispose();
});

test('the defaults are the broker share: 20 tokens, 1 per second', () => {
  const clock = new FakeClock(0);
  const b = new TokenBucket(clock);
  assert.equal(b.capacity, SERVER_BURST);
  assert.equal(b.perSecond, 1);
  assert.equal(b.tokens(), 20);
});

test('105 jobs at once: the broker never refuses, at most 20 + t calls by second t, lane 1 first', async () => {
  const { clock, broker, gw } = rig();
  const done: Promise<EsiResult>[] = [];
  for (let i = 0; i < 100; i++) done.push(gw.get(3, depth(34 + i)));
  done.push(gw.get(2, ADJUSTED), gw.get(2, INDICES));
  done.push(gw.get(1, system(30000142)), gw.get(1, system(30002187)), gw.get(1, system(30002659)));
  await clock.advance(200_000);
  await settled(done);

  assert.equal(broker.refusals, 0);
  assert.equal(broker.calls.length, 105);
  assert.ok(broker.calls.filter((c) => c.at < 1000).length <= 20, 'at most 20 calls in the first second');
  for (let t = 0; t <= 90; t++) {
    const n = broker.calls.filter((c) => c.at <= t * 1000).length;
    assert.ok(n <= 20 + t, `at most 20 + ${t} calls by second ${t}`);
  }
  // No slack either: the 105th call goes as soon as the share allows it.
  assert.equal(broker.calls[104]!.at, 85_000);
  const lanes = broker.calls.map((c) => laneOf(c.path)).join('');
  assert.ok(lanes === '11122' + '3'.repeat(100), 'lane 1, then lane 2, then depth');
  // Depth jobs keep their arrival order.
  assert.ok(broker.calls.slice(5).every((c, i) => c.query?.type_id === 34 + i), 'depth in arrival order');
});

test('a lane-1 job that arrives while depth waits goes before every waiting depth job', async () => {
  const { clock, broker, gw } = rig();
  const done: Promise<EsiResult>[] = [];
  for (let i = 0; i < 100; i++) done.push(gw.get(3, depth(34 + i)));
  await clock.advance(30_000);
  assert.equal(broker.calls.length, 50);
  done.push(gw.get(1, system(30000142)));
  await clock.advance(1_000);
  assert.equal(broker.calls.length, 51);
  assert.equal(broker.calls[50]!.path, '/universe/systems/30000142');
  assert.equal(broker.calls[50]!.at, 31_000);
  await clock.advance(100_000);
  await settled(done);
  assert.equal(broker.refusals, 0);
});

test('cache hits and 304 revalidations cost tokens: 20 + t holds, the client never holds more than the server', async () => {
  for (const kind of ['cached', 'revalidated'] as const) {
    const { clock, broker, bucket, gw } = rig();
    broker[kind].add('/markets/prices');
    const done: Promise<EsiResult>[] = [];
    for (let i = 0; i < 30; i++) done.push(gw.get(2, ADJUSTED));
    await clock.advance(0);
    assert.equal(broker.calls.length, 20, `${kind}: only the burst goes at once`);
    assert.ok(bucket.tokens() <= Math.floor(broker.share()), `${kind}: the client bucket is not above the server's`);
    await clock.advance(10_000);
    const answers = await settled(done);
    assert.ok(answers.every((a) => a.fromCache));
    assert.equal(broker.refusals, 0);
    for (let t = 0; t <= 10; t++) assert.ok(broker.calls.filter((c) => c.at <= t * 1000).length <= 20 + t);
    assert.ok(bucket.tokens() <= Math.floor(broker.share()), `${kind}: the client bucket is not above the server's`);
    // A true hit leaves the server ahead of the client; a revalidation keeps them level.
    if (kind === 'cached') assert.ok(broker.share() > bucket.tokens() + 1); else assert.equal(Math.floor(broker.share()), bucket.tokens());
  }
});

test('the broker error pause: lane 1 and 2 reject at once, depth waits PAUSE_MS and keeps its order', async () => {
  const { clock, broker, gw } = rig();
  broker.paused = true;
  const one = [1, 2, 3, 4, 5, 6].map((i) => gw.get(1, system(i)));
  const two = gw.get(2, ADJUSTED);
  const deep = [34, 35, 36, 37, 38, 39, 40, 41, 42, 43].map((t) => gw.get(3, depth(t)));
  const isPaused = (e: { code?: string }): boolean => e.code === 'esi_paused';
  const rejected = [...one, two].map((j) => assert.rejects(j, isPaused));
  await clock.advance(0);
  await settled(rejected);
  assert.equal(broker.refusals, 4, 'one round of in-flight refusals, no retry loop');
  assert.equal(gw.waiting(1) + gw.waiting(2), 0);
  assert.equal(gw.waiting(3), 10, 'depth jobs wait again');
  assert.equal(gw.pausedUntil, 60_000);
  broker.paused = false;
  await clock.advance(59_999);
  assert.equal(broker.refusals, 4, 'nothing goes during the pause');
  assert.equal(broker.calls.length, 0);
  await clock.advance(1);
  await settled(deep);
  assert.equal(broker.refusals, 4);
  assert.deepEqual(broker.calls.map((c) => c.query?.type_id), [34, 35, 36, 37, 38, 39, 40, 41, 42, 43]);
  assert.ok(broker.calls.every((c) => c.at === 60_000));
});

test('during the broker error pause a new lane-1 or lane-2 job rejects at once; a new depth job waits for its end', async () => {
  const { clock, broker, gw } = rig();
  broker.paused = true;
  const first = gw.get(3, depth(34));
  await clock.advance(0);
  assert.equal(broker.refusals, 1);
  assert.equal(gw.pausedUntil, 60_000);
  broker.paused = false;
  await clock.advance(1_000);
  const isPaused = (e: { code?: string }): boolean => e.code === 'esi_paused';
  const late = [gw.get(1, system(30000142)), gw.get(2, ADJUSTED)].map((j) => assert.rejects(j, isPaused));
  const deep = gw.get(3, depth(35));
  await settled(late);
  assert.equal(gw.waiting(1) + gw.waiting(2), 0);
  assert.equal(gw.waiting(3), 2);
  await clock.advance(58_999);
  assert.equal(broker.calls.length, 0, 'nothing goes during the pause');
  await clock.advance(1);
  await settled([first, deep]);
  assert.deepEqual(broker.calls.map((c) => [c.query?.type_id, c.at]), [[34, 60_000], [35, 60_000]]);
  assert.equal(broker.refusals, 1);
  // The pause is over: lane 1 goes again.
  const after = gw.get(1, system(30000142));
  await clock.advance(0);
  await settled([after]);
});

test('an empty-share pause does not reject lane 1 or 2: they wait for the refill', async () => {
  const { clock, broker, gw } = rig();
  await clock.advance(5_000);
  broker.drain(20);
  const refused = gw.get(3, depth(34));
  await clock.advance(0);
  assert.equal(gw.bucket.msUntilToken(), 1_000);
  const one = gw.get(1, system(1));
  const two = gw.get(2, ADJUSTED);
  await clock.advance(3_000);
  await settled([refused, one, two]);
  assert.deepEqual(broker.calls.map((c) => laneOf(c.path)), [1, 2, 3]);
});

test('dispose with calls in flight: a real error passes through, a rate error becomes gateway_disposed, cause kept', async () => {
  const { clock, broker, gw } = rig({ latencyMs: 1_000 });
  const notFound = FakeBroker.error('not_found');
  const rate = FakeBroker.error('rate_limited', 'plugin rate share exhausted');
  broker.failNext.push(notFound, rate);
  const a = gw.get(1, system(1)).then(() => null, (e: unknown) => e);
  const b = gw.get(1, system(2)).then(() => null, (e: unknown) => e);
  const c = gw.get(1, system(3)).then(() => 'ok', (e: unknown) => e);
  await clock.advance(0);
  assert.equal(broker.calls.length, 3, 'all three are out');
  gw.dispose();
  await clock.advance(1_000);
  const [ea, eb, ec] = await settled([a, b, c]);
  assert.ok(ea === notFound, 'the real error passes through unchanged');
  assert.equal((eb as { code?: string }).code, 'gateway_disposed');
  assert.ok((eb as Error).cause === rate, 'the rate error is the cause');
  assert.equal(ec, 'ok', 'an answer in flight still resolves');
});

test('dispose clears the 20 s call timers; the slot of each call is freed exactly once when its answer lands', async () => {
  const { clock, gw } = rig({ latencyMs: 1_000 });
  const inFlight = (): number => (gw as unknown as { inFlight: number }).inFlight;
  const calls = [34, 35, 36].map((t) => gw.get(3, depth(t)).then(() => 'ok', (e: { code?: string }) => e.code));
  await clock.advance(0);
  assert.equal(inFlight(), 3);
  const before = clock.pending();
  gw.dispose();
  assert.equal(clock.pending(), before - 3, 'the three call timers are gone, the broker timers stay');
  await clock.advance(1_000);
  assert.deepEqual(await Promise.all(calls), ['ok', 'ok', 'ok']);
  assert.equal(inFlight(), 0, 'each slot freed once, not twice');
  await clock.advance(30_000);
  assert.equal(inFlight(), 0);
  assert.equal(clock.pending(), 0);
});

test('isPausedError tells the broker pause from an empty share', () => {
  assert.equal(isPausedError(FakeBroker.error('rate_limited', 'paused after too many ESI errors')), true);
  assert.equal(isPausedError(FakeBroker.error('rate_limited', 'plugin rate share exhausted')), false);
  assert.equal(isPausedError(FakeBroker.error('not_found', 'paused after too many ESI errors')), false);
});

test('jobs refused together go back in arrival order (4 in flight, 1 waiting)', async () => {
  const { clock, broker, gw } = rig();
  await clock.advance(5_000);
  broker.drain(20);
  const done = [34, 35, 36, 37, 38].map((t) => gw.get(3, depth(t)));
  await clock.advance(0);
  assert.equal(broker.refusals, 4);
  assert.equal(gw.waiting(3), 5);
  await clock.advance(10_000);
  await settled(done);
  assert.deepEqual(broker.calls.map((c) => c.query?.type_id), [34, 35, 36, 37, 38]);
});

test('get with a bad lane returns a rejected promise and does not throw', async () => {
  const { gw } = rig();
  let p: Promise<EsiResult> | undefined;
  assert.doesNotThrow(() => { p = gw.get(4 as Lane, system(1)); });
  await assert.rejects(p!, RangeError);
});

test('no timer is left once idle; dispose clears the wake timer and rejects waiting jobs', async () => {
  const idle = rig();
  const some = [1, 2, 3].map((i) => idle.gw.get(1, system(i)));
  await idle.clock.advance(1_000);
  await settled(some);
  assert.equal(idle.clock.pending(), 0);

  const { clock, broker, gw } = rig();
  const done = Array.from({ length: 30 }, (_, i) => gw.get(3, depth(34 + i)));
  const rejected = done.map((j) => j.then(() => 'ok', (e: { code?: string }) => e.code));
  await clock.advance(0);
  assert.equal(clock.pending(), 1, 'a wake-up waits for the next token');
  gw.dispose();
  assert.equal(clock.pending(), 0);
  assert.equal(gw.waiting(), 0);
  const codes = await Promise.all(rejected);
  assert.equal(codes.filter((c) => c === 'gateway_disposed').length, 10);
  assert.equal(codes.filter((c) => c === 'ok').length, 20);
  await assert.rejects(gw.get(1, system(1)), (e: { code?: string }) => e.code === 'gateway_disposed');
  await clock.advance(5_000);
  assert.equal(broker.calls.length, 20);
  assert.equal(clock.pending(), 0);
});

test('a share refusal empties the bucket, so its calls wait one refill period', async () => {
  const { clock, broker, bucket, gw } = rig();
  await clock.advance(5_000);
  broker.drain(20); // another page of the plugin spent the share: the client bucket does not know
  const done = [gw.get(3, depth(34)), gw.get(3, depth(35)), gw.get(3, depth(36))];
  await clock.advance(0);
  // The three went out together (under MAX_IN_FLIGHT) before the first refusal came back: all three are refused, none ran.
  assert.equal(broker.refusals, 3);
  assert.equal(broker.calls.length, 0);
  assert.equal(gw.waiting(3), 3, 'the refused jobs wait again');
  assert.equal(bucket.tokens(), 0);
  assert.equal(gw.pausedUntil, 0, 'the gateway itself is not paused');
  await clock.advance(999);
  assert.equal(broker.calls.length, 0, 'nothing goes during the pause');
  await clock.advance(1);
  assert.equal(broker.calls.length, 1);
  assert.equal(broker.calls[0]!.at, 6_000);
  assert.equal(broker.calls[0]!.query?.type_id, 34, 'the refused job goes again first');
  await clock.advance(2_000);
  const answers = await settled(done);
  assert.equal(answers.length, 3);
  assert.equal(broker.refusals, 3, 'no refusal after the pause: the client bucket is back in step with the share');
  assert.deepEqual(broker.calls.map((c) => c.at), [6_000, 7_000, 8_000]);
});

test('another error goes to the caller, spends the token and does not pause', async () => {
  const { clock, broker, bucket, gw } = rig();
  broker.failNext.push(FakeBroker.error('not_found'));
  const a = gw.get(1, system(1));
  const b = gw.get(1, system(30000142));
  await assert.rejects(a, (e: { code?: string }) => e.code === 'not_found');
  await clock.advance(0);
  await settled([b]);
  assert.equal(gw.pausedUntil, 0);
  assert.equal(bucket.tokens(), 18);
  assert.equal(broker.refusals, 0);
});

test(`at most ${MAX_IN_FLIGHT} calls in flight, like the broker's slots`, async () => {
  const { clock, broker, gw } = rig({ latencyMs: 3_000 });
  const done: Promise<EsiResult>[] = [];
  for (let i = 0; i < 12; i++) done.push(gw.get(3, depth(34 + i)));
  await clock.advance(30_000);
  await settled(done);
  assert.equal(broker.calls.length, 12);
  assert.equal(broker.maxInFlight, MAX_IN_FLIGHT);
  assert.equal(broker.refusals, 0);
});

test('a call stuck past CALL_TIMEOUT_MS rejects with esi_timeout and frees its slot; the gateway does not pause', async () => {
  assert.equal(CALL_TIMEOUT_MS, 20_000);
  const { clock, broker, gw } = rig({ latencyMs: 60_000 });
  const stuck = Array.from({ length: MAX_IN_FLIGHT }, (_, i) => gw.get(3, depth(34 + i)).then(() => 'ok', (e: { code?: string }) => e.code));
  const fifth = gw.get(3, depth(99)).then(() => 'ok', (e: { code?: string }) => e.code);
  await clock.advance(19_999);
  assert.equal(broker.calls.length, MAX_IN_FLIGHT, 'all four slots are held, the fifth waits');
  assert.equal(gw.waiting(), 1);
  await clock.advance(1);
  assert.deepEqual(await Promise.all(stuck), Array(MAX_IN_FLIGHT).fill('esi_timeout'));
  assert.equal(broker.calls.length, MAX_IN_FLIGHT + 1, 'the fifth call started when the first four timed out');
  assert.equal(broker.calls[MAX_IN_FLIGHT]!.at, 20_000);
  assert.equal(gw.pausedUntil, 0, 'a timeout sets no pause');
  assert.equal(gw.errorPausedUntil, 0);
  await clock.advance(20_000);
  assert.equal(await fifth, 'esi_timeout');
});

test('a call that settles in time clears its timeout timer', async () => {
  const { clock, gw } = rig({ latencyMs: 1_000 });
  const p = gw.get(3, depth(34));
  await clock.advance(1_000);
  await settled([p]);
  assert.equal(clock.pending(), 0, 'no timer left behind');
});

test('a late answer of a timed-out call is dropped and does not decrement inFlight twice', async () => {
  const { clock, broker, gw } = rig({ latencyMs: 30_000 });
  const inFlight = (): number => (gw as unknown as { inFlight: number }).inFlight;
  const first = gw.get(3, depth(34)).then(() => 'ok', (e: { code?: string }) => e.code);
  await clock.advance(20_000);
  assert.equal(await first, 'esi_timeout');
  assert.equal(inFlight(), 0);
  // Three more calls go out (latency 30 s, so they stay out); then the first call's late answer arrives at 30 s.
  const more = [35, 36, 37].map((t) => gw.get(3, depth(t)).then(() => 'ok', (e: { code?: string }) => e.code));
  await clock.advance(1);
  assert.equal(inFlight(), 3);
  await clock.advance(9_999);
  assert.equal(inFlight(), 3, 'the late answer of the first call changed nothing');
  // Four more queued: only one slot is free, so exactly one goes while the three are out.
  const queued = [38, 39, 40, 41].map((t) => gw.get(3, depth(t)).then(() => 'ok', (e: { code?: string }) => e.code));
  await clock.advance(0);
  assert.equal(inFlight(), MAX_IN_FLIGHT);
  assert.equal(broker.calls.length, 1 + 3 + 1);
  await clock.advance(200_000);
  assert.equal(inFlight(), 0);
  await Promise.all([...more, ...queued]);
});

test('isRateError names the rate_limited rejections only', () => {
  assert.equal(isRateError(FakeBroker.error('rate_limited', 'plugin rate share exhausted')), true);
  assert.equal(isRateError({ code: 'rate_limited', message: 'esi.get' }), true);
  assert.equal(isRateError(FakeBroker.error('not_found')), false);
  assert.equal(isRateError(null), false);
  assert.equal(isRateError('rate_limited'), false);
});

test('the bucket refills one token a second up to its capacity', async () => {
  const clock = new FakeClock(0);
  const b = new TokenBucket(clock);
  for (let i = 0; i < 20; i++) assert.ok(b.take());
  assert.equal(b.take(), false);
  assert.equal(b.msUntilToken(), 1000);
  await clock.advance(400);
  assert.equal(b.msUntilToken(), 600);
  await clock.advance(600);
  assert.ok(b.take());
  await clock.advance(60_000);
  assert.equal(b.tokens(), 20);
  b.empty();
  assert.equal(b.tokens(), 0);
  await settle();
});

// ---- The hub estimate, market depth, the per-type cache and PriceEntry ----

const T0 = Date.parse(AS_OF) + 60_000; // the fake clock starts one minute after the table's asOf
const TRIT = 34, PYE = 35, MEX = 36;

/** A cache on the gateway over the orders book. `data: null` is a developer-folder install (no `data` namespace). */
function priceRig(o: { latencyMs?: number; dataDelayMs?: number; data?: null; table?: unknown } = {}) {
  const clock = new FakeClock(T0);
  const broker = new FakeBroker(clock, o.latencyMs ?? 0);
  const book = new OrdersBook(clock, broker);
  const gw = new EsiGateway({ esi: book.port(), clock, timer: clock });
  const lanes: Lane[] = [];
  const gateway = { get: (lane: Lane, p: EsiGetParams) => { lanes.push(lane); return gw.get(lane, p); } };
  const data = o.data === null ? undefined : new FakeData(clock, o.table ?? hubTable({ [TRIT]: 4.35, [PYE]: 12.5, [MEX]: 80.01 }), o.dataDelayMs ?? 0);
  const cache = new PriceCache({ gateway, ...(data ? { data } : {}), clock, timer: clock, characterId: CHAR });
  const events: { at: number; ids: number[]; calls: number; states: Record<number, string> }[] = [];
  cache.on((ids) => events.push({
    at: clock.now(), ids: [...ids], calls: broker.calls.length,
    states: Object.fromEntries([TRIT, PYE, MEX].map((t) => [t, cache.cell(t)?.state ?? '-'])),
  }));
  return { clock, broker, book, gw, cache, data, events, lanes };
}

test('estimate first: a cell is estimate before any ESI call returns', async () => {
  const { clock, broker, book, cache, events } = priceRig({ latencyMs: 1_000, dataDelayMs: 500 });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]);
  const done = cache.request([TRIT, PYE]);
  assert.equal(cache.cell(TRIT)?.state, 'queued', 'known only as asked for until the table answers');
  await clock.advance(500);
  assert.deepEqual(events[0]!.ids, [TRIT, PYE]);
  assert.equal(events[0]!.calls, 0, 'no depth call went before the estimate landed');
  assert.deepEqual(events[0]!.states, { [TRIT]: 'estimate', [PYE]: 'estimate', [MEX]: '-' });
  assert.equal(cache.cell(TRIT)!.estimate!.unit === 435n, true);
  assert.equal(cache.cell(TRIT)!.pending, true, 'depth is on its way');
  await clock.advance(999);
  assert.equal(broker.calls.length, 2);
  assert.equal(cache.cell(TRIT)!.state, 'estimate', 'still the estimate while depth is in flight');
  await clock.advance(1);
  await settled([done]);
  assert.equal(cache.cell(TRIT)!.state, 'depth');
});

test('depth replaces the estimate item by item: prices:changed events in arrival order, lane 3 only', async () => {
  const { clock, broker, book, cache, events, lanes } = priceRig({ latencyMs: 1_000 });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })], [order({ order_id: 3, type_id: PYE, price: 12.7 })]]);
  book.set(MEX, [[order({ order_id: 4, type_id: MEX, price: 80.2 })]]);
  const done = cache.request([TRIT, PYE, MEX]);
  await clock.advance(5_000);
  await settled([done]);
  assert.deepEqual(events.map((e) => e.ids), [[TRIT, PYE, MEX], [TRIT], [MEX], [PYE]], 'Pyerite has two pages and lands last');
  assert.deepEqual(events[1]!.states, { [TRIT]: 'depth', [PYE]: 'estimate', [MEX]: 'estimate' });
  assert.deepEqual(events[2]!.states, { [TRIT]: 'depth', [PYE]: 'estimate', [MEX]: 'depth' });
  assert.deepEqual(events[3]!.states, { [TRIT]: 'depth', [PYE]: 'depth', [MEX]: 'depth' });
  assert.equal(cache.cell(PYE)!.depth!.pages, 2);
  assert.equal(cache.cell(PYE)!.depth!.ladder.length, 2);
  assert.ok(lanes.every((l) => l === 3), 'depth runs on lane 3');
  assert.deepEqual(broker.calls.map((c) => [c.path, c.query?.type_id, c.query?.page]),
    [['/markets/10000002/orders', TRIT, 1], ['/markets/10000002/orders', PYE, 1], ['/markets/10000002/orders', MEX, 1], ['/markets/10000002/orders', PYE, 2]]);
});

test('requestQuick resolves while depth is pending; each type turns depth later and emits once; settledCount follows', async () => {
  const { clock, book, cache, events } = priceRig({ latencyMs: 5_000 });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]);
  assert.deepEqual(cache.settledCount([TRIT, PYE, MEX]), { n: 0, m: 3 }, 'a type never asked for is not settled');
  let resolved = false;
  const quick = cache.requestQuick([TRIT, PYE]).then(() => { resolved = true; });
  await clock.advance(0);
  await settled([quick]);
  assert.equal(resolved, true, 'resolved with both depth fetches still out');
  assert.equal(cache.cell(TRIT)!.state, 'estimate');
  assert.equal(cache.cell(TRIT)!.pending, true);
  assert.deepEqual(cache.settledCount([TRIT, PYE]), { n: 0, m: 2 });
  assert.equal(events.filter((e) => e.ids.length === 1).length, 0, 'no depth event yet');
  await clock.advance(5_000);
  assert.equal(cache.cell(TRIT)!.state, 'depth');
  assert.equal(cache.cell(PYE)!.state, 'depth');
  assert.equal(events.filter((e) => e.ids.length === 1 && e.ids[0] === TRIT).length, 1, 'one event per type when its depth lands');
  assert.equal(events.filter((e) => e.ids.length === 1 && e.ids[0] === PYE).length, 1);
  assert.deepEqual(cache.settledCount([TRIT, PYE, TRIT]), { n: 2, m: 2 }, 'duplicates count once');
  await clock.advance(0);
});

test('useHub drops the settled cells and tells the listeners, so the progress count restarts and can reach M on the new hub', async () => {
  const { clock, book, cache, events } = priceRig({ latencyMs: 1_000 });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]);
  const first = cache.request([TRIT, PYE]);
  await clock.advance(5_000); await first;
  assert.deepEqual(cache.settledCount([TRIT, PYE]), { n: 2, m: 2 });
  const seen = events.length;
  cache.useHub('amarr');
  assert.equal(events.length, seen + 1, 'one event for the dropped types');
  assert.deepEqual([...events[seen]!.ids].sort(), [TRIT, PYE].sort());
  assert.deepEqual(cache.settledCount([TRIT, PYE]), { n: 0, m: 2 }, 'nothing is settled on the new hub yet');
  const second = cache.request([TRIT, PYE]);
  await clock.advance(5_000); await second;
  assert.deepEqual(cache.settledCount([TRIT, PYE]), { n: 2, m: 2 }, 'the count reaches M again');
});

test('useHub with no cells, or the same hub, emits nothing', () => {
  const { cache, events } = priceRig();
  cache.useHub('amarr'); cache.useHub('amarr');
  assert.equal(events.length, 0);
});

test('settledCount counts failed and none types as settled; a depth call that times out lands in failed', async () => {
  const { clock, cache } = priceRig({ latencyMs: 60_000, table: hubTable({ [TRIT]: 4.35 }) });
  await cache.requestQuick([TRIT, 9999]);
  assert.equal(cache.cell(9999)!.state, 'none', 'no estimate for it');
  assert.equal(cache.cell(9999)!.pending, true, 'its depth is out: not settled yet');
  assert.deepEqual(cache.settledCount([TRIT, 9999]), { n: 0, m: 2 });
  await clock.advance(20_000);
  assert.equal(cache.cell(TRIT)!.state, 'failed');
  assert.equal(cache.cell(TRIT)!.error!.code, 'esi_timeout');
  assert.equal(cache.cell(TRIT)!.estimate!.unit === 435n, true, 'the estimate stays');
  assert.deepEqual(cache.settledCount([TRIT, 9999]), { n: 2, m: 2 });
});

test('ages run from the estimate asOf and the depth fetchedAt', async () => {
  const { clock, book, cache } = priceRig({ latencyMs: 2_000 });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  const done = cache.request([TRIT]);
  await clock.advance(0);
  assert.equal(ageMs(cache.cell(TRIT)!, clock.now()), 60_000, 'the estimate is as old as the table asOf');
  assert.equal(cache.cell(TRIT)!.estimate!.asOf, AS_OF);
  await clock.advance(2_000);
  await settled([done]);
  const c = cache.cell(TRIT)!;
  assert.equal(c.depth!.fetchedAt, new Date(T0 + 2_000).toISOString());
  assert.equal(ageMs(c, clock.now()), 0);
  await clock.advance(7_000);
  assert.equal(ageMs(cache.cell(TRIT)!, clock.now()), 7_000);
  assert.equal(ageMs({ typeId: 1, state: 'none', pending: false }, clock.now()), null, 'no price, no age');
});

test('a failed call keeps the estimate and sets error', async () => {
  const { clock, broker, book, cache } = priceRig();
  broker.failNext.push(FakeBroker.error('not_found'));
  book.status.set(PYE, 500);
  const done = cache.request([TRIT, PYE]);
  await clock.advance(0);
  await settled([done]);
  for (const [t, code] of [[TRIT, 'not_found'], [PYE, 'esi_500']] as const) {
    const c = cache.cell(t)!;
    assert.equal(c.state, 'failed', `${t}`);
    assert.equal(c.error!.code, code);
    assert.equal(c.error!.at, new Date(T0).toISOString());
    assert.equal(c.estimate !== undefined, true, 'the estimate stays');
    assert.equal(c.pending, false);
    assert.equal(toPriceEntry(c, clock.now())!.source, 'top');
  }
  // A later request, once the failure hold is over, tries again and a success clears the error.
  book.status.delete(PYE);
  book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]);
  await clock.advance(FAILED_RETRY_MS);
  const again = cache.request([PYE]);
  await clock.advance(0);
  await settled([again]);
  assert.equal(cache.cell(PYE)!.state, 'depth');
  assert.equal(cache.cell(PYE)!.error, undefined);
});

test('the hub station filter drops orders at other stations and of other types', async () => {
  const { clock, book, cache } = priceRig();
  book.set(TRIT, [[
    order({ order_id: 1, type_id: TRIT, price: 3.0, location_id: 60008494 }), // a station outside Jita 4-4 in the same region
    order({ order_id: 2, type_id: TRIT, price: 3.5, location_id: 1022000005679 }), // a structure in The Forge
    order({ order_id: 3, type_id: PYE, price: 3.9 }), // another type
    order({ order_id: 4, type_id: TRIT, price: 4.4, volume_remain: 7 }),
  ]]);
  const done = cache.request([TRIT]);
  await clock.advance(0);
  await settled([done]);
  const ladder = cache.cell(TRIT)!.depth!.ladder;
  assert.equal(ladder.length, 1);
  assert.equal(ladder[0]!.orderId === 4n && ladder[0]!.price === 440n && ladder[0]!.qty === 7n, true);
});

test('buy orders are dropped', async () => {
  const { clock, book, cache } = priceRig();
  book.set(TRIT, [[
    order({ order_id: 1, type_id: TRIT, price: 5.0, is_buy_order: true }),
    order({ order_id: 2, type_id: TRIT, price: 4.6 }),
    order({ order_id: 3, type_id: TRIT, price: 4.4 }),
  ]]);
  const done = cache.request([TRIT]);
  await clock.advance(0);
  await settled([done]);
  const e = toPriceEntry(cache.cell(TRIT)!, clock.now())!;
  assert.equal(e.ladder!.length, 2);
  assert.equal(e.unit === 440n, true, 'the best ask, cheapest first');
  assert.deepEqual(e.ladder!.map((s) => s.orderId), [3n, 2n]);
});

test('11 pages gives depth_too_large after one call; 10 pages are read in full', async () => {
  const { clock, broker, book, cache } = priceRig();
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  book.pagesOverride.set(TRIT, 11);
  book.set(PYE, Array.from({ length: MAX_PAGES }, (_, i) => [order({ order_id: 10 + i, type_id: PYE, price: 12 + i })]));
  const done = cache.request([TRIT, PYE]);
  await clock.advance(0);
  await settled([done]);
  assert.equal(broker.calls.filter((c) => c.query?.type_id === TRIT).length, 1, 'page 1 only');
  const c = cache.cell(TRIT)!;
  assert.equal(c.state, 'estimate');
  assert.equal(c.depthReason, 'depth_too_large');
  assert.equal(c.depth, undefined, 'no partial ladder');
  assert.equal(toPriceEntry(c, clock.now())!.source, 'top');
  assert.equal(broker.calls.filter((c) => c.query?.type_id === PYE).length, MAX_PAGES);
  assert.equal(cache.cell(PYE)!.depth!.ladder.length, MAX_PAGES);
  assert.equal(MAX_PAGES, 10);
});

test('float conversion: ESI floats to integer hundredths, no precision loss, bigint', async () => {
  const cases: [unknown, bigint | null][] = [
    [0.01, 1n], [0.005, 1n], [0.0049, null], [0.004, null], [1.005, 101n], [2.675, 268n], [4.35, 435n], [0.015, 2n],
    [1e12, 100_000_000_000_000n], [123456789012.34, 12_345_678_901_234n], [1e13, 1_000_000_000_000_000n], [10000000000000.01, null],
    [1e-7, null], [1e21, null], [5, 500n], [0, null], [-1, null], [NaN, null], [Infinity, null], ['5', null], [null, null],
  ];
  for (const [p, want] of cases) {
    const got = toHundredths(p);
    assert.equal(got === want, true, `${String(p)} gave ${String(got)}, want ${String(want)}`);
  }
  // A depth price lands as bigint and the engine client prints it as a bare integer token.
  const { clock, book, cache } = priceRig();
  book.set(TRIT, [[order({ order_id: 9007199254740993, type_id: TRIT, price: 123456789012.34, volume_remain: 3 })]]);
  const done = cache.request([TRIT]);
  await clock.advance(0);
  await settled([done]);
  const e = toPriceEntry(cache.cell(TRIT)!, clock.now())!;
  assert.equal(typeof e.unit, 'bigint');
  assert.equal(e.ladder![0]!.orderId, undefined, 'an order id past 2^53 is not trusted and left out');
  const client = join(dirname(fileURLToPath(import.meta.url)), '..', 'static', 'engine', 'client.js');
  const { serializeParams } = await import(pathToFileURL(client).href) as { serializeParams(p: unknown): string };
  assert.equal(serializeParams({ prices: { [TRIT]: e } }), '{"prices":{"34":{"unit":12345678901234,"ladder":[{"price":12345678901234,"qty":3}],"source":"depth"}}}');
});

test('toPriceEntry for each state', async () => {
  const { clock, book, cache, broker } = priceRig({ table: hubTable({ [TRIT]: 4.35, [PYE]: null }) });
  book.expiresIn = 60_000;
  book.set(TRIT, [[order({ order_id: 2, type_id: TRIT, price: 4.6, volume_remain: 5 }), order({ order_id: 1, type_id: TRIT, price: 4.4, volume_remain: 2 })]]);
  const first = cache.request([TRIT, PYE, MEX]);
  assert.equal(toPriceEntry(cache.cell(TRIT)!, clock.now()), null, 'queued: no entry');
  await clock.advance(0);
  await settled([first]);
  // depth: the best ask, the ladder cheapest first, source depth.
  const d = toPriceEntry(cache.cell(TRIT)!, clock.now())!;
  assert.equal(d.source, 'depth');
  assert.equal(d.unit === 440n, true);
  assert.equal(d.ladder!.length === 2 && d.ladder![0]!.price === 440n && d.ladder![0]!.qty === 2n && d.ladder![1]!.price === 460n, true);
  // Empty book, no estimate: depth with no sell order at the hub is no price.
  assert.equal(cache.cell(PYE)!.state, 'depth');
  assert.equal(cache.cell(PYE)!.estimateReason, 'estimate_missing');
  assert.equal(toPriceEntry(cache.cell(PYE)!, clock.now()), null);
  // Not in the table at all.
  assert.equal(cache.cell(MEX)!.estimateReason, 'estimate_missing');
  // Expired depth falls back to the estimate (source top) and a new request queues it again on lane 3.
  await clock.advance(DEPTH_REUSE_MS);
  const old = cache.cell(TRIT)!;
  assert.equal(old.state, 'estimate');
  const top = toPriceEntry(old, clock.now())!;
  assert.equal(top.source === 'top' && top.unit === 435n && top.ladder === undefined, true);
  const n = broker.calls.length;
  const again = cache.request([TRIT]);
  await clock.advance(0);
  await settled([again]);
  assert.equal(broker.calls.length, n + 1);
  assert.equal(cache.cell(TRIT)!.state, 'depth');
  // failed with an estimate: top; none: no entry.
  assert.equal(toPriceEntry({ typeId: 1, state: 'failed', pending: false, estimate: { unit: 7n, asOf: AS_OF, hub: 'jita' }, error: { code: 'x', at: AS_OF } }, clock.now())!.source, 'top');
  assert.equal(toPriceEntry({ typeId: 1, state: 'none', pending: false }, clock.now()), null);
});

test('the cache honours expiresAt: a request inside it calls nothing, one in flight is not asked twice', async () => {
  const { clock, broker, book, cache } = priceRig({ latencyMs: 1_000 });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  const a = cache.request([TRIT]);
  const early = cache.request([TRIT]); // while the estimate is still being read
  await clock.advance(0);
  const b = cache.request([TRIT]); // while depth is in flight
  await clock.advance(1_000);
  await settled([a, early, b]);
  assert.equal(broker.calls.length, 1, 'one call while in flight');
  await clock.advance(DEPTH_REUSE_MS - 1); // the answer came at +1 s; depth is reused for 15 minutes
  const c = cache.request([TRIT]);
  await clock.advance(0);
  await settled([c]);
  assert.equal(broker.calls.length, 1, 'still fresh one millisecond before freshUntil (fetchedAt + 15 min)');
  await clock.advance(1);
  const d = cache.request([TRIT]);
  await clock.advance(1_000);
  await settled([d]);
  assert.equal(broker.calls.length, 2, 'asked again at freshUntil');
});

test('no data namespace (developer folder): state none with estimate_unavailable, and depth still fills', async () => {
  const { clock, book, cache, events } = priceRig({ data: null, latencyMs: 1_000 });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  const done = cache.request([TRIT]);
  await clock.advance(0);
  const c = cache.cell(TRIT)!;
  assert.equal(c.state, 'none');
  assert.equal(c.estimateReason, 'estimate_unavailable');
  assert.equal(c.pending, true);
  assert.equal(toPriceEntry(c, clock.now()), null);
  await clock.advance(1_000);
  await settled([done]);
  assert.equal(cache.cell(TRIT)!.state, 'depth');
  assert.equal(toPriceEntry(cache.cell(TRIT)!, clock.now())!.source, 'depth');
  assert.deepEqual(events.map((e) => e.ids), [[TRIT], [TRIT]]);
});

test('a data namespace that fails or holds a bad table: estimate_failed, depth still fills', async () => {
  for (const kind of ['reject', 'bad'] as const) {
    const { clock, book, cache, data } = priceRig(kind === 'bad' ? { table: { format: 'market-hubs', version: 2 } } : {});
    if (kind === 'reject') data!.reject = Object.assign(new Error('no copy yet'), { code: 'unavailable' });
    book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
    const done = cache.request([TRIT]);
    await clock.advance(0);
    await settled([done]);
    assert.equal(cache.cell(TRIT)!.estimateReason, 'estimate_failed', kind);
    assert.equal(cache.cell(TRIT)!.state, 'depth', kind);
  }
});

// ---- prices: more cases ----

const iso = (ms: number): string => new Date(ms).toISOString();

test('pages that disagree fail the type: page_drift when a later page names another page count; a non-200 on page 2+ fails it too', async () => {
  const { clock, book, cache } = priceRig();
  const three = (t: number): ReturnType<typeof order>[][] =>
    [1, 2, 3].map((i) => [order({ order_id: t * 100 + i, type_id: t, price: 4 + i })]);
  book.set(TRIT, three(TRIT));
  book.pagePages.set(`${TRIT}:2`, 4); // the book grew a page between page 1 and page 2
  book.set(PYE, three(PYE));
  book.pageStatus.set(`${PYE}:3`, 503);
  book.set(MEX, three(MEX));
  book.pagePages.set(`${MEX}:3`, 2); // the book shrank: page 3 says there are two
  const done = cache.request([TRIT, PYE, MEX]);
  await clock.advance(0);
  await settled([done]);
  for (const [t, code] of [[TRIT, 'page_drift'], [PYE, 'esi_503'], [MEX, 'page_drift']] as const) {
    const c = cache.cell(t)!;
    assert.equal(c.state, 'failed', `${t}`);
    assert.equal(c.error!.code, code, `${t}`);
    assert.equal(c.depth, undefined, `${t}: no partial ladder`);
    assert.equal(toPriceEntry(c, clock.now())!.source, 'top', `${t}: the estimate stays`);
  }
});

test('an order on two pages (the book moved between pages) is counted once', async () => {
  const { clock, book, cache } = priceRig();
  book.set(TRIT, [
    [order({ order_id: 1, type_id: TRIT, price: 4.4, volume_remain: 5 }), order({ order_id: 2, type_id: TRIT, price: 4.5, volume_remain: 6 })],
    [order({ order_id: 2, type_id: TRIT, price: 4.5, volume_remain: 6 }), order({ order_id: 3, type_id: TRIT, price: 4.6, volume_remain: 7 })],
  ]);
  const done = cache.request([TRIT]);
  await clock.advance(0);
  await settled([done]);
  const ladder = cache.cell(TRIT)!.depth!.ladder;
  assert.deepEqual(ladder.map((s) => [s.orderId, s.qty]), [[1n, 5n], [2n, 6n], [3n, 7n]]);
});

test('a hub sell order with a non-numeric price or a bad volume_remain fails the type with bad_body; an out-of-range price is skipped', async () => {
  const QTY = 37, NUL = 38, ZERO = 39, NEG = 40, RANGE = 41;
  const { clock, book, cache } = priceRig();
  const good = (t: number) => order({ order_id: t * 10, type_id: t, price: 4.4 });
  book.set(TRIT, [[good(TRIT), order({ order_id: 1, type_id: TRIT, price: '4.4' as unknown as number })]]);
  book.set(PYE, [[good(PYE), order({ order_id: 2, type_id: PYE, price: 4.5, volume_remain: 1.5 })]]);
  book.set(MEX, [[good(MEX), order({ order_id: 3, type_id: MEX, price: 4.5, volume_remain: -1 })]]);
  book.set(QTY, [[good(QTY), order({ order_id: 4, type_id: QTY, price: 4.5, volume_remain: '7' as unknown as number })]]);
  book.set(NUL, [[good(NUL), order({ order_id: 5, type_id: NUL, price: null as unknown as number })]]);
  book.set(ZERO, [[good(ZERO), order({ order_id: 6, type_id: ZERO, price: 0 })]]);
  book.set(NEG, [[good(NEG), order({ order_id: 7, type_id: NEG, price: -1 })]]);
  book.set(RANGE, [[good(RANGE), order({ order_id: 8, type_id: RANGE, price: 0.001 }), order({ order_id: 9, type_id: RANGE, price: 1e16 })]]);
  const done = cache.request([TRIT, PYE, MEX, QTY, NUL, ZERO, NEG, RANGE]);
  await clock.advance(0);
  await settled([done]);
  for (const t of [TRIT, PYE, MEX, QTY, NUL, ZERO, NEG]) {
    const c = cache.cell(t)!;
    assert.equal(c.error?.code, 'bad_body', `${t}`);
    assert.equal(c.depth, undefined, `${t}: no partial ladder`);
  }
  const r = cache.cell(RANGE)!;
  assert.equal(r.state, 'depth');
  assert.deepEqual(r.depth!.ladder.map((s) => s.orderId), [410n], 'the valid prices outside the engine range are skipped');
});

test('an order with 0 units left is no step: type 438 at Jita prices at its best order with units, no error', async () => {
  const recorded = JSON.parse(readFileSync(new URL('../../test/fixtures/zero-unit/type-438.json', import.meta.url), 'utf8')) as Record<string, unknown>[];
  assert.ok(recorded.some((o) => o.volume_remain === 0 && o.price === 908400 && o.location_id === JITA_STATION && o.is_buy_order === false), 'the fixture holds the empty order');
  const orders = recorded.map((o) => ({ location: o.location_id, buy: o.is_buy_order, price: o.price, qty: o.volume_remain, id: o.order_id }));
  const r = stationDepth({ orders, fetchedAt: new Date(T0).toISOString(), expiresAt: new Date(T0 + 300_000).toISOString(), pages: 1 }, JITA_STATION);
  assert.ok(r.ok, 'a read');
  assert.equal(r.depth.ladder[0]!.price, 140_900_000n, 'the best sell is 1,409,000.00, not the empty 908,400');
  assert.ok(r.depth.ladder.every((s) => s.qty >= 1n && s.orderId !== 7502536596n));
  // The same through the cache: the cell prices from depth and carries no error.
  const { clock, book, cache } = priceRig();
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 908_400, volume_remain: 0 }), order({ order_id: 3, type_id: TRIT, price: 0, volume_remain: 0 }), order({ order_id: 2, type_id: TRIT, price: 1_409_000, volume_remain: 11 })]]);
  const done = cache.request([TRIT]);
  await clock.advance(0);
  await settled([done]);
  const c = cache.cell(TRIT)!;
  assert.equal(c.state, 'depth');
  assert.equal(c.error, undefined);
  assert.deepEqual(c.depth!.ladder.map((s) => s.price), [140_900_000n]);
});

test('the estimate wait is bounded: a slow data namespace does not hold depth back, and the late estimate still lands', async () => {
  const { clock, broker, book, cache, events } = priceRig({ dataDelayMs: 30_000 });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  const done = cache.request([TRIT]);
  await clock.advance(ESTIMATE_WAIT_MS - 1);
  assert.equal(broker.calls.length, 0, 'depth waits for the estimate inside the limit');
  assert.equal(cache.cell(TRIT)!.state, 'queued');
  await clock.advance(1);
  await settled([done]);
  assert.equal(broker.calls.length, 1, 'depth goes at the limit');
  assert.equal(cache.cell(TRIT)!.state, 'depth');
  assert.equal(cache.cell(TRIT)!.estimate, undefined);
  assert.equal(cache.cell(TRIT)!.pending, true, 'the estimate read still runs');
  await clock.advance(30_000);
  const c = cache.cell(TRIT)!;
  assert.equal(c.estimate?.unit, 435n, 'the late estimate lands');
  assert.equal(c.state, 'depth', 'depth still wins');
  assert.equal(c.pending, false);
  assert.deepEqual(events.map((e) => e.ids), [[TRIT], [TRIT]]);
  assert.equal(ESTIMATE_WAIT_MS, 3_000);
  // A fast read leaves no limit timer behind.
  const fast = priceRig();
  fast.book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  const f = fast.cache.request([TRIT]);
  await fast.clock.advance(0);
  await settled([f]);
  assert.equal(fast.clock.pending(), 0);
});

test('backoff: a failed type waits FAILED_RETRY_MS, a depth_too_large type waits for page 1 expiresAt', async () => {
  const { clock, broker, book, cache } = priceRig();
  book.expiresIn = 120_000;
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  book.pagesOverride.set(TRIT, 11);
  book.status.set(PYE, 500);
  const ask = async (): Promise<number> => {
    const r = cache.request([TRIT, PYE]);
    await clock.advance(0);
    await settled([r]);
    return broker.calls.length;
  };
  assert.equal(await ask(), 2);
  await clock.advance(FAILED_RETRY_MS - 1);
  assert.equal(await ask(), 2, 'both held');
  await clock.advance(1);
  assert.equal(await ask(), 3, 'the failed type goes again at error.at + FAILED_RETRY_MS');
  assert.equal(cache.cell(PYE)!.error!.at, iso(T0 + FAILED_RETRY_MS));
  await clock.advance(120_000 - FAILED_RETRY_MS - 1);
  assert.equal(await ask(), 3, 'depth_too_large held until page 1 expiresAt; the second failure held again');
  await clock.advance(1);
  assert.equal(await ask(), 5, 'both go again');
  assert.equal(cache.cell(TRIT)!.state, 'estimate');
  assert.equal(FAILED_RETRY_MS, 60_000);
});

test('Jita buy and sell from the market.hubs table: the buy is parsed and both volumes are kept', async () => {
  const table = hubTable({ [TRIT]: 4.35 }, AS_OF, { buy: { [TRIT]: 4.005 }, sellVolume: { [TRIT]: 1200 }, buyVolume: { [TRIT]: 7_500 } });
  const hubs = new HubEstimates(new FakeData(new FakeClock(T0), table), hubOf('jita'));
  const e = (await hubs.read([TRIT])).prices.get(TRIT) as Estimate;
  assert.equal(e.unit, 435n, 'the sell value is where it was');
  assert.equal(e.book?.buy, 401n, 'whole hundredths, half up, like the sell');
  assert.equal(e.book?.sellVolume, 1200);
  assert.equal(e.book?.buyVolume, 7_500);
  assert.equal(e.asOf, AS_OF);
});

test('a missing buy is estimate_missing and the sell stays; a missing sell leaves the type estimate_missing as before', async () => {
  const table = hubTable({ [TRIT]: 4.35, [PYE]: 12.5, [MEX]: null }, AS_OF, { buy: { [TRIT]: null, [PYE]: 0.001, [MEX]: 70 } });
  const hubs = new HubEstimates(new FakeData(new FakeClock(T0), table), hubOf('jita'));
  const { prices, failure } = await hubs.read([TRIT, PYE, MEX]);
  assert.equal(failure, undefined);
  const trit = prices.get(TRIT) as Estimate;
  assert.equal(trit.unit, 435n);
  assert.equal(trit.book?.buy, 'estimate_missing', 'a null buy');
  assert.equal(trit.book?.sellVolume, 1);
  assert.equal(trit.book?.buyVolume, 0);
  assert.equal((prices.get(PYE) as Estimate).book?.buy, 'estimate_missing', 'a buy under half a hundredth is no price');
  assert.equal(prices.get(MEX), 'estimate_missing', 'no sell, no estimate');
});

test('a table with a bad buy side is refused whole: bad_table', async () => {
  type Types = Record<'buy' | 'sellVolume' | 'buyVolume', unknown>;
  const faults: [string, (t: Types) => void][] = [
    ['no buy array', (t) => { delete (t as Partial<Types>).buy; }],
    ['no sellVolume array', (t) => { delete (t as Partial<Types>).sellVolume; }],
    ['no buyVolume array', (t) => { delete (t as Partial<Types>).buyVolume; }],
    ['short buy', (t) => { t.buy = []; }],
    ['long sellVolume', (t) => { t.sellVolume = [1, 1]; }],
    ['short buyVolume', (t) => { t.buyVolume = []; }],
    ['zero buy', (t) => { t.buy = [0]; }],
    ['text buy', (t) => { t.buy = ['4']; }],
    ['negative sellVolume', (t) => { t.sellVolume = [-1]; }],
    ['fractional buyVolume', (t) => { t.buyVolume = [1.5]; }],
    ['null sellVolume', (t) => { t.sellVolume = [null]; }],
  ];
  for (const [name, fault] of faults) {
    const table = hubTable({ [TRIT]: 4.35 }) as { hubs: { types: Types }[] };
    fault(table.hubs[0]!.types);
    const hubs = new HubEstimates(new FakeData(new FakeClock(T0), table), hubOf('jita'));
    const got = await hubs.read([TRIT]);
    assert.equal(got.prices.get(TRIT), 'estimate_failed', name);
    assert.equal(got.failure?.code, 'bad_table', name);
  }
});

test('the cache cell carries the hub buy and volumes with the estimate', async () => {
  const { clock, cache } = priceRig({ table: hubTable({ [TRIT]: 4.35 }, AS_OF, { buy: { [TRIT]: 4 }, buyVolume: { [TRIT]: 9 } }) });
  const done = cache.request([TRIT]);
  await clock.advance(0);
  await settled([done]);
  const book = cache.cell(TRIT)!.estimate?.book;
  assert.equal(book?.buy, 400n);
  assert.equal(book?.buyVolume, 9);
});

test('a hub row with no sell keeps its buy and volumes: still estimate_missing for the sell, the book beside it', async () => {
  const table = hubTable({ [TRIT]: 4.35, [MEX]: null }, AS_OF, { buy: { [MEX]: 70 }, sellVolume: { [MEX]: 0 }, buyVolume: { [MEX]: 9 } });
  const hubs = new HubEstimates(new FakeData(new FakeClock(T0), table), hubOf('jita'));
  const got = await hubs.read([TRIT, PYE, MEX]);
  assert.equal(got.prices.get(MEX), 'estimate_missing', 'sell callers see what they saw');
  assert.equal(got.prices.get(PYE), 'estimate_missing');
  const mex = got.buyOnly?.get(MEX);
  assert.equal(mex?.book.buy, 7000n);
  assert.equal(mex?.book.buyVolume, 9);
  assert.equal(mex?.book.sellVolume, 0);
  assert.equal(mex?.asOf, AS_OF);
  assert.equal(mex?.hub, 'jita');
  assert.equal(got.buyOnly?.has(TRIT), false, 'a row with a sell has its book on the estimate');
  assert.equal(got.buyOnly?.has(PYE), false, 'no row, no book');
});

test('the cache cell carries a sell-less hub book as buyOnly, and drops it when the table no longer says so', async () => {
  const { clock, cache, data } = priceRig({ table: hubTable({ [TRIT]: null }, AS_OF, { buy: { [TRIT]: 4 } }) });
  const ask = async (): Promise<void> => {
    const r = cache.request([TRIT]);
    await clock.advance(0);
    await settled([r]);
  };
  await ask();
  let c = cache.cell(TRIT)!;
  assert.equal(c.estimate, undefined);
  assert.equal(c.estimateReason, 'estimate_missing');
  assert.equal(c.buyOnly?.book.buy, 400n);
  assert.equal(ageMs({ ...c, state: 'none' }, clock.now()), null, 'a buy is not the shown price');
  data!.table = hubTable({ [TRIT]: 4.35 });
  data!.version = 'v2';
  await ask();
  c = cache.cell(TRIT)!;
  assert.equal(c.buyOnly, undefined);
  assert.equal(c.estimate?.unit, 435n);
  // The sell goes again: the earlier estimate does not stay beside the book.
  data!.table = hubTable({ [TRIT]: null }, AS_OF, { buy: { [TRIT]: 3 } });
  data!.version = 'v3';
  await ask();
  c = cache.cell(TRIT)!;
  assert.equal(c.estimate, undefined);
  assert.equal(c.buyOnly?.book.buy, 300n);
  data!.reject = Object.assign(new Error('gone'), { code: 'unavailable' });
  await ask();
  assert.equal(cache.cell(TRIT)!.buyOnly, undefined);
});

test('estimate_failed keeps the host error code and retryAt', async () => {
  const { clock, book, cache, data } = priceRig();
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  data!.reject = Object.assign(new Error('no copy yet'), { code: 'unavailable', retryAt: T0 + 90_000 });
  const ask = async (): Promise<void> => {
    const r = cache.request([TRIT]);
    await clock.advance(0);
    await settled([r]);
  };
  await ask();
  let c = cache.cell(TRIT)!;
  assert.equal(c.estimateReason, 'estimate_failed');
  assert.deepEqual(c.estimateError, { code: 'unavailable', retryAt: iso(T0 + 90_000) });
  // A rejection with no code or retryAt, and a table that fails its checks.
  data!.reject = new Error('boom') as Error & { code: string };
  await ask();
  assert.deepEqual(cache.cell(TRIT)!.estimateError, { code: 'data_error' });
  data!.reject = null;
  data!.table = { format: 'market-hubs', version: 2 };
  data!.version = 'v2';
  await ask();
  assert.deepEqual(cache.cell(TRIT)!.estimateError, { code: 'bad_table' });
  // A good table clears it.
  data!.table = hubTable({ [TRIT]: 4.35 });
  data!.version = 'v3';
  await ask();
  c = cache.cell(TRIT)!;
  assert.equal(c.estimateError, undefined);
  assert.equal(c.estimateReason, undefined);
  assert.equal(c.estimate?.unit, 435n);
});

test('ruling 11: an empty hub book with an estimate gives depthReason no_sell_orders and no entry; the estimate stays for reference', async () => {
  const { clock, book, cache } = priceRig();
  const done = cache.request([TRIT]);
  await clock.advance(0);
  await settled([done]);
  let c = cache.cell(TRIT)!;
  assert.equal(c.state, 'depth');
  assert.equal(c.depthReason, 'no_sell_orders');
  assert.equal(c.estimate?.unit, 435n, 'the estimate stays, for reference only');
  assert.equal(toPriceEntry(c, clock.now()), null, 'no entry, no estimate fallback');
  // Once that depth expires the reason goes with it; orders back on the book clear it.
  await clock.advance(DEPTH_REUSE_MS);
  c = cache.cell(TRIT)!;
  assert.equal(c.state, 'estimate');
  assert.equal(c.depthReason, undefined);
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  const again = cache.request([TRIT]);
  await clock.advance(0);
  await settled([again]);
  assert.equal(cache.cell(TRIT)!.depthReason, undefined);
  assert.equal(toPriceEntry(cache.cell(TRIT)!, clock.now())!.source, 'depth');
});

test('an expiresAt already in the past is floored at now + MIN_EXPIRY_MS', async () => {
  const { clock, book, cache } = priceRig();
  book.expiresIn = -5_000;
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  const done = cache.request([TRIT]);
  await clock.advance(0);
  await settled([done]);
  assert.equal(cache.cell(TRIT)!.depth!.expiresAt, iso(T0 + MIN_EXPIRY_MS));
  assert.equal(cache.cell(TRIT)!.state, 'depth');
  assert.equal(MIN_EXPIRY_MS, 30_000);
});

// ---- adjusted prices, cost indices, security class ----

/** A public ESI stub with scripted bodies per path; every call is recorded with the lane's path and the fake time. */
function feeRig(o: { expiresIn?: number | null } = {}) {
  const clock = new FakeClock(0);
  const calls: string[] = [];
  const bodies = new Map<string, unknown>();
  const fails: string[] = [];
  let status = 200;
  const esi = {
    get: async (p: EsiGetParams): Promise<EsiResult> => {
      calls.push(p.path);
      await Promise.resolve();
      const f = fails.shift();
      if (f) throw Object.assign(new Error(f), { code: f });
      const expiresIn = o.expiresIn === undefined ? 300_000 : o.expiresIn;
      return {
        status, body: bodies.get(p.path), pages: 1, lastModified: null, etag: null,
        expiresAt: expiresIn === null ? null : clock.now() + expiresIn, fromCache: false,
      };
    },
  };
  const gw = new EsiGateway({ esi, clock, timer: clock, bucket: new TokenBucket(clock) });
  const lanes: Array<[Lane, string]> = [];
  const gateway = { get: (lane: Lane, p: EsiGetParams) => { lanes.push([lane, p.path]); return gw.get(lane, p); } };
  const fees = new FeeSource({ gateway, clock, characterId: CHAR });
  return { clock, calls, bodies, fails, fees, lanes, setStatus: (s: number) => { status = s; } };
}

const ADJ_BODY = [{ type_id: 34, adjusted_price: 5.1, average_price: 5 }, { type_id: 35, adjusted_price: 1.005 }, { type_id: 36 }];
const IDX_BODY = [
  { solar_system_id: 30000142, cost_indices: [
    { activity: 'manufacturing', cost_index: 0.0123 }, { activity: 'invention', cost_index: 0.00005 },
    { activity: 'reaction', cost_index: 0.0001 }, { activity: 'researching_material_efficiency', cost_index: 0.1 },
    { activity: 'something_new', cost_index: 0.5 },
  ] },
  { solar_system_id: 30002187, cost_indices: [{ activity: 'copying', cost_index: 1 }] },
];

test('adjusted prices: one call on first read, exact hundredths, entries without a price skipped, no second call inside the hour', async () => {
  const { clock, calls, bodies, fees } = feeRig({ expiresIn: null });
  bodies.set('/markets/prices', ADJ_BODY);
  const r = await fees.adjustedPrices();
  assert.ok(r.ok);
  assert.deepEqual([...r.data], [[34, 510n], [35, 101n]]); // 1.005 -> 101, half up from the text
  assert.equal(typeof r.data.get(34), 'bigint');
  assert.equal(r.fetchedAt, new Date(0).toISOString());
  assert.equal(r.expiresAt, new Date(ADJUSTED_TTL_MS).toISOString());
  await clock.advance(ADJUSTED_TTL_MS - 1);
  await fees.adjustedPrices();
  assert.equal(calls.length, 1, 'a second read inside the hour makes no ESI call');
  await clock.advance(1);
  await fees.adjustedPrices();
  assert.equal(calls.length, 2, 'asks again once the hour is up');
});

test('held for the answer expiresAt when sooner than the hour, floored at MIN_EXPIRY_MS', async () => {
  const a = feeRig({ expiresIn: 300_000 });
  a.bodies.set('/industry/systems', IDX_BODY);
  await a.fees.costIndices();
  await a.clock.advance(299_999);
  await a.fees.costIndices();
  assert.equal(a.calls.length, 1);
  await a.clock.advance(1);
  await a.fees.costIndices();
  assert.equal(a.calls.length, 2);
  const b = feeRig({ expiresIn: -5_000 });
  b.bodies.set('/industry/systems', IDX_BODY);
  const r = await b.fees.costIndices();
  assert.ok(r.ok);
  assert.equal(r.expiresAt, new Date(MIN_EXPIRY_MS).toISOString());
  const c = feeRig({ expiresIn: 7_200_000 });
  c.bodies.set('/industry/systems', IDX_BODY);
  const rc = await c.fees.costIndices();
  assert.ok(rc.ok);
  assert.equal(rc.expiresAt, new Date(ADJUSTED_TTL_MS).toISOString());
});

test('in-flight dedupe: concurrent reads make one call each', async () => {
  const { calls, bodies, fees } = feeRig();
  bodies.set('/markets/prices', ADJ_BODY);
  bodies.set('/industry/systems', IDX_BODY);
  const all = await Promise.all([fees.adjustedPrices(), fees.adjustedPrices(), fees.costIndices(), fees.costIndices()]);
  assert.ok(all.every((r) => r.ok));
  assert.deepEqual([...calls].sort(), ['/industry/systems', '/markets/prices']);
});

test('cost indices: Snapshots.Indices integers (E4), exact half up, unknown activities skipped', async () => {
  const { bodies, fees } = feeRig();
  bodies.set('/industry/systems', IDX_BODY);
  const r = await fees.costIndices();
  assert.ok(r.ok);
  assert.deepEqual(r.data.get(30000142), { '1': 123, '8': 1, '11': 1, '4': 1000 }); // 0.00005 -> 1 (half up), 0.0001 -> 1
  assert.deepEqual(r.data.get(30002187), { '5': 10000 });
  assert.deepEqual(buildIndices(r.data, [{ systemId: 30000142 }, { systemId: 99 }]), { 30000142: { 1: 123, 4: 1000, 8: 1, 11: 1 } });
});

test('an NPC profile cost index override reaches the engine indices like a structure one', () => {
  assert.deepEqual(buildIndices(undefined, [{ systemId: 30000142, kind: 'npc', costIndexE4: { '1': 300 } } as { systemId: number; costIndexE4: Record<string, number> }]), { 30000142: { 1: 300 } });
});

test('per-profile override wins over ESI, covers a wormhole with no ESI row; a system with neither gets no row', async () => {
  const { bodies, fees } = feeRig();
  bodies.set('/industry/systems', IDX_BODY);
  const r = await fees.costIndices();
  assert.ok(r.ok);
  const out = buildIndices(r.data, [
    { systemId: 30000142, costIndexE4: { '1': 250 } },
    { systemId: 31000005, costIndexE4: { '1': 400, '8': 20000 } }, // 20000 is out of the engine's 0..10000: ignored
    { systemId: 31000006 },
  ]);
  assert.deepEqual(out, { 30000142: { 1: 250, 4: 1000, 8: 1, 11: 1 }, 31000005: { 1: 400 } });
  assert.deepEqual(buildIndices(undefined, [{ systemId: 1, costIndexE4: { '1': 5 } }]), { 1: { 1: 5 } });
});

test('two profiles on one system: the order does not undo an override; the first override per activity wins', () => {
  const esi = new Map([[30000142, { '1': 123, '8': 7 }]]) as Parameters<typeof buildIndices>[0];
  const A = { systemId: 30000142, costIndexE4: { '1': 250 } };
  const B = { systemId: 30000142 };
  const C = { systemId: 30000142, costIndexE4: { '1': 999, '8': 40 } };
  assert.deepEqual(buildIndices(esi, [A, B]), { 30000142: { 1: 250, 8: 7 } });
  assert.deepEqual(buildIndices(esi, [B, A]), { 30000142: { 1: 250, 8: 7 } });
  assert.deepEqual(buildIndices(esi, [A, C]), { 30000142: { 1: 250, 8: 40 } }, 'A names activity 1 first; C alone names 8');
  assert.deepEqual(buildIndices(esi, [C, A]), { 30000142: { 1: 999, 8: 40 } });
  // An out-of-range override is no override: the next profile's valid one still applies.
  assert.deepEqual(buildIndices(esi, [{ systemId: 30000142, costIndexE4: { '1': 20000 } }, A]), { 30000142: { 1: 250, 8: 7 } });
});

test('lanes: adjusted prices and cost indices on lane 2, a system lookup on lane 1', async () => {
  const { bodies, fees, lanes } = feeRig();
  bodies.set('/markets/prices', ADJ_BODY);
  bodies.set('/industry/systems', IDX_BODY);
  bodies.set('/universe/systems/30000142', { security_status: 0.9 });
  await Promise.all([fees.adjustedPrices(), fees.costIndices(), fees.systemSecurity(30000142)]);
  assert.deepEqual([...lanes].sort((a, b) => a[1].localeCompare(b[1])), [
    [2, '/industry/systems'], [2, '/markets/prices'], [1, '/universe/systems/30000142'],
  ]);
});

test('cost indices: an unknown activity with an odd value or a malformed entry is skipped, a known one with a bad value fails the body', async () => {
  const a = feeRig();
  a.bodies.set('/industry/systems', [{ solar_system_id: 1, cost_indices: [
    { activity: 'something_new', cost_index: 'n/a' }, { activity: 'other', cost_index: 7 }, null, { cost_index: 0.1 },
    { activity: 'manufacturing', cost_index: 0.01 },
  ] }]);
  const r = await a.fees.costIndices();
  assert.ok(r.ok);
  assert.deepEqual(r.data.get(1), { '1': 100 });
  const b = feeRig();
  b.bodies.set('/industry/systems', [{ solar_system_id: 1, cost_indices: [{ activity: 'copying', cost_index: 'n/a' }] }]);
  const rb = await b.fees.costIndices();
  assert.ok(!rb.ok && rb.error.code === 'bad_body');
});

test('a failed call sets error, drops nothing silently, and backs off 60 s', async () => {
  const { clock, calls, bodies, fails, fees } = feeRig();
  bodies.set('/markets/prices', ADJ_BODY);
  fails.push('unavailable');
  const bad = await fees.adjustedPrices();
  assert.ok(!bad.ok);
  assert.equal(bad.error.code, 'unavailable');
  assert.equal(bad.error.at, new Date(0).toISOString());
  await clock.advance(FAILED_RETRY_MS - 1);
  const still = await fees.adjustedPrices();
  assert.ok(!still.ok);
  assert.equal(calls.length, 1, 'no call inside the backoff');
  assert.ok(!fees.peekAdjusted()!.ok);
  await clock.advance(1);
  const ok = await fees.adjustedPrices();
  assert.ok(ok.ok);
  assert.equal(calls.length, 2);
  // Data that expired and then fails is not served: the error is.
  await clock.advance(300_000);
  fails.push('esi_error');
  const again = await fees.adjustedPrices();
  assert.ok(!again.ok);
  assert.equal(fees.peekAdjusted()!.ok, false);
});

test('a non-200 and a malformed body fail the read: esi_<status>, bad_body', async () => {
  const a = feeRig();
  a.setStatus(503);
  const r1 = await a.fees.costIndices();
  assert.ok(!r1.ok && r1.error.code === 'esi_503');
  for (const bad of [{}, [{ type_id: 34, adjusted_price: -1 }], [{ type_id: 34, adjusted_price: 'x' }], [{ adjusted_price: 1 }], [{ type_id: 34, adjusted_price: 1e300 }]]) {
    const b = feeRig();
    b.bodies.set('/markets/prices', bad);
    const r = await b.fees.adjustedPrices();
    assert.ok(!r.ok && r.error.code === 'bad_body', JSON.stringify(bad));
  }
  for (const bad of [[{ solar_system_id: 1 }], [{ solar_system_id: 1, cost_indices: [{ activity: 'manufacturing', cost_index: 1.5 }] }], [{ solar_system_id: 1, cost_indices: [{ activity: 'manufacturing', cost_index: -0.1 }] }]]) {
    const b = feeRig();
    b.bodies.set('/industry/systems', bad);
    const r = await b.fees.costIndices();
    assert.ok(!r.ok && r.error.code === 'bad_body', JSON.stringify(bad));
  }
});

test('security class: edge cases, half up on the decimal text, float32 doubles read as their float32', () => {
  const cases: Array<[number, string | null]> = [
    [1, 'high'], [0.5, 'high'], [0.45, 'high'], [0.44999998807907104, 'high'], // float32 of 0.45
    [0.449, 'low'], // 0.4 after rounding
    [0.4499999, 'low'], // float32 text 0.4499999: 0.4 after rounding
    [0.05, 'low'], [0.05000000074505806, 'low'], // float32 of 0.05
    [0.04, 'low'], [0.04999999, 'low'], [0.01, 'low'], [1e-9, 'low'], // any positive status is at least low (shown as 0.1)
    [0.0, 'null'], [-0, 'null'], [-0.1, 'null'], [-1, 'null'],
    [Number.NaN, null], [1.5, null], [-1.5, null],
  ];
  for (const [v, want] of cases) assert.equal(securityClass(v), want, String(v));
  assert.equal(securityClass('0.5'), null);
  assert.equal(securityClass(undefined), null);
  assert.equal(float32Text(0.44999998807907104), '0.45');
  assert.equal(float32Text(0.05000000074505806), '0.05');
  assert.equal(float32Text(0.5), '0.5');
});

test('wormhole ids (>= 31000000) are the null class whatever the status', () => {
  assert.equal(securityClass(-0.99, 31000005), 'null');
  assert.equal(securityClass(0.9, 31000005), 'null');
  assert.equal(securityClass(0.9, 31000000), 'null');
  assert.equal(securityClass(0.9, 30999999), 'high');
});

test('system security: lane 1 call, class and status, held and deduped like the rest', async () => {
  const { clock, calls, bodies, fees } = feeRig({ expiresIn: null });
  bodies.set('/universe/systems/30000142', { system_id: 30000142, security_status: 0.9459991455078125 });
  bodies.set('/universe/systems/30002187', { security_status: 0.44999998807907104 });
  bodies.set('/universe/systems/31000005', { security_status: -0.99 });
  bodies.set('/universe/systems/1', { security_status: 'x' });
  const [a, a2, b, w] = await Promise.all([fees.systemSecurity(30000142), fees.systemSecurity(30000142), fees.systemSecurity(30002187), fees.systemSecurity(31000005)]);
  assert.ok(a.ok && a2.ok && b.ok && w.ok);
  assert.equal(a.data.class, 'high');
  assert.equal(b.data.class, 'high');
  assert.equal(w.data.class, 'null');
  assert.equal(calls.length, 3);
  await clock.advance(ADJUSTED_TTL_MS - 1);
  await fees.systemSecurity(30000142);
  assert.equal(calls.length, 3);
  const bad = await fees.systemSecurity(1);
  assert.ok(!bad.ok && bad.error.code === 'bad_body');
});

// ---- A station market from the region orders, both sides, one read per (region, type) ----

const AMARR_REGION = 10000043, OTHER_STATION = 60008950, FORGE_STATION = 60003466;

test('a station market from faked region orders: station filter, buy and sell ladders from one body', async () => {
  const { clock, broker, book, cache, events, lanes } = priceRig();
  const at = { location_id: OTHER_STATION };
  const buy = { ...at, is_buy_order: true };
  book.set(TRIT, [[
    order({ order_id: 1, type_id: TRIT, price: 5.2, volume_remain: 3, ...at }),
    order({ order_id: 2, type_id: TRIT, price: 5.1, volume_remain: 4, ...at }),
    order({ order_id: 3, type_id: TRIT, price: 1.0 }), // a sell at another station
    order({ order_id: 4, type_id: TRIT, price: 4.0, volume_remain: 8, ...buy }),
    order({ order_id: 6, type_id: TRIT, price: 4.5, volume_remain: 2, ...buy }),
    order({ order_id: 5, type_id: TRIT, price: 4.5, volume_remain: 1, ...buy }),
    order({ order_id: 7, type_id: TRIT, price: 99, is_buy_order: true }), // a buy at another station
    order({ order_id: 8, type_id: PYE, price: 98, ...buy }), // another type
    order({ order_id: 9, type_id: TRIT, price: 0.001, ...buy }), // outside the engine range
    order({ order_id: 10, type_id: TRIT, price: 2, is_buy_order: undefined as unknown as boolean, ...at }), // neither side
  ], [
    order({ order_id: 4, type_id: TRIT, price: 4.0, volume_remain: 8, ...buy }), // seen on page 1 too
  ]], AMARR_REGION);
  const market = { region: AMARR_REGION, station: OTHER_STATION };
  assert.equal(cache.marketCell(market, TRIT), undefined);
  const done = cache.requestMarket(market, [TRIT, TRIT]);
  assert.equal(cache.marketCell(market, TRIT)?.pending, true);
  await clock.advance(0);
  await settled([done]);
  assert.deepEqual(broker.calls.map((c) => [c.path, c.query?.type_id, c.query?.page]),
    [['/markets/10000043/orders', TRIT, 1], ['/markets/10000043/orders', TRIT, 2]]);
  assert.deepEqual(lanes, [3, 3]);
  const c = cache.marketCell(market, TRIT)!;
  assert.equal(c.pending, false);
  assert.equal(c.error, undefined);
  assert.deepEqual(c.depth!.ladder.map((x) => [x.orderId, x.price, x.qty]), [[2n, 510n, 4n], [1n, 520n, 3n]]);
  assert.deepEqual(c.depth!.buyLadder!.map((x) => [x.orderId, x.price, x.qty]), [[5n, 450n, 1n], [6n, 450n, 2n], [4n, 400n, 8n]]);
  assert.equal(c.depth!.fetchedAt, iso(T0));
  assert.equal(c.depth!.expiresAt, iso(T0 + 300_000));
  assert.deepEqual(events.map((e) => e.ids), [[TRIT]]);
  assert.equal(cache.cell(TRIT), undefined, 'a market read makes no hub cell');
});

test('(region, type) reuse: a station in the hub region reads the hub body, in flight or fresh, until it expires', async () => {
  const { clock, broker, book, cache } = priceRig({ latencyMs: 1_000 });
  const market = { region: 10000002, station: FORGE_STATION };
  book.set(TRIT, [[
    order({ order_id: 1, type_id: TRIT, price: 4.4 }),
    order({ order_id: 2, type_id: TRIT, price: 4.9, location_id: FORGE_STATION }),
    order({ order_id: 3, type_id: TRIT, price: 3.9, is_buy_order: true }),
  ]]);
  const hub = cache.request([TRIT]);
  await clock.advance(0);
  const mine = cache.requestMarket(market, [TRIT]);
  const mineAgain = cache.requestMarket(market, [TRIT]);
  await clock.advance(1_000);
  await settled([hub, mine, mineAgain]);
  assert.equal(broker.calls.length, 1, 'one read in flight serves both');
  assert.deepEqual(cache.cell(TRIT)!.depth!.ladder.map((x) => x.orderId), [1n]);
  assert.deepEqual(cache.cell(TRIT)!.depth!.buyLadder!.map((x) => x.orderId), [3n]);
  assert.deepEqual(cache.marketCell(market, TRIT)!.depth!.ladder.map((x) => x.orderId), [2n]);
  assert.deepEqual(cache.marketCell(market, TRIT)!.depth!.buyLadder, []);
  // Another station of the region, later but inside the expiry: no call.
  const third = { region: 10000002, station: OTHER_STATION };
  await clock.advance(100_000);
  await settled([cache.requestMarket(third, [TRIT])]);
  assert.equal(broker.calls.length, 1);
  assert.deepEqual(cache.marketCell(third, TRIT)!.depth!.ladder, [], 'its own station, not the market asked first');
  assert.equal(cache.marketCell(third, TRIT)!.depth!.fetchedAt, cache.cell(TRIT)!.depth!.fetchedAt, 'the age of the read, not of the reuse');
  // Another region is another read.
  const far = cache.requestMarket({ region: AMARR_REGION, station: OTHER_STATION }, [TRIT]);
  await clock.advance(1_000);
  await settled([far]);
  assert.equal(broker.calls.length, 2);
  // Past the expiry the market reads again, and the hub then reuses the market's read.
  await clock.advance(DEPTH_REUSE_MS);
  const again = cache.requestMarket(market, [TRIT]);
  await clock.advance(1_000);
  await settled([again]);
  assert.equal(broker.calls.length, 3);
  const after = cache.request([TRIT]);
  await clock.advance(0);
  await settled([after]);
  assert.equal(broker.calls.length, 3);
  assert.equal(cache.cell(TRIT)!.state, 'depth');
});

test('a failed or too large region read is shared by its stations and keeps its own retry time', async () => {
  const { clock, broker, book, cache } = priceRig();
  const market = { region: 10000002, station: FORGE_STATION };
  book.status.set(TRIT, 500);
  book.set(PYE, [[order({ order_id: 1, type_id: PYE, price: 4.4 })]]);
  book.pagesOverride.set(PYE, 11);
  const hub = async (): Promise<void> => { const r = cache.request([TRIT, PYE]); await clock.advance(0); await settled([r]); };
  const mine = async (): Promise<void> => { const r = cache.requestMarket(market, [TRIT, PYE]); await clock.advance(0); await settled([r]); };
  await hub();
  await clock.advance(30_000);
  await mine();
  assert.equal(broker.calls.length, 2);
  assert.deepEqual(cache.marketCell(market, TRIT)!.error, { code: 'esi_500', at: iso(T0) });
  assert.equal(cache.marketCell(market, PYE)!.depthReason, 'depth_too_large');
  assert.equal(cache.marketCell(market, PYE)!.depth, undefined, 'no partial ladder');
  await clock.advance(FAILED_RETRY_MS - 30_000);
  book.status.delete(TRIT);
  await mine();
  assert.equal(broker.calls.length, 3, 'the failed type goes again from the first failure; the too large one waits for its expiry');
  assert.equal(cache.marketCell(market, TRIT)!.error, undefined);
  assert.deepEqual(cache.marketCell(market, TRIT)!.depth!.ladder, []);
});

test('a bad order fails only the market it is at: a bad sell gives bad_body and a later read, a bad buy hides only the buy side', async () => {
  const { clock, broker, book, cache } = priceRig();
  const market = { region: 10000002, station: FORGE_STATION };
  const at = { location_id: FORGE_STATION };
  book.expiresIn = 300_000;
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 }), order({ order_id: 2, type_id: TRIT, price: 4.5, volume_remain: -1, ...at })]]);
  book.set(PYE, [[
    order({ order_id: 3, type_id: PYE, price: 4.4, ...at }),
    order({ order_id: 4, type_id: PYE, price: 4.0, is_buy_order: true, ...at }),
    order({ order_id: 5, type_id: PYE, price: -1, is_buy_order: true, ...at }),
  ]]);
  const ask = async (): Promise<void> => {
    const r = Promise.all([cache.request([TRIT, PYE]), cache.requestMarket(market, [TRIT, PYE])]);
    await clock.advance(0);
    await settled([r]);
  };
  await ask();
  assert.equal(broker.calls.length, 2);
  assert.equal(cache.cell(TRIT)!.state, 'depth', 'the hub station has no bad order');
  assert.deepEqual(cache.marketCell(market, TRIT)!.error, { code: 'bad_body', at: iso(T0) });
  assert.equal(cache.marketCell(market, TRIT)!.depth, undefined);
  const pye = cache.marketCell(market, PYE)!;
  assert.equal(pye.error, undefined);
  assert.deepEqual(pye.depth!.ladder.map((x) => x.orderId), [3n]);
  assert.equal(pye.depth!.buyLadder, undefined, 'unknown, not a shorter ladder');
  book.set(TRIT, [[order({ order_id: 2, type_id: TRIT, price: 4.5, ...at })]]);
  await clock.advance(FAILED_RETRY_MS - 1);
  await ask();
  assert.equal(broker.calls.length, 2);
  await clock.advance(1);
  await ask();
  assert.equal(broker.calls.length, 3, 'the bad read is not kept past the retry time');
  assert.deepEqual(cache.marketCell(market, TRIT)!.depth!.ladder.map((x) => x.orderId), [2n]);
});

// ---- The region reads kept for reuse are bounded ----

/** The region reads the cache keeps and the orders in them. Memory retention shows in no answer, so this reads the private map. */
function retained(cache: PriceCache): { reads: number; orders: number } {
  const held = (cache as unknown as { regions: Map<string, { result?: { book?: { orders: unknown[] } } }> }).regions;
  let orders = 0;
  for (const v of held.values()) orders += v.result?.book?.orders.length ?? 0;
  return { reads: held.size, orders };
}

/** A one-page book of `n` orders: one sell at the hub (its price names the type), the rest at another station. */
const bigBook = (typeId: number, n: number) => [Array.from({ length: n }, (_, i) =>
  order({ order_id: typeId * 10_000 + i, type_id: typeId, price: typeId, ...(i === 0 ? {} : { location_id: FORGE_STATION }) }))];

const typesFrom = (first: number, n: number): number[] => Array.from({ length: n }, (_, i) => first + i);

test('a long run of type reads keeps at most MAX_HELD_ORDERS orders, the latest reads still reused', async () => {
  const { clock, broker, book, cache } = priceRig();
  book.expiresIn = 3_600_000;
  const types = typesFrom(1000, 60);
  for (const t of types) book.set(t, bigBook(t, 5_000));
  let most = 0;
  cache.on(() => { most = Math.max(most, retained(cache).orders); });
  for (const t of types) {
    const r = cache.requestMarket({ region: 10000002, station: JITA_STATION }, [t]);
    await clock.advance(1_000);
    await settled([r]);
  }
  assert.ok(most <= MAX_HELD_ORDERS, `held ${most} orders`);
  assert.ok(most > MAX_HELD_ORDERS - 5_000, `the reads are still kept for reuse: ${most}`);
  const third = { region: 10000002, station: FORGE_STATION };
  const latest = cache.requestMarket(third, [types.at(-1)!]);
  await clock.advance(1_000);
  await settled([latest]);
  assert.equal(broker.calls.length, 60, 'the latest read is reused');
  const oldest = cache.requestMarket(third, [types[0]!]);
  await clock.advance(1_000);
  await settled([oldest]);
  assert.equal(broker.calls.length, 61, 'the oldest read was dropped and is asked again, once');
});

test('expired region reads are removed when another read lands', async () => {
  const { clock, book, cache } = priceRig();
  const market = { region: 10000002, station: JITA_STATION };
  const read = async (ids: number[]): Promise<void> => { const r = cache.requestMarket(market, ids); await clock.advance(20_000); await settled([r]); };
  const types = typesFrom(1000, 10);
  for (const t of types) book.set(t, bigBook(t, 3));
  book.status.set(1000, 500);
  book.pagesOverride.set(1001, 11);
  await read(types);
  assert.equal(retained(cache).reads, 10);
  await clock.advance(DEPTH_REUSE_MS);
  await read([TRIT]);
  assert.equal(retained(cache).reads, 1, 'books, the failure and the too large read are gone');
});

test('several hundred types keep every row its price, with no second read', async () => {
  const { clock, broker, book, cache } = priceRig();
  book.expiresIn = 3_600_000;
  const types = typesFrom(1000, 400);
  // 240 000 orders: more than the cache keeps.
  for (const t of types) book.set(t, bigBook(t, 600));
  const priced = (): number => types.filter((t) => {
    const c = cache.cell(t);
    return c?.state === 'depth' && c.depth!.ladder.length === 1 && c.depth!.ladder[0]!.price === BigInt(t) * 100n;
  }).length;
  const first = cache.request(types);
  await clock.advance(500_000);
  await settled([first]);
  assert.equal(broker.calls.length, 400);
  assert.equal(priced(), 400);
  const again = cache.request(types);
  await clock.advance(500_000);
  await settled([again]);
  assert.equal(broker.calls.length, 400, 'no read again');
  assert.equal(priced(), 400);
});

// ---- The order-book share and the rest: two buckets on a host that counts them apart ----

test('the client buckets are the broker\'s: sizes, rate, texts and the first version with the order-book share', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
  const go = readFileSync(join(root, 'cynod', 'internal', 'broker', 'budget.go'), 'utf8');
  const num = (name: string): number => Number(new RegExp(`^\\s*${name}\\s*=\\s*(\\d+)\\b`, 'm').exec(go)?.[1]);
  assert.deepEqual([BURST, RATE_PER_SECOND, ORDER_BURST, MAX_IN_FLIGHT], [num('ShareBurst'), num('ShareRate'), num('MarketOrderBurst'), num('MaxInFlight')]);
  assert.ok(go.includes(`apperr.New(apperr.RateLimited, "${SHARE_MESSAGE}")`));
  const api = readFileSync(join(root, 'packages', 'plugin-api', 'src', 'index.ts'), 'utf8');
  assert.equal(MARKET_ORDER_SHARE_API, /MARKET_ORDER_SHARE_API = '([\d.]+)'/.exec(api)?.[1]);
  assert.deepEqual(['1.36.0', '1.37.0', '1.37', '1.100.0', '2.0.0', '0.99.0', '', 'x', undefined].map((v) => apiAtLeast(v, MARKET_ORDER_SHARE_API)),
    [false, true, true, true, true, false, false, false, false]);
});

const many = (n: number): EsiGetParams[] => Array.from({ length: n }, (_, i) => depth(1_000 + i));

test('host 1.37.0: 250 books and 20 other calls go without a wait', async () => {
  const { clock, broker, gw } = rig({ orderShare: true });
  const all = [...many(251).map((p) => gw.get(3, p)), ...Array.from({ length: 21 }, (_, i) => gw.get(1, system(i)))];
  await clock.advance(0);
  assert.equal(broker.calls.filter((c) => c.path.endsWith('/orders')).length, 250);
  assert.equal(broker.calls.filter((c) => c.path.startsWith('/universe/')).length, 20);
  await clock.advance(1_000);
  await settled(all);
  assert.equal(broker.refusals, 0);
});

test('host 1.36.0: books and other calls share 20', async () => {
  const { clock, broker, gw } = rig({ orderShare: false });
  const all = [...many(15).map((p) => gw.get(3, p)), ...Array.from({ length: 15 }, (_, i) => gw.get(1, system(i)))];
  await clock.advance(0);
  assert.equal(broker.calls.length, 20);
  await clock.advance(10_000);
  await settled(all);
  assert.equal(broker.refusals, 0);
});

test('the host version arrives late: until then books and the rest share 20, then the books go on with what is left of 250', async () => {
  const clock = new FakeClock(0), broker = new FakeBroker(clock, 0, { orderShare: true });
  let tell!: (v: boolean) => void;
  const gw = new EsiGateway({ esi: broker, clock, timer: clock, orderShare: new Promise<boolean>((r) => { tell = r; }) });
  const all = many(300).map((p) => gw.get(3, p));
  await clock.advance(0);
  assert.equal(broker.calls.length, 20);
  tell(true);
  await clock.advance(0);
  assert.equal(broker.calls.length, 250);
  await clock.advance(50_000);
  await settled(all);
  assert.equal(broker.refusals, 0, 'the calls sent before count in the order-book share');
});

test('a host version that is never told, or cannot be read, keeps the one share of 20', async () => {
  for (const told of [() => new Promise<boolean>(() => {}), () => Promise.reject(new Error('x'))]) {
    const orderShare = told();
    const clock = new FakeClock(0), broker = new FakeBroker(clock);
    const gw = new EsiGateway({ esi: broker, clock, timer: clock, orderShare });
    const all = many(30).map((p) => gw.get(3, p));
    await clock.advance(0);
    assert.equal(broker.calls.length, 20);
    await clock.advance(10_000);
    await settled(all);
    assert.equal(broker.refusals, 0);
  }
});

test('a refused book leaves the other bucket\'s tokens and calls alone, and the other way round', async () => {
  for (const of of ['orders', 'public'] as const) {
    const { clock, broker, bucket, gw } = rig({ orderShare: true });
    broker.drain(250, of);
    const refused = of === 'orders' ? gw.get(3, depth(34)) : gw.get(1, system(1));
    await clock.advance(0);
    assert.equal(broker.refusals, 1);
    assert.deepEqual([bucket.tokens(), gw.orders.tokens()], of === 'orders' ? [20, 0] : [0, 250]);
    const others = Array.from({ length: 20 }, (_, i) => (of === 'orders' ? gw.get(1, system(i)) : gw.get(3, depth(100 + i))));
    await clock.advance(0);
    await settled(others);
    assert.equal(gw.waiting(), 1, 'the refused call waits');
    await clock.advance(1_000);
    await settled([refused]);
    assert.equal(broker.refusals, 1);
  }
});

test('an empty small bucket does not stop the books; within a bucket the lane order stays', async () => {
  const { clock, broker, gw } = rig({ orderShare: true });
  const small = [...Array.from({ length: 21 }, (_, i) => gw.get(1, system(i))), gw.get(2, ADJUSTED), gw.get(3, { characterId: CHAR, path: '/universe/types/34' })];
  const books = many(60).map((p) => gw.get(3, p));
  await clock.advance(0);
  await settled(books);
  assert.equal(gw.waiting(), 3);
  await clock.advance(3_000);
  await settled(small);
  assert.deepEqual(broker.calls.slice(-3).map((c) => c.path), ['/universe/systems/20', '/markets/prices', '/universe/types/34']);
});

test('the host\'s own limit of calls a second (rate_limited with the method name) costs no bucket its tokens: the calls go again after one period', async () => {
  const { clock, broker, bucket, gw } = rig({ orderShare: true });
  broker.failNext.push(FakeBroker.error('rate_limited', 'esi.get'));
  const all = many(10).map((p) => gw.get(3, p));
  await clock.advance(0);
  const sent = broker.calls.length;
  assert.ok(sent <= MAX_IN_FLIGHT, `${sent} sent`);
  await clock.advance(999);
  assert.equal(broker.calls.length, sent, 'the limit counts every call of the plugin, so none goes before');
  assert.ok(gw.orders.tokens() >= 246);
  await clock.advance(1);
  await settled(all);
  assert.equal(bucket.tokens(), 20);
});

test('withdrawn: a waiting call goes with code withdrawn, spends no token and keeps the order; a call already sent is not touched', async () => {
  const { clock, broker, gw } = rig({ latencyMs: 100, orderShare: true });
  const ac = new AbortController();
  const jobs = many(10).map((p) => gw.get(3, p, { signal: ac.signal }));
  const kept = gw.get(3, depth(9));
  await clock.advance(0);
  assert.equal(broker.calls.length, MAX_IN_FLIGHT);
  const said = jobs.map((j) => j.then(() => 'answer', (e: { code?: string }) => e.code));
  ac.abort();
  await clock.advance(200);
  assert.deepEqual(await Promise.all(said), [...Array(4).fill('answer'), ...Array(6).fill('withdrawn')]);
  await settled([kept]);
  assert.equal(broker.calls.length, 5);
  assert.equal(gw.orders.tokens(), 245);
  await assert.rejects(gw.get(3, depth(1), { signal: ac.signal }), (e: { code?: string }) => e.code === 'withdrawn');
  assert.equal(gw.answered(), 5, 'a withdrawn call is no answer');
});

test('withdrawn while it was out and then refused for the share: it does not go again', async () => {
  const { clock, broker, gw } = rig({ latencyMs: 0, orderShare: true });
  broker.drain(250, 'orders');
  const ac = new AbortController();
  const job = gw.get(3, depth(34), { signal: ac.signal }).then(() => 'answer', (e: { code?: string }) => e.code);
  await Promise.resolve();
  ac.abort();
  await clock.advance(5_000);
  assert.equal(await job, 'withdrawn');
  assert.equal(broker.calls.length, 0);
});

test('books slow down as they fail: from 3 failures in the window 2 at once, from 8 one at a time, then 4 again', async () => {
  const clock = new FakeClock(0);
  let out = 0, bad = 0;
  const seen: Array<[number, number]> = [];
  const gw = new EsiGateway({ clock, timer: clock, orderShare: true, esi: { get: () => new Promise((res) => {
    out++;
    seen.push([bad, out]);
    clock.set(() => { out--; const status = bad < 8 ? 504 : 200; if (status === 504) bad++; res({ status, body: null, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }); }, 1_000);
  }) } });
  const jobs = many(20).map((p) => gw.get(3, p));
  await clock.advance(30_000);
  await settled(jobs);
  const most = (from: number, to: number): number => Math.max(...seen.filter(([b]) => b >= from && b < to).map(([, n]) => n));
  // `bad` counts on the server; the gateway knows of a failure a moment later, so the first call after it may still go at the old pace.
  assert.equal(most(0, 1), 4);
  assert.equal(most(5, 8), 2);
  assert.equal(Math.max(...seen.slice(-8).map(([, n]) => n)), 1);
  await clock.advance(FAILED_WINDOW_MS);
  seen.length = 0;
  const again = many(8).map((p) => gw.get(3, p));
  await clock.advance(5_000);
  await settled(again);
  assert.equal(Math.max(...seen.map(([, n]) => n)), 4);
});

test('170 books of which ten answer 504 stay under the broker\'s pause', async () => {
  let left = 10;
  const { clock, gw, failedAt, sent, worst } = failingEsi((path) => (path.endsWith('/orders') && left-- > 0 ? 504 : 200));
  const jobs = many(170).map((p) => gw.get(3, p));
  await clock.advance(300_000);
  await settled(jobs);
  assert.equal(sent.length, 170);
  assert.equal(failedAt.length, 10);
  assert.ok(worst() < BROKER_ERRORS);
  assert.equal(gw.errorPausedUntil, 0);
});

test('340 books, two regions of 170: the last goes out after 90 s and none is refused', async () => {
  const { clock, broker, gw } = rig({ latencyMs: 0, orderShare: true });
  const jobs = [10000002, 10000043].flatMap((region) => many(170).map((p) => gw.get(3, { ...p, path: `/markets/${region}/orders` })));
  await clock.advance(120_000);
  await settled(jobs);
  assert.equal(broker.calls.at(-1)!.at, 90_000);
  assert.equal(broker.refusals, 0);
});

// ---- Structure markets: /markets/structures/{id}, read per character on lane 3 ----

test('a job with its own bucket takes its token there, not from the public share; its rate refusal empties only that bucket', async () => {
  const { clock, broker, bucket, gw } = rig();
  const own = new TokenBucket(clock, { capacity: 2 });
  const a = gw.get(3, depth(34), { bucket: own });
  const b = gw.get(3, depth(35), { bucket: own });
  await clock.advance(0);
  await settled([a, b]);
  assert.equal(own.tokens(), 0);
  assert.equal(bucket.tokens(), 20, 'the public share is untouched');
  const c = gw.get(3, depth(36), { bucket: own });
  await clock.advance(999);
  assert.equal(broker.calls.length, 2, 'waits for its own bucket');
  await clock.advance(1);
  await settled([c]);
  assert.equal(broker.calls.length, 3);
  await clock.advance(2_000);
  broker.drain(20);
  const d = gw.get(3, depth(37), { bucket: own });
  await clock.advance(0);
  assert.equal(broker.refusals, 1);
  assert.equal(own.tokens(), 0, 'the refusal empties the job bucket');
  assert.equal(gw.pausedUntil, 0, 'no whole-gateway pause for a per-character refusal');
  assert.equal(bucket.tokens(), 20);
  assert.equal(gw.waiting(3), 1, 'the refused job waits again');
  await clock.advance(30_000);
  await settled([d]);
});

const STRUCT = 1035000007946;
const CA = 90000001, CB = 90000002;
type Reply = EsiResult | Error;

/** A scripted host `esi.get` for the structure route: `reply` answers each call; `latencyMs` > 0 answers on the fake clock (a function: per call). */
class StructPort {
  readonly calls: Array<{ at: number; characterId: number; path: string; query?: EsiGetParams['query'] }> = [];
  inFlight = 0;
  maxInFlight = 0;
  constructor(private readonly clock: FakeClock, public reply: (p: EsiGetParams) => Reply, private readonly latencyMs: number | ((p: EsiGetParams) => number) = 0) {}
  get = (p: EsiGetParams): Promise<EsiResult> => {
    this.calls.push({ at: this.clock.now(), characterId: p.characterId, path: p.path, ...(p.query ? { query: p.query } : {}) });
    const r = this.reply(p);
    const out = (): Promise<EsiResult> => (r instanceof Error ? Promise.reject(r) : Promise.resolve(r));
    const ms = typeof this.latencyMs === 'number' ? this.latencyMs : this.latencyMs(p);
    if (ms <= 0) return out();
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    return new Promise((res) => { this.clock.set(() => { this.inFlight--; res(out()); }, ms); });
  };
}

const answer = (body: unknown, o: { status?: number; pages?: number | null; expiresAt?: number | null } = {}): EsiResult => ({
  status: o.status ?? 200, body, pages: o.pages === undefined ? null : o.pages, lastModified: null, etag: null,
  expiresAt: o.expiresAt === undefined ? null : o.expiresAt, fromCache: false,
});
const sorder = (id: number, type: number, price: number, o: { buy?: boolean; vol?: number; at?: number } = {}) => ({
  order_id: id, type_id: type, location_id: o.at ?? STRUCT, is_buy_order: o.buy ?? false, price, volume_remain: o.vol ?? 10,
  duration: 90, issued: AS_OF, min_volume: 1, range: 'station',
});
/** Answers page n (no `page` query is page 1) from `pages`, each naming the page count. */
const byPage = (pages: unknown[][], o: { expiresAt?: number } = {}) => (p: EsiGetParams): Reply => {
  const n = Number(p.query?.page ?? 1);
  return answer(pages[n - 1], { pages: pages.length, ...(o.expiresAt === undefined ? {} : { expiresAt: o.expiresAt }) });
};
const status = (s: number) => (): Reply => answer(null, { status: s });

function structRig(reply: (p: EsiGetParams) => Reply, o: { chars?: number[]; granted?: boolean; latencyMs?: number | ((p: EsiGetParams) => number) } = {}) {
  const clock = new FakeClock(T0);
  resetBudgetForTests(); // the shared window of failed answers (src/facilities/budget.ts) runs on this rig's clock, empty at start
  const port = new StructPort(clock, reply, o.latencyMs ?? 0);
  const gw = new EsiGateway({ esi: port, clock, timer: clock });
  const st = { chars: o.chars ?? [CA], granted: o.granted ?? true, grantedCalls: 0 };
  const m = new StructureMarkets({
    gateway: gw, clock,
    granted: async () => { st.grantedCalls++; return st.granted; },
    characters: () => st.chars,
    windowNow: clock.now,
  });
  const events: Array<{ structureId: number; typeIds: readonly number[] }> = [];
  m.on((structureId, typeIds) => { events.push({ structureId, typeIds }); });
  const ask = async (typeIds: number[], structureId = STRUCT): Promise<void> => {
    const r = m.request(structureId, typeIds);
    await clock.advance(0);
    await settled([r]);
  };
  return { clock, port, gw, m, st, events, ask };
}

test('the structure scope and limits are the brief values', () => {
  assert.equal(STRUCTURE_MARKETS_SCOPE, 'esi-markets.structure_markets.v1');
  assert.equal(MAX_STRUCTURE_PAGES, 30);
  assert.equal(STRUCTURE_FRESH_MS, 300_000);
  assert.equal(NO_ACCESS_MS, 6 * 3600_000);
  assert.equal(STRUCTURE_GONE_MS, 24 * 3600_000);
});

test('paging: page 1 has no page query, the later pages carry theirs, lane 3, the character bucket, not the public share', async () => {
  const pages = [
    [sorder(1, TRIT, 4.5), sorder(2, PYE, 9)],
    [sorder(3, TRIT, 4.2), sorder(4, TRIT, 4.0, { buy: true })],
    [sorder(5, TRIT, 4.8, { at: 60003760 })],
  ];
  const { clock, port, gw, m, events } = structRig(byPage(pages), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(0);
  assert.equal(m.cell(STRUCT, TRIT)!.pending, true);
  await clock.advance(5_000);
  await settled([r]);
  assert.equal(port.calls.length, 3);
  assert.equal(port.calls[0]!.query, undefined, 'page 1 goes without page');
  assert.deepEqual(port.calls.map((c) => c.query?.page), [undefined, 2, 3]);
  assert.ok(port.calls.every((c) => c.path === `/markets/structures/${STRUCT}` && c.characterId === CA));
  assert.equal(gw.bucket.tokens(), 20, 'the public share is not spent on an authenticated route');
  const c = m.cell(STRUCT, TRIT)!;
  assert.equal(c.pending, false);
  assert.equal(c.state, 'ok');
  assert.deepEqual(c.depth!.ladder.map((x) => x.orderId), [3n, 1n], 'only orders at the structure, cheapest first');
  assert.deepEqual(c.depth!.buyLadder!.map((x) => x.orderId), [4n]);
  assert.equal(c.depth!.pages, 3);
  assert.deepEqual(events, [{ structureId: STRUCT, typeIds: [TRIT] }]);
});

/** `n` pages of one Tritanium sell order each, order id = page number. */
const onePerPage = (n: number): unknown[][] => Array.from({ length: n }, (_, i) => [sorder(i + 1, TRIT, 4 + i / 100)]);
const pageOf = (p: EsiGetParams): number => Number(p.query?.page ?? 1);
/** The free slots of the shared window at `now` (takes them all and gives them back). */
const freeSlots = (now: number): number => {
  const got = [];
  for (let t = takeSlot(now); 'open' in t; t = takeSlot(now)) got.push(t);
  got.forEach(freeSlot);
  return got.length;
};

test(`the pages after page 1 go ${PAGES_IN_FLIGHT} at a time, and leave a call free for the other reads`, async () => {
  assert.equal(PAGES_IN_FLIGHT, MAX_IN_FLIGHT - 1);
  const { clock, port, m } = structRig(byPage(onePerPage(9)), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(499);
  assert.equal(port.calls.length, 1, 'page 1 names the page count first');
  await clock.advance(1_501);
  await settled([r]);
  assert.deepEqual(port.calls.map((c) => c.at - T0), [0, 500, 500, 500, 1_000, 1_000, 1_000, 1_500, 1_500]);
  assert.equal(port.maxInFlight, PAGES_IN_FLIGHT);
  assert.deepEqual(m.cell(STRUCT, TRIT)!.depth!.ladder.map((x) => Number(x.orderId)), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(freeSlots(clock.now()), FAILED_MAX, 'every slot is given back');
});

test('a long structure read keeps to the character share: 20 calls, then one a second', async () => {
  const { clock, port, m } = structRig(byPage(onePerPage(MAX_STRUCTURE_PAGES)), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(10_500);
  await settled([r]);
  assert.equal(m.cell(STRUCT, TRIT)!.depth!.ladder.length, MAX_STRUCTURE_PAGES);
  port.calls.forEach((c, i) => assert.ok(i + 1 <= 20 + Math.floor((c.at - T0) / 1_000), `call ${i + 1} at ${c.at - T0} ms`));
  assert.ok(port.maxInFlight <= PAGES_IN_FLIGHT);
});

test('the first page that fails is the answer of the read: no page not yet sent goes, the pages still out change nothing', async () => {
  const cases: Array<[string, Reply, string, string | undefined]> = [
    ['500', answer(null, { status: 500 }), 'failed', 'esi_500'],
    ['404', answer(null, { status: 404 }), 'failed', 'esi_404'],
    ['throw', FakeBroker.error('esi_timeout'), 'failed', 'esi_timeout'],
    ['bad body', answer([{ type_id: 0 }], { pages: 12 }), 'failed', 'bad_body'],
    ['drift', answer([sorder(3, TRIT, 1)], { pages: 13 }), 'failed', 'page_drift'],
    ['403', answer(null, { status: 403 }), 'no_access', undefined],
  ];
  for (const [name, bad, state, code] of cases) {
    // Page 3 fails first; page 2 is refused and page 4 names another count, both later.
    const reply = (p: EsiGetParams): Reply => {
      const n = pageOf(p);
      return n === 3 ? bad : n === 2 ? answer(null, { status: 403 }) : n === 4 ? answer([], { pages: 99 }) : byPage(onePerPage(12))(p);
    };
    const { clock, port, gw, m, events } = structRig(reply, { latencyMs: (p) => (pageOf(p) === 3 ? 100 : 500) });
    const r = m.request(STRUCT, [TRIT]);
    await clock.advance(600);
    await settled([r]);
    const c = m.cell(STRUCT, TRIT)!;
    assert.deepEqual([c.state, c.error?.code, c.depth], [state, code, undefined], name);
    await clock.advance(5_000);
    assert.deepEqual(port.calls.map((x) => x.query?.page ?? 1), [1, 2, 3, 4], `${name}: no page after the failure`);
    assert.deepEqual(m.cell(STRUCT, TRIT), c, `${name}: the late answers change nothing`);
    assert.equal(events.length, 1, name);
    assert.equal(gw.waiting(), 0, name);
    const failed = name === 'bad body' || name === 'drift' ? 1 : 2; // the late 403, and page 3 when ESI or the host failed it
    assert.equal(freeSlots(clock.now()), FAILED_MAX - failed, `${name}: only the failed answers keep a slot`);
  }
});

test('a refusal that comes after another page ended the read still blocks the pair: the next read does not ask with that character', async () => {
  const { clock, port, m } = structRig((p) => (pageOf(p) === 3 ? answer(null, { status: 500 }) : pageOf(p) === 2 ? answer(null, { status: 403 }) : byPage(onePerPage(12))(p)), { latencyMs: (p) => (pageOf(p) === 3 ? 100 : 500) });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(600);
  await settled([r]);
  assert.equal(m.cell(STRUCT, TRIT)!.error!.code, 'esi_500', 'the first failure is the answer');
  await clock.advance(STRUCTURE_RETRY_MS);
  const sent = port.calls.length, again = m.request(STRUCT, [TRIT]);
  await clock.advance(2_000);
  await settled([again]);
  assert.equal(port.calls.length, sent, 'nothing is asked');
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'no_access');
});

test('pages that wait for a token when a page fails are withdrawn: never sent, their slots given back', async () => {
  const { clock, port, gw, m } = structRig((p) => (pageOf(p) === 20 ? answer(null, { status: 500 }) : byPage(onePerPage(30))(p)), { latencyMs: 100 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(750);
  assert.equal(port.calls.length, 20, 'the share is spent');
  assert.equal(gw.waiting(3), 2, 'two pages wait for a token');
  await clock.advance(50);
  await settled([r]);
  assert.equal(m.cell(STRUCT, TRIT)!.error!.code, 'esi_500');
  assert.equal(gw.waiting(), 0);
  await clock.advance(10_000);
  assert.equal(port.calls.length, 20);
  assert.equal(freeSlots(clock.now()), FAILED_MAX - 1);
});

test('with little room left in the shared window the pages wait for each other instead of failing the read', async () => {
  const { clock, port, m } = structRig(byPage(onePerPage(9)), { latencyMs: 500 });
  for (let i = 0; i < FAILED_MAX - 2; i++) { const s = takeSlot(clock.now()); assert.ok('open' in s); closeSlot(s, clock.now()); }
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(5_000);
  await settled([r]);
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'ok');
  assert.equal(port.maxInFlight, 2, 'only two slots were free');
});

test('two structures read at once share the calls and both land', async () => {
  const at = (p: EsiGetParams): number => Number(p.path.split('/')[3]);
  const { clock, port, m } = structRig((p) => byPage(Array.from({ length: 8 }, (_, i) => [sorder(i + 1, TRIT, 4 + i, { at: at(p) })]))(p), { latencyMs: 500 });
  const r = [m.request(STRUCT, [TRIT]), m.request(STRUCT + 1, [TRIT])];
  await clock.advance(6_000);
  await settled(r);
  for (const s of [STRUCT, STRUCT + 1]) assert.equal(m.cell(s, TRIT)!.depth!.ladder.length, 8);
  assert.ok(port.maxInFlight <= MAX_IN_FLIGHT);
  assert.equal(freeSlots(clock.now()), FAILED_MAX);
});

test('an order on two pages counts once, the copy of the lower page, whatever order the pages land in; the set expires with its earliest page', async () => {
  const pages = [[sorder(1, TRIT, 9)], [sorder(7, TRIT, 5, { vol: 10 })], [sorder(7, TRIT, 5, { vol: 4 }), sorder(8, TRIT, 6)]];
  const expires = [T0 + 200_000, T0 + 190_000, T0 + 120_000];
  for (const slow of [2, 3]) {
    const { clock, m } = structRig((p) => answer(pages[pageOf(p) - 1], { pages: 3, expiresAt: expires[pageOf(p) - 1]! }), { latencyMs: (p) => (pageOf(p) === slow ? 900 : 100) });
    const r = m.request(STRUCT, [TRIT]);
    await clock.advance(2_000);
    await settled([r]);
    const d = m.cell(STRUCT, TRIT)!.depth!;
    assert.deepEqual(d.ladder.map((x) => [Number(x.orderId), Number(x.qty)]), [[7, 10], [8, 10], [1, 10]], `page ${slow} last`);
    assert.equal(d.expiresAt, iso(T0 + 120_000));
  }
});

test('a structure read that fails keeps the orders read before, as a station does; a refusal drops them', async () => {
  let reply: (p: EsiGetParams) => Reply = byPage([[sorder(1, TRIT, 4.5)]]);
  const { clock, m, ask } = structRig((p) => reply(p));
  await ask([TRIT, PYE]);
  const was = m.cell(STRUCT, TRIT)!.depth!;
  reply = status(500);
  await clock.advance(STRUCTURE_FRESH_MS + 1_000);
  await ask([TRIT, PYE]);
  const c = m.cell(STRUCT, TRIT)!;
  assert.equal(c.state, 'failed');
  assert.ok(c.error !== undefined, 'the failure is told');
  assert.deepEqual(c.depth, was, 'the orders and their age stay');
  await clock.advance(61_000);
  await ask([TRIT, PYE]);
  assert.deepEqual(m.cell(STRUCT, TRIT)!.depth, was, 'after a second failure too');
  reply = status(403);
  await clock.advance(61_000);
  await ask([TRIT, PYE]);
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'no_access');
  assert.equal(m.cell(STRUCT, TRIT)!.depth, undefined);
});

test('one read set serves every type; it is fresh for STRUCTURE_FRESH_MS when Expires names nothing', async () => {
  const { clock, port, m, ask } = structRig(byPage([[sorder(1, TRIT, 4.5), sorder(2, PYE, 9)]]));
  await ask([TRIT, PYE]);
  assert.equal(port.calls.length, 1);
  await ask([MEX]);
  assert.equal(port.calls.length, 1, 'another type reads the same set');
  assert.equal(m.cell(STRUCT, MEX)!.state, 'ok');
  assert.deepEqual(m.cell(STRUCT, MEX)!.depth!.ladder, [], 'no order of the type: an empty ladder');
  assert.deepEqual(m.cell(STRUCT, PYE)!.depth!.ladder.map((x) => x.orderId), [2n]);
  await clock.advance(STRUCTURE_FRESH_MS - 1);
  await ask([TRIT]);
  assert.equal(port.calls.length, 1);
  await clock.advance(1);
  await ask([TRIT]);
  assert.equal(port.calls.length, 2);
});

test('Expires wins over the default freshness, floored at MIN_EXPIRY_MS', async () => {
  const { clock, port, ask } = structRig(byPage([[sorder(1, TRIT, 4.5)]], { expiresAt: T0 + 120_000 }));
  await ask([TRIT]);
  await clock.advance(119_999);
  await ask([TRIT]);
  assert.equal(port.calls.length, 1);
  await clock.advance(1);
  await ask([TRIT]);
  assert.equal(port.calls.length, 2);
  const past = structRig(byPage([[sorder(1, TRIT, 4.5)]], { expiresAt: T0 - 1 }));
  await past.ask([TRIT]);
  await past.clock.advance(MIN_EXPIRY_MS - 1);
  await past.ask([TRIT]);
  assert.equal(past.port.calls.length, 1);
});

test(`page cap: ${MAX_STRUCTURE_PAGES + 1} pages gives too_large after one call and no ladder; ${MAX_STRUCTURE_PAGES} pages are read in full`, async () => {
  const big = structRig(() => answer([sorder(1, TRIT, 4.5)], { pages: MAX_STRUCTURE_PAGES + 1, expiresAt: T0 + 200_000 }));
  await big.ask([TRIT]);
  assert.equal(big.port.calls.length, 1);
  const c = big.m.cell(STRUCT, TRIT)!;
  assert.equal(c.state, 'too_large');
  assert.equal(c.depth, undefined);
  assert.equal(c.retryAt, iso(T0 + 200_000));
  await big.clock.advance(199_999);
  await big.ask([TRIT]);
  assert.equal(big.port.calls.length, 1, 'held until page 1 expires');
  const pages = Array.from({ length: MAX_STRUCTURE_PAGES }, (_, i) => [sorder(i + 1, TRIT, 4 + i / 100)]);
  const full = structRig(byPage(pages));
  const r = full.m.request(STRUCT, [TRIT]);
  await full.clock.advance(0);
  assert.equal(full.port.calls.length, 20, 'the character bucket holds 20 tokens');
  await full.clock.advance(MAX_STRUCTURE_PAGES * 1_000);
  await settled([r]);
  assert.equal(full.port.calls.length, MAX_STRUCTURE_PAGES);
  assert.equal(full.gw.bucket.tokens(), 20);
  assert.equal(full.m.cell(STRUCT, TRIT)!.depth!.ladder.length, MAX_STRUCTURE_PAGES);
});

test('403 blocks the (structure, character) pair for NO_ACCESS_MS: one 403 per read, the next read tries the next character', async () => {
  const { clock, port, m, ask } = structRig((p) => (p.characterId === CA ? answer(null, { status: 403 }) : byPage([[sorder(1, TRIT, 4.5)]])(p)), { chars: [CA, CB] });
  await ask([TRIT]);
  assert.equal(port.calls.length, 1, 'one 403 per read');
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'no_access');
  await ask([TRIT]);
  assert.equal(port.calls.length, 2);
  assert.equal(port.calls[1]!.characterId, CB, 'the blocked character is not asked again');
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'ok');
  void clock;
});

test('the 403 window on a fake clock: no call inside NO_ACCESS_MS, one call after it', async () => {
  const { clock, port, m, ask } = structRig(status(403));
  await ask([TRIT]);
  assert.equal(port.calls.length, 1);
  const c = m.cell(STRUCT, TRIT)!;
  assert.equal(c.state, 'no_access');
  assert.equal(c.retryAt, iso(T0 + NO_ACCESS_MS));
  await clock.advance(NO_ACCESS_MS - 1);
  await ask([TRIT]);
  assert.equal(port.calls.length, 1, 'still blocked');
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'no_access');
  await clock.advance(1);
  await ask([TRIT]);
  assert.equal(port.calls.length, 2);
});

test('a 403 on a later page blocks the pair and gives no_access with no partial ladder', async () => {
  const { port, m, ask } = structRig((p) => (p.query?.page === 2 ? answer(null, { status: 403 }) : answer([sorder(1, TRIT, 4.5)], { pages: 2 })));
  await ask([TRIT]);
  assert.equal(port.calls.length, 2);
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'no_access');
  assert.equal(m.cell(STRUCT, TRIT)!.depth, undefined);
  await ask([TRIT]);
  assert.equal(port.calls.length, 2);
});

test('404 marks the structure gone for STRUCTURE_GONE_MS for every character', async () => {
  const { clock, port, m, st, ask } = structRig(status(404));
  await ask([TRIT]);
  const c = m.cell(STRUCT, TRIT)!;
  assert.equal(c.state, 'gone');
  assert.equal(c.retryAt, iso(T0 + STRUCTURE_GONE_MS));
  st.chars = [CB];
  await clock.advance(STRUCTURE_GONE_MS - 1);
  await ask([TRIT]);
  assert.equal(port.calls.length, 1, 'no request while gone');
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'gone');
  await clock.advance(1);
  await ask([TRIT]);
  assert.equal(port.calls.length, 2);
});

test('no scope: no_scope with no request; no character: no_character with no request', async () => {
  const ns = structRig(byPage([[sorder(1, TRIT, 4.5)]]), { granted: false });
  await ns.ask([TRIT]);
  assert.equal(ns.port.calls.length, 0);
  assert.equal(ns.m.cell(STRUCT, TRIT)!.state, 'no_scope');
  ns.st.granted = true;
  await ns.ask([TRIT]);
  assert.equal(ns.m.cell(STRUCT, TRIT)!.state, 'ok', 'a grant is seen on the next request');
  const nc = structRig(byPage([[sorder(1, TRIT, 4.5)]]), { chars: [] });
  await nc.ask([TRIT]);
  assert.equal(nc.port.calls.length, 0);
  assert.equal(nc.m.cell(STRUCT, TRIT)!.state, 'no_character');
});

test('a character the host refuses (not_permitted, re-authorization needed) is skipped; when none can read: no_character', async () => {
  const refuse = (p: EsiGetParams): Reply =>
    p.characterId === CA ? FakeBroker.error('not_permitted') : FakeBroker.error('unavailable', 're-authorization needed');
  const { port, m, ask } = structRig(refuse, { chars: [CA, CB] });
  await ask([TRIT]);
  assert.equal(port.calls.length, 2);
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'no_character');
  const one = structRig((p) => (p.characterId === CA ? FakeBroker.error('not_permitted') : byPage([[sorder(1, TRIT, 4.5)]])(p)), { chars: [CA, CB] });
  await one.ask([TRIT]);
  assert.equal(one.m.cell(STRUCT, TRIT)!.state, 'ok');
});

test('other failures: esi_<status>, a host error code, bad_body, page_drift; each held STRUCTURE_RETRY_MS', async () => {
  const s500 = structRig(status(500));
  await s500.ask([TRIT]);
  assert.equal(s500.m.cell(STRUCT, TRIT)!.state, 'failed');
  assert.deepEqual(s500.m.cell(STRUCT, TRIT)!.error, { code: 'esi_500', at: iso(T0) });
  await s500.clock.advance(STRUCTURE_RETRY_MS - 1);
  await s500.ask([TRIT]);
  assert.equal(s500.port.calls.length, 1);
  await s500.clock.advance(1);
  await s500.ask([TRIT]);
  assert.equal(s500.port.calls.length, 2);

  const thrown = structRig(() => FakeBroker.error('esi_timeout'));
  await thrown.ask([TRIT]);
  assert.equal(thrown.m.cell(STRUCT, TRIT)!.error!.code, 'esi_timeout');

  for (const body of [{}, [null], [{ type_id: 'x' }], [{ type_id: 0 }]]) {
    const bad = structRig(() => answer(body));
    await bad.ask([TRIT]);
    assert.equal(bad.m.cell(STRUCT, TRIT)!.error!.code, 'bad_body', JSON.stringify(body));
  }
  const drift = structRig((p) => answer([sorder(1, TRIT, 4.5)], { pages: p.query?.page === 2 ? 3 : 2 }));
  await drift.ask([TRIT]);
  assert.equal(drift.m.cell(STRUCT, TRIT)!.error!.code, 'page_drift');
  assert.equal(drift.m.cell(STRUCT, TRIT)!.depth, undefined);
});

test('a malformed sell order fails only its own type with bad_body', async () => {
  const { m, ask } = structRig(byPage([[sorder(1, TRIT, -1), sorder(2, PYE, 9)]]));
  await ask([TRIT, PYE]);
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'failed');
  assert.equal(m.cell(STRUCT, TRIT)!.error!.code, 'bad_body');
  assert.equal(m.cell(STRUCT, PYE)!.state, 'ok');
});

test('a character switch while a read is out discards its result: not stored, not emitted', async () => {
  const { clock, m, st, events } = structRig(byPage([[sorder(1, TRIT, 4.5)]]), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(0);
  st.chars = [CB];
  await clock.advance(1_000);
  await settled([r]);
  assert.equal(m.cell(STRUCT, TRIT), undefined);
  assert.deepEqual(events, []);
});

test('a read set is not shown once its reader is no longer listed', async () => {
  const { m, st, ask } = structRig(byPage([[sorder(1, TRIT, 4.5)]]));
  await ask([TRIT]);
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'ok');
  st.chars = [CB];
  assert.equal(m.cell(STRUCT, TRIT), undefined);
});

test('dispose while a read is out: no later page is asked, nothing is stored or emitted', async () => {
  const { clock, port, gw, m, events } = structRig(byPage([[sorder(1, TRIT, 4.5)], [sorder(2, TRIT, 4.6)]]), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(0);
  m.dispose();
  await clock.advance(5_000);
  await settled([r]);
  assert.equal(port.calls.length, 1);
  assert.equal(m.cell(STRUCT, TRIT), undefined);
  assert.deepEqual(events, []);
  await m.request(STRUCT, [TRIT]);
  assert.equal(port.calls.length, 1, 'a disposed reader asks nothing');
  void gw;
});

test('dispose while later pages are out: no further page is asked', async () => {
  const { clock, port, m, events } = structRig(byPage(onePerPage(9)), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(600);
  assert.equal(port.calls.length, 4, 'pages 2 to 4 are out');
  m.dispose();
  await clock.advance(5_000);
  await settled([r]);
  assert.equal(port.calls.length, 4);
  assert.deepEqual(events, []);
});

test('gateway dispose while a read is out: the read fails, no leak, no throw', async () => {
  const { clock, gw, m } = structRig(byPage([[sorder(1, TRIT, 4.5)], [sorder(2, TRIT, 4.6)]]), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(0);
  gw.dispose();
  await clock.advance(5_000);
  await settled([r]);
  assert.equal(m.cell(STRUCT, TRIT)!.error!.code, 'gateway_disposed');
  assert.equal(m.cell(STRUCT, TRIT)!.depth, undefined);
});

test('concurrent requests for one structure make one read; memory holds at most MAX_HELD_STRUCTURES read sets', async () => {
  const { clock, port, m } = structRig((p) => {
    const id = Number(p.path.split('/')[3]);
    return answer([sorder(id, TRIT, 4.5, { at: id })]);
  });
  const r = [m.request(STRUCT, [TRIT]), m.request(STRUCT, [PYE])];
  await clock.advance(0);
  await settled(r);
  assert.equal(port.calls.length, 1);
  for (let i = 1; i <= MAX_HELD_STRUCTURES; i++) {
    const q = m.request(STRUCT + i, [TRIT]);
    await clock.advance(0);
    await settled([q]);
  }
  assert.equal(m.cell(STRUCT, TRIT), undefined, 'the oldest read set is dropped');
  assert.equal(m.cell(STRUCT + MAX_HELD_STRUCTURES, TRIT)!.state, 'ok');
});

test(`403s are limited reader-wide: at most ${STRUCTURE_FAILED_SHARE} failed answers in the shared ${FAILED_WINDOW_MS} ms window, the last one names retryAt`, async () => {
  assert.equal(STRUCTURE_FAILED_SHARE, 5);
  assert.equal(FAILED_WINDOW_MS, 65_000);
  const many = Array.from({ length: 8 }, (_, i) => CA + i);
  const { clock, port, m, ask } = structRig(status(403), { chars: many });
  for (let i = 0; i < 8; i++) await ask([TRIT]);
  assert.equal(port.calls.length, STRUCTURE_FAILED_SHARE, 'a re-requesting UI gets no more 403s than the limit');
  const c = m.cell(STRUCT, TRIT)!;
  assert.equal(c.state, 'no_access');
  assert.equal(c.retryAt, iso(T0 + FAILED_WINDOW_MS));
  await clock.advance(FAILED_WINDOW_MS - 1);
  await ask([TRIT]);
  assert.equal(port.calls.length, STRUCTURE_FAILED_SHARE);
  await clock.advance(1);
  await ask([TRIT]);
  assert.equal(port.calls.length, STRUCTURE_FAILED_SHARE + 1, 'the next character is tried once the window frees');
  assert.equal(port.calls.at(-1)!.characterId, CA + STRUCTURE_FAILED_SHARE);
});

test('the 403 limit spans structures: another structure asks nothing until the window frees, failed deny_limit with retryAt', async () => {
  const { clock, port, m, ask } = structRig((p) => (p.path === `/markets/structures/${STRUCT + 9}` ? byPage([[sorder(1, TRIT, 4.5, { at: STRUCT + 9 })]])(p) : answer(null, { status: 403 })));
  for (let i = 0; i < STRUCTURE_FAILED_SHARE; i++) await ask([TRIT], STRUCT + i);
  assert.equal(port.calls.length, STRUCTURE_FAILED_SHARE);
  await ask([TRIT], STRUCT + 9);
  assert.equal(port.calls.length, STRUCTURE_FAILED_SHARE, 'no request while the limit is reached');
  const c = m.cell(STRUCT + 9, TRIT)!;
  assert.equal(c.state, 'failed');
  assert.equal(c.error!.code, 'deny_limit');
  assert.equal(c.retryAt, iso(T0 + FAILED_WINDOW_MS));
  await clock.advance(FAILED_WINDOW_MS);
  await ask([TRIT], STRUCT + 9);
  assert.equal(port.calls.length, STRUCTURE_FAILED_SHARE + 1);
  assert.equal(m.cell(STRUCT + 9, TRIT)!.state, 'ok');
});

test('a character list change while page 1 is out stops the read: no later page is asked, nothing stored', async () => {
  const three = [[sorder(1, TRIT, 4.5)], [sorder(2, TRIT, 4.6)], [sorder(3, TRIT, 4.7)]];
  const { clock, port, m, st, events } = structRig(byPage(three), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(0);
  st.chars = [CB];
  await clock.advance(5_000);
  await settled([r]);
  assert.equal(port.calls.length, 1);
  assert.equal(m.cell(STRUCT, TRIT), undefined);
  assert.deepEqual(events, []);
});

test('a character list change while later pages are out stops the read: no further page is asked, nothing stored', async () => {
  const { clock, port, m, st, events } = structRig(byPage(onePerPage(9)), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(600);
  assert.equal(port.calls.length, 4, 'pages 2 to 4 are out');
  st.chars = [CB];
  await clock.advance(5_000);
  await settled([r]);
  assert.equal(port.calls.length, 4, 'page 5 is never asked');
  assert.equal(m.cell(STRUCT, TRIT), undefined);
  assert.deepEqual(events, []);
});

test('a 404 landing after a character list change still marks the structure gone: the next read asks nothing', async () => {
  const { clock, port, m, st, events } = structRig(status(404), { latencyMs: 500 });
  const r = m.request(STRUCT, [TRIT]);
  await clock.advance(0);
  st.chars = [CB];
  await clock.advance(1_000);
  await settled([r]);
  assert.equal(port.calls.length, 1);
  assert.equal(m.cell(STRUCT, TRIT), undefined, 'the stale read itself is dropped');
  assert.deepEqual(events, []);
  const q = m.request(STRUCT, [TRIT]);
  await clock.advance(0);
  await settled([q]);
  assert.equal(port.calls.length, 1, 'a 404 does not depend on the character: no wasted request');
  const c = m.cell(STRUCT, TRIT)!;
  assert.equal(c.state, 'gone');
  assert.equal(c.retryAt, iso(T0 + 500 + STRUCTURE_GONE_MS));
});

test('cell validates the type id and caches no depth for a type with no orders in the read set', async () => {
  const { m, ask } = structRig(byPage([[sorder(1, TRIT, 4.5)]]));
  await ask([TRIT]);
  for (const bad of [0, -1, 1.5, Number.NaN]) assert.equal(m.cell(STRUCT, bad), undefined, String(bad));
  assert.deepEqual(m.cell(STRUCT, MEX)!.depth!.ladder, []);
  for (let t = 1; t <= 50; t++) m.cell(STRUCT, 900_000 + t);
  assert.equal(m.cell(STRUCT, TRIT)!.state, 'ok');
  const depths = (m as unknown as { reads: Map<number, { set?: { depths: Map<number, unknown> } }> }).reads.get(STRUCT)!.set!.depths;
  assert.deepEqual([...depths.keys()], [TRIT], 'only a type with orders is cached');
});

test('host not_found (unknown_character) skips that character; unavailable "service unavailable" fails the read, not no_character', async () => {
  const gone = structRig((p) => (p.characterId === CA ? FakeBroker.error('not_found', 'character') : byPage([[sorder(1, TRIT, 4.5)]])(p)), { chars: [CA, CB] });
  await gone.ask([TRIT]);
  assert.equal(gone.port.calls.length, 2);
  assert.equal(gone.m.cell(STRUCT, TRIT)!.state, 'ok');
  const down = structRig((p) => (p.characterId === CA ? FakeBroker.error('unavailable', 'service unavailable') : byPage([[sorder(1, TRIT, 4.5)]])(p)), { chars: [CA, CB] });
  await down.ask([TRIT]);
  assert.equal(down.port.calls.length, 1, 'a down sidecar is not a reason to try the next character');
  const c = down.m.cell(STRUCT, TRIT)!;
  assert.equal(c.state, 'failed');
  assert.equal(c.error!.code, 'unavailable');
  assert.equal(c.retryAt, iso(T0 + STRUCTURE_RETRY_MS));
});

test('bad requests ask nothing: a structure id or type id that is not a positive whole number', async () => {
  const { port, m, ask } = structRig(byPage([[sorder(1, TRIT, 4.5)]]));
  await ask([TRIT], 0);
  await ask([TRIT], 1.5);
  await ask([-1, 2.5]);
  assert.equal(port.calls.length, 0);
  assert.equal(m.cell(0, TRIT), undefined);
});

test('useHub during an estimate read: the old request resolves, writes nothing and asks no depth', async () => {
  const { clock, broker, cache } = priceRig({ dataDelayMs: 500 });
  const old = cache.request([TRIT]);
  cache.useHub('amarr');
  await clock.advance(500);
  await old;
  assert.equal(cache.cell(TRIT), undefined);
  assert.equal(broker.calls.length, 0);
});

test('useHub during an estimate read: the old hub read leaves the new hub cell and its read alone', async () => {
  const { clock, broker, cache, data } = priceRig({ dataDelayMs: 500 });
  const old = cache.request([TRIT]);
  await clock.advance(100);
  cache.useHub('amarr');
  const next = cache.request([TRIT]);
  await clock.advance(400);
  await old;
  assert.equal(cache.cell(TRIT)!.estimate, undefined, 'the Jita price is not put on the Amarr cell');
  assert.equal(cache.cell(TRIT)!.state, 'queued', 'the Amarr read is still on its way');
  assert.equal(broker.calls.length, 0, 'the old request asks no depth for the new cell');
  const again = cache.request([TRIT]);
  assert.equal(data!.calls, 2, 'the Amarr read is still held: no third table read');
  await clock.advance(100);
  await Promise.all([next, again]);
  assert.equal(cache.cell(TRIT)!.estimate, undefined);
});

test('readCount keeps a type read once its depth has expired and nothing asks it again; settledCount drops it (unchanged)', async () => {
  const { clock, book, cache } = priceRig({ latencyMs: 300 });
  const N = 147;
  const ids = Array.from({ length: N }, (_, i) => 5000 + i);
  // ESI's Expires is absolute and shared: each type has 30..300 s left when its read lands, so early reads expire before the last one lands.
  const base = book.port();
  const gw = new EsiGateway({
    esi: { get: async (p) => { const r = await base.get(p); return { ...r, expiresAt: clock.now() + 30_000 + ((Number(p.query?.type_id) * 7919) % 271) * 1000 }; } },
    clock, timer: clock,
  });
  const data = new FakeData(clock, hubTable(Object.fromEntries(ids.map((t) => [t, 9.5]))));
  const c2 = new PriceCache({ gateway: gw, data, clock, timer: clock, characterId: CHAR });
  for (const t of ids) book.set(t, [[order({ order_id: t, type_id: t, price: 10 })]]);
  assert.deepEqual(c2.readCount(ids), { n: 0, m: N }, 'a type never asked for is not read');
  let peakSettled = 0;
  // The reads land over 28 minutes (seven batches four minutes apart), so the first depths pass their 15 minute reuse before the last one lands.
  for (let b = 0; b < 7; b++) {
    await c2.requestQuick(ids.slice(b * 21, b * 21 + 21));
    for (let s = 0; s < 240; s++) { await clock.advance(1_000); peakSettled = Math.max(peakSettled, c2.settledCount(ids).n); }
  }
  assert.equal(ids.every((t) => !c2.cell(t)!.pending), true, 'every read has landed');
  assert.deepEqual(c2.readCount(ids), { n: N, m: N }, 'n reaches m once every read has landed');
  await clock.advance(DEPTH_REUSE_MS + 20 * 60_000);
  assert.equal(ids.every((t) => c2.cell(t)!.state !== 'depth'), true, 'every depth has expired by now');
  assert.deepEqual(c2.readCount(ids), { n: N, m: N }, 'and stays there after every expiry');
  assert.deepEqual(c2.readCount(ids, true), { n: 0, m: N }, 'a first plan asks an expired depth again, so it does not count it');
  assert.deepEqual(c2.settledCount(ids), { n: 0, m: N }, 'settledCount still drops an expired type (the re-read waits count on it)');
  assert.equal(peakSettled < N, true, 'settledCount alone never reached m: the stall');
  assert.deepEqual(cache.readCount([TRIT]), { n: 0, m: 1 });
});

test('readCount of current reads does not count a type with no estimate before its depth read has started', async () => {
  const { clock, book, cache } = priceRig({ latencyMs: 10_000, table: hubTable({ [PYE]: 12.5 }) });
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  // The progress line counts from the change listener, which runs for the estimates before the depth read starts.
  const counts: number[] = [];
  cache.on(() => counts.push(cache.readCount([TRIT], true).n));
  const asked = cache.requestQuick([TRIT]);
  await clock.advance(1);
  assert.deepEqual(counts, [0], 'the estimates are in, the depth is not');
  await clock.advance(30_000);
  await asked;
  assert.deepEqual(cache.readCount([TRIT], true), { n: 1, m: 1 }, 'a landed depth counts');
});

test('F5: depth read with a 60 s expiry is fresh for 15 minutes: no request, no region read; at 16 minutes it is asked once', async () => {
  const { clock, broker, book, cache } = priceRig();
  book.expiresIn = 60_000;
  const market = { region: 10000002, station: FORGE_STATION };
  book.set(TRIT, [[
    order({ order_id: 1, type_id: TRIT, price: 4.4 }),
    order({ order_id: 2, type_id: TRIT, price: 4.9, location_id: FORGE_STATION }),
    order({ order_id: 3, type_id: TRIT, price: 3.9, is_buy_order: true }),
  ]]);
  assert.equal(DEPTH_REUSE_MS, 15 * 60_000);
  const first = cache.request([TRIT]);
  await clock.advance(0);
  await settled([first]);
  assert.equal(broker.calls.length, 1);
  await clock.advance(5 * 60_000);
  assert.equal(cache.cell(TRIT)!.state, 'depth', 'still depth past the ESI expiry');
  const again = cache.request([TRIT]);
  await clock.advance(0);
  await settled([again]);
  assert.equal(broker.calls.length, 1, 'nothing asked inside the 15 minutes');
  const mine = cache.requestMarket(market, [TRIT]);
  await clock.advance(0);
  await settled([mine]);
  assert.equal(broker.calls.length, 1, 'a station market in the region already read asks nothing');
  assert.equal(marketReady(cache.marketCell(market, TRIT), clock.now()), true, 'My market is ready on the same rule');
  assert.equal(bidOf(cache.cell(TRIT)!, clock.now()), 390n, 'the depth bid, not the estimate');
  await clock.advance(11 * 60_000);
  assert.notEqual(cache.cell(TRIT)!.state, 'depth');
  assert.equal(marketReady(cache.marketCell(market, TRIT), clock.now()), false, 'stale at 16 minutes');
  const late = cache.request([TRIT]);
  await clock.advance(1_000);
  await settled([late]);
  assert.equal(broker.calls.length, 2, 'asked once at 16 minutes');
  assert.equal(cache.cell(TRIT)!.state, 'depth');
});

test('F5: a failed region read keeps its own short retry, not the 15 minutes', async () => {
  const { clock, broker, book, cache } = priceRig();
  book.status.set(TRIT, 500);
  const r = cache.request([TRIT]);
  await clock.advance(1_000);
  await settled([r]);
  const calls = broker.calls.length;
  await clock.advance(FAILED_RETRY_MS + 1_000);
  const r2 = cache.request([TRIT]);
  await clock.advance(1_000);
  await settled([r2]);
  assert.equal(broker.calls.length > calls, true, 'asked again after FAILED_RETRY_MS');
});

test('F5: toPriceEntry and noEntryWhy read depth fetched 5 minutes ago as depth although its ESI expiresAt is 4 minutes past', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const cell = (fetchedMinAgo: number, ladder: { price: bigint; qty: bigint }[]): PriceCell => ({
    typeId: TRIT, state: 'depth', pending: false,
    depth: { ladder, buyLadder: [], fetchedAt: new Date(now - fetchedMinAgo * 60_000).toISOString(), expiresAt: new Date(now - (fetchedMinAgo - 1) * 60_000).toISOString(), pages: 1 },
  }) as unknown as PriceCell;
  const asks = [{ price: 440n, qty: 1000n }];
  assert.equal(toPriceEntry(cell(5, asks), now)?.source, 'depth', 'the depth is used, not the estimate or nothing');
  assert.equal(noEntryWhy(cell(5, asks), now), null);
  assert.equal(noEntryWhy(cell(5, []), now), 'no_sell_orders', 'a fresh empty book says so, it is not stale');
  assert.equal(toPriceEntry(cell(16, asks), now), null, 'at 16 minutes it is past freshUntil (no estimate on this cell)');
  assert.equal(noEntryWhy(cell(16, asks), now), 'stale');
});

// ---- packaged-volume reader ----

/** A scripted gateway for /universe/types/{id}: `bodies` by type id (an Error value fails the read), recording lane, calls and the peak in flight. */
function volRig(bodies: Record<number, unknown>, latency = false) {
  const lanes: Lane[] = [];
  const calls: number[] = [];
  const waiting: Array<() => void> = [];
  let inFlight = 0;
  let peak = 0;
  const gateway = {
    get: async (lane: Lane, p: EsiGetParams): Promise<EsiResult> => {
      const id = Number(p.path.split('/').pop());
      assert.match(p.path, /^\/universe\/types\/\d+$/);
      lanes.push(lane); calls.push(id); inFlight++; peak = Math.max(peak, inFlight);
      if (latency) await new Promise<void>((r) => waiting.push(r));
      inFlight--;
      const b = bodies[id];
      if (b instanceof Error) throw b;
      return { status: 200, body: b, pages: null, lastModified: null, etag: null, expiresAt: 0, fromCache: false } as EsiResult;
    },
  };
  return { gateway, lanes, calls, release: (): void => { waiting.splice(0).forEach((r) => r()); }, peak: (): number => peak };
}

test('volumesOf prefers packaged_volume, falls back to volume', async () => {
  resetVolumesForTests();
  const { gateway, lanes } = volRig({ 1: { packaged_volume: 5000, volume: 50000 }, 2: { volume: 0.01 } });
  const m = await volumesOf(gateway, [1, 2], CHAR);
  assert.deepEqual([...m], [[1, 5000], [2, 0.01]]);
  assert.deepEqual(lanes, [1, 1], 'lane 1: the plan the user waits on needs the volumes');
});

test('P3: a packaged_volume that is not above 0 or not finite falls back to the plain volume', async () => {
  resetVolumesForTests();
  const { gateway } = volRig({ 1: { packaged_volume: 0, volume: 2500 }, 2: { packaged_volume: -1, volume: 7 }, 3: { packaged_volume: 'x', volume: 0.5 }, 4: { packaged_volume: null, volume: 3 } });
  const m = await volumesOf(gateway, [1, 2, 3, 4], CHAR);
  assert.deepEqual([...m], [[1, 2500], [2, 7], [3, 0.5], [4, 3]]);
});

test('P3: with no usable packaged_volume, a volume that is negative or not a number is null; a volume of 0 is 0', async () => {
  resetVolumesForTests();
  const { gateway } = volRig({ 1: { packaged_volume: 0, volume: -2 }, 2: { packaged_volume: 0 }, 3: { volume: 'big' }, 4: { packaged_volume: 0, volume: 0 } });
  const m = await volumesOf(gateway, [1, 2, 3, 4], CHAR);
  assert.deepEqual([...m], [[1, null], [2, null], [3, null], [4, 0]]);
});

test('a failed read is VOLUME_FAILED, a body with no usable volume is null, neither is zero (IND-STEP0 Q7b)', async () => {
  resetVolumesForTests();
  const rig = volRig({ 1: new Error('boom'), 2: { name: 'no volume fields' }, 3: { volume: 3 } });
  const m = await volumesOf(rig.gateway, [1, 2, 3], CHAR);
  assert.deepEqual([...m], [[1, VOLUME_FAILED], [2, null], [3, 3]]);
});

test('volumesOf (IND-STEP0 Q7b): a gateway refusal or a status other than 200 is a failed read, told apart from no usable volume; neither is kept', async () => {
  resetVolumesForTests();
  const calls: number[] = [];
  const gateway = {
    get: async (_lane: Lane, p: EsiGetParams): Promise<EsiResult> => {
      const id = Number(p.path.split('/').pop());
      calls.push(id);
      if (id === 1) throw Object.assign(new Error('rate limited'), { code: 'rate_limited' });
      return { status: id === 2 ? 503 : 200, body: id === 3 ? { name: 'no volume fields' } : { volume: 4 }, pages: null, lastModified: null, etag: null, expiresAt: 0, fromCache: false } as EsiResult;
    },
  };
  const m = await volumesOf(gateway, [1, 2, 3, 4], CHAR);
  assert.deepEqual([...m], [[1, VOLUME_FAILED], [2, VOLUME_FAILED], [3, null], [4, 4]]);
  assert.equal(m.get(1) === m.get(3), false, 'a failed read and a body with no usable volume give different answers');
  await volumesOf(gateway, [1, 2, 3, 4], CHAR);
  assert.deepEqual(calls, [1, 2, 3, 4, 1, 2, 3], 'the session keeps only a usable volume: failed and null types are read again');
});

test('volumes are fetched once per session and at most 4 at a time', async () => {
  resetVolumesForTests();
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const rig = volRig(Object.fromEntries(ids.map((i) => [i, { volume: i }])), true);
  const first = volumesOf(rig.gateway, ids, CHAR);
  for (let i = 0; i < 20; i++) { await settle(); rig.release(); }
  const m = await first;
  assert.equal(rig.peak(), 4);
  assert.equal(rig.calls.length, 10);
  const again = volumesOf(rig.gateway, [3, 4, 11], CHAR);
  for (let i = 0; i < 5; i++) { await settle(); rig.release(); }
  await again;
  assert.equal(rig.calls.length, 11, 'only the new type is read');
  assert.equal(m.get(7), 7);
});

test('volumesOf asks the engine first and ESI only for what the engine leaves out', async () => {
  resetVolumesForTests();
  const { gateway, calls } = volRig({ 3: { packaged_volume: 7 }, 4: { volume: 0 } });
  const asked: number[][] = [];
  const engine = async (ids: readonly number[]): Promise<ReadonlyMap<number, number>> => { asked.push([...ids]); return new Map([[1, 0.01], [2, 5]]); };
  const m = await volumesOf(gateway, [1, 2, 3, 4], CHAR, engine);
  assert.deepEqual([...m], [[1, 0.01], [2, 5], [3, 7], [4, 0]]);
  assert.deepEqual(asked, [[1, 2, 3, 4]]);
  assert.deepEqual(calls.sort(), [3, 4], 'only the two the engine left out went to ESI');
  const again = await volumesOf(gateway, [1, 2, 3], CHAR, engine);
  assert.deepEqual([...again.keys()], [1, 2, 3]);
  assert.deepEqual(asked, [[1, 2, 3, 4]], 'what a session holds is not asked again');
  assert.deepEqual(calls.sort(), [3, 4]);
});

test('volumesOf: an engine that rejects leaves every type to ESI, and a type it leaves out is never a failure by itself', async () => {
  resetVolumesForTests();
  const { gateway, calls } = volRig({ 1: { packaged_volume: 2 }, 2: new Error('down') });
  const m = await volumesOf(gateway, [1, 2], CHAR, () => Promise.reject(new Error('no engine')));
  assert.equal(m.get(1), 2);
  assert.equal(m.get(2), VOLUME_FAILED);
  assert.deepEqual(calls.sort(), [1, 2]);
  resetVolumesForTests();
  const blueprint = volRig({ 37617: { packaged_volume: 0.01 } });
  const b = await volumesOf(blueprint.gateway, [37617], CHAR, async () => new Map());
  assert.equal(b.get(37617), 0.01, 'a blueprint the pack holds at 0 is read from ESI');
});

test('volumesOf sends the ids to the engine in chunks of 5000', async () => {
  resetVolumesForTests();
  const { gateway, calls } = volRig({});
  const sizes: number[] = [];
  const ids = Array.from({ length: 5001 }, (_, i) => i + 1);
  const m = await volumesOf(gateway, ids, CHAR, async (c) => { sizes.push(c.length); return new Map(c.map((id) => [id, 1] as const)); });
  assert.deepEqual(sizes, [5000, 1]);
  assert.equal(m.size, 5001);
  assert.equal(calls.length, 0);
});
