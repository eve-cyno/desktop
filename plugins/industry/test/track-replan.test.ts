// Re-plan. A project with a basis becomes the next revision (rev n+1, baseRev n) planned on today's stock with the WIP of the
// linked jobs and the head's carried jobs (the WIP list is built in the plugin); the facts stay, and the ones the new revision
// would ignore are listed before anything is written.
//
// The projects are the oracle's own Track cases (eve-cyno-data cmd/industry-wasm/testdata/requests.ndjson, track-<golden>).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeStorage } from './fakes/storage.js';
import { stockRow } from './fakes/assets.js';
import { Store } from '../src/store/store.js';
import type { Assume, Fact, ProjectEntry, Revision } from '../src/store/schema.js';
import { validateFact } from '../src/store/validate.js';
import { inputsHash } from '../src/plan/canonical.js';
import type { Skills } from '../src/plan/skills.js';
import type { JobRow } from '../src/assets/types.js';
import { buildTrackInput } from '../src/track/input.js';
import { trackAssign, undoReplan } from '../src/track/replan.js';
import type { ReplanClient, UndoChange } from '../src/track/replan.js';
import type { TrackInput, TrackLive } from '../src/track/input.js';
import type { Digest } from '../src/plan/canonical.js';
import { foldLinks } from '../src/track/links.js';
import { P, SKILLS, T0, project } from './fakes/runner.js';
import type { Spec } from './fakes/runner.js';
import { rebaseline } from '../src/track/rebaseline.js';
import type { RebaselineClient } from '../src/track/rebaseline.js';
import { buyInsteadNodes, liveInput, planOnBase, planReplan, previewReplan, replan, REPLAN_MOVED, REPLAN_ENGINE_TOO_LARGE, REPLAN_NO_NODE, REPLAN_PLAN_JOBS, saveReplan } from '../src/track/replan.js';
import type { PlanClient } from '../src/plan/run.js';
import type { PlanInput } from '../src/plan/input.js';
import type { PriceCell } from '../src/prices/cache.js';
import { cachePrices } from '../src/project/reprice-prices.js';
import type { RepricePrices } from '../src/project/reprice-prices.js';
import { reprice } from '../src/project/reprice.js';
import type { Snapshots } from '../src/plan/snapshots.js';
import { createUuid7 } from '../src/store/uuid7.js';
import { carriedJobs } from '../src/track/runner.js';
import { carriedCounts } from '../src/track/summary.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_HELPER = join(HERE, '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Helper = any;
const helper = async (): Promise<Helper> => import(pathToFileURL(ENGINE_HELPER).href);

const ID = '01900000-0000-7000-8000-0000000000f1';
const CREATED = 1_800_000_000_000;
const SITE = 1_040_000_000_002;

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

/** The live sources of the oracle case, with `extra` units added per place and type. */
function liveOf(o: Oracle, extra: Record<number, Record<number, number>> = {}): TrackLive {
  const st = structuredClone(o.snapshots.stock);
  for (const [p, types] of Object.entries(extra)) for (const [k, q] of Object.entries(types)) { st[p] ??= {}; st[p][k] = (st[p][k] ?? 0) + q; }
  const stock = Object.entries(st).flatMap(([place, types]) => Object.entries(types).map(([type, q]) => stockRow(Number(type), Number(place), q)));
  const jobs: JobRow[] = o.jobs.map((j) => ({ ...j, holder: j.holder === 'corporation' ? 'corp' : 'char' } as JobRow));
  return { now: o.now, skills: o.input.skills, stock, stockAsOf: o.now, jobs, jobsAsOf: o.now };
}

const entryOf = (name: string): ProjectEntry => ({
  id: ID, name, status: 'active', priority: 0, headRev: 1, createdAt: new Date(CREATED).toISOString(),
  summary: { derived: true, asOf: new Date(CREATED).toISOString(), stages: [], jobsTotal: 0 },
});

/** A project from before the basis (revision 1, no basis). */
async function m6Project(o: Oracle): Promise<{ store: Store; entry: ProjectEntry }> {
  const { skills: _skills, ...input } = structuredClone(o.input);
  const rev1: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: CREATED, basis: null, sdeBuild: '3682781_20261110', engineVersion: '2.0.0',
    inputsHash: await inputsHash(input, null), input,
  };
  const store = await Store.open(new FakeStorage(), { now: () => o.now });
  const entry = entryOf('Fermionic');
  await store.createProject(entry, rev1);
  return { store, entry };
}

/** A project whose revision 1 is the oracle's own revision, basis included. */
async function basisProject(o: Oracle, name: string, extra: Partial<Revision> = {}): Promise<{ store: Store; entry: ProjectEntry; rev1: Revision }> {
  const { skills: _skills, ...input } = structuredClone(o.input);
  const b = o.revision.basis!;
  const basis = { claims: structuredClone(b.claims), carried: { ...(b.carried ?? {}) }, frozen: structuredClone(b.frozen) } as NonNullable<Revision['basis']>;
  const rev1: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: o.revision.createdAt, basis, sdeBuild: '3682781_20261110', engineVersion: '2.1.0',
    inputsHash: await inputsHash(input, basis), input, ...extra,
  };
  const store = await Store.open(new FakeStorage(), { now: () => o.now });
  const entry = { ...entryOf(name), createdAt: new Date(o.revision.createdAt).toISOString() };
  await store.createProject(entry, rev1);
  return { store, entry, rev1 };
}

type PlanJob = { id: string; typeId: number; activity: number; runs: number };
type Warning = { code: string; detail?: string };
type TrackOut = { plan: { jobs: PlanJob[] }; jobs: { id: string; esiJobId?: number; state: string }[]; warnings: Warning[]; drift: { node: string; basisRuns: number; liveRuns: number }[] };

const ignoredCount = (t: TrackOut): number => t.warnings.filter((w) => w.code === 'fact_ignored').length;
const fact = (at: number, f: Omit<Fact, 'id' | 'at'>): Fact => ({ id: createUuid7({ now: () => at })(), at: new Date(at).toISOString(), ...f });

test('replan: a drifted Fermionic project becomes revision n+1 with baseRev n, the carried jobs kept and the facts on a dropped step listed', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const o = oracle(h);
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: liveOf(o) });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const rev2 = store.getRev(ID, 2)!;
    assert.deepEqual(Object.keys(rev2.basis!.carried).sort(), ['4247:1:1', '4312:1:1']);
    const links = store.getFacts(ID).map((f) => f.id);

    // The user skipped a reaction job and marked a buy done on revision 2.
    const skip = fact(o.now + 1_000, { kind: 'step_skipped', jobKey: '16663:11:1' });
    const bought = fact(o.now + 2_000, { kind: 'step_done_manual', step: 'buy:16643' });
    const noBuy = fact(o.now + 3_000, { kind: 'step_skipped', step: 'buy:16647' });
    await store.appendFacts(ID, [skip, bought, noBuy]);

    // 100,000 units of two reaction products land at the build site: the live plan no longer runs those reactions. The skipped
    // 16663:11:1 is cancelled, so its runs are not basis runs (track_drift.go drift); 16668:11 drifts (and 4247:1, whose fuel it no longer needs). Before the replanBase carried them the head
    // also drifted on 4247:1, whose delivered units are in no read and which revision 2 did not plan again.
    const live = liveOf(o, { [SITE]: { 16663: 100_000, 16668: 100_000 } });
    const drifted = await client.track(buildTrackInput(rev2, store.getFacts(ID), live, { projectCreatedAt: CREATED })) as TrackOut;
    assert.ok(drifted.warnings.some((w) => w.code === 'replan_suggested'), 'the head drifted');
    assert.ok(drifted.drift.some((d) => d.node === '16668:11') && !drifted.drift.some((d) => d.node === '16663:11'), JSON.stringify(drifted.drift));
    assert.equal(ignoredCount(drifted), 0, 'every fact fits revision 2');

    const r = await replan(store, client as RebaselineClient, store.getProjectIndex()[0]!, { ok: true, value: live });
    assert.ok(r.ok, `replan: ${JSON.stringify(r)}`);
    const rev3 = store.getRev(ID, 3)!;
    assert.equal(r.rev.rev, 3);
    assert.equal(rev3.baseRev, 2);
    assert.equal(rev2.createdAt, o.now, 'the re-baseline stores its own time (K1.14, D1)');
    assert.equal(rev3.createdAt, live.now, 'the re-plan stores its own time (K1.14, D1)');
    assert.ok(rev3.createdAt > CREATED, 'later than revision 1');
    // A plain re-plan keeps the input but its decisions, which it writes out as the engine took them (all defaults here).
    // The re-baseline writes its choices out too, so both inputs are compared without them.
    const { decisions, ...kept } = rev3.input as Record<string, unknown>;
    const { decisions: _rev2Decisions, ...rev2Kept } = rev2.input as Record<string, unknown>;
    assert.deepEqual(kept, rev2Kept, 'a plain re-plan keeps the input');
    assert.ok(Object.keys(decisions as object).length > 0 && Object.values(decisions as Record<string, { decidedBy?: string }>).every((d) => d.decidedBy === 'default'),
      `the engine's choices are written out: ${JSON.stringify(decisions)}`);
    assert.equal(rev3.inputsHash, await inputsHash(rev3.input, rev3.basis));
    // replanBase.wip holds a 0-unit guard for the skipped (cancelled) 16663:11:1, so the key is carried and never planned again.
    assert.deepEqual(Object.keys(rev3.basis!.carried).sort(), ['16663:11:1', '4247:1:1', '4312:1:1'], 'the linked jobs stay carried');
    assert.equal(rev3.basis!.carried['16663:11:1'], 0, 'the skipped job is a 0-unit guard');
    assert.equal(store.getProjectIndex()[0]!.headRev, 3);
    assert.deepEqual(store.getRev(ID, 2), rev2, 'revision 2 keeps its job list');

    // The skipped job is a carried 0-unit guard, so its skip still fits; the skip of the buy step revision 3 no longer has is
    // listed. The done buy is in replanBase.facts, so revision 3 takes it (takenFacts) and its fold skips it.
    const listed = r.ignoredFacts.map((f) => f.id);
    assert.deepEqual(r.ignoredFacts, [{ id: noBuy.id, kind: 'step_skipped', step: 'buy:16647' }], 'the skip of the dropped step is listed');
    assert.ok(!listed.includes(skip.id), 'the skip of the carried guard still fits');
    assert.deepEqual(rev3.takenFacts, [bought.id], 'the done buy is taken');
    for (const id of links) assert.ok(!listed.includes(id), 'the links of the carried jobs still fit');

    // Track on revision 3 ignores exactly the listed facts; the facts are never rewritten.
    const after = await client.track(buildTrackInput(rev3, store.getFacts(ID), live)) as TrackOut;
    assert.equal(ignoredCount(after), r.ignoredFacts.length);
    assert.ok(store.getFacts(ID).some((f) => f.id === skip.id));
    // The card of revision 3 counts the carried keys beside the jobs Track plans.
    const carriedOut = Object.keys(rev3.basis!.carried).filter((k) => !after.plan.jobs.some((j) => j.id === k));
    // The carried units are replanBase.wip's. The skipped job's guard and the delivered 4247:1:1, whose units are in no read,
    // carry 0 units. The card counts every carried key but the cancelled guard, so the delivered 4247:1:1 stays done,
    // in the re-plan's summary and in the runner's card alike (runner.ts carriedJobs).
    assert.deepEqual(carriedOut.sort(), ['16663:11:1', '4247:1:1', '4312:1:1']);
    assert.equal(rev3.basis!.carried['4247:1:1'], 0, 'the delivered job is a 0-unit guard');
    const card = carriedCounts(carriedJobs(rev3, after, store.getFacts(ID), live.jobs ?? []));
    assert.deepEqual(card.map((c) => c.jobKey), ['4247:1:1', '4312:1:1'], `the card: ${JSON.stringify(card)}`);
    assert.ok(card.find((c) => c.jobKey === '4247:1:1')!.delivered, 'the delivered 0-unit job is done');
    const summary = store.getProjectIndex()[0]!.summary;
    assert.equal(summary.jobsTotal, after.plan.jobs.length + card.length);
    const doneTracked = after.plan.jobs.filter((j) => after.jobs.some((t) => t.id === j.id && t.state === 'delivered')).length;
    assert.equal(summary.stages!.reduce((n, s) => n + s.done, 0), doneTracked + card.filter((c) => c.delivered).length, 'the re-plan card counts the delivered carried jobs');
  } finally {
    client.dispose();
  }
});

test('replan: planReplan writes nothing; saveReplan refuses when the head moved on since the draft', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await basisProject(o, 'Fermionic');
  const { client } = await h.realClient();
  try {
    const live = liveOf(o, { [SITE]: { 16663: 100_000 } });
    const before = JSON.stringify([store.getProjectIndex(), store.getFacts(ID)]);
    const p = await planReplan(store, client as RebaselineClient, entry, { ok: true, value: live });
    assert.ok(p.ok, `planReplan: ${JSON.stringify(p)}`);
    assert.equal(p.draft.rev.rev, 2);
    assert.equal(store.getRev(ID, 2), null);
    assert.equal(JSON.stringify([store.getProjectIndex(), store.getFacts(ID)]), before, 'a draft writes nothing');

    const first = await saveReplan(store, p.draft);
    assert.ok(first.ok);
    const again = await saveReplan(store, p.draft);
    assert.deepEqual(again, { ok: false, state: 'failed', message: 'The plan changed since this re-plan was computed. Open the project again.' });
  } finally {
    client.dispose();
  }
});

const ASSUME = {
  longestJobS: 86_400, fromSlots: true, slotLimits: { '90000001': { manufacturing: 10 }, '90000002': { science: 2 } },
  invention: { science1: 4, science2: 4, encryption: 3, fromSkills: false },
};

test('replan with opts.assume writes it on the new revision; without it the head\'s assume is carried', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await basisProject(o, 'Home', { assume: ASSUME } as Partial<Revision>);
  const { client } = await h.realClient();
  try {
    const live = { ok: true as const, value: liveOf(o, { [SITE]: { 16663: 100_000 } }) };
    const p = await planReplan(store, client as RebaselineClient, entry, live);
    assert.ok(p.ok, `planReplan: ${JSON.stringify(p)}`);
    assert.ok((await saveReplan(store, p.draft)).ok);
    assert.deepEqual(store.getRev(ID, 2)!.assume, ASSUME);
    const rev2 = store.getRev(ID, 2)!;
    assert.equal(rev2.inputsHash, await inputsHash(rev2.input, rev2.basis), 'assume is outside the hash');

    // A changed assume (slot limits, invention levels) goes on the next revision, a copy of the one given.
    const next: Assume = {
      longestJobS: 86_400, fromSlots: false, slotLimits: { '90000001': { manufacturing: 3 } },
      invention: { science1: 5, science2: 3, encryption: 2, fromSkills: false },
    };
    const q = await planReplan(store, client as RebaselineClient, { id: ID }, live, {}, { assume: next });
    assert.ok(q.ok, `planReplan: ${JSON.stringify(q)}`);
    assert.deepEqual(q.draft.rev.assume, next, 'opts.assume is written on the new revision');
    assert.equal(q.draft.rev.assume === next, false, 'a copy, not the caller\'s object');
    assert.ok((await saveReplan(store, q.draft)).ok);
    assert.deepEqual(store.getRev(ID, 3)!.assume, next);
  } finally {
    client.dispose();
  }
});

test('R6 B replan: a re-planned Track whose finishUnknownBy is not empty gives the draft card finishAtLeast', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await basisProject(o, 'Fermionic');
  const { client: real } = await h.realClient();
  try {
    const live = liveOf(o, { [SITE]: { 16663: 100_000 } });
    const lowered = (unknown: string[]): RebaselineClient => ({
      plan: (p: unknown) => real.plan(p), recipe: (p: unknown) => real.recipe(p), search: (p: unknown) => real.search(p),
      track: (p: unknown) => (real.track(p) as Promise<Record<string, unknown>>).then((r) => ({ ...r, schedule: { ...(r.schedule as object), finishUnknownBy: unknown } })),
    });
    const p = await planReplan(store, lowered(['4312:1:1']), entry, { ok: true, value: live });
    assert.ok(p.ok, `planReplan: ${JSON.stringify(p)}`);
    assert.equal(typeof p.draft.summary.finishAt, 'string');
    assert.equal(p.draft.summary.finishAtLeast, true);
    const exact = await planReplan(store, lowered([]), entry, { ok: true, value: live });
    assert.ok(exact.ok);
    assert.equal(exact.draft.summary.finishAtLeast, undefined);
  } finally {
    real.dispose();
  }
});

test('replan: saveReplan refuses a draft computed before a fact was appended, and writes nothing', async () => {
  const store = await Store.open(new FakeStorage(), { now: () => CREATED });
  const HASH = await inputsHash({ targets: [] }, null);
  const rev = (n: number): Revision => ({
    id: ID, rev: n, baseRev: n === 1 ? null : n - 1, createdAt: CREATED, basis: null, sdeBuild: 's', engineVersion: '2.0.0',
    inputsHash: HASH, input: { targets: [] },
  } as unknown as Revision);
  await store.createProject(entryOf('X'), rev(1));
  const draft = { id: ID, rev: rev(2), summary: entryOf('X').summary, records: [], ignoredFacts: [], factCount: store.getFacts(ID).length, started: 0, newKeys: [], capJobs: [] };
  const f = fact(CREATED, { kind: 'job_linked', jobKey: 'a:1:1', esiJobId: 7 });
  await store.appendFacts(ID, [f]);
  assert.deepEqual(await saveReplan(store, draft), { ok: false, state: 'failed', message: 'The plan changed since this re-plan was computed. Open the project again.' });
  assert.equal(store.getRev(ID, 2), null);
  assert.equal(store.getProjectIndex()[0]!.headRev, 1);
  const ok = await saveReplan(store, { ...draft, factCount: 1 });
  assert.equal(ok.ok, true);
});

test('replan: the row links go before the revision: a failed link write saves nothing, and a revision saved later holds each link once (K2 review)', async () => {
  const storage = new FakeStorage();
  const store = await Store.open(storage, { now: () => CREATED });
  const HASH = await inputsHash({ targets: [] }, null);
  const rev = (n: number): Revision => ({
    id: ID, rev: n, baseRev: n === 1 ? null : n - 1, createdAt: CREATED, basis: null, sdeBuild: 's', engineVersion: '2.0.0',
    inputsHash: HASH, input: { targets: [] },
  } as unknown as Revision);
  await store.createProject(entryOf('X'), rev(1));
  const link = fact(CREATED + 1, { kind: 'job_linked', jobKey: '34:1:9', esiJobId: 9 });
  const record = fact(CREATED + 2, { kind: 'delivered_seen', jobKey: '34:1:9', esiJobId: 9 });
  const draft = { id: ID, rev: rev(2), summary: entryOf('X').summary, links: [link], records: [record], ignoredFacts: [], factCount: 0, started: 0, newKeys: [], capJobs: [] };
  const set = storage.set.bind(storage);
  storage.set = (p) => (p.key.includes(':facts:') ? Promise.reject(new Error('disk full')) : set(p));
  const first = await saveReplan(store, draft);
  assert.equal(first.ok, false, 'a failed link write fails the save');
  assert.equal(store.getProjectIndex()[0]!.headRev, 1, 'no revision is saved without its links');
  assert.deepEqual(store.getFacts(ID), []);

  // The links are written, then the revision write fails: the same draft saved again is accepted and writes them once.
  storage.set = (p) => (p.key === `proj:${ID}:rev:2` ? Promise.reject(new Error('disk full')) : set(p));
  const second = await saveReplan(store, draft);
  assert.equal(second.ok, false);
  assert.equal(store.getProjectIndex()[0]!.headRev, 1);
  assert.deepEqual(store.getFacts(ID).map((f) => f.id), [link.id]);
  storage.set = set;
  const third = await saveReplan(store, draft);
  assert.ok(third.ok, `the same draft is accepted: ${JSON.stringify(third)}`);
  assert.equal(store.getProjectIndex()[0]!.headRev, 2);
  assert.deepEqual(store.getFacts(ID).map((f) => f.id), [link.id, record.id], 'each link once, then the records');
  // A fact added by someone else since the draft still refuses it.
  const other = { ...draft, rev: rev(3), factCount: 1 };
  assert.equal((await saveReplan(store, other)).ok, false);
});

test('replan: a failed revision write leaves no records behind, and the same draft saved again is accepted (K1.13, M5)', async () => {
  const storage = new FakeStorage();
  const store = await Store.open(storage, { now: () => CREATED });
  const HASH = await inputsHash({ targets: [] }, null);
  const rev = (n: number): Revision => ({
    id: ID, rev: n, baseRev: n === 1 ? null : n - 1, createdAt: CREATED, basis: null, sdeBuild: 's', engineVersion: '2.0.0',
    inputsHash: HASH, input: { targets: [] },
  } as unknown as Revision);
  await store.createProject(entryOf('X'), rev(1));
  const record = fact(CREATED + 1, { kind: 'job_linked', jobKey: '34:1:1', esiJobId: 7 });
  const draft = { id: ID, rev: rev(2), summary: entryOf('X').summary, records: [record], ignoredFacts: [], factCount: 0, started: 0, newKeys: [], capJobs: [] };
  const set = storage.set.bind(storage);
  let fail = true;
  storage.set = (p) => (fail && p.key === `proj:${ID}:rev:2` ? Promise.reject(new Error('disk full')) : set(p));
  const first = await saveReplan(store, draft);
  assert.equal(first.ok, false);
  assert.deepEqual(store.getFacts(ID), [], 'no record of the unsaved revision is kept');
  assert.equal(store.getProjectIndex()[0]!.headRev, 1);
  fail = false;
  const again = await saveReplan(store, draft);
  assert.ok(again.ok, `the same draft is accepted: ${JSON.stringify(again)}`);
  assert.equal(store.getProjectIndex()[0]!.headRev, 2);
  assert.deepEqual(store.getFacts(ID).map((f) => f.id), [record.id]);

  // A failed record batch after the revision: the revision stays saved, the next Track run emits the records again.
  const draft3 = { id: ID, rev: rev(3), summary: entryOf('X').summary, records: [fact(CREATED + 2, { kind: 'job_linked', jobKey: '34:1:2', esiJobId: 8 })], ignoredFacts: [], factCount: 1, started: 0, newKeys: [], capJobs: [] };
  storage.set = (p) => (p.key.includes(':facts:') ? Promise.reject(new Error('disk full')) : set(p));
  const third = await saveReplan(store, draft3);
  assert.ok(third.ok);
  assert.equal(store.getProjectIndex()[0]!.headRev, 3);
  assert.equal(store.getFacts(ID).length, 1);
});

test('replan: a head with no basis is left to the re-baseline, and no Assets reads or writes nothing', async () => {
  const ops: string[] = [];
  const client: RebaselineClient = {
    plan: () => { ops.push('Plan'); return Promise.resolve({}); }, track: () => { ops.push('Track'); return Promise.resolve({}); },
    recipe: () => Promise.resolve({}), search: () => Promise.resolve([]),
  };
  const store = await Store.open(new FakeStorage(), { now: () => CREATED });
  const rev1: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: CREATED, basis: null, sdeBuild: 's', engineVersion: '2.0.0',
    inputsHash: await inputsHash({ targets: [] }, null), input: { targets: [] },
  };
  await store.createProject(entryOf('X'), rev1);
  const live: TrackLive = { now: CREATED, skills: {} as Skills, stock: [], stockAsOf: CREATED, jobs: [], jobsAsOf: CREATED };
  assert.deepEqual(await replan(store, client, { id: ID }, { ok: true, value: live }),
    { ok: false, state: 'failed', message: 'This revision has no tracking basis yet. Open the project to recompute it first.' });
  assert.equal(store.getRev(ID, 2), null);

  const basis: NonNullable<Revision['basis']> = { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } };
  const withBasis = await Store.open(new FakeStorage(), { now: () => CREATED });
  await withBasis.createProject(entryOf('Y'), { ...rev1, basis, inputsHash: await inputsHash(rev1.input, basis) });
  assert.deepEqual(await replan(withBasis, client, { id: ID }, { ok: false, state: 'not-official', message: 'no' }), { ok: false, state: 'not-official', message: 'no' });
  assert.equal(withBasis.getRev(ID, 2), null);
  assert.deepEqual(ops, []);
});

test('replan: blocked_choice is a stored fact with its choice, never sent to the engine', async () => {
  const f = fact(CREATED, { kind: 'blocked_choice', jobKey: '971:5:1', nodeKey: '12005:1', choice: 'buy_instead' });
  assert.deepEqual(validateFact(f), []);
  assert.deepEqual(validateFact({ ...f, choice: 'other' }).map((p) => p.path), ['$.choice']);
  const { choice: _c, ...noChoice } = f;
  assert.deepEqual(validateFact(noChoice).map((p) => p.path), ['$.choice']);
  const { nodeKey: _n, ...noNode } = f;
  assert.deepEqual(validateFact(noNode).map((p) => p.path), ['$.nodeKey']);
  assert.deepEqual(validateFact({ ...fact(CREATED, { kind: 'step_skipped', jobKey: 'a' }), choice: 'have_copy' }).map((p) => p.path), ['$.choice']);

  const rev: Revision = { id: ID, rev: 1, baseRev: null, createdAt: CREATED, basis: null, sdeBuild: 's', engineVersion: 'e', inputsHash: 'h', input: { targets: [] } };
  const live: TrackLive = { now: CREATED, skills: {} as Skills, stock: [], stockAsOf: CREATED, jobs: [], jobsAsOf: CREATED };
  const skip = fact(CREATED + 1, { kind: 'step_skipped', jobKey: 'a:1:1' });
  assert.deepEqual(buildTrackInput(rev, [f, skip], live).facts?.map((w) => w.id), [skip.id]);
  assert.equal(buildTrackInput(rev, [f], live).facts, undefined);
});

test('replan: Buy instead on the Ishtar copy step names the node that needs the copied blueprint; that decision re-plans to no copy job', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h, 'track-ishtar');
  const { store, entry, rev1 } = await basisProject(o, 'Ishtar');
  const { client } = await h.realClient();
  try {
    const live = liveOf(o);
    const tr = await client.track(buildTrackInput(rev1, [], live)) as TrackOut & { next: { kind: string; jobIds: string[]; node?: string }[] };
    const blocked = tr.next.find((n) => n.kind === 'blocked');
    assert.ok(blocked !== undefined, 'the copy step is blocked');
    assert.deepEqual(buyInsteadNodes(tr.plan.jobs, blocked.jobIds[0]!), ['12005:1']);
    assert.deepEqual(buyInsteadNodes(tr.plan.jobs, 'nope:1:1'), []);

    const none = await planReplan(store, client as RebaselineClient, entry, { ok: true, value: live }, {}, { buyInstead: 'nope:1:1' });
    assert.deepEqual(none, { ok: false, state: 'failed', message: REPLAN_NO_NODE }, 'a job key the plan does not hold decides nothing');
    const p = await planReplan(store, client as RebaselineClient, entry, { ok: true, value: live }, {}, { buyInstead: blocked.jobIds[0]! });
    assert.ok(p.ok, `planReplan: ${JSON.stringify(p)}`);
    assert.deepEqual(p.draft.rev.input.decisions, { '12005:1': { choice: 'buy', decidedBy: 'user' } });
    assert.equal(rev1.input.decisions, undefined, 'the head input is not changed');
    const s = await saveReplan(store, p.draft);
    assert.ok(s.ok);
    const after = await client.track(buildTrackInput(store.getRev(ID, 2)!, store.getFacts(ID), live)) as TrackOut;
    assert.ok(!after.plan.jobs.some((j) => j.activity === 5), 'no copy job is left');
  } finally {
    client.dispose();
  }
});

// A finding, no assertion: the WIP list is the plugin's. For each golden, force drift with stock of an intermediate product and
// compare each drift line's live runs with the runs of the re-planned revision on that node. A difference is printed, never failed on.
test('replan: on the five goldens the re-planned jobs are compared with the drift lines (finding)', { timeout: 1_500_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const { client } = await h.realClient();
  try {
    for (const g of h.GOLDENS as string[]) {
      const o = oracle(h, `track-${g}`);
      const { store, entry, rev1 } = await basisProject(o, g);
      const targets = new Set(((o.input.targets ?? []) as { typeId: number }[]).map((x) => x.typeId));
      const base = await client.track(buildTrackInput(rev1, [], liveOf(o))) as TrackOut;
      const mid = base.plan.jobs.find((j) => (j.activity === 1 || j.activity === 11) && !targets.has(j.typeId));
      const live = liveOf(o, mid === undefined ? {} : { [SITE]: { [mid.typeId]: 1_000_000 } });
      const head = await client.track(buildTrackInput(rev1, store.getFacts(ID), live)) as TrackOut;
      const r = await replan(store, client as RebaselineClient, entry, { ok: true, value: live });
      assert.ok(r.ok, `${g}: ${JSON.stringify(r)}`);
      const next = await client.track(buildTrackInput(store.getRev(ID, 2)!, store.getFacts(ID), live)) as TrackOut;
      const runs = new Map<string, number>();
      for (const j of next.plan.jobs) runs.set(`${j.typeId}:${j.activity}`, (runs.get(`${j.typeId}:${j.activity}`) ?? 0) + j.runs);
      const diff = head.drift.filter((d) => (runs.get(d.node) ?? 0) !== d.liveRuns).map((d) => `${d.node} drift ${d.liveRuns} new ${runs.get(d.node) ?? 0}`);
      t.diagnostic(`${g}: forced ${mid === undefined ? 'nothing' : `${mid.typeId}:${mid.activity}`}, ${head.drift.length} drift lines, ignored ${r.ignoredFacts.length}, `
        + `differences ${diff.length === 0 ? 'none' : diff.join('; ')}`);
    }
  } finally {
    client.dispose();
  }
});

// A delivered linked job whose units a later job of the project already used. The fuel block node
// 4312:1 is cut into 13 + 6 runs (40 units a run). 4312:1:1 is delivered (520 units); the running reaction 16663:11:1 took 250 of them,
// so the stock read after both holds 270. The open demand is 500 (17769:11:1 and 17960:11:1 take 250 each). A re-plan that counts the
// 520 delivered units as WIP drops 4312:1:2; the engine's replanBase counts only the 270 the stock still holds, so 230 are made again.
test('K2.2 C1: the re-plan does not count delivered units a later job already used, so 4312:1:2 is not dropped', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const FACILITY = 1_040_000_000_001;
  o.input.splits = { '4312:1': { maxProductionLimit: false, thirtyDays: false, maxRuns: 13 } };
  o.jobs = [];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: liveOf(o) });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const rev2 = store.getRev(ID, 2)!;
    const at = o.now + 600_000;
    const base = liveOf(o, { [FACILITY]: { 4312: 270 } });
    const row = (j: Partial<JobRow> & Pick<JobRow, 'jobId'>): JobRow => ({
      activity: 1, blueprintTypeId: 4313, productTypeId: 4312, runs: 13, licensedRuns: null, status: 'delivered', startAt: o.now + 60_000,
      endAt: o.now + 120_000, completedAt: o.now + 180_000, facilityId: FACILITY, placeId: FACILITY, holder: 'char', ownerKey: 'c1',
      installedByCountedCharacter: false, ...j,
    } as JobRow);
    const live: TrackLive = {
      ...base, now: at, stockAsOf: at, jobsAsOf: at,
      jobs: [
        row({ jobId: 7_000_000_101 }),
        row({ jobId: 7_000_000_102, activity: 11, blueprintTypeId: 46166, productTypeId: 16663, runs: 50, status: 'active', startAt: o.now + 300_000,
          endAt: o.now + 400_000_000, completedAt: undefined, facilityId: SITE, placeId: SITE }),
      ],
    };
    const before = await client.track(buildTrackInput(rev2, [], live, { projectCreatedAt: CREATED })) as TrackOut & { plan: { jobs: (PlanJob & { outputs: { typeId: number; quantity: number }[] })[] } };
    const cut = before.plan.jobs.filter((j) => j.id.startsWith('4312:1:')).map((j) => `${j.id}x${j.runs}`);
    assert.deepEqual(cut, ['4312:1:1x13', '4312:1:2x6'], 'the node is cut into 13 + 6 runs');
    await store.appendFacts(ID, [
      fact(at - 2_000, { kind: 'job_linked', jobKey: '4312:1:1', esiJobId: 7_000_000_101 }),
      fact(at - 1_000, { kind: 'job_linked', jobKey: '16663:11:1', esiJobId: 7_000_000_102 }),
    ]);

    const r = await replan(store, client as RebaselineClient, store.getProjectIndex()[0]!, { ok: true, value: live }, { projectCreatedAt: CREATED });
    assert.ok(r.ok, `replan: ${JSON.stringify(r)}`);
    const next = await client.track(buildTrackInput(store.getRev(ID, 3)!, store.getFacts(ID), live, { projectCreatedAt: CREATED })) as TrackOut;
    const made = next.plan.jobs.filter((j) => j.typeId === 4312 && j.activity === 1 && j.id !== '4312:1:1').reduce((n, j) => n + j.runs, 0);
    t.diagnostic(`new 4312 runs ${made}; jobs ${next.jobs.map((j) => `${j.id}:${j.state}`).join(' ')}; drift ${JSON.stringify(next.drift)}`);
    assert.ok(made * 40 >= 230, `230 units of 4312 are still to make, the re-plan makes ${made * 40}`);
    assert.ok(!next.drift.some((d) => d.node === '4312:1'), `no drift on 4312:1: ${JSON.stringify(next.drift)}`);
  } finally {
    client.dispose();
  }
});

// The plan job 4312:1:1 is 40 runs; the player starts 27 and confirms the other_runs ask
// (a job_linked fact). The re-plan carries the output of the 27 runs the row makes, not of the 40 the plan job had, so the 13 runs the
// row does not make are planned again.
test('K2.3 I1: a 27-run linked row confirmed against a 40-run job carries 27 runs\' output; the other 13 runs are planned again', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const FACILITY = 1_040_000_000_001;
  o.input.targets = [{ typeId: 17317, quantity: 60_000 }];
  o.input.splits = { '4312:1': { maxProductionLimit: false, thirtyDays: false, maxRuns: 40 } };
  o.jobs = [];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: liveOf(o) });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const rev2 = store.getRev(ID, 2)!;
    const at = o.now + 600_000;
    const row: JobRow = {
      jobId: 7_000_000_201, activity: 1, blueprintTypeId: 4313, productTypeId: 4312, runs: 27, licensedRuns: null, status: 'active',
      startAt: o.now + 60_000, endAt: o.now + 400_000_000, facilityId: FACILITY, placeId: FACILITY, holder: 'char', ownerKey: 'c1',
      installedByCountedCharacter: false,
    } as JobRow;
    const live: TrackLive = { ...liveOf(o), now: at, stockAsOf: at, jobsAsOf: at, jobs: [row] };
    type Out = Omit<TrackOut, 'plan'> & { plan: { jobs: (PlanJob & { outputs: { typeId: number; quantity: number }[] })[] }; ask: { jobKey: string; reason: string }[] };
    const before = await client.track(buildTrackInput(rev2, [], live, { projectCreatedAt: CREATED })) as Out;
    const job = before.plan.jobs.find((j) => j.id === '4312:1:1')!;
    assert.equal(job.runs, 40, 'the plan job is 40 runs');
    const total = before.plan.jobs.filter((j) => j.typeId === 4312 && j.activity === 1).reduce((n, j) => n + j.runs, 0);
    const perRun = job.outputs.find((q) => q.typeId === 4312)!.quantity / job.runs;
    assert.ok(before.ask.some((a) => a.jobKey === '4312:1:1' && a.reason === 'other_runs'), `the other_runs ask: ${JSON.stringify(before.ask)}`);
    await store.appendFacts(ID, [fact(at - 1_000, { kind: 'job_linked', jobKey: '4312:1:1', esiJobId: row.jobId })]);

    const r = await replan(store, client as RebaselineClient, store.getProjectIndex()[0]!, { ok: true, value: live }, { projectCreatedAt: CREATED });
    assert.ok(r.ok, `replan: ${JSON.stringify(r)}`);
    const rev3 = store.getRev(ID, 3)!;
    assert.equal(rev3.basis!.carried['4312:1:1'], 27 * perRun, 'the carried output is the 27 runs the row makes');
    const next = await client.track(buildTrackInput(rev3, store.getFacts(ID), live, { projectCreatedAt: CREATED })) as TrackOut;
    const made = next.plan.jobs.filter((j) => j.typeId === 4312 && j.activity === 1 && j.id !== '4312:1:1').reduce((n, j) => n + j.runs, 0);
    t.diagnostic(`4312 runs: ${total} before, ${made} planned beside the 27-run row; drift ${JSON.stringify(next.drift)}`);
    assert.equal(made, total - 27, `the ${total - 27} runs the row does not make are planned again`);
    assert.ok(!next.drift.some((d) => d.node === '4312:1'), `no drift on 4312:1: ${JSON.stringify(next.drift)}`);
  } finally {
    client.dispose();
  }
});

// The node 4312:1 is cut into 13 + 6 runs (40 units a run, 760 in all). The re-baseline
// carries 4312:1:1 while the game runs it. The game then delivers it: the stock at the facility shows its 520 units, and no fact marks it
// delivered by hand. The re-plan counts the 520 units once, from the WIP or from the stock, so the 6 runs of 4312:1:2 are still made.
test('K2.4 I2: a carried job delivered in game, not hand-marked, is not counted twice, so 4312:1:2 is not dropped', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const FACILITY = 1_040_000_000_001;
  o.input.splits = { '4312:1': { maxProductionLimit: false, thirtyDays: false, maxRuns: 13 } };
  const fuel = o.jobs.find((j) => j.jobId === 7_000_000_002)!;
  o.jobs = [{ ...fuel, runs: 13, status: 'active', endAt: o.now + 3_600_000 }];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: liveOf(o) });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const rev2 = store.getRev(ID, 2)!;
    assert.equal(rev2.basis!.carried['4312:1:1'], 520, `4312:1:1 is carried: ${JSON.stringify(rev2.basis!.carried)}`);

    const at = o.now + 7_200_000;
    const base = liveOf(o, { [FACILITY]: { 4312: 520 } });
    const delivered = { ...base.jobs![0]!, status: 'delivered', completedAt: o.now + 3_700_000 } as JobRow;
    const live: TrackLive = { ...base, now: at, stockAsOf: at, jobsAsOf: at, jobs: [delivered] };
    const marks = store.getFacts(ID).filter((f) => f.kind !== 'job_linked');
    assert.deepEqual(marks, [], 'no fact marks the job delivered by hand');

    const r = await replan(store, client as RebaselineClient, store.getProjectIndex()[0]!, { ok: true, value: live });
    assert.ok(r.ok, `replan: ${JSON.stringify(r)}`);
    const next = await client.track(buildTrackInput(store.getRev(ID, 3)!, store.getFacts(ID), live)) as TrackOut;
    const made = next.plan.jobs.filter((j) => j.typeId === 4312 && j.activity === 1 && j.id !== '4312:1:1').reduce((n, j) => n + j.runs, 0);
    t.diagnostic(`new 4312 runs ${made}; carried ${JSON.stringify(store.getRev(ID, 3)!.basis!.carried)}; drift ${JSON.stringify(next.drift)}`);
    assert.ok(made >= 6, `240 units of 4312 are still to make, the re-plan makes ${made * 40}`);
    assert.ok(!next.drift.some((d) => d.node === '4312:1'), `no drift on 4312:1: ${JSON.stringify(next.drift)}`);
  } finally {
    client.dispose();
  }
});

// The stock is read at o.now; 4312:1:1 starts a minute later and takes its inputs, which the
// old stock read still shows. The re-plan claims none of those units again for 4312:1:2: for each input type it claims at most the stock
// read less what the running job took.
test('K2.5 I3: a job started after the stock read does not have its inputs claimed again by the re-plan', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const FACILITY = 1_040_000_000_001;
  o.input.splits = { '4312:1': { maxProductionLimit: false, thirtyDays: false, maxRuns: 13 } };
  o.jobs = [];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: liveOf(o) });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const rev2 = store.getRev(ID, 2)!;
    const at = o.now + 600_000;
    const row: JobRow = {
      jobId: 7_000_000_301, activity: 1, blueprintTypeId: 4313, productTypeId: 4312, runs: 13, licensedRuns: null, status: 'active',
      startAt: o.now + 60_000, endAt: o.now + 400_000_000, facilityId: FACILITY, placeId: FACILITY, holder: 'char', ownerKey: 'c1',
      installedByCountedCharacter: false,
    } as JobRow;
    const live: TrackLive = { ...liveOf(o), now: at, stockAsOf: o.now, jobsAsOf: at, jobs: [row] };
    type Out = Omit<TrackOut, 'plan'> & { plan: { jobs: (PlanJob & { inputs: { typeId: number; quantity: number }[] })[] } };
    const before = await client.track(buildTrackInput(rev2, [], live, { projectCreatedAt: CREATED })) as Out;
    const job = before.plan.jobs.find((j) => j.id === '4312:1:1')!;
    assert.equal(job.runs, 13, 'the plan job is 13 runs, like the row');
    await store.appendFacts(ID, [fact(at - 1_000, { kind: 'job_linked', jobKey: '4312:1:1', esiJobId: row.jobId })]);

    const r = await replan(store, client as RebaselineClient, store.getProjectIndex()[0]!, { ok: true, value: live }, { projectCreatedAt: CREATED });
    assert.ok(r.ok, `replan: ${JSON.stringify(r)}`);
    const claims = store.getRev(ID, 3)!.basis!.claims;
    const read = o.snapshots.stock;
    const held = (type: number): number => Object.values(read).reduce((n, types) => n + (types[type] ?? 0), 0);
    const over = job.inputs.map((q) => {
      const claimed = claims.filter((c) => c.typeId === q.typeId).reduce((n, c) => n + c.quantity, 0);
      return { typeId: q.typeId, claimed, left: held(q.typeId) - q.quantity };
    });
    t.diagnostic(`inputs of 4312:1:1 ${JSON.stringify(job.inputs)}; claimed vs left ${JSON.stringify(over)}`);
    const twice = over.filter((x) => x.claimed > Math.max(0, x.left));
    assert.deepEqual(twice, [], 'no input the running job took is claimed again');
  } finally {
    client.dispose();
  }
});

// 760 units of 4312 in stock met the node's demand when the project was made, so create.ts
// stored 4312:1 as stock/default. The stock is gone. The drift plan drops default decisions and asks for 19 runs; the re-plan drops them
// too, so it builds the 19 runs instead of buying them, and writes the engine's choices back as explicit decisions. A user decision stays.
test('K2.6 I4: a stock/default decision whose stock is gone is re-planned as a build, and the choices are written back', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const FACILITY = 1_040_000_000_001;
  o.input.decisions = {
    '4312:1': { choice: 'stock', decidedBy: 'default', pinned: false },
    '4247:1': { choice: 'buy', decidedBy: 'user' },
  };
  o.jobs = [];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: liveOf(o, { [FACILITY]: { 4312: 760 } }) });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const rev2 = store.getRev(ID, 2)!;
    const at = o.now + 600_000;
    const live: TrackLive = { ...liveOf(o), now: at, stockAsOf: at, jobsAsOf: at, jobs: [] };
    const before = await client.track(buildTrackInput(rev2, [], live, { projectCreatedAt: CREATED })) as TrackOut;
    assert.ok(!before.plan.jobs.some((j) => j.typeId === 4312), 'the revision takes 4312 from stock');
    assert.ok(before.drift.some((d) => d.node === '4312:1' && d.liveRuns > 0), `the drift asks for 4312 runs: ${JSON.stringify(before.drift)}`);

    const r = await replan(store, client as RebaselineClient, store.getProjectIndex()[0]!, { ok: true, value: live }, { projectCreatedAt: CREATED });
    assert.ok(r.ok, `replan: ${JSON.stringify(r)}`);
    const rev3 = store.getRev(ID, 3)!;
    const decisions = rev3.input.decisions as Record<string, { choice?: string; decidedBy?: string }>;
    t.diagnostic(`rev3 decisions ${JSON.stringify(decisions)}`);
    assert.deepEqual(decisions['4312:1'], { choice: 'build', decidedBy: 'default', pinned: false }, 'the engine\'s choice is written back');
    assert.deepEqual(decisions['4247:1'], { choice: 'buy', decidedBy: 'user' }, 'the user decision stays');
    assert.ok(Object.values(decisions).every((d) => d.choice !== undefined), 'every decision is explicit');
    const next = await client.track(buildTrackInput(rev3, store.getFacts(ID), live, { projectCreatedAt: CREATED })) as TrackOut;
    const made = next.plan.jobs.filter((j) => j.typeId === 4312 && j.activity === 1).reduce((n, j) => n + j.runs, 0);
    assert.equal(made, 19, 'the 19 runs are built, not bought');
    assert.ok(!next.drift.some((d) => d.node === '4312:1'), `no drift on 4312:1: ${JSON.stringify(next.drift)}`);
  } finally {
    client.dispose();
  }
});

// Engine 2.3.0: revision 2 takes 4312 from stock, so it has no 4312 job. An extra 4312 batch is started
// outside the plan after revision 2 was written; then the stock is gone and the re-plan (revision 3) introduces 4312 jobs. Under the
// job floor (the project's createdAt for every job) the extra batch matches or asks for one of them. Revision 3 stores a floor per job
// key, the creation time of the revision that introduced it, so the batch, started before revision 3, is no candidate.
test('K2.10 I10: a batch started outside the plan before a revision is not matched to a job that revision introduced', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const FACILITY = 1_040_000_000_001;
  o.input.decisions = { '4312:1': { choice: 'stock', decidedBy: 'default', pinned: false } };
  o.jobs = [];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: liveOf(o, { [FACILITY]: { 4312: 760 } }) }, { projectCreatedAt: CREATED });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const rev2 = store.getRev(ID, 2)!;
    const at = o.now + 600_000;
    const row: JobRow = {
      jobId: 7_000_000_401, activity: 1, blueprintTypeId: 4313, productTypeId: 4312, runs: 19, licensedRuns: null, status: 'active',
      startAt: o.now + 60_000, endAt: o.now + 400_000_000, facilityId: FACILITY, placeId: FACILITY, holder: 'char', ownerKey: 'c1',
      installedByCountedCharacter: false,
    } as JobRow;
    const live: TrackLive = { ...liveOf(o), now: at, stockAsOf: at, jobsAsOf: at, jobs: [row] };
    const before = await client.track(buildTrackInput(rev2, store.getFacts(ID), live, { projectCreatedAt: CREATED })) as TrackOut;
    assert.ok(!before.plan.jobs.some((j) => j.typeId === 4312), 'revision 2 takes 4312 from stock');

    const r = await replan(store, client as RebaselineClient, store.getProjectIndex()[0]!, { ok: true, value: live }, { projectCreatedAt: CREATED });
    assert.ok(r.ok, `replan: ${JSON.stringify(r)}`);
    const rev3 = store.getRev(ID, 3)!;
    const made = (rev3Plan: TrackOut): string[] => rev3Plan.plan.jobs.filter((j) => j.typeId === 4312 && j.activity === 1).map((j) => j.id);
    type Out = TrackOut & { ask?: { jobKey: string; candidates: number[] }[] };
    const holds = (o2: Out): boolean => o2.jobs.some((j) => j.esiJobId === row.jobId) || (o2.ask ?? []).some((a) => a.candidates.includes(row.jobId));

    // The job floor alone: the batch is matched to, or asked for, a 4312 job revision 3 introduced.
    const { jobFloors: _floors, ...noFloors } = rev3;
    const control = await client.track(buildTrackInput(noFloors as Revision, store.getFacts(ID), live, { projectCreatedAt: CREATED })) as Out;
    assert.ok(made(control).length > 0, 'revision 3 builds 4312');
    assert.ok(holds(control), `without per-job floors the batch is a candidate: ${JSON.stringify({ jobs: control.jobs, ask: control.ask })}`);

    // Each job key's floor is the creation time of the revision that introduced it.
    const floors = rev3.jobFloors ?? {};
    t.diagnostic(`rev2 floors ${JSON.stringify(rev2.jobFloors)}; rev3 floors ${JSON.stringify(floors)}`);
    for (const k of made(control)) assert.equal(floors[k], at, `${k} was introduced by revision 3`);
    const kept = Object.keys(rev2.jobFloors ?? {}).filter((k) => Object.hasOwn(floors, k));
    assert.ok(kept.length > 0, 'revision 3 keeps jobs of revision 2');
    for (const k of kept) assert.equal(floors[k], rev2.jobFloors![k], `${k} keeps its floor`);
    assert.ok(Object.values(rev2.jobFloors ?? {}).includes(CREATED), 'a job revision 1 had keeps the project\'s createdAt');

    const next = await client.track(buildTrackInput(rev3, store.getFacts(ID), live, { projectCreatedAt: CREATED })) as Out;
    assert.equal(holds(next), false, `the batch is no candidate: ${JSON.stringify({ jobs: next.jobs, ask: next.ask })}`);
  } finally {
    client.dispose();
  }
});

// The re-baseline plans the same way: 4312:1 was stock/default when the project was made and the stock is gone at
// the re-baseline, so revision 2 builds the 19 runs, stores the engine's choices and hashes the input it stores.
test('K2 review: the re-baseline drops default decisions too, and stores and hashes the choices it took', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  o.input.decisions = {
    '4312:1': { choice: 'stock', decidedBy: 'default', pinned: false },
    '4247:1': { choice: 'buy', decidedBy: 'user' },
  };
  o.jobs = [];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const live = liveOf(o);
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: live });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const rev2 = store.getRev(ID, 2)!;
    const decisions = rev2.input.decisions as Record<string, { choice?: string; decidedBy?: string }>;
    t.diagnostic(`rev2 decisions ${JSON.stringify(decisions)}`);
    assert.deepEqual(decisions['4312:1'], { choice: 'build', decidedBy: 'default', pinned: false }, 'the engine\'s choice is stored');
    assert.deepEqual(decisions['4247:1'], { choice: 'buy', decidedBy: 'user' }, 'the user decision stays');
    assert.equal(rev2.inputsHash, await inputsHash(rev2.input, rev2.basis), 'the stored input is the hashed one');
    const next = await client.track(buildTrackInput(rev2, store.getFacts(ID), live, { projectCreatedAt: CREATED })) as TrackOut;
    const made = next.plan.jobs.filter((j) => j.typeId === 4312 && j.activity === 1).reduce((n, j) => n + j.runs, 0);
    assert.equal(made, 19, 'the 19 runs are built, not bought');
    assert.ok(!next.drift.some((d) => d.node === '4312:1'), `no drift on 4312:1: ${JSON.stringify(next.drift)}`);
  } finally {
    client.dispose();
  }
});

// The plan on the base lists an own stock place only when the base lists it (its stock was read for the base), then the
// base's other places (place 0 included, as the engine's contract asks); a place the edited input adds that the head's Track never read
// is not a stock place of that plan.
test('K2 review: planOnBase keeps the own places the base lists, then the base\'s other places', async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const own = o.input.stockPlaces as number[];
  assert.ok(own.length >= 2, `the oracle has stock places: ${JSON.stringify(own)}`);
  const UNREAD = 1_040_000_000_999;
  const input = { ...structuredClone(o.input), stockPlaces: [UNREAD, ...own] };
  let params: Record<string, unknown> = {};
  const client = { plan: (p: Record<string, unknown>) => { params = p; return Promise.resolve({}); } } as unknown as PlanClient;
  const base = { stock: {}, stockPlaces: [...own, 0], wip: {}, rows: {}, facts: [] };
  await planOnBase(client, input as PlanInput, liveOf(o), {} as Snapshots, base);
  assert.deepEqual(params.stockPlaces, [...own, 0]);
});

test('U3 check (K1.16): a copy Assets lists that is also the blueprint of a running linked job does not get its runs planned twice', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  // Job 7000000002 (4313 → 4312, 19 runs) is still running at the build site.
  o.jobs = o.jobs.map((j) => (j.jobId === 7_000_000_002 ? { ...j, status: 'active', endAt: o.now + 3_600_000 } : j));
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  try {
    const rb = await rebaseline(store, client as RebaselineClient, entry, { ok: true, value: liveOf(o) });
    assert.ok(rb.ok && rb.rebased, `rebaseline: ${JSON.stringify(rb)}`);
    const live = liveOf(o);
    // The same live sources plus the job's own copy at the job's place, as the ESI blueprints list could show it while installed.
    const copy = { typeId: 4313, kind: 'copy' as const, quantity: 1, me: 10, te: 20, runs: 19, placeId: 1_040_000_000_001, holder: 'char' as const, ownerKey: 'c1', itemKey: 'i1' };
    const withCopy: TrackLive = { ...live, blueprints: [copy] };
    const runsOf = async (lv: TrackLive): Promise<Record<string, number>> => {
      const p = await planReplan(store, client as RebaselineClient, store.getProjectIndex()[0]!, { ok: true, value: lv });
      assert.ok(p.ok, `planReplan: ${JSON.stringify(p)}`);
      const next = await client.track(buildTrackInput(p.draft.rev, store.getFacts(ID), lv, { projectCreatedAt: CREATED })) as TrackOut;
      const out: Record<string, number> = {};
      for (const j of next.plan.jobs) out[`${j.typeId}:${j.activity}`] = (out[`${j.typeId}:${j.activity}`] ?? 0) + j.runs;
      return out;
    };
    const plain = await runsOf(live);
    const copied = await runsOf(withCopy);
    t.diagnostic(`runs without the copy ${JSON.stringify(plain)}, with it ${JSON.stringify(copied)}`);
    assert.equal(plain['4312:1'] ?? 0, 0, 'the running job\'s 19 runs are WIP, not planned again');
    for (const [k, n] of Object.entries(copied)) assert.ok(n <= (plain[k] ?? 0), `${k}: ${n} runs with the copy, ${plain[k] ?? 0} without`);
  } finally {
    client.dispose();
  }
});

test('replan of a revision without split adds the always-on policy', () => {
  const policy = { thirtyDays: true, maxProductionLimit: true };
  assert.deepEqual(liveInput({ targets: [] } as { assistPins?: unknown }, 0, 0).split, policy);
  const own = { thirtyDays: false, maxProductionLimit: false, maxRuns: 5 };
  assert.deepEqual(liveInput({ split: own } as { assistPins?: unknown }, 0, 0).split, own, 'a stored split is kept');
});

test('trackAssign: a pilot whose manufacturing limit in the head is 0 is not offered manufacturing nodes', () => {
  const unit = { '10:1': { member: 'Pilot A', characterId: 1 }, '20:1': { member: 'Pilot B', characterId: 2 } };
  const sk = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5, levels: {} };
  const charSkills = new Map([[1, sk], [2, sk]]);
  const pass1 = {
    nodes: [{ key: '30:1', activity: 1, jobIds: ['30:1:0'] }, { key: '40:11', activity: 11, jobIds: ['40:11:0'] }],
    jobs: [{ id: '30:1:0', typeId: 30, activity: 1, runs: 1, seconds: 100 }, { id: '40:11:0', typeId: 40, activity: 11, runs: 1, seconds: 400 }],
  };
  const hook = (assume: Record<string, unknown> | undefined) => trackAssign({ input: { assignmentUnit: unit }, ...(assume === undefined ? {} : { assume }) } as never, { charSkills })!(pass1, {})!;
  const open = hook(undefined) as Record<string, { characterId: number }>;
  assert.deepEqual([open['40:11']!.characterId, open['30:1']!.characterId], [1, 2], 'no limits: the big reaction node to Pilot A, the manufacturing node to the idle Pilot B');
  const closed = hook({ longestJobS: 86_400, fromSlots: false, slotLimits: { '2': { manufacturing: 0 } } }) as Record<string, { characterId: number }>;
  assert.equal(closed['30:1']!.characterId, 1, 'Pilot B has manufacturing 0: the node stays with Pilot A');
  assert.equal(closed['40:11']!.characterId, 1);
});

test('trackAssign: a pilot whose reactions limit in the head is 0 is not offered reaction nodes, even when idle', () => {
  const unit = { '10:1': { member: 'Pilot A', characterId: 1 }, '20:1': { member: 'Pilot B', characterId: 2 } };
  const sk = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5, levels: {} };
  const charSkills = new Map([[1, sk], [2, sk]]);
  const pass1 = {
    nodes: [{ key: '30:1', activity: 1, jobIds: ['30:1:0'] }, { key: '40:11', activity: 11, jobIds: ['40:11:0'] }],
    jobs: [{ id: '30:1:0', typeId: 30, activity: 1, runs: 1, seconds: 5_000 }, { id: '40:11:0', typeId: 40, activity: 11, runs: 1, seconds: 400 }],
  };
  const hook = (assume: Record<string, unknown> | undefined) => trackAssign({ input: { assignmentUnit: unit }, ...(assume === undefined ? {} : { assume }) } as never, { charSkills })!(pass1, {})!;
  const open = hook(undefined) as Record<string, { characterId: number }>;
  assert.deepEqual([open['30:1']!.characterId, open['40:11']!.characterId], [1, 2], 'no limits: Pilot A takes the big manufacturing node, the idle Pilot B the reaction node');
  const closed = hook({ longestJobS: 86_400, fromSlots: false, slotLimits: { '2': { reactions: 0 } } }) as Record<string, { characterId: number }>;
  assert.equal(closed['30:1']!.characterId, 1);
  assert.equal(closed['40:11']!.characterId, 1, 'Pilot B has reactions 0: the reaction node goes to the busy Pilot A');
});

// Re-plan with changed assumptions, the started count, the new keys, and the Undo writer. A fake engine: Plan and
// Track answer one job per target, `${typeId}:1:1`; Track's records and replanBase rows come from `byRev` by the tracked revision.
const T = T0 + 7_200_000;
const CHAR = 90_000_001;
const iso = (ms: number): string => new Date(ms).toISOString();
type FakeTrack = { record?: unknown[]; rows?: Record<string, number> };
function fakeClient(o: { carried?: Record<string, number>; byRev?: Record<number, FakeTrack>; answer?: (params: Record<string, unknown>) => Record<string, unknown> } = {}): {
  client: ReplanClient; plans: Record<string, unknown>[]; tracks: TrackInput[];
} {
  const plans: Record<string, unknown>[] = [];
  const tracks: TrackInput[] = [];
  const jobsOf = (targets: unknown) => (targets as { typeId: number }[]).map((t) => ({ id: `${t.typeId}:1:1`, typeId: t.typeId, activity: 1, runs: 1 }));
  const client = {
    plan: (p: unknown) => {
      const params = structuredClone(p) as Record<string, unknown>;
      plans.push(params);
      return Promise.resolve({
        engineVersion: '2.3.0', sdeBuild: 's', frozen: { attempts: {}, runCaps: {}, blueprints: {} }, stockTaken: [], nodes: [],
        carried: { ...(o.carried ?? {}) }, jobs: jobsOf(params.targets), ...(o.answer?.(params) ?? {}),
      });
    },
    track: (p: unknown) => {
      const ti = p as TrackInput;
      tracks.push(structuredClone(ti));
      const a = o.byRev?.[ti.revision.rev] ?? {};
      const jobs = jobsOf(ti.input.targets);
      return Promise.resolve({
        plan: { nodes: [], jobs }, jobs: jobs.map((j) => ({ id: j.id, state: 'planned' })), record: a.record ?? [], warnings: [], drift: [],
        replanBase: { stock: {}, stockPlaces: [], wip: {}, rows: a.rows ?? {}, facts: [] },
      });
    },
    recipe: () => Promise.reject(new Error('unused')),
    search: () => Promise.reject(new Error('unused')),
  };
  return { client: client as unknown as ReplanClient, plans, tracks };
}
const liveAt = (extra: Partial<TrackLive> = {}): { ok: true; value: TrackLive } => ({
  ok: true, value: { now: T, skills: SKILLS, stock: [], stockAsOf: T, jobs: [], jobsAsOf: T, ...extra },
});
async function rig(spec: Partial<Spec> = {}): Promise<Store> {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, { id: ID, created: T0, target: 34, ...spec });
  return store;
}
const targetsOf = (...ids: number[]) => ({ targets: ids.map((typeId) => ({ typeId, quantity: 1 })), stockPlaces: [P], reserve: { reserve: true } });
/** What "nothing written" compares: the head, the stored revisions, the fact count. */
const written = (s: Store) => ({ head: s.getProjectIndex().find((e) => e.id === ID)?.headRev, revs: [1, 2, 3, 4, 5].filter((n) => s.getRev(ID, n) !== null), facts: s.getFacts(ID).length });
const SUM1: ProjectEntry['summary'] = { derived: true, asOf: iso(T0), stages: [], jobsTotal: 0 };
/** Revision 2 (n+1) on top of the rig's revision 1, as a saved re-plan leaves it. */
async function addRev2(store: Store, carried: Record<string, number> = { '36:1:1': 1 }): Promise<void> {
  const r1 = store.getRev(ID, 1)!;
  const e = store.getProjectIndex().find((x) => x.id === ID)!;
  await store.addRevision({ ...e, headRev: 2, summary: { ...e.summary, asOf: iso(T0 + 3_600_000) } },
    { ...structuredClone(r1), rev: 2, baseRev: 1, createdAt: T0 + 3_600_000, basis: { ...r1.basis!, carried } });
}
const change = (newKeys: string[], records: Fact[] = []): UndoChange => ({ n: 1, summary: SUM1, newKeys, records });

test('opts.assume caps planOnBase\'s slots from the live read, so a raised limit applies', async () => {
  const head: Assume = { longestJobS: 2_592_000, fromSlots: false, slotLimits: { [String(CHAR)]: { manufacturing: 1 } } };
  const raised: Assume = { ...head, slotLimits: { [String(CHAR)]: { manufacturing: 3 } } };
  const live = liveAt({
    slots: new Map([[CHAR, { manufacturing: 5, science: 0, reactions: 0 }]]),
    busy: new Map([[CHAR, { manufacturing: [100, 200, 300, 400, 500] }]]),
  });
  const snapsOf = (p: Record<string, unknown>) => p.snapshots as { slots: Record<string, { manufacturing: number }>; busyUntil: Record<string, { manufacturing: number[] }> };

  const store = await rig({ assume: head });
  const f = fakeClient();
  const p = await planReplan(store, f.client, { id: ID }, live, {}, { assume: raised });
  assert.ok(p.ok, JSON.stringify(p));
  const s = snapsOf(f.plans[0]!);
  assert.equal(s.slots[String(CHAR)]!.manufacturing, 3, 'the new limit on the live 5, not the head\'s 1');
  // The busy list follows the same cap: under limit 3 of 5 slots the 3 earliest-freeing entries of other work stay; the head's limit
  // would leave [100], beside a slot count of 3.
  assert.deepEqual(s.busyUntil[String(CHAR)]!.manufacturing, [100, 200, 300]);

  const g = fakeClient();
  const q = await planReplan(store, g.client, { id: ID }, live, {});
  assert.ok(q.ok, JSON.stringify(q));
  const h = snapsOf(g.plans[0]!);
  assert.equal(h.slots[String(CHAR)]!.manufacturing, 1, 'without opts.assume the head\'s limit stays');
  assert.deepEqual(h.busyUntil[String(CHAR)]!.manufacturing, [100]);
});

test('started counts linked and delivered keys of revision n once each', async () => {
  const store = await rig({ input: targetsOf(34, 36, 37, 38, 39, 40), carried: { '35:1:1': 1 } });
  let at = T0 + 1000;
  const add = (f: Omit<Fact, 'id' | 'at'>): Fact => fact(at += 1000, f);
  const voided = add({ kind: 'job_linked', jobKey: '38:1:1', esiJobId: 108 });
  await store.appendFacts(ID, [
    add({ kind: 'job_linked', jobKey: '34:1:1', esiJobId: 101 }),
    add({ kind: 'job_linked', jobKey: '34:1:1', esiJobId: 102 }),
    add({ kind: 'delivered_seen', jobKey: '34:1:1', esiJobId: 102 }),
    add({ kind: 'delivered_seen', jobKey: '36:1:1', esiJobId: 106 }),
    add({ kind: 'job_linked', jobKey: '37:1:1', esiJobId: 107 }),
    add({ kind: 'job_unlinked', jobKey: '37:1:1', esiJobId: 107 }),
    voided,
    add({ kind: 'correction', ref: voided.id }),
    add({ kind: 'step_done_manual', step: 'buy:39' }),
    add({ kind: 'step_skipped', jobKey: '40:1:1' }),
    add({ kind: 'job_linked', jobKey: '35:1:1', esiJobId: 105 }),
    add({ kind: 'job_linked', jobKey: '99:1:1', esiJobId: 199 }),
  ]);
  const p = await planReplan(store, fakeClient({ carried: { '35:1:1': 1 } }).client, { id: ID }, liveAt(), {});
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.draft.started, 3, '34 (linked, delivered), 36 (delivered) and the carried 35 (linked); nothing else');
});

test('started counts a link the head Track records but no runner stored', async () => {
  const store = await rig();
  const f = fakeClient({ byRev: { 1: { record: [{ kind: 'job_linked', jobKey: '34:1:1', esiJobId: 201, at: T }] } } });
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {});
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.draft.started, 1);
});

test('newKeys holds the keys n+1 has and n lacks', async () => {
  const store = await rig({ carried: { '35:1:1': 1 } });
  const f = fakeClient({ carried: { '35:1:1': 1, '36:1:1': 1 }, byRev: { 1: { rows: { '36:1:1': 301 } } } });
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {}, { input: targetsOf(34, 37) });
  assert.ok(p.ok, JSON.stringify(p));
  // 36:1:1 is the carried key of a running row no job of n matched: it is linked at save, so the change always asks before an Undo.
  assert.deepEqual(p.draft.newKeys, ['36:1:1', '37:1:1'], 'the shared 34:1:1 and 35:1:1 are not new');
  assert.deepEqual(p.draft.links?.map((l) => [l.jobKey, l.esiJobId]), [['36:1:1', 301]]);
  assert.equal(p.draft.started, 0);
});

test('undoReplan counts n+1\'s new keys that are linked or delivered once each, from the stored facts and the change\'s records', async () => {
  const store = await rig();
  await addRev2(store);
  const r37 = fact(T0 + 4000, { kind: 'job_linked', jobKey: '37:1:1', esiJobId: 602 });
  const r39 = fact(T0 + 5000, { kind: 'job_linked', jobKey: '39:1:1', esiJobId: 604 });
  await store.appendFacts(ID, [
    fact(T0 + 1000, { kind: 'job_linked', jobKey: '34:1:1', esiJobId: 600 }),
    fact(T0 + 2000, { kind: 'job_linked', jobKey: '36:1:1', esiJobId: 601 }),
    fact(T0 + 3000, { kind: 'job_linked', jobKey: '38:1:1', esiJobId: 603 }),
    fact(T0 + 3500, { kind: 'job_unlinked', jobKey: '38:1:1', esiJobId: 603 }),
    r39,
    fact(T0 + 6000, { kind: 'correction', ref: r39.id }),
  ]);
  const before = written(store);
  const r = await undoReplan(store, { id: ID }, change(['36:1:1', '37:1:1', '38:1:1', '39:1:1', '40:1:1'], [r37, r39]), 0, T);
  assert.deepEqual(r, { ok: false, ask: 2 }, '36 (stored link) and 37 (a record whose write failed)');
  assert.deepEqual(written(store), before);
});

test('saveReplan and undoReplan keep a pause and a rename whose write is queued before theirs', async () => {
  for (const change of ['save', 'undo'] as const) {
    const store = await rig();
    if (change === 'undo') await addRev2(store);
    const e = store.getProjectIndex().find((x) => x.id === ID)!, r1 = store.getRev(ID, 1)!;
    const renamed = store.putProjectIndex([{ ...e, name: 'Renamed', priority: 3 }]);
    const paused = store.setStatus(ID, 'paused');
    const link = fact(T0 + 1000, { kind: 'job_linked', jobKey: '34:1:1', esiJobId: 600 });
    const saved = change === 'save'
      ? saveReplan(store, { id: ID, rev: { ...structuredClone(r1), rev: 2, baseRev: 1 }, summary: SUM1, links: [link], records: [], ignoredFacts: [], factCount: 0, started: 0, newKeys: [], capJobs: [] })
      : undoReplan(store, { id: ID }, { n: 1, summary: SUM1, newKeys: [], records: [] }, 0, T);
    await Promise.all([renamed, paused]);
    const r = await saved;
    assert.ok(r.ok, JSON.stringify(r));
    const now = store.getProjectIndex().find((x) => x.id === ID)!;
    assert.deepEqual([now.name, now.priority, now.status, now.headRev], ['Renamed', 3, 'paused', change === 'save' ? 2 : 3], change);
  }
});

test('undoReplan re-reads the head and the facts after inputsHash', async () => {
  const store = await rig();
  await addRev2(store);
  await store.appendFacts(ID, [fact(T0 + 1000, { kind: 'job_linked', jobKey: '36:1:1', esiJobId: 701 })]);
  const keys = ['36:1:1', '37:1:1'];
  let once = true;
  const late = fact(T0 + 2000, { kind: 'job_linked', jobKey: '37:1:1', esiJobId: 702 });
  const linking: Digest = async (b) => {
    if (once) { once = false; await store.appendFacts(ID, [late]); }
    return crypto.subtle.digest('SHA-256', b);
  };
  const before = written(store);
  assert.deepEqual(await undoReplan(store, { id: ID }, change(keys), 1, T, linking), { ok: false, ask: 2 });
  assert.deepEqual(written(store), { ...before, facts: before.facts + 1 }, 'only the digest\'s own fact');

  once = true;
  const moving: Digest = async (b) => {
    if (once) {
      once = false;
      const r2 = store.getRev(ID, 2)!;
      const e = store.getProjectIndex().find((x) => x.id === ID)!;
      await store.addRevision({ ...e, headRev: 3 }, { ...structuredClone(r2), rev: 3, baseRev: 2, createdAt: T });
    }
    return crypto.subtle.digest('SHA-256', b);
  };
  assert.deepEqual(await undoReplan(store, { id: ID }, change(keys), 2, T, moving), { ok: false, state: 'failed', message: REPLAN_MOVED });
  assert.equal(store.getProjectIndex()[0]!.headRev, 3);
  assert.equal(store.getRev(ID, 4), null);
});

test('undoReplan with confirmed below the count writes nothing and returns the count', async () => {
  const store = await rig();
  await addRev2(store);
  await store.appendFacts(ID, [
    fact(T0 + 1000, { kind: 'job_linked', jobKey: '36:1:1', esiJobId: 801 }),
    fact(T0 + 2000, { kind: 'delivered_seen', jobKey: '37:1:1', esiJobId: 802 }),
  ]);
  const before = written(store);
  assert.deepEqual(await undoReplan(store, { id: ID }, change(['36:1:1', '37:1:1']), 1, T), { ok: false, ask: 2 });
  assert.deepEqual(written(store), before);
  const r = await undoReplan(store, { id: ID }, change(['36:1:1', '37:1:1']), 2, T);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.rev.rev, 3);
  assert.deepEqual(written(store), { ...before, head: 3, revs: [1, 2, 3] });
  assert.equal('assume' in r.rev, false, 'n has no assume, so n+2 has none');
  assert.equal('jobFloors' in r.rev, false);
});

test('undoReplan writes revision n+2 as a copy of n', async () => {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  const input = { ...targetsOf(34, 36), assistPins: [{ target: '34:1', characterId: CHAR, startAfter: 7200 }] };
  const basis = { claims: [{ typeId: 34, place: P, quantity: 5 }], carried: { '35:1:1': 2 }, frozen: { attempts: {}, runCaps: {}, blueprints: {} } } as unknown as NonNullable<Revision['basis']>;
  const r1: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: T0, basis, sdeBuild: 'sde-1', engineVersion: '2.3.0', inputsHash: await inputsHash(input, basis),
    input, takenFacts: [createUuid7({ now: () => T0 - 5 })()], jobFloors: { '34:1:1': T0, '36:1:1': T0 + 5 },
    assume: { longestJobS: 86_400, fromSlots: false, slotLimits: { [String(CHAR)]: { manufacturing: 2 } } },
  };
  await store.createProject({ id: ID, name: 'Home', status: 'active', priority: 0, headRev: 1, createdAt: iso(T0), summary: SUM1 }, r1);
  await addRev2(store, {});
  const NOW = T0 + 3_600_000;
  const sum: ProjectEntry['summary'] = { derived: true, asOf: iso(T0 + 1), stages: [], jobsTotal: 2 };
  const r = await undoReplan(store, { id: ID }, { n: 1, summary: sum, newKeys: [], records: [] }, 0, NOW);
  assert.ok(r.ok, JSON.stringify(r));
  const n = store.getRev(ID, 1)!;
  const r3 = store.getRev(ID, 3)!;
  assert.deepEqual([r3.rev, r3.baseRev, r3.createdAt], [3, 2, NOW]);
  for (const k of ['basis', 'assume', 'takenFacts', 'jobFloors', 'sdeBuild', 'engineVersion'] as const) assert.deepEqual(r3[k], n[k], k);
  assert.deepEqual(r3.input.assistPins, [{ target: '34:1', characterId: CHAR, startAfter: 3600 }], 'the pins rebased by the hour since n');
  assert.equal(r3.inputsHash, await inputsHash(r3.input, r3.basis));
  assert.notEqual(r3.inputsHash, n.inputsHash);
  const entry = store.getProjectIndex()[0]!;
  assert.deepEqual([entry.headRev, entry.summary], [3, { ...sum, asOf: iso(NOW) }]);
  // What Track would be sent for n+2 is what it is sent for n, but for the rebased pins: the stored copy, not the fake engine, is compared.
  const sent = (rev: Revision) => { const { input, ...rest } = buildTrackInput(rev, [], liveAt().value); const { assistPins, ...inp } = input as Record<string, unknown>; return { input: inp, rest: { ...rest, revision: undefined }, assistPins }; };
  const [sn, s3] = [sent(n), sent(r3)];
  assert.deepEqual(s3.input, sn.input, 'the sent input equals n\'s');
  assert.deepEqual(s3.rest, sn.rest);
  assert.deepEqual(s3.assistPins, [{ target: '34:1', characterId: CHAR, startAfter: 3600 }]);
  assert.notDeepEqual(s3.assistPins, sn.assistPins, 'the pins are the one thing rebased');
});

test('undoReplan refuses when the head is not n+1 and writes nothing', async () => {
  const store = await rig();
  const before = written(store);
  const moved = { ok: false, state: 'failed', message: REPLAN_MOVED };
  assert.deepEqual(await undoReplan(store, { id: ID }, change([]), 0, T), moved, 'the head is n');
  assert.deepEqual(written(store), before);
  await addRev2(store);
  assert.ok((await undoReplan(store, { id: ID }, change([]), 0, T)).ok);
  const after = written(store);
  assert.deepEqual(await undoReplan(store, { id: ID }, change([]), 0, T), moved, 'a second Undo of the same change');
  assert.deepEqual(written(store), after);
  assert.deepEqual(await undoReplan(store, { id: '01900000-0000-7000-8000-0000000000f9' }, change([]), 0, T),
    { ok: false, state: 'failed', message: 'The project is no longer stored.' });
  assert.deepEqual(written(store), after);
});

test('undoReplan with revision n unreadable writes nothing and returns the read error', async () => {
  const store = await rig();
  await addRev2(store);
  const get = store.getRev.bind(store);
  store.getRev = (id: string, n: number) => (n === 1 ? null : get(id, n));
  const before = written(store);
  assert.deepEqual(await undoReplan(store, { id: ID }, change([]), 0, T), { ok: false, state: 'failed', message: 'The project\'s plan could not be read.' });
  assert.deepEqual(written(store), before);
  // The head is checked before n is read: a change whose n+1 is not the head is refused as moved, even with its n gone.
  assert.deepEqual(await undoReplan(store, { id: ID }, { ...change([]), n: 0 }, 0, T), { ok: false, state: 'failed', message: REPLAN_MOVED });
  assert.deepEqual(written(store), before);
});

test('after Undo the link facts n+1 appended stay stored and each linked ESI job counts once', async () => {
  const store = await rig({ carried: { '35:1:1': 1 } });
  await store.appendFacts(ID, [fact(T0 + 1000, { kind: 'job_linked', jobKey: '35:1:1', esiJobId: 501 })]);
  const sum1 = store.getProjectIndex()[0]!.summary;
  const f = fakeClient({
    carried: { '35:1:1': 1, '36:1:1': 1 },
    byRev: { 1: { rows: { '35:1:1': 501, '36:1:1': 502 } }, 2: { record: [{ kind: 'job_linked', jobKey: '37:1:1', esiJobId: 503, at: T }] } },
  });
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {}, { input: targetsOf(34, 37) });
  assert.ok(p.ok, JSON.stringify(p));
  assert.deepEqual([p.draft.started, p.draft.newKeys], [1, ['36:1:1', '37:1:1']]);
  assert.ok((await saveReplan(store, p.draft)).ok);
  const stored = store.getFacts(ID);
  assert.equal(stored.length, 3, 'the head\'s link, the row link of 36 and the record of 37');

  const c: UndoChange = { n: 1, summary: sum1, newKeys: p.draft.newKeys, records: p.draft.records };
  assert.deepEqual(await undoReplan(store, { id: ID }, c, 0, T + 1000), { ok: false, ask: 2 });
  const r = await undoReplan(store, { id: ID }, c, 2, T + 1000);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(store.getFacts(ID).map((x) => x.id), stored.map((x) => x.id), 'Undo writes no fact and drops none');
  const { links } = foldLinks(store.getFacts(ID));
  assert.deepEqual([...links.values()].sort(), [501, 502, 503], 'each ESI job linked to one key');

  const rev3 = store.getRev(ID, 3)!;
  const track3 = await f.client.track(buildTrackInput(rev3, store.getFacts(ID), liveAt().value));
  assert.deepEqual(carriedCounts(carriedJobs(rev3, track3, store.getFacts(ID), [])), [{ jobKey: '35:1:1', delivered: false }]);
  assert.deepEqual(carriedJobs(rev3, track3, store.getFacts(ID), []).map((j) => [j.jobKey, j.esiJobId]), [['35:1:1', 501]]);

  const g = fakeClient({ carried: { '35:1:1': 1 }, byRev: { 3: { rows: { '35:1:1': 501 } } } });
  const later = await planReplan(store, g.client, { id: ID }, liveAt({ now: T + 2000 }), {});
  assert.ok(later.ok, JSON.stringify(later));
  assert.deepEqual([later.draft.links, later.draft.started, later.draft.newKeys], [[], 1, []], 'the row of 35 is linked once, nothing is new');
});

// The job counts of a Longest job change. Pass 1 (no `splits`) runs one 10-run job of 1,000,000 s; at a 7-day cap pass 2
// splits it, and its answer carries a `job_limit` warning on the node that pass 1 lacked.
const capAnswer = (limit: boolean) => (params: Record<string, unknown>): Record<string, unknown> => (params.splits === undefined
  ? { jobs: [{ id: '34:1:1', typeId: 34, activity: 1, runs: 10, seconds: 1_000_000 }], warnings: [] }
  : {
    jobs: [{ id: '34:1:1', typeId: 34, activity: 1, runs: 6, seconds: 600_000 }, { id: '34:1:2', typeId: 34, activity: 1, runs: 4, seconds: 400_000 }],
    nodes: [{ key: '34:1', typeId: 34, kind: 'manufacture', activity: 1, runs: 10, demand: 10 }],
    warnings: limit ? [{ code: 'job_limit', node: '34:1', severity: 'blocking' }] : [],
  });
const PASS1: JobRow34[] = [{ id: '34:1:1', typeId: 34, activity: 1, runs: 10, seconds: 1_000_000 }];
type JobRow34 = { id: string; typeId: number; activity: number; runs: number; seconds: number };

test('planReplan gives pass 1\'s jobs when the cap changes and none when it does not', async () => {
  const store = await rig();
  const before = written(store);
  const f = fakeClient({ answer: capAnswer(false) });
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {}, { assume: { longestJobS: 604_800, fromSlots: true } });
  assert.ok(p.ok, JSON.stringify(p));
  assert.deepEqual(p.draft.pass1Jobs, PASS1);
  assert.deepEqual(p.draft.capJobs, []);
  const q = await planReplan(store, fakeClient({ answer: capAnswer(false) }).client, { id: ID }, liveAt(), {});
  assert.ok(q.ok, JSON.stringify(q));
  assert.equal('pass1Jobs' in q.draft, false, 'kept splits: pass 1 is not the cap-free plan');
  assert.deepEqual(written(store), before, 'planReplan writes nothing');
});

test('planReplan names a node the cap pushed over the job limit, with its typeId, and writes nothing', async () => {
  const store = await rig();
  const before = written(store);
  const p = await planReplan(store, fakeClient({ answer: capAnswer(true) }).client, { id: ID }, liveAt(), {}, { assume: { longestJobS: 604_800, fromSlots: true } });
  assert.ok(p.ok, JSON.stringify(p));
  assert.deepEqual(p.draft.capJobs, [{ node: '34:1', typeId: 34 }]);
  assert.deepEqual(written(store), before);
});

// A cap whose plan would pass the 5,000 jobs a saved plan holds (TRACK_BOUNDS.jobs) is refused before pass 2 and
// before the Track call that would refuse the revision; an engine too_large from pass 2 is the same refusal with no estimate.
const bigAnswer = (params: Record<string, unknown>): Record<string, unknown> => {
  if (params.splits !== undefined) throw new Error('pass 2 must not run');
  return { jobs: [{ id: '34:1:1', typeId: 34, activity: 1, runs: 6_000, seconds: 6_000 * 3_600 }], warnings: [] };
};

test('W1: planReplan refuses a cap whose plan passes 5,000 jobs, with the estimate, before pass 2, and writes nothing', async () => {
  const store = await rig();
  const before = written(store);
  const f = fakeClient({ answer: bigAnswer });
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {}, { assume: { longestJobS: 3_600, fromSlots: true } });
  assert.deepEqual(p, { ok: false, state: 'failed', message: REPLAN_PLAN_JOBS, planJobs: { jobs: 6_000 } });
  assert.equal(f.plans.length, 1, 'pass 1 only');
  assert.equal(f.tracks.some((t) => t.revision.rev > 1), false, 'no Track call on the new revision');
  assert.deepEqual(written(store), before, 'nothing is written');
});

test('W1: planReplan turns an engine too_large from pass 2 into the same refusal, with no estimate', async () => {
  const store = await rig();
  const before = written(store);
  const f = fakeClient({
    answer: (params) => {
      if (params.splits !== undefined) throw Object.assign(new Error('industry: the answer is larger than the client takes'), { name: 'IndustryError', code: 'too_large' });
      return capAnswer(false)(params);
    },
  });
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {}, { assume: { longestJobS: 604_800, fromSlots: true } });
  assert.deepEqual(p, { ok: false, state: 'failed', message: REPLAN_PLAN_JOBS, planJobs: { jobs: null } });
  assert.equal(f.tracks.some((t) => t.revision.rev > 1), false);
  assert.deepEqual(written(store), before);
});

test('W2: an engine too_large from pass 1 (no cap split) says the plan is too large, not "choose a longer longest job"', async () => {
  const store = await rig();
  const before = written(store);
  const raw = 'industry: the answer is larger than the client takes';
  const f = fakeClient({ answer: () => { throw Object.assign(new Error(raw), { name: 'IndustryError', code: 'too_large' }); } });
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {});
  assert.equal(p.ok, false);
  if (p.ok) return;
  assert.equal(p.message, REPLAN_ENGINE_TOO_LARGE);
  assert.equal(p.message.includes(raw), false, 'not the raw client text');
  assert.equal(p.message.includes('longer longest job'), false, 'no longest-job advice');
  assert.deepEqual(written(store), before);
});

// Every plan is held to the 5,000 jobs a saved plan holds, not only one the longest job cuts.
const manyJobs = (n: number) => (): Record<string, unknown> => ({
  jobs: Array.from({ length: n }, (_, i) => ({ id: `34:1:${i + 1}`, typeId: 34, activity: 1, runs: 1, seconds: 100 })), warnings: [],
});
const KEPT_SPLITS = { ...targetsOf(34), splits: { '34:1': { thirtyDays: true, maxProductionLimit: true, maxRuns: 3 } } };

test('T0b: a re-plan of more than 5,000 jobs names the count and the way out, asks for no Track of the new revision and writes nothing', async () => {
  const store = await rig();
  const before = written(store);
  const f = fakeClient({ answer: manyJobs(5_001) });
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {});
  assert.equal(p.ok, false);
  assert.equal(p.ok ? '' : p.message, 'The plan needs 5,001 jobs; Industry plans at most 5,000. Mark items Buy or split it into several projects.');
  assert.equal(f.tracks.some((t) => t.revision.rev > 1), false, 'no Track call on the new revision');
  assert.deepEqual(written(store), before);
});

test('T0b: a re-plan of exactly 5,000 jobs is planned', async () => {
  const store = await rig();
  const p = await planReplan(store, fakeClient({ answer: manyJobs(5_000) }).client, { id: ID }, liveAt(), {});
  assert.ok(p.ok, JSON.stringify(p).slice(0, 300));
});

test('T0b: with kept splits the longest job made the jobs, so the refusal names the longest job', async () => {
  const store = await rig({ input: KEPT_SPLITS });
  const before = written(store);
  const answer = (params: Record<string, unknown>): Record<string, unknown> => (params.splits === undefined ? manyJobs(3) : manyJobs(5_001))();
  const p = await planReplan(store, fakeClient({ answer }).client, { id: ID }, liveAt(), {});
  assert.deepEqual(p, { ok: false, state: 'failed', message: REPLAN_PLAN_JOBS, planJobs: { jobs: 5_001 } });
  assert.deepEqual(written(store), before);
});

test('kept splits on a quantity that passes 5,000 jobs without them too: the refusal is about the quantity, not the longest job', { timeout: 30_000 }, async () => {
  const store = await rig({ input: KEPT_SPLITS });
  const before = written(store);
  const p = await planReplan(store, fakeClient({ answer: manyJobs(5_001) }).client, { id: ID }, liveAt(), {});
  assert.equal(p.ok, false);
  assert.equal(p.ok ? '' : p.message, 'The plan needs 5,001 jobs; Industry plans at most 5,000. Mark items Buy or split it into several projects.');
  assert.deepEqual(written(store), before);
});

test('kept splits: when the engine client fails on the question without them, that failure is the answer, not the longest job', { timeout: 30_000 }, async () => {
  for (const code of ['timeout', 'unavailable', 'cancelled', 'worker_failed', 'bad_params']) {
    const store = await rig({ input: KEPT_SPLITS });
    const before = written(store);
    const answer = (params: Record<string, unknown>): Record<string, unknown> => {
      if (params.splits === undefined) throw Object.assign(new Error('industry: no answer'), { name: 'IndustryError', code });
      return manyJobs(5_001)();
    };
    const p = await planReplan(store, fakeClient({ answer }).client, { id: ID }, liveAt(), {});
    assert.equal(p.ok, false);
    const message = p.ok ? '' : p.message;
    // The engine's own refusal still says nothing about the quantity, so the longest job is named.
    if (code === 'bad_params') assert.equal(message, REPLAN_PLAN_JOBS); else assert.notEqual(message, REPLAN_PLAN_JOBS, code);
    assert.ok(message !== undefined && message !== '', code);
    assert.doesNotMatch(JSON.stringify(p), /industry:/, code);
    assert.deepEqual(written(store), before);
  }
});

test('previewReplan refuses a pass 1 of more than 5,000 jobs, and one the engine finds too large, in plain words', { timeout: 30_000 }, async () => {
  const store = await rig();
  const many = await previewReplan(store, fakeClient({ answer: manyJobs(5_001) }).client, { id: ID }, liveAt(), {});
  assert.equal(many.ok ? '' : many.message, 'The plan needs 5,001 jobs; Industry plans at most 5,000. Mark items Buy or split it into several projects.');
  const large = await previewReplan(store, fakeClient({ answer: () => { throw Object.assign(new Error('industry: the answer is larger than the client takes'), { name: 'IndustryError', code: 'too_large' }); } }).client, { id: ID }, liveAt(), {});
  assert.equal(large.ok ? '' : large.message, REPLAN_ENGINE_TOO_LARGE);
});

test('T0b: the re-baseline of a revision without a basis refuses more than 5,000 jobs in the same words and writes nothing', async () => {
  const store = await rig();
  const r1 = store.getRev(ID, 1)!;
  await store.addRevision({ ...store.getProjectIndex().find((e) => e.id === ID)!, headRev: 2 }, { ...structuredClone(r1), rev: 2, baseRev: 1, basis: null });
  const before = written(store);
  const entry = store.getProjectIndex().find((e) => e.id === ID)!;
  const r = await rebaseline(store, fakeClient({ answer: manyJobs(5_001) }).client as unknown as RebaselineClient, entry, liveAt());
  assert.equal(r.ok, false);
  assert.equal(r.ok ? '' : (r as { message?: string }).message, 'The plan needs 5,001 jobs; Industry plans at most 5,000. Mark items Buy or split it into several projects.');
  assert.deepEqual(written(store), before);
});

test('previewReplan answers pass 1\'s jobs from one Track and one Plan call and writes nothing', async () => {
  const store = await rig({ input: { ...targetsOf(34), splits: { '34:1': { thirtyDays: true, maxProductionLimit: true, maxRuns: 3 } } } });
  const before = written(store);
  const f = fakeClient({ answer: capAnswer(false) });
  const r = await previewReplan(store, f.client, { id: ID }, liveAt(), {});
  assert.deepEqual(r, { ok: true, pass1Jobs: PASS1 });
  assert.equal(f.tracks.length, 1);
  assert.equal(f.plans.length, 1);
  assert.equal(f.plans[0]!.splits, undefined, 'the stored splits are dropped');
  assert.deepEqual(written(store), before);
});

// A re-plan with changed slot limits and invention levels.
const UNITS = { '34:1': { member: 'Pilot A', characterId: 1 }, '36:1': { member: 'Pilot B', characterId: 2 } };
const twoNodes = () => ({
  nodes: [{ key: '34:1', activity: 1, jobIds: ['34:1:1'] }, { key: '36:1', activity: 1, jobIds: ['36:1:1'] }],
  jobs: [{ id: '34:1:1', typeId: 34, activity: 1, runs: 1, seconds: 100 }, { id: '36:1:1', typeId: 36, activity: 1, runs: 1, seconds: 200 }],
});
const unitPilots = (plans: Record<string, unknown>[]): number[] => {
  const sent = plans.filter((p) => p.assignmentUnit !== undefined).at(-1)?.assignmentUnit as Record<string, { characterId: number }> | undefined;
  return [...new Set(Object.values(sent ?? {}).map((u) => u.characterId))].sort();
};

test('planReplan: opts.assume reaches the load assignment, so a pilot closed to manufacturing gets no node', async () => {
  const store = await rig({ input: { ...targetsOf(34, 36), assignmentUnit: UNITS } });
  const live = liveAt({ charSkills: new Map([[1, SKILLS], [2, SKILLS]]) });
  const open = fakeClient({ answer: twoNodes });
  const p = await planReplan(store, open.client, { id: ID }, live, {});
  assert.ok(p.ok, JSON.stringify(p));
  assert.deepEqual(unitPilots(open.plans), [1, 2], 'the head\'s limits: both pilots get a node');
  const closed = fakeClient({ answer: twoNodes });
  const assume: Assume = { longestJobS: 2_592_000, fromSlots: false, slotLimits: { '2': { manufacturing: 0, reactions: 0 } } };
  const q = await planReplan(store, closed.client, { id: ID }, live, {}, { assume });
  assert.ok(q.ok, JSON.stringify(q));
  assert.deepEqual(unitPilots(closed.plans), [1], 'Pilot B at manufacturing 0 and reactions 0: every node to Pilot A');
});

test('planReplan: opts.assume.invention sets the sent invention levels and keeps the other invention fields', async () => {
  const invention = { enabled: true, decryptorTypeId: 34201, science1: 5, science2: 5, encryption: 5 };
  const store = await rig({ input: { ...targetsOf(34), invention } });
  const f = fakeClient();
  const assume: Assume = { longestJobS: 2_592_000, fromSlots: true, invention: { science1: 2, science2: 3, encryption: 1, fromSkills: false } };
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {}, { assume });
  assert.ok(p.ok, JSON.stringify(p));
  for (const plan of f.plans) assert.deepEqual(plan.invention, { enabled: true, decryptorTypeId: 34201, science1: 2, science2: 3, encryption: 1 });
  assert.deepEqual(p.draft.rev.input.invention, { enabled: true, decryptorTypeId: 34201, science1: 2, science2: 3, encryption: 1 }, 'the revision stores them');
});

test('planReplan: a head without input.invention gets no invention key from opts.assume', async () => {
  const store = await rig();
  const f = fakeClient();
  const assume: Assume = { longestJobS: 2_592_000, fromSlots: true, invention: { science1: 2, science2: 3, encryption: 1, fromSkills: false } };
  const p = await planReplan(store, f.client, { id: ID }, liveAt(), {}, { assume });
  assert.ok(p.ok, JSON.stringify(p));
  for (const plan of f.plans) assert.equal('invention' in plan, false);
  assert.equal('invention' in p.draft.rev.input, false);
});


// A re-plan keeps the project's cost. Track's live read carries no prices, so the re-plan's own plan has no complete
// cost; with a price source the decided revision is priced once, as a re-price prices it, and the card keeps a cost at the new revision.
const HEAD_COST = '76340000000';
const FUT = T + 600_000;
const cell = (typeId: number, price: bigint): PriceCell => ({
  typeId, state: 'depth', pending: false, depth: { ladder: [{ price, qty: 100_000n }], fetchedAt: 'x', expiresAt: new Date(FUT).toISOString(), pages: 1 },
});
/** A Plan answer over types 34 (built) and 35 (bought) whose cost is the sum of the sent snapshot units, complete only when both are priced. */
const pricedAnswer = (params: Record<string, unknown>): Record<string, unknown> => {
  const px = ((params.snapshots as Record<string, unknown> | undefined)?.prices ?? {}) as Record<string, { unit: bigint }>;
  const total = Object.values(px).reduce((a, e) => a + BigInt(e.unit), 0n);
  return {
    nodes: [{ key: '34:1', typeId: 34, kind: 'manufacture', activity: 1, runs: 1, demand: 1 }, { key: '35:0', typeId: 35, kind: 'buy', demand: 1 }],
    totals: { incomplete: !(34 in px && 35 in px), cost: { total } },
  };
};
/** A price source that prices the asked types at 1,000 (34) and 2,000 ISK (35), less the `missing` ones. */
const priceSource = (missing: number[] = []): RepricePrices & { asked: number[][] } => {
  const asked: number[][] = [];
  const f: RepricePrices = async (ids) => {
    asked.push([...ids]);
    return { prices: ids.filter((t) => !missing.includes(t)).map((t) => cell(t, t === 34 ? 1_000n : 2_000n)) };
  };
  return Object.assign(f, { asked });
};
const SLOTS3: Assume = { longestJobS: 2_592_000, fromSlots: false, slotLimits: { [String(CHAR)]: { manufacturing: 3 } } };
const SLOTS1: Assume = { ...SLOTS3, slotLimits: { [String(CHAR)]: { manufacturing: 1 } } };
const slotLive = () => liveAt({ slots: new Map([[CHAR, { manufacturing: 5, science: 0, reactions: 0 }]]) });
/** The rig with a complete priced head: its card shows HEAD_COST. */
async function pricedRig(): Promise<Store> {
  const store = await rig({ assume: SLOTS3 });
  const e = store.getProjectIndex().find((x) => x.id === ID)!;
  assert.ok(await store.patchEntry(ID, { headRev: 1, status: e.status }, { summary: { ...e.summary, costTotal: HEAD_COST } }));
  return store;
}
const pricesOf = (p: Record<string, unknown>): Record<string, unknown> | undefined => (p.snapshots as Record<string, unknown> | undefined)?.prices as Record<string, unknown> | undefined;

test('a re-plan is priced from the order books as they are held; only Re-price takes a newer file', async () => {
  const store = await pricedRig();
  const f = fakeClient({ answer: pricedAnswer });
  const asked: string[] = [];
  const read = (where: string) => async (_: unknown, o?: { newer?: boolean }): Promise<void> => { asked.push(`${where}${o?.newer === true ? ' newer' : ''}`); };
  const one = cell(34, 1_000n), two = cell(35, 2_000n);
  const src = cachePrices({
    hub: () => 'jita', timer: { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
    cache: { request: read('hub'), cell: (t: number) => (t === 34 ? one : two), requestMarket: (_m: unknown, ids: readonly number[], o?: { newer?: boolean }) => read('market')(ids, o), marketCell: () => undefined },
  });
  const p = await planReplan(store, f.client, { id: ID }, slotLive(), {}, { assume: SLOTS1 }, undefined, src);
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.draft.summary.costTotal, '3000');
  assert.deepEqual(asked, ['hub'], 'the held books');
  asked.length = 0;
  const r = await reprice(store, f.client, { id: ID }, slotLive(), { v: 1, side: 'sell', hub: 'jita' } as never, {}, undefined, src);
  assert.deepEqual(asked, ['hub newer'], JSON.stringify(r));
});

test('Q7a: a Slots change priced by the source keeps a cost on the draft and on the saved card', async () => {
  const store = await pricedRig();
  const f = fakeClient({ answer: pricedAnswer });
  const src = priceSource();
  const p = await planReplan(store, f.client, { id: ID }, slotLive(), {}, { assume: SLOTS1 }, undefined, src);
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(typeof p.draft.summary.costTotal, 'string');
  assert.equal(p.draft.summary.costTotal, '3000', 'the priced plan\'s cost: 1,000 for 34 plus 2,000 for 35');
  assert.notEqual(p.draft.summary.costTotal, HEAD_COST);
  assert.deepEqual(src.asked, [[34, 35]], 'the source is asked once, for the plan\'s types');
  const priced = f.plans.filter((x) => pricesOf(x) !== undefined);
  assert.equal(priced.length, 1, 'one priced Plan call');
  assert.equal(f.plans.at(-1) === priced[0], true, 'the priced call is the last Plan call');
  const saved = await saveReplan(store, p.draft);
  assert.ok(saved.ok, JSON.stringify(saved));
  assert.equal(store.getProjectIndex().find((e) => e.id === ID)!.summary.costTotal, '3000');
});

test('Q7a: a source that leaves a type unpriced drops the cost, never keeps the head\'s', async () => {
  const store = await pricedRig();
  const src = priceSource([35]);
  const p = await planReplan(store, fakeClient({ answer: pricedAnswer }).client, { id: ID }, slotLive(), {}, { assume: SLOTS1 }, undefined, src);
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(src.asked.length, 1, 'the revision was priced');
  assert.equal('costTotal' in p.draft.summary, false, 'an incomplete priced plan has no cost');
  assert.ok(await saveReplan(store, p.draft).then((r) => r.ok));
  const e = store.getProjectIndex().find((x) => x.id === ID)!;
  assert.equal(e.headRev, 2);
  assert.equal('costTotal' in e.summary, false, 'not the head\'s old 76.34 B');
});

test('Q7b (f): a re-plan whose price reads did not land stores no cost and is not refused', async () => {
  for (const reads of [{ missing: ['fees'] }, { missing: ['home', 'volumes'] }, { feesRefused: ['Pilot A and Pilot B disagree.'] }]) {
    const store = await pricedRig();
    const asked: number[][] = [];
    const src: RepricePrices = async (ids) => {
      asked.push([...ids]);
      return { prices: ids.map((t) => cell(t, t === 34 ? 1_000n : 2_000n)), ...reads } as Awaited<ReturnType<RepricePrices>>;
    };
    const f = fakeClient({ answer: pricedAnswer });
    const p = await planReplan(store, f.client, { id: ID }, slotLive(), {}, { assume: SLOTS1 }, undefined, src);
    assert.ok(p.ok, JSON.stringify(p));
    assert.equal(asked.length, 1, `the source was asked (${JSON.stringify(reads)})`);
    assert.equal('costTotal' in p.draft.summary, false, `no cost from reads that did not land (${JSON.stringify(reads)})`);
    assert.equal(f.plans.some((x) => pricesOf(x) !== undefined), false, 'no priced Plan call is made on partial reads');
    const saved = await saveReplan(store, p.draft);
    assert.ok(saved.ok, JSON.stringify(saved));
    const e = store.getProjectIndex().find((x) => x.id === ID)!;
    assert.equal(e.headRev, 2);
    assert.equal('costTotal' in e.summary, false, 'neither a partial cost nor the head\'s old one');
  }
});

test('Q7a: jobs the priced plan would change drop the cost', async () => {
  const store = await pricedRig();
  const f = fakeClient({ answer: (params) => ({ ...pricedAnswer(params), ...(pricesOf(params) === undefined ? {} : { jobs: [{ id: '34:1:9', typeId: 34, activity: 1, runs: 1 }] }) }) });
  const src = priceSource();
  const p = await planReplan(store, f.client, { id: ID }, slotLive(), {}, { assume: SLOTS1 }, undefined, src);
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(src.asked.length, 1);
  assert.equal('costTotal' in p.draft.summary, false);
});

test('Q7a: without a price source a re-plan has no cost and makes no priced call; the revision is the same either way', async () => {
  const plain = fakeClient({ answer: pricedAnswer });
  const p = await planReplan(await pricedRig(), plain.client, { id: ID }, slotLive(), {}, { assume: SLOTS1 });
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal('costTotal' in p.draft.summary, false);
  assert.equal(plain.plans.some((x) => pricesOf(x) !== undefined), false, 'no Plan call is priced');
  // The cost's own bare plan (the first Plan call after today's) answers one more built node, whose default decision the
  // revision's input lacks: pricing writes the decisions out on its own copy, so that node never reaches the stored revision.
  const n = plain.plans.length;
  const EXTRA = { key: '34:11', typeId: 34, kind: 'manufacturing', activity: 1, runs: 1, demand: 1 };
  const extra: { client: ReplanClient; plans: Record<string, unknown>[] } = fakeClient({ answer: (params) => {
    const a = pricedAnswer(params);
    return extra.plans.length - 1 === n ? { ...a, nodes: [...(a.nodes as unknown[]), EXTRA] } : a;
  } });
  const q = await planReplan(await pricedRig(), extra.client, { id: ID }, slotLive(), {}, { assume: SLOTS1 }, undefined, priceSource());
  assert.ok(q.ok, JSON.stringify(q));
  assert.equal(extra.plans.length, n + 2, 'the cost is priced with two Plan calls after today\'s');
  assert.equal('34:11' in ((q.draft.rev.input as { decisions?: Record<string, unknown> }).decisions ?? {}), false, 'the cost plan\'s node is not stored');
  assert.equal(JSON.stringify(q.draft.rev), JSON.stringify(p.draft.rev), 'pricing changes only the summary, never the stored revision');
  const { costTotal, ...rest } = q.draft.summary;
  assert.equal(costTotal, '3000');
  assert.equal(JSON.stringify(rest), JSON.stringify(p.draft.summary), 'the rest of the summary is today\'s');
});

// ---- the mark of the total (summary.costLacks) ----
/** `pricedAnswer` that buys both types. */
const boughtAnswer = (params: Record<string, unknown>): Record<string, unknown> => ({ ...pricedAnswer(params), buyList: [{ typeId: 34, quantity: 1 }, { typeId: 35, quantity: 1 }] });
/** `priceSource()` with the order books of `out` not read: the hub's estimate prices them. */
const booksOut = (...out: number[]): RepricePrices => async (ids) => ({ prices: ids.map((t) => (out.includes(t)
  ? { typeId: t, state: 'estimate', pending: true, estimate: { unit: 500n, asOf: 'x', hub: 'jita' } } : cell(t, t === 34 ? 1_000n : 2_000n))) });
/** The priced rig whose total misses 7 books and 2 formulas. */
async function markedRig(): Promise<Store> {
  const store = await pricedRig();
  const e = store.getProjectIndex().find((x) => x.id === ID)!;
  assert.ok(await store.patchEntry(ID, { headRev: 1, status: e.status }, { summary: { ...e.summary, costLacks: { books: 7, formulas: 2 } } }));
  return store;
}
const cardOf = (s: Store) => s.getProjectIndex().find((e) => e.id === ID)!.summary;

test('a re-plan marks its new total by its own reads, and an Undo brings the old total back with its mark', async () => {
  for (const [out, want] of [[[], undefined], [[35], { books: 1 }], [[34, 35], { books: 2 }]] as const) {
    const store = await markedRig();
    const was = structuredClone(cardOf(store));
    const p = await planReplan(store, fakeClient({ answer: boughtAnswer }).client, { id: ID }, slotLive(), {}, { assume: SLOTS1 }, undefined, booksOut(...out));
    assert.ok(p.ok, JSON.stringify(p));
    assert.deepEqual(p.draft.summary.costLacks, want);
    assert.equal('costLacks' in p.draft.summary, want !== undefined);
    assert.ok(await saveReplan(store, p.draft).then((r) => r.ok));
    assert.deepEqual(cardOf(store).costLacks, want);
    const u = await undoReplan(store, { id: ID }, { n: 1, summary: was, newKeys: [], records: [] }, 0, T + 60_000);
    assert.ok(u.ok, JSON.stringify(u));
    assert.deepEqual(cardOf(store), { ...was, asOf: iso(T + 60_000) });
  }
});

test('a re-plan without a known total has no mark, with prices that did not come or without a source', async () => {
  for (const src of [priceSource([35]), undefined]) {
    const store = await markedRig();
    const p = await planReplan(store, fakeClient({ answer: boughtAnswer }).client, { id: ID }, slotLive(), {}, { assume: SLOTS1 }, undefined, src);
    assert.ok(p.ok, JSON.stringify(p));
    assert.ok(await saveReplan(store, p.draft).then((r) => r.ok));
    assert.deepEqual(['costTotal' in cardOf(store), 'costLacks' in cardOf(store)], [false, false]);
  }
});
