// The fitting engine's supervisor: one `cynod engine` child process for all plugins, started on the first
// call, stopped when idle, restarted after a crash with a back-off. No Electron import; the selftests drive it with a scripted child and a fake
// clock (selftest-fitengine.ts) and with the real binary (selftest-fitproc.ts).
//  - Protocol: one JSON object per line on stdio. The engine writes `engine.ready` (or `engine.failed`) first; requests go out only after it.
//    Ids count from 1 in each process. A call that times out or whose plugin is forgotten gets `$/cancel`; its late reply is dropped. A line
//    over FIT_MAX_LINE, a non-JSON line or a line of an unknown shape is a protocol fault: the engine is killed and that counts as a crash. A request
//    whose params pass FIT_MAX_REQUEST_PARAMS is refused `too_large` and never written (the engine reads lines up to 4 MiB).
//  - States: stopped, starting, ready, stopping, backoff, failed, closed.
//  - Idle stop with a hold: FIT_IDLE_MS after the last plugin call the supervisor asks the engine `jobsHeld`. A job that is
//    queued or running, or that ended with unread results within its retention, keeps the engine; an explicit 0 with no plugin call in flight stops it.
//    The host's own calls (`internal`: `jobsHeld`, `jobDrop`) never count as in flight, never start the engine and never arm or clear the idle timer.
//  - Every pending call settles exactly once (reply, error, timeout, crash, forget, stopAll) and its timer is cleared when it does.
//  - A process the host kills is detached at once: its later output and exit are ignored, so a child that never exits cannot wedge the states.
//  - Errors: what the engine reported is a FitEngineError (the bridge maps it through its closed table); host conditions are coded errors with
//    the fixed texts.
import { spawn as spawnChild } from 'node:child_process';
import fs from 'node:fs';
import { coded } from './errors';
import type { ApiErrorCode } from './errors';

export const ENGINE_PROTOCOL = 1;
// The 19 plugin methods (API 1.16.0 adds the seven before `implantSets`; 1.20.0 adds `implantSets`; 1.21.0 adds `implantBonuses`). `jobsHeld` and `jobDrop` are the host's own calls: never in this list, never in the preload.
export const FIT_METHODS = ['info', 'parse', 'render', 'hash', 'searchItems', 'itemInfo', 'evaluate', 'validate', 'fromEsi', 'toEsi',
  'requiredSkills', 'canUse', 'solve', 'jobStart', 'jobStatus', 'jobPage', 'jobCancel', 'implantSets', 'implantBonuses'] as const;
export type FitMethod = (typeof FIT_METHODS)[number];
/** The job calls: `forget` leaves them to finish (page lifetime). */
const JOB_CALLS: ReadonlySet<string> = new Set<FitMethod>(['jobStart', 'jobStatus', 'jobPage', 'jobCancel']);

// Estimates, not yet measured.
export const FIT_START_MS = 15_000;
export const FIT_IDLE_MS = 300_000;
export const FIT_STOP_KILL_MS = 2_000;
export const FIT_QUIT_MS = 1_000;
export const FIT_CALL_MS = 30_000;
export const FIT_MEM_CAP_MB = 1024;
export const FIT_RSS_POLL_MS = 5_000;
export const FIT_RESTART_MS: readonly number[] = [0, 1_000, 5_000, 30_000];
export const FIT_GIVE_UP = 5;
export const FIT_GIVE_UP_WINDOW_MS = 600_000;
export const FIT_MAX_LINE = 4 * 1024 * 1024 + 64 * 1024;
/**
 * The largest params a request line may carry, in UTF-8 bytes of their JSON: a little under the 4 MiB line the engine reads
 * (cynod `rpc.MaxLineBytes`), so the request head (`{"id":N,"method":"..."` and the closing brace) always fits. A call over it is refused `too_large`
 * before it is written: the engine is shared by every plugin, and a line it cannot read must never reach it.
 */
export const FIT_MAX_REQUEST_PARAMS = 4 * 1024 * 1024 - 64 * 1024;
/** The hold check: `jobsHeld` gets this long; after FIT_HELD_FAILS failed checks in a row the engine is taken as broken and stopped. */
export const FIT_HELD_MS = 5_000;
export const FIT_HELD_FAILS = 3;
/** `fit.info` asks a ready engine for its solver figures (`evalMs` moves); with no answer in this time the host answers from the last known ones. */
export const FIT_INFO_MS = 2_000;
/** The idle timer re-arms at least this far ahead of a hold whose expiry the engine reports as passed already (a clock step, a late sweep). */
const FIT_HELD_MIN_MS = 1_000;

/** What `engine.ready` and every result's `engine` field carry. */
export interface FitEngineMeta { version: string; sdeVersion: string; hashVersion: number }
/** The solver figures (API 1.16.0): the running mean of one evaluation, the pool size, the evaluations per solve and the job cap. */
export interface FitSolverFigures { evalMs: number; workers: number; evaluationsPerSolve: { refit: number; downgrade: number; convert: number }; maxJobMs: number }
/**
 * `fit.info()`: the meta at the top level, `engine` again (every result carries it), the state and the solver figures. The figures are absent
 * only for an engine whose `engine.ready` carried none (they are additive fields of protocol 1).
 */
export type FitInfo = FitEngineMeta & { state: 'ready' | 'starting'; engine: FitEngineMeta } & Partial<FitSolverFigures>;

/** The engine's own methods for the host: they only read or change the job table. */
export type FitInternalMethod = 'jobsHeld' | 'jobDrop';

export interface FitEngineLike {
  call(method: FitMethod, params: unknown, opts: { pluginId: string; timeoutMs: number }): Promise<unknown>;
  /**
   * The number of the engine process that is alive and answers calls (`starting` or `ready`), or undefined while there is none (stopped, backing off, failed,
   * stopping, closed). It never repeats within the app's life. A job id belongs to the generation that started it; any other generation is a lost job.
   * Absent (a test double): the host treats the engine as one process that never dies.
   */
  generation?(): number | undefined;
  /**
   * An internal call (`jobsHeld`, `jobDrop`): outside the plugin caps, the idle count and the request semaphore. It never starts the engine; with no process it
   * rejects `unavailable`. Absent (a test double): the host skips the drops.
   */
  internal?(method: FitInternalMethod, params: unknown, opts: { timeoutMs: number }): Promise<unknown>;
  /** Hears every `jobsHeld` answer (the idle hold's and any other): `FitJobs.noteHeld` keeps the last status of each job from it. Absent: nothing is fed. */
  onJobsHeld?(fn: (resp: unknown) => void): void;
  info(pluginId: string): Promise<FitInfo>;
  forget(pluginId: string): void;
  stopAll(): Promise<void>;
}

/** An error the engine itself reported (`{"id":N,"error":{"code","message"}}`): the bridge maps it through its closed table (fitmethods.ts). */
export class FitEngineError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/** The child process as the supervisor sees it (a thin wrapper over child_process in `realDeps`, a script in the selftest). */
export interface EngineChild {
  readonly pid: number | undefined;
  /** Writes one request line (the supervisor adds the newline). */
  write(line: string): void;
  /** Closes stdin: the engine's signal to finish and exit 0. */
  endStdin(): void;
  /** Kills the process (SIGKILL / TerminateProcess). Must end in `onExit`. */
  kill(): void;
  /** Raw stdout chunks (UTF-8 text, any split). */
  onStdout(fn: (chunk: string) => void): void;
  /** Complete stderr lines. */
  onStderr(fn: (line: string) => void): void;
  /** Exit code (null when killed by a signal). */
  onExit(fn: (code: number | null) => void): void;
}

export interface FitEngineDeps {
  /** `args` = ['engine', '--mem-cap-mb=1024']; `env` = { EVECYNO_ENGINE: '1' } (plus SystemRoot on Windows), nothing else from the host: the child holds only EVECYNO_ENGINE on Linux and macOS, and 12 variables on Windows (measured: SystemRoot, EVECYNO_ENGINE and 10 that libuv adds to start a process there). */
  spawn(args: string[], env: Record<string, string>): EngineChild;
  /** Only `setTimeout` and `clearTimeout` are used (periodic work reschedules itself), so a fake clock needs nothing else. */
  timers: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(t: unknown): void };
  now(): number;
  /** Resident set size of a process in bytes; null when unknown (not Linux). Absent: no backstop. */
  rss?(pid: number): number | null;
  /** The app log; the supervisor passes `engine: <stderr line>`. */
  log(line: string): void;
}

// Fixed texts: the only words a plugin sees of a host-side condition.
const MSG_STOPPED = 'the fitting engine stopped; the next call starts it again';
const MSG_RESTARTING = 'the fitting engine is restarting';
const MSG_FAILED = 'the fitting engine is not available; restart EVE-Cyno';
const MSG_TIMEOUT = 'fit: timed out';
const MSG_TOO_LARGE = 'params: the request is larger than the fitting engine takes';
const fail = (code: ApiErrorCode, message: string): Error & { code: ApiErrorCode } => coded(code, message) as Error & { code: ApiErrorCode };

const MIB = 1024 * 1024;
/** Layer 2 of the memory cap: the host kills an engine whose resident set passes 1.25 x the engine's own cap. */
export const FIT_RSS_LIMIT_BYTES = Math.floor(1.25 * FIT_MEM_CAP_MB * MIB);
/** The longest timer Node keeps exact; a longer call timeout is clamped to it. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** A stderr line longer than this is cut before it reaches the app log. */
const STDERR_MAX_LINE = 1_000;

type EngineState = 'stopped' | 'starting' | 'ready' | 'stopping' | 'backoff' | 'failed' | 'closed';
type Timer = unknown;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
/** The solver figures of an `engine.ready` or an `info` answer, all four checked; undefined when one is missing or not a positive number. */
function solverOf(v: unknown): FitSolverFigures | undefined {
  if (!isObj(v) || !positive(v.evalMs) || !positive(v.workers) || !Number.isSafeInteger(v.workers) || !positive(v.maxJobMs)) return undefined;
  const e = v.evaluationsPerSolve;
  if (!isObj(e) || !positive(e.refit) || !positive(e.downgrade) || !positive(e.convert)) return undefined;
  return { evalMs: v.evalMs, workers: v.workers, evaluationsPerSolve: { refit: e.refit, downgrade: e.downgrade, convert: e.convert }, maxJobMs: v.maxJobMs };
}

/**
 * A call, an `info` that waits for the handshake, or a host's own request (`internal`: sent only to a ready process, never queued, outside the idle count).
 * `id` is 0 until the request is written to `proc`.
 */
interface Pending {
  kind: 'call' | 'info' | 'internal';
  pluginId: string;
  method: string;
  paramsJson: string | undefined;
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: Timer;
  proc: Proc | undefined;
  id: number;
  done: boolean;
}

/** The params as the request line carries them: their JSON (undefined: none), or the refusal (`bad_params` not JSON, `too_large` over FIT_MAX_REQUEST_PARAMS). */
function paramsJsonOf(params: unknown): { json: string | undefined } | { error: Error } {
  let json: string | undefined;
  try { json = params === undefined ? undefined : JSON.stringify(params); } catch { return { error: fail('bad_params', 'params: not JSON') }; }
  // JSON.stringify escapes what is not valid UTF-8 (a lone surrogate) and every C0 control, so the bytes written are the UTF-8 bytes of this string.
  // One UTF-16 unit is at most 3 UTF-8 bytes and at least 1: the exact count is needed only between those bounds.
  if (json !== undefined && json.length * 3 > FIT_MAX_REQUEST_PARAMS && (json.length > FIT_MAX_REQUEST_PARAMS || Buffer.byteLength(json, 'utf8') > FIT_MAX_REQUEST_PARAMS)) {
    return { error: fail('too_large', MSG_TOO_LARGE) };
  }
  return { json };
}

/** One engine process and what belongs to it alone. */
interface Proc {
  child: EngineChild;
  /** Counts the processes this app spawned, from 1 (`FitEngine.generation`). */
  gen: number;
  nextId: number;
  inflight: Map<number, Pending>;
  /** The unfinished line: its parts and their UTF-8 size. */
  parts: string[];
  partBytes: number;
  startTimer: Timer;
  rssTimer: Timer;
  killTimer: Timer;
  /** Hold checks in a row that timed out or got no valid answer. */
  heldFails: number;
  /** Ids of `jobStart` requests that timed out host-side after they were written: a late result may still carry a job nobody knows (`onLine` drops it). */
  lateStarts: Set<number>;
}

/** A hold check in flight: the process asked and the count of plugin calls sent when it went out (a call since then decides the timer instead). */
interface HoldCheck { p: Proc; activity: number }

export class FitEngine implements FitEngineLike {
  private state: EngineState = 'stopped';
  /** The process the state machine follows; undefined in stopped, backoff and failed. */
  private proc: Proc | undefined;
  /** From the last `engine.ready`; kept across stops and crashes (info answers from it). */
  private meta: FitEngineMeta | undefined;
  /** The solver figures from the last `engine.ready` or forwarded `info`; kept across stops and crashes like `meta`. */
  private solver: FitSolverFigures | undefined;
  /** Calls and infos that wait for a process to become ready (starting, or stopping until the old process is gone). */
  private waiting: Pending[] = [];
  /** Times of the crash exits inside the give-up window (idle stops are not crashes). */
  private exits: number[] = [];
  /** In `failed`: when the state becomes `stopped` again (Infinity: sticky until the app restarts). */
  private failedUntil = 0;
  private idleTimer: Timer;
  private backoffTimer: Timer;
  private quitTimer: Timer;
  private quitDone: (() => void) | undefined;
  private closing: Promise<void> | undefined;
  private spawned = 0;
  /** Counts the plugin calls written to a process; a hold check compares it to tell whether a call came while it was out. */
  private activity = 0;
  private hold: HoldCheck | undefined;
  private heldFns: ((resp: unknown) => void)[] = [];

  constructor(private readonly deps: FitEngineDeps) {}

  generation(): number | undefined {
    return this.proc && (this.state === 'starting' || this.state === 'ready') ? this.proc.gen : undefined;
  }

  /** The host's own call (`jobsHeld`, `jobDrop`): to a ready process only (otherwise `unavailable`, and nothing starts), outside the idle count. */
  internal(method: FitInternalMethod, params: unknown, opts: { timeoutMs: number }): Promise<unknown> {
    if (method !== 'jobsHeld' && method !== 'jobDrop') return Promise.reject(fail('bad_params', 'method: not an internal engine method'));
    const p = this.proc;
    if (this.state !== 'ready' || !p) return Promise.reject(fail('unavailable', MSG_STOPPED));
    return this.sendInternal(p, method, params, opts.timeoutMs);
  }

  onJobsHeld(fn: (resp: unknown) => void): void { this.heldFns.push(fn); }

  call(method: FitMethod, params: unknown, opts: { pluginId: string; timeoutMs: number }): Promise<unknown> {
    const refused = this.refusal();
    if (refused) return Promise.reject(refused);
    if (!(FIT_METHODS as readonly string[]).includes(method)) return Promise.reject(fail('bad_params', 'method: not a fitting engine method'));
    const pj = paramsJsonOf(params);
    if ('error' in pj) return Promise.reject(pj.error);
    const paramsJson = pj.json;
    const ms = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? Math.min(opts.timeoutMs, MAX_TIMER_MS) : FIT_CALL_MS;
    return new Promise<unknown>((resolve, reject) => {
      const pd: Pending = { kind: 'call', pluginId: opts.pluginId, method, paramsJson, resolve, reject, timer: undefined, proc: undefined, id: 0, done: false };
      // The time counts from dispatch, the wait for a start included.
      pd.timer = this.deps.timers.setTimeout(() => this.onCallTimeout(pd), ms);
      if (this.state === 'ready' && this.proc) this.send(this.proc, pd);
      else this.enqueue(pd);
    });
  }

  info(pluginId: string): Promise<FitInfo> {
    const refused = this.refusal();
    if (refused) return Promise.reject(refused);
    // A ready engine is asked for its solver figures (`evalMs` is a running mean). It is the host's own call: outside the idle count and the
    // plugin caps. The engine serves `info` under its request semaphore, so a busy engine may not answer in FIT_INFO_MS: then the last known figures.
    const p = this.proc;
    if (this.state === 'ready' && p && this.meta) {
      return this.sendInternal(p, 'info', undefined, FIT_INFO_MS).then(resp => {
        const figures = solverOf(resp);
        if (figures) this.solver = figures;
        return this.lastInfo();
      }, () => this.lastInfo());
    }
    // Known meta (stopped, starting, stopping): answered without a process and without touching the idle timer.
    if (this.meta) return Promise.resolve(this.infoOf(this.state === 'starting' ? 'starting' : 'ready'));
    // No meta yet (stopped or starting): the answer waits for the handshake, which the start timeout bounds.
    return new Promise<FitInfo>((resolve, reject) => {
      this.enqueue({ kind: 'info', pluginId, method: 'info', paramsJson: undefined, resolve: resolve as (v: unknown) => void, reject, timer: undefined, proc: undefined, id: 0, done: false });
    });
  }

  /**
   * The plugin's page stopped or reloaded: its calls go (a waiting one is never sent, an in-flight one gets `$/cancel`), except the job calls. A job outlives
   * the page, so a `jobStart`, `jobStatus`, `jobPage` or `jobCancel` runs to its end and `FitJobs` records the reply; a cancelled
   * `jobStart` would leave the job made or not made without the host knowing which.
   */
  forget(pluginId: string): void {
    const goes = (pd: Pending): boolean => pd.pluginId === pluginId && pd.kind !== 'internal' && !JOB_CALLS.has(pd.method);
    for (const pd of this.waiting.filter(goes)) this.finish(pd, fail('unavailable', MSG_STOPPED));
    const p = this.proc;
    if (!p) return;
    for (const pd of [...p.inflight.values()].filter(goes)) {
      this.cancel(p, pd.id);
      this.finish(pd, fail('unavailable', MSG_STOPPED));
    }
  }

  stopAll(): Promise<void> {
    if (this.closing) return this.closing;
    const prev = this.state;
    this.state = 'closed';
    this.idleTimer = this.clear(this.idleTimer);
    this.backoffTimer = this.clear(this.backoffTimer);
    this.failWaiting(MSG_STOPPED);
    const p = this.proc;
    if (!p) { this.closing = Promise.resolve(); return this.closing; }
    p.startTimer = this.clear(p.startTimer);
    p.rssTimer = this.clear(p.rssTimer);
    p.killTimer = this.clear(p.killTimer);
    this.failInflight(p, MSG_STOPPED);
    this.closing = new Promise<void>(resolve => { this.quitDone = resolve; });
    if (prev !== 'stopping') { try { p.child.endStdin(); } catch { /* the kill below ends it */ } }
    if (this.quitDone) {
      this.quitTimer = this.deps.timers.setTimeout(() => {
        this.quitTimer = undefined;
        this.killChild(p);
        // A child that never reports its exit does not hold the quit: one more FIT_QUIT_MS after the kill, stopAll resolves anyway.
        if (this.quitDone) this.quitTimer = this.deps.timers.setTimeout(() => { this.quitTimer = undefined; this.finishQuit(); }, FIT_QUIT_MS);
      }, FIT_QUIT_MS);
    }
    return this.closing;
  }

  /** The refusal of a call or an info in backoff, failed and closed; undefined when the call may go on. Ends a give-up whose window passed. */
  private refusal(): Error | undefined {
    if (this.state === 'failed' && this.deps.now() >= this.failedUntil) this.state = 'stopped';
    if (this.state === 'closed') return fail('unavailable', MSG_STOPPED);
    if (this.state === 'failed') return fail('unavailable', MSG_FAILED);
    if (this.state === 'backoff') return fail('unavailable', MSG_RESTARTING);
    return undefined;
  }

  private infoOf(state: FitInfo['state']): FitInfo {
    const m = this.meta!;
    const s = this.solver;
    return { version: m.version, sdeVersion: m.sdeVersion, hashVersion: m.hashVersion, state, engine: { version: m.version, sdeVersion: m.sdeVersion, hashVersion: m.hashVersion },
      ...(s ? { evalMs: s.evalMs, workers: s.workers, evaluationsPerSolve: { ...s.evaluationsPerSolve }, maxJobMs: s.maxJobMs } : {}) };
  }

  /** The info from what is known now, after a forwarded `info` settled; the engine may have been closed or have crashed meanwhile. */
  private lastInfo(): FitInfo {
    const refused = this.refusal();
    if (refused) throw refused;
    return this.infoOf(this.state === 'starting' ? 'starting' : 'ready');
  }

  /** Queues a call or an info until a process is ready; starts one from `stopped`. */
  private enqueue(pd: Pending): void {
    this.waiting.push(pd);
    if (this.state === 'stopped') this.start();
  }

  private start(): void {
    this.state = 'starting';
    const env: Record<string, string> = { EVECYNO_ENGINE: '1' };
    const systemRoot = process.platform === 'win32' ? process.env.SystemRoot : undefined;
    if (systemRoot) env.SystemRoot = systemRoot;
    let child: EngineChild;
    try {
      child = this.deps.spawn(['engine', `--mem-cap-mb=${FIT_MEM_CAP_MB}`], env);
    } catch {
      this.deps.log('fit engine: the process did not start');
      this.afterCrash();
      return;
    }
    const p: Proc = { child, gen: ++this.spawned, nextId: 1, inflight: new Map(), parts: [], partBytes: 0, startTimer: undefined, rssTimer: undefined, killTimer: undefined, heldFails: 0, lateStarts: new Set() };
    this.proc = p;
    child.onStdout(chunk => this.feed(p, chunk));
    child.onStderr(line => this.deps.log(`engine: ${line}`));
    child.onExit(code => this.onExit(p, code));
    p.startTimer = this.deps.timers.setTimeout(() => {
      p.startTimer = undefined;
      if (this.proc !== p || this.state !== 'starting') return;
      this.deps.log('fit engine: no engine.ready in time; killed');
      this.fault(p);
    }, FIT_START_MS);
    this.armRss(p);
  }

  private send(p: Proc, pd: Pending): void {
    const id = p.nextId++;
    pd.proc = p; pd.id = id;
    p.inflight.set(id, pd);
    if (pd.kind !== 'internal') { this.idleTimer = this.clear(this.idleTimer); this.activity++; }
    const head = `{"id":${id},"method":${JSON.stringify(pd.method)}`;
    try {
      p.child.write(pd.paramsJson === undefined ? `${head}}` : `${head},"params":${pd.paramsJson}}`);
    } catch {
      this.deps.log('fit engine: a request could not be written; killed');
      this.fault(p);
    }
  }

  /** Writes a host's own request to `p` now (the caller checked that it is ready). A `jobsHeld` answer is fed to every `onJobsHeld` listener first. */
  private sendInternal(p: Proc, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const pj = paramsJsonOf(params);
    if ('error' in pj) return Promise.reject(pj.error);
    const paramsJson = pj.json;
    const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, MAX_TIMER_MS) : FIT_CALL_MS;
    const sent = new Promise<unknown>((resolve, reject) => {
      const pd: Pending = { kind: 'internal', pluginId: '', method, paramsJson, resolve, reject, timer: undefined, proc: undefined, id: 0, done: false };
      pd.timer = this.deps.timers.setTimeout(() => this.onCallTimeout(pd), ms);
      this.send(p, pd);
    });
    if (method !== 'jobsHeld') return sent;
    return sent.then(resp => {
      for (const fn of this.heldFns) { try { fn(resp); } catch { /* a listener must not stop the supervisor */ } }
      return resp;
    });
  }

  private cancel(p: Proc, id: number): void {
    try { p.child.write(`{"id":0,"method":"$/cancel","params":{"id":${id}}}`); } catch { /* the process is going away; its exit fails the rest */ }
  }

  private onCallTimeout(pd: Pending): void {
    pd.timer = undefined;
    if (pd.done) return;
    const p = pd.proc;
    if (p && this.proc === p && p.inflight.get(pd.id) === pd) {
      this.cancel(p, pd.id);
      // The cancel may come too late: the engine can have made the job already. The late result is dropped, but the job it names is dropped in the engine.
      if (pd.kind === 'call' && pd.method === 'jobStart') p.lateStarts.add(pd.id);
    }
    this.finish(pd, fail('timeout', MSG_TIMEOUT));
  }

  /**
   * Settles a pending call once: clears its timer, takes it out of the queue or the in-flight map, then arms the idle timer if no plugin call is left. A host's own
   * request never arms it.
   */
  private finish(pd: Pending, err: Error | undefined, value?: unknown): void {
    if (pd.done) return;
    pd.done = true;
    pd.timer = this.clear(pd.timer);
    if (pd.proc && pd.proc.inflight.get(pd.id) === pd) pd.proc.inflight.delete(pd.id);
    const i = this.waiting.indexOf(pd);
    if (i >= 0) this.waiting.splice(i, 1);
    if (err) pd.reject(err); else pd.resolve(value);
    if (pd.kind !== 'internal') this.maybeIdle();
  }

  /** A plugin call is written to `p` and not settled (the host's own requests do not count). */
  private busy(p: Proc): boolean {
    for (const pd of p.inflight.values()) if (pd.kind === 'call') return true;
    return false;
  }

  private failWaiting(message: string): void {
    for (const pd of this.waiting.splice(0)) this.finish(pd, fail('unavailable', message));
  }

  private failInflight(p: Proc, message: string): void {
    for (const pd of [...p.inflight.values()]) this.finish(pd, fail('unavailable', message));
  }

  /**
   * The idle timer runs only in `ready` with no plugin call in flight; a plugin call clears it, `info` and the host's own calls never touch it. (No check for
   * a hold check in flight: it was sent with no plugin call in flight, so a plugin call settling here came after it and `activity` moved; the check's own
   * `afterHold` decides what its answer means.)
   */
  private maybeIdle(): void {
    const p = this.proc;
    if (this.state !== 'ready' || !p || this.busy(p) || this.idleTimer !== undefined) return;
    this.armIdle(p, FIT_IDLE_MS);
  }

  private armIdle(p: Proc, ms: number): void {
    this.idleTimer = this.clear(this.idleTimer);
    this.idleTimer = this.deps.timers.setTimeout(() => {
      this.idleTimer = undefined;
      this.checkHold(p);
    }, ms);
  }

  /** The idle time passed: the engine is asked whether a job holds it. */
  private checkHold(p: Proc): void {
    if (this.proc !== p || this.state !== 'ready' || this.busy(p)) return;
    const hold: HoldCheck = { p, activity: this.activity };
    this.hold = hold;
    this.sendInternal(p, 'jobsHeld', undefined, FIT_HELD_MS).then(resp => this.afterHold(hold, resp), () => this.afterHold(hold, undefined));
  }

  /**
   * The answer of a hold check (undefined: a timeout, an error or no process). `held > 0`: the timer runs again, until the nearest expiry of an ended job's
   * unread results + 1 s and at most FIT_IDLE_MS (a queued or running job has no expiry); no valid answer: again in FIT_IDLE_MS, and the FIT_HELD_FAILS-th in
   * a row stops the engine as broken; an explicit 0 with no plugin call since the check went out: the idle stop. The answer was already fed to `onJobsHeld`.
   */
  private afterHold(hold: HoldCheck, resp: unknown): void {
    if (this.hold === hold) this.hold = undefined;
    const p = hold.p;
    if (this.proc !== p || this.state !== 'ready') return;
    if (hold.activity !== this.activity || this.busy(p)) { this.maybeIdle(); return; }   // a plugin call came meanwhile: its end arms the timer
    const held = isObj(resp) && typeof resp.held === 'number' && Number.isSafeInteger(resp.held) && resp.held >= 0 ? resp.held : undefined;
    if (held === undefined) {
      if (++p.heldFails >= FIT_HELD_FAILS) {
        this.deps.log(`fit engine: ${p.heldFails} hold checks in a row got no answer; stopped`);
        this.stopIdle(p);
        return;
      }
      this.armIdle(p, FIT_IDLE_MS);
      return;
    }
    p.heldFails = 0;
    if (held > 0) { this.armIdle(p, this.holdMs(resp as Obj)); return; }
    this.stopIdle(p);
  }

  /** How long a `held > 0` answer keeps the engine before the next check: FIT_IDLE_MS, or less when an ended job's unread results expire sooner. */
  private holdMs(resp: Obj): number {
    let ms = FIT_IDLE_MS;
    const now = this.deps.now();
    for (const j of Array.isArray(resp.jobs) ? resp.jobs : []) {
      // A tombstone (`expired`) is listed and never counted; an ended job with nothing unread holds nothing; a queued or running one has no expiry.
      if (!isObj(j) || j.state === 'expired' || typeof j.expiresAt !== 'number' || !Number.isFinite(j.expiresAt) || !(typeof j.unread === 'number' && j.unread > 0)) continue;
      ms = Math.min(ms, Math.max(FIT_HELD_MIN_MS, j.expiresAt + 1_000 - now));
    }
    return ms;
  }

  /** The idle stop: stdin closes (the engine's signal to exit 0), and a process still there after FIT_STOP_KILL_MS is killed. */
  private stopIdle(p: Proc): void {
    this.idleTimer = this.clear(this.idleTimer);
    this.state = 'stopping';
    try { p.child.endStdin(); } catch { /* the kill below ends it */ }
    if (this.proc !== p || this.state !== 'stopping') return;
    p.killTimer = this.deps.timers.setTimeout(() => {
      p.killTimer = undefined;
      if (this.proc !== p || this.state !== 'stopping') return;
      this.stoppedAfterIdle(p, true);
    }, FIT_STOP_KILL_MS);
  }

  /** The stopping process is gone (it exited, or the host kills it now): a host's own request still out fails, then `stopped`. */
  private stoppedAfterIdle(p: Proc, kill: boolean): void {
    this.detach(p);
    if (kill) this.killChild(p);
    this.failInflight(p, MSG_STOPPED);
    this.toStopped();
  }

  /** `stopped`; the calls that came while the old process was stopping start a new one. */
  private toStopped(): void {
    this.state = 'stopped';
    if (this.waiting.length > 0) this.start();
  }

  private armRss(p: Proc): void {
    const rss = this.deps.rss;
    const pid = p.child.pid;
    if (!rss || pid === undefined) return;
    p.rssTimer = this.deps.timers.setTimeout(() => {
      p.rssTimer = undefined;
      if (this.proc !== p || this.state === 'closed') return;
      let bytes: number | null = null;
      try { bytes = rss(pid); } catch { bytes = null; }
      if (bytes !== null && bytes > FIT_RSS_LIMIT_BYTES) {
        this.deps.log(`fit engine: resident memory ${Math.round(bytes / MIB)} MiB over the backstop; killed`);
        this.fault(p);
        return;
      }
      this.armRss(p);
    }, FIT_RSS_POLL_MS);
  }

  /** Splits stdout into lines with a size cap. Bytes are counted per chunk (UTF-8), so a long line is never joined before it is refused. */
  private feed(p: Proc, chunk: string): void {
    if (!this.follows(p)) return;
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf('\n', start);
      if (nl < 0) break;
      const seg = chunk.slice(start, nl);
      start = nl + 1;
      const bytes = p.partBytes + Buffer.byteLength(seg, 'utf8');
      const parts = p.parts;
      p.parts = []; p.partBytes = 0;
      if (bytes > FIT_MAX_LINE) { this.protocolFault(p, 'a line over the size cap'); return; }
      let line = parts.length > 0 ? parts.join('') + seg : seg;
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.onLine(p, line);
      if (!this.follows(p)) return;
    }
    if (start >= chunk.length) return;
    const rest = start === 0 ? chunk : chunk.slice(start);
    p.parts.push(rest);
    p.partBytes += Buffer.byteLength(rest, 'utf8');
    if (p.partBytes > FIT_MAX_LINE) { p.parts = []; p.partBytes = 0; this.protocolFault(p, 'a line over the size cap'); }
  }

  /** The state machine still reads this process's output (it is current and the quit has not taken it over). */
  private follows(p: Proc): boolean {
    return this.proc === p && this.state !== 'closed';
  }

  private onLine(p: Proc, line: string): void {
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { this.protocolFault(p, 'a line that is not JSON'); return; }
    if (!isObj(msg)) { this.protocolFault(p, 'a line that is not an object'); return; }
    if ('event' in msg) { this.onEvent(p, msg.event, msg.data); return; }
    // Before the handshake the engine writes nothing but events.
    if (this.state === 'starting') { this.protocolFault(p, 'a reply before engine.ready'); return; }
    if (typeof msg.id !== 'number' || !Number.isSafeInteger(msg.id)) { this.protocolFault(p, 'a line of an unknown shape'); return; }
    const pd = p.inflight.get(msg.id);
    if ('error' in msg) {
      const e = msg.error;
      if (!isObj(e) || typeof e.code !== 'string') { this.protocolFault(p, 'an error reply of an unknown shape'); return; }
      if (pd) this.finish(pd, new FitEngineError(e.code, typeof e.message === 'string' ? e.message : ''));
      else p.lateStarts.delete(msg.id);
      return;
    }
    if (!('result' in msg)) { this.protocolFault(p, 'a line of an unknown shape'); return; }
    if (pd) { this.finish(pd, undefined, msg.result); return; }
    // No waiter (a late answer after a timeout or a forget): dropped silently. A `jobStart` that timed out may have made a job all the same: drop that job.
    if (p.lateStarts.delete(msg.id) && this.state === 'ready' && isObj(msg.result) && typeof msg.result.jobId === 'string') {
      // FIT_HELD_MS is the host's own call limit. The answer does not matter: a refused or lost drop leaves the job to its retention.
      this.sendInternal(p, 'jobDrop', { jobId: msg.result.jobId }, FIT_HELD_MS).catch(() => undefined);
    }
  }

  private onEvent(p: Proc, event: unknown, data: unknown): void {
    if (this.state !== 'starting') { this.protocolFault(p, 'an event after the handshake'); return; }
    if (event === 'engine.failed') {
      this.deps.log('fit engine: the engine could not load its data');
      this.failForGood(p, true);
      return;
    }
    if (event !== 'engine.ready') { this.protocolFault(p, 'an unknown event'); return; }
    const d = isObj(data) ? data : {};
    if (d.protocol !== ENGINE_PROTOCOL || typeof d.version !== 'string' || typeof d.sdeVersion !== 'string' || typeof d.hashVersion !== 'number') {
      this.deps.log('fit engine: protocol mismatch; killed');
      this.failForGood(p, true);
      return;
    }
    this.meta = { version: d.version, sdeVersion: d.sdeVersion, hashVersion: d.hashVersion };
    // The measured defaults (additive fields): a new process starts its running mean again.
    const figures = solverOf(d);
    if (figures) this.solver = figures;
    p.startTimer = this.clear(p.startTimer);
    this.state = 'ready';
    // In arrival order; a write failure on the way faults the process, and the crash path fails what is still queued.
    while (this.proc === p && this.state === 'ready' && this.waiting.length > 0) {
      const pd = this.waiting.shift()!;
      if (pd.kind === 'info') this.finish(pd, undefined, this.infoOf('ready'));
      else this.send(p, pd);
    }
    this.maybeIdle();
  }

  private onExit(p: Proc, code: number | null): void {
    if (this.proc !== p) return;   // detached: killed by the host, already accounted for
    if (this.state === 'closed') { this.finishQuit(); return; }
    if (this.state === 'stopping') { this.stoppedAfterIdle(p, false); return; }
    if (this.state === 'starting' && (code === 4 || code === 64)) {   // 4: no data; 64: usage error (the engine rejected its flags); 2 is a Go runtime crash: back-off
      this.deps.log(code === 4 ? 'fit engine: the engine could not load its data (exit 4)' : 'fit engine: the engine rejected its command line (exit 64, usage error)');
      this.failForGood(p, false);
      return;
    }
    this.deps.log(`fit engine: exited unexpectedly (${code === null ? 'killed by a signal' : `code ${code}`})`);
    this.crash(p, false);
  }

  private protocolFault(p: Proc, what: string): void {
    this.deps.log(`fit engine: protocol fault (${what}); killed`);
    this.fault(p);
  }

  /** The host kills the process: a crash in starting and ready; in stopping it only ends the stop sooner; in closed the quit owns it. */
  private fault(p: Proc): void {
    if (this.proc !== p) return;
    if (this.state === 'closed') return;
    if (this.state === 'stopping') { this.stoppedAfterIdle(p, true); return; }
    this.crash(p, true);
  }

  /** The crash path: in-flight and waiting calls fail `unavailable`; then back-off, or give up after FIT_GIVE_UP exits in the window. */
  private crash(p: Proc, kill: boolean): void {
    this.detach(p);
    if (kill) this.killChild(p);
    this.state = 'stopped';   // transient: no idle timer arms while the calls fail
    this.failInflight(p, MSG_STOPPED);
    this.afterCrash();
  }

  private afterCrash(): void {
    this.failWaiting(MSG_STOPPED);
    const now = this.deps.now();
    this.exits = this.exits.filter(t => now - t < FIT_GIVE_UP_WINDOW_MS);
    this.exits.push(now);
    const n = this.exits.length;
    if (n >= FIT_GIVE_UP) {
      this.state = 'failed';
      this.failedUntil = this.exits[0]! + FIT_GIVE_UP_WINDOW_MS;
      this.deps.log(`fit engine: ${n} exits in ${FIT_GIVE_UP_WINDOW_MS / 60_000} minutes; no restart until the oldest leaves the window`);
      return;
    }
    const delay = FIT_RESTART_MS[Math.min(n - 1, FIT_RESTART_MS.length - 1)]!;
    if (delay <= 0) { this.state = 'stopped'; return; }   // lazy: the next call starts it
    this.state = 'backoff';
    this.backoffTimer = this.deps.timers.setTimeout(() => {
      this.backoffTimer = undefined;
      if (this.state === 'backoff') this.toStopped();
    }, delay);
  }

  /** A build or pack fault (protocol mismatch, `engine.failed`, exit 4 while starting): `failed` until the app restarts. */
  private failForGood(p: Proc, kill: boolean): void {
    this.detach(p);
    if (kill) this.killChild(p);
    this.state = 'failed';
    this.failedUntil = Number.POSITIVE_INFINITY;
    this.failInflight(p, MSG_FAILED);
    this.failWaiting(MSG_FAILED);
  }

  /** Stops following a process: its timers end, its later output and exit are ignored. */
  private detach(p: Proc): void {
    p.startTimer = this.clear(p.startTimer);
    p.rssTimer = this.clear(p.rssTimer);
    p.killTimer = this.clear(p.killTimer);
    p.parts = []; p.partBytes = 0;
    if (this.proc === p) {
      this.proc = undefined;
      this.idleTimer = this.clear(this.idleTimer);
    }
  }

  private killChild(p: Proc): void {
    try { p.child.kill(); } catch { /* already gone */ }
  }

  private finishQuit(): void {
    this.quitTimer = this.clear(this.quitTimer);
    if (this.proc) this.detach(this.proc);
    const done = this.quitDone;
    this.quitDone = undefined;
    done?.();
  }

  private clear(t: Timer): undefined {
    if (t !== undefined) this.deps.timers.clearTimeout(t);
    return undefined;
  }
}

/** Splits text into lines, each cut to `max` characters, so a runaway writer cannot grow the buffer or the log. */
function cappedLines(max: number, emit: (line: string) => void): { push(chunk: string): void; end(): void } {
  let buf = '';
  return {
    push(chunk: string): void {
      let start = 0;
      for (let nl = chunk.indexOf('\n'); nl >= 0; nl = chunk.indexOf('\n', start)) {
        const line = (buf + chunk.slice(start, Math.min(nl, start + max))).slice(0, max);
        buf = '';
        start = nl + 1;
        emit(line.endsWith('\r') ? line.slice(0, -1) : line);
      }
      if (buf.length < max) buf = (buf + chunk.slice(start, start + max - buf.length));
    },
    end(): void { if (buf) emit(buf); buf = ''; },
  };
}

/** The `cynod engine` process over child_process: stdout as UTF-8 text, stderr as capped lines, one exit report (on `close`, after the output). */
function spawnEngine(bin: string, args: string[], env: Record<string, string>): EngineChild {
  const cp = spawnChild(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], env, windowsHide: true });
  let outFn: (chunk: string) => void = () => undefined;
  let errFn: (line: string) => void = () => undefined;
  let exitFn: (code: number | null) => void = () => undefined;
  let exited = false;
  const exit = (code: number | null): void => { if (!exited) { exited = true; exitFn(code); } };
  const errLines = cappedLines(STDERR_MAX_LINE, l => errFn(l));
  // A write after the engine died fails asynchronously (EPIPE); its exit reports the death, so the stream errors are swallowed.
  cp.stdin!.on('error', () => undefined);
  cp.stdout!.on('error', () => undefined);
  cp.stderr!.on('error', () => undefined);
  cp.stdout!.setEncoding('utf8');
  cp.stderr!.setEncoding('utf8');
  cp.stdout!.on('data', (c: string) => outFn(c));
  cp.stderr!.on('data', (c: string) => errLines.push(c));
  cp.stderr!.on('end', () => errLines.end());
  // A spawn failure (ENOENT, EACCES) has no pid; a later 'error' (a failed kill) is not an exit.
  cp.on('error', () => { if (cp.pid === undefined) exit(null); });
  cp.on('close', (code: number | null) => exit(code));
  return {
    get pid() { return cp.pid; },
    write: line => { cp.stdin!.write(`${line}\n`); },
    endStdin: () => { cp.stdin!.end(); },
    kill: () => { cp.kill('SIGKILL'); },
    onStdout: fn => { outFn = fn; },
    onStderr: fn => { errFn = fn; },
    onExit: fn => { exitFn = fn; },
  };
}

/** Resident set size on Linux: `VmRSS` of `/proc/<pid>/status` (kB), the same count as the resident pages of `statm` without the page size. */
function linuxRss(pid: number): number | null {
  try {
    const m = /^VmRSS:\s+(\d+)\s+kB$/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m ? Number(m[1]) * 1024 : null;
  } catch {
    return null;
  }
}

/** The production dependencies: child_process.spawn of `bin`, real (unref'd) timers and clock, the Linux RSS reader (none elsewhere). */
export function realDeps(bin: string, log: (line: string) => void): FitEngineDeps {
  const deps: FitEngineDeps = {
    spawn: (args, env) => spawnEngine(bin, args, env),
    timers: {
      setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
      clearTimeout: t => clearTimeout(t as NodeJS.Timeout),
    },
    now: () => Date.now(),
    log,
  };
  if (process.platform === 'linux') deps.rss = linuxRss;
  return deps;
}
