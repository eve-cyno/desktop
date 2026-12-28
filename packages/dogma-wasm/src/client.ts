// The page side of the dogma WASM engine: the FitNamespace subset without the job methods, over one classic Worker (worker.js).
// One request at a time, a FIFO queue, first-use load, cancel and timeout by terminating the Worker, a memory watermark, end on hide or idle.
// Results have the shapes the host `fit` service returns; the engine lines go through the same closed error table as host/src/hostapi/fitmethods.ts.
import type { FitNamespace } from '@eve-cyno/plugin-api';
import type { DogmaManifest, FatalReason, FromWorker, ReadyData, ToWorker, WorkerLike } from './protocol';

export type { DogmaManifest, FatalReason, WorkerLike } from './protocol';

export type JobMethod = 'jobStart' | 'jobStatus' | 'jobPage' | 'jobCancel';
export type DogmaState = 'idle' | 'starting' | 'ready' | 'failed';
/** `compile`, `start`, `engine`: the Worker or the engine is gone; `manifest`: the module is not the one this client was built with; `disposed`. */
export type UnavailableReason = FatalReason | 'manifest' | 'disposed';
export type DogmaWasm = Omit<FitNamespace, JobMethod> & {
  /** Terminates the Worker and rejects the call in flight with `cancelled`; the queue stays and the next call respawns the Worker. */
  cancel(): void;
  /** Terminates the Worker and rejects every pending call with `cancelled`. The client takes no call afterwards. */
  dispose(): void;
  state(): DogmaState;
};

/** The error of a call: the HostError shape `{ code, message }`, and `reason` for `unavailable`. */
export class DogmaError extends Error {
  constructor(readonly code: string, message: string, readonly reason?: UnavailableReason) {
    super(message);
    this.name = 'DogmaError';
  }
}

/** The host's rule (plugin-api README "Each call has 30 seconds"). */
export const CALL_TIMEOUT_MS = 30_000;
/** The host's request limits (plugin-api README "Limits and errors"). Params at most 2 MiB keeps every request line far below the 4 MiB minus 64 KiB the engine reads. */
export const MAX_PARAMS_BYTES = 2 * 1024 * 1024;
export const MAX_TEXT_BYTES = 1024 * 1024;
export const MAX_TYPE_IDS = 512;
/**
 * Linear memory (bytes) above which the Worker is terminated after it delivered an answer: Go never gives linear memory back.
 * Measured by the oracle test (693 requests, two runs, real module): 74-82 MB at engine.ready, 176,160,768 bytes (168 MiB) at the peak over the
 * whole run, the largest step-to-step growth 34.6 MB. 268,435,456 = 1.5 x the peak, rounded up to 16 MiB: a normal session stays under
 * it, a runaway one is recycled. `debug.SetMemoryLimit` in cmd/dogmawasm/main_js.go is 1.25 x the peak, so the collector works before this line.
 */
export const WASM_MEM_WATERMARK_BYTES = 268_435_456;
/** The idle end of an idle Worker, in ms (a cold start is about 0.7 s; an idle Worker holds 105-162 MB). */
export const DEFAULT_IDLE_MS = 60_000;

export interface DogmaWasmOptions {
  /** The MANIFEST.json the module was built with; `engine.ready` must agree with it. */
  manifest: DogmaManifest;
  /** The Worker script (classic), next to `wasm_exec.js` and `dogma.wasm`. Default: `worker.js` beside this file. */
  workerUrl?: string | URL;
  /** Default: `new Worker(url)`. */
  createWorker?: (url: string | URL) => WorkerLike;
  /** Default 30,000 (the host's rule). */
  timeoutMs?: number;
  /** Default `WASM_MEM_WATERMARK_BYTES`. */
  memWatermarkBytes?: number;
  /** End the Worker while the page is hidden: at once when idle, else when the queue drains (also after every call made while hidden). Default true. Only a visibility-aware built-in page ever turns hidden; on any other plugin page this option does nothing (see idleMs). */
  disposeOnHidden?: boolean;
  /** Terminate the Worker after this many idle milliseconds. Default DEFAULT_IDLE_MS (60,000: a cold start is about 0.7 s, an idle Worker holds 105-162 MB). Infinity turns the idle end off. On a page that is never hidden (every plugin main page except the host's visibility-aware built-ins, host/src/pageprefs.ts) this and the watermark are the only ends. */
  idleMs?: number;
  /** For tests. */
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
  document?: { visibilityState: string; addEventListener(type: 'visibilitychange', fn: () => void): void; removeEventListener(type: 'visibilitychange', fn: () => void): void };
}

const MSG_STOPPED = 'the fitting engine stopped; the next call starts it again';
const MSG_UNAVAILABLE = 'the fitting engine is not available';
const MSG_TIMEOUT = 'fit: timed out';
const MSG_CANCELLED = 'fit: cancelled';
const MSG_TOO_LARGE = 'params: the request is larger than the fitting engine takes';
const BAD_PARAMS_SHAPE = /^[A-Za-z0-9_.[\]]+: /;

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** The closed error table of the host (`mapFitError`): the engine's own text passes only when it starts with a field path. */
function mapEngineError(code: string, message: string): DogmaError {
  const shaped = BAD_PARAMS_SHAPE.test(message);
  const text = message.slice(0, 200);
  switch (code) {
    case 'bad_params': return new DogmaError('bad_params', shaped ? text : 'fit: the engine refused the parameters');
    case 'too_large': return new DogmaError('too_large', shaped ? text : 'fit: result is larger than 4 MiB');
    case 'not_found': return new DogmaError('not_found', 'jobId: no such job');
    case 'rate_limited': return new DogmaError('rate_limited', shaped ? text : 'fit: too many jobs are waiting');
    default: return new DogmaError('internal', 'the fitting engine failed');
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** The solver figures of an `info` answer or of `engine.ready`, as the host reads them; undefined when any is missing or malformed. */
function figuresOf(v: unknown): Record<string, unknown> | undefined {
  if (!isObj(v) || !positive(v.evalMs) || !positive(v.workers) || !Number.isSafeInteger(v.workers) || !positive(v.maxJobMs)) return undefined;
  const e = v.evaluationsPerSolve;
  if (!isObj(e) || !positive(e.refit) || !positive(e.downgrade) || !positive(e.convert)) return undefined;
  return { evalMs: v.evalMs, workers: v.workers, evaluationsPerSolve: { refit: e.refit, downgrade: e.downgrade, convert: e.convert }, maxJobMs: v.maxJobMs };
}

interface Call {
  id: number;
  method: string;
  paramsJson: string | undefined;
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: unknown;
}

export function createDogmaWasm(opts: DogmaWasmOptions): DogmaWasm {
  const timers = opts.timers ?? { setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms), clearTimeout: (h: unknown) => globalThis.clearTimeout(h as number) };
  const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS;
  const watermark = opts.memWatermarkBytes ?? WASM_MEM_WATERMARK_BYTES;
  const doc = opts.document ?? (globalThis as { document?: DogmaWasmOptions['document'] }).document;
  const workerUrl = opts.workerUrl ?? new URL('worker.js', import.meta.url);
  const createWorker = opts.createWorker ?? ((url: string | URL) => new Worker(url) as unknown as WorkerLike);

  let worker: WorkerLike | null = null;
  let workerReady = false;
  let meta: ReadyData | null = null;
  let current: Call | null = null;
  const queue: Call[] = [];
  let nextId = 1;
  let engineFatals = 0;
  let failure: UnavailableReason | null = null;
  let disposed = false;
  let idleTimer: unknown;
  let hiddenTimer: unknown;

  const unavailable = (reason: UnavailableReason): DogmaError =>
    new DogmaError('unavailable', reason === 'engine' ? MSG_STOPPED : MSG_UNAVAILABLE, reason);

  function kill(): void {
    const w = worker;
    worker = null; workerReady = false;
    clearHidden();
    clearIdle();
    if (w) { w.onmessage = null; w.onerror = null; w.terminate(); }
  }
  function clearHidden(): void {
    if (hiddenTimer !== undefined) { timers.clearTimeout(hiddenTimer); hiddenTimer = undefined; }
  }
  function clearIdle(): void {
    if (idleTimer !== undefined) { timers.clearTimeout(idleTimer); idleTimer = undefined; }
  }
  function settle(call: Call, err?: Error, value?: unknown): void {
    timers.clearTimeout(call.timer);
    if (current === call) current = null;
    if (err) call.reject(err); else call.resolve(value);
  }
  function failAll(err: () => Error): void {
    const all = [current, ...queue.splice(0)].filter((c): c is Call => c !== null);
    for (const c of all) settle(c, err());
  }
  function failForGood(reason: UnavailableReason): void {
    failure = reason;
    kill();
    failAll(() => unavailable(reason));
  }
  function armIdle(): void {
    const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
    if (!(idleMs >= 0 && idleMs <= 2_147_483_647) || current || queue.length > 0 || !worker) return; // Infinity, NaN and above 2^31-1 arm no timer (setTimeout would fire them at once)
    clearIdle();
    idleTimer = timers.setTimeout(() => { idleTimer = undefined; if (!current && queue.length === 0) kill(); }, idleMs);
  }

  function spawn(): void {
    let w: WorkerLike;
    try { w = createWorker(workerUrl); } catch { failForGood('start'); return; }
    worker = w; workerReady = false;
    w.onmessage = (e) => onMessage(w, e.data as FromWorker);
    // An error event before the module runs is a Worker that could not start (a refused URL fires an empty-message event); after ready it is the engine.
    w.onerror = () => onFatal(w, workerReady ? 'engine' : 'start');
  }

  function pump(): void {
    if (disposed || failure || current || queue.length === 0) return;
    const call = queue.shift()!;
    current = call;
    clearIdle();
    clearHidden();
    // The 30 s start when the call is dispatched; the wait for the Worker to become ready counts.
    call.timer = timers.setTimeout(() => onTimeout(call), timeoutMs);
    if (!worker) spawn();
    if (worker && workerReady) send(call);
  }

  function send(call: Call): void {
    const head = `{"id":${call.id},"method":${JSON.stringify(call.method)}`;
    const msg: ToWorker = { t: 'req', id: call.id, line: call.paramsJson === undefined ? `${head}}` : `${head},"params":${call.paramsJson}}` };
    try { worker!.postMessage(msg); } catch { onFatal(worker!, 'engine'); }
  }

  function onTimeout(call: Call): void {
    if (current !== call) return;
    kill();
    settle(call, new DogmaError('timeout', MSG_TIMEOUT));
    pump();
  }

  function onFatal(w: WorkerLike, reason: FatalReason): void {
    if (w !== worker) return;
    kill();
    if (reason === 'compile' || reason === 'start') { failForGood(reason); return; }
    engineFatals++;
    if (engineFatals >= 2) { failForGood('engine'); return; }
    if (current) settle(current, unavailable('engine'));
    pump();
  }

  function onReady(data: ReadyData): void {
    const m = opts.manifest;
    if (!isObj(data) || data.protocol !== m.engineProtocol || data.version !== m.engineVersion || data.sdeVersion !== m.sdeVersion || data.hashVersion !== m.hashVersion) {
      failForGood('manifest');
      return;
    }
    meta = data;
    workerReady = true;
    if (current) send(current);
  }

  function onMessage(w: WorkerLike, m: FromWorker): void {
    if (w !== worker || !isObj(m)) return;
    switch (m.t) {
      case 'ready': if (!workerReady) onReady(m.data); return;
      case 'fatal': onFatal(w, m.reason); return;
      case 'res': case 'fail': {
        const call = current;
        if (!call || call.id !== m.id) return;
        engineFatals = 0;
        if (m.t === 'fail') {
          const gone = m.reason === 'fatal' || m.reason === 'closed';
          settle(call, gone ? unavailable('engine') : new DogmaError('internal', 'the fitting engine failed'));
        } else {
          settle(call, ...parseAnswer(m.line));
          if (m.memBytes > watermark) kill();
        }
        pump();
        endIfHidden();
        armIdle();
        return;
      }
    }
  }

  function parseAnswer(line: string): [Error | undefined, unknown] {
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { return [new DogmaError('internal', 'the fitting engine failed'), undefined]; }
    if (!isObj(msg)) return [new DogmaError('internal', 'the fitting engine failed'), undefined];
    if ('error' in msg) {
      const e = msg.error;
      if (!isObj(e) || typeof e.code !== 'string') return [new DogmaError('internal', 'the fitting engine failed'), undefined];
      return [mapEngineError(e.code, typeof e.message === 'string' ? e.message : ''), undefined];
    }
    if (!('result' in msg)) return [new DogmaError('internal', 'the fitting engine failed'), undefined];
    return [undefined, msg.result];
  }

  function enqueue(method: string, params: unknown): Promise<unknown> {
    if (disposed) return Promise.reject(new DogmaError('unavailable', MSG_UNAVAILABLE, 'disposed'));
    if (failure) return Promise.reject(unavailable(failure));
    let json: string | undefined;
    try { json = params === undefined ? undefined : JSON.stringify(params); } catch { return Promise.reject(new DogmaError('bad_params', 'params: not JSON')); }
    // One UTF-16 unit is 1 to 3 UTF-8 bytes: count exactly only between the bounds.
    if (json !== undefined && json.length * 3 > MAX_PARAMS_BYTES && (json.length > MAX_PARAMS_BYTES || utf8Bytes(json) > MAX_PARAMS_BYTES)) {
      return Promise.reject(new DogmaError('too_large', MSG_TOO_LARGE));
    }
    return new Promise<unknown>((resolve, reject) => {
      queue.push({ id: nextId++, method, paramsJson: json, resolve, reject, timer: undefined });
      pump();
    });
  }

  function cancel(): void {
    const call = current;
    if (!call) return;
    kill();
    settle(call, new DogmaError('cancelled', MSG_CANCELLED));
    pump();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    doc?.removeEventListener('visibilitychange', onVisibility);
    clearIdle();
    kill();
    failAll(() => new DogmaError('cancelled', MSG_CANCELLED));
  }

  function onVisibility(): void {
    if (opts.disposeOnHidden === false || doc?.visibilityState !== 'hidden') return;
    if (!current && queue.length === 0) kill();
  }
  /**
   * A hidden page keeps no Worker (100 to 176 MiB): once nothing is in flight or queued it ends, whenever that Worker was started. The end waits one timer
   * tick, so a loop of awaited calls on a hidden page (the next call arrives in a microtask) keeps one Worker instead of cold-starting one per call (0.7 s each).
   */
  function endIfHidden(): void {
    if (opts.disposeOnHidden === false || doc?.visibilityState !== 'hidden' || current || queue.length > 0 || !worker || hiddenTimer !== undefined) return;
    hiddenTimer = timers.setTimeout(() => {
      hiddenTimer = undefined;
      if (doc?.visibilityState === 'hidden' && !current && queue.length === 0) kill();
    }, 0);
  }
  if (opts.disposeOnHidden !== false) doc?.addEventListener('visibilitychange', onVisibility);

  const textTooLarge = (p: { text?: unknown }): Promise<never> | undefined =>
    typeof p?.text === 'string' && (p.text.length > MAX_TEXT_BYTES || utf8Bytes(p.text) > MAX_TEXT_BYTES) ? Promise.reject(new DogmaError('too_large', 'text: at most 1 MiB')) : undefined;
  const idsTooLarge = (p: { typeIds?: unknown }): Promise<never> | undefined =>
    Array.isArray(p?.typeIds) && p.typeIds.length > MAX_TYPE_IDS ? Promise.reject(new DogmaError('too_large', `typeIds: at most ${MAX_TYPE_IDS} entries`)) : undefined;

  const plain = (method: string) => (p?: unknown) => enqueue(method, p);

  async function info(): Promise<unknown> {
    let answer: unknown;
    try { answer = await enqueue('info', undefined); } catch (e) {
      // A refusal of the engine itself falls back to the figures known from `engine.ready`; a local failure (unavailable, timeout, cancelled) does not.
      if (!(e instanceof DogmaError) || !['bad_params', 'too_large', 'not_found', 'rate_limited', 'internal'].includes(e.code)) throw e;
    }
    const m = meta!;
    const figures = figuresOf(answer) ?? figuresOf(m);
    const engine = { version: m.version, sdeVersion: m.sdeVersion, hashVersion: m.hashVersion };
    return { ...engine, state: 'ready', engine, ...(figures ?? {}) };
  }

  const api = {
    info,
    parse: (p: { text: string }) => textTooLarge(p) ?? enqueue('parse', p),
    render: plain('render'),
    hash: plain('hash'),
    searchItems: plain('searchItems'),
    itemInfo: (p: { typeIds: number[] }) => idsTooLarge(p) ?? enqueue('itemInfo', p),
    evaluate: plain('evaluate'),
    validate: plain('validate'),
    fromEsi: plain('fromEsi'),
    toEsi: plain('toEsi'),
    requiredSkills: plain('requiredSkills'),
    canUse: plain('canUse'),
    solve: plain('solve'),
    implantSets: () => enqueue('implantSets', undefined),
    implantBonuses: plain('implantBonuses'),
    cancel,
    dispose,
    state: (): DogmaState => (failure || disposed ? 'failed' : !worker ? 'idle' : workerReady ? 'ready' : 'starting'),
  } satisfies { [K in keyof DogmaWasm]: (...a: never[]) => unknown };
  // The `satisfies` above fails the type check when a method of the FitNamespace subset is missing; the cast only supplies the overload types.
  return api as unknown as DogmaWasm;
}
