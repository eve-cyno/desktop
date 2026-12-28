// The time axis of the time lane (ui/lane.ts) and the Time line (ui/timeline.ts): seven ticks, the last one the scale (the boards draw them
// with justify-content:space-between, so tick i sits at i/6 of the track). Each step is a whole number of hours or days and the scale is
// rounded up to six steps, so no two labels repeat and each label sits where its time is drawn. A plan under an hour gets
// whole-minute steps, and every tick of a minute or hour axis reads in the one duration format (ui/slots.ts dur).

import { dur } from './slots.js';

const H = 3_600;
const D = 86_400;
/** Minute steps up to 10 min (a 1 h axis), for a plan under an hour. */
const MINUTE_STEPS = [1, 2, 5, 10];
/** Hour steps up to 18 h (a 108 h axis); past that the axis counts whole days. */
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12, 18];
export const TICKS = 6;

export interface Axis {
  /** The time at the last tick, in seconds: the bars are placed on it. */
  scale: number;
  /** The step is whole minutes or hours (labels "5 min", "12 h", "1 d 6 h"), else whole days. */
  hours: boolean;
  /** The time of each of the seven ticks, in seconds. */
  ticks: number[];
}

/** The axis that holds `max` seconds (at least one hour). */
export function axis(max: number): Axis {
  const m = Math.max(max, 1);
  const mins = MINUTE_STEPS.find((s) => s * 60 * TICKS >= m);
  const h = mins === undefined ? HOUR_STEPS.find((s) => s * H * TICKS >= m) : undefined;
  const step = mins !== undefined ? mins * 60 : h === undefined ? Math.ceil(m / (D * TICKS)) * D : h * H;
  return { scale: step * TICKS, hours: mins !== undefined || h !== undefined, ticks: Array.from({ length: TICKS + 1 }, (_, i) => i * step) };
}

/** A whole-minute or whole-hour tick in the one duration format ("5 min", "12 h", "1 d 6 h"); the first is "0 min" or "0 h". */
export const hoursTick = (sec: number, ax: Axis): string => (sec > 0 ? dur(sec) : ax.scale <= H ? '0 min' : '0 h');
/** A whole-day tick as a day count ("6"). */
export const daysTick = (sec: number): string => String(Math.round(sec / D));
