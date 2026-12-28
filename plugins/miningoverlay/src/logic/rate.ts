// The m3 rate of a row, from the volleys of its current run. Pure: no DOM, no host.
import { MINING } from '../vendor/gamelog-state/mining.js';
import type { RowState } from './rows.js';

/** One volley: the log time of its first yield and the m3 of its yields and crits. */
export interface Volley { readonly t: number; readonly m3: number }

/**
 * The volleys of the current run, at most the last `MINING.gaps` (12). A volley is the yields within `MINING.volleyMs` of its first
 * (the tracker's rule); a crit adds to the latest volley; a yield older than the latest volley adds nothing; a gap over
 * `MINING.maxGapMs` (5 min) starts a new run. The driver also clears the run on a notice and on a stop line, and trims it to the
 * tracker's learning start when the tracker forgets its cycle.
 */
export class Run {
  private v: { t: number; m3: number }[] = [];

  add(t: number, m3: number, crit = false): void {
    const last = this.v.at(-1);
    if (crit) { if (last !== undefined) last.m3 += m3; return; }
    if (last !== undefined) {
      if (Math.abs(t - last.t) <= MINING.volleyMs) { last.m3 += m3; return; }
      if (t < last.t) return;
      if (t - last.t > MINING.maxGapMs) this.v = [];
    }
    this.v.push({ t, m3 });
    if (this.v.length > MINING.gaps) this.v.shift();
  }

  clear(): void { this.v = []; }

  /** Drops the volleys before `t`. */
  keepFrom(t: number): void {
    if (this.v.length > 0 && this.v[0]!.t < t) this.v = this.v.filter((x) => x.t >= t);
  }

  volleys(): Volley[] { return this.v.map((x) => ({ t: x.t, m3: x.m3 })); }
}

/**
 * m3 per ms for a row in `state`, or null for none. Mining and learning: the m3 of v1..v(n-1) over t(vn) - t(v1). Stalled: the m3 of
 * v1..vn over now - t(v1), so it decays while the row waits. Stopped and full: 0. No data, or fewer than two volleys: null.
 */
export function rateFor(state: RowState, v: readonly Volley[], now: number): number | null {
  if (state === 'stopped' || state === 'full') return 0;
  if (state === 'nodata' || v.length < 2) return null;
  const first = v[0]!, last = v[v.length - 1]!;
  if (state === 'stalled') {
    const span = now - first.t;
    return span > 0 ? sum(v, v.length) / span : null;
  }
  const span = last.t - first.t;
  return span > 0 ? sum(v, v.length - 1) / span : null;
}

const sum = (v: readonly Volley[], n: number): number => { let s = 0; for (let i = 0; i < n; i++) s += v[i]!.m3; return s; };
