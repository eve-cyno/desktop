// Node-only self-test of Intel's move from the bundled root to a Marketplace install: node dist/selftest-intel-ext.js
// INT-move-* (behaviour decided 2026-11-20):
// - Every check starts from a 0.1.0-shaped profile under a mkdtemp folder, read from the tag desktop-v0.1.0 (a64f9ff4), never guessed:
//   - the grant record as the bundled 0.1.0 copy wrote it (desktop-v0.1.0 host/src/grants.ts: ensureGrantNow stores requested(m, true) with the providers
//     resolved, `provides` false, `background` true; setChatChannels adds `chatChannels`; GrantStore writes {version: 1, plugins});
//   - the storage the 0.1.0 Intel wrote: `regions` (plugins/intel/src/pages/main.ts REGIONS_KEY, ChannelRegions.toJSON {format: 1, channels}) and the host's
//     `__settings` (contributions.ts SETTINGS_KEY; the 0.1.0 manifest has a settings form). The keys later builds added are opaque to the host: the byte
//     compare covers any key.
// - The archive is built from the working tree by Intel's own build.mjs and archive.mjs. Its listing is written here from the built plugin.json (author and
//   all, nothing added: while the manifest names no author the parser drops the listing, so every install check fails first until it names one).
// - The real index client, installer, grant store, install records, zip reader, registry, updater and uninstaller run against test/fake-release/server.mjs
//   on 127.0.0.1 (heads signed with the committed TEST index key); every socket the run opens is checked to be 127.0.0.1. The Map stays bundled: its
//   manifest is registered with the service broker as the provider of evecyno.map (the registry never starts it).
// - The built-in rules are main.ts's isBuiltInPlugin (a root other than the installed one holds the id) and PluginHost.isBuiltIn (plugins.ts: that rule AND a
//   registry entry from a non-strict root). The installed copy's namespaces are read as plugins.ts openPage reads them: namespacesFor(granted, IMPLEMENTED,
//   manifest, PluginHost.isBuiltIn(id), the registry's firstPartyExempt(id)). The registry gets the real rules' originOf (wire.ts installedPluginRules over the
//   install records), as main.ts gives it, so the first-party verdict (the first-party host rule, firstpartyallow.ts) is the product's.
// - The permission reset needs `network` and `services` both revoked. desktop-v0.1.0 had no `services` revoke kind (REVOKE_KINDS), so that profile is what a later
//   bundled build's Settings > Privacy writes over the 0.1.0 record: the revokes here are this tree's revokeGrant on the bundled copy (builtIn: true).
// No output line names a path.
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import * as semver from 'semver';
import { parseManifest } from './manifest';
import type { ManifestV1 } from './manifest';
import { GrantStore, emptyGranted, ensureGrant, getChatChannels, requested, revokeGrant, setChatChannels, withProviders } from './grants';
import type { PermissionPrompter, Providers } from './grants';
import { IMPLEMENTED, namespacesFor } from './namespaces';
import { couldSeeNames, wipePlugin } from './reset';
import { downloadVerified, fetchBounded } from './fetchbounded';
import { Installer } from './market/installer';
import type { InstallState } from './market/installer';
import { MarketClient, MarketStateFile } from './market/client';
import { freeBytesOf, installedPluginRules, listingAdmit, revocationIn } from './market/wire';
import { listingDifference, parseCatalog } from './market/indexformat';
import type { IndexHead } from './market/indexformat';
import { InstallRecords, dirIdentity } from './market/records';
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'int-move-'));
const suite = selftest('intel-ext');
// The temp folder's path (a user name on Windows) never reaches the output.
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.split(root).join('<tmp>').slice(0, 1500) : ''}`);
};
const codeOf = (e: unknown): string => String((e as { code?: unknown })?.code ?? 'none');

const repo = path.resolve(__dirname, '..', '..');
const json = JSON.parse(fs.readFileSync(path.join(repo, 'plugins', 'intel', 'plugin.json'), 'utf8')) as Record<string, unknown>;
const MAP_M = parseManifest(JSON.parse(fs.readFileSync(path.join(repo, 'plugins', 'map', 'plugin.json'), 'utf8')));
let m: ManifestV1 | null = null;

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
const ID = 'dev.evecyno.intel';
const PLUGIN = path.join(repo, 'plugins', 'intel');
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

// ---- the archive: Intel's own build.mjs and archive.mjs over the working tree -------------------------------------------------------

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
/**
 * The built folder at another version (the update's second listed version: the same files and permissions, unless `permissions` replaces them;
 * `tag` names the folder of such a variant, so two variants of one version never share a folder).
 */
function atVersion(b: Built, version: string, permissions?: Obj, tag = ''): Built {
  const dir = path.join(root, `v-${version}${tag}`, ID);
  fs.cpSync(b.dir, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), J({ ...b.json, version, ...(permissions ? { permissions } : {}) }, null, 2));
  return archiveOf(dir);
}

/**
 * The listing of these builds (newest first) as the entry would carry it, written from the built plugin.json: id, name and author
 * copied as they are (no author in the manifest: none in the listing), first-party, the archive's SHA-256 and size, engines and permissions verbatim.
 */
function listingOf(srv: Server, bs: Built[]): Obj {
  const top = bs[0].json;
  return {
    id: top.id, type: 'plugin', name: top.name, author: top.author, firstParty: true, summary: top.description, description: '', categories: ['intel'], source: null,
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

// ---- the 0.1.0-shaped profile (desktop-v0.1.0, a64f9ff4) -----------------------------------------------------------------------

// desktop-v0.1.0 plugins/intel/plugin.json: these permissions, engines ^1.6, no author.
const PERMS_010 = {
  characters: 'selected', esi: ['esi-location.read_location.v1', 'esi-location.read_online.v1', 'esi-ui.write_waypoint.v1'], logs: ['chatlogs'],
  data: ['sde.universe'], clipboard: ['read'], notifications: true, services: { 'evecyno.map': '^1' }, network: ['https://data.eve-cyno.dev'],
};
const CHAR = 90000001;
const PICKS = ['Ftn.Intel', 'Cloud Ring Intel'];
// What the bundled 0.1.0 copy's first Allow stored (ensureGrantNow: requested(m, true), the Map resolved as the provider, the user's pick of one character;
// no storage quota and no database asked), then the user's channel picks (setChatChannels).
const GRANTED_010 = {
  characters: 'selected', selected: [CHAR], esi: [...PERMS_010.esi], logs: ['chatlogs'], clipboard: ['read'], network: ['https://data.eve-cyno.dev'], gameEvents: [],
  flags: { overlays: false, hotkeys: false, windowThumbnails: false, windows: false, notifications: true, ai: false, account: false, files: false, fit: false, localNetwork: false },
  storageMB: 0, databaseMB: 0, services: { 'evecyno.map': { range: '^1', provider: 'dev.evecyno.map' } },
};
const REC_010 = { pluginId: ID, version: '0.1.0', granted: GRANTED_010, decidedAt: '2026-11-12T09:00:00.000Z', provides: false, background: true, chatChannels: PICKS };
// The keys the 0.1.0 copy's storage held: `regions` (region counts per channel, no line) and the host's `__settings` (the user changed two settings).
const SETTINGS = { expiryMinutes: 20, alarmTone: 'pulse' };
const STORE_010: Obj = { regions: { format: 1, channels: { 'Ftn.Intel': { 10000058: 1752, 10000051: 61 } } }, __settings: SETTINGS };
let M010: ManifestV1 | null = null; // the bundled 0.1.0 copy's manifest

let seq = 0;
/** A profile as 0.1.0 left it: grants.json with Intel's record, its storage.json; `revoke`: then taken back by the real revokeGrant on the bundled copy (Settings > Privacy). */
async function profile(o: { record?: Obj; revoke?: ('network' | 'services')[]; storage?: Obj } = {}): Promise<string> {
  const userData = path.join(root, `p${++seq}`, 'electron');
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'grants.json'), J({ version: 1, plugins: { [ID]: o.record ?? REC_010 } }));
  if (o.revoke) {
    const s = new GrantStore(path.join(userData, 'grants.json'));
    s.load();
    for (const k of o.revoke) await revokeGrant(s, M010!, k, undefined, { builtIn: true });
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
  /** PluginHost.isBuiltIn (plugins.ts): main.ts's rule AND a registry entry from a non-strict root. */
  hostBuiltIn: (id: string) => boolean;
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
  const hostBuiltIn = (id: string): boolean => isBuiltIn(id) && reg!.fromBundledRoot(id);
  const contributions = new Contributions({ storage: mm => storageFor(userData, mm, emptyGranted()), activate: (id, command) => reg!.activate(id, { command }) });
  const services = new ServiceBroker({ activate: (id, iface) => reg!.activate(id, { service: iface }), validate: async () => ({ ok: true }) });
  services.addProvider(MAP_M); // the bundled Map provides evecyno.map, as in the app
  const runtime: Runtime = { start: async () => {}, isReady: () => true, whenReady: async () => {}, send: () => {}, stop: () => {} };
  reg = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
    dirs: () => roots, installedDir, grants, prompter, services, contributions, runtime,
    proxyFactory: () => ({ start: async () => 0, stop: () => {}, watch: () => {} }), admit: rules.admit, sourceOf: rules.sourceOf, originOf: rules.originOf, builtIn: hostBuiltIn,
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
    contributions, notifications: { dropFor: noop }, prefs: { forget: noop }, ai: { forgetPlugin: noop }, grants, describe: () => ({ colorClass: 'c-1', icon: 'radar' }),
    issuedKeys: { forget: noop, flush: () => true }, storage: { forget: forgetStorage, dispose: disposeStorage }, clearPartition: async () => {},
    esi: { forget: async () => undefined }, onState: noop, afterRemove: id => records.delete(id),
  }), pending);
  return Object.assign(w, { grants, records, reg, client, installer, updates, uninstaller, hostBuiltIn });
}
/** A start as main.ts makes it (the cached index, the staging recovered, the staged updates, the scan and the starts). */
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
/** The storage check: storage.json byte-for-byte what the 0.1.0 profile held. INT-move-control proves it sees a wipe. */
const storageKept = (w: World, fixture: string | null): boolean => fixture !== null && fileSha(w.storageFile) === fixture;
const onDisk = (w: World): Obj | undefined => ((readJson(w.grantsFile) as { plugins?: Obj })?.plugins?.[ID] as Obj | undefined);
/** The namespaces the registered copy's page gets (plugins.ts openPage); none while it is not registered or has no grant. */
function nsOf(w: World): string[] {
  const mm = w.reg.manifestOf(ID), g = w.grants.get(ID);
  return mm && g ? namespacesFor(g.granted, IMPLEMENTED, mm, w.hostBuiltIn(ID), w.reg.firstPartyExempt(ID)) : [];
}
const chatAndData = (ns: string[]): { chat: boolean; data: boolean } => ({ chat: ns.includes('chat'), data: ns.includes('data') });

// ---- the checks ----------------------------------------------------------------------------------------------------------------

function intAsk(): void {
  // Today an installed copy that can send data out is not asked for chat logs. An official first-party install gains them (INT-move-namespaces).
  const t = m ? requested(m, true) : null, f = m ? requested(m, false) : null;
  check('INT-move-ask: requested(m, false) differs from requested(m, true) in chatlogs only, for the shipped manifest (the HT-M1 effect)',
    t !== null && f !== null && J(t.logs) === J(['chatlogs']) && J(f.logs) === '[]' && J({ ...f, logs: t.logs }) === J(t), t && f ? J({ builtIn: t.logs, market: f.logs, rest: J({ ...f, logs: t.logs }) === J(t) }) : 'no manifest');
}

function intListingAdmitted(srv: Server): void {
  const b = built!;
  const generated = stamp(Date.now() - 3_600_000);
  const bytes = Buffer.from(J({ schema: 1, generated, plugins: [listingOf(srv, [b])], revoked: [] }));
  const head: IndexHead = { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY), catalog: { url: `${srv.prefix}catalog/${sha(bytes)}.json`, sha256: sha(bytes), size: bytes.length }, flags: Object.create(null) };
  const cat = parseCatalog(bytes, head, { prefix: srv.prefix, admit: listingAdmit });
  const l = cat.plugins.find(x => x.id === ID);
  const diff = l ? listingDifference(b.m, l, l.versions[0]) : 'no listing';
  check('INT-move-listing-admitted: the listing made from the shipped plugin.json passes parseCatalog with listingAdmit and has no listingDifference against it',
    l !== undefined && cat.dropped === 0 && diff === null, J({ ids: cat.plugins.map(x => x.id), dropped: cat.dropped, diff, author: l?.author ?? null, firstParty: l?.firstParty ?? null }));
}

async function intBuiltinRefused(srv: Server): Promise<void> {
  const w = world(srv, await profile(), true);
  await boot(w);
  // The control for INT-move-namespaces: the bundled copy, on its 0.1.0 grant, reads chat logs and the universe pack (the expression can see both).
  const bns = chatAndData(nsOf(w)), bg = w.grants.get(ID);
  check('INT-move-namespaces (bundled control): the bundled copy on its 0.1.0 grant gets chat and data, and keeps its channel picks',
    w.hostBuiltIn(ID) && bns.chat && bns.data && J(bg?.chatChannels) === J(PICKS) && w.asked.length === 0, J({ builtIn: w.hostBuiltIn(ID), ...bns, picks: bg?.chatChannels ?? null, asked: w.asked.length }));
  await publish(srv, [built!]);
  const cs = await w.client.checkNow();
  const askedBefore = w.asked.length;
  const s = await w.installer.install(ID);
  const archives = (await srv.log()).filter(x => x.path.startsWith('/v1/archives/'));
  check('INT-move-builtin-refused: with the id in a bundled root, install answers built_in (the rule the move removes); no archive requested, nothing asked',
    s.phase === 'failed' && s.error === 'built_in' && archives.length === 0 && w.asked.length === askedBefore && w.records.get(ID) === undefined,
    J({ s, index: cs.phase, archives: archives.length, asked: w.asked.length - askedBefore }));
}

async function intInstallKeepsStorage(srv: Server): Promise<void> {
  const w = world(srv, await profile(), false);
  const fixture = fileSha(w.storageFile), loaded = w.grants.get(ID)?.version === '0.1.0';
  const { s, index } = await installAs(srv, w, 'allow');
  const a = w.asked[0], rec = w.records.get(ID), g = w.grants.get(ID), disk = onDisk(w);
  check('INT-move-install-keeps-storage: no bundled root; install, Allow: an install\'s prompt (market, no previous), no A5 reset; storage.json byte-identical; the record first-party at the entry\'s version; the grant record rewritten at that version',
    loaded && s.phase === 'installed' && w.asked.length === 1 && a?.source === 'market' && a.previous === undefined && a.reset === false && w.resets.length === 0
    && storageKept(w, fixture) && rec?.firstParty === true && rec.version === built!.version && g?.version === built!.version && disk?.version === built!.version,
    J({ s, index, loaded, asked: w.asked.length, source: a?.source, previous: a?.previous ?? null, reset: a?.reset, resets: w.resets, storageKept: storageKept(w, fixture),
      record: rec ? { version: rec.version, firstParty: rec.firstParty } : null, grant: g?.version ?? null }));
}

async function intRevokedNetworkOnly(srv: Server): Promise<void> {
  const w = world(srv, await profile({ revoke: ['network'] }), false);
  const g0 = w.grants.get(ID), fixture = fileSha(w.storageFile);
  // The consumed Map service is still a way out (windowsview.ts canSendOut), so the record never counted as "could see names".
  const shape = g0 !== undefined && g0.version === '0.1.0' && g0.granted.network.length === 0 && J(g0.revoked) === J(['network']) && Object.keys(g0.granted.services).length === 1
    && g0.sawNames === undefined && !couldSeeNames(g0.granted, false, g0.revoked);
  const { s, index } = await installAs(srv, w, 'allow');
  const g = w.grants.get(ID);
  check('INT-move-revoked-network-only: the 0.1.0 grant with network revoked (the Map service kept): no A5 reset at install; storage.json byte-identical; network granted again (the revoke does not carry over)',
    shape && s.phase === 'installed' && w.asked.length === 1 && w.asked[0].reset === false && w.resets.length === 0 && storageKept(w, fixture)
    && g?.version === built!.version && g.granted.network.length === 1 && g.revoked === undefined,
    J({ s, index, shape, reset: w.asked[0]?.reset, resets: w.resets, storageKept: storageKept(w, fixture), grant: g ? { version: g.version, network: g.granted.network.length, revoked: g.revoked ?? null } : null }));
}

async function intRevokedBoth(srv: Server): Promise<void> {
  // Allow: the one loss path.
  const w = world(srv, await profile({ revoke: ['network', 'services'] }), false);
  const g0 = w.grants.get(ID);
  const shape = g0 !== undefined && g0.version === '0.1.0' && g0.granted.network.length === 0 && Object.keys(g0.granted.services).length === 0
    && J(g0.revoked) === J(['network', 'services']) && J(g0.granted.logs) === J(['chatlogs']) && g0.sawNames === undefined && couldSeeNames(g0.granted, false, g0.revoked);
  const { s, index } = await installAs(srv, w, 'allow');
  const left = readJson(w.storageFile), g = w.grants.get(ID);
  check('INT-move-revoked-both (Allow): the 0.1.0 grant with network and services revoked could see names (chat logs, no way out); the prompt announces the A5 reset; Allow leaves only __settings',
    shape && s.phase === 'installed' && w.asked.length === 1 && w.asked[0].reset === true && J(w.resets) === J([true]) && J(left) === J({ __settings: SETTINGS })
    && g?.version === built!.version && g.revoked === undefined,
    J({ s, index, shape, reset: w.asked[0]?.reset, resets: w.resets, left, grant: g ? { version: g.version, revoked: g.revoked ?? null } : null }));
  // Deny: nothing is wiped, nothing is written.
  const d = world(srv, await profile({ revoke: ['network', 'services'] }), false);
  const sb = bytesOf(d.storageFile), gb = bytesOf(d.grantsFile);
  const rd = await installAs(srv, d, 'deny');
  check('INT-move-revoked-both (Deny): the prompt announced the reset; Deny wipes nothing: storage.json and grants.json byte-identical, nothing installed',
    rd.s.phase === 'denied' && d.asked.length === 1 && d.asked[0].reset === true && d.resets.length === 0 && same(bytesOf(d.storageFile), sb) && same(bytesOf(d.grantsFile), gb) && nothingInstalled(d),
    J({ s: rd.s, index: rd.index, asked: d.asked.length, reset: d.asked[0]?.reset, resets: d.resets, storage: same(bytesOf(d.storageFile), sb), grants: same(bytesOf(d.grantsFile), gb) }));
}

async function intPicksNotCarried(srv: Server): Promise<void> {
  const w = world(srv, await profile(), false);
  const g0 = w.grants.get(ID);
  const loaded = J(g0?.chatChannels) === J(PICKS) && J(g0?.granted.selected) === J([CHAR]);
  const { s, index } = await installAs(srv, w, 'allow'); // Allow with no character picked and no channel picked
  const a = w.asked[0], g = w.grants.get(ID), disk = onDisk(w);
  check('INT-move-picks-not-carried: a fresh install takes nothing from the stale record: the new record holds no chatChannels and no character selection; the prompt asks the selection again',
    loaded && s.phase === 'installed' && a?.previous === undefined && a.requested.characters === 'selected' && g !== undefined && g.chatChannels === undefined
    && J(g.granted.selected) === '[]' && disk !== undefined && !('chatChannels' in disk),
    J({ s, index, loaded, asks: a?.requested.characters ?? null, picks: g?.chatChannels ?? null, selected: g?.granted.selected ?? null }));
}

// One start where the official install is not recognised (installed.json busy, or a folder identity or version that differs: wire.ts originOf) asks no
// question and stores a grant without chat logs. The picks must stay in the record, unreadable, so the next first-party start's Allow brings them back.
async function intPicksSurviveVerdict(): Promise<void> {
  const mm = m!;
  const providers: Providers = { 'evecyno.map': { pluginId: 'dev.evecyno.map', hosts: [] } };
  const market = { source: 'market' as const, sourceIndex: { kind: 'official' as const } };
  const files = new Map<GrantStore, string>();
  const seeded = (name: string): GrantStore => {
    const file = path.join(root, `picks-${name}.json`);
    const granted = { ...withProviders(requested(mm, false, true), providers), characters: 'selected' as const, selected: [CHAR] };
    fs.writeFileSync(file, J({ version: 1, plugins: { [ID]: { pluginId: ID, version: mm.version, granted, decidedAt: '2026-11-30T20:00:00.000Z', provides: false, background: true, chatChannels: PICKS } } }));
    const s = new GrantStore(file); s.load(); files.set(s, file); return s;
  };
  const asked: Ask[] = [];
  const allow: PermissionPrompter = { ask: async req => { asked.push(req); return { decision: 'allow', selected: [CHAR] }; } };
  const disk = (s: GrantStore): Obj | undefined => ((readJson(files.get(s)!) as { plugins?: Obj })?.plugins?.[ID] as Obj | undefined);
  // The verdict false: no question, chat logs out of the grant, the picks unreadable but still stored.
  const s = seeded('verdict');
  const g1 = await ensureGrant(s, allow, mm, providers, undefined, { ...market });
  const r1 = { asked: asked.length, logs: g1?.logs ?? null, read: getChatChannels(s, ID), disk: disk(s)?.chatChannels ?? null };
  // The next start as the official install: chat logs asked again, Allow, the picks readable again.
  const g2 = await ensureGrant(s, allow, mm, providers, undefined, { ...market, firstPartyExempt: true });
  const r2 = { asked: asked.length, askedLogs: asked[0]?.delta.logs ?? null, logs: g2?.logs ?? null, read: getChatChannels(s, ID), disk: disk(s)?.chatChannels ?? null };
  check('INT-picks-survive-verdict: a start not recognised as first-party stores no chat logs and blocks the picks but keeps them; the next first-party start\'s Allow reads them again',
    r1.asked === 0 && J(r1.logs) === '[]' && J(r1.read) === '[]' && J(r1.disk) === J(PICKS)
    && r2.asked === 1 && J(r2.askedLogs) === J(['chatlogs']) && J(r2.logs) === J(['chatlogs']) && J(r2.read) === J(PICKS) && J(r2.disk) === J(PICKS), J({ r1, r2 }));
  // A Deny of the chat-logs question after such a start keeps the picks, unread (the kept grant has no chat logs): a later Allow can still bring them back.
  const dn = seeded('deny');
  const denied: Ask[] = [];
  const deny: PermissionPrompter = { ask: async req => { denied.push(req); return { decision: 'deny' }; } };
  await ensureGrant(dn, allow, mm, providers, undefined, { ...market });
  const gd = await ensureGrant(dn, deny, mm, providers, undefined, { ...market, firstPartyExempt: true });
  const rd = { asked: denied.length, granted: gd, logs: dn.get(ID)?.granted.logs ?? null, read: getChatChannels(dn, ID), disk: disk(dn)?.chatChannels ?? null };
  check('INT-picks-deny-keeps: after a start without the verdict, a Deny of the chat-logs question keeps the picks on disk, unread',
    rd.asked === 1 && rd.granted === null && J(rd.logs) === '[]' && J(rd.read) === '[]' && J(rd.disk) === J(PICKS), J(rd));
  // The user's revoke of chat logs ends the picks for good: a later start without the verdict, then a first-party start, find none.
  const v = seeded('revoke');
  await revokeGrant(v, mm, 'chatlogs', undefined, { firstPartyExempt: true });
  const after = { read: getChatChannels(v, ID), disk: disk(v)?.chatChannels ?? null };
  await ensureGrant(v, allow, mm, providers, undefined, { ...market });
  const later = { read: getChatChannels(v, ID), disk: disk(v)?.chatChannels ?? null };
  await ensureGrant(v, allow, mm, providers, undefined, { ...market, firstPartyExempt: true });
  const last = { read: getChatChannels(v, ID), disk: disk(v)?.chatChannels ?? null, revoked: v.get(ID)?.revoked ?? null };
  check('INT-picks-revoke-clears: revoking chat logs clears the stored picks; a later start without the verdict and a first-party start do not bring them back',
    J(after.read) === '[]' && after.disk === null && J(later.read) === '[]' && later.disk === null && J(last.read) === '[]' && last.disk === null, J({ after, later, last }));
}

async function intBackgroundAsked(srv: Server): Promise<void> {
  const w = world(srv, await profile(), false);
  const { s, index } = await installAs(srv, w, 'allow');
  const a = w.asked[0], g = w.grants.get(ID);
  check('INT-move-background-asked: the install\'s prompt shows the background line (background: true, no previous); not pre-granted as for the bundled copy; the record runs in the background after Allow',
    s.phase === 'installed' && w.asked.length === 1 && a?.background === true && a.previous === undefined && a.source === 'market' && g?.background === true,
    J({ s, index, background: a?.background ?? null, previous: a?.previous ?? null, source: a?.source ?? null, record: g?.background ?? null }));
}

async function intNamespaces(srv: Server): Promise<void> {
  // Decided: an official first-party install of dev.evecyno.intel is asked for chat logs and gets `chat` and `data`.
  const w = world(srv, await profile(), false);
  const { s, index } = await installAs(srv, w, 'allow');
  const a = w.asked[0], g = w.grants.get(ID), rec = w.records.get(ID);
  const ns = chatAndData(nsOf(w));
  check('INT-move-namespaces: the official first-party install (A1, P1): the prompt asks for chat logs, the grant holds them, and the page gets chat and data',
    s.phase === 'installed' && rec?.firstParty === true && a?.requested.logs.includes('chatlogs') === true && g?.granted.logs.includes('chatlogs') === true && ns.chat && ns.data,
    J({ s, index, firstParty: rec?.firstParty ?? null, asked: a?.requested.logs ?? null, granted: g?.granted.logs ?? null, builtIn: w.hostBuiltIn(ID), ...ns }));
}

async function intNotFirstParty(srv: Server): Promise<void> {
  // The exemption is narrow: the same id and manifest, not an official first-party install, never gets chat or data. Once the manifest names the reserved author
  // EVE-Cyno the registry refuses such a copy (reserved_author) and the 0.1.0 record stays the bundled copy's; a copy with the author taken out still
  // registers, so the namespace rule is read for it too. The grant is read only for a registered copy.
  const outcome = (w: World): { state: string | null; logs: string[] | null; chat: boolean; data: boolean } => {
    const st = w.reg.state(ID) ?? null, g = st === null ? undefined : w.grants.get(ID);
    return { state: st, logs: g ? [...g.granted.logs] : null, ...chatAndData(nsOf(w)) };
  };
  const none = (o: { logs: string[] | null; chat: boolean; data: boolean }): boolean => !o.chat && !o.data && !(o.logs ?? []).includes('chatlogs');
  const { author: _a, ...noAuthor } = built!.json;
  // A private source: the folder in the installed root and the record a private install writes (installer.ts: bound, never first-party).
  const p = world(srv, await profile(), false);
  const pd = path.join(p.installedDir, ID);
  fs.cpSync(built!.dir, pd, { recursive: true });
  const idn = dirIdentity(pd);
  p.records.set(ID, { version: built!.version, sha256: sha(built!.buf), firstParty: false, dev: idn!.dev, ino: idn!.ino, at: new Date().toISOString(),
    source: '0123456789abcdef', sourceUrl: 'https://plugins.example.org/index.json', sourceKeys: [{ fingerprint: sha(Buffer.from('private source key')), keyId: '0123456789ABCDEF' }] });
  p.answers.push('allow');
  await boot(p);
  await waitFor(() => p.reg.state(ID) === 'running' || p.reg.state(ID) === undefined, 1000);
  const po = outcome(p);
  // A manual copy: the folder in the installed root, no record.
  const c = world(srv, await profile(), false);
  fs.cpSync(built!.dir, path.join(c.installedDir, ID), { recursive: true });
  c.answers.push('allow');
  await boot(c);
  await waitFor(() => c.reg.state(ID) === 'running' || c.reg.state(ID) === undefined, 1000);
  const co = outcome(c);
  // A manual copy with the author taken out (anyone can make one): it registers whatever the shipped manifest names.
  const n = world(srv, await profile(), false);
  fs.cpSync(built!.dir, path.join(n.installedDir, ID), { recursive: true });
  fs.writeFileSync(path.join(n.installedDir, ID, 'plugin.json'), J(noAuthor, null, 2));
  n.answers.push('allow');
  await boot(n);
  await waitFor(() => n.reg.state(ID) === 'running' || n.reg.state(ID) === undefined, 1000);
  const no = outcome(n);
  // A dev folder: a folder the user picked, outside every root, added as main.ts adds it.
  const d = world(srv, await profile(), false);
  const dev = path.join(path.dirname(d.userData), 'dev', 'intel-dev');
  fs.cpSync(built!.dir, dev, { recursive: true });
  await boot(d);
  const added = d.reg.addPluginDir(dev, { folder: true });
  d.answers.push('allow');
  if (added.ok) { await d.reg.startAdded(ID, { fresh: true }); await waitFor(() => d.reg.state(ID) === 'running', 1000); }
  const dout = { added: added.ok ? 'ok' : added.code, ...outcome(d) };
  check('INT-move-not-first-party: the same id and manifest from a private source, a manual copy (also one without the author, which registers) and a dev folder get neither chat nor data (and no chat logs in the grant)',
    p.records.get(ID)?.source !== undefined && no.state === 'running' && none(po) && none(co) && none(no) && none(dout), J({ private: po, manual: co, manualNoAuthor: no, dev: dout }));
}

async function intUpdateKeepsStorage(srv: Server): Promise<void> {
  const w = world(srv, await profile(), false);
  const fixture = fileSha(w.storageFile);
  const { s, index } = await installAs(srv, w, 'allow');
  // The user picks channels after the install: a silent update must keep them, with chat logs and `chat`.
  let picked = 'ok';
  try { await setChatChannels(w.grants, ID, PICKS); } catch (e) { picked = codeOf(e); }
  const next = atVersion(built!, semver.inc(built!.version, 'patch')!);
  await publish(srv, [next, built!]);
  const cs = await w.client.checkNow();
  const r = s.phase === 'installed' ? await w.updates.update(ID) : null;
  await w.updates.settled();
  await waitFor(() => w.reg.state(ID) === 'running');
  const T = path.join(w.installedDir, ID), rec = w.records.get(ID), g = w.grants.get(ID), ns = chatAndData(nsOf(w));
  const at = (readJson(path.join(T, 'plugin.json')) as Obj)?.version;
  check('INT-move-update-keeps-storage: a second listed version with the same permissions stages and applies (no prompt, no reset); storage unchanged; the record at the new version, first-party; the channel picks, chat logs, chat and data survive',
    s.phase === 'installed' && picked === 'ok' && r?.phase === 'updated' && 'version' in r && r.version === next.version && at === next.version && w.reg.manifestOf(ID)?.version === next.version
    && w.asked.length === 1 && w.resets.length === 0 && storageKept(w, fixture) && rec?.version === next.version && rec.firstParty === true && listDir(w.staging).filter(n => n !== 'swap.json').length === 0
    && g?.version === next.version && g.granted.logs.includes('chatlogs') && J(g.chatChannels) === J(PICKS) && ns.chat && ns.data,
    J({ s, index, check: cs.phase, picked, r, at, asked: w.asked.length, resets: w.resets, storageKept: storageKept(w, fixture), record: rec ? { version: rec.version, firstParty: rec.firstParty } : null,
      grant: g ? { version: g.version, logs: g.granted.logs, picks: g.chatChannels ?? null } : null, ...ns }));
}

async function intUpdateReviewed(srv: Server): Promise<void> {
  // The update path of the first-party verdict (market/updates.ts review and asksMore, read from the listing). The next version
  // asks for one more origin, so the update is reviewed; Allow must keep chat logs in the prompt and the grant, the user's channel picks, and `chat`.
  const w = world(srv, await profile(), false);
  const { s, index } = await installAs(srv, w, 'allow');
  let picked = 'ok';
  try { await setChatChannels(w.grants, ID, PICKS); } catch (e) { picked = codeOf(e); }
  const origin = 'https://intel.example.org';
  const perms = built!.json.permissions as Obj;
  const next = atVersion(built!, semver.inc(built!.version, 'patch')!, { ...perms, network: [...(perms.network as string[]), origin] }, '-origin');
  await publish(srv, [next, built!]);
  const cs = await w.client.checkNow();
  const offer = w.updates.updateOf(ID);
  w.answers.push('allow');
  const r = s.phase === 'installed' ? await w.updates.update(ID) : null;
  await w.updates.settled();
  await waitFor(() => w.reg.state(ID) === 'running');
  const a = w.asked[1], g = w.grants.get(ID), rec = w.records.get(ID), ns = chatAndData(nsOf(w));
  check('INT-move-update-reviewed-keeps-chat: a reviewed update (a new origin), Allow: the prompt asks for chat logs, the grant keeps chat logs and the channel picks, the page gets chat and data',
    s.phase === 'installed' && picked === 'ok' && offer?.review === true && r?.phase === 'updated' && w.asked.length === 2 && a?.keep === built!.version
    && a.requested.network.includes(origin) && a.requested.logs.includes('chatlogs') && g?.version === next.version && g.granted.logs.includes('chatlogs')
    && J(g.chatChannels) === J(PICKS) && rec?.version === next.version && rec.firstParty === true && ns.chat && ns.data && w.resets.length === 0,
    J({ s, index, check: cs.phase, picked, offer, r, asked: w.asked.length, keep: a?.keep ?? null, askedLogs: a?.requested.logs ?? null,
      grant: g ? { version: g.version, logs: g.granted.logs, picks: g.chatChannels ?? null } : null, record: rec ? { version: rec.version, firstParty: rec.firstParty } : null, resets: w.resets, ...ns }));
}

async function intUpdateAddsChatlogs(srv: Server): Promise<void> {
  // asksMore: an installed version that does not ask for chat logs; the next one does. Only the first-party verdict makes chat logs
  // part of the request, so only with it is the update offered for review and asked in the review prompt (not later, at the start, with no "Keep").
  const w = world(srv, await profile(), false);
  const { logs: _logs, ...noLogs } = built!.json.permissions as Obj;
  const first = atVersion(built!, built!.version, noLogs, '-nochat');
  const { s, index } = await installAs(srv, w, 'allow', [first]);
  const before = w.grants.get(ID)?.granted.logs ?? null;
  const next = atVersion(built!, semver.inc(built!.version, 'patch')!, undefined, '-chat');
  await publish(srv, [next, first]);
  const cs = await w.client.checkNow();
  const offer = w.updates.updateOf(ID);
  w.answers.push('allow');
  const r = s.phase === 'installed' ? await w.updates.update(ID) : null;
  await w.updates.settled();
  await waitFor(() => w.reg.state(ID) === 'running');
  const a = w.asked[1], g = w.grants.get(ID), ns = chatAndData(nsOf(w));
  check('INT-move-update-adds-chatlogs: an update that adds chat logs is offered for review and asks for them in the review prompt; Allow: the grant holds them and the page gets chat',
    s.phase === 'installed' && J(before) === '[]' && offer?.review === true && r?.phase === 'updated' && w.asked.length === 2 && a?.keep === first.version
    && a.requested.logs.includes('chatlogs') && g?.version === next.version && g.granted.logs.includes('chatlogs') && ns.chat && ns.data,
    J({ s, index, check: cs.phase, before, offer, r, asked: w.asked.length, keep: a?.keep ?? null, askedLogs: a?.requested.logs ?? null,
      grant: g ? { version: g.version, logs: g.granted.logs } : null, ...ns }));
}

async function intUninstallRemoves(srv: Server): Promise<void> {
  const w = world(srv, await profile(), false);
  const { s, index } = await installAs(srv, w, 'allow');
  const had = fs.existsSync(w.storageFile);
  let u: unknown;
  try { u = await w.uninstaller.run(ID); } catch (e) { u = { threw: codeOf(e) }; }
  const done = (u as { phase?: string })?.phase === 'done';
  check('INT-move-uninstall-removes: uninstall (the four R20 steps) removes <userData>/plugins/<id>/ with Intel\'s storage, the installed folder, the install record and the grant record (a bundled copy could not be removed)',
    s.phase === 'installed' && had && done && !fs.existsSync(w.dataDir) && !fs.existsSync(path.join(w.installedDir, ID)) && w.records.get(ID) === undefined
    && w.grants.get(ID) === undefined && onDisk(w) === undefined && w.reg.state(ID) === undefined,
    J({ s, index, had, u, dataDir: fs.existsSync(w.dataDir), installed: fs.existsSync(path.join(w.installedDir, ID)), record: w.records.get(ID) !== undefined, grant: w.grants.get(ID) !== undefined }));
}

async function intControl(srv: Server): Promise<void> {
  // The same install as INT-move-install-keeps-storage, the fixture grant with sawNames: the permission wipe runs, so the storage check must fail.
  const w = world(srv, await profile({ record: { ...REC_010, sawNames: true } }), false);
  const fixture = fileSha(w.storageFile), loaded = w.grants.get(ID)?.sawNames === true;
  const { s, index } = await installAs(srv, w, 'allow');
  const kept = storageKept(w, fixture);
  check('INT-move-control: the same install with sawNames in the fixture grant: the prompt announces the reset, the wipe runs, and the storage check fails as designed',
    loaded && s.phase === 'installed' && w.asked[0]?.reset === true && J(w.resets) === J([true]) && !kept,
    J({ s, index, loaded, reset: w.asked[0]?.reset ?? null, resets: w.resets, storageCheck: kept ? 'PASS (no wipe seen)' : 'FAIL (the wipe was seen)' }));
}

// ---- run -------------------------------------------------------------------------------------------------------------------------

const runA = async (label: string, f: () => Promise<void> | void): Promise<void> => {
  try { await f(); } catch (e) { check(label, false, `threw ${codeOf(e)} ${String((e as Error)?.message ?? e)}`.slice(0, 300)); }
};
async function main(): Promise<void> {
  try { m = parseManifest(json); } catch (e) { check('INT-parse', false, String((e as Error).message).slice(0, 300)); }
  check('INT-parse: the host parses plugins/intel/plugin.json and its id is dev.evecyno.intel', m?.id === ID, String(m?.id));
  intAsk();
  if (m !== null) {
    const { author: _none, permissions: _p, ...rest } = json; // the 0.1.0 manifest named no author
    M010 = parseManifest({ ...rest, version: '0.1.0', engines: { 'eve-cyno-api': '^1.6' }, permissions: PERMS_010 });
    await runA('INT-picks-survive-verdict', () => intPicksSurviveVerdict());
    const ids = ['INT-move-listing-admitted', 'INT-move-builtin-refused', 'INT-move-install-keeps-storage', 'INT-move-revoked-network-only', 'INT-move-revoked-both',
      'INT-move-picks-not-carried', 'INT-move-background-asked', 'INT-move-namespaces', 'INT-move-not-first-party', 'INT-move-update-keeps-storage', 'INT-move-update-reviewed-keeps-chat',
      'INT-move-update-adds-chatlogs', 'INT-move-uninstall-removes', 'INT-move-control'];
    try { built = buildFromTree(); } catch (e) { for (const id of ids) check(`${id}: the archive could not be built`, false, String((e as Error)?.message ?? e)); built = null; }
    let srv: Server | null = null;
    if (built) {
      try {
        srv = await startServer();
        const s = srv;
        await runA('INT-move-listing-admitted', () => intListingAdmitted(s));
        await runA('INT-move-builtin-refused', () => intBuiltinRefused(s));
        await runA('INT-move-install-keeps-storage', () => intInstallKeepsStorage(s));
        await runA('INT-move-revoked-network-only', () => intRevokedNetworkOnly(s));
        await runA('INT-move-revoked-both', () => intRevokedBoth(s));
        await runA('INT-move-picks-not-carried', () => intPicksNotCarried(s));
        await runA('INT-move-background-asked', () => intBackgroundAsked(s));
        await runA('INT-move-namespaces', () => intNamespaces(s));
        await runA('INT-move-not-first-party', () => intNotFirstParty(s));
        await runA('INT-move-update-keeps-storage', () => intUpdateKeepsStorage(s));
        await runA('INT-move-update-reviewed-keeps-chat', () => intUpdateReviewed(s));
        await runA('INT-move-update-adds-chatlogs', () => intUpdateAddsChatlogs(s));
        await runA('INT-move-uninstall-removes', () => intUninstallRemoves(s));
        await runA('INT-move-control', () => intControl(s));
      } catch (e) { check('INT-move-server', false, String((e as Error)?.message ?? e)); }
      finally { srv?.stop(); }
      check('INT-sockets-loopback: every socket of the run went to 127.0.0.1', hostsSeen.length > 0 && hostsSeen.every(h => h === '127.0.0.1'), [...new Set(hostsSeen)].join());
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
  suite.end();
  process.exit();
}
void main();
