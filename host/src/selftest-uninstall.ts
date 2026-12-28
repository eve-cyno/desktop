// Node-only self-test of the uninstall: the removable guard, the four steps with retry, and every trace of the plugin gone over real
// stores in a temp profile. node dist/selftest-uninstall.js. Nothing here touches a real profile: every path is under a mkdtemp directory.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ClipboardService } from './clipboard';
import { Contributions } from './contributions';
import { GrantStore, ScriptedPrompter, emptyGranted } from './grants';
import { IssuedKeys } from './issuedkeys';
import { PluginRegistry } from './loader';
import type { ProxyLike, Runtime, Spec } from './loader';
import { NotificationCenter } from './notify';
import { isRemovable } from './paths';
import { PluginPrefs } from './pluginprefs';
import { ServiceBroker } from './services';
import { keepEsiPartitions } from './esiforget';
import { disposeStorage, forgetStorage, storageFor } from './storage';
import { TileStore } from './tiles';
import { PendingUninstalls, Uninstaller, dataDirOf, removeDataDir, removePluginFiles, storeDeps, withFault } from './uninstall';
import type { UninstallDeps, UninstallState, UninstallStores } from './uninstall';
import { WindowStateStore } from './windowstate';
import { selftest } from './selfcheck';

const suite = selftest('uninstall');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
process.on('uncaughtException', e => { console.log(`FAIL uncaught: ${(e as Error).message}`); process.exit(1); });
process.on('unhandledRejection', e => { console.log(`FAIL unhandled: ${String(e)}`); process.exit(1); });
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => { const w = console.warn, e = console.error; console.warn = () => {}; console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.error = e; } };
const quietSync = <T>(fn: () => T): T => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'other'; } };
// A directory link: a symlink, or on Windows (a normal account may not make one) a junction. A check that needs a link FAILS when neither can be made.
const tryLink = (target: string, link: string): boolean => {
  for (const type of process.platform === 'win32' ? (['dir', 'junction'] as const) : (['dir'] as const)) {
    try { fs.symlinkSync(target, link, type); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e; }
  }
  return false;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-uninstall-'));
let n = 0;
const fresh = (label: string): string => { const d = path.join(tmp, `${label}${n++}`); fs.mkdirSync(d, { recursive: true }); return d; };
const manifest = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', activationEvents: ['onStartup'], ...extra });
function plugin(root: string, id: string, name = 'Plugin', extra: Record<string, unknown> = {}): string {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest(id, name, extra)));
  fs.writeFileSync(path.join(dir, 'index.html'), '<p>x</p>');
  return dir;
}

async function main(): Promise<void> {
  // ---- the guard ---------------------------------------------------------------------------------------------------------------------------
  {
    const userData = fresh('guard');
    const installed = path.join(userData, 'plugins', 'installed');
    const a = plugin(installed, 'dev.evecyno.ga');
    const fixtures = fresh('fixtures');
    const fx = plugin(fixtures, 'dev.evecyno.gf');
    const outside = fresh('outside');
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
    const deep = path.join(a, 'sub');
    fs.mkdirSync(deep);
    check('UN-removable-only-installed: an installed copy is removable, a fixture is not', isRemovable(a, installed) && !isRemovable(fx, installed));
    check('UN-removable-only-installed: the installed directory itself, a missing path and a nested directory are not', !isRemovable(installed, installed) && !isRemovable(path.join(installed, 'dev.evecyno.nope'), installed) && !isRemovable(deep, installed) && !isRemovable('', installed));
    check('UN-removable-only-installed: a path with .. is refused, even one that resolves to an installed plugin', !isRemovable(`${installed}${path.sep}dev.evecyno.ga${path.sep}..${path.sep}dev.evecyno.ga`, installed) && !isRemovable(`${installed}${path.sep}..${path.sep}installed${path.sep}dev.evecyno.ga`, installed) && !isRemovable(`${a}${path.sep}..`, installed) && !isRemovable(`${installed}${path.sep}..`, installed));
    check('UN-removable-only-installed: a file is not removable', (() => { fs.writeFileSync(path.join(installed, 'file'), 'x'); return !isRemovable(path.join(installed, 'file'), installed); })());
    if (tryLink(outside, path.join(installed, 'dev.evecyno.link'))) {
      check('UN-removable-only-installed: a plugin directory that is a link to outside is not removable', !isRemovable(path.join(installed, 'dev.evecyno.link'), installed) && fs.existsSync(path.join(outside, 'keep.txt')));
      tryLink(a, path.join(installed, 'dev.evecyno.alias'));
      check('UN-removable-only-installed: a link to another installed plugin is not removable either', !isRemovable(path.join(installed, 'dev.evecyno.alias'), installed));
      const viaLink = path.join(fresh('via'), 'installed-link');
      tryLink(installed, viaLink);
      check('UN-removable-only-installed: the installed root may be reached through a link, its children stay removable', isRemovable(path.join(viaLink, 'dev.evecyno.ga'), viaLink) && !isRemovable(path.join(viaLink, 'dev.evecyno.alias'), viaLink));
    } else check('UN-removable-only-installed: a directory link could be made (a symlink, or a junction on Windows)', false);
    check('UN-data-dir-guard: the data directory is built only from a valid plugin id', dataDirOf(userData, 'dev.evecyno.ga') === path.join(userData, 'plugins', 'dev.evecyno.ga') && dataDirOf(userData, 'installed') === undefined && dataDirOf(userData, '..') === undefined
      && dataDirOf(userData, 'dev.evecyno.ga/../../x') === undefined && dataDirOf(userData, '') === undefined);
    check('UN-data-dir-guard: removeDataDir refuses `installed` and a path id and deletes nothing', await codeOf(Promise.resolve().then(() => removeDataDir(userData, 'installed'))) === 'bad_params' && fs.existsSync(a)
      && await codeOf(Promise.resolve().then(() => removeDataDir(userData, '../x'))) === 'bad_params');
  }

  // ---- the order of the steps (fake deps) -------------------------------------------------------------------------------------------------
  const fakeDeps = (calls: string[], states: UninstallState[], over: Partial<UninstallDeps> = {}, dir = '/p/installed/dev.evecyno.x'): UninstallDeps => {
    const rec = (name: string) => (id?: string) => { calls.push(`${name}:${id ?? ''}`); };
    const gone = new Set<string>(); // like the registry, an unregistered plugin is no longer known
    return {
      info: id => (id === 'dev.evecyno.x' && !gone.has(id) ? { name: 'Xray', version: '1.2.3', colorClass: 'c-x', icon: 'plugin', dir } : undefined), removable: () => true,
      closePopout: rec('closePopout'), unregister: async id => { calls.push(`unregister:${id}`); gone.add(id); }, forgetClipboardSubs: rec('forgetClipboardSubs'),
      forgetStorage: rec('forgetStorage'), disposeStorage: rec('disposeStorage'), removeDataDir: rec('removeDataDir'), clearPartition: async id => { calls.push(`clearPartition:${id}`); }, forgetEsi: async id => { calls.push(`forgetEsi:${id}`); },
      forgetTile: rec('forgetTile'), clearTexts: rec('clearTexts'), forgetLostSettings: rec('forgetLostSettings'), dropNotifications: rec('dropNotifications'), forgetPrefs: rec('forgetPrefs'), forgetAi: rec('forgetAi'), revokeGrant: rec('revokeGrant'),
      forgetIssuedKeys: rec('forgetIssuedKeys'), dropClipboardFlag: rec('dropClipboardFlag'), forgetPopout: rec('forgetPopout'), flushStores: () => { calls.push('flushStores'); }, pluginDir: () => dir, bundled: () => false,
      removeFiles: d => { calls.push(`removeFiles:${path.basename(d)}`); }, onState: s => { states.push(s); },
      ...over,
    };
  };
  {
    const calls: string[] = [], states: UninstallState[] = [];
    // the directory must exist for step 4 to remove it
    const dir = path.join(fresh('order'), 'dev.evecyno.x');
    fs.mkdirSync(dir);
    const u = new Uninstaller(fakeDeps(calls, states, {}, dir));
    const end = await u.run('dev.evecyno.x');
    const ID = 'dev.evecyno.x';
    check('UN-steps-order: steps 1-4 each make the R20 calls in order', calls.join() === [`closePopout:${ID}`, `unregister:${ID}`, `forgetClipboardSubs:${ID}`,
      `forgetStorage:${ID}`, `disposeStorage:${ID}`, `removeDataDir:${ID}`, `clearPartition:${ID}`, `forgetEsi:${ID}`,
      `forgetTile:${ID}`, `clearTexts:${ID}`, `forgetLostSettings:${ID}`, `dropNotifications:${ID}`, `forgetPrefs:${ID}`, `forgetAi:${ID}`, `revokeGrant:${ID}`, `forgetIssuedKeys:${ID}`, `dropClipboardFlag:${ID}`, `forgetPopout:${ID}`, 'flushStores',
      'removeFiles:dev.evecyno.x'].join(), calls.join());
    check('UN-steps-order: the states run 1 to 4 with their labels and end done', states.map(s => `${s.phase}${s.step}`).join() === 'running1,running2,running3,running4,done4'
      && states.slice(0, 4).map(s => s.label).join('|') === 'Closing its windows|Removing its storage|Forgetting its layout and tile|Removing its files' && end.phase === 'done' && !u.has(ID));

    // a failing step 2 stops the run; a rerun resumes there and never repeats step 1
    const calls2: string[] = [], states2: UninstallState[] = [];
    let busy = true;
    const dir2 = path.join(fresh('retry'), 'dev.evecyno.x');
    fs.mkdirSync(dir2);
    const u2 = new Uninstaller(fakeDeps(calls2, states2, { removeDataDir: id => { calls2.push(`removeDataDir:${id}`); if (busy) throw Object.assign(new Error('x'), { code: 'EBUSY' }); } }, dir2));
    const first = await quiet(() => u2.run(ID));
    check('UN-retry-from-failed-step: step 2 EBUSY fails with the storage line, steps 3-4 did not run', first.phase === 'failed' && first.step === 2
      && first.error === 'Uninstall failed: its storage could not be removed (a file is in use). Xray is still installed and stopped.' && !calls2.some(c => c.startsWith('forgetTile') || c.startsWith('forgetLostSettings') || c.startsWith('removeFiles')) && u2.has(ID));
    busy = false;
    const second = await u2.run(ID);
    check('UN-retry-from-failed-step: a rerun completes and runs step 1 once in total', second.phase === 'done' && calls2.filter(c => c.startsWith('closePopout')).length === 1 && calls2.filter(c => c.startsWith('unregister')).length === 1
      && calls2.filter(c => c.startsWith('removeDataDir')).length === 2 && calls2.at(-1) === 'removeFiles:dev.evecyno.x' && !u2.has(ID), calls2.join());
    check('UN-retry-from-failed-step: no id, path or name beyond the plugin name is in the error', !/\/|dev\.evecyno/.test(first.error ?? ''));
    // unknown / not removable
    const none = new Uninstaller(fakeDeps([], []));
    check('UN-unknown-plugin: an unknown id is not_found', await codeOf(none.run('dev.evecyno.nope')) === 'not_found');
    const calls3: string[] = [];
    const guarded = new Uninstaller(fakeDeps(calls3, [], { removable: () => false }));
    check('UN-path-escape: a directory that is not removable is refused not_permitted and nothing is touched', await codeOf(guarded.run(ID)) === 'not_permitted' && calls3.length === 0 && !guarded.has(ID));
    // two runs at once share one
    const calls4: string[] = [];
    const u4 = new Uninstaller(fakeDeps(calls4, [], {}, dir));
    const [x, y] = await Promise.all([u4.run(ID), u4.run(ID)]);
    check('UN-one-run-per-plugin: two calls at once make the calls once', x === y && calls4.filter(c => c.startsWith('closePopout')).length === 1);
  }

  // ---- real stores over a temp profile ---------------------------------------------------------------------------------------------------------
  {
    const userData = fresh('profile');
    const installed = path.join(userData, 'plugins', 'installed');
    const A = 'dev.evecyno.una', B = 'dev.evecyno.unb';
    const dirA = plugin(installed, A, 'Alpha', { background: true }), dirB = plugin(installed, B, 'Bravo');
    const outside = fresh('outside');
    const outsideFile = path.join(outside, 'keep.txt');
    fs.writeFileSync(outsideFile, 'keep');
    fs.writeFileSync(path.join(dirA, 'sub.txt'), 'x');
    const linked = tryLink(outside, path.join(dirA, 'out-link'));

    const grants = new GrantStore(path.join(userData, 'grants.json'));
    grants.load();
    const tiles = new TileStore(path.join(userData, 'tiles.json'));
    const prefs = new PluginPrefs(path.join(userData, 'plugin-prefs.json'));
    const issued = new IssuedKeys(path.join(userData, 'issued-keys.json'));
    const clip = new ClipboardService({ file: path.join(userData, 'clipboard-watch.json'), port: { readText: async () => '', hasHint: async () => false } });
    const windows = new WindowStateStore(path.join(userData, 'windows.json'));
    const notes = new NotificationCenter({ muted: () => false });
    const contributions = new Contributions({ tiles, storage: m => storageFor(userData, m, emptyGranted()), activate: async () => { throw new Error('no'); } });
    const services = new ServiceBroker({ activate: async () => { throw new Error('no'); }, validate: async () => ({ ok: true }) });
    // A runtime that holds an overlay and a hotkey per running plugin, and gives them up when the page is stopped.
    const overlays = new Set<string>(), hotkeys = new Set<string>(), pageClosed: string[] = [];
    let destroyLag = 0;
    const live = new Set<string>();
    const runtime: Runtime = {
      start: async (spec: Spec) => { live.add(spec.id); overlays.add(spec.id); hotkeys.add(spec.id); },
      isReady: id => live.has(id), whenReady: async () => {}, send: () => {},
      stop: id => {
        if (!live.delete(id)) return;
        overlays.delete(id); hotkeys.delete(id);
        return new Promise<void>(r => setTimeout(() => { pageClosed.push(id); r(); }, destroyLag));
      },
    };
    const reg: PluginRegistry = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
      dirs: () => [installed], installedDir: installed, grants, prompter: new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }]), services, contributions, runtime, prefs,
      proxyFactory: (): ProxyLike => ({ start: async () => 1, stop: () => {}, watch: () => {} }), egress: () => ({ mode: 'off', watches: [] }),
    });
    await quiet(() => reg.startAll());
    destroyLag = 30;
    const states: UninstallState[] = [];
    // each plugin: storage, a tile, prefs, a grant, issued keys, the clipboard flag, a pop-out spot, a notification, a settings value
    for (const id of [A, B]) {
      const m = reg.manifestOf(id)!;
      const st = storageFor(userData, m, grants.get(id)?.granted ?? emptyGranted());
      st.set('k', { v: id });
      st.flush();
      tiles.set(id, { title: 't', lines: ['l'] });
      prefs.setMuted(id, true); prefs.setOrder([A, B]);
      issued.record(id, `key-${id}`);
      clip.setEnabled(id, true);
      windows.setPopout(id, { bounds: { x: 1, y: 2, width: 300, height: 200 }, pinned: false, open: true });
      notes.post({ kind: 'plugin', pluginId: id, name: 'n', colorClass: 'c-x' }, { title: 't', body: 'b' });
    }
    tiles.flush(); prefs.flush(); issued.flush(); windows.flush();
    const popClosed: string[] = [], esiForgot: string[] = [], aiForgot: string[] = [], lostForgot: string[] = [];
    const stores = {
      userData, registry: { remove: (id: string) => reg.remove(id), manifestOf: (id: string) => reg.manifestOf(id), dirOf: (id: string) => reg.dirOf(id) },
      removable: (dir: string) => isRemovable(dir, installed), bundled: () => false, pluginDir: (id: string) => path.join(installed, id),
      // the real pop-out writes `open: false` when it closes (no quit, no keep-open), then the step forgets the spot
      popouts: { close: (id: string) => { popClosed.push(id); const s = windows.popout(id); if (s) windows.setPopout(id, { ...s, open: false }); } },
      windowState: windows, clipboard: clip, tiles, contributions: { clearTexts: (id: string) => contributions.clearTexts(id), forgetLost: (id: string) => { lostForgot.push(id); contributions.forgetLost(id); } }, notifications: notes, prefs, ai: { forgetPlugin: (id: string) => { aiForgot.push(id); } }, grants, issuedKeys: issued,
      storage: { forget: forgetStorage, dispose: disposeStorage },
      describe: () => ({ colorClass: 'c-x', icon: 'plugin' }), clearPartition: async () => {}, esi: { forget: async (id: string) => { esiForgot.push(id); return true; } }, onState: (s: UninstallState) => { states.push(s); },
    };
    const allBefore = reg.state(A) === 'running' && reg.state(B) === 'running' && overlays.has(A) && hotkeys.has(A) && grants.get(A) !== undefined;
    const pendingFile = path.join(userData, 'uninstall-pending.json');
    const un = new Uninstaller(storeDeps(stores), new PendingUninstalls(pendingFile));
    const end = await un.run(A);
    prefs.flush();
    const reread = {
      tiles: JSON.parse(fs.readFileSync(path.join(userData, 'tiles.json'), 'utf8')),
      prefs: JSON.parse(fs.readFileSync(path.join(userData, 'plugin-prefs.json'), 'utf8')),
      keys: JSON.parse(fs.readFileSync(path.join(userData, 'issued-keys.json'), 'utf8')),
      clip: JSON.parse(fs.readFileSync(path.join(userData, 'clipboard-watch.json'), 'utf8')),
      grants: JSON.parse(fs.readFileSync(path.join(userData, 'grants.json'), 'utf8')),
      win: JSON.parse(fs.readFileSync(path.join(userData, 'windows.json'), 'utf8')),
    };
    const has = (o: unknown, id: string): boolean => JSON.stringify(o).includes(id);
    check('UN-data-gone: the plugin directory, its data directory and its registration are gone', allBefore && end.phase === 'done' && !fs.existsSync(dirA) && !fs.existsSync(path.join(userData, 'plugins', A)) && reg.state(A) === undefined && reg.dirOf(A) === undefined);
    check('UN-data-gone: its tile, prefs, grant, issued keys, clipboard flag and pop-out are gone (on disk too)',
      !tiles.get(A) && !has(reread.tiles, A) && !has(reread.prefs, A) && !has(reread.keys, A) && !has(reread.clip, A) && !has(reread.grants, A) && !has(reread.win, A) && grants.get(A) === undefined && !issued.of(A).size && !clip.isEnabled(A)
      && !windows.openPopouts().includes(A), JSON.stringify({ t: reread.tiles, p: reread.prefs, k: reread.keys, c: reread.clip, g: Object.keys(reread.grants.plugins ?? {}), w: reread.win }));
    check('UN-data-gone: its notifications are dropped, the other plugin keeps its own', !notes.list().some(x => x.source !== 'host' && x.source.pluginId === A) && notes.list().some(x => x.source !== 'host' && x.source.pluginId === B));
    check('UN-data-gone: a second plugin is untouched', fs.existsSync(dirB) && fs.existsSync(path.join(userData, 'plugins', B, 'storage.json')) && reg.state(B) === 'running' && !!tiles.get(B) && has(reread.prefs, B) && has(reread.keys, B)
      && has(reread.clip, B) && grants.get(B) !== undefined && windows.openPopouts().includes(B) && overlays.has(B) && hotkeys.has(B));
    check('UN-running-plugin: the running plugin ends with its overlay and its hotkey released and its page destroyed before the delete', !overlays.has(A) && !hotkeys.has(A) && pageClosed.includes(A) && !live.has(A));
    check('UN-popout-closed: its pop-out was closed, with no reopen flag at the next start', popClosed.join() === A && !new WindowStateStore(path.join(userData, 'windows.json')).openPopouts().includes(A) && new WindowStateStore(path.join(userData, 'windows.json')).openPopouts().includes(B));
    check('UN-links-not-followed: a directory link could be made inside the plugin directory', linked);
    if (linked) check('UN-links-not-followed: a link inside the plugin directory is removed, its target stays', fs.existsSync(outsideFile) && fs.readFileSync(outsideFile, 'utf8') === 'keep');
    check('UN-esi-forget: step 2 forgets the plugin\'s cached ESI answers (its whole partition), once, and the other plugin\'s stay', esiForgot.join() === A, esiForgot.join());
    check('UN-ai-forget: step 3 makes the AI service forget the plugin (its policy, usage and open streams), once, and no other plugin', aiForgot.join() === A, aiForgot.join());
    check('UN-storedeps-forget-lost: storeDeps wires forgetLostSettings to contributions.forgetLost once with the id', end.phase === 'done' && lostForgot.join() === A, lostForgot.join());
    check('UN-states: the run reported 1 to 4 and done for the plugin only', states.every(s => s.id === A) && states.at(-1)?.phase === 'done');
  }

  // ---- a failed uninstall stays listed and survives a restart ----------------------------------------------------------------------------
  {
    const userData = fresh('tomb');
    const installed = path.join(userData, 'plugins', 'installed');
    const A = 'dev.evecyno.ta', B = 'dev.evecyno.tb';
    const dirA = plugin(installed, A, 'Alpha'), dirB = plugin(installed, B, 'Bravo');
    const pendingFile = path.join(userData, 'uninstall-pending.json');
    const mkRegistry = (pending: PendingUninstalls): PluginRegistry => {
      const grants = new GrantStore(path.join(userData, 'grants.json'));
      grants.load();
      const contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: async () => { throw new Error('no'); } });
      const services = new ServiceBroker({ activate: async () => { throw new Error('no'); }, validate: async () => ({ ok: true }) });
      const runtime: Runtime = { start: async () => {}, isReady: () => false, whenReady: async () => {}, send: () => {}, stop: () => {} };
      return new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
        dirs: () => [installed], installedDir: installed, grants, prompter: new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }]), services, contributions, runtime,
        proxyFactory: (): ProxyLike => ({ start: async () => 1, stop: () => {}, watch: () => {} }), egress: () => ({ mode: 'off', watches: [] }), skip: id => pending.has(id),
      });
    };
    const pending1 = new PendingUninstalls(pendingFile);
    const reg1 = mkRegistry(pending1);
    await quiet(() => reg1.startAll());
    let jam = true;
    const mkDeps = (reg: PluginRegistry, calls: string[]): UninstallDeps => fakeDeps(calls, [], {
      info: id => { const m = reg.manifestOf(id), dir = reg.dirOf(id); return m && dir ? { name: m.name, version: m.version, colorClass: 'c-x', icon: 'plugin', dir } : undefined; },
      removable: d => isRemovable(d, installed), pluginDir: id => path.join(installed, id), unregister: id => reg.remove(id), removeFiles: d => { calls.push('removeFiles'); if (jam) throw Object.assign(new Error('x'), { code: 'EBUSY' }); removePluginFiles(d); },
    });
    const calls1: string[] = [];
    const un1 = new Uninstaller(mkDeps(reg1, calls1), pending1);
    let changes = 0;
    un1.onChange(() => { changes++; });
    const failed4 = await quiet(() => un1.run(A));
    const t1 = un1.tombstones();
    check('UN-tombstone: a step-4 failure leaves a row for the plugin although it is no longer registered', failed4.phase === 'failed' && failed4.step === 4 && reg1.manifestOf(A) === undefined && t1.length === 1 && t1[0].id === A && t1[0].name === 'Alpha'
      && t1[0].version === '1.0.0' && t1[0].state.phase === 'failed' && t1[0].state.step === 4 && t1[0].state.error === failed4.error && fs.existsSync(dirA) && changes > 0);
    check('UN-tombstone: the pending run is on disk (and nothing else of the plugin: no path in the error)', fs.existsSync(pendingFile) && JSON.parse(fs.readFileSync(pendingFile, 'utf8')).runs[A].next === 4 && !/\/|dev\.evecyno/.test(failed4.error ?? ''));
    // restart: fresh stores over the same profile
    const pending2 = new PendingUninstalls(pendingFile);
    const reg2 = mkRegistry(pending2);
    const scan2 = await quiet(async () => { await reg2.startAll(); return reg2.list().map(e => e.id); });
    const calls2: string[] = [];
    const un2 = new Uninstaller(mkDeps(reg2, calls2), pending2);
    const t2 = un2.tombstones();
    check('UN-tombstone: after a restart the half-removed plugin is not loaded, the other one is, and the row with Retry is back', scan2.join() === B && reg2.manifestOf(A) === undefined && un2.has(A) && t2.length === 1 && t2[0].id === A
      && t2[0].state.phase === 'failed' && t2[0].state.step === 4 && (t2[0].state.error ?? '').startsWith('Uninstall failed: its files could not be removed'), JSON.stringify(t2));
    check('UN-tombstone: an added directory of the pending id is refused too', reg2.addPluginDir(dirA).ok === false && reg2.manifestOf(A) === undefined);
    jam = false;
    const done = await un2.run(A);
    check('UN-tombstone: Retry after the restart completes from step 4 only, deletes the directory and clears the record', done.phase === 'done' && calls2.join() === 'removeFiles' && !fs.existsSync(dirA) && !un2.has(A) && un2.tombstones().length === 0
      && !JSON.stringify(JSON.parse(fs.readFileSync(pendingFile, 'utf8'))).includes(A) && fs.existsSync(dirB));
    check('UN-tombstone: a third start loads the other plugin and finds no pending run', (() => { const p3 = new PendingUninstalls(pendingFile); return p3.ids().length === 0; })());
    // a record without an error text (the app died mid-run) reads as an unfinished run with the plain copy
    fs.writeFileSync(pendingFile, JSON.stringify({ version: 1, runs: { 'dev.evecyno.tc': { name: 'Charlie', version: '1.0.0', colorClass: 'c-x', icon: 'plugin', dir: path.join(installed, 'dev.evecyno.tc'), next: 2 } } }));
    const crashed = new Uninstaller(mkDeps(reg2, []), new PendingUninstalls(pendingFile)).tombstones();
    check('UN-tombstone: a run that never reported (the app died) reads "Uninstall did not finish. Retry." at the step it reached', crashed.length === 1 && crashed[0].state.error === 'Uninstall did not finish. Retry.' && crashed[0].state.step === 2);
    // a corrupt record file is ignored (quarantined by the reader)
    fs.writeFileSync(pendingFile, '{ not json');
    check('UN-tombstone: a corrupt record file reads as no pending runs', new PendingUninstalls(pendingFile).ids().length === 0);
  }

  // ---- a locked record file (Windows busy read) -------------------------------------------------------------------------------------------
  {
    const f = path.join(fresh('busy'), 'uninstall-pending.json');
    const rec = { name: 'Alpha', version: '1.0.0', colorClass: 'c-x', icon: 'plugin', next: 3 as const };
    new PendingUninstalls(f).set('dev.evecyno.ba', rec);
    new PendingUninstalls(f).set('dev.evecyno.bb', rec);
    const locked = (failures: number) => { let calls = 0; return { readFileSync: (file: string, enc: 'utf8') => { if (calls++ < failures) throw Object.assign(new Error('x'), { code: 'EBUSY' }); return fs.readFileSync(file, enc); }, win32: true, sleep: () => {} }; };
    const once = quietSync(() => new PendingUninstalls(f, locked(10)));
    check('UN-busy-retry: a record file that is locked at start is read again at the first question', once.has('dev.evecyno.ba') && once.ids().length === 2);
    const stuck = quietSync(() => new PendingUninstalls(f, locked(1000)));
    const before = fs.readFileSync(f, 'utf8');
    let code = 'ok';
    try { quietSync(() => stuck.set('dev.evecyno.bc', rec)); } catch (e) { code = (e as { code?: string }).code ?? 'other'; }
    check('UN-busy-retry: while the file stays locked a write is refused and the records in it are not overwritten', code === 'unavailable' && fs.readFileSync(f, 'utf8') === before && JSON.parse(before).runs['dev.evecyno.ba'] !== undefined);
  }

  // ---- the pending record is not trusted ------------------------------------------------------------------------------------------
  {
    const mkReg = (userData: string, roots: string[], installed: string, pending: PendingUninstalls): { reg: PluginRegistry; grants: GrantStore } => {
      const grants = new GrantStore(path.join(userData, 'grants.json'));
      grants.load();
      const contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: async () => { throw new Error('no'); } });
      const services = new ServiceBroker({ activate: async () => { throw new Error('no'); }, validate: async () => ({ ok: true }) });
      const live = new Set<string>();
      const runtime: Runtime = { start: async (spec: Spec) => { live.add(spec.id); }, isReady: id => live.has(id), whenReady: async () => {}, send: () => {}, stop: id => { live.delete(id); } };
      const reg = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
        dirs: () => roots, installedDir: installed, grants, prompter: new ScriptedPrompter([{ decision: 'allow' }, { decision: 'allow' }, { decision: 'allow' }]), services, contributions, runtime,
        proxyFactory: (): ProxyLike => ({ start: async () => 1, stop: () => {}, watch: () => {} }), egress: () => ({ mode: 'off', watches: [] }), skip: id => pending.has(id),
      });
      return { reg, grants };
    };
    const depsOver = (reg: PluginRegistry, installed: string, calls: string[]): UninstallDeps => fakeDeps(calls, [], {
      info: id => { const m = reg.manifestOf(id), dir = reg.dirOf(id); return m && dir ? { name: m.name, version: m.version, colorClass: 'c-x', icon: 'plugin', dir } : undefined; },
      removable: d => isRemovable(d, installed), pluginDir: id => path.join(installed, id), unregister: id => reg.remove(id), removeFiles: d => { calls.push('removeFiles'); removePluginFiles(d); },
    });
    const run = (name: string, extra: Record<string, unknown> = {}) => ({ name, version: '1.0.0', colorClass: 'c-x', icon: 'plugin', next: 4, ...extra });

    // probe A: a record for a ghost id that names another plugin's directory deletes nothing of that plugin
    {
      const userData = fresh('probea');
      const installed = path.join(userData, 'plugins', 'installed');
      const victim = plugin(installed, 'dev.evecyno.victim', 'Victim');
      const pendingFile = path.join(userData, 'uninstall-pending.json');
      fs.writeFileSync(pendingFile, JSON.stringify({ version: 1, runs: { 'dev.evecyno.ghost': run('Ghost', { dir: victim }) } }));
      const pending = new PendingUninstalls(pendingFile);
      const { reg } = mkReg(userData, [installed], installed, pending);
      await quiet(() => reg.startAll());
      const calls: string[] = [];
      const u = new Uninstaller(depsOver(reg, installed, calls), pending);
      const r = await u.run('dev.evecyno.ghost');
      check('UN-record-ghost-id: a record for a ghost id that names another plugin\'s directory deletes nothing of it (the path comes from the id)', r.phase === 'done' && fs.existsSync(victim) && reg.state('dev.evecyno.victim') === 'running' && !calls.includes('removeFiles'), `${r.phase} ${calls.join()}`);
      check('UN-record-ghost-id: the record is cleared by the run', !u.has('dev.evecyno.ghost') && !JSON.stringify(JSON.parse(fs.readFileSync(pendingFile, 'utf8'))).includes('ghost'));
    }
    // probe B: a record naming a bundled plugin does not hide it and cannot remove it
    {
      const userData = fresh('probeb');
      const installed = path.join(userData, 'plugins', 'installed');
      const bundled = fresh('bundled');
      const BB = 'dev.evecyno.bb';
      const bdir = plugin(bundled, BB, 'Bundled');
      const data = path.join(userData, 'plugins', BB);
      fs.mkdirSync(data, { recursive: true });
      fs.writeFileSync(path.join(data, 'storage.json'), '{}');
      const pendingFile = path.join(userData, 'uninstall-pending.json');
      fs.writeFileSync(pendingFile, JSON.stringify({ version: 1, runs: { [BB]: run('Bundled', { next: 1, dir: bdir }) } }));
      const pending = new PendingUninstalls(pendingFile);
      const { reg, grants } = mkReg(userData, [bundled, installed], installed, pending);
      await quiet(() => reg.startAll());
      const calls: string[] = [];
      const u = new Uninstaller(depsOver(reg, installed, calls), pending);
      check('UN-record-bundled: the skip covers the installed root only: the bundled plugin is registered and running', reg.state(BB) === 'running' && grants.get(BB) !== undefined);
      check('UN-record-bundled: its record lists no row and is no run', u.tombstones().length === 0 && !u.has(BB) && !JSON.stringify(JSON.parse(fs.readFileSync(pendingFile, 'utf8'))).includes(BB));
      const code = await codeOf(u.run(BB));
      check('UN-record-bundled: Retry is not_permitted, and its data directory, grant, files and registration are untouched', code === 'not_permitted' && fs.existsSync(path.join(data, 'storage.json')) && grants.get(BB) !== undefined && fs.existsSync(bdir) && reg.state(BB) === 'running' && calls.length === 0, `${code} ${calls.join()}`);
      // the same record, but only after the registry knows the plugin: the run itself drops it
      fs.writeFileSync(pendingFile, JSON.stringify({ version: 1, runs: { [BB]: run('Bundled', { next: 1 }) } }));
      const u2 = new Uninstaller(depsOver(reg, installed, []), new PendingUninstalls(pendingFile));
      check('UN-record-bundled: a fresh Uninstaller over such a record refuses it and drops it', await codeOf(u2.run(BB)) === 'not_permitted' && !u2.has(BB));
    }
    // the record file: bounded, validated, no path
    {
      const userData = fresh('recfile');
      const f = path.join(userData, 'uninstall-pending.json');
      const good = run('Good');
      const write = (runs: Record<string, unknown>) => fs.writeFileSync(f, JSON.stringify({ version: 1, runs }));
      write({ 'dev.evecyno.ok': good, 'dev.evecyno.long': run('x'.repeat(300)), 'dev.evecyno.cls': run('C', { colorClass: '"><img src=x>' }), 'dev.evecyno.icn': run('I', { icon: 'a b' }), 'dev.evecyno.err': run('E', { error: 'e'.repeat(900) }),
        'dev.evecyno.step': run('S', { next: 9 }), '../escape': good, 'Dev.Evecyno.Up': good, 'one': good, 'dev.evecyno.dir': run('D', { dir: '/etc' }) });
      const p = new PendingUninstalls(f);
      const w = console.warn; const warned: string[] = []; console.warn = (...a: unknown[]) => { warned.push(String(a[0])); };
      const p2 = new PendingUninstalls(f);
      console.warn = w;
      check('UN-record-validated: only well-formed records for valid plugin ids load (strings bounded, the page-bound ones token-shaped), one log code', p.ids().sort().join() === 'dev.evecyno.dir,dev.evecyno.ok' && warned.join() === 'PLUGIN_UNINSTALL_RECORD_DROPPED' && p2.ids().length === 2, p.ids().join());
      check('UN-record-validated: a stored dir is ignored and never kept', !('dir' in (p.get('dev.evecyno.dir') ?? {})));
      const many: Record<string, unknown> = {};
      for (let i = 0; i < 400; i++) many[`dev.evecyno.p${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`] = good;
      write(many);
      check('UN-record-validated: at most 256 records load', new PendingUninstalls(f).ids().length === 256);
      fs.writeFileSync(f, JSON.stringify({ version: 1, runs: { 'dev.evecyno.ok': { ...good, name: 'n'.repeat(400_000) } } }));
      check('UN-record-validated: a record file over 256 KiB is ignored', new PendingUninstalls(f).ids().length === 0);
    }
    // A final delete that cannot be saved keeps the record in memory and does not claim the files are still there
    {
      const userData = fresh('n1');
      const pdir = path.join(userData, 'rec');
      const pf = path.join(pdir, 'uninstall-pending.json');
      const installed = path.join(userData, 'plugins', 'installed');
      const dir = plugin(installed, 'dev.evecyno.nn', 'Nn');
      const pending = new PendingUninstalls(pf);
      const { reg } = mkReg(userData, [installed], installed, pending);
      await quiet(() => reg.startAll());
      const calls: string[] = [];
      const u = new Uninstaller({ ...depsOver(reg, installed, calls), removeFiles: d => { removePluginFiles(d); fs.rmSync(pdir, { recursive: true, force: true }); fs.writeFileSync(pdir, 'x'); } }, pending);
      const r = await quiet(() => u.run('dev.evecyno.nn'));
      check('UN-final-delete-unsaved: the files are gone, the run reports not finished (not "files could not be removed"), the record and its row stay', !fs.existsSync(dir) && r.phase === 'failed' && r.error === 'Uninstall did not finish. Retry.'
        && u.has('dev.evecyno.nn') && u.tombstones().length === 1, JSON.stringify(r));
    }
    // The record of a later step carries no error of an earlier one
    {
      const userData = fresh('n2');
      const installed = path.join(userData, 'plugins', 'installed');
      plugin(installed, 'dev.evecyno.ne', 'Ne');
      const pf = path.join(userData, 'uninstall-pending.json');
      const pending = new PendingUninstalls(pf);
      const { reg } = mkReg(userData, [installed], installed, pending);
      await quiet(() => reg.startAll());
      let busy = true;
      let seen: { next?: number; error?: string } = {};
      const u = new Uninstaller({ ...depsOver(reg, installed, []), removeDataDir: () => { if (busy) throw Object.assign(new Error('x'), { code: 'EBUSY' }); }, forgetTile: () => { seen = JSON.parse(fs.readFileSync(pf, 'utf8')).runs['dev.evecyno.ne']; } }, pending);
      const first = await quiet(() => u.run('dev.evecyno.ne'));
      busy = false;
      const second = await u.run('dev.evecyno.ne');
      check('UN-record-no-stale-error: after the retry passed step 2 the record reads step 3 with no error text', first.step === 2 && first.error !== undefined && second.phase === 'done' && seen.next === 3 && seen.error === undefined, JSON.stringify(seen));
    }
    // A registered plugin resumes at step 1 whatever the record says
    {
      const userData = fresh('r2n1');
      const installed = path.join(userData, 'plugins', 'installed');
      const dir = plugin(installed, 'dev.evecyno.live', 'Live');
      const pendingFile = path.join(userData, 'uninstall-pending.json');
      fs.writeFileSync(pendingFile, JSON.stringify({ version: 1, runs: { 'dev.evecyno.live': run('Live') } })); // next: 4
      const { reg } = mkReg(userData, [installed], installed, new PendingUninstalls('')); // the startup skip bypassed
      await quiet(() => reg.startAll());
      const calls: string[] = [];
      const base = depsOver(reg, installed, calls);
      const u = new Uninstaller({ ...base, unregister: async id => { calls.push('unregister'); await base.unregister(id); }, revokeGrant: () => { calls.push('revoke'); } }, new PendingUninstalls(pendingFile));
      const r = await u.run('dev.evecyno.live');
      check('UN-registered-resumes-at-1: a registered running plugin with a record at step 4 runs steps 1-3 before its files go', r.phase === 'done' && calls.indexOf('unregister') >= 0 && calls.indexOf('unregister') < calls.indexOf('revoke') && calls.indexOf('revoke') < calls.indexOf('removeFiles') && !fs.existsSync(dir), calls.join());
    }
    // A store clears its dirty flag only after a successful write
    {
      const userData = fresh('r2n2');
      const tf = path.join(userData, 'tiles.json'), wf = path.join(userData, 'windows.json');
      const tiles = new TileStore(tf);
      tiles.set('dev.evecyno.t', { title: 't', lines: ['l'] });
      tiles.set('dev.evecyno.o', { title: 'o', lines: ['l'] });
      const win = new WindowStateStore(wf);
      const spot = { bounds: { x: 1, y: 2, width: 300, height: 200 } };
      win.setPopout('dev.evecyno.t', spot);
      win.setPopout('dev.evecyno.o', spot);
      tiles.flush(); win.flush();
      tiles.forget('dev.evecyno.t'); win.setPopout('dev.evecyno.t', null);
      // A directory in place of each file makes the atomic rename fail on Linux and Windows alike (chmod does nothing for a Windows directory).
      fs.rmSync(tf); fs.rmSync(wf); fs.mkdirSync(tf); fs.mkdirSync(wf);
      const f1 = [quietSync(() => tiles.flush()), quietSync(() => win.flush())];
      fs.rmdirSync(tf); fs.rmdirSync(wf);
      const f2 = [tiles.flush(), win.flush()];
      const onDisk = JSON.parse(fs.readFileSync(tf, 'utf8')).tiles, wOnDisk = JSON.parse(fs.readFileSync(wf, 'utf8')).popouts;
      check('UN-store-dirty-after-write: a failed write is retried by the next flush (tiles and windows.json)', f1.join() === 'false,false' && f2.join() === 'true,true' && !('dev.evecyno.t' in onDisk) && 'dev.evecyno.o' in onDisk && !('dev.evecyno.t' in wOnDisk), `${f1} ${f2} ${Object.keys(onDisk)} ${Object.keys(wOnDisk)}`);
    }
    // A record for a bundled id is refused even when its plugin failed to register
    {
      const userData = fresh('r2n3');
      const bundled = fresh('r2n3b');
      const BB = 'dev.evecyno.brk';
      plugin(bundled, BB, 'Broken', { main: 'missing.html' });
      const data = path.join(userData, 'plugins', BB);
      fs.mkdirSync(data, { recursive: true });
      fs.writeFileSync(path.join(data, 'storage.json'), '{}');
      const pendingFile = path.join(userData, 'uninstall-pending.json');
      fs.writeFileSync(pendingFile, JSON.stringify({ version: 1, runs: { [BB]: run('Broken', { next: 1 }) } }));
      const calls: string[] = [];
      const u = new Uninstaller(fakeDeps(calls, [], { info: () => undefined, bundled: id => fs.existsSync(path.join(bundled, id)) }), new PendingUninstalls(pendingFile));
      const listed = u.tombstones().length;
      const code = await codeOf(u.run(BB));
      check('UN-record-bundled-unregistered: a record for a bundled id lists no row, is refused and touches nothing', listed === 0 && code === 'not_permitted' && !u.has(BB) && calls.length === 0 && fs.existsSync(path.join(data, 'storage.json')), `${listed} ${code} ${calls.join()}`);
    }
    // step 3 flushes the debounced stores and fails when one did not persist
    {
      const userData = fresh('n3');
      const installed = path.join(userData, 'plugins', 'installed');
      plugin(installed, 'dev.evecyno.nf', 'Nf');
      const pending = new PendingUninstalls(path.join(userData, 'uninstall-pending.json'));
      const { reg } = mkReg(userData, [installed], installed, pending);
      await quiet(() => reg.startAll());
      let ok = false;
      const calls: string[] = [];
      const u = new Uninstaller({ ...depsOver(reg, installed, calls), flushStores: () => { calls.push('flushStores'); if (!ok) throw Object.assign(new Error('x'), { code: 'EBUSY' }); } }, pending);
      const first = await quiet(() => u.run('dev.evecyno.nf'));
      check('UN-step3-flush: a store that did not persist fails step 3 and the files are not removed yet', first.phase === 'failed' && first.step === 3 && !calls.includes('removeFiles') && fs.existsSync(path.join(installed, 'dev.evecyno.nf')));
      ok = true;
      const second = await u.run('dev.evecyno.nf');
      check('UN-step3-flush: the retry flushes again and finishes', second.phase === 'done' && calls.filter(c => c === 'flushStores').length === 2 && !fs.existsSync(path.join(installed, 'dev.evecyno.nf')));
      const bad = storeDeps({ userData, registry: { remove: async () => {}, manifestOf: () => undefined, dirOf: () => undefined }, removable: () => true, bundled: () => false, pluginDir: () => '', popouts: { close: () => {} }, windowState: { setPopout: () => {}, flush: () => false },
        clipboard: { forget: () => {}, dropPlugin: () => {} }, tiles: { forget: () => {}, flush: () => true }, contributions: { clearTexts: () => {}, forgetLost: () => {} }, notifications: { dropFor: () => {} }, prefs: { forget: () => {} }, ai: { forgetPlugin: () => {} },
        grants: { revoke: () => ({ saved: true }) }, issuedKeys: { forget: () => {}, flush: () => true }, storage: { forget: () => {}, dispose: () => {} }, describe: () => ({ colorClass: 'c', icon: 'i' }), clearPartition: async () => {}, esi: { forget: async () => true }, onState: () => {} });
      check('UN-step3-flush: storeDeps fails when windows.json (or tiles, or the issued keys) could not be written', (() => { try { bad.flushStores(); return false; } catch (e) { return (e as { code?: string }).code === 'unavailable'; } })());
    }
  }

  // ---- the test-build fault seam is unreachable in a product build ----------------------------------------------------------------------------
  {
    const calls: string[] = [];
    const base = fakeDeps(calls, []);
    let hit = 0;
    const fault = (): void => { hit++; throw Object.assign(new Error('x'), { code: 'EBUSY' }); };
    const prod = withFault(base, fault, false);
    prod.forgetStorage('dev.evecyno.ft');
    check('UN-fault-seam: with testBuild false the deps are the same object and the fault never runs', prod === base && hit === 0);
    let code = '';
    try { withFault(base, fault, true).forgetStorage('dev.evecyno.ft'); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    check('UN-fault-seam: in a test build the fault runs before step 2 and its error code is kept', code === 'EBUSY' && hit === 1);
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    check('UN-fault-seam: main.ts hands the seam over only under TEST_BUILD', /withFault\([\s\S]*?TEST_BUILD \? o\.uninstallFault : undefined, TEST_BUILD\)/.test(main) && (main.match(/o\.uninstallFault/g) ?? []).length === 1);
  }

  // ---- the data directory is deleted only through a checked path, step 3 reports an unsaved revoke, the storeDeps guard is wired ----------
  {
    const userData = fresh('datadir');
    const id = 'dev.evecyno.dd';
    const dd = path.join(userData, 'plugins', id);
    fs.mkdirSync(dd, { recursive: true });
    fs.writeFileSync(path.join(dd, 'storage.json'), '{}');
    removeDataDir(userData, id);
    check('UN-data-dir-guard: a real data directory is removed, a missing one is done', !fs.existsSync(dd) && (() => { removeDataDir(userData, id); return true; })());
    const outside = fresh('ddout');
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
    const linked = tryLink(outside, dd);
    removeDataDir(userData, id);
    check('UN-data-dir-guard: a data directory that is a link is unlinked and its target stays', linked && !fs.existsSync(dd) && fs.existsSync(path.join(outside, 'keep.txt')));
    fs.writeFileSync(dd, 'not a directory');
    check('UN-data-dir-guard: something that is not a real data directory (a file) is refused not_permitted and kept', await codeOf(Promise.resolve().then(() => removeDataDir(userData, id))) === 'not_permitted' && fs.existsSync(dd));
    fs.rmSync(dd);
    // wiring: the guard of storeDeps refuses a fixture-root plugin and touches nothing
    const fixtures = fresh('ddfix');
    const fxDir = plugin(fixtures, 'dev.evecyno.fx');
    const calls: string[] = [];
    const never = (n: string) => () => { calls.push(n); };
    const deps = storeDeps({
      userData, registry: { remove: async () => { calls.push('remove'); }, manifestOf: () => ({ name: 'Fx', version: '1.0.0' }), dirOf: () => fxDir }, bundled: () => false, removable: d => isRemovable(d, path.join(userData, 'plugins', 'installed')), pluginDir: id => path.join(userData, 'plugins', 'installed', id),
      popouts: { close: never('popout') }, windowState: { setPopout: never('win'), flush: () => true }, clipboard: { forget: never('clip'), dropPlugin: never('clip') }, tiles: { forget: never('tile'), flush: () => true }, contributions: { clearTexts: never('tx'), forgetLost: never('tx') },
      notifications: { dropFor: never('n') }, prefs: { forget: never('pr') }, ai: { forgetPlugin: never('ai') }, grants: { revoke: () => { calls.push('grant'); return { saved: true }; } }, issuedKeys: { forget: never('k'), flush: () => true },
      storage: { forget: never('sf'), dispose: never('sd') }, describe: () => ({ colorClass: 'c-x', icon: 'plugin' }), clearPartition: async () => { calls.push('part'); }, esi: { forget: async () => { calls.push('esi'); } }, onState: () => {},
    });
    const code = await codeOf(new Uninstaller(deps).run('dev.evecyno.fx'));
    check('UN-path-escape: storeDeps carries the guard: a fixture-root plugin is not_permitted and nothing is touched', code === 'not_permitted' && calls.length === 0 && fs.existsSync(fxDir), `${code} ${calls.join()}`);
    // step 3 fails when the grants did not save
    const ok = storeDeps({ ...{ userData, registry: { remove: async () => {}, manifestOf: () => ({ name: 'Fx', version: '1.0.0' }), dirOf: () => fxDir }, bundled: () => false, removable: () => true, pluginDir: () => fxDir, popouts: { close: never('p') }, windowState: { setPopout: never('w'), flush: () => true },
      clipboard: { forget: never('c'), dropPlugin: never('c') }, tiles: { forget: never('t'), flush: () => true }, contributions: { clearTexts: never('x'), forgetLost: never('x') }, notifications: { dropFor: never('n') }, prefs: { forget: never('p') }, ai: { forgetPlugin: never('ai') },
      issuedKeys: { forget: never('k'), flush: () => true }, storage: { forget: never('s'), dispose: never('s') }, describe: () => ({ colorClass: 'c-x', icon: 'plugin' }), clearPartition: async () => {}, esi: { forget: async () => true }, onState: () => {} },
      grants: { revoke: () => ({ saved: false }) } });
    check('UN-step3-unsaved-grant: a grant that could not be saved fails step 3 (it is not reported done)', await codeOf(Promise.resolve().then(() => ok.revokeGrant('dev.evecyno.fx'))) === 'unavailable');
  }

  // ---- an uninstall that meets a Characters revoke still wiping removes the grant after it ------------------------------------------
  {
    const userData = fresh('race');
    const installed = path.join(userData, 'plugins', 'installed');
    const id = 'dev.evecyno.race';
    const perms = { permissions: { characters: 'all' } };
    plugin(installed, id, 'Racer', perms);
    const pendingFile = path.join(userData, 'uninstall-pending.json'), grantsFile = path.join(userData, 'grants.json');
    const mkReg = (grants: GrantStore, prompter: ScriptedPrompter, pending: PendingUninstalls, resetPlugin?: () => Promise<void>): PluginRegistry => {
      const contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: async () => { throw new Error('no'); } });
      const services = new ServiceBroker({ activate: async () => { throw new Error('no'); }, validate: async () => ({ ok: true }) });
      const live = new Set<string>();
      const runtime: Runtime = { start: async (spec: Spec) => { live.add(spec.id); }, isReady: i => live.has(i), whenReady: async () => {}, send: () => {}, stop: i => { live.delete(i); } };
      return new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
        dirs: () => [installed], installedDir: installed, grants, prompter, services, contributions, runtime, skip: i => pending.has(i), resetPlugin,
        proxyFactory: (): ProxyLike => ({ start: async () => 1, stop: () => {}, watch: () => {} }), egress: () => ({ mode: 'off', watches: [] }),
      });
    };
    const grants = new GrantStore(grantsFile);
    grants.load();
    const pending = new PendingUninstalls(pendingFile);
    let wiping = false, release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const reg = mkReg(grants, new ScriptedPrompter([{ decision: 'allow' }]), pending, async () => { wiping = true; await gate; }); // the partition clear that takes a while
    await quiet(() => reg.startAll());
    const before = grants.get(id) !== undefined && reg.state(id) === 'running';
    const revoking = quiet(() => codeOf(reg.revoke(id, 'characters')));
    for (let i = 0; i < 200 && !wiping; i++) await new Promise<void>(r => setImmediate(r));
    const states: UninstallState[] = [];
    const deps = fakeDeps([], states, {
      info: i => { const m = reg.manifestOf(i), dir = reg.dirOf(i); return m && dir ? { name: m.name, version: m.version, colorClass: 'c-x', icon: 'plugin', dir } : undefined; },
      removable: d => isRemovable(d, installed), pluginDir: i => path.join(installed, i), unregister: i => reg.remove(i), removeFiles: removePluginFiles,
      revokeGrant: storeDeps({ grants } as unknown as UninstallStores).revokeGrant, // the product's step-3 grant call over the live store
    });
    const running = new Uninstaller(deps, pending).run(id);
    for (let i = 0; i < 50; i++) await new Promise<void>(r => setImmediate(r));
    const waited = states.at(-1)?.phase === 'running' && states.at(-1)?.step === 3;
    release();
    const [end, rc] = await Promise.all([quiet(() => running), revoking]);
    const reread = new GrantStore(grantsFile);
    reread.load();
    check('UN-revoke-race: step 3 waits for the Characters revoke that is still wiping', before && wiping && waited, `${before} ${wiping} ${states.map(s => `${s.phase}${s.step}`).join()}`);
    check('UN-revoke-race: the grant is gone once both ended, in memory and on disk', end.phase === 'done' && rc === 'ok' && grants.get(id) === undefined && reread.get(id) === undefined, `${end.phase} ${rc} ${grants.get(id) !== undefined} ${reread.get(id) !== undefined}`);
    // the same id installed again starts over the same profile without the old grant: it is asked again
    plugin(installed, id, 'Racer', perms);
    const asked = new ScriptedPrompter([{ decision: 'allow' }]);
    const reg2 = mkReg(reread, asked, new PendingUninstalls(pendingFile));
    await quiet(() => reg2.startAll());
    check('UN-revoke-race-reinstall: a reinstall of the same id starts without the grant (the user is asked again)', asked.calls === 1 && reg2.state(id) === 'running' && reread.get(id)?.revoked === undefined && reread.get(id)?.granted.characters === 'all',
      `${asked.calls} ${reg2.state(id)}`);
  }

  // ---- a failing esi.forget never fails the uninstall --------------------------------------------------------------------------------------
  {
    const ID = 'dev.evecyno.x';
    const dir = path.join(fresh('esi'), ID);
    fs.mkdirSync(dir);
    for (const [how, forgetEsi] of [
      ['rejects', async () => { throw { code: 'sidecar_down', message: 'cynod is not running' }; }],
      ['throws', () => { throw Object.assign(new Error('x'), { code: 'unsupported' }); }],
    ] as const) {
      const calls: string[] = [], states: UninstallState[] = [], warned: unknown[][] = [];
      const u = new Uninstaller(fakeDeps(calls, states, { forgetEsi: forgetEsi as unknown as UninstallDeps['forgetEsi'] }, dir));
      fs.mkdirSync(dir, { recursive: true });
      const w = console.warn; console.warn = (...a: unknown[]) => { warned.push(a); };
      let end: UninstallState;
      try { end = await u.run(ID); } finally { console.warn = w; }
      const code = how === 'rejects' ? 'sidecar_down' : 'unsupported';
      check(`UN-esi-forget-best-effort: an esi.forget that ${how} is logged by its code and step 2 still finishes (the run ends done)`,
        end.phase === 'done' && states.map(s => `${s.phase}${s.step}`).join() === 'running1,running2,running3,running4,done4' && calls.includes(`clearPartition:${ID}`) && calls.includes(`forgetTile:${ID}`) && !u.has(ID)
        && warned.length === 1 && JSON.stringify(warned[0]) === JSON.stringify(['PLUGIN_UNINSTALL_ESI_FORGET_FAILED', code]), `${end.phase} ${JSON.stringify(warned)} ${calls.join()}`);
    }
  }

  // ---- esi.keepPartitions after the first registry scan (catches an uninstall that ran while cynod was down) ---------------------------------
  {
    const userData = fresh('keep');
    const installed = path.join(userData, 'plugins', 'installed');
    const A = 'dev.evecyno.ka', B = 'dev.evecyno.kb', C = 'dev.evecyno.kc';
    plugin(installed, A, 'Alpha'); plugin(installed, B, 'Bravo'); plugin(installed, C, 'Charlie');
    fs.writeFileSync(path.join(installed, C, 'plugin.json'), '{"id":'); // a plugin that does not load keeps nothing either
    const pending = new PendingUninstalls(path.join(userData, 'uninstall-pending.json'));
    pending.set(A, { name: 'Alpha', version: '1.0.0', colorClass: 'c-x', icon: 'plugin', next: 2 }); // its uninstall stopped after step 1
    const grants = new GrantStore(path.join(userData, 'grants.json'));
    grants.load();
    const contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: async () => { throw new Error('no'); } });
    const services = new ServiceBroker({ activate: async () => { throw new Error('no'); }, validate: async () => ({ ok: true }) });
    const runtime: Runtime = { start: async () => {}, isReady: () => false, whenReady: async () => {}, send: () => {}, stop: () => {} };
    const sent: [string, unknown][] = [];
    const call = async (m: string, p: unknown) => { sent.push([m, p]); return { removed: 1 }; };
    const scans: string[][] = [];
    const reg = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
      dirs: () => [installed], installedDir: installed, grants, prompter: new ScriptedPrompter([{ decision: 'allow' }]), services, contributions, runtime, skip: id => pending.has(id),
      proxyFactory: (): ProxyLike => ({ start: async () => 1, stop: () => {}, watch: () => {} }), egress: () => ({ mode: 'off', watches: [] }),
      onFirstScan: ids => { scans.push(ids); void keepEsiPartitions(call, ids); },
    });
    await quiet(() => reg.startAll());
    await quiet(async () => reg.discover()); // a later scan sends nothing
    await new Promise<void>(r => setImmediate(r));
    check('KP-keep-after-scan: after the first scan cynod hears esi.keepPartitions once, with the registered plugins only (not the pending uninstall, not a refused one)',
      scans.length === 1 && JSON.stringify(sent) === JSON.stringify([['esi.keepPartitions', { pluginIds: [B] }]]), JSON.stringify({ scans, sent }));
    const warned: unknown[][] = [];
    const w = console.warn; console.warn = (...a: unknown[]) => { warned.push(a); };
    try { await keepEsiPartitions(async () => { throw { code: 'sidecar_down', message: 'cynod is not running' }; }, [B]); } finally { console.warn = w; }
    check('KP-keep-after-scan: a failing esi.keepPartitions is logged by its code only and does not throw', JSON.stringify(warned) === JSON.stringify([['ESI_KEEP_FAILED', 'sidecar_down']]), JSON.stringify(warned));
  }

  // ---- a directory swapped for a link between the steps ----------------------------------------------------------------------------------------
  {
    const userData = fresh('swap');
    const installed = path.join(userData, 'plugins', 'installed');
    const dir = plugin(installed, 'dev.evecyno.sw');
    const outside = fresh('swapout');
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
    const calls: string[] = [], states: UninstallState[] = [];
    let swapped = false;
    const deps = fakeDeps(calls, states, {
      removable: d => isRemovable(d, installed),
      info: () => ({ name: 'Swap', version: '1.0.0', colorClass: 'c-x', icon: 'plugin', dir }), pluginDir: () => dir,
      removeFiles: removePluginFiles,
      forgetPopout: () => { // before step 4: the directory is replaced by a link to outside
        fs.rmSync(dir, { recursive: true, force: true });
        swapped = tryLink(outside, dir);
      },
    });
    const u = new Uninstaller(deps);
    const r = await quiet(() => u.run('dev.evecyno.x'.replace('x', 'sw')));
    check('UN-path-escape: a directory that became a link to outside is refused at the last step and the target stays', swapped && r.phase === 'failed' && r.step === 4 && fs.existsSync(path.join(outside, 'keep.txt')), JSON.stringify(r));
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  suite.end();
  process.exit();
}
void main();
