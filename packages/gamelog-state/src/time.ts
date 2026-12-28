/** Observations older than this (by arrival time) no longer count towards the lag. */
export const LAG_WINDOW_MS = 60_000;

/**
 * Lag between a log line's time `t` (1 s resolution, EVE's clock) and its arrival `rx` (this PC's clock), as the minimum of
 * `rx - t` over the arrivals of the last 60 s. The minimum is the least delayed line, so it is closest to the clock offset.
 * It can be negative (this PC's clock behind EVE's). `logNow` turns a local time into log time.
 */
export class LagTracker {
  private obs: { rx: number; d: number }[] = [];

  observe(t: number, rx: number): void {
    this.obs.push({ rx, d: rx - t });
    const cut = rx - LAG_WINDOW_MS;
    if (this.obs.length > 1 && this.obs[0]!.rx < cut) this.obs = this.obs.filter((o) => o.rx >= cut);
  }

  /** The current lag in ms; 0 before any observation. */
  lag(): number {
    let m = Infinity;
    for (const o of this.obs) if (o.d < m) m = o.d;
    return m === Infinity ? 0 : m;
  }

  /** `nowMs` (this PC's clock) in log time. */
  logNow(nowMs: number): number { return nowMs - this.lag(); }
}
