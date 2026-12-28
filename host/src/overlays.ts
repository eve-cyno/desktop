// Plugin-owned overlay windows: small transparent windows, always on top and never focused, each showing one page of the plugin's
// own. Pure (no Electron): the window, the page and the clock come in as dependencies, so the rules are tested with fakes.
//
// Lifetime: overlays belong to the plugin's main page. `closeAll` (a reload, crash or stop of that page) closes every one of them with
// no event. Positions are remembered per plugin-chosen key in the plugin's storage (`__overlays`), at most once per 500 ms per plugin.
import type { DisplayInfo, OverlayInfo, Rect } from '@eve-cyno/plugin-api';
import { coded } from './errors';
import type { PageRef } from './hostapi/registry';
import type { ManifestV1 } from './manifest';
import { MAX_BATCH, MAX_OVERLAYS, MAX_SAVED_KEYS, OVERLAY_MAX_SIDE, OVERLAY_MIN, checkBounds, cleanRect, insideDisplay, moveInside, relocate, restoreBounds } from './overlaygeom';
import type { PluginStorage } from './storage';

export const OVERLAY_KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/;
export const SAVE_MS = 500;
const STORE_KEY = '__overlays';

/** The window of an overlay as the manager sees it (an Electron BaseWindow in the host, a fake in the tests). */
export interface OverlayWindowLike {
  setBounds(r: Rect): void;
  getBounds(): Rect;
  /** Shows the window without activating it. The manager never calls anything that focuses. */
  showInactive(): void;
  hide(): void;
  moveTop(): void;
  setIgnoreMouseEvents(b: boolean): void;
  close(): void;
  /** `getNativeWindowHandle()` (DWM on Windows needs the HWND). */
  handle(): Buffer;
  /** The X11 window id on Linux (4 bytes of the handle; logs only), 0 elsewhere. */
  nativeId(): number;
  /** The scale of the display the window is on. */
  scaleFactor(): number;
  /** Adds a child view on top of the page. */
  addView(v: unknown): void;
  /** Called once when the window has closed (by the manager or by the system). */
  onClosed(f: () => void): void;
}
export type OverlayFactory = (o: { bounds: Rect; title: string; parent?: OverlayWindowLike }) => OverlayWindowLike;
/** Opens the plugin's page `entry` in the window. `close()` ends the page. */
export type PageOpener = (pluginId: string, win: OverlayWindowLike, entry: string, page: PageRef) => { close(): void };

export type OverlayDeps = {
  factory: OverlayFactory;
  openPage: PageOpener;
  /** Whether the entry file can be served (the host's own checked open). */
  entryExists: (pluginId: string, entry: string) => boolean;
  displays: () => DisplayInfo[];
  storage: (pluginId: string) => PluginStorage;
  /** The store of the saved spots, which exists for any registered plugin whether or not it runs (Settings lists and resets them). Default: `storage`. */
  savedStorage?: (pluginId: string) => PluginStorage;
  manifest: (pluginId: string) => ManifestV1 | undefined;
  /** An event to the plugin's main page. */
  emitMain: (pluginId: string, event: string, data: unknown) => void;
  /** An overlay was shown or raised: it sits at the top of its level, so host toasts must be raised again. */
  onTop?: () => void;
  /** An overlay has closed (its thumbnails go first). */
  onClosed?: (overlayId: number) => void;
  /** An overlay was shown or hidden (the effective state: the plugin's wish and the host's hide-all). */
  onVisibility?: (overlayId: number, visible: boolean) => void;
  /**
   * The thumbnail slots an overlay holds (FC rule: a slot is never cropped, so the rules live with the slots). `holds`: the overlay has a
   * slot; `fits`: every slot lies fully inside an overlay with these bounds.
   */
  slots?: { holds(overlayId: number): boolean; fits(overlayId: number, bounds: Rect): boolean; wouldMagnify(overlayId: number, bounds: Rect): boolean };
  /** A plugin's saved spots changed (written, or forgotten): the Settings page lists them. */
  onSaved?: (pluginId: string) => void;
  /** An overlay was placed at `bounds` (a plugin's `setBounds` or a host relocation); `null`: it has no spot that keeps its slots. */
  onResized?: (overlayId: number, bounds: Rect | null) => void;
  now?: () => number;
  /** Runs `fn` after `ms`; returns a cancel function. Default: setTimeout. */
  schedule?: (fn: () => void, ms: number) => () => void;
};

type Ov = {
  id: number; pluginId: string; type: string; key: string | null; bounds: Rect; visible: boolean; clickThrough: boolean;
  above: number | null; win: OverlayWindowLike; page: { close(): void } | null;
};
type CloseReason = 'closed' | 'crashed';

const bad = (msg: string) => coded('bad_params', msg);
export const CLIP_MSG = 'bounds would clip a thumbnail';
export const MAGNIFY_MSG = 'bounds would make a thumbnail larger than its window';
export const SLOT_DISPLAY_MSG = 'an overlay that holds a thumbnail must lie fully on one display';
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const rect = (r: Rect): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const sameRect = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
/** Whether two rects share area (touching edges do not count). */
const meets = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export class OverlayManager {
  private items = new Map<number, Ov>();
  private nextId = 1;
  private hostRects: Rect[] = []; // the active (focused) EVE-Cyno windows (main, pop-outs, overview): a new overlay's default spot avoids them; they never hide an overlay
  private avoid: Rect | null = null; // a visible permission prompt's window: overlays that intersect it are hidden, whoever has the focus
  private hidden = new Map<string, number>(); // reason -> count (hideAll / restoreAll are reference-counted per reason)
  private dirty = new Map<string, Map<string, Rect>>(); // plugin -> key -> bounds not yet written
  private lastSave = new Map<string, number>();
  private saveTimers = new Map<string, () => void>();
  private now: () => number;
  private schedule: (fn: () => void, ms: number) => () => void;

  constructor(private deps: OverlayDeps) {
    this.now = deps.now ?? Date.now;
    this.schedule = deps.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
  }

  // ---- plugin calls ---------------------------------------------------------------------------------------------------------------

  async create(pluginId: string, p: { type: string; key?: string; bounds?: Rect; clickThrough?: boolean; above?: number }): Promise<OverlayInfo> {
    const m = this.deps.manifest(pluginId);
    const decl = m?.contributes?.overlays?.find(o => o.id === p.type);
    if (!m || !decl) throw coded('not_found', 'overlay type');
    if (p.key !== undefined && !OVERLAY_KEY_RE.test(p.key)) throw bad('key must be 1 to 64 characters of A-Z a-z 0-9 . _ : -');
    const displays = this.deps.displays();
    // Only the shape of `bounds` is checked here: restoreBounds picks the saved spot, the asked spot or the default, whichever is visible.
    let asked: Rect | undefined;
    if (p.bounds !== undefined) {
      asked = cleanRect(p.bounds) ?? undefined;
      if (!asked) throw bad(`bounds must be {x, y, width, height} numbers, ${OVERLAY_MIN.width}x${OVERLAY_MIN.height} to ${OVERLAY_MAX_SIDE}x${OVERLAY_MAX_SIDE}`);
    }
    let parent: Ov | undefined;
    if (p.above !== undefined) {
      parent = this.owned(pluginId, p.above);
    }
    if (!this.deps.entryExists(pluginId, decl.entry)) throw coded('not_found', 'overlay page');
    const open = this.count(pluginId);
    if (open >= MAX_OVERLAYS) throw coded('too_large', `at most ${MAX_OVERLAYS} overlays`);

    const saved = p.key === undefined ? undefined : this.loadSaved(pluginId).get(p.key);
    const bounds = restoreBounds(saved, asked, displays, open % 10);
    const id = this.nextId++;
    const win = this.deps.factory({ bounds, title: `EVE-Cyno overlay - ${m.name}`, parent: parent?.win });
    const ov: Ov = { id, pluginId, type: p.type, key: p.key ?? null, bounds, visible: true, clickThrough: p.clickThrough === true, above: parent?.id ?? null, win, page: null };
    this.items.set(id, ov);
    try {
      win.onClosed(() => this.shut(ov, 'closed'));
      win.setIgnoreMouseEvents(ov.clickThrough);
      ov.page = this.deps.openPage(pluginId, win, decl.entry, { key: `overlay:${id}`, overlayId: id });
      if (this.effective(ov)) { win.showInactive(); this.deps.onTop?.(); }
    } catch (e) {
      this.shut(ov, null);
      throw e;
    }
    return this.info(ov);
  }

  async setBounds(pluginId: string, items: { id: number; bounds: Rect }[]): Promise<true> {
    if (!Array.isArray(items)) throw bad('items must be a list');
    if (items.length > MAX_BATCH) throw coded('too_large', `at most ${MAX_BATCH} items`);
    const displays = this.deps.displays();
    const plan = new Map<number, Rect>();
    for (const it of items) {
      if (typeof it !== 'object' || it === null || !isId(it.id)) throw bad('each item needs an overlay id');
      this.owned(pluginId, it.id);
      if (plan.has(it.id)) throw bad('an overlay appears twice');
      const r = checkBounds(it.bounds, displays);
      // An overlay that holds a thumbnail slot must lie fully on one display and keep every slot fully inside it (FC: no cropped views).
      if (this.holdsSlots(it.id)) {
        if (!insideDisplay(r, displays)) throw bad(SLOT_DISPLAY_MSG);
        if (this.deps.slots?.fits(it.id, r) === false) throw bad(CLIP_MSG);
        if (this.deps.slots?.wouldMagnify(it.id, r) === true) throw bad(MAGNIFY_MSG);
      }
      plan.set(it.id, r);
    }
    // Everything is valid: apply. An overlay stacked over a moved one moves by the same delta, unless the call places it itself.
    const next = new Map(plan);
    const follow = (parentId: number, dx: number, dy: number) => {
      for (const c of this.items.values()) {
        if (c.above !== parentId || plan.has(c.id)) continue;
        const moved = { x: c.bounds.x + dx, y: c.bounds.y + dy, width: c.bounds.width, height: c.bounds.height };
        if (this.holdsSlots(c.id)) {
          // A child that holds a slot is only moved, never shrunk, and must end fully on one display; its slots must not become larger
          // than their windows there (the rule of the plugin's own setBounds, for a spot it did not name); otherwise the whole call is refused.
          const placed = moveInside(moved, displays) ?? moved;
          if (!insideDisplay(placed, displays)) throw bad(SLOT_DISPLAY_MSG);
          if (this.deps.slots?.wouldMagnify(c.id, placed) === true) throw bad(MAGNIFY_MSG);
          next.set(c.id, placed);
        } else next.set(c.id, relocate(moved, displays) ?? moved); // a child carried off every display is pulled back onto one
        follow(c.id, dx, dy);
      }
    };
    for (const [id, r] of plan) {
      const ov = this.items.get(id)!;
      follow(id, r.x - ov.bounds.x, r.y - ov.bounds.y);
    }
    for (const [id, r] of next) this.place(this.items.get(id)!, r, true);
    return true;
  }

  async update(pluginId: string, p: { id: number; visible?: boolean; clickThrough?: boolean }): Promise<true> {
    const ov = this.owned(pluginId, p.id);
    if (p.clickThrough !== undefined) { ov.clickThrough = p.clickThrough; ov.win.setIgnoreMouseEvents(p.clickThrough); }
    if (p.visible !== undefined && p.visible !== ov.visible) {
      const was = this.effective(ov);
      ov.visible = p.visible;
      this.applyVisibility(ov, was);
    }
    return true;
  }

  private up(o: Ov): void { o.win.moveTop(); for (const c of this.items.values()) if (c.above === o.id) this.up(c); }

  async raise(pluginId: string, id: number): Promise<true> {
    const ov = this.owned(pluginId, id);
    this.up(ov);
    this.deps.onTop?.();
    return true;
  }

  async close(pluginId: string, id: number): Promise<true> {
    this.shut(this.owned(pluginId, id), 'closed');
    return true;
  }

  async list(pluginId: string): Promise<OverlayInfo[]> {
    return [...this.items.values()].filter(o => o.pluginId === pluginId).map(o => this.info(o));
  }

  /** The overlay of the calling overlay page; null on the main page (or when the overlay is gone). */
  async self(pluginId: string, page: PageRef | undefined): Promise<OverlayInfo | null> {
    if (page?.overlayId === undefined) return null;
    const ov = this.items.get(page.overlayId);
    return ov && ov.pluginId === pluginId ? this.info(ov) : null;
  }

  // ---- host calls -----------------------------------------------------------------------------------------------------------------

  /** The plugin's main page is gone (reload, crash, stop): every overlay closes, with no events. */
  closeAll(pluginId: string): void {
    for (const ov of [...this.items.values()]) if (ov.pluginId === pluginId) this.shut(ov, null);
    this.flush(pluginId);
  }

  /** Closes an overlay quietly (no event to the plugin): a create whose page went away while it was being made. */
  discard(pluginId: string, id: number): void {
    const ov = this.items.get(id);
    if (ov && ov.pluginId === pluginId) this.shut(ov, null);
  }

  /** An overlay page crashed: that overlay closes (and the overlays stacked over it). */
  pageCrashed(overlayId: number): void {
    const ov = this.items.get(overlayId);
    if (ov) this.shut(ov, 'crashed');
  }

  /** Hides every overlay (a host-wide reason, e.g. the tray). Reference-counted per reason; the plugins' own `visible` is kept. */
  hideAll(reason: string): void {
    const before = this.snapshotVisible();
    this.hidden.set(reason, (this.hidden.get(reason) ?? 0) + 1);
    this.applyAll(before);
  }

  /**
   * The bounds of a visible permission prompt window (null: none). Overlays intersecting it are hidden whether or not the window has the focus, so a
   * click-through overlay never sits over the dialog; others stay. Re-evaluated here and whenever an overlay is created, moved or resized.
   */
  setAvoid(r: Rect | null): void {
    const same = (this.avoid === null && r === null) || (this.avoid !== null && r !== null && sameRect(this.avoid, r));
    if (same) return;
    const before = this.snapshotVisible();
    this.avoid = r === null ? null : rect(r);
    this.applyAll(before);
  }

  /**
   * The bounds of the active (focused) EVE-Cyno windows (the main window, pop-outs, the overview), as the caller filters them. They only steer the default
   * cascade spot of a new or reset overlay; an overlay over one stays shown and stays above it (`raiseAll`).
   */
  setHostRects(rects: Rect[]): void {
    this.hostRects = rects.map(rect);
  }

  /** Puts every shown overlay (and the overlays stacked on it) above the other windows again; the host calls it when one of its own windows took the focus. */
  raiseAll(): void {
    let any = false;
    for (const o of this.items.values()) if (o.above === null && this.effective(o)) { this.up(o); any = true; }
    if (any) this.deps.onTop?.();
  }

  /** The saved spots of a plugin, oldest first (what is written and what is still waiting to be written). */
  savedLayout(pluginId: string): { key: string; rect: Rect }[] {
    const all = this.loadSaved(pluginId);
    for (const [k, r] of this.dirty.get(pluginId) ?? []) { all.delete(k); all.set(k, r); }
    return [...all].map(([key, r]) => ({ key, rect: rect(r) }));
  }

  /**
   * Forgets the saved spot of `key` (every saved spot of the plugin without one) and answers how many went. An open overlay with a forgotten
   * key moves to the first default cascade spot that no host window or prompt covers (it keeps its size; its stacked overlays follow; its
   * plugin hears `overlays.moved`), and that move is not saved.
   */
  forgetSaved(pluginId: string, key?: string): number {
    const all = this.savedLayout(pluginId);
    const gone = new Set(all.filter(e => key === undefined || e.key === key).map(e => e.key));
    if (gone.size === 0) return 0;
    try {
      this.savedStore(pluginId).setInternal(STORE_KEY, all.filter(e => !gone.has(e.key)).map(e => [e.key, e.rect]));
    } catch (e) {
      console.warn(`overlay positions not forgotten (${(e as { code?: string }).code ?? 'error'})`); // pending writes and their timer stay
      throw coded('internal', 'the saved spots could not be written'); // never "nothing to forget": the caller must not report a success or a missing key
    }
    // The write holds every pending spot of the other keys too: nothing is left to write.
    this.saveTimers.get(pluginId)?.();
    this.saveTimers.delete(pluginId);
    this.dirty.delete(pluginId);
    this.lastSave.set(pluginId, this.now());
    const displays = this.deps.displays();
    const moved = new Set<number>();
    const used = new Set<string>(); // spots given out in this reset: each overlay gets its own
    let i = 0;
    for (const ov of [...this.items.values()]) {
      if (ov.pluginId !== pluginId) continue;
      const at = i++;
      if (ov.key === null || !gone.has(ov.key)) continue;
      const target = this.clearSpot(ov.bounds, displays, at % 10, used);
      used.add(`${target.x},${target.y}`);
      const placed = this.holdsSlots(ov.id) ? (insideDisplay(target, displays) ? target : null) : target;
      if (placed) this.hostMove(ov, placed, displays, moved);
    }
    this.notifySaved(pluginId);
    return gone.size;
  }

  /** The first cascade spot (the primary display, then the others) of this size that no host window or prompt covers and that is not in `used`; the first cascade spot when none is clear. */
  private clearSpot(size: Rect, displays: DisplayInfo[], start: number, used: Set<string>): Rect {
    const clear = (r: Rect): boolean => !used.has(`${r.x},${r.y}`) && !(this.avoid !== null && meets(r, this.avoid)) && !this.hostRects.some(h => meets(r, h));
    const spot = (w: Rect, n: number): Rect => { const r = { x: w.x + 16 + 24 * n, y: w.y + 16 + 24 * n, width: size.width, height: size.height }; return moveInside(r, displays) ?? r; };
    const primary = displays.find(d => d.primary) ?? displays[0];
    const first = primary ? spot(primary.workArea, start) : restoreBounds(undefined, undefined, displays, start);
    for (let k = 0; k < 10 && primary; k++) { const r = spot(primary.workArea, (start + k) % 10); if (clear(r)) return r; }
    for (const d of displays) { if (d === primary) continue; for (let k = 0; k < 10; k++) { const r = spot(d.workArea, k); if (clear(r)) return r; } }
    return first;
  }

  /** The host moves an overlay (not saved): its stacked overlays go by the same delta, and each plugin hears `overlays.moved`. */
  private hostMove(ov: Ov, to: Rect, displays: DisplayInfo[], moved: Set<number>): void {
    if (moved.has(ov.id)) return;
    moved.add(ov.id);
    const dx = to.x - ov.bounds.x, dy = to.y - ov.bounds.y;
    this.place(ov, to, false);
    this.deps.emitMain(ov.pluginId, 'overlays.moved', { id: ov.id, bounds: rect(ov.bounds) });
    for (const c of [...this.items.values()]) {
      if (c.above !== ov.id || moved.has(c.id)) continue;
      const shifted = { x: c.bounds.x + dx, y: c.bounds.y + dy, width: c.bounds.width, height: c.bounds.height };
      const placed = this.holdsSlots(c.id) ? moveInside(shifted, displays) ?? shifted : relocate(shifted, displays) ?? shifted;
      if (this.holdsSlots(c.id) && !insideDisplay(placed, displays)) continue;
      this.hostMove(c, placed, displays, moved);
    }
  }

  restoreAll(reason: string): void {
    const n = this.hidden.get(reason) ?? 0;
    if (n === 0) return;
    const before = this.snapshotVisible();
    if (n === 1) this.hidden.delete(reason); else this.hidden.set(reason, n - 1);
    this.applyAll(before);
  }

  /**
   * The displays changed: an overlay that is no longer mostly visible moves onto the primary display, and its plugin hears of it. An
   * overlay that holds a thumbnail slot is only moved (never shrunk) until it lies fully on one display; when it fits on none, its slots
   * are detached (`onResized(id, null)`) and it is then relocated like any other.
   */
  displaysChanged(): void {
    const displays = this.deps.displays();
    if (displays.length === 0) return; // a transient or empty list (a sleeping monitor): nothing is visible, nothing is moved
    for (const ov of [...this.items.values()]) {
      if (this.holdsSlots(ov.id)) {
        if (insideDisplay(ov.bounds, displays)) { this.resized(ov.id, ov.bounds); continue; } // a scale change alone re-applies the slots
        const m = moveInside(ov.bounds, displays);
        if (m) { this.place(ov, m, false); this.deps.emitMain(ov.pluginId, 'overlays.moved', { id: ov.id, bounds: rect(m) }); continue; }
        this.resized(ov.id, null); // no display is large enough: the slots go, the overlay is relocated below
      }
      const r = relocate(ov.bounds, displays);
      if (!r) continue;
      this.place(ov, r, false); // the plugin's own saved spot stays: it applies again when the monitor returns
      this.deps.emitMain(ov.pluginId, 'overlays.moved', { id: ov.id, bounds: rect(r) });
    }
  }

  count(pluginId: string): number {
    let n = 0;
    for (const o of this.items.values()) if (o.pluginId === pluginId) n++;
    return n;
  }

  windowOf(overlayId: number): OverlayWindowLike | undefined { return this.items.get(overlayId)?.win; }

  /** Whether the overlay is shown now (the plugin's wish and the host's hide-all). */
  isShown(overlayId: number): boolean { const ov = this.items.get(overlayId); return ov !== undefined && this.effective(ov); }

  /** The plugin that owns the overlay (thumbnail slots check it before they attach). */
  ownerOf(overlayId: number): string | undefined { return this.items.get(overlayId)?.pluginId; }

  // ---- internals ------------------------------------------------------------------------------------------------------------------

  private owned(pluginId: string, id: unknown): Ov {
    const ov = isId(id) ? this.items.get(id) : undefined;
    if (!ov || ov.pluginId !== pluginId) throw coded('not_found', 'overlay'); // a foreign id and an unknown id are one answer
    return ov;
  }

  private holdsSlots(id: number): boolean { return this.deps.slots?.holds(id) === true; }

  private resized(id: number, bounds: Rect | null): void {
    try { this.deps.onResized?.(id, bounds === null ? null : rect(bounds)); } catch (e) { console.warn(`overlay resize hook failed (${(e as { code?: string }).code ?? 'error'})`); }
  }

  private info(o: Ov): OverlayInfo { return { id: o.id, type: o.type, key: o.key, bounds: rect(o.bounds), visible: o.visible }; }

  private isHidden(): boolean { for (const n of this.hidden.values()) if (n > 0) return true; return false; }
  // Only a shown permission prompt hides an overlay. An EVE-Cyno window does not: thumbnails matter more than the host's windows and stay on top of them (`raiseAll`).
  private covers(o: Ov): boolean { return this.avoid !== null && meets(o.bounds, this.avoid); }
  private effective(o: Ov): boolean { return o.visible && !this.isHidden() && !this.covers(o); }
  private snapshotVisible(): Map<number, boolean> { return new Map([...this.items.values()].map(o => [o.id, this.effective(o)])); }
  private applyAll(before: Map<number, boolean>): void { for (const o of this.items.values()) this.applyVisibility(o, before.get(o.id) ?? false); }
  private applyVisibility(o: Ov, was: boolean): void {
    const now = this.effective(o);
    if (now === was) return;
    if (now) { o.win.showInactive(); this.deps.onTop?.(); } else o.win.hide();
    try { this.deps.onVisibility?.(o.id, now); } catch (e) { console.warn(`overlay visibility hook failed (${(e as { code?: string }).code ?? 'error'})`); }
  }

  /** Moves the window. `persist`: remember it under the overlay's key (the plugin's own placing); a host relocation is not remembered. */
  private place(ov: Ov, r: Rect, persist: boolean): void {
    const was = this.effective(ov);
    ov.bounds = rect(r);
    if (was && !this.effective(ov)) this.applyVisibility(ov, was); // moving under a host window or a prompt: hidden first, so it is never drawn there
    ov.win.setBounds(rect(r));
    this.applyVisibility(ov, this.effective(ov) ? was : false);
    this.resized(ov.id, ov.bounds);
    if (persist && ov.key !== null) this.touch(ov.pluginId, ov.key, ov.bounds);
  }

  /** Closes the overlay: the overlays stacked over it first, then its thumbnails (hook), its page and its window. */
  private shut(ov: Ov, reason: CloseReason | null): void {
    if (this.items.get(ov.id) !== ov) return; // already closing or closed (the window's own close event comes back here)
    for (const c of [...this.items.values()]) if (c.above === ov.id) this.shut(c, reason === 'crashed' ? 'closed' : reason);
    this.items.delete(ov.id);
    try { this.deps.onClosed?.(ov.id); } catch (e) { console.warn(`overlay close hook failed (${(e as { code?: string }).code ?? 'error'})`); }
    try { ov.page?.close(); } catch (e) { console.warn(`overlay page close failed (${(e as { code?: string }).code ?? 'error'})`); }
    try { ov.win.close(); } catch (e) { console.warn(`overlay window close failed (${(e as { code?: string }).code ?? 'error'})`); }
    if (reason !== null) this.deps.emitMain(ov.pluginId, 'overlays.closed', { id: ov.id, reason });
    this.flush(ov.pluginId);
  }

  // ---- remembered positions ---------------------------------------------------------------------------------------------------

  /**
   * The saved positions of a plugin, oldest first: stored as a list of [key, rect] pairs (an object would enumerate integer-like keys
   * in numeric order). Only well-formed entries survive (the file is plugin-adjacent data).
   */
  private loadSaved(pluginId: string): Map<string, Rect> {
    const out = new Map<string, Rect>();
    let raw: unknown;
    try { raw = this.savedStore(pluginId).getInternal(STORE_KEY); } catch { return out; }
    if (!Array.isArray(raw)) return out;
    for (const pair of raw) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string') continue;
      const r = cleanRect(pair[1]);
      if (OVERLAY_KEY_RE.test(pair[0]) && r) { out.delete(pair[0]); out.set(pair[0], r); }
    }
    for (const k of [...out.keys()]) { if (out.size <= MAX_SAVED_KEYS) break; out.delete(k); } // a file with too many: the newest are kept
    return out;
  }

  private touch(pluginId: string, key: string, bounds: Rect): void {
    let d = this.dirty.get(pluginId);
    if (!d) this.dirty.set(pluginId, d = new Map());
    d.set(key, rect(bounds));
    if (this.saveTimers.has(pluginId)) return;
    const wait = Math.max(0, SAVE_MS - (this.now() - (this.lastSave.get(pluginId) ?? -Infinity)));
    if (wait === 0) this.flush(pluginId);
    else this.saveTimers.set(pluginId, this.schedule(() => { this.saveTimers.delete(pluginId); this.flush(pluginId); }, wait));
  }

  private savedStore(pluginId: string): PluginStorage { return (this.deps.savedStorage ?? this.deps.storage)(pluginId); }

  private notifySaved(pluginId: string): void {
    try { this.deps.onSaved?.(pluginId); } catch (e) { console.warn(`overlay saved hook failed (${(e as { code?: string }).code ?? 'error'})`); }
  }

  /** Writes every plugin's pending positions now (the app is quitting). */
  flushAll(): void { for (const id of [...this.dirty.keys()]) this.flush(id); }

  /** Writes the plugin's pending positions now (also on close, so a close right after a move loses nothing). */
  private flush(pluginId: string): void {
    this.saveTimers.get(pluginId)?.();
    this.saveTimers.delete(pluginId);
    const d = this.dirty.get(pluginId);
    if (!d || d.size === 0) return;
    this.dirty.delete(pluginId);
    this.lastSave.set(pluginId, this.now());
    try {
      const all = this.loadSaved(pluginId);
      for (const [k, r] of d) { all.delete(k); all.set(k, r); } // the newest entries last
      const open = new Set<string>();
      for (const o of this.items.values()) if (o.pluginId === pluginId && o.key !== null) open.add(o.key);
      for (const k of [...all.keys()]) {
        if (all.size <= MAX_SAVED_KEYS) break;
        if (!open.has(k) && !d.has(k)) all.delete(k); // the oldest entry that is neither open nor just written
      }
      this.savedStore(pluginId).setInternal(STORE_KEY, [...all]);
      this.notifySaved(pluginId);
    } catch (e) {
      console.warn(`overlay positions not saved (${(e as { code?: string }).code ?? 'error'})`); // the code only
    }
  }
}
