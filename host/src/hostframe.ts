// The window shell the pop-outs (popouts.ts) and the overview window (hostviewwindow.ts) share: a frameless `BaseWindow` with one host page
// (a `WebContentsView`), its saved spot in windows.json, the pin (plain always-on-top, or the pin layer), the permission-prompt shield, the title bar
// request, the host-driven drag, the crash gate and the zoom/navigation locks. What differs between the two (the plugin view a pop-out carries, which page
// loads, what "back" shows) stays with the owner, which hands it in as the hooks of `HostFrameDeps`.
//
// A closing frame counts as absent: every query answers as if the window were gone, as the owners' own maps did.
import { BaseWindow, WebContentsView, screen } from 'electron';
import * as path from 'node:path';
import type { HostUiServer } from './hostui/server';
import type { HostLayer } from './hostlayer';
import type { MainWindow, OsScreen } from './mainwindow';
import { clientRect, electronWindowDrag } from './mainwindow';
import { LayerSync } from './pinlayer';
import type { PinLayer } from './pinlayer';
import type { WindowDrag } from './windowdrag';
import type { Rect, WindowId, WindowState } from '../shared/hostui';
import { coded } from './errors';
import { CrashGate } from './crashgate';
import { displayOf, modeFor, placeWindow } from './windowstate';
import { textZoom } from './textzoom';
import { scaledMin } from './textsize';
import { MinFollower, workAreaOf } from './windowmin';
import { regrowOnce } from './regrow';
import type { WindowStateStore } from './windowstate';

/** A keep-above change reported this soon after the host's own is its echo (the off/on re-assert), not the window manager's. */
const KEEP_ECHO_MS = 1_500;

type Size = { width: number; height: number };

export type HostFrameDeps = {
  server: HostUiServer;
  /** The opaque window colour of the effective theme: read at creation and on `recolor()`. */
  background: () => string;
  state: WindowStateStore;
  screen: OsScreen;
  main: Pick<MainWindow, 'window' | 'open' | 'controllers'>;
  layer: Pick<HostLayer, 'reset'>;
  /** Forgets the window's reported slot (it closed, or its page reloaded). */
  forgetSlot: (win: WindowId) => void;
  /** The app is quitting: a window that closes now stays "open" in windows.json, so it reopens at the next start. */
  quitting?: () => boolean;
  /** The window was pinned or focused: it may sit above the toasts now, which raise again. */
  onTop?: () => void;
  /** The window opened, closed, moved, resized, pinned, minimised, restored, focused or blurred (the prompt queue and its shields follow). */
  onVisibility?: () => void;
  /** The pin layer (KWin): a pinned window stays above an active fullscreen client. Without it a pin is the plain always-on-top. */
  pinLayer?: PinLayer;
  /** The window's key in windows.json (`popouts`). */
  stateKey: string;
  title: string;
  /** The host page this window loads. */
  url: string;
  /** The log labels: the one printed when the page gave up (`HOST_PAGE_GAVE_UP <label>`) and the code printed when the first load was aborted. */
  label: string;
  loadAborted: string;
  /** The window exists (its view is not laid out yet): the owner claims what its page will show. */
  onWindow?: (win: BaseWindow) => void;
  /** The page reloaded or died: whatever the old page set up beyond the host layer and the slot is gone. */
  onReset?: (win: BaseWindow) => void;
  /** The window is closing and saved: the owner takes back what it lent the window. `backing`: closed by "back to main window". */
  onRelease?: (backing: boolean) => void;
  /** "Back to main window": the main window is open now. */
  onBack?: () => void;
  /**
   * The window is gone for the user, after `onRelease` (plugin API 1.22.0 `window.onClosed`): the user closed it (its title bar's close, or the window manager's), or
   * its page gave up after the window was shown. Not "Back to main window", a close the owner makes (`close()`), a page that never
   * loaded or gave up before the window was shown, or a close while the app quits. Once per window.
   */
  onGone?: () => void;
};

type Entry = {
  win: BaseWindow; view: WebContentsView;
  ready: Promise<void>; loaded: boolean; closing: boolean; backing: boolean; firstLoad: boolean; quiet: boolean; request?: string;
  /** Set while a permission-prompt shield covers the window: the pin the user had (the real always-on-top is dropped meanwhile). */
  shieldPin?: boolean;
  /** Who holds the shield (`prompt`, `wizard`): the pin comes back only when the last owner lets go. */
  shieldOwners: Set<string>;
  /** A host-initiated close that keeps the "reopen at start" flag (the plugin was switched off or denied, not closed by the user). */
  keepOpen?: boolean;
  /** The window closes because its page crashed for good: the open flag is cleared even when the app is quitting. */
  dropFlag?: boolean;
  /** The host closes the window (`close()`, or a page that never loaded), not the user: no `onGone`. */
  byHost?: boolean;
  /** The host-driven title bar move (only while the window carries the pin layer type). */
  dragger?: WindowDrag;
  dragSeq: number;
  /** The real keep-above the host last set (what `isAlwaysOnTop` will read once X11 has applied it). */
  keep: boolean;
  layerSync?: LayerSync;
  /** A host-driven minimise is under way (the layer goes first); cleared when the window is restored. */
  minimizing?: boolean;
  /** When the host last changed keep-above itself (a change reported soon after is its echo; later ones are the window manager's). */
  keepAt?: number;
  /** No owner passes `true` yet: the Maximise branch (here and in `stateOf`) is unexercised until one does. */
  maximisable: boolean;
};

export class HostFrame {
  private entry: Entry | undefined;
  private id!: WindowId; // set by `create`; nothing runs before it
  private readonly closed: (() => void)[] = [];

  constructor(private readonly d: HostFrameDeps) {}

  /** `fn` runs once the window has closed and released everything. */
  onClosed(fn: () => void): void { this.closed.push(fn); }

  /** Whether the window exists and is not closing. */
  isOpen(): boolean { const e = this.entry; return !!e && !e.closing && !e.win.isDestroyed(); }
  private live(): Entry | undefined { return this.isOpen() ? this.entry : undefined; }

  /** Whether the host page has loaded. */
  isLoaded(): boolean { return this.entry?.loaded === true; }
  /** Resolves when the page has loaded (or the load was aborted). */
  ready(): Promise<void> { return this.entry?.ready ?? Promise.resolve(); }

  /** The open window (undefined: none, or closing). */
  window(): BaseWindow | undefined { return this.live()?.win; }

  /** The window's host page (tests drive it). */
  hostView(): WebContentsView | undefined { return this.live()?.view; }

  /** The theme changed: the window and its page take the new colour. */
  recolor(): void {
    const e = this.live();
    if (!e) return;
    const c = this.d.background();
    e.win.setBackgroundColor(c);
    e.view.setBackgroundColor(c);
  }

  /** Whether the window is pinned as the user set it (also while a prompt shield has dropped the real always-on-top). */
  pinned(): boolean { const e = this.live(); return !!e && this.pinOf(e); }
  private pinOf(e: Entry): boolean { return e.shieldPin ?? e.keep; }
  private setKeep(e: Entry, v: boolean): void { e.keep = v; e.keepAt = Date.now(); e.win.setAlwaysOnTop(v, 'screen-saver'); }
  private reassertKeep(e: Entry): void { e.keepAt = Date.now(); e.win.setAlwaysOnTop(!e.keep, 'screen-saver'); e.win.setAlwaysOnTop(e.keep, 'screen-saver'); }
  private endDrag(e: Entry): void { e.dragSeq++; e.dragger?.end(); }

  /** The user's pin choice. Shielded: the real pin is down, so the choice applies when the shield goes. */
  setPin(v: boolean): void {
    const e = this.live();
    if (!e) return;
    if (e.shieldPin !== undefined) e.shieldPin = v;
    else if (e.keep !== v) { this.setKeep(e, v); e.layerSync?.sync(); }
    this.save(); this.pushState(); this.d.onTop?.();
  }

  /** A cynod restart: the window's layer is made to match its pin again (a call that failed while the sidecar was down). */
  resyncLayer(): void { this.entry?.layerSync?.sync(); }

  /** The window's on-screen bounds; undefined when it is minimised, hidden or gone. */
  boundsOf(): Rect | undefined {
    const e = this.live();
    if (!e || e.win.isMinimized() || !e.win.isVisible()) return undefined;
    return e.win.getBounds();
  }

  /**
   * A permission-prompt shield covers the window (`on`) or goes away. While it covers, the window's always-on-top is dropped so the prompt's
   * window can come to the front; the user's pin is kept and restored afterwards. Several owners may hold it; the pin returns with the last.
   */
  setShieldPin(on: boolean, owner = 'prompt'): void {
    const e = this.live();
    if (!e) return;
    const owners = e.shieldOwners;
    if (on) { const had = owners.size > 0; owners.add(owner); if (had) return; }
    else if (!owners.delete(owner) || owners.size > 0) return; // another owner still needs it down
    if (on && e.shieldPin === undefined) {
      e.shieldPin = e.keep;
      if (e.shieldPin) { this.setKeep(e, false); e.layerSync?.sync(); }
    } else if (!on && e.shieldPin !== undefined) {
      const pin = e.shieldPin;
      e.shieldPin = undefined;
      if (pin) { this.setKeep(e, true); e.layerSync?.sync(); }
    } else return;
    this.pushState();
    this.d.onTop?.();
  }

  /** The window's title bar request state (a permission prompt shows in it); undefined clears it. */
  setRequest(text?: string): void {
    const e = this.live();
    if (!e || e.request === text) return;
    e.request = text;
    this.pushState();
  }

  /** Brings the window to the front; false when it is not open. */
  focus(): boolean {
    const e = this.live();
    if (!e) return false;
    if (e.win.isMinimized()) e.win.restore();
    e.win.show();
    e.win.focus();
    this.d.onTop?.();
    return true;
  }

  /** The owner closes the window (not the user: no `onGone`). `keepOpen`: the "reopen at start" flag stays (the plugin was switched off, not closed by the user). */
  close(opts: { keepOpen?: boolean } = {}): void {
    const e = this.live();
    if (!e) return;
    if (opts.keepOpen) e.keepOpen = true;
    e.byHost = true;
    e.win.close();
  }

  /** "Back to main window": the window closes and the main window opens (`onBack` then runs). */
  back(): void {
    const e = this.entry;
    if (!e || e.closing) return;
    e.backing = true;
    e.win.close();
    void this.d.main.open().then(() => this.d.onBack?.()).catch(() => {});
  }

  private stateOf(e: Entry): WindowState {
    const w = e.win;
    const width = clientRect(w).width;
    return {
      maximized: e.maximisable && w.isMaximized(), pinned: this.pinOf(e), focused: w.isFocused(), width, mode: modeFor(textZoom.cssWidth(width)),
      ...(this.d.pinLayer?.active(w) ? { hostDrag: true } : {}),
      ...(e.request !== undefined ? { request: e.request } : {}),
    };
  }

  /** The window's state goes to its page. */
  pushState(): void { const e = this.entry; if (e) this.push(e); }
  private push(e: Entry): void {
    if (!e.win.isDestroyed() && !e.closing) this.d.server.emit('window.state', this.stateOf(e), this.id);
  }

  /** The spot as windows.json keeps it. `open` is true while the window is open, and also when it closes because the app quits. */
  save(open = true): void { const e = this.entry; if (e) this.saveEntry(e, open); }
  private saveEntry(e: Entry, open = true): void {
    const { win } = e;
    if (win.isDestroyed() || !e.loaded) return;
    const key = this.d.stateKey;
    const prev = this.d.state.popout(key);
    if (win.isMinimized() && prev) { this.d.state.setPopout(key, { ...prev, pinned: this.pinOf(e), open }); return; }
    this.d.state.setPopout(key, { bounds: win.getNormalBounds(), pinned: this.pinOf(e), open });
  }

  /** Builds the window and starts loading its page. Once per frame. */
  create(opts: { id: WindowId; min: Size; defaultSize: Size; maximisable: boolean; quiet: boolean }): BaseWindow {
    const { server, state, main } = this.d;
    const winId = opts.id;
    this.id = winId;
    const displays = this.d.screen.displays();
    const mw = main.window();
    const home = (mw ? displayOf(mw.getBounds(), displays) : undefined) ?? displays.find(x => x.primary) ?? displays[0];
    const saved = state.popout(this.d.stateKey);
    // The minimum is the base times the text size, at most the work area of the display the window opens on.
    const min = scaledMin(opts.min, textZoom.get(), (saved?.bounds ? workAreaOf(saved.bounds, displays) : undefined) ?? home?.workArea);
    const bounds = home ? placeWindow(saved?.bounds, displays, { display: home, size: opts.defaultSize }, min) : { x: 0, y: 0, ...opts.defaultSize };
    const win = new BaseWindow({
      ...bounds, frame: false, show: false, minWidth: min.width, minHeight: min.height, backgroundColor: this.d.background(), title: this.d.title,
    });
    if (saved?.pinned) win.setAlwaysOnTop(true, 'screen-saver');
    const view = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'preload-host.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, ...textZoom.webPreferences() },
    });
    view.setBackgroundColor(this.d.background());
    win.contentView.addChildView(view);
    const wc = view.webContents;
    // The text size zooms this page (isolated); a change moves the width mode (CSS width = width / factor), so the page hears the state again.
    textZoom.track(wc);
    // The window's minimum is the base times the text size, capped at the work area it is on: it follows a text size change (a smaller window grows), a move
    // to another display once the moves rest, and a change of the displays (as the main window's).
    const follow = new MinFollower<BaseWindow>(win, {
      base: opts.min, size: () => textZoom.get(), displays: () => this.d.screen.displays(), pin: this.d.pinLayer, busy: () => e.dragger?.active === true,
    });
    const offZoom = textZoom.onChange(() => { follow.apply(); this.pushState(); });
    wc.once('destroyed', offZoom);
    const offScreen = this.d.screen.watch?.(() => follow.displaysChanged());
    const e: Entry = {
      win, view, ready: Promise.resolve(), loaded: false, closing: false, backing: false, firstLoad: true, quiet: opts.quiet, dragSeq: 0, keep: !!saved?.pinned,
      shieldOwners: new Set<string>(), maximisable: opts.maximisable,
    };
    this.entry = e;
    const pl = this.d.pinLayer;
    e.layerSync = pl ? new LayerSync(pl, win, {
      wanted: () => e.keep && !win.isMinimized() && !win.isMaximized() && !e.minimizing, // pinned and not shielded (the shield drops the real keep-above) and not minimised
      reassert: () => this.reassertKeep(e),
      changed: () => { if (!win.isDestroyed() && !e.closing) this.push(e); },
    }) : undefined;
    this.d.onVisibility?.();

    const fit = () => { if (!win.isDestroyed()) view.setBounds(clientRect(win)); };
    fit();
    this.d.onWindow?.(win);

    // Pinch zoom stays off; Ctrl and Cmd with + - = 0 step the text size instead of the browser zoom. Navigation and new windows are blocked: the host page never leaves its origin.
    wc.setVisualZoomLevelLimits(1, 1).catch(() => {});
    wc.on('before-input-event', (ev, input) => { textZoom.handleKey(ev, input); });
    wc.on('will-navigate', ev => ev.preventDefault());
    wc.on('will-redirect', ev => ev.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    // A reload or a dead page (the dead one is loaded again): whatever the old page set up (popups, slot) is gone.
    const reset = () => { if (e.closing) return; this.d.onReset?.(win); this.d.forgetSlot(winId); this.d.layer.reset(winId); };
    // Only a committed new document counts: a navigation will-navigate cancels (a file dropped on the page) leaves the page and its dialog as they are.
    wc.on('did-navigate', () => { if (e.firstLoad) { e.firstLoad = false; return; } reset(); });
    const crashes = new CrashGate();
    wc.on('render-process-gone', (_ev, details) => {
      reset();
      this.endDrag(e); // a page that died mid-drag never sends the end
      if (e.closing || win.isDestroyed()) return;
      if (crashes.allow(details.reason, Date.now())) { if (!wc.isDestroyed()) wc.reload(); return; }
      // The gate gave up: a dead frameless window would stay (the tray would keep focusing it). Close it; the "reopen at start" flag is cleared,
      // so a crash that reproduces at load does not come back every start.
      if (details.reason === 'clean-exit') return;
      console.error('HOST_PAGE_GAVE_UP', this.d.label);
      e.keepOpen = false;
      e.dropFlag = true;
      win.close();
    });

    server.attach({ id: wc.id, send: (ch, ...a) => wc.send(ch, ...a), isDestroyed: () => wc.isDestroyed() }, winId);
    wc.once('destroyed', () => server.detach(wc.id));
    main.controllers.set(winId, {
      state: () => this.stateOf(e),
      control: action => {
        if (win.isDestroyed()) return;
        switch (action) {
          case 'minimize':
            // A window of the pin layer cannot be minimised (KWin ignores it for such windows): it leaves the layer first, and returns on restore.
            if (this.d.pinLayer?.active(win)) e.layerSync?.leave(on => { e.minimizing = on; }, () => win.minimize());
            else win.minimize();
            break;
          case 'maximize':
            if (!e.maximisable) throw coded('bad_params', 'unknown window action'); // no Maximise on these windows
            if (win.isMaximized()) win.unmaximize(); else win.maximize();
            break;
          case 'pin': this.setPin(!this.pinOf(e)); break;
          case 'close': if (!e.closing) win.close(); break; // the user's close button: a user close (`onGone`), like the window manager's
          case 'back': this.back(); break;
          default: throw coded('bad_params', 'unknown window action');
        }
      },
      drag: (phase, at) => {
        const pl2 = this.d.pinLayer;
        if (win.isDestroyed() || !pl2) return;
        const seq = ++e.dragSeq;
        if (phase === 'end') { e.dragger?.end(); void pl2.rest(win); return; }
        if (phase === 'cancel') { e.dragger?.cancel(); void pl2.rest(win); return; }
        if (e.closing || win.isMaximized() || !pl2.active(win)) return; // only a window of the pin layer is moved by the host
        const dr = (e.dragger ??= electronWindowDrag(win, pl2));
        // Where the pointer went down (the page knows exactly); the window's position is read a moment later, before the window has moved.
        const c0 = at ? screen.dipToScreenPoint(at) : dr.sample();
        void pl2.position(win).then(pos => { if (pos && seq === e.dragSeq && !win.isDestroyed()) dr.start(pos, c0); });
      },
    });

    wc.once('did-finish-load', () => {
      if (win.isDestroyed() || e.closing) return;
      e.loaded = true;
      if (e.quiet) win.showInactive(); else win.show();
      // The layer type goes on after the first show: KWin ignores the position of a window that is mapped with it (measured), a live change keeps it.
      if (saved?.pinned) e.layerSync?.sync();
      this.d.onVisibility?.();
      this.saveEntry(e);
      this.push(e);
      // X11 applies "always on top" once the window is mapped, without an event: the page hears about it a moment later.
      setTimeout(() => this.push(e), 300).unref();
    });
    // X11 may not report the final size in 'resize': the content view's bounds sync the prompt's window too (the notice under 480x400; the sync is idempotent)
    win.contentView.on('bounds-changed', () => { fit(); this.push(e); this.d.onVisibility?.(); });
    win.on('resize', () => { this.saveEntry(e); if (!e.dragger?.active) this.d.pinLayer?.settle(win); this.d.onVisibility?.(); }); // fit and the width-mode push come from 'bounds-changed' above
    win.on('move', () => { this.saveEntry(e); if (!e.dragger?.active) this.d.pinLayer?.settle(win); this.d.onVisibility?.(); follow.moved(); });
    wc.on('did-start-navigation', (_ev, _url, _inPlace, isMainFrame) => { if (isMainFrame) this.endDrag(e); });
    win.on('blur', () => this.endDrag(e));
    for (const ev of ['focus', 'blur', 'minimize', 'restore', 'always-on-top-changed'] as const) {
      // 'always-on-top-changed' exists on BaseWindow in the typings of newer Electron only
      (win as unknown as { on(ev: string, f: () => void): void }).on(ev, () => {
        // A keep-above the window manager set (its window menu): follow it. Not while a prompt shields the window.
        if (ev === 'always-on-top-changed' && e.loaded && e.shieldPin === undefined && Date.now() - (e.keepAt ?? 0) > KEEP_ECHO_MS && win.isAlwaysOnTop() !== e.keep) { e.keep = win.isAlwaysOnTop(); e.layerSync?.sync(); }
        if (ev === 'always-on-top-changed') this.saveEntry(e);
        if (ev === 'focus') this.d.onTop?.();
        this.d.onVisibility?.();
        this.push(e);
      });
    }
    for (const ev of ['show', 'hide'] as const) (win as unknown as { on(ev: string, f: () => void): void }).on(ev, () => this.d.onVisibility?.());
    // A text size change while the window is maximised or minimised only set the minimum: it grows to it when it is restored or unmaximised (not full screen).
    const regrow = (): void => { if (!win.isDestroyed() && !win.isFullScreen()) follow.apply(); };
    const regrowLater = regrowOnce(win, regrow); // X11: the unmaximize event can come before getBounds shows the restored size; once more on the next resize
    win.on('restore', () => { e.minimizing = false; this.d.pinLayer?.expectResize(win); e.layerSync?.sync(); regrow(); regrowLater.arm(); }); // back from a minimise: the layer comes back with it
    for (const ev of ['maximize', 'unmaximize'] as const) (win as unknown as { on(ev: string, f: () => void): void }).on(ev, () => { if (ev === 'unmaximize') this.d.pinLayer?.expectResize(win); e.layerSync?.sync(); if (ev === 'unmaximize') { regrow(); regrowLater.arm(); } }); // a maximised window is off the layer
    win.on('close', () => this.onClose(e));
    win.on('closed', () => {
      follow.dispose(); regrowLater.clear(); offScreen?.();
      this.endDrag(e);
      e.layerSync = undefined;
      server.detach(wc.id);
      if (!wc.isDestroyed()) wc.close(); // a view's page outlives its window unless it is closed
    });

    e.ready = (async () => {
      // The window may be closed during its first load: that rejects loadURL, which must not take the app down.
      try { await wc.loadURL(this.d.url); }
      catch (err) {
        if (!e.closing) console.error(this.d.loadAborted, String((err as { code?: string })?.code ?? 'error')); // a deliberate close is no error
        if (!e.loaded && !win.isDestroyed() && !e.closing) { e.byHost = true; win.close(); } // a window that never loaded would stay hidden: drop it
      }
    })();
    return win;
  }

  private onClose(e: Entry): void {
    if (e.closing) return;
    e.closing = true;
    if (this.entry === e) this.entry = undefined;
    this.d.onVisibility?.();
    if (e.loaded) { this.saveEntry(e, !e.dropFlag && (this.d.quitting?.() === true || e.keepOpen === true)); this.d.state.flush(); }
    else if (e.dropFlag) { // the page died before it ever loaded: the flag still goes, or the window would come back and die at every start
      const prev = this.d.state.popout(this.d.stateKey);
      if (prev) { this.d.state.setPopout(this.d.stateKey, { ...prev, open: false }); this.d.state.flush(); }
    }
    // Read before the release: whether the window is gone for the user (`onGone`): the user's close, or a page that gave up after the window was shown (its plugin page
    // runs on hidden, so a share it holds must end). Not Back, not the owner's close, not a page that never loaded or gave up before the
    // window was shown, not while quitting. `onClose` runs once per window (`closing`), so a close or a crash that follows reports nothing more.
    const gone = !e.backing && e.byHost !== true && (e.dropFlag !== true || e.loaded) && this.d.quitting?.() !== true;
    this.d.onRelease?.(e.backing);
    this.d.forgetSlot(this.id);
    this.d.layer.reset(this.id);
    this.d.main.controllers.delete(this.id);
    this.d.server.detach(e.view.webContents.id);
    if (gone) { try { this.d.onGone?.(); } catch { /* the owner's listener must not stop the close */ } }
    for (const fn of [...this.closed]) { try { fn(); } catch { /* a listener must not stop the others */ } }
  }
}
