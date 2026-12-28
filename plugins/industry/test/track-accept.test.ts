// Accept. A proposal's pin is appended to the head's assistPins and the project is re-planned into
// one new revision; accept all puts every pin in that one revision. The pins already stored are rebased to the accept's `now` first
// Accept never writes assignmentUnit, and a refused save writes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { A, P, SKILLS, T0, project } from './fakes/runner.js';
import { Store } from '../src/store/store.js';
import type { TrackInput, TrackLive } from '../src/track/input.js';
import { ACCEPT_BUSY, ACCEPT_FLIP_STALE, ACCEPT_NOTHING, ACCEPT_OFF, ACCEPT_TOO_MANY, acceptAll, acceptFlip, acceptOne, storedSplit, withPins } from '../src/track/accept.js';
import { replan, REPLAN_MOVED } from '../src/track/replan.js';
import type { ReplanClient } from '../src/track/replan.js';
import type { PriceCell } from '../src/prices/cache.js';
import type { RepricePrices } from '../src/project/reprice-prices.js';

const UNIT = { components: { member: 'alpha', characterId: 101 } };
const STORED = [{ target: '1000:1', characterId: 101, startAfter: 100 }, { target: 'components', characterId: 102, startAfter: 20 }];

/** An engine that records each Plan call; Plan answers a revision basis, Track an empty plan. */
function engine(o: { onPlan?: () => Promise<void> } = {}) {
  const plans: Array<Record<string, unknown>> = [];
  const client: ReplanClient = {
    plan: async (p) => {
      plans.push(structuredClone(p) as Record<string, unknown>);
      await o.onPlan?.();
      return { engineVersion: '2.2.0', sdeBuild: '3682781_20261110', frozen: {}, stockTaken: [], carried: {}, nodes: [], jobs: [], makespan: 10 };
    },
    track: (p) => {
      const ti = p as TrackInput;
      return Promise.resolve({ claimsOpen: ti.revision.basis?.claims ?? [], plan: { nodes: [], jobs: [] }, jobs: [], record: [], warnings: [], drift: [], replanBase: { stock: {}, stockPlaces: [], wip: {}, rows: {}, facts: [] }, schedule: { makespan: 0 } });
    },
    recipe: () => Promise.reject(new Error('unused')),
    search: () => Promise.reject(new Error('unused')),
  };
  return { client, plans };
}

async function setup(): Promise<Store> {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, { id: A, created: T0, revCreated: T0, input: { assignmentUnit: structuredClone(UNIT), assistPins: structuredClone(STORED) } });
  return store;
}
const live = (now: number): { ok: true; value: TrackLive } => ({ ok: true, value: { now, skills: SKILLS, stockAsOf: now, jobsAsOf: now } });

test('withPins: stored pins rebased from the head\'s createdAt to now, the new ones appended, the latest pin of a target wins', () => {
  const input = { assignmentUnit: UNIT, assistPins: STORED };
  const out = withPins(input, T0, T0 + 30_500, [{ target: '2000:1', characterId: 103 }, { target: '1000:1', characterId: 104 }]);
  assert.deepEqual(out.assistPins, [
    { target: 'components', characterId: 102 },
    { target: '2000:1', characterId: 103 },
    { target: '1000:1', characterId: 104 },
  ]);
  assert.deepEqual(out.assignmentUnit, UNIT);
  assert.deepEqual(input.assistPins, STORED, 'the given input is not changed');
  assert.deepEqual(withPins({} as { assistPins?: unknown }, T0, T0, []).assistPins, undefined, 'no pins: no key');
});

test('acceptOne: one new revision with the pin appended, the stored pins rebased (D8) and assignmentUnit untouched (Q3)', async () => {
  const store = await setup();
  const { client, plans } = engine();
  const r = await acceptOne(store, client, { id: A }, live(T0 + 30_500), {}, { target: '35:1', characterId: 105 });
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 2, 'one revision');
  const rev = store.getRev(A, 2)!;
  assert.deepEqual(rev.input.assistPins, [
    { target: '1000:1', characterId: 101, startAfter: 70 },
    { target: 'components', characterId: 102 },
    { target: '35:1', characterId: 105 },
  ], 'rebased by 30 whole seconds; 20 - 30 drops the field');
  assert.deepEqual(rev.input.assignmentUnit, UNIT, 'accept never writes assignmentUnit');
  assert.deepEqual(rev.input.stockPlaces, [P]);
  assert.deepEqual(plans.at(-1)!.assistPins, rev.input.assistPins, 'the revision is planned with the pins it stores');
  assert.equal(rev.baseRev, 1);
});

const REBASED = [{ target: '1000:1', characterId: 101, startAfter: 70 }, { target: 'components', characterId: 102 }];

test('D8: a plain re-plan rebases the stored pins to its createdAt, in the revision and in the Plan call', async () => {
  const store = await setup();
  const { client, plans } = engine();
  const r = await replan(store, client, { id: A }, live(T0 + 30_500), {});
  assert.ok(r.ok, r.ok ? '' : r.message);
  const rev = store.getRev(A, 2)!;
  assert.equal(rev.createdAt, T0 + 30_500);
  assert.deepEqual(rev.input.assistPins, REBASED, 'startAfter keeps meaning the same moment after createdAt moved');
  assert.deepEqual(plans.at(-1)!.assistPins, REBASED);
});

test('D8: a re-plan on a given input (a facility refresh) rebases the head\'s pins it carries', async () => {
  const store = await setup();
  const { client } = engine();
  const input = structuredClone(store.getRev(A, 1)!.input) as Record<string, unknown>;
  const r = await replan(store, client, { id: A }, live(T0 + 30_500), {}, { input });
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.deepEqual(store.getRev(A, 2)!.input.assistPins, REBASED);
});

test('acceptAll: every pin in one revision', async () => {
  const store = await setup();
  const { client } = engine();
  const pins = [{ target: '35:1', characterId: 105 }, { target: '34:1', characterId: 106 }, { target: '1000:1:1', characterId: 107 }];
  const r = await acceptAll(store, client, { id: A }, live(T0), {}, pins);
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 2, 'one revision for all the pins');
  assert.deepEqual((store.getRev(A, 2)!.input.assistPins as unknown[]).slice(2), pins);
  assert.equal(store.getRev(A, 3), null);
});

test('accept: a save refused because a fact came in meanwhile writes nothing and says why', async () => {
  const store = await setup();
  let once = false;
  const { client } = engine({
    onPlan: async () => {
      if (once) return;
      once = true;
      await store.appendFact(A, { id: '01900000-0000-7000-8000-00000000ff01', at: new Date(T0).toISOString(), kind: 'delivered_seen', jobKey: 'j1' });
    },
  });
  const before = store.getRev(A, 1);
  const r = await acceptOne(store, client, { id: A }, live(T0 + 5_000), {}, { target: '35:1', characterId: 105 });
  assert.deepEqual(r, { ok: false, state: 'failed', message: REPLAN_MOVED });
  assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 1);
  assert.equal(store.getRev(A, 2), null);
  assert.deepEqual(store.getRev(A, 1), before, 'the head is not changed');
});

test('accept: nothing to accept, more pins than the engine takes, or a re-plan already running are refused and write nothing', async () => {
  const store = await setup();
  const { client, plans } = engine();
  assert.deepEqual(await acceptAll(store, client, { id: A }, live(T0), {}, []), { ok: false, state: 'failed', message: ACCEPT_NOTHING });
  // 10000 new pins, one of them replacing the stored '1000:1': 10001 with the stored 'components' pin.
  const many = Array.from({ length: 10_000 },(_, i) => ({ target: `${i + 1}:1`, characterId: 101 }));
  assert.deepEqual(await acceptAll(store, client, { id: A }, live(T0), {}, many), { ok: false, state: 'failed', message: ACCEPT_TOO_MANY });
  assert.equal(plans.length, 0, 'no engine call');
  const unavailable = await acceptOne(store, client, { id: A }, { ok: false, state: 'no-data', message: 'Assets has no data yet.' }, {}, { target: '35:1', characterId: 105 });
  assert.deepEqual(unavailable, { ok: false, state: 'no-data', message: 'Assets has no data yet.' });

  const running = replan(store, client, { id: A }, live(T0), {});
  const r = await acceptOne(store, client, { id: A }, live(T0), {}, { target: '35:1', characterId: 105 });
  assert.deepEqual(r, { ok: false, state: 'failed', message: ACCEPT_BUSY }, 'never the result of the other re-plan');
  assert.ok((await running).ok);
  assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 2, 'only the running re-plan wrote');
  assert.deepEqual(store.getRev(A, 2)!.input.assistPins, STORED, 'and it holds no accepted pin');
});

// AI Chat's build-or-buy flips. A flip is accepted by a click only: one new revision with the decision written as decidedBy 'assist'.
test('acceptFlip: one new revision with the step\'s decision as the flip says, decidedBy assist, the stored pins rebased and the other decisions kept', async () => {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, { id: A, created: T0, revCreated: T0, input: { assignmentUnit: structuredClone(UNIT), assistPins: structuredClone(STORED), decisions: { other: { choice: 'build', decidedBy: 'user' } } } });
  const { client, plans } = engine();
  const r = await acceptFlip(store, client, { id: A }, live(T0 + 30_500), {}, { rev: 1, stepKey: 'step-1', choice: 'buy' }, true);
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 2, 'one revision');
  const d = store.getRev(A, 2)!.input.decisions as Record<string, unknown>;
  assert.deepEqual(d['step-1'], { choice: 'buy', decidedBy: 'assist' });
  assert.deepEqual(d.other, { choice: 'build', decidedBy: 'user' }, 'the other decisions are kept');
  assert.deepEqual(store.getRev(A, 2)!.input.assistPins, [{ target: '1000:1', characterId: 101, startAfter: 70 }, { target: 'components', characterId: 102 }]);
  assert.deepEqual(store.getRev(A, 2)!.input.assignmentUnit, UNIT, 'a flip never writes an assignment');
  assert.deepEqual((plans.at(-1)!.decisions as Record<string, unknown>)['step-1'], { choice: 'buy', decidedBy: 'assist' }, 'planned with the decision it stores');
});

test('acceptFlip: a flip of item A keeps the split (buyQuantity) of every other item; the flipped item\'s own split is cleared (a buy cannot carry one, a build flip means all of it)', async () => {
  for (const choice of ['buy', 'build'] as const) {
    const store = await Store.open(new FakeStorage(), { now: () => T0 });
    await project(store, { id: A, created: T0, revCreated: T0, input: { decisions: {
      'step-1': { choice: 'build', decidedBy: 'user', buyQuantity: 2500 }, other: { choice: 'build', decidedBy: 'user', buyQuantity: 700 }, third: { choice: 'build', decidedBy: 'user' },
    } } });
    assert.equal(storedSplit(store, A, 'step-1'), 2500);
    const { client, plans } = engine();
    const r = await acceptFlip(store, client, { id: A }, live(T0 + 30_500), {}, { rev: 1, stepKey: 'step-1', choice }, true);
    assert.ok(r.ok, r.ok ? '' : r.message);
    const d = store.getRev(A, 2)!.input.decisions as Record<string, unknown>;
    assert.deepEqual(d['step-1'], { choice, decidedBy: 'assist' }, `${choice}: the flipped item's split is cleared`);
    assert.deepEqual(d.other, { choice: 'build', decidedBy: 'user', buyQuantity: 700 }, `${choice}: the other item keeps its split`);
    assert.deepEqual(d.third, { choice: 'build', decidedBy: 'user' });
    assert.deepEqual((plans.at(-1)!.decisions as Record<string, unknown>).other, { choice: 'build', decidedBy: 'user', buyQuantity: 700 }, 'and so does the plan it runs');
    assert.equal(storedSplit(store, A, 'step-1'), undefined);
    assert.equal(storedSplit(store, A, 'other'), 700);
    assert.equal(storedSplit(store, A, 'third'), undefined);
  }
});

test('acceptFlip: refused, writing nothing, when Assist is off, the flip was made on an older revision, or a re-plan is running', async () => {
  const store = await setup();
  const { client, plans } = engine();
  assert.deepEqual(await acceptFlip(store, client, { id: A }, live(T0), {}, { rev: 1, stepKey: 's', choice: 'buy' }, false), { ok: false, state: 'failed', message: ACCEPT_OFF });
  assert.deepEqual(await acceptFlip(store, client, { id: A }, live(T0), {}, { rev: 0, stepKey: 's', choice: 'buy' }, true), { ok: false, state: 'failed', message: ACCEPT_FLIP_STALE });
  assert.equal(plans.length, 0, 'no engine call');
  const running = replan(store, client, { id: A }, live(T0), {});
  assert.deepEqual(await acceptFlip(store, client, { id: A }, live(T0), {}, { rev: 1, stepKey: 's', choice: 'buy' }, true), { ok: false, state: 'failed', message: ACCEPT_BUSY });
  assert.ok((await running).ok);
  assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 2, 'only the running re-plan wrote');
  assert.equal((store.getRev(A, 2)!.input.decisions as Record<string, unknown> | undefined)?.s, undefined);
});

// Accept keeps the project's cost. An accepted pin or flip re-plans the project on Track's price-free view; with a
// price source the decided revision is priced once (as a Slots change is priced), so the card keeps a cost at the new revision.
const HEAD_COST = '76340000000';
const cell = (typeId: number, price: bigint): PriceCell => ({
  typeId, state: 'depth', pending: false, depth: { ladder: [{ price, qty: 100_000n }], fetchedAt: 'x', expiresAt: new Date(T0 + 3_600_000).toISOString(), pages: 1 },
});
/** An engine whose Plan answers types 34 (built) and 35 (bought), costing the sum of the sent snapshot units, complete only when both are priced. */
function pricedEngine() {
  const plans: Array<Record<string, unknown>> = [];
  const { client: base } = engine();
  const client: ReplanClient = {
    ...base,
    plan: async (p) => {
      plans.push(structuredClone(p) as Record<string, unknown>);
      const px = (((p as Record<string, unknown>).snapshots as Record<string, unknown> | undefined)?.prices ?? {}) as Record<string, { unit: bigint }>;
      const total = Object.values(px).reduce((a, e) => a + BigInt(e.unit), 0n);
      return {
        engineVersion: '2.2.0', sdeBuild: '3682781_20261110', frozen: {}, stockTaken: [], carried: {}, jobs: [], makespan: 10,
        nodes: [{ key: '34:1', typeId: 34, kind: 'manufacturing', activity: 1, runs: 1, demand: 1 }, { key: '35:0', typeId: 35, kind: 'buy', demand: 1 }],
        totals: { incomplete: !(34 in px && 35 in px), cost: { total } },
      };
    },
  };
  return { client, plans };
}
/** A price source that prices the asked types at 1,000 (34) and 2,000 ISK (35). */
const priceSource = (): RepricePrices & { asked: number[][] } => {
  const asked: number[][] = [];
  const f: RepricePrices = async (ids) => {
    asked.push([...ids]);
    return { prices: ids.map((t) => cell(t, t === 34 ? 1_000n : 2_000n)) };
  };
  return Object.assign(f, { asked });
};
/** The setup project with a complete priced head: its card shows HEAD_COST. */
async function pricedSetup(input: Record<string, unknown> = {}): Promise<Store> {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, { id: A, created: T0, revCreated: T0, input: { assistPins: structuredClone(STORED), ...input } });
  const e = store.getProjectIndex().find((x) => x.id === A)!;
  assert.ok(await store.patchEntry(A, { headRev: 1, status: e.status }, { summary: { ...e.summary, costTotal: HEAD_COST } }));
  return store;
}
const costOf = (s: Store): string | undefined => s.getProjectIndex().find((e) => e.id === A)!.summary.costTotal;

test('Q7c: an accepted flip, build to buy or buy to build, keeps the priced plan\'s cost on the card', async () => {
  for (const [from, choice] of [['build', 'buy'], ['buy', 'build']] as const) {
    const store = await pricedSetup({ decisions: { 'step-1': { choice: from, decidedBy: 'user' } } });
    const { client } = pricedEngine();
    const src = priceSource();
    const r = await acceptFlip(store, client, { id: A }, live(T0 + 30_500), {}, { rev: 1, stepKey: 'step-1', choice }, true, undefined, src);
    assert.ok(r.ok, r.ok ? '' : r.message);
    assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 2, `${choice}: one revision`);
    assert.deepEqual(src.asked, [[34, 35]], `${choice}: the source is asked once, for the plan's types`);
    assert.equal(costOf(store), '3000', `${choice}: the priced plan's cost, not unknown and not the head's old one`);
  }
});

test('Q7c: accepted pins (acceptAll and acceptOne) keep the priced plan\'s cost on the card', async () => {
  const all = await pricedSetup();
  const src = priceSource();
  const r = await acceptAll(all, pricedEngine().client, { id: A }, live(T0), {}, [{ target: '35:1', characterId: 105 }], undefined, src);
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.deepEqual(src.asked, [[34, 35]]);
  assert.equal(costOf(all), '3000');
  const one = await pricedSetup();
  const r1 = await acceptOne(one, pricedEngine().client, { id: A }, live(T0), {}, { target: '35:1', characterId: 105 }, undefined, priceSource());
  assert.ok(r1.ok, r1.ok ? '' : r1.message);
  assert.equal(costOf(one), '3000');
});

test('Q7c: without a price source an accept stores no cost, never the head\'s old one', async () => {
  const store = await pricedSetup();
  const { client, plans } = pricedEngine();
  const r = await acceptOne(store, client, { id: A }, live(T0), {}, { target: '35:1', characterId: 105 });
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.equal(costOf(store), undefined);
  assert.equal(plans.some((p) => (p.snapshots as Record<string, unknown> | undefined)?.prices !== undefined), false, 'no Plan call is priced');
});
