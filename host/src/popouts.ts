// Pop-out windows: a plugin's view in its own frameless window with host chrome (popout.html, one host page per window).
// The plugin's existing view moves between the main window and its pop-out without reloading; the pop-out page reports its slot
// like the main page does (view.slot), so placement, hiding and the host layer work the same for every window.
//
//   open   claims the view for the new window at once (so the main page cannot pull it back), the page then reports the real slot
//   close  the view goes back to the main window, hidden, and the main window keeps showing what it showed; a close by the user, or a dropped page, tells the
//          plugin (API 1.22.0 `window.onClosed`: registry.windowClosed)
//   back   the view is parked, the main window opens and shows the plugin's full view
import type { BaseWindow, WebContentsView } from 'electron';
import type { HostUiServer } from './hostui/server';
import type { HostLayer } from './hostlayer';
import type { MainWindow, OsScreen } from './mainwindow';
import type { PinLayer } from './pinlayer';
import type { PluginHost } from './plugins';
import { clientRect } from './mainwindow';
import type { Rect, WindowId } from '../shared/hostui';
import { hostPageUrl } from './hostscheme';
import { coded } from './errors';
import { HostFrame } from './hostframe';
import type { WindowStateStore } from './windowstate';

export const POPOUT_MIN = { width: 360, height: 240 } as const;
const DEFAULT_SIZE = { width: 640, height: 480 } as const;
const TITLE_BAR = 36; // the title bar (34) and the window's top border (2): where the slot starts before the page has reported it

export type PopoutDeps = {
  server: HostUiServer;
  /** The opaque window colour of the effective theme: read at creation and on `recolor()`. */
  background: () => string;
  host: Pick<PluginHost, 'placeView' | 'placedWindow' | 'hideView' | 'parkWindow' | 'registry'>;
  state: WindowStateStore;
  screen: OsScreen;
  main: Pick<MainWindow, 'window' | 'placeable' | 'open' | 'contentRect' | 'controllers'>;
  layer: Pick<HostLayer, 'reset'>;
  /** Forgets the window's reported slot (it closed, or its page reloaded). */
  forgetSlot: (win: WindowId) => void;
  /** Starts a plugin whose window is shown (a failed start is reported by the callee). */
  wake: (id: string) => Promise<void>;
  /** The app is quitting: windows that close now stay "open" in windows.json, so they reopen at the next start. */
  quitting?: () => boolean;
  /** A pop-out was pinned or focused: it may sit above the toasts now, which raise again. */
  onTop?: () => void;
  /** A pop-out opened, closed, moved, resized, pinned, minimised, restored, focused or blurred (the prompt queue and its shields follow). */
  onVisibility?: () => void;
  /** The pin layer (KWin): pinned pop-outs stay above an active fullscreen client. Without it a pin is the plain always-on-top. */
  pinLayer?: PinLayer;
};

/** One open pop-out: its plugin and its window shell. */
type Entry = { id: string; frame: HostFrame };

export const popoutWindowId = (pluginId: string): WindowId => `popout:${pluginId}`;

export class PopoutManager {
  private readonly map = new Map<string, Entry>();
  private readonly fns: (() => void)[] = [];

  constructor(private readonly d: PopoutDeps) {}

  /** `fn` runs whenever a pop-out opens or goes away. */
  onChange(fn: () => void): void { this.fns.push(fn); }
  private changed(): void { for (const fn of [...this.fns]) { try { fn(); } catch { /* a listener must not stop the others */ } } }

  isOpen(pluginId: string): boolean { return this.map.get(pluginId)?.frame.isOpen() === true; }

  /** The pop-out's window for a host window id (`popout:<plugin id>`); undefined for others and for a closing pop-out. */
  windowOf(id: WindowId): BaseWindow | undefined {
    if (!id.startsWith('popout:')) return undefined;
    return this.map.get(id.slice('popout:'.length))?.frame.window();
  }

  /** The theme changed: every open pop-out and its page take the new colour. */
  recolor(): void { for (const e of this.map.values()) e.frame.recolor(); }

  /** The open pop-out window of a plugin. */
  window(pluginId: string): BaseWindow | undefined { return this.map.get(pluginId)?.frame.window(); }

  /** The host page of the plugin's pop-out (tests drive it). */
  hostView(pluginId: string): WebContentsView | undefined { return this.map.get(pluginId)?.frame.hostView(); }

  /** Opens the plugin's pop-out, or brings the open one to the front. Resolves when its page has loaded (or the load was aborted). */
  async open(pluginId: string, opts: { quiet?: boolean } = {}): Promise<void> {
    const have = this.map.get(pluginId);
    if (have?.frame.isOpen()) {
      if (have.frame.isLoaded()) have.frame.focus();
      return have.frame.ready();
    }
    const m = this.d.host.registry.manifestOf(pluginId);
    if (!m) throw coded('not_found', 'plugin');
    return this.create(pluginId, m.name, opts.quiet === true).ready();
  }

  /** "Back to main window": the pop-out closes, the main window opens and shows the plugin's full view. */
  back(pluginId: string): void { this.map.get(pluginId)?.frame.back(); }

  /** Close: the view returns to the main window (hidden), the main window keeps its current view. */
  close(pluginId: string, opts: { keepOpen?: boolean } = {}): void { this.map.get(pluginId)?.frame.close(opts); }

  /** Whether the pop-out is pinned as the user set it (also while a prompt shield has dropped the real always-on-top). */
  pinned(pluginId: string): boolean { return this.map.get(pluginId)?.frame.pinned() === true; }

  /** A cynod restart: every open pop-out's layer is made to match its pin again (a call that failed while the sidecar was down). */
  resyncLayer(): void { for (const e of this.map.values()) e.frame.resyncLayer(); }

  /** The pop-out's on-screen bounds; undefined when it is minimised, hidden or gone. */
  boundsOf(pluginId: string): Rect | undefined { return this.map.get(pluginId)?.frame.boundsOf(); }

  /**
   * A permission-prompt shield covers the window (`on`) or goes away. While it covers, the window's always-on-top is dropped so the prompt's
   * window can come to the front; the user's pin is kept and restored afterwards.
   */
  setShieldPin(pluginId: string, on: boolean): void { this.map.get(pluginId)?.frame.setShieldPin(on); }

  /**
   * The pop-outs that were open when the app quit reopen (without taking the keyboard focus), and their plugins start. A plugin
   * that is gone loses its flag; one that is switched off keeps it.
   */
  async restoreAtStart(): Promise<void> {
    const reg = this.d.host.registry;
    await Promise.all(this.d.state.openPopouts().map(async id => {
      const st = reg.state(id);
      if (st === undefined) { const s = this.d.state.popout(id); if (s) this.d.state.setPopout(id, { ...s, open: false }); return; }
      if (st === 'disabled') return;
      await this.open(id, { quiet: true }).catch(() => {});
      await this.d.wake(id); // a failed start shows in the pop-out as the crash panel
    }));
  }

  /** The plugin ids whose pop-outs are open (and not closing). */
  openIds(): string[] { return [...this.map.values()].filter(e => e.frame.isOpen()).map(e => e.id); }

  /** The pop-out's title bar request state (a permission prompt shows in it); undefined clears it. */
  setRequest(pluginId: string, text: string | undefined): void { this.map.get(pluginId)?.frame.setRequest(text); }

  private create(id: string, name: string, quiet: boolean): HostFrame {
    const { server, host, main } = this.d;
    const winId = popoutWindowId(id);
    const frame: HostFrame = new HostFrame({
      server, background: this.d.background, state: this.d.state, screen: this.d.screen, main, layer: this.d.layer, forgetSlot: this.d.forgetSlot,
      quitting: this.d.quitting, onTop: this.d.onTop, onVisibility: this.d.onVisibility, pinLayer: this.d.pinLayer,
      stateKey: id, title: `EVE-Cyno - ${name}`, url: `${hostPageUrl('popout.html')}?id=${encodeURIComponent(id)}`, label: 'popout', loadAborted: 'POPOUT_LOAD_ABORTED',
      // The view is claimed for this window now: until the page reports its slot, the main page cannot take it back.
      onWindow: win => {
        const c = clientRect(win);
        host.placeView(id, { win, bounds: { x: 0, y: TITLE_BAR, width: c.width, height: Math.max(0, c.height - TITLE_BAR) } });
      },
      onReset: win => host.parkWindow(win),
      // The view leaves before the window goes. Back: parked (the main page places it when it shows the plugin). Close: in the main window,
      // hidden, so the main window's current view stays what it was; without a main window it is parked.
      onRelease: backing => {
        if (this.map.get(id)?.frame === frame) this.map.delete(id);
        const mw = main.placeable();
        if (backing || !mw) host.placeView(id, null);
        else {
          host.hideView(id, 'manual'); // hidden first: the view never shows in the main window on its way back
          host.placeView(id, { win: mw, bounds: main.contentRect() });
        }
      },
      onBack: () => server.emit('view.show', { pluginId: id }, 'main'),
      // plugin API 1.22.0 `window.onClosed`: the window is gone for the user (closed by the user, or its page gave up after it was shown); the view went back hidden
      onGone: () => this.d.host.registry.windowClosed(id),
    });
    frame.onClosed(() => this.changed());
    this.map.set(id, { id, frame }); // before the window exists: `openIds()` (the prompt queue) runs from `onVisibility` inside `create`
    try { frame.create({ id: winId, min: POPOUT_MIN, defaultSize: DEFAULT_SIZE, maximisable: false, quiet }); } catch (err) { this.map.delete(id); throw err; }
    this.changed();
    return frame;
  }
}
