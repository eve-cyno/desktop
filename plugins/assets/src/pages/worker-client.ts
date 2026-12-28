// Page side of the list Worker. Sends messages, drops stale answers (per channel: list, tree, detail, totals, load, worth, export), raises the
// busy flag when an answer takes more than 150 ms, and falls back to a ListEngine on the page when the Worker cannot be built, stays silent for
// 2 s after `init`, fails, or sends a malformed message. In the fallback the engine's generators run in slices of about 8 ms.
//
// Gens: the page counts them. A `window` carries the gen of the query it reads, so the `result` and the `rows` of one query share a gen and neither
// is stale while the other is in flight. State messages (init, prices, places, holders, settings) are kept (latest of each kind) so a fallback
// built later gets the same state; their buffers are copied, not transferred. After a fallback that follows a running Worker, `onReset` fires and
// the page loads the rows again.
//
// Watchdog: a Worker that says nothing for QUERY_WATCHDOG_MS after a `query` went busy (any message from it re-arms the timer; the last list
// answer stops it) is stuck (a pattern can run away inside one regex test, where the
// filter's 200 ms cap is never read). The Worker is stopped, the query is answered as `pattern_timeout` (the page puts its last good filter back,
// its patterns off), and a fresh Worker gets the kept state; then `onReset` fires and the page loads its rows again. The stuck query is never
// sent again, to the fresh Worker or to the fallback. When no fresh Worker can be built, the fallback takes over as above.
import { ListEngine } from '../worker/engine.js';
import type { Msg, ReadyMsg, WorkerMsg, WorthMsg } from '../worker/protocol.js';
import { handleData } from '../worker/shell.js';
import type { Clock } from '../ports.js';
import { FALLBACK_TEXT } from '../strings.js';
import { PATTERN_TIMEOUT_TEXT } from '../logic/filter.js';

export { FALLBACK_TEXT };
export const READY_TIMEOUT_MS = 2000;
export const BUSY_MS = 150;
export const SLICE_MS = 8;
/** How long a `query` may stay busy (unanswered past BUSY_MS) before the watchdog stops the Worker. */
export const QUERY_WATCHDOG_MS = 5000;

export type Channel = 'list' | 'tree' | 'detail' | 'totals' | 'contents' | 'load' | 'worth' | 'export';
export type ClientMode = 'starting' | 'worker' | 'fallback';

/** The part of `Worker` the client uses. */
export interface WorkerLike {
  postMessage(m: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onmessageerror: ((e: unknown) => void) | null;
}

/** What the fallback needs from an engine (ListEngine, or a double in tests). */
export interface EngineLike { handle(m: Msg): Generator<void, WorkerMsg[], void> }

export interface ClientOptions {
  clock: Clock;
  /** Builds the Worker; may throw. Default: the module Worker next to this file. */
  createWorker?: () => WorkerLike;
  makeEngine?: () => EngineLike;
  readyTimeoutMs?: number;
  busyMs?: number;
  watchdogMs?: number;
  sliceMs?: number;
}

export function defaultWorker(): WorkerLike {
  return new Worker(new URL('../worker/worker.js', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
}

const STATE_TYPES: ReadonlySet<string> = new Set(['init', 'prices', 'places', 'holders', 'settings', 'scope', 'tree-search']);
/** The key a state message is kept under: one per type, the scope one per view. */
const stateKey = (m: Msg): string => (m.type === 'scope' ? `scope:${m.view}` : m.type);
/** The order kept state is sent to a new engine or Worker. */
const STATE_ORDER = ['init', 'settings', 'places', 'holders', 'scope:items', 'scope:tree', 'tree-search', 'prices'];
const WORKER_TYPES: ReadonlySet<string> = new Set(['ready', 'loaded', 'result', 'rows', 'detail', 'tree-rows', 'totals', 'worth-result', 'export-rows', 'tree-contents', 'error']);

/** The channel of a request, and whether the page waits for an answer on it that can be slow (busy indicator). */
function requestChannel(m: Msg): { channel: Channel; gen: number; slow: boolean } | null {
  switch (m.type) {
    case 'query': return { channel: 'list', gen: m.gen, slow: true };
    case 'window': return { channel: 'list', gen: m.gen, slow: false };
    case 'tree-mode': case 'tree-toggle': case 'tree-expand': return { channel: 'tree', gen: m.gen, slow: true };
    case 'tree-window': return { channel: 'tree', gen: m.gen, slow: false };
    case 'detail': return { channel: 'detail', gen: m.gen, slow: false };
    case 'worth': return { channel: 'worth', gen: m.gen, slow: true };
    case 'holder-totals': return { channel: 'totals', gen: m.gen, slow: false };
    case 'tree-contents': return { channel: 'contents', gen: m.gen, slow: false };
    case 'export-rows': return { channel: 'export', gen: m.gen, slow: false };
    case 'load-begin': case 'load-end': return { channel: 'load', gen: m.gen, slow: false };
    default: return null;
  }
}
function replyChannel(m: WorkerMsg): Channel | null {
  switch (m.type) {
    case 'result': case 'rows': return 'list';
    case 'tree-rows': return 'tree';
    case 'detail': return 'detail';
    case 'totals': return 'totals';
    case 'worth-result': return 'worth';
    case 'export-rows': return 'export';
    case 'tree-contents': return 'contents';
    case 'loaded': return 'load';
    default: return null; // ready, error: always delivered
  }
}

export class ListClient {
  mode: ClientMode = 'starting';
  ready: ReadyMsg | null = null;

  private readonly clock: Clock;
  private readonly readyMs: number;
  private readonly busyMs: number;
  private readonly watchdogMs: number;
  private readonly sliceMs: number;
  private readonly makeEngine: () => EngineLike;
  private readonly createWorker: () => WorkerLike;
  private watchdog: unknown = null;
  /** A Worker of this client was ready once: losing the engine now means the page must send its rows again. */
  private wasReady = false;
  private worker: WorkerLike | null = null;
  private engine: EngineLike | null = null;
  private readyTimer: unknown = null;
  private busyTimer: unknown = null;
  private busy = false;
  /** Newest gen sent per channel. */
  private readonly newest = new Map<Channel, number>();
  /** Slow requests not answered yet, by channel (value: the gen waited for). */
  private readonly waiting = new Map<Channel, number>();
  private readonly state = new Map<string, Msg>();
  /** Messages held until `ready` (worker mode) or run by the pump (fallback). */
  private queue: Msg[] = [];
  private pumping = false;
  private current: { gen: Generator<void, WorkerMsg[], void> } | null = null;

  private readonly messageListeners: ((m: WorkerMsg) => void)[] = [];
  private readonly busyListeners: ((busy: boolean) => void)[] = [];
  private readonly modeListeners: ((mode: ClientMode) => void)[] = [];
  private readonly resetListeners: (() => void)[] = [];

  constructor(o: ClientOptions) {
    this.clock = o.clock;
    this.readyMs = o.readyTimeoutMs ?? READY_TIMEOUT_MS;
    this.busyMs = o.busyMs ?? BUSY_MS;
    this.watchdogMs = o.watchdogMs ?? QUERY_WATCHDOG_MS;
    this.sliceMs = o.sliceMs ?? SLICE_MS;
    this.makeEngine = o.makeEngine ?? (() => new ListEngine());
    this.createWorker = o.createWorker ?? defaultWorker;
    if (!this.attach()) { this.fallBack(false); return; }
    // The wait for `ready` starts when `init` is sent (see `send`), not here: the page may be busy long before it has the packs to send.
  }

  /** The status line text for the current mode, or null. */
  statusText(): string | null { return this.mode === 'fallback' ? FALLBACK_TEXT : null; }
  isBusy(): boolean { return this.busy; }

  onMessage(f: (m: WorkerMsg) => void): void { this.messageListeners.push(f); }
  onBusy(f: (busy: boolean) => void): void { this.busyListeners.push(f); }
  onMode(f: (mode: ClientMode) => void): void { this.modeListeners.push(f); }
  /** The page must send its rows again: the engine changed under them (Worker lost after it was ready). */
  onReset(f: () => void): void { this.resetListeners.push(f); }

  send(m: Msg): void {
    const rc = requestChannel(m);
    if (rc) {
      this.newest.set(rc.channel, Math.max(this.newest.get(rc.channel) ?? 0, rc.gen));
      if (rc.slow) this.wait(rc.channel, rc.gen);
    }
    if (STATE_TYPES.has(m.type)) this.state.set(stateKey(m), m);
    if (this.mode === 'fallback') { this.queue.push(m); this.schedule(); return; }
    if (m.type === 'init' && this.worker && !this.ready && this.readyTimer === null) {
      this.readyTimer = this.clock.setTimeout(() => { this.readyTimer = null; if (!this.ready) this.fallBack(false); }, this.readyMs);
    }
    if (STATE_TYPES.has(m.type) || this.ready) { this.post(m); return; }
    this.queue.push(m);
  }

  /** The Worth tab's request: answered with `worth-result` on the `worth` channel; a newer request makes the answer to an older one stale. */
  worth(m: Omit<WorthMsg, 'type'>): void { this.send({ type: 'worth', ...m }); }

  /** Stops timers and the Worker. */
  close(): void {
    if (this.readyTimer !== null) this.clock.clearTimeout(this.readyTimer);
    if (this.busyTimer !== null) this.clock.clearTimeout(this.busyTimer);
    this.readyTimer = this.busyTimer = null;
    this.disarm();
    this.worker?.terminate();
    this.worker = null;
    this.queue = [];
  }

  // ---- Worker mode
  /** Builds a Worker and listens to it (only while it is the current one); false when it cannot be built. */
  private attach(): boolean {
    let w: WorkerLike;
    try { w = this.createWorker(); } catch { return false; }
    this.worker = w;
    w.onmessage = e => { if (this.worker === w) { this.rearm(); this.fromWorker(e.data); } };
    w.onerror = () => { if (this.worker === w) this.fallBack(true); };
    w.onmessageerror = () => { if (this.worker === w) this.fallBack(true); };
    return true;
  }

  private post(m: Msg): void {
    try {
      this.worker?.postMessage(m, m.type === 'holder-chunk' ? chunkBuffers(m) : []);
    } catch {
      this.fallBack(this.wasReady);
      return;
    }
    // the watchdog runs from the moment the query would show busy; one timer covers the newest query waiting
    if (m.type === 'query' && this.watchdog === null && this.worker) this.watchdog = this.clock.setTimeout(() => this.stuck(), this.busyMs + this.watchdogMs);
  }

  /** Any message from the current Worker proves its thread alive: the watchdog counts silence only, from this message on. */
  private rearm(): void {
    if (this.watchdog === null) return;
    this.clock.clearTimeout(this.watchdog);
    this.watchdog = this.clock.setTimeout(() => this.stuck(), this.watchdogMs);
  }

  private disarm(): void {
    if (this.watchdog !== null) { this.clock.clearTimeout(this.watchdog); this.watchdog = null; }
  }

  /** The watchdog fired: the Worker is stuck in the list query it was sent. */
  private stuck(): void {
    this.watchdog = null;
    const gen = this.waiting.get('list');
    if (gen === undefined || this.mode === 'fallback' || !this.worker) return;
    const old = this.worker;
    this.worker = null;
    try { old.terminate(); } catch { /* already gone */ }
    if (this.readyTimer !== null) { this.clock.clearTimeout(this.readyTimer); this.readyTimer = null; }
    const timeout: WorkerMsg = { type: 'error', gen, code: 'pattern_timeout', text: PATTERN_TIMEOUT_TEXT };
    // A Worth request in the stopped Worker is lost with it (the queue is dropped below): its wait ends with a Worth error so the list is not busy for ever.
    const worthGen = this.waiting.get('worth');
    const lost: WorkerMsg[] = worthGen === undefined ? [] : [{ type: 'error', gen: worthGen, code: 'internal', text: 'The Worth request was lost when the Worker was reset.', of: 'worth' } as WorkerMsg];
    // held messages were for the stopped Worker's rows or for the stuck query's list: the reset sends what the page still needs
    this.queue = [];
    if (!this.attach()) { this.fallBack(true, timeout); for (const m of lost) this.deliver(m); return; }
    this.ready = null;
    for (const m of this.keptState()) this.post(m);
    this.readyTimer = this.clock.setTimeout(() => { this.readyTimer = null; if (!this.ready) this.fallBack(true); }, this.readyMs);
    this.deliver(timeout);
    for (const m of lost) this.deliver(m);
    for (const f of this.resetListeners) f();
  }

  private keptState(): Msg[] { return STATE_ORDER.flatMap(t => { const s = this.state.get(t); return s ? [s] : []; }); }

  private fromWorker(data: unknown): void {
    if (this.mode === 'fallback') return; // a late word from a Worker we gave up on
    const m = asWorkerMsg(data);
    if (!m) { this.fallBack(this.wasReady); return; }
    if (m.type === 'ready') {
      if (this.readyTimer !== null) { this.clock.clearTimeout(this.readyTimer); this.readyTimer = null; }
      this.ready = m;
      this.wasReady = true;
      const was = this.mode;
      this.mode = 'worker';
      if (was !== 'worker') this.emitMode(); // a fresh Worker after the watchdog keeps the mode
      const held = this.queue; this.queue = [];
      for (const x of held) this.post(x);
    }
    this.deliver(m);
  }

  // ---- delivery, generations, busy
  private deliver(m: WorkerMsg): void {
    if (m.type === 'ready') this.ready = m;
    if (m.type === 'ready') { for (const f of this.messageListeners) f(m); return; }
    const ch = replyChannel(m);
    if (ch) {
      const newest = this.newest.get(ch);
      if (newest !== undefined && m.gen < newest) return; // stale
      const w = this.waiting.get(ch);
      if (w !== undefined && m.gen >= w) this.unwait(ch);
    } else if (m.type === 'error') {
      // An error settles only the request it belongs to: `of: 'worth'` ends the Worth wait; any other error ends the waits of the other channels, never the Worth wait
      // (the Worth page counts its own gens, so its numbers meet the list's by chance).
      for (const [c, g] of [...this.waiting]) if ((c === 'worth') === (m.of === 'worth') && m.gen >= g) this.unwait(c);
    }
    for (const f of this.messageListeners) f(m);
  }

  private wait(ch: Channel, gen: number): void {
    this.waiting.set(ch, gen);
    if (this.busyTimer === null && !this.busy) {
      this.busyTimer = this.clock.setTimeout(() => {
        this.busyTimer = null;
        if (this.waiting.size === 0) return;
        this.busy = true;
        for (const f of this.busyListeners) f(true);
      }, this.busyMs);
    }
  }
  private unwait(ch: Channel): void {
    this.waiting.delete(ch);
    if (ch === 'list') this.disarm();
    if (this.waiting.size > 0) return;
    if (this.busyTimer !== null) { this.clock.clearTimeout(this.busyTimer); this.busyTimer = null; }
    if (this.busy) { this.busy = false; for (const f of this.busyListeners) f(false); }
  }

  // ---- fallback
  /** `first`: delivered after the mode change and before the reset (the watchdog's pattern_timeout). */
  private fallBack(workerWasReady: boolean, first?: WorkerMsg): void {
    if (this.mode === 'fallback') return;
    if (this.readyTimer !== null) { this.clock.clearTimeout(this.readyTimer); this.readyTimer = null; }
    this.disarm();
    try { this.worker?.terminate(); } catch { /* already gone */ }
    this.worker = null;
    this.mode = 'fallback';
    this.ready = null;
    // A Worth request already posted to the dead Worker is lost with it (one still held in the queue is answered by the engine): its wait ends with a Worth error.
    const worthGen = this.waiting.get('worth');
    const lostWorth = worthGen !== undefined && !this.queue.some(x => x.type === 'worth');
    this.engine = this.makeEngine();
    // State first, in the order the page sent it; held messages follow. Rows loaded into the dead Worker are lost: the page reloads them.
    this.queue = [...this.keptState(), ...this.queue.filter(x => !STATE_TYPES.has(x.type))];
    this.emitMode();
    if (first) this.deliver(first);
    if (lostWorth) this.deliver({ type: 'error', gen: worthGen, code: 'internal', text: 'The Worth request was lost when the Worker failed.', of: 'worth' } as WorkerMsg);
    if (workerWasReady) for (const f of this.resetListeners) f();
    this.schedule();
  }

  private schedule(): void {
    if (this.pumping) return;
    this.pumping = true;
    this.clock.setTimeout(() => this.step(), 0);
  }

  /** One slice: runs generator steps until about `sliceMs` have passed on the clock, then lets the page breathe. */
  private step(): void {
    this.pumping = false;
    const engine = this.engine;
    if (!engine || this.mode !== 'fallback') return;
    const t0 = this.clock.now();
    for (;;) {
      if (!this.current) {
        const m = this.next();
        if (!m) return;
        this.current = { gen: handleData(engine, m) }; // the same shell as the Worker: parseMessage, bad_message, error/internal; it never throws
      }
      const r = this.current.gen.next();
      if (r.done) {
        this.current = null;
        for (const reply of r.value) this.deliver(reply);
      }
      if (this.clock.now() - t0 >= this.sliceMs) { if (this.current || this.queue.length) this.schedule(); return; }
    }
  }

  /** The next queued message; a query or window that a newer one of the same kind has replaced is skipped. */
  private next(): Msg | null {
    for (;;) {
      const m = this.queue.shift();
      if (!m) return null;
      if ((m.type === 'query' || m.type === 'window' || m.type === 'worth') && this.queue.some(x => x.type === m.type && (x as typeof m).gen >= m.gen)) continue;
      return m;
    }
  }

  private emitMode(): void { for (const f of this.modeListeners) f(this.mode); }
}

function chunkBuffers(m: Extract<Msg, { type: 'holder-chunk' }>): Transferable[] {
  return [m.itemId, m.typeId, m.quantity, m.locationId, m.rootId, m.rootType, m.flag, m.bits, m.depth].map(a => a.buffer);
}

/** A light shape check of what the Worker sends: the type is known and a `gen` is a non-negative integer where the type has one. */
function asWorkerMsg(x: unknown): WorkerMsg | null {
  if (typeof x !== 'object' || x === null) return null;
  const o = x as { type?: unknown; gen?: unknown };
  if (typeof o.type !== 'string' || !WORKER_TYPES.has(o.type)) return null;
  if (o.type !== 'ready' && !(typeof o.gen === 'number' && Number.isInteger(o.gen) && o.gen >= 0)) return null;
  if (o.type === 'ready' && !('packIndex' in o)) return null;
  return x as WorkerMsg;
}
