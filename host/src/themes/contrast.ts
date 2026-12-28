// Contrast, accent and request-state checks for a resolved theme. Pure maths on `#rrggbb[aa]` strings, no Electron.
// WCAG 2 luminance with the design's 0.03928 threshold; grounds are composited in sRGB exactly as the design's contrast page does.
import type { RoleKey, ThemeValues } from './roles';

export type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

/** `#rrggbb` or `#rrggbbaa` to channels 0-255 and alpha 0-1. */
export function hexToRgba(s: string): Rgba {
  const n = (i: number) => parseInt(s.slice(i, i + 2), 16);
  return [n(1), n(3), n(5), s.length === 9 ? n(7) / 255 : 1];
}

const lum = (c: Rgb): number => {
  const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
export function ratio(fg: Rgb, bg: Rgb): number {
  const x = lum(fg), y = lum(bg);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** `fg` over an opaque `bg`, in sRGB. */
export function over(fg: Rgba, bg: Rgb): Rgb {
  const a = fg[3];
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}
/** `p` (0-1) of `a` mixed into `b`, in sRGB (CSS `color-mix(in srgb, a p, b)`). */
export function mix(a: Rgb, p: number, b: Rgb): Rgb {
  return [a[0] * p + b[0] * (1 - p), a[1] * p + b[1] * (1 - p), a[2] * p + b[2] * (1 - p)];
}

/** Euclidean distance in OKLab between two opaque `#rrggbb` colours. */
export function oklabDistance(a: string, b: string): number {
  const lab = (s: string): Rgb => {
    const [r, g, bl] = hexToRgba(s).slice(0, 3).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
    const sv = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * sv, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * sv, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * sv];
  };
  const x = lab(a), y = lab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

type Ground = 'void' | 'void-2' | 'glass' | 'nebula' | 'chip' | 'rq' | 'ice';
export interface ContrastCheck { label: string; ink: RoleKey; ground: Ground; min: number }

/** Hard: a failure refuses the variant, or the theme when its base fails. */
export const HARD_CHECKS: readonly ContrastCheck[] = [
  { label: 'fg on the window', ink: '--c-fg', ground: 'void', min: 4.5 },
  { label: 'fg on bars and dialogs', ink: '--c-fg', ground: 'void-2', min: 4.5 },
  { label: 'fg on tiles', ink: '--c-fg', ground: 'glass', min: 4.5 },
  { label: 'muted text on the window', ink: '--c-fg-muted', ground: 'void', min: 3 },
  { label: 'muted text on tiles', ink: '--c-fg-muted', ground: 'glass', min: 3 },
  { label: 'muted text on raised surface', ink: '--c-fg-muted', ground: 'nebula', min: 3 },
  { label: 'dim text on the window', ink: '--c-fg-dim', ground: 'void', min: 3 },
  { label: 'dim text on tiles', ink: '--c-fg-dim', ground: 'glass', min: 3 },
  { label: 'dim text on chips', ink: '--c-fg-dim', ground: 'chip', min: 3 },
  { label: 'dim text on raised surface', ink: '--c-fg-dim', ground: 'nebula', min: 3 },
];
/** The default accent variant (or a base without variants) must pass these. */
export const ACCENT_CHECKS: readonly ContrastCheck[] = [
  { label: 'accent text on the window', ink: '--c-ice', ground: 'void', min: 3 },
  { label: 'request label on the request title bar', ink: '--c-ice', ground: 'rq', min: 3 },
  { label: 'request bar edge against a normal bar', ink: '--c-ice', ground: 'void-2', min: 3 },
  { label: 'primary button text', ink: '--c-void', ground: 'ice', min: 4.5 },
];
export const LOW_ACCENT = 3;
export const REQUEST_MIN_DISTANCE = 0.02;

const REQUEST_SLOTS: readonly [RoleKey, string][] = [
  ['--c-pal-blue', 'the blue plugin colour'], ['--c-pal-orange', 'the orange plugin colour'], ['--c-pal-green', 'the green plugin colour'],
  ['--c-pal-magenta', 'the magenta plugin colour'], ['--c-pal-lime', 'the lime plugin colour'], ['--c-pal-violet', 'the violet plugin colour'],
  ['--c-pal-rose', 'the rose plugin colour'], ['--c-pal-gold', 'the gold plugin colour'],
  ['--c-ok', 'the ok colour'], ['--c-warn', 'the attention colour'], ['--c-bad', 'the alert colour'],
];

function grounds(r: Record<RoleKey, string>): Record<Ground, Rgb> {
  const rgb = (k: RoleKey) => hexToRgba(r[k]);
  const v = rgb('--c-void').slice(0, 3) as Rgb, v2 = rgb('--c-void-2').slice(0, 3) as Rgb, ice = rgb('--c-ice').slice(0, 3) as Rgb;
  return { 'void': v, 'void-2': v2, glass: over(rgb('--c-glass'), v), nebula: over(rgb('--c-nebula'), v), chip: over(rgb('--c-glass-chip'), v2), rq: mix(ice, 0.16, v2), ice };
}
const ratioOf = (c: ContrastCheck, r: Record<RoleKey, string>, g: Record<Ground, Rgb>): number =>
  ratio(hexToRgba(r[c.ink]).slice(0, 3) as Rgb, g[c.ground]);
const failText = (c: ContrastCheck, x: number) => `${c.label} is ${x.toFixed(2)}:1, needs ${c.min}:1`;

const hardFail = (v: ThemeValues, g: Record<Ground, Rgb>): string | null => {
  for (const c of HARD_CHECKS) { const x = ratioOf(c, v.roles, g); if (!(x >= c.min)) return failText(c, x); }
  return null;
};
/** The first failed hard check, or null. A value that does not parse (NaN) fails: the checks fail closed. */
export const checkHard = (v: ThemeValues): string | null => hardFail(v, grounds(v.roles));

/** Hard checks, then (for the default) the accent checks, then the request-state rule. `low` is the advisory accent flag. */
export function checkValues(v: ThemeValues, isDefault: boolean): { fail: string | null; low: boolean } {
  const g = grounds(v.roles);
  const low = ratio(g.ice, g['void']) < LOW_ACCENT;
  const hard = hardFail(v, g);
  if (hard) return { fail: hard, low };
  if (isDefault) {
    for (const c of ACCENT_CHECKS) { const x = ratioOf(c, v.roles, g); if (!(x >= c.min)) return { fail: failText(c, x), low }; }
  }
  const ice = v.roles['--c-ice'].slice(0, 7);
  for (const [k, what] of REQUEST_SLOTS) {
    const o = v.roles[k].slice(0, 7);
    if (o === ice || !(oklabDistance(ice, o) >= REQUEST_MIN_DISTANCE)) return { fail: `the accent is the same colour as ${what}`, low };
  }
  return { fail: null, low };
}
