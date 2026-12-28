// The player's blueprints in Track: the runner reads them for the whole chain within its limit, the live plan and a re-plan count on the same
// ones, a copy in a job is not counted again, and a read that failed changes no level and no amount.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { FakeAssets, bareJob, blueprintRow } from './fakes/assets.js';
import { engineHelper } from './fakes/oracle.js';
import { A, B, P, SKILLS as STUB_SKILLS, T0, fakeTimer, method, project, settle, stub } from './fakes/runner.js';
import { Store } from '../src/store/store.js';
import { createFromDraft } from '../src/project/create.js';
import type { CreateDeps } from '../src/project/create.js';
import { createAssetsSource } from '../src/assets/client.js';
import type { AssetsSource } from '../src/assets/client.js';
import type { BlueprintRow, JobRow, StockRowResult } from '../src/assets/types.js';
import { BLUEPRINTS_KEPT, BLUEPRINTS_UNREAD } from '../src/plan/flip-levels.js';
import { planReplan, previewReplan, replanBase, saveReplan } from '../src/track/replan.js';
import type { ReplanClient } from '../src/track/replan.js';
import type { TrackLive } from '../src/track/input.js';
import { BLUEPRINTS_WAIT_MS, createRunner } from '../src/track/runner.js';
import { createTrackSession } from '../src/track/session.js';
import type { FacilityProfile } from '../src/store/schema.js';

type Rec = Record<string, unknown>;
const NOW = Date.parse('2026-12-20T12:00:00Z'), MIN = 60_000;
const CARACAL = 621, BP = 687, TRITANIUM = 34, TICKED = 60003760, AWAY = 60008494;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
const copy = (me: number, te: number, runs: number, itemKey: string, placeId = TICKED): BlueprintRow => blueprintRow(BP, placeId, { kind: 'copy', me, te, runs, itemKey });
const TWO = [copy(10, 20, 5, 'a'), copy(10, 20, 5, 'b')];
interface Answer { buyList: Array<{ typeId: number; quantity: number }>; jobs: Array<{ id: string; typeId: number; runs: number }>; warnings: Array<{ code: string }> }

/** A live read; without `blueprints` their read failed. */
const live = (now: number, blueprints?: readonly BlueprintRow[], jobs: readonly JobRow[] = [], stock: readonly StockRowResult[] = []): { ok: true; value: TrackLive } =>
  ({ ok: true, value: { now, skills: SKILLS, stock, stockAsOf: now, jobs, jobsAsOf: now, ...(blueprints === undefined ? {} : { blueprints }) } as TrackLive });

async function rig(t: TestContext) {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return null; }
  const { client: real } = await h.realClient();
  let last!: Answer;
  const client: ReplanClient = {
    recipe: (p) => real.recipe(p), search: (p) => real.search(p), track: (p) => real.track(p as never),
    plan: async (p) => { last = await real.plan(p as never) as unknown as Answer; return last; },
  };
  const need = (): number => Number(last.buyList.find((b) => b.typeId === TRITANIUM)?.quantity ?? 0);
  const create = async (rows: readonly BlueprintRow[], input: Rec = {}) => {
    const store = await Store.open(new FakeStorage(), { now: () => NOW });
    const c = await createFromDraft({ name: 'P', input: { targets: [{ typeId: CARACAL, quantity: 10, goal: 'build' }], pi: 'bought', split: { maxProductionLimit: true, thirtyDays: true }, stockPlaces: [TICKED], ...input } } as never,
      { store, client, live: live(NOW, rows).value, clock: { now: () => NOW } } as unknown as CreateDeps);
    assert.ok(c.ok, JSON.stringify(c));
    return { store, id: c.id, built: need() };
  };
  /** Whether the live plan matches the stored one: no message, and the same amount (the engine's drift counts runs, not minerals). */
  const quiet = async (store: Store, id: string, l: ReturnType<typeof live>, planned?: number): Promise<boolean> => {
    const b = await replanBase(store, client, { id }, l);
    assert.ok(b.ok, JSON.stringify(b));
    const now = (b.base.track as unknown as { plan: Answer }).plan.buyList.find((x) => x.typeId === TRITANIUM)?.quantity ?? 0;
    return !JSON.stringify(b.base.track).includes('replan_suggested') && (planned === undefined || Number(now) === planned);
  };
  return { real, client, need, create, quiet, last: () => last };
}
const head = (store: Store) => { const e = store.getProjectIndex()[0]!; return store.getRev(e.id, e.headRev)!; };

test('real engine: a copy in a job is not free and its run is not planned again, while it runs and after it is delivered', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    for (const [name, running] of [['Assets lists the copy in the job', TWO], ['Assets leaves it out', TWO.slice(1)]] as const) {
      const { store, id, built } = await r.create(TWO);
      assert.equal(built, 4_860_000);
      const key = r.last().jobs.find((j) => j.typeId === CARACAL)!.id;
      const job = bareJob(7, { activity: 1, blueprintTypeId: BP, productTypeId: CARACAL, runs: 5, status: 'active', startAt: NOW + MIN, endAt: NOW + 60 * MIN, facilityId: TICKED, placeId: TICKED });
      await store.appendFacts(id, [{ id: '01900000-0000-7000-8000-00000000ff07', at: new Date(NOW + MIN).toISOString(), kind: 'job_linked', jobKey: key, esiJobId: 7 } as never]);
      const done: JobRow = { ...job, status: 'delivered', completedAt: NOW + 60 * MIN };
      const hulls = [{ typeId: CARACAL, placeId: TICKED, holder: 'char', ownerKey: '1', flagClass: 'hangar', quantity: 5 } as StockRowResult];
      for (const [stage, at] of [
        ['running', (n: number) => live(NOW + n * MIN, running, [job])],
        ['delivered', (n: number) => live(NOW + (60 + n) * MIN, TWO.slice(1), [done], hulls)],
      ] as const) {
        assert.ok(await r.quiet(store, id, at(2)), `${name}, ${stage}: the live plan matches`);
        const d = await planReplan(store, r.client, { id }, at(3));
        assert.ok(d.ok, JSON.stringify(d));
        assert.equal(r.need(), 2_430_000, `${name}, ${stage}: the other five runs, on the other copy`);
        assert.equal(r.last().jobs.filter((j) => j.typeId === CARACAL).reduce((n, j) => n + j.runs, 0), 5, `${name}, ${stage}`);
        assert.ok(!r.last().warnings.some((w) => w.code === 'blueprint_runs_short'), `${name}, ${stage}: the free copy covers them`);
        assert.ok((await saveReplan(store, d.draft)).ok);
        assert.ok(await r.quiet(store, id, at(4)), `${name}, ${stage}: and after the re-plan`);
      }
    }
  } finally { r.real.dispose(); }
});

test('real engine: the live plan does ask for a re-plan when better copies are gone and more parts have to be made', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    // The level of a Cerberus copy decides how many of its components are made, so the runs change with it.
    const targets = [{ typeId: 11993, quantity: 10, goal: 'build' }], invention = { enabled: true, science1: 4, science2: 4, encryption: 4, decryptorTypeId: 0 };
    const rows = [blueprintRow(11994, TICKED, { kind: 'copy', me: 10, te: 20, runs: 10, itemKey: 'a' })];
    const { store, id } = await r.create(rows, { targets, invention });
    assert.equal(await r.quiet(store, id, live(NOW + MIN, rows)), true);
    assert.equal(await r.quiet(store, id, live(NOW + MIN, [{ ...rows[0]!, me: 0, te: 0 }])), false);
  } finally { r.real.dispose(); }
});

test('real engine: a blueprint read that failed keeps every level and amount and says so; a change that needs the read is refused', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    for (const [name, rows] of Object.entries({
      'two copies': TWO, 'two levels': [copy(2, 4, 5, 'a'), copy(8, 16, 5, 'b')], 'too few runs': [copy(10, 20, 3, 'a')],
      'an original': [blueprintRow(BP, TICKED, { me: 8, te: 16 })], 'a copy elsewhere': [copy(10, 20, 10, 'a', AWAY)], 'too few elsewhere': [copy(10, 20, 3, 'a', AWAY)],
    })) {
      // The wizard sends the level of a blueprint that lies only elsewhere.
      const { store, id, built } = await r.create(rows, name.endsWith('elsewhere') ? { blueprints: { [BP]: { me: 10, te: 20, runs: 0, assumed: false } } } : {});
      const levels = head(store).input.blueprints;
      assert.ok(await r.quiet(store, id, live(NOW + MIN), built), `${name}: the live plan matches`);
      const d = await planReplan(store, r.client, { id }, live(NOW + 2 * MIN));
      assert.ok(d.ok, `${name}: ${JSON.stringify(d)}`);
      assert.equal(r.need(), built, name);
      assert.deepEqual(d.draft.rev.input.blueprints, levels, `${name}: no level stored or dropped`);
      assert.equal(d.draft.spreadNote, BLUEPRINTS_KEPT, name);
    }

    // Twice the runs: only the copies the plan took are known, so the rest has no honest level.
    const { store, id } = await r.create([...TWO, copy(10, 20, 10, 'c')]);
    const before = JSON.stringify(head(store)), input = { ...structuredClone(head(store).input), targets: [{ typeId: CARACAL, quantity: 20, goal: 'build' }] } as Rec;
    assert.deepEqual(await planReplan(store, r.client, { id }, live(NOW + MIN), {}, { input }), { ok: false, state: 'failed', message: BLUEPRINTS_UNREAD });
    assert.equal(JSON.stringify(head(store)), before);
    const read = await planReplan(store, r.client, { id }, live(NOW + MIN, [...TWO, copy(10, 20, 10, 'c')]), {}, { input });
    assert.ok(read.ok, JSON.stringify(read));
    assert.equal(r.need(), 9_720_000, 'the same change once they can be read');

    // A part bought until now: whether the player has its blueprint is not known, so no level is made up for it.
    const cerberus = await r.create([], { targets: [{ typeId: 11993, quantity: 1, goal: 'build' }], invention: { enabled: true, science1: 4, science2: 4, encryption: 4, decryptorTypeId: 0 }, decisions: { [`${CARACAL}:1`]: { choice: 'buy', decidedBy: 'user' } } });
    const flip = structuredClone(head(cerberus.store).input) as Rec & { decisions: Rec };
    flip.decisions[`${CARACAL}:1`] = { choice: 'build', decidedBy: 'user' };
    for (const plan of [planReplan, previewReplan]) assert.deepEqual(await plan(cerberus.store, r.client, { id: cerberus.id }, live(NOW + MIN), {}, { input: flip }), { ok: false, state: 'failed', message: BLUEPRINTS_UNREAD });
  } finally { r.real.dispose(); }
});

test('real engine: a project of 0.7.9 with a stored level of its copies opens as it was, and a plain re-plan answers as Create does today', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    for (const rows of [[copy(10, 20, 3, 'a')], TWO, [blueprintRow(BP, TICKED, { me: 10, te: 20 })]]) {
      const made = await r.create(rows);
      // 0.7.9 stored the one level its jobs ran at, which then stood for the runs beyond the copies too.
      const rev = structuredClone(head(made.store));
      rev.input.blueprints = { [BP]: { me: 10, te: 20, runs: 0, assumed: false } };
      const store = await Store.open(new FakeStorage(), { now: () => NOW });
      await store.createProject(structuredClone(made.store.getProjectIndex()[0]!), rev);
      const stored = JSON.stringify(head(store));
      assert.ok(await r.quiet(store, made.id, live(NOW + MIN, rows), 4_860_000), 'opens with nothing to say, at the amount of its one level');
      assert.equal(JSON.stringify(head(store)), stored, 'and as it was stored');
      const d = await planReplan(store, r.client, { id: made.id }, live(NOW + 2 * MIN, rows));
      assert.ok(d.ok, JSON.stringify(d));
      assert.equal(r.need(), made.built);
    }
  } finally { r.real.dispose(); }
});

test('real engine: Recompute plan with a facility place the project did not read keeps the level of the blueprint there', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    const FAC = '01900000-0000-7000-8000-0000000000f1';
    const snap = { structureTypeId: 0, rigTypeIds: [], security: 'high', systemId: 30000142 };
    for (const [name, row, need] of [
      ['a 2/4 copy', copy(2, 4, 10, 'a', AWAY), 5_292_000], ['a 0/0 copy', copy(0, 0, 10, 'a', AWAY), 5_400_000], ['an original', blueprintRow(BP, AWAY, { me: 2, te: 4 }), 5_292_000],
    ] as const) {
      const { me, te } = row as { me: number; te: number };
      const { store, id, built } = await r.create([row], { blueprints: { [BP]: { me, te, runs: 0, assumed: false } } });
      assert.equal(built, need, name);
      await store.putFacility({ id: FAC, label: 'Other hub', kind: 'npc', systemId: 30000142, security: 'high', rigTypeIds: [], stationId: AWAY, source: { label: 'user', systemId: 'user' } } as unknown as FacilityProfile);
      // The plan was made by an older engine and names a facility at a place that was not ticked.
      const made = head(store), e = store.getProjectIndex()[0]!;
      await store.addRevision({ ...e, headRev: 2 }, { ...made, rev: 2, baseRev: 1, engineVersion: '2.1.0', input: { ...made.input, facilities: { [FAC]: snap } } } as never);
      const fake = new FakeAssets();
      fake.asOf = NOW; fake.blueprints = [row];
      let now = NOW + MIN;
      const session = createTrackSession({ store, client: r.client as never, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: SKILLS }), clock: { now: () => now }, timer: fakeTimer(),
        api: { notifications: { show: () => Promise.resolve({ id: '1' }) } } } as never);
      await session.runner.runOnce();
      const offer = session.recompute(id);
      assert.deepEqual(offer?.places.map((p) => p.placeId), [AWAY], name);
      await offer!.run([AWAY]);
      assert.deepEqual(head(store).input.stockPlaces, [TICKED, AWAY], name);
      assert.equal(r.need(), need, `${name}: Recompute plan`);
      assert.deepEqual((head(store).input.blueprints as Rec)[BP], { me, te, runs: 0, assumed: false }, name);
      now += MIN;
      await session.runner.runOnce();
      const d = await session.replan(id).plan();
      assert.ok(d.ok, JSON.stringify(d));
      assert.equal(r.need(), need, `${name}: and a plain re-plan after it`);
    }
  } finally { r.real.dispose(); }
});

// ---- the runner's read -----------------------------------------------------------------------------------------------------------------
async function runner(over: (source: AssetsSource) => Partial<AssetsSource> = () => ({})) {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, { id: A, target: 1001, claim: 5, created: T0 - 1000 });
  const fake = new FakeAssets();
  fake.asOf = T0;
  fake.blueprints = [blueprintRow(2001, P, { me: 4, te: 8 }), blueprintRow(2002, AWAY, { me: 2, te: 4 }), blueprintRow(9999, P)];
  const client = stub(), plain = client.plan.bind(client);
  // Two parts: one runs a job, the other is bought and names its blueprint only in its recipe.
  client.plan = (async (p: unknown) => ({ ...await plain(p as never) as Rec, nodes: [{ key: '1001:1', typeId: 1001, kind: 'manufacturing' }, { key: '1002:1', typeId: 1002, kind: 'manufacturing' }, { key: '34:0', typeId: 34 }], jobs: [{ id: '1001:1:1', blueprintTypeId: 2001 }] })) as never;
  client.recipe = (async () => ({ activities: [{ kind: 'manufacturing', blueprintId: 2002 }] })) as never;
  const source = createAssetsSource({ call: fake.call }), timer = fakeTimer();
  const r = createRunner({ store, client, assets: { ...source, ...over(source) }, live: () => Promise.resolve({ skills: STUB_SKILLS }), clock: { now: () => T0 }, timer });
  return { r, fake, client, timer };
}
const shown = (r: ReturnType<typeof createRunner>): readonly BlueprintRow[] | undefined => r.context(A)?.live.blueprints;

test('runner: the blueprints of the whole chain are read once a run through Assets, in every place', async () => {
  const { r, fake, client } = await runner();
  assert.equal((await r.runOnce()).projects[0]?.ok, true);
  assert.deepEqual(shown(r)?.map((x) => [x.typeId, x.placeId]), [[2001, P], [2002, AWAY]]);
  assert.deepEqual(method(fake, 'blueprints').map((c) => [c.interface, (c.params as Rec).typeIds]), [['assets.industry', [2001, 2002]]]);
  const plans = client.plans;
  await r.runOnce();
  assert.equal(method(fake, 'blueprints').length, 2);
  assert.equal(client.plans, plans, 'the chain is known by now');
});

test('runner: a blueprint read that fails, is refused, throws or does not end is not read, and Track runs without it after at most 20 s', async () => {
  const refused = { ok: false as const, state: 'sharing-off' as const, message: 'no' };
  for (const blueprints of [() => Promise.resolve(refused), () => Promise.reject(new Error('gone'))]) {
    const { r } = await runner(() => ({ blueprints }));
    assert.equal((await r.runOnce()).projects[0]?.ok, true);
    assert.equal(shown(r), undefined, 'not read, which is not "none"');
  }
  assert.equal(BLUEPRINTS_WAIT_MS, 20_000);
  const { r, timer } = await runner(() => ({ blueprints: () => new Promise(() => { /* never */ }) }));
  let ended = false;
  const run = r.runOnce().then((x) => { ended = true; return x; });
  await settle();
  assert.deepEqual([ended, timer.delays], [false, [BLUEPRINTS_WAIT_MS]]);
  timer.fire();
  assert.equal((await run).projects[0]?.ok, true);
  assert.equal(shown(r), undefined);
});

test('runner: a project whose parts the engine cannot plan is without blueprints alone; the others keep theirs', async () => {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, { id: A, target: 1001, claim: 5, created: T0 - 1000 });
  await project(store, { id: B, target: 1002, created: T0 - 500 });
  const fake = new FakeAssets();
  fake.asOf = T0;
  fake.blueprints = [blueprintRow(2001, P, { me: 4, te: 8 })];
  for (const broken of ['its parts', 'only its blueprints'] as const) {
    const client = stub(), plain = client.plan.bind(client);
    client.plan = (async (p: unknown) => {
      const q = p as { targets: Array<{ typeId: number }>; stockPlaces?: unknown };
      // The stock types are asked with the project's own input, the blueprints with its targets alone.
      if (q.targets[0]!.typeId === 1002 && (broken === 'its parts' || q.stockPlaces === undefined)) throw new Error('unknown type');
      return { ...await plain(p as never) as Rec, nodes: [{ key: '1001:1', typeId: 1001, kind: 'manufacturing' }], jobs: [{ id: '1001:1:1', blueprintTypeId: 2001 }] };
    }) as never;
    const r = createRunner({ store, client, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: STUB_SKILLS }), clock: { now: () => T0 }, timer: fakeTimer() });
    const report = await r.runOnce();
    assert.deepEqual(report.projects.map((p) => [p.id, p.ok]), [[A, true], [B, broken !== 'its parts']], broken);
    assert.deepEqual(shown(r)?.map((x) => x.typeId), [2001], `${broken}: the other project`);
    assert.equal(r.context(B)?.live.blueprints, undefined, `${broken}: not read, which is not "none"`);
  }
});
