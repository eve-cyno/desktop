// Text size (pure, no Electron): the allowed steps, lenient normalize, stepping, the zoom key mapper, scaled window minimums and slot rect scaling.
// The size is a whole percent; the host zooms every host page and plugin main page by percent / 100.

/** The allowed text sizes in percent, ascending. The one source for the store, the service, the view and the key steps. */
export const TEXT_SIZES = [90, 100, 110, 125, 150] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
export const DEFAULT_TEXT_SIZE: TextSize = 100;

/** True for exactly one of the steps (the strict check of `appearance.set`). */
export const isTextSize = (v: unknown): v is TextSize => typeof v === 'number' && (TEXT_SIZES as readonly number[]).includes(v);

/** Lenient read of a stored value: a non-number is 100, a number is clamped to 90..150 and snapped to the nearest step; a tie goes towards 100. */
export function normalizeTextSize(v: unknown): TextSize {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_TEXT_SIZE;
  let best: TextSize = TEXT_SIZES[0], bestD = Infinity;
  for (const s of TEXT_SIZES) {
    const d = Math.abs(s - v);
    // Strictly nearer wins; on a tie the step closer to the default wins.
    if (d < bestD || (d === bestD && Math.abs(s - DEFAULT_TEXT_SIZE) < Math.abs(best - DEFAULT_TEXT_SIZE))) { best = s; bestD = d; }
  }
  return best;
}

/** One step up (1) or down (-1) from `cur`; stops at the ends (no wrap). */
export function stepBy(cur: TextSize, dir: 1 | -1): TextSize {
  const i = TEXT_SIZES.indexOf(normalizeTextSize(cur));
  return TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, i + dir))];
}

/** The page zoom factor of a step. */
export const factorOf = (size: TextSize): number => size / 100;

export type ZoomAction = 'up' | 'down' | 'reset';
type KeyInput = { type?: string; key: string; control: boolean; meta: boolean; shift?: boolean; alt?: boolean; isAutoRepeat?: boolean; code?: string };

const ZOOM_KEYS = new Set(['+', '-', '=', '0', '_']);

/** A key chord the host swallows in every host page so the page never zooms by itself: Ctrl or Cmd with + - = 0 _ (keyDown only). Repeats and Alt are still swallowed. */
export const swallowsZoomKey = (i: Pick<KeyInput, 'type' | 'key' | 'control' | 'meta'>): boolean =>
  i.type === 'keyDown' && (i.control || i.meta) && ZOOM_KEYS.has(i.key);

/**
 * The size action of a key event, or null. Ctrl (Cmd on macOS, `mac`) with = or + (Shift allowed, numpad plus) steps up, with - or _ (numpad minus) steps down,
 * with 0 (numpad 0) resets to 100. Only keyDown; an auto-repeat gives null (a held key steps once); Alt, a missing modifier or the other platform's modifier gives null.
 */
export function textSizeKeyAction(i: KeyInput, mac: boolean): ZoomAction | null {
  if (i.type !== 'keyDown' || i.isAutoRepeat || i.alt) return null;
  if (mac ? !(i.meta && !i.control) : !(i.control && !i.meta)) return null;
  // Numpad keys by code. A live event reaches this mapper only after `swallowsZoomKey`, which checks `key` alone: NumpadAdd and NumpadSubtract
  // give + and - with Num Lock on or off, but Numpad0 with Num Lock off gives key 'Insert' (Ctrl+Insert copies), so that chord never gets here.
  switch (i.code) {
    case 'NumpadAdd': return 'up';
    case 'NumpadSubtract': return 'down';
    case 'Numpad0': return 'reset';
    default:
  }
  switch (i.key) {
    case '=': case '+': return 'up';
    case '-': case '_': return 'down';
    case '0': return 'reset';
    default: return null;
  }
}

/** The size after an action. */
export const applyZoomAction = (cur: TextSize, a: ZoomAction): TextSize => (a === 'reset' ? DEFAULT_TEXT_SIZE : stepBy(cur, a === 'up' ? 1 : -1));

type Size = { width: number; height: number };

/** A window minimum at a step: the base minimum times the step, rounded up (integer maths, no float drift), at most the work area when given, at least 1. */
export function scaledMin(base: Size, size: TextSize, work?: Size): Size {
  const f = (n: number, cap: number | undefined) => {
    const v = Math.max(1, Math.ceil((n * size) / 100));
    return cap === undefined ? v : Math.min(v, Math.max(1, Math.floor(cap)));
  };
  return { width: f(base.width, work?.width), height: f(base.height, work?.height) };
}

/** A step fits when its scaled main minimum fits the work area of the display. */
export function fits(base: Size, size: TextSize, work: Size): boolean {
  const m = scaledMin(base, size);
  return m.width <= work.width && m.height <= work.height;
}

/** A slot rect a zoomed page reported in CSS px, in DIP: every edge times the factor (round afterwards, in `slotBounds`, so shared edges stay shared). */
export function scaleRect(r: { left: number; top: number; right: number; bottom: number }, factor: number): { left: number; top: number; right: number; bottom: number } {
  return { left: r.left * factor, top: r.top * factor, right: r.right * factor, bottom: r.bottom * factor };
}
