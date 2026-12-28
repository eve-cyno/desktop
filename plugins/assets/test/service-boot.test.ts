// The page registers the three `assets.owned` handlers in `startPage` before anything else (the feature-probe result, the welcome and no-characters gates,
// the engine, the list page and its Worker), and a call on a freshly booted page is answered from the store. The packs never arrive here (`getPack` hangs),
// so the list page never builds its Worker client: the answer cannot come from the Worker. A global `Worker` spy counts constructions.
//
// The test consumer is not on ALLOWED_CONSUMERS (service/accept.ts), so these tests hand `startPage` one through `env.owned.allowed` (and catch the log lines through
// `env.owned.log`): a test seam, pinned here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPage, startPage } from '../src/pages/main.js';
import type { HostFeature } from '../src/host.js';
import { STORE_WAIT_MS } from '../src/service/owned.js';
import { openStore } from '../src/store/store.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { FakeServices } from './fakes/services.js';
import { makeDom } from './fakes/dom.js';
import { CHAR_A, CHAR_B, EXPECT, T0, seedWorth } from './fixtures/worth.js';
import { pressStart } from './helpers/rig.js';
import { CONSUMER, NOW, ctxOf, nameOf, refused, seedExpectPoints, seedSync } from './helpers/owned.js';
import { corpPermissions } from './helpers/stock.js';
import { seedJobs } from './helpers/industry.js';

const A = CHAR_A, B = CHAR_B;
type Env = Parameters<typeof startPage>[0];
type PageEnv = Env & { owned: { allowed: readonly string[]; log: (line: string) => void } };

/** Replaces the global Worker with a counter for the length of `f`. */
async function withWorkerSpy<R>(f: (count: () => number) => Promise<R>): Promise<R> {
  const g = globalThis as unknown as { Worker?: unknown };
  const had = 'Worker' in g, keep = g.Worker;
  let n = 0;
  g.Worker = class {
    constructor() { n++; }
    postMessage(): void {}
    terminate(): void {}
    addEventListener(): void {}
    removeEventListener(): void {}
  };
  try { return await f(() => n); } finally { if (had) g.Worker = keep; else delete g.Worker; }
}

interface Page { h: FakeHost; env: PageEnv; logs: string[] }
async function page(o: { chars?: number[]; seed?: boolean; started?: boolean; missing?: Env['missing'] } = {}): Promise<Page> {
  const ids = o.chars ?? [A, B];
  const h = fakeHost({ start: NOW, characters: ids.map((id) => ({ id, name: nameOf(id) })), settings: { syncPaused: true, shareOwned: true } });
  if (o.seed ?? true) {
    await openStore(h.db);
    seedWorth(h.db);
    seedExpectPoints(h.db);
  }
  if (o.started ?? true) await pressStart(h);
  h.data.getPack = () => new Promise(() => undefined); // the packs never arrive: no list page, no Worker
  const dom = makeDom();
  const logs: string[] = [];
  const env: PageEnv = { host: h, missing: o.missing ?? [], doc: dom.doc, mount: dom.root, owned: { allowed: [CONSUMER], log: (l) => { logs.push(l); } } };
  return { h, env, logs };
}
const ask = (h: FakeHost, method: 'status' | 'owned' | 'worth', params: unknown = {}): Promise<any> =>
  h.services.call({ consumer: CONSUMER, ctx: ctxOf([A, B]), method, params });
/** Advances the fake clock in 1 s steps until `p` settles or 30 s pass (the broker's limit); returns how long it took. */
async function within30s(h: FakeHost, p: Promise<unknown>): Promise<number> {
  let settled = false;
  p.then(() => { settled = true; }, () => { settled = true; });
  const from = h.clock.now();
  for (let i = 0; i < 30 && !settled; i++) await h.clock.advance(1_000);
  await Promise.resolve();
  assert.ok(settled, 'answered within 30 s of fake time');
  return h.clock.now() - from;
}
const stopLater = (p: Promise<{ stop(): void }>): void => { p.then((a) => a.stop(), () => undefined); };

test('SV9: startPage registers status, owned and worth, and assets.stock stockAt and places, synchronously, before its first await', async () => {
  await withWorkerSpy(async () => {
    const { h, env } = await page();
    const p = startPage(env);
    assert.deepEqual(['status', 'owned', 'worth'].map((m) => h.services.has(m)), [true, true, true]);
    assert.deepEqual(['stockAt', 'places'].map((m) => h.services.has(m, 'assets.stock')), [true, true], 'assets.stock beside it (IND M3)');
    stopLater(p);
  });
});

test('SV9: a call on a freshly booted page is answered from the store within 30 s, with the Worker never constructed', async () => {
  await withWorkerSpy(async (workers) => {
    const { h, env, logs } = await page();
    const p = startPage(env);
    const status = ask(h, 'status');
    const owned = ask(h, 'owned', { typeIds: [34] });
    const worth = ask(h, 'worth');
    await within30s(h, Promise.allSettled([status, owned, worth]));
    assert.deepEqual(await status, { ready: true, characters: 2, complete: true, asOf: T0 });
    assert.deepEqual(await owned, { asOf: T0, characters: 2, complete: true, items: [{ typeId: 34, quantity: 1_200 }] });
    assert.equal((await worth).total, EXPECT.all.total);
    assert.equal(workers(), 0, 'the Worker constructor spy has no call at the answer');
    assert.deepEqual(logs, ['assets.owned.status ok', 'assets.owned.owned ok', 'assets.owned.worth ok']);
    stopLater(p);
  });
});

for (const missing of [['the database'], ['large file saving']] as const) {
  test(`SV9 / 4.4: a page in S42 (${missing[0]} missing) answers every method unavailable "Assets cannot open its data"`, async () => {
    await withWorkerSpy(async (workers) => {
      const { h, env } = await page({ missing: [...missing] });
      const p = startPage(env);
      for (const [m, params] of [['status', {}], ['owned', { typeIds: [34] }], ['worth', {}]] as const) {
        const r = ask(h, m, params);
        await within30s(h, r);
        await refused(r, 'unavailable', 'Assets cannot open its data');
      }
      assert.equal(workers(), 0);
      stopLater(p);
    });
  });
}

test('SV9 / 4.4: a page at S02 (no characters) answers ready false, no items, no total', async () => {
  await withWorkerSpy(async () => {
    const { h, env } = await page({ chars: [], seed: false, started: false });
    const p = startPage(env);
    const status = ask(h, 'status'), owned = ask(h, 'owned', { typeIds: [34] }), worth = ask(h, 'worth');
    await within30s(h, Promise.allSettled([status, owned, worth]));
    assert.deepEqual(await status, { ready: false, characters: 0, complete: false, asOf: null });
    assert.deepEqual(await owned, { asOf: null, characters: 0, complete: false, items: [] });
    assert.deepEqual(await worth, { asOf: null, priceAsOf: null, characters: 0, complete: false, total: null, coverage: null });
    stopLater(p);
  });
});

test('SV9 / 4.4: a page at S01 (Start not pressed, no sync_state rows) answers ready false', async () => {
  await withWorkerSpy(async (workers) => {
    const { h, env } = await page({ seed: false, started: false });
    const p = startPage(env);
    const status = ask(h, 'status'), owned = ask(h, 'owned', { typeIds: [34] }), worth = ask(h, 'worth');
    await within30s(h, Promise.allSettled([status, owned, worth]));
    assert.deepEqual(await status, { ready: false, characters: 0, complete: false, asOf: null });
    assert.deepEqual(await owned, { asOf: null, characters: 0, complete: false, items: [] });
    assert.equal((await worth).total, null);
    assert.equal(workers(), 0);
    stopLater(p);
  });
});

// The service is registered "before the probe result": the page script (`runPage`, what the host's page runs) registers the service
// before the feature probes and the theme resolve. A call that arrives meanwhile is held by the service's own STORE_WAIT_MS wait, not refused not_found; the
// store the probes allow is opened once, for the service and the page alike.
const opens = (h: FakeHost): number => h.db.writes.filter((w) => w.name === 'store.startup').length;
function script(h: FakeHost, env: PageEnv, missing: readonly HostFeature[]): { probed: () => boolean; app: Promise<{ stop(): void }> } {
  let probed = false;
  const app = runPage({
    host: h, doc: env.doc, mount: env.mount, owned: env.owned,
    probe: () => new Promise((res) => { h.clock.setTimeout(() => { probed = true; res(missing); }, 5_000); }),
    theme: () => new Promise<void>((res) => { h.clock.setTimeout(() => res(), 8_000); }),
  });
  return { probed: () => probed, app };
}

test('4.4: the page script registers before the probes resolve; a call then is held and answered from the store, which opens once', async () => {
  await withWorkerSpy(async (workers) => {
    const { h, env, logs } = await page();
    const before = opens(h);
    const s = script(h, env, []);
    assert.deepEqual(['status', 'owned', 'worth'].map((m) => h.services.has(m)), [true, true, true], 'registered before any probe result');
    assert.deepEqual(['stockAt', 'places'].map((m) => h.services.has(m, 'assets.stock')), [true, true], 'assets.stock too');
    const status = ask(h, 'status');
    const took = await within30s(h, status);
    assert.ok(s.probed(), 'answered after the probes');
    assert.ok(took >= 5_000 && took < 8_000 && took < STORE_WAIT_MS, `answered by the service wait, before the theme: ${took} ms`);
    assert.deepEqual(await status, { ready: true, characters: 2, complete: true, asOf: T0 });
    for (let i = 0; i < 10; i++) await h.clock.advance(1_000); // the theme resolves and the page boots on the same store
    assert.equal(opens(h) - before, 1, 'one store for the service and the page');
    assert.equal(workers(), 0);
    assert.deepEqual(logs, ['assets.owned.status ok']);
    stopLater(s.app);
  });
});

test('4.4: the page script on S42 answers a call made before the probes unavailable "Assets cannot open its data", and opens no store', async () => {
  await withWorkerSpy(async () => {
    const { h, env } = await page();
    const before = opens(h);
    const s = script(h, env, ['the database']);
    assert.equal(h.services.has('worth'), true);
    const r = ask(h, 'worth');
    const took = await within30s(h, r);
    assert.ok(took < STORE_WAIT_MS, 'refused when the probes answer, not at the end of the wait');
    await refused(r, 'unavailable', 'Assets cannot open its data');
    for (let i = 0; i < 10; i++) await h.clock.advance(1_000);
    assert.equal(opens(h) - before, 0);
    stopLater(s.app);
  });
});

// SV9-permissions: `registerServices` hands `host.permissions` to the services only when the host has one; the corporation rows of a call depend on it.
const CORP = 98_000_001;
/** A booted page whose store holds one corporation job (id 2) of CORP, read by A, with the corp_jobs and roles snapshots ok and the corporation sharing on. */
async function corpPage(permissions: boolean): Promise<{ h: FakeHost; env: PageEnv; gets: () => number }> {
  const { h, env } = await page();
  h.settings.set('shareIndustry', true);
  h.settings.set('shareCorp', true);
  const link = h.db.raw.prepare('INSERT INTO corp_link (owner_char_id, corporation_id, is_reader, roles, roles_checked_at) VALUES (?, ?, 1, ?, ?)');
  link.run(A, CORP, JSON.stringify(['Director', 'Factory_Manager']), T0);
  for (const id of [A, B]) seedSync(h.db, id, { kind: 'jobs' });
  seedSync(h.db, A, { kind: 'corp_jobs' }); // its subject is the reader, not the corporation: fixed next line
  h.db.raw.prepare("UPDATE sync_state SET subject_id = ? WHERE owner_char_id = ? AND kind = 'corp_jobs'").run(CORP, A);
  seedSync(h.db, A, { kind: 'roles' });
  seedJobs(h.db, A, [{ job: 2, activity: 1, status: 'active', holderId: CORP }]);
  let n = 0;
  const fake = corpPermissions();
  const spy = { get: (): ReturnType<typeof fake.get> => { n++; return fake.get(); } };
  const services = new FakeServices({ iface: 'assets.industry' }); // the broker fake answers its own interface only
  const host = { ...h, services, permissions: permissions ? spy : undefined } as unknown as FakeHost;
  return { h: host, env: { ...env, host }, gets: () => n };
}
const corpJobs = (h: FakeHost): Promise<any> =>
  h.services.call({ consumer: CONSUMER, ctx: ctxOf([A, B]), method: 'jobs', params: { holders: ['corp'] } });

test('SV9-permissions: a host with permissions: the booted services read host.permissions.get() and answer the corporation rows', async () => {
  await withWorkerSpy(async () => {
    const { h, env, gets } = await corpPage(true);
    const p = startPage(env);
    const r = corpJobs(h);
    await within30s(h, r);
    const a = await r;
    assert.equal(a.corp, 'shared');
    assert.deepEqual(a.rows.map((x: any) => x.jobId), [2]);
    assert.ok(gets() >= 1, 'permissions.get() was called');
    stopLater(p);
  });
});

test('SV9-permissions: a host without permissions serves no corporation rows', async () => {
  await withWorkerSpy(async () => {
    const { h, env } = await corpPage(false);
    const p = startPage(env);
    const r = corpJobs(h);
    await within30s(h, r);
    const a = await r;
    assert.deepEqual(a.rows, []);
    assert.notEqual(a.corp, 'shared');
    stopLater(p);
  });
});
