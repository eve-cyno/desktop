// The main window: one frameless BaseWindow whose first child is the host page (eve-host://app/index.html). Later tasks add the
// plugin view above it. Closing destroys the window (the app keeps running in the tray, see tray.ts); its spot is saved first.
import { BaseWindow, WebContentsView, screen } from 'electron';
import * as path from 'node:path';
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import type { HostUiServer } from './hostui/server';
import type { HostCalls, WindowId, WindowState } from '../shared/hostui';
import { hostPageUrl } from './hostscheme';
import { coded } from './errors';
import { CrashGate } from './crashgate';
import { modeFor, placeWindow } from './windowstate';
import { textZoom } from './textzoom';
import { fits as sizeFits, scaledMin } from './textsize';
import type { TextSize } from './textsize';
import { MinFollower, workAreaOf } from './windowmin';
import { regrowOnce } from './regrow';
import { LayerSync } from './pinlayer';
import type { PinLayer } from './pinlayer';
import { WindowDrag, topOfDisplayAt } from './windowdrag';
import type { WindowStateStore } from './windowstate';

/** The move of a window by the host: it follows the cursor (60 Hz) while a drag runs (see windowdrag.ts). */
export function electronWindowDrag(w: BaseWindow, pl: PinLayer): WindowDrag {
  // Physical pixels throughout: cynod moves the X window itself (position only), because Electron's setBounds/setPosition change the size at a
  // fractional scale factor (measured at 1.25 and 1.5), and KWin re-places a window of the pin layer when its size changes.
  return new WindowDrag({
    cursor: () => screen.dipToScreenPoint(screen.getCursorScreenPoint()),
    moveTo: p => pl.moveTo(w, p),
    minY: c => topOfDisplayAt(c, screen),
    every: (fn, ms) => { const h = setInterval(fn, ms); return () => clearInterval(h); },
    now: () => Date.now(),
  });
}

/** A window's client area as `{0, 0, w, h}`: its content view's bounds. */
export function clientRect(w: BaseWindow | undefined): Rect {
  if (!w || w.isDestroyed()) return { x: 0, y: 0, width: 0, height: 0 };
  const b = w.contentView.getBounds();
  return { x: 0, y: 0, width: b.width, height: b.height };
}

export type OsScreen = {
  displays(): DisplayInfo[];
  /** Runs `f` after a display is added or removed or its metrics change; returns the unsubscribe (osscreen.ts: one Electron listener set for every window). */
  watch?(f: () => void): () => void;
};
export const MAIN_MIN = { width: 960, height: 600 } as const;
const DEFAULT_SIZE = { width: 1280, height: 800 } as const;
/** A keep-above change reported this soon after the host's own is its echo (the off/on re-assert), not the window manager's. */
const KEEP_ECHO_MS = 1_500;

export type MainWindowDeps = {
  server: HostUiServer; state: WindowStateStore; screen: OsScreen; quitting: () => boolean; onClosed: () => void;
  /** The opaque window colour of the effective theme: read at creation and on `recolor()`. */
  background: () => string;
  /** Called before the window goes away (close, or an aborted first load): plugin views placed in it are re-parked here. */
  beforeClose?: (win: BaseWindow) => void;
  /** The window's page committed a new document (first load, reload) or its process died: whatever the old page set up (popups, slot) is gone. */
  onPageReset?: () => void;
  /** The window opened, closed, moved, resized, pinned, minimised, restored, shown, hidden, focused or blurred (the prompt queue and its shields follow). */
  onVisibility?: () => void;
  /** Whether the app has a tray (a window that died for good keeps the app alive only then). */
  hasTray?: () => boolean;
  /** The pin layer (KWin): pinned windows stay above an active fullscreen client. Without it a pin is the plain always-on-top. */
  pinLayer?: PinLayer;
  /** The work area the window is on changed (it moved to another display, or the displays changed): the text size steps that fit may have moved. */
  onDisplay?: () => void;
};

/** `drag` is the host-driven title bar move of a window that carries the pin layer type. */
export type WindowController = { state(): WindowState; control(action: WindowAction): void; drag?(phase: 'start' | 'end' | 'cancel', at?: { x: number; y: number }): void };
type WindowAction = HostCalls['window.control']['params']['action'];

export class WindowControllers {
  private readonly map = new Map<WindowId, WindowController>();
  constructor(server: HostUiServer) {
    const of = (id: WindowId): WindowController => {
      const c = this.map.get(id);
      if (!c) throw coded('not_found', 'unknown window');
      return c;
    };
    server.register('window.state', (_p, from) => of(from).state());
    server.register('window.control', (p, from) => {
      const action = typeof p === 'object' && p !== null ? (p as { action?: unknown }).action : undefined;
      if (typeof action !== 'string') throw coded('bad_params', 'action');
      of(from).control(action as WindowAction);
    });
    server.register('window.drag', (p, from) => {
      const phase = typeof p === 'object' && p !== null ? (p as { phase?: unknown }).phase : undefined;
      if (phase !== 'start' && phase !== 'end' && phase !== 'cancel') throw coded('bad_params', 'phase');
      const o = p as { x?: unknown; y?: unknown };
      of(from).drag?.(phase, typeof o.x === 'number' && typeof o.y === 'number' && Number.isFinite(o.x) && Number.isFinite(o.y) ? { x: o.x, y: o.y } : undefined);
    });
  }
  set(id: WindowId, c: WindowController): void { this.map.set(id, c); }
  delete(id: WindowId): void { this.map.delete(id); }
}

export class MainWindow {
  private win: BaseWindow | undefined;
  private view: WebContentsView | undefined;
  private loaded = false;
  private request: string | undefined;
  /** Set while a permission-prompt shield covers the window: the pin the user had (the real always-on-top is dropped meanwhile). */
  private shieldPin: boolean | undefined;
  /** The real keep-above the host last set (what `isAlwaysOnTop` will read once X11 has applied it). */
  private keep = false;
  private layerSync: LayerSync | undefined;
  /** A window saved maximised is being maximised at start: it is not put on the layer meanwhile. */
  private maximizing = false;
  /** A host-driven minimise is under way (the layer goes first); cleared when the window is restored. */
  private minimizing = false;

  /** One `window.state` / `window.control` dispatcher for every host window; the pop-out manager (popouts.ts) adds `popout:<id>` controllers here. */
  readonly controllers: WindowControllers;
  private retiring = new WeakSet<BaseWindow>();
  private closing = new WeakSet<BaseWindow>();

  constructor(private readonly deps: MainWindowDeps) {
    this.controllers = new WindowControllers(deps.server);
    this.controllers.set('main', {
      state: () => this.state(),
      control: action => {
        const w = this.window();
        if (!w) return;
        switch (action) {
          case 'minimize': this.minimize(w); break;
          case 'maximize': this.maximize(w); break;
          case 'pin':
            if (this.shieldPin !== undefined) this.shieldPin = !this.shieldPin; // shielded: the real pin is down; the user's choice applies when the shield goes
            else { this.setKeep(w, !this.keep); this.layerSync?.sync(); }
            this.persist(); this.pushState(); break;
          case 'close': w.close(); break;
          case 'back': break; // pop-outs only
          default: throw coded('bad_params', 'unknown window action');
        }
      },
      drag: (phase, at) => {
        const w = this.window();
        const pl = this.deps.pinLayer;
        if (!w || !pl) return;
        const seq = ++this.dragSeq;
        if (phase === 'end') { this.dragger?.end(); void pl.rest(w); return; }
        if (phase === 'cancel') { this.dragger?.cancel(); void pl.rest(w); return; }
        if (w.isMaximized() || w.isFullScreen() || this.closing.has(w) || !pl.active(w)) return; // only a window of the pin layer is moved by the host
        const d = (this.dragger ??= electronWindowDrag(w, pl));
        // Where the pointer went down (the page knows exactly); the window's position is read a moment later, before the window has moved.
        const c0 = at ? screen.dipToScreenPoint(at) : d.sample();
        void pl.position(w).then(pos => { if (pos && seq === this.dragSeq && !w.isDestroyed()) d.start(pos, c0); });
      },
    });
  }

  private dragger: WindowDrag | undefined;
  private dragSeq = 0;
  private endDrag(): void { this.dragSeq++; this.dragger?.end(); }

  /** Sets the real keep-above and remembers it. */
  private setKeep(w: BaseWindow, v: boolean): void { this.keep = v; this.hostKeepAt = Date.now(); w.setAlwaysOnTop(v); }
  /** When the host last changed keep-above itself: a change reported within a moment of it is the host's own, later ones are the window manager's. */
  private hostKeepAt = 0;

  /** A cynod restart: every open window's layer is made to match its pin again (a call that failed while the sidecar was down). */
  resyncLayer(): void { this.layerSync?.sync(); }

  /** Whether the step's scaled main minimum fits the work area of the display the window is on (the primary display while it is closed). */
  fitsSize(size: TextSize): boolean {
    const work = workAreaOf(this.window()?.getBounds(), this.deps.screen.displays());
    return !work || sizeFits(MAIN_MIN, size, work);
  }

  /** The window moved or was resized: KWin's re-placement after a size change is undone (see PinLayer.settle). Not during a host drag. */
  private settle(win: BaseWindow): void { if (!this.dragger?.active) this.deps.pinLayer?.settle(win); }

  /** A window of the pin layer cannot be maximised either (KWin treats it as a special, unresizable window): it leaves the layer first, and returns on restore. */
  private maximize(w: BaseWindow): void {
    if (w.isMaximized()) { w.unmaximize(); return; }
    const pl = this.deps.pinLayer;
    if (!pl?.active(w)) { w.maximize(); return; }
    // Through LayerSync, so its record of what KWin was laid out with stays true: the flag takes the window off the layer, then it maximises.
    this.layerSync?.leave(on => { this.maximizing = on; }, () => w.maximize());
  }

  private reassertKeep(w: BaseWindow): void { this.hostKeepAt = Date.now(); w.setAlwaysOnTop(!this.keep); w.setAlwaysOnTop(this.keep); }

  /** A window of the pin layer cannot be minimised (KWin ignores it for such windows): it leaves the layer first, and returns on restore. */
  private minimize(w: BaseWindow): void {
    const pl = this.deps.pinLayer;
    if (!pl?.active(w)) { w.minimize(); return; }
    this.layerSync?.leave(on => { this.minimizing = on; }, () => w.minimize()); // see maximize(): the same path, cleared on restore
  }

  /** The theme changed: the open window and its page take the new colour. */
  recolor(): void {
    const w = this.window();
    if (!w) return;
    const c = this.deps.background();
    w.setBackgroundColor(c);
    this.view?.setBackgroundColor(c);
  }

  window(): BaseWindow | undefined { return this.win && !this.win.isDestroyed() ? this.win : undefined; }
  /** The window a plugin view may be placed in: open and not closing (a `view.slot` between `close` and `closed` is ignored). */
  placeable(): BaseWindow | undefined {
    const w = this.window();
    return w && !this.closing.has(w) ? w : undefined;
  }
  /** Whether the window is pinned as the user set it (also while a prompt shield has dropped the real always-on-top). */
  pinned(): boolean { const w = this.window(); return !!w && (this.shieldPin ?? this.keep); }

  /** The window's on-screen bounds; undefined when it is minimised, hidden or gone. */
  boundsOf(): Rect | undefined {
    const w = this.window();
    return w && !w.isMinimized() && w.isVisible() ? w.getBounds() : undefined;
  }

  /** A permission-prompt shield covers the window (`on`) or goes away: the always-on-top is dropped meanwhile and the user's pin restored after. */
  setShieldPin(on: boolean): void {
    const w = this.window();
    if (!w) { this.shieldPin = undefined; return; }
    if (on && this.shieldPin === undefined) {
      this.shieldPin = this.keep;
      if (this.shieldPin) { this.setKeep(w, false); this.layerSync?.sync(); }
    } else if (!on && this.shieldPin !== undefined) {
      const pin = this.shieldPin;
      this.shieldPin = undefined;
      if (pin) { this.setKeep(w, true); this.layerSync?.sync(); }
    } else return;
    this.pushState();
  }

  /** Destroys the window (its page died for good); the next `open()` makes a fresh one. */
  destroyDead(): void {
    const w = this.window();
    if (!w) return;
    this.shieldPin = undefined;
    this.layerSync = undefined; this.keep = false; // nothing may touch the destroyed window (a cynod restart resyncs)
    // With a tray the app stays in it (open() makes a fresh window); without one, closing the main window ends the app (handleMainClosed), so a
    // dead window must not leave a headless app: the normal `closed` path runs and quits cleanly.
    if (this.deps.hasTray?.() !== false) this.retiring.add(w);
    this.deps.beforeClose?.(w);
    w.destroy();
  }

  private persist(): void {
    const w = this.window();
    if (!w || !this.loaded || w.isDestroyed() || w.isMinimized()) return;
    this.deps.state.setMain({ bounds: w.getNormalBounds(), maximized: w.isMaximized(), pinned: this.shieldPin ?? this.keep });
  }

  hostView(): WebContentsView | undefined { return this.window() ? this.view : undefined; }
  /**
   * The area the host page fills, in window coordinates: the content view's own size, the real client area on every platform (a maximised
   * frameless Windows window may have an invisible frame overhang that `getBounds()` includes: expected from Electron's semantics, not
   * measured). `getContentBounds()` is not used: on X11 it lags one step behind inside a `resize` event while Chromium swaps its
   * shadow insets (`_GTK_FRAME_EXTENTS`) on maximise and restore, and so does the
   * content view's size there. The fit therefore follows the content view's `bounds-changed`, which fires after that layout (platform-notes.md).
   */
  contentRect(): Rect { return clientRect(this.window()); }

  state(): WindowState {
    const w = this.window();
    const width = this.contentRect().width;
    return {
      maximized: w?.isMaximized() ?? false, pinned: w ? (this.shieldPin ?? this.keep) : false, focused: w?.isFocused() ?? false, width, mode: modeFor(textZoom.cssWidth(width)),
      ...(w && this.deps.pinLayer?.active(w) ? { hostDrag: true } : {}),
      ...(this.request !== undefined ? { request: this.request } : {}),
    };
  }

  /** The title bar's request state (a permission prompt shows in this window): the ice bar with this text; undefined clears it. */
  setRequest(text: string | undefined): void {
    if (this.request === text) return;
    this.request = text;
    this.pushState();
  }

  /**
   * Opens the window, or brings the open one to the front. Resolves when the host page has loaded (or the load was aborted). A call while the window's first
   * load runs (a tray click, a second instance, the open for an ESI write confirmation) joins that load: it resolves when the load ends, with the same window,
   * destroyed when the load aborted (main.ts mainOpenResult: false for every caller), and does nothing else to the window (the load shows it).
   */
  async open(): Promise<BaseWindow> {
    const have = this.window();
    if (have) {
      if (this.loaded) { if (have.isMinimized()) have.restore(); have.show(); have.focus(); return have; }
      return this.firstLoad?.win === have ? this.firstLoad.done : have;
    }
    const win = this.create();
    const done = this.loadFirst(win, this.view!);
    this.firstLoad = { win, done };
    // Both branches clear the record: loadFirst never rejects unless beforeClose or destroy throws, and then the caller's own handler sees it (no unhandled rejection here).
    const clear = (): void => { if (this.firstLoad?.win === win) this.firstLoad = undefined; };
    done.then(clear, clear);
    return done;
  }

  /** The window's first load while it runs: an open() meanwhile joins it, so a load that aborts reaches that caller too. */
  private firstLoad: { win: BaseWindow; done: Promise<BaseWindow> } | undefined;

  /** The first load of `win`'s host page. It never rejects: an aborted load drops the window and resolves with it, destroyed. */
  private async loadFirst(win: BaseWindow, view: WebContentsView): Promise<BaseWindow> {
    // The window may be closed during its first load: that rejects loadURL, which must not take the app down.
    try { await view.webContents.loadURL(hostPageUrl('index.html')); }
    catch (e) {
      console.error('MAIN_LOAD_ABORTED', String((e as { code?: string })?.code ?? 'error'));
      // A window that is still open but never loaded would stay hidden and make every later open() return it: drop it so the next open() retries.
      if (!win.isDestroyed() && !this.loaded) { this.retiring.add(win); this.deps.beforeClose?.(win); win.destroy(); }
    }
    return win;
  }

  private create(): BaseWindow {
    const { state, server } = this.deps;
    const displays = this.deps.screen.displays();
    const primary = displays.find(d => d.primary) ?? displays[0];
    const saved = state.main();
    // The minimum is the base times the text size, at most the work area of the display the window opens on.
    const min = scaledMin(MAIN_MIN, textZoom.get(), workAreaOf(saved?.bounds, displays));
    const bounds = primary
      ? placeWindow(saved?.bounds, displays, { display: primary, size: DEFAULT_SIZE }, min)
      : { x: 0, y: 0, ...DEFAULT_SIZE };
    const win = new BaseWindow({
      ...bounds, frame: false, show: false, minWidth: min.width, minHeight: min.height, backgroundColor: this.deps.background(), title: 'EVE-Cyno',
    });
    this.win = win;
    this.loaded = false;
    this.request = undefined;
    this.shieldPin = undefined; // a pin saved for an earlier window must never be applied to this one
    this.keep = false;
    this.minimizing = false;
    this.maximizing = false;
    this.dragSeq++;
    const pl = this.deps.pinLayer;
    this.layerSync = pl ? new LayerSync(pl, win, {
      // on the layer: pinned (and not shielded: the shield drops the real keep-above), shown, not maximised
      wanted: () => this.keep && !win.isMinimized() && !win.isMaximized() && !this.maximizing && !this.minimizing,
      reassert: () => this.reassertKeep(win),
      changed: () => { if (this.window() === win) this.pushState(); },
    }) : undefined;
    const view = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'preload-host.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, ...textZoom.webPreferences() },
    });
    this.view = view;
    const wc = view.webContents;
    // The text size zooms this page (isolated); a change moves the width mode (CSS width = width / factor), so the page hears the state again.
    textZoom.track(wc);
    // The window's minimum is the base times the text size, capped at the work area it is on: it follows a text size change (a smaller window grows to it,
    // `setMinimumSize` alone does not), a move to another display once the moves rest, and a change of the displays.
    const follow = new MinFollower<BaseWindow>(win, {
      base: MAIN_MIN, size: () => textZoom.get(), displays: () => this.deps.screen.displays(), pin: this.deps.pinLayer,
      busy: () => this.dragger?.active === true, onDisplay: () => this.deps.onDisplay?.(),
    });
    const offZoom = textZoom.onChange(() => { if (this.win === win) { follow.apply(); this.pushState(); } });
    wc.once('destroyed', offZoom);
    const offScreen = this.deps.screen.watch?.(() => follow.displaysChanged());
    // A text size change while the window is maximised or minimised only set the minimum: it grows to it when it is restored or unmaximised (not full screen).
    const regrow = (): void => { if (!win.isDestroyed() && !win.isFullScreen()) follow.apply(); };
    const regrowLater = regrowOnce(win, regrow); // X11: the unmaximize event can come before getBounds shows the restored size; once more on the next resize
    view.setBackgroundColor(this.deps.background());
    win.contentView.addChildView(view);
    const fit = () => { if (!win.isDestroyed()) view.setBounds(this.contentRect()); };
    fit();

    // Pinch zoom stays off (it would scale the page without moving the native plugin view); Ctrl and Cmd with + - = 0 step the text size instead of the
    // browser zoom. Navigation and new windows are blocked: the host page never leaves its origin.
    wc.setVisualZoomLevelLimits(1, 1).catch(() => {});
    wc.on('before-input-event', (e, input) => { textZoom.handleKey(e, input); });
    // A new document committed in the main frame (first load, reload): whatever the old page set up is gone. A navigation that will-navigate
    // cancels (a file or link dropped on the page) commits nothing and resets nothing: the page and its open dialogs stay.
    wc.on('did-navigate', () => this.deps.onPageReset?.());
    const crashes = new CrashGate();
    wc.on('render-process-gone', (_e, details) => {
      this.deps.onPageReset?.();
      if (this.closing.has(win) || win.isDestroyed()) return;
      if (crashes.allow(details.reason, Date.now())) { if (!wc.isDestroyed()) wc.reload(); return; } // the page comes back and reports its slot again
      // The gate gave up: a dead frameless window would stay and the tray would keep focusing it. Destroy it; the next open() creates a fresh one.
      if (details.reason === 'clean-exit') return;
      console.error('HOST_PAGE_GAVE_UP', 'main');
      this.destroyDead();
    });
    wc.on('will-navigate', e => e.preventDefault());
    wc.on('will-redirect', e => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    server.attach({ id: wc.id, send: (ch, ...a) => wc.send(ch, ...a), isDestroyed: () => wc.isDestroyed() }, 'main');
    wc.once('destroyed', () => server.detach(wc.id));

    wc.once('did-finish-load', () => {
      console.log('READY', Date.now());
      if (win.isDestroyed()) return;
      this.loaded = true;
      if (saved?.pinned) this.setKeep(win, true);
      win.show();
      // The layer type goes on after the first show: KWin ignores the position of a window that is mapped with it (measured), a live change keeps it.
      // A window saved pinned and maximised starts that way: maximised, pinned as keep-above, off the layer until it is restored.
      if (saved?.maximized) this.maximizing = true;
      if (saved?.pinned && !saved.maximized) this.layerSync?.sync();
      if (saved?.maximized) win.maximize();
      this.pushState();
    });

    const save = () => {
      if (win.isDestroyed() || win.isMinimized()) return;
      state.setMain({ bounds: win.getNormalBounds(), maximized: win.isMaximized(), pinned: this.shieldPin ?? this.keep });
    };
    // The fit and the width-mode push follow the content view's layout (maximise, restore, resize, move to another scale): it fires after the
    // size it reports is final, which `resize` does not on X11.
    win.contentView.on('bounds-changed', () => { fit(); this.pushState(); });
    win.on('resize', () => { save(); this.settle(win); this.deps.onVisibility?.(); }); // fit and the width-mode push come from 'bounds-changed' above
    win.on('move', () => { save(); this.settle(win); this.deps.onVisibility?.(); follow.moved(); });
    wc.on('render-process-gone', () => this.endDrag()); // a page that died mid-drag never sends the end
    wc.on('did-start-navigation', (_e, _url, _inPlace, isMainFrame) => { if (isMainFrame) this.endDrag(); });
    win.on('blur', () => this.endDrag());
    for (const ev of ['maximize', 'unmaximize', 'focus', 'blur', 'always-on-top-changed'] as const) {
      // 'always-on-top-changed' exists on BaseWindow in the typings of newer Electron only
      (win as unknown as { on(e: string, f: () => void): void }).on(ev, () => {
        // A keep-above the window manager set (its window menu): follow it, as before the host tracked the pin itself. Not while a prompt shields the window.
        if (ev === 'always-on-top-changed' && this.loaded && this.shieldPin === undefined && Date.now() - this.hostKeepAt > KEEP_ECHO_MS && win.isAlwaysOnTop() !== this.keep) { this.keep = win.isAlwaysOnTop(); this.layerSync?.sync(); }
        if (ev === 'maximize' || ev === 'unmaximize') { this.maximizing = false; if (ev === 'unmaximize') this.deps.pinLayer?.expectResize(win); this.layerSync?.sync(); if (ev === 'unmaximize') { regrow(); regrowLater.arm(); } } if (this.loaded && (ev === 'maximize' || ev === 'unmaximize' || ev === 'always-on-top-changed')) save(); this.pushState(); if (ev === 'focus' || ev === 'blur' || ev === 'always-on-top-changed') this.deps.onVisibility?.(); });
    }
    for (const ev of ['show', 'hide', 'minimize', 'restore'] as const) (win as unknown as { on(e: string, f: () => void): void }).on(ev, () => {
      if (ev === 'restore') { this.minimizing = false; this.deps.pinLayer?.expectResize(win); this.layerSync?.sync(); regrow(); regrowLater.arm(); } // back from a minimise: the layer comes back with it
      this.deps.onVisibility?.();
    });
    win.on('close', () => { this.closing.add(win); this.deps.beforeClose?.(win); if (this.loaded) { save(); state.flush(); } });
    win.on('closed', () => {
      follow.dispose(); regrowLater.clear(); offScreen?.();
      this.endDrag(); this.dragger = undefined;
      if (this.win === win) { this.win = undefined; this.view = undefined; this.loaded = false; this.layerSync = undefined; this.keep = false; }
      server.detach(wc.id);
      if (!wc.isDestroyed()) wc.close(); // a view's page outlives its window unless it is closed
      this.deps.onVisibility?.();
      if (!this.retiring.has(win)) this.deps.onClosed();
    });
    return win;
  }

  private pushState(): void {
    if (this.window()) this.deps.server.emit('window.state', this.state(), 'main');
  }
}
