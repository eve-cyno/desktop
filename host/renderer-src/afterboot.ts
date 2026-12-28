// What the host asked the main page to show while it was still starting (overview.show, view.show, a plugin's characters.show). The listeners are up before the plugin list
// is in; the page acts on the request once it has booted. The last request wins, whatever its kind. No DOM here: the GUI test drives it directly.
export type After = { kind: 'overview' } | { kind: 'view'; id: string } | { kind: 'characters'; focus?: number };

export class AfterBoot {
  private pending: After | null = null;
  /** A request that arrived before the page booted replaces any earlier one. */
  set(a: After): void { this.pending = a; }
  /** The request to act on (once), or null. */
  take(): After | null { const a = this.pending; this.pending = null; return a; }
}

/** A characters.show request: `focus` only when the host named a character. */
export function charactersAfter(focus: number | undefined): After {
  return focus === undefined ? { kind: 'characters' } : { kind: 'characters', focus };
}
