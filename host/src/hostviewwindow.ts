// A host view in its own window: `view:characters`, the character overview. It is built like a pop-out (frameless `BaseWindow`, one host page, the
// pin layer, the prompt shield, the toast anchor), but the page is the host's own: there is no plugin view and no `view.slot`. Its spot lives in
// windows.json under `popouts["view:characters"]` and it reopens at start as a pop-out does (deferred on a hidden start).
//
//   open   the window opens, or the open one comes to the front
//   back   the window closes and the main window opens and shows the same view (`overview.show`)
//   close  the window closes; the main window keeps what it shows
import type { BaseWindow } from 'electron';
import type { HostUiServer } from './hostui/server';
import type { HostLayer } from './hostlayer';
import type { MainWindow, OsScreen } from './mainwindow';
import type { PinLayer } from './pinlayer';
import type { Rect, WindowId } from '../shared/hostui';
import { HostFrame } from './hostframe';
import type { WebContentsView } from 'electron';
import { hostPageUrl } from './hostscheme';
import type { WindowStateStore } from './windowstate';

/** The smallest overview window: the five compact columns need about this much. */
export const VIEW_MIN = { width: 560, height: 320 } as const;
const DEFAULT_SIZE = { width: 860, height: 800 } as const;

export type HostViewDeps = {
  /** The view's name: the window id is `view:<name>`. */
  name: string;
  /** The window title (the taskbar entry). */
  title: string;
  /** The host page below dist/renderer/host/. */
  page: string;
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
  /** What "back" asks of the main window's page once it is open. */
  backEvent?: 'overview.show';
  /** The pin layer (KWin): a pinned window stays above an active fullscreen client. Without it a pin is the plain always-on-top. */
  pinLayer?: PinLayer;
};

export class HostViewWindow {
  readonly id: WindowId;
  private readonly key: string;
  private frame: HostFrame | undefined;
  private readonly fns: (() => void)[] = [];

  constructor(private readonly d: HostViewDeps) {
    this.id = `view:${d.name}`;
    this.key = this.id;
  }

  /** `fn` runs whenever the window opens or goes away. */
  onChange(fn: () => void): void { this.fns.push(fn); }
  private changed(): void { for (const fn of [...this.fns]) { try { fn(); } catch { /* a listener must not stop the others */ } } }

  isOpen(): boolean { return this.frame?.isOpen() === true; }

  /** The theme changed: the open window and its page take the new colour. */
  recolor(): void { this.frame?.recolor(); }

  /** The open window (undefined: none, or closing). */
  window(): BaseWindow | undefined { return this.frame?.window(); }

  /** The window's host page (tests drive it). */
  hostView(): WebContentsView | undefined { return this.frame?.hostView(); }

  /** Opens the window, or brings the open one to the front. Resolves with the window once its page has loaded (or the load was aborted). */
  async open(opts: { quiet?: boolean } = {}): Promise<BaseWindow> {
    const have = this.frame;
    if (have?.isOpen()) {
      const w = have.window()!; // read before the await: the window may close meanwhile
      if (have.isLoaded()) have.focus();
      await have.ready();
      return w;
    }
    const frame = this.newFrame();
    const win = frame.create({ id: this.id, min: VIEW_MIN, defaultSize: DEFAULT_SIZE, maximisable: false, quiet: opts.quiet === true });
    this.changed();
    await frame.ready();
    return win;
  }

  private newFrame(): HostFrame {
    const d = this.d;
    const frame = new HostFrame({
      server: d.server, background: d.background, state: d.state, screen: d.screen, main: d.main, layer: d.layer, forgetSlot: d.forgetSlot,
      quitting: d.quitting, onTop: d.onTop, onVisibility: d.onVisibility, pinLayer: d.pinLayer,
      stateKey: this.key, title: d.title, url: hostPageUrl(d.page), label: d.name, loadAborted: 'HOSTVIEW_LOAD_ABORTED',
      onRelease: () => { if (this.frame === frame) this.frame = undefined; },
      onBack: () => { if (d.backEvent) d.server.emit(d.backEvent, {}, 'main'); },
    });
    frame.onClosed(() => this.changed());
    this.frame = frame;
    return frame;
  }

  /** Brings the open window to the front; false when it is not open. */
  focus(): boolean { return this.frame?.focus() === true; }

  /** "Back to main window": the window closes, the main window opens and its page shows the same view. */
  back(): void { this.frame?.back(); }

  close(): void { this.frame?.close(); }

  /** Whether the window is pinned as the user set it (also while a prompt shield has dropped the real always-on-top). */
  pinned(): boolean { return this.frame?.pinned() === true; }

  /** A cynod restart: the window's layer is made to match its pin again (a call that failed while the sidecar was down). */
  resyncLayer(): void { this.frame?.resyncLayer(); }

  /** The window's on-screen bounds; undefined when it is minimised, hidden or gone. */
  boundsOf(): Rect | undefined { return this.frame?.boundsOf(); }

  /** A permission-prompt shield covers the window (`on`) or goes away; the user's pin is kept and restored afterwards (as the pop-outs'). */
  setShieldPin(on: boolean, owner = 'prompt'): void { this.frame?.setShieldPin(on, owner); }

  /** The window's title bar request state (a permission prompt shows in it); undefined clears it. */
  setRequest(text: string | undefined): void { this.frame?.setRequest(text); }

  /** The window that was open when the app quit reopens (without taking the keyboard focus). */
  async restoreAtStart(): Promise<void> {
    if (this.d.state.openViews().includes(this.key)) await this.open({ quiet: true }).catch(() => {});
  }
}
