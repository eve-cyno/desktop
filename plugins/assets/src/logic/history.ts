// Value-over-time buckets. Pure: points in, buckets out. test/history.test.ts is the contract.
// Buckets are UTC hours and UTC days, never local ones: the arithmetic below never reads a time zone, so a half-hour offset or a daylight-saving
// change cannot move a bucket. The labels are the job of logic/format.ts.
import { coveragePercent } from './coverage.js';
import { cutoffOf } from './retention.js';
import { NULL_LINE_BIT, type LineKey } from './worth.js';

export type HistRange = '7d' | '30d' | '90d' | '1y' | 'all';
export const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 } as const;
/** A holder without a point in an hour carries its last point for this many hours. */
export const CARRY_HOURS = 3;

/** One stored value point, as the history query returns it (the last point of each holder per bucket, or all of them). */
export interface HistPoint {
  holder: number; takenAt: number; tier: 'hour' | 'day';
  /** ISK per line; a line whose `nullLines` bit is set holds 0 and is not a value. */
  lines: Record<LineKey, number>;
  nullLines: number;
  items: number; priced: number; sellItems: number; sellPriced: number; contractItems: number; contractPriced: number;
}

export interface HistBucket {
  /** UTC hour or UTC day start, ms. */
  start: number; kind: 'hour' | 'day';
  /** All five lines whatever the toggles; null = no holder had data for the line. */
  lines: Record<LineKey, number | null>;
  counts: Record<'items' | 'sellOrders' | 'contracts', { items: number; priced: number }>;
  /** Holders that count in this bucket (their first point is not later) and have no point, carried or not. */
  missing: number;
}

const HOUR = 3_600_000, DAY = 86_400_000;
const LINES: readonly LineKey[] = ['items', 'wallet', 'sellOrders', 'escrow', 'contracts'];

/**
 * Buckets for a range. `cutoff = cutoffOf(now, appliedDays)`: an hourly point at or after it goes to its UTC hour, every other point to its UTC day.
 * Per bucket each holder's last point counts. In an hour bucket a holder without a point carries its last hourly point of the previous 3 hours;
 * otherwise (and in every day bucket) it is missing. A holder counts from its first point on. `from = now - days` (`all`: none); a point before `from`
 * makes no bucket and only serves the carry. One resolution per range: `1y` and `all` are UTC days only (the last point of each day, whatever its tier,
 * no carry, no boundary); `7d`, `30d` and `90d` use hour buckets where hourly points are kept. `boundary` is the cutoff when an hourly range spans it and a daily
 * bucket lies before it, else null. The hour that holds the cutoff counts its points on both sides of it, and the carry reaches over it (no false partial marks).
 */
export function bucketize(points: readonly HistPoint[], o: { range: HistRange; now: number; appliedDays: number }): { buckets: HistBucket[]; boundary: number | null } {
  const cutoff = cutoffOf(o.now, o.appliedDays);
  const hourlyRange = o.range !== '1y' && o.range !== 'all';
  const from = o.range === 'all' ? -Infinity : o.now - RANGE_DAYS[o.range] * DAY;
  const placed = points.map(p => {
    const hour = hourlyRange && p.tier === 'hour' && p.takenAt >= cutoff;
    return { p, hour, start: Math.floor(p.takenAt / (hour ? HOUR : DAY)) * (hour ? HOUR : DAY) };
  });
  type Placed = (typeof placed)[number];
  const first = new Map<number, number>();
  // holder -> hour start -> its last hourly point, before the cutoff too: the carry and the hour that holds the cutoff look at hourly points on both sides of it.
  const hourly = new Map<number, Map<number, Placed>>();
  const buckets = new Map<string, { start: number; kind: 'hour' | 'day'; byHolder: Map<number, Placed> }>();
  const keep = (m: Map<number, Placed>, h: number, x: Placed): void => { const had = m.get(h); if (had === undefined || x.p.takenAt >= had.p.takenAt) m.set(h, x); };
  for (const x of placed) {
    const h = x.p.holder;
    const f = first.get(h);
    if (f === undefined || x.start < f) first.set(h, x.start);
    if (hourlyRange && x.p.tier === 'hour') {
      let m = hourly.get(h);
      if (m === undefined) hourly.set(h, (m = new Map()));
      const hs = Math.floor(x.p.takenAt / HOUR) * HOUR;
      const had = m.get(hs);
      if (had === undefined || x.p.takenAt >= had.p.takenAt) m.set(hs, x);
    }
    if (x.p.takenAt < from) continue;
    const key = `${x.hour ? 'h' : 'd'}${x.start}`;
    let b = buckets.get(key);
    if (b === undefined) buckets.set(key, (b = { start: x.start, kind: x.hour ? 'hour' : 'day', byHolder: new Map() }));
    keep(b.byHolder, h, x);
  }
  const out: HistBucket[] = [];
  for (const b of [...buckets.values()].sort((a, c) => a.start - c.start || (a.kind === c.kind ? 0 : a.kind === 'day' ? -1 : 1))) {
    const sums: Record<LineKey, number | null> = { items: null, wallet: null, sellOrders: null, escrow: null, contracts: null };
    const counts = { items: { items: 0, priced: 0 }, sellOrders: { items: 0, priced: 0 }, contracts: { items: 0, priced: 0 } };
    let missing = 0;
    for (const [holder, firstStart] of first) {
      if (firstStart > b.start) continue;
      let x = b.byHolder.get(holder);
      if (x === undefined && b.kind === 'hour') {
        // k = 0 is the hour that holds the cutoff: its points before the cutoff went to the day bucket but are this hour's.
        for (let k = 0; k <= CARRY_HOURS && x === undefined; k++) x = hourly.get(holder)?.get(b.start - k * HOUR);
      }
      if (x === undefined) { missing++; continue; }
      for (const l of LINES) if ((x.p.nullLines & NULL_LINE_BIT[l]) === 0) sums[l] = (sums[l] ?? 0) + x.p.lines[l];
      counts.items.items += x.p.items; counts.items.priced += x.p.priced;
      counts.sellOrders.items += x.p.sellItems; counts.sellOrders.priced += x.p.sellPriced;
      counts.contracts.items += x.p.contractItems; counts.contracts.priced += x.p.contractPriced;
    }
    out.push({ start: b.start, kind: b.kind, lines: sums, counts, missing });
  }
  // A boundary at or before the first bucket has no older (daily) part to divide from: it is dropped.
  const boundary = hourlyRange && from < cutoff && o.now >= cutoff && out.length > 0 && out[0]!.start < cutoff && out[0]!.kind === 'day' ? cutoff : null;
  return { buckets: out, boundary };
}

/** The total and the coverage of a bucket for the line toggles. The Items rows count while Items is on, the sell-order rows while Sell orders is on, the contract rows while Contracts is on. */
export function bucketView(b: HistBucket, on: Readonly<Record<LineKey, boolean>>): { total: number | null; coverage: number | null } {
  let total: number | null = null;
  for (const l of LINES) { const v = b.lines[l]; if (on[l] && v !== null) total = (total ?? 0) + v; }
  let items = 0, priced = 0;
  for (const [l, c] of [['items', b.counts.items], ['sellOrders', b.counts.sellOrders], ['contracts', b.counts.contracts]] as const) {
    if (on[l]) { items += c.items; priced += c.priced; }
  }
  return { total, coverage: coveragePercent(items, priced) };
}

/**
 * The label of a daily point: its UTC date, `3 Sep` (`3 Sep 2025` in another year than `now`'s UTC year). The same text in both bases and in any time zone (labels of
 * UTC days are UTC); the views add ` (UTC day)`. Never a time of day.
 */
export function dayLabel(start: number, now: number): string {
  const d = new Date(start);
  const y = d.getUTCFullYear();
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${y === new Date(now).getUTCFullYear() ? '' : ` ${y}`}`;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Too little history to draw: fewer than 2 points. */
export const tooShort = (pointCount: number): boolean => pointCount < 2;
