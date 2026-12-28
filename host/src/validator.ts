// Validation of plugin data against a plugin-contributed JSON schema, OFF the main thread. A contributed schema is
// attacker-controlled and the cost of validating a value grows with its size (an at-cap schema took 5 s on the main
// thread), so every call runs in a worker_threads Worker under a budget. The worker compiles with newPluginAjv()
// (the same options the manifest parser used) and caches the compiled validator per plugin and schema key.
//
// One module, two roles: the main side (`validate`, `forget`) spawns this same file as the worker script.
//  - Calls run one at a time (a single worker): the budget is that of the call in the worker, so one plugin's slow schema cannot
//    time out another plugin's call by queueing it. Waiting calls are taken round-robin per plugin id, not first come first
//    served, so a plugin with many calls waiting delays another plugin by at most one call.
//  - The budget is PROCESSOR time of the worker thread: BUDGET_MS for the check of one value, and another BUDGET_MS for the compile of a schema the worker
//    does not have yet. Beside a loaded machine a check can wait long for a core and cost nothing: the wall clock blamed the plugin for that.
//  - A call that goes over it burned that time itself: it opens a breaker for its plugin at once. For BREAKER_MS its validations fail at once with `too_large`.
//  - A call may also not hold the worker longer than WALL_MS by the clock in one phase, whatever it used, because the others wait behind it. A call has up to three
//    phases (ask for the schema, compile it, check the value), so it can hold the worker for three times that. That alone proves nothing: the call is refused, and only a
//    second one of the same plugin within STRIKE_MS opens the breaker. A worker that ends under a call (out of memory) counts the same way.
//  - At most MAX_PENDING_GLOBAL calls wait at all; more get `rate_limited`.
//  - A value larger than the caller's `maxBytes` (its JSON size) is refused before it is sent to the worker, so a huge value
//    costs no structured clone.
//  - A call over a limit terminates the worker (a runaway validation cannot be interrupted any other way) and the
//    next call starts a new one; the result is `too_large` with "validation took too long".
//  - At most MAX_PENDING_PER_PLUGIN calls per plugin wait at once; more get `rate_limited`, so a plugin cannot fill the queue.
// Users: settings values (contributions.ts) and service params and results (services.ts). `schemaKey` names the schema within
// a plugin and MUST change when the schema changes (a content hash); the worker trusts it for its cache.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { newPluginAjv } from './manifest';

export type ValidationResult =
  | { ok: true }
  | { ok: false; message: string; code: 'bad_params' | 'too_large' | 'rate_limited' | 'internal'; reason?: ValidationReason };
/** Why a validation failed, for the host's log. A fixed word: it never carries a part of the value or of the schema (a key can be a pilot's name). */
export type ValidationReason = 'schema' | 'schema_broken' | 'not_json' | 'too_large' | 'pending' | 'check_budget' | 'compile_budget' | 'starved' | 'breaker' | 'worker' | 'worker_died';

/** Processor time of the worker thread for one check, and the same again for one compile. */
export const BUDGET_MS = 250;
/** The longest one phase of a call may hold the worker by the clock; a call has up to three. */
export const WALL_MS = 2000;
/** Two strikes (`starved` or `worker_died`) of one plugin inside this time open its breaker. */
export const STRIKE_MS = 60_000;
/** How soon after a reading of the processor time the next one may follow. */
const MIN_TICK_MS = 10;
const STARTUP_MS = 10_000;
const MAX_PENDING_PER_PLUGIN = 8;
const MAX_PENDING_GLOBAL = 64;
export const BREAKER_MS = 5000;
/** Default cap of a value's JSON size (settings). Service params and results pass 262144. */
export const DEFAULT_MAX_BYTES = 1_048_576;
const MAX_CACHE = 256;
const MAX_MESSAGE = 200;
const MARK = 'evecynoValidator';
/** The validator worker's options: the stack-margin test mode measures under these same limits. */
export const WORKER_OPTIONS = Object.freeze({ resourceLimits: Object.freeze({ maxOldGenerationSizeMb: 256 }) });

// The schema travels only when the worker does not have it: a job goes out without one, a worker that has no validator for
// the key answers `need`, and the host sends the job again with the schema.
type Job = { seq: number; pluginId: string; schemaKey: string; schema?: object; value: unknown };
// `cpu` is the worker thread's own processor time at that moment (microseconds): the next phase is charged from there, so what a value costs to unpack counts too.
type Step = { need: 'schema' } | { compiled: true } | { result: ValidationResult };
type FromWorker = { cpu: number } & ({ ready: true } | ({ seq: number } & Step));
const microseconds = (u: { user: number; system: number }): number => u.user + u.system;

// ---- worker side ----------------------------------------------------------------------------------------------------
if (!isMainThread && (workerData as Record<string, unknown> | null)?.[MARK] === true) {
  type Fn = { (v: unknown): boolean; errors?: { instancePath: string; message?: string }[] | null; schemaEnv: { refs: Record<string, unknown> } };
  const cache = new Map<string, Fn>();
  const say = (m: { ready: true } | ({ seq: number } & Step)): void => parentPort!.postMessage({ ...m, cpu: microseconds(process.threadCpuUsage()) } satisfies FromWorker);
  // ajv leaves the errors of the last run on the function, and on the function of every `$defs` entry it called, also when the value passed. A cached validator would
  // hold them: tens of MB each, and V8 can end the whole process, not only the worker, when the worker's heap is full.
  const dropErrors = (fn: Fn): void => {
    fn.errors = null;
    for (const r of Object.values(fn.schemaEnv.refs)) { const f = (r as { validate?: Fn }).validate; if (f) f.errors = null; }
  };
  const keyOf = (p: string, k: string) => `${p}\0${k}`;
  parentPort!.on('message', (m: Job | { forget: string }) => {
    if ('forget' in m) {
      // The plugin's own entries and the provider+consumer pair entries (`<provider>→<consumer>`) it takes part in.
      const id = m.forget;
      for (const k of [...cache.keys()]) {
        const owner = k.slice(0, k.indexOf('\0'));
        if (owner === id || owner.startsWith(`${id}\u2192`) || owner.endsWith(`\u2192${id}`)) cache.delete(k);
      }
      return;
    }
    let result: ValidationResult;
    try {
      const key = keyOf(m.pluginId, m.schemaKey);
      let fn = cache.get(key);
      if (!fn) {
        if (m.schema === undefined) { say({ seq: m.seq, need: 'schema' }); return; }
        fn = newPluginAjv().compile(m.schema) as Fn;
        if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
        cache.set(key, fn);
        say({ seq: m.seq, compiled: true });
      }
      if (fn(m.value)) result = { ok: true };
      else {
        const e = fn.errors?.[0];
        result = { ok: false, code: 'bad_params', reason: 'schema', message: `${e?.instancePath || '/'}: ${e?.message ?? 'invalid'}`.slice(0, MAX_MESSAGE) };
      }
      dropErrors(fn);
    } catch {
      result = { ok: false, code: 'internal', reason: 'schema_broken', message: 'validation failed' }; // an ajv error can quote the schema: never forwarded
    }
    say({ seq: m.seq, result });
  });
  say({ ready: true });
}

// ---- main side ------------------------------------------------------------------------------------------------------
type Live = { w: Worker; ready: Promise<boolean>; waiting: Map<number, (m: Step) => void>; cpu: number };
let live: Live | null = null;
let seq = 0;
type Item = { job: Job; schema: object; resolve: (r: ValidationResult) => void };
const queues = new Map<string, Item[]>(); // plugin id -> waiting calls
let running = false;
let pendingAll = 0;
const pendingBy = new Map<string, number>();
const brokenUntil = new Map<string, number>();
const strikes = new Map<string, number>(); // plugin id -> when its last strike was
let starveNext = false;
let clock: () => number = () => performance.now(); // not the system clock, which can be set
const down: ValidationResult = { ok: false, code: 'internal', reason: 'worker', message: 'validator unavailable' };
const died: ValidationResult = { ...down, reason: 'worker_died' };

function spawn(): Live {
  const w = new Worker(__filename, { ...WORKER_OPTIONS, workerData: { [MARK]: true } });
  w.unref();
  const waiting: Live['waiting'] = new Map();
  let markReady: (ok: boolean) => void = () => {};
  const ready = new Promise<boolean>(r => (markReady = r));
  const l: Live = { w, ready, waiting, cpu: 0 };
  const gone = () => {
    const result = live === l ? died : down; // not `live`: the host itself stopped it
    if (live === l) live = null;
    markReady(false);
    for (const f of waiting.values()) f({ result });
    waiting.clear();
  };
  w.on('message', (m: FromWorker) => {
    l.cpu = m.cpu;
    if ('ready' in m) { markReady(true); return; }
    const f = waiting.get(m.seq);
    if (!f) return;
    if ('result' in m) waiting.delete(m.seq);
    f(m);
  });
  w.on('error', gone);
  w.on('exit', gone);
  return l;
}

const tookTooLong = (reason: ValidationReason): ValidationResult => ({ ok: false, code: 'too_large', reason, message: 'validation took too long' });
const breakerResult: ValidationResult = { ok: false, code: 'too_large', reason: 'breaker', message: 'validation suspended after a timeout' };

/** The verdict on a phase that is still running: `usedMs` of processor time (null: the worker has not told yet), `wallMs` since it began. null: let it run. */
export function judge(usedMs: number | null, wallMs: number): 'burned' | 'starved' | null {
  if (usedMs !== null && usedMs >= BUDGET_MS) return 'burned';
  return wallMs >= WALL_MS ? 'starved' : null;
}

async function run(job: Job, schema: object): Promise<ValidationResult> {
  const l = live ?? (live = spawn());
  // Starting the worker (loading ajv) is not charged to the call.
  const up = await Promise.race([l.ready, new Promise<boolean>(r => setTimeout(() => r(false), STARTUP_MS).unref())]);
  if (!up) { void l.w.terminate(); if (live === l) live = null; return down; }
  return new Promise<ValidationResult>(resolve => {
    type Phase = { reason: 'check_budget' | 'compile_budget'; at: number; cpu: number; usedMs: number | null; asking: boolean };
    let phase: Phase;
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const finish = (r: ValidationResult): void => { over = true; clearTimeout(timer); l.waiting.delete(job.seq); resolve(r); };
    const cut = (reason: ValidationReason): void => {
      if (live === l) live = null; // the next call starts a fresh worker
      finish(tookTooLong(reason));
      void l.w.terminate();
    };
    // Every verdict waits for setImmediate, which runs after the messages that have already arrived: when this thread itself stood still, the worker's answer counts.
    const consider = (p: Phase): void => {
      setImmediate(() => {
        if (over || phase !== p) return;
        const wall = performance.now() - p.at;
        const verdict = judge(p.usedMs, wall);
        if (verdict) { cut(verdict === 'burned' ? p.reason : 'starved'); return; }
        clearTimeout(timer);
        timer = setTimeout(() => look(p), Math.min(Math.max(MIN_TICK_MS, BUDGET_MS - (p.usedMs ?? 0)), Math.max(0, WALL_MS - wall)));
      });
    };
    const look = (p: Phase): void => {
      if (!p.asking) {
        p.asking = true;
        // It answers while the worker is inside a loop or a regular expression. Should it not answer, the wall limit holds.
        l.w.cpuUsage().then(u => { p.asking = false; p.usedMs = (microseconds(u) - p.cpu) / 1000; consider(p); }, () => {});
      }
      consider(p);
    };
    const begin = (reason: Phase['reason']): void => {
      clearTimeout(timer);
      const p: Phase = phase = { reason, at: performance.now(), cpu: l.cpu, usedMs: null, asking: false };
      timer = setTimeout(() => look(p), BUDGET_MS);
    };
    const send = (j: Job): void => { try { l.w.postMessage(j); } catch { finish({ ok: false, code: 'bad_params', reason: 'not_json', message: 'value cannot be sent' }); } };
    l.waiting.set(job.seq, m => {
      if (over) return;
      if ('result' in m) finish(m.result);
      else if ('need' in m) { begin('compile_budget'); send({ ...job, schema }); }
      else begin('check_budget');
    });
    begin('check_budget');
    send(job);
    if (starveNext) { starveNext = false; cut('starved'); }
  });
}

/** Whether this result opens the breaker of `id`: a burned budget at once, a starved call or a dead worker when it is the second within STRIKE_MS. */
function opensBreaker(id: string, r: ValidationResult): boolean {
  if (r.ok) return false;
  if (r.reason !== 'starved' && r.reason !== 'worker_died') return r.reason === 'check_budget' || r.reason === 'compile_budget';
  const now = clock();
  for (const [k, at] of strikes) if (now - at >= STRIKE_MS) strikes.delete(k);
  const second = strikes.has(id);
  strikes.set(id, now);
  return second;
}

const broken = (pluginId: string): boolean => {
  const t = brokenUntil.get(pluginId);
  if (t === undefined) return false;
  if (clock() < t) return true;
  brokenUntil.delete(pluginId);
  return false;
};

// The queue is a FIFO of plugin ids, each with its own calls. The head plugin is served ONE call; when that call is done the
// plugin goes to the tail if it still has calls waiting. A plugin with nothing queued (or running) that sends a call goes to
// the tail. So every plugin with a call waiting is served within one call per plugin ahead of it: nobody is starved, however
// the others interleave. Calls of a broken plugin are answered on the way and never reach the worker.
const order: string[] = [];
let runningId: string | null = null; // the plugin whose call is in the worker; it is not in `order` meanwhile
function takeNext(): Item | undefined {
  for (;;) {
    const id = order.shift();
    if (id === undefined) return undefined;
    const q = queues.get(id)!;
    if (broken(id)) { queues.delete(id); for (const it of q) it.resolve(breakerResult); continue; }
    return q.shift();
  }
}

function pump(): void {
  if (running) return;
  const item = takeNext();
  if (!item) return;
  running = true;
  const id = item.job.pluginId;
  runningId = id;
  run(item.job, item.schema).catch((): ValidationResult => down).then(r => {
    if (opensBreaker(id, r)) brokenUntil.set(id, clock() + BREAKER_MS);
    item.resolve(r);
    running = false;
    runningId = null;
    const q = queues.get(id);
    if (q && q.length > 0) order.push(id); else queues.delete(id);
    pump();
  });
}

/**
 * Validates `value` against `schema` in the worker. Never throws; a failure is `{ ok: false, code, message }` with a message
 * that is safe to show a plugin. `too_large` is a budget or the wall limit, an open breaker, or a value over `maxBytes` (JSON size).
 */
export function validate(pluginId: string, schemaKey: string, schema: object, value: unknown, maxBytes = DEFAULT_MAX_BYTES): Promise<ValidationResult> {
  if (broken(pluginId)) return Promise.resolve(breakerResult);
  let size: number;
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return Promise.resolve({ ok: false, code: 'bad_params', reason: 'not_json', message: 'value cannot be sent' });
    size = Buffer.byteLength(text);
  } catch { return Promise.resolve({ ok: false, code: 'bad_params', reason: 'not_json', message: 'value cannot be sent' }); }
  if (size > maxBytes) return Promise.resolve({ ok: false, code: 'too_large', reason: 'too_large', message: `value larger than ${maxBytes} bytes` });
  const n = pendingBy.get(pluginId) ?? 0;
  if (n >= MAX_PENDING_PER_PLUGIN || pendingAll >= MAX_PENDING_GLOBAL) return Promise.resolve({ ok: false, code: 'rate_limited', reason: 'pending', message: 'too many validations pending' });
  pendingBy.set(pluginId, n + 1);
  pendingAll++;
  const job: Job = { seq: ++seq, pluginId, schemaKey, value };
  return new Promise<ValidationResult>(resolve => {
    const q = queues.get(pluginId);
    if (q) q.push({ job, schema, resolve });
    else { queues.set(pluginId, [{ job, schema, resolve }]); if (runningId !== pluginId) order.push(pluginId); }
    pump();
  }).finally(() => {
    pendingAll--;
    const left = (pendingBy.get(pluginId) ?? 1) - 1;
    if (left <= 0) pendingBy.delete(pluginId); else pendingBy.set(pluginId, left);
  });
}

/** Test hook: the clock the breaker uses. */
export function setValidatorClock(now: () => number): void { clock = now; }
/** Test hook: closes every breaker and forgets the strikes. */
export function resetValidatorBreakers(): void { brokenUntil.clear(); strikes.clear(); }
/** Test hook: the next call that reaches the worker ends as `starved`, as if it had got no processor time until the wall limit. */
export function starveNextCheck(): void { starveNext = true; }

/** Drops a plugin's compiled validators (the plugin was unloaded or updated). */
export function forget(pluginId: string): void {
  try { live?.w.postMessage({ forget: pluginId }); } catch { /* the worker is going away: its cache with it */ }
}

/** Stops the worker (tests, app exit). The next call starts a new one. */
export function stopValidator(): Promise<number | void> {
  const l = live;
  live = null;
  return l ? l.w.terminate() : Promise.resolve();
}
