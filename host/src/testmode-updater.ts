// The `updater` test mode (test builds only; never in the product package): the updater inside Electron, against the fake release server
// (test/fake-release/server.mjs on 127.0.0.1, signed with the TEST release key; it runs on Electron's Node, ELECTRON_RUN_AS_NODE; on the system Node in a packaged build).
//  - UP-electron-verify: the whole trust chain in Electron's main process, whose BoringSSL has no BLAKE2b (minisign's hash): a verified
//    manifest is staged and swapped in; an index-key signature and a manifest changed after signing are refused.
//  - UP-e2e-appimage (Linux): a plain product start of this test build (hidden; a throwaway profile, sidecar data and XDG home; no session bus)
//    with EVECYNO_TEST_UPDATE_URL and EVECYNO_TEST_APPIMAGE (a temp stand-in for $APPIMAGE). Its first check comes 60 s after start; once it
//    logs `UPDATER ready <v>`, SIGTERM quits it through the product's quit path: the sidecar exits, then the stand-in holds the new bytes
//    (mode 0755) and `.<basename>.previous` the old ones. The child, its sidecar and the server end with the run.
//  - UP-electron-restart-now (Linux): "Restart now" in Electron's main process, from the host call to the relaunch: a real
//    Updater and HostUiServer (a stand-in ipcMain; the quit stub stands for main.ts's quitApp), the install at quit, then the real /bin/sh
//    with RELAUNCH_SH, its process id pointed at a stand-in for this app that exits 300 ms later. The swapped target, a script at a path with
//    a space and a `$`, starts once that stand-in ended, with its path unchanged and the real session type (not main.ts's x11).
//  - UP-electron-check-switch: main.ts's wiring of the one "Check for updates" switch (market/wire.ts UpdateCheckSwitch +
//    wireUpdateCheck) between a real Updater and a real index client (appMarketDeps with EVECYNO_TEST_INDEX_URL on the fake server): the
//    updater's setCheck(false) ends the index check in flight at once and nothing is asked after; a new updater, switch and client on the
//    same profile (a restart) ask nothing; setCheck(true) then runs exactly one index check.
import { app } from 'electron';
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { done, mkTemp } from './testmodes';
import { downloadVerified, fetchBounded } from './fetchbounded';
import { trustedKeys } from './trustkeys';
import { TEST_BUILD } from './buildinfo';
import { TEST_RUN_KEYCHAIN_SERVICE } from './paths';
import { RELAUNCH_SH, Updater, type UpdateState } from './updater/updater';
import { HostUiServer, type IpcEvt } from './hostui/server';
import { registerUpdatesUi } from './hostui/updates';
import type { HostReply } from '../shared/hostui';
import { appImagePrevious, appImageStaged, nodeUpdaterFs } from './updater/apply';
import { MarketClient } from './market/client';
import { UpdateCheckSwitch, appMarketDeps, updatesCheckOn, wireUpdateCheck } from './market/wire';

const fails: string[] = [];
const check = (label: string, ok: boolean, extra = ''): void => {
  if (!ok) fails.push(label);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.slice(0, 400) : ''}`);
};
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const waitFor = async (pred: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await sleep(50); } return pred(); };
const J = JSON.stringify;
const bump = (v: string): string => { const [a, b, c] = v.split('.').map(Number); return `${a}.${b}.${c + 1}`; };

export type Fake = { base: string; url: string; control(s: unknown): Promise<void>; log(): Promise<{ path: string; ua: string | null; cookie: boolean; query: boolean }[]>; clear(): Promise<void>; /** The public key line of the throwaway key the fake serves private source `name` with (made in the run). */ sourceKey(name: string): Promise<string>; stop(): void };
export async function startFake(): Promise<Fake> {
  // A packaged build has the runAsNode fuse off (win-fuses), so its exe would start the app again: the server runs on the system Node there,
  // from a copy of the files it needs (the system Node cannot read inside app.asar; the server finds dist/ and test/keys/ next to itself).
  let copy: string | undefined;
  let script = path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs');
  if (app.isPackaged) {
    copy = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-release-'));
    for (const f of ['test/fake-release/server.mjs', 'test/keys/test-release.key', 'test/keys/test-release.pub', 'test/keys/test-index.key', 'test/keys/test-index.pub', 'dist/blake2b.js']) {
      fs.mkdirSync(path.dirname(path.join(copy, f)), { recursive: true });
      fs.writeFileSync(path.join(copy, f), fs.readFileSync(path.join(app.getAppPath(), f)));
    }
    script = path.join(copy, 'test', 'fake-release', 'server.mjs');
  }
  const proc = app.isPackaged
    ? cp.spawn(process.env.EVECYNO_TEST_NODE || 'node', [script], { stdio: ['pipe', 'pipe', 'inherit'] })
    : cp.spawn(process.execPath, [script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const line = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('fake release server did not start')), 15000);
    proc.stdout!.on('data', (c: Buffer) => { buf += c.toString(); const i = buf.indexOf('\n'); if (i >= 0) { clearTimeout(t); resolve(buf.slice(0, i)); } });
    proc.once('exit', () => { clearTimeout(t); reject(new Error('fake release server exited')); });
  });
  const m = /^FAKE_RELEASE (\d+) ([0-9a-f]{32})$/.exec(line.trim());
  if (!m) { proc.kill(); if (copy) fs.rmSync(copy, { recursive: true, force: true }); throw new Error('fake release server: bad first line'); }
  const port = Number(m[1]), token = m[2];
  const ctl = (method: string, p: string, body?: unknown) => new Promise<string>((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const r = http.request({ hostname: '127.0.0.1', port, path: p, method, headers: { 'X-Control-Token': token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
      const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString()));
    });
    r.on('error', reject); r.end(data);
  });
  const base = `http://127.0.0.1:${port}`;
  return {
    base, url: `${base}/desktop/stable/latest.json`,
    control: async s => { await ctl('POST', '/__control', s); }, log: async () => JSON.parse(await ctl('GET', '/__control/log')), clear: async () => { await ctl('POST', '/__control/clear'); },
    sourceKey: async name => (JSON.parse(await ctl('GET', `/__control/source-key/${encodeURIComponent(name)}`)) as { line: string }).line,
    stop: () => { try { proc.stdin!.end(); } catch { /* gone */ } proc.kill(); if (copy) fs.rmSync(copy, { recursive: true, force: true }); },
  };
}

function scenario(f: Fake, version: string, bytes: Buffer): unknown {
  const p = `/desktop/${version}/EVE-Cyno-test.AppImage`;
  return {
    manifest: { schema: 1, channel: 'stable', version, released: '2026-10-21T00:00:00Z', notes: `Test ${version}`, files: { 'linux-x64': { url: f.base + p, sha256: sha(bytes), size: bytes.length } } },
    files: { [p]: { data: bytes.toString('base64') } },
  };
}

const OLD = Buffer.from('#!/bin/sh\necho old\n');

async function electronVerify(f: Fake, version: string, next: string): Promise<void> {
  let has = true;
  try { crypto.createHash('blake2b512'); } catch { has = false; }
  console.log(`INFO electron blake2b512 in node:crypto: ${has ? 'HAS' : 'NONE'}`);
  const dir = mkTemp('evecyno-upd-');
  const mnt = path.join(dir, 'mnt'), apps = path.join(dir, 'apps'), user = path.join(dir, 'user');
  for (const d of [mnt, apps, user]) fs.mkdirSync(d, { recursive: true });
  const target = path.join(apps, 'EVE-Cyno-test.AppImage');
  fs.writeFileSync(target, OLD, { mode: 0o755 });
  const NEW = crypto.randomBytes(300 * 1024);
  const make = () => new Updater({
    version, productName: 'EVE-Cyno Test', platform: 'linux', arch: 'x64', env: { APPIMAGE: target, APPDIR: mnt }, execPath: path.join(mnt, 'eve'), userData: user, sessionType: process.env.XDG_SESSION_TYPE,
    keys: trustedKeys('release', TEST_BUILD), manifestUrl: f.url, allowLoopbackHttp: true, fetch: fetchBounded, download: downloadVerified, fs: nodeUpdaterFs,
    spawn: () => { throw new Error('no spawn in this check'); }, now: Date.now, later: () => () => {}, notice: () => {},
  });
  await f.control({ ...(scenario(f, next, NEW) as object), sign: 'index' });
  const idx = await make().checkNow();
  await f.control({ ...(scenario(f, next, NEW) as object), tamper: true });
  const tam = await make().checkNow();
  await f.control(scenario(f, next, NEW));
  const u = make();
  const s = await u.checkNow();
  const staged = fs.existsSync(appImageStaged(target)) && fs.readFileSync(appImageStaged(target)).equals(NEW);
  const ok = u.installOnQuit();
  const stateOf = (x: UpdateState) => JSON.stringify(x);
  check('UP-electron-verify', !has && idx.phase === 'error' && idx.reason === 'verify_failed' && tam.phase === 'error' && tam.reason === 'verify_failed' && s.phase === 'ready' && staged && ok
    && fs.readFileSync(target).equals(NEW) && fs.readFileSync(appImagePrevious(target)).equals(OLD), `${has ? 'Electron has blake2b512 now: ' : ''}${stateOf(idx)} ${stateOf(tam)} ${stateOf(s)} staged=${staged} installed=${ok}`);
}

async function electronRestartNow(f: Fake, version: string, next: string): Promise<void> {
  const dir = mkTemp('evecyno-upd-');
  const mnt = path.join(dir, 'mnt'), apps = path.join(dir, 'a $b apps'), user = path.join(dir, 'user');
  for (const d of [mnt, apps, user]) fs.mkdirSync(d, { recursive: true });
  const target = path.join(apps, 'EVE $HOME `id` (x).AppImage');
  fs.writeFileSync(target, OLD, { mode: 0o755 });
  const marker = path.join(dir, 'marker'), pidFile = path.join(dir, 'standin.pid');
  const q = (t: string): string => `'${t.replace(/'/g, `'\\''`)}'`;
  // The new "AppImage": records the path it was started as, whether the stand-in still ran, and the session type it got.
  const NEW = Buffer.from(['#!/bin/sh', `p=$(cat ${q(pidFile)})`, 'if kill -0 "$p" 2>/dev/null; then s=alive; else s=gone; fi',
    `printf '%s\\n%s\\n%s\\n' "$0" "$s" "\${XDG_SESSION_TYPE-unset}" > ${q(marker + '.tmp')} && mv ${q(marker + '.tmp')} ${q(marker)}`, ''].join('\n'));
  // main.ts reports x11 in this process's environment on Linux; the relaunch must hand on the real one (here a stand-in value).
  const faked = process.env.XDG_SESSION_TYPE;
  await f.control(scenario(f, next, NEW));
  let standIn: cp.ChildProcess | null = null;
  const kids: cp.ChildProcess[] = [], spawned: string[][] = [];
  try {
    const u = new Updater({
      version, productName: 'EVE-Cyno Test', platform: 'linux', arch: 'x64', env: { APPIMAGE: target, APPDIR: mnt }, execPath: path.join(mnt, 'eve'), userData: user, sessionType: 'wayland',
      keys: trustedKeys('release', TEST_BUILD), manifestUrl: f.url, allowLoopbackHttp: true, fetch: fetchBounded, download: downloadVerified, fs: nodeUpdaterFs,
      spawn: (file, args, opts) => { spawned.push([file, ...args]); const a = [...args]; a[3] = String(standIn?.pid ?? 0); const p = cp.spawn(file, a, opts); kids.push(p); return p; },
      now: Date.now, later: () => () => {}, notice: () => {},
    });
    const handlers = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
    const server = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } });
    server.attach({ id: 1, send: () => {} }, 'main');
    let quits = 0;
    registerUpdatesUi(server, { updater: u, quit: () => { quits++; } });
    const s = await u.checkNow();
    const r = await (handlers.get('host:call')!({ sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'updates.restartNow', {}, true) as Promise<HostReply>);
    standIn = cp.spawn('sleep', ['0.3'], { stdio: 'ignore' });
    kids.push(standIn);
    fs.writeFileSync(pidFile, String(standIn.pid));
    const ok = u.installOnQuit();
    const got = await waitFor(() => fs.existsSync(marker), 5000);
    const m = got ? fs.readFileSync(marker, 'utf8').split('\n') : [];
    const exact = JSON.stringify(spawned[0]) === JSON.stringify(['/bin/sh', '-c', RELAUNCH_SH, 'sh', String(process.pid), target]);
    check('UP-electron-restart-now', s.phase === 'ready' && r.ok && JSON.stringify(r.result) === '{"restarting":true}' && quits === 1 && ok && exact && got && m[0] === target && m[1] === 'gone'
      && faked === 'x11' && m[2] === 'wayland',
      `ready=${s.phase} reply=${JSON.stringify(r)} quits=${quits} installed=${ok} exact=${exact} started=${got} path=${m[0] === target} ${m[1] ?? ''} own=${faked} relaunch=${m[2] ?? ''}`);
  } finally {
    await waitFor(() => kids.every(k => k.exitCode !== null || k.signalCode !== null), 3000);
    for (const k of kids) if (k.exitCode === null && k.signalCode === null) { try { k.kill('SIGKILL'); } catch { /* gone */ } }
  }
}

async function electronCheckSwitch(f: Fake, version: string): Promise<void> {
  const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
  const now = Date.now(), generated = stamp(now - 3_600_000);
  const index = { head: { schema: 1, generated, expires: stamp(now + 60 * 86_400_000) }, catalog: { schema: 1, generated, plugins: [], revoked: [] } };
  const env = { EVECYNO_TEST_INDEX_URL: `${f.base}/v1/index.json` };
  const user = mkTemp('evecyno-upd-'); // the updater's state folder: updates.json
  const parts = (): { u: Updater; c: MarketClient; sw: UpdateCheckSwitch } => { // main.ts's order: the switch, the client, the updater, the wiring
    const sw = new UpdateCheckSwitch(updatesCheckOn(user));
    const c = new MarketClient(appMarketDeps({ version, userData: mkTemp('evecyno-mkt-'), testBuild: TEST_BUILD, env, checkOn: () => sw.on() }));
    const u = new Updater({
      version, productName: 'EVE-Cyno Test', platform: 'linux', arch: 'x64', env: {}, execPath: path.join(user, 'eve'), userData: user, sessionType: process.env.XDG_SESSION_TYPE,
      keys: trustedKeys('release', TEST_BUILD), manifestUrl: f.url, allowLoopbackHttp: true, fetch: fetchBounded, download: downloadVerified, fs: nodeUpdaterFs,
      spawn: () => { throw new Error('no spawn in this check'); }, now: Date.now, later: () => () => {}, notice: () => {},
    });
    wireUpdateCheck({ check: sw, updater: u, market: c, updates: null });
    return { u, c, sw };
  };
  const reqs = async (): Promise<string[]> => (await f.log()).filter(r => !(r as { event?: string }).event).map(r => r.path);
  const a = parts();
  try {
    await f.control({ index: { ...index, headHold: true } }); await f.clear();
    a.c.load();
    a.c.start(); // the first check: its head request waits at the server
    const held = await waitFor(() => a.c.state().phase === 'checking', 3000) && (await (async () => { for (let i = 0; i < 100; i++) { if ((await reqs()).length === 1) return true; await sleep(30); } return false; })());
    const t0 = Date.now();
    a.u.setCheck(false);
    const ended = await waitFor(() => a.c.state().phase === 'idle', 2000);
    const ms = Date.now() - t0;
    await f.control({ index }); await f.clear(); // the held request is answered (to a closed socket)
    const manual = await a.c.checkNow();
    await sleep(300);
    const offReqs = await reqs();
    a.c.stop(); a.u.stop();
    // A restart: the switch read from updates.json, nothing asked.
    const b = parts();
    b.c.load();
    b.c.start();
    await sleep(300);
    const restartReqs = await reqs();
    const kept = b.u.info().check === false && b.sw.on() === false;
    b.u.setCheck(true);
    const ok = await waitFor(() => b.c.state().phase === 'ok', 5000);
    await sleep(200);
    const onReqs = await reqs();
    b.c.stop(); b.u.stop();
    check('UP-electron-check-switch', held && ended && ms < 2000 && manual.phase === 'idle' && offReqs.length === 0 && restartReqs.length === 0 && kept && ok
      && J(onReqs.map(p => p.replace(/[0-9a-f]{64}/, '<sha>'))) === J(['/v1/index.json', '/v1/index.json.minisig', '/v1/catalog/<sha>.json']),
      `held=${held} ended=${ended} ${ms} ms manual=${manual.phase} off=${J(offReqs)} restart=${J(restartReqs)} kept=${kept} ok=${ok} on=${J(onReqs)}`);
  } finally { a.c.stop(); a.u.stop(); }
}

export const childrenOf = (pid: number): number[] => {
  const out: number[] = [];
  try {
    for (const t of fs.readdirSync(`/proc/${pid}/task`)) {
      try { out.push(...fs.readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8').trim().split(/\s+/).filter(Boolean).map(Number)); } catch { /* gone */ }
    }
  } catch { /* gone */ }
  return out;
};
export const commOf = (pid: number): string => { try { return fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim(); } catch { return ''; } };
export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return !/^Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1] ?? ''); } catch { return false; } };

async function e2eAppImage(f: Fake, version: string, next: string): Promise<void> {
  const dir = mkTemp('evecyno-upd-');
  const apps = path.join(dir, 'apps');
  fs.mkdirSync(apps, { recursive: true });
  const target = path.join(apps, 'EVE-Cyno-test.AppImage');
  fs.writeFileSync(target, OLD, { mode: 0o755 });
  const NEW = crypto.randomBytes(400 * 1024);
  await f.control(scenario(f, next, NEW)); await f.clear();
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['APPIMAGE', 'APPDIR', 'ELECTRON_RUN_AS_NODE', 'EVECYNO_FIXTURES']) delete env[k];
  Object.assign(env, {
    EVECYNO_TEST_UPDATE_URL: f.url, EVECYNO_TEST_APPIMAGE: target,
    EVECYNO_TEST_USER_DATA: path.join(dir, 'electron'), CYNOD_DATA_DIR: path.join(dir, 'cynod'), CYNOD_KEYCHAIN_SERVICE: TEST_RUN_KEYCHAIN_SERVICE,
    EVECYNO_TEST_SECRETS_FILE: path.join(dir, 'secrets.json'), XDG_DATA_HOME: path.join(dir, 'xdg'), DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null/no-bus',
  });
  const child = cp.spawn(process.execPath, [app.getAppPath(), '--ozone-platform=x11', '--hidden'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines: string[] = [];
  let partial = '';
  const onData = (c: Buffer) => { partial += c.toString(); const parts = partial.split('\n'); partial = parts.pop() ?? ''; lines.push(...parts); };
  child.stdout!.on('data', onData); child.stderr!.on('data', onData);
  let exit: { code: number | null; signal: string | null } | null = null;
  child.once('exit', (code, signal) => { exit = { code, signal }; });
  let cynods: number[] = [];
  try {
    const ready = await waitFor(() => exit !== null || lines.some(l => l.trim() === `UPDATER ready ${next}`), 150_000);
    const isReady = ready && exit === null;
    check('UP-e2e-ready', isReady, isReady ? '' : `exit=${JSON.stringify(exit)} last: ${lines.filter(l => /^(UPDATER|FATAL|TRAY)/.test(l)).slice(-6).join(' | ')}`);
    if (!isReady) return;
    cynods = childrenOf(child.pid!).filter(p => commOf(p) === 'cynod');
    const stagedBefore = fs.existsSync(appImageStaged(target)) && fs.readFileSync(target).equals(OLD); // nothing applied before the quit
    child.kill('SIGTERM');
    const ended = await waitFor(() => exit !== null, 20_000);
    const after = fs.readdirSync(apps).sort();
    // A test build keeps its updater state under <userData>/test-updater; the product's updates.json is never written.
    const updates = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'electron', 'test-updater', 'updates.json'), 'utf8')); } catch { return {}; } })();
    const productState = fs.existsSync(path.join(dir, 'electron', 'updates.json'));
    check('UP-e2e-appimage', ended && exit!.code === 0 && stagedBefore && cynods.length === 1 && fs.readFileSync(target).equals(NEW) && (fs.statSync(target).mode & 0o777) === 0o755
      && fs.readFileSync(appImagePrevious(target)).equals(OLD) && after.join('|') === ['.EVE-Cyno-test.AppImage.previous', 'EVE-Cyno-test.AppImage'].sort().join('|')
      && updates.installing === next && !productState && lines.some(l => l.trim() === `UPDATER installed ${next}`),
      `ended=${ended} exit=${JSON.stringify(exit)} stagedBefore=${stagedBefore} cynods=${cynods.length} files=${after.join('|')} updates=${JSON.stringify(updates)} productState=${productState}`);
    check('UP-e2e-sidecar-gone', cynods.length === 1 && !cynods.some(alive));
    const reqs = await f.log();
    check('UP-e2e-requests', reqs.length === 3 && reqs.every(r => r.ua === `EVE-Cyno/${version}` && !r.cookie && !r.query)
      && reqs.map(r => r.path).join() === `/desktop/stable/latest.json,/desktop/stable/latest.json.minisig,/desktop/${next}/EVE-Cyno-test.AppImage`, JSON.stringify(reqs));
    const upd = lines.filter(l => l.startsWith('UPDATER '));
    const logFile = (() => { try { return fs.readFileSync(path.join(dir, 'electron', 'logs', 'eve-cyno.log'), 'utf8'); } catch { return ''; } })();
    check('UP-e2e-logs-path-free', upd.length >= 3 && upd.every(l => !/[\\/]/.test(l)) && logFile.includes(`UPDATER installed ${next}`) && !logFile.includes(os.homedir()), upd.join(' | '));
  } finally {
    if (exit === null) { child.kill('SIGKILL'); await waitFor(() => exit !== null, 5000); }
    for (const p of cynods) if (alive(p)) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
  }
}

export async function runUpdaterTest(): Promise<void> {
  let f: Fake | null = null;
  const version = app.getVersion(), next = bump(version);
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { console.log('SKIP updater: the fake release server is not here (a packaged run)'); done(true); return; }
    f = await startFake();
    await electronVerify(f, version, next);
    await electronCheckSwitch(f, version);
    if (process.platform === 'linux') { await electronRestartNow(f, version, next); await e2eAppImage(f, version, next); }
    else console.log('INFO UP-e2e-appimage and UP-electron-restart-now skipped: the AppImage legs are Linux only');
  } catch (e) { check('UP-mode', false, String((e as Error)?.message ?? e)); }
  finally { f?.stop(); }
  done(fails.length === 0, fails.join(' | '));
}
