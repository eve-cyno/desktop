// Node-only self-test of main's side of the plugin database (no Electron): node dist/selftest-storehost.js
// Cases C1, C3-C6, C8, C9, C11 (message level) and P8, P9 with a scripted child and a fake clock. ST-C2, ST-C7, ST-C10 and the
// reply-port run need the real utility process: they are testmode-store (`npm run test:store`). The store-proc message loop over a plain fork is selftest-store.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildLike } from './egresshost';
import { storeDbDir, storeProcEnv } from './storepath';
import { pickMigrate, pickQuery, pickUsage, pickWrite } from './hostapi/dbmethods';
import { Dispatcher } from './hostapi/registry';
import { coded } from './errors';
import { emptyGranted } from './grants';
import { STORE_CALL_MS, STORE_IDLE_KILL_MS, STORE_IDLE_MS, STORE_MAX_WAITING, STORE_MAX_WAITING_BYTES, STORE_RESTART_MS, STORE_STOP_KILL_MS, StoreHost, reasonToError } from './storehost';
import type { StoreCall, StoreCallError, StoreHostDeps } from './storehost';
import { trySymlink } from './symlinktest';
import { selftest } from './selfcheck';

type Msg = { op: string; [k: string]: unknown };

/** A scripted process: records what main posts, answers `open` with `opened`, and answers a `call` with `done` only when told to. */
class FakeChild extends EventEmitter implements ChildLike {
  posted: Msg[] = [];
  killed = false;
  exited = false;
  autoDone = false;
  constructor(readonly pluginId: string, readonly clock: Clock) { super(); }
  postMessage(msg: unknown, _transfer?: unknown[]): void {
    const m = msg as Msg;
    this.posted.push(m);
    if (m.op === 'open') queueMicrotask(() => this.emit('message', { op: 'opened', userVersion: 0 }));
    if (m.op === 'call' && this.autoDone) queueMicrotask(() => this.emit('message', { op: 'done', n: m.n }));
    if (m.op === 'close') queueMicrotask(() => this.exit(0));
  }
  kill(): boolean { this.killed = true; queueMicrotask(() => this.exit(null)); return true; }
  exit(code: number | null): void { if (this.exited) return; this.exited = true; this.emit('exit', code); }
  calls(): Msg[] { return this.posted.filter(m => m.op === 'call'); }
  done(n: unknown): void { this.emit('message', { op: 'done', n }); }
  fail(n: unknown, reason: string, detail?: string): void { this.emit('message', { op: 'error', n, reason, detail }); }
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

function rig() {
  const clock = new Clock();
  const children: FakeChild[] = [];
  const notices: [string, string][] = [];
  const logs: string[] = [];
  const deps: StoreHostDeps = {
    spawn: id => { const c = new FakeChild(id, clock); children.push(c); return c; }, timers: clock, now: () => clock.t,
    makePorts: page => ({ forProc: { proc: page }, forPreload: { pre: page } }), sendToPage: () => undefined,
    notice: (id, text) => notices.push([id, text]), log: c => logs.push(c),
  };
  const host = new StoreHost(deps);
  const call = (pluginId: string, over: Partial<StoreCall> = {}): Promise<void> =>
    host.call({ pluginId, quotaMB: 8, page: 1, id: 1, kind: 'query', p: { sql: 'select 1' }, bytes: 100, ...over });
  const live = (id: string): FakeChild | undefined => children.filter(c => c.pluginId === id && !c.exited).at(-1);
  return { clock, children, notices, logs, host, call, live };
}
const outcome = (p: Promise<void>): Promise<'ok' | StoreCallError> => p.then(() => 'ok' as const, (e: StoreCallError) => e);
const codeOf = (o: 'ok' | StoreCallError): string => (o === 'ok' ? 'ok' : o.code);

async function main(): Promise<void> {
  const suite = selftest('storehost');
  const run = async (label: string, fn: () => boolean | string | Promise<boolean | string>) => {
    let r: boolean | string;
    try { r = await fn(); } catch (e) { r = (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? 'threw'; }
    const ok = r === true || r === '';
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${typeof r === 'string' && r ? `: ${r}` : ''}`);
    suite.count(ok);
  };

  await run('C1-first-call-starts-a-process-two-plugins-two-processes', async () => {
    const r = rig();
    if (r.children.length > 0) return 'a process before the first call';
    const a = outcome(r.call('p.a')); await settle();
    const b = outcome(r.call('p.b')); await settle();
    r.live('p.a')!.done(r.live('p.a')!.calls()[0]!.n); r.live('p.b')!.done(r.live('p.b')!.calls()[0]!.n);
    const [ra, rb] = [await a, await b];
    return ra === 'ok' && rb === 'ok' && [...r.children].length === 2 && r.host.running().sort().join() === 'p.a,p.b' ? true : `${codeOf(ra)} ${codeOf(rb)} children ${r.children.length}`;
  });

  await run('C1-the-page-port-is-posted-before-the-first-call-of-that-page', async () => {
    const r = rig();
    void outcome(r.call('p.a')); await settle();
    const ops = r.live('p.a')!.posted.map(m => m.op);
    return ops.join() === 'open,page,call' ? true : ops.join();
  });

  await run('RH2-the-open-after-a-quarantine-carries-quarantinedAt-and-the-first-open-carries-null', async () => {
    const r = rig();
    const a = outcome(r.call('p.a')); await settle();
    const c0 = r.live('p.a')!;
    const open0 = c0.posted.find(m => m.op === 'open')!;
    c0.emit('message', { op: 'quarantined', at: 777_000, cause: 'not a database' });
    c0.done(c0.calls()[0]!.n); await a;
    c0.exit(1);                                  // a crash: main starts another process for the next call
    await r.clock.advance(1);
    const b = outcome(r.call('p.a')); await r.clock.advance(5_000); await settle();
    const c1 = r.live('p.a');
    const open1 = c1?.posted.find(m => m.op === 'open');
    c1?.done(c1.calls()[0]?.n);
    await b;
    return open0.quarantinedAt === null && open1?.quarantinedAt === 777_000 ? true : `first ${String(open0.quarantinedAt)}, second ${String(open1?.quarantinedAt)}`;
  });

  // A `deleting` flag set before the close blocks the call pump and the restart timer; it ends with the delete.
  await run('A4-respawn-guard', async () => {
    const r = rig();
    const first = outcome(r.call('p.a')); await settle();
    r.live('p.a')!.done(r.live('p.a')!.calls()[0]!.n); await first;
    const bad: string[] = [];
    const del = r.host.deleteFiles('p.a').then(() => '', (e: Error) => e.message);
    // no settle() here: the flag is raised synchronously, and a delete with no files to remove (this rig has no dbDir) is over within a few ticks
    const during = codeOf(await Promise.race([outcome(r.call('p.a', { id: 2 })), settle().then((): StoreCallError => ({ code: 'internal', message: 'still waiting' }))]));
    if (during !== 'unavailable') bad.push(`a call during the delete gave ${during}, want unavailable`);
    const e1 = await del;
    if (e1) bad.push(`deleteFiles: ${e1}`);
    await r.clock.advance(40_000);
    if (r.children.length !== 1) bad.push(`${r.children.length} processes were started, want 1 (no spawn between close and delete)`);
    // a crash leaves a restart timer: the delete must cancel it, and nothing respawns later
    const r2 = rig();
    const c1 = outcome(r2.call('p.b')); await settle();
    const ch = r2.live('p.b')!; ch.done(ch.calls()[0]!.n); await c1;
    ch.exit(1);                                          // unexpected: the restart timer is set
    const del2 = r2.host.deleteFiles('p.b').then(() => '', (e: Error) => e.message);
    await r2.clock.advance(40_000);
    const e2 = await del2;
    if (e2) bad.push(`deleteFiles: ${e2}`);
    if (r2.children.length !== 1) bad.push(`the restart timer respawned a process during or after the delete (${r2.children.length} processes)`);
    // after the delete a new call opens a new process (the flag is gone)
    const again = outcome(r2.call('p.b', { id: 3 })); await settle();
    if (r2.live('p.b') === undefined) bad.push('the flag stayed set after the delete');
    void again;
    return bad.join('; ');
  });

  // A process that ends inside a delete left no trace in the log, so a failed start sweep could not be explained
  await run('A4-exit-inside-a-delete-is-logged', async () => {
    const r = rig();
    const del = r.host.whileOpen('p.a', 8, ops => ops.sweep([2])).then(() => 'resolved', (e: { reason?: string }) => e.reason);
    await settle();
    r.live('p.a')!.exit(139);
    const reason = await del;
    await r.clock.advance(40_000);
    return reason === 'stopped' && r.logs.join() === 'STORE_PROC_EXIT 139' && r.children.length === 1 ? true : `reason ${String(reason)}, log [${r.logs.join()}], ${r.children.length} processes`;
  });

  await run('RH4-the-plugin-sees-the-guard-sql-cursor-owned-prefix-of-a-refused-statement', async () => {
    const d = new Dispatcher();
    const details: [string, string][] = [['guard', 'guard: ATTACH is not allowed'], ['sql', 'sql: near "x": syntax error'], ['statement', 'statement 2: near "x": syntax error'],
      ['cursor', 'cursor: remove the trailing comment'], ['owned', 'owned: t.owner is not INTEGER'], ['bad_params', 'query: limit must be an integer from 1 to 100000']];
    details.forEach(([reason, detail], i) => d.register({ name: `storage.t${i}`, feature: 'storage', pick: x => x, run: async () => { const e = reasonToError(reason, detail); throw coded(e.code, e.message); } }));
    const ctx = { manifest: { id: 'dev.evecyno.d' }, granted: { ...emptyGranted(), storageMB: 1 }, cynod: { call: async () => undefined }, emit: () => undefined };
    const bad: string[] = [];
    for (let i = 0; i < details.length; i++) {
      const r = await d.dispatch(ctx as never, { id: i + 1, method: `storage.t${i}` });
      const want = details[i]![1].replace(/^query: /, '');   // README: message `guard: ...`; the pick texts name the call, not the layer, and keep their old form
      if (r.error?.message !== want) bad.push(`${details[i]![0]}: ${r.error?.message}`);
    }
    return bad.join('; ');
  });

  await run('RH5-the-quarantine-log-line-carries-a-cause-code-never-free-text', async () => {
    const r = rig();
    const a = outcome(r.call('p.a')); await settle();
    const c = r.live('p.a')!;
    c.emit('message', { op: 'quarantined', at: 1, cause: 'notadb' });
    c.emit('message', { op: 'quarantined', at: 2, cause: 'a table named secret_customer_table' });
    c.done(c.calls()[0]!.n); await a;
    const lines = r.logs.filter(l => l.startsWith('STORE_QUARANTINED'));
    return lines.join('|') === 'STORE_QUARANTINED notadb|STORE_QUARANTINED unknown' ? true : lines.join('|');
  });

  await run('C3-the-time-cap-kills-the-process-the-call-is-timeout-and-the-next-call-respawns', async () => {
    const r = rig();
    const first = outcome(r.call('p.a', { kind: 'query' })); await settle();
    const c0 = r.live('p.a')!;
    await r.clock.advance(STORE_CALL_MS.query - 1);
    if (c0.killed) return 'killed early';
    await r.clock.advance(2);
    const o = await first;
    if (!c0.killed || codeOf(o) !== 'timeout') return `killed ${c0.killed}, ${codeOf(o)}`;
    const next = outcome(r.call('p.a')); await settle();
    const c1 = r.live('p.a');
    if (!c1 || c1 === c0) return 'no respawn';
    c1.done(c1.calls()[0]!.n);
    return codeOf(await next) === 'ok' ? true : 'the call after the kill failed';
  });

  await run('C3-write-30s-migrate-120s', async () => {
    const r = rig();
    const o = outcome(r.call('p.a', { kind: 'write' })); await settle();
    await r.clock.advance(29_999);
    if (r.live('p.a')?.killed) return 'write killed before 30 s';
    await r.clock.advance(2);
    if (codeOf(await o) !== 'timeout') return 'write did not time out at 30 s';
    const m = outcome(r.call('p.a', { kind: 'migrate' })); await settle();
    await r.clock.advance(119_999);
    if (r.live('p.a')?.killed) return 'migrate killed before 120 s';
    await r.clock.advance(2);
    return codeOf(await m) === 'timeout' ? true : 'migrate did not time out at 120 s';
  });

  await run('C4-restart-backoff-0-1-5-30-s-and-give-up-after-5-exits-in-10-minutes', async () => {
    const r = rig();
    const gaps: number[] = [];
    for (let i = 0; i < 4; i++) {
      const o = outcome(r.call('p.a')); await settle();
      const c = r.live('p.a');
      if (!c) return `no process at exit ${i}`;
      const at = r.clock.t;
      c.exit(1);                                       // an unexpected exit
      if (codeOf(await o) !== 'unavailable') return `call ${i} was not unavailable`;
      let waited = 0;
      while (!r.live('p.a') && waited < 40_000) { await r.clock.advance(100); waited += 100; if (r.children.length > i + 1) break; }
      gaps.push(Math.round((r.clock.t - at) / 1000));
    }
    const want = STORE_RESTART_MS.map(ms => Math.round(ms / 1000));
    if (gaps.join() !== want.join()) return `restart gaps ${gaps.join()} s, want ${want.join()}`;
    const o = outcome(r.call('p.a')); await settle(); r.live('p.a')?.exit(1);
    await o;
    const dead = outcome(r.call('p.a')); await settle();
    return codeOf(await dead) === 'unavailable' && r.logs.includes('STORE_PROC_GAVE_UP') ? true : `after 5 exits: ${codeOf(await dead)}, logs ${r.logs.join()}`;
  });

  await run('C5-idle-close-after-STORE_IDLE_MS-never-with-a-call-in-flight-or-waiting', async () => {
    const r = rig();
    const o0 = outcome(r.call('p.a')); await settle();
    const c = r.live('p.a')!;
    c.done(c.calls()[0]!.n); await o0;
    await r.clock.advance(STORE_IDLE_MS - 1000);                              // nearly idle long enough, then a call starts: a query would be killed by its 10 s cap
    const o1 = outcome(r.call('p.a', { kind: 'migrate' })); await settle();   // (a call lives at most its cap, so the in-flight check uses the longest one)
    await r.clock.advance(STORE_IDLE_MS - 20_000); r.host.idleTick(false); await settle();   // more than STORE_IDLE_MS since the last call ended, a call in flight
    if (c.exited || c.killed || c.posted.some(m => m.op === 'close')) return 'closed with a call in flight';
    c.done(c.calls()[1]!.n); await o1;
    await r.clock.advance(STORE_IDLE_MS - 1000); r.host.idleTick(false); await settle();
    if (c.exited) return 'closed before the idle time';
    await r.clock.advance(2000); r.host.idleTick(false); await settle();
    if (!c.posted.some(m => m.op === 'close')) return 'no close sent after the idle time';
    const o2 = outcome(r.call('p.a')); await settle();                       // a call during the close waits for the exit, then spawns
    const c2 = r.live('p.a');
    if (!c2 || c2 === c) return 'no new process after the close';
    c2.done(c2.calls()[0]!.n);
    return codeOf(await o2) === 'ok' ? true : 'the call after the close failed';
  });

  // The idle tick leaves a process alone while a host op (a backup) runs in it
  await run('R12-idle-tick-spares-a-host-op', async () => {
    const clock = new Clock();
    const children: FakeChild[] = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-r12-'));
    fs.writeFileSync(path.join(dir, 'main.sqlite'), 'x');
    try {
      const host = new StoreHost({
        spawn: id => { const c = new FakeChild(id, clock); children.push(c); return c; }, timers: clock, now: () => clock.t, dbDir: () => dir,
        makePorts: page => ({ forProc: { proc: page }, forPreload: { pre: page } }), sendToPage: () => undefined, notice: () => undefined, log: () => undefined,
      });
      const o = outcome(host.call({ pluginId: 'p.a', quotaMB: 8, page: 1, id: 1, kind: 'query', p: { sql: 'select 1' }, bytes: 100 })); await settle();
      const c = children[0]!; c.done(c.calls()[0]!.n); await o;
      await clock.advance(STORE_IDLE_MS - 1000);
      const bk = host.backupTo('p.a', 8, path.join(dir, 'out.sqlite')).then(() => 'ok', () => 'failed'); await settle();
      if (!c.posted.some(m => m.op === 'backup')) return 'harness: the backup op was not posted';
      await clock.advance(2000);                     // idle for more than STORE_IDLE_MS, the backup is still running
      host.idleTick(false); host.idleTick(true); await settle();
      const closed = c.posted.some(m => m.op === 'close') || c.killed;
      c.done(c.posted.find(m => m.op === 'backup')!.n); await bk;
      return closed ? 'the idle tick closed the process under a running backup' : true;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  await run('C5-an-idle-close-that-hangs-is-killed-at-10-s', async () => {
    const r = rig();
    const o = outcome(r.call('p.a')); await settle();
    const c = r.live('p.a')!; c.done(c.calls()[0]!.n); await o;
    c.postMessage = () => undefined;                                           // the process never answers the close
    await r.clock.advance(STORE_IDLE_MS + 1000); r.host.idleTick(false); await settle();
    await r.clock.advance(STORE_IDLE_KILL_MS - 1); if (c.killed) return 'killed before 10 s';
    await r.clock.advance(2);
    return c.killed ? true : 'not killed at 10 s';
  });

  await run('C6-stop-waits-for-the-exit-and-kills-a-stuck-process-after-2-s', async () => {
    const r = rig();
    const o = outcome(r.call('p.a')); await settle();
    const c = r.live('p.a')!; c.postMessage = () => undefined;
    let closed = false; const done = r.host.close('p.a').then(() => { closed = true; });
    await r.clock.advance(STORE_STOP_KILL_MS - 1); if (closed || c.killed) return 'early';
    await r.clock.advance(5); await done;
    return closed && c.killed && codeOf(await o) !== 'ok' ? true : `closed ${closed} killed ${c.killed}`;
  });

  await run('C6-inFlight-is-true-only-for-the-running-call', async () => {
    const r = rig();
    if (r.host.inFlight('p.a')) return 'in flight before any call';
    const o1 = outcome(r.call('p.a', { id: 1 })), o2 = outcome(r.call('p.a', { id: 2 })); await settle();
    const c = r.live('p.a')!;
    if (c.calls().length !== 1) return `${c.calls().length} calls posted at once (one in flight)`;
    if (!r.host.inFlight('p.a')) return 'not in flight with a call running';
    c.done(c.calls()[0]!.n); await o1; await settle(); c.done(c.calls()[1]!.n); await o2;
    return !r.host.inFlight('p.a') ? true : 'still in flight after both calls';
  });

  await run('C6-page-reload-drops-waiting-calls-only', async () => {
    const r = rig();
    const o1 = outcome(r.call('p.a', { id: 1, page: 1 })), o2 = outcome(r.call('p.a', { id: 2, page: 1 })), o3 = outcome(r.call('p.a', { id: 3, page: 2 })); await settle();
    r.host.pageGone(1); await settle();
    const c = r.live('p.a')!;
    if (!c.posted.some(m => m.op === 'pageGone' && m.page === 1)) return 'no pageGone';
    if (codeOf(await o2) !== 'unavailable') return 'a waiting call of the old page survived';
    c.done(c.calls()[0]!.n); await o1; await settle(); c.done(c.calls()[1]!.n);
    return codeOf(await o3) === 'ok' ? true : 'the other page lost its call';
  });

  await run('C8-the-33rd-waiting-call-is-rate-limited-and-order-is-kept', async () => {
    const r = rig();
    const outs: Promise<'ok' | StoreCallError>[] = [];
    for (let i = 0; i < STORE_MAX_WAITING + 2; i++) outs.push(outcome(r.call('p.a', { id: i }))); await settle();
    const c = r.live('p.a')!;
    const results: string[] = [];
    for (let i = 0; i < STORE_MAX_WAITING + 1; i++) { const m = c.calls()[i]; if (!m) break; c.done(m.n); await settle(); }
    for (const o of outs) results.push(codeOf(await o));
    const limited = results.filter(x => x === 'rate_limited').length;
    const ids = c.calls().map(m => m.id);
    return limited >= 1 && ids.every((x, i) => i === 0 || (x as number) > (ids[i - 1] as number)) ? true : `limited ${limited}, ids ${ids.slice(0, 5).join()}`;
  });

  await run('P8-waiting-params-above-8-MiB-are-rate-limited', async () => {
    const r = rig();
    const big = STORE_MAX_WAITING_BYTES / 3 + 1;
    const outs = [0, 1, 2, 3].map(i => outcome(r.call('p.a', { id: i, bytes: big }))); await settle();
    const c = r.live('p.a')!;
    for (let i = 0; i < 3; i++) { const m = c.calls()[i]; if (m) { c.done(m.n); await settle(); } }
    const res = (await Promise.all(outs)).map(codeOf);
    return res.includes('rate_limited') ? true : res.join();
  });

  await run('C9-memory-pressure-closes-every-idle-process-whatever-its-idle-time', async () => {
    const r = rig();
    const o = outcome(r.call('p.a')); await settle(); const c = r.live('p.a')!; c.done(c.calls()[0]!.n); await o;
    const busy = outcome(r.call('p.b')); await settle(); const cb = r.live('p.b')!;
    r.host.idleTick(true); await settle();
    return c.posted.some(m => m.op === 'close') && !cb.posted.some(m => m.op === 'close') && void busy === undefined ? true : 'pressure closed the wrong processes';
  });

  await run('C11-a-process-error-reaches-the-caller-and-an-unknown-n-is-dropped', async () => {
    const r = rig();
    const o = outcome(r.call('p.a')); await settle();
    const c = r.live('p.a')!;
    c.done(99_999);                                                            // main does not wait for this n
    c.fail(c.calls()[0]!.n, 'full_quota');
    const e = await o;
    return e !== 'ok' && e.code === 'too_large' ? true : codeOf(e);
  });

  await run('P9-error-texts-hold-no-path-and-fit-200-characters', () => {
    const reasons = ['guard', 'sql', 'statement', 'owned', 'cursor', 'unsafe_int', 'bad_params', 'full_quota', 'toobig', 'nomem', 'stopped', 'gave_up', 'open_failed', 'full_disk', 'busy',
      'damaged', 'damaged_again', 'newer_file', 'page_gone', 'unsupported', 'host_schema', 'internal'];
    const home = process.env.HOME ?? '/home/x';
    const bad: string[] = [];
    for (const rs of reasons) {
      // a process that sneaks a path into `detail` must not get it through for the reasons that carry none
      const e = reasonToError(rs, `${home}/.config/EVE-Cyno/plugins/x/db/main.sqlite`);
      if (e.message.length > 200 || /[\\/]/.test(e.message.replace(/ \/ /g, ' ')) && !['guard', 'sql', 'statement', 'owned', 'cursor'].includes(rs)) bad.push(rs);
      if (e.message.includes(home)) bad.push(`${rs}:home`);
    }
    return bad.length === 0 ? true : bad.join();
  });

  await run('P9-reason-to-code-table-of-section-9', () => {
    const want: [string, string][] = [['guard', 'bad_params'], ['sql', 'bad_params'], ['full_quota', 'too_large'], ['toobig', 'too_large'], ['nomem', 'too_large'], ['stopped', 'unavailable'],
      ['gave_up', 'unavailable'], ['busy', 'unavailable'], ['damaged', 'unavailable'], ['unsupported', 'unavailable'], ['host_schema', 'internal'], ['internal', 'internal']];
    const bad = want.filter(([r, c]) => reasonToError(r).code !== c).map(([r]) => r);
    return bad.length === 0 ? true : bad.join();
  });

  await run('C-one-quarantine-notice-per-plugin-per-session', async () => {
    const r = rig();
    const o = outcome(r.call('p.a')); await settle();
    const c = r.live('p.a')!;
    c.emit('message', { op: 'quarantined', at: r.clock.t, cause: 'notadb' });
    c.emit('message', { op: 'quarantined', at: r.clock.t + 5, cause: 'notadb' });
    c.done(c.calls()[0]!.n); await o;
    return r.notices.length === 1 && r.notices[0]![0] === 'p.a' ? true : `${r.notices.length} notices`;
  });

  await run('P7-the-database-directory-checks: a bad id, a link and a wrong place never spawn', () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'storehost-p7-'));
    try {
      const refused = (f: () => unknown): boolean => { try { f(); return false; } catch (e) { return (e as { code?: string }).code === 'unavailable' && !/[\\/]/.test((e as Error).message); } };
      const ok = storeDbDir(ud, 'dev.evecyno.alpha');
      const modeOk = process.platform === 'win32' || (fs.statSync(ok).mode & 0o077) === 0;
      const badIds = ['../x.y.z', 'installed', 'A.b.c', 'a/b.c.d', ''].every(id => refused(() => storeDbDir(ud, id)));
      fs.writeFileSync(path.join(ud, 'target'), 'x');
      const wal = !trySymlink(path.join(ud, 'target'), path.join(ok, 'main.sqlite-wal'), 'P7 the link at main.sqlite-wal') || refused(() => storeDbDir(ud, 'dev.evecyno.alpha'));
      fs.rmSync(path.join(ud, 'plugins', 'dev.evecyno.beta'), { recursive: true, force: true });
      fs.mkdirSync(path.join(ud, 'elsewhere'));
      fs.mkdirSync(path.join(ud, 'plugins', 'dev.evecyno.beta'), { recursive: true });
      const linkedDir = !trySymlink(path.join(ud, 'elsewhere'), path.join(ud, 'plugins', 'dev.evecyno.beta', 'db'), 'P7 the link at db/', 'junction') || refused(() => storeDbDir(ud, 'dev.evecyno.beta'));
      return modeOk && badIds && wal && linkedDir ? true : `mode ${modeOk} ids ${badIds} wal ${wal} dirlink ${linkedDir}`;
    } finally { fs.rmSync(ud, { recursive: true, force: true }); }
  });

  await run('C10-the-process-environment-is-small-and-never-empty', () => {
    const env = storeProcEnv();
    const allowed = new Set(['EVECYNO_STORE', 'SystemRoot', 'windir']);
    const keys = Object.keys(env);
    return keys.length > 0 && keys.every(k => allowed.has(k)) && env.EVECYNO_STORE === '1' ? true : keys.join();
  });

  await run('P6-db-pick: shapes, unknown fields, booleans and BigInt are bad_params; blobs are copied to exact size; bytes are counted', () => {
    const code = (f: () => unknown): string => { try { f(); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'threw'; } };
    const big = new Uint8Array(new ArrayBuffer(64), 4, 2);
    const q = pickQuery({ sql: 'select ?', params: [big, 'ab', 7, null] }).value as { params: unknown[] };
    const blob = q.params[0] as Uint8Array;
    const bad = [() => pickQuery({ sql: 'select 1', extra: 1 }), () => pickQuery({ sql: 'select ?', params: [true] }), () => pickQuery({ sql: 'select ?', params: [1n] }), () => pickQuery({ sql: 'select ?', params: [NaN] }),
      () => pickQuery({ sql: 'select ?', params: [2 ** 60] }), () => pickQuery({ sql: 'select 1', cursor: 'x' }), () => pickQuery({ sql: 'a\u0000b' }), () => pickQuery({ sql: 'select :evecyno_x', params: { evecyno_x: 1 } }),
      () => pickWrite({ statements: [] }), () => pickMigrate({ version: 0, statements: [], owned: [] }), () => pickMigrate({ version: 1, statements: ['x'], owned: [{ table: 'a b', column: 'c' }] }),
      () => pickUsage({ x: 1 }), () => pickQuery({ sql: 'select ?', params: [new DataView(new ArrayBuffer(4))] })];
    const codes = bad.map(code);
    const w = pickWrite({ statements: [{ sql: 'insert into t values (?)', params: [new Uint8Array(1000)] }] });
    return codes.every(c => c === 'bad_params') && blob.byteLength === 2 && blob.buffer.byteLength === 2 && w.bytes >= 1000 && w.kind === 'write' && pickUsage(undefined).kind === 'usage' ? true : `${codes.join()} ${blob.buffer.byteLength} ${w.bytes}`;
  });

  await run('P6-db-pick: HT-M3 a __proto__, constructor or prototype param name is bad_params; the parsed object keeps plain keys', () => {
    const code = (f: () => unknown): string => { try { f(); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'threw'; } };
    const codes = ['{"__proto__":{"x":1},"a":1}', '{"__proto__":1,"a":1}', '{"constructor":1}', '{"prototype":1}', '{":__proto__":1}'].map(j => code(() => pickQuery({ sql: 'select :a', params: JSON.parse(j) })));
    const okQ = pickQuery({ sql: 'select :a', params: { a: 1, toString: 2 } }).value as { params: Record<string, unknown> };
    return codes.every(c => c === 'bad_params') && Object.getPrototypeOf(okQ.params) === null && okQ.params.a === 1 ? true : codes.join();
  });

  suite.end();
  process.exit();
}
void main();
