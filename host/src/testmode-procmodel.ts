// --test=process-model (test builds only): one renderer process per plugin site, in every build. A product start on the test
// seams with five fixture plugins: ui and ui2; two copies of ui under ids that share a registrable domain (alpha.example.com and
// beta.example.com are one Chromium site by eTLD+1, so they would share a renderer if they shared a partition); and the multiclient
// fixture with two overlays. With the fake EVE (FAKE_EVE_IDS, test.sh) each overlay page attaches a thumbnail slot over its own fake
// client through the plugin API; without it (test.ps1, a run by hand) the mode makes one slot view through the factory the host uses,
// never started (no capture), so it never touches another app's window. A host notice opens a toast.
// Every PID comes from Chromium, never from the host's own maps: the web contents are webContents.getAllWebContents(), told apart by the
// URL they show; a page's renderer is getOSProcessId() (and getProcessId(), Chromium's id of the same process host, must agree with it),
// and each one must be a live renderer in app.getAppMetrics() (type Tab) and, on Linux, a process whose command line says --type=renderer.
// Checks (all run; TEST_FAIL names the failed ones): PM-switch-on, PM-plugins-apart, PM-overlays-share, PM-host-apart. Lines carry
// fixture ids, counts and PIDs only. An INFO line then shows why the partitions matter: the same two ids in one throwaway partition.
import fs from 'node:fs';
import path from 'node:path';
import { WebContentsView, app, session, webContents } from 'electron';
import type { WebContents } from 'electron';
import type { StartProduct } from './testmode-tray';
import { FIXTURE, FIXTURE2, booted, clearWindowSpots, loaded, reporter, until } from './testmode-ui';
import { allowAll, copyPlugin, done } from './testmodes';
import { electronSurfaceFactory } from './thumbnails';
import { isThumbPage } from './thumbgeom';
import type { SlotSurface } from './thumbmanager';

const UI = 'dev.evecyno.test.ui', UI2 = 'dev.evecyno.test.ui2', MC = 'dev.evecyno.test.multiclient';
/** One registrable domain (example.com): the same site for Chromium's process model if they ever shared a partition. */
const SAME_SITE = ['alpha.example.com', 'beta.example.com'];
const MC_DIR = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', MC);

type Kind = 'plugin' | 'host' | 'thumb';
type Page = { kind: Kind; site: string; path: string; wc: WebContents };

/** Every live web contents Chromium holds, by what it shows: plugin pages (eve-plugin://<id>), host pages (eve-host://app) and slot views (eve-host://thumbs). */
function pages(): Page[] {
  const out: Page[] = [];
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed()) continue;
    let u: URL;
    try { u = new URL(wc.getURL()); } catch { continue; }
    if (u.protocol === 'eve-plugin:') out.push({ kind: 'plugin', site: u.host, path: u.pathname, wc });
    else if (isThumbPage(wc.getURL())) out.push({ kind: 'thumb', site: u.host, path: u.pathname, wc }); // before the host pages: same scheme
    else if (u.protocol === 'eve-host:' && u.host === 'app') out.push({ kind: 'host', site: u.host, path: u.pathname, wc });
  }
  return out;
}

/** The page's renderer process as Chromium names it: the OS PID, and the process host's own id. */
const pidOf = (p: Page): number => p.wc.getOSProcessId();
const hostIdOf = (p: Page): number => p.wc.getProcessId();
const settled = (p: Page): boolean => !p.wc.isDestroyed() && !p.wc.isLoading() && pidOf(p) > 0;

/** Whether `pid` is a live renderer of this app: Chromium's process list says Tab, and on Linux the process says it is a renderer. */
function isRenderer(pid: number, metrics: Map<number, string>): boolean {
  if (!(pid > 0) || pid === process.pid || metrics.get(pid) !== 'Tab') return false;
  if (process.platform !== 'linux') return true;
  // A zygote child rewrites its title (setproctitle): its cmdline is one space-joined string, not NUL-separated arguments.
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split(/[\0 ]+/).includes('--type=renderer'); } catch { return false; }
}

export async function runProcessModelTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 150_000);
  let surface: SlotSurface | null = null;
  try {
    clearWindowSpots();
    const dirs = [copyPlugin(FIXTURE, UI), copyPlugin(FIXTURE2, UI2), ...SAME_SITE.map(id => copyPlugin(FIXTURE, id)), copyPlugin(MC_DIR, MC)];
    const h = await start({ hidden: false, dirs: dirs.map(d => path.dirname(d)), prompter: allowAll() });
    const host = h.host;
    h.toasts.setSnapshot(async () => null); // the toast placement never reads the EVE windows of the desktop
    check('PM-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));

    // PM-switch-on: Chromium's own command line of this process holds the switch (hardenStartup appends it before ready, in every build).
    check('PM-switch-on', app.commandLine.hasSwitch('process-per-site'));

    const plugins = [UI, UI2, ...SAME_SITE, MC];
    for (const id of plugins) await host.registry.activate(id).catch(() => undefined);
    check('PM-plugins-ready', await until(15_000, () => plugins.every(id => host.isReady(id))), plugins.filter(id => !host.isReady(id)).join(','));

    // The multiclient fixture's two overlays: over a fake client each (a slot per overlay page), else without a key.
    const call = (expr: string): Promise<unknown> =>
      host.evalIn(MC, `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code); } })()`);
    const fakeIds = new Set((process.env.FAKE_EVE_IDS ?? '').split(/\s+/).filter(Boolean).map(Number).filter(n => Number.isSafeInteger(n)));
    const listed = fakeIds.size > 0 ? await call('eveCyno.windows.list()') : [];
    const keys = (Array.isArray(listed) ? listed as { id: number; key: string }[] : []).filter(w => fakeIds.has(w.id)).map(w => w.key).slice(0, 2);
    const ovIds: number[] = [];
    for (let i = 0; i < 2; i++) {
      const o = await call(`eveCyno.overlays.create(${JSON.stringify({ type: 'thumb', ...(keys[i] ? { key: keys[i] } : {}) })})`) as { id?: number } | string;
      if (typeof o === 'object' && o !== null && typeof o.id === 'number') ovIds.push(o.id);
    }
    check('PM-overlays-open', ovIds.length === 2, `${ovIds.length} of 2`);
    if (keys.length === 2) {
      check('PM-slots-attached', await until(15_000, () => host.os.thumbnails.count(MC) === 2), `slots=${host.os.thumbnails.count(MC)}`);
    } else {
      console.log('INFO process-model: no fake EVE clients: the thumbnail view is a slot view made without a window (not started)');
      const ov = ovIds.length > 0 ? host.os.overlays.windowOf(ovIds[0]) : undefined;
      if (ov) surface = electronSurfaceFactory({ overlay: ov, windowId: 0, rect: { x: 2, y: 2, width: 160, height: 90 }, opacity: 1, fps: 1, size: null, onGesture: () => {} });
      check('PM-slot-view-made', surface !== null);
    }

    // A toast: a host notice.
    host.notifications.post({ kind: 'host' }, { title: 'Process model check', severity: 'normal' });
    check('PM-toast-open', await until(8_000, () => h.toasts.open().length === 1 && h.toasts.open()[0].shown));
    const toastWc = h.toasts.open()[0]?.view.webContents; // the toast lives 6 s: take its page now, not after PM-pages-settled

    // Everything has loaded and has a renderer before any PID is read.
    const want = (all: Page[]) => all.filter(p => p.kind === 'plugin').length >= plugins.length + 2 && all.some(p => p.kind === 'thumb') &&
      all.filter(p => p.kind === 'host').length >= 2;
    check('PM-pages-settled', await until(15_000, () => { const all = pages(); return want(all) && all.every(settled); }),
      JSON.stringify(pages().map(p => [p.kind, p.path, settled(p)])));
    const all = pages().filter(settled);
    const metrics = new Map(app.getAppMetrics().map(m => [m.pid, m.type]));
    const tabs = [...metrics.values()].filter(t => t === 'Tab').length;
    const bad = all.filter(p => !isRenderer(pidOf(p), metrics));
    // One renderer, one process host id: the two names Chromium gives a process must agree for every page.
    const byPid = new Map<number, Set<number>>(), byHost = new Map<number, Set<number>>();
    for (const p of all) {
      byPid.set(pidOf(p), (byPid.get(pidOf(p)) ?? new Set()).add(hostIdOf(p)));
      byHost.set(hostIdOf(p), (byHost.get(hostIdOf(p)) ?? new Set()).add(pidOf(p)));
    }
    const agree = [...byPid.values(), ...byHost.values()].every(s => s.size === 1);
    check('PM-pids-real', bad.length === 0 && agree, `not live renderers: ${JSON.stringify(bad.map(p => [p.kind, p.site, pidOf(p)]))}; one id per process: ${agree}`);
    console.log(`PM-renderers tabs=${tabs} pages=${all.length} plugin=${all.filter(p => p.kind === 'plugin').length} host=${all.filter(p => p.kind === 'host').length} thumb=${all.filter(p => p.kind === 'thumb').length}`);

    // PM-plugins-apart: two plugins never share a renderer; fixtures ui and ui2, and two ids of one registrable domain.
    const pluginPages = all.filter(p => p.kind === 'plugin');
    const pidsOf = (id: string) => new Set(pluginPages.filter(p => p.site === id).map(pidOf));
    const mains = [UI, UI2, ...SAME_SITE].map(id => pluginPages.find(p => p.site === id && p.path === '/index.html'));
    const mainPids = mains.map(p => (p ? pidOf(p) : 0));
    const shared: string[] = [];
    for (let i = 0; i < plugins.length; i++) for (let j = i + 1; j < plugins.length; j++) {
      const a = pidsOf(plugins[i]), b = pidsOf(plugins[j]);
      if ([...a].some(x => b.has(x))) shared.push(`${plugins[i]}+${plugins[j]}`);
    }
    check('PM-plugins-apart', mains.every(p => p !== undefined) && new Set(mainPids).size === mainPids.length && shared.length === 0,
      `main pids ${mainPids.join(',')}; shared ${shared.join(' ') || 'none'}`);

    // PM-overlays-share: one plugin's main view and its overlays are one site: one renderer.
    const mcMain = pluginPages.filter(p => p.site === MC && p.path === '/index.html'), mcOv = pluginPages.filter(p => p.site === MC && p.path === '/overlay.html');
    const mcPids = new Set([...mcMain, ...mcOv].map(pidOf));
    check('PM-overlays-share', mcMain.length === 1 && mcOv.length === 2 && mcPids.size === 1, `main=${mcMain.length} overlays=${mcOv.length} pids=${[...mcPids].join(',')}`);

    // PM-host-apart: no host page (the main window's, the toast's, any other) and no slot view shares a renderer with a plugin page.
    const mainWc = h.mainWindow.hostView()?.webContents;
    const hostish = all.filter(p => p.kind !== 'plugin');
    const pluginPids = new Set(pluginPages.map(pidOf));
    const mixed = hostish.filter(p => pluginPids.has(pidOf(p)));
    check('PM-host-apart', hostish.some(p => p.wc === mainWc) && hostish.some(p => p.wc === toastWc) && hostish.some(p => p.kind === 'thumb') && mixed.length === 0,
      `host=${hostish.filter(p => p.kind === 'host').length} thumb=${hostish.filter(p => p.kind === 'thumb').length} sharing=${JSON.stringify(mixed.map(p => [p.kind, p.path, pidOf(p)]))}`);

    // Information only (after the checks: these pages are plugin-scheme pages too). Chromium groups a site by scheme and registrable
    // domain (eTLD+1), so alpha.example.com and beta.example.com are one site and share a renderer under process-per-site when they share a
    // partition; the plugins above are apart because each has its own (Chromium never puts two partitions in one renderer).
    {
      const part = 'evecyno-pm-control'; // in memory, gone with the run
      session.fromPartition(part).protocol.handle('eve-plugin', () => new Response('<!doctype html><title>control</title>', { headers: { 'content-type': 'text/html' } }));
      const views = SAME_SITE.map(() => new WebContentsView({ webPreferences: { partition: part, sandbox: true, contextIsolation: true, nodeIntegration: false } }));
      for (const v of views) h.pluginWin.contentView.addChildView(v);
      const pids = await Promise.all(views.map(async (v, i) => { await v.webContents.loadURL(`eve-plugin://${SAME_SITE[i]}/control.html`).catch(() => undefined); return v.webContents.getOSProcessId(); }));
      console.log(`INFO process-model: control: ${SAME_SITE.join(' and ')} in one partition ${pids[0] > 0 && pids[0] === pids[1] ? 'share' : 'do not share'} a renderer (pids ${pids.join(',')})`);
      for (const v of views) { h.pluginWin.contentView.removeChildView(v); v.webContents.close(); }
    }

    h.toasts.closeAll();
    surface?.close();
    surface = null;
    for (const id of ovIds) await call(`eveCyno.overlays.close({ id: ${id} })`);
    clearTimeout(timer);
    done(failed.length === 0, failed.join(', '));
  } catch (e) {
    try { surface?.close(); } catch { /* the window is going */ }
    clearTimeout(timer);
    done(false, `unexpected: ${(e as Error).message}`);
  }
}
