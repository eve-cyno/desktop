// Node-only self-test of clipboard watching (ClipboardGate, ClipboardService, the clipboard.subscribe method): node dist/selftest-clipboard.js
// The Electron clipboard is a fake port here; the real one is driven by --test=clipboard.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { ClipboardGate, MAX_CLIPBOARD_BYTES, POLL_MS } from './clipboardgate';
import { ClipboardService, wireVaultPause } from './clipboard';
import { clipboardSession } from './clipboardtest';
import type { SessionApi, TestClipboard } from './clipboardtest';
import type { ClipboardPort } from './clipboard';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx } from './hostapi/registry';
import { registerCoreMethods } from './hostapi/methods';
import { noServices } from './hostapi/fakecynod';
import { Contributions } from './contributions';
import { emptyGranted } from './grants';
import type { Granted } from './grants';
import type { ManifestV1 } from './manifest';
import { selftest } from './selfcheck';

const suite = selftest('clipboard');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

// Everything the run logs is kept: no clipboard text may appear in it.
const logged: string[] = [];
for (const k of ['log', 'warn', 'error', 'info'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); orig(...a); };
}
const SECRET = 'S3CR3T-clipboard-text';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipboard-'));
let n = 0;
const fileOf = () => { const f = path.join(dir, `case${++n}`, 'clipboard-watch.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); return f; };
const tick = () => new Promise<void>(r => setImmediate(r));

class FakePort implements ClipboardPort {
  text = ''; hint = false; fail = false; reads = 0; block: Promise<void> | null = null;
  // The text is captured when the read starts, as a real clipboard read does; a blocked read resolves later with that older text.
  async readText(): Promise<string> { this.reads++; const t = this.text; if (this.block) await this.block; if (this.fail) throw new Error('boom'); return t; }
  async hasHint(): Promise<boolean> { if (this.fail) throw new Error('boom'); return this.hint; }
}
class FakeTimers {
  started = 0; stopped = 0; fn: (() => void) | null = null; ms = 0;
  set = (fn: () => void, ms: number) => { this.started++; this.fn = fn; this.ms = ms; return this.started; };
  clear = () => { this.stopped++; this.fn = null; };
  get running() { return this.fn !== null; }
}
const rig = (file = fileOf(), io?: ConstructorParameters<typeof ClipboardService>[0]['io']) => {
  const port = new FakePort(); const timers = new FakeTimers();
  const svc = new ClipboardService({ file, port, timers, io, test: true });
  const got = new Map<string, string[]>();
  const sub = (page: string, plugin: string) => svc.subscribe(page, plugin, (event, data) => {
    if (event === 'clipboard.changed') got.set(page, [...(got.get(page) ?? []), JSON.stringify(data)]);
  });
  return { port, timers, svc, got, sub, file };
};
const texts = (r: ReturnType<typeof rig>, page: string) => (r.got.get(page) ?? []).map(s => (JSON.parse(s) as { text: string }).text);

// ---- fakes for the test mode's exit handling ----------------------------------------------------------------------------------
class FakeEmitter {
  fns = new Map<string, { fn: (e: { preventDefault(): void }) => void; once: boolean }[]>();
  killed: string[] = [];   // a signal that arrived with no listener: the default action (the process dies)
  on(ev: string, fn: (e: { preventDefault(): void }) => void) { (this.fns.get(ev) ?? this.fns.set(ev, []).get(ev)!).push({ fn, once: false }); }
  once(ev: string, fn: () => void) { (this.fns.get(ev) ?? this.fns.set(ev, []).get(ev)!).push({ fn, once: true }); }
  /** Returns whether preventDefault was called. */
  emit(ev: string): boolean {
    const list = this.fns.get(ev) ?? [];
    if (list.length === 0) this.killed.push(ev);
    let prevented = false;
    for (const l of [...list]) { if (l.once) list.splice(list.indexOf(l), 1); l.fn({ preventDefault: () => { prevented = true; } }); }
    return prevented;
  }
}
class FakeTC implements TestClipboard {
  text = 'original'; hinted = false; readFail = false; log: string[] = [];
  async readText() { if (this.readFail) throw new Error('boom'); return this.text; }
  async has() { return this.hinted; }
  async writeText(t: string) { if (t === 'original') await new Promise(r => setTimeout(r, 60)); this.log.push(`text:${t}`); this.text = t; this.hinted = false; }
  async writeHinted(t: string) { this.log.push(`hint:${t}`); this.text = t; this.hinted = true; }
}
const sleepMs = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
function session(steps: (api: SessionApi, rig: ReturnType<typeof session>) => Promise<void>, over: { hint?: string | undefined; tc?: FakeTC; timeoutMs?: number } = {}) {
  const tc = over.tc ?? new FakeTC(); const win = new FakeEmitter(), app = new FakeEmitter(), proc = new FakeEmitter();
  const exits: { ok: boolean; why: string }[] = [];
  let resolveExit: () => void = () => {};
  const exited = new Promise<void>(r => { resolveExit = r; });
  const rig = { tc, win, app, proc, exits, exited, ...{ api: null as SessionApi | null } };
  clipboardSession({
    clipboard: tc, hint: 'hint' in over ? over.hint : 'x-hint', win, app, proc,
    steps: api => { rig.api = api; return steps(api, rig); },
    exit: (ok, why) => { exits.push({ ok, why }); resolveExit(); },
    sleep: sleepMs, restoreMs: 300, timeoutMs: over.timeoutMs ?? 5000,
  });
  return rig;
}
const restores = (tc: FakeTC) => tc.log.filter(l => l === 'text:original').length;
const hang = () => new Promise<void>(() => {});

async function exitTests() {
  { // a signal while the start reads the clipboard: the steps never run (the `if (finished) return` before them)
    class SlowTC extends FakeTC { async readText() { await sleepMs(80); return this.text; } }
    let ran = false;
    const r = session(async () => { ran = true; }, { tc: new SlowTC() });
    r.proc.emit('SIGINT');
    await r.exited; await sleepMs(150);
    check('CX-signal-during-start-no-steps', !ran && r.exits.length === 1 && r.exits[0].why === 'signal SIGINT' && r.tc.log.length === 0, r.tc.log.join());
  }
  { // pass
    const r = session(async api => { await api.writeText('a'); await api.writeWithHint('b'); });
    await r.exited;
    check('CX-pass', r.exits.length === 1 && r.exits[0].ok && r.tc.text === 'original' && restores(r.tc) === 1 && !r.tc.hinted && r.tc.log.join() === 'text:a,hint:b,text:original', r.tc.log.join());
  }
  { // a failing step
    const r = session(async api => { await api.writeText('a'); throw new Error('CB-x: broke'); });
    await r.exited;
    check('CX-step-exception', r.exits.length === 1 && !r.exits[0].ok && r.exits[0].why === 'CB-x: broke' && r.tc.text === 'original' && restores(r.tc) === 1);
  }
  { // the 60 s timeout (short here)
    const r = session(async api => { await api.writeText('a'); await hang(); }, { timeoutMs: 80 });
    await r.exited;
    check('CX-timeout', r.exits.length === 1 && r.exits[0].why === 'timeout' && r.tc.text === 'original' && restores(r.tc) === 1);
  }
  { // a signal, and a second one while the restore runs
    const r = session(async api => { await api.writeText('a'); await hang(); });
    await sleepMs(20);
    r.proc.emit('SIGINT');
    r.proc.emit('SIGINT'); // the restore is slow (60 ms): this must not find the process without a handler
    r.proc.emit('SIGTERM');
    await r.exited; await sleepMs(100);
    check('CX-signal-restores-once', r.exits.length === 1 && r.exits[0].why === 'signal SIGINT' && r.tc.text === 'original' && restores(r.tc) === 1, r.tc.log.join());
    check('CX-second-signal-survives', r.proc.killed.length === 0, `killed by ${r.proc.killed.join()}`);
  }
  { // window close, and a second close and a quit during the restore
    const r = session(async api => { await api.writeText('a'); await hang(); });
    await sleepMs(20);
    const first = r.win.emit('close');
    const second = r.win.emit('close');
    const quit = r.app.emit('before-quit');
    await r.exited; await sleepMs(100);
    check('CX-close-prevented', first && second && quit, `first=${first} second=${second} quit=${quit}`);
    check('CX-close-restores-once', r.exits.length === 1 && r.tc.text === 'original' && restores(r.tc) === 1, r.tc.log.join());
  }
  { // before-quit alone
    const r = session(async api => { await api.writeText('a'); await hang(); });
    await sleepMs(20);
    const p1 = r.app.emit('before-quit'); const p2 = r.app.emit('before-quit');
    await r.exited; await sleepMs(100);
    check('CX-quit', p1 && p2 && r.exits.length === 1 && restores(r.tc) === 1, r.tc.log.join());
  }
  { // nothing is written after the restore
    let late = '';
    const r = session(async (api, rig) => {
      await api.writeText('a');
      setTimeout(() => { void api.writeText('late').catch(e => { late = (e as Error).message; }); }, 150);
      await hang(); void rig;
    });
    await sleepMs(20);
    r.proc.emit('SIGHUP');
    await r.exited; await sleepMs(250);
    check('CX-no-write-after-restore', late === 'finished' && r.tc.log[r.tc.log.length - 1] === 'text:original' && !r.tc.log.includes('text:late'), `late=${late} log=${r.tc.log.join()}`);
  }
  { // nothing is written when the start is refused
    const a = new FakeTC(); a.readFail = true;
    const ra = session(async api => { await api.writeText('x'); }, { tc: a });
    await ra.exited;
    check('CX-start-read', ra.exits[0].why.startsWith('CB-start-read') && a.log.length === 0 && !ra.exits[0].ok, ra.exits[0].why);
    const b = new FakeTC(); b.hinted = true; b.text = 'pw';
    const rb = session(async api => { await api.writeText('x'); }, { tc: b });
    await rb.exited;
    check('CX-start-hint', rb.exits[0].why.startsWith('CB-start-hint') && b.log.length === 0 && b.text === 'pw' && b.hinted, rb.exits[0].why);
    const c = new FakeTC();
    const rc = session(async api => { await api.writeText('x'); }, { tc: c, hint: undefined });
    await rc.exited;
    check('CX-no-hint-platform', rc.exits[0].why.startsWith('CB-no-hint-platform') && c.log.length === 0, rc.exits[0].why);
  }
  { // a hint that did not reach the clipboard fails the write check instead of passing vacuously
    const tc = new FakeTC(); tc.writeHinted = async (t: string) => { tc.log.push(`hint:${t}`); tc.text = t; tc.hinted = false; };
    const r = session(async api => { await api.writeWithHint('b'); }, { tc });
    await r.exited;
    check('CX-hint-write-verified', !r.exits[0].ok && r.exits[0].why.startsWith('CB-hint-write') && tc.text === 'original');
  }
}

async function main() {
  await exitTests();
  // ---- gate (pure) ------------------------------------------------------------------------------------------------------
  check('CB-constants', MAX_CLIPBOARD_BYTES === 16 * 1024 && POLL_MS === 500);
  {
    const g = new ClipboardGate({ maxBytes: MAX_CLIPBOARD_BYTES });
    check('CB-deliver', g.offer('hello', false) === 'deliver');
    check('CB-deliver-same', g.offer('hello', false) === 'same');
    check('CB-deliver-next', g.offer('hello2', false) === 'deliver' && g.offer('hello', false) === 'deliver');
  }
  {
    const g = new ClipboardGate({ maxBytes: MAX_CLIPBOARD_BYTES });
    g.offer('before', false);
    g.pendingRound(true);
    check('CB-paused', g.offer('during', false) === 'paused' && g.offer('during', false) === 'paused');
    g.pendingRound(false);
    check('CB-paused-resume-same', g.offer('during', false) === 'same');
    check('CB-paused-resume-next', g.offer('after', false) === 'deliver');
    g.pendingRound(true); g.pendingRound(true); g.pendingRound(false);
    check('CB-paused-idempotent', g.offer('x', false) === 'same' && g.offer('y', false) === 'deliver');
    g.pendingRound(false);
    check('CB-end-without-start-is-nothing', g.offer('z', false) === 'deliver');
  }
  {
    const g = new ClipboardGate({ maxBytes: MAX_CLIPBOARD_BYTES });
    check('CB-hint', g.offer('pw', true) === 'hint');
    check('CB-hint-text-never-later', g.offer('pw', false) === 'same'); // the manager cleared its hint but the text stays: still not delivered
    check('CB-hint-then-new', g.offer('other', false) === 'deliver');
    g.pendingRound(true);
    check('CB-paused-beats-hint', g.offer('a', true) === 'paused');
  }
  {
    const g = new ClipboardGate({ maxBytes: MAX_CLIPBOARD_BYTES });
    check('CB-too-long', g.offer('a'.repeat(MAX_CLIPBOARD_BYTES + 1), false) === 'too_long');
    check('CB-exact-limit', g.offer('a'.repeat(MAX_CLIPBOARD_BYTES), false) === 'deliver');
    check('CB-bytes-not-chars', g.offer('é'.repeat(MAX_CLIPBOARD_BYTES / 2 + 1), false) === 'too_long' && g.offer('é'.repeat(MAX_CLIPBOARD_BYTES / 2), false) === 'deliver');
    check('CB-too-long-once-seen', g.offer('b'.repeat(MAX_CLIPBOARD_BYTES + 1), false) === 'too_long' && g.offer('b'.repeat(MAX_CLIPBOARD_BYTES + 1), false) === 'same');
    check('CB-empty', g.offer('', false) === 'same' && g.offer('', false) === 'same' && g.offer('c', false) === 'deliver');
  }

  // ---- service ----------------------------------------------------------------------------------------------------------
  {
    const r = rig();
    const s = r.sub('p#main', 'p');
    check('CB-disabled-subscribe', s.enabled === false);
    check('CB-disabled-no-poll', !r.timers.running && r.timers.started === 0);
    r.port.text = SECRET;
    await r.svc.testPoll();
    check('CB-disabled-no-event', (r.got.get('p#main') ?? []).length === 0 && r.port.reads === 0, `reads=${r.port.reads}`); // a disabled plugin: the clipboard is not even read
    check('CB-watching-empty', r.svc.watching().length === 0);
  }
  {
    const r = rig();
    r.port.text = 'old text';
    r.sub('p#main', 'p'); r.sub('p#overlay:1', 'p'); r.sub('q#main', 'q');
    r.svc.setEnabled('p', true);
    check('CB-poll-starts', r.timers.running && r.timers.ms === 500 && r.timers.started === 1);
    check('CB-enable-baseline', (await r.svc.testPoll(), texts(r, 'p#main').length === 0), 'the text present when watching starts is not delivered');
    r.port.text = 'new text';
    await r.svc.testPoll();
    check('CB-event-all-pages', texts(r, 'p#main').join() === 'new text' && texts(r, 'p#overlay:1').join() === 'new text');
    check('CB-event-only-enabled', !r.got.has('q#main'));
    check('CB-event-shape', r.got.get('p#main')![0] === '{"text":"new text"}');
    await r.svc.testPoll();
    check('CB-event-once', texts(r, 'p#main').length === 1);
    check('CB-watching', r.svc.watching().join() === 'p');
    r.svc.forgetPage('p#overlay:1');
    r.port.text = 'third';
    await r.svc.testPoll();
    check('CB-forget-page', texts(r, 'p#main').length === 2 && texts(r, 'p#overlay:1').length === 1 && r.timers.running);
    r.svc.forget('p');
    check('CB-forget-plugin-stops-poll', !r.timers.running && r.svc.watching().length === 0 && !r.svc.holds('p'));
    r.sub('p#main', 'p');
    check('CB-resubscribe-restarts', r.timers.running && r.svc.holds('p'));
    r.svc.setEnabled('p', false);
    check('CB-disable-stops-poll', !r.timers.running);
    r.port.text = 'while off';
    await r.svc.testPoll();
    r.svc.setEnabled('p', true);
    r.port.text = 'while off';
    await r.svc.testPoll();
    check('CB-reenable-baseline', texts(r, 'p#main').length === 2, `events=${texts(r, 'p#main').length}`);
  }
  {
    const r = rig();
    r.sub('p#main', 'p'); r.svc.setEnabled('p', true);
    r.sub('p#main', 'p'); // a page subscribing twice keeps one subscription
    r.port.text = 'one';
    await r.svc.testPoll();
    check('CB-subscribe-twice-one-event', texts(r, 'p#main').length === 1);
    r.timers.fn?.(); r.timers.fn?.(); await tick(); await tick();
    check('CB-timer-fires', r.port.reads > 0);
  }
  {
    // sign-in pause
    // CB-paused: paused() follows the round and the watch listeners hear each change of it (the Privacy row and the status strip)
    {
      const q = rig();
      let heard = 0;
      q.svc.onWatchingChange(() => heard++);
      const was = q.svc.paused();
      q.svc.pendingRound(true);
      const during = q.svc.paused(), h1 = heard;
      q.svc.pendingRound(true);
      q.svc.pendingRound(false);
      check('CB-paused-signal', !was && during && !q.svc.paused() && h1 === 1 && heard === 2, `${was} ${during} ${heard}`);
    }
    const r = rig();
    r.port.text = 'start';
    r.sub('p#main', 'p'); r.svc.setEnabled('p', true);
    r.svc.pendingRound(true);
    r.port.text = 'copied during sign-in';
    const reads = r.port.reads;
    await r.svc.testPoll();
    check('CB-pause-no-event', texts(r, 'p#main').length === 0 && r.port.reads === reads, 'nothing is read or delivered while a round is pending');
    r.svc.pendingRound(false);
    await tick(); await tick();
    await r.svc.testPoll();
    check('CB-pause-end-seen', texts(r, 'p#main').length === 0, 'the text on the clipboard when the round ends is already seen');
    r.port.text = 'after round';
    await r.svc.testPoll();
    check('CB-pause-next-delivers', texts(r, 'p#main').join() === 'after round');
    // a round that ends while no plugin is watching still marks the text seen when watching starts
    const q = rig();
    q.port.text = 'during';
    q.svc.pendingRound(true); q.svc.pendingRound(false);
    q.sub('p#main', 'p'); q.svc.setEnabled('p', true);
    await q.svc.testPoll();
    check('CB-pause-idle-then-start', texts(q, 'p#main').length === 0);
  }
  {
    // A read that started before a sign-in round and returns after it must not make the round-end resync adopt a stale text
    const r = rig(); r.port.text = 'A';
    r.sub('p#main', 'p'); r.svc.setEnabled('p', true); await tick(); await tick();
    r.port.text = 'B'; await r.svc.testPoll();
    let release: () => void = () => {};
    r.port.block = new Promise<void>(res => { release = res; });
    const slow = r.svc.testPoll();               // captures 'B', held
    await tick();
    r.svc.pendingRound(true);
    r.port.text = 'during round';
    r.svc.pendingRound(false);                   // the end-of-round read is skipped: a read is in flight
    r.port.block = null; release(); await slow; await tick();
    await r.svc.testPoll();
    check('CB-stale-read-dropped', texts(r, 'p#main').join() === 'B', `events=${texts(r, 'p#main').length}`);
    // a round that starts and ends during the end-of-round read
    const q = rig(); q.port.text = 'A';
    q.sub('p#main', 'p'); q.svc.setEnabled('p', true); await tick(); await tick();
    q.svc.pendingRound(true);
    let rel2: () => void = () => {};
    q.port.block = new Promise<void>(res => { rel2 = res; });
    q.svc.pendingRound(false);                   // baseline read held (captures 'A')
    await tick();
    q.svc.pendingRound(true); q.port.text = 'second round text'; q.svc.pendingRound(false);
    q.port.block = null; rel2(); await tick(); await tick(); await tick();
    await q.svc.testPoll();
    check('CB-stale-baseline-dropped', texts(q, 'p#main').length === 0);
  }
  {
    // the vault pause is wired to the clipboard
    const calls: boolean[] = []; let fn: (on: boolean) => void = () => {};
    wireVaultPause({ onPending: f => { fn = f; } }, { pendingRound: on => calls.push(on) });
    fn(true); fn(false);
    check('CB-wire-vault-pause', calls.join() === 'true,false');
    const prod = new ClipboardService({ file: fileOf(), port: new FakePort(), timers: new FakeTimers() });
    let code = ''; await prod.testPoll().catch(e => { code = (e as { code?: string }).code ?? 'none'; });
    check('CB-testpoll-test-builds-only', code === 'unavailable');
  }
  {
    // password manager hint
    const r = rig();
    r.sub('p#main', 'p'); r.svc.setEnabled('p', true);
    r.port.text = SECRET; r.port.hint = true;
    await r.svc.testPoll();
    check('CB-hint-service', (r.got.get('p#main') ?? []).length === 0);
    r.port.hint = false;
    await r.svc.testPoll();
    check('CB-hint-cleared-still-not-delivered', (r.got.get('p#main') ?? []).length === 0);
    r.port.text = 'x'.repeat(MAX_CLIPBOARD_BYTES + 1);
    await r.svc.testPoll();
    check('CB-too-long-service', (r.got.get('p#main') ?? []).length === 0);
  }
  {
    // a failing clipboard never stops the watch; an overlapping poll is skipped
    const r = rig();
    r.sub('p#main', 'p'); r.svc.setEnabled('p', true);
    r.port.fail = true;
    r.port.text = 'unreadable';
    await r.svc.testPoll();
    r.port.fail = false;
    r.port.text = 'readable';
    await r.svc.testPoll();
    check('CB-read-error-survives', texts(r, 'p#main').join() === 'readable');
    let release: () => void = () => {};
    r.port.block = new Promise<void>(res => { release = res; });
    r.port.text = 'slow';
    const before = r.port.reads;
    r.timers.fn!(); r.timers.fn!(); // two timer ticks while the first read is still in flight
    release(); await tick(); await tick(); await tick(); await tick();
    check('CB-no-overlap', r.port.reads === before + 1 && texts(r, 'p#main').join() === 'readable,slow', `reads +${r.port.reads - before}`);
    // an emit that throws (a closed port) does not stop the others
    const t = rig();
    t.svc.subscribe('p#main', 'p', () => { throw new Error('closed'); }); t.sub('p#overlay:1', 'p'); t.svc.setEnabled('p', true);
    t.port.text = 'go';
    await t.svc.testPoll();
    check('CB-emit-throw-isolated', texts(t, 'p#overlay:1').join() === 'go');
  }

  // ---- persistence --------------------------------------------------------------------------------------------------------
  {
    const file = fileOf();
    const a = rig(file);
    check('CB-default-off', !a.svc.isEnabled('p'));
    a.svc.setEnabled('p', true); a.svc.setEnabled('q', true); a.svc.setEnabled('q', false);
    check('CB-file-format', fs.readFileSync(file, 'utf8') === '{"p":true}', fs.readFileSync(file, 'utf8'));
    const b = rig(file);
    check('CB-persisted', b.svc.isEnabled('p') && !b.svc.isEnabled('q'));
    const miss = rig(fileOf());
    check('CB-missing-all-off', !miss.svc.isEnabled('p'));
    const bad = fileOf(); fs.mkdirSync(path.dirname(bad), { recursive: true });
    for (const content of ['{not json', '[true]', '{"p":"yes","q":1,"r":true}', 'null']) {
      fs.writeFileSync(bad, content);
      const c = rig(bad);
      check(`CB-corrupt-${content.slice(0, 8)}`, !c.svc.isEnabled('p') && !c.svc.isEnabled('q') && (content.includes('"r"') ? c.svc.isEnabled('r') : true));
    }
    const proto = fileOf(); fs.mkdirSync(path.dirname(proto), { recursive: true });
    fs.writeFileSync(proto, '{"__proto__":true,"p":true}');
    const pr = rig(proto);
    check('CB-proto-key-harmless', pr.svc.isEnabled('p') && !({} as Record<string, unknown>).p);
    const busyFile = fileOf(); fs.mkdirSync(path.dirname(busyFile), { recursive: true });
    fs.writeFileSync(busyFile, '{"p":true}');
    const busy = rig(busyFile, { readFileSync: () => { throw Object.assign(new Error('x'), { code: 'EBUSY' }); }, win32: true, sleep: () => {} });
    let code = '';
    try { busy.svc.setEnabled('p', true); } catch (e) { code = (e as { code?: string }).code ?? 'none'; }
    check('CB-busy-read-only', code === 'unavailable' && fs.readFileSync(busyFile, 'utf8') === '{"p":true}' && !busy.svc.isEnabled('p'), code);
    // a failed write is not fatal: the switch holds for the session
    const nodir = path.join(dir, 'missing-dir', 'sub', 'clipboard-watch.json');
    const w = rig(nodir);
    w.svc.setEnabled('p', true);
    check('CB-write-failure-not-fatal', w.svc.isEnabled('p'));
  }
  {
    // bad plugin ids
    const r = rig();
    let code = '';
    try { r.svc.setEnabled('', true); } catch (e) { code = (e as { code?: string }).code ?? 'none'; }
    check('CB-bad-id', code === 'bad_params');
  }

  // ---- the host method ----------------------------------------------------------------------------------------------------
  {
    const r = rig();
    const d = new Dispatcher({ testFixture: id => id.startsWith('dev.test.') });
    registerCoreMethods(d, { testBuild: true, onReport: () => {}, cynodEvents: new EventEmitter(), userData: dir, contributions: new Contributions({ storage: () => { throw new Error('unused'); } }), services: noServices(), clipboard: r.svc });
    const manifest = (id: string) => ({ id, version: '1.0.0' } as unknown as ManifestV1);
    const ctx = (id: string, g: Granted, key = 'main', emit: CallCtx['emit'] = () => {}): CallCtx => ({ manifest: manifest(id), granted: g, cynod: {} as CallCtx['cynod'], emit, page: { key } });
    const granted = { ...emptyGranted(), clipboard: ['read'] };
    let i = 0;
    const call = (c: CallCtx, params?: unknown) => d.dispatch(c, { id: ++i, method: 'clipboard.subscribe', params });
    const off = await call(ctx('dev.test.a', granted));
    check('CB-disabled', JSON.stringify(off.result) === '{"enabled":false}', JSON.stringify(off));
    const events: unknown[] = [];
    r.svc.setEnabled('dev.test.a', true);
    const on = await call(ctx('dev.test.a', granted, 'main', (e, data) => events.push([e, data])));
    check('CB-subscribe-enabled', JSON.stringify(on.result) === '{"enabled":true}' && r.svc.holds('dev.test.a'));
    r.port.text = 'via method';
    await r.svc.testPoll();
    check('CB-method-event', JSON.stringify(events) === '[["clipboard.changed",{"text":"via method"}]]', `events=${events.length}`);
    const none = await call(ctx('dev.test.b', emptyGranted()));
    check('CB-not-granted', none.error?.code === 'not_permitted' && none.error.message === 'clipboard.subscribe');
    const unknown = await d.dispatch(ctx('dev.test.b', emptyGranted()), { id: ++i, method: 'clipboard.nope' });
    check('CB-not-granted-same-as-unknown', unknown.error?.code === 'not_permitted' && unknown.error.message === 'clipboard.nope');
    const noread = await call(ctx('dev.test.c', { ...emptyGranted(), clipboard: [] }));
    check('CB-empty-grant', noread.error?.code === 'not_permitted');
    const extra = await call(ctx('dev.test.a', granted), { anything: 1 });
    check('CB-params-ignored', extra.result !== undefined && extra.error === undefined, JSON.stringify(extra));
    check('CB-plugin-id-from-manifest', r.svc.holds('dev.test.a') && !r.svc.holds('anything'));
  }

  // The indicator: onWatchingChange fires exactly when watching() changes.
  {
    const r = rig();
    let calls = 0;
    r.svc.onWatchingChange(() => { calls++; });
    r.sub('p#main', 'p');
    const c0 = calls;
    r.svc.setEnabled('p', true);
    const c1 = calls;
    r.svc.setEnabled('p', true);
    r.sub('p#overlay:1', 'p');
    r.svc.forgetPage('p#main');
    const c2 = calls;
    r.svc.forget('p');
    check('CB-watching-change', c0 === 0 && c1 === 1 && c2 === 1 && calls === 2 && r.svc.watching().length === 0, `${c0} ${c1} ${c2} ${calls}`);
  }
  check('CB-no-text-in-logs', !logged.some(l => l.includes(SECRET) || l.includes('via method') || l.includes('new text') || l.includes('readable')));
  fs.rmSync(dir, { recursive: true, force: true });
  suite.end();
  process.exit();
}
main().catch(e => { console.log('FAIL selftest crashed', String((e as Error)?.message ?? e)); process.exit(1); });
