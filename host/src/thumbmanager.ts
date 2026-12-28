// Thumbnail slots: a host-owned view stacked over a plugin's overlay page at a rectangle the plugin picks. The rules live here; the
// view itself (a getDisplayMedia video on Linux, a DWM thumbnail plus an input view on Windows) comes in as a `SlotSurface`, so they run
// under test with fakes. Plugins never receive pixels: this class sees only ids, rectangles and states.
import type { DisplayInfo, Rect, ThumbnailPointer, ThumbnailState, ThumbnailStateEvent } from '@eve-cyno/plugin-api';
import { coded } from './errors';
import type { GestureCredits } from './gesture';
import type { Emit } from './oswindows';
import type { OverlayWindowLike } from './overlays';
import { GESTURE_MS, MAX_CREDITS } from './gesture';
import { displayContaining, insideDisplay } from './overlaygeom';
import { TEST_BUILD } from './buildinfo';
import { FPS, MAX_SLOTS, MoveLimiter, OPACITY, checkFps, checkNoMagnify, checkOpacity, checkSlotRect, clampedSize, cleanPointer, clientSize, slotInside } from './thumbgeom';
import type { WinSize } from './thumbgeom';
import type { SnapWindow, Snapshot } from './windowsview';

/** What one slot's host view does. `start` begins painting (capture or DWM), `stop` ends it (every track stopped, thumbnail unregistered). */
export interface SlotSurface {
  /** The webContents id of the view that catches the slot's input (the only sender the host believes). */
  wcId: number;
  setBounds(r: Rect): void;
  setOpacity(o: number): void;
  setFps(f: number): void;
  start(): void;
  stop(): void;
  close(): void;
  /**
   * The source window's client size (physical pixels; null: not known). Whenever it draws, the surface draws the window at
   * `drawRect(rect, its current scale, size)` when that is not null (at most 1:1, centred in the slot), else over the whole slot. The
   * slot's input area stays the whole slot.
   */
  setWindowSize(size: WinSize | null): void;
  /** Windows: the picture is a DWM thumbnail, which a resume or a display change can leave dead (`reattachAll` makes it again). */
  readonly usesDwm: boolean;
  /** Test builds only. */
  testState?(): Promise<SlotTestState>;
  /** Test builds only: ends the capture track as a lost source does (Linux). */
  testEndTrack?(): Promise<boolean>;
}
/** What a slot's view shows (test builds): the video's natural size, the box it is drawn in (CSS px), frames so far, live tracks. */
export type SlotTestState = { videoWidth: number; videoHeight: number; drawn: { x: number; y: number; width: number; height: number }; frames: number; tracks: number };
/** `onGesture`: the slot view saw a real mouse press (its own `input-event`); the pointer message of that press then earns the credit. */
/** `size`: the window's client size to draw against from the start (see `setWindowSize`). */
export type SurfaceFactory = (o: { overlay: OverlayWindowLike; windowId: number; rect: Rect; opacity: number; fps: number; size: WinSize | null; onGesture: () => void }) => SlotSurface;

export type ThumbnailDeps = {
  factory: SurfaceFactory;
  overlays: { windowOf(overlayId: number): OverlayWindowLike | undefined; ownerOf(overlayId: number): string | undefined; isShown?(overlayId: number): boolean };
  windows: { latest(): Snapshot | null; addInternal(fn: (s: Snapshot) => void): () => void };
  credits: GestureCredits;
  /** The current displays (DIP): an overlay that holds a slot must lie fully on one of them. */
  displays: () => DisplayInfo[];
  now?: () => number;
  /** Runs `fn` after `ms`; returns a cancel function. Default: setTimeout. */
  schedule?: (fn: () => void, ms: number) => () => void;
  /** Runs `fn` after the current call has been answered (default: setImmediate), so a state report never overtakes the reply. */
  defer?: (fn: () => void) => void;
};

type SlotState = ThumbnailState | 'pending';
type Slot = {
  id: number; pluginId: string; pageId: string; overlayId: number; windowId: number;
  rect: Rect; opacity: number; fps: number; emit: Emit; surface: SlotSurface; state: SlotState; moves: MoveLimiter;
  presses: number[]; cancelMove: (() => void) | null;
  /** The window's client size the surface draws against (the 1:1 clamp); null until a listed, not minimized window gave one. */
  size: WinSize | null;
  /** The clamp the plugin knows of (DIP), null when the window is drawn over the whole slot. */
  clamped: { width: number; height: number } | null;
};

const bad = (msg: string) => coded('bad_params', msg);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const sameSize = (a: WinSize | null, b: WinSize | null) => a === b || (a !== null && b !== null && a.w === b.w && a.h === b.h);
const sameClamp = (a: Slot['clamped'], b: Slot['clamped']) => a === b || (a !== null && b !== null && a.width === b.width && a.height === b.height);
/**
 * The client size a listed window gives a slot: its client area; none while it is minimized or has no client area (a hidden or
 * cloaked window), so the last one stays. The one rule for a usable size: the 1:1 checks of `attach`, `update` and `wouldMagnify` skip a
 * window without one, as the clamp does (a listed 0x0 client counts as unknown in both).
 */
const sizeOverride = new Map<number, WinSize>(); // test builds only (testClientSize)
const sizeOf = (w: SnapWindow | undefined): WinSize | null => {
  if (!w || w.minimized) return null;
  const fake = sizeOverride.get(w.id);
  if (fake) return fake;
  const c = clientSize(w);
  return c.w > 0 && c.h > 0 ? c : null;
};

export class ThumbnailManager {
  private slots = new Map<number, Slot>();
  private byWc = new Map<number, Slot>();
  private hidden = new Set<number>(); // overlays that are not shown now
  private nextId = 1;
  private unwatch: (() => void) | null = null;
  private now: () => number;
  private schedule: (fn: () => void, ms: number) => () => void;
  private defer: (fn: () => void) => void;

  constructor(private deps: ThumbnailDeps) {
    this.now = deps.now ?? Date.now;
    this.schedule = deps.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
    this.defer = deps.defer ?? (fn => { setImmediate(fn); });
  }

  // ---- plugin calls ---------------------------------------------------------------------------------------------------------------

  async attach(pluginId: string, pageId: string, emit: Emit, p: { overlayId: number; windowId: number; rect: Rect; opacity?: number; fps?: number }): Promise<{ slotId: number }> {
    if (!isId(p.overlayId) || this.deps.overlays.ownerOf(p.overlayId) !== pluginId) throw coded('not_found', 'overlay');
    const overlay = this.deps.overlays.windowOf(p.overlayId);
    if (!overlay) throw coded('not_found', 'overlay');
    const source = this.listed(p.windowId);
    if (this.count(pluginId) >= MAX_SLOTS) throw coded('too_large', `at most ${MAX_SLOTS} slots`);
    const rect = checkSlotRect(p.rect, overlay.getBounds());
    // FC: no cropped or magnified view of a client. The overlay lies fully on one display (so no part of a slot is off-screen) and the
    // slot is at most as large as the window (1:1 at most; zoom out stays possible).
    if (!insideDisplay(overlay.getBounds(), this.deps.displays())) throw bad('an overlay that holds a thumbnail must lie fully on one display');
    const size = sizeOf(source);
    if (size) checkNoMagnify(rect, overlay.scaleFactor(), size); // a minimized window shows whole at any size; one without a client area is clamped once it has one
    const opacity = p.opacity === undefined ? OPACITY.default : checkOpacity(p.opacity);
    const fps = p.fps === undefined ? FPS.default : checkFps(p.fps);
    const ref: { slot: Slot | null } = { slot: null };
    const surface = this.deps.factory({ overlay, windowId: p.windowId, rect, opacity, fps, size, onGesture: () => { if (ref.slot) this.pressed(ref.slot); } });
    const slot: Slot = {
      id: this.nextId++, pluginId, pageId, overlayId: p.overlayId, windowId: p.windowId, rect, opacity, fps, emit,
      surface, state: 'pending', moves: new MoveLimiter(this.now), presses: [], cancelMove: null, size, clamped: null,
    };
    ref.slot = slot;
    this.slots.set(slot.id, slot);
    this.byWc.set(surface.wcId, slot);
    // An overlay made while the host hides every overlay is not shown: it captures nothing until it is.
    if (this.deps.overlays.isShown?.(p.overlayId) === false) this.hidden.add(p.overlayId);
    this.watch();
    this.run(slot);
    return { slotId: slot.id };
  }

  async update(pluginId: string, p: { slotId: number; rect?: Rect; opacity?: number; fps?: number; windowId?: number }): Promise<true> {
    const s = this.owned(pluginId, p.slotId);
    // Everything is checked before anything changes.
    let rect: Rect | undefined, opacity: number | undefined, fps: number | undefined;
    if (p.rect !== undefined) {
      const overlay = this.deps.overlays.windowOf(s.overlayId);
      if (!overlay) throw coded('not_found', 'overlay');
      rect = checkSlotRect(p.rect, overlay.getBounds());
    }
    if (p.opacity !== undefined) opacity = checkOpacity(p.opacity);
    if (p.fps !== undefined) fps = checkFps(p.fps);
    const source = p.windowId !== undefined ? this.listed(p.windowId) : this.deps.windows.latest()?.windows.find(w => w.id === s.windowId);
    // The slot (new or kept) against the window it will show (new or kept). A slot whose window is gone, minimized or without a client
    // area has no size to check yet: the check runs when the slot is pointed at a listed window that has one.
    const size = sizeOf(source);
    if (size && (rect || p.windowId !== undefined)) {
      const overlay = this.deps.overlays.windowOf(s.overlayId);
      if (!overlay) throw coded('not_found', 'overlay');
      checkNoMagnify(rect ?? s.rect, overlay.scaleFactor(), size);
    }
    if (rect) { s.rect = rect; s.surface.setBounds({ ...rect }); }
    if (opacity !== undefined) { s.opacity = opacity; s.surface.setOpacity(opacity); }
    if (fps !== undefined) { s.fps = fps; s.surface.setFps(fps); }
    // Pointing a slot at a window (again) restarts it when it was closed or could not capture; the same live window is left alone.
    if (p.windowId !== undefined && (p.windowId !== s.windowId || s.state === 'closed' || s.state === 'unavailable')) this.retarget(s, p.windowId, source);
    else if (rect) this.reclamp(s); // a rect the window holds ends a clamp
    return true;
  }

  async detach(pluginId: string, slotId: number): Promise<true> {
    this.drop(this.owned(pluginId, slotId));
    return true;
  }

  // ---- host calls -----------------------------------------------------------------------------------------------------------------

  /** An overlay is closing: its slots go first, with no events (the plugin hears `overlays.closed`). */
  overlayClosed(overlayId: number): void {
    this.hidden.delete(overlayId);
    for (const s of [...this.slots.values()]) if (s.overlayId === overlayId) this.drop(s);
  }

  /**
   * The overlay was placed at `bounds` (`null`: it has no spot that keeps its slots): by a host relocation, or by the plugin's own
   * `setBounds` (OverlayManager.place runs this for both). Every slot that no longer lies fully inside it is detached; its plugin hears
   * `unavailable` first (the existing state for "the host cannot show this window"; `closed` is for a window that left the list). A
   * plugin's `setBounds` that would clip a slot is refused before it gets here, so after one every slot is kept and applied again.
   */
  overlayResized(overlayId: number, bounds: Rect | null): void {
    const scale = bounds === null ? undefined : displayContaining(bounds, this.deps.displays())?.scaleFactor;
    for (const s of [...this.slots.values()]) {
      if (s.overlayId !== overlayId) continue;
      if (bounds !== null && slotInside(s.rect, bounds)) {
        // Kept: the host view and the DWM rectangle are computed again (the overlay may have moved to a display with another scale; a
        // stale physical rectangle would show a cropped part of the window). A slot that is now larger than its window in physical
        // pixels is drawn at most 1:1 (the same rule as a window that shrinks), never detached for it; the plugin's own setBounds
        // to such a spot is still refused (wouldMagnify).
        try { s.surface.setBounds({ ...s.rect }); } catch (e) { console.warn(`thumbnail re-apply failed (${(e as { code?: string }).code ?? 'error'})`); }
        this.reclamp(s, scale);
        continue;
      }
      s.state = 'unavailable';
      this.send(s, 'thumbnail.state', { slotId: s.id, state: 'unavailable' });
      this.drop(s);
    }
  }

  /** Whether the slot would be larger than its window at this display scale (a minimized, unlisted or 0x0 window has no usable size). */
  private magnifies(s: Slot, scale: number | undefined): boolean {
    if (scale === undefined) return false;
    const size = sizeOf(this.deps.windows.latest()?.windows.find(x => x.id === s.windowId));
    if (!size) return false;
    try { checkNoMagnify(s.rect, scale, size); return false; } catch { return true; }
  }

  /** Whether every slot of the overlay would be larger than its window if the overlay were at these bounds (the plugin's `setBounds` check). */
  wouldMagnify(overlayId: number, bounds: Rect): boolean {
    const scale = displayContaining(bounds, this.deps.displays())?.scaleFactor;
    for (const s of this.slots.values()) if (s.overlayId === overlayId && this.magnifies(s, scale)) return true;
    return false;
  }

  /** Whether the overlay holds a slot. */
  holdsSlots(overlayId: number): boolean {
    for (const s of this.slots.values()) if (s.overlayId === overlayId) return true;
    return false;
  }

  /** Whether every slot of the overlay lies fully inside an overlay with these bounds (the plugin's `setBounds` check). */
  fitsOverlay(overlayId: number, bounds: Rect): boolean {
    for (const s of this.slots.values()) if (s.overlayId === overlayId && !slotInside(s.rect, bounds)) return false;
    return true;
  }

  /** The overlay was shown or hidden: capture follows (a hidden overlay captures nothing). */
  overlayVisibility(overlayId: number, visible: boolean): void {
    if (visible) this.hidden.delete(overlayId); else this.hidden.add(overlayId);
    for (const s of this.slots.values()) {
      if (s.overlayId !== overlayId) continue;
      if (!visible) s.surface.stop(); else if (s.state !== 'closed') s.surface.start();
    }
  }

  /** The plugin's main page is gone (reload, crash, stop): every slot of the plugin is released, with no events. */
  forgetPlugin(pluginId: string): void {
    for (const s of [...this.slots.values()]) if (s.pluginId === pluginId) this.drop(s);
  }

  /** One page of a plugin is gone (an overlay page): the slots it attached go with it. */
  pageGone(pageId: string): void {
    for (const s of [...this.slots.values()]) if (s.pageId === pageId) this.drop(s);
  }

  /** A pointer message from a slot view. Only a registered view's webContents counts; anything else is dropped without a word. */
  pointer(wcId: number, raw: unknown): void {
    const s = this.byWc.get(wcId);
    if (!s) return;
    const c = cleanPointer(raw);
    if (!c) return;
    if (c.type === 'move') {
      const m = s.moves.offer(c);
      if (m) this.send(s, 'thumbnail.pointer', { slotId: s.id, ...m });
      else this.armMove(s);
      return;
    }
    this.flushMove(s);
    // One press over a live slot is one user gesture, counted when the view's own input-event saw the press: a message with no
    // press behind it earns nothing. A slot whose window is gone earns none: nothing is there to focus.
    if (c.type === 'down' && this.takePress(s) && s.state !== 'closed') this.deps.credits.grant(s.pluginId);
    this.send(s, 'thumbnail.pointer', { slotId: s.id, ...c } satisfies ThumbnailPointer);
  }

  /** A state report from a slot view (`live` or `unavailable`). */
  state(wcId: number, raw: unknown): void {
    const s = this.byWc.get(wcId);
    if (!s || (raw !== 'live' && raw !== 'unavailable')) return;
    if (s.state === 'closed' || s.state === raw) return; // a gone window stays closed until the plugin updates the slot
    s.state = raw;
    this.sendState(s);
  }

  /**
   * A resume or a display change can leave a DWM thumbnail dead (DWM restarts; the overlay's monitor changed). Every live slot whose
   * surface is a DWM thumbnail gets a new surface at the same window, rectangle, opacity, fps and clamp; the old one is closed. The slot
   * stays `live` (a new surface that reports live again says nothing new), so the plugin hears only a failure (`unavailable`, which
   * `update({ slotId, windowId })` retries). Capture surfaces (Linux), slots that are not live and detached slots are left alone.
   */
  reattachAll(reason: 'resume' | 'display'): void {
    const made: Slot[] = [];
    let failed = 0;
    for (const s of [...this.slots.values()]) {
      if (s.state !== 'live' || !s.surface.usesDwm) continue;
      const overlay = this.deps.overlays.windowOf(s.overlayId);
      if (!overlay) continue;
      try { this.swap(s, overlay, s.windowId); this.run(s); made.push(s); } catch {
        failed++;
        try { s.surface.stop(); } catch { /* the view is going away */ }
        s.state = 'unavailable';
        this.sendState(s);
      }
    }
    if (made.length + failed === 0) return;
    // The new surfaces start after this call (run defers it, in order): a DWM registration that fails there reports `unavailable`
    // synchronously, so the line is written once every start has run and counts those failures too.
    const surfaces = made.map(s => s.surface);
    this.defer(() => {
      const late = made.filter((s, i) => this.slots.get(s.id) === s && s.surface === surfaces[i] && s.state === 'unavailable').length;
      console.log(`THUMBNAILS reattach ${reason} slots=${made.length - late} failed=${failed + late}`); // counts only
    });
  }

  count(pluginId: string): number {
    let n = 0;
    for (const s of this.slots.values()) if (s.pluginId === pluginId) n++;
    return n;
  }

  /** A held move goes out when its time comes (a trailing timer), so the pointer never stalls between two bursts. */
  private armMove(s: Slot): void {
    if (s.cancelMove) return;
    const wait = s.moves.waitMs();
    if (wait === null) return;
    s.cancelMove = this.schedule(() => { s.cancelMove = null; this.flushMove(s); }, wait);
  }

  private flushMove(s: Slot): void {
    s.cancelMove?.();
    s.cancelMove = null;
    const held = s.moves.take();
    if (held && this.slots.get(s.id) === s) this.send(s, 'thumbnail.pointer', { slotId: s.id, ...held });
  }

  /** Test hook: the webContents ids of the plugin's slot views. */
  slotWcIds(pluginId: string): number[] { return [...this.slots.values()].filter(s => s.pluginId === pluginId).map(s => s.surface.wcId); }

  /** Test hook: what the slot's view shows. */
  testState(slotId: number): Promise<SlotTestState> {
    const s = this.slots.get(slotId);
    if (!s?.surface.testState) return Promise.reject(new Error('no test state'));
    return s.surface.testState();
  }

  /** Test hook: the slot's capture track ends as if its source went away. */
  testEndTrack(slotId: number): Promise<boolean> {
    const s = this.slots.get(slotId);
    if (!s?.surface.testEndTrack) return Promise.reject(new Error('no test hook'));
    return s.surface.testEndTrack();
  }

  /** Test hook (test builds): the client size the 1:1 checks see for a window, whatever the window manager gives it; null removes the override. */
  testClientSize(windowId: number, size: WinSize | null): void {
    if (!TEST_BUILD) throw new Error('testClientSize exists only in test builds');
    if (size === null) sizeOverride.delete(windowId); else sizeOverride.set(windowId, size);
  }

  /** Test hook: the opacity the host holds for the slot. */
  testOpacity(slotId: number): number | undefined { return this.slots.get(slotId)?.opacity; }

  /** Test hook: the webContents id of the slot's view. */
  wcIdOf(slotId: number): number | undefined { return this.slots.get(slotId)?.surface.wcId; }

  // ---- internals ------------------------------------------------------------------------------------------------------------------

  private owned(pluginId: string, slotId: unknown): Slot {
    const s = isId(slotId) ? this.slots.get(slotId) : undefined;
    if (!s || s.pluginId !== pluginId) throw coded('not_found', 'slot'); // a foreign id and an unknown id are one answer
    return s;
  }

  /** The window must be in the current list. */
  private listed(windowId: unknown): SnapWindow {
    if (!isId(windowId)) throw bad('window id must be a non-negative integer');
    const w = this.deps.windows.latest()?.windows.find(x => x.id === windowId);
    if (!w) throw coded('not_found', 'window');
    return w;
  }

  private send(s: Slot, event: string, data: unknown): void {
    try { s.emit(event, data); } catch { /* the page's port is closed: its slots go with the page */ }
  }

  /** Starts the slot's surface after the call that made it has been answered: its first state report must not overtake the reply. */
  private run(s: Slot): void {
    const surface = s.surface;
    this.defer(() => {
      if (this.slots.get(s.id) !== s || s.surface !== surface) return; // detached or pointed elsewhere meanwhile
      if (!this.hidden.has(s.overlayId) && s.state !== 'closed') surface.start();
    });
  }

  /** The slot view saw a real press. */
  private pressed(s: Slot): void {
    const t = this.now();
    s.presses = s.presses.filter(at => t - at <= GESTURE_MS);
    s.presses.push(t);
    while (s.presses.length > MAX_CREDITS) s.presses.shift();
  }

  /** Whether the press that this `down` message belongs to was seen by the view itself (one message, one press). */
  private takePress(s: Slot): boolean {
    const t = this.now();
    s.presses = s.presses.filter(at => t - at <= GESTURE_MS);
    return s.presses.shift() !== undefined;
  }

  private retarget(s: Slot, windowId: number, source: SnapWindow | undefined): void {
    const overlay = this.deps.overlays.windowOf(s.overlayId);
    if (!overlay) throw coded('not_found', 'overlay');
    // Another window (or the same one again) brings its own size; a minimized or unlisted one none yet (the next snapshot gives it).
    const size = windowId === s.windowId ? sizeOf(source) ?? s.size : sizeOf(source);
    this.swap(s, overlay, windowId, size); // a failure leaves the slot as it was
    s.state = 'pending';
    this.reclamp(s);
    this.run(s);
  }

  /** Puts a new surface under the slot (the old one is closed); the caller starts it (`run`). `size` defaults to the slot's. */
  private swap(s: Slot, overlay: OverlayWindowLike, windowId: number, size: WinSize | null = s.size): void {
    const ref = { slot: s };
    const next = this.deps.factory({ overlay, windowId, rect: s.rect, opacity: s.opacity, fps: s.fps, size, onGesture: () => { if (this.slots.get(ref.slot.id) === ref.slot) this.pressed(ref.slot); } });
    this.byWc.delete(s.surface.wcId);
    try { s.surface.close(); } catch { /* already gone */ }
    s.surface = next;
    s.windowId = windowId;
    s.size = size;
    this.byWc.set(next.wcId, s);
  }

  /** The state event: `live` carries the clamp the slot is drawn at, if any. */
  private sendState(s: Slot): void {
    const e: ThumbnailStateEvent = { slotId: s.id, state: s.state as ThumbnailState };
    if (s.state === 'live' && s.clamped) e.clamped = { ...s.clamped };
    this.send(s, 'thumbnail.state', e);
  }

  /**
   * Computes the slot's clamp again (its rect, its overlay's scale or `scale`, its window's size). A changed clamp is told to a live
   * slot's plugin once (`live` with or without `clamped`); a slot that is not live hears it with its next `live`.
   */
  private reclamp(s: Slot, scale?: number): void {
    const sc = scale ?? this.deps.overlays.windowOf(s.overlayId)?.scaleFactor();
    if (sc === undefined) return;
    const c = s.size ? clampedSize(s.rect, sc, s.size) : null;
    if (sameClamp(c, s.clamped)) return;
    s.clamped = c;
    if (s.state === 'live') this.sendState(s);
  }

  private drop(s: Slot): void {
    if (this.slots.get(s.id) !== s) return;
    this.slots.delete(s.id);
    s.cancelMove?.();
    s.cancelMove = null;
    this.byWc.delete(s.surface.wcId);
    try { s.surface.close(); } catch (e) { console.warn(`thumbnail close failed (${(e as { code?: string }).code ?? 'error'})`); }
    this.watch();
  }

  /** One host subscriber while any slot exists. */
  private watch(): void {
    if (this.slots.size > 0 && !this.unwatch) this.unwatch = this.deps.windows.addInternal(s => this.onSnapshot(s));
    else if (this.slots.size === 0 && this.unwatch) { this.unwatch(); this.unwatch = null; }
  }

  private onSnapshot(snap: Snapshot): void {
    const byId = new Map(snap.windows.map(w => [w.id, w]));
    for (const s of [...this.slots.values()]) {
      if (s.state === 'closed') continue;
      const w = byId.get(s.windowId);
      if (w) { this.sized(s, sizeOf(w)); continue; }
      s.state = 'closed';
      try { s.surface.stop(); } catch { /* the view is going away */ }
      this.send(s, 'thumbnail.state', { slotId: s.id, state: 'closed' });
    }
  }

  /** The window's client size from a snapshot (null: minimized or no client area, the last size stays); the surface and the plugin follow a change. */
  private sized(s: Slot, size: WinSize | null): void {
    if (size !== null && !sameSize(size, s.size)) {
      s.size = size;
      try { s.surface.setWindowSize({ ...size }); } catch (e) { console.warn(`thumbnail resize failed (${(e as { code?: string }).code ?? 'error'})`); }
    }
    this.reclamp(s);
  }
}

/** How long a burst of resume and display events is collected before the one re-attach it causes. */
export const REATTACH_DEBOUNCE_MS = 500;
/** The longest a burst may delay its re-attach, counted from the first event of the burst (a steady stream of events must not starve it). */
export const REATTACH_MAX_MS = 3000;

/**
 * The wiring: `powerMonitor` `resume` and `screen` `display-metrics-changed` events become one `reattach` per burst, `ms` after the
 * last event, and at most `REATTACH_MAX_MS` after the first one (a resume brings display events, a monitor change several). The reason is `resume` when the burst held one. A display
 * change of the work area alone (a panel shown or hidden) moves no thumbnail and re-attaches nothing.
 */
export function reattachTrigger(reattach: (reason: 'resume' | 'display') => void, schedule: (fn: () => void, ms: number) => () => void = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }, ms = REATTACH_DEBOUNCE_MS, now: () => number = Date.now, maxMs = REATTACH_MAX_MS): { resume(): void; display(changedMetrics: readonly string[]): void } {
  let pending: 'resume' | 'display' | null = null;
  let cancel: (() => void) | null = null;
  let first = 0; // when the first event of the burst came
  const arm = (reason: 'resume' | 'display'): void => {
    if (pending === null) first = now();
    pending = pending === 'resume' ? 'resume' : reason;
    cancel?.();
    cancel = schedule(() => {
      const r = pending;
      cancel = null; pending = null;
      if (!r) return;
      try { reattach(r); } catch (e) { console.warn(`thumbnail re-attach failed (${(e as { code?: string }).code ?? 'error'})`); }
    }, Math.max(0, Math.min(ms, first + maxMs - now())));
  };
  return {
    resume: () => arm('resume'),
    display: changed => { if (changed.length > 0 && changed.every(m => m === 'workArea')) return; arm('display'); },
  };
}
