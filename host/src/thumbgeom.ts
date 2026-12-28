// Thumbnail slot rules that need no Electron: limits, the slot rectangle, the display-capture permission rule, the shape of a pointer
// event from the host view, and the cap on pointer moves. Everything a slot's host view sends is untrusted until it passes here.
import type { Rect, ThumbnailPointer } from '@eve-cyno/plugin-api';
import { coded } from './errors';

export const MAX_SLOTS = 32;
export const FPS = { min: 1, max: 30, default: 15 } as const;
export const OPACITY = { min: 0.2, max: 1, default: 1 } as const;
export const MOVE_HZ = 60;
export const SLOT_MIN = { width: 16, height: 9 } as const;
const MAX_COORD = 1_000_000;

const bad = (msg: string) => coded('bad_params', msg);

/** Whether a slot rectangle (DIP, relative to the overlay's content) lies fully inside an overlay of this size. The one rule for it. */
export function slotInside(r: Rect, overlay: { width: number; height: number }): boolean {
  return r.x >= 0 && r.y >= 0 && r.x + r.width <= overlay.width && r.y + r.height <= overlay.height;
}

/** A window's size in physical pixels. */
export type WinSize = { w: number; h: number };
/** A rectangle in physical pixels, client coordinates of the overlay (what DWM takes). */
export type PxBox = { left: number; top: number; right: number; bottom: number };

/**
 * The size every 1:1 rule compares with: the window's client area, which is all a thumbnail shows (DWM with
 * `fSourceClientAreaOnly`, the X11 capture of the client window). The outer size, frame and caption included, only when the window
 * list has no client size.
 */
export const clientSize = (w: { w: number; h: number; cw?: number; ch?: number }): WinSize => ({ w: w.cw ?? w.w, h: w.ch ?? w.h });

/**
 * No magnification (FC: a slot is a scaled-down view of the whole window, never a bigger or a cropped one): the slot, in physical
 * pixels, is at most as large as its source window in each dimension. `win` is the window's client size (`clientSize`).
 */
export function checkNoMagnify(r: Rect, scale: number, win: WinSize): void {
  const px = slotRectPx(r, scale);
  if (px.right - px.left > win.w || px.bottom - px.top > win.h) throw bad('thumbnail must not be larger than its window (no magnification)');
}

/**
 * Where the window is drawn when the slot has grown larger than it at runtime (the window shrank, or the overlay went to a display
 * with a larger scale): at most 1:1 in each dimension, centred in the slot, offsets floored, in physical pixels (`slotRectPx`'s space).
 * The whole window is always drawn, only smaller than the slot. null: the slot is at most as large as the window (no clamp).
 */
export function drawRect(slot: Rect, scale: number, win: WinSize): PxBox | null {
  const p = slotRectPx(slot, scale);
  const pw = p.right - p.left, ph = p.bottom - p.top;
  if (pw <= win.w && ph <= win.h) return null;
  const w = Math.max(0, Math.min(pw, win.w)), h = Math.max(0, Math.min(ph, win.h));
  const left = p.left + Math.floor((pw - w) / 2), top = p.top + Math.floor((ph - h) / 2);
  return { left, top, right: left + w, bottom: top + h };
}

/**
 * The clamped picture as a box in DIP relative to the slot (the Linux slot page sizes its video with it): the size floored, so that
 * size times the scale never exceeds the 1:1 size in physical pixels. null: no clamp.
 */
export function drawBoxDip(slot: Rect, scale: number, win: WinSize): Rect | null {
  const d = drawRect(slot, scale, win);
  if (!d) return null;
  const p = slotRectPx(slot, scale), s = scale > 0 ? scale : 1;
  return { x: (d.left - p.left) / s, y: (d.top - p.top) / s, width: Math.floor((d.right - d.left) / s), height: Math.floor((d.bottom - d.top) / s) };
}

/** What the plugin hears of a clamp (`thumbnail.state` `clamped`, DIP): the size the window is drawn at. null: no clamp. */
export function clampedSize(slot: Rect, scale: number, win: WinSize): { width: number; height: number } | null {
  const b = drawBoxDip(slot, scale, win);
  return b ? { width: b.width, height: b.height } : null;
}

/** The slot rectangle (DIP, relative to the overlay's content): whole numbers, at least 16x9, inside the overlay. */
export function checkSlotRect(r: unknown, overlay: { width: number; height: number }): Rect {
  if (typeof r !== 'object' || r === null || Array.isArray(r)) throw bad('rect must be {x, y, width, height}');
  const o = r as Record<string, unknown>;
  const n: number[] = [];
  for (const k of ['x', 'y', 'width', 'height']) {
    const v = o[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > MAX_COORD) throw bad(`rect.${k} must be a number`);
    n.push(Math.round(v));
  }
  const [x, y, width, height] = n;
  if (width < SLOT_MIN.width || height < SLOT_MIN.height) throw bad(`rect must be at least ${SLOT_MIN.width}x${SLOT_MIN.height}`);
  if (!slotInside({ x, y, width, height }, overlay)) throw bad('rect must lie inside the overlay');
  return { x, y, width, height };
}

export function checkOpacity(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < OPACITY.min || v > OPACITY.max) throw bad(`opacity must be ${OPACITY.min} to ${OPACITY.max}`);
  return v;
}

export function checkFps(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < FPS.min || v > FPS.max) throw bad(`fps must be ${FPS.min} to ${FPS.max}`);
  return Math.round(v);
}

/** The destination rectangle for DWM: each edge (DIP) times the display scale, rounded (physical pixels, client coordinates). */
export function slotRectPx(r: Rect, scale: number): PxBox {
  return {
    left: Math.round(r.x * scale), top: Math.round(r.y * scale),
    right: Math.round((r.x + r.width) * scale), bottom: Math.round((r.y + r.height) * scale),
  };
}

/** The X11/Win32 window id inside a `desktopCapturer` source id (`window:<id>:<n>`); null for a screen or anything else. */
export function windowIdOfSource(sourceId: string): number | null {
  const m = /^window:(\d+):/.exec(typeof sourceId === 'string' ? sourceId : '');
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) ? id : null;
}

/**
 * The slot page's origin. It is the privileged eve-host scheme on its own host, served only in the `thumbs` session
 * (hostscheme.serveThumbPages): packaged builds have file:// off (grantFileProtocolExtraPrivileges), and a host other than `app` keeps
 * every `eve-host://app/` check (host IPC, host-page reloads) from ever taking a slot view for a host page.
 */
export const THUMB_ORIGIN = 'eve-host://thumbs';
/** The slot page's CSP, sent as a header; host/renderer/thumb.html carries the same string in its meta tag. No network at all. */
export const THUMB_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; media-src blob: mediastream:";
export type ThumbMode = 'capture' | 'input';
export const thumbPageUrl = (mode: ThumbMode): string => `${THUMB_ORIGIN}/thumb.html?mode=${mode}`;
/** Every URL the `thumbs` session serves, exactly as Chromium requests it, and the file below dist/renderer/ it names. */
const THUMB_FILES: ReadonlyMap<string, string> = new Map([
  [thumbPageUrl('capture'), 'thumb.html'], [thumbPageUrl('input'), 'thumb.html'], [`${THUMB_ORIGIN}/thumb.js`, 'thumb.js'],
]);

/**
 * The file a `thumbs`-session request names (`thumb.html` or `thumb.js`), or null to refuse: GET only, and the URL must be one of the
 * three exact strings. Nothing is decoded and no path is built from the request, so no other file (and no traversal) can be named.
 */
export function thumbFileOf(method: string, url: string): string | null {
  return method === 'GET' ? THUMB_FILES.get(url) ?? null : null;
}

/** The host's own slot page: exactly one of the two thumbPageUrl strings (the permission handler's requesting URL); no other query. */
export function isThumbPage(url: unknown): boolean {
  return url === thumbPageUrl('capture') || url === thumbPageUrl('input');
}

/**
 * Runs `setup` until it has succeeded once. The flag is set only after `setup` returned: a throw leaves it unset and propagates, so the
 * slot that needed the session is never created, and a later slot runs the whole setup again instead of using a half-configured session.
 */
export function onceOk(setup: () => void): () => void {
  let ready = false;
  return () => {
    if (ready) return;
    setup();
    ready = true;
  };
}

/** What a Windows slot reports once the DWM thumbnail is up: `live` only when its mode=input page loaded, else `unavailable` (as the capture path does). */
export const dwmState = (loadError: string | null): 'live' | 'unavailable' => (loadError === null ? 'live' : 'unavailable');

/** A page load's outcome: null when it loaded, else Chromium's error code (`ERR_…`; `ERR_LOAD` when it has none). Never the URL. */
export async function loadErrorOf(load: Promise<unknown>): Promise<string | null> {
  try { await load; return null; } catch (e) {
    const c = (e as { code?: unknown } | null)?.code;
    return typeof c === 'string' && /^ERR_[A-Z0-9_]{1,60}$/.test(c) ? c : 'ERR_LOAD';
  }
}

/** Runs `f` once the page has loaded; when the load failed it rejects with the load error instead, and `f` never runs. */
export async function afterLoad<T>(load: Promise<string | null>, f: () => Promise<T>): Promise<T> {
  const err = await load;
  if (err !== null) throw new Error(`the slot page did not load: ${err}`);
  return f();
}

/**
 * The one permission the `thumbs` session grants: video-only display capture (`display-capture` with mediaTypes exactly ['video'],
 * the Electron 45 shape) to a registered slot view. Chromium asks for it before the display-media handler runs; refusing it makes
 * `getDisplayMedia` fail with NotAllowedError. `media` means camera or microphone since Electron 45 and is always refused, as is audio.
 */
export function thumbPermission(permission: string, wcId: number, mediaTypes: readonly string[] | undefined, slotWcIds: ReadonlySet<number> | readonly number[], requestingUrl: string): boolean {
  if (permission !== 'display-capture' || !Array.isArray(mediaTypes) || mediaTypes.length !== 1 || mediaTypes[0] !== 'video') return false;
  if (!isThumbPage(requestingUrl)) return false;
  return slotWcIds instanceof Set ? slotWcIds.has(wcId) : (slotWcIds as readonly number[]).includes(wcId);
}

const TYPES: ReadonlySet<string> = new Set(['down', 'up', 'move', 'enter', 'leave', 'wheel']);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;

/** A pointer message from a slot view, rebuilt field by field; null when it is not well formed. `slotId` is added by the manager. */
export function cleanPointer(raw: unknown): Omit<ThumbnailPointer, 'slotId'> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.type !== 'string' || !TYPES.has(o.type)) return null;
  if (!num(o.button) || !num(o.buttons) || !num(o.x) || !num(o.y) || !num(o.screenX) || !num(o.screenY)) return null;
  for (const k of ['ctrl', 'shift', 'alt', 'meta']) if (typeof o[k] !== 'boolean') return null;
  const out: Omit<ThumbnailPointer, 'slotId'> = {
    type: o.type as ThumbnailPointer['type'], button: Math.trunc(o.button), buttons: Math.trunc(o.buttons),
    x: o.x, y: o.y, screenX: o.screenX, screenY: o.screenY,
    ctrl: o.ctrl as boolean, shift: o.shift as boolean, alt: o.alt as boolean, meta: o.meta as boolean,
  };
  if (o.type === 'wheel') {
    if (!num(o.deltaY)) return null;
    out.deltaY = o.deltaY;
  }
  return out;
}

/**
 * At most `MOVE_HZ` pointer moves per second for one slot, evenly spaced: a move less than 1000/MOVE_HZ ms after the last one passed is
 * held (only the newest is kept). The manager arms a timer for `waitMs()` that hands the held move out (`take`), and a down, up or leave
 * takes it first, so a drag ends where it ended and a fast device never leaves a long gap.
 */
export class MoveLimiter {
  private last = -Infinity;
  private held: Omit<ThumbnailPointer, 'slotId'> | null = null;

  constructor(private now: () => number) {}

  /** The move to emit now, or null when it was held. */
  offer(m: Omit<ThumbnailPointer, 'slotId'>): Omit<ThumbnailPointer, 'slotId'> | null {
    const t = this.now();
    if (t - this.last >= 1000 / MOVE_HZ) { this.last = t; this.held = null; return m; }
    this.held = m;
    return null;
  }

  /** Milliseconds until a held move may go out; null when none is held. */
  waitMs(): number | null {
    return this.held ? Math.max(0, 1000 / MOVE_HZ - (this.now() - this.last)) : null;
  }

  /** The held move, if any (it is now emitted). */
  take(): Omit<ThumbnailPointer, 'slotId'> | null {
    const m = this.held;
    this.held = null;
    if (m) this.last = this.now();
    return m;
  }
}
