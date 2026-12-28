// Two pieces of state behind "which thumbnails show now": the hide-all toggle (row 70, immediate, session only) and whether EVE counts as the
// foreground application. Leaving EVE hides after the hide delay (row 32); coming back shows at once. The decision itself is logic/layout.ts visibleKeys.
export interface Timers<T> { set(fn: () => void, ms: number): T; clear(t: T): void }
export const realTimers: Timers<ReturnType<typeof setTimeout>> = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t) };

export class Visibility<T = ReturnType<typeof setTimeout>> {
  hiddenAll = false;
  private active = true; // EVE counts as foreground (until told otherwise: an unknown state must not hide thumbnails)
  private timer: T | null = null;

  constructor(private onChange: () => void, private timers: Timers<T> = realTimers as unknown as Timers<T>) {}

  /** The foreground state the hide rules should see (after the delay). */
  eveActive(): boolean { return this.active; }

  /** `delayMs` applies to going from foreground to background only. Telling the same state again keeps a running timer. */
  setEveActive(on: boolean, delayMs: number): void {
    if (on) {
      this.cancel();
      if (!this.active) { this.active = true; this.onChange(); }
      return;
    }
    if (!this.active || this.timer !== null) return;
    if (!(delayMs > 0)) { this.active = false; this.onChange(); return; }
    this.timer = this.timers.set(() => { this.timer = null; this.active = false; this.onChange(); }, delayMs);
  }

  toggleHidden(): boolean {
    this.hiddenAll = !this.hiddenAll;
    this.onChange();
    return this.hiddenAll;
  }

  private cancel(): void {
    if (this.timer === null) return;
    this.timers.clear(this.timer);
    this.timer = null;
  }
}
