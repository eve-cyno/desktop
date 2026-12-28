// Value-point retention. Pure: decisions and plans only; the page runs the SQL.
// test/retention.test.ts is the contract. sync/retention-run.ts runs the same rule as SQL; test/i15-retention.test.ts checks the SQL
// against planThinning on the same points.

export interface ValuePointRef { ownerId: number; holderKind: string; holderId: number; takenAt: number; tier: 'hour' | 'day' }

/** What one thinning run changes. The entries are the points as stored (the tier before the change). Both lists are sorted by (ownerId, holderKind, holderId, takenAt) ascending. */
export interface ThinPlan {
  /** hourly points that stay and become tier 'day'. */
  promote: ValuePointRef[];
  /** points to delete (hourly points, and day-tier points that a later point of the same day replaces). */
  remove: ValuePointRef[];
  /** hourly points older than the window = the hourly rows that are promoted or removed. This is the count the question to the user shows. */
  thinned: number;
}

const DAY_MS = 86_400_000;
export const ASK_AGAIN_MS = 7 * DAY_MS;

/**
 * Thinning. Old = tier 'hour' with takenAt < now - windowDays * 86 400 000 (strict). For every (owner, holderKind, holderId)
 * and UTC day (floor(takenAt / 86 400 000), never the local day) that holds at least one old hourly point, take the group
 * { old hourly points of that day } + { day-tier points of that day }; the point with the largest takenAt stays as tier 'day',
 * the rest of the group is removed. Hourly points inside the window are never touched; a day-tier point of a day with no old
 * hourly point is kept; a second run over the result is empty.
 */
export function planThinning(points: readonly ValuePointRef[], now: number, windowDays: number): ThinPlan {
  const cutoff = cutoffOf(now, windowDays);
  const groupOf = (p: ValuePointRef): string => `${p.ownerId}|${p.holderKind}|${p.holderId}|${utcDay(p.takenAt)}`;
  // The (holder, UTC day) groups that hold at least one old hourly point.
  const groups = new Map<string, ValuePointRef[]>();
  for (const p of points) if (isOld(p, cutoff)) groups.set(groupOf(p), []);
  let thinned = 0;
  for (const p of points) {
    const g = groups.get(groupOf(p));
    if (g === undefined) continue;
    if (isOld(p, cutoff)) { g.push(p); thinned++; } else if (p.tier === 'day') g.push(p);
  }
  const promote: ValuePointRef[] = [], remove: ValuePointRef[] = [];
  for (const g of groups.values()) {
    let last = g[0]!;
    for (const p of g) if (p.takenAt > last.takenAt) last = p;
    for (const p of g) if (p !== last) remove.push(p);
    if (last.tier === 'hour') promote.push(last);
  }
  promote.sort(byKey);
  remove.sort(byKey);
  return { promote, remove, thinned };
}

/** The bounds of a window (plugin.json hourlyDays: 7 to 365 whole days). */
export const MIN_WINDOW_DAYS = 7, MAX_WINDOW_DAYS = 365;
/**
 * A window value (the setting, or meta.hourly_days_applied as stored text) as whole days, or null when it is not a whole number from 7 to 365.
 * A number must be an integer; a string must be digits only. Nothing else is a window: '' or 0 must never become a cutoff of `now`.
 */
export function windowDays(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^[0-9]+$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= MIN_WINDOW_DAYS && n <= MAX_WINDOW_DAYS ? n : null;
}

/** The first instant inside the window: a point is old when takenAt < cutoff. */
export const cutoffOf = (now: number, windowDays: number): number => now - windowDays * DAY_MS;
/** The UTC day number of an instant (days since 1970-01-01 UTC). Never the local day. */
export const utcDay = (t: number): number => Math.floor(t / DAY_MS);
const isOld = (p: ValuePointRef, cutoff: number): boolean => p.tier === 'hour' && p.takenAt < cutoff;
const byKey = (a: ValuePointRef, b: ValuePointRef): number =>
  a.ownerId - b.ownerId || (a.holderKind < b.holderKind ? -1 : a.holderKind > b.holderKind ? 1 : 0) || a.holderId - b.holderId || a.takenAt - b.takenAt;

/** Number of hourly points older than the window (what `Thin now` would thin). Equals planThinning(...).thinned. */
export function countThinnable(points: readonly ValuePointRef[], now: number, windowDays: number): number {
  const cutoff = cutoffOf(now, windowDays);
  let n = 0;
  for (const p of points) if (isOld(p, cutoff)) n++;
  return n;
}

export type RetentionDecision =
  /** nothing to do: the setting equals the applied window. */
  | { action: 'none'; applied: number }
  /** the new window applies now, with no question (first run, raising, or lowering with nothing to thin). The caller stores `applied`. */
  | { action: 'apply'; applied: number }
  /** The page asks; the applied window stays `applied` (the old one) until `Thin now`. `count` = hourly points older than `to` days. */
  | { action: 'ask'; applied: number; from: number; to: number; count: number }
  /** `Not now` was answered less than 7 days ago: no banner; the applied window stays. */
  | { action: 'wait'; applied: number };

/**
 * The window decision at start, after a setting change, and in the daily run.
 *  applied null (first run)        -> apply `setting`.
 *  setting === applied             -> none.
 *  setting > applied (raising)     -> apply at once.
 *  setting < applied (lowering)    -> count = countThinnable(points, now, setting); 0 -> apply with no question;
 *                                     else askedAt !== null and now - askedAt < 7 days -> wait; else ask.
 * `askedAt` is meta.thin_asked_at; the page sets it to null when the setting changes ("asks again at the next change").
 * The daily thinning always uses the `applied` of the decision, never `setting` while the answer is ask or wait.
 */
export function decideWindow(i: { setting: number; applied: number | null; points: readonly ValuePointRef[]; now: number; askedAt: number | null }): RetentionDecision {
  return decideFromCount({ setting: i.setting, applied: i.applied, now: i.now, askedAt: i.askedAt, count: () => countThinnable(i.points, i.now, i.setting) });
}

/**
 * decideWindow with the count given instead of the points (the page counts in SQL, sync/retention-run.ts). `count()` = hourly points older than
 * `setting` days; it is asked only when the setting is lower than the applied window.
 */
export function decideFromCount(i: { setting: number; applied: number | null; now: number; askedAt: number | null; count: () => number }): RetentionDecision {
  const { setting, applied } = i;
  if (applied === null) return { action: 'apply', applied: setting };
  if (setting === applied) return { action: 'none', applied };
  if (setting > applied) return { action: 'apply', applied: setting };
  const count = i.count();
  if (count === 0) return { action: 'apply', applied: setting };
  if (i.askedAt !== null && i.now - i.askedAt < ASK_AGAIN_MS) return { action: 'wait', applied };
  return { action: 'ask', applied, from: applied, to: setting, count };
}
