// One digit grouping (commas), one short ISK format, one full ISK format.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grp, iskShort } from '../src/ui/dom.js';
import { iskFull, shortIsk } from '../src/ui/prices.js';
import { iskH } from '../src/ui/pay.js';
import { buildHint } from '../src/ui/close.js';
import { priceStr } from '../src/ui/materials.js';

test('grp groups the digits by threes with commas, exact', () => {
  assert.equal(grp(''), '');
  assert.equal(grp('7'), '7');
  assert.equal(grp('999'), '999');
  assert.equal(grp('1234'), '1,234');
  assert.equal(grp('1234567'), '1,234,567');
  assert.equal(grp('9007199254740993'), '9,007,199,254,740,993');
});

test('iskShort: billions with two decimals, millions with three significant digits, whole ISK below', () => {
  assert.equal(iskShort(null), '—');
  assert.equal(iskShort(1e9), '1.00 B ISK');
  assert.equal(iskShort(1_234_567_890), '1.23 B ISK');
  assert.equal(iskShort(41_800_000_000), '41.80 B ISK');
  assert.equal(iskShort(1e6), '1 M ISK');
  assert.equal(iskShort(9_600_000), '9.6 M ISK');
  assert.equal(iskShort(12_345_678), '12.3 M ISK');
  assert.equal(iskShort(456_000_000), '456 M ISK');
  assert.equal(iskShort(999_000_000), '999 M ISK');
  assert.equal(iskShort(999_940_000), '1.00 B ISK', 'a value that rounds to 1000 M shows as B');
  assert.equal(iskShort(999_999), '999,999 ISK');
  assert.equal(iskShort(123_456), '123,456 ISK');
  assert.equal(iskShort(0), '0 ISK');
});

test('iskShort: a value that rounds up to a million reads as M, never as a 7-digit whole figure', () => {
  assert.equal(iskShort(999_999.5), '1 M ISK');
  assert.equal(iskShort(999_999.4), '999,999 ISK');
  assert.equal(iskShort(-999_999.5), '-1 M ISK');
  assert.equal(iskShort(-999_999.4), '-999,999 ISK');
});

test('iskShort keeps the sign', () => {
  assert.equal(iskShort(-2_500_000), '-2.5 M ISK');
  assert.equal(iskShort(-1_500_000_000), '-1.50 B ISK');
  assert.equal(iskShort(-1234), '-1,234 ISK');
});

test('iskFull: commas, two decimals, a dash for null, sign kept', () => {
  assert.equal(iskFull(null), '—');
  assert.equal(iskFull(0n), '0.00');
  assert.equal(iskFull(123_456_789n), '1,234,567.89');
  assert.equal(iskFull(5n), '0.05');
  assert.equal(iskFull(-123_450n), '-1,234.50');
  assert.equal(iskFull(9007199254740993n * 100n + 7n), '9,007,199,254,740,993.07');
});

// Round first, then choose the unit: never "1000 M ISK", "1000.00M" or "1,000,000" where the next unit is due.
test('iskH (You pay, Review) rounds first, then chooses the unit', () => {
  assert.equal(iskH(null), '—');
  assert.equal(iskH(0n), '0 ISK');
  assert.equal(iskH(95_000n), '950 ISK');
  assert.equal(iskH(99_999_950n), '1 M ISK');
  assert.equal(iskH(99_994_999_900n), '1.00 B ISK');
  assert.equal(iskH(99_999_999_900n), '1.00 B ISK');
  assert.equal(iskH(99_999_999_999_900n), '1,000 B ISK');
  assert.equal(iskH(-99_999_999_900n), '-1.00 B ISK');
});

test('the build hint rounds first, then chooses the unit', () => {
  assert.equal(buildHint(100n, 99_999_999_900n + 100n).text, 'Build saves 1.00 B ISK');
  assert.equal(buildHint(99_999_950n + 100n, 100n).text, 'Buy saves 1 M ISK');
});

test('the compare line figure rounds first, then chooses the unit', () => {
  assert.equal(shortIsk(99_999_999n), '999,999.99');
  assert.equal(shortIsk(99_999_499_900n), '999.99M');
  assert.equal(shortIsk(99_999_500_000n), '1.00B');
  assert.equal(shortIsk(99_999_999_900n), '1.00B');
});

test('the unit price of a ladder row rounds first, then chooses the unit', () => {
  assert.equal(priceStr(0), '0.00');
  assert.equal(priceStr(950), '950.00');
  assert.equal(priceStr(999.99), '999.99');
  assert.equal(priceStr(999.996), '1,000');
  assert.equal(priceStr(999_499), '999,499');
  assert.equal(priceStr(999_999.5), '1 M');
  assert.equal(priceStr(1_499_999), '1.5 M', 'a price from 1 M keeps three digits');
  assert.equal(priceStr(25_000_000), '25 M');
  assert.equal(priceStr(25_400_000), '25.4 M');
  assert.equal(priceStr(1_234_000_000), '1,234 M');
  assert.equal(priceStr(99_960_000), '100 M');
});
