// The best-price mark of a row. One test per row of the truth table 8.2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestOf, buildHint } from '../src/ui/close.js';
import type { BestIn } from '../src/ui/close.js';

const row = (b: bigint | null, y: bigint | null, over: Partial<BestIn> = {}): BestIn => ({
  hint: buildHint(b, y), blank: false, fully: false, blocked: false, onBasis: true, home: null, buyShown: true, ...over,
});
const NONE = { build: null, buy: null };
const BUILD = { build: 'best', buy: null };
const BUY = { build: null, buy: 'best' };

test('1: Build cheaper by more than 5 % marks Build', () => {
  assert.deepEqual(bestOf(row(80_00n, 100_00n)), BUILD);
});

test('2: Buy cheaper, all units from one place, marks Buy best', () => {
  assert.deepEqual(bestOf(row(100_00n, 80_00n)), BUY);
  assert.deepEqual(bestOf(row(100_00n, 80_00n, { home: { units: 0, total: 10 } })), BUY);
  assert.deepEqual(bestOf(row(100_00n, 80_00n, { home: { units: 10, total: 10 } })), BUY);
});

test('3: Buy cheaper and the home market fills part at a good price marks Buy part', () => {
  assert.deepEqual(bestOf(row(100_00n, 80_00n, { home: { units: 8, total: 10 } })), { build: null, buy: 'part' });
  assert.deepEqual(bestOf(row(100_00n, 80_00n, { home: { units: 1, total: 36_344 } })), { build: null, buy: 'part' });
});

test('4: a close call marks the cheaper one, with part on Buy', () => {
  assert.deepEqual(bestOf(row(96_00n, 100_00n)), BUILD);
  assert.deepEqual(bestOf(row(100_00n, 96_00n)), BUY);
  assert.deepEqual(bestOf(row(100_00n, 96_00n, { home: { units: 3, total: 10 } })), { build: null, buy: 'part' });
});

test('5: an exact tie marks both cells tie', () => {
  assert.deepEqual(bestOf(row(100_00n, 100_00n)), { build: 'tie', buy: 'tie' });
  assert.deepEqual(bestOf(row(100_00n, 100_00n, { home: { units: 3, total: 10 } })), { build: 'tie', buy: 'tie' });
});

test('6: no buy price marks nothing', () => {
  assert.deepEqual(bestOf(row(100_00n, null)), NONE);
});

test('7: no build cost marks nothing', () => {
  assert.deepEqual(bestOf(row(null, 100_00n)), NONE);
});

test('8: a row fully covered by stock marks nothing', () => {
  assert.deepEqual(bestOf(row(0n, 100_00n, { fully: true })), NONE);
});

test('9: a row partly covered by stock follows the rule on the units left', () => {
  assert.deepEqual(bestOf(row(40_00n, 50_00n)), BUILD);
  assert.deepEqual(bestOf(row(50_00n, 40_00n, { home: { units: 2, total: 5 } })), { build: null, buy: 'part' });
});

test('10: a blocked row marks nothing', () => {
  assert.deepEqual(bestOf(row(80_00n, 100_00n, { blocked: true })), NONE);
});

test('11: a ghost row or nothing left to buy marks nothing', () => {
  assert.deepEqual(bestOf(row(80_00n, 100_00n, { blank: true })), NONE);
});

test('12: the mark follows the cheaper option, not the player\'s choice (bestOf takes no choice)', () => {
  assert.deepEqual(bestOf(row(120_00n, 100_00n)), BUY);
  assert.deepEqual(bestOf(row(100_00n, 120_00n)), BUILD);
});

test('13: a side off the basis of the drawn plan marks nothing, whichever side is cheaper', () => {
  for (const over of [{}, { home: { units: 3, total: 10 } }, { buyShown: false }]) {
    for (const [b, y] of [[80_00n, 100_00n], [96_00n, 100_00n], [100_00n, 80_00n], [100_00n, 100_00n]] as const) assert.deepEqual(bestOf(row(b, y, { onBasis: false, ...over })), NONE);
  }
});

test('14: a bought or split Tree row has a blank hint and no mark', () => {
  assert.deepEqual(bestOf(row(100_00n, 80_00n, { blank: true, home: { units: 3, total: 10 } })), NONE);
});

test('15: without the plan\'s Buy cell in the view, Buy is never marked', () => {
  assert.deepEqual(bestOf(row(80_00n, 100_00n, { buyShown: false })), BUILD);
  assert.deepEqual(bestOf(row(100_00n, 80_00n, { buyShown: false })), NONE);
  assert.deepEqual(bestOf(row(100_00n, 80_00n, { buyShown: false, home: { units: 3, total: 10 } })), NONE);
  assert.deepEqual(bestOf(row(100_00n, 100_00n, { buyShown: false })), { build: 'tie', buy: null });
});

test('16: a partial total has no hint pick and marks nothing', () => {
  assert.deepEqual(bestOf(row(null, null)), NONE);
});
