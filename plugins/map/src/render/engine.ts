// The canvas engine: one canvas for all three views. Strategy `cached` (measured in the canvas spike, docs/spikes): the static layer (gates, stubs, nodes, labels) is drawn into an
// offscreen canvas and blitted every frame, the overlay (hover ring, later rings and routes) is drawn on top every frame.
//
// What the spike left open, decided here:
//  - A pan uncovers area the cache must hold. The cache is OVERSIZED by CACHE_MARGIN (64) css px on every side, so a pan within the margin is a plain blit. A pan past the
//    margin rebuilds the cache at once (one slow frame), and every pan is followed by a rebuild PAN_SETTLE_MS after the last move that re-centres the margin.
//  - A zoom step changes the scale. During the ZOOM_SETTLE_MS window after the last step the cache is blitted SCALED (blurry but instant); then it is rebuilt at the
//    exact scale. A scale more than 2x away from the cache (either way) rebuilds at once: a long zoom gesture never shows a 50x blown-up bitmap.
//  - The rebuild at dpr 2 costs about a full redraw (spike: 17.4 ms p50, 20.9 ms p95 at 1600 x 1000), one dropped frame per zoom settle, accepted. The last rebuild's
//    time is on the canvas as data-rebuild="<count> <ms>" (with data-probe set, the raster included); the headless check MPL-rebuild-ms records it.
//  - Motion (board desktop-motion.html): a camera move to a near system EASES (centreOn, motion.ts decides); anything else, a scene change and a layer or colour change CROSS-FADES from
//    a bitmap of the picture the user saw. Both end at an end time and the loop asks for no frame after it; input ends them in the same frame, suspend and a hidden page at the end
//    state. An ease draws from a WIDENED cache built once before its first frame (the four rebuild paths of frame() are told so, see `move`), the landing marks the cache stale once.
// FRAME_BUDGET_MS is the budget for the work of one draw (blit + overlay), the spike's metric. It is not an rAF interval.
import type { Universe } from '../data/universe.js';
import { fit, isDrawable, pan, resize, toScreen, toWorld, zoomAt, ZOOM_MAX } from './camera.js';
import type { Camera } from './camera.js';
import { bridgeHopsOnRoute, dotRadiusNow, drawBridgeNet, drawOverlay, drawStatic, linkRoom, nodeNameBoxes, stubKey, stubNameBoxes } from './draw.js';
import type { Link, LinkRoom, Overlay } from './draw.js';
import { HIT_PX, HitGrid } from './hit.js';
import type { StoredAreas } from '../logic/layers.js';
import type { ClickMods } from '../logic/shortcuts.js';
import { labelsVisible } from './lod.js';
import { RING_MS, ringAt } from './marks.js';
import { chooseMove, DUR_1_MS, DUR_2_MS, easeInOutCubic, interpolate, isNear, layerFadeMs } from './motion.js';
import type { MapMotion, View } from './motion.js';
import type { MapStyle } from './style.js';
import { sceneHas } from './views.js';
import type { Scene } from './views.js';

export const FRAME_BUDGET_MS = 16;   // checked by the headless MPL-frame-budget (draw work time p95 of non-rebuild frames)
export const ZOOM_SETTLE_MS = 120;
export const PAN_SETTLE_MS = 120;
export const CACHE_MARGIN = 64;
const DRAG_PX = 3;

export type { Link, LinkRoom, Overlay };

/** The static layer's offscreen picture: `cam` is the camera it was drawn with, (ox, oy, w, h) its css rectangle in that camera's screen space, `world` the world rectangle it covers
 *  (y up), `pane` the pane size and dpr it was built for. A normal cache has ox = oy = -CACHE_MARGIN; the widened cache of an ease starts at 0 and covers the whole way. */
interface StaticCache { canvas: HTMLCanvasElement; cam: Camera; ox: number; oy: number; w: number; h: number; world: Rect; pane: { w: number; h: number; dpr: number } }
interface Rect { x0: number; x1: number; y0: number; y1: number }
/** The camera ease: `t0` is null until the first frame after the widened cache is ready (the clock starts when the user can see it), `ring` the system whose ring starts at the landing. */
interface Ease { a: View; b: View; dur: number; t0: number | null; ring: number | null; wide: Rect; s0: number }
/** The cross-fade: the picture the user saw, blended out over `dur`. `t0` is null until the first frame drawn after the cut's rebuild, so a slow rebuild never eats the fade. */
type AnimInputs = { near: boolean; zoom: number; bridges: boolean; rebuild: number; area: number; side: number; fading: boolean };
interface Fade { old: HTMLCanvasElement; dur: number; t0: number | null; ring: number | null; src: string }
const sameColours = (a: MapStyle, b: MapStyle): boolean => JSON.stringify([a.colors, a.areaColors, a.connColors]) === JSON.stringify([b.colors, b.areaColors, b.connColors]);
const world = (cam: Camera, ox: number, oy: number, w: number, h: number): Rect => ({ x0: (ox - cam.tx) / cam.scale, x1: (ox + w - cam.tx) / cam.scale, y1: -(oy - cam.ty) / cam.scale, y0: -(oy + h - cam.ty) / cam.scale });
const viewOf = (c: Camera): View => ({ scale: c.scale, cx: (c.width / 2 - c.tx) / c.scale, cy: (c.ty - c.height / 2) / c.scale });
const camOf = (c: Camera, v: View): Camera => ({ ...c, scale: v.scale, tx: c.width / 2 - v.cx * v.scale, ty: c.height / 2 + v.cy * v.scale });
const EPS = 1e-9;
/** Every field of two plain records is the same value (a Link field added later counts without a change here). */
const sameFields = (a: object, b: object): boolean => { const x = a as Record<string, unknown>, y = b as Record<string, unknown>, ka = Object.keys(x); return ka.length === Object.keys(y).length && ka.every(k => x[k] === y[k]); };
/** Every field of two overlays is the same value (the hover is the canvas's own and does not count; a follow mark is the same system in the same state). */
function sameOverlay(a: Overlay, b: Overlay): boolean {
  const ka = Object.keys(a).filter(k => k !== 'hover'), kb = Object.keys(b).filter(k => k !== 'hover');
  if (ka.length !== kb.length) return false;
  const x = a as unknown as Record<string, unknown>, y = b as unknown as Record<string, unknown>;
  for (const k of ka) {
    if (k === 'follow') { const f = a.follow, g = b.follow; if (!(f === g || (f && g && f.idx === g.idx && f.state === g.state))) return false; }
    else if (x[k] !== y[k]) return false;
  }
  return true;
}

export class MapCanvas {
  private readonly ctx: CanvasRenderingContext2D;
  private cam: Camera = { scale: 0, tx: 0, ty: 0, width: 0, height: 0, dpr: 1, fitScale: 0 };
  private scene: Scene | null = null;
  private sceneSet: { s: Scene; set: Set<number> } | null = null;
  private grid: HitGrid | null = null;
  private ov: Overlay = { badges: new Map(), routes: [], userRoute: null, hover: -1 };
  private links: readonly Link[] = [];
  private linked: ReadonlySet<number> = new Set();   // the stubs the links draw: the cached layer leaves them out
  private cache: StaticCache | null = null;
  private netRef: Overlay['bridges'] = null; private netHops = '';
  private areasShown: readonly StoredAreas[] = [];   // the areas the cache was last drawn with (identity)
  private cacheStale = true;           // the cache no longer matches scene, style or size
  private moved = false;               // the user panned or zoomed: a resize keeps the camera instead of refitting
  private raf = 0;
  // The follow ring: an event starts it (followRing), it has an end time, the frame loop asks for the next frame only while it runs. It lives in the overlay pass, never in the cache.
  private ring: { t0: number; idx: number } | null = null;
  private move: Ease | null = null;      // a camera ease is running (the cache is widened for it; frame() lets it be)
  private fade: Fade | null = null;      // a cross-fade is running or waits for its first frame
  private drawn = false;                 // a frame has drawn the scene: there is a picture to fade from
  private areaKeys = '';                 // the shown area sub-layers by (owner, layer id): a change of this set fades, a resent layer does not
  private bridgeMemo: { b: Overlay['bridges']; s: Scene; v: boolean } | null = null;
  private lastRebuildMs = 0; private rebuildFrameMs = 0;   // the last rebuild's own time, and the draw time of the frame that rebuilt (the larger one counts)
  private landRing: number | null = null;   // the ring of an ease that landed: it starts after the landing's exact rebuild
  private anims = 0; private animating = false;            // data-anim (under data-probe): runs started, and whether one is still going
  private motion: () => MapMotion = () => 'off';   // the host's level with the "Animate the map" switch folded in (motion.ts mapMotion), asked when a move, a fade or a ring would start
  private clock: () => number = () => performance.now();
  private suspended = false;         // the drawing resources are released (suspend()): no frame, no cache, no backing store until resume()
  private dropped = false;            // the canvas backing store was released and has not been allocated again
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private rebuilds = 0;
  private frames = 0;
  private hoverFn: ((i: number, sx: number, sy: number) => void) | null = null;
  private pickFn: ((i: number, mods: ClickMods) => void) | null = null;
  private cameraFn: (() => void) | null = null;
  private userMoveFn: (() => void) | null = null;
  private pointer: { x: number; y: number } | null = null;
  private drag: { x: number; y: number; moved: boolean; mods: ClickMods } | null = null;
  private readonly observer: ResizeObserver;
  private readonly listeners = new AbortController();
  private dprQuery: MediaQueryList | null = null;
  private watchedDpr = 1;
  // The change event can arrive before devicePixelRatio has its new value: then measure() sees nothing and the re-armed query would watch the OLD ratio for ever.
  // So the ratio is read again on the next frame, and the query re-armed whenever it is not the one being watched.
  private dprRaf = 0;
  private readonly onDpr = (): void => { this.dprSync(); if (!this.dprRaf) this.dprRaf = requestAnimationFrame(() => { this.dprRaf = 0; this.dprSync(); }); };
  private dprSync(): void { this.measure(); if (window.devicePixelRatio !== this.watchedDpr) this.watchDpr(); }
  /** Milliseconds the last frame's draw work took (blit plus overlay, plus the rebuild when that frame needed one). */
  lastDrawMs = 0;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly u: Universe, private st: MapStyle) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    this.ctx = ctx;
    this.observer = new ResizeObserver(() => this.measure());
    this.observer.observe(canvas);
    this.watchDpr();
    const signal = this.listeners.signal;   // a rebuilt engine on the same canvas (the pack changed) must not leave this one's listeners behind
    canvas.addEventListener('wheel', e => this.onWheel(e), { passive: false, signal });
    canvas.addEventListener('pointerdown', e => this.onDown(e), { signal });
    canvas.addEventListener('pointermove', e => this.onMove(e), { signal });
    canvas.addEventListener('pointerup', e => this.onUp(e), { signal });
    canvas.addEventListener('pointercancel', () => { this.drag = null; }, { signal });
    canvas.addEventListener('lostpointercapture', () => { this.drag = null; }, { signal });   // the capture ended without a pointerup (window lost focus, the view was covered): the drag is over
    canvas.addEventListener('contextrestored', () => this.contextBack(), { signal });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.requestDraw(); else this.settleMotion(); }, { signal });   // a view shown again repaints (its compositor surface may have been dropped while hidden); hidden: the ease, the fade and the ring end, the shown map draws the end state
    // Test seam, like data-probe: the headless check starts a ring on system `detail` without a followed character (this host has none).
    canvas.addEventListener('map-test-ring', e => { if (canvas.hasAttribute('data-probe')) this.followRing(Number((e as CustomEvent).detail)); }, { signal });
    canvas.addEventListener('pointerleave', () => { this.pointer = null; this.setHover(-1, 0, 0); }, { signal });
    this.measure();
  }

  /** The 2d context came back after a loss (GPU reset): what was drawn is gone, the cache is rebuilt and the frame redrawn. `contextlost` is deliberately not handled: for a 2d
   *  canvas a cancelled `contextlost` means "do not restore" (the opposite of WebGL), so the default is what we want. */
  private contextBack(): void { this.cacheStale = true; this.requestDraw(); }

  /** Releases what only the drawing needs: the backing store of the canvas, the offscreen cache, the hit grid, the hover, the frame and settle timers. The scene, the camera and the
   *  overlay stay, so resume() draws the same picture. */
  suspend(): void {
    if (this.suspended) return;
    this.settleMotion();
    this.suspended = true; this.ring = null; this.drawn = false;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    if (this.dprRaf) { cancelAnimationFrame(this.dprRaf); this.dprRaf = 0; }
    if (this.settleTimer) { clearTimeout(this.settleTimer); this.settleTimer = null; }
    if (this.cache) { this.cache.canvas.width = 0; this.cache.canvas.height = 0; this.cache = null; }
    this.grid = null; this.pointer = null; this.drag = null; this.ov = { ...this.ov, hover: -1 };
    this.canvas.width = 0; this.canvas.height = 0; this.dropped = true;
    this.canvas.setAttribute('data-suspended', '1');
  }
  /** The drawing comes back: the backing store at the current size, the hit grid, the cache on the first frame. */
  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    this.canvas.removeAttribute('data-suspended');
    if (this.scene) this.grid = new HitGrid(this.u, this.scene);
    this.cacheStale = true;
    this.measure();
    this.requestDraw();
  }

  dispose(): void {
    this.listeners.abort();
    this.observer.disconnect();
    this.dprQuery?.removeEventListener('change', this.onDpr);
    if (this.dprRaf) { cancelAnimationFrame(this.dprRaf); this.dprRaf = 0; }
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.move = null; this.releaseFade();
  }

  /** Sets the rule that gives the motion mode (Full, Reduced or Off; the switch is folded in), and the clock the animations run on (tests pass a fake one). The ring plays at Full only. */
  setMotion(fn: () => MapMotion, clock?: () => number): void { this.motion = fn; if (clock) this.clock = clock; }
  /** The camera cut to a followed system: one ring leaves its brackets. Nothing when animation is off, the map is suspended or hidden, or the system is not drawn. */
  followRing(idx: number): void {
    if (this.suspended || this.motion() !== 'full' || (typeof document !== 'undefined' && document.visibilityState === 'hidden') || !(idx >= 0)) return;
    this.ring = { t0: this.clock(), idx };
    this.requestDraw();
  }

  onHover(fn: (i: number, sx: number, sy: number) => void): void { this.hoverFn = fn; }
  /** Pins the hover ring on system `i` (the route menu is open on it): pointer moves and leaving do not change it. `null` releases it and the ring follows the pointer again. */
  holdHover(i: number | null): void {
    this.held = i;
    if (i !== null) { if (this.ov.hover !== i) { this.ov = { ...this.ov, hover: i }; this.requestDraw(); } return; }
    if (this.pointer) this.rehover();
    else if (this.ov.hover >= 0) { this.ov = { ...this.ov, hover: -1 }; this.requestDraw(); }
  }
  /** `mods` are the modifiers held at the press (a shortcut click is decided there, not at the release). */
  onPick(fn: (i: number, mods: ClickMods) => void): void { this.pickFn = fn; }
  /** Runs after every camera change (a pinned card follows its system). */
  onCamera(fn: () => void): void { this.cameraFn = fn; }
  /** The user moved the camera by hand (wheel or drag), not a fit, a resize or a call of ours. */
  onUserMove(fn: () => void): void { this.userMoveFn = fn; }

  show(s: Scene): void {
    const old = this.snapshotFor(true);   // Scene change: the picture the user sees now, taken before measure() can clear the canvas
    this.move = null;                 // a new scene replaces the camera: an ease in flight ends here, the fit below is the end state
    this.measure();   // the pane may have just been shown or resized: its size now, not on the next observer callback
    this.scene = s; this.grid = this.suspended ? null : new HitGrid(this.u, s);
    this.ov = { ...this.ov, hover: -1 };
    this.moved = false;
    this.cam = fit(s.bounds, this.cam.width, this.cam.height, this.cam.dpr);
    this.cacheStale = true;
    if (old) this.startFade(old, layerFadeMs(this.motion()), 'scene');
    this.changed();
  }
  /** Replaces the markers and routes; the hover is the canvas's own and stays. */
  setOverlay(ov: Overlay): void {
    if (sameOverlay(this.ov, ov)) return;   // a poll that repeats what is shown (the follow mark of an unchanged location) draws nothing: an idle map asks for no frame
    this.ov = { ...ov, hover: this.ov.hover };
    // The jump bridge network lives in the static cache (drawBridgeNet): a new list, or another set of bridge hops on the route, redraws the cache.
    const hops = [...bridgeHopsOnRoute(ov)].sort().join();
    if (ov.bridges !== this.netRef || hops !== this.netHops) { this.netRef = ov.bridges; this.netHops = hops; this.cacheStale = true; }
    // The areas live in the static cache too (under the gates): another set of sub-layer areas redraws it. The store keeps one object per sub-layer, so identity says "unchanged".
    const areas = ov.areas ?? [];
    if (areas.length !== this.areasShown.length || areas.some((a, k) => a !== this.areasShown[k])) {
      // The old picture fades into the new one when the SET of shown area sub-layers changes (by owner and layer id). A resend replaces the stored object (layers.ts setLayer)
      // and redraws the cache as before, but swaps values with no fade: a layer sent four times a second never becomes a fade loop.
      const keys = areas.map(a => `${a.owner}\u0000${a.layerId}`).sort().join('\u0001');
      const old = keys !== this.areaKeys ? this.snapshotFor() : null;
      this.areaKeys = keys; this.areasShown = areas; this.cacheStale = true;
      if (old) this.startFade(old, layerFadeMs(this.motion()), 'layer');
    }
    this.requestDraw();
  }
  /** A style whose colours differ fades; one that only carries a new motion level does not. */
  restyle(st: MapStyle): void {
    const old = sameColours(this.st, st) ? null : this.snapshotFor();
    this.st = st; this.cacheStale = true;
    if (old) this.startFade(old, layerFadeMs(this.motion()), 'style');
    this.requestDraw();
  }

  /**
   * Centres node `i`, zooming in so that names show if the scale is below that. At Full a near target is an ease of the camera (240 ms), any other change a cross-fade (180 ms),
   * Reduced a 120 ms cross-fade, Off a cut (motion.ts chooseMove, the strict thresholds). `ring`: the follow ring starts when the camera lands, or with the fade; Full only.
   */
  centreOn(i: number, opts: { ring?: boolean } = {}): void {
    const s = this.scene, c = this.cam;
    if (!s || !isDrawable(c) || !Number.isFinite(this.u.x2[i])) return;
    let scale = c.scale;
    if (s.medianNN > 0) scale = Math.max(scale, this.st.labelMin * 1.2 / s.medianNN);
    scale = Math.min(scale, c.fitScale * ZOOM_MAX);
    const to: Camera = { ...c, scale, tx: c.width / 2 - this.u.x2[i] * scale, ty: c.height / 2 + this.u.y2[i] * scale };
    const ring = opts.ring ? i : null;
    this.moved = true;
    const motion = this.motion(), same = to.scale === c.scale && to.tx === c.tx && to.ty === c.ty;
    const pending = this.fade !== null && this.fade.t0 === null;   // a fade of this very call (show() just ran): one cross-fade covers the scene change and the move
    if (pending) {   // one fade covers the scene change and the move: it takes the move's far-fade length, not the layer fade's
      this.cam = to; const ms = motion === 'full' ? DUR_2_MS : DUR_1_MS; this.fade!.dur = ms;
      const at = this.canvas.getAttribute('data-anim');   // the run the scene change announced keeps its count and now says the move's length
      if (at !== null && this.canvas.hasAttribute('data-probe')) this.canvas.setAttribute('data-anim', at.replace(/^(\d+ fade )\d+/, `$1${ms}`));
      if (ring !== null) this.fade!.ring = ring; this.endEase(); this.changed(); return;
    }
    if (motion === 'off' || same || !this.canShow()) { this.cutTo(to, ring); if (motion === 'off' && !same) this.announce('cut', 0, 'move'); return; }
    const a = viewOf(c), b = viewOf(to), pane = { width: c.width, height: c.height };
    const need = this.easeRect(a, b, 0), wide = this.easeRect(a, b, CACHE_MARGIN), s0 = Math.min(a.scale, b.scale), dpr = c.dpr;
    const wideSide = Math.max(Math.ceil((wide.x1 - wide.x0) * s0), Math.ceil((wide.y1 - wide.y0) * s0)) * dpr;
    const wideArea = Math.ceil((wide.x1 - wide.x0) * s0) * Math.ceil((wide.y1 - wide.y0) * s0) * dpr * dpr;
    const normalArea = (c.width + 2 * CACHE_MARGIN) * (c.height + 2 * CACHE_MARGIN) * dpr * dpr;
    const bridges = this.bridgesDrawn(), rebuildMs = this.rebuildCost();
    const m = chooseMove({ from: a, to: b, pane, bridgesOnScreen: bridges, lastRebuildMs: rebuildMs, sceneChanged: this.fade !== null, widenedSide: wideSide, widenedArea: wideArea, normalArea, motion });
    const inputs = { near: isNear(a, b, pane), zoom: b.scale / a.scale, bridges, rebuild: rebuildMs, area: wideArea, side: wideSide, fading: this.fade !== null };
    if (m.mode === 'ease') {
      this.releaseFade(); this.ring = null; this.landRing = null;
      if (this.settleTimer) { clearTimeout(this.settleTimer); this.settleTimer = null; }   // a settle armed by input just before must not mark the cache stale mid-ease
      this.move = { a, b, dur: m.ms, t0: null, ring, wide, s0 };
      // The cache the ease draws from: the one we have when it already covers the whole way at a scale within 2x, else a widened one, built before the first frame (frame() rebuilds
      // stale caches, and rebuild() builds the widened one while `move` is set).
      if (!this.covers(need, a.scale, b.scale)) this.cacheStale = true;
      this.announce('ease', m.ms, 'move', inputs);
      this.requestDraw();
      return;
    }
    if (m.mode === 'cut') { this.cutTo(to, ring); this.announce('cut', 0, 'move', inputs); return; }
    const old = this.snapshot();
    this.endEase();
    this.cam = to; this.cacheStale = true;
    this.startFade(old, m.ms, 'move', inputs);
    if (this.fade) this.fade.ring = ring;
    this.changed();
  }
  private cutTo(to: Camera, ring: number | null): void {
    this.endEase(); this.cam = to; this.changed();
    if (ring !== null) this.followRing(ring);
  }
  /** The world rectangle an ease from `a` to `b` shows: both centres plus half a pane at the smaller scale on every side; with `m` = the cache margin it is the board's widened `need`. */
  private easeRect(a: View, b: View, m: number): Rect {
    const c = this.cam;
    const ex = Math.max((c.width / 2 + m) / a.scale, (c.width / 2 + m) / b.scale), ey = Math.max((c.height / 2 + m) / a.scale, (c.height / 2 + m) / b.scale);
    return { x0: Math.min(a.cx, b.cx) - ex, x1: Math.max(a.cx, b.cx) + ex, y0: Math.min(a.cy, b.cy) - ey, y1: Math.max(a.cy, b.cy) + ey };
  }
  /** True when the cache we hold is current, built for this pane, holds what the ease shows (`need`, with no margin: a move inside the 64 px margin needs no new cache), and both ends of the ease are within 2x of its scale (so no frame of the ease rebuilds). */
  private covers(need: Rect, sa: number, sb: number): boolean {
    const k = this.cache, c = this.cam;
    if (!k || this.cacheStale || k.pane.w !== c.width || k.pane.h !== c.height || k.pane.dpr !== c.dpr) return false;
    const w = k.world, ks = k.cam.scale;
    const r = [sa / ks, sb / ks];
    return r.every(x => x <= 2 + EPS && x >= 0.5 - EPS) && need.x0 >= w.x0 - EPS && need.x1 <= w.x1 + EPS && need.y0 >= w.y0 - EPS && need.y1 <= w.y1 + EPS;
  }
  /** The larger of the last rebuild's own time and the draw time of the frame that rebuilt it. Without data-probe the first one is the recording time only and reads low. */
  private rebuildCost(): number {
    const seam = this.canvas.hasAttribute('data-probe') ? this.canvas.getAttribute('data-probe-rebuild-ms') : null;   // test seam: the forced raster of the probe would push slow machines over 32 ms
    if (seam !== null && seam.trim() !== '' && Number.isFinite(Number(seam))) return Number(seam);
    return Math.max(this.lastRebuildMs, this.rebuildFrameMs);
  }
  /** True when the user's jump bridge network is not empty and the scene draws at least one of its arcs (both ends in the scene): the motion rules ask for a cross-fade then, never an ease. */
  private bridgesDrawn(): boolean {
    const b = this.ov.bridges, s = this.scene;
    if (!b?.length || !s) return false;
    if (this.bridgeMemo?.b !== b || this.bridgeMemo.s !== s) this.bridgeMemo = { b, s, v: b.some(([x, y]) => sceneHas(s, x) && sceneHas(s, y)) };
    return this.bridgeMemo.v;
  }
  /** Something to animate from: motion is on, the map draws, a frame has drawn it, and the page is shown. */
  private canShow(): boolean {
    return this.motion() !== 'off' && !this.suspended && this.drawn && this.canvas.width > 0 && !(typeof document !== 'undefined' && document.visibilityState === 'hidden');
  }
  /** The bitmap a cross-fade starts from, or null (a cut): not while a fade waits for its first frame (it covers this change too), and not during an ease unless `overEase`
   *  (a layer or colour change inside an ease keeps the ease and cuts; a new scene replaces it). */
  private snapshotFor(overEase = false): HTMLCanvasElement | null {
    return this.canShow() && !(this.fade !== null && this.fade.t0 === null) && (overEase || this.move === null) ? this.snapshot() : null;
  }
  /** One offscreen bitmap of the canvas as it shows now (what the user sees, a running fade included). Released (width and height 0) when the fade ends. */
  private snapshot(): HTMLCanvasElement {
    const o = document.createElement('canvas');
    o.width = this.canvas.width; o.height = this.canvas.height;
    o.getContext('2d')!.drawImage(this.canvas, 0, 0);
    return o;
  }
  private startFade(old: HTMLCanvasElement | null, ms: number, src: string, inputs?: AnimInputs): void {
    if (!old) return;
    if (ms <= 0 || old.width !== this.canvas.width || old.height !== this.canvas.height) { old.width = 0; old.height = 0; return; }
    this.releaseFade();
    this.fade = { old, dur: ms, t0: null, ring: null, src };
    this.announce('fade', ms, src, inputs);
    this.requestDraw();
  }
  private releaseFade(): void { const f = this.fade; if (f) { f.old.width = 0; f.old.height = 0; this.fade = null; } }
  /** An ease ends where it stands (input) or is dropped (a cut replaces it). The wide cache is replaced by an exact rebuild on the next frame. */
  private endEase(): void { if (this.move) { this.move = null; this.cacheStale = true; } }
  /** Input, a resize or a scene ends every animation in the same frame: the ease where it stands, the fade and the ring at once. */
  private stopMotion(): void { this.endEase(); this.releaseFade(); this.ring = null; this.landRing = null; this.animEnd(); }
  /** Suspend, a hidden page and a resize: the ease ends at its end state (the camera the call asked for), the fade and the ring are dropped. */
  private settleMotion(): void {
    const e = this.move;
    if (e) { this.move = null; this.cam = camOf(this.cam, e.b); this.cacheStale = true; this.changed(); }
    this.releaseFade(); this.ring = null; this.landRing = null; this.animEnd();
  }
  private announce(mode: 'ease' | 'fade' | 'cut', ms: number, src: string, inp?: AnimInputs): void {
    if (mode !== 'cut') this.animating = true;   // a cut is no run: it has no end to report
    if (!this.canvas.hasAttribute('data-probe')) return;
    const i = inp ?? { near: false, zoom: 1, bridges: this.bridgesDrawn(), rebuild: this.rebuildCost(), area: 0, side: 0, fading: false };
    this.canvas.setAttribute('data-anim', `${++this.anims} ${mode} ${ms} near=${i.near ? 1 : 0} zoom=${+i.zoom.toFixed(3)} bridges=${i.bridges ? 1 : 0} rebuild=${+i.rebuild.toFixed(1)} area=${Math.round(i.area)} side=${Math.round(i.side)} fading=${i.fading ? 1 : 0} src=${src}`);
  }
  private animEnd(): void {
    if (!this.animating || this.move || this.fade) return;
    this.animating = false;
    if (this.canvas.hasAttribute('data-probe')) this.canvas.setAttribute('data-anim', `${this.anims} idle`);
  }

  /** Screen point (css px, canvas origin) of node `i`, or null when there is nothing drawable. */
  screenOf(i: number): [number, number] | null {
    if (!isDrawable(this.cam) || !Number.isFinite(this.u.x2[i])) return null;
    return toScreen(this.cam, this.u.x2[i], this.u.y2[i]);
  }
  /** True when node `i` is part of the scene on screen. */
  inScene(i: number): boolean {
    const s = this.scene; if (!s) return false;
    if (this.sceneSet?.s !== s) this.sceneSet = { s, set: new Set(s.nodes) };
    return this.sceneSet.set.has(i);
  }
  /** The boxes [x, y, w, h] of the node names and the stubs' neighbour names drawn now (css px, canvas origin); empty while labels are off. The character thumbnails keep clear of them. */
  nameBoxes(): [number, number, number, number][] {
    const s = this.scene, ctx = this.ctx;
    if (!s || !ctx || !isDrawable(this.cam) || !labelsVisible(s, this.cam.scale, this.st.labelMin)) return [];
    ctx.save();   // measuring sets the font: the live context keeps its own
    try { const r = dotRadiusNow(s, this.cam, this.st); return [...nodeNameBoxes(ctx, this.u, s, this.cam, this.st, r), ...stubNameBoxes(ctx, this.u, s, this.cam, this.st, r, this.linked)] as [number, number, number, number][]; } finally { ctx.restore(); }
  }
  /** The region links (pages/links-view.ts): their stubs leave the cached layer and are drawn on the overlay, each as long as its label needs. A change of the set rebuilds the
   *  cache; a change of the lengths only redraws the overlay. */
  setLinks(links: readonly Link[]): void {
    const o = this.links;
    if (links.length === o.length && links.every((l, k) => sameFields(l, o[k]))) return;   // the same links (an idle follow poll places the labels again): no frame
    const keys = new Set(links.map(l => stubKey(l.here, l.there)));
    if (keys.size !== this.linked.size || [...keys].some(k => !this.linked.has(k))) { this.linked = keys; this.cacheStale = true; }
    this.links = links;
    this.requestDraw();
  }
  /** What a region link label keeps clear of now (draw.ts linkRoom): boxes and names [x, y, w, h] and the canvas stubs' lines, css px, canvas origin. */
  linkRoom(): LinkRoom {
    const s = this.scene, ctx = this.ctx;
    if (!s || !ctx || !isDrawable(this.cam)) return { boxes: [], names: [], lines: [], labels: false };
    ctx.save();
    try { return linkRoom(ctx, this.u, s, this.cam, this.st, this.ov, this.linked); } finally { ctx.restore(); }
  }
  get size(): { width: number; height: number } { return { width: this.cam.width, height: this.cam.height }; }

  // ---- size ----------------------------------------------------------------------------------------------------------------

  private watchDpr(): void {
    this.dprQuery?.removeEventListener('change', this.onDpr);
    this.watchedDpr = window.devicePixelRatio;
    this.dprQuery = typeof matchMedia === 'function' ? matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`) : null;
    this.dprQuery?.addEventListener('change', this.onDpr);
  }

  private measure(): void {
    const r = this.canvas.getBoundingClientRect();
    const width = Math.max(0, r.width), height = Math.max(0, r.height), dpr = window.devicePixelRatio || 1;
    let c = this.cam;
    if (this.suspended) return;
    if (width === c.width && height === c.height && dpr === c.dpr && !this.dropped) return;
    this.dropped = false;
    // The backing store is cleared below and the pane has another size: an ease ends at its end state and a move or scene fade is dropped. A LAYER fade keeps running (the legend bar
    // that comes with the first area layer shrinks the pane):
    // Only while the dpr is the same and the backing store does not grow: the bitmap is drawn top-left at its own size, so a dpr change would scale it wrong and a bigger pane would show a hard edge.
    const keepFade = this.fade !== null && this.fade.src === 'layer' && dpr === c.dpr && Math.round(width * dpr) <= this.fade.old.width && Math.round(height * dpr) <= this.fade.old.height;
    if (this.move || (this.fade && !keepFade)) { this.settleMotion(); c = this.cam; }
    this.canvas.width = Math.round(width * dpr); this.canvas.height = Math.round(height * dpr);   // sets the backing store; it also clears it
    const s = this.scene;
    if (!s) this.cam = { ...c, width, height, dpr };
    else if (!this.moved || !(c.scale > 0)) this.cam = fit(s.bounds, width, height, dpr);
    else {
      // Keep the world centre and the scale; only the fit scale (and with it the zoom limits) follows the new size.
      const f = fit(s.bounds, width, height, dpr);
      this.cam = zoomAt({ ...resize(c, width, height, dpr), fitScale: f.fitScale }, width / 2, height / 2, 1);
    }
    this.cacheStale = true;
    this.changed();
  }

  // ---- camera and hit-testing ----------------------------------------------------------------------------------------------

  private changed(): void {
    const c = this.cam;
    this.canvas.setAttribute('data-camera', `${+c.scale.toPrecision(10)} ${+c.tx.toFixed(3)} ${+c.ty.toFixed(3)}`);
    this.requestDraw();
    this.cameraFn?.();
    if (this.pointer && !this.drag) this.rehover();
  }

  /** The nearest node within HIT_PX of a screen point, or -1. isDrawable first: toWorld and nearest are unguarded at scale 0. */
  private hitAt(sx: number, sy: number): number {
    const c = this.cam;
    if (!this.grid || !isDrawable(c)) return -1;
    const [wx, wy] = toWorld(c, sx, sy);
    return this.grid.nearest(wx, wy, HIT_PX / c.scale);
  }
  /** The nearest node within the hit radius of a screen point (css px, canvas origin), or -1: the right press finds its system here, with no pointer move before it. */
  hitTest(sx: number, sy: number): number { return this.hitAt(sx, sy); }
  private point(e: MouseEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  private rehover(): void { if (this.pointer) this.setHover(this.hitAt(this.pointer.x, this.pointer.y), this.pointer.x, this.pointer.y); }
  private held: number | null = null;
  private setHover(i: number, sx: number, sy: number): void {
    if (this.held !== null) return;
    if (i === this.ov.hover && i < 0) return;
    const changed = i !== this.ov.hover;
    this.ov = { ...this.ov, hover: i };
    if (changed) this.requestDraw();
    this.hoverFn?.(i, sx, sy);
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    if (!isDrawable(this.cam)) return;
    const p = this.point(e), unit = e.deltaMode === 1 ? 16 : 1;
    this.stopMotion();   // input wins: an ease stands where it is, a fade is dropped, in this frame
    this.cam = zoomAt(this.cam, p.x, p.y, Math.exp(-e.deltaY * unit * 0.0015)); this.moved = true; this.pointer = p; this.userMoveFn?.();
    this.armSettle(ZOOM_SETTLE_MS);
    this.changed();
  }
  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const p = this.point(e);
    this.drag = { x: p.x, y: p.y, moved: false, mods: { ctrl: !!e.ctrlKey, shift: !!e.shiftKey, alt: !!e.altKey, meta: !!e.metaKey, button: e.button } };
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer is not capturable */ }
  }
  private onMove(e: PointerEvent): void {
    if (this.drag && e.buttons === 0) this.drag = null;   // the button went up where this page saw no pointerup: a move with no button down is a hover, never a pan
    const p = this.point(e), d = this.drag;
    if (!d) { this.pointer = p; this.setHover(this.hitAt(p.x, p.y), p.x, p.y); return; }
    if (!d.moved && Math.hypot(p.x - d.x, p.y - d.y) < DRAG_PX) return;
    if (!d.moved) this.setHover(-1, p.x, p.y);
    const dx = p.x - d.x, dy = p.y - d.y;
    d.moved = true; d.x = p.x; d.y = p.y;
    if (!isDrawable(this.cam)) return;
    this.stopMotion(); this.cam = pan(this.cam, dx, dy); this.moved = true; this.userMoveFn?.();
    this.armSettle(PAN_SETTLE_MS);
    this.changed();
  }
  private onUp(e: PointerEvent): void {
    const d = this.drag; this.drag = null;
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
    if (!d) return;
    const p = this.point(e);
    this.pointer = p;
    if (!d.moved) { const i = this.hitAt(p.x, p.y); this.pickFn?.(i, d.mods); }
    else this.rehover();
  }

  // ---- drawing -------------------------------------------------------------------------------------------------------------

  private requestDraw(): void { if (!this.suspended && !this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.frame(); }); }

  /** After the last pan or zoom step the cache is rebuilt exactly (and re-centred). */
  private armSettle(ms: number): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    if (this.suspended) return;
    this.settleTimer = setTimeout(() => { this.settleTimer = null; this.cacheStale = true; this.requestDraw(); }, ms);
  }

  private rebuild(): void {
    const s = this.scene!, c = this.cam, m = CACHE_MARGIN, e = this.move;
    const t0 = performance.now();
    // Normal: the pane plus the margin on every side, drawn at the camera. During an ease: the widened rectangle of the whole way, drawn at the smaller scale (the scaled blit covers
    // the ratio up to 2: soft for a few frames, exact after the landing's rebuild).
    let cam0: Camera = c, ox = -m, oy = -m, w = c.width + 2 * m, h = c.height + 2 * m;
    if (e) {
      cam0 = { ...c, scale: e.s0, tx: -e.wide.x0 * e.s0, ty: e.wide.y1 * e.s0 };
      ox = 0; oy = 0; w = Math.ceil((e.wide.x1 - e.wide.x0) * e.s0); h = Math.ceil((e.wide.y1 - e.wide.y0) * e.s0);
    }
    let k = this.cache;
    if (!k) {
      k = { canvas: document.createElement('canvas'), cam: cam0, ox, oy, w, h, world: world(cam0, ox, oy, w, h), pane: { w: c.width, h: c.height, dpr: c.dpr } }; this.cache = k;
      k.canvas.addEventListener('contextrestored', () => this.contextBack(), { signal: this.listeners.signal });
    }
    const pw = Math.round(w * c.dpr), ph = Math.round(h * c.dpr);
    if (k.canvas.width !== pw || k.canvas.height !== ph) { k.canvas.width = pw; k.canvas.height = ph; }
    const cctx = k.canvas.getContext('2d')!;
    const cc = { ...cam0, tx: cam0.tx - ox, ty: cam0.ty - oy, width: w, height: h };
    drawStatic(cctx, this.u, s, cc, this.st, this.linked, this.ov.areas);
    drawBridgeNet(cctx, this.u, s, cc, this.st, this.ov);
    // Canvas 2D records first and rasters later: the time above is recording only. With data-probe on the canvas (the headless measurement sets it) a 1 px readback
    // forces the work: on a software canvas the raster (main-thread work, as the spike's timing did), on a hardware canvas a GPU flush and sync (pipeline latency, not main-thread cost).
    // Never set in normal use (a readback can move a GPU canvas to software).
    if (this.canvas.hasAttribute('data-probe')) cctx.getImageData(0, 0, 1, 1);
    Object.assign(k, { cam: cam0, ox, oy, w, h, world: world(cam0, ox, oy, w, h), pane: { w: c.width, h: c.height, dpr: c.dpr } });
    this.cacheStale = false;
    this.rebuilds++;
    this.lastRebuildMs = performance.now() - t0;
    this.canvas.setAttribute('data-rebuild', `${this.rebuilds} ${this.lastRebuildMs.toFixed(1)}`);
  }

  private frame(): void {
    const t0 = performance.now();
    const ctx = this.ctx, s = this.scene;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.st.colors['--map-ground'];
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (!s || !isDrawable(this.cam)) { this.settleMotion(); this.lastDrawMs = performance.now() - t0; return; }
    this.stepEase();
    const c = this.cam;

    const m = CACHE_MARGIN, before = this.rebuilds, easing = this.move !== null;
    let k = this.cache;
    // Rebuild now when: no cache or a stale one, the scale is far from the cache's, or a pan went past the margin. While an ease runs the cache is the widened one and the four
    // checks read it for what it is: it was built for this pane size (not "its camera has the pane's size"), the ratio stays inside [0.5, 2] by the motion rule (a hair of float
    // tolerance), the view must lie inside its world rectangle (not the 64 px margin), and no settle timer is armed: the landing marks the cache stale once.
    if (!k || this.cacheStale || k.cam.dpr !== c.dpr || k.pane.w !== c.width || k.pane.h !== c.height) { this.rebuild(); k = this.cache!; }
    else {
      const ratio = c.scale / k.cam.scale, tol = easing ? EPS : 0;
      if (ratio > 2 + tol || ratio < 0.5 - tol) { this.rebuild(); k = this.cache!; }
      else if (ratio !== 1 && this.drag?.moved) { this.rebuild(); k = this.cache!; }   // a drag after a zoom: no blurry bitmap with blank strips
      else if (easing) { if (!this.viewInside(k)) { this.rebuild(); k = this.cache!; } }
      else if (ratio === 1 && (Math.abs(c.tx - k.cam.tx) > m || Math.abs(c.ty - k.cam.ty) > m)) { this.rebuild(); k = this.cache!; }
    }
    const rebuilt = this.rebuilds !== before;
    const now = this.clock();
    // The ease and the fade start their clocks on the first frame drawn after the rebuild: a slow rebuild never eats their time, and until then the old picture stays.
    if (this.move && this.move.t0 === null) this.move.t0 = now;
    if (this.landRing !== null) { this.followRing(this.landRing); this.landRing = null; }   // the landing's exact rebuild is done: the ring leaves now
    if (this.fade && this.fade.t0 === null) { this.fade.t0 = now; if (this.fade.ring !== null) this.followRing(this.fade.ring); }
    const kc = k.cam, ratio = c.scale / kc.scale;
    if (!easing) {
      if (ratio === 1 && (c.tx !== kc.tx || c.ty !== kc.ty)) this.armSettleIfIdle(PAN_SETTLE_MS);
      else if (ratio !== 1) this.armSettleIfIdle(ZOOM_SETTLE_MS);
    }
    // Where the cache lands: its css origin maps through the camera change; a normal cache's is (-margin, -margin), at ratio 1 a whole-pixel offset.
    const x0 = (k.ox - kc.tx) * ratio + c.tx, y0 = (k.oy - kc.ty) * ratio + c.ty;
    const w = k.w * ratio, h = k.h * ratio;
    if (ratio === 1) ctx.drawImage(k.canvas, Math.round(x0 * c.dpr), Math.round(y0 * c.dpr));
    else ctx.drawImage(k.canvas, x0 * c.dpr, y0 * c.dpr, w * c.dpr, h * c.dpr);
    this.drawFade(ctx, now);
    const rings = drawOverlay(ctx, this.u, s, c, this.st, this.ov.bridges ? { ...this.ov, bridges: null } : this.ov, this.links);
    this.drawRing(ctx, s, c);
    if (this.canvas.hasAttribute('data-probe')) {
      const r0 = performance.now();
      ctx.getImageData(0, 0, 1, 1);   // measurement only: software canvas = forces the raster, hardware canvas = forces a GPU flush and sync; the readback is field 4, so the recording work is field 2 minus field 4
      const t1 = performance.now();
      if (!rebuilt) this.canvas.setAttribute('data-frame', `${++this.frames} ${(t1 - t0).toFixed(1)} ${rings} ${(t1 - r0).toFixed(1)}`);   // count, draw ms (readback included), marker rings drawn, the readback's own ms (draw work without it = field 2 minus field 4)
    }
    this.drawn = true;
    if (this.move || this.fade) this.requestDraw(); else this.animEnd();   // every animation has an end time: the loop asks for the next frame only while one runs
    this.lastDrawMs = performance.now() - t0;
    if (rebuilt) this.rebuildFrameMs = this.lastDrawMs;   // strict: the draw time of the whole frame that rebuilt (blit, fade and overlay included)
  }
  /** The ease's camera for this frame; at its end time the camera lands on the exact target, the cache is marked stale once (the exact rebuild), and a pending ring starts. */
  private stepEase(): void {
    const e = this.move;
    if (!e || e.t0 === null) return;
    const k = (this.clock() - e.t0) / e.dur;
    if (k >= 1) {
      this.move = null; this.cam = camOf(this.cam, e.b); this.cacheStale = true;
      this.landRing = e.ring;
    } else this.cam = camOf(this.cam, interpolate(e.a, e.b, easeInOutCubic(k)));
    this.camMoved();
  }
  /** Like changed() for a camera the frame loop moved itself: the data attribute, the pinned card and the hover follow; the frame being drawn is the request. */
  private camMoved(): void {
    const c = this.cam;
    this.canvas.setAttribute('data-camera', `${+c.scale.toPrecision(10)} ${+c.tx.toFixed(3)} ${+c.ty.toFixed(3)}`);
    this.cameraFn?.();
    if (this.pointer && !this.drag) this.rehover();
  }
  /** The view (no margin) lies inside the cache's world rectangle: the ease's replacement for the 64 px margin test. */
  private viewInside(k: StaticCache): boolean {
    const v = world(this.cam, 0, 0, this.cam.width, this.cam.height), w = k.world;
    return v.x0 >= w.x0 - EPS && v.x1 <= w.x1 + EPS && v.y0 >= w.y0 - EPS && v.y1 <= w.y1 + EPS;
  }
  /** The old picture over the new frames at alpha 1 - k; at its end time it is released (width and height 0) and nothing more is drawn. */
  private drawFade(ctx: CanvasRenderingContext2D, now: number): void {
    const f = this.fade;
    if (!f || f.t0 === null) return;
    const k = (now - f.t0) / f.dur;
    if (k >= 1) { this.releaseFade(); return; }
    ctx.globalAlpha = 1 - Math.max(0, k); ctx.drawImage(f.old, 0, 0); ctx.globalAlpha = 1;
  }
  /** The follow ring, on top of the overlay. It ends at its end time (that frame draws none) and asks for the next frame only while it runs. */
  private drawRing(ctx: CanvasRenderingContext2D, s: Scene, c: Camera): void {
    const g = this.ring;
    if (!g) return;
    const k = (this.clock() - g.t0) / RING_MS;
    if (k >= 1 || !sceneHas(s, g.idx) || !Number.isFinite(this.u.x2[g.idx])) { this.ring = null; return; }
    const [x, y] = toScreen(c, this.u.x2[g.idx], this.u.y2[g.idx]), { r, a } = ringAt(k);
    ctx.save();
    ctx.lineWidth = 2; ctx.globalAlpha = a; ctx.strokeStyle = this.st.colors['--map-label'];
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    this.requestDraw();
  }
  private armSettleIfIdle(ms: number): void { if (!this.settleTimer) this.armSettle(ms); }
}
