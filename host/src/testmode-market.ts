// The `market` test mode (test builds only; never in the product package): the marketplace index client inside Electron, against the fake
// release server (test/fake-release/server.mjs on 127.0.0.1, run on Electron's Node with ELECTRON_RUN_AS_NODE; heads signed with the TEST
// index key, or the TEST release key where a refusal is the point).
//  - MK-electron-verify: the trust chain in Electron's main process, whose BoringSSL has no BLAKE2b (minisign's hash), through the product
//    wiring (market/wire.ts appMarketDeps with EVECYNO_TEST_INDEX_URL): a head and its catalog verified and cached, the cache verified again
//    by a second client's load(), and a head signed with the TEST release key refused.
//  - MK-e2e (Linux): a plain product start of this test build (hidden; a throwaway profile, sidecar data and XDG home; no session bus) with
//    EVECYNO_TEST_INDEX_URL. main.ts loads the client before the plugins start and starts it after discovery: it logs `MARKET ok` and
//    caches the head, its signature, the catalog and state.json under <profile>/market; SIGTERM quits it through the product's quit path.
//    MK-e2e-check-off: the same start with "Check for updates" off in the profile (test-updater/updates.json): no request at all.
//    MK-e2e-revoked-cached / -live (Linux): revocation through the product's wiring in two such starts (e2eRevoked below).
//    MK-e2e-update-staged (Linux): a staged plain plugin update applied by the product's wiring before any plugin starts (e2eStagedUpdate),
//    and confirmed once startAll registered it.
//  - MK-electron-unzip: the zip reader (market/zipread.ts) inside Electron's main process: stored and deflated entries, folders and the
//    fixture plugin unpacked byte for byte, a link entry refused (archives from test/zipwrite.mjs, which only an unpacked test build has).
//  - MK-e2e-install: an install from the fake index inside this process with the product's parts (main.ts's wiring): the index client
//    (appMarketDeps), the installer (appInstaller) on the sibling layout <userData>/plugins/{installed,staging}, the real PluginHost (its
//    registry, grant store and resetStaged), the product's prompt view (productPromptView) in a PromptQueue answered by a script once the
//    view is checked, and the host calls `market.install` / `market.openSource` through a HostUiServer (the open stub records the URL).
//    An earlier copy of the id left a grant record that could see names and its storage: the prompt announces the reset and Allow wipes
//    it (resetStaged on a plugin not registered yet). The plugin's page reaches ready.
//  - ui-market (the `--test=ui-market` mode, run through startProduct): the Marketplace pages of the real main window against the
//    fake index (an archive per listing; a plain product start with EVECYNO_TEST_INDEX_URL): the list, the search, a listing's page, Install
//    through the real permission prompt, a failed install, a theme package, a revoked and a built-in listing, an update, and the index states
//    (checks off, not reachable, not verified, a tampered catalog, an older list, out of date, the server gone), wide and narrow.
import { marketSourcesChecks } from './testmode-market-sources';
import { app, BaseWindow } from 'electron';
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { done, mkTemp } from './testmodes';
import { TEST_BUILD } from './buildinfo';
import { TEST_RUN_KEYCHAIN_SERVICE, themesDir } from './paths';
import { MarketClient, MarketStateFile } from './market/client';
import { appMarketDeps } from './market/wire';
import { alive, childrenOf, commOf, startFake, type Fake } from './testmode-updater';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { PromptQueue, productPrompter } from './prompts';
import { paletteClass } from './appearance';
import { contrastJs, hits, type ContrastReport } from './testmode-contrast';
import { emptyGranted } from './grants';
import { parseManifest } from './manifest';
import { storageFor } from './storage';
import { HostUiServer } from './hostui/server';
import type { IpcEvt } from './hostui/server';
import { registerMarketInstall } from './hostui/market';
import { InstallRecords, dirIdentity } from './market/records';
import { appInstaller, installRecordsFile, installedPluginRules, marketDir } from './market/wire';
import type { InstallState } from './market/installer';
import { extractTo, readZip } from './market/zipread';
import type { HostReply, PromptView } from '../shared/hostui';
import type { StartProduct } from './testmode-tray';
import { booted, clearWindowSpots, cursorJs, cursorOk, loaded, page, reporter, until, type CursorReport } from './testmode-ui';
import { updaterStateDir } from './updater/wire';

const fails: string[] = [];
const check = (label: string, ok: boolean, extra = ''): void => {
  if (!ok) fails.push(label);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.slice(0, 500) : ''}`);
};
const J = JSON.stringify;
import { CARD_OVERFLOW } from './testmode-overflow';
import { testPng } from './testpng';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const waitFor = async (pred: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await sleep(50); } return pred(); };
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
type Req = { path: string; ua: string | null; cookie: boolean; query: boolean };

/** A scenario of one plugin listing and one revocation, generated an hour ago and valid for 60 days by the real clock. */
function scenario(f: Fake, o: { signWith?: string } = {}): { s: unknown; generated: string; catSha: string } {
  const now = Date.now(), generated = stamp(now - 3_600_000);
  const catalog = {
    schema: 1, generated, revoked: [{ id: 'dev.example.bad', versions: '*', reason: 'Malware', date: '2026-10-19' }],
    plugins: [{
      id: 'dev.example.intel', type: 'plugin', name: 'Intel Board', author: 'Example Author', summary: 'Shows intel reports', description: 'A board.', categories: ['intel'], source: null,
      versions: [{ version: '1.2.0', released: '2026-10-01', changes: 'First.', archive: { url: `${f.base}/v1/archives/dev.example.intel-1.2.0.zip`, sha256: 'ab'.repeat(32), size: 1234 }, engines: '^1.0.0', permissions: { overlays: true } }],
    }],
  };
  const s = { index: { head: { schema: 1, generated, expires: stamp(now + 60 * 86_400_000) }, catalog, ...(o.signWith ? { signWith: o.signWith } : {}) } };
  return { s, generated, catSha: sha(Buffer.from(JSON.stringify(catalog), 'utf8')) };
}

async function electronVerify(f: Fake): Promise<void> {
  let has = true;
  try { crypto.createHash('blake2b512'); } catch { has = false; }
  console.log(`INFO electron blake2b512 in node:crypto: ${has ? 'HAS' : 'NONE'}`);
  const env = { EVECYNO_TEST_INDEX_URL: `${f.base}/v1/index.json` };
  const sc = scenario(f);
  await f.control(sc.s); await f.clear();
  const user = mkTemp('evecyno-mkt-');
  const deps = appMarketDeps({ version: app.getVersion(), userData: user, testBuild: TEST_BUILD, env });
  const c = new MarketClient(deps);
  c.load();
  const s = await c.checkNow();
  const dir = path.join(user, 'market');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  const c2 = new MarketClient(deps);
  c2.load();
  const l = c2.state();
  await f.control(scenario(f, { signWith: 'release' }).s);
  const other = mkTemp('evecyno-mkt-');
  const r = await new MarketClient(appMarketDeps({ version: app.getVersion(), userData: other, testBuild: TEST_BUILD, env })).checkNow();
  check('MK-electron-verify', !has && s.phase === 'ok' && s.held.catalogSha256 === sc.catSha && J(files) === J(['catalog.json', 'index.json', 'index.json.minisig', 'state.json'])
    && l.phase === 'idle' && l.held?.generated === sc.generated && c2.catalog()?.revoked.length === 1 && c2.catalog()?.plugins.length === 1
    && r.phase === 'error' && r.reason === 'verify_failed' && r.held === null && !fs.existsSync(path.join(other, 'market', 'index.json')),
    `${has ? 'Electron has blake2b512 now: ' : ''}${J({ s: s.phase, files, l: l.phase, held: l.held?.generated, r })}`);
}

type Run = { lines: string[]; exit: () => { code: number | null; signal: string | null } | null; cynods: () => number[]; stop(): Promise<boolean>; kill(): Promise<void> };
/** A plain start of this test build on a throwaway profile under `dir` (hidden, no session bus), with `extra` in its environment. */
function startProductRun(dir: string, extra: NodeJS.ProcessEnv): Run {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['APPIMAGE', 'APPDIR', 'ELECTRON_RUN_AS_NODE', 'EVECYNO_FIXTURES', 'EVECYNO_TEST_UPDATE_URL', 'EVECYNO_TEST_APPIMAGE', 'EVECYNO_TEST_INDEX_URL']) delete env[k];
  Object.assign(env, {
    EVECYNO_TEST_USER_DATA: path.join(dir, 'electron'), CYNOD_DATA_DIR: path.join(dir, 'cynod'), CYNOD_KEYCHAIN_SERVICE: TEST_RUN_KEYCHAIN_SERVICE,
    EVECYNO_TEST_SECRETS_FILE: path.join(dir, 'secrets.json'), XDG_DATA_HOME: path.join(dir, 'xdg'), DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null/no-bus', ...extra,
  });
  const child = cp.spawn(process.execPath, [app.getAppPath(), '--ozone-platform=x11', '--hidden'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines: string[] = [];
  let partial = '';
  const onData = (c: Buffer) => { partial += c.toString(); const parts = partial.split('\n'); partial = parts.pop() ?? ''; lines.push(...parts.map(p => p.trim())); };
  child.stdout!.on('data', onData); child.stderr!.on('data', onData);
  let exit: { code: number | null; signal: string | null } | null = null;
  child.once('exit', (code, signal) => { exit = { code, signal }; });
  let seen: number[] = [];
  const cynods = (): number[] => { if (exit === null) seen = [...new Set([...seen, ...childrenOf(child.pid!).filter(p => commOf(p) === 'cynod')])]; return seen; };
  return {
    lines, exit: () => exit, cynods,
    stop: async () => { cynods(); child.kill('SIGTERM'); return waitFor(() => exit !== null, 20_000); },
    kill: async () => {
      if (exit === null) { child.kill('SIGKILL'); await waitFor(() => exit !== null, 5000); }
      for (const p of seen) if (alive(p)) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
    },
  };
}

async function e2e(f: Fake): Promise<void> {
  const version = app.getVersion();
  const sc = scenario(f);
  await f.control(sc.s); await f.clear();
  const dir = mkTemp('evecyno-mkt-');
  const run = startProductRun(dir, { EVECYNO_TEST_INDEX_URL: `${f.base}/v1/index.json` });
  try {
    const ok = await waitFor(() => run.exit() !== null || run.lines.includes('MARKET ok'), 120_000);
    const isOk = ok && run.exit() === null;
    check('MK-e2e-ok', isOk, isOk ? '' : `exit=${J(run.exit())} last: ${run.lines.filter(l => /^(MARKET|FATAL)/.test(l)).slice(-6).join(' | ')}`);
    if (!isOk) return;
    const market = run.lines.filter(l => l.startsWith('MARKET '));
    const cynods = run.cynods();
    const ended = await run.stop();
    const mdir = path.join(dir, 'electron', 'market');
    const files = fs.existsSync(mdir) ? fs.readdirSync(mdir).sort() : [];
    const state = (() => { try { return JSON.parse(fs.readFileSync(path.join(mdir, 'state.json'), 'utf8')) as { seen?: { generated?: string; catalog?: string } }; } catch { return {}; } })();
    const catOk = (() => { try { return sha(fs.readFileSync(path.join(mdir, 'catalog.json'))) === sc.catSha; } catch { return false; } })();
    check('MK-e2e', ended && run.exit()?.code === 0 && J(files) === J(['catalog.json', 'index.json', 'index.json.minisig', 'state.json']) && catOk
      && state.seen?.generated === sc.generated && state.seen?.catalog === sc.catSha && J(market.slice(0, 3)) === J(['MARKET idle', 'MARKET checking', 'MARKET ok'])
      && !run.lines.some(l => l.startsWith('QUIT_STEP_FAILED')) && cynods.length === 1,
      `ended=${ended} exit=${J(run.exit())} files=${files.join('|')} catOk=${catOk} seen=${J(state.seen)} market=${market.join(' | ')} cynods=${cynods.length}`);
    check('MK-e2e-sidecar-gone', cynods.length === 1 && !cynods.some(alive));
    const reqs = await f.log() as Req[];
    check('MK-e2e-requests', J(reqs.map(r => r.path)) === J(['/v1/index.json', '/v1/index.json.minisig', `/v1/catalog/${sc.catSha}.json`])
      && reqs.every(r => r.ua === `EVE-Cyno/${version}` && !r.cookie && !r.query), J(reqs));
    const logFile = (() => { try { return fs.readFileSync(path.join(dir, 'electron', 'logs', 'eve-cyno.log'), 'utf8'); } catch { return ''; } })();
    check('MK-e2e-logs-path-free', market.length >= 3 && market.every(l => /^MARKET [a-z_]+(?: [a-z_]+| [A-Z0-9_]+| dropped=\d+)?$/.test(l))
      && logFile.includes('MARKET ok') && !logFile.includes(os.homedir()) && !logFile.includes(f.base) && !logFile.includes(dir), market.join(' | '));
  } finally { await run.kill(); }
}

async function e2eCheckOff(f: Fake): Promise<void> {
  const sc = scenario(f);
  await f.control(sc.s); await f.clear();
  const dir = mkTemp('evecyno-mkt-');
  // The updater's switch, where a test build keeps its updater state (updater/wire.ts updaterStateDir).
  fs.mkdirSync(path.join(dir, 'electron', 'test-updater'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'electron', 'test-updater', 'updates.json'), JSON.stringify({ check: false }));
  const run = startProductRun(dir, { EVECYNO_TEST_INDEX_URL: `${f.base}/v1/index.json` });
  try {
    // `MARKET idle` is the client's load(), right before the plugins start; start() follows the same turn, so a first check would be on
    // its way long before 3 s are over.
    const ready = await waitFor(() => run.exit() !== null || run.lines.includes('MARKET idle'), 120_000) && run.exit() === null;
    await sleep(3000);
    const reqs = await f.log() as Req[];
    const market = run.lines.filter(l => l.startsWith('MARKET '));
    const ended = await run.stop();
    check('MK-e2e-check-off', ready && ended && run.exit()?.code === 0 && reqs.length === 0 && J(market) === J(['MARKET idle']),
      `ready=${ready} ended=${ended} exit=${J(run.exit())} reqs=${J(reqs)} market=${market.join(' | ')}`);
  } finally { await run.kill(); }
}

const RVK = 'dev.example.rvk', RVL = 'dev.example.rvl';
/**
 * MK-e2e-revoked: revocation through the product's own wiring (main.ts: the registry's `revoked` hook given to
 * PluginHost, PluginHost passing it on, the apply() after discovery), in two plain starts of this test build on one profile. Its installed
 * root holds two manual plugins whose pages count in their storage every 100 ms (a page that ran leaves storage.json; a stopped one stops).
 *  1. "Check for updates" off and the cache holding a verified catalog that revokes rvk: rvk is never started (no storage, no grant), it is
 *     named once (`MARKET revoked`) and its notice recorded (state.json `notifiedRevoked`); rvl runs; no request is sent.
 *  2. Checks on, the fake server holding the head until rvl's page counts: then a newer catalog that revokes rvl too is served. rvl is
 *     disabled while it runs (`PLUGIN_DISABLED ... (revoked)`), its page stops counting, and its notice is recorded.
 */
async function e2eRevoked(f: Fake): Promise<void> {
  const dir = mkTemp('evecyno-mkt-rv-');
  const ud = path.join(dir, 'electron');
  const page = 'let n = 0;\nconst tick = () => { n++; window.eveCyno.storage.set({ key: \'n\', value: n }).catch(() => {}); };\ntick();\nsetInterval(tick, 100);\n';
  for (const [id, name] of [[RVK, 'Revoked Board'], [RVL, 'Live Board']]) {
    const d = path.join(ud, 'plugins', 'installed', id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'plugin.json'), J({ id, name, version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', activationEvents: ['onStartup'] }));
    fs.writeFileSync(path.join(d, 'index.html'), '<!doctype html><meta charset="utf-8"><title>rv</title>\n<script src="index.js"></script>\n');
    fs.writeFileSync(path.join(d, 'index.js'), page);
  }
  const storageOf = (id: string) => path.join(ud, 'plugins', id, 'storage.json');
  const counted = (id: string): number => { try { const v = (JSON.parse(fs.readFileSync(storageOf(id), 'utf8')) as { n?: unknown }).n; return typeof v === 'number' ? v : 0; } catch { return 0; } };
  const readJson = (file: string): Record<string, unknown> => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { return {}; } };
  const grantOf = (id: string): unknown => (readJson(path.join(ud, 'grants.json')).plugins as Record<string, unknown> | undefined)?.[id];
  const notified = (): Record<string, unknown> => (readJson(path.join(ud, 'market', 'state.json')).notifiedRevoked ?? {}) as Record<string, unknown>;
  const now = Date.now();
  const rule = (id: string) => ({ id, versions: ['1.0.0'], reason: 'Sends chat logs to a third party', date: '2026-10-22' });
  const index = (generated: string, revoked: unknown[], hold = false) => ({
    index: { head: { schema: 1, generated, expires: stamp(now + 60 * 86_400_000) }, catalog: { schema: 1, generated, plugins: [], revoked }, ...(hold ? { headHold: true } : {}) },
  });
  const env = { EVECYNO_TEST_INDEX_URL: `${f.base}/v1/index.json` };
  // The cache as an earlier run left it: a verified catalog that revokes rvk (this process, the product's client deps on the profile).
  await f.control(index(stamp(now - 2 * 3_600_000), [rule(RVK)]));
  const seed = await new MarketClient(appMarketDeps({ version: app.getVersion(), userData: ud, testBuild: TEST_BUILD, env })).checkNow();
  const switchFile = path.join(ud, 'test-updater', 'updates.json');
  fs.mkdirSync(path.dirname(switchFile), { recursive: true });
  fs.writeFileSync(switchFile, J({ check: false }));
  await f.clear();
  const run1 = startProductRun(dir, env);
  try {
    const up = await waitFor(() => run1.exit() !== null || counted(RVL) >= 2, 120_000) && run1.exit() === null;
    await sleep(1500); // rvk would have counted long since had it started alongside rvl
    const lines = [...run1.lines];
    const ended = await run1.stop();
    const reqs = await f.log() as Req[];
    const named = lines.filter(l => l === `MARKET revoked ${RVK} 1.0.0`).length;
    check('MK-e2e-revoked-cached', seed.phase === 'ok' && up && ended && !fs.existsSync(storageOf(RVK)) && grantOf(RVK) === undefined && grantOf(RVL) !== undefined && named === 1
      && !lines.some(l => l.startsWith('PLUGIN_DISABLED') && l.includes(RVK)) && notified()[RVK] === '1.0.0' && reqs.length === 0,
      J({ seed: seed.phase, up, ended, rvkStorage: fs.existsSync(storageOf(RVK)), rvkGrant: grantOf(RVK) !== undefined, named, notified: notified(), reqs: reqs.length, last: lines.filter(l => /^(MARKET|PLUGIN_|FATAL)/.test(l)).slice(-8) }));
  } finally { await run1.kill(); }
  fs.rmSync(switchFile, { force: true });
  fs.rmSync(path.dirname(storageOf(RVL)), { recursive: true, force: true });
  const later = index(stamp(now - 3_600_000), [rule(RVK), rule(RVL)]);
  await f.control({ index: { ...later.index, headHold: true } });
  await f.clear();
  const run2 = startProductRun(dir, env);
  try {
    // Within the client's 30 s time limit for the held head request.
    const running = await waitFor(() => run2.exit() !== null || counted(RVL) >= 3, 25_000) && run2.exit() === null;
    const held = (await f.log() as Req[]).map(r => r.path);
    await f.control(later); // the held head is answered now, from this scenario
    const disabledLine = `PLUGIN_DISABLED "${RVL}" (revoked)`;
    const disabled = await waitFor(() => run2.exit() !== null || run2.lines.includes(disabledLine), 30_000) && run2.exit() === null;
    await sleep(800);
    const n1 = counted(RVL);
    await sleep(1500);
    const n2 = counted(RVL);
    const lines = [...run2.lines];
    const ended = await run2.stop();
    check('MK-e2e-revoked-live', running && J(held) === J(['/v1/index.json']) && disabled && lines.includes(`MARKET revoked ${RVL} 1.0.0`) && n1 >= 3 && n1 === n2
      && notified()[RVL] === '1.0.0' && !fs.existsSync(storageOf(RVK)) && ended,
      J({ running, held, disabled, n1, n2, notified: notified(), ended, last: lines.filter(l => /^(MARKET|PLUGIN_|FATAL)/.test(l)).slice(-8) }));
  } finally { await run2.kill(); }
}

const UPD = 'dev.example.upd';
/**
 * MK-e2e-update-staged: a staged plain update applied through the product's wiring (main.ts: PluginUpdates.applyStaged after
 * Installer.recover and before startAll, confirmStarted right after it), in one plain start of this test build with both update switches on
 * (only those apply a staged update by itself). The installed root holds 1.0.0 installed from the marketplace (its install
 * record names the folder: a manual copy is never updated by itself), the staging folder <userData>/plugins/staging/i-…/<id> holds
 * 1.1.0, named by market/state.json `staged`, and the cache holds a verified catalog listing 1.1.0 with that entry's SHA-256. Each version's
 * page marks in its storage that it ran. Only 1.1.0 ever runs; the folder is swapped and recorded as the market's (installed.json names the
 * folder now installed); the entry and the staging folder are gone; one `MARKET update_applied` line; no archive is requested (the index
 * check of the started client may run).
 */
async function e2eStagedUpdate(f: Fake): Promise<void> {
  const dir = mkTemp('evecyno-mkt-up-');
  const ud = path.join(dir, 'electron');
  const T = path.join(ud, 'plugins', 'installed', UPD), RND = 'i-e2eUpd1', F = path.join(ud, 'plugins', 'staging', RND, UPD);
  const write = (d: string, v: string): void => {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'plugin.json'), J({ id: UPD, name: 'Update Board', author: 'Example Author', version: v, engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', activationEvents: ['onStartup'] }));
    fs.writeFileSync(path.join(d, 'index.html'), '<!doctype html><meta charset="utf-8"><title>up</title>\n<script src="index.js"></script>\n');
    fs.writeFileSync(path.join(d, 'index.js'), `window.eveCyno.storage.set({ key: 'v${v.replace(/\./g, '')}', value: true }).catch(() => {});\n`);
  };
  write(T, '1.0.0');
  write(F, '1.1.0');
  const idn0 = dirIdentity(T);
  if (idn0) new InstallRecords(installRecordsFile(ud)).set(UPD, { version: '1.0.0', sha256: 'ef'.repeat(32), firstParty: false, dev: idn0.dev, ino: idn0.ino, at: '2026-10-20T00:00:00.000Z' });
  const readJson = (file: string): Record<string, unknown> => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { return {}; } };
  const ran = (v: string): boolean => readJson(path.join(ud, 'plugins', UPD, 'storage.json'))[`v${v.replace(/\./g, '')}`] === true;
  const now = Date.now(), generated = stamp(now - 3_600_000), archiveSha = 'cd'.repeat(32);
  const ver = (v: string) => ({ version: v, released: '2026-10-20', changes: '', archive: { url: `${f.base}/v1/archives/${UPD}-${v}.zip`, sha256: v === '1.1.0' ? archiveSha : 'ef'.repeat(32), size: 100 }, engines: '^1.0', permissions: {} });
  const listing = { id: UPD, type: 'plugin', name: 'Update Board', author: 'Example Author', summary: 'Marks its version', description: '', categories: ['tools'], source: null, versions: [ver('1.1.0'), ver('1.0.0')] };
  const env = { EVECYNO_TEST_INDEX_URL: `${f.base}/v1/index.json` };
  await f.control({ index: { head: { schema: 1, generated, expires: stamp(now + 60 * 86_400_000) }, catalog: { schema: 1, generated, plugins: [listing], revoked: [] } } });
  const seed = await new MarketClient(appMarketDeps({ version: app.getVersion(), userData: ud, testBuild: TEST_BUILD, env })).checkNow();
  const stateFile = path.join(ud, 'market', 'state.json');
  const staged = new MarketStateFile(stateFile).patch({ staged: { [UPD]: { version: '1.1.0', sha256: archiveSha, dir: `${RND}/${UPD}` } } });
  await f.clear();
  const run = startProductRun(dir, env);
  try {
    const up = await waitFor(() => run.exit() !== null || ran('1.1.0'), 120_000) && run.exit() === null;
    await sleep(1000);
    const lines = [...run.lines];
    const ended = await run.stop();
    const reqs = await f.log() as Req[];
    const rec = readJson(installRecordsFile(ud))[UPD] as { version?: string; dev?: string; ino?: string; sha256?: string } | undefined;
    const idn = dirIdentity(T);
    const at = (readJson(path.join(T, 'plugin.json')) as { version?: string }).version;
    const left = readJson(stateFile).staged;
    const archives = reqs.filter(r => r.path.includes('/archives/')).length;
    check('MK-e2e-update-staged', seed.phase === 'ok' && idn0 !== null && staged && up && ended && ran('1.1.0') && !ran('1.0.0') && at === '1.1.0' && rec?.version === '1.1.0'
      && rec.sha256 === archiveSha && idn !== null && rec.dev === idn.dev && rec.ino === idn.ino && left === undefined && !fs.existsSync(path.join(ud, 'plugins', 'staging', RND))
      && lines.filter(l => l === `MARKET update_applied ${UPD} 1.1.0`).length === 1 && archives === 0,
      J({ seed: seed.phase, staged, up, ended, ran: [ran('1.0.0'), ran('1.1.0')], at, rec, idn, left, reqs: reqs.length, archives, last: lines.filter(l => /^(MARKET|PLUGIN_|INSTALL|FATAL)/.test(l)).slice(-8) }));
  } finally { await run.kill(); }
}

type ZipSpec = { name: string; data?: Buffer | string; mode?: number; method?: number };
type Writer = { zip(e: ZipSpec[]): Buffer; S_IFLNK: number };
const writer = (): Writer => require(path.join(app.getAppPath(), 'test', 'zipwrite.mjs')) as Writer; // test-only, unpacked builds
const FIXTURE_ID = 'dev.evecyno.test.ui';
const fixtureDir = (): string => path.join(app.getAppPath(), 'test', 'fixtures', 'plugins', FIXTURE_ID);
const readTree = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (d: string, pre: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = pre ? `${pre}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), rel); else out[rel] = sha(fs.readFileSync(path.join(d, e.name)));
    }
  };
  walk(dir, '');
  return out;
};

function electronUnzip(): void {
  const zw = writer();
  const big = Buffer.from(Array.from({ length: 20_000 }, (_, i) => `line ${i} ${(i * 7919) % 10007}\n`).join('')); // deflates well, under the ratio cap
  const files: ZipSpec[] = [
    { name: 'stored.txt', data: 'stored bytes', method: 0 }, { name: 'deflated.txt', data: big }, { name: 'sub/', data: '' }, { name: 'sub/deep/x.bin', data: crypto.randomBytes(4096) },
  ];
  const buf = zw.zip(files);
  const r = readZip(buf);
  const dir = path.join(mkTemp('evecyno-mkt-zip-'), 'out');
  let tree: Record<string, string> = {};
  if (r.ok) { extractTo(r.entries, dir); tree = readTree(dir); }
  const want = { 'deflated.txt': sha(big), 'stored.txt': sha(Buffer.from('stored bytes')), 'sub/deep/x.bin': sha(files[3].data as Buffer) }; // readTree's order
  const fx = fixtureDir();
  const fxFiles = fs.readdirSync(fx).sort();
  const fr = readZip(zw.zip(fxFiles.map(f => ({ name: f, data: fs.readFileSync(path.join(fx, f)) }))));
  const fdir = path.join(mkTemp('evecyno-mkt-zip-'), FIXTURE_ID);
  if (fr.ok) extractTo(fr.entries, fdir);
  const fixtureSame = fr.ok && J(readTree(fdir)) === J(Object.fromEntries(fxFiles.map(f => [f, sha(fs.readFileSync(path.join(fx, f)))])));
  const link = readZip(zw.zip([{ name: 'plugin.json', data: '{}' }, { name: 'evil', data: '/etc/passwd', mode: zw.S_IFLNK | 0o777 }]));
  check('MK-electron-unzip', r.ok && J(tree) === J(want) && r.entries.some(e => e.dir && e.name === 'sub') && fixtureSame && !link.ok && link.reason === 'link',
    J({ ok: r.ok ? 'ok' : r.reason, tree: Object.keys(tree), fixtureSame, link: link.ok ? 'ok' : link.reason }));
}

async function e2eInstall(f: Fake, cynod: Cynod): Promise<void> {
  // A fresh profile for this leg: the plugin host keeps grants, storage and prefs under userData.
  const ud = mkTemp('evecyno-mkt-ins-');
  app.setPath('userData', ud);
  const installedDir = path.join(ud, 'plugins', 'installed');
  const zw = writer();
  const fx = fixtureDir();
  const NET = { notifications: true, network: ['https://api.example.com'] };
  const manifest = { ...JSON.parse(fs.readFileSync(path.join(fx, 'plugin.json'), 'utf8')) as Record<string, unknown>, author: 'Fixture Author', permissions: NET };
  const archive = zw.zip([{ name: 'plugin.json', data: JSON.stringify(manifest) }, ...fs.readdirSync(fx).filter(n => n !== 'plugin.json').sort().map(n => ({ name: n, data: fs.readFileSync(path.join(fx, n)) }))]);
  const source = 'https://github.com/example/fixture-ui';
  const now = Date.now(), generated = stamp(now - 3_600_000);
  const listing = {
    id: FIXTURE_ID, type: 'plugin', name: 'Fixture UI', author: 'Fixture Author', summary: 'A fixture plugin.', description: '', categories: ['tools'], source,
    versions: [{ version: '0.0.1', released: '2026-10-01', changes: '', archive: { url: `${f.base}/v1/archives/fixture-0.0.1.zip`, sha256: sha(archive), size: archive.length }, engines: '^1.0.0', permissions: NET }],
  };
  await f.control({ index: { head: { schema: 1, generated, expires: stamp(now + 60 * 86_400_000) }, catalog: { schema: 1, generated, plugins: [listing], revoked: [] },
    archives: { 'fixture-0.0.1.zip': { data: archive.toString('base64') } } } });
  await f.clear();
  const env = { EVECYNO_TEST_INDEX_URL: `${f.base}/v1/index.json` };
  const market = new MarketClient(appMarketDeps({ version: app.getVersion(), userData: ud, testBuild: TEST_BUILD, env }));
  market.load();
  const cs = await market.checkNow();
  // The product's prompt: the view from productPromptView (the registry holds no manifest of the id yet), answered once it is checked.
  const prompts = new PromptQueue<PromptView>();
  let hostRef: PluginHost | undefined;
  const uiPrompter = productPrompter(prompts, () => hostRef);
  const views: PromptView[] = [];
  prompts.onCurrent(c => {
    if (!c) return;
    views.push(c.item);
    const v = c.item;
    const good = v.pluginId === FIXTURE_ID && v.name === 'Fixture UI' && v.source === 'market' && v.lines.some(l => l.kind === 'network');
    setTimeout(() => prompts.answer(c.id, { decision: good ? 'allow' : 'deny' }), 50);
  });
  const records = new InstallRecords(installRecordsFile(ud));
  const rules = installedPluginRules({ records, installedDir });
  const win = new BaseWindow({ show: false, width: 400, height: 300, title: 'EVE-Cyno plugins' });
  const host = new PluginHost(win, cynod, () => {}, {
    dirs: [installedDir], installedDir, admitPlugin: rules.admit, sourceOfPlugin: rules.sourceOf, prompter: uiPrompter,
    clipboardPort: { readText: async () => '', hasHint: async () => false },
  });
  hostRef = host;
  // An earlier copy of the id left a grant that could see names (overlays, no network) and its storage; this version can send data out.
  const g0 = emptyGranted();
  host.grants.set({ pluginId: FIXTURE_ID, version: '0.0.0', granted: { ...g0, flags: { ...g0.flags, overlays: true } }, decidedAt: '2026-10-01T00:00:00.000Z', provides: false });
  const m0 = parseManifest(manifest);
  storageFor(ud, m0, emptyGranted()).replaceAll({ __settings: { a: 1 }, seen: 'kept by the old copy' });
  const installer = appInstaller({
    version: app.getVersion(), userData: ud, testBuild: TEST_BUILD, env, client: market, installedDir, registry: host.registry, grants: host.grants, prompter: uiPrompter,
    providersFor: m => host.services.providersFor(m), resetPlugin: (m, prompted) => host.resetStaged(m, prompted),
    themes: { addBytes: async () => { throw Object.assign(new Error('no themes here'), { code: 'internal' }); }, hasRoomFor: () => false, hasBundled: () => false },
    records, isBuiltIn: () => false, pendingUninstall: () => false,
  });
  installer.recover();
  // The host calls, as the main window's page makes them (a fake IPC; `gesture` is the page's user-activation flag).
  const handlers = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
  const server = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } });
  const events: { ev: string; data: unknown }[] = [];
  server.attach({ id: 1, send: (_c: string, ev: string, data: unknown) => { events.push({ ev, data }); } }, 'main');
  const call = (m: string, p: unknown, gesture: boolean) => handlers.get('host:call')!({ sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p, gesture) as Promise<HostReply>;
  const opened: string[] = [];
  const stop = registerMarketInstall(server, { client: market, installer, open: async url => { opened.push(url); } }); // the test-mode browser stub
  const noGesture = await call('market.install', { id: FIXTURE_ID }, false);
  const reqsBefore = (await f.log() as Req[]).filter(r => r.path.startsWith('/v1/archives/'));
  const ready = new Promise<boolean>(resolve => { host.onView(e => { if (e.pluginId === FIXTURE_ID && e.state === 'ready') resolve(true); }); setTimeout(() => resolve(false), 30_000); });
  const r = await call('market.install', { id: FIXTURE_ID }, true);
  const s = (r.ok ? r.result : null) as InstallState | null;
  const pageReady = s?.phase === 'installed' ? await ready : false;
  const left = storageFor(ud, m0, emptyGranted()).snapshot();
  const T = path.join(installedDir, FIXTURE_ID);
  const phases = events.filter(e => e.ev === 'market.install.state').map(e => (e.data as InstallState).phase).filter((p, i, a) => p !== 'downloading' || a[i - 1] !== 'downloading');
  const staging = (() => { try { return fs.readdirSync(path.join(ud, 'plugins', 'staging')); } catch { return []; } })();
  check('MK-e2e-install', cs.phase === 'ok' && !noGesture.ok && noGesture.error.code === 'not_permitted' && reqsBefore.length === 0
    && s?.phase === 'installed' && s.version === '0.0.1' && pageReady && host.isReady(FIXTURE_ID) && fs.existsSync(path.join(T, 'index.html'))
    && records.get(FIXTURE_ID)?.sha256 === sha(archive) && rules.sourceOf(FIXTURE_ID, { version: '0.0.1' }, true) === 'market' && staging.length === 0
    && J(phases) === J(['downloading', 'checking', 'prompt', 'installing', 'installed']) && host.grants.get(FIXTURE_ID)?.version === '0.0.1',
    J({ cs: cs.phase, noGesture: noGesture.ok ? 'ok' : noGesture.error.code, s, pageReady, phases, staging }));
  const v = views[0];
  check('MK-e2e-install-prompt-view the prompt shows the staged plugin (name, colour, the network line, the A5 reset, signed source), once',
    // Nothing of the id is registered, so the stale record is no earlier version: an install's prompt (no previous version);
    // the record still announces the reset.
    views.length === 1 && v.pluginId === FIXTURE_ID && v.name === 'Fixture UI' && v.version === '0.0.1' && v.kind === 'install' && v.previousVersion === undefined && v.source === 'market'
    && v.colorClass === paletteClass(m0) && v.lines.some(l => l.kind === 'network') && v.lines[0]?.kind === 'reset', J(v));
  check('MK-e2e-install-reset Allow wiped what the earlier copy left (resetStaged before the plugin was registered): only __settings stays',
    J(left) === J({ __settings: { a: 1 } }) && host.grants.get(FIXTURE_ID)?.granted.network.length === 1, J(left));
  const og = await Promise.all([call('market.openSource', { id: FIXTURE_ID }, false), call('market.openSource', { id: FIXTURE_ID, url: 'https://evil.example/' }, true)]);
  const os1 = await call('market.openSource', { id: FIXTURE_ID }, true);
  check('MK-e2e-open-source only with a gesture, only the catalog\'s https: URL (the page\'s own URL refused); the stub records it',
    og.every(x => !x.ok) && os1.ok && J(opened) === J([source]), J({ og: og.map(x => (x.ok ? 'ok' : x.error.code)), opened }));
  stop();
  market.stop();
  try { host.registry.stop(FIXTURE_ID); } catch { /* the run ends anyway */ }
}

export async function runMarketTest(cynod: Cynod): Promise<void> {
  let f: Fake | null = null;
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { console.log('SKIP market: the fake release server is not here (a packaged run)'); done(true); return; }
    f = await startFake();
    await electronVerify(f);
    electronUnzip();
    if (process.platform === 'linux') { await e2e(f); await e2eCheckOff(f); await e2eRevoked(f); await e2eStagedUpdate(f); }
    else console.log('INFO MK-e2e skipped: the product-start legs use /proc to find the sidecar (Linux only)');
    await e2eInstall(f, cynod); // last: it moves this process's userData to a throwaway profile
  } catch (e) { check('MK-mode', false, String((e as Error)?.message ?? e)); }
  finally { f?.stop(); }
  done(fails.length === 0, fails.join(' | '));
}


// ---- ui-market ----------------------------------------------------------------------------------------------------------------------------------
const DISCORD = 'https://discord.gg/XZzkH38dt9';
const BUNDLED_THEME = 'dev.evecyno.theme.catppuccin'; // host/themes: a theme package the app ships
const LIGHT_THEME = path.join(__dirname, '..', 'test', 'fixtures', 'themes', 'dev.evecyno.test.light');

export function pluginArchive(id: string, name: string, author: string, version: string, perms: Record<string, unknown>, pad = 0): Buffer {
  const fx = fixtureDir();
  const m = { ...JSON.parse(fs.readFileSync(path.join(fx, 'plugin.json'), 'utf8')) as Record<string, unknown>, id, name, author, version, permissions: perms };
  const rest = fs.readdirSync(fx).filter(n => n !== 'plugin.json').sort().map(n => ({ name: n, data: fs.readFileSync(path.join(fx, n)) }));
  return writer().zip([{ name: 'plugin.json', data: JSON.stringify(m) }, ...rest, ...(pad > 0 ? [{ name: 'pad.bin', data: crypto.randomBytes(pad), method: 0 }] : [])]);
}
function themeArchive(id: string, name: string, author: string, version: string): Buffer {
  const m = { ...JSON.parse(fs.readFileSync(path.join(LIGHT_THEME, 'theme.json'), 'utf8')) as Record<string, unknown>, id, name, author, version };
  return writer().zip([{ name: 'theme.json', data: JSON.stringify(m) }, { name: 'LICENSE', data: fs.readFileSync(path.join(LIGHT_THEME, 'LICENSE')) }]);
}

export async function runUiMarketTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const ck = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 600_000);
  let f: Fake | null = null;
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { console.log('SKIP ui-market: the fake release server is not here (a packaged run)'); clearTimeout(timer); done(true); return; }
    clearWindowSpots();
    f = await startFake();
    const fake = f;
    const run = Date.now().toString(36);
    const ID = (tag: string): string => `dev.evecyno.test.mp${tag}${run}`;
    const idA = ID('a'), idB = ID('b'), idS = ID('s'), idU = ID('u'), idW = ID('w'), idT = ID('t'), idR = ID('r'), idE = ID('e'), idQ = ID('q'), idO = ID('o');
    const SRC_A = 'https://github.com/example/market-alpha';
    const XSS = 'Alpha <b>bold</b> <img src=x onerror="window.__xss=1"> done';
    const CHANGES = 'Fixed <i>things</i>.';
    const NET = { notifications: true, network: ['https://api.example.com'] };
    const NOTIFY = { notifications: true };
    const NET2 = { notifications: true, network: ['https://api.example.com', 'https://more.example.com'] };
    const archives: Record<string, Buffer> = {
      'alpha-1.0.0.zip': pluginArchive(idA, 'Market Alpha', 'Alpha Author', '1.0.0', NET),
      'beta-1.0.0.zip': pluginArchive(idB, 'Market Beta', 'Beta Author', '1.0.0', NOTIFY),
      'stall-1.0.0.zip': pluginArchive(idS, 'Market Stall', 'Stall Author', '1.0.0', NOTIFY, 400_000),
      'upd-1.0.0.zip': pluginArchive(idU, 'Market Update', 'Update Author', '1.0.0', NOTIFY),
      'upd-1.1.0.zip': pluginArchive(idU, 'Market Update', 'Update Author', '1.1.0', NOTIFY),
      'upd-1.2.0.zip': pluginArchive(idU, 'Market Update', 'Update Author', '1.2.0', NOTIFY),
      'upd-1.3.0.zip': pluginArchive(idU, 'Market Update', 'Update Author', '1.3.0', NET),
      'upd-1.2.5.zip': pluginArchive(idU, 'Market Update', 'Upd\u0430te Author', '1.2.5', NOTIFY),
      'rev-1.0.0.zip': pluginArchive(idW, 'Market Review', 'Review Author', '1.0.0', NOTIFY),
      'rev-1.1.0.zip': pluginArchive(idW, 'Market Review', 'Review Author', '1.1.0', NET),
      'rev-1.2.0.zip': pluginArchive(idW, 'Market Review', 'Rev\u0456ew Author', '1.2.0', NET),
      'night-2.1.0.zip': themeArchive(idT, 'Market Night', 'Halvard Quill', '2.1.0'),
      'bad-2.0.0.zip': pluginArchive(idR, 'Bad Helper', 'Unknown Publisher', '2.0.0', NOTIFY),
      'built-1.0.0.zip': pluginArchive(idE, 'Market Built In', 'Bundled Author', '1.0.0', NOTIFY),
      'cat-1.0.0.zip': themeArchive(BUNDLED_THEME, 'Catppuccin themes', 'Catppuccin', '1.0.0'),
    };
    // Screenshot fixtures (SHOTS 4B.3): Alpha has two good ones and a tampered one (served with wrong bytes); Update has one of exactly 1 MiB (the
    // host's cap: the base64 data URL is 1,398,104 chars); Review has five. The others carry none. Every version of a listing carries its shots.
    const SHOT_XSS = '<img src=x onerror="window.__xss=1">';
    type ShotFx = { name: string; bytes: Buffer; w: number; h: number; caption: string; mode?: string };
    const mkShot = (w: number, hh: number, rgb: [number, number, number], caption: string, padTo = 0, mode?: string): ShotFx => {
      const bytes = testPng(w, hh, rgb, padTo);
      return { name: `${sha(bytes)}.png`, bytes, w, h: hh, caption, ...(mode ? { mode } : {}) };
    };
    const shotsA = [mkShot(640, 360, [40, 70, 110], SHOT_XSS), mkShot(640, 360, [90, 60, 100], 'The second view'), mkShot(640, 360, [50, 100, 80], 'A file that does not match', 0, 'wrong')];
    const shotsU = [mkShot(320, 320, [120, 60, 60], 'One screenshot of exactly 1 MiB', 1_048_576)];
    const shotsW = [[40, 70, 110], [90, 60, 100], [51, 101, 81], [120, 80, 40], [70, 70, 130]].map((c, n) => mkShot(640, 360, c as [number, number, number], `View ${n + 1}`));
    const shotsOf: Record<string, ShotFx[]> = { [idA]: shotsA, [idU]: shotsU, [idW]: shotsW };
    // names are content hashes: two fixtures with the same colour would share one served file and one mode

    const shotFiles: Record<string, { data: string; mode?: string }> = Object.fromEntries([...shotsA, ...shotsU, ...shotsW].map(x => [x.name, { data: x.bytes.toString('base64'), ...(x.mode ? { mode: x.mode } : {}) }]));
    type Ver = { version: string; archive: string; perms?: Record<string, unknown>; changes?: string; engines?: string };
    const versions = (vs: Ver[], shots?: ShotFx[]) => vs.map(v => ({ version: v.version, released: '2026-10-01', changes: v.changes ?? '', archive: { url: `${fake.base}/v1/archives/${v.archive}`, sha256: sha(archives[v.archive]), size: archives[v.archive].length }, engines: v.engines ?? '^1.0.0', permissions: v.perms ?? NOTIFY,
      ...(shots ? { screenshots: shots.map(x => ({ url: `${fake.base}/v1/shots/${x.name}`, sha256: x.name.slice(0, 64), size: x.bytes.length, width: x.w, height: x.h, caption: x.caption })) } : {}) }));
    const listing = (id: string, name: string, author: string, summary: string, cats: string[], vs: Ver[], extra: Record<string, unknown> = {}) =>
      ({ id, type: 'plugin', name, author, summary, description: summary, categories: cats, source: null, versions: versions(vs, shotsOf[id]), ...extra });
    const base = Math.floor((Date.now() - 3 * 3_600_000) / 1000) * 1000; // every generated instant is in the past, one second apart
    let genN = 0;
    let withUpdates = false;
    let withMore = false;      // Market Update lists 1.2.0 (an update on offer while the index states change)
    let revokeBuiltIn = false; // the built-in listing's versions are revoked
    let lookalikeW = false;    // Market Review lists 1.2.0 under an author that only looks like the installed one (the Cyrillic i of "Review")
    let revokeInstalled = false; // the installed Market Update 1.1.0 is revoked, its fix 1.2.0 listed
    let fixReview = false;     // Market Update also lists 1.3.0, which asks for more: the revoked plugin's fix needs a review
    let fixAlike = false;      // Market Update also lists 1.2.5 under an author that only looks like the installed one (the Cyrillic a of "Update"): the revoked plugin's fix needs a review
    let changedW = false;      // Market Review lists 1.2.0 under another author, not a look-alike one (the tag "changed")
    let withQuiet = false;     // a listing that asks for no permissions
    let withOptional = false;  // a listing with optional items (optional permissions)
    let growW = false;         // Market Review's look-alike 1.2.0 listing also asks for a second host (the archive is not fetched meanwhile)
    let bundledTheme = false;  // a theme listing of the bundled theme package
    type Sc = { generated?: string; expiresIn?: number; expiresAt?: number; headStatus?: number; signWith?: string; catalogMode?: string; catalogSchema?: number };
    const scen = (o: Sc = {}): unknown => {
      const generated = o.generated ?? stamp(base + ++genN * 1000);
      const plugins = [
        listing(idA, 'Market Alpha', 'Alpha Author', XSS, ['intel'], [{ version: '1.0.0', archive: 'alpha-1.0.0.zip', perms: NET, changes: CHANGES }], { source: SRC_A }),
        listing(idB, 'Market Beta', 'Beta Author', 'A plugin whose download does not match.', ['tools'], [{ version: '1.0.0', archive: 'beta-1.0.0.zip' }]),
        listing(idS, 'Market Stall', 'Stall Author', 'A plugin whose download never ends.', ['tools'], [{ version: '1.0.0', archive: 'stall-1.0.0.zip' }]),
        listing(idU, 'Market Update', fixAlike ? 'Upd\u0430te Author' : 'Update Author', 'A plugin with a plain update.', ['industry'], [...(fixReview ? [{ version: '1.3.0', archive: 'upd-1.3.0.zip', perms: NET }] : []), ...(fixAlike ? [{ version: '1.2.5', archive: 'upd-1.2.5.zip' }] : []), ...(withMore ? [{ version: '1.2.0', archive: 'upd-1.2.0.zip' }] : []), ...(withUpdates ? [{ version: '1.1.0', archive: 'upd-1.1.0.zip' }] : []), { version: '1.0.0', archive: 'upd-1.0.0.zip' }]),
        listing(idW, 'Market Review', lookalikeW ? 'Rev\u0456ew Author' : changedW ? 'Other Author' : 'Review Author', 'A plugin whose update asks for more.', ['fleet'], [...(changedW ? [{ version: '1.2.1', archive: 'rev-1.2.0.zip', perms: NET }] : []), ...(lookalikeW ? [{ version: '1.2.0', archive: 'rev-1.2.0.zip', perms: growW ? NET2 : NET }] : []), ...(withUpdates ? [{ version: '1.1.0', archive: 'rev-1.1.0.zip', perms: NET }] : []), { version: '1.0.0', archive: 'rev-1.0.0.zip' }]),
        { id: idT, type: 'theme', name: 'Market Night', author: 'Halvard Quill', summary: 'Four soft colour sets.', description: 'Four soft colour sets.', categories: ['themes'], source: null, versions: versions([{ version: '2.1.0', archive: 'night-2.1.0.zip' }]).map(v => ({ ...v, engines: undefined, permissions: undefined })) },
        listing(idR, 'Bad Helper', 'Unknown Publisher', 'Tracks ISK per hour.', ['tools'], [{ version: '2.0.0', archive: 'bad-2.0.0.zip' }]),
        listing(idE, 'Market Built In', 'Bundled Author', 'Comes with the app.', ['fitting'], [{ version: '1.0.0', archive: 'built-1.0.0.zip' }]),
        ...(withQuiet ? [listing(idQ, 'Market Quiet', 'Quiet Author', 'Asks for nothing.', ['tools'], [{ version: '1.0.0', archive: 'beta-1.0.0.zip', perms: {} }])] : []),
        ...(withOptional ? [listing(idO, 'Market Optional', 'Optional Author', 'Runs without some.', ['tools'], [{ version: '1.0.0', archive: 'beta-1.0.0.zip', engines: '^1.17.0', perms: { notifications: true, optional: { network: ['https://images.example.com'], clipboard: ['read'] } } }])] : []),
        ...(bundledTheme ? [{ id: BUNDLED_THEME, type: 'theme', name: 'Catppuccin themes', author: 'Catppuccin', summary: 'Soft pastel colours.', description: 'Soft pastel colours.', categories: ['themes'], source: null, versions: versions([{ version: '1.0.0', archive: 'cat-1.0.0.zip' }]).map(v => ({ ...v, engines: undefined, permissions: undefined })) }] : []),
      ];
      const files: Record<string, { data: string; mode?: string }> = {};
      for (const [n, b] of Object.entries(archives)) files[n] = { data: b.toString('base64'), ...(n === 'beta-1.0.0.zip' ? { mode: 'wrong' } : n === 'stall-1.0.0.zip' ? { mode: 'stall' } : {}) };
      return { index: {
        head: { schema: 1, generated, expires: stamp(o.expiresAt ?? (Date.parse(generated) + (o.expiresIn ?? 60 * 86_400_000))) },
        catalog: { schema: o.catalogSchema ?? 1, generated, plugins, revoked: [{ id: idR, versions: '*', reason: 'It asked for scopes it did not use.', date: '2026-10-12' }, ...(revokeBuiltIn ? [{ id: idE, versions: '*', reason: 'A broken build.', date: '2026-10-20' }] : []), ...(revokeInstalled ? [{ id: idU, versions: ['1.1.0'], reason: 'A broken build.', date: '2026-10-21' }] : [])] },
        archives: files, shots: shotFiles, ...(o.headStatus ? { headStatus: o.headStatus } : {}), ...(o.signWith ? { signWith: o.signWith } : {}), ...(o.catalogMode ? { catalogMode: o.catalogMode } : {}),
      } };
    };

    // ---- the profile: a cached verified list and "Check for updates" off (the checks-off state comes first), a bundled copy of the built-in listing -------------------
    const userData = app.getPath('userData');
    const installedDir = path.join(userData, 'plugins', 'installed');
    fs.mkdirSync(installedDir, { recursive: true });
    // The profile outlives a run and every run adds its own theme package (a run-unique id): the ones earlier runs left go first, or after 16 runs
    // the package cap answers theme_full here and in every later mode on this profile. Only this mode's test ids are touched.
    const themesRoot = themesDir();
    for (const n of fs.existsSync(themesRoot) ? fs.readdirSync(themesRoot) : []) if (n.startsWith('dev.evecyno.test.mpt')) fs.rmSync(path.join(themesRoot, n), { recursive: true, force: true });
    const bundledRoot = mkTemp('evecyno-mp-bundled-');
    {
      const dst = path.join(bundledRoot, idE);
      fs.cpSync(path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.ui2'), dst, { recursive: true });
      const mf = path.join(dst, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(mf, 'utf8')) as Record<string, unknown>;
      m.id = idE; m.name = 'Market Built In'; m.version = '1.0.0'; m.author = 'Bundled Author'; m.permissions = NOTIFY;
      fs.writeFileSync(mf, JSON.stringify(m, null, 2));
    }
    process.env.EVECYNO_TEST_INDEX_URL = `${fake.base}/v1/index.json`;
    const updatesFile = path.join(updaterStateDir(userData, TEST_BUILD), 'updates.json');
    fs.mkdirSync(path.dirname(updatesFile), { recursive: true });
    fs.rmSync(updatesFile, { force: true });
    fs.rmSync(path.join(marketDir(userData), 'shots'), { recursive: true, force: true }); // no screenshot cached from an earlier run
    await fake.control(scen()); await fake.clear();
    {
      const seed = new MarketClient(appMarketDeps({ version: app.getVersion(), userData, testBuild: TEST_BUILD, env: process.env }));
      seed.load();
      const s = await seed.checkNow();
      seed.stop();
      ck('UI-mp-seed', s.phase === 'ok', JSON.stringify(s));
      // The last check of the earlier run failed the trust chain (state.json keeps `blocked`; here a
      // catalog that did not parse), and this run starts with "Check for updates" off: the host's gate stays closed, so the
      // page must not offer Install.
      ck('UI-mp-seed-block', new MarketStateFile(path.join(marketDir(userData), 'state.json')).patch({ blocked: 'bad_index' }));
    }
    fs.writeFileSync(updatesFile, JSON.stringify({ check: false }));
    await fake.clear();

    const opened: string[] = [];
    const h = await start({ hidden: false, dirs: [bundledRoot, installedDir], installedDir, openExternal: async (url: string) => { opened.push(url); } });
    const wc = () => h.mainWindow.hostView()?.webContents;
    const q = <T>(js: string) => page<T>(h, js);
    const gq = <T>(js: string): Promise<T> => { const w = wc(); return w ? w.executeJavaScript(js, true) as Promise<T> : Promise.reject(new Error('no host page')); }; // with a user activation: a real click
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const clickG = (sel: string, nth = 0) => gq<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const click0 = (sel: string, nth = 0) => q<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`); // no activation
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const hostCall = <T>(m: string, p: unknown = {}) => q<{ ok: boolean; v: T; code?: string }>(`window.evecyno.call(${J(m)}, ${J(p)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code }))`);
    const hostCallG = <T>(m: string, p: unknown = {}) => gq<{ ok: boolean; v: T; code?: string }>(`window.evecyno.call(${J(m)}, ${J(p)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code }))`);
    const tagText = () => text1('.mp-bar .tag');
    const cardJs = (name: string) => `[...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === ${J(name)})`;
    const cardQ = <T>(name: string, expr: string) => q<T>(`(() => { const c = ${cardJs(name)}; return c ? (${expr}) : null; })()`);
    const cardTxt = (name: string, sel: string) => cardQ<string>(name, `c.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const cardTxts = (name: string, sel: string) => cardQ<string[]>(name, `[...c.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const cardClick = (name: string, inner?: string, gesture = false) => (gesture ? gq : q)<boolean>(`(() => { const c = ${cardJs(name)}; const e = c && (${inner ? `c.querySelector(${J(inner)})` : 'c'}); if (!e) return false; e.click(); return true; })()`);
    const names = () => texts('.main .tscroll .pc .pn');
    const PG = '.pg > div:last-child';
    const BOX = `${PG} > .slab:first-child`;
    const win = h.main()!;
    const sizeTo = async (w: number, hh: number, mode: string): Promise<boolean> => {
      win.setBounds({ x: 100, y: 100, width: w, height: hh });
      return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win').dataset.mode`)) === mode);
    };
    // The calls that install, update or open a page, as the server sees them: with the page's activation flag.
    const handlers = (h.server as unknown as { handlers: Map<string, (p: unknown, w: number, s: number, meta: { gesture: boolean }) => unknown> }).handlers;
    const attempts: { m: string; gesture: boolean; id: string; force: boolean }[] = [];
    for (const m of ['market.install', 'market.update', 'market.openSource', 'market.report', 'plugin.report']) {
      const fn = handlers.get(m)!;
      handlers.set(m, (p, w, s, meta) => { const o = (p ?? {}) as { id?: unknown; force?: unknown }; attempts.push({ m, gesture: meta.gesture, id: String(o.id), force: o.force === true }); return fn(p, w, s, meta); });
    }
    // How often the page read the marketplace's view and a listing (a state change of a plugin must not make it read them again)
    const reads = { view: 0, entry: 0 };
    for (const [m, k] of [['market.view', 'view'], ['market.entry', 'entry']] as const) {
      const fn = handlers.get(m)!;
      handlers.set(m, (p, w, s, meta) => { reads[k]++; return fn(p, w, s, meta); });
    }
    let deliberate = 0; // the calls without a gesture the test makes on purpose
    const archiveGets = async () => (await fake.log()).filter(r => r.path.includes('/archives/')).length;
    const dlg = () => texts('.dlg-f .btn');
    const dlgClick = (label: string) => gq<boolean>(`(() => { const b = [...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    const promptShown = async (id: string): Promise<boolean> => { const ok = await until(15_000, () => h.prompts.current()?.pluginId === id) && await until(5_000, () => exists('.scrim .dlg')); await sleep(650); return ok; }; // a new dialog ignores its buttons for 500 ms
    const quiet = () => until(10_000, async () => h.prompts.current() === null && !(await exists('.scrim')));
    const openMarket = async (): Promise<boolean> => { await click0('.top .ib[title="Marketplace"]'); return until(8_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0); };
    const openPage = async (name: string, id: string): Promise<boolean> => { await cardClick(name); return until(8_000, async () => (await route()) === `market:${id}` && (await exists('.pg h1'))); };
    const backToList = async (): Promise<boolean> => { await click0('.pg .crumb span'); return until(5_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0); };
    const viewOf = async (id: string) => (await hostCall<{ cards: { id: string; installed: string | null; update: string | null; permSummary: string }[] }>('market.view')).v.cards.find(c => c.id === id);
    const snap = async (): Promise<string> => J({ tag: await tagText(), over: await exists('.main .mp-over'), overT: await text1('.mp-over p'), dis: await count('.main .pc .ft .btn.dis'), titles: await q<string[]>(`[...document.querySelectorAll('.main .pc .ft .btn.dis')].map(b => b.title)`),
      note: await text1('.main .note span'), banner: await text1('.main .banner span'), bannerB: await text1('.main .banner b'), scroll: await exists('.main .tscroll.scroll'), inert: await q<boolean>(`document.querySelector('.mp-dim')?.inert === true`), dim: await count('.mp-dim .pc') });
    const checkNow = async (sc: Sc, tag: string, ms = 8_000): Promise<boolean> => { await fake.control(scen(sc)); await hostCall('market.check'); return until(ms, async () => (await tagText()) === tag); };
    /** The Install buttons that can be pressed (Beta and Stall once the theme package is added; 6 before anything is installed) are off, with the reason as their title. */
    const offDis = async (why: string, n = 2): Promise<boolean> => (await count('.main .pc .ft .btn.dis')) === n && (await count('.main .pc .ft .btn.sm.g')) === 0
      && (await q<string[]>(`[...document.querySelectorAll('.main .pc .ft .btn.dis')].map(b => b.title)`)).every(t => t === `Install is off: ${why}`);
    /** A key press on the first match with a user activation (`repeat`: a held key's repeat). */
    const keyG = (sel: string, key: string, repeat = false) => gq<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(key)}, repeat: ${repeat}, bubbles: true, cancelable: true })); return true; })()`);
    /** The first button of the page's box: its text, whether it is drawn off, and why. */
    const updBtn = () => q<{ t: string; dis: boolean; aria: string | null; title: string } | null>(`(() => { const b = document.querySelector(${J(`${BOX} .inst-b .btn`)}); return b ? { t: b.textContent.trim(), dis: b.classList.contains('dis'), aria: b.getAttribute('aria-disabled'), title: b.title } : null; })()`);
    const n$ = (m: string, gesture?: boolean) => attempts.filter(a => a.m === m && (gesture === undefined || a.gesture === gesture)).length;
    /**
     * Holds the answer of a host method until `release()`: `calls()` counts what reached the host meanwhile. With `through` the held call then runs the
     * product's handler; without, it answers nothing (a stand-in that never installs or updates anything). `release()` puts the handler back.
     */
    const holdCalls = (m: string, through: boolean) => {
      const real = handlers.get(m)!;
      let open: () => void = () => {};
      const gate = new Promise<void>(r => { open = r; });
      let n = 0;
      handlers.set(m, (p, w, s, meta) => { n++; return gate.then(() => (through ? real(p, w, s, meta) : undefined)); });
      return { calls: () => n, release: (): void => { handlers.set(m, real); open(); } };
    };

    ck('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    await sizeTo(1280, 800, 'g3');
    // The bundled copy asks only for notifications, a pre-grant kind: its first start settles with no question (it is
    // not disabled; it stays stopped until its view is opened), and its stored grant holds the kind. (Before pre-grants that start showed the plugin host's prompt,
    // answered here with Allow.)
    const settledE = (): boolean => { const s = h.host.registry.state(idE); return (s === 'stopped' || s === 'running') && h.host.grants.get(idE)?.granted.flags.notifications === true; };
    ck('UI-mp-builtin-pregranted', await until(15_000, settledE)
      && !(await until(1_500, () => h.prompts.current()?.pluginId === idE)) && await quiet(),
      J([h.host.registry.state(idE), h.host.grants.get(idE)?.granted.flags, h.prompts.current()?.pluginId]));
    ck('UI-mp-no-calls-before-open', attempts.length === 0 && opened.length === 0 && await archiveGets() === 0);

    // ---- UI-entry-visible: a verified list is held (the cached one), so every entry point shows and leads to the Marketplace -------------------------------
    const shownJs = (sel: string) => `(() => { const e = document.querySelector(${J(sel)}); return !!e && !e.hidden && e.getBoundingClientRect().width > 0; })()`;
    const home = async (): Promise<boolean> => { await click0('.rail .ri.host[title="Home"]'); return until(5_000, async () => (await route()) === 'home' && (await exists('.tscroll .tiles'))); };
    const palette = async (): Promise<boolean> => { await q(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true })); true`); return until(5_000, () => exists('.pal input')); };
    const palClose = async (): Promise<void> => { await q(`document.querySelector('.scrim')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); true`); await until(3_000, async () => !(await exists('.pal'))); };
    const palType = (t: string) => q<boolean>(`(() => { const i = document.querySelector('.pal input'); i.value = ${J(t)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const searchValue = () => q<string | null>(`document.querySelector('.mp-bar .search input')?.value ?? null`);
    ck('UI-entry-visible-chrome', await until(5_000, () => q<boolean>(`${shownJs('.top .ib[title="Marketplace"]')} && ${shownJs('.rail .ri.host[title="Marketplace"]')}`)));
    ck('UI-entry-visible-add-tile', await home() && await until(5_000, () => q<boolean>(shownJs('.tscroll .tile.add'))));
    ck('UI-entry-add-tile-click', await click0('.tscroll .tile.add') && await until(8_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0), String(await route()));
    ck('UI-entry-rail-click', await home() && await click0('.rail .ri.host[title="Marketplace"]') && await until(8_000, async () => (await route()) === 'market'));
    // the palette: a Marketplace row among the host rows, found by its name; its footer link carries what was typed into the Marketplace search as text
    await home();
    ck('UI-entry-palette-row', await palette() && await q<boolean>(`[...document.querySelectorAll('.pal .pr')].some(r => /Marketplace/.test(r.textContent)) && ${shownJs('.pal .pf > :last-child')}`));
    await palType('market');
    await sleep(300);
    const selected = () => q<string>(`document.querySelector('.pal .pr.sel b')?.textContent.trim() ?? ''`);
    for (let i = 0; i < 30 && (await selected()) !== 'Marketplace'; i++) await q(`document.querySelector('.pal input').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); true`);
    ck('UI-entry-palette-find', (await selected()) === 'Marketplace' && await q<boolean>(`document.querySelector('.pal .pr.sel').closest('.scroll').querySelectorAll('.pg').length > 0`));
    await q(`document.querySelector('.pal input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); true`);
    ck('UI-entry-palette-run', await until(8_000, async () => (await route()) === 'market') && await until(3_000, async () => !(await exists('.pal'))) && (await searchValue()) === '', String(await route()));
    const EVIL = '<img src=x onerror=window.__xss=1>';
    await home();
    ck('UI-entry-palette-browse', await palette() && await palType(EVIL) && await until(3_000, () => q<boolean>(`document.querySelectorAll('.pal .pr').length === 0`)) && await click0('.pal .pf > :last-child')
      && await until(8_000, async () => (await route()) === 'market' && (await searchValue()) === EVIL), J([await route(), await searchValue()]));
    ck('UI-entry-palette-text-only', (await count('.main .mp-bar img')) === 0 && (await count('.main img')) === 0 && !(await q<boolean>('window.__xss === 1')) && (await text1('.main .empty p')) === `No plugin matches “${EVIL}”.`, await text1('.main .empty p'));
    await q(`(() => { const i = document.querySelector('.mp-bar .search input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    // Enter in the palette with nothing found browses with the typed text too
    await home();
    ck('UI-entry-palette-enter', await palette() && await palType('zzz-nothing') && await until(3_000, () => q<boolean>(`document.querySelectorAll('.pal .pr').length === 0`))
      && await q<boolean>(`(document.querySelector('.pal input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), true)`) && await until(8_000, async () => (await route()) === 'market' && (await searchValue()) === 'zzz-nothing'));
    await q(`(() => { const i = document.querySelector('.mp-bar .search input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    // the empty Home's button (a made-up empty list; the real one is put back)
    await home();
    const realHome = (await hostCall<unknown[]>('home.list')).v;
    h.server.emit('home.changed', [], 'main');
    ck('UI-entry-empty-home', await until(5_000, () => q<boolean>(`${shownJs('.main .empty .btn')} && document.querySelector('.main .empty .btn').textContent.trim() !== ''`)) && await click0('.main .empty .btn') && await until(8_000, async () => (await route()) === 'market'));
    h.server.emit('home.changed', realHome as never, 'main');
    ck('UI-entry-empty-home-back', await home() && await until(5_000, () => exists('.tscroll .tiles')));
    // losing the list (not the case here: a verified list stays held) is covered in ui-home with a made-up `market.changed`

    // ---- a block kept across a restart: checks off, the cached list, the gate closed by the earlier run's failed verify ---------
    ck('UI-mp-open', await openMarket() && (await count('.main .tscroll .pc')) === 8 && (await count('.top .ib[title="Marketplace"].on')) === 1, `${await route()} ${await count('.main .pc')}`);
    const v0 = (await hostCall<{ gate: string; checksOn: boolean; state: { phase: string } }>('market.view')).v;
    ck('UI-mp-persisted-block', v0.gate === 'bad_index' && v0.checksOn === false && v0.state.phase === 'idle' && (await tagText()) === 'Plugin list not verified'
      && (await text1('.main .banner b')) === 'The newest plugin list could not be verified.' && await offDis('the plugin list could not be verified', 6) && !(await exists('.main .mp-over')), J([v0, await snap()]));
    // a click on the card's disabled Install opens the page (the card's own action), whose Install is off with the reason; no install
    ck('UI-mp-persisted-block-page', await cardClick('Market Alpha', '.ft .btn', true) && await until(8_000, async () => (await route()) === `market:${idA}` && (await exists('.pg h1')))
      && (await exists(`${BOX} .btn.lg.dis`)) && (await text1(`${BOX} .stl.bad`)) === 'Install is off: the plugin list could not be verified' && !(await exists(`${BOX} .btn.lg.p`)), await text1(`${BOX} .stl`));
    await clickG(`${BOX} .btn.lg.dis`); await sleep(300);
    ck('UI-mp-no-calls-at-start', attempts.length === 0 && opened.length === 0 && await archiveGets() === 0 && !(await fake.log()).some(r => r.path.includes('/v1/shots/')), JSON.stringify(attempts));
    await backToList();
    // checks on again: one check verifies a list that expires soon, and the block lifts
    fs.rmSync(updatesFile, { force: true });
    const soon = Date.now() + 30_000;
    await fake.control(scen({ expiresAt: soon }));
    ck('UI-mp-check', (await hostCall<{ phase: string }>('market.check')).v.phase === 'ok' && await until(5_000, async () => (await tagText()) === 'Signed index verified')
      && (await hostCall<{ gate: string }>('market.view')).v.gate === 'open', await tagText());

    // ---- Update checks off, the list while its head has not expired; the expiry state at that instant, without a reload -------------------
    // the switch changes (main.ts: the app updater's setCheck; a --test= mode has none, so the test tells the client): the checks-off state comes and goes on
    // the event alone, with no reload and no navigation
    fs.writeFileSync(updatesFile, JSON.stringify({ check: false }));
    h.market.checkChanged();
    ck('UI-mp-ms4-event', await until(5_000, async () => (await tagText()) === 'Update checks are off') && (await route()) === 'market', J([await tagText(), await route()]));
    fs.rmSync(updatesFile, { force: true });
    h.market.checkChanged();
    ck('UI-mp-ms4-event-gone', await until(8_000, async () => (await tagText()) === 'Signed index verified') && !(await exists('.main .note')), J([await tagText(), await text1('.main .note span')]));
    fs.writeFileSync(updatesFile, JSON.stringify({ check: false }));
    h.market.checkChanged();
    ck('UI-mp-states-checks-off', await until(5_000, async () => (await tagText()) === 'Update checks are off') && (await tagText()) === 'Update checks are off' && (await text1('.main .note span')) === 'Update checks are off, so this list is not refreshed. Turn them on in Settings > Updates.'
      && (await count('.main .pc .ft .btn.sm.g')) === 6 && (await count('.main .pc .ft .btn.dis')) === 0 && !(await exists('.main .mp-over')) && (await exists('.main .tscroll.scroll')), J([await tagText(), Date.now() < soon]));
    // "Check now" is off with the reason as its title while update checks are off
    ck('UI-mp-checknow-off', await q<boolean>(`(() => { const b = document.querySelector('.mp-bar .btn'); return !!b && b.textContent.trim() === 'Check now' && b.classList.contains('dis') && b.getAttribute('aria-disabled') === 'true' && b.title === 'Update checks are off. Turn them on in Settings > Updates.'; })()`));
    ck('UI-mp-ms4-to-ms3', await until(45_000, async () => (await tagText()) === 'Plugin list out of date') && Date.now() >= soon - 1_000 && await offDis('the plugin list is out of date', 6)
      && (await text1('.main .note span')).startsWith('The plugin list is out of date (signed '), await snap());
    fs.rmSync(updatesFile, { force: true });
    await fake.control(scen());
    ck('UI-mp-check-fresh', (await hostCall<{ phase: string }>('market.check')).v.phase === 'ok' && await until(5_000, async () => (await tagText()) === 'Signed index verified') && (await count('.main .pc .ft .btn.sm.g')) === 6, await snap());

    // "Check now". Right after a good check it is off for 30 s and a press sends nothing; after a failed check it is on, the press checks
    // once (the host answers with the held state otherwise), and the line names the result
    const barBtn = (): Promise<{ dis: boolean; aria: string | null; title: string; label: string } | null> => q(`(() => { const b = document.querySelector('.mp-bar .btn'); return b ? { dis: b.classList.contains('dis'), aria: b.getAttribute('aria-disabled'), title: b.title, label: b.textContent.trim() } : null; })()`);
    let nManual = 0;
    const origCheckNow = h.market.checkNow.bind(h.market);
    h.market.checkNow = () => { nManual++; return origCheckNow(); };
    ck('UI-mp-checknow-cooldown', await until(5_000, async () => { const b = await barBtn(); return !!b && b.label === 'Check now' && b.dis && b.aria === 'true' && b.title === 'Checked a moment ago. You can check again in 30 seconds.'; }), J(await barBtn()));
    ck('UI-mp-checknow-cooldown-click', await click0('.mp-bar .btn') && (await sleep(400), nManual) === 0 && !(await exists('.mp-bar [data-ck]')), String(nManual));
    ck('UI-mp-checknow-failed-first', await checkNow({ headStatus: 503 }, 'Plugin list not reachable'), await tagText());
    const nFailed = nManual;
    await fake.control(scen());
    ck('UI-mp-checknow-on-after-failure', await until(5_000, async () => { const b = await barBtn(); return !!b && !b.dis && b.aria === null && b.title === ''; }), J(await barBtn()));
    ck('UI-mp-checknow-press', await click0('.mp-bar .btn') && await until(10_000, async () => (await tagText()) === 'Signed index verified' && /^Checked just now\. (Nothing new\.|\d+ updates? found\.)$/.test(await text1('.mp-bar [data-ck]') ?? '')) && nManual === nFailed + 1, `${nManual} ${nFailed} ${await text1('.mp-bar [data-ck]')}`);
    ck('UI-mp-checknow-after-press', await until(5_000, async () => { const b = await barBtn(); return !!b && b.dis && b.title.startsWith('Checked a moment ago'); }) && await click0('.mp-bar .btn') && (await sleep(400), nManual) === nFailed + 1, J(await barBtn()));
    h.market.checkNow = origCheckNow;

    // ---- A `market.view` answer the page asked for before a `market.changed` arrives after that event: the page keeps the newer view ----
    {
      const realView = handlers.get('market.view')!;
      let release: () => void = () => {};
      const gate = new Promise<void>(r => { release = r; });
      let held = 0;
      // the answer is the view as it is when asked, handed over only once `gate` opens
      handlers.set('market.view', (p, w, s, meta) => { const v = realView(p, w, s, meta); held++; return gate.then(() => v); });
      await q(`(() => { window.__tags = []; const rec = () => { const t = document.querySelector('.mp-bar .tag')?.textContent.trim() ?? ''; if (window.__tags[window.__tags.length - 1] !== t) window.__tags.push(t); };
        window.__tagObs = new MutationObserver(rec); window.__tagObs.observe(document.querySelector('.main'), { subtree: true, childList: true, characterData: true }); rec(); return true; })()`);
      const u = (await hostCall<unknown>('market.updates')).v;
      h.server.emit('market.updates.changed', u as never, 'main'); // the page reads everything again: its market.view call waits at the gate
      const asked = await until(5_000, () => Promise.resolve(held === 1));
      const newer = await checkNow({ catalogMode: 'wrong' }, 'Plugin list not verified'); // the host's market.changed: drawn at once
      release();
      await sleep(800);
      handlers.set('market.view', realView);
      const tags = await q<string[]>(`(() => { window.__tagObs.disconnect(); return window.__tags; })()`);
      const at = tags.indexOf('Plugin list not verified');
      ck('UI-mp-view-race', asked && newer && at >= 0 && tags.slice(at).every(t => t === 'Plugin list not verified') && (await tagText()) === 'Plugin list not verified', J({ held, tags }));
      ck('UI-mp-view-race-recover', await checkNow({}, 'Signed index verified'), await tagText());
    }

    // ---- UI-mp-list  ----------------------------------------------------------------------------------------------------------------------------
    const sorted = ['Bad Helper', 'Market Alpha', 'Market Beta', 'Market Built In', 'Market Night', 'Market Review', 'Market Stall', 'Market Update'];
    ck('UI-mp-list', J(await names()) === J(sorted) && (await text1('.ph .meta span')) === '8 plugins' && (await text1('.ph h1')) === 'Plugins' && (await text1('.ph .eb')) === 'Marketplace'
      && (await exists('.mp-bar .tag.ice')) && (await text1('.mp-bar .note2:not([data-ck])')) === 'Feedback: Discord #plugins' && (await texts('.cats .cat'))[0] === 'All'
      && J((await texts('.cats .cat')).slice(1).sort()) === J(['Fitting', 'Fleet', 'Industry', 'Intel', 'Themes', 'Tools']) && (await count('.cats .cat.on')) === 1 && (await exists('.main .tscroll.scroll .tiles.g3')), J(await texts('.cats .cat')));
    // With the rail open, no control of the list (and, below, of the detail page) leaves its card
    const railCards = async (name: string): Promise<void> => {
      const rail = () => q<boolean>(`document.querySelector('.rail').classList.contains('open')`);
      const flip = () => click0('.rail .ri.rail-toggle', 0);
      await flip();
      const opened = await until(5_000, rail);
      const bad: string[] = [];
      for (const [w, hh] of [[960, 600], [1200, 800]] as const) {
        win.setBounds({ x: 100, y: 100, width: w, height: hh });
        await sleep(700);
        bad.push(...(await q<string[]>(CARD_OVERFLOW)).map(x => `${w}: ${x}`));
      }
      await flip();
      ck(name, opened && await until(5_000, async () => !(await rail())) && await sizeTo(1280, 800, 'g3') && bad.length === 0, J(bad));
    };
    await railCards('UI-mp-rail-cards-list');
    const alphaView = await viewOf(idA);
    // the short tags of the design ("2 hosts", "all characters"), from the host (permTags), never the permission titles
    ck('UI-mp-card', (await cardTxt('Market Alpha', '.by')) === 'Alpha Author · v1.0.0' && J(await cardTxts('Market Alpha', '.perms .tag')) === J(['1 host', 'notifications'])
      && J((alphaView as unknown as { permTags: string[] }).permTags) === J(['1 host', 'notifications']) && (await cardTxt('Market Alpha', '.ft .btn')) === 'Install'
      && (await cardTxt('Market Alpha', '.ft .asof')) === 'signed', J(await cardTxts('Market Alpha', '.perms .tag')));
    // listing strings are text, never markup
    ck('UI-mp-text-only', (await cardTxt('Market Alpha', 'p')) === XSS && (await count('.main img')) === 0 && (await count('.main .pc b')) === 0 && !(await q<boolean>('window.__xss === 1')));
    await click0('.cats .cat', 5);
    ck('UI-mp-chips', J(await names()) === J(['Bad Helper', 'Market Beta', 'Market Stall']) && (await count('.cats .cat.on')) === 1 && (await text1('.cats .cat.on')) === 'Tools', J(await names()));
    await click0('.cats .cat', 0);
    ck('UI-mp-chips-all', (await names()).length === 8);

    // ---- UI-mp-search ------------------------------------------------------------------------------------------------------------------------------
    const type = (s: string) => q<boolean>(`(() => { const i = document.querySelector('.mp-bar .search input'); i.value = ${J(s)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await type('alp');
    ck('UI-mp-search', J(await names()) === J(['Market Alpha']));
    // The field is the design's own markup (`input.mp-in`, type=search, aria-label "Search plugins"), not a repo-only input with an inline style
    ck('UI-r5-search-markup', await q<boolean>(`(() => { const i = document.querySelector('.mp-bar .search > input'); return !!i && i.classList.contains('mp-in') && i.type === 'search' && i.getAttribute('aria-label') === 'Search plugins' && i.placeholder === 'Search'
      && !i.hasAttribute('data-repo-only') && !i.hasAttribute('style') && document.querySelectorAll('.mp-bar input').length === 1; })()`));
    // 2026-11-10: at the smallest window (960 px) the placeholder is not cut ("Search plu" before): it is one word, and its text fits the field, in every theme (the field's own width against the placeholder's text, set in the field's font)
    {
      const THEMES = ['cyno', `pkg:${BUNDLED_THEME}/latte`, `pkg:${BUNDLED_THEME}/mocha`];
      const added = !h.themes.list().some(p => p.id === BUNDLED_THEME);
      if (added) await h.appearance.addBundled(BUNDLED_THEME);
      const sized = await sizeTo(960, 700, 'narrow');
      const fit: { theme: string; w: number; need: number }[] = [];
      for (const t of THEMES) {
        await h.appearance.set({ theme: t });
        await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === t);
        await sleep(200);
        fit.push({ theme: t, ...(await q<{ w: number; need: number }>(`(() => { const i = document.querySelector('.mp-bar .search > input'), cs = getComputedStyle(i), c = document.createElement('canvas').getContext('2d');
          c.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          return { w: Math.round(i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)), need: Math.ceil(c.measureText(i.placeholder).width) }; })()`)) });
      }
      ck('UI-mp-search-placeholder-960: at 960 px the search placeholder ("Search") is not clipped in Cyno, Latte and Mocha', sized && fit.length === 3 && fit.every(x => x.need > 20 && x.w >= x.need), J(fit));
      await h.appearance.set({ theme: 'cyno' });
      if (added) await h.appearance.remove(BUNDLED_THEME);
      await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === 'cyno');
      await sizeTo(1280, 800, 'g3');
    }
    // focus is the border (`.mp-bar .search:focus-within`, --c-focus), as .inp.f
    ck('UI-r5-search-focus', await q<boolean>(`(() => { const i = document.querySelector('.mp-bar .search > input'), s = i.closest('.search'); const probe = document.createElement('i'); probe.style.borderColor = 'var(--c-focus)'; document.body.append(probe);
      const want = getComputedStyle(probe).borderTopColor; probe.remove(); const before = getComputedStyle(s).borderTopColor; i.focus(); const after = getComputedStyle(s).borderTopColor; i.blur(); return before !== want && after === want; })()`));
    await type('fuel booster');
    ck('UI-mp-search-none', (await names()).length === 0 && (await text1('.main .empty p')) === 'No plugin matches “fuel booster”.' && (await text1('.ph .meta span')) === '8 plugins');
    await type('<script>window.__xss=1</script>');
    ck('UI-mp-search-text', (await text1('.main .empty p')) === 'No plugin matches “<script>window.__xss=1</script>”.' && (await count('.main img')) === 0 && !(await q<boolean>('window.__xss === 1')), await text1('.main .empty p'));
    await type('');
    ck('UI-mp-search-clear', (await names()).length === 8);

    // ---- UI-mp-page --------------------------------------------------------------------------------------------------------------------------------
    ck('UI-mp-open-page', await openPage('Market Alpha', idA));
    const entry = (await hostCall<{ lines: { title: string; detail: string; mono: string[] }[] }>('market.entry', { id: idA })).v;
    ck('UI-mp-page', (await text1('.pg h1')) === 'Market Alpha' && (await text1('.pg .crumb span:last-child')) === 'Market Alpha' && (await text1('.pg .by')) === 'by Alpha Author · v1.0.0 · updated 2026-10-01'
      && (await text1('.pg > div:first-child > p')) === XSS && (await count('.pg img:not(.mp-shots img)')) === 0 && (await count('.pg i:not(.mp-shots i)')) === 0 && await q<boolean>(`[...document.querySelectorAll('.pg .mp-shots img')].every(i => i.src.startsWith('data:image/'))`) && !(await q<boolean>('window.__xss === 1'))
      && (await text1('.pg > div:first-child .slab h4')) === 'What changed in 1.0.0' && (await text1('.pg > div:first-child .slab .gr')) === CHANGES
      && (await text1(`${BOX} .btn.lg.p`)) === 'Install' && (await text1(`${BOX} .note2`)) === 'Install opens the permission prompt. The plugin colour is assigned then.', await text1('.pg .by'));
    await railCards('UI-mp-rail-cards-page');
    // the gallery (4B.3): two shots load, the tampered one is a failed tile, the caption is text (alt) and never markup; at both widths
    const GT = '.pg .mp-shots-l .mp-shot';
    const galleryState = async (): Promise<string> => J(await q<unknown>(`(() => ({ n: document.querySelectorAll(${J(GT)}).length, imgs: [...document.querySelectorAll(${J(GT + ' img')})].map(i => ({ ok: i.complete && i.naturalWidth > 0, alt: i.alt, data: i.src.startsWith('data:image/png;base64,') })), failed: [...document.querySelectorAll(${J(GT + '.failed .mp-shot-t')})].map(e => e.textContent.trim()), xss: window.__xss === 1 }))()`));
    const galleryWant = J({ n: 3, imgs: [{ ok: true, alt: SHOT_XSS, data: true }, { ok: true, alt: 'The second view', data: true }], failed: ['Screenshot could not be loaded'], xss: false });
    ck('UI-mp-shots-alpha', await until(8_000, async () => (await galleryState()) === galleryWant), await galleryState());
    ck('UI-mp-shots-alpha-narrow', await sizeTo(960, 700, 'narrow') && await until(5_000, async () => (await galleryState()) === galleryWant) && await sizeTo(1280, 800, 'g3'), await galleryState());
    const reqs = await q<{ b: string; d: string; m: string }[]>(`[...document.querySelectorAll('.pg .req')].map(r => ({ b: r.querySelector('b').textContent, d: r.querySelector('.d')?.textContent ?? '', m: r.querySelector('.m')?.textContent ?? '' }))`);
    ck('UI-mp-page-lines', J(reqs.map(r => r.b)) === J(['Contact 1 server', 'Show notifications'])
      && J(reqs.map(r => r.d)) === J(['The plugin can send data to this server, and it sees what the plugin sends.', 'The plugin can show you notifications. They are shown by the host and always say which plugin sent them.'])
      && reqs[0].m.includes('api.example.com') && J(reqs.map(r => r.b)) === J(entry.lines.map(l => l.title)), J(reqs));
    ck('UI-mp-page-rows', J(await texts(`${PG} > .slab:last-child .hr .lbl`)) === J(['Source', 'Signed', 'Feedback']) && J(await texts(`${PG} > .slab:last-child .hr .num`)) === J(['github.com/example/market-alpha', 'Alpha Author, index verified', 'Discord #plugins']), J(await texts(`${PG} > .slab:last-child .hr .num`)));
    // Source: only from a click
    const SRC = `${PG} > .slab:last-child .hr:first-child .num`;
    deliberate++;
    await click0(SRC); await sleep(300);
    ck('UI-mp-source-needs-gesture', !opened.includes(SRC_A) && attempts.some(a => a.m === 'market.openSource' && !a.gesture));
    ck('UI-mp-source', await clickG(SRC) && await until(5_000, () => opened.includes(SRC_A)) && attempts.some(a => a.m === 'market.openSource' && a.gesture && a.id === idA));
    // the keyboard (Enter), a held key's repeat (nothing), a double click (one call, one page)
    const srcOpened = () => opened.filter(u => u === SRC_A).length;
    const o0 = srcOpened(), s0 = n$('market.openSource');
    ck('UI-mp-source-key', await keyG(SRC, 'Enter') && await until(5_000, () => srcOpened() === o0 + 1) && n$('market.openSource', true) === s0 + 1 - n$('market.openSource', false), J([srcOpened(), o0]));
    await sleep(300);
    await keyG(SRC, 'Enter', true); await sleep(400);
    ck('UI-mp-source-key-repeat', n$('market.openSource') === s0 + 1 && srcOpened() === o0 + 1);
    ck('UI-mp-source-double', await gq<boolean>(`(() => { const e = document.querySelector(${J(SRC)}); if (!e) return false; e.click(); e.click(); return true; })()`)
      && await until(5_000, () => srcOpened() === o0 + 2) && await sleep(400).then(() => true) && n$('market.openSource') === s0 + 2 && srcOpened() === o0 + 2, J([n$('market.openSource'), s0, srcOpened(), o0]));
    { const r = await q<CursorReport>(cursorJs()); ck('UI-cursor-market-page', cursorOk(r), JSON.stringify(r)); }
    ck('UI-mp-back', await backToList() && (await names()).length === 8);
    { const r = await q<CursorReport>(cursorJs()); ck('UI-cursor-market', cursorOk(r) && r.n > 10, JSON.stringify(r)); }

    // ---- final-fix-B 1: an answer asked for under an earlier route is not drawn under the route that replaced it --------------------------------------
    {
      // Alpha's page is up and reads itself again (an event); that answer waits at the gate while the user goes back to the list and opens Beta's page
      const realEntry = handlers.get('market.entry')!;
      let open: () => void = () => {};
      const gate = new Promise<void>(r => { open = r; });
      let held = 0;
      const atPage = await openPage('Market Alpha', idA);
      handlers.set('market.entry', (p, w, s, meta) => { const v = realEntry(p, w, s, meta); if ((p as { id?: unknown } | null)?.id !== idA) return v; held++; return gate.then(() => v); });
      await q(`(() => { window.__h1 = []; const rec = () => { const t = document.querySelector('.pg h1')?.textContent.trim() ?? ''; if (window.__h1[window.__h1.length - 1] !== t) window.__h1.push(t); };
        window.__h1Obs = new MutationObserver(rec); window.__h1Obs.observe(document.querySelector('.main'), { subtree: true, childList: true, characterData: true }); rec(); return true; })()`);
      h.server.emit('market.updates.changed', (await hostCall<unknown>('market.updates')).v as never, 'main');
      const asked = await until(5_000, () => Promise.resolve(held >= 1));
      const toList = await click0('.pg .crumb span') && await until(5_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0);
      const toB = await cardClick('Market Beta') && await until(5_000, async () => (await route()) === `market:${idB}`);
      open();
      const shownB = await until(8_000, async () => (await text1('.pg h1')) === 'Market Beta');
      handlers.set('market.entry', realEntry);
      const seen = await q<string[]>(`(() => { window.__h1Obs.disconnect(); return window.__h1; })()`);
      ck('UI-mp-route-stale', atPage && asked && toList && toB && shownB && seen.filter(t => t === 'Market Alpha').length === 1, J({ atPage, asked, toList, toB, shownB, seen }));
      ck('UI-mp-route-stale-back', await backToList());
    }

    // ---- UI-mp-shot-1mib: update checks off, one 1 MiB screenshot loads only when asked, as a 1.4 MB reply over the host channel -----------------
    {
      const shotPath = `/v1/shots/${shotsU[0].name}`;
      const shotGets = async () => (await fake.log()).filter(r => r.path.includes(shotPath)).length;
      fs.writeFileSync(updatesFile, JSON.stringify({ check: false }));
      h.market.checkChanged();
      const off = await until(5_000, async () => (await tagText()) === 'Update checks are off');
      const opened1 = await openPage('Market Update', idU);
      const offTile = await until(8_000, async () => (await count('.pg .mp-shots-l .mp-shot.off')) === 1 && (await count('.pg .mp-shots-load')) === 1);
      await sleep(400);
      ck('UI-mp-shot-1mib-off', off && opened1 && offTile && await shotGets() === 0, J({ off, opened1, offTile, gets: await shotGets() }));
      await q(`(() => { window.__shotErr = 0; document.addEventListener('error', () => { window.__shotErr++; }, true); return true; })()`);
      const clicked = await clickG('.pg .mp-shots-load');
      const rep = async () => q<{ ok: boolean; w: number; h: number; len: number; box: boolean; err: number } | null>(`(() => { const i = document.querySelector('.pg .mp-shots-l .mp-shot img'); if (!i) return null; const r = i.getBoundingClientRect(); return { ok: i.complete, w: i.naturalWidth, h: i.naturalHeight, len: i.src.length - 'data:image/png;base64,'.length, box: r.width > 0 && r.height > 0, err: window.__shotErr }; })()`);
      const got = await until(15_000, async () => { const r = await rep(); return !!r && r.ok && r.w === 320 && r.h === 320; });
      const r1 = await rep();
      ck('UI-mp-shot-1mib', clicked && got && !!r1 && r1.len === 1_398_104 && r1.box && r1.err === 0 && await shotGets() === 1 && shotsU[0].bytes.length === 1_048_576, J({ clicked, got, r1, gets: await shotGets() }));
      // SHOTS 6.1: the larger view is claimed before the layer is raised; leaving the page in that window closes a view that has no scrim yet
      {
        const reg = (h.server as unknown as { handlers: Map<string, (...a: unknown[]) => unknown> }).handlers;
        const realRaise = reg.get('layer.raise')!;
        let raised = 0;
        let openRaise: () => void = () => {};
        const raiseGate = new Promise<void>(r => { openRaise = r; });
        reg.set('layer.raise', (...a: unknown[]) => { raised++; return raiseGate.then(() => realRaise(...a)); });
        await q(`(() => { window.__rerr = 0; window.addEventListener('error', () => { window.__rerr++; }); window.addEventListener('unhandledrejection', () => { window.__rerr++; }); return true; })()`);
        const tileClicked = await clickG('.pg .mp-shots-l .mp-shot');
        const waiting = await until(5_000, () => Promise.resolve(raised >= 1));
        const away = await click0('.pg .crumb span') && await until(5_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0);
        openRaise();
        const lowered = await until(5_000, () => Promise.resolve(!h.layer.isRaised('main')));
        reg.set('layer.raise', realRaise);
        const left = await q<{ err: number; scrim: number; inert: boolean }>(`({ err: window.__rerr, scrim: document.querySelectorAll('.scrim').length, inert: document.querySelector('.win').inert === true || document.querySelector('.win').hasAttribute('inert') })`);
        ck('UI-mp-shot-viewer-route-before-raise', tileClicked && waiting && away && lowered && left.err === 0 && left.scrim === 0 && !left.inert, J({ tileClicked, waiting, away, lowered, left }));
      }
      // the route-before-raise block above already left the page: open it again so the breadcrumb has a page to leave
      ck('UI-mp-shot-1mib-back', await openPage('Market Update', idU) && await backToList());
      fs.rmSync(updatesFile, { force: true });
      h.market.checkChanged();
      ck('UI-mp-shot-1mib-checks-on', await until(10_000, async () => (await tagText()) === 'Signed index verified'), await tagText());
    }

    // ---- UI-mp-install (install, the prompt, the result) -------------------------------------------------------------------------------------------------------
    ck('UI-mp-install-none-before-click', attempts.filter(a => a.m === 'market.install').length === 0 && await archiveGets() === 0);
    ck('UI-mp-install-open', await openPage('Market Alpha', idA));
    await sleep(5_300); // a click's activation lasts 5 s: the next press has none
    deliberate++;
    await click0(`${BOX} .btn.lg.p`);
    ck('UI-mp-install-needs-gesture', await until(5_000, () => Promise.resolve(attempts.some(a => a.m === 'market.install' && !a.gesture))) && await until(5_000, async () => (await text1(`${BOX} .btn.lg.p`)) === 'Install' && !(await exists(`${BOX} .meter`)))
      && await archiveGets() === 0 && h.prompts.current() === null, J([attempts, await text1(`${BOX} .btn.lg.p`), await archiveGets(), h.prompts.current()?.pluginId]));
    ck('UI-mp-install-start', await clickG(`${BOX} .btn.lg.p`) && await promptShown(idA));
    const cur = h.prompts.current();
    ck('UI-mp-install-prompt', !!cur && cur.item.pluginId === idA && cur.item.name === 'Market Alpha' && cur.item.source === 'market' && cur.item.kind === 'install', JSON.stringify(cur?.item));
    const steps = await text1(`${BOX} .inst-r`);
    ck('UI-mp-install-steps', steps === 'Checking the archive' && (await exists(`${BOX} .meter`)) && !(await exists(`${BOX} .btn.lg.p`)), steps);
    const promptReqs = await q<{ b: string; d: string; m: string }[]>(`[...document.querySelectorAll('.scrim .dlg .req')].map(r => ({ b: r.querySelector('b').textContent, d: r.querySelector('.d')?.textContent ?? '', m: r.querySelector('.m')?.textContent ?? '' }))`);
    ck('UI-mp-prompt-same-lines', promptReqs.length === 2 && J(promptReqs) === J(reqs), J([promptReqs, reqs]));
    ck('UI-mp-install-allow', await dlgClick('Allow') && await until(15_000, async () => (await text1(`${BOX} .inst-r`)) === 'Installed · v1.0.0'), await text1(`${BOX} .inst-r`));
    ck('UI-mp-install-result', J(await texts(`${BOX} .inst-b .btn`)) === J(['Open', 'Uninstall']) && (await exists(`${BOX} .inst-r svg`)) && attempts.filter(a => a.m === 'market.install' && a.gesture).length === 1 && await archiveGets() === 1, J(await texts(`${BOX} .inst-b .btn`)));
    const homeIds = (await hostCall<{ id: string }[]>('home.list')).v.map(i => i.id);
    ck('UI-mp-install-tile', homeIds.includes(idA) && (await viewOf(idA))?.installed === '1.0.0');
    ck('UI-mp-install-quiet', await quiet());
    ck('UI-mp-back-2', await backToList());
    ck('UI-mp-card-installed', (await cardTxt('Market Alpha', '.ft .tag')) === 'Installed' && (await cardQ<boolean>('Market Alpha', '/\\bc-/.test(c.className) || !!c.querySelector(\'.pd\')?.parentElement')) === true);

    // ---- UI-mp-install-failed ----------------------------------------------------------------------------------------------------------------
    ck('UI-mp-failed-start', await cardClick('Market Beta', '.ft .btn', true) && await until(15_000, async () => (await route()) === `market:${idB}` && (await text1(`${BOX} .err span`)) !== ''), `${await route()} ${await text1(`${BOX} .inst-r`)}`);
    ck('UI-mp-install-failed', (await text1(`${BOX} .err span`)) === 'Install failed: the download does not match the signed list.' && J(await texts(`${BOX} .inst-b .btn`)) === J(['Retry', 'Report on Discord']) && h.prompts.current() === null, await text1(`${BOX} .err span`));
    const betaTries = attempts.filter(a => a.m === 'market.install' && a.id === idB).length;
    // a double click on Retry starts one install
    ck('UI-mp-failed-retry', await gq<boolean>(`(() => { const e = document.querySelector(${J(`${BOX} .inst-b .btn`)}); if (!e) return false; e.click(); e.click(); return true; })()`)
      && await until(15_000, async () => attempts.filter(a => a.m === 'market.install' && a.id === idB).length === betaTries + 1 && (await text1(`${BOX} .err span`)).startsWith('Install failed'))
      && await sleep(500).then(() => attempts.filter(a => a.m === 'market.install' && a.id === idB).length === betaTries + 1), J(attempts.filter(a => a.m === 'market.install' && a.id === idB).length - betaTries));
    // final-fix-B 4: the Retry of a failed install is drawn off, with the reason, while the install gate is closed; it calls nothing then, and is on again after
    {
      const retryState = () => q<{ dis: boolean; aria: string | null; title: string } | null>(`(() => { const b = document.querySelector(${J(`${BOX} .inst-b .btn`)}); return b ? { dis: b.classList.contains('dis'), aria: b.getAttribute('aria-disabled'), title: b.title } : null; })()`);
      ck('UI-mp-failed-retry-gate-closed', (await fake.control(scen({ signWith: 'release' })), await hostCall('market.check'), true) && await until(8_000, async () => J(await retryState()) === J({ dis: true, aria: 'true', title: 'Install is off: the plugin list could not be verified' })), J(await retryState()));
      const tries = n$('market.install');
      await clickG(`${BOX} .inst-b .btn`, 0); await keyG(`${BOX} .inst-b .btn`, 'Enter'); await sleep(400);
      ck('UI-mp-failed-retry-gate-no-call', n$('market.install') === tries && (await text1(`${BOX} .err span`)).startsWith('Install failed'), String(n$('market.install') - tries));
      ck('UI-mp-failed-retry-gate-open', (await fake.control(scen()), await hostCall('market.check'), true) && await until(8_000, async () => J(await retryState()) === J({ dis: false, aria: null, title: '' })), J(await retryState()));
    }
    // "Report on Discord" for a listing that is not installed names no plugin (market.report): only with a gesture, only the fixed invite
    const discord0 = opened.filter(u => u === DISCORD).length;
    await sleep(5_300); // the Retry click's activation is over
    deliberate++;
    await click0(`${BOX} .inst-b .btn`, 1); await sleep(400);
    ck('UI-mp-failed-report-needs-gesture', n$('market.report', false) === 1 && opened.filter(u => u === DISCORD).length === discord0, J(attempts.filter(a => /report/.test(a.m))));
    ck('UI-mp-failed-report', await clickG(`${BOX} .inst-b .btn`, 1) && await until(5_000, () => Promise.resolve(opened.filter(u => u === DISCORD).length === discord0 + 1))
      && n$('market.report', true) === 1 && n$('plugin.report') === 0, J(attempts.filter(a => /report/.test(a.m))));
    ck('UI-mp-back-3', await backToList());
    ck('UI-mp-failed-gone', (await cardTxt('Market Beta', '.ft .btn')) === 'Install'); // a result is shown on its page once

    // ---- final-fix-B 5: a call the host rejects is not a download that did not finish --------------------------------------------------------------------
    {
      const realInstall = handlers.get('market.install')!;
      let code = 'bad_params';
      let rejected = 0;
      handlers.set('market.install', () => { rejected++; throw Object.assign(new Error('rejected'), { code }); });
      ck('UI-mp-rej-open', await openPage('Market Stall', idS));
      ck('UI-mp-rej-bad-params', await clickG(`${BOX} .btn.lg.p`) && await until(5_000, async () => (await text1(`${BOX} .err span`)) === 'Install failed: something went wrong.'), await text1(`${BOX} .err span`));
      // the host's code for an unexpected failure says nothing of the connection either: a download that did not finish arrives as the install's own `failed` state (UI-mp-narrow-failed)
      code = 'internal';
      ck('UI-mp-rej-internal', await clickG(`${BOX} .inst-b .btn`, 0) && await until(5_000, async () => rejected === 2) && (await sleep(300), (await text1(`${BOX} .err span`)) === 'Install failed: something went wrong.'), `${rejected} ${await text1(`${BOX} .err span`)}`);
      code = 'not_permitted';
      ck('UI-mp-rej-no-gesture', await clickG(`${BOX} .inst-b .btn`, 0) && await until(5_000, async () => (await exists(`${BOX} .btn.lg.p`)) && !(await exists(`${BOX} .err`))), await text1(`${BOX} .err span`));
      handlers.set('market.install', realInstall);
      ck('UI-mp-rej-back', await backToList());
    }

    // ---- UI-mp-theme ---------------------------------------------------------------------------------------------------------------------------------
    ck('UI-mp-theme-card', (await cardTxts('Market Night', '.perms .tag')).length === 1 && /^Theme package/.test((await cardTxt('Market Night', '.perms .tag'))), J(await cardTxts('Market Night', '.perms .tag')));
    ck('UI-mp-theme-page', await openPage('Market Night', idT) && (await count(`${PG} > .slab`)) === 1 && (await text1('.pg .note span')) === 'Themes change colours and fonts only. They cannot run code or see your characters.'
      && (await text1(`${BOX} .note2`)) === 'No permission prompt: a theme package holds values only.' && (await count('.pg .req')) === 0);
    // the keyboard: Enter on the theme's Install
    ck('UI-mp-theme-install', await keyG(`${BOX} .btn.lg.p`, 'Enter') && await until(15_000, async () => (await text1(`${BOX} .tag.ok`)) === 'Added to Appearance')
      && attempts.filter(a => a.m === 'market.install' && a.id === idT).length === 1 && attempts.filter(a => a.m === 'market.install' && a.id === idT).every(a => a.gesture), await text1(`${BOX} .inst-r`));
    ck('UI-mp-theme-no-prompt', h.prompts.current() === null && J(await texts(`${BOX} .inst-b .btn`)) === J(['Open Appearance']));
    ck('UI-mp-theme-open', await clickG(`${BOX} .inst-b .btn`) && await until(8_000, async () => (await route()) === 'settings:appearance'), String(await route()));
    ck('UI-mp-reopen', await openMarket());
    // the added package is the listing's installed state: the card reads Installed with its tag and the theme count, never Install
    ck('UI-mp-theme-card-installed', (await cardTxt('Market Night', '.ft .tag')) === 'Installed' && (await cardQ<number>('Market Night', "c.querySelectorAll('.ft .btn').length")) === 0
      && J(await cardTxts('Market Night', '.perms .tag')) === J(['Theme package · 1 theme']) && (await viewOf(idT))?.installed === '2.1.0', J([await cardTxts('Market Night', '.ft span'), await cardTxts('Market Night', '.perms .tag')]));
    ck('UI-mp-theme-page-installed', await openPage('Market Night', idT) && (await text1(`${BOX} .tag.ok`)) === 'Added to Appearance' && J(await texts(`${BOX} .inst-b .btn`)) === J(['Open Appearance'])
      && !(await exists(`${BOX} .btn.lg`)), J([await text1(`${BOX} .inst-r`), await texts(`${BOX} .btn`)]));
    ck('UI-mp-theme-back', await backToList());

    // ---- UI-mp-revoked -------------------------------------------------------------------------------------------------------------------------
    ck('UI-mp-revoked', await until(5_000, async () => (await text1('.main .banner span')).includes('Reason: It asked for scopes it did not use.')) && (await text1('.main .banner b')) === 'Bad Helper was revoked.'
      && (await count('.main .pc.rev')) === 1 && (await cardTxt('Bad Helper', '.ft .tag')) === 'Signature revoked' && (await cardTxt('Bad Helper', 'p')) === 'Revoked on 2026-10-12: It asked for scopes it did not use.', await text1('.main .banner span'));
    ck('UI-mp-revoked-page', await openPage('Bad Helper', idR) && (await text1('.pg .revp b')) === 'Bad Helper was revoked on 2026-10-12.'
      && (await text1('.pg .revp .d')) === 'Reason: It asked for scopes it did not use. It cannot be installed, and it is disabled where it was installed.'
      && (await count(`${PG} > .slab`)) === 1 && (await exists(`${BOX} .btn.lg.dis`)) && (await count('.pg .req')) === 0, J([await text1('.pg .revp b'), await text1('.pg .revp .d'), await count(`${PG} > .slab`), await exists(`${BOX} .btn.lg.dis`), await count('.pg .req')]));
    const before = attempts.length;
    await clickG(`${BOX} .btn.lg.dis`);
    await sleep(300);
    ck('UI-mp-revoked-no-install', attempts.length === before && h.prompts.current() === null);
    await backToList();

    // ---- final-fix-B 2: a revoked card whose reason the host did not give is asked for once, not at every event ---------------------------------------
    {
      const realEntry = handlers.get('market.entry')!;
      let askedR = 0;
      handlers.set('market.entry', (p, w, s, meta) => { if ((p as { id?: unknown } | null)?.id === idR) { askedR++; throw Object.assign(new Error('unavailable'), { code: 'unavailable' }); } return realEntry(p, w, s, meta); });
      ck('UI-mp-reason-mount', await home() && await openMarket());
      await sleep(400);
      const first = askedR;
      for (let i = 0; i < 3; i++) await hostCall('market.check'); // each check sends the page a market.changed or two
      await sleep(600);
      ck('UI-mp-reason-backoff', first >= 1 && askedR === first, J({ first, askedR }));
      handlers.set('market.entry', realEntry);
      ck('UI-mp-reason-remount', await home() && await openMarket() && await until(5_000, async () => (await cardTxt('Bad Helper', 'p')) === 'Revoked on 2026-10-12: It asked for scopes it did not use.'), await cardTxt('Bad Helper', 'p'));
    }

    // ---- UI-mp-builtin -------------------------------------------------------------------------------------------------------------------------
    ck('UI-mp-builtin-card', (await cardTxt('Market Built In', '.ft .tag')) === 'Built in');
    ck('UI-mp-builtin', await openPage('Market Built In', idE) && (await text1(`${BOX} .tag`)) === 'Built in' && (await text1(`${BOX} .note2`)) === 'It comes with EVE-Cyno and updates with it.' && (await count(`${PG} > .slab`)) === 1 && (await count(`${BOX} .btn`)) === 0);
    await backToList();

    // ---- UI-mp-update  ---------------------------------------------------------------------------------------------
    await hostCall('market.setAutoPlugins', { on: false });
    for (const id of [idU, idW]) {
      const p = hostCallG<{ phase: string }>('market.install', { id });
      const shown = await promptShown(id);
      await dlgClick('Allow');
      const r = await p;
      ck(`UI-mp-update-seed-${id === idU ? 'plain' : 'review'}`, shown && r.ok && r.v.phase === 'installed', J(r));
    }
    await quiet();
    withUpdates = true;
    await fake.control(scen());
    await hostCall('market.check');
    ck('UI-mp-update-rows', await until(10_000, async () => ((await hostCall<{ rows: { id: string; review: boolean }[] }>('market.updates')).v.rows ?? []).length === 2));
    ck('UI-mp-update-cards', await until(5_000, async () => (await cardTxt('Market Update', '.ft .tag')) === 'Update 1.1.0') && (await cardTxt('Market Review', '.ft .tag')) === 'Update 1.1.0 · needs review');
    // Tag split: a plain update keeps the ice tag, one that asks for more is the warning tag "needs review"
    ck('UI-r5-card-tag-forms', await q<boolean>(`(() => { const t = n => [...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === n).querySelector('.ft .tag').className;
      return t('Market Update') === 'tag ice' && t('Market Review') === 'tag warn'; })()`));
    ck('UI-mp-update-page', await openPage('Market Update', idU) && (await text1(`${BOX} .inst-r`)) === 'Installed 1.0.0 · Update to 1.1.0' && J(await texts(`${BOX} .inst-b .btn`)) === J(['Update', 'Open', 'Uninstall']), await text1(`${BOX} .inst-r`));
    // Uninstall on the plugin page asks the same question as Settings, Plugins (the page the revoked Remove opens too); Cancel removes nothing
    ck('UI-mp-uninstall-asks', await clickG(`${BOX} .inst-b .btn`, 2) && await until(8_000, async () => (await route()) === 'settings:plugins' && (await text1('.scrim .dlg h2')) === 'Uninstall Market Update?'), `${await route()} ${await text1('.scrim .dlg h2')}`);
    ck('UI-mp-uninstall-cancel', await dlgClick('Cancel') && !!(await viewOf(idU))?.installed && await openMarket() && await openPage('Market Update', idU) && J(await texts(`${BOX} .inst-b .btn`)) === J(['Update', 'Open', 'Uninstall']), J(await texts(`${BOX} .inst-b .btn`)));
    const upTries = attempts.filter(a => a.m === 'market.update').length;
    ck('UI-mp-update-click', await clickG(`${BOX} .inst-b .btn`, 0) && await until(20_000, async () => (await text1(`${BOX} .inst-r`)) === 'Installed · v1.1.0'), await text1(`${BOX} .inst-r`));
    ck('UI-mp-update-attempt', attempts.filter(a => a.m === 'market.update').length === upTries + 1 && attempts.filter(a => a.m === 'market.update').every(a => a.gesture && !a.force) && (await viewOf(idU))?.installed === '1.1.0');
    await sleep(5_300); // the click's activation is over
    deliberate++;
    { const r = await hostCall('market.update', { id: idW }); ck('UI-mp-update-needs-gesture', !r.ok && r.code === 'not_permitted', J(r)); }
    await backToList();
    ck('UI-mp-review-page', await openPage('Market Review', idW) && (await text1(`${BOX} .inst-r`)) === 'Installed 1.0.0 · Update to 1.1.0' && (await text1(`${BOX} .stl span`)) === '1.1.0 asks for new permissions.' && J(await texts(`${BOX} .inst-b .btn`)) === J(['Review', 'Open', 'Uninstall']), await text1(`${BOX} .stl span`));
    {
      const five = async () => (await count(`${GT} img`)) === 5 && await q<boolean>(`[...document.querySelectorAll(${J(GT + ' img')})].every(i => i.complete && i.naturalWidth > 0)`);
      ck('UI-mp-review-shots', await until(8_000, five) && await sizeTo(960, 700, 'narrow') && await until(5_000, five) && await sizeTo(1280, 800, 'g3'), String(await count(`${GT} img`)));
    }
    // The plugin is running, and a review has its own line only: "is running. Updating restarts it." is on no `.stl` of this box (all of them are read, not the first)
    ck('UI-r5-review-no-running-line', (await hostCall<{ id: string; state: string }[]>('home.list')).v.find(i => i.id === idW)?.state === 'running' && J(await texts(`${BOX} .stl span`)) === J(['1.1.0 asks for new permissions.']), J([await texts(`${BOX} .stl span`), (await hostCall<{ id: string; state: string }[]>('home.list')).v.find(i => i.id === idW)?.state]));
    ck('UI-mp-review-click', await clickG(`${BOX} .inst-b .btn`, 0) && await promptShown(idW), J(h.prompts.current()?.item));
    const labelsU = await dlg();
    ck('UI-mp-review-prompt', h.prompts.current()?.item.kind === 'update' && J(labelsU) === J(['Keep 1.0.0', 'Allow update']), J(labelsU));
    ck('UI-mp-review-prompt-markers', (await text1('.dlg .pbox .sub')).endsWith('\u00b7 signed') && (await text1('.dlg .lead')) === 'Only what is new is listed. Keep 1.0.0 runs the old version with its old permissions.' && !(await exists('.dlg .sum.bad')), await text1('.dlg .pbox .sub'));
    const keep = 'Keep 1.0.0';
    ck('UI-mp-review-keep', await dlgClick(keep) && await until(15_000, async () => (await text1(`${BOX} .stl span`)) === 'You kept 1.0.0.'), await text1(`${BOX} .stl span`));
    ck('UI-mp-skipped', J(await texts(`${BOX} .inst-b .btn`)) === J(['Update anyway', 'Open', 'Uninstall']) && (await text1(`${BOX} .inst-r`)) === 'Installed 1.0.0 · Update to 1.1.0', J([await texts(`${BOX} .inst-b .btn`), await text1(`${BOX} .inst-r`), (await hostCall('market.updates')).v]));
    await quiet();
    ck('UI-mp-update-anyway', await clickG(`${BOX} .inst-b .btn`, 0) && await promptShown(idW) && attempts.some(a => a.m === 'market.update' && a.id === idW && a.force && a.gesture), J(attempts.filter(a => a.m === 'market.update')));
    ck('UI-mp-update-anyway-allow', await dlgClick('Allow update') && await until(20_000, async () => (await text1(`${BOX} .inst-r`)) === 'Installed · v1.1.0'), J([await text1(`${BOX} .inst-r`), await dlg(), h.prompts.current()?.item.kind]));
    ck('UI-mp-update-force-only-skipped', attempts.filter(a => a.m === 'market.update' && a.force).length === 1);
    await quiet();
    await backToList();

    // ---- Update off while installing is off: Market Update 1.1.0 with 1.2.0 listed --------------------------------------------------
    withMore = true;
    ck('UI-mp-ok-again', await checkNow({}, 'Signed index verified'));
    ck('UI-mp-upd-on', await until(10_000, async () => (await cardTxt('Market Update', '.ft .tag')) === 'Update 1.2.0') && await openPage('Market Update', idU)
      && J(await updBtn()) === J({ t: 'Update', dis: false, aria: null, title: '' }), J(await updBtn()));
    // a running plugin says that updating restarts it
    ck('UI-r5-upd-running', await until(5_000, async () => (await texts(`${BOX} .stl span`)).join('|') === 'Market Update is running. Updating restarts it.')
      && await q<boolean>(`(() => { const s = document.querySelector(${J(`${BOX} .stl`)}); return s.className === 'stl ' && s.querySelector('use').getAttribute('href') === '#i-info'; })()`), J(await texts(`${BOX} .stl span`)));
    // A plugin's state alone (running, crashed) redraws the page, it does not read the marketplace's view and the listing again
    {
      const items = (await hostCall<{ id: string; state: string }[]>('home.list')).v;
      await sleep(400);
      const r0 = { ...reads };
      h.server.emit('home.changed', items.map(i => (i.id === idU ? { ...i, state: 'crashed' } : i)) as never, 'main');
      ck('UI-r5-state-redraw', await until(5_000, async () => (await count(`${BOX} .stl`)) === 0), J(await texts(`${BOX} .stl span`)));
      await sleep(500);
      ck('UI-r5-state-no-reread', reads.view === r0.view && reads.entry === r0.entry, J({ r0, reads }));
      h.server.emit('home.changed', items as never, 'main');
      ck('UI-r5-state-back', await until(5_000, async () => (await texts(`${BOX} .stl span`)).join('|') === 'Market Update is running. Updating restarts it.') && (await sleep(500), reads.view === r0.view && reads.entry === r0.entry), J({ r0, reads }));
    }
    /** The visible reason lines of the page's box: class, icon and text of each `.stl`. */
    const stls = () => q<{ cls: string; icon: string; t: string }[]>(`[...document.querySelectorAll(${J(`${BOX} .stl`)})].map(s => ({ cls: s.className.trim(), icon: s.querySelector('use').getAttribute('href'), t: s.textContent.trim() }))`);
    const updOff = async (sc: Sc, why: string, line: { cls: string; icon: string } = { cls: 'stl warn', icon: '#i-wifioff' }): Promise<boolean> => {
      await fake.control(scen(sc)); await hostCall('market.check');
      // The reason is a visible `.stl` line as well as the button's title (the line replaces "is running", which only an update that can start says)
      return until(8_000, async () => J(await updBtn()) === J({ t: 'Update', dis: true, aria: 'true', title: `Updating is off: ${why}` }) && J(await stls()) === J([{ ...line, t: `Updating is off: ${why}` }]));
    };
    const u0 = n$('market.update');
    ck('UI-mp-upd-off-ms1', await updOff({ headStatus: 503 }, 'the marketplace is not reachable'), J([await updBtn(), await stls()]));
    ck('UI-mp-upd-off-ms2', await updOff({ signWith: 'release' }, 'the plugin list could not be verified', { cls: 'stl bad', icon: '#i-shieldx' }), J([await updBtn(), await stls()]));
    await clickG(`${BOX} .inst-b .btn`, 0); await keyG(`${BOX} .inst-b .btn`, 'Enter'); await sleep(400);
    ck('UI-mp-upd-off-no-call', n$('market.update') === u0 && (await text1(`${BOX} .inst-r`)) === 'Installed 1.1.0 · Update to 1.2.0', J(attempts.filter(a => a.m === 'market.update').length - u0));
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-mp-upd-off-ms3', await updOff({ expiresIn: 1_000 }, 'the plugin list is out of date', { cls: 'stl warn', icon: '#i-clock' }), J([await updBtn(), await stls()]));
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-mp-upd-on-again', await until(8_000, async () => J(await updBtn()) === J({ t: 'Update', dis: false, aria: null, title: '' })), J(await updBtn()));
    await backToList();

    // ---- UI-mp-states  ----------------------------------------------------------------------------------------------------------------
    // The server answers 503 (the list is kept, shown behind a panel, Install is off); Retry reads it again
    ck('UI-mp-ms1', await checkNow({ headStatus: 503 }, 'Plugin list not reachable') && (await exists('.main .mp-over')) && (await text1('.mp-over .hp-t')) === 'The marketplace is not reachable'
      && (await text1('.mp-over p')).startsWith('Showing the list from ') && (await text1('.mp-over p')).endsWith('Installing needs a connection.') && (await text1('.mp-over .btn')) === 'Retry'
      && (await q<boolean>(`document.querySelector('.mp-dim').inert === true`)) && !(await exists('.main .tscroll.scroll')) && (await count('.mp-dim .pc')) === 8 && await offDis('the marketplace is not reachable'), await snap());
    ck('UI-mp-ms1-inert', await q<boolean>(`(() => { const b = document.querySelector('.mp-dim .pc .ft .btn.dis'); return !!b && b.matches('[aria-disabled="true"]'); })()`));
    // final-fix-B 3: Retry makes one call until the host answers, whatever presses it (two clicks and a key), and does nothing once it is drawn off
    {
      const hc = holdCalls('market.check', true);
      const pressed = await q<boolean>(`(() => { const b = document.querySelector('.mp-over .btn'); if (!b) return false; b.click(); b.click(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
      await sleep(400);
      ck('UI-mp-ms1-retry-once', pressed && hc.calls() === 1 && (await q<boolean>(`document.querySelector('.mp-over .btn')?.getAttribute('aria-disabled') === 'true'`)), String(hc.calls()));
      hc.release();
      ck('UI-mp-ms1-retry-answered', await until(8_000, async () => (await exists('.main .mp-over')) && (await q<boolean>(`document.querySelector('.mp-over .btn')?.getAttribute('aria-disabled') !== 'true'`))));
    }
    await fake.control(scen());
    ck('UI-mp-ms1-retry', await click0('.mp-over .btn') && await until(8_000, async () => (await tagText()) === 'Signed index verified' && !(await exists('.main .mp-over')) && (await exists('.main .tscroll.scroll'))));
    // a head signed with another key; a tampered catalog
    ck('UI-mp-ms2', await checkNow({ signWith: 'release' }, 'Plugin list not verified') && (await text1('.main .banner b')) === 'The newest plugin list could not be verified.'
      && (await text1('.main .banner span')).includes('EVE-Cyno kept the list it verified on ') && (await text1('.main .banner span')).endsWith('Installing and updating are off until a list verifies again. Nothing was installed.')
      && await offDis('the plugin list could not be verified') && (await count('.main .mp-over')) === 0, await snap());
    ck('UI-mp-ms7', await openPage('Market Beta', idB) && (await exists(`${BOX} .btn.lg.dis`)) && (await text1(`${BOX} .stl.bad`)) === 'Install is off: the plugin list could not be verified' && !(await exists(`${BOX} .btn.lg.p`)));
    const before7 = attempts.length;
    await clickG(`${BOX} .btn.lg.dis`); await sleep(300);
    ck('UI-mp-ms7-no-install', attempts.length === before7);
    ck('UI-mp-ms7-signed-row', /^Beta Author, from the list verified on \d{4}-\d\d-\d\d$/.test((await texts(`${PG} > .slab:last-child .hr .num`))[0] ?? ''), J(await texts(`${PG} > .slab:last-child .hr .num`)));
    await backToList();
    const d1 = opened.filter(u => u === DISCORD).length, r1 = n$('market.report', true);
    // `.btn.dis[title]` in desktop-host.css: the disabled Install takes the pointer, so its title (the reason) shows on hover; the click is still ignored (aria-disabled)
    ck('UI-r5-dis-title', await q<boolean>(`(() => { const b = document.querySelector('.main .pc .ft .btn.dis'); if (!b) return false; const cs = getComputedStyle(b); return b.title.startsWith('Install is off: ') && cs.pointerEvents === 'auto' && cs.cursor === 'default' && b.getAttribute('aria-disabled') === 'true'; })()`));
    ck('UI-mp-ms2-report', await clickG('.main .banner .btn') && await until(5_000, () => Promise.resolve(opened.filter(u => u === DISCORD).length === d1 + 1)) && n$('market.report', true) === r1 + 1 && n$('plugin.report') === 0);
    ck('UI-mp-ms2-tampered', await checkNow({}, 'Signed index verified') && await checkNow({ catalogMode: 'wrong' }, 'Plugin list not verified') && (await exists('.main .banner')) && await offDis('the plugin list could not be verified'), await snap());
    ck('UI-mp-ms2-bad-index', await checkNow({}, 'Signed index verified') && await checkNow({ catalogSchema: 2 }, 'Plugin list not verified') && (await exists('.main .banner'))
      && (await hostCall<{ gate: string }>('market.view')).v.gate === 'bad_index' && await offDis('the plugin list could not be verified'), await snap());
    ck('UI-mp-ms7-older', await checkNow({}, 'Signed index verified') && await checkNow({ generated: stamp(base) }, 'Plugin list not verified') && await openPage('Market Beta', idB) && (await text1(`${BOX} .stl.bad`)) === 'Install is off: the plugin list is older than one seen before');
    await backToList();
    // a head whose date has passed
    ck('UI-mp-ms3', await checkNow({}, 'Signed index verified') && await checkNow({ expiresIn: 1_000 }, 'Plugin list out of date') && (await text1('.main .note span')).startsWith('The plugin list is out of date (signed ')
      && (await text1('.main .note span')).endsWith('Installing and updating are off until it refreshes. If your computer\'s clock is wrong, set it right.') && await offDis('the plugin list is out of date'), await snap());
    ck('UI-mp-ms3-page', await openPage('Market Beta', idB) && (await text1(`${BOX} .stl.warn`)) === 'Install is off: the plugin list is out of date');
    await backToList();
    ck('UI-mp-states-recover', await checkNow({}, 'Signed index verified') && (await count('.main .pc .ft .btn.dis')) === 0 && (await count('.main .banner')) === 1); // the revoked banner stays

    // final-fix-B 7: a state without a date to name (no list held, or a date that does not parse) never reads "verified on ." or "(signed )"
    {
      const real = (await hostCall<{ state: unknown }>('market.view')).v;
      const emitView = (state: unknown, gate: string): void => h.server.emit('market.changed', { ...real, state, gate } as never, 'main');
      const bad = { generated: 'not a date', expires: 'not a date', verifiedAt: Number.NaN };
      const UNV = 'Installing and updating are off until a list verifies again. Nothing was installed.';
      const OLD = 'The plugin list is out of date. Installing and updating are off until it refreshes. If your computer\'s clock is wrong, set it right.';
      const banner = () => text1('.main .banner span');
      const note = () => text1('.main .note span');
      emitView({ phase: 'error', reason: 'verify_failed', held: null, checkedAt: Date.now() }, 'verify_failed');
      ck('UI-mp-nodate-unverified', await until(5_000, async () => (await banner()) === UNV), await banner());
      emitView({ phase: 'error', reason: 'verify_failed', held: bad, checkedAt: Date.now() }, 'verify_failed');
      ck('UI-mp-baddate-unverified', await until(5_000, async () => (await banner()) === UNV) && (await tagText()) === 'Plugin list not verified', await banner());
      emitView({ phase: 'stale', held: null, checkedAt: null }, 'stale');
      ck('UI-mp-nodate-stale', await until(5_000, async () => (await note()) === OLD), await note());
      emitView({ phase: 'stale', held: bad, checkedAt: null }, 'stale');
      ck('UI-mp-baddate-stale', await until(5_000, async () => (await note()) === OLD) && (await tagText()) === 'Plugin list out of date', await note());
      h.server.emit('market.changed', real as never, 'main');
      ck('UI-mp-nodate-back', await until(5_000, async () => (await tagText()) === 'Signed index verified'), await tagText());
    }

    // ---- a revoked built-in plugin  and a theme listing of the bundled theme package ------------------------------------------
    revokeBuiltIn = true; bundledTheme = true;
    ck('UI-mp-revoked-builtin-check', await checkNow({}, 'Signed index verified') && await until(5_000, async () => (await names()).length === 9));
    // Two or more revoked listings: one banner with the count (it names no plugin and has no Details button), the sentence that says where an installed one is updated
    ck('UI-r5-banner-many', (await text1('.main .banner b')) === '2 listed plugins were revoked.' && (await text1('.main .banner span'))
      === 'Revoked plugins cannot be installed and are disabled where they were installed. Update an installed one on its plugin page or its Home tile, or Update or Remove it in Settings, Plugins.'
      && (await count('.main .banner')) === 1 && (await count('.main .banner .btn')) === 0 && (await count('.main .pc.rev')) === 2, J([await text1('.main .banner b'), await count('.main .banner .btn'), await count('.main .pc.rev')]));
    ck('UI-mp-revoked-builtin-card', await until(5_000, async () => (await cardTxt('Market Built In', '.ft .tag')) === 'Signature revoked') && (await cardQ<boolean>('Market Built In', "c.classList.contains('rev')")) === true,
      J(await cardTxts('Market Built In', '.ft .tag')));
    ck('UI-mp-revoked-builtin-page', await openPage('Market Built In', idE) && (await text1('.pg .revp b')) === 'Market Built In was revoked on 2026-10-20.'
      && (await text1(`${BOX} .inst-r`)) === 'Disabled by the marketplace' && (await count(`${BOX} .btn`)) === 0
      // The notice says why nothing can be removed
      && (await text1('.pg .revp .d')) === 'Reason: A broken build. It is disabled, and it cannot be removed because it comes with EVE-Cyno.', J([await text1('.pg .revp b'), await text1('.pg .revp .d'), await text1(`${BOX} .inst-r`), await count(`${BOX} .btn`)]));
    await backToList();
    ck('UI-mp-bundled-theme-card', (await cardTxt('Catppuccin themes', '.ft .tag')) === 'Built in' && (await cardQ<number>('Catppuccin themes', "c.querySelectorAll('.ft .btn').length")) === 0, J(await cardTxts('Catppuccin themes', '.ft span')));
    ck('UI-mp-bundled-theme-page', await openPage('Catppuccin themes', BUNDLED_THEME) && (await text1(`${BOX} .tag`)) === 'Built in' && (await count(`${BOX} .btn`)) === 0);
    { const r = await hostCallG<{ phase: string; error?: string }>('market.install', { id: BUNDLED_THEME }); ck('UI-mp-bundled-theme-host', r.ok && r.v.phase === 'failed' && r.v.error === 'built_in' && (await text1(`${BOX} .tag`)) === 'Built in', J(r)); }
    await backToList();
    revokeBuiltIn = false; bundledTheme = false;
    ck('UI-mp-revoked-builtin-lift', await checkNow({}, 'Signed index verified') && await until(5_000, async () => (await names()).length === 8 && (await cardTxt('Market Built In', '.ft .tag')) === 'Built in'));

    // ---- a plugin that asks for no permissions: the card's tag and the page's row --------------------------------------------------------------
    withQuiet = true;
    ck('UI-r5-quiet-check', await checkNow({}, 'Signed index verified') && await until(8_000, async () => (await names()).includes('Market Quiet')));
    ck('UI-r5-quiet-card', J(await cardTxts('Market Quiet', '.perms .tag')) === J(['no permissions']), J(await cardTxts('Market Quiet', '.perms .tag')));
    ck('UI-r5-quiet-page', await openPage('Market Quiet', idQ) && (await count('.pg .req')) === 1 && (await text1('.pg .req b')) === 'Nothing' && (await text1('.pg .req .d')) === 'It asks for no permissions.'
      && (await text1(`${PG} > .slab:nth-child(2) h4`)) === 'It would be able to', J([await count('.pg .req'), await text1('.pg .req b'), await text1('.pg .req .d')]));
    await backToList();
    withQuiet = false;
    ck('UI-r5-quiet-lift', await checkNow({}, 'Signed index verified') && await until(8_000, async () => (await names()).length === 8));

    // ---- optional items: each optional item is its own row with the Optional tag and no switch -----------
    withOptional = true;
    ck('UI-mp-opt-check', await checkNow({}, 'Signed index verified') && await until(8_000, async () => (await names()).includes('Market Optional')));
    ck('UI-mp-opt-card', J(await cardTxts('Market Optional', '.perms .tag')) === J(['1 host', 'clipboard', 'notifications']), J(await cardTxts('Market Optional', '.perms .tag')));
    type OptRow = { b: string; tag: string | null; tog: boolean };
    const optRows = (): Promise<OptRow[]> => q<OptRow[]>(`[...document.querySelectorAll('.pg .req')].map(r => ({ b: r.querySelector('b').textContent, tag: r.querySelector('.tag')?.textContent ?? null, tog: !!r.querySelector('.tog, [role="switch"]') }))`);
    ck('UI-mp-opt-page', await openPage('Market Optional', idO) && J(await optRows()) === J([
      { b: 'Show notifications', tag: null, tog: false }, { b: 'Contact images.example.com', tag: 'Optional', tog: false }, { b: 'Read the clipboard when you turn it on', tag: 'Optional', tog: false },
    ]), J(await optRows()));
    // Latte (2026-11-09): the listing's permission rows, the Optional tags among them, reach WCAG AA under Latte (testmode-contrast.ts); the rest of the page is logged
    {
      const LATTE = `pkg:${BUNDLED_THEME}/latte`;
      const added = !h.themes.list().some(p => p.id === BUNDLED_THEME);
      if (added) await h.appearance.addBundled(BUNDLED_THEME);
      await h.appearance.set({ theme: LATTE });
      const themed = await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === LATTE);
      await sleep(300);
      const rows = await q<ContrastReport>(contrastJs('.pg .req')), all = await q<ContrastReport>(contrastJs('.pg'));
      ck('UI-mp-opt-latte-contrast: under Latte every text of the listing\'s permission rows (the Optional tags too) reaches WCAG AA (4.5:1) against what is under it, theme roles included',
        themed && rows.n >= 8 && rows.low.length === 0, hits(rows.low));
      ck('UI-mp-opt-latte-contrast-page: under Latte every text of the Marketplace page (list, plugin page, tags, buttons) reaches WCAG AA (4.5:1), theme roles included', themed && all.n >= 20 && all.low.length === 0, hits(all.low));
      await h.appearance.set({ theme: 'cyno' });
      if (added) await h.appearance.remove(BUNDLED_THEME);
      await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === 'cyno');
    }
    await backToList();
    withOptional = false;
    ck('UI-mp-opt-lift', await checkNow({}, 'Signed index verified') && await until(8_000, async () => (await names()).length === 8));

    // ---- UI-revoked: an installed plugin revoked with its fix listed, and a bundled one revoked: never enabled or healthy, Remove only where it can be removed ----------
    const tile = (id: string) => `.tile[data-id="${id}"]`;
    const cellOf = (id: string, col: string) => `.spage .tbl > div[data-plugin="${id}"][data-col="${col}"]`;
    const menuOf = async (id: string): Promise<string> => {
      await q(`${`document.querySelector(${J(tile(id))})`}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 })); true`);
      await until(5_000, () => exists('.menu .mi'));
      const items = await texts('.menu .mi:not([hidden])');
      await q(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
      await until(3_000, async () => !(await exists('.menu')));
      return items.join('|');
    };
    ck('UI-rv-view-open', await home() && await click0(tile(idU)) && await until(10_000, () => exists('.fh')));
    revokeInstalled = true; revokeBuiltIn = true;
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-rv-not-current', await until(15_000, async () => (await route()) === 'home' && !(await exists('.fh')) && (await exists(`${tile(idU)}.stale`))), String(await route()));
    ck('UI-rv-tiles', await until(10_000, () => q<boolean>(`['${idU}', '${idE}'].every(id => { const t = document.querySelector('.tile[data-id="' + id + '"]'); if (!t) return false; const s = t.querySelector('.sbox')?.textContent ?? '';
      /* R5 MI5: .consent (no pointer on the tile); a revoked tile with a fix reads "Revoked" and has the room for two buttons, the rest "Revoked by the marketplace" */
      return t.classList.contains('stale') && t.classList.contains('consent') && !t.querySelector('.bdg') && (id === '${idU}' ? s.startsWith('Revoked') && !s.includes('by the marketplace') : s.includes('Revoked by the marketplace')); })`)));
    ck('UI-r5-rv-tile-buttons', await until(5_000, async () => (await q<string>(`[...document.querySelectorAll(${J(tile(idU) + ' .sbox .btn')})].filter(b => !b.hidden).map(b => b.textContent.trim()).join('|')`)) === 'Update to 1.2.0|Remove')
      && (await q<number>(`[...document.querySelectorAll(${J(tile(idE) + ' .btn')})].filter(b => !b.hidden).length`)) === 0
      && await q<boolean>(`(() => { const t = document.querySelector(${J(tile(idU))}), b = t.querySelector('.sbox .btn'); return getComputedStyle(t).cursor === 'default' && b.classList.contains('g') && !b.classList.contains('dis') && getComputedStyle(b).cursor === 'pointer'; })()`));
    // final-fix-B 3: the tile's Update makes one call until the host answers (two clicks and a key), and one more after it did
    {
      const upd = `${tile(idU)} .sbox .btn`;
      const hc = holdCalls('market.update', false);
      const pressed = await gq<boolean>(`(() => { const b = document.querySelector(${J(upd)}); if (!b) return false; b.click(); b.click(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
      await sleep(400);
      ck('UI-rv-tile-update-once', pressed && hc.calls() === 1, String(hc.calls()));
      hc.release();
      await sleep(400);
      const again = holdCalls('market.update', false);
      ck('UI-rv-tile-update-again', await clickG(upd) && await until(3_000, () => Promise.resolve(again.calls() === 1)), String(again.calls()));
      again.release();
    }
    ck('UI-rv-remove-only-removable', await until(5_000, () => q<boolean>(`[...document.querySelectorAll(${J(tile(idU) + ' .sbox .btn')})].some(b => !b.hidden && b.textContent.trim() === 'Remove')`))
      && await q<boolean>(`[...document.querySelectorAll(${J(tile(idE) + ' .btn')})].every(b => b.hidden)`), await q<string>(`document.querySelector(${J(tile(idE))})?.innerHTML.slice(0, 300) ?? ''`));
    ck('UI-rv-rail', !(await exists(`.rail .ri[data-id="${idU}"]`)) && !(await exists(`.rail .ri[data-id="${idE}"]`)));
    const mu = await menuOf(idU);
    ck('UI-rv-menu', mu !== '' && !/Disable|Enable|own window|Mute/.test(mu) && /Uninstall/.test(mu), mu);
    ck('UI-rv-menu-bundled', !/Disable|Enable|own window|Mute|Uninstall/.test(await menuOf(idE)));
    ck('UI-rv-tile-click-opens-nothing', await click0(tile(idU)) && (await sleep(400), true) && !(await exists('.fh')) && (await route()) === 'home');
    // Remove opens the uninstall question in Settings > Plugins; Cancel leaves everything as it was
    ck('UI-rv-remove', await click0(`${tile(idU)} .sbox .btn`, 1) && await until(8_000, () => exists('.scrim .dlg')) && (await text1('.scrim .dlg h2')) === 'Uninstall Market Update?', await text1('.scrim .dlg h2'));
    await click0('.scrim .dlg .dlg-f .btn');
    await until(3_000, async () => !(await exists('.scrim .dlg')));
    // Settings > Plugins: the revoked rows
    ck('UI-rv-rows', await until(8_000, async () => (await route()) === 'settings:plugins' || (await exists('.spage .tbl'))) && await until(8_000, () => exists(cellOf(idU, 'status'))), String(await route()));
    const rowOf = async (id: string) => J({ tag: await text1(`${cellOf(id, 'status')} .tag`), btns: await texts(`${cellOf(id, 'act')} .btn`), on: await q<boolean>(`document.querySelector(${J(cellOf(id, 'on') + ' .tog')}).classList.contains('on')`) });
    ck('UI-rv-rows-content', await until(8_000, async () => (await rowOf(idU)) === J({ tag: 'Revoked', btns: ['Update to 1.2.0', 'Remove'], on: false })) && (await rowOf(idE)) === J({ tag: 'Revoked', btns: [], on: false }), J([await rowOf(idU), await rowOf(idE)]));
    // the Update button follows the install gate: off with the reason while the list cannot be verified, on again after
    await fake.control(scen({ signWith: 'release' })); await hostCall('market.check');
    const pgUpd = () => q<{ dis: boolean; title: string } | null>(`(() => { const b = [...document.querySelectorAll(${J(cellOf(idU, 'act') + ' .btn')})].find(x => /^Update/.test(x.textContent.trim())); return b ? { dis: b.classList.contains('dis'), title: b.title } : null; })()`);
    ck('UI-rv-update-off', await until(8_000, async () => J(await pgUpd()) === J({ dis: true, title: 'Updating is off: the plugin list could not be verified' })), J(await pgUpd()));
    const u1 = n$('market.update');
    await q(`[...document.querySelectorAll(${J(cellOf(idU, 'act') + ' .btn')})].find(x => /^Update/.test(x.textContent.trim())).click(); true`);
    await sleep(300);
    ck('UI-rv-update-off-no-call', n$('market.update') === u1);
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-rv-update-on', await until(8_000, async () => J(await pgUpd()) === J({ dis: false, title: '' })), J(await pgUpd()));
    // final-fix-B 3: the same for the Plugins row's Update
    {
      const rowBtn = `[...document.querySelectorAll(${J(cellOf(idU, 'act') + ' .btn')})].find(x => /^Update/.test(x.textContent.trim()))`;
      const hc = holdCalls('market.update', false);
      const pressed = await gq<boolean>(`(() => { const b = ${rowBtn}; if (!b) return false; b.click(); b.click(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
      await sleep(400);
      ck('UI-rv-row-update-once', pressed && hc.calls() === 1, String(hc.calls()));
      hc.release();
      await sleep(400);
      const again = holdCalls('market.update', false);
      ck('UI-rv-row-update-again', await gq<boolean>(`(() => { const b = ${rowBtn}; if (!b) return false; b.click(); return true; })()`) && await until(3_000, () => Promise.resolve(again.calls() === 1)), String(again.calls()));
      again.release();
    }
    // The Marketplace page of the revoked plugin when a fixed version is listed: the notice names both versions, the box offers Update to and Remove (Review where the fix asks for more)
    {
      const boxLines = () => q<{ cls: string; icon: string; t: string }[]>(`[...document.querySelectorAll(${J(`${BOX} .stl`)})].map(s => ({ cls: s.className.trim(), icon: s.querySelector('use').getAttribute('href'), t: s.textContent.trim() }))`);
      ck('UI-r5-rv-banner-3', await openMarket() && await until(5_000, async () => (await text1('.main .banner b')) === '3 listed plugins were revoked.'), await text1('.main .banner b'));
      ck('UI-r5-rv-page', await openPage('Market Update', idU) && (await text1('.pg .revp b')) === 'Market Update 1.1.0 was revoked on 2026-10-21.'
        && (await text1('.pg .revp .d')) === 'Reason: A broken build. It is disabled where it was installed. 1.2.0 is listed and is not revoked.' && (await text1(`${BOX} .inst-r`)) === 'Installed 1.1.0 · disabled by the marketplace'
        && J(await texts(`${BOX} .inst-b .btn`)) === J(['Update to 1.2.0', 'Remove']) && (await count(`${BOX} .stl`)) === 0 && (await count('.pg .req')) === 0, J([await text1('.pg .revp b'), await text1('.pg .revp .d'), await text1(`${BOX} .inst-r`), await texts(`${BOX} .inst-b .btn`)]));
      ck('UI-r5-rv-page-forms', await q<boolean>(`(() => { const [u, r] = document.querySelectorAll(${J(`${BOX} .inst-b .btn`)}); return u.classList.contains('p') && !u.classList.contains('dis') && r.classList.contains('d'); })()`));
      // updating off: Update to is drawn off with its reason as the title and as a line, Remove stays on
      await fake.control(scen({ signWith: 'release' })); await hostCall('market.check');
      ck('UI-r5-rv-page-off', await until(8_000, async () => J(await boxLines()) === J([{ cls: 'stl bad', icon: '#i-shieldx', t: 'Updating is off: the plugin list could not be verified' }])
        && J(await q(`[...document.querySelectorAll(${J(`${BOX} .inst-b .btn`)})].map(b => [b.textContent.trim(), b.classList.contains('dis'), b.title])`)) === J([['Update to 1.2.0', true, 'Updating is off: the plugin list could not be verified'], ['Remove', false, '']])), J(await boxLines()));
      await fake.control(scen()); await hostCall('market.check');
      // the fix asks for more: Review and the design's line; with updating off, that line first and then the reason
      fixReview = true;
      await fake.control(scen()); await hostCall('market.check');
      ck('UI-r5-rv-page-review', await until(8_000, async () => J(await texts(`${BOX} .inst-b .btn`)) === J(['Review', 'Remove']) && J((await boxLines()).map(l => l.t)) === J(['1.3.0 asks for new permissions.'])
        && (await text1('.pg .revp .d')).endsWith('1.3.0 is listed and is not revoked.')), J([await texts(`${BOX} .inst-b .btn`), await boxLines()]));
      await fake.control(scen({ signWith: 'release' })); await hostCall('market.check');
      ck('UI-r5-rv-page-review-off', await until(8_000, async () => J((await boxLines()).map(l => l.t)) === J(['1.3.0 asks for new permissions.', 'Updating is off: the plugin list could not be verified'])
        && await q<boolean>(`document.querySelector(${J(`${BOX} .inst-b .btn`)}).classList.contains('dis')`)), J(await boxLines()));
      fixReview = false;
      await fake.control(scen()); await hostCall('market.check');
      ck('UI-r5-rv-page-back', await until(8_000, async () => J(await texts(`${BOX} .inst-b .btn`)) === J(['Update to 1.2.0', 'Remove']) && (await count(`${BOX} .stl`)) === 0), J(await texts(`${BOX} .inst-b .btn`)));
      // The fix is listed under an author that only looks like the installed one: Review, the identity sentence in the bad tone, the button off while the
      // call waits for the prompt; a Deny skips that version, and the page's Review sends `force` then (the host leaves a skipped version alone otherwise)
      fixAlike = true;
      await fake.control(scen()); await hostCall('market.check');
      ck('UI-r5-rv-alike-page', await until(8_000, async () => J(await texts(`${BOX} .inst-b .btn`)) === J(['Review', 'Remove'])), J(await texts(`${BOX} .inst-b .btn`)));
      const alike = await boxLines();
      ck('UI-r5-rv-alike-line', alike.length === 1 && alike[0].cls === 'stl bad' && alike[0].t.startsWith('1.2.5 needs your review. Author changes from \u201cUpdate Author\u201d to \u201cUpd\u0430te Author\u201d (U+0061 becomes U+0430).')
        && alike[0].t.includes('looks like the old one but is spelled differently'), J(alike));
      const a0 = attempts.length;
      ck('UI-r5-rv-alike-click', await clickG(`${BOX} .inst-b .btn`, 0) && await promptShown(idU) && attempts.length === a0 + 1 && attempts[a0].m === 'market.update' && attempts[a0].id === idU && attempts[a0].gesture && !attempts[a0].force
        && J(await dlg()) === J(["Don't allow", 'Allow update']), J([attempts.slice(a0), await dlg()]));
      const goOff = () => q<boolean>(`document.querySelector(${J(`${BOX} .inst-b .btn`)}).getAttribute('aria-disabled') === 'true'`);
      ck('UI-r5-rv-alike-working', await goOff(), String(await goOff()));
      ck('UI-r5-rv-alike-deny', await dlgClick("Don't allow") && await quiet() && await until(8_000, async () => !(await goOff())) && (await viewOf(idU))?.installed === '1.1.0'
        && (await hostCall<{ rows: { id: string; skipped: boolean }[] }>('market.updates')).v.rows.some(r => r.id === idU && r.skipped), J((await hostCall('market.updates')).v));
      // the version is skipped now: the page still offers Review, and a press must reach the host as a forced Update (the prompt opens again; still no Keep)
      const a1 = attempts.length;
      ck('UI-r5-rv-skipped-page', J(await texts(`${BOX} .inst-b .btn`)) === J(['Review', 'Remove']) && (await boxLines()).length === 1, J([await texts(`${BOX} .inst-b .btn`), await boxLines()]));
      ck('UI-r5-rv-skipped-review', await clickG(`${BOX} .inst-b .btn`, 0) && await promptShown(idU) && attempts.length === a1 + 1 && attempts[a1].m === 'market.update' && attempts[a1].id === idU && attempts[a1].gesture && attempts[a1].force
        && J(await dlg()) === J(["Don't allow", 'Allow update']), J([attempts.slice(a1), await dlg()]));
      ck('UI-r5-rv-skipped-deny', await dlgClick("Don't allow") && await quiet() && (await viewOf(idU))?.installed === '1.1.0' && await until(8_000, async () => !(await goOff())), J(await texts(`${BOX} .inst-b .btn`)));
      fixAlike = false;
      await fake.control(scen()); await hostCall('market.check');
      ck('UI-r5-rv-alike-gone', await until(8_000, async () => J(await texts(`${BOX} .inst-b .btn`)) === J(['Update to 1.2.0', 'Remove']) && (await count(`${BOX} .stl`)) === 0), J(await texts(`${BOX} .inst-b .btn`)));
      // back to Settings > Plugins, where the rows are checked
      ck('UI-r5-rv-to-settings', await click0('.rail .ri.host[title="Settings"]') && await click0('.snav .si[data-page="plugins"]') && await until(8_000, () => exists(cellOf(idU, 'status'))), String(await route()));
    }
    // A fix that asks for more opens the review prompt; the revoked version cannot run, so the prompt offers no "Keep 1.1.0"
    fixReview = true;
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-rv-fix-review-row', await until(8_000, async () => (await rowOf(idU)) === J({ tag: 'Revoked', btns: ['Review', 'Remove'], on: false })), await rowOf(idU));
    ck('UI-rv-fix-review-prompt', await gq<boolean>(`(() => { [...document.querySelectorAll(${J(cellOf(idU, 'act') + ' .btn')})].find(x => x.textContent.trim() === 'Review').click(); return true; })()`) && await promptShown(idU)
      && J(await dlg()) === J(["Don't allow", 'Allow update']) && (await text1('.dlg .lead')) === 'Only what is new is listed. If you do not allow it, the plugin stays off until you do.', J([await dlg(), await text1('.dlg .lead')]));
    ck('UI-rv-fix-review-deny', await dlgClick("Don't allow") && await quiet() && (await viewOf(idU))?.installed === '1.1.0' && await until(8_000, async () => JSON.parse(await rowOf(idU)).btns.join() === 'Remove'), await rowOf(idU));
    fixReview = false;
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-rv-fix-plain-again', await until(8_000, async () => (await rowOf(idU)) === J({ tag: 'Revoked', btns: ['Update to 1.2.0', 'Remove'], on: false })), await rowOf(idU));
    // Update to the fix: a click, a gesture, the plugin leaves the revoked state
    ck('UI-rv-update-click', await gq<boolean>(`(() => { [...document.querySelectorAll(${J(cellOf(idU, 'act') + ' .btn')})].find(x => /^Update/.test(x.textContent.trim())).click(); return true; })()`)
      && await until(20_000, async () => n$('market.update', true) > 0 && attempts.some(a => a.m === 'market.update' && a.id === idU && a.gesture)), J(attempts.filter(a => a.m === 'market.update')));
    ck('UI-rv-update-result', await until(30_000, async () => (await text1(`${cellOf(idU, 'status')} .tag`)) !== 'Revoked' && (await text1(`${cellOf(idU, 'ver')}`)) === 'v1.2.0'), J([await rowOf(idU), await text1(`${cellOf(idU, 'ver')}`)]));
    revokeInstalled = false; revokeBuiltIn = false;
    await fake.control(scen()); await hostCall('market.check');
    await quiet();
    ck('UI-rv-back-to-list', await openMarket() && (await names()).length === 8);

    // ---- UI-identity: an update listed under an author that only looks like the installed one is flagged on the page and in the prompt -----------------------
    lookalikeW = true;
    ck('UI-id-check', await checkNow({}, 'Signed index verified') && await until(8_000, async () => ((await hostCall<{ rows: { id: string; identity?: { author?: { lookalike?: boolean } } }[] }>('market.updates')).v.rows ?? []).some(r => r.id === idW && r.identity?.author?.lookalike === true)));
    ck('UI-id-page', await openPage('Market Review', idW) && await until(5_000, async () => (await text1(`${BOX} .stl span`)).startsWith('1.2.0 needs your review.')), await text1(`${BOX} .stl span`));
    const idLine = await text1(`${BOX} .stl span`);
    ck('UI-id-page-text', idLine.includes('Author changes from “Review Author” to “Revіew Author” (U+0069 becomes U+0456).') && idLine.includes('looks like the old one but is spelled differently')
      && !idLine.includes('asks for new permissions') && J(await texts(`${BOX} .inst-b .btn`)).startsWith('["Review"'), idLine);
    // The same change of author with a new permission keeps the design's "asks for new permissions" before the identity sentences
    growW = true;
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-id-page-grew', await until(8_000, async () => (await text1(`${BOX} .stl span`)).startsWith('1.2.0 asks for new permissions. Author changes from “Review Author” to “Revіew Author”')), await text1(`${BOX} .stl span`));
    growW = false;
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-id-page-back', await until(8_000, async () => (await text1(`${BOX} .stl span`)).startsWith('1.2.0 needs your review.')), await text1(`${BOX} .stl span`));
    // a look-alike is the bad tone on the page and on the card (a different author is the warning tone)
    ck('UI-r5-id-tone-alike', await q<boolean>(`document.querySelector(${J(`${BOX} .stl`)}).classList.contains('bad')`));
    await backToList();
    ck('UI-r5-id-card-alike', (await cardTxt('Market Review', '.ft .tag')) === 'Update 1.2.0 · looks alike' && (await cardQ<string>('Market Review', "c.querySelector('.ft .tag').className")) === 'tag bad', await cardTxt('Market Review', '.ft .tag'));
    ck('UI-r5-id-reopen', await openPage('Market Review', idW));
    ck('UI-id-click', await clickG(`${BOX} .inst-b .btn`, 0) && await promptShown(idW));
    const idRow = await q<{ sl: string; txt: string } | null>(`(() => { const r = [...document.querySelectorAll('.dlg .sum.bad')].find(x => x.querySelector('.sl').textContent === 'Looks alike'); return r ? { sl: r.querySelector('.sl').textContent, txt: r.textContent } : null; })()`);
    ck('UI-id-prompt', !!idRow && idRow.txt.includes('U+0456') && (await text1('.dlg .pbox .sub')).endsWith('· signed') && J(await dlg()) === J(['Keep 1.1.0', 'Allow update']), J([idRow, await dlg()]));
    ck('UI-id-keep', await dlgClick('Keep 1.1.0') && await quiet());
    lookalikeW = false;
    await backToList();
    await checkNow({}, 'Signed index verified');
    // Another author, not a look-alike: the tag and the page's line read "changed" in the warning tone (precedence: looks alike > changed > needs review)
    changedW = true;
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-r5-id-card-changed', await until(8_000, async () => (await cardTxt('Market Review', '.ft .tag')) === 'Update 1.2.1 · changed') && (await cardQ<string>('Market Review', "c.querySelector('.ft .tag').className")) === 'tag warn', await cardTxt('Market Review', '.ft .tag'));
    ck('UI-r5-id-page-changed', await openPage('Market Review', idW) && await until(5_000, async () => (await text1(`${BOX} .stl span`)) === '1.2.1 needs your review. Author changes from “Review Author” to “Other Author”.')
      && await q<boolean>(`(() => { const s = document.querySelector(${J(`${BOX} .stl`)}); return s.classList.contains('warn') && !s.classList.contains('bad'); })()`), await text1(`${BOX} .stl span`));
    await backToList();
    changedW = false;
    await fake.control(scen()); await hostCall('market.check');
    ck('UI-r5-id-changed-gone', await until(8_000, async () => (await cardTxt('Market Review', '.ft .tag')) === 'Installed'), await cardTxt('Market Review', '.ft .tag'));

    // ---- The source line, the filter, the banner, the private page ----------------------------------------------------------------
    await marketSourcesChecks({ h, check: ck, backToList });

    // ---- UI-mp-narrow  -------------------------------------------------------------------------------------------------
    ck('UI-mp-narrow-list', await sizeTo(1000, 700, 'narrow') && await until(5_000, () => exists('.main .tscroll .tiles.g2')) && !(await exists('.main .tscroll .tiles.g3')) && (await names()).length === 8);
    { const r = await q<CursorReport>(cursorJs()); ck('UI-cursor-market-narrow', cursorOk(r) && r.n > 10, JSON.stringify(r)); }
    ck('UI-mp-narrow-page', await openPage('Market Stall', idS) && (await exists(`${BOX} .btn.lg.p`)) && (await exists('.pg')));
    ck('UI-mp-narrow-install', await clickG(`${BOX} .btn.lg.p`) && await until(15_000, async () => /^Downloading \d+\.\d of \d+\.\d MB$/.test(await text1(`${BOX} .inst-r`))) && (await exists(`${BOX} .meter i`)), await text1(`${BOX} .inst-r`));
    fake.stop(); // The connection goes while the download runs; the list is the cached one
    ck('UI-mp-narrow-failed', await until(30_000, async () => (await text1(`${BOX} .err span`)) === 'Install failed: the download did not finish; check your connection.') && J(await texts(`${BOX} .inst-b .btn`)) === J(['Retry', 'Report on Discord']), await text1(`${BOX} .inst-r`));
    await hostCall('market.check');
    ck('UI-mp-narrow-offline', await backToList() && await until(8_000, async () => (await tagText()) === 'Plugin list not reachable') && (await exists('.main .mp-over')) && (await exists('.mp-dim .tiles.g2')) && (await count('.mp-dim .pc')) === 8, await tagText());
    { const r = await q<CursorReport>(cursorJs()); ck('UI-cursor-market-offline', cursorOk(r), JSON.stringify(r)); }
    ck('UI-mp-no-stray-calls', attempts.filter(a => !a.gesture).length === deliberate, JSON.stringify(attempts.filter(a => !a.gesture)));
    ck('UI-mp-strings-as-text', !(await q<boolean>('window.__xss === 1')));
  } catch (e) {
    console.log(`FAIL UI-mode ${String((e as Error)?.stack ?? e).slice(0, 600)}`);
    failed.push('UI-mode');
  } finally {
    f?.stop();
    try { fs.rmSync(path.join(updaterStateDir(app.getPath('userData'), TEST_BUILD), 'updates.json'), { force: true }); } catch { /* the profile is a throwaway */ }
  }
  clearTimeout(timer);
  done(failed.length === 0, failed.join(' | '));
}
