import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeDate, cut, fmtIsk, fmtIskFull, formatNumber, plural } from '../src/logic/format.js';

test('plural picks one for 1 and other for the rest', () => {
  const f = { one: 'fit', other: 'fits' };
  assert.equal(plural(1, f), 'fit');
  assert.equal(plural(0, f), 'fits');
  assert.equal(plural(2, f), 'fits');
});

test('numbers use the en locale and put the unit after the number', () => {
  assert.equal(formatNumber(1234.5), '1,234.5');
  assert.equal(formatNumber(1234.567, 'tf'), '1,234.57 tf');
  assert.equal(formatNumber(98, '%'), '98 %');
  assert.equal(formatNumber(2.8, '%'), '2.8 %');
  assert.equal(formatNumber(0.5, 'Mbit/s'), '0.5 Mbit/s');
});

test('badge dates: "D Mon" in the current year, "Mon YYYY" before, in UTC', () => {
  const now = new Date(Date.UTC(2026, 10, 4));
  assert.equal(badgeDate(new Date(Date.UTC(2026, 9, 28, 23, 59)), now), '28 Oct');
  assert.equal(badgeDate('2025-10-01T00:00:00Z', now), 'Oct 2025');
  assert.equal(badgeDate(new Date(Date.UTC(2026, 0, 1)), now), '1 Jan');
});

test('cut keeps short text and ends a long one with an ellipsis at exactly max characters', () => {
  assert.equal(cut('abc', 3), 'abc');
  assert.equal(cut('abcd', 3), 'ab…');
  assert.equal(cut('', 3), '');
});

// The same output as plugins/assets/src/logic/format.ts (the vectors are the Assets plugin's own test), except that a negative figure takes the real minus U+2212, as every signed figure of this plugin.
test('fmtIsk equals the Assets plugin: k, M, B, T, one decimal, whole numbers below 1,000, a space before the unit letter', () => {
  const v: Array<[number, string]> = [
    [412_312_445_120, '412.3 B'], [9_800_000, '9.8 M'], [125_400, '125.4 k'], [999, '999'], [0, '0'], [1_000, '1.0 k'], [999_950, '1.0 M'], [999_949, '999.9 k'],
    [1_234_000_000_000, '1.2 T'], [999_950_000_000, '1.0 T'], [43_783_100_000_000, '43.8 T'], [12.6, '13'], [1_500_000, '1.5 M'], [1_500_000_000, '1.5 B'], [412_600_000, '412.6 M'],
  ];
  for (const [n, out] of v) assert.equal(fmtIsk(n), out, String(n));
  assert.equal(fmtIsk(NaN), '–');
  assert.equal(fmtIsk(Infinity), '–');
});
test('fmtIskFull equals the Assets plugin: whole ISK with commas and the unit', () => {
  assert.equal(fmtIskFull(412_312_445_120), '412,312,445,120 ISK');
  assert.equal(fmtIskFull(412_600_000), '412,600,000 ISK');
  assert.equal(fmtIskFull(1.4), '1 ISK');
  assert.equal(fmtIskFull(NaN), '–');
});
test('a negative ISK figure takes the real minus U+2212, never the hyphen-minus', () => {
  assert.equal(fmtIsk(-23_400_000), '\u221223.4 M');
  assert.equal(fmtIsk(-9_800_000), '\u22129.8 M');
  assert.equal(fmtIsk(-12), '\u221212');
  assert.equal(fmtIskFull(-23_400_000), '\u221223,400,000 ISK');
  for (const n of [-1, -999, -1e3, -1e6, -1e9, -1e12]) { assert.equal(fmtIsk(n).includes('-'), false, String(n)); assert.equal(fmtIskFull(n).includes('-'), false, String(n)); }
});
