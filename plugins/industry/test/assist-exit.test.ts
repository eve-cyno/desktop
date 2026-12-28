// Assist on a tracked project over the real engine (engine pin f94e7f3).
// The project is the oracle's Fermionic Track case (track-fermionic) with two characters, 101 and 102. proposals() asks Assist on the
// re-plan base; acceptOne and acceptAll write one revision each, and the Plan answer of that revision carries the accepted pins'
// characters; accept all finishes at the Assist answer's finishAll. A stored pin whose job cannot start at its startAfter keeps
// its assist_pin_delayed warning; a unit no offered character can run is listed unplaced with its reasons; the stored pins are rebased to
// the read's now. Skipped without the engine dist (build packages/industry-wasm).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { FakeAssets, bareJob, stockRow } from './fakes/assets.js';
import { engineHelper, jobRows, oracle, oracleAssets, oracleProject } from './fakes/oracle.js';
import type { Helper, Oracle } from './fakes/oracle.js';
import type { AssistCharacter, AssistResult } from '../src/plan/assist.js';
import { ASSIST_SOURCE } from '../src/plan/assist.js';
import { busyUntil } from '../src/plan/slots.js';
import type { SlotCount } from '../src/plan/slots.js';
import type { JobRow } from '../src/assets/types.js';
import { Store } from '../src/store/store.js';
import { fakeTimer, SKILLS, T0, A, project } from './fakes/runner.js';
import { createAssetsSource } from '../src/assets/client.js';

import { createTrackSession } from '../src/track/session.js';
import type { TrackLive } from '../src/track/input.js';
import { acceptAll, acceptOne } from '../src/track/accept.js';
import type { ReplanClient } from '../src/track/replan.js';
import { proposals } from '../src/track/propose.js';
import { acceptInto, draftAssist } from '../src/ui/wizard-assist.js';
import { createFromDraft } from '../src/project/create.js';
import type { Proposals, ProposalsClient } from '../src/track/propose.js';

const ID = '01900000-0000-7000-8000-0000000000f8';
const CHARS: AssistCharacter[] = [{ characterId: 101, member: 'alpha' }, { characterId: 102, member: 'beta' }];

type PlanJob = { id: string; node?: string; activity: number; start: number; end: number; characterId?: number };
type PlanAnswer = { jobs: PlanJob[]; makespan: number };

/** The case's live sources at `now`, with `slots` per character and `rows` of their own. */
function liveOf(o: Oracle, slots: Map<number, SlotCount>, rows: JobRow[] = [], now = o.now): TrackLive {
  const stock = Object.entries(o.snapshots.stock).flatMap(([place, types]) => Object.entries(types).map(([type, q]) => stockRow(Number(type), Number(place), q)));
  const jobs = [...jobRows(o), ...rows];
  const busy = new Map([...slots.keys()].map((c) => [c, busyUntil(rows, c, now)]));
  const charSkills = new Map([...slots.keys()].map((c) => [c, o.input.skills]));
  return { now, skills: o.input.skills, stock, stockAsOf: o.stockAsOf, jobs, jobsAsOf: now, slots, busy, charSkills };
}
const BOTH = new Map<number, SlotCount>([[101, { manufacturing: 10, science: 10, reactions: 10 }], [102, { manufacturing: 10, science: 10, reactions: 10 }]]);

/** The real client, recording each Assist params and each Plan answer. */
async function engine(h: Helper) {
  const { client: real } = await h.realClient();
  const assists: Array<Record<string, unknown>> = [];
  const answers: AssistResult[] = [];
  const plans: PlanAnswer[] = [];
  const client: ReplanClient & ProposalsClient = {
    plan: async (p) => { const r = await real.plan(p); plans.push(r as PlanAnswer); return r; },
    track: (p) => real.track(p),
    assist: async (p) => {
      assists.push(structuredClone(p) as Record<string, unknown>);
      const r = await real.assist(p);
      answers.push(r as AssistResult);
      return r;
    },
    recipe: (p) => real.recipe(p),
    search: (p) => real.search(p),
  };
  return { client, assists, answers, plans, dispose: () => real.dispose() };
}

async function setup(o: Oracle, input?: Record<string, unknown>): Promise<Store> {
  const store = await Store.open(new FakeStorage(), { now: () => o.now });
  const { skills: _skills, ...stored } = structuredClone(o.input);
  await oracleProject(store, o, ID, {}, input === undefined ? undefined : { ...stored, ...input });
  await store.setSettings({ ...store.getSettings(), assist: true });
  return store;
}

const ok = (r: unknown): Proposals => {
  assert.ok(r !== null && typeof r === 'object' && !('error' in r), `proposals: ${JSON.stringify(r)}`);
  return r as Proposals;
};

/** The plan jobs a pin target names: a job id, or every job of a node key. */
const jobsOf = (plan: PlanAnswer, target: string): PlanJob[] =>
  plan.jobs.filter((j) => j.id === target || j.id.startsWith(`${target}:`));
const placeable = (target: string): boolean => /^\d+:\d+(:\d+)?$/.test(target);

async function real(t: { skip: (m: string) => void }): Promise<{ h: Helper; o: Oracle } | null> {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip('no engine dist: build packages/industry-wasm'); return null; }
  return { h, o: oracle(h, 'track-fermionic') };
}

test('exit (T3.2): accept one writes one revision whose plan runs the accepted pin on its character; assignmentUnit is untouched', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    const store = await setup(o);
    const live = liveOf(o, BOTH);
    const p = ok(await proposals(store, e.client, { id: ID }, live, {}, { characters: CHARS }));
    assert.equal(p.source, ASSIST_SOURCE);
    const one = p.proposals.find((x) => placeable(x.pin.target));
    assert.ok(one !== undefined, `a proposal of a job or node: ${JSON.stringify(p.proposals.map((x) => x.pin))}`);
    const before = store.getRev(ID, 1)!;
    const r = await acceptOne(store, e.client, { id: ID }, { ok: true, value: live }, {}, one.pin);
    assert.ok(r.ok, r.ok ? '' : r.message);
    assert.equal(store.getProjectIndex().find((x) => x.id === ID)!.headRev, 2);
    const rev = store.getRev(ID, 2)!;
    assert.deepEqual((rev.input.assistPins as unknown[]).at(-1), one.pin);
    assert.deepEqual(rev.input.assignmentUnit, before.input.assignmentUnit, 'accept never writes assignmentUnit');
    const jobs = jobsOf(e.plans.at(-1)!, one.pin.target);
    assert.ok(jobs.length > 0, `the plan has the jobs of ${one.pin.target}`);
    for (const j of jobs) assert.equal(j.characterId, one.pin.characterId, `${j.id} runs on the accepted character`);
  } finally {
    e.dispose();
  }
});

test('exit (Q12): accept all writes one revision whose plan finishes at the Assist answer\'s finishAll', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    const store = await setup(o);
    const live = liveOf(o, BOTH);
    const p = ok(await proposals(store, e.client, { id: ID }, live, {}, { characters: CHARS }));
    assert.ok(p.proposals.length > 1, `several proposals: ${p.proposals.length}`);
    const r = await acceptAll(store, e.client, { id: ID }, { ok: true, value: live }, {}, p.proposals.map((x) => x.pin));
    assert.ok(r.ok, r.ok ? '' : r.message);
    assert.equal(store.getProjectIndex().find((x) => x.id === ID)!.headRev, 2, 'one revision for every pin');
    assert.equal(store.getRev(ID, 3), null);
    assert.equal(e.plans.at(-1)!.makespan, p.finishAll, 'the accepted plan finishes at finishAll');
    const pins = p.proposals.map((x) => x.pin);
    assert.deepEqual(store.getRev(ID, 2)!.input.assistPins, pins, 'every pin, in the answer\'s order');
    const plan = e.plans.at(-1)!;
    // A later pin of a job wins over its node's pin, so a node's jobs are checked only where no job pin names them.
    const jobPins = new Map(pins.filter((x) => x.target.split(':').length === 3).map((x) => [x.target, x.characterId]));
    for (const pin of pins.filter((x) => placeable(x.target))) {
      for (const j of jobsOf(plan, pin.target)) assert.equal(j.characterId, jobPins.get(j.id) ?? pin.characterId, `${j.id} runs on its accepted character`);
    }
  } finally {
    e.dispose();
  }
});

test('exit (Q12): with a character whose skills differ from the pool\'s, accept all on a head with no pins still finishes at finishAll', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    const store = await setup(o);
    // 102 has one Reactions level less than the pool's best (101): its reactions take longer, which only snapshots.skills tells the engine.
    const slow = { ...structuredClone(o.input.skills), reactions: Math.max(0, o.input.skills.reactions - 1) };
    const slots = new Map<number, SlotCount>([[101, { manufacturing: 1, science: 1, reactions: 1 }], [102, { manufacturing: 10, science: 10, reactions: 10 }]]);
    const base = liveOf(o, slots);
    const live: TrackLive = { ...base, charSkills: new Map([[101, o.input.skills], [102, slow]]) };
    const p = ok(await proposals(store, e.client, { id: ID }, live, {}, { characters: CHARS }));
    assert.ok(p.proposals.some((x) => x.pin.characterId === 102), `102 gets work: ${JSON.stringify(p.proposals.map((x) => x.pin))}`);
    const r = await acceptAll(store, e.client, { id: ID }, { ok: true, value: live }, {}, p.proposals.map((x) => x.pin));
    assert.ok(r.ok, r.ok ? '' : r.message);
    assert.equal(e.plans.at(-1)!.makespan, p.finishAll, 'the accepted plan reads each character\'s own skills');
  } finally {
    e.dispose();
  }
});

test('K2.12 (I1): after the stock moved, Assist plans on the engine base accept re-plans on, so accept all still finishes at finishAll', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    const store = await setup(o);
    const base = liveOf(o, BOTH);
    // The head's stock at place ...001 moved to a place the input never read; the engine base drops it, as the read stock does.
    const MOVED = 1_040_000_000_003;
    const stock = (base.stock ?? []).map((r) => (r.placeId === 1_040_000_000_001 ? { ...r, placeId: MOVED } : r));
    // The fuel block job still runs, ending mid-second: the engine base's readyAt rounds it down (track_drift.go readyIn).
    const jobs = (base.jobs ?? []).map((j) => (j.jobId === 7_000_000_002 ? { ...j, status: 'active' as const, endAt: o.now + 100_500 } : j));
    const live: TrackLive = { ...base, stock, jobs };
    const p = ok(await proposals(store, e.client, { id: ID }, live, {}, { characters: CHARS }));
    const r = await acceptAll(store, e.client, { id: ID }, { ok: true, value: live }, {}, p.proposals.map((x) => x.pin));
    assert.ok(r.ok, r.ok ? '' : r.message);
    assert.equal(e.plans.at(-1)!.makespan, p.finishAll, 'the accepted plan finishes at finishAll: Assist planned on the same base');
  } finally {
    e.dispose();
  }
});

test('exit (D8): a stored pin is rebased to the read\'s now; a later accept rebases it again and its job waits for it', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    const NODE = '16663:11';
    // Stored at the revision's createdAt, 600 s before the case's now.
    const store = await setup(o, { assistPins: [{ target: NODE, characterId: 102, startAfter: 5_000 }] });
    ok(await proposals(store, e.client, { id: ID }, liveOf(o, BOTH), {}, { characters: CHARS }));
    const sent = (e.assists[0]!.input as Record<string, unknown>).assistPins;
    assert.deepEqual(sent, [{ target: NODE, characterId: 102, startAfter: 4_400 }], 'rebased by the 600 s since the revision');
    const STEP = 1_000_000;
    const later = liveOf(o, BOTH, [], o.now + STEP);
    const r = await acceptOne(store, e.client, { id: ID }, { ok: true, value: later }, {}, { target: '17769:11', characterId: 101 });
    assert.ok(r.ok, r.ok ? '' : r.message);
    const pins = store.getRev(ID, 2)!.input.assistPins as Array<Record<string, unknown>>;
    assert.deepEqual(pins[0], { target: NODE, characterId: 102, startAfter: 5_000 - 600 - STEP / 1000 }, 'rebased to the accept\'s now');
    const jobs = jobsOf(e.plans.at(-1)!, NODE);
    assert.ok(jobs.length > 0);
    for (const j of jobs) {
      assert.equal(j.characterId, 102);
      assert.ok(j.start >= 5_000 - 600 - STEP / 1000, `${j.id} starts at ${j.start}, before its pin's startAfter`);
    }
  } finally {
    e.dispose();
  }
});

test('exit (T3.3): a stored pin the proposals delay keeps assist_pin_delayed beside its proposal or its node', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    // 17769:11 pinned to 101 from 1 s after the case's now; one reaction slot each. The proposals give 101 other reactions that take
    // the slot the pinned job had in the base plan, so it starts later than its inputs and its startAfter.
    const NODE = '17769:11';
    const store = await setup(o, { assistPins: [{ target: NODE, characterId: 101, startAfter: 601 }] });
    const slots = new Map<number, SlotCount>([[101, { manufacturing: 1, science: 1, reactions: 1 }], [102, { manufacturing: 1, science: 1, reactions: 1 }]]);
    const p = ok(await proposals(store, e.client, { id: ID }, liveOf(o, slots), {}, { characters: CHARS }));
    const raw = e.answers.at(-1)!.warnings.filter((w) => w.code === 'assist_pin_delayed');
    assert.ok(raw.length > 0, `the engine warns: ${JSON.stringify(e.answers.at(-1)!.warnings)}`);
    const beside = p.proposals.filter((x) => x.warnings.length > 0);
    const apart = p.warnings.filter((w) => w.code === 'assist_pin_delayed');
    const both = apart.filter((w) => w.jobId !== undefined && p.proposals.some((x) => x.pin.target === w.node && x.pin.target !== w.jobId)).length;
    assert.equal(beside.reduce((n, x) => n + x.warnings.length, 0) + apart.length - both, raw.length, 'each delayed pin is shown once, a job pin under its node proposal also by job');
    for (const w of apart) assert.ok(w.node !== undefined || w.jobId !== undefined, 'a warning apart from a proposal names its node or job');
    for (const x of beside) assert.ok(raw.some((w) => w.jobId === x.pin.target || w.node === x.pin.target), 'kept with the proposal of its target');
  } finally {
    e.dispose();
  }
});

test('exit (T3.3): a unit no offered character can run is listed unplaced, with its reasons as sentences', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    const store = await setup(o);
    const slots = new Map<number, SlotCount>([[102, { manufacturing: 10, science: 10, reactions: 0 }]]);
    const p = ok(await proposals(store, e.client, { id: ID }, liveOf(o, slots), {}, { characters: [CHARS[1]!] }));
    assert.ok(p.unplaced.length > 0, `unplaced: ${JSON.stringify(e.answers.at(-1))}`.slice(0, 2000));
    for (const u of p.unplaced) {
      assert.ok(u.reasons.length > 0, `${u.target} says why`);
      for (const s of u.reasons) assert.ok(!/^[a-z_]+$/.test(s), `a sentence, not a code: ${s}`);
    }
  } finally {
    e.dispose();
  }
});

// ---- the recording-storage test ----

/** A fake storage that also keeps every value written, so a test reads what the plugin stored, not only which keys. */
class RecStorage extends FakeStorage {
  readonly sets: Array<{ key: string; value: unknown }> = [];
  override set(params: { key: string; value: unknown }): Promise<true> {
    this.sets.push({ key: params.key, value: structuredClone(params.value) });
    return super.set(params);
  }
}

/** Every [path, value] below a root; paths are dotted, array indices included. */
function* walk(v: unknown, path = ''): Generator<[string, unknown]> {
  yield [path, v];
  if (Array.isArray(v)) for (let i = 0; i < v.length; i++) yield* walk(v[i], `${path}[${i}]`);
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) yield* walk(x, path === '' ? k : `${path}.${k}`);
}

const SKILL_KEYS = ['industry', 'advancedIndustry', 'reactions', 'science', 'research', 'metallurgy'];
const JOB_ROW_KEYS = ['jobId', 'endAt', 'startAt', 'installedByCountedCharacter', 'ownerKey'];
const FORBIDDEN_KEYS = new Set(['skills', 'charSkills', 'busy', 'busyUntil', 'slots', 'jobs', 'jobRows', 'proposals', 'unplaced', 'finishAll', 'characters']);
const KEY_SET = /^(meta|settings|proj:index|wizard:draft|fac:[0-9a-f-]+|proj:[0-9a-f-]+:(rev|facts):\d+)$/;

test('exit (T3.6): after a full Assist run the storage holds no skill, job row, proposal or character id beyond the pins', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    const storage = new RecStorage();
    const store = await Store.open(storage, { now: () => o.now });
    const { skills: _skills, ...stored } = structuredClone(o.input);
    await oracleProject(store, o, ID, {}, stored);
    await store.setSettings({ ...store.getSettings(), assist: true });
    // The session runs the runner (facts and claims from the live job rows and skills), proposes and accepts, as the Jobs page does.
    const fake = oracleAssets(o);
    const slots = BOTH;
    const session = createTrackSession({
      store, client: e.client, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: o.input.skills, slots }),
      clock: { now: () => o.now }, timer: fakeTimer(), api: { notifications: { show: () => Promise.resolve({ id: '1' }) } } as never,
      assist: e.client, characters: () => CHARS,
    });
    await session.runner.runOnce();
    const p = ok(await session.proposals(ID) ?? null);
    const one = p.proposals.find((x) => placeable(x.pin.target));
    assert.ok(one !== undefined);
    const r1 = await session.accept(ID, p.key, [one.pin]);
    assert.ok(r1.ok, r1.ok ? '' : r1.message);
    await session.runner.runOnce();
    const p2 = ok(await session.proposals(ID) ?? null); // re-proposed on the new head
    assert.ok(p2.proposals.length > 0);
    const r2 = await session.accept(ID, p2.key, p2.proposals.map((x) => x.pin));
    assert.ok(r2.ok, r2.ok ? '' : r2.message);
    await session.runner.runOnce();
    assert.ok(e.assists.length >= 2, 'Assist ran');

    // Every write: the key set is the expected one.
    for (const w of storage.sets) assert.match(w.key, KEY_SET, `unexpected storage key ${w.key}`);
    const written = new Set(storage.sets.map((w) => w.key));
    for (const k of ['meta', 'settings', 'proj:index', `proj:${ID}:rev:1`, `proj:${ID}:rev:2`, `proj:${ID}:rev:3`]) assert.ok(written.has(k), `${k} written`);
    assert.ok([...written].some((k) => new RegExp(`^proj:${ID}:facts:\\d+$`).test(k)), 'the run wrote facts, so the scan below reads them');
    assert.deepEqual(storage.ownKeys().filter((k) => !KEY_SET.test(k)), [], 'no other key stays');

    // Every written value and every stored value.
    const all = [...storage.sets.map((w) => ({ key: w.key, value: w.value })), ...storage.ownKeys().map((k) => ({ key: k, value: storage.peek(k) }))];
    for (const { key, value } of all) {
      for (const [path, v] of walk(value)) {
        const where = `${key} ${path}`;
        const last = path.split('.').at(-1)!.replace(/\[\d+\]$/, '');
        assert.ok(!FORBIDDEN_KEYS.has(last), `forbidden field at ${where}`);
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
          const ks = Object.keys(v);
          // The one allowed path: a revision's input carries the build option `reactions` (never a skill level, which is a number).
          const optionAt = /^proj:[0-9a-f-]+:rev:\d+ input$/.test(where);
          const hits = ks.filter((k) => SKILL_KEYS.includes(k) && !(optionAt && k === 'reactions' && typeof (v as Record<string, unknown>)[k] !== 'number'));
          assert.deepEqual(hits, [], `a skills key (a whole or partial skills map) at ${where}`);
          assert.ok(JOB_ROW_KEYS.filter((k) => ks.includes(k)).length < 3, `a job row at ${where}`);
        }
        // A character id (101, 102) may only sit in a pin's characterId.
        if ((v === 101 || v === 102) && !/assistPins\[\d+\]\.characterId$/.test(path)) assert.fail(`character id ${String(v)} at ${where}`);
        if (typeof v === 'string' && /\b10[12]\b/.test(v) && !/^proj:/.test(v)) assert.fail(`character id in text at ${where}: ${v}`);
      }
      // A pin holds exactly target, characterId, startAfter.
      const pins = (value as { input?: { assistPins?: unknown[] } } | null)?.input?.assistPins ?? [];
      for (const pin of pins) assert.ok(Object.keys(pin as object).every((k) => ['target', 'characterId', 'startAfter'].includes(k)), `${key}: a pin holds only target, characterId, startAfter`);
    }
    assert.ok((store.getRev(ID, 3)!.input.assistPins as unknown[]).length > 0, 'the pins are stored');
  } finally {
    e.dispose();
  }
});

test('exit (T3.6): with Settings.assist off a stored project, a listener and a full run make no Assist call and write what a run without Assist writes', async () => {
  // Two identical runs of one stored project: one with the Assist client wired in, one without it. The first has Settings.assist off and a
  // proposals listener; its writes must equal the second's (the run's own writes), call for call, so Assist adds nothing.
  async function run(withAssist: boolean, assistOn = false) {
    const storage = new RecStorage();
    const store = await Store.open(storage, { now: () => T0 });
    await project(store, { id: A, created: T0, revCreated: T0, carried: { '1000:1:1': 1 }, input: { assistPins: [{ target: '1000:1', characterId: 101, startAfter: 100 }] } });
    await store.setSettings({ ...store.getSettings(), assist: assistOn });
    let assistCalls = 0;
    const client = {
      plan: () => Promise.resolve({ engineVersion: '2.2.0', sdeBuild: 'x', frozen: {}, stockTaken: [], carried: {}, nodes: [], jobs: [], makespan: 10 }),
      track: (q: { revision: { basis?: { claims?: unknown[] } } }) => Promise.resolve({ claimsOpen: q.revision.basis?.claims ?? [], plan: { nodes: [], jobs: [{ id: '1000:1:1', typeId: 1000, activity: 1 }] }, jobs: [], record: [], ask: [], warnings: [], drift: [], replanBase: { stock: {}, stockPlaces: [], wip: {}, rows: {}, facts: [] }, schedule: { makespan: 0 } }),
      recipe: () => Promise.reject(new Error('unused')), search: () => Promise.reject(new Error('unused')),
      assist: () => { assistCalls++; return Promise.reject(new Error('Assist must not run')); },
    };
    const fake = new FakeAssets();
    fake.asOf = T0;
    fake.jobs = [bareJob(7, { ownerKey: '101', status: 'active', startAt: T0 - 1000, endAt: T0 + 60_000 })];
    const session = createTrackSession({
      store, client: client as never, assets: createAssetsSource({ call: fake.call }),
      live: () => Promise.resolve({ skills: SKILLS, slots: new Map([[101, { manufacturing: 1, science: 1, reactions: 0 }]]) }),
      clock: { now: () => T0 }, timer: fakeTimer(), api: { notifications: { show: () => Promise.resolve({ id: '1' }) } } as never,
      ...(withAssist ? { assist: client as never, characters: () => CHARS } : {}),
    });
    const heard: unknown[] = [];
    const off = session.onProposals((id, r) => heard.push([id, r]));
    await session.runner.runOnce();
    const asked = await session.proposals(A);
    off();
    return { writes: storage.sets.map((w) => `${w.key} ${JSON.stringify(w.value)}`), assistCalls, heard, asked, storage };
  }
  const without = await run(false);
  const off = await run(true);
  assert.ok(without.writes.length > 0, 'the run writes something, so the comparison is not empty');
  assert.equal(off.assistCalls, 0);
  assert.equal(off.heard.length, 0, 'the listener hears no proposals');
  assert.ok(off.asked === null || off.asked === undefined);
  assert.deepEqual(off.writes, without.writes, 'no write beyond the run\'s own');
  // The control: the same wiring with Assist on does call it (and the rig is not blind).
  const on = await run(true, true);
  assert.ok(on.assistCalls > 0, 'Assist runs when it is on');
});

test('exit (T3.5): the wizard\'s Accept all on a draft stores revision 1 with the pins, finishing at finishAll, and stores no skill or job row', { timeout: 900_000 }, async (t) => {
  const r0 = await real(t);
  if (r0 === null) return;
  const { h, o } = r0;
  const e = await engine(h);
  try {
    const storage = new RecStorage();
    const store = await Store.open(storage, { now: () => o.now });
    await store.setSettings({ ...store.getSettings(), assist: true });
    const { skills: _skills, ...stored } = structuredClone(o.input);
    const live = liveOf(o, BOTH);
    // The Who step: Assist on the draft input, then Accept all into the draft's pins, as the wizard does.
    const v = await draftAssist(e.client, { input: stored }, live, CHARS);
    assert.equal(v.source, ASSIST_SOURCE);
    assert.ok(v.proposals.length > 1, `several proposals: ${v.proposals.length}`);
    const pins = v.proposals.map((x) => x.pin);
    const acc = acceptInto({ pins: [], at: o.now }, o.now, pins);
    assert.ok(!('error' in acc), JSON.stringify(acc));
    const draftInput = { ...stored, assistPins: acc.pins };
    await store.putDraft({ v: 1, step: 7, savedAt: new Date(o.now).toISOString(), name: 'Fermionic', input: draftInput as never, picks: { placeIds: [], characterIds: [], groupProfiles: {} } });
    const r = await createFromDraft({ name: 'Fermionic', input: draftInput }, { store, client: e.client, live, clock: { now: () => o.now } });
    assert.ok(r.ok, r.ok ? '' : r.text);
    const rev = store.getRev(r.id, 1)!;
    assert.deepEqual(rev.input.assistPins, pins, 'revision 1 holds every accepted pin, in the answer\'s order');
    assert.equal(e.plans.at(-1)!.makespan, v.finishAll, 'the created plan finishes at the Assist answer\'s finishAll (Q12)');
    assert.equal(e.assists.length, 1, 'Create asks Assist nothing');
    assert.equal(store.getDraft(), null, 'Create clears the draft');
    // What stays: no skill, job row, proposal or character id beyond the pins.
    for (const k of storage.ownKeys()) {
      const value = storage.peek(k);
      for (const [path, x] of walk(value)) {
        const last = path.split('.').at(-1)!.replace(/\[\d+\]$/, '');
        assert.ok(!FORBIDDEN_KEYS.has(last), `forbidden field at ${k} ${path}`);
        if (x !== null && typeof x === 'object' && !Array.isArray(x)) {
          const ks = Object.keys(x);
          const optionAt = /^proj:[0-9a-f-]+:rev:\d+$/.test(k) && path === 'input';
          assert.deepEqual(ks.filter((q) => SKILL_KEYS.includes(q) && !(optionAt && q === 'reactions' && typeof (x as Record<string, unknown>)[q] !== 'number')), [], `skills at ${k} ${path}`);
          assert.ok(JOB_ROW_KEYS.filter((q) => ks.includes(q)).length < 3, `a job row at ${k} ${path}`);
        }
        if ((x === 101 || x === 102) && !/assistPins\[\d+\]\.characterId$/.test(path)) assert.fail(`character id ${String(x)} at ${k} ${path}`);
      }
    }
    for (const pin of rev.input.assistPins as object[]) assert.ok(Object.keys(pin).every((q) => ['target', 'characterId', 'startAfter'].includes(q)), 'a pin holds only target, characterId, startAfter');
  } finally {
    e.dispose();
  }
});
