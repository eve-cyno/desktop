// Node-only self-test of the plugin loader (scan, file serving, lazy activation, grants, reload races): node dist/selftest-loader.js
// The Electron side is a fake Runtime and the egress proxy a fake factory that counts starts and stops.
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Contributions } from './contributions';
import { DenyPrompter, GrantStore, ScriptedPrompter, emptyGranted, setChatChannels } from './grants';
import { IMPLEMENTED, grantedNamespaces, namespacesFor } from './namespaces';
import type { Answer, PermissionPrompter } from './grants';
import { EventEmitter } from 'node:events';
import { PluginPrefs } from './pluginprefs';
import { permLines } from './permtext';
import { PluginRegistry, startFailure, openPluginFile, readPluginFile, scanIdOf, scanMainMissing, scanPlugins, watchDir } from './loader';
import { isMissing } from './hostguard';
import type { MissingMain, ProxyLike, RegistryDeps, Runtime, SourceHold, Spec } from './loader';
import { ServiceBroker } from './services';
import { IDLE_MS, IdleTracker } from './idle';
import { allowedPluginNavigation } from './navguard';
import { MAX_SERVED_FILE_BYTES, SERVE_BUDGET_BYTES, ServeBudget, ServeBusy } from './servebudget';
import { storageFor } from './storage';
import { wipePlugin } from './reset';
import { whenDestroyed } from './wcgone';
import { isDeviceNameId } from './market/zipread';
import { installedPluginRules } from './market/wire';
import { InstallRecords, dirIdentity } from './market/records';
import type { InstallRecord, RecordsIO } from './market/records';
import { trySymlink } from './symlinktest';
import { Dispatcher } from './hostapi/registry';
import { FakeCynod } from './hostapi/fakecynod';
import { permissionsDeps, registerPermissionsMethods } from './hostapi/permissionsmethods';
import { GestureCredits, GestureGrants } from './gesture';
import { selftest } from './selfcheck';

/** A grant the way the broker makes one: a ticket of the consumer for the holder, minted for Fit's Ask to AI Chat (or `method`). */
const mintFor = (g: GestureGrants, consumer: string, holder: string, method = 'askStart'): string => {
  const t = g.reserve(consumer, holder);
  const x = g.mint(t, holder, 'evecyno.aichat', method);
  if (x === undefined) throw new Error('mint refused');
  return x;
};

const suite = selftest('loader');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
process.on('uncaughtException', e => { console.log(`FAIL uncaught: ${(e as Error).message}`); process.exit(1); });
process.on('unhandledRejection', e => { console.log(`FAIL unhandled: ${String(e)}`); process.exit(1); });
const quiet = <T>(fn: () => T): T => { const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {}; try { return fn(); } finally { console.error = e; console.warn = w; } };
const quietAsync = async <T>(fn: () => Promise<T>): Promise<T> => { const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.warn = w; } };
const tick = () => new Promise<void>(r => setImmediate(r));
const ticks = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'other'; } };
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loader-'));
let n = 0;
const fresh = (label: string): string => { const d = path.join(tmp, `${label}${n++}`); fs.mkdirSync(d, { recursive: true }); return d; };

type Over = Record<string, unknown>;
const base = (id: string, over: Over = {}): Over => ({ id, name: 'Loader test', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', ...over });
// Writes <root>/<name>/{plugin.json,index.html}; `files` adds more.
function plugin(root: string, name: string, manifest: Over, files: Record<string, string> = { 'index.html': '<p>x</p>' }): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
  return dir;
}

// ---- fakes ---------------------------------------------------------------------------------------------------------

class FakeProxy implements ProxyLike {
  started = false; stopped = 0; watched: string[] = [];
  constructor(private gate: Promise<void> | undefined, readonly port: number, private onStop?: () => void) {}
  async start(): Promise<number> { await this.gate; this.started = true; return this.port; }
  stop(): void { this.stopped++; this.onStop?.(); }
  watch(p: string): void { this.watched.push(p); }
}

class FakeRuntime implements Runtime {
  starts: string[] = []; specs: Spec[] = []; stops: string[] = []; sent: { id: string; msg: object }[] = [];
  ready = new Set<string>();
  startGate: Promise<void> | undefined;           // start() waits for it
  autoReady = true;                                // false: the page connects only when `markReady` is called
  private waiters = new Map<string, (() => void)[]>();
  constructor(private contributions?: Contributions) {}
  async start(spec: Spec, ctx: { isCurrent(): boolean }): Promise<void> {
    this.starts.push(spec.id);
    this.specs.push(spec);
    await this.startGate;
    if (!ctx.isCurrent()) throw new Error('superseded');
    this.live.add(spec.id);                          // like PluginHost: the page exists only after the gate and the isCurrent() check
    if (this.autoReady) this.markReady(spec.id);
    else await new Promise<void>(r => this.waiters.set(spec.id, [...(this.waiters.get(spec.id) ?? []), r]));
  }
  markReady(id: string): void {
    this.ready.add(id);
    this.contributions?.connect(id, (event, data) => this.sent.push({ id, msg: { event, data } }));
    for (const w of this.waiters.get(id) ?? []) w();
    this.waiters.delete(id);
  }
  isReady(id: string): boolean { return this.ready.has(id); }
  whenReady(id: string, ms: number): Promise<void> {
    if (this.ready.has(id)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), ms);
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), () => { clearTimeout(t); resolve(); }]);
    });
  }
  send(id: string, msg: object): void { this.sent.push({ id, msg }); }
  closeMs = 0;                                     // > 0: stop() resolves only once the page is gone, that long after it was called
  closing = new Set<string>();
  onUnload?: (id: string) => void;                 // the page's unload handler: runs while the page closes
  order?: string[];                                // when set: `page:<id>` per stop, next to the proxies' `proxy:<id>` (the revocation order)
  private live = new Set<string>();                // like PluginHost.stop: only the call that closes a live page gets a promise, a second stop answers nothing
  stop(id: string): void | Promise<void> {
    this.order?.push(`page:${id}`);
    this.stops.push(id); this.ready.delete(id); this.contributions?.connect(id, undefined);
    const was = this.live.delete(id);
    if (!was || this.closeMs <= 0) return;
    this.closing.add(id);
    return new Promise<void>(r => setTimeout(() => { this.onUnload?.(id); this.closing.delete(id); r(); }, this.closeMs));
  }
}

function harness(dirs: string[], prompter: PermissionPrompter = new ScriptedPrompter([{ decision: 'allow' }]), opts: { builtIn?: (id: string) => boolean; gates?: Promise<void>[]; readyMs?: number; egress?: 'allow' | 'off'; userData?: string; installedDir?: string; idle?: IdleTracker; prefs?: PluginPrefs; resetPlugin?: (id: string, prompted: boolean) => Promise<void>; grantsIo?: ConstructorParameters<typeof GrantStore>[1]; notSaved?: (id: string) => void; revoked?: (id: string, version: string) => boolean; sourceHold?: RegistryDeps['sourceHold']; sourceOf?: (id: string, manifest: unknown, strict: boolean) => 'bundled' | 'manual' | 'market'; originOf?: RegistryDeps['originOf']; gestureGrants?: GestureGrants; forgetPresses?: (id: string) => void; owner?: RegistryDeps['owner']; skip?: (id: string) => boolean; onMissingMain?: RegistryDeps['onMissingMain'] } = {}) {
  const userData = opts.userData ?? fresh('userdata');
  const grants = new GrantStore(path.join(userData, 'grants.json'), opts.grantsIo);
  grants.load();
  const contributions = new Contributions({
    storage: m => storageFor(userData, m, emptyGranted()),
    activate: (id, command) => reg.activate(id, { command }),
  });
  const services = new ServiceBroker({ activate: (id, iface) => reg.activate(id, { service: iface }), validate: async () => ({ ok: true }) });
  const runtime = new FakeRuntime(contributions);
  const order: string[] = [];
  runtime.order = order;
  const made: FakeProxy[] = [];
  const factoryArgs: unknown[] = [];
  const factoryManifests: unknown[] = [];
  const gates = opts.gates ?? [];
  const reg: PluginRegistry = new PluginRegistry({
    dirs: () => dirs, installedDir: opts.installedDir, grants, prompter, services, contributions, runtime, readyMs: opts.readyMs, idle: opts.idle, prefs: opts.prefs, resetPlugin: opts.resetPlugin, notSaved: opts.notSaved,
    proxyFactory: (id, _mode, granted, manifest) => { factoryArgs.push(granted); factoryManifests.push(manifest); const p = new FakeProxy(gates[made.length], 5000 + made.length, () => order.push(`proxy:${id}`)); made.push(p); return p; },
    egress: () => ({ mode: opts.egress ?? 'allow', watches: ['w:1'] }),
    ...(opts.revoked ? { revoked: opts.revoked } : {}),
    ...(opts.sourceHold ? { sourceHold: opts.sourceHold } : {}),
    ...(opts.builtIn ? { builtIn: opts.builtIn } : {}),
    ...(opts.sourceOf ? { sourceOf: opts.sourceOf as never } : {}),
    ...(opts.originOf ? { originOf: opts.originOf } : {}),
    gestureGrants: opts.gestureGrants ?? { forgetConsumer: () => undefined },
    forgetPresses: opts.forgetPresses ?? (() => undefined),
    ...(opts.owner ? { owner: opts.owner } : {}),
    ...(opts.skip ? { skip: opts.skip } : {}),
    ...(opts.onMissingMain ? { onMissingMain: opts.onMissingMain } : {}),
  });
  const running = () => made.filter(p => p.started && p.stopped === 0).length;
  return { reg, runtime, made, running, userData, grants, services, contributions, factoryArgs, factoryManifests, order };
}

async function main() {
  // ---- scanning ----------------------------------------------------------------------------------------------------
  {
    const root = fresh('scan');
    plugin(root, 'dev.evecyno.good', base('dev.evecyno.good'));
    plugin(root, 'x', base('dev.evecyno.y'));                         // a directory name that is not an id
    plugin(root, 'dev.evecyno.x', base('dev.evecyno.y'));             // a valid name, another id
    fs.writeFileSync(path.join(root, 'stray.txt'), 'not a plugin');   // a stray file is ignored
    const r = quiet(() => scanPlugins([root, path.join(root, 'missing')]));
    const names = r.refused.map(x => path.basename(x.dir)).sort().join();
    check('L-dirname', r.ok.map(f => f.manifest.id).join() === 'dev.evecyno.good' && names === 'dev.evecyno.x,x' && r.refused.every(x => x.code === 'bad_manifest'), `${r.ok.length} ok; refused ${names}`);
    const again = scanPlugins([root, root]);
    check('L-scan-first-root-wins', again.ok.length === 1 && again.refused.length === 2 * 2 + 1 /* both stray dirs twice + the duplicate good one */, `${again.ok.length} ok, ${again.refused.length} refused`);
  }
  {
    const root = fresh('symmain');
    const outside = path.join(fresh('outside'), 'hostname');
    fs.writeFileSync(outside, 'secret');
    const target = process.platform !== 'win32' && fs.existsSync('/etc/hostname') ? '/etc/hostname' : outside;
    const dir = plugin(root, 'dev.evecyno.sm', base('dev.evecyno.sm'), {});
    const linked = trySymlink(target, path.join(dir, 'index.html'), 'L-symlink-main link');
    // a main that is a link to a file inside the plugin is fine; one that leaves it is not
    const dir2 = plugin(root, 'dev.evecyno.sm2', base('dev.evecyno.sm2', { main: 'alias.html' }), { 'real.html': '<p>x</p>' });
    const innerLink = trySymlink(path.join(dir2, 'real.html'), path.join(dir2, 'alias.html'), 'L-symlink-main inner link');
    plugin(root, 'dev.evecyno.dirmain', base('dev.evecyno.dirmain', { main: 'sub' }), { 'sub/a.html': 'x' });
    const r = quiet(() => scanPlugins([root]));
    const refused = r.refused.map(x => path.basename(x.dir));
    check('L-symlink-main', !linked || (refused.includes('dev.evecyno.sm') && !r.ok.some(f => f.manifest.id === 'dev.evecyno.sm')), refused.join());
    check('L-main-link-refused', !innerLink || refused.includes('dev.evecyno.sm2'), refused.join()); // even a link that stays inside the directory
    check('L-main-is-dir', refused.includes('dev.evecyno.dirmain'));
  }
  {
    // The host guard: a plugin whose `main` is not on disk is refused as before (bad_manifest) and carries `missing`; nothing else does.
    const root = fresh('missmain');
    const outsideDir = fresh('missout');
    plugin(root, 'dev.evecyno.mm', base('dev.evecyno.mm', { name: 'Miss Main', main: 'pages/main.html' }), { 'pages/other.js': 'x' });
    plugin(root, 'dev.evecyno.mmdir', base('dev.evecyno.mmdir', { main: 'gone/index.html' }), {}); // the folder of main is gone too
    plugin(root, 'dev.evecyno.mmfile', base('dev.evecyno.mmfile', { main: 'f/index.html' }), { f: 'a file where a folder should be' }); // ENOTDIR
    plugin(root, 'dev.evecyno.mmisdir', base('dev.evecyno.mmisdir', { main: 'sub' }), { 'sub/a.html': 'x' });
    const dl = plugin(root, 'dev.evecyno.mmdangle', base('dev.evecyno.mmdangle'), {});
    const dangling = trySymlink(path.join(outsideDir, 'nothing.html'), path.join(dl, 'index.html'), 'L-missing-main dangling link');
    const ll = plugin(root, 'dev.evecyno.mmlinkdir', base('dev.evecyno.mmlinkdir', { main: 'up/index.html' }), {});
    const linkedDir = trySymlink(path.join(outsideDir, 'no-such-dir'), path.join(ll, 'up'), 'L-missing-main dangling dir link', process.platform === 'win32' ? 'junction' : 'dir');
    plugin(root, 'dev.evecyno.mmout', base('dev.evecyno.mmout', { main: '../x.html' }), {}); // refused by the manifest parser: `..` segments
    const bad = path.join(root, 'dev.evecyno.mmbad'); fs.mkdirSync(bad); fs.writeFileSync(path.join(bad, 'plugin.json'), '{ not json');
    plugin(root, 'dev.evecyno.mmwrong', base('dev.evecyno.other', { main: 'gone.html' }), {}); // the id check fails before main is looked at
    const r = quiet(() => scanPlugins([root]));
    const by = (id: string) => r.refused.find(x => path.basename(x.dir) === id);
    const mm = by('dev.evecyno.mm');
    const want: MissingMain = { id: 'dev.evecyno.mm', name: 'Miss Main', file: 'pages/main.html', strict: false };
    check('L-missing-main', mm !== undefined && mm.code === 'bad_manifest' && JSON.stringify(mm.missing) === JSON.stringify(want), JSON.stringify(mm));
    check('L-missing-main-folder', by('dev.evecyno.mmdir')?.missing?.file === 'gone/index.html' && by('dev.evecyno.mmdir')?.code === 'bad_manifest', JSON.stringify(by('dev.evecyno.mmdir')));
    check('L-missing-main-enotdir', by('dev.evecyno.mmfile')?.missing?.file === 'f/index.html', JSON.stringify(by('dev.evecyno.mmfile')));
    check('L-missing-main-isdir', by('dev.evecyno.mmisdir') !== undefined && by('dev.evecyno.mmisdir')?.missing === undefined, JSON.stringify(by('dev.evecyno.mmisdir')));
    check('L-missing-main-dangling-link', !dangling || (by('dev.evecyno.mmdangle') !== undefined && by('dev.evecyno.mmdangle')?.missing === undefined), JSON.stringify(by('dev.evecyno.mmdangle')));
    check('L-missing-main-dangling-dir-link', !linkedDir || (by('dev.evecyno.mmlinkdir') !== undefined && by('dev.evecyno.mmlinkdir')?.missing === undefined), JSON.stringify(by('dev.evecyno.mmlinkdir')));
    check('L-missing-main-outside', by('dev.evecyno.mmout') !== undefined && by('dev.evecyno.mmout')?.missing === undefined, JSON.stringify(by('dev.evecyno.mmout')));
    check('L-missing-main-corrupt-manifest', by('dev.evecyno.mmbad') !== undefined && by('dev.evecyno.mmbad')?.missing === undefined, JSON.stringify(by('dev.evecyno.mmbad')));
    check('L-missing-main-wrong-id', by('dev.evecyno.mmwrong') !== undefined && by('dev.evecyno.mmwrong')?.missing === undefined, JSON.stringify(by('dev.evecyno.mmwrong')));
    // An intact main gives no refusal at all; under strict, a hard-linked main is refused without `missing`.
    const sroot = fresh('missstrict');
    const hl = plugin(sroot, 'dev.evecyno.mmhard', base('dev.evecyno.mmhard'));
    let hard = true; try { fs.linkSync(path.join(hl, 'index.html'), path.join(outsideDir, 'second-link.html')); } catch { hard = false; }
    plugin(sroot, 'dev.evecyno.mmstrict', base('dev.evecyno.mmstrict', { name: 'Strict Miss' }), {});
    const s = quiet(() => scanPlugins([sroot], sroot));
    const sby = (id: string) => s.refused.find(x => path.basename(x.dir) === id);
    check('L-missing-main-hardlink-strict', !hard || (sby('dev.evecyno.mmhard') !== undefined && sby('dev.evecyno.mmhard')?.missing === undefined), JSON.stringify(sby('dev.evecyno.mmhard')));
    check('L-missing-main-strict', JSON.stringify(sby('dev.evecyno.mmstrict')?.missing) === JSON.stringify({ id: 'dev.evecyno.mmstrict', name: 'Strict Miss', file: 'index.html', strict: true }), JSON.stringify(sby('dev.evecyno.mmstrict')));
  }
  {
    // A plugin folder that vanished between realpath(dir) and realpath(main) is an uninstall or update race, not a scan miss.
    // isMissing answers "missing" for a missing root (the running-plugin handler needs that); the scan asks scanMainMissing, which does not.
    const root = fresh('missrace');
    const dir = plugin(root, 'dev.evecyno.mrace', base('dev.evecyno.mrace'), {});
    check('L-missing-main-helper-present-root', scanMainMissing(dir, 'index.html', 'ENOENT') && scanMainMissing(dir, 'f/index.html', 'ENOTDIR'));
    check('L-missing-main-helper-other-code', !scanMainMissing(dir, 'index.html', 'EACCES') && !scanMainMissing(dir, 'index.html', undefined));
    const goneRoot = (code: string) => ({ lstatSync: (p: fs.PathLike) => {
      if (String(p) === dir) throw Object.assign(new Error(code), { code });
      return fs.lstatSync(p);
    } }) as unknown as typeof fs;
    check('L-missing-main-race-seam', !scanMainMissing(dir, 'index.html', 'ENOENT', goneRoot('ENOENT')) && !scanMainMissing(dir, 'index.html', 'ENOENT', goneRoot('ENOTDIR'))
      && isMissing(dir, 'index.html', goneRoot('ENOENT')));
    fs.rmSync(dir, { recursive: true, force: true });
    check('L-missing-main-race-gone', !scanMainMissing(dir, 'index.html', 'ENOENT') && isMissing(dir, 'index.html'));
  }
  {
    // A main page under a folder that cannot be read (mode 000) is refused without `missing`: EACCES is not a miss.
    if (process.platform === 'win32' || process.getuid?.() === 0) console.log('SKIP L-missing-main-eacces: needs a non-root POSIX user');
    else {
      const root = fresh('misseacces');
      const dir = plugin(root, 'dev.evecyno.macc', base('dev.evecyno.macc', { main: 'locked/index.html' }), { 'locked/index.html': '<p>x</p>' });
      const locked = path.join(dir, 'locked');
      fs.chmodSync(locked, 0o000);
      try {
        const r = quiet(() => scanPlugins([root]));
        const got = r.refused.find(x => path.basename(x.dir) === 'dev.evecyno.macc');
        check('L-missing-main-eacces', got !== undefined && got.code === 'bad_manifest' && got.missing === undefined && !r.ok.some(f => f.manifest.id === 'dev.evecyno.macc'), JSON.stringify(got));
      } finally { fs.chmodSync(locked, 0o755); }
    }
  }
  {
    // discover() tells onMissingMain once per scan for each missing main; an id the uninstall hides (skip, installed root) is not told; a throwing
    // listener stops neither the scan nor the other calls.
    const root = fresh('missdisc');
    plugin(root, 'dev.evecyno.da', base('dev.evecyno.da', { name: 'Disc A' }), {});
    plugin(root, 'dev.evecyno.db', base('dev.evecyno.db'), {});
    plugin(root, 'dev.evecyno.dgood', base('dev.evecyno.dgood'));
    const told: MissingMain[] = [];
    const h = harness([root], undefined, { onMissingMain: m => { told.push(m); } });
    const first = quiet(() => h.reg.discover());
    check('L-onmissing-once', told.map(m => m.id).join() === 'dev.evecyno.da,dev.evecyno.db' && told[0].name === 'Disc A' && told[0].file === 'index.html' && told[0].strict === false && first.refused.every(x => x.code === 'bad_manifest'), JSON.stringify(told));
    quiet(() => h.reg.discover());
    check('L-onmissing-per-discover', told.length === 4, `${told.length} calls after two scans`);
    let calls = 0;
    const t = harness([root], undefined, { onMissingMain: () => { calls++; throw new Error('listener failed'); } });
    let threw = false;
    try { quiet(() => t.reg.discover()); } catch { threw = true; }
    check('L-onmissing-throw', !threw && calls === 2 && t.reg.list().some(x => x.id === 'dev.evecyno.dgood'), `threw=${threw} calls=${calls}`);
    const skipped: string[] = [];
    const u = harness([root], undefined, { installedDir: root, skip: id => id === 'dev.evecyno.da', onMissingMain: m => { skipped.push(m.id); } });
    quiet(() => u.reg.discover());
    check('L-onmissing-skip', skipped.join() === 'dev.evecyno.db', skipped.join());
    // skip hides an id of the installed root only: a non-strict root still tells.
    const v: string[] = [];
    const w = harness([root], undefined, { skip: () => true, onMissingMain: m => { v.push(m.id); } });
    quiet(() => w.reg.discover());
    check('L-onmissing-skip-strict-only', v.join() === 'dev.evecyno.da,dev.evecyno.db', v.join());
    // A copy of the same id that loaded from another root this scan runs: the broken copy is no miss of a plugin the user has (either root order).
    const r1 = fresh('missshadow'), r2 = fresh('missshadow');
    plugin(r1, 'dev.evecyno.da', base('dev.evecyno.da'));
    const sh: string[] = [];
    quiet(() => harness([r1, root], undefined, { onMissingMain: m => { sh.push(m.id); } }).reg.discover());
    plugin(r2, 'dev.evecyno.db', base('dev.evecyno.db'));
    quiet(() => harness([root, r2], undefined, { onMissingMain: m => { sh.push(m.id); } }).reg.discover());
    check('L-onmissing-shadowed', sh.join() === 'dev.evecyno.db,dev.evecyno.da', sh.join());
    // addPluginDir (developer folders, test copies) never tells it.
    const x: string[] = [];
    const a = harness([], undefined, { onMissingMain: m => { x.push(m.id); } });
    const added = quiet(() => a.reg.addPluginDir(path.join(root, 'dev.evecyno.da'), { folder: true }));
    const added2 = quiet(() => a.reg.addPluginDir(path.join(root, 'dev.evecyno.db')));
    check('L-onmissing-not-addplugindir', !added.ok && !added2.ok && x.length === 0, `${JSON.stringify(added)} ${x.join()}`);
  }
  {
    const root = fresh('symdir');
    const elsewhere = fresh('elsewhere');
    plugin(elsewhere, 'dev.evecyno.real', base('dev.evecyno.real'));
    const linked = trySymlink(path.join(elsewhere, 'dev.evecyno.real'), path.join(root, 'dev.evecyno.real'), 'L-symlink-dir link', process.platform === 'win32' ? 'junction' : 'dir');
    const r = quiet(() => scanPlugins([root]));
    check('L-symlink-dir', !linked || (r.ok.length === 0 && r.refused.length === 1 && r.refused[0].code === 'bad_manifest'), JSON.stringify(r));
  }
  {
    // A hostile manifest is refused before anything is created from it: no plugin directory, partition or storage.
    const root = fresh('hostile');
    plugin(root, 'dev.evecyno.up', base('Dev.Evecyno.Up'));                     // uppercase id
    plugin(root, 'dev.evecyno.dots', base('../../evil.pl.ugin'));                // an id that names a path
    plugin(root, 'dev.evecyno.abs', base('dev.evecyno.abs', { main: '/etc/passwd' }));
    plugin(root, 'dev.evecyno.parent', base('dev.evecyno.parent', { main: '../x.html' }));
    plugin(root, 'dev.evecyno.shared', base('dev.evecyno.shared', { permissions: { network: ['https://discord.com'] } }));
    plugin(root, 'dev.evecyno.homo', base('dev.evecyno.hоmo'));                  // Cyrillic o
    const h = harness([root]);
    const scan = quiet(() => h.reg.discover());
    check('L-bad-id-no-dir', scan.ok.length === 0 && scan.refused.length === 6 && fs.readdirSync(h.userData).join() === '' && !fs.existsSync(path.join(h.userData, 'plugins')) &&
      !fs.existsSync(path.join(tmp, 'evil.pl.ugin')) && !fs.existsSync(path.join(root, 'evil.pl.ugin')),
      `${scan.ok.length} ok, ${scan.refused.length} refused; userData: ${fs.readdirSync(h.userData).join()}`);
    await quietAsync(() => h.reg.startAll());
    check('L-bad-id-nothing-started', h.runtime.starts.length === 0 && h.reg.list().length === 0 && !fs.existsSync(path.join(h.userData, 'plugins')));
  }

  {
    // Egress is built from the grant: the proxy factory receives the Granted record (what the user consented to), not the manifest.
    const root = fresh('egress-grant');
    plugin(root, 'dev.evecyno.net', base('dev.evecyno.net', { permissions: { network: ['https://data.eve-cyno.dev'] } }));
    const h = harness([root]);
    quiet(() => h.reg.discover());
    await quietAsync(() => h.reg.activate('dev.evecyno.net'));
    const arg = h.factoryArgs[0] as { network?: string[]; permissions?: unknown; characters?: string } | undefined;
    check('L-egress-from-grant', h.factoryArgs.length === 1 && arg?.permissions === undefined && arg?.characters === 'none' &&
      JSON.stringify(arg?.network) === JSON.stringify(h.grants.get('dev.evecyno.net')?.granted.network) && arg?.network?.[0] === 'https://data.eve-cyno.dev', JSON.stringify(arg));
  }

  // ---- serving files -----------------------------------------------------------------------------------------------
  {
    const root = fs.realpathSync(fresh('serve'));
    const outside = fs.realpathSync(fresh('serve-outside'));
    fs.writeFileSync(path.join(root, 'index.html'), '<p>hi</p>');
    fs.mkdirSync(path.join(root, 'sub'));
    fs.writeFileSync(path.join(root, 'sub', 'a.js'), 'x');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'EVECYNO-LEAK');
    const open = (u: string) => openPluginFile(root, u, false, scanIdOf(root));
    const read = (f: NonNullable<ReturnType<typeof open>>): string => { const b = Buffer.alloc(f.size); fs.readSync(f.fd, b, 0, f.size, 0); fs.closeSync(f.fd); return b.toString(); };
    const f = open('/index.html');
    check('L-serve-ok', f !== null && f.type.startsWith('text/html') && read(f) === '<p>hi</p>');
    const js = open('/sub/a.js'); check('L-serve-nested', js !== null && js.type.startsWith('text/javascript')); if (js) fs.closeSync(js.fd);
    check('L-serve-missing', open('/nope.html') === null && open('/') === null && open('/sub') === null);
    check('L-serve-traversal', open('/../serve-outside/secret.txt') === null && open('/%2e%2e/x') === null && open('/sub/../../x') === null && open('/%00.html') === null && open('/%zz') === null && open('/..%5cx') === null);
    const l1 = trySymlink(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'), 'L-serve-symlink-file link');
    const l2 = trySymlink(outside, path.join(root, 'up'), 'L-serve-symlink-dir link', process.platform === 'win32' ? 'junction' : 'dir');
    check('L-serve-symlink-file', !l1 || open('/leak.txt') === null);
    check('L-serve-symlink-dir', !l2 || open('/up/secret.txt') === null);
    if (process.platform !== 'win32') {
      try {
        execFileSync('mkfifo', [path.join(root, 'pipe.html')]);
        const t = Date.now();
        check('L-serve-fifo', open('/pipe.html') === null && Date.now() - t < 1000);
      } catch { console.log('SKIP L-serve-fifo (no mkfifo)'); }
    }
  }

  // ---- hard links, swaps, races ------------------------------------------------------------------------------------
  {
    const outside = path.join(fresh('hl-out'), 'f.html');
    fs.writeFileSync(outside, '<p>x</p>');
    const root = fresh('hl');
    const dir = plugin(root, 'dev.evecyno.hl', base('dev.evecyno.hl'), {});
    let linked = true;
    try { fs.linkSync(outside, path.join(dir, 'index.html')); } catch { linked = false; }
    const strict = quiet(() => scanPlugins([root], root)), lax = scanPlugins([root]);
    check('L-hardlink', !linked || (strict.ok.length === 0 && strict.refused.length === 1 && lax.ok.length === 1), `strict ${strict.ok.length}/${strict.refused.length}, lax ${lax.ok.length}`);
    if (linked) {
      const real = fs.realpathSync(dir);
      const a = openPluginFile(real, '/index.html', true, scanIdOf(real)), b = openPluginFile(real, '/index.html', false, scanIdOf(real));
      check('L-hardlink-served', a === null && b !== null);
      if (a) fs.closeSync(a.fd);
      if (b) fs.closeSync(b.fd);
    }
  }
  {
    const root = fs.realpathSync(fresh('cap'));
    fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(100));
    fs.writeFileSync(path.join(root, 'ok.txt'), 'hello');
    const ok = readPluginFile(root, '/ok.txt', false, undefined, scanIdOf(root)), big = readPluginFile(root, '/big.bin', false, 99, scanIdOf(root)), edge = readPluginFile(root, '/big.bin', false, 100, scanIdOf(root));
    check('L-serve-cap', ok?.data.toString() === 'hello' && big === null && edge?.data.length === 100);
    // The descriptor is closed in every case (no leak per request): the open-descriptor count does not grow.
    const count = () => (fs.existsSync('/proc/self/fd') ? fs.readdirSync('/proc/self/fd').length : 0);
    const before = count();
    const sid = scanIdOf(root);
    for (let i = 0; i < 300; i++) { readPluginFile(root, '/ok.txt', false, undefined, sid); readPluginFile(root, '/big.bin', false, 10, sid); readPluginFile(root, '/nope', false, undefined, sid); }
    check('L-serve-no-fd-leak', count() - before <= 1, `${count() - before} descriptors more`);
    // The default per-file cap is 16 MiB (a sparse file keeps the test cheap) and the per-plugin in-flight budget 64 MiB.
    const sparse = (name: string, size: number) => { const f = path.join(root, name); fs.closeSync(fs.openSync(f, 'w')); fs.truncateSync(f, size); };
    sparse('at-cap.bin', MAX_SERVED_FILE_BYTES); sparse('over-cap.bin', MAX_SERVED_FILE_BYTES + 1);
    check('L-serve-cap-16mib', MAX_SERVED_FILE_BYTES === 16 * 1024 * 1024 && SERVE_BUDGET_BYTES === 64 * 1024 * 1024 &&
      readPluginFile(root, '/at-cap.bin', false, undefined, sid)?.data.length === MAX_SERVED_FILE_BYTES && readPluginFile(root, '/over-cap.bin', false, undefined, sid) === null);
    // Budget accounting: reserved before the read, refused (ServeBusy) beyond the limit, released once per response (idempotent),
    // and a file that cannot be served (missing, over the file cap) reserves nothing.
    const bud = new ServeBudget(150);
    fs.writeFileSync(path.join(root, 'b60.bin'), Buffer.alloc(60));
    const r1 = readPluginFile(root, '/b60.bin', false, undefined, sid, bud), r2 = readPluginFile(root, '/b60.bin', false, undefined, sid, bud);
    let busy = false;
    try { readPluginFile(root, '/b60.bin', false, undefined, sid, bud); } catch (e) { busy = e instanceof ServeBusy; }
    check('L-serve-budget-busy', r1 !== null && r2 !== null && busy && bud.inFlight === 120, `${bud.inFlight}`);
    check('L-serve-budget-nothing-reserved', readPluginFile(root, '/nope', false, undefined, sid, bud) === null && readPluginFile(root, '/b60.bin', false, 10, sid, bud) === null && bud.inFlight === 120);
    r1!.release(); r1!.release(); // aborted, then completed: released once
    check('L-serve-budget-release', bud.inFlight === 60);
    const r3 = readPluginFile(root, '/b60.bin', false, undefined, sid, bud);
    check('L-serve-budget-reuse', r3 !== null && bud.inFlight === 120);
    r2!.release(); r3!.release();
    { // NG-allowed: the one navigation predicate (will-navigate guard and did-start-navigation handler)
      const own = 'dev.a.b', rows: [string, boolean][] = [[`eve-plugin://${own}/index.html`, true], [`eve-plugin://${own}/`, true], ['eve-plugin://dev.other.x/index.html', false],
        [`eve-plugin://${own}.evil/x`, false], [`eve-plugin://${own}`, false], ['https://example.com/', false], ['about:blank', false], ['data:text/html,x', false],
        ['javascript:alert(1)', false], ['', false]];
      const bad = rows.filter(([u, want]) => allowedPluginNavigation(u, own) !== want).map(r => r[0]);
      check('NG-allowed', bad.length === 0, bad.join('|'));
    }
    { // SB-reset: a reset empties the budget; leases taken before it are no-ops
      const b = new ServeBudget(100);
      const l1 = b.take(80);
      b.reset();
      const wasZero = (b.inFlight as number) === 0, again = b.take(80) !== null;
      l1!();
      check('SB-reset', l1 !== null && wasZero && again && b.inFlight === 80, `${b.inFlight}`);
    }
    check('L-serve-budget-drained', bud.inFlight === 0, `${bud.inFlight}`);
  }
  if (process.platform !== 'linux') console.log('SKIP L-race-dir-swap (Linux only: the descriptor path check)');
  else {
    // A directory swapped between a link to the outside and the real directory, over and over, while files are served: no leak.
    const base2 = fs.realpathSync(fresh('race'));
    const proot = path.join(base2, 'dev.evecyno.race'), outside = path.join(base2, 'outside');
    fs.mkdirSync(proot); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET');
    fs.writeFileSync(path.join(proot, 'race.txt'), 'SAFE');
    fs.mkdirSync(path.join(proot, 'rdir')); fs.writeFileSync(path.join(proot, 'rdir', 'secret.txt'), 'SAFE');
    const script = `const fs=require('fs'),p=require('path');const d=${JSON.stringify(proot)},o=${JSON.stringify(outside)};
      const end=Date.now()+1500;while(Date.now()<end){
        try{fs.renameSync(p.join(d,'rdir'),p.join(d,'rdir.real'));fs.symlinkSync(o,p.join(d,'rdir'));}catch{}
        try{fs.unlinkSync(p.join(d,'rdir'));fs.renameSync(p.join(d,'rdir.real'),p.join(d,'rdir'));}catch{}
        try{fs.symlinkSync(p.join(o,'secret.txt'),p.join(d,'race.tmp'));fs.renameSync(p.join(d,'race.tmp'),p.join(d,'race.txt'));}catch{}
        try{fs.writeFileSync(p.join(d,'race.tmp2'),'SAFE');fs.renameSync(p.join(d,'race.tmp2'),p.join(d,'race.txt'));}catch{}}`;
    const raceId = scanIdOf(proot);
    const swappers = [0, 1].map(() => spawn(process.execPath, ['-e', script], { stdio: 'ignore' }));
    let served = 0, refused = 0, leaked = 0;
    const until = Date.now() + 1000;
    while (Date.now() < until) {
      for (let i = 0; i < 200; i++) {
        for (const u of ['/rdir/secret.txt', '/race.txt']) {
          const f = openPluginFile(proot, u, false, raceId);
          if (!f) { refused++; continue; }
          const b = Buffer.alloc(16); const nread = fs.readSync(f.fd, b, 0, 16, 0); fs.closeSync(f.fd);
          served++; if (b.toString('utf8', 0, nread).includes('SECRET')) leaked++;
        }
      }
      await tick();
    }
    for (const sw of swappers) sw.kill();
    check('L-race-dir-swap', leaked === 0 && served > 0, `served ${served}, refused ${refused}, leaked ${leaked}`);
  }
  {
    // Off Linux the scan's identity of the root is required: without it nothing is served.
    const root = fs.realpathSync(fresh('noscan'));
    fs.writeFileSync(path.join(root, 'a.txt'), 'x');
    const id = scanIdOf(root);
    check('L-win-needs-scan-id', openPluginFile(root, '/a.txt', false, { ...id, walk: true }) !== null && openPluginFile(root, '/a.txt', false, undefined) !== null === (process.platform === 'linux') &&
      readPluginFile(root, '/a.txt', false, undefined, undefined) !== null === (process.platform === 'linux'));
  }
  {
    // A watcher that reports an error (Windows: EPERM when the watched directory is deleted) does not throw and is closed.
    class FakeWatcher extends EventEmitter { closed = 0; close() { this.closed++; } }
    const fw = new FakeWatcher();
    let stop = () => {};
    let threw = false;
    try {
      stop = quiet(() => watchDir('/x', () => {}, () => fw));
      quiet(() => fw.emit('error', Object.assign(new Error('EPERM: ' + tmp), { code: 'EPERM' })));
      stop();
    } catch { threw = true; }
    check('L-watch-error', !threw && fw.closed >= 1 && fw.listenerCount('error') === 1);
  }
  {
    // Product builds watch nothing (dev reload waits for developer mode): the watcher is never created, and stop is a no-op.
    let made = 0;
    const impl = (): never => { made++; throw new Error('must not be created'); };
    const stopOff = quiet(() => watchDir('/x', () => {}, impl, false));
    stopOff(); stopOff();
    check('L-watch-product-off', made === 0 && typeof stopOff === 'function');
    const fw = Object.assign(new EventEmitter(), { closed: 0, close() { this.closed++; } });
    quiet(() => watchDir('/x', () => {}, () => { made++; return fw; }))();
    check('L-watch-default-is-test-build', made === 1 && fw.closed === 1); // these selftests run in a test build, where the default is on
    // A synchronous throw from fs.watch (ENOSPC: no inotify watches left) is logged by code and leaves a no-op stop.
    const logged: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => { logged.push(a.join(' ')); };
    let stop: (() => void) | undefined, threw = false;
    try { stop = watchDir('/x', () => {}, () => { throw Object.assign(new Error('ENOSPC: /secret/path'), { code: 'ENOSPC' }); }, true); stop(); } catch { threw = true; }
    finally { console.warn = warn; }
    check('L-watch-throws', !threw && typeof stop === 'function' && logged.length === 1 && logged[0].includes('ENOSPC') && !logged[0].includes('/secret'), logged.join('|'));
  }
  {
    // The non-Linux serving path, forced on Linux: a plugin root or one of its ancestors swapped for a link after the scan.
    const base3 = fs.realpathSync(fresh('win'));
    const mk = (anc: string) => {
      const proot = path.join(base3, anc, 'dev.evecyno.w');
      fs.mkdirSync(proot, { recursive: true });
      fs.writeFileSync(path.join(proot, 'index.html'), 'SAFE');
      const st = fs.lstatSync(proot, { bigint: true });
      return { proot, id: { dev: st.dev, ino: st.ino, native: fs.realpathSync.native(proot), walk: true } };
    };
    const outside = path.join(base3, 'evil', 'dev.evecyno.w');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'index.html'), 'EVIL');
    fs.writeFileSync(path.join(path.dirname(outside), 'secret.txt'), 'SECRET');
    const a = mk('a');
    const okBefore = readPluginFile(a.proot, '/index.html', false, undefined, a.id)?.data.toString();
    fs.renameSync(a.proot, `${a.proot}.bak`);
    const linked = trySymlink(outside, a.proot, 'L-win-root-swap link', process.platform === 'win32' ? 'junction' : 'dir');
    const rootSwap = !linked || readPluginFile(a.proot, '/index.html', false, undefined, a.id) === null;
    check('L-win-root-swap', okBefore === 'SAFE' && rootSwap, `before ${okBefore}`);
    const b = mk('b');
    fs.renameSync(path.join(base3, 'b'), path.join(base3, 'b.bak'));
    const linked2 = trySymlink(path.dirname(outside), path.join(base3, 'b'), 'L-win-ancestor-swap link', process.platform === 'win32' ? 'junction' : 'dir');
    const served = linked2 ? readPluginFile(b.proot, '/index.html', false, undefined, b.id) : null;
    check('L-win-ancestor-swap', served === null, served ? served.data.toString() : '');
    // the same link served as the real path by the native check alone: the identity of the root is correct, the target is outside
    const c = mk('c');
    fs.mkdirSync(path.join(c.proot, 'sub'));
    const l3 = trySymlink(path.dirname(outside), path.join(c.proot, 'sub', 'up'), 'L-win-inner-link link', process.platform === 'win32' ? 'junction' : 'dir');
    check('L-win-inner-link', !l3 || readPluginFile(c.proot, '/sub/up/secret.txt', false, undefined, c.id) === null);
  }
  {
    // The directory is swapped for a link (or another directory) after the scan: a lazy start refuses it.
    const root = fresh('swapped');
    const dir = plugin(root, 'dev.evecyno.sw', base('dev.evecyno.sw', { activationEvents: [] }));
    const h = harness([root]);
    quiet(() => h.reg.discover());
    fs.renameSync(dir, `${dir}.bak`);
    const linked = trySymlink(`${dir}.bak`, dir, 'L-win-dir-swap link', process.platform === 'win32' ? 'junction' : 'dir');
    const c1 = linked ? await quietAsync(() => codeOf(h.reg.activate('dev.evecyno.sw'))) : 'unavailable';
    if (linked) fs.unlinkSync(dir);
    plugin(root, 'dev.evecyno.sw', base('dev.evecyno.sw', { activationEvents: [] })); // a fresh directory: another inode
    const c2 = await quietAsync(() => codeOf(h.reg.activate('dev.evecyno.sw')));
    check('L-dir-swapped-after-scan', c1 === 'unavailable' && c2 === 'unavailable' && h.runtime.starts.length === 0 && h.running() === 0, `${c1} ${c2} starts ${h.runtime.starts.length}`);
  }

    // ---- activation --------------------------------------------------------------------------------------------------
  {
    const root = fresh('act');
    plugin(root, 'dev.evecyno.startup', base('dev.evecyno.startup'));                                   // default: onStartup
    plugin(root, 'dev.evecyno.cmd', base('dev.evecyno.cmd', { activationEvents: ['onCommand:go'], contributes: { commands: [{ id: 'go', title: 'Go' }, { id: 'other', title: 'Other' }] } }));
    plugin(root, 'dev.evecyno.none', base('dev.evecyno.none', { activationEvents: [], contributes: { commands: [{ id: 'any', title: 'Any' }] } }));
    const h = harness([root]);
    await h.reg.startAll();
    check('L-activation', JSON.stringify(h.runtime.starts) === '["dev.evecyno.startup"]' && h.reg.state('dev.evecyno.cmd') === 'stopped' && h.reg.state('dev.evecyno.none') === 'stopped', h.runtime.starts.join());
    const s = await h.reg.activate('dev.evecyno.cmd');
    check('L-activate-loads', h.runtime.starts.includes('dev.evecyno.cmd') && h.reg.state('dev.evecyno.cmd') === 'running' && typeof s.send === 'function');
    s.send({ hello: 1 });
    check('L-activate-sender', JSON.stringify(h.runtime.sent.at(-1)) === '{"id":"dev.evecyno.cmd","msg":{"hello":1}}');
    // shared start; a second call does not start again
    const a = h.reg.activate('dev.evecyno.none'), b = h.reg.activate('dev.evecyno.none');
    await Promise.all([a, b]);
    await h.reg.activate('dev.evecyno.none');
    check('L-activate-once', h.runtime.starts.filter(x => x === 'dev.evecyno.none').length === 1);
    check('L-activate-unknown', await codeOf(h.reg.activate('dev.evecyno.nope')) === 'not_found');
  }
  {
    // Activation events are honoured for a use: a command plugin is not started for another command or for a service.
    const root = fresh('why');
    plugin(root, 'dev.evecyno.cmd', base('dev.evecyno.cmd', { activationEvents: ['onCommand:go'], contributes: { commands: [{ id: 'go', title: 'Go' }, { id: 'other', title: 'Other' }] } }));
    const h = harness([root]);
    await h.reg.startAll();
    const other = await codeOf(h.contributions.invoke('dev.evecyno.cmd', 'other'));
    const svc = await codeOf(h.reg.activate('dev.evecyno.cmd', { service: 'a.b' }));
    check('L-activation-not-for-other-use', other === 'unavailable' && svc === 'unavailable' && h.runtime.starts.length === 0, `${other} ${svc}`);
    await h.contributions.invoke('dev.evecyno.cmd', 'go');
    check('L-invoke-activates', h.runtime.starts.join() === 'dev.evecyno.cmd' && JSON.stringify(h.runtime.sent.at(-1)) === '{"id":"dev.evecyno.cmd","msg":{"event":"command","data":{"id":"go"}}}', JSON.stringify(h.runtime.sent));
    // a running plugin is reached for any use (the events only decide what starts it)
    await h.contributions.invoke('dev.evecyno.cmd', 'other');
    check('L-invoke-running', h.runtime.starts.length === 1 && h.runtime.sent.length === 2);
  }
  {
    // A provider starts on its first call (onService:), through the broker.
    const root = fresh('svc');
    const decl = { id: 'test.echo', version: '1.0.0', methods: { echo: { params: { type: 'object' }, result: { type: 'object' } } } };
    plugin(root, 'dev.evecyno.provider', base('dev.evecyno.provider', { activationEvents: ['onService:test.echo'], contributes: { services: [decl] } }));
    plugin(root, 'dev.evecyno.consumer', base('dev.evecyno.consumer', { permissions: { services: { 'test.echo': '^1' } } }));
    const h = harness([root]);
    await h.reg.startAll();
    check('L-provider-lazy', JSON.stringify(h.runtime.starts) === '["dev.evecyno.consumer"]' && h.reg.state('dev.evecyno.provider') === 'stopped', h.runtime.starts.join());
    const g = h.grants.get('dev.evecyno.consumer')?.granted;
    check('L-consent-names-provider', g?.services['test.echo']?.provider === 'dev.evecyno.provider', JSON.stringify(g?.services));
    const p = h.services.call('dev.evecyno.consumer', g!, 'test.echo', 'echo', { a: 1 });
    p.catch(() => undefined); // read below: a call refused at once fails the named check, not as an unhandled rejection while the loop waits
    for (let i = 0; i < 200 && !h.runtime.sent.some(m => m.id === 'dev.evecyno.provider'); i++) await tick();
    const inv = h.runtime.sent.find(m => m.id === 'dev.evecyno.provider')?.msg as { event?: string; data?: { callId: string; consumer: string } } | undefined;
    if (inv?.data) h.services.result('dev.evecyno.provider', { callId: inv.data.callId, result: { b: 2 } });
    const out = await p.then(v => JSON.stringify(v), e => `error ${(e as { code?: string }).code}`);
    check('L-service-activates', inv?.event === 'service.invoke' && inv.data?.consumer === 'dev.evecyno.consumer' && h.reg.state('dev.evecyno.provider') === 'running' && out === '{"b":2}', `${out} ${JSON.stringify(inv)}`);
    // the provider's page goes away: a call starts it again
    h.reg.stop('dev.evecyno.provider');
    check('L-stop-keeps-registration', h.reg.state('dev.evecyno.provider') === 'stopped' && h.services.providersFor({ permissions: { services: { 'test.echo': '^1' } } } as never)['test.echo']?.pluginId === 'dev.evecyno.provider');
    const p2 = h.services.call('dev.evecyno.consumer', g!, 'test.echo', 'echo', {});
    p2.catch(() => undefined); // read by L-stop-ends-pending-call
    for (let i = 0; i < 200 && h.runtime.starts.filter(x => x === 'dev.evecyno.provider').length < 2; i++) await tick();
    check('L-service-reactivates', h.runtime.starts.filter(x => x === 'dev.evecyno.provider').length === 2);
    h.reg.stop('dev.evecyno.provider');
    check('L-stop-ends-pending-call', await codeOf(p2) === 'unavailable');
  }
  {
    // REG-services (the Privacy Services row's Revoke): the revoke strips the services grant and loads the running consumer again without it, asking
    // nothing; a restart keeps it revoked and asks nothing; Allow asks once and grants the service with its provider again.
    const root = fresh('svcrevoke');
    const decl = { id: 'test.echo', version: '1.0.0', methods: { echo: { params: { type: 'object' }, result: { type: 'object' } } } };
    const uses = { permissions: { services: { 'test.echo': '^1' } } };
    plugin(root, 'dev.evecyno.provider', base('dev.evecyno.provider', { activationEvents: ['onService:test.echo'], contributes: { services: [decl] } }));
    plugin(root, 'dev.evecyno.consumer', base('dev.evecyno.consumer', uses));
    const id = 'dev.evecyno.consumer';
    const prompter = new ScriptedPrompter([{ decision: 'allow' }]);
    const h = harness([root], prompter);
    await h.reg.startAll();
    const startsOf = () => h.runtime.starts.filter(x => x === id).length;
    const lastSpec = () => h.runtime.specs.filter(x => x.id === id).at(-1)!;
    const svc = () => JSON.stringify(h.grants.get(id)?.granted.services);
    check('REG-services-setup', startsOf() === 1 && svc() === '{"test.echo":{"range":"^1","provider":"dev.evecyno.provider"}}' && h.reg.state(id) === 'running', svc());
    const asked = prompter.calls;
    await h.reg.revoke(id, 'services');
    check('REG-services-revoke-strips: the revoke empties the services grant, lists the kind as revoked and loads the consumer again without it; nothing asked',
      svc() === '{}' && JSON.stringify(h.grants.get(id)?.revoked) === '["services"]' && startsOf() === 2 && JSON.stringify(lastSpec().granted.services) === '{}' && prompter.calls === asked
        && h.grants.get(id)?.deniedVersion === undefined && h.reg.state(id) === 'running', svc());
    check('REG-services-revoke-call-refused: the broker offers the consumer nothing and refuses its call',
      JSON.stringify(h.services.available(h.reg.manifestOf(id)!, lastSpec().granted)) === '{}' && await codeOf(h.services.call(id, lastSpec().granted, 'test.echo', 'echo', {})) === 'not_permitted');
    const h2 = harness([root], prompter, { userData: h.userData });
    await h2.reg.startAll();
    const spec2 = h2.runtime.specs.filter(x => x.id === id).at(-1);
    check('REG-services-restart-keeps-revoked: the next run asks nothing and starts the consumer with no service',
      prompter.calls === asked && JSON.stringify(spec2?.granted.services) === '{}' && JSON.stringify(h2.grants.get(id)?.revoked) === '["services"]' && h2.reg.state(id) === 'running');
    const n0 = h2.runtime.starts.filter(x => x === id).length;
    const back = await h2.reg.allow(id, ['services']);
    const spec3 = h2.runtime.specs.filter(x => x.id === id).at(-1);
    check('REG-services-allow-restores: Allow asks once, grants the service with its provider again, clears the revoke and loads the consumer again',
      back === 'granted' && prompter.calls === asked + 1 && JSON.stringify(spec3?.granted.services) === '{"test.echo":{"range":"^1","provider":"dev.evecyno.provider"}}'
        && h2.grants.get(id)?.revoked === undefined && h2.runtime.starts.filter(x => x === id).length === n0 + 1, JSON.stringify(h2.grants.get(id)));
  }
  {
    // REG-svc-off (decided 2026-11-12): a provider the registry holds `disabled` (switched off by the user, by its consent, or revoked) is not listed for its
    // consumers: `available` (what capabilities().services answers) leaves it out and a call gets `not_permitted`, the answer of no provider, starting nothing. A stopped
    // or suspended provider stays listed: a call wakes it (onService). The consumer's grant naming the provider never changes. An uninstalled provider is not listed.
    const root = fresh('svcoff');
    const decl = { id: 'test.echo', version: '1.0.0', methods: { echo: { params: { type: 'object' }, result: { type: 'object' } } } };
    const P = 'dev.evecyno.provider', C = 'dev.evecyno.consumer';
    plugin(root, P, base(P, { activationEvents: ['onService:test.echo'], contributes: { services: [decl] } }));
    plugin(root, C, base(C, { permissions: { services: { 'test.echo': '^1' } } }));
    const h = harness([root], new ScriptedPrompter([{ decision: 'allow' }]));
    await h.reg.startAll();
    const g = () => h.grants.get(C)!.granted;
    const avail = () => JSON.stringify(h.services.available(h.reg.manifestOf(C)!, g()));
    const grant0 = JSON.stringify(h.grants.get(C));
    const startsP = () => h.runtime.starts.filter(x => x === P).length;
    // one call answered by the provider's page (it is started for it when it is not running)
    const callAnswered = async (): Promise<string> => {
      const n = h.runtime.sent.filter(m => m.id === P).length;
      const p = h.services.call(C, g(), 'test.echo', 'echo', {});
      p.catch(() => undefined); // read below (a refusal fails the named check)
      for (let i = 0; i < 200 && h.runtime.sent.filter(m => m.id === P).length === n; i++) await tick();
      const inv = h.runtime.sent.filter(m => m.id === P).at(-1)?.msg as { data?: { callId: string } } | undefined;
      if (inv?.data && h.runtime.sent.filter(m => m.id === P).length > n) h.services.result(P, { callId: inv.data.callId, result: { ok: 1 } });
      return p.then(v => JSON.stringify(v), e => `error ${(e as { code?: string }).code}`);
    };
    check('REG-svc-off-setup: the lazy provider is stopped, listed, and named by the consumer\'s grant', h.reg.state(P) === 'stopped' && avail() === '{"test.echo":"1.0.0"}'
      && g().services['test.echo']?.provider === P, `${h.reg.state(P)} ${avail()}`);
    await h.reg.setEnabled(P, false);
    const off = await codeOf(h.services.call(C, g(), 'test.echo', 'echo', {}));
    check('REG-svc-off-not-listed: switched off, the provider is not listed; a call gets not_permitted and starts nothing; the grant is unchanged',
      h.reg.state(P) === 'disabled' && avail() === '{}' && off === 'not_permitted' && startsP() === 0 && JSON.stringify(h.grants.get(C)) === grant0, `${avail()} ${off} ${startsP()}`);
    await h.reg.setEnabled(P, true);
    check('REG-svc-on-listed-again: switched on, it is listed again and a call starts it', h.reg.state(P) === 'stopped' && avail() === '{"test.echo":"1.0.0"}' && await callAnswered() === '{"ok":1}'
      && startsP() === 1 && h.reg.state(P) === 'running', `${h.reg.state(P)} ${avail()}`);
    h.reg.suspend(P);
    const suspendedState = h.reg.state(P), listedSuspended = avail();
    check('REG-svc-suspended-listed-and-woken: a suspended provider stays listed and a call wakes it', suspendedState === 'suspended' && listedSuspended === '{"test.echo":"1.0.0"}'
      && await callAnswered() === '{"ok":1}' && startsP() === 2 && h.reg.state(P) === 'running', `${suspendedState} ${listedSuspended} ${startsP()} ${h.reg.state(P)}`);
    h.reg.stop(P);
    check('REG-svc-stopped-listed: a stopped provider (its page ended, or the runtime gave up) stays listed', h.reg.state(P) === 'stopped' && avail() === '{"test.echo":"1.0.0"}');
    await h.reg.remove(P);
    check('REG-svc-uninstalled-not-listed: an uninstalled provider is not listed; the consumer\'s grant still names it', avail() === '{}' && JSON.stringify(h.grants.get(C)) === grant0, avail());
    // A provider held disabled by its consent (its version was denied) is not listed from the start; the consumer is granted as before.
    const root2 = fresh('svcoffconsent');
    plugin(root2, P, base(P, { activationEvents: ['onService:test.echo'], contributes: { services: [decl] }, permissions: { network: ['https://data.eve-cyno.dev'] } }));
    plugin(root2, C, base(C, { permissions: { services: { 'test.echo': '^1' } } }));
    const h2 = harness([root2], new ScriptedPrompter([{ decision: 'allow' }]));
    h2.grants.set({ pluginId: P, version: '1.0.0', decidedAt: 'x', deniedVersion: '1.0.0', granted: emptyGranted() });
    await quietAsync(() => h2.reg.startAll());
    const g2 = h2.grants.get(C)?.granted;
    const avail2 = g2 ? JSON.stringify(h2.services.available(h2.reg.manifestOf(C)!, g2)) : 'no grant';
    check('REG-svc-consent-off-not-listed: a provider disabled by its consent is not listed; the consumer\'s grant names it', h2.reg.state(P) === 'disabled' && h2.reg.disabledBy(P) === 'consent'
      && avail2 === '{}' && g2?.services['test.echo']?.provider === P && await codeOf(h2.services.call(C, g2, 'test.echo', 'echo', {})) === 'not_permitted',
      `${h2.reg.state(P)} ${h2.reg.disabledBy(P)} ${avail2}`);
  }
  {
    // REG-window-closed (plugin API 1.22.0 `window.onClosed`): the user closed a plugin's own window; `windowClosed` sends `window.closed` to that plugin's main
    // page only, needs no permission, sends nothing (and does not throw) while the plugin has no page, and reaches the page a later start made.
    const root = fresh('winclosed');
    plugin(root, 'dev.evecyno.wa', base('dev.evecyno.wa'));
    plugin(root, 'dev.evecyno.wb', base('dev.evecyno.wb'));
    const h = harness([root]);
    await h.reg.startAll();
    const closedTo = () => h.runtime.sent.filter(s => (s.msg as { event?: string }).event === 'window.closed').map(s => `${s.id}:${JSON.stringify((s.msg as { data?: unknown }).data)}`);
    h.reg.windowClosed('dev.evecyno.wa');
    check('REG-window-closed-own-page: the event goes to that plugin\'s page alone, data {}', JSON.stringify(closedTo()) === '["dev.evecyno.wa:{}"]', JSON.stringify(closedTo()));
    h.reg.stop('dev.evecyno.wa');
    let threw = false;
    try { h.reg.windowClosed('dev.evecyno.wa'); h.reg.windowClosed('dev.evecyno.nope'); } catch { threw = true; }
    check('REG-window-closed-no-page: a plugin with no page (stopped, unknown) gets nothing, and nothing throws', !threw && closedTo().length === 1, JSON.stringify(closedTo()));
    await h.reg.activate('dev.evecyno.wa');
    h.reg.windowClosed('dev.evecyno.wa');
    check('REG-window-closed-later-page: the page of a later start gets the next one', h.runtime.starts.filter(x => x === 'dev.evecyno.wa').length === 2 && JSON.stringify(closedTo()) === '["dev.evecyno.wa:{}","dev.evecyno.wa:{}"]', JSON.stringify(closedTo()));
  }
  {
    // REG-window-closed-grants (API 1.23.0): a closed window ends every gesture grant its plugin gave as a consumer, before (and whatever) the page-readiness
    // check: also when the plugin has no ready page. The grants it holds as a provider, and other plugins' grants, are not touched.
    const root = fresh('wingrants');
    plugin(root, 'dev.evecyno.wa', base('dev.evecyno.wa'));
    plugin(root, 'dev.evecyno.wb', base('dev.evecyno.wb'));
    const gg = new GestureGrants();
    const presses = new GestureCredits(), mainPresses = new GestureCredits(); // the two credit stores of OsServices (forgetPresses forgets both)
    const h = harness([root], undefined, { gestureGrants: gg, forgetPresses: id => { presses.forget(id); mainPresses.forget(id); } });
    await h.reg.startAll();
    const given = mintFor(gg, 'dev.evecyno.wa', 'dev.evecyno.wb'), held = mintFor(gg, 'dev.evecyno.wb', 'dev.evecyno.wa');
    h.reg.windowClosed('dev.evecyno.wa');
    const r1 = gg.spend('dev.evecyno.wb', given), r2 = gg.spend('dev.evecyno.wa', held);
    check('REG-window-closed-grants: a close ends the grants the plugin gave (`ended`); the grant it holds lives', !r1.ok && r1.why === 'ended' && r2.ok, JSON.stringify([r1, r2.ok]));
    if (r2.ok) r2.release();
    const late = mintFor(gg, 'dev.evecyno.wa', 'dev.evecyno.wb');
    h.reg.stop('dev.evecyno.wa');
    h.reg.windowClosed('dev.evecyno.wa');
    const r3 = gg.spend('dev.evecyno.wb', late);
    const unknown = mintFor(gg, 'dev.evecyno.nope', 'dev.evecyno.wb');
    h.reg.windowClosed('dev.evecyno.nope');
    const r4 = gg.spend('dev.evecyno.wb', unknown);
    check('REG-window-closed-grants-no-page: with no ready page (stopped), or for a plugin the registry does not know, the close still ends its grants',
      !r3.ok && r3.why === 'ended' && !r4.ok && r4.why === 'ended', JSON.stringify([r3, r4]));
    // The press that closed the window (Alt+F4 is a key press on that page) is no credit afterwards, so the hidden page cannot spend it on a
    // grant (Fit's askStart within 1 s); another plugin's credit stays. With a ready page and with none.
    await h.reg.activate('dev.evecyno.wa');
    for (const s of [presses, mainPresses]) { s.grant('dev.evecyno.wa'); s.grant('dev.evecyno.wb'); }
    h.reg.windowClosed('dev.evecyno.wa');
    const ready = [presses.has('dev.evecyno.wa'), mainPresses.has('dev.evecyno.wa'), presses.has('dev.evecyno.wb'), mainPresses.has('dev.evecyno.wb')].join();
    h.reg.stop('dev.evecyno.wa');
    mainPresses.grant('dev.evecyno.wa');
    h.reg.windowClosed('dev.evecyno.wa');
    const stopped = mainPresses.has('dev.evecyno.wa');
    check('REG-window-closed-presses: a close forgets the plugin\'s gesture credits in both stores (a ready page or none), not another plugin\'s',
      ready === 'false,false,true,true' && !stopped, `${ready} ${stopped}`);
  }
  {
    // Two plugins cannot provide one interface: the second is refused at discovery.
    const root = fresh('conflict');
    const decl = { id: 'test.echo', version: '1.0.0', methods: { echo: { params: { type: 'object' }, result: { type: 'object' } } } };
    plugin(root, 'dev.evecyno.pa', base('dev.evecyno.pa', { contributes: { services: [decl] } }));
    plugin(root, 'dev.evecyno.pb', base('dev.evecyno.pb', { contributes: { services: [decl] } }));
    const h = harness([root]);
    const scan = quiet(() => h.reg.discover());
    check('L-service-conflict', scan.ok.length === 1 && scan.refused.length === 1 && scan.refused[0].code === 'service_conflict' && h.reg.list().length === 1, JSON.stringify(scan.refused));
  }

  // ---- grants ------------------------------------------------------------------------------------------------------
  {
    const root = fresh('disabled');
    const perms = { permissions: { network: ['https://data.eve-cyno.dev'] } };
    const dir = plugin(root, 'dev.evecyno.needs', base('dev.evecyno.needs', perms));
    plugin(root, 'dev.evecyno.fine', base('dev.evecyno.fine'));
    const prompter = new ScriptedPrompter([{ decision: 'deny' }, { decision: 'allow' }]);
    const h = harness([root], prompter);
    await quietAsync(() => h.reg.startAll());
    check('L-disabled', h.reg.state('dev.evecyno.needs') === 'disabled' && !h.runtime.starts.includes('dev.evecyno.needs') && h.runtime.starts.includes('dev.evecyno.fine'), `${h.reg.state('dev.evecyno.needs')} ${h.runtime.starts.join()}`);
    check('L-disabled-listed', h.reg.list().some(x => x.id === 'dev.evecyno.needs' && x.state === 'disabled'));
    const c1 = await quietAsync(() => codeOf(h.reg.activate('dev.evecyno.needs')));
    const c2 = await quietAsync(() => codeOf(h.reg.activate('dev.evecyno.needs')));
    await quietAsync(() => h.reg.startAll()); // a restart of the host
    check('L-disabled-no-view-no-reprompt', c1 === 'unavailable' && c2 === 'unavailable' && prompter.calls === 1 && h.runtime.starts.filter(x => x === 'dev.evecyno.needs').length === 0 && h.reg.state('dev.evecyno.needs') === 'disabled', `calls ${prompter.calls}`);
    // an update (new version) asks again; allowed, it starts
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(base('dev.evecyno.needs', { ...perms, version: '1.1.0' })));
    await quietAsync(() => h.reg.reload('dev.evecyno.needs'));
    check('L-update-asks-again', prompter.calls === 2 && h.reg.state('dev.evecyno.needs') === 'running' && h.runtime.starts.includes('dev.evecyno.needs'), `calls ${prompter.calls} ${h.reg.state('dev.evecyno.needs')}`);
  }
  {
    // The product default (DenyPrompter-like): a plugin that asks for nothing loads, one that asks for something does not.
    const root = fresh('deny');
    plugin(root, 'dev.evecyno.nothing', base('dev.evecyno.nothing'));
    plugin(root, 'dev.evecyno.net', base('dev.evecyno.net', { permissions: { network: ['https://data.eve-cyno.dev'] } }));
    const h = harness([root], { ask: async () => ({ decision: 'deny' as const }) });
    await quietAsync(() => h.reg.startAll());
    check('L-deny-prompter', h.runtime.starts.join() === 'dev.evecyno.nothing' && h.reg.state('dev.evecyno.net') === 'disabled');
  }

  {
    // Product-style startAll: nobody sees the prompt, so nothing is saved as denied; a real prompter later is asked.
    const root = fresh('unseen');
    plugin(root, 'dev.evecyno.net', base('dev.evecyno.net', { permissions: { network: ['https://data.eve-cyno.dev'] } }));
    const h = harness([root], new DenyPrompter());
    await quietAsync(() => h.reg.startAll());
    const rec = h.grants.get('dev.evecyno.net');
    const first = h.reg.state('dev.evecyno.net') === 'disabled' && rec?.deniedVersion === undefined;
    const real = new ScriptedPrompter([{ decision: 'allow' }]);
    const h2 = harness([root], real, { userData: h.userData });
    await quietAsync(() => h2.reg.startAll());
    check('L-deny-unseen', first && real.calls === 1 && h2.reg.state('dev.evecyno.net') === 'running', `first ${first}, asked ${real.calls}, ${h2.reg.state('dev.evecyno.net')}`);
  }
  {
    // A refused reload unregisters the plugin: the old manifest does not start over a directory that no longer passes.
    const root = fresh('refreload');
    const decl = { id: 'test.echo', version: '1.0.0', methods: { echo: { params: { type: 'object' }, result: { type: 'object' } } } };
    const dir = plugin(root, 'dev.evecyno.rr', base('dev.evecyno.rr', { contributes: { services: [decl], commands: [{ id: 'go', title: 'Go' }] } }));
    const h = harness([root]);
    await h.reg.startAll();
    fs.writeFileSync(path.join(dir, 'plugin.json'), '{ not json');
    const code = await quietAsync(() => codeOf(h.reg.reload('dev.evecyno.rr')));
    const after = await codeOf(h.reg.activate('dev.evecyno.rr'));
    check('L-reload-refused', code === 'bad_manifest' && after === 'not_found' && h.reg.list().length === 0 && h.running() === 0 &&
      Object.keys(h.services.providersFor({ permissions: { services: { 'test.echo': '^1' } } } as never)).length === 0 && h.contributions.commands().length === 0,
      `${code} ${after} ${h.reg.list().length}`);
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(base('dev.evecyno.rr')));
    quiet(() => h.reg.discover());
    check('L-rescan-after-refused', h.reg.state('dev.evecyno.rr') === 'stopped');
  }

  // ---- lifecycle ---------------------------------------------------------------------------------------------------
  {
    // Two overlapping reloads leave exactly one proxy running: the superseded start stops its own proxy and returns.
    const root = fresh('race');
    plugin(root, 'dev.evecyno.race', base('dev.evecyno.race'));
    const g1 = deferred();
    const h = harness([root], undefined, { gates: [g1.promise] });
    h.reg.discover();
    const a = h.reg.reload('dev.evecyno.race');
    await ticks();                                  // the first start is inside proxy.start()
    const b = h.reg.reload('dev.evecyno.race');
    g1.resolve();
    await Promise.all([a, b]);
    check('L-reload-race', h.made.length === 2 && h.made[0].stopped === 1 && h.made[1].stopped === 0 && h.running() === 1 && h.reg.state('dev.evecyno.race') === 'running' && h.runtime.starts.length === 1,
      `made ${h.made.length}, stops ${h.made.map(p => p.stopped).join('/')}, running ${h.running()}, runtime starts ${h.runtime.starts.length}`);
    check('L-proxy-watched', JSON.stringify(h.made[1].watched) === '["w:1"]' && h.reg.proxyOf('dev.evecyno.race') === h.made[1]);
    // ... and a third and fourth, one after the other: still one
    await h.reg.reload('dev.evecyno.race');
    await h.reg.reload('dev.evecyno.race');
    check('L-reload-sequential', h.running() === 1 && h.made.length === 4);
    h.reg.stop('dev.evecyno.race');
    check('L-stop-stops-proxy', h.running() === 0 && h.reg.proxyOf('dev.evecyno.race') === undefined && h.reg.state('dev.evecyno.race') === 'stopped');
  }
  {
    // A superseded start while the page is starting: stop() then nothing is left (runtime stopped, proxy stopped); activate says unavailable.
    const root = fresh('stopwhile');
    plugin(root, 'dev.evecyno.sw', base('dev.evecyno.sw'));
    const h = harness([root]);
    h.reg.discover();
    const gate = deferred();
    h.runtime.startGate = gate.promise;
    const act = h.reg.activate('dev.evecyno.sw');
    await ticks();
    check('L-starting', h.reg.state('dev.evecyno.sw') === 'starting' && h.runtime.starts.length === 1);
    h.reg.stop('dev.evecyno.sw');
    gate.resolve();
    const code = await codeOf(act);
    check('L-stop-while-starting', code === 'unavailable' && h.running() === 0 && !h.runtime.isReady('dev.evecyno.sw') && h.reg.state('dev.evecyno.sw') === 'stopped', `${code} running ${h.running()}`);
    h.runtime.startGate = undefined;
    await h.reg.activate('dev.evecyno.sw');
    check('L-restart-after-stop', h.reg.state('dev.evecyno.sw') === 'running' && h.running() === 1);
  }
  {
    // activate() resolves only when the page is ready: a start that has not connected its port is still pending.
    const root = fresh('ready');
    plugin(root, 'dev.evecyno.rd', base('dev.evecyno.rd'));
    const h = harness([root], undefined, { readyMs: 50 });
    h.reg.discover();
    h.runtime.autoReady = false;
    let done = false;
    const act = h.reg.activate('dev.evecyno.rd').then(() => { done = true; });
    await ticks(20);
    check('L-activate-waits-ready', !done);
    h.runtime.markReady('dev.evecyno.rd');
    await act;
    check('L-activate-after-ready', done && h.reg.state('dev.evecyno.rd') === 'running');
    // a page that reloads (running, not ready): activate waits for it, and gives up as unavailable
    h.runtime.ready.delete('dev.evecyno.rd');
    const w = h.reg.activate('dev.evecyno.rd');
    setTimeout(() => h.runtime.markReady('dev.evecyno.rd'), 10);
    await w;
    h.runtime.ready.delete('dev.evecyno.rd');
    check('L-activate-reloading-page', await codeOf(h.reg.activate('dev.evecyno.rd')) === 'unavailable');
  }
  {
    // A start that fails (the page never comes up) is unavailable, leaves no proxy, and a later use may try again.
    const root = fresh('fail');
    plugin(root, 'dev.evecyno.bad', base('dev.evecyno.bad'));
    const h = harness([root]);
    h.reg.discover();
    h.runtime.start = async () => { throw new Error('boom'); };
    const code = await quietAsync(() => codeOf(h.reg.activate('dev.evecyno.bad')));
    const sf = startFailure(Object.assign(new TypeError('cannot open /home/u/.config/plugins/x.html now'), {}));
    check('L-start-failure-log', startFailure(Object.assign(new Error('x'), { code: 'bad_manifest' })) === 'bad_manifest' && startFailure(Object.assign(new Error('x'), { code: 'EPERM' })) === 'start failed' &&
      sf === 'start failed TypeError: cannot open <path> now', sf);
    check('L-start-fails', code === 'unavailable' && h.running() === 0 && h.reg.state('dev.evecyno.bad') === 'stopped', `${code} ${h.running()}`);
  }
  {
    // fromBundledRoot (API 1.3.0 `data`): true only for a plugin scanned from a root that is not the installed one. The installed root, a
    // folder added with { folder: true } and an unknown id are false. PluginHost.isBuiltIn needs this AND the caller's rule.
    const bundledRoot = fresh('fbr-bundled'), installedRoot = fresh('fbr-installed'), folderRoot = fresh('fbr-folder');
    plugin(bundledRoot, 'dev.evecyno.fbr1', base('dev.evecyno.fbr1'));
    plugin(installedRoot, 'dev.evecyno.fbr2', base('dev.evecyno.fbr2'));
    const folderDir = plugin(folderRoot, 'dev.evecyno.fbr3', base('dev.evecyno.fbr3'));
    const h = harness([bundledRoot, installedRoot], undefined, { installedDir: installedRoot });
    h.reg.discover();
    const f = h.reg.addPluginDir(folderDir, { folder: true });
    check('L-bundled-root-registered', h.reg.manifestOf('dev.evecyno.fbr1') !== undefined && h.reg.manifestOf('dev.evecyno.fbr2') !== undefined && f.ok);
    check('L-from-bundled-root-true', h.reg.fromBundledRoot('dev.evecyno.fbr1') === true);
    check('L-from-bundled-root-installed-false', h.reg.fromBundledRoot('dev.evecyno.fbr2') === false);
    check('L-from-bundled-root-folder-false', h.reg.fromBundledRoot('dev.evecyno.fbr3') === false);
    check('L-from-bundled-root-unknown-false', h.reg.fromBundledRoot('dev.evecyno.nobody') === false);
  }
  {
    // gone(): the runtime gave up on the page; the next use starts the plugin afresh. addPluginDir replaces a registered plugin.
    const root = fresh('gone');
    const dir = plugin(root, 'dev.evecyno.g', base('dev.evecyno.g'));
    const h = harness([]);
    const added = h.reg.addPluginDir(dir);
    check('L-add-dir', added.ok && h.reg.list().length === 1);
    await h.reg.activate('dev.evecyno.g');
    h.reg.gone('dev.evecyno.g');
    check('L-gone', h.reg.state('dev.evecyno.g') === 'stopped' && h.running() === 0);
    await h.reg.activate('dev.evecyno.g');
    const again = h.reg.addPluginDir(dir); // an update replaces it: the old page is torn down
    check('L-add-dir-replaces', again.ok && h.reg.list().length === 1 && h.reg.state('dev.evecyno.g') === 'stopped' && h.running() === 0, `${h.reg.state('dev.evecyno.g')} ${h.running()}`);
    const bad = h.reg.addPluginDir(path.join(root, 'nope'));
    check('L-add-dir-refused', !bad.ok);
  }

  // ---- the bundled map's Background (decided 2026-10-31): pre-granted, no startup prompt; a revoke parks it again ----------------------------------------------
  {
    const root = fresh('bundledbg');
    plugin(root, 'dev.evecyno.map', base('dev.evecyno.map', { background: true }));   // what plugins/map/plugin.json asks for beyond nothing: background only
    const prompter = new ScriptedPrompter([{ decision: 'deny' }]);   // a Deny that must never be reached
    let t = 0;
    const idle = new IdleTracker(() => t);
    const h = harness([root], prompter, { idle, sourceOf: () => 'bundled' });
    await quietAsync(() => h.reg.startAll());
    check('L-bundled-bg-no-startup-prompt: startAll queues no prompt for the built-in map, and it runs', prompter.calls === 0 && h.reg.state('dev.evecyno.map') === 'running', `calls ${prompter.calls} ${h.reg.state('dev.evecyno.map')}`);
    t = IDLE_MS;
    check('L-bundled-bg-not-parked: the idle tick leaves it alone', !h.reg.suspendIdle(idle, () => false, () => false).includes('dev.evecyno.map') && h.reg.snapshot().find(x => x.id === 'dev.evecyno.map')?.background === true);
    await h.reg.revoke('dev.evecyno.map', 'background');
    t += IDLE_MS;
    const parked = h.reg.suspendIdle(idle, () => false, () => false);
    check('L-bundled-bg-revoke-parks: a revoked Background parks the map again', parked.includes('dev.evecyno.map') && h.reg.snapshot().find(x => x.id === 'dev.evecyno.map')?.background === false, parked.join());
    // a restart of the host with the revoke stored: still no prompt
    const h2 = harness([root], prompter, { userData: h.userData, sourceOf: () => 'bundled' });
    await quietAsync(() => h2.reg.startAll());
    check('L-bundled-bg-revoke-restart: no prompt after a restart, still not background', prompter.calls === 0 && h2.reg.snapshot().find(x => x.id === 'dev.evecyno.map')?.background === false, `calls ${prompter.calls}`);
    // the same manifest from another source is asked
    const root2 = fresh('manualbg');
    plugin(root2, 'dev.evecyno.map', base('dev.evecyno.map', { background: true }));
    const p2 = new ScriptedPrompter([{ decision: 'deny' }]);
    const h3 = harness([root2], p2, { sourceOf: () => 'manual' });
    await quietAsync(() => h3.reg.startAll());
    check('L-nonbundled-bg-prompts: a non-bundled plugin asking for Background is asked, a Deny disables it', p2.calls === 1 && h3.reg.state('dev.evecyno.map') === 'disabled', `calls ${p2.calls} ${h3.reg.state('dev.evecyno.map')}`);
  }

  // The same Background-only manifest through the REAL installedPluginRules (the main.ts wiring), not a stubbed sourceOf: a plugin in the built-in root is not asked, one in the installed
  // root is, and one outside the installed folder whose id is not built-in (a dev folder, an unresolvable installed root) is not pre-granted either.
  {
    const builtinRoot = fresh('e2ebuiltin'), installedRoot = fresh('e2einstalled'), devRoot = fresh('e2edev');
    plugin(builtinRoot, 'dev.evecyno.map', base('dev.evecyno.map', { background: true }));
    plugin(installedRoot, 'dev.evecyno.other', base('dev.evecyno.other', { background: true }));
    plugin(devRoot, 'dev.evecyno.devfolder', base('dev.evecyno.devfolder', { background: true }));
    const isBuiltIn = (id: string): boolean => [builtinRoot, devRoot, installedRoot].some(r => r !== installedRoot && r !== devRoot && fs.existsSync(path.join(r, id)));   // main.ts: a scanned root that is not the installed one (the dev folder is no built-in root)
    const rules = installedPluginRules({ records: { get: () => undefined, sourceOf: () => 'manual' }, installedDir: installedRoot, isBuiltIn });
    const asked: string[] = [];
    const prompter: PermissionPrompter = { ask: async r => { asked.push(r.plugin.id); return { decision: 'deny' }; } };
    const h = harness([builtinRoot, installedRoot, devRoot], prompter, { installedDir: installedRoot, sourceOf: rules.sourceOf as never });
    await quietAsync(() => h.reg.startAll());
    check('L-e2e-bg-builtin-not-asked: real installedPluginRules, built-in root: no prompt, runs', !asked.includes('dev.evecyno.map') && h.reg.state('dev.evecyno.map') === 'running', asked.join());
    check('L-e2e-bg-installed-asked: the installed root is asked (manual) and a Deny disables it', asked.includes('dev.evecyno.other') && h.reg.state('dev.evecyno.other') === 'disabled', asked.join());
    check('L-e2e-bg-nonbuiltin-outside-installed-asked: not strict but not built-in: not pre-granted', asked.includes('dev.evecyno.devfolder') && h.reg.state('dev.evecyno.devfolder') === 'disabled', asked.join());
  }

  // ---- suspension ---------------------------------------------------------------------------------------------
  {
    const root = fresh('suspend');
    const cmds = { contributes: { commands: [{ id: 'go', title: 'Go' }] } };
    plugin(root, 'dev.evecyno.idle', base('dev.evecyno.idle', { activationEvents: ['onCommand:go'], ...cmds }));
    plugin(root, 'dev.evecyno.bg', base('dev.evecyno.bg', { background: true }));
    plugin(root, 'dev.evecyno.held', base('dev.evecyno.held'));
    plugin(root, 'dev.evecyno.vis', base('dev.evecyno.vis'));
    let t = 0;
    const idle = new IdleTracker(() => t);
    const h = harness([root], undefined, { idle });
    await h.reg.startAll();
    await h.reg.activate('dev.evecyno.idle', { command: 'go' });
    t = IDLE_MS;
    const held = new Set(['dev.evecyno.held']), visible = new Set(['dev.evecyno.vis']);
    const got = h.reg.suspendIdle(idle, id => held.has(id), id => visible.has(id));
    check('L-suspend', got.join() === 'dev.evecyno.idle' && h.reg.state('dev.evecyno.idle') === 'suspended' && h.runtime.stops.includes('dev.evecyno.idle')
      && h.contributions.commands().some(c => c.pluginId === 'dev.evecyno.idle' && c.id === 'go'), got.join());
    check('L-background-never-suspended', h.reg.state('dev.evecyno.bg') === 'running');
    check('L-held-never-suspended', h.reg.state('dev.evecyno.held') === 'running');
    check('L-visible-never-suspended', h.reg.state('dev.evecyno.vis') === 'running');
    t += IDLE_MS; // everything still running is idle again, and the suspended one is not running
    const again = h.reg.suspendIdle(idle, id => held.has(id), () => false);
    check('L-suspend-only-running', !again.includes('dev.evecyno.idle') && again.includes('dev.evecyno.vis') && !again.includes('dev.evecyno.held') && !again.includes('dev.evecyno.bg'), again.join());
    await h.reg.activate('dev.evecyno.idle', { command: 'go' });
    check('L-suspended-reactivates', h.reg.state('dev.evecyno.idle') === 'running' && h.runtime.starts.filter(x => x === 'dev.evecyno.idle').length === 2);
    check('L-ready-touches', h.reg.suspendIdle(idle, () => false, () => false).every(id => id !== 'dev.evecyno.idle'), 'a fresh start counts as touched at its ready time');
  }

  // ---- user enable and disable, re-ask, state events, non-blocking start  -------------------------------
  const net = { permissions: { network: ['https://data.eve-cyno.dev'] } };
  const startup = { activationEvents: ['onStartup'] };
  {
    // REG-start-not-blocked: a prompt nobody answers holds back only its own plugin.
    const root = fresh('nb');
    plugin(root, 'dev.evecyno.asks', base('dev.evecyno.asks', { ...net, ...startup }));
    plugin(root, 'dev.evecyno.free', base('dev.evecyno.free', startup));
    let asked = 0;
    const h = harness([root], { ask: () => { asked++; return new Promise(() => {}); } });
    void h.reg.startAll(); // never resolves: the prompt is never answered
    await ticks(40);
    check('REG-start-not-blocked', asked === 1 && h.reg.state('dev.evecyno.free') === 'running' && h.reg.state('dev.evecyno.asks') !== 'running' && !h.runtime.starts.includes('dev.evecyno.asks'), `${asked} ${h.reg.state('dev.evecyno.free')} ${h.reg.state('dev.evecyno.asks')}`);
  }
  {
    // REG-user-disabled
    const root = fresh('ud');
    plugin(root, 'dev.evecyno.off', base('dev.evecyno.off', { ...net, ...startup }));
    const prompter = new ScriptedPrompter([{ decision: 'allow' }]);
    const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
    prefs.setDisabled('dev.evecyno.off', true);
    const h = harness([root], prompter, { prefs });
    await quietAsync(() => h.reg.startAll());
    const c = await codeOf(h.reg.activate('dev.evecyno.off', { command: 'x' }));
    check('REG-user-disabled', h.reg.state('dev.evecyno.off') === 'disabled' && h.reg.disabledBy('dev.evecyno.off') === 'user' && prompter.calls === 0
      && c === 'unavailable' && h.runtime.starts.length === 0, `${h.reg.state('dev.evecyno.off')} ${h.reg.disabledBy('dev.evecyno.off')} calls ${prompter.calls} ${c}`);
    // REG-enable-starts
    await quietAsync(() => h.reg.setEnabled('dev.evecyno.off', true));
    check('REG-enable-starts', h.reg.state('dev.evecyno.off') === 'running' && !prefs.isDisabled('dev.evecyno.off') && h.reg.disabledBy('dev.evecyno.off') === undefined && prompter.calls === 1, `${h.reg.state('dev.evecyno.off')} calls ${prompter.calls}`);
    await h.reg.setEnabled('dev.evecyno.off', false);
    check('REG-disable-stops', h.reg.state('dev.evecyno.off') === 'disabled' && h.reg.disabledBy('dev.evecyno.off') === 'user' && prefs.isDisabled('dev.evecyno.off') && h.runtime.stops.includes('dev.evecyno.off'));
    check('REG-disable-unknown', await codeOf(h.reg.setEnabled('dev.evecyno.nope', false)) === 'not_found');
  }
  {
    // A lazy plugin enabled again waits for its first use; a consent-denied one stays disabled by consent.
    const root = fresh('lazy');
    plugin(root, 'dev.evecyno.lazy', base('dev.evecyno.lazy', { activationEvents: ['onCommand:go'], contributes: { commands: [{ id: 'go', title: 'Go' }] } }));
    plugin(root, 'dev.evecyno.denied', base('dev.evecyno.denied', { ...net, ...startup }));
    const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
    const lazyPrompter = new ScriptedPrompter([{ decision: 'deny' }]);
    const h = harness([root], lazyPrompter, { prefs });
    await quietAsync(() => h.reg.startAll());
    await h.reg.setEnabled('dev.evecyno.lazy', false);
    await h.reg.setEnabled('dev.evecyno.lazy', true);
    check('REG-enable-lazy-waits', h.reg.state('dev.evecyno.lazy') === 'stopped' && h.runtime.starts.length === 0, h.reg.state('dev.evecyno.lazy'));
    const evs: string[] = [];
    h.reg.onState((id, st) => evs.push(`${id.split('.').pop()}:${st}:${h.reg.disabledBy(id) ?? '-'}`));
    const callsBefore = lazyPrompter.calls;
    await quietAsync(() => h.reg.setEnabled('dev.evecyno.denied', false));
    const offEvents = evs.join();
    await quietAsync(() => h.reg.setEnabled('dev.evecyno.denied', true));
    check('REG-enable-consent-stays', h.reg.state('dev.evecyno.denied') === 'disabled' && h.reg.disabledBy('dev.evecyno.denied') === 'consent' && lazyPrompter.calls === callsBefore, `calls ${lazyPrompter.calls} vs ${callsBefore}`);
    check('REG-state-events-cause', offEvents === 'denied:disabled:user' && evs.join() === 'denied:disabled:user,denied:disabled:consent', evs.join()); // a new cause is an event; the denied version never flickers through stopped
  }
  {
    // REG-reconsider
    const root = fresh('rc');
    plugin(root, 'dev.evecyno.needs', base('dev.evecyno.needs', { ...net, ...startup }));
    const prompter = new ScriptedPrompter([{ decision: 'deny' }, { decision: 'allow' }]);
    const h = harness([root], prompter);
    await quietAsync(() => h.reg.startAll());
    const before = h.reg.state('dev.evecyno.needs') === 'disabled' && h.reg.disabledBy('dev.evecyno.needs') === 'consent' && prompter.calls === 1;
    await quietAsync(() => h.reg.startAll()); // a restart does not ask again about the same version
    const still = prompter.calls === 1;
    await quietAsync(() => h.reg.reconsider('dev.evecyno.needs'));
    check('REG-reconsider', before && still && prompter.calls === 2 && h.reg.state('dev.evecyno.needs') === 'running' && h.reg.disabledBy('dev.evecyno.needs') === undefined && h.grants.get('dev.evecyno.needs')?.deniedVersion === undefined, `${prompter.calls} ${h.reg.state('dev.evecyno.needs')}`);
  }
  {
    // REG-state-events
    const root = fresh('ev');
    plugin(root, 'dev.evecyno.ev', base('dev.evecyno.ev', startup));
    const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
    const h = harness([root], undefined, { prefs });
    const seen: string[] = [];
    h.reg.onState((id, st) => seen.push(`${id.split('.').pop()}:${st}`));
    await h.reg.startAll();
    await h.reg.setEnabled('dev.evecyno.ev', false);
    await h.reg.setEnabled('dev.evecyno.ev', true);
    h.reg.stop('dev.evecyno.ev');
    check('REG-state-events', seen.join() === 'ev:starting,ev:running,ev:disabled,ev:stopped,ev:starting,ev:running,ev:stopped', seen.join());
  }
  {
    // REG-reconsider-deny-running: a running plugin whose re-ask is denied loses its page. A user-disabled plugin keeps its stored denial.
    const root = fresh('rcd');
    plugin(root, 'dev.evecyno.run', base('dev.evecyno.run', { ...net, ...startup }));
    plugin(root, 'dev.evecyno.usr', base('dev.evecyno.usr', { ...net, ...startup }));
    const prompter = new ScriptedPrompter([{ decision: 'allow' }, { decision: 'deny' }]);
    const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
    const h = harness([root], prompter, { prefs });
    await quietAsync(() => h.reg.startAll()); // first ask: allow (run); second ask (usr): deny
    const run = h.reg.state('dev.evecyno.run') === 'running' ? 'dev.evecyno.run' : 'dev.evecyno.usr';
    const other = run === 'dev.evecyno.run' ? 'dev.evecyno.usr' : 'dev.evecyno.run';
    h.grants.revoke(run);
    const stopsBefore = h.runtime.stops.filter(x => x === run).length;
    await quietAsync(() => h.reg.reconsider(run)); // asks again: deny
    check('REG-reconsider-deny-running', h.reg.state(run) === 'disabled' && h.reg.disabledBy(run) === 'consent' && h.runtime.stops.filter(x => x === run).length > stopsBefore && !h.runtime.ready.has(run), `${h.reg.state(run)} stops ${h.runtime.stops.length}`);
    await h.reg.setEnabled(other, false);
    const denial = h.grants.get(other)?.deniedVersion, calls = prompter.calls;
    await quietAsync(() => h.reg.reconsider(other));
    check('REG-reconsider-user-keeps-denial', denial !== undefined && h.grants.get(other)?.deniedVersion === denial && prompter.calls === calls && h.reg.disabledBy(other) === 'user', `${denial} ${prompter.calls} vs ${calls}`);
  }
  {
    // Exact event sequences: suspend emits once; a reload that replaces a disabled entry reports the change.
    const root = fresh('evs');
    const dir = plugin(root, 'dev.evecyno.sus', base('dev.evecyno.sus', startup));
    plugin(root, 'dev.evecyno.den', base('dev.evecyno.den', { ...net, ...startup }));
    const h = harness([root], new ScriptedPrompter([{ decision: 'deny' }]));
    const seen: string[] = [];
    h.reg.onState((id, st) => seen.push(`${id.split('.').pop()}:${st}`));
    await quietAsync(() => h.reg.startAll());
    seen.length = 0;
    h.reg.suspend('dev.evecyno.sus');
    check('REG-state-events-suspend', seen.join() === 'sus:suspended', seen.join());
    seen.length = 0;
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(base('dev.evecyno.sus', { ...startup, version: '1.0.1' })));
    await h.reg.reload('dev.evecyno.sus');
    check('REG-state-events-reload', seen.join() === 'sus:stopped,sus:starting,sus:running', seen.join());
    seen.length = 0;
    const ddir = path.join(root, 'dev.evecyno.den');
    fs.writeFileSync(path.join(ddir, 'plugin.json'), JSON.stringify(base('dev.evecyno.den', { ...startup, version: '1.0.1' })));
    await quietAsync(() => h.reg.reload('dev.evecyno.den'));
    check('REG-state-events-replace-disabled', seen.join() === 'den:stopped,den:starting,den:running', seen.join());
  }

  {
    // REG-reset-on-provides-only: a v2 that only adds a provided service to an overlays plugin lets it send data out (the broker
    // relays to other plugins): no prompt, but its storage is filtered, its partition cleared once, and the user told with a host notice.
    const root = fresh('a5');
    const id = 'dev.evecyno.sealed';
    const dir = plugin(root, id, base(id, { permissions: { overlays: true }, ...startup }));
    const userData = fresh('a5data');
    const notices: string[] = [];
    let cleared = 0;
    const rect = { x: 1, y: 2, width: 3, height: 4 };
    const prompter = new ScriptedPrompter([{ decision: 'allow' }]);
    const h = harness([root], prompter, {
      userData,
      resetPlugin: (pid, prompted) => wipePlugin({
        storage: x => storageFor(userData, h.reg.manifestOf(x)!, emptyGranted()), issued: () => new Set(['k1']),
        clearPartition: async () => { cleared++; }, clearHostTexts: x => notices.push(`texts:${x}`), notice: x => notices.push(`${x}:${prompted}`),
      }, pid, prompted),
    });
    await quietAsync(() => h.reg.startAll());
    const st = storageFor(userData, h.reg.manifestOf(id)!, emptyGranted());
    st.set('layout', { a: 1 });
    st.setInternal('__settings', { theme: 'ice' });
    st.setInternal('__overlays', [['k1', rect], ['bob', rect]]);
    st.flush();
    const calls = prompter.calls;
    const decl = { id: 'test.echo', version: '1.0.0', methods: { echo: { params: { type: 'object' }, result: { type: 'object' } } } };
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(base(id, { version: '2.0.0', permissions: { overlays: true }, contributes: { services: [decl] }, ...startup })));
    await quietAsync(() => h.reg.reload(id));
    const after = storageFor(userData, h.reg.manifestOf(id)!, emptyGranted());
    check('REG-reset-on-provides-only', prompter.calls === calls && h.reg.state(id) === 'running' && cleared === 1 && notices.join() === `texts:${id},${id}:false` &&
      JSON.stringify(after.snapshot()) === JSON.stringify({ __settings: { theme: 'ice' }, __overlays: [['k1', rect]] }) && after.get('layout') === null,
      `${prompter.calls - calls} prompts, cleared ${cleared}, notices ${notices.join()}, ${JSON.stringify(after.snapshot())}`);
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(base(id, { version: '2.0.1', permissions: { overlays: true }, contributes: { services: [decl] }, ...startup })));
    await quietAsync(() => h.reg.reload(id));
    check('REG-reset-once', cleared === 1 && notices.length === 2, `cleared ${cleared}`);
  }

  // The registry passes the built-in answer to revokeGrant and allowGrant, so an Intel-like built-in plugin that can send out revokes and re-allows Chat logs through the PluginHost path; a third-party twin has no such kind
  {
    const root = fresh('chatbuiltin');
    const perms = { permissions: { characters: 'all', network: ['https://data.eve-cyno.dev'], logs: ['gamelogs', 'chatlogs'] } };
    plugin(root, 'dev.evecyno.intelb', base('dev.evecyno.intelb', { ...perms, ...startup }));
    plugin(root, 'dev.evecyno.intelx', base('dev.evecyno.intelx', { ...perms, ...startup }));
    const h = harness([root], new ScriptedPrompter([{ decision: 'allow' }]), { builtIn: id => id === 'dev.evecyno.intelb' });
    await h.reg.startAll();
    const logsOf = (i: string) => (h.grants.get(i)?.granted.logs ?? []).join();
    check('REG-chat-builtin-granted', logsOf('dev.evecyno.intelb') === 'gamelogs,chatlogs' && logsOf('dev.evecyno.intelx') === 'gamelogs', `${logsOf('dev.evecyno.intelb')} | ${logsOf('dev.evecyno.intelx')}`);
    await h.reg.revoke('dev.evecyno.intelb', 'chatlogs');
    check('REG-chat-builtin-revoke', logsOf('dev.evecyno.intelb') === 'gamelogs' && h.grants.get('dev.evecyno.intelb')?.revoked?.includes('chatlogs') === true);
    const back = await h.reg.allow('dev.evecyno.intelb', ['chatlogs']);
    check('REG-chat-builtin-allow', back === 'granted' && logsOf('dev.evecyno.intelb') === 'gamelogs,chatlogs' && h.grants.get('dev.evecyno.intelb')?.revoked?.includes('chatlogs') !== true, logsOf('dev.evecyno.intelb'));
    check('REG-chat-third-party-no-kind', await codeOf(h.reg.revoke('dev.evecyno.intelx', 'chatlogs')) === 'bad_params' && await h.reg.allow('dev.evecyno.intelx', ['chatlogs']) === 'granted' && logsOf('dev.evecyno.intelx') === 'gamelogs'); // allow of an undeclared kind changes nothing
  }
  // REG-chat-first-party (decided 2026-11-20): the registry's first-party verdict, read through the REAL installedPluginRules and
  // InstallRecords (the main.ts wiring: records.ts sourceOf, device, inode and version), reaches the grant ask, Revoke, Allow and the page namespaces. Only
  // dev.evecyno.intel installed from the official index as first-party is exempt; the negatives are another id with the same manifest and record, a folder
  // edited to another version, a private source, an official record that is not first-party, a manual copy, a dev folder and a plugin outside the installed root.
  {
    const J = (v: unknown): string => JSON.stringify(v);
    const INTEL = 'dev.evecyno.intel', MAP = 'dev.evecyno.map';
    const perms = { permissions: { characters: 'selected', network: ['https://data.eve-cyno.dev'], logs: ['chatlogs'], data: ['sde.universe'], database: { quotaMB: 8 } }, ...startup };
    const PRIVATE = { source: '0123456789abcdef', sourceUrl: 'https://plugins.example.org/index.json', sourceKeys: [{ fingerprint: 'b'.repeat(64), keyId: '0123456789ABCDEF' }] };
    // One profile: an installed root, its install records, the real rules over them, and the registry harness wired as main.ts wires it (no built-in plugin).
    const world = (scan: 'installed' | string[], io?: RecordsIO) => {
      const userData = fresh('fpdata'), installedRoot = fresh('fpinstalled');
      const records = new InstallRecords(path.join(userData, 'market', 'installed.json'), io);
      const rules = installedPluginRules({ records, installedDir: installedRoot, isBuiltIn: () => false });
      const record = (id: string, over: Partial<InstallRecord> = {}): void => {
        const idn = dirIdentity(path.join(installedRoot, id));
        if (!idn) throw new Error('no folder');
        records.set(id, { version: '1.0.0', sha256: 'a'.repeat(64), firstParty: true, dev: idn.dev, ino: idn.ino, at: new Date().toISOString(), ...over });
      };
      const asked: Record<string, string[]> = {};
      const prompter: PermissionPrompter = { ask: async r => { asked[r.plugin.id] = [...r.requested.logs]; return { decision: 'allow' }; } };
      const h = harness(scan === 'installed' ? [installedRoot] : scan, prompter, { userData, installedDir: installedRoot, sourceOf: rules.sourceOf as never, originOf: rules.originOf, builtIn: () => false });
      const logsOf = (i: string): string => (h.grants.get(i)?.granted.logs ?? []).join();
      const nsOf = (i: string): string[] => { const m = h.reg.manifestOf(i), g = h.grants.get(i); return m && g ? namespacesFor(g.granted, IMPLEMENTED, m, false, h.reg.firstPartyExempt(i)) : []; };
      return { installedRoot, records, rules, record, asked, h, logsOf, nsOf };
    };
    const official = world('installed');
    plugin(official.installedRoot, INTEL, base(INTEL, perms));
    plugin(official.installedRoot, MAP, base(MAP, perms));
    official.record(INTEL); official.record(MAP);
    await quietAsync(() => official.h.reg.startAll());
    const { h, asked, logsOf, nsOf } = official;
    check('REG-chat-first-party-verdict: the official first-party install of the listed id only', h.reg.firstPartyExempt(INTEL) === true && h.reg.firstPartyExempt(MAP) === false &&
      h.reg.firstPartyExempt('dev.evecyno.none') === false);
    check('REG-chat-first-party-asked-and-granted: chat logs asked and granted for Intel only, no database', J(asked[INTEL]) === '["chatlogs"]' && J(asked[MAP]) === '[]' &&
      logsOf(INTEL) === 'chatlogs' && logsOf(MAP) === '' && h.grants.get(INTEL)?.granted.databaseMB === 0, J({ asked, intel: logsOf(INTEL), map: logsOf(MAP) }));
    check('REG-chat-first-party-namespaces: chat and data for Intel, never db; neither for the other id', nsOf(INTEL).includes('chat') && nsOf(INTEL).includes('data') && !nsOf(INTEL).includes('db') &&
      !nsOf(MAP).includes('chat') && !nsOf(MAP).includes('data'), `${nsOf(INTEL).join()} | ${nsOf(MAP).join()}`);
    const revokedCode = await codeOf(h.reg.revoke(INTEL, 'chatlogs'));
    const revoked = revokedCode === 'ok' && logsOf(INTEL) === '' && h.grants.get(INTEL)?.revoked?.includes('chatlogs') === true;
    const back = await h.reg.allow(INTEL, ['chatlogs']);
    check('REG-chat-first-party-revoke-allow: the Chat logs row revokes and re-allows; the other id has no such kind', revoked && back === 'granted' && logsOf(INTEL) === 'chatlogs' &&
      h.grants.get(INTEL)?.revoked === undefined && await codeOf(h.reg.revoke(MAP, 'chatlogs')) === 'bad_params', `${revokedCode} ${back} ${logsOf(INTEL)}`);
    // The same folder edited to another version: the record no longer matches, so the copy is manual and the exemption ends at the next read.
    fs.writeFileSync(path.join(official.installedRoot, INTEL, 'plugin.json'), J(base(INTEL, { ...perms, version: '1.0.1' })));
    await quietAsync(() => h.reg.reload(INTEL));
    check('REG-chat-first-party-edited-version: a folder edited to another version is not exempt', h.reg.manifestOf(INTEL)?.version === '1.0.1' && h.reg.firstPartyExempt(INTEL) === false &&
      !nsOf(INTEL).includes('chat') && !nsOf(INTEL).includes('data'), `${h.reg.manifestOf(INTEL)?.version} ${nsOf(INTEL).join()}`);
    // A private source's record (never first-party), an official record that is not first-party, a manual copy (no record).
    const priv = world('installed');
    plugin(priv.installedRoot, INTEL, base(INTEL, perms));
    priv.record(INTEL, { firstParty: false, ...PRIVATE });
    await quietAsync(() => priv.h.reg.startAll());
    const notFp = world('installed');
    plugin(notFp.installedRoot, INTEL, base(INTEL, perms));
    notFp.record(INTEL, { firstParty: false });
    await quietAsync(() => notFp.h.reg.startAll());
    const manual = world('installed');
    plugin(manual.installedRoot, INTEL, base(INTEL, perms));
    await quietAsync(() => manual.h.reg.startAll());
    const out = (w: ReturnType<typeof world>) => ({ exempt: w.h.reg.firstPartyExempt(INTEL), asked: w.asked[INTEL] ?? null, logs: w.logsOf(INTEL), ns: w.nsOf(INTEL).filter(n => n === 'chat' || n === 'data') });
    const none = (o: ReturnType<typeof out>): boolean => o.exempt === false && J(o.asked) === '[]' && o.logs === '' && o.ns.length === 0;
    check('REG-chat-first-party-private-source: market source, bound to a private index: not exempt', priv.h.reg.sourceOf(INTEL) === 'market' && none(out(priv)), J(out(priv)));
    check('REG-chat-first-party-not-first-party: an official record that is not first-party: not exempt', notFp.h.reg.sourceOf(INTEL) === 'market' && none(out(notFp)), J(out(notFp)));
    check('REG-chat-first-party-manual: a manual copy (no record): not exempt', manual.h.reg.sourceOf(INTEL) === 'manual' && none(out(manual)), J(out(manual)));
    // A dev folder (strict like the installed root) while an official first-party install of the id sits unscanned in the installed root: the rules alone
    // answer from the record and the identity they are given (the installed folder's: market; the dev folder's: manual), and the registry never asks them for a
    // folder plugin. The same for a plugin from a root that is not the installed one.
    const devW = world([]);
    plugin(devW.installedRoot, INTEL, base(INTEL, perms));
    devW.record(INTEL);
    const devDir = path.join(fresh('fpdev'), 'intel-dev');
    plugin(path.dirname(devDir), 'intel-dev', base(INTEL, perms));
    const added = devW.h.reg.addPluginDir(devDir, { folder: true });
    const idOf = (dir: string) => { const st = fs.lstatSync(dir, { bigint: true }); return { strict: true, dev: st.dev, ino: st.ino }; };
    const ruleAlone = J(devW.rules.originOf(INTEL, { version: '1.0.0' }, idOf(path.join(devW.installedRoot, INTEL))));
    const ruleDev = J(devW.rules.originOf(INTEL, { version: '1.0.0' }, idOf(devDir)));
    check('REG-chat-first-party-dev-folder: a folder plugin is never exempt, whatever record the installed root holds', added.ok === true && devW.h.reg.firstPartyExempt(INTEL) === false &&
      ruleAlone === J({ source: 'market', official: true, firstParty: true }) && ruleDev === J({ source: 'manual', official: false, firstParty: false }), `${J(added)} ${ruleAlone} ${ruleDev}`);
    const otherRoot = fresh('fpother');
    const outside = world([otherRoot]);
    plugin(outside.installedRoot, INTEL, base(INTEL, perms));
    outside.record(INTEL);
    plugin(otherRoot, INTEL, base(INTEL, perms));
    await quietAsync(() => outside.h.reg.startAll());
    check('REG-chat-first-party-not-installed-root: a plugin outside the installed root is never exempt', outside.h.reg.manifestOf(INTEL) !== undefined && none(out(outside)), J(out(outside)));
    // The verdict is decided once per entry, from the install record and the identity the scan took of the folder (the files the
    // entry serves), never by an lstat at a later read. Here every lstat through the records' seam fails from a point on (a scanner holding the folder for a
    // moment): the verdict stays, and the next start's grant keeps chat logs and the user's channel picks.
    let lstatFails = false;
    const lstat = ((p: fs.PathLike, o?: fs.StatOptions) => {
      if (lstatFails) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
      return fs.lstatSync(p, o as never);
    }) as unknown as typeof fs.lstatSync;
    const held = world('installed', { lstat });
    plugin(held.installedRoot, INTEL, base(INTEL, perms));
    held.record(INTEL);
    await quietAsync(() => held.h.reg.startAll());
    const atStart = held.h.reg.firstPartyExempt(INTEL);
    let picked = 'ok';
    try { await setChatChannels(held.h.grants, INTEL, ['Alpha Intel']); } catch (e) { picked = String((e as { code?: unknown })?.code ?? e); }
    lstatFails = true;
    const whileHeld = held.h.reg.firstPartyExempt(INTEL);
    await quietAsync(async () => { await held.h.reg.stopAndWait(INTEL); await held.h.reg.activate(INTEL); });
    const hg = held.h.grants.get(INTEL), hns = held.nsOf(INTEL);
    lstatFails = false;
    check('REG-chat-first-party-once: an lstat of the folder that fails after the scan changes neither the verdict nor the next start\'s grant (chat logs and the picks stay)',
      atStart && picked === 'ok' && whileHeld && held.h.reg.state(INTEL) === 'running' && (hg?.granted.logs ?? []).includes('chatlogs') && J(hg?.chatChannels) === '["Alpha Intel"]' &&
      hns.includes('chat') && hns.includes('data'), J({ atStart, picked, whileHeld, state: held.h.reg.state(INTEL), logs: hg?.granted.logs ?? null, picks: hg?.chatChannels ?? null, ns: hns }));
    // The same version in another folder: the recorded one moved aside (kept, so the copy cannot get its inode) and a copy put in its place. The record names
    // the folder that was moved, so the entry registered for the copy is not exempt.
    const repl = world('installed');
    plugin(repl.installedRoot, INTEL, base(INTEL, perms));
    repl.record(INTEL);
    await quietAsync(() => repl.h.reg.startAll());
    const wasExempt = repl.h.reg.firstPartyExempt(INTEL);
    fs.renameSync(path.join(repl.installedRoot, INTEL), path.join(fresh('fpaside'), INTEL));
    plugin(repl.installedRoot, INTEL, base(INTEL, perms));
    await quietAsync(() => repl.h.reg.reload(INTEL));
    check('REG-chat-first-party-replaced-folder: a copy at the recorded version in place of the recorded folder is not exempt', wasExempt && repl.h.reg.manifestOf(INTEL)?.version === '1.0.0' &&
      repl.h.reg.firstPartyExempt(INTEL) === false && !repl.nsOf(INTEL).includes('chat') && !repl.nsOf(INTEL).includes('data'), `${wasExempt} ${repl.h.reg.firstPartyExempt(INTEL)} ${repl.nsOf(INTEL).join()}`);

    // REG-industry (decided 2026-12-02): dev.evecyno.industry gets the same verdict as Intel, through the same real rules and
    // records, and with it `data` for market.hubs. Every copy that is not the official first-party install (another version, a manual or private copy, a record that
    // is not first-party, a dev folder, another folder, another device, a root that is not the installed one) gets neither. `db` never, with a database grant asked.
    const INDUSTRY = 'dev.evecyno.industry';
    const iPerms = { permissions: { characters: 'selected', esi: ['esi-skills.read_skills.v1'], data: ['market.hubs'], database: { quotaMB: 8 } }, ...startup };
    const industryWorld = async (over?: Partial<InstallRecord> | 'none'): Promise<ReturnType<typeof world>> => {
      const w = world('installed');
      plugin(w.installedRoot, INDUSTRY, base(INDUSTRY, iPerms));
      if (over !== 'none') w.record(INDUSTRY, over);
      await quietAsync(() => w.h.reg.startAll());
      return w;
    };
    const identity = (w: ReturnType<typeof world>) => { const idn = dirIdentity(path.join(w.installedRoot, INDUSTRY)); if (!idn) throw new Error('no folder'); return idn; };
    const iOut = (w: ReturnType<typeof world>) => ({ exempt: w.h.reg.firstPartyExempt(INDUSTRY), ns: w.nsOf(INDUSTRY), started: w.h.reg.manifestOf(INDUSTRY) !== undefined });
    const iNone = (o: ReturnType<typeof iOut>): boolean => o.started && o.exempt === false && !o.ns.includes('data') && !o.ns.includes('db');
    const iOfficial = await industryWorld();
    const io = iOut(iOfficial);
    check('REG-industry-first-party-verdict: the official first-party install of dev.evecyno.industry is exempt', io.exempt === true, J(io));
    const edited = await industryWorld({ version: '0.9.0' });
    check('REG-industry-edited-version: a record at another version than the scanned manifest: not exempt', iNone(iOut(edited)), J(iOut(edited)));
    const iManual = await industryWorld('none');
    check('REG-industry-manual: a sideloaded copy (no record): not exempt', iManual.h.reg.sourceOf(INDUSTRY) === 'manual' && iNone(iOut(iManual)), J(iOut(iManual)));
    const iPriv = await industryWorld({ firstParty: false, ...PRIVATE });
    check('REG-industry-private-source: a record bound to a private index: not exempt', iPriv.h.reg.sourceOf(INDUSTRY) === 'market' && iNone(iOut(iPriv)), J(iOut(iPriv)));
    const iNotFp = await industryWorld({ firstParty: false });
    check('REG-industry-not-first-party: an official record that is not first-party: not exempt', iNotFp.h.reg.sourceOf(INDUSTRY) === 'market' && iNone(iOut(iNotFp)), J(iOut(iNotFp)));
    const iDev = world([]);
    plugin(iDev.installedRoot, INDUSTRY, base(INDUSTRY, iPerms));
    iDev.record(INDUSTRY);
    const iDevDir = path.join(fresh('fpdev'), 'industry-dev');
    plugin(path.dirname(iDevDir), 'industry-dev', base(INDUSTRY, iPerms));
    const iAdded = iDev.h.reg.addPluginDir(iDevDir, { folder: true });
    const iRuleAlone = J(iDev.rules.originOf(INDUSTRY, { version: '1.0.0' }, idOf(path.join(iDev.installedRoot, INDUSTRY))));
    const iRuleDev = J(iDev.rules.originOf(INDUSTRY, { version: '1.0.0' }, idOf(iDevDir)));
    check('REG-industry-dev-folder: the same id from a dev folder is never exempt, whatever record the installed root holds', iAdded.ok === true && iDev.h.reg.firstPartyExempt(INDUSTRY) === false &&
      !iDev.nsOf(INDUSTRY).includes('data') && iRuleAlone === J({ source: 'market', official: true, firstParty: true }) && iRuleDev === J({ source: 'manual', official: false, firstParty: false }), `${J(iAdded)} ${J(iOut(iDev))} ${iRuleAlone} ${iRuleDev}`);
    const iReplaced = world('installed');
    plugin(iReplaced.installedRoot, INDUSTRY, base(INDUSTRY, iPerms));
    iReplaced.record(INDUSTRY, { ino: String(BigInt(identity(iReplaced).ino) + 1n) });
    await quietAsync(() => iReplaced.h.reg.startAll());
    check('REG-industry-replaced-folder: a record that names another inode: not exempt', iNone(iOut(iReplaced)), J(iOut(iReplaced)));
    const iDevice = world('installed');
    plugin(iDevice.installedRoot, INDUSTRY, base(INDUSTRY, iPerms));
    iDevice.record(INDUSTRY, { dev: String(BigInt(identity(iDevice).dev) + 1n) });
    await quietAsync(() => iDevice.h.reg.startAll());
    check('REG-industry-device: a record that names another device: not exempt', iNone(iOut(iDevice)), J(iOut(iDevice)));
    const iOtherRoot = fresh('fpother');
    const iOutside = world([iOtherRoot]);
    plugin(iOutside.installedRoot, INDUSTRY, base(INDUSTRY, iPerms));
    iOutside.record(INDUSTRY);
    plugin(iOtherRoot, INDUSTRY, base(INDUSTRY, iPerms));
    await quietAsync(() => iOutside.h.reg.startAll());
    check('REG-industry-not-installed-root: the same id from a root that is not the installed one (bundled or fixture, not strict) is never exempt', iNone(iOut(iOutside)), J(iOut(iOutside)));
    const negatives = [edited, iManual, iPriv, iNotFp, iReplaced, iDevice, iOutside];
    check('REG-industry-data-hubs-only-when-exempt: data (market.hubs) for the official install only, never db (database asked in the manifest)',
      io.ns.includes('data') && !io.ns.includes('db') && iOfficial.h.grants.get(INDUSTRY)?.granted.databaseMB === 0 &&
      negatives.every(w => !w.nsOf(INDUSTRY).includes('data') && !w.nsOf(INDUSTRY).includes('db')) && !iDev.nsOf(INDUSTRY).includes('db'),
      J({ official: io.ns, negatives: negatives.map(w => w.nsOf(INDUSTRY)) }));
    // REG-thera (decided 2026-12-19): dev.evecyno.thera is listed; only the official first-party install is exempt, a sideloaded copy or a dev folder never.
    const THERA = 'dev.evecyno.thera';
    const tPerms = { ...startup };
    const theraWorld = async (over?: Partial<InstallRecord> | 'none'): Promise<ReturnType<typeof world>> => {
      const w = world('installed');
      plugin(w.installedRoot, THERA, base(THERA, tPerms));
      if (over !== 'none') w.record(THERA, over);
      await quietAsync(() => w.h.reg.startAll());
      return w;
    };
    const tOfficial = await theraWorld();
    check('REG-thera-first-party-verdict: the official first-party install of dev.evecyno.thera is exempt', tOfficial.h.reg.firstPartyExempt(THERA) === true, J({ started: tOfficial.h.reg.manifestOf(THERA) !== undefined, ex: tOfficial.h.reg.firstPartyExempt(THERA) }));
    const tManual = await theraWorld('none');
    check('REG-thera-manual: a sideloaded copy (no record) is not first-party', tManual.h.reg.sourceOf(THERA) === 'manual' && tManual.h.reg.firstPartyExempt(THERA) === false);
    const tNotFp = await theraWorld({ firstParty: false });
    check('REG-thera-not-first-party: an official record that is not first-party is not exempt', tNotFp.h.reg.firstPartyExempt(THERA) === false);
    const tDev = world([]);
    plugin(tDev.installedRoot, THERA, base(THERA, tPerms));
    tDev.record(THERA);
    const tDevDir = path.join(fresh('fpdev'), 'thera-dev');
    plugin(path.dirname(tDevDir), 'thera-dev', base(THERA, tPerms));
    const tAdded = tDev.h.reg.addPluginDir(tDevDir, { folder: true });
    check('REG-thera-dev-folder: the same id from a dev folder is never exempt', tAdded.ok === true && tDev.h.reg.firstPartyExempt(THERA) === false);
  }
  // ---- revoke and allow through the registry ---------------------------------------------------------------------------------------
  {
    const SC = 'esi-skills.read_skills.v1';
    const root = fresh('revoke');
    const perms = { permissions: { characters: 'all', esi: [SC], network: ['https://data.eve-cyno.dev'] } };
    plugin(root, 'dev.evecyno.rv', base('dev.evecyno.rv', { ...perms, ...startup }));
    plugin(root, 'dev.evecyno.rvstop', base('dev.evecyno.rvstop', { ...perms, activationEvents: ['onCommand:go'], contributes: { commands: [{ id: 'go', title: 'Go' }] } }));
    plugin(root, 'dev.evecyno.rvbg', base('dev.evecyno.rvbg', { ...startup, background: true, permissions: { network: ['https://data.eve-cyno.dev'] } }));
    const prompter = new ScriptedPrompter([{ decision: 'allow' }]);
    let t = 0;
    const idle = new IdleTracker(() => t);
    const h = harness([root], prompter, { idle });
    await h.reg.startAll();
    const id = 'dev.evecyno.rv';
    const startsOf = (i: string) => h.runtime.starts.filter(x => x === i).length;
    const lastSpec = (i: string) => h.runtime.specs.filter(x => x.id === i).at(-1)!;
    check('REG-revoke-setup', startsOf(id) === 1 && grantedNamespaces(lastSpec(id).granted).includes('esi') && h.reg.state(id) === 'running');
    const asked = prompter.calls;
    // REG-revoke-reloads-running: reloads once; the esi namespace is absent after it, and nothing is asked
    await h.reg.revoke(id, 'esi');
    check('REG-revoke-reloads-running', startsOf(id) === 2 && h.reg.state(id) === 'running' && !grantedNamespaces(lastSpec(id).granted).includes('esi') && grantedNamespaces(lastSpec(id).granted).includes('characters')
      && prompter.calls === asked && lastSpec(id).granted.network.length === 1 && lastSpec(id).granted.esi.length === 0, `${startsOf(id)} starts`);
    // a stopped plugin is not started by a revoke; its next start has the narrowed grant
    const stopId = 'dev.evecyno.rvstop';
    await h.reg.activate(stopId, { command: 'go' });
    h.reg.stop(stopId);
    const before = startsOf(stopId);
    await h.reg.revoke(stopId, 'network');
    check('REG-revoke-stopped-no-start', startsOf(stopId) === before && h.reg.state(stopId) === 'stopped');
    await h.reg.activate(stopId, { command: 'go' });
    check('REG-revoke-stopped-next-start', lastSpec(stopId).granted.network.length === 0 && prompter.calls === asked);
    check('REG-revoke-bad', await codeOf(h.reg.revoke(id, 'ai')) === 'bad_params' && await codeOf(h.reg.revoke(id, 'x' as never)) === 'bad_params' && await codeOf(h.reg.revoke('dev.evecyno.nope', 'esi')) === 'not_found' && startsOf(id) === 2);
    // REG-background-revoked: the plugin suspends when its view closes
    const bg = 'dev.evecyno.rvbg';
    t = IDLE_MS;
    check('REG-background-kept', !h.reg.suspendIdle(idle, () => false, () => false).includes(bg) && h.reg.snapshot().find(x => x.id === bg)?.background === true);
    const bgStarts = startsOf(bg);
    await h.reg.revoke(bg, 'background');
    t += IDLE_MS;
    const got = h.reg.suspendIdle(idle, () => false, () => false);
    check('REG-background-revoked', got.includes(bg) && h.reg.state(bg) === 'suspended' && startsOf(bg) === bgStarts && h.reg.snapshot().find(x => x.id === bg)?.background === false, got.join());
    // REG-allow: Deny keeps the plugin running with the part still revoked; Allow grants it and reloads once
    const deny: PermissionPrompter = { ask: async () => ({ decision: 'deny' }) };
    const h2 = harness([root], new ScriptedPrompter([{ decision: 'allow' }]));
    await h2.reg.startAll();
    await h2.reg.revoke(id, 'network');
    const n0 = h2.runtime.starts.filter(x => x === id).length;
    (h2.reg as unknown as { deps: { prompter: PermissionPrompter } }).deps.prompter = deny;
    const kept = await h2.reg.allow(id, ['network']);
    check('REG-allow-deny-keeps-running', kept === 'kept' && h2.reg.state(id) === 'running' && h2.reg.disabledBy(id) === undefined && h2.runtime.starts.filter(x => x === id).length === n0
      && JSON.stringify(h2.grants.get(id)?.revoked) === '["network"]' && h2.grants.get(id)?.deniedVersion === undefined);
    (h2.reg as unknown as { deps: { prompter: PermissionPrompter } }).deps.prompter = new ScriptedPrompter([{ decision: 'allow' }]);
    const back = await h2.reg.allow(id, ['network']);
    const spec2 = h2.runtime.specs.filter(x => x.id === id).at(-1)!;
    check('REG-allow-reloads', back === 'granted' && h2.runtime.starts.filter(x => x === id).length === n0 + 1 && spec2.granted.network.length === 1 && h2.grants.get(id)?.revoked === undefined);
    check('REG-allow-bad', await codeOf(h2.reg.allow(id, ['x' as never])) === 'bad_params' && await codeOf(h2.reg.allow(id, 'network' as never)) === 'bad_params' && await codeOf(h2.reg.allow('dev.evecyno.nope', ['esi'])) === 'not_found');
  }

  // REG-revoke-characters-stops-first: the page is stopped before the data is wiped, so nothing it writes during the clear survives
  {
    const root = fresh('revstop');
    plugin(root, 'dev.evecyno.rs', base('dev.evecyno.rs', { permissions: { characters: 'all' }, activationEvents: ['onStartup'] }));
    const id = 'dev.evecyno.rs';
    const order: string[] = [];
    let pageStore: string[] = ['seed'];
    let hh: ReturnType<typeof harness>;
    const wipeHook = async (pid: string, prompted: boolean): Promise<void> => {
      const live = hh.runtime.ready.has(pid);
      order.push(`wipe:${live ? 'live' : 'stopped'}:${prompted}`);
      if (live) pageStore.push('written-during-wipe'); // a live page could still write while the clear is awaited
      await tick();
      pageStore = pageStore.filter(x => x === 'seed'); // the clear: keeps what the permission reset's filter keeps
    };
    hh = harness([root], new ScriptedPrompter([{ decision: 'allow' }]), { resetPlugin: wipeHook });
    await hh.reg.startAll();
    const stopsBefore = hh.runtime.stops.length;
    await hh.reg.revoke(id, 'characters');
    check('REG-revoke-characters-stops-first', order.join() === 'wipe:stopped:true' && hh.runtime.stops.length > stopsBefore && !pageStore.includes('written-during-wipe')
      && hh.reg.state(id) === 'running' && hh.runtime.specs.at(-1)!.granted.characters === 'none', `${order.join()} ${hh.reg.state(id)}`);
    // a plugin that is not running is wiped without a stop, and not started
    hh.reg.stop(id);
    const starts = hh.runtime.starts.length;
    order.length = 0;
    await hh.reg.allow(id, ['characters']); // nothing revoked of it now? it is revoked: asks (scripted allow); the wipe runs only on `reset`
    check('REG-allow-restarts-running-not-stopped', hh.runtime.starts.length === starts && hh.reg.state(id) === 'stopped', `${hh.runtime.starts.length - starts}`);
    // a failed reload does not fail the revoke
    const root2 = fresh('revfail');
    const d2 = plugin(root2, 'dev.evecyno.rf', base('dev.evecyno.rf', { permissions: { characters: 'all', network: ['https://data.eve-cyno.dev'] }, activationEvents: ['onStartup'] }));
    const h3 = harness([root2]);
    await h3.reg.startAll();
    fs.writeFileSync(path.join(d2, 'plugin.json'), '{ not json');
    const rc = await quietAsync(() => codeOf(h3.reg.revoke('dev.evecyno.rf', 'network')));
    check('REG-revoke-reload-failure-resolves', rc === 'ok' && JSON.stringify(h3.grants.get('dev.evecyno.rf')?.revoked) === '["network"]', rc);
  }

  // ---- revoke and wipe order -----------------------------------------------------------------------------------------------------------
  {
    // The wipe waits until the page is destroyed (not only asked to close): a write its unload handler makes must not survive.
    const root = fresh('revclose');
    const perms = { permissions: { characters: 'all' }, ...startup };
    plugin(root, 'dev.evecyno.rc', base('dev.evecyno.rc', perms));
    const id = 'dev.evecyno.rc';
    const order: string[] = [];
    let pageStore: string[] = ['seed'];
    let hh: ReturnType<typeof harness>;
    const wipeHook = async (pid: string, prompted: boolean): Promise<void> => {
      order.push(`wipe:${hh.runtime.closing.has(pid) ? 'closing' : 'closed'}:${prompted}`);
      await tick();
      pageStore = pageStore.filter(x => x === 'seed');
    };
    hh = harness([root], new ScriptedPrompter([{ decision: 'allow' }]), { resetPlugin: wipeHook });
    await hh.reg.startAll();
    hh.runtime.closeMs = 25;
    hh.runtime.onUnload = () => pageStore.push('unload-write');
    await hh.reg.revoke(id, 'characters');
    check('REG-revoke-waits-for-page-destroyed', order.join() === 'wipe:closed:true' && !pageStore.includes('unload-write') && hh.reg.state(id) === 'running', `${order.join()} ${pageStore.join()}`);
    // the permission reset path (an update that lets a name-seeing plugin send data out) waits as well
    const root2 = fresh('a5close');
    const id2 = 'dev.evecyno.ac';
    const dir2 = plugin(root2, id2, base(id2, { permissions: { overlays: true }, ...startup }));
    const order2: string[] = [];
    let store2: string[] = ['seed'];
    const h2 = harness([root2], new ScriptedPrompter([{ decision: 'allow' }]), { resetPlugin: async (pid) => { order2.push(h2.runtime.closing.has(pid) ? 'closing' : 'closed'); await tick(); store2 = store2.filter(x => x === 'seed'); } });
    await quietAsync(() => h2.reg.startAll());
    h2.runtime.closeMs = 25;
    h2.runtime.onUnload = () => store2.push('unload-write');
    const decl = { id: 'test.echo', version: '1.0.0', methods: { echo: { params: { type: 'object' }, result: { type: 'object' } } } };
    fs.writeFileSync(path.join(dir2, 'plugin.json'), JSON.stringify(base(id2, { version: '2.0.0', permissions: { overlays: true }, contributes: { services: [decl] }, ...startup })));
    await quietAsync(() => h2.reg.reload(id2));
    check('REG-a5-waits-for-page-destroyed', order2.join() === 'closed' && !store2.includes('unload-write') && h2.reg.state(id2) === 'running', `${order2.join()} ${store2.join()}`);
  }
  {
    // whenDestroyed: resolves on `destroyed`, at once when it already is, and after the bound when it never comes
    const ee = new EventEmitter() as EventEmitter & { isDestroyed(): boolean };
    let gone = false;
    ee.isDestroyed = () => gone;
    let done = false;
    const p = whenDestroyed(ee, 60_000).then(() => { done = true; });
    await tick();
    const before = done;
    gone = true; ee.emit('destroyed'); await p;
    check('WD-destroyed', !before && done && ee.listenerCount('destroyed') === 0);
    await whenDestroyed(ee, 60_000);
    check('WD-already-destroyed', true);
    const stuck = new EventEmitter() as EventEmitter & { isDestroyed(): boolean };
    stuck.isDestroyed = () => false;
    const t0 = Date.now();
    await quietAsync(() => whenDestroyed(stuck, 40));
    check('WD-bounded', Date.now() - t0 >= 30 && Date.now() - t0 < 5000 && stuck.listenerCount('destroyed') === 0);
  }
  {
    // A wipe that fails after the page was stopped: the old grant stands, the plugin is started again (revoke and Allow), the failure is not silent
    const root = fresh('wipefail');
    const id = 'dev.evecyno.wf';
    plugin(root, id, base(id, { permissions: { characters: 'all', overlays: true, network: ['https://data.eve-cyno.dev'] }, ...startup }));
    let failWipe = true;
    const h = harness([root], new ScriptedPrompter([{ decision: 'allow' }]), { resetPlugin: async () => { if (failWipe) throw new Error('disk'); } });
    await h.reg.startAll();
    const starts = () => h.runtime.starts.filter(x => x === id).length;
    const s0 = starts();
    const rc = await quietAsync(() => codeOf(h.reg.revoke(id, 'characters')));
    check('REG-revoke-wipe-fails-restarts', rc !== 'ok' && h.grants.get(id)?.revoked === undefined && h.reg.state(id) === 'running' && starts() === s0 + 1, `${rc} ${h.reg.state(id)} ${starts() - s0}`);
    // Allow that takes the permission reset stops the page first, wipes while it is stopped and starts it once
    failWipe = false;
    await h.reg.revoke(id, 'network');
    const order: string[] = [];
    (h.reg as unknown as { deps: { resetPlugin: (id: string, p: boolean) => Promise<void> } }).deps.resetPlugin = async (pid) => { order.push(h.runtime.ready.has(pid) ? 'wipe:live' : 'wipe:stopped'); };
    (h.reg as unknown as { deps: { prompter: PermissionPrompter } }).deps.prompter = new ScriptedPrompter([{ decision: 'allow' }]);
    const stops0 = h.runtime.stops.length, s1 = starts();
    const back = await h.reg.allow(id, ['network']);
    check('REG-allow-reset-teardown-order', back === 'granted' && order.join() === 'wipe:stopped' && h.runtime.stops.length > stops0 && starts() === s1 + 1 && h.reg.state(id) === 'running', `${back} ${order.join()} ${starts() - s1}`);
    // Allow whose reset fails after the stop: kept, and the plugin runs again
    await h.reg.revoke(id, 'network');
    (h.reg as unknown as { deps: { resetPlugin: (id: string, p: boolean) => Promise<void> } }).deps.resetPlugin = async () => { throw new Error('disk'); };
    (h.reg as unknown as { deps: { prompter: PermissionPrompter } }).deps.prompter = new ScriptedPrompter([{ decision: 'allow' }]);
    const s2 = starts();
    const kept = await quietAsync(() => h.reg.allow(id, ['network']));
    check('REG-allow-wipe-fails-restarts', kept === 'kept' && JSON.stringify(h.grants.get(id)?.revoked) === '["network"]' && h.reg.state(id) === 'running' && starts() === s2 + 1, `${kept} ${h.reg.state(id)} ${starts() - s2}`);
  }

  {
    // A revoke the permissions file cannot keep (a write that throws, or grants.json busy for the whole read at start) is refused
    // `unavailable` before the teardown, the wipe and the reload; the record is unchanged and the registry tells the host once per refusal.
    const root = fresh('revnotsaved');
    const id = 'dev.evecyno.ns';
    plugin(root, id, base(id, { permissions: { characters: 'all', network: ['https://data.eve-cyno.dev'] }, ...startup }));
    const run = async (label: string, io: ConstructorParameters<typeof GrantStore>[1], arm: () => void): Promise<void> => {
      let wipes = 0;
      const told: string[] = [];
      const h = harness([root], new ScriptedPrompter([{ decision: 'allow' }]), { resetPlugin: async () => { wipes++; }, grantsIo: io, notSaved: pid => told.push(pid) });
      await quietAsync(() => h.reg.startAll());
      const starts = () => h.runtime.starts.filter(x => x === id).length;
      const s0 = starts(), stops0 = h.runtime.stops.length, w0 = wipes, rec0 = h.grants.get(id) === undefined ? undefined : JSON.stringify(h.grants.get(id));
      arm();
      const rc = [await quietAsync(() => codeOf(h.reg.revoke(id, 'characters'))), await quietAsync(() => codeOf(h.reg.revoke(id, 'network')))];
      check(label, rec0 !== undefined && h.reg.state(id) === 'running' && rc.join() === 'unavailable,unavailable' && wipes === w0 && starts() === s0 && h.runtime.stops.length === stops0
        && JSON.stringify(h.grants.get(id)) === rec0 && told.length === 2 && told.every(x => x === id), `${rc.join()} wipes+${wipes - w0} starts+${starts() - s0} stops+${h.runtime.stops.length - stops0} told=${told.length}`);
    };
    let fail = false;
    await run('REG-revoke-write-fails-refused', { readFileSync: (f, e) => fs.readFileSync(f, e), write: (f, d) => { if (fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); fs.writeFileSync(f, d); } }, () => { fail = true; });
    await run('REG-revoke-busy-refused', { win32: true, sleep: () => {}, readFileSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } }, () => {});
  }

  {
    // permissions.request through the wiring the plugin host uses (permissionsDeps) and the real registry, with a prompter that hangs.
    // Two calls back to back, each with its own gesture: the first asks and spends its credit; the second sees the first in the plugin's grant queue and is
    // rate_limited with its credit kept. The credits spent are the store handed in as mainCredits. A prompt of the plugin on screen (promptOpen) counts as open too.
    const IMG = 'https://images.evetech.net';
    const root = fresh('optreq');
    const id = 'dev.evecyno.oq';
    plugin(root, id, base(id, { engines: { 'eve-cyno-api': '^1.17' }, permissions: { optional: { network: [IMG] } }, ...startup }));
    const asks: string[] = [];
    let release: (a: Answer) => void = () => {};
    let hang = false;
    const prompter: PermissionPrompter = { ask: a => { asks.push(String(a.by)); return hang ? new Promise<Answer>(r => { release = r; }) : Promise.resolve({ decision: 'allow', declined: { network: [IMG] } }); } };
    const h = harness([root], prompter);
    await h.reg.startAll();
    const credits = new GestureCredits();
    let promptOpen = false;
    const d = new Dispatcher();
    registerPermissionsMethods(d, permissionsDeps({ mainCredits: () => credits, grants: h.grants, registry: h.reg, promptOpen: () => promptOpen }));
    const ctx = () => ({ manifest: h.reg.manifestOf(id)!, granted: h.grants.get(id)!.granted, cynod: new FakeCynod([]), emit: () => {} });
    const running = h.reg.state(id) === 'running' && asks.length === 1;
    asks.length = 0;
    hang = true;
    credits.grant(id); credits.grant(id);
    const first = d.dispatch(ctx(), { id: 1, method: 'permissions.request', params: { network: [IMG] } });
    const second = await d.dispatch(ctx(), { id: 2, method: 'permissions.request', params: { network: [IMG] } });
    await ticks();
    const oneLeft = credits.consume(id) && !credits.has(id);
    check('L-perm-request-twice: through the host wiring and the real registry, a second request while the first is asked is rate_limited; one credit of mainCredits is spent, the other kept',
      running && second.error?.code === 'rate_limited' && asks.join() === 'plugin' && oneLeft, `${running} ${JSON.stringify(second)} ${asks.join()} ${oneLeft}`);
    release({ decision: 'deny' });
    const firstReply = await first;
    hang = false;
    promptOpen = true;
    credits.grant(id);
    const shown = await d.dispatch(ctx(), { id: 3, method: 'permissions.request', params: { network: [IMG] } });
    check('L-perm-request-prompt-open: a prompt of the plugin on screen or queued (promptOpen) is an open question too: rate_limited, the credit kept',
      firstReply.result === 'declined' && shown.error?.code === 'rate_limited' && credits.has(id) && asks.length === 1, `${JSON.stringify(firstReply)} ${JSON.stringify(shown)} ${asks.length}`);
  }

  {
    // A change of the localNetwork switch alone (the origins stay as they were) restarts the page and its proxy, both ways, and the proxy
    // factory gets the manifest, whose item decides between off and none.
    const NAS = 'http://192.168.1.10:8080', id = 'dev.evecyno.lanflag', root = fresh('lanflag');
    let turned: { localNetwork?: true } = {}; // the install leaves the switch off
    plugin(root, id, base(id, { engines: { 'eve-cyno-api': '^1.36' }, permissions: { network: [NAS], localNetwork: true }, ...startup }));
    const h = harness([root], { ask: async () => ({ decision: 'allow', turnedOn: turned }) });
    await h.reg.startAll();
    const args = () => h.factoryArgs.map(a => { const g = a as { network: string[]; flags: { localNetwork?: boolean } }; return `${g.network.join()}:${String(g.flags.localNetwork)}`; });
    const counts = () => `${h.made.length}/${h.made.filter(p => p.stopped > 0).length}/${h.runtime.starts.filter(x => x === id).length}/${h.running()}`;
    const c0 = counts();
    turned = { localNetwork: true };
    await h.reg.allowOptional(id, { localNetwork: true }, 'user');
    const c1 = counts();
    await h.reg.declineOptional(id, { localNetwork: true });
    const c2 = counts();
    check('L-lan-flag-restart: turning localNetwork on, then off, stops the proxy and starts the page and a new proxy each time',
      c0 === '1/0/1/1' && c1 === '2/1/2/1' && c2 === '3/2/3/1' && h.reg.state(id) === 'running' && args().join(' ') === [false, true, false].map(x => `${NAS}:${x}`).join(' '), `${c0} ${c1} ${c2} ${args().join(' ')}`);
    check('L-lan-factory-manifest: the proxy factory gets the manifest of the plugin it starts',
      h.factoryManifests.length === 3 && h.factoryManifests.every(m => (m as { id?: string } | undefined)?.id === id), JSON.stringify(h.factoryManifests.map(m => (m as { id?: string } | undefined)?.id)));
  }

  {
    // Optional permissions: the registry side of a Privacy switch and of permissions.request. An allowed item restarts a running plugin
    // with it and a declined one without it; `by` reaches the prompt as the caller named it; a plugin the marketplace revoked is asked nothing; a decline
    // the permissions file cannot keep is refused and heard; a reset that fails after the stop starts the plugin again.
    const IMG = 'https://images.evetech.net', DATA = 'https://data.eve-cyno.dev';
    const optMan = (id: string, perms: Over): Over => base(id, { engines: { 'eve-cyno-api': '^1.17' }, permissions: perms, ...startup });
    const asks: string[] = [];
    let answer: Answer = { decision: 'allow', declined: { network: [IMG], notifications: true } };
    const prompter: PermissionPrompter = { ask: async a => { asks.push(`${String(a.by)}:${String(a.optionalOnly === true)}`); return answer; } };
    const startsOf = (h: ReturnType<typeof harness>, id: string): number => h.runtime.starts.filter(x => x === id).length;
    const specOf = (h: ReturnType<typeof harness>, id: string) => h.runtime.specs.filter(x => x.id === id).at(-1)!;

    const root = fresh('optallow');
    const id = 'dev.evecyno.oa';
    plugin(root, id, optMan(id, { network: [DATA], optional: { network: [IMG], notifications: true } }));
    const h = harness([root], prompter);
    await h.reg.startAll();
    const installed = h.reg.state(id) === 'running' && !specOf(h, id).granted.network.includes(IMG) && JSON.stringify(h.grants.get(id)?.declined) === JSON.stringify({ network: [IMG], notifications: true });
    asks.length = 0;
    answer = { decision: 'allow' };
    const s0 = startsOf(h, id);
    const r = await h.reg.allowOptional(id, { network: [IMG] }, 'user');
    check('L-opt-allow-restarts: an allowed item restarts the running plugin once with it; `by` reaches the prompt as the caller named it', installed && r === 'granted' && startsOf(h, id) === s0 + 1
      && specOf(h, id).granted.network.includes(IMG) && JSON.stringify(h.grants.get(id)?.declined) === '{"notifications":true}' && asks.join() === 'user:true', `${installed} ${r} ${startsOf(h, id) - s0} ${asks.join()}`);
    asks.length = 0;
    const s1 = startsOf(h, id);
    const again = await h.reg.allowOptional(id, { network: [IMG] }, 'plugin');
    answer = { decision: 'deny' };
    const no = await h.reg.allowOptional(id, { notifications: true }, 'plugin');
    check('L-opt-allow-unchanged-no-restart: an item granted already asks nothing; a No keeps the plugin running as it was', again === 'granted' && no === 'kept' && startsOf(h, id) === s1
      && asks.join() === 'plugin:true' && h.reg.state(id) === 'running' && JSON.stringify(h.grants.get(id)?.declined) === '{"notifications":true}', `${again} ${no} ${startsOf(h, id) - s1} ${asks.join()}`);
    const s2 = startsOf(h, id);
    await h.reg.declineOptional(id, { network: [IMG] });
    check('L-opt-decline-restarts: a declined item leaves the grant and the running plugin restarts once without it', startsOf(h, id) === s2 + 1 && h.reg.state(id) === 'running'
      && JSON.stringify(specOf(h, id).granted.network) === JSON.stringify([DATA]) && JSON.stringify(h.grants.get(id)?.declined) === JSON.stringify({ network: [IMG], notifications: true }), `${startsOf(h, id) - s2}`);
    // a stopped plugin is not started by either
    h.reg.stop(id);
    answer = { decision: 'allow' };
    const s3 = startsOf(h, id);
    const stoppedAllow = await h.reg.allowOptional(id, { network: [IMG] }, 'user');
    await h.reg.declineOptional(id, { notifications: true });
    check('L-opt-stopped-not-started', stoppedAllow === 'granted' && startsOf(h, id) === s3 && h.reg.state(id) === 'stopped', `${stoppedAllow} ${startsOf(h, id) - s3} ${h.reg.state(id)}`);
    const bads = [
      await codeOf(h.reg.allowOptional(id, { network: [DATA] }, 'user')), await codeOf(h.reg.declineOptional(id, { network: [DATA] })), await codeOf(h.reg.declineOptional(id, {})),
      await codeOf(h.reg.allowOptional(id, { network: [IMG] }, 'page' as never)),
    ];
    check('L-opt-bad: a required item, an empty set and an unknown asker are bad_params; an unknown plugin is not_found',
      bads.join() === 'bad_params,bad_params,bad_params,bad_params' && await codeOf(h.reg.allowOptional('dev.evecyno.nope', { network: [IMG] }, 'user')) === 'not_found'
        && await codeOf(h.reg.declineOptional('dev.evecyno.nope', { network: [IMG] })) === 'not_found', bads.join());

    // A plugin the marketplace revoked is asked nothing; switching an item off still works (it takes a way out away, as revoke does) and starts nothing
    const root3 = fresh('optrv');
    const id3 = 'dev.evecyno.or';
    plugin(root3, id3, optMan(id3, { optional: { network: [IMG], notifications: true } }));
    let rv = false;
    answer = { decision: 'allow' };
    const h3 = harness([root3], prompter, { revoked: () => rv });
    await quietAsync(() => h3.reg.startAll());
    rv = true;
    quiet(() => h3.reg.applyRevocations());
    asks.length = 0;
    const rec3 = JSON.stringify(h3.grants.get(id3));
    const s30 = startsOf(h3, id3);
    const c3 = await quietAsync(() => codeOf(h3.reg.allowOptional(id3, { network: [IMG] }, 'user')));
    const unchanged3 = JSON.stringify(h3.grants.get(id3)) === rec3;
    const off3 = await quietAsync(() => codeOf(h3.reg.declineOptional(id3, { notifications: true })));
    check('L-opt-revoked-refused: allowing is not_permitted and asks nothing; switching off works and starts nothing', c3 === 'not_permitted' && asks.length === 0 && unchanged3 && off3 === 'ok'
      && h3.grants.get(id3)?.granted.flags.notifications !== true && h3.reg.disabledBy(id3) === 'revoked' && startsOf(h3, id3) === s30, `${c3} ${asks.join()} ${unchanged3} ${off3} ${h3.reg.disabledBy(id3)}`);

    // A decline the permissions file cannot keep is refused `unavailable`, changes nothing, restarts nothing, and the host hears it
    const root4 = fresh('optns');
    const id4 = 'dev.evecyno.on';
    plugin(root4, id4, optMan(id4, { optional: { network: [IMG] } }));
    let fail = false;
    const told: string[] = [];
    const h4 = harness([root4], prompter, { notSaved: pid => told.push(pid),
      grantsIo: { readFileSync: (f, e) => fs.readFileSync(f, e), write: (f, d) => { if (fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); fs.writeFileSync(f, d); } } });
    await quietAsync(() => h4.reg.startAll());
    const rec4 = JSON.stringify(h4.grants.get(id4));
    const s40 = startsOf(h4, id4), stops40 = h4.runtime.stops.length;
    fail = true;
    const c4 = await quietAsync(() => codeOf(h4.reg.declineOptional(id4, { network: [IMG] })));
    fail = false;
    check('L-opt-not-saved: a decline that cannot be saved is unavailable, nothing changes or restarts, and the host hears it once', rec4.includes(IMG) && c4 === 'unavailable' && JSON.stringify(h4.grants.get(id4)) === rec4
      && startsOf(h4, id4) === s40 && h4.runtime.stops.length === stops40 && h4.reg.state(id4) === 'running' && told.join() === id4, `${c4} ${told.join()} starts+${startsOf(h4, id4) - s40}`);

    // An item that fires the permission reset (a plugin that sees names gains a way out) stops the page and wipes it stopped; a wipe that fails keeps the grant
    // as it was and starts the plugin again
    const root5 = fresh('optreset');
    const id5 = 'dev.evecyno.ot';
    plugin(root5, id5, optMan(id5, { overlays: true, optional: { network: [IMG] } }));
    let failWipe = true;
    const order5: string[] = [];
    answer = { decision: 'allow', declined: { network: [IMG] } };
    const h5: ReturnType<typeof harness> = harness([root5], prompter, { resetPlugin: async pid => { order5.push(h5.runtime.ready.has(pid) ? 'wipe:live' : 'wipe:stopped'); if (failWipe) throw new Error('disk'); } });
    await h5.reg.startAll();
    answer = { decision: 'allow' };
    const s50 = startsOf(h5, id5);
    const kept5 = await quietAsync(() => h5.reg.allowOptional(id5, { network: [IMG] }, 'user'));
    check('L-opt-reset-torn: a reset that fails after the stop answers kept, keeps the grant and starts the plugin again (N1)', kept5 === 'kept' && order5.join() === 'wipe:stopped'
      && h5.reg.state(id5) === 'running' && startsOf(h5, id5) === s50 + 1 && !(h5.grants.get(id5)?.granted.network ?? []).includes(IMG), `${kept5} ${order5.join()} ${h5.reg.state(id5)} ${startsOf(h5, id5) - s50}`);
    failWipe = false;
    order5.length = 0;
    const s51 = startsOf(h5, id5);
    const ok5 = await h5.reg.allowOptional(id5, { network: [IMG] }, 'user');
    check('L-opt-reset-order: the reset wipes the stopped page, then the plugin starts once with the item', ok5 === 'granted' && order5.join() === 'wipe:stopped' && startsOf(h5, id5) === s51 + 1
      && specOf(h5, id5).granted.network.includes(IMG) && h5.reg.state(id5) === 'running', `${ok5} ${order5.join()} ${startsOf(h5, id5) - s51}`);
  }

  {
    // A close that a re-registration started is awaited by EVERY later wipe, whatever entry the wipe captured
    const root = fresh('pendclose');
    const id = 'dev.evecyno.pc';
    plugin(root, id, base(id, { permissions: { characters: 'all', network: ['https://data.eve-cyno.dev'] }, ...startup }));
    const seen: string[] = [];
    let hh: ReturnType<typeof harness>;
    hh = harness([root], new ScriptedPrompter([{ decision: 'allow' }]), { resetPlugin: async (pid, prompted) => { seen.push(`${hh.runtime.closing.has(pid) ? 'closing' : 'closed'}:${prompted}`); } });
    await hh.reg.startAll();
    hh.runtime.closeMs = 40;
    // revoke #1 (no wipe) reloads the page and parks the close of the old one; revoke #2 (Characters) races it
    const r1 = hh.reg.revoke(id, 'network');
    const r2 = hh.reg.revoke(id, 'characters');
    await Promise.all([r1, r2]);
    check('REG-pending-close-awaited-by-revoke', seen.length === 1 && seen[0] === 'closed:true', seen.join());
  }

  // ---- The strict root on resolved paths; plugin ids that are Windows device names ----------------------
  {
    // IN-strict-resolved: the installed root reached through another spelling (a trailing separator, a doubled separator, a link
    // to it, the installed root itself named through a link) is still the installed root: a hard-linked file is refused.
    const outside = path.join(fresh('sr-out'), 'f.html');
    fs.writeFileSync(outside, '<p>x</p>');
    const root = fresh('sr');
    const id = 'dev.evecyno.sr';
    const dir = plugin(root, id, base(id), {});
    let linked = true;
    try { fs.linkSync(outside, path.join(dir, 'index.html')); } catch { linked = false; }
    const via = path.join(fresh('sr-link'), 'installed');
    const viaOk = trySymlink(root, via, 'IN-strict-resolved link spellings link', process.platform === 'win32' ? 'junction' : 'dir');
    const add = (installedDir: string, d: string) => quiet(() => harness([], undefined, { installedDir }).reg.addPluginDir(d));
    const tries: [string, string, string][] = [
      ['same spelling', root, dir],
      ['installedDir with a trailing separator', root + path.sep, dir],
      ['dir with a doubled separator', root, root + path.sep + path.sep + id],
      ...(viaOk ? [['dir through a link to the root', root, path.join(via, id)], ['installedDir through a link', via, dir]] as [string, string, string][] : []),
    ];
    const wrong = tries.filter(([, inst, d]) => { const r = add(inst, d); return r.ok || r.code !== 'bad_manifest'; }).map(([l]) => l);
    check('IN-strict-resolved', !linked || wrong.length === 0, wrong.join('; '));
    // the scan too: a root listed in another spelling than installedDir
    const scans: [string, string[], string][] = [['root with a trailing separator', [root + path.sep], root], ...(viaOk ? [['root through a link', [via], root]] as [string, string[], string][] : [])];
    const wrongScan = scans.filter(([, dirs, inst]) => { const s = quiet(() => scanPlugins(dirs, inst)); return s.ok.length !== 0 || s.refused.length !== 1; }).map(([l]) => l);
    check('IN-strict-resolved-scan', !linked || wrongScan.length === 0, wrongScan.join('; '));
    // not over-strict: another root (not the installed one) still takes the hard-linked file
    const lax = add(fresh('sr-other'), dir), laxMissing = add(path.join(tmp, 'sr-missing'), dir);
    check('IN-strict-resolved-other-root', !linked || (lax.ok && laxMissing.ok), `${JSON.stringify(lax)} ${JSON.stringify(laxMissing)}`);
  }
  {
    // IN-device-name-id: an id whose first segment is a Windows device name is refused on every OS, in every root.
    const root = fresh('devname');
    const ids = ['nul.evecyno.x', 'con.evecyno.x', 'aux.evecyno.x', 'prn.evecyno.x', 'com1.evecyno.x', 'lpt9.evecyno.x', 'com0.evecyno.x'];
    for (const id of ids) plugin(root, id, base(id));
    plugin(root, 'dev.evecyno.ok', base('dev.evecyno.ok'));
    plugin(root, 'console.evecyno.x', base('console.evecyno.x')); // a longer first segment is not a device
    const s = quiet(() => scanPlugins([root], root)), lax = quiet(() => scanPlugins([root]));
    const okIds = (r: typeof s) => r.ok.map(f => f.manifest.id).sort().join();
    const refusedAll = (r: typeof s) => ids.every(id => r.refused.some(x => path.basename(x.dir) === id && x.code === 'bad_manifest'));
    check('IN-device-name-id', refusedAll(s) && refusedAll(lax) && okIds(s) === 'console.evecyno.x,dev.evecyno.ok' && okIds(lax) === okIds(s), `${okIds(s)} | ${okIds(lax)}`);
    const h = harness([], undefined, { installedDir: root });
    const added = quiet(() => h.reg.addPluginDir(path.join(root, 'nul.evecyno.x')));
    const addedLax = quiet(() => harness([]).reg.addPluginDir(path.join(root, 'nul.evecyno.x')));
    check('IN-device-name-id-add', !added.ok && added.code === 'bad_manifest' && !addedLax.ok && addedLax.code === 'bad_manifest' && h.reg.list().length === 0, `${JSON.stringify(added)} ${JSON.stringify(addedLax)}`);
    const wrong = [...ids.filter(i => !isDeviceNameId(i)), ...['dev.evecyno.ok', 'console.evecyno.x', 'nully.a.b', 'com10.a.b', 'evecyno.nul.x'].filter(i => isDeviceNameId(i)).map(i => `!${i}`)];
    check('IN-device-name-id-fn', wrong.length === 0, wrong.join());
  }

  // ---- Revocation, the registry side; the catalog, the notice and state.json: selftest-revoke.ts -------------
  {
    // RV-running: the revocation of a running plugin arrives: its egress proxy stops before its page, it is disabled by `revoked`, and
    // applyRevocations names it once.
    const root = fresh('rv');
    const id = 'dev.evecyno.rv';
    plugin(root, id, base(id, { ...net, ...startup }));
    const revoked = new Map<string, string>();
    const asked: string[] = [];
    const h = harness([root], undefined, { revoked: (i, v) => { asked.push(`${i}@${v}`); return revoked.get(i) === '*' || revoked.get(i) === v; } });
    await quietAsync(() => h.reg.startAll());
    const wasRunning = h.reg.state(id) === 'running' && h.running() === 1;
    const none = h.reg.applyRevocations();
    revoked.set(id, '1.0.0');
    h.order.length = 0;
    const evs: string[] = [];
    h.reg.onState((x, st) => evs.push(`${st}:${h.reg.disabledBy(x) ?? '-'}`));
    const ids = quiet(() => h.reg.applyRevocations());
    const order = h.order.join();
    check('RV-running', wasRunning && none.length === 0 && JSON.stringify(ids) === JSON.stringify([id]) && order.startsWith(`proxy:${id}`) && order.includes(`page:${id}`)
      && h.reg.state(id) === 'disabled' && h.reg.disabledBy(id) === 'revoked' && h.running() === 0 && evs.join() === 'disabled:revoked' && asked.includes(`${id}@1.0.0`),
      `${JSON.stringify(ids)} order=${order} ${h.reg.state(id)} ${h.reg.disabledBy(id)} evs=${evs.join()}`);
    check('RV-running-named-once', h.reg.applyRevocations().length === 0 && h.reg.disabledBy(id) === 'revoked' && evs.length === 1, evs.join());
  }
  {
    // A revocation during a start: the start is undone (its proxy stopped), the plugin never runs.
    const root = fresh('rvs');
    const id = 'dev.evecyno.rvs';
    plugin(root, id, base(id, startup));
    let on = false;
    const gate = deferred();
    const h = harness([root], undefined, { revoked: () => on, gates: [gate.promise] });
    const all = quietAsync(() => h.reg.startAll());
    await ticks();
    const starting = h.reg.state(id) === 'starting';
    on = true;
    quiet(() => h.reg.applyRevocations());
    gate.resolve();
    await all;
    await ticks();
    check('RV-during-start', starting && h.reg.state(id) === 'disabled' && h.reg.disabledBy(id) === 'revoked' && h.runtime.starts.length === 0 && h.made.every(p => !p.started || p.stopped > 0),
      `${starting} ${h.reg.state(id)} starts=${h.runtime.starts.join()}`);
  }
  {
    // RV-cached-before-start: a revocation known before startAll: the plugin is registered disabled, never asked, never started, and
    // applyRevocations still names it (its notice). A command or a service of a revoked plugin never starts it.
    const root = fresh('rvc');
    const decl = { id: 'test.echo', version: '1.0.0', methods: { echo: { params: { type: 'object' }, result: { type: 'object' } } } };
    plugin(root, 'dev.evecyno.cached', base('dev.evecyno.cached', { ...net, ...startup }));
    plugin(root, 'dev.evecyno.lazyrv', base('dev.evecyno.lazyrv', { activationEvents: ['onCommand:go'], contributes: { commands: [{ id: 'go', title: 'Go' }] } }));
    plugin(root, 'dev.evecyno.provrv', base('dev.evecyno.provrv', { activationEvents: ['onService:test.echo'], contributes: { services: [decl] } }));
    plugin(root, 'dev.evecyno.consumer', base('dev.evecyno.consumer', { permissions: { services: { 'test.echo': '^1' } } }));
    const prompter = new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }]);
    const h = harness([root], prompter, { revoked: i => i !== 'dev.evecyno.consumer' });
    await quietAsync(() => h.reg.startAll());
    const rv = ['dev.evecyno.cached', 'dev.evecyno.lazyrv', 'dev.evecyno.provrv'];
    const named = h.reg.applyRevocations().sort();
    check('RV-cached-before-start', rv.every(i => h.reg.state(i) === 'disabled' && h.reg.disabledBy(i) === 'revoked') && !h.runtime.starts.some(i => rv.includes(i))
      && JSON.stringify(named) === JSON.stringify(rv) && h.grants.get('dev.evecyno.cached') === undefined && h.made.length === 1,
      `${rv.map(i => `${h.reg.state(i)}/${h.reg.disabledBy(i)}`).join()} starts=${h.runtime.starts.join()} named=${named.join()}`);
    const cmd = await codeOf(h.contributions.invoke('dev.evecyno.lazyrv', 'go'));
    const act = await codeOf(h.reg.activate('dev.evecyno.lazyrv', { command: 'go' }));
    const g = h.grants.get('dev.evecyno.consumer')?.granted;
    const svc = g ? await Promise.race([codeOf(h.services.call('dev.evecyno.consumer', g, 'test.echo', 'echo', {})), new Promise<string>(r => setTimeout(() => r('hung'), 3000))]) : 'no grant';
    const restart = await codeOf(h.reg.reload('dev.evecyno.cached'));
    // The consumer holds a grant and its call is refused (neither a hang nor a missing grant passes). A revoked provider is switched off, so the answer is the one
    // of no provider, `not_permitted` (decided 2026-11-12; before: `unavailable` from the refused start).
    check('RV-no-activate', cmd === 'unavailable' && act === 'unavailable' && g !== undefined && svc === 'not_permitted' && restart === 'unavailable' && !h.runtime.starts.some(i => rv.includes(i))
      && h.reg.disabledBy('dev.evecyno.cached') === 'revoked', `cmd=${cmd} act=${act} svc=${svc} reload=${restart} starts=${h.runtime.starts.join()}`);
  }
  {
    // RV-allow-refused: Allow in Privacy (registry.allow) is not_permitted while the plugin is revoked: nothing is asked and the part the
    // user took back stays taken back.
    const root = fresh('rva');
    const id = 'dev.evecyno.rva';
    plugin(root, id, base(id, { ...net, ...startup }));
    let rv = false;
    const prompter = new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }, { decision: 'allow' }]);
    const h = harness([root], prompter, { revoked: () => rv });
    await quietAsync(() => h.reg.startAll());
    await quietAsync(() => h.reg.revoke(id, 'network'));
    const taken = h.grants.get(id)?.revoked?.includes('network') === true;
    rv = true;
    quiet(() => h.reg.applyRevocations());
    const calls = prompter.calls;
    const code = await quietAsync(() => codeOf(h.reg.allow(id, ['network'])));
    check('RV-allow-refused', taken && code === 'not_permitted' && prompter.calls === calls && h.grants.get(id)?.revoked?.includes('network') === true && h.reg.disabledBy(id) === 'revoked',
      `taken=${taken} code=${code} calls=${prompter.calls}/${calls} revoked=${JSON.stringify(h.grants.get(id)?.revoked)} ${h.reg.disabledBy(id)}`);
  }
  {
    // RV-enable-refused: setEnabled(id, true) is not_permitted (the preference untouched), Disable keeps the cause, reconsider asks nothing.
    const root = fresh('rve');
    const id = 'dev.evecyno.rve';
    plugin(root, id, base(id, { ...net, ...startup }));
    const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
    const prompter = new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }]);
    const h = harness([root], prompter, { prefs, revoked: () => true });
    await quietAsync(() => h.reg.startAll());
    const calls = prompter.calls;
    const on = await codeOf(h.reg.setEnabled(id, true));
    const prefAfterOn = prefs.isDisabled(id);
    await quietAsync(() => h.reg.reconsider(id));
    const afterReconsider = `${h.reg.state(id)}/${h.reg.disabledBy(id)}`;
    const off = await codeOf(h.reg.setEnabled(id, false));
    const offCause = h.reg.disabledBy(id);
    const on2 = await codeOf(h.reg.setEnabled(id, true));
    check('RV-enable-refused', on === 'not_permitted' && !prefAfterOn && afterReconsider === 'disabled/revoked' && prompter.calls === calls && calls === 0 && h.runtime.starts.length === 0
      && off === 'ok' && offCause === 'revoked' && prefs.isDisabled(id) && on2 === 'not_permitted' && prefs.isDisabled(id),
      `on=${on} pref=${prefAfterOn} reconsider=${afterReconsider} calls=${prompter.calls} off=${off} cause=${offCause} on2=${on2}`);
  }
  {
    // RV-manual-and-bundled: by id over every root: a plugin of the installed root and a bundled one are both disabled.
    const bundled = fresh('rvb'), installed = fresh('rvi');
    plugin(bundled, 'dev.evecyno.bun', base('dev.evecyno.bun', startup));
    plugin(installed, 'dev.evecyno.man', base('dev.evecyno.man', startup));
    plugin(installed, 'dev.evecyno.keep', base('dev.evecyno.keep', startup));
    const h = harness([bundled, installed], undefined, { installedDir: installed, revoked: i => i !== 'dev.evecyno.keep' });
    await quietAsync(() => h.reg.startAll());
    check('RV-manual-and-bundled', h.reg.disabledBy('dev.evecyno.bun') === 'revoked' && h.reg.disabledBy('dev.evecyno.man') === 'revoked' && h.reg.state('dev.evecyno.keep') === 'running'
      && h.runtime.starts.join() === 'dev.evecyno.keep', `${h.reg.disabledBy('dev.evecyno.bun')} ${h.reg.disabledBy('dev.evecyno.man')} ${h.runtime.starts.join()}`);
  }
  {
    // The lift (a later verified catalog without it, through Revocations): each plugin returns to the state it had. An enabled onStartup
    // plugin starts again, a lazy one waits for its first use, one the user switched off stays off, one whose consent was denied stays so
    // (asked nothing). A throw of the hook reads as revoked (fail closed).
    const root = fresh('rvl');
    plugin(root, 'dev.evecyno.upl', base('dev.evecyno.upl', { ...net, ...startup }));
    plugin(root, 'dev.evecyno.lzl', base('dev.evecyno.lzl', { activationEvents: ['onCommand:go'], contributes: { commands: [{ id: 'go', title: 'Go' }] } }));
    plugin(root, 'dev.evecyno.usl', base('dev.evecyno.usl', startup));
    plugin(root, 'dev.evecyno.dnl', base('dev.evecyno.dnl', { ...net, ...startup }));
    const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
    prefs.setDisabled('dev.evecyno.usl', true);
    let rv = false, boom = false;
    const prompter = { calls: 0, ask: async (req: { plugin: { id: string } }) => { prompter.calls++; return { decision: req.plugin.id === 'dev.evecyno.dnl' ? 'deny' as const : 'allow' as const }; } };
    const h = harness([root], prompter, { prefs, revoked: i => { if (boom && i === 'dev.evecyno.upl') throw new Error('bug'); return rv; } });
    await quietAsync(() => h.reg.startAll());
    const before = ['dev.evecyno.upl', 'dev.evecyno.lzl', 'dev.evecyno.usl', 'dev.evecyno.dnl'].map(i => `${h.reg.state(i)}/${h.reg.disabledBy(i) ?? '-'}`).join();
    rv = true;
    quiet(() => h.reg.applyRevocations());
    const during = ['dev.evecyno.upl', 'dev.evecyno.lzl', 'dev.evecyno.usl', 'dev.evecyno.dnl'].every(i => h.reg.disabledBy(i) === 'revoked');
    const startsBefore = h.runtime.starts.length, calls = prompter.calls;
    rv = false;
    const lifted = quiet(() => h.reg.applyRevocations());
    await quietAsync(() => ticks(40));
    const after = ['dev.evecyno.upl', 'dev.evecyno.lzl', 'dev.evecyno.usl', 'dev.evecyno.dnl'].map(i => `${h.reg.state(i)}/${h.reg.disabledBy(i) ?? '-'}`).join();
    check('RV-unrevoke-earlier-state', before === 'running/-,stopped/-,disabled/user,disabled/consent' && during && lifted.length === 0 && after === before
      && h.runtime.starts.length === startsBefore + 1 && h.runtime.starts.at(-1) === 'dev.evecyno.upl' && prompter.calls === calls, `before=${before} after=${after} starts=${h.runtime.starts.join()} calls=${prompter.calls}`);
    boom = true;
    quiet(() => h.reg.applyRevocations());
    check('RV-hook-throws-revoked', h.reg.disabledBy('dev.evecyno.upl') === 'revoked' && h.reg.state('dev.evecyno.upl') === 'disabled', `${h.reg.state('dev.evecyno.upl')}/${h.reg.disabledBy('dev.evecyno.upl')}`);
  }
  {
    // RV-fix-lifts: a version that is not revoked registered in place of the revoked one (its folder replaced, then addPluginDir) clears the
    // cause; another revoked version in its place is named again (one notice per id and version).
    const installed = fresh('rvf');
    const id = 'dev.evecyno.fix';
    const dir = plugin(installed, id, base(id, startup));
    const bad = new Set(['1.0.0', '1.0.2']);
    const h = harness([installed], undefined, { installedDir: installed, revoked: (_i, v) => bad.has(v) });
    await quietAsync(() => h.reg.startAll());
    const first = h.reg.applyRevocations();
    const was = h.reg.disabledBy(id);
    fs.rmSync(dir, { recursive: true, force: true });
    plugin(installed, id, base(id, { ...startup, version: '1.0.1' }));
    const added = h.reg.addPluginDir(dir);
    const fixed = `${h.reg.state(id)}/${h.reg.disabledBy(id) ?? '-'}`;
    const none = h.reg.applyRevocations();
    fs.rmSync(dir, { recursive: true, force: true });
    plugin(installed, id, base(id, { ...startup, version: '1.0.2' }));
    const again = h.reg.addPluginDir(dir);
    const second = h.reg.applyRevocations();
    check('RV-fix-lifts', JSON.stringify(first) === JSON.stringify([id]) && was === 'revoked' && added.ok && fixed === 'stopped/-' && none.length === 0
      && again.ok && h.reg.disabledBy(id) === 'revoked' && JSON.stringify(second) === JSON.stringify([id]) && h.runtime.starts.length === 0,
      `first=${first.join()} was=${was} fixed=${fixed} none=${none.join()} second=${second.join()} ${h.reg.disabledBy(id)}`);
  }

  // ---- A plugin whose private source is not live is held off (`source_removed`, `source_unknown`, `source_busy`) -----------
  // The registry side alone (the hook, the cause, the switches); the hook's answers from the records and the store: selftest-market-sources,
  // the whole flow (remove, add again, a damaged or held store): selftest-revoke SRC-remove-*, SRC-readd-*, SRC-store-*.
  {
    // SRC-loader-hold-register: each answer of the hook at registration: registered disabled by it, never asked, never started. A plugin
    // outside the installed root is never asked (no install record can bind it to a source), whatever the hook would say.
    const bundled = fresh('shb'), installed = fresh('shi');
    plugin(bundled, 'dev.evecyno.shb', base('dev.evecyno.shb', { ...net, ...startup }));
    for (const id of ['dev.evecyno.shr', 'dev.evecyno.shu', 'dev.evecyno.shy', 'dev.evecyno.sho']) plugin(installed, id, base(id, { ...net, ...startup }));
    const holds: Record<string, SourceHold | null> = { 'dev.evecyno.shr': 'source_removed', 'dev.evecyno.shu': 'source_unknown', 'dev.evecyno.shy': 'source_busy', 'dev.evecyno.sho': null, 'dev.evecyno.shb': 'source_removed' };
    const asked = new Set<string>();
    const prompter = new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }, { decision: 'allow' }, { decision: 'allow' }, { decision: 'allow' }]);
    const h = harness([bundled, installed], prompter, { installedDir: installed, sourceHold: id => { asked.add(id); return holds[id] ?? null; } });
    await quietAsync(() => h.reg.startAll());
    const named = h.reg.applyRevocations();
    const st = (i: string) => `${h.reg.state(i)}/${h.reg.disabledBy(i) ?? '-'}`;
    const got = ['dev.evecyno.shr', 'dev.evecyno.shu', 'dev.evecyno.shy', 'dev.evecyno.sho', 'dev.evecyno.shb'].map(st).join();
    check('SRC-loader-hold-register', got === 'disabled/source_removed,disabled/source_unknown,disabled/source_busy,running/-,running/-' && !asked.has('dev.evecyno.shb') && asked.has('dev.evecyno.sho')
      && JSON.stringify([...h.runtime.starts].sort()) === JSON.stringify(['dev.evecyno.shb', 'dev.evecyno.sho']) && prompter.calls === 2 && named.length === 0
      && ['dev.evecyno.shr', 'dev.evecyno.shu', 'dev.evecyno.shy'].every(i => h.grants.get(i) === undefined), `${got} asked=${[...asked].join()} starts=${h.runtime.starts.join()} calls=${prompter.calls} named=${named.join()}`);
  }
  {
    // SRC-loader-hold-running: the source of running plugins goes (removed): each is held at once, its egress proxy before its page, by the
    // source's cause, never named as revoked (no revocation notice). SRC-loader-hold-lift: the source back, each returns to the state it had:
    // the onStartup one starts again, the lazy one waits, the one the user switched off stays off (by the user); nothing is asked again.
    const installed = fresh('shl');
    const up = 'dev.evecyno.shup', lz = 'dev.evecyno.shlz', us = 'dev.evecyno.shus';
    plugin(installed, up, base(up, { ...net, ...startup }));
    plugin(installed, lz, base(lz, { activationEvents: ['onCommand:go'], contributes: { commands: [{ id: 'go', title: 'Go' }] } }));
    plugin(installed, us, base(us, startup));
    const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
    prefs.setDisabled(us, true);
    let hold: SourceHold | null = null;
    const prompter = new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }, { decision: 'allow' }]);
    const h = harness([installed], prompter, { installedDir: installed, prefs, sourceHold: () => hold });
    await quietAsync(() => h.reg.startAll());
    const st = (i: string) => `${h.reg.state(i)}/${h.reg.disabledBy(i) ?? '-'}`;
    const before = [up, lz, us].map(st).join();
    hold = 'source_removed';
    h.order.length = 0;
    const evs: string[] = [];
    h.reg.onState((x, s) => evs.push(`${x}:${s}:${h.reg.disabledBy(x) ?? '-'}`));
    const named = quiet(() => h.reg.applyRevocations());
    const order = h.order.join();
    const during = [up, lz, us].map(st).join();
    check('SRC-loader-hold-running', before === 'running/-,stopped/-,disabled/user' && named.length === 0 && during === 'disabled/source_removed,disabled/source_removed,disabled/source_removed'
      && h.order.indexOf(`proxy:${up}`) >= 0 && h.order.indexOf(`proxy:${up}`) < h.order.indexOf(`page:${up}`) && h.running() === 0 && evs.includes(`${up}:disabled:source_removed`),
      `before=${before} during=${during} named=${named.join()} order=${order} evs=${evs.join()}`);
    const again = quiet(() => h.reg.applyRevocations());
    const startsBefore = h.runtime.starts.length, calls = prompter.calls, evsBefore = evs.length;
    check('SRC-loader-hold-running-once', again.length === 0 && evs.length === evsBefore && during === [up, lz, us].map(st).join(), evs.join());
    hold = null;
    const lifted = quiet(() => h.reg.applyRevocations());
    await quietAsync(() => ticks(40));
    const after = [up, lz, us].map(st).join();
    check('SRC-loader-hold-lift', lifted.length === 0 && after === before && h.runtime.starts.length === startsBefore + 1 && h.runtime.starts.at(-1) === up && prompter.calls === calls,
      `after=${after} starts=${h.runtime.starts.join()} calls=${prompter.calls}/${calls}`);
  }
  {
    // SRC-loader-hold-refused: while its source is not live, On is not_permitted (the preference untouched), Allow in Privacy is not_permitted
    // and asks nothing, reconsider asks nothing; Off works and keeps the source's cause (the preference kept for when the source is back).
    const installed = fresh('shf');
    const id = 'dev.evecyno.shf';
    plugin(installed, id, base(id, { ...net, ...startup }));
    const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
    const prompter = new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }]);
    const h = harness([installed], prompter, { installedDir: installed, prefs, sourceHold: () => 'source_busy' });
    await quietAsync(() => h.reg.startAll());
    const on = await codeOf(h.reg.setEnabled(id, true));
    const prefOn = prefs.isDisabled(id);
    const allow = await quietAsync(() => codeOf(h.reg.allow(id, ['network'])));
    await quietAsync(() => h.reg.reconsider(id));
    const afterReconsider = `${h.reg.state(id)}/${h.reg.disabledBy(id)}`;
    const off = await codeOf(h.reg.setEnabled(id, false));
    check('SRC-loader-hold-refused', on === 'not_permitted' && !prefOn && allow === 'not_permitted' && afterReconsider === 'disabled/source_busy' && prompter.calls === 0
      && off === 'ok' && h.reg.disabledBy(id) === 'source_busy' && prefs.isDisabled(id) && h.runtime.starts.length === 0,
      `on=${on} pref=${prefOn} allow=${allow} reconsider=${afterReconsider} calls=${prompter.calls} off=${off} ${h.reg.disabledBy(id)}`);
  }
  {
    // SRC-loader-hold-causes: a revocation wins over the source (named once, as revoked); the revocation lifted while the source is still not
    // live: the cause becomes the source's, nothing starts, nothing is named; a hook that throws or answers what is no SourceHold reads as
    // `source_busy` (fail closed); the source back: the plugin runs again.
    const installed = fresh('shc');
    const id = 'dev.evecyno.shc';
    plugin(installed, id, base(id, { ...net, ...startup }));
    let rv = true, hold: unknown = 'source_unknown';
    const h = harness([installed], undefined, { installedDir: installed, revoked: () => rv, sourceHold: () => { if (hold === 'throw') throw new Error('bug'); return hold as SourceHold | null; } });
    await quietAsync(() => h.reg.startAll());
    const st = () => `${h.reg.state(id)}/${h.reg.disabledBy(id) ?? '-'}`;
    const first = st(), named = h.reg.applyRevocations();
    rv = false;
    const lifted = quiet(() => h.reg.applyRevocations());
    const toSource = st();
    hold = 'throw';
    quiet(() => h.reg.applyRevocations());
    const thrown = st();
    hold = 'source_gone';
    quiet(() => h.reg.applyRevocations());
    const odd = st();
    hold = null;
    quiet(() => h.reg.applyRevocations());
    await quietAsync(() => ticks(40));
    check('SRC-loader-hold-causes', first === 'disabled/revoked' && JSON.stringify(named) === JSON.stringify([id]) && lifted.length === 0 && toSource === 'disabled/source_unknown'
      && thrown === 'disabled/source_busy' && odd === 'disabled/source_busy' && st() === 'running/-' && h.runtime.starts.join() === id,
      `first=${first} named=${named.join()} toSource=${toSource} thrown=${thrown} odd=${odd} now=${st()} starts=${h.runtime.starts.join()}`);
  }

  {
    // REG-held-startup-quiet: at app start the owner's replay holds a plugin (the start-sweep mark) while startAll reaches it; that is no PLUGIN_NOT_LOADED,
    // the replay starts it afterwards. A real activation while held is still `unavailable`.
    const root = fresh('held');
    const id = 'dev.evecyno.held';
    plugin(root, id, base(id, startup));
    const replay = deferred();
    let held = true;
    const owner = { revoke: async () => 'done' as never, narrow: async () => 'done' as never, blocked: (x: string) => x === id && held };
    const h = harness([root], undefined, { owner: (() => owner) as never });
    const errs: string[] = [], warns: string[] = [];
    const e0 = console.error, w0 = console.warn;
    console.error = (...a: unknown[]) => { errs.push(a.map(String).join(' ')); }; console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')); };
    try {
      await h.reg.startAll();
      const during = await codeOf(h.reg.activate(id, { command: 'x' }));
      void replay.promise.then(async () => { held = false; await h.reg.activate(id).catch(() => undefined); });
      replay.resolve();
      await ticks(40);
      check('REG-held-startup-quiet', !errs.some(l => l.includes('PLUGIN_NOT_LOADED') && l.includes(id)) && warns.some(l => l.includes('PLUGIN_HELD_FOR_DELETE')) && during === 'unavailable' && h.reg.state(id) === 'running',
        `${errs.join('|')} during=${during} ${h.reg.state(id)}`);
    } finally { console.error = e0; console.warn = w0; }
  }

  {
    // REG-held-swap-quiet: an update swap of a running plugin whose restart meets the owner's hold is no PLUGIN_NOT_LOADED either (the replay starts it);
    // replaceFiles itself still resolves and the plugin is stopped, not running.
    const root = fresh('heldswap');
    const id = 'dev.evecyno.heldswap';
    const dir = plugin(root, id, base(id, startup));
    let held = false;
    const owner = { revoke: async () => 'done' as never, narrow: async () => 'done' as never, blocked: (x: string) => x === id && held };
    const h = harness([root], undefined, { owner: (() => owner) as never });
    const errs: string[] = [], warns: string[] = [];
    const e0 = console.error, w0 = console.warn;
    console.error = (...a: unknown[]) => { errs.push(a.map(String).join(' ')); }; console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')); };
    try {
      await h.reg.startAll();
      const before = h.reg.state(id);
      held = true;
      let threw = '';
      await h.reg.replaceFiles(id, async () => { fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(base(id, { ...startup, version: '1.0.1' }))); return { rollback() {} }; }).catch(e => { threw = String(e); });
      await ticks(40);
      check('REG-held-swap-quiet', before === 'running' && threw === '' && !errs.some(l => l.includes('PLUGIN_NOT_LOADED') && l.includes(id)) && warns.some(l => l.includes('PLUGIN_HELD_FOR_DELETE')) && h.reg.state(id) !== 'running',
        `${before} threw=${threw} ${errs.join('|')} ${h.reg.state(id)}`);
    } finally { console.error = e0; console.warn = w0; }
  }

  {
    // BATCH-hint (permissions window): only the start-up pass (startAll) tells the prompter its ask is one of a batch (`batch: true`); every other caller
    // (reconsider, setEnabled, startAdded, lift, startAgain, activate) leaves it absent. Each no-hint case needs at least one ask (an empty list proves nothing) and
    // fails if `batch` is set inside settleGrant, which startAdded, lift and startAgain share with startAll.
    const seen: { id: string; batch: unknown; req: { delta: { flags: Record<string, unknown> }; preGranted?: string[] } }[] = [];
    const recording = (answers: Answer[] = []): PermissionPrompter => ({
      async ask(req) { seen.push({ id: req.plugin.id, batch: (req as { batch?: unknown }).batch, req: req as never }); return answers.shift() ?? { decision: 'allow' }; },
    });
    const batchOf = (id: string) => seen.filter(x => x.id === id).map(x => x.batch);
    const noHint = (id: string) => { const got = batchOf(id); return got.length >= 1 && got.every(b => b === undefined); };
    const pid = (n: string) => `dev.evecyno.${n}`;
    {
      const root = fresh('bh1');
      plugin(root, pid('bha'), base(pid('bha'), { ...net, ...startup }));
      const h = harness([root], recording([{ decision: 'deny' }, { decision: 'allow' }]));
      await quietAsync(() => h.reg.startAll());
      const first = batchOf(pid('bha'));
      await quietAsync(() => h.reg.reconsider(pid('bha')));
      const all = batchOf(pid('bha'));
      check('BATCH-startall-hint', first.length === 1 && first[0] === true, JSON.stringify(first));
      check('BATCH-reconsider-no-hint', all.length === 2 && all[1] === undefined, JSON.stringify(all));
    }
    {
      const root = fresh('bh2');
      plugin(root, pid('bhb'), base(pid('bhb'), { ...net, ...startup }));
      const prefs = new PluginPrefs(path.join(fresh('prefs'), 'plugin-prefs.json'));
      prefs.setDisabled(pid('bhb'), true);
      const h = harness([root], recording(), { prefs });
      await quietAsync(() => h.reg.startAll());
      const none = batchOf(pid('bhb')).length === 0;
      await quietAsync(() => h.reg.setEnabled(pid('bhb'), true));
      const got = batchOf(pid('bhb'));
      check('BATCH-setenabled-no-hint', none && got.length === 1 && got[0] === undefined, JSON.stringify(got));
    }
    {
      const root = fresh('bh3');
      const dir = plugin(root, pid('bhc'), base(pid('bhc'), { ...net, ...startup }));
      const h = harness([], recording());
      h.reg.addPluginDir(dir);
      await quietAsync(() => h.reg.startAdded(pid('bhc')));
      check('BATCH-startadded-no-hint', noHint(pid('bhc')), JSON.stringify(batchOf(pid('bhc'))));
    }
    {
      const root = fresh('bh4');
      plugin(root, pid('bhd'), base(pid('bhd'), { ...net, ...startup }));
      let rv = true;
      const h = harness([root], recording(), { revoked: () => rv });
      await quietAsync(() => h.reg.startAll());
      quiet(() => h.reg.applyRevocations());
      const before = batchOf(pid('bhd')).length;
      rv = false;
      quiet(() => h.reg.applyRevocations());
      await quietAsync(() => ticks(40));
      check('BATCH-lift-no-hint', before === 0 && noHint(pid('bhd')), JSON.stringify(batchOf(pid('bhd'))));
    }
    {
      const installed = fresh('bh5');
      const id = pid('bhe');
      const dir = plugin(installed, id, base(id, { ...net, ...startup }));
      const bad = new Set(['1.0.0']);
      const h = harness([installed], recording(), { installedDir: installed, revoked: (_i, v) => bad.has(v) });
      await quietAsync(() => h.reg.startAll());
      quiet(() => h.reg.applyRevocations());
      const before = batchOf(id).length;
      await quietAsync(() => h.reg.replaceFiles(id, async () => { fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(base(id, { ...net, ...startup, version: '1.0.1' }))); return { rollback() {} }; }));
      await quietAsync(() => ticks(40));
      check('BATCH-startagain-no-hint', before === 0 && noHint(id), `${before} ${JSON.stringify(batchOf(id))}`);
    }
    {
      const root = fresh('bh6');
      const dir = plugin(root, pid('bhf'), base(pid('bhf'), { ...net, activationEvents: ['onCommand:go'], contributes: { commands: [{ id: 'go', title: 'Go' }] } }));
      const h = harness([], recording());
      h.reg.addPluginDir(dir);
      await quietAsync(() => h.reg.activate(pid('bhf'), { command: 'go' }));
      check('BATCH-activate-no-hint', noHint(pid('bhf')), JSON.stringify(batchOf(pid('bhf'))));
    }
    {
      // The start-up pass gathers every ask before the first answer is awaited (the queue forms one batch): three plugins are all asked by the next macrotask.
      const root = fresh('bh7');
      for (const n of ['bhg1', 'bhg2', 'bhg3']) plugin(root, pid(n), base(pid(n), { ...net, ...startup }));
      const mine = () => seen.filter(x => x.id.startsWith('dev.evecyno.bhg'));
      const h = harness([root], recording());
      let n = -1;
      setImmediate(() => { n = mine().length; });
      await quietAsync(() => h.reg.startAll());
      await new Promise<void>(r => setImmediate(r));
      check('BATCH-startall-gathers', n === 3 && mine().every(x => x.batch === true), `n=${n} ${JSON.stringify(mine().map(x => x.batch))}`);
    }
    {
      // askOf wires the guard: a bundled plugin with files, network and character names. Network granted: files has no names clause, so it is pre-granted
      // (out of the delta, in preGranted). A record that took network back: the clause returns and files is asked.
      const mk = (label: string) => { const root = fresh(label); plugin(root, pid('bhh'), base(pid('bhh'), { permissions: { files: true, network: ['https://data.eve-cyno.dev'], gameEvents: ['mining'] }, ...startup })); return root; };
      const bundled = { sourceOf: () => 'bundled' as const, builtIn: () => true };
      const open = harness([mk('bh8')], recording(), bundled);
      await quietAsync(() => open.reg.startAll());
      const q1 = seen.filter(x => x.id === pid('bhh')).at(-1)?.req;
      check('BATCH-askof-pregrants-files', q1 !== undefined && q1.delta.flags.files === false && (q1.preGranted ?? []).includes('files'), JSON.stringify(q1 && { files: q1.delta.flags.files, pre: q1.preGranted }));
      // Premise: with nothing able to leave, the saved-names clause is on the files line (permtext: gameEvents is a names source), so the guard must ask files.
      const whole = { ...emptyGranted(), flags: { ...emptyGranted().flags, files: true }, gameEvents: ['mining'], network: [] as string[] };
      const clause = permLines(whole, { background: false, providers: {}, provides: false, providerNames: i => i, characterCount: () => null, wasm: false }).find(l => l.kind === 'files')?.detail ?? '';
      check('BATCH-askof-premise-clause', clause.includes('What it saves can include') && clause.includes('the names of other players'), clause);
      const ud = fresh('bh9ud');
      fs.writeFileSync(path.join(ud, 'grants.json'), JSON.stringify({ version: 1, plugins: { [pid('bhh')]: { pluginId: pid('bhh'), version: '0.0.1', granted: emptyGranted(), revoked: ['network'], decidedAt: '2026-01-01T00:00:00Z' } } }));
      seen.length = 0;
      const shut = harness([mk('bh9')], recording(), { ...bundled, userData: ud });
      await quietAsync(() => shut.reg.startAll());
      const q2 = seen.find(x => x.id === pid('bhh'))?.req;
      check('BATCH-askof-asks-files-when-clause', q2 !== undefined && q2.delta.flags.files === true && !(q2.preGranted ?? []).includes('files'), JSON.stringify(q2 && { files: q2.delta.flags.files, pre: q2.preGranted }));
    }
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  suite.end();
  process.exit();
}

void main();
