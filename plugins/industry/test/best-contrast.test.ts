// Best-price colours, computed from the theme values the app really serves: the bundled Catppuccin package (every flavour and
// accent) and the built-in Cyno, mapped to --in-* as the host's pluginInfo and themeVars do. The colours are read from static/main.css,
// so neither a theme token nor a CSS value can drop below the bars unseen. Bars: text 4.5:1 and the cell's bar 3:1 on page, surface and
// raised (row hover), each with the cell's own tint over it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { themeVars, FALLBACK_THEME } from '../src/ui/theme.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const css = read('static', 'main.css');

type Rgba = [number, number, number, number];
const hex = (s: string): Rgba => {
  const x = s.length === 4 ? `#${[...s.slice(1)].map((c) => c + c).join('')}` : s;
  return [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16)).concat(1) as Rgba;
};
const lum = (c: Rgba): number => {
  const f = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
const ratio = (a: Rgba, b: Rgba): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const over = (f: Rgba, b: Rgba): Rgba => [0, 1, 2].map((i) => f[i]! * f[3] + b[i]! * (1 - f[3])).concat(1) as Rgba;
const oklab = (c: Rgba): number[] => {
  const [r, g, b] = [0, 1, 2].map((i) => { const v = c[i]! / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const distance = (a: Rgba, b: Rgba): number => Math.hypot(...oklab(a).map((v, i) => v - oklab(b)[i]!));

/** A CSS colour value: hex, transparent, var() and color-mix(in srgb, a p%, b). */
function colour(v: string, vars: Record<string, string>): Rgba {
  if (v === 'transparent') return [0, 0, 0, 0];
  if (v.startsWith('#')) return hex(v);
  const ref = /^var\((--[a-z-]+)\)$/.exec(v);
  if (ref) { const x = vars[ref[1]!]; assert.ok(x !== undefined, `${ref[1]} is declared`); return colour(x, vars); }
  const m = /^color-mix\(in srgb,(.+?) (\d+)%,(.+)\)$/.exec(v);
  assert.ok(m, `a colour this test reads: ${v}`);
  const a = colour(m[1]!, vars), b = colour(m[3]!, vars), p = Number(m[2]) / 100;
  const alpha = a[3] * p + b[3] * (1 - p);
  return [0, 1, 2].map((i) => (a[i]! * a[3] * p + b[i]! * b[3] * (1 - p)) / (alpha || 1)).concat(alpha) as Rgba;
}

/** The custom properties the rules with exactly this selector declare, in file order. */
function declared(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  const esc = selector.replace(/[.[\]"=]/g, '\\$&');
  for (const rule of css.matchAll(new RegExp(`^${esc}\\{([^}]*)\\}`, 'gm'))) for (const d of rule[1]!.matchAll(/(--[a-z-]+):([^;]+)/g)) out[d[1]!] = d[2]!.trim();
  return out;
}

/** What a rule of the best-price block draws with: the first capture of `re`. */
const used = (re: RegExp): string => { const m = re.exec(css); assert.ok(m, `main.css holds ${re}`); return m[1]!; };
const BEST_INK = used(/^\.in-cols>\.in-best,\.in-cols>\.in-tie,\.in-key\.in-best\{color:([^;}]+)\}/m);
const PART_INK = used(/^\.in-cols>\.in-part,\.in-key\.in-part\{color:([^;}]+)\}/m);
const BEST_LINE = used(/^\.in-best,\.in-tie\{background:linear-gradient\((var\(--[a-z-]+\))/m);
const BEST_BG = used(/^\.in-best,\.in-tie\{background:linear-gradient\([^)]*\),[^)]*\)\) left\/3px 100% no-repeat,(var\(--[a-z-]+\))\}/m);
const PART_LINE = used(/^\.in-part\{background:repeating-linear-gradient\(to bottom,(var\(--[a-z-]+\))/m);
const PART_BG = used(/^\.in-part\{background:.*no-repeat,(var\(--[a-z-]+\))\}/m);

interface Theme { name: string; scheme: 'dark' | 'light'; roles: Record<string, string> }
function themes(): Theme[] {
  const roles = read('..', '..', 'host', 'src', 'themes', 'roles.ts');
  const cyno = Object.fromEntries([...roles.slice(roles.indexOf('const CYNO_VALUES')).matchAll(/'(--c-[a-z0-9-]+)': '(#[0-9a-f]{6,8})'/g)].map((m) => [m[1]!, m[2]!]));
  const pkg = JSON.parse(read('..', '..', 'host', 'themes', 'dev.evecyno.theme.catppuccin', 'theme.json')) as
    { themes: { id: string; scheme: 'dark' | 'light'; roles: Record<string, string>; accents: { variants: Record<string, Record<string, string>> } }[] };
  return [{ name: 'cyno', scheme: 'dark', roles: cyno }, ...pkg.themes.flatMap((t) => Object.entries(t.accents.variants)
    .map(([accent, o]) => ({ name: `${t.id}/${accent}`, scheme: t.scheme, roles: { ...t.roles, ...o } })))];
}

test('best-price text, its label and its bar keep their contrast on page, surface and row hover in every theme the app ships', () => {
  const all = themes();
  assert.ok(all.some((t) => t.name.startsWith('latte/')) && all.some((t) => t.name.startsWith('frappe/')), 'the flavours are read');
  const low: string[] = [];
  for (const t of all) {
    const r = (k: string): string => t.roles[k]!;
    const info = { ...FALLBACK_THEME, scheme: t.scheme, colors: { ...FALLBACK_THEME.colors, background: r('--c-void'), surface: r('--c-void-2'), raised: r('--c-nebula'), text: r('--c-fg'), textDim: r('--c-fg-dim'), ok: r('--c-ok') } };
    const vars = { ...themeVars(info), ...declared('.in'), ...(t.scheme === 'light' ? declared('.in[data-scheme="light"]') : {}) };
    const c = (v: string): Rgba => colour(v, vars);
    const text = c('var(--in-text)'), bestInk = c(BEST_INK), partInk = c(PART_INK);
    for (const [what, a, b] of [['best and part', bestInk, partInk], ['best and plain', bestInk, text], ['part and plain', partInk, text]] as const) {
      if (distance(a, b) < 0.06) low.push(`${t.name}: ${what} text look alike (${distance(a, b).toFixed(3)})`);
    }
    for (const g of ['--in-bg', '--in-surface', '--in-raised']) {
      const ground = c(`var(${g})`);
      for (const [kind, ink, line, bg] of [['best', bestInk, c(BEST_LINE), c(BEST_BG)], ['part', partInk, c(PART_LINE), c(PART_BG)]] as const) {
        const tint = over(bg, ground);
        const need = (what: string, x: number, min: number): void => { if (x < min) low.push(`${t.name} ${g}: ${kind} ${what} ${x.toFixed(2)} < ${min}`); };
        need('text', ratio(ink, tint), 4.5);
        need('plain label', ratio(text, tint), 4.5);
        need('bar against the ground', ratio(line, ground), 3);
        need('bar against its tint', ratio(line, tint), 3);
      }
    }
  }
  assert.deepEqual(low, []);
});
