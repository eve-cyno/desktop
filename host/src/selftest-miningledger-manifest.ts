// Node-only self-test of the Mining Ledger plugin's manifest and of its move to the Marketplace (the app no longer ships it): node dist/selftest-miningledger-manifest.js
// - The manifest: the host parses plugins/miningledger/plugin.json with parseManifest and the plugin's exact asks are pinned: every character, the
//   mining family, the data host and no ESI.
// - ML-move-* ("Data survival"): the ledger's data survives the move from the bundled root to a
//   Marketplace install, except the permission reset of a revoked `network`. Each check starts from a 0.1.0-shaped profile under a mkdtemp
//   folder: the grant record as the bundled 0.1.0 copy wrote it (desktop-v0.1.0 host/src/grants.ts: version 0.1.0, the five grants, provides and
//   background false, no sawNames) and the storage the ledger writes (plugins/miningledger/src/store.ts: names, baselineT, basis, prices). The archive
//   is built from the working tree by the plugin's own build.mjs and archive.mjs; its listing is written here from the built plugin.json (author and
//   all, nothing added: before the manifest names an author the parser drops the listing). The real index client, installer, grant store, install
//   records, zip reader, registry, updater and uninstaller run against test/fake-release/server.mjs on 127.0.0.1 (heads signed with the committed TEST
//   index key). The built-in rule is main.ts's isBuiltInPlugin (a root other than the installed one holds the id). Every socket the run opens is
//   checked to be 127.0.0.1.
// No output line names a path.
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import * as semver from 'semver';
import { parseManifest } from './manifest';
import type { ManifestV1 } from './manifest';
import { GrantStore, emptyGranted, requested, revokeGrant } from './grants';
import type { PermissionPrompter } from './grants';
import { couldSeeNames, wipePlugin } from './reset';
import { downloadVerified, fetchBounded } from './fetchbounded';
import { Installer } from './market/installer';
import type { InstallState } from './market/installer';
import { MarketClient, MarketStateFile } from './market/client';
import { freeBytesOf, installedPluginRules, listingAdmit, revocationIn } from './market/wire';
import { listingDifference, parseCatalog } from './market/indexformat';
import type { IndexHead } from './market/indexformat';
import { InstallRecords } from './market/records';
import { PluginUpdates } from './market/updates';
import { trustedKeys } from './trustkeys';
import { PluginRegistry } from './loader';
import type { Runtime } from './loader';
import { Contributions } from './contributions';
import { ServiceBroker } from './services';
import { disposeStorage, forgetStorage, storageFor } from './storage';
import { PendingUninstalls, Uninstaller, storeDeps } from './uninstall';
import { isRemovable } from './paths';
import { ThemePackages } from './themes/packages';
import { selftest } from './selfcheck';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-move-'));
const suite = selftest('miningledger-manifest');
// The temp folder's path (a user name on Windows) never reaches the output.
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.split(root).join('<tmp>').slice(0, 1500) : ''}`);
};
const codeOf = (e: unknown): string => String((e as { code?: unknown })?.code ?? 'none');

const repo = path.resolve(__dirname, '..', '..');
const json = JSON.parse(fs.readFileSync(path.join(repo, 'plugins', 'miningledger', 'plugin.json'), 'utf8')) as Record<string, unknown>;
let m: ManifestV1 | null = null;

function manifestChecks(): void {
  try { m = parseManifest(json); } catch (e) { check('ML-parse', false, String((e as Error).message).slice(0, 300)); }
  if (m) {
    const p = m.permissions;
    check('ML-parse: the host parses plugin.json and its id is dev.evecyno.miningledger', m.id === 'dev.evecyno.miningledger', m.id);
    check('ML-characters: characters is all', p.characters === 'all', String(p.characters));
    check('ML-network: network holds the data host only', JSON.stringify(p.network) === '["https://data.eve-cyno.dev"]', JSON.stringify(p.network));
    check('ML-no-esi: no esi and no logs', (p.esi?.length ?? 0) === 0 && (p.logs?.length ?? 0) === 0);
    check('ML-game-events: the mining family only, files on', JSON.stringify(p.gameEvents) === '["mining"]' && p.files === true, JSON.stringify(p.gameEvents));
    check('ML-storage: quota 1 MB', p.storage?.quotaMB === 1, String(p.storage?.quotaMB));
    check('ML-no-services: contributes no services', (m.contributes?.services?.length ?? 0) === 0);
    check('ML-author: the author is EVE-Cyno (first-party, the Marketplace entry names it too)', m.author === 'EVE-Cyno', String(m.author));
    // The plugin's version is its own (Marketplace releases), no longer the app's: set-version.mjs leaves the file alone.
    check('ML-version-own: a plain x.y.z, not read from host/package.json', /^\d+\.\d+\.\d+$/.test(m.version), m.version);
  }
}

// ---- ML-move-*: the harness ------------------------------------------------------------------------------------------------------

// Every socket goes to 127.0.0.1 (no request of this run reaches the network).
const hostsSeen: string[] = [];
for (const name of ['node:http', 'node:https']) {
  const mod = require(name) as { request: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown };
  for (const fn of ['request', 'get'] as const) {
    const orig = mod[fn];
    mod[fn] = function (this: unknown, ...a: unknown[]) {
      const o = a[0];
      hostsSeen.push(typeof o === 'string' || o instanceof URL ? new URL(String(o)).hostname : String((o as { hostname?: unknown })?.hostname ?? ''));
      return orig.apply(this, a);
    };
  }
}

type Obj = Record<string, unknown>;
const ID = 'dev.evecyno.miningledger';
const PLUGIN = path.join(repo, 'plugins', 'miningledger');
const UA = 'EVE-Cyno/0.9.0';
const DAY = 86_400_000;
const J = JSON.stringify;
const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
const bytesOf = (f: string): Buffer | null => { try { return fs.readFileSync(f); } catch { return null; } };
const fileSha = (f: string): string | null => { const b = bytesOf(f); return b ? sha(b) : null; };
const same = (a: Buffer | null, b: Buffer | null): boolean => a !== null && b !== null && a.equals(b);
const readJson = (f: string): unknown => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as unknown; } catch { return 'unreadable'; } };
const listDir = (p: string): string[] => { try { return fs.readdirSync(p).sort(); } catch { return []; } };
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
const waitFor = async (pred: () => boolean, ms = 3000): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await new Promise<void>(r => setTimeout(r, 10)); } return pred(); };

// ---- the fake release server (test/fake-release/server.mjs) -------------------------------------------------------------------------

type Req = { method: string; path: string };
type Server = { prefix: string; url: string; control(s: unknown): Promise<void>; log(): Promise<Req[]>; clear(): Promise<void>; stop(): void };
async function startServer(): Promise<Server> {
  const script = path.resolve(__dirname, '../test/fake-release/server.mjs');
  const proc = cp.spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
  const line = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('fake server did not start')), 10000);
    proc.stdout!.on('data', (c: Buffer) => { buf += c.toString(); const i = buf.indexOf('\n'); if (i >= 0) { clearTimeout(t); resolve(buf.slice(0, i)); } });
    proc.once('exit', () => { clearTimeout(t); reject(new Error('fake server exited')); });
  });
  const mm = /^FAKE_RELEASE (\d+) ([0-9a-f]{32})$/.exec(line.trim());
  if (!mm) throw new Error('fake server: bad first line');
  const port = Number(mm[1]), token = mm[2];
  const http = require('node:http') as typeof import('node:http');
  const ctl = (method: string, p: string, body?: unknown) => new Promise<string>((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const r = http.request({ hostname: '127.0.0.1', port, path: p, method, agent: false, headers: { 'X-Control-Token': token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString()));
    });
    r.on('error', reject); r.end(data);
  });
  const base = `http://127.0.0.1:${port}`;
  return {
    prefix: `${base}/v1/`, url: `${base}/v1/index.json`,
    control: async s => { await ctl('POST', '/__control', s); },
    log: async () => JSON.parse(await ctl('GET', '/__control/log')) as Req[],
    clear: async () => { await ctl('POST', '/__control/clear'); },
    stop: () => { try { proc.stdin!.end(); } catch { /* gone */ } proc.kill(); },
  };
}

// ---- the archive: the plugin's own build.mjs and archive.mjs over the working tree -------------------------------------------------

type Built = { dir: string; json: Obj; m: ManifestV1; version: string; buf: Buffer; file: string };
const node = (script: string, args: string[]): void => {
  const r = cp.spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8', timeout: 240_000 });
  if (r.status !== 0) throw new Error(`${path.basename(script)} exited ${String(r.status)}`); // its output is not shown: a tsc error names a file path
};
function archiveOf(dir: string): Built {
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as Obj;
  const out = path.join(root, 'archives');
  fs.mkdirSync(out, { recursive: true });
  node(path.join(PLUGIN, 'scripts', 'archive.mjs'), ['--src', dir, '--out', out]);
  const file = `${ID}-${String(j.version)}.zip`;
  return { dir, json: j, m: parseManifest(j), version: String(j.version), buf: fs.readFileSync(path.join(out, file)), file };
}
/** dist/<id>/ built from the working tree, then its archive (the same two scripts a release runs). */
function buildFromTree(): Built {
  node(path.join(PLUGIN, 'scripts', 'build.mjs'), []);
  return archiveOf(path.join(PLUGIN, 'dist', ID));
}
/** The built folder at another version (the update's second listed version: the same files and permissions). */
function atVersion(b: Built, version: string): Built {
  const dir = path.join(root, `v-${version}`, ID);
  fs.cpSync(b.dir, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), J({ ...b.json, version }, null, 2));
  return archiveOf(dir);
}

/**
 * The listing of these builds (newest first) as an entry would carry it, written from the built plugin.json: id, name and author copied as they are (no
 * author in the manifest: none in the listing), first-party, the archive's SHA-256 and size, engines and permissions verbatim.
 */
function listingOf(srv: Server, bs: Built[]): Obj {
  const top = bs[0].json;
  return {
    id: top.id, type: 'plugin', name: top.name, author: top.author, firstParty: true, summary: top.description, description: '', categories: ['industry'], source: null,
    versions: bs.map(b => ({ version: b.version, released: '2026-11-20', changes: '', archive: { url: `${srv.prefix}archives/${b.file}`, sha256: sha(b.buf), size: b.buf.length },
      engines: (b.json.engines as Obj)['eve-cyno-api'], permissions: b.json.permissions })),
  };
}
let gen = Date.now() - 3_600_000;
/** A new signed head (generated later than the last) naming a catalog of these builds, their archives served. */
async function publish(srv: Server, bs: Built[]): Promise<void> {
  gen += 1000;
  const generated = stamp(gen);
  await srv.control({ index: {
    head: { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY) }, catalog: { schema: 1, generated, plugins: [listingOf(srv, bs)], revoked: [] },
    archives: Object.fromEntries(bs.map(b => [b.file, { data: b.buf.toString('base64') }])),
  } });
  await srv.clear();
}

// ---- the 0.1.0-shaped profile --------------------------------------------------------------------------------------------------

// What the bundled 0.1.0 copy's first Allow stored (desktop-v0.1.0 grants.ts ensureGrantNow: requested(m) as the grant, `flags(narrowed)` = provides and background).
const GRANTED_010 = {
  characters: 'all', selected: [], esi: [], logs: [], clipboard: [], network: ['https://data.eve-cyno.dev'], gameEvents: ['mining'],
  flags: { overlays: false, hotkeys: false, windowThumbnails: false, windows: false, notifications: false, ai: false, account: false, files: true, fit: false, localNetwork: false },
  storageMB: 1, databaseMB: 0, services: {},
};
const REC_010 = { pluginId: ID, version: '0.1.0', granted: GRANTED_010, decidedAt: '2026-11-12T09:00:00.000Z', provides: false, background: false };
// The keys store.ts writes (KEYS: names, baselineT, basis, prices), non-empty.
const STORE_010: Obj = {
  names: { 'c:1': 'Miner One', 'c:2': 'Miner Two' }, baselineT: 1762938000000, basis: 'jita',
  prices: { v: 1, fetchedAt: 1762938000000, asOf: 1762934400000, average: [[1230, 12.5], [1228, 18.25]], jita: [[1230, 13.1]], fallback: [1228], unresolved: [] },
};
const CHAR = 90000001;
let M010: ManifestV1 | null = null; // the bundled 0.1.0 copy's manifest (the release set its version; it named no author)

let seq = 0;
/** A profile as 0.1.0 left it: grants.json with the ledger's record, its storage.json. `revokeNetwork`: then revoked by the real revokeGrant (Settings > Privacy). */
async function profile(o: { record?: Obj; revokeNetwork?: boolean; storage?: Obj } = {}): Promise<string> {
  const userData = path.join(root, `p${++seq}`, 'electron');
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'grants.json'), J({ version: 1, plugins: { [ID]: o.record ?? REC_010 } }));
  if (o.revokeNetwork) {
    const s = new GrantStore(path.join(userData, 'grants.json'));
    s.load();
    await revokeGrant(s, M010!, 'network');
  }
  const st = path.join(userData, 'plugins', ID, 'storage.json');
  fs.mkdirSync(path.dirname(st), { recursive: true });
  fs.writeFileSync(st, J(o.storage ?? STORE_010));
  return userData;
}

// ---- a world: what main.ts wires over one profile ------------------------------------------------------------------------------

type Ask = Parameters<PermissionPrompter['ask']>[0];
type World = {
  userData: string; installedDir: string; staging: string; dataDir: string; storageFile: string; grantsFile: string;
  grants: GrantStore; records: InstallRecords; reg: PluginRegistry; client: MarketClient; installer: Installer; updates: PluginUpdates; uninstaller: Uninstaller;
  asked: Ask[]; answers: ('allow' | 'deny')[]; resets: boolean[]; notices: string[];
};
let built: Built | null = null;
function world(srv: Server, userData: string, bundled: boolean): World {
  const r = path.dirname(userData);
  const bundledDir = path.join(r, 'bundled'), installedDir = path.join(userData, 'plugins', 'installed'), staging = path.join(userData, 'plugins', 'staging');
  fs.mkdirSync(bundledDir, { recursive: true });
  if (bundled) fs.cpSync(built!.dir, path.join(bundledDir, ID), { recursive: true }); // a build that still ships the plugin
  const roots = [bundledDir, installedDir];
  const isBuiltIn = (id: string): boolean => roots.some(d => d !== installedDir && fs.existsSync(path.join(d, id))); // main.ts isBuiltInPlugin
  const w = {
    userData, installedDir, staging, dataDir: path.join(userData, 'plugins', ID), storageFile: path.join(userData, 'plugins', ID, 'storage.json'),
    grantsFile: path.join(userData, 'grants.json'), asked: [], answers: [], resets: [], notices: [],
  } as unknown as World;
  const grants = new GrantStore(w.grantsFile);
  grants.load();
  const records = new InstallRecords(path.join(userData, 'market', 'installed.json'));
  const rules = installedPluginRules({ records, installedDir, isBuiltIn });
  const pending = new PendingUninstalls(path.join(userData, 'uninstall-pending.json'));
  const prompter: PermissionPrompter = { ask: async req => { w.asked.push(req); return { decision: w.answers.shift() ?? 'deny' }; } };
  // The real permission wipe over the profile's plugin storage (no Electron partition here).
  const wipe = async (id: string, prompted: boolean): Promise<void> => {
    w.resets.push(prompted);
    await wipePlugin({ storage: () => storageFor(userData, m!, emptyGranted()), issued: () => new Set(), clearPartition: async () => {}, notice: () => {} }, id, prompted);
  };
  let reg: PluginRegistry | undefined;
  const contributions = new Contributions({ storage: mm => storageFor(userData, mm, emptyGranted()), activate: (id, command) => reg!.activate(id, { command }) });
  const services = new ServiceBroker({ activate: (id, iface) => reg!.activate(id, { service: iface }), validate: async () => ({ ok: true }) });
  const runtime: Runtime = { start: async () => {}, isReady: () => true, whenReady: async () => {}, send: () => {}, stop: () => {} };
  reg = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
    dirs: () => roots, installedDir, grants, prompter, services, contributions, runtime,
    proxyFactory: () => ({ start: async () => 0, stop: () => {}, watch: () => {} }), admit: rules.admit, sourceOf: rules.sourceOf, builtIn: isBuiltIn,
    skip: id => pending.has(id), resetPlugin: (id, prompted) => wipe(id, prompted),
  });
  const market = path.join(userData, 'market');
  const client = new MarketClient({
    dir: market, keys: trustedKeys('index', true), indexUrl: srv.url, prefix: srv.prefix, allowLoopbackHttp: true, userAgent: UA, fetch: fetchBounded,
    checkOn: () => true, now: Date.now, later: () => () => {}, admit: listingAdmit,
  });
  const state = new MarketStateFile(path.join(market, 'state.json'));
  state.patch({ autoPlugins: false }); // the update is the user's Update: nothing stages by itself during a check
  const themes = new ThemePackages({ addedDir: path.join(userData, 'themes'), bundledDir: path.join(r, 'bundled-themes'), bundledOn: () => [], log: () => {} });
  themes.load();
  const revocationOf = (id: string, v: string) => revocationIn(client.catalog(), id, v);
  const installer = new Installer({
    userData, installedDir, client, revocationOf, download: downloadVerified, registry: reg, grants, prompter, providersFor: mm => services.providersFor(mm),
    resetPlugin: (mm, prompted) => wipe(mm.id, prompted),
    themes: { addBytes: (j, l) => themes.addBytes(j, l), hasRoomFor: id => themes.hasRoomFor(id), hasBundled: id => themes.hasBundled(id) },
    records, isBuiltIn, pendingUninstall: id => pending.has(id), freeBytes: freeBytesOf, userAgent: UA, allowLoopbackHttp: true,
  });
  const updates = new PluginUpdates({
    client, installer, registry: reg, grants, prompter, providersFor: mm => services.providersFor(mm), reset: (id, prompted) => wipe(id, prompted),
    themes: { addBytes: (j, l) => themes.addBytes(j, l), list: () => themes.list() }, state, revocationOf, records, isBuiltIn, installedDir,
    journal: path.join(staging, 'swap.json'), notice: n => { w.notices.push(n.title); }, nameOf: id => reg!.manifestOf(id)?.name ?? 'A plugin', colorClass: () => 'c-1',
    pendingUninstall: id => pending.has(id), checkOn: () => true,
  });
  const noop = (): void => {};
  const uninstaller = new Uninstaller(storeDeps({
    userData, registry: reg, removable: dir => isRemovable(dir, installedDir), bundled: isBuiltIn, pluginDir: id => path.join(installedDir, id),
    popouts: { close: noop }, windowState: { setPopout: noop, flush: () => true }, clipboard: { forget: noop, dropPlugin: noop }, tiles: { forget: noop, flush: () => true },
    contributions, notifications: { dropFor: noop }, prefs: { forget: noop }, ai: { forgetPlugin: noop }, grants, describe: () => ({ colorClass: 'c-1', icon: 'chart' }),
    issuedKeys: { forget: noop, flush: () => true }, storage: { forget: forgetStorage, dispose: disposeStorage }, clearPartition: async () => {},
    esi: { forget: async () => undefined }, onState: noop, afterRemove: id => records.delete(id),
  }), pending);
  return Object.assign(w, { grants, records, reg, client, installer, updates, uninstaller });
}
/** A start as main.ts makes it (the cached index, the staging recovered, the staged updates, the scan and the starts): the first start after the update. */
async function boot(w: World): Promise<void> {
  w.client.load();
  w.installer.recover();
  await w.updates.applyStaged();
  const all = w.reg.startAll();
  w.updates.confirmStarted();
  await all;
}
/** The first start, the index checked (the listing of `bs`), then the install answered `answer`. */
async function installAs(srv: Server, w: World, answer: 'allow' | 'deny', bs: Built[] = [built!]): Promise<{ s: InstallState; index: string }> {
  await boot(w);
  await publish(srv, bs);
  const cs = await w.client.checkNow();
  w.answers.push(answer);
  const s = await w.installer.install(ID);
  if (s.phase === 'installed') await waitFor(() => w.reg.state(ID) === 'running');
  return { s, index: cs.phase };
}
/** Nothing of the plugin was installed: no installed folder, no record, not registered, the staging folder empty. */
const nothingInstalled = (w: World): boolean => !fs.existsSync(path.join(w.installedDir, ID)) && w.records.get(ID) === undefined && w.reg.state(ID) === undefined && listDir(w.staging).length === 0;
/** The storage check: storage.json byte-for-byte what the 0.1.0 profile held. ML-move-control proves it sees a wipe. */
const storageKept = (w: World, fixture: string | null): boolean => fixture !== null && fileSha(w.storageFile) === fixture;
const onDisk = (w: World): Obj | undefined => ((readJson(w.grantsFile) as { plugins?: Obj })?.plugins?.[ID] as Obj | undefined);

// ---- the checks ----------------------------------------------------------------------------------------------------------------

function mlSameAsk(): void {
  check('ML-move-same-ask: requested(m, true) deep-equals requested(m, false) for the shipped manifest (no built-in-only grant is lost)',
    m !== null && J(requested(m, true)) === J(requested(m, false)), m ? J({ builtIn: requested(m, true), market: requested(m, false) }) : 'no manifest');
}

function mlListingAdmitted(srv: Server): void {
  const b = built!;
  const generated = stamp(Date.now() - 3_600_000);
  const bytes = Buffer.from(J({ schema: 1, generated, plugins: [listingOf(srv, [b])], revoked: [] }));
  const head: IndexHead = { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY), catalog: { url: `${srv.prefix}catalog/${sha(bytes)}.json`, sha256: sha(bytes), size: bytes.length }, flags: Object.create(null) };
  const cat = parseCatalog(bytes, head, { prefix: srv.prefix, admit: listingAdmit });
  const l = cat.plugins.find(x => x.id === ID);
  const diff = l ? listingDifference(b.m, l, l.versions[0]) : 'no listing';
  check('ML-move-listing-admitted: the listing made from the shipped plugin.json passes parseCatalog with listingAdmit and has no listingDifference against it',
    l !== undefined && cat.dropped === 0 && diff === null, J({ ids: cat.plugins.map(x => x.id), dropped: cat.dropped, diff, author: l?.author ?? null, firstParty: l?.firstParty ?? null }));
}

async function mlBuiltinRefused(srv: Server): Promise<void> {
  const w = world(srv, await profile(), true);
  await boot(w);
  await publish(srv, [built!]);
  const cs = await w.client.checkNow();
  const askedBefore = w.asked.length;
  const s = await w.installer.install(ID);
  const archives = (await srv.log()).filter(x => x.path.startsWith('/v1/archives/'));
  check('ML-move-builtin-refused: with the id in a bundled root, install answers built_in (the rule the move removes); no archive requested, nothing asked',
    s.phase === 'failed' && s.error === 'built_in' && archives.length === 0 && w.asked.length === askedBefore && w.records.get(ID) === undefined,
    J({ s, index: cs.phase, archives: archives.length, asked: w.asked.length - askedBefore }));
}

async function mlInstallKeepsStorage(srv: Server): Promise<void> {
  const u = await profile();
  const w = world(srv, u, false);
  const fixture = fileSha(w.storageFile), loaded = w.grants.get(ID)?.version === '0.1.0';
  const { s, index } = await installAs(srv, w, 'allow');
  const a = w.asked[0], rec = w.records.get(ID), g = w.grants.get(ID), disk = onDisk(w);
  const want = requested(built!.m, false);
  check('ML-move-install-keeps-storage: no bundled root; install, Allow: an install\'s prompt (fresh), no A5 reset; storage.json byte-identical; the record first-party at the entry\'s version; the grant record rewritten with the five requested grants',
    loaded && s.phase === 'installed' && w.asked.length === 1 && a?.source === 'market' && a.previous === undefined && a.reset === false && w.resets.length === 0
    && storageKept(w, fixture) && rec?.firstParty === true && rec.version === built!.version
    && g?.version === built!.version && J(g.granted) === J(want) && disk?.version === built!.version && J(disk.granted) === J(want),
    J({ s, index, loaded, asked: w.asked.length, source: a?.source, previous: a?.previous ?? null, reset: a?.reset, resets: w.resets, storageKept: storageKept(w, fixture),
      record: rec ? { version: rec.version, firstParty: rec.firstParty } : null, grant: g ? { version: g.version, same: J(g.granted) === J(want) } : null }));
}

async function mlRevokedNetwork(srv: Server): Promise<void> {
  // Allow: the one loss path.
  const w = world(srv, await profile({ revokeNetwork: true }), false);
  const g0 = w.grants.get(ID);
  const shape = g0 !== undefined && g0.version === '0.1.0' && g0.granted.network.length === 0 && J(g0.revoked) === J(['network']) && J(g0.granted.gameEvents) === J(['mining'])
    && g0.sawNames === undefined && couldSeeNames(g0.granted, false, g0.revoked);
  const { s, index } = await installAs(srv, w, 'allow');
  const left = readJson(w.storageFile), g = w.grants.get(ID);
  check('ML-move-revoked-network (Allow): the 0.1.0 grant with network revoked as revokeGrant writes it (network empty, revoked [network], gameEvents kept); the prompt announces the A5 reset; Allow wipes the stored data to {} (names, baselineT, basis, prices) and grants network again (the revoke does not carry over)',
    shape && s.phase === 'installed' && w.asked.length === 1 && w.asked[0].reset === true && J(w.resets) === J([true]) && J(left) === '{}'
    && g?.version === built!.version && g.granted.network.length === 1 && g.revoked === undefined,
    J({ s, index, shape, reset: w.asked[0]?.reset, resets: w.resets, left, grant: g ? { version: g.version, network: g.granted.network.length, revoked: g.revoked ?? null } : null }));
  // Deny: nothing is wiped, nothing is written.
  const d = world(srv, await profile({ revokeNetwork: true }), false);
  const sb = bytesOf(d.storageFile), gb = bytesOf(d.grantsFile);
  const rd = await installAs(srv, d, 'deny');
  check('ML-move-revoked-network (Deny): the prompt announced the reset; Deny wipes nothing: storage.json and grants.json byte-identical, nothing installed',
    rd.s.phase === 'denied' && d.asked.length === 1 && d.asked[0].reset === true && d.resets.length === 0 && same(bytesOf(d.storageFile), sb) && same(bytesOf(d.grantsFile), gb) && nothingInstalled(d),
    J({ s: rd.s, index: rd.index, asked: d.asked.length, reset: d.asked[0]?.reset, resets: d.resets, storage: same(bytesOf(d.storageFile), sb), grants: same(bytesOf(d.grantsFile), gb) }));
  // A second fixture with `__settings`: the wipe keeps exactly that key (reset.ts filterStorage). The 0.1.0 copy never wrote one (no settings form).
  const SETTINGS = { shown: true };
  const t = world(srv, await profile({ revokeNetwork: true, storage: { ...STORE_010, __settings: SETTINGS } }), false);
  const rt = await installAs(srv, t, 'allow');
  const kept = readJson(t.storageFile);
  check('ML-move-revoked-network (__settings): with a __settings key the Allow keeps exactly that key',
    rt.s.phase === 'installed' && t.asked[0]?.reset === true && J(kept) === J({ __settings: SETTINGS }), J({ s: rt.s, index: rt.index, kept }));
}

async function mlNarrowedCharacters(srv: Server): Promise<void> {
  const w = world(srv, await profile({ record: { ...REC_010, granted: { ...GRANTED_010, characters: 'selected', selected: [CHAR] }, narrowed: true } }), false);
  const fixture = fileSha(w.storageFile), g0 = w.grants.get(ID);
  const loaded = g0?.narrowed === true && g0.granted.characters === 'selected' && J(g0.granted.selected) === J([CHAR]);
  const { s, index } = await installAs(srv, w, 'allow');
  const a = w.asked[0], g = w.grants.get(ID);
  check('ML-move-narrowed-characters: a grant narrowed to one character: the install\'s prompt asks for all (a fresh install does not keep the narrowing); no reset; storage unchanged',
    loaded && s.phase === 'installed' && w.asked.length === 1 && a.requested.characters === 'all' && a.reset === false && w.resets.length === 0 && storageKept(w, fixture)
    && g?.granted.characters === 'all' && g.narrowed === undefined,
    J({ s, index, loaded, asks: a?.requested.characters, reset: a?.reset, resets: w.resets, storageKept: storageKept(w, fixture), grant: g?.granted.characters ?? null }));
}

async function mlDenyKeepsAll(srv: Server): Promise<void> {
  const w = world(srv, await profile(), false);
  const sb = bytesOf(w.storageFile), gb = bytesOf(w.grantsFile);
  const { s, index } = await installAs(srv, w, 'deny');
  check('ML-move-deny-keeps-all: the prompt opened (one request for the id) and Deny ended the install in phase denied; nothing installed; storage.json and grants.json byte-identical',
    w.asked.length === 1 && w.asked[0].plugin.id === ID && s.phase === 'denied' && nothingInstalled(w) && same(bytesOf(w.storageFile), sb) && same(bytesOf(w.grantsFile), gb),
    J({ s, index, asked: w.asked.map(x => x.plugin.id), storage: same(bytesOf(w.storageFile), sb), grants: same(bytesOf(w.grantsFile), gb) }));
}

async function mlUpdateKeepsStorage(srv: Server): Promise<void> {
  const w = world(srv, await profile(), false);
  const fixture = fileSha(w.storageFile);
  const { s, index } = await installAs(srv, w, 'allow');
  const next = atVersion(built!, semver.inc(built!.version, 'patch')!);
  await publish(srv, [next, built!]);
  const cs = await w.client.checkNow();
  const r = s.phase === 'installed' ? await w.updates.update(ID) : null;
  await w.updates.settled();
  const T = path.join(w.installedDir, ID), rec = w.records.get(ID);
  const at = (readJson(path.join(T, 'plugin.json')) as Obj)?.version;
  check('ML-move-update-keeps-storage: a second listed version with the same permissions stages and applies (no prompt, no reset); storage unchanged; the record at the new version, first-party',
    s.phase === 'installed' && r?.phase === 'updated' && 'version' in r && r.version === next.version && at === next.version && w.reg.manifestOf(ID)?.version === next.version
    && w.asked.length === 1 && w.resets.length === 0 && storageKept(w, fixture) && rec?.version === next.version && rec.firstParty === true && listDir(w.staging).filter(n => n !== 'swap.json').length === 0,
    J({ s, index, check: cs.phase, r, at, asked: w.asked.length, resets: w.resets, storageKept: storageKept(w, fixture), record: rec ? { version: rec.version, firstParty: rec.firstParty } : null }));
}

async function mlUninstallRemoves(srv: Server): Promise<void> {
  const w = world(srv, await profile(), false);
  const { s, index } = await installAs(srv, w, 'allow');
  const had = fs.existsSync(w.storageFile);
  let u: unknown;
  try { u = await w.uninstaller.run(ID); } catch (e) { u = { threw: codeOf(e) }; }
  const done = (u as { phase?: string })?.phase === 'done';
  check('ML-move-uninstall-removes: uninstall (the four R20 steps) removes <userData>/plugins/<id>/ with the ledger storage, the installed folder, the install record and the grant record (a bundled copy could not be removed)',
    s.phase === 'installed' && had && done && !fs.existsSync(w.dataDir) && !fs.existsSync(path.join(w.installedDir, ID)) && w.records.get(ID) === undefined
    && w.grants.get(ID) === undefined && onDisk(w) === undefined && w.reg.state(ID) === undefined,
    J({ s, index, had, u, dataDir: fs.existsSync(w.dataDir), installed: fs.existsSync(path.join(w.installedDir, ID)), record: w.records.get(ID) !== undefined, grant: w.grants.get(ID) !== undefined }));
}

async function mlControl(srv: Server): Promise<void> {
  // The same install as ML-move-install-keeps-storage, the fixture grant with sawNames: the permission wipe runs, so the storage check must fail.
  const w = world(srv, await profile({ record: { ...REC_010, sawNames: true } }), false);
  const fixture = fileSha(w.storageFile), loaded = w.grants.get(ID)?.sawNames === true;
  const { s, index } = await installAs(srv, w, 'allow');
  const kept = storageKept(w, fixture);
  check('ML-move-control: the same install with sawNames in the fixture grant: the prompt announces the reset, the wipe runs, and the storage check fails as designed',
    loaded && s.phase === 'installed' && w.asked[0]?.reset === true && J(w.resets) === J([true]) && !kept,
    J({ s, index, loaded, reset: w.asked[0]?.reset ?? null, resets: w.resets, storageCheck: kept ? 'PASS (no wipe seen)' : 'FAIL (the wipe was seen)' }));
}

// ---- run -------------------------------------------------------------------------------------------------------------------------

const runA = async (label: string, f: () => Promise<void> | void): Promise<void> => {
  try { await f(); } catch (e) { check(label, false, `threw ${codeOf(e)} ${String((e as Error)?.message ?? e)}`.slice(0, 300)); }
};
async function moveChecks(): Promise<void> {
  mlSameAsk();
  if (m === null) return;
  const { author: _none, ...m010 } = json; // 0.1.0's manifest named no author
  M010 = parseManifest({ ...m010, version: '0.1.0' });
  const ids = ['ML-move-listing-admitted', 'ML-move-builtin-refused', 'ML-move-install-keeps-storage', 'ML-move-revoked-network', 'ML-move-narrowed-characters',
    'ML-move-deny-keeps-all', 'ML-move-update-keeps-storage', 'ML-move-uninstall-removes', 'ML-move-control'];
  try { built = buildFromTree(); } catch (e) { for (const id of ids) check(`${id}: the archive could not be built`, false, String((e as Error)?.message ?? e)); return; }
  let srv: Server | null = null;
  try {
    srv = await startServer();
    const s = srv;
    await runA('ML-move-listing-admitted', () => mlListingAdmitted(s));
    await runA('ML-move-builtin-refused', () => mlBuiltinRefused(s));
    await runA('ML-move-install-keeps-storage', () => mlInstallKeepsStorage(s));
    await runA('ML-move-revoked-network', () => mlRevokedNetwork(s));
    await runA('ML-move-narrowed-characters', () => mlNarrowedCharacters(s));
    await runA('ML-move-deny-keeps-all', () => mlDenyKeepsAll(s));
    await runA('ML-move-update-keeps-storage', () => mlUpdateKeepsStorage(s));
    await runA('ML-move-uninstall-removes', () => mlUninstallRemoves(s));
    await runA('ML-move-control', () => mlControl(s));
  } catch (e) { check('ML-move-server', false, String((e as Error)?.message ?? e)); }
  finally { srv?.stop(); }
  check('ML-sockets-loopback: every socket of the run went to 127.0.0.1', hostsSeen.length > 0 && hostsSeen.every(h => h === '127.0.0.1'), [...new Set(hostsSeen)].join());
}

async function main(): Promise<void> {
  manifestChecks();
  await moveChecks();
  fs.rmSync(root, { recursive: true, force: true });
  suite.end();
  process.exit();
}
void main();
