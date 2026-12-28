// What the overlay page draws, as pure functions: the label band geometry (so slotRect gets exact chrome), colours, the opacity rule
// and the hover-zoomed rect. No DOM, no host, no I/O.
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { BusStatus } from '../bus.js';
import type { Chip } from '../vendor/gamelog-state/index.js';
import { slotRect, zoomRect } from './geometry.js';
import { chipTitle } from './statustext.js';
import { BAND_DEFAULT, LIMITS, OUTLINE_DEFAULT } from './limits.js';
import type { Anchor9, CharKey, OverlayKey, Profile, Rect, Size, StatusLook } from './types.js';

export type BandAnchor = 'tl' | 't' | 'tr' | 'bl' | 'b' | 'br';
export type Density = 'normal' | 'compact';
export type SlotState = 'live' | 'unavailable' | 'closed';
export type Chrome = { label: number; at: 'top' | 'bottom'; anchor: BandAnchor; shown: boolean };

/** The six band positions: the stored l, c, r (older three-way choice) render as bl, b, br. */
export function renderAnchor(a: Anchor9): BandAnchor {
  return a === 'l' ? 'bl' : a === 'c' ? 'b' : a === 'r' ? 'br' : a;
}

/** Band height: ceil(label px * 1.2) + 2 * pad, pad 3 normal and 1 compact. */
export function bandHeight(px: number, density: Density): number {
  return Math.ceil(px * 1.2) + 2 * (density === 'compact' ? 1 : 3);
}

/** The band shows when the label is on, the character is skipped, or the slot is unavailable/closed (its message sits in the band).
 *  The Strip look always shows it: name and status share that one band. */
export function bandShown(labelShow: boolean, skip: boolean, state: SlotState, look: StatusLook = 'chip'): boolean {
  return look === 'strip' || labelShow || skip || state !== 'live';
}

/** The slot must never drop below the host minimum 16x9. Strip is the only look whose band is forced, so its band is capped on the smallest thumbnail
 *  (decided 2026-11-04). With the profile limits (label 48 px: band 64) the cap never binds; it guards an unvalidated profile. */
const SLOT_MIN = { width: 16, height: 9 };

/** The band, as slotRect wants it. The highlight is drawn inset over the picture (the frame layer), so its width never changes the slot and no space is reserved
 *  with the highlight off. */
export function chromeOf(p: Profile, density: Density, skip: boolean, state: SlotState): Chrome {
  const anchor = renderAnchor(p.label.anchor);
  const shown = bandShown(p.label.show, skip, state, p.look);
  let band = shown ? bandHeight(p.label.px, density) : 0;
  if (p.look === 'strip') band = Math.max(0, Math.min(band, LIMITS.sizeMin.height - SLOT_MIN.height));
  return { label: band, at: anchor.startsWith('t') ? 'top' : 'bottom', anchor, shown };
}

const HEX = /^#[0-9a-fA-F]{6}$/;
function luminance(hex: string): number {
  const ch = (i: number): number => { const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(0) + 0.7152 * ch(1) + 0.0722 * ch(2);
}
const contrast = (a: string, b: string): number => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

/** The ink for text on the plugin colour: white or the page background, whichever contrasts more with `own`. null when a colour is not #rrggbb. */
export function inkFor(own: string, background: string): string | null {
  if (!HEX.test(own) || !HEX.test(background)) return null;
  return contrast('#ffffff', own) >= contrast(background, own) ? '#ffffff' : background;
}

export type Motion = 'full' | 'reduced' | 'off';
/** The resolved motion level (ThemeInfo.motion, API 1.28), or null when it is not one of the three: the page then writes no data-motion and the CSS follows the system setting. */
export function motionOf(t: ThemeInfo): Motion | null {
  const m: unknown = t.motion;
  return m === 'full' || m === 'reduced' || m === 'off' ? m : null;
}

/** ThemeInfo -> the --mc-* variables, 1:1 (the radius with its unit), plus the runtime --mc-pri-ink. */
export function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors;
  return {
    '--mc-window': c.window, '--mc-bg': c.background, '--mc-surface': c.surface, '--mc-raised': c.raised, '--mc-line': c.line,
    '--mc-text': c.text, '--mc-text-muted': c.textMuted, '--mc-text-dim': c.textDim, '--mc-ok': c.ok, '--mc-warn': c.warn, '--mc-bad': c.bad, '--mc-own': c.own,
    '--mc-radius': `${t.radius}px`, '--mc-font-display': t.fonts.display, '--mc-font-body': t.fonts.body, '--mc-font-mono': t.fonts.mono,
    '--mc-pri-ink': inkFor(c.own, c.background) ?? 'var(--mc-bg)',
  };
}

/** Row 16: the profile opacity while inactive, 1 while the client is active or the pointer is on the slot (the host range 0.2 to 1). */
export function slotOpacity(opacity: number, active: boolean, hover: boolean): number {
  if (active || hover || !Number.isFinite(opacity)) return 1;
  return Math.min(Math.max(opacity, LIMITS.opacity[0]), LIMITS.opacity[1]);
}

/** The border colour of an active client: its own colour, else the profile's. */
export function hlColor(p: Profile, key: OverlayKey): string {
  return Object.hasOwn(p.highlight.perChar, key) ? p.highlight.perChar[key] : p.highlight.color;
}

/** The band background as rgba(): `pct` percent opaque at rest, 8 points more on hover (capped at 100), and still 0 on hover when it is 0.
 *  A colour that is not #rrggbb or a percentage that is not a number reads as the default (BAND_DEFAULT); the percentage clamps to 0..100. */
export function bandBackground(hex: string, pct: number): { rest: string; hover: string } {
  const h = HEX.test(hex) ? hex : BAND_DEFAULT.bg;
  const n = Number.isFinite(pct) ? Math.min(LIMITS.bandOpacity[1], Math.max(LIMITS.bandOpacity[0], Math.round(pct))) : BAND_DEFAULT.opacity;
  const rgb = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',');
  const a = (v: number): string => `rgba(${rgb},${v / 100})`;
  return { rest: a(n), hover: a(n > 0 ? Math.min(100, n + 8) : 0) };
}

/** The text in the band: the bound name; "Login N" for a login spot the main page named nothing; nothing for a character without a name. */
export function displayName(key: OverlayKey, name: string | null): string {
  if (name !== null) return name;
  const m = /^login:(\d+)$/.exec(key);
  return m ? `Login ${m[1]}` : '';
}

export const canZoom = (setting: boolean, hasSlot: boolean): boolean => setting && hasSlot;

/** The title of the overlay when combat is engaged but no chip names it (the frame is `attention`). The board copy. */
export const ENGAGED_TITLE = 'Taking damage below the Under attack threshold.';

/** What of a status the overlay draws. `level` is the frame (`data-level`), `chip` the chip in the band (Chip) or the segment of the band (Strip), `chipTitle` its tooltip
 *  (with the other chips on a second line), `title` the root's tooltip, `more` the number of other chips (the Strip "+N"; 0 elsewhere).
 *  Chip: the chip is drawn only in a live, shown band whose label is on: not when the band is hidden, when it exists only for the skip marker, or when it carries the
 *  state message. Strip: the band is always shown and shared, so the segment is drawn in every live state whatever the label says. Badges: the thumbnail never draws a chip
 *  (the badge overlay does), so the root carries the tooltip. The level stays in every state but `closed` (the window is gone); with no chip drawn the root carries the tooltip. */
export type StatusDraw = { level: 'alert' | 'attention' | null; chip: Chip | null; title: string; chipTitle: string; more: number };
export function statusDraw(view: BusStatus | null, chrome: Chrome, labelShow: boolean, state: SlotState, nowMs: number, look: StatusLook = 'chip'): StatusDraw {
  if (view === null || state === 'closed') return { level: null, chip: null, title: '', chipTitle: '', more: 0 };
  const level = view.frame === 'none' ? null : view.frame;
  const drawn = view.chip !== null && state === 'live' && (look === 'strip' || (look === 'chip' && chrome.shown && labelShow));
  const tip = chipTitle(view, nowMs);
  if (drawn) return { level, chip: view.chip, title: '', chipTitle: tip, more: look === 'strip' ? view.more.length : 0 };
  return { level, chip: null, title: tip !== '' ? tip : view.frame === 'attention' ? ENGAGED_TITLE : '', chipTitle: '', more: 0 };
}

/** The overlay while hover-zoomed: the SLOT grows by `factor` about `anchor`, never past its window or the display (zoomRect), and the same chrome wraps it
 *  (the display is inset by the chrome first, so the whole overlay stays on it). `base` when the slot cannot grow (a window no bigger than the slot, bad input). */
export function zoomedOverlay(base: Rect, factor: number, anchor: Anchor9, windowSize: Size, display: Rect, chrome: { label: number; at: 'top' | 'bottom' }): Rect {
  const s = slotRect(base, chrome);
  const abs = { x: base.x + s.x, y: base.y + s.y, width: s.width, height: s.height };
  const up = s.y, down = Math.max(0, base.height - s.y - s.height);
  const inner = { x: display.x, y: display.y + up, width: display.width, height: display.height - up - down };
  const z = zoomRect(abs, factor, anchor, windowSize, inner);
  if (!(z.width > abs.width || z.height > abs.height)) return base;
  return { x: z.x, y: z.y - up, width: z.width, height: z.height + up + down };
}

export const STALE_MS = 1500;
/** How long a drag may hear nothing before the page ends it: only while the cursor is off the slot (a cursor on the slot still gets its right-button `up`).
 *  null: no timer. */
export function staleDelay(dragging: boolean, hover: boolean): number | null {
  return dragging && !hover ? STALE_MS : null;
}

/** The zoom anchor of one thumbnail: the character's own, else the profile's. */
export function zoomAnchorOf(p: Profile, key: OverlayKey): Anchor9 {
  return (key.startsWith('login:') ? undefined : p.zoomAnchors?.[key]) ?? p.zoomAnchor;
}

/** The colour box of one thumbnail, or null (live preview). A character's own colour wins; "all" covers every other key, login ones included. */
export function placeholderOf(p: Profile, key: OverlayKey): string | null {
  const ph = p.placeholder;
  if (!ph) return null;
  if (!key.startsWith('login:')) { const own = ph.chars[key as CharKey]; if (own !== undefined) return own; }
  return ph.all ? ph.color : null;
}

/** The label outline, or null when there is none (width 0 or absent). */
export function outlineOf(p: Profile): { width: number; color: string } | null {
  const w = p.label.outlineWidth ?? 0;
  return w > 0 ? { width: w, color: p.label.outlineColor ?? OUTLINE_DEFAULT.color } : null;
}
