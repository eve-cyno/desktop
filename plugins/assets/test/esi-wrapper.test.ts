// The ESI call wrapper over the port (query keys, metadata, one Outcome per call, gate, guard, pause, share waits).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EsiClient, SHARE_JITTER_MS } from '../src/sync/esi.js';
import { ErrorGuard, PluginPause } from '../src/logic/guard.js';
import { CallGate } from '../src/logic/scheduler.js';
import { RATE_SHARE_MESSAGE } from '../src/logic/backoff.js';
import { SHARE_RETRY_MAX } from '../src/logic/pages.js';
import type { EsiPort } from '../src/ports.js';
import { FakeClock } from './fakes/clock.js';
import { FakeEsi, SCOPE_ASSETS, SCOPE_STRUCTURES } from './fakes/esi.js';
import { generate } from './fixtures/assets.js';

const NOW = 1_800_000_000_000;

function setup(opts: { latencyMs?: number; pageSize?: number; cacheAgeMs?: number | null } = {}, port?: (esi: FakeEsi) => EsiPort) {
  const clock = new FakeClock(NOW);
  const esi = new FakeEsi(clock, { latencyMs: 0, ...opts });
  esi.account(7, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: generate(50, 3) });
  const gate = new CallGate(), guard = new ErrorGuard(), pause = new PluginPause();
  const client = new EsiClient({ esi: port ? port(esi) : esi, gate, guard, pause, clock, rand: () => 0.5 });
  return { clock, esi, gate, guard, pause, client };
}

test('assetsPage sends the page query on the assets route and returns the metadata', async () => {
  const { esi, client, clock } = setup({ pageSize: 20, cacheAgeMs: 3_600_000 });
  const r = await client.assetsPage(7, 1);
  assert.equal(r.status, 200);
  assert.deepEqual(r.outcome, { kind: 'ok', fetchedAt: NOW, expiresAt: NOW + 3_600_000 });
  assert.equal(r.meta?.pages, 3);
  assert.equal(r.meta?.lastModified, NOW);
  assert.equal(typeof r.meta?.etag, 'string');
  assert.equal(r.meta?.fromCache, false);
  assert.equal(Array.isArray(r.body) && r.body.length, 20);
  assert.deepEqual(esi.requests.map(q => [q.path, q.query]), [['/characters/7/assets', { page: 1 }]]);
  assert.equal(clock.now(), NOW);
  const p3 = await client.assetsPage(7, 3);
  assert.equal((p3.body as unknown[]).length, 10);
});

test('structure and prices use their allow-listed paths; a structure 403 or 404 is an http outcome marked structure', async () => {
  const { esi, client, guard } = setup();
  esi.structure(1001, { name: 'Keepstar', access: 'forbidden' });
  const forbidden = await client.structure(7, 1001);
  assert.deepEqual(forbidden.outcome, { kind: 'http', status: 403, structure: true });
  const missing = await client.structure(7, 1002);
  assert.deepEqual(missing.outcome, { kind: 'http', status: 404, structure: true });
  esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5 }]);
  const book = await client.prices(7);
  assert.equal(book.outcome.kind, 'ok');
  assert.deepEqual(esi.requests.map(q => q.path), ['/universe/structures/1001', '/universe/structures/1002', '/markets/prices']);
  for (let i = 0; i < 12; i++) await client.structure(7, 1002);
  assert.equal(guard.allows(NOW, false), true, 'structure 403 and 404 never feed the guard (P1-D9)');
});

test('lookup passes the kind and ids, and maps a 404 to an http outcome', async () => {
  const { esi, client } = setup();
  esi.names(7, { 1001: 'My ship' });
  const ok = await client.lookup({ kind: 'character_asset_names', characterId: 7, ids: [1] });
  assert.equal(ok.outcome.kind, 'http', 'id 1 is not owned: ESI answers 404');
  assert.equal(ok.status, 404);
  esi.universe(60003760, 'Jita IV - Moon 4', 'station');
  const names = await client.lookup({ kind: 'universe_names', characterId: 7, ids: [60003760] });
  assert.equal(names.outcome.kind, 'ok');
  assert.deepEqual(names.body, [{ id: 60003760, name: 'Jita IV - Moon 4', category: 'station' }]);
});

test('a rejection becomes one reject outcome: code and message kept, no ESI request, no guard count', async () => {
  const { esi, client, guard, pause } = setup();
  esi.account(8, { scopes: [], assets: [] });
  esi.account(9, { scopes: [SCOPE_ASSETS], token: 'dead' });
  const noScope = await client.assetsPage(8, 1);
  assert.equal(noScope.outcome.kind, 'reject');
  assert.equal(noScope.outcome.kind === 'reject' && noScope.outcome.code, 'not_permitted');
  assert.match((noScope.outcome as { message: string }).message, /has not granted/);
  assert.equal(noScope.status, null);
  const dead = await client.assetsPage(9, 1);
  assert.deepEqual(dead.outcome, { kind: 'reject', code: 'unavailable', message: 're-authorization needed' });
  const unknown = await client.assetsPage(99, 1);
  assert.equal(unknown.outcome.kind === 'reject' && unknown.outcome.code, 'not_found');
  assert.equal(esi.requests.length, 0);
  assert.equal(guard.blockedUntil(), 0);
  assert.equal(pause.active(NOW), false);
});

test('an error without a host code is an internal rejection', async () => {
  const { client } = setup({}, () => ({
    get: () => Promise.reject(new Error('boom')),
    lookup: () => Promise.reject(Object.assign(new Error('odd'), { code: 'weird' })),
  }));
  const a = await client.get({ characterId: 7, path: '/markets/prices' });
  assert.deepEqual(a.outcome, { kind: 'reject', code: 'internal', message: 'boom' });
  const b = await client.lookup({ kind: 'universe_names', characterId: 7, ids: [1] });
  assert.deepEqual(b.outcome, { kind: 'reject', code: 'internal', message: 'odd' });
});

test('a plain-object rejection (the host RPC shape, not an Error) keeps its message; never "[object Object]" (B4 F6)', async () => {
  const { client } = setup({}, () => ({
    get: () => Promise.reject({ code: 'unavailable', message: 're-authorization needed' }),
    lookup: () => Promise.reject({ code: 'weird' }),
  }));
  const a = await client.get({ characterId: 7, path: '/markets/prices' });
  assert.deepEqual(a.outcome, { kind: 'reject', code: 'unavailable', message: 're-authorization needed' });
  const b = await client.lookup({ kind: 'universe_names', characterId: 7, ids: [1] });
  assert.equal(b.outcome.kind === 'reject' && b.outcome.message, 'weird');
});

test('5xx, other 4xx and timeouts feed the guard; ten stop non-user calls', async () => {
  const { esi, client, guard } = setup();
  esi.fault({ path: /assets/, page: 1 }, { status: 503 });
  esi.fault({ path: /assets/, page: 2 }, { reject: 'timeout' });
  for (let i = 0; i < 9; i++) await client.assetsPage(7, i % 2 === 0 ? 1 : 2);
  assert.equal(guard.allows(NOW, false), true);
  await client.assetsPage(7, 1);
  assert.equal(guard.allows(NOW, false), false);
  assert.equal(guard.allows(NOW, true), true);
});

test('a 2xx resets the rate_limited ladder; 420 pauses the plugin for 60 s', async () => {
  const { esi, client, pause } = setup();
  esi.fault({ path: /assets/, times: 1 }, { reject: 'rate_limited', message: 'plugin paused after too many ESI errors' });
  const r = await client.assetsPage(7, 1);
  assert.equal(r.outcome.kind === 'reject' && r.outcome.code, 'rate_limited');
  assert.equal(pause.consecutive, 1);
  assert.equal(pause.until, NOW + 60_000);
  await client.assetsPage(7, 1);
  assert.equal(pause.consecutive, 0, 'a 2xx resets the count');
  esi.fault({ path: /prices/, times: 1 }, { status: 420 });
  const e = await client.prices(7);
  assert.deepEqual(e.outcome, { kind: 'http', status: 420 });
  assert.equal(pause.active(NOW + 59_999), true);
  assert.equal(pause.active(NOW + 60_000), false);
});

test('"plugin rate share exhausted": the wrapper waits and asks THE SAME page again, with no pause and no guard count', async () => {
  const { clock, esi, client, guard, pause } = setup({ pageSize: 20, cacheAgeMs: null });
  for (let i = 0; i < 20; i++) await client.assetsPage(7, 2); // the burst of 20
  const before = esi.requests.length;
  let done: Awaited<ReturnType<typeof client.assetsPage>> | null = null;
  const p = client.assetsPage(7, 2).then(r => { done = r; });
  await clock.advance(500);
  assert.equal(done, null, 'still waiting for a credit');
  await clock.advance(600);
  await p;
  assert.equal(done!.outcome.kind, 'ok');
  assert.equal(esi.requests.length, before + 1, 'the refusals never reached ESI');
  assert.equal(esi.requests.at(-1)!.query?.page, 2, 'the same page');
  assert.equal(pause.consecutive, 0);
  assert.equal(pause.active(clock.now()), false);
  assert.equal(guard.blockedUntil(), 0);
});

test('share waits are bounded: after SHARE_RETRY_MAX refusals the call returns the rejection', async () => {
  const { clock, esi, client } = setup();
  esi.fault({ path: /assets/ }, { reject: 'rate_limited', message: RATE_SHARE_MESSAGE });
  let done: Awaited<ReturnType<typeof client.assetsPage>> | null = null;
  const p = client.assetsPage(7, 1).then(r => { done = r; });
  const wait = 1000 + Math.floor(0.5 * SHARE_JITTER_MS); // setup() draws 0.5
  for (let i = 0; i < SHARE_RETRY_MAX - 1; i++) { await clock.advance(wait); assert.equal(done, null, `wait ${i + 1}`); }
  await clock.advance(wait);
  await p;
  assert.equal(done!.outcome.kind === 'reject' && done!.outcome.message, RATE_SHARE_MESSAGE);
});

// A fair wait for the per-plugin rate share. The share (20 burst, 1 a second, cache hits spend a credit too) is the limit once a run reads cached pages.
const rows64 = Array.from({ length: 64 }, (_, i) => ({ item_id: 1000 + i, type_id: 34, quantity: 1, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false }));

/** Warms ESI's cache with 64 one-row pages (a first read), lets the share refill, and returns the client over it. */
async function warm64() {
  const s = setup({ pageSize: 1 });
  s.esi.account(7, { scopes: [SCOPE_ASSETS], assets: rows64 });
  for (let k = 1; k <= 64; k++) { await s.client.assetsPage(7, k); await s.clock.advance(1000); }
  await s.clock.advance(60_000);
  return s;
}

test('F7b: 64 cached pages read by 3 workers at the share (20 burst, 1 a second): every page is served, no page is refused SHARE_RETRY_MAX times', async () => {
  const { clock, esi, client } = await warm64();
  const hits0 = esi.cacheHits;
  let next = 1;
  const results: { page: number; ok: boolean; waits: number }[] = [];
  const worker = async (): Promise<void> => {
    for (;;) {
      const k = next++;
      if (k > 64) return;
      const r = await client.assetsPage(7, k);
      results.push({ page: k, ok: r.outcome.kind === 'ok', waits: r.shareWaits ?? 0 });
    }
  };
  let finished = 0;
  for (let i = 0; i < 3; i++) void worker().then(() => { finished++; });
  const t0 = clock.now();
  for (let i = 0; finished < 3 && i < 400; i++) await clock.advance(500);
  assert.equal(finished, 3, 'all three workers came to an end');
  assert.equal(results.length, 64);
  assert.deepEqual(results.filter(r => !r.ok).map(r => r.page), [], 'no page was given up on');
  assert.ok(Math.max(...results.map(r => r.waits)) < SHARE_RETRY_MAX / 2, `the worst page was refused ${Math.max(...results.map(r => r.waits))} times`);
  assert.equal(esi.cacheHits - hits0, 64, 'every page was a cache hit');
  assert.ok(clock.now() - t0 <= 70_000, `the run took ${(clock.now() - t0) / 1000} s of virtual time: 20 burst + about 44 s at 1 a second`);
});

test('F7b: share waiters are served in the order of their first refusal (FIFO per character), one retry at a time', async () => {
  const { clock, esi, client } = await warm64();
  for (let i = 0; i < 20; i++) await client.assetsPage(7, 1); // the burst is gone
  const served: number[] = [];
  const done: Promise<unknown>[] = [];
  for (const k of [11, 12, 13, 14, 15, 16]) done.push(client.assetsPage(7, k).then(r => { assert.equal(r.outcome.kind, 'ok'); served.push(k); }));
  let settled = 0;
  void Promise.all(done).then(() => { settled = 1; });
  for (let i = 0; settled === 0 && i < 100; i++) await clock.advance(250);
  assert.equal(settled, 1, 'all six were served');
  assert.deepEqual(served, [11, 12, 13, 14, 15, 16], 'the oldest waiter first');
  assert.equal(esi.requests.length, 64, 'no request was made for the refusals');
});

test('F7b: the share wait is 1 s plus a jitter from the injected random source (the first draw decides the wait)', async () => {
  const draws: number[] = [];
  const clock = new FakeClock(NOW);
  const esi = new FakeEsi(clock, { latencyMs: 0, pageSize: 20 });
  esi.account(7, { scopes: [SCOPE_ASSETS], assets: generate(50, 3) });
  const rand = (): number => { draws.push(0.9); return 0.9; };
  const client = new EsiClient({ esi, gate: new CallGate(), guard: new ErrorGuard(), pause: new PluginPause(), clock, rand });
  esi.fault({ path: /assets/, times: 1 }, { reject: 'rate_limited', message: RATE_SHARE_MESSAGE });
  let done = false;
  void client.assetsPage(7, 1).then(() => { done = true; });
  await clock.advance(1000);
  assert.equal(done, false, 'the jitter is added to the second');
  await clock.advance(SHARE_JITTER_MS);
  assert.equal(done, true);
  assert.equal(draws.length, 1, 'one draw for the one refusal');
});

test('F7b: a stop noticed by the queue head ends the waiters behind it too, with no permit left behind', async () => {
  const { clock, esi, client, gate } = setup();
  esi.fault({ path: /assets/ }, { reject: 'rate_limited', message: RATE_SHARE_MESSAGE });
  let stopped = false;
  const stops = (): number => { if (stopped) throw new Error('engine stopped'); return 0; };
  const results: (string | null)[] = [null, null, null];
  for (let i = 0; i < 3; i++) void client.assetsPage(7, i + 1, stops).then(() => { results[i] = 'resolved'; }, (e: Error) => { results[i] = e.message; });
  await clock.advance(2500);
  assert.deepEqual(results, [null, null, null], 'still waiting');
  stopped = true;
  await clock.advance(1500);
  assert.deepEqual(results, ['engine stopped', 'engine stopped', 'engine stopped']);
  assert.equal(gate.inFlight, 0);
});

// The stops hook (the engine's pause, guard and abort rules) runs before EVERY attempt, retries and queued calls included.
const okAnswer = { body: [], pages: 1, lastModified: null, etag: null, expiresAt: null, fromCache: false } as const;

test('I1: a share retry waits out a plugin pause that opened during the share wait; no ESI call inside the pause (INV7)', async () => {
  let clk!: FakeClock;
  const starts: number[] = [];
  const { clock, esi, client, pause } = setup({ pageSize: 20 }, (fake) => ({
    get: (p) => { starts.push(clk.now()); return fake.get(p); },
    lookup: (p) => fake.lookup(p),
  }));
  clk = clock;
  esi.fault({ path: /assets/, times: 1 }, { reject: 'rate_limited', message: RATE_SHARE_MESSAGE });
  const stops = (): number => Math.max(0, pause.until - clock.now());
  let done: Awaited<ReturnType<typeof client.assetsPage>> | null = null;
  const p = client.assetsPage(7, 1, stops).then(r => { done = r; });
  await clock.advance(500);
  pause.on420(clock.now()); // another job met a 420 while this page waited for its credit
  const until = pause.until;
  await clock.advance(30_000);
  assert.equal(starts.length, 1, 'only the first attempt was made; the retry is held back by the pause');
  assert.equal(done, null);
  await clock.advance(40_000);
  await p;
  assert.equal(done!.outcome.kind, 'ok');
  const all: number[] = [...starts];
  assert.equal(all.length, 2);
  assert.ok(all[1]! >= until, `the retry started at ${all[1]! - NOW}, the pause ends at ${until - NOW}`);
});

test('I1: a stop or Pause noticed during a share wait ends the loop at the next attempt, not after SHARE_RETRY_MAX waits', async () => {
  const { clock, esi, client, gate } = setup();
  esi.fault({ path: /assets/ }, { reject: 'rate_limited', message: RATE_SHARE_MESSAGE });
  let stopped = false;
  const stops = (): number => { if (stopped) throw new Error('engine stopped'); return 0; };
  let result: string | null = null;
  void client.assetsPage(7, 1, stops).then(() => { result = 'resolved'; }, (e: Error) => { result = e.message; });
  await clock.advance(2500);
  assert.equal(result, null, 'still retrying');
  stopped = true;
  await clock.advance(1000);
  assert.equal(result, 'engine stopped');
  assert.equal(gate.inFlight, 0, 'no permit left behind');
  assert.equal(esi.requests.length, 0);
});

test('I2: a call queued at the gate re-checks the stops once it has its permit: a 420 opened by the call ahead holds it until pause.until', async () => {
  let clk!: FakeClock;
  let n = 0;
  const starts: number[] = [];
  const { clock, client, pause, gate } = setup({}, () => ({
    get: async () => {
      starts.push(clk.now());
      const mine = ++n;
      await new Promise<void>(resolve => { clk.setTimeout(() => resolve(), 100); });
      return { status: mine === 1 ? 420 : 200, ...okAnswer };
    },
    lookup: () => Promise.reject(new Error('unused')),
  }));
  clk = clock;
  const stops = (): number => Math.max(0, pause.until - clock.now());
  const calls = [1, 2, 3, 4, 5].map(() => client.prices(7, stops));
  await clock.advance(50);
  assert.equal(gate.inFlight, 4);
  assert.equal(starts.length, 4, 'the fifth call is queued at the gate');
  await clock.advance(200);
  assert.equal(pause.until, NOW + 100 + 60_000, 'the 420 opened the pause');
  assert.equal(starts.length, 4, 'the queued call did not start inside the pause');
  assert.equal(gate.inFlight, 0, 'it gave its permit back while it waits');
  await clock.advance(60_000);
  await Promise.all(calls);
  assert.equal(starts.length, 5);
  assert.ok(starts[4]! >= pause.until, `the fifth call started at ${starts[4]! - NOW}, the pause ends at ${pause.until - NOW}`);
});

test('I2: stops that throw after the permit was taken release it', async () => {
  const { client, gate, esi } = setup();
  esi.prices([]);
  let calls = 0;
  const stops = (): number => { if (++calls > 1) throw new Error('aborted after acquire'); return 0; };
  await assert.rejects(client.prices(7, stops), /aborted after acquire/);
  assert.equal(gate.inFlight, 0);
  assert.equal(esi.requests.length, 0);
});

test('the gate: at most 4 calls in flight and 3 asset pages; waiting calls start as permits are released', async () => {
  let assetNow = 0, assetMax = 0;
  const { clock, esi, client, gate } = setup({ latencyMs: 200, pageSize: 5 }, (fake) => ({
    lookup: (p) => fake.lookup(p),
    get: async (p) => {
      const isAsset = p.path.endsWith('/assets');
      if (isAsset) { assetNow++; assetMax = Math.max(assetMax, assetNow); }
      try { return await fake.get(p); } finally { if (isAsset) assetNow--; }
    },
  }));
  esi.prices([]);
  const calls: Promise<unknown>[] = [];
  for (let k = 1; k <= 10; k++) calls.push(client.assetsPage(7, k));
  for (let i = 0; i < 4; i++) calls.push(client.prices(7));
  await clock.advance(10);
  assert.equal(gate.inFlight, 4);
  assert.equal(gate.assetInFlight, 3);
  await clock.advance(5000);
  const all = await Promise.all(calls) as { outcome: { kind: string } }[];
  assert.ok(all.every(r => r.outcome.kind === 'ok' || r.outcome.kind === 'http'), 'every call came to an outcome');
  assert.equal(esi.maxInFlight, 4);
  assert.equal(assetMax, 3);
  assert.equal(gate.inFlight, 0);
  assert.equal(gate.assetInFlight, 0);
});
