// Text of the overlay rows (normal density), as the board samples read. Pure: no DOM, no host.

/** What a row shows for a figure it does not have. */
export const DASH = '–';

/** The rate unit setting: m3 per hour or per minute. */
export type Unit = 'h' | 'min';

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Thousands separated by commas, whatever the locale ("1,240"). */
export const group = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));

/** A rate in m3 per ms: m3/h rounded to the nearest 10 and grouped, or m3/min rounded to a whole number; null is a dash. */
export function rateText(m3PerMs: number | null, unit: Unit): string {
  if (m3PerMs === null || !Number.isFinite(m3PerMs)) return DASH;
  if (unit === 'min') return group(Math.round(m3PerMs * MIN_MS));
  return group(Math.round((m3PerMs * HOUR_MS) / 10) * 10);
}

/** A cycle time: "38 s" under two minutes, else "2 m 40 s" (whole seconds, rounded down). */
export function cycleClock(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return s < 120 ? `${s} s` : `${Math.floor(s / 60)} m ${s % 60} s`;
}

/** How long ago, for "stopped ... ago": "20 s" under a minute, "4 m" under an hour, else "2 h 05 m" (rounded down). */
export function ago(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} m` : `${Math.floor(m / 60)} h ${pad2(m % 60)} m`;
}

/** Time to full: "~2 h 08 min" (hours and two-digit minutes), "~37 min" under an hour; rounded to the minute. */
export function toFull(ms: number): string {
  const total = Math.round(Math.max(0, ms) / MIN_MS);
  const h = Math.floor(total / 60);
  return h > 0 ? `~${h} h ${pad2(total % 60)} min` : `~${total} min`;
}

/** The hold share in whole percent, 0 to 100. */
export const percent = (fill: number, capacity: number): number => Math.min(100, Math.max(0, Math.round((fill / capacity) * 100)));
