// Value-over-time buckets, time zones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bucketView, bucketize, tooShort, dayLabel, CARRY_HOURS, RANGE_DAYS, type HistPoint } from '../src/logic/history.js';
import { cutoffOf } from '../src/logic/retention.js';
import { bothBases, fmtTime } from '../src/logic/format.js';
import { valuePointsYear } from './fixtures/m2.js';
import { NULL_LINE_BIT } from '../src/store/queries-worth.js';

const H = 3_600_000, DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);
const NO_LINES = { items: 0, wallet: 0, sellOrders: 0, escrow: 0, contracts: 0 };
function pt(holder: number, takenAt: number, o: Partial<HistPoint> & { isk?: number } = {}): HistPoint {
  const { isk, ...rest } = o;
  return {
    holder, takenAt, tier: 'hour', lines: { ...NO_LINES, items: isk ?? 1000 }, nullLines: 0, items: 10, priced: 10, sellItems: 0, sellPriced: 0,
    contractItems: 0, contractPriced: 0, ...rest,
  };
}
const hourAt = (n: number): number => Date.UTC(2026, 10, 6, 0, 0, 0) + n * H; // hour n of 6 Nov 2026 UTC

test('constants', () => {
  assert.equal(CARRY_HOURS, 3);
  assert.deepEqual(RANGE_DAYS, { '7d': 7, '30d': 30, '90d': 90, '1y': 365 });
});

test('U21 a holder missing for 2 h is carried (not partial); missing for 4 h the bucket has missing = 1', () => {
  // A has every hour 0..6; B has hour 0, then 5 and 6. B is absent in hours 1-4.
  const points = [0, 1, 2, 3, 4, 5, 6].map(n => pt(1, hourAt(n))).concat([pt(2, hourAt(0)), pt(2, hourAt(5)), pt(2, hourAt(6))]);
  const { buckets } = bucketize(points, { range: '7d', now: NOW, appliedDays: 90 });
  const at = (n: number) => buckets.find(b => b.start === hourAt(n))!;
  assert.equal(at(1).missing, 0, 'absent 1 h: carried');
  assert.equal(at(2).missing, 0, 'absent 2 h: carried');
  assert.equal(at(3).missing, 0, 'absent 3 h: still carried');
  assert.equal(at(4).missing, 1, 'absent 4 h: partial');
  assert.equal(at(5).missing, 0);
  assert.equal(at(3).lines.items, 2000, 'a carried point still adds its value');
  assert.equal(at(4).lines.items, 1000, 'a missing holder adds nothing');
  assert.equal(at(4).kind, 'hour');
});

test('U21 a holder whose first point is later is not missing before it', () => {
  const points = [pt(1, hourAt(0)), pt(1, hourAt(1)), pt(1, hourAt(2)), pt(2, hourAt(2))];
  const { buckets } = bucketize(points, { range: '7d', now: NOW, appliedDays: 90 });
  assert.deepEqual(buckets.map(b => b.missing), [0, 0, 0]);
  assert.equal(buckets[0]!.lines.items, 1000);
  assert.equal(buckets[2]!.lines.items, 2000);
});

test('U21 per bucket each holder\'s last point counts', () => {
  const points = [pt(1, hourAt(2) + 5 * 60_000, { isk: 10 }), pt(1, hourAt(2) + 50 * 60_000, { isk: 70 }), pt(1, hourAt(2) + 20 * 60_000, { isk: 30 })];
  const { buckets } = bucketize(points, { range: '7d', now: NOW, appliedDays: 90 });
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0]!.start, hourAt(2));
  assert.equal(buckets[0]!.lines.items, 70);
});

test('U21 a null line adds nothing; a line no holder has data for is null', () => {
  const points = [pt(1, hourAt(1), { nullLines: NULL_LINE_BIT.wallet, lines: { ...NO_LINES, items: 5, wallet: 0 } }), pt(2, hourAt(1), { lines: { ...NO_LINES, items: 7, wallet: 9 } })];
  const { buckets } = bucketize(points, { range: '7d', now: NOW, appliedDays: 90 });
  assert.equal(buckets[0]!.lines.items, 12);
  assert.equal(buckets[0]!.lines.wallet, 9);
  const only = bucketize([points[0]!], { range: '7d', now: NOW, appliedDays: 90 }).buckets[0]!;
  assert.equal(only.lines.wallet, null);
  assert.equal(only.lines.items, 5);
  assert.equal(only.lines.contracts, 0, 'a real 0 stays 0');
});

const yearPoints = (hourlyDays: number): HistPoint[] => valuePointsYear({ owners: [9001], days: 365, hourlyDays, now: NOW }).map(r => ({
  holder: r.holderId, takenAt: r.takenAt, tier: r.tier, lines: { items: r.itemsIsk, wallet: r.walletIsk, sellOrders: r.sellOrdersIsk, escrow: r.escrowIsk, contracts: r.contractsIsk },
  nullLines: r.nullLines, items: r.items, priced: r.priced, sellItems: r.sellItems, sellPriced: r.sellPriced, contractItems: 0, contractPriced: 0,
}));

test('U21 90d with appliedDays = 30: day buckets before the boundary, hour buckets after it, boundary = cutoff', () => {
  const points = yearPoints(30);
  const cutoff = cutoffOf(NOW, 30);
  const { buckets, boundary } = bucketize(points, { range: '90d', now: NOW, appliedDays: 30 });
  assert.equal(boundary, cutoff);
  const days = buckets.filter(b => b.kind === 'day'), hours = buckets.filter(b => b.kind === 'hour');
  assert.equal(days.length, 60);
  assert.equal(hours.length, 30 * 24);
  assert.ok(days.every(b => b.start % DAY === 0 && b.start < cutoff));
  assert.ok(hours.every(b => b.start % H === 0 && b.start + H > cutoff));
  assert.ok(buckets.every((b, i) => i === 0 || buckets[i - 1]!.start <= b.start), 'sorted by start');
  assert.ok(buckets.every(b => b.missing === 0));
  // 7d lies inside the window: no boundary.
  assert.equal(bucketize(points, { range: '7d', now: NOW, appliedDays: 30 }).boundary, null);
});

test('U21 one resolution per range: 1y and all are UTC days only (the last point of each day), no boundary, whatever the window', () => {
  for (const hourlyDays of [90, 365]) {
    const points = yearPoints(hourlyDays);
    for (const range of ['1y', 'all'] as const) {
      const { buckets, boundary } = bucketize(points, { range, now: NOW, appliedDays: hourlyDays });
      assert.equal(boundary, null, `${range} ${hourlyDays}`);
      assert.ok(buckets.length >= 365 && buckets.length <= 367, `${range} ${hourlyDays}: ${buckets.length}`);
      assert.ok(buckets.every(b => b.kind === 'day' && b.start % DAY === 0 && b.missing === 0));
    }
  }
  // The day's value is the day's last point.
  const day = Date.UTC(2026, 10, 1);
  const { buckets } = bucketize([pt(1, day + H, { isk: 1 }), pt(1, day + 5 * H, { isk: 5 })], { range: '1y', now: NOW, appliedDays: 365 });
  assert.deepEqual(buckets.map(b => [b.kind, b.lines.items]), [['day', 5]]);
});

test('U21 90d with appliedDays = 90: the range starts at the cutoff, so there is no boundary', () => {
  const rows = valuePointsYear({ owners: [9001], days: 365, hourlyDays: 90, now: NOW });
  const points: HistPoint[] = rows.map(r => ({
    holder: r.holderId, takenAt: r.takenAt, tier: r.tier, lines: { items: r.itemsIsk, wallet: r.walletIsk, sellOrders: r.sellOrdersIsk, escrow: r.escrowIsk, contracts: r.contractsIsk },
    nullLines: r.nullLines, items: r.items, priced: r.priced, sellItems: r.sellItems, sellPriced: r.sellPriced, contractItems: 0, contractPriced: 0,
  }));
  assert.equal(bucketize(points, { range: '90d', now: NOW, appliedDays: 90 }).boundary, null);
});

test('U21 the cutoff\'s own UTC day: the day point and the first hour points are two buckets', () => {
  const cutoff = cutoffOf(NOW, 30); // 7 Oct 12:00 UTC
  const dayStart = Math.floor(cutoff / DAY) * DAY;
  const points = [pt(1, dayStart - H, { tier: 'day', isk: 1 }), pt(1, dayStart + 23 * H, { tier: 'day', isk: 2 }), pt(1, cutoff, { isk: 3 }), pt(1, cutoff + H, { isk: 4 })];
  const { buckets } = bucketize(points, { range: '90d', now: NOW, appliedDays: 30 });
  assert.deepEqual(buckets.map(b => [b.kind, b.lines.items]), [['day', 1], ['day', 2], ['hour', 3], ['hour', 4]]);
});

test('U21 a raised window (day points inside it) stays daily', () => {
  // The window was 30 d and is now 90: points from 40 to 20 days ago are daily and inside the 90-day window.
  const points = [40, 39, 38].map(d => pt(1, NOW - d * DAY, { tier: 'day' })).concat([pt(1, NOW - 2 * H), pt(1, NOW - H)]);
  const { buckets } = bucketize(points, { range: '90d', now: NOW, appliedDays: 90 });
  assert.deepEqual(buckets.map(b => b.kind), ['day', 'day', 'day', 'hour', 'hour']);
  assert.ok(buckets.every(b => b.missing === 0));
});

test('U21 a day bucket has no carry', () => {
  const d = (n: number) => Date.UTC(2026, 6, 1 + n);
  const points = [pt(1, d(0), { tier: 'day' }), pt(1, d(1), { tier: 'day' }), pt(2, d(0), { tier: 'day' })];
  const { buckets } = bucketize(points, { range: 'all', now: NOW, appliedDays: 90 });
  assert.deepEqual(buckets.map(b => b.missing), [0, 1]);
});

test('U21 range: points before from only serve the carry; "all" has no lower bound', () => {
  const from = NOW - 7 * DAY;
  const points = [pt(2, from - 2 * H), pt(1, from + H), pt(2, from + 2 * H)];
  const week = bucketize(points, { range: '7d', now: NOW, appliedDays: 90 }).buckets;
  assert.equal(week.length, 2, 'no bucket before from');
  assert.equal(week[0]!.missing, 0, 'holder 2 is carried from before from');
  assert.equal(week[0]!.lines.items, 2000);
  const all = bucketize(points, { range: 'all', now: NOW, appliedDays: 90 }).buckets;
  assert.equal(all.length, 1, 'all is daily: the three hourly points fall into one UTC day');
});

test('U21 toggles change the total and coverage, not the buckets', () => {
  const p = pt(1, hourAt(1), {
    lines: { items: 100, wallet: 50, sellOrders: 30, escrow: 20, contracts: 10 }, items: 10, priced: 5, sellItems: 4, sellPriced: 4, contractItems: 2, contractPriced: 1,
  });
  const { buckets } = bucketize([p], { range: '7d', now: NOW, appliedDays: 90 });
  const b = buckets[0]!;
  assert.deepEqual(b.counts, { items: { items: 10, priced: 5 }, sellOrders: { items: 4, priced: 4 }, contracts: { items: 2, priced: 1 } });
  const allOn = { items: true, wallet: true, sellOrders: true, escrow: true, contracts: true };
  assert.deepEqual(bucketView(b, allOn), { total: 210, coverage: 62 }); // 10 of 16 = floor(62.5)
  assert.deepEqual(bucketView(b, { ...allOn, items: false }), { total: 110, coverage: 83 }); // 5 of 6
  assert.deepEqual(bucketView(b, { ...allOn, sellOrders: false, contracts: false }), { total: 170, coverage: 50 });
  assert.deepEqual(bucketView(b, { items: false, wallet: true, sellOrders: false, escrow: false, contracts: false }), { total: 50, coverage: null });
  assert.deepEqual(bucketView(b, { items: false, wallet: false, sellOrders: false, escrow: false, contracts: false }), { total: null, coverage: null });
  assert.equal(b.lines.items, 100, 'the bucket is unchanged');
});

test('U21 tooShort', () => {
  assert.equal(tooShort(0), true);
  assert.equal(tooShort(1), true);
  assert.equal(tooShort(2), false);
});

function withTZ<T>(tz: string, f: () => T): T {
  const old = process.env.TZ;
  process.env.TZ = tz;
  try { return f(); } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
}

test('RF4 Asia/Kolkata (+05:30): bucket starts are whole UTC hours; a day bucket\'s label date is the UTC date in both bases', () => {
  withTZ('Asia/Kolkata', () => {
    const hourly = [0, 1, 2, 3].map(n => pt(1, hourAt(n) + 17 * 60_000));
    const { buckets: hours } = bucketize(hourly, { range: '7d', now: NOW, appliedDays: 90 });
    for (const b of hours) assert.equal(b.start % H, 0, 'whole UTC hours');
    assert.deepEqual(hours.map(b => b.start), [0, 1, 2, 3].map(hourAt));
    // The local clock reads :30 at every bucket start; that is the basis, not the bucket.
    assert.equal(new Date(hours[0]!.start).getMinutes(), 30);
    const dayPoints = [pt(1, Date.UTC(2026, 6, 1, 23, 0), { tier: 'day' }), pt(1, Date.UTC(2026, 6, 2, 22, 30), { tier: 'day' })];
    const day = bucketize(dayPoints, { range: 'all', now: NOW, appliedDays: 90 }).buckets;
    assert.deepEqual(day.map(b => b.start), [Date.UTC(2026, 6, 1), Date.UTC(2026, 6, 2)]);
    // A day label is the UTC date, the same text in both bases and in any zone (time zone guard).
    assert.equal(dayLabel(day[0]!.start, NOW), '1 Jul');
    assert.equal(dayLabel(day[1]!.start, NOW), '2 Jul');
    assert.equal(dayLabel(Date.UTC(2025, 11, 31, 23, 30), NOW), '31 Dec 2025', 'a year other than now\'s shows the year');
    assert.equal(dayLabel(Date.UTC(2026, 6, 2, 22, 30), NOW), '2 Jul', 'whatever the time of day: local 2 Jul 22:30 UTC is 3 Jul 04:00 in Kolkata');
    assert.match(bothBases(day[1]!.start, 'utc', 'UTC'), /^2026-07-02 00:00 UTC/);
  });
});

test('RF4 Europe/Warsaw across 2026-10-25 (end of daylight saving): no hour is lost, doubled or shifted', () => {
  withTZ('Europe/Warsaw', () => {
    // Local 03:00 CEST becomes 02:00 CET at 2026-10-25 01:00 UTC. Hourly points from 24 Oct 20:00 UTC to 25 Oct 06:00 UTC.
    const first = Date.UTC(2026, 9, 24, 20, 0, 0);
    const points = Array.from({ length: 11 }, (_, i) => pt(1, first + i * H + 40 * 60_000));
    const now = Date.UTC(2026, 9, 25, 7, 0, 0);
    const { buckets } = bucketize(points, { range: '7d', now, appliedDays: 90 });
    assert.equal(buckets.length, 11);
    buckets.forEach((b, i) => { assert.equal(b.start, first + i * H); assert.equal(b.missing, 0); });
    // The two local 02:xx hours (CEST and CET) are two different UTC hours.
    const local = buckets.map(b => new Date(b.start).getHours());
    assert.equal(local.filter(h => h === 2).length, 2);
    // A day bucket across the change is the UTC day, 24 h long.
    const days = [Date.UTC(2026, 9, 24, 23, 0), Date.UTC(2026, 9, 25, 23, 0), Date.UTC(2026, 9, 26, 23, 0)].map(t => pt(1, t, { tier: 'day' }));
    const d = bucketize(days, { range: 'all', now, appliedDays: 90 }).buckets;
    assert.deepEqual(d.map(b => b.start), [Date.UTC(2026, 9, 24), Date.UTC(2026, 9, 25), Date.UTC(2026, 9, 26)]);
    assert.equal(d[1]!.start - d[0]!.start, DAY);
    assert.equal(fmtTime(d[1]!.start, { basis: 'local', now, timeZone: 'UTC' }), '00:00', 'the same UTC day as now');
  });
});

// ---- the cutoff's own UTC day and a boundary before the first bucket ------------------------------------------
test('U21 a boundary lying before the first bucket is dropped', () => {
  const cutoff = cutoffOf(NOW, 30);
  const points = [pt(1, cutoff + 2 * H), pt(1, cutoff + 3 * H)]; // hourly points only, all inside the window: nothing is older than the boundary
  const r = bucketize(points, { range: '90d', now: NOW, appliedDays: 30 });
  assert.equal(r.buckets.length, 2);
  assert.equal(r.boundary, null);
  // With a day point before the cutoff the boundary stays.
  assert.equal(bucketize([pt(1, cutoff - 2 * DAY, { tier: 'day' }), ...points], { range: '90d', now: NOW, appliedDays: 30 }).boundary, cutoff);
});

test('U21 the hour that holds the cutoff: a holder whose point is a few minutes before the cutoff is not missing', () => {
  const now = NOW + 20 * 60_000; // cutoff 12:20 UTC, mid-hour
  const cutoff = cutoffOf(now, 30);
  const h12 = Math.floor(cutoff / H) * H;
  // Holder 1 has a point after the cutoff in the 12:00 hour; holder 2 only before it (still inside the same hour).
  const points = [pt(1, h12 + 30 * 60_000), pt(2, h12 + 10 * 60_000), pt(1, h12 + H + 30 * 60_000), pt(2, h12 + H + 10 * 60_000)];
  const { buckets } = bucketize(points, { range: '30d', now, appliedDays: 30 });
  const hour = buckets.filter(b => b.kind === 'hour');
  assert.deepEqual(hour.map(b => [b.start, b.missing, b.lines.items]), [[h12, 0, 2000], [h12 + H, 0, 2000]]);
});

test('U21 the carry reaches over the cutoff: the last hourly point before it still covers the next 3 hours', () => {
  const now = NOW + 20 * 60_000;
  const cutoff = cutoffOf(now, 30);
  const h12 = Math.floor(cutoff / H) * H;
  // Holder 2's last point is in hour 10:00, before the cutoff; holder 1 has every hour from 12:00 to 15:00.
  const points = [pt(2, h12 - 2 * H + 5 * 60_000), ...[0, 1, 2, 3].map(n => pt(1, h12 + n * H + 30 * 60_000))];
  const { buckets } = bucketize(points, { range: '30d', now, appliedDays: 30 });
  const hour = buckets.filter(b => b.kind === 'hour');
  assert.deepEqual(hour.map(b => [b.start - h12, b.missing]), [[0, 0], [H, 0], [2 * H, 1], [3 * H, 1]], '10:00 point covers 11:00, 12:00 and 13:00 (3 h); 14:00 and 15:00 are missing');
});
