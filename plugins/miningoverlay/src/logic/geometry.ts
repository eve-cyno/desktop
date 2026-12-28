// Where the overlay window goes (plan "Overlay window"). Pure: no DOM, no host. The chosen display's work area, the corner and offset of
// the settings, the width of the settings and the height the overlay page measured; the result is clamped inside the work area and to
// the host's overlay size range. The reverse (a dragged rect as a corner and offsets) and the choice of the display a saved spot
// belongs to live here too.
import type { Anchor } from './settings.js';

export interface Rect { x: number; y: number; width: number; height: number }

/** The host's overlay size range (`overlays.setBounds`): 32x18 to 4096x4096. */
export const HOST_SIZE = Object.freeze({ minW: 32, minH: 18, maxW: 4096, maxH: 4096 });
/** The width range of the board's Width field. */
const WIDTH: readonly [number, number] = [340, 560];

export interface Place {
  readonly anchor: Anchor;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly widthPx: number;
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(Math.max(n, lo), Math.max(lo, hi));
const whole = (n: number, d: number): number => (Number.isFinite(n) ? Math.round(n) : d);

/**
 * The window rectangle for `place`, `contentH` px of content and the work area `wa`. A bottom anchor measures its offset to the bottom
 * edge, so the top edge moves up as the content grows. Every number is a whole number; a bad content height reads as the minimum.
 */
export function placeOverlay(place: Place, contentH: number, wa: Rect): Rect {
  const ax = whole(wa.x, 0), ay = whole(wa.y, 0), aw = Math.max(1, whole(wa.width, HOST_SIZE.minW)), ah = Math.max(1, whole(wa.height, HOST_SIZE.minH));
  const width = clamp(clamp(whole(place.widthPx, WIDTH[0]), WIDTH[0], WIDTH[1]), HOST_SIZE.minW, Math.min(aw, HOST_SIZE.maxW));
  const height = clamp(whole(contentH, HOST_SIZE.minH), HOST_SIZE.minH, Math.min(ah, HOST_SIZE.maxH));
  const ox = Math.max(0, whole(place.offsetX, 0)), oy = Math.max(0, whole(place.offsetY, 0));
  const left = place.anchor === 'tl' || place.anchor === 'bl', top = place.anchor === 'tl' || place.anchor === 'tr';
  const x = left ? ax + ox : ax + aw - ox - width;
  const y = top ? ay + oy : ay + ah - oy - height;
  return { x: clamp(x, ax, ax + aw - width), y: clamp(y, ay, ay + ah - height), width, height };
}

/** The display a spot belongs to, as saved: the host's display id and its bounds. */
export interface DisplayRef { readonly id: number; readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** What `pickDisplay` needs of a display (the host's `DisplayInfo` has it). */
export interface DisplayLike { readonly id: number; readonly bounds: Rect; readonly primary: boolean }

/** The offset range of the settings (0-8192 px). */
const OFFSET_MAX = 8192;

/**
 * The corner and offsets of `rect` in the work area `wa`: the corner is the quadrant the rect's centre lies in, the offsets are measured
 * from that corner (whole, 0-8192) and the width is the rect's (whole, 340-560). For every rect inside `wa` with a width of 340-560,
 * `placeOverlay(toPlace(r, wa), r.height, wa)` is `r`.
 */
export function toPlace(rect: Rect, wa: Rect): Place {
  const left = rect.x + rect.width / 2 < wa.x + wa.width / 2, top = rect.y + rect.height / 2 < wa.y + wa.height / 2;
  const off = (n: number): number => clamp(whole(n, 0), 0, OFFSET_MAX);
  const widthPx = clamp(whole(rect.width, WIDTH[0]), WIDTH[0], WIDTH[1]);
  return {
    anchor: top ? (left ? 'tl' : 'tr') : (left ? 'bl' : 'br'),
    offsetX: off(left ? rect.x - wa.x : wa.x + wa.width - rect.x - rect.width),
    offsetY: off(top ? rect.y - wa.y : wa.y + wa.height - rect.y - rect.height),
    widthPx,
  };
}

const sameBounds = (s: DisplayRef, b: Rect): boolean => s.x === b.x && s.y === b.y && s.width === b.width && s.height === b.height;

/**
 * The display a saved spot belongs to: the one with the same id and bounds, else the same id, else the same bounds, else the primary
 * display, else the first. `null` (no display saved) is the primary display. Undefined only for an empty list.
 */
export function pickDisplay<T extends DisplayLike>(saved: DisplayRef | null, displays: readonly T[]): T | undefined {
  if (saved) {
    const found = displays.find((d) => d.id === saved.id && sameBounds(saved, d.bounds))
      ?? displays.find((d) => d.id === saved.id)
      ?? displays.find((d) => sameBounds(saved, d.bounds));
    if (found) return found;
  }
  return displays.find((d) => d.primary) ?? displays[0];
}
