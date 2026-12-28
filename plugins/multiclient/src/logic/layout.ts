// Layout and visibility. Pure functions: no I/O, no input mutation.
// planApply produces batches the host accepts: it refuses a WHOLE setBounds batch when one rect is off-display, so every entry is fitted first.
import { fitToDisplays } from './geometry.js';
import { LIMITS } from './limits.js';
import type { CharKey, DisplayLite, OverlayKey, Profile, Rect, Size, WindowLite } from './types.js';

const CASCADE_STEP = 32;

/** Login windows in window-id order -> `login:1`, `login:2`, ... (keyed by window id). */
export function loginKeys(windows: WindowLite[]): Map<number, OverlayKey> {
  const ids = windows.filter((w) => w.kind === 'login').map((w) => w.id).sort((a, b) => a - b);
  const out = new Map<number, OverlayKey>();
  for (const id of ids) if (!out.has(id)) out.set(id, `login:${out.size + 1}`);
  return out;
}

/** Which layout a profile edits: 'flat' always, or the active character's in perActive mode (no active EVE window keeps `last`). */
export function layoutScope(mode: Profile['layoutMode'], activeKey: CharKey | null, last: 'flat' | CharKey): 'flat' | CharKey {
  if (mode === 'flat') return 'flat';
  return activeKey === null ? last : activeKey;
}

const same = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** The host refuses a whole batch for one rect that is not fully on a display. */
const onADisplay = (r: Rect, displays: DisplayLite[]): boolean =>
  fin(r.x) && fin(r.y) && fin(r.width) && fin(r.height) && r.width > 0 && r.height > 0 &&
  displays.some((d) => d !== null && typeof d === 'object' && fin(d.bounds.x) && fin(d.bounds.y) && fin(d.bounds.width) && fin(d.bounds.height) &&
    r.x >= d.bounds.x && r.y >= d.bounds.y && r.x + r.width <= d.bounds.x + d.bounds.width && r.y + r.height <= d.bounds.y + d.bounds.height);

/** Where an overlay wanting `want` goes: the rect fitted to the displays, or null when even that is not fully on a display (bad size, no display, display too small). */
export function targetRect(want: Rect, displays: DisplayLite[]): Rect | null {
  const f = fitToDisplays(want, displays);
  const bounds = { x: f.x, y: f.y, width: f.width, height: f.height };
  return onADisplay(bounds, displays) ? bounds : null;
}

/** Batches of at most LIMITS.batch `{ id, bounds }`, ordered by overlay id. An overlay without a layout entry, already at its (fitted) target, or whose fitted rect is still not fully on a display (bad size, no display, display too small) is left out: one bad rect would sink the whole batch.
 *  The first overlay of a repeated id wins. */
export function planApply(p: { overlays: { id: number; key: OverlayKey; bounds: Rect }[]; layout: Record<string, Rect>; displays: DisplayLite[] }): { id: number; bounds: Rect }[][] {
  const seen = new Set<number>();
  const sorted = p.overlays.slice().sort((a, b) => a.id - b.id);
  const entries: { id: number; bounds: Rect }[] = [];
  for (const o of sorted) {
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    const want = Object.prototype.hasOwnProperty.call(p.layout, o.key) ? p.layout[o.key] : undefined;
    if (want === undefined || want === null) continue;
    const bounds = targetRect(want, p.displays);
    if (bounds === null || same(bounds, o.bounds)) continue;
    entries.push({ id: o.id, bounds });
  }
  const batches: { id: number; bounds: Rect }[][] = [];
  for (let i = 0; i < entries.length; i += LIMITS.batch) batches.push(entries.slice(i, i + LIMITS.batch));
  return batches;
}

/** Top-left of the display, +32 DIP per index on both axes, wrapping so the rect stays on the display (larger than the display: its top-left). */
export function cascadeSpot(index: number, display: DisplayLite, size: Size): Rect {
  const b = display.bounds;
  const w = Math.round(size.width), h = Math.round(size.height);
  const steps = (room: number): number => (room >= 0 ? Math.floor(room / CASCADE_STEP) + 1 : 1);
  const count = Math.max(1, Math.min(steps(b.width - w), steps(b.height - h)));
  const i = Number.isFinite(index) && index > 0 ? Math.floor(index) % count : 0;
  return { x: Math.round(b.x) + i * CASCADE_STEP, y: Math.round(b.y) + i * CASCADE_STEP, width: w, height: h };
}

/** The overlays to show now (rows 12, 30, 31, 34). The hide delay is the caller's. */
export function visibleKeys(p: { profile: Profile; overlays: { key: OverlayKey; windowId: number | null }[]; activeWindowId: number | null; eveActive: boolean; hiddenAll: boolean }): Set<OverlayKey> {
  const out = new Set<OverlayKey>();
  const h = p.profile.hide;
  if (p.hiddenAll || (h.onlyWhenEveActive && !p.eveActive)) return out;
  for (const o of p.overlays) {
    if (h.login && o.key.startsWith('login:')) continue;
    if (h.chars.includes(o.key)) continue;
    if (h.activeClient && o.windowId !== null && o.windowId === p.activeWindowId) continue;
    out.add(o.key);
  }
  return out;
}
