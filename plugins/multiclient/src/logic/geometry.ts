// Window geometry. Pure functions over DIP rectangles in virtual-screen space (coordinates may be negative).
// Rounding rule: every returned rect has integer fields, made with Math.round (half up: x.5 -> x+1, -x.5 -> -x).
// Bad input (NaN, Infinity, a zero-size display, no displays) never throws and never yields NaN: the input rect comes back unchanged
// (placeOnDisplay returns null). The host refuses a whole setBounds batch when one rect is off-display or a slot exceeds its window,
// so fitToDisplays and zoomRect guarantee those two properties.
import { LIMITS } from './limits.js';
import type { Anchor9, DisplayLite, Rect, Size } from './types.js';

const DEFAULT_SNAP = 12;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const validRect = (r: Rect): boolean => num(r.x) && num(r.y) && num(r.width) && num(r.height) && r.width > 0 && r.height > 0;
const validDisplay = (d: DisplayLite): boolean => d !== null && typeof d === 'object' && validRect(d.bounds);
const validSize = (s: Size): boolean => num(s.width) && num(s.height) && s.width > 0 && s.height > 0;
const round = (r: Rect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
/** Clamp that tolerates lo > hi (the span is smaller than the item): the low edge wins. */
const clampPos = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi));
const fx = (a: Anchor9): number => (a === 'tl' || a === 'l' || a === 'bl' ? 0 : a === 'tr' || a === 'r' || a === 'br' ? 1 : 0.5);
const fy = (a: Anchor9): number => (a === 'tl' || a === 't' || a === 'tr' ? 0 : a === 'bl' || a === 'b' || a === 'br' ? 1 : 0.5);

/** Distance from a point to a rect (0 inside). */
function distToRect(px: number, py: number, b: Rect): number {
  const dx = Math.max(b.x - px, 0, px - (b.x + b.width));
  const dy = Math.max(b.y - py, 0, py - (b.y + b.height));
  return Math.hypot(dx, dy);
}

/** The display whose bounds are nearest to the centre of `r` (the one containing it, if any); the first on a tie. */
function nearestDisplay(r: Rect, displays: readonly DisplayLite[]): DisplayLite | null {
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  let best: DisplayLite | null = null, bestD = Infinity;
  for (const d of displays) {
    if (!validDisplay(d)) continue;
    const dist = distToRect(cx, cy, d.bounds);
    if (dist < bestD) { best = d; bestD = dist; }
  }
  return best;
}

/** Overflow of the span [pos, pos+len] outside [lo, hi]. */
const overflow = (pos: number, len: number, lo: number, hi: number): number => Math.max(0, lo - pos) + Math.max(0, pos + len - hi);

/** Best shift for one axis: the smallest |delta| within `threshold` that aligns an edge of the span to a candidate edge
 *  (low-to-any and high-to-any pairings) and does not increase the overflow outside [lo, hi]. 0 when nothing qualifies. */
function snapAxis(pos: number, len: number, edges: readonly number[], threshold: number, lo: number, hi: number): number {
  const before = overflow(pos, len, lo, hi);
  let best = 0, bestAbs = Infinity, bestEdge = Infinity;
  for (const e of edges) {
    for (const d of [e - pos, e - (pos + len)]) {
      const a = Math.abs(d);
      if (a > threshold || a > bestAbs || (a === bestAbs && e >= bestEdge)) continue; // ties: the smaller edge value, whatever the order of `edges`
      if (overflow(pos + d, len, lo, hi) > before) continue;
      best = d; bestAbs = a; bestEdge = e;
    }
  }
  return best;
}

/** Snaps each axis independently to the nearest thumbnail or display edge within `threshold` DIP (default 12).
 *  Never pushes a rect further off its display. The CALLER must leave the dragged overlay itself out of `others` (its pre-drag rect never equals the moved `r`);
 *  a rect equal to `r` is ignored only as a convenience. Ties between equally near edges go to the smaller edge value, independent of the order of `others`. */
export function snap(r: Rect, others: Rect[], displays: DisplayLite[], threshold: number = DEFAULT_SNAP): Rect {
  if (!validRect(r)) return r;
  const t = num(threshold) ? threshold : DEFAULT_SNAP;
  const cur = round(r);
  const d = nearestDisplay(cur, displays);
  if (d === null) return cur;
  const xs: number[] = [], ys: number[] = [];
  for (const o of others) {
    if (!validRect(o)) continue;
    const q = round(o);
    if (q.x === cur.x && q.y === cur.y && q.width === cur.width && q.height === cur.height) continue;
    xs.push(q.x, q.x + q.width);
    ys.push(q.y, q.y + q.height);
  }
  for (const k of displays) {
    if (!validDisplay(k)) continue;
    xs.push(k.bounds.x, k.bounds.x + k.bounds.width);
    ys.push(k.bounds.y, k.bounds.y + k.bounds.height);
  }
  const b = d.bounds;
  const dx = snapAxis(cur.x, cur.width, xs, t, b.x, b.x + b.width);
  const dy = snapAxis(cur.y, cur.height, ys, t, b.y, b.y + b.height);
  return round({ x: cur.x + dx, y: cur.y + dy, width: cur.width, height: cur.height });
}

/** Moves `want` fully onto the display under `pointer` (bounds are half-open: the right and bottom edges belong to the next display).
 *  null when the pointer is on no display, `want` is larger than that display, or any input is bad. */
export function placeOnDisplay(want: Rect, pointer: { x: number; y: number }, displays: DisplayLite[]): Rect | null {
  if (!validRect(want)) return null;
  const w0 = round(want);
  // Already fully on some display: nothing to place, whatever the pointer says (the fixture's rule).
  if (displays.some((k) => validDisplay(k) && w0.x >= k.bounds.x && w0.y >= k.bounds.y && w0.x + w0.width <= k.bounds.x + k.bounds.width && w0.y + w0.height <= k.bounds.y + k.bounds.height)) return w0;
  if (!num(pointer.x) || !num(pointer.y)) return null;
  const d = displays.find((k) => validDisplay(k) && pointer.x >= k.bounds.x && pointer.x < k.bounds.x + k.bounds.width && pointer.y >= k.bounds.y && pointer.y < k.bounds.y + k.bounds.height);
  if (d === undefined) return null;
  const w = Math.round(want.width), h = Math.round(want.height), b = d.bounds;
  if (w > b.width || h > b.height) return null;
  return { x: clamp(Math.round(want.x), b.x, b.x + b.width - w), y: clamp(Math.round(want.y), b.y, b.y + b.height - h), width: w, height: h };
}

/** Brings `r` onto the display nearest to its centre: shrunk keeping aspect when larger than the display (never below LIMITS.sizeMin),
 *  If aspect-keeping still leaves it larger than a display that has room for sizeMin on both axes, aspect is given up: each axis is clamped on its own
 *  to [sizeMin, display size], so the rect always fits such a display (the host refuses a whole batch otherwise). Then slid fully inside (a display smaller than sizeMin keeps sizeMin, so the rect may exceed it, with its top-left on the display).
 *  The display is the nearest by distance from the rect's centre to the display rectangle (0 when the centre is on it). A rect already on a display is unchanged. */
export function fitToDisplays(r: Rect, displays: DisplayLite[]): Rect {
  if (!validRect(r)) return r;
  const d = nearestDisplay(r, displays);
  if (d === null) return r;
  const b = d.bounds, cur = round(r);
  let s = Math.min(1, b.width / cur.width, b.height / cur.height);
  s = Math.max(s, LIMITS.sizeMin.width / cur.width, LIMITS.sizeMin.height / cur.height); // sizeMin wins over the display
  const w = s < 1 ? Math.max(Math.round(cur.width * s), LIMITS.sizeMin.width) : cur.width;
  const h = s < 1 ? Math.max(Math.round(cur.height * s), LIMITS.sizeMin.height) : cur.height;
  if ((w > b.width || h > b.height) && b.width >= LIMITS.sizeMin.width && b.height >= LIMITS.sizeMin.height) {
    const cw = clamp(cur.width, LIMITS.sizeMin.width, b.width), ch = clamp(cur.height, LIMITS.sizeMin.height, b.height);
    return { x: clampPos(cur.x, b.x, b.x + b.width - cw), y: clampPos(cur.y, b.y, b.y + b.height - ch), width: cw, height: ch };
  }
  return { x: clampPos(cur.x, b.x, b.x + b.width - w), y: clampPos(cur.y, b.y, b.y + b.height - h), width: w, height: h };
}

/** Scale factor range [lo, hi] that keeps a w0 x h0 rect within sizeMin..sizeMax. */
function limits(w0: number, h0: number): { lo: number; hi: number } {
  const lo = Math.max(LIMITS.sizeMin.width / w0, LIMITS.sizeMin.height / h0);
  const hi = Math.min(LIMITS.sizeMax.width / w0, LIMITS.sizeMax.height / h0);
  return { lo, hi: Math.max(hi, lo) };
}
const clampSize = (w: number, h: number): Size => ({
  width: clamp(Math.round(w), LIMITS.sizeMin.width, LIMITS.sizeMax.width),
  height: clamp(Math.round(h), LIMITS.sizeMin.height, LIMITS.sizeMax.height),
});

/** Scales `r` by `factor`, keeping aspect and sizeMin..sizeMax; the point of `r` named by `anchor` stays where it is. */
export function resizeBy(r: Rect, factor: number, anchor: Anchor9): Rect {
  if (!validRect(r) || !num(factor) || factor <= 0) return r;
  const { lo, hi } = limits(r.width, r.height);
  const f = clamp(factor, lo, hi);
  const s = clampSize(r.width * f, r.height * f);
  return { x: Math.round(r.x + r.width * fx(anchor) - s.width * fx(anchor)), y: Math.round(r.y + r.height * fy(anchor) - s.height * fy(anchor)), width: s.width, height: s.height };
}

/** Drags the bottom-right handle by (dx, dy); the top-left corner stays. With keepAspect the axis with the larger relative change leads. Clamped to sizeMin..sizeMax. */
export function resizeHandle(r: Rect, dx: number, dy: number, keepAspect: boolean): Rect {
  if (!validRect(r) || !num(dx) || !num(dy)) return r;
  const w = r.width + dx, h = r.height + dy;
  let s: Size;
  if (keepAspect) {
    const f = Math.abs(dx / r.width) >= Math.abs(dy / r.height) ? w / r.width : h / r.height;
    const { lo, hi } = limits(r.width, r.height);
    const c = clamp(f, lo, hi);
    s = clampSize(r.width * c, r.height * c);
  } else s = clampSize(w, h);
  return { x: Math.round(r.x), y: Math.round(r.y), width: s.width, height: s.height };
}

/** The hover-zoomed rect: `r` scaled by `factor` keeping aspect, never larger than `windowSize` (a slot above its window's size is refused by the host)
 *  nor than `display`, positioned so the `anchor` point stays put, then slid inside `display`. */
export function zoomRect(r: Rect, factor: number, anchor: Anchor9, windowSize: Size, display: Rect): Rect {
  if (!validRect(r) || !num(factor) || factor <= 0 || !validSize(windowSize) || !validRect(display)) return r;
  const capW = Math.floor(Math.min(windowSize.width, display.width)), capH = Math.floor(Math.min(windowSize.height, display.height));
  const f = Math.min(factor, capW / r.width, capH / r.height);
  const w = Math.max(1, Math.min(Math.round(r.width * f), capW)), h = Math.max(1, Math.min(Math.round(r.height * f), capH));
  const x = r.x + r.width * fx(anchor) - w * fx(anchor), y = r.y + r.height * fy(anchor) - h * fy(anchor);
  return { x: clampPos(Math.round(x), display.x, display.x + display.width - w), y: clampPos(Math.round(y), display.y, display.y + display.height - h), width: w, height: h };
}

/** The live-thumbnail slot inside an overlay: the overlay minus the label band, along the bottom (default) or the top (`at: 'top'`, the slot then starts below the band).
 *  Negative or non-finite chrome counts as 0; the slot never has a negative size. */
export function slotRect(overlay: Size, chrome: { label: number; at?: 'top' | 'bottom' }): Rect {
  if (!num(overlay.width) || !num(overlay.height)) return { x: 0, y: 0, width: 0, height: 0 };
  const w = Math.max(0, Math.round(overlay.width)), h = Math.max(0, Math.round(overlay.height));
  const l = num(chrome.label) ? Math.max(0, Math.round(chrome.label)) : 0;
  const top = chrome.at === 'top' ? l : 0;
  return { x: 0, y: Math.min(top, h), width: w, height: Math.max(0, h - l) };
}
