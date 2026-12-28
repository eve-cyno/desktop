// The 5,000-job limit of every plan, on a fake client. The probe counts before the plan is asked for; the plan itself is
// checked on its exact count; a refusal is always the player's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAN_TOO_LARGE, PLAN_TOO_MANY, PlanSizeError, checkJobs, plainSize, plainText, planErrTitle, planTooManyText, rowsClient, withinLimit, withoutBuy } from '../src/plan/job-guard.js';

type Rec = Record<string, unknown>;
const HOUR = 3_600;
const jobs = (n: number): Rec[] => Array.from({ length: n }, (_, i) => ({ id: `34:1:${i + 1}`, typeId: 34, activity: 1, runs: 1, seconds: HOUR }));
const RAW = 'industry: the answer is larger than the client takes';
const tooLarge = (): Error => Object.assign(new Error(RAW), { name: 'IndustryError', code: 'too_large' });
const isProbe = (p: Rec): boolean => (p.split as Rec).thirtyDays === false;
const qty = (p: Rec): number => (p.targets as Array<{ quantity: number }>)[0]!.quantity;
const params = (quantity: number, more: Rec = {}): Rec => ({ targets: [{ typeId: 34, quantity }], split: { thirtyDays: true, maxProductionLimit: true }, ...more });

/** One item, one run a unit, `limit` runs a copy. A probe answers one unsplit job of all the runs; the plan answers the cut jobs. */
function engine(o: { limit?: number; recipe?: boolean; plan?: (p: Rec) => unknown } = {}) {
  const limit = o.limit ?? 1;
  const calls: Rec[] = [];
  const client = {
    plan: async (p: Rec): Promise<unknown> => {
      calls.push(p);
      if (isProbe(p)) return { jobs: [{ id: '34:1:1', typeId: 34, activity: 1, runs: qty(p), seconds: qty(p) }] };
      return o.plan === undefined ? { jobs: jobs(Math.ceil(qty(p) / limit)) } : o.plan(p);
    },
    ...(o.recipe === false ? {} : { recipe: async () => ({ activities: [{ activity: 1, runsPerCopy: limit }] }) }),
  };
  return { client, calls, real: () => calls.filter((p) => !isProbe(p)), probes: () => calls.filter(isProbe) };
}
const refused = async (p: Promise<unknown>): Promise<PlanSizeError> => {
  try { await p; } catch (e) { assert.ok(e instanceof PlanSizeError, String(e)); return e; }
  throw new Error('not refused');
};

test('the words: what happened and what to do, with no facility and no engine text', () => {
  assert.equal(planTooManyText(10_005), 'The plan needs 10,005 jobs; Industry plans at most 5,000. Mark items Buy, lower the quantity or split it into several projects.');
  assert.equal(planTooManyText(10_005, true), 'The plan needs about 10,005 jobs; Industry plans at most 5,000. Mark items Buy, lower the quantity or split it into several projects.');
  assert.equal(PLAN_TOO_LARGE, 'The plan is too large to work out. Mark items Buy, lower the quantity or split it into several projects.');
  assert.equal(planErrTitle(new PlanSizeError('x', null), 'Plan failed'), 'The plan is too large');
  assert.equal(planErrTitle(new Error('x'), 'Plan failed'), 'Plan failed');
});

test('5,000 jobs fit and 5,001 do not, on the exact count', async () => {
  checkJobs({ jobs: jobs(5_000) });
  assert.throws(() => checkJobs({ jobs: jobs(5_001) }), (e) => e instanceof PlanSizeError && e.jobs === 5_001 && e.message === planTooManyText(5_001));
  const fits = engine();
  assert.equal(((await withinLimit(fits.client).plan(params(5_000))) as { jobs: unknown[] }).jobs.length, 5_000);
  const over = engine();
  assert.equal((await refused(withinLimit(over.client).plan(params(5_001)))).message, planTooManyText(5_001), 'close to the limit the count is exact');
  assert.equal(over.real().length, 1);
});

test('well over the limit the plan itself is never asked for, and the probes stay small', async () => {
  const e = engine();
  const err = await refused(withinLimit(e.client).plan(params(1_000_000)));
  assert.equal(err.message, planTooManyText(1_000_000, true));
  assert.equal(e.real().length, 0, 'the large answer is never built');
  assert.ok(e.probes().every((p) => qty(p) < 100_000), `probed ${e.probes().map(qty).join(', ')}`);
});

test('the production limit and the 30 days both cut the count; a large quantity that fits is planned as asked', async () => {
  const e = engine({ limit: 300 });
  const p = params(1_000_000);
  await withinLimit(e.client).plan(p);
  assert.equal(e.real().length, 1);
  assert.equal(e.real()[0], p, 'the plan is asked for with the same params');
  const slow = { plan: async (q: Rec) => ({ jobs: [{ id: '34:1:1', typeId: 34, activity: 1, runs: qty(q), seconds: qty(q) * 30 * 24 * HOUR }] }), recipe: async () => ({ activities: [] }) };
  assert.equal((await refused(withinLimit(slow).plan(params(20_000)))).jobs, 10_000, 'one run more than fits: 2 runs a job');
});

test('only the caps the input asks for are counted: with splitting off no plan is refused for jobs it does not have', async () => {
  const off = { thirtyDays: false, maxProductionLimit: false };
  const calls: Rec[] = [];
  // 100,000 runs, 1 run a copy, 30 days a run: either cap alone would make 50,000 jobs or more.
  const client = {
    plan: async (p: Rec) => { calls.push(p); return { jobs: [{ id: '34:1:1', typeId: 34, activity: 1, runs: qty(p), seconds: qty(p) * 30 * 24 * HOUR }] }; },
    recipe: async () => ({ activities: [{ activity: 1, runsPerCopy: 1 }] }),
  };
  for (const split of [off, undefined]) await withinLimit(client).plan(params(100_000, { split }));
  assert.equal(calls.length, 2, 'nothing to cut: the plan is its own count');
  await withinLimit(client).plan(params(100_000, { split: { thirtyDays: true, maxProductionLimit: true }, splits: { '34:1': off } }));
  assert.equal((await refused(withinLimit(client).plan(params(100_000, { split: { ...off, thirtyDays: true } })))).jobs, 50_000);
  assert.equal((await refused(withinLimit(client).plan(params(100_000, { split: { ...off, maxProductionLimit: true } })))).jobs, 100_000);
});

test('kept splits count in the probe but are not sent with it', async () => {
  const e = engine({ limit: 1_000_000 });
  const err = await refused(withinLimit(e.client).plan(params(100_000, { splits: { '34:1': { maxRuns: 10 } } })));
  assert.equal(err.jobs, 10_000);
  assert.ok(e.probes().every((p) => p.splits === undefined));
});

test('a small order is not probed, and a client without recipes is checked on the plan alone', async () => {
  const small = engine();
  await withinLimit(small.client).plan(params(10));
  assert.equal(small.probes().length, 0);
  const bare = engine({ recipe: false });
  assert.equal((await refused(withinLimit(bare.client).plan(params(7_000)))).message, planTooManyText(7_000));
  assert.equal(bare.probes().length, 0);
});

test('an input that fitted is not probed again for a decision to buy, but is for one to build', async () => {
  const e = engine();
  const g = withinLimit(e.client);
  await g.plan(params(100));
  const n = e.probes().length;
  assert.ok(n > 0);
  await withinLimit(e.client).plan(params(100, { decisions: { '34:1': { choice: 'buy' } }, now: 'later' }));
  assert.equal(e.probes().length, n);
  await g.plan(params(100, { decisions: { '34:1': { choice: 'build' } } }));
  assert.ok(e.probes().length > n);
  const m = e.probes().length;
  await g.plan(params(101));
  assert.ok(e.probes().length > m, 'another quantity is counted again');
});

test('too_large never reaches the player raw, whether the probe or the plan meets it; other errors stay as they are', async () => {
  const e = engine({ plan: () => { throw tooLarge(); } });
  const err = await refused(withinLimit(e.client).plan(params(100)));
  assert.equal(err.message, PLAN_TOO_LARGE);
  assert.equal(err.jobs, null);
  const other = new Error('boom');
  assert.equal(plainSize(other), other);
  const store = Object.assign(new Error('full'), { name: 'StoreError', code: 'too_large' });
  assert.equal(plainSize(store), store, 'a store too_large is not the plan\'s');
  // A probe past the size cap: the whole plan is larger still, so it is refused at once.
  let whole = 0;
  const probe = { plan: async (p: Rec) => { if (isProbe(p)) throw tooLarge(); whole++; return { jobs: jobs(3) }; }, recipe: async () => ({}) };
  assert.equal((await refused(withinLimit(probe).plan(params(100)))).message, PLAN_TOO_LARGE);
  assert.equal(whole, 0);
});

test('a failure of the engine client in the probe or the recipe is passed on at once, never asked again as the full plan', { timeout: 30_000 }, async () => {
  for (const code of ['timeout', 'unavailable', 'cancelled', 'worker_failed']) {
    const err = Object.assign(new Error('industry: x'), { name: 'IndustryError', code });
    for (const at of ['plan', 'recipe']) {
      let real = 0;
      const client = {
        plan: async (p: Rec) => { if (!isProbe(p)) { real++; return { jobs: jobs(3) }; } if (at === 'plan') throw err; return { jobs: [{ id: '34:1:1', typeId: 34, activity: 1, runs: qty(p), seconds: 1 }] }; },
        recipe: async () => { throw err; },
      };
      await assert.rejects(withinLimit(client).plan(params(100_000)), (e) => e === err, `${code} at ${at}`);
      assert.equal(real, 0, `${code} at ${at}: the full plan is not asked for`);
    }
  }
  // Anything that is not the engine's own refusal is passed on as well.
  await assert.rejects(withinLimit({ plan: async () => { throw new TypeError('boom'); }, recipe: async () => ({}) }).plan(params(100_000)), /boom/);
});

test('an engine refusal of the probe or the recipe leaves the answer to the plan', { timeout: 30_000 }, async () => {
  const err = Object.assign(new Error('bad'), { name: 'IndustryError', code: 'bad_params' });
  const client = { plan: async (p: Rec) => { if (isProbe(p)) throw err; return { jobs: jobs(3) }; }, recipe: async () => { throw err; } };
  assert.equal(((await withinLimit(client).plan(params(100_000))) as { jobs: unknown[] }).jobs.length, 3);
});

test('a mixed order whose small target the probe rounds up says "more than 5,000", not a number', { timeout: 30_000 }, async () => {
  const client = {
    plan: async (p: Rec) => ({ jobs: (p.targets as Array<{ typeId: number; quantity: number }>).map((x) => ({ id: `${x.typeId}:1:1`, typeId: x.typeId, activity: 1, runs: x.quantity, seconds: 1 })) }),
    recipe: async () => ({ activities: [{ activity: 1, runsPerCopy: 1 }] }),
  };
  const mixed = await refused(withinLimit(client).plan(params(1, { targets: [{ typeId: 34, quantity: 1_000_000 }, { typeId: 35, quantity: 1 }] })));
  assert.equal(mixed.message, PLAN_TOO_MANY);
  assert.equal(mixed.message, 'The plan needs more than 5,000 jobs; Industry plans at most 5,000. Mark items Buy, lower the quantity or split it into several projects.');
  assert.deepEqual([mixed.jobs, mixed.overLimit], [null, true]);
  assert.match((await refused(withinLimit(client).plan(params(1, { targets: [{ typeId: 34, quantity: 1_000_000 }, { typeId: 35, quantity: 500_000 }] })))).message, /about 1,500,000 jobs/);
});

test('the rows are planned with splitting off and no kept splits; invention is left out only where it alone passes the limit', { timeout: 30_000 }, async () => {
  const invention = { enabled: true };
  const sent: Rec[] = [];
  // One unsplit job per invented unit, as the engine makes them.
  const client = { plan: async (p: Rec) => { sent.push(p); return { jobs: p.invention === undefined ? jobs(1) : jobs(qty(p)) }; } };
  const run = async (p: Rec): Promise<Rec> => { sent.length = 0; await rowsClient(client).plan(p); return sent.at(-1)!; };
  const off = { thirtyDays: false, maxProductionLimit: false };
  assert.deepEqual(await run(params(1e12, { splits: { '34:1': { maxRuns: 1 } } })), { targets: [{ typeId: 34, quantity: 1e12 }], split: off });
  assert.equal(sent.length, 1);
  assert.deepEqual((await run(params(4_000, { invention }))).invention, invention);
  assert.equal((await run(params(20_000, { invention }))).invention, undefined);
  assert.ok(sent.slice(0, -1).every((p) => qty(p) < 20_000), 'the large answer is never asked for');
});

test('a refused question is not worked out again, and its rows need no probe of their own', { timeout: 30_000 }, async () => {
  const invention = { enabled: true }, snapshots = { prices: { 34: 5n } };
  for (const [quantity, reals] of [[5_001, 1], [50_000, 0]] as const) {
    const e = engine();
    const g = withinLimit(e.client);
    const first = await refused(g.plan(params(quantity, { invention, snapshots, now: 1 })));
    const asked = e.calls.length;
    assert.equal(e.real().length, reals);
    assert.equal((await refused(g.plan(params(quantity, { invention, snapshots, now: 2 })))).message, first.message);
    assert.equal(e.calls.length, asked, 'the same question, a moment later');
    await rowsClient(e.client).plan(params(quantity, { invention, snapshots, now: 3 }));
    assert.equal(e.calls.length, asked + 1, 'only the rows themselves');
    assert.deepEqual(e.calls.at(-1)!.invention, invention, 'one job an item without splitting: invention stays');
    await refused(g.plan(params(quantity, { invention, snapshots, now: 4, decisions: { '35:1': { choice: 'buy' } } })));
    assert.ok(e.calls.length > asked + 2, 'another decision is another question');
  }
  // A job per unit whatever the splitting: the refusal's own count leaves invention out of the rows.
  const flat: Rec[] = [];
  const many = { plan: async (p: Rec) => { flat.push(p); return { jobs: jobs(qty(p)) }; }, recipe: async () => ({ activities: [] }) };
  await refused(withinLimit(many).plan(params(50_000, { invention })));
  const before = flat.length;
  await rowsClient(many).plan(params(50_000, { invention }));
  assert.equal(flat.length, before + 1);
  assert.equal(flat.at(-1)!.invention, undefined);
  // Only refusals are kept: a failure is asked again.
  let fail = true;
  const e = engine();
  const flaky = { ...e.client, plan: async (p: Rec) => { if (fail) throw Object.assign(new Error('industry: timeout'), { name: 'IndustryError', code: 'timeout' }); return e.client.plan(p); } };
  await assert.rejects(withinLimit(flaky).plan(params(20)));
  fail = false;
  await withinLimit(flaky).plan(params(20));
});

test('no failure reads as the engine client wrote it', { timeout: 30_000 }, () => {
  const ind = (code: string, text: string): Error => Object.assign(new Error(text), { name: 'IndustryError', code });
  assert.equal(plainText(ind('timeout', 'industry: timed out')), 'Industry took too long to answer. Try again.');
  assert.equal(plainText(ind('cancelled', 'industry: cancelled')), 'The calculation was cancelled. Try again.');
  assert.equal(plainText(tooLarge()), PLAN_TOO_LARGE);
  assert.equal(plainText(new Error('industry: this runtime lacks x')), 'This runtime lacks x');
  assert.equal(plainText(new Error('boom')), 'boom');
  assert.equal(plainText(new Error(''), 'no'), 'no');
});

test('a cut group counts at least one job, also when no cap applies to it', { timeout: 30_000 }, async () => {
  // 7,000 items of many runs each; only the production limit is on, and no recipe has one: the engine cuts nothing.
  const only = { split: { thirtyDays: false, maxProductionLimit: true } };
  const client = { plan: async (p: Rec) => ({ jobs: Array.from({ length: 7_000 }, (_, i) => ({ id: `${i + 1}:1:1`, typeId: i + 1, activity: 1, runs: qty(p), seconds: HOUR })) }), recipe: async () => ({ activities: [] }) };
  let real = 0;
  const counted = { ...client, plan: async (p: Rec) => { if (!isProbe(p) || (p.split as Rec).maxProductionLimit === true) real++; return client.plan(p); } };
  const e = await refused(withinLimit(counted).plan(params(100, only)));
  assert.ok(e.jobs !== null && e.jobs >= 7_000, `${e.jobs} jobs`);
  assert.equal(real, 0, 'refused on the probe, not on the large answer');
});

test('the rows client says when it leaves invention out, and only then', { timeout: 30_000 }, async () => {
  const invention = { enabled: true };
  const client = { plan: async (p: Rec) => ({ jobs: p.invention === undefined ? jobs(1) : jobs(qty(p)) }) };
  const left = async (p: Rec): Promise<number> => { let n = 0; await rowsClient(client, () => { n++; }).plan(p); return n; };
  assert.equal(await left(params(20_000)), 0);
  assert.equal(await left(params(4_000, { invention })), 0);
  assert.equal(await left(params(20_000, { invention })), 1);
});

test('the refusal without the advice to buy keeps its count and says what is left to do', { timeout: 30_000 }, () => {
  const e = withoutBuy(new PlanSizeError(planTooManyText(62_373, true), 62_373, true));
  assert.equal(e.message, 'The plan needs about 62,373 jobs; Industry plans at most 5,000. Lower the quantity or split it into several projects.');
  assert.deepEqual([e.jobs, e.overLimit], [62_373, true]);
  assert.equal(withoutBuy(new PlanSizeError(PLAN_TOO_LARGE, null)).message, 'The plan is too large to work out. Lower the quantity or split it into several projects.');
  assert.equal(withoutBuy(new PlanSizeError(PLAN_TOO_MANY, null, true)).message, 'The plan needs more than 5,000 jobs; Industry plans at most 5,000. Lower the quantity or split it into several projects.');
});
