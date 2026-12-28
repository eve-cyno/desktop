// The privacy gate of evecyno.industry. A project full of private markers (a character, stock, an owned blueprint,
// a structure, a system) is planned by an engine that echoes every one of them back, as a real engine answers job rows and stock taken.
// Every tool's every answer is recorded, and none may hold a marker, by string or by number; every path in an answer must be on the
// allowlist below; the host's validator (newPluginAjv) accepts every answer and refuses one with a stock field or a character class.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ToolResult } from '../src/service/tools.js';
import { T0, B } from './fakes/runner.js';
import { pluginAjv, serviceSchemas, numbersIn, markedInput, MARK_STRINGS, MARK_NUMBERS, MARK_STOCK, TARGET_KEY, PART_KEY } from './fakes/service.js';
import { rig, PRICES } from './fakes/tools-rig.js';

type Rec = Record<string, unknown>;
const REF = /[pn]_[0-9a-f]{16}/g;

/** Every answer of every tool, successes and errors, over a marked project (and a second one built with stock). */
async function record(): Promise<ToolResult[]> {
  const out: ToolResult[] = [];
  const r = await rig({ prices: PRICES, specs: [{ id: B, created: T0, input: markedInput({ partChoice: 'build' }) }] });
  r.open.id = null;
  const call = async (tool: string, args?: Rec): Promise<ToolResult> => { const x = await r.call(tool, args); out.push(x); return x; };
  const list = await call('industry_plan_summary');
  r.open.id = B;
  const s = await call('industry_plan_summary');
  const d = (s as { data: Rec }).data;
  await call('industry_plan_summary', { projectRef: (((list as { data: Rec }).data.projects as Rec[])[0]!).ref as string });
  for (const step of d.steps as Rec[]) {
    await call('industry_explain_job', { stepRef: step.ref as string });
    await call('industry_propose', { stepRef: step.ref as string, choice: 'buy', reason: 'cheaper' });
    await call('industry_propose', { stepRef: step.ref as string, choice: 'buy' });
  }
  await call('industry_run_assist');
  await call('industry_run_assist', { projectRef: d.ref as string });
  await call('industry_explain_job', { stepRef: 'n_0000000000000000' });
  await call('industry_plan_summary', { projectRef: 'p_0000000000000000' });
  // The engine echoed the markers back: the recording means something only if it did.
  const echoed = JSON.stringify(r.engine.calls) + JSON.stringify(await r.engine.plan(r.engine.calls[0]!));
  assert.ok(echoed.includes('MARK-CHAR-7731') && echoed.includes('MARK-STRUCT'), 'the engine echoes the markers');
  return out;
}

test('recording: no answer of any tool holds a marker, by string (refs blanked) or by number', async () => {
  const out = await record();
  assert.ok(out.length >= 10);
  const text = JSON.stringify(out).replace(REF, 'REF');
  for (const m of MARK_STRINGS) assert.ok(!text.includes(m), `string marker ${m}`);
  for (const n of MARK_NUMBERS) if (String(n).length >= 4) assert.ok(!text.includes(String(n)), `number marker ${n} as text`);
  const nums = new Set(numbersIn(out));
  for (const n of MARK_NUMBERS) assert.ok(!nums.has(n), `number marker ${n}`);
  assert.ok(!text.includes(String(MARK_STOCK * 100)), 'no stock-derived ISK');
});

// ---- the allowlist: every leaf path an answer may hold (array indices as []) ----
const ALLOWED = new Set([
  'status', 'class',
  'data.projects[].ref', 'data.projects[].name', 'data.projects[].revision',
  'data.ref', 'data.name', 'data.revision', 'data.finishHours',
  'data.products[].ref', 'data.products[].name', 'data.products[].quantity',
  ...['jobs', 'manufacturingRuns', 'reactionRuns', 'inventionAttempts', 'incomplete', 'buyIsk', 'feesIsk', 'totalIsk', 'perUnitIsk'].map((k) => `data.totals.${k}`),
  'data.stages[].stage', 'data.stages[].steps', 'data.stages[].jobsDone', 'data.stages[].jobsTotal',
  'data.steps[].ref', 'data.steps[].name', 'data.steps[].activity', 'data.steps[].choice', 'data.steps[].decidedBy',
  'data.activity', 'data.planInput.me', 'data.planInput.te',
  // No fee term and no security: a fee term with the EIV gives the system cost index, the index a system (the privacy gate: no location).
  // rigsE4 does tell a coarse security band (a rig's factor scales with security: three values); it is accepted under the
  // disclosed rig terms, since a band is not a location.
  ...['materialFactorE4', 'timeFactorE4', 'structureE4', 'rigsE4'].map((k) => `data.perRun.${k}`),
  'data.facility.kind',
  'data.posted', 'data.pending', 'data.count', 'data.finishChangeHours',
]);

/** The leaf paths of a value that are not on the allowlist. */
export function strayPaths(v: unknown, p = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => strayPaths(x, `${p}[]`));
  if (typeof v === 'object' && v !== null) return Object.entries(v).flatMap(([k, x]) => strayPaths(x, p === '' ? k : `${p}.${k}`));
  return ALLOWED.has(p) ? [] : [p];
}

test('allowlist walk: every path of every recorded answer is allowed', async () => {
  const out = await record();
  assert.deepEqual(out.flatMap((x) => strayPaths(x)), []);
});

test('allowlist walk, mutation proof: a stray field anywhere is caught', async () => {
  const out = await record();
  const summary = out.find((x) => x.status === 'ok' && 'steps' in (x as { data: Rec }).data) as { data: Rec };
  const explain = out.find((x) => x.status === 'ok' && 'perRun' in (x as { data: Rec }).data) as { data: Rec };
  const mutants: [string, (c: { data: Rec }) => void][] = [
    ['data.stock', (c) => { c.data.stock = 1; }],
    ['data.steps[].characterId', (c) => { (c.data.steps as Rec[])[0]!.characterId = 1; }],
    ['data.totals.stockIsk', (c) => { (c.data.totals as Rec).stockIsk = '1.00'; }],
    ['data.stages[].member', (c) => { (c.data.stages as Rec[])[0]!.member = 'x'; }],
  ];
  for (const [path, mutate] of mutants) {
    const c = structuredClone(summary);
    mutate(c);
    assert.deepEqual(strayPaths(c), [path]);
  }
  for (const [path, mutate] of [
    ['data.planInput.meSource', (c: { data: Rec }) => { (c.data.planInput as Rec).meSource = 'owned'; }],
    ['data.facility.systemId', (c: { data: Rec }) => { (c.data.facility as Rec).systemId = 1; }],
    ['data.perRun.feeIsk', (c: { data: Rec }) => { (c.data.perRun as Rec).feeIsk = '25000.00'; }],
    ['data.perRun.securityE4', (c: { data: Rec }) => { (c.data.perRun as Rec).securityE4 = 19_000; }],
    ['data.facility.security', (c: { data: Rec }) => { (c.data.facility as Rec).security = 'low'; }],
  ] as const) {
    const c = structuredClone(explain);
    mutate(c);
    assert.deepEqual(strayPaths(c), [path]);
  }
});

test('the host validator accepts every recorded answer and refuses a stock field or a character class', async () => {
  const v = pluginAjv().compile(serviceSchemas().toolsCall.result);
  const out = await record();
  for (const x of out) assert.ok(v(x), `${JSON.stringify(x)} ${JSON.stringify(v.errors)}`);
  const summary = structuredClone(out.find((x) => x.status === 'ok' && 'totals' in (x as { data: Rec }).data)) as { data: Rec; class: string };
  assert.ok(v(summary));
  assert.ok(!v({ ...summary, data: { ...summary.data, stock: [{ typeId: 34, quantity: MARK_STOCK }] } }), 'a stock field');
  assert.ok(!v({ ...summary, data: { ...summary.data, totals: { ...(summary.data.totals as Rec), stockIsk: '1.00' } } }), 'a nested stock field');
  assert.ok(!v({ ...summary, class: 'character' }), 'a character class');
  assert.ok(!v({ status: 'not_found', class: 'character' }), 'an error of character class');
  const explain = structuredClone(out.find((x) => x.status === 'ok' && 'perRun' in (x as { data: Rec }).data)) as { data: Rec };
  assert.ok(!v({ ...explain, data: { ...explain.data, planInput: { ...(explain.data.planInput as Rec), meSource: 'owned' } } }), 'meSource');
  assert.ok(!v({ ...explain, data: { ...explain.data, facility: { kind: 'structure', security: 'low' } } }), 'a facility security');
  assert.ok(!v({ ...explain, data: { ...explain.data, perRun: { ...(explain.data.perRun as Rec), feeIsk: { index: '25000.00' } } } }), 'a fee term');
});

test('the recording covers every tool and every step of the marked project', async () => {
  const out = await record();
  const ok = out.filter((x) => x.status === 'ok').map((x) => Object.keys((x as { data: Rec }).data).sort().join());
  assert.ok(ok.some((k) => k === 'projects'));
  assert.ok(ok.some((k) => k.includes('totals')));
  assert.equal(ok.filter((k) => k.includes('perRun')).length, 2, `explain of ${TARGET_KEY} and ${PART_KEY}`);
  assert.ok(ok.some((k) => k === 'pending,posted'));
  assert.ok(ok.some((k) => k === 'count,finishChangeHours'));
});
