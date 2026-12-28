// Project creation: the draft and one Plan answer become revision 1 and the index entry.
// The revision holds the plan input only: user choices, ESI ids and the decisions the engine took, never a snapshot, a skill level,
// a job row or a price.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeStorage } from './fakes/storage.js';
import { parseAnswer } from './fakes/engine.js';
import { stockRow } from './fakes/assets.js';
import { AVATAR, NOW, PLACE, PROFILE, goldenDraft, goldenLive } from './fakes/plan-golden.js';
import { Store } from '../src/store/store.js';
import { isUuid7 } from '../src/store/uuid7.js';
import { STORE_FULL_TEXT } from '../src/store/budget.js';
import { PLAN_INPUT_KEYS, PLAN_OUTPUT_KEYS } from '../src/store/schema.js';
import type { ProjectEntry, Revision, WizardDraft } from '../src/store/schema.js';
import { planOnce } from '../src/plan/run.js';
import type { PlanClient } from '../src/plan/run.js';
import type { LabelClient } from '../src/plan/labels.js';
import { buildSnapshots } from '../src/plan/snapshots.js';
import type { Live } from '../src/plan/snapshots.js';
import type { PriceCell } from '../src/prices/cache.js';
import { inputsHash } from '../src/plan/canonical.js';
import type { BlueprintRow } from '../src/assets/types.js';
import { createFromDraft, explicitDecisions, planSummary, usedBlueprints, wizardCreate } from '../src/project/create.js';
import type { CreateDraft } from '../src/project/create.js';

const PLAN_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'plan');
const ENGINE_HELPER = join(PLAN_FIXTURES, '..', '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');

type Node = { key: string; kind: string; typeId?: number; rebuildKey?: string; demand?: number | bigint; stock?: number | bigint; runs?: number | bigint };
type Job = { id: string; blueprintTypeId: number; me: number; te: number };
type Result = { nodes: Node[]; jobs: Job[]; totals: { incomplete?: boolean; cost: { total: number | bigint } }; makespan: number; engineVersion: string; sdeBuild: string };

/** The golden Avatar answer of the real engine (test/fixtures/plan/native.ndjson, id plan-avatar). */
function avatarResult(): Result {
  const lines = readFileSync(join(PLAN_FIXTURES, 'native.ndjson'), 'utf8').split('\n').filter((l) => l !== '');
  const a = lines.map(parseAnswer).find((x) => x.id === 'plan-avatar');
  assert.ok(a?.ok === true, 'the fixture holds the plan-avatar answer');
  return a.result as Result;
}

const EMPTY_FROZEN = { attempts: {}, runCaps: {}, blueprints: {} };
const withFrozen = (p: Record<string, unknown>, r: unknown): unknown =>
  ('frozen' in p && typeof r === 'object' && r !== null && !('frozen' in r) ? { ...r, frozen: structuredClone(EMPTY_FROZEN) } : r);

type Groups = Record<number, { group: number; category: number }>;
/** A plan client with fake labels: Recipe names every type `T<id>`; Search finds only the types `groups` lists. */
const fakeClient = (result: () => unknown, groups: Groups = {}): PlanClient & LabelClient & { calls: Record<string, unknown>[] } => {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    // The engine answers `frozen` only to a call that sends one (engine 2.1.0); the fixture answers were made without.
    plan: (p) => { calls.push(p); return Promise.resolve(withFrozen(p, result())); },
    recipe: ({ typeId }) => Promise.resolve({ name: `T${typeId}` }),
    search: ({ text }) => {
      const id = Number(text.slice(1));
      const g = groups[id];
      return Promise.resolve(g === undefined ? [] : [{ typeId: id, group: g.group, category: g.category }]);
    },
  };
};

/** A recording storage: every written value as the host stores it. */
function recording(s = new FakeStorage()): { s: FakeStorage; writes: string[] } {
  const writes: string[] = [];
  const set = s.set.bind(s);
  s.set = (p) => { writes.push(`${p.key}=${JSON.stringify(p.value)}`); return set(p); };
  return { s, writes };
}

const clock = (t = NOW) => ({ now: () => t });
/** The pilots own every reaction formula (`formulas: []`), so the project total is the engine's. */
const draftOf = (over: Partial<CreateDraft> = {}): CreateDraft => {
  const g = goldenDraft();
  return { name: 'Avatar run', input: structuredClone(g.input) as Record<string, unknown>, profiles: g.profiles, formulas: [], ...over };
};
const storedDraft: WizardDraft = {
  v: 1, step: 7, savedAt: '2026-12-04T12:00:00.000Z', name: 'Avatar run', input: { targets: [{ typeId: AVATAR, quantity: 1 }] },
  picks: { placeIds: [PLACE], characterIds: [], groupProfiles: {} },
};

async function created(o: { live?: Live; result?: () => unknown; draft?: CreateDraft; storage?: FakeStorage; now?: number; groups?: Groups } = {}) {
  const storage = o.storage ?? new FakeStorage({ initial: { 'wizard:draft': storedDraft } });
  const store = await Store.open(storage, { now: clock(o.now).now });
  const client = fakeClient(o.result ?? avatarResult, o.groups);
  const live = o.live ?? (await goldenLive());
  const r = await createFromDraft(o.draft ?? draftOf(), { store, client, live, clock: clock(o.now) });
  return { r, store, storage, client };
}

const revOf = (store: Store, r: { ok: boolean; id?: string }): Revision => {
  assert.ok(r.ok && typeof r.id === 'string', `created: ${JSON.stringify(r)}`);
  const rev = store.getRev(r.id, 1);
  assert.ok(rev !== null, 'revision 1 is stored');
  return rev;
};

const MAKES = new Set(['manufacturing', 'reaction', 'schematic']);
/** The golden Avatar's component jobs (SDE groups 334, 332, 1136) and capital-component jobs (873, 913) in the real engine's plan. */
const GOLDEN_COMPONENT_JOBS = 14;
const GOLDEN_CAPITAL_JOBS = 18;

// ---- privacy ----

test('privacy: revision 1 holds plan input keys only, and no written byte carries stock, skills, job rows or prices', async () => {
  const live: Live = {
    ...(await goldenLive()),
    stock: [stockRow(2870, PLACE, 4_242_421)],
    prices: [{ typeId: 34, state: 'estimate', pending: false, estimate: { unit: 7_777_771n, asOf: '2026-12-04T11:00:00.000Z', hub: 'jita' } }],
    ownPrices: { '36': '9123457' },
    adjustedPrices: new Map([[34, 8_181_817n]]),
    indices: { 30000142: { 1: 431 } },
  };
  const { s, writes } = recording(new FakeStorage({ initial: { 'wizard:draft': storedDraft } }));
  const { r, store, client } = await created({ live, storage: s });
  const rev = revOf(store, r);

  // The live data did reach the engine, so its absence below means something.
  const sent = JSON.stringify(client.calls[0], (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  for (const v of ['4242421', '7777771', '9123457', '8181817', '"advancedIndustry"', '"indices"', '"adjustedPrices"']) assert.ok(sent.includes(v), `the call carries ${v}`);

  assert.deepEqual(Object.keys(rev).sort(), ['baseRev', 'basis', 'createdAt', 'engineVersion', 'id', 'input', 'inputsHash', 'rev', 'sdeBuild']);
  const allowed = new Set<string>(PLAN_INPUT_KEYS.filter((k) => k !== 'skills'));
  for (const k of Object.keys(rev.input)) assert.ok(allowed.has(k), `input key ${k} is a plan input other than skills`);

  // A value may sit JSON-escaped inside a string (a name, a stored text): scan the unescaped bytes too. The basis is
  // stored by design: its claims are bounded by demand, so the live stock row's number must not appear even there (raw scan);
  // its own key names are left out of the key scan below.
  const raw = writes.join('\n').replaceAll('\\"', '"');
  const basisText = JSON.stringify(rev.basis);
  assert.ok(rev.basis !== null && raw.includes(basisText), 'the basis was written');
  for (const b of ['4242421', '7777771', '9123457', '8181817', '"skills"', '"levels"', '"jobs"']) assert.ok(!raw.includes(b), `not even the basis carries ${b}`);
  const bytes = raw.replaceAll(basisText, '"<basis>"');
  assert.ok(writes.some((w) => w.startsWith(`proj:${rev.id}:rev:1=`)), 'the revision write was recorded');
  const banned = [
    '4242421', '7777771', '9123457', '8181817',                          // stock, price, own price, adjusted price
    '"skills"', '"advancedIndustry"', '"levels"', '"science":', '11433', // the skills shape
    '"jobs"', '"start"', '"end"', '"blueprintTypeId"', '"attempts"',     // job rows
    '"snapshots"', '"adjustedPrices"', '"indices"', '"stock":', '"wip"', '"demand"', '"slots"', '"prices"', '"ladder"', '"unit"',
  ];
  for (const b of banned) assert.ok(!bytes.includes(b), `no write carries ${b}`);
  for (const k of PLAN_OUTPUT_KEYS) {
    if (k === 'targets' || k === 'engineVersion' || k === 'sdeBuild') continue;
    assert.ok(!bytes.includes(`"${k}":`), `no write carries the plan output key ${k}`);
  }
  assert.ok(!/"\d+:\d+:\d+"/.test(bytes), 'no job id is written');
  for (const j of avatarResult().jobs) assert.ok(!bytes.includes(j.id), `the job id ${j.id} is not written`);
});

test('M8 T3.5 (D8): the wizard\'s accepted pins, relative to the live read\'s now, are stored relative to revision 1\'s createdAt', async () => {
  const pins = [{ target: 'hull-assembly', characterId: 90000001, startAfter: 7200 }, { target: 'reactions', characterId: 90000002, startAfter: 300 }];
  const draft = draftOf();
  const { assignmentUnit: _unit, ...rest } = draft.input as Record<string, unknown>;
  draft.input = { ...rest, assistPins: pins } as typeof draft.input;
  // The live read was taken at NOW; Create runs 600 s later.
  const { r, store } = await created({ draft, now: NOW + 600_000 });
  assert.ok(r.ok, r.ok ? '' : r.text);
  const rev = store.getRev(r.id, 1)!;
  assert.equal(rev.createdAt, NOW + 600_000);
  assert.deepEqual(rev.input.assistPins, [{ target: 'hull-assembly', characterId: 90000001, startAfter: 6600 }, { target: 'reactions', characterId: 90000002 }]);
  assert.equal(rev.input.assignmentUnit, undefined);
});

test('revision 1: createdAt is the clock in integer ms, the basis of the answer, baseRev null, engine and SDE from the answer; the index entry is derived', async () => {
  // A complete plan (the golden one lacks adjusted prices, so its fees are missing and its totals incomplete).
  const { r, store } = await created({ result: () => { const x = avatarResult(); x.totals.incomplete = false; return x; } });
  const rev = revOf(store, r);
  assert.ok(isUuid7(rev.id));
  assert.equal(rev.rev, 1);
  assert.equal(rev.baseRev, null);
  assert.deepEqual(rev.basis, { claims: (avatarResult() as unknown as { stockTaken: unknown[] }).stockTaken, carried: {}, frozen: EMPTY_FROZEN });
  assert.ok(Number.isInteger(rev.createdAt) && rev.createdAt === NOW, `createdAt ${rev.createdAt}`);
  const pins = await import(pathToFileURL(ENGINE_HELPER).href);
  assert.equal(rev.engineVersion, pins.ENGINE_VERSION, 'from the plan fixture answer, regenerated on the pinned engine');
  assert.equal(rev.sdeBuild, pins.SDE_BUILD);
  const res = avatarResult();
  const idx = store.getProjectIndex();
  assert.equal(idx.length, 1);
  const e = idx[0] as ProjectEntry;
  assert.deepEqual(e, {
    id: rev.id, name: 'Avatar run', status: 'active', priority: 0, headRev: 1, createdAt: new Date(NOW).toISOString(),
    summary: {
      derived: true, asOf: new Date(NOW).toISOString(), costTotal: String(res.totals.cost.total),
      // Every bought type but 34, whose order book was read, and 36, which has an own price.
      costLacks: { books: new Set((res as unknown as { buyList: Array<{ typeId: number }> }).buyList.map((b) => b.typeId).filter((t) => t !== 34 && t !== 36)).size },
      finishAt: new Date(NOW + res.makespan * 1000).toISOString(),
      // The 2.1.0 answer names every node with its group and category, so the 32 manufactured parts get their stage.
      stages: [
        { kind: 'reactions', done: 0, total: 33 }, { kind: 'components', done: 0, total: GOLDEN_COMPONENT_JOBS },
        { kind: 'capital-components', done: 0, total: GOLDEN_CAPITAL_JOBS }, { kind: 'hull-assembly', done: 0, total: 1 },
      ], qty: 1, targetCount: 1, jobsTotal: 66,
    },
  });
});

// ---- the card summary: stages, qty, targetCount, jobsTotal ----

test('C16 summary (M8 T1.3, D2): jobs per stage in C8 order from the engine node.stage, done 0, empty stages left out, a node with no stage only in jobsTotal', async () => {
  const result = () => ({
    engineVersion: '2.2.0', sdeBuild: '3682781_20261110', makespan: 60,
    nodes: [
      { key: '12034:1', kind: 'manufacturing', typeId: 12034, depth: 0, runs: 10, stage: 'hull-assembly' },
      { key: '601:1', kind: 'manufacturing', typeId: 601, depth: 1, runs: 1, stage: 'components' },
      { key: '602:1', kind: 'manufacturing', typeId: 602, depth: 1, runs: 4, stage: 'components' },
      { key: '603:1', kind: 'manufacturing', typeId: 603, depth: 1, runs: 2, stage: 'capital-components' },
      { key: '604:1', kind: 'manufacturing', typeId: 604, depth: 1, runs: 2 },   // group 334 in the groups below, but no engine stage: none
      { key: '605:11', kind: 'reaction', typeId: 605, depth: 2, runs: 3, stage: 'reactions' },
      { key: '606:0', kind: 'schematic', typeId: 606, depth: 2, runs: 1, stage: 'pi' },
      { key: '12035:8', kind: 'invention', typeId: 12035, depth: 1, runs: 3, stage: 'invention' },
      { key: '999:5', kind: 'copy', typeId: 999, depth: 2, runs: 3, stage: 'invention' },
      { key: '998:1', kind: 'manufacturing', typeId: 998, depth: 2, runs: 1, stage: 'not-a-stage' },
      { key: '34:0', kind: 'leaf', typeId: 34, depth: 3, runs: 0 },
    ],
    jobs: [
      '12034:1:1', '12034:1:2', '601:1:1', '602:1:1', '602:1:2', '603:1:1', '604:1:1', '604:1:2', '605:11:1', '605:11:2', '605:11:3',
      '606:0:1', '12035:8:1', '999:5:1', '999:5:2', '998:1:1',
    ].map((id) => ({ id, blueprintTypeId: 1, me: 0, te: 0 })),
    totals: { cost: { total: 1 } },
  });
  // The groups would have put 604 in components under the old plugin table; the engine stage is the only source now.
  const groups: Groups = { 601: { group: 26, category: 6 }, 602: { group: 334, category: 17 }, 603: { group: 913, category: 17 }, 604: { group: 334, category: 17 } };
  const draft = draftOf();
  draft.input.targets = [{ typeId: 12034, quantity: 10 }];
  draft.input.pi = 'bought';
  const { r, store } = await created({ result, draft, groups });
  assert.ok(r.ok);
  const s = store.getProjectIndex()[0]!.summary;
  assert.deepEqual(s.stages, [
    { kind: 'invention', done: 0, total: 3 }, { kind: 'pi', done: 0, total: 1 }, { kind: 'reactions', done: 0, total: 3 },
    { kind: 'components', done: 0, total: 3 }, { kind: 'capital-components', done: 0, total: 1 }, { kind: 'hull-assembly', done: 0, total: 2 },
  ]);
  assert.equal(s.jobsTotal, 16, 'the jobs of the stage-less node and of the unknown stage count only here');
  assert.equal(s.qty, 10);
  assert.equal(s.targetCount, 1);
});

test('M8 T1.3: a stored M7 project (engine 2.1.0 summary with stage counts) still validates and its card renders the stages', async () => {
  const { store, storage } = await created({});
  const e = store.getProjectIndex()[0]!;
  const m7: ProjectEntry = { ...e, summary: { ...e.summary, stages: [{ kind: 'reactions', done: 2, total: 33 }, { kind: 'hull-assembly', done: 0, total: 1 }] } };
  await store.putProjectIndex([m7]);
  const again = await Store.open(storage, { now: clock().now });
  assert.deepEqual(again.getProjectIndex(), [m7], 'the stored M7 entry reopens as it was, nothing quarantined');
});

test('createFromDraft: a plan of more than 5,000 jobs creates no project, keeps the draft and says what to do (IND-CLARITY T0b)', async () => {
  const jobs = Array.from({ length: 5_001 }, (_, i) => ({ id: `34:1:${i + 1}`, typeId: 34, activity: 1, runs: 1, seconds: 100 }));
  const { r, store } = await created({ result: () => ({ ...(avatarResult() as Record<string, unknown>), jobs }) });
  assert.equal(r.ok, false);
  assert.equal(r.ok ? '' : r.text, 'The plan needs 5,001 jobs; Industry plans at most 5,000. Mark items Buy, lower the quantity or split it into several projects.');
  assert.deepEqual(store.getProjectIndex(), []);
  assert.notEqual(store.getDraft(), null, 'the draft stays');
});

test('createFromDraft: revision 1 stores the draft\'s assume as a copy', async () => {
  const assume = { longestJobS: 3600, fromSlots: false, slotLimits: { '90000001': { manufacturing: 2 } } } as never;
  const { r, store } = await created({ draft: draftOf({ assume }) });
  const rev = revOf(store, r);
  assert.deepEqual(rev.assume, assume);
  assert.notEqual(rev.assume, assume, 'a copy, not the draft\'s object');
});

test('createFromDraft: without assume, revision 1 has none', async () => {
  const { r, store } = await created();
  assert.equal('assume' in revOf(store, r), false);
});

test('C16 summary: several targets store targetCount and no qty; a plan with no job stores no stage and jobsTotal 0', async () => {
  const draft = draftOf();
  draft.input.targets = [{ typeId: AVATAR, quantity: 1 }, { typeId: 12034, quantity: 4 }, { typeId: 645, quantity: 2 }];
  const a = await created({ draft });
  const s = a.store.getProjectIndex()[0]!.summary;
  assert.equal(s.targetCount, 3);
  assert.equal('qty' in s, false, 'no quantity is made up for several targets');
  const none = () => ({ engineVersion: '2.0.0', sdeBuild: '3682781_20261110', nodes: [{ key: '34:0', kind: 'leaf', typeId: 34, depth: 0, runs: 0 }], jobs: [], totals: {} });
  // Create refuses a plan with no job, so the summary of one is read from planSummary itself.
  const t = planSummary(none(), { targets: [{ typeId: AVATAR, quantity: 1 }] });
  assert.deepEqual([t.stages, t.jobsTotal, t.qty, t.targetCount], [[], 0, 1, 1]);
});

test('C16 summary: the golden Avatar through the real engine and its labels; rebuilt from revision 1 and one Plan call it is equal', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient();
  try {
    const live = await goldenLive();
    const store = await Store.open(new FakeStorage(), { now: clock().now });
    const r = await createFromDraft(draftOf(), { store, client, live, clock: clock() });
    const rev = revOf(store, r);
    const s = store.getProjectIndex()[0]!.summary;
    const first = (await planOnce(client, goldenDraft(), live)).result as Result;
    const reactionJobs = first.jobs.filter((j) => j.id.split(':')[1] === '11').length;
    assert.deepEqual(s.stages, [
      { kind: 'reactions', done: 0, total: reactionJobs }, { kind: 'components', done: 0, total: GOLDEN_COMPONENT_JOBS },
      { kind: 'capital-components', done: 0, total: GOLDEN_CAPITAL_JOBS }, { kind: 'hull-assembly', done: 0, total: 1 },
    ]);
    assert.equal(reactionJobs, 33);
    assert.equal(s.jobsTotal, first.jobs.length);
    assert.equal(s.jobsTotal, 66, 'every golden job has a stage: the chips sum to jobsTotal');
    assert.equal(s.qty, 1);
    assert.equal(s.targetCount, 1);

    // Rebuild: the head revision's stored input plus one Plan call.
    const again = await planOnce(client, { input: rev.input, profiles: [PROFILE] }, live);
    const rebuilt = planSummary(again.result, rev.input);
    assert.deepEqual({ stages: rebuilt.stages, qty: rebuilt.qty, targetCount: rebuilt.targetCount, jobsTotal: rebuilt.jobsTotal },
      { stages: s.stages, qty: s.qty, targetCount: s.targetCount, jobsTotal: s.jobsTotal });
  } finally {
    client.dispose();
  }
});

// ---- decisions ----

test('decisions: every manufacturing, reaction and schematic node has one; user decisions stay the user\'s, engine choices are defaults', async () => {
  const draft = draftOf();
  draft.input.decisions = { '21011:1': { choice: 'buy', decidedBy: 'user' } };
  const { r, store } = await created({ draft });
  const dec = revOf(store, r).input.decisions as Record<string, { choice: string; decidedBy: string; pinned?: boolean }>;
  const nodes = avatarResult().nodes;
  const makes = nodes.filter((n) => MAKES.has(n.kind));
  assert.ok(makes.length > 40);
  for (const n of makes) assert.ok(dec[n.key] !== undefined, `decision for ${n.key}`);
  const rebuilt = nodes.filter((n) => n.kind === 'leaf' && typeof n.rebuildKey === 'string');
  assert.ok(rebuilt.length > 0, 'the golden plan buys parts it could build');
  for (const n of rebuilt) assert.ok(dec[n.rebuildKey!] !== undefined, `decision for the bought ${n.key} under ${n.rebuildKey}`);
  const keyed = new Set([...makes.map((n) => n.key), ...rebuilt.map((n) => n.rebuildKey!)]);
  for (const n of nodes.filter((x) => !keyed.has(x.key))) assert.equal(dec[n.key], undefined, `no decision for the ${n.kind} ${n.key}`);
  assert.deepEqual(Object.keys(dec).filter((k) => !keyed.has(k)), [], 'every decision names a node or a rebuild key');
  assert.deepEqual(dec['21011:1'], { choice: 'buy', decidedBy: 'user' });
  assert.deepEqual(dec['11567:1'], { choice: 'build', decidedBy: 'default', pinned: false });
  assert.deepEqual(dec['57466:11'], { choice: 'build', decidedBy: 'default', pinned: false });
});

test('explicitDecisions: a node whose demand is met by stock and work in progress with no new run is build (M6 carry), not buy or stock', () => {
  const d = explicitDecisions({ nodes: [
    { key: '1:1', kind: 'manufacturing', demand: 5, stock: 0, wip: 5, runs: 0 },
    { key: '2:11', kind: 'reaction', demand: 5, stock: 2, wip: 3, runs: 0 },
    { key: '3:1', kind: 'manufacturing', demand: 5, stock: 5, wip: 0, runs: 0 },
    { key: '4:1', kind: 'manufacturing', demand: 5, stock: 1, wip: 2, runs: 0 },
  ] }, undefined);
  assert.equal(d['1:1']!.choice, 'build');
  assert.equal(d['2:11']!.choice, 'build');
  assert.equal(d['3:1']!.choice, 'stock', 'stock alone still reads stock');
  assert.equal(d['4:1']!.choice, 'buy', 'work in progress that does not meet the demand is not a build');
});

test('explicitDecisions: runs > 0 builds, a node met from stock is stock, else buy; a user decision wins', () => {
  const result = {
    nodes: [
      { key: '1:1', kind: 'manufacturing', demand: 5, runs: 2 },
      { key: '2:1', kind: 'manufacturing', demand: 5, stock: 5, runs: 0 },
      { key: '3:11', kind: 'reaction', demand: 5, stock: 2, runs: 0 },
      { key: '4:0', kind: 'schematic', demand: 9007199254740993n, stock: 9007199254740993n, runs: 0 },
      { key: '5:1', kind: 'manufacturing', demand: 5, runs: 3 },
      { key: '6:0', kind: 'leaf', demand: 5, runs: 0 },
      { key: '7:8', kind: 'invention', demand: 1, runs: 4 },
      // Bought leaves a decision can build (rebuildKey): the decision goes under the rebuild key.
      { key: '8:0', kind: 'leaf', demand: 5, stock: 1, runs: 0, rebuildKey: '8:1' },
      { key: '9:0', kind: 'leaf', demand: 5, stock: 5, runs: 0, rebuildKey: '9:11' },
      { key: '10:0', kind: 'leaf', demand: 5, runs: 0, rebuildKey: '10:1' },
    ],
  };
  const d = explicitDecisions(result, { '5:1': { choice: 'buy', decidedBy: 'user' }, '10:1': { choice: 'buy', decidedBy: 'user', pinned: true } });
  assert.deepEqual(d, {
    '1:1': { choice: 'build', decidedBy: 'default', pinned: false },
    '2:1': { choice: 'stock', decidedBy: 'default', pinned: false },
    '3:11': { choice: 'buy', decidedBy: 'default', pinned: false },
    '4:0': { choice: 'stock', decidedBy: 'default', pinned: false },
    '5:1': { choice: 'buy', decidedBy: 'user' },
    '8:1': { choice: 'buy', decidedBy: 'default', pinned: false },
    '9:11': { choice: 'stock', decidedBy: 'default', pinned: false },
    '10:1': { choice: 'buy', decidedBy: 'user', pinned: true },
  });
  assert.equal(Object.keys(d).filter((k) => k.endsWith(':0') && k !== '4:0').length, 0, 'no decision under a leaf key');
});

test('D17: re-planning revision 1 gives the same job ids, levels and cost (real engine)', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient();
  try {
    const live = await goldenLive();
    const first = (await planOnce(client, goldenDraft(), live)).result as Result;
    const store = await Store.open(new FakeStorage(), { now: clock().now });
    const r = await createFromDraft(draftOf(), { store, client, live, clock: clock() });
    const rev = revOf(store, r);
    const again = (await planOnce(client, { input: rev.input, profiles: [PROFILE] }, live)).result as Result;
    const jobs = (x: Result) => x.jobs.map((j) => `${j.id}/${j.blueprintTypeId}/${j.me}/${j.te}`).sort();
    assert.deepEqual(jobs(again), jobs(first));
    assert.ok(first.jobs.length > 0);
    assert.equal(String(again.totals.cost.total), String(first.totals.cost.total));
  } finally {
    client.dispose();
  }
});

test('D17: under the cheapest policy a later price drop does not change the jobs of revision 1; without the decisions it would', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient();
  try {
    const live = await goldenLive();
    const draft = draftOf();
    draft.input.defaultPolicy = 'cheapest';
    const first = (await planOnce(client, { input: draft.input, profiles: draft.profiles }, live)).result as Result;
    const built = first.nodes.find((n) => n.kind === 'manufacturing' && n.typeId !== AVATAR && (BigInt(n.runs ?? 0) > 0n));
    assert.ok(built?.typeId !== undefined, 'the plan builds an intermediate');
    // The intermediate becomes nearly free on the market after creation.
    const later: Live = { ...live, prices: [...(live.prices ?? []), { typeId: built.typeId, state: 'estimate', pending: false, estimate: { unit: 1n, asOf: new Date(NOW).toISOString(), hub: 'jita' } }] };
    const jobs = (x: Result) => x.jobs.map((j) => `${j.id}/${j.blueprintTypeId}/${j.me}/${j.te}`).sort();
    const fresh = (await planOnce(client, { input: draft.input, profiles: draft.profiles }, later)).result as Result;
    assert.notDeepEqual(jobs(fresh), jobs(first), 'the price drop flips the default choice');

    const store = await Store.open(new FakeStorage(), { now: clock().now });
    const rev = revOf(store, await createFromDraft(draft, { store, client, live, clock: clock() }));
    const again = (await planOnce(client, { input: rev.input, profiles: [PROFILE] }, later)).result as Result;
    assert.deepEqual(jobs(again), jobs(first));
  } finally {
    client.dispose();
  }
});

test('D17: under the cheapest policy a later price rise does not turn a bought part of revision 1 into a build; without the decisions it would', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient();
  try {
    const base0 = await goldenLive();
    const draft = draftOf();
    draft.input.defaultPolicy = 'cheapest';
    const plan = async (l: Live) => (await planOnce(client, { input: draft.input, profiles: draft.profiles }, l)).result as Result;
    // Price every type of the plan (market and adjusted), so a build has a cost to weigh against the buy.
    const unpriced = await plan(base0);
    const types = new Set(unpriced.nodes.map((n) => n.typeId).filter((x): x is number => typeof x === 'number'));
    const asOf = new Date(NOW).toISOString();
    const pricedTypes = new Set((base0.prices ?? []).map((p) => p.typeId));
    const base: Live = {
      ...base0,
      prices: [...(base0.prices ?? []), ...[...types].filter((x) => !pricedTypes.has(x)).map((typeId) => ({ typeId, state: 'estimate' as const, pending: false, estimate: { unit: 100n, asOf, hub: 'jita' } }) as PriceCell)],
      adjustedPrices: new Map([...[...types].map((x) => [x, 100n] as [number, bigint]), ...(base0.adjustedPrices ?? [])]),
    };
    // An intermediate the unpriced plan builds; under full prices its buy at 1 ISK beats the build, at 10^15 the build wins.
    const built = unpriced.nodes.find((n) => n.kind === 'manufacturing' && n.typeId !== AVATAR && (BigInt(n.runs ?? 0) > 0n));
    assert.ok(built?.typeId !== undefined, 'the plan builds an intermediate');
    const priced = (unit: bigint): Live => ({ ...base, prices: [...(base.prices ?? []).filter((p) => p.typeId !== built.typeId),
      { typeId: built.typeId!, state: 'estimate', pending: false, estimate: { unit, asOf, hub: 'jita' } }] });
    // At creation the intermediate is nearly free, so the plan buys it; later it is very dear.
    const live = priced(1n);
    const later = priced(10n ** 15n);
    const jobs = (x: Result) => x.jobs.map((j) => `${j.id}/${j.blueprintTypeId}/${j.me}/${j.te}`).sort();
    const first = await plan(live);
    const bought = first.nodes.find((n) => n.kind === 'leaf' && n.typeId === built.typeId);
    assert.equal(bought?.rebuildKey, built.key, 'the plan buys the intermediate it could build');
    const fresh = await plan(later);
    assert.notDeepEqual(jobs(fresh), jobs(first), 'the price rise flips the default choice');

    const store = await Store.open(new FakeStorage(), { now: clock().now });
    const rev = revOf(store, await createFromDraft(draft, { store, client, live, clock: clock() }));
    assert.deepEqual((rev.input.decisions as Record<string, unknown>)[built.key], { choice: 'buy', decidedBy: 'default', pinned: false });
    const again = (await planOnce(client, { input: rev.input, profiles: [PROFILE] }, later)).result as Result;
    assert.deepEqual(jobs(again), jobs(first));
  } finally {
    client.dispose();
  }
});

// ---- blueprints ----

test('blueprints: one entry per used blueprint type, owned levels as owned, the rest assumed at the node levels, runs 0', async () => {
  const { r, store } = await created();
  const bps = revOf(store, r).input.blueprints as Record<string, { me: number; te: number; runs: number; assumed: boolean }>;
  const res = avatarResult();
  const manuKeys = new Set(res.nodes.filter((n) => n.kind === 'manufacturing' && Number(n.runs) > 0).map((n) => n.key));
  const used = new Set(res.jobs.filter((j) => manuKeys.has(j.id.split(':').slice(0, 2).join(':'))).map((j) => String(j.blueprintTypeId)));
  assert.ok(used.delete('21010'), 'the owned copies ran a job; the engine reads them at their own level, so they get no entry');
  assert.deepEqual(Object.keys(bps).sort(), [...used].sort(), 'manufacturing blueprints only, no reaction formula');
  assert.deepEqual(bps['11568'], { me: 10, te: 20, runs: 0, assumed: false });
  assert.deepEqual(bps['21012'], { me: 0, te: 0, runs: 0, assumed: true });
});

test('usedBlueprints: copy nodes count, invented blueprints and reactions do not, owned wins over assumed', () => {
  const result = {
    nodes: [
      { key: '100:1', kind: 'manufacturing', typeId: 100, runs: 2, me: 4, te: 8 },
      { key: '200:1', kind: 'manufacturing', typeId: 200, runs: 1, me: 2, te: 4 }, // a T2 item from an invented copy
      { key: '201:8', kind: 'invention', typeId: 201, runs: 3 },
      { key: '301:5', kind: 'copy', typeId: 301, runs: 3, blueprint: { typeId: 301, source: 'owned', me: 10, te: 20 } },
      { key: '300:1', kind: 'manufacturing', typeId: 300, runs: 1, me: 0, te: 0, blueprint: { typeId: 301, source: 'owned', me: 10, te: 20 } }, // the T1 item, also from 301
      { key: '400:11', kind: 'reaction', typeId: 400, runs: 5, me: 0, te: 0 },
      { key: '500:1', kind: 'manufacturing', typeId: 500, runs: 0 },
    ],
    jobs: [
      { id: '100:1:1', blueprintTypeId: 101 }, { id: '200:1:1', blueprintTypeId: 201 }, { id: '300:1:1', blueprintTypeId: 301 },
      { id: '400:11:1', blueprintTypeId: 401 }, { id: '301:5:1', blueprintTypeId: 301 },
    ],
  };
  assert.deepEqual(usedBlueprints(result, { '101': { me: 4, te: 8, runs: 0, assumed: true } }), {
    '101': { me: 4, te: 8, runs: 0, assumed: true },
    '301': { me: 10, te: 20, runs: 0, assumed: false },
  });
});

test('usedBlueprints keeps ME 10 TE 20 when a T1 original is also copied for invention', () => {
  // A T1 hull is manufactured and its original is also copied for invention: the copy node (listed first) runs at ME 0 TE 0 and must not write levels.
  const nodes = [
    { key: '301:5', kind: 'copy', typeId: 301, runs: 3, me: 0, te: 0 },
    { key: '201:8', kind: 'invention', typeId: 201, runs: 3 },
    { key: '300:1', kind: 'manufacturing', typeId: 300, runs: 1, me: 10, te: 20 },
  ];
  // withLevels pins the `copy && !owned` skip: an assumed copy node never writes, the manufacture node's levels (10/20) are the entry.
  const withLevels = { nodes, jobs: [{ id: '301:5:1', blueprintTypeId: 301, me: 0, te: 0 }, { id: '300:1:1', blueprintTypeId: 301, me: 10, te: 20 }] };
  assert.deepEqual(usedBlueprints(withLevels, {}), { '301': { me: 10, te: 20, runs: 0, assumed: true } });
  // noLevels: jobs without me/te (synthetic; engine jobs always carry them) change nothing.
  const noLevels = { nodes, jobs: [{ id: '301:5:1', blueprintTypeId: 301 }, { id: '300:1:1', blueprintTypeId: 301 }] };
  assert.deepEqual(usedBlueprints(noLevels, {}), { '301': { me: 10, te: 20, runs: 0, assumed: true } });
});

test('usedBlueprints: owned manufacture levels win over an owned copy node of the same type, whatever the node order', () => {
  // Not engine output (with an owned BPO the engine makes the manufacture node use it, at the copy node's levels): this pins that the result does not depend on node order.
  const make = { key: '300:1', kind: 'manufacturing', typeId: 300, runs: 1, blueprint: { typeId: 301, source: 'owned', me: 8, te: 16 } };
  const copy = { key: '301:5', kind: 'copy', typeId: 301, runs: 3, blueprint: { typeId: 301, source: 'owned', me: 10, te: 20 } };
  const jobs = [{ id: '300:1:1', blueprintTypeId: 301, me: 8, te: 16 }, { id: '301:5:1', blueprintTypeId: 301, me: 0, te: 0 }];
  const want = { '301': { me: 8, te: 16, runs: 0, assumed: false } };
  assert.deepEqual(usedBlueprints({ nodes: [make, copy], jobs }, {}), want, 'manufacture node first');
  assert.deepEqual(usedBlueprints({ nodes: [copy, make], jobs }, {}), want, 'copy node first');
  assert.deepEqual(usedBlueprints({ nodes: [copy], jobs: [jobs[1]] }, {}), { '301': { me: 10, te: 20, runs: 0, assumed: false } }, 'no manufacture node: the owned copy levels');
});

test('usedBlueprints: a blocked manufacturing node with no job keeps the draft assumed levels, so a re-plan sizes its parts the same', () => {
  const result = { nodes: [{ key: '1:1', kind: 'manufacturing', typeId: 1, runs: 0, blueprint: { typeId: 101, source: 'assumed' } }], jobs: [] };
  assert.deepEqual(usedBlueprints(result, { '101': { me: 10, te: 20, runs: 0, assumed: true } }), { '101': { me: 10, te: 20, runs: 0, assumed: true } });
  assert.deepEqual(usedBlueprints(result, {}), {}, 'no draft entry, nothing to keep');
});

test('usedBlueprints: a blueprint that ran no job keeps its level, so a later flip of its part to Build plans it as the wizard would', () => {
  const none = { nodes: [], jobs: [] };
  const draft = { '101': { me: 7, te: 14, runs: 0, assumed: true } };
  assert.deepEqual(usedBlueprints(none, draft), draft, 'an assumed one');
  const row = (typeId: number, me: number | null, te: number, over: Partial<BlueprintRow> = {}): BlueprintRow =>
    ({ typeId, kind: 'original', quantity: 1, me, te, runs: null, placeId: 1, holder: 'char', ownerKey: '1', itemKey: `${typeId}`, ...over }) as BlueprintRow;
  const copy = { kind: 'copy', runs: 5 } as const;
  const rows = [row(201, 8, 20), row(201, 9, 4), row(201, 10, 20, copy), row(202, 2, 4, copy), row(202, 2, 4, copy), row(203, 2, 4, copy), row(203, 3, 4, copy), row(204, null, 0), row(205, 5, 5), row(206, 0, 0)];
  const result = { nodes: [{ key: '205:8', kind: 'invention', typeId: 205, runs: 1 }, { key: '1:11', kind: 'reaction', typeId: 1, runs: 1 }], jobs: [{ id: '1:11:1', blueprintTypeId: 206 }] };
  assert.deepEqual(usedBlueprints(result, {}, rows), {
    '201': { me: 9, te: 4, runs: 0, assumed: false },
  }, 'the best original; not copies, which the engine reads at their own levels, an unread row, an invented blueprint or a formula');
});

test('usedBlueprints: the level of a blueprint owned outside the ticked places stays an owned one, whether it ran a job or not', () => {
  const result = { nodes: [{ key: '1:1', kind: 'manufacturing', typeId: 1, runs: 2, me: 8, te: 16 }, { key: '3:8', kind: 'invention', typeId: 3, runs: 1 }], jobs: [{ id: '1:1:1', blueprintTypeId: 101, me: 8, te: 16 }] };
  const at = { me: 8, te: 16, runs: 0, assumed: false };
  assert.deepEqual(usedBlueprints(result, { '101': at, '102': at, '3': at }), { '101': at, '102': at }, 'not the invented one');
});

test('usedBlueprints: a blueprint planned on copies gets no entry, so no single override replaces their levels', () => {
  const result = {
    nodes: [
      { key: '100:1', kind: 'manufacturing', typeId: 100, runs: 3, blueprint: { typeId: 101, source: 'owned', me: 10, te: 20 } },
      { key: '200:1', kind: 'manufacturing', typeId: 200, runs: 2, blueprint: { typeId: 201, source: 'owned', me: 10, te: 20 } },
    ],
    jobs: [
      { id: '100:1:1', blueprintTypeId: 101, me: 10, te: 20 }, { id: '100:1:2', blueprintTypeId: 101, me: 8, te: 20 },
      { id: '200:1:1', blueprintTypeId: 201, me: 10, te: 20 }, { id: '200:1:2', blueprintTypeId: 201, me: 10, te: 20 },
    ],
  };
  const row = (typeId: number, over: Partial<BlueprintRow>): BlueprintRow => ({ typeId, kind: 'copy', quantity: 1, me: 10, te: 20, runs: 5, placeId: 1, holder: 'char', ownerKey: '1', itemKey: `${typeId}`, ...over }) as BlueprintRow;
  const rows = [row(101, {}), row(101, { me: 8 }), row(201, { kind: 'original', runs: null })];
  assert.deepEqual(usedBlueprints(result, {}, rows), { '201': { me: 10, te: 20, runs: 0, assumed: false } });
  assert.deepEqual(Object.keys(usedBlueprints(result, {}, [row(101, {}), rows[2]!])), ['201'], 'copies of one level too');
});

test('S6: a T2 revision input stores no attempts and no decision for invention or copy; attempts live only in the basis frozen decisions', async () => {
  const t2 = () => ({
    engineVersion: '2.0.0', sdeBuild: '3682781_20261110', makespan: 3600,
    nodes: [
      { key: '12034:1', kind: 'manufacturing', typeId: 12034, demand: 10, runs: 10, me: 2, te: 4 },
      { key: '12035:8', kind: 'invention', typeId: 12035, demand: 10, runs: 37, invention: { probNum: 34, probDen: 100, copies: 37, attempts: 37 } },
      { key: '999:5', kind: 'copy', typeId: 999, demand: 37, runs: 37, blueprint: { typeId: 999, source: 'owned', me: 10, te: 20 } },
      { key: '34:0', kind: 'leaf', typeId: 34, demand: 100, runs: 0 },
    ],
    jobs: [
      { id: '12034:1:1', blueprintTypeId: 12035, me: 2, te: 4, start: 0, end: 10 },
      { id: '12035:8:1', blueprintTypeId: 999, me: 0, te: 0, start: 0, end: 10, attemptsRule: 'skills' },
      { id: '999:5:1', blueprintTypeId: 999, me: 10, te: 20, start: 0, end: 10 },
    ],
    totals: { inventionAttempts: 37, cost: { total: 100 } },
  });
  const draft = draftOf();
  draft.input.targets = [{ typeId: 12034, quantity: 10 }];
  const { r, store } = await created({ result: t2, draft, live: { ...await goldenLive(), blueprints: [] } });
  const rev = revOf(store, r);
  const text = JSON.stringify({ ...rev, basis: null });
  for (const b of ['attempts', 'attemptsRule', 'inventionAttempts', 'probNum', 'copies']) assert.ok(!text.includes(b), `no ${b}`);
  assert.deepEqual(rev.basis?.frozen, EMPTY_FROZEN, 'the attempts the engine froze, as it answered them (C13)');
  assert.deepEqual(Object.keys(rev.input.decisions as object), ['12034:1']);
  assert.deepEqual(rev.input.blueprints, { '999': { me: 10, te: 20, runs: 0, assumed: false } });
});

// ---- hash, budget, failures ----

test('inputsHash: two creations of one draft hash alike; one changed decision changes the hash', async () => {
  const a = await created();
  const b = await created({ now: NOW + 5_000 });
  const ra = revOf(a.store, a.r); const rb = revOf(b.store, b.r);
  assert.notEqual(ra.id, rb.id);
  assert.match(ra.inputsHash, /^[0-9a-f]{64}$/);
  assert.equal(ra.inputsHash, rb.inputsHash);
  const draft = draftOf();
  draft.input.decisions = { '21011:1': { choice: 'buy', decidedBy: 'user' } };
  const c = await created({ draft });
  assert.notEqual(revOf(c.store, c.r).inputsHash, ra.inputsHash);
});

test('inputsHash: re-hashing the stored input after the Store round trip gives the stored hash', async () => {
  const storage = new FakeStorage({ initial: { 'wizard:draft': storedDraft } });
  const { r } = await created({ storage });
  const reopened = await Store.open(storage, { now: clock().now });
  const rev = revOf(reopened, r);
  assert.equal(await inputsHash(rev.input, rev.basis), rev.inputsHash);
  assert.notEqual(await inputsHash(rev.input, null), rev.inputsHash, 'the basis is part of the hash');
});

test('store full: at 95 % creation is refused with the store-full text and nothing is written', async () => {
  const initial: Record<string, unknown> = { 'wizard:draft': storedDraft };
  for (let i = 0; i < 19; i++) initial[`fill.${String(i).padStart(2, '0')}`] = 'z'.repeat(1_000_000);
  const { s, writes } = recording(new FakeStorage({ initial }));
  const store = await Store.open(s, { now: clock().now });
  assert.equal(store.usage().level, 'full');
  writes.length = 0;
  const r = await createFromDraft(draftOf(), { store, client: fakeClient(avatarResult), live: await goldenLive(), clock: clock() });
  assert.deepEqual(r, { ok: false, text: STORE_FULL_TEXT });
  assert.deepEqual(writes, []);
  assert.ok(s.ownKeys().every((k) => !k.startsWith('proj:')));
  assert.notEqual(store.getDraft(), null, 'the draft stays');
});

test('a plan with no job makes no project: the refusal is a text and nothing is written', async () => {
  const { r, store, storage } = await created({ result: () => ({ ...avatarResult(), jobs: [] }) });
  assert.deepEqual(r, { ok: false, text: 'The plan builds nothing, so no project was created.' });
  assert.equal(store.getProjectIndex().length, 0);
  assert.ok(storage.ownKeys().every((k) => !k.startsWith('proj:')));
  assert.notEqual(store.getDraft(), null, 'the draft stays');
});

test('wizardCreate: the Create seam resolves on success and throws the refusal text, so the wizard keeps the draft', async () => {
  const live = await goldenLive();
  const ok = await Store.open(new FakeStorage({ initial: { 'wizard:draft': storedDraft } }), { now: clock().now });
  const id = await wizardCreate({ store: ok, client: fakeClient(avatarResult), clock: clock() })({ ...draftOf(), live });
  assert.equal(ok.getProjectIndex().length, 1);
  assert.equal(id, ok.getProjectIndex()[0]!.id, 'the seam returns the new project id');
  const assume = { longestJobS: 3600, fromSlots: false, slotLimits: { '90000001': { manufacturing: 2 } } } as never;
  const withAssume = await Store.open(new FakeStorage(), { now: clock().now });
  const id2 = await wizardCreate({ store: withAssume, client: fakeClient(avatarResult), clock: clock() })({ ...draftOf({ assume }), live });
  assert.deepEqual(withAssume.getRev(id2, 1)!.assume, assume, 'revision 1 stores the assume the wizard sent through the seam');
  const bad = await Store.open(new FakeStorage(), { now: clock().now });
  await assert.rejects(wizardCreate({ store: bad, client: fakeClient(() => ({ nodes: [] })), clock: clock() })({ ...draftOf(), live }),
    { message: 'Industry got only a part of the plan, so nothing was saved. Try again.' });
  assert.equal(bad.getProjectIndex().length, 0);
});

test('index write failure: the revision is removed again, the draft stays, and the error is reported', async () => {
  const s = new FakeStorage({ initial: { 'wizard:draft': storedDraft } });
  const set = s.set.bind(s);
  s.set = (p) => (p.key === 'proj:index' ? Promise.reject(Object.assign(new Error('disk gone'), { code: 'unavailable' })) : set(p));
  const { r, store } = await created({ storage: s });
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.text.length > 0);
  assert.deepEqual(s.ownKeys().filter((k) => k.startsWith('proj:')), []);
  assert.deepEqual(store.getProjectIndex(), []);
  assert.notEqual(store.getDraft(), null);
});

test('success clears the draft', async () => {
  const { r, store, storage } = await created();
  assert.equal(r.ok, true);
  assert.equal(store.getDraft(), null);
  assert.equal(storage.peek('wizard:draft'), undefined);
});

test('a cost total above 2^53 is stored exactly', async () => {
  const big = 2n ** 53n + 1n;
  const res = () => { const x = avatarResult(); x.totals.cost.total = big; x.totals.incomplete = false; return x; };
  const { r, store } = await created({ result: res });
  assert.ok(r.ok);
  assert.equal(store.getProjectIndex()[0]?.summary.costTotal, '9007199254740993');
});

test('a cost total of 10^19 hundredths or more is refused with a clear text and writes nothing; one digit fewer is stored', async () => {
  const withTotal = (t: bigint) => () => { const x = avatarResult(); x.totals.cost.total = t; x.totals.incomplete = false; return x; };
  const { r, store } = await created({ result: withTotal(10n ** 19n) });
  assert.ok(!r.ok && /too large to store/.test(r.text), JSON.stringify(r));
  assert.deepEqual(store.getProjectIndex(), []);
  assert.notEqual(store.getDraft(), null);
  const edge = await created({ result: withTotal(10n ** 19n - 1n) });
  assert.ok(edge.r.ok);
  assert.equal(edge.store.getProjectIndex()[0]?.summary.costTotal, '9999999999999999999');
});

test('an incomplete plan stores no cost total: the engine counts only the priced parts, so the sum would read low', async () => {
  const res = () => { const x = avatarResult(); x.totals.incomplete = true; return x; };
  const { r, store } = await created({ result: res });
  assert.ok(r.ok);
  const summary = store.getProjectIndex()[0]!.summary;
  assert.equal(summary.costTotal, undefined);
  assert.ok(summary.finishAt !== undefined, 'the rest of the summary stays');
});

test('an engine error or a refusal is reported and writes nothing', async () => {
  const s = new FakeStorage({ initial: { 'wizard:draft': storedDraft } });
  const store = await Store.open(s, { now: clock().now });
  const client = { ...fakeClient(() => null), plan: () => Promise.reject(new Error('engine said no')) };
  const r = await createFromDraft(draftOf(), { store, client, live: await goldenLive(), clock: clock() });
  assert.deepEqual(r, { ok: false, text: 'engine said no' });
  const bad = await createFromDraft(draftOf(), { store, client: fakeClient(() => ({ nodes: 'x' })), live: await goldenLive(), clock: clock() });
  assert.equal(bad.ok, false);
  assert.ok(s.ownKeys().every((k) => !k.startsWith('proj:')));
  assert.notEqual(store.getDraft(), null);
});

// ---- the basis: the stock the plan was built from ----

test('basis: the call sends frozen {}; the stored basis is the answer\'s stockTaken, carried and frozen byte for byte, and part of the hash', async () => {
  const frozen = { attempts: { '11568:8': 4 }, runCaps: { '16670:11': [50, 50], '11567:1': [1] }, blueprints: { '997': { original: { me: 10, te: 20 } }, '998': { copies: [{ runs: 3, me: 2, te: 4 }] } } };
  const carried = { '16670:11:1': 50, '16670:11:2': 0 };
  const result = () => ({ ...avatarResult(), carried, frozen });
  const { r, store, client } = await created({ result });
  const rev = revOf(store, r);
  assert.equal(client.calls.length, 1);
  assert.deepEqual(client.calls[0]!.frozen, {}, 'a revision-making call sends frozen {}');
  const a = result() as unknown as { stockTaken: unknown[] };
  assert.equal(JSON.stringify(rev.basis), JSON.stringify({ claims: a.stockTaken, carried, frozen }));
  assert.equal(rev.inputsHash, await inputsHash(rev.input, rev.basis));
  assert.equal('frozen' in rev.input, false, 'frozen lives in the basis only (D1)');
});

test('basis: an answer without frozen decisions creates nothing and says why', async () => {
  const storage = new FakeStorage({ initial: { 'wizard:draft': storedDraft } });
  const store = await Store.open(storage, { now: clock().now });
  const client = { ...fakeClient(avatarResult), plan: () => Promise.resolve(avatarResult()) };
  const n = storage.calls.length;
  const r = await createFromDraft(draftOf(), { store, client, live: await goldenLive(), clock: clock() });
  assert.equal(r.ok, false);
  assert.match((r as { text: string }).text, /only a part of the plan/);
  assert.equal(storage.calls.slice(n).filter((c) => c.op === 'set').length, 0);
});

test('basis: Fermionic 17317 x 20000 through the real engine; Track on the stored revision with other live stock lists the job ids of the create-time plan', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  // The oracle's own Fermionic case (cmd/industry-wasm/testdata/requests.ndjson, track-fermionic): its input and stock.
  const line = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith('{"id":"track-fermionic"'))!;
  const oracle = JSON.parse(line) as { params: { input: Record<string, unknown>; snapshots: { stock: Record<string, Record<string, number>> } } };
  const { skills, ...input } = oracle.params.input;
  const rows = (stock: Record<string, Record<string, number>>, f: (q: number) => number) =>
    Object.entries(stock).flatMap(([place, types]) => Object.entries(types).map(([type, q]) => stockRow(Number(type), Number(place), f(q))));
  const { client } = await h.realClient();
  try {
    const plans: Array<{ jobs: Job[] }> = [];
    // Explicit forwarding: the client keeps private state, so a prototype-chained copy would not reach it.
    const recordingClient = {
      plan: async (p: unknown) => { const a = await client.plan(p); plans.push(a); return a; },
      recipe: (p: unknown) => client.recipe(p), search: (p: unknown) => client.search(p),
    };
    const store = await Store.open(new FakeStorage(), { now: clock().now });
    const live: Live = { now: NOW, skills: skills as Live['skills'], stock: rows(oracle.params.snapshots.stock, (q) => q) };
    const r = await createFromDraft({ name: 'Fermionic', input }, { store, client: recordingClient, live, clock: clock() });
    const rev = revOf(store, r);
    assert.equal(plans.length, 1);
    const ids = plans[0]!.jobs.map((j) => j.id);
    assert.ok(ids.length > 0 && rev.basis !== null && rev.basis.claims.length > 0, 'a plan with jobs and stock claims');
    // Other live stock: half of every row, and a type the plan never asked for. The basis plan does not move.
    const other = buildSnapshots({ now: NOW, skills: skills as Live['skills'], stock: [...rows(oracle.params.snapshots.stock, (q) => Math.floor(q / 2)), stockRow(34, 1040000000001, 999)] });
    const tr = await client.track({
      input: { ...rev.input, skills }, snapshots: other, revision: { rev: rev.rev, createdAt: rev.createdAt, basis: rev.basis },
      jobs: [], now: NOW + 60_000, stockAsOf: NOW + 60_000, jobsAsOf: NOW + 60_000, options: {},
    }) as { plan: { jobs: Job[] } };
    const again = tr.plan.jobs.map((j) => j.id);
    assert.equal(again.length, ids.length);
    assert.ok(again.join() === ids.join(), 'the basis plan reproduces the job ids');
  } finally {
    client.dispose();
  }
});

test('planSummary: the 2.2.0 answer carries the stage of each node, so the card needs no engine call at all', () => {
  const card = planSummary(avatarResult(), { targets: [{ typeId: AVATAR, quantity: 1 }] });
  assert.equal(card.stages.find((s) => s.kind === 'components')?.total, GOLDEN_COMPONENT_JOBS);
  assert.equal(card.stages.find((s) => s.kind === 'capital-components')?.total, GOLDEN_CAPITAL_JOBS);
});

// A hull whose facility cannot build it is created through the real engine. The engine blocks the node
// (supercap_requires_sotiyo: an Avatar at an Azbel) and keeps it kind manufacturing with no job; the stored decision must not turn
// it into a default buy, or the hull stays bought after the facility is fixed.
test('K1.15 U2: a hull blocked at creation is not stored as a default buy (real engine)', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient();
  try {
    const live = await goldenLive();
    const g = goldenDraft();
    const input = structuredClone(g.input) as Record<string, unknown>;
    (input.manufacturing as Record<string, unknown>).structureTypeId = 35826;
    const profiles = (g.profiles ?? []).map((p) => ({ ...p, structureTypeId: 35826, label: 'Kuharah Azbel' }));
    const first = (await planOnce(client, { input, profiles }, live)).result as Result & { warnings: Array<{ code: string; key?: string }> };
    const hull = first.nodes.find((n) => n.key === `${AVATAR}:1`);
    assert.ok(hull !== undefined, 'the hull node is in the answer');
    assert.equal(hull.kind, 'manufacturing');
    assert.equal(Number(hull.runs ?? 0), 0, 'the blocked hull runs no job');
    assert.ok(first.warnings.some((w) => w.code === 'supercap_requires_sotiyo'), JSON.stringify(first.warnings.map((w) => w.code)));
    const store = await Store.open(new FakeStorage(), { now: clock().now });
    const r = await createFromDraft({ name: 'Avatar at an Azbel', input, profiles }, { store, client, live, clock: clock() });
    const dec = revOf(store, r).input.decisions as Record<string, { choice: string; decidedBy: string }>;
    assert.notDeepEqual({ choice: dec[`${AVATAR}:1`]?.choice, decidedBy: dec[`${AVATAR}:1`]?.decidedBy }, { choice: 'buy', decidedBy: 'default' });
  } finally {
    client.dispose();
  }
});

test('K1.15 explicitDecisions: a blocked node is a default build; stock that meets it stays stock; a warning that is not blocking changes nothing', () => {
  const nodes = [
    { key: '1:1', kind: 'manufacturing', demand: 2, stock: 0, runs: 0 },
    { key: '2:1', kind: 'manufacturing', demand: 2, stock: 2, runs: 0 },
    { key: '3:1', kind: 'manufacturing', demand: 2, stock: 0, runs: 0 },
  ];
  const warnings = [
    { code: 'supercap_requires_sotiyo', node: '1:1', severity: 'blocking' }, { code: 'supercap_requires_sotiyo', node: '2:1', severity: 'blocking' },
    { code: 'price_missing', node: '3:1', severity: 'warn' },
  ];
  const dec = explicitDecisions({ nodes, jobs: [], warnings }, {});
  assert.equal(dec['1:1']!.choice, 'build');
  assert.equal(dec['2:1']!.choice, 'stock');
  assert.equal(dec['3:1']!.choice, 'buy');
});

test('M8 review H3: a __proto__ key of the draft decisions is skipped, so it cannot hide a node from the defaults', () => {
  const user = JSON.parse('{"__proto__":{"5:1":{"choice":"stock","decidedBy":"user","pinned":true}},"34:1":{"choice":"build","decidedBy":"user","pinned":false}}') as Record<string, unknown>;
  const out = explicitDecisions({ nodes: [{ key: '5:1', kind: 'manufacturing', runs: 2, demand: 2, stock: 0, wip: 0 }] }, user);
  assert.deepEqual(Object.keys(out), ['34:1', '5:1']);
  assert.deepEqual(out['5:1'], { choice: 'build', decidedBy: 'default', pinned: false });
});

test('a new project\'s first plan is capped by the draft\'s slot limits', async () => {
  const live: Live = { ...(await goldenLive()), slots: new Map([[90000001, { manufacturing: 11, science: 5, reactions: 5 }]]) };
  const assume = { longestJobS: 3600, fromSlots: false, slotLimits: { '90000001': { manufacturing: 2 } } } as never;
  const capped = await created({ live, draft: draftOf({ assume }) });
  assert.deepEqual((capped.client.calls[0]!.snapshots as { slots: unknown }).slots, { 90000001: { manufacturing: 2, science: 5, reactions: 5 } });
  const open = await created({ live });
  assert.deepEqual((open.client.calls[0]!.snapshots as { slots: unknown }).slots, { 90000001: { manufacturing: 11, science: 5, reactions: 5 } }, 'no assume: the live totals');
});
