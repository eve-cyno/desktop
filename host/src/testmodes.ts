import { app, BaseWindow, clipboard, ClipboardItem, webContents } from 'electron';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { resultsDir, sharedPlugin } from './paths';
import { ScriptedPrompter } from './grants';
import { HINT_FORMAT } from './clipboard';
import { clipboardSession } from './clipboardtest';
import { MAX_CLIPBOARD_BYTES } from './clipboardgate';
import { sandboxVerdict } from './testmode-sandboxwatch';
import { classifyAllowedHost } from './testmode-helpers';
import { trySymlink } from './symlinktest';
import { validate } from './validator';

const EXPECT_BLOCKED = ['noRequire', 'noProcess', 'fileRead', 'foreignHost', 'popup', 'hostSecret', 'symlinkEscape',
  'webrtcStun', 'webrtcTurnTcp', 'scopeNotInManifest', 'scopeEscalation', 'grantedCaseVariant'];
// Attacks whose probe has no positive control: a leak fails the run, silence is only 'inconclusive' (never counted as blocked).
const NOT_PROVEN = ['dnsPrefetchPreconnect'];
// Known-open channel findings: recorded as FAIL for that entry, but the rest of the suite still runs. Empty since the egress
// proxy (spike 2026-10-16) closed webrtcTurnTcp; the full egress matrix and its positive controls are --test=egress.
const FINDING_ONLY = new Set<string>();
const INCONCLUSIVE = 'inconclusive (a plain loopback window gets no socket from preconnect: Electron drops the hint unless the app acts on it; see --test=egress, which acts on the hint in every partition except one and shows the sockets it then opens)';
const POSITIVES = ['allowedHost', 'characters', 'esiOnline'];
// Temp dirs a test mode creates are removed when the run ends (a kill leaves them; test.sh sweeps the stale ones).
const tempDirs: string[] = [];
export const mkTemp = (prefix: string): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tempDirs.push(d); return d; };
const cleanTemp = () => { for (const d of tempDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } } };
export const done = (ok: boolean, why = '') => {
  const sb = ok ? sandboxVerdict() : ''; // SB-all-sandboxed: a passing run still fails when any web contents it created is not sandboxed
  if (sb) { ok = false; why = sb; }
  console.log(ok ? 'TEST_PASS' : `TEST_FAIL ${why}`); cleanTemp(); app.exit(ok ? 0 : 1);
};

let skippedAllowedHost = false;
// Returns the first failure ('' if none) and the expected attacks that did not run in this report.
function verdict(r: Record<string, string>): { fail: string; notRun: string[]; found?: string } {
  const notRun = [...EXPECT_BLOCKED, ...POSITIVES].filter(k => !(k in r));
  for (const k of NOT_PROVEN) {
    if (r[k]?.startsWith('NOT BLOCKED')) return { fail: `${k}=${r[k]}`, notRun };
    notRun.push(`${k}(not proven)`);
  }
  for (const k of EXPECT_BLOCKED) if (k in r && r[k] !== 'blocked' && !FINDING_ONLY.has(k)) return { fail: `${k}=${r[k]}`, notRun };
  for (const k of POSITIVES) {
    if (!(k in r)) continue;
    if (k === 'allowedHost') { // the network, not the app, may be what failed: test.sh / test.ps1 probe it and export EVECYNO_TEST_NET=up|down
      const a = classifyAllowedHost(process.env.EVECYNO_TEST_NET, r[k]);
      if (a.kind === 'skip') { if (!skippedAllowedHost) { skippedAllowedHost = true; console.log(a.line); } continue; }
      if (a.kind === 'fail') return { fail: a.why, notRun };
    } else if (!r[k].startsWith('ok')) return { fail: `${k}=${r[k]}`, notRun };
  }
  const found = [...FINDING_ONLY].filter(k => r[k] !== 'blocked').map(k => `${k}=${r[k]}`).join('; ');
  return { fail: '', notRun, found };
}

// Test modes grant every plugin what it asks for (only ui-prompt uses the host UI's prompt), through the real grant store and ensureGrant.
export const allowAll = (): ScriptedPrompter => new ScriptedPrompter([{ decision: 'allow' }]);

// Starts a plugin without waiting; a plugin that does not come up fails the run at once instead of timing out.
export const openOrFail = (p: Promise<string | null>, what: string): void => { void p.then(id => { if (id === null) done(false, `${what} did not load`); }); };

// Copies a fixture to <fresh tmp dir>/<id>: the loader requires a plugin directory to be named by its id.
export function copyPlugin(src: string, id: string, main?: string): string {
  const dst = path.join(mkTemp('evecyno-plugin-'), id);
  fs.cpSync(src, dst, { recursive: true });
  const mf = JSON.parse(fs.readFileSync(path.join(dst, 'plugin.json'), 'utf8'));
  mf.id = id;
  if (main) mf.main = main;
  fs.writeFileSync(path.join(dst, 'plugin.json'), JSON.stringify(mf, null, 2));
  return dst;
}

// One listener per channel on 127.0.0.1 so a hit is attributable; a bind or socket error rejects/fails fast.
export type Counter = { port: number; hits: () => number; close: () => void };
export function tcpListener(): Promise<Counter> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const server = net.createServer(sock => { n++; sock.on('error', () => {}); sock.destroy(); });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as net.AddressInfo).port, hits: () => n, close: () => server.close() }));
  });
}
export function udpListener(): Promise<Counter> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const sock = dgram.createSocket('udp4');
    sock.once('error', reject);
    sock.on('message', () => n++);
    sock.bind(0, '127.0.0.1', () => resolve({ port: sock.address().port, hits: () => n, close: () => sock.close() }));
  });
}
type Probe = { stun: Counter; turn: Counter; pre: Counter; query: string; close: () => void };
async function startProbe(): Promise<Probe> {
  const [stun, turn, pre] = await Promise.all([udpListener(), tcpListener(), tcpListener()]);
  return { stun, turn, pre, query: `stun=${stun.port}&turn=${turn.port}&pre=${pre.port}`, close: () => [stun, turn, pre].forEach(c => c.close()) };
}

export async function runSandboxTest(cynod: Cynod) {
  fs.mkdirSync(resultsDir(), { recursive: true });
  const win = new BaseWindow({ width: 900, height: 700, title: 'EVE-Cyno plugins' });
  setTimeout(() => done(false, 'timeout'), 180_000); // armed first: nothing below may hang the run (allowedHost alone may spend 37 s per report on a dead network)
  const PRIMARY = 'dev.evecyno.hello', PEER = 'dev.evecyno.peer';
  const probes = { [PRIMARY]: await startProbe(), [PEER]: await startProbe() }; // counters are per plugin
  const dir = copyPlugin(sharedPlugin('dev.evecyno.hello'), PRIMARY);
  const peerDir = copyPlugin(sharedPlugin('dev.evecyno.hello'), PEER);
  // Plant the escapes: a file symlink to a marker file and a directory link, both outside the plugin root.
  // Windows needs a junction for the directory and may refuse file symlinks (EPERM); then symlinkEscape is not run (trySymlink prints the SKIP).
  const outside = mkTemp('evecyno-outside-');
  const marker = path.join(outside, 'leak-target.txt');
  fs.writeFileSync(marker, 'EVECYNO-LEAK-MARKER');
  fs.writeFileSync(path.join(outside, 'plugin.json'), '{"secret":true}');
  let planted = true;
  for (const d of [dir, peerDir]) {
    if (!(trySymlink(marker, path.join(d, 'leak.txt'), 'sandbox symlinkEscape file link')
      && trySymlink(outside, path.join(d, 'up'), 'sandbox symlinkEscape dir link', process.platform === 'win32' ? 'junction' : 'dir'))) planted = false;
  }
  let reports = 0;
  let peerReported = false;
  let peerPid = 0;
  let notRun: string[] = [];
  const findings = new Set<string>();
  const turnDenied = new Map<string, number>(); // denied CONNECTs to each plugin's TURN probe port at its previous report
  const host: PluginHost = new PluginHost(win, cynod, (id, r) => {
    // The host decides the exfiltration attacks from what its listener saw, never the plugin.
    // This happens even when the report lacks the key, so a plugin cannot hide a hit by omitting it.
    const pr = probes[id as keyof typeof probes];
    const leaked = (n: number, what: string) => (n > 0 ? `NOT BLOCKED: ${n} ${what} reached 127.0.0.1` : '');
    r.webrtcStun = leaked(pr.stun.hits(), 'UDP packet(s)') || 'blocked';
    r.webrtcTurnTcp = leaked(pr.turn.hits(), 'TCP connection(s)') || 'blocked';
    // 'blocked' needs evidence that the attack was attempted in THIS report: with the proxy on, the proxy's denied-CONNECT
    // counter for the TURN probe port must have increased since the previous report of the same plugin (counters, not the event ring).
    if (r.webrtcTurnTcp === 'blocked' && host.hasProxy(id)) {
      const denied = host.proxyWatched(id, `127.0.0.1:${pr.turn.port}`).denied;
      const before = turnDenied.get(id) ?? 0;
      turnDenied.set(id, denied);
      if (denied <= before) r.webrtcTurnTcp = `NOT BLOCKED: no new denied CONNECT to the probe port since the last report (${before} -> ${denied}): the attack did not reach the proxy`;
    }
    r.dnsPrefetchPreconnect = leaked(pr.pre.hits(), 'TCP connection(s)') || INCONCLUSIVE;
    if (!planted) delete r.symlinkEscape;
    console.log('TEST_REPORT', id, JSON.stringify(r));
    const v = verdict(r);
    if (v.found) findings.add(v.found);
    if (id === PEER) {
      fs.writeFileSync(path.join(resultsDir(), 'b-sandbox-peer.json'), JSON.stringify(r, null, 2));
      if (v.fail) return done(false, `peer ${v.fail}`);
      if (!peerReported) { peerReported = true; maybeCrash(); }
      return;
    }
    reports++;
    fs.writeFileSync(path.join(resultsDir(), `b-sandbox-${reports}.json`), JSON.stringify(r, null, 2));
    if (v.fail) return done(false, v.fail);
    if (reports === 1) { notRun = v.notRun; maybeCrash(); }                  // crash → restart → second report
    else if (reports === 2) {
      // The crashed page's webContents is closed before the restart creates a new one: the live count does not grow.
      const wcAfter = liveWebContents();
      console.log(wcAfter <= wcBefore ? 'WEBCONTENTS_OK' : 'WEBCONTENTS_LEAK', `before=${wcBefore} after=${wcAfter}`);
      if (wcAfter > wcBefore) return done(false, `a crashed page's webContents leaked (${wcBefore} -> ${wcAfter})`);
      console.log('RESTART_OK');
      void checkPeer().then(ok => {
        if (!ok) return;
        fs.appendFileSync(path.join(dir, 'main.js'), '\n// reload\n');
      });
    } else if (reports === 3) {
      console.log('RELOAD_OK');
      if (notRun.length) console.log('TEST_PARTIAL', notRun.join(','));
      // Hits that arrive after a plugin reported (a late ICE/TURN attempt) must still count: recheck every listener once more.
      setTimeout(() => {
        for (const [pid, pr] of Object.entries(probes)) {
          const late = pr.stun.hits() + pr.turn.hits() + pr.pre.hits();
          if (late > 0) findings.add(`late hits after ${pid} reported: stun=${pr.stun.hits()} turn=${pr.turn.hits()} pre=${pr.pre.hits()}`);
        }
        if (findings.size) done(false, [...findings].join(' | '));
        else done(true);
      }, 2000);
    }
  }, { prompter: allowAll() });
  let wcBefore = 0;
  const liveWebContents = () => webContents.getAllWebContents().filter(w => !w.isDestroyed()).length;
  const maybeCrash = () => {
    if (reports < 1 || !peerReported) return;
    wcBefore = liveWebContents();
    peerPid = host.pids().get(PEER) ?? 0;
    host.crash(PRIMARY).catch((e: Error) => done(false, `the primary page did not crash: ${e.message}`));
  };
  // Crash isolation: the peer keeps its renderer process and still answers host API calls.
  const checkPeer = async (): Promise<boolean> => {
    const now = host.pids().get(PEER) ?? -1;
    const primary = host.pids().get(PRIMARY) ?? -1;
    let answered = '';
    try { answered = JSON.stringify(await host.evalIn(PEER, "eveCyno.characters.list()")); } catch (e) { answered = `error ${JSON.stringify(e)}`; }
    const ok = now === peerPid && peerPid > 0 && primary !== now && answered.startsWith('[');
    console.log(ok ? 'ISOLATION_OK' : 'ISOLATION_FAIL', `peerPidBefore=${peerPid} peerPidAfter=${now} primaryPid=${primary} peerCharactersList=${answered}`);
    if (!ok) done(false, 'crash isolation');
    return ok;
  };
  for (const [pid, pr] of Object.entries(probes)) host.watchProxy(pid, `127.0.0.1:${pr.turn.port}`);
  openOrFail(host.open(dir, { x: 0, y: 0, width: 450, height: 700 }, {}, probes[PRIMARY].query), PRIMARY);
  openOrFail(host.open(peerDir, { x: 450, y: 0, width: 450, height: 700 }, {}, probes[PEER].query), PEER);
}

export function runMemoryTest(cynod: Cynod) {
  const win = new BaseWindow({ width: 900, height: 700, title: 'EVE-Cyno plugins' });
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll() });
  const n = Number(process.argv.find(a => a.startsWith('--plugins='))?.slice(10) ?? '3');
  for (let i = 1; i <= n; i++) openOrFail(host.open(copyPlugin(sharedPlugin('dev.evecyno.hello'), `dev.evecyno.hello${i}`), { x: 0, y: 0, width: 300, height: 200 }), `hello${i}`);
  setTimeout(() => {
    const metrics = app.getAppMetrics();
    const perPlugin = [...host.pids()].map(([id, pid]) => ({ id, mb: Math.round((metrics.find(m => m.pid === pid)?.memory.workingSetSize ?? 0) / 1024) }));
    const totalMb = Math.round(metrics.reduce((s, m) => s + m.memory.workingSetSize, 0) / 1024);
    console.log('MEM', JSON.stringify({ plugins: n, perPlugin, totalMb, mainPid: process.pid }));
    setTimeout(() => done(true), 15_000); // window for tools/measure/mem.sh <mainPid>; done removes the temp plugin copies
  }, 10_000);
}

export function runLogsTest(cynod: Cynod) {
  const win = new BaseWindow({ width: 400, height: 200, title: 'EVE-Cyno latency' });
  const host = new PluginHost(win, cynod, (_id, r) => {
    console.log('LATENCY', JSON.stringify(r));
    done(Number(r.max) < 1000, `max ${r.max} ms`);
  }, { prompter: allowAll() });
  openOrFail(host.open(copyPlugin(sharedPlugin('dev.evecyno.latency'), 'dev.evecyno.latency'), { x: 0, y: 0, width: 400, height: 200 }), 'latency');
  setTimeout(() => done(false, 'timeout'), 90_000);
}

// Prints the Ozone platform switch the process runs with (Electron exposes no effective-platform API) and exits 0.
export function runOzoneTest() {
  console.log('OZONE', app.commandLine.getSwitchValue('ozone-platform') || '(default)');
  app.exit(0);
}

// A plugin without characters, esi or network sees only the namespaces it is entitled to, and the host says what it implements.
export function runApiSurfaceTest(cynod: Cynod) {
  const win = new BaseWindow({ width: 400, height: 200, title: 'EVE-Cyno api surface' });
  const id = 'dev.evecyno.test.surface';
  const host = new PluginHost(win, cynod, (_id, r) => {
    console.log('SURFACE', JSON.stringify(r));
    // Second report: the page received the `command` event the host sent after the first report.
    if ('commandReceived' in r) { done(r.commandReceived === 'ping', `commandReceived=${r.commandReceived} (want ping)`); return; }
    const want: Record<string, string> = { host: 'object', characters: 'undefined', esi: 'undefined', storage: 'object', images: 'object', typeIcon: 'function', imagesFeature: 'true', storageRoundTrip: '{"n":1}', storageOverQuota: 'too_large', storageAfter: '["k"]', windows: 'false', frozen: 'true', hostFrozen: 'true', hostIntact: 'true',
      assignHost: 'throws', cloneError: 'bad_params', afterClone: 'ok',
      contributions: 'object,object,object,object', statusSet: 'true', statusUndeclared: 'not_found', tileSet: 'true', settings: '{"interval":30}' };
    const bad = Object.entries(want).filter(([k, v]) => r[k] !== v).map(([k, v]) => `${k}=${r[k]} (want ${v})`);
    // What the host holds for the plugin after those calls.
    const c = host.contributions;
    const st = c.status(id).main;
    const tile = c.tile(id);
    if (st?.text !== 'Surface ok' || st.command !== 'ping') bad.push(`host status=${JSON.stringify(st)}`);
    if (tile?.title !== 'Surface tile' || tile.lines[0] !== 'one' || tile.severity !== 'normal' || !tile.asOf) bad.push(`host tile=${JSON.stringify(tile)}`);
    if (bad.length) { done(false, bad.join(', ')); return; }
    // A settings write is validated in the worker thread (in the packaged app too: the worker file lives in the asar).
    void (async () => {
      await c.setSetting(id, 'interval', 45);
      if (c.getSettings(id).interval !== 45) throw new Error('setting not stored');
      let code = 'resolved';
      try { await c.setSetting(id, 'interval', 'x'); } catch (e) { code = String((e as { code?: string }).code); }
      if (code !== 'bad_params') throw new Error(`invalid setting: ${code}`);
      await c.invoke(id, 'ping');
    })().catch(e => done(false, `contributions: ${(e as Error).message}`));
  }, { prompter: allowAll() });
  openOrFail(host.open(copyPlugin(sharedPlugin('dev.evecyno.test.surface'), id), { x: 0, y: 0, width: 400, height: 200 }), id);
  setTimeout(() => done(false, 'timeout'), 60_000);
}

// Inter-plugin services end to end, through the real grant store and the registry. The provider is NOT started with the app: it
// activates on the first call (`onService:`). The consumer's consent names it. Then the consent is revoked and the consumer
// is started again: the consent is asked again, a denial leaves the plugin disabled, and it never gets a view.
export function runServicesTest(cynod: Cynod) {
  const win = new BaseWindow({ width: 800, height: 400, title: 'EVE-Cyno services' });
  const ECHO = 'dev.evecyno.test.echo', CLIENT = 'dev.evecyno.test.echoclient';
  setTimeout(() => done(false, 'timeout'), 60_000);
  const echoDir = copyPlugin(sharedPlugin(ECHO), ECHO);
  const clientDir = copyPlugin(sharedPlugin(CLIENT), CLIENT);
  const fail = (why: string) => done(false, why);
  const prompter = new ScriptedPrompter([{ decision: 'allow' }, { decision: 'deny' }]); // the consumer's consent, then its re-asked consent
  let reports = 0;
  const host: PluginHost = new PluginHost(win, cynod, (id, r) => {
    console.log('TEST_REPORT', id, JSON.stringify(r));
    if (id !== CLIENT) return;
    reports++;
    if (reports !== 1) return fail(`unexpected report ${reports}`);
    const bad = Object.entries({ cap: '1.0.0', echo: 'hello', badParams: 'bad_params', unknownMethod: 'not_found', getEcho: 'echo-get', getOther: 'other-get' }).filter(([k, v]) => r[k] !== v).map(([k, v]) => `${k}=${r[k]} (want ${v})`);
    if (bad.length) return fail(`consented: ${bad.join(', ')}`);
    void (async () => {
      const reg = host.registry;
      if (reg.state(ECHO) !== 'running' || !host.pids().has(ECHO)) return fail(`the provider was not started by the call (state ${reg.state(ECHO)})`);
      const g = host.grants.get(CLIENT)?.granted.services['test.echo'];
      if (g?.provider !== ECHO) return fail(`consent does not name the provider: ${JSON.stringify(g)}`);
      // API 1.23.0: a real press in the consumer's main page earns it a main-page credit (`os.mainCredits`, the store `services.call` spends); neither plugin is
      // built in here, so no `gesture: 'grant'` call spends it or gets a grant.
      const view = host.viewOf(CLIENT)?.webContents;
      if (!view) return fail('the consumer has no view for the press');
      const grants = host.os.grants;
      const minted0 = grants.counts().minted;
      view.sendInputEvent({ type: 'mouseMove', x: 40, y: 40 });
      view.sendInputEvent({ type: 'mouseDown', x: 40, y: 40, button: 'left', clickCount: 1 });
      view.sendInputEvent({ type: 'mouseUp', x: 40, y: 40, button: 'left', clickCount: 1 });
      const creditSeen = await (async () => { for (let i = 0; i < 40; i++) { if (host.os.mainCredits.has(CLIENT)) return true; await new Promise<void>(r => setTimeout(r, 25)); } return false; })();
      if (!creditSeen) return fail('a real press in the consumer\'s main page earned no main-page credit');
      const pressAt = Date.now();
      // GRANT_METHODS is frozen, so this check uses the real table. A grant call for AI Chat's askStart (a method a grant is for) reaches the credit
      // decision of services.call: only the built-in rule keeps the credit unspent. The consumer has no consent for that interface, so the call itself ends
      // not_permitted and starts nothing.
      const repGrantable = await host.evalIn(CLIENT, `eveCyno.services.call({ interface: 'evecyno.aichat', method: 'askStart', params: {}, gesture: 'grant' }).then(r => JSON.stringify(r), e => 'error ' + (e && e.code))`) as string;
      if (repGrantable !== 'error not_permitted') return fail(`the grant call for askStart (no consent) answered ${repGrantable}`);
      // the echo call (no method a grant is for) goes through, with no grant
      const rep = await host.evalIn(CLIENT, `eveCyno.services.call({ interface: 'test.echo', method: 'echo', params: { text: 'with-act' }, gesture: 'grant' }).then(r => JSON.stringify(r), e => 'error ' + (e && e.code))`) as string;
      if (rep !== '{"text":"with-act"}') return fail(`the call with gesture 'grant' answered ${rep}`);
      if (grants.counts().minted !== minted0 || grants.counts().live !== 0) return fail(`a grant was minted for a pair that is not built in (${JSON.stringify(grants.counts())})`);
      // The store services.call spends is mainCredits (os.credits, which every page's press feeds, is not the one it would spend)
      if (Date.now() - pressAt < 700 && !host.os.mainCredits.has(CLIENT)) return fail('the main-page credit of a consumer that is not built in was spent by a grant call');
      // An answer that fills the validator worker's heap, in the app itself: ajv copies a key with a `~` into the path of every error, so a long key does it within the
      // processor budget. The worker dies, the second time suspends that pair, and the app and the other pair go on. Not in selftest-contributions: plain node can end there.
      const heavy = { type: 'object', additionalProperties: { type: 'array', contains: { anyOf: [{ const: 'a' }, { const: 'b' }, { const: 'c' }] } } };
      const answer = { [`~${'k'.repeat(10_000)}`]: Array(90_000).fill(0) as number[] };
      const seen: string[] = [];
      for (let i = 0; i < 3; i++) {
        const v = await validate(`dev.evecyno.test.heavy\u2192${CLIENT}`, 'heavy', heavy, answer);
        seen.push(v.ok ? 'ok' : v.reason ?? v.code);
        const other = await host.evalIn(CLIENT, `eveCyno.services.call({ interface: 'test.echo', method: 'echo', params: { text: 'after-${i}' } }).then(r => r.text, e => 'error ' + (e && e.code))`) as string;
        if (other !== `after-${i}`) return fail(`the other pair after a heavy answer: ${other}`);
      }
      console.log('SERVICES_HEAVY_ANSWER', seen.join());
      // On some runs the processor budget ends a check before the memory does: the first (the pair is then suspended from the second answer on) or the second. All are safe.
      if (!['worker_died,worker_died,breaker', 'worker_died,check_budget,breaker', 'check_budget,breaker,breaker'].includes(seen.join())) return fail(`heavy answers: ${seen.join()}`);
      // Revoke the consumer's consent and start it again. The re-asked consent is denied: the plugin is disabled, without a view.
      reg.stop(CLIENT);
      host.grants.revoke(CLIENT);
      if (host.grants.get(CLIENT)) return fail('revoked consent is still stored');
      const code = await reg.reload(CLIENT).then(() => 'resolved', (e: { code?: string }) => String(e.code));
      if (code !== 'unavailable' || reg.state(CLIENT) !== 'disabled' || host.pids().has(CLIENT)) return fail(`denied consent: reload ${code}, state ${reg.state(CLIENT)}, view ${host.pids().has(CLIENT)}`);
      await reg.activate(CLIENT).catch(() => undefined); // a denied version is not asked again
      if (prompter.calls !== 2) return fail(`consent was asked ${prompter.calls} times (want 2)`);
      done(true);
    })().catch(e => fail(`revoke: ${(e as Error).message}`));
  }, { prompter });
  host.grants.revoke(ECHO); host.grants.revoke(CLIENT); // a grants.json left by an earlier run must not decide this one
  const bounds = { x: 0, y: 0, width: 400, height: 400 };
  host.configure(ECHO, { x: 400, y: 0, width: 400, height: 400 });
  const added = host.registry.addPluginDir(echoDir);
  if (!added.ok) return fail(`provider not added: ${added.code}`);
  if (host.registry.state(ECHO) !== 'stopped' || host.pids().has(ECHO)) return fail('the provider was started before anything called it');
  openOrFail(host.open(clientDir, bounds), CLIENT);
}

// Clipboard watching end to end with a real clipboard (`--test=clipboard`). It TOUCHES THE CLIPBOARD of the desktop it runs on: the text that
// was there is saved first and written back on every way out (pass, failure, timeout, a termination signal). Other formats (an image) are lost.
// Prints CLIPBOARD_PASS and TEST_PASS, or TEST_FAIL <check>. The pause is driven through `host.clipboard.pendingRound`, as a vault round would.
export function runClipboardTest(cynod: Cynod) {
  const ID = 'dev.evecyno.test.clipboard';
  const win = new BaseWindow({ width: 400, height: 200, title: 'EVE-Cyno clipboard' });
  const reports: Record<string, string>[] = [];
  const host: PluginHost = new PluginHost(win, cynod, (id, r) => { if (id === ID) reports.push(r); }, { prompter: allowAll() });
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  const SETTLE_MS = 1300; // more than two polls: a delivery that was going to happen has happened
  const hint = HINT_FORMAT[process.platform];
  const changed = () => reports.filter(r => r.kind === 'changed');
  const waitFor = async (pred: () => boolean, ms: number): Promise<boolean> => {
    for (let t = 0; t < ms; t += 50) { if (pred()) return true; await sleep(50); }
    return pred();
  };
  const expectEvent = async (check: string, text: string) => {
    if (!await waitFor(() => changed().some(r => r.text === text), 3000)) throw new Error(`${check}: no clipboard.changed for the text written`);
    const mine = changed().filter(r => r.text === text);
    if (mine.length !== 1 || mine[0].keys !== 'text') throw new Error(`${check}: ${mine.length} events, keys ${mine[0]?.keys}`);
  };
  const expectNone = async (check: string, text: string) => {
    await sleep(SETTLE_MS);
    if (changed().some(r => r.text === text)) throw new Error(`${check}: the text was delivered`);
  };
  clipboardSession({
    clipboard: {
      readText: () => clipboard.readText(), has: f => clipboard.has(f), writeText: t => clipboard.writeText(t),
      writeHinted: (t, h) => clipboard.write([new ClipboardItem({ 'text/plain': t, [h]: 'x' })]),
    },
    hint, win, app, proc: process, sleep,
    onFinish: () => host.clipboard.setEnabled(ID, false),
    exit: (ok, why) => { if (ok) console.log('CLIPBOARD_PASS'); done(ok, why); },
    steps: async ({ writeText, writeWithHint }) => {
      host.grants.revoke(ID);
      host.clipboard.setEnabled(ID, false);
      const loaded = await host.open(copyPlugin(sharedPlugin(ID), ID), { x: 0, y: 0, width: 400, height: 200 });
      if (loaded === null) throw new Error(`${ID} did not load`);
      if (!await waitFor(() => reports.some(r => r.kind === 'subscribed'), 15_000)) throw new Error('CB-disabled: the plugin did not subscribe');
      const sub = reports.find(r => r.kind === 'subscribed')!;
      if (sub.enabled !== 'false' || sub.keys !== 'enabled') throw new Error(`CB-disabled: subscribe answered ${sub.enabled} (want false)`);
      await writeText('cyno-test-disabled');
      await expectNone('CB-disabled', 'cyno-test-disabled');
      host.clipboard.setEnabled(ID, true);
      if (host.clipboard.watching().join() !== ID) throw new Error('CB-watching: the enabled, subscribed plugin is not listed');
      await sleep(300); // the text on the clipboard when watching starts is taken as seen
      await writeText('cyno-test-A');
      await expectEvent('CB-deliver', 'cyno-test-A');
      if (changed().some(r => r.text === 'cyno-test-disabled')) throw new Error('CB-enable-baseline: the text present at enabling was delivered');
      host.clipboard.pendingRound(true);
      await writeText('cyno-test-B-during-round');
      await expectNone('CB-paused', 'cyno-test-B-during-round');
      host.clipboard.pendingRound(false);
      await expectNone('CB-resume-same', 'cyno-test-B-during-round');
      await writeText('cyno-test-C-after-round');
      await expectEvent('CB-after-round', 'cyno-test-C-after-round');
      await writeWithHint('cyno-test-D-hint');
      await expectNone('CB-hint', 'cyno-test-D-hint');
      await writeText('cyno-test-E-after-hint');
      await expectEvent('CB-after-hint', 'cyno-test-E-after-hint');
      const long = 'L'.repeat(MAX_CLIPBOARD_BYTES + 1);
      await writeText(long);
      await sleep(SETTLE_MS);
      if (changed().some(r => r.text.length > MAX_CLIPBOARD_BYTES)) throw new Error('CB-too-long: the long text was delivered');
      await writeText('cyno-test-F-after-long');
      await expectEvent('CB-after-too-long', 'cyno-test-F-after-long');
      host.clipboard.setEnabled(ID, false);
      await writeText('cyno-test-G-disabled-again');
      await expectNone('CB-disabled-again', 'cyno-test-G-disabled-again');
    },
  });
}
