// Node-only self-test of the fitting engine's supervisor (no Electron, no real process): node dist/selftest-fitengine.js
// Rows of the engine's contract (start, idle, restart, memory cap, size limits) with a scripted child and a fake clock, as selftest-storehost.ts does.
// The real binary is selftest-fitproc.ts. Check ids: FE-*.
import { FIT_CALL_MS, FIT_GIVE_UP_WINDOW_MS, FIT_HELD_FAILS, FIT_HELD_MS, FIT_IDLE_MS, FIT_INFO_MS, FIT_MAX_LINE, FIT_MAX_REQUEST_PARAMS, FIT_MEM_CAP_MB, FIT_QUIT_MS, FIT_RESTART_MS, FIT_RSS_POLL_MS, FIT_START_MS,
  FIT_STOP_KILL_MS, ENGINE_PROTOCOL, FitEngine, FitEngineError } from './fitengine';
import type { EngineChild, FitEngineDeps, FitInfo, FitInternalMethod, FitMethod } from './fitengine';
import { registerFitMethods } from './hostapi/fitmethods';
import type { Dispatcher } from './hostapi/registry';
import { selftest } from './selfcheck';

const STOPPED = 'the fitting engine stopped; the next call starts it again';
const RESTARTING = 'the fitting engine is restarting';
const FAILED = 'the fitting engine is not available; restart EVE-Cyno';
const MIB = 1024 * 1024;
const META = { version: '1+test', sdeVersion: '3682781_20261110', hashVersion: 1 };
/** The engine's retention of unread results after a job ends (cynod/internal/engine/jobs.go jobRetention); the scripted engine below plays it. */
const RETENTION_MS = 30 * 60_000;
const JOB = 'a'.repeat(32);
const HELD_NONE = { held: 0, jobs: [] };

type Req = { id: number; method: string; params?: unknown };
type Answer = { result: unknown } | { error: { code: string; message: string } } | undefined;

/** A scripted engine process: records the request lines, answers nothing unless told to (or `auto` answers the method). */
class FakeChild implements EngineChild {
  lines: string[] = [];
  stdinEnded = false;
  killed = false;
  exited = false;
  autoExitOnEnd = false;
  /** Answers by method, in a microtask; undefined: no answer. By default an engine with no jobs: `jobsHeld` says 0 held, `info` its meta. */
  auto: Record<string, (req: Req) => Answer> = {
    jobsHeld: () => ({ result: HELD_NONE }),
    info: () => ({ result: { ...META, engine: META } }),
  };
  private outFn: (c: string) => void = () => undefined;
  private errFn: (l: string) => void = () => undefined;
  private exitFn: (c: number | null) => void = () => undefined;
  constructor(readonly pid: number) {}
  write(line: string): void {
    this.lines.push(line.trim());
    const req = JSON.parse(line) as Req;
    const f = req.id > 0 && Object.hasOwn(this.auto, req.method) ? this.auto[req.method] : undefined;
    const a = f?.(req);
    if (a) queueMicrotask(() => { if (this.exited) return; if ('result' in a) this.reply(req.id, a.result); else this.error(req.id, a.error.code, a.error.message); });
  }
  endStdin(): void { this.stdinEnded = true; if (this.autoExitOnEnd) queueMicrotask(() => this.exit(0)); }
  kill(): void { this.killed = true; queueMicrotask(() => this.exit(null)); }
  onStdout(fn: (c: string) => void): void { this.outFn = fn; }
  onStderr(fn: (l: string) => void): void { this.errFn = fn; }
  onExit(fn: (c: number | null) => void): void { this.exitFn = fn; }
  exit(code: number | null): void { if (this.exited) return; this.exited = true; this.exitFn(code); }
  out(s: string): void { this.outFn(s); }
  err(s: string): void { this.errFn(s); }
  ready(over: Record<string, unknown> = {}): void {
    this.out(JSON.stringify({ event: 'engine.ready', data: { protocol: ENGINE_PROTOCOL, ...META, loadMs: 5, ...over } }) + '\n');
  }
  /** The request lines that are calls (not `$/cancel`). */
  reqs(): Req[] { return this.lines.map(l => JSON.parse(l) as Req).filter(r => r.method !== '$/cancel'); }
  cancels(): number[] { return this.lines.map(l => JSON.parse(l) as { method: string; params?: { id: number } }).filter(r => r.method === '$/cancel').map(r => r.params!.id); }
  reply(id: number, result: unknown): void { this.out(JSON.stringify({ id, result }) + '\n'); }
  error(id: number, code: string, message: string): void { this.out(JSON.stringify({ id, error: { code, message } }) + '\n'); }
  /** The request lines of one method. */
  of(method: string): Req[] { return this.reqs().filter(r => r.method === method); }
}

class Clock {
  t = 1_000_000;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  setTimeout = (fn: () => void, ms: number): unknown => { const id = this.next++; this.timers.push({ at: this.t + ms, fn, id }); return id; };
  clearTimeout = (id: unknown): void => { this.timers = this.timers.filter(x => x.id !== id); };
  /** Advances the clock, running due timers in order, letting microtasks settle between them. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const due = this.timers[0];
      if (!due || due.at > end) break;
      this.timers.shift(); this.t = due.at; due.fn();
      await settle();
    }
    this.t = end; await settle();
  }
}
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };

type Tracked<T = unknown> = { done: boolean; ok?: T; err?: Error & { code?: string } };
const track = <T>(p: Promise<T>): Tracked<T> => { const t: Tracked<T> = { done: false }; p.then(v => { t.done = true; t.ok = v; }, (e: Error) => { t.done = true; t.err = e; }); return t; };
const why = (t: Tracked): string => (!t.done ? 'pending' : t.err ? `${String(t.err.code)} "${t.err.message}"` : 'ok');
const unavailable = (t: Tracked, msg: string): boolean => t.done && t.err?.code === 'unavailable' && t.err.message === msg;

function rig() {
  const clock = new Clock();
  const children: FakeChild[] = [];
  const spawns: { args: string[]; env: Record<string, string> }[] = [];
  const logs: string[] = [];
  const s = { rss: 0 as number | null };
  let pid = 4000;
  const deps: FitEngineDeps = {
    spawn: (args, env) => { spawns.push({ args, env }); const c = new FakeChild(pid++); children.push(c); return c; },
    timers: clock, now: () => clock.t, rss: () => s.rss, log: l => logs.push(l),
  };
  const engine = new FitEngine(deps);
  const call = (method: FitMethod = 'evaluate', plugin = 'p.a', timeoutMs = FIT_CALL_MS, params: unknown = { n: 1 }) => track(engine.call(method, params, { pluginId: plugin, timeoutMs }));
  const live = (): FakeChild | undefined => children.filter(c => !c.exited).at(-1);
  /** A call that is answered at once: starts the engine if needed, completes the handshake. */
  const warm = async (): Promise<FakeChild> => { const t = call(); await settle(); const c = live()!; c.ready(); await settle(); c.reply(c.reqs().at(-1)!.id, { ok: 1 }); await settle(); if (!t.done || t.err) throw new Error(`warm-up call: ${why(t)}`); return c; };
  /** Crashes the live process; the call after it starts the next one (callers advance the clock by the back-off first). */
  const crash = async (c: FakeChild, code = 1): Promise<void> => { c.exit(code); await settle(); };
  /** The host's own call of the engine (`jobsHeld`, `jobDrop`). */
  const internal = (method: FitInternalMethod, params?: unknown, timeoutMs = FIT_HELD_MS) => track(engine.internal(method, params, { timeoutMs }));
  return { clock, children, spawns, logs, s, engine, call, internal, live, warm, crash, count: () => children.length };
}

/** The fit methods over this rig's engine, as plugins.ts registers them (the dispatcher is not used: the tests call the job records directly). */
const fitHandle = (engine: FitEngine) => registerFitMethods({ register: () => undefined } as unknown as Dispatcher, engine);

async function main(): Promise<void> {
  const suite = selftest('fitengine');
  const run = async (label: string, fn: () => boolean | string | Promise<boolean | string>) => {
    let r: boolean | string;
    try { r = await fn(); } catch (e) { r = (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? 'threw'; }
    const ok = r === true || r === '';
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${typeof r === 'string' && r ? `: ${r}` : ''}`);
    suite.count(ok);
  };

  await run('FE-start-lazy-spawn-and-handshake', async () => {
    const r = rig();
    await r.clock.advance(60_000);
    if (r.count() !== 0) return 'a process before the first call';
    const t = r.call('evaluate', 'p.a', FIT_CALL_MS, { fit: 1 }); await settle();
    const c = r.live();
    if (r.count() !== 1 || !c) return `${r.count()} spawns after the first call`;
    const sp = r.spawns[0]!;
    if (sp.args.join(' ') !== `engine --mem-cap-mb=${FIT_MEM_CAP_MB}`) return `args ${sp.args.join(' ')}`;
    const keys = Object.keys(sp.env).filter(k => k !== 'SystemRoot');
    if (sp.env.EVECYNO_ENGINE !== '1' || keys.join() !== 'EVECYNO_ENGINE') return `env ${Object.keys(sp.env).join()}`;
    if (c.lines.length !== 0) return 'a request was written before engine.ready';
    c.ready(); await settle();
    const q = c.reqs();
    if (q.length !== 1 || q[0]!.method !== 'evaluate' || typeof q[0]!.id !== 'number' || JSON.stringify(q[0]!.params) !== '{"fit":1}') return `request ${c.lines.join('|')}`;
    c.reply(q[0]!.id, { stats: 1 }); await settle();
    return t.done && !t.err && JSON.stringify(t.ok) === '{"stats":1}' ? true : why(t);
  });

  await run('FE-start-calls-while-starting-wait-and-go-out-in-order', async () => {
    const r = rig();
    const a = r.call('parse'); const b = r.call('hash', 'p.b'); await settle();
    if (r.count() !== 1) return `${r.count()} spawns for two calls`;
    const c = r.live()!;
    if (a.done || b.done) return 'a call settled before the handshake';
    c.ready(); await settle();
    const q = c.reqs();
    if (q.map(x => x.method).join() !== 'parse,hash' || q[1]!.id <= q[0]!.id) return `requests ${c.lines.join('|')}`;
    c.reply(q[1]!.id, 'B'); c.reply(q[0]!.id, 'A'); await settle();
    return a.ok === 'A' && b.ok === 'B' ? true : `replies matched by id: ${String(a.ok)} ${String(b.ok)}`;
  });

  await run('FE-start-timeout-is-a-crash', async () => {
    const r = rig();
    const t = r.call(); await settle();
    const c = r.live()!;
    await r.clock.advance(FIT_START_MS - 1);
    if (c.killed || t.done) return 'killed or settled before FIT_START_MS';
    await r.clock.advance(1);
    if (!c.killed) return 'not killed at FIT_START_MS';
    if (!unavailable(t, STOPPED)) return `waiting call: ${why(t)}`;
    const t2 = r.call(); await settle();
    return r.count() === 2 && !t2.done ? true : `after the first crash the next call must start a process at once: ${r.count()} spawns`;
  });

  await run('FE-handshake-protocol-mismatch-fails-and-stays-failed', async () => {
    const r = rig();
    const t = r.call(); await settle();
    const c = r.live()!;
    c.ready({ protocol: ENGINE_PROTOCOL + 1 }); await settle();
    if (!c.killed) return 'the engine was not killed';
    if (!unavailable(t, FAILED)) return `waiting call: ${why(t)}`;
    const t2 = r.call(); const i = track(r.engine.info('p.a')); await settle();
    await r.clock.advance(3_600_000);
    const t3 = r.call(); await settle();
    return r.count() === 1 && unavailable(t2, FAILED) && unavailable(t3, FAILED) && i.err?.code === 'unavailable' ? true : `spawns ${r.count()}, ${why(t2)}, info ${why(i)}`;
  });

  await run('FE-handshake-engine.failed-event-and-exit-4-fail', async () => {
    const bad: string[] = [];
    {
      const r = rig(); const t = r.call(); await settle();
      const c = r.live()!; c.out('{"event":"engine.failed","data":{"reason":"pack"}}\n'); c.exit(4); await settle();
      const t2 = r.call(); await settle();
      if (!unavailable(t, FAILED) || !unavailable(t2, FAILED) || r.count() !== 1) bad.push(`engine.failed: ${why(t)}, ${why(t2)}, ${r.count()} spawns`);
    }
    {
      const r = rig(); const t = r.call(); await settle();
      r.live()!.exit(4); await settle();
      const t2 = r.call(); await settle();
      if (!unavailable(t, FAILED) || !unavailable(t2, FAILED) || r.count() !== 1) bad.push(`exit 4 while starting: ${why(t)}, ${why(t2)}, ${r.count()} spawns`);
    }
    {
      const r = rig(); const t = r.call(); await settle();
      r.live()!.exit(64); await settle();   // the engine rejected its flags: usage error (EX_USAGE)
      const t2 = r.call(); await settle();
      if (!unavailable(t, FAILED) || !unavailable(t2, FAILED) || r.count() !== 1) bad.push(`exit 64 while starting: ${why(t)}, ${why(t2)}, ${r.count()} spawns`);
    }
    // 2: a Go runtime fatal error (also the Windows Job limit, "out of memory"); 3: the memory watchdog, which can trip while the
    // pack loads. Both are ordinary crashes, back-off, never sticky (memcap contract, docs/platform-notes.md "Fit engine").
    for (const code of [2, 3]) {
      const r = rig(); const t = r.call(); await settle();
      r.live()!.exit(code); await settle();
      const t2 = r.call(); await settle();   // delay 0: the next call starts a new process
      if (!unavailable(t, STOPPED) || r.count() !== 2 || unavailable(t2, FAILED)) bad.push(`exit ${code} while starting: ${why(t)}, ${why(t2)}, ${r.count()} spawns`);
    }
    return bad.join('; ');
  });

  await run('FE-ids-increase-and-replies-match-by-id', async () => {
    const r = rig();
    const c = await r.warm();
    const a = r.call('parse'); const b = r.call('render'); await settle();
    const q = c.reqs().slice(1);
    if (q.length !== 2 || q[1]!.id <= q[0]!.id || q[0]!.id <= 1) return `ids ${q.map(x => x.id).join()}`;
    c.reply(q[1]!.id, 'second'); await settle();
    if (a.done || b.ok !== 'second') return `out-of-order reply: a ${why(a)}, b ${why(b)}`;
    c.reply(q[0]!.id, 'first'); await settle();
    return a.ok === 'first' ? true : why(a);
  });

  await run('FE-reply-result-is-passed-whole-warnings-and-failure-included', async () => {
    const r = rig();
    const c = await r.warm();
    const solve = { status: 'ok', warnings: [{ code: 'officer', group: 'high', index: null, typeId: 9, message: 'm' }, { code: 'capacitor', message: 'c', train: [{ skillTypeId: 3417, level: 4 }] }], extra: { kept: true } };
    const status = { jobId: 'a'.repeat(32), state: 'failed', failure: 'pair 0 (fits[0]): internal: x' };
    const a = r.call('solve'); const b = r.call('jobStatus'); await settle();
    const q = c.reqs().slice(1);
    c.reply(q[0]!.id, solve); c.reply(q[1]!.id, status); await settle();
    return JSON.stringify(a.ok) === JSON.stringify(solve) && JSON.stringify(b.ok) === JSON.stringify(status) ? true : `${why(a)} | ${why(b)}`;
  });

  await run('FE-error-reply-reaches-the-caller-with-its-code', async () => {
    const r = rig();
    const c = await r.warm();
    const a = r.call(); const b = r.call(); await settle();
    const q = c.reqs().slice(1);
    c.error(q[0]!.id, 'bad_params', 'fit.hullTypeId: not a ship in this SDE'); c.error(q[1]!.id, 'internal', 'boom'); await settle();
    const ea = a.err as FitEngineError | undefined; const eb = b.err as FitEngineError | undefined;
    return ea instanceof FitEngineError && ea.code === 'bad_params' && ea.message === 'fit.hullTypeId: not a ship in this SDE' && eb instanceof FitEngineError && eb.code === 'internal'
      ? true : `${why(a)} | ${why(b)}`;
  });

  await run('FE-timeout-sends-cancel-and-the-late-reply-is-dropped', async () => {
    const r = rig();
    const c = await r.warm();
    const slow = r.call('evaluate'); await settle();
    const id = c.reqs().at(-1)!.id;
    await r.clock.advance(FIT_CALL_MS - 1);
    if (slow.done) return 'timed out early';
    await r.clock.advance(1);
    if (slow.err?.code !== 'timeout' || slow.err.message !== 'fit: timed out') return `timeout call: ${why(slow)}`;
    if (c.cancels().join() !== String(id)) return `cancels ${c.cancels().join()} want ${id}; lines ${c.lines.join('|')}`;
    const cancel = JSON.parse(c.lines.at(-1)!) as { id: number; method: string };
    if (cancel.id !== 0 || cancel.method !== '$/cancel') return `cancel line ${c.lines.at(-1)}`;
    const other = r.call('hash'); await settle();
    c.reply(id, 'late'); await settle();   // a late answer: dropped, no kill, no effect on the other call
    c.reply(c.reqs().at(-1)!.id, 'fresh'); await settle();
    return !c.killed && !c.exited && other.ok === 'fresh' && slow.err?.code === 'timeout' ? true : `killed ${c.killed}, other ${why(other)}`;
  });

  await run('FE-timeout-counts-from-dispatch-including-the-start-wait', async () => {
    const r = rig();
    const t = r.call('evaluate'); await settle();
    const c = r.live()!;
    await r.clock.advance(10_000); c.ready(); await settle();
    await r.clock.advance(FIT_CALL_MS - 10_000 - 1);
    if (t.done) return 'timed out early';
    await r.clock.advance(1);
    if (t.err?.code !== 'timeout') return `at 30 s from dispatch: ${why(t)}`;
    // a call whose own timeout passes before the handshake is never sent
    const r2 = rig();
    const t2 = r2.call('evaluate', 'p.a', 1_000); await settle();
    const c2 = r2.live()!;
    await r2.clock.advance(1_000);
    c2.ready(); await settle();
    return t2.err?.code === 'timeout' && c2.reqs().length === 0 ? true : `timed out while starting: ${why(t2)}, ${c2.reqs().length} requests sent`;
  });

  await run('FE-idle-stops-the-engine-and-the-next-call-starts-a-new-one', async () => {
    const r = rig();
    const c = await r.warm();
    await r.clock.advance(FIT_IDLE_MS - 1);
    if (c.stdinEnded) return 'stdin closed before FIT_IDLE_MS';
    await r.clock.advance(1);
    if (!c.stdinEnded || c.killed) return `at FIT_IDLE_MS: stdinEnded ${c.stdinEnded}, killed ${c.killed}`;
    await r.clock.advance(FIT_STOP_KILL_MS - 1);
    if (c.killed) return 'killed before FIT_STOP_KILL_MS';
    await r.clock.advance(1);
    if (!c.killed) return 'not killed FIT_STOP_KILL_MS after the stdin close';
    const t = r.call(); await settle();
    return r.count() === 2 && !t.done ? true : `${r.count()} spawns`;
  });

  await run('FE-idle-an-engine-that-exits-on-stdin-close-is-not-killed-and-the-exit-is-no-crash', async () => {
    const r = rig();
    const c = await r.warm(); c.autoExitOnEnd = true;
    await r.clock.advance(FIT_IDLE_MS); await r.clock.advance(FIT_STOP_KILL_MS * 2);
    if (c.killed || !c.exited) return `killed ${c.killed}, exited ${c.exited}`;
    // five idle stops in a row must never count toward the give-up
    for (let i = 0; i < 6; i++) { const w = await r.warm(); w.autoExitOnEnd = true; await r.clock.advance(FIT_IDLE_MS + 10); }
    const t = r.call(); await settle();
    return !t.done && r.live() !== undefined ? true : `after six idle stops: ${why(t)}`;
  });

  await run('FE-idle-a-call-in-flight-and-a-new-call-reset-the-timer-info-does-not', async () => {
    const r = rig();
    const c = await r.warm();
    // its own timeout is longer than the idle time, so it is still in flight when FIT_IDLE_MS has passed
    const slow = r.call('evaluate', 'p.a', 2 * FIT_IDLE_MS); await settle();
    await r.clock.advance(FIT_IDLE_MS + 1_000);
    if (c.stdinEnded) return 'stopped with a call in flight';
    c.reply(c.reqs().at(-1)!.id, 1); await settle();
    await r.clock.advance(FIT_IDLE_MS - 1_000);
    if (c.stdinEnded) return 'the idle time did not restart when the call settled';
    const i = track(r.engine.info('p.a')); await settle();
    if (i.err) return `info: ${why(i)}`;
    await r.clock.advance(2_000);
    return c.stdinEnded && slow.done ? true : 'info kept the process alive';
  });

  await run('FE-idle-a-call-during-stopping-waits-for-the-exit-then-uses-a-new-process', async () => {
    const r = rig();
    const c = await r.warm();
    await r.clock.advance(FIT_IDLE_MS);
    if (!c.stdinEnded) return 'not stopping';
    const t = r.call(); await settle();
    if (r.count() !== 1) return 'a second process while the first is stopping';
    c.exit(0); await settle();
    if (r.count() !== 2) return `${r.count()} spawns after the exit`;
    const n = r.live()!; n.ready(); await settle(); n.reply(n.reqs().at(-1)!.id, 'new'); await settle();
    return t.ok === 'new' ? true : why(t);
  });

  await run('FE-crash-in-flight-and-waiting-calls-get-unavailable-and-the-next-call-restarts', async () => {
    const r = rig();
    const c = await r.warm();
    const a = r.call(); const b = r.call('hash', 'p.b'); await settle();
    await r.crash(c, 137);
    if (!unavailable(a, STOPPED) || !unavailable(b, STOPPED)) return `${why(a)} | ${why(b)}`;
    const t = r.call(); await settle();
    if (r.count() !== 2) return `${r.count()} spawns, want a restart at once (delay 0)`;
    const n = r.live()!; n.ready(); await settle(); n.reply(n.reqs().at(-1)!.id, 'again'); await settle();
    return t.ok === 'again' ? true : why(t);
  });

  await run('FE-crash-waiting-calls-during-a-start-get-unavailable', async () => {
    const r = rig();
    const t = r.call(); await settle();
    r.live()!.exit(1); await settle();
    return unavailable(t, STOPPED) ? true : why(t);
  });

  await run('FE-backoff-0-1-5-30-seconds', async () => {
    const r = rig();
    const bad: string[] = [];
    let c = await r.warm();
    for (let n = 1; n <= 4; n++) {
      await r.crash(c);
      const delay = FIT_RESTART_MS[Math.min(n - 1, 3)]!;
      if (delay > 0) {
        const t = r.call(); await settle();
        if (!unavailable(t, RESTARTING)) bad.push(`crash ${n}: during the back-off ${why(t)}`);
        const i = track(r.engine.info('p.a')); await settle();
        if (i.err?.code !== 'unavailable') bad.push(`crash ${n}: info during the back-off ${why(i)}`);
        await r.clock.advance(delay - 1);
        const t2 = r.call(); await settle();
        if (!unavailable(t2, RESTARTING)) bad.push(`crash ${n}: 1 ms early ${why(t2)}`);
        await r.clock.advance(1);
      }
      const before = r.count();
      c = await r.warm();
      if (r.count() !== before + 1) bad.push(`crash ${n}: no restart after ${delay} ms`);
    }
    return bad.join('; ');
  });

  await run('FE-giveup-five-exits-in-ten-minutes-fail-until-the-oldest-leaves-the-window', async () => {
    const r = rig();
    const t0 = r.clock.t;
    let c = await r.warm();
    for (let n = 1; n <= 4; n++) { await r.crash(c); await r.clock.advance(FIT_RESTART_MS[Math.min(n - 1, 3)]!); c = await r.warm(); }
    await r.crash(c);                                 // the fifth exit
    const spawns = r.count();
    const t = r.call(); await settle();
    if (!unavailable(t, FAILED)) return `after five exits: ${why(t)}`;
    await r.clock.advance(t0 + FIT_GIVE_UP_WINDOW_MS - 1_000 - r.clock.t);
    const t2 = r.call(); await settle();
    if (!unavailable(t2, FAILED) || r.count() !== spawns) return `just before the window ends: ${why(t2)}`;
    await r.clock.advance(3_000);
    const t3 = r.call(); await settle();
    return r.count() === spawns + 1 && !t3.done ? true : `after the oldest exit left the window: ${r.count() - spawns} new spawns, ${why(t3)}`;
  });

  await run('FE-giveup-exits-outside-the-window-do-not-count', async () => {
    const r = rig();
    let c = await r.warm();
    for (let n = 1; n <= 4; n++) { await r.crash(c); await r.clock.advance(FIT_RESTART_MS[Math.min(n - 1, 3)]!); c = await r.warm(); }
    await r.clock.advance(FIT_GIVE_UP_WINDOW_MS + 60_000);
    // the live process idled out meanwhile; start another one, crash it: one exit in the window, delay 0
    c = await r.warm();
    await r.crash(c);
    const before = r.count();
    const t = r.call(); await settle();
    if (!(r.count() === before + 1 && !t.done)) return `fifth exit after the window: ${why(t)}, ${r.count() - before} new spawns`;
    // a second crash of the new process: two exits in the window, so the 1 s back-off (a never-pruned list would count six and give up)
    await r.crash(r.live()!);
    const t2 = r.call(); await settle();
    if (!unavailable(t2, RESTARTING) || r.count() !== before + 1) return `second exit after the window: ${why(t2)}, ${r.count() - before - 1} extra spawns`;
    // five rapid crashes after another window: failed
    await r.clock.advance(FIT_GIVE_UP_WINDOW_MS + 60_000);
    for (let n = 1; n <= 5; n++) { c = await r.warm(); await r.crash(c); if (n < 5) await r.clock.advance(FIT_RESTART_MS[Math.min(n - 1, 3)]!); }
    const spawns = r.count();
    const t3 = r.call(); await settle();
    return unavailable(t3, FAILED) && r.count() === spawns ? true : `five rapid crashes after the window: ${why(t3)}`;
  });

  await run('FE-rss-backstop-kills-over-1.25-times-the-cap', async () => {
    const r = rig();
    const c = await r.warm();
    r.s.rss = Math.floor(1.25 * FIT_MEM_CAP_MB * MIB) - MIB;
    await r.clock.advance(FIT_RSS_POLL_MS * 3);
    if (c.killed) return 'killed under 1.25 x the cap';
    const slow = r.call(); await settle();
    r.s.rss = Math.floor(1.25 * FIT_MEM_CAP_MB * MIB) + MIB;
    await r.clock.advance(FIT_RSS_POLL_MS);
    if (!c.killed) return 'not killed over 1.25 x the cap after one poll';
    if (!unavailable(slow, STOPPED)) return `in-flight call: ${why(slow)}`;
    // an unknown RSS (null: not Linux) never kills
    const r2 = rig(); const c2 = await r2.warm(); r2.s.rss = null;
    await r2.clock.advance(FIT_RSS_POLL_MS * 5);
    return !c2.killed ? true : 'killed with an unknown RSS';
  });

  await run('FE-line-a-line-split-over-chunks-is-reassembled-several-lines-in-one-chunk-work', async () => {
    const r = rig();
    const c = await r.warm();
    const a = r.call(); const b = r.call(); await settle();
    const q = c.reqs().slice(1);
    const big = 'x'.repeat(1_000_000);
    const l1 = JSON.stringify({ id: q[0]!.id, result: big }) + '\n';
    c.out(l1.slice(0, 300_000)); c.out(l1.slice(300_000, 900_000)); await settle();
    if (a.done) return 'settled before the line was complete';
    c.out(l1.slice(900_000) + JSON.stringify({ id: q[1]!.id, result: 'two' }) + '\n'); await settle();
    return a.ok === big && b.ok === 'two' && !c.killed ? true : `${why(a)} | ${why(b)} killed ${c.killed}`;
  });

  await run('FE-line-over-the-cap-kills-the-engine-and-fails-the-calls', async () => {
    const bad: string[] = [];
    for (const withNewline of [false, true]) {
      const r = rig(); const c = await r.warm(); const t = r.call(); await settle();
      c.out('x'.repeat(FIT_MAX_LINE + 1) + (withNewline ? '\n' : '')); await settle();
      if (!c.killed) bad.push(`newline ${withNewline}: not killed`);
      if (!unavailable(t, STOPPED)) bad.push(`newline ${withNewline}: ${why(t)}`);
    }
    return bad.join('; ');
  });

  // The engine reads request lines up to 4 MiB and one longer line used to stop it (every call in flight and every job of every plugin).
  // The host refuses params over FIT_MAX_REQUEST_PARAMS (UTF-8 bytes of their JSON) with `too_large`: nothing is written, nothing starts, the process and
  // its generation stay. A C0 control is six bytes in JSON, so 1 MiB of U+0001 is 6 MiB; 'é' is two bytes for one UTF-16 unit, so the exact count decides.
  await run('FE-request-params-over-the-cap-are-too_large-never-written-and-the-generation-stays', async () => {
    const bad: string[] = [];
    const TOO_LARGE = 'params: the request is larger than the fitting engine takes';
    const cold = rig();
    const t0 = cold.call('parse', 'p.a', FIT_CALL_MS, { text: '\u0001'.repeat(MIB) }); await settle();
    if (!(t0.done && t0.err?.code === 'too_large' && t0.err.message === TOO_LARGE) || cold.count() !== 0) bad.push(`stopped engine: ${why(t0)}, ${cold.count()} spawns`);
    const r = rig();
    const c = await r.warm();
    const gen = r.engine.generation();
    let written = c.lines.length;
    const asciiAt = (n: number) => ({ text: 'a'.repeat(n - '{"text":""}'.length) });   // JSON of exactly n bytes
    const twoByte = (n: number) => ({ text: 'é'.repeat((n - '{"text":""}'.length) / 2) });  // n - 11 even: exactly n bytes
    for (const [name, params] of [['1 MiB of U+0001', { text: '\u0001'.repeat(MIB) }], ['cap + 1 ASCII', asciiAt(FIT_MAX_REQUEST_PARAMS + 1)],
      ['cap + 1 in two-byte characters', twoByte(FIT_MAX_REQUEST_PARAMS + 1)]] as const) {
      const t = r.call('parse', 'p.a', FIT_CALL_MS, params); await settle();
      if (!(t.done && t.err?.code === 'too_large' && t.err.message === TOO_LARGE)) bad.push(`${name}: ${why(t)}`);
    }
    if (c.lines.length !== written) bad.push(`${c.lines.length - written} lines written for refused calls`);
    if (c.killed || r.engine.generation() !== gen || r.count() !== 1) bad.push(`killed ${c.killed}, generation ${String(r.engine.generation())} (was ${String(gen)}), ${r.count()} spawns`);
    for (const [name, params] of [['the cap in ASCII', asciiAt(FIT_MAX_REQUEST_PARAMS)], ['one under the cap in two-byte characters', twoByte(FIT_MAX_REQUEST_PARAMS - 1)]] as const) {
      const t = r.call('parse', 'p.a', FIT_CALL_MS, params); await settle();
      const req = c.reqs().at(-1)!;
      if (c.lines.length !== written + 1 || req.method !== 'parse') { bad.push(`${name}: not written`); continue; }
      c.reply(req.id, { fits: [] }); await settle();
      if (!t.done || t.err) bad.push(`${name}: ${why(t)}`);
      written++;
    }
    return bad.join('; ');
  });

  await run('FE-line-a-non-JSON-line-or-an-unknown-shape-kills-the-engine', async () => {
    const bad: string[] = [];
    for (const line of ['not json at all', '{"id":', '{"foo":1}', '{"event":"engine.unknown","data":{}}', '[1,2]']) {
      const r = rig(); const c = await r.warm(); const t = r.call(); await settle();
      c.out(line + '\n'); await settle();
      if (!c.killed) bad.push(`"${line}": not killed`);
      else if (!unavailable(t, STOPPED)) bad.push(`"${line}": ${why(t)}`);
    }
    return bad.join('; ');
  });

  await run('FE-line-a-reply-for-an-id-nobody-waits-for-is-dropped', async () => {
    const r = rig();
    const c = await r.warm();
    c.reply(99_999, 'ghost'); await settle();
    const t = r.call(); await settle(); c.reply(c.reqs().at(-1)!.id, 'real'); await settle();
    return !c.killed && t.ok === 'real' ? true : `killed ${c.killed}, ${why(t)}`;
  });

  await run('FE-stderr-lines-go-to-the-log-with-a-prefix', async () => {
    const r = rig();
    const c = await r.warm();
    c.err('engine memory cap reached');
    return r.logs.includes('engine: engine memory cap reached') ? true : `logs ${JSON.stringify(r.logs)}`;
  });

  await run('FE-forget-cancels-that-plugins-calls-and-leaves-the-others', async () => {
    const r = rig();
    const c = await r.warm();
    const a1 = r.call('parse', 'p.a'); const a2 = r.call('hash', 'p.a'); const b = r.call('render', 'p.b'); await settle();
    const q = c.reqs().slice(1);
    r.engine.forget('p.a'); await settle();
    const want = [q[0]!.id, q[1]!.id].sort().join();
    if (c.cancels().sort().join() !== want) return `cancels ${c.cancels().join()} want ${want}`;
    if (c.stdinEnded || c.killed) return 'the process was stopped';
    c.reply(q[0]!.id, 'late'); c.reply(q[1]!.id, 'late'); c.reply(q[2]!.id, 'B'); await settle();
    void a1; void a2;
    return b.ok === 'B' && !c.killed ? true : `other plugin's call: ${why(b)}`;
  });

  await run('FE-forget-a-waiting-call-is-never-sent', async () => {
    const r = rig();
    const a = r.call('parse', 'p.a'); const b = r.call('hash', 'p.b'); await settle();
    r.engine.forget('p.a');
    const c = r.live()!; c.ready(); await settle();
    void a;
    return c.reqs().map(x => x.method).join() === 'hash' && b.done === false ? true : `sent ${c.reqs().map(x => x.method).join()}`;
  });

  await run('FE-stopAll-closes-stdin-kills-after-1s-fails-calls-and-never-restarts', async () => {
    const r = rig();
    const c = await r.warm();
    const slow = r.call(); await settle();
    const p = r.engine.stopAll(); let resolved = false; void p.then(() => { resolved = true; });
    await settle();
    if (!c.stdinEnded) return 'stdin not closed';
    await r.clock.advance(FIT_QUIT_MS - 1);
    if (c.killed || resolved) return 'killed or resolved before FIT_QUIT_MS';
    await r.clock.advance(1);
    if (!c.killed) return 'not killed after FIT_QUIT_MS';
    await settle();
    if (!resolved) return 'stopAll did not resolve after the exit';
    if (!unavailable(slow, STOPPED) && slow.err?.code !== 'unavailable') return `in-flight call: ${why(slow)}`;
    const t = r.call(); await settle(); await r.clock.advance(3_600_000);
    return r.count() === 1 && t.err?.code === 'unavailable' ? true : `after stopAll: ${r.count()} spawns, ${why(t)}`;
  });

  await run('FE-stopAll-an-engine-that-exits-on-stdin-close-is-not-killed', async () => {
    const r = rig();
    const c = await r.warm(); c.autoExitOnEnd = true;
    await r.engine.stopAll();
    return !c.killed && c.exited ? true : `killed ${c.killed}, exited ${c.exited}`;
  });

  await run('FE-stopAll-in-backoff-and-when-stopped-resolves-and-nothing-restarts', async () => {
    const bad: string[] = [];
    {
      const r = rig(); let c = await r.warm(); await r.crash(c); await r.clock.advance(0); c = await r.warm(); await r.crash(c);   // second exit: 1 s back-off
      await r.engine.stopAll(); const n = r.count();
      await r.clock.advance(120_000); const t = r.call(); await settle();
      if (r.count() !== n || t.err?.code !== 'unavailable') bad.push(`backoff: ${r.count() - n} spawns, ${why(t)}`);
    }
    {
      const r = rig(); await r.engine.stopAll();
      const t = r.call(); const i = track(r.engine.info('p.a')); await settle();
      if (r.count() !== 0 || t.err?.code !== 'unavailable' || i.err?.code !== 'unavailable') bad.push(`stopped: ${r.count()} spawns, ${why(t)}, info ${why(i)}`);
    }
    return bad.join('; ');
  });

  await run('FE-info-with-no-meta-starts-the-engine-and-waits-for-the-handshake', async () => {
    const r = rig();
    const i = track<FitInfo>(r.engine.info('p.a')); await settle();
    if (r.count() !== 1 || i.done) return `${r.count()} spawns, ${why(i)}`;
    r.live()!.ready(); await settle();
    const want = { ...META, state: 'ready', engine: META };
    return JSON.stringify(Object.entries(i.ok ?? {}).sort()) === JSON.stringify(Object.entries(want).sort()) ? true : JSON.stringify(i.ok ?? why(i));
  });

  await run('FE-info-with-known-meta-answers-from-it-without-a-process', async () => {
    const r = rig();
    const c = await r.warm();
    await r.clock.advance(FIT_IDLE_MS); await r.clock.advance(FIT_STOP_KILL_MS); await settle();
    if (!c.exited) return 'the engine did not stop';
    const n = r.count();
    const i = track<FitInfo>(r.engine.info('p.a')); await settle();
    return i.ok?.state === 'ready' && i.ok.sdeVersion === META.sdeVersion && i.ok.engine.hashVersion === 1 && r.count() === n ? true : `${why(i)}, ${r.count() - n} spawns`;
  });

  await run('FE-info-while-starting-says-starting', async () => {
    const r = rig();
    const c = await r.warm(); await r.crash(c);
    const t = r.call(); await settle();                  // second process, handshake not done
    const i = track<FitInfo>(r.engine.info('p.a')); await settle();
    void t;
    return i.ok?.state === 'starting' && i.ok.version === META.version ? true : why(i);
  });

  await run('FE-info-in-failed-rejects-unavailable', async () => {
    const r = rig();
    const t = r.call(); await settle(); r.live()!.ready({ protocol: 99 }); await settle(); void t;
    const i = track(r.engine.info('p.a')); await settle();
    return i.err?.code === 'unavailable' ? true : why(i);
  });

  // ---- Jobs: the host's own calls and the idle hold -------------------------------------------------------------------

  await run('FE-internal-calls-outside-idle', async () => {
    const bad: string[] = [];
    {
      // No live process: refused at once, and never a start (stopped, then starting before the handshake).
      const r = rig();
      const a = r.internal('jobsHeld'); const b = r.internal('jobDrop', { jobId: JOB }); await settle();
      if (r.count() !== 0 || a.err?.code !== 'unavailable' || b.err?.code !== 'unavailable') bad.push(`stopped: ${r.count()} spawns, ${why(a)}, ${why(b)}`);
      const t = r.call(); await settle();
      const c = r.live()!;
      const s = r.internal('jobDrop', { jobId: JOB }); await settle();
      if (s.err?.code !== 'unavailable' || c.lines.length !== 0 || r.count() !== 1) bad.push(`starting: ${why(s)}, ${c.lines.length} lines, ${r.count()} spawns`);
      void t;
    }
    {
      // Only the host's two names; a plugin call never reaches them.
      const r = rig(); const c = await r.warm();
      const x = r.internal('evaluate' as FitInternalMethod, {});
      const y = r.call('jobsHeld' as FitMethod); const z = r.call('jobDrop' as FitMethod, 'p.a', FIT_CALL_MS, { jobId: JOB }); await settle();
      if (x.err?.code !== 'bad_params' || y.err?.code !== 'bad_params' || z.err?.code !== 'bad_params' || c.reqs().length !== 1) bad.push(`names: ${why(x)}, ${why(y)}, ${why(z)}, ${c.reqs().length} requests`);
    }
    {
      // Sent at 100 s and answered at 150 s: the hold check still comes at FIT_IDLE_MS from the last plugin call (neither cleared nor armed again).
      const r = rig(); const c = await r.warm();
      await r.clock.advance(100_000);
      const d = r.internal('jobDrop', { jobId: JOB }, 400_000); await settle();
      const q = c.reqs().at(-1)!;
      if (q.method !== 'jobDrop' || JSON.stringify(q.params) !== `{"jobId":"${JOB}"}`) bad.push(`request ${c.lines.at(-1)}`);
      await r.clock.advance(50_000);
      c.reply(q.id, { jobId: JOB, dropped: true }); await settle();
      if (!d.done || d.err || (d.ok as { dropped?: boolean }).dropped !== true) bad.push(`jobDrop: ${why(d)}`);
      await r.clock.advance(FIT_IDLE_MS - 150_000 - 1);
      if (c.of('jobsHeld').length !== 0) bad.push('the hold check came early');
      await r.clock.advance(1);
      if (c.of('jobsHeld').length !== 1 || !c.stdinEnded) bad.push(`at FIT_IDLE_MS from the last plugin call: ${c.of('jobsHeld').length} checks, stdinEnded ${c.stdinEnded}`);
    }
    {
      // One in flight at the idle time does not hold the engine; the stop fails it.
      const r = rig(); const c = await r.warm();
      const d = r.internal('jobDrop', { jobId: JOB }, 4 * FIT_IDLE_MS); await settle();
      await r.clock.advance(FIT_IDLE_MS);
      if (!c.stdinEnded) bad.push('an internal call in flight held the engine');
      await r.clock.advance(FIT_STOP_KILL_MS);
      if (!unavailable(d, STOPPED)) bad.push(`in flight at the stop: ${why(d)}`);
    }
    return bad.join('; ');
  });

  await run('FE-job-idle-hold', async () => {
    const r = rig(); const c = await r.warm();
    const seen: unknown[] = []; r.engine.onJobsHeld(x => seen.push(x));
    const fed = (): number => seen.length;
    const done = { held: 1, jobs: [{ jobId: JOB, state: 'done', unread: 3, expiresAt: r.clock.t + 20 * 60_000 }] };
    c.auto.jobsHeld = () => ({ result: done });
    await r.clock.advance(FIT_IDLE_MS - 1);
    if (c.of('jobsHeld').length !== 0) return 'a hold check before FIT_IDLE_MS';
    await r.clock.advance(1);
    const q = c.of('jobsHeld');
    if (q.length !== 1 || q[0]!.params !== undefined) return `hold check: ${c.lines.at(-1)}`;
    if (c.stdinEnded) return 'stopped with unread results held';
    if (fed() !== 1 || JSON.stringify(seen[0]) !== JSON.stringify(done)) return `the answer fed to the job records: ${JSON.stringify(seen)}`;
    // The expiry is 15 minutes away: the next check comes FIT_IDLE_MS later. The plugin read every result meanwhile: an explicit 0 stops it.
    await r.clock.advance(FIT_IDLE_MS - 1);
    if (c.of('jobsHeld').length !== 1) return 'the second check came early';
    c.auto.jobsHeld = () => ({ result: { held: 0, jobs: [{ jobId: JOB, state: 'done', unread: 0, expiresAt: done.jobs[0]!.expiresAt }] } });
    await r.clock.advance(1);
    if (c.of('jobsHeld').length !== 2 || !c.stdinEnded) return `after an explicit 0: ${c.of('jobsHeld').length} checks, stdinEnded ${c.stdinEnded}`;
    if (fed() !== 2) return `${fed()} answers fed`;
    // A plugin call while the check is out: an explicit 0 does not stop the engine; the idle time runs again from the call's end.
    const r2 = rig(); const c2 = await r2.warm();
    let check: Req | undefined;
    c2.auto.jobsHeld = req => { check = req; return undefined; };
    await r2.clock.advance(FIT_IDLE_MS);
    if (!check) return 'no hold check in the second engine';
    c2.auto.jobsHeld = () => ({ result: HELD_NONE });
    const t = r2.call('hash'); await settle();
    const callId = c2.reqs().at(-1)!.id;
    c2.reply(check.id, HELD_NONE); await settle();
    if (c2.stdinEnded) return 'stopped with a plugin call in flight';
    await r2.clock.advance(1_000);
    c2.reply(callId, 'h'); await settle();
    if (t.ok !== 'h') return `the call: ${why(t)}`;
    await r2.clock.advance(FIT_IDLE_MS - 1);
    if (c2.stdinEnded) return 'stopped before FIT_IDLE_MS from the call';
    await r2.clock.advance(1);
    return c2.stdinEnded ? true : 'not stopped FIT_IDLE_MS after the call';
  });

  await run('FE-job-idle-rearm-running', async () => {
    const r = rig(); const c = await r.warm();
    // A queued or a running job has no expiry: the check comes again at FIT_IDLE_MS. A tombstone is listed (its expiry passed) and never counted.
    const answers = [
      { held: 1, jobs: [{ jobId: JOB, state: 'queued', unread: 0 }] },
      { held: 1, jobs: [{ jobId: JOB, state: 'running', unread: 0 }] },
      { held: 1, jobs: [{ jobId: JOB, state: 'running', unread: 4 }, { jobId: 'b'.repeat(32), state: 'expired', unread: 7, expiresAt: r.clock.t - 60_000 }] },
      { held: 1, jobs: [{ jobId: JOB, state: 'running', unread: 9 }] },
    ];
    for (const [n, a] of answers.entries()) {
      c.auto.jobsHeld = () => ({ result: a });
      await r.clock.advance(FIT_IDLE_MS - 1);
      if (c.of('jobsHeld').length !== n) return `check ${n + 1} came early (${c.of('jobsHeld').length} checks)`;
      await r.clock.advance(1);
      if (c.of('jobsHeld').length !== n + 1) return `check ${n + 1} not at FIT_IDLE_MS`;
      if (c.stdinEnded) return `stopped at check ${n + 1} with a ${a.jobs[0]!.state} job`;
    }
    c.auto.jobsHeld = () => ({ result: { held: 0, jobs: [{ jobId: 'b'.repeat(32), state: 'expired', unread: 7, expiresAt: r.clock.t - 60_000 }] } });
    await r.clock.advance(FIT_IDLE_MS);
    return c.stdinEnded ? true : 'not stopped when only a tombstone is left';
  });

  await run('FE-job-held-timeout-rearms', async () => {
    const r = rig(); const c = await r.warm();
    const checks = () => c.of('jobsHeld').length;
    // 1: no answer. After FIT_HELD_MS it is cancelled and the timer re-arms.
    c.auto.jobsHeld = () => undefined;
    await r.clock.advance(FIT_IDLE_MS);
    if (checks() !== 1) return `${checks()} checks at FIT_IDLE_MS`;
    const id1 = c.of('jobsHeld')[0]!.id;
    await r.clock.advance(FIT_HELD_MS - 1);
    if (c.cancels().length !== 0) return 'cancelled before FIT_HELD_MS';
    await r.clock.advance(1);
    if (c.cancels().join() !== String(id1)) return `cancels ${c.cancels().join()}, want ${id1}`;
    if (c.stdinEnded) return 'stopped after one check without an answer';
    // 2: an error answer; 3: a valid answer resets the count.
    c.auto.jobsHeld = () => ({ error: { code: 'internal', message: 'boom' } });
    await r.clock.advance(FIT_IDLE_MS);
    if (checks() !== 2 || c.stdinEnded) return `after an error answer: ${checks()} checks, stdinEnded ${c.stdinEnded}`;
    c.auto.jobsHeld = () => ({ result: { held: 1, jobs: [{ jobId: JOB, state: 'running', unread: 0 }] } });
    await r.clock.advance(FIT_IDLE_MS);
    if (checks() !== 3 || c.stdinEnded) return `after a valid answer: ${checks()} checks, stdinEnded ${c.stdinEnded}`;
    // 4: a malformed answer, 5: no answer: still alive. 6: no answer, the third failure in a row: stopped as broken.
    c.auto.jobsHeld = () => ({ result: { jobs: [] } });
    await r.clock.advance(FIT_IDLE_MS);
    c.auto.jobsHeld = () => undefined;
    await r.clock.advance(FIT_IDLE_MS + FIT_HELD_MS);
    if (checks() !== 5 || c.stdinEnded) return `after ${FIT_HELD_FAILS - 1} failures in a row: ${checks()} checks, stdinEnded ${c.stdinEnded}`;
    await r.clock.advance(FIT_IDLE_MS + FIT_HELD_MS - 1);
    if (checks() !== 6 || c.stdinEnded) return `before the third timeout: ${checks()} checks, stdinEnded ${c.stdinEnded}`;
    await r.clock.advance(1);
    if (!c.stdinEnded) return `not stopped after ${FIT_HELD_FAILS} failed checks in a row`;
    return r.logs.some(l => l.startsWith('fit engine: ') && l.includes('hold check')) ? true : `log ${JSON.stringify(r.logs)}`;
  });

  await run('FE-job-retention', async () => {
    const r = rig();
    const handle = fitHandle(r.engine);
    const start = track(handle.jobs.start('p.a', { spec: 1 })); await settle();
    const c = r.live()!; c.ready(); await settle();
    const q = c.reqs().at(-1)!;
    if (q.method !== 'jobStart') return `request ${c.lines.join('|')}`;
    // The job runs 10 s and ends with 5 results nobody reads; the engine keeps them RETENTION_MS, then lists a tombstone.
    const endedAt = r.clock.t + 10_000;
    const expiresAt = endedAt + RETENTION_MS;
    c.auto.jobsHeld = () => ({ result: r.clock.t < endedAt ? { held: 1, jobs: [{ jobId: JOB, state: 'running', unread: 0 }] }
      : r.clock.t < expiresAt ? { held: 1, jobs: [{ jobId: JOB, state: 'done', unread: 5, expiresAt }] }
        : { held: 0, jobs: [{ jobId: JOB, state: 'expired', unread: 5, expiresAt }] } });
    c.reply(q.id, { jobId: JOB, pairs: 5, estimateMs: 9_000, engine: META }); await settle();
    if (!start.done || start.err) return `jobStart: ${why(start)}`;
    // Checks at 300 s ... 1,800 s (still held), then one at the expiry + 1 s: held 0, stopped.
    await r.clock.advance(expiresAt + 1_000 - 1 - r.clock.t);
    if (c.stdinEnded) return `stopped before the retention ended (${c.of('jobsHeld').length} checks)`;
    const before = c.of('jobsHeld').length;
    await r.clock.advance(1);
    if (!c.stdinEnded) return `not stopped 1 s after the retention ended (${c.of('jobsHeld').length} checks)`;
    if (before !== 6 || c.of('jobsHeld').length !== 7) return `${before} checks before the expiry, ${c.of('jobsHeld').length} in all (want 6 and 7)`;
    await r.clock.advance(FIT_STOP_KILL_MS);
    // The process is gone: the host answers from what the last check said (expired, 5 unread).
    const st = track(handle.jobs.status('p.a', { jobId: JOB })); await settle();
    const s = st.ok as { state?: string; unread?: number } | undefined;
    return s?.state === 'expired' && s.unread === 5 && r.count() === 1 ? true : `after the stop: ${JSON.stringify(st.ok) ?? why(st)}, ${r.count()} spawns`;
  });

  await run('FE-job-survives-forget', async () => {
    const r = rig();
    const handle = fitHandle(r.engine);
    const c = await r.warm();
    const st = track(handle.jobs.start('p.a', { spec: 1 })); await settle();
    c.reply(c.reqs().at(-1)!.id, { jobId: JOB, pairs: 2, estimateMs: 700, engine: META }); await settle();
    if (!st.done || st.err) return `jobStart: ${why(st)}`;
    // A page and a status call of the job in flight when the page stops: neither is cancelled, the job is not dropped, the engine stays.
    const page = track(handle.jobs.page('p.a', { jobId: JOB, limit: 10 }));
    const status = track(handle.jobs.status('p.a', { jobId: JOB }));
    const other = r.call('evaluate', 'p.a'); await settle();
    const q = c.reqs().slice(-3);
    handle.forget('p.a'); await settle();
    if (c.cancels().join() !== String(q[2]!.id)) return `cancels ${c.cancels().join()}, want only the evaluate (${q[2]!.id})`;
    if (c.of('jobDrop').length !== 0 || c.stdinEnded || c.killed) return 'forget dropped the job or stopped the engine';
    if (!unavailable(other, STOPPED)) return `the plugin's other call: ${why(other)}`;
    c.reply(q[0]!.id, { results: [], cursor: 'c1', engine: META });
    c.reply(q[1]!.id, { jobId: JOB, state: 'running', total: 2, done: 1, unread: 1 }); await settle();
    if (!page.done || page.err || !status.done || status.err) return `in flight at the forget: page ${why(page)}, status ${why(status)}`;
    // The page comes back: the record is still there, and its job answers.
    if (handle.jobs.count('p.a') !== 1) return `${handle.jobs.count('p.a')} records after the forget`;
    const again = track(handle.jobs.status('p.a', { jobId: JOB })); await settle();
    c.reply(c.reqs().at(-1)!.id, { jobId: JOB, state: 'done', total: 2, done: 2, unread: 2 }); await settle();
    return (again.ok as { state?: string } | undefined)?.state === 'done' ? true : `after the page came back: ${why(again)}`;
  });

  await run('FE-job-start-during-forget', async () => {
    const bad: string[] = [];
    {
      // In flight: no `$/cancel` (the job may be made all the same); the caller is gone, so the reply makes no record and the job is dropped in the engine.
      const r = rig();
      const handle = fitHandle(r.engine);
      const c = await r.warm();
      const st = track(handle.jobs.start('p.a', { spec: 1 })); await settle();
      const q = c.reqs().at(-1)!;
      handle.forget('p.a'); await settle();
      if (c.cancels().length !== 0) bad.push(`in flight: cancels ${c.cancels().join()}`);
      c.reply(q.id, { jobId: JOB, pairs: 2, estimateMs: 700, engine: META }); await settle();
      const drops = c.of('jobDrop');
      if (!st.done || st.err?.code !== 'unavailable' || handle.jobs.count('p.a') !== 0) bad.push(`in flight: ${why(st)}, ${handle.jobs.count('p.a')} records`);
      if (drops.length !== 1 || JSON.stringify(drops[0]!.params) !== JSON.stringify({ jobId: JOB })) bad.push(`in flight: jobDrop lines ${JSON.stringify(drops)}`);
    }
    {
      // Waiting for the handshake: it still goes out once the engine is ready.
      const r = rig();
      const handle = fitHandle(r.engine);
      const st = track(handle.jobs.start('p.a', { spec: 1 }));
      const ev = r.call('evaluate', 'p.a'); await settle();
      handle.forget('p.a'); await settle();
      const c = r.live()!; c.ready(); await settle();
      const sent = c.reqs().map(x => x.method).join();
      if (sent !== 'jobStart' || !unavailable(ev, STOPPED)) bad.push(`waiting: sent ${sent}, evaluate ${why(ev)}`);
      else {
        c.reply(c.reqs()[0]!.id, { jobId: JOB, pairs: 1, estimateMs: 350, engine: META }); await settle();
        if (!st.done || st.err?.code !== 'unavailable' || handle.jobs.count('p.a') !== 0 || c.of('jobDrop').length !== 1) bad.push(`waiting: ${why(st)}, ${handle.jobs.count('p.a')} records, ${c.of('jobDrop').length} drops`);
      }
    }
    return bad.join('; ');
  });

  await run('FE-job-start-timeout-then-a-late-job-is-dropped', async () => {
    // A jobStart times out host-side (the engine got `$/cancel`, but had made the job already): its late result names a job nobody knows, so the host drops it.
    const bad: string[] = [];
    const r = rig();
    const handle = fitHandle(r.engine);
    const c = await r.warm();
    const st = track(handle.jobs.start('p.a', { spec: 1 })); await settle();
    const q = c.reqs().at(-1)!;
    await r.clock.advance(FIT_CALL_MS);
    if (st.err?.code !== 'timeout') return `the start: ${why(st)}`;
    if (c.cancels().join() !== String(q.id)) bad.push(`cancels ${c.cancels().join()}`);
    c.reply(q.id, { jobId: JOB, pairs: 2, estimateMs: 700, engine: META }); await settle();
    const drops = c.of('jobDrop');
    if (drops.length !== 1 || JSON.stringify(drops[0]!.params) !== JSON.stringify({ jobId: JOB })) bad.push(`after the late result: jobDrop lines ${JSON.stringify(drops)}`);
    if (handle.jobs.count('p.a') !== 0) bad.push('a record was made for the timed-out start');
    if (c.killed || c.stdinEnded) bad.push('the late result hurt the engine');
    // The same id answered again is dropped without a second jobDrop; an error reply and a result with no job id drop nothing; another method's late result neither.
    c.reply(q.id, { jobId: JOB, pairs: 2, estimateMs: 700, engine: META }); await settle();
    if (c.of('jobDrop').length !== 1) bad.push(`a second reply for the id sent ${c.of('jobDrop').length} drops`);
    const st2 = track(handle.jobs.start('p.a', { spec: 1 })); await settle();
    const q2 = c.reqs().at(-1)!;
    await r.clock.advance(FIT_CALL_MS);
    c.error(q2.id, 'rate_limited', 'jobs: 4 jobs already wait'); await settle();
    const st3 = track(handle.jobs.start('p.a', { spec: 1 })); await settle();
    const q3 = c.reqs().at(-1)!;
    await r.clock.advance(FIT_CALL_MS);
    c.reply(q3.id, { nothing: true }); await settle();
    const ev = r.call('evaluate', 'p.a', 1_000); await settle();
    const q4 = c.reqs().at(-1)!;
    await r.clock.advance(1_000);
    c.reply(q4.id, { jobId: 'c'.repeat(32) }); await settle();
    if (c.of('jobDrop').length !== 1 || st2.err?.code !== 'timeout' || st3.err?.code !== 'timeout' || ev.err?.code !== 'timeout') bad.push(`no-drop cases: ${c.of('jobDrop').length} drops, ${why(st2)}, ${why(st3)}, ${why(ev)}`);
    // A process that is gone has nothing to drop, and the late id of an old process means nothing to the next one.
    const r2 = rig(); const h2 = fitHandle(r2.engine); const c1 = await r2.warm();
    const s4 = track(h2.jobs.start('p.a', { spec: 1 })); await settle();
    const id4 = c1.reqs().at(-1)!.id;
    await r2.clock.advance(FIT_CALL_MS);
    await r2.crash(c1); await r2.clock.advance(1_000);
    const c2 = await r2.warm();
    c2.reply(id4, { jobId: JOB }); await settle();
    if (s4.err?.code !== 'timeout' || c2.of('jobDrop').length !== 0 || c1.of('jobDrop').length !== 0) bad.push(`after a restart: ${why(s4)}, drops ${c2.of('jobDrop').length}/${c1.of('jobDrop').length}`);
    return bad.join('; ');
  });

  await run('FE-job-hold-answer-after-a-plugin-call-that-ended-does-not-stop-the-engine', async () => {
    // The activity guard of afterHold: a hold check goes out, a plugin call (a jobStart) is sent and answered, and only then the stale `held: 0` of the check
    // arrives. No plugin call is in flight any more, so only the activity count tells that the answer is old: the engine must stay.
    const r = rig(); const c = await r.warm();
    const handle = fitHandle(r.engine);
    let check: Req | undefined;
    c.auto.jobsHeld = req => { check = req; return undefined; };
    await r.clock.advance(FIT_IDLE_MS);
    if (!check) return 'no hold check';
    const st = track(handle.jobs.start('p.a', { spec: 1 })); await settle();
    c.reply(c.reqs().at(-1)!.id, { jobId: JOB, pairs: 1, estimateMs: 350, engine: META }); await settle();
    if (!st.done || st.err) return `jobStart: ${why(st)}`;
    c.reply(check.id, HELD_NONE); await settle();
    if (c.stdinEnded || c.killed) return 'a stale held:0 stopped the engine after a plugin call';
    // The idle time runs from the end of that call, then a new check asks again.
    c.auto.jobsHeld = () => ({ result: HELD_NONE });
    await r.clock.advance(FIT_IDLE_MS - 1);
    if (c.stdinEnded || c.of('jobsHeld').length !== 1) return `before FIT_IDLE_MS from the call: stopped ${c.stdinEnded}, ${c.of('jobsHeld').length} checks`;
    await r.clock.advance(1);
    return c.of('jobsHeld').length === 2 && c.stdinEnded ? true : `at FIT_IDLE_MS from the call: ${c.of('jobsHeld').length} checks, stopped ${c.stdinEnded}`;
  });

  await run('FE-info-forwards', async () => {
    const SOLVER = { evalMs: 10, workers: 4, evaluationsPerSolve: { refit: 32.4, downgrade: 47.4, convert: 141.3 }, maxJobMs: 1_800_000 };
    const figures = (i: FitInfo | undefined): string => JSON.stringify(i && [i.evalMs, i.workers, i.evaluationsPerSolve, i.maxJobMs]);
    // An info that waits for the handshake: the measured defaults of engine.ready.
    const r = rig();
    const i0 = track<FitInfo>(r.engine.info('p.a')); await settle();
    const c = r.live()!; c.ready(SOLVER); await settle();
    if (figures(i0.ok) !== figures(SOLVER as FitInfo) || i0.ok?.state !== 'ready') return `from engine.ready: ${JSON.stringify(i0.ok) ?? why(i0)}`;
    // A ready engine is asked (the host's own call); its running mean moves after a solve.
    let evalMs = 10;
    c.auto.info = () => ({ result: { ...META, engine: META, ...SOLVER, evalMs } });
    const i1 = track<FitInfo>(r.engine.info('p.a')); await settle();
    if (c.of('info').length !== 1) return `info was not forwarded to the ready engine: ${c.lines.join('|')}`;
    if (i1.ok?.evalMs !== 10) return `first info: ${JSON.stringify(i1.ok) ?? why(i1)}`;
    const s = r.call('solve'); await settle();
    evalMs = 12.5; c.reply(c.reqs().at(-1)!.id, { ok: 1 }); await settle();
    if (!s.done) return 'the solve did not settle';
    const i2 = track<FitInfo>(r.engine.info('p.a')); await settle();
    if (i2.ok?.evalMs !== 12.5 || i2.ok.workers !== 4 || i2.ok.maxJobMs !== 1_800_000 || i2.ok.evaluationsPerSolve?.convert !== 141.3 || i2.ok.sdeVersion !== META.sdeVersion)
      return `info after a solve: ${JSON.stringify(i2.ok) ?? why(i2)}`;
    // No answer: after FIT_INFO_MS the last known values, and a `$/cancel`. It never moved the idle timer.
    c.auto.info = () => undefined;
    const i3 = track<FitInfo>(r.engine.info('p.a')); await settle();
    await r.clock.advance(FIT_INFO_MS - 1);
    if (i3.done) return 'answered before FIT_INFO_MS';
    await r.clock.advance(1);
    if (i3.ok?.evalMs !== 12.5 || c.cancels().join() !== String(c.of('info').at(-1)!.id)) return `info without an answer: ${JSON.stringify(i3.ok) ?? why(i3)}, cancels ${c.cancels().join()}`;
    await r.clock.advance(FIT_IDLE_MS - FIT_INFO_MS - 1);
    if (c.stdinEnded) return 'the forwarded info moved the idle timer';
    await r.clock.advance(1 + FIT_STOP_KILL_MS);
    if (!c.exited) return 'not stopped at FIT_IDLE_MS after the solve';
    // Stopped: the last known values, without a process.
    const n = r.count();
    const i4 = track<FitInfo>(r.engine.info('p.a')); await settle();
    return i4.ok?.evalMs === 12.5 && i4.ok.state === 'ready' && r.count() === n ? true : `stopped: ${JSON.stringify(i4.ok) ?? why(i4)}, ${r.count() - n} spawns`;
  });

  suite.end();
  process.exit();
}
void main();
