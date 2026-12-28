// The hub pack runner: asks the host's `market.hubs` pack for the hub table and keeps the store current. Pull-driven: the host keeps no timer.
//   lazy rule          it calls `getPack` only while `wanted()` holds (a hub basis is picked, or outbid marks are on); `evaluate()` re-checks it on every change and stops
//                      the schedule when it ends. Nothing is asked of the host before the first `evaluate()` that finds it wanted.
//   schedule           after a table: at the larger of the table's `nextBuildAt` and the host's `retryAt` (a failure's, or past `nextBuildAt` the host's earlier retry after the
//                      overrun the answer's `Date` shows); no random draw. When that time is not ahead (the host answered with the same copy), one table period later
//                      (`nextBuildAt` - `builtAt`), else 15 minutes (the hub build's period).
//                      After a failure: at the host's `retryAt`, else 15 minutes; a `retryAt` already passed is tried once at once, then 15 minutes.
//   one write per version  a version already held (this run, or `hub_book` at start) is not written again; a table is parsed in full before any store write. Every pull still copies
//                      the pack's bytes over the host's IPC and parses them in the host adapter (host.ts) before the version is compared: the body is not lazy (about 1.7 MB per pull).
//   single flight      `pull()` and `refresh()` share one chain: a call during a running pull joins it, so two stage writes never interleave.
//   the call           `port.get()` takes no input here: the host adapter passes `{ id: 'market.hubs' }` and nothing else.
import type { Clock, HubRefreshAnswer, HubTablePort } from '../ports.js';
import { createHubLoader } from './hub-load.js';
import type { Store } from '../store/store.js';

/** The hub build's own period (every 15 min), the fallback when no period or retry time is known. */
export const HUB_BUILD_PERIOD_MS = 15 * 60_000;
/** `setTimeout` takes at most 2^31 - 1 ms. */
const MAX_DELAY_MS = 2 ** 31 - 1;

export interface HubPackRunnerDeps {
  port: HubTablePort;
  store: Store;
  clock: Clock;
  /** The lazy rule: true while a hub basis is picked or outbid marks are on. */
  wanted(): Promise<boolean>;
  /** After a pull: the page reads the store again. `tableChanged` is true only when a new table was written (the prices must be sent again); a held version or a failure is false. */
  onChanged?(tableChanged: boolean): void | Promise<void>;
  /** A `getPack` starts (the first one may download for up to 30 s): the hub line shows `loading` while `busy()` holds. */
  onBusy?(): void;
}
export interface HubPackRunner {
  /** Re-checks the lazy rule: starts the schedule (one `getPack` at once) when wanted, stops it when not. */
  evaluate(): Promise<void>;
  /** One `getPack` now (joins a running one). The schedule's own tick. */
  pull(): Promise<void>;
  /** The Refresh button: `refreshPack`, then the new copy is pulled and stored. Joins a running pull. */
  refresh(): Promise<HubRefreshAnswer>;
  /** True while a `getPack` runs. */
  busy(): boolean;
  stop(): void;
}

export function createHubPackRunner(d: HubPackRunnerDeps): HubPackRunner {
  const loader = createHubLoader(d.store, d.clock);
  let held: { version: string; builtAt: number; nextBuildAt: number } | null = null;
  let heldRead = false;
  let timer: unknown = null, timerAt = 0, running = false, stopped = false, lastRetryAt: number | null = null;
  let chain: Promise<void> | null = null;

  const readHeld = async (): Promise<void> => {
    if (heldRead) return;
    try {
      const r = await d.store.all({ name: 'hub.held', sql: 'SELECT version, built_at, next_build_at FROM hub_book WHERE id = 1', params: [] });
      const row = r.rows[0];
      if (row) held = { version: String(row[0]), builtAt: Number(row[1]) * 1000, nextBuildAt: Number(row[2]) * 1000 };
      heldRead = true;
    } catch { /* read again at the next pull */ }
  };
  const changed = async (tableChanged = false): Promise<void> => { try { await d.onChanged?.(tableChanged); } catch { /* the page redraws at its next event */ } };

  const arm = (at: number): void => {
    if (timer !== null) { d.clock.clearTimeout(timer); timer = null; }
    if (!running || stopped) return;
    const delay = Math.min(Math.max(at - d.clock.now(), 0), MAX_DELAY_MS);
    timerAt = d.clock.now() + delay;
    timer = d.clock.setTimeout(() => { timer = null; void tick(); }, delay);
  };
  const nextAfterTable = (t: { builtAt: number; nextBuildAt: number }, retryAt: number | undefined): number => {
    const now = d.clock.now();
    const due = Math.max(t.nextBuildAt, retryAt ?? 0);
    if (due > now) return due;
    const period = t.nextBuildAt - t.builtAt;
    return now + (period > 0 ? period : HUB_BUILD_PERIOD_MS);
  };
  const nextAfterFailure = (retryAt: number | undefined): number => {
    const now = d.clock.now();
    if (retryAt !== undefined && retryAt > now) { lastRetryAt = retryAt; return retryAt; }
    if (retryAt !== undefined && retryAt !== lastRetryAt) { lastRetryAt = retryAt; return now; }
    return now + HUB_BUILD_PERIOD_MS;
  };

  /** One getPack and what follows it. Returns the time for the next call. */
  const once = async (): Promise<number> => {
    await readHeld();
    try { d.onBusy?.(); } catch { /* the line is drawn at the next event */ }
    const a = await d.port.get().catch((): { ok: false; reason: 'unavailable'; retryAt?: number } => ({ ok: false, reason: 'unavailable' }));
    if (!a.ok) {
      let at = a.retryAt;
      if (at === undefined && d.port.retryAt) at = (await d.port.retryAt().catch(() => null)) ?? undefined;
      await changed();
      return nextAfterFailure(at);
    }
    lastRetryAt = null;
    if (held !== null && held.version === a.version) { await changed(); return nextAfterTable(held, a.retryAt); }
    const o = await loader.load(a.body);
    if (!o.ok) { await changed(); return held !== null ? nextAfterTable(held, a.retryAt) : nextAfterFailure(a.retryAt); } // refused: the old copy stays
    held = { version: o.version, builtAt: o.builtAt, nextBuildAt: o.nextBuildAt };
    await changed(true);
    return nextAfterTable(held, a.retryAt);
  };

  const pull = (): Promise<void> => {
    if (chain) return chain;
    const f = once().then((at) => { if (running) arm(at); }, () => { if (running) arm(d.clock.now() + HUB_BUILD_PERIOD_MS); }).finally(() => { chain = null; });
    chain = f;
    return f;
  };
  async function tick(): Promise<void> {
    if (stopped || !running) return;
    let want = false;
    try { want = await d.wanted(); } catch { want = false; }
    if (!want) { running = false; return; }
    await pull();
  }
  return {
    async evaluate() {
      if (stopped) return;
      let want = false;
      try { want = await d.wanted(); } catch { want = false; }
      if (!want) {
        running = false;
        if (timer !== null) { d.clock.clearTimeout(timer); timer = null; }
        return;
      }
      if (running) return;
      running = true;
      await pull();
    },
    pull,
    async refresh() {
      const port = d.port;
      if (!port.refresh) return { ok: false, reason: 'unavailable' }; // nothing to ask: no host call
      let a: HubRefreshAnswer;
      try { a = await port.refresh(); } catch { a = { ok: false, reason: 'unavailable' }; }
      if (!a.ok) {
        // a refusal that names a time: the schedule is not later than that time (it may be earlier already)
        const at = a.reason === 'fresh' ? undefined : a.retryAt;
        if (at !== undefined && running && !stopped && (timer === null || at < timerAt)) arm(at);
        return a;
      }
      if (chain) await chain.catch(() => undefined);
      const wasRunning = running;
      running = true; // the pull below re-arms the schedule; the lazy rule is the caller's (the button shows only under a hub basis)
      await pull();
      if (!wasRunning) {
        // the Refresh started the run: it ends with it, unless the lazy rule holds (an `evaluate()` meanwhile found it so and left the schedule to this run)
        let want = false;
        try { want = await d.wanted(); } catch { want = false; }
        if (!want && !stopped) { running = false; if (timer !== null) { d.clock.clearTimeout(timer); timer = null; } }
      }
      return { ok: true };
    },
    busy: () => chain !== null,
    stop() { stopped = true; running = false; if (timer !== null) { d.clock.clearTimeout(timer); timer = null; } },
  };
}
