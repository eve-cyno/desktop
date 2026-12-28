// Text helpers: one plural helper, numbers through Intl with the unit after the number, fixed English badge dates, cut with an ellipsis.

export type Unit = 'tf' | 'MW' | 'm³' | 'Mbit/s' | '%' | 'ISK' | 's' | 'MB';

/** `one` for exactly 1, `other` for everything else (English). */
export function plural(n: number, forms: { one: string; other: string }): string {
  return n === 1 ? forms.one : forms.other;
}

const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

/** "1,234.5" or, with a unit, "1,234.5 tf": the unit follows after a space. */
export function formatNumber(n: number, unit?: Unit): string {
  const s = nf.format(n);
  return unit === undefined ? s : `${s} ${unit}`;
}

const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
/** One decimal with thousands separators, no sign: "39,165.2" (the percentages of a compare or a what-if can be far above 999). */
export const decimal1 = (n: number): string => nf1.format(n);
/** A missing value: the en dash of the boards, never 0. */
const DASH = '–';
/** The real minus (U+2212) for every signed figure of this plugin. */
export const MINUS = '\u2212';

/**
 * Compact ISK, the output of `fmtIsk` of plugins/assets/src/logic/format.ts (this plugin keeps its own pure copy): `43.8 T`, `412.3 B`, `9.8 M`, `125.4 k`, whole numbers
 * below 1,000, a space before the unit letter; a value that rounds to 1000.0 of a unit moves up. A negative figure takes U+2212. A missing value is a dash, never 0.
 */
export function fmtIsk(n: number): string {
  if (!Number.isFinite(n)) return DASH;
  const a = Math.abs(n), sign = n < 0 ? MINUS : '';
  if (a < 999.5) return sign + nf0.format(a);
  const units: Array<[number, string]> = [[1e3, 'k'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']];
  let i = a >= 1e12 ? 3 : a >= 1e9 ? 2 : a >= 1e6 ? 1 : 0;
  if (i < 3 && Math.round((a / units[i]![0]) * 10) / 10 >= 1000) i++;
  const [size, mark] = units[i]!;
  return `${sign}${nf1.format(Math.round((a / size) * 10) / 10)} ${mark}`;
}

/** The title figure: `412,600,000 ISK` (`fmtIskFull` of the Assets plugin; U+2212 for a negative). */
export function fmtIskFull(n: number): string {
  if (!Number.isFinite(n)) return DASH;
  const s = nf0.format(Math.abs(Math.round(n)));
  return `${n < 0 && s !== '0' ? MINUS : ''}${s} ISK`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The date inside a badge (18.0): "D Mon" in the current year ("28 Oct"), "Mon YYYY" for an earlier or later year ("Oct 2025"). UTC, so the width is known and tests are stable. */
export function badgeDate(date: Date | string, now: Date = new Date()): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const mon = MONTHS[d.getUTCMonth()];
  return d.getUTCFullYear() === now.getUTCFullYear() ? `${d.getUTCDate()} ${mon}` : `${mon} ${d.getUTCFullYear()}`;
}

/** The longest name the host renders (host pickRender, render.go): a longer fit name is clamped before render, backup and export (parse does not cap it). */
export const MAX_RENDER_NAME = 200;
export function renderName(name: string): string {
  // A C0 control (tab, LF, CR too) would make parse refuse the text on a restore or paste-back; the host maps them to a space the same way.
  let chars = Array.from(name.replace(/[\u0000-\u001F]/g, ' ')).slice(0, MAX_RENDER_NAME);
  while (chars.join('').length > MAX_RENDER_NAME) chars = chars.slice(0, -1);
  return chars.join('');
}
/** At most `max` characters (code points); a longer text ends with "…" and keeps max - 1 characters before it. */
export function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}
