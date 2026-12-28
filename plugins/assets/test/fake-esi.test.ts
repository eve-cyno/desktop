import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Clock } from '../src/ports.js';
import { FakeEsi, SCOPE_ASSETS, SCOPE_STRUCTURES, SCOPE_CORP_ASSETS, type EsiAssetRow } from './fakes/esi.js';

// test/fakes/clock.ts is not needed here: this test runs on a minimal virtual clock of its own
// (the Clock interface of ports.ts plus advance()), so it does not depend on that file.
class TestClock implements Clock {
  t = 1_000_000;
  private seq = 0;
  private timers: { id: number; at: number; f: () => void }[] = [];
  now() { return this.t; }
  setTimeout(f: () => void, ms: number) { const id = ++this.seq; this.timers.push({ id, at: this.t + ms, f }); return id; }
  clearTimeout(h: unknown) { this.timers = this.timers.filter((x) => x.id !== h); }
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      await new Promise((r) => setImmediate(r));
      const due = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((x) => x !== due);
      this.t = due.at;
      due.f();
    }
    this.t = end;
    await new Promise((r) => setImmediate(r));
  }
}

type Settled<T> = { ok: T } | { err: Error & { code?: string } };
const settle = <T>(p: Promise<T>): Promise<Settled<T>> => p.then((ok) => ({ ok }), (err) => ({ err }));
const rows = (n: number, from = 1): EsiAssetRow[] =>
  Array.from({ length: n }, (_, i) => ({ item_id: from + i, type_id: 34, quantity: 1, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false }));
const A = '/characters/1/assets';
const setup = (opts: ConstructorParameters<typeof FakeEsi>[1] = {}) => {
  const clock = new TestClock();
  const esi = new FakeEsi(clock, opts);
  esi.account(1, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: rows(2500) });
  // issue a call, let the fake latency pass on the virtual clock, give the settled result
  const get = async (p: Parameters<FakeEsi['get']>[0], wait = 200) => { const s = settle(esi.get(p)); await clock.advance(wait); return s; };
  const ok = async (p: Parameters<FakeEsi['get']>[0]) => { const r = await get(p); assert.ok('ok' in r, 'err' in r ? `${r.err.code}: ${r.err.message}` : ''); return r.ok; };
  const err = async (p: Parameters<FakeEsi['get']>[0], wait = 200) => { const r = await get(p, wait); assert.ok('err' in r, 'expected a rejection'); return r.err; };
  return { clock, esi, get, ok, err };
};

// ---- constructor options, latency on the injected clock
test('latency: a call answers after latencyMs of the injected clock, not before', async () => {
  const { clock, esi } = setup();
  let done = false;
  const p = esi.get({ characterId: 1, path: A }).then((r) => { done = true; return r; });
  await clock.advance(199);
  assert.equal(done, false);
  await clock.advance(1);
  assert.equal(done, true);
  assert.equal((await p).status, 200);
});
test('latency: latencyMs option is honoured', async () => {
  const { clock, esi } = setup({ latencyMs: 1000 });
  let done = false;
  void esi.get({ characterId: 1, path: A }).then(() => { done = true; });
  await clock.advance(999);
  assert.equal(done, false);
  await clock.advance(1);
  assert.equal(done, true);
});

// ---- accounts and the assets route: paging
test('assets paging: pageSize 1000 splits 2500 rows into 3 pages, page 1 by default', async () => {
  const { ok } = setup();
  const p1 = await ok({ characterId: 1, path: A });
  assert.equal(p1.pages, 3);
  assert.equal((p1.body as unknown[]).length, 1000);
  assert.equal(((p1.body as EsiAssetRow[])[0]).item_id, 1);
  const p3 = await ok({ characterId: 1, path: A, query: { page: 3 } });
  assert.equal((p3.body as unknown[]).length, 500);
  assert.equal(((p3.body as EsiAssetRow[])[0]).item_id, 2001);
});
test('assets paging: pageSize option; empty list is one empty page; a page past the end is 404', async () => {
  const { esi, ok } = setup({ pageSize: 100 });
  assert.equal((await ok({ characterId: 1, path: A })).pages, 25);
  esi.account(2, { scopes: [SCOPE_ASSETS], assets: [] });
  const e = await ok({ characterId: 2, path: '/characters/2/assets' });
  assert.deepEqual([e.status, e.pages, e.body], [200, 1, []]);
  const past = await ok({ characterId: 1, path: A, query: { page: 26 } });
  assert.equal(past.status, 404);
});
test('lastModified: consistent across pages of one list', async () => {
  const { esi, ok } = setup();
  esi.account(1, { scopes: [SCOPE_ASSETS], assets: rows(2500), lastModified: 777_000 });
  for (const page of [1, 2, 3]) assert.equal((await ok({ characterId: 1, path: A, query: { page } })).lastModified, 777_000);
});
test('lastModified: mutate between page reads gives INCONSISTENT values and changes the later page', async () => {
  const { esi, ok } = setup({ latencyMs: 0 });
  esi.account(1, { scopes: [SCOPE_ASSETS], assets: rows(2500), lastModified: 500_000 });
  const p1 = await ok({ characterId: 1, path: A, query: { page: 1 } });
  esi.mutate(1, (a) => { a.push(...rows(10, 9000)); });
  const p2 = await ok({ characterId: 1, path: A, query: { page: 2 } });
  assert.equal(p1.lastModified, 500_000);
  assert.ok(p2.lastModified! > 500_000);
  assert.equal((await ok({ characterId: 1, path: A, query: { page: 3 } })).lastModified, p2.lastModified);
  assert.equal(p2.pages, 3);
});
test('lastModified: skewLastModified makes one page differ without touching the list', async () => {
  const { esi, ok } = setup({ latencyMs: 0 });
  esi.account(1, { scopes: [SCOPE_ASSETS], assets: rows(2500), lastModified: 500_000 });
  esi.skewLastModified(1, 2, 499_000);
  assert.equal((await ok({ characterId: 1, path: A, query: { page: 1 } })).lastModified, 500_000);
  assert.equal((await ok({ characterId: 1, path: A, query: { page: 2 } })).lastModified, 499_000);
});

// ---- other routes
test('structure route: 200 with a name, 403 forbidden, 404 missing', async () => {
  const { esi, ok } = setup({ latencyMs: 0 });
  esi.structure(1001, { name: 'Keepstar', access: 'ok' });
  esi.structure(1002, { name: 'x', access: 'forbidden' });
  const a = await ok({ characterId: 1, path: '/universe/structures/1001' });
  assert.equal(a.status, 200);
  assert.equal((a.body as { name: string }).name, 'Keepstar');
  assert.equal((await ok({ characterId: 1, path: '/universe/structures/1002' })).status, 403);
  assert.equal((await ok({ characterId: 1, path: '/universe/structures/1003' })).status, 404);
});
test('prices route is public: any characterId, no scope, no known character needed', async () => {
  const { esi, ok } = setup({ latencyMs: 0 });
  esi.prices([{ type_id: 34, adjusted_price: 5, average_price: 6 }]);
  const r = await ok({ characterId: 0, path: '/markets/prices' });
  assert.equal(r.status, 200);
  assert.equal((r.body as unknown[]).length, 1);
});

// ---- lookup
test('lookup character_asset_names: names, "None" when unnamed, 404 when an id is not owned', async () => {
  const { esi, clock } = setup();
  esi.account(1, { scopes: [SCOPE_ASSETS], assets: rows(5) });
  esi.names(1, { 2: 'My Ship' });
  const s = settle(esi.lookup({ kind: 'character_asset_names', characterId: 1, ids: [2, 3] }));
  await clock.advance(200);
  const r = await s;
  assert.ok('ok' in r);
  assert.deepEqual(r.ok.body, [{ item_id: 2, name: 'My Ship' }, { item_id: 3, name: 'None' }]);
  const s2 = settle(esi.lookup({ kind: 'character_asset_names', characterId: 1, ids: [2, 999] }));
  await clock.advance(200);
  const r2 = await s2;
  assert.ok('ok' in r2);
  assert.equal(r2.ok.status, 404);
});
test('lookup universe_names needs no scope and rejects unknown ids with 404; locations and corporation kinds exist', async () => {
  const { esi, clock } = setup({ latencyMs: 0 });
  esi.account(5, { scopes: [], assets: [] });
  esi.universe(60003760, 'Jita IV - Moon 4', 'station');
  const r = await esi.lookup({ kind: 'universe_names', characterId: 5, ids: [60003760] });
  assert.deepEqual(r.body, [{ id: 60003760, name: 'Jita IV - Moon 4', category: 'station' }]);
  assert.equal((await esi.lookup({ kind: 'universe_names', characterId: 5, ids: [1] })).status, 404);
  const loc = await esi.lookup({ kind: 'character_asset_locations', characterId: 1, ids: [1] });
  assert.deepEqual(loc.body, [{ item_id: 1, position: { x: 0, y: 0, z: 0 } }]);
  esi.account(7, { scopes: [SCOPE_CORP_ASSETS], assets: rows(1), corporationId: 9_990_000_001, roles: ['Director'] });
  esi.corporation(9_990_000_001, { assets: rows(1) });
  // the corporation kinds take the corporation (required by the broker, as the plugin API says); its assets answer, not the character's
  assert.equal((await esi.lookup({ kind: 'corporation_asset_names', characterId: 7, corporationId: 9_990_000_001, ids: [1] })).status, 200);
  const bare = await settle(esi.lookup({ kind: 'corporation_asset_names', characterId: 7, ids: [1] }));
  assert.ok('err' in bare && bare.err.code === 'bad_params');
  const miss = await settle(esi.lookup({ kind: 'corporation_asset_names', characterId: 1, corporationId: 9_990_000_001, ids: [1] }));
  assert.ok('err' in miss && miss.err.code === 'not_permitted');
  void clock;
});
test('lookup ids: 1..1000 unique positive integers, else bad_params with no request', async () => {
  const { esi } = setup({ latencyMs: 0 });
  const bad = [[], [0], [-1], [1.5], [1, 1], Array.from({ length: 1001 }, (_, i) => i + 1)];
  for (const ids of bad) {
    const r = await settle(esi.lookup({ kind: 'character_asset_names', characterId: 1, ids }));
    assert.ok('err' in r && r.err.code === 'bad_params', JSON.stringify(ids).slice(0, 30));
  }
  const unk = await settle(esi.lookup({ kind: 'bogus' as never, characterId: 1, ids: [1] }));
  assert.ok('err' in unk && unk.err.code === 'bad_params');
  assert.equal(esi.requests.length, 0);
  const max = Array.from({ length: 1000 }, (_, i) => i + 1);
  assert.equal((await esi.lookup({ kind: 'character_asset_names', characterId: 1, ids: max })).status, 200);
});
test('lookup is not cached: two equal calls are two ESI requests', async () => {
  const { esi } = setup({ latencyMs: 0 });
  await esi.lookup({ kind: 'character_asset_names', characterId: 1, ids: [1] });
  await esi.lookup({ kind: 'character_asset_names', characterId: 1, ids: [1] });
  assert.equal(esi.requests.length, 2);
  assert.equal(esi.cacheHits, 0);
});

// ---- allow-list: unknown query keys or keys on other routes -> bad_params
test('bad_params: unknown key, key on another route, string value, more than 4 keys, unknown route, wrong character in path, trailing slash', async () => {
  const { esi, err } = setup({ latencyMs: 0 });
  esi.structure(1001, { name: 'k', access: 'ok' });
  const cases: Parameters<FakeEsi['get']>[0][] = [
    { characterId: 1, path: A, query: { foo: 1 } },
    { characterId: 1, path: A, query: { from_id: 5 } },
    { characterId: 1, path: A, query: { page: '2' } },
    { characterId: 1, path: A, query: { page: 1, a: 1, b: 1, c: 1, d: 1 } },
    { characterId: 1, path: '/universe/structures/1001', query: { page: 1 } },
    { characterId: 0, path: '/markets/prices', query: { page: 1 } },
    { characterId: 1, path: '/nope/' },
    { characterId: 1, path: '/characters/2/assets' },
    { characterId: 1, path: A, query: { page: 0 } },
    // The broker's path rule: ESI's documented form with a trailing slash is refused, on every route.
    { characterId: 1, path: `${A}/`, query: { page: 1 } },
    { characterId: 1, path: '/universe/structures/1001/' },
    { characterId: 0, path: '/markets/prices/' },
  ];
  for (const c of cases) assert.equal((await err(c, 0)).code, 'bad_params', JSON.stringify(c));
  assert.equal(esi.requests.length, 0);
});
test('query values may be number or boolean (page; include_completed is a boolean the assets route still refuses)', async () => {
  const { ok, err } = setup({ latencyMs: 0 });
  assert.equal((await ok({ characterId: 1, path: A, query: { page: 2 } })).status, 200);
  assert.equal((await err({ characterId: 1, path: A, query: { include_completed: true } }, 0)).code, 'bad_params');
});

// ---- metadata
test('etag is a hash of the page: equal for equal content, different for another page or changed content', async () => {
  const { esi, ok } = setup({ latencyMs: 0, cacheAgeMs: null });
  const a = await ok({ characterId: 1, path: A, query: { page: 1 } });
  const a2 = await ok({ characterId: 1, path: A, query: { page: 1 } });
  const b = await ok({ characterId: 1, path: A, query: { page: 2 } });
  assert.ok(a.etag);
  assert.equal(a.etag, a2.etag);
  assert.notEqual(a.etag, b.etag);
  esi.mutate(1, (r) => { r[0]!.quantity = 99; });
  assert.notEqual((await ok({ characterId: 1, path: A, query: { page: 1 } })).etag, a.etag);
});
test('expiresAt is fetchedAt + cache age; null when switched off', async () => {
  const { esi, ok, get } = setup({ cacheAgeMs: 600_000 });
  const r = await ok({ characterId: 1, path: A });
  assert.equal(r.expiresAt, 1_000_000 + 200 + 600_000);
  esi.cacheAgeMs = null;
  const r2 = await get({ characterId: 1, path: A, query: { page: 2 } });
  assert.ok('ok' in r2);
  assert.equal(r2.ok.expiresAt, null);
});
test('fromCache: a repeat inside the cache age answers from cache, no ESI request, no latency', async () => {
  const { clock, esi, ok } = setup({ cacheAgeMs: 600_000 });
  const first = await ok({ characterId: 1, path: A });
  assert.equal(first.fromCache, false);
  assert.equal(esi.requests.length, 1);
  const s = settle(esi.get({ characterId: 1, path: A }));
  await clock.advance(0);
  const r = await s;
  assert.ok('ok' in r);
  assert.equal(r.ok.fromCache, true);
  assert.equal(r.ok.etag, first.etag);
  assert.equal(r.ok.expiresAt, first.expiresAt);
  assert.equal(esi.requests.length, 1);
  assert.equal(esi.cacheHits, 1);
});
test('fromCache: two pages are two cache entries', async () => {
  const { esi, ok } = setup({ latencyMs: 0 });
  await ok({ characterId: 1, path: A, query: { page: 1 } });
  const p2 = await ok({ characterId: 1, path: A, query: { page: 2 } });
  assert.equal(p2.fromCache, false);
  assert.equal(esi.requests.length, 2);
});
test('304: after expiry an unchanged page revalidates (a real request, fromCache true, expiresAt renewed); a changed page is a full answer', async () => {
  const { clock, esi, ok } = setup({ latencyMs: 0, cacheAgeMs: 60_000 });
  const first = await ok({ characterId: 1, path: A });
  await clock.advance(61_000);
  const re = await ok({ characterId: 1, path: A });
  assert.equal(re.status, 200);
  assert.equal(re.fromCache, true);
  assert.equal(re.etag, first.etag);
  assert.deepEqual(re.body, first.body);
  assert.ok(re.expiresAt! > first.expiresAt!);
  assert.equal(esi.requests.length, 2);
  assert.equal(esi.requests[1]!.status, 304);
  assert.equal(esi.revalidations, 1);
  assert.equal(esi.nonOk60s(clock.now()), 0);
  await clock.advance(61_000);
  esi.mutate(1, (r) => { r[0]!.quantity = 5; });
  const full = await ok({ characterId: 1, path: A });
  assert.equal(full.fromCache, false);
  assert.equal(esi.revalidations, 1);
});

// ---- broker rules
test('in flight: 4 calls at once pass, the 5th throws inflight>4; maxInFlight is recorded', async () => {
  const { clock, esi } = setup();
  const four = [1, 2, 3, 4].map((page) => settle(esi.get({ characterId: 1, path: A, query: { page } })));
  const fifth = settle(esi.get({ characterId: 1, path: A, query: { page: 1 } }));
  const r5 = await fifth;
  assert.ok('err' in r5);
  assert.equal(r5.err.message, 'inflight>4');
  await clock.advance(200);
  for (const r of await Promise.all(four)) assert.ok('ok' in r || (r as { err: Error }).err.message !== 'inflight>4');
  assert.equal(esi.maxInFlight, 4);
  // slots are free again
  const again = settle(esi.get({ characterId: 1, path: A, query: { page: 1 } }));
  await clock.advance(200);
  assert.ok('ok' in await again);
});
test('rate share: 20 burst, then rate_limited "plugin rate share exhausted" and no ESI request; cache hits spend a credit', async () => {
  const { esi, get } = setup({ latencyMs: 0 });
  for (let i = 0; i < 20; i++) assert.ok('ok' in await get({ characterId: 1, path: A }, 0), `call ${i + 1}`);
  const before = esi.requests.length;
  const r = await get({ characterId: 1, path: A }, 0);
  assert.ok('err' in r);
  assert.equal(r.err.code, 'rate_limited');
  assert.equal(r.err.message, 'plugin rate share exhausted');
  assert.equal(esi.requests.length, before);
  assert.equal(esi.cacheHits, 19);
});
test('rate share: refills 1 a second, up to the burst; buckets are per character and public is its own', async () => {
  const { clock, esi, get } = setup({ latencyMs: 0 });
  esi.account(2, { scopes: [SCOPE_ASSETS], assets: rows(1) });
  for (let i = 0; i < 20; i++) await get({ characterId: 1, path: A }, 0);
  assert.ok('err' in await get({ characterId: 1, path: A }, 0));
  assert.ok('ok' in await get({ characterId: 2, path: '/characters/2/assets' }, 0));
  esi.prices([]);
  assert.ok('ok' in await get({ characterId: 0, path: '/markets/prices' }, 0));
  await clock.advance(1000);
  assert.ok('ok' in await get({ characterId: 1, path: A }, 0));
  assert.ok('err' in await get({ characterId: 1, path: A }, 0));
  await clock.advance(3_600_000);
  for (let i = 0; i < 20; i++) assert.ok('ok' in await get({ characterId: 1, path: A }, 0), `burst ${i + 1}`);
  assert.ok('err' in await get({ characterId: 1, path: A }, 0));
});
test('error budget: 30 non-2xx in 60 s pause the plugin for 60 s (rate_limited), 29 do not', async () => {
  const { clock, esi, get } = setup({ latencyMs: 0 });
  esi.fault({ path: /assets/ }, { status: 503 });
  for (let i = 0; i < 29; i++) { const r = await get({ characterId: 1, path: A }, 1000); assert.ok('ok' in r && r.ok.status === 503); }
  assert.equal(esi.isPaused(), false);
  assert.equal(esi.nonOk60s(clock.now()), 29);
  const r30 = await get({ characterId: 1, path: A }, 0);
  assert.ok('ok' in r30 && r30.ok.status === 503, 'the 30th answer itself is delivered');
  assert.equal(esi.isPaused(), true);
  assert.equal(esi.nonOk60s(clock.now()), 30);
  const reqs = esi.requests.length;
  await clock.advance(30_000);
  const paused = await get({ characterId: 1, path: A }, 0);
  assert.ok('err' in paused);
  assert.equal(paused.err.code, 'rate_limited');
  assert.notEqual(paused.err.message, 'plugin rate share exhausted');
  assert.equal(esi.requests.length, reqs);
  assert.equal(esi.pauses.length, 1);
  await clock.advance(30_000);
  esi.clearFaults();
  assert.equal(esi.isPaused(), false);
  assert.ok('ok' in await get({ characterId: 1, path: A }, 0));
});
test('nonOk60s(t) counts only answers in the 60 s window ending at t', async () => {
  const { clock, esi, get } = setup({ latencyMs: 0 });
  esi.fault({ path: /assets/ }, { status: 500 });
  const t0 = clock.now();
  for (let i = 0; i < 5; i++) await get({ characterId: 1, path: A }, 10_000);
  assert.equal(esi.nonOk60s(clock.now()), 5);
  assert.equal(esi.nonOk60s(t0 + 20_000), 3);
  assert.equal(esi.nonOk60s(t0 + 60_000), 4, 'the window is (t - 60 s, t]');
  assert.equal(esi.nonOk60s(t0 + 200_000), 0);
});
test('structure 403 with h3: not in the 30-in-60 s budget, own window of 20 in 60 s pauses the plugin', async () => {
  const { clock, esi, get } = setup({ latencyMs: 0 });
  for (let i = 0; i < 25; i++) esi.structure(2000 + i, { name: 's', access: 'forbidden' });
  for (let i = 0; i < 19; i++) await get({ characterId: 1, path: `/universe/structures/${2000 + i}` }, 1000);
  assert.equal(esi.nonOk60s(clock.now()), 0);
  assert.equal(esi.isPaused(), false);
  const r = await get({ characterId: 1, path: '/universe/structures/2019' }, 0);
  assert.ok('ok' in r && r.ok.status === 403);
  assert.equal(esi.isPaused(), true);
  assert.equal(esi.nonOk60s(clock.now()), 0);
  assert.equal(esi.pauses[0]!.reason, 'structure_deny');
  const p = await get({ characterId: 1, path: '/universe/structures/2020' }, 0);
  assert.ok('err' in p && p.err.code === 'rate_limited');
});
test('structure 403 spread thinner than 20 in 60 s never pauses', async () => {
  const { esi, get } = setup({ latencyMs: 0 });
  for (let i = 0; i < 40; i++) esi.structure(3000 + i, { name: 's', access: 'forbidden' });
  for (let i = 0; i < 40; i++) await get({ characterId: 1, path: `/universe/structures/${3000 + i}` }, 4000);
  assert.equal(esi.isPaused(), false);
  assert.equal(esi.pauses.length, 0);
});
test('structure 403 without h3 counts in the main budget like any non-2xx', async () => {
  const { clock, esi, get } = setup({ latencyMs: 0, h3: false });
  for (let i = 0; i < 30; i++) esi.structure(4000 + i, { name: 's', access: 'forbidden' });
  for (let i = 0; i < 29; i++) await get({ characterId: 1, path: `/universe/structures/${4000 + i}` }, 1000);
  assert.equal(esi.nonOk60s(clock.now()), 29);
  assert.equal(esi.isPaused(), false);
  await get({ characterId: 1, path: '/universe/structures/4029' }, 0);
  assert.equal(esi.isPaused(), true);
  assert.equal(esi.pauses[0]!.reason, 'error_budget');
});
test('structure 404 counts as a non-2xx even with h3', async () => {
  const { clock, esi, get } = setup({ latencyMs: 0 });
  await get({ characterId: 1, path: '/universe/structures/9' }, 0);
  assert.equal(esi.nonOk60s(clock.now()), 1);
});
test('missing scope: not_permitted "character N has not granted <scope>; re-authorise it", no request, no error count', async () => {
  const { clock, esi, err } = setup({ latencyMs: 0 });
  esi.account(2, { scopes: [SCOPE_STRUCTURES], assets: rows(1) });
  const e = await err({ characterId: 2, path: '/characters/2/assets' }, 0);
  assert.equal(e.code, 'not_permitted');
  assert.equal(e.message, `character 2 has not granted ${SCOPE_ASSETS}; re-authorise it`);
  esi.account(3, { scopes: [SCOPE_ASSETS], assets: [] });
  const s = await err({ characterId: 3, path: '/universe/structures/1' }, 0);
  assert.equal(s.message, `character 3 has not granted ${SCOPE_STRUCTURES}; re-authorise it`);
  assert.equal(esi.requests.length, 0);
  assert.equal(esi.nonOk60s(clock.now()), 0);
});
test('dead token: unavailable "re-authorization needed", no request, no error count', async () => {
  const { clock, esi, err } = setup({ latencyMs: 0 });
  esi.account(2, { scopes: [SCOPE_ASSETS], token: 'dead', assets: rows(1) });
  const e = await err({ characterId: 2, path: '/characters/2/assets' }, 0);
  assert.equal(e.code, 'unavailable');
  assert.equal(e.message, 're-authorization needed');
  assert.equal(esi.requests.length, 0);
  assert.equal(esi.nonOk60s(clock.now()), 0);
});
test('unknown character: not_found', async () => {
  const { esi, err } = setup({ latencyMs: 0 });
  const e = await err({ characterId: 99, path: '/characters/99/assets' }, 0);
  assert.equal(e.code, 'not_found');
  assert.equal(esi.requests.length, 0);
});

// ---- faults
test('fault status: answers that status as a real request and counts it; page selects the page', async () => {
  const { clock, esi, ok } = setup({ latencyMs: 0 });
  esi.fault({ path: /assets/, page: 2 }, { status: 503 });
  assert.equal((await ok({ characterId: 1, path: A, query: { page: 1 } })).status, 200);
  const r = await ok({ characterId: 1, path: A, query: { page: 2 } });
  assert.equal(r.status, 503);
  assert.equal(r.etag, null);
  assert.equal(esi.nonOk60s(clock.now()), 1);
  assert.equal(esi.requests.at(-1)!.status, 503);
});
test('fault nth and times: starts at the nth matching real request and applies that many times', async () => {
  const { esi, ok } = setup({ latencyMs: 0, cacheAgeMs: null });
  esi.fault({ path: /assets/, nth: 2, times: 2 }, { status: 500 });
  const seq: number[] = [];
  for (let i = 0; i < 5; i++) seq.push((await ok({ characterId: 1, path: A, query: { page: 1 } })).status);
  assert.deepEqual(seq, [200, 500, 500, 200, 200]);
});
test('fault reject: the call rejects with that code and message; no ESI request is recorded', async () => {
  const { esi, err } = setup({ latencyMs: 0 });
  esi.fault({ path: /assets/, times: 1 }, { reject: 'timeout', message: 'esi timed out' });
  const e = await err({ characterId: 1, path: A }, 0);
  assert.equal(e.code, 'timeout');
  assert.equal(e.message, 'esi timed out');
  assert.equal(esi.requests.length, 0);
});
test('fault delayMs: adds latency on the injected clock, then answers normally', async () => {
  const { clock, esi } = setup();
  esi.fault({ path: /assets/, times: 1 }, { delayMs: 5000 });
  let done = false;
  void esi.get({ characterId: 1, path: A }).then(() => { done = true; });
  await clock.advance(5199);
  assert.equal(done, false);
  await clock.advance(1);
  assert.equal(done, true);
});
test('fault applies to lookups by the path "lookup:<kind>"', async () => {
  const { esi } = setup({ latencyMs: 0 });
  esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { status: 503 });
  assert.equal((await esi.lookup({ kind: 'character_asset_names', characterId: 1, ids: [1] })).status, 503);
  assert.equal((await esi.lookup({ kind: 'character_asset_names', characterId: 1, ids: [1] })).status, 200);
});

// ---- records
test('records: requests list the real ESI requests with time, path, query and status', async () => {
  const { esi, ok } = setup({ latencyMs: 0 });
  await ok({ characterId: 1, path: A, query: { page: 2 } });
  assert.equal(esi.requests.length, 1);
  assert.deepEqual({ ...esi.requests[0]! }, { at: 1_000_000, kind: 'get', characterId: 1, path: A, query: { page: 2 }, status: 200 });
});
