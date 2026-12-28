// Engine core: stops, Sync now, Try again, Pause, cycle, the call gate and the start-up/wake spread.
// Virtual time only: the fake clock drives ticks, ESI latency and backoff; no real sleeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort, HostPort, LookupKind } from '../src/ports.js';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent, JobId } from '../src/sync/events.js';
import { builtinRunners, type PackIndex, type RunContext, type Runner, type RunResult } from '../src/sync/runners.js';
import type { EsiCall } from '../src/sync/esi.js';
import type { JobKind } from '../src/logic/scheduler.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, type FakeEsiOptions } from './fakes/esi.js';
import { T } from './fixtures/packs.js';
import { statusFeed } from '../src/pages/status-feed.js';
import { jobKey } from '../src/logic/statusline.js';

const T0 = 1_800_000_000_000;
const H = 3_600_000;
const SCOPES = [SCOPE_ASSETS, SCOPE_STRUCTURES];

// ---- spy: every call that reaches the port, with its virtual time; in-flight counters per kind of call
interface CallRec { at: number; kind: 'get' | 'lookup'; characterId: number; path: string }
class SpyEsi implements EsiPort {
  calls: CallRec[] = [];
  inflight = 0; maxInflight = 0; assetInflight = 0; maxAssetInflight = 0;
  constructor(private readonly h: FakeHost) {}
  async get(p: Parameters<EsiPort['get']>[0]): ReturnType<EsiPort['get']> {
    this.calls.push({ at: this.h.clock.now(), kind: 'get', characterId: p.characterId, path: p.path });
    const asset = /\/assets$/.test(p.path);
    this.inflight++; this.maxInflight = Math.max(this.maxInflight, this.inflight);
    if (asset) { this.assetInflight++; this.maxAssetInflight = Math.max(this.maxAssetInflight, this.assetInflight); }
    try { return await this.h.esi.get(p); } finally { this.inflight--; if (asset) this.assetInflight--; }
  }
  async lookup(p: Parameters<EsiPort['lookup']>[0]): ReturnType<EsiPort['lookup']> {
    this.calls.push({ at: this.h.clock.now(), kind: 'lookup', characterId: p.characterId, path: `lookup:${p.kind}` });
    this.inflight++; this.maxInflight = Math.max(this.maxInflight, this.inflight);
    try { return await this.h.esi.lookup(p); } finally { this.inflight--; }
  }
  /** The kind of job a call belongs to (the stubs use one route per kind). */
  static jobKind(c: CallRec): JobKind | 'prices' {
    if (/\/assets$/.test(c.path)) return 'assets';
    if (c.path === '/markets/prices') return 'prices';
    if (/structures/.test(c.path)) return 'structures';
    return 'asset_names';
  }
}

// ---- stub runners: one ESI route per kind, so a call identifies its job
interface Counters { runs: number; maxRuns: number }
function failedOrOk(r: EsiCall, extra: Partial<Extract<RunResult, { status: 'ok' }>> = {}): RunResult {
  if (r.outcome.kind !== 'ok') return { status: 'failed', outcome: r.outcome };
  return { status: 'ok', expiresAt: r.meta?.expiresAt ?? null, ...extra };
}
/** assets: page 1, then pages 2..`pages` in parallel; checks Pause between the steps like the real runner will. */
function assetsStub(c: Counters = { runs: 0, maxRuns: 0 }, pages = 5): Runner {
  return {
    kind: 'assets', timerS: 3600, scope: 'character', subjectOf: o => o,
    async run(ctx: RunContext): Promise<RunResult> {
      c.runs++; c.maxRuns = Math.max(c.maxRuns, c.runs);
      try {
        const owner = ctx.job.ownerCharId;
        const p1 = await ctx.esi.assetsPage(owner, 1);
        if (p1.outcome.kind !== 'ok') return { status: 'failed', outcome: p1.outcome };
        const fetchedAt = ctx.clock.now();
        if (ctx.shouldAbort()) return { status: 'aborted' };
        const ks = Array.from({ length: pages - 1 }, (_, i) => i + 2);
        const rest = await Promise.all(ks.map(k => ctx.esi.assetsPage(owner, k)));
        const bad = rest.find(r => r.outcome.kind !== 'ok');
        if (bad) return { status: 'failed', outcome: bad.outcome };
        return { status: 'ok', fetchedAt, expiresAt: p1.meta?.expiresAt ?? null, upToDate: p1.meta?.fromCache === true };
      } finally { c.runs--; }
    },
  };
}
const namesStub = (): Runner => ({
  kind: 'asset_names', timerS: 3600, scope: 'character', subjectOf: o => o,
  async run(ctx) { return failedOrOk(await ctx.esi.lookup({ kind: 'character_asset_names' as LookupKind, characterId: ctx.job.ownerCharId, ids: [ctx.job.ownerCharId * 100 + 1] }), { fetchedAt: ctx.clock.now() }); },
});
const structuresStub = (): Runner => ({
  kind: 'structures', timerS: 3600, scope: 'character', subjectOf: () => 0,
  async run(ctx) { return failedOrOk(await ctx.esi.structure(ctx.job.ownerCharId, 1000), { fetchedAt: ctx.clock.now() }); },
});
const pricesStub = (): Runner => ({
  kind: 'prices', timerS: 3600, scope: 'local', subjectOf: () => 0,
  async run(ctx) { return failedOrOk(await ctx.esi.prices(ctx.characters[0]!), { fetchedAt: ctx.clock.now() }); },
});

// ---- rig
const assetRowsOf = (id: number, n = 5) => Array.from({ length: n }, (_, i) => ({ item_id: id * 100 + i + 1, type_id: 34, quantity: 1, location_id: 60003760, location_type: 'station' as const, location_flag: 'Hangar', is_singleton: false }));

interface Rig { h: FakeHost; spy: SpyEsi; store: Store; engine: Engine; events: EngineEvent[]; chars: number[]; stuck: string | null }
async function rig(o: {
  chars: number[]; runners: Runner[]; firstRun?: boolean; settings?: Record<string, unknown>; esi?: FakeEsiOptions; assetRows?: number; seed?: number;
  pack?: PackIndex;
  /** Wraps the store the engine gets (a test that fails one write); the rig's own `store` stays the real one. */
  wrapStore?: (s: Store) => Store;
}): Promise<Rig> {
  const h = fakeHost({ start: T0, characters: o.chars.map(id => ({ id, name: `C${id}` })), settings: o.settings, esi: { pageSize: 1, ...o.esi }, seed: o.seed });
  for (const id of o.chars) {
    h.esi.account(id, { scopes: SCOPES, assets: assetRowsOf(id, o.assetRows ?? 5) });
  }
  h.esi.universe(1, 'Thing', 'station');
  h.esi.structure(1000, { name: 'Keepstar', access: 'ok' });
  const store = await openStore(h.db);
  if (o.firstRun !== false) await setFirstRun(h);
  const spy = new SpyEsi(h);
  // The engine's store, bounded (the pattern of the station-book rig: LOOP_CALLS in stationbook-structures.test.ts). A job that is due again at the same virtual
  // moment for ever (for example if bad_params did not stop the session) loops on microtasks only, with no timer, so neither the fake clock nor
  // the test timeout can end it. Past LOOP_CALLS store calls at one virtual moment the engine stops and run() fails the test with the reason, instead of the file hanging.
  const LOOP_CALLS = 20_000;
  let at = -1, n = 0;
  const count = (): void => {
    if (h.clock.now() !== at) { at = h.clock.now(); n = 0; }
    if (++n === LOOP_CALLS) { rig.stuck = `${LOOP_CALLS} store calls at virtual +${at - T0} ms: an engine loop at one virtual time`; engine.stop(); }
  };
  const inner = o.wrapStore ? o.wrapStore(store) : store;
  const bounded: Store = {
    all: q => { count(); return inner.all(q); },
    pages: q => { count(); return inner.pages(q); },
    write: (name, statements) => { count(); return inner.write(name, statements); },
  };
  const engine = new Engine({ store: bounded, esi: spy, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: o.runners, ...(o.pack ? { pack: async () => o.pack! } : {}) });
  const events: EngineEvent[] = [];
  engine.events.on(e => events.push(e));
  const rig: Rig = { h, spy, store, engine, events, chars: o.chars, stuck: null };
  return rig;
}
async function setFirstRun(h: FakeHost): Promise<void> {
  await h.db.write({ statements: [{ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_run_done_at', ?1)", params: [String(h.clock.now())] }] });
}
/** Advances virtual time in 1 s steps (a step fires due timers and flushes microtasks between them); fails when the rig's store bound stopped an engine loop at one virtual time (rig: LOOP_CALLS). */
async function run(r: Rig, ms: number, step = 1000): Promise<void> {
  for (let t = 0; t < ms; t += step) {
    await r.h.clock.advance(step);
    if (r.stuck !== null) assert.fail(r.stuck);
  }
}
/** Awaits a direct engine or clock call and fails the test when the rig's store bound stopped an engine loop meanwhile (the checks of run() only cover the stepped time). */
async function ck<T>(r: Rig, p: Promise<T>): Promise<T> {
  const v = await p;
  if (r.stuck !== null) assert.fail(r.stuck);
  return v;
}
interface Row { owner_char_id: number; kind: string; subject_id: number; state: string; next_due_at: number; last_ok_at: number | null; last_try_at: number | null; fails: number; error_code: string | null; error_note: string | null; cursor: number | null; pages: number | null }
function rows(r: Rig, where = '1=1'): Row[] {
  return r.h.db.raw.prepare(`SELECT * FROM sync_state WHERE ${where} ORDER BY owner_char_id, kind`).all() as unknown as Row[];
}
function row(r: Rig, owner: number, kind: string): Row {
  const x = rows(r, `owner_char_id = ${owner} AND kind = '${kind}'`)[0];
  assert.ok(x, `row ${owner}/${kind}`);
  return x;
}
const job = (owner: number, kind: JobKind): JobId => ({ ownerCharId: owner, kind, subjectId: kind === 'structures' ? 0 : owner });
const callsOf = (r: Rig, kind: JobKind | 'prices', from = 0) => r.spy.calls.filter(c => c.at >= from && SpyEsi.jobKind(c) === kind);

// ---- the store bound on direct awaits
test('ck: a direct await fails with the loop reason once the store bound stopped an engine loop at one virtual time', async () => {
  const r = await rig({ chars: [1], runners: [assetsStub()] });
  const loop = (): Promise<void> => new Promise<void>(res => { r.stuck = '20000 store calls at virtual +0 ms: an engine loop at one virtual time'; res(); });
  await assert.rejects(ck(r, r.engine.start().then(loop)), /an engine loop at one virtual time/);
  r.stuck = null;
  await assert.rejects(ck(r, r.h.clock.advance(1).then(loop)), /an engine loop at one virtual time/);
  r.stuck = null;
  assert.equal(await ck(r, Promise.resolve(7)), 7, 'no loop: the value passes through');
  r.engine.stop();
});

test('ck: a real engine loop (a runner that re-queries the store for ever at one virtual time) is stopped by the bound and ck rejects with the reason', async () => {
  const loop: Runner = {
    kind: 'asset_names', timerS: 3600, scope: 'character', subjectOf: o => o,
    async run(ctx) { while (!ctx.shouldAbort()) await ctx.store.all({ name: 'loop', sql: 'SELECT 1', params: [] }); return { status: 'aborted' }; },
  };
  const r = await rig({ chars: [1], runners: [loop] });
  await assert.rejects(ck(r, r.engine.start({ spread: false }).then(() => r.h.clock.advance(1))), /an engine loop at one virtual time/);
  r.engine.stop();
});

// ---- registry
test('registry: assets, names, structures, prices, the wallet and the market kinds are registered with their timers and scopes', () => {
  const by = new Map(builtinRunners().map(x => [x.kind, x]));
  assert.deepEqual([...by.keys()].sort(), [
    'asset_names', 'assets', 'blueprints', 'char_public', 'contract_items', 'contracts', 'corp_asset_names', 'corp_assets', 'corp_blueprints', 'corp_divisions', 'corp_jobs', 'corp_orders', 'corp_wallets',
    'jobs', 'journal', 'names', 'orders', 'orders_history', 'prices', 'roles', 'station_book', 'structures', 'transactions', 'wallet',
  ]);
  assert.equal(by.get('assets')!.timerS, 3600);
  assert.equal(by.get('assets')!.scope, 'character');
  assert.equal(by.get('assets')!.subjectOf(77), 77);
  assert.equal(by.get('prices')!.scope, 'local');
  assert.equal(by.get('prices')!.timerS, 3600);
  assert.equal(by.get('asset_names')!.scope, 'character');
  assert.equal(by.get('asset_names')!.timerS, null);
  assert.equal(by.get('asset_names')!.subjectOf(77), 77);
  assert.equal(by.get('structures')!.subjectOf(77), 0);
});

// ---- stops
test('stop before Start: no call and no row until meta.first_run_done_at is set; then jobs run without the start-up spread', async () => {
  const r = await rig({ chars: [1, 2], runners: [assetsStub(), namesStub()], firstRun: false });
  await ck(r, r.engine.start());
  await run(r, 5 * 60_000);
  assert.equal(r.spy.calls.length, 0);
  assert.equal(rows(r).length, 0, 'D1: Start creates the rows, not the engine');
  await setFirstRun(r.h);
  const t = r.h.clock.now();
  await ck(r, r.engine.tick());
  await run(r, 3000);
  assert.ok(r.spy.calls.length > 0, 'the user asked: jobs start at once');
  assert.ok(r.spy.calls[0]!.at - t <= 1000, `first call ${r.spy.calls[0]!.at - t} ms after Start`);
  await run(r, 60_000);
  assert.deepEqual(rows(r).map(x => x.state), ['ok', 'ok', 'ok', 'ok']);
  r.engine.stop();
});

test('Pause (syncPaused): no call starts, not even Sync now; on resume jobs run', async () => {
  const r = await rig({ chars: [1, 2], runners: [assetsStub(), namesStub()], settings: { syncPaused: true } });
  await ck(r, r.engine.start());
  await run(r, 10 * 60_000);
  assert.equal(r.spy.calls.length, 0);
  assert.equal(await ck(r, r.engine.syncNow()), 4, 'Sync now marks the jobs');
  await run(r, 60_000);
  assert.equal(r.spy.calls.length, 0, 'Pause blocks even user-asked jobs');
  r.h.settings.set('syncPaused', false);
  await run(r, 5000);
  assert.ok(r.spy.calls.length > 0, 'resumed');
  await run(r, 60_000);
  assert.ok(rows(r).every(x => x.state === 'ok'));
  r.engine.stop();
});

test('Pause during an asset run: no further page call, the persisted row stays untouched, the job reruns after Resume (P1-D12)', async () => {
  const r = await rig({ chars: [1], runners: [assetsStub()] });
  await r.engine.start({ spread: false });
  await ck(r, r.h.clock.advance(100));              // page 1 is requested, its answer is 100 ms away
  assert.equal(r.spy.calls.length, 1);
  const row0 = JSON.stringify(rows(r));
  r.h.settings.set('syncPaused', true);
  await run(r, 5000, 100);
  assert.equal(r.spy.calls.length, 1, 'no page after Pause');
  assert.equal(JSON.stringify(rows(r)), row0, 'row untouched: not incomplete, not ok');
  assert.equal(rows(r)[0]!.state, 'never');
  assert.ok(r.events.some(e => e.type === 'run-end' && e.result === 'aborted'));
  r.h.settings.set('syncPaused', false);
  await run(r, 30_000);
  assert.equal(rows(r)[0]!.state, 'ok');
  assert.equal(callsOf(r, 'assets').length, 1 + 5, 'the rerun reads all five pages');
  r.engine.stop();
});

test('plugin pause (rate_limited): the job is paused with its retry after the pause; no call starts inside the pause, not even a user-asked one (INV7)', async () => {
  const r = await rig({ chars: [1], runners: [assetsStub(undefined, 1), namesStub()] });
  r.h.esi.fault({ path: /\/assets$/, times: 1 }, { reject: 'rate_limited', message: 'plugin paused after too many ESI errors' });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  const failedAt = r.spy.calls.find(c => SpyEsi.jobKind(c) === 'assets')!.at;
  const until = r.engine.snapshot().pluginPausedUntil;
  assert.ok(until > failedAt + 40_000 && until <= failedAt + 75_000, `pause ${until - failedAt} ms (60 s +-20 %)`);
  const a = row(r, 1, 'assets');
  assert.equal(a.state, 'paused');
  assert.ok(a.next_due_at >= until, 'the job retries after the pause');
  const n = r.spy.calls.length;
  await run(r, 20_000);
  assert.equal(await ck(r, r.engine.tryAgain(job(1, 'assets'))), true);
  assert.equal(await ck(r, r.engine.tryAgain(job(1, 'asset_names'))), true);
  await run(r, Math.max(0, until - r.h.clock.now() - 1000));
  assert.equal(r.spy.calls.filter(c => c.at > failedAt + 300 && c.at < until).length, 0, 'no call started inside the pause');
  assert.equal(r.spy.calls.length, n, 'not even the user-asked ones');
  await run(r, 60_000);
  assert.ok(callsOf(r, 'assets').length >= 2, 'the job retried after the pause');
  assert.equal(row(r, 1, 'assets').state, 'ok');
  r.engine.stop();
});

test('plugin pause: a run in flight waits out the pause before its next page', async () => {
  const slow: Runner = {
    kind: 'assets', timerS: 3600, scope: 'character', subjectOf: o => o,
    async run(ctx) {
      const p1 = await ctx.esi.assetsPage(ctx.job.ownerCharId, 1);
      if (p1.outcome.kind !== 'ok') return { status: 'failed', outcome: p1.outcome };
      await new Promise<void>(res => { ctx.clock.setTimeout(() => res(), 1000); });
      const p2 = await ctx.esi.assetsPage(ctx.job.ownerCharId, 2);
      return p2.outcome.kind === 'ok' ? { status: 'ok', fetchedAt: ctx.clock.now() } : { status: 'failed', outcome: p2.outcome };
    },
  };
  const r = await rig({ chars: [1, 2], runners: [slow, namesStub()] });
  // character 2's names call is rejected while character 1's run sleeps between its pages
  r.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { reject: 'rate_limited', message: 'plugin paused after too many ESI errors' });
  await r.engine.start({ spread: false });
  await run(r, 1500);
  const until = r.engine.snapshot().pluginPausedUntil;
  assert.ok(until > r.h.clock.now() + 40_000, 'paused');
  const page2At = (): number | undefined => r.spy.calls.find(c => c.characterId === 1 && SpyEsi.jobKind(c) === 'assets' && c.at > T0 + 1000)?.at;
  assert.equal(page2At(), undefined, 'page 2 has not been asked');
  await run(r, until - r.h.clock.now() - 500);
  assert.equal(page2At(), undefined, 'still waiting just before the end of the pause');
  await run(r, 3000);
  assert.ok(page2At()! >= until, `page 2 asked at +${page2At()! - until} ms after the pause`);
  await run(r, 5000);
  assert.equal(row(r, 1, 'assets').state, 'ok');
  r.engine.stop();
});

test('own guard: after 10 failures in 60 s no non-user call starts for 60 s; a Try again call goes through (U3, INV7)', async () => {
  const chars = Array.from({ length: 11 }, (_, i) => i + 1);
  const r = await rig({ chars, runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/, times: 10 }, { status: 503 });
  await r.engine.start({ spread: false });
  // the 11th character's job is not due yet; it becomes due while the guard is on
  await r.h.db.write({ statements: [{ sql: "UPDATE sync_state SET next_due_at = ?1 WHERE owner_char_id = 11", params: [r.h.clock.now() + 1500] }] });
  await run(r, 12_000);
  const fails = r.spy.calls.slice(0, 10).map(c => c.at);
  const tripped = Math.max(...fails) + 200;
  assert.equal(r.spy.calls.length, 10, 'the 11th job waits for the guard');
  assert.equal(rows(r, "state = 'error'").length, 10);
  await run(r, 30_000);
  assert.equal(r.spy.calls.length, 10, 'still guarded');
  assert.equal(await ck(r, r.engine.tryAgain(job(11, 'asset_names'))), true);
  await run(r, 12_000);
  assert.equal(r.spy.calls.length, 11, 'the user-asked call started inside the guard');
  assert.ok(r.spy.calls[10]!.at < tripped + 60_000);
  assert.equal(row(r, 11, 'asset_names').state, 'ok');
  r.engine.stop();
});

test('own guard: a run in flight waits out the guard before its next page, unless the user asked for it', async () => {
  const slow = (): Runner => ({
    kind: 'assets', timerS: 3600, scope: 'character', subjectOf: o => o,
    async run(ctx) {
      const p1 = await ctx.esi.assetsPage(ctx.job.ownerCharId, 1);
      if (p1.outcome.kind !== 'ok') return { status: 'failed', outcome: p1.outcome };
      await new Promise<void>(res => { ctx.clock.setTimeout(() => res(), 2000); });
      const p2 = await ctx.esi.assetsPage(ctx.job.ownerCharId, 2);
      return p2.outcome.kind === 'ok' ? { status: 'ok', fetchedAt: ctx.clock.now() } : { status: 'failed', outcome: p2.outcome };
    },
  });
  const chars = Array.from({ length: 11 }, (_, i) => i + 1);          // character 1 reads assets, 2..11 fail ten times
  for (const asked of [false, true]) {
    const r = await rig({ chars, runners: [slow(), namesStub()] });
    r.h.esi.fault({ path: /lookup:character_asset_names/, times: 10 }, { status: 503 });
    await r.engine.start({ spread: false });
    if (asked) await ck(r, r.engine.tryAgain(job(1, 'assets')));            // user-asked from the start
    await run(r, 3000);
    const guardUntil = r.engine.snapshot().guardUntil;
    assert.ok(guardUntil > r.h.clock.now(), 'ten failures tripped the guard');
    await run(r, 70_000);
    const page2 = r.spy.calls.filter(c => c.characterId === 1 && SpyEsi.jobKind(c) === 'assets')[1]!;
    if (asked) assert.ok(page2.at < guardUntil, `user-asked: page 2 at +${page2.at - T0} ms, inside the guard`);
    else assert.ok(page2.at >= guardUntil, `page 2 waited for the guard: +${page2.at - guardUntil} ms`);
    r.engine.stop();
  }
});

// ---- Sync now and Try again
test('Sync now: jobs tried less than 60 s ago are skipped, the rest run before their timer', async () => {
  const r = await rig({ chars: [1, 2], runners: [assetsStub(undefined, 1), namesStub()] });
  await r.engine.start({ spread: false });
  await run(r, 30_000);
  assert.ok(rows(r).every(x => x.state === 'ok'));
  const n = r.spy.calls.length;
  assert.equal(await ck(r, r.engine.syncNow()), 0, 'all four jobs were tried less than 60 s ago');
  await run(r, 20_000);
  assert.equal(r.spy.calls.length, n);
  await run(r, 40_000);                       // now > 60 s since the last try
  assert.equal(await ck(r, r.engine.syncNow()), 4);
  await run(r, 30_000);
  assert.equal(r.spy.calls.length, n + 4);
  assert.ok(rows(r).every(x => x.last_try_at! > T0 + 60_000));
  r.engine.stop();
});

test('Sync now marks the price job too, and a running job is not marked twice', async () => {
  const r = await rig({ chars: [1], runners: [assetsStub(undefined, 1), pricesStub()] });
  r.h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5 }]);
  await r.engine.start({ spread: false });
  await run(r, 30_000);
  await run(r, 60_000);
  const n = r.spy.calls.length;
  assert.equal(await r.engine.syncNow(), 2);
  assert.equal(await r.engine.syncNow(), 0, 'already marked');
  await run(r, 20_000);
  assert.equal(r.spy.calls.length, n + 2);
  r.engine.stop();
});

test('Try again: a failed job runs at once, not at its backoff time; success clears the error', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { status: 503 });
  await r.engine.start({ spread: false });
  await run(r, 5000);
  const a = row(r, 1, 'asset_names');
  assert.equal(a.state, 'error');
  assert.equal(a.error_code, '503');
  assert.equal(a.fails, 1);
  assert.ok(a.next_due_at >= T0 + 60_000 && a.next_due_at < T0 + 70_000, '5xx ladder: 60 s');
  const n = r.spy.calls.length;
  assert.equal(await r.engine.tryAgain(job(1, 'asset_names')), true);
  assert.equal(await r.engine.tryAgain(job(99, 'asset_names')), false, 'unknown job');
  await run(r, 12_000);
  assert.equal(r.spy.calls.length, n + 1);
  const b = row(r, 1, 'asset_names');
  assert.equal(b.state, 'ok');
  assert.equal(b.fails, 0);
  assert.equal(b.error_code, null);
  r.engine.stop();
});

// ---- classification persisted by the engine (6.4)
test('5xx walks the ladder 60 s, 5 min, 15 min', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/ }, { status: 503 });
  await r.engine.start({ spread: false });
  const steps: number[] = [];
  for (let i = 0; i < 3; i++) {
    await run(r, 3000);
    const a = row(r, 1, 'asset_names');
    steps.push(Math.round((a.next_due_at - a.last_try_at!) / 60_000));
    if (i < 2) await run(r, Math.max(0, a.next_due_at - r.h.clock.now()) + 11_000);
  }
  assert.deepEqual(steps, [1, 5, 15]);
  assert.equal(row(r, 1, 'asset_names').fails, 3);
  r.engine.stop();
});

test('bad_params stops the job for the session; Try again still runs it', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/ }, { reject: 'bad_params', message: 'nope' });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  const b = row(r, 1, 'asset_names');
  assert.equal(b.state, 'error');
  assert.equal(b.error_code, 'bad_params');
  const n = r.spy.calls.length;
  await run(r, 2 * H);
  assert.equal(r.spy.calls.length, n, 'stopped for this session');
  assert.equal(await r.engine.tryAgain(job(1, 'asset_names')), true);
  await run(r, 12_000);
  assert.equal(r.spy.calls.length, n + 1, 'a user-asked run still goes through');
  r.engine.stop();
});

test('a rejection leaves a scrubbed, capped note: no ids, no URLs, no paths; an http failure and a runner note are untouched', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/ }, { reject: 'bad_params', message: `invalid ESI path "/characters/90000101/wallet/" at https://esi.evetech.net/x?t=1 ${'z'.repeat(400)}` });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  const a = row(r, 1, 'asset_names');
  assert.equal(a.error_code, 'bad_params');
  assert.ok(a.error_note !== null && a.error_note.startsWith('invalid ESI path'), String(a.error_note));
  assert.ok(!/90000101|evetech|\/characters|https?:/.test(a.error_note), a.error_note);
  assert.ok(a.error_note.length <= 120, String(a.error_note.length));
  r.engine.stop();
  const q = await rig({ chars: [1], runners: [namesStub()] });
  q.h.esi.fault({ path: /lookup:character_asset_names/ }, { status: 503 });
  await q.engine.start({ spread: false });
  await run(q, 3000);
  assert.equal(row(q, 1, 'asset_names').error_note, null, 'an http status has its code, no note');
  q.engine.stop();
});

test('scope_missing is retried every 15 min; reauth takes every kind of the character and a later success wakes them', async () => {
  const r = await rig({ chars: [1, 2], runners: [assetsStub(undefined, 1), namesStub(), structuresStub()] });
  r.h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: assetRowsOf(1) });          // no structures scope
  await r.engine.start({ spread: false });
  await run(r, 6000);
  const s = row(r, 1, 'structures');
  assert.equal(s.state, 'scope_missing');
  assert.equal(s.error_note, null, 'scope_missing says it all: no host text is stored');
  assert.ok(s.next_due_at >= T0 + 15 * 60_000 && s.next_due_at < T0 + 15 * 60_000 + 10_000);
  assert.equal(row(r, 1, 'assets').state, 'ok');
  // the token of character 2 dies: one kind learns it, all kinds of that character follow
  r.h.esi.account(2, { scopes: SCOPES, token: 'dead', assets: assetRowsOf(2) });
  await run(r, 61_000);
  await r.engine.syncNow();
  await run(r, 15_000);
  assert.deepEqual(rows(r, 'owner_char_id = 2').map(x => x.state), ['reauth', 'reauth', 'reauth']);
  const due = rows(r, 'owner_char_id = 2').map(x => x.next_due_at);
  assert.ok(due.every(d => d >= r.h.clock.now() + 14 * 60_000), `every kind retries in about 15 min: ${due.map(d => d - r.h.clock.now())}`);
  // the user re-authorises; one successful call and the other kinds are due now
  r.h.esi.account(2, { scopes: SCOPES, assets: assetRowsOf(2) });
  await r.engine.tryAgain(job(2, 'assets'));
  await run(r, 12_000);
  assert.equal(row(r, 2, 'assets').state, 'ok');
  await run(r, 15_000);
  assert.deepEqual(rows(r, 'owner_char_id = 2').map(x => x.state), ['ok', 'ok', 'ok']);
  r.engine.stop();
});

test('not_found stops the job for the session and asks for the removal check', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/ }, { reject: 'not_found', message: 'character 1 is unknown' });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  assert.ok(r.events.some(e => e.type === 'characters-check'));
  assert.equal(row(r, 1, 'asset_names').state, 'never', 'state unchanged');
  const n = r.spy.calls.length;
  await run(r, 30 * 60_000);
  assert.equal(r.spy.calls.length, n);
  r.engine.stop();
});

// ---- cycle
test('cycle: opens with the first asset run, counts characters and swaps, closes when no asset job is due or running', async () => {
  const r = await rig({ chars: [1, 2, 3], runners: [assetsStub(undefined, 1), namesStub()] });
  await seedSynced(r, 'assets');
  await ck(r, r.engine.start());                     // start-up spread: the asset jobs begin up to 60 s apart
  await run(r, 3 * 60_000);
  const starts = r.events.filter(e => e.type === 'cycle-start');
  const ends = r.events.filter((e): e is Extract<EngineEvent, { type: 'cycle-end' }> => e.type === 'cycle-end');
  assert.equal(starts.length, 1, 'one cycle for the whole start-up, not one per run');
  assert.deepEqual(starts[0], { type: 'cycle-start', characters: 3 });
  assert.equal(ends.length, 1);
  assert.equal(ends[0]!.characters, 3);
  assert.equal(ends[0]!.updated, 3);
  assert.equal(ends[0]!.upToDate, false);
  assert.equal(r.engine.snapshot().cycle, null);
  assert.ok(ends[0]!.nextAssetDueAt! >= T0 + H);
  r.engine.stop();
});

test('cycle: every asset run answered from cache makes the cycle Up to date', async () => {
  const r = await rig({ chars: [1, 2], runners: [assetsStub(undefined, 1)] });
  await r.engine.start({ spread: false });
  await run(r, 30_000);
  r.events.length = 0;
  await run(r, 61_000);
  await r.engine.syncNow();
  await run(r, 30_000);                       // the fake serves page 1 from its cache (age 1 h)
  const end = r.events.find((e): e is Extract<EngineEvent, { type: 'cycle-end' }> => e.type === 'cycle-end');
  assert.ok(end);
  assert.equal(end.updated, 2);
  assert.equal(end.upToDate, true);
  assert.ok(end.nextAssetDueAt! > r.h.clock.now());
  r.engine.stop();
});

// ---- order, removal, stop
test('start order: prices, then names and structures, then assets (class 3 < 4 < 5), one character list order', async () => {
  const r = await rig({ chars: [5, 6], runners: [assetsStub(undefined, 1), namesStub(), structuresStub(), pricesStub()] });
  r.h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5 }]);
  await r.engine.start({ spread: false });
  await run(r, 3000);
  const order = r.spy.calls.slice(0, 7).map(c => SpyEsi.jobKind(c));
  const cls = (k: string) => (k === 'prices' ? 3 : k === 'assets' ? 5 : 4);
  const classes = order.map(cls);
  assert.deepEqual(classes, [...classes].sort((a, b) => a - b), `first calls in class order: ${order}`);
  r.engine.stop();
});

test('a character that left the host list loses its jobs at once', async () => {
  const r = await rig({ chars: [1, 2], runners: [namesStub()] });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  assert.equal(callsOf(r, 'asset_names').length, 2);
  r.h.characters.set([{ id: 1, name: 'C1' }]);
  await run(r, 61_000);
  await r.engine.syncNow();
  await run(r, 12_000);
  const later = r.spy.calls.filter(c => c.at > T0 + 3000);
  assert.deepEqual(later.map(c => c.characterId), [1], 'only the remaining character is called');
  r.engine.stop();
});

test('stop(): no further tick, no further call', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  r.engine.stop();
  assert.equal(r.h.clock.pending, 0, 'no timer left');
  const n = r.spy.calls.length;
  await run(r, 3 * H);
  assert.equal(r.spy.calls.length, n);
});

// ---- backoff, engine part
test('U1: after an 8 h sleep with 12 characters x 3 jobs due, the first calls spread over 30 s of the first 60 s, within 4 calls, 3 asset pages and one asset run', async () => {
  const chars = Array.from({ length: 12 }, (_, i) => 101 + i);
  const counters: Counters = { runs: 0, maxRuns: 0 };
  const r = await rig({ chars, runners: [assetsStub(counters), namesStub(), structuresStub()] });
  await r.engine.start({ spread: false });
  await run(r, 10 * 60_000);
  assert.equal(rows(r).length, 36);
  assert.ok(rows(r).every(x => x.state === 'ok'), 'first sync done');
  // next due on every ok row: next_due_at in [f + T, f + T + 60 s] (the fake's Expires equals f + 1 h)
  for (const x of rows(r)) assert.ok(x.next_due_at >= x.last_ok_at! + H && x.next_due_at <= x.last_ok_at! + H + 60_000, `INV6 ${x.owner_char_id}/${x.kind}: ${x.next_due_at - x.last_ok_at!}`);

  const mark = r.spy.calls.length;
  r.h.clock.jump(8 * H);
  const t0 = r.h.clock.now();
  await run(r, 100_000);
  const after = r.spy.calls.slice(mark);
  const firstCall = new Map<string, number>();
  for (const c of after) { const k = `${c.characterId}/${SpyEsi.jobKind(c)}`; if (!firstCall.has(k)) firstCall.set(k, c.at - t0); }
  assert.equal(firstCall.size, 36, 'every job ran');
  const at = [...firstCall.values()];
  assert.ok(Math.min(...at) >= 0 && Math.max(...at) <= 75_000, `all start within 60 s (+ one tick): ${Math.max(...at)}`);
  assert.ok(Math.max(...at) - Math.min(...at) >= 30_000, `spread ${Math.max(...at) - Math.min(...at)} ms`);
  const inFirst60 = at.filter(x => x < 60_000);
  assert.ok(inFirst60.length >= 30, `${inFirst60.length} of 36 inside the first 60 s`);
  assert.ok(r.h.esi.maxInFlight <= 4 && r.spy.maxInflight <= 4, `calls in flight ${r.spy.maxInflight}`);
  assert.ok(r.spy.maxAssetInflight <= 3, `asset pages in flight ${r.spy.maxAssetInflight}`);
  assert.equal(counters.maxRuns, 1, 'one asset run at a time across characters');
  assert.ok(r.spy.maxAssetInflight >= 2, 'the run did read pages in parallel');
  assert.ok(rows(r).every(x => x.state === 'ok'));
  r.engine.stop();
});

/** A finished snapshot for every listed character: ok rows already due, so the start-up spread applies to them. */
async function seedSynced(r: Rig, kind: string): Promise<void> {
  await r.h.db.write({ statements: r.chars.map(id => ({
    sql: "INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at) VALUES (?1, ?2, ?1, 'ok', ?3, ?3)",
    params: [id, kind, T0 - 1000],
  })) });
}

test('start-up spread: with the default start, jobs with a finished snapshot begin over 60 s, not all at once', async () => {
  const chars = Array.from({ length: 12 }, (_, i) => 101 + i);
  const r = await rig({ chars, runners: [namesStub()] });
  await seedSynced(r, 'asset_names');
  await ck(r, r.engine.start());
  await run(r, 100_000);
  const at = r.spy.calls.map(c => c.at - T0);
  assert.equal(at.length, 12);
  assert.ok(Math.max(...at) - Math.min(...at) >= 30_000);
  r.engine.stop();
});

test('start-up spread: a job that never synced makes its first ESI call on tick 0, a synced one waits for its jitter (owner 2026-11-05)', async () => {
  const r = await rig({ chars: [1, 2], runners: [namesStub()], seed: 7 });
  await r.h.db.write({ statements: [{
    sql: "INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at) VALUES (2, 'asset_names', 2, 'ok', ?1, ?1)", params: [T0 - 1000],
  }] });
  await ck(r, r.engine.start());
  await ck(r, r.h.clock.advance(1));
  const first = (id: number) => r.spy.calls.find(c => c.characterId === id);
  assert.equal(first(1)?.at, T0, 'never synced: the first call is on tick 0');
  assert.ok(row(r, 2, 'asset_names').state === 'ok' && (first(2) === undefined || first(2)!.at > T0), 'synced: not on tick 0 (jitter), unless the draw was 0');
  r.engine.stop();
});

// ---- the share refusal, events
test('a refusal by the per-plugin rate share is a short wait: no error row, no pause, the job asks again at once', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { reject: 'rate_limited', message: 'plugin rate share exhausted' });
  await r.engine.start({ spread: false });
  await run(r, 1000);
  const a = row(r, 1, 'asset_names');
  assert.equal(a.state, 'never');
  assert.equal(a.fails, 0);
  assert.equal(r.engine.snapshot().pluginPausedUntil, 0);
  await run(r, 12_000);
  assert.equal(row(r, 1, 'asset_names').state, 'ok');
  assert.equal(callsOf(r, 'asset_names').length, 2);
  r.engine.stop();
});

test('events: run-start and run-end for every job, attention for a failed one', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { status: 503 });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  const types = r.events.map(e => e.type);
  assert.deepEqual(types, ['run-start', 'call', 'run-end', 'attention'], 'the 503 lookup is one call event (T7.1)');
  assert.deepEqual(r.events[2], { type: 'run-end', job: job(1, 'asset_names'), result: 'failed', state: 'error', errorCode: '503' });
  assert.deepEqual(r.events[3], { type: 'attention', job: job(1, 'asset_names'), state: 'error', errorCode: '503' });
  r.engine.stop();
});

// ---- the registered runners through the engine
test('prices through the engine: one prices.replace, the timer rule on price_book, a failed refresh keeps the book (INV11)', async () => {
  const r = await rig({ chars: [1], runners: builtinRunners().filter(x => x.kind === 'prices'), esi: { cacheAgeMs: null } }); // Expires off: the refresh reaches ESI
  r.h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 6 }, { type_id: 35, average_price: 7, adjusted_price: 8 }]);
  await r.engine.start({ spread: false });
  await run(r, 3000);
  const book = () => r.h.db.raw.prepare('SELECT * FROM price_book WHERE id = 1').get() as { fetched_at: number; next_due_at: number; entries: number; fails: number; error_code: string | null };
  assert.equal((r.h.db.raw.prepare('SELECT count(*) AS n FROM price').get() as { n: number }).n, 2);
  assert.equal(book().entries, 2);
  assert.ok(book().next_due_at >= book().fetched_at + H && book().next_due_at <= book().fetched_at + 200 + H + 60_000, `INV6 on the book: ${book().next_due_at - book().fetched_at}`);
  assert.equal(r.h.db.writes.filter(w => w.name === 'prices.replace').length, 1);
  assert.equal(rows(r).length, 0, 'the price job has no sync_state row (P1-D10)');
  // a failed refresh
  r.h.esi.fault({ path: /markets\/prices/, times: 1 }, { status: 503 });
  await r.engine.tryAgain({ ownerCharId: 0, kind: 'prices', subjectId: 0 });
  await run(r, 3000);
  assert.equal((r.h.db.raw.prepare('SELECT count(*) AS n FROM price').get() as { n: number }).n, 2, 'the old book stays');
  assert.equal(book().fails, 1);
  assert.equal(book().error_code, 'http_503');
  assert.ok(book().next_due_at >= r.h.clock.now() - 3000 + 60_000 - 1000 && book().next_due_at < r.h.clock.now() + 60_000, 'ladder: 60 s');
  assert.equal(r.h.db.writes.filter(w => w.name === 'prices.replace').length, 1);
  await r.engine.tryAgain({ ownerCharId: 0, kind: 'prices', subjectId: 0 });
  await run(r, 3000);
  assert.equal(book().fails, 0);
  assert.equal(book().error_code, null);
  r.engine.stop();
});

test('names through the engine: the holder\'s ships get their names, cursor and pages count the names (not the lookup batches), the next ask is in a day', async () => {
  const pack: PackIndex = { shipOrContainer: new Set([T.mammoth]), npcStations: new Set(), systems: new Set(), typeNameOf: () => 'Mammoth' };
  const r = await rig({ chars: [1], runners: builtinRunners().filter(x => x.kind === 'asset_names'), pack });
  r.h.esi.names(1, { 101: 'Hauler 1', 102: 'Mammoth' });
  for (const id of [101, 102, 103]) {
    r.h.db.raw.prepare("INSERT INTO asset VALUES (1, 'char', 1, ?1, ?2, 1, 60003760, 'station', 'Hangar', 1, 0, NULL, 60003760, 'station', 0)").run(id, id === 103 ? T.tritanium : T.mammoth);
  }
  await r.engine.start({ spread: false });
  await run(r, 3000);
  const names = r.h.db.raw.prepare('SELECT item_id, name FROM item_name ORDER BY item_id').all() as { item_id: number; name: string | null }[];
  assert.deepEqual(names.map(n => [n.item_id, n.name]), [[101, 'Hauler 1'], [102, null]], 'a name equal to the type name is NULL; a stack of tritanium is not asked');
  const a = row(r, 1, 'asset_names');
  assert.equal(a.state, 'ok');
  assert.equal(a.cursor, 2, 'two ships were asked in one batch');
  assert.equal(a.pages, 2);
  assert.ok(a.next_due_at >= r.h.clock.now() - 3000 + 24 * H);
  assert.ok(r.events.some(e => e.type === 'names' && e.done === 2 && e.total === 2));
  r.engine.stop();
});

test('names without an item data pack fail as unavailable: error, retried by the ladder', async () => {
  const r = await rig({ chars: [1], runners: builtinRunners().filter(x => x.kind === 'asset_names') });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  const a = row(r, 1, 'asset_names');
  assert.equal(a.state, 'error');
  assert.equal(a.error_code, 'unavailable');
  assert.equal(r.spy.calls.length, 0);
  r.engine.stop();
});

test('structures through the engine: one queue, at most 5 lookups in any 60 s, a 403 is not repeated in the session until Try again (INV8)', async () => {
  const pack: PackIndex = { shipOrContainer: new Set(), npcStations: new Set([60003760]), systems: new Set(), typeNameOf: () => '' };
  const r = await rig({ chars: [1, 2], runners: builtinRunners().filter(x => x.kind === 'structures'), pack });
  const sids = Array.from({ length: 8 }, (_, i) => 2_000_000_001 + i);
  const secret = 2_000_000_099;
  sids.forEach((sid, i) => r.h.esi.structure(sid, { name: `S${i}`, access: 'ok' }));
  r.h.esi.structure(secret, { name: 'Hidden', access: 'forbidden' });
  [...sids, secret].forEach((sid, i) => {
    r.h.db.raw.prepare("INSERT INTO asset VALUES (1, 'char', 1, ?1, 34, 1, ?2, 'item', 'Hangar', 0, 0, NULL, ?2, 'item', 0)").run(500 + i, sid);
  });
  await r.engine.start({ spread: false });
  await run(r, 5 * 60_000, 5000);
  const calls = () => r.spy.calls.filter(c => /^\/universe\/structures\//.test(c.path));
  for (const c of calls()) assert.ok(calls().filter(x => x.at > c.at - 60_000 && x.at <= c.at).length <= 5, `window ending ${c.at - T0}`);
  const okRows = r.h.db.raw.prepare("SELECT count(*) AS n FROM structure WHERE state = 'ok'").get() as { n: number };
  assert.equal(okRows.n, 8, 'every structure looked up');
  const hidden = () => calls().filter(c => c.path === `/universe/structures/${secret}`).length;
  assert.equal(hidden(), 2, 'forbidden for both characters, then never again');
  assert.equal(r.h.esi.pauses.length, 0, 'the broker never paused the plugin');
  await run(r, 7 * H, 10_000);                        // past the 6 h wait of the forbidden rows
  assert.equal(hidden(), 2, 'no repeat inside the session, even after 6 h');
  const before = calls().length;
  await r.engine.tryAgainPlace(secret);
  await run(r, 30_000, 5000);
  assert.ok(hidden() > 2 && calls().length > before, 'Try again asks again');
  assert.ok(r.events.some(e => e.type === 'places'));
  r.engine.stop();
});

test('structures run one job at a time', async () => {
  const pack: PackIndex = { shipOrContainer: new Set(), npcStations: new Set(), systems: new Set(), typeNameOf: () => '' };
  const r = await rig({ chars: [1, 2, 3], runners: builtinRunners().filter(x => x.kind === 'structures'), pack });
  r.h.esi.structure(2_000_000_001, { name: 'S', access: 'ok' });
  r.h.db.raw.prepare("INSERT INTO asset VALUES (1, 'char', 1, 500, 34, 1, 2000000001, 'item', 'Hangar', 0, 0, NULL, 2000000001, 'item', 0)").run();
  let max = 0;
  r.engine.events.on(e => { if (e.type === 'run-start' || e.type === 'run-end') max = Math.max(max, r.engine.snapshot().running); });
  await r.engine.start({ spread: false });
  await run(r, 30_000);
  assert.ok(max <= 1, `${max} structure jobs at once`);
  assert.equal(r.spy.calls.length, 1, 'the structure was looked up once for the three characters');
  r.engine.stop();
});

// ---- a store error while the outcome is recorded
test('I5: a transient store error (unavailable, timeout) backs the job off by the ladder; it is not stopped for the session', async () => {
  for (const code of ['unavailable', 'timeout'] as const) {
    const r = await rig({ chars: [1], runners: [namesStub()] });
    const first = code === 'unavailable' ? 60_000 : 30_000;
    r.h.db.failNext({ match: 'sync.ok', code });
    await r.engine.start({ spread: false });
    await run(r, 3000);
    assert.equal(callsOf(r, 'asset_names').length, 1, `${code}: the first run reached ESI`);
    assert.equal(row(r, 1, 'asset_names').state, 'never', `${code}: the outcome was not recorded`);
    await run(r, first - 10_000);
    assert.equal(callsOf(r, 'asset_names').length, 1, `${code}: no rerun inside the first back-off step (${first} ms)`);
    await run(r, 20_000);
    assert.equal(callsOf(r, 'asset_names').length, 2, `${code}: rerun once the step passed`);
    assert.equal(row(r, 1, 'asset_names').state, 'ok', `${code}: and it recorded`);
    r.engine.stop();
  }
});

test('I5: consecutive store errors climb the ladder; a recorded outcome resets it', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.db.failNext({ match: 'sync.ok', code: 'unavailable' });
  r.h.db.failNext({ match: 'sync.ok', code: 'unavailable' });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  await run(r, 65_000); // step 1: 60 s, the second attempt fails again
  assert.equal(callsOf(r, 'asset_names').length, 2);
  await run(r, 4 * 60_000);
  assert.equal(callsOf(r, 'asset_names').length, 2, 'step 2 is 5 min, not 60 s');
  await run(r, 2 * 60_000);
  assert.equal(callsOf(r, 'asset_names').length, 3);
  assert.equal(row(r, 1, 'asset_names').state, 'ok');
  r.engine.stop();
});

test('M3: host-limit refusals do not count on the unavailable ladder: an unavailable after three of them starts at step 1', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  for (let i = 0; i < 3; i++) r.h.db.failNext({ match: 'sync.ok', code: 'rate_limited' });
  r.h.db.failNext({ match: 'sync.ok', code: 'unavailable' });
  await r.engine.start({ spread: false });
  for (let i = 0; i < 120 && callsOf(r, 'asset_names').length < 4; i++) await run(r, 1000);
  assert.equal(callsOf(r, 'asset_names').length, 4, 'three refusals and the unavailable');
  await run(r, 70_000);
  assert.equal(callsOf(r, 'asset_names').length, 5, 'rerun after the 60 s step, not a later one');
  r.engine.stop();
});

test('I5: a permanent store error (too_large, bad_params, internal) stops the job for the session; Try again still runs it', async () => {
  for (const code of ['too_large', 'bad_params', 'internal'] as const) {
    const r = await rig({ chars: [1], runners: [namesStub()] });
    r.h.db.failNext({ match: 'sync.ok', code });
    await r.engine.start({ spread: false });
    await run(r, 3000);
    assert.equal(callsOf(r, 'asset_names').length, 1, code);
    await run(r, 2 * H);
    assert.equal(callsOf(r, 'asset_names').length, 1, `${code}: stopped for the session`);
    assert.equal(await r.engine.tryAgain(job(1, 'asset_names')), true);
    await run(r, 12_000);
    assert.equal(callsOf(r, 'asset_names').length, 2, `${code}: a user-asked run still goes through`);
    r.engine.stop();
  }
});

// Engine follow-up: a store error while the outcome is recorded (persistOk's or failed()'s write throws into storeFailed) used to end the run with no run-end.
// The status feed (status-feed.ts) then kept the job in its `running` set and its progress entry, for the whole session when the error stops the job (internal).
test('I5: a store error on the outcome write still sends exactly one run-end (failed, state null, the store marker); the status feed keeps no running job and no progress entry', async () => {
  for (const v of [{ write: 'sync.ok', esi503: false }, { write: 'sync.fail', esi503: true }]) {
    const r = await rig({ chars: [1], runners: [assetsStub(undefined, 1)] });
    if (v.esi503) r.h.esi.fault({ path: /\/assets$/ }, { status: 503 });
    r.h.db.failNext({ match: v.write, code: 'internal' });
    // The feed reads the real store and the fake host; its engine stub keeps a cycle open, so `who` shows the newest progress entry if one is left.
    const host = { characters: r.h.characters, settings: r.h.settings, clock: r.h.clock } as unknown as HostPort;
    const feed = statusFeed(host, r.store, { snapshot: () => ({ cycle: { characters: 1, finished: 0, updated: 0 } }) } as unknown as Engine);
    r.engine.events.on(e => feed.onEvent(e, false));
    await r.engine.start({ spread: false });
    for (let i = 0; i < 120 && !r.events.some(e => e.type === 'run-end'); i++) await run(r, 1000);
    await run(r, 2 * H); // `internal` stops the job for the session: nothing else would end the run later
    const ends = r.events.filter(e => e.type === 'run-end' && e.job.kind === 'assets');
    assert.equal(r.events.filter(e => e.type === 'run-start').length, 1, `${v.write}: one run`);
    assert.equal(ends.length, 1, `${v.write}: exactly one run-end`);
    // `internal` stops the job for the session, and the run-end says so
    assert.deepEqual(ends[0], { type: 'run-end', job: job(1, 'assets'), result: 'failed', state: null, errorCode: 'internal', note: 'store', stopped: true }, v.write);
    assert.equal(row(r, 1, 'assets').state, 'never', `${v.write}: the outcome was not recorded`);
    const input = await feed.input();
    assert.equal(input.running.has(jobKey(job(1, 'assets'))), false, `${v.write}: the feed keeps no running job`);
    assert.equal(input.cycle?.who, null, `${v.write}: the feed keeps no progress entry`);
    assert.equal(r.engine.snapshot().running, 0, `${v.write}: the engine runs nothing`);
    r.engine.stop();
  }
});

// queueDueNow on a job that is running used to write next_due_at = now, and the run's own outcome write then put the timer back:
// the nudge was lost. The engine keeps it (dueAgain) and makes the job due now again once the outcome is recorded, for every way a run ends.
test('I1: a nudge (queueDueNow) during a run is not lost: the job runs again once its outcome is recorded (ok, runner-persisted ok, failed; timer and no timer)', async () => {
  // `again`: when the nudged job runs next. `now`: once its outcome is recorded. `backoff`: a failed call keeps the failure's retry time (engine nits 1): the nudge
  // asked for fresh input, the retry reads it, and running at once would call the endpoint that just failed again (for 503 the 1-min ladder step; for no_role 6 h).
  // A runner that failed on the content (outcome kind ok: a malformed body) made its calls fine and has no ladder to keep: the nudge runs it at once, like an ok end.
  // `never`: bad_params stops the job for the session, a nudge does not bring it back (engine nits 3).
  const variants: { kind: JobKind; timerS: number | null; end: 'ok' | 'persisted' | 'failed' | 'content' | 'bad_params'; again: 'now' | 'backoff' | 'never' }[] = [
    { kind: 'structures', timerS: 3600, end: 'ok', again: 'now' },
    { kind: 'asset_names', timerS: null, end: 'ok', again: 'now' },
    { kind: 'structures', timerS: 3600, end: 'persisted', again: 'now' },
    { kind: 'asset_names', timerS: null, end: 'failed', again: 'backoff' },
    { kind: 'structures', timerS: 3600, end: 'content', again: 'now' },
    { kind: 'asset_names', timerS: null, end: 'bad_params', again: 'never' },
  ];
  for (const v of variants) {
    const subjectOf = (o: number): number => (v.kind === 'structures' ? 0 : o);
    let runs = 0;
    let release: (() => void) | null = null;
    let nudge: RunContext['queueDueNow'] | null = null;
    const runner: Runner = {
      kind: v.kind, timerS: v.timerS, scope: 'character', subjectOf,
      async run(ctx) {
        runs++;
        nudge = ctx.queueDueNow;
        if (runs === 1) await new Promise<void>(res => { release = res; });
        const now = ctx.clock.now();
        if (v.end === 'failed') return { status: 'failed', outcome: { kind: 'http', status: 503 } };
        if (v.end === 'bad_params') return { status: 'failed', outcome: { kind: 'reject', code: 'bad_params' } };
        if (v.end === 'persisted' || v.end === 'content') {
          await ctx.store.write('t.own', [{
            sql: `UPDATE sync_state SET state = ?5, ${v.end === 'persisted' ? 'last_ok_at = ?1, ' : ''}last_try_at = ?1, next_due_at = ?2 WHERE owner_char_id = ?3 AND kind = ?4`,
            params: [now, now + H, 1, v.kind, v.end === 'persisted' ? 'ok' : 'error'],
          }]);
          return v.end === 'persisted'
            ? { status: 'ok', fetchedAt: now, persisted: true }
            : { status: 'failed', outcome: { kind: 'ok', fetchedAt: now, expiresAt: null }, persisted: true, state: 'error', note: 'malformed' };
        }
        return { status: 'ok', fetchedAt: now };
      },
    };
    const r = await rig({ chars: [1], runners: [runner] });
    await r.engine.start({ spread: false });
    await run(r, 3000);
    assert.equal(runs, 1, `${v.kind}/${v.end}: the first run is held`);
    await nudge!(v.kind, 1, subjectOf(1)); // e.g. an orders sync that finished while the station-book cycle reads
    release!();
    await run(r, 3000);
    assert.equal(r.engine.snapshot().running, 0);
    if (v.again === 'now') {
      assert.equal(runs, 2, `${v.kind}/${v.end}: the nudge that hit the running job ran it again`);
      await run(r, 10_000);
      assert.equal(runs, 2, `${v.kind}/${v.end}: once only; the second run took the nudge`);
    } else if (v.again === 'backoff') {
      assert.equal(runs, 1, `${v.kind}/${v.end}: a failed call keeps its back-off, the nudge does not run it at once`);
      const due = row(r, 1, v.kind).next_due_at;
      assert.ok(due > r.h.clock.now(), `${v.kind}/${v.end}: the failure's retry time stands (${due - r.h.clock.now()} ms ahead)`);
      await run(r, due - r.h.clock.now() - 1000);
      assert.equal(runs, 1, `${v.kind}/${v.end}: not before the retry time`);
      await run(r, 12_000);
      assert.equal(runs, 2, `${v.kind}/${v.end}: the retry runs it, and reads what the nudge was about`);
    } else {
      await run(r, 30 * 60_000);
      assert.equal(runs, 1, `${v.kind}/${v.end}: stopped for the session, the nudge does not run it again`);
    }
    r.engine.stop();
  }
});

// Engine nits 2: the due-again write runs in its own try, so a failed one does not skip the reauth wake and the re-read of the row.
test('I1: a failed due-again write still wakes the character\'s reauth kinds', async () => {
  let sRuns = 0, nRuns = 0;
  let release: (() => void) | null = null;
  let nudge: RunContext['queueDueNow'] | null = null;
  const held: Runner = {
    kind: 'structures', timerS: 3600, scope: 'character', subjectOf: () => 0,
    async run(ctx) {
      sRuns++;
      nudge = ctx.queueDueNow;
      if (sRuns === 1) await new Promise<void>(res => { release = res; });
      return { status: 'ok', fetchedAt: ctx.clock.now() };
    },
  };
  const names: Runner = {
    kind: 'asset_names', timerS: 3600, scope: 'character', subjectOf: o => o,
    async run(ctx) {
      nRuns++;
      if (nRuns === 1) return { status: 'failed', outcome: { kind: 'reject', code: 'unavailable', message: 're-authorization needed' } };
      return { status: 'ok', fetchedAt: ctx.clock.now() };
    },
  };
  let refused = 0;
  const r = await rig({
    chars: [1], runners: [held, names],
    wrapStore: s => ({
      ...s,
      write: async (name, statements) => {
        if (name === 'sync.due-again') { refused++; throw Object.assign(new Error('db busy'), { code: 'unavailable' }); }
        return s.write(name, statements);
      },
    }),
  });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  assert.equal(sRuns, 1, 'structures is held');
  assert.equal(nRuns, 1);
  assert.equal(row(r, 1, 'asset_names').state, 'reauth');
  assert.ok(row(r, 1, 'asset_names').next_due_at > r.h.clock.now() + 14 * 60_000, 'reauth retries in about 15 min');
  await nudge!('structures', 1, 0);
  release!();
  await run(r, 1000);
  assert.equal(refused, 1, 'the due-again write was tried and failed');
  assert.equal(nRuns, 2, 'the success still woke the reauth kind: it ran again at once, not in 15 min');
  assert.equal(row(r, 1, 'asset_names').state, 'ok');
  r.engine.stop();
});

test('I1: a nudge to a job that is not running stays a plain due-now (no extra run later)', async () => {
  let runs = 0;
  const runner: Runner = { kind: 'structures', timerS: 3600, scope: 'character', subjectOf: () => 0, async run(ctx) { runs++; return { status: 'ok', fetchedAt: ctx.clock.now() }; } };
  let nudge: RunContext['queueDueNow'] | null = null;
  const spy: Runner = { kind: 'asset_names', timerS: 3600, scope: 'character', subjectOf: o => o, async run(ctx) { nudge = ctx.queueDueNow; return { status: 'ok', fetchedAt: ctx.clock.now() }; } };
  const r = await rig({ chars: [1], runners: [runner, spy] });
  await r.engine.start({ spread: false });
  await run(r, 3000);
  assert.equal(runs, 1);
  await nudge!('structures', 1, 0);
  await run(r, 12_000); // the next tick (10 s) starts it: a nudge does not kick a tick of its own
  assert.equal(runs, 2, 'due now');
  await run(r, 30 * 60_000);
  assert.equal(runs, 2, 'and back on its timer');
  r.engine.stop();
});

// ---- the jobs stopped for this session, by writer (board-sync #b8)
// Both writers of the session stop are listed in snapshot().stopped with their code: a store error while recording the outcome (storeFailed) and a call answer
// that cannot be retried (classify's stopSession). A recorded success clears the stop of either writer and puts the job back on its schedule; nothing else does.
test('R3: a permanent store error on the outcome write lists the job in snapshot().stopped with its store code; a successful Try again clears it and the job is back on its timer', async () => {
  for (const v of [{ code: 'internal', want: 'internal' }, { code: 'bad_params', want: 'bad_params' }, { code: 'too_large', want: 'too_large' }, { code: null, want: 'internal' }] as const) {
    const what = `store ${String(v.code)}`;
    let failOnce = true;
    const r = await rig({
      chars: [1], runners: [namesStub()],
      wrapStore: s => ({
        ...s,
        write: async (name, statements) => {
          if (name === 'sync.ok' && failOnce) { failOnce = false; throw Object.assign(new Error('refused'), v.code === null ? {} : { code: v.code }); }
          return s.write(name, statements);
        },
      }),
    });
    await ck(r, r.engine.start({ spread: false }));
    await run(r, 3000);
    const listed = [{ job: job(1, 'asset_names'), by: 'store', code: v.want, note: null }];
    assert.deepEqual(r.engine.snapshot().stopped, listed, what);
    await run(r, 2 * H);
    assert.equal(callsOf(r, 'asset_names').length, 1, `${what}: stopped for the session`);
    assert.deepEqual(r.engine.snapshot().stopped, listed, `${what}: still listed`);
    assert.equal(await ck(r, r.engine.tryAgain(job(1, 'asset_names'))), true);
    await run(r, 12_000);
    assert.equal(callsOf(r, 'asset_names').length, 2, `${what}: the Try again ran`);
    assert.equal(row(r, 1, 'asset_names').state, 'ok', `${what}: and recorded`);
    assert.deepEqual(r.engine.snapshot().stopped, [], `${what}: a recorded success clears the stop`);
    await run(r, 2 * H);
    assert.ok(callsOf(r, 'asset_names').length >= 3, `${what}: back on its hourly timer without a Try again`);
    r.engine.stop();
  }
});

test('R3: a call answer that stops the job (bad_params, internal, not_permitted, not_found) lists it with the call code and the scrubbed note; a failed Try again keeps it; a successful one clears it', async () => {
  for (const code of ['bad_params', 'internal', 'not_permitted', 'not_found'] as const) {
    const r = await rig({ chars: [1], runners: [namesStub()] });
    r.h.esi.fault({ path: /lookup:character_asset_names/, times: 2 }, { reject: code, message: 'nope at https://esi.evetech.net/x' });
    await ck(r, r.engine.start({ spread: false }));
    await run(r, 3000);
    const listed = [{ job: job(1, 'asset_names'), by: 'call', code, note: 'nope' }];
    assert.deepEqual(r.engine.snapshot().stopped, listed, code);
    await run(r, 2 * H);
    assert.equal(callsOf(r, 'asset_names').length, 1, `${code}: stopped for the session`);
    await ck(r, r.engine.tryAgain(job(1, 'asset_names')));
    await run(r, 12_000);
    assert.equal(callsOf(r, 'asset_names').length, 2, `${code}: the Try again ran`);
    assert.deepEqual(r.engine.snapshot().stopped, listed, `${code}: a Try again that fails the same way keeps the stop`);
    await run(r, 2 * H);
    assert.equal(callsOf(r, 'asset_names').length, 2, `${code}: and the job stays off its schedule`);
    await ck(r, r.engine.tryAgain(job(1, 'asset_names')));
    await run(r, 12_000);
    assert.equal(callsOf(r, 'asset_names').length, 3);
    assert.deepEqual(r.engine.snapshot().stopped, [], `${code}: a recorded success clears the stop`);
    await run(r, 2 * H);
    assert.ok(callsOf(r, 'asset_names').length >= 4, `${code}: back on its hourly timer without a Try again`);
    r.engine.stop();
  }
});

test('R3: a Try again of a stopped job that fails with a transient answer (timeout) keeps the stop as it was; the job stays off the retry ladder', async () => {
  const r = await rig({ chars: [1], runners: [namesStub()] });
  r.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { reject: 'bad_params', message: 'nope' });
  await ck(r, r.engine.start({ spread: false }));
  await run(r, 3000);
  const listed = [{ job: job(1, 'asset_names'), by: 'call', code: 'bad_params', note: 'nope' }];
  assert.deepEqual(r.engine.snapshot().stopped, listed);
  r.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { reject: 'timeout', message: 'slow' });
  await ck(r, r.engine.tryAgain(job(1, 'asset_names')));
  await run(r, 12_000);
  assert.equal(callsOf(r, 'asset_names').length, 2, 'the Try again ran');
  assert.deepEqual(r.engine.snapshot().stopped, listed, 'only a recorded success clears the stop');
  await run(r, 2 * H);
  assert.equal(callsOf(r, 'asset_names').length, 2, 'the timeout ladder does not run a stopped job');
  r.engine.stop();
});

test('R3: the run-end of a run that leaves its job stopped for this session says so (`stopped`), from either writer; a transient failure and a success do not', async () => {
  const ends = (r: Rig) => r.events.filter((e): e is Extract<EngineEvent, { type: 'run-end' }> => e.type === 'run-end' && e.job.kind === 'asset_names');
  // a call stop, then a Try again that works
  const c = await rig({ chars: [1], runners: [namesStub()] });
  c.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { reject: 'bad_params', message: 'nope' });
  await ck(c, c.engine.start({ spread: false }));
  await run(c, 3000);
  assert.equal(ends(c)[0]!.stopped, true, 'call stop');
  await ck(c, c.engine.tryAgain(job(1, 'asset_names')));
  await run(c, 12_000);
  assert.deepEqual([ends(c).length, ends(c)[1]!.result, ends(c)[1]!.stopped], [2, 'ok', undefined], 'a success clears it');
  c.engine.stop();
  // a store stop on the outcome write (the catch path): the stop is recorded before the run-end goes out
  let failOnce = true;
  const s = await rig({
    chars: [1], runners: [namesStub()],
    wrapStore: st => ({ ...st, write: async (name, statements) => { if (name === 'sync.ok' && failOnce) { failOnce = false; throw Object.assign(new Error('refused'), { code: 'internal' }); } return st.write(name, statements); } }),
  });
  await ck(s, s.engine.start({ spread: false }));
  await run(s, 3000);
  assert.deepEqual([ends(s)[0]!.state, ends(s)[0]!.errorCode, ends(s)[0]!.note, ends(s)[0]!.stopped], [null, 'internal', 'store', true], 'store stop');
  s.engine.stop();
  // a transient answer stops nothing
  const t = await rig({ chars: [1], runners: [namesStub()] });
  t.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { reject: 'timeout', message: 'slow' });
  await ck(t, t.engine.start({ spread: false }));
  await run(t, 3000);
  assert.deepEqual([ends(t)[0]!.result, ends(t)[0]!.stopped], ['failed', undefined], 'timeout');
  t.engine.stop();
  // a transient store error on the outcome write (the catch path) stops nothing either: the job waits for its back-off
  for (const code of ['unavailable', 'timeout', 'rate_limited']) {
    let once = true;
    const u = await rig({
      chars: [1], runners: [namesStub()],
      wrapStore: st => ({ ...st, write: async (name, statements) => { if (name === 'sync.ok' && once) { once = false; throw Object.assign(new Error('busy'), { code }); } return st.write(name, statements); } }),
    });
    await ck(u, u.engine.start({ spread: false }));
    await run(u, 3000);
    assert.deepEqual([ends(u)[0]!.state, ends(u)[0]!.note, ends(u)[0]!.stopped], [null, 'store', undefined], `store ${code}`);
    assert.deepEqual(u.engine.snapshot().stopped, [], `store ${code}: not stopped`);
    u.engine.stop();
  }
});

test('R3: the cycle end names no next update of a stopped asset job (a call stop keeps its old next_due_at), so Up to date never names a past time (review M1)', async () => {
  const r = await rig({ chars: [1, 2], runners: [assetsStub(undefined, 1)] });
  r.h.esi.fault({ path: /characters\/1\/assets$/ }, { reject: 'bad_params', message: 'nope' });
  await ck(r, r.engine.start({ spread: false }));
  await run(r, 30_000);
  assert.deepEqual(r.engine.snapshot().stopped.map(s => s.job), [job(1, 'assets')]);
  assert.ok(row(r, 1, 'assets').next_due_at <= r.h.clock.now(), 'the stopped row keeps a time already past');
  const end = r.events.find((e): e is Extract<EngineEvent, { type: 'cycle-end' }> => e.type === 'cycle-end');
  assert.ok(end, 'the cycle closed with the stopped job');
  assert.ok(end.nextAssetDueAt! > r.h.clock.now(), 'the next update is the one that comes (character 2)');
  r.engine.stop();
});

test('R3: a store error inside a runner is a store stop with its store code, not a call stop: persisted by the runner (note store), thrown by it, or noted without the error (review I3)', async () => {
  // the real assets runner on a database that refuses the swap (too_large: full; bad_params: the host refused the SQL): it persists `incomplete`, note `store`
  for (const code of ['too_large', 'bad_params'] as const) {
    const r = await rig({ chars: [1], runners: builtinRunners().filter(x => x.kind === 'assets') });
    r.h.db.failNext({ match: 'assets.swap', code });
    await ck(r, r.engine.start({ spread: false }));
    await run(r, 30_000);
    assert.equal(row(r, 1, 'assets').error_note, 'store', `${code}: the runner persisted its store failure`);
    assert.deepEqual(r.engine.snapshot().stopped, [{ job: job(1, 'assets'), by: 'store', code, note: null }], `assets swap ${code}`);
    r.engine.stop();
  }
  // a runner that lets its store's error out
  for (const code of ['too_large', 'bad_params', 'internal'] as const) {
    const thrower: Runner = {
      kind: 'asset_names', timerS: 3600, scope: 'character', subjectOf: o => o,
      async run(ctx) { await ctx.store.write('stub.write', [{ sql: 'DELETE FROM meta WHERE key = ?1', params: ['none'] }]); return { status: 'ok', fetchedAt: ctx.clock.now() }; },
    };
    const r = await rig({ chars: [1], runners: [thrower] });
    r.h.db.failNext({ match: 'stub.write', code });
    await ck(r, r.engine.start({ spread: false }));
    await run(r, 3000);
    assert.deepEqual(r.engine.snapshot().stopped, [{ job: job(1, 'asset_names'), by: 'store', code, note: null }], `thrown ${code}`);
    r.engine.stop();
  }
  // the store's other refusals reach the runner marked too: a read the host refuses, a read with more rows than a page and no keyset, a write over the size limit
  const big = 'x'.repeat(1_600_000);
  const paths: { what: string; code: string; call: (ctx: RunContext) => Promise<unknown> }[] = [
    { what: 'read refused', code: 'bad_params', call: ctx => ctx.store.all({ name: 'stub.bad', sql: 'SELECT * FROM no_such_table', params: [] }) },
    { what: 'read without a keyset', code: 'internal', call: ctx => ctx.store.all({ name: 'stub.many', sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 10001) SELECT x FROM c', params: [] }) },
    { what: 'write over the size limit', code: 'too_large', call: ctx => ctx.store.write('stub.big', [{ sql: 'DELETE FROM meta WHERE key = ?1', params: [big] }]) },
  ];
  for (const p of paths) {
    const r = await rig({ chars: [1], runners: [{ kind: 'asset_names', timerS: 3600, scope: 'character', subjectOf: o => o, async run(ctx) { await p.call(ctx); return { status: 'ok', fetchedAt: ctx.clock.now() }; } }] });
    await ck(r, r.engine.start({ spread: false }));
    await run(r, 3000);
    assert.deepEqual(r.engine.snapshot().stopped, [{ job: job(1, 'asset_names'), by: 'store', code: p.code, note: null }], p.what);
    r.engine.stop();
  }
  // a runner that persisted a store failure (note `store`) from an error it did not get from ctx.store: the outcome's code
  const noted: Runner = {
    kind: 'asset_names', timerS: 3600, scope: 'character', subjectOf: o => o,
    async run() { return { status: 'failed', persisted: true, state: 'incomplete', note: 'store', outcome: { kind: 'reject', code: 'internal', message: 'refused' } }; },
  };
  const n = await rig({ chars: [1], runners: [noted] });
  await ck(n, n.engine.start({ spread: false }));
  await run(n, 3000);
  assert.deepEqual(n.engine.snapshot().stopped, [{ job: job(1, 'asset_names'), by: 'store', code: 'internal', note: null }], 'noted store');
  n.engine.stop();
  // an ESI refusal the runner rethrows stays a call stop (the port's error is not the store's)
  const esiThrower: Runner = {
    kind: 'asset_names', timerS: 3600, scope: 'character', subjectOf: o => o,
    async run(ctx) { await ctx.esiPort.lookup({ kind: 'character_asset_names' as LookupKind, characterId: 1, ids: [101] }); return { status: 'ok', fetchedAt: ctx.clock.now() }; },
  };
  const c = await rig({ chars: [1], runners: [esiThrower] });
  c.h.esi.fault({ path: /lookup:character_asset_names/, times: 1 }, { reject: 'bad_params', message: 'nope' });
  await ck(c, c.engine.start({ spread: false }));
  await run(c, 3000);
  assert.deepEqual(c.engine.snapshot().stopped, [{ job: job(1, 'asset_names'), by: 'call', code: 'bad_params', note: 'nope' }], 'ESI refusal');
  c.engine.stop();
});

test('R3: the prices job stopped by a call is listed under the plugin job id; transient store errors and host-limit refusals stop nothing', async () => {
  const p = await rig({ chars: [1], runners: [pricesStub()] });
  p.h.esi.fault({ path: /\/markets\/prices/ }, { reject: 'bad_params', message: 'nope' });
  await ck(p, p.engine.start({ spread: false }));
  await run(p, 3000);
  assert.deepEqual(p.engine.snapshot().stopped, [{ job: { ownerCharId: 0, kind: 'prices', subjectId: 0 }, by: 'call', code: 'bad_params', note: 'nope' }]);
  p.engine.stop();
  for (const code of ['unavailable', 'timeout', 'rate_limited'] as const) {
    const r = await rig({ chars: [1], runners: [namesStub()] });
    r.h.db.failNext({ match: 'sync.ok', code });
    await ck(r, r.engine.start({ spread: false }));
    await run(r, 3000);
    assert.equal(callsOf(r, 'asset_names').length >= 1, true, code);
    assert.deepEqual(r.engine.snapshot().stopped, [], `${code}: not a stop`);
    r.engine.stop();
  }
});
