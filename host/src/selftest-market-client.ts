// Node-only self-test of the marketplace index client: node dist/selftest-market-client.js
// The real fetchBounded, minisign verification, index parsers and fs run against test/fake-release/server.mjs on 127.0.0.1 (the server
// signs heads with the committed TEST index key; `signWith: 'release'` with the TEST release key); the clock and the timers are fakes.
// Every file lives in a throwaway temp dir; every socket the run opens is checked to be 127.0.0.1, and the fake server ends with the run.
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fetchBounded, type FetchResult } from './fetchbounded';
import { trustedKeys } from './trustkeys';
import { verifyMinisign } from './minisign';
import { INDEX_EVERY_MS, INDEX_RETRY_MS, INDEX_URL, MARKET_URL_PREFIX } from './market/indexformat';
import { MarketClient, MarketStateFile, indexErrorOf, type IndexState, type MarketClientDeps } from './market/client';
import { UpdateCheckSwitch, appMarketSources, appUpdateCheck, marketConfig, marketDir, updatesCheckOn, wireUpdateCheck } from './market/wire';
import { sourceKeysOf } from './market/sources';
import { selftest } from './selfcheck';

const suite = selftest('market-client');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.replace(/\r?\n/g, ' | ').slice(0, 700) : ''}`);
};
const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const waitFor = async (pred: () => boolean, ms = 10_000): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await sleep(10); } return pred(); };
const VERSION = '0.9.0';
const UA = `EVE-Cyno/${VERSION}`;

// ---- every socket goes to 127.0.0.1 (no request ever reaches the network) -------------------------------------------------------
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

// ---- the client's log lines (console), kept for MC-log -------------------------------------------------------------------------
const logLines: string[] = [];
for (const k of ['log', 'warn', 'error'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => { const l = a.map(String).join(' '); if (!/^(PASS|FAIL|SELFTEST|NOTE DRIFT|SKIP)/.test(l)) logLines.push(l); orig(...a); };
}

// ---- state.json writes refused on demand (portable: Windows ignores a read-only folder) -----------------------------------------
// atomicfile.ts opens every temp file with O_EXCL as `<file>.<pid>.<hex>.tmp`; while `refuseStateWrites` is set, the temp file of state.json
// is refused, so a patch of state.json fails and every other file is written as usual.
let refuseStateWrites = false;
{
  const fsMod = require('node:fs') as { openSync: (...a: unknown[]) => number };
  const realOpen = fsMod.openSync;
  fsMod.openSync = function (this: unknown, ...a: unknown[]): number {
    if (refuseStateWrites && typeof a[0] === 'string' && /^state\.json\.\d+\.[0-9a-f]+\.tmp$/.test(path.basename(a[0]))) throw Object.assign(new Error('refused'), { code: 'EACCES' });
    return realOpen.apply(this, a);
  };
}

// ---- the fake release server ---------------------------------------------------------------------------------------------------
type Req = { method: string; path: string; query: boolean; ua: string | null; cookie: boolean; authorization: boolean; referer: boolean; ifNoneMatch: string | null };
type Server = { port: number; base: string; prefix: string; url: string; control(s: unknown): Promise<void>; log(): Promise<Req[]>; clear(): Promise<void>; stop(): void };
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
    port, base, prefix: `${base}/v1/`, url: `${base}/v1/index.json`,
    control: async s => { await ctl('POST', '/__control', s); },
    log: async () => JSON.parse(await ctl('GET', '/__control/log')) as Req[],
    clear: async () => { await ctl('POST', '/__control/clear'); },
    stop: () => { try { proc.stdin!.end(); } catch { /* gone */ } proc.kill(); },
  };
}
/** A loopback port nothing listens on: a request to it is refused (`offline`). */
const closedPort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
  s.on('error', reject);
});

// ---- index scenarios -------------------------------------------------------------------------------------------------------------
const DAY = 86_400_000;
const G1 = '2026-10-20T00:00:00Z', G2 = '2026-10-21T00:00:00Z', G3 = '2026-10-22T00:00:00Z';
const at = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString().replace(/\.000Z$/, 'Z');
const REVOKED = [{ id: 'dev.example.bad', versions: '*', reason: 'Malware', date: '2026-10-19' }];
type Obj = Record<string, unknown>;
const listing = (srv: Server, name = 'Intel Board'): Obj => ({
  id: 'dev.example.intel', type: 'plugin', name, author: 'Example Author', summary: 'Shows intel reports', description: 'A board.', categories: ['intel'], source: null,
  versions: [{ version: '1.2.0', released: '2026-10-01', changes: 'First.', archive: { url: `${srv.prefix}archives/dev.example.intel-1.2.0.zip`, sha256: 'ab'.repeat(32), size: 1234 }, engines: '^1.0.0', permissions: { overlays: true } }],
});
const catalogAt = (srv: Server, generated: string, name?: string): Obj => ({ schema: 1, generated, plugins: [listing(srv, name)], revoked: REVOKED });
type Ix = { generated: string; expires?: string; catalog?: Obj; etag?: string; signWith?: string; catalogMode?: string; headStatus?: number };
const scn = (srv: Server, o: Ix): { index: Obj } => ({
  index: {
    head: { schema: 1, generated: o.generated, expires: o.expires ?? at(o.generated, 60 * DAY) }, catalog: o.catalog ?? catalogAt(srv, o.generated),
    ...(o.etag ? { etag: o.etag } : {}), ...(o.signWith ? { signWith: o.signWith } : {}), ...(o.catalogMode ? { catalogMode: o.catalogMode } : {}), ...(o.headStatus ? { headStatus: o.headStatus } : {}),
  },
});
/** The bytes the fake server serves for a scenario (it fills the head's `catalog` from the catalog it serves). */
function served(srv: Server, s: { index: Obj }): { head: Buffer; catalog: Buffer; catSha: string } {
  const ix = s.index as { head: Obj; catalog: Obj };
  const catalog = Buffer.from(JSON.stringify(ix.catalog), 'utf8'), catSha = sha(catalog);
  const head = Buffer.from(JSON.stringify({ ...ix.head, catalog: { url: `${srv.prefix}catalog/${catSha}.json`, sha256: catSha, size: catalog.length } }), 'utf8');
  return { head, catalog, catSha };
}

// ---- the client under test -------------------------------------------------------------------------------------------------------
type Timer = { fn: () => void; ms: number; live: boolean };
type Env = {
  dir: string; timers: Timer[]; clock: { now: number }; fetches: string[]; states: IndexState[];
  flags: { offline: boolean; checkOn: boolean | 'throw'; answer: ((path: string) => FetchResult | null) | null };
  deps: MarketClientDeps; make(over?: Partial<MarketClientDeps>): MarketClient; fire(ms: number): number; live(): Timer[];
  file(name: string): Buffer | null; stateJson(): Obj | null;
};
const tmpDirs: string[] = [];
let CLOSED = 0;
function mkEnv(srv: Server, over: Partial<MarketClientDeps> = {}): Env {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-mkt-'));
  tmpDirs.push(root);
  const dir = path.join(root, 'market');
  const timers: Timer[] = [], fetches: string[] = [], states: IndexState[] = [];
  const clock = { now: Date.parse(G3) + DAY };
  const flags: Env['flags'] = { offline: false, checkOn: true, answer: null };
  const deps: MarketClientDeps = {
    dir, keys: trustedKeys('index', true), indexUrl: srv.url, prefix: srv.prefix, allowLoopbackHttp: true, userAgent: UA,
    fetch: async (url, o) => {
      const p = new URL(url).pathname;
      fetches.push(p);
      const a = flags.answer?.(p) ?? null; // a scripted answer (one fetchBounded never gives, or a throw)
      return a ?? fetchBounded(flags.offline ? url.replace(srv.base, `http://127.0.0.1:${CLOSED}`) : url, o);
    },
    checkOn: () => { if (flags.checkOn === 'throw') throw new Error('switch'); return flags.checkOn; }, now: () => clock.now,
    later: (fn, ms) => { const t: Timer = { fn, ms, live: true }; timers.push(t); return () => { t.live = false; }; },
    ...over,
  };
  const read = (name: string): Buffer | null => { try { return fs.readFileSync(path.join(dir, name)); } catch { return null; } };
  return {
    dir, timers, clock, fetches, states, flags, deps,
    make: (o = {}) => { const c = new MarketClient({ ...deps, ...o }); c.onChange(s => states.push(s)); return c; },
    fire: ms => { let n = 0; for (const t of timers.filter(x => x.live && x.ms === ms)) { t.live = false; n++; t.fn(); } return n; },
    live: () => timers.filter(t => t.live),
    file: read,
    stateJson: () => { const b = read('state.json'); if (!b) return null; try { return JSON.parse(b.toString('utf8')) as Obj; } catch { return null; } },
  };
}
const allReqs: Req[] = [];
/** One check group: the server's log is cleared before and kept after (MC-no-identifiers reads all of them). */
async function group(name: string, srv: Server, f: () => Promise<void>): Promise<void> {
  try { await srv.clear(); await f(); }
  catch (e) { check(name, false, `threw ${String((e as Error)?.stack ?? e)}`); }
  finally { try { allReqs.push(...await srv.log()); } catch { /* the server is gone */ } }
}
const paths = (r: Req[]) => r.map(x => x.path);
const phaseOf = (s: IndexState) => (s.phase === 'error' ? `error ${s.reason}` : s.phase);

// ---- pure parts ----------------------------------------------------------------------------------------------------------------
function pureChecks(): void {
  check('MC-error-map', indexErrorOf('offline') === 'offline' && indexErrorOf('timeout') === 'offline' && indexErrorOf('http_status') === 'unavailable'
    && indexErrorOf('bad_url') === 'bad_index' && indexErrorOf('too_large') === 'too_large' && indexErrorOf('not_public') === 'offline');

  const ids = (k: readonly { keyId: string }[]) => k.map(x => x.keyId).join(',');
  // The product release keys (primary, standby) and the test release key: none of them may verify an index. Test key ids are never
  // written out here (PK-no-test-keys): they come from the test build's own key list.
  const TEST_INDEX = ids(trustedKeys('index', true)), TEST_RELEASE = ids(trustedKeys('release', true));
  const RELEASE_IDS = ['AFF5AB971948ED90', '86D7AE88A951FED3', TEST_RELEASE];
  const url = 'http://127.0.0.1:4321/v1/index.json';
  const prod = marketConfig({ testBuild: false, env: { EVECYNO_TEST_INDEX_URL: url } });
  const test = marketConfig({ testBuild: true, env: { EVECYNO_TEST_INDEX_URL: url } });
  check('MC-config-product', prod.indexUrl === INDEX_URL && prod.prefix === MARKET_URL_PREFIX && !prod.allowLoopbackHttp && ids(prod.keys) === '38CDA934D4E16F2B,7DE598B6FEDF1D45'
    && !prod.keys.some(k => RELEASE_IDS.includes(k.keyId)), J({ ...prod, keys: ids(prod.keys) }));
  check('MC-config-test', test.indexUrl === url && test.prefix === 'http://127.0.0.1:4321/v1/' && test.allowLoopbackHttp && ids(test.keys) === ids(trustedKeys('index', true))
    && test.keys.length === 1 && /^[0-9A-F]{16}$/.test(TEST_INDEX) && /^[0-9A-F]{16}$/.test(TEST_RELEASE) && !test.keys.some(k => RELEASE_IDS.includes(k.keyId)), J({ ...test, keys: ids(test.keys) }));
  const refused = ['', 'https://127.0.0.1:4321/v1/index.json', 'http://localhost:4321/v1/index.json', 'http://127.0.0.1/v1/index.json', 'http://127.0.0.1:4321/v1/index.json?x=1',
    'http://127.0.0.1:4321/v1/index.json#f', 'http://u:p@127.0.0.1:4321/v1/index.json', 'http://127.0.0.1:4321/v2/index.json', 'http://127.0.0.1:4321/index.json',
    'http://127.0.0.1:04321/v1/index.json', 'http://127.0.0.2:4321/v1/index.json', 'http://[::1]:4321/v1/index.json', 'not a url'];
  const got = refused.map(u => marketConfig({ testBuild: true, env: { EVECYNO_TEST_INDEX_URL: u } }));
  const none = marketConfig({ testBuild: true, env: {} });
  check('MC-test-build-no-url-config', [...got, none].every(c => c.indexUrl === null && !c.allowLoopbackHttp && ids(c.keys) === TEST_INDEX),
    J(got.map((c, i) => [refused[i], c.indexUrl])));
  check('MC-market-dir', marketDir(path.join('a', 'b')) === path.join('a', 'b', 'market'));

  // The product config with private sources present. Adding sources changes nothing of the official index (URL, prefix, keys),
  // a source is never given a product key, and a source cannot claim the official index's own prefix.
  {
    const before = J({ ...prod, keys: ids(prod.keys) });
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-mkt-prod-'));
    tmpDirs.push(d);
    const official = new MarketClient({ dir: marketDir(d), ...prod, userAgent: UA, fetch: fetchBounded, checkOn: () => false, now: Date.now, later: () => () => {}, admit: () => ({ ok: true }) as never });
    const sourceKey = Buffer.concat([Buffer.from('Ed', 'latin1'), crypto.randomBytes(8), crypto.randomBytes(32)]).toString('base64');
    const { store } = appMarketSources({ version: VERSION, userData: d, testBuild: false, env: {}, official, checkOn: () => false, records: { boundSource: () => undefined, entries: () => [] }, onDamaged: () => {} });
    const added = store.add({ name: 'Brask Logistics', indexUrl: 'https://plugins.brask.example/v1/index.json', keys: [sourceKey] });
    let officialRefused = false;
    try { store.add({ name: 'Mirror', indexUrl: INDEX_URL, keys: [sourceKey] }); } catch { officialRefused = true; }
    const after = marketConfig({ testBuild: false, env: { EVECYNO_TEST_INDEX_URL: url } });
    const productIds = [...trustedKeys('index', false), ...trustedKeys('release', false)].map(k => k.keyId);
    const own = sourceKeysOf(added).map(k => k.keyId);
    check('MC-config-product-with-sources', J({ ...after, keys: ids(after.keys) }) === before && after.indexUrl === INDEX_URL && after.prefix === MARKET_URL_PREFIX
      && ids(after.keys) === '38CDA934D4E16F2B,7DE598B6FEDF1D45' && own.length === 1 && !own.some(i => productIds.includes(i))
      && added.keys.every(k => k === sourceKey) && officialRefused, J({ own, officialRefused, after: ids(after.keys) }));
  }

  // vendorDrift itself, on a made-up tree (the real comparison below only reports the drift that exists today).
  {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-drift-'));
    tmpDirs.push(t);
    fs.mkdirSync(path.join(t, 'host', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(t, 'host', 'dist', 'same.js'), 'a');
    fs.writeFileSync(path.join(t, 'host', 'dist', 'diff.js'), 'b');
    fs.writeFileSync(path.join(t, 'host', 'dist', 'buildinfo.js'), 'test form');
    const f = (body: string, origin = 'build') => ({ sha256: sha(Buffer.from(body)), origin });
    const got = vendorDrift({ 'host/dist/same.js': f('a'), 'host/dist/diff.js': f('x'), 'host/dist/gone.js': f('c'), 'host/dist/buildinfo.js': f('product form'), 'host/package.json': f('z', 'generated') }, t, Buffer.from('product form'));
    const noProduct = vendorDrift({ 'host/dist/buildinfo.js': f('product form') }, t, null);
    check('TK-vendor-drift-detects', J(got) === J(['host/dist/diff.js', 'host/dist/gone.js']) && J(noProduct) === J(['host/dist/buildinfo.js']), J({ got, noProduct }));
  }

  // The sibling eve-cyno-plugins checkout (the index tools' vendored copy of this app's index keys and host code).
  {
    const root = path.resolve(__dirname, '../..');
    const siblings = [path.resolve(root, '..', 'eve-cyno-plugins')];
    const common = cp.spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
    if (common.status === 0 && common.stdout.trim()) siblings.push(path.resolve(path.dirname(common.stdout.trim()), '..', 'eve-cyno-plugins'));
    const plugins = siblings.find(d => fs.existsSync(path.join(d, 'vendor', 'eve-cyno-host')));
    const strict = process.env.EVECYNO_VENDOR_STRICT === '1';
    const vendor = plugins ? path.join(plugins, 'vendor', 'eve-cyno-host') : '';
    if (!plugins) console.log('SKIP TK-index-keys-match-plugins: no eve-cyno-plugins checkout beside this repository (vendored index keys not compared)');
    else {
      const names = ['index.pub', 'index-standby.pub'];
      const differ = names.filter(n => { try { return !fs.readFileSync(path.join(vendor, 'host', 'src', 'keys', n)).equals(fs.readFileSync(path.join(root, 'host', 'src', 'keys', n))); } catch { return true; } });
      check('TK-index-keys-match-plugins', differ.length === 0, differ.join());
    }
    const manifestFile = path.join(vendor, 'MANIFEST.json');
    if (!plugins || !fs.existsSync(manifestFile)) {
      if (strict) check('TK-vendor-closure-match', false, 'EVECYNO_VENDOR_STRICT=1 and no eve-cyno-plugins checkout or MANIFEST.json beside this repository');
      else console.log('SKIP TK-vendor-closure-match: no eve-cyno-plugins checkout or MANIFEST.json beside this repository');
    } else {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { files: Record<string, { sha256: string; origin: string }> };
      // buildinfo.js: the vendored copy is the product build's; this suite builds the test form, so it is compared with the product form.
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-buildinfo-'));
      tmpDirs.push(tmp);
      const r = cp.spawnSync(process.execPath, [path.join(root, 'host', 'scripts', 'write-buildinfo.mjs'), 'product', tmp], { encoding: 'utf8' });
      const productBuildinfo = r.status === 0 ? fs.readFileSync(path.join(tmp, 'buildinfo.js')) : null;
      const drift = vendorDrift(manifest.files, root, productBuildinfo);
      if (strict) check('TK-vendor-closure-match', drift.length === 0, drift.join());
      else if (drift.length) console.log(`NOTE DRIFT ${drift.join(' ')}: re-vendor with node tools/vendor-host.mjs in eve-cyno-plugins (EVECYNO_VENDOR_STRICT=1 makes it fail)`);
      else check('TK-vendor-closure-match', true);
    }
  }

  // The market reads the updater's one "Check for updates" switch, without touching the file.
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-mkt-'));
  tmpDirs.push(d);
  const on = updatesCheckOn(d), f = path.join(d, 'updates.json');
  const answers: boolean[] = [on()];
  fs.writeFileSync(f, J({ check: false, auto: true })); answers.push(on());
  fs.writeFileSync(f, J({ check: true })); answers.push(on());
  fs.writeFileSync(f, '{broken'); answers.push(on());
  const kept = fs.readFileSync(f, 'utf8') === '{broken' && fs.readdirSync(d).length === 1;
  check('MC-check-switch', J(answers) === J([true, false, true, true]) && kept, J({ answers, kept }));
  // Only a missing file or bad JSON reads as on; a file that is there but cannot be read (held, denied) reads as off.
  const thrower = (code?: string) => updatesCheckOn(d, () => { throw Object.assign(new Error('read'), code ? { code } : {}); })();
  const reads = { ENOENT: thrower('ENOENT'), EBUSY: thrower('EBUSY'), EPERM: thrower('EPERM'), EACCES: thrower('EACCES'), EISDIR: thrower('EISDIR'), none: thrower(),
    text: updatesCheckOn(d, () => '{"check":false}')(), bad: updatesCheckOn(d, () => '{x')() };
  const dirD = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-mkt-'));
  tmpDirs.push(dirD);
  fs.mkdirSync(path.join(dirD, 'updates.json'));
  const realDir = updatesCheckOn(dirD)();
  check('MC-check-switch-read-error', J(reads) === J({ ENOENT: true, EBUSY: false, EPERM: false, EACCES: false, EISDIR: false, none: false, text: false, bad: true }) && realDir === false,
    J({ reads, realDir }));

  // updates.json is read again only when its mtime or size changed (the switch is asked per row and per progress tick);
  // a read the file refuses for a moment (EBUSY) keeps the last value read, not "off" (the rows would flicker).
  {
    const cd = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-mkt-'));
    tmpDirs.push(cd);
    const cf = path.join(cd, 'updates.json');
    let reads = 0, busy = false;
    const cached = updatesCheckOn(cd, file => { reads++; if (busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.readFileSync(file, 'utf8'); });
    fs.writeFileSync(cf, J({ check: true }));
    const first = [cached(), cached(), cached(), cached()];
    const once = reads;
    fs.writeFileSync(cf, J({ check: true, auto: false }));
    busy = true;
    const held = cached();
    busy = false;
    fs.writeFileSync(cf, J({ check: false }));
    const changed = cached();
    check('MC-check-switch-cache one read while updates.json is unchanged; EBUSY keeps the last value; a change is read',
      J(first) === J([true, true, true, true]) && once === 1 && held === true && changed === false, J({ first, once, held, changed, reads }));
  }

  // UpdateCheckSwitch follows the app updater (Updater.onCheck; here a stand-in): until the updater sets it, the persisted
  // value (read only, a read error off); then the updater's value alone. The first set of the run reaches the listeners (the updater wrote the
  // file before it told), then only a change.
  {
    const sd = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-mkt-'));
    tmpDirs.push(sd);
    const uf = path.join(sd, 'updates.json');
    fs.writeFileSync(uf, J({ check: false }));
    const fns = new Set<(on: boolean) => void>();
    const updater = { onCheck: (fn: (on: boolean) => void) => { fns.add(fn); return () => { fns.delete(fn); }; } };
    const setCheck = (on: boolean): void => { for (const fn of [...fns]) fn(on); };
    const sw = new UpdateCheckSwitch(updatesCheckOn(sd));
    const heard: boolean[] = [], calls: string[] = [];
    sw.onChange(() => { throw new Error('a listener that throws'); });
    sw.onChange(on => heard.push(on));
    const persisted = sw.on();
    const off = wireUpdateCheck({ check: sw, updater, market: { checkChanged: () => { calls.push('market'); } }, updates: { checkChanged: () => { calls.push('updates'); } } });
    setCheck(false); // the first set of the run (the persisted value already): heard once
    setCheck(false); // the same again: nothing
    const a = [sw.on(), J(heard), J(calls)];
    setCheck(true);
    fs.writeFileSync(uf, J({ check: false })); // the file is persistence only once the updater set the switch in this run
    const b = [sw.on(), J(heard), calls.length];
    setCheck(true);
    setCheck(false);
    const c = [sw.on(), J(heard), calls.length];
    off();
    setCheck(true);
    const d = [sw.on(), heard.length, calls.length, fns.size];
    const thrower = new UpdateCheckSwitch(() => { throw new Error('read'); }).on();
    const noFile = appUpdateCheck(path.join(sd, 'nowhere'), false).on();
    check('MC-check-switch-follow', persisted === false && J(a) === J([false, '[false]', J(['market', 'updates'])]) && J(b) === J([true, '[false,true]', 4])
      && J(c) === J([false, '[false,true,false]', 6]) && J(d) === J([false, 3, 6, 0]) && thrower === false && noFile === true,
      J({ persisted, a, b, c, d, thrower, noFile }));
  }

  // MarketStateFile: atomic, keys it does not know kept, a key patched to undefined removed, malformed fields read as absent.
  const sf = path.join(d, 'state.json'), store = new MarketStateFile(sf);
  const seen = { generated: G1, catalog: 'cd'.repeat(32), catalogGenerated: G1 };
  const readRaw = (): Obj => { try { return JSON.parse(fs.readFileSync(sf, 'utf8')) as Obj; } catch { return {}; } };
  const w1 = store.patch({ etag: '"a"', seen, verifiedAt: 5 });
  const raw1 = readRaw();
  fs.writeFileSync(sf, J({ ...raw1, future: { x: 1 }, skipped: { 'dev.example.intel': '1.2.0', 'Bad Id': '1.0.0', 'dev.example.two': 'x' }, autoPlugins: false }));
  const w2 = store.patch({ etag: undefined, verifiedAt: 7 });
  const raw2 = readRaw();
  const r2 = store.read();
  fs.writeFileSync(sf, J({ seen: { generated: '2026-10-20', catalog: 'cd'.repeat(32) }, etag: 'no quotes', verifiedAt: 'x', staged: { 'dev.example.intel': { version: '1.0.0', sha256: 'zz', dir: 'a' } } }));
  const r3 = store.read();
  const leftovers = fs.readdirSync(d).filter(n => n.endsWith('.tmp'));
  check('MS-state-file', w1 && w2 && J(raw1) === J({ etag: '"a"', seen, verifiedAt: 5 }) && J((raw2 as Obj).future) === J({ x: 1 }) && !('etag' in raw2) && raw2.verifiedAt === 7
    && J(r2.seen) === J(seen) && r2.etag === undefined && r2.verifiedAt === 7 && r2.autoPlugins === false && J(r2.skipped) === J({ 'dev.example.intel': '1.2.0' })
    && J(r3) === J({ status: 'ok' }) && leftovers.length === 0, J({ raw1, raw2, r2, r3, leftovers }));
}

// ---- the client against the fake server -------------------------------------------------------------------------------------------
async function clientChecks(srv: Server): Promise<void> {
  await group('MC-first-ok', srv, async () => {
    const e = mkEnv(srv);
    const s1 = scn(srv, { generated: G1 });
    await srv.control(s1);
    const c = e.make();
    c.load();
    const s = await c.checkNow();
    const want = served(srv, s1);
    const sig = e.file('index.json.minisig')?.toString('utf8') ?? '';
    const v = verifyMinisign(e.file('index.json') ?? Buffer.alloc(0), sig, trustedKeys('index', true));
    const st = e.stateJson();
    const reqs = await srv.log();
    check('MC-first-ok', s.phase === 'ok' && s.held.generated === G1 && s.held.expires === at(G1, 60 * DAY) && s.held.catalogSha256 === want.catSha && s.held.verifiedAt === e.clock.now
      && s.checkedAt === e.clock.now && !!e.file('index.json')?.equals(want.head) && !!e.file('catalog.json')?.equals(want.catalog) && v.ok
      && J(st?.seen) === J({ generated: G1, catalog: want.catSha, catalogGenerated: G1 }) && c.visible() && c.catalog()?.plugins.length === 1 && c.catalog()?.revoked.length === 1
      && J(c.installGate()) === J({ ok: true }) && J(paths(reqs)) === J(['/v1/index.json', '/v1/index.json.minisig', `/v1/catalog/${want.catSha}.json`])
      && hostsSeen.length > 0 && hostsSeen.every(h => h === '127.0.0.1'), J({ s, st, reqs: paths(reqs), v: v.ok, hosts: [...new Set(hostsSeen)] }));
  });

  await group('MC-etag-304', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const c = e.make();
    const a = await c.checkNow();
    const etag = e.stateJson()?.etag;
    await srv.clear();
    e.clock.now += 3_600_000;
    const b = await c.checkNow();
    const reqs = await srv.log();
    // A failed verify blocks installs; a 304 for the held head (the server is back on it) lifts that.
    await srv.control(scn(srv, { generated: G2, etag: '"e2"', signWith: 'garbage' }));
    const f = await c.checkNow(), fgate = c.installGate();
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const back = await c.checkNow();
    // After a restart the ETag of the head load verified (state.json `seen` names it) is sent again.
    const c2 = e.make();
    c2.load();
    await srv.clear();
    const re = await c2.checkNow();
    const rq = await srv.log();
    check('MC-etag-304', a.phase === 'ok' && etag === '"e1"' && b.phase === 'ok' && b.checkedAt === e.clock.now && b.held.verifiedAt === e.clock.now && b.held.generated === G1
      && reqs.length === 1 && reqs[0].path === '/v1/index.json' && reqs[0].ifNoneMatch === '"e1"' && e.stateJson()?.verifiedAt === e.clock.now
      && f.phase === 'error' && f.reason === 'verify_failed' && J(fgate) === J({ ok: false, reason: 'verify_failed' }) && back.phase === 'ok' && J(c.installGate()) === J({ ok: true })
      && re.phase === 'ok' && rq.length === 1 && rq[0].ifNoneMatch === '"e1"',
      J({ a: phaseOf(a), b, etag, reqs, f: phaseOf(f), fgate, back: phaseOf(back), re: phaseOf(re), rq }));
  });

  await group('MC-block-retry', srv, async () => {
    // A `blocked` write to state.json that fails stays pending and is written at the next state change, in both directions,
    // so a restart neither lifts a block nor keeps one that a verified head lifted.
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const c = e.make();
    const a = await c.checkNow();
    await srv.control(scn(srv, { generated: G1, etag: '"e2"', signWith: 'release' }));
    refuseStateWrites = true;
    let b: IndexState;
    try { b = await c.checkNow(); } finally { refuseStateWrites = false; }
    const unsaved = e.stateJson()?.blocked;
    e.flags.offline = true;
    const o1 = await c.checkNow();
    const saved = e.stateJson()?.blocked;
    const r1 = e.make();
    r1.load();
    check('MC-block-retry a block that could not be written is written at the next state change and holds after a restart',
      a.phase === 'ok' && b.phase === 'error' && b.reason === 'verify_failed' && unsaved === undefined && o1.phase === 'error' && o1.reason === 'offline'
      && saved === 'verify_failed' && J(r1.installGate()) === J({ ok: false, reason: 'verify_failed' }), J({ a: phaseOf(a), b: phaseOf(b), unsaved, o1: phaseOf(o1), saved, gate: r1.installGate() }));
    e.flags.offline = false;
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    refuseStateWrites = true;
    let d: IndexState;
    try { d = await c.checkNow(); } finally { refuseStateWrites = false; }
    const stillOnDisk = e.stateJson()?.blocked;
    e.flags.offline = true;
    const o2 = await c.checkNow();
    const cleared = e.stateJson()?.blocked;
    const r2 = e.make();
    r2.load();
    check('MC-block-retry a lift that could not be written is written at the next state change and holds after a restart',
      d.phase === 'ok' && J(c.installGate()) === J({ ok: true }) && stillOnDisk === 'verify_failed' && o2.phase === 'error' && cleared === undefined
      && J(r2.installGate()) === J({ ok: true }), J({ d: phaseOf(d), stillOnDisk, o2: phaseOf(o2), cleared, gate: r2.installGate() }));
  });

  await group('MC-304-after-failed-commit', srv, async () => {
    // A commit that fails at the ETag clear leaves H1's ETag in state.json while H2 is held; a mirror rolled back to H1 answering 304
    // must not confirm it. The ETag sent is the held head's, kept in memory and set only once its commit succeeded.
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const c = e.make();
    const a = await c.checkNow();
    await srv.control(scn(srv, { generated: G2, etag: '"e2"' }));
    refuseStateWrites = true;
    let b: IndexState;
    try { b = await c.checkNow(); } finally { refuseStateWrites = false; }
    const left = e.stateJson()?.etag;
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    await srv.clear();
    const r = await c.checkNow();
    const reqs = await srv.log();
    check('MC-304-after-failed-commit', a.phase === 'ok' && b.phase === 'error' && b.reason === 'disk' && b.held?.generated === G2 && left === '"e1"'
      && r.phase === 'error' && r.reason === 'rollback' && r.held?.generated === G2 && J(c.installGate()) === J({ ok: false, reason: 'rollback' })
      && reqs.length > 0 && reqs[0].path === '/v1/index.json' && reqs[0].ifNoneMatch === null,
      J({ a: phaseOf(a), b, left, r, gate: c.installGate(), reqs }));
  });

  await group('MC-etag-shape', srv, async () => {
    // An ETag that is not a quoted entity tag is not kept, so it is never sent back.
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, etag: 'abc' }));
    const c = e.make();
    const a = await c.checkNow();
    const st = e.stateJson();
    await srv.clear();
    const b = await c.checkNow();
    const reqs = await srv.log();
    check('MC-etag-shape', a.phase === 'ok' && st !== null && !('etag' in st) && b.phase === 'ok' && reqs.length === 2 && reqs.every(r => r.ifNoneMatch === null), J({ st, reqs }));
  });

  await group('MC-304-unasked', srv, async () => {
    // A 304 to a request that named no ETag (a broken proxy, say) never stands for a head, a signature or a catalog.
    const n304: FetchResult = { ok: true, status: 304 };
    const e = mkEnv(srv);
    e.flags.answer = () => n304;
    const c = e.make();
    c.load();
    const s = await c.checkNow();
    // Holding a verified head whose ETag was never kept (the server sent none): a 304 still does not confirm it.
    const e2 = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1 }));
    const c2 = e2.make();
    const a = await c2.checkNow();
    const at0 = e2.stateJson()?.verifiedAt;
    e2.clock.now += 3_600_000;
    e2.flags.answer = p => (p === '/v1/index.json' ? n304 : null);
    const s2 = await c2.checkNow();
    const kept = e2.stateJson()?.verifiedAt === at0 && s2.held?.verifiedAt === at0;
    const e3 = mkEnv(srv);
    e3.flags.answer = p => (p.endsWith('.minisig') ? n304 : null);
    const s3 = await e3.make().checkNow();
    const e4 = mkEnv(srv);
    e4.flags.answer = p => (p.startsWith('/v1/catalog/') ? n304 : null);
    const s4 = await e4.make().checkNow();
    check('MC-304-unasked', s.phase === 'error' && s.reason === 'unavailable' && s.held === null && !c.visible() && !fs.existsSync(e.dir)
      && a.phase === 'ok' && s2.phase === 'error' && s2.reason === 'unavailable' && kept && J(c2.installGate()) === J({ ok: true })
      && s3.phase === 'error' && s3.reason === 'unavailable' && s4.phase === 'error' && s4.reason === 'unavailable' && s4.held === null && !fs.existsSync(e4.dir),
      J({ s, s2, kept, s3, s4 }));
  });

  await group('MC-fetch-throws', srv, async () => {
    // A throw where none is expected (a bug, an fs error) ends the check as `disk` with the code logged; nothing crashes.
    const e = mkEnv(srv);
    e.flags.answer = () => { throw Object.assign(new Error(`/home/someone/x`), { code: 'EACCES' }); };
    const from = logLines.length;
    const s = await e.make().checkNow();
    const mine = logLines.slice(from).filter(l => l.startsWith('MARKET check_failed'));
    check('MC-fetch-throws', s.phase === 'error' && s.reason === 'disk' && J(mine) === J(['MARKET check_failed EACCES']), J({ s, mine }));
  });

  await group('MC-304-needs-held', srv, async () => {
    // An ETag in state.json without a verified head in the cache is never sent: a 304 must not stand in for a head the client holds.
    const e = mkEnv(srv);
    fs.mkdirSync(e.dir, { recursive: true });
    fs.writeFileSync(path.join(e.dir, 'state.json'), J({ etag: '"e1"' }));
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const c = e.make();
    c.load();
    const s = await c.checkNow();
    const reqs = await srv.log();
    // A verified cache with an ETag in state.json whose `seen` does not name that head (none, or an older head with the same catalog): the
    // ETag is not taken for it.
    const catSha = (e.stateJson()?.seen as Obj)?.catalog;
    const notNamed = async (st: Obj): Promise<{ s: IndexState; held: string | undefined; reqs: Req[] }> => {
      fs.writeFileSync(path.join(e.dir, 'state.json'), J(st));
      const c2 = e.make();
      c2.load();
      const held = c2.state().held?.generated;
      await srv.clear();
      const s2 = await c2.checkNow();
      return { s: s2, held, reqs: await srv.log() };
    };
    const none = await notNamed({ etag: '"e1"' });
    const older = await notNamed({ etag: '"e1"', seen: { generated: '2026-10-19T00:00:00Z', catalog: catSha } });
    check('MC-304-needs-held', s.phase === 'ok' && reqs.length === 3 && reqs.every(r => r.ifNoneMatch === null) && typeof catSha === 'string'
      && [none, older].every(x => x.held === G1 && x.s.phase === 'ok' && x.reqs.length === 2 && x.reqs.every(r => r.ifNoneMatch === null)),
      J({ s: phaseOf(s), reqs, none, older }));
  });

  await group('MC-same-catalog', srv, async () => {
    const e = mkEnv(srv);
    const cat = catalogAt(srv, G1);
    const s1 = scn(srv, { generated: G1, catalog: cat }), s2 = scn(srv, { generated: G2, catalog: cat });
    await srv.control(s1);
    const c = e.make();
    const a = await c.checkNow();
    const catBefore = e.file('catalog.json');
    await srv.control(s2); await srv.clear();
    const b = await c.checkNow();
    const reqs = await srv.log();
    const want = served(srv, s2);
    check('MC-same-catalog', a.phase === 'ok' && b.phase === 'ok' && b.held.generated === G2 && J(paths(reqs)) === J(['/v1/index.json', '/v1/index.json.minisig'])
      && !!catBefore && !!e.file('catalog.json')?.equals(catBefore) && !!e.file('index.json')?.equals(want.head)
      && J(e.stateJson()?.seen) === J({ generated: G2, catalog: want.catSha, catalogGenerated: G1 }), J({ b, reqs: paths(reqs), seen: e.stateJson()?.seen }));
  });

  await group('MC-same-catalog-rewrite', srv, async () => {
    // The held catalog is reused only while catalog.json on disk is that catalog; a copy that is not (lost or damaged
    // after a failed write) is fetched again and written, so the next start's cache is whole.
    const e = mkEnv(srv);
    const cat = catalogAt(srv, G1);
    const s1 = scn(srv, { generated: G1, catalog: cat }), s2 = scn(srv, { generated: G2, catalog: cat });
    await srv.control(s1);
    const c = e.make();
    const a = await c.checkNow();
    const good = e.file('catalog.json')!;
    const bad = Buffer.from(good); bad[40] ^= 0x01;
    fs.writeFileSync(path.join(e.dir, 'catalog.json'), bad);
    await srv.control(s2); await srv.clear();
    const b = await c.checkNow();
    const reqs = await srv.log();
    const next = e.make();
    next.load();
    check('MC-same-catalog-rewrite', a.phase === 'ok' && b.phase === 'ok' && !!e.file('catalog.json')?.equals(good) && next.state().held?.generated === G2 && next.catalog() !== null
      && paths(reqs).some(x => x.startsWith('/v1/catalog/')), J({ b: phaseOf(b), reqs: paths(reqs), next: next.state().held?.generated ?? null }));
  });

  await group('MC-same-catalog-other-size', srv, async () => {
    // A head naming the held catalog's SHA-256 with another size is not the held catalog: it is downloaded and fails its check.
    const e = mkEnv(srv);
    const cat = catalogAt(srv, G1);
    const s1 = scn(srv, { generated: G1, catalog: cat });
    await srv.control(s1);
    const c = e.make();
    const a = await c.checkNow();
    const w = served(srv, s1);
    const s2 = scn(srv, { generated: G2, catalog: cat });
    (s2.index.head as Obj).catalog = { url: `${srv.prefix}catalog/${w.catSha}.json`, sha256: w.catSha, size: w.catalog.length + 1 };
    await srv.control(s2); await srv.clear();
    const b = await c.checkNow();
    const reqs = await srv.log();
    check('MC-same-catalog-other-size', a.phase === 'ok' && b.phase === 'error' && b.reason === 'verify_failed' && b.held?.generated === G1
      && J(c.installGate()) === J({ ok: false, reason: 'verify_failed' }) && J(paths(reqs)) === J(['/v1/index.json', '/v1/index.json.minisig', `/v1/catalog/${w.catSha}.json`]),
      J({ a: phaseOf(a), b, reqs: paths(reqs) }));
  });

  await group('MC-catalog-frozen', srv, async () => {
    // The catalog handed out is frozen all the way down: a consumer cannot drop or change a revocation (after a check and after load).
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1 }));
    const c = e.make();
    await c.checkNow();
    const c2 = e.make();
    c2.load();
    const tries = [c.catalog(), c2.catalog()].map(k => {
      const out: string[] = [];
      const t = (name: string, f: () => void) => { try { f(); out.push(`${name} changed`); } catch { /* refused */ } };
      if (!k) return ['none'];
      t('versions', () => { (k.revoked[0] as { versions: unknown }).versions = []; });
      t('id', () => { (k.revoked[0] as { id: string }).id = 'dev.example.other'; });
      t('archive', () => { k.plugins[0].versions[0].archive.sha256 = 'cd'.repeat(32); });
      t('pop', () => { k.revoked.pop(); });
      t('swap', () => { (k as { revoked: unknown }).revoked = []; });
      return out.concat(k.revoked.length === 1 && k.revoked[0].id === 'dev.example.bad' && k.revoked[0].versions === '*' ? [] : ['lost']);
    });
    check('MC-catalog-frozen', J(tries) === J([[], []]), J(tries));
  });

  await group('MC-catalog-hash-mismatch', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1 }));
    const c = e.make();
    await c.checkNow();
    const before = { head: e.file('index.json'), sig: e.file('index.json.minisig'), cat: e.file('catalog.json'), st: e.stateJson() };
    await srv.control(scn(srv, { generated: G2, catalogMode: 'wrong' }));
    const s = await c.checkNow();
    // Nothing of the refused index is written; state.json gains only the install block (kept across a restart).
    const kept = !!before.head && !!e.file('index.json')?.equals(before.head) && !!e.file('index.json.minisig')?.equals(before.sig!) && !!e.file('catalog.json')?.equals(before.cat!)
      && J(e.stateJson()) === J({ ...before.st, blocked: 'verify_failed' });
    const gate = c.installGate();
    await srv.control(scn(srv, { generated: G2 }));
    const after = await c.checkNow();
    check('MC-catalog-hash-mismatch', s.phase === 'error' && s.reason === 'verify_failed' && s.held?.generated === G1 && kept && c.visible() !== false
      && J(gate) === J({ ok: false, reason: 'verify_failed' }) && after.phase === 'ok' && after.held.generated === G2 && J(c.installGate()) === J({ ok: true })
      && e.stateJson()?.blocked === undefined, J({ s, kept, gate, after: phaseOf(after) }));
  });

  await group('MC-block-bad-index', srv, async () => {
    // A catalog that does not parse (bad_index) or a body over its cap (too_large) closes the install gate as a failed verify
    // does: kept in state.json across a restart, lifted only by a verified head or a 304 for the held one; the held catalog and its revocations stay.
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const c = e.make();
    const a = await c.checkNow();
    await srv.control(scn(srv, { generated: G2, catalog: { ...catalogAt(srv, G2), schema: 2 } }));
    const s = await c.checkNow();
    const gate = c.installGate(), onDisk = e.stateJson()?.blocked, kept = c.catalog()?.revoked.length === 1 && c.state().held?.generated === G1;
    const r1 = e.make();
    r1.load();
    const restarted = r1.installGate();
    // A 304 for the held head (the server is back on G1) lifts it, also for the next start.
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const back = await r1.checkNow();
    const lifted = r1.installGate(), cleared = e.stateJson()?.blocked;
    const r2 = e.make();
    r2.load();
    check('MC-block-bad-index a catalog that does not parse closes the gate; the block holds after a restart; a 304 for the held head lifts it',
      a.phase === 'ok' && s.phase === 'error' && s.reason === 'bad_index' && J(gate) === J({ ok: false, reason: 'bad_index' }) && onDisk === 'bad_index' && kept
      && J(restarted) === J({ ok: false, reason: 'bad_index' }) && r1.catalog()?.revoked.length === 1 && back.phase === 'ok' && J(lifted) === J({ ok: true }) && cleared === undefined
      && J(r2.installGate()) === J({ ok: true }), J({ a: phaseOf(a), s, gate, onDisk, kept, restarted, back: phaseOf(back), lifted, cleared, r2: r2.installGate() }));
    // too_large (a catalog longer than its head declares): the same block; held null after it never lifts it, a verified newer head does.
    await srv.control(scn(srv, { generated: G2, catalogMode: 'grow' }));
    const t = await r2.checkNow();
    const tGate = r2.installGate(), tDisk = e.stateJson()?.blocked;
    const r3 = e.make();
    r3.load();
    const tRestart = r3.installGate();
    // The head itself refused as a broken URL (fetch `bad_url` reads as bad_index): the same, on the restarted client.
    e.flags.answer = p => (p === '/v1/index.json' ? { ok: false, error: 'bad_url' } : null);
    const u = await r3.checkNow();
    e.flags.answer = null;
    const uGate = r3.installGate();
    await srv.control(scn(srv, { generated: G2 }));
    const ok = await r3.checkNow();
    const r4 = e.make();
    r4.load();
    check('MC-block-too-large a catalog over its declared size and a head refused as bad_index close the gate, kept across a restart; a newer verified head lifts it',
      t.phase === 'error' && t.reason === 'too_large' && J(tGate) === J({ ok: false, reason: 'too_large' }) && tDisk === 'too_large' && J(tRestart) === J({ ok: false, reason: 'too_large' })
      && u.phase === 'error' && u.reason === 'bad_index' && J(uGate) === J({ ok: false, reason: 'bad_index' }) && ok.phase === 'ok' && ok.held.generated === G2
      && J(r3.installGate()) === J({ ok: true }) && e.stateJson()?.blocked === undefined && J(r4.installGate()) === J({ ok: true }),
      J({ t: phaseOf(t), tGate, tDisk, tRestart, u: phaseOf(u), uGate, ok: phaseOf(ok), gate: r3.installGate(), r4: r4.installGate() }));
    // An unknown `blocked` value in state.json is ignored (only the reasons the client writes close the gate).
    const sf = path.join(e.dir, 'state.json');
    fs.writeFileSync(sf, J({ ...(e.stateJson() ?? {}), blocked: 'offline' }));
    const r5 = e.make();
    r5.load();
    check('MC-block-unknown-ignored', J(r5.installGate()) === J({ ok: true }), J(r5.installGate()));
  });

  const rollback = async (label: string, first: Ix, second: Ix): Promise<void> => {
    await group(label, srv, async () => {
      const e = mkEnv(srv);
      await srv.control(scn(srv, first));
      const c = e.make();
      const a = await c.checkNow();
      const before = { head: e.file('index.json'), sig: e.file('index.json.minisig'), cat: e.file('catalog.json'), st: e.stateJson() };
      await srv.control(scn(srv, second));
      const s = await c.checkNow();
      const kept = !!before.head && !!e.file('index.json')?.equals(before.head) && !!e.file('index.json.minisig')?.equals(before.sig!) && !!e.file('catalog.json')?.equals(before.cat!)
        && J(e.stateJson()) === J({ ...before.st, blocked: 'rollback' }); // only the install block is written
      // The same after a restart that lost the cache: `seen` alone refuses it.
      for (const f of ['index.json', 'index.json.minisig', 'catalog.json']) fs.rmSync(path.join(e.dir, f), { force: true });
      const c2 = e.make();
      c2.load();
      const s2 = await c2.checkNow();
      // And with state.json gone: the index held in memory refuses it.
      fs.rmSync(path.join(e.dir, 'state.json'), { force: true });
      const s3 = await c.checkNow();
      check(label, a.phase === 'ok' && s.phase === 'error' && s.reason === 'rollback' && s.held?.generated === first.generated && kept && c.catalog()?.revoked.length === 1
        && J(c.installGate()) === J({ ok: false, reason: 'rollback' }) && s2.phase === 'error' && s2.reason === 'rollback' && s2.held === null
        && s3.phase === 'error' && s3.reason === 'rollback' && s3.held?.generated === first.generated && J(e.stateJson()) === J({ blocked: 'rollback' }),
        J({ a: phaseOf(a), s, kept, s2, s3 }));
    });
  };
  await rollback('MC-rollback', { generated: G2 }, { generated: G1 });
  await rollback('MC-rollback-same-time', { generated: G2 }, { generated: G2, catalog: catalogAt(srv, G2, 'Intel Board Two') });
  // An older head that names the very catalog held (re-signed heads share catalogs): refused by the head's own `generated`.
  await rollback('MC-rollback-older-head', { generated: G2, catalog: catalogAt(srv, G1) }, { generated: G1, catalog: catalogAt(srv, G1) });
  // A newer head naming a catalog generated before the newest catalog seen is a rollback too (indexformat.ts:305-306).
  await rollback('MC-rollback-generated', { generated: G2 }, { generated: G3, catalog: catalogAt(srv, G1) });

  await group('MC-release-key-refused', srv, async () => {
    // The real wiring (marketConfig of a test build) with a head signed by the TEST release key.
    const cfg = marketConfig({ testBuild: true, env: { EVECYNO_TEST_INDEX_URL: srv.url } });
    const e = mkEnv(srv, cfg);
    await srv.control(scn(srv, { generated: G1, signWith: 'release' }));
    const c = e.make();
    const s = await c.checkNow();
    const reqs = await srv.log();
    const nothing = !fs.existsSync(e.dir) || fs.readdirSync(e.dir).length === 0;
    await srv.control(scn(srv, { generated: G1 }));
    const ok = await e.make().checkNow();
    check('MC-release-key-refused', cfg.indexUrl === srv.url && s.phase === 'error' && s.reason === 'verify_failed' && s.held === null && nothing
      && J(paths(reqs)) === J(['/v1/index.json', '/v1/index.json.minisig']) && ok.phase === 'ok', J({ s, reqs: paths(reqs), nothing, ok: phaseOf(ok) }));
  });

  await group('MC-expired', srv, async () => {
    const e = mkEnv(srv);
    const t0 = e.clock.now = Date.parse(G1) + 2 * DAY;
    await srv.control(scn(srv, { generated: G1, expires: at(G1, DAY) }));
    const from = logLines.length;
    const c = e.make();
    const s = await c.checkNow();
    const gate = c.installGate(), revoked = c.catalog()?.revoked.length;
    const c2 = e.make();
    c2.load();
    const lines = logLines.slice(from).filter(l => l.startsWith('MARKET'));
    const l = c2.state(), lr = c2.catalog()?.revoked.length, lgate = c2.installGate();
    await srv.control(scn(srv, { generated: G2 }));
    const n = await c2.checkNow();
    // A held head that runs past `expires` after its check reads as stale, without another check.
    e.clock.now = Date.parse(at(G2, 60 * DAY)) + 1000;
    const later = c2.state(), lateGate = c2.installGate();
    check('MC-expired', s.phase === 'stale' && s.held.generated === G1 && s.checkedAt === t0 && J(gate) === J({ ok: false, reason: 'stale' }) && revoked === 1 && c.visible()
      && l.phase === 'stale' && l.held.generated === G1 && l.checkedAt === null && lr === 1 && J(lgate) === J({ ok: false, reason: 'stale' })
      && n.phase === 'ok' && n.held.generated === G2 && later.phase === 'stale' && later.checkedAt === n.checkedAt && J(lateGate) === J({ ok: false, reason: 'stale' })
      && c2.catalog()?.revoked.length === 1 && J(lines) === J(['MARKET idle', 'MARKET checking', 'MARKET stale', 'MARKET stale']), J({ s, gate, l, lgate, n: phaseOf(n), later, lateGate, lines }));
  });

  await group('MC-verify-retry', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, signWith: 'garbage' }));
    const c = e.make();
    c.start();
    const settled = (n: number) => waitFor(() => e.states.filter(x => x.phase !== 'checking' && x.phase !== 'idle').length >= n);
    await settled(1);
    const t1 = e.live().map(t => t.ms);
    const r1 = (await srv.log()).length;
    e.fire(INDEX_RETRY_MS);
    await settled(2);
    const t2 = e.live().map(t => t.ms);
    const r2 = (await srv.log()).length;
    await srv.control(scn(srv, { generated: G1 }));
    e.fire(INDEX_EVERY_MS);
    await settled(3);
    const t3 = e.live().map(t => t.ms), s3 = c.state();
    await srv.control(scn(srv, { generated: G2, signWith: 'garbage' }));
    e.fire(INDEX_EVERY_MS);
    await settled(4);
    const t4 = e.live().map(t => t.ms);
    c.stop();
    const after = e.live().length;
    check('MC-verify-retry', J(t1) === J([INDEX_RETRY_MS]) && r1 === 2 && J(t2) === J([INDEX_EVERY_MS]) && r2 === 4 && s3.phase === 'ok' && J(t3) === J([INDEX_EVERY_MS])
      && J(t4) === J([INDEX_RETRY_MS]) && after === 0, J({ t1, r1, t2, r2, s3: phaseOf(s3), t3, t4, after, states: e.states.map(phaseOf) }));
  });

  await group('MC-cache-reverified', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1 }));
    await e.make().checkNow();
    const st = e.stateJson();
    const good = { head: e.file('index.json')!, sig: e.file('index.json.minisig')!, cat: e.file('catalog.json')! };
    const loadWith = (name: string, bytes: Buffer): IndexState & { cat: boolean; vis: boolean } => {
      for (const [n, b] of [['index.json', good.head], ['index.json.minisig', good.sig], ['catalog.json', good.cat]] as const) fs.writeFileSync(path.join(e.dir, n), n === name ? bytes : b);
      const c = e.make();
      c.load();
      return { ...c.state(), cat: c.catalog() !== null, vis: c.visible() };
    };
    const flip = (b: Buffer, i: number) => { const x = Buffer.from(b); x[i] ^= 0x01; return x; };
    const cases = {
      catalog: loadWith('catalog.json', flip(good.cat, 40)),
      head: loadWith('index.json', flip(good.head, 20)),
      sig: loadWith('index.json.minisig', Buffer.from(good.sig.toString('utf8').replace(/^trusted comment: .*$/m, 'trusted comment: eve-cyno-index v1 2026-10-21T00:00:00Z'))),
      control: loadWith('', Buffer.alloc(0)),
    };
    const refused = [cases.catalog, cases.head, cases.sig].every(x => x.held === null && !x.cat && !x.vis && x.phase === 'idle');
    // `seen` stays, and the next check restores the cache (the same head is not a rollback).
    await srv.clear();
    loadWith('catalog.json', flip(good.cat, 40));
    const c = e.make();
    c.load();
    const again = await c.checkNow();
    check('MC-cache-reverified', refused && cases.control.held?.generated === G1 && cases.control.cat && J(e.stateJson()?.seen) === J(st?.seen) && again.phase === 'ok'
      && !!e.file('catalog.json')?.equals(good.cat) && (await srv.log()).some(r => r.path.startsWith('/v1/catalog/')), J({ cases, again: phaseOf(again) }));
  });

  await group('MC-load-offline', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1 }));
    await e.make().checkNow();
    await srv.clear();
    e.fetches.length = 0;
    const c = e.make();
    c.load();
    const s = c.state();
    check('MC-load-offline', s.phase === 'idle' && s.held?.generated === G1 && c.catalog()?.plugins.length === 1 && e.fetches.length === 0 && (await srv.log()).length === 0
      && J(c.installGate()) === J({ ok: true }) && e.live().length === 0, J({ s, fetches: e.fetches }));
  });

  await group('MC-cache-behind-seen', srv, async () => {
    // A verified cache older than `seen` (files put back from an earlier run) is not held; a cache newer than `seen` brings `seen` up to it.
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1 }));
    await e.make().checkNow();
    const old = ['index.json', 'index.json.minisig', 'catalog.json'].map(n => [n, e.file(n)!] as const);
    await srv.control(scn(srv, { generated: G2 }));
    await e.make().checkNow();
    const seen2 = e.stateJson()?.seen;
    for (const [n, b] of old) fs.writeFileSync(path.join(e.dir, n), b);
    const c = e.make();
    c.load();
    const behind = c.state(), seenAfter = e.stateJson()?.seen;
    fs.rmSync(path.join(e.dir, 'state.json'));
    const c2 = e.make();
    c2.load();
    const caught = e.stateJson()?.seen;
    check('MC-cache-behind-seen', behind.held === null && !c.visible() && (seen2 as Obj)?.generated === G2 && J(seenAfter) === J(seen2) && c2.state().held?.generated === G1
      && J(caught) === J({ generated: G1, catalog: sha(old[2][1]), catalogGenerated: G1 }), J({ behind, seen2, caught }));
  });

  await group('MC-dropped-log', srv, async () => {
    // One malformed listing is dropped and counted, once per catalog (not again for the same catalog).
    const e = mkEnv(srv);
    const bad = { ...listing(srv), id: 'dev.example.other', versions: [{ ...(listing(srv).versions as Obj[])[0], archive: { url: 'https://elsewhere.example/a.zip', sha256: 'ab'.repeat(32), size: 1 } }] };
    await srv.control(scn(srv, { generated: G1, catalog: { ...catalogAt(srv, G1), plugins: [listing(srv), bad] } }));
    const from = logLines.length;
    const c = e.make();
    await c.checkNow();
    await c.checkNow();
    const c2 = e.make();
    c2.load();
    const mine = logLines.slice(from).filter(l => l.startsWith('MARKET catalog'));
    check('MC-dropped-log', c.catalog()?.plugins.length === 1 && c.catalog()?.dropped === 1 && J(mine) === J(['MARKET catalog dropped=1', 'MARKET catalog dropped=1']), J(mine));
  });

  await group('MC-shots-dropped-log', srv, async () => {
    // A malformed `screenshots` field drops that version's shots only; the count is logged once per catalog, like `dropped`.
    const e = mkEnv(srv);
    const l = listing(srv);
    const shotless = { ...l, versions: [{ ...(l.versions as Obj[])[0], screenshots: [] }] };
    await srv.control(scn(srv, { generated: G1, catalog: { ...catalogAt(srv, G1), plugins: [shotless] } }));
    const from = logLines.length;
    const c = e.make();
    await c.checkNow();
    await c.checkNow();
    const c2 = e.make();
    c2.load();
    const mine = logLines.slice(from).filter(x => x.startsWith('MARKET shots-dropped') || x.startsWith('MARKET catalog'));
    const v = c.catalog()?.plugins[0]?.versions[0];
    check('MC-shots-dropped-log', c.catalog()?.plugins.length === 1 && c.catalog()?.dropped === 0 && c.catalog()?.shotsDropped === 1 && v !== undefined && !Object.hasOwn(v, 'screenshots')
      && J(mine) === J(['MARKET shots-dropped 1', 'MARKET shots-dropped 1']), J(mine));
  });

  await group('MC-shots-dropped-tag', srv, async () => {
    // A private source (`tag`) that refuses a listing whose version had a malformed `screenshots`: the listing counts in `dropped`, its shot drops are not counted or logged.
    const e = mkEnv(srv, { tag: l => (l.id === 'dev.example.other' ? null : l) });
    const l = listing(srv);
    const refused = { ...l, id: 'dev.example.other', versions: [{ ...(l.versions as Obj[])[0], screenshots: [] }] };
    await srv.control(scn(srv, { generated: G1, catalog: { ...catalogAt(srv, G1), plugins: [l, refused] } }));
    const from = logLines.length;
    const c = e.make();
    await c.checkNow();
    const mine = logLines.slice(from).filter(x => x.startsWith('MARKET shots-dropped') || x.startsWith('MARKET catalog'));
    check('MC-shots-dropped-tag', c.catalog()?.plugins.length === 1 && c.catalog()?.dropped === 1 && c.catalog()?.shotsDropped === 0
      && J(mine) === J(['MARKET catalog dropped=1']), J({ mine, dropped: c.catalog()?.dropped, shots: c.catalog()?.shotsDropped }));
  });

  await group('MC-unconfigured', srv, async () => {
    const runs: { s: IndexState; fetches: number; timers: number }[] = [];
    for (const over of [{ keys: [] }, { indexUrl: null }, { indexUrl: `${srv.base}/v1/other.json` }] as Partial<MarketClientDeps>[]) {
      const e = mkEnv(srv, over);
      const c = e.make();
      c.start();
      const s = await c.checkNow();
      runs.push({ s, fetches: e.fetches.length, timers: e.timers.length });
    }
    check('MC-unconfigured', runs.every(r => r.s.phase === 'error' && r.s.reason === 'unconfigured' && r.fetches === 0 && r.timers === 0) && (await srv.log()).length === 0, J(runs));
  });

  await group('MC-test-build-no-url', srv, async () => {
    const cfg = marketConfig({ testBuild: true, env: {} });
    const e = mkEnv(srv, cfg);
    const c = e.make();
    c.start();
    const s = await c.checkNow();
    check('MC-test-build-no-url', cfg.indexUrl === null && s.phase === 'error' && s.reason === 'unconfigured' && e.fetches.length === 0 && e.timers.length === 0
      && (await srv.log()).length === 0, J({ s, fetches: e.fetches }));
  });

  await group('MC-check-off', srv, async () => {
    await srv.control(scn(srv, { generated: G1 }));
    const e = mkEnv(srv);
    e.flags.checkOn = false;
    const c = e.make();
    c.start();
    const s = await c.checkNow();
    const off = e.fetches.length === 0 && e.timers.length === 0 && s.phase === 'idle';
    // On at start, off by the time the 4-hourly check comes: that check sends nothing and the schedule goes on.
    const e2 = mkEnv(srv);
    const c2 = e2.make();
    c2.start();
    await waitFor(() => c2.state().phase === 'ok');
    const n = e2.fetches.length;
    e2.flags.checkOn = false;
    e2.fire(INDEX_EVERY_MS);
    await sleep(50);
    const later = e2.fetches.length === n && J(e2.live().map(t => t.ms)) === J([INDEX_EVERY_MS]);
    const manual = await c2.checkNow();
    e2.flags.checkOn = 'throw';
    const thrown = await c2.checkNow();
    c2.stop();
    check('MC-check-off', off && n === 3 && later && e2.fetches.length === n && manual.phase === 'ok' && thrown.phase === 'ok', J({ off, s: phaseOf(s), n, later, fetches: e2.fetches }));
  });

  // checkChanged() (main.ts: the app updater's setCheck) acts at once.
  await group('MC-switch-off-aborts', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, catalogMode: 'stall' }));
    const c = e.make();
    c.start();
    const p = c.checkNow();
    const reached = await waitFor(() => e.fetches.some(f => f.startsWith('/v1/catalog/')));
    await sleep(100);
    const t0 = Date.now();
    e.flags.checkOn = false;
    c.checkChanged();
    const s = await p;
    const ms = Date.now() - t0;
    await sleep(50);
    const files = fs.existsSync(e.dir) ? fs.readdirSync(e.dir) : [];
    const n = e.fetches.length;
    const manual = await c.checkNow();
    const fired = e.fire(INDEX_EVERY_MS) + e.fire(INDEX_RETRY_MS);
    await sleep(50);
    check('MC-switch-off-aborts off ends the check in flight at once (nothing written), cancels the schedule, and nothing is sent after',
      reached && ms < 2000 && s.phase === 'idle' && files.length === 0 && e.live().length === 0 && fired === 0 && e.fetches.length === n && manual.phase === 'idle'
        && e.states.every(x => x.phase !== 'error') && (await srv.log()).length === n,
      J({ reached, ms, s, files, live: e.live().map(t => t.ms), fired, fetches: e.fetches, states: e.states.map(phaseOf) }));
    // On again: one check at once, then the schedule (one timer).
    await srv.control(scn(srv, { generated: G1 }));
    e.flags.checkOn = true;
    c.checkChanged();
    const ok = await waitFor(() => c.state().phase === 'ok');
    await sleep(50);
    const added = e.fetches.slice(n);
    const armed = e.live().map(t => t.ms);
    e.flags.checkOn = false; // off between checks: the pending timer goes
    c.checkChanged();
    const cancelled = e.live().length;
    check('MC-switch-on-checks on runs one check at once and arms the schedule once; off again cancels it', ok && J(added) === J(['/v1/index.json', '/v1/index.json.minisig', added[2]])
      && /^\/v1\/catalog\//.test(added[2] ?? '') && J(armed) === J([INDEX_EVERY_MS]) && cancelled === 0 && !!e.file('catalog.json'), J({ ok, added, armed, cancelled }));
    c.stop();
  });

  await group('MC-switch-event', srv, async () => {
    // The switch changing is a change the listeners hear at once (the Marketplace's "update checks off" state comes and goes without a reload),
    // also when no check runs (off between checks; on while unconfigured), with no MARKET log line of its own.
    await srv.control(scn(srv, { generated: G1 }));
    const e = mkEnv(srv);
    const c = e.make();
    c.start();
    await waitFor(() => c.state().phase === 'ok');
    const n0 = e.states.length, l0 = logLines.length;
    e.flags.checkOn = false;
    c.checkChanged();
    const offHeard = e.states.slice(n0);
    const offLines = logLines.slice(l0).filter(l => l.startsWith('MARKET'));
    e.flags.checkOn = true;
    c.checkChanged();
    const onHeard = e.states.length > n0 + 1 && e.states[n0 + 1].phase === 'checking';
    await waitFor(() => c.state().phase === 'ok');
    c.stop();
    // Unconfigured (no index URL): no check ever runs, the switch is still heard both ways.
    const u = mkEnv(srv, { indexUrl: null });
    const cu = u.make();
    cu.start();
    const m0 = u.states.length;
    u.flags.checkOn = false;
    cu.checkChanged();
    u.flags.checkOn = true;
    cu.checkChanged();
    const uHeard = u.states.slice(m0).map(phaseOf);
    // Stopped: nothing is heard.
    cu.stop();
    const m1 = u.states.length;
    cu.checkChanged();
    // Loaded but not started yet (the pages may show before main.ts's start()): heard, and still no check.
    const b = mkEnv(srv);
    const cb = b.make();
    cb.load();
    const k0 = b.states.length;
    b.flags.checkOn = false;
    cb.checkChanged();
    const early = b.states.slice(k0).map(phaseOf);
    check('MC-switch-event the switch going off or on reaches the listeners at once (one event, the state as it is, no log line); a stopped client is quiet',
      offHeard.length === 1 && offHeard[0].phase === 'ok' && offLines.length === 0 && onHeard && J(uHeard) === J(['error unconfigured', 'error unconfigured'])
        && u.fetches.length === 0 && u.states.length === m1 && J(early) === J(['idle']) && b.fetches.length === 0,
      J({ offHeard: offHeard.map(phaseOf), offLines, onHeard, uHeard, fetches: u.fetches, after: u.states.length - m1, early, bf: b.fetches }));
  });

  await group('MC-switch-off-throw', srv, async () => {
    // A check that throws after the switch went off (an fs throw, a bug) changes nothing either: no `error disk`.
    await srv.control(scn(srv, { generated: G1 }));
    const e = mkEnv(srv);
    const c = e.make();
    c.load();
    e.flags.answer = p => { if (p === '/v1/index.json') { e.flags.checkOn = false; c.checkChanged(); throw new Error('a throw after off'); } return null; };
    c.start();
    await sleep(100);
    check('MC-switch-off-throw a check that throws after the switch went off sets no error', c.state().phase === 'idle' && e.states.every(x => x.phase !== 'error') && e.live().length === 0,
      J({ s: c.state(), states: e.states.map(phaseOf) }));
    c.stop();
  });

  await group('MC-switch-on-after-start-off', srv, async () => {
    await srv.control(scn(srv, { generated: G1 }));
    const e = mkEnv(srv);
    e.flags.checkOn = false;
    const c = e.make();
    c.checkChanged(); // before start(): nothing
    c.start();
    const quiet = e.fetches.length === 0 && e.timers.length === 0;
    e.flags.checkOn = true;
    c.checkChanged();
    const ok = await waitFor(() => c.state().phase === 'ok');
    await sleep(50);
    const n = e.fetches.length;
    // Off and on again at once, before the ended check settled: it writes nothing, one new check runs after it (its head request waits at the
    // server too, and is answered once the scenario lets it go), one schedule.
    await srv.control({ index: { ...scn(srv, { generated: G2 }).index, headHold: true } });
    e.fire(INDEX_EVERY_MS);
    const reached = await waitFor(() => e.fetches.length === n + 1);
    e.flags.checkOn = false;
    c.checkChanged();
    e.flags.checkOn = true;
    c.checkChanged();
    const second = await waitFor(() => e.fetches.length === n + 2);
    await srv.control(scn(srv, { generated: G2 }));
    const again = await waitFor(() => c.state().phase === 'ok' && c.state().held?.generated === G2);
    await sleep(50);
    const heads = e.fetches.slice(n).filter(f => f === '/v1/index.json').length;
    check('MC-switch-on-after-start-off a client started while off checks once the switch goes on; off and on during a check: one more check, one schedule',
      quiet && ok && n === 3 && reached && second && again && heads === 2 && J(e.live().map(t => t.ms)) === J([INDEX_EVERY_MS]) && e.stateJson()?.seen !== undefined,
      J({ quiet, ok, n, reached, second, again, heads, fetches: e.fetches, live: e.live().map(t => t.ms) }));
    c.stop();
  });

  await group('MC-offline-keeps-cache', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1 }));
    const c = e.make();
    await c.checkNow();
    e.flags.offline = true;
    const s = await c.checkNow();
    check('MC-offline-keeps-cache', s.phase === 'error' && s.reason === 'offline' && s.held?.generated === G1 && s.checkedAt === e.clock.now && c.visible()
      && c.catalog()?.plugins.length === 1 && J(c.installGate()) === J({ ok: true }), J(s));
  });

  await group('MC-404-none', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, headStatus: 404 }));
    const c = e.make();
    c.load();
    const s = await c.checkNow();
    check('MC-404-none', s.phase === 'error' && s.reason === 'unavailable' && s.held === null && !c.visible() && c.catalog() === null
      && J(c.installGate()) === J({ ok: false, reason: 'none' }) && (!fs.existsSync(e.dir) || fs.readdirSync(e.dir).length === 0), J(s));
  });

  await group('MC-oversize-body', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, catalogMode: 'grow' }));
    const c = e.make();
    const s = await c.checkNow();
    check('MC-oversize-body', s.phase === 'error' && s.reason === 'too_large' && s.held === null && !e.file('catalog.json') && !e.file('index.json') && e.stateJson() === null, J(s));
  });

  await group('MC-seen-last', srv, async () => {
    // A cache write that fails (catalog.json is a folder) ends in `disk`: no head file, no `seen`.
    const e = mkEnv(srv);
    fs.mkdirSync(path.join(e.dir, 'catalog.json'), { recursive: true });
    await srv.control(scn(srv, { generated: G1 }));
    const c = e.make();
    const s = await c.checkNow();
    const st = e.stateJson();
    // The verified catalog is held all the same (its revocations apply this run).
    const held = s.held?.generated === G1 && c.catalog()?.revoked.length === 1;
    // An ETag of the held head goes before a new head is written: a write that fails half-way never leaves it standing for another head.
    const e2 = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const c2 = e2.make();
    await c2.checkNow();
    const had = e2.stateJson()?.etag;
    fs.rmSync(path.join(e2.dir, 'catalog.json'));
    fs.mkdirSync(path.join(e2.dir, 'catalog.json'));
    await srv.control(scn(srv, { generated: G2, etag: '"e2"' }));
    const s2 = await c2.checkNow();
    const st2 = e2.stateJson();
    check('MC-seen-last', s.phase === 'error' && s.reason === 'disk' && !e.file('index.json') && !e.file('index.json.minisig') && (st === null || st.seen === undefined) && held
      && had === '"e1"' && s2.phase === 'error' && s2.reason === 'disk' && st2 !== null && !('etag' in st2) && (st2.seen as Obj)?.generated === G1, J({ s, st, held, had, s2, st2 }));
  });

  await group('MC-stop-aborts', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, catalogMode: 'stall' }));
    const c = e.make();
    c.start();
    const p = c.checkNow();
    const reached = await waitFor(() => e.fetches.some(f => f.startsWith('/v1/catalog/')));
    await sleep(100);
    const t0 = Date.now();
    c.stop();
    const s = await p;
    const ms = Date.now() - t0;
    await sleep(50);
    const files = fs.existsSync(e.dir) ? fs.readdirSync(e.dir) : [];
    const n = e.fetches.length;
    const after = await c.checkNow();
    c.start();
    check('MC-stop-aborts', reached && ms < 2000 && s.phase === 'idle' && files.length === 0 && e.live().length === 0 && e.fetches.length === n && after.phase === 'idle',
      J({ reached, ms, s, files, live: e.live().length, states: e.states.map(phaseOf) }));
  });

  await group('MC-log', srv, async () => {
    const e = mkEnv(srv);
    await srv.control(scn(srv, { generated: G1, etag: '"e1"' }));
    const from = logLines.length;
    const c = e.make();
    c.load();
    await c.checkNow();
    await c.checkNow();
    e.flags.offline = true;
    await c.checkNow();
    await c.checkNow();
    const mine = logLines.slice(from).filter(l => l.startsWith('MARKET'));
    const want = ['MARKET idle', 'MARKET checking', 'MARKET ok', 'MARKET checking', 'MARKET ok', 'MARKET checking', 'MARKET error offline', 'MARKET checking', 'MARKET error offline'];
    const all = logLines.filter(l => l.startsWith('MARKET'));
    // The phase lines, `MARKET catalog dropped=<n>` and `MARKET shots-dropped <n>`: a count, never a name or a path.
    const LOG_LINE = /^MARKET (?:[a-z_]+(?: [a-z_]+| [A-Z0-9_]+| dropped=\d+)?|shots-dropped \d+)$/;
    const clean = all.length > 0 && all.every(l => LOG_LINE.test(l)) && !logLines.some(l => tmpDirs.some(d => l.includes(d)) || /https?:|127\.0\.0\.1|[\\/]/.test(l));
    check('MC-log', J(mine) === J(want) && clean, J({ mine, bad: all.filter(l => !LOG_LINE.test(l)), other: logLines.filter(l => /https?:|127\.0\.0\.1|[\\/]/.test(l)).slice(0, 5) }));
  });
}

/**
 * The files of the plugins repo's MANIFEST (path to sha256 and origin) that differ from this checkout, by path. `build` files are the built
 * host/dist files, except buildinfo.js (compared with the product form, `null` if it could not be made); `tree` files are the checkout's own;
 * `generated` files are made by the vendoring tool and have no counterpart here.
 */
function vendorDrift(files: Record<string, { sha256: string; origin: string }>, root: string, productBuildinfo: Buffer | null): string[] {
  const out: string[] = [];
  for (const [rel, f] of Object.entries(files)) {
    if (f.origin === 'generated') continue;
    let bytes: Buffer | null = null;
    if (rel === 'host/dist/buildinfo.js') bytes = productBuildinfo;
    else { try { bytes = fs.readFileSync(path.join(root, rel)); } catch { /* missing: drift */ } }
    if (bytes === null || sha(bytes) !== f.sha256) out.push(rel);
  }
  return out;
}

async function main(): Promise<void> {
  let srv: Server | null = null;
  try {
    CLOSED = await closedPort();
    pureChecks();
    srv = await startServer();
    await clientChecks(srv);
    check('MC-no-identifiers', allReqs.length > 20 && allReqs.every(r => r.ua === UA && !r.cookie && !r.query && !r.authorization && !r.referer && r.method === 'GET')
      && hostsSeen.every(h => h === '127.0.0.1'), J({ n: allReqs.length, odd: allReqs.filter(r => r.ua !== UA || r.cookie || r.query).slice(0, 3), hosts: [...new Set(hostsSeen)] }));
  } catch (e) { check('MC-run', false, `threw ${String((e as Error)?.stack ?? e)}`); }
  finally {
    srv?.stop();
    for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
  suite.end();
  process.exit();
}
void main();
