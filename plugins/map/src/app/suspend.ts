// Idle suspension of the drawing (decided 2026-10-31). After SUSPEND_MS with the page hidden the page releases what only the drawing needs (the canvas backing store, the
// offscreen cache, the hit grid, the hover and card state and the timers behind them); the layer store, the preferences and the expiry timer are untouched, so a consumer's
// calls keep working under the same epoch and a marker still expires on time. When the page is shown again the drawing comes back from what is in the store.
// The host's 60 s idle tick does not tear the page down for this (plugin.json asks `background: true`). Under memory pressure the host may suspend the whole plugin after 30 minutes hidden (`suspendUnderPressure: true`); the next use starts it again.
export const SUSPEND_MS = 1_800_000;   // 30 minutes, the host's IDLE_MS for a plugin it parks

type Doc = Pick<Document, 'addEventListener' | 'visibilityState'>;

/** Calls `onSuspend` once the page has been hidden for `ms` without a break, and `onResume` when it is shown after that. At most one timer is pending, and none while the page is shown. */
export class DrawSuspender {
  private cancel: (() => void) | null = null;
  private down = false;
  constructor(private readonly doc: Doc, private readonly hooks: { onSuspend(): void; onResume(): void },
    private readonly schedule: (fn: () => void, ms: number) => () => void = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }, private readonly ms = SUSPEND_MS) {
    doc.addEventListener('visibilitychange', () => this.check());
    this.check();   // a page that starts hidden (a service call woke it) counts from its start
  }
  get suspended(): boolean { return this.down; }
  private check(): void {
    if (this.doc.visibilityState === 'hidden') {
      if (!this.down && !this.cancel) this.cancel = this.schedule(() => { this.cancel = null; if (this.doc.visibilityState !== 'hidden') return; this.down = true; this.hooks.onSuspend(); }, this.ms);
      return;
    }
    this.cancel?.(); this.cancel = null;
    if (this.down) { this.down = false; this.hooks.onResume(); }
  }
}

/** The page's wiring: the drawing of `views` is released on suspend and comes back on resume, and `data-draw` on the root says which. Nothing here touches the app or its store. */
export function wireSuspend(doc: Doc, root: { dataset: Record<string, string | undefined> }, views: { suspend(): void; resume(): void },
  schedule?: (fn: () => void, ms: number) => () => void): DrawSuspender {
  root.dataset.draw = 'on';
  return new DrawSuspender(doc, { onSuspend: () => { views.suspend(); root.dataset.draw = 'suspended'; }, onResume: () => { views.resume(); root.dataset.draw = 'on'; } }, schedule);
}
