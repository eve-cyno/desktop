// The hold estimate of one character. Pure: no DOM, no host. Skills and rigs are not applied; every figure is an estimate.

/** What the hold estimate holds now. `fill` is m3; `fullT` is the log time of the line that filled it. */
export interface HoldView { readonly fill: number; readonly full: boolean; readonly fullT: number | null; readonly unknownOre: boolean }

/**
 * The m3 mined since the hold was last empty. The driver calls `yield` for every yield and crit (residue never reaches the hold),
 * `holdFull` for a HoldFull line the tracker accepts, `undock` for an Undock notice; Jump and Dock change nothing. A full hold stays full
 * until an Undock, a Reset hold or a yield after the line that filled it, which restarts the estimate from empty (the player emptied
 * the hold in space). Every event at or before the reset time is ignored, so a replay does not count what the user reset.
 * `compress` (an in-space compression, API 1.35.0) lowers the fill by the m3 it freed, never below 0. A full hold keeps `full` (the
 * modules stay stopped until the player starts them), but the next yield then continues from the lowered fill instead of from empty.
 * Hangar transfers leave no log line: only Undock or Reset hold show them.
 */
export class Hold {
  private fill = 0;
  private full = false;
  private fullT: number | null = null;
  private unknownOre = false;
  private compressed = false;   // a compress since the hold filled: the next yield goes on from the fill
  private resetT: number | null;

  constructor(resetT: number | null = null) {
    this.resetT = resetT !== null && Number.isFinite(resetT) ? resetT : null;
  }

  /** A yield or crit of `m3` (null: an ore the table does not know, which adds nothing and flags the estimate). */
  yield(t: number, m3: number | null): void {
    if (this.ignored(t)) return;
    if (this.full) {
      if (this.fullT !== null && t <= this.fullT) return;   // a line of the cycle that filled it
      if (this.compressed) this.unfull(); else this.empty();
    }
    if (m3 === null) { this.unknownOre = true; return; }
    this.fill += m3;
  }

  /** An in-space compression at `t` that freed `m3`. */
  compress(t: number, m3: number): void {
    if (this.ignored(t) || !(m3 > 0)) return;
    this.fill = Math.max(0, this.fill - m3);
    if (this.full) this.compressed = true;
  }

  holdFull(t: number): void {
    if (this.ignored(t) || this.full) return;   // repeats (one line per module) change nothing
    this.full = true;
    this.fullT = t;
  }

  undock(t: number): void { if (!this.ignored(t)) this.empty(); }

  /** The user's Reset hold at log time `t`. */
  reset(t: number): void {
    if (this.resetT === null || t > this.resetT) this.resetT = t;
    this.empty();
  }

  /** A replayed full hold too old to stand for the character now (the driver's judgeReplay): the estimate starts from empty. */
  forget(): void { this.empty(); }

  view(): HoldView { return { fill: this.fill, full: this.full, fullT: this.fullT, unknownOre: this.unknownOre }; }

  private ignored(t: number): boolean { return this.resetT !== null && t <= this.resetT; }

  private empty(): void {
    this.fill = 0;
    this.unknownOre = false;
    this.unfull();
  }

  private unfull(): void {
    this.full = false;
    this.fullT = null;
    this.compressed = false;
  }
}
