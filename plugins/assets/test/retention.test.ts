// The retention window and thinning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countThinnable, decideWindow, planThinning, windowDays, type ThinPlan, type ValuePointRef } from '../src/logic/retention.js';

const H = 3_600_000, DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);
const A = 9001, B = 9002;
const pt = (ownerId: number, takenAt: number, tier: 'hour' | 'day' = 'hour'): ValuePointRef => ({ ownerId, holderKind: 'char', holderId: ownerId, takenAt, tier });
const at = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ms = 0) => Date.UTC(y, mo - 1, d, h, mi, s, ms);
const key = (p: ValuePointRef) => `${p.ownerId}:${p.holderId}:${p.takenAt}`;
/** What the SQL does with a plan. */
function apply(points: readonly ValuePointRef[], plan: ThinPlan): ValuePointRef[] {
  const gone = new Set(plan.remove.map(key)), up = new Set(plan.promote.map(key));
  return points.filter(p => !gone.has(key(p))).map(p => (up.has(key(p)) ? { ...p, tier: 'day' as const } : p));
}

test('U20 thinning: per holder and UTC day the last old hourly point stays as tier day, the rest go; points inside the window and daily points stay', () => {
  // NOW = 6 Nov 12:00 UTC, window 90 d: cutoff 8 Aug 12:00 UTC.
  const points = [
    pt(A, at(2026, 8, 1, 1)), pt(A, at(2026, 8, 1, 5)), pt(A, at(2026, 8, 1, 23)), // 1 Aug A: keep 23:00, drop 2
    pt(A, at(2026, 8, 2, 10)),                                                      // 2 Aug A: one point, promoted, nothing dropped
    pt(B, at(2026, 8, 1, 2)), pt(B, at(2026, 8, 1, 22)),                            // 1 Aug B: its own day: keep 22:00, drop 02:00
    pt(A, at(2026, 11, 5, 10)),                                                     // inside the window: untouched
    pt(A, at(2026, 7, 1, 10), 'day'),                                               // an old daily point: kept for good
  ];
  const plan = planThinning(points, NOW, 90);
  assert.deepEqual(plan.promote, [pt(A, at(2026, 8, 1, 23)), pt(A, at(2026, 8, 2, 10)), pt(B, at(2026, 8, 1, 22))]);
  assert.deepEqual(plan.remove, [pt(A, at(2026, 8, 1, 1)), pt(A, at(2026, 8, 1, 5)), pt(B, at(2026, 8, 1, 2))]);
  // Old hourly points: 3 + 1 + 2 = 6.
  assert.equal(plan.thinned, 6);
  assert.equal(countThinnable(points, NOW, 90), 6);
  // After the SQL a second run does nothing.
  const after = apply(points, plan);
  assert.equal(after.length, 5);
  const again = planThinning(after, NOW, 90);
  assert.deepEqual(again, { promote: [], remove: [], thinned: 0 });
});

test('U20 the day is the UTC day: 23:59:59 and 00:00:00 are different days', () => {
  const points = [pt(A, at(2026, 8, 1, 23, 59, 59)), pt(A, at(2026, 8, 2, 0, 0, 0))];
  const plan = planThinning(points, NOW, 90);
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(plan.promote, points);
  assert.equal(plan.thinned, 2);
  // 1 Aug 22:30 UTC and 2 Aug 01:30 UTC are one calendar day in Warsaw (UTC+2) but two UTC days: none dropped.
  const two = planThinning([pt(A, at(2026, 8, 1, 22, 30)), pt(A, at(2026, 8, 2, 1, 30))], NOW, 90);
  assert.deepEqual(two.remove, []);
});

test('U20 the window edge: old means strictly older than now - window; a point exactly at the edge is inside', () => {
  // Cutoff 8 Aug 12:00:00.000 UTC. 03:00 and 11:00 are old; 12:00 (edge) and 15:00 are inside.
  const points = [pt(A, at(2026, 8, 8, 3)), pt(A, at(2026, 8, 8, 11)), pt(A, at(2026, 8, 8, 12)), pt(A, at(2026, 8, 8, 15))];
  const plan = planThinning(points, NOW, 90);
  assert.deepEqual(plan.promote, [pt(A, at(2026, 8, 8, 11))]);
  assert.deepEqual(plan.remove, [pt(A, at(2026, 8, 8, 3))]);
  assert.equal(plan.thinned, 2);
  // A day later (cutoff 9 Aug 12:00) the rest of 8 Aug is old: the day point from 11:00 is replaced by the last point, 15:00.
  const next = planThinning(apply(points, plan), NOW + DAY, 90);
  assert.deepEqual(next.promote, [pt(A, at(2026, 8, 8, 15))]);
  assert.deepEqual(next.remove, [pt(A, at(2026, 8, 8, 11), 'day'), pt(A, at(2026, 8, 8, 12))]);
  assert.equal(next.thinned, 2, 'the hourly rows 12:00 and 15:00; the replaced day point is not an hourly row');
  const final = apply(apply(points, plan), next);
  assert.deepEqual(final.filter(p => p.takenAt < at(2026, 8, 9)).map(p => [p.takenAt, p.tier]), [[at(2026, 8, 8, 15), 'day']]);
});

test('U20 nothing to thin: no points, only daily points, or only points inside the window', () => {
  const empty = { promote: [], remove: [], thinned: 0 };
  assert.deepEqual(planThinning([], NOW, 90), empty);
  assert.deepEqual(planThinning([pt(A, at(2026, 1, 1, 10), 'day'), pt(A, at(2026, 1, 2, 10), 'day')], NOW, 90), empty);
  assert.deepEqual(planThinning([pt(A, NOW - H), pt(A, NOW - 89 * DAY)], NOW, 90), empty);
  assert.equal(countThinnable([], NOW, 90), 0);
});

// Hourly points 45 days old: 12:00, 11:00, 10:00, 09:00, 08:00 UTC of one day.
const OLDISH = [0, 1, 2, 3, 4].map(k => pt(A, NOW - 45 * DAY - k * H));

test('U18 first run and no change: the setting is applied at the first run, nothing happens when it equals the applied window', () => {
  assert.deepEqual(decideWindow({ setting: 90, applied: null, points: OLDISH, now: NOW, askedAt: null }), { action: 'apply', applied: 90 });
  assert.deepEqual(decideWindow({ setting: 90, applied: 90, points: OLDISH, now: NOW, askedAt: null }), { action: 'none', applied: 90 });
});

test('U18 raising applies at once, with points or without; the daily run then finds nothing new to thin', () => {
  assert.deepEqual(decideWindow({ setting: 120, applied: 90, points: OLDISH, now: NOW, askedAt: null }), { action: 'apply', applied: 120 });
  assert.deepEqual(decideWindow({ setting: 120, applied: 90, points: OLDISH, now: NOW, askedAt: NOW - H }), { action: 'apply', applied: 120 });
  assert.equal(planThinning(OLDISH, NOW, 120).thinned, 0);
});

test('U18 lowering with nothing to thin applies with no question', () => {
  // Hourly points are 45 d old: a 60-day window leaves them alone.
  assert.deepEqual(decideWindow({ setting: 60, applied: 90, points: OLDISH, now: NOW, askedAt: null }), { action: 'apply', applied: 60 });
  assert.deepEqual(decideWindow({ setting: 30, applied: 90, points: [], now: NOW, askedAt: null }), { action: 'apply', applied: 30 });
  assert.deepEqual(decideWindow({ setting: 30, applied: 90, points: [pt(A, at(2026, 1, 1), 'day')], now: NOW, askedAt: null }), { action: 'apply', applied: 30 }, 'daily points are not thinned');
});

test('U18 lowering with hourly points to thin asks; nothing is thinned yet; the count equals the rows Thin now thins', () => {
  const d = decideWindow({ setting: 30, applied: 90, points: OLDISH, now: NOW, askedAt: null });
  // All 5 points are older than 30 days.
  assert.deepEqual(d, { action: 'ask', applied: 90, from: 90, to: 30, count: 5 });
  // Until the user chooses, the daily run thins with the applied window (90 d): nothing.
  assert.equal(planThinning(OLDISH, NOW, d.applied).thinned, 0);
  // Thin now = the new window: the count the banner showed.
  const thin = planThinning(OLDISH, NOW, 30);
  assert.equal(thin.thinned, 5);
  assert.equal(countThinnable(OLDISH, NOW, 30), 5);
  assert.equal(thin.promote.length + thin.remove.length, 5);
  assert.equal(thin.promote.length, 1, 'one point a day');
});

test('U18 Not now: asks again after 7 days or at the next change of the setting (the page clears askedAt)', () => {
  const ask = { setting: 30, applied: 90, points: OLDISH, now: NOW };
  assert.deepEqual(decideWindow({ ...ask, askedAt: NOW - 6 * DAY - 23 * H }), { action: 'wait', applied: 90 });
  assert.deepEqual(decideWindow({ ...ask, askedAt: NOW }), { action: 'wait', applied: 90 });
  assert.deepEqual(decideWindow({ ...ask, askedAt: NOW - 7 * DAY }), { action: 'ask', applied: 90, from: 90, to: 30, count: 5 });
  assert.deepEqual(decideWindow({ ...ask, askedAt: NOW - 30 * DAY }), { action: 'ask', applied: 90, from: 90, to: 30, count: 5 });
  assert.deepEqual(decideWindow({ ...ask, askedAt: null }), { action: 'ask', applied: 90, from: 90, to: 30, count: 5 });
  // Waiting does not hide a window that has become free of points: nothing to thin applies silently.
  assert.deepEqual(decideWindow({ ...ask, points: [], askedAt: NOW - H }), { action: 'apply', applied: 30 });
});

test('U18 a window value is a whole number of days from 7 to 365; anything else is no window (review I: a stored 0 thinned every hourly point)', () => {
  for (const v of [7, 30, 90, 365, '7', '30', '365']) assert.equal(windowDays(v), Number(v), String(v));
  for (const v of [0, -5, 6, 366, 30.5, NaN, Infinity, '', ' ', '0', '-5', '30.5', ' 30', '3e1', 'abc', null, undefined, false, true, [30], {}]) {
    assert.equal(windowDays(v), null, JSON.stringify(v) ?? String(v));
  }
});
