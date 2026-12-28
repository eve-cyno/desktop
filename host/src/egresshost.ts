// Main's side of the plugin egress proxy; no Electron import: node-testable. The proxies run in their own process
// (egress-proc.ts): a utilityProcess in the app (plugins.ts `spawnEgressProc`), a child_process.fork stand-in in selftest-egress.
// EgressHost starts that process at the first proxy start and hands every plugin start a RemoteProxy, the loader's ProxyLike. It
// mirrors what each proxy saw (events, totals, watch counters) for the test hooks, and fails closed when the process exits:
//  - the ports die with the process, so a plugin session that still points at one gets refused connections;
//  - every pending start is refused, and `onDown` names every plugin with a proxy (plugins.ts stops them as crashed);
//  - the process comes back after RESTART_MS (1 s after the first exit, 30 s after every later one); the plugins start again on their
//    next activation; a start while it is down is refused.
// stopAll (the quit) ends the process for good: no `onDown`, no restart. Message shapes: egress-proc.ts.
import type { EgressMode, Lan, ProxyEvent, Reason } from './egress';
import type { ProxyLike } from './loader';
import { scrubProcessOutput } from './logfile';

/** The message surface Electron's UtilityProcess has (child_process.fork's ChildProcess, with `send` as `postMessage`). */
export interface ChildLike {
  postMessage(msg: unknown): void;
  on(ev: 'message', fn: (msg: unknown) => void): unknown;
  on(ev: 'exit', fn: (code: number | null) => void): unknown;
  kill(): boolean;
}
export type Timers = { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(t: unknown): void };

/** The delay before each restart of the process: the first exit, then every later one (the last entry repeats). */
export const RESTART_MS: readonly number[] = [1_000, 30_000];
/** A start the process has not answered by then is refused (and stopped there). */
export const START_MS = 10_000;
/** networkDenial answers null if the process has not replied by then. */
export const ASK_MS = 1_000;
/** Open networkDenial questions per proxy; one more is answered null at once (a plugin asks them). */
export const MAX_ASKS = 32;
/** Events kept per proxy on main's side: as many as the proxy's own ring (egress.ts MAX_EVENTS; selftest-egress checks they agree). */
export const MIRROR_EVENTS = 500;
/** confirmProxy asks again every CONFIRM_PROXY_POLL_MS while the answer is stale, for up to CONFIRM_PROXY_MS in all. */
export const CONFIRM_PROXY_MS = 2_000;
export const CONFIRM_PROXY_POLL_MS = 25;

/**
 * The session proxy check of plugins.ts configureEgress: resolves once `resolve()` (session.resolveProxy for one URL) answers exactly
 * `want`, else rejects, and the caller then creates no view (fail closed). session.setProxy resolves before the network service's
 * resolver has the new config, so for a moment (seconds under CPU load) the answer can still be the old one: DIRECT (a fresh partition)
 * or `previous` (what the session answered before setProxy: a restarted plugin's persistent partition still has its last proxy). Only
 * those are asked again; any other answer is a wrong proxy and rejects at once. At the bound the last stale answer rejects. A throwing
 * resolve rejects with its error.
 */
export async function confirmProxy(resolve: () => Promise<string>, want: string, sleep: (ms: number) => Promise<void>,
  opts: { what: string; previous?: string; now?: () => number; pollMs?: number; timeoutMs?: number }): Promise<void> {
  const { what, previous, now = Date.now, pollMs = CONFIRM_PROXY_POLL_MS, timeoutMs = CONFIRM_PROXY_MS } = opts;
  const end = now() + timeoutMs;
  for (;;) {
    const got = await resolve();
    if (got === want) return;
    const stale = got === 'DIRECT' || (previous !== undefined && got === previous);
    if (!stale || now() >= end) throw new Error(`${what} proxy is "${got}", expected "${want}"`);
    await sleep(pollMs);
  }
}

type Counts = { denied: number; allowed: number };
type Asked = { p: RemoteProxy; end(reason: Reason | null): void };
type Io = { start(p: RemoteProxy): void; stop(p: RemoteProxy): void; watch(p: RemoteProxy, prefix: string): void };

const nodeTimers: Timers = {
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimeout: t => clearTimeout(t as NodeJS.Timeout),
};

/** One plugin start's proxy, as main sees it: the loader's ProxyLike plus the counters the test hooks read. */
export class RemoteProxy implements ProxyLike {
  /** Bounded to MIRROR_EVENTS (oldest dropped); use denied()/tunnelled() for totals. */
  readonly events: ProxyEvent[] = [];
  /** The listening port once started (0 before). */
  port = 0;
  /** EgressHost's number for this start (0 before the start message went out). */
  n = 0;
  private nDenied = 0;
  private nTunnelled = 0;
  private watched = new Map<string, Counts>();
  private reasons = new Map<Reason, number>(); // refused requests by reason, for the log line in end()
  private phase: 'new' | 'starting' | 'up' | 'gone' = 'new';
  private pending: { resolve(port: number): void; reject(e: Error): void } | undefined;
  private timer: unknown;

  constructor(readonly id: string, private io: Io, private timers: Timers) {}

  start(): Promise<number> {
    if (this.phase !== 'new') return Promise.reject(new Error('egress proxy already started'));
    this.phase = 'starting';
    const p = new Promise<number>((resolve, reject) => { this.pending = { resolve, reject }; });
    this.io.start(this); // posts the start (or ends this proxy at once)
    return p;
  }

  /** Stops the proxy in the process. Idempotent; a proxy the process never had, or one whose process died, sends nothing. */
  stop(): void { if (this.phase !== 'gone') this.io.stop(this); }

  watch(prefix: string): void {
    const k = prefix.toLowerCase();
    if (this.watched.has(k)) return;
    this.watched.set(k, { denied: 0, allowed: 0 });
    if (this.phase === 'starting' || this.phase === 'up') this.io.watch(this, k);
  }

  denied(): number { return this.nDenied; }
  tunnelled(): number { return this.nTunnelled; }
  watchedCount(prefix: string): Counts { return { ...(this.watched.get(prefix.toLowerCase()) ?? { denied: 0, allowed: 0 }) }; }
  /** The watch prefixes registered so far (lower case). */
  prefixes(): string[] { return [...this.watched.keys()]; }

  // ---- driven by EgressHost ----
  /** @internal The start message is out: refused after START_MS unless the process answers. */
  sent(n: number, onTimeout: () => void): void { this.n = n; this.timer = this.timers.setTimeout(onTimeout, START_MS); }
  /** @internal The start is out and not answered yet: the only time a 'started' or 'failed' counts. */
  get starting(): boolean { return this.phase === 'starting'; }
  /** @internal */
  get running(): boolean { return this.phase === 'up'; }
  /** @internal */
  up(port: number): void {
    if (this.phase !== 'starting') return;
    this.phase = 'up';
    this.port = port;
    this.clearTimer();
    this.pending?.resolve(port);
    this.pending = undefined;
  }
  /** @internal The proxy is over (stopped, failed or its process died): a pending start is refused. */
  end(why: string): void {
    this.phase = 'gone';
    this.clearTimer();
    this.pending?.reject(new Error(why));
    this.pending = undefined;
    // Counts only: what a plugin asked for never goes to the log.
    if (this.reasons.size) console.log('EGRESS_DENIED', this.id, [...this.reasons].map(([r, c]) => `${r}=${c}`).join(' '));
    this.reasons.clear();
  }
  /** @internal One event as the proxy recorded it, with the watch counters it changed. */
  record(ev: ProxyEvent, watched: Record<string, Counts> | undefined): void {
    if (ev.allowed) this.nTunnelled++; else this.nDenied++;
    if (!ev.allowed && ev.reason) this.reasons.set(ev.reason, (this.reasons.get(ev.reason) ?? 0) + 1);
    this.events.push(ev);
    if (this.events.length > MIRROR_EVENTS) this.events.shift();
    for (const [k, c] of Object.entries(watched ?? {})) if (this.watched.has(k)) this.watched.set(k, c);
  }
  private clearTimer(): void { if (this.timer !== undefined) { this.timers.clearTimeout(this.timer); this.timer = undefined; } }
}

/**
 * Calls `fn` with each line `stream` writes. For a helper process's stdout and stderr. A line over 4 KiB is cut: `fn` gets its first
 * 4 KiB up to the last space or tab, then " <truncated>", and the rest of that line is dropped, so a token is never split across two
 * calls (a scrub reads whole tokens only: half a host name or address would pass).
 */
const CUT_MARK = '<truncated>';
export function forwardLines(stream: NodeJS.ReadableStream | null, fn: (line: string) => void): void {
  if (!stream) return;
  const MAX = 4096;
  let buf = '';
  let dropping = false; // inside the rest of a cut line, up to its newline
  const emit = (l: string) => { if (l) { try { fn(l); } catch { /* a console that fails never stops the stream */ } } };
  const cut = (l: string) => {
    if (l.length <= MAX) return l;
    const head = l.slice(0, MAX), at = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\t'));
    return (at > 0 ? head.slice(0, at) + ' ' : '') + CUT_MARK;
  };
  stream.setEncoding('utf8');
  stream.on('data', (d: string | Buffer) => {
    buf += String(d);
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (dropping) dropping = false; else emit(cut(line));
    }
    if (buf.length > MAX) { if (!dropping) emit(cut(buf)); dropping = true; buf = ''; }
  });
  stream.on('end', () => { if (!dropping) emit(cut(buf)); buf = ''; dropping = false; });
  stream.on('error', () => {});
}

/** What spawnEgressProc (plugins.ts) wires on Electron's UtilityProcess: its stdout, stderr and 'error' (typed here, so node-testable). */
export interface ProcOutputs {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  on(ev: 'error', fn: (type: string, location: string, report: string) => void): unknown;
}
// Our own line (egress.ts): EGRESS_PROXY_ERROR, then errorTag's words (a class name, Node's code, the syscall: no target in any of
// them, egress.ts checks each shape), or "non-error". It stays as it is: the errno rule would take the syscall after the code
// ("ECONNREFUSED connect") for a target.
const OWN_LINE = /^EGRESS_PROXY_ERROR (?:non-error|[A-Za-z][A-Za-z0-9]{0,39}(?: [A-Z][A-Z0-9_]{0,59})?(?: [a-z][A-Za-z0-9]{0,29})?)$/;
// A cut line (forwardLines) is scrubbed without its mark, which is put back: a quoted URL the cut left without its closing quote goes up
// to the cut, and the mark stays.
const egressLine = (l: string, home?: (s: string) => string): string => OWN_LINE.test(l) ? l
  : l.endsWith(' ' + CUT_MARK) ? scrubProcessOutput(l.slice(0, -CUT_MARK.length - 1), home) + ' ' + CUT_MARK : scrubProcessOutput(l, home);
/**
 * Sends the process's output lines to this console (and the log file), each scrubbed (logfile.ts `scrubProcessOutput`: a dump's
 * continuation lines can name a plugin's target as well as a warning's first line), and listens to its 'error'. The home directory goes
 * first (`home`, by default logfile.ts's: the scrubber of the LogFile teeConsole took, else the OS user's): a pass that cuts a path at a
 * space must not leave the rest of the user name behind.
 */
export function wireEgressProc(p: ProcOutputs, home?: (s: string) => string): void {
  forwardLines(p.stdout, l => console.log('[egress]', egressLine(l, home)));
  forwardLines(p.stderr, l => console.error('[egress]', egressLine(l, home)));
  // A fatal V8 error in the child. An 'error' nobody listens to throws in main (an uncaught exception there); the 'exit' that always follows
  // is the crash EgressHost handles. The diagnostic report is not logged (large, and it lists the environment).
  p.on('error', (type, location) => console.error('EGRESS_PROC_FATAL', String(type), String(location).slice(0, 300)));
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const REASONS: Record<Reason, true> = { not_declared: true, not_granted: true, blocked_private_address: true, app_listener: true, public_http: true, unresolvable: true, busy: true };
const reasonOf = (v: unknown): Reason | undefined => typeof v === 'string' && Object.hasOwn(REASONS, v) ? v as Reason : undefined;
// A ProxyEvent from the process, or undefined. The target is plugin-chosen text (the proxy already bounds it); it is kept as text only.
function eventOf(v: unknown): ProxyEvent | undefined {
  const e = v as Partial<ProxyEvent> | null;
  if (!e || typeof e !== 'object' || (e.kind !== 'connect' && e.kind !== 'http') || typeof e.target !== 'string' || typeof e.allowed !== 'boolean') return undefined;
  const reason = reasonOf(e.reason);
  return { kind: e.kind, target: e.target.slice(0, 600), allowed: e.allowed, ...(reason ? { reason } : {}) };
}
function watchedOf(v: unknown): Record<string, Counts> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const out: Record<string, Counts> = {};
  for (const [k, c] of Object.entries(v as Record<string, Partial<Counts>>)) if (c && count(c.denied) && count(c.allowed)) out[k] = { denied: c.denied, allowed: c.allowed };
  return out;
}

export class EgressHost {
  private child: ChildLike | undefined;
  private down = false;    // the process exited; its restart is pending
  private stopped = false; // stopAll: for good
  private exits = 0;
  private restart: unknown;
  private seq = 0;
  private live = new Map<number, RemoteProxy>(); // every proxy the current process was asked to start and was not told to stop
  private asked = new Map<number, Asked>(); // open networkDenial questions, by q
  private askSeq = 0;
  private reserved: number[] | undefined;
  private eventFns: ((id: string, ev: ProxyEvent) => void)[] = [];
  private downFns: ((ids: string[]) => void)[] = [];

  constructor(private spawn: () => ChildLike, private timers: Timers = nodeTimers) {}

  /** A proxy for one start of plugin `id`: `allow` holds the granted `network` origins, `lan` is its localNetwork state. Nothing is sent before
   *  its `start()`. */
  proxyFor(id: string, mode: EgressMode, allow: string[], lan: Lan = 'none'): RemoteProxy {
    const origins = [...allow];
    return new RemoteProxy(id, {
      start: p => this.begin(p, mode, origins, lan),
      stop: p => this.finish(p, 'egress proxy stopped', true),
      watch: (p, prefix) => { if (this.live.get(p.n) === p) this.post({ op: 'watch', id: p.id, n: p.n, prefix }); },
    }, this.timers);
  }

  /**
   * The ports of the app's own listeners outside the egress process (cynod's sign-in callback, debug ports): no plugin reaches them on this
   * computer, whatever its grants. Replaces the list given before; every process gets it before its first start. The proxies' own ports need
   * no entry.
   */
  reserve(ports: number[]): void {
    this.reserved = [...ports];
    this.post({ op: 'reserve', ports: this.reserved });
  }

  /** Why the last request of plugin `id` to `origin` was refused; null if it was not, or if nobody can say (no proxy, no reply in ASK_MS). */
  networkDenial(id: string, origin: string): Promise<Reason | null> {
    const p = [...this.live.values()].reverse().find(x => x.id === id && x.running);
    if (!p || [...this.asked.values()].filter(a => a.p === p).length >= MAX_ASKS) return Promise.resolve(null);
    const q = ++this.askSeq;
    return new Promise(resolve => {
      const timer = this.timers.setTimeout(() => this.asked.get(q)?.end(null), ASK_MS);
      this.asked.set(q, { p, end: reason => { this.asked.delete(q); this.timers.clearTimeout(timer); resolve(reason); } });
      if (!this.post({ op: 'ask', id, n: p.n, q, origin })) this.asked.get(q)?.end(null);
    });
  }

  /** Every event of every proxy, with main's plugin id (never the process's). */
  onEvent(fn: (id: string, ev: ProxyEvent) => void): void { this.eventFns.push(fn); }

  /** The process exited: `ids` are the plugins that had a proxy in it (started or starting). Not told after stopAll. */
  onDown(fn: (ids: string[]) => void): void { this.downFns.push(fn); }

  /** Ends the process for good (the quit): every proxy is over, pending starts are refused, nothing restarts. */
  stopAll(): void {
    this.stopped = true;
    if (this.restart !== undefined) { this.timers.clearTimeout(this.restart); this.restart = undefined; }
    const c = this.child;
    this.child = undefined; // its exit is not a crash
    this.endAll('egress process stopped');
    try { c?.kill(); } catch { /* already gone */ }
  }

  // ---- internals ---------------------------------------------------------------------------------------------------

  private begin(p: RemoteProxy, mode: EgressMode, allow: string[], lan: Lan): void {
    if (mode !== 'allow' && mode !== 'deny') { p.end('no egress proxy for this mode'); return; }
    if (this.stopped || this.down) { p.end('egress process is not running'); return; }
    if (!this.child) this.launch();
    if (!this.child) { p.end('egress process could not start'); return; }
    const n = ++this.seq;
    this.live.set(n, p);
    p.sent(n, () => this.finish(p, 'egress proxy did not start in time', true));
    if (!this.post({ op: 'start', id: p.id, n, mode, allow, lan })) { this.finish(p, 'egress process is not reachable', false); return; }
    for (const prefix of p.prefixes()) this.post({ op: 'watch', id: p.id, n, prefix });
  }

  // Ends one proxy; `tell`: the process may still hold it, so it is told to stop it.
  private finish(p: RemoteProxy, why: string, tell: boolean): void {
    if (this.live.get(p.n) === p) {
      this.live.delete(p.n);
      if (tell) this.post({ op: 'stop', id: p.id, n: p.n });
    }
    this.over(p, why);
  }

  private endAll(why: string): string[] {
    const ids = [...new Set([...this.live.values()].map(p => p.id))];
    const all = [...this.live.values()];
    this.live.clear();
    for (const p of all) this.over(p, why);
    return ids;
  }

  private over(p: RemoteProxy, why: string): void {
    for (const a of [...this.asked.values()]) if (a.p === p) a.end(null);
    p.end(why);
  }

  private post(m: object): boolean {
    const c = this.child;
    if (!c) return false;
    try { c.postMessage(m); return true; } catch { return false; }
  }

  private launch(): void {
    let c: ChildLike;
    try { c = this.spawn(); }
    catch (e) { console.error('EGRESS_PROC_START_FAILED', String((e as { code?: unknown })?.code ?? 'error')); this.exited(null); return; }
    this.child = c;
    c.on('message', m => { if (this.child === c) this.receive(m); });
    c.on('exit', code => { if (this.child === c) this.exited(code); });
    if (this.reserved) this.post({ op: 'reserve', ports: this.reserved });
  }

  private exited(code: number | null): void {
    this.child = undefined;
    this.down = true;
    const ids = this.endAll('egress process exited');
    console.error('EGRESS_PROC_EXIT', String(code), `plugins=${ids.length}`);
    for (const fn of [...this.downFns]) { try { fn(ids); } catch { /* a listener never stops the restart */ } }
    const delay = RESTART_MS[Math.min(this.exits, RESTART_MS.length - 1)];
    this.exits++;
    this.restart = this.timers.setTimeout(() => {
      this.restart = undefined;
      if (this.stopped) return;
      this.down = false;
      this.launch();
    }, delay);
  }

  private receive(m: unknown): void {
    if (!m || typeof m !== 'object') return;
    const msg = m as Record<string, unknown>;
    const p = typeof msg.n === 'number' ? this.live.get(msg.n) : undefined;
    if (!p) return; // stopped, timed out, or never ours
    switch (msg.op) {
      // 'started' and 'failed' answer a pending start only. For a running proxy (which the process still holds) either is ignored: ending it
      // here would drop it from `live` without telling the process, so its stop would never be sent and a crash would not name its plugin.
      case 'started': {
        if (!p.starting) break;
        const port = msg.port;
        if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536) p.up(port);
        else this.finish(p, 'egress proxy reported no port', true);
        break;
      }
      case 'failed': if (p.starting) this.finish(p, 'egress proxy could not start', false); break;
      case 'reply': {
        const a = typeof msg.q === 'number' ? this.asked.get(msg.q) : undefined;
        if (a?.p === p) a.end(reasonOf(msg.reason) ?? null);
        break;
      }
      case 'event': {
        const ev = eventOf(msg.ev);
        if (!ev) break;
        p.record(ev, watchedOf(msg.watched));
        for (const fn of [...this.eventFns]) { try { fn(p.id, ev); } catch { /* a listener never stops the others */ } }
        break;
      }
    }
  }
}
