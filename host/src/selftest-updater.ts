// Node-only self-test of the app updater (no Electron): node dist/selftest-updater.js
// The real fetch, download, minisign and fs run against test/fake-release/server.mjs on 127.0.0.1 (signed with the committed TEST keys);
// the clock's timers, the notices and the installer spawn are fakes. Every file lives in a throwaway temp dir; nothing reaches the network
// (every socket the run opens is checked to be 127.0.0.1) and the fake server ends with the run.
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { downloadVerified, fetchBounded } from './fetchbounded';
import { trustedKeys } from './trustkeys';
import { UPDATE_AVAILABLE, UPDATE_MANUAL, UPDATE_READY } from './hostnotices';
import {
  CHECK_DELAY_MS, CHECK_EVERY_MS, CLEAN_START_MS, MANIFEST_URL, MAX_FILE_BYTES, MAX_MANIFEST_BYTES, RELEASE_URL_PREFIX,
  cmpVersion, parseReleaseManifest, releaseComment,
} from './updater/manifest';
import { SWAP_COPY_MARGIN, appImagePrevious, appImageStaged, installKind, installerName, nodeUpdaterFs, runInstaller, sessionEnv, swapAppImage, updatesDir, type SpawnLike, type UpdaterFs } from './updater/apply';
import { CFG_RECHECK_MS, RELAUNCH_SH, Updater, updateErrorOf, updaterLogLine, type UpdateState, type UpdaterDeps } from './updater/updater';
import { CYNOD_EXIT_WAIT_MS, CYNOD_STOP_WAIT_MS, appUpdaterDeps, quitInstall, updaterConfig, updaterStateDir } from './updater/wire';
import { STOP_GRACE_MS } from './cynod';
import { HostUiServer, type IpcEvt } from './hostui/server';
import { registerUpdatesUi, type UpdatesUiDeps } from './hostui/updates';
import type { HostReply, WindowId } from '../shared/hostui';
import { selftest } from './selfcheck';

const suite = selftest('updater');
// The detail text never shows where the temp folders are (they may sit under the home directory: TMPDIR).
const scrub = (t: string): string => t.split(os.tmpdir()).join('<tmp>').split(os.homedir()).join('~');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + scrub(extra).slice(0, 600) : ''}`);
};
const WIN = process.platform === 'win32';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const codeOf = (f: () => unknown): string => { try { f(); return 'none'; } catch (e) { return String((e as { code?: unknown }).code ?? 'nocode'); } };

// ---- every socket goes to 127.0.0.1 (the selftest never reaches the network) ---------------------------------------
const hostsSeen: string[] = [];
for (const name of ['node:http', 'node:https']) {
  const mod = require(name) as { request: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown };
  for (const fn of ['request', 'get'] as const) {
    const orig = mod[fn];
    mod[fn] = function (this: unknown, ...a: unknown[]) {
      const o = a[0];
      hostsSeen.push(typeof o === 'string' || o instanceof URL ? new URL(String(o)).hostname : String((o as { hostname?: unknown; host?: unknown })?.hostname ?? (o as { host?: unknown })?.host ?? ''));
      return orig.apply(this, a);
    };
  }
}

// ---- the fake release server -------------------------------------------------------------------------------------------------------
type Req = { method: string; path: string; query: boolean; ua: string | null; cookie: boolean; authorization: boolean; referer: boolean };
type Server = { port: number; base: string; url: string; control(s: unknown): Promise<void>; log(): Promise<Req[]>; clear(): Promise<void>; stop(): void; proc: cp.ChildProcess };
async function startServer(): Promise<Server> {
  const script = path.resolve(__dirname, '../test/fake-release/server.mjs');
  const proc = cp.spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
  const line = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('fake server did not start')), 10000);
    proc.stdout!.on('data', (c: Buffer) => { buf += c.toString(); const i = buf.indexOf('\n'); if (i >= 0) { clearTimeout(t); resolve(buf.slice(0, i)); } });
    proc.once('exit', () => { clearTimeout(t); reject(new Error('fake server exited')); });
  });
  const m = /^FAKE_RELEASE (\d+) ([0-9a-f]{32})$/.exec(line.trim());
  if (!m) throw new Error('fake server: bad first line');
  const port = Number(m[1]), token = m[2];
  const http = require('node:http') as typeof import('node:http');
  const ctl = (method: string, p: string, body?: unknown) => new Promise<string>((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const r = http.request({ hostname: '127.0.0.1', port, path: p, method, headers: { 'X-Control-Token': token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString()));
    });
    r.on('error', reject); r.end(data);
  });
  const base = `http://127.0.0.1:${port}`;
  return {
    port, base, url: `${base}/desktop/stable/latest.json`, proc,
    control: async s => { await ctl('POST', '/__control', s); },
    log: async () => JSON.parse(await ctl('GET', '/__control/log')) as Req[],
    clear: async () => { await ctl('POST', '/__control/clear'); },
    stop: () => { try { proc.stdin!.end(); } catch { /* gone */ } proc.kill(); },
  };
}

// ---- payloads and manifests --------------------------------------------------------------------------------------------------------
const OLD = Buffer.from('#!/bin/sh\necho old AppImage\n');
const payload = (seed: string, n = 200 * 1024): Buffer => {
  const out = Buffer.alloc(n);
  for (let off = 0, i = 0; off < n; i++) { const h = crypto.createHash('sha256').update(`${seed}:${i}`).digest(); h.copy(out, off); off += h.length; }
  return out;
};
type Scn = { manifestStall?: boolean; manifest?: Record<string, unknown>; manifestRaw?: string; sign?: string; comment?: string; tamper?: boolean; manifestStatus?: number; sigStatus?: number; manifestRedirect?: string; files?: Record<string, { data?: string; mode?: string; status?: number; redirect?: string }> };
/** A signed manifest for `version` with both platforms' files under the server's /desktop/<version>/, and the scenario that serves them. */
function release(srv: Server, version: string, bytes: Buffer, o: { mode?: string; extra?: Record<string, unknown>; files?: Record<string, unknown>; released?: string; winBytes?: Buffer } = {}): Scn {
  const lin = `/desktop/${version}/EVE-Cyno.AppImage`, win = `/desktop/${version}/EVE-Cyno-${version}-setup.exe`;
  const wb = o.winBytes ?? bytes;
  const manifest = {
    schema: 1, channel: 'stable', version, released: o.released ?? '2026-10-20T12:00:00Z', notes: `Release ${version}`,
    files: o.files ?? { 'linux-x64': { url: srv.base + lin, sha256: sha(bytes), size: bytes.length }, 'win32-x64': { url: srv.base + win, sha256: sha(wb), size: wb.length } },
    ...(o.extra ?? {}),
  };
  return { manifest, files: { [lin]: { data: bytes.toString('base64'), mode: o.mode }, [win]: { data: wb.toString('base64'), mode: o.mode } } };
}

// ---- the updater under test --------------------------------------------------------------------------------------------------------
type Timer = { fn: () => void; ms: number; live: boolean };
type Kind = 'appimage' | 'nsis' | 'portable' | 'dev';
type Env = {
  dir: string; userData: string; target: string; deps: UpdaterDeps; notices: { title: string; body: string }[]; timers: Timer[];
  spawns: { file: string; args: string[]; opts: unknown }[]; spawnEnvs: (NodeJS.ProcessEnv | undefined)[]; states: UpdateState[]; make(over?: Partial<UpdaterDeps>): Updater; fire(ms: number): number;
  updatesJson(): Record<string, unknown>; writeUpdates(v: Record<string, unknown>): void; cleanup(): void;
};
const tmpDirs: string[] = [];
const allStates: UpdateState[] = [];
/** The session type the tests' updaters are given as the real one (main.ts passes its `realSessionType`); `FAKED` is what main.ts puts into
 *  its own environment on Linux (x11, for desktopCapturer) and what a relaunched app must never take for the real one. */
const SESSION = 'wayland', FAKED = 'x11';
/** Runs `f` with XDG_SESSION_TYPE set as main.ts sets it in the product (x11), then restores the variable. */
async function withFakedSession<T>(f: () => Promise<T> | T): Promise<T> {
  const had = Object.hasOwn(process.env, 'XDG_SESSION_TYPE'), was = process.env.XDG_SESSION_TYPE;
  process.env.XDG_SESSION_TYPE = FAKED;
  try { return await f(); } finally { if (had) process.env.XDG_SESSION_TYPE = was; else delete process.env.XDG_SESSION_TYPE; }
}
function mkEnv(srv: Server | null, o: { kind?: Kind; version?: string; targetName?: string; platform?: NodeJS.Platform; arch?: string; productName?: string } = {}): Env {
  const kind = o.kind ?? 'appimage';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-upd-'));
  tmpDirs.push(dir);
  const userData = path.join(dir, 'user');
  fs.mkdirSync(userData, { recursive: true });
  const productName = o.productName ?? 'EVE-Cyno';
  let execPath: string, env: NodeJS.ProcessEnv = {}, platform: NodeJS.Platform = o.platform ?? 'linux';
  const apps = path.join(dir, 'apps');
  fs.mkdirSync(apps, { recursive: true });
  const target = path.join(apps, o.targetName ?? 'EVE-Cyno.AppImage');
  fs.writeFileSync(target, OLD, { mode: 0o755 });
  if (kind === 'appimage') {
    const mnt = path.join(dir, 'mnt');
    fs.mkdirSync(mnt);
    execPath = path.join(mnt, 'eve-cyno-desktop');
    env = { APPIMAGE: target, APPDIR: mnt };
  } else if (kind === 'nsis') {
    const inst = path.join(dir, 'inst');
    fs.mkdirSync(inst);
    execPath = path.join(inst, `${productName}.exe`);
    fs.writeFileSync(path.join(inst, `Uninstall ${productName}.exe`), 'u');
    platform = o.platform ?? 'win32';
  } else if (kind === 'dev') {
    const d = path.join(dir, 'node_modules', 'electron', 'dist');
    fs.mkdirSync(d, { recursive: true });
    execPath = path.join(d, 'electron');
  } else {
    fs.mkdirSync(path.join(dir, 'opt'));
    execPath = path.join(dir, 'opt', 'eve-cyno-desktop');
  }
  const notices: { title: string; body: string }[] = [], timers: Timer[] = [], spawns: Env['spawns'] = [], spawnEnvs: Env['spawnEnvs'] = [], states: UpdateState[] = [];
  // The environment a spawn gets is kept apart and never printed (it holds the home directory and the user name).
  const spawn: SpawnLike = (file, args, opts) => { const { env: spawnEnv, ...rest } = opts; spawns.push({ file, args, opts: rest }); spawnEnvs.push(spawnEnv); return { unref() {}, on() { return undefined; } }; };
  const deps: UpdaterDeps = {
    version: o.version ?? '0.2.0', productName, platform, arch: o.arch ?? 'x64', env, execPath, userData, sessionType: SESSION,
    keys: trustedKeys('release', true), manifestUrl: srv ? srv.url : null, allowLoopbackHttp: true,
    fetch: fetchBounded, download: downloadVerified, fs: nodeUpdaterFs, spawn, now: Date.now,
    later: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => { t.live = false; }; },
    notice: n => { notices.push(n); },
  };
  const file = path.join(userData, 'updates.json');
  return {
    dir, userData, target, deps, notices, timers, spawns, spawnEnvs, states,
    make: (over = {}) => { const u = new Updater({ ...deps, ...over }); u.onChange(s => { states.push(s); allStates.push(s); }); return u; },
    fire: ms => { const due = timers.filter(t => t.live && t.ms === ms); for (const t of due) { t.live = false; t.fn(); } return due.length; },
    updatesJson: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } },
    writeUpdates: v => fs.writeFileSync(file, JSON.stringify(v)),
    cleanup: () => { try { fs.chmodSync(apps, 0o755); } catch { /* fine */ } try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } },
  };
}
// ---- Settings > Updates: the host calls on a real HostUiServer (a fake ipcMain; the main window and a pop-out attached) ---------------
function hostRig(updater: UpdatesUiDeps['updater']) {
  const handlers = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
  const server = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } });
  const events: { to: 'main' | 'popout'; event: string; data: unknown }[] = [];
  server.attach({ id: 1, send: (_ch, event, data) => { events.push({ to: 'main', event: String(event), data }); } }, 'main');
  server.attach({ id: 2, send: (_ch, event, data) => { events.push({ to: 'popout', event: String(event), data }); } }, 'popout:x' as WindowId);
  let quits = 0;
  registerUpdatesUi(server, { updater, quit: () => { quits++; } });
  const call = (from: 1 | 2, method: string, params: unknown = {}, gesture = false): Promise<HostReply> =>
    handlers.get('host:call')!({ sender: { id: from }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, method, params, gesture) as Promise<HostReply>;
  return { call, events, quits: () => quits, code: (r: HostReply): string => (r.ok ? 'ok' : r.error.code) };
}

// ---- the Linux relaunch, run for real: /bin/sh, a stand-in for the old process and a stand-in target -------------------------
/** A file name with a space, a `$`, a backtick and parentheses: the relaunch must start exactly this path (never through the script text). */
const ODD_NAME = 'EVE $HOME `id` (x).AppImage';
const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** A target script: writes `$0`, whether the process named in `<dir>/standin.pid` still runs, and its XDG_SESSION_TYPE into `<dir>/marker`. */
const targetScript = (dir: string): Buffer => Buffer.from(['#!/bin/sh',
  `p=$(cat ${sq(path.join(dir, 'standin.pid'))})`,
  'if kill -0 "$p" 2>/dev/null; then s=alive; else s=gone; fi',
  `printf '%s\\n%s\\n%s\\n' "$0" "$s" "\${XDG_SESSION_TYPE-unset}" > ${sq(path.join(dir, 'marker.tmp'))} && mv ${sq(path.join(dir, 'marker.tmp'))} ${sq(path.join(dir, 'marker'))}`, ''].join('\n'));
const readMarker = (dir: string): string[] | null => { try { return fs.readFileSync(path.join(dir, 'marker'), 'utf8').split('\n'); } catch { return null; } };
const relaunchKids: cp.ChildProcess[] = [];
const isAlive = (pid: number | undefined): boolean => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };

const waitFor = async (pred: () => boolean, ms = 10000): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await sleep(10); } return pred(); };
const phaseOf = (s: UpdateState) => (s.phase === 'error' ? `error:${s.reason}` : s.phase === 'manual' ? `manual:${s.reason}` : s.phase);
const downloads = (log: Req[]) => log.filter(r => r.path.startsWith('/desktop/') && !r.path.startsWith('/desktop/stable/'));
const manifestGets = (log: Req[]) => log.filter(r => r.path === '/desktop/stable/latest.json' && (r as { event?: string }).event === undefined); // requests, not the server's `closed` notes

// ======================================================================================================================================
function manifestChecks(): void {
  const base = { schema: 1, channel: 'stable', version: '1.2.3', released: '2026-10-20T12:00:00Z', notes: 'n', files: { 'linux-x64': { url: RELEASE_URL_PREFIX + '1.2.3/EVE-Cyno.AppImage', sha256: 'a'.repeat(64), size: 10 } } };
  const p = (v: unknown) => parseReleaseManifest(Buffer.from(JSON.stringify(v)));
  const code = (v: unknown) => codeOf(() => p(v));
  const ok = p(base);
  check('UP-manifest-valid', ok.version === '1.2.3' && ok.files['linux-x64']?.size === 10 && ok.files['win32-x64'] === undefined, JSON.stringify(ok));
  const extra = p({ ...base, future: { x: 1 }, mirrors: ['a'] });
  check('UP-manifest-unknown-key-ignored', extra.version === '1.2.3' && !('future' in extra) && !('mirrors' in extra), JSON.stringify(extra));
  const plat = p({ ...base, files: { ...base.files, 'darwin-arm64': { url: 'anything', sha256: 'zz', size: -1 }, 'linux-arm64': 7 } });
  check('UP-manifest-unknown-platform-ignored', Object.keys(plat.files).join() === 'linux-x64', JSON.stringify(plat.files));
  check('UP-manifest-schema-2-refused', code({ ...base, schema: 2 }) === 'bad_manifest' && code({ ...base, schema: '1' }) === 'bad_manifest' && code((({ schema: _s, ...r }) => r)(base)) === 'bad_manifest');
  const badVersions = ['1.2', '1.2.3.4', 'v1.2.3', '01.2.3', '1.02.3', '1.2.3-beta.1', '1.2.3+b', ' 1.2.3', '1.2.3 ', '1234567890.0.0', 1.2, null];
  check('UP-manifest-bad-version', badVersions.every(v => code({ ...base, version: v }) === 'bad_manifest'), JSON.stringify(badVersions.filter(v => code({ ...base, version: v }) !== 'bad_manifest')));
  const f = base.files['linux-x64'];
  const badUrls = [
    'https://downloads.eve-cyno.dev/other/1.2.3/x', 'http://downloads.eve-cyno.dev/desktop/1.2.3/x', 'https://evil.example/desktop/1.2.3/x',
    'https://downloads.eve-cyno.dev.evil.example/desktop/x', RELEASE_URL_PREFIX + '../x', RELEASE_URL_PREFIX + '%2e%2e/x', RELEASE_URL_PREFIX + '1.2.3/x?a=1',
    RELEASE_URL_PREFIX + '1.2.3/x#f', 'https://u:p@downloads.eve-cyno.dev/desktop/1.2.3/x', RELEASE_URL_PREFIX + '1.2.3/', RELEASE_URL_PREFIX,
    'https://DOWNLOADS.eve-cyno.dev/desktop/1.2.3/x', 'https://downloads.eve-cyno.dev:443/desktop/1.2.3/x', RELEASE_URL_PREFIX + '1.2.3\\..\\x', 'not a url', 7,
  ];
  const urlLeaks = badUrls.filter(u => code({ ...base, files: { 'linux-x64': { ...f, url: u } } }) !== 'bad_manifest');
  check('UP-manifest-url-prefix', urlLeaks.length === 0, JSON.stringify(urlLeaks));
  const badSha = ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), '', 5];
  check('UP-manifest-sha-shape', badSha.every(s => code({ ...base, files: { 'linux-x64': { ...f, sha256: s } } }) === 'bad_manifest'));
  const badSize = [0, -1, 1.5, '10', null, Number.MAX_SAFE_INTEGER + 1];
  check('UP-manifest-size-shape', badSize.every(s => code({ ...base, files: { 'linux-x64': { ...f, size: s } } }) === 'bad_manifest'), JSON.stringify(badSize.map(s => code({ ...base, files: { 'linux-x64': { ...f, size: s } } }))));
  check('UP-too-large-declared', code({ ...base, files: { 'linux-x64': { ...f, size: 2 * 1024 ** 3 } } }) === 'too_large' && code({ ...base, files: { 'linux-x64': { ...f, size: MAX_FILE_BYTES } } }) === 'none'
    && code({ ...base, files: { 'linux-x64': { ...f, size: MAX_FILE_BYTES + 1 } } }) === 'too_large');
  check('UP-too-large-before-broken-field-is-still-bad', code({ ...base, files: { 'linux-x64': { ...f, size: 2 * 1024 ** 3 }, 'win32-x64': { ...f, sha256: 'x' } } }) === 'bad_manifest');
  check('UP-too-large-manifest-bytes', codeOf(() => parseReleaseManifest(Buffer.alloc(MAX_MANIFEST_BYTES + 1, 0x20))) === 'too_large');
  const others: [string, unknown][] = [
    ['channel beta', { ...base, channel: 'beta' }], ['released no Z', { ...base, released: '2026-10-20T12:00:00' }], ['released month 13', { ...base, released: '2026-13-01T00:00:00Z' }],
    ['released Feb 30', { ...base, released: '2026-02-30T00:00:00Z' }], ['released offset', { ...base, released: '2026-10-20T12:00:00+02:00' }],
    ['notes 2001', { ...base, notes: 'x'.repeat(2001) }], ['notes control', { ...base, notes: 'a\u0000b' }], ['notes not string', { ...base, notes: 1 }],
    ['files array', { ...base, files: [] }], ['files missing', { ...base, files: undefined }], ['file entry not object', { ...base, files: { 'linux-x64': 'x' } }],
    ['array root', [base]], ['null root', null],
  ];
  const lax = others.filter(([, v]) => code(v) !== 'bad_manifest').map(([n]) => n);
  check('UP-manifest-strict-fields', lax.length === 0, lax.join(', '));
  check('UP-manifest-notes-2000-ok', code({ ...base, notes: '\u{1F680}'.repeat(2000) }) === 'none' && code({ ...base, notes: 'line\nline\ttab' }) === 'none');
  check('UP-manifest-not-json', codeOf(() => parseReleaseManifest(Buffer.from('{'))) === 'bad_manifest' && codeOf(() => parseReleaseManifest(Buffer.from([0xff, 0xfe]))) === 'bad_manifest');
  check('UP-release-comment', releaseComment('stable', '1.2.3') === 'eve-cyno-desktop release stable 1.2.3');
  check('UP-version-order', cmpVersion('0.10.0', '0.9.9') === 1 && cmpVersion('1.0.0', '1.0.0') === 0 && cmpVersion('0.2.5', '0.3.0') === -1);
  check('UP-constants', CHECK_DELAY_MS === 60_000 && CHECK_EVERY_MS === 21_600_000 && MAX_MANIFEST_BYTES === 65_536 && MAX_FILE_BYTES === 536_870_912 && CLEAN_START_MS === 60_000
    && MANIFEST_URL === 'https://downloads.eve-cyno.dev/desktop/stable/latest.json' && RELEASE_URL_PREFIX === 'https://downloads.eve-cyno.dev/desktop/'
    && new URL('../', MANIFEST_URL).href === RELEASE_URL_PREFIX);
  // A quit with an update ready waits longer than the sidecar's own stop may take (STOP_GRACE_MS: Windows kills it then;
  // Linux drains a rotation for about as long after SIGTERM), on both systems, so the wait and the stop never race.
  check('UP-quit-wait-past-grace', CYNOD_EXIT_WAIT_MS > STOP_GRACE_MS && CYNOD_STOP_WAIT_MS > STOP_GRACE_MS && CYNOD_EXIT_WAIT_MS === CYNOD_STOP_WAIT_MS, `${CYNOD_EXIT_WAIT_MS} ${CYNOD_STOP_WAIT_MS} ${STOP_GRACE_MS}`);
  const table: [Parameters<typeof updateErrorOf>[0], string][] = [['offline', 'offline'], ['timeout', 'offline'], ['http_status', 'unavailable'], ['bad_url', 'bad_manifest'], ['too_large', 'too_large'], ['size_mismatch', 'hash_mismatch'], ['hash_mismatch', 'hash_mismatch'], ['disk', 'disk'], ['not_public', 'offline']];
  check('UP-error-mapping', table.every(([a, b]) => updateErrorOf(a) === b));
  check('UP-notices-text', JSON.stringify(UPDATE_READY('1.2.3')) === JSON.stringify({ title: 'EVE-Cyno 1.2.3 is ready', body: 'It installs when you quit EVE-Cyno.' })
    && JSON.stringify(UPDATE_MANUAL('1.2.3')) === JSON.stringify({ title: 'EVE-Cyno 1.2.3 is out', body: 'Download it from Discord: https://discord.gg/XZzkH38dt9' })
    && JSON.stringify(UPDATE_AVAILABLE('1.2.3')) === JSON.stringify({ title: 'EVE-Cyno 1.2.3 is out', body: 'Download it in Settings > Updates.' }));
}

function applyChecks(): void {
  const no = () => false, yes = () => true;
  const mnt = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-upd-'));
  tmpDirs.push(mnt);
  check('UP-kind-appimage', installKind({ APPIMAGE: '/x/E.AppImage', APPDIR: mnt }, path.join(mnt, 'eve'), 'linux', no, 'EVE-Cyno') === 'appimage');
  check('UP-kind-appimage-needs-run', installKind({ APPIMAGE: '/x/E.AppImage', APPDIR: mnt }, '/elsewhere/eve', 'linux', no, 'EVE-Cyno') === 'portable'
    && installKind({ APPIMAGE: 'rel/E.AppImage', APPDIR: mnt }, path.join(mnt, 'eve'), 'linux', no, 'EVE-Cyno') === 'portable');
  const seenNames: string[] = [];
  const exists = (f: string) => { seenNames.push(path.basename(f)); return path.basename(f) === 'Uninstall EVE-Cyno Test.exe'; };
  check('UP-nsis-kind-test-build', installKind({}, path.join(mnt, 'EVE-Cyno Test.exe'), 'win32', exists, 'EVE-Cyno Test') === 'nsis' && seenNames.includes('Uninstall EVE-Cyno Test.exe')
    && installKind({}, path.join(mnt, 'EVE-Cyno.exe'), 'win32', exists, 'EVE-Cyno') === 'portable', seenNames.join());
  check('UP-kind-dev', installKind({}, '/r/node_modules/electron/dist/electron', 'linux', yes, 'EVE-Cyno') === 'dev' && installKind({}, 'C:\\r\\electron.exe', 'win32', yes, 'EVE-Cyno') === 'dev');
  check('UP-kind-portable', installKind({}, '/opt/eve/eve-cyno-desktop', 'linux', yes, 'EVE-Cyno') === 'portable' && installKind({}, 'C:\\p\\EVE-Cyno.exe', 'win32', no, 'EVE-Cyno') === 'portable');
  // swapAppImage: `$APPIMAGE` is never missing. `.previous` comes first (a hard link, or a copy where links fail), then one
  // atomic rename replaces the target. A crash after any step (a step that throws, and nothing after it runs) leaves the old or the new file.
  const readOr = (f: string): string | null => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
  const swapDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-upd-')); tmpDirs.push(d); const t = path.join(d, 'E.AppImage'); fs.writeFileSync(t, 'old'); fs.writeFileSync(appImageStaged(t), 'new'); return t; };
  const MUTATING = ['rename', 'unlink', 'chmod', 'link', 'copyFile'] as const;
  type Op = typeof MUTATING[number];
  /** An fs that records each mutating step, checks the target after each one, and can "crash" (throw, then do nothing more) at step `crashAt`. */
  const observed = (target: string, crashAt: number, over: Partial<UpdaterFs> = {}) => {
    const steps: Op[] = [], gaps: string[] = [];
    let crashed = false;
    const f = { ...nodeUpdaterFs, ...over } as UpdaterFs;
    const wrapped = { ...f } as UpdaterFs;
    for (const op of MUTATING) {
      (wrapped as unknown as Record<Op, (...a: unknown[]) => unknown>)[op] = (...a: unknown[]) => {
        if (crashed) throw Object.assign(new Error('dead'), { code: 'EDEAD' });
        steps.push(op);
        if (steps.length === crashAt) { crashed = true; throw Object.assign(new Error('killed'), { code: 'EKILLED' }); }
        const r = (f as unknown as Record<Op, (...x: unknown[]) => unknown>)[op](...a);
        const now = readOr(target);
        if (now !== 'old' && now !== 'new') gaps.push(`${op}:${now}`);
        return r;
      };
    }
    return { fs: wrapped, steps, gaps };
  };
  {
    const t = swapDir();
    const ok = observed(t, 0);
    const r = swapAppImage(appImageStaged(t), t, ok.fs);
    const n = ok.steps.length;
    check('UP-swap-ok', r.ok && readOr(t) === 'new' && readOr(appImagePrevious(t)) === 'old' && !fs.existsSync(appImageStaged(t)) && ok.gaps.length === 0
      && (WIN || (fs.statSync(t).mode & 0o777) === 0o755), `${JSON.stringify(r)} steps=${ok.steps.join(',')} gaps=${ok.gaps.join('|')}`);
    const bad: string[] = [];
    for (let k = 1; k <= n; k++) {
      const t2 = swapDir();
      const c = observed(t2, k);
      let r2: ReturnType<typeof swapAppImage> | 'threw' = 'threw';
      try { r2 = swapAppImage(appImageStaged(t2), t2, c.fs); } catch { /* a crash may surface as a throw */ }
      const at = readOr(t2);
      if ((at !== 'old' && at !== 'new') || c.gaps.length) bad.push(`crash at step ${k} (${c.steps[k - 1]}): target=${at} ${JSON.stringify(r2)}`);
    }
    check('UP-swap-never-empty', n >= 2 && bad.length === 0, bad.join(' | ') || `steps=${ok.steps.join(',')}`);
  }
  {
    const t = swapDir();
    const c = observed(t, 0, { link: () => { throw Object.assign(new Error('x'), { code: 'EXDEV' }); } });
    const r = swapAppImage(appImageStaged(t), t, c.fs);
    check('UP-swap-copy-when-no-link', r.ok && readOr(t) === 'new' && readOr(appImagePrevious(t)) === 'old' && c.steps.includes('copyFile') && c.gaps.length === 0, `${JSON.stringify(r)} ${c.steps.join(',')}`);
  }
  {
    const t = swapDir();
    let calls = 0;
    const r = swapAppImage(appImageStaged(t), t, { ...nodeUpdaterFs, rename: (a, b) => { calls++; void a; void b; throw Object.assign(new Error('x /home/u/secret'), { code: 'EACCES' }); } });
    check('UP-swap-replace-fails', !r.ok && r.step === 'replace' && r.code === 'EACCES' && readOr(t) === 'old' && !fs.existsSync(appImagePrevious(t)) && readOr(appImageStaged(t)) === 'new' && calls >= 1, JSON.stringify(r));
  }
  {
    const t = swapDir();
    const no = () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }); };
    const r = swapAppImage(appImageStaged(t), t, { ...nodeUpdaterFs, link: no, copyFile: no });
    check('UP-swap-previous-fails-nothing-moves', !r.ok && r.step === 'previous' && readOr(t) === 'old' && readOr(appImageStaged(t)) === 'new' && !fs.existsSync(appImagePrevious(t)), JSON.stringify(r));
  }
  {
    // An older .previous (an update that never reached its clean start) is replaced, not kept beside the new one.
    const t = swapDir();
    fs.writeFileSync(appImagePrevious(t), 'older');
    const r = swapAppImage(appImageStaged(t), t, nodeUpdaterFs);
    check('UP-swap-replaces-older-previous', r.ok && readOr(t) === 'new' && readOr(appImagePrevious(t)) === 'old');
  }
  {
    // Without hard links (FAT, exFAT) `.previous` is a copy, a third file beside the target and the staged one. With too little
    // free space for it nothing is copied or moved (step `space`, code ENOSPC), instead of a copy that fills the disk and fails.
    const noLink = () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); };
    const t = swapDir();
    const size = fs.statSync(t).size;
    let copies = 0;
    const r = swapAppImage(appImageStaged(t), t, { ...nodeUpdaterFs, link: noLink, copyFile: (a, b) => { copies++; nodeUpdaterFs.copyFile(a, b); }, freeBytes: () => size + SWAP_COPY_MARGIN - 1 });
    check('UP-swap-no-space-for-copy', !r.ok && r.step === 'space' && r.code === 'ENOSPC' && copies === 0 && readOr(t) === 'old' && readOr(appImageStaged(t)) === 'new'
      && !fs.existsSync(appImagePrevious(t)), JSON.stringify(r));
    // Room enough, or a filesystem that cannot tell: the copy runs.
    const t2 = swapDir(), t3 = swapDir();
    const r2 = swapAppImage(appImageStaged(t2), t2, { ...nodeUpdaterFs, link: noLink, freeBytes: () => size + SWAP_COPY_MARGIN });
    const r3 = swapAppImage(appImageStaged(t3), t3, { ...nodeUpdaterFs, link: noLink, freeBytes: () => null });
    check('UP-swap-space-enough-copies', r2.ok && readOr(t2) === 'new' && readOr(appImagePrevious(t2)) === 'old' && r3.ok && readOr(t3) === 'new' && readOr(appImagePrevious(t3)) === 'old', JSON.stringify([r2, r3]));
    // A hard link needs no room: the free space is not even asked.
    let asked = 0;
    const t4 = swapDir();
    const r4 = swapAppImage(appImageStaged(t4), t4, { ...nodeUpdaterFs, freeBytes: () => { asked++; return 0; } });
    check('UP-swap-link-ignores-space', r4.ok && asked === 0 && readOr(t4) === 'new', JSON.stringify(r4));
    check('UP-free-bytes-real', (nodeUpdaterFs.freeBytes(os.tmpdir()) ?? 0) > 0 && nodeUpdaterFs.freeBytes(path.join(os.tmpdir(), 'evecyno-upd-no-such-dir', 'x')) === null);
  }
  const calls: unknown[][] = [];
  const sp: SpawnLike = (f, a, o) => { calls.push([f, a, o]); return { unref() {}, on() { return undefined; } }; };
  check('UP-run-installer', runInstaller('C:\\u\\x.exe', sp, { relaunch: false }) && JSON.stringify(calls[0]) === JSON.stringify(['C:\\u\\x.exe', ['/S', '--updated'], { detached: true, stdio: 'ignore' }])
    && runInstaller('C:\\u\\x.exe', sp, { relaunch: true }) && JSON.stringify(calls[1]?.[1]) === JSON.stringify(['/S', '--updated', '--force-run']));
  check('UP-run-installer-spawn-throws', runInstaller('x', () => { throw new Error('ENOENT'); }, { relaunch: false }) === false);
}

function configChecks(): void {
  const srvUrl = 'http://127.0.0.1:4567/desktop/stable/latest.json';
  const p = updaterConfig({ testBuild: false, env: { EVECYNO_TEST_UPDATE_URL: srvUrl, EVECYNO_TEST_APPIMAGE: '/t/x.AppImage', APPIMAGE: '/real/E.AppImage', APPDIR: '/tmp/.mount' }, execPath: '/tmp/.mount/e' });
  check('UP-config-product-ignores-test-env', p.manifestUrl === MANIFEST_URL && !p.allowLoopbackHttp && p.env.APPIMAGE === '/real/E.AppImage' && !('EVECYNO_TEST_UPDATE_URL' in p.env) && !('EVECYNO_TEST_APPIMAGE' in p.env), JSON.stringify(p));
  // The product's updater trusts exactly the pinned release keys (primary, standby): never the test key, never an index key.
  check('UP-config-product-keys', p.keys.length === 2 && p.keys.map(k => k.keyId).join() === trustedKeys('release', false).map(k => k.keyId).join()
    && trustedKeys('release', true).every(k => p.keys.every(x => x.keyId !== k.keyId)) && trustedKeys('index', false).every(k => p.keys.every(x => x.keyId !== k.keyId)), p.keys.map(k => k.keyId).join());
  const t = updaterConfig({ testBuild: true, env: { EVECYNO_TEST_UPDATE_URL: srvUrl, EVECYNO_TEST_APPIMAGE: '/t/x.AppImage', APPIMAGE: '/real/E.AppImage' }, execPath: '/d/electron' });
  check('UP-config-test', t.manifestUrl === srvUrl && t.allowLoopbackHttp && t.env.APPIMAGE === '/t/x.AppImage' && t.env.APPDIR === '/d' && t.keys.length === 1 && t.keys[0].keyId === trustedKeys('release', true)[0].keyId
    && trustedKeys('index', true).every(k => t.keys.every(x => x.keyId !== k.keyId)), JSON.stringify(t));
  const none = updaterConfig({ testBuild: true, env: { APPIMAGE: '/real/E.AppImage' }, execPath: '/d/electron' });
  check('UP-config-test-no-url-unconfigured', none.manifestUrl === null && !none.allowLoopbackHttp && none.env.APPIMAGE === undefined);
  const odd = ['https://downloads.eve-cyno.dev/desktop/stable/latest.json', 'http://localhost:4567/x', 'http://10.0.0.1:4567/x', 'http://127.0.0.1/x', 'http://127.0.0.1:4567/x?q=1', 'file:///etc/x', ''];
  check('UP-config-test-url-loopback-only', odd.every(u => updaterConfig({ testBuild: true, env: { EVECYNO_TEST_UPDATE_URL: u }, execPath: '/e' }).manifestUrl === null));
  // A test build keeps its updater state (updates.json, the Windows updates/ folder) apart from the product's, in the same profile.
  {
    const U = path.join(os.tmpdir(), 'evecyno-upd-profile');
    const dep = (testBuild: boolean) => appUpdaterDeps({ version: '0.2.0', userData: U, execPath: '/x/eve', testBuild, env: {}, platform: 'linux', arch: 'x64', notice: () => {}, sessionType: SESSION });
    check('UP-test-state-apart', updaterStateDir(U, false) === U && updaterStateDir(U, true) === path.join(U, 'test-updater') && dep(false).userData === U && dep(true).userData === path.join(U, 'test-updater')
      && updatesDir(dep(true).userData) !== updatesDir(dep(false).userData), `${dep(false).userData} ${dep(true).userData}`);
  }
  check('UP-log-line', updaterLogLine({ phase: 'manual', version: '1.2.3', reason: 'not_writable' }) === 'UPDATER manual 1.2.3 not_writable'
    && updaterLogLine({ phase: 'downloading', version: '1.2.3', received: 5, total: 9 }) === 'UPDATER downloading 1.2.3' && updaterLogLine({ phase: 'error', reason: 'rollback', checkedAt: 1 }) === 'UPDATER error rollback');
}

async function quitChecks(): Promise<void> {
  const mk = (o: { ready?: boolean; running?: boolean; waitExit?: boolean; onWait?: () => void }) => {
    const ev: string[] = [], timers: { fn: () => void; ms: number }[] = [];
    const c = Object.assign(new EventEmitter(), { running: o.running ?? true });
    const q = quitInstall({
      updater: () => ({ state: () => (o.ready === false ? { phase: 'current', checkedAt: 1 } : { phase: 'ready', version: '1.0.0' }) as UpdateState, installOnQuit: () => { ev.push(`install(cynod ${c.running ? 'up' : 'gone'})`); return true; } }),
      cynod: () => c, exit: code => ev.push(`exit${code}`), later: (fn, ms) => { timers.push({ fn, ms }); return () => { timers.length = 0; }; }, log: l => ev.push(l),
      onWait: o.onWait ?? (() => ev.push('hide')),
      ...(o.waitExit ? { waitExit: true } : {}),
    });
    return { ev, timers, c, q };
  };
  {
    const t = mk({});
    t.q(0);
    const before = t.ev.join();
    t.c.running = false; t.c.emit('cynod.exited');
    check('UP-waits-cynod-exit', before === 'hide' && t.ev.join() === 'hide,install(cynod gone),exit0', `${before} | ${t.ev.join()}`);
  }
  {
    const t = mk({});
    t.q(0);
    const ms = t.timers[0]?.ms;
    t.timers[0]?.fn();
    t.c.emit('cynod.exited'); // too late: the app is gone
    check('UP-waits-cynod-exit-skip', ms === CYNOD_EXIT_WAIT_MS && ms > STOP_GRACE_MS && t.ev.join() === 'hide,UPDATER install_skipped cynod_running,exit0', `${ms} ${t.ev.join()}`);
  }
  { const t = mk({ ready: false }); t.q(0); check('UP-quit-no-update-exits-at-once', t.ev.join() === 'exit0' && t.timers.length === 0); }
  // Windows (waitExit): a child ends with the app, so a quit without an update waits for the sidecar's own stop (its drain), bounded.
  {
    const t = mk({ ready: false, waitExit: true });
    t.q(0);
    const before = t.ev.join(), ms = t.timers[0]?.ms;
    t.c.running = false; t.c.emit('cynod.exited');
    check('UP-quit-win-waits-cynod-exit', before === 'hide' && t.ev.join() === 'hide,exit0' && ms === CYNOD_STOP_WAIT_MS && CYNOD_STOP_WAIT_MS > STOP_GRACE_MS,
      `${before} | ${t.ev.join()} | ${ms}`);
  }
  {
    const t = mk({ ready: false, waitExit: true });
    t.q(0);
    t.timers[0]?.fn();
    t.c.emit('cynod.exited'); // too late: the app is gone
    check('UP-quit-win-wait-bounded', t.ev.join() === 'hide,exit0', t.ev.join());
  }
  { const t = mk({ ready: false, waitExit: true, running: false }); t.q(0); check('UP-quit-win-cynod-gone-exits-at-once', t.ev.join() === 'exit0' && t.timers.length === 0); }
  { const t = mk({ running: false }); t.q(0); t.q(0); check('UP-quit-cynod-already-gone-once', t.ev.join() === 'install(cynod gone),exit0'); }
  // On Windows an update quit waits as long as a plain one (CYNOD_STOP_WAIT_MS), past Cynod.stop's kill at STOP_GRACE_MS: a
  // 5 s wait raced that kill and could skip the install of a sidecar that was about to go.
  {
    const t = mk({ waitExit: true });
    t.q(0);
    const ms = t.timers[0]?.ms;
    t.c.running = false; t.c.emit('cynod.exited');
    check('UP-quit-win-update-waits-past-kill', ms === CYNOD_STOP_WAIT_MS && ms > STOP_GRACE_MS && t.ev.join() === 'hide,install(cynod gone),exit0', `${ms} ${t.ev.join()}`);
  }
  // The windows hide when a wait starts (the app looks gone at once), never when the app exits at once; a hide that throws
  // still exits.
  {
    const quick = [mk({ ready: false }), mk({ ready: false, waitExit: true, running: false }), mk({ running: false })];
    for (const t of quick) t.q(0);
    const boom = mk({ ready: false, waitExit: true, onWait: () => { throw new Error('gone'); } });
    boom.q(0); boom.c.running = false; boom.c.emit('cynod.exited');
    check('UP-quit-hides-on-wait', quick.every(t => !t.ev.includes('hide')) && boom.ev.join() === 'exit0', `${quick.map(t => t.ev.join()).join(' | ')} | ${boom.ev.join()}`);
  }
}

// ======================================================================================================================================
async function updaterChecks(srv: Server): Promise<void> {
  const V3 = payload('0.3.0'), V25 = payload('0.2.5');
  const run = async (name: string, f: () => Promise<void>) => { try { await f(); } catch (e) { check(name, false, `threw ${String((e as Error)?.stack ?? e)}`); } };

  await run('UP-newer-available', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ auto: false });
    await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
    const u = e.make();
    const s = await u.checkNow();
    const log = await srv.log();
    check('UP-newer-available', s.phase === 'available' && s.version === '0.3.0' && s.notes === 'Release 0.3.0' && typeof s.checkedAt === 'number', JSON.stringify(s));
    check('UP-no-identifiers', log.length === 2 && log.every(r => r.ua === 'EVE-Cyno/0.2.0' && !r.query && !r.cookie && !r.authorization && !r.referer && r.method === 'GET')
      && log.map(r => r.path).join() === '/desktop/stable/latest.json,/desktop/stable/latest.json.minisig', JSON.stringify(log));
    check('UP-seen-recorded', JSON.stringify(e.updatesJson().seen) === JSON.stringify({ version: '0.3.0', released: '2026-10-20T12:00:00Z' }), JSON.stringify(e.updatesJson()));
    e.cleanup();
  });

  await run('UP-equal-current', async () => {
    for (const [name, v] of [['UP-equal-current', '0.2.0'], ['UP-older-current', '0.1.9']] as const) {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, v, V3)); await srv.clear();
      const s = await e.make().checkNow();
      check(name, s.phase === 'current' && downloads(await srv.log()).length === 0 && e.notices.length === 0, JSON.stringify(s));
      e.cleanup();
    }
  });

  await run('UP-rollback-refused', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    const u = e.make();
    const s1 = await u.checkNow();
    const n1 = e.notices.length;
    await srv.control(release(srv, '0.2.5', V25)); await srv.clear();
    const s2 = await u.checkNow();
    check('UP-rollback-refused', s1.phase === 'ready' && s2.phase === 'error' && s2.reason === 'rollback' && e.notices.length === n1 && downloads(await srv.log()).length === 0
      && !fs.existsSync(appImageStaged(e.target)) && u.installOnQuit() === false && fs.readFileSync(e.target).equals(OLD), `${JSON.stringify(s1)} ${JSON.stringify(s2)}`);
    // A replay of the same version signed earlier (an older `released`) is a rollback too; a fresh start does not forget what was seen.
    await srv.control(release(srv, '0.3.0', V3, { released: '2026-10-01T00:00:00Z' }));
    const s3 = await e.make().checkNow();
    check('UP-rollback-older-released-same-version', s3.phase === 'error' && s3.reason === 'rollback', JSON.stringify(s3));
    e.cleanup();
  });

  await run('UP-signatures', async () => {
    const cases: [string, Partial<Scn>][] = [
      ['UP-index-key-refused', { sign: 'index' }],
      ['UP-comment-mismatch', { comment: 'eve-cyno-desktop release stable 9.9.9' }],
      ['UP-comment-mismatch-purpose', { comment: 'eve-cyno-desktop index stable 0.3.0' }],
      ['UP-comment-mismatch-channel', { comment: 'eve-cyno-desktop release beta 0.3.0' }],
      ['UP-tampered-manifest', { tamper: true }],
      ['UP-garbage-signature', { sign: 'garbage' }],
    ];
    for (const [name, over] of cases) {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control({ ...release(srv, '0.3.0', V3), ...over }); await srv.clear();
      const u = e.make();
      const s = await u.checkNow();
      check(name, s.phase === 'error' && s.reason === 'verify_failed' && e.notices.length === 0 && downloads(await srv.log()).length === 0 && !('seen' in e.updatesJson()), JSON.stringify(s));
      if (name === 'UP-index-key-refused') {
        // no notice, and the next check retries (an upload caught half done).
        await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
        const s2 = await u.checkNow();
        check('UP-verify-failed-no-notice', s2.phase === 'ready' && manifestGets(await srv.log()).length === 1 && e.notices.length === 1 && e.notices[0].title === 'EVE-Cyno 0.3.0 is ready', JSON.stringify(s2));
      }
      e.cleanup();
    }
  });

  await run('UP-bad-manifest-signed', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['UP-manifest-schema-2-refused-signed', { schema: 2 }],
      ['UP-manifest-bad-version-signed', { version: '0.3' }],
      ['UP-manifest-url-prefix-signed', { files: { 'linux-x64': { url: 'http://127.0.0.1:1/desktop/0.3.0/x', sha256: sha(V3), size: V3.length } } }],
      ['UP-manifest-url-prefix-same-origin-signed', { files: { 'linux-x64': { url: srv.base + '/elsewhere/0.3.0/x', sha256: sha(V3), size: V3.length } } }],
      ['UP-manifest-sha-shape-signed', { files: { 'linux-x64': { url: srv.base + '/desktop/0.3.0/EVE-Cyno.AppImage', sha256: sha(V3).toUpperCase(), size: V3.length } } }],
    ];
    for (const [name, over] of cases) {
      const e = mkEnv(srv, { version: '0.2.0' });
      const r = release(srv, '0.3.0', V3);
      await srv.control({ ...r, manifest: { ...r.manifest, ...over }, comment: 'eve-cyno-desktop release stable 0.3.0' }); await srv.clear();
      const s = await e.make().checkNow();
      check(name, s.phase === 'error' && s.reason === 'bad_manifest' && downloads(await srv.log()).length === 0, JSON.stringify(s));
      e.cleanup();
    }
  });

  await run('UP-too-large', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    const r = release(srv, '0.3.0', V3, { files: { 'linux-x64': { url: srv.base + '/desktop/0.3.0/EVE-Cyno.AppImage', sha256: sha(V3), size: 2 * 1024 ** 3 } } });
    await srv.control(r); await srv.clear();
    const s1 = await e.make().checkNow();
    const l1 = await srv.log();
    await srv.control({ manifestRaw: Buffer.alloc(MAX_MANIFEST_BYTES + 1, 0x20).toString('base64'), comment: 'eve-cyno-desktop release stable 0.3.0' }); await srv.clear();
    const s2 = await e.make().checkNow();
    check('UP-too-large', s1.phase === 'error' && s1.reason === 'too_large' && downloads(l1).length === 0 && s2.phase === 'error' && s2.reason === 'too_large', `${JSON.stringify(s1)} ${JSON.stringify(s2)}`);
    e.cleanup();
  });

  await run('UP-network', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control({ ...release(srv, '0.3.0', V3), manifestStatus: 404 });
    const s404 = await e.make().checkNow();
    await srv.control({ ...release(srv, '0.3.0', V3), sigStatus: 500 });
    const s500 = await e.make().checkNow();
    check('UP-unavailable', s404.phase === 'error' && s404.reason === 'unavailable' && s500.phase === 'error' && s500.reason === 'unavailable');
    await srv.control({ ...release(srv, '0.3.0', V3), manifestRedirect: `http://localhost:${srv.port}/desktop/stable/latest.json` });
    const sx = await e.make().checkNow();
    check('UP-redirect-cross-origin-refused', sx.phase === 'error' && sx.reason === 'bad_manifest', JSON.stringify(sx));
    const off = await e.make({ manifestUrl: 'http://127.0.0.1:1/desktop/stable/latest.json' }).checkNow();
    check('UP-offline', off.phase === 'error' && off.reason === 'offline', JSON.stringify(off));
    e.cleanup();
  });

  await run('UP-coalesce', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ auto: false });
    await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
    const u = e.make();
    const [a, b] = await Promise.all([u.checkNow(), u.checkNow()]);
    check('UP-coalesce', a.phase === 'available' && JSON.stringify(a) === JSON.stringify(b) && manifestGets(await srv.log()).length === 1);
    e.cleanup();
  });

  await run('UP-appimage-swap', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
    const u = e.make();
    u.start({ cynodUp: () => true });
    check('UP-schedule-first-check-after-60s', manifestGets(await srv.log()).length === 0 && e.timers.some(t => t.live && t.ms === CHECK_DELAY_MS));
    e.fire(CHECK_DELAY_MS);
    await waitFor(() => u.state().phase === 'ready');
    const phases = e.states.map(phaseOf).filter((p, i, a) => i === 0 || p !== a[i - 1]);
    check('UP-auto-default-on', u.auto() && u.state().phase === 'ready' && phases.join() === 'checking,available,downloading,ready', phases.join());
    check('UP-staged-next-to-appimage', fs.readFileSync(appImageStaged(e.target)).equals(V3) && (WIN || (fs.statSync(appImageStaged(e.target)).mode & 0o777) === 0o755) && !fs.existsSync(appImageStaged(e.target) + '.part'));
    await waitFor(() => e.timers.some(t => t.live && t.ms === CHECK_EVERY_MS));
    check('UP-schedule-every-6h', e.timers.some(t => t.live && t.ms === CHECK_EVERY_MS));
    check('UP-ready-notice', e.notices.length === 1 && e.notices[0].title === 'EVE-Cyno 0.3.0 is ready' && e.notices[0].body === 'It installs when you quit EVE-Cyno.', JSON.stringify(e.notices));
    await srv.clear();
    const again = await u.checkNow();
    check('UP-ready-notice-once', again.phase === 'ready' && e.notices.length === 1 && downloads(await srv.log()).length === 0 && !e.states.slice(4).some(s => s.phase === 'checking'), JSON.stringify(again));
    const ok = u.installOnQuit();
    check('UP-appimage-swap', ok && fs.readFileSync(e.target).equals(V3) && (WIN || (fs.statSync(e.target).mode & 0o777) === 0o755) && fs.readFileSync(appImagePrevious(e.target)).equals(OLD)
      && !fs.existsSync(appImageStaged(e.target)) && e.updatesJson().installing === '0.3.0' && !('staged' in e.updatesJson()), JSON.stringify(e.updatesJson()));
    u.stop();
    // The next start is the new version: .previous stays until 60 s with cynod up (a clean start), then goes with `installing`.
    let up = false;
    const e2 = { ...e, timers: [] as Timer[] };
    const u2 = new Updater({ ...e.deps, version: '0.3.0', later: (fn, ms) => { const t = { fn, ms, live: true }; e2.timers.push(t); return () => { t.live = false; }; } });
    u2.start({ cynodUp: () => up });
    const fireClean = () => { const due = e2.timers.filter(t => t.live && t.ms === CLEAN_START_MS); for (const t of due) { t.live = false; t.fn(); } return due.length; };
    const keptAtStart = fs.existsSync(appImagePrevious(e.target));
    fireClean();
    const keptCynodDown = fs.existsSync(appImagePrevious(e.target)) && e.updatesJson().installing === '0.3.0';
    up = true;
    const n = fireClean();
    check('UP-previous-kept-until-clean-start', keptAtStart && keptCynodDown && n >= 1 && !fs.existsSync(appImagePrevious(e.target)) && !('installing' in e.updatesJson()) && u2.installOnQuit() === false,
      `${keptAtStart} ${keptCynodDown} ${n} ${JSON.stringify(e.updatesJson())}`);
    u2.stop();
    e.cleanup();
  });

  await run('UP-renamed-appimage', async () => {
    const e = mkEnv(srv, { version: '0.2.0', targetName: 'My EVE (x).AppImage' });
    await srv.control(release(srv, '0.3.0', V3));
    const u = e.make();
    const s = await u.checkNow();
    const stagedAt = path.join(path.dirname(e.target), '.My EVE (x).AppImage.update');
    const stagedOk = fs.existsSync(stagedAt);
    const ok = u.installOnQuit();
    check('UP-renamed-appimage', s.phase === 'ready' && stagedOk && ok && fs.readFileSync(e.target).equals(V3) && fs.readFileSync(path.join(path.dirname(e.target), '.My EVE (x).AppImage.previous')).equals(OLD)
      && fs.readdirSync(path.dirname(e.target)).sort().join('|') === ['.My EVE (x).AppImage.previous', 'My EVE (x).AppImage'].sort().join('|'), fs.readdirSync(path.dirname(e.target)).join('|'));
    e.cleanup();
  });

  await run('UP-url-names-no-local-path', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    const p = '/desktop/0.3.0/..%2F..%2F..%2Fevil.AppImage';
    await srv.control({ ...release(srv, '0.3.0', V3, { files: { 'linux-x64': { url: srv.base + p, sha256: sha(V3), size: V3.length } } }), files: { [p]: { data: V3.toString('base64') } } });
    const s = await e.make().checkNow();
    const names = fs.readdirSync(path.dirname(e.target)).sort();
    check('UP-url-names-no-local-path', s.phase === 'ready' && names.join('|') === ['.EVE-Cyno.AppImage.update', 'EVE-Cyno.AppImage'].sort().join('|') && fs.readdirSync(e.dir).sort().join() === 'apps,mnt,user', `${JSON.stringify(s)} ${names.join('|')}`);
    e.cleanup();
  });

  await run('UP-download-failures', async () => {
    const cases: [string, string, string][] = [['UP-hash-mismatch', 'wrong', 'hash_mismatch'], ['UP-grows-past-size', 'grow', 'hash_mismatch'], ['UP-partial-cleanup', 'truncate', 'offline']];
    for (const [name, mode, want] of cases) {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3, { mode }));
      const u = e.make();
      const s = await u.checkNow();
      const names = fs.readdirSync(path.dirname(e.target));
      check(name, s.phase === 'error' && s.reason === want && names.join() === 'EVE-Cyno.AppImage' && fs.readFileSync(e.target).equals(OLD) && u.installOnQuit() === false && e.notices.length === 0
        && !('staged' in e.updatesJson()), `${JSON.stringify(s)} ${names.join('|')}`);
      e.cleanup();
    }
    // A .part a crash left behind goes at start (and so does a staged file with no record of what it is).
    const e = mkEnv(srv, { version: '0.2.0' });
    fs.writeFileSync(appImageStaged(e.target) + '.part', 'half');
    fs.writeFileSync(appImageStaged(e.target), 'unknown');
    e.make().start({});
    check('UP-partial-cleanup-at-start', !fs.existsSync(appImageStaged(e.target) + '.part') && !fs.existsSync(appImageStaged(e.target)));
    e.cleanup();
  });

  await run('UP-disk-full', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    const fsp = fs.promises as unknown as { open: typeof fs.promises.open };
    const real = fsp.open;
    fsp.open = (async (...a: Parameters<typeof real>) => {
      const fh = await real(...a);
      (fh as unknown as { write: unknown }).write = async () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
      return fh;
    }) as typeof real;
    let s: UpdateState;
    try { s = await e.make().checkNow(); } finally { fsp.open = real; }
    check('UP-disk-full', s.phase === 'error' && s.reason === 'disk' && fs.readdirSync(path.dirname(e.target)).join() === 'EVE-Cyno.AppImage', JSON.stringify(s));
    e.cleanup();
  });

  await run('UP-quit-mid-download', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    const big = payload('big', 1024 * 1024);
    await srv.control(release(srv, '0.3.0', big, { mode: 'stall' }));
    const u = e.make();
    const p = u.checkNow();
    const mid = await waitFor(() => { const s = u.state(); return s.phase === 'downloading' && s.received > 0; });
    const partDuring = fs.existsSync(appImageStaged(e.target) + '.part');
    const t0 = Date.now();
    u.stop();
    await p;
    const stopMs = Date.now() - t0; // the transfer is aborted at once, not left to its 60 s idle limit
    const after = fs.readdirSync(path.dirname(e.target));
    const u2 = e.make(); u2.start({});
    check('UP-quit-mid-download', mid && partDuring && stopMs < 3000 && after.join() === 'EVE-Cyno.AppImage' && fs.readdirSync(path.dirname(e.target)).join() === 'EVE-Cyno.AppImage' && u.state().phase === 'idle'
      && u2.installOnQuit() === false, `${mid} ${partDuring} ${stopMs} ms ${after.join('|')} ${u.state().phase}`);
    u2.stop();
    e.cleanup();
  });

  await run('UP-staged', async () => {
    // A staged file for a version <= the running one goes at start.
    const e = mkEnv(srv, { version: '0.2.0' });
    fs.writeFileSync(appImageStaged(e.target), V3);
    e.writeUpdates({ staged: { version: '0.2.0', sha256: sha(V3), size: V3.length } });
    e.make().start({});
    check('UP-stale-staged-deleted', !fs.existsSync(appImageStaged(e.target)) && !('staged' in e.updatesJson()));
    // A newer one is used once the fresh manifest names its SHA-256: no download.
    fs.writeFileSync(appImageStaged(e.target), V3, { mode: 0o755 });
    e.writeUpdates({ staged: { version: '0.3.0', sha256: sha(V3), size: V3.length } });
    await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
    const u = e.make();
    u.start({});
    const before = u.installOnQuit(); // not verified yet: never installed on its own say-so
    const s = await u.checkNow();
    check('UP-staged-reverified', before === false && s.phase === 'ready' && downloads(await srv.log()).length === 0 && fs.readFileSync(appImageStaged(e.target)).equals(V3), JSON.stringify(s));
    u.stop();
    // A staged file whose record matches but whose bytes changed on disk is not used: it is replaced by a fresh download.
    fs.writeFileSync(appImageStaged(e.target), Buffer.concat([V3.subarray(1), Buffer.from('x')]));
    await srv.clear();
    const s2 = await e.make().checkNow();
    check('UP-staged-reverified-bytes', s2.phase === 'ready' && downloads(await srv.log()).length === 1 && fs.readFileSync(appImageStaged(e.target)).equals(V3), JSON.stringify(s2));
    // A fresh manifest that names another SHA-256 for that version: the staged file goes and the named one is downloaded.
    const other = payload('other');
    e.writeUpdates({ ...e.updatesJson(), staged: { version: '0.3.0', sha256: sha(V3), size: V3.length } });
    await srv.control(release(srv, '0.3.0', other)); await srv.clear();
    const s3 = await e.make().checkNow();
    check('UP-staged-other-sha-replaced', s3.phase === 'ready' && downloads(await srv.log()).length === 1 && fs.readFileSync(appImageStaged(e.target)).equals(other) && (e.updatesJson().staged as { sha256?: string })?.sha256 === sha(other));
    e.cleanup();
  });

  await run('UP-apply-guards', async () => {
    // A staged file changed after `ready` is deleted at quit, not applied.
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make();
      await u.checkNow();
      fs.writeFileSync(appImageStaged(e.target), Buffer.from(V3).fill(1, 0, 1));
      const ok = u.installOnQuit();
      check('UP-rehash-before-apply', !ok && fs.readFileSync(e.target).equals(OLD) && !fs.existsSync(appImageStaged(e.target)) && !fs.existsSync(appImagePrevious(e.target)) && !('installing' in e.updatesJson()));
      e.cleanup();
    }
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make();
      await u.checkNow();
      if (!WIN) {
        const link = appImageStaged(e.target);
        const real = path.join(e.dir, 'elsewhere');
        fs.renameSync(link, real); fs.symlinkSync(real, link);
        const ok = u.installOnQuit();
        check('UP-staged-symlink-refused', !ok && fs.readFileSync(e.target).equals(OLD) && fs.existsSync(real) && !fs.existsSync(link));
      }
      e.cleanup();
    }
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make();
      await u.checkNow();
      u.sessionEnding();
      const ok = u.installOnQuit();
      check('UP-session-end-skips', !ok && fs.readFileSync(e.target).equals(OLD) && fs.existsSync(appImageStaged(e.target)) && !('installing' in e.updatesJson()));
      // It installs at the next quit: the staged file is used again after a fresh check at the next start.
      const u2 = e.make(); u2.start({});
      const s = await u2.checkNow();
      check('UP-session-end-next-quit-installs', s.phase === 'ready' && u2.installOnQuit() && fs.readFileSync(e.target).equals(V3));
      e.cleanup();
    }
  });

  await run('UP-windows', async () => {
    const e = mkEnv(srv, { kind: 'nsis', version: '0.2.0' });
    const W = payload('win');
    const dir = updatesDir(e.userData);
    fs.mkdirSync(dir, { recursive: true });
    for (const v of ['0.1.0', '0.2.0']) fs.writeFileSync(path.join(dir, installerName('EVE-Cyno', v)), 'old');
    fs.writeFileSync(path.join(dir, installerName('EVE-Cyno', '0.3.0') + '.part'), 'half');
    fs.writeFileSync(path.join(dir, 'eve-cyno-0.0.9-SETUP.EXE'), 'old'); // Windows names are case-insensitive
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not ours');
    const u = e.make();
    u.start({});
    check('UP-stale-staged-deleted-windows', fs.readdirSync(dir).join() === 'notes.txt', fs.readdirSync(dir).join('|'));
    await srv.control(release(srv, '0.3.0', V3, { winBytes: W }));
    const s = await u.checkNow();
    const file = path.join(dir, installerName('EVE-Cyno', '0.3.0'));
    check('UP-windows-staged', s.phase === 'ready' && fs.readFileSync(file).equals(W), JSON.stringify(s));
    const ok = u.installOnQuit();
    check('UP-windows-spawn', ok && e.spawns.length === 1 && JSON.stringify(e.spawns[0]) === JSON.stringify({ file, args: ['/S', '--updated'], opts: { detached: true, stdio: 'ignore' } }) && e.updatesJson().installing === '0.3.0', JSON.stringify(e.spawns));
    const u2 = e.make(); u2.start({});
    await u2.checkNow();
    const restarting = await u2.restartNow();
    u2.installOnQuit();
    check('UP-windows-force-run', restarting === true && JSON.stringify(e.spawns[1]?.args) === JSON.stringify(['/S', '--updated', '--force-run']) && e.spawns.length === 2, JSON.stringify(e.spawns[1]));
    e.cleanup();
    // Test build: productName `EVE-Cyno Test` finds `Uninstall EVE-Cyno Test.exe` and stages its own installer name.
    const t = mkEnv(srv, { kind: 'nsis', version: '0.2.0', productName: 'EVE-Cyno Test' });
    const st = await t.make().checkNow();
    check('UP-nsis-kind-test-build-stages', st.phase === 'ready' && fs.existsSync(path.join(updatesDir(t.userData), installerName('EVE-Cyno Test', '0.3.0'))) && installerName('EVE-Cyno Test', '0.3.0').startsWith('EVE-Cyno Test-0.3.0-'), JSON.stringify(st));
    t.cleanup();
  });

  await run('UP-symlinks', async () => {
    if (WIN) { console.log('INFO UP-symlinks skipped on Windows (links need a privilege there)'); return; }
    // <userData>/updates is a link to another directory: nothing is written or deleted through it.
    {
      const e = mkEnv(srv, { kind: 'nsis', version: '0.2.0' });
      const elsewhere = path.join(e.dir, 'elsewhere');
      fs.mkdirSync(elsewhere);
      fs.writeFileSync(path.join(elsewhere, installerName('EVE-Cyno', '0.1.0')), 'theirs');
      fs.symlinkSync(elsewhere, updatesDir(e.userData));
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      const u = e.make();
      u.start({});
      const s = await u.checkNow();
      check('UP-updates-dir-link-refused', s.phase === 'error' && s.reason === 'disk' && downloads(await srv.log()).length === 0
        && fs.readdirSync(elsewhere).join() === installerName('EVE-Cyno', '0.1.0'), `${JSON.stringify(s)} ${fs.readdirSync(elsewhere).join('|')}`);
      u.stop();
      e.cleanup();
    }
    // A link planted at the AppImage's staged name after the start: the download replaces the link itself, never writes through it.
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control({ ...release(srv, '0.3.0', V3), manifestStatus: 404 });
      const u = e.make();
      await u.checkNow(); // the start-up cleanup has run
      const victim = path.join(e.dir, 'victim');
      fs.writeFileSync(victim, 'keep');
      fs.symlinkSync(victim, appImageStaged(e.target));
      fs.symlinkSync(victim, appImageStaged(e.target) + '.part');
      await srv.control(release(srv, '0.3.0', V3));
      const s = await u.checkNow();
      check('UP-staged-path-link-replaced', s.phase === 'ready' && fs.readFileSync(victim, 'utf8') === 'keep' && !fs.lstatSync(appImageStaged(e.target)).isSymbolicLink()
        && fs.readFileSync(appImageStaged(e.target)).equals(V3), JSON.stringify(s));
      e.cleanup();
    }
  });

  await run('UP-test-state-apart-behaviour', async () => {
    // The product's state in the shared profile (a seen 0.9.0, a notice already posted for 0.3.0) does not steer a test build,
    // and the test build's own state (written under test-updater/) does not steer the product.
    const e = mkEnv(srv, { version: '0.2.0' });
    const productFile = path.join(e.userData, 'updates.json');
    const productState = { seen: { version: '0.9.0', released: '2030-01-01T00:00:00Z' }, notified: { ready: '0.3.0', manual: '0.3.0' }, installing: '0.9.0' };
    fs.writeFileSync(productFile, JSON.stringify(productState));
    await srv.control(release(srv, '0.3.0', V3));
    const base = { version: '0.2.0', userData: e.userData, execPath: e.deps.execPath, platform: 'linux' as NodeJS.Platform, arch: 'x64', notice: (n: { title: string; body: string }) => { e.notices.push(n); }, sessionType: SESSION };
    const tdeps = { ...appUpdaterDeps({ ...base, testBuild: true, env: { EVECYNO_TEST_UPDATE_URL: srv.url, EVECYNO_TEST_APPIMAGE: e.target } }), later: e.deps.later };
    const t = new Updater(tdeps);
    t.start({});
    const ts = await t.checkNow();
    const testFile = path.join(e.userData, 'test-updater', 'updates.json');
    const testState = (() => { try { return JSON.parse(fs.readFileSync(testFile, 'utf8')); } catch { return {}; } })();
    check('UP-test-state-apart-test-ignores-product', ts.phase === 'ready' && e.notices.length === 1 && e.notices[0].title === 'EVE-Cyno 0.3.0 is ready'
      && JSON.stringify(JSON.parse(fs.readFileSync(productFile, 'utf8'))) === JSON.stringify(productState) && testState.seen?.version === '0.3.0', `${JSON.stringify(ts)} ${JSON.stringify(testState)}`);
    t.stop();
    // The product (its own file; the test release key stands in for the product keys, which do not exist yet) does not see the test state.
    fs.mkdirSync(path.dirname(testFile), { recursive: true });
    fs.writeFileSync(testFile, JSON.stringify({ seen: { version: '0.9.0', released: '2030-01-01T00:00:00Z' }, notified: { ready: '0.4.0' }, installing: '0.9.0' }));
    fs.writeFileSync(productFile, JSON.stringify({}));
    const pdeps = { ...appUpdaterDeps({ ...base, testBuild: false, env: { APPIMAGE: e.target, APPDIR: path.dirname(e.deps.execPath) } }), keys: tdeps.keys, manifestUrl: srv.url, allowLoopbackHttp: true, later: e.deps.later };
    await srv.control(release(srv, '0.4.0', payload('0.4.0')));
    const p = new Updater(pdeps);
    p.start({});
    const ps = await p.checkNow();
    check('UP-test-state-apart-product-ignores-test', ps.phase === 'ready' && ps.version === '0.4.0' && e.notices.length === 2 && JSON.parse(fs.readFileSync(productFile, 'utf8')).seen?.version === '0.4.0', JSON.stringify(ps));
    p.stop();
    e.cleanup();
    // Windows: the test build's installer is staged under test-updater/updates, never in the product's updates/.
    const w = mkEnv(srv, { kind: 'nsis', version: '0.2.0', productName: 'EVE-Cyno Test' });
    await srv.control(release(srv, '0.3.0', V3));
    const wd = { ...appUpdaterDeps({ version: '0.2.0', userData: w.userData, execPath: w.deps.execPath, platform: 'win32', arch: 'x64', notice: () => {}, testBuild: true, env: { EVECYNO_TEST_UPDATE_URL: srv.url }, sessionType: SESSION }), later: w.deps.later, spawn: w.deps.spawn };
    const ws = await new Updater(wd).checkNow();
    check('UP-test-state-apart-windows', ws.phase === 'ready' && fs.existsSync(path.join(w.userData, 'test-updater', 'updates', installerName('EVE-Cyno Test', '0.3.0'))) && !fs.existsSync(updatesDir(w.userData)), JSON.stringify(ws));
    w.cleanup();
  });

  await run('UP-recheck-no-rehash', async () => {
    // A recheck while ready does not read and hash the staged file again while its size and mtime are unchanged.
    const e = mkEnv(srv, { version: '0.2.0' });
    const big = payload('m3', 1024 * 1024);
    await srv.control(release(srv, '0.3.0', big));
    // An in-session re-hash streams the file (hashFile, async); only the quit reads it whole (readFile, the first step of the install).
    const counter = (target: string) => {
      const n = { reads: 0, hashes: 0 };
      const fsx: UpdaterFs = {
        ...nodeUpdaterFs,
        readFile: f => { if (f === appImageStaged(target)) n.reads++; return nodeUpdaterFs.readFile(f); },
        hashFile: f => { if (f === appImageStaged(target)) n.hashes++; return nodeUpdaterFs.hashFile(f); },
      };
      return { n, fsx };
    };
    const c = counter(e.target);
    const u = e.make({ fs: c.fsx });
    const s1 = await u.checkNow();
    const afterDownload = { ...c.n };
    await u.checkNow(); await u.checkNow();
    const afterRechecks = { ...c.n };
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(appImageStaged(e.target), t, t); // the same bytes, a new mtime: hashed once more, still ready
    const s2 = await u.checkNow();
    const afterTouch = { ...c.n };
    await u.checkNow();
    const ok = u.installOnQuit(); // the quit-time re-hash stays (the first step of the install)
    const J = JSON.stringify;
    check('UP-recheck-no-rehash', s1.phase === 'ready' && J(afterDownload) === J({ reads: 0, hashes: 0 }) && J(afterRechecks) === J({ reads: 0, hashes: 0 }) && s2.phase === 'ready'
      && J(afterTouch) === J({ reads: 0, hashes: 1 }) && J(c.n) === J({ reads: 1, hashes: 1 }) && ok,
      `download=${J(afterDownload)} rechecks=${J(afterRechecks)} touch=${J(afterTouch)} quit=${J(c.n)}`);
    // A staged file of an earlier run is hashed once, at its first fresh manifest, then not again; streamed, never read whole.
    const e2 = mkEnv(srv, { version: '0.2.0' });
    fs.writeFileSync(appImageStaged(e2.target), big, { mode: 0o755 });
    e2.writeUpdates({ staged: { version: '0.3.0', sha256: sha(big), size: big.length } });
    const c2 = counter(e2.target);
    const u2 = e2.make({ fs: c2.fsx });
    u2.start({});
    await srv.clear();
    const c1 = await u2.checkNow(); await u2.checkNow(); await u2.checkNow();
    check('UP-recheck-no-rehash-candidate-once', c1.phase === 'ready' && J(c2.n) === J({ reads: 0, hashes: 1 }) && downloads(await srv.log()).length === 0, `${J(c2.n)}`);
    u2.stop();
    // The hash is async: the event loop keeps turning while it runs (a timer set as it starts fires before it ends).
    const e3 = mkEnv(srv, { version: '0.2.0' });
    fs.writeFileSync(appImageStaged(e3.target), big, { mode: 0o755 });
    e3.writeUpdates({ staged: { version: '0.3.0', sha256: sha(big), size: big.length } });
    let tickedDuring = false, inHash = false;
    const u3 = e3.make({ fs: { ...nodeUpdaterFs, hashFile: async f => { inHash = true; setTimeout(() => { if (inHash) tickedDuring = true; }, 0); try { await sleep(30); return await nodeUpdaterFs.hashFile(f); } finally { inHash = false; } } } });
    const c3 = await u3.checkNow();
    check('UP-rehash-async', c3.phase === 'ready' && tickedDuring, `${J(c3)} ${tickedDuring}`);
    // A file that changes while it is hashed (its mtime moves) is not trusted: it is downloaded again.
    const e4 = mkEnv(srv, { version: '0.2.0' });
    fs.writeFileSync(appImageStaged(e4.target), big, { mode: 0o755 });
    e4.writeUpdates({ staged: { version: '0.3.0', sha256: sha(big), size: big.length } });
    let touchedOnce = false;
    const u4 = e4.make({ fs: { ...nodeUpdaterFs, hashFile: async f => { const h = await nodeUpdaterFs.hashFile(f); if (!touchedOnce && f === appImageStaged(e4.target)) { touchedOnce = true; const x = new Date(Date.now() + 9000); fs.utimesSync(f, x, x); } return h; } } });
    await srv.clear();
    const c4 = await u4.checkNow();
    check('UP-rehash-changed-while-hashing', c4.phase === 'ready' && touchedOnce && downloads(await srv.log()).length === 1 && fs.readFileSync(appImageStaged(e4.target)).equals(big), J(c4));
    // "Update automatically" switched off, or stop(), while the hash runs: the check ends as auto off (available, the staged file gone, the
    // manual notice) or changes nothing after stop.
    const e5 = mkEnv(srv, { version: '0.2.0' });
    fs.writeFileSync(appImageStaged(e5.target), big, { mode: 0o755 });
    e5.writeUpdates({ staged: { version: '0.3.0', sha256: sha(big), size: big.length } });
    let u5: Updater | null = null;
    u5 = e5.make({ fs: { ...nodeUpdaterFs, hashFile: async f => { const h = await nodeUpdaterFs.hashFile(f); u5!.setAuto(false); return h; } } });
    await srv.clear();
    const c5 = await u5.checkNow();
    check('UP-rehash-auto-off-meanwhile', c5.phase === 'available' && !fs.existsSync(appImageStaged(e5.target)) && downloads(await srv.log()).length === 0 && u5.installOnQuit() === false
      && J(e5.notices) === J([UPDATE_AVAILABLE('0.3.0')]), `${J(c5)} ${J(e5.notices)}`);
    const e6 = mkEnv(srv, { version: '0.2.0' });
    fs.writeFileSync(appImageStaged(e6.target), big, { mode: 0o755 });
    e6.writeUpdates({ staged: { version: '0.3.0', sha256: sha(big), size: big.length } });
    let u6: Updater | null = null;
    u6 = e6.make({ fs: { ...nodeUpdaterFs, hashFile: async f => { const h = await nodeUpdaterFs.hashFile(f); u6!.stop(); return h; } } });
    const c6 = await u6.checkNow();
    check('UP-rehash-stop-meanwhile', c6.phase === 'idle' && u6.state().phase === 'idle' && e6.notices.length === 0 && u6.installOnQuit() === false, J(c6));
    e.cleanup(); e2.cleanup(); e3.cleanup(); e4.cleanup(); e5.cleanup(); e6.cleanup();
  });

  await run('UP-no-space-install-failed', async () => {
    // No free space, end to end: no room for the `.previous` copy at quit is `UPDATER install_failed space ENOSPC`; the old AppImage stays, and
    // the next start reports install_failed  with no `.previous` beside it.
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    const noRoom: UpdaterFs = { ...nodeUpdaterFs, link: () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); }, freeBytes: () => 1 };
    const u = e.make({ fs: noRoom });
    const s = await u.checkNow();
    const lines: string[] = [];
    const realLog = console.log;
    let ok = true;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); realLog(...a); };
    try { ok = u.installOnQuit(); } finally { console.log = realLog; }
    u.stop();
    const u2 = e.make();
    u2.start({});
    const s2 = u2.state();
    check('UP-no-space-install-failed', s.phase === 'ready' && !ok && lines.includes('UPDATER install_failed space ENOSPC') && fs.readFileSync(e.target).equals(OLD)
      && !fs.existsSync(appImagePrevious(e.target)) && e.updatesJson().installing === '0.3.0' && s2.phase === 'error' && s2.reason === 'install_failed', `${JSON.stringify(s2)} ${lines.join('|')}`);
    u2.stop();
    e.cleanup();
  });

  await run('UP-partial-previous-removed', async () => {
    // A kill during the `.previous` copy leaves a partial copy, and `installing` above the running version (the install did not
    // happen). The next start removes that `.previous`: the target is still this version, so it is never the way back.
    const e = mkEnv(srv, { version: '0.2.0' });
    fs.writeFileSync(appImagePrevious(e.target), OLD.subarray(0, 5));
    e.writeUpdates({ installing: '0.3.0' });
    const u = e.make();
    u.start({});
    const s = u.state();
    check('UP-partial-previous-removed', s.phase === 'error' && s.reason === 'install_failed' && !fs.existsSync(appImagePrevious(e.target)) && fs.readFileSync(e.target).equals(OLD), JSON.stringify(s));
    u.stop();
    // After an install that did happen (installing <= running) `.previous` is the way back: it stays at start (until the clean start).
    const e2 = mkEnv(srv, { version: '0.3.0' });
    fs.writeFileSync(appImagePrevious(e2.target), OLD);
    e2.writeUpdates({ installing: '0.3.0' });
    const u2 = e2.make();
    u2.start({});
    check('UP-done-install-previous-kept-at-start', fs.existsSync(appImagePrevious(e2.target)) && u2.state().phase === 'idle', JSON.stringify(u2.state()));
    u2.stop();
    e.cleanup(); e2.cleanup();
  });

  await run('UP-cycle-failed-after-stop', async () => {
    // A throw that lands after stop() changes nothing: the state stays idle (the code-only log line still comes).
    const e = mkEnv(srv, { version: '0.2.0' });
    let u: Updater | null = null;
    u = e.make({ fetch: (async () => { u!.stop(); throw Object.assign(new Error('late'), { code: 'ELATE' }); }) as typeof fetchBounded });
    const s = await u.checkNow();
    const seen = e.states.map(phaseOf);
    check('UP-cycle-failed-after-stop', s.phase === 'idle' && u.state().phase === 'idle' && !seen.includes('error:disk') && seen[seen.length - 1] === 'idle', seen.join());
    e.cleanup();
  });

  await run('UP-cycle-failed-logged', async () => {
    // An unexpected throw is `error: disk` with one code-only log line.
    const e = mkEnv(srv, { version: '0.2.0' });
    const lines: string[] = [];
    const realLog = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); realLog(...a); };
    let s: UpdateState;
    try { s = await e.make({ fetch: (async () => { throw Object.assign(new Error('boom in /home/pilot/x'), { code: 'EWEIRD' }); }) as typeof fetchBounded }).checkNow(); }
    finally { console.log = realLog; }
    const mine = lines.filter(l => l.startsWith('UPDATER cycle_failed'));
    check('UP-cycle-failed-logged', s.phase === 'error' && s.reason === 'disk' && mine.length === 1 && mine[0] === 'UPDATER cycle_failed EWEIRD', `${JSON.stringify(s)} ${mine.join('|')}`);
    e.cleanup();
  });

  await run('UP-stop-aborts-manifest-fetch', async () => {
    // stop() ends a manifest fetch in flight at once (its socket closes) and nothing changes the state after it.
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control({ ...release(srv, '0.3.0', V3), manifestStall: true }); await srv.clear();
    const u = e.make();
    const p = u.checkNow();
    let asked = false;
    for (let i = 0; i < 200 && !asked; i++) { asked = manifestGets(await srv.log()).length === 1; if (!asked) await sleep(20); }
    const t0 = Date.now();
    u.stop();
    const atStop = e.states.length;
    const s = await p;
    const ms = Date.now() - t0;
    await sleep(100);
    const log = await srv.log();
    check('UP-stop-aborts-manifest-fetch', asked && ms < 3000 && s.phase === 'idle' && e.states.length === atStop && u.state().phase === 'idle'
      && log.some(r => (r as unknown as { event?: string }).event === 'closed' && r.path === '/desktop/stable/latest.json'), `${asked} ${ms} ms ${JSON.stringify(s)} states+${e.states.length - atStop}`);
    e.cleanup();
  });

  await run('UP-windows-name-case', async () => {
    // On Windows a file name that differs from the staged one only in letter case is that file: it is never deleted as "another installer".
    const e = mkEnv(srv, { kind: 'nsis', version: '0.2.0' });
    await srv.control({ ...release(srv, '0.3.0', V3), manifestStatus: 404 });
    const u = e.make();
    await u.checkNow(); // the start-up cleanup has run
    const dir = updatesDir(e.userData);
    fs.mkdirSync(dir, { recursive: true });
    const other = installerName('EVE-Cyno', '0.3.0').toLowerCase().replace('setup.exe', 'SETUP.EXE');
    fs.writeFileSync(path.join(dir, other), 'same file on Windows');
    // On a filesystem that folds case (NTFS: a real Windows run) the two names are one file, which the download then replaces under its
    // own name; on Linux they are two files, and the case-only twin must survive the cleanup as Windows would keep it.
    const folds = fs.existsSync(path.join(dir, installerName('EVE-Cyno', '0.3.0')));
    fs.writeFileSync(path.join(dir, installerName('EVE-Cyno', '0.1.0')), 'old');
    await srv.control(release(srv, '0.3.0', V3));
    const s = await u.checkNow();
    const names = fs.readdirSync(dir).sort();
    const staged = installerName('EVE-Cyno', '0.3.0');
    const kept = folds ? names.length === 1 && names[0].toLowerCase() === staged.toLowerCase() : names.includes(other) && names.includes(staged);
    check('UP-windows-name-case', s.phase === 'ready' && kept && !names.includes(installerName('EVE-Cyno', '0.1.0')), `${s.phase} folds=${folds} ${names.join('|')}`);
    e.cleanup();
  });

  await run('UP-install-failed-detected', async () => {
    const e = mkEnv(srv, { version: '0.1.0' });
    e.writeUpdates({ installing: '0.2.0' });
    await srv.control(release(srv, '0.2.0', V3)); await srv.clear();
    const u = e.make();
    u.start({});
    const s0 = u.state();
    e.fire(CHECK_DELAY_MS);
    await waitFor(() => e.states.length >= 3);
    await sleep(50);
    const s1 = u.state();
    const l1 = await srv.log();
    check('UP-install-failed-detected', s0.phase === 'error' && s0.reason === 'install_failed' && s0.checkedAt === null && s1.phase === 'error' && s1.reason === 'install_failed'
      && manifestGets(l1).length === 1 && downloads(l1).length === 0 && !fs.existsSync(appImageStaged(e.target)), `${JSON.stringify(s0)} ${JSON.stringify(s1)}`);
    const s2 = await u.checkNow();
    check('UP-install-failed-checknow-retries', s2.phase === 'ready' && downloads(await srv.log()).length === 1 && !('installing' in e.updatesJson()), JSON.stringify(s2));
    u.stop();
    e.cleanup();
  });

  await run('UP-configuration', async () => {
    for (const [name, kind, want] of [['UP-portable-manual', 'portable', 'manual:portable'], ['UP-dev-manual', 'dev', 'manual:dev']] as const) {
      const e = mkEnv(srv, { kind, version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      const u = e.make();
      const s = await u.checkNow();
      check(name, phaseOf(s) === want && (s as { version?: string }).version === '0.3.0' && downloads(await srv.log()).length === 0 && e.notices.length === 1
        && e.notices[0].title === 'EVE-Cyno 0.3.0 is out' && u.installOnQuit() === false, JSON.stringify(s));
      e.cleanup();
    }
    if (!WIN && process.getuid?.() !== 0) {
      // updates.json cannot be written (a read-only profile): each notice is still posted once per version in this run.
      const e = mkEnv(srv, { kind: 'portable', version: '0.2.0' });
      fs.chmodSync(e.userData, 0o555);
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make();
      const s1 = await u.checkNow(), s2 = await u.checkNow();
      fs.chmodSync(e.userData, 0o755);
      check('UP-notice-once-without-state-file', phaseOf(s1) === 'manual:portable' && phaseOf(s2) === 'manual:portable' && e.notices.length === 1 && !fs.existsSync(path.join(e.userData, 'updates.json')), JSON.stringify(e.notices));
      e.cleanup();
    }
    {
      const e = mkEnv(srv, { kind: 'portable', platform: 'win32', version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const s = await e.make().checkNow();
      check('UP-portable-manual-windows', phaseOf(s) === 'manual:portable', JSON.stringify(s));
      e.cleanup();
    }
    if (!WIN && process.getuid?.() !== 0) {
      const e = mkEnv(srv, { version: '0.2.0' });
      fs.chmodSync(path.dirname(e.target), 0o555);
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      const u = e.make();
      const s = await u.checkNow();
      check('UP-appimage-readonly-manual', phaseOf(s) === 'manual:not_writable' && downloads(await srv.log()).length === 0 && e.notices.length === 1 && u.installOnQuit() === false, JSON.stringify(s));
      e.cleanup();
    } else console.log('INFO UP-appimage-readonly-manual skipped (Windows or root: no mode bits to refuse a write)');
    for (const [name, o] of [['UP-unsupported-platform', { platform: 'darwin' as NodeJS.Platform, kind: 'portable' as Kind }], ['UP-unsupported-arch', { arch: 'arm64' }]] as const) {
      const e = mkEnv(srv, { version: '0.2.0', ...o });
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      const s = await e.make().checkNow();
      check(name, phaseOf(s) === 'manual:unsupported' && downloads(await srv.log()).length === 0 && e.notices.length === 1, JSON.stringify(s));
      e.cleanup();
    }
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3, { files: { 'win32-x64': { url: srv.base + '/desktop/0.3.0/x.exe', sha256: sha(V3), size: V3.length } } }));
      const s = await e.make().checkNow();
      check('UP-unsupported-no-file-for-platform', phaseOf(s) === 'manual:unsupported', JSON.stringify(s));
      e.cleanup();
    }
    {
      // No key: unconfigured, and not one request (a build with nothing pinned; the product pins its keys since 2026-10-22, UP-config-product-keys).
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      const before = hostsSeen.length;
      const u = e.make({ keys: [], manifestUrl: srv.url });
      u.start({});
      e.fire(CHECK_DELAY_MS);
      const s = await u.checkNow();
      await sleep(50);
      check('UP-unconfigured', s.phase === 'error' && s.reason === 'unconfigured' && s.checkedAt === null && (await srv.log()).length === 0 && hostsSeen.length === before + 1 /* the log call */ && !e.timers.some(t => t.live && t.ms === CHECK_DELAY_MS), JSON.stringify(s));
      u.stop();
      const tcfg = updaterConfig({ testBuild: true, env: {}, execPath: '/x' });
      await srv.clear();
      const u2 = e.make({ keys: tcfg.keys, manifestUrl: tcfg.manifestUrl, allowLoopbackHttp: tcfg.allowLoopbackHttp });
      u2.start({});
      const s2 = await u2.checkNow();
      check('UP-test-build-no-url', s2.phase === 'error' && s2.reason === 'unconfigured' && (await srv.log()).length === 0, JSON.stringify(s2));
      u2.stop();
      e.cleanup();
    }
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      e.writeUpdates({ check: false });
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      const u = e.make();
      u.start({});
      e.fire(CHECK_DELAY_MS); e.fire(CHECK_EVERY_MS); // the clean start's timer only (60 s too): no check is scheduled
      await sleep(100);
      const s = await u.checkNow();
      check('UP-check-off', s.phase === 'idle' && (await srv.log()).length === 0 && e.states.every(x => x.phase !== 'checking'), JSON.stringify(s));
      u.stop();
      e.cleanup();
    }
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      e.writeUpdates({ auto: false, theme: 'kept' });
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      const u = e.make();
      const s1 = await u.checkNow(), s2 = await u.checkNow();
      const log = await srv.log();
      check('UP-auto-off', !u.auto() && s1.phase === 'available' && s2.phase === 'available' && manifestGets(log).length === 2 && downloads(log).length === 0
        && e.notices.length === 1 && e.notices[0].title === 'EVE-Cyno 0.3.0 is out' && e.notices[0].body === 'Download it in Settings > Updates.' // auto off: Download now, not Discord
        && fs.readdirSync(path.dirname(e.target)).join() === 'EVE-Cyno.AppImage' && u.installOnQuit() === false && e.updatesJson().theme === 'kept', JSON.stringify([s1, e.notices]));
      // A locked updates.json (Windows): nothing is fetched, the file is never touched, a user's switch waits for the file and is then written.
      {
        const e2 = mkEnv(srv, { version: '0.2.0' });
        e2.writeUpdates({ auto: false, theme: 'kept' });
        const file = path.join(e2.userData, 'updates.json');
        const before = fs.readFileSync(file);
        let locked = true;
        const readIO = { win32: true, sleep: () => {}, readFileSync: (f: string, enc: 'utf8') => { if (locked) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); } };
        await srv.clear();
        const u2 = e2.make({ readIO });
        const s2 = await u2.checkNow();
        u2.setAuto(true);
        const log2 = await srv.log();
        check('UP-config-busy-forever', s2.phase !== 'available' && !u2.auto() && manifestGets(log2).length === 0 && downloads(log2).length === 0
          && fs.readFileSync(file).equals(before), JSON.stringify(s2));
        // The lock ends: the next write reads the file again and carries the old values, the user's switches and nothing else.
        locked = false;
        u2.setCheck(false);
        const after = e2.updatesJson();
        check('UP-config-busy-then-free', after.theme === 'kept' && after.auto === true && after.check === false, JSON.stringify(after));
        u2.stop();
        e2.cleanup();
      }
      // A lock is read again on a timer: saved values come back without a set(); switches made meanwhile go on top; quit tries once more.
      {
        const lockIO = (st: { locked: boolean }) => ({ win32: true, sleep: () => {}, readFileSync: (f: string, enc: 'utf8') => { if (st.locked) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); } });
        const liveRechecks = (e3: Env): number => e3.timers.filter(t => t.live && t.ms === CFG_RECHECK_MS).length;
        // (1) locked at start: unknown (the page is told), no check; once readable the saved "on" starts the schedule and the first check goes out.
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          e3.writeUpdates({ check: true, theme: 'kept' });
          await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
          const st = { locked: true };
          const u3 = e3.make({ readIO: lockIO(st) });
          u3.start({});
          const i0 = u3.info();
          e3.fire(CHECK_DELAY_MS); await sleep(100);
          const none = manifestGets(await srv.log()).length === 0;
          e3.fire(CFG_RECHECK_MS); // still locked: read again later
          const again = liveRechecks(e3) === 1;
          st.locked = false;
          e3.fire(CFG_RECHECK_MS);
          const i1 = u3.info();
          e3.fire(CHECK_DELAY_MS); await sleep(400);
          check('UP-busy-start-unknown-then-recovers', i0.unread === true && none && again && i1.unread === undefined && i1.check === true && manifestGets(await srv.log()).length >= 1 && e3.updatesJson().theme === 'kept',
            JSON.stringify([i0, i1, none, again]));
          u3.stop(); e3.cleanup();
        }
        // (2) The schedule runs, the file gets locked, the user switches checks off: the schedule ends, no request goes out.
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          e3.writeUpdates({ check: true });
          await srv.clear();
          const st = { locked: false };
          const u3 = e3.make({ readIO: lockIO(st) });
          u3.start({});
          st.locked = true;
          u3.setCheck(false);
          e3.fire(CHECK_DELAY_MS); e3.fire(CHECK_EVERY_MS); await sleep(200);
          check('UP-busy-check-off-cancels-schedule', manifestGets(await srv.log()).length === 0 && u3.info().check === false && u3.info().unread === undefined, JSON.stringify(u3.info()));
          // The switch made while locked is written once the file can be read (the timer), over the file's own values.
          st.locked = false;
          e3.fire(CFG_RECHECK_MS);
          check('UP-busy-waiting-switch-written-on-recheck', e3.updatesJson().check === false, JSON.stringify(e3.updatesJson()));
          u3.stop(); e3.cleanup();
        }
        // (3) A recheck while locked keeps a verified ready file: unknown is not "Update automatically" off.
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
          const st = { locked: false };
          const u3 = e3.make({ readIO: lockIO(st) });
          const r0 = await u3.checkNow();
          st.locked = true;
          u3.setCheck(true); // checkMem on: a recheck runs at once, with the config unreadable
          await sleep(500);
          check('UP-busy-recheck-keeps-ready', r0.phase === 'ready' && u3.state().phase === 'ready' && fs.existsSync(appImageStaged(e3.target)), JSON.stringify([r0, u3.state()]));
          u3.stop(); e3.cleanup();
        }
        // (3b) A check ended on the lock with the 6 h timer pending: after recovery one schedule at the short delay replaces it, and a check goes out.
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          e3.writeUpdates({ check: true });
          await srv.clear();
          const st = { locked: false };
          const u3 = e3.make({ readIO: lockIO(st) });
          u3.start({});
          e3.fire(CHECK_DELAY_MS); await sleep(300);
          st.locked = true;
          e3.fire(CHECK_EVERY_MS); await sleep(300); // this check meets the lock; the next 6 h timer is set
          st.locked = false;
          e3.fire(CFG_RECHECK_MS);
          const live = (ms: number): number => e3.timers.filter(t => t.live && t.ms === ms).length;
          const one = live(CHECK_DELAY_MS) === 1 && live(CHECK_EVERY_MS) === 0;
          await srv.clear();
          e3.fire(CHECK_DELAY_MS); await sleep(300);
          check('UP-busy-recovery-always-schedules-one-check', one && manifestGets(await srv.log()).length >= 1, JSON.stringify([one, live(CHECK_DELAY_MS), live(CHECK_EVERY_MS)]));
          u3.stop(); e3.cleanup();
        }
        // (3c) A lock seen again and again does not push the next check away: the pending check due sooner than the short delay is kept (one timer).
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          e3.writeUpdates({ check: true });
          await srv.clear();
          const st = { locked: false };
          let clock = 1_000_000;
          const u3 = e3.make({ readIO: lockIO(st), now: () => clock });
          u3.start({});
          const pending = e3.timers.find(t => t.live && t.ms === CHECK_DELAY_MS);
          let kept = true; const dbg: string[] = [];
          for (let i = 0; i < 4; i++) {
            st.locked = true; u3.info(); st.locked = false; // a read meets the lock: the recheck is armed
            clock += 10_000;
            e3.fire(CFG_RECHECK_MS);
            dbg.push([pending?.live, e3.timers.filter(t => t.live && t.ms === CHECK_DELAY_MS).length, e3.timers.filter(t => t.live).map(t => t.ms).join('/')].join(':'));
            kept = kept && pending !== undefined && pending.live && e3.timers.filter(t => t.live && t.ms === CHECK_DELAY_MS).length === 2; // the check and the clean start (same delay)
          }
          e3.fire(CHECK_DELAY_MS); await sleep(300);
          check('UP-busy-recovery-keeps-a-check-already-due-sooner', kept && manifestGets(await srv.log()).length >= 1, JSON.stringify([kept, dbg, manifestGets(await srv.log()).length]));
          u3.stop(); e3.cleanup();
        }
        // (3d) Locked at start, the lock ends, "Check now" downloads and is ready before the recheck: the recheck's init() leaves it alone.
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          e3.writeUpdates({ check: true, auto: true });
          await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
          const st = { locked: true };
          const u3 = e3.make({ readIO: lockIO(st) });
          u3.start({});
          st.locked = false;
          const r = await u3.checkNow();
          e3.fire(CFG_RECHECK_MS); await sleep(200);
          check('UP-busy-recheck-init-leaves-a-ready-download', r.phase === 'ready' && u3.state().phase === 'ready' && fs.existsSync(appImageStaged(e3.target)) && u3.installOnQuit() === true, JSON.stringify([r, u3.state()]));
          e3.cleanup();
        }
        // (3e) Locked at start, the lock ends, a download is running at the recheck: init() waits, the .part in use stays.
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          e3.writeUpdates({ check: true, auto: true });
          await srv.control(release(srv, '0.3.0', payload('big', 1024 * 1024), { mode: 'stall' })); await srv.clear();
          const st = { locked: true };
          const u3 = e3.make({ readIO: lockIO(st) });
          u3.start({});
          st.locked = false;
          const p = u3.checkNow();
          const mid = await waitFor(() => { const x = u3.state(); return x.phase === 'downloading' && x.received > 0; });
          e3.fire(CFG_RECHECK_MS); await sleep(300);
          const partKept = fs.existsSync(appImageStaged(e3.target) + '.part');
          u3.stop(); await p;
          check('UP-busy-recheck-init-waits-for-a-running-download', mid && partKept && u3.state().phase === 'idle', `${mid} ${partKept} ${u3.state().phase}`);
          e3.cleanup();
        }
        // (3f) A lock that begins while a staged file is hashed: the phase is idle, not stuck on checking; the file stays.
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          e3.writeUpdates({ check: true, auto: true });
          await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
          const st = { locked: false };
          const u1 = e3.make({ readIO: lockIO(st) });
          await u1.checkNow(); u1.stop(); // a staged 0.3.0 and its record
          const u3 = e3.make({ readIO: lockIO(st), fs: { ...nodeUpdaterFs, hashFile: async (f: string) => { st.locked = true; return nodeUpdaterFs.hashFile(f); } } });
          u3.start({});
          const r = await u3.checkNow();
          check('UP-busy-lock-during-hash-ends-idle', r.phase === 'idle' && u3.state().phase === 'idle' && fs.existsSync(appImageStaged(e3.target)), JSON.stringify(r));
          u3.stop(); e3.cleanup();
        }
        // (4) Quit: one more try writes the waiting switch.
        {
          const e3 = mkEnv(srv, { version: '0.2.0' });
          e3.writeUpdates({ auto: true, theme: 'kept' });
          const st = { locked: true };
          const u3 = e3.make({ readIO: lockIO(st) });
          u3.setAuto(false);
          const still = e3.updatesJson().auto === true;
          st.locked = false;
          u3.flushWaiting();
          check('UP-busy-quit-writes-waiting', still && e3.updatesJson().auto === false && e3.updatesJson().theme === 'kept', JSON.stringify(e3.updatesJson()));
          u3.stop(); e3.cleanup();
        }
      }
      // Once per version across starts too (updates.json `notified`).
      await e.make().checkNow();
      check('UP-manual-notice-once-across-starts', e.notices.length === 1);
      // Switched on: the download follows; switched off while ready: nothing installs and nothing stays staged.
      u.setAuto(true);
      const s3 = await u.checkNow();
      check('UP-set-auto-on', u.auto() && s3.phase === 'ready', JSON.stringify(s3));
      u.setAuto(false);
      check('UP-set-auto-off-drops-staged', u.state().phase === 'available' && !fs.existsSync(appImageStaged(e.target)) && u.installOnQuit() === false && e.updatesJson().auto === false);
      e.cleanup();
    }
  });
}

// ======================================================================================================================================
// "Download now" with "Update automatically" off. The release the updater holds takes the automatic path once (a
// fresh check, the download, its verification and staging); everything that path refuses is refused here too, and the file installs at quit.
async function downloadNowChecks(srv: Server): Promise<void> {
  const V3 = payload('0.3.0'), V4 = payload('0.4.0'), V25 = payload('0.2.5');
  const run = async (name: string, f: () => Promise<void>) => { try { await f(); } catch (e) { check(name, false, `threw ${String((e as Error)?.stack ?? e)}`); } };
  const J = JSON.stringify;
  const dirNames = (e: Env): string => fs.readdirSync(path.dirname(e.target)).sort().join('|');
  const dl = (u: Updater): boolean => { const s = u.state(); return s.phase === 'downloading' && s.received > 0; };
  /** An updater with "Update automatically" off whose check found the server's release (`available`); the server's log is cleared after. */
  const availableOff = async (e: Env, over: Partial<UpdaterDeps> = {}): Promise<{ u: Updater; s0: UpdateState }> => {
    e.writeUpdates({ auto: false });
    const u = e.make(over);
    const s0 = await u.checkNow();
    await srv.clear();
    return { u, s0 };
  };

  await run('UP-dn-ready', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    const { u, s0 } = await availableOff(e);
    const from = e.states.length;
    const s = await u.downloadNow();
    const log = await srv.log();
    const staged = appImageStaged(e.target);
    const phases = [...new Set(e.states.slice(from).map(phaseOf))];
    check('UP-dn-ready', s0.phase === 'available' && s.phase === 'ready' && s.version === '0.3.0' && u.state().phase === 'ready' && manifestGets(log).length === 1 && downloads(log).length === 1
      && fs.readFileSync(staged).equals(V3) && (WIN || (fs.statSync(staged).mode & 0o777) === 0o755) && J(e.updatesJson().staged) === J({ version: '0.3.0', sha256: sha(V3), size: V3.length })
      && e.updatesJson().auto === false && !u.auto() && J(phases) === J(['checking', 'available', 'downloading', 'ready']), `${J(s0)} ${J(s)} ${phases.join()} ${J(log.map(r => r.path))}`);
    // Auto off: the found release's notice points at Settings > Updates (not Discord); the ready notice follows the download. One each.
    check('UP-dn-notices', J(e.notices) === J([UPDATE_AVAILABLE('0.3.0'), UPDATE_READY('0.3.0')]) && J(e.updatesJson().notified) === J({ manual: '0.3.0', ready: '0.3.0' }), J(e.notices));
    // The file is Download now's: Restart now and the quit install it with auto off (the swap and the relaunch, as with auto on).
    const restart = await u.restartNow();
    const installed = u.installOnQuit();
    check('UP-dn-installs-auto-off', restart && installed && fs.readFileSync(e.target).equals(V3) && fs.readFileSync(appImagePrevious(e.target)).equals(OLD) && e.updatesJson().installing === '0.3.0'
      && e.spawns.length === 1 && e.spawns[0].file === '/bin/sh', `restart=${restart} installed=${installed} spawns=${e.spawns.length}`);
    e.cleanup();
  });

  await run('UP-dn-auto-file-not-chosen', async () => {
    // Control: a file the automatic path staged is not Download now's. With auto off in updates.json (no switch ran), it neither restarts nor installs.
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    const u = e.make();
    const s = await u.checkNow();
    e.writeUpdates({ ...e.updatesJson(), auto: false });
    const restart = await u.restartNow();
    check('UP-dn-auto-file-not-chosen', s.phase === 'ready' && !restart && u.installOnQuit() === false && fs.readFileSync(e.target).equals(OLD), J(s));
    e.cleanup();
  });

  await run('UP-dn-nsis', async () => {
    // Windows: staged as the installer under <state>/updates and started at quit with auto off.
    const e = mkEnv(srv, { version: '0.2.0', kind: 'nsis' });
    await srv.control(release(srv, '0.3.0', V3));
    const { u } = await availableOff(e);
    const s = await u.downloadNow();
    const file = path.join(updatesDir(e.userData), installerName('EVE-Cyno', '0.3.0'));
    const ok = u.installOnQuit();
    check('UP-dn-nsis', s.phase === 'ready' && fs.readFileSync(file).equals(V3) && ok && J(e.spawns[0]) === J({ file, args: ['/S', '--updated'], opts: { detached: true, stdio: 'ignore' } }), `${J(s)} ${ok} ${J(e.spawns.map(x => x.args))}`);
    e.cleanup();
  });

  await run('UP-dn-download-failures', async () => {
    // A download that does not match the signed manifest ends in the automatic path's error (UP-download-failures), and nothing is staged.
    const cases: [string, string, string][] = [['UP-dn-hash-mismatch', 'wrong', 'hash_mismatch'], ['UP-dn-grows-past-size', 'grow', 'hash_mismatch'], ['UP-dn-partial-cleanup', 'truncate', 'offline']];
    for (const [name, mode, want] of cases) {
      await srv.control(release(srv, '0.3.0', V3, { mode }));
      const ea = mkEnv(srv, { version: '0.2.0' });
      const sa = await ea.make().checkNow(); // the automatic path, for the error it ends in
      const e = mkEnv(srv, { version: '0.2.0' });
      const { u, s0 } = await availableOff(e);
      const s = await u.downloadNow();
      const log = await srv.log();
      check(name, s0.phase === 'available' && s.phase === 'error' && sa.phase === 'error' && s.reason === sa.reason && s.reason === want && downloads(log).length === 1 && dirNames(e) === 'EVE-Cyno.AppImage'
        && !('staged' in e.updatesJson()) && u.installOnQuit() === false && fs.readFileSync(e.target).equals(OLD), `${J(sa)} ${J(s)} ${dirNames(e)}`);
      ea.cleanup(); e.cleanup();
    }
  });

  await run('UP-dn-fresh-check', async () => {
    // Download now checks again: a release the server now signs wrong, lists too large, turns back or does not serve is refused as a check
    // refuses it, before any download.
    const r3 = release(srv, '0.3.0', V3);
    const cases: [string, Scn, string][] = [
      ['UP-dn-verify-failed', { ...r3, tamper: true }, 'verify_failed'],
      ['UP-dn-index-key-refused', { ...r3, sign: 'index' }, 'verify_failed'],
      ['UP-dn-too-large', release(srv, '0.3.0', V3, { files: { 'linux-x64': { url: srv.base + '/desktop/0.3.0/EVE-Cyno.AppImage', sha256: sha(V3), size: 2 * 1024 ** 3 } } }), 'too_large'],
      ['UP-dn-rollback', release(srv, '0.2.5', V25), 'rollback'],
      ['UP-dn-unavailable', { ...r3, manifestStatus: 404 }, 'unavailable'],
    ];
    for (const [name, scn, want] of cases) {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(r3);
      const { u, s0 } = await availableOff(e);
      await srv.control(scn); await srv.clear();
      const s = await u.downloadNow();
      const log = await srv.log();
      check(name, s0.phase === 'available' && s.phase === 'error' && s.reason === want && manifestGets(log).length === 1 && downloads(log).length === 0 && dirNames(e) === 'EVE-Cyno.AppImage'
        && !('staged' in e.updatesJson()) && u.installOnQuit() === false, J(s));
      e.cleanup();
    }
  });

  await run('UP-dn-version-held', async () => {
    // The version is the one the updater holds: when the fresh signed manifest names another release, that one is shown, never downloaded.
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    const { u, s0 } = await availableOff(e);
    await srv.control(release(srv, '0.4.0', V4)); await srv.clear();
    const s = await u.downloadNow();
    const log = await srv.log();
    check('UP-dn-version-held', s0.phase === 'available' && s0.version === '0.3.0' && s.phase === 'available' && s.version === '0.4.0' && manifestGets(log).length === 1 && downloads(log).length === 0
      && dirNames(e) === 'EVE-Cyno.AppImage' && u.installOnQuit() === false, J(s));
    // The next press is for the release shown now.
    await srv.clear();
    const s2 = await u.downloadNow();
    check('UP-dn-version-held-next', s2.phase === 'ready' && s2.version === '0.4.0' && downloads(await srv.log()).length === 1 && fs.readFileSync(appImageStaged(e.target)).equals(V4), J(s2));
    e.cleanup();
  });

  await run('UP-dn-refused', async () => {
    // Outside `available`, with "Check for updates" off, or after stop(): nothing is asked and nothing changes.
    await srv.control(release(srv, '0.3.0', V3));
    const bad: string[] = [];
    const seen: string[] = [];
    const none = async (name: string, u: Updater, want: string): Promise<void> => {
      await srv.clear();
      const before = J(u.state());
      const s = await u.downloadNow();
      await sleep(50);
      const asked = (await srv.log()).length;
      seen.push(`${name}=${phaseOf(s)}`);
      if (asked !== 0 || phaseOf(s) !== want || J(u.state()) !== before) bad.push(`${name}: ${phaseOf(s)} asked=${asked}`);
    };
    { const e = mkEnv(srv, { version: '0.2.0' }); e.writeUpdates({ auto: false }); await none('idle', e.make(), 'idle'); e.cleanup(); }
    { const e = mkEnv(srv, { version: '0.3.0' }); e.writeUpdates({ auto: false }); const u = e.make(); await u.checkNow(); await none('current', u, 'current'); e.cleanup(); }
    { const e = mkEnv(srv, { version: '0.2.0', kind: 'portable' }); e.writeUpdates({ auto: false }); const u = e.make(); await u.checkNow(); await none('manual', u, 'manual:portable'); e.cleanup(); }
    { const e = mkEnv(srv, { version: '0.2.0' }); e.writeUpdates({ auto: false }); const u = e.make({ manifestUrl: 'http://127.0.0.1:1/desktop/stable/latest.json' }); await u.checkNow(); await none('error', u, 'error:offline'); e.cleanup(); }
    { const e = mkEnv(srv, { version: '0.2.0' }); const u = e.make(); await u.checkNow(); await none('ready', u, 'ready'); e.cleanup(); }
    { const e = mkEnv(srv, { version: '0.2.0' }); const { u } = await availableOff(e); u.setCheck(false); await none('check-off', u, 'available'); e.cleanup(); }
    { const e = mkEnv(srv, { version: '0.2.0' }); const { u } = await availableOff(e); u.stop(); await none('stopped', u, 'available'); e.cleanup(); }
    check('UP-dn-refused', bad.length === 0 && seen.length === 7, `${bad.join(' | ')} [${seen.join(' ')}]`);
  });

  await run('UP-dn-one-download', async () => {
    // Presses while it runs, a Check now and the schedule's check share the one run: one manifest fetch, one download, every answer the end state.
    const e = mkEnv(srv, { version: '0.2.0' });
    const big = payload('dn-one', 1024 * 1024);
    await srv.control(release(srv, '0.3.0', big, { mode: 'slow' }));
    const { u } = await availableOff(e);
    u.start({ cynodUp: () => true });
    const p1 = u.downloadNow(), p2 = u.downloadNow(), p3 = u.checkNow();
    const mid = await waitFor(() => dl(u));
    const p4 = u.downloadNow();
    const fired = e.fire(CHECK_DELAY_MS); // the schedule's first check (and the clean start) come meanwhile
    const all = await Promise.all([p1, p2, p3, p4]);
    await sleep(100);
    const log = await srv.log();
    check('UP-dn-one-download', mid && fired >= 1 && all.every(s => s.phase === 'ready' && s.version === '0.3.0') && manifestGets(log).length === 1 && downloads(log).length === 1
      && fs.readFileSync(appImageStaged(e.target)).equals(big), `${all.map(phaseOf).join()} fired=${fired} manifests=${manifestGets(log).length} downloads=${downloads(log).length}`);
    u.stop();
    e.cleanup();
  });

  await run('UP-dn-auto-on-midway', async () => {
    // "Update automatically" switched on while Download now downloads: nothing new starts (one download), and the file installs.
    const e = mkEnv(srv, { version: '0.2.0' });
    const big = payload('dn-auto-on', 1024 * 1024);
    await srv.control(release(srv, '0.3.0', big, { mode: 'slow' }));
    const { u } = await availableOff(e);
    u.start({ cynodUp: () => true });
    const p = u.downloadNow();
    const mid = await waitFor(() => dl(u));
    u.setAuto(true);
    const s = await p;
    await sleep(100);
    const log = await srv.log();
    check('UP-dn-auto-on-midway', mid && s.phase === 'ready' && u.auto() && manifestGets(log).length === 1 && downloads(log).length === 1 && u.installOnQuit() === true && fs.readFileSync(e.target).equals(big),
      `${J(s)} manifests=${manifestGets(log).length} downloads=${downloads(log).length}`);
    u.stop();
    e.cleanup();
  });

  await run('UP-dn-auto-off-midway', async () => {
    // Switched on and off again while Download now downloads: the download ends as an automatic one does (nothing staged, `available` again).
    const e = mkEnv(srv, { version: '0.2.0' });
    const big = payload('dn-auto-off', 1024 * 1024);
    await srv.control(release(srv, '0.3.0', big, { mode: 'slow' }));
    const { u } = await availableOff(e);
    const p = u.downloadNow();
    const mid = await waitFor(() => dl(u));
    u.setAuto(true); u.setAuto(false);
    const s = await p;
    await sleep(50);
    check('UP-dn-auto-off-midway', mid && s.phase === 'available' && s.version === '0.3.0' && u.state().phase === 'available' && dirNames(e) === 'EVE-Cyno.AppImage' && !('staged' in e.updatesJson())
      && u.installOnQuit() === false, `${J(s)} ${dirNames(e)}`);
    // Off when it already is off changes nothing: the next Download now goes on to ready.
    await srv.clear();
    const p2 = u.downloadNow();
    const mid2 = await waitFor(() => dl(u));
    u.setAuto(false);
    const s2 = await p2;
    check('UP-dn-auto-off-again-keeps', mid2 && s2.phase === 'ready' && downloads(await srv.log()).length === 1 && u.installOnQuit() === true, J(s2));
    e.cleanup();
  });

  await run('UP-dn-auto-off-before-download', async () => {
    // Switched on and off while Download now's check is still out: that check ends as auto off (shown, not downloaded).
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    let open: () => void = () => {};
    let hold: Promise<void> | null = null;
    const fetch: typeof fetchBounded = async (url, o) => { if (hold) await hold; return fetchBounded(url, o); };
    const { u } = await availableOff(e, { fetch });
    hold = new Promise<void>(r => { open = r; });
    const p = u.downloadNow();
    const checking = u.state().phase === 'checking';
    u.setAuto(true); u.setAuto(false);
    hold = null; open();
    const s = await p;
    await sleep(50);
    check('UP-dn-auto-off-before-download', checking && s.phase === 'available' && downloads(await srv.log()).length === 0 && dirNames(e) === 'EVE-Cyno.AppImage', J(s));
    e.cleanup();
  });

  await run('UP-dn-recheck', async () => {
    // A later check keeps Download now's ready file without fetching it again; a file that changed on disk goes, and the release is
    // `available` again, not downloaded again unasked.
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    const { u } = await availableOff(e);
    const s1 = await u.downloadNow();
    await srv.clear();
    const s2 = await u.checkNow();
    const l2 = await srv.log();
    check('UP-dn-recheck-keeps', s1.phase === 'ready' && s2.phase === 'ready' && manifestGets(l2).length === 1 && downloads(l2).length === 0 && fs.existsSync(appImageStaged(e.target)), J(s2));
    const f = appImageStaged(e.target);
    const bent = Buffer.from(V3); bent[bent.length - 1] ^= 1;
    fs.writeFileSync(f, bent);
    const x = new Date(Date.now() + 5000); fs.utimesSync(f, x, x);
    await srv.clear();
    const s3 = await u.checkNow();
    const l3 = await srv.log();
    check('UP-dn-recheck-changed', s3.phase === 'available' && s3.version === '0.3.0' && downloads(l3).length === 0 && !fs.existsSync(f) && !('staged' in e.updatesJson()) && u.installOnQuit() === false,
      `${J(s3)} downloads=${downloads(l3).length}`);
    e.cleanup();
  });

  await run('HU-updates-download-now', async () => {
    // updates.downloadNow: the main window only, a user gesture only; the version or URL a page names is never read; the answer is the view at the end.
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3));
    const { u } = await availableOff(e);
    const h = hostRig(u);
    const pop = h.code(await h.call(2, 'updates.downloadNow', {}, true));
    const ng = h.code(await h.call(1, 'updates.downloadNow', {}, false));
    const quiet = (await srv.log()).length === 0 && u.state().phase === 'available';
    const r = await h.call(1, 'updates.downloadNow', { version: '9.9.9', url: `${srv.base}/desktop/9.9.9/x` }, true);
    const st = r.ok ? (r.result as { state: UpdateState }).state : null;
    const log = await srv.log();
    check('HU-updates-download-now', pop === 'not_permitted' && ng === 'not_permitted' && quiet && st?.phase === 'ready' && st.version === '0.3.0' && r.ok && (r.result as { auto: boolean }).auto === false
      && downloads(log).length === 1 && downloads(log)[0].path === '/desktop/0.3.0/EVE-Cyno.AppImage' && h.quits() === 0, `${pop} ${ng} ${J(r)}`);
    // Outside `available` it answers the view as it is: no error, no request.
    await srv.clear();
    const again = await h.call(1, 'updates.downloadNow', {}, true);
    check('HU-updates-download-now-other-state', again.ok && (again.result as { state: UpdateState }).state.phase === 'ready' && (await srv.log()).length === 0, J(again));
    e.cleanup();
  });
}

// ======================================================================================================================================
// The "Check for updates" switch, info() for the Updates page, Restart now and its relaunch.
async function updatesPageChecks(srv: Server): Promise<void> {
  const V3 = payload('0.3.0');
  const run = async (name: string, f: () => Promise<void>) => { try { await f(); } catch (e) { check(name, false, `threw ${String((e as Error)?.stack ?? e)}`); } };
  const J = JSON.stringify;
  const closedEvent = (log: Req[]) => log.some(r => (r as unknown as { event?: string }).event === 'closed');
  // The relaunch gives up after 10 s: that run takes 10 s, so it runs beside the others.
  const givesUp = WIN ? Promise.resolve() : run('UP-relaunch-gives-up', relaunchGivesUp);

  await run('UP-set-check-off', async () => {
    // Off while the scheduled check waits for a stalled manifest: the request ends at once (its socket closes), no timer stays, nothing is
    // asked again (the schedule, Check now), the state goes back to idle without an error, and updates.json keeps `check: false`.
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control({ ...release(srv, '0.3.0', V3), manifestStall: true }); await srv.clear();
    const u = e.make();
    u.start({ cynodUp: () => true });
    e.fire(CHECK_DELAY_MS); // the clean start and the first check (both 60 s after start)
    let asked = false;
    for (let i = 0; i < 200 && !asked; i++) { asked = manifestGets(await srv.log()).length === 1; if (!asked) await sleep(20); }
    const t0 = Date.now();
    u.setCheck(false);
    let closed = false;
    for (let i = 0; i < 150 && !closed; i++) { closed = closedEvent(await srv.log()); if (!closed) await sleep(20); }
    const ms = Date.now() - t0;
    await sleep(100); // the aborted check settles: its end must not schedule the next one
    const live = e.timers.filter(t => t.live).length;
    await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
    e.fire(CHECK_DELAY_MS); e.fire(CHECK_EVERY_MS);
    const s = await u.checkNow();
    await sleep(100);
    const after = await srv.log();
    check('UP-set-check-off', asked && closed && ms < 3000 && live === 0 && after.length === 0 && s.phase === 'idle' && u.state().phase === 'idle'
      && e.updatesJson().check === false && u.info().check === false && !e.states.some(x => x.phase === 'error'),
      `asked=${asked} closed=${closed} ${ms} ms live=${live} after=${after.length} ${J(s)} states=${e.states.map(phaseOf).join()} ${J(e.updatesJson())}`);
    u.stop();
    // A new start reads it: only the clean start is scheduled, nothing is asked, and info() says so.
    const u2 = e.make();
    u2.start({ cynodUp: () => true });
    const liveAtStart = e.timers.filter(t => t.live).length;
    await srv.clear();
    e.fire(CHECK_DELAY_MS); e.fire(CHECK_EVERY_MS);
    await sleep(50);
    const asked2 = (await srv.log()).length;
    check('UP-set-check-off-kept', u2.info().check === false && liveAtStart === 1 && asked2 === 0, `live=${liveAtStart} asked=${asked2}`);
    u2.stop();
    e.cleanup();
  });

  await run('UP-set-check-off-scheduled', async () => {
    // Off between checks: the pending 6 h timer goes, and firing every timer asks nothing.
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ auto: false });
    await srv.control(release(srv, '0.3.0', V3));
    const u = e.make();
    u.start({ cynodUp: () => true });
    e.fire(CHECK_DELAY_MS);
    const pending = await waitFor(() => e.timers.some(t => t.live && t.ms === CHECK_EVERY_MS));
    u.setCheck(false);
    const live = e.timers.filter(t => t.live).length;
    await srv.clear();
    e.fire(CHECK_EVERY_MS); e.fire(CHECK_DELAY_MS);
    await sleep(100);
    const asked = (await srv.log()).length;
    check('UP-set-check-off-scheduled', pending && live === 0 && asked === 0 && u.state().phase === 'available', `pending=${pending} live=${live} asked=${asked} ${J(u.state())}`);
    u.stop();
    e.cleanup();
  });

  await run('UP-set-check-off-download', async () => {
    // Off during a download: the transfer ends at once, its `.part` goes, nothing is staged and the state is idle.
    const e = mkEnv(srv, { version: '0.2.0' });
    const big = payload('check-off', 1024 * 1024);
    await srv.control(release(srv, '0.3.0', big, { mode: 'stall' }));
    const u = e.make();
    const p = u.checkNow();
    const mid = await waitFor(() => { const s = u.state(); return s.phase === 'downloading' && s.received > 0; });
    const t0 = Date.now();
    u.setCheck(false);
    const s = await p;
    const ms = Date.now() - t0;
    await sleep(50);
    check('UP-set-check-off-download', mid && ms < 3000 && s.phase === 'idle' && u.state().phase === 'idle' && fs.readdirSync(path.dirname(e.target)).join() === 'EVE-Cyno.AppImage'
      && !('staged' in e.updatesJson()) && u.installOnQuit() === false, `${mid} ${ms} ms ${J(s)} ${fs.readdirSync(path.dirname(e.target)).join('|')}`);
    e.cleanup();
  });

  await run('UP-set-check-toggle', async () => {
    // Off and at once on again while a check hangs: the old check ends (its socket closes) and changes nothing, one new check runs now,
    // and one 6 h timer follows (the old check's end schedules nothing).
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ auto: false });
    await srv.control({ ...release(srv, '0.3.0', V3), manifestStall: true }); await srv.clear();
    const u = e.make();
    u.start({ cynodUp: () => true });
    e.fire(CHECK_DELAY_MS);
    let asked = false;
    for (let i = 0; i < 200 && !asked; i++) { asked = manifestGets(await srv.log()).length === 1; if (!asked) await sleep(20); }
    await srv.control(release(srv, '0.3.0', V3));
    u.setCheck(false);
    u.setCheck(true);
    const done = await waitFor(() => u.state().phase === 'available');
    await sleep(100);
    const log = await srv.log();
    const every = e.timers.filter(t => t.live && t.ms === CHECK_EVERY_MS).length, all = e.timers.filter(t => t.live).length;
    check('UP-set-check-toggle', asked && done && closedEvent(log) && manifestGets(log).length === 2 && every === 1 && all === 1 && !e.states.some(x => x.phase === 'error'),
      `asked=${asked} done=${done} gets=${manifestGets(log).length} every=${every} all=${all} ${e.states.map(phaseOf).join()}`);
    u.stop();
    e.cleanup();
  });

  await run('UP-set-check-off-auto-on', async () => {
    // With checks off, "Update automatically" switched on asks nothing either (off stops every app check).
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ auto: false });
    await srv.control(release(srv, '0.3.0', V3));
    const u = e.make();
    u.start({});
    const s = await u.checkNow();
    u.setCheck(false);
    await srv.clear();
    u.setAuto(true);
    await sleep(100);
    const asked = (await srv.log()).length;
    check('UP-set-check-off-auto-on', s.phase === 'available' && asked === 0 && u.state().phase === 'available' && u.auto(), `${J(s)} asked=${asked} ${J(u.state())}`);
    u.stop();
    e.cleanup();
  });

  await run('UP-on-check', async () => {
    // Every setCheck reaches the onCheck listeners (market/wire.ts UpdateCheckSwitch) with its value, once the updater acted
    // on it (off: the check in flight already ended); a listener that throws breaks nothing (on still checks); unsubscribed, none.
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control({ ...release(srv, '0.3.0', V3), manifestStall: true }); await srv.clear();
    const u = e.make();
    u.start({ cynodUp: () => true });
    e.fire(CHECK_DELAY_MS);
    let asked = false;
    for (let i = 0; i < 200 && !asked; i++) { asked = manifestGets(await srv.log()).length === 1; if (!asked) await sleep(20); }
    const heard: [boolean, string][] = [];
    u.onCheck(() => { throw new Error('a listener that throws'); });
    const unsub = u.onCheck(on => { heard.push([on, u.state().phase]); });
    u.setCheck(false);
    u.setCheck(false);
    u.setCheck(true);
    let again = false; // the check "on" started (after the ended one settled)
    for (let i = 0; i < 200 && !again; i++) { again = manifestGets(await srv.log()).length === 2; if (!again) await sleep(20); }
    unsub();
    u.setCheck(false);
    check('UP-on-check', asked && again && J(heard) === J([[false, 'idle'], [false, 'idle'], [true, heard[2]?.[1] ?? '']]) && e.updatesJson().check === false && u.info().check === false,
      `asked=${asked} again=${again} heard=${J(heard)} ${J(e.updatesJson())}`);
    u.stop();
    e.cleanup();
  });

  await run('UP-set-check-on', async () => {
    // From off: one check at once (no timer in between), then the 6 h schedule; a second "on" asks nothing more.
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ check: false, auto: false });
    await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
    const u = e.make();
    u.start({ cynodUp: () => true });
    e.fire(CLEAN_START_MS); // the clean start only: with checks off nothing else was scheduled
    const before = e.timers.filter(t => t.live).length;
    u.setCheck(true);
    const atOnce = u.state().phase === 'checking';
    const done = await waitFor(() => u.state().phase === 'available');
    await sleep(50);
    const l1 = await srv.log();
    const every = e.timers.filter(t => t.live && t.ms === CHECK_EVERY_MS).length, other = e.timers.filter(t => t.live && t.ms !== CHECK_EVERY_MS).length;
    u.setCheck(true);
    await sleep(50);
    const again = (await srv.log()).length - l1.length;
    await srv.clear();
    e.fire(CHECK_EVERY_MS);
    const next = await waitFor(() => e.timers.filter(t => t.live && t.ms === CHECK_EVERY_MS).length === 1);
    const l2 = await srv.log();
    check('UP-set-check-on', before === 0 && atOnce && done && manifestGets(l1).length === 1 && every === 1 && other === 0 && again === 0 && next && manifestGets(l2).length === 1
      && e.updatesJson().check === true && u.info().check === true,
      `before=${before} atOnce=${atOnce} done=${done} gets=${manifestGets(l1).length} every=${every} other=${other} again=${again} next=${next} ${manifestGets(l2).length} ${J(e.updatesJson())}`);
    u.stop();
    e.cleanup();
  });

  await run('UP-info-latest', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    const u = e.make();
    const i0 = u.info();
    await srv.control({ ...release(srv, '0.3.0', V3), sign: 'index' }); // not verified: nothing counts as seen
    const s1 = await u.checkNow();
    const i1 = u.info();
    e.writeUpdates({ ...e.updatesJson(), auto: false });
    await srv.control(release(srv, '0.3.0', V3, { released: '2026-10-21T08:30:00Z' }));
    await u.checkNow();
    const i2 = u.info();
    check('UP-info-latest', J(i0) === J({ version: '0.2.0', kind: 'appimage', auto: true, check: true, latest: null }) && s1.phase === 'error' && i1.latest === null
      && J(i2) === J({ version: '0.2.0', kind: 'appimage', auto: false, check: true, latest: { version: '0.3.0', released: '2026-10-21T08:30:00Z' } }) && J(i2.latest) === J(e.updatesJson().seen),
      `${J(i0)} ${J(i1)} ${J(i2)}`);
    // Up to date: the latest release is the running one; the kind is the install's.
    const c = mkEnv(srv, { kind: 'portable', version: '0.2.0' });
    await srv.control(release(srv, '0.2.0', V3));
    const cu = c.make(), cs = await cu.checkNow();
    check('UP-info-latest-current', cs.phase === 'current' && J(cu.info()) === J({ version: '0.2.0', kind: 'portable', auto: true, check: true, latest: { version: '0.2.0', released: '2026-10-20T12:00:00Z' } }), J(cu.info()));
    e.cleanup(); c.cleanup();
  });

  await run('UP-m1-rollback', async () => {
    // 0.3.0 was seen, 0.2.0 runs, and the mirror now serves a verified 0.2.0 (or older): rollback, never "Up to date".
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ seen: { version: '0.3.0', released: '2026-10-20T12:00:00Z' } });
    await srv.control(release(srv, '0.2.0', V3)); await srv.clear();
    const u = e.make();
    const s1 = await u.checkNow();
    await srv.control(release(srv, '0.1.9', V3));
    const s2 = await u.checkNow();
    check('UP-m1-rollback', s1.phase === 'error' && s1.reason === 'rollback' && s2.phase === 'error' && s2.reason === 'rollback' && e.notices.length === 0
      && downloads(await srv.log()).length === 0 && J(e.updatesJson().seen) === J({ version: '0.3.0', released: '2026-10-20T12:00:00Z' }), `${J(s1)} ${J(s2)}`);
    // The release that was seen, once it runs, is current (not a rollback of itself).
    const e2 = mkEnv(srv, { version: '0.3.0' });
    e2.writeUpdates({ seen: { version: '0.3.0', released: '2026-10-20T12:00:00Z' } });
    await srv.control(release(srv, '0.3.0', V3));
    const s3 = await e2.make().checkNow();
    check('UP-m1-seen-running-current', s3.phase === 'current', J(s3));
    e.cleanup(); e2.cleanup();
  });

  await run('UP-checknow-joins', async () => {
    // The install of 0.2.0 failed, so the scheduled check does not try it again; Check now while that check runs is
    // followed by one forced check, which does (two manifest requests in all). Two Check now meanwhile share that one.
    const e = mkEnv(srv, { version: '0.1.0' });
    e.writeUpdates({ installing: '0.2.0' });
    await srv.control(release(srv, '0.2.0', V3)); await srv.clear();
    let open: () => void = () => {};
    const gate = new Promise<void>(r => { open = r; });
    let calls = 0;
    const u = e.make({ fetch: (async (url: string, o: Parameters<typeof fetchBounded>[1]) => { if (calls++ === 0) await gate; return fetchBounded(url, o); }) as typeof fetchBounded });
    u.start({});
    e.fire(CHECK_DELAY_MS); // the scheduled check starts and waits at the gate
    const inFlight = await waitFor(() => u.state().phase === 'checking');
    const p1 = u.checkNow(), p2 = u.checkNow();
    open();
    const [a, b] = await Promise.all([p1, p2]);
    const log = await srv.log();
    check('UP-checknow-joins', inFlight && a.phase === 'ready' && J(a) === J(b) && manifestGets(log).length === 2 && downloads(log).length === 1
      && e.states.some(s => s.phase === 'error' && s.reason === 'install_failed' && s.checkedAt !== null) && !('installing' in e.updatesJson()),
      `${inFlight} ${J(a)} ${J(b)} gets=${manifestGets(log).length} downloads=${downloads(log).length} ${e.states.map(phaseOf).join()}`);
    u.stop();
    e.cleanup();
  });

  // A copy of process.env is a plain object: on Windows its PATH key is spelled Path, which process.env alone answers to either way.
  const pathOf = (env: NodeJS.ProcessEnv | undefined): string | undefined => env?.[Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'];
  await run('UP-restart-now', async () => {
    // True only when the install at quit will run; the host call then quits once (the stub stands for main.ts's quitApp).
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control({ ...release(srv, '0.3.0', V3), manifestStatus: 404 });
    const u = e.make();
    const h = hostRig(u);
    await u.checkNow();
    const r0 = await h.call(1, 'updates.restartNow', {}, true);
    const notReady = r0.ok && J(r0.result) === J({ restarting: false }) && h.quits() === 0;
    await srv.control(release(srv, '0.3.0', V3));
    const s = await u.checkNow();
    const r1 = await h.call(1, 'updates.restartNow', {}, true);
    const ready = s.phase === 'ready' && r1.ok && J(r1.result) === J({ restarting: true }) && h.quits() === 1;
    const ok = await withFakedSession(() => u.installOnQuit());
    check('UP-restart-now', notReady && ready && ok && fs.readFileSync(e.target).equals(V3) && e.spawns.length === 1, `${J(r0)} ${J(s)} ${J(r1)} quits=${h.quits()} ${ok} ${J(e.spawns)}`);
    // The relaunch spawn, exactly: the target is an argument, never part of the script. Its environment is this process's with the real session
    // type put back: main.ts reports x11 in its own, and the relaunched app would take that for the real one.
    const env0 = e.spawnEnvs[0];
    check('UP-relaunch-args', J(e.spawns[0]) === J({ file: '/bin/sh', args: ['-c', RELAUNCH_SH, 'sh', String(process.pid), e.target], opts: { detached: true, stdio: 'ignore' } })
      && RELAUNCH_SH.length > 0 && !RELAUNCH_SH.includes(e.target) && !RELAUNCH_SH.includes('APPIMAGE')
      && env0?.XDG_SESSION_TYPE === SESSION && pathOf(env0) === process.env.PATH && process.env.XDG_SESSION_TYPE !== FAKED, `${J(e.spawns[0])} session=${env0?.XDG_SESSION_TYPE}`);
    e.cleanup();
    {
      // A session that had no XDG_SESSION_TYPE: the relaunch gets none (not the faked x11).
      const x = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const xu = x.make({ sessionType: undefined });
      await xu.checkNow();
      const r = await xu.restartNow();
      const done = await withFakedSession(() => xu.installOnQuit());
      const env1 = x.spawnEnvs[0];
      check('UP-relaunch-session-unset', r && done && x.spawns[0]?.file === '/bin/sh' && env1 !== undefined && !Object.hasOwn(env1, 'XDG_SESSION_TYPE') && pathOf(env1) === process.env.PATH,
        `${r} ${done} has=${env1 ? Object.hasOwn(env1, 'XDG_SESSION_TYPE') : 'no env'}`);
      x.cleanup();
    }
    // False, and no quit, whenever no install would run: a session end, "Update automatically" off, a kind that does not install itself, and
    // a staged file that changed since it was verified (it goes, as the quit would drop it; the state says so).
    const no: string[] = [];
    {
      const x = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const xu = x.make();
      await xu.checkNow();
      xu.sessionEnding();
      if ((await xu.restartNow()) !== false) no.push('session end');
      x.cleanup();
    }
    {
      const x = mkEnv(srv, { version: '0.2.0' });
      const xu = x.make();
      await xu.checkNow();
      xu.setAuto(false);
      if ((await xu.restartNow()) !== false || xu.state().phase !== 'available') no.push('auto off');
      x.cleanup();
    }
    {
      // updates.json says auto off (set by hand while ready): the quit would skip the install, so Restart now is false.
      const x = mkEnv(srv, { version: '0.2.0' });
      const xu = x.make();
      await xu.checkNow();
      x.writeUpdates({ ...x.updatesJson(), auto: false });
      if (xu.state().phase !== 'ready' || (await xu.restartNow()) !== false) no.push('auto off by hand');
      x.cleanup();
    }
    {
      // A session end that lands while the touched staged file is hashed again.
      const x = mkEnv(srv, { version: '0.2.0' });
      let xu: Updater | null = null;
      xu = x.make({ fs: { ...nodeUpdaterFs, hashFile: async f => { const h = await nodeUpdaterFs.hashFile(f); xu!.sessionEnding(); return h; } } });
      await xu.checkNow();
      const t = new Date(Date.now() + 7000);
      fs.utimesSync(appImageStaged(x.target), t, t); // the same bytes: hashed once more, still ready
      if ((await xu.restartNow()) !== false || xu.state().phase !== 'ready') no.push('session end while hashing');
      x.cleanup();
    }
    {
      // "Update automatically" off and on again while it hashes: the staged file went meanwhile, so nothing is ready any more.
      const x = mkEnv(srv, { version: '0.2.0' });
      let xu: Updater | null = null, inRestart = false;
      xu = x.make({ fs: { ...nodeUpdaterFs, hashFile: async f => { const h = await nodeUpdaterFs.hashFile(f); if (inRestart) { xu!.setAuto(false); xu!.setAuto(true); } return h; } } });
      await xu.checkNow();
      const t = new Date(Date.now() + 7000);
      fs.utimesSync(appImageStaged(x.target), t, t);
      inRestart = true;
      if ((await xu.restartNow()) !== false || xu.state().phase === 'ready') no.push('ready file gone while hashing');
      x.cleanup();
    }
    {
      // A recheck that fails unexpectedly while it hashes (`error: disk`; the file stays staged): the quit would not install, so false.
      const x = mkEnv(srv, { version: '0.2.0' });
      let xu: Updater | null = null, inRestart = false, boom = false;
      xu = x.make({
        fetch: (async (url: string, o: Parameters<typeof fetchBounded>[1]) => { if (boom) throw Object.assign(new Error('x'), { code: 'EWEIRD' }); return fetchBounded(url, o); }) as typeof fetchBounded,
        fs: { ...nodeUpdaterFs, hashFile: async f => { const h = await nodeUpdaterFs.hashFile(f); if (inRestart) { inRestart = false; boom = true; await xu!.checkNow(); } return h; } },
      });
      await xu.checkNow();
      const t = new Date(Date.now() + 7000);
      fs.utimesSync(appImageStaged(x.target), t, t);
      inRestart = true;
      const r = await xu.restartNow();
      const st = xu.state();
      if (r !== false || st.phase !== 'error' || st.reason !== 'disk' || !fs.existsSync(appImageStaged(x.target))) no.push(`error while hashing ${r} ${J(st)}`);
      x.cleanup();
    }
    {
      const x = mkEnv(srv, { kind: 'dev', version: '0.2.0' });
      const xu = x.make();
      const xs = await xu.checkNow();
      if (xs.phase !== 'manual' || (await xu.restartNow()) !== false) no.push('dev');
      x.cleanup();
    }
    {
      const x = mkEnv(srv, { version: '0.2.0' });
      const xu = x.make();
      const xh = hostRig(xu);
      await xu.checkNow();
      fs.writeFileSync(appImageStaged(x.target), Buffer.concat([V3.subarray(1), Buffer.from('x')]));
      // Same size: only the time tells the file changed, and two writes can share one tick of the Windows clock.
      const t = new Date(Date.now() + 7000);
      fs.utimesSync(appImageStaged(x.target), t, t);
      const r = await xh.call(1, 'updates.restartNow', {}, true);
      const st = xu.state();
      if (!r.ok || J(r.result) !== J({ restarting: false }) || xh.quits() !== 0 || st.phase !== 'error' || st.reason !== 'hash_mismatch' || fs.existsSync(appImageStaged(x.target))
        || xu.installOnQuit() !== false || x.spawns.length !== 0 || !fs.readFileSync(x.target).equals(OLD)) no.push(`changed ${J(r)} ${J(st)}`);
      x.cleanup();
    }
    check('UP-restart-now-false', no.length === 0, no.join(' | '));
  });

  await run('UP-relaunch-after-cynod', async () => {
    // Named risk: the relaunch never starts while the quit still waits for the sidecar (it is spawned by the install, after cynod.exited),
    // and a quit whose wait runs out installs nothing and starts nothing.
    for (const timeout of [false, true]) {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make();
      await u.checkNow();
      const restarting = await u.restartNow();
      const c = Object.assign(new EventEmitter(), { running: true });
      const timers: (() => void)[] = [];
      let exited = -1;
      const q = quitInstall({ updater: () => u, cynod: () => c, exit: code => { exited = code; }, later: fn => { timers.push(fn); return () => {}; }, log: () => {} });
      q(0);
      const waiting = e.spawns.length === 0 && exited === -1;
      if (timeout) timers[0]?.(); else { c.running = false; c.emit('cynod.exited'); }
      const want = timeout ? 0 : 1;
      check(timeout ? 'UP-relaunch-not-after-timeout' : 'UP-relaunch-after-cynod', restarting && waiting && exited === 0 && e.spawns.length === want && (want === 0 || e.spawns[0].file === '/bin/sh')
        && fs.readFileSync(e.target).equals(timeout ? OLD : V3), `${restarting} ${waiting} exit=${exited} spawns=${e.spawns.length}`);
      e.cleanup();
    }
  });

  await run('UP-relaunch-waits', async () => {
    if (WIN) { console.log('INFO UP-relaunch-waits skipped on Windows (the relaunch is Linux only; Windows uses --force-run)'); return; }
    // The real updater path: Restart now, the install at quit, its spawn (checked to be the relaunch spawn, then pointed at a stand-in for this process
    // that exits 300 ms later) and the real /bin/sh. The target, at a path with a space, a `$` and a backtick, starts only once the stand-in
    // ended, and with its path unchanged.
    const e = mkEnv(srv, { version: '0.2.0', targetName: ODD_NAME });
    const script = targetScript(e.dir);
    await srv.control(release(srv, '0.3.0', script));
    let standIn: cp.ChildProcess | null = null;
    let spawnedAt = 0, exitedAt = 0;
    const seenArgs: string[][] = [];
    const u = e.make({
      spawn: (file, args, opts) => {
        seenArgs.push([file, ...args]);
        const a = [...args];
        a[3] = String(standIn!.pid);
        const p = cp.spawn(file, a, opts);
        relaunchKids.push(p);
        spawnedAt = Date.now();
        return p;
      },
    });
    const s = await u.checkNow();
    const restarting = await u.restartNow();
    standIn = cp.spawn('sleep', ['0.3'], { stdio: 'ignore' });
    standIn.once('exit', () => { exitedAt = Date.now(); });
    fs.writeFileSync(path.join(e.dir, 'standin.pid'), String(standIn.pid));
    const ok = await withFakedSession(() => u.installOnQuit());
    const got = await waitFor(() => readMarker(e.dir) !== null, 5000);
    const m = readMarker(e.dir) ?? [];
    const exact = J(seenArgs[0]) === J(['/bin/sh', '-c', RELAUNCH_SH, 'sh', String(process.pid), e.target]);
    check('UP-relaunch-waits', s.phase === 'ready' && restarting && ok && exact && got && m[0] === e.target && m[1] === 'gone' && m[2] === SESSION && exitedAt > spawnedAt && spawnedAt > 0
      && fs.readFileSync(e.target).equals(script), `ready=${s.phase} ${restarting} ${ok} exact=${exact} got=${got} marker=${J(m)} exit-spawn=${exitedAt - spawnedAt} ms`);
    e.cleanup();
  });

  await run('UP-session-env', async () => {
    // The environment of a process started in the user's session (the relaunch, the link opener).
    const src: NodeJS.ProcessEnv = { PATH: '/bin', XDG_SESSION_TYPE: FAKED, OTHER: 'kept' };
    const a = sessionEnv(src, 'wayland'), b = sessionEnv(src, undefined);
    check('UP-session-env', a.XDG_SESSION_TYPE === 'wayland' && a.PATH === '/bin' && a.OTHER === 'kept' && !Object.hasOwn(b, 'XDG_SESSION_TYPE') && b.OTHER === 'kept'
      && src.XDG_SESSION_TYPE === FAKED && a !== src && b !== src, `${J(a)} ${J(b)} ${J(src)}`);
  });

  await run('UP-relaunch-after-failed-install', async () => {
    // After Restart now, an install that does not happen at quit still starts the unchanged app again, so the user gets it
    // back (a failed swap: the next start shows install_failed). A session end starts nothing, and without Restart now nothing starts.
    const cases: string[] = [];
    const failRename: Partial<UpdaterFs> = { rename: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } };
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make({ fs: { ...nodeUpdaterFs, ...failRename } });
      await u.checkNow();
      const r = await u.restartNow();
      const ok = await withFakedSession(() => u.installOnQuit());
      const next = e.make(); next.start({});
      const st = next.state();
      if (!(r && !ok && e.spawns.length === 1 && J(e.spawns[0]) === J({ file: '/bin/sh', args: ['-c', RELAUNCH_SH, 'sh', String(process.pid), e.target], opts: { detached: true, stdio: 'ignore' } })
        && e.spawnEnvs[0]?.XDG_SESSION_TYPE === SESSION && fs.readFileSync(e.target).equals(OLD) && st.phase === 'error' && st.reason === 'install_failed')) cases.push(`swap failed: ${r} ${ok} spawns=${e.spawns.length} ${J(st)}`);
      next.stop(); e.cleanup();
    }
    {
      // The staged file changed between Restart now and the quit: nothing installs, the same app starts again.
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make();
      await u.checkNow();
      const r = await u.restartNow();
      fs.writeFileSync(appImageStaged(e.target), Buffer.concat([V3.subarray(1), Buffer.from('x')]));
      const ok = u.installOnQuit();
      if (!(r && !ok && e.spawns.length === 1 && e.spawns[0].file === '/bin/sh' && fs.readFileSync(e.target).equals(OLD))) cases.push(`changed: ${r} ${ok} spawns=${e.spawns.length}`);
      e.cleanup();
    }
    if (!WIN && process.getuid?.() !== 0) {
      // updates.json cannot be written at quit (`installing` is not recorded): nothing installs, the same app starts again.
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make();
      await u.checkNow();
      const r = await u.restartNow();
      fs.chmodSync(e.userData, 0o555);
      let ok = true;
      try { ok = u.installOnQuit(); } finally { fs.chmodSync(e.userData, 0o755); }
      if (!(r && !ok && e.spawns.length === 1 && e.spawns[0].file === '/bin/sh' && fs.readFileSync(e.target).equals(OLD))) cases.push(`state: ${r} ${ok} spawns=${e.spawns.length}`);
      e.cleanup();
    }
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      await srv.control(release(srv, '0.3.0', V3));
      const u = e.make({ fs: { ...nodeUpdaterFs, ...failRename } });
      await u.checkNow();
      const r = await u.restartNow();
      u.sessionEnding();
      const ok = u.installOnQuit();
      if (!(r && !ok && e.spawns.length === 0)) cases.push(`session end: ${r} ${ok} spawns=${e.spawns.length}`);
      const e2 = mkEnv(srv, { version: '0.2.0' });
      const u2 = e2.make({ fs: { ...nodeUpdaterFs, ...failRename } });
      await u2.checkNow();
      const ok2 = u2.installOnQuit();
      if (!(!ok2 && e2.spawns.length === 0)) cases.push(`no restart asked: ${ok2} spawns=${e2.spawns.length}`);
      e.cleanup(); e2.cleanup();
    }
    check('UP-relaunch-after-failed-install', cases.length === 0, cases.join(' | '));
  });

  await run('UP-set-check-on-pending', async () => {
    // "on" never leaves a second schedule beside one that is still pending. The switch is read from updates.json until it is
    // set in this run, so a file changed to check: false under a running app makes "on" a change while a check timer is still pending.
    const live = (e: Env, ms: number) => e.timers.filter(t => t.live && t.ms === ms).length;
    {
      const e = mkEnv(srv, { version: '0.2.0' });
      e.writeUpdates({ auto: false });
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      const u = e.make();
      u.start({ cynodUp: () => true });
      const before = live(e, CHECK_DELAY_MS); // the clean start and the first check (both 60 s)
      e.writeUpdates({ ...e.updatesJson(), check: false });
      u.setCheck(true);
      await waitFor(() => u.state().phase === 'available');
      await sleep(50);
      const at60 = live(e, CHECK_DELAY_MS), at6h = live(e, CHECK_EVERY_MS);
      await srv.clear();
      e.fire(CHECK_DELAY_MS); // the clean start only: the first-check timer went when "on" checked at once
      await sleep(100);
      const asked = manifestGets(await srv.log()).length;
      check('UP-set-check-on-pending', before === 2 && at60 === 1 && at6h === 1 && asked === 0, `before=${before} 60s=${at60} 6h=${at6h} asked=${asked}`);
      u.stop(); e.cleanup();
    }
    {
      // The same while the scheduled check is in flight: "on" joins it, and only one 6 h timer follows.
      const e = mkEnv(srv, { version: '0.2.0' });
      e.writeUpdates({ auto: false });
      await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
      let open: () => void = () => {};
      const gate = new Promise<void>(r => { open = r; });
      let calls = 0;
      const u = e.make({ fetch: (async (url: string, o: Parameters<typeof fetchBounded>[1]) => { if (calls++ === 0) await gate; return fetchBounded(url, o); }) as typeof fetchBounded });
      u.start({ cynodUp: () => true });
      e.fire(CHECK_DELAY_MS);
      const inFlight = await waitFor(() => u.state().phase === 'checking');
      e.writeUpdates({ ...e.updatesJson(), check: false });
      u.setCheck(true);
      open();
      await waitFor(() => u.state().phase === 'available');
      await sleep(100);
      const at6h = live(e, CHECK_EVERY_MS), gets = manifestGets(await srv.log()).length;
      check('UP-set-check-on-in-flight', inFlight && at6h === 1 && gets === 1, `${inFlight} 6h=${at6h} gets=${gets}`);
      u.stop(); e.cleanup();
    }
  });

  await run('HU-updates-gating', async () => {
    const e = mkEnv(srv, { version: '0.2.0' });
    await srv.control(release(srv, '0.3.0', V3)); await srv.clear();
    const u = e.make();
    const h = hostRig(u);
    const calls: [string, unknown][] = [['updates.app', {}], ['updates.checkNow', {}], ['updates.setAuto', { on: false }], ['updates.setCheck', { on: false }], ['updates.restartNow', {}], ['updates.downloadNow', {}]];
    const fromPopout: string[] = [];
    for (const [m, p] of calls) fromPopout.push(h.code(await h.call(2, m, p, true)));
    const popoutOk = fromPopout.every(c => c === 'not_permitted') && (await srv.log()).length === 0 && u.info().auto && u.info().check && h.quits() === 0;
    await u.checkNow();
    const ng = await h.call(1, 'updates.restartNow', {}, false);
    const noGesture = h.code(ng) === 'not_permitted' && h.quits() === 0;
    const bad: [string, unknown][] = [['updates.setAuto', { on: 'x' }], ['updates.setAuto', {}], ['updates.setAuto', null], ['updates.setAuto', [true]], ['updates.setCheck', { on: 'x' }], ['updates.setCheck', { on: 1 }]];
    const badCodes: string[] = [];
    for (const [m, p] of bad) badCodes.push(h.code(await h.call(1, m, p)));
    const badOk = badCodes.every(c => c === 'bad_params') && u.info().auto && u.info().check && u.state().phase === 'ready';
    const installed = u.installOnQuit(); // the refused Restart now marked nothing: the install runs, nothing is started
    check('HU-updates-gating', popoutOk && noGesture && badOk && installed && e.spawns.length === 0, `popout=${fromPopout.join()} ${h.code(ng)} bad=${badCodes.join()} spawns=${e.spawns.length}`);
    // No updater in this start (a --test= mode): `unavailable` from the main window, still `not_permitted` from a pop-out.
    const none = hostRig(null);
    const nm: string[] = [], np: string[] = [];
    for (const [m, p] of calls) { nm.push(none.code(await none.call(1, m, p, true))); np.push(none.code(await none.call(2, m, p, true))); }
    check('HU-updates-no-updater', nm.every(c => c === 'unavailable') && np.every(c => c === 'not_permitted') && none.quits() === 0, `${nm.join()} | ${np.join()}`);
    e.cleanup();
  });

  await run('HU-updates-view', async () => {
    // updates.app and updates.checkNow answer the view; every change (state, a switch) reaches the main window as updates.app.changed.
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ auto: false });
    await srv.control(release(srv, '0.3.0', V3, { released: '2026-10-22T10:00:00Z' })); await srv.clear();
    const u = e.make();
    const h = hostRig(u);
    const v0 = await h.call(1, 'updates.app');
    const v1 = await h.call(1, 'updates.checkNow');
    const r1 = v1.ok ? v1.result as { state: UpdateState } : null;
    const want1 = { version: '0.2.0', kind: 'appimage', auto: false, check: true, latest: { version: '0.3.0', released: '2026-10-22T10:00:00Z' }, state: r1?.state, channel: 'stable' };
    const changed = () => h.events.filter(x => x.event === 'updates.app.changed');
    const lastOf = () => changed()[changed().length - 1]?.data as Record<string, unknown> | undefined;
    const afterCheck = J(lastOf()) === J(v1.ok && v1.result);
    await h.call(1, 'updates.setCheck', { on: false });
    const offEv = lastOf();
    await h.call(1, 'updates.setAuto', { on: true }, true);
    const autoEv = lastOf();
    check('HU-updates-view', v0.ok && J(v0.result) === J({ version: '0.2.0', kind: 'appimage', auto: false, check: true, latest: null, state: { phase: 'idle' }, channel: 'stable' })
      && v1.ok && J(v1.result) === J(want1) && r1?.state.phase === 'available' && afterCheck && offEv?.check === false && autoEv?.auto === true && autoEv?.check === false
      && changed().length >= 4 && h.events.every(x => x.to === 'main'), `${J(v0)} ${J(v1)} events=${changed().length} ${J(offEv)} ${J(autoEv)}`);
    e.cleanup();
  });

  await run('HU-updates-gesture', async () => {
    // As market.setAutoPlugins: switching "Update automatically" or "Check for updates" ON needs the user's gesture (it
    // starts downloads or requests); switching either off needs none.
    const e = mkEnv(srv, { version: '0.2.0' });
    e.writeUpdates({ auto: false, check: false });
    const u = e.make();
    const h = hostRig(u);
    const noAuto = h.code(await h.call(1, 'updates.setAuto', { on: true }, false)), noCheck = h.code(await h.call(1, 'updates.setCheck', { on: true }, false));
    const stillOff = !u.info().auto && !u.info().check;
    const okAuto = (await h.call(1, 'updates.setAuto', { on: true }, true)).ok, okCheck = (await h.call(1, 'updates.setCheck', { on: true }, true)).ok;
    const on = u.info().auto && u.info().check;
    const offAuto = (await h.call(1, 'updates.setAuto', { on: false }, false)).ok, offCheck = (await h.call(1, 'updates.setCheck', { on: false }, false)).ok;
    check('HU-updates-gesture', noAuto === 'not_permitted' && noCheck === 'not_permitted' && stillOff && okAuto && okCheck && on && offAuto && offCheck && !u.info().auto && !u.info().check,
      J({ noAuto, noCheck, stillOff, okAuto, okCheck, on, offAuto, offCheck }));
    u.stop(); e.cleanup();
  });

  await givesUp;
}

/** UP-relaunch-gives-up: a process that still runs 10 s on (the relaunch's limit) does not hold the relaunch back: the target starts anyway. */
async function relaunchGivesUp(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-upd-'));
  tmpDirs.push(dir);
  const odd = path.join(dir, 'a $b `c`');
  fs.mkdirSync(odd);
  const target = path.join(odd, ODD_NAME);
  fs.writeFileSync(target, targetScript(dir), { mode: 0o755 });
  const standIn = cp.spawn('sleep', ['60'], { stdio: 'ignore' });
  relaunchKids.push(standIn);
  fs.writeFileSync(path.join(dir, 'standin.pid'), String(standIn.pid));
  const t0 = Date.now();
  const sh = cp.spawn('/bin/sh', ['-c', RELAUNCH_SH, 'sh', String(standIn.pid), target], { detached: true, stdio: 'ignore' });
  relaunchKids.push(sh);
  const early = await waitFor(() => readMarker(dir) !== null, 9000);
  const got = await waitFor(() => readMarker(dir) !== null, 6000);
  const ms = Date.now() - t0;
  const m = readMarker(dir) ?? [];
  check('UP-relaunch-gives-up', !early && got && ms >= 9500 && ms < 14000 && m[0] === target && m[1] === 'alive' && isAlive(standIn.pid), `early=${early} got=${got} ${ms} ms ${JSON.stringify(m)}`);
  standIn.kill('SIGKILL');
}

// UP-wired: main.ts's few lines (read as text: main.ts needs Electron). The quit path ends in quitInstall, the session ends reach the updater,
// and the updater starts in a plain product start only, with the build kind and the sidecar's state.
function wiredChecks(): void {
  const main = fs.readFileSync(path.resolve(__dirname, '../src/main.ts'), 'utf8');
  check('UP-wired-quit', /const quitApp = makeQuit\(\{[^\n]*exit: quitInstall\(\{ updater: \(\) => updaterRef, cynod: \(\) => cynodRef, exit: exitApp, waitExit: process\.platform === 'win32', onWait: hideAllWindows \}\) \}\);/.test(main)
    && /stopCynod: \(\) => cynodRef\?\.stop\(\)/.test(main));
  // The wait hides every window (each in its own try), and a second start while the app quits brings nothing back
  check('UP-wired-quit-hides', /^const hideAllWindows = \(\): void => \{ for \(const w of BaseWindow\.getAllWindows\(\)\) \{ try \{ w\.hide\(\); \} catch \{ [^}]*\} \} \};$/m.test(main));
  check('UP-wired-second-instance-quitting', /app\.on\('second-instance', \(_e, argv\) => \{\n {2}if \(!allowSecondInstance\(argv, app\.isPackaged\)\) return;[^\n]*\n {2}if \(quitting\) return;/.test(main)
    && main.indexOf('let quitting = false;') >= 0 && main.indexOf('let quitting = false;') < main.indexOf("app.on('second-instance'"));
  check('UP-wired-session-end', /wireFlushOnExit\(app, powerMonitor, \(\) => BaseWindow\.getAllWindows\(\), flushAll, \(\) => updaterRef\?\.sessionEnding\(\)\);/.test(main));
  const starts = main.split('\n').filter(l => l.includes('startAppUpdater('));
  check('UP-wired-start', starts.length === 1 && /^ {2}if \(testMode === ''\) updaterRef = startAppUpdater\(\{ version: app\.getVersion\(\), userData: app\.getPath\('userData'\), execPath: process\.execPath, testBuild: TEST_BUILD, env: process\.env, platform: process\.platform, arch: process\.arch, notice: n => \{ center\.post\(\{ kind: 'host' \}, \{ \.\.\.n, severity: 'normal' \}\); \}, cynodUp: \(\) => cynod\.running, sessionType: realSessionType \}\);$/.test(starts[0] ?? ''), starts.join(' | '));
  // The link opener starts xdg-open with the real session type (unset when the session had none), never main.ts's x11.
  check('UP-wired-session-env', /const p = spawn\('xdg-open', \[u\], \{\n {6}detached: true, stdio: 'ignore',\n {6}env: sessionEnv\(process\.env, realSessionType\),\n/.test(main)
    && !main.includes('{ ...process.env, ...(realSessionType') && /^const realSessionType = process\.env\.XDG_SESSION_TYPE;$/m.test(main)
    && main.indexOf('const realSessionType') < main.indexOf("process.env.XDG_SESSION_TYPE = 'x11'"));
  const cyn = fs.readFileSync(path.resolve(__dirname, '../src/cynod.ts'), 'utf8');
  check('UP-wired-cynod-exited', /p\.once\('exit', code => \{\n {8}this\.alive = false;[\s\S]{0,400}this\.emit\('cynod\.exited'\);/.test(cyn) && /get running\(\): boolean \{ return this\.alive; \}/.test(cyn));
  // Settings > Updates is registered in every product start (no updater: `unavailable`), and Restart now quits through the same
  // quitApp as the tray's Quit.
  const reg = main.split('\n').filter(l => l.includes('registerUpdatesUi('));
  check('UP-wired-updates-ui', reg.length === 1 && /^ {2}registerUpdatesUi\(server, \{ updater: updaterRef \?\? null, quit: quitApp \}\);/.test(reg[0] ?? '')
    && main.indexOf(reg[0] ?? '\u0000') > main.indexOf('updaterRef = startAppUpdater(') && /new TrayController\(\{ openMain: \(\) => void openMain\(\), quit: quitApp,/.test(main), reg.join(' | '));
  // The index client and the plugin updates read the one switch (UpdateCheckSwitch) and hear the updater's setCheck
  // through wireUpdateCheck, made once the updater exists (UP-electron-check-switch runs that same function with a real Updater and client).
  // The market argument is the MarketSources `ms` (one client per source), a trailing line comment is allowed, and the sources' own checkOn is the third reader.
  const wires = main.split('\n').filter(l => l.includes('wireUpdateCheck('));
  const sw = main.indexOf("const updateCheck = appUpdateCheck(app.getPath('userData'), TEST_BUILD);");
  check('UP-wired-check-switch', wires.length === 1 && /^ {2}wireUpdateCheck\(\{ check: updateCheck, updater: updaterRef \?\? null, market: ms, updates, shots: marketShots \}\);(?: \/\/ .*)?$/.test(wires[0] ?? '')
    && main.indexOf(wires[0] ?? '\u0000') > main.indexOf('updaterRef = startAppUpdater(') && sw >= 0 && sw < main.indexOf('new MarketClient(appMarketDeps(')
    && /new MarketClient\(appMarketDeps\(\{[^\n]*, checkOn: \(\) => updateCheck\.on\(\) \}\)\);/.test(main)
    && /appPluginUpdates\(\{\n {4}userData: app\.getPath\('userData'\), checkOn: \(\) => updateCheck\.on\(\),/.test(main)
    && (main.match(/checkOn: /g) ?? []).length === 3, wires.join(' | '));
  // SHOTS: the screenshot fetcher reads the same switch and the catalog of the official client, and the Marketplace page gets it.
  check('UP-wired-shots-switch', /appMarketShots\(\{[^\n]*, check: updateCheck, catalog: \(\) => market\.catalog\(\) \}\);/.test(main)
    && /registerMarket\(server, \{[\s\S]*?\n {4}shots: marketShots,\n {2}\}\);/.test(main));
  const pkg = require(path.resolve(__dirname, '../electron-builder.config.cjs')) as { files: string[] };
  check('UP-wired-product-files', pkg.files.includes('dist/updater/*.js') && pkg.files.includes('!dist/testmode-*.js'));
}

// ======================================================================================================================================
async function main(): Promise<void> {
  const logged: string[] = [];
  const realLog = console.log;
  console.log = (...a: unknown[]) => { const l = a.map(String).join(' '); if (/^UPDATER /.test(l)) logged.push(l); realLog(...a); };
  // A check group that throws (a mutation, a bug) still reports: a FAIL line, never a silent crash.
  const group = async (name: string, f: () => unknown) => { try { await f(); } catch (e) { check(`${name}-threw`, false, String((e as Error)?.stack ?? e)); } };
  await group('UP-manifest', manifestChecks);
  await group('UP-apply', applyChecks);
  await group('UP-config', configChecks);
  await group('UP-wired', wiredChecks);
  await group('UP-quit', quitChecks);
  let srv: Server | null = null;
  try {
    srv = await startServer();
    await updaterChecks(srv);
    await updatesPageChecks(srv);
    await downloadNowChecks(srv);
    const ended = await waitFor(() => relaunchKids.every(k => k.exitCode !== null || k.signalCode !== null), 3000);
    check('UP-relaunch-no-orphans', ended, relaunchKids.filter(k => k.exitCode === null && k.signalCode === null).map(k => k.spawnfile).join());
  } catch (e) { check('UP-run', false, String((e as Error)?.stack ?? e)); }
  finally {
    srv?.stop();
    for (const k of relaunchKids) if (k.exitCode === null && k.signalCode === null) { try { k.kill('SIGKILL'); } catch { /* gone */ } } // nothing the relaunch checks started outlives the run
  }
  // Every phase, every error reason and every manual reason was reached by some check above.
  const reached = new Set(allStates.map(phaseOf));
  const want = ['idle', 'checking', 'current', 'available', 'downloading', 'ready', 'manual:not_writable', 'manual:portable', 'manual:dev', 'manual:unsupported',
    ...['offline', 'unavailable', 'verify_failed', 'rollback', 'bad_manifest', 'too_large', 'hash_mismatch', 'disk', 'unconfigured', 'install_failed'].map(r => `error:${r}`)];
  const missing = want.filter(w => !reached.has(w) && !(WIN && w === 'manual:not_writable'));
  check('UP-every-state-reached', missing.length === 0, missing.join(', '));
  // Risk 8: the updater's own log lines carry no path, home or URL.
  const home = os.homedir();
  check('UP-log-lines-path-free', logged.length > 5 && logged.every(l => !/[\\/]/.test(l) && !l.includes(home) && !l.includes('127.0.0.1')), logged.filter(l => /[\\/]/.test(l)).join(' | '));
  // Risk 7: nothing but the loopback host was ever asked.
  check('UP-loopback-only', hostsSeen.length > 20 && hostsSeen.every(h => h === '127.0.0.1'), [...new Set(hostsSeen)].join(','));
  console.log = realLog;
  if (srv) {
    const gone = await waitFor(() => srv!.proc.exitCode !== null || srv!.proc.signalCode !== null, 5000);
    check('UP-fake-server-ended', gone);
  }
  for (const d of tmpDirs) { try { fs.chmodSync(path.join(d, 'apps'), 0o755); } catch { /* none */ } try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }
  suite.end();
  process.exit();
}
void main();
