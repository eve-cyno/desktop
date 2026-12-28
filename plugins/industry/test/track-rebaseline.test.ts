// The re-baseline of a revision with no basis: a head revision with `basis: null` becomes the next revision, planned
// with `frozen: {}` on the fallback Track's replanBase (its stock, stock places and WIP), with the links written as
// facts first.
//
// The project with no basis is the oracle's own Fermionic case (eve-cyno-data cmd/industry-wasm/testdata/requests.ndjson, track-fermionic): its
// input, stock and two ESI rows, which the engine's basis_missing fallback links to 4247:1:1 (delivered) and 4312:1:1 (ready).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeStorage } from './fakes/storage.js';
import { stockRow } from './fakes/assets.js';
import { Store } from '../src/store/store.js';
import type { ProjectEntry, Revision } from '../src/store/schema.js';
import { inputsHash } from '../src/plan/canonical.js';
import type { Skills } from '../src/plan/skills.js';
import type { JobRow } from '../src/assets/types.js';
import { buildTrackInput } from '../src/track/input.js';
import type { TrackLive } from '../src/track/input.js';
import { livePlan } from '../src/track/live.js';
import { rebaseline } from '../src/track/rebaseline.js';
import { REPLAN_ENGINE_TOO_LARGE, REPLAN_PLAN_JOBS } from '../src/track/replan.js';
import { reprice } from '../src/project/reprice.js';
import { createUuid7 } from '../src/store/uuid7.js';
import type { RebaselineClient } from '../src/track/rebaseline.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_HELPER = join(HERE, '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Helper = any;
const helper = async (): Promise<Helper> => import(pathToFileURL(ENGINE_HELPER).href);

const ID = '01900000-0000-7000-8000-0000000000f1';
const CREATED = 1_800_000_000_000;

type OracleJob = Omit<JobRow, 'holder'> & { holder: 'character' | 'corporation' };
interface Oracle {
  input: Record<string, unknown> & { skills: Skills };
  snapshots: { stock: Record<string, Record<string, number>> };
  jobs: OracleJob[];
  now: number;
}

function oracle(h: Helper, id = 'track-fermionic'): Oracle {
  const line = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith(`{"id":"${id}"`))!;
  return (JSON.parse(line) as { params: Oracle }).params;
}

/** The live sources of the oracle case as the plugin reads them: Assets rows (holder `char`), the skills, the Assets times. */
function liveOf(o: Oracle, now = o.now): TrackLive {
  const stock = Object.entries(o.snapshots.stock).flatMap(([place, types]) =>
    Object.entries(types).map(([type, q]) => stockRow(Number(type), Number(place), q)));
  const jobs: JobRow[] = o.jobs.map((j) => ({ ...j, holder: j.holder === 'corporation' ? 'corp' : 'char' } as JobRow));
  return { now, skills: o.input.skills, stock, stockAsOf: now, jobs, jobsAsOf: now };
}

/** A project from before the basis: revision 1 with no basis, written by engine 2.0.0, and its index entry. */
async function m6Project(o: Oracle, storage = new FakeStorage(), extra: Partial<Revision> = {}): Promise<{ store: Store; entry: ProjectEntry; rev1: Revision; storage: FakeStorage }> {
  const { skills: _skills, ...input } = structuredClone(o.input);
  const rev1: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: CREATED, basis: null, sdeBuild: '3682781_20261110', engineVersion: '2.0.0',
    inputsHash: await inputsHash(input, null), input, ...extra,
  };
  const entry: ProjectEntry = {
    id: ID, name: 'Fermionic', status: 'active', priority: 0, headRev: 1, createdAt: new Date(CREATED).toISOString(),
    summary: { derived: true, asOf: new Date(CREATED).toISOString(), stages: [], jobsTotal: 0 },
  };
  const store = await Store.open(storage, { now: () => o.now });
  await store.createProject(entry, rev1);
  return { store, entry, rev1, storage };
}

/** A recording storage: every written value as the host stores it. */
function recording(s = new FakeStorage()): { s: FakeStorage; writes: string[] } {
  const writes: string[] = [];
  const set = s.set.bind(s);
  s.set = (p) => { writes.push(`${p.key}=${JSON.stringify(p.value)}`); return set(p); };
  return { s, writes };
}

type Job = { id: string };
type TrackOut = {
  plan: { jobs: Job[] }; jobs: { id: string; esiJobId?: number; state: string }[]; record: unknown[]; schedule: { makespan: number };
  drift: { node: string; basisRuns: number; liveRuns: number }[];
};

/** The real client behind a counter, by explicit forwarding (the client keeps private state). */
function counted(client: Helper): RebaselineClient & { ops: string[] } {
  const ops: string[] = [];
  return {
    ops,
    plan: (p: unknown) => { ops.push('Plan'); return client.plan(p); },
    track: (p: unknown) => { ops.push('Track'); return client.track(p); },
    recipe: (p: unknown) => { ops.push('Recipe'); return client.recipe(p); },
    search: (p: unknown) => { ops.push('Search'); return client.search(p); },
  };
}

const ASSUME = {
  longestJobS: 86_400, fromSlots: true, slotLimits: { '90000001': { manufacturing: 10 }, '90000002': { science: 2 } },
  invention: { science1: 4, science2: 4, encryption: 3, fromSkills: false },
};

test('rebaseline keeps assume on the new revision', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const o = oracle(h);
  const { store, entry } = await m6Project(o, new FakeStorage(), { assume: ASSUME } as Partial<Revision>);
  const { client: real } = await h.realClient();
  try {
    const r = await rebaseline(store, counted(real), entry, { ok: true, value: liveOf(o) });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(store.getRev(ID, 2)!.assume, ASSUME);
  } finally {
    real.dispose();
  }
});

test('rebaseline keeps a pause and a rename made while it plans', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const o = oracle(h);
  const { store, entry } = await m6Project(o, new FakeStorage());
  const { client: real } = await h.realClient();
  try {
    const c = counted(real);
    let once = true;
    const changing: RebaselineClient = { ...c, plan: async (p: unknown) => {
      if (once) { once = false; await store.putProjectIndex([{ ...entry, name: 'Renamed' }]); await store.setStatus(ID, 'paused'); }
      return c.plan(p as Record<string, unknown>);
    } };
    const r = await rebaseline(store, changing, entry, { ok: true, value: liveOf(o) });
    assert.ok(r.ok, JSON.stringify(r));
    const now = store.getProjectIndex()[0]!;
    assert.deepEqual([now.name, now.status, now.headRev], ['Renamed', 'paused', 2]);
  } finally {
    real.dispose();
  }
});

// A stored cap the plan cannot honour (past the 5,000 jobs a saved plan holds, or an engine too_large on a capped pass)
// is the re-plan's refusal; no revision and no fact is written. The page shows it as the project's run error (runner.ts writes `r.message`).
test('W2: rebaseline refuses a stored cap whose plan is refused: REPLAN_PLAN_JOBS, nothing written', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const o = oracle(h);
  const { store, entry } = await m6Project(o, new FakeStorage(), { assume: { longestJobS: 3_600, fromSlots: true } } as Partial<Revision>);
  const { client: real } = await h.realClient();
  try {
    const c = counted(real);
    // Pass 1 answers one more job of 6,000 runs of an hour: at the 1 hour cap its plan would need about 6,000 jobs.
    const refusing: RebaselineClient = {
      ...c,
      plan: async (p: unknown) => {
        const out = await real.plan(p) as { jobs: unknown[] };
        out.jobs = [...out.jobs, { id: '9999:1:0', typeId: 9999, activity: 1, runs: 6_000, seconds: 6_000 * 3_600 }];
        return out;
      },
    };
    const r = await rebaseline(store, refusing, entry, { ok: true, value: liveOf(o) });
    assert.deepEqual(r, { ok: false, state: 'failed', message: REPLAN_PLAN_JOBS });
    assert.equal(store.getRev(ID, 2), null, 'no revision 2');
    assert.equal(store.getProjectIndex().find((e) => e.id === ID)!.headRev, 1, 'the head stays');
    assert.equal(store.getFacts(ID).length, 0, 'no fact is written');
  } finally {
    real.dispose();
  }
});

// An engine too_large that reaches the catch is named like the re-plan's failed() names it, never with the client's raw text.
test('Fix W3: rebaseline names an engine too_large: REPLAN_ENGINE_TOO_LARGE, nothing written', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const o = oracle(h);
  const { store, entry } = await m6Project(o);
  const { client: real } = await h.realClient();
  try {
    const RAW = 'request larger than the client takes';
    const tooLarge: RebaselineClient = {
      ...counted(real),
      plan: async () => { throw Object.assign(new Error(RAW), { name: 'IndustryError', code: 'too_large' }); },
    };
    const r = await rebaseline(store, tooLarge, entry, { ok: true, value: liveOf(o) });
    assert.deepEqual(r, { ok: false, state: 'failed', message: REPLAN_ENGINE_TOO_LARGE });
    assert.equal(JSON.stringify(r).includes(RAW), false, 'no raw client text');
    assert.equal(store.getRev(ID, 2), null, 'no revision 2');
    assert.equal(store.getProjectIndex().find((e) => e.id === ID)!.headRev, 1, 'the head stays');
    assert.equal(store.getFacts(ID).length, 0, 'no fact is written');
  } finally {
    real.dispose();
  }
});

test('rebaseline: an M6 Fermionic project with two linked ESI rows becomes revision 2 with a basis; Track on it keeps the job ids', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const o = oracle(h);
  const { s, writes } = recording();
  const { store, entry, rev1 } = await m6Project(o, s);
  const live = liveOf(o);
  const { client: real } = await h.realClient();
  try {
    const client = counted(real);
    // What the fallback sees on revision 1: its job ids and its links.
    const before = await real.track(buildTrackInput(rev1, [], live)) as TrackOut;
    const linked = before.jobs.filter((j) => j.esiJobId !== undefined).map((j) => j.id).sort();
    assert.deepEqual(linked, ['4247:1:1', '4312:1:1']);

    writes.length = 0;
    const r = await rebaseline(store, client, entry, { ok: true, value: live });
    assert.ok(r.ok, `rebaseline: ${JSON.stringify(r)}`);
    assert.equal(r.rebased, true);
    assert.match(r.notice ?? '', /recomputed/);

    const rev2 = store.getRev(ID, 2);
    assert.ok(rev2 !== null, 'revision 2 is stored');
    assert.equal(rev2.baseRev, 1);
    const pins = await helper();
    assert.equal(rev2.engineVersion, pins.ENGINE_VERSION, 'the pinned engine (packages/industry-wasm ENGINE_VERSION)');
    assert.equal(rev2.sdeBuild, pins.SDE_BUILD);
    assert.ok(rev2.basis !== null && Object.keys(rev2.basis.frozen).length === 3, 'a basis with frozen decisions');
    assert.deepEqual(Object.keys(rev2.basis.carried).sort(), linked, 'the linked jobs are the carried WIP, under their revision 1 keys');
    assert.equal(rev2.input.frozen, undefined, 'the stored input never holds frozen');
    // The re-baseline drops the defaults' decisions and stores the engine's choices (all defaults here).
    const { decisions, ...kept } = rev2.input as Record<string, unknown>;
    assert.deepEqual(kept, rev1.input, 'the plan input does not change but its decisions');
    assert.ok(Object.keys(decisions as object).length > 0 && Object.values(decisions as Record<string, { decidedBy?: string }>).every((d) => d.decidedBy === 'default'),
      `the engine's choices are stored: ${JSON.stringify(decisions)}`);
    assert.equal(rev2.inputsHash, await inputsHash(rev2.input, rev2.basis));
    assert.equal(r.rev.rev, 2);
    const head = store.getProjectIndex().find((e) => e.id === ID)!;
    assert.equal(head.headRev, 2);

    // The fallback's records, written once, as one batch.
    const facts = store.getFacts(ID);
    const links = facts.filter((f) => f.kind === 'job_linked').map((f) => `${f.jobKey}=${f.esiJobId}`).sort();
    assert.deepEqual(links, ['4247:1:1=7000000001', '4312:1:1=7000000002']);
    assert.equal(facts.filter((f) => f.kind === 'delivered_seen').length, 1);
    assert.ok(facts.every((f) => f.at === new Date(o.now).toISOString()));
    assert.equal(writes.filter((w) => w.startsWith(`proj:${ID}:facts:`)).length, 1, 'one fact write');

    // Track on revision 2: the fallback's job ids, the links come from the facts, no new record. The delivered 4247:1:1's
    // units are in no read, so the fallback's drift plan makes them again (4247:1, 0 to 19 runs); revision 2 plans on that
    // replanBase, so it adds 4247:1:2 and no longer drifts.
    assert.deepEqual(before.drift, [{ node: '4247:1', basisRuns: 0, liveRuns: 19 }]);
    const after = await real.track(buildTrackInput(rev2, facts, live)) as TrackOut;
    const ids = after.plan.jobs.map((j) => j.id);
    assert.deepEqual(ids.filter((x) => x !== '4247:1:2'), before.plan.jobs.map((j) => j.id), 'the same job ids');
    assert.ok(ids.includes('4247:1:2'), 'the units in no read are made again');
    assert.deepEqual(after.drift, [], 'revision 2 is the plan of its read');
    assert.deepEqual(after.record, [], 'nothing left to record');

    // The summary: finishAt is now + the new plan's makespan (one finish date everywhere), the one the live plan of revision 2 gives; the jobs of revision 1 per stage, the delivered one done.
    const lp = await livePlan(store, real, entry, live, {});
    assert.ok(!('error' in lp), JSON.stringify(lp));
    assert.equal(lp.headRev, 2);
    assert.equal(head.summary.finishAt, new Date(o.now + (lp.plan as { makespan: number }).makespan * 1000).toISOString());
    assert.equal(head.summary.asOf, new Date(o.now).toISOString());
    assert.equal(head.summary.jobsTotal, before.plan.jobs.length + linked.length);
    assert.equal((head.summary.stages ?? []).reduce((n, st) => n + st.done, 0), 1);
    assert.ok((head.summary.stages ?? []).length > 0);

    // Privacy: no written byte carries a stock row, a job row or a skill level.
    for (const w of writes) {
      assert.doesNotMatch(w, /"skills"|"ownerKey"|"installedByCountedCharacter"|"status":"(delivered|ready)"|"startAt"|"endAt"|"jobId"|"flagClass"/, w.slice(0, 120));
    }

    // A second open does nothing: no engine call, no write.
    const ops = client.ops.length;
    writes.length = 0;
    const again = await rebaseline(store, client, store.getProjectIndex().find((e) => e.id === ID)!, { ok: true, value: live });
    assert.ok(again.ok);
    assert.equal(again.rebased, false);
    assert.equal(again.rev.rev, 2);
    assert.equal(client.ops.length, ops);
    assert.deepEqual(writes, []);
  } finally {
    real.dispose();
  }
});

test('rebaseline: revision 2 stores its own time while the floor stays the project\'s createdAt, so a job started after revision 1 and missing from the jobs read still links', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry, rev1 } = await m6Project(o);
  // The jobs read is five minutes old and lacks row 7000000002 (started at CREATED + 60 s), which the next read holds.
  const full = { ...liveOf(o), stockAsOf: o.now - 300_000, jobsAsOf: o.now - 300_000 };
  const partial: TrackLive = { ...full, jobs: (full.jobs ?? []).filter((j) => j.jobId === 7_000_000_001) };
  const { client: real } = await h.realClient();
  try {
    const r = await rebaseline(store, counted(real), entry, { ok: true, value: partial });
    assert.ok(r.ok && r.rebased, `rebaseline: ${JSON.stringify(r)}`);
    const rev2 = store.getRev(ID, 2)!;
    assert.equal(rev2.createdAt, o.now, 'the re-baseline stores its own time (K1.14, D1)');
    assert.ok(rev2.createdAt > rev1.createdAt);
    assert.deepEqual(store.getFacts(ID).filter((f) => f.kind === 'job_linked').map((f) => f.esiJobId), [7_000_000_001]);

    const after = await real.track(buildTrackInput(rev2, store.getFacts(ID), full, { projectCreatedAt: Date.parse(entry.createdAt) })) as TrackOut & { ask?: { candidates: number[] }[] };
    const recorded = (after.record as { kind: string; esiJobId?: number }[]).filter((x) => x.kind === 'job_linked').map((x) => x.esiJobId);
    const asked = (after.ask ?? []).flatMap((a) => a.candidates);
    assert.ok(recorded.includes(7_000_000_002) || asked.includes(7_000_000_002), `row 7000000002 links or asks: ${JSON.stringify({ recorded, asked })}`);
  } finally {
    real.dispose();
  }
});

test('rebaseline: a link on ordinal 2 of ten identical jobs: the link and ordinals 3..10 keep their ids, ordinal 1 comes back as 11', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  // The oracle's Ishtar case plans ten one-run 12005 jobs (12005:1:1..10) at the manufacturing structure; none has a row.
  const o = oracle(h, 'track-ishtar');
  const { store, entry, rev1 } = await m6Project(o);
  const row: JobRow = {
    jobId: 7_100_000_002, activity: 1, blueprintTypeId: 12006, productTypeId: 12005, runs: 1, licensedRuns: null, status: 'active',
    startAt: CREATED + 60_000, endAt: CREATED + 3_600_000, facilityId: 1_040_000_000_001,
    placeId: 1_040_000_000_001, holder: 'char', ownerKey: 'c1', installedByCountedCharacter: false,
  };
  const base = liveOf(o);
  const live: TrackLive = { ...base, jobs: [...(base.jobs ?? []), row] };
  // The user linked the row to the second job by hand while the project had no basis.
  const newId = createUuid7({ now: () => CREATED + 120_000 });
  await store.appendFacts(ID, [{ id: newId(), at: new Date(CREATED + 120_000).toISOString(), kind: 'job_linked', jobKey: '12005:1:2', esiJobId: row.jobId }]);
  const { client: real } = await h.realClient();
  try {
    const before = await real.track(buildTrackInput(rev1, store.getFacts(ID), live)) as TrackOut;
    assert.deepEqual(before.jobs.filter((j) => j.id.startsWith('12005:') && j.esiJobId !== undefined).map((j) => `${j.id}=${j.esiJobId}`), ['12005:1:2=7100000002']);

    const r = await rebaseline(store, counted(real), entry, { ok: true, value: live });
    assert.ok(r.ok && r.rebased, `rebaseline: ${JSON.stringify(r)}`);
    const rev2 = store.getRev(ID, 2)!;
    assert.ok(rev2.basis !== null);
    assert.ok(Object.keys(rev2.basis.carried).includes('12005:1:2'), 'the linked job is carried under its revision 1 key');

    const after = await real.track(buildTrackInput(rev2, store.getFacts(ID), live)) as TrackOut;
    // Pinned (review 2026-12-05, accepted): with the link off the lowest ordinal, the revision plan numbers its nine open 12005 jobs
    // past the carried key, so the fallback's 12005:1:1 comes back as 12005:1:11; ordinals 3..10 and every other node keep their ids.
    const of12005 = (ids: string[]): string[] => ids.filter((id) => id.startsWith('12005:'));
    const others = (ids: string[]): string[] => ids.filter((id) => !id.startsWith('12005:'));
    const ord = (ns: number[]): string[] => ns.map((n) => `12005:1:${n}`);
    assert.deepEqual(of12005(before.plan.jobs.map((j) => j.id)), ord([1, 3, 4, 5, 6, 7, 8, 9, 10]), 'the fallback ids');
    assert.deepEqual(of12005(after.plan.jobs.map((j) => j.id)), ord([3, 4, 5, 6, 7, 8, 9, 10, 11]), 'the revision 2 ids');
    // The delivered 626:1:1's units are in no read, so the replanBase drift plan makes them again as 626:1:2 (626:1, 0 to 9).
    assert.deepEqual(before.drift.find((d) => d.node === '626:1'), { node: '626:1', basisRuns: 0, liveRuns: 9 });
    assert.deepEqual(others(after.plan.jobs.map((j) => j.id)).filter((x) => x !== '626:1:2'), others(before.plan.jobs.map((j) => j.id)),
      'the other nodes keep their ids');
    assert.ok(after.plan.jobs.some((j) => j.id === '626:1:2'));
    // With a basis the engine's job list is Plan.Jobs (track.go TrackResult.Jobs): the carried, linked job is WIP, not a listed job.
    assert.deepEqual(of12005(after.jobs.map((j) => j.id)), ord([3, 4, 5, 6, 7, 8, 9, 10, 11]));
    assert.deepEqual(store.getFacts(ID).filter((f) => f.kind === 'job_linked').map((f) => `${f.jobKey}=${f.esiJobId}`).filter((x) => x.startsWith('12005:')),
      ['12005:1:2=7100000002'], 'the hand link stays a fact');
    assert.deepEqual(after.record, [], 'nothing left to record');
  } finally {
    real.dispose();
  }
});

test('R6 B rebaseline: a fallback Track whose finishUnknownBy is not empty stores the card with finishAtLeast', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await m6Project(o);
  const { client: real } = await h.realClient();
  try {
    const client = counted(real);
    const track = client.track;
    client.track = (p: unknown) => (track(p) as Promise<Record<string, unknown>>).then((r) => ({ ...r, schedule: { ...(r.schedule as object), finishUnknownBy: ['4312:1:1'] } }));
    const r = await rebaseline(store, client, entry, { ok: true, value: liveOf(o) });
    assert.ok(r.ok && r.rebased, `rebaseline: ${JSON.stringify(r)}`);
    const s = store.getProjectIndex().find((e) => e.id === ID)!.summary;
    assert.equal(typeof s.finishAt, 'string');
    assert.equal(s.finishAtLeast, true);
  } finally {
    real.dispose();
  }
});

test('rebaseline: with no Assets nothing is written and the state is not-official', async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { s, writes } = recording();
  const { store, entry } = await m6Project(o, s);
  writes.length = 0;
  const ops: string[] = [];
  const client: RebaselineClient = {
    plan: () => { ops.push('Plan'); return Promise.resolve({}); }, track: () => { ops.push('Track'); return Promise.resolve({}); },
    recipe: () => Promise.resolve({}), search: () => Promise.resolve([]),
  };
  const r = await rebaseline(store, client, entry, { ok: false, state: 'not-official', message: 'Assets answers built-in plugins only' });
  assert.deepEqual(r, { ok: false, state: 'not-official', message: 'Assets answers built-in plugins only' });
  assert.deepEqual(ops, []);
  assert.deepEqual(writes, []);
  assert.equal(store.getRev(ID, 2), null);
  assert.equal(store.getFacts(ID).length, 0);
});

test('rebaseline: two opens at once re-baseline once', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await m6Project(o);
  const live = liveOf(o);
  const { client: real } = await h.realClient();
  try {
    const client = counted(real);
    const [a, b] = await Promise.all([
      rebaseline(store, client, entry, { ok: true, value: live }),
      rebaseline(store, client, entry, { ok: true, value: live }),
    ]);
    assert.ok(a.ok && b.ok);
    assert.equal(a.rev.rev, 2);
    assert.equal(b.rev.rev, 2);
    assert.equal(store.getFacts(ID).filter((f) => f.kind === 'job_linked').length, 2, 'the links are written once');
    assert.equal(client.ops.filter((op) => op === 'Track').length, 1);
  } finally {
    real.dispose();
  }
});

test('reprice on a real engine: a re-baselined project re-prices to revision 3 and Track keeps its job ids, links and records', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await m6Project(o);
  const live = liveOf(o);
  const { client: real } = await h.realClient();
  try {
    const client = counted(real);
    const r = await rebaseline(store, client, entry, { ok: true, value: live });
    assert.ok(r.ok && r.rebased, `rebaseline: ${JSON.stringify(r)}`);
    const rev2 = store.getRev(ID, 2)!;
    const facts2 = store.getFacts(ID);
    const before = await real.track(buildTrackInput(rev2, facts2, live)) as TrackOut;

    const head = store.getProjectIndex().find((e) => e.id === ID)!;
    const rp = await reprice(store, client, head, { ok: true, value: live }, { v: 1, side: 'buy', hub: 'jita' });
    assert.ok(rp.ok, `reprice: ${JSON.stringify(rp)}`);
    const rev3 = store.getRev(ID, 3)!;
    assert.equal(rev3.baseRev, 2);
    assert.equal(JSON.stringify(rev3.input.priceBasis), JSON.stringify({ v: 1, side: 'buy', hub: 'jita' }));
    assert.equal(JSON.stringify(rev3.basis), JSON.stringify(rev2.basis), 'the basis is copied as written');
    assert.equal(JSON.stringify(store.getFacts(ID)), JSON.stringify(facts2), 'no fact is written by a re-price');

    const after = await real.track(buildTrackInput(rev3, store.getFacts(ID), live)) as TrackOut;
    assert.equal(JSON.stringify(after.plan.jobs.map((j) => j.id)), JSON.stringify(before.plan.jobs.map((j) => j.id)), 'the same job ids, in the same order');
    assert.equal(JSON.stringify(after.jobs.map((j) => [j.id, j.esiJobId, j.state])), JSON.stringify(before.jobs.map((j) => [j.id, j.esiJobId, j.state])), 'the same links and states');
    assert.equal(JSON.stringify(after.drift), JSON.stringify(before.drift));
    assert.equal(JSON.stringify(after.record), JSON.stringify(before.record), 'Track records nothing new');
    assert.equal(after.schedule.makespan, before.schedule.makespan);
  } finally {
    real.dispose();
  }
});
