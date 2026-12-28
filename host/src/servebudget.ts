// Bounds on what the eve-plugin:// scheme holds in memory for one plugin. A served file is read whole (from its checked
// descriptor) and then streamed to the page, so the bytes of every response that has not finished yet are in memory at once:
// a page that requests many large files in a row must not be able to hold them all. Pure (no Electron).
export const MAX_SERVED_FILE_BYTES = 16 * 1024 * 1024;   // one file
export const SERVE_BUDGET_BYTES = 64 * 1024 * 1024;      // all responses of one plugin that are still in flight

/** Raised by readPluginFile when the plugin's in-flight budget is used up; the scheme answers 503. */
export class ServeBusy extends Error {
  constructor() { super('serve budget exhausted'); }
}

export class ServeBudget {
  private used = 0;
  private gen = 0;
  constructor(private readonly limit: number = SERVE_BUDGET_BYTES) {}

  /** Bytes of responses that have not completed (or been aborted) yet. */
  get inFlight(): number { return this.used; }

  /** Reserves `bytes`; returns the lease's release function (safe to call more than once), or null when over the budget. */
  take(bytes: number): (() => void) | null {
    if (bytes > this.limit - this.used) return null;
    this.used += bytes;
    let done = false;
    const gen = this.gen;
    return () => { if (!done) { done = true; if (gen === this.gen) this.used -= bytes; } };
  }

  /** Forgets every lease (the page they served is gone): leases taken before this call become no-ops. */
  reset(): void { this.used = 0; this.gen++; }
}
