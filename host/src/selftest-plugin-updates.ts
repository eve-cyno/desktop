// Node-only self-test of staged plugin updates: node dist/selftest-plugin-updates.js
// The real index client (market/client.ts), the installer's stage (download, unzip, the listing check), the plugin registry (loader.ts:
// replaceFiles, stopAndWait, an activate during a swap), the grant store (grants.ts reviewNeeded, the Keep prompt), the crash-safe swap and the
// install records, revocation (market/revocation.ts) and the theme packages, over throwaway profiles. The index and the archives are served from
// memory (heads signed here with the committed TEST index key, at the product prefix; the archive download is a fake that writes the bytes): no
// socket is opened. The clock is a fake; the client's timers are never armed. A "restart" is a new World on the same folder. The registry's runtime
// and egress proxies are fakes that record what they do in one order (a page can be held "still closing").
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { blake2b512 } from './blake2b';
import { parsePublicKey, type MinisignKey } from './minisign';
import type { downloadVerified, fetchBounded, FetchResult } from './fetchbounded';
import { INDEX_URL, MARKET_URL_PREFIX } from './market/indexformat';
import type { ListingVersion } from './market/indexformat';
import { MarketClient, MarketStateFile } from './market/client';
import { MarketSources, SourceStore, sourceKeyInfo, sourcesFile } from './market/sources';
import type { PrivateSource } from './market/sources';
import { SourcePlugins } from './market/sourceplugins';
import { Revocations, revocationAmong } from './market/revocation';
import { Installer } from './market/installer';
import { InstallRecords, dirIdentity } from './market/records';
import type { InstallRecord } from './market/records';
import { UpdateCheckSwitch, installedPluginRules, listingAdmit, wireUpdateCheck } from './market/wire';
import { PluginUpdates } from './market/updates';
import type { PluginUpdateRow, PluginUpdatesView, UpdateResult } from './market/updates';
import { productSwapFs } from './market/swap';
import type { SwapFs } from './market/swap';
import { pluginUpdatedNotice } from './hostnotices';
import { buildPromptView, productPromptView } from './prompts';
import { sourceIndexOf } from './hostui/sourceview';
import { PluginRegistry } from './loader';
import type { Runtime } from './loader';
import { Contributions } from './contributions';
import { ServiceBroker } from './services';
import { GrantStore, emptyGranted, ensureGrant, reviewNeeded, wasmGainReviewed, wasmReach } from './grants';
import { egressOf } from './egress-attest';
import type { PermissionPrompter } from './grants';
import { PluginPrefs } from './pluginprefs';
import { parseManifest } from './manifest';
import { storageFor } from './storage';
import { HomeModel } from './hostui/home';
import { pluginRows } from './hostui/settings-plugins';
import { isRemovable } from './paths';
import { ThemePackages } from './themes/packages';
import { HostUiServer } from './hostui/server';
import type { IpcEvt } from './hostui/server';
import { registerMarketUpdates } from './hostui/market';
import type { HostReply, WindowId } from '../shared/hostui';
import { selftest } from './selfcheck';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-updates-'));
const suite = selftest('plugin-updates');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.split(root).join('<tmp>').slice(0, 1200) : ''}`);
};
process.on('uncaughtException', e => { console.log(`FAIL uncaught: ${(e as Error).message}`); process.exit(1); });
process.on('unhandledRejection', e => { console.log(`FAIL unhandled: ${String((e as Error)?.message ?? e)}`); process.exit(1); });
const J = JSON.stringify;
const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
const tick = () => new Promise<void>(r => setImmediate(r));
const ticks = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
const waitFor = async (pred: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await new Promise<void>(r => setTimeout(r, 10)); } return pred(); };
const listDir = (p: string): string[] => { try { return fs.readdirSync(p).sort(); } catch { return []; } };
const codeOf = (e: unknown): string => String((e as { code?: unknown })?.code ?? 'none');

// ---- every log line the run writes (no path, no home directory in any) ------------------------------------------------------------
const logLines: string[] = [];
for (const k of ['log', 'warn', 'error'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => {
    const l = a.map(String).join(' ');
    if (/^(PASS|FAIL|SKIP|SELFTEST[_ ])/.test(l)) { orig(...a); return; }
    logLines.push(l);
  };
}

// ---- the index: a signer with the committed TEST index key, and the newest head, its catalogs and the archives served from memory ----
const KEYS_DIR = path.resolve(__dirname, '..', 'test', 'keys');
function testIndexSigner(): { key: MinisignKey; sign(data: Buffer, trusted: string): string } {
  const body = Buffer.from(fs.readFileSync(path.join(KEYS_DIR, 'test-index.key'), 'utf8').split(/\r?\n/)[1], 'base64');
  const id = body.subarray(54, 62), seed = body.subarray(62, 94), pub = body.subarray(94, 126);
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: pub.toString('base64url') }, format: 'jwk' });
  return {
    key: parsePublicKey(fs.readFileSync(path.join(KEYS_DIR, 'test-index.pub'), 'utf8')),
    sign(data, trusted) {
      const sig = crypto.sign(null, blake2b512(data), priv), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), priv);
      return ['untrusted comment: signature from selftest-plugin-updates (TEST key)', Buffer.concat([Buffer.from('ED'), Buffer.from(id), sig]).toString('base64'),
        `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
    },
  };
}
const INDEX = testIndexSigner();
const P = MARKET_URL_PREFIX;
const DAY = 86_400_000;
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
type Obj = Record<string, unknown>;
type Rev = { id: string; versions: '*' | string[]; reason: string; date: string };
const rev = (id: string, versions: '*' | string[] = '*'): Rev => ({ id, versions, reason: 'Sends chat logs to a third party', date: '2026-10-22' });
const T0 = Date.parse('2026-10-26T12:00:00Z');
let clock = T0;

const zw = require(path.resolve(__dirname, '../test/zipwrite.mjs')) as { zip(entries: { name: string; data?: Buffer | string }[]): Buffer };

/** A private source's own index key, made in the run (the source store refuses the product and TEST keys); `line` is its public key line. */
function throwawaySigner(): { key: MinisignKey; line: string; sign(data: Buffer, trusted: string): string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = crypto.randomBytes(8);
  const line = Buffer.concat([Buffer.from('Ed', 'latin1'), id, Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')]).toString('base64');
  return {
    key: parsePublicKey(line), line,
    sign(data, trusted) {
      const sig = crypto.sign(null, blake2b512(data), privateKey), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), privateKey);
      return ['untrusted comment: selftest-plugin-updates (a private source)', Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64'), `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
    },
  };
}

/** The official index (the defaults), or a private source's under its own prefix and key (world() then reads it through MarketSources). */
class FakeIndex {
  private head: Buffer | null = null;
  private sig = '';
  private readonly cats = new Map<string, Buffer>();
  readonly archives = new Map<string, Buffer>();
  tamper = false;
  gets = 0; // every request the index client sent
  /** The head answers 503 (the source's server is down); the signature and the catalogs are still served. */
  down = false;
  /** Every URL the host asked of this index's server, in order: the index client's requests and (a private source's world) the archive downloads. */
  readonly asked: string[] = [];
  constructor(readonly prefix: string = P, readonly signer: { sign(data: Buffer, trusted: string): string; line?: string } = INDEX) {}
  get url(): string { return `${this.prefix}index.json`; }
  /** Serves a new head (signed, generated a second before the fake clock) naming a catalog of these listings and revocations. */
  publish(o: { plugins?: unknown[]; revoked?: Rev[]; expiresIn?: number; schema?: number }): void {
    clock += 60_000;
    const g = clock - 1000, generated = stamp(g);
    const cat = Buffer.from(J({ schema: o.schema ?? 1, generated, plugins: o.plugins ?? [], revoked: o.revoked ?? [] }), 'utf8');
    const s = sha(cat);
    this.cats.set(s, cat);
    this.head = Buffer.from(J({ schema: 1, generated, expires: stamp(g + (o.expiresIn ?? 60 * DAY)), catalog: { url: `${this.prefix}catalog/${s}.json`, sha256: s, size: cat.length } }), 'utf8');
    this.sig = this.signer.sign(this.head, `eve-cyno-index v1 ${generated}`);
  }
  readonly fetch = (async (url: string, o: { maxBytes: number }): Promise<FetchResult> => {
    this.gets++;
    this.asked.push(url);
    if (url === this.url && this.down) return { ok: false, error: 'http_status', status: 503 };
    if (url === this.url) return this.head ? { ok: true, status: 200, body: this.head, etag: null } : { ok: false, error: 'http_status', status: 404 };
    if (url === `${this.url}.minisig`) return { ok: true, status: 200, body: Buffer.from(this.sig, 'utf8'), etag: null };
    const m = /\/catalog\/([0-9a-f]{64})\.json$/.exec(url);
    const c = m ? this.cats.get(m[1]) : undefined;
    if (!c) return { ok: false, error: 'http_status', status: 404 };
    const body = this.tamper ? Buffer.concat([c.subarray(0, c.length - 2), Buffer.from(' }')]) : c;
    return body.length > o.maxBytes ? { ok: false, error: 'too_large' } : { ok: true, status: 200, body, etag: null };
  }) as unknown as typeof fetchBounded;
}

// ---- plugins, their archives and listings ---------------------------------------------------------------------------------------
const AUTHOR = 'Example Author';
/** A plugin manifest (version `v`), with `over` on top. */
const man = (id: string, v: string, over: Obj = {}): Obj => ({ id, name: `Plugin ${id.split('.').pop()}`, author: AUTHOR, version: v, engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', activationEvents: ['onStartup'], ...over });
const pageOf = (m: Obj): string => `<p>${String(m.id)} ${String(m.version)}</p>`;
function writePlugin(rootDir: string, m: Obj): string {
  const dir = path.join(rootDir, m.id as string);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), J(m));
  fs.writeFileSync(path.join(dir, 'index.html'), pageOf(m));
  return dir;
}
/** A plugin installed from the marketplace: its folder in the installed root and its install record (the folder's identity). */
function installMarket(w: { installed: string; records: InstallRecords }, m: Obj, firstParty = false): string {
  const dir = writePlugin(w.installed, m);
  const idn = dirIdentity(dir);
  if (!idn) throw new Error('no folder identity');
  w.records.set(m.id as string, { version: m.version as string, sha256: 'ab'.repeat(32), firstParty, dev: idn.dev, ino: idn.ino, at: '2026-10-20T00:00:00.000Z' });
  return dir;
}
/** Which version the plugin folder holds, whole: its plugin.json version when the page matches it, else 'other' (partial or mixed), or 'none'. */
function versionAt(dir: string): string {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as Obj;
    return fs.readFileSync(path.join(dir, 'index.html'), 'utf8') === pageOf(m) && J(listDir(dir)) === J(['index.html', 'plugin.json']) ? String(m.version) : 'other';
  } catch { return fs.existsSync(dir) ? 'other' : 'none'; }
}
/** A plugin listing of these manifests (newest first), each version's archive served at archives/<id>-<version>.zip. */
function plist(idx: FakeIndex, ms: Obj[], o: { firstParty?: boolean; badArchive?: string } = {}): Obj {
  const first = ms[0];
  return {
    id: first.id, type: 'plugin', name: first.name, author: first.author, ...(o.firstParty ? { firstParty: true } : {}), summary: 'A plugin.', description: '', categories: ['tools'], source: null,
    versions: ms.map(m => {
      const buf = zw.zip([{ name: 'plugin.json', data: J(m) }, { name: 'index.html', data: pageOf(m) }]);
      const url = `${idx.prefix}archives/${String(m.id)}-${String(m.version)}.zip`;
      idx.archives.set(url, o.badArchive === m.version ? Buffer.concat([buf, Buffer.from('x')]) : buf);
      return { version: m.version, released: '2026-10-20', changes: '', archive: { url, sha256: sha(buf), size: buf.length }, engines: (m.engines as Obj)['eve-cyno-api'], permissions: m.permissions ?? {} };
    }),
  };
}

// ---- a profile: every part main.ts wires, over one userData ----------------------------------------------------------------------
type Ask = Parameters<PermissionPrompter['ask']>[0];
type Answer = { decision: 'allow' | 'deny'; turnedOn?: { localNetwork?: true } };
type World = {
  userData: string; bundled: string; installed: string; staging: string; idx: FakeIndex; reg: PluginRegistry; client: MarketClient; revs: Revocations;
  grants: GrantStore; prefs: PluginPrefs; contributions: Contributions; services: ServiceBroker; packages: ThemePackages; records: InstallRecords;
  rules: ReturnType<typeof installedPluginRules>; installer: Installer; updates: PluginUpdates; state: MarketStateFile;
  order: string[]; starts: string[]; live: Set<string>; doubled: string[]; notices: { title: string; body: string }[]; asks: Ask[];
  answer: (req: Ask) => Promise<Answer>; resets: string[]; pending: Set<string>; refuse: Set<string>; checkOn: boolean; downloads: string[];
  holdDownload: Promise<void> | null; stopHold: Map<string, Promise<void>>; changes: number;
  /** `world(..., { priv })`: the official index and one private source, wired as main.ts wires them. */
  ms?: MarketSources; src?: PrivateSource; priv?: FakeIndex;
  /** The store MarketSources reads (a removal or a re-add goes through it). */
  sourceStore?: SourceStore;
  /** The ids the registry's `sourceIndexOf` hook was asked for (sourceOf alone never asks it). */
  indexOfCalls: string[];
};
let seq = 0;
const newProfile = (): string => { const u = path.join(root, `p${++seq}`, 'electron'); fs.mkdirSync(u, { recursive: true }); return u; };
function world(userData: string, idx: FakeIndex, o: { fs?: SwapFs; state?: MarketStateFile; check?: UpdateCheckSwitch; priv?: FakeIndex } = {}): World {
  const bundled = path.join(userData, '..', 'bundled'), installed = path.join(userData, 'plugins', 'installed'), staging = path.join(userData, 'plugins', 'staging');
  fs.mkdirSync(bundled, { recursive: true }); fs.mkdirSync(installed, { recursive: true });
  const w = {
    userData, bundled, installed, staging, idx, order: [], starts: [], live: new Set(), doubled: [], notices: [], asks: [], resets: [], pending: new Set(), refuse: new Set(),
    checkOn: true, downloads: [], holdDownload: null, stopHold: new Map(), changes: 0, indexOfCalls: [],
  } as unknown as World;
  w.answer = async () => ({ decision: 'allow' });
  w.grants = new GrantStore(path.join(userData, 'grants.json'));
  w.grants.load();
  w.prefs = new PluginPrefs(path.join(userData, 'plugin-prefs.json'));
  w.records = new InstallRecords(path.join(userData, 'market', 'installed.json'));
  w.rules = installedPluginRules({ records: w.records, installedDir: installed });
  w.contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: (id, command) => w.reg.activate(id, { command }) });
  w.services = new ServiceBroker({ activate: (id, iface) => w.reg.activate(id, { service: iface }), validate: async () => ({ ok: true }) });
  const runtime: Runtime = {
    start: async s => { if (w.live.has(s.id)) w.doubled.push(s.id); w.order.push(`start:${s.id}@${s.manifest.version}`); w.starts.push(`${s.id}@${s.manifest.version}`); w.live.add(s.id); },
    isReady: id => w.live.has(id), whenReady: async () => {}, send: () => {},
    stop: id => {
      if (!w.live.has(id)) return;
      w.order.push(`page:${id}`);
      w.live.delete(id);
      const h = w.stopHold.get(id);
      if (h) return h.then(() => { w.order.push(`closed:${id}`); });
    },
  };
  const prompter: PermissionPrompter = { ask: async req => { w.asks.push(req); return w.answer(req); } };
  w.reg = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
    dirs: () => [bundled, installed], installedDir: installed, grants: w.grants, prompter, services: w.services, contributions: w.contributions, runtime, prefs: w.prefs,
    proxyFactory: id => ({ start: async () => 1, stop: () => { w.order.push(`proxy:${id}`); }, watch: () => {} }),
    egress: () => ({ mode: 'allow', watches: [] }), resetPlugin: async id => { w.order.push(`regreset:${id}`); }, skip: id => w.pending.has(id),
    admit: (id, m, strict) => (w.refuse.has(m.version) ? 'reserved_name' : w.rules.admit(id, m, strict)), sourceOf: (id, m, strict) => w.rules.sourceOf(id, m, strict),
    revoked: (id, v) => w.revs.revocationOf(id, v) !== null, // main.ts: the same hook, late-bound
    sourceIndexOf: id => { w.indexOfCalls.push(id); return sourceIndexOf(id, { records: w.records, ...(w.sourceStore ? { store: w.sourceStore } : {}) }); }, // main.ts: the same hook, the store late-bound
  });
  w.client = new MarketClient({
    dir: path.join(userData, 'market'), keys: [INDEX.key], indexUrl: INDEX_URL, prefix: P, allowLoopbackHttp: false, userAgent: 'EVE-Cyno/0.9.0',
    fetch: idx.prefix === P ? idx.fetch : (async () => ({ ok: false, error: 'http_status', status: 404 })) as unknown as typeof fetchBounded,
    checkOn: () => (o.check ? o.check.on() : w.checkOn), now: () => clock, later: () => () => {}, admit: listingAdmit,
  });
  if (idx.prefix !== P) {
    // A private source's index: its client is the one MarketSources makes for it (its own cache, keys, prefix, tagging); the store
    // keeps the source across a restart over the same profile.
    const store = new SourceStore(sourcesFile(userData), { testBuild: false, officialPrefix: P });
    const s = store.list().find(x => x.indexUrl === idx.url) ?? store.add({ name: 'Brask Logistics', indexUrl: idx.url, keys: [idx.signer.line!] });
    const sources = new MarketSources({
      official: w.client, store, dir: path.join(userData, 'market'), testBuild: false, userAgent: 'EVE-Cyno/0.9.0', checkOn: () => (o.check ? o.check.on() : w.checkOn),
      now: () => clock, later: () => () => {}, fetch: idx.fetch, download: (async () => ({ ok: false, error: 'http_status' })) as unknown as typeof downloadVerified,
      admit: listingAdmit, boundSource: () => undefined,
    });
    sources.sync();
    w.client = sources.client(s.id)!;
  }
  if (o.priv) {
    // The official index's client stays `client`; the private source's comes from MarketSources, which the installer, the
    // updates and the revocations get as `sources`, the install records telling which index a plugin is bound to.
    const priv = o.priv;
    const store = new SourceStore(sourcesFile(userData), { testBuild: false, officialPrefix: P });
    w.src = store.list().find(x => x.indexUrl === priv.url) ?? store.add({ name: 'Brask Logistics', indexUrl: priv.url, keys: [priv.signer.line!] });
    w.priv = priv;
    w.sourceStore = store;
    w.ms = new MarketSources({
      official: w.client, store, dir: path.join(userData, 'market'), testBuild: false, userAgent: 'EVE-Cyno/0.9.0', checkOn: () => (o.check ? o.check.on() : w.checkOn),
      now: () => clock, later: () => () => {}, fetch: priv.fetch, download: (u, d, opt) => fakeDownload(u, d, opt), admit: listingAdmit,
      boundSource: id => { const b = w.records.boundSource(id); if (b === 'busy') throw new Error('busy'); return b; },
    });
    w.ms.sync();
  }
  const ms = w.ms;
  w.packages = new ThemePackages({ addedDir: path.join(userData, 'themes'), bundledDir: path.join(userData, '..', 'bundled-themes'), bundledOn: () => [], log: () => {} });
  w.packages.load();
  w.state = new MarketStateFile(path.join(userData, 'market', 'state.json'));
  w.revs = new Revocations({
    client: w.client, registry: w.reg, themes: { addedIds: () => [], versionOf: () => null, remove: async () => {} }, state: w.state,
    notice: () => {}, nameOf: id => w.reg.manifestOf(id)?.name ?? 'A plugin',
    ...(ms ? { sources: { sourceIds: () => ms.sourceIds(), client: (sid: string) => ms.client(sid), stateFile: (sid: string) => ms.stateFile(sid), onChange: (fn: (sid: string | null) => void) => ms.onChange(fn), boundSource: (id: string) => w.records.boundSource(id) } } : {}),
  });
  const fakeDownload = (async (url: string, dest: string, opt: { onProgress?: (n: number) => void; signal?: AbortSignal }) => {
    w.downloads.push(url);
    if (o.priv && url.startsWith(o.priv.prefix)) o.priv.asked.push(url); // the source's server sees it, after its index requests
    // As downloadVerified: an aborted signal ends the download at once (`offline`, nothing written).
    const aborted = new Promise<void>(r => { if (opt.signal?.aborted) r(); else opt.signal?.addEventListener('abort', () => r(), { once: true }); });
    if (w.holdDownload) await Promise.race([w.holdDownload, aborted]);
    if (opt.signal?.aborted) return { ok: false, error: 'offline' };
    const b = idx.archives.get(url) ?? o.priv?.archives.get(url);
    if (!b) return { ok: false, error: 'http_status' };
    opt.onProgress?.(0);
    fs.writeFileSync(dest, b);
    opt.onProgress?.(b.length);
    return { ok: true };
  }) as unknown as typeof downloadVerified;
  const isBuiltIn = (id: string): boolean => fs.existsSync(path.join(bundled, id));
  w.installer = new Installer({
    userData, installedDir: installed, client: w.client, revocationOf: (id, v) => w.revs.revocationOf(id, v), download: fakeDownload, registry: w.reg, grants: w.grants, prompter,
    providersFor: m => w.services.providersFor(m), resetPlugin: async () => {},
    themes: { addBytes: (j, l) => w.packages.addBytes(j, l), hasRoomFor: id => w.packages.hasRoomFor(id), hasBundled: id => w.packages.hasBundled(id) },
    records: w.records, isBuiltIn, pendingUninstall: id => w.pending.has(id), freeBytes: () => Number.MAX_SAFE_INTEGER, userAgent: 'EVE-Cyno/0.9.0', allowLoopbackHttp: false,
    ...(ms ? { sources: ms } : {}),
  });
  w.updates = new PluginUpdates({
    client: w.client, installer: w.installer, registry: w.reg, grants: w.grants, prompter, providersFor: m => w.services.providersFor(m),
    reset: async (id, prompted) => { w.order.push(`reset:${id}:${prompted}`); w.resets.push(id); },
    themes: { addBytes: (j, l) => w.packages.addBytes(j, l), list: () => w.packages.list() }, state: o.state ?? w.state, revocationOf: (id, v) => w.revs.revocationOf(id, v),
    records: w.records, isBuiltIn, installedDir: installed, journal: path.join(staging, 'swap.json'), notice: n => { w.notices.push(n); },
    nameOf: id => w.reg.manifestOf(id)?.name ?? 'A plugin', colorClass: () => 'c-intel', pendingUninstall: id => w.pending.has(id),
    checkOn: () => (o.check ? o.check.on() : w.checkOn), now: () => clock,
    ...(o.fs ? { fs: o.fs } : {}), ...(ms ? { sources: ms } : {}),
  });
  w.updates.onChange(() => { w.changes++; });
  return w;
}
const settle = async (w: World): Promise<void> => { for (let i = 0; i < 6; i++) { await ticks(10); await w.updates.settled(); } await ticks(10); };
/**
 * A start as main.ts makes it: the cache verified, the staging recovered, the staged updates applied, then the plugins registered and started,
 * and the updates applied at this start confirmed against what the registry took (startAll registers synchronously).
 */
async function boot(w: World): Promise<void> {
  if (w.ms) w.ms.load(); else w.client.load(); // MarketSources.load: the official cache first, then every source's
  w.installer.recover();
  await w.updates.applyStaged();
  const all = w.reg.startAll();
  confirm(w);
  w.revs.apply();
  await all;
  await settle(w);
}
/** main.ts's call right after startAll. */
const confirm = (w: World): void => { w.updates.confirmStarted(); };
/** A newer index with these listings (and revocations), checked by the client: every listener reacts. */
async function serve(w: World, o: { plugins?: unknown[]; revoked?: Rev[]; expiresIn?: number }): Promise<void> {
  w.idx.publish(o);
  await w.client.checkNow();
  await settle(w);
}
const rawState = (w: World): Obj => { try { return JSON.parse(fs.readFileSync(path.join(w.userData, 'market', 'state.json'), 'utf8')) as Obj; } catch { return {}; } };
const stagedOf = (w: World): Obj => (rawState(w).staged ?? {}) as Obj;
const rowOf = (w: World, id: string): PluginUpdateRow | undefined => w.updates.view().rows.find(r => r.id === id);
const showRows = (v: PluginUpdatesView): string => J(v.rows.map(r => [r.id, r.from, r.to, r.phase, r.review, r.skipped, r.error ?? '']));
const updated = (r: UpdateResult, v: string): boolean => r.phase === 'updated' && 'version' in r && r.version === v;
const stagingLeft = (w: World): string[] => listDir(w.staging).filter(n => n !== 'swap.json');
/** A deferred answer for the prompter. */
function deferred<T>(): { p: Promise<T>; resolve(v: T): void } { let resolve!: (v: T) => void; const p = new Promise<T>(r => { resolve = r; }); return { p, resolve }; }
const manualSource = (w: World, id: string, v: string): string => w.rules.sourceOf(id, { version: v }, true);

// ---- PU-select, PU-skip-revoked --------------------------------------------------------------------------------------------------

async function puSelect(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  new MarketStateFile(path.join(u, 'market', 'state.json')).patch({ autoPlugins: false });
  const w = world(u, idx);
  const a = 'dev.example.sel', b = 'dev.example.rvk', c = 'dev.example.star';
  for (const id of [a, b, c]) installMarket(w, man(id, '1.0.0'));
  await boot(w);
  await serve(w, {
    plugins: [
      plist(idx, [man(a, '2.0.0', { engines: { 'eve-cyno-api': '^2.0' } }), man(a, '1.1.0'), man(a, '0.9.0')]),
      plist(idx, [man(b, '1.2.0'), man(b, '1.1.0')]), plist(idx, [man(c, '1.1.0')]),
    ],
    revoked: [rev(b, ['1.2.0']), rev(c)],
  });
  const v = w.updates.view();
  check('PU-select the newest listed version above the installed one whose engines admit the host API (never across a major)',
    rowOf(w, a)?.to === '1.1.0' && rowOf(w, a)?.from === '1.0.0' && rowOf(w, a)?.phase === 'available' && v.auto === false && w.downloads.length === 0, showRows(v));
  check('PU-skip-revoked a revoked newest version gives the next one; a plugin revoked at every version is offered none',
    rowOf(w, b)?.to === '1.1.0' && rowOf(w, c) === undefined, showRows(v));
}

// ---- PU-plain-stopped, PU-plain-running ------------------------------------------------------------------------------------------

async function puPlainStopped(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.plain';
  installMarket(w, man(id, '1.0.0', { activationEvents: [] })); // loads on first use: stopped after the start
  await boot(w);
  const before = w.reg.state(id);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  const T = path.join(w.installed, id);
  const rec = w.records.get(id), idn = dirIdentity(T);
  check('PU-plain-stopped auto on, the plugin stopped: staged and swapped at once, the new manifest registered, one notice',
    before === 'stopped' && w.reg.manifestOf(id)?.version === '1.1.0' && versionAt(T) === '1.1.0' && w.reg.state(id) === 'stopped' && w.downloads.length === 1
      && J(w.notices) === J([pluginUpdatedNotice('Plugin plain', '1.1.0')]) && w.notices[0]?.title === 'Plugin plain updated to 1.1.0' && w.notices[0]?.body === 'No new permissions.',
    J({ before, v: w.reg.manifestOf(id)?.version, at: versionAt(T), st: w.reg.state(id), dl: w.downloads.length, notices: w.notices, rows: showRows(w.updates.view()) }));
  check('PU-plain-stopped the record names the folder now installed (market, not manual); the old version and the staging folder are gone',
    rec?.version === '1.1.0' && idn !== null && rec.dev === idn.dev && rec.ino === idn.ino && manualSource(w, id, '1.1.0') === 'market' && J(stagingLeft(w)) === '[]'
      && J(stagedOf(w)) === '{}' && !fs.existsSync(path.join(w.staging, 'swap.json')), J({ rec, idn, staging: stagingLeft(w), staged: stagedOf(w) }));
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  const v = w.updates.view();
  check('PU-plain-stopped then up to date: no row, nothing downloaded again, no second notice', v.rows.length === 0 && v.upToDate === 1 && w.downloads.length === 1 && w.notices.length === 1, `${showRows(v)} upToDate=${v.upToDate}`);
}

async function puPlainRunning(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const a = 'dev.example.run', b = 'dev.example.run2';
  installMarket(w, man(a, '1.0.0'));
  installMarket(w, man(b, '1.0.0'));
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(a, '1.1.0')]), plist(idx, [man(b, '1.1.0')])] });
  const st = stagedOf(w) as Record<string, { version?: string; dir?: string; sha256?: string }>;
  const dirOk = typeof st[a]?.dir === 'string' && /^i-[A-Za-z0-9]+\/dev\.example\.run$/.test(st[a].dir!) && versionAt(path.join(w.staging, ...st[a].dir!.split('/'))) === '1.1.0';
  check('PU-plain-running a running plugin is staged, never torn down for a plain update: the old version keeps running, the row waits',
    w.reg.manifestOf(a)?.version === '1.0.0' && w.reg.state(a) === 'running' && rowOf(w, a)?.phase === 'staged' && st[a]?.version === '1.1.0' && dirOk
      && !w.order.includes(`page:${a}`) && w.notices.length === 0, J({ v: w.reg.manifestOf(a)?.version, st: w.reg.state(a), rows: showRows(w.updates.view()), staged: st, order: w.order }));
  w.reg.stop(a);
  await settle(w);
  check('PU-plain-running applied when the plugin next stops (not started by it), one notice',
    w.reg.manifestOf(a)?.version === '1.1.0' && w.reg.state(a) === 'stopped' && versionAt(path.join(w.installed, a)) === '1.1.0' && J(w.notices) === J([pluginUpdatedNotice('Plugin run', '1.1.0')])
      && !w.starts.includes(`${a}@1.1.0`) && !Object.hasOwn(stagedOf(w), a), J({ v: w.reg.manifestOf(a)?.version, st: w.reg.state(a), notices: w.notices, starts: w.starts }));
  // b still runs with its update staged: a restart applies it before any plugin starts.
  const w2 = world(u, idx);
  await boot(w2);
  check('PU-plain-running after a restart, applyStaged() swaps it before startAll: only the new version ever starts, recorded as the market\'s',
    w2.reg.manifestOf(b)?.version === '1.1.0' && w2.starts.includes(`${b}@1.1.0`) && !w2.starts.includes(`${b}@1.0.0`) && versionAt(path.join(w2.installed, b)) === '1.1.0'
      && manualSource(w2, b, '1.1.0') === 'market' && J(stagedOf(w2)) === '{}' && J(stagingLeft(w2)) === '[]' && J(w2.notices) === J([pluginUpdatedNotice('Plugin run2', '1.1.0')]),
    J({ v: w2.reg.manifestOf(b)?.version, starts: w2.starts, staged: stagedOf(w2), staging: stagingLeft(w2), notices: w2.notices }));
}

// ---- PU-auto-off -----------------------------------------------------------------------------------------------------------------

async function puAutoOff(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.off';
  installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
  w.updates.setAuto(false);
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  const r0 = rowOf(w, id);
  check('PU-auto-off listed as available, nothing downloaded, the switch kept in state.json', r0?.phase === 'available' && r0.review === false && w.downloads.length === 0
    && w.updates.auto() === false && rawState(w).autoPlugins === false && w.reg.manifestOf(id)?.version === '1.0.0', J({ r0, dl: w.downloads, auto: rawState(w).autoPlugins }));
  const r = await w.updates.update(id);
  const atOnce = { staging: stagingLeft(w), staged: stagedOf(w) }; // right at the answer: before any later look could clean up
  check('PU-auto-off update(id) downloads and applies it; the commit itself removes the staged entry and its folder', updated(r, '1.1.0') && w.downloads.length === 1
    && w.reg.manifestOf(id)?.version === '1.1.0' && w.asks.length === 0 && J(atOnce.staging) === '[]' && J(atOnce.staged) === '{}', J({ r, atOnce }));
  w.updates.setAuto(true);
  check('PU-auto-off setAuto(true) is kept', w.updates.auto() === true && rawState(w).autoPlugins === true);
}

// ---- PU-review-no-auto-prompt, PU-keep, PU-update-anyway, PU-allow ---------------------------------------------------------------

const NOTE = { notifications: true };
const NET = { notifications: true, network: ['https://api.example.com'] };

async function puReview(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.rev';
  installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
  await boot(w);
  const g0 = w.grants.get(id);
  w.asks.length = 0;
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: NET })])] });
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: NET })])] });
  const r0 = rowOf(w, id);
  check('PU-review-no-auto-prompt an escalating update makes no prompter call on its own (two refreshes), is listed with review, nothing swapped',
    w.asks.length === 0 && r0?.review === true && r0.phase === 'available' && w.reg.manifestOf(id)?.version === '1.0.0' && w.reg.state(id) === 'running'
      && versionAt(path.join(w.installed, id)) === '1.0.0' && w.downloads.length === 0, J({ asks: w.asks.length, r0, dl: w.downloads.length }));
  // The row says the review is for new permissions (the page keeps "asks for new permissions" beside an identity change).
  check('PU-review-new-permissions an escalating update\'s row carries newPermissions (no identity change)', r0?.newPermissions === true && r0.identity === undefined, J(r0));

  // PU-keep: Review opens the prompt with the previous grant and "Keep 1.0.0"; Deny keeps the old version and skips this one.
  w.answer = async () => ({ decision: 'deny' });
  const k = await w.updates.update(id);
  const a = w.asks[0];
  const g1 = w.grants.get(id);
  check('PU-keep the prompt names the staged version, the previous grant, Keep <installed> and the signed source',
    w.asks.length === 1 && a.plugin.version === '1.1.0' && a.previous?.version === '1.0.0' && a.keep === '1.0.0' && a.source === 'market' && a.staged?.version === '1.1.0'
      && a.delta.network.length === 1, J({ n: w.asks.length, v: a?.plugin.version, prev: a?.previous?.version, keep: a?.keep, source: a?.source }));
  check('PU-keep Deny: the staged copy is gone, skipped[id] is the new version, the old version still registered and running, its grant unchanged (no deniedVersion)',
    k.phase !== 'updated' && (k as PluginUpdateRow).skipped === true && J(stagingLeft(w)) === '[]' && J((rawState(w).skipped as Obj | undefined)?.[id]) === '"1.1.0"'
      && w.reg.manifestOf(id)?.version === '1.0.0' && w.reg.state(id) === 'running' && J(g1) === J(g0) && g1?.deniedVersion === undefined
      && versionAt(path.join(w.installed, id)) === '1.0.0' && !w.order.includes(`page:${id}`), J({ k, staging: stagingLeft(w), skipped: rawState(w).skipped, g1, order: w.order }));
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: NET })])] });
  const dl = w.downloads.length;
  check('PU-keep the kept version is never offered by itself again: no prompt, no download; the row says skipped', w.asks.length === 1 && rowOf(w, id)?.skipped === true
    && w.updates.updateOf(id) === null, J({ asks: w.asks.length, row: rowOf(w, id), dl }));

  // PU-update-anyway: without force the skipped version is left alone; with it the prompt opens again.
  const nf = await w.updates.update(id);
  check('PU-update-anyway update(id) without force on a skipped version asks nothing and downloads nothing', w.asks.length === 1 && w.downloads.length === dl && nf.phase !== 'updated', J(nf));
  w.answer = async () => ({ decision: 'allow' });
  w.order.length = 0;
  const f = await w.updates.update(id, { force: true });
  const g2 = w.grants.get(id);
  check('PU-update-anyway force prompts again', w.asks.length === 2 && w.asks[1].keep === '1.0.0', String(w.asks.length));
  check('PU-allow Allow: the grant stored for the new version, the folder swapped, the plugin restarted (it was running), the skip cleared',
    updated(f, '1.1.0') && g2?.version === '1.1.0' && g2.granted.network.length === 1 && versionAt(path.join(w.installed, id)) === '1.1.0' && w.reg.manifestOf(id)?.version === '1.1.0'
      && w.reg.state(id) === 'running' && w.starts.includes(`${id}@1.1.0`) && (rawState(w).skipped as Obj | undefined)?.[id] === undefined && manualSource(w, id, '1.1.0') === 'market'
      && w.notices.length === 0, J({ f, g2: g2?.version, at: versionAt(path.join(w.installed, id)), st: w.reg.state(id), starts: w.starts, notices: w.notices }));
  const iStop = w.order.indexOf(`page:${id}`), iProxy = w.order.indexOf(`proxy:${id}`), iStart = w.order.indexOf(`start:${id}@1.1.0`);
  check('PU-allow a running plugin: its proxy, then its page stopped before the swap, started again once, never two copies',
    iProxy >= 0 && iStop > iProxy && iStart > iStop && w.order.filter(x => x === `start:${id}@1.1.0`).length === 1 && w.doubled.length === 0, J(w.order));
}

// ---- PU-reset-review -------------------------------------------------------------------------------------------------------------

const SVC = { services: [{ id: 'dev.example.feed', version: '1.0.0', methods: { get: { params: { type: 'object' }, result: { type: 'object' } } } }] };

async function puResetReview(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.rst';
  installMarket(w, man(id, '1.0.0', { permissions: { overlays: true } })); // sees character names, cannot send anything out
  await boot(w);
  w.asks.length = 0;
  // The same permissions (an empty delta), but the new version provides a service: it could send out what the old one saw (the data reset).
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: { overlays: true }, contributes: SVC })])] });
  const r0 = rowOf(w, id);
  check('PU-reset-review an update with an empty delta but the A5 reset needs review: no prompt, nothing swapped',
    r0?.review === true && w.asks.length === 0 && w.reg.manifestOf(id)?.version === '1.0.0' && w.reg.state(id) === 'running', J({ r0, asks: w.asks.length }));
  w.order.length = 0;
  const r = await w.updates.update(id);
  const iPage = w.order.indexOf(`page:${id}`), iReset = w.order.indexOf(`reset:${id}:true`), iStart = w.order.indexOf(`start:${id}@1.1.0`);
  check('PU-reset-review Allow: the prompt announced the reset; the A5 wipe ran after the plugin stopped (stopAndWait), then the swap and the restart',
    updated(r, '1.1.0') && w.asks.length === 1 && w.asks[0].reset === true && iPage >= 0 && iReset > iPage && iStart > iReset && w.reg.manifestOf(id)?.version === '1.1.0'
      && w.reg.state(id) === 'running' && w.resets.length === 1, J({ r, order: w.order, asks: w.asks.length }));
}

// ---- PU-newer-clears-skip --------------------------------------------------------------------------------------------------------

async function puNewerClearsSkip(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.skp';
  installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: NET })])] });
  w.answer = async () => ({ decision: 'deny' });
  await w.updates.update(id);
  const skipped = (rawState(w).skipped as Obj | undefined)?.[id];
  await serve(w, { plugins: [plist(idx, [man(id, '1.2.0', { permissions: NET }), man(id, '1.1.0', { permissions: NET })])] });
  const r = rowOf(w, id);
  check('PU-newer-clears-skip a newer version than the kept one clears the skip (row and state.json)', skipped === '1.1.0' && r?.to === '1.2.0' && r.skipped === false
    && (rawState(w).skipped as Obj | undefined)?.[id] === undefined && w.updates.updateOf(id)?.version === '1.2.0' && w.updates.updateOf(id)?.review === true, J({ skipped, r, state: rawState(w).skipped }));
}

// ---- PU-prompt-queue -------------------------------------------------------------------------------------------------------------

async function puPromptQueue(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.que';
  installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
  const first = deferred<Answer>();
  w.answer = () => first.p; // the start's own question: open, unanswered
  w.client.load();
  w.installer.recover();
  await w.updates.applyStaged();
  void w.reg.startAll();
  confirm(w);
  await ticks();
  // 1.1.0 asks for a host and no longer for notifications: the old version's request is not covered by the new grant.
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: { network: ['https://api.example.com'] } })])] });
  const second = deferred<Answer>();
  w.answer = () => second.p;
  const run = w.updates.update(id);
  await ticks(80); // not settle(): the update waits on the open prompt
  const during = { asks: w.asks.length, at: versionAt(path.join(w.installed, id)) };
  first.resolve({ decision: 'allow' });
  await ticks(40);
  const afterFirst = { asks: w.asks.length, at: versionAt(path.join(w.installed, id)), v: w.asks[1]?.plugin.version };
  second.resolve({ decision: 'allow' });
  const r = await run;
  await settle(w);
  check('PU-prompt-queue an escalating update while another prompt of the plugin is open waits for it; no swap before its own answer',
    during.asks === 1 && during.at === '1.0.0' && afterFirst.asks === 2 && afterFirst.at === '1.0.0' && afterFirst.v === '1.1.0' && updated(r, '1.1.0')
      && versionAt(path.join(w.installed, id)) === '1.1.0', J({ during, afterFirst, r }));
  // The old version's start, queued behind the update's prompt, is no longer current once the update is allowed: it writes nothing, so the
  // new version starts on the grant the user just gave (no third question, the record not narrowed back to 1.0.0).
  const g = w.grants.get(id);
  check('PU-prompt-queue the old version\'s queued start asks and writes nothing after the update: the new version runs on the Allow, asked twice in all',
    w.asks.length === 2 && g?.version === '1.1.0' && g.granted.network.length === 1 && w.reg.state(id) === 'running' && w.starts.includes(`${id}@1.1.0`)
      && w.doubled.length === 0, J({ asks: w.asks.length, g: g?.version, net: g?.granted.network, st: w.reg.state(id), starts: w.starts }));
}

// ---- PU-activate-during-swap, a page still closing --------------------------------------------------------------------------------

async function puActivateDuringSwap(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.act';
  installMarket(w, man(id, '1.0.0'));
  w.updates.setAuto(false);
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] });
  const closing = deferred<void>();
  w.stopHold.set(id, closing.p); // the page takes its time to close
  w.order.length = 0;
  const run = w.updates.update(id);
  await ticks(80); // not settle(): the update waits on the closing page
  const whileClosing = { at: versionAt(path.join(w.installed, id)), phase: rowOf(w, id)?.phase };
  let act = 'pending', actVersion = '';
  const a = w.reg.activate(id).then(() => { act = 'ok'; actVersion = w.reg.manifestOf(id)?.version ?? ''; }, e => { act = codeOf(e); });
  await ticks(20);
  const actBefore = act;
  w.stopHold.delete(id);
  closing.resolve();
  const r = await run;
  await a;
  check('PU-swap-closing the swap waits until the plugin\'s page is destroyed', whileClosing.at === '1.0.0' && whileClosing.phase === 'applying'
    && w.order.indexOf(`closed:${id}`) >= 0 && w.order.indexOf(`closed:${id}`) < w.order.indexOf(`start:${id}@1.1.0`), J({ whileClosing, order: w.order }));
  check('PU-activate-during-swap an activate during replaceFiles waits and resolves with the new version (never unavailable); one copy runs',
    actBefore === 'pending' && act === 'ok' && actVersion === '1.1.0' && updated(r, '1.1.0') && w.reg.state(id) === 'running' && w.starts.filter(s => s === `${id}@1.1.0`).length === 1
      && w.doubled.length === 0, J({ actBefore, act, actVersion, r, starts: w.starts }));
  // The registry alone: an activate while a swap runs on a stopped plugin starts the new version once the swap ends.
  const id2 = 'dev.example.act2';
  writePlugin(w.installed, man(id2, '1.0.0', { activationEvents: [] }));
  w.reg.discover();
  const gate = deferred<void>();
  let swapped = false, v2 = '', c2 = 'pending';
  const rf = w.reg.replaceFiles(id2, async () => {
    await gate.p;
    writePlugin(w.installed, man(id2, '2.0.0', { activationEvents: [] }));
    swapped = true;
    return { rollback: async () => {} };
  }).catch(e => { c2 = `replaceFiles ${codeOf(e)}`; });
  await ticks(10);
  const a2 = w.reg.activate(id2).then(() => { if (c2 === 'pending') c2 = 'ok'; v2 = w.starts.filter(s => s.startsWith(id2)).join(); }, e => { c2 = codeOf(e); });
  await ticks(10);
  const mid = c2;
  gate.resolve();
  await rf; await a2;
  check('PU-activate-during-swap (registry) an activate waits for the swap of a stopped plugin and starts only the new files', mid === 'pending' && swapped && c2 === 'ok'
    && v2 === `${id2}@2.0.0`, J({ mid, c2, v2 }));
}

// ---- PU-swap-refused-rollback ----------------------------------------------------------------------------------------------------

async function puSwapRefused(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.ref';
  installMarket(w, man(id, '1.0.0'));
  w.updates.setAuto(false);
  await boot(w);
  const rec0 = w.records.get(id);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] });
  w.refuse.add('1.1.0'); // the registry refuses the new folder (its admit hook)
  w.order.length = 0;
  const r = await w.updates.update(id);
  check('PU-swap-refused-rollback a new folder the registry refuses is rolled back: the old version registered again and running, its record as it was, nothing staged (error refused)',
    r.phase === 'failed' && (r as PluginUpdateRow).error === 'refused' && versionAt(path.join(w.installed, id)) === '1.0.0' && w.reg.manifestOf(id)?.version === '1.0.0' && w.reg.state(id) === 'running'
      && J(w.records.get(id)) === J(rec0) && J(stagingLeft(w)) === '[]' && J(stagedOf(w)) === '{}' && rowOf(w, id)?.phase === 'failed' && !fs.existsSync(path.join(w.staging, 'swap.json'))
      && w.notices.length === 0 && w.doubled.length === 0, J({ r, at: versionAt(path.join(w.installed, id)), v: w.reg.manifestOf(id)?.version, st: w.reg.state(id), rec: w.records.get(id), staging: stagingLeft(w), order: w.order }));
}

// ---- PU-crash ---------------------------------------------------------------------------------------------------------------------

class Crash extends Error { code = 'CRASH'; }
/** The process dies right after its `at`-th disk-changing call: that call happened, nothing after it does (every later call throws, state.json too). */
function crashFs(base: SwapFs, at: number): { fs: SwapFs; dead(): boolean; kill(): void } {
  let done = 0, dead = false;
  const gate = <T>(f: () => T, changes: boolean): T => {
    if (dead) throw new Crash('crashed');
    const r = f();
    if (changes && ++done === at) { dead = true; throw new Crash('crashed'); }
    return r;
  };
  return {
    dead: () => dead, kill: () => { dead = true; },
    fs: {
      exists: p => gate(() => base.exists(p), false), rename: (a, b) => gate(() => base.rename(a, b), true), rm: d => gate(() => base.rm(d), true),
      writeJournal: (f, j) => gate(() => base.writeJournal(f, j), true),
    },
  };
}

/** A profile whose swap disk calls and state.json writes die with `crashFs` (the install records die too once it is dead). */
function crashWorld(u: string, idx: FakeIndex, at: number): { w: World; cf: ReturnType<typeof crashFs> } {
  const real = new MarketStateFile(path.join(u, 'market', 'state.json'));
  const cf = crashFs(productSwapFs(), at);
  const deadState = { read: () => real.read(), patch: (p: object) => (cf.dead() ? false : real.patch(p)) } as unknown as MarketStateFile;
  const w = world(u, idx, { fs: cf.fs, state: deadState });
  const set0 = w.records.set.bind(w.records), del0 = w.records.delete.bind(w.records);
  w.records.set = (id, r) => { if (cf.dead()) throw new Crash('crashed'); set0(id, r); };
  w.records.delete = id => { if (cf.dead()) throw new Crash('crashed'); del0(id); };
  return { w, cf };
}

async function puCrash(): Promise<void> {
  // The swap's calls: 1 the journal, 2 step 1 (T -> O), 3 step 2 (F -> T), 4 step 3 (the journal removed).
  for (const at of [1, 2, 3, 4]) {
    const idx = new FakeIndex();
    const u = newProfile();
    const real = new MarketStateFile(path.join(u, 'market', 'state.json'));
    let cf: ReturnType<typeof crashFs> | null = null;
    const deadState = { read: () => real.read(), patch: (p: object) => (cf?.dead() ? false : real.patch(p)) } as unknown as MarketStateFile;
    cf = crashFs(productSwapFs(), at);
    const w = world(u, idx, { fs: cf.fs, state: deadState });
    const id = 'dev.example.crash';
    installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
    await boot(w);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] }); // auto, stopped: the swap runs at once, and dies
    const T = path.join(w.installed, id);
    const died = cf.dead();
    // The next start: recover() first (the journal), then the staged updates, then the plugins.
    const w2 = world(u, idx);
    w2.client.load();
    w2.installer.recover();
    const afterRecover = versionAt(T);
    const stagedKept = Object.hasOwn(stagedOf(w2), id);
    await w2.updates.applyStaged();
    const all = w2.reg.startAll();
    confirm(w2);
    await all;
    await settle(w2);
    const want = at === 4 ? '1.1.0' : '1.0.0';
    check(`PU-crash step ${at}: after recoverSwap the installed folder is one complete version (${want}), the update is still there and applied at that start, recorded as the market's`,
      died && afterRecover === want && stagedKept && versionAt(T) === '1.1.0' && w2.reg.manifestOf(id)?.version === '1.1.0' && manualSource(w2, id, '1.1.0') === 'market'
        && J(stagingLeft(w2)) === '[]' && J(stagedOf(w2)) === '{}' && !fs.existsSync(path.join(w2.staging, 'swap.json')),
      J({ died, afterRecover, stagedKept, at: versionAt(T), v: w2.reg.manifestOf(id)?.version, src: manualSource(w2, id, '1.1.0'), staging: stagingLeft(w2), staged: stagedOf(w2) }));
  }
}

// ---- PU-bundled-never, PU-gate-stale ---------------------------------------------------------------------------------------------

async function puBundledAndGate(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const bid = 'dev.example.bund', id = 'dev.example.gate';
  writePlugin(w.bundled, man(bid, '1.0.0'));
  installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
  w.updates.setAuto(false);
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(bid, '1.1.0')]), plist(idx, [man(id, '1.1.0', { activationEvents: [] })])], expiresIn: 2 * 60_000 });
  const b = await w.updates.update(bid).then(x => (x.phase === 'failed' ? String(x.error) : x.phase), e => codeOf(e));
  check('PU-bundled-never a bundled plugin is never offered or updated, nothing requested', rowOf(w, bid) === undefined && b === 'not_found' && w.downloads.length === 0
    && w.reg.manifestOf(bid)?.version === '1.0.0', `${b} ${showRows(w.updates.view())}`);
  // An id the app ships is never updated, even when the registered copy came from the installed root (a bundled copy that appeared later).
  const before = rowOf(w, id)?.to;
  writePlugin(w.bundled, man(id, '1.0.0', { activationEvents: [] }));
  const shadowed = rowOf(w, id);
  fs.rmSync(path.join(w.bundled, id), { recursive: true, force: true });
  check('PU-bundled-never an installed-root plugin whose id the app ships is not offered', before === '1.1.0' && shadowed === undefined, J({ before, shadowed }));
  clock += 10 * 60_000; // past `expires`: stale
  w.updates.setAuto(true);
  w.updates.refresh();
  await settle(w);
  const s = await w.updates.update(id);
  check('PU-gate-stale nothing is staged while the index is stale; update(id) fails not_allowed with no request', w.client.installGate().ok === false && w.downloads.length === 0
    && s.phase === 'failed' && (s as PluginUpdateRow).error === 'not_allowed' && w.reg.manifestOf(id)?.version === '1.0.0', J({ gate: w.client.installGate(), s, dl: w.downloads.length }));
  // After a failed verify (a catalog that does not hash to its head): the same.
  idx.tamper = true;
  idx.publish({ plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  await w.client.checkNow();
  await settle(w);
  const s2 = await w.updates.update(id);
  check('PU-gate-stale after a failed verify nothing is staged either', J(w.client.installGate()) === J({ ok: false, reason: 'verify_failed' }) && w.downloads.length === 0
    && s2.phase === 'failed' && (s2 as PluginUpdateRow).error === 'not_allowed', J({ gate: w.client.installGate(), s2 }));
}

// ---- PU-gate-bad-index: a catalog that does not parse stops the automatic updates, also after a restart -------------

async function puGateBadIndex(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.badix';
  installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
  w.updates.setAuto(false);
  await boot(w);
  const listed = [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])];
  await serve(w, { plugins: listed });
  const offered = rowOf(w, id)?.to === '1.1.0' && w.downloads.length === 0;
  // The next index does not parse: the held catalog (which offers 1.1.0) stays, the gate closes; automatic updates on now stage nothing.
  idx.publish({ plugins: listed, schema: 2 });
  const s = await w.client.checkNow();
  w.updates.setAuto(true);
  w.updates.refresh();
  await settle(w);
  const r = await w.updates.update(id);
  check('PU-gate-bad-index automatic updates stop and update(id) fails not_allowed while a bad index keeps the gate closed; nothing requested',
    offered && s.phase === 'error' && s.reason === 'bad_index' && J(w.client.installGate()) === J({ ok: false, reason: 'bad_index' }) && w.downloads.length === 0
      && r.phase === 'failed' && (r as PluginUpdateRow).error === 'not_allowed' && w.reg.manifestOf(id)?.version === '1.0.0',
    J({ offered, s, gate: w.client.installGate(), dl: w.downloads.length, r }));
  // A restart restores the block from state.json: with automatic updates on, the cached catalog's 1.1.0 is still not fetched.
  const w2 = world(u, idx);
  await boot(w2);
  w2.updates.refresh();
  await settle(w2);
  check('PU-gate-bad-index-restart after a restart the block holds: nothing is staged or applied by itself', J(w2.client.installGate()) === J({ ok: false, reason: 'bad_index' })
    && w2.updates.auto() === true && w2.downloads.length === 0 && w2.reg.manifestOf(id)?.version === '1.0.0' && rowOf(w2, id)?.to === '1.1.0',
    J({ gate: w2.client.installGate(), dl: w2.downloads.length, v: w2.reg.manifestOf(id)?.version, rows: showRows(w2.updates.view()) }));
  // A newer verified index lifts it: the automatic update runs.
  await serve(w2, { plugins: listed });
  check('PU-gate-bad-index-lift a newer verified index opens the gate and the automatic update applies', J(w2.client.installGate()) === J({ ok: true }) && w2.downloads.length === 1
    && w2.reg.manifestOf(id)?.version === '1.1.0', J({ gate: w2.client.installGate(), dl: w2.downloads.length, v: w2.reg.manifestOf(id)?.version }));
}

// ---- PU-revoked-gets-fix (RV-fix-lifts through an update), a staged update revoked before it applied ------------------------------

async function puRevoked(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.fix';
  installMarket(w, man(id, '1.0.0'));
  await boot(w);
  w.updates.setAuto(false);
  await serve(w, { plugins: [plist(idx, [man(id, '1.0.0')])], revoked: [rev(id, ['1.0.0'])] });
  const was = `${w.reg.state(id)}/${w.reg.disabledBy(id)}`;
  await serve(w, { plugins: [plist(idx, [man(id, '1.0.1'), man(id, '1.0.0')])], revoked: [rev(id, ['1.0.0'])] });
  const row = rowOf(w, id);
  const r = await w.updates.update(id);
  check('PU-revoked-gets-fix a revoked 1.0.0 with 1.0.1 listed shows the update; applying it lifts the revocation and the plugin starts as it would (onStartup)',
    was === 'disabled/revoked' && row?.to === '1.0.1' && updated(r, '1.0.1') && w.reg.disabledBy(id) === undefined && w.reg.state(id) === 'running' && w.starts.includes(`${id}@1.0.1`)
      && w.revs.revocationOf(id, '1.0.1') === null, J({ was, row, r, st: w.reg.state(id), by: w.reg.disabledBy(id), starts: w.starts }));

  // A revoked installed version cannot run, so it cannot be kept: the review prompt of its fix names no version to keep (the footer
  // reads "Don't allow", the lead "stays off until you do"); Deny leaves the plugin revoked and skips the fix. PU-keep is the positive control.
  {
    const idx3 = new FakeIndex();
    const z = world(newProfile(), idx3);
    const rid = 'dev.example.fixrev';
    installMarket(z, man(rid, '1.0.0', { permissions: NOTE }));
    await boot(z);
    z.updates.setAuto(false);
    await serve(z, { plugins: [plist(idx3, [man(rid, '1.0.1', { permissions: NET }), man(rid, '1.0.0', { permissions: NOTE })])], revoked: [rev(rid, ['1.0.0'])] });
    const was3 = `${z.reg.state(rid)}/${z.reg.disabledBy(rid)}`, row3 = rowOf(z, rid);
    z.asks.length = 0;
    z.answer = async () => ({ decision: 'deny' });
    const k3 = await z.updates.update(rid);
    const a3 = z.asks[0];
    check('PU-keep-revoked the review prompt of a revoked plugin\'s fix offers no Keep (the old version cannot run); Deny leaves it revoked and skips the fix',
      was3 === 'disabled/revoked' && row3?.review === true && z.asks.length === 1 && a3.plugin.version === '1.0.1' && a3.keep === undefined && a3.source === 'market'
        && k3.phase !== 'updated' && (k3 as PluginUpdateRow).skipped === true && z.reg.manifestOf(rid)?.version === '1.0.0' && z.reg.disabledBy(rid) === 'revoked',
      J({ was3, row3, n: z.asks.length, keep: a3?.keep, k3, by: z.reg.disabledBy(rid) }));
    // The Marketplace page sends `force` for that skipped fix (its Review would be dead otherwise). Force passes the skip and nothing else: the prompt
    // opens again with no Keep, a Deny skips again and the plugin stays revoked, and a closed install gate still refuses.
    const plain3 = await z.updates.update(rid);
    check('PU-force-revoked update(id) without force on the skipped fix of a revoked plugin asks nothing', z.asks.length === 1 && plain3.phase !== 'updated' && (plain3 as PluginUpdateRow).skipped === true, J({ n: z.asks.length, plain3 }));
    const forced3 = await z.updates.update(rid, { force: true });
    check('PU-force-revoked force opens the review prompt again, still without a Keep; Deny skips again, the plugin stays revoked',
      z.asks.length === 2 && z.asks[1].plugin.version === '1.0.1' && z.asks[1].keep === undefined && forced3.phase !== 'updated' && (forced3 as PluginUpdateRow).skipped === true
        && z.reg.manifestOf(rid)?.version === '1.0.0' && z.reg.disabledBy(rid) === 'revoked', J({ n: z.asks.length, keep: z.asks[1]?.keep, forced3, by: z.reg.disabledBy(rid) }));
    await serve(z, { plugins: [plist(idx3, [man(rid, '1.0.1', { permissions: NET }), man(rid, '1.0.0', { permissions: NOTE })])], revoked: [rev(rid, ['1.0.0'])], expiresIn: 2 * 60_000 });
    clock += 10 * 60_000; // past `expires`: the install gate is closed
    const gated3 = await z.updates.update(rid, { force: true });
    check('PU-force-revoked-gate force does not open a closed install gate: not_allowed, no prompt, nothing installed',
      z.client.installGate().ok === false && gated3.phase === 'failed' && (gated3 as PluginUpdateRow).error === 'not_allowed' && z.asks.length === 2 && z.reg.manifestOf(rid)?.version === '1.0.0', J({ gate: z.client.installGate(), gated3, n: z.asks.length }));
  }

  // A plain update staged for a running plugin, then that version is revoked before it applied: dropped, never applied (live and at a start).
  const idx2 = new FakeIndex();
  const u2 = newProfile();
  const x = world(u2, idx2);
  const a = 'dev.example.late', b = 'dev.example.late2';
  installMarket(x, man(a, '1.0.0'));
  installMarket(x, man(b, '1.0.0'));
  await boot(x);
  await serve(x, { plugins: [plist(idx2, [man(a, '1.1.0')]), plist(idx2, [man(b, '1.1.0')])] });
  const both = Object.keys(stagedOf(x)).sort().join();
  await serve(x, { plugins: [plist(idx2, [man(a, '1.1.0')]), plist(idx2, [man(b, '1.1.0')])], revoked: [rev(a, ['1.1.0'])] });
  x.reg.stop(a);
  await settle(x);
  check('PU-staged-revoked a staged version revoked before it applied is dropped (staging cleaned) and never applied',
    both === `${a},${b}` && !Object.hasOwn(stagedOf(x), a) && x.reg.manifestOf(a)?.version === '1.0.0' && versionAt(path.join(x.installed, a)) === '1.0.0' && rowOf(x, a) === undefined,
    J({ both, staged: stagedOf(x), v: x.reg.manifestOf(a)?.version, rows: showRows(x.updates.view()) }));
  // b is still staged; another client on the same profile caches a catalog that revokes b 1.1.0 (this world never hears of it): the next
  // start drops it before any plugin starts.
  const seed = new MarketClient({ dir: path.join(u2, 'market'), keys: [INDEX.key], indexUrl: INDEX_URL, prefix: P, allowLoopbackHttp: false, userAgent: 'x', fetch: idx2.fetch,
    checkOn: () => true, now: () => clock, later: () => () => {}, admit: listingAdmit });
  seed.load();
  idx2.publish({ plugins: [plist(idx2, [man(b, '1.1.0')])], revoked: [rev(b, ['1.1.0'])] });
  await seed.checkNow();
  const x2 = world(u2, idx2);
  await boot(x2);
  check('PU-staged-revoked at a start: a staged version the cached catalog revokes is dropped before startAll, never applied',
    x2.reg.manifestOf(b)?.version === '1.0.0' && !x2.starts.includes(`${b}@1.1.0`) && J(stagedOf(x2)) === '{}' && J(stagingLeft(x2)) === '[]' && versionAt(path.join(x2.installed, b)) === '1.0.0',
    J({ v: x2.reg.manifestOf(b)?.version, starts: x2.starts, staged: stagedOf(x2), staging: stagingLeft(x2) }));
}

// ---- a pending uninstall racing an update -----------------------------------------------------------------------------------------

async function puUninstallRace(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.uni';
  installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
  await boot(w);
  const g0 = w.grants.get(id);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: NET })])] });
  const answer = deferred<Answer>();
  w.answer = () => answer.p;
  const written: string[] = [];
  const set0 = w.grants.set.bind(w.grants);
  w.grants.set = (r: Parameters<GrantStore['set']>[0]) => { written.push(r.version); return set0(r); };
  const run = w.updates.update(id);
  await ticks(80); // not settle(): the update waits on the open prompt
  // The uninstall starts while the prompt is open: its pending record is written first; the registry still holds the plugin.
  w.pending.add(id);
  answer.resolve({ decision: 'allow' });
  const r = await run;
  await settle(w);
  const mid = { st: w.reg.state(id), v: w.reg.manifestOf(id)?.version, g: w.grants.get(id) };
  await w.reg.remove(id);
  check('PU-uninstall-race an Allow that comes after the uninstall began installs nothing: nothing swapped, staging cleaned, no grant written',
    r.phase === 'failed' && (r as PluginUpdateRow).error === 'busy' && mid.v === '1.0.0' && versionAt(path.join(w.installed, id)) === '1.0.0' && J(stagingLeft(w)) === '[]'
      && J(stagedOf(w)) === '{}' && J(mid.g) === J(g0) && !written.includes('1.1.0') && w.reg.state(id) === undefined, J({ r, mid, written, staging: stagingLeft(w) }));
  // A staged plain update and an uninstall left pending at the next start: dropped, never applied, never registered.
  const idx2 = new FakeIndex();
  const u2 = newProfile();
  const x = world(u2, idx2);
  const b = 'dev.example.uni2';
  installMarket(x, man(b, '1.0.0'));
  await boot(x);
  await serve(x, { plugins: [plist(idx2, [man(b, '1.1.0')])] });
  const staged = Object.hasOwn(stagedOf(x), b);
  const x2 = world(u2, idx2);
  x2.pending.add(b);
  await boot(x2);
  check('PU-uninstall-race at a start: a staged update of an id with a pending uninstall is dropped, never applied', staged && J(stagedOf(x2)) === '{}' && J(stagingLeft(x2)) === '[]'
    && versionAt(path.join(x2.installed, b)) === '1.0.0' && x2.reg.state(b) === undefined, J({ staged, after: stagedOf(x2), staging: stagingLeft(x2) }));
}

// ---- a swap journal left behind; a plain update while a grant prompt of the plugin is open --------------------------------------

async function puJournalHeld(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.jrn';
  installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
  w.updates.setAuto(false);
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  // A journal this module did not write (recoverSwap refuses it): the swap refuses to start (`journal`), nothing moves.
  const J1 = path.join(w.staging, 'swap.json');
  fs.mkdirSync(w.staging, { recursive: true });
  fs.writeFileSync(J1, '{"id":"x"}');
  const r = await w.updates.update(id);
  const kept = { staged: Object.hasOwn(stagedOf(w), id), staging: stagingLeft(w).length };
  check('PU-journal-held a swap that cannot start over a journal fails; the staged entry and its folder stay (the next start decides), the old version runs',
    r.phase === 'failed' && (r as PluginUpdateRow).error === 'disk' && kept.staged && kept.staging === 1 && versionAt(path.join(w.installed, id)) === '1.0.0' && w.reg.manifestOf(id)?.version === '1.0.0',
    J({ r, kept }));
  // The next start: recover() refuses the journal (and leaves staging as it is), so applyStaged leaves everything too.
  const w2 = world(u, idx);
  await boot(w2);
  check('PU-journal-held at the next start, a journal recover() could not finish leaves the staged update and its folder alone; nothing is swapped',
    Object.hasOwn(stagedOf(w2), id) && stagingLeft(w2).length === 1 && fs.existsSync(J1) && versionAt(path.join(w2.installed, id)) === '1.0.0' && w2.reg.manifestOf(id)?.version === '1.0.0',
    J({ staged: stagedOf(w2), staging: stagingLeft(w2) }));
}

async function puJournalRepairHeld(): Promise<void> {
  // A start whose recover() could not finish a journal (unreadable): the new version at T, the old one parked, F gone, as after step 2. The
  // staged entry is left as it is: no record is written for a folder the journal may still move back.
  const idx = new FakeIndex();
  const u = newProfile();
  const w0 = world(u, idx);
  const id = 'dev.example.jrp';
  writePlugin(w0.installed, man(id, '1.1.0', { activationEvents: [] }));
  writePlugin(path.join(w0.staging, 'i-held1'), man(id, '1.0.0', { activationEvents: [] }));
  fs.renameSync(path.join(w0.staging, 'i-held1', id), path.join(w0.staging, 'i-held1', `${id}.old`));
  fs.writeFileSync(path.join(w0.staging, 'swap.json'), 'not json');
  new MarketStateFile(path.join(u, 'market', 'state.json')).patch({ staged: { [id]: { version: '1.1.0', sha256: 'ab'.repeat(32), dir: `i-held1/${id}` } } });
  const w = world(u, idx);
  await boot(w);
  check('PU-journal-repair-held a journal recover() could not finish: applyStaged writes no record and leaves the staged entry and the parked folder',
    w.records.get(id) === undefined && Object.hasOwn(stagedOf(w), id) && fs.existsSync(path.join(w.staging, 'i-held1', `${id}.old`)), J({ rec: w.records.get(id), staged: stagedOf(w) }));
}

async function puPlainWaitsPrompt(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.wait';
  installMarket(w, man(id, '1.0.0', { permissions: NOTE })); // no grant yet: its start asks
  const first = deferred<Answer>();
  w.answer = () => first.p;
  w.client.load();
  w.installer.recover();
  await w.updates.applyStaged();
  void w.reg.startAll();
  confirm(w);
  await ticks();
  // 1.1.0 asks for nothing: plain (no record yet, nothing asked). The plugin is stopped while its start's question is open.
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] });
  const during = { st: w.reg.state(id), at: versionAt(path.join(w.installed, id)), staged: Object.hasOwn(stagedOf(w), id) };
  first.resolve({ decision: 'allow' });
  await settle(w);
  check('PU-plain-waits-prompt a plain update is not swapped in under an open grant question of the plugin; after the answer the plugin starts and the update waits',
    during.st === 'stopped' && during.at === '1.0.0' && during.staged && w.reg.state(id) === 'running' && w.reg.manifestOf(id)?.version === '1.0.0' && rowOf(w, id)?.phase === 'staged',
    J({ during, st: w.reg.state(id), v: w.reg.manifestOf(id)?.version, row: rowOf(w, id) }));
}

async function puRevokedDuringPrompt(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.rdp';
  installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
  await boot(w);
  const g0 = w.grants.get(id);
  const list = () => [plist(idx, [man(id, '1.1.0', { permissions: NET })])];
  await serve(w, { plugins: list() });
  const answer = deferred<Answer>();
  w.answer = () => answer.p;
  const run = w.updates.update(id);
  await ticks(80); // the prompt is open
  idx.publish({ plugins: list(), revoked: [rev(id, ['1.1.0'])] }); // the version on offer is revoked meanwhile
  await w.client.checkNow();
  await ticks(40);
  answer.resolve({ decision: 'allow' });
  const r = await run;
  await settle(w);
  check('PU-revoked-during-prompt a version revoked while its prompt was open is not installed by the Allow: nothing swapped, no grant, staging cleaned',
    r.phase === 'failed' && (r as PluginUpdateRow).error === 'revoked' && versionAt(path.join(w.installed, id)) === '1.0.0' && w.reg.manifestOf(id)?.version === '1.0.0'
      && w.reg.state(id) === 'running' && J(w.grants.get(id)) === J(g0) && J(stagingLeft(w)) === '[]' && J(stagedOf(w)) === '{}', J({ r, st: w.reg.state(id), staging: stagingLeft(w) }));
}

async function puStaleAnswer(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.stl';
  installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
  const first = deferred<Answer>();
  w.answer = () => first.p; // the start's own question of 1.0.0: open
  w.updates.setAuto(false);
  w.client.load();
  w.installer.recover();
  await w.updates.applyStaged();
  void w.reg.startAll();
  confirm(w);
  await ticks();
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] }); // asks for nothing: plain
  const r = await w.updates.update(id); // the user's Update does not wait for the other question
  first.resolve({ decision: 'allow' }); // answered after 1.1.0 replaced 1.0.0
  await settle(w);
  check('PU-stale-answer an answer about a version an update replaced writes no grant for it', updated(r, '1.1.0') && w.reg.manifestOf(id)?.version === '1.1.0'
    && w.grants.get(id)?.version !== '1.0.0', J({ r, g: w.grants.get(id) }));
}

async function puReviewWaitsAtStart(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.rws';
  installMarket(w, man(id, '1.0.0', { permissions: { overlays: true } }));
  await boot(w);
  w.reg.stop(id); // stopped (its grant decided): a plain update would be swapped in at once
  await settle(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: { overlays: true }, contributes: SVC })])] }); // staged by itself, then review
  const staged = Object.hasOwn(stagedOf(w), id);
  check('PU-review-waits-at-start a stopped plugin\'s update that turns out to need review once staged is not swapped in by itself',
    staged && w.reg.manifestOf(id)?.version === '1.0.0' && versionAt(path.join(w.installed, id)) === '1.0.0' && rowOf(w, id)?.review === true && w.notices.length === 0,
    J({ staged, v: w.reg.manifestOf(id)?.version, row: rowOf(w, id) }));
  const w2 = world(u, idx);
  w2.asks.length = 0;
  await boot(w2);
  check('PU-review-waits-at-start a staged update that needs review is not applied at the next start; it stays staged, listed with review, nothing asked',
    staged && w2.reg.manifestOf(id)?.version === '1.0.0' && versionAt(path.join(w2.installed, id)) === '1.0.0' && Object.hasOwn(stagedOf(w2), id) && stagingLeft(w2).length === 1
      && rowOf(w2, id)?.review === true && w2.asks.length === 0, J({ staged, v: w2.reg.manifestOf(id)?.version, after: stagedOf(w2), row: rowOf(w2, id), asks: w2.asks.length }));
}

// ---- PU-theme -------------------------------------------------------------------------------------------------------------------

async function puTheme(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const THEME = path.resolve(__dirname, '../themes/dev.evecyno.theme.catppuccin');
  const base = JSON.parse(fs.readFileSync(path.join(THEME, 'theme.json'), 'utf8')) as Obj;
  const tid = String(base.id);
  const pkg = (v: string): Buffer => Buffer.from(J({ ...base, version: v }));
  await w.packages.addBytes(pkg('1.0.0'), null);
  await boot(w);
  const tl = (versions: string[]): Obj => ({
    id: tid, type: 'theme', name: base.name, author: base.author, summary: 'Themes.', description: '', categories: ['themes'], source: null,
    versions: versions.map(v => {
      const buf = zw.zip([{ name: 'theme.json', data: pkg(v) }]);
      const url = `${P}archives/${tid}-${v}.zip`;
      idx.archives.set(url, buf);
      return { version: v, released: '2026-10-20', changes: '', archive: { url, sha256: sha(buf), size: buf.length } };
    }),
  });
  await serve(w, { plugins: [tl(['0.9.0'])] });
  check('PU-theme an older listed version is never offered (no downgrade)', rowOf(w, tid) === undefined && w.downloads.length === 0, showRows(w.updates.view()));
  w.updates.setAuto(false);
  await serve(w, { plugins: [tl(['1.1.0', '1.0.0'])] });
  const row = rowOf(w, tid);
  const r = await w.updates.update(tid);
  const now = w.packages.list().find(p => p.id === tid);
  check('PU-theme an added theme package 1.0.0 with 1.1.0 listed: offered, then added over (addBytes answers updated), no prompt',
    row?.type === 'theme' && row.from === '1.0.0' && row.to === '1.1.0' && row.review === false && updated(r, '1.1.0') && now?.version === '1.1.0' && now.source === 'added' && w.asks.length === 0
      && rowOf(w, tid) === undefined && J(stagingLeft(w)) === '[]', J({ row, r, now: now?.version }));
}

// ---- SRC-firstparty-update, SRC-firstparty-staged, SRC-theme-update-official-only -----------------------------

const BRASK = 'https://plugins.brask.example/eve-cyno/';

async function srcFirstPartyUpdate(): Promise<void> {
  // A private source's listing that claims first-party: its client holds it as not first-party, so the update's record says false (swapIn).
  const idx = new FakeIndex(BRASK, throwawaySigner());
  const w = world(newProfile(), idx);
  const id = 'dev.example.brask';
  installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })], { firstParty: true })] });
  const rec = w.records.get(id), held = w.client.catalog()?.plugins.find(l => l.id === id);
  check('SRC-firstparty-update an update from a private listing that claims first-party writes a third-party install record',
    held?.firstParty === false && w.reg.manifestOf(id)?.version === '1.1.0' && rec?.version === '1.1.0' && rec.firstParty === false && J(w.downloads) === J([`${BRASK}archives/${id}-1.1.0.zip`]),
    J({ held: held?.firstParty, v: w.reg.manifestOf(id)?.version, rec, dl: w.downloads }));
}

async function srcFirstPartyStaged(): Promise<void> {
  // The same for an update staged while the plugin ran, applied at the next start (applyAtStart reads the listing the cache held at load()).
  const idx = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.braskrun';
  installMarket(w, man(id, '1.0.0'));
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')], { firstParty: true })] });
  const staged = rowOf(w, id)?.phase === 'staged' && w.reg.manifestOf(id)?.version === '1.0.0';
  const w2 = world(u, idx);
  await boot(w2);
  const rec = w2.records.get(id);
  check('SRC-firstparty-staged a staged update from a private listing that claims first-party is applied at the next start with a third-party record',
    staged && w2.reg.manifestOf(id)?.version === '1.1.0' && rec?.version === '1.1.0' && rec.firstParty === false && !Object.hasOwn(stagedOf(w2), id),
    J({ staged, v: w2.reg.manifestOf(id)?.version, rec, after: stagedOf(w2) }));
}

async function srcThemeUpdateOfficialOnly(): Promise<void> {
  // An added theme package is updated from the official index only: a private source's newer listing of it is dropped by that source's client.
  const idx = new FakeIndex(BRASK, throwawaySigner());
  const w = world(newProfile(), idx);
  const THEME = path.resolve(__dirname, '../themes/dev.evecyno.theme.catppuccin');
  const base = JSON.parse(fs.readFileSync(path.join(THEME, 'theme.json'), 'utf8')) as Obj;
  const tid = String(base.id);
  const pkg = (v: string): Buffer => Buffer.from(J({ ...base, version: v }));
  await w.packages.addBytes(pkg('1.0.0'), null);
  await boot(w);
  const buf = zw.zip([{ name: 'theme.json', data: pkg('1.1.0') }]);
  const url = `${BRASK}archives/${tid}-1.1.0.zip`;
  idx.archives.set(url, buf);
  await serve(w, { plugins: [{ id: tid, type: 'theme', name: base.name, author: base.author, summary: 'Themes.', description: '', categories: ['themes'], source: null,
    versions: [{ version: '1.1.0', released: '2026-10-20', changes: '', archive: { url, sha256: sha(buf), size: buf.length } }] }] });
  const now = w.packages.list().find(p => p.id === tid);
  check('SRC-theme-update-official-only a private source\'s newer theme listing: dropped by its client, no row, nothing downloaded, the theme stays 1.0.0',
    w.client.catalog()?.dropped === 1 && w.client.catalog()?.plugins.length === 0 && rowOf(w, tid) === undefined && w.downloads.length === 0 && now?.version === '1.0.0',
    J({ dropped: w.client.catalog()?.dropped, rows: showRows(w.updates.view()), dl: w.downloads, v: now?.version }));
}

// ---- SRC-update-bound-no-switch: an update comes only from the index the plugin is bound to ----------------

/** A plugin installed from the world's private source: its folder and a record bound to that source (its index URL and keys). */
function installPrivate(w: World, m: Obj): string {
  const dir = writePlugin(w.installed, m);
  const idn = dirIdentity(dir);
  if (!idn || !w.src) throw new Error('no folder identity or no source');
  w.records.set(m.id as string, { version: m.version as string, sha256: 'ab'.repeat(32), firstParty: false, dev: idn.dev, ino: idn.ino, at: '2026-10-20T00:00:00.000Z', ...bindingOf(w.src) });
  return dir;
}
const bindingOf = (s: PrivateSource): { source: string; sourceUrl: string; sourceKeys: { fingerprint: string; keyId: string }[] } =>
  ({ source: s.id, sourceUrl: s.indexUrl, sourceKeys: s.keys.map(l => { const k = sourceKeyInfo(l); return { fingerprint: k.fingerprint, keyId: k.keyId }; }) });
const boundPart = (r: InstallRecord | undefined): string => J(r ? { source: r.source, sourceUrl: r.sourceUrl, sourceKeys: r.sourceKeys } : null);

async function srcUpdateBoundNoSwitch(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const A = 'dev.example.bound', B = 'dev.example.offc', C = 'dev.example.boundrun', N = 'dev.example.nolist';
  const quiet = { activationEvents: [] };
  installPrivate(w, man(A, '1.0.0', quiet));
  installMarket(w, man(B, '1.0.0', quiet));
  installPrivate(w, man(C, '1.0.0')); // runs: its update is staged and applied at the next start
  installPrivate(w, man(N, '1.0.0', quiet)); // its source does not list it
  const before = { A: boundPart(w.records.get(A)), C: boundPart(w.records.get(C)) };
  await boot(w);
  // Both indexes list every id: the official one 1.1.0 of each, the source a higher version of A, B and C (none of N).
  idx.publish({ plugins: [A, B, C, N].map(id => plist(idx, [man(id, '1.1.0', id === C ? {} : quiet)])) });
  await w.client.checkNow();
  await settle(w); // the official index's look is over: only the source's own change can bring its plugins' updates
  priv.publish({ plugins: [plist(priv, [man(A, '1.2.0', quiet)]), plist(priv, [man(B, '1.3.0', quiet)]), plist(priv, [man(C, '1.2.0')])] });
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const ra = w.records.get(A), rb = w.records.get(B);
  check('SRC-update-bound-no-switch a plugin bound to a source updates from that source only; an official one from the official index only',
    w.reg.manifestOf(A)?.version === '1.2.0' && w.reg.manifestOf(B)?.version === '1.1.0' && ra?.version === '1.2.0' && boundPart(ra) === before.A && ra.firstParty === false
    && rb?.version === '1.1.0' && rb.source === undefined && w.records.boundSource(B) === null
    && J([...w.downloads].sort()) === J([`${BRASK}archives/${A}-1.2.0.zip`, `${BRASK}archives/${C}-1.2.0.zip`, `${P}archives/${B}-1.1.0.zip`].sort()),
    J({ A: w.reg.manifestOf(A)?.version, B: w.reg.manifestOf(B)?.version, ra, rb, dl: w.downloads }));
  const n = await w.updates.update(N);
  check('SRC-update-bound-no-switch the official index\'s newer version of a source\'s plugin is never offered (no row, no Update, nothing fetched)',
    rowOf(w, N) === undefined && w.updates.updateOf(N) === null && 'error' in n && n.error === 'not_found' && w.reg.manifestOf(N)?.version === '1.0.0'
    && w.records.boundSource(N) === w.src!.id && !w.downloads.some(d => d.includes(N)), J({ row: rowOf(w, N), n, dl: w.downloads }));
  const staged = rowOf(w, C)?.phase === 'staged' && rowOf(w, C)?.to === '1.2.0' && w.reg.manifestOf(C)?.version === '1.0.0';
  const w2 = world(u, idx, { priv });
  await boot(w2);
  const rc = w2.records.get(C);
  check('SRC-update-bound-no-switch a staged update of a source\'s plugin applied at the next start keeps the binding',
    staged && w2.reg.manifestOf(C)?.version === '1.2.0' && rc?.version === '1.2.0' && boundPart(rc) === before.C && rc.firstParty === false,
    J({ staged, row: rowOf(w, C), v: w2.reg.manifestOf(C)?.version, rc }));
  // The source's gate closed (an index past its expiry): no update of its plugins comes from anywhere, the official index's included.
  priv.publish({ plugins: [plist(priv, [man(A, '1.3.0', quiet)])], expiresIn: 1000 });
  idx.publish({ plugins: [plist(idx, [man(A, '1.4.0', quiet)])] });
  clock += 5000;
  await w2.client.checkNow();
  await w2.ms!.checkNow(w2.src!.id);
  await settle(w2);
  const dl = w2.downloads.length;
  const ua = await w2.updates.update(A);
  check('SRC-update-bound-no-switch the source\'s gate closed: its plugin is not updated, from it or from the official index (not_allowed)',
    w2.ms!.client(w2.src!.id)?.installGate().ok === false && w2.reg.manifestOf(A)?.version === '1.2.0' && 'error' in ua && ua.error === 'not_allowed' && w2.downloads.length === dl && dl === 0,
    J({ gate: w2.ms!.client(w2.src!.id)?.installGate(), v: w2.reg.manifestOf(A)?.version, ua, dl: w2.downloads }));
}

// ---- SRC-update-removed-source: a removed source's plugin gets no update from anywhere; re-added, from it again --

async function srcUpdateRemovedSource(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const A = 'dev.example.bound';
  const quiet = { activationEvents: [] };
  installPrivate(w, man(A, '1.0.0', quiet));
  const sp = new SourcePlugins({ store: w.sourceStore!, records: w.records, sources: w.ms!, adopt: (f, t, ids) => w.revs.adopt(f, t, ids), apply: () => w.revs.apply() });
  await boot(w);
  const old = w.src!.id;
  sp.remove(old);
  // Both indexes now offer a newer A: the official one 1.4.0, the source (no longer in the list) 1.2.0.
  idx.publish({ plugins: [plist(idx, [man(A, '1.4.0', quiet)])] });
  priv.publish({ plugins: [plist(priv, [man(A, '1.2.0', quiet)])] });
  await w.client.checkNow();
  await w.ms!.checkNow();
  await settle(w);
  const ua = await w.updates.update(A);
  check('SRC-update-removed-source a plugin of a removed source is updated from nowhere (no row, no Update, nothing fetched); its binding stays',
    rowOf(w, A) === undefined && w.updates.updateOf(A) === null && 'error' in ua && w.reg.manifestOf(A)?.version === '1.0.0' && w.downloads.length === 0
    && w.records.boundSource(A) === old && w.ms!.client(old) === undefined, J({ row: rowOf(w, A), ua, dl: w.downloads }));
  // Added again (same URL, same key): bound to the new source, it updates from it (never from the official index).
  const back = sp.add({ name: 'Brask Logistics', indexUrl: priv.url, keys: [priv.signer.line!] });
  await w.ms!.checkNow(back.source.id);
  await settle(w);
  const ra = w.records.get(A);
  check('SRC-update-readd-source re-added, the plugin is bound to the new source and updates from it only',
    J(back.restored) === J([A]) && w.reg.manifestOf(A)?.version === '1.2.0' && ra?.version === '1.2.0' && ra.source === back.source.id && ra.firstParty === false
    && J(w.downloads) === J([`${BRASK}archives/${A}-1.2.0.zip`]), J({ back, v: w.reg.manifestOf(A)?.version, ra, dl: w.downloads }));
}

// ---- SRC-prompt-index: every prompt names the index the host resolved; a private plugin is never named as the official index ----

async function srcPromptIndex(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const A = 'dev.example.privask', O = 'dev.example.offask', V = 'dev.example.privver', B = 'dev.example.privupd', C = 'dev.example.privgone';
  const quiet = { activationEvents: [] };
  installPrivate(w, man(A, '1.0.0', { permissions: NOTE }));
  installMarket(w, man(O, '1.0.0', { permissions: NOTE }));
  installPrivate(w, man(V, '1.0.0', { permissions: NOTE }));
  installPrivate(w, man(B, '1.0.0', { permissions: NOTE, ...quiet }));
  installPrivate(w, man(C, '1.0.0', { permissions: NOTE, ...quiet }));
  const M = 'dev.example.copied';
  writePlugin(w.installed, man(M, '1.0.0', { ...quiet })); // a manual copy: no install record
  await boot(w);
  const PRIV = J({ kind: 'private', name: 'Brask Logistics' }), OFFICIAL = J({ kind: 'official' });
  const lastAsk = (asks: Ask[], id: string): Ask | undefined => asks.filter(a => a.plugin.id === id).pop();
  const viewOf = (a: Ask | undefined) => (a ? buildPromptView(a, { id: 'p1', colorClass: 'c-1', viewShown: false, lines: () => [] }) : undefined);
  const a0 = lastAsk(w.asks, A), o0 = lastAsk(w.asks, O), va = viewOf(a0), vo = viewOf(o0);
  check('SRC-prompt-index-no-grant the registry\'s first ask of a private plugin names its source by name (the not-reviewed kind); an official plugin\'s names the official index',
    J(a0?.sourceIndex) === PRIV && J(o0?.sourceIndex) === OFFICIAL && va?.sourceKind === 'private' && va.sourceName === 'Brask Logistics' && vo?.sourceKind === 'official' && vo.sourceName === 'EVE-Cyno Marketplace',
    J({ a: a0?.sourceIndex, o: o0?.sourceIndex, va: [va?.sourceKind, va?.sourceName], vo: [vo?.sourceKind, vo?.sourceName] }));
  w.grants.revoke(A);
  const before = w.asks.filter(a => a.plugin.id === A).length;
  await w.reg.reconsider(A);
  const a1 = lastAsk(w.asks, A);
  check('SRC-prompt-index-reconsider the registry\'s reconsider ask of a private plugin names its source, never the official index',
    w.asks.filter(a => a.plugin.id === A).length === before + 1 && J(a1?.sourceIndex) === PRIV && viewOf(a1)?.sourceKind === 'private', J({ before, a1: a1?.sourceIndex }));
  // The registry's sourceOf (every Settings > Plugins row reads it through rowSourceOf) gives the kind only; it never asks
  // sourceIndexOf, which reads the install record and the source store
  w.indexOfCalls.length = 0;
  const kinds = [w.reg.sourceOf(A), w.reg.sourceOf(O), w.reg.sourceOf(M)];
  const realKind = w.rules.sourceOf;
  w.rules.sourceOf = () => { throw new Error('held'); };
  const thrown = w.reg.sourceOf(O); // a lookup that throws: manual, never "signed" by mistake
  w.rules.sourceOf = realKind;
  check('SRC-prompt-index-sourceof-only the registry\'s sourceOf answers the kind (market, manual; a throw is manual) without asking the index of a plugin',
    J(kinds) === J(['market', 'market', 'manual']) && thrown === 'manual' && w.indexOfCalls.length === 0, J({ kinds, thrown, calls: w.indexOfCalls }));
  // A version change under a previous grant (the folder and its record at 1.1.0, a wider request): the next start's ask names the source too.
  writePlugin(w.installed, man(V, '1.1.0', { permissions: NET }));
  const idn = dirIdentity(path.join(w.installed, V));
  const recV = w.records.get(V);
  if (idn && recV) w.records.set(V, { ...recV, version: '1.1.0', dev: idn.dev, ino: idn.ino });
  const w2 = world(u, idx, { priv });
  await boot(w2);
  const v2 = lastAsk(w2.asks, V);
  check('SRC-prompt-index-version-change a start of a private plugin at a new version under its previous grant names its source',
    v2?.previous?.version === '1.0.0' && J(v2.sourceIndex) === PRIV && viewOf(v2)?.sourceKind === 'private' && viewOf(v2)?.sourceName === 'Brask Logistics', J({ prev: v2?.previous?.version, index: v2?.sourceIndex }));
  // The updater's review prompt names the source; a source whose name cannot be read when the prompt would open ends the update (not_found), nothing asked.
  priv.publish({ plugins: [plist(priv, [man(B, '1.1.0', { permissions: NET, ...quiet })]), plist(priv, [man(C, '1.1.0', { permissions: NET, ...quiet })])] });
  await w2.ms!.checkNow(w2.src!.id);
  await settle(w2);
  w2.asks.length = 0;
  const ub = await w2.updates.update(B);
  const bAsk = lastAsk(w2.asks, B);
  check('SRC-prompt-index-update the review prompt of a private plugin\'s update names its source', updated(ub, '1.1.0') && J(bAsk?.sourceIndex) === PRIV && viewOf(bAsk)?.sourceKind === 'private', J({ ub, index: bAsk?.sourceIndex }));
  const msx = w2.ms! as unknown as { source: (sid: string) => PrivateSource | undefined };
  const real = msx.source;
  const hold = deferred<void>();
  w2.holdDownload = hold.p;
  const pending = w2.updates.update(C); // staged from the source (its download held), then the review
  const started = await waitFor(() => w2.downloads.some(d => d.includes(C)), 5_000);
  msx.source = () => undefined; // the source left between the download and the prompt: its name cannot be read
  w2.holdDownload = null;
  hold.resolve();
  const uc = await pending;
  msx.source = real;
  check('SRC-prompt-index-update-unnamed a private plugin\'s update whose source has no name now asks nothing and ends not_found; the old version stays',
    started && 'error' in uc && uc.error === 'not_found' && !w2.asks.some(a => a.plugin.id === C) && w2.reg.manifestOf(C)?.version === '1.0.0', J({ started, uc, asks: w2.asks.map(a => a.plugin.id) }));
}

// ---- SRC-archive-fresh: a private source's archive is asked for only right after its head verified ----------
// A source chooses its archive names (free text) and may sign a head per request, so a name can be unique to one install. Asked for from a
// later address (a start, a check whose head fails, the user's install or Update from the cached catalog), it ties that address to the install.

/** A plugin listing of the one manifest whose archive is `archives/<name>` under the index's prefix: never served (a 404), or `served` there. */
function plistAt(idx: FakeIndex, m: Obj, name: string, served = false): Obj {
  const l = plist(idx, [m]) as { versions: { archive: { url: string } }[] };
  const old = l.versions[0].archive.url, buf = idx.archives.get(old);
  idx.archives.delete(old);
  l.versions[0].archive.url = `${idx.prefix}archives/${name}`;
  if (served && buf) idx.archives.set(l.versions[0].archive.url, buf);
  return l as unknown as Obj;
}
const archivesIn = (urls: string[]): string[] => urls.filter(x => x.includes('/archives/'));

async function srcArchiveFresh(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const A = 'dev.example.fresh', X = 'dev.example.notyet';
  const quiet = { activationEvents: [] };
  const uniq = crypto.randomBytes(8).toString('hex');
  const urlA = `${BRASK}archives/a-${uniq}.zip`, urlX = `${BRASK}archives/x-${uniq}.zip`, urlB = `${BRASK}archives/b-${uniq}.zip`;
  // A first run caches catalog A (A 2.0.0 at a-<uniq>.zip, X at x-<uniq>.zip, both 404) while nothing of A is installed, so nothing is fetched.
  const w0 = world(u, idx, { priv });
  await boot(w0);
  priv.publish({ plugins: [plistAt(priv, man(A, '2.0.0', quiet), `a-${uniq}.zip`), plistAt(priv, man(X, '1.0.0', quiet), `x-${uniq}.zip`)] });
  await w0.ms!.checkNow(w0.src!.id);
  await settle(w0);
  installPrivate(w0, man(A, '1.0.0', quiet));
  const cached = w0.ms!.client(w0.src!.id)?.catalog()?.plugins.length === 2 && w0.downloads.length === 0;
  w0.ms!.stop();
  // Case 1: the head answers 503 from now on. A start (load, startAll, settled) and two checks: the cached catalog's archive is never asked for.
  priv.down = true;
  const w = world(u, idx, { priv });
  await boot(w);
  w.ms!.start(); // main.ts: after startAll, every source's first check
  await settle(w);
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const c1 = w.ms!.client(w.src!.id)!, st1 = c1.state();
  check('SRC-archive-fresh-start a source whose head fails: a start and two checks ask for no archive of its cached catalog (the gate stays open, A has 2.0.0 on offer)',
    cached && st1.phase === 'error' && c1.installGate().ok && w.updates.updateOf(A)?.version === '2.0.0' && w.downloads.length === 0 && archivesIn(priv.asked).length === 0
    && w.reg.manifestOf(A)?.version === '1.0.0', J({ cached, st1: st1.phase, gate: c1.installGate(), dl: w.downloads }));
  // Case 4 (with catalog A held): the user's install and Update check the source first; its head fails, so both end offline with no archive request.
  const gets0 = priv.gets;
  const ui = await w.installer.install(X, w.src!.id);
  const uu = await w.updates.update(A);
  check('SRC-archive-fresh-user the user\'s install and Update from a source whose head fails check it first and end offline: no archive request',
    ui.phase === 'failed' && ui.error === 'offline' && 'error' in uu && uu.error === 'offline' && w.downloads.length === 0 && priv.gets === gets0 + 2
    && w.records.get(X) === undefined && w.reg.manifestOf(A)?.version === '1.0.0', J({ ui, uu, dl: w.downloads, heads: priv.gets - gets0 }));
  // Case 2: the head serves catalog B (A 2.0.0 at b-<uniq>.zip, 404): exactly one archive request, for B's, after that head; A's never.
  priv.down = false;
  priv.publish({ plugins: [plistAt(priv, man(A, '2.0.0', quiet), `b-${uniq}.zip`)] });
  const mark2 = priv.asked.length;
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const seen2 = priv.asked.slice(mark2);
  check('SRC-archive-fresh-verified the check that verified catalog B asks for B\'s archive once, after its head; catalog A\'s archive is never asked for',
    w.ms!.client(w.src!.id)!.state().phase === 'ok' && seen2[0] === priv.url && J(archivesIn(seen2)) === J([urlB]) && seen2[seen2.length - 1] === urlB
    && J(w.downloads) === J([urlB]) && !w.downloads.includes(urlA) && !w.downloads.includes(urlX) && rowOf(w, A)?.error === 'unavailable',
    J({ seen2, dl: w.downloads, row: rowOf(w, A) }));
  // An `ok` held is no verified check: a look of another kind while it is held (the official index's check, whose look clears the failed
  // tracks, so A's 2.0.0 could be tried again) asks for no archive of the source.
  idx.publish({ plugins: [] });
  const markOk = priv.asked.length;
  await w.client.checkNow();
  await settle(w);
  check('SRC-archive-fresh-held-ok a look while the source\'s verified `ok` is held (the official index\'s check, which clears the failed tracks) asks for no archive of the source',
    w.client.state().phase === 'ok' && w.ms!.client(w.src!.id)!.state().phase === 'ok' && priv.asked.length === markOk && J(w.downloads) === J([urlB])
    && rowOf(w, A)?.to === '2.0.0' && rowOf(w, A)?.error === undefined, J({ asked: priv.asked.slice(markOk), dl: w.downloads, row: rowOf(w, A) }));
  // "Check for updates" off: the user's Update cannot check the source, so it ends offline with no archive request (the `ok` held is not enough).
  w.checkOn = false;
  const askedOff = priv.asked.length;
  const uoff = await w.updates.update(A);
  w.checkOn = true;
  check('SRC-archive-fresh-checks-off with "Check for updates" off the user\'s Update of a source\'s plugin ends offline with no request, though its last check verified',
    w.ms!.client(w.src!.id)!.state().phase === 'ok' && 'error' in uoff && uoff.error === 'offline' && priv.asked.length === askedOff && J(w.downloads) === J([urlB]),
    J({ uoff, asked: priv.asked.slice(askedOff), dl: w.downloads }));
  // Case 3: the head fails from now on. "Check for updates" off re-tells the `ok` held (no check verified a head), and on again starts a check
  // that fails; with both in one turn (main.ts: wireUpdateCheck) no archive is asked for.
  priv.down = true;
  const mark3 = priv.asked.length;
  w.checkOn = false; w.ms!.checkChanged(); w.updates.checkChanged();
  w.checkOn = true; w.ms!.checkChanged(); w.updates.checkChanged();
  await settle(w);
  check('SRC-archive-fresh-switch "Check for updates" off and on again in one turn: the `ok` it re-tells is no verified head, so no archive request; the check it starts fails',
    w.ms!.client(w.src!.id)!.state().phase === 'error' && priv.asked.slice(mark3).includes(priv.url) && archivesIn(priv.asked.slice(mark3)).length === 0
    && J(w.downloads) === J([urlB]), J({ seen: priv.asked.slice(mark3), dl: w.downloads }));
  // The next check's head fails too: no archive request, by itself or by the user's Update.
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const uu3 = await w.updates.update(A);
  await settle(w);
  check('SRC-archive-fresh-after the next check\'s head fails: no archive request, by itself or by the user\'s Update (offline)',
    archivesIn(priv.asked.slice(mark3)).length === 0 && 'error' in uu3 && uu3.error === 'offline' && J(w.downloads) === J([urlB]),
    J({ seen3: priv.asked.slice(mark3), uu3, dl: w.downloads }));
}

async function srcArchiveFreshStaged(): Promise<void> {
  // Applying a staged copy asks nothing of the source, so the user's Update of one never checks the source first: it applies with "Check for
  // updates" off (applyStaged keeps the copy and the row waits for Update) and while the source's head fails.
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const C1 = 'dev.example.stagedoff', C2 = 'dev.example.stageddown';
  const w0 = world(u, idx, { priv });
  installPrivate(w0, man(C1, '1.0.0')); // both run: their updates are staged and wait for a stop
  installPrivate(w0, man(C2, '1.0.0'));
  await boot(w0);
  priv.publish({ plugins: [plist(priv, [man(C1, '1.1.0')]), plist(priv, [man(C2, '1.1.0')])] });
  await w0.ms!.checkNow(w0.src!.id);
  await settle(w0);
  const staged = [C1, C2].every(id => rowOf(w0, id)?.phase === 'staged' && w0.reg.manifestOf(id)?.version === '1.0.0') && w0.downloads.length === 2;
  w0.ms!.stop();
  // The next start with "Check for updates" off: both copies are kept and wait for Update.
  const w = world(u, idx, { priv });
  w.checkOn = false;
  await boot(w);
  const mark1 = priv.asked.length;
  const r1 = await w.updates.update(C1);
  await settle(w);
  check('SRC-archive-fresh-staged-off with "Check for updates" off the user\'s Update applies the staged copy of a source\'s plugin, with no request to the source',
    staged && rowOf(w, C2)?.phase === 'available' && updated(r1, '1.1.0') && w.reg.manifestOf(C1)?.version === '1.1.0' && priv.asked.length === mark1 && w.downloads.length === 0,
    J({ staged, r1, row2: rowOf(w, C2), asked: priv.asked.slice(mark1), dl: w.downloads }));
  // The switch on again, the source's head failing: the user's Update applies the other staged copy, again with no request.
  priv.down = true;
  w.checkOn = true; w.ms!.checkChanged(); w.updates.checkChanged();
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const mark2 = priv.asked.length;
  const r2 = await w.updates.update(C2);
  await settle(w);
  check('SRC-archive-fresh-staged-down while the source\'s head fails the user\'s Update applies the staged copy of its plugin, with no request to the source',
    w.ms!.client(w.src!.id)!.state().phase === 'error' && updated(r2, '1.1.0') && w.reg.manifestOf(C2)?.version === '1.1.0' && priv.asked.length === mark2 && w.downloads.length === 0,
    J({ st: w.ms!.client(w.src!.id)!.state().phase, r2, asked: priv.asked.slice(mark2), dl: w.downloads }));
}

async function srcArchiveFreshInstall(): Promise<void> {
  // The user's install takes the listing and version from the catalog its own check verified, never from the catalog held before it.
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const X = 'dev.example.newcat';
  const quiet = { activationEvents: [] };
  const uniq = crypto.randomBytes(8).toString('hex');
  const urlX = `${BRASK}archives/x-${uniq}.zip`, urlX2 = `${BRASK}archives/x2-${uniq}.zip`;
  const w = world(u, idx, { priv });
  await boot(w);
  priv.publish({ plugins: [plistAt(priv, man(X, '1.0.0', quiet), `x-${uniq}.zip`)] }); // catalog A: X 1.0.0 at x-<uniq>.zip
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const heldA = w.ms!.client(w.src!.id)?.catalog()?.plugins.find(l => l.id === X)?.versions[0]?.archive.url === urlX && w.downloads.length === 0;
  priv.publish({ plugins: [plistAt(priv, man(X, '1.1.0', quiet), `x2-${uniq}.zip`, true)] }); // the head now names catalog B: X 1.1.0 at x2-<uniq>.zip
  const mark = priv.asked.length;
  const r = await w.installer.install(X, w.src!.id);
  await settle(w);
  const seen = priv.asked.slice(mark);
  check('SRC-archive-fresh-install-catalog the user\'s install asks for the archive of the catalog its own check verified (B), after its head; never the one held before (A)',
    heldA && r.phase === 'installed' && seen[0] === priv.url && J(archivesIn(seen)) === J([urlX2]) && !seen.includes(urlX) && w.records.get(X)?.version === '1.1.0'
    && J(w.downloads) === J([urlX2]), J({ heldA, r, seen, dl: w.downloads }));
}

async function srcArchiveFreshWindow(): Promise<void> {
  // The look a verified check starts asks for the archive by itself only within 60 s of that
  // check's head (its checkedAt), while the source's client still holds that `ok`. Time can pass between the head and the request (the machine
  // suspended right after the check and woke on another network): a listener on the source's `ok` moves the fake clock on before the look runs.
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const A = 'dev.example.window';
  const quiet = { activationEvents: [] };
  const uniq = crypto.randomBytes(8).toString('hex');
  const urlA = `${BRASK}archives/w-${uniq}.zip`;
  const w = world(newProfile(), idx, { priv });
  installPrivate(w, man(A, '1.0.0', quiet));
  await boot(w);
  let stall = 0;
  const off = w.ms!.onChange((sid, s) => { if (sid === w.src!.id && s.phase === 'ok') clock += stall; });
  // 61 s pass between the verified head and the look: no archive request; the row stays on offer with no error, for the next verified check.
  stall = 61_000;
  priv.publish({ plugins: [plistAt(priv, man(A, '2.0.0', quiet), `w-${uniq}.zip`, true)] });
  const mark1 = priv.asked.length;
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const seen1 = priv.asked.slice(mark1), row1 = rowOf(w, A);
  check('SRC-archive-fresh-window-late a look that runs 61 s after the head its check verified asks for no archive; the update stays on offer for the next check',
    w.ms!.client(w.src!.id)!.state().phase === 'ok' && seen1[0] === priv.url && archivesIn(seen1).length === 0 && w.downloads.length === 0
    && row1?.to === '2.0.0' && row1.phase === 'available' && row1.error === undefined && w.reg.manifestOf(A)?.version === '1.0.0'
    && logLines.includes(`MARKET update_wait_check ${A}`), J({ seen1, dl: w.downloads, row1 }));
  // The clock goes back a second between the head and the look: the check's age is not known to be inside the window, so nothing is asked for.
  stall = -1000;
  const markBack = priv.asked.length;
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const seenBack = priv.asked.slice(markBack);
  check('SRC-archive-fresh-window-clock-back a look whose clock went back since the head its check verified asks for no archive',
    seenBack[0] === priv.url && archivesIn(seenBack).length === 0 && w.downloads.length === 0 && w.reg.manifestOf(A)?.version === '1.0.0', J({ seenBack, dl: w.downloads }));
  // The next check verifies a head again and its look runs 60 s after it (the window's edge): the archive is asked for once, after that head.
  stall = 60_000;
  const mark2 = priv.asked.length;
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const seen2 = priv.asked.slice(mark2);
  check('SRC-archive-fresh-window-edge the next verified check\'s look, 60 s after its head, asks for the archive once and the update applies',
    seen2[0] === priv.url && J(archivesIn(seen2)) === J([urlA]) && J(w.downloads) === J([urlA]) && w.reg.manifestOf(A)?.version === '2.0.0',
    J({ seen2, dl: w.downloads, v: w.reg.manifestOf(A)?.version }));
  off();
}

async function srcArchiveFreshPrompt(): Promise<void> {
  // The user's Review prompt of A 2.0.0 is open while a check verifies a head offering A 3.0.0 (a plain
  // update); then the head fails and the user answers 10 minutes later, maybe on another network. 3.0.0's archive is never asked for.
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const A = 'dev.example.heldprompt';
  const uniq = crypto.randomBytes(8).toString('hex');
  const url2 = `${BRASK}archives/r2-${uniq}.zip`, url3 = `${BRASK}archives/r3-${uniq}.zip`;
  const w = world(newProfile(), idx, { priv });
  installPrivate(w, man(A, '1.0.0'));
  await boot(w);
  priv.publish({ plugins: [plistAt(priv, man(A, '2.0.0', { permissions: NET }), `r2-${uniq}.zip`, true)] });
  await w.ms!.checkNow(w.src!.id);
  await settle(w);
  const review = rowOf(w, A)?.review === true && w.downloads.length === 0;
  const answer = deferred<Answer>();
  w.answer = () => answer.p;
  const asks0 = w.asks.length;
  const pending = w.updates.update(A); // checks the source, stages 2.0.0, opens the prompt
  const opened = await waitFor(() => w.asks.length > asks0, 5000);
  priv.publish({ plugins: [plistAt(priv, man(A, '3.0.0'), `r3-${uniq}.zip`, true)] });
  const mark = priv.asked.length;
  await w.ms!.checkNow(w.src!.id);
  await ticks(50);
  const verified3 = w.ms!.client(w.src!.id)!.state().phase === 'ok' && w.updates.updateOf(A)?.version === '3.0.0';
  priv.down = true;
  await w.ms!.checkNow(w.src!.id);
  await ticks(20);
  clock += 10 * 60_000;
  answer.resolve({ decision: 'deny' });
  const r = await pending;
  await settle(w);
  const seen = priv.asked.slice(mark);
  check('SRC-archive-fresh-prompt a head verified while the Review prompt is open, then failing, and the answer 10 min later: no archive of the newer version is asked for',
    review && opened && verified3 && w.ms!.client(w.src!.id)!.state().phase === 'error' && !seen.includes(url3) && J(w.downloads) === J([url2])
    && w.reg.manifestOf(A)?.version === '1.0.0', J({ review, opened, verified3, r, seen, dl: w.downloads }));
}

async function puOfficialCachedArchive(): Promise<void> {
  // The official index keeps its behaviour: at a start an update comes from its cached verified catalog while its head fails (503).
  const idx = new FakeIndex();
  const u = newProfile();
  const O = 'dev.example.offcache';
  const quiet = { activationEvents: [] };
  const w0 = world(u, idx);
  await boot(w0);
  idx.publish({ plugins: [plist(idx, [man(O, '1.1.0', quiet)])] });
  await w0.client.checkNow();
  await settle(w0);
  installMarket(w0, man(O, '1.0.0', quiet));
  const quietBefore = w0.downloads.length === 0;
  idx.down = true;
  const gets0 = idx.gets;
  const w = world(u, idx);
  await boot(w);
  w.client.start(); // main.ts: market.start() after startAll
  await settle(w);
  check('PU-official-cached-archive the official index\'s update is fetched from its cached verified catalog at a start while its head fails (unchanged)',
    quietBefore && idx.gets === gets0 + 1 && w.client.state().phase === 'error' && J(w.downloads) === J([`${P}archives/${O}-1.1.0.zip`]) && w.reg.manifestOf(O)?.version === '1.1.0',
    J({ quietBefore, gets: idx.gets - gets0, st: w.client.state().phase, dl: w.downloads, v: w.reg.manifestOf(O)?.version }));
}

// ---- PU-catalog-only: an update comes only from the verified catalog -------------------------------------------------------------

async function puCatalogOnly(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.cat';
  installMarket(w, man(id, '1.0.0'));
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.0.0')])] });
  const forged: ListingVersion = { version: '9.0.0', released: '2026-10-20', changes: '', archive: { url: 'https://evil.example/x.zip', sha256: 'ab'.repeat(32), size: 10 }, engines: '^1.0', permissions: {} };
  const s = await w.installer.stage(id, forged);
  check('PU-catalog-only stage() refuses a version that is not the verified catalog\'s (another URL), with no request', 'phase' in s && s.phase === 'failed' && s.error === 'not_found'
    && w.downloads.length === 0, J({ s: 'phase' in s ? s : 'staged', dl: w.downloads }));
}

// ---- HomeItem.update, PluginRow.update and PluginRow.revoked ---------------------------------------------------------------------

async function puRows(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const a = 'dev.example.ra', b = 'dev.example.rb', c = 'dev.example.rc';
  installMarket(w, man(a, '1.0.0', { permissions: NOTE }));
  installMarket(w, man(b, '1.0.0'));
  installMarket(w, man(c, '1.0.0'));
  w.updates.setAuto(false);
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(a, '1.2.0', { permissions: NET })]), plist(idx, [man(b, '1.1.0')]), plist(idx, [man(c, '1.2.1'), man(c, '1.0.0')])], revoked: [rev(c, ['1.0.0'])] });
  // The private source of a plugin reaches the home item and the Plugins row (and a throwing lookup shows none)
  const srcOf = (id: string) => { if (id === c) throw new Error('x'); return id === a ? { id: '00000000000000a1', name: 'Brask Logistics' } : id === b ? { off: 'removed' as const, address: 'x.example/a' } : undefined; };
  const home = new HomeModel({
    registry: w.reg, host: { onView: () => {}, grants: w.grants, services: w.services } as never, tiles: w.contributions.tiles, prefs: w.prefs, contributions: w.contributions,
    popped: () => false, consentPending: () => false, updateOf: id => w.updates.updateOf(id), sourceOf: srcOf,
  });
  const rows = pluginRows({
    registry: w.reg, order: { ids: () => home.items().map(i => i.id), onChange: () => {} }, prefs: w.prefs, grants: w.grants, stateOf: id => home.stateOf(id), popped: () => false,
    colorClass: () => 'c-intel', removable: dir => isRemovable(dir, w.installed), uninstaller: { run: async () => { throw new Error('no'); }, has: () => false, tombstones: () => [], onChange: () => {} },
    onDropped: () => {}, settings: { preview: () => false, schema: () => undefined, get: () => ({}), ready: async () => {}, set: async () => ({ errors: {} }) }, updateOf: id => w.updates.updateOf(id), sourceOf: srcOf,
  });
  const item = (id: string) => home.items().find(i => i.id === id);
  const row = (id: string) => rows.find(r => r.id === id);
  check('PU-home HomeItem.update names the version on offer and whether it needs review', J(item(a)?.update) === J({ version: '1.2.0', review: true })
    && J(item(b)?.update) === J({ version: '1.1.0', review: false }) && J(item(c)?.update) === J({ version: '1.2.1', review: false }), J(home.items().map(i => [i.id, i.update])));
  check('PU-rows PluginRow.update and PluginRow.revoked (a revoked plugin keeps its "Update to")', J(row(a)?.update) === J({ version: '1.2.0', review: true }) && row(a)?.revoked !== true
    && row(c)?.revoked === true && J(row(c)?.update) === J({ version: '1.2.1', review: false }), J(rows.map(r => [r.id, r.update, r.revoked])));
  check('PU-source HomeItem.source and PluginRow.source carry the private source, or its off state; a plugin with none (or a lookup that throws) has no key',
    J(item(a)?.source) === J({ id: '00000000000000a1', name: 'Brask Logistics' }) && J(row(a)?.source) === J({ id: '00000000000000a1', name: 'Brask Logistics' })
    && J(item(b)?.source) === J({ off: 'removed', address: 'x.example/a' }) && J(row(b)?.source) === J({ off: 'removed', address: 'x.example/a' })
    && item(c) !== undefined && !('source' in item(c)!) && row(c) !== undefined && !('source' in row(c)!), J(rows.map(r => [r.id, r.source])));
}

// ---- HU-update-gesture ------------------------------------------------------------------------------------------------------------

async function huUpdates(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.hu';
  installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
  w.updates.setAuto(false);
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  const handlers = new Map<string, (e: IpcEvt, ...a: unknown[]) => unknown>();
  const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } });
  const events: { ev: string; wc: number }[] = [];
  const wc = (n: number) => ({ id: n, send: (_c: string, ev: string) => { events.push({ ev, wc: n }); } });
  srv.attach(wc(1), 'main');
  srv.attach(wc(2), 'popout:a' as WindowId);
  const call = (n: number, m: string, p: unknown, gesture: boolean) => handlers.get('host:call')!({ sender: { id: n }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p, gesture) as Promise<HostReply>;
  const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
  const stop = registerMarketUpdates(srv, { updates: w.updates });
  const pop = await Promise.all([call(2, 'market.updates', {}, true), call(2, 'market.update', { id }, true), call(2, 'market.setAutoPlugins', { on: true }, true)]);
  const noGesture = await call(1, 'market.update', { id }, false);
  const bad = await Promise.all([call(1, 'market.setAutoPlugins', { on: 'x' }, true), call(1, 'market.update', { id: 7 }, true), call(1, 'market.update', { id, force: 'yes' }, true),
    call(1, 'market.update', { id, url: 'https://evil.example/x.zip' }, true), call(1, 'market.setAutoPlugins', {}, true)]);
  check('HU-update-gesture from a pop-out every call is not_permitted; market.update without a gesture is not_permitted; nothing requested',
    pop.every(r => code(r) === 'not_permitted') && code(noGesture) === 'not_permitted' && w.downloads.length === 0 && w.reg.manifestOf(id)?.version === '1.0.0', J([...pop, noGesture].map(code)));
  check('HU-update-gesture setAutoPlugins {on: \'x\'} and other malformed parameters are bad_params', bad.every(r => code(r) === 'bad_params'), J(bad.map(code)));
  const view = await call(1, 'market.updates', {}, false);
  const v = view.ok ? (view.result as { rows: { id: string; to: string }[]; index: Obj }) : null;
  check('HU-updates the view from the main window: the row, the index state without the catalog hash or size', v?.rows[0]?.to === '1.1.0' && v.index.held !== null
    && !J(v).includes('catalogSha256') && !J(v).includes('catalogSize'), J(view));
  events.length = 0;
  const up = await call(1, 'market.update', { id }, true);
  await settle(w);
  check('HU-update with a gesture from the main window it applies; market.updates.changed goes to the main window only', up.ok && (up.result as { phase: string }).phase === 'updated'
    && w.reg.manifestOf(id)?.version === '1.1.0' && events.some(e => e.ev === 'market.updates.changed') && events.every(e => e.ev !== 'market.updates.changed' || e.wc === 1), J({ up, events }));
  const sa = await call(1, 'market.setAutoPlugins', { on: false }, false);
  const on0 = await call(1, 'market.setAutoPlugins', { on: true }, false);
  const auto0 = w.updates.auto();
  const on1 = await call(1, 'market.setAutoPlugins', { on: true }, true);
  check('HU-set-auto-plugins off needs no gesture; on needs one (it starts downloads, R34): without it not_permitted and still off',
    sa.ok && code(on0) === 'not_permitted' && auto0 === false && on1.ok && w.updates.auto() === true, J({ sa: code(sa), on0: code(on0), auto0, on1: code(on1) }));
  stop();
}

// ---- reviewNeeded -----------------------------------------------------------------------------------------------------------------

async function puReviewNeeded(): Promise<void> {
  const u = newProfile();
  const g = new GrantStore(path.join(u, 'grants.json'));
  g.load();
  const m = (v: string, over: Obj = {}) => parseManifest(man('dev.example.rn', v, over));
  const none = emptyGranted();
  check('PU-review-needed no record: a manifest that asks for something needs review; one that asks for nothing does not',
    reviewNeeded(g, m('1.0.0', { permissions: NOTE }), {}) === true && reviewNeeded(g, m('1.0.0'), {}) === false);
  g.set({ pluginId: 'dev.example.rn', version: '1.0.0', granted: { ...none, flags: { ...none.flags, notifications: true } }, decidedAt: '2026-10-01T00:00:00.000Z', provides: false });
  check('PU-review-needed the same permissions: no review; one more host: review', reviewNeeded(g, m('1.1.0', { permissions: NOTE }), {}) === false
    && reviewNeeded(g, m('1.1.0', { permissions: NET }), {}) === true);
  g.set({ pluginId: 'dev.example.rn', version: '1.0.0', granted: { ...none, flags: { ...none.flags, overlays: true } }, decidedAt: '2026-10-01T00:00:00.000Z', provides: false });
  check('PU-review-needed an empty delta that turns on the A5 reset (it now provides a service) needs review',
    reviewNeeded(g, m('1.1.0', { permissions: { overlays: true } }), {}) === false && reviewNeeded(g, m('1.1.0', { permissions: { overlays: true }, contributes: SVC }), {}) === true);
  g.set({ pluginId: 'dev.example.rn', version: '1.0.0', granted: { ...none, flags: { ...none.flags, notifications: true } }, decidedAt: '2026-10-01T00:00:00.000Z', provides: false, revoked: ['network'] });
  check('PU-review-needed a kind the user revoked is not asked for again by an update (R17)', reviewNeeded(g, m('1.1.0', { permissions: NET }), {}) === false);
  // Background is part of what the user agreed to: a version that newly keeps running with no view asks, even with an empty delta.
  const rn = 'dev.example.rn';
  g.set({ pluginId: rn, version: '1.0.0', granted: { ...none, flags: { ...none.flags, notifications: true } }, decidedAt: '2026-10-01T00:00:00.000Z', provides: false, background: false });
  check('PU-review-needed an update that only adds background needs review; the same permissions without it do not',
    reviewNeeded(g, m('1.1.0', { permissions: NOTE, background: true }), {}) === true && reviewNeeded(g, m('1.1.0', { permissions: NOTE }), {}) === false);
  const seen: Ask[] = [];
  const asker = (d: 'allow' | 'deny'): PermissionPrompter => ({ ask: async q => { seen.push(q); return { decision: d }; } });
  const dn = await ensureGrant(g, asker('deny'), m('1.1.0', { permissions: NOTE, background: true }), {});
  const gd = g.get(rn);
  check('PU-background-asks ensureGrant (a manual copy changed in place) asks when only background is new; Deny keeps the old grant and nothing runs in the background',
    dn === null && seen.length === 1 && seen[0].background === true && seen[0].previous?.background === false && gd?.background === false && gd.deniedVersion === '1.1.0' && gd.version === '1.0.0',
    J({ n: seen.length, bg: seen[0]?.background, prev: seen[0]?.previous?.background, gd }));
  const g2 = new GrantStore(path.join(u, 'grants2.json'));
  g2.load();
  const fresh = await ensureGrant(g2, asker('allow'), m('1.0.0', { background: true }), {});
  const again = await ensureGrant(g2, asker('allow'), m('1.0.0', { background: true }), {});
  check('PU-background-asks a plugin that asks for nothing but background is asked at its first start; once allowed, its next start asks nothing',
    fresh !== null && again !== null && seen.length === 2 && seen[1].background === true && seen[1].previous === undefined && g2.get(rn)?.background === true,
    J({ n: seen.length, g: g2.get(rn) }));
}

// ---- A refusal at a start, background, identity, the switches at a start, crash repair, races, crashes --

const sha256Of = (w: World, id: string, v: string): string => w.client.catalog()!.plugins.find(l => l.id === id)!.versions.find(x => x.version === v)!.archive.sha256;
const refusedOf = (w: World): Obj => (rawState(w).refused ?? {}) as Obj;

async function puStartRefused(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const prov = 'dev.example.prov', id = 'dev.example.sref';
  writePlugin(w.bundled, man(prov, '1.0.0', { activationEvents: [], contributes: SVC })); // the bundled root is scanned first: its provider wins
  installMarket(w, man(id, '1.0.0'));
  await boot(w);
  const rec0 = w.records.get(id);
  const list = (): unknown[] => [plist(idx, [man(id, '1.1.0', { contributes: SVC })])];
  await serve(w, { plugins: list() }); // plain (it sees no names: no reset), staged while it runs
  const staged = Object.hasOwn(stagedOf(w), id);
  const w2 = world(u, idx);
  await boot(w2);
  const T = path.join(w2.installed, id);
  check('PU-start-refused a staged update whose new version the registry refuses at a start is rolled back: the old version registered and started, its folder and record as they were, no notice',
    staged && w2.reg.manifestOf(id)?.version === '1.0.0' && w2.reg.state(id) === 'running' && J(w2.starts.filter(s => s.startsWith(id))) === J([`${id}@1.0.0`]) && versionAt(T) === '1.0.0'
      && J(w2.records.get(id)) === J(rec0) && manualSource(w2, id, '1.0.0') === 'market' && J(stagedOf(w2)) === '{}' && J(stagingLeft(w2)) === '[]'
      && !fs.existsSync(path.join(w2.staging, 'swap.json')) && w2.notices.length === 0,
    J({ staged, v: w2.reg.manifestOf(id)?.version ?? null, st: w2.reg.state(id), starts: w2.starts, at: versionAt(T), rec: w2.records.get(id), staging: stagingLeft(w2), left: stagedOf(w2), notices: w2.notices }));
  const w3 = world(u, idx);
  await boot(w3);
  await serve(w3, { plugins: list() });
  check('PU-refused-remembered a version the registry refused is not downloaded or applied again (a later start, a later index); its row says failed',
    refusedOf(w3)[id] === '1.1.0' && w3.downloads.length === 0 && rowOf(w3, id)?.phase === 'failed' && (rowOf(w3, id)?.error as string | undefined) === 'refused' && w3.reg.manifestOf(id)?.version === '1.0.0'
      && J(stagedOf(w3)) === '{}', J({ refused: refusedOf(w3), dl: w3.downloads.length, row: rowOf(w3, id) }));
  await serve(w3, { plugins: [plist(idx, [man(id, '1.2.0'), man(id, '1.1.0', { contributes: SVC })])] });
  check('PU-refused-remembered a newer version clears the refusal and is staged', refusedOf(w3)[id] === undefined && w3.downloads.length === 1
    && (stagedOf(w3) as Record<string, { version?: string }>)[id]?.version === '1.2.0', J({ refused: refusedOf(w3), dl: w3.downloads.length, staged: stagedOf(w3) }));
}

async function puRefusedLive(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.rlive';
  installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
  await boot(w);
  w.refuse.add('1.1.0'); // the registry refuses that version's folder (its admit hook)
  const list = (): unknown[] => [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])];
  await serve(w, { plugins: list() }); // auto, stopped: staged and swapped at once; refused and rolled back
  const first = { dl: w.downloads.length, v: w.reg.manifestOf(id)?.version, at: versionAt(path.join(w.installed, id)) };
  await serve(w, { plugins: list() });
  await serve(w, { plugins: list() });
  check('PU-refused-live a version the registry refused while the app runs is remembered: no download at the next index changes, the row says failed, the old version stays',
    first.dl === 1 && first.v === '1.0.0' && first.at === '1.0.0' && w.downloads.length === 1 && rowOf(w, id)?.phase === 'failed' && (rowOf(w, id)?.error as string | undefined) === 'refused' && refusedOf(w)[id] === '1.1.0'
      && w.reg.manifestOf(id)?.version === '1.0.0' && J(stagingLeft(w)) === '[]', J({ first, dl: w.downloads.length, row: rowOf(w, id), refused: refusedOf(w) }));
  w.refuse.delete('1.1.0');
  const r = await w.updates.update(id); // the user's Update tries it again
  check('PU-refused-live the user\'s Update tries a refused version again; once it applies the refusal goes', updated(r, '1.1.0') && w.downloads.length === 2 && refusedOf(w)[id] === undefined,
    J({ r, refused: refusedOf(w) }));
}

async function puBackgroundReview(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.bgr';
  installMarket(w, man(id, '1.0.0', { activationEvents: [], permissions: NOTE }));
  await boot(w); // its grant asked and allowed at the start (no background)
  const g0 = w.grants.get(id);
  w.asks.length = 0;
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [], permissions: NOTE, background: true })])] }); // the same permissions, now in the background
  const r0 = rowOf(w, id);
  check('PU-background-review an update that only adds background (an empty delta) is not applied by itself: listed with review, no prompt, the grant unchanged',
    g0?.background === false && r0?.review === true && w.reg.manifestOf(id)?.version === '1.0.0' && versionAt(path.join(w.installed, id)) === '1.0.0' && w.asks.length === 0
      && J(w.grants.get(id)) === J(g0) && w.notices.length === 0, J({ g0, r0, v: w.reg.manifestOf(id)?.version, asks: w.asks.length, g: w.grants.get(id) }));
  const w2 = world(u, idx);
  await boot(w2);
  check('PU-background-review not applied at the next start either', w2.reg.manifestOf(id)?.version === '1.0.0' && w2.asks.length === 0 && rowOf(w2, id)?.review === true,
    J({ v: w2.reg.manifestOf(id)?.version, asks: w2.asks.length, row: rowOf(w2, id) }));
  const r = await w2.updates.update(id);
  const a = w2.asks[0];
  check('PU-background-review Review prompts with background new (the old version ran nothing in the background); Allow records it',
    updated(r, '1.1.0') && w2.asks.length === 1 && a.background === true && a.previous?.background === false && a.keep === '1.0.0' && w2.grants.get(id)?.background === true,
    J({ r, n: w2.asks.length, bg: a?.background, prev: a?.previous?.background, g: w2.grants.get(id) }));
}

async function puIdentity(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const a = 'dev.example.man', b = 'dev.example.auth', c = 'dev.example.ren', d = 'dev.example.look', e = 'dev.example.lkname', f = 'dev.example.authperm';
  const LOOK = 'Ex\u0430mple Author'; // a Cyrillic a: it prints as AUTHOR and folds to it (names.ts foldName)
  writePlugin(w.installed, man(a, '1.0.0', { activationEvents: [] })); // a manual copy: no install record
  for (const x of [b, c, d, e, f]) installMarket(w, man(x, '1.0.0', { activationEvents: [] }));
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(a, '1.1.0', { activationEvents: [] })]), plist(idx, [man(b, '1.1.0', { activationEvents: [], author: 'Other Author' })]),
    plist(idx, [man(c, '1.1.0', { activationEvents: [], name: 'Other Name' })]), plist(idx, [man(d, '1.1.0', { activationEvents: [], author: LOOK })]),
    plist(idx, [man(e, '1.1.0', { activationEvents: [], name: 'PLUGIN LKNAME' })]), plist(idx, [man(f, '1.1.0', { activationEvents: [], author: 'Other Author', permissions: NOTE })])] });
  const ra = rowOf(w, a), rb = rowOf(w, b), rc = rowOf(w, c), rd = rowOf(w, d), re = rowOf(w, e), rf = rowOf(w, f);
  // newPermissions says the update asks for more than the grant, apart from the identity change (the page keeps both lines).
  check('PU-identity-new-permissions an identity change alone has no newPermissions; with a new permission too it has',
    rb?.newPermissions === undefined && rd?.newPermissions === undefined && ra?.newPermissions === undefined
      && rf?.review === true && rf.newPermissions === true && J(rf.identity) === J({ manual: false, author: { from: AUTHOR, to: 'Other Author' } }), J([rb, rf]));
  check('PU-identity a manual copy, another author or another name: never applied by itself, listed with review and what changed, nothing downloaded or asked',
    ra?.review === true && J(ra.identity) === J({ manual: true }) && rb?.review === true && J(rb.identity) === J({ manual: false, author: { from: AUTHOR, to: 'Other Author' } })
      && rc?.review === true && J(rc.identity) === J({ manual: false, name: { from: 'Plugin ren', to: 'Other Name' } }) && w.downloads.length === 0 && w.asks.length === 0
      && [a, b, c, d, e].every(id => w.reg.manifestOf(id)?.version === '1.0.0') && w.notices.length === 0, showRows(w.updates.view()) + J([ra?.identity, rb?.identity, rc?.identity]));
  // 8-fix2 Minor 4: a rename that reads like the old text (foldName equal, the text not) is flagged `lookalike`.
  check('PU-identity-lookalike an author or a name that folds to the installed one but is not the same text is flagged lookalike; another author or name is not',
    rd?.review === true && J(rd.identity) === J({ manual: false, author: { from: AUTHOR, to: LOOK, lookalike: true } })
      && re?.review === true && J(re.identity) === J({ manual: false, name: { from: 'Plugin lkname', to: 'PLUGIN LKNAME', lookalike: true } }), J([rd?.identity, re?.identity]));
  const r = await w.updates.update(b);
  const q = w.asks[0];
  check('PU-identity Review prompts naming the new author and the marketplace as the source (an empty delta still asks); Allow applies it as the market\'s',
    updated(r, '1.1.0') && w.asks.length === 1 && q.plugin.author === 'Other Author' && q.source === 'market' && q.keep === '1.0.0' && manualSource(w, b, '1.1.0') === 'market',
    J({ r, n: w.asks.length, author: q?.plugin.author, source: q?.source, keep: q?.keep }));
  const rr = await w.updates.update(d);
  const q2 = w.asks[1] as (Ask & { identity?: unknown }) | undefined;
  const pv = q2 ? buildPromptView(q2, { id: 'p1', colorClass: 'c-1', viewShown: false, lines: () => [] }) as { identity?: unknown } : {};
  check('PU-identity-prompt the review prompt carries the identity the row shows (lookalike included), and so does the prompt view',
    updated(rr, '1.1.0') && w.asks.length === 2 && J((q as { identity?: unknown }).identity) === J(rb?.identity) && J(q2?.identity) === J(rd?.identity) && J(pv.identity) === J(rd?.identity),
    J({ rr, n: w.asks.length, q: (q as { identity?: unknown })?.identity ?? null, q2: q2?.identity ?? null, pv: pv.identity ?? null }));
  // At a start: a staged update of a manual copy is not applied either.
  writePlugin(path.join(w.staging, 'i-man1'), man(a, '1.1.0', { activationEvents: [] }));
  new MarketStateFile(path.join(u, 'market', 'state.json')).patch({ staged: { [a]: { version: '1.1.0', sha256: sha256Of(w, a, '1.1.0'), dir: `i-man1/${a}` } } });
  const w2 = world(u, idx);
  await boot(w2);
  check('PU-identity at a start: a staged update of a manual copy is not applied; it stays staged, listed with review', w2.reg.manifestOf(a)?.version === '1.0.0'
    && versionAt(path.join(w2.installed, a)) === '1.0.0' && Object.hasOwn(stagedOf(w2), a) && rowOf(w2, a)?.review === true && w2.notices.length === 0,
    J({ v: w2.reg.manifestOf(a)?.version, staged: stagedOf(w2), row: rowOf(w2, a) }));
}

async function puStartSwitches(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.aoff';
  installMarket(w, man(id, '1.0.0'));
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] }); // staged while it runs
  const staged = rowOf(w, id)?.phase;
  w.updates.setAuto(false);
  const off = rowOf(w, id)?.phase;
  const w2 = world(u, idx);
  await boot(w2);
  check('PU-start-auto-off "Update plugins automatically" off: a staged plain update is not applied at a start; it waits for the user (the row says available, the copy stays)',
    staged === 'staged' && off === 'available' && w2.reg.manifestOf(id)?.version === '1.0.0' && w2.starts.includes(`${id}@1.0.0`) && !w2.starts.includes(`${id}@1.1.0`)
      && Object.hasOwn(stagedOf(w2), id) && rowOf(w2, id)?.phase === 'available' && w2.notices.length === 0, J({ staged, off, v: w2.reg.manifestOf(id)?.version, starts: w2.starts, row: rowOf(w2, id) }));
  w2.updates.setAuto(true);
  await settle(w2);
  const w3 = world(u, idx);
  w3.checkOn = false;
  await boot(w3);
  check('PU-start-check-off "Check for updates" off: plugin updates stop too (R31): not applied at a start', w3.reg.manifestOf(id)?.version === '1.0.0' && Object.hasOwn(stagedOf(w3), id)
    && w3.notices.length === 0, J({ v: w3.reg.manifestOf(id)?.version, staged: stagedOf(w3) }));
  const w4 = world(u, idx);
  await boot(w4);
  check('PU-start-switches both on: applied at the next start', w4.reg.manifestOf(id)?.version === '1.1.0' && w4.starts.includes(`${id}@1.1.0`) && !w4.starts.includes(`${id}@1.0.0`)
    && J(w4.notices) === J([pluginUpdatedNotice('Plugin aoff', '1.1.0')]), J({ v: w4.reg.manifestOf(id)?.version, starts: w4.starts, notices: w4.notices }));
}

/**
 * The app updater's "Check for updates" (a stand-in for Updater.onCheck) reaches the index client and the plugin updates through
 * main.ts's wiring (UpdateCheckSwitch + wireUpdateCheck). Off: the automatic download in flight ends at once, nothing is staged, the row stays
 * available, the index client sends nothing; on: one index check and the update fetched and applied again.
 */
async function puCheckSwitch(): Promise<void> {
  const idx = new FakeIndex();
  const fns = new Set<(on: boolean) => void>();
  const updater = { onCheck: (fn: (on: boolean) => void) => { fns.add(fn); return () => { fns.delete(fn); }; } };
  const setCheck = (on: boolean): void => { for (const fn of [...fns]) fn(on); };
  const sw = new UpdateCheckSwitch(() => true); // updates.json: on
  const w = world(newProfile(), idx, { check: sw });
  wireUpdateCheck({ check: sw, updater, market: w.client, updates: w.updates });
  const id = 'dev.example.sw';
  installMarket(w, man(id, '1.0.0', { activationEvents: [] })); // stopped: a plain update applies at once
  await boot(w);
  w.client.start(); // main.ts: after discovery (here: no index yet, unavailable)
  await settle(w);
  const hold = deferred<void>();
  w.holdDownload = hold.p;
  idx.publish({ plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  await w.client.checkNow();
  const started = await waitFor(() => w.downloads.length === 1 && rowOf(w, id)?.phase === 'downloading', 3000);
  const t0 = Date.now();
  setCheck(false);
  const atOnce = await waitFor(() => rowOf(w, id)?.phase === 'available' && J(stagingLeft(w)) === '[]', 2000); // the held download is not let go
  const ms = Date.now() - t0;
  hold.resolve(); // now it would finish (and stage) were it still running
  w.holdDownload = null;
  await settle(w);
  const n = idx.gets;
  const manual = await w.client.checkNow();
  idx.publish({ plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  w.updates.refresh();
  await settle(w);
  const row = rowOf(w, id);
  check('PU-check-switch-off "Check for updates" off ends the automatic download at once: nothing staged, the copy gone, the row available with no error; the index client sends nothing',
    started && atOnce && ms < 2000 && J(stagedOf(w)) === '{}' && J(stagingLeft(w)) === '[]' && row?.phase === 'available' && row.error === undefined
      && w.reg.manifestOf(id)?.version === '1.0.0' && w.downloads.length === 1 && idx.gets === n && manual.phase !== 'checking' && w.notices.length === 0,
    J({ started, atOnce, ms, staged: stagedOf(w), staging: stagingLeft(w), row, dl: w.downloads.length, gets: idx.gets - n, manual: manual.phase }));
  setCheck(false); // the same value again: nothing happens
  await settle(w);
  const same = idx.gets === n && w.downloads.length === 1;
  setCheck(true);
  await waitFor(() => w.reg.manifestOf(id)?.version === '1.1.0', 3000);
  await settle(w);
  check('PU-check-switch-on on: one index check at once (the head, its signature and the newer catalog published while off) and the update fetched and applied again',
    same && idx.gets - n === 3 && w.downloads.length === 2 && w.reg.manifestOf(id)?.version === '1.1.0' && J(stagedOf(w)) === '{}'
      && J(w.notices) === J([pluginUpdatedNotice('Plugin sw', '1.1.0')]) && w.client.state().phase === 'ok',
    J({ same, gets: idx.gets - n, dl: w.downloads.length, v: w.reg.manifestOf(id)?.version, notices: w.notices, phase: w.client.state().phase }));

  // A theme package update fetched by itself: off while it downloads, it is not added (values only, but nothing applies by itself while off).
  const tidx = new FakeIndex();
  const tfns = new Set<(on: boolean) => void>();
  const tsw = new UpdateCheckSwitch(() => true);
  const wt = world(newProfile(), tidx, { check: tsw });
  wireUpdateCheck({ check: tsw, updater: { onCheck: fn => { tfns.add(fn); return () => { tfns.delete(fn); }; } }, market: wt.client, updates: wt.updates });
  const tset = (on: boolean): void => { for (const fn of [...tfns]) fn(on); };
  const THEME = path.resolve(__dirname, '../themes/dev.evecyno.theme.catppuccin');
  const base = JSON.parse(fs.readFileSync(path.join(THEME, 'theme.json'), 'utf8')) as Obj;
  const tid = String(base.id);
  const pkg = (v: string): Buffer => Buffer.from(J({ ...base, version: v }));
  await wt.packages.addBytes(pkg('1.0.0'), null);
  await boot(wt);
  wt.client.start();
  await settle(wt);
  const buf = zw.zip([{ name: 'theme.json', data: pkg('1.1.0') }]), url = `${P}archives/${tid}-1.1.0.zip`;
  tidx.archives.set(url, buf);
  const thold = deferred<void>();
  wt.holdDownload = thold.p;
  tidx.publish({ plugins: [{ id: tid, type: 'theme', name: base.name, author: base.author, summary: 'Themes.', description: '', categories: ['themes'], source: null,
    versions: [{ version: '1.1.0', released: '2026-10-20', changes: '', archive: { url, sha256: sha(buf), size: buf.length } }] }] });
  await wt.client.checkNow();
  const tStarted = await waitFor(() => wt.downloads.length === 1 && rowOf(wt, tid)?.phase === 'downloading', 3000);
  tset(false);
  const tAtOnce = await waitFor(() => rowOf(wt, tid)?.phase === 'available', 2000);
  thold.resolve();
  wt.holdDownload = null;
  await settle(wt);
  const tOff = wt.packages.list().find(x => x.id === tid)?.version;
  tset(true);
  await waitFor(() => wt.packages.list().find(x => x.id === tid)?.version === '1.1.0', 3000);
  await settle(wt);
  const tOn = wt.packages.list().find(x => x.id === tid)?.version;
  check('PU-check-switch-theme off while a theme package update downloads by itself: not added, the row available; on: fetched and added',
    tStarted && tAtOnce && tOff === '1.0.0' && rowOf(wt, tid) === undefined && tOn === '1.1.0' && wt.downloads.length === 2 && J(stagingLeft(wt)) === '[]',
    J({ tStarted, tAtOnce, tOff, tOn, dl: wt.downloads.length }));
}

async function puRepair(): Promise<void> {
  const idx = new FakeIndex();
  const id = 'dev.example.rep';
  const park = (staging: string, rnd: string): void => { // the old version parked as <id>.old
    const tmp = path.join(staging, `${rnd}-tmp`);
    writePlugin(tmp, man(id, '1.0.0', { activationEvents: [] }));
    fs.renameSync(path.join(tmp, id), path.join(staging, rnd, `${id}.old`));
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  // (a) a crash after step 3 whose staging folder went too (no `<id>.old`): the installed folder is the staged one (the identity state.json kept).
  const wa = world(newProfile(), idx);
  const Fa = writePlugin(path.join(wa.staging, 'i-repa'), man(id, '1.1.0', { activationEvents: [] }));
  const ia = dirIdentity(Fa)!;
  fs.renameSync(Fa, path.join(wa.installed, id));
  fs.rmSync(path.join(wa.staging, 'i-repa'), { recursive: true, force: true });
  wa.state.patch({ staged: { [id]: { version: '1.1.0', sha256: 'cd'.repeat(32), dir: `i-repa/${id}`, dev: ia.dev, ino: ia.ino } } });
  await boot(wa);
  check('PU-repair without the parked old folder: the installed folder is the staged one (its identity), so it is recorded as the market\'s',
    wa.records.get(id)?.version === '1.1.0' && manualSource(wa, id, '1.1.0') === 'market' && J(stagedOf(wa)) === '{}' && wa.reg.manifestOf(id)?.version === '1.1.0',
    J({ rec: wa.records.get(id), staged: stagedOf(wa) }));
  // (b) the old folder parked, the same version installed, but another folder (a copy of it: another identity): no record, it stays manual.
  const wb = world(newProfile(), idx);
  const Fb = writePlugin(path.join(wb.staging, 'i-repb'), man(id, '1.1.0', { activationEvents: [] }));
  const ib = dirIdentity(Fb)!;
  fs.cpSync(Fb, path.join(wb.installed, id), { recursive: true });
  fs.rmSync(Fb, { recursive: true, force: true });
  park(wb.staging, 'i-repb');
  wb.state.patch({ staged: { [id]: { version: '1.1.0', sha256: 'cd'.repeat(32), dir: `i-repb/${id}`, dev: ib.dev, ino: ib.ino } } });
  await boot(wb);
  check('PU-repair with another identity at the installed folder (the old one parked, the same version): no record, it stays manual',
    wb.records.get(id) === undefined && manualSource(wb, id, '1.1.0') === 'manual' && J(stagedOf(wb)) === '{}', J({ rec: wb.records.get(id), staged: stagedOf(wb) }));
  // (c) an entry without the staged folder's identity: never repaired (in doubt: manual).
  const wc = world(newProfile(), idx);
  const Fc = writePlugin(path.join(wc.staging, 'i-repc'), man(id, '1.1.0', { activationEvents: [] }));
  fs.renameSync(Fc, path.join(wc.installed, id));
  park(wc.staging, 'i-repc');
  wc.state.patch({ staged: { [id]: { version: '1.1.0', sha256: 'cd'.repeat(32), dir: `i-repc/${id}` } } });
  await boot(wc);
  check('PU-repair an entry that does not name the staged folder\'s identity is never repaired', wc.records.get(id) === undefined && manualSource(wc, id, '1.1.0') === 'manual',
    J({ rec: wc.records.get(id) }));
  // state.json: an entry whose identity is malformed reads as absent (a wrong identity never matches by accident).
  const sf = new MarketStateFile(path.join(newProfile(), 'market', 'state.json'));
  sf.patch({ staged: { [id]: { version: '1.1.0', sha256: 'cd'.repeat(32), dir: `i-x/${id}`, dev: '1', ino: '0' }, 'dev.example.rep2': { version: '1.1.0', sha256: 'cd'.repeat(32), dir: 'i-x/dev.example.rep2', dev: '1', ino: '2' } } });
  check('PU-repair state.json keeps a staged entry\'s identity only when it is one (inode 0 or a missing half: the entry is dropped)', J(Object.keys(sf.read().staged ?? {})) === J(['dev.example.rep2'])
    && sf.read().staged?.['dev.example.rep2']?.ino === '2', J(sf.read().staged));
  // 8-fix2: `prev` reads back as an install record or null, `auto` as a boolean; anything else of an entry reads as absent.
  const sp = new MarketStateFile(path.join(newProfile(), 'market', 'state.json'));
  const rec = { version: '1.0.0', sha256: 'ab'.repeat(32), firstParty: true, dev: '1', ino: '2', at: '2026-10-20T00:00:00.000Z' };
  const ent = (x: string, more: Obj): Obj => ({ version: '1.1.0', sha256: 'cd'.repeat(32), dir: `i-x/dev.example.${x}`, ...more });
  sp.patch({ staged: { 'dev.example.pa': ent('pa', { prev: rec, auto: true }), 'dev.example.pb': ent('pb', { prev: null, auto: 'yes' }), 'dev.example.pc': ent('pc', { prev: { ...rec, sha256: 'x' }, extra: 1 }) } } as unknown as Parameters<MarketStateFile['patch']>[0]); // raw, as a file could hold it
  const back = sp.read().staged ?? {};
  check('PU-repair state.json reads a staged entry\'s prev (a record, or null) and auto (a boolean); a malformed prev, a non-boolean auto and unknown fields read as absent',
    J(back['dev.example.pa']?.prev) === J(rec) && back['dev.example.pa']?.auto === true && back['dev.example.pb']?.prev === null && !('auto' in (back['dev.example.pb'] ?? {}))
      && J(Object.keys(back['dev.example.pc'] ?? {}).sort()) === J(['dir', 'sha256', 'version']), J(back));
}

async function puPlainReviewInSwap(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.flip';
  installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
  w.updates.setAuto(false);
  await boot(w); // its grant allowed at the start; running
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { permissions: NOTE })])] }); // plain: the same permissions
  const plain = rowOf(w, id)?.review;
  const closing = deferred<void>();
  w.stopHold.set(id, closing.p); // the page takes its time to close: the swap waits inside replaceFiles
  const run = w.updates.update(id);
  await ticks(80);
  const g = w.grants.get(id)!;
  w.grants.set({ ...g, granted: emptyGranted() }); // meanwhile the grant narrows: the update now asks for more than the grant
  w.answer = async () => ({ decision: 'deny' }); // the old version's start after the refused swap asks again: denied, so the grant stays narrow
  w.stopHold.delete(id);
  closing.resolve();
  const r = await run;
  await settle(w);
  check('PU-plain-review-in-swap a plain update that needs review by the time its swap runs is not swapped in: the old version and the staged copy stay, the row says review',
    plain === false && r.phase !== 'updated' && versionAt(path.join(w.installed, id)) === '1.0.0' && w.reg.manifestOf(id)?.version === '1.0.0' && Object.hasOwn(stagedOf(w), id)
      && rowOf(w, id)?.review === true && !w.asks.some(a => a.plugin.version === '1.1.0'), J({ plain, r, at: versionAt(path.join(w.installed, id)), staged: stagedOf(w), row: rowOf(w, id) }));
}

async function puUpdateTwice(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.twice';
  installMarket(w, man(id, '1.0.0'));
  w.updates.setAuto(false);
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] });
  w.order.length = 0;
  const rs = await Promise.all([w.updates.update(id), w.updates.update(id)]);
  await settle(w);
  const codes = rs.map(r => (r.phase === 'updated' ? 'updated' : String((r as PluginUpdateRow).error)));
  check('PU-update-twice two update(id) calls at once: one download, one swap, one start of the new version, never two copies; the second finds it up to date',
    J(codes) === J(['updated', 'not_found']) && w.downloads.length === 1 && w.reg.manifestOf(id)?.version === '1.1.0' && w.order.filter(x => x === `start:${id}@1.1.0`).length === 1
      && w.doubled.length === 0 && J(stagingLeft(w)) === '[]', J({ codes, dl: w.downloads.length, order: w.order }));
}

async function puCrashMore(): Promise<void> {
  const id = 'dev.example.crash2';
  const J1 = (w: World): boolean => fs.existsSync(path.join(w.staging, 'swap.json'));
  // A crash right after the swap's install record was written (the staging folder not yet removed).
  {
    const idx = new FakeIndex();
    const u = newProfile();
    const { w, cf } = crashWorld(u, idx, 0);
    installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
    await boot(w);
    const set1 = w.records.set.bind(w.records);
    w.records.set = (k, r) => { set1(k, r); if (r.version === '1.1.0') cf.kill(); };
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
    const w2 = world(u, idx);
    await boot(w2);
    check('PU-crash-record a crash right after the swap\'s record: the next start has the new version, recorded as the market\'s, the staging cleaned',
      cf.dead() && w2.reg.manifestOf(id)?.version === '1.1.0' && versionAt(path.join(w2.installed, id)) === '1.1.0' && manualSource(w2, id, '1.1.0') === 'market' && J(stagedOf(w2)) === '{}'
        && J(stagingLeft(w2)) === '[]' && !J1(w2), J({ v: w2.reg.manifestOf(id)?.version, src: manualSource(w2, id, '1.1.0'), staged: stagedOf(w2), staging: stagingLeft(w2) }));
  }
  // The same crash, and the next start's registry refuses the new version (a provider of its service came meanwhile): put back.
  {
    const idx = new FakeIndex();
    const u = newProfile();
    const { w, cf } = crashWorld(u, idx, 0);
    installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
    await boot(w);
    const rec0 = w.records.get(id);
    const set1 = w.records.set.bind(w.records);
    w.records.set = (k, r) => { set1(k, r); if (r.version === '1.1.0') cf.kill(); };
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
    const w2 = world(u, idx);
    w2.refuse.add('1.1.0');
    await boot(w2);
    check('PU-crash-record-refused a crash right after the swap\'s record, then a refusal at the next start: the old version put back and registered with its own record (the staged entry kept it, 8-fix2 Minor 1), the version remembered',
      cf.dead() && versionAt(path.join(w2.installed, id)) === '1.0.0' && w2.reg.manifestOf(id)?.version === '1.0.0' && rec0 !== undefined && J(w2.records.get(id)) === J(rec0)
        && manualSource(w2, id, '1.0.0') === 'market' && J(stagedOf(w2)) === '{}' && J(stagingLeft(w2)) === '[]' && !J1(w2) && refusedOf(w2)[id] === '1.1.0',
      J({ at: versionAt(path.join(w2.installed, id)), v: w2.reg.manifestOf(id)?.version ?? null, rec: w2.records.get(id), staged: stagedOf(w2), staging: stagingLeft(w2), refused: refusedOf(w2) }));
  }
  // A crash inside rollback() of a refused new folder. Its calls: 5 the journal, 6 T -> F, 7 O -> T, 8 the journal removed.
  for (const at of [5, 6, 7, 8]) {
    const idx = new FakeIndex();
    const u = newProfile();
    const { w, cf } = crashWorld(u, idx, at);
    installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
    await boot(w);
    const rec0 = w.records.get(id);
    w.refuse.add('1.1.0');
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
    const died = cf.dead();
    const w2 = world(u, idx);
    w2.refuse.add('1.1.0'); // still refused at the next start
    await boot(w2);
    check(`PU-crash-rollback call ${at}: the next start has the old version, complete, registered and recorded as before (market); the refused version is not applied and is remembered`,
      died && versionAt(path.join(w2.installed, id)) === '1.0.0' && w2.reg.manifestOf(id)?.version === '1.0.0' && J(w2.records.get(id)) === J(rec0) && manualSource(w2, id, '1.0.0') === 'market'
        && J(stagedOf(w2)) === '{}' && J(stagingLeft(w2)) === '[]' && !J1(w2) && refusedOf(w2)[id] === '1.1.0',
      J({ died, at: versionAt(path.join(w2.installed, id)), v: w2.reg.manifestOf(id)?.version ?? null, rec: w2.records.get(id), rec0, staged: stagedOf(w2), staging: stagingLeft(w2), refused: refusedOf(w2) }));
  }
  // A crash inside the rollback of a refusal at a start (confirmStarted). Its calls: 1-4 the swap, 5 the journal, 6 T -> F, 7 O -> T, 8 the journal removed.
  for (const at of [5, 6, 7, 8]) {
    const idx = new FakeIndex();
    const u = newProfile();
    const w = world(u, idx);
    installMarket(w, man(id, '1.0.0'));
    await boot(w);
    const rec0 = w.records.get(id);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] }); // staged while it runs
    const { w: w2, cf } = crashWorld(u, idx, at);
    w2.refuse.add('1.1.0');
    await boot(w2);
    const died = cf.dead();
    const w3 = world(u, idx);
    w3.refuse.add('1.1.0');
    const mark = logLines.length;
    await boot(w3);
    const tried = logLines.slice(mark).filter(l => l.startsWith(`MARKET update_refused ${id}`)).length;
    check(`PU-crash-start-rollback call ${at}: a crash while a refused update is undone at a start: the next start has the old version, recorded as before, and does not try the refused version again`,
      died && versionAt(path.join(w3.installed, id)) === '1.0.0' && w3.reg.manifestOf(id)?.version === '1.0.0' && w3.reg.state(id) === 'running' && J(w3.records.get(id)) === J(rec0)
        && J(stagedOf(w3)) === '{}' && J(stagingLeft(w3)) === '[]' && !J1(w3) && refusedOf(w3)[id] === '1.1.0' && tried === 0,
      J({ died, at: versionAt(path.join(w3.installed, id)), v: w3.reg.manifestOf(id)?.version ?? null, st: w3.reg.state(id), rec: w3.records.get(id), staged: stagedOf(w3), staging: stagingLeft(w3), refused: refusedOf(w3), tried }));
  }
  // A crash inside the swap at a start (0: right after its record). Its calls: 1 the journal, 2 T -> O, 3 F -> T, 4 the journal removed, 5 the staging removed.
  for (const at of [1, 2, 3, 4, 0, 5]) {
    const idx = new FakeIndex();
    const u = newProfile();
    const w = world(u, idx);
    installMarket(w, man(id, '1.0.0'));
    await boot(w);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] }); // staged while it runs
    const { w: w2, cf } = crashWorld(u, idx, at);
    if (at === 0) { const set1 = w2.records.set.bind(w2.records); w2.records.set = (k, r) => { set1(k, r); if (r.version === '1.1.0') cf.kill(); }; }
    w2.client.load();
    w2.installer.recover();
    await w2.updates.applyStaged();
    if (!cf.dead()) { const all = w2.reg.startAll(); confirm(w2); w2.revs.apply(); await all; await settle(w2); }
    const died = cf.dead();
    const w3 = world(u, idx);
    await boot(w3);
    check(`PU-crash-start call ${at}: a crash in the swap at a start leaves one complete version; the next start has the update, recorded as the market's, the staging cleaned`,
      died && versionAt(path.join(w3.installed, id)) === '1.1.0' && w3.reg.manifestOf(id)?.version === '1.1.0' && !w3.starts.includes(`${id}@1.0.0`) && manualSource(w3, id, '1.1.0') === 'market'
        && J(stagedOf(w3)) === '{}' && J(stagingLeft(w3)) === '[]' && !J1(w3),
      J({ died, at: versionAt(path.join(w3.installed, id)), v: w3.reg.manifestOf(id)?.version ?? null, starts: w3.starts, src: manualSource(w3, id, '1.1.0'), staged: stagedOf(w3), staging: stagingLeft(w3) }));
  }
}

// ---- The old record kept for a crash repair, the parked old version never dropped, the notice --

const FP_AUTHOR = 'EVE-Cyno Team'; // reserved (names.ts): only a first-party marketplace copy may carry it
/** The parked old version of the staged entry of `id` is on disk (`<staging>/<random>/<id>.old`). */
const parkedOf = (w: World, id: string): boolean => {
  const s = (stagedOf(w) as Record<string, { dir?: unknown }>)[id];
  return typeof s?.dir === 'string' && fs.existsSync(path.join(w.staging, `${s.dir}.old`));
};
const journalOf = (w: World): boolean => fs.existsSync(path.join(w.staging, 'swap.json'));
/** The process dies right after the install record of `version` is written: nothing after it reaches the disk. */
function killAfterRecord(w: World, cf: ReturnType<typeof crashFs>, version: string): void {
  const set1 = w.records.set.bind(w.records);
  w.records.set = (k, r) => { set1(k, r); if (r.version === version) cf.kill(); };
}
/**
 * A plugin 1.0.0 from the marketplace (running, so 1.1.0 is staged while it runs), then a start whose swap of 1.1.0 dies: right after its
 * `at`-th disk call (4: the journal removed, the old version parked) or, with 0, right after its install record. Answers the profile, the
 * index and the record before the update.
 */
async function crashedAtStart(id: string, at: number, o: { firstParty?: boolean; over?: Obj } = {}): Promise<{ u: string; idx: FakeIndex; rec0: InstallRecord | undefined }> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  installMarket(w, man(id, '1.0.0', o.over), o.firstParty);
  await boot(w);
  const rec0 = w.records.get(id);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', o.over)], { firstParty: o.firstParty })] });
  if (!Object.hasOwn(stagedOf(w), id)) throw new Error('not staged');
  const { w: w2, cf } = crashWorld(u, idx, at);
  if (at === 0) killAfterRecord(w2, cf, '1.1.0');
  w2.client.load();
  w2.installer.recover();
  await w2.updates.applyStaged();
  if (!cf.dead()) throw new Error('no crash');
  return { u, idx, rec0 };
}

async function puCrashFirstParty(): Promise<void> {
  const id = 'dev.example.fpc';
  const over = { author: FP_AUTHOR };
  // At a start: the swap of the staged update dies right after its record; the next start refuses the new version.
  {
    const { u, idx, rec0 } = await crashedAtStart(id, 0, { firstParty: true, over });
    const x = world(u, idx);
    x.refuse.add('1.1.0');
    await boot(x);
    const T = path.join(x.installed, id);
    check('PU-crash-first-party at a start: a crash right after the swap\'s record, then a refusal: the first-party plugin\'s old version comes back registered and running with its own record',
      rec0?.firstParty === true && versionAt(T) === '1.0.0' && x.reg.manifestOf(id)?.version === '1.0.0' && x.reg.state(id) === 'running' && J(x.records.get(id)) === J(rec0)
        && manualSource(x, id, '1.0.0') === 'market' && J(stagedOf(x)) === '{}' && J(stagingLeft(x)) === '[]' && !journalOf(x) && refusedOf(x)[id] === '1.1.0',
      J({ at: versionAt(T), v: x.reg.manifestOf(id)?.version ?? null, st: x.reg.state(id), rec: x.records.get(id) ?? null, staged: stagedOf(x), staging: stagingLeft(x) }));
  }
  // While the app runs: the plain update of a stopped plugin dies right after its record; the next start refuses the new version.
  {
    const idx = new FakeIndex();
    const u = newProfile();
    const { w, cf } = crashWorld(u, idx, 0);
    const o2 = { ...over, activationEvents: [] };
    installMarket(w, man(id, '1.0.0', o2), true);
    await boot(w);
    const rec0 = w.records.get(id);
    killAfterRecord(w, cf, '1.1.0');
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', o2)], { firstParty: true })] });
    const x = world(u, idx);
    x.refuse.add('1.1.0');
    await boot(x);
    const T = path.join(x.installed, id);
    check('PU-crash-first-party while the app runs: the same crash, then a refusal at the next start: the first-party plugin\'s old version registered again with its own record',
      cf.dead() && rec0?.firstParty === true && versionAt(T) === '1.0.0' && x.reg.manifestOf(id)?.version === '1.0.0' && J(x.records.get(id)) === J(rec0)
        && manualSource(x, id, '1.0.0') === 'market' && J(stagedOf(x)) === '{}' && J(stagingLeft(x)) === '[]' && !journalOf(x) && refusedOf(x)[id] === '1.1.0',
      J({ dead: cf.dead(), at: versionAt(T), v: x.reg.manifestOf(id)?.version ?? null, rec: x.records.get(id) ?? null, staged: stagedOf(x), staging: stagingLeft(x) }));
  }
}

async function puRepairWaits(): Promise<void> {
  const id = 'dev.example.rwait';
  const T = (w: World): string => path.join(w.installed, id);
  // (a) The records write fails at the repair (Windows: the file held by a scanner).
  {
    const { u, idx, rec0 } = await crashedAtStart(id, 4);
    const w3 = world(u, idx);
    const set0 = w3.records.set.bind(w3.records);
    let fails = 0;
    w3.records.set = (k, r) => { if (fails++ === 0) throw Object.assign(new Error('install records: busy'), { code: 'busy' }); set0(k, r); };
    await boot(w3);
    check('PU-repair-record-fails a crash repair whose records write fails at a start: the staged entry and the parked old version stay, through the whole run (never dropped)',
      fails >= 1 && Object.hasOwn(stagedOf(w3), id) && parkedOf(w3, id) && versionAt(T(w3)) === '1.1.0', J({ fails, staged: stagedOf(w3), staging: stagingLeft(w3), at: versionAt(T(w3)) }));
    const w4 = world(u, idx);
    w4.refuse.add('1.1.0');
    await boot(w4);
    check('PU-repair-record-fails the next start finishes the repair; refused there, the old version comes back registered and running with its own record',
      versionAt(T(w4)) === '1.0.0' && w4.reg.manifestOf(id)?.version === '1.0.0' && w4.reg.state(id) === 'running' && J(w4.records.get(id)) === J(rec0) && manualSource(w4, id, '1.0.0') === 'market'
        && J(stagedOf(w4)) === '{}' && J(stagingLeft(w4)) === '[]' && !journalOf(w4) && refusedOf(w4)[id] === '1.1.0',
      J({ at: versionAt(T(w4)), v: w4.reg.manifestOf(id)?.version ?? null, rec: w4.records.get(id) ?? null, staged: stagedOf(w4), staging: stagingLeft(w4) }));
  }
  // (b) The installed folder's plugin.json unreadable for a moment at the repair (a scanner holding it).
  {
    const { u, idx } = await crashedAtStart(id, 4);
    const w3 = world(u, idx);
    const pj = path.join(T(w3), 'plugin.json');
    w3.client.load();
    w3.installer.recover();
    fs.renameSync(pj, `${pj}.held`);
    await w3.updates.applyStaged();
    fs.renameSync(`${pj}.held`, pj);
    const all = w3.reg.startAll();
    confirm(w3);
    w3.revs.apply();
    await all;
    await settle(w3);
    check('PU-repair-unreadable plugin.json unreadable for a moment at the repair: the staged entry and the parked old version stay (never dropped)',
      Object.hasOwn(stagedOf(w3), id) && parkedOf(w3, id), J({ staged: stagedOf(w3), staging: stagingLeft(w3) }));
    const w4 = world(u, idx);
    await boot(w4);
    check('PU-repair-unreadable the next start repairs it: the new version recorded as the market\'s, the staging cleaned, one notice (it applied by itself, Minor 3)',
      w4.reg.manifestOf(id)?.version === '1.1.0' && manualSource(w4, id, '1.1.0') === 'market' && J(stagedOf(w4)) === '{}' && J(stagingLeft(w4)) === '[]'
        && J(w4.notices) === J([pluginUpdatedNotice('Plugin rwait', '1.1.0')]),
      J({ v: w4.reg.manifestOf(id)?.version ?? null, src: manualSource(w4, id, '1.1.0'), staged: stagedOf(w4), staging: stagingLeft(w4), notices: w4.notices }));
  }
  // (c) Anything else that throws at the repair (here the records read), and whether the old version is parked cannot be told either (in
  // doubt: it is): the entry and the parked old version stay as well.
  {
    const { u, idx } = await crashedAtStart(id, 4);
    const base = productSwapFs();
    let fail = true;
    const busy = (): Error => Object.assign(new Error('busy'), { code: 'EBUSY' });
    const w3 = world(u, idx, { fs: { ...base, exists: p => { if (fail && p.endsWith('.old')) throw busy(); return base.exists(p); } } });
    const get0 = w3.records.get.bind(w3.records);
    w3.records.get = k => { if (fail) throw Object.assign(new Error('install records: busy'), { code: 'busy' }); return get0(k); };
    w3.client.load();
    w3.installer.recover();
    await w3.updates.applyStaged();
    fail = false;
    const all = w3.reg.startAll();
    confirm(w3);
    await all;
    await settle(w3);
    check('PU-repair-throws a repair that throws while the old version is parked keeps the staged entry and the parked folder',
      Object.hasOwn(stagedOf(w3), id) && parkedOf(w3, id), J({ staged: stagedOf(w3), staging: stagingLeft(w3) }));
  }
  // (d) The installed folder's identity unreadable for a moment at the repair (its plugin.json read fine): the same.
  {
    const { u, idx } = await crashedAtStart(id, 4);
    const w3 = world(u, idx);
    const raw = require('node:fs') as { lstatSync: typeof fs.lstatSync }; // the module itself (the import is a read-only view of it)
    const Tp = T(w3), lstat0 = raw.lstatSync;
    let seen = 0;
    raw.lstatSync = ((p: fs.PathLike, o?: fs.StatSyncOptions) => {
      if (String(p) === Tp && o?.bigint === true && ++seen === 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); // 1: the loader's look, 2: the identity
      return lstat0(p, o);
    }) as typeof fs.lstatSync;
    try {
      w3.client.load();
      w3.installer.recover();
      await w3.updates.applyStaged();
    } finally { raw.lstatSync = lstat0; }
    const all = w3.reg.startAll();
    confirm(w3);
    await all;
    await settle(w3);
    check('PU-repair-identity-unreadable the installed folder\'s identity unreadable for a moment at the repair: the staged entry and the parked folder stay',
      seen >= 2 && Object.hasOwn(stagedOf(w3), id) && parkedOf(w3, id), J({ seen, staged: stagedOf(w3), staging: stagingLeft(w3) }));
  }
}

async function puRepairNotice(): Promise<void> {
  // Minor 3, the other side: the user's Update (it posts no notice) dies right after its record; the repair at the next start posts none.
  const id = 'dev.example.rnote';
  const idx = new FakeIndex();
  const u = newProfile();
  const { w, cf } = crashWorld(u, idx, 0);
  installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
  w.updates.setAuto(false);
  await boot(w);
  await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
  killAfterRecord(w, cf, '1.1.0');
  await w.updates.update(id);
  const x = world(u, idx);
  await boot(x);
  check('PU-repair-notice a crash right after the record of the user\'s Update: the next start keeps the new version (market) and posts no notice',
    cf.dead() && x.reg.manifestOf(id)?.version === '1.1.0' && manualSource(x, id, '1.1.0') === 'market' && x.notices.length === 0 && J(stagedOf(x)) === '{}' && J(stagingLeft(x)) === '[]',
    J({ dead: cf.dead(), v: x.reg.manifestOf(id)?.version ?? null, notices: x.notices, staged: stagedOf(x), staging: stagingLeft(x) }));
}

async function puRepairLegacy(): Promise<void> {
  // An entry without `prev` (one whose `prev` did not read back): the record now stands in for it, unless it already names the new folder.
  const id = 'dev.example.rleg';
  for (const named of [false, true]) {
    const idx = new FakeIndex();
    const u = newProfile();
    const w = world(u, idx);
    const T = installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
    const rec0 = w.records.get(id)!;
    const F = writePlugin(path.join(w.staging, 'i-leg'), man(id, '1.1.0', { activationEvents: [] }));
    const idn = dirIdentity(F)!;
    fs.renameSync(T, `${F}.old`);
    fs.renameSync(F, T);
    if (named) w.records.set(id, { ...rec0, version: '1.1.0', dev: idn.dev, ino: idn.ino });
    w.state.patch({ staged: { [id]: { version: '1.1.0', sha256: 'cd'.repeat(32), dir: `i-leg/${id}`, dev: idn.dev, ino: idn.ino } } });
    const x = world(u, idx);
    x.refuse.add('1.1.0');
    await boot(x);
    check(`PU-repair-legacy an entry without prev, refused at the start: ${named ? 'the record named the new folder, so the old version comes back unrecorded' : 'the old record comes back with the old version'}`,
      versionAt(T) === '1.0.0' && x.reg.manifestOf(id)?.version === '1.0.0' && (named ? x.records.get(id) === undefined : J(x.records.get(id)) === J(rec0)) && J(stagingLeft(x)) === '[]',
      J({ at: versionAt(T), v: x.reg.manifestOf(id)?.version ?? null, rec: x.records.get(id) ?? null }));
  }
}

async function puMarkUnsaved(): Promise<void> {
  // Minor 1: a swap whose staged entry cannot take the old record (state.json not written) does not run.
  const id = 'dev.example.unsav';
  const stuck = (u: string): MarketStateFile => {
    const real = new MarketStateFile(path.join(u, 'market', 'state.json'));
    return { read: () => real.read(), patch: () => false } as unknown as MarketStateFile;
  };
  {
    const idx = new FakeIndex();
    const u = newProfile();
    const w = world(u, idx);
    installMarket(w, man(id, '1.0.0'));
    await boot(w);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] }); // staged while it runs
    const x = world(u, idx, { state: stuck(u) });
    await boot(x);
    check('PU-mark-unsaved at a start: state.json cannot take the old record, so the staged update is not swapped in; it stays staged',
      x.reg.manifestOf(id)?.version === '1.0.0' && versionAt(path.join(x.installed, id)) === '1.0.0' && Object.hasOwn(stagedOf(x), id) && x.notices.length === 0,
      J({ v: x.reg.manifestOf(id)?.version ?? null, staged: stagedOf(x) }));
  }
  {
    const idx = new FakeIndex();
    const u = newProfile();
    const w = world(u, idx, { state: stuck(u) });
    installMarket(w, man(id, '1.0.0', { activationEvents: [] }));
    w.updates.setAuto(false);
    await boot(w);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { activationEvents: [] })])] });
    const r = await w.updates.update(id);
    check('PU-mark-unsaved the user\'s Update: state.json cannot take the old record, so nothing is swapped (failed disk), the old version stays registered',
      r.phase === 'failed' && (r as PluginUpdateRow).error === 'disk' && w.reg.manifestOf(id)?.version === '1.0.0' && versionAt(path.join(w.installed, id)) === '1.0.0',
      J({ r, v: w.reg.manifestOf(id)?.version ?? null }));
  }
}

// ---- PU-reviewed-undo ---------------------------------------------------------------------------------------

/**
 * A reviewed update that does not end installed: the grant the review wrote for the new version is taken back BEFORE the old version starts
 * again. v1 sees overlays and provides a service (it can send out, so it never counted as seeing names); v2 adds hotkeys and drops the service
 * (sealed: it sees names). Read against v2's grant, v1's start would fire the data reset (names seen, now it can send out) and wipe v1's data.
 */
async function puReviewedUndo(): Promise<void> {
  const id = 'dev.example.rvu';
  const v1 = man(id, '1.0.0', { permissions: { overlays: true }, contributes: SVC });
  const v2 = man(id, '1.1.0', { permissions: { overlays: true, hotkeys: true } });
  const setup = async (o: { state?: (real: MarketStateFile) => MarketStateFile } = {}): Promise<{ w: World; g0: string }> => {
    const idx = new FakeIndex();
    const u = newProfile();
    const real = new MarketStateFile(path.join(u, 'market', 'state.json'));
    const w = world(u, idx, o.state ? { state: o.state(real) } : {});
    installMarket(w, v1);
    w.updates.setAuto(false);
    await boot(w); // v1 allowed at the start, running
    await serve(w, { plugins: [plist(idx, [v2])] });
    w.order.length = 0;
    return { w, g0: J(w.grants.get(id)) };
  };
  const ends = (w: World, g0: string, r: UpdateResult, label: string, extra: Obj = {}): void => {
    check(`PU-reviewed-undo ${label}: the update failed, v1 runs again on its own grant and its data was never reset`,
      r.phase === 'failed' && w.reg.manifestOf(id)?.version === '1.0.0' && w.reg.state(id) === 'running' && J(w.grants.get(id)) === g0
        && !w.order.includes(`regreset:${id}`) && versionAt(path.join(w.installed, id)) === '1.0.0',
      J({ r, v: w.reg.manifestOf(id)?.version, st: w.reg.state(id), grant: w.grants.get(id)?.version, order: w.order, ...extra }));
  };
  { // the registry refuses the new folder (its admit hook): rolled back, the old version registered again and restarted
    const { w, g0 } = await setup();
    w.refuse.add('1.1.0');
    const r = await w.updates.update(id);
    await settle(w);
    ends(w, g0, r, 'registry refusal');
  }
  { // UpdateFail inside the swap: the staged folder is gone by the time the swap looks (the page took its time to close)
    const { w, g0 } = await setup();
    const closing = deferred<void>();
    w.stopHold.set(id, closing.p);
    const run = w.updates.update(id);
    const stopped = await waitFor(() => w.order.includes(`page:${id}`), 2000);
    for (const n of stagingLeft(w)) fs.rmSync(path.join(w.staging, n), { recursive: true, force: true });
    w.stopHold.delete(id);
    closing.resolve();
    const r = await run;
    await settle(w);
    ends(w, g0, r, 'UpdateFail', { stopped });
  }
  { // markSwap: state.json cannot take the entry's `prev` (EBUSY): nothing is swapped
    const { w, g0 } = await setup({
      state: real => ({
        read: () => real.read(),
        patch: (p: Parameters<MarketStateFile['patch']>[0]) => (p.staged && Object.values(p.staged).some(s => 'prev' in s) ? false : real.patch(p)),
      }) as unknown as MarketStateFile,
    });
    const r = await w.updates.update(id);
    await settle(w);
    ends(w, g0, r, 'markSwap EBUSY');
  }
}

// ---- PU-opt (optional permissions) ---------------------------------------------------------------------------

/**
 * A reviewed update whose only new items are optional: the ask is optional-only, so its refusal is "Not now", which applies the
 * update with the items declined. It is never a Keep: a Not now that ends with no grant (the update cannot apply any more) is a failed update, not a skipped
 * version. The new version's manifest and listing carry `permissions.optional` (and ^1.17) as published.
 */
async function puOptionalReview(): Promise<void> {
  const OPT = { network: ['https://images.evetech.net'] };
  const withOpt = (id: string, v: string): Obj => man(id, v, { permissions: { ...NOTE, optional: OPT }, engines: { 'eve-cyno-api': '^1.17' } });
  { // Not now while the install gate closed: no grant, and the version is not skipped (it is offered again once the gate opens)
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.optgate';
    installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
    await boot(w);
    w.updates.setAuto(false);
    const g0 = J(w.grants.get(id));
    await serve(w, { plugins: [plist(idx, [withOpt(id, '1.1.0')])], expiresIn: 2 * 60_000 });
    w.asks.length = 0;
    const lines0 = logLines.length;
    w.answer = async () => { clock += 10 * 60_000; return { decision: 'deny' }; }; // past `expires` while the prompt is open: the install gate is closed
    const r = await w.updates.update(id);
    const a = w.asks[0];
    check('PU-opt-not-now-failed a Not now on an optional-only review that cannot apply any more is a failed update: not skipped, not kept, no grant written',
      w.asks.length === 1 && a?.optionalOnly === true && a.keep === undefined && r.phase === 'failed' && (r as PluginUpdateRow).error === 'not_allowed' && (r as PluginUpdateRow).skipped !== true
        && (rawState(w).skipped as Obj | undefined)?.[id] === undefined && !logLines.slice(lines0).some(l => l.startsWith(`MARKET update_kept ${id}`))
        && J(w.grants.get(id)) === g0 && w.reg.manifestOf(id)?.version === '1.0.0',
      J({ n: w.asks.length, optionalOnly: a?.optionalOnly, keep: a?.keep, r, skipped: rawState(w).skipped, logs: logLines.slice(lines0) }));
  }
  { // keep absent: the installed version is revoked. Not now applies the fix with the item declined; when the swap fails, the grant goes back to `before`
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.optrev';
    installMarket(w, man(id, '1.0.0', { permissions: NOTE }));
    await boot(w);
    w.updates.setAuto(false);
    const list = () => [plist(idx, [withOpt(id, '1.0.1'), man(id, '1.0.0', { permissions: NOTE })])];
    await serve(w, { plugins: list(), revoked: [rev(id, ['1.0.0'])] });
    const before = J(w.grants.get(id));
    w.asks.length = 0;
    w.answer = async () => ({ decision: 'deny' });
    w.refuse.add('1.0.1'); // the registry refuses the new folder
    const r = await w.updates.update(id);
    await settle(w);
    const a = w.asks[0];
    check('PU-opt-revoked-undo a revoked plugin\'s fix with only an optional item new asks optional-only with no Keep; the swap fails, so the grant Not now wrote goes back to before',
      w.asks.length === 1 && a?.optionalOnly === true && a.keep === undefined && r.phase === 'failed' && (r as PluginUpdateRow).error === 'refused'
        && J(w.grants.get(id)) === before && w.reg.manifestOf(id)?.version === '1.0.0' && w.reg.disabledBy(id) === 'revoked',
      J({ n: w.asks.length, optionalOnly: a?.optionalOnly, keep: a?.keep, r, grant: w.grants.get(id), before: JSON.parse(before) as unknown, by: w.reg.disabledBy(id) }));
    w.refuse.delete('1.0.1');
    w.asks.length = 0;
    const r2 = await w.updates.update(id, { force: true });
    await settle(w);
    const g2 = w.grants.get(id);
    check('PU-opt-revoked-not-now the same Not now with a swap that works: the fix runs at 1.0.1 without the optional item, which stays declined; no deniedVersion',
      updated(r2, '1.0.1') && w.reg.manifestOf(id)?.version === '1.0.1' && w.reg.disabledBy(id) === undefined && g2?.version === '1.0.1' && g2.deniedVersion === undefined
        && !g2.granted.network.includes(OPT.network[0]) && g2.granted.flags.notifications && J(g2.declined) === J(OPT),
      J({ r2, v: w.reg.manifestOf(id)?.version, by: w.reg.disabledBy(id), g2 }));
  }
}

/** An update that adds, extends or drops `localNetwork` (API 1.36.0). Always an optional item, wherever the manifest names it. */
async function puLocalNetwork(): Promise<void> {
  const API = 'https://api.example.com', NAS = 'http://192.168.1.10:8080';
  const E = { engines: { 'eve-cyno-api': '^1.36' } };
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.lan';
  const v = (ver: string, lan: boolean, network = [API]): Obj => man(id, ver, { ...E, permissions: { ...NOTE, network, ...(lan ? { localNetwork: true } : {}) } });
  const flag = (): unknown => (w.grants.get(id)?.granted.flags as Record<string, unknown> | undefined)?.localNetwork;
  const offer = async (m: Obj): Promise<PluginUpdateRow | undefined> => { w.asks.length = 0; await serve(w, { plugins: [plist(idx, [m])] }); await settle(w); return rowOf(w, id); };
  installMarket(w, v('1.0.0', false));
  await boot(w);
  const r1 = await offer(v('1.1.0', true)); // auto-update is on: it must wait all the same
  const waited = r1?.review === true && w.asks.length === 0 && w.reg.manifestOf(id)?.version === '1.0.0';
  w.answer = async () => ({ decision: 'deny' });
  const u1 = await w.updates.update(id);
  await settle(w);
  check('PU-lan-adds an update that adds localNetwork waits for review and asks optional-only; Not now installs it without the item',
    waited && w.asks.length === 1 && w.asks[0]?.optionalOnly === true && w.asks[0].keep === undefined && updated(u1, '1.1.0') && w.reg.manifestOf(id)?.version === '1.1.0' && flag() === false
      && J(w.grants.get(id)?.declined) === J({ localNetwork: true }), J({ r1, n: w.asks.length, u1, g: w.grants.get(id) }));
  // Nothing to review: the update is staged by itself while the plugin runs, and Update applies it.
  const quiet = async (m: Obj): Promise<boolean> => { const r = await offer(m); await w.updates.update(id); await settle(w); return r?.review === false && w.asks.length === 0; };
  const q2 = await quiet(v('1.2.0', true));
  check('PU-lan-not-now-kept the next version that names it needs no review and asks nothing', q2 && w.reg.manifestOf(id)?.version === '1.2.0' && flag() === false, J({ row: rowOf(w, id), v: w.reg.manifestOf(id)?.version }));
  const q3 = await quiet(v('1.3.0', false));
  check('PU-lan-drops an update without it needs no review and asks nothing; the declined item leaves the record', q3 && w.reg.manifestOf(id)?.version === '1.3.0' && flag() === false && w.grants.get(id)?.declined === undefined, J(w.grants.get(id)));
  const r4 = await offer(v('1.4.0', true));
  const waited4 = r4?.review === true && w.asks.length === 0;
  w.answer = async () => ({ decision: 'allow', turnedOn: { localNetwork: true } });
  const u4 = await w.updates.update(id);
  await settle(w);
  check('PU-lan-asked-again a later version that names it again is reviewed again; an Allow that turns it on grants it', waited4 && w.asks.length === 1 && updated(u4, '1.4.0') && flag() === true, J({ r4, u4, g: w.grants.get(id) }));
  const r5 = await offer(v('1.5.0', true, [API, NAS]));
  const waited5 = r5?.review === true && w.asks.length === 0;
  w.answer = async () => ({ decision: 'deny' });
  await w.updates.update(id);
  await settle(w);
  check('PU-lan-new-host with the item granted, a new required local host is still an escalation: reviewed with Keep, and Keep leaves the grant without the host',
    waited5 && w.asks.length === 1 && w.asks[0]?.optionalOnly !== true && w.asks[0]?.keep === '1.4.0' && w.reg.manifestOf(id)?.version === '1.4.0' && J(w.grants.get(id)?.granted.network) === J([API]) && flag() === true, J({ r5, g: w.grants.get(id) }));
}

// ---- PU-wasm: an update that turns `wasm` on together with a way out is a reviewed update -----------------------------

const W30 = { engines: { 'eve-cyno-api': '^1.30' } };

/** The decision itself, from the staged and the registered manifest only (no grant record field). */
async function puWasmReviewNeeded(): Promise<void> {
  const u = newProfile();
  const g = new GrantStore(path.join(u, 'grants.json'));
  g.load();
  const id = 'dev.example.wrn';
  const m = (v: string, over: Obj = {}) => parseManifest(man(id, v, { ...W30, ...over }));
  const none = emptyGranted();
  const net = m('1.0.0', { permissions: NET }), netW = m('1.1.0', { permissions: NET, wasm: true });
  const gain = [
    wasmGainReviewed(netW, net), wasmGainReviewed(netW, netW), wasmGainReviewed(net, netW),
    wasmGainReviewed(m('1.1.0', { permissions: NOTE, wasm: true }), m('1.0.0', { permissions: NOTE })), wasmGainReviewed(netW, undefined),
  ];
  check('PU-wasm-gained gain with a way out: yes; both have it, a loss, a gain with no way out, no installed manifest: no', J(gain) === J([true, false, false, false, false]), J(gain));
  // The way out counts too. A version with wasm and no way out, followed by one with wasm and a way out, is reviewed: outside code
  // becomes possible at that update. Both versions with wasm and a way out, a way out lost, or wasm lost: no.
  const noteW = m('1.0.0', { permissions: NOTE, wasm: true });
  const reachGain = [
    wasmGainReviewed(m('1.1.0', { permissions: NOTE, wasm: true, contributes: SVC }), noteW), wasmGainReviewed(netW, noteW),
    wasmGainReviewed(m('1.1.0', { permissions: { ...NOTE, optional: { network: ['https://images.evetech.net'] } }, wasm: true }), noteW),
    wasmGainReviewed(m('1.2.0', { permissions: NET, wasm: true }), netW), wasmGainReviewed(m('1.1.0', { permissions: NOTE, wasm: true }), netW), wasmGainReviewed(net, noteW),
  ];
  check('PU-wasm-reach-gained wasm kept and a way out gained (a provided service, a server, an optional server): yes; both with a way out, the way out lost, wasm lost: no',
    J(reachGain) === J([true, true, true, false, false, false]), J(reachGain));
  const ways: [string, Obj][] = [
    ['network', { permissions: { network: ['https://api.example.com'] } }], ['optional network', { permissions: { optional: { network: ['https://images.evetech.net'] } } }],
    ['services', { permissions: { services: { 'dev.example.feed': '^1' } } }], ['provides', { contributes: SVC }], ['ai', { permissions: { ai: true } }],
    ['account', { permissions: { account: true } }],
  ];
  const each = ways.map(([n, over]) => [n, wasmGainReviewed(m('1.1.0', { ...over, wasm: true }), m('1.0.0', over))]);
  const no = [['files', { files: true }], ['fit', { fit: true }], ['notifications', { notifications: true }]].map(([n, p]) => [n, wasmGainReviewed(m('1.1.0', { permissions: p, wasm: true }), m('1.0.0', { permissions: p }))]);
  check('PU-wasm-gained each way out (a server, an optional server, a service, providing one, ai, account) makes a gain reviewed; files, the engine and notifications do not',
    each.every(x => x[1] === true) && no.every(x => x[1] === false), J({ each, no }));
  g.set({ pluginId: id, version: '1.0.0', granted: { ...none, network: ['https://api.example.com'], flags: { ...none.flags, notifications: true } }, decidedAt: '2026-11-01T00:00:00.000Z', provides: false });
  const rn = [reviewNeeded(g, netW, {}, false, false, net), reviewNeeded(g, netW, {}, false, false, netW), reviewNeeded(g, net, {}, false, false, netW), reviewNeeded(g, netW, {})];
  check('PU-wasm-review-needed with the grant unchanged: the gain with a way out needs review; keeping it, losing it, or no installed manifest given (the old call) does not',
    J(rn) === J([true, false, false, false]), J(rn));
  g.set({ pluginId: id, version: '1.0.0', granted: { ...none, flags: { ...none.flags, notifications: true } }, decidedAt: '2026-11-01T00:00:00.000Z', provides: false });
  const svc = m('1.1.0', { permissions: NOTE, wasm: true, contributes: SVC });
  check('PU-wasm-review-needed-reach an update that adds only a provided service (no permission, no reset) to a version with wasm and no way out needs review',
    reviewNeeded(g, svc, {}, false, false, noteW) === true && reviewNeeded(g, svc, {}, false, false, svc) === false, J([reviewNeeded(g, svc, {}, false, false, noteW), reviewNeeded(g, svc, {}, false, false, svc)]));
  // A synthetic wasm plugin with no way out that gains `contributes.services`. Installed: `wasm`, all characters, in-game chat. Staged: the same
  // plus `contributes.services`. wasmReach turns true only through the provided service, so the wasm review is raised; in-game chat is neither a way out for
  // wasmReach nor a 1.33.0 egress path (2026-12-07), so the attestation names `provides` only. This is not Industry's path: its real
  // plugin.json already consumes assets.stock and assets.industry (`permissions.services`), so wasmReach is true before the update and no wasm review is
  // raised (the next case).
  {
    const chatW = m('1.0.0', { permissions: { characters: 'all', logs: ['chatlogs'] }, wasm: true });
    const chatWSvc = m('1.1.0', { permissions: { characters: 'all', logs: ['chatlogs'] }, wasm: true, contributes: SVC });
    const r = { before: wasmReach(chatW), after: wasmReach(chatWSvc), gain: wasmGainReviewed(chatWSvc, chatW), back: wasmGainReviewed(chatW, chatWSvc),
      egressBefore: egressOf(chatW, () => false), egressAfter: egressOf(chatWSvc, () => false) };
    check('PU-wasm-reach-provides-update a staged manifest that adds contributes.services to an installed wasm one without a way out: wasmReach false then true, the gain is reviewed; chat is no egress path',
      J(r) === J({ before: false, after: true, gain: true, back: false, egressBefore: [], egressAfter: ['provides'] }), J(r));
  }
  // Industry's real shape, installed side = plugins/industry/plugin.json as shipped before it served an interface, i.e. without `contributes` (wasm, all characters, assets.stock and assets.industry consumed), then the same with
  // `contributes.services`. wasmReach is true on both sides (the consumed services are a way out), so the update raises no wasm review; to Assets, which serves
  // both interfaces, the consumed services are no egress, so the attestation names `provides` only once Industry serves an interface of its own.
  {
    const ind = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'plugins', 'industry', 'plugin.json'), 'utf8')) as Obj;
    const { contributes: _shippedSince, ...preM9 } = ind;
    const installed = parseManifest(preM9);
    const staged = parseManifest({ ...ind, version: '9.9.9', contributes: SVC });
    const assetsServes = (i: string) => i.startsWith('assets.');
    const r = { shape: [installed.wasm === true, installed.permissions.characters, Object.keys(installed.permissions.services ?? {}).sort()],
      before: wasmReach(installed), after: wasmReach(staged), gain: wasmGainReviewed(staged, installed),
      egressBefore: egressOf(installed, assetsServes), egressAfter: egressOf(staged, assetsServes) };
    check('PU-wasm-reach-industry-real: Industry\'s real manifest (wasm, all characters, assets.stock and assets.industry consumed) gaining contributes.services: wasmReach true then true, no H7 review; egress to Assets [] then [provides]',
      J(r) === J({ shape: [true, 'all', ['assets.industry', 'assets.stock']], before: true, after: true, gain: false, egressBefore: [], egressAfter: ['provides'] }), J(r));
  }
  // The ask of a reviewed gain is never optional-only: Deny ("Keep 1.0.0") keeps the installed version, where an optional-only ask's Not now would apply the update.
  g.set({ pluginId: id, version: '1.0.0', granted: { ...none, flags: { ...none.flags, notifications: true } }, decidedAt: '2026-11-01T00:00:00.000Z', provides: false });
  const withOpt = m('1.1.0', { permissions: { ...NOTE, optional: { network: ['https://images.evetech.net'] } }, wasm: true });
  const seen: Ask[] = [];
  const asker: PermissionPrompter = { ask: async q => { seen.push(q); return { decision: 'deny' }; } };
  const rec0 = J(g.get(id));
  const a = await ensureGrant(g, asker, withOpt, {}, undefined, { recordDeny: false, source: 'market', keep: '1.0.0', wasmGain: true });
  const recA = J(g.get(id));
  await ensureGrant(g, asker, withOpt, {}, undefined, { recordDeny: false, source: 'market', keep: '1.0.0' });
  check('PU-wasm-not-optional-only a reviewed gain whose only other news is an optional item asks with Keep 1.0.0 (not optional-only), and its Deny writes nothing; without the gain the same ask is optional-only',
    a === null && recA === rec0 && seen[0]?.optionalOnly === undefined && seen[0]?.keep === '1.0.0' && seen[1]?.optionalOnly === true && seen[1]?.keep === undefined,
    J({ a: [seen[0]?.optionalOnly, seen[0]?.keep], b: [seen[1]?.optionalOnly, seen[1]?.keep], same: recA === rec0 }));
}

async function puWasmGain(): Promise<void> {
  { // PU-wasm-gain-review: a server before and after, `wasm` new
    const idx = new FakeIndex();
    const u = newProfile();
    const w = world(u, idx);
    const id = 'dev.example.wgain';
    installMarket(w, man(id, '1.0.0', { activationEvents: [], permissions: NET }));
    await boot(w);
    const g0 = w.grants.get(id);
    w.asks.length = 0;
    const list = (): unknown[] => [plist(idx, [man(id, '1.1.0', { ...W30, activationEvents: [], permissions: NET, wasm: true })])];
    await serve(w, { plugins: list() });
    await serve(w, { plugins: list() });
    const r0 = rowOf(w, id);
    check('PU-wasm-gain-review an update that turns wasm on while it can send data out is not applied by itself: listed with review and newPermissions, no prompt, the grant unchanged',
      g0 !== undefined && r0?.review === true && r0.newPermissions === true && r0.identity === undefined && w.reg.manifestOf(id)?.version === '1.0.0' && versionAt(path.join(w.installed, id)) === '1.0.0'
        && w.asks.length === 0 && J(w.grants.get(id)) === J(g0), J({ r0, v: w.reg.manifestOf(id)?.version, asks: w.asks.length }));
    const w2 = world(u, idx);
    await boot(w2);
    check('PU-wasm-gain-review not applied at the next start either', w2.reg.manifestOf(id)?.version === '1.0.0' && w2.asks.length === 0 && rowOf(w2, id)?.review === true,
      J({ v: w2.reg.manifestOf(id)?.version, asks: w2.asks.length, row: rowOf(w2, id) }));
    w2.answer = async () => ({ decision: 'allow' });
    const r = await w2.updates.update(id);
    const a = w2.asks[0];
    const rec = w2.grants.get(id) as unknown as Obj | undefined;
    check('PU-wasm-gain-review Review prompts on the staged manifest (wasm) with the previous grant and Keep 1.0.0, nothing else new; Allow applies it and writes no wasm field',
      updated(r, '1.1.0') && w2.asks.length === 1 && a.staged?.wasm === true && a.keep === '1.0.0' && a.previous?.version === '1.0.0' && a.optionalOnly === undefined
        && a.delta.network.length === 0 && rec !== undefined && !Object.hasOwn(rec, 'wasm') && J(Object.keys(rec).sort()) === J(Object.keys(g0 as unknown as Obj).sort())
        && w2.reg.manifestOf(id)?.wasm === true, J({ r, n: w2.asks.length, a: a && { keep: a.keep, wasm: a.staged?.wasm, opt: a.optionalOnly }, rec }));
    // The view the product builds for that ask (productPromptView): the line marked new.
    const v = productPromptView({ reserve: () => 'pw', manifestOf: x => (x === id ? parseManifest(man(id, '1.0.0', { activationEvents: [], permissions: NET })) : undefined), isViewShown: () => false, colorClass: () => 'c-fit' })(a);
    const wl = v.lines.filter(l => l.kind === 'wasm');
    check('PU-wasm-gain-review the prompt draws the WebAssembly line once, new, with the reach sentence; Unchanged since does not name it',
      v.kind === 'update' && wl.length === 1 && wl[0].new === true && wl[0].detail.includes('could run code it did not ship with') && !v.unchanged.some(l => l.kind === 'wasm'), J(v.lines));
  }
  { // PU-wasm-deny-keeps: Deny is Keep 1.0.0 through the existing path
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.wdeny';
    installMarket(w, man(id, '1.0.0', { activationEvents: [], permissions: NET }));
    await boot(w);
    const g0 = w.grants.get(id);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { ...W30, activationEvents: [], permissions: NET, wasm: true })])] });
    w.asks.length = 0;
    w.answer = async () => ({ decision: 'deny' });
    const k = await w.updates.update(id);
    const g1 = w.grants.get(id);
    check('PU-wasm-deny-keeps Deny keeps 1.0.0: skipped, the staged copy gone, the grant as it was (no deniedVersion, no wasm field)',
      w.asks.length === 1 && w.asks[0].keep === '1.0.0' && k.phase !== 'updated' && (k as PluginUpdateRow).skipped === true && J(stagingLeft(w)) === '[]'
        && J((rawState(w).skipped as Obj | undefined)?.[id]) === '"1.1.0"' && w.reg.manifestOf(id)?.version === '1.0.0' && w.reg.manifestOf(id)?.wasm === undefined
        && J(g1) === J(g0) && g1?.deniedVersion === undefined, J({ k, g1, skipped: rawState(w).skipped }));
  }
  { // PU-wasm-gain-optional: the only other news is an optional server (a way out): reviewed, with Keep, never optional-only
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.wopt';
    installMarket(w, man(id, '1.0.0', { activationEvents: [], permissions: NOTE }));
    await boot(w);
    const g0 = w.grants.get(id);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { ...W30, activationEvents: [], permissions: { ...NOTE, optional: { network: ['https://images.evetech.net'] } }, wasm: true })])] });
    w.asks.length = 0;
    w.answer = async () => ({ decision: 'deny' });
    const k = await w.updates.update(id);
    const a = w.asks[0];
    check('PU-wasm-gain-optional an optional server and wasm: the ask keeps Keep 1.0.0 and is not optional-only; Deny keeps 1.0.0 (skipped), the grant unchanged',
      w.asks.length === 1 && a.optionalOnly === undefined && a.keep === '1.0.0' && (k as PluginUpdateRow).skipped === true && w.reg.manifestOf(id)?.version === '1.0.0'
        && J(w.grants.get(id)) === J(g0), J({ n: w.asks.length, opt: a?.optionalOnly, keep: a?.keep, k, g: w.grants.get(id) }));
  }
  { // PU-wasm-gain-silent: no way out, so the gain alone needs nobody: applied by itself, no prompt
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.wsil';
    installMarket(w, man(id, '1.0.0', { activationEvents: [], permissions: NOTE }));
    await boot(w);
    w.asks.length = 0;
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { ...W30, activationEvents: [], permissions: NOTE, wasm: true })])] });
    await settle(w);
    check('PU-wasm-gain-silent a gain with no way out (notifications only) applies by itself: no prompt, no review, 1.1.0 runs with wasm',
      w.asks.length === 0 && w.reg.manifestOf(id)?.version === '1.1.0' && w.reg.manifestOf(id)?.wasm === true && versionAt(path.join(w.installed, id)) === '1.1.0',
      J({ asks: w.asks.length, v: w.reg.manifestOf(id)?.version, row: rowOf(w, id) }));
  }
  { // PU-wasm-two-step: v2 turns wasm on with no way out (silent), v3 adds only a provided service: reviewed; Deny keeps v2
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.wtwo';
    installMarket(w, man(id, '1.0.0', { activationEvents: [], permissions: NOTE }));
    await boot(w);
    w.asks.length = 0;
    const v2 = man(id, '1.1.0', { ...W30, activationEvents: [], permissions: NOTE, wasm: true });
    await serve(w, { plugins: [plist(idx, [v2])] });
    await settle(w);
    const step2 = { asks: w.asks.length, v: w.reg.manifestOf(id)?.version, wasm: w.reg.manifestOf(id)?.wasm };
    const g2 = w.grants.get(id);
    await serve(w, { plugins: [plist(idx, [man(id, '1.2.0', { ...W30, activationEvents: [], permissions: NOTE, wasm: true, contributes: SVC }), v2])] });
    await settle(w);
    const r3 = rowOf(w, id);
    check('PU-wasm-two-step wasm with no way out applies by itself; the next version that only provides a service waits for review (newPermissions), no prompt on its own',
      step2.asks === 0 && step2.v === '1.1.0' && step2.wasm === true && r3?.review === true && r3.newPermissions === true && w.asks.length === 0 && w.reg.manifestOf(id)?.version === '1.1.0'
        && versionAt(path.join(w.installed, id)) === '1.1.0', J({ step2, r3, asks: w.asks.length, v: w.reg.manifestOf(id)?.version }));
    w.answer = async () => ({ decision: 'deny' });
    const k = await w.updates.update(id);
    const a = w.asks[0];
    const v = a ? productPromptView({ reserve: () => 'p2', manifestOf: x => w.reg.manifestOf(x), isViewShown: () => false, colorClass: () => 'c-fit' })(a) : undefined;
    const wl = v?.lines.filter(l => l.kind === 'wasm') ?? [];
    check('PU-wasm-two-step Review asks with Keep 1.1.0 (no optional-only ask), the line new with the reach sentence; Deny keeps 1.1.0 (skipped), the grant unchanged',
      w.asks.length === 1 && a.keep === '1.1.0' && a.optionalOnly === undefined && wl.length === 1 && wl[0].new === true && wl[0].detail.includes('could run code it did not ship with')
        && (k as PluginUpdateRow).skipped === true && w.reg.manifestOf(id)?.version === '1.1.0' && J(w.grants.get(id)) === J(g2),
      J({ n: w.asks.length, keep: a?.keep, opt: a?.optionalOnly, wl, k, v: w.reg.manifestOf(id)?.version }));
  }
  { // PU-wasm-not-now: wasm with no way out, then an optional server only: the ask is not optional-only, so no Not now applies the way out
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.wnow';
    installMarket(w, man(id, '1.0.0', { ...W30, activationEvents: [], permissions: NOTE, wasm: true }));
    await boot(w);
    const g0 = w.grants.get(id);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0', { ...W30, activationEvents: [], permissions: { ...NOTE, optional: { network: ['https://images.evetech.net'] } }, wasm: true })])] });
    w.asks.length = 0;
    w.answer = async () => ({ decision: 'deny' });
    const k = await w.updates.update(id);
    const a = w.asks[0];
    check('PU-wasm-not-now an optional server added to a version with wasm and no way out: Keep 1.0.0, not optional-only; Deny keeps 1.0.0 (skipped), the grant unchanged',
      w.asks.length === 1 && a.optionalOnly === undefined && a.keep === '1.0.0' && (k as PluginUpdateRow).skipped === true && w.reg.manifestOf(id)?.version === '1.0.0' && J(w.grants.get(id)) === J(g0),
      J({ n: w.asks.length, opt: a?.optionalOnly, keep: a?.keep, k, v: w.reg.manifestOf(id)?.version }));
  }
  { // PU-wasm-reach-back: wasm and a server, v2 drops the server (applies by itself), v3 adds it back: reviewed against v2, the line new
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.wback';
    installMarket(w, man(id, '1.0.0', { ...W30, activationEvents: [], permissions: NET, wasm: true }));
    await boot(w);
    w.asks.length = 0;
    const v2 = man(id, '1.1.0', { ...W30, activationEvents: [], permissions: NOTE, wasm: true });
    await serve(w, { plugins: [plist(idx, [v2])] });
    await settle(w);
    const step2 = { asks: w.asks.length, v: w.reg.manifestOf(id)?.version };
    await serve(w, { plugins: [plist(idx, [man(id, '1.2.0', { ...W30, activationEvents: [], permissions: NET, wasm: true }), v2])] });
    await settle(w);
    const r3 = rowOf(w, id);
    w.answer = async () => ({ decision: 'allow' });
    const r = await w.updates.update(id);
    const a = w.asks[0];
    const v = a ? productPromptView({ reserve: () => 'p3', manifestOf: x => (x === id ? parseManifest(v2) : undefined), isViewShown: () => false, colorClass: () => 'c-fit' })(a) : undefined;
    const wl = v?.lines.filter(l => l.kind === 'wasm') ?? [];
    check('PU-wasm-reach-back dropping the server applies by itself; adding it back is reviewed, the line new; Allow applies 1.2.0',
      step2.asks === 0 && step2.v === '1.1.0' && r3?.review === true && w.asks.length === 1 && wl.length === 1 && wl[0].new === true && updated(r, '1.2.0'),
      J({ step2, r3, n: w.asks.length, wl, r }));
  }
  { // PU-wasm-keep and PU-wasm-loss: both versions have it, or the new one drops it: nothing to review
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const keep = 'dev.example.wkeep', loss = 'dev.example.wloss';
    installMarket(w, man(keep, '1.0.0', { ...W30, activationEvents: [], permissions: NET, wasm: true }));
    installMarket(w, man(loss, '1.0.0', { ...W30, activationEvents: [], permissions: NET, wasm: true }));
    await boot(w);
    w.asks.length = 0;
    await serve(w, { plugins: [plist(idx, [man(keep, '1.1.0', { ...W30, activationEvents: [], permissions: NET, wasm: true })]), plist(idx, [man(loss, '1.1.0', { ...W30, activationEvents: [], permissions: NET })])] });
    await settle(w);
    check('PU-wasm-keep an update of a plugin that had wasm and keeps it, and one that drops it, apply by themselves (no prompt)',
      w.asks.length === 0 && w.reg.manifestOf(keep)?.version === '1.1.0' && w.reg.manifestOf(keep)?.wasm === true && w.reg.manifestOf(loss)?.version === '1.1.0' && w.reg.manifestOf(loss)?.wasm === undefined,
      J({ asks: w.asks.length, keep: w.reg.manifestOf(keep)?.version, loss: w.reg.manifestOf(loss)?.version, rows: showRows(w.updates.view()) }));
  }
}

// ---- PU-state-busy ------------------------------------------------------------------------------------------

/**
 * state.json held by another process (Windows) when the updates read it at a start is no `{}`: a staged update it names is neither forgotten
 * nor written over by the next staged entry; the next look reads the file again.
 */
async function puStateBusy(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const a = 'dev.example.sba', b = 'dev.example.sbb';
  installMarket(w, man(a, '1.0.0'));
  installMarket(w, man(b, '1.0.0'));
  await boot(w);
  const listings = (): unknown[] => [plist(idx, [man(a, '1.1.0'), man(a, '1.0.0')]), plist(idx, [man(b, '1.0.0')])];
  await serve(w, { plugins: listings() }); // a: staged while it runs
  const dirA = (stagedOf(w)[a] as Obj | undefined)?.dir;
  const busy = { on: true };
  const real = new MarketStateFile(path.join(u, 'market', 'state.json'));
  const held = new MarketStateFile(path.join(u, 'market', 'state.json'), {
    win32: true, sleep: () => {}, readFileSync: (f, enc) => { if (busy.on) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); },
  });
  const w2 = world(u, idx, { state: { read: () => held.read(), patch: (p: Parameters<MarketStateFile['patch']>[0]) => (busy.on ? false : real.patch(p)) } as unknown as MarketStateFile });
  await boot(w2); // the updates read state.json while it is held
  busy.on = false;
  await serve(w2, { plugins: [plist(idx, [man(a, '1.1.0'), man(a, '1.0.0')]), plist(idx, [man(b, '1.1.0'), man(b, '1.0.0')])] }); // b: staged now
  const st = stagedOf(w2);
  check('PU-state-busy a staged update state.json names is kept through a busy read: the same staged folder, not fetched again, and the next entry is written beside it',
    typeof dirA === 'string' && (st[a] as Obj | undefined)?.dir === dirA && Object.hasOwn(st, b) && !w2.downloads.some(x => x.includes(`${a}-1.1.0`)),
    J({ dirA, staged: st, downloads: w2.downloads }));
}

// ---- PU-staged-identity ------------------------------------------------------------------------------

/** The folder replaced by a copy of itself: the same files, another inode (a restore, a sync tool, another process). */
function recopy(dir: string): void {
  const tmp = `${dir}.copy`;
  fs.cpSync(dir, tmp, { recursive: true });
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
}

/** A staged folder is swapped in only while it is the folder that was staged and checked (state.json `dev`/`ino`), at a start and on Update. */
async function puStagedIdentity(): Promise<void> {
  {
    const idx = new FakeIndex();
    const u = newProfile();
    const w = world(u, idx);
    const id = 'dev.example.sid';
    installMarket(w, man(id, '1.0.0'));
    await boot(w);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] }); // staged while it runs
    const rel = (stagedOf(w)[id] as Obj | undefined)?.dir as string | undefined;
    if (rel) recopy(path.join(w.staging, ...rel.split('/')));
    const w2 = world(u, idx);
    await boot(w2);
    check('PU-staged-identity at a start: a staged folder that is not the one staged (another inode) is not swapped in; the entry and its folder go (fetched again later)',
      typeof rel === 'string' && versionAt(path.join(w2.installed, id)) === '1.0.0' && w2.starts.includes(`${id}@1.0.0`) && !w2.starts.includes(`${id}@1.1.0`)
        && w2.records.get(id)?.version === '1.0.0' && w2.notices.length === 0 && (stagedOf(w2)[id] as Obj | undefined)?.dir !== rel && !fs.existsSync(path.join(w2.staging, rel.split('/')[0])),
      J({ rel, at: versionAt(path.join(w2.installed, id)), starts: w2.starts, rec: w2.records.get(id)?.version, staged: stagedOf(w2) }));
  }
  {
    const idx = new FakeIndex();
    const w = world(newProfile(), idx);
    const id = 'dev.example.sid2';
    installMarket(w, man(id, '1.0.0'));
    w.updates.setAuto(false);
    await boot(w);
    await serve(w, { plugins: [plist(idx, [man(id, '1.1.0')])] });
    const closing = deferred<void>();
    w.stopHold.set(id, closing.p); // the page takes its time to close: the swap waits inside replaceFiles
    const run = w.updates.update(id);
    const stopped = await waitFor(() => w.order.includes(`page:${id}`), 2000);
    const rel = (stagedOf(w)[id] as Obj | undefined)?.dir as string | undefined;
    if (rel) recopy(path.join(w.staging, ...rel.split('/')));
    w.stopHold.delete(id);
    closing.resolve();
    const r = await run;
    await settle(w);
    check('PU-staged-identity on Update: a staged folder replaced after it was staged is not swapped in; the old version runs again',
      stopped && typeof rel === 'string' && r.phase === 'failed' && versionAt(path.join(w.installed, id)) === '1.0.0' && w.reg.manifestOf(id)?.version === '1.0.0'
        && w.reg.state(id) === 'running' && w.records.get(id)?.version === '1.0.0', J({ stopped, rel, r, at: versionAt(path.join(w.installed, id)), st: w.reg.state(id) }));
  }
}

// ---- the log ----------------------------------------------------------------------------------------------------------------------

function puLogs(): void {
  const bad = logLines.filter(l => l.includes(root) || l.includes(os.homedir()) || /https?:\/\//.test(l));
  check('PU-logs no log line carries a path, the home directory or a URL', bad.length === 0, J(bad.slice(0, 5)));
  check('PU-logs the update lines are there', logLines.some(l => /^MARKET update_applied dev\.example\.[a-z0-9]+ \d/.test(l)) && logLines.some(l => /^MARKET update_kept dev\.example\.[a-z0-9]+ \d/.test(l)),
    J(logLines.filter(l => l.startsWith('MARKET update')).slice(0, 8)));
}

// ---- main -------------------------------------------------------------------------------------------------------------------------

const runA = async (name: string, f: () => Promise<void> | void): Promise<void> => {
  try { await f(); } catch (e) { check(`${name} ran`, false, `threw ${codeOf(e)} ${String((e as Error)?.stack ?? e)}`.slice(0, 600)); }
};
async function main(): Promise<void> {
  void revocationAmong;
  await runA('PU-select', puSelect);
  await runA('PU-plain-stopped', puPlainStopped);
  await runA('PU-plain-running', puPlainRunning);
  await runA('PU-auto-off', puAutoOff);
  await runA('PU-review', puReview);
  await runA('PU-reset-review', puResetReview);
  await runA('PU-newer-clears-skip', puNewerClearsSkip);
  await runA('PU-prompt-queue', puPromptQueue);
  await runA('PU-activate-during-swap', puActivateDuringSwap);
  await runA('PU-swap-refused-rollback', puSwapRefused);
  await runA('PU-crash', puCrash);
  await runA('PU-bundled-and-gate', puBundledAndGate);
  await runA('PU-gate-bad-index', puGateBadIndex);
  await runA('PU-revoked', puRevoked);
  await runA('PU-uninstall-race', puUninstallRace);
  await runA('PU-journal-held', puJournalHeld);
  await runA('PU-journal-repair-held', puJournalRepairHeld);
  await runA('PU-plain-waits-prompt', puPlainWaitsPrompt);
  await runA('PU-revoked-during-prompt', puRevokedDuringPrompt);
  await runA('PU-stale-answer', puStaleAnswer);
  await runA('PU-review-waits-at-start', puReviewWaitsAtStart);
  await runA('PU-theme', puTheme);
  await runA('SRC-firstparty-update', srcFirstPartyUpdate);
  await runA('SRC-firstparty-staged', srcFirstPartyStaged);
  await runA('SRC-theme-update-official-only', srcThemeUpdateOfficialOnly);
  await runA('SRC-update-bound-no-switch', srcUpdateBoundNoSwitch);
  await runA('SRC-update-removed-source', srcUpdateRemovedSource);
  await runA('SRC-prompt-index', srcPromptIndex);
  await runA('SRC-archive-fresh', srcArchiveFresh);
  await runA('SRC-archive-fresh-staged', srcArchiveFreshStaged);
  await runA('SRC-archive-fresh-install', srcArchiveFreshInstall);
  await runA('SRC-archive-fresh-window', srcArchiveFreshWindow);
  await runA('SRC-archive-fresh-prompt', srcArchiveFreshPrompt);
  await runA('PU-official-cached-archive', puOfficialCachedArchive);
  await runA('PU-catalog-only', puCatalogOnly);
  await runA('PU-rows', puRows);
  await runA('HU-updates', huUpdates);
  await runA('PU-review-needed', puReviewNeeded);
  await runA('PU-start-refused', puStartRefused);
  await runA('PU-refused-live', puRefusedLive);
  await runA('PU-background-review', puBackgroundReview);
  await runA('PU-identity', puIdentity);
  await runA('PU-start-switches', puStartSwitches);
  await runA('PU-check-switch', puCheckSwitch);
  await runA('PU-repair', puRepair);
  await runA('PU-plain-review-in-swap', puPlainReviewInSwap);
  await runA('PU-update-twice', puUpdateTwice);
  await runA('PU-crash-more', puCrashMore);
  await runA('PU-crash-first-party', puCrashFirstParty);
  await runA('PU-repair-waits', puRepairWaits);
  await runA('PU-repair-notice', puRepairNotice);
  await runA('PU-repair-legacy', puRepairLegacy);
  await runA('PU-mark-unsaved', puMarkUnsaved);
  await runA('PU-reviewed-undo', puReviewedUndo);
  await runA('PU-state-busy', puStateBusy);
  await runA('PU-staged-identity', puStagedIdentity);
  await runA('PU-opt', puOptionalReview);
  await runA('PU-lan', puLocalNetwork);
  await runA('PU-wasm-review-needed', puWasmReviewNeeded);
  await runA('PU-wasm-gain', puWasmGain);
  puLogs();
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* the OS cleans the temp folder */ }
  suite.end();
  process.exit();
}
void main();
