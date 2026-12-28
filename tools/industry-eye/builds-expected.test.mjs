// The expected numbers of the industry-builds step (builds-expected.mjs) against facts that do not come from the plugin: the schedule and the fee
// written out by hand, and the engine's own times and fees of a direct call. Needs packages/industry-wasm/dist.
//   node --test tools/industry-eye/builds-expected.test.mjs
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { missingDist, realClient } from '../../packages/industry-wasm/test/helpers/engine.mjs';
import { BUILDS, FEE, buildOf, expectedOf, feeOf, schedule } from './builds-expected.mjs';
import { adjustedOf, costIndexOf, priceOf } from './server.mjs';

const NAMES = ['avatar', 'revelation', 'ishtar', 'rifter', 'fermionic'];
/** A single pilot runs every job, so no assignment is needed; a build with several pilots takes it from the plan under test. */
const onePilot = (e) => new Map(e.jobs.map((j) => [j.id, e.build.pilots[0].id]));
let client;
const got = new Map();
before(async () => {
  assert.equal(missingDist(), '', 'packages/industry-wasm/dist is built');
  ({ client } = await realClient());
  for (const n of NAMES) got.set(n, await expectedOf(client, n));
});
after(() => client?.dispose());

test('builds.json holds the five builds, and the slots are 1 plus the levels of the slot skills', () => {
  assert.deepEqual(Object.keys(BUILDS.builds), NAMES);
  assert.deepEqual(NAMES.map((n) => buildOf(n).pilots.length), [22, 3, 1, 1, 2]);
  for (const n of NAMES) {
    for (const p of buildOf(n).pilots) {
      for (const [kind, ids] of Object.entries(BUILDS.slotSkills)) assert.equal(p.slots[kind], 1 + ids.reduce((s, id) => s + (p.levels.get(id) ?? 0), 0), `${n} ${p.id} ${kind}`);
    }
  }
  assert.deepEqual([buildOf('avatar').pilots[0].id, buildOf('avatar').pilots[21].id], [90000201, 90000222]);
});

test('the fee formula gives the amount worked out by hand', () => {
  // 1 Rifter of base cost 32,000 x 5 + 6,000 x 12 + 2,500 x 70 + 500 x 150 = 482,000 ISK. Raitaru: index 2 % x 0.97 = 1.94 %, tax 2 %, SCC 4 %: 7.94 % = 38,270.80 ISK.
  assert.equal(feeOf({ value: 48_200_000n, indexE4: 200, structureE4: 9700, taxE4: 200 }), 3_827_080n);
  // One rounding, half up: 1.00 ISK at 0.5 % index, no structure bonus, no tax: 4.5 % = 4.5 hundredths, so 5.
  assert.equal(feeOf({ value: 100n, indexE4: 50, structureE4: 10_000, taxE4: 0 }), 5n);
  assert.equal(FEE.scc, 400);
});

test('the fees and the seconds of every job equal those of the direct engine call', () => {
  for (const [n, e] of got) {
    assert.equal(e.answer.totals.incomplete, false, n);
    for (const j of e.jobs) {
      const of = e.answer.jobs.find((x) => x.id === j.id);
      assert.equal(j.fee, BigInt(of.fee.total), `${n} ${j.id} fee`);
      assert.equal(j.seconds, of.seconds, `${n} ${j.id} seconds`);
    }
  }
});

test('the total is purchases after stock, fees and one copy of each reaction formula, and moves with one price', async () => {
  for (const [n, e] of got) {
    assert.equal(e.total, e.purchases + e.fees + e.formulas, n);
    assert.equal(e.purchases + e.fees, BigInt(e.answer.totals.cost.total), `${n}: the engine's cost has no formulas`);
  }
  const r = got.get('rifter');
  // One Rifter takes 32,000 / 6,000 / 2,500 / 500. ME 0, a Raitaru (1 % less) and a 2 % x 2.1 material rig: 0.99 x 0.958 = 0.94842 of that. The blueprint allows 30 runs, so
  // jobs of 30 and 10, and the game rounds each job up: 910,484 + 303,495; 170,716 + 56,906; 71,132 + 23,711; 14,227 + 4,743. Minus the stock.
  assert.deepEqual(r.buy, [{ typeId: 34, quantity: 1_113_979 }, { typeId: 35, quantity: 227_622 }, { typeId: 36, quantity: 82_498 }, { typeId: 37, quantity: 18_970 }]);
  // 1,113,979 x 5 + 227,622 x 12 + 82,498 x 70 + 18,970 x 150 = 16,921,719 ISK, and 40 x 38,270.80 = 1,530,832 ISK of fees (the fee test).
  assert.equal(r.purchases, 1_692_171_900n);
  assert.equal(r.fees, 153_083_200n);
  assert.equal(r.total, 1_845_255_100n);
  assert.equal(r.stockValue, (100_000n * 5n + 12_345n * 70n) * 100n);
  assert.equal(r.beforeStock - r.total, r.stockValue);
  const dearer = await expectedOf(client, 'rifter', { priceOf: (t) => priceOf(t) + (t === 37 ? 1 : 0) });
  assert.equal(dearer.total - r.total, 18_970n * 100n, 'one ISK more for Isogen');
});

test('one pilot: the schedule ends when the direct engine call ends', () => {
  for (const n of ['ishtar', 'rifter']) {
    const e = got.get(n);
    assert.equal(schedule(e, onePilot(e)).end, Math.max(...e.answer.jobs.map((j) => j.end)), n);
  }
  assert.ok(got.get('ishtar').jobs.some((j) => j.activity === 8), 'the invention job is in the count');
});

test('Fermionic Condensates: the schedule written by hand', () => {
  const e = got.get('fermionic');
  const { byHand } = BUILDS.builds.fermionic;
  assert.equal(e.jobs.length, byHand.jobs);
  assert.ok(e.jobs.every((j) => j.activity === 11), 'only reactions');
  const rows = byHand.rounds.flatMap((r) => r.map((j, slot) => ({ ...j, pilot: e.build.pilots[slot].id })));
  const left = [...e.jobs];
  const pilotOf = new Map(rows.map((r) => {
    const [j] = left.splice(left.findIndex((x) => x.typeId === r.typeId && x.runs === r.runs), 1);
    assert.equal(j.seconds, r.end - r.start, `${j.id} seconds`);
    assert.equal(j.seconds, r.runs * byHand.perRunSeconds);
    return [j.id, r.pilot];
  }));
  const s = schedule(e, pilotOf);
  assert.equal(s.end, byHand.end);
  assert.deepEqual(s.jobs.map((j) => [j.typeId, j.runs, j.start, j.end]).sort(), rows.map((r) => [r.typeId, r.runs, r.start, r.end]).sort());
});

test('the scheduler refuses a job without a pilot, and one changed second moves the end', () => {
  const e = got.get('rifter');
  assert.throws(() => schedule(e, new Map()), /no pilot/);
  const slower = { ...e, jobs: e.jobs.map((j, i) => (i === 0 ? { ...j, seconds: j.seconds + 1 } : j)) };
  assert.equal(schedule(slower, onePilot(e)).end, schedule(e, onePilot(e)).end + 1);
});

test('the adjusted prices and cost indexes are the ones the fake serves', () => {
  assert.equal(adjustedOf(34), 5);
  assert.deepEqual([1, 3, 4, 5, 8, 11].map(costIndexOf), [0.02, 0.021, 0.022, 0.023, 0.024, 0.025]);
});
