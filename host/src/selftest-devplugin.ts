// Node-only self-test of a developer's plugin, one loaded from a folder the user picked (devfolder.ts, the Settings > Plugins rows and calls):
// node dist/selftest-devplugin.js. The registry is a real PluginRegistry behind a recorder; the picker, the watcher and the page are fakes.
// No output line names a path: the temp folder's name is checked against every log line instead.
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Contributions } from './contributions';
import { GrantStore, emptyGranted } from './grants';
import type { PermissionPrompter } from './grants';
import { PluginRegistry } from './loader';
import type { Runtime } from './loader';
import { ServiceBroker } from './services';
import type { ServiceBroker as Broker } from './services';
import { storageFor } from './storage';
import { DevFolderStore, DevPluginLoader, fingerprint } from './devfolder';
import type { DevLoaderDeps, DevTimers } from './devfolder';
import { HostUiServer } from './hostui/server';
import { registerDevUi } from './hostui/settings-dev';
import { pluginRows } from './hostui/settings-plugins';
import type { PluginsUiDeps } from './hostui/settings-plugins';
import { Dispatcher } from './hostapi/registry';
import type { MethodDef } from './hostapi/registry';
import { registerCoreMethods } from './hostapi/methods';
import { registerOsMethods } from './hostapi/osmethods';
import type { OsServices } from './os';
import type { HostReply } from '../shared/hostui';
import { selftest } from './selfcheck';

const suite = selftest('devplugin');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
process.on('uncaughtException', e => { console.log(`FAIL uncaught: ${(e as Error).name}`); process.exit(1); });
process.on('unhandledRejection', e => { console.log(`FAIL unhandled: ${(e as Error)?.name ?? 'error'}`); process.exit(1); });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// Every warning and error line of the run (the registry's and the loader's) is kept here, never printed: DEV-no-path-in-log reads it.
const logs: string[] = [];
console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devplugin-'));
const TMP_NAME = path.basename(tmp);
let n = 0;
const fresh = (label: string): string => { const d = path.join(tmp, `${label}${n++}`); fs.mkdirSync(d, { recursive: true }); return d; };

type Over = Record<string, unknown>;
const manifest = (id: string, over: Over = {}): Over => ({ id, name: 'Folder test', version: '0.1.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', ...over });
// Writes <root>/<id>/{plugin.json,index.html} and answers the plugin's folder.
function plugin(root: string, id: string, over: Over = {}): string {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest(id, over)));
  fs.writeFileSync(path.join(dir, 'index.html'), '<p>x</p>');
  return dir;
}

// A real registry over the given roots (a hook refuses a host-like name in a strict plugin) behind a recorder of what the loader asks.
// `scan: false` leaves the roots unscanned (the window before the first scan); `userData` shares a grants file (a restart); `prompter`
// answers the permission asks (default: Allow, counted).
function registry(dirs: string[], o: { scan?: boolean; userData?: string; prompter?: CountingPrompter } = {}) {
  const userData = o.userData ?? fresh('userdata');
  const grants = new GrantStore(path.join(userData, 'grants.json'));
  grants.load();
  const prompter = o.prompter ?? new CountingPrompter();
  const contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: (id, command) => reg.activate(id, { command }) });
  const services = new ServiceBroker({ activate: (id, iface) => reg.activate(id, { service: iface }), validate: async () => ({ ok: true }) });
  const runtime: Runtime = { start: async () => {}, isReady: () => true, whenReady: async () => {}, send: () => {}, stop: () => {} };
  const reg: PluginRegistry = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
    dirs: () => dirs, grants, prompter, services, contributions, runtime,
    proxyFactory: () => ({ start: async () => 5000, stop: () => {}, watch: () => {} }),
    admit: (_id, m, strict) => (strict && /eve.?cyno/i.test(m.name) ? 'reserved_name' : null),
  });
  if (o.scan !== false) reg.discover();
  const rec = {
    reg, grants, prompter, userData, added: [] as string[], opts: [] as ({ folder?: boolean } | undefined)[], reloads: 0, removed: [] as string[],
    startOpts: [] as ({ fresh?: boolean } | undefined)[],
    addPluginDir: (dir: string, o?: { folder?: boolean }) => { rec.added.push(dir); rec.opts.push(o); return reg.addPluginDir(dir, o); },
    startAdded: (id: string, o?: { fresh?: boolean }) => { rec.startOpts.push(o); return reg.startAdded(id, o); },
    reload: (id: string) => { rec.reloads++; return reg.reload(id); },
    remove: (id: string) => { rec.removed.push(id); return reg.remove(id); },
    manifestOf: (id: string) => reg.manifestOf(id),
    dirOf: (id: string) => reg.dirOf(id),
    state: (id: string) => reg.state(id),
  };
  return rec;
}

// Answers every permission ask with `answer` and counts the asks.
class CountingPrompter implements PermissionPrompter {
  calls = 0;
  answer: 'allow' | 'deny' = 'allow';
  async ask(): Promise<{ decision: 'allow' | 'deny' }> { this.calls++; return { decision: this.answer }; }
}

// A watcher that is fired by hand; `stopped` counts the stop calls, `fns` holds one callback per watch call.
function watcher() {
  const w = { fns: [] as (() => void)[], stopped: 0, fire: () => { for (const f of w.fns) f(); }, last: () => { w.fns[w.fns.length - 1]?.(); },
    watch: (_dir: string, fn: () => void) => { w.fns.push(fn); return () => { w.stopped++; }; } };
  return w;
}
const codeOfP = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'other'; } };

function loader(store: DevFolderStore, reg: ReturnType<typeof registry>, o: { pick?: () => Promise<string | null>; w?: ReturnType<typeof watcher> } = {}) {
  const w = o.w ?? watcher();
  const deps: DevLoaderDeps = { store, registry: reg, pick: o.pick ?? (async () => null), watch: w.watch, log: c => { logs.push(c); } };
  return { l: new DevPluginLoader(deps), w };
}

const storeAt = (on: boolean, folder: string | null): DevFolderStore => { const s = new DevFolderStore(path.join(fresh('store'), 'dev-folder.json')); s.set({ on, folder }); return s; };

// A fake clock: timers run in time order when `advance` passes them, with the promise queue drained after each one.
function fakeClock() {
  let now = 1_000_000, seq = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise<void>(r => setImmediate(r)); };
  const timers: DevTimers = {
    now: () => now,
    setTimeout: (fn, ms) => { const id = ++seq; due.set(id, { at: now + Math.max(0, ms), fn }); return id; },
    clearTimeout: h => { due.delete(h as number); },
  };
  return {
    timers,
    async advance(ms: number): Promise<void> {
      const end = now + ms;
      await settle();
      for (;;) {
        let id = -1, at = Infinity;
        for (const [k, v] of due) if (v.at <= end && v.at < at) { id = k; at = v.at; }
        if (id < 0) break;
        const fn = due.get(id)!.fn;
        due.delete(id); now = at; fn(); await settle();
      }
      now = end; await settle();
    },
  };
}

// The Windows echo: every read of the folder (a fingerprint, the registry's add or reload) is answered by two watch events
// 5 and 20 ms after it (fs.watch delivers them asynchronously). `echo: false` turns that off; `reload` replaces the registry's reload.
function echoRig(folder: string, o: { echo?: boolean; reg?: ReturnType<typeof registry>; reload?: (reg: ReturnType<typeof registry>, id: string) => Promise<void> } = {}) {
  const clock = fakeClock();
  const reg = o.reg ?? registry([]);
  const w = watcher();
  const own: string[] = [];
  const stats = { fp: 0, hashed: 0 };
  const echo = () => { if (o.echo === false) return; clock.timers.setTimeout(() => w.last(), 5); clock.timers.setTimeout(() => w.last(), 20); };
  const deps: DevLoaderDeps = {
    store: storeAt(true, folder), pick: async () => null, watch: w.watch, log: c => { logs.push(c); own.push(c); }, timers: clock.timers,
    registry: { ...reg,
      addPluginDir: (dir, opt) => { try { return reg.addPluginDir(dir, opt); } finally { echo(); } },
      reload: async id => { try { await (o.reload ?? ((r, x) => r.reload(x)))(reg, id); } finally { echo(); } } },
    fingerprint: (dir, prev) => {
      stats.fp++;
      const r = fingerprint(dir, prev);
      if (typeof r === 'object' && r !== null && r.hash !== null) stats.hashed++;
      echo();
      return r;
    },
  };
  const l = new DevPluginLoader(deps);
  return { l, w, reg, clock, stats, count: (code: string) => own.filter(c => c.startsWith(code)).length };
}

async function main() {
  // ---- the setting ---------------------------------------------------------------------------------------------------
  const fresh0 = new DevFolderStore(path.join(fresh('store'), 'dev-folder.json'));
  const corruptFile = path.join(fresh('store'), 'dev-folder.json');
  fs.writeFileSync(corruptFile, '{"on": true, "folder": 5');
  const corrupt = new DevFolderStore(corruptFile);
  const wrongFile = path.join(fresh('store'), 'dev-folder.json');
  fs.writeFileSync(wrongFile, JSON.stringify({ on: 'yes', folder: 'x' }));
  check('DEV-off-default', fresh0.get().on === false && fresh0.get().folder === null && corrupt.get().on === false && corrupt.get().folder === null && new DevFolderStore(wrongFile).get().on === false);
  {
    const file = path.join(fresh('store'), 'dev-folder.json');
    const s = new DevFolderStore(file);
    s.set({ on: true });
    s.set({ folder: '/some/where' });
    const again = new DevFolderStore(file).get();
    check('DEV-store-roundtrip: a set keeps the other field and survives a new read', again.on === true && again.folder === '/some/where');
    // A locked file is not "off": a set while it is locked is refused and the file stays; once readable the saved setting is the base.
    {
      const f = path.join(fresh('store-busy'), 'dev-folder.json');
      fs.writeFileSync(f, JSON.stringify({ on: true, folder: '/saved', allowed: { folder: '/saved', id: 'dev.x' } }));
      const before = fs.readFileSync(f);
      const held = { on: true };
      const io = { win32: true, sleep: () => {}, readFileSync: (p: string, enc: 'utf8') => { if (held.on) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return fs.readFileSync(p, enc); } };
      const b = new DevFolderStore(f, io);
      let code = '';
      try { b.set({ on: false }); } catch (e) { code = (e as { code?: string }).code ?? ''; }
      check('DEV-store-busy-set-refused-file-untouched', code === 'unavailable' && b.get().on === false && fs.readFileSync(f).equals(before), code);
      held.on = false;
      b.set({ on: false });
      const after = JSON.parse(fs.readFileSync(f, 'utf8'));
      check('DEV-store-busy-then-free-keeps-saved-folder', after.on === false && after.folder === '/saved' && after.allowed?.id === 'dev.x', JSON.stringify(after));
    }
  }

  // ---- off: nothing is loaded ----------------------------------------------------------------------------------------
  {
    const reg = registry([]);
    const folder = plugin(fresh('dev'), 'a.b.c');
    const { l, w } = loader(storeAt(false, folder), reg);
    await l.start();
    check('DEV-no-load-when-off', reg.added.length === 0 && w.fns.length === 0 && l.view().on === false && l.view().plugin === null);
    l.stop();
  }

  // ---- a folder whose id is registered already (built-in) ------------------------------------------------------------
  {
    const builtinRoot = fresh('builtin');
    const BUILTIN_DIR = plugin(builtinRoot, 'a.b.c', { name: 'Built in' });
    const reg = registry([builtinRoot]);
    const folder = plugin(fresh('dev'), 'a.b.c', { name: 'Shadow' });
    const { l } = loader(storeAt(true, folder), reg);
    await l.start();
    const v = l.view();
    check('DEV-shadow-refused', v.problem === 'id_taken' && reg.dirOf('a.b.c') === BUILTIN_DIR && v.plugin === null);
    check('DEV-shadow-untouched: the built-in entry keeps its manifest and is not marked as from the folder', reg.manifestOf('a.b.c')?.name === 'Built in' && l.isFolderPlugin('a.b.c') === false && reg.removed.length === 0);
    l.stop();
  }

  // ---- the folder name is free; the manifest id rules -----------------------------------------------------------
  {
    const reg = registry([]);
    const root = fresh('dev');
    const folder = path.join(root, 'anything');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest('a.b.c')));
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>x</p>');
    const { l, w } = loader(storeAt(true, folder), reg);
    await l.start();
    check('DEV-folder-name-free: a folder named anything loads under its manifest id', l.view().problem === null && l.view().plugin?.id === 'a.b.c');
    fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest('a.b.c', { version: '0.2.0' })));
    w.fire(); await sleep(450);
    check('DEV-folder-name-free: a watch reload keeps it loaded', l.view().problem === null && l.view().plugin?.version === '0.2.0' && reg.reg.manifestOf('a.b.c')?.version === '0.2.0');
    const other = path.join(fresh('dev'), 'other-name');
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, 'plugin.json'), JSON.stringify(manifest('a.b.c')));
    fs.writeFileSync(path.join(other, 'index.html'), '<p>x</p>');
    check('DEV-folder-name-free: a second folder with a taken id answers id_taken', reg.addPluginDir(other, { folder: true }).ok === false && (reg.addPluginDir(other, { folder: true }) as { code: string }).code === 'id_taken');
    const dev = path.join(fresh('dev'), 'dev-folder');
    fs.mkdirSync(dev, { recursive: true });
    fs.writeFileSync(path.join(dev, 'plugin.json'), JSON.stringify(manifest('nul.evecyno.x')));
    fs.writeFileSync(path.join(dev, 'index.html'), '<p>x</p>');
    check('DEV-folder-device-name: a manifest id that is a device name is refused', reg.addPluginDir(dev, { folder: true }).ok === false);
    l.stop();
  }

  // ---- a folder plugin loads strict, and the host-like name rule applies ----------------------------------------------------------
  {
    const reg = registry([]);
    const folder = plugin(fresh('dev'), 'a.b.c');
    const { l } = loader(storeAt(true, folder), reg);
    await l.start();
    const ok = l.view();
    const addOpts = reg.opts[0] ?? {};
    check('DEV-loads: the plugin is registered and shown with its name and version', ok.problem === null && ok.plugin?.id === 'a.b.c' && ok.plugin.name === 'Folder test' && ok.plugin.version === '0.1.0' && l.isFolderPlugin('a.b.c'));
    l.stop();

    const regH = registry([]);
    const hlFolder = plugin(fresh('dev'), 'a.b.d');
    fs.linkSync(path.join(hlFolder, 'index.html'), path.join(fresh('elsewhere'), 'index-link.html'));
    const hl = loader(storeAt(true, hlFolder), regH);
    await hl.l.start();
    const hardLinked = hl.l.view();
    hl.l.stop();

    const regN = registry([]);
    const hn = loader(storeAt(true, plugin(fresh('dev'), 'a.b.e', { name: 'EVE-Cyno Helper' })), regN);
    await hn.l.start();
    const hostNamed = hn.l.view();
    hn.l.stop();
    check('DEV-strict-and-admit', addOpts.folder === true && hardLinked.problem === 'not_loadable' && hostNamed.problem === 'not_loadable' && regH.manifestOf('a.b.d') === undefined && regN.manifestOf('a.b.e') === undefined);
  }

  // ---- picking a folder ----------------------------------------------------------------------------------------------
  {
    const reg = registry([]);
    const file = path.join(fresh('dev'), 'plugin.json');
    fs.writeFileSync(file, '{}');
    let answer: string | null = file;
    const { l, w } = loader(storeAt(true, null), reg, { pick: async () => answer });
    await l.start();
    check('DEV-not-a-folder', (await l.pickFolder()).problem === 'not_a_folder');
    check('DEV-not-a-folder: nothing was added or kept', reg.added.length === 0 && l.view().folder === null);
    answer = null;
    const cancelled = await l.pickFolder();
    check('DEV-pick-cancel: a closed picker changes nothing', cancelled.folder === null && cancelled.problem === 'not_a_folder' && reg.added.length === 0);
    const folder = plugin(fresh('dev'), 'p.q.r');
    answer = folder;
    const picked = await l.pickFolder();
    check('DEV-pick-loads: a picked folder is kept and loaded while the setting is on', picked.folder === folder && picked.plugin?.id === 'p.q.r' && picked.problem === null && w.fns.length === 1);
    l.stop();
  }

  // ---- reload: debounced, and a broken folder ------------------------------------------------------------------------
  {
    const reg = registry([]);
    const folder = plugin(fresh('dev'), 'a.b.c');
    const { l, w } = loader(storeAt(true, folder), reg);
    let changes = 0;
    l.onChange(() => { changes++; });
    await l.start();
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>debounced</p>');
    w.fire(); await sleep(50); w.fire();
    await sleep(450);
    check('DEV-reload-debounced', reg.reloads === 1);
    fs.writeFileSync(path.join(folder, 'plugin.json'), '{"id": "a.b.c", ');
    const v = await l.reloadNow();
    check('DEV-reload-broken', v.problem === 'not_loadable' && v.plugin === null && reg.manifestOf('a.b.c') === undefined);
    fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest('a.b.c', { version: '0.2.0' })));
    w.fire();
    await sleep(450);
    const back = l.view();
    check('DEV-reload-fixed: a watch event after the fix loads it again', back.problem === null && back.plugin?.version === '0.2.0' && changes > 0);
    check('DEV-rewatch-after-failure: the folder is watched again (a new watch, the old one stopped) when it loads after a failure', w.fns.length === 2 && w.stopped === 1);
    const r0 = reg.reloads;
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>after failure</p>');
    w.last(); await sleep(450);
    check('DEV-rewatch-after-failure: an event of the new watch reloads', reg.reloads === r0 + 1);

    const removedBefore = reg.removed.length, stoppedBefore = w.stopped, r1 = reg.reloads;
    const off = await l.setOn(false);
    const watchStopped = w.stopped === stoppedBefore + 1;
    check('DEV-off-unloads', reg.removed.includes('a.b.c') && reg.removed.length === removedBefore + 1 && watchStopped && off.on === false && off.plugin === null && reg.manifestOf('a.b.c') === undefined);
    w.fire(); await sleep(450);
    check('DEV-off-unloads: no reload once off', reg.reloads === r1 && reg.manifestOf('a.b.c') === undefined);
    const on = await l.setOn(true);
    check('DEV-on-loads: switching on again loads the kept folder', on.on === true && on.plugin?.id === 'a.b.c');
    l.stop();
  }

  // ---- a folder deleted and made again while loaded (rm -rf && cp -r): the dead watch is replaced ----------------------
  {
    const reg = registry([]);
    const root = fresh('dev');
    const folder = plugin(root, 'a.b.c');
    const { l, w } = loader(storeAt(true, folder), reg);
    await l.start();
    fs.rmSync(folder, { recursive: true, force: true });
    plugin(root, 'a.b.c', { version: '0.3.0' });
    const v = await l.reloadNow();
    check('DEV-rewatch-recreated: a reload of a folder made again watches the new folder', v.plugin?.version === '0.3.0' && w.fns.length === 2 && w.stopped === 1);
    const r0 = reg.reloads;
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>recreated</p>');
    w.last(); await sleep(450);
    check('DEV-rewatch-recreated: an event of the new watch reloads', reg.reloads === r0 + 1);
    l.stop();
  }

  // ---- a watch event reloads only on changed content (a read or a virus scan on Windows reports events too) ----
  {
    const reg = registry([]);
    const root = fresh('dev');
    const folder = plugin(root, 'a.b.c');
    const { l, w } = loader(storeAt(true, folder), reg);
    await l.start();
    w.fire(); await sleep(450);
    check('DEV-same-content-no-reload: an event with unchanged content does not reload', reg.reloads === 0, String(reg.reloads));
    await sleep(350); // past the quiet window of the check
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(folder, 'index.html'), t, t);
    w.fire(); await sleep(450);
    check('DEV-touch-no-reload: a new mtime with the same bytes does not reload', reg.reloads === 0, String(reg.reloads));
    await sleep(350);
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>changed content</p>');
    w.fire(); await sleep(50); w.fire(); await sleep(50); w.fire(); await sleep(450);
    check('DEV-changed-reloads-once: a changed file reloads once for a burst of events', reg.reloads === 1, String(reg.reloads));
    await sleep(350);
    w.fire(); await sleep(450);
    check('DEV-changed-reloads-once: the next event with that content does not reload again', reg.reloads === 1, String(reg.reloads));
    await l.reloadNow();
    check('DEV-button-always-reloads: Reload with unchanged content reloads', reg.reloads === 2, String(reg.reloads));
    await sleep(350);

    // Deleted and made again inside the debounce with the same bytes (new mtimes, new identity): a new watch, no reload.
    const copy = path.join(fresh('copy'), 'a.b.c');
    fs.cpSync(folder, copy, { recursive: true });
    const watches = w.fns.length, stopped = w.stopped;
    fs.rmSync(folder, { recursive: true, force: true });
    w.last();
    fs.cpSync(copy, folder, { recursive: true });
    await sleep(450);
    check('DEV-recreated-same-no-reload: a folder made again with the same content gets a new watch and no reload',
      reg.reloads === 2 && w.fns.length === watches + 1 && w.stopped === stopped + 1 && l.view().plugin?.id === 'a.b.c', `${reg.reloads},${w.fns.length - watches},${w.stopped - stopped}`);
    await sleep(350);
    fs.rmSync(folder, { recursive: true, force: true });
    plugin(root, 'a.b.c', { version: '0.4.0' });
    w.last(); await sleep(450);
    check('DEV-recreated-changed-reloads: a folder made again with other content reloads', reg.reloads === 3 && l.view().plugin?.version === '0.4.0', String(reg.reloads));
    await sleep(350);
    fs.rmSync(folder, { recursive: true, force: true });
    w.last(); await sleep(450);
    check('DEV-missing-unloads: a folder found missing at the check is read again as before (not loadable)', reg.reloads === 4 && l.view().plugin === null && l.view().problem === 'not_loadable', String(reg.reloads));
    l.stop();
  }

  // ---- over the bound (4000 entries or 32 MiB): fail open, the event reloads as before --------------------------------
  {
    const many = fresh('many');
    for (let i = 0; i <= 4000; i++) fs.writeFileSync(path.join(many, `f${i}`), '');
    const big = fresh('big');
    fs.writeFileSync(path.join(big, 'a'), '');
    fs.truncateSync(path.join(big, 'a'), 33 * 1024 * 1024); // sparse: no 33 MiB written
    check('DEV-fingerprint-bound: over 4000 entries or 32 MiB the fingerprint fails open, a missing folder is null',
      fingerprint(many) === 'fail_open' && fingerprint(big) === 'fail_open' && fingerprint(path.join(many, 'nope')) === null && typeof fingerprint(fresh('small')) === 'object');
    const reg = registry([]);
    const folder = plugin(fresh('dev'), 'a.b.c');
    const { l, w } = loader(storeAt(true, folder), reg);
    await l.start();
    fs.writeFileSync(path.join(folder, 'big.bin'), '');
    fs.truncateSync(path.join(folder, 'big.bin'), 33 * 1024 * 1024);
    await l.reloadNow(); // the loaded state is over the bound
    const r0 = reg.reloads;
    await sleep(350);
    w.fire(); await sleep(2400); // the watcher's reload waits for the least gap (2 s) after the last read
    check('DEV-over-bound-reloads: an event in an over-bound folder reloads with unchanged content', reg.reloads === r0 + 1, `${reg.reloads - r0}`);
    l.stop();
  }

  // ---- Windows feedback loop: our own reads report events (last access); every state must settle (fake clock, echo rig) ---
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    const r = echoRig(folder);
    await r.l.start();
    await r.clock.advance(1000);
    const hashed0 = r.stats.hashed;
    await r.clock.advance(4000);
    const settled = r.l.counts();           // the load's echo chain has ended: a deferred check and one trailing check at most
    await r.clock.advance(30_000);
    const idle30 = { checks: r.l.counts().checks - settled.checks, rereads: r.l.counts().rereads - settled.rereads };
    check('DEV-echo-settles: a loaded folder takes no check over 30 idle seconds once its load echo settled', idle30.checks === 0 && idle30.rereads === 0, JSON.stringify(idle30));
    r.w.fire(); // one outside event
    await r.clock.advance(300_000);
    const c300 = r.l.counts();
    await r.clock.advance(270_000);
    const c570 = r.l.counts();
    await r.clock.advance(30_000);
    const c = r.l.counts();
    console.log(`INFO DEV-echo-settles counts: load+5s ${JSON.stringify(settled)}, +30s idle ${JSON.stringify(idle30)}, after one event +300s ${JSON.stringify(c300)}, +600s ${JSON.stringify(c)}`);
    check('DEV-echo-settles: after one event the echo chain ends (no check over the last 300 s of ten idle minutes, none over the last 30 s), no reload, no file read',
      r.reg.reloads === 0 && c.rereads === 0 && r.stats.hashed === hashed0 && c.checks === r.stats.fp && c.checks === c300.checks && c.checks === c570.checks && c.checks - settled.checks <= 3,
      `reloads=${r.reg.reloads} counts=${JSON.stringify(c)} c300=${c300.checks} hashed=${r.stats.hashed - hashed0}`);
    fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest('a.b.c', { version: '0.2.0' })));
    r.w.fire(); // the save's own event
    await r.clock.advance(1000);
    check('DEV-echo-settles: a real change after the echo settled is read by its own event, once', r.reg.reloads === 1 && r.l.view().plugin?.version === '0.2.0', String(r.reg.reloads));
    const after = r.l.counts().checks;
    await r.clock.advance(120_000);
    const late = r.l.counts().checks;
    await r.clock.advance(30_000);
    check('DEV-echo-settles: the reload echo settles too (no check over the last 30 s)', r.l.counts().checks === late && late - after <= 3 && r.reg.reloads === 1, `${after},${late},${r.l.counts().checks}`);
    r.l.stop();
  }
  // 1a: a folder that does not load (not loadable, or its id is taken) is not loaded again while its stat lines stay the same.
  for (const kind of ['not_loadable', 'id_taken'] as const) {
    const builtinRoot = fresh('builtin');
    if (kind === 'id_taken') plugin(builtinRoot, 'a.b.c', { name: 'Built in' });
    const folder = plugin(fresh('dev'), 'a.b.c', { name: 'Shadow' });
    if (kind === 'not_loadable') fs.writeFileSync(path.join(folder, 'plugin.json'), '{"id": "a.b.c", ');
    const r = echoRig(folder, { reg: registry([builtinRoot]) });
    await r.l.start();
    await r.clock.advance(1000);
    r.w.fire();
    await r.clock.advance(90_000);
    const c90 = r.l.counts();
    await r.clock.advance(30_000);
    const c = r.l.counts();
    check(`DEV-echo-not-loaded-settles (${kind}): two idle minutes of echoes add the folder once, log one DEV_PLUGIN_NOT_LOADED and end with no check over the last 30 s`,
      r.l.view().problem === kind && r.reg.added.length === 1 && r.count('DEV_PLUGIN_NOT_LOADED') === 1 && c.checks === c90.checks && c.checks <= 8, `added=${r.reg.added.length} logs=${r.count('DEV_PLUGIN_NOT_LOADED')} counts=${JSON.stringify(c)}`);
    if (kind === 'not_loadable') {
      fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest('a.b.c')));
      r.w.fire(); // the fix's own event
      await r.clock.advance(1000);
      check('DEV-echo-not-loaded-settles: a fix in the folder still loads it (its own event)', r.l.view().plugin?.id === 'a.b.c' && r.reg.added.length === 2, String(r.reg.added.length));
    }
    r.l.stop();
  }
  // 1b: loaded, but the reload's start fails: the content was read, so the echo does not reload it again.
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    const r = echoRig(folder, { reload: async (reg, id) => { await reg.reload(id); throw Object.assign(new Error('start'), { code: 'unavailable' }); } });
    await r.l.start();
    await r.clock.advance(1000);
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>changed</p>');
    r.w.fire();
    await r.clock.advance(120_000);
    check('DEV-echo-not-started-settles: a change whose start fails reloads once, then the echo settles', r.reg.reloads === 1 && r.count('DEV_PLUGIN_NOT_STARTED') === 1 && r.l.view().plugin?.id === 'a.b.c',
      `reloads=${r.reg.reloads} counts=${JSON.stringify(r.l.counts())}`);
    r.l.stop();
  }
  // 1c: over the bound nothing can be compared: the watcher's reloads are rate-limited (2 s doubling to 30 s), a change is still read.
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    fs.writeFileSync(path.join(folder, 'big.bin'), '');
    fs.truncateSync(path.join(folder, 'big.bin'), 33 * 1024 * 1024);
    const r = echoRig(folder);
    await r.l.start();
    await r.clock.advance(1000);
    r.w.fire();
    await r.clock.advance(120_000);
    const n = r.reg.reloads;
    check('DEV-echo-over-bound-backoff: two idle minutes of echoes in an over-bound folder reload at most 8 times', n >= 1 && n <= 8, String(n));
    fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest('a.b.c', { version: '0.2.0' })));
    await r.clock.advance(31_000);
    check('DEV-echo-over-bound-backoff: a real change is read within the 30 s cap', r.l.view().plugin?.version === '0.2.0', String(r.reg.reloads - n));
    r.l.stop();
  }
  // 2: an event dropped in the window after a deferred check is not lost: a trailing check reads the change.
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    const r = echoRig(folder, { echo: false });
    await r.l.start();
    await r.clock.advance(400);             // past the load's window
    r.w.fire(); await r.clock.advance(300); // a check (unchanged): a deferring window
    r.w.fire(); await r.clock.advance(300); // deferred to its end: a check, then a dropping window
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>saved in the window</p>');
    r.w.fire();                             // the save's only event, dropped
    await r.clock.advance(250);
    const early = r.reg.reloads;
    await r.clock.advance(2000);
    check('DEV-dropped-event-trails: a save whose events were dropped in the window after a deferred check is read by one trailing check 2 s later', early === 0 && r.reg.reloads === 1, `${early},${r.reg.reloads}`);
    r.l.stop();
  }
  // 2a: the chain ends after one trailing check: an event in the window after a trailing check is ignored and arms nothing
  // (the accepted loss: a change whose only events fall in those 300 ms waits for its next event or Reload).
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    const r = echoRig(folder, { echo: false });
    await r.l.start();
    await r.clock.advance(400);
    r.w.fire(); await r.clock.advance(300); // a check: a deferring window
    r.w.fire(); await r.clock.advance(300); // the deferred check: a dropping window
    r.w.fire();                             // dropped: one trailing check 2 s later
    const c0 = r.l.counts().checks;
    await r.clock.advance(2000);
    const c1 = r.l.counts().checks;         // the trailing check ran: an ignoring window
    r.w.fire();                             // in that window: ignored
    await r.clock.advance(120_000);
    check('DEV-trail-ends: an event in the window after a trailing check arms no further check', c1 - c0 === 1 && r.l.counts().checks === c1 && r.reg.reloads === 0,
      `trail=${c1 - c0} after=${r.l.counts().checks - c1}`);
    r.l.stop();
  }
  // 2b: Reload clears every pending watcher timer (debounce, trailing check, over-bound reload): it is not followed by a second read.
  {
    const bigFolder = (): string => { const f = plugin(fresh('dev'), 'a.b.c'); fs.writeFileSync(path.join(f, 'big.bin'), ''); fs.truncateSync(path.join(f, 'big.bin'), 33 * 1024 * 1024); return f; };
    // (i) an over-bound reload due (failTimer)
    {
      const r = echoRig(bigFolder(), { echo: false });
      await r.l.start();
      await r.clock.advance(400);
      r.w.fire(); await r.clock.advance(400);  // the check fails open inside the least gap: a reload is due at 2 s
      const n0 = r.l.counts().rereads;
      await r.l.reloadNow();
      await r.clock.advance(60_000);
      check('DEV-reload-clears-pending (over-bound reload due): one read after Reload', r.l.counts().rereads - n0 === 1, String(r.l.counts().rereads - n0));
      r.l.stop();
    }
    // (ii) a debounce pending
    {
      const r = echoRig(bigFolder(), { echo: false });
      await r.l.start();
      await r.clock.advance(400);
      r.w.fire(); await r.clock.advance(100);  // the debounce runs
      const n0 = r.l.counts().rereads, c0 = r.l.counts().checks;
      await r.l.reloadNow();
      await r.clock.advance(60_000);
      check('DEV-reload-clears-pending (debounce): one read and no check after Reload', r.l.counts().rereads - n0 === 1 && r.l.counts().checks - c0 === 1,
        `rereads=${r.l.counts().rereads - n0} checks=${r.l.counts().checks - c0}`);
      r.l.stop();
    }
    // (iii) a trailing check pending
    {
      const r = echoRig(plugin(fresh('dev'), 'a.b.c'), { echo: false });
      await r.l.start();
      await r.clock.advance(400);
      r.w.fire(); await r.clock.advance(300);
      r.w.fire(); await r.clock.advance(300);
      r.w.fire();                              // dropped: a trailing check is due 2 s later
      const c0 = r.l.counts().checks;
      await r.l.reloadNow();
      await r.clock.advance(60_000);
      check('DEV-reload-clears-pending (trailing check): no check after Reload but its own', r.l.counts().checks - c0 === 1, String(r.l.counts().checks - c0));
      r.l.stop();
    }
    // (iv) a watcher check queued behind the Reload (its timer fired while an earlier Reload ran)
    {
      let gate = false, release: () => void = () => {};
      const r = echoRig(plugin(fresh('dev'), 'a.b.c'), { echo: false, reload: async (reg, id) => { if (gate) { gate = false; await new Promise<void>(res => { release = res; }); } await reg.reload(id); } });
      await r.l.start();
      await r.clock.advance(400);
      const c0 = r.l.counts().checks;
      gate = true;
      const p1 = r.l.reloadNow();
      await r.clock.advance(0);                // the first Reload waits at the gate
      const p2 = r.l.reloadNow();              // the second is queued
      r.w.fire(); await r.clock.advance(300);  // a watcher check queued behind the second Reload
      release();
      await p1; await p2;
      await r.clock.advance(60_000);
      check('DEV-reload-clears-pending (queued check): a check queued behind a Reload is dropped', r.l.counts().checks - c0 === 2 && r.reg.reloads === 2,
        `checks=${r.l.counts().checks - c0} reloads=${r.reg.reloads}`);
      r.l.stop();
    }
  }
  // 2c: stop() is final for calls that make no watch: setOn(the same value) and a pick of a non-folder keep the loader halted.
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    const notFolder = path.join(fresh('file'), 'plain.txt');
    fs.writeFileSync(notFolder, 'x');
    const r = echoRig(folder, { echo: false });
    let pickNext: string | null = notFolder;
    (r.l as unknown as { d: DevLoaderDeps }).d.pick = async () => pickNext;
    await r.l.start();
    const halted = (): boolean => (r.l as unknown as { halted: boolean }).halted;
    r.l.stop();
    await r.l.setOn(true);
    const afterSetOn = halted();
    await r.l.pickFolder();
    const afterPick = halted();
    pickNext = null;
    check('DEV-stop-halted: after stop() a setOn of the same value and a pick of a non-folder leave the loader halted and make no watch',
      afterSetOn && afterPick && r.w.fns.length === 1, `setOn=${afterSetOn} pick=${afterPick} watches=${r.w.fns.length}`);
    await r.l.reloadNow();
    check('DEV-stop-halted: Reload makes the watch again', !halted() && r.w.fns.length === 2, String(r.w.fns.length));
    r.l.stop();
  }
  // 2d: the watcher's gaps are measured on a monotonic clock: a wall clock stepped back an hour does not defer an event for an hour.
  {
    const reg = registry([]);
    const folder = plugin(fresh('dev'), 'a.b.c');
    const { l, w } = loader(storeAt(true, folder), reg);
    await l.start();
    const realNow = Date.now;
    Date.now = () => realNow() - 3_600_000;
    try {
      fs.writeFileSync(path.join(folder, 'index.html'), '<p>after the clock step</p>');
      w.fire();
      await sleep(700);
    } finally { Date.now = realNow; }
    check('DEV-monotonic-clock: an event after a wall-clock step back is read within the debounce', reg.reloads === 1, String(reg.reloads));
    l.stop();
  }
  // 3: one real change takes one hash (the watcher's fingerprint is handed to the reload).
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    const r = echoRig(folder, { echo: false });
    await r.l.start();
    await r.clock.advance(400);
    const h0 = r.stats.hashed;
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>one hash</p>');
    r.w.fire(); await r.clock.advance(400);
    check('DEV-one-hash-per-change: a changed folder is hashed once for its reload', r.reg.reloads === 1 && r.stats.hashed - h0 === 1, `reloads=${r.reg.reloads} hashed=${r.stats.hashed - h0}`);
    r.l.stop();
  }
  // 5: stop() while a reload runs and a watcher check is queued behind it: no new watch, no reload after the stop.
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    let gate = false, release: () => void = () => {};
    const r = echoRig(folder, { echo: false, reload: async (reg, id) => { if (gate) await new Promise<void>(res => { release = res; }); await reg.reload(id); } });
    await r.l.start();
    await r.clock.advance(400);
    gate = true;
    const p = r.l.reloadNow();
    await r.clock.advance(0);               // the Reload waits at the gate, its fingerprint taken
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>after the reload read</p>');
    r.w.fire(); await r.clock.advance(300); // a watcher check queued behind the Reload
    const watches = r.w.fns.length;
    r.l.stop();
    release();
    await p;
    await r.clock.advance(5000);
    check('DEV-stop-final: after stop() neither the running Reload nor a queued check makes a watch or reloads again', r.w.fns.length === watches && r.reg.reloads === 1, `watches=${r.w.fns.length - watches} reloads=${r.reg.reloads}`);
  }
  // 6: the debounce restarts on each event: a burst is read once, debounceMs after its last event.
  {
    const folder = plugin(fresh('dev'), 'a.b.c');
    const r = echoRig(folder, { echo: false });
    await r.l.start();
    await r.clock.advance(400);
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>burst</p>');
    const c0 = r.l.counts().checks;
    r.w.fire(); await r.clock.advance(250);
    r.w.fire(); await r.clock.advance(100); // 350 ms after the first event, 100 ms after the last
    const mid = { reloads: r.reg.reloads, checks: r.l.counts().checks - c0 };
    await r.clock.advance(250);
    check('DEV-reload-debounce-restarts: a second event inside the debounce restarts it (no check 300 ms after the first, one reload after the last)',
      mid.reloads === 0 && mid.checks === 0 && r.reg.reloads === 1, `${JSON.stringify(mid)} reloads=${r.reg.reloads}`);
    r.l.stop();
  }

  // ---- before the first scan nothing is loaded: a folder could otherwise take a built-in id --------------------------
  {
    const builtinRoot = fresh('builtin');
    const BUILTIN_DIR = plugin(builtinRoot, 'a.b.c', { name: 'Built in' });
    const reg = registry([builtinRoot], { scan: false });
    const folder = plugin(fresh('dev'), 'a.b.c', { name: 'Shadow' });
    const { l, w } = loader(storeAt(true, folder), reg, { pick: async () => folder });
    const off = loader(storeAt(false, folder), reg);
    const early = [await codeOfP(l.reloadNow()), await codeOfP(l.pickFolder()), await codeOfP(off.l.setOn(true))];
    check('DEV-before-start: every call before start() is unavailable and nothing registers', early.every(c => c === 'unavailable') && reg.added.length === 0
      && reg.manifestOf('a.b.c') === undefined && w.fns.length === 0 && off.l.view().on === false, early.join());
    reg.reg.discover();
    await l.start();
    check('DEV-before-start: after the first scan and start() the built-in id is taken', l.view().problem === 'id_taken' && reg.dirOf('a.b.c') === BUILTIN_DIR);
    check('DEV-before-start: a second start() changes nothing', (await codeOfP(l.start())) === 'ok' && reg.added.length === 1);
    l.stop(); off.l.stop();
  }

  // ---- grants: another folder, or the setting switched off and on, is asked afresh (never an earlier folder's grant) ---
  {
    const ID = 'g.h.i';
    const perms = { permissions: { network: ['https://data.example.com'] } };
    const reg = registry([]);
    const p = reg.prompter;
    const folderA = plugin(fresh('dev'), ID, perms);
    const folderB = plugin(fresh('dev'), ID, perms);
    let answer: string | null = folderB;
    const storeFile = path.join(fresh('store'), 'dev-folder.json');
    const store = new DevFolderStore(storeFile);
    store.set({ on: true, folder: folderA });
    const { l } = loader(store, reg, { pick: async () => answer });
    await l.start(); await sleep(50);
    const a = p.calls;
    check('DEV-fresh-first: the first load of a folder is asked as an install', a === 1 && reg.startOpts[0]?.fresh === true && reg.state(ID) !== 'disabled' && reg.grants.get(ID) !== undefined);
    await l.reloadNow(); await sleep(50);
    check('DEV-fresh-reload: a reload of the allowed folder asks nothing', p.calls === a);
    await l.pickFolder(); await sleep(50);
    check('DEV-fresh-other-folder: another folder of the same id is asked afresh', p.calls === a + 1 && reg.startOpts.at(-1)?.fresh === true && reg.state(ID) !== 'disabled');
    await l.setOn(false); await l.setOn(true); await sleep(50);
    check('DEV-fresh-off-on: the first load after off and on is asked afresh', p.calls === a + 2 && reg.startOpts.at(-1)?.fresh === true);
    l.stop();

    // A restart with the setting left on and the same folder: the grant given for it stands, nothing is asked.
    const reg2 = registry([], { userData: reg.userData, prompter: p });
    const again = loader(new DevFolderStore(storeFile), reg2, { pick: async () => answer });
    await again.l.start(); await sleep(50);
    check('DEV-fresh-restart: the same folder after a restart asks nothing', p.calls === a + 2 && reg2.startOpts.at(-1)?.fresh !== true && reg2.state(ID) !== 'disabled');

    // Denied: the folder's plugin stays off, and asking again later never falls back to the earlier folder's grant.
    p.answer = 'deny';
    answer = folderA;
    await again.l.pickFolder(); await sleep(50);
    const denied = p.calls;
    check('DEV-fresh-denied: a Deny keeps the new folder disabled', denied === a + 3 && reg2.state(ID) === 'disabled');
    await reg2.reg.reconsider(ID); await sleep(50);
    check('DEV-fresh-denied: asking again is a fresh ask, not the earlier grant', p.calls === denied + 1 && reg2.state(ID) === 'disabled');
    p.answer = 'allow';
    await reg2.reg.reconsider(ID); await sleep(50);
    check('DEV-fresh-denied: an Allow then enables it, and later starts ask nothing', p.calls === denied + 2 && reg2.state(ID) !== 'disabled'
      && (await codeOfP(reg2.reg.activate(ID))) === 'ok' && p.calls === denied + 2);
    again.l.stop();
  }

  // ---- grants: `allowed` names the folder AND the id; anything else (another id, an old string value) is asked afresh ------
  {
    const ID = 'j.k.l', OTHER = 'm.n.o';
    const perms = { permissions: { network: ['https://data.example.com'] } };
    const folder = plugin(fresh('dev'), ID, perms);
    const otherFolder = plugin(fresh('dev'), OTHER, perms);
    const reg = registry([]);
    const p = reg.prompter;
    const startWith = async (allowed: unknown): Promise<{ asked: number; l: DevPluginLoader }> => {
      const file = path.join(fresh('store'), 'dev-folder.json');
      fs.writeFileSync(file, JSON.stringify({ on: true, folder, allowed }));
      const store = new DevFolderStore(file);
      const before = p.calls;
      const { l } = loader(store, reg);
      await l.start(); await sleep(50);
      const asked = p.calls - before;
      await l.setOn(false);
      l.stop();
      return { asked, l };
    };
    const seed = await startWith(null); // the id gets a grant record: a load that is not fresh asks nothing from here on
    const otherId = await startWith({ folder, id: OTHER });
    const oldString = await startWith(folder);
    const same = await startWith({ folder, id: ID });
    check('DEV-allowed-id: an allowed entry of another id is asked afresh, an old string value too, the same folder and id asks nothing',
      seed.asked === 1 && otherId.asked === 1 && oldString.asked === 1 && same.asked === 0, `${seed.asked},${otherId.asked},${oldString.asked},${same.asked}`);
    const kept = new DevFolderStore((() => { const f = path.join(fresh('store'), 'dev-folder.json'); fs.writeFileSync(f, JSON.stringify({ on: true, folder, allowed: folder })); return f; })());
    check('DEV-allowed-id: an old string value keeps the setting and the folder', kept.get().on === true && kept.get().folder === folder && kept.get().allowed === null);

    // The folder's plugin.json names another id that holds a grant record (an earlier folder of that id was allowed): never loaded on it.
    const regB = registry([]);
    const pB = regB.prompter;
    const storeB = storeAt(true, otherFolder);
    const a = loader(storeB, regB);
    await a.l.start(); await sleep(50);
    await a.l.setOn(false); a.l.stop();
    const fileB = path.join(fresh('store'), 'dev-folder.json');
    const sB = new DevFolderStore(fileB);
    sB.set({ on: true, folder });
    const b = loader(sB, regB);
    await b.l.start(); await sleep(50);
    const allowedB = sB.get().allowed;
    check('DEV-allowed-id: the allowed entry names the folder and its id', allowedB !== null && allowedB.folder === folder && allowedB.id === ID);
    const asked = pB.calls;
    fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest(OTHER, perms)));
    const broken = await b.l.reloadNow();
    await sleep(50);
    check('DEV-allowed-id: a plugin.json renamed to an id with a grant record does not load and is never started on that grant',
      broken.problem === 'not_loadable' && regB.manifestOf(OTHER) === undefined && regB.manifestOf(ID) === undefined && pB.calls === asked && regB.grants.get(OTHER) !== undefined);
    b.l.stop();
  }

  // ---- an entry another source put in its place is never removed -----------------------------------------------------
  {
    const reg = registry([]);
    const folder = plugin(fresh('dev'), 'a.b.c');
    const { l } = loader(storeAt(true, folder), reg);
    await l.start();
    const other = plugin(fresh('installed'), 'a.b.c', { name: 'Installed' });
    reg.reg.addPluginDir(other); // an install of the same id replaced the folder plugin
    await l.setOn(false);
    check('DEV-off-keeps-other: a replaced entry is not the folder plugin and stays registered', reg.removed.length === 0 && reg.dirOf('a.b.c') === other && l.isFolderPlugin('a.b.c') === false);
    l.stop();
  }

  // ---- the Plugins row -----------------------------------------------------------------------------------------------
  {
    const reg = registry([]);
    const folder = plugin(fresh('dev'), 'a.b.c');
    const { l } = loader(storeAt(true, folder), reg);
    await l.start();
    const d: PluginsUiDeps = {
      registry: reg, order: { ids: () => ['a.b.c'], onChange: () => {} }, prefs: { isDisabled: () => false, isMuted: () => false }, grants: { get: () => undefined },
      stateOf: () => 'stopped', popped: () => false, colorClass: () => 'c-x', removable: () => true,
      uninstaller: { run: async id => ({ id, phase: 'done', step: 4, label: '' }), has: () => false, tombstones: () => [], onChange: () => {} },
      onDropped: () => {}, settings: { preview: () => false, schema: () => undefined, get: () => ({}), ready: async () => {}, set: async () => ({ errors: {} }) },
      fromFolder: id => l.isFolderPlugin(id),
    };
    const row = pluginRows(d)[0];
    check('DEV-row-marked', row.fromFolder === true && row.removable === false);
    const plain = pluginRows({ ...d, fromFolder: () => false })[0];
    check('DEV-row-marked: another plugin has no marker', plain.fromFolder === undefined && plain.removable === true);

    // ---- the host UI calls: the main window only; the plugin API has none of them ------------------------------------
    const dispatcherNames: string[] = [];
    class Recorder extends Dispatcher { override register<P, R>(def: MethodDef<P, R>): void { dispatcherNames.push(def.name); super.register(def); } }
    const rd = new Recorder();
    registerCoreMethods(rd, { testBuild: true, onReport: () => {}, cynodEvents: new EventEmitter(), userData: fresh('core'), contributions: new Contributions({ storage: () => { throw new Error('unused'); } }), services: {} as Broker });
    registerOsMethods(rd, new Proxy({}, { get: () => ({}) }) as unknown as OsServices);
    const hs = new Map<string, (...a: unknown[]) => unknown>();
    const srv = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn as (...a: unknown[]) => unknown); } });
    const events: unknown[][] = [];
    srv.attach({ id: 1, send: (...a: unknown[]) => { events.push(a); } }, 'main');
    srv.attach({ id: 2, send: () => {} }, 'view:characters');
    registerDevUi(srv, l);
    const cp = (id: number, m: string, p: unknown = {}, gesture = false) => hs.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p, gesture) as Promise<HostReply>;
    const code = (r: HostReply) => (r.ok ? 'ok' : r.error.code);
    const refused = await Promise.all(['dev.state', 'dev.setOn', 'dev.pickFolder', 'dev.reload'].map(m => cp(2, m, { on: false })));
    const refusedFromOverview = refused.every(r => code(r) === 'not_permitted') ? 'not_permitted' : refused.map(code).join();
    check('DEV-host-ui-only', dispatcherNames.length > 20 && !dispatcherNames.some(n => n.startsWith('dev.')) && refusedFromOverview === 'not_permitted' && l.view().on === true, refusedFromOverview);
    const st = await cp(1, 'dev.state');
    check('DEV-ui-state: the main window reads the view', st.ok && (st.result as { plugin: { id: string } | null }).plugin?.id === 'a.b.c');
    check('DEV-ui-params: a setOn without a boolean is bad_params and changes nothing', code(await cp(1, 'dev.setOn', { on: 'no' })) === 'bad_params' && code(await cp(1, 'dev.setOn', null)) === 'bad_params' && l.view().on === true);
    // Turning on, the folder picker and a reload need the user's gesture; turning off needs none.
    const viewBefore = JSON.stringify(l.view()), relBefore = reg.reloads;
    const noGesture = [await cp(1, 'dev.setOn', { on: true }), await cp(1, 'dev.pickFolder'), await cp(1, 'dev.reload')];
    check('DEV-ui-gesture: setOn(true), pickFolder and reload without a gesture are not_permitted and change nothing', noGesture.every(r => code(r) === 'not_permitted') && JSON.stringify(l.view()) === viewBefore && reg.reloads === relBefore, noGesture.map(code).join());
    const offNoGesture = await cp(1, 'dev.setOn', { on: false });
    const onGesture = await cp(1, 'dev.setOn', { on: true }, true);
    const reloadGesture = await cp(1, 'dev.reload', {}, true);
    const pickGesture = await cp(1, 'dev.pickFolder', {}, true);
    check('DEV-ui-gesture: with a gesture the calls answer ok; setOn(false) works with or without one', code(offNoGesture) === 'ok' && code(onGesture) === 'ok' && code(reloadGesture) === 'ok' && code(pickGesture) === 'ok' && (await cp(1, 'dev.setOn', { on: false }, true)).ok, [offNoGesture, onGesture, reloadGesture, pickGesture].map(code).join());
    const offR = await cp(1, 'dev.setOn', { on: false });
    check('DEV-ui-changed: a change reaches the main window as dev.changed', offR.ok && events.some(e => e[1] === 'dev.changed' && (e[2] as { on: boolean }).on === false));
    l.stop();
  }

  check('DEV-no-path-in-log', logs.length > 0 && !logs.join('\n').includes(TMP_NAME) && !logs.join('\n').includes(os.tmpdir()));

  fs.rmSync(tmp, { recursive: true, force: true });
  suite.end();
  process.exit();
}

void main();
