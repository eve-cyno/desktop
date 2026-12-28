// Overlay geometry (pure, no Electron): size and position rules, restoring a saved position, and moving a window back onto a
// display that still exists. All rectangles are DIP in virtual-screen coordinates, like the window list.
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import { coded } from './errors';

export const OVERLAY_MIN = { width: 32, height: 18 } as const;
export const OVERLAY_MAX_SIDE = 4096;
/** A rectangle counts as visible when it overlaps a display's work area by at least this much on both axes. */
export const MIN_VISIBLE = 16;
/** Restoring a saved spot and relocating after a display change need this share of the overlay's area on one display. */
export const MIN_SHARE = 0.5;
export const DEFAULT_OVERLAY = { width: 384, height: 216 } as const;
export const MAX_OVERLAYS = 64;
export const MAX_SAVED_KEYS = 256;
export const MAX_BATCH = 64;
const MAX_COORD = 1_000_000; // far beyond any virtual screen: keeps the arithmetic exact
const FALLBACK_WORK: Rect = { x: 0, y: 0, width: 1920, height: 1080 };

const bad = (msg: string) => coded('bad_params', msg);

/** A well-formed rect with a legal size, rounded to whole DIP; null for anything else (no position check). */
export function cleanRect(r: unknown): Rect | null {
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return null;
  const o = r as Record<string, unknown>;
  const n: number[] = [];
  for (const k of ['x', 'y', 'width', 'height']) {
    const v = o[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > MAX_COORD) return null;
    n.push(Math.round(v));
  }
  const [x, y, width, height] = n;
  if (width < OVERLAY_MIN.width || height < OVERLAY_MIN.height || width > OVERLAY_MAX_SIDE || height > OVERLAY_MAX_SIDE) return null;
  return { x, y, width, height };
}

const overlap = (a: Rect, b: Rect): { w: number; h: number } => ({
  w: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  h: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
});

/** Whether the rect intersects some display's work area by at least MIN_VISIBLE x MIN_VISIBLE. */
export function isVisible(r: Rect, displays: DisplayInfo[]): boolean {
  return displays.some(d => { const o = overlap(r, d.workArea); return o.w >= MIN_VISIBLE && o.h >= MIN_VISIBLE; });
}

/** The share of the rect's area that lies inside one display's work area, at most (the best display counts; displays are not added up). */
function bestShare(r: Rect, displays: DisplayInfo[]): number {
  const area = r.width * r.height;
  let best = 0;
  for (const d of displays) {
    const o = overlap(r, d.workArea);
    if (o.w > 0 && o.h > 0) best = Math.max(best, (o.w * o.h) / area);
  }
  return best;
}

/**
 * Whether at least `MIN_SHARE` of the rect's area lies on one display's work area. Restoring a saved spot and relocating after a display
 * change use this stricter rule (`isVisible` alone lets a 4096x4096 overlay count with 16x16 DIP on screen).
 */
export function mostlyVisible(r: Rect, displays: DisplayInfo[]): boolean {
  return bestShare(r, displays) >= MIN_SHARE;
}

/** Whether the rect lies fully inside one display's bounds (the rule for an overlay that holds a thumbnail slot). */
export function insideDisplay(r: Rect, displays: DisplayInfo[]): boolean {
  return displays.some(d => r.x >= d.bounds.x && r.y >= d.bounds.y && r.x + r.width <= d.bounds.x + d.bounds.width && r.y + r.height <= d.bounds.y + d.bounds.height);
}

/** The display whose bounds hold the rect fully, if any. */
export function displayContaining(r: Rect, displays: DisplayInfo[]): DisplayInfo | undefined {
  return displays.find(d => r.x >= d.bounds.x && r.y >= d.bounds.y && r.x + r.width <= d.bounds.x + d.bounds.width && r.y + r.height <= d.bounds.y + d.bounds.height);
}

/**
 * Moves (never resizes) the rect fully inside one display: null when it already is, or when no display is large enough. The display
 * with the largest share of the rect is tried first, then the primary, then the rest; the work area is preferred over the bounds.
 */
export function moveInside(r: Rect, displays: DisplayInfo[]): Rect | null {
  if (insideDisplay(r, displays)) return null;
  const share = (d: DisplayInfo) => { const o = overlap(r, d.bounds); return o.w > 0 && o.h > 0 ? o.w * o.h : 0; };
  const order = [...displays].sort((a, b) => share(b) - share(a) || Number(b.primary) - Number(a.primary));
  const clampTo = (area: Rect): Rect | null => {
    if (r.width > area.width || r.height > area.height) return null;
    return { x: Math.min(Math.max(r.x, area.x), area.x + area.width - r.width), y: Math.min(Math.max(r.y, area.y), area.y + area.height - r.height), width: r.width, height: r.height };
  };
  for (const d of order) { const m = clampTo(d.workArea) ?? clampTo(d.bounds); if (m) return m; }
  return null;
}

/** Rounds and checks a plugin-supplied rect: legal size, and at least half of it on a current display (the rule restore and relocate use). `bad_params` otherwise. */
export function checkBounds(r: unknown, displays: DisplayInfo[]): Rect {
  const c = cleanRect(r);
  if (!c) throw bad(`bounds must be {x, y, width, height} numbers, ${OVERLAY_MIN.width}x${OVERLAY_MIN.height} to ${OVERLAY_MAX_SIDE}x${OVERLAY_MAX_SIDE}`);
  if (!mostlyVisible(c, displays)) throw bad('bounds are not on any display');
  return c;
}

const primaryWork = (displays: DisplayInfo[]): Rect => (displays.find(d => d.primary) ?? displays[0])?.workArea ?? FALLBACK_WORK;

/**
 * Where a new overlay goes: the saved bounds when at least half of them is on a display, else the bounds the plugin asked for, else the default
 * size at the primary work area plus 16 + 24 * cascade DIP on both axes (`cascade` = open overlays mod 10). The chosen saved or asked spot is moved
 * fully onto one display when one is large enough (a thumbnail slot needs that); the stored spot itself is not rewritten.
 */
export function restoreBounds(saved: Rect | undefined, asked: Rect | undefined, displays: DisplayInfo[], cascade: number): Rect {
  const s = cleanRect(saved);
  if (s && mostlyVisible(s, displays)) return moveInside(s, displays) ?? s;
  const a = cleanRect(asked);
  if (a && mostlyVisible(a, displays)) return moveInside(a, displays) ?? a;
  const w = primaryWork(displays), off = 16 + 24 * cascade;
  return { x: w.x + off, y: w.y + off, ...DEFAULT_OVERLAY };
}

/** null when the rect is still mostly visible; else the rect moved (and, if larger, shrunk) into the primary work area. */
export function relocate(r: Rect, displays: DisplayInfo[]): Rect | null {
  if (mostlyVisible(r, displays)) return null;
  const w = primaryWork(displays);
  const width = Math.min(r.width, w.width), height = Math.min(r.height, w.height);
  const x = Math.min(Math.max(r.x, w.x), w.x + w.width - width);
  const y = Math.min(Math.max(r.y, w.y), w.y + w.height - height);
  return { x, y, width, height };
}
