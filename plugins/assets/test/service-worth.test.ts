// The `assets.owned` method `worth` through the services broker fake. It sums the latest value point of each counted character (all five
// lines, whatever the Worth tab shows) and rounds coverage. The value points are seeded by hand from the worth fixture's EXPECT figures
// (what the value-point writer writes for D_A = D_B = T0), so this holds the service to the same ISK and coverage as the Worth view of all characters with every line on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAR_A, CHAR_B, EXPECT, HOUR, MIN, T0 } from './fixtures/worth.js';
import { POINT_A_AT, POINT_B_AT, PRICE_B_AS_OF, call, ctxOf, seedExpectPoints, seedPoint, seedSync, simplePoint, world } from './helpers/owned.js';

const A = CHAR_A, B = CHAR_B;
const X = 9003;

test('SV8: worth of all characters equals the Worth view with every line on: total, coverage, asOf, priceAsOf', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  const r = await call(w, 'worth');
  assert.deepEqual(r, { asOf: POINT_B_AT, priceAsOf: PRICE_B_AS_OF, characters: 2, complete: true, total: EXPECT.all.total, coverage: EXPECT.all.coverage });
  assert.equal(r.total, 4_614_600);
  assert.ok(!('owners' in r), 'no owners key by total');
  assert.deepEqual(await call(w, 'worth', { by: 'total' }), r);
});

test('SV8: by owner, one entry per counted character with a point, sorted by character id, each with its own total and coverage', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  const r = await call(w, 'worth', { by: 'owner' });
  assert.deepEqual(r.owners, [
    { characterId: A, total: EXPECT.A.total, coverage: EXPECT.A.coverage },
    { characterId: B, total: EXPECT.B.total, coverage: EXPECT.B.coverage },
  ]);
  assert.deepEqual(r.owners.map((o: { total: number }) => o.total), [4_583_600, 31_000]);
  assert.equal(r.total, EXPECT.all.total);
});

test('SV8: only the latest point of each character counts; older, day-tier and corporation-holder points do not', async () => {
  const w = await world({ chars: [A, B, X] });
  seedSync(w.db, X);
  seedExpectPoints(w.db);
  seedPoint(w.db, simplePoint(A, T0 - HOUR, 9_999_999, 50, 1));
  seedPoint(w.db, { ...simplePoint(A, T0 - 2 * HOUR, 8_888_888, 40, 1), tier: 'day' });
  seedPoint(w.db, simplePoint(B, T0 - 30 * MIN, 7_777_777, 30, 1, T0 - 5 * HOUR));
  seedPoint(w.db, { ...simplePoint(A, T0 + 30 * MIN, 66_000_000, 3, 0), holderKind: 'corp', holderId: 98_000_001 });
  seedPoint(w.db, simplePoint(X, T0 + 10 * MIN, 5_555_555, 2, 2));
  const r = await call(w, 'worth', { by: 'owner' });
  assert.deepEqual(r, {
    asOf: POINT_B_AT, priceAsOf: PRICE_B_AS_OF, characters: 2, complete: true, total: EXPECT.all.total, coverage: EXPECT.all.coverage,
    owners: [{ characterId: A, total: EXPECT.A.total, coverage: 77 }, { characterId: B, total: EXPECT.B.total, coverage: 100 }],
  });
});

test('SV8: before the first value point total, coverage, asOf and priceAsOf are null and complete is false; not an error', async () => {
  const w = await world();
  assert.deepEqual(await call(w, 'worth'), { asOf: null, priceAsOf: null, characters: 2, complete: false, total: null, coverage: null });
  assert.deepEqual(await call(w, 'worth', { by: 'owner' }), { asOf: null, priceAsOf: null, characters: 2, complete: false, total: null, coverage: null, owners: [] });
});

test('SV8: a member without a point makes the answer not complete; the sums cover the members with one', async () => {
  const w = await world();
  seedPoint(w.db, {
    owner: A, takenAt: POINT_A_AT, items_isk: EXPECT.A.items, wallet_isk: EXPECT.A.wallet, sell_orders_isk: EXPECT.A.sellOrders, escrow_isk: EXPECT.A.escrow,
    contracts_isk: EXPECT.A.contracts, items: EXPECT.A.count.items, priced: EXPECT.A.count.priced, priceAsOf: T0 - HOUR,
  });
  assert.deepEqual(await call(w, 'worth', { by: 'owner' }), {
    asOf: POINT_A_AT, priceAsOf: T0 - HOUR, characters: 2, complete: false, total: EXPECT.A.total, coverage: EXPECT.A.coverage,
    owners: [{ characterId: A, total: EXPECT.A.total, coverage: EXPECT.A.coverage }],
  });
});

test('SV8: characterIds narrows to the members asked', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  assert.deepEqual(await call(w, 'worth', { characterIds: [B] }), { asOf: POINT_B_AT, priceAsOf: PRICE_B_AS_OF, characters: 1, complete: true, total: EXPECT.B.total, coverage: 100 });
  assert.deepEqual(await call(w, 'worth', { characterIds: [B] }, { ctx: ctxOf([A]) }), { asOf: null, priceAsOf: null, characters: 0, complete: false, total: null, coverage: null });
});

// Rounding cases: floor(100 p); for 0.99 <= p < 1 floor(1000 p) / 10; 100 only when priced == items; null when items == 0. Exact on integers: 199/200 is 99.5.
const ROUNDING: [items: number, priced: number, coverage: number | null][] = [
  [0, 0, null], [3, 1, 33], [9, 7, 77], [100, 99, 99], [1_000, 999, 99.9], [10_000, 9_999, 99.9], [200, 199, 99.5], [1_000_000, 999_999, 99.9],
  [1, 1, 100], [7, 0, 0], [3, 2, 66],
];
for (const [items, priced, coverage] of ROUNDING) {
  test(`SV8 / U11: coverage of ${priced} priced out of ${items} items is ${String(coverage)}`, async () => {
    const w = await world();
    seedPoint(w.db, simplePoint(A, POINT_A_AT, 1_000, items, priced));
    const r = await call(w, 'worth', { characterIds: [A] });
    assert.equal(r.coverage, coverage);
    assert.equal(r.total, 1_000, 'the total is there whatever the coverage');
  });
}

test('SV8: coverage is the rounding of the summed counts, never a mean of the per-character figures', async () => {
  const w = await world();
  seedPoint(w.db, simplePoint(A, POINT_A_AT, 1, 3, 1));
  seedPoint(w.db, simplePoint(B, POINT_B_AT, 2, 1, 1));
  const r = await call(w, 'worth', { by: 'owner' });
  assert.equal(r.coverage, 50, '2 of 4, not the mean of 33 and 100');
  assert.deepEqual(r.owners.map((o: { coverage: number }) => o.coverage), [33, 100]);
  assert.equal(r.total, 3);
});

test('SV8 (ambiguity, pinned pending a ruling): an owner entry whose point counts no item has coverage 100, since the owners schema forbids null', async () => {
  const w = await world();
  seedPoint(w.db, { ...simplePoint(A, POINT_A_AT, 0, 0, 0), wallet_isk: 250_000 });
  seedPoint(w.db, simplePoint(B, POINT_B_AT, 1_000, 1, 1));
  const r = await call(w, 'worth', { by: 'owner' });
  assert.deepEqual(r.owners, [{ characterId: A, total: 250_000, coverage: 100 }, { characterId: B, total: 1_000, coverage: 100 }]);
  assert.equal(r.coverage, 100, 'top level: 1 of 1');
  assert.equal(r.total, 251_000);
});

// A used point with a null line (value_point.null_lines, NULL_LINE_BIT) stored that line as 0, which is no value: the answer is
// not complete. The total stays the sum as stored; an older point's mask is not read (only the points used count).
test('SV8 / null lines: a used point with a null line (null_lines 2, wallet) makes worth not complete; the total is unchanged', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  seedPoint(w.db, simplePoint(A, T0 - HOUR, 9_999_999, 50, 1));
  w.db.raw.prepare('UPDATE value_point SET null_lines = 2 WHERE owner_char_id = ? AND taken_at = ?').run(A, T0 - HOUR);
  const clean = await call(w, 'worth', { by: 'owner' });
  assert.equal(clean.complete, true, 'all-zero masks on the used points: complete as before');
  w.db.raw.prepare('UPDATE value_point SET null_lines = 2 WHERE owner_char_id = ? AND taken_at = ?').run(A, POINT_A_AT);
  const r = await call(w, 'worth', { by: 'owner' });
  assert.deepEqual(r, { ...clean, complete: false });
  assert.equal(r.total, EXPECT.all.total);
  assert.equal((await call(w, 'worth', { characterIds: [B] })).complete, true, 'only the points used count');
});

// The contract item rows a point valued by items are counted rows (value_point.contract_items / contract_priced), so the coverage follows the Worth view.
test('SV8 / D4: contract item rows of a point join the coverage counts; the total is unchanged by them', async () => {
  const w = await world();
  seedPoint(w.db, { ...simplePoint(A, POINT_A_AT, 1_000, 6, 6), contractItems: 4, contractPriced: 1 });
  const r = await call(w, 'worth', { characterIds: [A] });
  assert.equal(r.total, 1_000);
  assert.equal(r.coverage, 70, '7 priced of 10 rows');
  seedPoint(w.db, { ...simplePoint(B, POINT_B_AT, 5, 2, 2), contractItems: 0, contractPriced: 0 });
  const o = await call(w, 'worth', { by: 'owner' });
  assert.deepEqual(o.owners.map((x: { coverage: number }) => x.coverage), [70, 100]);
  assert.equal(o.coverage, 75, '9 of 12');
});
