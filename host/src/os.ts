// The host's OS-facing services, one per host: gesture credits (focus, main page, window moves), OS settings, the window service, overlays, thumbnail slots and hotkeys. Pure (no Electron): the screen and the sidecar come in as dependencies.
import * as path from 'node:path';
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import { GestureCredits, GestureGrants } from './gesture';
import { OsSettings } from './ossettings';
import { WindowService } from './oswindows';
import type { NativeWindows, WindowSession } from './oswindows';
import { loadHostKey } from './windowsview';
import type { PxRect } from './windowsview';
import type { VaultCache } from './vaultcache';
import { OverlayManager } from './overlays';
import type { OverlayDeps } from './overlays';
import { coded } from './errors';
import { onFlushAll } from './storage';
import { HotkeyService } from './hotkeys';
import type { HotkeyBackend } from './hotkeys';
import { ThumbnailManager } from './thumbmanager';
import type { SurfaceFactory } from './thumbmanager';

export type { Emit } from './oswindows';

export type OsDeps = {
  cynod: { call<T>(method: string, params?: unknown): Promise<T>; on(event: string, fn: (data: unknown) => void): unknown };
  screen: { displays(): DisplayInfo[]; toDip(r: PxRect, displays?: DisplayInfo[]): Rect; fromDip(r: Rect, displays?: DisplayInfo[]): PxRect; onChange(f: () => void): void };
  /** The Linux session (main.ts reads it once: `windowSession(process.env)`); default: this process's environment. */
  session?: WindowSession;
  /** Test seam of windows.setBounds: what a Wayland session does (default WAYLAND_XWAYLAND_MOVE); the product never sets it. */
  waylandMoves?: boolean;
  /** The wait of the setBounds read-back (default: a timer). */
  sleep?: (ms: number) => Promise<void>;
  userData: string;
  platform: NodeJS.Platform;
  now?: () => number;
  /** The vault cache shared with `logs` (default: none, then no window carries a `characterId`). */
  vault?: VaultCache;
  /** Windows only: the Win32 calls (default: none; a Windows focus then fails with `unavailable`). */
  native?: () => NativeWindows;
  /** Told of every character key handed to a plugin (windows.list / windows.onChanged). */
  onKey?: (pluginId: string, key: string) => void;
  /**
   * The host side of overlay windows: the Electron window and page, the manifest and storage lookups, the events to the main page.
   * The displays come from `screen`. Default: none, then `overlays.create` fails with `unavailable`.
   */
  overlay?: Omit<OverlayDeps, 'displays' | 'now'>;
  /** The host side of a thumbnail slot's view (default: none, then `thumbnails.attach` fails with `unavailable`). */
  thumbs?: SurfaceFactory;
  /** The system side of hotkeys (default: none; every chord is then `os_refused`). */
  hotkeys?: HotkeyBackend;
  /** The gesture grants (API 1.23.0) when the caller made them first (the service broker needs them before these services exist); default: a new store on `now`. */
  grants?: GestureGrants;
};

// No backend: no grab succeeds and the sidecar is unreachable, so each chord is refused.
const noHotkeyBackend: HotkeyBackend = {
  x11Register: () => false, x11Unregister: () => undefined,
  keyDown: () => Promise.reject(coded('unavailable', 'hotkeys are not available')),
  portalBind: () => Promise.reject(coded('unavailable', 'hotkeys are not available')),
  portalUnbind: () => Promise.resolve(), // nothing was bound
  keypadGrabs: () => Promise.reject(coded('unavailable', 'hotkeys are not available')),
  onKeypad: () => undefined,
  onPortal: () => undefined, onSidecarStarted: () => undefined,
  win32Register: () => ({ ok: false }), win32Unregister: () => undefined, onWin32: () => undefined,
};

const noOverlayHost: Omit<OverlayDeps, 'displays' | 'now'> = {
  factory: () => { throw coded('unavailable', 'overlays are not available'); },
  openPage: () => { throw coded('unavailable', 'overlays are not available'); },
  entryExists: () => false, storage: () => { throw coded('unavailable', 'overlays are not available'); },
  manifest: () => undefined, emitMain: () => undefined,
};

export class OsServices {
  readonly credits: GestureCredits;
  /**
   * Credits earned in a plugin's main page only (its own input events; never a thumbnail click, a hotkey press or an overlay page). The
   * `files` dialogs spend these (files.ts); a main-page press earns one here and one in `credits`.
   */
  readonly mainCredits: GestureCredits;
  /**
   * Gesture grants (API 1.23.0): a built-in consumer's act, handed to a built-in provider with one service call and spent on Claude Code turns. Ended
   * here when either plugin's main page goes (`resetPlugin`).
   */
  readonly grants: GestureGrants;
  /**
   * Credits `windows.setBounds` spends (API 1.29.0): earned only by a press in a plugin's main page (`pagePress`) or a delivered press of one of its
   * hotkeys (HotkeyService); never by a thumbnail press or a press in an overlay page. Same 1 s and 4-credit rules as the other stores.
   */
  readonly moveCredits: GestureCredits;
  readonly settings: OsSettings;
  readonly windows: WindowService;
  readonly overlays: OverlayManager;
  readonly thumbnails: ThumbnailManager;
  readonly hotkeys: HotkeyService;
  /** `characterKey`'s secret (the Settings page labels saved thumbnail spots with it). */
  readonly hostKey: Buffer;
  private savedFns: ((pluginId: string) => void)[] = [];

  constructor(deps: OsDeps) {
    this.credits = new GestureCredits(deps.now);
    this.mainCredits = new GestureCredits(deps.now);
    this.moveCredits = new GestureCredits(deps.now);
    this.grants = deps.grants ?? new GestureGrants({ now: deps.now });
    this.settings = new OsSettings(path.join(deps.userData, 'os-settings.json'));
    this.settings.load();
    onFlushAll(() => this.settings.flush()); // the quit: a locked file is read once more and what waits is written
    this.hostKey = loadHostKey(path.join(deps.userData, 'os-key'));
    this.windows = new WindowService({
      cynod: deps.cynod, screen: deps.screen, settings: () => this.settings.get(), hostKey: this.hostKey,
      platform: deps.platform, vault: deps.vault, native: deps.native, onKey: deps.onKey,
      ...(deps.session ? { session: deps.session } : {}), ...(deps.waylandMoves !== undefined ? { waylandMoves: deps.waylandMoves } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}),
    });
    this.settings.onChange(() => this.windows.settingsChanged()); // the sidecar gets the new window classes
    // An overlay's slots close before the overlay does (OverlayManager calls the hook before it closes the page and the window).
    const host = deps.overlay ?? noOverlayHost;
    this.overlays = new OverlayManager({
      ...host, displays: () => deps.screen.displays(), now: deps.now,
      slots: { holds: id => this.thumbnails.holdsSlots(id), fits: (id, b) => this.thumbnails.fitsOverlay(id, b), wouldMagnify: (id, b) => this.thumbnails.wouldMagnify(id, b) },
      onResized: (id, b) => { try { this.thumbnails.overlayResized(id, b); } finally { host.onResized?.(id, b); } },
      onSaved: p => { for (const f of [...this.savedFns]) { try { f(p); } catch { /* a listener never blocks the others */ } } },
      onClosed: id => { try { this.thumbnails.overlayClosed(id); } finally { host.onClosed?.(id); } },
      onVisibility: (id, visible) => { try { this.thumbnails.overlayVisibility(id, visible); } finally { host.onVisibility?.(id, visible); } },
    });
    this.thumbnails = new ThumbnailManager({
      factory: deps.thumbs ?? (() => { throw coded('unavailable', 'thumbnails are not available'); }),
      overlays: this.overlays, windows: this.windows, credits: this.credits, displays: () => deps.screen.displays(), now: deps.now,
    });
    this.hotkeys = new HotkeyService({
      platform: deps.platform, backend: deps.hotkeys ?? noHotkeyBackend, settings: () => this.settings.get(), credits: this.credits, moveCredits: this.moveCredits, now: deps.now,
      begin: id => this.begin(id),
    });
    this.settings.onChange(() => this.hotkeys.settingsChanged()); // chords move to the path the new setting names
    deps.screen.onChange(() => this.overlays.displaysChanged());
    onFlushAll(() => this.overlays.flushAll()); // a move within 500 ms of quitting is kept
  }

  /**
   * A user gesture in one of the plugin's own pages (plugins.ts, the page's input-event): one gesture credit. A press in the main page also earns one
   * in the main pages' store (the `files` dialogs spend it, files.ts) and one move credit (`windows.setBounds`); a press in an overlay page earns neither.
   */
  pagePress(pluginId: string, main: boolean): void {
    this.credits.grant(pluginId);
    if (!main) return;
    this.mainCredits.grant(pluginId);
    this.moveCredits.grant(pluginId);
  }

  /** A plugin's saved overlay spots changed (written or forgotten). */
  onOverlaysSaved(fn: (pluginId: string) => void): void { this.savedFns.push(fn); }

  private epochs = new Map<string, number>();
  private seq = 0; // one counter for every key: a key that is deleted and made again never repeats a value

  /**
   * For a method that awaits before it registers something (a subscription, an overlay, a hotkey): call `begin` first and check
   * `stale()` after the await. A page reload, crash or stop (`resetPlugin`) makes it stale, so nothing is installed for a dead page.
   * `pageId` also covers one page going away (`pageGone`).
   */
  begin(pluginId: string, pageId?: string): { stale(): boolean } {
    const at = [this.epochs.get(pluginId) ?? 0, pageId === undefined ? 0 : this.epochs.get(pageId) ?? 0];
    return { stale: () => at[0] !== (this.epochs.get(pluginId) ?? 0) || (pageId !== undefined && at[1] !== (this.epochs.get(pageId) ?? 0)) };
  }
  private bump(key: string): void { this.epochs.set(key, ++this.seq); }

  /** Whether the plugin holds something that makes it not idle (a windows subscription, unless `ignoreWindows`, an overlay, a slot, a hotkey). Log subscriptions and calls in flight are checked by PluginHost.isHeld. */
  holds(pluginId: string, ignoreWindows = false): boolean { return (!ignoreWindows && this.windows.holds(pluginId)) || this.overlays.count(pluginId) > 0 || this.thumbnails.count(pluginId) > 0 || this.hotkeys.count(pluginId) > 0; }

  /**
   * The plugin's own window closed: the presses it earned in the last second (all three stores) go. Alt+F4 is a rawKeyDown on that page, so without
   * this the page, hidden in the main window, could spend the closing press within 1 s (Fit's Ask, an `askStart` that mints a grant; a window move).
   */
  forgetPresses(pluginId: string): void {
    this.credits.forget(pluginId);
    this.mainCredits.forget(pluginId);
    this.moveCredits.forget(pluginId);
  }

  /** The plugin's main page is gone (reload, crash, stop): everything it held is released, with no events. */
  resetPlugin(pluginId: string): void {
    this.bump(pluginId);
    this.windows.forgetPlugin(pluginId);
    this.credits.forget(pluginId);
    this.mainCredits.forget(pluginId);
    this.moveCredits.forget(pluginId);
    this.grants.forgetPlugin(pluginId); // the grants it gave (as consumer) and holds (as provider) end: a reloaded page starts with none
    this.hotkeys.forgetPlugin(pluginId); // the chords are free again
    this.thumbnails.forgetPlugin(pluginId); // slots first, then the windows they sit in
    this.overlays.closeAll(pluginId); // every overlay of the page, with no events
    for (const fn of this.resetFns) fn(pluginId);
  }
  private resetFns: ((pluginId: string) => void)[] = [];
  /** Called on every `resetPlugin`, after the page's holdings are released (an ESI write confirmation of that page answers cancel). */
  onReset(fn: (pluginId: string) => void): void { this.resetFns.push(fn); }

  /** One page of a plugin is gone (an overlay page); the main page goes through `resetPlugin`. */
  pageGone(pageId: string): void { this.bump(pageId); this.windows.unsubscribe(pageId); this.thumbnails.pageGone(pageId); }

  /**
   * An overlay page is gone for good (its overlay closed): like `pageGone`, then its epoch entry is dropped so the map stays as small as
   * the set of live pages. A `begin` taken for that page saw a positive epoch (its page had loaded), never the default 0, so it is stale.
   */
  pageClosed(pageId: string): void { this.pageGone(pageId); this.epochs.delete(pageId); }

  /** How many page epochs are tracked (test hook for the bound). */
  trackedPages(): number { return this.epochs.size; }
}
