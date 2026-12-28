// The split of one item by quantity (engine 2.4.0 NodeDecision.buyQuantity). The real-engine cases pin the
// engine's refusal of a split on a node that is not built, which is why the plugin drops a stale buyQuantity everywhere it writes decisions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlanCall, planOnce } from '../src/plan/run.js';
import { fromDraft } from '../src/plan/input.js';
import { keptDecisions } from '../src/track/replan.js';
import { splitOnlyIfBuilt } from '../src/plan/split.js';
import { MAX_PLAN_JOBS, capJobLimit, jobRows, jobsAtCap, overCap, runPasses, splitsFor, tighten, type Splits } from '../src/plan/longest.js';
import { explicitDecisions } from '../src/project/create.js';
import { engineHelper } from './fakes/oracle.js';
import { goldenDraft, goldenLive } from './fakes/plan-golden.js';

const ENGINE_NODE = '21009:1'; // Capital Propulsion Engine, an input of the Avatar

async function planWith(decisions: Record<string, unknown>, t: { skip(m: string): void }): Promise<{ ok: boolean; text: string; result?: any } | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return null; }
  const base = await goldenLive();
  const draft = goldenDraft();
  (draft.input as Record<string, unknown>).decisions = decisions;
  const { client } = await h.realClient();
  try {
    const out = await planOnce(client, draft, base);
    return { ok: true, text: '', result: out.result };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : String(e) };
  } finally { client.dispose(); }
}

test('engine 2.4.0: a split on a built node plans; the same split on a node switched to buy refuses the whole plan', { timeout: 900_000 }, async (t) => {
  const built = await planWith({ [ENGINE_NODE]: { choice: 'build', decidedBy: 'user', buyQuantity: 1 } }, t);
  if (built === null) return;
  assert.ok(built.ok, `a split on a built node plans: ${built.text}`);
  const stale = await planWith({ [ENGINE_NODE]: { choice: 'buy', decidedBy: 'user', buyQuantity: 1 } }, t);
  assert.equal(stale!.ok, false, 'a leftover buyQuantity on a bought node is refused');
  assert.match(stale!.text, /bad_request|buyQuantity/);
});

test('keptDecisions drops a leftover buyQuantity from a node that is not built, and the engine then plans', { timeout: 900_000 }, async (t) => {
  const kept = keptDecisions({ decisions: {
    [ENGINE_NODE]: { choice: 'buy', decidedBy: 'user', buyQuantity: 1 },
    '11567:1': { choice: 'build', decidedBy: 'user', buyQuantity: 1 },
  } });
  assert.equal(JSON.stringify(kept[ENGINE_NODE]), '{"choice":"buy","decidedBy":"user"}');
  assert.equal(JSON.stringify(kept['11567:1']), '{"choice":"build","decidedBy":"user","buyQuantity":1}', 'a built node keeps its split');
  const ok = await planWith({ [ENGINE_NODE]: kept[ENGINE_NODE] }, t);
  if (ok === null) return;
  assert.ok(ok.ok, `plans after the drop: ${ok.text}`);
});

test('explicitDecisions keeps a split on a built node and drops it from buy and stock; the stored value is a copy', () => {
  const user = {
    a: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 },
    b: { choice: 'buy', decidedBy: 'user', buyQuantity: 2500 },
    c: { decidedBy: 'user', buyQuantity: 5 },
  };
  const out = explicitDecisions({ nodes: [], warnings: [] }, user);
  assert.equal(JSON.stringify(out.a), '{"choice":"build","decidedBy":"user","buyQuantity":2500}');
  assert.equal(JSON.stringify(out.b), '{"choice":"buy","decidedBy":"user"}');
  assert.equal(JSON.stringify(out.c), '{"decidedBy":"user","buyQuantity":5}', 'no choice keeps the split');
  assert.equal(user.b.buyQuantity, 2500, 'the caller\'s decisions are not changed');
});

test('the wizard shape of a split plans on the real engine, and the same node bought later (plain buy) plans too', { timeout: 900_000 }, async (t) => {
  const split = await planWith({ [ENGINE_NODE]: { choice: 'build', decidedBy: 'user', buyQuantity: 2 } }, t);
  if (split === null) return;
  assert.ok(split.ok, `split: ${split.text}`);
  const bought = await planWith({ [ENGINE_NODE]: { choice: 'buy', decidedBy: 'user' } }, t);
  assert.ok(bought!.ok, `plain buy: ${bought!.text}`);
});

test('a split with no choice or an empty choice is kept (the engine accepts it); buy and stock drop it', async (t) => {
  assert.equal(JSON.stringify(splitOnlyIfBuilt({ decidedBy: 'user', buyQuantity: 2 })), '{"decidedBy":"user","buyQuantity":2}');
  assert.equal(JSON.stringify(splitOnlyIfBuilt({ choice: '', decidedBy: 'user', buyQuantity: 2 })), '{"choice":"","decidedBy":"user","buyQuantity":2}');
  assert.equal(JSON.stringify(splitOnlyIfBuilt({ choice: 'stock', decidedBy: 'user', buyQuantity: 2 })), '{"choice":"stock","decidedBy":"user"}');
  assert.equal(JSON.stringify(splitOnlyIfBuilt({ choice: 'buy', decidedBy: 'user', buyQuantity: 2 })), '{"choice":"buy","decidedBy":"user"}');
  const empty = await planWith({ [ENGINE_NODE]: splitOnlyIfBuilt({ choice: '', decidedBy: 'user', buyQuantity: 1 }) }, t);
  if (empty === null) return;
  assert.ok(empty.ok, `the engine plans a split with choice "": ${empty.text}`);
});

// ---- the longest job per project (src/plan/longest.ts) ---------------------------------------------------------------------
const H = 3600, D = 86_400, FLAGS = { thirtyDays: true, maxProductionLimit: true } as const;
/** A plan answer with these jobs (id `typeId:activity:ord`). */
const answer = (jobs: Array<[string, number, number]>, warnings: Array<{ code: string; node: string }> = []): unknown => ({
  jobs: jobs.map(([id, runs, seconds]) => ({ id, typeId: Number(id.split(':')[0]), activity: Number(id.split(':')[1]), runs, seconds })), warnings,
});

test('splitsFor repeats both flags and floors maxRuns', () => {
  // 100 runs of 3 h: a 7 d cap holds 56 runs (604800 / 10800 = 56).
  assert.deepEqual(splitsFor(answer([['10:1:0', 100, 100 * 3 * H]]), 7 * D), { '10:1': { ...FLAGS, maxRuns: 56 } });
});

test('a node whose every job fits the cap gets no split, though the rounded seconds of a short job give one run less', () => {
  // 100 runs in 6,284 s (rounded up) fit the two days 2,749 times; the 2,750 runs beside them take 172,788 s and fit: nothing is to be cut.
  const r = answer([['10:1:0', 2750, 172_788], ['10:1:1', 100, 6_284]]);
  assert.deepEqual(splitsFor(r, 2 * D), {});
  assert.equal(jobsAtCap(jobRows(r), 2 * D).jobs, 2, 'the count of the Longest job options agrees');
});

test('splitsFor never floors secondsPerRun', () => {
  // 3 runs of 3333.67 s: floored to 3333 s a run, 3 runs would fit 10 000 s; the exact figure gives 2.
  assert.deepEqual(splitsFor(answer([['10:1:0', 3, 10_001]]), 10_000), { '10:1': { ...FLAGS, maxRuns: 2 } });
});

test('a run longer than the cap gives maxRuns 1 and is reported', () => {
  const one = answer([['10:1:0', 4, 4 * 9 * D]]);
  assert.deepEqual(splitsFor(one, 7 * D), { '10:1': { ...FLAGS, maxRuns: 1 } });
  const split = answer([['10:1:0', 1, 9 * D], ['10:1:1', 1, 9 * D], ['10:1:2', 1, 9 * D], ['10:1:3', 1, 9 * D]]);
  assert.equal(overCap(split, 7 * D).length, 4);
});

test('splitsFor keys only manufacturing and reaction nodes, and only those whose longest job passes the cap', () => {
  const r = answer([['10:1:0', 100, 100 * 3 * H], ['11:11:0', 10, 10 * H], ['12:8:0', 5, 40 * D], ['13:3:0', 5, 40 * D]]);
  assert.deepEqual(Object.keys(splitsFor(r, 7 * D)), ['10:1'], 'a node inside the cap, invention and copying get no key');
});

test('the smallest maxRuns of a node\'s jobs rules', () => {
  const r = answer([['10:1:0', 10, 10 * H], ['10:1:1', 10, 10 * 5 * D]]);
  // The second job runs 5 d per run: 7 d holds 1 run.
  assert.deepEqual(splitsFor(r, 7 * D), { '10:1': { ...FLAGS, maxRuns: 1 } });
});

test('a product that passes 2^53 is exact', () => {
  // cap x runs is about 9e20: the float formula floor(cap * runs / seconds) gives 100002 here, the exact one 100001 (checked in node).
  const runs = 1_489_315_376_773_493, seconds = Number.MAX_SAFE_INTEGER;
  assert.equal(Math.floor((7 * D * runs) / seconds), 100_002, 'the float formula is off by one on this pair');
  assert.equal(Number((BigInt(7 * D) * BigInt(runs)) / BigInt(seconds)), 100_001);
  assert.deepEqual(splitsFor(answer([['10:1:0', runs, seconds]]), 7 * D), { '10:1': { ...FLAGS, maxRuns: 100_001 } });
});

test('cap 30 d sends no splits', () => {
  const r = answer([['10:1:0', 100, 100 * 100 * H]]);
  assert.deepEqual(splitsFor(r, 30 * D), {});
  assert.deepEqual(splitsFor(r, 40 * D), {});
});

test('tighten only lowers maxRuns, touches only over-cap nodes, and returns null when none is over', () => {
  const s2 = { '10:1': { ...FLAGS, maxRuns: 56 }, '11:1': { ...FLAGS, maxRuns: 20 } };
  // Node 10:1 still has a job over 7 d (56 runs took 7 d + 5 s: 10 805 s... a 3 h rounding gave 604 805 s); node 11:1 is inside.
  const pass2 = answer([['10:1:0', 56, 604_805], ['11:1:0', 20, 5 * D]]);
  const t = tighten(pass2, s2, 7 * D)!;
  assert.deepEqual(t, { '10:1': { ...FLAGS, maxRuns: 55 }, '11:1': { ...FLAGS, maxRuns: 20 } });
  assert.deepEqual(s2['10:1'], { ...FLAGS, maxRuns: 56 }, 'the input splits are not changed');
  assert.equal(tighten(answer([['10:1:0', 56, 604_800], ['11:1:0', 20, 5 * D]]), s2, 7 * D), null, 'none over the cap');
});

test('tighten returns null at a 30 d cap', () => {
  assert.equal(tighten(answer([['10:1:0', 56, 40 * D]]), { '10:1': { ...FLAGS, maxRuns: 56 } }, 30 * D), null);
});

test('tighten returns null when no maxRuns goes down', () => {
  const pass2 = answer([['10:1:0', 1, 9 * D]]);
  assert.equal(tighten(pass2, { '10:1': { ...FLAGS, maxRuns: 1 } }, 7 * D), null);
  assert.equal(overCap(pass2, 7 * D).length, 1, 'the run over the cap is still reported');
});

test('overCap checks each job\'s seconds', () => {
  const r = answer([['10:1:0', 1, 7 * D + 1], ['10:1:1', 1, 7 * D], ['11:11:0', 1, 7 * D - 1]]);
  assert.deepEqual(overCap(r, 7 * D).map((j) => j.id), ['10:1:0']);
});

test('overCap flags nothing at a 30 d cap', () => {
  assert.deepEqual(overCap(answer([['10:1:0', 1, 60 * D]]), 30 * D), []);
});

test('capJobLimit names the nodes whose job_limit warning is new after the cap', () => {
  const p1 = answer([], [{ code: 'job_limit', node: '10:1' }]);
  const pn = answer([], [{ code: 'job_limit', node: '10:1' }, { code: 'job_limit', node: '11:1' }, { code: 'price_missing', node: '12:1' }]);
  assert.deepEqual(capJobLimit(p1, pn), ['11:1']);
  assert.deepEqual(capJobLimit(p1, p1), []);
});

test('jobsAtCap counts the jobs a cap would make from pass 1, and names a node over the engine\'s limit', () => {
  const rows = [['10:1:0', 100, 100 * 3 * H], ['11:11:0', 2, 2 * H], ['12:8:0', 5, 5 * H]] as Array<[string, number, number]>;
  const jobs = (cap: number) => jobsAtCap((answer(rows) as { jobs: never[] }).jobs.map((j: any) => ({ ...j })), cap); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(jobs(30 * D), { jobs: 3, over: [] });
  assert.deepEqual(jobs(7 * D), { jobs: 2 + 1 + 1, over: [] }, '100 runs at 56 a job: 2; the others count once');
  const big = jobsAtCap((answer([['10:1:0', 200_000, 200_000 * H]]) as { jobs: never[] }).jobs.map((j: any) => ({ ...j })), H); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(big.over, ['10:1'], '200 000 one-hour runs at a one-hour cap make 200 000 jobs');
});

test('KI-38: jobsAtCap cuts the runs of an item together, and an item that fits the cap keeps its jobs', () => {
  // 57 + 57 runs at 56 a job are 3 jobs, not 2 + 2; item 11 has two jobs that fit and stay two.
  const r = answer([['10:1:0', 57, 57 * 3 * H], ['10:1:1', 57, 57 * 3 * H], ['11:11:0', 2, 2 * H], ['11:11:1', 2, 2 * H]]);
  assert.equal(jobsAtCap(jobRows(r), 7 * D).jobs, 3 + 2);
});

test('KI-38: jobs on invented or owned copies are cut one by one: a job uses one copy', () => {
  // Three copies of 4 runs, a day a run, at a cap of 3 days: 3, 1, 3, 1, 3, 1 (plan_jobs.go cutRuns), not 12 runs in 4 jobs.
  const made = { jobs: ['10:1:0', '10:1:1', '10:1:2'].map((id) => ({ id, typeId: 10, activity: 1, blueprintTypeId: 99, runs: 4, seconds: 4 * D })) };
  const at = (result: unknown, blueprints?: unknown[]): number => jobsAtCap(jobRows(result, { snapshots: { blueprints } }), 3 * D).jobs;
  assert.equal(at({ jobs: [...made.jobs, { id: '99:8:0', typeId: 99, activity: 8, blueprintTypeId: 98, runs: 1, seconds: D }] }), 6 + 1, 'invented');
  assert.equal(at(made, [{ type: 99, isCopy: true }]), 6, 'owned copies');
  assert.equal(at(made, [{ type: 99, isCopy: true }, { type: 99, isCopy: false }]), 4, 'the engine takes the original when there is one');
  assert.equal(at(made), 4, 'an assumed blueprint');
});

// The driver: the engine is a fake that records each call.
const fakeEngine = (answerFor: (input: Record<string, unknown>, n: number) => unknown) => {
  const calls: Array<Record<string, unknown>> = [];
  const plan = async (input: Record<string, unknown>): Promise<{ result: unknown }> => { calls.push(structuredClone(input)); return { result: answerFor(input, calls.length) }; };
  return { calls, plan };
};

test('runPasses: a cap of 30 d is one pass, and the input\'s old splits are dropped before it', async () => {
  const e = fakeEngine(() => answer([['10:1:0', 100, 100 * 3 * H]]));
  const out = await runPasses(e.plan, { targets: [], splits: { '10:1': { ...FLAGS, maxRuns: 3 } } }, 30 * D);
  assert.equal(e.calls.length, 1);
  assert.equal('splits' in e.calls[0]!, false);
  assert.equal('splits' in out.input, false);
});

test('runPasses: pass 2 carries the splits and, when a job is still over, pass 3 lowers them once', async () => {
  const e = fakeEngine((input, n) => {
    if (n === 1) return answer([['10:1:0', 100, 100 * 3 * H]]);
    const max = (input.splits as Record<string, { maxRuns: number }>)['10:1']!.maxRuns;
    return answer([['10:1:0', max, n === 2 ? 604_805 : 604_000]]);
  });
  const out = await runPasses(e.plan, { targets: [] } as { targets: never[]; splits?: Splits }, 7 * D);
  assert.equal(e.calls.length, 3);
  assert.equal(JSON.stringify((e.calls[1]!.splits as never)), JSON.stringify({ '10:1': { ...FLAGS, maxRuns: 56 } }));
  assert.equal(JSON.stringify((e.calls[2]!.splits as never)), JSON.stringify({ '10:1': { ...FLAGS, maxRuns: 55 } }));
  assert.equal(JSON.stringify(out.input.splits), JSON.stringify({ '10:1': { ...FLAGS, maxRuns: 55 } }), 'the last pass\'s input is returned');
});

test('pass 2 adds no A7 bare key: a bare key in a later pass throws an error that names the key and the pass', async () => {
  const e = fakeEngine((_i, n) => answer([['10:1:0', 100, 100 * 3 * H]], n === 2 ? [{ code: 'x', node: 'k' }] : []));
  await assert.rejects(runPasses(e.plan, { targets: [] }, 7 * D, { bare: (r) => (n2(r) ? ['10:1'] : []) }), /10:1.*Pass 2|Pass 2.*10:1/);
  function n2(r: { result: unknown }): boolean { return ((r.result as { warnings: unknown[] }).warnings.length) > 0; }
});

test('runPasses keepSplits: stored splits stay for nodes that fit, and only a node still over the cap is lowered', async () => {
  const e = fakeEngine((_input, n) => {
    if (n === 1) return answer([['10:1:0', 4, 4 * 100], ['20:1:0', 100, 100 * 3 * H]]);
    return answer([['10:1:0', 4, 400]]);
  });
  const stored: Splits = { '10:1': { ...FLAGS, maxRuns: 4 } };
  const out = await runPasses(e.plan, { targets: [], splits: stored } as { targets: never[]; splits?: Splits }, 7 * D, { keepSplits: true });
  assert.equal((e.calls[0]!.splits as Splits)['10:1']!.maxRuns, 4, 'pass 1 keeps the stored split');
  const sent = e.calls[1]!.splits as Splits;
  assert.equal(sent['10:1']!.maxRuns, 4, 'a node that fits keeps its stored maxRuns');
  assert.ok(sent['20:1'] !== undefined && sent['20:1'].maxRuns < 100, 'the node over the cap is lowered');
  assert.deepEqual(Object.keys(out.input.splits ?? {}).sort(), ['10:1', '20:1']);
});

test('runPasses keepSplits: with nothing over the cap the input is returned as it came, stored splits and all', async () => {
  const e = fakeEngine(() => answer([['10:1:0', 4, 400]]));
  const stored: Splits = { '10:1': { ...FLAGS, maxRuns: 4 } };
  const out = await runPasses(e.plan, { targets: [], splits: stored } as { targets: never[]; splits?: Splits }, 7 * D, { keepSplits: true });
  assert.equal(e.calls.length, 1);
  assert.deepEqual(out.input.splits, stored);
});

test('tighten leaves a node that fits the cap alone, even when its stored maxRuns is above what the cap allows', () => {
  // node 20 fits (10 runs at 20 000 s = 200 000 s); node 10 does not. Stored 20:1 maxRuns 50 stays; fit() alone would give 30.
  const pass2 = answer([['10:1:0', 56, 56 * 3 * H * 2], ['20:1:0', 10, 200_000]]);
  const had: Splits = { '10:1': { ...FLAGS, maxRuns: 56 }, '20:1': { ...FLAGS, maxRuns: 50 } };
  const t = tighten(pass2, had, 7 * D)!;
  assert.equal(t['20:1']!.maxRuns, 50);
  assert.ok(t['10:1']!.maxRuns < 56);
});

test('a job of exactly the cap is not over it', () => {
  const r = answer([['10:1:0', 4, 7 * D]]);
  assert.deepEqual(overCap(r, 7 * D), []);
  assert.equal(tighten(r, { '10:1': { ...FLAGS, maxRuns: 4 } }, 7 * D), null);
});

test('jobsAtCap names a node only past 100 000 jobs, not at exactly 100 000', () => {
  const rows = (n: number) => (answer([['10:1:0', n, n * H]]) as { jobs: never[] }).jobs.map((j: any) => ({ ...j })); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(jobsAtCap(rows(100_000), H).over, []);
  assert.deepEqual(jobsAtCap(rows(100_001), H).over, ['10:1']);
});

test('the longest job of a node sets the runs the split is measured against', () => {
  // two jobs of node 10: 4 runs of 1 day each (4 d) and 100 runs of 1 day each (100 d); the longer one decides whether a split is needed.
  const r = answer([['10:1:0', 100, 100 * D], ['10:1:1', 4, 4 * D]]);
  assert.ok(splitsFor(r, 7 * D)['10:1'] !== undefined);
});

test('a bare key in pass 3 throws too, and names pass 3', async () => {
  const e = fakeEngine((_i, n) => answer([['10:1:0', n === 1 ? 100 : 56, n === 1 ? 100 * 3 * H : 604_805]], n === 3 ? [{ code: 'x', node: 'k' }] : []));
  await assert.rejects(runPasses(e.plan, { targets: [] }, 7 * D, { bare: (r) => (((r.result as { warnings: unknown[] }).warnings.length) > 0 ? ['10:1'] : []) }), /Pass 3/);
});

// ---- a cap whose plan would pass 5,000 jobs is refused before pass 2 ----
test('W1: MAX_PLAN_JOBS is the Track\'s job bound, 5,000', () => {
  assert.equal(MAX_PLAN_JOBS, 5_000);
});

test('W1: a cap whose pass-1 estimate passes 5,000 jobs is refused with the estimate and no pass-2 call', async () => {
  const e = fakeEngine(() => answer([['10:1:0', 6_000, 6_000 * H], ['11:8:0', 1, H]]));
  const out = await runPasses(e.plan, { targets: [] } as { targets: never[]; splits?: Splits }, H);
  assert.equal(e.calls.length, 1, 'only pass 1 ran');
  assert.deepEqual(out.refused, { jobs: 6_001 });
  assert.equal('splits' in out.input, false, 'the input carries no splits of the refused cap');
});

test('W1: an estimate of exactly 5,000 jobs is not refused and pass 2 runs', async () => {
  const e = fakeEngine((_i, n) => answer([['10:1:0', n === 1 ? 5_000 : 1, n === 1 ? 5_000 * H : H]]));
  const out = await runPasses(e.plan, { targets: [] } as { targets: never[]; splits?: Splits }, H);
  assert.equal(e.calls.length, 2);
  assert.equal(out.refused, undefined);
});

test('KI-38: a plan the cap keeps within 5,000 jobs is planned, and one the estimate put too low is still refused by its own count', async () => {
  // 1,500 jobs of 3 one-day runs at a cap of 2 days: 4,500 runs in 2,250 jobs (3,000 when each job is cut alone); with 2,500 more jobs 4,750, not 5,500.
  const first = answer([...Array.from({ length: 1_500 }, (_, i): [string, number, number] => [`10:1:${i}`, 3, 3 * D]), ...filler(2_500)]);
  const cut = (n: number) => answer([...Array.from({ length: n }, (_, i): [string, number, number] => [`10:1:${i}`, 2, 2 * D]), ...filler(2_500)]);
  const fits = fakeEngine((_i, n) => (n === 1 ? first : cut(2_250)));
  const out = await runPasses(fits.plan, { targets: [] } as { targets: never[]; splits?: Splits }, 2 * D);
  assert.equal(out.refused, undefined);
  assert.equal(jobRows(out.result.result).length, 4_750);
  const low = fakeEngine((_i, n) => (n === 1 ? first : cut(3_000)));
  const no = await runPasses(low.plan, { targets: [] } as { targets: never[]; splits?: Splits }, 2 * D);
  assert.equal(low.calls.length, 2, 'no third pass');
  assert.deepEqual(no.refused, { jobs: 5_500 });
  assert.equal(no.result, no.pass1, 'the plan stays the one without the cap');
});

test('W1: an engine too_large from pass 2 becomes the same refusal, with no estimate', async () => {
  const tooLarge = Object.assign(new Error('industry: the answer is larger than the client takes'), { name: 'IndustryError', code: 'too_large' });
  const e = fakeEngine((_i, n) => { if (n === 2) throw tooLarge; return answer([['10:1:0', 100, 100 * 3 * H]]); });
  const out = await runPasses(e.plan, { targets: [] } as { targets: never[]; splits?: Splits }, 7 * D);
  assert.equal(e.calls.length, 2);
  assert.deepEqual(out.refused, { jobs: null });
  assert.equal('splits' in out.input, false);
});

test('W1: a too_large from pass 3 is refused too; any other pass-2 error and a store too_large still throw', async () => {
  const tooLarge = Object.assign(new Error('x'), { name: 'IndustryError', code: 'too_large' });
  const e3 = fakeEngine((_i, n) => { if (n === 3) throw tooLarge; return answer([['10:1:0', n === 1 ? 100 : 56, n === 1 ? 100 * 3 * H : 604_805]]); });
  assert.deepEqual((await runPasses(e3.plan, { targets: [] }, 7 * D)).refused, { jobs: null });
  const other = fakeEngine((_i, n) => { if (n === 2) throw Object.assign(new Error('boom'), { name: 'IndustryError', code: 'engine' }); return answer([['10:1:0', 100, 100 * 3 * H]]); });
  await assert.rejects(runPasses(other.plan, { targets: [] }, 7 * D), /boom/);
  const store = fakeEngine((_i, n) => { if (n === 2) throw Object.assign(new Error('store'), { name: 'StoreError', code: 'too_large' }); return answer([['10:1:0', 100, 100 * 3 * H]]); });
  await assert.rejects(runPasses(store.plan, { targets: [] }, 7 * D), /store/);
});

// ---- the jobs a later pass returns are counted too ----
// `filler(n)` is n one-job nodes that no cap touches (activity 8); the estimate from pass 1 counts them once each.
const filler = (n: number): Array<[string, number, number]> => Array.from({ length: n }, (_, i): [string, number, number] => [`${1000 + i}:8:0`, 1, 60]);

test('W2: a pass 3 that answers 5,001 jobs is refused with that count, though the estimate was within 5,000', async () => {
  const e = fakeEngine((_i, n) => {
    if (n === 1) return answer([['10:1:0', 100, 100 * 3 * H]]);
    if (n === 2) return answer([['10:1:0', 56, 604_805]]);
    return answer([['10:1:0', 55, 604_000], ...filler(5_000)]);
  });
  const out = await runPasses(e.plan, { targets: [] } as { targets: never[]; splits?: Splits }, 7 * D);
  assert.equal(e.calls.length, 3);
  assert.deepEqual(out.refused, { jobs: 5_001 });
  assert.equal('splits' in out.input, false, 'the refusal returns pass 1\'s input');
});

test('W2: a pass 2 that answers 5,001 jobs is refused and pass 3 is never asked', async () => {
  const e = fakeEngine((_i, n) => (n === 1 ? answer([['10:1:0', 100, 100 * 3 * H]]) : answer([['10:1:0', 56, 604_805], ...filler(5_000)])));
  const out = await runPasses(e.plan, { targets: [] } as { targets: never[]; splits?: Splits }, 7 * D);
  assert.equal(e.calls.length, 2, 'pass 3 was not asked for');
  assert.deepEqual(out.refused, { jobs: 5_001 });
});

test('W2: a pass 2 that answers 5,001 jobs and needs no pass 3 is refused too', async () => {
  const e = fakeEngine((_i, n) => (n === 1 ? answer([['10:1:0', 100, 100 * 3 * H]]) : answer([['10:1:0', 56, 604_000], ...filler(5_000)])));
  const out = await runPasses(e.plan, { targets: [] } as { targets: never[]; splits?: Splits }, 7 * D);
  assert.equal(e.calls.length, 2);
  assert.deepEqual(out.refused, { jobs: 5_001 });
});

test('W2: a pass 3 that answers exactly 5,000 jobs is accepted', async () => {
  const e = fakeEngine((_i, n) => {
    if (n === 1) return answer([['10:1:0', 100, 100 * 3 * H]]);
    if (n === 2) return answer([['10:1:0', 56, 604_805]]);
    return answer([['10:1:0', 55, 604_000], ...filler(4_999)]);
  });
  const out = await runPasses(e.plan, { targets: [] } as { targets: never[]; splits?: Splits }, 7 * D);
  assert.equal(out.refused, undefined);
  assert.equal(e.calls.length, 3);
});

// ---- the driver with the load assignment as `assignFor` ----
import { assignByLoad } from '../src/plan/assign-load.js';
import type { LoadPilot } from '../src/plan/assign-load.js';

/** A plan answer with `nodes[]` as the engine answers (`key`, `activity`, `stage`, `jobIds`), one node per node key of the jobs. */
const answerN = (jobs: Array<[string, number, number]>): unknown => {
  const base = answer(jobs) as { jobs: Array<{ id: string; activity: number }> };
  const keys = [...new Set(base.jobs.map((j) => j.id.split(':').slice(0, 2).join(':')))];
  return { ...base, nodes: keys.map((key) => ({ key, activity: Number(key.split(':')[1]), stage: 'components', jobIds: base.jobs.filter((j) => j.id.startsWith(`${key}:`)).map((j) => j.id) })) };
};
const PA: LoadPilot = { characterId: 1, member: 'Pilot A', manufacturing: true, reactions: true, science: true };
const PB: LoadPilot = { characterId: 2, member: 'Pilot B', manufacturing: true, reactions: true, science: true };
const hook = (pool: LoadPilot[]) => (r: { result: unknown }) => assignByLoad(r.result, {}, pool);
const unitOf = (c: Record<string, unknown>): Record<string, { member: string; characterId: number }> | undefined => c.assignmentUnit as never;

test('T6 at the 30 d cap, two pilots: pass 2 runs with assignmentUnit and nodes are spread by load', async () => {
  const e = fakeEngine(() => answerN([['10:1:0', 1, 10 * H], ['20:1:0', 1, 6 * H], ['30:1:0', 1, 5 * H]]));
  const out = await runPasses(e.plan, { targets: [] } as Record<string, unknown>, 30 * D, { assignFor: hook([PA, PB]) });
  assert.equal(e.calls.length, 2, 'pass 1, pass 2, and no pass 3');
  assert.equal('assignmentUnit' in e.calls[0]!, false, 'pass 1 carries none');
  assert.equal('splits' in e.calls[1]!, false);
  assert.deepEqual(unitOf(e.calls[1]!), {
    '10:1': { member: 'Pilot A', characterId: 1 }, '20:1': { member: 'Pilot B', characterId: 2 }, '30:1': { member: 'Pilot B', characterId: 2 },
  });
  assert.deepEqual(out.input.assignmentUnit, unitOf(e.calls[1]!), 'the returned input holds the assignment');
});

test('T6, KI-36: one pilot in the pool gets every node in a second pass; an empty pool runs none at 30 d', async () => {
  const e = fakeEngine(() => answerN([['10:1:0', 1, 10 * H], ['20:1:0', 1, 6 * H]]));
  const none = await runPasses(e.plan, { targets: [] } as Record<string, unknown>, 30 * D, { assignFor: hook([]) });
  assert.equal(e.calls.length, 1);
  assert.equal('assignmentUnit' in none.input, false);
  const out = await runPasses(e.plan, { targets: [] } as Record<string, unknown>, 30 * D, { assignFor: hook([PA]) });
  assert.equal(e.calls.length, 3, 'pass 1, pass 2, and no pass 3');
  assert.deepEqual(unitOf(out.input), { '10:1': { member: 'Pilot A', characterId: 1 }, '20:1': { member: 'Pilot A', characterId: 1 } });
});

test('T6: with the hook, pass 1 never carries a stored assignmentUnit, with or without keepSplits', async () => {
  for (const keepSplits of [false, true]) {
    const e = fakeEngine(() => answerN([['10:1:0', 1, H]]));
    const out = await runPasses(e.plan, { targets: [], assignmentUnit: { '10:1': { member: 'Pilot A', characterId: 1 } } } as Record<string, unknown>, 30 * D, { keepSplits, assignFor: hook([]) });
    assert.equal('assignmentUnit' in e.calls[0]!, false, `keepSplits ${keepSplits}`);
    assert.equal('assignmentUnit' in out.input, false);
  }
});

test('T6: pass 3 sends the pass-2 assignmentUnit unchanged', async () => {
  // Pool order B, A: a tie at equal load goes to the lower character id whatever the pool order, so the larger node goes to Pilot A. Pass 2
  // shows A's job over the cap, so pass 3 lowers maxRuns and keeps A.
  const e = fakeEngine((input, n) => {
    if (n === 1) return answerN([['10:1:0', 100, 100 * 3 * H], ['20:1:0', 2, 2 * H]]);
    const max = (input.splits as Record<string, { maxRuns: number }>)['10:1']!.maxRuns;
    return answerN([['10:1:0', max, n === 2 ? 604_805 : 604_000], ['20:1:0', 2, 2 * H]]);
  });
  const out = await runPasses(e.plan, { targets: [] } as Record<string, unknown>, 7 * D, { assignFor: hook([PB, PA]) });
  assert.equal(e.calls.length, 3);
  assert.equal(unitOf(e.calls[1]!)!['10:1']!.member, 'Pilot A');
  assert.deepEqual(unitOf(e.calls[2]!), unitOf(e.calls[1]!), 'the same assignment, node for node');
  assert.ok((e.calls[2]!.splits as Splits)['10:1']!.maxRuns < (e.calls[1]!.splits as Splits)['10:1']!.maxRuns, 'a lower maxRuns');
  assert.deepEqual(out.input.assignmentUnit, unitOf(e.calls[1]!));
});

// Splitting jobs to a 1-day cap never makes a plan cheaper (checked 2026-12-23: the cap does not change the fees, only per-job rounding).
test('real engine: the total at a 1-day cap is not below the total at 30 d, and the fees are equal', { timeout: 900_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const live = await goldenLive();
  const input = fromDraft(goldenDraft());
  const { client } = await h.realClient();
  try {
    const run = async (i: Record<string, unknown>): Promise<{ result: any }> => ({ result: await client.plan(buildPlanCall(i as never, live).params) }); // eslint-disable-line @typescript-eslint/no-explicit-any
    const at = async (cap: number): Promise<{ total: bigint; fees: bigint }> => {
      const out = await runPasses(run, input as unknown as Record<string, unknown>, cap);
      const c = out.result.result.totals.cost;
      return { total: BigInt(c.total), fees: BigInt(c.fees ?? 0) };
    };
    const long = await at(30 * D), short = await at(D);
    assert.ok(short.total >= long.total, `1 d ${short.total} >= 30 d ${long.total}`);
    assert.equal(short.fees, long.fees);
  } finally { client.dispose(); }
});
