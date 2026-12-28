// Decides when the follow view is moved and whether the follow ring plays with it. Pure; characters-view owns the wiring.
export type ApplyKind = 'skip' | 'ring' | 'quiet';

export class ApplyGate {
  private id: number | null = null;
  private idx: number | null = null;
  private quiet = false;

  /** A pick, the Active toggle or an active-window change: the next location answer moves the view and rings. */
  reset(): void { this.id = null; this.idx = null; this.quiet = false; }
  /** The saved choice came back after start: the next answer moves the view without a ring (a ring answers a change, not a launch). */
  restore(): void { this.id = null; this.idx = null; this.quiet = true; }
  /** Re-centre: the view moves and the ring plays; the place counts as applied. */
  recenter(id: number | null, idx: number): void { this.id = id; this.idx = idx; this.quiet = false; }
  /** A location answer that moved nothing (an undrawn system): the restore's quiet is used up, or the first real jump after it would be swallowed. */
  answered(): void { this.quiet = false; }
  /** A location answer: `skip` when nothing changed, else `ring` (a change, a pick) or `quiet` (the first apply after a restore). */
  observe(id: number, idx: number): ApplyKind {
    if (this.id === id && this.idx === idx) return 'skip';
    const kind: ApplyKind = this.quiet ? 'quiet' : 'ring';
    this.id = id; this.idx = idx; this.quiet = false;
    return kind;
  }
}
