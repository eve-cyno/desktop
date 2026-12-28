// Formats: ISK, quantities, volume, plurals, ages, times in both bases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bothBases, fmtAge, fmtInt, fmtIn, fmtIsk, fmtIskFull, fmtTime, fmtUnitIsk, fmtUnitIskFull, fmtVolume, header, inSentence, plural } from '../src/logic/format.js';
import { S06 } from '../src/strings.js';

const WAW = 'Europe/Warsaw', NY = 'America/New_York';
const utc = (s: string): number => Date.parse(s);

test('ISK compact: B, M, k with one decimal, whole numbers below 1,000', () => {
  assert.equal(fmtIsk(412_312_445_120), '412.3 B');
  assert.equal(fmtIsk(9_800_000), '9.8 M');
  assert.equal(fmtIsk(125_400), '125.4 k');
  assert.equal(fmtIsk(999), '999');
  assert.equal(fmtIsk(0), '0');
  assert.equal(fmtIsk(1_000), '1.0 k');
  assert.equal(fmtIsk(999_950), '1.0 M');          // rounds up into the next unit, never "1000.0 k"
  assert.equal(fmtIsk(999_949), '999.9 k');
  assert.equal(fmtIsk(1_234_000_000_000), '1.2 T');   // trillions get their own unit
  assert.equal(fmtIsk(999_950_000_000), '1.0 T');   // rounds up into T, never "1,000.0 B"
  assert.equal(fmtIsk(43_783_100_000_000), '43.8 T');
  assert.equal(fmtIsk(-9_800_000), '-9.8 M');
  assert.equal(fmtIsk(12.6), '13');
  assert.equal(fmtIsk(NaN), '–');              // a missing value is never shown as 0; the dash is the board's en dash (S06.cell.none), not an em dash
});

test('ISK full, quantity, volume', () => {
  assert.equal(fmtIskFull(412_312_445_120), '412,312,445,120 ISK');
  assert.equal(fmtIskFull(1.4), '1 ISK');
  assert.equal(fmtIskFull(NaN), '–');
  assert.equal(fmtInt(NaN), '–');
  assert.equal(fmtVolume(NaN), '–');
  assert.equal(S06.cell.none, '–', 'every missing value is the same en dash');
  assert.equal(fmtInt(1234567), '1,234,567');
  assert.equal(fmtInt(0), '0');
  assert.equal(fmtVolume(12_400), '12,400 m³');
  assert.equal(fmtVolume(0.4), '0.4 m³');
  assert.equal(fmtVolume(12_400.456), '12,400.5 m³');
  // the board: two decimals under 100 m³ (0.01, 10.89, 58.77), trailing zeros dropped
  assert.equal(fmtVolume(0.01), '0.01 m³');
  assert.equal(fmtVolume(10.89), '10.89 m³');
  assert.equal(fmtVolume(58.77), '58.77 m³');
  assert.equal(fmtVolume(0.2), '0.2 m³');
  assert.equal(fmtVolume(0), '0 m³');
  // the 100 m³ border: two decimals below it, one decimal from it; the small format rounds to two, never three
  assert.equal(fmtVolume(99.5), '99.5 m³');
  assert.equal(fmtVolume(99.99), '99.99 m³');
  assert.equal(fmtVolume(100.04), '100 m³');
  assert.equal(fmtVolume(0.004), '0 m³');
  assert.equal(fmtVolume(1.234), '1.23 m³');
  // ISK: the M and B units start at 1e6 and 1e9
  assert.equal(fmtIsk(1_500_000), '1.5 M');
  assert.equal(fmtIsk(1_500_000_000), '1.5 B');
});

test('plurals: the singular for 1', () => {
  assert.equal(plural(1, 'character'), '1 character');
  assert.equal(plural(0, 'character'), '0 characters');
  assert.equal(plural(2, 'character'), '2 characters');
  assert.equal(plural(1500, 'item'), '1,500 items');
  assert.equal(plural(2, 'copy', 'copies'), '2 copies');
});

test('age and relative forms do not depend on the basis', () => {
  const now = utc('2026-11-02T12:00:00Z');
  assert.equal(fmtAge(now - 20_000, now), 'just now');
  assert.equal(fmtAge(now + 5_000, now), 'just now');
  assert.equal(fmtAge(now - 12 * 60_000, now), '12 min');
  assert.equal(fmtAge(now - 3 * 3_600_000 - 5 * 60_000, now), '3 h');
  assert.equal(fmtAge(now - 2 * 86_400_000 - 3_600_000, now), '2 d');
  assert.equal(fmtIn(now + (3 * 24 + 4) * 3_600_000, now), 'in 3 d 4 h');
  assert.equal(fmtIn(now + 3 * 86_400_000, now), 'in 3 d');
  assert.equal(fmtIn(now + (3 * 60 + 12) * 60_000, now), 'in 3 h 12 min');
  assert.equal(fmtIn(now + 3 * 3_600_000, now), 'in 3 h');
  assert.equal(fmtIn(now + 12 * 60_000, now), 'in 12 min');
  assert.equal(fmtIn(now + 10_000, now), 'in under 1 min');
  assert.equal(fmtIn(now - 10_000, now), 'in under 1 min');
});

test('fmtTime: today, this year, before, in Europe/Warsaw (UTC+1 in November)', () => {
  const now = utc('2026-11-02T20:00:00Z');                         // Warsaw 21:00 on 2 Nov
  const o = { basis: 'local' as const, now, timeZone: WAW };
  assert.equal(fmtTime(utc('2026-11-02T13:20:00Z'), o), '14:20');
  assert.equal(fmtTime(utc('2026-11-01T13:20:00Z'), o), '1 Nov 14:20');
  assert.equal(fmtTime(utc('2026-09-03T05:07:00Z'), o), '3 Sep 07:07');
  assert.equal(fmtTime(utc('2025-11-02T13:20:00Z'), o), '2 Nov 2025');
  assert.equal(fmtTime(utc('2026-11-02T13:20:00Z'), { ...o, basis: 'utc' }), '13:20');
});

test('fmtTime: midnight differs per basis ("today" follows the basis calendar)', () => {
  const t = utc('2026-11-02T23:30:00Z');                           // Warsaw 3 Nov 00:30, UTC 2 Nov
  const now = utc('2026-11-03T10:00:00Z');                         // Warsaw 3 Nov 11:00, UTC 3 Nov
  assert.equal(fmtTime(t, { basis: 'local', now, timeZone: WAW }), '00:30');
  assert.equal(fmtTime(t, { basis: 'utc', now, timeZone: WAW }), '2 Nov 23:30');
  // same instant, now just before UTC midnight: UTC day still 2 Nov, Warsaw already 3 Nov
  const now2 = utc('2026-11-02T23:45:00Z');
  assert.equal(fmtTime(t, { basis: 'utc', now: now2, timeZone: WAW }), '23:30');
  assert.equal(fmtTime(utc('2026-11-02T22:30:00Z'), { basis: 'local', now: now2, timeZone: WAW }), '2 Nov 23:30');
  // year edge: 31 Dec 23:30 UTC is 1 Jan in Warsaw
  const ny = utc('2026-01-01T09:00:00Z');
  assert.equal(fmtTime(utc('2025-12-31T23:30:00Z'), { basis: 'local', now: ny, timeZone: WAW }), '00:30');
  assert.equal(fmtTime(utc('2025-12-31T23:30:00Z'), { basis: 'utc', now: ny, timeZone: WAW }), '31 Dec 2025');
});

test('fmtTime: America/New_York and the DST changes of 2026-10-25 (Europe) and 2026-11-01 (US)', () => {
  // 1 Nov 2026 06:00 UTC is the end of US DST: 01:00 EST after the second 01:00 EDT
  const now = utc('2026-11-01T12:00:00Z');
  const o = { basis: 'local' as const, now, timeZone: NY };
  assert.equal(fmtTime(utc('2026-11-01T05:30:00Z'), o), '01:30');   // EDT, first 01:30
  assert.equal(fmtTime(utc('2026-11-01T06:30:00Z'), o), '01:30');   // EST, second 01:30
  assert.equal(fmtTime(utc('2026-11-01T04:30:00Z'), o), '00:30');
  assert.equal(fmtTime(utc('2026-10-31T23:30:00Z'), o), '31 Oct 19:30');   // EDT, UTC-4
  assert.equal(fmtTime(utc('2026-11-01T17:00:00Z'), o), '12:00');           // EST, UTC-5
  // Europe/Warsaw: DST ended 25 Oct 2026 at 01:00 UTC (03:00 CEST -> 02:00 CET)
  const wnow = utc('2026-10-25T12:00:00Z');
  const w = { basis: 'local' as const, now: wnow, timeZone: WAW };
  assert.equal(fmtTime(utc('2026-10-25T00:30:00Z'), w), '02:30');   // CEST, UTC+2
  assert.equal(fmtTime(utc('2026-10-25T01:30:00Z'), w), '02:30');   // CET, UTC+1
  assert.equal(fmtTime(utc('2026-10-24T22:30:00Z'), w), '00:30');   // 25 Oct 00:30 CEST, today
});

test('markers only in the UTC basis', () => {
  const now = utc('2026-11-02T20:00:00Z'), t = utc('2026-11-02T13:20:00Z');
  assert.equal(inSentence(t, { basis: 'local', now, timeZone: WAW }), '14:20');
  assert.equal(inSentence(t, { basis: 'utc', now, timeZone: WAW }), '13:20 UTC');
  assert.equal(header('Issued', 'local'), 'Issued');
  assert.equal(header('Issued', 'utc'), 'Issued (UTC)');
});

test('bothBases: cell basis first, YYYY-MM-DD HH:MM', () => {
  const t = utc('2026-11-02T13:20:00Z');
  assert.equal(bothBases(t, 'local', WAW), '2026-11-02 14:20 local · 2026-11-02 13:20 UTC');
  assert.equal(bothBases(t, 'utc', WAW), '2026-11-02 13:20 UTC · 2026-11-02 14:20 local');
  assert.equal(bothBases(utc('2026-11-02T23:30:00Z'), 'local', NY), '2026-11-02 18:30 local · 2026-11-02 23:30 UTC');
  assert.equal(bothBases(utc('2026-01-01T00:05:00Z'), 'local', NY), '2025-12-31 19:05 local · 2026-01-01 00:05 UTC');
});

test('a unit price: below 1,000 ISK up to two decimals with trailing zeros dropped, from 1,000 the compact figure; the tooltip says the same figure below 1,000', () => {
  for (const [n, want] of [[4.08, '4.08'], [4.083, '4.08'], [15.9, '15.9'], [98, '98'], [98.004, '98'], [0.5, '0.5'], [0.004, '0'], [999.99, '999.99'], [0, '0']] as const) assert.equal(fmtUnitIsk(n), want, String(n));
  assert.equal(fmtUnitIsk(999.996), '1.0 k', 'a value that rounds to 1,000.00 is the compact figure');
  assert.equal(fmtUnitIsk(1000), '1.0 k');
  assert.equal(fmtUnitIsk(1_234_567), '1.2 M');
  assert.equal(fmtUnitIsk(Number.NaN), '–');
  assert.equal(fmtUnitIskFull(4.08), '4.08 ISK');
  assert.equal(fmtUnitIskFull(98), '98 ISK');
  assert.equal(fmtUnitIskFull(1234.5), '1,235 ISK', 'from 1,000 the full figure as everywhere');
  assert.equal(fmtUnitIskFull(Number.NaN), '–');
});
