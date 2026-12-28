import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iskLabel, iskText } from '../src/format.js';

test('iskLabel: M below 1,000 M, B from there, unit decided after rounding', () => {
  assert.equal(iskLabel(0), '0.00 M');
  assert.equal(iskLabel(999_994_999), '999.99 M');
  assert.equal(iskLabel(999_995_000), '1.00 B');
  assert.equal(iskLabel(1e9), '1.00 B');
  assert.equal(iskLabel(2_233_920_000), '2.23 B');
  assert.equal(iskLabel(1.5e12), '1500.00 B');
  assert.equal(iskLabel(-1_500_000), '-1.50 M');
  assert.equal(iskLabel(null), null);
  assert.equal(iskLabel(NaN), null);
  assert.equal(iskLabel(Infinity), null);
});

test('iskText: number and unit apart', () => {
  assert.deepEqual(iskText(2_233_920_000), { num: '2.23', unit: 'B' });
  assert.deepEqual(iskText(8_410_000), { num: '8.41', unit: 'M' });
});

test('iskLabel: a non-zero value that would print as 0.00 M is in thousands', () => {
  assert.equal(iskLabel(950), '0.95 k');
  assert.equal(iskLabel(4_999), '5.00 k');
  assert.equal(iskLabel(5_000), '0.01 M');
  assert.equal(iskLabel(999_950), '1.00 M');
  assert.equal(iskLabel(-950), '-0.95 k');
  assert.equal(iskLabel(1), '<0.01 k');
  assert.equal(iskLabel(-1), '-<0.01 k');
  assert.equal(iskLabel(0), '0.00 M');
});
