// The card summary after each Track run: stages[].done from the delivered jobs, progressPct, finishAt and asOf;
// the index is written only when a value changed (a quiet 300 s tick writes nothing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, T0, setup } from './fakes/runner.js';
import { TICK_MS } from '../src/track/runner.js';
import type { TrackInput } from '../src/track/input.js';
import { StoreError } from '../src/store/store.js';
import { bareJob } from './fakes/assets.js';
import { markCarried } from '../src/track/facts.js';
import type { Fact } from '../src/store/schema.js';

const NODES = [
  { key: '1001:1', typeId: 1001, kind: 'manufacturing', depth: 0, name: 'Hull', stage: 'hull-assembly' },
  { key: '2001:11', typeId: 2001, kind: 'reaction', depth: 1, name: 'Fuel', stage: 'reactions' },
];
const JOBS = ['1001:1:0', '1001:1:1', '2001:11:0', '2001:11:1'];

/** Track answers the keyed plan, the given job states, and a makespan in seconds. */
function engine(client: { track: (p: unknown) => Promise<unknown> }, states: () => Record<string, string>, makespan: () => number): void {
  const base = client.track;
  client.track = (p) => base(p as TrackInput).then((r) => ({
    ...(r as object), plan: { nodes: NODES, jobs: JOBS.map((id) => ({ id })) },
    jobs: JOBS.map((id) => ({ id, state: states()[id] ?? 'planned' })), schedule: { makespan: makespan() },
  }));
}

test('summary: delivered jobs fill stages[].done, progressPct and finishAt follow, asOf is the run time', async () => {
  const { store, client, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  engine(client, () => ({ '1001:1:0': 'delivered', '2001:11:0': 'delivered', '2001:11:1': 'running' }), () => 7200);
  await runner.runOnce();
  const s = store.getProjectIndex()[0]!.summary;
  assert.deepEqual(s.stages, [{ kind: 'reactions', done: 1, total: 2 }, { kind: 'hull-assembly', done: 1, total: 2 }]);
  assert.equal(s.progressPct, 50);
  assert.equal(s.finishAt, new Date(T0 + 7200_000).toISOString());
  assert.equal(s.asOf, new Date(T0).toISOString());
  assert.equal(s.jobsTotal, 4);
});

test('R6 B summary: a Track answer whose finishUnknownBy is not empty stores finishAtLeast; the next exact answer drops it', async () => {
  const { store, client, clock, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  let unknown = ['2001:11:1'];
  const base = client.track;
  client.track = (p) => base(p as TrackInput).then((r) => ({
    ...(r as object), plan: { nodes: NODES, jobs: JOBS.map((id) => ({ id })) },
    jobs: JOBS.map((id) => ({ id, state: id === '2001:11:1' ? 'blocked' : 'planned' })), schedule: { makespan: 7200, criticalPath: [], finishUnknownBy: unknown },
  }));
  await runner.runOnce();
  let s = store.getProjectIndex()[0]!.summary;
  assert.equal(s.finishAt, new Date(T0 + 7200_000).toISOString());
  assert.equal(s.finishAtLeast, true);
  unknown = [];
  clock.t += TICK_MS;
  await runner.runOnce();
  s = store.getProjectIndex()[0]!.summary;
  assert.equal(s.finishAtLeast, undefined, 'only the flag changed, and it is written');
});

test('summary: progressPct is the floor of delivered over all jobs', async () => {
  const { store, client, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  engine(client, () => ({ '1001:1:0': 'delivered' }), () => 60);
  await runner.runOnce();
  assert.equal(store.getProjectIndex()[0]!.summary.progressPct, 25);
});

test('summary: the cost total the revision was planned with is kept', async () => {
  const { store, client, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  const idx = store.getProjectIndex();
  idx[0]!.summary = { ...idx[0]!.summary, costTotal: '123456' };
  await store.putProjectIndex(idx);
  engine(client, () => ({}), () => 60);
  await runner.runOnce();
  assert.equal(store.getProjectIndex()[0]!.summary.costTotal, '123456');
});

test('summary: an unchanged summary is not written, a changed one is', async () => {
  const { store, client, clock, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  let delivered = false;
  engine(client, () => (delivered ? { '1001:1:0': 'delivered' } as Record<string, string> : {}), () => 3600 - (clock.t - T0) / 1000);
  await runner.runOnce();
  let writes = 0;
  const put = store.patchEntry.bind(store);
  store.patchEntry = (...a) => { writes++; return put(...a); };
  clock.t += TICK_MS;
  await runner.runOnce();
  assert.equal(writes, 0, 'the same stages, percent and finish time (the remaining makespan shrank with the clock)');
  assert.equal(store.getProjectIndex()[0]!.summary.asOf, new Date(T0).toISOString(), 'asOf stays with the last write');
  delivered = true;
  await runner.runOnce();
  assert.equal(writes, 1);
  assert.equal(store.getProjectIndex()[0]!.summary.progressPct, 25);
});

test('summary: a constant makespan moves finishAt by one tick (300 s) and still writes nothing; a move over 15 min writes', async () => {
  const { store, client, clock, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  let makespan = 3600;
  engine(client, () => ({}), () => makespan);
  await runner.runOnce();
  let writes = 0;
  const put = store.patchEntry.bind(store);
  store.patchEntry = (...a) => { writes++; return put(...a); };
  clock.t += TICK_MS;
  await runner.runOnce();
  assert.equal(writes, 0, 'finishAt moved 300 s: not a change');
  makespan = 3600 + 20 * 60;
  clock.t += TICK_MS;
  await runner.runOnce();
  assert.equal(writes, 1, 'finishAt moved over 15 min: a change');
});

test('summary: a failed index write is reported on the project run and the answer stays', async () => {
  const { store, client, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  engine(client, () => ({ '1001:1:0': 'delivered' }), () => 600);
  store.patchEntry = () => Promise.reject(new StoreError('store_full', 'full'));
  const r = await runner.runOnce();
  const p = r.projects[0]!;
  assert.ok(p.ok && typeof p.writeError === 'string' && p.writeError !== '');
});

test('summary: an answer without plan nodes leaves the card as it is and is no write error', async () => {
  const { runner, store } = await setup([{ id: A, target: 1001, created: T0 - 3000 }]);
  const before = JSON.stringify(store.getProjectIndex()[0]!.summary);
  const r = await runner.runOnce();
  assert.ok(r.projects[0]!.ok && r.projects[0]!.writeError === undefined);
  assert.equal(JSON.stringify(store.getProjectIndex()[0]!.summary), before);
});

// after a re-plan the delivered jobs are carried keys of the new revision, left out of Track's plan; the card counts them.
test('summary: 50 of 100 delivered, then a re-plan: the carried keys count, so progress stays at 50 of 100 (K1.10)', async () => {
  const { store, fake, client, runner } = await setup([{
    id: A, target: 1001, created: T0 - 3000, carried: { '1001:1:1': 1, '2001:11:1': 1, '2001:11:3': 1 },
  }]);
  // One carried job delivered by a mark, one by its linked row, one cancelled by a mark (it feeds nothing, so it is not counted).
  const link: Fact = { id: '01900000-0000-7000-8000-000000000101', at: new Date(T0 - 400).toISOString(), kind: 'job_linked', jobKey: '2001:11:1', esiJobId: 701 };
  await store.appendFact(A, link);
  await markCarried(store, A, '1001:1:1', 'delivered', T0 - 300);
  await markCarried(store, A, '2001:11:3', 'cancelled', T0 - 200);
  fake.jobs = [bareJob(701, { status: 'delivered', endAt: T0 - 1000 })];
  const base = client.track;
  client.track = (p) => base(p as TrackInput).then((r) => ({
    ...(r as object), plan: { nodes: NODES, jobs: [{ id: '1001:1:2' }, { id: '2001:11:2' }] },
    jobs: [{ id: '1001:1:2', state: 'planned' }, { id: '2001:11:2', state: 'planned' }], schedule: { makespan: 60 },
  }));
  const r = await runner.runOnce();
  const s = store.getProjectIndex()[0]!.summary;
  assert.equal(s.progressPct, 50, '2 of 4: the two delivered carried keys and the two planned jobs');
  assert.equal(s.jobsTotal, 4);
  assert.deepEqual(s.stages, [{ kind: 'reactions', done: 1, total: 2 }, { kind: 'hull-assembly', done: 1, total: 2 }]);
  assert.equal(store.getProjectIndex()[0]!.status, 'active');
  assert.ok(r.projects[0]!.ok);
});

test('summary: a project whose planned jobs are all delivered but a carried job is still open is not done (K1.10)', async () => {
  const { store, client, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000, carried: { '1001:1:1': 1 } }]);
  const base = client.track;
  client.track = (p) => base(p as TrackInput).then((r) => ({
    ...(r as object), plan: { nodes: NODES, jobs: [{ id: '2001:11:1' }] }, jobs: [{ id: '2001:11:1', state: 'delivered' }], schedule: { makespan: 0 },
  }));
  await runner.runOnce();
  const e = store.getProjectIndex()[0]!;
  assert.equal(e.summary.progressPct, 50);
  assert.equal(e.status, 'active', 'the carried hull job is not delivered yet');
  await markCarried(store, A, '1001:1:1', 'delivered', T0 + 1);
  await runner.runOnce();
  assert.equal(store.getProjectIndex()[0]!.status, 'done');
  assert.equal(store.getProjectIndex()[0]!.summary.progressPct, 100);
});

test('summary: a Track run keeps what the total misses beside it, and a quiet one writes nothing', async () => {
  const { store, client, clock, runner } = await setup([{ id: A, target: 1001, claim: 1, created: T0 - 3000 }]);
  const idx = store.getProjectIndex();
  idx[0]!.summary = { ...idx[0]!.summary, costTotal: '123456', costLacks: { books: 12, formulas: 2 } };
  await store.putProjectIndex(idx);
  let delivered = false;
  engine(client, () => (delivered ? { '1001:1:0': 'delivered' } as Record<string, string> : {}), () => 3600);
  await runner.runOnce();
  const card = () => store.getProjectIndex()[0]!.summary;
  assert.deepEqual([card().costTotal, card().costLacks, card().jobsTotal], ['123456', { books: 12, formulas: 2 }, 4]);
  let writes = 0;
  const put = store.patchEntry.bind(store);
  store.patchEntry = (...a) => { writes++; return put(...a); };
  clock.t += TICK_MS;
  await runner.runOnce();
  assert.equal(writes, 0);
  delivered = true;
  await runner.runOnce();
  assert.equal(writes, 1);
  assert.deepEqual([card().progressPct, card().costTotal, card().costLacks], [25, '123456', { books: 12, formulas: 2 }]);
});
