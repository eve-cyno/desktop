// Node-only self-test of the pop-out close path (plugin API 1.22.0 `window.onClosed`): node dist/selftest-popouts.js
// The real PopoutManager, HostFrame, WindowControllers and HostUiServer over a stubbed `electron` module (a fake BaseWindow and WebContentsView that
// emit what Electron emits). The title bar's buttons are driven as the pop-out page drives them: a `window.control` host call from that page.
// PW-closed-*: the user closing a plugin's own window reports that plugin once to the registry (`registry.windowClosed`, the real wiring of PopoutManager), and so
// does a shown window whose host page gave up (2026-11-12); minimise, hide, show, focus, blur, pin, "Back to main window", a close the host makes
// (the plugin switched off or uninstalled), the app quitting, a page that never loaded and a page that gave up before it was shown report nothing; another plugin's
// window is never named, and no window reports twice.
// MW-open-*: the real MainWindow over the same stub. An open() while the main window's first load runs (a tray click, a second instance, the open for an ESI
// write confirmation) joins that load, so a load that aborts reaches every caller; MW-esiwrite-*: through PromptUi, such an open ends the ESI write
// confirmation it was made for with 'unshown'.
import { EventEmitter } from 'node:events';
import type { PopoutDeps, PopoutManager as PopoutManagerT } from './popouts';
import type { MainWindow as MainWindowT, WindowControllers as WindowControllersT } from './mainwindow';
import type { HostUiServer as HostUiServerT, IpcEvt } from './hostui/server';
import type { PromptUi as PromptUiT, mainOpenResult as mainOpenResultT } from './hostui/prompt';
import type { EsiConfirms as EsiConfirmsT, esiWritePrompt as esiWritePromptT } from './hostui/esiconfirm';
import type { PromptQueue as PromptQueueT } from './prompts';
import type { EsiWriteConfirm } from './hostapi/esiwrite';
import type { WindowStateStore } from './windowstate';
import type { PromptView, Rect } from '../shared/hostui';
import { selftest } from './selfcheck';

const suite = selftest('popouts');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const J = JSON.stringify;
const tick = () => new Promise<void>(r => setImmediate(r));

// ---- the stubbed electron ----------------------------------------------------------------------------------------------------------------------
let wcIds = 100;
// How the next page load goes: `ok` (loads, the window shows), `hold` (pending until `holdReject`, as a page that never finishes, or until `holdFinish`,
// which loads it then) or `fail` (rejects at once).
let loadMode: 'ok' | 'hold' | 'fail' = 'ok';
let holdReject: ((e: unknown) => void) | undefined;
let holdFinish: (() => void) | undefined;
class FakeWebContents extends EventEmitter {
  readonly id = wcIds++;
  private destroyed = false;
  setVisualZoomLevelLimits(): Promise<void> { return Promise.resolve(); }
  setWindowOpenHandler(): void {}
  private zoom = 1; private zoomMode = 'default';
  setZoomMode(m: string): void { this.zoomMode = m; }
  setZoomFactor(f: number): void { this.zoom = f; }
  getZoomFactor(): number { return this.zoom; }
  getZoomMode(): string { return this.zoomMode; }
  async loadURL(): Promise<void> {
    if (loadMode === 'fail') { await Promise.resolve(); throw Object.assign(new Error('load failed'), { code: 'ERR_FAILED' }); }
    if (loadMode === 'hold') { await new Promise<void>((ok, no) => { holdReject = no; holdFinish = () => { if (!this.destroyed) this.emit('did-finish-load'); ok(); }; }); return; }
    await Promise.resolve();
    if (!this.destroyed) this.emit('did-finish-load');
  }
  send(): void {}
  isDestroyed(): boolean { return this.destroyed; }
  close(): void { if (this.destroyed) return; this.destroyed = true; this.emit('destroyed'); }
  reload(): void {}
  focus(): void {}
  isFocused(): boolean { return false; }
}
class FakeView {
  readonly webContents = new FakeWebContents();
  private b: Rect = { x: 0, y: 0, width: 0, height: 0 };
  setBounds(b: Rect): void { this.b = { ...b }; }
  getBounds(): Rect { return { ...this.b }; }
  setBackgroundColor(): void {}
  setVisible(): void {}
}
class FakeContentView extends EventEmitter {
  readonly children: FakeView[] = [];
  constructor(private readonly win: FakeWindow) { super(); }
  addChildView(v: FakeView): void { this.children.push(v); }
  removeChildView(v: FakeView): void { const i = this.children.indexOf(v); if (i >= 0) this.children.splice(i, 1); }
  getBounds(): Rect { const b = this.win.getBounds(); return { x: 0, y: 0, width: b.width, height: b.height }; }
}
class FakeWindow extends EventEmitter {
  readonly contentView: FakeContentView;
  private destroyed = false; private visible = false; private minimized = false; private focused = false; private top = false;
  private b: Rect;
  constructor(o: Partial<Rect> = {}) {
    super();
    this.b = { x: o.x ?? 0, y: o.y ?? 0, width: o.width ?? 640, height: o.height ?? 480 };
    this.contentView = new FakeContentView(this);
  }
  isDestroyed(): boolean { return this.destroyed; }
  getBounds(): Rect { return { ...this.b }; }
  getNormalBounds(): Rect { return { ...this.b }; }
  setBounds(b: Rect): void { this.b = { ...b }; this.emit('resize'); }
  show(): void { this.visible = true; this.emit('show'); }
  showInactive(): void { this.visible = true; this.emit('show'); }
  hide(): void { this.visible = false; this.emit('hide'); }
  isVisible(): boolean { return this.visible; }
  minimize(): void { this.minimized = true; this.emit('minimize'); }
  restore(): void { this.minimized = false; this.emit('restore'); }
  isMinimized(): boolean { return this.minimized; }
  isMaximized(): boolean { return false; }
  focus(): void { this.focused = true; this.emit('focus'); }
  blur(): void { this.focused = false; this.emit('blur'); }
  isFocused(): boolean { return this.focused; }
  setAlwaysOnTop(v: boolean): void { this.top = v; }
  isAlwaysOnTop(): boolean { return this.top; }
  /** The minimum the host last set (the text size's window minimum, TS-display-*). */
  minSize: [number, number] | undefined;
  setMinimumSize(w: number, h: number): void { this.minSize = [w, h]; }
  setSize(w: number, h: number): void { this.b = { ...this.b, width: w, height: h }; this.emit('resize'); }
  isFullScreen(): boolean { return false; }
  setBackgroundColor(): void {}
  getTitle(): string { return ''; }
  close(): void {
    if (this.destroyed) return;
    this.emit('close', { preventDefault() {} });
    this.destroyed = true;
    this.visible = false;
    this.emit('closed');
  }
  /** Electron's destroy: no `close` event, but always `closed` (MainWindow drops a window whose first load aborted this way). */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.visible = false;
    this.emit('closed');
  }
}
const electron = { BaseWindow: FakeWindow, WebContentsView: FakeView, screen: { dipToScreenPoint: (p: { x: number; y: number }) => p }, protocol: {} };
const Mod = require('node:module') as { _load: (req: string, ...a: unknown[]) => unknown };
const load = Mod._load;
Mod._load = function (this: unknown, req: string, ...a: unknown[]) { return req === 'electron' ? electron : load.call(this, req, ...a); };
const { PopoutManager } = require('./popouts') as { PopoutManager: typeof PopoutManagerT };
const { MainWindow, WindowControllers } = require('./mainwindow') as { MainWindow: typeof MainWindowT; WindowControllers: typeof WindowControllersT };
const { HostUiServer } = require('./hostui/server') as { HostUiServer: typeof HostUiServerT };
const { PromptUi, mainOpenResult } = require('./hostui/prompt') as { PromptUi: typeof PromptUiT; mainOpenResult: typeof mainOpenResultT };
const { EsiConfirms, esiWritePrompt } = require('./hostui/esiconfirm') as { EsiConfirms: typeof EsiConfirmsT; esiWritePrompt: typeof esiWritePromptT };
const { PromptQueue } = require('./prompts') as { PromptQueue: typeof PromptQueueT };
const { HOST_ORIGIN } = require('./hostscheme') as { HOST_ORIGIN: string };

async function main(): Promise<void> {
  let call: ((e: IpcEvt, ...a: unknown[]) => unknown) | undefined;
  const server = new HostUiServer({ handle: (_c, fn) => { call = fn; } });
  const controllers = new WindowControllers(server);
  const mainWin = new FakeWindow({ width: 1280, height: 800 });
  mainWin.show();
  const hidden: string[] = [];
  const placed = new Map<string, unknown>();
  const saved = new Map<string, unknown>();
  let quitting = false;
  const userClosed: string[] = [];
  const deps = {
    server, background: () => '#000000',
    host: {
      placeView: (id: string, p: { win: unknown } | null) => { if (p) placed.set(id, p.win); else placed.delete(id); },
      placedWindow: (id: string) => placed.get(id), hideView: (id: string, reason: string) => { hidden.push(`${id}:${reason}`); }, parkWindow: () => {},
      // `windowClosed` is the registry's (loader.ts): PopoutManager calls it itself, so this list is what the plugin pages are told
      registry: { manifestOf: (id: string) => ({ id, name: id === 'p.a' ? 'Alpha' : 'Beta' }), state: () => 'running', windowClosed: (id: string) => { userClosed.push(id); } },
    },
    state: { popout: (k: string) => saved.get(k), setPopout: (k: string, s: unknown) => { saved.set(k, s); }, flush: () => {}, openPopouts: () => [] },
    screen: { displays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true }] },
    main: { window: () => mainWin, placeable: () => mainWin, open: async () => {}, contentRect: () => ({ x: 0, y: 36, width: 1280, height: 764 }), controllers },
    layer: { reset: () => {} }, forgetSlot: () => {}, wake: async () => {}, quitting: () => quitting,
  } as unknown as PopoutDeps;
  const pm = new PopoutManager(deps);
  const win = (id: string) => pm.window(id) as unknown as FakeWindow;
  // The pop-out page's own host call (its title bar buttons): `window.control` from `popout:<id>`.
  const control = async (id: string, action: string): Promise<unknown> => {
    const wc = pm.hostView(id)?.webContents as unknown as FakeWebContents | undefined;
    if (!wc || !call) return 'no page';
    return call({ sender: { id: wc.id }, senderFrame: { url: `${HOST_ORIGIN}/popout.html?id=${id}`, parent: null } }, 'window.control', { action }, true);
  };
  const ok = (r: unknown) => (r as { ok?: boolean })?.ok === true;

  await pm.open('p.a');
  await pm.open('p.b');
  check('PW-setup: two pop-outs open, loaded and shown', pm.isOpen('p.a') && pm.isOpen('p.b') && win('p.a').isVisible() && win('p.b').isVisible() && userClosed.length === 0);

  // Minimise (the title bar button), restore, hide, show, focus, blur and pin: none of them is a close.
  const steps = [await control('p.a', 'minimize'), await control('p.a', 'pin'), await control('p.a', 'pin')];
  win('p.a').restore(); win('p.a').hide(); win('p.a').show(); win('p.a').focus(); win('p.a').blur(); win('p.a').focus();
  mainWin.focus(); mainWin.blur(); mainWin.minimize(); mainWin.restore();
  await tick();
  check('PW-closed-not-on-minimise-hide-blur: minimise, restore, hide, show, focus, blur and pin report nothing', steps.every(ok) && userClosed.length === 0 && pm.isOpen('p.a'), J({ steps, userClosed }));

  // The title bar's close: that plugin only, once; its view goes back to the main window hidden; the other pop-out stays.
  const r1 = await control('p.a', 'close');
  await tick();
  check('PW-closed-on-close: the title bar close reports that plugin once, after its view went back hidden (close-to-hide)',
    ok(r1) && J(userClosed) === '["p.a"]' && !pm.isOpen('p.a') && hidden.includes('p.a:manual') && placed.get('p.a') === mainWin, J({ userClosed, hidden }));
  check('PW-closed-own-window-only: closing Alpha\'s window names Beta never; Beta\'s window stays open', !userClosed.includes('p.b') && pm.isOpen('p.b'), J(userClosed));

  // Reopened and closed again (the window manager's close this time: Alt+F4, the taskbar): reported again.
  await pm.open('p.a');
  win('p.a').close();
  await tick();
  check('PW-closed-again-after-reopen: a reopened window closed by the window manager reports again', J(userClosed) === '["p.a","p.a"]' && !pm.isOpen('p.a'), J(userClosed));

  // "Back to main window": the window closes but the plugin is shown in the main window: no report.
  const r2 = await control('p.b', 'back');
  await tick();
  check('PW-closed-not-on-back: "Back to main window" reports nothing', ok(r2) && !pm.isOpen('p.b') && J(userClosed) === '["p.a","p.a"]', J(userClosed));

  // A close the host makes (the plugin switched off: keepOpen; uninstalled: a plain owner close): no report.
  await pm.open('p.b');
  pm.close('p.b', { keepOpen: true });
  await pm.open('p.b');
  pm.close('p.b');
  await tick();
  check('PW-closed-not-on-host-close: the host closing the window (switched off, uninstalled) reports nothing', !pm.isOpen('p.b') && J(userClosed) === '["p.a","p.a"]', J(userClosed));

  // The app quitting closes every window: no report (the pages end with the app).
  await pm.open('p.a');
  quitting = true;
  win('p.a').close();
  quitting = false;
  await tick();
  check('PW-closed-not-on-quit: a window closed while the app quits reports nothing', !pm.isOpen('p.a') && J(userClosed) === '["p.a","p.a"]', J(userClosed));

  const errs: string[] = [];
  const quietErrors = async (fn: () => void | Promise<void>): Promise<void> => {
    const err = console.error;
    console.error = (...a: unknown[]) => { errs.push(a.map(String).join(' ')); };
    try { await fn(); } finally { console.error = err; }
  };
  const crash = (wc: FakeWebContents, times: number) => { for (let i = 0; i < times; i++) wc.emit('render-process-gone', {}, { reason: 'crashed' }); };

  // The pop-out's own host page crashed for good after the window was shown (the crash gate gave up): the host drops the window and the plugin page runs on
  // hidden, so the window is gone for the user: reported once (a share of the plugin must end). The dead window's close again, its
  // title bar's close and a late crash report nothing more.
  await pm.open('p.a');
  userClosed.length = 0;
  const h0 = hidden.length;
  const dead = win('p.a'), deadWc = pm.hostView('p.a')!.webContents as unknown as FakeWebContents;
  await quietErrors(() => { for (let i = 0; i < 6 && pm.isOpen('p.a'); i++) crash(deadWc, 1); });
  await tick();
  check('PW-closed-on-gave-up: a shown pop-out whose host page gave up is dropped and reports that plugin once', !pm.isOpen('p.a') && errs.some(l => l.includes('HOST_PAGE_GAVE_UP'))
    && J(userClosed) === '["p.a"]' && hidden.slice(h0).includes('p.a:manual'), J({ userClosed, errs }));
  let late: unknown;
  await quietErrors(async () => { dead.emit('close', { preventDefault() {} }); dead.close(); late = await control('p.a', 'close'); crash(deadWc, 4); });
  await tick();
  check('PW-closed-gave-up-once: after the drop, the dead window\'s close, its title bar close and a late crash report nothing more', J(userClosed) === '["p.a"]' && late === 'no page', J({ userClosed, late }));

  // The user's close first, then the dead page's crashes: one report.
  await pm.open('p.a');
  userClosed.length = 0;
  const wcA = pm.hostView('p.a')!.webContents as unknown as FakeWebContents;
  const r3 = await control('p.a', 'close');
  await quietErrors(() => crash(wcA, 6));
  await tick();
  check('PW-closed-close-then-crash-once: a user close followed by crashes of its page reports once', ok(r3) && J(userClosed) === '["p.a"]', J(userClosed));

  // A page that gave up before the window was ever shown: the user never had that window, so no report.
  userClosed.length = 0; errs.length = 0;
  loadMode = 'hold';
  const opening = pm.open('p.a').catch(() => undefined);
  await tick();
  const wcHeld = pm.hostView('p.a')?.webContents as unknown as FakeWebContents | undefined;
  const shownBefore = win('p.a')?.isVisible() === true;
  await quietErrors(() => { for (let i = 0; i < 6 && wcHeld && pm.isOpen('p.a'); i++) crash(wcHeld, 1); });
  loadMode = 'ok';
  holdReject?.(Object.assign(new Error('aborted'), { code: 'ERR_ABORTED' })); // Electron rejects the load of a closed window
  await opening;
  await tick();
  check('PW-closed-not-on-gave-up-before-shown: a page that gave up before its window was shown reports nothing', !!wcHeld && !shownBefore && !pm.isOpen('p.a')
    && errs.some(l => l.includes('HOST_PAGE_GAVE_UP')) && J(userClosed) === '[]', J({ userClosed, errs, shownBefore }));

  // A page whose first load failed (hostframe: the host drops a window that never loaded): no report.
  userClosed.length = 0; errs.length = 0;
  loadMode = 'fail';
  await quietErrors(async () => { await pm.open('p.a').catch(() => undefined); await tick(); });
  loadMode = 'ok';
  await tick();
  check('PW-closed-not-on-never-loaded: a window whose page never loaded is dropped by the host and reports nothing', !pm.isOpen('p.a') && errs.some(l => l.includes('POPOUT_LOAD_ABORTED'))
    && J(userClosed) === '[]', J({ userClosed, errs }));

  // Two windows open, Beta's closed by the user: Beta alone; then Alpha's: Alpha alone (each window names its own plugin).
  await pm.open('p.a');
  await pm.open('p.b');
  userClosed.length = 0;
  await control('p.b', 'close');
  await tick();
  const afterB = J(userClosed);
  await control('p.a', 'close');
  await tick();
  check('PW-closed-each-names-its-own: two windows, Beta closed then Alpha: ["p.b"], then ["p.b","p.a"]', afterB === '["p.b"]' && J(userClosed) === '["p.b","p.a"]', J(userClosed));

  // ---- MainWindow.open() during the window's first load ------------------------------------
  // A second open (a tray click, a second instance, the open PromptUi makes for an ESI write confirmation) while the main window's first load runs used to get
  // the still-loading window back at once, so main.ts's mainOpenResult answered true; when that load then aborted (MainWindow drops the window), nothing told
  // that caller, and an ESI write confirmation opened that way waited until the plugin's page stopped. Each such open now joins the first load: it resolves
  // when the load ends, with the same window, destroyed when the load aborted (false through mainOpenResult) or live when it loaded (true).
  {
    const mwServer = new HostUiServer({ handle: () => {} });
    const mwEvents: string[] = [];
    let ui: PromptUiT | undefined;
    const mw = new MainWindow({
      server: mwServer, state: { main: () => undefined, setMain: () => {}, flush: () => {} } as unknown as WindowStateStore, screen: { displays: () => [] },
      quitting: () => false, background: () => '#000000', hasTray: () => true,
      onClosed: () => { mwEvents.push('onClosed'); }, beforeClose: () => { mwEvents.push('beforeClose'); }, onVisibility: () => ui?.refresh(),
    });
    // A promise's outcome as it is now (settled or not), without awaiting it.
    const outcome = <T>(p: Promise<T>) => { const s: { done: number; value?: T } = { done: 0 }; void p.then(v => { s.done++; s.value = v; }); return s; };
    const aborted = () => holdReject?.(Object.assign(new Error('aborted'), { code: 'ERR_ABORTED' })); // a first load that aborts (ERR_ABORTED)

    // MW-open-join-abort: the start's open makes the window and its first load runs; a second open meanwhile waits for that load, and when it aborts both
    // answer false. The window is dropped once (one MAIN_LOAD_ABORTED, one beforeClose, no onClosed: the app stays in the tray).
    errs.length = 0;
    loadMode = 'hold';
    const a1 = outcome(mainOpenResult(mw.open()));
    await tick();
    const loading = mw.window() as unknown as FakeWindow | undefined;
    const a2 = outcome(mainOpenResult(mw.open()));
    await tick();
    const waitedA = { first: a1.done, second: a2.done };
    loadMode = 'ok';
    await quietErrors(async () => { aborted(); await tick(); await tick(); });
    check('MW-open-join-abort: an open() during the first load waits for it; the load aborts: both opens answer false, once each, and the window is dropped once',
      !!loading && waitedA.first === 0 && waitedA.second === 0 && a1.done === 1 && a2.done === 1 && a1.value === false && a2.value === false && loading.isDestroyed()
      && mw.window() === undefined && errs.filter(l => l.includes('MAIN_LOAD_ABORTED')).length === 1 && J(mwEvents) === '["beforeClose"]',
      J({ waitedA, a1, a2, mwEvents, errs }));

    // MW-open-join-ok (control): the same, but the first load succeeds: both opens answer true with the one window, which the load showed once. The joined open
    // does what it did before to the window (nothing: the page's load shows it); an open after the load brings the window to the front as before.
    mwEvents.length = 0;
    loadMode = 'hold';
    const b1 = outcome(mw.open());
    await tick();
    const okWin = mw.window() as unknown as FakeWindow | undefined;
    let shows = 0, focuses = 0;
    okWin?.on('show', () => { shows++; });
    okWin?.on('focus', () => { focuses++; });
    const b2 = outcome(mw.open());
    await tick();
    const waitedB = { first: b1.done, second: b2.done };
    loadMode = 'ok';
    holdFinish?.();
    await tick(); await tick();
    const okResults = [await mainOpenResult(Promise.resolve(b1.value!)), await mainOpenResult(Promise.resolve(b2.value!))];
    const atLoad = { shows, focuses };
    const b3 = await mw.open();
    check('MW-open-join-ok: a first load that succeeds answers true for both opens, once each, with the one window, shown once by the load; a later open fronts it',
      !!okWin && waitedB.first === 0 && waitedB.second === 0 && b1.done === 1 && b2.done === 1 && (b1.value as unknown) === okWin && (b2.value as unknown) === okWin
      && J(okResults) === '[true,true]' && J(atLoad) === J({ shows: 1, focuses: 0 }) && (b3 as unknown) === okWin && shows === 2 && focuses === 1 && J(mwEvents) === '[]',
      J({ waitedB, okResults, atLoad, shows, focuses, mwEvents }));
    okWin?.close();
    await tick();

    // MW-open-before-close-throws: a beforeClose that throws while the aborted first load drops the window must not leave an unhandled rejection, and the
    // join record must not stay set. The caller of that open() still sees the error (its own handler); the next open() starts a fresh load.
    {
      const mw2 = new MainWindow({
        server: new HostUiServer({ handle: () => {} }), state: { main: () => undefined, setMain: () => {}, flush: () => {} } as unknown as WindowStateStore, screen: { displays: () => [] },
        quitting: () => false, background: () => '#000000', hasTray: () => true,
        onClosed: () => {}, beforeClose: () => { throw new Error('beforeClose failed'); }, onVisibility: () => {},
      });
      const unhandled: string[] = [];
      const onUnhandled = (r: unknown): void => { unhandled.push(String((r as Error)?.message ?? r)); };
      process.on('unhandledRejection', onUnhandled);
      errs.length = 0;
      loadMode = 'hold';
      let caught = '';
      const c1 = mw2.open().then(() => {}, (e: unknown) => { caught = String((e as Error)?.message ?? e); });
      await tick();
      loadMode = 'ok';
      await quietErrors(async () => { aborted(); await c1; await tick(); await tick(); await new Promise<void>(r => setImmediate(r)); });
      const cleared = (mw2 as unknown as { firstLoad: unknown }).firstLoad === undefined;
      process.off('unhandledRejection', onUnhandled);
      check('MW-open-before-close-throws: a beforeClose that throws leaves no unhandled rejection and no stale first-load record; the caller still gets the error',
        J(unhandled) === '[]' && cleared && caught === 'beforeClose failed', J({ unhandled, cleared, caught }));
    }

    // MW-esiwrite-*: the same opens through PromptUi (main.ts: showMain is mainOpenResult over MainWindow.open; the windows PromptUi sees are the shown ones).
    // An ESI write confirmation arrives while the main window's first load runs: PromptUi's open for it joins that load. The load aborts: the confirmation
    // answers 'unshown' (esiwrite.ts: unavailable, nothing written; selftest-esiwrite D-esiwrite-wired-main-fails), once, and the main window is not opened again.
    const q = new PromptQueue<PromptView>();
    const esi = new EsiConfirms({ queue: q, view: (r, id) => esiWritePrompt(id, r, { version: '1.0.0', colorClass: 'c-fit' }), now: () => 0 });
    const settles: string[] = [];
    const fail0 = esi.fail.bind(esi), cancel0 = esi.cancel.bind(esi);
    esi.fail = id => { settles.push(`fail:${id}`); fail0(id); };
    esi.cancel = id => { settles.push(`cancel:${id}`); cancel0(id); };
    const requests: string[] = [];
    let opens = 0;
    const shownMain = () => { const w = mw.window(); return !!w && !w.isDestroyed() && (w.isVisible() || w.isMinimized()); };
    ui = new PromptUi({
      server: mwServer, queue: q, windows: () => (shownMain() ? ['main'] : []), isFocused: () => false, flash: () => {}, unflash: () => {},
      minimized: () => false, mainPlugin: () => null, bounds: () => undefined, pinned: () => false, setRequest: (w, t) => { requests.push(`${w}:${t ?? '-'}`); },
      hideView: () => {}, unhideView: () => {}, overlays: { hideAll: () => {}, restoreAll: () => {} }, characters: () => ({ groups: [], locked: false }), known: () => true,
      size: () => ({ width: 1280, height: 800 }), showMain: () => { opens++; return mainOpenResult(mw.open()); }, mainAvailable: () => true, esi,
    });
    ui.refresh();
    const confirmReq: EsiWriteConfirm = {
      pluginId: 'acme.fit', pluginName: 'Fit Tool', characterId: 90000001, characterName: 'Character A', action: 'save',
      fitting: { name: 'Test fit', description: '', shipName: 'Test hull', lines: [{ slot: 'high', quantity: 1, name: 'Module A' }] },
    };
    const confirmDuringLoad = async () => {
      settles.length = 0; requests.length = 0; opens = 0; mwEvents.length = 0;
      loadMode = 'hold';
      const start = mw.open(); // the app's start (or a tray click) makes the main window; its first load runs, the window not shown yet
      await tick();
      const h = esi.confirm(confirmReq);
      const id = q.next()?.id ?? '';
      const answer = outcome(h.answer);
      ui!.refresh();
      await tick();
      return { start, h, id, answer, before: { answered: answer.done, opens } };
    };

    const c = await confirmDuringLoad();
    loadMode = 'ok';
    await quietErrors(async () => { aborted(); await tick(); await tick(); });
    await c.start;
    ui.refresh(); await tick();
    const opensAfter = opens, answerAfter = { ...c.answer }; // before the close below (which would answer cancel to a confirmation still waiting)
    c.h.close(); await tick();
    check('MW-esiwrite-join-abort: a confirmation that opens the main window during its first load, which aborts, answers unshown (unavailable) once; no second open',
      c.id !== '' && c.before.answered === 0 && c.before.opens === 1 && answerAfter.done === 1 && answerAfter.value === 'unshown' && c.answer.done === 1
      && c.answer.value === 'unshown' && J(settles) === J([`fail:${c.id}`]) && opensAfter === 1 && !requests.some(r => r.startsWith('main:Confirmation')) && mw.window() === undefined,
      J({ before: c.before, answerAfter, answer: c.answer, settles, opensAfter, requests }));

    // MW-esiwrite-join-ok (control): the same, but the first load succeeds: the confirmation waits, and the main window draws it once the load shows it.
    const d = await confirmDuringLoad();
    loadMode = 'ok';
    holdFinish?.();
    await tick(); await tick();
    await d.start;
    ui.refresh(); await tick();
    check('MW-esiwrite-join-ok: a confirmation that opens the main window during a first load that succeeds waits, unanswered; the main window draws it',
      d.id !== '' && d.before.answered === 0 && d.before.opens === 1 && d.answer.done === 0 && J(settles) === '[]' && opens === 1 && shownMain()
      && requests.includes('main:Confirmation · Fit Tool') && esi.has(d.id), J({ before: d.before, answer: d.answer, settles, opens, requests }));
    d.h.close();
    mw.window()?.close();
    await tick();
  }

  // ---- TS-display-*: a host window's minimum follows its display ----------------------------------------------
  // At 150 % the minimum is the base times 1.5, capped at the work area of the display the window is on. A window dragged onto a smaller display (moves rest
  // 250 ms) or a change of the displays (the shared `watch` signal) sets it again; the main window then asks Settings to read the steps that fit again.
  {
    const { textZoom } = require('./textzoom') as typeof import('./textzoom');
    const { HostFrame } = require('./hostframe') as typeof import('./hostframe');
    const dsp = (id: number, x: number, w: number, h: number, primary: boolean) => ({ id, bounds: { x, y: 0, width: w, height: h }, workArea: { x, y: 0, width: w, height: h - 40 }, scaleFactor: 1, primary });
    const LARGE = dsp(1, 0, 2560, 1440, true), LAPTOP = dsp(2, 2560, 1366, 768, false), TINY = dsp(3, 5000, 800, 440, false);
    let displays = [LARGE, LAPTOP, TINY];
    const watchers: (() => void)[] = [];
    const screen = { displays: () => displays, watch: (fn: () => void) => { watchers.push(fn); return () => { const i = watchers.indexOf(fn); if (i >= 0) watchers.splice(i, 1); }; } };
    const rest = () => new Promise<void>(r => setTimeout(r, 400));
    let refits = 0;
    loadMode = 'ok';
    textZoom.set(150);
    try {
      const mw3 = new MainWindow({
        server: new HostUiServer({ handle: () => {} }), state: { main: () => undefined, setMain: () => {}, flush: () => {} } as unknown as WindowStateStore, screen,
        quitting: () => false, background: () => '#000000', hasTray: () => true, onClosed: () => {}, onDisplay: () => { refits++; },
      });
      await mw3.open();
      const w = mw3.window() as unknown as FakeWindow;
      const atOpen = { b: w.getBounds(), watchers: watchers.length };
      w.setBounds({ x: 2600, y: 0, width: 1440, height: 900 }); // dragged onto the laptop display
      w.emit('move'); w.emit('move');
      const beforeRest = w.minSize;
      await rest();
      check('TS-display-main-move: 150 % on a large display, moved to 1366x768: once the moves rest the minimum is the 1366x728 work area and the steps are asked again',
        atOpen.b.width === 1440 && atOpen.b.height === 900 && atOpen.watchers === 1 && beforeRest === undefined && J(w.minSize) === '[1366,728]' && refits === 1,
        J({ atOpen, beforeRest, min: w.minSize, refits }));
      displays = [LARGE, { ...LAPTOP, workArea: { ...LAPTOP.workArea, height: 700 } }, TINY]; // the laptop's work area shrinks (a panel)
      for (const f of [...watchers]) f();
      check('TS-display-main-watch: a change of the displays sets the minimum again at once', J(w.minSize) === '[1366,700]' && refits === 2, J({ min: w.minSize, refits }));
      w.close();
      await tick();
      check('TS-display-main-unwatch: the closed window stops listening', watchers.length === 0, String(watchers.length));

      const fsrv = new HostUiServer({ handle: () => {} });
      const hf = new HostFrame({
        server: fsrv, background: () => '#000000', state: { popout: () => undefined, setPopout: () => {}, flush: () => {} } as unknown as WindowStateStore, screen,
        main: { window: () => undefined, open: async () => undefined as never, controllers: new WindowControllers(fsrv) } as never, layer: { reset: () => {} }, forgetSlot: () => {},
        stateKey: 'view:test', title: 'Test', url: `${HOST_ORIGIN}/characters.html`, label: 'test', loadAborted: 'TEST_LOAD_ABORTED',
      });
      const fw = hf.create({ id: 'popout:t.frame', min: { width: 560, height: 320 }, defaultSize: { width: 900, height: 600 }, maximisable: false, quiet: true }) as unknown as FakeWindow;
      await hf.ready();
      fw.setBounds({ x: 5100, y: 0, width: 900, height: 600 }); // onto the small display
      fw.emit('move');
      await rest();
      const onTiny = fw.minSize;
      fw.setBounds({ x: 100, y: 100, width: 800, height: 400 }); // the user shrank it there, then moved it back to the large display
      fw.emit('move');
      await rest();
      check('TS-display-frame-move: a pop-out or overview window follows too: capped on the small display, grown back to 840x480 on the large one',
        J(onTiny) === '[800,400]' && J(fw.minSize) === '[840,480]' && fw.getBounds().width === 840 && fw.getBounds().height === 480 && watchers.length === 1, J({ onTiny, min: fw.minSize, b: fw.getBounds() }));
      fw.close();
      await tick();
      check('TS-display-frame-unwatch', watchers.length === 0, String(watchers.length));
    } finally { textZoom.set(100); }

    // TS-restore-*: a text size change while the window is maximised or minimised only sets the minimum; the window grows to it when it is restored or
    // unmaximised, and not while it is full screen.
    displays = [LARGE];
    try {
      const mw4 = new MainWindow({
        server: new HostUiServer({ handle: () => {} }), state: { main: () => undefined, setMain: () => {}, flush: () => {} } as unknown as WindowStateStore, screen,
        quitting: () => false, background: () => '#000000', hasTray: () => true, onClosed: () => {},
      });
      await mw4.open();
      const w = mw4.window() as unknown as FakeWindow & { isMaximized(): boolean; isFullScreen(): boolean };
      w.isMaximized = () => true;
      textZoom.set(150);
      const whileMax = { min: w.minSize, b: w.getBounds() };
      w.isMaximized = () => false;
      w.emit('unmaximize');
      check('TS-restore-main-unmaximize: set while maximised (minimum only), the window grows to 1440x900 when it is unmaximised',
        J(whileMax.min) === '[1440,900]' && whileMax.b.width === 1280 && w.getBounds().width === 1440 && w.getBounds().height === 900, J({ whileMax, b: w.getBounds() }));
      w.emit('resize'); // the one-shot regrow armed by the unmaximize above fires on the first resize: spent before the next case
      w.setBounds({ ...w.getBounds(), width: 1300, height: 820 }); w.minSize = undefined;
      w.isFullScreen = () => true;
      w.emit('unmaximize'); w.emit('restore');
      check('TS-restore-main-not-fullscreen: a full-screen window is left alone', w.minSize === undefined && w.getBounds().width === 1300, J({ min: w.minSize, b: w.getBounds() }));
      w.close();
      textZoom.set(100);

      const fsrv2 = new HostUiServer({ handle: () => {} });
      const hf2 = new HostFrame({
        server: fsrv2, background: () => '#000000', state: { popout: () => undefined, setPopout: () => {}, flush: () => {} } as unknown as WindowStateStore, screen,
        main: { window: () => undefined, open: async () => undefined as never, controllers: new WindowControllers(fsrv2) } as never, layer: { reset: () => {} }, forgetSlot: () => {},
        stateKey: 'view:test2', title: 'Test', url: `${HOST_ORIGIN}/characters.html`, label: 'test', loadAborted: 'TEST_LOAD_ABORTED',
      });
      const fw = hf2.create({ id: 'popout:t.frame2', min: { width: 560, height: 320 }, defaultSize: { width: 900, height: 600 }, maximisable: false, quiet: true }) as unknown as FakeWindow;
      await hf2.ready();
      fw.setBounds({ x: 100, y: 100, width: 600, height: 350 });
      fw.minimize();
      textZoom.set(150);
      const whileMin = { min: fw.minSize, b: fw.getBounds() };
      fw.restore();
      check('TS-restore-frame-restore: set while minimised (minimum only), a pop-out or overview window grows to 840x480 when it is restored',
        J(whileMin.min) === '[840,480]' && whileMin.b.width === 600 && fw.getBounds().width === 840 && fw.getBounds().height === 480, J({ whileMin, b: fw.getBounds() }));
      fw.close();
      await tick();
    } finally { textZoom.set(100); }
  }
}

main().catch(e => { suite.count(false); console.log(`FAIL PW: threw ${String((e as Error)?.stack ?? e).slice(0, 600)}`); }).then(() => {
  suite.end();
  process.exit();
});
