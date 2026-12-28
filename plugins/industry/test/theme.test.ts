// The host theme -> the --in-* variables and data-scheme (design: 1:1 with ThemeInfo on :root, data-scheme on .in).
// Stubs only; asserts compare strings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ThemeInfo, ThemeNamespace } from '@eve-cyno/plugin-api';
import { FALLBACK_THEME, applyTheme, startTheme, themeVars } from '../src/ui/theme.js';
import type { ThemeTarget } from '../src/ui/theme.js';

const FONTS = { display: 'D', body: 'B', mono: 'M' };
const DARK: ThemeInfo = { id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full', radius: 4, fonts: FONTS,
  colors: { window: '#000001', background: '#000002', surface: '#000003', raised: '#000004', line: '#000005', text: '#000006', textMuted: '#000007', textDim: '#000008', ok: '#000009', warn: '#00000a', bad: '#00000b', own: '#00000c' } };
const LIGHT: ThemeInfo = { ...DARK, scheme: 'light', radius: 6 };

function target() {
  const props = new Map<string, string>(), attrs = new Map<string, string>();
  const to: ThemeTarget = { html: { style: { setProperty: (k, v) => { props.set(k, v); } } }, root: { setAttribute: (k, v) => { attrs.set(k, v); }, removeAttribute: (k) => { attrs.delete(k); } } };
  return { to, props, attrs };
}
class FakeTheme implements ThemeNamespace {
  private hs: ((t: ThemeInfo) => void)[] = [];
  fail = false;
  constructor(public current: ThemeInfo) {}
  async get(): Promise<ThemeInfo> { if (this.fail) throw new Error('unavailable'); return this.current; }
  onChanged(h: (t: ThemeInfo) => void): void { this.hs.push(h); }
  set(t: ThemeInfo): void { this.current = t; for (const h of this.hs) h(t); }
}

test('themeVars: sixteen --in-* variables, 1:1 from ThemeInfo, radius with its unit', () => {
  const v = themeVars(DARK);
  assert.equal(Object.keys(v).length, 16);
  assert.equal(v['--in-window'], '#000001');
  assert.equal(v['--in-bg'], '#000002');
  assert.equal(v['--in-text-muted'], '#000007');
  assert.equal(v['--in-own'], '#00000c');
  assert.equal(v['--in-radius'], '4px');
  assert.equal(v['--in-font-display'], 'D');
  assert.equal(v['--in-font-body'], 'B');
  assert.equal(v['--in-font-mono'], 'M');
});

test('applyTheme: variables on :root, data-scheme on .in for dark and light', () => {
  const a = target();
  applyTheme(DARK, a.to);
  assert.equal(a.props.get('--in-surface'), '#000003');
  assert.equal(a.attrs.get('data-scheme'), 'dark');
  applyTheme(LIGHT, a.to);
  assert.equal(a.attrs.get('data-scheme'), 'light');
  assert.equal(a.props.get('--in-radius'), '6px');
  assert.equal(a.props.get('color-scheme'), 'light');
});

test('startTheme applies the host theme and re-applies on onChanged', async () => {
  const a = target(), th = new FakeTheme(DARK);
  await startTheme({ theme: th }, a.to);
  assert.equal(a.attrs.get('data-scheme'), 'dark');
  th.set(LIGHT);
  assert.equal(a.attrs.get('data-scheme'), 'light');
  assert.equal(a.props.get('--in-radius'), '6px');
});

test('startTheme: no theme namespace falls back to the dark board set, never throws', async () => {
  const a = target();
  await startTheme({}, a.to);
  assert.equal(a.attrs.get('data-scheme'), 'dark');
  assert.equal(a.props.get('--in-bg'), FALLBACK_THEME.colors.background);
  assert.equal(a.props.get('--in-bg'), '#0b0f17');
  assert.equal(a.props.get('--in-radius'), '2px');
});

test('startTheme: a failing get falls back; a throwing onChanged does not stop it', async () => {
  const a = target(), th = new FakeTheme(LIGHT);
  th.fail = true;
  await startTheme({ theme: th }, a.to);
  assert.equal(a.props.get('--in-bg'), '#0b0f17');
  const b = target();
  const bad = { get: async () => LIGHT, onChanged: () => { throw new Error('x'); } } as unknown as ThemeNamespace;
  await startTheme({ theme: bad }, b.to);
  assert.equal(b.attrs.get('data-scheme'), 'light');
});

test('startTheme: a change during a pending get wins over its answer', async () => {
  const a = target();
  let release!: (t: ThemeInfo) => void;
  let handler!: (t: ThemeInfo) => void;
  const th = { get: () => new Promise<ThemeInfo>((r) => { release = r; }), onChanged: (h: (t: ThemeInfo) => void) => { handler = h; } } as unknown as ThemeNamespace;
  const p = startTheme({ theme: th }, a.to);
  handler(LIGHT);
  release(DARK);
  await p;
  assert.equal(a.attrs.get('data-scheme'), 'light');
});

test('UX-I-12: a light theme whose bad colour is Latte peach sets data-bad-ink', () => {
  const peach = (c: string): ThemeInfo => ({ ...LIGHT, colors: { ...LIGHT.colors, bad: c } });
  const { to, attrs } = target();
  applyTheme(peach('#fe640b'), to);
  assert.equal(attrs.get('data-bad-ink'), 'peach');
  applyTheme(peach('#FE640B'), to);
  assert.equal(attrs.get('data-bad-ink'), 'peach', 'case-insensitive');
  applyTheme(peach('#d20f39'), to);
  assert.equal(attrs.has('data-bad-ink'), false, 'another bad colour clears it');
  applyTheme(peach('#fe640b'), to);
  applyTheme({ ...DARK, colors: { ...DARK.colors, bad: '#fe640b' } }, to);
  assert.equal(attrs.has('data-bad-ink'), false, 'dark never sets it');
});

// The light-scheme inks the CSS mixes from the status colours reach 4.5:1 on Latte's page and surface grounds. The maths are host/src/themes/contrast.ts
// (WCAG 2 luminance with the 0.03928 threshold, sRGB mix); the shares are read from the shipped light block, so a change there is measured here.
test('UX-I-12: Latte inks reach 4.5:1 on the page and the surface', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../static/main.css', import.meta.url), 'utf8');
  type Rgb = [number, number, number];
  const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
  const lum = (c: Rgb): number => { const f = (v: number): number => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a: Rgb, b: Rgb): number => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const mix = (a: Rgb, p: number, b: Rgb): Rgb => [0, 1, 2].map((i) => a[i]! * p + b[i]! * (1 - p)) as Rgb;
  /** The share of `--in-<name>-ink` in the light block: `color-mix(in srgb,var(--in-<base>) N%,var(--in-text))`. */
  const share = (rule: string, name: string, base: string): number => {
    const m = new RegExp(`${rule.replace(/[[\]"=.]/g, '\\$&')}\\{[^}]*--in-${name}-ink:color-mix\\(in srgb,var\\(--in-${base}\\) (\\d+)%,var\\(--in-text\\)\\)`).exec(css);
    assert.ok(m !== null, `${name} ink is a colour-mix in the light block`);
    return Number(m[1]) / 100;
  };
  const light = '.in[data-scheme="light"]';
  const text = rgb('#4c4f69');
  const grounds = { page: rgb('#eff1f5'), surface: rgb('#e6e9ef') };
  const inks: Array<[string, Rgb]> = [
    ['ok', mix(rgb('#40a02b'), share(light, 'ok', 'ok'), text)],
    ['warn', mix(rgb('#df8e1d'), share(light, 'warn', 'warn'), text)],
    ['own (peach)', mix(rgb('#fe640b'), share(light, 'own', 'own'), text)],
    ['own (sky)', mix(rgb('#04a5e5'), share(light, 'own', 'own'), text)],
    ['bad (red)', mix(rgb('#d20f39'), share(light, 'bad', 'bad'), text)],
    ['bad (peach)', mix(rgb('#fe640b'), share(`${light}[data-bad-ink="peach"]`, 'bad', 'bad'), text)],
  ];
  for (const [name, ink] of inks) for (const [g, bg] of Object.entries(grounds)) assert.ok(ratio(ink, bg) >= 4.5, `${name} ink on the ${g}: ${ratio(ink, bg).toFixed(2)}`);
  // The measured values, so a silent change of the maths shows.
  assert.equal(ratio(inks[0]![1], grounds.page).toFixed(2), '5.05');
  assert.equal(ratio(inks[4]![1], grounds.surface).toFixed(2), '5.08');
  assert.equal(ratio(inks[4]![1], grounds.page).toFixed(2), '5.47');
  assert.equal(ratio(inks[5]![1], grounds.surface).toFixed(2), '4.57');
});
