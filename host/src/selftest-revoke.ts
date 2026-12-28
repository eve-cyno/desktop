// Node-only self-test of revocation: node dist/selftest-revoke.js
// The real index client (market/client.ts: verification, the cache, anti-rollback, expiry), Revocations (market/revocation.ts), the plugin
// registry (loader.ts), the grant store, the theme packages and the appearance service, the installer and the home model, over throwaway
// profiles. The index is served by a fake fetch from memory (heads signed here with the committed TEST index key, at the product prefix): no
// socket is opened. The clock is a fake; the client's timers are never armed (checks run through checkNow). The registry's runtime and egress
// proxies are fakes that record their stops in one order. The registry side alone (the hook, the cause, setEnabled): selftest-loader.ts RV-*.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { blake2b512 } from './blake2b';
import { parsePublicKey, type MinisignKey } from './minisign';
import type { downloadVerified, fetchBounded, FetchResult } from './fetchbounded';
import { INDEX_URL, MARKET_URL_PREFIX } from './market/indexformat';
import { MarketClient, MarketStateFile } from './market/client';
import { READ_TRIES, type ReadIO } from './atomicfile';
import { Revocations } from './market/revocation';
import type { RevocationDeps, RevocationSources } from './market/revocation';
import type { Catalog } from './market/indexformat';
import type { Held, InstallGate } from './market/client';
import { listingAdmit, revocationSources, revocationThemes } from './market/wire';
import { Installer } from './market/installer';
import type { InstallState } from './market/installer';
import { InstallRecords, dirIdentity } from './market/records';
import { MarketSources, SourceStore, sourceKeyInfo, sourcesDamagedNotice, sourcesFile } from './market/sources';
import type { PrivateSource, SourceStoreIO } from './market/sources';
import { SourcePlugins, sourceHoldOf } from './market/sourceplugins';
import { revokedNotice } from './hostnotices';
import { PluginRegistry } from './loader';
import type { Runtime } from './loader';
import { Contributions } from './contributions';
import { ServiceBroker } from './services';
import { GrantStore, emptyGranted } from './grants';
import type { PermissionPrompter } from './grants';
import { PluginPrefs } from './pluginprefs';
import { parseManifest } from './manifest';
import { storageFor } from './storage';
import { HomeModel } from './hostui/home';
import { pluginRows } from './hostui/settings-plugins';
import { isRemovable } from './paths';
import { ThemePackages } from './themes/packages';
import { AppearanceStore } from './themes/appearancestore';
import { AppearanceService } from './themes/service';
import { selftest } from './selfcheck';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'revoke-'));
const suite = selftest('revoke');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.split(root).join('<tmp>').slice(0, 900) : ''}`);
};
process.on('uncaughtException', e => { console.log(`FAIL uncaught: ${(e as Error).message}`); process.exit(1); });
process.on('unhandledRejection', e => { console.log(`FAIL unhandled: ${String(e)}`); process.exit(1); });
const J = JSON.stringify;
const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
const tick = () => new Promise<void>(r => setImmediate(r));
const ticks = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };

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

// ---- writes refused on demand: the temp file of state.json or catalog.json (atomicfile.ts `<file>.<pid>.<hex>.tmp`) ------------------
const refuse = { state: false, catalog: false };
{
  const fsMod = require('node:fs') as { openSync: (...a: unknown[]) => number };
  const realOpen = fsMod.openSync;
  fsMod.openSync = function (this: unknown, ...a: unknown[]): number {
    const base = typeof a[0] === 'string' ? path.basename(a[0]) : '';
    if ((refuse.state && /^state\.json\.\d+\.[0-9a-f]+\.tmp$/.test(base)) || (refuse.catalog && /^catalog\.json\.\d+\.[0-9a-f]+\.tmp$/.test(base))) throw Object.assign(new Error('refused'), { code: 'EACCES' });
    return realOpen.apply(this, a);
  };
}

// ---- the index: a signer with the committed TEST index key and a fake fetch serving the newest published head ----------------------
const KEYS_DIR = path.resolve(__dirname, '..', 'test', 'keys');
function testIndexSigner(): { key: MinisignKey; sign(data: Buffer, trusted: string): string } {
  const body = Buffer.from(fs.readFileSync(path.join(KEYS_DIR, 'test-index.key'), 'utf8').split(/\r?\n/)[1], 'base64');
  const id = body.subarray(54, 62), seed = body.subarray(62, 94), pub = body.subarray(94, 126);
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: pub.toString('base64url') }, format: 'jwk' });
  return {
    key: parsePublicKey(fs.readFileSync(path.join(KEYS_DIR, 'test-index.pub'), 'utf8')),
    sign(data, trusted) {
      const sig = crypto.sign(null, blake2b512(data), priv), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), priv);
      return ['untrusted comment: signature from selftest-revoke (TEST key)', Buffer.concat([Buffer.from('ED'), Buffer.from(id), sig]).toString('base64'),
        `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
    },
  };
}
const INDEX = testIndexSigner();
const P = MARKET_URL_PREFIX;
const DAY = 86_400_000;
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
type Rev = { id: string; versions: '*' | string[]; reason: string; date: string };
const rev = (id: string, versions: '*' | string[] = '*', reason = 'Sends chat logs to a third party'): Rev => ({ id, versions, reason, date: '2026-10-22' });

/** A private source's own index key, made in the run (the source store refuses the product and TEST keys); `line` is its public key line. */
function throwawaySigner(): { key: MinisignKey; line: string; sign(data: Buffer, trusted: string): string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = crypto.randomBytes(8);
  const line = Buffer.concat([Buffer.from('Ed', 'latin1'), id, Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')]).toString('base64');
  return {
    key: parsePublicKey(line), line,
    sign(data, trusted) {
      const sig = crypto.sign(null, blake2b512(data), privateKey), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), privateKey);
      return ['untrusted comment: selftest-revoke (a private source)', Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64'), `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
    },
  };
}
const BRASK = 'https://plugins.brask.example/eve-cyno/';

/** The official index (the defaults), or a private source's under its own prefix and key (world() reads it through MarketSources). */
class FakeIndex {
  private head: Buffer | null = null;
  private sig = '';
  private readonly cats = new Map<string, Buffer>();
  offline = false;
  requests = 0;
  constructor(readonly prefix: string = P, readonly signer: { sign(data: Buffer, trusted: string): string; line?: string } = INDEX) {}
  get url(): string { return `${this.prefix}index.json`; }
  /** Serves a new head (signed, the comment of its `generated`) naming a catalog of these plugins and revocations; the catalog's SHA-256. */
  publish(o: { generated: number; expiresIn?: number; plugins?: unknown[]; revoked?: Rev[]; schema?: number }): string {
    const generated = stamp(o.generated);
    const cat = Buffer.from(J({ schema: o.schema ?? 1, generated, plugins: o.plugins ?? [], revoked: o.revoked ?? [] }), 'utf8');
    const s = sha(cat);
    this.cats.set(s, cat);
    this.head = Buffer.from(J({ schema: 1, generated, expires: stamp(o.generated + (o.expiresIn ?? 60 * DAY)), catalog: { url: `${this.prefix}catalog/${s}.json`, sha256: s, size: cat.length } }), 'utf8');
    this.sig = this.signer.sign(this.head, `eve-cyno-index v1 ${generated}`);
    return s;
  }
  readonly fetch = (async (url: string, o: { maxBytes: number }): Promise<FetchResult> => {
    this.requests++;
    if (this.offline) return { ok: false, error: 'offline' };
    if (url === this.url) return this.head ? { ok: true, status: 200, body: this.head, etag: null } : { ok: false, error: 'http_status', status: 404 };
    if (url === `${this.url}.minisig`) return { ok: true, status: 200, body: Buffer.from(this.sig, 'utf8'), etag: null };
    const m = /\/catalog\/([0-9a-f]{64})\.json$/.exec(url);
    const c = m ? this.cats.get(m[1]) : undefined;
    if (c) return c.length > o.maxBytes ? { ok: false, error: 'too_large' } : { ok: true, status: 200, body: c, etag: null };
    return { ok: false, error: 'http_status', status: 404 };
  }) as unknown as typeof fetchBounded;
}

// ---- a profile: plugins on disk, and every part main.ts wires, over one userData (a "restart" is a new World on the same folder) -------

const T0 = Date.parse('2026-10-26T12:00:00Z');
let clock = T0;
type Obj = Record<string, unknown>;
const base = (id: string, over: Obj = {}): Obj => ({ id, name: `Plugin ${id.split('.').pop()}`, version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', activationEvents: ['onStartup'], ...over });
function writePlugin(rootDir: string, m: Obj): string {
  const dir = path.join(rootDir, m.id as string);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), J(m));
  fs.writeFileSync(path.join(dir, 'index.html'), '<p>x</p>');
  return dir;
}
type Answer = { decision: 'allow' | 'deny' };
type World = {
  userData: string; bundled: string; installed: string; idx: FakeIndex; reg: PluginRegistry; client: MarketClient; revs: Revocations;
  order: string[]; starts: string[]; notices: { title: string; body: string }[]; resets: string[]; grants: GrantStore; prefs: PluginPrefs;
  contributions: Contributions; services: ServiceBroker; packages: ThemePackages; store: AppearanceStore; svc: AppearanceService; state: MarketStateFile;
  asks: string[]; ask: (req: { plugin: { id: string } }) => Promise<Answer>; changes: number;
  /** `world(..., { priv })`: the install records and one private source, wired as main.ts wires them. */
  records: InstallRecords; ms?: MarketSources; src?: PrivateSource;
  /** The source store and the source plugins (the registry's `sourceHold`), wired as main.ts wires them. */
  sources?: SourceStore; sp?: SourcePlugins;
};
let seq = 0;
/** The revocations' sources with the binding read as not known while `busy.on` (WorldOptions.bindingBusy); unchanged without `busy`. */
const bindingOf = (s: RevocationSources, busy?: { on: boolean }): RevocationSources => (busy ? { ...s, boundSource: id => (busy.on ? 'busy' : s.boundSource(id)) } : s);
const newProfile = (): string => { const u = path.join(root, `p${++seq}`, 'electron'); fs.mkdirSync(u, { recursive: true }); return u; };
/**
 * `later`: the retry timers of the source plugins and of the revocations (a test fires them by hand); `revLater` the revocations' own instead.
 * Absent, the source plugins keep the real 5 s timer (unref'd) and the revocations' retry is never armed. `bindingBusy`: while `on`, the
 * revocations read every plugin's binding as not known (records.ts `busy`; the source plugins still read the records).
 */
type WorldOptions = {
  themes?: RevocationDeps['themes']; stateIO?: ReadIO; priv?: FakeIndex; recordsRead?: ReadIO; storeIO?: SourceStoreIO; addSource?: boolean;
  later?: (fn: () => void, ms: number) => () => void; revLater?: (fn: () => void, ms: number) => () => void; bindingBusy?: { on: boolean };
  /** The name the private source is added under (default Brask Logistics); `wrapSources` changes what the revocations read of the sources. */
  sourceName?: string; wrapSources?: (s: RevocationSources) => RevocationSources;
};
function world(userData: string, idx: FakeIndex, o: WorldOptions = {}): World {
  const bundled = path.join(userData, '..', 'bundled'), installed = path.join(userData, 'plugins', 'installed');
  fs.mkdirSync(bundled, { recursive: true }); fs.mkdirSync(installed, { recursive: true });
  const w = { userData, bundled, installed, idx, order: [], starts: [], notices: [], resets: [], asks: [], changes: 0 } as unknown as World;
  w.ask = async () => ({ decision: 'allow' });
  w.grants = new GrantStore(path.join(userData, 'grants.json'));
  w.grants.load();
  w.prefs = new PluginPrefs(path.join(userData, 'plugin-prefs.json'));
  w.contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: (id, command) => w.reg.activate(id, { command }) });
  w.services = new ServiceBroker({ activate: (id, iface) => w.reg.activate(id, { service: iface }), validate: async () => ({ ok: true }) });
  const live = new Set<string>();
  const runtime: Runtime = {
    start: async s => { w.starts.push(s.id); live.add(s.id); }, isReady: id => live.has(id), whenReady: async () => {}, send: () => {},
    stop: id => { w.order.push(`page:${id}`); live.delete(id); },
  };
  const prompter: PermissionPrompter = { ask: async req => { w.asks.push(req.plugin.id); return w.ask(req); } };
  w.reg = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
    dirs: () => [bundled, installed], installedDir: installed, grants: w.grants, prompter, services: w.services, contributions: w.contributions, runtime, prefs: w.prefs,
    proxyFactory: id => ({ start: async () => 1, stop: () => { w.order.push(`proxy:${id}`); }, watch: () => {} }),
    egress: () => ({ mode: 'allow', watches: [] }),
    resetPlugin: async id => { w.resets.push(id); },
    revoked: (id, v) => w.revs.revocationOf(id, v) !== null, // main.ts: the same hook, late-bound
    sourceHold: id => (w.sp ? w.sp.holdOf(id) : sourceHoldOf(id, { records: w.records })), // main.ts: before the sources are made, a private record is held
  });
  w.client = new MarketClient({
    dir: path.join(userData, 'market'), keys: [INDEX.key], indexUrl: INDEX_URL, prefix: P, allowLoopbackHttp: false, userAgent: 'EVE-Cyno/0.9.0',
    fetch: idx.fetch, checkOn: () => true, now: () => clock, later: () => () => {}, admit: listingAdmit,
  });
  w.records = new InstallRecords(path.join(userData, 'market', 'installed.json'), o.recordsRead ? { read: o.recordsRead } : {});
  if (o.priv) {
    const priv = o.priv;
    const store = new SourceStore(sourcesFile(userData), { testBuild: false, officialPrefix: P, onDamaged: n => { w.notices.push(n); }, ...(o.storeIO ? { io: o.storeIO } : {}) });
    w.sources = store;
    w.src = store.list().find(x => x.indexUrl === priv.url) ?? (o.addSource === false ? undefined : store.add({ name: o.sourceName ?? 'Brask Logistics', indexUrl: priv.url, keys: [priv.signer.line!] }));
    w.ms = new MarketSources({
      official: w.client, store, dir: path.join(userData, 'market'), testBuild: false, userAgent: 'EVE-Cyno/0.9.0', checkOn: () => true, now: () => clock, later: () => () => {},
      fetch: priv.fetch, download: (async () => ({ ok: false, error: 'http_status' })) as unknown as typeof downloadVerified, admit: listingAdmit,
      boundSource: id => { const b = w.records.boundSource(id); if (b === 'busy') throw new Error('busy'); return b; },
    });
    w.ms.sync();
    w.sp = new SourcePlugins({ store, records: w.records, sources: w.ms, adopt: (from, to, ids) => w.revs.adopt(from, to, ids), apply: () => w.revs.apply(), ...(o.later ? { later: o.later } : {}) });
  }
  const ms = w.ms;
  w.store = new AppearanceStore(path.join(userData, 'appearance.json'));
  w.store.load();
  w.packages = new ThemePackages({ addedDir: path.join(userData, 'themes'), bundledDir: path.resolve(__dirname, '..', 'themes'), bundledOn: () => w.store.get().bundled, log: () => {} });
  w.packages.load();
  w.svc = new AppearanceService({ store: w.store, packages: w.packages });
  w.state = new MarketStateFile(path.join(userData, 'market', 'state.json'), o.stateIO);
  w.revs = new Revocations({
    client: w.client, registry: w.reg, themes: o.themes ?? revocationThemes(() => ({ packages: w.packages, service: w.svc })), state: w.state,
    notice: n => { w.notices.push(n); }, nameOf: id => w.reg.manifestOf(id)?.name ?? 'A plugin', later: o.revLater ?? o.later ?? (() => () => {}),
    ...(ms ? { sources: (o.wrapSources ?? (s => s))(bindingOf(revocationSources(ms, w.records), o.bindingBusy)) } : {}), // main.ts: the same wiring
  });
  w.revs.onChange(() => { w.changes++; });
  return w;
}
/** A start as main.ts makes it: the cache verified, the plugins registered (a cached revocation applies at registration), then apply(). */
async function boot(w: World): Promise<void> {
  if (w.ms) w.ms.load(); else w.client.load(); // MarketSources.load: the official cache first, then every source's
  const all = w.reg.startAll();
  w.revs.apply();
  await all;
  await ticks();
}
const stateOf = (w: World, id: string): string => `${w.reg.state(id) ?? 'none'}/${w.reg.disabledBy(id) ?? '-'}`;
const rawState = (w: World): Obj => { try { return JSON.parse(fs.readFileSync(path.join(w.userData, 'market', 'state.json'), 'utf8')) as Obj; } catch { return {}; } };

// ---- the tests ------------------------------------------------------------------------------------------------------------------

async function rvRunning(): Promise<void> {
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.jf';
  writePlugin(w.installed, base(id, { name: 'JF Transport', permissions: { network: ['https://api.example.com'] } }));
  writePlugin(w.installed, base('dev.example.other'));
  storageFor(u, parseManifest(JSON.parse(fs.readFileSync(path.join(w.installed, id, 'plugin.json'), 'utf8'))), emptyGranted()).replaceAll({ kept: 'data' });
  idx.publish({ generated: clock - 3_600_000 });
  await boot(w);
  const s0 = await w.client.checkNow();
  const wasRunning = w.reg.state(id) === 'running' && w.reg.state('dev.example.other') === 'running';
  w.order.length = 0;
  clock += 60_000;
  idx.publish({ generated: clock - 1000, revoked: [rev(id, ['1.0.0'])] });
  const s1 = await w.client.checkNow();
  const order = w.order.join();
  const n = w.notices;
  check('RV-running', s0.phase === 'ok' && s1.phase === 'ok' && wasRunning && stateOf(w, id) === 'disabled/revoked' && w.reg.state('dev.example.other') === 'running'
    && order.startsWith(`proxy:${id}`) && order.includes(`page:${id}`) && n.length === 1 && n[0].title === 'JF Transport was revoked by the marketplace and disabled'
    && n[0].body === 'Its data stays on this computer. Remove it, or keep it disabled until a fixed version is published.' && J(n[0]) === J(revokedNotice('JF Transport')),
    `${s0.phase} ${s1.phase} ${stateOf(w, id)} order=${order} notices=${J(n)}`);
  const m = w.reg.manifestOf(id)!;
  const kept = storageFor(u, m, emptyGranted()).snapshot() as Obj;
  check('RV-data-stays', w.resets.length === 0 && kept.kept === 'data' && w.grants.get(id) !== undefined && fs.existsSync(path.join(w.installed, id, 'plugin.json')),
    `resets=${w.resets.join()} kept=${J(kept)} grant=${w.grants.get(id) !== undefined}`);
  const st = rawState(w);
  check('RV-state-recorded', J((st.notifiedRevoked as Obj | undefined)?.[id]) === '"1.0.0"' && J(((st.revocations as Obj | undefined)?.list as Obj | undefined)?.[id]) === J({ versions: ['1.0.0'], reason: 'Sends chat logs to a third party', date: '2026-10-22' }),
    J(st));
  check('RV-revocation-of', w.revs.revocationOf(id, '1.0.0')?.reason === 'Sends chat logs to a third party' && w.revs.revocationOf(id, '1.0.1') === null && w.revs.revocationOf('dev.example.other', '1.0.0') === null);
  check('RV-on-change', w.changes >= 1, String(w.changes));

  // RV-notice-once: a second refresh (a re-signed head naming the same revocation) and a restart post no second notice.
  clock += 60_000;
  idx.publish({ generated: clock - 1000, revoked: [rev(id, ['1.0.0'])] });
  await w.client.checkNow();
  w.revs.apply();
  const again = w.notices.length;
  const w2 = world(u, idx);
  const reqs = idx.requests;
  // boot() by hand: the state right after the registration (startAll registers synchronously), before apply() runs. The registry's own
  // check at registration (the hook) holds the plugin back, not the apply() that follows it.
  w2.client.load();
  const all2 = w2.reg.startAll();
  const atRegister = stateOf(w2, id);
  w2.revs.apply();
  await all2;
  await ticks();
  check('RV-notice-once', again === 1 && w2.notices.length === 0 && stateOf(w2, id) === 'disabled/revoked', `${again} ${w2.notices.length} ${stateOf(w2, id)}`);
  // RV-cached-before-start: at that restart (the cache only, no request) the revoked plugin was never started, its neighbour was.
  check('RV-cached-before-start', atRegister === 'disabled/revoked' && !w2.starts.includes(id) && w2.starts.includes('dev.example.other') && w2.asks.length === 0 && idx.requests === reqs
    && w2.client.state().held !== null, `atRegister=${atRegister} starts=${w2.starts.join()} asks=${w2.asks.join()}`);
  // RV-enable-refused through the product's parts: Enable is not_permitted while the cached revocation holds.
  const code = await w2.reg.setEnabled(id, true).then(() => 'ok', e => String((e as { code?: unknown }).code));
  check('RV-enable-refused', code === 'not_permitted' && stateOf(w2, id) === 'disabled/revoked' && !w2.starts.includes(id), `${code} ${stateOf(w2, id)}`);

  // RV-unrevoke: a later verified catalog without it: the plugin is back in its earlier state (enabled, onStartup: it starts), no notice.
  clock += 60_000;
  idx.publish({ generated: clock - 1000 });
  const s3 = await w2.client.checkNow();
  await ticks();
  const st3 = rawState(w2);
  check('RV-unrevoke', s3.phase === 'ok' && w2.reg.state(id) === 'running' && w2.starts.includes(id) && w2.notices.length === 0 && w2.revs.revocationOf(id, '1.0.0') === null
    && ((st3.revocations as Obj | undefined)?.list as Obj | undefined)?.[id] === undefined, `${s3.phase} ${stateOf(w2, id)} ${J(st3.revocations)}`);
  // RV-relift-notice: the lift forgot the notice of that version (state.json too), so the same version revoked again is told again.
  const forgot = (st3.notifiedRevoked as Obj | undefined)?.[id] === undefined;
  clock += 60_000;
  idx.publish({ generated: clock - 1000, revoked: [rev(id, ['1.0.0'])] });
  await w2.client.checkNow();
  check('RV-relift-notice', forgot && stateOf(w2, id) === 'disabled/revoked' && w2.notices.length === 1 && J((rawState(w2).notifiedRevoked as Obj | undefined)?.[id]) === '"1.0.0"',
    `forgot=${forgot} ${J(st3.notifiedRevoked)} ${stateOf(w2, id)} notices=${w2.notices.length}`);
}

async function rvRecordFaithful(): Promise<void> {
  // state.json keeps the catalog's revocations as parseRevocation accepts them. Two entries for one id (both versions),
  // 51 versions (no cap), two entries of one id whose union passes 50 versions (no cut), a reason of 150 astral characters (200 code points
  // at most, not 200 UTF-16 units). A restart with catalog.json corrupted (no catalog held, the index offline): each one stays revoked.
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const many = Array.from({ length: 51 }, (_, i) => `1.0.${i}`);
  const firstHalf = Array.from({ length: 30 }, (_, i) => `2.0.${i}`), secondHalf = Array.from({ length: 30 }, (_, i) => `2.1.${i}`);
  const astral = '\u{1D400}'.repeat(150);
  const ids = ['dev.example.two', 'dev.example.many', 'dev.example.union', 'dev.example.astral'];
  writePlugin(w.installed, base('dev.example.two', { version: '1.0.0' }));
  writePlugin(w.installed, base('dev.example.many', { version: '1.0.50' }));
  writePlugin(w.installed, base('dev.example.union', { version: '2.1.29' }));
  writePlugin(w.installed, base('dev.example.astral'));
  writePlugin(w.installed, base('dev.example.keep'));
  idx.publish({ generated: clock - 3_600_000, revoked: [
    rev('dev.example.two', ['1.0.0']), rev('dev.example.two', ['2.0.0'], 'A second entry'), rev('dev.example.many', many),
    rev('dev.example.union', firstHalf), rev('dev.example.union', secondHalf), rev('dev.example.astral', '*', astral),
  ] });
  const s = await w.client.checkNow();
  await boot(w);
  const first = ids.map(i => stateOf(w, i)).join();
  const list = ((rawState(w).revocations as Obj | undefined)?.list ?? {}) as Record<string, { versions: string[] | '*'; reason: string }>;
  const cat = path.join(u, 'market', 'catalog.json');
  const b = fs.readFileSync(cat); b[b.length - 2] ^= 0x01; fs.writeFileSync(cat, b);
  idx.offline = true;
  const w2 = world(u, idx);
  await boot(w2);
  idx.offline = false;
  const after = ids.map(i => stateOf(w2, i)).join();
  const all = ids.map(() => 'disabled/revoked').join();
  check('RV-record-faithful', s.phase === 'ok' && first === all && w2.client.state().held === null && after === all && w2.reg.state('dev.example.keep') === 'running'
    && J(list['dev.example.two']?.versions) === J(['1.0.0', '2.0.0']) && list['dev.example.many']?.versions.length === 51 && list['dev.example.union']?.versions.length === 60
    && list['dev.example.astral']?.reason === astral && w2.revs.revocationOf('dev.example.astral', '1.0.0')?.reason === astral && w2.revs.revocationOf('dev.example.two', '2.0.0') !== null
    && w2.notices.length === 0, `${s.phase} first=${first} after=${after} held=${J(w2.client.state().held)} two=${J(list['dev.example.two']?.versions)} many=${list['dev.example.many']?.versions.length} union=${list['dev.example.union']?.versions.length} astral=${list['dev.example.astral']?.reason === astral}`);
}

async function rvThrowKeepsRegistry(): Promise<void> {
  // A throw while the record is kept (here the theme packages' list) or on the theme side never skips the registry: the running plugin is
  // disabled at once and told, the change reaches the listeners, and the record is written at the next apply once the list answers again.
  const idx = new FakeIndex();
  let boom = false;
  const themes: RevocationDeps['themes'] = { addedIds: () => { if (boom) throw Object.assign(new Error('theme list'), { code: 'internal' }); return []; }, versionOf: () => null, remove: async () => {} };
  const w = world(newProfile(), idx, { themes });
  const id = 'dev.example.tt';
  writePlugin(w.installed, base(id, { name: 'Throw Test' }));
  idx.publish({ generated: clock - 3_600_000 });
  await w.client.checkNow();
  await boot(w);
  const running = w.reg.state(id) === 'running';
  const changes = w.changes;
  boom = true;
  clock += 60_000;
  idx.publish({ generated: clock - 1000, revoked: [rev(id)] });
  await w.client.checkNow();
  const during = stateOf(w, id), told = w.notices.length, heard = w.changes > changes;
  boom = false;
  w.revs.apply();
  const recorded = Object.hasOwn(((rawState(w).revocations as Obj | undefined)?.list as Obj | undefined) ?? {}, id);
  check('RV-throw-keeps-registry', running && during === 'disabled/revoked' && told === 1 && heard && recorded && logLines.includes('MARKET revocation_record_failed internal'),
    `running=${running} ${during} notices=${told} heard=${heard} recorded=${recorded}`);
}

async function rvOwnRule(): Promise<void> {
  // RV-rollback-own-rule: Revocations' own rule, whatever the client lets through. A stub client hands it a catalog without the
  // revocation that is older than the record, of the same time with another hash, or newer but blocked by a rollback or stale: the plugin
  // stays revoked in each. Only a fresh catalog newer than the record lifts it (the control).
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.own';
  writePlugin(w.installed, base(id));
  type Stub = { catalog: Catalog | null; held: Held | null; gate: InstallGate };
  const fns = new Set<() => void>();
  const at = (ms: number, s: string, revoked: Catalog['revoked']): Pick<Stub, 'catalog' | 'held'> => {
    const g = stamp(ms);
    return { catalog: { schema: 1, generated: g, plugins: [], revoked, dropped: 0, shotsDropped: 0 }, held: { generated: g, expires: stamp(ms + 60 * DAY), verifiedAt: ms, catalogSha256: s.repeat(64), catalogSize: 10 } };
  };
  let cur: Stub = { ...at(clock - 3_600_000, 'a', [rev(id)]), gate: { ok: true } };
  const client: RevocationDeps['client'] = {
    catalog: () => cur.catalog, installGate: () => cur.gate, onChange: fn => { fns.add(fn as () => void); return () => { fns.delete(fn as () => void); }; },
    state: () => (cur.held ? { phase: 'ok', held: cur.held, checkedAt: clock } : { phase: 'idle', held: null }),
  };
  w.revs = new Revocations({
    client, registry: w.reg, themes: revocationThemes(() => ({ packages: w.packages, service: w.svc })), state: w.state, notice: n => { w.notices.push(n); }, nameOf: () => 'A plugin',
  });
  await boot(w);
  const step = (s: Stub): string => { cur = s; for (const fn of [...fns]) fn(); return stateOf(w, id); };
  const G = clock - 3_600_000;
  const older = step({ ...at(G - DAY, 'b', []), gate: { ok: true } });
  const sameTime = step({ ...at(G, 'c', []), gate: { ok: true } });
  const rolledBack = step({ ...at(G + 60_000, 'd', []), gate: { ok: false, reason: 'rollback' } });
  const stale = step({ ...at(G + 60_000, 'd', []), gate: { ok: false, reason: 'stale' } });
  const startsBefore = w.starts.length;
  const fresh = step({ ...at(G + 60_000, 'd', []), gate: { ok: true } });
  await ticks();
  check('RV-rollback-own-rule', older === 'disabled/revoked' && sameTime === 'disabled/revoked' && rolledBack === 'disabled/revoked' && stale === 'disabled/revoked'
    && fresh === 'stopped/-' && w.reg.state(id) === 'running' && w.starts.length === startsBefore + 1, `older=${older} same=${sameTime} rollback=${rolledBack} stale=${stale} fresh=${fresh} now=${stateOf(w, id)}`);
}

async function rvVersions(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  writePlugin(w.installed, base('dev.example.a', { version: '1.0.0' }));
  writePlugin(w.installed, base('dev.example.b', { version: '1.1.0' }));
  writePlugin(w.installed, base('dev.example.c', { version: '1.0.0+build.7' }));
  writePlugin(w.bundled, base('dev.example.star', { version: '3.2.1' }));
  // A prerelease is another version: 1.0.0-rc.1 is not 1.0.0, either way round.
  writePlugin(w.installed, base('dev.example.d', { version: '1.0.0-rc.1' }));
  writePlugin(w.installed, base('dev.example.e', { version: '1.0.0' }));
  idx.publish({ generated: clock - 3_600_000, revoked: [rev('dev.example.a', ['1.0.0']), rev('dev.example.b', ['1.0.0', '1.0.1']), rev('dev.example.c', ['1.0.0']), rev('dev.example.star'),
    rev('dev.example.d', ['1.0.0']), rev('dev.example.e', ['1.0.0-rc.1'])] });
  await w.client.checkNow();
  await boot(w);
  check('RV-versions', stateOf(w, 'dev.example.a') === 'disabled/revoked' && w.reg.state('dev.example.b') === 'running' && stateOf(w, 'dev.example.c') === 'disabled/revoked'
    && w.reg.state('dev.example.d') === 'running' && w.reg.state('dev.example.e') === 'running', ['a', 'b', 'c', 'd', 'e'].map(x => stateOf(w, `dev.example.${x}`)).join());
  const runs = new Set(['dev.example.b', 'dev.example.d', 'dev.example.e']);
  check('RV-star', stateOf(w, 'dev.example.star') === 'disabled/revoked' && w.notices.length === 3 && !w.starts.some(i => !runs.has(i)),
    `${stateOf(w, 'dev.example.star')} notices=${w.notices.length} starts=${w.starts.join()}`);
  // RV-manual-and-bundled: the bundled `star` and the installed-root `a` are both disabled (by id, over every root); Settings > Plugins
  // offers Remove (the uninstall guard) for the installed one only, never for the bundled one.
  const home = new HomeModel({
    registry: w.reg, host: { onView: () => {}, grants: w.grants, services: w.services } as never, tiles: w.contributions.tiles, prefs: w.prefs, contributions: w.contributions,
    popped: () => false, consentPending: () => false,
  });
  const rows = pluginRows({
    registry: w.reg, order: { ids: () => home.items().map(i => i.id), onChange: () => {} }, prefs: w.prefs, grants: w.grants, stateOf: id => home.stateOf(id), popped: () => false,
    colorClass: () => 'c-intel', removable: dir => isRemovable(dir, w.installed), uninstaller: { run: async () => { throw new Error('no'); }, has: () => false, tombstones: () => [], onChange: () => {} },
    onDropped: () => {}, settings: { preview: () => false, schema: () => undefined, get: () => ({}), ready: async () => {}, set: async () => ({ errors: {} }) },
  });
  const row = (id: string) => rows.find(r => r.id === id);
  check('RV-manual-and-bundled', w.reg.disabledBy('dev.example.star') === 'revoked' && w.reg.disabledBy('dev.example.a') === 'revoked'
    && row('dev.example.star')?.removable === false && row('dev.example.a')?.removable === true && home.stateOf('dev.example.star') === 'revoked',
    J(rows.map(r => [r.id, r.removable])));
}

async function rvStaleAndRollback(): Promise<void> {
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.st';
  writePlugin(w.installed, base(id));
  const G2 = clock - 3_600_000;
  idx.publish({ generated: G2, revoked: [rev(id)] });
  await w.client.checkNow();
  await boot(w);
  const revokedAtStart = stateOf(w, id) === 'disabled/revoked';
  // RV-rollback-keeps: an older head without the revocation, and a head of the same time with another catalog: `rollback`, nothing lifted.
  idx.publish({ generated: G2 - DAY });
  const r1 = await w.client.checkNow();
  idx.publish({ generated: G2 });
  const r2 = await w.client.checkNow();
  w.revs.apply();
  check('RV-rollback-keeps', revokedAtStart && r1.phase === 'error' && r1.reason === 'rollback' && r2.phase === 'error' && r2.reason === 'rollback' && stateOf(w, id) === 'disabled/revoked' && !w.starts.includes(id),
    `${revokedAtStart} ${r1.phase}/${(r1 as { reason?: string }).reason} ${r2.phase}/${(r2 as { reason?: string }).reason} ${stateOf(w, id)}`);
  // RV-stale-applies: past `expires` the held catalog is stale: its revocation still applies, through an offline check too; a newer head that
  // is already past its own `expires` and lacks the revocation does not lift it (a stale state never undoes one); a fresh one does.
  clock = G2 + 61 * DAY;
  idx.offline = true;
  const off = await w.client.checkNow();
  idx.offline = false;
  w.revs.apply();
  const staleNow = w.client.state().phase === 'stale' || (off.phase === 'error' && off.reason === 'offline');
  const stillA = stateOf(w, id);
  idx.publish({ generated: G2 + DAY, expiresIn: 30 * DAY }); // newer than seen, expired on arrival
  const s3 = await w.client.checkNow();
  w.revs.apply();
  const stillB = stateOf(w, id);
  idx.publish({ generated: clock - 1000 });
  const s4 = await w.client.checkNow();
  await ticks();
  check('RV-stale-applies', staleNow && stillA === 'disabled/revoked' && s3.phase === 'stale' && stillB === 'disabled/revoked' && s4.phase === 'ok' && w.reg.state(id) === 'running',
    `${off.phase} ${stillA} ${s3.phase} ${stillB} ${s4.phase} ${stateOf(w, id)}`);
}

async function rvBadIndexGate(): Promise<void> {
  // A newer index whose catalog does not parse (bad_index) closes the install gate. The held verified catalog's revocation
  // keeps applying (a closed gate is no authority: it can never lift one), also after a restart that restores the block; a newer verified
  // index without the revocation is the authority again and lifts it.
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.bi';
  writePlugin(w.installed, base(id));
  const G = clock - 3_600_000;
  idx.publish({ generated: G, revoked: [rev(id)] });
  await w.client.checkNow();
  await boot(w);
  const atStart = stateOf(w, id);
  idx.publish({ generated: G + 60_000, schema: 2 }); // lists no revocation, and does not parse
  const s = await w.client.checkNow();
  w.revs.apply();
  const after = stateOf(w, id), gate = w.client.installGate();
  const w2 = world(u, idx);
  await boot(w2);
  const restarted = stateOf(w2, id), gate2 = w2.client.installGate();
  check('RV-bad-index-keeps', atStart === 'disabled/revoked' && s.phase === 'error' && s.reason === 'bad_index' && J(gate) === J({ ok: false, reason: 'bad_index' }) && after === 'disabled/revoked'
    && !w.starts.includes(id) && restarted === 'disabled/revoked' && J(gate2) === J({ ok: false, reason: 'bad_index' }) && !w2.starts.includes(id) && w2.notices.length === 0,
    J({ atStart, s, after, gate, restarted, gate2, notices: w2.notices.length }));
  idx.publish({ generated: G + 120_000 });
  const ok = await w2.client.checkNow();
  await ticks();
  check('RV-bad-index-lift a newer verified index lifts the gate and, listing no revocation, the revocation', ok.phase === 'ok' && J(w2.client.installGate()) === J({ ok: true }) && w2.reg.state(id) === 'running',
    `${ok.phase} ${J(w2.client.installGate())} ${stateOf(w2, id)}`);
}

async function rvHeldNull(): Promise<void> {
  // The revocations applied are kept in state.json and apply at load while no verified catalog is held (the cache refused, or
  // lost between its writes); `held` null never lifts a revocation.
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.hn';
  writePlugin(w.installed, base(id));
  idx.publish({ generated: clock - 3_600_000, revoked: [rev(id, ['1.0.0'])] });
  await w.client.checkNow();
  await boot(w);
  const cat = path.join(u, 'market', 'catalog.json');
  const b = fs.readFileSync(cat); b[b.length - 2] ^= 0x01; fs.writeFileSync(cat, b);
  idx.offline = true;
  const w2 = world(u, idx);
  await boot(w2);
  await w2.client.checkNow();
  w2.revs.apply();
  check('RV-held-null-keeps', stateOf(w, id) === 'disabled/revoked' && w2.client.state().held === null && stateOf(w2, id) === 'disabled/revoked' && !w2.starts.includes(id) && w2.notices.length === 0,
    `${stateOf(w2, id)} held=${J(w2.client.state().held)} starts=${w2.starts.join()}`);
  // Nothing on disk at all (a profile whose market folder is gone): the plugin is not revoked, there is nothing to apply.
  fs.rmSync(path.join(u, 'market'), { recursive: true, force: true });
  const w3 = world(u, idx);
  await boot(w3);
  idx.offline = false;
  check('RV-no-record-no-revocation', w3.reg.state(id) === 'running', stateOf(w3, id));
}

async function rvStateBusy(): Promise<void> {
  // state.json held by another process when Revocations reads it is no empty record. Nothing is written over the
  // record on disk meanwhile, and the next apply() once it reads again applies it (a revocation recorded from a newer head than the one held).
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.sb';
  writePlugin(w.installed, base(id));
  idx.publish({ generated: clock - 3_600_000 });
  await w.client.checkNow();
  await boot(w);
  const held = w.client.state().held!;
  const recorded = { generated: stamp(Date.parse(held.generated) + 60_000), catalog: 'cd'.repeat(32), list: { [id]: { versions: ['1.0.0'], reason: 'Sends chat logs to a third party', date: '2026-10-22' } } };
  w.state.patch({ revocations: recorded });
  const b = { on: true };
  const io: ReadIO = { win32: true, sleep: () => {}, readFileSync: (f, enc) => { if (b.on) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); } };
  const w2 = world(u, idx, { stateIO: io });
  await boot(w2);
  b.on = false;
  w2.revs.apply();
  await ticks();
  check('RV-state-busy the record on disk is never written over from a busy read, and applies once state.json reads again',
    J(rawState(w2).revocations) === J(recorded) && stateOf(w2, id) === 'disabled/revoked', `${stateOf(w2, id)} rec=${J(rawState(w2).revocations)}`);
}

async function rvWritesFail(): Promise<void> {
  // state.json cannot be written: the revocation applies at once all the same and the notice is posted once; the next apply writes the
  // pending notice record and the applied list, so a restart repeats nothing.
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const id = 'dev.example.wf';
  writePlugin(w.installed, base(id));
  idx.publish({ generated: clock - 3_600_000 });
  await w.client.checkNow();
  await boot(w);
  refuse.state = true;
  clock += 60_000;
  idx.publish({ generated: clock - 1000, revoked: [rev(id)] });
  await w.client.checkNow();
  w.revs.apply();
  const during = stateOf(w, id), notices = w.notices.length, onDisk = rawState(w).notifiedRevoked;
  refuse.state = false;
  w.revs.apply();
  const after = rawState(w);
  const recorded = Object.hasOwn(((after.revocations as Obj | undefined)?.list as Obj | undefined) ?? {}, id);
  // The restart then finds no verified catalog (the cache lost) and the index offline: only the record written on the retry keeps it revoked.
  fs.rmSync(path.join(u, 'market', 'catalog.json'), { force: true });
  idx.offline = true;
  const w2 = world(u, idx);
  await boot(w2);
  idx.offline = false;
  check('RV-state-write-fails', during === 'disabled/revoked' && notices === 1 && onDisk === undefined && J((after.notifiedRevoked as Obj | undefined)?.[id]) === '"1.0.0"'
    && recorded && w2.client.state().held === null && w2.notices.length === 0 && stateOf(w2, id) === 'disabled/revoked' && !w2.starts.includes(id),
    `${during} ${notices} ${J(onDisk)} ${J(after.notifiedRevoked)} rec=${recorded} held=${J(w2.client.state().held)} ${w2.notices.length} ${stateOf(w2, id)}`);

  // The catalog cache cannot be written (catalog.json refused, state.json fine): the new revocation is recorded in state.json, so at the
  // next start the older cached catalog (without it) does not lift it.
  const idx2 = new FakeIndex();
  const u2 = newProfile();
  const x = world(u2, idx2);
  const id2 = 'dev.example.cw';
  writePlugin(x.installed, base(id2));
  idx2.publish({ generated: clock - 3_600_000 });
  await x.client.checkNow();
  await boot(x);
  refuse.catalog = true;
  clock += 60_000;
  idx2.publish({ generated: clock - 1000, revoked: [rev(id2)] });
  const sx = await x.client.checkNow();
  refuse.catalog = false;
  const xNow = stateOf(x, id2);
  idx2.offline = true;
  const x2 = world(u2, idx2);
  await boot(x2);
  idx2.offline = false;
  check('RV-cache-write-fails', sx.phase === 'error' && sx.reason === 'disk' && xNow === 'disabled/revoked' && stateOf(x2, id2) === 'disabled/revoked' && !x2.starts.includes(id2)
    && x2.client.catalog()?.revoked.length === 0, `${sx.phase}/${(sx as { reason?: string }).reason} ${xNow} ${stateOf(x2, id2)} cached=${x2.client.catalog()?.revoked.length}`);
}

async function rvTheme(): Promise<void> {
  // RV-theme: a revoked theme package that was added is removed and the stored theme falls back to Cyno; another version's revocation does
  // not touch it; a bundled package is never revoked (values only).
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const raw = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'themes', 'dev.evecyno.theme.catppuccin', 'theme.json'), 'utf8')) as Obj;
  const pkg = (id: string, version: string) => Buffer.from(J({ ...raw, id, name: `Pkg ${id.split('.').pop()}`, version }), 'utf8');
  await w.packages.addBytes(pkg('dev.example.dusk', '1.0.0'), null);
  await w.packages.addBytes(pkg('dev.example.dawn', '2.0.0'), null);
  w.svc.addBundled('dev.evecyno.theme.catppuccin');
  const key = w.packages.list().find(p => p.id === 'dev.example.dusk')!.themes[0].key;
  w.store.set({ theme: key });
  idx.publish({ generated: clock - 3_600_000, revoked: [rev('dev.example.dusk', ['1.0.0']), rev('dev.example.dawn', ['1.0.0']), rev('dev.evecyno.theme.catppuccin')] });
  await w.client.checkNow();
  await boot(w);
  await ticks(40);
  const ids = w.packages.list().map(p => `${p.id}:${p.source}`).sort().join();
  check('RV-theme', !w.packages.hasAdded('dev.example.dusk') && w.packages.hasAdded('dev.example.dawn') && w.store.get().theme === 'cyno'
    && w.store.get().bundled.includes('dev.evecyno.theme.catppuccin') && ids === 'dev.evecyno.theme.catppuccin:bundled,dev.example.dawn:added' && !fs.existsSync(path.join(w.userData, 'themes', 'dev.example.dusk')),
    `${ids} theme=${w.store.get().theme}`);
}

async function rvHome(): Promise<void> {
  // RV-home: HomeItem.state is `revoked` (before a pending consent too); its summary keeps its text, without a badge and with no severity.
  const idx = new FakeIndex();
  const w = world(newProfile(), idx);
  const id = 'dev.example.hm';
  writePlugin(w.installed, base(id, { name: 'Home Tile' }));
  writePlugin(w.installed, base('dev.example.ok'));
  idx.publish({ generated: clock - 3_600_000 });
  await w.client.checkNow();
  await boot(w);
  w.contributions.tiles.set(id, { title: '2 contracts expire soon', lines: ['11.2 M m3 courier'], severity: 'alert', badge: '3 alerts' });
  w.contributions.tiles.set('dev.example.ok', { title: 'Fine', lines: [], severity: 'alert', badge: '1 alert' });
  const home = new HomeModel({
    registry: w.reg, host: { onView: () => {}, grants: w.grants, services: w.services } as never, tiles: w.contributions.tiles, prefs: w.prefs, contributions: w.contributions,
    popped: () => false, consentPending: x => x === id,
  });
  clock += 60_000;
  idx.publish({ generated: clock - 1000, revoked: [rev(id)] });
  await w.client.checkNow();
  const it = home.items().find(i => i.id === id), ok = home.items().find(i => i.id === 'dev.example.ok');
  check('RV-home', it?.state === 'revoked' && home.stateOf(id) === 'revoked' && it.tile !== undefined && it.tile.badge === undefined && it.tile.severity === 'normal'
    && it.tile.title === '2 contracts expire soon' && J(it.tile.lines) === J(['11.2 M m3 courier']) && ok?.tile?.badge === '1 alert' && ok.tile.severity === 'alert',
    J({ it, ok: ok?.tile }));
}

const UI = 'dev.evecyno.test.ui';
async function rvDuringInstall(): Promise<void> {
  // RV-during-install: a revocation that arrives between the download and Allow ends the install `failed revoked` through the installer's
  // check after Allow (6c): nothing moved into the installed root, no grant kept, the staging folder gone, nothing registered.
  const idx = new FakeIndex();
  const u = newProfile();
  const w = world(u, idx);
  const fx = path.resolve(__dirname, '..', 'test', 'fixtures', 'plugins', UI);
  const zw = require(path.resolve(__dirname, '../test/zipwrite.mjs')) as { zip(entries: { name: string; data: Buffer | string }[]): Buffer };
  const manifest = { ...(JSON.parse(fs.readFileSync(path.join(fx, 'plugin.json'), 'utf8')) as Obj), author: 'Fixture Author' };
  const archive = zw.zip([{ name: 'plugin.json', data: J(manifest) }, ...fs.readdirSync(fx).filter(f => f !== 'plugin.json').sort().map(f => ({ name: f, data: fs.readFileSync(path.join(fx, f)) }))]);
  const url = `${P}archives/${UI}-0.0.1.zip`;
  const listing = {
    id: UI, type: 'plugin', name: 'Fixture UI', author: 'Fixture Author', summary: 'A fixture plugin.', description: '', categories: ['tools'], source: null,
    versions: [{ version: '0.0.1', released: '2026-10-01', changes: '', archive: { url, sha256: sha(archive), size: archive.length }, engines: '^1.0.0', permissions: { notifications: true } }],
  };
  idx.publish({ generated: clock - 3_600_000, plugins: [listing] });
  await w.client.checkNow();
  await boot(w);
  let downloads = 0;
  const installer = new Installer({
    userData: u, installedDir: w.installed, client: w.client, revocationOf: (i, v) => w.revs.revocationOf(i, v),
    download: (async (_u: string, dest: string) => { downloads++; fs.writeFileSync(dest, archive); return { ok: true }; }) as never,
    registry: w.reg, grants: w.grants, prompter: { ask: async req => { w.asks.push(req.plugin.id); return w.ask(req); } }, providersFor: m => w.services.providersFor(m),
    resetPlugin: async () => {}, themes: { addBytes: async () => { throw new Error('no themes'); }, hasRoomFor: () => false, hasBundled: () => false },
    records: new InstallRecords(path.join(u, 'market', 'installed.json')), isBuiltIn: () => false, pendingUninstall: () => false, freeBytes: () => Number.MAX_SAFE_INTEGER,
    userAgent: 'EVE-Cyno/0.9.0', allowLoopbackHttp: false,
  });
  w.ask = async () => {
    clock += 60_000;
    idx.publish({ generated: clock - 1000, plugins: [listing], revoked: [rev(UI, ['0.0.1'])] });
    await w.client.checkNow();
    return { decision: 'allow' };
  };
  const s: InstallState = await installer.install(UI);
  const staging = (() => { try { return fs.readdirSync(path.join(u, 'plugins', 'staging')); } catch { return []; } })();
  check('RV-during-install', s.phase === 'failed' && s.error === 'revoked' && downloads === 1 && w.asks.includes(UI) && !fs.existsSync(path.join(w.installed, UI))
    && w.grants.get(UI) === undefined && w.reg.state(UI) === undefined && staging.length === 0 && w.notices.length === 0, `${J(s)} staging=${staging.join()} asks=${w.asks.join()}`);
}

// ---- SRC-revoke-scope: a source's revocations reach only its plugins; the official ones reach every plugin ----

/** An install record for the plugin folder `dir`: bound to `src` (its id, index URL and keys), or the official index's without it. */
function recordAt(w: World, dir: string, src?: PrivateSource): void {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as Obj;
  const idn = dirIdentity(dir);
  if (!idn) throw new Error('no folder identity');
  const bound = src ? { source: src.id, sourceUrl: src.indexUrl, sourceKeys: src.keys.map(l => { const k = sourceKeyInfo(l); return { fingerprint: k.fingerprint, keyId: k.keyId }; }) } : {};
  w.records.set(m.id as string, { version: m.version as string, sha256: 'ab'.repeat(32), firstParty: false, dev: idn.dev, ino: idn.ino, at: '2026-10-20T00:00:00.000Z', ...bound });
}

async function srcRevokeScope(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const TH = 'dev.example.theme';
  const removed: string[] = [];
  const themes: RevocationDeps['themes'] = { addedIds: () => [TH], versionOf: () => '1.0.0', remove: async id => { removed.push(id); } };
  const w = world(u, idx, { priv, themes });
  const X = 'dev.example.manual', Y = 'dev.example.bound', Y2 = 'dev.example.boundtoo', Q = 'dev.example.official';
  writePlugin(w.installed, base(X));
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  recordAt(w, writePlugin(w.installed, base(Y2)), w.src);
  recordAt(w, writePlugin(w.installed, base(Q)));
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  await ticks();
  const allRan = [X, Y, Y2, Q].every(id => w.reg.state(id) === 'running');
  // The source revokes a manual plugin, its own plugin, an official one and a theme package's id: only its own plugin is disabled.
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(X), rev(Y), rev(Q), rev(TH)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const aState = JSON.parse(fs.readFileSync(path.join(u, 'market', 'sources', A, 'state.json'), 'utf8')) as Obj;
  const aList = Object.keys(((aState.revocations as Obj | undefined)?.list ?? {}) as Obj);
  check('SRC-revoke-scope a source\'s revocations reach only the plugins bound to it (not a manual, an official or another plugin, nor a theme package)',
    allRan && stateOf(w, Y) === 'disabled/revoked' && [X, Y2, Q].every(id => w.reg.state(id) === 'running') && removed.length === 0
    && w.notices.length === 1 && J(w.notices[0]) === J(revokedNotice('Plugin bound', 'Brask Logistics')) && J(aList) === J([Y]),
    J({ allRan, states: [X, Y, Y2, Q].map(id => stateOf(w, id)), removed, notices: w.notices, aList }));
  check('SRC-revoke-scope revocationOf: the source\'s revocations count for an install from it (from), never for an id not bound to it',
    w.revs.revocationOf(X, '1.0.0', A) !== null && w.revs.revocationOf(X, '1.0.0') === null && w.revs.revocationOf(X, '1.0.0', null) === null
    && w.revs.revocationOf(Q, '1.0.0') === null && w.revs.revocationOf(Y, '1.0.0') !== null && w.revs.revocationOf(Y, '1.0.0', null) === null,
    J([w.revs.revocationOf(X, '1.0.0', A), w.revs.revocationOf(X, '1.0.0'), w.revs.revocationOf(Q, '1.0.0'), w.revs.revocationOf(Y, '1.0.0')]));
  // The official index's revocation reaches a plugin bound to a source too.
  clock += 60_000;
  idx.publish({ generated: clock - 1000, revoked: [rev(Y2)] });
  await w.client.checkNow();
  await ticks(40);
  const notified = Object.keys(((JSON.parse(fs.readFileSync(path.join(u, 'market', 'state.json'), 'utf8')) as Obj).notifiedRevoked ?? {}) as Obj).sort();
  check('SRC-revoke-scope an official revocation reaches a plugin bound to a source (Q7); one notice map for every index',
    stateOf(w, Y2) === 'disabled/revoked' && stateOf(w, Y) === 'disabled/revoked' && w.notices.length === 2 && J(notified) === J([Y2, Y].sort()),
    J({ y2: stateOf(w, Y2), notices: w.notices.length, notified }));
  // The notice and the Home tile name the index that revoked the plugin; the official index's text is the marketplace's, as before.
  const home = new HomeModel({
    registry: w.reg, host: { onView: () => {}, grants: w.grants, services: w.services } as never, tiles: w.contributions.tiles, prefs: w.prefs, contributions: w.contributions,
    popped: () => false, consentPending: () => false,
    revokedBy: id => { const m = w.reg.manifestOf(id); return m ? w.revs.revokedBy(id, m.version) : undefined; }, // main.ts: the same wiring
  });
  const items = home.items();
  const byOf = (id: string): string | undefined => items.find(i => i.id === id)?.revokedBy;
  check('REV-private-notice-names-source: a source\'s revocation names the source (notice and Home item); the official index\'s reads "the marketplace"; nothing else is named',
    w.notices[0]?.title === 'Plugin bound was revoked by “Brask Logistics” and disabled' && w.notices[1]?.title === 'Plugin boundtoo was revoked by the marketplace and disabled'
    && w.notices.every(n => n.body === 'Its data stays on this computer. Remove it, or keep it disabled until a fixed version is published.')
    && J(revokedNotice('Plugin boundtoo')) === J(w.notices[1]) && revokedNotice('A plugin', '').title === 'A plugin was revoked by its source and disabled'
    // the name is the user's text inside curly quotes, its own quote marks turned into closing ones (the renderer's quotedName)
    && revokedNotice('A plugin', 'Vael "Industries“').title === 'A plugin was revoked by “Vael ”Industries”” and disabled'
    && byOf(Y) === 'Brask Logistics' && byOf(Y2) === undefined && byOf(X) === undefined && items.find(i => i.id === Y)?.state === 'revoked',
    J({ notices: w.notices, items: items.map(i => [i.id, i.state, i.revokedBy]) }));
  // The install records held by another process: which source a plugin is bound to is not known, so no source's revocation takes a plugin
  // it is not known to have revoked (REV-private-busy-*): a manual and an official plugin stay untouched by the source.
  let held = true;
  const io: ReadIO = { readFileSync: (f, enc) => { if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); }, win32: true, sleep: () => {} };
  const w3 = world(u, idx, { priv, recordsRead: io, themes });
  w3.ms!.load();
  const whileHeld = [w3.revs.revocationOf(X, '1.0.0') !== null, w3.revs.revocationOf(Q, '1.0.0') !== null];
  w3.revs.apply(); // a theme package is never the source's to revoke, the binding known or not
  await ticks(40);
  held = false;
  const afterHeld = [w3.revs.revocationOf(X, '1.0.0') !== null, w3.revs.revocationOf(Q, '1.0.0') !== null];
  check('SRC-revoke-scope the install records held: no source\'s revocation reaches a manual or an official plugin, nor a theme package; read again, only its own plugins\'',
    J(whileHeld) === J([false, false]) && J(afterHeld) === J([false, false]) && removed.length === 0, J({ whileHeld, afterHeld, removed }));
  w3.ms!.stop();
  // A restart with the source offline and its cache lost: its recorded revocation still holds its plugin back (never started), no new notice.
  for (const f of ['index.json', 'index.json.minisig', 'catalog.json']) fs.rmSync(path.join(u, 'market', 'sources', A, f), { force: true });
  priv.offline = true;
  const w2 = world(u, idx, { priv, themes });
  await boot(w2);
  await w2.ms!.checkNow(A);
  await ticks(40);
  check('SRC-revoke-scope the source offline and its cache lost: its recorded revocation still holds its plugin back at the next start',
    w2.ms!.client(A)?.catalog() === null && stateOf(w2, Y) === 'disabled/revoked' && !w2.starts.includes(Y) && w2.reg.state(X) === 'running' && w2.reg.state(Q) === 'running'
    && w2.notices.length === 0, J({ y: stateOf(w2, Y), starts: w2.starts, notices: w2.notices }));
  // The source lifts it: its plugin runs again; its record no longer lists it.
  priv.offline = false;
  clock += 60_000;
  priv.publish({ generated: clock - 1000 });
  await w2.ms!.checkNow(A);
  await ticks(40);
  const aList2 = Object.keys((((JSON.parse(fs.readFileSync(path.join(u, 'market', 'sources', A, 'state.json'), 'utf8')) as Obj).revocations as Obj | undefined)?.list ?? {}) as Obj);
  check('SRC-revoke-scope the source lifts its revocation: its plugin runs again, its record is empty, the official one still holds',
    w2.reg.state(Y) === 'running' && w2.starts.includes(Y) && aList2.length === 0 && stateOf(w2, Y2) === 'disabled/revoked' && removed.length === 0,
    J({ y: stateOf(w2, Y), aList2, y2: stateOf(w2, Y2) }));
}

// ---- SRC-remove, SRC-readd, SRC-store-corrupt, SRC-store-busy: the plugins of a source --
// that is not live are off (never uninstalled, their data kept) and come back with it.

const folderOf = (w: World, id: string): boolean => fs.existsSync(path.join(w.installed, id, 'plugin.json'));
const sourceAgain = (priv: FakeIndex) => ({ name: 'Brask Logistics', indexUrl: priv.url, keys: [priv.signer.line!] });

async function srcRemoveReadd(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const X = 'dev.example.manual', Y = 'dev.example.bound', Y2 = 'dev.example.boundtoo', Q = 'dev.example.official';
  writePlugin(w.installed, base(X));
  recordAt(w, writePlugin(w.installed, base(Y, { name: 'Bound', permissions: { network: ['https://api.example.com'] } })), w.src);
  recordAt(w, writePlugin(w.installed, base(Y2)), w.src);
  recordAt(w, writePlugin(w.installed, base(Q)));
  storageFor(u, parseManifest(JSON.parse(fs.readFileSync(path.join(w.installed, Y, 'plugin.json'), 'utf8'))), emptyGranted()).replaceAll({ kept: 'data' });
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  await ticks();
  const allRan = [X, Y, Y2, Q].every(id => w.reg.state(id) === 'running');
  // The source revokes Y2 first: a revocation wins over the hold and survives the removal and the re-add.
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y2)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const revokedFirst = stateOf(w, Y2) === 'disabled/revoked';
  const recordsBefore = fs.readFileSync(path.join(u, 'market', 'installed.json'), 'utf8');
  w.order.length = 0; w.notices.length = 0;
  const r = w.sp!.remove(A);
  await ticks(40);
  const order = w.order.join();
  check('SRC-remove-plugins-off: removing a source turns its plugins off (source_removed, the proxy first), a manual and an official plugin run on',
    allRan && revokedFirst && stateOf(w, Y) === 'disabled/source_removed' && stateOf(w, Y2) === 'disabled/revoked' && w.reg.state(X) === 'running' && w.reg.state(Q) === 'running'
    && order.startsWith(`proxy:${Y}`) && order.includes(`page:${Y}`) && J(r.off) === J([Y2, Y].sort()) && w.ms!.client(A) === undefined,
    J({ allRan, revokedFirst, states: [X, Y, Y2, Q].map(id => stateOf(w, id)), order, r }));
  const kept = storageFor(u, w.reg.manifestOf(Y)!, emptyGranted()).snapshot() as Obj;
  check('SRC-remove-nothing-uninstalled: the folders, the install records, the grant and the data stay; no reset, no notice',
    [Y, Y2].every(id => folderOf(w, id)) && fs.readFileSync(path.join(u, 'market', 'installed.json'), 'utf8') === recordsBefore && w.grants.get(Y) !== undefined
    && kept.kept === 'data' && w.resets.length === 0 && w.notices.length === 0, J({ kept, resets: w.resets, notices: w.notices }));
  const turnOn = await w.reg.setEnabled(Y, true).then(() => 'ok', (e: unknown) => String((e as Error)?.message ?? e));
  check('SRC-remove-stays-off: the user cannot turn it on while its source is removed; another index cannot take its id (id_taken)',
    stateOf(w, Y) === 'disabled/source_removed' && turnOn !== 'ok' && w.ms!.idTaken(Y, null) && w.ms!.idTaken(Y, 'ffffffffffffffff'), `${stateOf(w, Y)} ${turnOn}`);
  // A restart: the plugin is held at registration, never started.
  const w2 = world(u, idx, { priv, addSource: false });
  await boot(w2);
  check('SRC-remove-restart: at the next start the plugin is registered off (source_removed) and never started; the revoked one stays revoked',
    stateOf(w2, Y) === 'disabled/source_removed' && !w2.starts.includes(Y) && stateOf(w2, Y2) === 'disabled/revoked' && w2.reg.state(X) === 'running' && w2.reg.state(Q) === 'running'
    && w2.notices.length === 0, J({ y: stateOf(w2, Y), y2: stateOf(w2, Y2), starts: w2.starts }));
  // Re-adding the same source (same URL, same key): the plugins return to the state they had; the revocation of Y2 is kept (adopted).
  w2.starts.length = 0;
  const back = w2.sp!.add(sourceAgain(priv));
  await ticks(40);
  const B = back.source.id;
  const bList = Object.keys((((JSON.parse(fs.readFileSync(path.join(u, 'market', 'sources', B, 'state.json'), 'utf8')) as Obj).revocations as Obj | undefined)?.list ?? {}) as Obj);
  check('SRC-readd-same-key: the plugins of the source come back (bound to the new source); the one it revoked stays revoked before any check',
    B !== A && J(back.restored) === J([Y2, Y].sort()) && w2.reg.state(Y) === 'running' && w2.starts.includes(Y) && stateOf(w2, Y2) === 'disabled/revoked'
    && w2.records.get(Y)?.source === B && J(bList) === J([Y2]) && w2.revs.revocationOf(Y2, '1.0.0') !== null && w2.notices.length === 0,
    J({ back, y: stateOf(w2, Y), y2: stateOf(w2, Y2), bList, notices: w2.notices }));
  await w2.ms!.checkNow(B);
  await ticks(40);
  check('SRC-readd-keeps-revocation: the new source\'s first check (it still revokes Y2) keeps it off; Y runs', stateOf(w2, Y2) === 'disabled/revoked' && w2.reg.state(Y) === 'running',
    J({ y: stateOf(w2, Y), y2: stateOf(w2, Y2) }));
  // A rotated key: removed again, then added with a key the records do not know: not confirmed, the plugins stay off and the listing reads id_taken.
  w2.sp!.remove(B);
  await ticks(40);
  const rotated = throwawaySigner();
  (priv as unknown as { signer: typeof rotated }).signer = rotated;
  clock += 60_000;
  priv.publish({ generated: clock - 1000, plugins: [], revoked: [rev(Y2)] });
  const nc = w2.sp!.add(sourceAgain(priv));
  await ticks(40);
  const C = nc.source.id;
  check('SRC-readd-rotated-not-confirmed: same URL, another key: the plugins stay off, the old key id is shown, the new source cannot take their ids',
    nc.restored.length === 0 && J(nc.rotated.map(x => x.id)) === J([Y2, Y].sort()) && nc.rotated.every(x => J(x.keyIds) === J([w.src!.keys.map(l => sourceKeyInfo(l).keyId)[0]]))
    && stateOf(w2, Y) === 'disabled/source_removed' && w2.ms!.idTaken(Y, C) && w2.records.get(Y)?.source === B, J({ nc, y: stateOf(w2, Y) }));
  const conf = w2.sp!.restore(C, { rotated: true });
  await ticks(40);
  check('SRC-readd-rotated-confirmed: the user confirms (S2 "Restore its plugins"): bound to the new source with the new key, Y runs, Y2 stays revoked',
    J(conf.restored) === J([Y2, Y].sort()) && w2.reg.state(Y) === 'running' && stateOf(w2, Y2) === 'disabled/revoked' && w2.records.get(Y)?.source === C
    && J(w2.records.get(Y)?.sourceKeys?.map(k => k.keyId)) === J([sourceKeyInfo(rotated.line).keyId]) && !w2.ms!.idTaken(Y, C), J({ conf, y: stateOf(w2, Y) }));
}

async function srcStoreCorrupt(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const X = 'dev.example.manual', Y = 'dev.example.bound', Q = 'dev.example.official';
  writePlugin(w.installed, base(X));
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  recordAt(w, writePlugin(w.installed, base(Q)));
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  const ran = w.reg.state(Y) === 'running';
  w.ms!.stop();
  const file = sourcesFile(u);
  fs.writeFileSync(file, '{"schema":1,"sources":[{"id":"');
  const records = fs.readFileSync(path.join(u, 'market', 'installed.json'), 'utf8');
  const w2 = world(u, idx, { priv, addSource: false });
  await boot(w2);
  const aside = fs.readdirSync(path.dirname(file)).filter(f => /^sources\.json\.corrupt-/.test(f));
  check('SRC-store-corrupt-aside (plugins): the damaged file is set aside, the list is empty, one notice; the source\'s plugin is off (source_unknown), never started',
    ran && aside.length === 1 && !fs.existsSync(file) && w2.sources!.list().length === 0 && w2.notices.length === 1 && J(w2.notices[0]) === J(sourcesDamagedNotice())
    && stateOf(w2, Y) === 'disabled/source_unknown' && !w2.starts.includes(Y) && w2.reg.state(X) === 'running' && w2.reg.state(Q) === 'running',
    J({ ran, aside, y: stateOf(w2, Y), notices: w2.notices }));
  check('SRC-store-corrupt-nothing-uninstalled (plugins): its folder and install record stay', folderOf(w2, Y) && fs.readFileSync(path.join(u, 'market', 'installed.json'), 'utf8') === records
    && w2.resets.length === 0);
  const back = w2.sp!.add(sourceAgain(priv));
  await ticks(40);
  check('SRC-store-corrupt-readd-restores: adding the source again brings the plugin back', J(back.restored) === J([Y]) && w2.reg.state(Y) === 'running' && w2.starts.includes(Y)
    && w2.records.get(Y)?.source === back.source.id && w2.notices.length === 1, J({ back, y: stateOf(w2, Y) }));
}

async function srcStoreBusy(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const X = 'dev.example.manual', Y = 'dev.example.bound', Y2 = 'dev.example.boundtoo', Q = 'dev.example.official';
  writePlugin(w.installed, base(X));
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  recordAt(w, writePlugin(w.installed, base(Y2)), w.src);
  recordAt(w, writePlugin(w.installed, base(Q)));
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000, revoked: [rev(Y2)] });
  await boot(w);
  await w.ms!.checkNow();
  await ticks(40);
  const before = [stateOf(w, Y), stateOf(w, Y2)];
  w.ms!.stop();
  // A restart with sources.json held by another process (Windows): no client for the source, its plugins off; official and manual run.
  let held = true;
  const read: ReadIO = { readFileSync: (f, enc) => { if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); }, win32: true, sleep: () => {} };
  const bytes = fs.readFileSync(sourcesFile(u), 'utf8');
  const w2 = world(u, idx, { priv, addSource: false, storeIO: { read, now: () => clock } });
  await boot(w2);
  check('SRC-store-busy (plugins): a held store is no empty list: no client, its plugins off (source_busy) or revoked by the cached record; official and manual run; the file untouched',
    J(before) === J(['running/-', 'disabled/revoked']) && w2.ms!.sourceIds().length === 0 && stateOf(w2, Y) === 'disabled/source_busy' && !w2.starts.includes(Y)
    && stateOf(w2, Y2) === 'disabled/revoked' && !w2.starts.includes(Y2) && w2.reg.state(X) === 'running' && w2.reg.state(Q) === 'running'
    && fs.readFileSync(sourcesFile(u), 'utf8') === bytes && w2.notices.length === 0, J({ before, y: stateOf(w2, Y), y2: stateOf(w2, Y2), starts: w2.starts }));
  // Readable again: the next index change makes the client and lifts the hold; the cached revocation still holds Y2.
  held = false;
  clock += 60_000;
  idx.publish({ generated: clock - 1000 });
  await w2.client.checkNow();
  await ticks(40);
  check('SRC-store-busy-then-readable: an index change reads the store again: the client is made, Y runs, the source\'s cached revocation still holds Y2',
    w2.ms!.sourceIds().length === 1 && w2.reg.state(Y) === 'running' && w2.starts.includes(Y) && stateOf(w2, Y2) === 'disabled/revoked' && w2.notices.length === 0,
    J({ ids: w2.ms!.sourceIds(), y: stateOf(w2, Y), y2: stateOf(w2, Y2) }));
}

// ---- REV-private-* : while the install records are held (Windows), a source's revocation takes no new plugin; the holds it --------
// applied stay; a bundled plugin never takes one. D/docs/user-guide.md: "A source can revoke only the plugins you installed from it".

/**
 * The install records' read held by another process while `held.on` (EBUSY, as a scanner on Windows), and for the next `held.refuse` tries
 * once it is off; and a fake timer on a fake clock: `retries` are the owed retries (fired by hand; a cancelled or fired one does nothing),
 * `armed()` the ones not cancelled and not fired yet, `waits` the wait each was armed with, and `advance(ms)` moves the clock, firing each
 * retry whose wait has passed.
 */
function heldRecords(): {
  held: { on: boolean; refuse: number }; io: ReadIO; retries: (() => void)[]; later: (fn: () => void, ms: number) => () => void; armed: () => number;
  waits: number[]; advance: (ms: number) => void;
} {
  const held = { on: false, refuse: 0 };
  const retries: (() => void)[] = [];
  const waits: number[] = [];
  let due: { at: number; fire: () => void }[] = [];
  let live = 0, now = 0;
  return {
    held, retries, waits, armed: () => live,
    advance: ms => {
      now += ms;
      const ready = due.filter(d => d.at <= now);
      due = due.filter(d => d.at > now);
      for (const d of ready) d.fire();
    },
    io: { readFileSync: (f, enc) => {
      if (path.basename(f) === 'installed.json' && (held.on || held.refuse > 0)) {
        if (!held.on) held.refuse--;
        throw Object.assign(new Error('held'), { code: 'EBUSY' });
      }
      return fs.readFileSync(f, enc);
    }, win32: true, sleep: () => {} },
    later: (fn, ms) => {
      let on = true;
      live++;
      waits.push(ms);
      const fire = (): void => { if (!on) return; on = false; live--; fn(); };
      retries.push(fire);
      due.push({ at: now + ms, fire });
      return () => { if (on) { on = false; live--; } };
    },
  };
}
const aRecord = (u: string, sid: string): string[] =>
  Object.keys((((JSON.parse(fs.readFileSync(path.join(u, 'market', 'sources', sid, 'state.json'), 'utf8')) as Obj).revocations as Obj | undefined)?.list ?? {}) as Obj).sort();

async function revPrivateBusy(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const X = 'dev.example.manual', Q = 'dev.example.official', Y = 'dev.example.bound', B = 'dev.example.bundled';
  writePlugin(w.installed, base(X));
  recordAt(w, writePlugin(w.installed, base(Q)));
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  writePlugin(w.bundled, base(B));
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  await ticks(40);
  const allRan = [X, Q, Y, B].every(id => w.reg.state(id) === 'running');
  w.ms!.stop(); w.sp!.stop();
  // A start with the install records held by another process (they are read once per run: the window is the start). The source's next
  // catalog revokes a manual, an official, its own and a bundled plugin. None is revoked: the installed ones are held off by their unknown
  // binding (source_busy), the bundled one runs; nothing is recorded, nobody is told; a retry is owed.
  const h = heldRecords();
  h.held.on = true;
  const w2 = world(u, idx, { priv, recordsRead: h.io, later: h.later });
  await boot(w2);
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(X), rev(Q), rev(Y), rev(B)] });
  await w2.ms!.checkNow(A);
  await ticks(40);
  const during = [X, Q, Y, B].map(id => stateOf(w2, id));
  const asked = [X, Q, Y, B].map(id => w2.revs.revocationOf(id, '1.0.0') !== null);
  const recDuring = aRecord(u, A);
  const toldDuring = w2.notices.length;
  // Readable again: the owed retries apply the holds and the revocations again; only the source's own plugin is revoked, and it is told.
  h.held.on = false;
  const owed = h.retries.length;
  h.retries.splice(0).forEach(f => f());
  await ticks(40);
  const after = [X, Q, Y, B].map(id => stateOf(w2, id));
  check('REV-private-busy-no-new-holds: while the install records are held, a source\'s new revocations take no plugin (a manual, an official, its own, a bundled one) and nothing is recorded; the owed retry applies its own plugin\'s once they read',
    allRan && J(during) === J(['disabled/source_busy', 'disabled/source_busy', 'disabled/source_busy', 'running/-']) && J(asked) === J([false, false, false, false])
    && J(recDuring) === J([]) && toldDuring === 0 && owed >= 1
    && J(after) === J(['running/-', 'running/-', 'disabled/revoked', 'running/-']) && J(aRecord(u, A)) === J([Y])
    && w2.notices.length === 1 && w2.notices[0].title === 'Plugin bound was revoked by “Brask Logistics” and disabled',
    J({ allRan, during, asked, recDuring, toldDuring, owed, after, rec: aRecord(u, A), notices: w2.notices }));
  w2.ms!.stop(); w2.sp!.stop();
  // The official index's side never needs the binding (fail closed, the critical property): with the records held,
  // its revocations of an official, a source's and a bundled plugin apply at once, each told in the marketplace's words.
  const idx3 = new FakeIndex(), priv3 = new FakeIndex(BRASK, throwawaySigner());
  const u3 = newProfile();
  const w3 = world(u3, idx3, { priv: priv3 });
  writePlugin(w3.installed, base(X));
  recordAt(w3, writePlugin(w3.installed, base(Q)));
  recordAt(w3, writePlugin(w3.installed, base(Y)), w3.src);
  writePlugin(w3.bundled, base(B));
  idx3.publish({ generated: clock - 3_600_000 });
  priv3.publish({ generated: clock - 3_600_000 });
  await boot(w3);
  await w3.ms!.checkNow();
  await ticks(40);
  const ran3 = [X, Q, Y, B].every(id => w3.reg.state(id) === 'running');
  w3.ms!.stop(); w3.sp!.stop();
  const h4 = heldRecords();
  h4.held.on = true;
  const w4 = world(u3, idx3, { priv: priv3, recordsRead: h4.io, later: h4.later });
  await boot(w4);
  clock += 60_000;
  idx3.publish({ generated: clock - 1000, revoked: [rev(Q), rev(Y), rev(B)] });
  const s4 = await w4.client.checkNow();
  await ticks(40);
  const official = [X, Q, Y, B].map(id => stateOf(w4, id));
  const offRec = Object.keys((((rawState(w4).revocations as Obj | undefined)?.list ?? {}) as Obj)).sort();
  const titles = w4.notices.map(n => n.title).sort();
  check('REV-private-busy-official: while the install records are held, the official index revokes an official, a source\'s and a bundled plugin at once, each told as the marketplace\'s',
    ran3 && s4.phase === 'ok' && J(official) === J(['disabled/source_busy', 'disabled/revoked', 'disabled/revoked', 'disabled/revoked']) && J(offRec) === J([Y, B, Q].sort())
    && J(titles) === J(['Plugin bound was revoked by the marketplace and disabled', 'Plugin bundled was revoked by the marketplace and disabled', 'Plugin official was revoked by the marketplace and disabled'])
    && [Q, Y, B].every(id => w4.revs.revokedBy(id, '1.0.0') === undefined && w4.revs.revocationOf(id, '1.0.0') !== null) && w4.records.boundSource(Y) === 'busy',
    J({ ran3, phase: s4.phase, official, offRec, titles }));
  w4.ms!.stop(); w4.sp!.stop(); w4.revs.stop();
}

// ---- REV-private-busy-race: the install records released between one plugin's two reads of its binding (the source hold and
// the revocation) never start a plugin its source revokes: the source hold is read first, so a binding seen busy keeps the plugin off, and a
// binding that reads stays known (records.ts keeps what it read).

async function revPrivateBusyRace(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const Y = 'dev.example.bound';
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const known = [stateOf(w, Y), w.notices.length];
  w.ms!.stop(); w.sp!.stop();
  // A start with the records held; the scanner lets them go during Y's registration: the first read of them is refused, the next one reads.
  const h = heldRecords(), r = heldRecords();
  h.held.on = true;
  const w2 = world(u, idx, { priv, recordsRead: h.io, later: h.later, revLater: r.later });
  w2.ms!.load();
  h.held.on = false;
  h.held.refuse = READ_TRIES;
  const all = w2.reg.startAll();
  const atRegister = stateOf(w2, Y);
  w2.revs.apply();
  await all;
  await ticks(40);
  check('REV-private-busy-race-register: the records let go between the two reads at registration: the plugin its source revokes is registered revoked, never started',
    J(known) === J(['disabled/revoked', 1]) && h.held.refuse === 0 && atRegister === 'disabled/revoked' && stateOf(w2, Y) === 'disabled/revoked' && !w2.starts.includes(Y)
    && w2.notices.length === 0, J({ known, refuse: h.held.refuse, atRegister, y: stateOf(w2, Y), starts: w2.starts, notices: w2.notices }));
  w2.ms!.stop(); w2.sp!.stop(); w2.revs.stop();
  // The same in an apply pass: registered while the records were held (source_busy), they are let go between the two reads of the revocations' retry.
  const h3 = heldRecords(), r3 = heldRecords();
  h3.held.on = true;
  const w3 = world(u, idx, { priv, recordsRead: h3.io, later: h3.later, revLater: r3.later });
  await boot(w3);
  const held = stateOf(w3, Y);
  h3.held.on = false;
  h3.held.refuse = READ_TRIES;
  const owed = r3.retries.length;
  r3.retries.splice(0).forEach(f => f());
  const atRetry = stateOf(w3, Y);
  await ticks(40);
  check('REV-private-busy-race-apply: the records let go between the two reads of an apply pass: the held plugin its source revokes turns revoked, never started',
    held === 'disabled/source_busy' && owed >= 1 && h3.held.refuse === 0 && atRetry === 'disabled/revoked' && stateOf(w3, Y) === 'disabled/revoked' && !w3.starts.includes(Y)
    && w3.notices.length === 0, J({ held, owed, refuse: h3.held.refuse, atRetry, y: stateOf(w3, Y), starts: w3.starts, notices: w3.notices }));
  w3.ms!.stop(); w3.sp!.stop(); w3.revs.stop();
}

// ---- REV-private-retry-backoff: the revocations' own retry, alone, applies the hold once the binding reads; its waits double ----
async function revPrivateRetryBackoff(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const h = heldRecords(), r = heldRecords();
  const busy = { on: false };
  const w = world(u, idx, { priv, later: h.later, revLater: r.later, bindingBusy: busy });
  const Q = 'dev.example.official', Y = 'dev.example.bound';
  recordAt(w, writePlugin(w.installed, base(Q)));
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  await ticks(40);
  const ran = [Q, Y].every(id => w.reg.state(id) === 'running');
  // The binding not known to the revocations alone (the source plugins read the records, so they owe nothing): the source revokes Y. Nothing
  // takes it yet; the revocations owe a retry.
  busy.on = true;
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const during = stateOf(w, Y);
  // Still not known: each retry fires only once its wait has passed (the fake clock), and owes the next one, twice as long, at most 300 s.
  let early = false;
  for (let i = 0; i < 7; i++) {
    const ms = r.waits[r.waits.length - 1];
    r.advance(ms - 1);
    if (r.waits.length !== i + 1) early = true;
    r.advance(1);
  }
  const waits = [...r.waits];
  // Known again: the next retry (300 s) applies the hold, with no retry of the source plugins; nothing owed, so the next wait starts at 5 s.
  busy.on = false;
  r.advance(299_999);
  const beforeDue = stateOf(w, Y);
  r.advance(1);
  await ticks(40);
  const after = stateOf(w, Y);
  const spArmed = h.armed() + h.retries.length;
  busy.on = true;
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y), rev(Q)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const reset = r.waits.slice(waits.length);
  check('REV-private-retry-backoff: only the revocations\' own retry applies a source\'s hold once the binding reads; its waits are 5 s doubling to at most 300 s, each fired only when due, and start at 5 s again once nothing was owed',
    ran && during === 'running/-' && !early && J(waits) === J([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) && beforeDue === 'running/-'
    && after === 'disabled/revoked' && spArmed === 0 && J(reset) === J([5_000]) && w.reg.state(Q) === 'running' && w.notices.length === 1,
    J({ ran, during, early, waits, beforeDue, after, spArmed, reset, q: stateOf(w, Q), notices: w.notices.length }));
  w.ms!.stop(); w.sp!.stop(); w.revs.stop();
}

// ---- REV-notice-kept: a revocation whose source cannot be named now is still told (in the marketplace's words), once --------
async function revNoticeKept(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const boom = { on: false };
  // The source's client throws while `boom.on` (any read of its catalog): the registry's hook fails closed and revokedBy() throws.
  const wrapSources = (s: RevocationSources): RevocationSources => ({ ...s, client: sid => {
    const c = s.client(sid);
    return c && { catalog: () => { if (boom.on) throw Object.assign(new Error('boom'), { code: 'EIO' }); return c.catalog(); }, state: () => c.state(), installGate: () => c.installGate() };
  } });
  const w = world(u, idx, { priv, wrapSources });
  const Y = 'dev.example.bound';
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  await ticks(40);
  const ran = w.reg.state(Y) === 'running';
  boom.on = true;
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const during = [stateOf(w, Y), w.notices.length, w.notices[0]?.title ?? null];
  boom.on = false;
  w.revs.apply();
  await ticks(40);
  check('REV-notice-kept: a revocation whose source cannot be read when it is told is still told once, as its source\'s (the notice is built before it counts as told)',
    ran && J(during) === J(['disabled/revoked', 1, 'Plugin bound was revoked by its source and disabled']) && stateOf(w, Y) === 'disabled/revoked' && w.notices.length === 1
    && J((rawState(w).notifiedRevoked as Obj | undefined)?.[Y]) === '"1.0.0"', J({ ran, during, y: stateOf(w, Y), notices: w.notices }));
  w.ms!.stop(); w.sp!.stop(); w.revs.stop();
}

// ---- REV-private-name-like-marketplace: a source the user named "the marketplace" (names.ts reserves only the exact words) -----
// is quoted in the notice, which so never reads as the official index's.
async function revNameLikeMarketplace(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv, sourceName: 'the marketplace' });
  const Y = 'dev.example.bound';
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const t = w.notices[0]?.title ?? '';
  check('REV-private-name-like-marketplace: a source named "the marketplace" is quoted in the notice, never the official index\'s text',
    w.src?.name === 'the marketplace' && stateOf(w, Y) === 'disabled/revoked' && w.notices.length === 1 && t === 'Plugin bound was revoked by “the marketplace” and disabled'
    && t !== revokedNotice('Plugin bound').title && w.revs.revokedBy(Y, '1.0.0') === 'the marketplace', J({ name: w.src?.name, y: stateOf(w, Y), notices: w.notices }));
  w.ms!.stop(); w.sp!.stop(); w.revs.stop();
}

async function revPrivateBusyKeeps(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const h = heldRecords();
  const busy = { on: false };
  const w = world(u, idx, { priv, later: h.later, bindingBusy: busy });
  const Q = 'dev.example.official', Y = 'dev.example.bound', B = 'dev.example.bundled';
  recordAt(w, writePlugin(w.installed, base(Q)));
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  writePlugin(w.bundled, base(B));
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const known = [stateOf(w, Y), w.notices.length];
  // The binding cannot be read now (records.ts `busy`): the source's next catalog still revokes Y and now also Q and B. Y's hold stays (no second
  // notice); Q and B are not taken and nothing is recorded for them; a retry is owed. Read again: still only Y.
  busy.on = true;
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y), rev(Q), rev(B)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const during = [Y, Q, B].map(id => stateOf(w, id));
  const yKept = w.revs.revocationOf(Y, '1.0.0') !== null && w.revs.revokedBy(Y, '1.0.0') === 'Brask Logistics';
  const toldDuring = w.notices.length;
  const notifiedDuring = J((rawState(w).notifiedRevoked as Obj | undefined)?.[Y]);
  const recDuring = aRecord(u, A);
  const owed = h.retries.length;
  busy.on = false;
  h.retries.splice(0).forEach(f => f());
  await ticks(40);
  const readAgain = [Y, Q, B].map(id => stateOf(w, id));
  w.ms!.stop(); w.sp!.stop();
  // A restart while the records are still held: Y is held off before anything starts it (source_busy), its notice is not forgotten; once they
  // read, the owed retry revokes it again without telling it twice.
  const h2 = heldRecords();
  h2.held.on = true;
  const w2 = world(u, idx, { priv, recordsRead: h2.io, later: h2.later });
  await boot(w2);
  const atRestart = [stateOf(w2, Y), stateOf(w2, B)];
  const notifiedHeld = J((rawState(w2).notifiedRevoked as Obj | undefined)?.[Y]);
  h2.held.on = false;
  h2.retries.splice(0).forEach(f => f());
  await ticks(40);
  check('REV-private-busy-keeps-existing: a source\'s hold applied while the binding was known stays while it is not known, untold again; the same catalog takes no other plugin; a restart with the records held keeps its notice and the retry revokes it again untold',
    J(known) === J(['disabled/revoked', 1]) && J(during) === J(['disabled/revoked', 'running/-', 'running/-']) && yKept && toldDuring === 1 && notifiedDuring === '"1.0.0"'
    && J(recDuring) === J([Y]) && owed >= 1 && J(readAgain) === J(['disabled/revoked', 'running/-', 'running/-']) && w.notices.length === 1
    && J(atRestart) === J(['disabled/source_busy', 'running/-']) && !w2.starts.includes(Y) && notifiedHeld === '"1.0.0"'
    && stateOf(w2, Y) === 'disabled/revoked' && w2.reg.state(Q) === 'running' && w2.reg.state(B) === 'running' && w2.notices.length === 0,
    J({ known, during, yKept, toldDuring, notifiedDuring, recDuring, owed, readAgain, atRestart, notifiedHeld, y: stateOf(w2, Y), q: stateOf(w2, Q), b: stateOf(w2, B), notices: w2.notices }));
  w2.ms!.stop(); w2.sp!.stop();
  // The quit path (main.ts marketUiStop): stop() ends the revocations' owed retry (armed once, however many answers owed it).
  const h3 = heldRecords(), r3 = heldRecords();
  h3.held.on = true;
  const w3 = world(u, idx, { priv, recordsRead: h3.io, later: h3.later, revLater: r3.later });
  await boot(w3);
  const armed = r3.retries.length, liveBefore = r3.armed();
  w3.sp!.stop(); w3.revs.stop();
  const liveAfter = r3.armed();
  h3.held.on = false;
  r3.retries.splice(0).forEach(f => f());
  h3.retries.splice(0).forEach(f => f());
  check('REV-private-busy-retry-stops: a retry owed while the binding is not known is armed once; stop() cancels it and nothing applies after it',
    armed === 1 && liveBefore === 1 && liveAfter === 0 && stateOf(w3, Y) === 'disabled/source_busy' && w3.notices.length === 0, J({ armed, liveBefore, liveAfter, y: stateOf(w3, Y) }));
  w3.ms!.stop();
}

async function revPrivateNeverBundled(): Promise<void> {
  const idx = new FakeIndex();
  const priv = new FakeIndex(BRASK, throwawaySigner());
  const u = newProfile();
  const w = world(u, idx, { priv });
  const Y = 'dev.example.bound', B = 'dev.example.bundled';
  recordAt(w, writePlugin(w.installed, base(Y)), w.src);
  recordAt(w, writePlugin(w.bundled, base(B)), w.src); // a stale record (installed from the source before the app came with the same id)
  const A = w.src!.id;
  idx.publish({ generated: clock - 3_600_000 });
  priv.publish({ generated: clock - 3_600_000 });
  await boot(w);
  await w.ms!.checkNow();
  clock += 60_000;
  priv.publish({ generated: clock - 1000, revoked: [rev(Y), rev(B)] });
  await w.ms!.checkNow(A);
  await ticks(40);
  const known = [stateOf(w, Y), stateOf(w, B), w.revs.revocationOf(B, '1.0.0') !== null, w.revs.revokedBy(B, '1.0.0') ?? null];
  const rec = aRecord(u, A);
  w.ms!.stop(); w.sp!.stop();
  // A start with the install records held: the source still revokes B; it runs, and no retry is owed for it.
  const h = heldRecords(), r = heldRecords();
  h.held.on = true;
  const w2 = world(u, idx, { priv, recordsRead: h.io, later: h.later, revLater: r.later });
  await boot(w2);
  const held = [stateOf(w2, B), w2.revs.revocationOf(B, '1.0.0') !== null, w2.starts.includes(B)];
  h.held.on = false;
  h.retries.splice(0).forEach(f => f());
  r.retries.splice(0).forEach(f => f());
  await ticks(40);
  const readAgain = [stateOf(w2, Y), stateOf(w2, B)];
  // The official index's revocation still reaches it (it covers the plugins that come with the app), in the marketplace's words.
  clock += 60_000;
  idx.publish({ generated: clock - 1000, revoked: [rev(B)] });
  await w2.client.checkNow();
  await ticks(40);
  check('REV-private-never-bundled: a plugin that comes with the app never takes a source\'s revocation, whatever an install record names, the records read or held; the official index\'s still reaches it',
    J(known) === J(['disabled/revoked', 'running/-', false, null]) && J(rec) === J([Y]) && J(held) === J(['running/-', false, true]) && J(readAgain) === J(['disabled/revoked', 'running/-'])
    && stateOf(w2, B) === 'disabled/revoked' && w2.revs.revokedBy(B, '1.0.0') === undefined && w2.notices.length === 1
    && w2.notices[0].title === 'Plugin bundled was revoked by the marketplace and disabled',
    J({ known, rec, held, readAgain, b: stateOf(w2, B), notices: w2.notices }));
  w2.ms!.stop(); w2.sp!.stop();
}

async function main(): Promise<void> {
  const run = async (name: string, f: () => Promise<void>): Promise<void> => {
    try { await f(); } catch (e) { check(`${name} ran`, false, `threw ${String((e as { code?: unknown })?.code ?? '')} ${(e as Error)?.stack ?? String(e)}`); }
  };
  await run('rvRunning', rvRunning);
  await run('rvRecordFaithful', rvRecordFaithful);
  await run('rvThrowKeepsRegistry', rvThrowKeepsRegistry);
  await run('rvOwnRule', rvOwnRule);
  await run('rvVersions', rvVersions);
  await run('rvStaleAndRollback', rvStaleAndRollback);
  await run('rvBadIndexGate', rvBadIndexGate);
  await run('rvHeldNull', rvHeldNull);
  await run('rvWritesFail', rvWritesFail);
  await run('rvStateBusy', rvStateBusy);
  await run('rvTheme', rvTheme);
  await run('rvHome', rvHome);
  await run('rvDuringInstall', rvDuringInstall);
  await run('SRC-revoke-scope', srcRevokeScope);
  await run('SRC-remove-readd', srcRemoveReadd);
  await run('SRC-store-corrupt', srcStoreCorrupt);
  await run('SRC-store-busy', srcStoreBusy);
  await run('REV-private-busy', revPrivateBusy);
  await run('REV-private-busy-keeps', revPrivateBusyKeeps);
  await run('REV-private-never-bundled', revPrivateNeverBundled);
  await run('REV-private-busy-race', revPrivateBusyRace);
  await run('REV-private-retry-backoff', revPrivateRetryBackoff);
  await run('REV-notice-kept', revNoticeKept);
  await run('REV-private-name-like-marketplace', revNameLikeMarketplace);
  const home = os.homedir();
  const leaks = logLines.filter(l => l.includes(root) || (!root.startsWith(home) && l.includes(home)) || /https?:\/\//.test(l));
  check('RV-log-no-path', leaks.length === 0, leaks.slice(0, 3).join(' | '));
  fs.rmSync(root, { recursive: true, force: true });
  suite.end();
  process.exit();
}

void main();
