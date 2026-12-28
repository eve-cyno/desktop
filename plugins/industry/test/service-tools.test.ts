// The four tools of evecyno.industry: every success and every error, the gross plan, the owned-blueprint rule,
// AI proposals in page memory, and no store write on any call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { grossInput, iskText, GROSS_TTL_MS, UNKNOWN_ISK } from '../src/service/tools.js';
import type { ToolResult, ToolsDeps } from '../src/service/tools.js';
import type { Store } from '../src/store/store.js';
import { ServiceFault } from '../src/service/accept.js';
import { REF_PATTERN } from '../src/service/refs.js';
import { createAiProposals, AI_PROPOSALS_MAX } from '../src/track/ai-proposals.js';
import { ZERO_SKILLS } from '../src/ui/wizard-steps.js';
import { usedBlueprints } from '../src/project/create.js';
import { A, B, C, T0, pid } from './fakes/runner.js';
import { rig, bumpHead, liveIndexE4, PRICES, PROPS } from './fakes/tools-rig.js';
import type { Rig } from './fakes/tools-rig.js';
import {
  markedEngine, markedInput, numbersIn, pluginAjv, serviceSchemas,
  MARK_STOCK, MARK_STRUCT, MARK_SYSTEM, OWNED_ME, OWNED_TE, PLAN_ME, PLAN_TE, PART, PART_KEY, TARGET, TARGET_KEY,
} from './fakes/service.js';

type Rec = Record<string, unknown>;
const data = (r: ToolResult): Rec => { assert.equal(r.status, 'ok', JSON.stringify(r)); return (r as { data: Rec }).data; };

const READS = new Set(['getSettings', 'getProjectIndex', 'getRev']);
/** No call wrote: only reads on the store, and no storage write past the setup. */
function noWrites(r: Rig, writesBefore: number): void {
  assert.deepEqual(r.calls.filter((c) => !READS.has(c)), [], 'the tools only read the store');
  assert.equal(r.storage.writes().length, writesBefore, 'no storage write');
}


// ---- industry_plan_summary ----

test('summary without a ref and no open project answers the project list (not archived, by ref)', async () => {
  const r = await rig({ specs: [{ id: A, created: T0 }, { id: B, created: T0, status: 'archived' }, { id: C, created: T0 }], open: null });
  const d = data(await r.call('industry_plan_summary'));
  const l = d.projects as Rec[];
  assert.equal(l.length, 2);
  for (const p of l) assert.match(p.ref as string, REF_PATTERN);
  assert.equal(r.refs.projectId(l[0]!.ref as string), A);
  assert.deepEqual(l.map((p) => p.name), [A.slice(-2), C.slice(-2)]);
  assert.equal(r.engine.calls.length, 0, 'the list plans nothing');
});

test('summary with no project at all answers no_project; an unknown ref not_found; no engine no_engine; a failing engine busy', async () => {
  assert.equal((await (await rig({ specs: [], open: null })).call('industry_plan_summary')).status, 'no_project');
  const r = await rig();
  assert.equal((await r.call('industry_plan_summary', { projectRef: 'p_0000000000000000' })).status, 'not_found');
  assert.equal((await (await rig({ engine: null })).call('industry_plan_summary')).status, 'no_engine');
  assert.equal((await (await rig({ engine: markedEngine({ fail: true }) })).call('industry_plan_summary')).status, 'busy');
});

test('summary of the open project: products, totals, stages in STAGES order, build/supply choices, finishHours; ISK unknown unpriced', async () => {
  const r = await rig();
  const d = data(await r.call('industry_plan_summary'));
  assert.equal(r.refs.projectId(d.ref as string), A);
  assert.equal(d.revision, 1);
  assert.deepEqual((d.products as Rec[]).map((p) => [p.name, p.quantity]), [['Widget', 2]]);
  assert.deepEqual(d.totals, { jobs: 1, manufacturingRuns: 2, reactionRuns: 0, inventionAttempts: 0, incomplete: 0, buyIsk: UNKNOWN_ISK, feesIsk: UNKNOWN_ISK, totalIsk: UNKNOWN_ISK, perUnitIsk: UNKNOWN_ISK });
  assert.deepEqual((d.stages as Rec[]).map((s) => s.stage), ['components', 'capital-components']);
  const steps = d.steps as Rec[];
  assert.deepEqual(steps.map((s) => [s.name, s.activity, s.choice, s.decidedBy]), [['Widget', 'manufacturing', 'build', 'default'], ['Part', 'manufacturing', 'supply', 'user']]);
  assert.deepEqual(r.refs.step(steps[1]!.ref as string), { projectId: A, rev: 1, key: PART_KEY });
  assert.equal(d.finishHours, 5, 'the zero-skill makespan, 18000 s');
  assert.ok(pluginAjv().compile(serviceSchemas().toolsCall.result)({ status: 'ok', class: 'library', data: d }));
});

test('summary with public prices: a second priced run, ISK as two-decimal strings', async () => {
  const seen: number[][] = [];
  const r = await rig({ prices: (ids, ...rest) => { seen.push([...ids]); return PRICES!(ids, ...rest); } });
  const d = data(await r.call('industry_plan_summary'));
  assert.equal(r.engine.calls.length, 2);
  assert.deepEqual(seen, [[34, PART, TARGET].sort((a, b) => a - b)]);
  const t = d.totals as Rec;
  assert.equal(t.buyIsk, '5000000.00');
  assert.equal(t.feesIsk, '40000.00', 'index 0 and tax 0: the SCC only, 1,000,000.00 x 0.04');
  assert.equal(t.totalIsk, '5040000.00');
  assert.equal(t.perUnitIsk, '2520000.00');
  // A failing price read leaves the plan unpriced, not failed.
  const f = await rig({ prices: () => Promise.reject(new Error('down')) });
  assert.equal((data(await f.call('industry_plan_summary')).totals as Rec).totalIsk, UNKNOWN_ISK);
});

test('summary on a price read that never answers: it answers within the bound, ISK unknown, and a retry prices fully (nothing is cached)', async () => {
  let release: ((v: Awaited<ReturnType<NonNullable<ToolsDeps['prices']>>>) => void) | null = null;
  let calls = 0;
  const r = await rig({ priceWaitMs: 30, prices: (ids, input) => {
    calls += 1;
    if (calls > 1) return PRICES!(ids, input);
    return new Promise((res) => { release = res; });
  } });
  const t0 = Date.now();
  const d = data(await r.call('industry_plan_summary'));
  assert.ok(Date.now() - t0 < 1000, 'answers at the bound, not at the fill');
  const t = d.totals as Rec;
  assert.deepEqual([t.buyIsk, t.feesIsk, t.totalIsk, t.perUnitIsk], [UNKNOWN_ISK, UNKNOWN_ISK, UNKNOWN_ISK, UNKNOWN_ISK], 'unpriced reads unknown, never a guess');
  assert.ok(pluginAjv().compile(serviceSchemas().toolsCall.result)({ status: 'ok', class: 'library', data: d }));
  (release as unknown as (v: unknown) => void)({});
  const again = data(await r.call('industry_plan_summary'));
  assert.equal((again.totals as Rec).totalIsk, '5040000.00', 'the retry is priced: the partial answer was not cached');
});

test('summary on a cold cache with 55+ types and a paced gateway: it answers at the bound, ISK unknown, and the next call after the fill is priced', async () => {
  const base = markedEngine();
  // The plan carries 56 distinct types (3 of the marked plan plus 53 leaves), as a deep tree does.
  const wide = { plan: async (p: Rec) => {
    const plan = (await base.plan(p)) as Rec;
    const extra = Array.from({ length: 53 }, (_, i) => ({ key: `${3000 + i}:0`, typeId: 3000 + i, activity: 0, kind: 'leaf', name: `Leaf ${i}`, jobIds: [] }));
    return { ...plan, nodes: [...(plan.nodes as unknown[]), ...extra] };
  } };
  let seen = 0, filled = false;
  const r = await rig({ engine: wide as never, priceWaitMs: 50, prices: (ids, input) => {
    seen = Math.max(seen, ids.length);
    if (filled) return PRICES!(ids, input);
    // The paced gateway: the fill resolves far past the bound.
    return new Promise((res) => setTimeout(() => { filled = true; void PRICES!(ids, input).then(res); }, 400));
  } });
  const t0 = Date.now();
  const first = await r.call('industry_plan_summary');
  const took = Date.now() - t0;
  assert.ok(seen >= 55, `the read asked for ${seen} types`);
  assert.ok(took < 300, `answers at the bound (${took} ms), not at the fill`);
  const d = data(first);
  const t = d.totals as Rec;
  assert.deepEqual([t.buyIsk, t.feesIsk, t.totalIsk, t.perUnitIsk], [UNKNOWN_ISK, UNKNOWN_ISK, UNKNOWN_ISK, UNKNOWN_ISK], 'no invented prices');
  assert.ok(pluginAjv().compile(serviceSchemas().toolsCall.result)({ status: 'ok', class: 'library', data: d }));
  await new Promise((res) => setTimeout(res, 500));
  assert.equal(filled, true);
  assert.equal(((data(await r.call('industry_plan_summary')).totals) as Rec).totalIsk, '5040000.00', 'after the fill the next call is priced');
});

test('Q1 stock twins: a project with stock and a stock decision answers the same as one without', async () => {
  const withStock = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ stock: true }) }] });
  const without = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ stock: false }) }] });
  const a = data(await withStock.call('industry_plan_summary')), b = data(await without.call('industry_plan_summary'));
  assert.deepEqual(a.totals, b.totals);
  assert.deepEqual((a.steps as Rec[]).map((s) => s.choice), (b.steps as Rec[]).map((s) => s.choice));
  assert.ok(!JSON.stringify(a).includes(String(MARK_STOCK)));
});

test('a stored alpha flag never reaches the gross run: grossInput drops it and the summary is the same', async () => {
  assert.equal('alpha' in grossInput({ ...markedInput({ stock: false }), alpha: true }), false);
  const on = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: { ...markedInput({ stock: false }), alpha: true } }] });
  const off = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ stock: false }) }] });
  const bare = (d: Rec): unknown => JSON.parse(JSON.stringify(d, (k, v) => (k === 'ref' ? undefined : v))); // refs are salted per rig
  assert.deepEqual(bare(data(await on.call('industry_plan_summary'))), bare(data(await off.call('industry_plan_summary'))));
  assert.deepEqual(on.engine.calls.map((c) => JSON.stringify(c)).join(), off.engine.calls.map((c) => JSON.stringify(c)).join(), 'the engine gets the same call');
});

/** The store with the project cards' stage counts as Track left them: `stages` of each entry replaced. */
const withProgress = (stages: { kind: string; done: number; total: number }[]) => (s: Store): ToolsDeps['store'] => ({
  getSettings: () => s.getSettings(),
  getProjectIndex: () => s.getProjectIndex().map((e) => ({ ...e, summary: { ...e.summary, stages: stages as never } })),
  getRev: (id, n) => s.getRev(id, n),
});

test('stage twins: stock and job rows that differ (net stage totals, delivered jobs) give the same stage counts, from the gross plan', async () => {
  // One user holds the Part and runs fewer jobs (net totals 1 and 0); the other holds nothing and runs both (net totals 3 and 2).
  const lean = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ stock: true }) }],
    storeView: withProgress([{ kind: 'capital-components', done: 1, total: 1 }]) });
  const full = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ stock: false }) }],
    storeView: withProgress([{ kind: 'components', done: 0, total: 2 }, { kind: 'capital-components', done: 1, total: 3 }]) });
  const a = data(await lean.call('industry_plan_summary')), b = data(await full.call('industry_plan_summary'));
  assert.deepEqual(a.stages, b.stages);
  // The gross plan supplies the Part (no job) and runs one Widget job: the totals are the gross plan's, done is capped at them.
  assert.deepEqual(a.stages, [{ stage: 'components', steps: 1, jobsDone: 0, jobsTotal: 0 }, { stage: 'capital-components', steps: 1, jobsDone: 1, jobsTotal: 1 }]);
});

test('stage counts: jobsDone never passes the gross jobsTotal; a stage only the net plan holds adds nothing', async () => {
  const r = await rig({ storeView: withProgress([{ kind: 'capital-components', done: 5, total: 9 }, { kind: 'reactions', done: 2, total: 4 }]) });
  const d = data(await r.call('industry_plan_summary'));
  assert.deepEqual(d.stages, [{ stage: 'components', steps: 1, jobsDone: 0, jobsTotal: 0 }, { stage: 'capital-components', steps: 1, jobsDone: 1, jobsTotal: 1 }]);
});

test('default-decision twins: a default stock decision (stock met the demand) and a default build answer the same; the engine policy decides', async () => {
  // Create stores the engine's own choices as decidedBy 'default': stock when stock met the demand, so the stored choice follows stock.
  const held = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ stock: true, partChoice: 'stock', decidedBy: 'default' }) }] });
  const none = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ stock: false, partChoice: 'build', decidedBy: 'default' }) }] });
  const a = data(await held.call('industry_plan_summary')), b = data(await none.call('industry_plan_summary'));
  const noRefs = (d: Rec): Rec => ({ ...d, ref: '', products: (d.products as Rec[]).map((p) => ({ ...p, ref: '' })), steps: (d.steps as Rec[]).map((s) => ({ ...s, ref: '' })) });
  assert.deepEqual(noRefs(a), noRefs(b));
  assert.deepEqual((a.steps as Rec[]).map((s) => [s.name, s.choice, s.decidedBy]), [['Widget', 'build', 'default'], ['Part', 'build', 'default']]);
  // The gross input drops default decisions and keeps the user's (a user stock decision is planned as buy).
  const g = grossInput({ decisions: { a: { choice: 'stock', decidedBy: 'default' }, b: { choice: 'build', decidedBy: 'default' }, c: { choice: 'stock', decidedBy: 'user' }, d: { choice: 'build', decidedBy: 'assist' } } });
  assert.deepEqual(g.decisions, { c: { choice: 'buy', decidedBy: 'user' }, d: { choice: 'build', decidedBy: 'assist' } });
});

test('owned-blueprint twins: an owned blueprint is dropped from the gross run, an assumed one is kept', async () => {
  const owned = await rig({ specs: [{ id: A, created: T0, input: markedInput({ owned: true }) }] });
  const none = await rig({ specs: [{ id: A, created: T0, input: markedInput({ owned: false }) }] });
  const step = async (r: Rig): Promise<Rec> => { const d = data(await r.call('industry_plan_summary')); return data(await r.call('industry_explain_job', { stepRef: (d.steps as Rec[])[0]!.ref as string })); };
  const a = await step(owned), b = await step(none);
  assert.deepEqual({ ...a, ref: '' }, { ...b, ref: '' });
  assert.deepEqual(a.planInput, { me: PLAN_ME, te: PLAN_TE });
  assert.notEqual((a.planInput as Rec).me, OWNED_ME);
  const g = grossInput({ blueprints: { 1: { me: 7, te: 14, runs: 0, assumed: false }, 2: { me: 3, te: 6, runs: 0, assumed: true } } });
  assert.deepEqual(g.blueprints, { 2: { me: 3, te: 6, runs: 0, assumed: true } });
});

test('explain over a project whose blueprints create stored from an owned one: plan input ME/TE, never the owned levels', async () => {
  // The net Plan answer create saw: the Widget built from an owned blueprint at OWNED_ME/OWNED_TE, or from no blueprint the user owns.
  const net = (source: string | undefined): Rec => ({
    nodes: [{ key: TARGET_KEY, typeId: TARGET, kind: 'manufacturing', runs: 2, me: source === 'owned' ? OWNED_ME : PLAN_ME, te: source === 'owned' ? OWNED_TE : PLAN_TE,
      blueprint: { typeId: TARGET, ...(source === undefined ? {} : { source }), me: OWNED_ME, te: OWNED_TE } }],
    jobs: [{ id: `${TARGET_KEY}:0`, blueprintTypeId: TARGET, me: source === 'owned' ? OWNED_ME : PLAN_ME, te: source === 'owned' ? OWNED_TE : PLAN_TE }],
  });
  const stored = usedBlueprints(net('owned'), {});
  assert.deepEqual(stored, { [TARGET]: { me: OWNED_ME, te: OWNED_TE, runs: 0, assumed: false } }, 'create stores the owned levels');
  const explainFirst = async (blueprints: Rec): Promise<Rec> => {
    const r = await rig({ specs: [{ id: A, created: T0, input: { ...markedInput({ owned: false }), blueprints } }] });
    const d = data(await r.call('industry_plan_summary'));
    return { ...data(await r.call('industry_explain_job', { stepRef: (d.steps as Rec[])[0]!.ref as string })), ref: '' };
  };
  const owned = await explainFirst(stored), notOwned = await explainFirst(usedBlueprints(net(undefined), {}));
  assert.deepEqual(owned.planInput, { me: PLAN_ME, te: PLAN_TE });
  assert.deepEqual(owned, notOwned);
  assert.ok(!numbersIn(owned).includes(OWNED_ME) && !numbersIn(owned).includes(OWNED_TE));
});

test('gross plans are cached per revision for GROSS_TTL_MS', async () => {
  const r = await rig();
  await r.call('industry_plan_summary');
  await r.call('industry_plan_summary');
  assert.equal(r.engine.calls.length, 1);
  r.now.t += GROSS_TTL_MS + 1;
  await r.call('industry_plan_summary');
  assert.equal(r.engine.calls.length, 2);
});

// ---- industry_explain_job ----

test('explain: per-run material and time factors of the gross job, ME/TE as plan input, the facility kind; no fee term, no security', async () => {
  const r = await rig({ prices: PRICES });
  const steps = data(await r.call('industry_plan_summary')).steps as Rec[];
  const d = data(await r.call('industry_explain_job', { stepRef: steps[0]!.ref as string }));
  assert.equal(d.ref, steps[0]!.ref);
  assert.deepEqual(d.planInput, { me: PLAN_ME, te: PLAN_TE });
  assert.deepEqual(d.perRun, { materialFactorE4: 8732, timeFactorE4: 5440, structureE4: 9900, rigsE4: 9800 });
  assert.deepEqual(d.facility, { kind: 'structure' });
  assert.ok(!('meSource' in d) && !('teSource' in d));
});

/** A value with every `ref` emptied: refs are per page, so two rigs never share them. */
const noRefs = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x: unknown) => (k === 'ref' ? '' : x)));

test('location twins: two projects that differ only in the facility system, its live cost index and the structure tax answer the same', async () => {
  // Fee = EIV x (Index x SC x RC + Tax + SCC + Alpha): with the EIV known, any fee term gives the index, which narrows the system
  // (no location). The gross run plans every facility system with index 0 and the structure tax 0.
  const here = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ partChoice: 'build' }) }] });
  const there = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ partChoice: 'build', systemId: MARK_SYSTEM + 11, taxE4: 250, activityTaxE4: { 1: 300 } }) }] });
  assert.notEqual(liveIndexE4(MARK_SYSTEM), liveIndexE4(MARK_SYSTEM + 11), 'the fixture means something only if the live indices differ');
  const [sa, sb] = [data(await here.call('industry_plan_summary')), data(await there.call('industry_plan_summary'))];
  assert.deepEqual(noRefs(sa), noRefs(sb));
  // Index 0 and tax 0: only the SCC is left, 1,000,000.00 x 0.04 per job, and the plan is complete (a zero index is no missing one).
  assert.deepEqual(sa.totals, { jobs: 2, manufacturingRuns: 4, reactionRuns: 0, inventionAttempts: 0, incomplete: 0, buyIsk: '5000000.00', feesIsk: '80000.00', totalIsk: '5080000.00', perUnitIsk: '2520000.00' });
  const explainAll = async (r: Rig, s: Rec): Promise<unknown[]> => Promise.all((s.steps as Rec[]).map(async (x) => noRefs(data(await r.call('industry_explain_job', { stepRef: x.ref as string })))));
  const ea = await explainAll(here, sa), eb = await explainAll(there, sb);
  assert.equal(ea.length, 2);
  assert.deepEqual(ea, eb);
});

test('the gross run sends index 0 for every activity of every facility system and no structure tax; never the live indices', async () => {
  const r = await rig({ prices: PRICES, specs: [{ id: A, created: T0, input: markedInput({ partChoice: 'build', taxE4: 250, activityTaxE4: { 1: 300 } }) }] });
  await r.call('industry_plan_summary');
  assert.equal(r.engine.calls.length, 2);
  for (const c of r.engine.calls) {
    const zero = { 1: 0, 3: 0, 4: 0, 5: 0, 8: 0, 11: 0 };
    assert.deepEqual(JSON.parse(JSON.stringify((c.snapshots as Rec).indices)), { [MARK_SYSTEM]: zero });
    const f = (c.facilities as Rec)[MARK_STRUCT] as Rec;
    assert.equal(f.taxE4, 0);
    assert.ok(!('activityTaxE4' in f));
    assert.equal(f.systemId, MARK_SYSTEM, 'the system stays: without it the engine warns index_missing');
  }
});

test('explain errors: unknown or project ref not_found, a step with no job not_found, no engine, busy, stale', async () => {
  const r = await rig();
  const steps = data(await r.call('industry_plan_summary')).steps as Rec[];
  assert.equal((await r.call('industry_explain_job', { stepRef: 'n_0000000000000000' })).status, 'not_found');
  assert.equal((await r.call('industry_explain_job', { stepRef: data(await r.call('industry_plan_summary')).ref as string })).status, 'not_found');
  assert.equal((await r.call('industry_explain_job', { stepRef: steps[1]!.ref as string })).status, 'not_found', 'Part is supplied: no job');
  const ref = r.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY });
  assert.equal((await (await rig({ engine: null })).tools.call({ tool: 'industry_explain_job', args: { stepRef: ref } })).status, 'not_found', 'a ref of another page');
  const ne = await rig({ engine: null });
  assert.equal((await ne.call('industry_explain_job', { stepRef: ne.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY }) })).status, 'no_engine');
  const bz = await rig({ engine: markedEngine({ fail: true }) });
  assert.equal((await bz.call('industry_explain_job', { stepRef: bz.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY }) })).status, 'busy');
  const gone = await rig();
  assert.equal((await gone.call('industry_explain_job', { stepRef: gone.refs.stepRef({ projectId: pid(0xee), rev: 1, key: TARGET_KEY }) })).status, 'not_found');
  const st = await rig({ storeView: bumpHead });
  assert.equal((await st.call('industry_explain_job', { stepRef: st.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY }) })).status, 'stale');
});

// ---- industry_propose ----

test('propose posts a flip in page memory on the head revision; duplicate, replace, limit at 20, stale, assist_off, no session', async () => {
  const r = await rig();
  const ref = r.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY });
  assert.deepEqual(data(await r.call('industry_propose', { stepRef: ref, choice: 'buy', reason: 'cheaper on the market' })), { posted: true, pending: 1 });
  assert.deepEqual(r.ai(A).list().map((f) => [f.stepKey, f.choice, f.reason, f.source]), [[TARGET_KEY, 'buy', 'cheaper on the market', 'ai']]);
  assert.deepEqual(data(await r.call('industry_propose', { stepRef: ref, choice: 'buy' })), { posted: false, pending: 1 });
  assert.deepEqual(data(await r.call('industry_propose', { stepRef: ref, choice: 'build' })), { posted: true, pending: 1 });
  for (let i = 1; i < AI_PROPOSALS_MAX; i++) {
    assert.equal((await r.call('industry_propose', { stepRef: r.refs.stepRef({ projectId: A, rev: 1, key: `${2000 + i}:1` }), choice: 'buy' })).status, 'ok');
  }
  assert.equal((await r.call('industry_propose', { stepRef: r.refs.stepRef({ projectId: A, rev: 1, key: '3000:1' }), choice: 'buy' })).status, 'limit');
  assert.equal((await r.call('industry_propose', { stepRef: 'n_0000000000000000', choice: 'buy' })).status, 'not_found');
  const off = await rig({ assist: false });
  assert.equal((await off.call('industry_propose', { stepRef: off.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY }), choice: 'buy' })).status, 'assist_off');
  const st = await rig({ storeView: bumpHead });
  assert.equal((await st.call('industry_propose', { stepRef: st.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY }), choice: 'buy' })).status, 'stale');
  const ns = await rig({ session: null });
  assert.equal((await ns.call('industry_propose', { stepRef: ns.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY }), choice: 'buy' })).status, 'no_engine');
});

test('propose answers stale when the proposals hold a newer head than the ref (the head moved between the check and the post)', async () => {
  const r = await rig({ session: { aiProposals: (id) => createAiProposals(() => 2, () => T0)(id) } });
  assert.equal((await r.call('industry_propose', { stepRef: r.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY }), choice: 'buy' })).status, 'stale');
});

// ---- industry_run_assist ----

test('run_assist: count and finish change in hours, marks the proposals as requested by AI Chat', async () => {
  const r = await rig();
  assert.deepEqual(data(await r.call('industry_run_assist')), { count: 2, finishChangeHours: -2 });
  assert.equal(r.ai(A).requestedBy('k1'), 'ai');
  const byRef = await rig({ open: null });
  assert.deepEqual(data(await byRef.call('industry_run_assist', { projectRef: byRef.refs.projectRef(A) })), { count: 2, finishChangeHours: -2 });
  const same = await rig({ session: { proposals: () => Promise.resolve({ ...structuredClone(PROPS), finishAll: 36_000 } as never) } });
  assert.ok(Object.is((data(await same.call('industry_run_assist')) as Rec).finishChangeHours, 0));
});

test('run_assist: the finish change is rounded to the hour, as finishHours is, and declared an integer', async () => {
  const change = async (finishAll: number): Promise<unknown> => (data(await (await rig({
    session: { proposals: () => Promise.resolve({ ...structuredClone(PROPS), finishAll } as never) },
  })).call('industry_run_assist')) as Rec).finishChangeHours;
  assert.equal(await change(36_000 - 5000), -1, '-1.39 h');
  assert.equal(await change(36_000 + 5400), 2, '+1.5 h');
  assert.equal(await change(36_000 + 5000), 1, '+1.39 h');
  assert.ok(Object.is(await change(36_000 - 1000), 0), '-0.28 h is 0, not -0');
  const ra = (serviceSchemas().toolsCall.result as { anyOf: { properties: { data: { anyOf: { properties: Rec }[] } } }[] }).anyOf[0]!.properties.data.anyOf
    .find((x) => 'finishChangeHours' in (x.properties ?? {}))!;
  assert.deepEqual(ra.properties.finishChangeHours, { type: 'integer' });
});

test('run_assist errors: assist_off, not_found, no_project, no_engine, busy (throw, undefined, error), assist_off (null)', async () => {
  assert.equal((await (await rig({ assist: false })).call('industry_run_assist')).status, 'assist_off');
  const r = await rig();
  assert.equal((await r.call('industry_run_assist', { projectRef: 'p_0000000000000000' })).status, 'not_found');
  assert.equal((await (await rig({ open: null })).call('industry_run_assist')).status, 'no_project');
  assert.equal((await (await rig({ open: pid(0xee) })).call('industry_run_assist')).status, 'no_project');
  assert.equal((await (await rig({ session: null })).call('industry_run_assist')).status, 'no_engine');
  assert.equal((await (await rig({ session: { proposals: () => Promise.reject(new Error('x')) } })).call('industry_run_assist')).status, 'busy');
  assert.equal((await (await rig({ session: { proposals: () => Promise.resolve(undefined) } })).call('industry_run_assist')).status, 'busy');
  assert.equal((await (await rig({ session: { proposals: () => Promise.resolve({ error: 'engine' } as never) } })).call('industry_run_assist')).status, 'busy');
  assert.equal((await (await rig({ session: { proposals: () => Promise.resolve(null) } })).call('industry_run_assist')).status, 'assist_off');
});

test('assist_off from propose and run_assist notes the ask on the project (the Assist pane header), a stale ref or no session does not', async () => {
  const p = await rig({ assist: false });
  assert.equal(p.ai(A).askedWhileOff(), false);
  assert.equal((await p.call('industry_propose', { stepRef: p.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY }), choice: 'buy' })).status, 'assist_off');
  assert.equal(p.ai(A).askedWhileOff(), true);
  const byOpen = await rig({ assist: false });
  assert.equal((await byOpen.call('industry_run_assist')).status, 'assist_off');
  assert.equal(byOpen.ai(A).askedWhileOff(), true);
  const byRef = await rig({ assist: false, open: null });
  assert.equal((await byRef.call('industry_run_assist', { projectRef: byRef.refs.projectRef(A) })).status, 'assist_off');
  assert.equal(byRef.ai(A).askedWhileOff(), true);
  const nul = await rig({ session: { proposals: () => Promise.resolve(null) } });
  assert.equal((await nul.call('industry_run_assist')).status, 'assist_off');
  assert.equal(nul.ai(A).askedWhileOff(), true);
  const on = await rig();
  await on.call('industry_run_assist');
  assert.equal(on.ai(A).askedWhileOff(), false);
});

// ---- bad params, and no writes ----

test('bad params throw bad_params: not an object, an extra key, an unknown tool, bad args, an extra arg, a long ref, a bad choice, a long reason', async () => {
  const r = await rig();
  const ref = r.refs.stepRef({ projectId: A, rev: 1, key: TARGET_KEY });
  const bads: unknown[] = [
    null, [], 'x', { tool: 'industry_plan_summary', extra: 1 }, { tool: 'nope' }, { tool: 'industry_plan_summary', args: [] },
    { tool: 'industry_plan_summary', args: { projectRef: 'p', x: 1 } }, { tool: 'industry_plan_summary', args: { projectRef: 'p'.repeat(25) } },
    { tool: 'industry_plan_summary', args: { projectRef: 5 } }, { tool: 'industry_explain_job', args: {} },
    { tool: 'industry_propose', args: { stepRef: ref, choice: 'stock' } }, { tool: 'industry_propose', args: { stepRef: ref, choice: 'buy', reason: 'r'.repeat(201) } },
  ];
  for (const p of bads) {
    await assert.rejects(r.tools.call(p), (e: unknown) => e instanceof ServiceFault && e.code === 'bad_params', JSON.stringify(p));
  }
  assert.equal((await r.call('industry_propose', { stepRef: ref, choice: 'buy', reason: 'r'.repeat(200) })).status, 'ok');
});

test('no tool writes: the store sees only reads and storage no write, over every tool and error', async () => {
  const r = await rig({ prices: PRICES });
  const before = r.storage.writes().length;
  const s = data(await r.call('industry_plan_summary'));
  const ref = (s.steps as Rec[])[0]!.ref as string;
  await r.call('industry_explain_job', { stepRef: ref });
  await r.call('industry_propose', { stepRef: ref, choice: 'buy' });
  await r.call('industry_run_assist');
  await r.call('industry_plan_summary', { projectRef: 'p_0000000000000000' });
  noWrites(r, before);
  assert.ok(r.calls.length > 0);
});

test('helpers: iskText', () => {
  assert.equal(iskText(-1230n), '-12.30');
  assert.equal(iskText(5n), '0.05');
});

test('the gross run sends zero skills and no stock, character or owned blueprint', async () => {
  const r = await rig({ prices: PRICES });
  await r.call('industry_plan_summary');
  for (const p of r.engine.calls) {
    assert.deepEqual(p.skills, ZERO_SKILLS);
    for (const k of ['stockPlaces', 'assignmentUnit', 'assistPins', 'reserve']) assert.ok(!(k in p), k);
    assert.deepEqual(p.blueprints, {});
    const snap = (p.snapshots ?? {}) as Rec;
    assert.ok(!('stock' in snap) && !('skills' in snap) && !('blueprints' in snap) && !('slots' in snap) && !('busyUntil' in snap), Object.keys(snap).join());
    assert.equal(((p.decisions as Rec)[PART_KEY] as Rec).choice, 'buy');
  }
});

// ---- A blueprint node the engine leaves without a name is named by its recipe ----

test('a copy node without a name is named by the recipe in the summary, not "Type N"', async () => {
  const base = markedEngine();
  const bare = { plan: async (p: Rec) => {
    const plan = (await base.plan(p)) as Rec;
    return { ...plan, nodes: [...(plan.nodes as unknown[]), { key: '971:5', typeId: 971, activity: 5, kind: 'copy', jobIds: [] }] };
  } };
  const asked: number[] = [];
  const r = await rig({ engine: bare as never, recipe: async ({ typeId }) => { asked.push(typeId); return { name: 'Ishtar Blueprint' }; } });
  const steps = data(await r.call('industry_plan_summary')).steps as Rec[];
  assert.deepEqual(steps.filter((s) => s.activity === 'copy').map((s) => s.name), ['Ishtar Blueprint']);
  assert.deepEqual(asked, [971]);
  const failing = await rig({ engine: bare as never, recipe: async () => { throw new Error('down'); } });
  assert.deepEqual(((data(await failing.call('industry_plan_summary')).steps) as Rec[]).filter((s) => s.activity === 'copy').map((s) => s.name), ['Type 971'], 'a failed lookup keeps the fallback');
});
