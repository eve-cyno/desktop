// Small DOM helpers (the Intel plugin's, trimmed). All text goes through textContent: a profile label is user input, a station name is ESI's.
export interface ElOptions { cls?: string; t?: string; text?: string }

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, o: ElOptions = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (o.cls !== undefined) e.className = o.cls;
  if (o.t !== undefined) e.setAttribute('data-t', o.t);
  if (o.text !== undefined) e.textContent = o.text;
  return e;
}

export function icon(name: string, cls: string): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#in-i-${name}`);
  svg.append(use);
  return svg;
}

/** Digits grouped by threes with commas (`1,234,567`); the digits are those given, exact. */
export function grp(s: string): string {
  let o = '';
  for (let i = 0; i < s.length; i++) { if (i > 0 && (s.length - i) % 3 === 0) o += ','; o += s[i]; }
  return o;
}

/** ISK as one short figure: `1.23 B ISK` from a billion (whole grouped billions from 1,000 B), `45.6 M ISK` from a million (three significant digits), whole ISK with commas below; a dash for null; the sign kept. */
export function iskShort(n: number | null): string {
  if (n === null) return '—';
  const a = Math.abs(n);
  const neg = n < 0 && Math.round(a) !== 0 ? '-' : '';   // no sign on a shown 0
  const r = Number(a.toPrecision(3));
  if (Math.round(a) < 1e6) return `${neg}${grp(String(Math.round(a)))} ISK`;
  if (r >= 1e12) return `${neg}${grp(String(Math.round(a / 1e9)))} B ISK`;   // from 1,000 B whole billions, grouped
  if (r >= 1e9) return `${neg}${(a / 1e9).toFixed(2)} B ISK`;
  return `${neg}${r / 1e6} M ISK`;
}

/** "just now", "N min ago", "N h ago", "N d ago". */
export function ageText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}
