// The host's tail count. cynod has one client, the host, and one wanted set: `logs.stream {lines, events}` says which of the two
// streams (`gamelog.line`, `gamelog.event`) it tails. Pages come and go, so the host holds the UNION of what they need here and sends
// `logs.stream` only when that union changes. A restarted cynod tails nothing: `cynod.started` re-sends a non-empty union.
// Pure (no Electron). A failed send logs its code only (never a name, path or message) and is retried on the next change or restart.
export type TailWant = { lines: boolean; events: boolean };

type Events = { on(event: string, fn: (data: unknown) => void): unknown };
type Source = { call<T>(method: string, params?: unknown): Promise<T> };

const ZERO: TailWant = { lines: false, events: false };
const same = (a: TailWant, b: TailWant): boolean => a.lines === b.lines && a.events === b.events;

export class TailLease {
  private wants = new Map<string, TailWant>();
  /** What cynod is known to tail. A fresh (or restarted) cynod tails nothing. */
  private sent: TailWant = { ...ZERO };
  private generation = 0;
  private busy = false;
  private waiters: (() => void)[] = [];

  /**
   * `events` delivers `cynod.started`. `cynod` is where `logs.stream` is sent now (undefined: cynod is not there, the send waits for
   * the next change or restart). `log` receives the code of a failed send.
   */
  constructor(private d: { events: Events; cynod: () => Source | undefined; log?: (code: string) => void }) {
    d.events.on('cynod.started', () => {
      this.generation++; // a send that was in flight reached the old process or none
      this.sent = { ...ZERO }; // the new process tails nothing, whatever the old one did
      if (this.current().lines || this.current().events) void this.sync();
    });
  }

  /**
   * Sets what `owner` needs (`logs:<plugin>#<page>` or `gamelog:<plugin>#<page>`; a want with both flags false is a drop) and resolves
   * once cynod has the union, or once the send failed or cynod is absent. It never rejects and never waits longer than one cynod call
   * (cynod.ts times a call out); a failed send is logged by code and retried on the next change or on `cynod.started`.
   * Developer note: `logs.subscribe` no longer reports a cynod error; after cynod gave up (CYNOD_GAVE_UP) a subscribe succeeds and no lines arrive.
   */
  want(owner: string, w: TailWant): Promise<void> {
    if (w.lines || w.events) this.wants.set(owner, { lines: w.lines === true, events: w.events === true });
    else this.wants.delete(owner);
    return this.sync();
  }

  /** The owner needs nothing any more (its page went away). Idempotent; the send, if the union changed, runs on its own. */
  drop(owner: string): void {
    if (this.wants.delete(owner)) void this.sync();
  }

  /** Drops every owner of a plugin: `logs:<plugin>#...` and `gamelog:<plugin>#...`. */
  dropPlugin(pluginId: string): void {
    let any = false;
    for (const owner of [...this.wants.keys()]) {
      const rest = owner.slice(owner.indexOf(':') + 1);
      if (rest.startsWith(pluginId + '#') && this.wants.delete(owner)) any = true;
    }
    if (any) void this.sync();
  }

  /** The union of what the owners want now (a copy). */
  current(): TailWant {
    let lines = false, events = false;
    for (const w of this.wants.values()) { lines ||= w.lines; events ||= w.events; }
    return { lines, events };
  }

  // One loop at a time: sends are serial, a change made during a send is sent after it, and every caller waiting resolves when the
  // loop ends. The loop's last check and `busy = false` run in one synchronous stretch, so no change is left unsent.
  private sync(): Promise<void> {
    return new Promise<void>(resolve => {
      this.waiters.push(resolve);
      if (!this.busy) { this.busy = true; void this.loop(); }
    });
  }

  private async loop(): Promise<void> {
    try {
      for (;;) {
        const u = this.current();
        if (same(u, this.sent)) return;
        const c = this.d.cynod();
        if (!c) { this.fail('unavailable'); return; }
        const gen = this.generation;
        try {
          await c.call<unknown>('logs.stream', u);
        } catch (e) {
          const code = (e as { code?: unknown } | null)?.code;
          this.fail(typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : 'error');
          return;
        }
        if (gen === this.generation) this.sent = u; // a restart meanwhile reset what cynod has: keep the reset
      }
    } finally {
      this.busy = false;
      const w = this.waiters;
      this.waiters = [];
      for (const f of w) f();
    }
  }

  private fail(code: string): void {
    try { this.d.log?.(code); } catch { /* a logger must not break the lease */ }
  }
}
