// A tracked project's live plan, which the Timeline draws. It is the Plan call a re-plan with no change
// makes: the head's input with its pins rebased to now and `frozen: {}`, the Track input's snapshots moved onto the engine's replanBase
// (its stock, places and WIP). Assist plans on the same input, so the two calls send one input. One answer is cached until the
// head, the facts, the stock read, the free slots, the skills or other projects' reservations change; an error is not cached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { bareJob } from './fakes/assets.js';
import { A, SKILLS, T0, project } from './fakes/runner.js';
import type { JobRow } from '../src/assets/types.js';
import type { AssistCharacter } from '../src/plan/assist.js';
import { busyUntil } from '../src/plan/slots.js';
import type { SlotCount } from '../src/plan/slots.js';
import { Store } from '../src/store/store.js';
import type { TrackInput, TrackLive } from '../src/track/input.js';
import { dropLivePlan, livePlan } from '../src/track/live.js';
import type { LivePlan, LivePlanResult } from '../src/track/live.js';
import { proposals } from '../src/track/propose.js';

const CHARS: AssistCharacter[] = [{ characterId: 101, member: 'alpha' }];
const SLOTS = new Map<number, SlotCount>([[101, { manufacturing: 1, science: 1, reactions: 0 }]]);
const PLAN = { jobs: [{ id: '1000:1:1', start: 50, end: 950 }], makespan: 950 };

/** An engine whose Track answers a basis plan that must never be drawn, and whose Plan and Assist record each call. */
function engine(o: { failPlan?: number } = {}) {
  const plans: Record<string, unknown>[] = [];
  const assists: Record<string, unknown>[] = [];
  let fail = o.failPlan ?? 0;
  return {
    plans, assists,
    plan: (p: Record<string, unknown>) => {
      plans.push(structuredClone(p));
      if (fail > 0) { fail--; return Promise.reject(new Error('engine busy')); }
      return Promise.resolve(structuredClone(PLAN));
    },
    track: (p: unknown) => {
      const ti = p as TrackInput;
      return Promise.resolve({
        claimsOpen: ti.revision.basis?.claims ?? [], plan: { nodes: [], jobs: [{ id: '1000:1:1', start: 9_000, end: 99_000 }], makespan: 99_000 },
        jobs: [], record: [], ask: [], warnings: [], drift: [], schedule: { makespan: 0 },
        replanBase: { stock: { 60003760: { 34: 5 } }, stockPlaces: [60003760], wip: { '1000:1:1': { done: 1, delivered: 0, place: 60003760 } }, rows: {}, facts: [] },
      });
    },
    recipe: () => Promise.reject(new Error('unused')),
    search: () => Promise.reject(new Error('unused')),
    assist: (p: Record<string, unknown>) => {
      assists.push(structuredClone(p));
      return Promise.resolve({ finish: 950, finishAll: 950, finishSingle: 950, singleCharacterId: 101, finishChange: 0, proposals: [], unplaced: [], warnings: [] });
    },
  };
}

async function setup(): Promise<Store> {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, {
    id: A, created: T0, revCreated: T0, carried: { '1000:1:1': 1 },
    input: { assistPins: [{ target: '1000:1', characterId: 101, startAfter: 100 }] },
  });
  await store.setSettings({ ...store.getSettings(), assist: true });
  return store;
}
const running = (status: JobRow['status']): JobRow => bareJob(7, { ownerKey: '101', status, startAt: T0 - 1000, endAt: T0 + 60_000 });
const live = (now: number, jobs: JobRow[] = [running('active')]): TrackLive => ({
  now, skills: SKILLS, slots: SLOTS, busy: new Map([...SLOTS.keys()].map((c) => [c, busyUntil(jobs, c, now)])), jobs, stockAsOf: T0, jobsAsOf: now,
});
const ok = (r: LivePlanResult): LivePlan => {
  assert.ok(!('error' in r), JSON.stringify(r));
  return r;
};

test('K2.12 review: the live plan is the Plan call on the re-plan base, not Track\'s basis plan', async () => {
  const store = await setup();
  const e = engine();
  const p = ok(await livePlan(store, e, { id: A }, live(T0 + 10_000), {}));
  assert.deepEqual(p.plan, PLAN, 'the Plan answer, not the Track answer\'s plan');
  assert.equal(p.at, T0 + 10_000);
  assert.equal(p.headRev, 1);
  const input = e.plans[0]!;
  assert.deepEqual(input.assistPins, [{ target: '1000:1', characterId: 101, startAfter: 90 }], 'the stored pin rebased to now');
  assert.deepEqual(input.frozen, {}, 'frozen: {}, as a re-plan sends it');
  const snaps = e.plans[0]!.snapshots as Record<string, unknown>;
  assert.deepEqual(snaps.wip, { '1000:1:1': { done: 1, delivered: 0, place: 60003760 } }, 'the engine base\'s WIP');
  assert.deepEqual(snaps.stock, { 60003760: { 34: 5 } }, 'the engine base\'s stock');
  assert.deepEqual(snaps.busyUntil, { 101: { manufacturing: [50] } }, 'the busy slot');
});

test('K2.12 review (Q12): Assist sends the live plan\'s input and snapshots, so its finish is the live plan\'s makespan', async () => {
  const store = await setup();
  const e = engine();
  ok(await livePlan(store, e, { id: A }, live(T0 + 10_000), {}));
  const r = await proposals(store, e, { id: A }, live(T0 + 10_000), {}, { characters: CHARS });
  assert.ok(r !== null && !('error' in r), JSON.stringify(r));
  const a = e.assists[0]!;
  const { snapshots, ...planInput } = e.plans[0]!;
  assert.deepEqual(a.input, planInput, 'one input: the Plan call\'s params are the input itself');
  assert.deepEqual(a.snapshots, snapshots, 'one set of snapshots');
});

test('K2.12 review: cached until a slot frees; time passing alone makes no call; an error is not cached; drop forgets it', async () => {
  const store = await setup();
  const e = engine({ failPlan: 1 });
  assert.deepEqual(await livePlan(store, e, { id: A }, live(T0), {}), { error: 'engine busy' });
  const a = ok(await livePlan(store, e, { id: A }, live(T0), {}));
  const again = ok(await livePlan(store, e, { id: A }, live(T0 + 5_000), {}));
  assert.equal(e.plans.length, 2, 'the failed call, then one call for both reads');
  assert.equal(again.at, a.at, 'a cached plan keeps the time it was computed at');
  const b = ok(await livePlan(store, e, { id: A }, live(T0 + 5_000, [running('delivered')]), {}));
  assert.equal(e.plans.length, 3, 'the freed slot plans again');
  assert.notEqual(b.key, a.key);
  dropLivePlan(store, { id: A });
  ok(await livePlan(store, e, { id: A }, live(T0 + 5_000, [running('delivered')]), {}));
  assert.equal(e.plans.length, 4, 'a dropped plan is computed again');
});
