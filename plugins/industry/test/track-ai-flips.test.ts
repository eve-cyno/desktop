// The session's AI flips. A flip is never applied without an accept; it is dropped when the head moves; with Assist off it is
// not accepted; a flip the plan has outrun cannot be accepted; the session tells its listeners when a flip is posted or removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { FakeAssets } from './fakes/assets.js';
import { A, SKILLS, T0, fakeTimer, project } from './fakes/runner.js';
import { createAssetsSource } from '../src/assets/client.js';
import { Store } from '../src/store/store.js';
import type { TrackInput } from '../src/track/input.js';
import { createTrackSession } from '../src/track/session.js';
import { replan } from '../src/track/replan.js';
import { ACCEPT_FLIP_STALE, ACCEPT_OFF } from '../src/track/accept.js';
import type { RepricePrices } from '../src/project/reprice-prices.js';

function engine(nodes: unknown[] = []) {
  return {
    plan: () => Promise.resolve({ engineVersion: '2.3.0', sdeBuild: '3682781_20261110', frozen: {}, stockTaken: [], carried: {}, nodes: structuredClone(nodes), jobs: [], makespan: 10 }),
    track: (p: unknown) => {
      const ti = p as TrackInput;
      return Promise.resolve({ claimsOpen: ti.revision.basis?.claims ?? [], plan: { nodes: [], jobs: [] }, jobs: [], record: [], ask: [], warnings: [], drift: [], schedule: { makespan: 0 },
        replanBase: { stock: {}, stockPlaces: [], wip: {}, rows: {}, facts: [] } });
    },
    recipe: () => Promise.reject(new Error('unused')),
    search: () => Promise.reject(new Error('unused')),
  };
}

async function rig(assist = true, prices?: RepricePrices, nodes?: unknown[]) {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, { id: A, created: T0, revCreated: T0, input: {} });
  await store.setSettings({ ...store.getSettings(), assist });
  const fake = new FakeAssets();
  fake.asOf = T0;
  const session = createTrackSession({
    store, client: engine(nodes), assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: SKILLS, slots: new Map() }), clock: { now: () => T0 },
    timer: fakeTimer(), api: { notifications: { show: () => Promise.resolve({ id: '1' }) } }, ...(prices === undefined ? {} : { prices }),
  });
  await session.runner.runOnce();
  return { store, session };
}
const head = (s: Store): number => s.getProjectIndex().find((e) => e.id === A)!.headRev;

test('a flip is never applied without an accept: posting it writes no revision and no decision', async () => {
  const { store, session } = await rig();
  assert.equal(session.aiProposals(A).add(1, { stepKey: 's1', choice: 'buy', reason: 'cheaper' }), 'posted');
  await session.runner.runOnce();
  assert.equal(head(store), 1, 'no revision');
  assert.equal((store.getRev(A, 1)!.input.decisions as Record<string, unknown> | undefined)?.s1, undefined);
});

test('acceptFlip: the click writes one revision with the decision, and the flip is gone', async () => {
  const { store, session } = await rig();
  session.aiProposals(A).add(1, { stepKey: 's1', choice: 'buy' });
  const r = await session.acceptFlip(A, 's1');
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.equal(head(store), 2);
  assert.deepEqual((store.getRev(A, 2)!.input.decisions as Record<string, unknown>).s1, { choice: 'buy', decidedBy: 'assist' });
  assert.deepEqual(session.aiProposals(A).list(), []);
});

test('the AI reason never reaches storage: not in a key, a value or the new revision, and the decision is exactly { choice, decidedBy }', async () => {
  const MARK = 'MARKER_REASON_7f3a';
  const fs = new FakeStorage();
  const written: string[] = [];
  const origSet = fs.set.bind(fs);
  fs.set = (p: { key: string; value: unknown }) => { written.push(JSON.stringify(p.key), JSON.stringify(p.value)); return origSet(p); };
  const store = await Store.open(fs, { now: () => T0 });
  await project(store, { id: A, created: T0, revCreated: T0, input: {} });
  await store.setSettings({ ...store.getSettings(), assist: true });
  const fake = new FakeAssets();
  fake.asOf = T0;
  const session = createTrackSession({
    store, client: engine(), assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: SKILLS, slots: new Map() }), clock: { now: () => T0 },
    timer: fakeTimer(), api: { notifications: { show: () => Promise.resolve({ id: '1' }) } },
  });
  await session.runner.runOnce();
  assert.equal(session.aiProposals(A).add(1, { stepKey: 's1', choice: 'buy', reason: `why ${MARK}` }), 'posted');
  const r = await session.acceptFlip(A, 's1');
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.deepEqual((store.getRev(A, 2)!.input.decisions as Record<string, unknown>).s1, { choice: 'buy', decidedBy: 'assist' });
  const all = [...written, ...await fs.keys(), JSON.stringify(store.getRev(A, 2)!.input)];
  for (const k of await fs.keys()) all.push(JSON.stringify(fs.peek(k)));
  assert.ok(written.length > 0 && all.length > 3, 'something was written');
  assert.ok(!all.some((x) => x.includes(MARK)), 'the marker is in no key, no value and no revision input');
});

test('a flip is dropped on a new head, and a flip the plan has outrun cannot be accepted', async () => {
  const { store, session } = await rig();
  session.aiProposals(A).add(1, { stepKey: 's1', choice: 'buy' });
  const r1 = await replan(store, engine(), { id: A }, { ok: true, value: { now: T0 + 1000, skills: SKILLS, stockAsOf: T0, jobsAsOf: T0 } }, {});
  assert.ok(r1.ok, 'a new head');
  assert.equal(head(store), 2);
  assert.deepEqual(session.aiProposals(A).list(), [], 'dropped');
  assert.deepEqual(await session.acceptFlip(A, 's1'), { ok: false, state: 'failed', message: ACCEPT_FLIP_STALE });
  assert.equal(head(store), 2, 'nothing written');
});

test('AI flips are ignored when Assist is off: the accept is refused and writes nothing', async () => {
  const { store, session } = await rig();
  session.aiProposals(A).add(1, { stepKey: 's1', choice: 'buy' });
  await store.setSettings({ ...store.getSettings(), assist: false });
  assert.deepEqual(await session.acceptFlip(A, 's1'), { ok: false, state: 'failed', message: ACCEPT_OFF });
  assert.equal(head(store), 1);
});

test('onAiProposals: heard when a flip is posted and when it is removed; a removed listener hears nothing', async () => {
  const { session } = await rig();
  const heard: string[] = [];
  const off = session.onAiProposals((id) => heard.push(id));
  session.aiProposals(A).add(1, { stepKey: 's1', choice: 'buy' });
  session.aiProposals(A).add(1, { stepKey: 's1', choice: 'buy' });
  assert.deepEqual(heard, [A], 'a duplicate is not news');
  session.aiProposals(A).drop('s1');
  assert.deepEqual(heard, [A, A]);
  off();
  session.aiProposals(A).add(1, { stepKey: 's2', choice: 'build' });
  assert.equal(heard.length, 2);
});

test('acceptFlip through the session prices the decided revision with the session\'s price source (IND-STEP0 fix Q7c)', async () => {
  const asked: number[][] = [];
  const prices: RepricePrices = async (ids) => { asked.push([...ids]); return {}; };
  const { store, session } = await rig(true, prices, [{ key: '34:1', typeId: 34, kind: 'manufacturing', activity: 1, runs: 1, demand: 1 }, { key: '35:0', typeId: 35, kind: 'buy', demand: 1 }]);
  assert.equal(asked.length, 0, 'a Track run prices nothing');
  session.aiProposals(A).add(1, { stepKey: 's1', choice: 'buy' });
  const r = await session.acceptFlip(A, 's1');
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.equal(head(store), 2);
  assert.deepEqual(asked, [[34, 35]], 'the source is asked once, for the revision\'s types');
});
