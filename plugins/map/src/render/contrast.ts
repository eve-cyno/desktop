// Contrast for the canvas colours the plugin owns (--map-ring, --map-gate): pure functions on colour strings, deterministic, no DOM.
// The host themes are not touched: the displayed colour is the token mixed toward the theme's ink until the ratio against the ground is met.
export type Rgb = [number, number, number];

/** `#rgb`, `#rrggbb` or `rgb(r, g, b)` to channels 0-255; null for anything else (a keyword, `var()`, a test placeholder). */
export function parseColour(s: string): Rgb | null {
  const t = s.trim();
  let m = /^#([0-9a-f]{6})$/i.exec(t);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(t);
  if (m) return [parseInt(m[1] + m[1], 16), parseInt(m[2] + m[2], 16), parseInt(m[3] + m[3], 16)];
  m = /^rgb\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*\)$/i.exec(t);
  if (m) return [Math.min(255, +m[1]), Math.min(255, +m[2]), Math.min(255, +m[3])];
  return null;
}
export const toHex = (c: Rgb): string => '#' + c.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');

const chan = (v: number): number => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const lum = (c: Rgb): number => 0.2126 * chan(c[0]) + 0.7152 * chan(c[1]) + 0.0722 * chan(c[2]);
/** WCAG 2 contrast ratio (the host's formula, 0.03928 threshold). */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Ratio of the two colour strings; null when either does not parse. */
export function ratioOf(a: string, b: string): number | null {
  const x = parseColour(a), y = parseColour(b);
  return x && y ? contrastRatio(x, y) : null;
}

/**
 * `color` unchanged when its ratio against `ground` is already `min` or more; otherwise the smallest mix toward `ink` (sRGB, rounded to a hex colour) that reaches `min`.
 * When even the ink does not reach it (or a string does not parse) the colour is returned as given if the ink does not improve it, else the ink-ward best.
 */
export function liftContrast(color: string, ground: string, ink: string, min: number): string {
  const a = parseColour(color), g = parseColour(ground), k = parseColour(ink);
  if (!a || !g || !k) return color;
  const r0 = contrastRatio(a, g);
  if (r0 >= min) return color;
  const at = (t: number): Rgb => parseColour(toHex([a[0] + (k[0] - a[0]) * t, a[1] + (k[1] - a[1]) * t, a[2] + (k[2] - a[2]) * t]))!;
  if (contrastRatio(at(1), g) <= r0) return color;
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (contrastRatio(at(m), g) >= min) hi = m; else lo = m; }
  return toHex(at(hi));   // at() rounds to 8 bits, so the bisection ran on rounded colours: hi meets the target, or is 1 (the ink itself) when even the ink does not reach it
}

/** The owner's targets (2026-10-31): the ring 3:1 against the ground, gate lines 2:1 (and left alone above that, so they stay quieter than the 3:1 markers). */
export const RING_MIN_RATIO = 3, GATE_MIN_RATIO = 2;
