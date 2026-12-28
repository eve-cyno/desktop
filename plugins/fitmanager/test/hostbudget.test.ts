// The host counts EVERY method of a plugin in one bucket (host/src/hostapi/registry.ts RATE_PER_SECOND = 100 a second, burst 100; the `fit` namespace has its own 50 a second on top).
// The badge pass of the tree, the fits: filter and the Fly as strip make db.query and engine calls side by side, so bulk work that only paced the engine calls (50 a second) still
// spent the whole bucket (a body read per validate: 50 + 50) and the first calls of the next page (characters.list, clipboard.subscribe, dataapi.status) were refused. Here a
// fake host with the host's bucket counts every call; bulk work must leave the bucket above a stated floor and refuse nothing, and an interactive burst during it must pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, type AppDeps } from '../src/app/app.js';
import { createSkillsAdapter } from '../src/adapters/skills.js';
import { limitEngine } from '../src/engine/client.js';
import { createFakeEngine } from '../src/engine/fake.js';
import type { EngineClient } from '../src/engine/types.js';
import { createHostBudget, meterHost, type HostBudget } from '../src/logic/budget.js';
import { createFlyAs } from '../src/logic/flyas.js';
import { createSkillSource } from '../src/logic/skillsource.js';
import { createIdbStore } from '../src/store/idb.js';
import { capped } from './capped.js';
import { manualClock, type ManualClock } from './clock.js';
import { fakeCharacters, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder } from './fakes.js';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { body as mkBody, fakeFiles as storeFiles, row as mkRow } from './storefixtures.js';

const HOST_RATE = 100;
/** Bulk work leaves at least this many of the host's 100 tokens in the bucket (the plugin keeps 70 back; four calls in flight and the reads in front of them may dip below). */
const FLOOR = 50;
const EFT = ['[Rifter, Budget test]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');

/** The host's bucket (TokenBuckets.take: 100 tokens, 100 a second) on the manual clock; every refusal and the lowest level are kept. */
function hostModel(clock: ManualClock) {
  let tokens = HOST_RATE; let at = clock.now();
  const h = {
    refused: [] as string[], min: HOST_RATE, taken: 0, byName: new Map<string, number>(),
    take(name: string): void {
      const t = clock.now(); tokens = Math.min(HOST_RATE, tokens + Math.max(0, t - at) * HOST_RATE / 1000); at = t;
      if (tokens < 1) { h.refused.push(name); throw Object.assign(new Error(name), { code: 'rate_limited' }); }
      tokens -= 1; h.min = Math.min(h.min, tokens); h.taken++; h.byName.set(name, (h.byName.get(name) ?? 0) + 1);
    },
    level: () => { const t = clock.now(); return Math.min(HOST_RATE, tokens + Math.max(0, t - at) * HOST_RATE / 1000); },
    resetMin(): void { h.min = h.level(); },
  };
  return h;
}

/** Moves the clock in 10 ms steps until `p` settles. */
async function drive<T>(clock: ManualClock, p: Promise<T>, maxTicks = 30_000): Promise<T> {
  let done = false; let value: T | undefined; let failure: unknown;
  p.then((v) => { value = v; done = true; }, (e) => { failure = e ?? new Error('rejected'); done = true; });
  for (let ticks = 0; !done; ticks++) {
    if (ticks >= maxTicks) throw new Error(`not settled after ${ticks} ticks`);
    await clock.advance(10);
  }
  if (failure !== undefined) throw failure;
  return value as T;
}

/** An EngineClient whose every method first spends one call of the host's bucket through the metered namespace, then goes through the `fit` caps of the host (50 a second, 4 in flight). */
function hosted(inner: EngineClient, call: () => Promise<unknown>): EngineClient {
  const w = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { await call(); return f(...a); };
  return {
    state: () => inner.state(), onState: (fn) => inner.onState(fn), meta: () => inner.meta(), onMetaChange: (fn) => inner.onMetaChange(fn),
    info: w(inner.info), parse: w(inner.parse), render: w(inner.render), hash: w(inner.hash), validate: w(inner.validate), evaluate: w(inner.evaluate), searchItems: w(inner.searchItems),
    itemInfo: w(inner.itemInfo), fromEsi: w(inner.fromEsi), toEsi: w(inner.toEsi), requiredSkills: w(inner.requiredSkills), canUse: w(inner.canUse), solve: w(inner.solve),
    jobStart: w(inner.jobStart), jobStatus: w(inner.jobStatus), jobPage: w(inner.jobPage), jobCancel: w(inner.jobCancel), implantSets: w(inner.implantSets), implantBonuses: w(inner.implantBonuses),
  };
}

const skillRow = (skill_id: number) => ({ skill_id, active_skill_level: 5, trained_skill_level: 5, skillpoints_in_skill: 1 });

async function kit(o: { rows: number; pilots?: number; budget: boolean }) {
  installIdbGlobals();
  const clock = manualClock(); const rec = recorder(); const host = hostModel(clock);
  const budget: HostBudget = createHostBudget({ now: clock.now, sleep: (ms) => new Promise<void>((r) => { clock.setTimeout(r, ms); }) });
  const spend = (name: string) => async (): Promise<void> => { host.take(name); await new Promise<void>((r) => { clock.setTimeout(r, 2); }); };
  const raw = {
    db: { query: spend('db.query') }, characters: { list: spend('characters.list') }, fit: { call: spend('fit') },
    esi: { get: async (p: { path: string }) => { await spend('esi.get')(); return { status: 200, body: p.path.endsWith('/skills') ? { skills: needed.map(skillRow), total_sp: 1, unallocated_sp: 0 } : [], pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }; } },
  };
  const m = meterHost(raw, budget);
  const base = createFakeEngine();
  const fit = (await base.parse(EFT)).fits[0]!.fit;
  const hashVersion = (await base.info()).hashVersion;       // rows of the engine's rule: no rehash pass reads them at the start
  const needed = [...new Set((await base.requiredSkills([fit.hullTypeId, ...fit.modules.map((x) => x.typeId)])).items.flatMap((i) => i.all.map(([id]) => id)))];
  const engine = limitEngine(hosted(capped(base, clock), () => m.fit.call()), { now: clock.now, sleep: (ms) => new Promise<void>((r) => { clock.setTimeout(r, ms); }), ...(o.budget ? { budget } : {}) });
  const pilots = Array.from({ length: o.pilots ?? 3 }, (_, i) => ({ id: 9991000 + i, name: `Fixture Pilot ${String.fromCharCode(65 + i)}` }));
  const idb = fakeIdb(); const sf = storeFiles(); const files = fakeFiles(clock, rec); let n = 0;
  const store = createIdbStore({ idb: idb.factory, files: sf, engine: base, now: () => new Date(clock.now()).toISOString() });
  await store.open();
  await store.put(Array.from({ length: o.rows }, (_, i) => ({
    row: mkRow({ id: `fit-${i}`, hash: `h-${i}`, hashVersion, name: `Budget ${String(i).padStart(3, '0')}`, provenance: { source: 'local', ref: { kind: 'local', id: `fit-${i}` } } }),
    body: mkBody(`fit-${i}`, `Budget ${String(i).padStart(3, '0')}`, fit), owner: null, names: ['1MN Afterburner II', 'Gyrostabilizer II'],
  })));
  const body = store.body.bind(store);
  store.body = async (id) => { await m.db.query(); return body(id); };
  const characters = fakeCharacters(pilots, rec);
  const deps: AppDeps = {
    engine, esi: m.esi as AppDeps['esi'], ...(o.budget ? { budget } : {}),
    async openStore() { return store; },
    characters: { list: async () => { await m.characters.list(); return characters.list(); } }, files, storage: fakeStorage(rec), settings: fakeSettings({}, rec), visibility: fakeVisibility('visible'), clock,
    online: () => true, copy: () => true, now: () => new Date(clock.now()), newId: () => `id-${++n}`, formatTime: () => '14:02',
  };
  const app = createApp(deps);
  return { clock, host, budget, m, engine, app, fit, pilots, store };
}

/** What the page does in its first moments: the startup calls that must never be starved. */
async function startupBurst(k: Awaited<ReturnType<typeof kit>>, calls = 40): Promise<number> {
  let failed = 0;
  await Promise.all(Array.from({ length: calls }, () => k.m.characters.list().catch(() => { failed++; })));
  return failed;
}

test('HB-1: the badge pass over 200 library rows leaves the host bucket above the floor and the host refuses no call', async () => {
  const k = await kit({ rows: 200, budget: true });
  await drive(k.clock, k.app.start());
  k.host.resetMin();
  await drive(k.clock, (async () => { await k.app.expand('root:local'); await k.app.expand('folder:@unfiled'); await k.app.settled(); })());
  const flagged = k.app.tree()!.flatten().filter((x) => x.node?.kind === 'fit').length;
  assert.equal(flagged, 200, 'the rows are in the tree');
  assert.deepEqual(k.host.refused, [], 'the host refused nothing');
  assert.equal(k.host.byName.get('fit'), 200, 'every row was validated once: none lost to a refusal');
  assert.ok(k.host.min >= FLOOR, `the pass drained the host bucket to ${k.host.min.toFixed(1)} of ${HOST_RATE}`);
});

test('HB-2: a startup burst of 40 calls at any moment of the badge pass is answered, and the pass loses no row; without the budget the host refuses calls (the control)', async () => {
  for (const withBudget of [true, false]) {
    const k = await kit({ rows: 200, budget: withBudget });
    await drive(k.clock, k.app.start());
    const pass = (async () => { await k.app.expand('root:local'); await k.app.expand('folder:@unfiled'); await k.app.settled(); })();
    let failed = 0;
    for (let i = 0; i < 5; i++) {
      await k.clock.advance(800);
      failed += await drive(k.clock, startupBurst(k));
    }
    await drive(k.clock, pass);
    if (withBudget) { assert.equal(failed, 0, 'every call of the bursts was answered'); assert.deepEqual(k.host.refused, []); }
    else assert.ok(k.host.refused.length > 0, 'the control: without the wait the host refuses calls (the pass itself loses rows), so the scenario is a real stress');
  }
});

test('HB-3: a Fly as strip over 6 pilots next to the badge pass: nothing refused, every pilot answered', async () => {
  const k = await kit({ rows: 200, pilots: 6, budget: true });
  await drive(k.clock, k.app.start());
  const source = createSkillSource({
    adapter: createSkillsAdapter({ esi: k.m.esi as never, engine: k.engine }),
    characters: () => k.pilots, formatTime: () => '14:02', engine: k.engine,
  });
  const fly = createFlyAs({ engine: k.engine, source, characters: () => k.pilots, formatTime: () => '14:02' });
  const pass = (async () => { await k.app.expand('root:local'); await k.app.expand('folder:@unfiled'); await k.app.settled(); })();
  await k.clock.advance(1000);
  await drive(k.clock, Promise.all(k.pilots.map((p) => source.read(p.id))));
  const strip = fly.strip(); strip.setFit(k.fit); strip.setOpen(true);
  await drive(k.clock, strip.settled());
  await drive(k.clock, pass);
  const ready = strip.rows().filter((r) => r.kind === 'character' && r.state === 'ready');
  assert.equal(ready.length, 6, `${ready.length} of 6 pilots have a result`);
  assert.deepEqual(k.host.refused, []);
});

test('HB-4: a fits: keystroke over 200 library fits leaves the host bucket above the floor and refuses nothing', async () => {
  const k = await kit({ rows: 200, pilots: 3, budget: true });
  await drive(k.clock, k.app.start());
  await drive(k.clock, k.app.skills().read(k.pilots[0]!.id));
  await k.clock.advance(1500);     // the badge pass of the start is over; this is the keystroke alone
  k.host.resetMin();
  await drive(k.clock, k.app.searchType('afterburner fits:Fixture Pilot A'));
  const shown = k.app.state().search.view.groups.flatMap((g) => g.items).length;
  assert.ok(shown > 0, 'the filter answered');
  assert.deepEqual(k.host.refused, []);
  assert.ok(k.host.min >= FLOOR, `the keystroke drained the host bucket to ${k.host.min.toFixed(1)} of ${HOST_RATE}`);
});

test('HB-5: the budget counts every namespace method, not the event hooks; room() waits until the reserve stays; the host object is copied, never changed', async () => {
  const clock = manualClock(); const slept: number[] = [];
  const budget = createHostBudget({ now: clock.now, sleep: (ms) => { slept.push(ms); return clock.advance(ms); }, startTokens: 100 });
  const listeners: unknown[] = [];
  const raw = Object.freeze({ db: Object.freeze({ query: async () => 'rows', onChanged: (fn: unknown) => { listeners.push(fn); } }), version: '1' });
  const m = meterHost(raw, budget);
  assert.notEqual(m, raw); assert.equal(m.version, '1');
  await m.db.query(); await m.db.query(); m.db.onChanged(() => undefined);
  assert.equal(listeners.length, 1, 'the hook still reaches the host object');
  assert.equal(budget.tokens(), 98, 'two calls counted, the hook not');
  for (let i = 0; i < 28; i++) await m.db.query();
  assert.equal(budget.tokens(), 70);
  await budget.room(1);                                                    // 70 left would go to 69: wait for one token (10 ms at 100 a second)
  assert.deepEqual(slept, [10]);
  assert.ok(budget.tokens() >= 71);
  const empty = createHostBudget({ now: clock.now, sleep: (ms) => clock.advance(ms) });
  assert.equal(empty.tokens(), 0, 'a new page assumes the host bucket is empty');
  await empty.room(1);
  assert.ok(empty.tokens() >= 71 && empty.tokens() < 72, 'bulk work starts about 0.7 s after the load');
  assert.equal(meterHost(undefined as unknown as object, budget), undefined, 'no host object: passed through');
});

/** A row whose call fails is not marked checked; the next pass trigger retries it once; a second failure leaves it without a badge; nothing loops inside a pass. */
test('HB-6: a failed badge check is retried once on the next pass, a persistent failure stays unbadged and the pass ends', async () => {
  const k = await kit({ rows: 20, budget: true });
  await drive(k.clock, k.app.start());
  const real = k.store.body.bind(k.store);
  const tries = new Map<string, number>();
  const failFirst: Record<string, number> = { 'fit-3': 1, 'fit-7': Infinity };
  k.store.body = async (id) => {
    tries.set(id, (tries.get(id) ?? 0) + 1);
    if ((tries.get(id) ?? 0) <= (failFirst[id] ?? 0)) throw Object.assign(new Error('refused'), { code: 'rate_limited' });
    return real(id);
  };
  await drive(k.clock, (async () => { await k.app.expand('root:local'); await k.app.expand('folder:@unfiled'); await k.app.settled(); })());
  assert.equal(tries.get('fit-3'), 1, 'one try in the first pass: no loop inside a pass');
  assert.equal(k.host.byName.get('fit'), 18, 'two rows have no answer yet');
  await drive(k.clock, (async () => { await k.app.expand('folder:@unfiled'); await k.app.settled(); })());       // the next pass trigger
  assert.equal(tries.get('fit-3'), 2, 'retried once');
  assert.equal(tries.get('fit-7'), 2, 'the persistent failure is retried once too');
  assert.equal(k.host.byName.get('fit'), 19, 'fit-3 got its check after the retry; fit-7 has none');
  await drive(k.clock, (async () => { await k.app.expand('folder:@unfiled'); await k.app.settled(); })());
  await drive(k.clock, (async () => { await k.app.expand('folder:@unfiled'); await k.app.settled(); })());
  assert.equal(tries.get('fit-7'), 2, 'no third try: the row stays without a badge');
  assert.equal(k.host.byName.get('fit'), 19);
  assert.equal(tries.get('fit-0'), 1, 'rows that answered are not read again');
});
