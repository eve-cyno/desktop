// The facts writer: the runner stores Track's records as one fact batch per project per run. The stub engine
// emits a record for each of its jobs that no fact names yet, as the engine does (a written record stops it from emitting it again).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { A, B, SKILLS, T0, pid, settle, setup } from './fakes/runner.js';
import { createAssetsSource } from '../src/assets/client.js';
import type { Fact } from '../src/store/schema.js';
import type { TrackInput } from '../src/track/input.js';
import { answerAsk, fromRecord, markStep, recordFacts, toWire } from '../src/track/facts.js';
import type { TrackAsk } from '../src/track/facts.js';
import { createUuid7 } from '../src/store/uuid7.js';
import { createRunner } from '../src/track/runner.js';
import { engineHelper, oracle, oracleRunner, ORACLE_ID } from './fakes/oracle.js';

const JOBS: [string, number][] = [['1001:1:1', 701], ['1001:1:2', 702], ['35:2:1', 703]];

/** The engine's records: job_linked for every job no fact names, the second one also delivered. */
function records(ti: TrackInput): unknown[] {
  const named = new Set((ti.facts ?? []).map((f) => f.jobKey));
  const out: unknown[] = [];
  for (const [jobKey, esiJobId] of JOBS) {
    if (named.has(jobKey)) continue;
    out.push({ kind: 'job_linked', jobKey, esiJobId, at: ti.now });
    if (esiJobId === 702) out.push({ kind: 'delivered_seen', jobKey, esiJobId, at: ti.now + 1 });
  }
  return out.slice(0, 3);
}

/** A storage that counts the `set` calls on fact keys. */
function counting(): { storage: FakeStorage; sets: string[] } {
  const storage = new FakeStorage();
  const sets: string[] = [];
  const set = storage.set.bind(storage);
  storage.set = (p) => { if (p.key.includes(':facts:')) sets.push(p.key); return set(p); };
  return { storage, sets };
}

const seed = (n: number): Fact => ({ id: pid(0x200 + n), at: new Date(T0 - 1000 + n).toISOString(), kind: 'step_done_manual', nodeKey: `n${n}`, quantity: 1 });

test('facts: one run with three records makes one appendFacts and one set; the next run writes nothing', async () => {
  const { storage, sets } = counting();
  const { store, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }], { storage, records });
  let appends = 0;
  const append = store.appendFacts.bind(store);
  store.appendFacts = (id, fs) => { appends++; return append(id, fs); };

  const r = await runner.runOnce();
  assert.ok(r.projects[0]!.ok && r.projects[0]!.writeError === undefined);
  assert.equal(appends, 1);
  assert.equal(sets.length, 1);
  const facts = store.getFacts(A);
  assert.deepEqual(facts.map((f) => [f.kind, f.jobKey, f.esiJobId, f.at]), [
    ['job_linked', '1001:1:1', 701, new Date(T0).toISOString()],
    ['job_linked', '1001:1:2', 702, new Date(T0).toISOString()],
    ['delivered_seen', '1001:1:2', 702, new Date(T0 + 1).toISOString()],
  ]);
  assert.equal(new Set(facts.map((f) => f.id)).size, 3);

  await runner.runOnce();
  // The third job's record comes now, the first three never again.
  assert.equal(appends, 2);
  assert.deepEqual(store.getFacts(A).slice(3).map((f) => [f.kind, f.jobKey]), [['job_linked', '35:2:1']]);
  await runner.runOnce();
  assert.equal(appends, 2, 'nothing left to record');
  assert.equal(sets.length, 2);
});

test('facts: a failed write keeps the run, reports the error, and the next run writes the records once', async () => {
  const { storage } = counting();
  const { store, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }], { storage, records });
  storage.failWrites = true;
  const r = await runner.runOnce();
  const a = r.projects[0]!;
  assert.ok(a.ok, 'the Track answer is still shown');
  assert.ok(a.writeError !== undefined && a.writeError.length > 0);
  assert.equal(store.getFacts(A).length, 0);

  storage.failWrites = false;
  const r2 = await runner.runOnce();
  assert.ok(r2.projects[0]!.ok && r2.projects[0]!.writeError === undefined);
  assert.deepEqual(store.getFacts(A).map((f) => [f.kind, f.jobKey]), [
    ['job_linked', '1001:1:1'], ['job_linked', '1001:1:2'], ['delivered_seen', '1001:1:2'],
  ]);
});

test('facts: no stored fact is rewritten; an earlier chunk value is a byte prefix of the new one', async () => {
  const { storage } = counting();
  const { store, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }, { id: B, target: 1002, created: T0 - 2000 }], { storage, records });
  for (let i = 0; i < 3; i++) await store.appendFact(A, seed(i));
  const key = `proj:${A}:facts:0`;
  const before = JSON.stringify(await storage.get({ key }));
  await runner.runOnce();
  const after = JSON.stringify(await storage.get({ key }));
  assert.ok(after.length > before.length);
  assert.equal(after.slice(0, before.length - 1), before.slice(0, -1), 'the old facts are kept byte for byte');
  assert.equal(store.getFacts(A).length, 6);
  assert.equal(store.getFacts(B).length, 3, 'each project gets its own batch');
});

test('facts: a record links in other projects in the same run', async () => {
  const { client, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }, { id: B, target: 1002, created: T0 - 2000 }], { records });
  await runner.runOnce();
  assert.deepEqual(client.tracked.get('1002')!.linkedElsewhere, [701, 702]);
});

test('facts: a record whose write failed still links in other projects in the same run', async () => {
  const { store, client, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }, { id: B, target: 1002, created: T0 - 2000 }], { records });
  const append = store.appendFacts.bind(store);
  store.appendFacts = (id, fs) => (id === A ? Promise.reject(new Error('disk full')) : append(id, fs));
  const r = await runner.runOnce();
  const a = r.projects.find((p) => p.id === A)!;
  assert.ok(a.ok && a.writeError !== undefined);
  assert.equal(store.getFacts(A).length, 0);
  assert.deepEqual(client.tracked.get('1002')!.linkedElsewhere, [701, 702], 'the unsaved links of A stay off B');
});

test('facts: toWire and fromRecord', () => {
  const f: Fact = { id: pid(0x300), at: new Date(T0).toISOString(), kind: 'step_done_manual', nodeKey: 'n', quantity: 2, note: 'mine' };
  assert.deepEqual(toWire(f), { id: f.id, at: T0, kind: 'step_done_manual', nodeKey: 'n', quantity: 2 });
  const id = createUuid7({ now: () => T0 });
  assert.deepEqual({ ...fromRecord({ kind: 'job_linked', jobKey: 'k', esiJobId: 9, at: T0 }, () => 'x') }, { id: 'x', at: new Date(T0).toISOString(), kind: 'job_linked', jobKey: 'k', esiJobId: 9 });
  for (const bad of [{ kind: 'step_skipped', jobKey: 'k', esiJobId: 9, at: T0 }, { kind: 'job_linked', esiJobId: 9, at: T0 }, { kind: 'job_linked', jobKey: 'k', esiJobId: 1.5, at: T0 }, null]) {
    assert.throws(() => fromRecord(bad, id), /Industry could not read this job, so nothing was saved\. Refresh the page and try again\.$/);
  }
  assert.deepEqual(recordFacts({ record: [] }, T0), []);
  assert.deepEqual(recordFacts({}, T0), []);
});

// The ask flow. "None of these" (`null`) writes nothing and hides the ask for the session: still an open question, and nothing
// written is the answer that a later choice can still overturn.

test('ask: answering track-ambiguous with the higher candidate links it by fact and the next Track asks nothing', { timeout: 900_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const o = oracle(h, 'track-ambiguous');
  const { client } = await h.realClient();
  try {
    const { store, runner } = await oracleRunner(o, client);
    const r = await runner.runOnce();
    assert.ok(r.projects[0]!.ok, JSON.stringify(r.projects[0]));
    const asks = runner.asks(ORACLE_ID);
    assert.equal(asks.length, 1);
    const ask = asks[0]!;
    assert.equal(ask.reason, 'several');
    assert.equal(ask.candidates.length, 2);
    assert.deepEqual(ask.candidates, [...ask.candidates].sort((a, b) => a - b), 'ascending');
    const high = ask.candidates[1]!;

    await assert.rejects(runner.answer(ORACLE_ID, ask.jobKey, ask.candidates[0]! - 1), /not one of the candidates/);
    await assert.rejects(answerAsk(store, ORACLE_ID, ask, high + 1, o.now), /not one of the candidates/);
    assert.equal(store.getFacts(ORACLE_ID).length, 0, 'a refused answer writes nothing');

    await runner.answer(ORACLE_ID, ask.jobKey, high);
    assert.deepEqual(runner.asks(ORACLE_ID), [], 'an answered ask is gone at once');
    assert.deepEqual(store.getFacts(ORACLE_ID).map((f) => [f.kind, f.jobKey, f.esiJobId, f.at]), [['job_linked', ask.jobKey, high, new Date(o.now).toISOString()]]);

    const r2 = await runner.runOnce();
    const p = r2.projects[0]!;
    assert.ok(p.ok);
    const res = p.result as { ask: unknown[]; record: unknown[]; jobs: { id: string; esiJobId?: number; linkedBy?: string }[] };
    assert.deepEqual(res.ask, []);
    const job = res.jobs.find((j) => j.id === ask.jobKey)!;
    assert.equal(job.esiJobId, high);
    assert.equal(job.linkedBy, 'fact');
    assert.deepEqual(runner.asks(ORACLE_ID), []);
    assert.equal(store.getFacts(ORACLE_ID).length, 1, 'no record follows');
  } finally {
    client.dispose();
  }
});

const ASK: TrackAsk = { jobKey: '1001:1:1', reason: 'several', candidates: [701, 702] };

test('ask: None of these writes nothing and hides the ask for the session; a changed candidate list asks again', async () => {
  let candidates = [701, 702];
  const { store, fake, client, clock, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }], {
    ask: () => [{ ...ASK, candidates }, { jobKey: 'bad' }, { jobKey: 5, reason: 'several', candidates: [1] }, { jobKey: 'k', reason: 'several', candidates: ['1'] }],
  });
  await runner.runOnce();
  assert.deepEqual(runner.asks(A), [ASK], 'a malformed ask is left out');
  assert.deepEqual(runner.asks(B), []);
  await assert.rejects(runner.answer(A, '1001:1:2', 701), /no longer open/);
  await assert.rejects(runner.answer(B, ASK.jobKey, 701), /no longer open/);

  // An answered ask is hidden until the next answer; this stub engine asks again whatever the facts say, so the next run shows it.
  await runner.answer(A, ASK.jobKey, 701);
  assert.deepEqual(runner.asks(A), []);
  await runner.runOnce();
  assert.deepEqual(runner.asks(A), [ASK], 'the next answer decides');
  assert.equal(store.getFacts(A).length, 1);

  await runner.answer(A, ASK.jobKey, null);
  assert.deepEqual(runner.asks(A), []);
  assert.equal(store.getFacts(A).length, 1, 'None of these writes nothing');
  await runner.runOnce();
  assert.deepEqual(runner.asks(A), [], 'still dismissed after a run');
  await assert.rejects(runner.answer(A, ASK.jobKey, 701), /no longer open/, 'a dismissed ask takes no answer');

  candidates = [701, 702, 703];
  await runner.runOnce();
  assert.deepEqual(runner.asks(A), [{ ...ASK, candidates }], 'a new candidate list is a new question');

  // A new session (a new runner over the same Store) asks the dismissed question again.
  candidates = [701, 702];
  const again = createRunner({ store, client, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: SKILLS }), clock });
  await again.runOnce();
  assert.deepEqual(again.asks(A), [ASK]);
});

test('ask: an answer given while a run is in flight stays answered until a run that saw its fact', async () => {
  const { store, client, runner } = await setup([{ id: A, target: 1001, created: T0 - 3000 }], { ask: () => [ASK] });
  await runner.runOnce();
  assert.deepEqual(runner.asks(A), [ASK]);
  const track = client.track;
  const factsSeen: number[] = [];
  let release = (): void => undefined;
  const gate = new Promise<void>((r) => { release = r; });
  let entered = false;
  client.track = (p) => { entered = true; factsSeen.push((p as { facts?: unknown[] }).facts?.length ?? 0); return gate.then(() => track(p)); };
  const running = runner.runOnce();
  await settle();
  assert.ok(entered, 'the run has read the facts and waits on Track');
  await runner.answer(A, ASK.jobKey, 701);
  release();
  await running;
  client.track = track;
  // The run's own Track call is the first; the live plan of the card's finish, after it, reads the facts of its own time.
  assert.equal(factsSeen[0], 0, 'the run did not see the answer');
  assert.deepEqual(runner.asks(A), [], 'so the answer still hides the ask');
  await runner.runOnce();
  assert.equal(client.tracked.get('1001')!.facts?.length, 1);
  assert.deepEqual(runner.asks(A), [ASK], 'a run that saw the fact decides; this stub asks again');
  assert.equal(store.getFacts(A).length, 1);
});

test('ask: answerAsk writes one job_linked, refuses a malformed ask, and null writes nothing', async () => {
  const { store } = await setup([{ id: A, target: 1001, created: T0 - 3000 }]);
  assert.equal(await answerAsk(store, A, ASK, null, T0), null);
  assert.equal(store.getFacts(A).length, 0);
  await assert.rejects(answerAsk(store, A, { ...ASK, candidates: [] }, 701, T0), /not one of the candidates/);
  await assert.rejects(answerAsk(store, A, ASK, 1.5, T0), /not one of the candidates/);
  const f = await answerAsk(store, A, ASK, 702, T0 + 5);
  assert.deepEqual(store.getFacts(A), [f]);
  assert.deepEqual({ ...f, id: '' }, { id: '', at: new Date(T0 + 5).toISOString(), kind: 'job_linked', jobKey: ASK.jobKey, esiJobId: 702 });
});

test('step: markStep appends one step_done_manual or step_skipped for a known step key and refuses any other', async () => {
  const facts: Fact[] = [];
  const store = { appendFact: async (_id: string, f: Fact) => { facts.push(f); } } as unknown as Parameters<typeof markStep>[0];
  const known = ['haul:34:1:2', 'buy:36'];
  const done = await markStep(store, 'p', known, 'step_done_manual', 'buy:36', T0);
  const skip = await markStep(store, 'p', known, 'step_skipped', 'haul:34:1:2', T0);
  assert.deepEqual(facts.map((f) => [f.kind, f.step]), [['step_done_manual', 'buy:36'], ['step_skipped', 'haul:34:1:2']]);
  assert.equal(done.at, new Date(T0).toISOString());
  assert.notEqual(done.id, skip.id);
  await assert.rejects(() => markStep(store, 'p', known, 'step_done_manual', 'buy:99', T0), /not a step/);
  assert.equal(facts.length, 2, 'a refused key writes nothing');
});
