// The hub pack runner (src/sync/hubpack-run.ts) over a fake port: parse all or nothing, one write per version and single flight, the lazy
// rule, the schedule on a fake clock (no random draw), the first call is `getPack` and a past retry time is called at once, the hub lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHubPackRunner } from '../src/sync/hubpack-run.js';
import { createPriceBasis } from '../src/pages/price-basis.js';
import { hostHubTablePort } from '../src/host.js';
import { pacedHost } from '../src/pace.js';
import type { HostPort, HubRefreshAnswer, HubTableAnswer, HubTablePort } from '../src/ports.js';
import { fakeHost } from './fakes/host.js';
import { fixtureHubTable } from './fakes/hub-port.js';
import { FakeClock } from './fakes/clock.js';
import { openFresh } from './store-util.js';
import { setBasisBatch } from '../src/store/hub-basis.js';

const MIN = 60_000;
const T0 = Date.parse('2026-11-13T22:46:00Z');
const iso = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;
/** The fixture re-stamped: built at `builtMs`, next build 15 min later. */
function tableAt(builtMs: number): Record<string, unknown> {
  const t = fixtureHubTable() as Record<string, unknown>;
  return { ...t, builtAt: iso(builtMs), nextBuildAt: iso(builtMs + 15 * MIN) };
}
const BUILT0 = Date.parse('2026-11-13T22:45:00Z');

function fakePort(answers: (n: number) => HubTableAnswer) {
  const log: string[] = [];
  let gets = 0;
  let retry: number | null = null;
  let refreshAnswer: HubRefreshAnswer = { ok: false, reason: 'fresh', nextAt: 1 };
  let gate: Promise<void> | null = null;
  const port: HubTablePort = {
    async get() { log.push('get'); gets++; if (gate) await gate; return answers(gets); },
    async retryAt() { log.push('retryAt'); return retry; },
    async refresh() { log.push('refresh'); return refreshAnswer; },
  };
  return { port, log, gets: () => gets, setRetry(r: number | null) { retry = r; }, setRefresh(a: HubRefreshAnswer) { refreshAnswer = a; }, hold() { let open!: () => void; gate = new Promise((r) => { open = r; }); return () => { gate = null; open(); }; } };
}
const ok = (builtMs: number, extra: Partial<Extract<HubTableAnswer, { ok: true }>> = {}): HubTableAnswer => ({ ok: true, version: iso(builtMs), body: tableAt(builtMs), ...extra });

async function setup(answers: (n: number) => HubTableAnswer, wantedNow = true) {
  const { db, store } = await openFresh();
  const clock = new FakeClock(T0);
  const p = fakePort(answers);
  const writes: string[] = [];
  const orig = store.write.bind(store);
  store.write = async (name, st) => { writes.push(name); return orig(name, st); };
  const want = { on: wantedNow };
  const runner = createHubPackRunner({ port: p.port, store, clock, wanted: async () => want.on });
  return { db, store, clock, p, writes, want, runner };
}
const swaps = (w: string[]): number => w.filter((n) => n === 'hub.replace').length;
const rowsIn = (db: { raw: { prepare(s: string): { get(): unknown } } }): number => (db.raw.prepare('SELECT count(*) AS n FROM hub_price').get() as { n: number }).n;

test('P3.1 a duplicate (hub, type) is refused before any store write; the held table stays', async () => {
  const k = await setup((n) => (n === 1 ? ok(BUILT0) : { ok: true, version: 'v2', body: (() => { const t = tableAt(BUILT0 + 15 * MIN) as { hubs: { types: { id: number[]; sell: unknown[]; buy: unknown[]; sellVolume: unknown[]; buyVolume: unknown[] } }[] }; const ty = t.hubs[0]!.types; for (const a of [ty.id, ty.sell, ty.buy, ty.sellVolume, ty.buyVolume]) a.push(a[a.length - 1] as never); return t; })() }));
  await k.runner.evaluate();
  const before = rowsIn(k.db);
  assert.ok(before > 0);
  const w = k.writes.length;
  await k.clock.advance(15 * MIN);
  assert.equal(k.p.gets(), 2);
  assert.equal(k.writes.length, w, 'no stage or swap write for the refused table');
  assert.equal(rowsIn(k.db), before);
});

test('P3.1 an empty table is refused before any store write', async () => {
  const empty = (): unknown => { const t = tableAt(BUILT0) as { hubs: { types: Record<string, unknown[]> }[] }; for (const h of t.hubs) for (const k of Object.keys(h.types)) h.types[k] = []; return t; };
  const k = await setup(() => ({ ok: true, version: iso(BUILT0), body: empty() }));
  await k.runner.evaluate();
  assert.deepEqual(k.writes, []);
  assert.equal(rowsIn(k.db), 0);
});

test('P3.1 a body that is not a table (bytes that were not JSON) is refused', async () => {
  const k = await setup(() => ({ ok: true, version: 'x', body: null }));
  await k.runner.evaluate();
  assert.deepEqual(k.writes, []);
});

test('P3.2 one write per version: the same version again writes nothing; a new version writes once', async () => {
  const k = await setup((n) => ok(n <= 2 ? BUILT0 : BUILT0 + 15 * MIN));
  await k.runner.evaluate();
  assert.equal(swaps(k.writes), 1);
  await k.runner.pull(); // the host answers the same copy
  assert.equal(swaps(k.writes), 1, 'same version: no second write');
  await k.runner.pull();
  assert.equal(swaps(k.writes), 2);
});

test('P3.2 a restart with the version already stored writes nothing', async () => {
  const k = await setup(() => ok(BUILT0));
  await k.runner.evaluate();
  const again = createHubPackRunner({ port: k.p.port, store: k.store, clock: k.clock, wanted: async () => true });
  const n = swaps(k.writes);
  await again.evaluate();
  assert.equal(swaps(k.writes), n);
  again.stop(); k.runner.stop();
});

test('P3.2 two overlapping calls, and a Refresh during a scheduled run, never interleave stage writes', async () => {
  const k = await setup(() => ok(BUILT0));
  const release = k.p.hold();
  k.p.setRefresh({ ok: true });
  const a = k.runner.pull();
  const b = k.runner.pull();
  const r = k.runner.refresh(); // joins: refreshPack answers, then it waits for the running pull
  release();
  await Promise.all([a, b, r]);
  const order = k.writes.filter((n) => n.startsWith('hub.'));
  const swapAt = order.indexOf('hub.replace');
  assert.ok(swapAt > 0);
  assert.equal(order.slice(0, swapAt).every((n) => n === 'hub.stage'), true, 'all stage writes come before the one swap');
  assert.equal(swaps(k.writes), 1, 'one write for one version');
  assert.equal(k.p.gets(), 2, 'the two overlapping pulls shared one getPack; the Refresh pulled once more after its own refreshPack');
  assert.equal(order.slice(swapAt + 1).length, 0, 'nothing is staged after the swap');
});

test('lazy rule: no call while off; the first call when it turns on; calls stop after it turns off', async () => {
  const k = await setup(() => ok(BUILT0), false);
  await k.runner.evaluate();
  await k.clock.advance(60 * MIN);
  assert.equal(k.p.gets(), 0);
  k.want.on = true;
  await k.runner.evaluate();
  assert.equal(k.p.gets(), 1);
  k.want.on = false;
  await k.runner.evaluate();
  assert.equal(k.clock.pending, 0, 'the timer is gone');
  await k.clock.advance(120 * MIN);
  assert.equal(k.p.gets(), 1);
});

test('lazy rule: a tick that finds the rule off stops without a call', async () => {
  const k = await setup(() => ok(BUILT0));
  await k.runner.evaluate();
  k.want.on = false; // no evaluate(): the tick itself checks
  await k.clock.advance(60 * MIN);
  assert.equal(k.p.gets(), 1);
  assert.equal(k.clock.pending, 0);
});

test('schedule: the next call is at the table nextBuildAt, no earlier, no random draw', async () => {
  const k = await setup((n) => ok(BUILT0 + (n - 1) * 15 * MIN));
  await k.runner.evaluate(); // T0 = built + 1 min
  assert.equal(k.p.gets(), 1);
  await k.clock.advance(14 * MIN - 1);
  assert.equal(k.p.gets(), 1, 'one ms before nextBuildAt');
  await k.clock.advance(1);
  assert.equal(k.p.gets(), 2, 'exactly at nextBuildAt');
  await k.clock.advance(15 * MIN);
  assert.equal(k.p.gets(), 3);
});

test('schedule: the host answers the same copy after nextBuildAt (no retryAt): one table period later, not a loop', async () => {
  const k = await setup(() => ok(BUILT0));
  await k.runner.evaluate();
  await k.clock.advance(14 * MIN);
  assert.equal(k.p.gets(), 2);
  await k.clock.advance(14 * MIN);
  assert.equal(k.p.gets(), 2);
  await k.clock.advance(1 * MIN);
  assert.equal(k.p.gets(), 3);
});

test('schedule (F1c): the same copy after nextBuildAt with the host retryAt (an earlier retry of the host): called then, not before; the new table is written once', async () => {
  const N = BUILT0 + 15 * MIN, NEXT = N + 30_000;
  const k = await setup((n) => (n === 1 ? ok(BUILT0) : n === 2 ? ok(BUILT0, { retryAt: N + 40_000 }) : ok(NEXT)));
  await k.runner.evaluate(); // T0 = built + 1 min
  await k.clock.advance(14 * MIN); // nextBuildAt: the host answers the same copy and names the retry 40 s on
  assert.equal(k.p.gets(), 2);
  assert.equal(swaps(k.writes), 1, 'the same copy: no write');
  await k.clock.advance(40_000 - 1);
  assert.equal(k.p.gets(), 2, 'not before the retry time');
  await k.clock.advance(1);
  assert.equal(k.p.gets(), 3, 'at the retry time');
  assert.equal(swaps(k.writes), 2, 'the new table is written once');
  await k.clock.advance(NEXT + 15 * MIN - k.clock.now() - 1);
  assert.equal(k.p.gets(), 3, 'then the new table counts its own nextBuildAt');
  await k.clock.advance(1);
  assert.equal(k.p.gets(), 4);
  assert.equal(swaps(k.writes), 2, 'the same version again writes nothing');
  k.runner.stop();
});

test('schedule: after a failure the next call is at the host retryAt (the rejection carries it)', async () => {
  const k = await setup((n) => (n === 1 ? { ok: false, reason: 'unavailable', retryAt: T0 + 7 * MIN } : ok(BUILT0)));
  await k.runner.evaluate();
  await k.clock.advance(7 * MIN - 1);
  assert.equal(k.p.gets(), 1);
  await k.clock.advance(1);
  assert.equal(k.p.gets(), 2);
  assert.equal(swaps(k.writes), 1);
});

test('first call is getPack, never packVersion; the retry time is read through packVersion only after a failure without one', async () => {
  const k = await setup(() => ok(BUILT0));
  await k.runner.evaluate();
  assert.deepEqual(k.p.log, ['get'], 'a fresh start asks getPack only');
  const f = await setup(() => ({ ok: false, reason: 'unavailable' }));
  f.p.setRetry(T0 + 3 * MIN);
  await f.runner.evaluate();
  assert.deepEqual(f.p.log, ['get', 'retryAt']);
  await f.clock.advance(3 * MIN);
  assert.equal(f.p.gets(), 2, 'called again at the time packVersion gave');
});

test('a retryAt that is not ahead is called at once, once; the same past time again waits one build period', async () => {
  const k = await setup(() => ({ ok: false, reason: 'unavailable', retryAt: T0 - MIN }));
  await k.runner.evaluate();
  assert.equal(k.p.gets(), 1);
  await k.clock.advance(0);
  assert.equal(k.p.gets(), 2, 'a past retryAt: the next getPack at once');
  await k.clock.advance(14 * MIN);
  assert.equal(k.p.gets(), 2);
  await k.clock.advance(1 * MIN);
  assert.equal(k.p.gets(), 3, 'the same past time: 15 min (plan 3b item 1)');
});

test('Refresh: the refusals pass through with the host times and cause no get; ok pulls and stores the new copy', async () => {
  const k = await setup((n) => ok(BUILT0 + (n - 1) * 15 * MIN), false);
  k.p.setRefresh({ ok: false, reason: 'fresh', nextAt: T0 + 9 * MIN });
  assert.deepEqual(await k.runner.refresh(), { ok: false, reason: 'fresh', nextAt: T0 + 9 * MIN });
  k.p.setRefresh({ ok: false, reason: 'retry_later', retryAt: T0 + 5 * MIN });
  assert.deepEqual(await k.runner.refresh(), { ok: false, reason: 'retry_later', retryAt: T0 + 5 * MIN });
  assert.equal(k.p.gets(), 0);
  k.p.setRefresh({ ok: true });
  assert.deepEqual(await k.runner.refresh(), { ok: true });
  assert.equal(swaps(k.writes), 1);
  assert.equal(k.clock.pending, 0, 'a Refresh while the rule is off starts no schedule');
});

test('S50: the retry time is read through packVersion (no get); a past one is not shown; none yet and loading', async () => {
  const { store } = await openFresh();
  const b = setBasisBatch('hub_sell', 'jita');
  await store.write(b.name, b.statements);
  let retry: number | null = T0 + 5 * MIN, busy = false, reads = 0;
  const c = createPriceBasis({ store, onChanged: () => {}, retryAt: async () => { reads++; return retry; }, loading: () => busy });
  await c.load();
  assert.equal(reads, 1);
  assert.equal(c.line(T0)?.retryAt, T0 + 5 * MIN);
  assert.equal(c.line(T0)?.phase, 'failed');
  assert.equal(c.line(T0 + 5 * MIN)?.phase, 'idle', 'a time not ahead is not shown');
  assert.equal(c.line(T0 + 5 * MIN)?.retryAt, null);
  retry = null; busy = true;
  await c.load();
  assert.equal(c.line(T0)?.phase, 'loading', 'no table, no retryAt, a getPack running');
  busy = false;
  assert.equal(c.line(T0)?.phase, 'idle');
});

test('P3.3 the host adapter passes only { id }, and reading the retry time downloads nothing', async () => {
  const calls: [string, unknown][] = [];
  const eve = {
    host: { capabilities: async () => ({ api: '1.27.0' }) },
    data: {
      getPack: async (p: unknown) => { calls.push(['getPack', p]); return { id: 'market.hubs', version: 'v', sha256: '', size: 2, bytes: new TextEncoder().encode('{}'), retryAt: 99 }; },
      packVersion: async (p: unknown) => { calls.push(['packVersion', p]); return { id: 'market.hubs', version: 'v', sha256: '', size: 2, retryAt: 123 }; },
      refreshPack: async (p: unknown) => { calls.push(['refreshPack', p]); return { ok: false, reason: 'fresh', nextAt: 5 }; },
    },
  };
  const port = hostHubTablePort(eve);
  assert.deepEqual(await port.retryAt!(), 123);
  assert.deepEqual(calls, [['packVersion', { id: 'market.hubs' }]], 'reading the retry time never calls getPack or refreshPack');
  const g = await port.get();
  assert.deepEqual([g.ok, g.ok && g.retryAt], [true, 99]);
  assert.deepEqual(await port.refresh!(), { ok: false, reason: 'fresh', nextAt: 5 });
  assert.deepEqual(calls.map((c) => c[1]), [{ id: 'market.hubs' }, { id: 'market.hubs' }, { id: 'market.hubs' }]);
  for (const c of calls) assert.deepEqual(Object.keys(c[1] as object), ['id']);
});

test('the adapter reads HostError.retryAt from the unavailable rejection, and a host below 1.27 is never asked', async () => {
  const err = Object.assign(new Error('x'), { code: 'unavailable', retryAt: 777 });
  const eve = (api: string, hits: string[]) => ({
    host: { capabilities: async () => ({ api }) },
    data: { getPack: async () => { hits.push('g'); throw err; }, packVersion: async () => { hits.push('v'); throw err; }, refreshPack: async () => { hits.push('r'); return { ok: true, version: 'v' }; } },
  });
  const hits: string[] = [];
  const p = hostHubTablePort(eve('1.27.0', hits));
  assert.deepEqual(await p.get(), { ok: false, reason: 'unavailable', retryAt: 777 });
  assert.equal(await p.retryAt!(), 777);
  const old: string[] = [];
  const o = hostHubTablePort(eve('1.26.0', old));
  assert.deepEqual(await o.get(), { ok: false, reason: 'unavailable' });
  assert.equal(await o.retryAt!(), null);
  assert.deepEqual(await o.refresh!(), { ok: false, reason: 'unavailable' });
  assert.deepEqual(old, []);
});

// ---- more edge cases --------------------------------------------------------------------------------------------------------------

test('Refresh without a port refresh answers unavailable and makes no host call', async () => {
  const log: string[] = [];
  const { store } = await openFresh();
  const port: HubTablePort = { async get() { log.push('get'); return ok(BUILT0); }, async retryAt() { log.push('retryAt'); return null; } };
  const runner = createHubPackRunner({ port, store, clock: new FakeClock(T0), wanted: async () => true });
  assert.deepEqual(await runner.refresh(), { ok: false, reason: 'unavailable' });
  assert.deepEqual(log, []);
});

test('Refresh: a refusal that names an earlier time re-arms the schedule there; a later time leaves it alone', async () => {
  for (const refusal of [{ ok: false, reason: 'retry_later', retryAt: T0 + 5 * MIN }, { ok: false, reason: 'unavailable', retryAt: T0 + 5 * MIN }] as HubRefreshAnswer[]) {
    const k = await setup((n) => ok(BUILT0 + (n - 1) * 15 * MIN));
    await k.runner.evaluate(); // next call at nextBuildAt, 14 min ahead
    k.p.setRefresh(refusal);
    await k.runner.refresh();
    await k.clock.advance(5 * MIN - 1);
    assert.equal(k.p.gets(), 1, `${(refusal as { reason: string }).reason}: one ms before the host's time`);
    await k.clock.advance(1);
    assert.equal(k.p.gets(), 2, `${(refusal as { reason: string }).reason}: at the host's time`);
    k.runner.stop();
  }
  const later = await setup((n) => ok(BUILT0 + (n - 1) * 15 * MIN));
  await later.runner.evaluate();
  later.p.setRefresh({ ok: false, reason: 'retry_later', retryAt: T0 + 60 * MIN });
  await later.runner.refresh();
  await later.clock.advance(14 * MIN);
  assert.equal(later.p.gets(), 2, 'a later time does not push the schedule out');
  later.runner.stop();
});

test('Refresh that started the run: an evaluate() meanwhile that finds the rule holding keeps the schedule', async () => {
  const k = await setup(() => ok(BUILT0), false);
  k.p.setRefresh({ ok: true });
  const release = k.p.hold();
  const r = k.runner.refresh();
  await k.clock.advance(0); // the Refresh's pull is waiting in getPack
  k.want.on = true;
  await k.runner.evaluate(); // returns at once: a run is going
  release();
  await r;
  assert.ok(k.clock.pending > 0, 'the schedule stays while the rule holds');
  await k.clock.advance(15 * MIN);
  assert.equal(k.p.gets(), 2);
  k.runner.stop();
});

test('schedule: a time past the 2^31 - 1 ms timer limit is waited for in that many ms, not fired at once', async () => {
  const k = await setup(() => ok(BUILT0, { retryAt: T0 + 60 * 86_400_000 }));
  await k.runner.evaluate();
  await k.clock.advance(2 ** 31 - 2);
  assert.equal(k.p.gets(), 1);
  await k.clock.advance(1);
  assert.equal(k.p.gets(), 2, 'the longest delay, then the next call');
  k.runner.stop();
});

test('onChanged says whether a table was written: a new version true; the same version and a failure false', async () => {
  const { store } = await openFresh();
  const clock = new FakeClock(T0);
  const p = fakePort((n) => (n === 3 ? { ok: false, reason: 'unavailable' } : ok(BUILT0)));
  const seen: boolean[] = [];
  const runner = createHubPackRunner({ port: p.port, store, clock, wanted: async () => true, onChanged: (t) => { seen.push(t); } });
  await runner.pull();
  await runner.pull();
  await runner.pull();
  assert.deepEqual(seen, [true, false, false]);
});

test('the host port keeps no answer from a rejected capabilities(): the next call asks again; a resolved answer is kept', async () => {
  const caps: Array<() => Promise<{ api: string }>> = [async () => { throw new Error('transient'); }, async () => ({ api: '1.27.0' })];
  let capCalls = 0;
  const eve = {
    host: { capabilities: () => caps[Math.min(capCalls++, caps.length - 1)]!() },
    data: { getPack: async () => ({ id: 'market.hubs', version: 'v', sha256: '', size: 2, bytes: new TextEncoder().encode('{}') }), packVersion: async () => ({}), refreshPack: async () => ({ ok: true }) },
  };
  const port = hostHubTablePort(eve);
  assert.deepEqual(await port.get(), { ok: false, reason: 'unavailable' });
  assert.equal((await port.get()).ok, true, 'the second call asked capabilities() again');
  await port.get();
  assert.equal(capCalls, 2, 'the resolved answer is kept');
  let oldCalls = 0;
  const old = hostHubTablePort({ host: { capabilities: async () => { oldCalls++; return { api: '1.26.0' }; } }, data: eve.data });
  await old.get(); await old.get();
  assert.equal(oldCalls, 1, 'a resolved "no" is kept too');
});

// ---- a refusal of the host's own limits reaches the pacer --------------------------------------------------------------

test('the host port throws a refusal of the host\'s own limits (nothing ran) from getPack, packVersion and capabilities(); the pacer sends it again', async () => {
  const refusal = (method: string) => Object.assign(new Error(method), { code: 'rate_limited', message: method });
  let capRefusals = 1, getRefusals = 1, versionRefusals = 1;
  const hits: string[] = [];
  const eve = {
    host: { capabilities: async () => { hits.push('c'); if (capRefusals-- > 0) throw refusal('host.capabilities'); return { api: '1.27.0' }; } },
    data: {
      getPack: async () => { hits.push('g'); if (getRefusals-- > 0) throw refusal('data.getPack'); return { id: 'market.hubs', version: 'v', sha256: '', size: 2, bytes: new TextEncoder().encode('{}') }; },
      packVersion: async () => { hits.push('v'); if (versionRefusals-- > 0) throw refusal('data.packVersion'); return { id: 'market.hubs', version: 'v', sha256: '', size: 2, retryAt: 55 }; },
      refreshPack: async () => ({ ok: true, version: 'v' }),
    },
  };
  // the bare port: the refusal comes out as it came, not as an `unavailable` answer
  const bare = hostHubTablePort(eve);
  await assert.rejects(bare.get(), { code: 'rate_limited', message: 'host.capabilities' });
  await assert.rejects(bare.get(), { code: 'rate_limited', message: 'data.getPack' });
  await assert.rejects(bare.retryAt!(), { code: 'rate_limited', message: 'data.packVersion' });
  assert.deepEqual(hits, ['c', 'c', 'g', 'v'], 'capabilities() asked again after its refusal');

  // through the pacer: each refused call is sent again after a short wait and answers
  capRefusals = 1; getRefusals = 1; versionRefusals = 1; hits.length = 0;
  const h = fakeHost({ start: T0 });
  const paced = pacedHost({ ...h, hubTable: hostHubTablePort(eve) } as HostPort);
  const g = paced.hubTable!.get();
  await h.clock.advance(1000);
  const ga = await g;
  assert.deepEqual([ga.ok, ga.ok && ga.version], [true, 'v'], 'getPack answered after the resends');
  const v = paced.hubTable!.retryAt!();
  await h.clock.advance(1000);
  assert.equal(await v, 55);
  assert.deepEqual(hits, ['c', 'c', 'g', 'g', 'v', 'v']);
});

test('the host port still answers unavailable for a rejection that is not the host\'s own limit (ESI-style rate_limited, unavailable)', async () => {
  const eve = {
    host: { capabilities: async () => ({ api: '1.27.0' }) },
    data: {
      getPack: async () => { throw Object.assign(new Error('ESI asked to slow down'), { code: 'rate_limited', message: 'ESI asked to slow down' }); },
      packVersion: async () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); },
      refreshPack: async () => ({ ok: true, version: 'v' }),
    },
  };
  const port = hostHubTablePort(eve);
  assert.deepEqual(await port.get(), { ok: false, reason: 'unavailable' });
  assert.equal(await port.retryAt!(), null);
});
