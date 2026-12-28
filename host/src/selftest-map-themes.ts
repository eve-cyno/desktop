// Node-only self-test: the map plugin driven by the host's real appearance service, node dist/selftest-map-themes.js
// For every theme the product ships (Cyno, each bundled package's themes and every accent variant, and each font choice) the service's `pluginInfo` (what `theme.get`
// answers) goes through the page's own applyTheme and the canvas token reader readStyle, with the custom properties resolved from plugins/map/static/main.css the way
// the canvas's computed style resolves them. Checked: nothing throws, every canvas token is a colour, the label font strings are valid CSS font shorthands,
// FALLBACK_THEME is the Cyno theme the service answers. The contrast ratios of the canvas tokens against each theme's ground are printed as REPORT lines (a
// design question, not a pass/fail). The plugin must be built (this runs `node plugins/map/scripts/build.mjs` first). No output names a path.
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AppearanceStore } from './themes/appearancestore';
import { hexToRgba, ratio } from './themes/contrast';
import { FONT_STACKS } from './themes/roles';
import type { FontKey } from './themes/roles';
import { ThemePackages } from './themes/packages';
import { AppearanceService } from './themes/service';
import { PALETTE, paletteClass } from './appearance';
import { CYNO } from './themes/roles';
import { selftest } from './selfcheck';

const suite = selftest('map-themes');
let failed = 0;
const check = (label: string, ok: boolean, extra = '') => {
  if (!ok) failed++;
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const mapClass0 = paletteClass({ id: 'dev.evecyno.map' });
const repo = path.resolve(__dirname, '..', '..');
const plugin = path.join(repo, 'plugins', 'map');
const dynImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;   // the plugin is ES modules; this host is CommonJS (tsc would turn import() into require)

/** `--name:value` declarations of the rule(s) whose selector is exactly `selector`. */
function decls(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  let found = false;
  // Every rule with exactly this selector, in file order: the board's first, then the extension block's (a later declaration wins, as in the cascade).
  for (let i = css.indexOf(selector + '{'); i >= 0; i = css.indexOf(selector + '{', i + 1)) {
    const before = css.slice(0, i).trimEnd();
    if (before !== '' && !/[}{;,]$|\*\/$/.test(before)) continue;   // `.foo.map{` or `x .map{` is another selector: a rule starts at the file start or after `}`, `{`, `;` or a comment
    found = true;
    const body = css.slice(i + selector.length + 1, css.indexOf('}', i));
    for (const m of body.matchAll(/(--[a-z0-9-]+):([^;]+)/g)) out[m[1]] = m[2].trim();
  }
  if (!found) throw new Error(`no rule ${selector}`);
  return out;
}
/** Resolves var(--x) the way computed style does (a custom property referencing another is substituted). */
function resolve(vars: Record<string, string>, name: string, depth = 0): string {
  const v = vars[name] ?? '';
  if (depth > 8) throw new Error(`var cycle at ${name}`);
  return v.replace(/var\((--[a-z0-9-]+)\)/g, (_m, n: string) => resolve(vars, n, depth + 1));
}
// A CSS font shorthand "<size>px <family list>": families comma separated, each a quoted string or an identifier run; no stray punctuation.
const FAMILY = /^(?:"[^"\;{}]+"|'[^'\;{}]+'|-?[A-Za-z_][A-Za-z0-9_-]*(?: -?[A-Za-z_][A-Za-z0-9_-]*)*)$/;
function fontParses(font: string): boolean {
  const m = /^(?:\d+ )?(\d+(?:\.\d+)?)px (.+)$/.exec(font);
  if (!m) return false;
  const parts = m[2].split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.trim());
  return parts.length > 0 && parts.every(p => FAMILY.test(p));
}
const lum = (hex: string): [number, number, number] => { const c = hexToRgba(hex); return [c[0], c[1], c[2]]; };
const isColour = (v: string): boolean => /^#[0-9a-f]{3,8}$/i.test(v) || /^rgba?\([^)]*\)$/i.test(v);

async function main(): Promise<void> {
  const b = cp.spawnSync(process.execPath, [path.join(plugin, 'scripts', 'build.mjs')], { encoding: 'utf8', timeout: 180_000 });
  check('MT-build: the plugin builds', b.status === 0, String(b.status));
  if (b.status !== 0) return;
  const { applyTheme, FALLBACK_THEME } = await dynImport(pathToFileURL(path.join(plugin, 'build', 'src', 'pages', 'theme-view.js')).href);
  const { readStyle, CANVAS_TOKENS, LABEL_SIZE } = await dynImport(pathToFileURL(path.join(plugin, 'build', 'src', 'render', 'style.js')).href);
  const css = fs.readFileSync(path.join(plugin, 'static', 'main.css'), 'utf8');
  const base = decls(css, '.map'), light = decls(css, '.map[data-scheme="light"]');

  // The same wiring as the product: bundled packages all on, appearance store in a temp dir.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'map-themes-'));
  const store = new AppearanceStore(path.join(tmp, 'appearance.json'));
  const packages = new ThemePackages({ addedDir: path.join(tmp, 'themes'), bundledDir: path.join(__dirname, '..', 'themes'), bundledOn: () => store.get().bundled, log: () => undefined });
  packages.load();
  const bundledIds = packages.offers().map(o => o.id);
  store.set({ bundled: bundledIds });
  const svc = new AppearanceService({ store, packages });

  // Every theme x accent the user can pick.
  const combos: { label: string; theme: string; accent?: string }[] = [{ label: 'cyno', theme: 'cyno' }];
  for (const p of packages.list()) for (const t of p.themes) {
    if (t.variants.length === 0) combos.push({ label: t.key, theme: t.key });
    for (const v of t.variants) combos.push({ label: `${t.key}#${v.id}`, theme: t.key, accent: v.id });
  }
  const schemeOf = (c: { theme: string; accent?: string }): string => { store.set({ theme: c.theme, accents: c.accent ? { [c.theme]: c.accent } : {} }); return svc.effective().scheme; };
  check('MT-themes: the shipped themes include light and dark ones', combos.some(c => schemeOf(c) === 'light') && combos.some(c => schemeOf(c) === 'dark'), `${combos.length} combinations`);

  const fontKeys = Object.keys(FONT_STACKS.body) as FontKey[];
  const report: string[] = [];
  let n = 0, contrastChecked = 0;
  for (const c of combos) for (const font of [null, ...fontKeys]) {
    store.set({ theme: c.theme, accents: c.accent ? { [c.theme]: c.accent } : {}, fonts: { display: font, body: font, mono: font } });
    const info = svc.pluginInfo(mapClass0);
    const vars: Record<string, string> = {};
    const doc = { documentElement: { style: { setProperty: (k: string, v: string) => { vars[k] = v; }, colorScheme: '' } } };
    const attrs: Record<string, string> = {};
    const root = { setAttribute: (k: string, v: string) => { attrs[k] = v; } };
    const label = `${c.label}${font ? ` font ${font}` : ''}`;
    let style: any;
    try {
      applyTheme(doc, root, info);
      const get = (name: string): string => resolve({ ...vars, ...base, ...(attrs['data-scheme'] === 'light' ? light : {}) }, name);   // .map's own declarations win over the :root variables
      style = readStyle(get);
    } catch (e) { check(`MT-style: ${label}`, false, String((e as Error).message)); continue; }
    n++;
    const bad = CANVAS_TOKENS.filter((t: string) => !isColour(style.colors[t]));
    if (bad.length) check(`MT-colours: ${label}`, false, bad.join());
    if (!fontParses(`${LABEL_SIZE}px ${style.font}`) || !fontParses(`700 10px ${style.mono}`)) check(`MT-font: ${label}`, false, `${style.font} | ${style.mono}`);
    {   // The ring is at least 3:1 and the gate lines at least 2:1 (and not above 3:1 while the token is below it) against the ground, in every theme x accent.
      const gr = style.colors['--map-ground'];
      if (!(isColour(gr) && gr.startsWith('#') && gr.length === 7)) { check(`MT-contrast: ${label}`, false, `the ground "${gr}" is not a #rrggbb colour: the ratios cannot be checked`); continue; }
      const rr = ratio(lum(style.colors['--map-ring']), lum(gr)), gg = ratio(lum(style.colors['--map-gate']), lum(gr));
      const gateTok = resolve({ ...vars, ...base, ...(attrs['data-scheme'] === 'light' ? light : {}) }, '--map-gate'), gateBefore = ratio(lum(gateTok), lum(gr));
      if (rr < 3 || gg < 2 || (gateBefore < 3 && gg > 3) || (gateBefore < 2 && gg >= 2.1)) check(`MT-contrast: ${label}`, false, `ring ${rr.toFixed(2)} gate ${gg.toFixed(2)} (gate token ${gateBefore.toFixed(2)})`);
      contrastChecked++;
    }
    if (info.scheme !== attrs['data-scheme']) check(`MT-scheme: ${label}`, false, `${info.scheme} vs ${attrs['data-scheme']}`);
    if (font === null && (!c.accent || c.accent === 'rosewater' || c.theme === 'cyno')) {   // the tokens do not depend on the accent: one line per theme
      const g = style.colors['--map-ground'];
      if (isColour(g) && g.startsWith('#')) {
        const tokOf = (t: string): string => resolve({ ...vars, ...base, ...(attrs['data-scheme'] === 'light' ? light : {}) }, t);
        const before = ['--map-ring', '--map-gate'].map(t => `${t.slice(6)} ${ratio(lum(tokOf(t)), lum(g)).toFixed(2)}`).join(', ');
        const row = ['--map-ring', '--map-gate', '--map-stub', '--map-label', '--map-node-high', '--map-sec-05'].map(t => `${t.slice(6)} ${ratio(lum(style.colors[t]), lum(g)).toFixed(2)}`);
        report.push(`REPORT contrast ${c.label} (${info.scheme}) vs ground ${g}: ${row.join(', ')} (before the lift: ${before})`);
      }
    }
  }
  check('MT-all: every theme x accent x font reads without a throw, colours are colours, fonts parse', failed === 0, `${n} of ${combos.length * (fontKeys.length + 1)} combinations`);
  check('MT-contrast-all: the ring is 3:1 and the gate lines 2:1 against the ground in every theme x accent x font', failed === 0 && contrastChecked === n, `${contrastChecked} combinations`);
  for (const r of report) console.log(r);

  // FALLBACK_THEME is the Cyno theme the service answers (the page shows it when theme.get is missing, slow or failing).
  store.set({ theme: 'cyno', accents: {}, fonts: { display: null, body: null, mono: null } });
  const mapClass = paletteClass({ id: 'dev.evecyno.map' }), cyno = svc.pluginInfo(mapClass);
  // `own` is the plugin's palette slot (a hash of its id), so it is compared as "one of the palette colours"; the other eleven must be equal.
  const diff = Object.keys(cyno.colors).filter(k => k !== 'own' && (cyno.colors as Record<string, string>)[k].toLowerCase() !== (FALLBACK_THEME.colors as Record<string, string>)[k]?.toLowerCase());
  check('MT-fallback-own: FALLBACK_THEME.own is a palette colour', PALETTE.some(p => CYNO.roles[`--c-pal-${p.slot}` as keyof typeof CYNO.roles].toLowerCase() === FALLBACK_THEME.colors.own.toLowerCase()), `${FALLBACK_THEME.colors.own} vs the map's ${cyno.colors.own}`);
  check('MT-fallback-colours: FALLBACK_THEME colours = the Cyno theme the service answers', diff.length === 0, diff.map(k => `${k} ${(cyno.colors as Record<string, string>)[k]} vs ${(FALLBACK_THEME.colors as Record<string, string>)[k]}`).join('; '));
  check('MT-fallback-scheme: scheme, radius, id', cyno.scheme === FALLBACK_THEME.scheme && cyno.radius === FALLBACK_THEME.radius && cyno.id === FALLBACK_THEME.id, `${cyno.id} ${cyno.scheme} ${cyno.radius} vs ${FALLBACK_THEME.id} ${FALLBACK_THEME.scheme} ${FALLBACK_THEME.radius}`);
  check('MT-fallback-fonts: the fallback fonts are valid stacks', fontParses(`11px ${FALLBACK_THEME.fonts.body}`) && fontParses(`10px ${FALLBACK_THEME.fonts.mono}`), `${FALLBACK_THEME.fonts.body} | ${FALLBACK_THEME.fonts.mono}`);
  fs.rmSync(tmp, { recursive: true, force: true });
}

main().then(() => { suite.end(); process.exit(); }, e => { console.log('FAIL MT-run: ' + String((e as Error).message).slice(0, 200)); process.exit(1); });
