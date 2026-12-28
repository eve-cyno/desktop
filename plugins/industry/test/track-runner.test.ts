// The Track runner (with the carried-job rules), on a stub engine client:
// Plan answers the nodes the stock read asks for, Track records its input and answers the basis claims as open claims.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bareJob, stockRow } from './fakes/assets.js';
import { engineHelper, oracle, oracleRunner } from './fakes/oracle.js';
import type { RebaselineClient } from '../src/track/rebaseline.js';
import { readReplanBase } from '../src/track/result.js';
import { FakeStorage } from './fakes/storage.js';
import { A, B, C, D, P, SKILLS, T0, FAIL_TARGET, method, pid, project, settle, setup, stockOf } from './fakes/runner.js';
import type { Fact } from '../src/store/schema.js';
import type { TrackInput } from '../src/track/input.js';
import { BLUEPRINTS_WAIT_MS, createRunner, TICK_MS } from '../src/track/runner.js';
import { createAssetsSource } from '../src/assets/client.js';
import { markCarried } from '../src/track/facts.js';
import { reservedBy, reservedWire } from '../src/track/reserve.js';

test('runner: three projects run in order, each on the stock the earlier reserving ones left free', async () => {
  const { client, runner } = await setup([
    { id: C, target: 1003, claim: 5, created: T0 - 1000 },
    { id: A, target: 1001, claim: 60, created: T0 - 3000 },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
  ]);
  const r = await runner.runOnce();
  assert.deepEqual(r.projects.map((p) => [p.id, p.ok]), [[A, true], [B, true], [C, true]]);
  assert.deepEqual(['1001', '1002', '1003'].map((k) => stockOf(client.tracked.get(k))), [100, 40, 10]);
  assert.equal(client.tracked.get('1001')!.reservedElsewhere, undefined);
  assert.deepEqual(client.tracked.get('1003')!.reservedElsewhere, { [P]: { 34: 90 } });
  assert.equal(r.stockAsOf, T0);
  assert.equal(r.jobsAsOf, T0);
  assert.equal(runner.latest(B)?.ok, true);
});

test('runner: Track gets the project\'s createdAt as the match floor, not a later revision\'s (K1.14, D1)', async () => {
  const { client, runner } = await setup([{ id: A, target: 1001, created: T0 - 7_200_000, revCreated: T0 - 3_600_000 }]);
  await runner.runOnce();
  assert.equal(client.tracked.get('1001')!.revision.createdAt, T0 - 7_200_000);
});

test('runner: the pool\'s time skills go only with a project that names its pilots, so an older one keeps its times', async () => {
  const assume = { longestJobS: 259_200, fromSlots: true };
  const { client, runner } = await setup([
    { id: A, target: 1001, created: T0 - 3000, assume },
    { id: B, target: 1002, created: T0 - 2000, assume: { ...assume, spread: { pilots: [90000001], own: [] } } },
  ], { live: () => Promise.resolve({ skills: { ...SKILLS, levels: { 3395: 4 } } }) });
  const sent = new Map<string, unknown[]>();
  const track = client.track;
  client.track = (p) => {
    const { targets, skills } = (p as TrackInput).input as unknown as { targets: { typeId: number }[]; skills: { levels?: unknown } };
    const k = String(targets[0]!.typeId);
    sent.set(k, [...(sent.get(k) ?? []), skills.levels]);
    return track(p);
  };
  await runner.runOnce();
  assert.ok(sent.get('1001')!.length > 0 && sent.get('1001')!.every((l) => l === undefined));
  assert.ok(sent.get('1002')!.length > 0 && sent.get('1002')!.every((l) => (l as Record<string, number>)[3395] === 4));
});

test('runner: reservedBy names only the projects above the asking one, the Reserved its Track saw', async () => {
  const { runner } = await setup([
    { id: A, target: 1001, claim: 60, created: T0 - 3000 },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
    { id: C, target: 1003, claim: 5, created: T0 - 1000 },
  ]);
  await runner.runOnce();
  assert.deepEqual(runner.reservedBy(A, P, 34), [], 'the first project sees no reservation, not its own');
  assert.deepEqual(runner.reservedBy(B, P, 34), [A]);
  assert.deepEqual(runner.reservedBy(C, P, 34), [A, B], 'never itself or a lower project');
  assert.deepEqual(runner.reservedBy(C, P, 35), []);
  assert.deepEqual(runner.reservedBy(D, P, 34), [], 'a project not in the run names nobody');
});

test('runner: settings.priority runs and reserves first', async () => {
  const { store, client, runner } = await setup([
    { id: A, target: 1001, claim: 60, created: T0 - 3000 },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
  ]);
  await store.setSettings({ ...store.getSettings(), priority: [B] });
  const r = await runner.runOnce();
  assert.deepEqual(r.projects.map((p) => p.id), [B, A]);
  assert.equal(stockOf(client.tracked.get('1002')), 100);
  assert.equal(stockOf(client.tracked.get('1001')), 70);
});

test('runner: a failing Track keeps its error and its basis claims reserved, and the others run', async () => {
  const { client, runner } = await setup([
    { id: A, target: FAIL_TARGET, claim: 60, created: T0 - 3000 },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
  ]);
  const r = await runner.runOnce();
  assert.deepEqual(r.projects.map((p) => [p.id, p.ok]), [[A, false], [B, true]]);
  const a = r.projects[0]!;
  assert.ok(!a.ok && a.error === 'engine said no');
  assert.equal(stockOf(client.tracked.get('1002')), 40, 'with no good run yet, the failed project keeps its basis claims');
  assert.deepEqual(runner.reservedBy(B, P, 34), [A]);
});

test('runner: a failing Track keeps the claims of its last good run reserved', async () => {
  const { client, runner } = await setup([
    { id: A, target: 1001, claim: 60, created: T0 - 3000 },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
  ]);
  const track = client.track;
  client.track = (p) => {
    const ti = p as TrackInput;
    if ((ti.input.targets as { typeId: number }[])[0]!.typeId !== 1001) return track(p);
    return track(p).then((res) => ({ ...(res as object), claimsOpen: [{ typeId: 34, place: P, quantity: 20 }] }));
  };
  await runner.runOnce();
  assert.equal(stockOf(client.tracked.get('1002')), 80, 'the open claims, not the basis, reserve');
  client.track = (p) => ((((p as TrackInput).input.targets as { typeId: number }[])[0]!.typeId === 1001) ? Promise.reject(new Error('engine said no')) : track(p));
  const r = await runner.runOnce();
  assert.deepEqual(r.projects.map((p) => [p.id, p.ok]), [[A, false], [B, true]]);
  assert.equal(stockOf(client.tracked.get('1002')), 80, 'the last good open claims still reserve');
  assert.deepEqual(runner.reservedBy(B, P, 34), [A]);
});

// Assets keeps its own hourly snapshot; a runner cache on top of it let the stock reach Track about two hours old.
test('runner: the tick re-reads jobs and stock every 300 s', async () => {
  const { store, fake, clock, timer, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  runner.start();
  await settle();
  assert.equal(method(fake, 'jobs').length, 1);
  assert.equal(method(fake, 'stockAt').length, 1);
  assert.deepEqual(timer.delays, [BLUEPRINTS_WAIT_MS, TICK_MS], 'the blueprint read is bounded, then the next tick');

  clock.t += TICK_MS + 1_000;
  timer.fire();
  await settle();
  assert.equal(method(fake, 'jobs').length, 2, 'jobs every tick');
  assert.equal(method(fake, 'stockAt').length, 2, 'stock every tick, 301 s later');

  // A new project adds a target type: the next read asks for it too.
  await project(store, { id: B, target: 1002, created: T0 - 2000 });
  clock.t += TICK_MS;
  timer.fire();
  await settle();
  assert.equal(method(fake, 'stockAt').length, 3);
  runner.stop();
  assert.equal(timer.pending.length, 0);
});

test('runner: the report keeps the Assets snapshot time of the stock it read', async () => {
  const { fake, clock, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  fake.asOf = T0 - 7_200_000; // Assets has not refreshed for two hours
  const r = await runner.runOnce();
  assert.equal(r.stockAsOf, T0 - 7_200_000, 'the report keeps the Assets time');
  clock.t += TICK_MS;
  fake.asOf = clock.t;
  const r2 = await runner.runOnce();
  assert.equal(method(fake, 'stockAt').length, 2, 'read again on the next run');
  assert.equal(r2.stockAsOf, clock.t);
});

// A stock time Assets did not give is unknown, not the runner's clock: Track gets 0 and the report null.
test('runner: no stock place means no stock read, and Track gets stockAsOf 0, not now', async () => {
  const { fake, client, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000, input: { stockPlaces: [] } }]);
  const r = await runner.runOnce();
  assert.equal(method(fake, 'stockAt').length, 0, 'no place: Assets is not asked');
  assert.equal(r.stockAsOf, null);
  assert.equal(client.tracked.get('1001')!.stockAsOf, 0);
});

test('runner: Assets answering asOf null sends stockAsOf 0', async () => {
  const { fake, client, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  fake.asOf = null; fake.asOfBy.jobs = T0;
  const r = await runner.runOnce();
  assert.equal(method(fake, 'stockAt').length, 1);
  assert.equal(r.stockAsOf, null);
  assert.equal(client.tracked.get('1001')!.stockAsOf, 0);
});

test('runner: a facility outside the stock places is not read', async () => {
  const F = P + 7;
  const { store, fake, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  await store.putFacility({ id: pid(0xf1), label: 'Sotiyo', kind: 'structure', structureTypeId: 35827, structureId: F, systemId: 30000142, security: 'high', rigTypeIds: [], source: {} } as never);
  await runner.runOnce();
  const p = method(fake, 'stockAt')[0]!.params as { places: { id: number }[] };
  assert.deepEqual(p.places.map((x) => x.id), [P]);
});

test('runner: a changed stock place set reads the stock again', async () => {
  const { store, fake, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  await runner.runOnce();
  await project(store, { id: B, target: 1002, created: T0 - 2000, place: P + 1, claimType: 36, claim: 1, reserve: false });
  await runner.runOnce();
  const reads = method(fake, 'stockAt');
  assert.equal(reads.length, 2);
  const p = reads[1]!.params as { typeIds: number[]; places: { id: number }[] };
  assert.deepEqual([...p.typeIds].sort((a, b) => a - b), [34, 35, 36]);
  assert.deepEqual(p.places.map((x) => x.id).sort((a, b) => a - b), [P, P + 1]);
});

test('runner: jobs are read for characters and corporations since the earliest tracked createdAt', async () => {
  const { fake, runner } = await setup([
    { id: A, target: 1001, created: T0 - 5000 },
    { id: B, target: 1002, created: T0 - 9000, status: 'paused' },
    { id: C, target: 1003, created: T0 - 7000 },
  ]);
  await runner.runOnce();
  const p = method(fake, 'jobs')[0]!.params as { holders: string[]; sinceMs: number };
  assert.deepEqual(p.holders, ['char', 'corp']);
  assert.equal(p.sinceMs, T0 - 7000, 'the paused project is not tracked');
});

test('runner: a paused project is not run in the background, runs when asked, and never reserves', async () => {
  const { client, runner } = await setup([
    { id: A, target: 1001, claim: 60, created: T0 - 3000, status: 'paused' },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
  ]);
  let r = await runner.runOnce();
  assert.deepEqual(r.projects.map((p) => p.id), [B]);
  assert.equal(runner.latest(A), undefined);
  client.tracked.clear();
  r = await runner.runOnce({ also: [A] });
  assert.deepEqual(r.projects.map((p) => [p.id, p.ok]), [[A, true], [B, true]]);
  assert.equal(stockOf(client.tracked.get('1002')), 100, 'a paused project reserves nothing');
});

test('runner: a failed jobs read errors every project with the Assets text', async () => {
  const { fake, client, runner } = await setup([
    { id: A, target: 1001, created: T0 - 3000 },
    { id: B, target: 1002, created: T0 - 2000 },
  ]);
  fake.readFails = true;
  const r = await runner.runOnce();
  assert.ok(r.error !== undefined && r.error.length > 0, 'the report names the failed read');
  assert.equal(r.projects.length, 2);
  for (const p of r.projects) assert.ok(!p.ok && p.error.length > 0, JSON.stringify(p));
  assert.equal(client.tracked.size, 0);
});

const ASK = { jobKey: '1001:1:1', reason: 'several', candidates: [701, 702] };

test('runner: a failed live, jobs or stock read keeps each project\'s last good answer, marked stale, with its asks and answers', async () => {
  let liveFails = false;
  const { store, fake, client, clock } = await setup([
    { id: A, target: 1001, claim: 60, created: T0 - 3000 },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
  ], { ask: () => [ASK, { ...ASK, jobKey: '1001:1:2' }] });
  const runner = createRunner({
    store, client, assets: createAssetsSource({ call: fake.call }), clock,
    live: () => (liveFails ? Promise.reject(new Error('skills unreadable')) : Promise.resolve({ skills: SKILLS })),
  });
  const first = await runner.runOnce();
  assert.equal(first.error, undefined);
  const good = runner.latest(A);
  assert.ok(good?.ok && good.asOf === T0 && good.stale === undefined);
  await runner.answer(A, ASK.jobKey, 701);
  await runner.answer(A, '1001:1:2', null);
  assert.deepEqual(runner.asks(A), []);

  const breakers: [string, () => void, () => void][] = [
    ['live', () => { liveFails = true; }, () => { liveFails = false; }],
    ['jobs', () => { fake.readFails = true; }, () => { fake.readFails = false; }],
    ['stock', () => { fake.shareStock = false; }, () => { fake.shareStock = true; }],
  ];
  for (const [what, breakIt, mend] of breakers) {
    breakIt();
    const r = await runner.runOnce();
    mend();
    assert.ok(r.error !== undefined && r.error.length > 0, `${what}: the report names the failed read`);
    assert.deepEqual(r.projects.map((p) => [p.id, p.ok, p.ok && p.stale, p.ok && p.asOf]), [[A, true, true, T0], [B, true, true, T0]], what);
    const a = runner.latest(A);
    assert.ok(a?.ok && a.stale === true && a.result === good.result, `${what}: the last good answer is kept`);
    assert.deepEqual(runner.asks(A), [], `${what}: an answered ask stays answered and a dismissed one dismissed`);
    assert.deepEqual(runner.reservedBy(B, P, 34), [A], `${what}: the last reservations stay`);
  }
});

const fact = (n: number, f: Omit<Fact, 'id' | 'at'>): Fact => ({ id: pid(0x100 + n), at: new Date(T0 - 500 + n).toISOString(), ...f });

test('runner: carried jobs show their Assets row, a gone row is missing until marked, and their links stay off other projects', async () => {
  const { store, fake, client, runner } = await setup([
    { id: A, target: 1001, created: T0 - 3000 },
    { id: D, target: 1004, created: T0 - 2000, carried: { '4247:1:1': 2, '4312:1:1': 1, '5000:1:1': 0, '5100:1:1': 1 } },
  ]);
  await store.appendFact(D, fact(1, { kind: 'job_linked', jobKey: '4247:1:1', esiJobId: 501 }));
  await store.appendFact(D, fact(2, { kind: 'job_linked', jobKey: '4312:1:1', esiJobId: 502 }));
  // A ready row: a non-active row with no runs or start, which only a fact that names it sends to the engine.
  fake.jobs = [bareJob(501, { status: 'ready', endAt: T0 - 10, placeId: P })];

  let r = await runner.runOnce();
  const d = r.projects.find((p) => p.id === D)!;
  assert.ok(d.ok);
  assert.deepEqual(d.carried, [
    { jobKey: '4247:1:1', units: 2, esiJobId: 501, status: 'ready', endAt: T0 - 10, placeId: P, missing: false },
    { jobKey: '4312:1:1', units: 1, esiJobId: 502, missing: true },
    { jobKey: '5100:1:1', units: 1, missing: false },
  ]);
  assert.deepEqual(client.tracked.get('1004')!.jobs?.map((j) => j.jobId), [501], 'the named row is sent');
  assert.deepEqual(client.tracked.get('1001')!.linkedElsewhere, [501, 502], 'carried links are linked elsewhere');
  assert.equal(client.tracked.get('1004')!.linkedElsewhere, undefined);

  await markCarried(store, D, '4312:1:1', 'delivered', T0);
  await markCarried(store, D, '5100:1:1', 'cancelled', T0 + 1);
  await assert.rejects(markCarried(store, D, '9999:1:1', 'delivered', T0), /not one the plan carried over/);
  await assert.rejects(markCarried(store, A, '4312:1:1', 'delivered', T0), /not one the plan carried over/);
  await assert.rejects(markCarried(store, D, '5000:1:1', 'cancelled', T0), /not one the plan carried over/, 'a key carried with 0 units is not shown, so not marked');
  const kinds = store.getFacts(D).slice(2).map((f) => [f.kind, f.jobKey, f.step]);
  assert.deepEqual(kinds, [['delivered_seen', '4312:1:1', undefined], ['step_skipped', '5100:1:1', undefined]]);

  r = await runner.runOnce();
  const d2 = r.projects.find((p) => p.id === D)!;
  assert.ok(d2.ok);
  assert.deepEqual(d2.carried.slice(1), [
    { jobKey: '4312:1:1', units: 1, esiJobId: 502, mark: 'delivered', missing: false },
    { jobKey: '5100:1:1', units: 1, mark: 'cancelled', missing: false },
  ]);
});

test('runner: a 0-unit carried guard the jobs view lists as delivered can be marked; an unlisted one still cannot', async () => {
  const { store, fake, runner } = await setup([
    { id: A, target: 1001, created: T0 - 3000 },
    { id: D, target: 1004, created: T0 - 2000, carried: { '5000:1:1': 0, '5200:1:1': 0 } },
  ]);
  await store.appendFact(D, fact(1, { kind: 'job_linked', jobKey: '5200:1:1', esiJobId: 503 }));
  fake.jobs = [bareJob(503, { status: 'delivered', endAt: T0 - 10, placeId: P })];

  const r = await runner.runOnce();
  const d = r.projects.find((p) => p.id === D)!;
  assert.ok(d.ok);
  assert.deepEqual(d.carried.map((c) => [c.jobKey, c.units, c.status]), [['5200:1:1', 0, 'delivered']], 'the delivered guard is listed with its buttons');

  await markCarried(store, D, '5200:1:1', 'delivered', T0);
  await markCarried(store, D, '5200:1:1', 'cancelled', T0 + 1);
  await assert.rejects(markCarried(store, D, '5000:1:1', 'delivered', T0), /not one the plan carried over/, 'an unlinked, unmarked 0-unit guard is not listed');
  assert.deepEqual(store.getFacts(D).slice(1).map((f) => [f.kind, f.jobKey]), [['delivered_seen', '5200:1:1'], ['step_skipped', '5200:1:1']]);
});

test('runner: context gives the live sources and the reservation a project last ran on, for a re-plan from the same view', async () => {
  const { runner } = await setup([
    { id: A, target: 1001, claim: 60, created: T0 - 3000 },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
  ]);
  assert.equal(runner.context(A), undefined, 'nothing before a run');
  await runner.runOnce();
  const b = runner.context(B)!;
  assert.equal(b.live.now, T0);
  assert.deepEqual(b.live.skills, SKILLS);
  assert.deepEqual(b.live.stock?.map((r: { typeId: number; quantity: number }) => [r.typeId, r.quantity]), [[34, 100], [35, 5]]);
  assert.equal(b.ctx.reserved?.units.get(P)?.get(34), 60, 'what A holds');
  assert.equal(runner.context(A)!.ctx.reserved?.units.size, 0, 'A sees no reservation');
  assert.equal(runner.context(D), undefined, 'a project not in the run has none');
});

test('runner: onRun hears every run, the ticked ones too, after it ran, and a throwing listener does not fail the run', async () => {
  const { store, fake, clock } = await setup([{ id: A, target: 1001, claim: 60, created: T0 - 3000 }]);
  const { stub, fakeTimer } = await import('./fakes/runner.js');
  const heard: string[] = [];
  const timer = fakeTimer();
  let boom = false;
  const runner = createRunner({
    store, client: stub(), assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: SKILLS }), clock, timer,
    onRun: async (r) => {
      await Promise.resolve();
      heard.push(r.projects.map((p) => `${p.id.slice(-2)}:${p.ok}:${runner.latest(p.id) === p}`).join(','));
      if (boom) throw new Error('listener failed');
    },
  });
  await runner.runOnce();
  assert.deepEqual(heard, ['0a:true:true'], 'heard once, after the latest answer was set');
  boom = true;
  const r = await runner.runOnce();
  assert.equal(r.projects[0]!.ok, true, 'a listener error stays out of the report');
  assert.equal(heard.length, 2);
  runner.start();
  await settle();
  assert.equal(heard.length, 3, 'the background tick is heard too');
  runner.stop();
});

// Track sees the slot totals, when each running job frees its slot, and each character's skills only when the plan names a
// character (an assignment unit or an assist pin); "who" of a start comes from the basis plan's job when Track names none.
const CHAR = 90000001;
const TOTALS = { manufacturing: 11, science: 1, reactions: 1 };
const liveWithSlots = () => Promise.resolve({ skills: SKILLS, slots: new Map([[CHAR, TOTALS]]), charSkills: new Map([[CHAR, SKILLS]]) });

test('runner: Track gets the slot totals and busyUntil from the jobs it read, and per-character skills only when a character is named', async () => {
  const { fake, client, runner } = await setup([
    { id: A, target: 1001, created: T0 - 3000 },
    { id: B, target: 1002, created: T0 - 2000, input: { assignmentUnit: { components: { member: 'Ann', characterId: CHAR } } } },
  ], { live: liveWithSlots });
  fake.jobs = [
    bareJob(7, { startAt: T0 - 600_000, endAt: T0 + 3_600_000 }),
    bareJob(8, { startAt: T0 - 600_000, endAt: T0 + 60_000, ownerKey: '90000002' }),
    bareJob(9, { startAt: T0 - 600_000, endAt: T0 + 60_000, holder: 'corp', ownerKey: '98000001' }),
  ];
  await runner.runOnce();
  const a = client.tracked.get('1001')!.snapshots, b = client.tracked.get('1002')!.snapshots;
  assert.deepEqual(a.slots, { [CHAR]: TOTALS }, 'the totals, no job subtracted');
  assert.deepEqual(a.busyUntil, { [CHAR]: { manufacturing: [3600] } }, 'only the character\'s own job');
  assert.equal(a.skills, undefined, 'no character named: no per-character skills');
  assert.deepEqual(b.busyUntil, a.busyUntil);
  assert.deepEqual(b.skills, { [CHAR]: SKILLS }, 'an assignment unit names a character');
  assert.deepEqual(runner.context(A)!.live.busy?.get(CHAR), { manufacturing: [3600] }, 'the re-plan context keeps busyUntil');
});

test('runner: the basis plan\'s jobs say who runs a start: one character, or the number of pilots', async () => {
  const answer = () => ({
    plan: { jobs: [
      { id: 'j1', characterId: CHAR, member: 'Ann' }, { id: 'j2', characterId: CHAR, member: 'Ann' },
      { id: 'j3', characterId: CHAR, member: 'Ann' }, { id: 'j4', characterId: 90000002, member: 'Bob' }, { id: 'j5' },
    ] },
    next: [
      { kind: 'start', jobIds: ['j1', 'j2'] },
      { kind: 'start', jobIds: ['j3'], characterId: 90000003, member: 'Cy' },
      { kind: 'start', jobIds: ['j3', 'j4'], characterId: CHAR, member: 'Ann' },
      { kind: 'start', jobIds: ['j5'], characterId: 90000003, member: 'Cy' },
      { kind: 'start', jobIds: ['j5'] },
      { kind: 'deliver', jobIds: ['j1'] },
    ],
  });
  const { store, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }], { answer });
  await runner.runOnce();
  const last = runner.latest(A)!;
  assert.ok(last.ok);
  const next = (last.result as { next: Record<string, unknown>[] }).next;
  assert.deepEqual(next[0], { kind: 'start', jobIds: ['j1', 'j2'], characterId: CHAR, member: 'Ann' });
  assert.deepEqual(next[1], { kind: 'start', jobIds: ['j3'], characterId: CHAR, member: 'Ann' }, 'the job\'s own pilot, not the item\'s lead');
  assert.deepEqual(next[2], { kind: 'start', jobIds: ['j3', 'j4'], pilots: 2 }, 'jobs of two characters: the count, not the lead');
  assert.deepEqual(next[3], { kind: 'start', jobIds: ['j5'], characterId: 90000003, member: 'Cy' }, 'a job with no character: Track\'s who stays');
  assert.deepEqual(next[4], { kind: 'start', jobIds: ['j5'] }, 'and none stays none');
  assert.deepEqual(next[5], { kind: 'deliver', jobIds: ['j1'] }, 'only a start');
  assert.equal(store.getRev(A, 1)!.input.assignmentUnit, undefined, 'nothing writes an assignment unit');
});

test('runner: a linked job cancelled in game writes job_unlinked, so the next tick offers a new job for the key (K1.2, I5)', async () => {
  const K = '4247:1:1';
  const unlinked = (ti: TrackInput): boolean => (ti.facts ?? []).some((f) => f.kind === 'job_unlinked' && f.jobKey === K);
  // The stub engine links 777 to the key once a fact unlinked it, as the engine's matcher does for a free key.
  const { store, fake, client, clock, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }], {
    records: (ti) => (unlinked(ti) && !(ti.facts ?? []).some((f) => f.kind === 'job_linked' && f.esiJobId === 777)
      ? [{ kind: 'job_linked', jobKey: K, esiJobId: 777, at: ti.now }] : []),
  });
  await store.appendFact(A, fact(1, { kind: 'job_linked', jobKey: K, esiJobId: 555 }));
  fake.jobs = [bareJob(555, { status: 'cancelled', endAt: T0 - 10 }), bareJob(777, { startAt: T0 - 5, endAt: T0 + 3_600_000 })];

  await runner.runOnce();
  const after1 = store.getFacts(A);
  const un = after1.filter((f) => f.kind === 'job_unlinked');
  assert.equal(un.length, 1, 'the cancelled link is unlinked');
  assert.deepEqual({ jobKey: un[0]!.jobKey, esiJobId: un[0]!.esiJobId }, { jobKey: K, esiJobId: 555 });

  clock.t += 1000;
  await runner.runOnce();
  assert.ok(unlinked(client.tracked.get('1001')!), 'the next Track sees the unlink');
  const after2 = store.getFacts(A);
  assert.equal(after2.filter((f) => f.kind === 'job_unlinked').length, 1, 'an unlinked job is not unlinked again');
  assert.ok(after2.some((f) => f.kind === 'job_linked' && f.jobKey === K && f.esiJobId === 777), 'the key takes the new job');
});

test('runner: a reverted linked job is unlinked too; an active or delivered one is not (K1.2)', async () => {
  const { store, fake, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }]);
  await store.appendFact(A, fact(1, { kind: 'job_linked', jobKey: '1:1:1', esiJobId: 601 }));
  await store.appendFact(A, fact(2, { kind: 'job_linked', jobKey: '2:1:1', esiJobId: 602 }));
  await store.appendFact(A, fact(3, { kind: 'job_linked', jobKey: '3:1:1', esiJobId: 603 }));
  fake.jobs = [bareJob(601, { status: 'reverted' }), bareJob(602, { status: 'active' }), bareJob(603, { status: 'delivered' })];
  await runner.runOnce();
  assert.deepEqual(store.getFacts(A).filter((f) => f.kind === 'job_unlinked').map((f) => f.jobKey), ['1:1:1']);
});

// A project whose every job is delivered is done; it is no longer tracked, and its claims no longer reserve.
test('runner: a project with every job delivered is set done, releases its claims, and is not tracked again', async () => {
  const jobsOf = (ti: TrackInput) => ((ti.input.targets as { typeId: number }[])[0]!.typeId === 1001
    ? { jobs: [{ id: 'k1', state: 'delivered' }, { id: 'k2', state: 'delivered' }] }
    : { jobs: [{ id: 'k1', state: 'running' }] });
  const { store, client, runner } = await setup([
    { id: A, target: 1001, claim: 60, created: T0 - 3000 },
    { id: B, target: 1002, claim: 30, created: T0 - 2000 },
  ], { answer: jobsOf });
  await runner.runOnce();
  assert.deepEqual(store.getProjectIndex().map((e) => [e.id, e.status]), [[A, 'done'], [B, 'active']]);
  assert.deepEqual(runner.reservedBy(B, P, 34), [], 'the done project reserves nothing for the next ones');
  assert.equal(stockOf(client.tracked.get('1002')), 100);
  client.tracked.clear();
  const r = await runner.runOnce();
  assert.deepEqual(r.projects.map((p) => p.id), [B], 'a done project is not tracked');
});

test('runner: a project with no jobs, or one not delivered, stays active', async () => {
  const { store, runner } = await setup([
    { id: A, target: 1001, created: T0 - 3000 },
    { id: B, target: 1002, created: T0 - 2000 },
  ], { answer: (ti) => ((ti.input.targets as { typeId: number }[])[0]!.typeId === 1001 ? { jobs: [] } : { jobs: [{ id: 'k1', state: 'delivered' }, { id: 'k2', state: 'cancelled' }] }) });
  await runner.runOnce();
  assert.deepEqual(store.getProjectIndex().map((e) => e.status), ['active', 'active']);
});

// A revision whose every job is carried (Track plans none) has no tracked job, and the done rule must not ask for one.
test('runner: an all-carried revision with every carried key delivered is set done; one with an open carried key stays active', async () => {
  const { store, runner } = await setup([
    { id: A, target: 1001, created: T0 - 3000, carried: { '4312:1:1': 1, '4313:1:1': 2 } },
    { id: B, target: 1002, created: T0 - 2000, carried: { '4312:1:1': 1, '4313:1:1': 2 } },
  ], { answer: () => ({ jobs: [] }) });
  for (const id of [A, B]) await markCarried(store, id, '4312:1:1', 'delivered', T0);
  await markCarried(store, A, '4313:1:1', 'delivered', T0 + 1);
  await runner.runOnce();
  assert.deepEqual(store.getProjectIndex().map((e) => [e.id, e.status]), [[A, 'done'], [B, 'active']]);
});

/** A storage whose next facts write waits until the test releases it, so a user's write can queue between the facts and the card. */
class SlowFactsStorage extends FakeStorage {
  private gate: Promise<void> | null = null;
  private open: () => void = () => undefined;
  hit: Promise<void> = Promise.resolve();
  arm(): void {
    this.gate = new Promise((r) => { this.open = r; });
    this.hit = new Promise((r) => { this.reached = r; });
  }
  release(): void { this.open(); }
  private reached: () => void = () => undefined;
  override set(params: { key: string; value: unknown }): Promise<true> {
    const g = this.gate;
    if (g === null || !params.key.includes(':facts:')) return super.set(params);
    this.gate = null;
    this.reached();
    return g.then(() => super.set(params));
  }
}

// The card write took the whole index read before its turn in the queue, so a pause or a delete queued between the
// facts and the card was overwritten (the project active or done again, or the deleted entry back).
for (const [what, act, check] of [
  ['a pause', (s: Awaited<ReturnType<typeof setup>>['store']) => s.setStatus(A, 'paused'),
    (s: Awaited<ReturnType<typeof setup>>['store']) => assert.deepEqual(s.getProjectIndex().map((e) => [e.id, e.status]), [[A, 'paused']])],
  ['a delete', (s: Awaited<ReturnType<typeof setup>>['store']) => s.deleteProject(A),
    (s: Awaited<ReturnType<typeof setup>>['store']) => { assert.deepEqual(s.getProjectIndex(), []); assert.equal(s.getRev(A, 1), null); }],
] as const) {
  test(`runner: ${what} queued between the facts write and the card write is kept (K1.7 lost update)`, async () => {
    const storage = new SlowFactsStorage();
    const { store, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }], {
      storage,
      records: (ti) => [{ kind: 'job_linked', jobKey: '1001:1:1', esiJobId: 777, at: ti.now }],
      answer: () => ({ jobs: [{ id: 'k1', state: 'delivered' }] }),
    });
    storage.arm();
    const ran = runner.runOnce();
    await storage.hit;
    const user = act(store);
    storage.release();
    await ran;
    await user;
    await settle();
    check(store);
  });
}

test('K2.8: per-owner stock times on the real engine: owner A read after a delivery, B before it; the delivery counts once (track-delivered-gap)', { timeout: 1_500_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const o = oracle(h, 'track-delivered-gap');
  const { client } = await h.realClient();
  try {
    const job = o.jobs![0]!;
    const owner = job.ownerKey;
    const place = job.facilityId!;
    const at = job.completedAt!;
    assert.ok(at > o.stockAsOf, 'the case delivers after its one stock read');
    const sent: TrackInput[] = [];
    const recording = (c: RebaselineClient): RebaselineClient => ({
      plan: (p) => c.plan(p), recipe: (p) => c.recipe(p), search: (p) => c.search(p),
      track: (params) => { sent.push(structuredClone(params) as TrackInput); return c.track(params); },
    });
    const control = await oracleRunner(o, recording(client));
    const r0 = await control.runner.runOnce();
    assert.ok(r0.projects[0]!.ok, JSON.stringify(r0.projects[0]));
    const base0 = readReplanBase((r0.projects[0] as { result: unknown }).result)!;
    const made = base0.stock[String(place)]?.[String(job.productTypeId)] ?? 0;
    assert.ok(made > 0, 'the engine adds the delivered output it has not seen in stock');
    assert.equal(Object.hasOwn(sent[0]!, 'stockAsOfByOwner'), false, 'no per-owner times read, none sent');

    // Owner A (the job's) synced after the delivery: its snapshot at the facility holds the output, the inputs are gone. Owner B (the
    // rows at the other place) synced before it.
    sent.length = 0;
    const variant = await oracleRunner(o, recording(client));
    const other = '90000001';
    assert.notEqual(owner, other);
    const away = variant.fake.stock.filter((r) => r.placeId !== place).map((r) => ({ ...r, ownerKey: other }));
    assert.ok(away.length > 0);
    variant.fake.stock = [...away, stockRow(job.productTypeId!, place, made, { ownerKey: owner })];
    variant.fake.asOfByOwner = { [owner]: at + 60_000, [other]: o.stockAsOf };
    const r1 = await variant.runner.runOnce();
    assert.ok(r1.projects[0]!.ok, JSON.stringify(r1.projects[0]));
    assert.deepEqual(sent[0]!.stockAsOfByOwner, { [owner]: at + 60_000 }, 'only the owners whose job rows go out');
    // The second call is the live plan's (the card's finish): the same input with the facts the run has just recorded.
    assert.equal(sent.length, 2);
    assert.deepEqual({ ...sent[1], facts: undefined }, { ...sent[0], facts: undefined }, 'the live plan tracks the run\'s own input');
    const base1 = readReplanBase((r1.projects[0] as { result: unknown }).result)!;
    assert.deepEqual(base1.stock, base0.stock, 'the delivery counts once: in A\'s stock, not again as delivered output');
  } finally {
    client.dispose();
  }
});

test('K2.9: the run report says when the jobs read held no corporation rows, so pooled slots may look free', async () => {
  const { fake, runner } = await setup([{ id: A, target: 1001, claim: 5, created: T0 - 1000 }]);
  assert.equal((await runner.runOnce()).corpJobsUnread, true, 'corporation sharing is off in Assets');
  fake.shareCorp = true;
  fake.corpInScope = false;
  assert.equal((await runner.runOnce()).corpJobsUnread, true, 'no corporation in scope');
  fake.corpInScope = true;
  assert.equal((await runner.runOnce()).corpJobsUnread, false);
});

test('the runner\'s Track input is capped by the head revision\'s assume.slotLimits', async () => {
  const { client, runner } = await setup([
    { id: A, target: 1001, created: T0 - 3000, assume: { longestJobS: 86_400, fromSlots: false, slotLimits: { [String(CHAR)]: { manufacturing: 3 } } } },
    { id: B, target: 1002, created: T0 - 2000 },
  ], { live: liveWithSlots });
  await runner.runOnce();
  assert.deepEqual(client.tracked.get('1001')!.snapshots.slots, { [CHAR]: { ...TOTALS, manufacturing: 3 } });
  assert.deepEqual(client.tracked.get('1002')!.snapshots.slots, { [CHAR]: TOTALS }, 'a head without assume sends the live totals');
  assert.equal(runner.context(A)!.live.slots?.get(CHAR)?.manufacturing, 11, 'the shared live read itself is not capped');
});

test('runner (Q7d): reservedAll sums the active reserving projects, from the Store before the first run and from the last good run after', async () => {
  // A and B reserve; C is active but does not reserve; D reserves but is paused; E reserves and its Track fails, so it keeps its basis claims.
  const E = pid(0xe);
  const opened = new Map<number, number>([[1000, 7], [1001, 3]]); // per target: the open claims each good Track answers
  const { runner, client, store, fake } = await setup([
    { id: A, created: T0 - 5000, claim: 40, target: 1000 },
    { id: B, created: T0 - 4000, claim: 30, target: 1001, claimType: 35 },
    { id: C, created: T0 - 3000, claim: 20, target: 1002, reserve: false },
    { id: D, created: T0 - 2000, claim: 10, target: 1003, status: 'paused' },
    { id: E, created: T0 - 1000, claim: 5, target: FAIL_TARGET },
  ], { answer: (ti) => {
    const target = (ti.input.targets as { typeId: number }[])[0]!.typeId;
    const q = opened.get(target);
    return q === undefined ? {} : { claimsOpen: (ti.revision.basis?.claims ?? []).map((c) => ({ ...c, quantity: q })) };
  } });
  const before = runner.reservedAll();
  assert.deepEqual(reservedWire(before), { [P]: { 34: 40 + 5, 35: 30 } }, 'before a run: the basis claims of A, B and E');
  assert.deepEqual(reservedBy(before, P, 34), [A, E]);
  assert.deepEqual(reservedBy(before, P, 35), [B]);
  await runner.runOnce();
  const after = runner.reservedAll();
  assert.deepEqual(reservedWire(after), { [P]: { 34: opened.get(1000)! + 5, 35: opened.get(1001)! } }, 'after a run: the open claims A and B answered, E still its basis');
  assert.deepEqual(reservedBy(after, P, 34), [A, E]);
  // Reading it runs nothing and changes nothing: no Track or Plan call, no assets read, no Store write, the same answer.
  const snap = () => JSON.stringify([store.getProjectIndex(), [A, B, C, D, E].map((id) => store.getRev(id, 1)), store.getSettings()]);
  const counts = { tracks: client.tracks, plans: client.plans, reads: fake.calls.length, store: snap() };
  assert.equal(counts.tracks > 0, true, 'the run called Track, so the counter counts');
  assert.deepEqual(reservedWire(runner.reservedAll()), reservedWire(after));
  assert.deepEqual({ tracks: client.tracks, plans: client.plans, reads: fake.calls.length, store: snap() }, counts, 'reservedAll made no engine or assets call and wrote nothing');
});

test('runner (Q7d): reservedAll is empty when no active project reserves', async () => {
  const { runner } = await setup([{ id: A, created: T0, claim: 40, reserve: false }, { id: B, created: T0 + 1, claim: 9, status: 'paused' }]);
  assert.equal(reservedWire(runner.reservedAll()), undefined);
  await runner.runOnce();
  assert.equal(reservedWire(runner.reservedAll()), undefined);
});

test('runner: the stock read plans with splitting off and without kept splits or job pins, and a too large answer is plain words', { timeout: 30_000 }, async () => {
  const { client, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000, input: { split: { thirtyDays: true, maxProductionLimit: true }, splits: { '34:1': { maxRuns: 3 } }, assistPins: [{ target: '34:1:7', characterId: 90000001 }] } }]);
  const plan = client.plan.bind(client);
  const sent: Record<string, unknown>[] = [];
  client.plan = (p: unknown) => { sent.push(p as Record<string, unknown>); return plan(p as never); };
  assert.equal((await runner.runOnce()).projects[0]?.ok, true);
  assert.deepEqual(sent[0]!.split, { thirtyDays: false, maxProductionLimit: false });
  assert.deepEqual([sent[0]!.splits, sent[0]!.assistPins], [undefined, undefined]);

  // One unit of each target, and no decision about more units than that; the choice itself stays, it decides which items are in the plan.
  const part = await setup([{ id: A, target: 1001, created: T0 - 3000, input: { targets: [{ typeId: 587, quantity: 900 }], decisions: { '34:1': { choice: 'build', buyQuantity: 400 }, '35:1': { choice: 'buy' } } } }]);
  const plan2 = part.client.plan.bind(part.client);
  const sent2: Record<string, unknown>[] = [];
  part.client.plan = (p: unknown) => { sent2.push(p as Record<string, unknown>); return plan2(p as never); };
  await part.runner.runOnce();
  assert.deepEqual((sent2[0]!.targets as Array<{ quantity: number }>).map((x) => x.quantity), [1]);
  assert.deepEqual(sent2[0]!.decisions, { '34:1': { choice: 'build' }, '35:1': { choice: 'buy' } });

  const second = await setup([{ id: A, target: 1001, created: T0 - 3000 }]);
  second.client.plan = () => Promise.reject(Object.assign(new Error('industry: the answer is larger than the client takes'), { name: 'IndustryError', code: 'too_large' }));
  const p = (await second.runner.runOnce()).projects[0] as { ok: boolean };
  assert.equal(p.ok, false);
  assert.match(JSON.stringify(p), /The plan is too large to work out/);
  assert.doesNotMatch(JSON.stringify(p), /industry: /);
});
