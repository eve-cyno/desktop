// The page side of the industry WASM engine: eight typed ops and a raw line call over one classic Worker (worker.js).
// One request at a time, a FIFO queue, first-use load, timeout by terminating the Worker, a memory watermark and an idle end.
// A request is `{"id":N,"op":"<Op>","params":{...}}`, an answer `{"id":N,"ok":true,"result":...}` or `{"id":N,"ok":false,"error":{"code","message"}}`.
// A `bigint` in params travels as an exact integer literal; an integer above 2^53 in an answer comes back as a `bigint`.
import type { FatalReason, FromWorker, ToWorker, WorkerLike } from './protocol';

export type { FatalReason, WorkerLike } from './protocol';

export type IndustryState = 'idle' | 'starting' | 'ready' | 'failed';
/** `compile`, `start`, `engine`: the Worker or the engine is gone; `disposed`; `runtime`: no JSON.parse source text access, so exact int64 answers cannot be read. */
export type UnavailableReason = FatalReason | 'disposed' | 'runtime';

/** The error of a call: `{ code, message }`. `code` is `timeout`, `too_large`, `worker_failed`, `cancelled`, `bad_params` (params not JSON) or an engine code. */
export class IndustryError extends Error {
  constructor(readonly code: string, message: string, readonly reason?: UnavailableReason) {
    super(message);
    this.name = 'IndustryError';
  }
}

export const CALL_TIMEOUT_MS = 30_000;
/** Params at most 2 MiB (the host's request limit) keep every request line far below what the engine reads. */
export const MAX_PARAMS_BYTES = 2 * 1024 * 1024;
/** An answer line above this is refused with `too_large` (a plan with long ladders is the largest answer). */
export const MAX_RESULT_BYTES = 4 * 1024 * 1024;
/** Linear memory above which the Worker is terminated after it delivered an answer: Go never gives linear memory back. Measured: 27 MiB Wasm peak, 142 MiB process RSS (README, Memory); the limit is unchanged. */
export const WASM_MEM_WATERMARK_BYTES = 256 * 1024 * 1024;
export const DEFAULT_IDLE_MS = 60_000;

export interface IndustryClientOptions {
  /** The Worker script (classic), next to `wasm_exec.js` and `industry.wasm`. */
  workerUrl: string | URL;
  /** Default `new Worker(url)`. */
  createWorker?: (url: string | URL) => WorkerLike;
  /** Per call, from dispatch (the wait for the Worker to become ready counts). Default 30,000. */
  timeoutMs?: number;
  /** Terminate the Worker after this many idle ms. Default 60,000; Infinity turns it off. */
  idleMs?: number;
  maxParamsBytes?: number;
  maxResultBytes?: number;
  memoryWatermarkBytes?: number;
  /** For tests: the JSON implementation the answer parser and the source-access probe use. Default the global JSON. */
  json?: JsonLike;
  /** For tests. */
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
}

const skipped = (e: unknown): boolean => e === undefined || typeof e === 'function' || typeof e === 'symbol';

/** What JSON.stringify sees of a value: toJSON called once with the property key (objects and bigints), then boxed primitives unboxed once. Nothing is re-prepared. */
function prep(v: unknown, key: string): unknown {
  if ((typeof v === 'object' && v !== null) || typeof v === 'bigint') {
    const j = (v as { toJSON?: unknown }).toJSON;
    if (typeof j === 'function') v = j.call(v, key);
  }
  if (typeof v === 'object' && v !== null) {
    // The internal-slot reads JSON.stringify makes: a call on a real box works, on an object that only inherits from the prototype it throws and the value stays a plain object.
    try { return Boolean.prototype.valueOf.call(v); } catch { /* not a Boolean box */ }
    try { return BigInt.prototype.valueOf.call(v); } catch { /* not a BigInt box */ }
    try { Number.prototype.valueOf.call(v); return Number(v); } catch { /* not a Number box */ }
    try { String.prototype.valueOf.call(v); return String(v); } catch { /* not a String box */ }
  }
  return v;
}

/** The running size of the text in UTF-16 units (a lower bound of its UTF-8 bytes); past `max` the walk stops, so a huge sparse array never allocates. */
class Sink {
  private readonly parts: string[] = [];
  private size = 0;
  constructor(private readonly max: number) {}
  push(s: string): void {
    this.size += s.length;
    if (this.size > this.max) throw new IndustryError('too_large', 'params: the request is larger than the industry engine takes');
    this.parts.push(s);
  }
  text(): string { return this.parts.join(''); }
}

/** Writes a prepared value (prep already ran on it, never run again). */
function walk(v: unknown, out: Sink): void {
  switch (typeof v) {
    case 'bigint': out.push(String(v)); return;
    case 'number': out.push(Number.isFinite(v) ? JSON.stringify(v) : 'null'); return;
    case 'string': case 'boolean': out.push(JSON.stringify(v)); return;
    case 'object': {
      if (v === null) { out.push('null'); return; }
      if (Array.isArray(v)) {
        out.push('[');
        for (let i = 0; i < v.length; i++) { // by index: a hole reads as undefined and is null, like JSON.stringify
          if (i) out.push(',');
          const e = prep(v[i], String(i));
          if (skipped(e)) out.push('null'); else walk(e, out);
        }
        out.push(']');
        return;
      }
      out.push('{');
      let first = true;
      for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
        const e = prep(raw, k);
        if (skipped(e)) continue;
        if (!first) out.push(',');
        first = false;
        out.push(`${JSON.stringify(k)}:`);
        walk(e, out);
      }
      out.push('}');
      return;
    }
    default: out.push('null');
  }
}

/**
 * JSON text of `params`, the text `JSON.stringify` gives, except that a `bigint` is written as a bare integer literal, so a value above 2^53 reaches the
 * engine exactly (a JS number never carries an int64). One pass: every getter and toJSON runs once. The walk stops with `too_large` as soon as the text
 * passes `maxChars` UTF-16 units, so a sparse array of length 1e9 costs a few hundred thousand steps, not gigabytes. A top-level value JSON.stringify
 * skips gives undefined.
 */
export function serializeParams(params: unknown, maxChars = Infinity): string | undefined {
  const out = new Sink(maxChars);
  const v = prep(params, '');
  if (skipped(v)) return undefined;
  walk(v, out);
  return out.text();
}

export type JsonLike = { parse(text: string, reviver: (this: unknown, key: string, value: unknown, context?: { source?: string }) => unknown): unknown };

/** True when `json.parse` hands the reviver the source text of a primitive (JSON.parse source text access). */
const hasSourceAccess = (json: JsonLike): boolean => json.parse('1', (_k, v, c) => (c && c.source === '1' ? 'ok' : v)) === 'ok';

/**
 * Builds the line parser over a JSON implementation. An integer literal beyond Number.MAX_SAFE_INTEGER becomes a `bigint` made from the source text
 * (never from the rounded double), so an int64 survives unchanged; every other number is a plain JS number. Without source text access in the
 * runtime the first call throws a clear error instead of rounding silently.
 */
export function makeParseLine(json: JsonLike): (line: string) => unknown {
  const supported = hasSourceAccess(json);
  return (line) => {
    if (!supported) throw new Error('industry: this runtime lacks JSON.parse source text access, exact int64 answers cannot be read');
    return json.parse(line, function (_key, value, context) {
      if (typeof value === 'number' && context?.source !== undefined && /^-?\d+$/.test(context.source) && !Number.isSafeInteger(value)) return BigInt(context.source);
      return value;
    });
  };
}

/** Parses an engine line; see makeParseLine. */
export const parseLine: (line: string) => unknown = makeParseLine(JSON as unknown as JsonLike);

const MSG_STOPPED = 'the industry engine stopped; the next call starts it again';
const MSG_UNAVAILABLE = 'the industry engine is not available';
const MSG_RUNTIME = 'the industry engine needs JSON.parse source text access (Node 22+, Chromium 114+): this runtime lacks it, so exact int64 answers cannot be read';
const MSG_TIMEOUT = 'industry: timed out';
const MSG_CANCELLED = 'industry: cancelled';
const MSG_FAILED = 'the industry engine failed';

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;
/** One UTF-16 unit is 1 to 3 UTF-8 bytes: count exactly only between the bounds. */
const tooLarge = (s: string, max: number): boolean => s.length * 3 > max && (s.length > max || utf8Bytes(s) > max);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

interface Call {
  id: number;
  line: string;
  resolve(v: string): void;
  reject(e: Error): void;
  timer: unknown;
}

export class IndustryClient {
  private readonly timers: NonNullable<IndustryClientOptions['timers']>;
  private readonly timeoutMs: number;
  private readonly idleMs: number;
  private readonly maxParams: number;
  private readonly maxResult: number;
  private readonly watermark: number;
  private readonly createWorker: (url: string | URL) => WorkerLike;
  private readonly parse: (line: string) => unknown;
  private readonly sourceAccess: boolean;
  private worker: WorkerLike | null = null;
  private workerReady = false;
  private current: Call | null = null;
  private readonly queue: Call[] = [];
  private nextId = 1;
  private engineFatals = 0;
  private failure: UnavailableReason | null = null;
  private disposed = false;
  private idleTimer: unknown;

  constructor(private readonly opts: IndustryClientOptions) {
    this.timers = opts.timers ?? { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: (h) => globalThis.clearTimeout(h as number) };
    this.timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS;
    this.idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
    this.maxParams = opts.maxParamsBytes ?? MAX_PARAMS_BYTES;
    this.maxResult = opts.maxResultBytes ?? MAX_RESULT_BYTES;
    this.watermark = opts.memoryWatermarkBytes ?? WASM_MEM_WATERMARK_BYTES;
    const json = opts.json ?? (JSON as unknown as JsonLike);
    this.sourceAccess = hasSourceAccess(json);
    this.parse = makeParseLine(json);
    this.createWorker = opts.createWorker ?? ((url) => new Worker(url) as unknown as WorkerLike);
  }

  info(): Promise<unknown> { return this.op('Info', undefined); }
  catalog(p?: unknown): Promise<unknown> { return this.op('Catalog', p); }
  search(p: unknown): Promise<unknown> { return this.op('Search', p); }
  recipe(p: unknown): Promise<unknown> { return this.op('Recipe', p); }
  plan(p: unknown): Promise<unknown> { return this.op('Plan', p); }
  facilityTerms(p: unknown): Promise<unknown> { return this.op('FacilityTerms', p); }
  track(p: unknown): Promise<unknown> { return this.op('Track', p); }
  assist(p: unknown): Promise<unknown> { return this.op('Assist', p); }
  volumes(p: unknown): Promise<unknown> { return this.op('Volumes', p); }

  state(): IndustryState {
    return this.failure || this.disposed || !this.sourceAccess ? 'failed' : !this.worker ? 'idle' : this.workerReady ? 'ready' : 'starting';
  }

  /** Sends one request line as it is and resolves with the answer line as the engine wrote it (for tests and the oracle). The line is limited like params. */
  raw(line: string): Promise<string> {
    const refused = this.refuse();
    if (refused) return Promise.reject(refused);
    if (tooLarge(line, this.maxParams)) return Promise.reject(new IndustryError('too_large', 'params: the request is larger than the industry engine takes'));
    return this.enqueue(this.nextId++, line);
  }

  /** Terminates the Worker and rejects every pending call with `cancelled`. The client takes no call afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.kill();
    this.failAll(() => new IndustryError('cancelled', MSG_CANCELLED));
  }

  private refuse(): IndustryError | undefined {
    if (this.disposed) return new IndustryError('unavailable', MSG_UNAVAILABLE, 'disposed');
    if (!this.sourceAccess) return this.unavailable('runtime');
    if (this.failure) return this.unavailable(this.failure);
    return undefined;
  }

  private unavailable(reason: UnavailableReason): IndustryError {
    return new IndustryError('unavailable', reason === 'engine' ? MSG_STOPPED : reason === 'runtime' ? MSG_RUNTIME : MSG_UNAVAILABLE, reason);
  }

  private async op(op: string, params: unknown): Promise<unknown> {
    const refused = this.refuse();
    if (refused) throw refused;
    let json: string | undefined;
    try { json = params === undefined ? undefined : serializeParams(params, this.maxParams); } catch (e) { throw e instanceof IndustryError ? e : new IndustryError('bad_params', 'params: not JSON'); }
    if (json !== undefined && tooLarge(json, this.maxParams)) throw new IndustryError('too_large', 'params: the request is larger than the industry engine takes');
    const id = this.nextId++;
    const line = `{"id":${id},"op":${JSON.stringify(op)}${json === undefined ? '' : `,"params":${json}`}}`;
    const answer = await this.enqueue(id, line);
    return this.unwrap(answer);
  }

  private unwrap(line: string): unknown {
    let msg: unknown;
    try { msg = this.parse(line); } catch { throw new IndustryError('worker_failed', MSG_FAILED); }
    if (!isObj(msg) || typeof msg.ok !== 'boolean') throw new IndustryError('worker_failed', MSG_FAILED);
    if (msg.ok) return msg.result;
    const e = msg.error;
    if (!isObj(e) || typeof e.code !== 'string') throw new IndustryError('worker_failed', MSG_FAILED);
    throw new IndustryError(e.code, typeof e.message === 'string' ? e.message : '');
  }

  private enqueue(id: number, line: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.queue.push({ id, line, resolve, reject, timer: undefined });
      this.pump();
    });
  }

  private kill(): void {
    const w = this.worker;
    this.worker = null; this.workerReady = false;
    this.clearIdle();
    if (w) { w.onmessage = null; w.onerror = null; w.terminate(); }
  }
  private clearIdle(): void {
    if (this.idleTimer !== undefined) { this.timers.clearTimeout(this.idleTimer); this.idleTimer = undefined; }
  }
  private settle(call: Call, err?: Error, value?: string): void {
    this.timers.clearTimeout(call.timer);
    if (this.current === call) this.current = null;
    if (err) call.reject(err); else call.resolve(value as string);
  }
  private failAll(err: () => Error): void {
    const all = [this.current, ...this.queue.splice(0)].filter((c): c is Call => c !== null);
    for (const c of all) this.settle(c, err());
  }
  private failForGood(reason: UnavailableReason): void {
    this.failure = reason;
    this.kill();
    this.failAll(() => this.unavailable(reason));
  }
  private armIdle(): void {
    const idleMs = this.idleMs;
    if (!(idleMs >= 0 && idleMs <= 2_147_483_647) || this.current || this.queue.length > 0 || !this.worker) return; // Infinity, NaN and above 2^31-1 arm no timer
    this.clearIdle();
    this.idleTimer = this.timers.setTimeout(() => { this.idleTimer = undefined; if (!this.current && this.queue.length === 0) this.kill(); }, idleMs);
  }

  private spawn(): void {
    let w: WorkerLike;
    try { w = this.createWorker(this.opts.workerUrl); } catch { this.failForGood('start'); return; }
    this.worker = w; this.workerReady = false;
    w.onmessage = (e) => this.onMessage(w, e.data as FromWorker);
    // An error event before the module is ready is a Worker that could not start; after ready it is the engine.
    w.onerror = () => this.onFatal(w, this.workerReady ? 'engine' : 'start');
  }

  private pump(): void {
    if (this.disposed || this.failure || this.current || this.queue.length === 0) return;
    const call = this.queue.shift()!;
    this.current = call;
    this.clearIdle();
    call.timer = this.timers.setTimeout(() => this.onTimeout(call), this.timeoutMs);
    if (!this.worker) this.spawn();
    if (this.worker && this.workerReady) this.send(call);
  }

  private send(call: Call): void {
    const msg: ToWorker = { t: 'req', id: call.id, line: call.line };
    try { this.worker!.postMessage(msg); } catch { this.onFatal(this.worker!, 'engine'); }
  }

  private onTimeout(call: Call): void {
    if (this.current !== call) return;
    this.kill();
    // A call that hangs again and again is an engine that does not work: a timeout counts in the same streak as an engine fatal.
    this.engineFatals++;
    this.settle(call, new IndustryError('timeout', MSG_TIMEOUT));
    if (this.engineFatals >= 2) { this.failForGood('engine'); return; }
    this.pump();
  }

  private onFatal(w: WorkerLike, reason: FatalReason): void {
    if (w !== this.worker) return;
    this.kill();
    if (reason === 'compile' || reason === 'start') { this.failForGood(reason); return; }
    this.engineFatals++;
    if (this.engineFatals >= 2) { this.failForGood('engine'); return; }
    if (this.current) this.settle(this.current, this.unavailable('engine'));
    this.pump();
  }

  private onMessage(w: WorkerLike, m: FromWorker): void {
    if (w !== this.worker || !isObj(m)) return;
    switch (m.t) {
      case 'ready':
        if (!this.workerReady) { this.workerReady = true; if (this.current) this.send(this.current); }
        return;
      case 'fatal': this.onFatal(w, m.reason); return;
      case 'res': case 'fail': {
        const call = this.current;
        if (!call || call.id !== m.id) return;
        this.engineFatals = 0;
        if (m.t === 'fail') {
          this.settle(call, new IndustryError('worker_failed', MSG_FAILED));
        } else if (typeof m.line !== 'string') {
          this.settle(call, new IndustryError('worker_failed', MSG_FAILED));
        } else if (tooLarge(m.line, this.maxResult)) {
          this.settle(call, new IndustryError('too_large', 'industry: the answer is larger than the client takes'));
        } else {
          this.settle(call, undefined, m.line);
        }
        if (typeof m.memBytes === 'number' && m.memBytes > this.watermark) this.kill();
        this.pump();
        this.armIdle();
        return;
      }
    }
  }
}
