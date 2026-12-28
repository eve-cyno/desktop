// Toast windows: each toast is its own small frameless host window (toast.html), so it shows above the game and the other
// windows without taking the keyboard focus. At most 3 stack at the chosen corner of the chosen work area (toastanchor.ts: the display the
// active EVE client is on, the main window's, or a chosen monitor); each lasts 6 s, and the pointer over it pauses
// the timer. Open, Mute and Dismiss are host actions. Windows sit at 'screen-saver', the level pinned pop-outs use, so a pop-out never covers a toast.
// Nothing here logs notification text, plugin ids or names.
import { BaseWindow, WebContentsView } from 'electron';
import * as path from 'node:path';
import type { HostUiServer } from './hostui/server';
import { clientRect, type OsScreen } from './mainwindow';
import type { NotificationItem, Rect } from '../shared/hostui';
import { hostPageUrl } from './hostscheme';
import { coded } from './errors';
import { STACK, activeClientRect, stackRects, toastArea, toastColumn, type ScreenDisplay, type ToastPos } from './toastanchor';
import type { WindowSnapshot } from './windows';
import type { PxRect } from './windowsview';
import type { DisplayInfo } from '@eve-cyno/plugin-api';

export const TOAST_WIDTH = STACK.width;
export const TOAST_MS = 6000;
export const MAX_TOASTS = 3;
const MIN_HEIGHT = 60, MAX_HEIGHT = 420, FIRST_HEIGHT = 160;
const REVEAL_FALLBACK_MS = 2000;
export const LEAVE_MS = 150; // the toast's 120 ms leave fade (--dur-1) plus a margin; 0 at Off
const MIN_REMAINING_MS = 1500; // after the pointer leaves, a toast stays at least this long
export const SNAPSHOT_LIMIT_MS = 300;

export type ToastDeps = {
  server: HostUiServer;
  /** The opaque window colour of the effective theme: read at creation and on `recolor()`. */
  background: () => string;
  screen: OsScreen & { toDip(r: PxRect, displays?: DisplayInfo[]): Rect };
  /** The main window's bounds, its last ones while it is hidden; null: it never had any (the primary display then). Only its display counts. */
  anchor: () => Rect | null;
  /** The displays with their labels; default: the screen's. A test run stands in its own. */
  displays?: () => ScreenDisplay[];
  /** Where toasts show (the OS setting); default: the game's display, bottom right. */
  pos?: () => ToastPos;
  /** The bounds of the EVE-Cyno pop-out that has the focus; it counts like an active EVE client for the toast display. */
  focusedHost?: () => Rect | null;
  /** The bounds of the window that shows a permission prompt now (null: none). Toasts never sit over it: they move to a work-area corner that is clear of it. */
  avoid?: () => Rect | null;
  /**
   * The window snapshot of cynod (null: not available). Asked once for each new toast, with a 300 ms limit; a failure or timeout means the
   * main-window rule. Its titles and names are never logged.
   */
  snapshot?: () => Promise<WindowSnapshot | null>;
  /** The notification a toast page asks for. */
  get: (id: string) => NotificationItem | undefined;
  /** Reports something unexpected by code only (no text, no ids). */
  log?: (s: string) => void;
  /** Timers (tests shorten the six seconds). */
  durationMs?: number;
  /** The motion level now (default: off, nothing waits). Full and Reduced fade a toast out for `LEAVE_MS` before its window closes. */
  motion?: () => 'full' | 'reduced' | 'off';
};

type Entry = {
  id: string; win: BaseWindow; view: WebContentsView; height: number; shown: boolean; closing: boolean;
  timer: NodeJS.Timeout | undefined; remaining: number; startedAt: number; hovered: boolean;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const idOf = (p: unknown): string => {
  const id = isObj(p) ? p.id : undefined;
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) throw coded('bad_params', 'id');
  return id;
};

export class ToastWindows {
  private readonly entries: Entry[] = []; // oldest first; the newest sits at the corner
  private readonly duration: number;
  /** The active EVE client's rectangle (DIP) when the newest toast was placed; null: use the main window. Cleared when the stack is empty. */
  private client: Rect | null = null;
  private snapshot: ToastDeps['snapshot'];
  private chain: Promise<void> = Promise.resolve();
  private gen = 0;

  constructor(private readonly d: ToastDeps) {
    this.duration = d.durationMs ?? TOAST_MS;
    this.snapshot = d.snapshot;
    // A toast page may act on its own toast only: the sender must be the page of the toast the id names.
    const need = (id: string, from: string, wcId: number): Entry => {
      if (from !== 'toast') throw coded('not_permitted', 'toast pages only');
      const e = this.entries.find(x => x.id === id && !x.closing);
      if (!e) throw coded('not_found', 'toast');
      if (e.view.webContents.id !== wcId) throw coded('not_permitted', 'not this toast');
      return e;
    };
    d.server.register('toast.item', (p, from, wc) => {
      const id = idOf(p);
      need(id, from, wc);
      const n = d.get(id);
      if (!n) throw coded('not_found', 'notification');
      return n;
    });
    d.server.register('toast.size', (p, from, wc) => {
      const e = need(idOf(p), from, wc);
      const h = isObj(p) ? p.height : undefined;
      if (typeof h !== 'number' || !Number.isFinite(h)) throw coded('bad_params', 'height');
      e.height = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(h)));
      if (!e.shown) this.reveal(e); else this.layout();
    });
    d.server.register('toast.hover', (p, from, wc) => {
      const e = need(idOf(p), from, wc);
      const on = isObj(p) ? p.on : undefined;
      if (typeof on !== 'boolean') throw coded('bad_params', 'on');
      this.hover(e, on);
    });
    d.server.register('toast.dismiss', (p, from, wc) => { this.close(need(idOf(p), from, wc)); });
  }

  /** Replaces the window snapshot source (tests stand in for cynod; undefined: the main-window rule only). */
  setSnapshot(f: ToastDeps['snapshot']): void { this.snapshot = f; }

  /** The open toasts, oldest first (tests drive and inspect them). */
  open(): { id: string; win: BaseWindow; view: WebContentsView; shown: boolean }[] {
    return this.entries.filter(e => !e.closing && !e.win.isDestroyed()).map(e => ({ id: e.id, win: e.win, view: e.view, shown: e.shown }));
  }

  show(n: NotificationItem): void {
    // Duplicate detection counts closing entries too: the same notification id arriving within LEAVE_MS (150 ms) of its toast's close is dropped.
    if (this.entries.some(e => e.id === n.id)) return;
    if (!this.snapshot) { this.place(n); return; }
    // The snapshots are asked in parallel but applied in post order, so a slow answer cannot invert the creation order; closeAll() drops
    // the placements still waiting.
    const gen = this.gen, prev = this.chain;
    this.chain = (async () => {
      const c = await this.askClient();
      await prev;
      if (gen !== this.gen) return;
      this.client = c;
      this.place(n);
    })().catch(e => console.warn('TOAST_PLACE_FAILED', String((e as { code?: unknown } | null)?.code ?? 'error'))); // the code only: a toast must never stop the chain
  }

  private place(n: NotificationItem): void {
    if (this.entries.some(e => e.id === n.id)) return; // closing entries count here too (see show)
    while (this.entries.filter(e => !e.closing).length >= MAX_TOASTS) {
      const oldest = this.entries.find(e => !e.closing);
      if (!oldest) break;
      this.close(oldest);
    }
    this.create(n.id);
  }

  /** The active client's rectangle in DIP, or null on no snapshot, a failure or the time limit (the sidecar may be down). */
  private async askClient(): Promise<Rect | null> {
    try {
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<null>(r => { timer = setTimeout(() => r(null), SNAPSHOT_LIMIT_MS); });
      const snap = await Promise.race([this.snapshot!().catch(() => null), limit]).finally(() => clearTimeout(timer));
      const ds = this.displays();
      return activeClientRect(snap, r => this.d.screen.toDip(r, ds));
    } catch { return null; }
  }

  /** Raises every shown toast again: a pop-out or an overlay that was shown or raised after them sits at the same level. */
  raise(): void {
    for (const e of this.entries) if (e.shown && !e.closing && !e.win.isDestroyed()) e.win.moveTop();
  }

  /** Places the stack again (the prompt window moved, or a prompt appeared or went). */
  relayout(): void { this.layout(); }

  /** The theme changed: every open toast and its page take the new colour. */
  recolor(): void {
    const c = this.d.background();
    for (const e of this.entries) {
      if (e.closing || e.win.isDestroyed()) continue;
      e.win.setBackgroundColor(c);
      e.view.setBackgroundColor(c);
    }
  }

  /** Closes every toast (the app quits, or a test cleans up). */
  closeAll(): void { this.gen++; for (const e of [...this.entries]) this.close(e, true); }

  private create(id: string): void {
    const win = new BaseWindow({
      width: TOAST_WIDTH, height: FIRST_HEIGHT, show: false, frame: false, focusable: false, skipTaskbar: true, resizable: false,
      minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false, alwaysOnTop: true, backgroundColor: this.d.background(), title: 'EVE-Cyno notification',
    });
    const view = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'preload-host.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    view.setBackgroundColor(this.d.background());
    win.contentView.addChildView(view);
    const wc = view.webContents;
    const e: Entry = { id, win, view, height: FIRST_HEIGHT, shown: false, closing: false, timer: undefined, remaining: this.duration, startedAt: 0, hovered: false };
    this.entries.push(e);
    // Fit on the content view's 'bounds-changed', reading its own bounds: inside 'resize' on X11 getContentBounds() lags, and a toast
    // page left at its first 160 DIP is clipped at the top with an unpainted band below it.
    const fit = () => { if (!win.isDestroyed()) { const b = clientRect(win); view.setBounds({ x: 0, y: 0, width: b.width, height: b.height }); } };
    fit();
    win.contentView.on('bounds-changed', fit);
    wc.setVisualZoomLevelLimits(1, 1).catch(() => {});
    wc.on('will-navigate', ev => ev.preventDefault());
    wc.on('will-redirect', ev => ev.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    // A toast page that dies would stay a blank always-on-top window for the rest of its timer: drop it.
    wc.on('render-process-gone', () => { this.d.log?.('TOAST_PAGE_GONE'); this.close(e, true); });
    this.d.server.attach({ id: wc.id, send: (ch, ...a) => wc.send(ch, ...a), isDestroyed: () => wc.isDestroyed() }, 'toast');
    wc.once('destroyed', () => this.d.server.detach(wc.id));
    win.on('closed', () => {
      if (e.timer) clearTimeout(e.timer);
      this.d.server.detach(wc.id);
      const i = this.entries.indexOf(e);
      if (i >= 0) this.entries.splice(i, 1);
      if (this.entries.length === 0) this.client = null;
      if (!wc.isDestroyed()) wc.close();
      this.layout();
    });
    // A page that never reports its size is shown anyway; one that fails to load is dropped.
    const fallback = setTimeout(() => { if (!e.shown && !e.closing) this.reveal(e); }, REVEAL_FALLBACK_MS);
    fallback.unref();
    void wc.loadURL(`${hostPageUrl('toast.html')}?id=${encodeURIComponent(id)}${this.pos().corner.startsWith('t') ? '&edge=top' : ''}`).catch(() => {
      if (!e.closing) this.d.log?.('TOAST_LOAD_FAILED'); // a toast closed while it loaded is no failure
      this.close(e, true);
    });
  }

  private reveal(e: Entry): void {
    if (e.shown || e.closing || e.win.isDestroyed()) return;
    e.shown = true;
    this.layout();
    // Above the game and above every pinned pop-out ('screen-saver'), without taking the focus.
    e.win.setAlwaysOnTop(true, 'screen-saver');
    e.win.showInactive();
    e.win.moveTop();
    if (!e.win.isAlwaysOnTop()) this.d.log?.('TOAST_NOT_ON_TOP'); // the platform refused the level: a manual check covers the real behaviour
    this.arm(e, this.duration);
  }

  private arm(e: Entry, ms: number): void {
    if (e.timer) clearTimeout(e.timer);
    e.remaining = ms;
    e.startedAt = Date.now();
    e.timer = setTimeout(() => this.close(e), ms);
  }

  private hover(e: Entry, on: boolean): void {
    if (e.hovered === on || !e.shown) return;
    e.hovered = on;
    if (on) {
      if (e.timer) { clearTimeout(e.timer); e.timer = undefined; }
      e.remaining = Math.max(MIN_REMAINING_MS, e.remaining - (Date.now() - e.startedAt));
    } else {
      this.arm(e, e.remaining);
    }
  }

  /**
   * Closes a toast. It stops counting at once (the others take their places now); a shown toast at Full or Reduced first plays its leave fade
   * (`toast.leave`, then `LEAVE_MS`), at Off or when `now` is set (quit, a dead or unloaded page) the window closes at once.
   */
  private close(e: Entry, now = false): void {
    if (e.closing) { if (now && !e.win.isDestroyed()) e.win.close(); return; } // a toast in its fade closes now on quit
    e.closing = true;
    if (e.timer) { clearTimeout(e.timer); e.timer = undefined; }
    const fade = !now && e.shown && !e.win.isDestroyed() && !e.view.webContents.isDestroyed() && (this.d.motion?.() ?? 'off') !== 'off';
    if (fade) {
      this.d.server.emit('toast.leave', { id: e.id }, 'toast');
      this.layout();
      setTimeout(() => { if (!e.win.isDestroyed()) e.win.close(); else { const i = this.entries.indexOf(e); if (i >= 0) this.entries.splice(i, 1); } }, LEAVE_MS).unref();
      return;
    }
    if (!e.win.isDestroyed()) e.win.close();
    else { const i = this.entries.indexOf(e); if (i >= 0) this.entries.splice(i, 1); }
    this.layout();
  }

  /** The stack at the chosen corner of the chosen area, the newest toast at the corner and older ones stacked away from it. */
  private layout(): void {
    const { area } = this.area();
    const live = [...this.entries].reverse().filter(e => !e.closing && !e.win.isDestroyed() && e.shown); // newest first
    const rects = stackRects(area, this.pos().corner, live.map(e => e.height));
    live.forEach((e, i) => e.win.setBounds(rects[i]));
  }

  private displays(): ScreenDisplay[] { return this.d.displays?.() ?? this.d.screen.displays(); }

  private pos(): ToastPos { return this.d.pos?.() ?? { screen: 'game', corner: 'br', monitor: null }; }

  /** The work area the stack uses now, and whether the chosen monitor is gone (the active client is the one when the newest toast was placed). */
  area(): { area: Rect; missing: boolean } {
    return toastArea({
      displays: this.displays(), main: this.d.anchor(), client: this.client, host: this.d.focusedHost?.() ?? null, avoid: this.d.avoid?.() ?? null,
      column: this.column(), pos: this.pos(),
    });
  }

  /** The column a shown prompt must stay clear of: the open toasts' stack, at least three first-size ones. */
  column(): { width: number; height: number } {
    return toastColumn(this.entries.filter(e => !e.closing && !e.win.isDestroyed()).map(e => e.height), MAX_TOASTS, FIRST_HEIGHT);
  }

  /** Resolves once the toasts asked for so far are placed (a sample toast waits for the window snapshot first). */
  settled(): Promise<void> { return this.chain; }
}
