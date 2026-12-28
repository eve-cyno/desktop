// A host page whose renderer died is loaded again, so the window is not left blank. A page that keeps dying is left alone: at most three
// reloads per minute (a crash loop would otherwise spin the CPU). `clean-exit` is a deliberate end of the process, never reloaded.
const WINDOW_MS = 60_000;
const MAX_RELOADS = 3;

export class CrashGate {
  private at: number[] = [];

  /** Whether the page should be loaded again after the renderer ended with `reason`; counts the reload when it should. */
  allow(reason: string, now: number): boolean {
    if (reason === 'clean-exit') return false;
    this.at = this.at.filter(t => now - t < WINDOW_MS);
    if (this.at.length >= MAX_RELOADS) return false;
    this.at.push(now);
    return true;
  }
}
