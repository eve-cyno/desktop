// Node-only self-test of the Cynod supervisor (no Electron): node dist/selftest-cynod.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Cynod, DEFAULT_CALL_TIMEOUT_MS, ESI_GET_HOST_LIMIT_MS, RpcError, STOP_GRACE_MS, callTimeout, restartDelay, timeoutFor } from './cynod';
import { selftest } from './selfcheck';

const fixture = path.resolve(__dirname, '../test/fixtures/crash.sh');
// The fixtures are POSIX shell scripts: Windows cannot spawn them (EFTYPE), so those checks report SKIP there, never PASS.
// SELFTEST_CYNOD_PLATFORM=win32 forces this path on another platform (to check the skip itself).
const NO_SH = (process.env.SELFTEST_CYNOD_PLATFORM ?? process.platform) === 'win32';
const skipSh = (what: string) => console.log(`SKIP ${what}: needs a POSIX shell (.sh fixture)`);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const suite = selftest('cynod');

async function expectDown(label: string, c: Cynod) {
  const t0 = Date.now();
  const outcome = await Promise.race([
    c.call('vault.list').then(() => 'resolved', (e: RpcError) => e.code),
    sleep(1000).then(() => 'timeout'),
  ]);
  const ok = outcome === 'sidecar_down';
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}: ${outcome} after ${Date.now() - t0} ms`);
}

async function main() {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-selftest-')), 'spawns');
  const spawns = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0);
  process.on('uncaughtException', e => { suite.count(false); console.log('FAIL uncaught exception:', e); });

  // 0. A stdout line that is no JSON is logged by its length only: it could be a broken secret reply.
  {
    const logged: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
    try { (new Cynod(fixture, {}) as unknown as { onLine(l: string): void }).onLine('{"id":1,"result":{"value":"SECRET-VALUE-123"'); } finally { console.error = orig; }
    const ok = logged.length === 1 && logged[0].includes('non-JSON') && !logged[0].includes('SECRET') && !logged[0].includes('value');
    suite.count(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'} cynod-nonjson-log: a non-JSON stdout line is logged by length, not by content: ${logged.join('|')}`);
  }

  // 1. Calls while the sidecar is dead must reject, never hang.
  if (NO_SH) skipSh('calls while the sidecar is dead; stop() in backoff');
  else {
  const c = new Cynod(fixture, { CRASH_LOG: log });
  c.on('error', () => {});
  await c.start();
  await expectDown('immediately after start', c);
  await sleep(200);
  await expectDown('during restart backoff', c);
  c.stop();

  // 2. stop() inside the backoff window must prevent any further spawn.
  fs.rmSync(log, { force: true });
  const s = new Cynod(fixture, { CRASH_LOG: log });
  await s.start();
  await sleep(200);
  s.stop();
  await sleep(1500);
  const n = spawns();
  const ok = n === 1;
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} stop() in backoff: ${n} spawn(s) (expect 1)`);
  }

  // 3. A call the sidecar never answers rejects with `timeout` and leaves nothing pending; a late reply is ignored.
  if (NO_SH) skipSh('call timeout');
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-hang-'));
    const bin = path.join(dir, 'hang.sh');
    fs.writeFileSync(bin, '#!/bin/sh\nread l\nsleep 1\nid=${l#*:}; id=${id%%,*}\nprintf \'{"id":%s,"result":"late"}\\n\' "$id"\nsleep 5\n', { mode: 0o755 });
    const h = new Cynod(bin, {});
    h.on('error', () => {});
    await h.start();
    const t0 = Date.now();
    // The rejection says the request left the host (`unanswered`), so a fitting write is never sent again.
    const coded = (e: RpcError) => `${e.code}${e.unanswered === true ? '+unanswered' : ''}`;
    const out = await h.call('x', {}, 200).then(() => 'resolved', coded);
    const took = Date.now() - t0;
    const pend = (h as unknown as { pending: Map<number, unknown> }).pending.size;
    await sleep(1200); // the late reply arrives and must not throw
    const ok3 = out === 'timeout+unanswered' && took < 800 && pend === 0;
    suite.count(ok3);
    console.log(`${ok3 ? 'PASS' : 'FAIL'} call timeout: ${out} after ${took} ms, pending ${pend}`);
    const open = h.call('y', {}, 10_000).then(() => 'resolved', coded);
    h.stop();
    // The call's own timer is unref'd: if the exit never rejected it, nothing would keep Node running. The race keeps a real timer alive.
    const exited = await Promise.race([open, sleep(3000).then(() => 'never settled')]);
    const okExit = exited === 'sidecar_down+unanswered';
    suite.count(okExit);
    console.log(`${okExit ? 'PASS' : 'FAIL'} CY-exit-unanswered: a call open when cynod exits is rejected as sent and unanswered: ${exited}`);
  }
  {
    // A call that never left the host (no sidecar running) is not `unanswered`: nothing was sent.
    const idle = new Cynod(fixture, {});
    const out = await idle.call('esi.saveFitting', {}).then(() => 'resolved', (e: RpcError) => `${e.code}${e.unanswered === true ? '+unanswered' : ''}`);
    const ok = out === 'sidecar_down';
    suite.count(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'} CY-not-sent-not-unanswered: a call with no sidecar running is sidecar_down, not unanswered: ${out}`);
  }

  // 4. Calls that wait for a person keep their own limit: the portal dialog may take up to 2 min in the sidecar.
  {
    const ok4 = timeoutFor('hotkeys.portalBind') === 150_000 && timeoutFor('hotkeys.portalBind') > 120_000 &&
      timeoutFor('vault.wait') === 0 && timeoutFor('vault.remove') === 170_000 && timeoutFor('vault.refresh') === 150_000 && timeoutFor('windows.snapshot') === DEFAULT_CALL_TIMEOUT_MS && timeoutFor('toString') === DEFAULT_CALL_TIMEOUT_MS &&
      ESI_GET_HOST_LIMIT_MS === 30_000 && timeoutFor('esi.get') === ESI_GET_HOST_LIMIT_MS &&
      timeoutFor('esi.saveFitting') === ESI_GET_HOST_LIMIT_MS && timeoutFor('esi.deleteFitting') === ESI_GET_HOST_LIMIT_MS && // cynod's CallDeadline bounds the writes too
      callTimeout('esi.saveFitting').unanswered === true && callTimeout('esi.saveFitting').code === 'timeout' &&
      timeoutFor('esi.forget') === 5_000 && timeoutFor('esi.keepPartitions') === 5_000 &&
      timeoutFor('vault.secretGet') === 65_000 && timeoutFor('vault.secretSet') === 65_000 && timeoutFor('vault.secretDelete') === 65_000; // best effort, a failed forget is retried
    suite.count(ok4);
    console.log(`${ok4 ? 'PASS' : 'FAIL'} per-method call limits`);
  }

  // 5. Back-off with injected timers and clock: 500, 1000, 2000, 4000, 8000 ms, then the supervisor gives up.
  if (NO_SH) {
    skipSh('C-restart-backoff');
    const okf = restartDelay(1) === 500 && restartDelay(7) === 30_000 && restartDelay(20) === 30_000;
    suite.count(okf);
    console.log(`${okf ? 'PASS' : 'FAIL'} restartDelay formula and cap`);
  } else {
    const fl = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-bo-')), 'spawns');
    const timers: { fn: () => void; ms: number }[] = [];
    let clock = 0;
    const b = new Cynod(fixture, { CRASH_LOG: fl }, { setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {}, ref() {} } as unknown as NodeJS.Timeout; }, now: () => clock });
    b.on('error', () => {});
    const gaveUp: number[] = [];
    b.on('cynod.gave_up', () => gaveUp.push(1));
    await b.start();
    for (let i = 0; i < 6 && timers.length === i; i++) {
      for (let w = 0; w < 100 && timers.length <= i && gaveUp.length === 0; w++) await sleep(20);
      const t = timers[i];
      if (t) { await sleep(0); t.fn(); }
    }
    for (let w = 0; w < 100 && gaveUp.length === 0; w++) await sleep(20);
    const delays = timers.map(t => t.ms);
    const okb = JSON.stringify(delays) === '[500,1000,2000,4000,8000]' && gaveUp.length === 1;
    suite.count(okb);
    console.log(`${okb ? 'PASS' : 'FAIL'} C-restart-backoff: ${JSON.stringify(delays)} gave up ${gaveUp.length}`);
    await expectDown('after restarts exhausted', b);
    const okf = restartDelay(1) === 500 && restartDelay(7) === 30_000 && restartDelay(20) === 30_000;
    suite.count(okf);
    console.log(`${okf ? 'PASS' : 'FAIL'} restartDelay formula and cap`);
    b.stop();
  }

  // 6. A run of 61 s resets the counter: the next delay is 500 ms again.
  if (NO_SH) skipSh('C-restart-reset');
  else {
    const fl = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-reset-')), 'spawns');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-run-'));
    const bin = path.join(dir, 'run.sh');
    fs.writeFileSync(bin, '#!/bin/sh\necho spawn >> "$CRASH_LOG"\nread l\nexit 1\n', { mode: 0o755 });
    const timers: { fn: () => void; ms: number }[] = [];
    let clock = 0;
    const r = new Cynod(bin, { CRASH_LOG: fl }, { setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {}, ref() {} } as unknown as NodeJS.Timeout; }, now: () => clock });
    r.on('error', () => {});
    await r.start();
    for (let round = 0; round < 3; round++) {
      clock += round === 2 ? 61_000 : 1_000;
      (r as unknown as { proc: { kill(): void } }).proc.kill();
      for (let w = 0; w < 100 && timers.length <= round; w++) await sleep(20);
      timers[round]?.fn();
      await sleep(50);
    }
    const delays = timers.map(t => t.ms);
    const okr = JSON.stringify(delays) === '[500,1000,500]';
    suite.count(okr);
    console.log(`${okr ? 'PASS' : 'FAIL'} C-restart-reset: ${JSON.stringify(delays)}`);
    r.stop();
  }

  // 6b. Exit 75 (another cynod holds the data directory): no restart timer, one spawn, gave_up once with 'locked'.
  if (NO_SH) skipSh('C-exit-locked');
  else {
    const fl = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-locked-')), 'spawns');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-lockedrun-'));
    const bin = path.join(dir, 'locked.sh');
    fs.writeFileSync(bin, '#!/bin/sh\necho spawn >> "$CRASH_LOG"\nexit 75\n', { mode: 0o755 });
    const timers: { fn: () => void; ms: number }[] = [];
    const gaveUp: unknown[] = [];
    const l = new Cynod(bin, { CRASH_LOG: fl }, { setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {}, ref() {} } as unknown as NodeJS.Timeout; } });
    l.on('error', () => {});
    l.on('cynod.gave_up', (reason?: unknown) => gaveUp.push(reason));
    await l.start();
    for (let w = 0; w < 100 && gaveUp.length === 0; w++) await sleep(20);
    await sleep(100);
    const spawns = fs.existsSync(fl) ? fs.readFileSync(fl, 'utf8').trim().split('\n').length : 0;
    const okl = timers.length === 0 && spawns === 1 && gaveUp.length === 1 && gaveUp[0] === 'locked';
    suite.count(okl);
    console.log(`${okl ? 'PASS' : 'FAIL'} C-exit-locked: timers ${timers.length} spawns ${spawns} gave_up ${JSON.stringify(gaveUp)}`);
    await expectDown('after exit 75', l);
    l.stop();
  }

  // 7. C-exited (updater): `running` is true while the process lives; stop() ends it and `cynod.exited` fires once it is gone, so the
  //    quit path can wait for it before an update replaces the sidecar's files.
  if (NO_SH) skipSh('C-exited');
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-exit-'));
    const bin = path.join(dir, 'live.sh');
    fs.writeFileSync(bin, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 }); // exec: the sleep is the child itself, nothing outlives the kill
    const x = new Cynod(bin, {});
    x.on('error', () => {});
    await x.start();
    const before = x.running;
    let fired = 0, runningAtEvent: boolean | null = null;
    x.on('cynod.exited', () => { fired++; runningAtEvent = x.running; });
    x.stop();
    const stillAfterStop = x.running; // the kill is asynchronous: the process is not gone yet
    for (let w = 0; w < 100 && fired === 0; w++) await sleep(20);
    await sleep(100);
    const okx = before && stillAfterStop && fired === 1 && runningAtEvent === false && !x.running;
    suite.count(okx);
    console.log(`${okx ? 'PASS' : 'FAIL'} C-exited: running ${before} -> stop() -> exited event ${fired}, running at event ${runningAtEvent}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 8. CY-timeout-sends-cancel: when the host stops waiting for a call, the child gets one `$/cancel` notification with
  //    that call's id, so cynod ends the handler; a call that was answered gets none.
  if (NO_SH) skipSh('CY-timeout-sends-cancel');
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-cancel-'));
    const seen = path.join(dir, 'stdin');
    const bin = path.join(dir, 'silent.sh');
    // Records every line it reads; answers only the method "answer".
    fs.writeFileSync(bin, '#!/bin/sh\nwhile IFS= read -r l; do\n  printf \'%s\\n\' "$l" >> "$SEEN"\n' +
      '  case $l in *\'"method":"answer"\'*) id=${l#*:}; id=${id%%,*}; printf \'{"id":%s,"result":true}\\n\' "$id" ;; esac\ndone\n', { mode: 0o755 });
    const k = new Cynod(bin, { SEEN: seen });
    k.on('error', () => {});
    await k.start();
    const answered = await k.call('answer', {}, 2000).then(() => 'resolved', (e: RpcError) => e.code);
    const t0 = Date.now();
    const outs = await Promise.all(['x', 'y'].map(m => k.call(m, {}, 200).then(() => 'resolved', (e: RpcError) => e.code)));
    const took = Date.now() - t0;
    await sleep(300); // the notifications reach the child
    const lines = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').split('\n').filter(Boolean) : [];
    const idOf = (method: string) => lines.map(l => { try { return JSON.parse(l) as { id?: number; method?: string }; } catch { return {}; } })
      .find(m => m.method === method)?.id;
    const cancels = lines.filter(l => l.includes('$/cancel')).sort();
    const want = [idOf('x'), idOf('y')].map(id => JSON.stringify({ id: 0, method: '$/cancel', params: { id } })).sort();
    const ok8 = answered === 'resolved' && outs.every(o => o === 'timeout') && took < 800 && idOf('answer') !== undefined &&
      JSON.stringify(cancels) === JSON.stringify(want);
    suite.count(ok8);
    console.log(`${ok8 ? 'PASS' : 'FAIL'} CY-timeout-sends-cancel: answer ${answered}, x/y ${outs.join('/')} after ${took} ms; cancels ${JSON.stringify(cancels)} (want ${JSON.stringify(want)})`);
    k.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 9. CY-stop-win32: on Windows kill() is TerminateProcess, which would cut cynod's own stop (it drains a
  //    token rotation), so stop() closes the child's stdin and kills only STOP_GRACE_MS later; Linux keeps SIGTERM. The platform is
  //    injected (the child is a shell fixture, so this runs where a POSIX shell does) and the kill timer is held by the test.
  if (NO_SH) skipSh('CY-stop-win32');
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynod-stop-'));
    // eof.sh: reads stdin to its end, then exits 0 a moment later. stuck.sh: reads to the end, then stays (until killed).
    fs.writeFileSync(path.join(dir, 'eof.sh'), '#!/bin/sh\nwhile IFS= read -r l; do :; done\nsleep 0.2\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'stuck.sh'), '#!/bin/sh\nwhile IFS= read -r l; do :; done\nexec sleep 30\n', { mode: 0o755 });
    const run = async (bin: string, platform: NodeJS.Platform) => {
      const timers: { fn: () => void; ms: number }[] = [];
      const c = new Cynod(path.join(dir, bin), {}, { platform, setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {}, ref() {} } as unknown as NodeJS.Timeout; } });
      c.on('error', () => {});
      await c.start();
      let how = '';
      (c as unknown as { proc: NodeJS.EventEmitter }).proc.once('exit', (code: number | null, sig: string | null) => { how = sig ?? `code ${code}`; });
      const done = c.stop();
      void c.stop(); // a second stop changes nothing
      let resolved = false;
      void done.then(() => { resolved = true; });
      return { c, timers, how: () => how, resolved: () => resolved };
    };
    const until = async (f: () => boolean, ms: number) => { for (let t = 0; t < ms && !f(); t += 20) await sleep(20); return f(); };
    // Windows, a child that ends on its own once stdin closes: no signal, one kill timer of STOP_GRACE_MS that never fires.
    const a = await run('eof.sh', 'win32');
    const aOk = await until(a.resolved, 3000) && a.how() === 'code 0' && a.timers.length === 1 && a.timers[0].ms === STOP_GRACE_MS && !a.c.running;
    // Windows, a child that stays: still running after its stdin closed; only the held timer kills it, and stop() resolves then.
    const b = await run('stuck.sh', 'win32');
    await sleep(600);
    const bAlive = b.c.running && !b.resolved();
    b.timers[0]?.fn();
    const bOk = bAlive && b.timers.length === 1 && await until(b.resolved, 3000) && b.how() === 'SIGTERM';
    // Linux: SIGTERM at once (cynod's signal handler runs the same stop), no timer.
    const l = await run('stuck.sh', 'linux');
    const lOk = await until(l.resolved, 3000) && l.how() === 'SIGTERM' && l.timers.length === 0;
    const ok9 = aOk && bOk && lOk;
    suite.count(ok9);
    console.log(`${ok9 ? 'PASS' : 'FAIL'} CY-stop-win32: stdin closed -> ${a.how()} (timers ${a.timers.length}); a stuck child ${bAlive ? 'kept running' : 'did not keep running'} until the timer, then ${b.how()}; linux ${l.how()} (timers ${l.timers.length})`);
    for (const x of [a, b, l]) if (x.c.running) (x.c as unknown as { proc: { kill(s: string): void } }).proc.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  suite.end();
  finished = true;
  process.exit();
}
// A promise that never settles leaves no timer, so Node would end the run early with exit 0 and skip the checks after it: a run that ends
// before main finished prints FAIL and exits 1.
let finished = false;
process.on('beforeExit', () => {
  if (finished) return;
  console.log('FAIL selftest-cynod ended before main finished: a call never settled');
  process.exitCode = 1;
});
main().catch(e => { console.log(`FAIL selftest-cynod main threw: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
