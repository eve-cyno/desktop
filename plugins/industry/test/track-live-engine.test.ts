// The live plan on the real engine. The Timeline draws its bars, so its bars must be the schedule Assist reports and
// a re-plan with no change plans, and accepting every proposal must plan to Assist's finishAll. The Timeline's finish date is
// the live plan's too (one finish date everywhere). It restores the coverage of the
// slot plan's engine tests (removed with slotplan.ts): a busy slot delays the first job until it frees, and a running linked
// input holds its consumers until the ESI job ends.
//
// The project is the oracle's Fermionic Track case (eve-cyno-data cmd/industry-wasm/testdata/requests.ndjson, track-fermionic), with an
// assignment unit per stage that names character 101: the engine counts slots only for a job that has a character (plan_assign.go). Its
// basis freezes decisions (runCaps), so the tests also hold that Assist and the re-plan send the same `frozen`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeStorage } from './fakes/storage.js';
import { stockRow } from './fakes/assets.js';
import { Store } from '../src/store/store.js';
import type { ProjectEntry, Revision } from '../src/store/schema.js';
import { inputsHash } from '../src/plan/canonical.js';
import type { Skills } from '../src/plan/skills.js';
import { busyUntil } from '../src/plan/slots.js';
import type { SlotCount } from '../src/plan/slots.js';
import type { JobRow } from '../src/assets/types.js';
import type { TrackLive } from '../src/track/input.js';
import { livePlan } from '../src/track/live.js';
import type { LivePlan } from '../src/track/live.js';
import { planReplan, previewReplan } from '../src/track/replan.js';
import { acceptAll } from '../src/track/accept.js';
import { proposals } from '../src/track/propose.js';
import type { Proposals } from '../src/track/propose.js';
import { timelineView } from '../src/ui/timeline.js';
import { atLeastText, shownMakespan } from '../src/track/result.js';

(globalThis as unknown as { document: unknown }).document = doc;

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_HELPER = join(HERE, '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Helper = any;
const helper = async (): Promise<Helper> => import(pathToFileURL(ENGINE_HELPER).href);

const ID = '01900000-0000-7000-8000-0000000000f4';
const CHAR = 101;
const STAGES = ['invention', 'pi', 'reactions', 'components', 'capital-components', 'hull-assembly'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type OracleJob = Omit<JobRow, 'holder'> & { holder: 'character' | 'corporation' };
interface Oracle {
  input: Record<string, unknown> & { skills: Skills };
  snapshots: { stock: Record<string, Record<string, number>> };
  jobs: OracleJob[];
  now: number;
  revision: { rev: number; createdAt: number; basis?: { claims: unknown[]; carried?: Record<string, number>; frozen: Record<string, unknown> } };
}

function oracle(h: Helper, id = 'track-fermionic'): Oracle {
  const line = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith(`{"id":"${id}"`))!;
  return (JSON.parse(line) as { params: Oracle }).params;
}

/** A running reaction job of character 101 that ends `endsIn` seconds after the oracle's now. */
function busyRow(o: Oracle, endsIn: number): JobRow {
  return {
    jobId: 990_001, activity: 11, blueprintTypeId: 1, productTypeId: 2, runs: 1, licensedRuns: null, status: 'active',
    startAt: o.now - 3_600_000, endAt: o.now + endsIn * 1000, facilityId: 60_003_760, placeId: 60_003_760, holder: 'char',
    ownerKey: String(CHAR), installedByCountedCharacter: true,
  };
}

/** The oracle's live sources plus character 101: `reactions` reaction slots, ten in the other pools, and `rows` of its own. */
function liveOf(o: Oracle, rows: JobRow[], reactions = 1): TrackLive {
  const stock = Object.entries(o.snapshots.stock).flatMap(([place, types]) => Object.entries(types).map(([type, q]) => stockRow(Number(type), Number(place), q)));
  const jobs: JobRow[] = [...o.jobs.map((j) => ({ ...j, holder: j.holder === 'corporation' ? 'corp' : 'char' } as JobRow)), ...rows];
  const slots = new Map<number, SlotCount>([[CHAR, { manufacturing: 10, science: 10, reactions }]]);
  const busy = new Map([[CHAR, busyUntil(rows, CHAR, o.now)]]);
  return { now: o.now, skills: o.input.skills, stock, stockAsOf: o.now, jobs, jobsAsOf: o.now, slots, busy, charSkills: new Map([[CHAR, o.input.skills]]) };
}

/** The oracle's revision, basis included, with every stage assigned to character 101. */
async function project(o: Oracle): Promise<{ store: Store; entry: ProjectEntry }> {
  const { skills: _skills, ...rest } = structuredClone(o.input);
  const input = { ...rest, assignmentUnit: Object.fromEntries(STAGES.map((s) => [s, { member: 'alpha', characterId: CHAR }])) };
  const b = o.revision.basis!;
  const basis = { claims: structuredClone(b.claims), carried: { ...(b.carried ?? {}) }, frozen: structuredClone(b.frozen) } as NonNullable<Revision['basis']>;
  const rev1: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: o.revision.createdAt, basis, sdeBuild: '3682781_20261110', engineVersion: '2.2.0',
    inputsHash: await inputsHash(input, basis), input,
  };
  const store = await Store.open(new FakeStorage(), { now: () => o.now });
  const entry: ProjectEntry = {
    id: ID, name: 'Fermionic', status: 'active', priority: 0, headRev: 1, createdAt: new Date(o.revision.createdAt).toISOString(),
    summary: { derived: true, asOf: new Date(o.revision.createdAt).toISOString(), stages: [], jobsTotal: 0 },
  };
  await store.createProject(entry, rev1);
  return { store, entry };
}

type PlanJob = { id: string; activity: number; start: number; end: number; characterId?: number };
const okLive = (r: unknown): LivePlan => {
  assert.ok(typeof r === 'object' && r !== null && !('error' in r), `livePlan: ${JSON.stringify(r)}`);
  return r as LivePlan;
};
const finishText = (els: HTMLElement[]): string => {
  const find = (e: El): El | undefined => (e.getAttribute('data-t') === 'finish-estimate' ? e : e.childNodes.map((c) => find(c as El)).find((x) => x !== undefined));
  return els.map((e) => find(e as unknown as El)).find((x) => x !== undefined)!.textContent;
};

test('K2.12 review: on the real engine, one busy reaction slot holds the first reaction of the live plan until it frees', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist: build packages/industry-wasm'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o);
  const { client: real } = await h.realClient();
  try {
    const FREE_AT = 7_200;
    const lp = okLive(await livePlan(store, real, entry, liveOf(o, [busyRow(o, FREE_AT)]), {}));
    assert.equal(lp.headRev, 1);
    assert.equal(lp.at, o.now);
    const reactions = (lp.plan.jobs as PlanJob[]).filter((j) => j.activity === 11 && j.characterId === CHAR);
    assert.ok(reactions.length > 1, 'character 101 runs the reactions (the Fermionic case carries its manufacturing jobs)');
    assert.equal(Math.min(...reactions.map((j) => j.start)), FREE_AT, 'the first reaction starts when the busy slot frees');
  } finally {
    real.dispose();
  }
});

test('K2.12 review: on the real engine, a running linked input holds its consumers; the live plan\'s finish is the Timeline\'s, Assist\'s and the re-plan\'s makespan, and accepting every proposal plans to finishAll', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist: build packages/industry-wasm'); return; }
  const o = oracle(h);
  assert.ok(Object.keys(o.revision.basis!.frozen).length > 0, 'the basis freezes decisions (Q12)');
  // The oracle's ready Oxygen Fuel Block job (7000000002, linked by Track to 4312:1:1) still runs for READY seconds. It ends on a whole
  // second: the engine's replanBase floors a running job's readyAt (eve-cyno-data track_drift.go readyIn: (EndAt-Now)/1000).
  const READY = 50_000;
  o.jobs = o.jobs.map((j) => (j.jobId === 7_000_000_002 ? { ...j, status: 'active', endAt: o.now + READY * 1000 } : j));
  const { store, entry } = await project(o);
  const { client: real } = await h.realClient();
  const planned: Array<Record<string, unknown>> = [];
  const tracks: unknown[] = [];
  const rc = {
    plan: async (p: Record<string, unknown>) => { const r = await real.plan(p) as Record<string, unknown>; planned.push(r); return r; },
    track: async (p: unknown) => { const r = await real.track(p); tracks.push(r); return r; }, recipe: () => Promise.reject(new Error('unused')), search: () => Promise.reject(new Error('unused')),
  };
  try {
    const live = liveOf(o, [], 10);
    const lp = okLive(await livePlan(store, rc, entry, live, {}));
    const jobs = lp.plan.jobs as PlanJob[];
    const consumers = jobs.filter((j) => ['16663:11:1', '17769:11:1', '17960:11:1'].includes(j.id));
    assert.equal(consumers.length, 3, 'the three reactions that consume the fuel blocks');
    for (const j of consumers) assert.ok(j.start >= READY, `${j.id} starts at ${j.start}, before the linked job ends at ${READY}`);
    const finish = lp.plan.makespan as number;
    assert.ok(finish > READY, `the finish ${finish} follows the running input`);

    // The Timeline draws the live plan's bars and prints its finish; only "at least" is Track's. The plan ends after the running job.
    const track = tracks.at(-1) as Record<string, unknown>;
    const shown = shownMakespan(track);
    assert.ok(shown !== null, 'the Track answer has a schedule');
    const end = new Date(o.now + finish * 1000);
    const els = timelineView({ result: track, live: { plan: lp.plan, at: lp.at }, nowMs: o.now });
    assert.equal(finishText(els), `Finish estimate ${atLeastText(shown.atLeast)}${MONTHS[end.getUTCMonth()]} ${end.getUTCDate()}`);

    // A re-plan with no change plans the same makespan.
    const re = await planReplan(store, rc, entry, { ok: true, value: live });
    assert.ok(re.ok, re.ok ? '' : re.message);
    assert.equal(planned.at(-1)!.makespan, finish, 'the re-plan\'s makespan is the live plan\'s');

    // Assist plans on the same input: its finish is the live plan's.
    await store.setSettings({ ...store.getSettings(), assist: true });
    const pr = await proposals(store, { track: (p) => real.track(p), plan: (p) => real.plan(p), assist: (p) => real.assist(p) }, entry, live, {},
      { characters: [{ characterId: CHAR, member: 'alpha' }] });
    assert.ok(pr !== null && !('error' in pr), JSON.stringify(pr));
    const p = pr as Proposals;
    assert.equal(p.finish, finish, 'Assist\'s finish is the live plan\'s');
    assert.ok(p.finishAll >= READY, 'every proposal accepted still waits for the running input');

    // Accepting every proposal re-plans on the same base with their pins: its makespan is Assist's finishAll.
    assert.ok(p.proposals.length > 0, 'Assist proposes on this case, so accept-all runs');
    const n = planned.length;
    const acc = await acceptAll(store, rc, entry, { ok: true, value: live }, {}, p.proposals.map((x) => x.pin));
    assert.ok(acc.ok, acc.ok ? '' : acc.message);
    assert.ok(planned.length > n, 'the accept planned');
    assert.equal(planned.at(-1)!.makespan, p.finishAll, 'accept-all plans to finishAll');
  } finally {
    real.dispose();
  }
});

test('IND-STEP0 T15c1 (M2): on the real engine, a lower Longest job gives the draft pass 1\'s jobs and its job-limit nodes, and the preview answers the same pass 1', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist: build packages/industry-wasm'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o);
  const { client: real } = await h.realClient();
  const rc = { plan: (p: unknown) => real.plan(p), track: (p: unknown) => real.track(p), recipe: () => Promise.reject(new Error('unused')), search: () => Promise.reject(new Error('unused')) };
  try {
    const live = liveOf(o, [], 10);
    const head = store.getRev(ID, 1)!;
    const re = await planReplan(store, rc, entry, { ok: true, value: live }, {}, { assume: { ...(head.assume ?? { fromSlots: true }), longestJobS: 604_800 } });
    assert.ok(re.ok, re.ok ? '' : re.message);
    assert.ok(Array.isArray(re.draft.pass1Jobs) && re.draft.pass1Jobs.length > 0, 'a changed cap carries pass 1\'s jobs');
    assert.ok(Array.isArray(re.draft.capJobs), 'the job-limit nodes are a list');
    const pv = await previewReplan(store, rc, entry, { ok: true, value: live });
    assert.ok(pv.ok, pv.ok ? '' : pv.message);
    assert.deepEqual(pv.pass1Jobs, re.draft.pass1Jobs, 'the preview\'s pass 1 is the re-plan\'s');
    assert.equal(store.getProjectIndex().find((e) => e.id === ID)!.headRev, 1, 'nothing written');
  } finally {
    real.dispose();
  }
});
