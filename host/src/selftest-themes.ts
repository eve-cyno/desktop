// Node-only self-test of the theme package format: node dist/selftest-themes.js
// The role table (roles.ts) and the strict theme.json parser (package.ts). Mostly pure; the stylesheet and host-page checks import hostscheme (which imports electron, unused here) and use one temp directory.
import schemaJson from './schemas/theme-package.v1.json';
import { ALPHA_KEYS, CYNO, FONT_NAMES, FONT_STACKS, ROLE_FALLBACKS, ROLE_KEYS } from './themes/roles';
import type { ResolvedPackage, ResolvedTheme, ThemePackage } from './themes/package';
import { ACCENT_CHECKS, HARD_CHECKS, LOW_ACCENT, REQUEST_MIN_DISTANCE, checkValues, hexToRgba, oklabDistance, over, ratio } from './themes/contrast';
import type { RoleKey, ThemeValues } from './themes/roles';
import { attrsFor, themesCss } from './themes/css';
import { PALETTE, fnv1a32, paletteClass } from './appearance';
import { APPEARANCE_DEFAULTS, AppearanceStore } from './themes/appearancestore';
import type { AppearanceData } from './themes/appearancestore';
import { ThemePackages, readPickedPackage } from './themes/packages';
import { AppearanceService } from './themes/service';
import type { FontKey } from './themes/roles';
import { DEFAULT_ATTRS, injectHtmlAttrs, hostBodyOf, selectHostFile } from './hostscheme';
import type { TextSize } from './textsize';
import { DEFAULT_TEXT_SIZE, TEXT_SIZES, fits, isTextSize, normalizeTextSize, scaleRect, scaledMin, stepBy, swallowsZoomKey, textSizeKeyAction } from './textsize';
import { slotBounds } from './slotgeom';
import { TextZoom } from './textzoom';
import type { AppearanceView, TextSizePct } from '../shared/hostui';
import { execFileSync } from 'node:child_process';
import { newApplyState, onAppearance, onSheetDone } from './themes/apply.gen';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MAX_LICENSE_BYTES, MAX_PACKAGES, MAX_THEMES, MAX_THEME_JSON_BYTES, MAX_VARIANTS, THEME_ID_RE, VARIANT_ID_RE, isPackageId, parsePackage, resolvePackage,
} from './themes/package';
import { selftest } from './selfcheck';

const suite = selftest('themes');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

// Text size (textsize.ts, pure): the steps, lenient normalize, stepping, the key mapper, scaled minimums, fits and slot rect scaling.
{
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  check('TSZ-steps: 90 100 110 125 150, default 100', eq(TEXT_SIZES, [90, 100, 110, 125, 150]) && DEFAULT_TEXT_SIZE === 100);
  check('TSZ-isTextSize: only the exact steps', TEXT_SIZES.every(isTextSize) && [105, '125', null, NaN, undefined, 100.5, 175].every(v => !isTextSize(v)));
  const norm: [unknown, number][] = [
    [undefined, 100], [null, 100], ['125', 100], [NaN, 100], [Infinity, 100], [{}, 100], [true, 100],
    [-5, 90], [0, 90], [89, 90], [1e9, 150], [151, 150], [90, 90], [150, 150], [125, 125],
    [94, 90], [95, 100], [96, 100], [104, 100], [105, 100], [106, 110], [117, 110], [117.5, 110], [118, 125], [137, 125], [137.5, 125], [138, 150], [-Infinity, 100],
  ];
  const badNorm = norm.filter(([i, o]) => normalizeTextSize(i) !== o).map(([i, o]) => `${String(i)}->${normalizeTextSize(i)} (want ${o})`);
  check('TSZ-normalize: missing, NaN, strings, clamp, snap to nearest, tie towards 100', badNorm.length === 0, badNorm.join(' '));
  check('TSZ-stepBy: one step, stops at both ends', stepBy(100, 1) === 110 && stepBy(100, -1) === 90 && stepBy(110, 1) === 125 && stepBy(125, 1) === 150 && stepBy(150, 1) === 150 && stepBy(90, -1) === 90 && stepBy(90, 1) === 100 && stepBy(150, -1) === 125);
  const k = (key: string, o: { control?: boolean; meta?: boolean; shift?: boolean; alt?: boolean; isAutoRepeat?: boolean; code?: string; type?: string } = {}, mac = false) =>
    textSizeKeyAction({ type: 'keyDown', key, control: false, meta: false, shift: false, alt: false, isAutoRepeat: false, ...o }, mac);
  const C = { control: true };
  check('TSZ-keys-up: Ctrl+= Ctrl++ (Shift too) and numpad plus', k('=', C) === 'up' && k('+', C) === 'up' && k('+', { ...C, shift: true }) === 'up' && k('=', { ...C, shift: true }) === 'up' && k('+', { ...C, code: 'NumpadAdd' }) === 'up' && k('Add', { ...C, code: 'NumpadAdd' }) === 'up');
  check('TSZ-keys-down: Ctrl+- Ctrl+_ and numpad minus', k('-', C) === 'down' && k('_', C) === 'down' && k('_', { ...C, shift: true }) === 'down' && k('-', { ...C, code: 'NumpadSubtract' }) === 'down' && k('Subtract', { ...C, code: 'NumpadSubtract' }) === 'down');
  check('TSZ-keys-reset: Ctrl+0 and numpad 0', k('0', C) === 'reset' && k('0', { ...C, code: 'Numpad0' }) === 'reset' && k('Insert', { ...C, code: 'Numpad0' }) === 'reset');
  check('TSZ-keys-modifier: no Ctrl gives nothing; Alt gives nothing; Cmd on macOS, Ctrl there gives nothing', k('=') === null && k('=', { shift: true }) === null && k('=', { ...C, alt: true }) === null && k('0', { ...C, alt: true }) === null
    && k('=', { meta: true }, true) === 'up' && k('-', { meta: true }, true) === 'down' && k('0', { meta: true }, true) === 'reset' && k('=', C, true) === null && k('=', { meta: true }) === null && k('=', { ...C, meta: true }) === null);
  check('TSZ-keys-repeat-and-type: auto-repeat and keyUp give nothing; other keys give nothing', k('=', { ...C, isAutoRepeat: true }) === null && k('=', { ...C, type: 'keyUp' }) === null && k('a', C) === null && k(')', { ...C, shift: true }) === null && k('1', C) === null && k('Control', C) === null);
  check('TSZ-swallow: every zoom chord is swallowed, repeats and Alt too, so the page never zooms', swallowsZoomKey({ type: 'keyDown', key: '=', control: true, meta: false }) && swallowsZoomKey({ type: 'keyDown', key: '0', control: false, meta: true })
    && swallowsZoomKey({ type: 'keyDown', key: '-', control: true, meta: false }) && !swallowsZoomKey({ type: 'keyDown', key: '=', control: false, meta: false }) && !swallowsZoomKey({ type: 'keyUp', key: '=', control: true, meta: false }) && !swallowsZoomKey({ type: 'keyDown', key: 'a', control: true, meta: false }));
  const base = { width: 960, height: 600 };
  const mins = TEXT_SIZES.map(s => scaledMin(base, s));
  check('TSZ-scaledMin: main minimum 960x600 times the step, no float drift (plan section 4 table)', eq(mins, [{ width: 864, height: 540 }, { width: 960, height: 600 }, { width: 1056, height: 660 }, { width: 1200, height: 750 }, { width: 1440, height: 900 }]), j(mins));
  check('TSZ-scaledMin: overview and pop-out rows of the table', eq(scaledMin({ width: 560, height: 320 }, 125), { width: 700, height: 400 }) && eq(scaledMin({ width: 360, height: 240 }, 110), { width: 396, height: 264 }) && eq(scaledMin({ width: 360, height: 240 }, 150), { width: 540, height: 360 }) && eq(scaledMin({ width: 560, height: 320 }, 90), { width: 504, height: 288 }));
  check('TSZ-scaledMin: rounds up, capped at the work area, never below 1', eq(scaledMin({ width: 361, height: 241 }, 110), { width: 398, height: 266 }) && eq(scaledMin(base, 150, { width: 1366, height: 728 }), { width: 1366, height: 728 }) && eq(scaledMin(base, 100, { width: 800, height: 500 }), { width: 800, height: 500 }) && eq(scaledMin(base, 125, { width: 1920, height: 1080 }), { width: 1200, height: 750 }));
  const fitRows: [TextSize, { width: number; height: number }, boolean][] = [
    [150, { width: 1920, height: 1080 }, true], [150, { width: 1440, height: 900 }, true], [150, { width: 1439, height: 900 }, false], [150, { width: 1440, height: 899 }, false],
    [125, { width: 1366, height: 768 }, true], [150, { width: 1366, height: 768 }, false], [110, { width: 1366, height: 768 }, true], [110, { width: 1280, height: 720 }, true], [125, { width: 1280, height: 720 }, false], [100, { width: 960, height: 600 }, true],
  ];
  const badFit = fitRows.filter(([s, w, ok]) => fits(base, s, w) !== ok).map(([s, w]) => `${s}@${w.width}x${w.height}`);
  check('TSZ-fits: a step fits when the scaled minimum fits the work area (plan section 4 examples)', badFit.length === 0, badFit.join(' '));
  const r = { left: 100.4, top: 50.5, right: 400.6, bottom: 250.2 };
  check('TSZ-scaleRect: edges times the factor, rounding left to slotBounds', eq(scaleRect(r, 1), r) && eq(scaleRect({ left: 10, top: 20, right: 110, bottom: 220 }, 1.5), { left: 15, top: 30, right: 165, bottom: 330 }));
  let edgeOk = true, edgeWhy = '';
  for (const f of [0.9, 1.1, 1.25, 1.5]) for (let x = 0; x < 400; x += 7) {
    const edge = 173.3 + x * 0.37; // a shared CSS edge between two slots, arbitrary fractions
    const a = slotBounds(scaleRect({ left: 10.2, top: 5.7, right: edge, bottom: 100.1 }, f)), b = slotBounds(scaleRect({ left: edge, top: 5.7, right: 900.9, bottom: 100.1 }, f));
    if (a.x + a.width !== b.x) { edgeOk = false; edgeWhy = `f=${f} edge=${edge}: ${a.x + a.width} vs ${b.x}`; }
  }
  check('TSZ-scaleRect+slotBounds: two slots sharing an edge neither overlap nor leave a gap at 0.9 / 1.1 / 1.25 / 1.5', edgeOk, edgeWhy);
  check('TSZ-scaleRect+slotBounds: a 1.5 view lands at the page rect times 1.5', eq(slotBounds(scaleRect({ left: 250, top: 42, right: 950, bottom: 600 }, 1.5)), { x: 375, y: 63, width: 1050, height: 837 }));
}

// The theme.json example of docs/theme-packages.md must load: the reference can never drift from the validator.
{
  const doc = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'theme-packages.md'), 'utf8');
  const m = /```json\n([\s\S]*?)\n```/.exec(doc);
  let ok = false, why = 'no json block';
  if (m) {
    try { const r = resolvePackage(parsePackage(Buffer.from(m[1], 'utf8'))); ok = r.refused.length === 0 && r.themes.length === 1; why = JSON.stringify(r.refused); } catch (e) { why = (e as Error).message; }
  }
  check('DOC-theme-example-loads: the theme.json example of docs/theme-packages.md parses and passes every rule', ok, why);
}

type J = Record<string, unknown>;
const buf = (o: unknown) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o), 'utf8');
const base = (): J => ({ schema: 1, id: 'dev.example.themes', name: 'A', author: 'x', version: '1.0.0', themes: [{ id: 't', name: 'T', scheme: 'dark' }] });
const withTheme = (t: J): J => ({ ...base(), themes: [{ id: 't', name: 'T', scheme: 'dark', ...t }] });
const ACC = (variants: J, def = 'sky'): J => ({ accents: { default: def, variants } });

/** Parses a value that must be accepted; a refusal is a failed check and yields an empty package, so later checks fail too. */
function parseOk(o: unknown): ThemePackage {
  try { return parsePackage(buf(o)); } catch (e) {
    check('parseOk', false, (e as Error).message);
    return { id: '', name: '', author: '', version: '', license: '', themes: [{ id: '', name: '', scheme: 'dark', fonts: {}, radius: {}, roles: {}, accents: null }] };
  }
}
/** The message of the error parsePackage throws on `input`, or null when it parses. */
function refusal(input: unknown): string | null {
  try { parsePackage(input instanceof Buffer ? input : buf(input)); return null; } catch (e) {
    const err = e as Error & { code?: string };
    if (err.code !== 'bad_params') return `WRONG CODE ${String(err.code)}: ${err.message}`;
    return err.message;
  }
}
const refused = (label: string, input: unknown, ...parts: string[]) => {
  const m = refusal(input);
  const ok = m !== null && !m.startsWith('WRONG CODE') && m.length <= 200 && parts.every(p => m.includes(p));
  check(label, ok, m === null ? 'was accepted' : ok ? '' : `message "${m}" lacks ${JSON.stringify(parts)}`);
};
const accepted = (label: string, input: unknown) => {
  const m = refusal(input);
  check(label, m === null, m ?? '');
};

// ---- role table
check('ROLES-counts', ROLE_KEYS.length === 47 && new Set(ROLE_KEYS).size === 47 && ALPHA_KEYS.size === 14, `${ROLE_KEYS.length}/${ALPHA_KEYS.size}`);
check('ROLES-order', ROLE_KEYS[0] === '--c-void' && ROLE_KEYS[46] === '--c-pal-gold' && ROLE_KEYS[5] === '--c-line-soft' && ROLE_KEYS.indexOf('--c-scrim-soft') === ROLE_KEYS.indexOf('--c-scrim-strong') + 1 &&
  ROLE_KEYS.indexOf('--c-focus') === ROLE_KEYS.indexOf('--c-bad') + 1);
check('ROLES-cyno-complete', ROLE_KEYS.every(k => /^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(CYNO.roles[k]) && (CYNO.roles[k].length === 9) === ALPHA_KEYS.has(k)));
check('ROLES-cyno-values', CYNO.roles['--c-void'] === '#06080c' && CYNO.roles['--c-glass'] === '#0b0f17c7' && CYNO.roles['--c-green-glow'] === '#5fd0a880' &&
  CYNO.roles['--c-scrim-strong'] === '#030508d1' && CYNO.roles['--c-scrim-soft'] === '#0305088c' && CYNO.roles['--c-focus'] === '#4ad6f5' && CYNO.roles['--c-line-soft'] === '#19223340' &&
  CYNO.glow === 45 && CYNO.scheme === 'dark');
// The fallback roles (a role a theme leaves unset takes another role of the same theme): each pair names two roles of the table, Cyno sets its own value.
// Cyno's focus ring is its ice, the colour the tile ring had before the role existed.
check('ROLES-fallbacks', j(ROLE_FALLBACKS) === j([['--c-focus', '--c-ice'], ['--c-scrim-soft', '--c-scrim']]) && ROLE_FALLBACKS.every(([k, from]) => ROLE_KEYS.includes(k) && ROLE_KEYS.includes(from) && ALPHA_KEYS.has(k) === ALPHA_KEYS.has(from)) &&
  CYNO.roles['--c-scrim-soft'] !== CYNO.roles['--c-scrim'] && CYNO.roles['--c-focus'] === CYNO.roles['--c-ice'] && Object.isFrozen(ROLE_FALLBACKS), j(ROLE_FALLBACKS));
check('ROLES-cyno-type', CYNO.fonts.display === 'space-grotesk' && CYNO.fonts.body === 'space-grotesk' && CYNO.fonts.mono === 'jetbrains-mono' &&
  CYNO.radius.base === 2 && CYNO.radius.sm === 3 && CYNO.radius.md === 4 && CYNO.radius.lg === 6);
check('ROLES-fonts', Object.keys(FONT_NAMES).join('|') === 'Space Grotesk|Figtree|JetBrains Mono|System default' && FONT_NAMES.Figtree === 'figtree' && FONT_NAMES['System default'] === 'system');
check('LIMITS-constants', MAX_THEME_JSON_BYTES === 262_144 && MAX_LICENSE_BYTES === 65_536 && MAX_THEMES === 8 && MAX_VARIANTS === 16 && MAX_PACKAGES === 16 &&
  THEME_ID_RE.test('mocha') && !THEME_ID_RE.test('Mocha') && VARIANT_ID_RE.test('rosewater') && !VARIANT_ID_RE.test('Sky'));

// ---- schema and role table agree
{
  const roles = (schemaJson as unknown as { $defs: { roles: { properties: Record<string, { $ref: string }> } } }).$defs.roles.properties;
  const keys = Object.keys(roles);
  check('SCHEMA-role-keys', keys.length === ROLE_KEYS.length + 1 && keys.includes('--k-glow') && ROLE_KEYS.every(k => keys.includes(k)));
  const hexa = keys.filter(k => roles[k].$ref === '#/$defs/hexa').sort();
  check('SCHEMA-alpha-keys', hexa.join() === [...ALPHA_KEYS].sort().join() && keys.filter(k => roles[k].$ref === '#/$defs/hex').length === ROLE_KEYS.length - ALPHA_KEYS.size);
}
check('ROLES-frozen', Object.isFrozen(CYNO) && Object.isFrozen(CYNO.roles) && Object.isFrozen(CYNO.fonts) && Object.isFrozen(CYNO.radius) && Object.isFrozen(FONT_NAMES));

// ---- PKG-minimal-valid
{
  const p = parseOk((base()));
  check('PKG-minimal-valid', p.id === 'dev.example.themes' && p.name === 'A' && p.author === 'x' && p.version === '1.0.0' && p.license === null &&
    p.themes.length === 1 && p.themes[0].id === 't' && p.themes[0].name === 'T' && p.themes[0].scheme === 'dark' && p.themes[0].accents === null &&
    Object.keys(p.themes[0].roles).length === 0 && Object.keys(p.themes[0].fonts).length === 0 && Object.keys(p.themes[0].radius).length === 0 && p.themes[0].glow === undefined);
}

// ---- PKG-full: every field, in order
{
  const p = parseOk(({
    ...base(), license: 'MIT',
    themes: [{
      id: 'mocha', name: 'Mocha', scheme: 'dark', fonts: { display: 'Figtree', body: 'System default', mono: 'JetBrains Mono' }, radius: { base: 6, sm: 4, md: 6, lg: 8 },
      roles: { '--c-void': '#1E1E2E', '--k-glow': 30 },
      accents: { default: 'sky', variants: { mauve: { '--c-ice': '#cba6f7', '--c-pal-violet': '#89dceb', '--k-glow': 10 }, sky: { '--c-ice': '#89dceb' }, rosewater: { '--c-ice': '#f5e0dc' } } },
    }],
  }));
  const t = p.themes[0];
  check('PKG-full', p.license === 'MIT' && t.fonts.display === 'figtree' && t.fonts.body === 'system' && t.fonts.mono === 'jetbrains-mono' && t.radius.lg === 8 &&
    t.roles['--c-void'] === '#1e1e2e' && t.roles['--k-glow' as never] === undefined && t.glow === 30 && t.accents !== null && t.accents.default === 'sky' &&
    t.accents.variants.map(v => v.id).join() === 'mauve,sky,rosewater' && t.accents.variants[0].glow === 10 && t.accents.variants[0].roles['--c-pal-violet'] === '#89dceb' &&
    t.accents.variants[0].roles['--c-ice'] === '#cba6f7');
}

// ---- PKG-unknown-key
refused('PKG-unknown-key-top', { ...base(), css: 'body{}' }, 'css');
refused('PKG-unknown-key-theme', withTheme({ layout: {} }), 'themes[0]', 'layout');
refused('PKG-unknown-key-role', withTheme({ roles: { '--c-unknown': '#ffffff' } }), 'themes[0].roles.--c-unknown');
refused('PKG-unknown-key-maxw', withTheme({ roles: { '--maxw': '#ffffff' } }), 'themes[0].roles.--maxw');
refused('PKG-unknown-key-variant-role', withTheme(ACC({ sky: { '--c-ice': '#ffffff', '--maxw': '#ffffff' } })), 'themes[0].accents.variants.sky.--maxw');

// ---- PKG-value-syntax
for (const [label, v] of [['short', '#fff'], ['name', 'red'], ['inject', '#ffffff; }'], ['rgba', 'rgba(0,0,0,.5)']] as const) {
  refused(`PKG-value-syntax-${label}`, withTheme({ roles: { '--c-fg': v } }), 'themes[0].roles.--c-fg');
}
for (const [label, v] of [['newline', '#ffffff\n'], ['comment', '#ffffff/*'], ['url', 'url(x)'], ['brace', '#ffffff}'], ['backslash', '#ffff\\ff'], ['quote', '#ffff"f'],
  ['squote', "#ffff'f"], ['lt', '<#ffffff'], ['at', '@#ffffff'], ['leading-space', ' #ffffff'], ['empty', '']] as const) {
  refused(`PKG-value-syntax-inject-${label}`, withTheme({ roles: { '--c-glass': v } }), 'themes[0].roles.--c-glass');
}
refused('PKG-value-syntax-alpha-on-opaque', withTheme({ roles: { '--c-fg': '#ffffff80' } }), 'themes[0].roles.--c-fg');
refused('PKG-value-syntax-non-string', withTheme({ roles: { '--c-fg': 16777215 } }), 'themes[0].roles.--c-fg');
refused('PKG-value-syntax-short-alpha', withTheme({ roles: { '--c-glass': '#fff8' } }), 'themes[0].roles.--c-glass');
{
  const p = parseOk((withTheme({ roles: { '--c-glass': '#FFFFFF80', '--c-ice': '#ABCDEF' } })));
  check('PKG-value-syntax-alpha-ok', p.themes[0].roles['--c-glass'] === '#ffffff80' && p.themes[0].roles['--c-ice'] === '#abcdef');
}
refused('PKG-value-syntax-variant', withTheme(ACC({ sky: { '--c-ice': '#fff' } })), 'themes[0].accents.variants.sky.--c-ice');

// ---- PKG-ids
for (const [label, id] of [['upper', 'Catppuccin'], ['dots', '../x'], ['one-part', 'catppuccin-themes'], ['two-parts', 'dev.catppuccin'], ['reserved', 'eve-cyno.host.themes'],
  ['long', 'dev.example.' + 'a'.repeat(89)]] as const) {
  refused(`PKG-ids-package-${label}`, { ...base(), id }, 'theme.json: id:');
}
accepted('PKG-ids-100', { ...base(), id: 'dev.example.' + 'a'.repeat(88) });
check('PKG-ids-isPackageId', isPackageId('dev.evecyno.theme.catppuccin') && isPackageId('dev.example.themes') && !isPackageId('eve-cyno.host.themes') &&
  !isPackageId('dev.catppuccin') && !isPackageId('../x') && !isPackageId('dev.example.' + 'a'.repeat(89)) && isPackageId('dev.example.' + 'a'.repeat(88)));
accepted('PKG-ids-ok-catppuccin', { ...base(), id: 'dev.evecyno.theme.catppuccin' });
refused('PKG-ids-theme-upper', withTheme({ id: 'Mocha' }), 'themes[0].id');
refused('PKG-ids-theme-dup', { ...base(), themes: [{ id: 't', name: 'T', scheme: 'dark' }, { id: 't', name: 'U', scheme: 'light' }] }, 'themes[1].id', 'duplicate');
for (const id of ['constructor', 'prototype', '__proto__']) refused(`PKG-ids-theme-${id}`, withTheme({ id }), 'themes[0].id');
accepted('PKG-ids-theme-hasown', withTheme({ id: 'hasown' }));
refused('PKG-ids-variant-upper', withTheme(ACC({ Sky: { '--c-ice': '#ffffff' } })), 'themes[0].accents.variants', 'Sky');
refused('PKG-ids-variant-injection', withTheme(ACC({ 'a"]{}': { '--c-ice': '#ffffff' } }, 'x')), 'themes[0].accents.variants');
for (const name of ['constructor', 'prototype', '__proto__', 'hasown']) {
  const r = refusal(withTheme(ACC({ [name]: { '--c-ice': '#ffffff' } }, name)));
  check(`PKG-ids-variant-${name}`, name === 'hasown' ? r === null : r !== null && !r.startsWith('WRONG CODE'), r ?? '');
}
refused('PKG-accents-default-constructor', withTheme(ACC({ sky: { '--c-ice': '#ffffff' } }, 'constructor')), 'themes[0].accents.default');
refused('PKG-ids-variant-long', withTheme(ACC({ ['a'.repeat(25)]: { '--c-ice': '#ffffff' } }, 'x')), 'themes[0].accents.variants');
refused('PKG-ids-bad-scheme', withTheme({ scheme: 'sepia' }), 'themes[0].scheme');

// ---- PKG-text
refused('PKG-text-newline-name', { ...base(), name: 'A\nB' }, 'name');
refused('PKG-text-zero-width-author', { ...base(), author: 'x​x' }, 'author');
refused('PKG-text-theme-name', withTheme({ name: 'T‮' }), 'themes[0].name');
refused('PKG-text-bad-version', { ...base(), version: '1.0' }, 'version');
refused('PKG-text-bad-license', { ...base(), license: 'MIT; rm' }, 'license');
accepted('PKG-text-spdx', { ...base(), license: 'Apache-2.0' });

// ---- PKG-limits
refused('PKG-limits-themes', { ...base(), themes: Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, name: 'T', scheme: 'dark' })) }, 'themes');
accepted('PKG-limits-themes-8', { ...base(), themes: Array.from({ length: 8 }, (_, i) => ({ id: `t${i}`, name: 'T', scheme: 'dark' })) });
{
  const vs = (n: number): J => Object.fromEntries(Array.from({ length: n }, (_, i) => [`v${String.fromCharCode(97 + i)}`, { '--c-ice': '#ffffff' }]));
  refused('PKG-limits-variants', withTheme(ACC(vs(17), 'va')), 'variants');
  accepted('PKG-limits-variants-16', withTheme(ACC(vs(16), 'va')));
}
refused('PKG-limits-name', { ...base(), name: 'n'.repeat(41) }, 'name');
accepted('PKG-limits-name-40', { ...base(), name: 'n'.repeat(40) });
refused('PKG-limits-theme-name', withTheme({ name: 'n'.repeat(33) }), 'themes[0].name');
refused('PKG-limits-author', { ...base(), author: 'n'.repeat(81) }, 'author');
refused('PKG-limits-bytes', Buffer.alloc(262_145, 0x20), '262144');
{
  // exactly the limit is accepted (pins > against >=), one byte over is refused
  const j = JSON.stringify(base());
  const pad = (n: number) => Buffer.from(j + ' '.repeat(n - Buffer.byteLength(j)), 'utf8');
  accepted('PKG-limits-bytes-exact', pad(262_144));
  refused('PKG-limits-bytes-over', pad(262_145), '262144');
  // the size is checked before parsing: a buffer that is not JSON at all is still refused for its size
  const m = refusal(Buffer.alloc(262_145, 0x7b));
  check('PKG-limits-before-parse', m !== null && m.includes('larger than') && !m.includes('JSON'), m ?? '');
}

// ---- PKG-fonts
{
  const p = parseOk((withTheme({ fonts: { display: 'Figtree' } })));
  check('PKG-fonts-figtree', p.themes[0].fonts.display === 'figtree' && p.themes[0].fonts.body === undefined);
}
refused('PKG-fonts-lowercase', withTheme({ fonts: { body: 'figtree' } }), 'themes[0].fonts.body', 'Space Grotesk', 'Figtree', 'JetBrains Mono', 'System default');
refused('PKG-fonts-comic', withTheme({ fonts: { mono: 'Comic Sans' } }), 'themes[0].fonts.mono', 'Space Grotesk', 'Figtree', 'JetBrains Mono', 'System default');
refused('PKG-fonts-unknown-role', withTheme({ fonts: { title: 'Figtree' } }), 'themes[0].fonts', 'title');

// ---- PKG-radius-glow
for (const [label, v] of [['13', 13], ['negative', -1], ['fraction', 2.5]] as const) refused(`PKG-radius-${label}`, withTheme({ radius: { base: v } }), 'themes[0].radius.base');
accepted('PKG-radius-0-12', withTheme({ radius: { base: 0, sm: 12 } }));
refused('PKG-radius-unknown', withTheme({ radius: { xl: 4 } }), 'themes[0].radius', 'xl');
refused('PKG-glow-101', withTheme({ roles: { '--k-glow': 101 } }), 'themes[0].roles.--k-glow');
refused('PKG-glow-percent', withTheme({ roles: { '--k-glow': '45%' } }), 'themes[0].roles.--k-glow');
refused('PKG-glow-variant', withTheme(ACC({ sky: { '--c-ice': '#ffffff', '--k-glow': 101 } })), 'themes[0].accents.variants.sky.--k-glow');
accepted('PKG-glow-0-100', withTheme({ roles: { '--k-glow': 0 } }));

// ---- PKG-accents
refused('PKG-accents-default-missing', withTheme(ACC({ mauve: { '--c-ice': '#ffffff' } }, 'sky')), 'themes[0].accents.default');
refused('PKG-accents-no-ice', withTheme(ACC({ sky: { '--c-ok': '#ffffff' } })), 'themes[0].accents.variants.sky', '--c-ice');
refused('PKG-accents-empty', withTheme(ACC({}, 'sky')), 'themes[0].accents.variants');
refused('PKG-accents-scheme-key', withTheme(ACC({ sky: { '--c-ice': '#ffffff', scheme: 'light' } })), 'themes[0].accents.variants.sky.scheme');
refused('PKG-accents-no-default', withTheme({ accents: { variants: { sky: { '--c-ice': '#ffffff' } } } }), 'themes[0].accents', 'default');
{
  const raw = withTheme(ACC({ sky: { '--c-ice': '#ffffff', '--c-pal-violet': '#123456' } }));
  const p = parseOk((raw));
  check('PKG-accents-pal-violet', p.themes[0].accents?.variants[0].roles['--c-pal-violet'] === '#123456');
}

// ---- PKG-proto
{
  const before = Object.keys(Object.prototype).length;
  refused('PKG-proto-top', '{"__proto__":{"polluted":1},"schema":1,"id":"dev.example.themes","name":"A","author":"x","version":"1.0.0","themes":[{"id":"t","name":"T","scheme":"dark"}]}', 'theme.json: __proto__: keys are not allowed');
  refused('PKG-proto-roles', '{"schema":1,"id":"dev.example.themes","name":"A","author":"x","version":"1.0.0","themes":[{"id":"t","name":"T","scheme":"dark","roles":{"__proto__":{"polluted":1}}}]}', 'theme.json: __proto__: keys are not allowed');
  refused('PKG-proto-variants', '{"schema":1,"id":"dev.example.themes","name":"A","author":"x","version":"1.0.0","themes":[{"id":"t","name":"T","scheme":"dark","accents":{"default":"sky","variants":{"__proto__":{"--c-ice":"#ffffff"}}}}]}', 'theme.json: __proto__: keys are not allowed');
  refused('PKG-proto-constructor-top', { ...base(), constructor: {} }, 'theme.json: constructor: unknown key');
  refused('PKG-proto-constructor-roles', withTheme({ roles: { constructor: '#ffffff' } }), 'themes[0].roles.constructor');
  refused('PKG-proto-prototype-roles', withTheme({ roles: { prototype: '#ffffff' } }), 'themes[0].roles.prototype');
  check('PKG-proto-untouched', Object.keys(Object.prototype).length === before && ({} as J).polluted === undefined && ({} as J).ice === undefined);
}

// ---- PKG-schema-version and malformed input
refused('PKG-schema-version', { ...base(), schema: 2 }, 'unsupported theme.json schema 2');
check('PKG-schema-version-exact', refusal({ ...base(), schema: 2 }) === 'unsupported theme.json schema 2');
refused('PKG-schema-missing', (() => { const b = base(); delete b.schema; return b; })(), 'schema');
refused('PKG-schema-string', { ...base(), schema: '1' }, 'schema');
check('PKG-not-json', refusal(Buffer.from('not json at all')) === 'theme.json: not valid JSON');
check('PKG-not-json-bytes', refusal(Buffer.from([0xff, 0xfe, 0x00, 0x7b])) === 'theme.json: not valid JSON');
refused('PKG-array-top', '[]', 'theme.json');
refused('PKG-null-top', 'null', 'theme.json');

// ---- contrast, accent and request-state checks
type Roles = Partial<Record<RoleKey, string>>;
const rgb3 = (h: string) => hexToRgba(h).slice(0, 3) as [number, number, number];
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
/**
 * The keyboard focus ring (--c-focus, on every focusable control) against each surface a control sits on:
 * the window background (--c-window), the window (void), a bar or dialog, a tile (glass over the window), a settings slab (glass-panel over
 * the window) and a raised surface (nebula over the window).
 * The ring is 2 px wide and drawn 2 or 3 px off the control, so only these grounds touch it; WCAG 2.2 (1.4.11 and 2.4.13) asks 3:1.
 */
const FOCUS_MIN = 3;
const focusRatios = (r: Record<RoleKey, string>): Record<string, number> => {
  const v = rgb3(r['--c-void']);
  const g: Record<string, [number, number, number]> = { window: rgb3(r['--c-window']), void: v, 'void-2': rgb3(r['--c-void-2']), glass: over(hexToRgba(r['--c-glass']), v), panel: over(hexToRgba(r['--c-glass-panel']), v), nebula: over(hexToRgba(r['--c-nebula']), v) };
  return Object.fromEntries(Object.entries(g).map(([k, c]) => [k, ratio(rgb3(r['--c-focus']), c)]));
};
/**
 * CIEDE2000 colour difference between two opaque `#rrggbb` colours (sRGB, D65 CIELAB): the CIE's perceptual difference formula, which
 * weights hue where the plain OKLab distance (contrast.ts, the request rule's "same colour") under-reads light warm colours.
 * ALERT_MIN, 10: about 1 is a just-noticeable difference and 10 reads as a different colour at a glance (data-viz palettes for
 * categories ask 10 or more). Catppuccin's two reds are 4.5 (Macchiato) to 9.2 (Latte) apart; every accent the package offers is
 * 15 or more from its alert.
 */
const ALERT_MIN = 10;
function deltaE2000(a: string, b: string): number {
  const lab = (h: string): [number, number, number] => {
    const [r, g, bl] = rgb3(h).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * bl) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * bl), z = f((0.0193 * r + 0.1192 * g + 0.9505 * bl) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  return deltaE2000Lab(lab(a), lab(b));
}
function deltaE2000Lab(A: [number, number, number], B: [number, number, number]): number {
  const rad = Math.PI / 180, p7 = (v: number) => Math.sqrt(v ** 7 / (v ** 7 + 25 ** 7));
  const G = 0.5 * (1 - p7((Math.hypot(A[1], A[2]) + Math.hypot(B[1], B[2])) / 2)), a1 = (1 + G) * A[1], a2 = (1 + G) * B[1];
  const c1 = Math.hypot(a1, A[2]), c2 = Math.hypot(a2, B[2]), h1 = (Math.atan2(A[2], a1) / rad + 360) % 360, h2 = (Math.atan2(B[2], a2) / rad + 360) % 360;
  const dh = c1 * c2 === 0 ? 0 : Math.abs(h2 - h1) <= 180 ? h2 - h1 : h2 - h1 > 180 ? h2 - h1 - 360 : h2 - h1 + 360;
  const dL = B[0] - A[0], dC = c2 - c1, dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh * rad) / 2), L = (A[0] + B[0]) / 2, C = (c1 + c2) / 2;
  const H = c1 * c2 === 0 ? h1 + h2 : Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;
  const T = 1 - 0.17 * Math.cos((H - 30) * rad) + 0.24 * Math.cos(2 * H * rad) + 0.32 * Math.cos((3 * H + 6) * rad) - 0.2 * Math.cos((4 * H - 63) * rad);
  const Sl = 1 + (0.015 * (L - 50) ** 2) / Math.sqrt(20 + (L - 50) ** 2), Sc = 1 + 0.045 * C, Sh = 1 + 0.015 * C * T;
  const Rt = -2 * p7(C) * Math.sin(60 * Math.exp(-(((H - 275) / 25) ** 2)) * rad);
  return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
}
{ // DE2000-reference: Sharma, Wu and Dalal's published test pairs (CIELAB in, CIEDE2000 out), including the hue-wrap and blue-region cases.
  const ref: [[number, number, number], [number, number, number], number][] = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425], [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615], [[50, 2.8361, -74.02], [50, 0, -82.7485], 3.4412],
    [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1.0], [[50, 0, 0], [50, -1, 2], 2.3669], [[50, 2.5, 0], [50, 0, -2.5], 4.3065], [[50, 2.5, 0], [73, 25, -18], 27.1492],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644]];
  const off = ref.map(([a, b, w]) => ({ w, got: deltaE2000Lab(a, b) })).filter(x => !near(x.got, x.w, 0.00005));
  check('DE2000-reference', off.length === 0 && near(deltaE2000('#ffffff', '#ffffff'), 0, 1e-9), j(off));
}
const focusLow = (r: Record<RoleKey, string>): string[] => Object.entries(focusRatios(r)).filter(([, x]) => !(x >= FOCUS_MIN)).map(([k, x]) => `${k} ${x.toFixed(2)}`);
check('FOCUS-cyno', focusLow(CYNO.roles).length === 0 && near(Math.min(...Object.values(focusRatios(CYNO.roles))), 10.16, 0.01), j(focusRatios(CYNO.roles)));
// Negative control: a window background the ring cannot be seen on is caught, and only there.
check('FOCUS-window-caught', j(focusLow({ ...CYNO.roles, '--c-window': CYNO.roles['--c-focus'] })) === j(['window 1.00']), j(focusLow({ ...CYNO.roles, '--c-window': CYNO.roles['--c-focus'] })));
check('CON-limits', LOW_ACCENT === 3 && REQUEST_MIN_DISTANCE === 0.02 && HARD_CHECKS.length === 10 && ACCENT_CHECKS.length === 4);
{
  const r1 = ratio(rgb3('#e8eef7'), rgb3('#06080c')), r2 = ratio(rgb3('#838ba7'), rgb3('#414559'));
  check('CON-formula', near(r1, 17.18, 0.01) && near(r2, 2.80, 0.01), `${r1.toFixed(3)} ${r2.toFixed(3)}`);
}
{
  const r = checkValues(CYNO, true);
  check('CON-cyno-passes', r.fail === null && r.low === false, String(r.fail));
}

/** `#rrggbb` + percent as a `#rrggbbaa` colour (what `color-mix(in srgb, X p%, transparent)` stores); the same rounding as scripts/build-catppuccin.mjs. */
const withAlpha = (h: string, pct: number) => h + Math.round((pct * 255) / 100).toString(16).padStart(2, '0');
interface Pal { [k: string]: string }
/** The role map of the Catppuccin package draft: the shared mapping, then the per-theme overrides. */
function ctpRoles(c: Pal, o: Roles = {}): Roles {
  const m: Roles = {
    '--c-window': c.crust, '--c-void': c.base, '--c-void-2': c.mantle, '--c-nebula': c.surface0, '--c-nebula-2': c.surface1,
    '--c-line': c.surface1, '--c-line-soft': c.surface0,
    '--c-fg': c.text, '--c-fg-muted': c.subtext0, '--c-fg-dim': c.overlay1,
    '--c-ice': c.sky, '--c-ice-2': c.sapphire, '--c-red': c.peach, '--c-red-2': c.yellow, '--c-red-glow': withAlpha(c.peach, 55),
    '--c-blue': c.blue, '--c-blue-2': c.lavender, '--c-blue-glow': withAlpha(c.blue, 55), '--c-green': c.teal, '--c-green-glow': withAlpha(c.teal, 50),
    '--c-white-hot': c.rosewater, '--c-ok': c.green, '--c-warn': c.yellow, '--c-bad': c.red, '--c-focus': c.lavender,
    '--c-frame': c.mantle, '--c-map': c.crust, '--c-stripe-a': c.crust, '--c-stripe-b': c.mantle,
    '--c-glass': withAlpha(c.mantle, 78), '--c-glass-head': withAlpha(c.mantle, 80), '--c-glass-panel': withAlpha(c.mantle, 70), '--c-glass-chip': withAlpha(c.surface0, 60),
    '--c-well': withAlpha(c.crust, 60), '--c-well-soft': withAlpha(c.crust, 40), '--c-scrim': withAlpha(c.crust, 74), '--c-scrim-strong': withAlpha(c.crust, 82), '--c-scrim-soft': withAlpha(c.crust, 55), '--c-shadow': withAlpha(c.crust, 70),
    '--c-pal-blue': c.blue, '--c-pal-orange': c.peach, '--c-pal-green': c.teal, '--c-pal-magenta': c.pink, '--c-pal-lime': c.green, '--c-pal-violet': c.mauve, '--c-pal-rose': c.maroon, '--c-pal-gold': c.yellow,
  };
  return { ...m, ...o };
}
const LATTE: Pal = {
  rosewater: '#dc8a78', flamingo: '#dd7878', pink: '#ea76cb', mauve: '#8839ef', red: '#d20f39', maroon: '#e64553', peach: '#fe640b', yellow: '#df8e1d',
  green: '#40a02b', teal: '#179299', sky: '#04a5e5', sapphire: '#209fb5', blue: '#1e66f5', lavender: '#7287fd',
  text: '#4c4f69', subtext1: '#5c5f77', subtext0: '#6c6f85', overlay2: '#7c7f93', overlay1: '#8c8fa1', overlay0: '#9ca0b0',
  surface2: '#acb0be', surface1: '#bcc0cc', surface0: '#ccd0da', base: '#eff1f5', mantle: '#e6e9ef', crust: '#dce0e8',
};
const FRAPPE: Pal = {
  rosewater: '#f2d5cf', flamingo: '#eebebe', pink: '#f4b8e4', mauve: '#ca9ee6', red: '#e78284', maroon: '#ea999c', peach: '#ef9f76', yellow: '#e5c890',
  green: '#a6d189', teal: '#81c8be', sky: '#99d1db', sapphire: '#85c1dc', blue: '#8caaee', lavender: '#babbf1',
  text: '#c6d0f5', subtext1: '#b5bfe2', subtext0: '#a5adce', overlay2: '#949cbb', overlay1: '#838ba7', overlay0: '#737994',
  surface2: '#626880', surface1: '#51576d', surface0: '#414559', base: '#303446', mantle: '#292c3c', crust: '#232634',
};
const ACCENTS = ['rosewater', 'flamingo', 'pink', 'mauve', 'red', 'maroon', 'peach', 'yellow', 'green', 'teal', 'sky', 'sapphire', 'blue', 'lavender'];
/** The draft's accent variants: the accent, and the slot or status colour it takes moves to sky (green -> teal, yellow -> peach); red and maroon move the alert to peach and the orange slot to sky. */
function accentVariant(c: Pal, a: string): Roles {
  const r: Roles = { '--c-ice': c[a] };
  const moves: Record<string, Roles> = {
    pink: { '--c-pal-magenta': c.sky }, mauve: { '--c-pal-violet': c.sky }, red: { '--c-bad': c.peach, '--c-pal-orange': c.sky }, maroon: { '--c-pal-rose': c.sky, '--c-bad': c.peach, '--c-pal-orange': c.sky },
    peach: { '--c-pal-orange': c.sky }, yellow: { '--c-warn': c.peach, '--c-pal-gold': c.sky }, green: { '--c-ok': c.teal, '--c-pal-lime': c.sky },
    teal: { '--c-pal-green': c.sky }, blue: { '--c-pal-blue': c.sky },
  };
  return { ...r, ...moves[a] };
}
function pkgOf(themes: ThemePackage['themes']): ThemePackage {
  return { id: 'dev.example.ctp', name: 'Ctp', author: 'x', version: '1.0.0', license: null, themes };
}
function ctpTheme(id: string, c: Pal, overrides: Roles, def: string, extra: Partial<ThemePackage['themes'][number]> = {}): ThemePackage['themes'][number] {
  return {
    id, name: id, scheme: id === 'latte' ? 'light' : 'dark', fonts: {}, radius: {}, roles: ctpRoles(c, overrides),
    accents: { default: def, variants: ACCENTS.map(a => ({ id: a, roles: accentVariant(c, a) })) }, ...extra,
  };
}
const LATTE_OVER: Roles = {
  '--c-line': LATTE.surface2, '--c-fg-muted': LATTE.subtext1, '--c-fg-dim': LATTE.subtext0, '--c-white-hot': LATTE.base, '--c-focus': LATTE.blue,
  '--c-well': withAlpha(LATTE.crust, 70), '--c-scrim': withAlpha(LATTE.text, 40), '--c-scrim-strong': withAlpha(LATTE.text, 55), '--c-scrim-soft': withAlpha(LATTE.text, 30), '--c-shadow': withAlpha(LATTE.text, 22),
};
const reasonsOf = (r: ResolvedPackage) => r.refused.map(x => `${x.theme}${x.variant ? '/' + x.variant : ''}: ${x.reason}`).join(' | ');

// CON-frappe-overlay1: the shared mapping's dim colour (overlay1) is 2.80:1 on the raised surface
{
  const r = resolvePackage(pkgOf([ctpTheme('frappe', FRAPPE, {}, 'sky')]));
  check('CON-frappe-overlay1', r.themes.length === 0 && r.refused.length === 1 && r.refused[0].reason === 'dim text on raised surface is 2.80:1, needs 3:1' && r.refused[0].variant === undefined, reasonsOf(r));
  const ok = resolvePackage(pkgOf([ctpTheme('frappe', FRAPPE, { '--c-fg-dim': FRAPPE.overlay2 }, 'sky')]));
  check('CON-frappe-overlay2-loads', ok.themes.length === 1 && ok.themes[0].variants.length === 14 && ok.refused.length === 0, reasonsOf(ok));
}
// CON-latte-default and CON-latte-low-nine
{
  const bad = resolvePackage(pkgOf([ctpTheme('latte', LATTE, LATTE_OVER, 'sky')]));
  check('CON-latte-default', bad.themes.length === 0 && bad.refused.length === 1 && bad.refused[0].variant === undefined &&
    bad.refused[0].reason === 'accent text on the window is 2.47:1, needs 3:1', reasonsOf(bad));
  const good = resolvePackage(pkgOf([ctpTheme('latte', LATTE, LATTE_OVER, 'mauve')]));
  const sky = good.themes[0]?.variants.find(v => v.id === 'sky');
  check('CON-latte-mauve-loads', good.themes.length === 1 && good.refused.length === 0 && sky?.low === true, reasonsOf(good));
  const low = (good.themes[0]?.variants ?? []).filter(v => v.low).map(v => v.id).sort().join(',');
  const want = 'rosewater,flamingo,pink,peach,yellow,green,sky,sapphire,lavender'.split(',').sort().join(',');
  check('CON-latte-low-nine', low === want && (good.themes[0]?.variants.length ?? 0) === 14, low);
  const keys = good.themes[0]?.touched ?? [];
  check('CON-latte-touched', keys.includes('--c-ice') && keys.includes('--c-pal-violet') && keys.includes('--c-bad') && keys.includes('--c-warn') && !keys.includes('--c-fg'), keys.join(','));
  check('CON-latte-effective', good.themes[0]?.key === 'pkg:dev.example.ctp/latte' && good.themes[0]?.values.roles['--c-void'] === '#eff1f5' &&
    good.themes[0]?.values.roles['--c-void-2'] === '#e6e9ef' && sky?.values.roles['--c-ice'] === LATTE.sky && sky?.values.roles['--c-fg'] === LATTE.text &&
    good.themes[0]?.defaultAccent === 'mauve' && sky?.name === 'Sky' && good.themes[0]?.variants[0].name === 'Rosewater' && CYNO.roles['--c-void'] === '#06080c');
}
// CON-glass-composite: the tile ground is --c-glass composited over void; chip over void-2; the request bar a 16 % mix into void-2
{
  const failOf = (r: Roles, d = true) => checkValues({ ...CYNO, roles: { ...CYNO.roles, ...r } }, d).fail;
  check('CON-glass-composite-transparent', failOf({ '--c-glass': '#ffffff00' }) === null, String(failOf({ '--c-glass': '#ffffff00' })));
  check('CON-glass-composite-half', failOf({ '--c-glass': '#ffffff80' }) === 'fg on tiles is 3.21:1, needs 4.5:1', String(failOf({ '--c-glass': '#ffffff80' })));
  check('CON-chip-ground', failOf({ '--c-glass-chip': '#d0d8e880' }, false) === 'dim text on chips is 1.40:1, needs 3:1', String(failOf({ '--c-glass-chip': '#d0d8e880' }, false)));
  check('CON-request-bar-ground', failOf({ '--c-ice': '#3a6a7a' }) === 'request label on the request title bar is 2.85:1, needs 3:1', String(failOf({ '--c-ice': '#3a6a7a' })));
  check('CON-malformed-fails', (failOf({ '--c-fg': 'zzz' }, false) ?? '').startsWith('fg on the window is') && failOf({ '--c-ice': 'zzz' }) !== null && failOf({ '--c-pal-gold': 'zzz' }) !== null,
    `${failOf({ '--c-fg': 'zzz' }, false)} | ${failOf({ '--c-pal-gold': 'zzz' })}`);
}
// request-state rule
const cynoPkg = (variants: { id: string; roles: Roles }[], themeRoles: Roles = {}, def = variants[0].id): ThemePackage =>
  pkgOf([{ id: 't', name: 'T', scheme: 'dark', fonts: {}, radius: {}, roles: themeRoles, accents: { default: def, variants } }]);
{
  const r = resolvePackage(cynoPkg([
    { id: 'ok', roles: { '--c-ice': '#4ad6f5' } }, { id: 'eqblue', roles: { '--c-ice': CYNO.roles['--c-pal-blue'] } },
    { id: 'eqbad', roles: { '--c-ice': CYNO.roles['--c-bad'] } }, { id: 'eqok', roles: { '--c-ice': CYNO.roles['--c-ok'] } },
    { id: 'eqwarn', roles: { '--c-ice': CYNO.roles['--c-warn'] } }, { id: 'fine', roles: { '--c-ice': '#40c8e8' } },
  ]));
  const why = (v: string) => r.refused.find(x => x.variant === v)?.reason;
  check('CON-request-equal', r.themes.length === 1 && r.themes[0].variants.map(v => v.id).join() === 'ok,fine' &&
    why('eqblue') === 'the accent is the same colour as the blue plugin colour' && why('eqbad') === 'the accent is the same colour as the alert colour' &&
    why('eqok') === 'the accent is the same colour as the ok colour' && why('eqwarn') === 'the accent is the same colour as the attention colour', reasonsOf(r));
}
{
  const slots: [RoleKey, string][] = [
    ['--c-pal-blue', 'the blue plugin colour'], ['--c-pal-orange', 'the orange plugin colour'], ['--c-pal-green', 'the green plugin colour'],
    ['--c-pal-magenta', 'the magenta plugin colour'], ['--c-pal-lime', 'the lime plugin colour'], ['--c-pal-violet', 'the violet plugin colour'],
    ['--c-pal-rose', 'the rose plugin colour'], ['--c-pal-gold', 'the gold plugin colour'],
    ['--c-ok', 'the ok colour'], ['--c-warn', 'the attention colour'], ['--c-bad', 'the alert colour'],
  ];
  const bad = slots.filter(([k, what]) => checkValues({ ...CYNO, roles: { ...CYNO.roles, '--c-ice': '#e8a0ff', [k]: '#e8a0ff' } }, false).fail !== `the accent is the same colour as ${what}`);
  check('CON-request-slot-names', bad.length === 0, bad.map(b => b[0]).join());
}
// base of a theme with variants: the request rule applies to it too
{
  const r = resolvePackage(cynoPkg([{ id: 'ok', roles: { '--c-ice': '#40c8e8' } }], { '--c-ice': CYNO.roles['--c-pal-blue'] }));
  check('CON-request-base-with-variants', r.themes.length === 0 && r.refused.length === 1 && r.refused[0].variant === undefined &&
    r.refused[0].reason === 'the accent is the same colour as the blue plugin colour', reasonsOf(r));
}
// a refused theme lists its own reason only, not the refusals of the variants checked before the failing default
{
  const r = resolvePackage(cynoPkg([
    { id: 'eqbad', roles: { '--c-ice': CYNO.roles['--c-bad'] } }, { id: 'eqblue', roles: { '--c-ice': CYNO.roles['--c-pal-blue'] } },
  ], {}, 'eqblue'));
  check('CON-refused-theme-lists-only-itself', r.themes.length === 0 && r.refused.length === 1 && r.refused[0].variant === undefined && r.refused[0].theme === 't' &&
    r.refused[0].reason === 'the accent is the same colour as the blue plugin colour', reasonsOf(r));
}
{
  const d1 = oklabDistance('#4ad6f4', '#4ad6f5'), d2 = oklabDistance('#40c8e8', '#4ad6f5');
  check('CON-request-near-distance', near(d1, 0.0015, 0.0003) && near(d2, 0.040, 0.002), `${d1.toFixed(4)} ${d2.toFixed(4)}`);
  const r = resolvePackage(cynoPkg([
    { id: 'base', roles: { '--c-ice': '#e8a0ff' } }, { id: 'copy', roles: { '--c-ice': '#4ad6f4' } }, { id: 'apart', roles: { '--c-ice': '#40c8e8' } },
  ], { '--c-pal-blue': '#4ad6f5', '--c-ice': '#e8a0ff' }));
  check('CON-request-near', r.themes.length === 1 && r.themes[0].variants.map(v => v.id).join() === 'base,apart' && r.refused.length === 1 && r.refused[0].variant === 'copy' &&
    r.refused[0].reason === 'the accent is the same colour as the blue plugin colour', reasonsOf(r));
}
{
  const r = resolvePackage(cynoPkg([{ id: 'a', roles: {} }], { '--c-warn': '#403a20' }));
  const w = r.themes[0]?.values.roles['--c-warn'];
  check('CON-status-advisory', r.themes.length === 1 && r.refused.length === 0 && w === '#403a20' && ratio(rgb3('#403a20'), rgb3('#06080c')) < 3);
}
{
  const r = resolvePackage(cynoPkg([
    { id: 'a', roles: { '--c-ice': '#4ad6f5' } }, { id: 'dull', roles: { '--c-ice': '#40c8e8', '--c-fg-dim': '#10161f' } },
  ]));
  check('CON-variant-only', r.themes.length === 1 && r.themes[0].variants.map(v => v.id).join() === 'a' && r.refused.length === 1 &&
    r.refused[0].variant === 'dull' && r.refused[0].theme === 't' && r.refused[0].reason.startsWith('dim text on ') && r.themes[0].touched.join() === '--c-fg-dim,--c-ice,--c-focus', reasonsOf(r));
  const t = resolvePackage(cynoPkg([{ id: 'a', roles: { '--c-ice': '#4ad6f5' } }], { '--c-fg': '#303840' }));
  check('CON-base-fails-theme', t.themes.length === 0 && t.refused.length === 1 && t.refused[0].variant === undefined && t.refused[0].reason.startsWith('fg on the window is '), reasonsOf(t));
  const bare = resolvePackage(pkgOf([{ id: 'b', name: 'B', scheme: 'dark', fonts: {}, radius: {}, roles: { '--c-ice': '#202830' }, accents: null }]));
  check('CON-no-variants-accent', bare.themes.length === 0 && bare.refused[0]?.reason.startsWith('accent text on the window is '), reasonsOf(bare));
  const plain = resolvePackage(pkgOf([{ id: 'p', name: 'P', scheme: 'dark', fonts: { body: 'figtree' }, radius: { lg: 9 }, roles: {}, glow: 10, accents: null }]));
  check('CON-plain-theme', plain.themes.length === 1 && plain.themes[0].defaultAccent === null && plain.themes[0].values.fonts.body === 'figtree' &&
    plain.themes[0].values.fonts.display === 'space-grotesk' && plain.themes[0].values.radius.lg === 9 && plain.themes[0].values.radius.base === 2 && plain.themes[0].values.glow === 10);
}
// FB-*: a fallback role (ROLE_FALLBACKS) a theme leaves unset takes its source role when the theme or variant sets that, else Cyno's value; a set value is kept.
{
  const scr = '#4c4f6966', own = '#4c4f6933';
  const unset = resolvePackage(pkgOf([{ id: 'u', name: 'U', scheme: 'dark', fonts: {}, radius: {}, roles: { '--c-scrim': scr }, accents: null }])).themes[0];
  check('FB-scrim-soft-unset', unset?.values.roles['--c-scrim-soft'] === scr && unset.values.roles['--c-scrim-soft'] !== CYNO.roles['--c-scrim-soft'], unset?.values.roles['--c-scrim-soft']);
  const none = resolvePackage(pkgOf([{ id: 'n', name: 'N', scheme: 'dark', fonts: {}, radius: {}, roles: {}, accents: null }])).themes[0];
  check('FB-scrim-soft-nothing-set', none?.values.roles['--c-scrim-soft'] === CYNO.roles['--c-scrim-soft'], none?.values.roles['--c-scrim-soft']);
  const set = resolvePackage(pkgOf([{ id: 's', name: 'S', scheme: 'dark', fonts: {}, radius: {}, roles: { '--c-scrim': scr, '--c-scrim-soft': own }, accents: null }])).themes[0];
  check('FB-scrim-soft-set', set?.values.roles['--c-scrim-soft'] === own, set?.values.roles['--c-scrim-soft']);
  const v = resolvePackage(cynoPkg([{ id: 'a', roles: { '--c-ice': '#4ad6f5' } }, { id: 'b', roles: { '--c-ice': '#40c8e8', '--c-scrim': '#10203040' } }], { '--c-scrim': scr })).themes[0];
  const va = v?.variants.find(x => x.id === 'a'), vb = v?.variants.find(x => x.id === 'b');
  check('FB-scrim-soft-variant', va?.values.roles['--c-scrim-soft'] === scr && vb?.values.roles['--c-scrim-soft'] === '#10203040' && !!v && v.touched.includes('--c-scrim-soft'),
    j([va?.values.roles['--c-scrim-soft'], vb?.values.roles['--c-scrim-soft'], v?.touched]));
  const vSet = resolvePackage(cynoPkg([{ id: 'a', roles: { '--c-ice': '#4ad6f5', '--c-scrim': '#10203040' } }], { '--c-scrim-soft': own })).themes[0];
  check('FB-scrim-soft-theme-wins', vSet?.variants[0]?.values.roles['--c-scrim-soft'] === own && !vSet.touched.includes('--c-scrim-soft'), j(vSet?.touched));
  // --c-focus: a theme that leaves it out rings focus in its accent (--c-ice), each variant in its own, as the tile ring did before the role.
  const fu = resolvePackage(cynoPkg([{ id: 'a', roles: { '--c-ice': '#4ad6f5' } }, { id: 'b', roles: { '--c-ice': '#40c8e8' } }], { '--c-ice': '#58d0f0' })).themes[0];
  check('FB-focus-unset', fu?.values.roles['--c-focus'] === '#58d0f0' && fu.variants.map(x => x.values.roles['--c-focus']).join() === '#4ad6f5,#40c8e8' && fu.touched.includes('--c-focus'),
    j([fu?.values.roles['--c-focus'], fu?.variants.map(x => x.values.roles['--c-focus']), fu?.touched]));
  const fs2 = resolvePackage(cynoPkg([{ id: 'a', roles: { '--c-ice': '#4ad6f5' } }, { id: 'b', roles: { '--c-ice': '#40c8e8', '--c-focus': '#ffffff' } }], { '--c-focus': '#1e66f5' })).themes[0];
  check('FB-focus-set', fs2?.values.roles['--c-focus'] === '#1e66f5' && fs2.variants.map(x => x.values.roles['--c-focus']).join() === '#1e66f5,#ffffff', j(fs2?.variants.map(x => x.values.roles['--c-focus'])));
  const vcss = v ? themesCss([v]) : '';
  check('FB-scrim-soft-css', vcss.includes('[data-accent="b"] { --c-ice: #40c8e8; --c-focus: #40c8e8; --c-scrim: #10203040; --c-scrim-soft: #10203040; }') && vcss.includes(`--c-scrim-soft: ${scr};`), vcss.split('\n').filter(l => l.includes('data-accent="b"')).join(' | '));
}

// ---- the generated stylesheet and the attributes ------------------------------------------------------------
{
  const mk = (id: string, themes: J[]): ResolvedPackage => resolvePackage(parseOk({ ...base(), id, themes }));
  const T = (id: string, extra: J = {}): J => ({ id, name: id.toUpperCase(), scheme: 'dark', ...extra });
  const VAR = (extra: J = {}): J => ({ '--c-ice': '#4ad6f5', ...extra });
  const pkgB = mk('dev.example.bbb', [T('one'), T('two', { scheme: 'light', roles: { '--c-ok': '#70e080' } })]);
  const pkgA = mk('dev.example.aaa', [T('only', { fonts: { display: 'Figtree', mono: 'System default' }, radius: { base: 7 }, roles: { '--k-glow': 12 } })]);
  const pkgV = mk('dev.example.vvv', [T('acc', { roles: { '--c-pal-violet': '#c0a0ff' }, ...ACC({ sky: VAR(), rose: VAR({ '--c-ice': '#ffd9e6', '--c-pal-violet': '#9a8cff' }), bright: VAR({ '--c-ice': '#8ae8ff', '--k-glow': 80 }) }, 'sky') })]);
  check('CSS-fixtures-resolve', pkgA.themes.length === 1 && pkgB.themes.length === 2 && pkgV.themes.length === 1 && pkgV.themes[0].variants.length === 3,
    JSON.stringify([pkgA.refused, pkgB.refused, pkgV.refused]));
  const all = [...pkgB.themes, ...pkgA.themes];
  const css = themesCss(all);
  const blocks = [...css.matchAll(/^([^{}\n]+) \{ ([^{}]*) \}$/gm)].map(m => ({ sel: m[1], decl: m[2].split('; ').map(d => d.replace(/;$/, '')) }));
  const themeBlocks = blocks.filter(b => !b.sel.includes('data-accent'));
  check('CSS-block-per-theme', themeBlocks.length === 3 && themeBlocks.map(b => b.sel).join('|') ===
    '[data-theme="pkg:dev.example.aaa/only"]|[data-theme="pkg:dev.example.bbb/one"]|[data-theme="pkg:dev.example.bbb/two"]', themeBlocks.map(b => b.sel).join('|'));
  check('CSS-every-role', themeBlocks.every(b => {
    const names = b.decl.map(d => d.split(':')[0]);
    return ROLE_KEYS.every(k => names.includes(k)) && ['--k-glow', '--f-display-theme', '--f-body-theme', '--f-mono-theme', '--radius', '--radius-sm', '--radius-md', '--radius-lg', '--scheme', 'color-scheme'].every(n => names.includes(n)) &&
      names.length === ROLE_KEYS.length + 10;
  }));
  const decl = (b: { decl: string[] }, n: string): string | undefined => b.decl.find(d => d.startsWith(n + ':'))?.slice(n.length + 2);
  check('CSS-missing-role-is-cyno', decl(themeBlocks[0], '--c-fg') === CYNO.roles['--c-fg'] && decl(themeBlocks[0], '--c-ice') === CYNO.roles['--c-ice']);
  check('CSS-values', decl(themeBlocks[0], '--k-glow') === '12%' && decl(themeBlocks[0], '--radius') === '7px' && decl(themeBlocks[0], '--radius-lg') === '6px' &&
    decl(themeBlocks[0], '--f-display-theme') === 'var(--font-figtree)' && decl(themeBlocks[0], '--f-body-theme') === 'var(--font-space-grotesk)' &&
    decl(themeBlocks[0], '--f-mono-theme') === 'var(--font-system-mono)' && decl(themeBlocks[2], '--scheme') === 'light' && decl(themeBlocks[2], 'color-scheme') === 'light' &&
    decl(themeBlocks[2], '--c-ok') === '#70e080');
  const sysCss = themesCss(mk('dev.example.sys', [T('s', { fonts: { display: 'System default', body: 'System default', mono: 'JetBrains Mono' } })]).themes);
  check('CSS-system-fonts', sysCss.includes('--f-display-theme: var(--font-system);') && sysCss.includes('--f-body-theme: var(--font-system);') && sysCss.includes('--f-mono-theme: var(--font-jetbrains-mono);'));

  const vcss = themesCss(pkgV.themes);
  const vblocks = [...vcss.matchAll(/^([^{}\n]+) \{ ([^{}]*) \}$/gm)].map(m => ({ sel: m[1], decl: m[2].split('; ').map(d => d.replace(/;$/, '')) }));
  const sky = vblocks.find(b => b.sel.includes('data-accent="sky"'));
  const rose = vblocks.find(b => b.sel.includes('data-accent="rose"'));
  const bright = vblocks.find(b => b.sel.includes('data-accent="bright"'));
  // sky touches nothing, yet its block carries the theme's own violet (not Cyno's) and the base ice: no variant keeps another's moved slot
  check('CSS-variant-full', !!sky && !!rose && !!bright && decl(sky, '--c-pal-violet') === '#c0a0ff' && decl(sky, '--c-ice') === '#4ad6f5' && decl(rose, '--c-pal-violet') === '#9a8cff' && decl(rose, '--c-ice') === '#ffd9e6' &&
    decl(bright, '--c-pal-violet') === '#c0a0ff' && decl(bright, '--c-ice') === '#8ae8ff', JSON.stringify([sky?.decl, rose?.decl, bright?.decl]));
  check('CSS-variant-glow', !!sky && !!rose && !!bright && decl(bright, '--k-glow') === '80%' && decl(sky, '--k-glow') === '45%' && decl(rose, '--k-glow') === '45%' &&
    vblocks.filter(b => b.sel.includes('data-accent')).every(b => b.decl.length === 4 && decl(b, '--c-focus') === decl(b, '--c-ice')) && !themesCss(pkgB.themes).includes('data-accent'), '');
  check('CSS-variant-selectors', sky?.sel === '[data-theme="pkg:dev.example.vvv/acc"][data-accent="sky"]' && vcss.includes('@scope ([data-theme="pkg:dev.example.vvv/acc"]) to ([data-theme]) {\n[data-accent="sky"] { '), sky?.sel);
  // CSS-nested-foreign-accent: a variant reached below its theme may not cross a nested theme scope (a descendant form `[data-theme="P"] [data-accent="V"]` would
  // also match a nested `<div data-theme="Q" data-accent="V">` and tie with Q's own compound rule). Every bare [data-accent] rule sits inside an @scope that stops at any [data-theme].
  {
    const twoCss = themesCss(mk('dev.example.two', [T('p', { ...ACC({ sky: VAR(), rose: VAR({ '--c-ice': '#ffd9e6' }) }, 'sky') }), T('q', { ...ACC({ sky: VAR({ '--c-ice': '#8ae8ff' }), rose: VAR({ '--c-ice': '#ffc0d0' }) }, 'sky') })]).themes);
    const ls = twoCss.split('\n');
    const descendant = ls.filter(l => /\] \[data-accent=/.test(l));
    const bare = ls.map((l, i) => ({ l, i })).filter(x => x.l.startsWith('[data-accent='));
    const guarded = bare.every(x => /^@scope \(\[data-theme="pkg:[a-z0-9.-]+\/[a-z0-9-]+"\]\) to \(\[data-theme\]\) \{$/.test(ls[x.i - 1] ?? '') && ls[x.i + 1] === '}');
    check('CSS-nested-foreign-accent', descendant.length === 0 && bare.length === 4 && guarded && ls.filter(l => l.startsWith('[data-theme="') && l.includes('[data-accent=')).length === 4, `${descendant.length} ${bare.length} ${guarded}`);
  }

  const SEL = /^(\[data-theme="pkg:[a-z0-9.-]+\/[a-z0-9-]+"\](\[data-accent="[a-z0-9-]+"\])?|\[data-accent="[a-z0-9-]+"\])$/;
  const HEAD = /^@scope \(\[data-theme="pkg:[a-z0-9.-]+\/[a-z0-9-]+"\]\) to \(\[data-theme\]\) \{$/;
  const DECL = /^(--[a-z0-9-]+|color-scheme): (#[0-9a-f]{6}([0-9a-f]{2})?|\d{1,3}%|\d{1,2}px|var\(--font-[a-z-]+\)|dark|light)$/;
  const everything = [css, vcss, sysCss];
  const badSel: string[] = [];
  const badDecl: string[] = [];
  const badHead: string[] = [];
  for (const text of everything) for (const m of text.matchAll(/^([^{}\n/][^{}\n]*) \{ ([^{}]*) \}$/gm)) {
    for (const s of m[1].split(', ')) if (!SEL.test(s)) badSel.push(s);
    for (const d of m[2].split('; ').map(x => x.replace(/;$/, ''))) if (!DECL.test(d)) badDecl.push(d);
  }
  for (const text of everything) for (const l of text.split('\n')) if ((l.startsWith('@scope') && !HEAD.test(l)) || (l.startsWith('}') && l !== '}')) badHead.push(l);
  const isScopeLine = (l: string): boolean => l === '}' || l.startsWith('@scope');
  const lineCount = everything.reduce((n, t) => n + t.split('\n').filter(l => l && !l.startsWith('/*') && !isScopeLine(l)).length, 0);
  const matched = everything.reduce((n, t) => n + [...t.matchAll(/^([^{}\n/][^{}\n]*) \{ ([^{}]*) \}$/gm)].length, 0);
  check('CSS-no-injection', badSel.length === 0 && badDecl.length === 0 && lineCount === 3 + 7 + 1 && matched === lineCount && badHead.length === 0, `${badSel.join(',')} ${badDecl.join(',')} ${badHead.join(',')} ${lineCount} ${matched}`);
  // a hand-built theme that did not come from resolvePackage cannot put anything else into the sheet (the theme is dropped whole)
  {
    const good = pkgA.themes[0];
    const evil: ResolvedTheme = { ...good, key: 'pkg:evil.x.y/z', values: { ...good.values, roles: { ...good.values.roles, '--c-fg': '#fff; } body { x: y' } } };
    const evilKey: ResolvedTheme = { ...good, key: 'pkg:a"]{x}/z' };
    const out = themesCss([evil, evilKey, good]);
    check('CSS-untrusted-input-dropped', out.includes('pkg:dev.example.aaa/only') && !out.includes('evil') && !out.includes('body {') && !out.includes('a"]'), out.slice(0, 80));
  }
  check('CSS-no-injection-nonvacuous', SEL.test('[data-theme="pkg:a.b/c"]') && !SEL.test('[data-theme="pkg:a.b/c"] { x') && !DECL.test('--c-void: url(x)') && !DECL.test('--c-void: #fff') && DECL.test('color-scheme: light'));
  check('CSS-deterministic', themesCss(all) === css && themesCss([...pkgA.themes, ...pkgB.themes]) === css, 'orders by package id, not by input order');
  check('CSS-empty', themesCss([]).split('\n').filter(Boolean).length === 1 && themesCss([]).startsWith('/*') && themesCss([]).endsWith('\n'));

  const ua = { display: null, body: null, mono: null } as const;
  check('ATTRS-order', JSON.stringify(attrsFor({ key: 'cyno', accent: null, density: 'normal', motion: 'full', userFonts: { ...ua } })) === '{"data-theme":"cyno","data-density":"normal","data-motion":"full"}');
  check('ATTRS-full', JSON.stringify(attrsFor({ key: 'pkg:a.b/c', accent: 'sky', density: 'compact', motion: 'off', userFonts: { display: 'figtree', body: null, mono: 'system' } })) ===
    '{"data-theme":"pkg:a.b/c","data-accent":"sky","data-density":"compact","data-motion":"off","data-font-display":"figtree","data-font-mono":"system"}');

  const html = '<!doctype html>\n<html lang="en"><head><meta x="<html a>"></head><html b>';
  const inj = injectHtmlAttrs(html, { 'data-theme': 'cyno', 'data-density': 'normal' });
  check('HS-inject', injectHtmlAttrs('<!doctype html>\n<html lang="en"><head>', { 'data-theme': 'cyno', 'data-density': 'normal' }) === '<!doctype html>\n<html lang="en" data-theme="cyno" data-density="normal"><head>');
  check('HS-inject-first-only', inj === '<!doctype html>\n<html lang="en" data-theme="cyno" data-density="normal"><head><meta x="<html a>"></head><html b>');
  check('HS-inject-escapes', injectHtmlAttrs('<html>', { 'data-theme': 'a"b&c<d' }) === '<html data-theme="a&quot;b&amp;c&lt;d">');
  check('HS-inject-bare-and-none', injectHtmlAttrs('<html>', { 'data-x': '1' }) === '<html data-x="1">' && injectHtmlAttrs('<p>hi</p>', { 'data-x': '1' }) === '<p>hi</p>' &&
    injectHtmlAttrs('<htmlx a>', { 'data-x': '1' }) === '<htmlx a>' && injectHtmlAttrs('<html lang="en">', {}) === '<html lang="en">');
  check('HS-inject-replaces', injectHtmlAttrs('<html lang="en" data-theme="old" DATA-DENSITY=\'compact\' data-x=1>', { 'data-theme': 'cyno', 'data-density': 'normal' }) === '<html lang="en" data-x=1 data-theme="cyno" data-density="normal">');
  check('HS-inject-bad-name', (() => { try { injectHtmlAttrs('<html>', { 'x onload=1': 'a' }); return false; } catch { return true; } })());
  check('HS-inject-selfclosing', injectHtmlAttrs('<html lang="en"/>', { 'data-x': '1' }) === '<html lang="en" data-x="1"/>');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-themes-hs-'));
  try {
    fs.writeFileSync(path.join(dir, 'themes.css'), '/* on disk */');
    fs.writeFileSync(path.join(dir, 'tokens.css'), 'x');
    const virt = { '/themes.css': () => '/* virtual */' };
    const w = selectHostFile(dir, '/themes.css', virt);
    const d = selectHostFile(dir, '/themes.css', {});
    const t = selectHostFile(dir, '/tokens.css', virt);
    check('HS-virtual-wins', w?.kind === 'virtual' && w.body() === '/* virtual */' && w.type === 'text/css; charset=utf-8' && d?.kind === 'file' && t?.kind === 'file');
    const svg = selectHostFile(dir, '/x.svg', { '/x.svg': () => '<svg/>' });
    check('HS-virtual-own-type', svg?.kind === 'virtual' && svg.type === 'image/svg+xml' && selectHostFile(dir, '/x.exe', { '/x.exe': () => 'a' }) === null);
    fs.writeFileSync(path.join(dir, 'page.html'), '<html lang="en"><head></head></html>');
    const quiet = console.error; const logged: string[] = [];
    console.error = (...a: unknown[]) => { logged.push(a.join(' ')); };
    try {
      const page = selectHostFile(dir, '/page.html', {});
      const boom = (): Record<string, string> => { throw new Error('secret-value-xyz'); };
      const body = page?.kind === 'file' ? hostBodyOf(page, fs.readFileSync(page.file), boom).toString('utf8') : '';
      const sheet = selectHostFile(dir, '/themes.css', { '/themes.css': () => { throw new Error('secret-value-xyz'); } });
      const sbody = sheet ? hostBodyOf(sheet, null, () => ({})).toString('utf8') : '';
      check('HS-throwing-getter-serves-defaults', body === '<html lang="en" data-theme="cyno" data-density="normal"><head></head></html>' && sbody === themesCss([]) && logged.length === 2 && logged.every(l => !l.includes('secret')), logged.join('|'));
    } finally { console.error = quiet; }
    check('HS-virtual-absent-is-404', selectHostFile(dir, '/nope.css', virt) === null && selectHostFile(dir, '/../x', virt) === null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// The bundled Catppuccin package: values only, generated by scripts/build-catppuccin.mjs and checked in.
{
  const dir = path.join(__dirname, '..', 'themes', 'dev.evecyno.theme.catppuccin');
  const script = path.join(__dirname, '..', 'scripts', 'build-catppuccin.mjs');
  let bytes = Buffer.alloc(0);
  try { bytes = fs.readFileSync(path.join(dir, 'theme.json')); } catch { /* the checks below fail */ }
  let pkg: ReturnType<typeof resolvePackage> | null = null;
  let why = '';
  try { pkg = resolvePackage(parsePackage(bytes)); } catch (e) { why = (e as Error).message; }
  const themeOf = (id: string) => pkg?.themes.find(t => t.id === id);
  const variantOf = (t: string, v: string) => themeOf(t)?.variants.find(x => x.id === v);
  check('CAT-valid', pkg !== null && pkg.id === 'dev.evecyno.theme.catppuccin' && pkg.name === 'Catppuccin themes' && pkg.author === 'Catppuccin' && pkg.version === '1.0.0' &&
    pkg.license === 'MIT' && pkg.themes.map(t => t.id).join(',') === 'latte,frappe,macchiato,mocha' && pkg.themes.every(t => t.variants.length === 14) && pkg.refused.length === 0,
    why || (pkg ? reasonsOf(pkg) : ''));
  check('CAT-defaults', themeOf('latte')?.defaultAccent === 'mauve' && ['frappe', 'macchiato', 'mocha'].every(t => themeOf(t)?.defaultAccent === 'sky') && themeOf('latte')?.scheme === 'light' &&
    ['frappe', 'macchiato', 'mocha'].every(t => themeOf(t)?.scheme === 'dark'), (pkg?.themes ?? []).map(t => `${t.id}:${t.scheme}:${t.defaultAccent}`).join(' '));
  const mocha = themeOf('mocha')?.values.roles, latte = themeOf('latte')?.values.roles, frappe = themeOf('frappe')?.values.roles;
  check('CAT-values', mocha?.['--c-void'] === '#1e1e2e' && mocha?.['--c-window'] === '#11111b' && mocha?.['--c-glass'] === '#181825c7' &&
    latte?.['--c-line'] === '#acb0be' && latte?.['--c-fg-muted'] === '#53566e' && latte?.['--c-fg-dim'] === '#595c74' && frappe?.['--c-fg-dim'] === '#949cbb',
    [mocha?.['--c-void'], mocha?.['--c-window'], mocha?.['--c-glass'], latte?.['--c-line'], latte?.['--c-fg-muted'], latte?.['--c-fg-dim'], frappe?.['--c-fg-dim']].join(' '));
  check('CAT-moves', variantOf('mocha', 'red')?.values.roles['--c-bad'] === '#fab387' && variantOf('mocha', 'maroon')?.values.roles['--c-bad'] === '#fab387' &&
    variantOf('latte', 'red')?.values.roles['--c-bad'] === '#fe640b' && variantOf('mocha', 'maroon')?.values.roles['--c-pal-rose'] === '#89dceb' &&
    variantOf('mocha', 'red')?.values.roles['--c-pal-orange'] === '#89dceb' && variantOf('latte', 'maroon')?.values.roles['--c-pal-orange'] === '#04a5e5' &&
    variantOf('mocha', 'peach')?.values.roles['--c-bad'] === '#f38ba8' && variantOf('mocha', 'blue')?.values.roles['--c-pal-blue'] === '#89dceb' &&
    variantOf('mocha', 'yellow')?.values.roles['--c-warn'] === '#fab387' && variantOf('mocha', 'yellow')?.values.roles['--c-pal-gold'] === '#89dceb' &&
    variantOf('latte', 'mauve')?.values.roles['--c-pal-violet'] === '#04a5e5' && latte?.['--c-pal-violet'] === '#8839ef' &&
    latte?.['--c-ice'] === '#04a5e5', `latte ice ${latte?.['--c-ice']} violet ${latte?.['--c-pal-violet']}`);
  // Every flavour's base block (shown alone, without data-accent) passes the hard and request-state rules like its variants do.
  const baseFails = (pkg?.themes ?? []).map(t => ({ id: t.id, r: checkValues(t.values, false) })).filter(x => x.r.fail !== null).map(x => `${x.id}: ${x.r.fail}`);
  check('CAT-base-request', pkg !== null && pkg.themes.length === 4 && baseFails.length === 0, baseFails.join(' | '));
  // The palette scrim (--c-scrim-soft, light mode 2026-10-22): Latte dims with its text colour at 30 % (lighter than its dialog scrim, 40 %), the dark flavours with crust at 55 %, as Cyno.
  check('CAT-scrim-soft', latte?.['--c-scrim-soft'] === '#4c4f694d' && mocha?.['--c-scrim-soft'] === '#11111b8c' && frappe?.['--c-scrim-soft'] === '#2326348c' &&
    (pkg?.themes ?? []).every(t => t.variants.every(v => v.values.roles['--c-scrim-soft'] === t.values.roles['--c-scrim-soft'])), [latte?.['--c-scrim-soft'], mocha?.['--c-scrim-soft'], frappe?.['--c-scrim-soft']].join(' '));
  // The focus ring (--c-focus, light mode 2026-10-22): Catppuccin's lavender ("active border"), Latte's blue (lavender is 2.8:1 on its base);
  // fixed per flavour, so every accent of a flavour has the same ring, and 3:1 or more on every surface a control sits on.
  const ringWant = { latte: '#1e66f5', frappe: '#babbf1', macchiato: '#b7bdf8', mocha: '#b4befe' } as Record<string, string>;
  const ringOff = (pkg?.themes ?? []).flatMap(t => [t.values, ...t.variants.map(x => x.values)].filter(x => x.roles['--c-focus'] !== ringWant[t.id]).map(() => t.id));
  const ringLow = (pkg?.themes ?? []).flatMap(t => [{ id: t.id, r: t.values.roles }, ...t.variants.map(x => ({ id: `${t.id}/${x.id}`, r: x.values.roles }))].flatMap(x => focusLow(x.r).map(l => `${x.id}: ${l}`)));
  check('CAT-focus', pkg !== null && ringOff.length === 0, ringOff.join(' '));
  check('CAT-focus-contrast', pkg !== null && ringLow.length === 0 && near(Math.min(...Object.values(focusRatios(latte!))), 3.18, 0.01), ringLow.join(' | ') || j(focusRatios(latte!)));
  // ALERT-*: the alert colour (--c-bad) stands out from the accent (--c-ice) the user picks, in every flavour: CIEDE2000 10 or more (see ALERT_MIN).
  const alertPairs = (pkg?.themes ?? []).flatMap(t => t.variants.map(v => ({ id: `${t.id}/${v.id}`, d: deltaE2000(v.values.roles['--c-ice'], v.values.roles['--c-bad']) })));
  const alertNear = alertPairs.filter(x => !(x.d >= ALERT_MIN)).map(x => `${x.id} ${x.d.toFixed(1)}`);
  const closest = alertPairs.reduce((a, b) => (b.d < a.d ? b : a), { id: '', d: Infinity });
  check('ALERT-accent-distance', pkg !== null && alertPairs.length === 56 && alertNear.length === 0 && closest.id === 'mocha/pink' && near(closest.d, 15.18, 0.01), alertNear.join(' | ') || `${closest.id} ${closest.d.toFixed(2)}`);
  for (const f of ['latte', 'mocha']) {
    const ps = alertPairs.filter(x => x.id.startsWith(f + '/'));
    check(`ALERT-accent-distance-${f}`, ps.length === 14 && ps.every(x => x.d >= ALERT_MIN), ps.map(x => `${x.id.split('/')[1]} ${x.d.toFixed(1)}`).join(' '));
  }
  // The attention colour (--c-warn) also stays apart from the alert in every variant (the yellow accent moves it to peach, red and maroon move the alert there).
  const warnNear = (pkg?.themes ?? []).flatMap(t => t.variants.filter(v => !(deltaE2000(v.values.roles['--c-warn'], v.values.roles['--c-bad']) >= ALERT_MIN)).map(v => `${t.id}/${v.id}`));
  check('ALERT-attention-distance', pkg !== null && warnNear.length === 0, warnNear.join(' '));
  // Negative control: the mapping before 2026-10-22 (red moved the alert to maroon; maroon kept red) is caught in all four flavours, Mocha at 6.3 and Latte at 9.2.
  const REDS: [string, string, string][] = [['latte', '#d20f39', '#e64553'], ['frappe', '#e78284', '#ea999c'], ['macchiato', '#ed8796', '#ee99a0'], ['mocha', '#f38ba8', '#eba0ac']];
  const oldPairs = REDS.map(([id, red, maroon]) => ({ id, d: deltaE2000(red, maroon) }));
  check('ALERT-old-mapping-caught', oldPairs.every(x => x.d < ALERT_MIN) && near(oldPairs[3].d, 6.25, 0.01) && near(oldPairs[0].d, 9.15, 0.01), j(oldPairs.map(x => `${x.id} ${x.d.toFixed(2)}`)));
  // ALERT-slot-*: the alert also stands out from every colour a plugin can get (the PALETTE slots; rose is free, no plugin class takes it), in Cyno,
  // every flavour and every variant: CIEDE2000 ALERT_MIN or more. Red and maroon move the alert to peach, the orange slot's colour, so they move that slot to sky.
  const slotPairsOf = (id: string, r: Record<RoleKey, string>) => PALETTE.map(p => ({ id: `${id} ${p.slot}`, d: deltaE2000(r['--c-bad'], r[`--c-pal-${p.slot}` as RoleKey]) }));
  const slotPairs = [...slotPairsOf('cyno', CYNO.roles), ...(pkg?.themes ?? []).flatMap(t => [...slotPairsOf(t.id, t.values.roles), ...t.variants.flatMap(v => slotPairsOf(`${t.id}/${v.id}`, v.values.roles))])];
  const slotNear = slotPairs.filter(x => !(x.d >= ALERT_MIN)).map(x => `${x.id} ${x.d.toFixed(1)}`);
  const slotClosest = slotPairs.reduce((a, b) => (b.d < a.d ? b : a), { id: '', d: Infinity });
  check('ALERT-slot-distance', pkg !== null && slotPairs.length === 7 * (1 + 4 * 15) && slotNear.length === 0 && slotClosest.id.endsWith(' magenta') && near(slotClosest.d, 15.18, 0.01),
    slotNear.join(' | ') || `${slotClosest.id} ${slotClosest.d.toFixed(2)}`);
  // Negative control: the mapping of 2026-10-22 (red and maroon moved the alert to peach and left the orange slot on peach) is caught in all four flavours, at 0.
  const oldSlot = (pkg?.themes ?? []).flatMap(t => t.variants.filter(v => v.id === 'red' || v.id === 'maroon')
    .flatMap(v => slotPairsOf(`${t.id}/${v.id}`, { ...v.values.roles, '--c-pal-orange': t.values.roles['--c-pal-orange'] })).filter(x => !(x.d >= ALERT_MIN)));
  check('ALERT-slot-old-mapping-caught', oldSlot.length === 8 && oldSlot.every(x => x.id.endsWith(' orange') && x.d === 0), oldSlot.map(x => `${x.id} ${x.d.toFixed(1)}`).join(' '));
  const low = (themeOf('latte')?.variants ?? []).filter(v => v.low).map(v => v.id).sort().join(',');
  check('CAT-latte-low', low === 'rosewater,flamingo,pink,peach,yellow,green,sky,sapphire,lavender'.split(',').sort().join(','), low);
  let fresh = '';
  try { fresh = execFileSync(process.execPath, [script, '--stdout'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { fresh = String((e as Error).message).slice(0, 80); }
  const want = bytes.toString('utf8');
  let diffAt = 0;
  while (diffAt < Math.min(fresh.length, want.length) && fresh[diffAt] === want[diffAt]) diffAt++;
  check('CAT-fresh', bytes.length > 0 && fresh === want, `first difference at ${diffAt}; generated ${fresh.length} chars, checked in ${want.length}; start of output: ${fresh.slice(0, 60).replace(/\s+/g, ' ')}`);
  let lic = '';
  try { lic = fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'); } catch { /* fails below */ }
  check('CAT-license', lic.includes('MIT License') && lic.includes('Catppuccin'));
  check('CAT-values-only', fs.existsSync(dir) && fs.readdirSync(dir).sort().join(',') === 'LICENSE,theme.json');
}

// ---- theme package store, appearance store, appearance service
const FIX = path.join(__dirname, '..', 'test', 'fixtures');
const BUNDLED_DIR = path.join(__dirname, '..', 'themes');
const CTP = 'dev.evecyno.theme.catppuccin';
const LIGHT_ID = 'dev.evecyno.test.light';
const K_MOCHA = `pkg:${CTP}/mocha`, K_LATTE = `pkg:${CTP}/latte`, K_MACCHIATO = `pkg:${CTP}/macchiato`;
const T4_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-themes-t4-'));
let t4n = 0;
const tdir = (): string => { const d = path.join(T4_ROOT, `d${t4n++}`); fs.mkdirSync(d, { recursive: true }); return d; };
const fixture = (...p: string[]): Buffer => fs.readFileSync(path.join(FIX, ...p));
// A third-party package written before the light-mode roles (the light fixture sets neither --c-scrim-soft nor any later role) still loads, and its
// palette scrim is its own dialog scrim, not Cyno's near-black one.
{
  let r: ResolvedPackage | null = null;
  try { r = resolvePackage(parsePackage(fixture('themes', LIGHT_ID, 'theme.json'))); } catch { /* fails below */ }
  const t = r?.themes[0];
  const raw = fixture('themes', LIGHT_ID, 'theme.json').toString('utf8');
  check('FB-old-package-loads', !!t && r!.refused.length === 0 && !raw.includes('--c-scrim-soft') && t.values.roles['--c-scrim-soft'] === t.values.roles['--c-scrim'] &&
    t.values.roles['--c-scrim-soft'] !== CYNO.roles['--c-scrim-soft'] && !raw.includes('--c-focus') && t.values.roles['--c-focus'] === t.values.roles['--c-ice'] &&
    t.variants.every(x => x.values.roles['--c-focus'] === x.values.roles['--c-ice']),
    t ? `${t.values.roles['--c-scrim-soft']} ${t.values.roles['--c-scrim']} ${t.values.roles['--c-focus']} ${t.values.roles['--c-ice']}` : 'not loaded');
}
const codeOfSync = (fn: () => unknown): string => { try { fn(); return 'none'; } catch (e) { return (e as { code?: string }).code ?? 'nocode'; } };
const codeOfAsync = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); return 'none'; } catch (e) { return (e as { code?: string }).code ?? 'nocode'; } };
const msgOfAsync = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); return ''; } catch (e) { return (e as Error).message; } };
const quietWarn = <T>(fn: () => T): T => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };
/** The light fixture with another package id (a copy for the cap and shadow checks). */
const lightAs = (id: string, version = '1.0.0'): Buffer => {
  const o = JSON.parse(fixture('themes', LIGHT_ID, 'theme.json').toString('utf8')) as J;
  o.id = id; o.version = version;
  return Buffer.from(JSON.stringify(o), 'utf8');
};
const busyIo = { readFileSync: (): string => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); }, win32: true, sleep: () => {} };

function packagesIn(addedDir: string, bundledDir: string, on: () => string[] = () => []) {
  const log: string[] = [];
  const p = new ThemePackages({ addedDir, bundledDir, bundledOn: on, log: l => log.push(l) });
  p.load();
  return { p, log };
}
function env(opts: { io?: typeof busyIo; file?: string; addedDir?: string } = {}) {
  const dir = tdir();
  const file = opts.file ?? path.join(dir, 'appearance.json');
  const addedDir = opts.addedDir ?? path.join(dir, 'themes');
  const store = new AppearanceStore(file, opts.io);
  quietWarn(() => store.load());
  const log: string[] = [];
  const packages = new ThemePackages({ addedDir, bundledDir: BUNDLED_DIR, bundledOn: () => store.get().bundled, log: l => log.push(l) });
  packages.load();
  return { dir, file, addedDir, store, packages, log, svc: new AppearanceService({ store, packages }) };
}

async function task4(): Promise<void> {
  // palette slots
  check('PAL-slots', PALETTE.length === 7 && PALETTE.every(p => CYNO.roles[`--c-pal-${p.slot}` as RoleKey] === p.hex) && new Set(PALETTE.map(p => p.slot)).size === 7,
    PALETTE.filter(p => CYNO.roles[`--c-pal-${p.slot}` as RoleKey] !== p.hex).map(p => p.cls).join());
  check('PAL-hash-mod7', paletteClass({ id: 'dev.example.x' }) === PALETTE[fnv1a32('dev.example.x') % 7].cls);

  // TP-scan, TP-dir-mismatch, TP-cleanup
  {
    const added = tdir();
    fs.cpSync(path.join(FIX, 'themes', LIGHT_ID), path.join(added, LIGHT_ID), { recursive: true });
    fs.cpSync(path.join(FIX, 'themes', 'dev.evecyno.test.badsyntax'), path.join(added, 'dev.evecyno.test.badsyntax'), { recursive: true });
    const { p, log } = packagesIn(added, tdir());
    const line = log.find(l => l.startsWith('THEME_PACKAGE_REFUSED dev.evecyno.test.badsyntax'));
    check('TP-scan', p.list().length === 1 && p.list()[0].id === LIGHT_ID && p.list()[0].source === 'added' && p.list()[0].themes.length === 1 &&
      line !== undefined && !line.includes('/') && !line.includes(added), log.join(' | '));
    check('TP-scan-theme-lookup', p.theme(`pkg:${LIGHT_ID}/day`)?.name === 'Day' && p.theme(`pkg:${LIGHT_ID}/night`) === undefined && p.theme('cyno') === undefined);

    fs.cpSync(path.join(FIX, 'themes', 'dev.evecyno.test.badproto'), path.join(added, 'dev.evecyno.test.badproto'), { recursive: true });
    fs.cpSync(path.join(FIX, 'themes', 'dev.evecyno.test.lowbase'), path.join(added, 'dev.evecyno.test.lowbase'), { recursive: true });
    const again = packagesIn(added, tdir());
    const low = again.p.list().find(x => x.id === 'dev.evecyno.test.lowbase');
    check('TP-scan-proto-refused', !again.p.list().some(x => x.id === 'dev.evecyno.test.badproto') &&
      again.log.some(l => l.startsWith('THEME_PACKAGE_REFUSED dev.evecyno.test.badproto ') && l.includes('__proto__')), again.log.join(' | '));
    check('TP-scan-low-base', low !== undefined && low.themes.map(t => t.id).join() === 'ok' && low.refused.length === 1 && low.refused[0].theme === 'dim' &&
      again.log.some(l => l.startsWith('THEME_PACKAGE_REFUSED dev.evecyno.test.lowbase dim:') && !l.includes('/')), again.log.join(' | '));
  }
  {
    const added = tdir();
    fs.mkdirSync(path.join(added, 'x'));
    fs.writeFileSync(path.join(added, 'x', 'theme.json'), fixture('themes', LIGHT_ID, 'theme.json'));
    const { p, log } = packagesIn(added, tdir());
    check('TP-dir-mismatch', p.list().length === 0 && log.length === 1 && log[0].startsWith('THEME_PACKAGE_REFUSED ? ') && !log[0].includes('/'), log.join(' | '));
  }
  {
    const added = tdir();
    for (const d of ['.incoming-1', '.old-2']) { fs.mkdirSync(path.join(added, d)); fs.writeFileSync(path.join(added, d, 'theme.json'), 'x'); }
    fs.mkdirSync(path.join(added, '.keep'));
    packagesIn(added, tdir());
    check('TP-cleanup', !fs.existsSync(path.join(added, '.incoming-1')) && !fs.existsSync(path.join(added, '.old-2')) && fs.existsSync(path.join(added, '.keep')));
  }

  // TP-add-*
  {
    const added = path.join(tdir(), 'themes');
    const { p } = packagesIn(added, tdir());
    let seen = 0;
    p.onChange(() => { seen++; });
    const lic = fixture('themes', LIGHT_ID, 'LICENSE');
    const r1 = await p.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), lic);
    check('TP-add-new', r1.result === 'added' && r1.id === LIGHT_ID && r1.name === 'Test light' && r1.themes === 1 && r1.refused.length === 0 && p.list().length === 1 && seen === 1, JSON.stringify(r1));
    const r3 = await p.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), lic);
    check('TP-add-already', r3.result === 'already' && p.list().length === 1 && seen === 1, JSON.stringify(r3));
    const r2 = await p.addBytes(fixture('themes-v2', LIGHT_ID, 'theme.json'), lic);
    check('TP-add-update', r2.result === 'updated' && p.list()[0].version === '1.1.0' && seen === 2 &&
      fs.readdirSync(added).join() === LIGHT_ID, `${JSON.stringify(r2)} ${fs.readdirSync(added).join()}`);
    const r4 = await p.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), lic);
    check('TP-add-older-already', r4.result === 'already' && p.list()[0].version === '1.1.0');
    // reload: the same state comes back from disk
    check('TP-add-reload', packagesIn(added, tdir()).p.list()[0].version === '1.1.0');
    // remove
    await p.remove(LIGHT_ID);
    check('TP-remove', p.list().length === 0 && !fs.existsSync(path.join(added, LIGHT_ID)) && seen === 3 && fs.readdirSync(added).length === 0);
    check('TP-remove-not-found', await codeOfAsync(() => p.remove(LIGHT_ID)) === 'not_found' && await codeOfAsync(() => p.remove('../x')) === 'not_found');
  }
  {
    const added = path.join(tdir(), 'themes');
    const { p } = packagesIn(added, tdir());
    const json = Buffer.from(fixture('themes', LIGHT_ID, 'theme.json').toString('utf8') + '\n\n  \n', 'utf8');
    await p.addBytes(json, null);
    const stored = fs.readFileSync(path.join(added, LIGHT_ID, 'theme.json'));
    check('TP-add-validated-bytes', Buffer.compare(stored, json) === 0 && !fs.existsSync(path.join(added, LIGHT_ID, 'LICENSE')));
    // a refused add writes nothing and names no path
    const before = fs.readdirSync(added).join();
    const bad = fixture('themes', 'dev.evecyno.test.badsyntax', 'theme.json');
    const m = await msgOfAsync(() => p.addBytes(bad, null));
    check('TP-add-refused-writes-nothing', await codeOfAsync(() => p.addBytes(bad, null)) === 'bad_params' && fs.readdirSync(added).join() === before && !m.includes(added), m);
    const noTheme = await msgOfAsync(() => p.addBytes(Buffer.from(JSON.stringify({ ...JSON.parse(fixture('themes', 'dev.evecyno.test.lowbase', 'theme.json').toString()), themes: [JSON.parse(fixture('themes', 'dev.evecyno.test.lowbase', 'theme.json').toString()).themes[1]] })), null));
    check('TP-add-no-usable-theme', noTheme.startsWith('theme.json: no usable theme') && fs.readdirSync(added).join() === before, noTheme);
    const withRefusal = await p.addBytes(fixture('themes', 'dev.evecyno.test.lowbase', 'theme.json'), null);
    check('TP-add-partial', withRefusal.result === 'added' && withRefusal.themes === 1 && withRefusal.refused.length === 1 && withRefusal.refused[0].theme === 'dim', JSON.stringify(withRefusal));
  }
  {
    const added = path.join(tdir(), 'themes');
    const { p } = packagesIn(added, tdir());
    const ids = Array.from({ length: 16 }, (_, i) => `dev.example.p${String(i).padStart(2, '0')}`);
    for (const id of ids) await p.addBytes(lightAs(id), null);
    check('TP-add-16', p.list().length === 16);
    const over = await codeOfAsync(() => p.addBytes(lightAs('dev.example.p16'), null));
    check('TP-add-cap', over === 'too_large' && p.list().length === 16 && !fs.existsSync(path.join(added, 'dev.example.p16')), over);
    check('TP-add-cap-update-ok', (await p.addBytes(lightAs(ids[0], '1.0.1'), null)).result === 'updated');
  }
  {
    // the cap counts the bundled packages turned on
    const added = path.join(tdir(), 'themes');
    const { p } = packagesIn(added, BUNDLED_DIR, () => [CTP]);
    for (let i = 0; i < 15; i++) await p.addBytes(lightAs(`dev.example.q${String(i).padStart(2, '0')}`), null);
    const over = await codeOfAsync(() => p.addBytes(lightAs('dev.example.q15'), null));
    check('TP-add-cap-counts-bundled', over === 'too_large' && p.list().length === 16, over);
  }
  {
    // two adds at once cannot both pass the cap
    const added = path.join(tdir(), 'themes');
    const { p } = packagesIn(added, tdir());
    for (let i = 0; i < 15; i++) await p.addBytes(lightAs(`dev.example.r${String(i).padStart(2, '0')}`), null);
    const rs = await Promise.allSettled([p.addBytes(lightAs('dev.example.s0'), null), p.addBytes(lightAs('dev.example.s1'), null)]);
    check('TP-add-serial', rs.filter(r => r.status === 'fulfilled').length === 1 && p.list().length === 16, rs.map(r => r.status).join());
  }

  // A folder on disk that is not loaded must not block the add of its id, and a package whose themes are all refused is listed
  {
    const added = path.join(tdir(), 'themes');
    fs.mkdirSync(path.join(added, LIGHT_ID), { recursive: true });
    fs.writeFileSync(path.join(added, LIGHT_ID, 'theme.json'), fixture('themes', 'dev.evecyno.test.badsyntax', 'theme.json'));
    fs.writeFileSync(path.join(added, LIGHT_ID, 'stale.txt'), 'old');
    const { p, log } = packagesIn(added, tdir());
    check('TP-skipped-folder-not-loaded', p.list().length === 0 && log.length === 1);
    const json = fixture('themes', LIGHT_ID, 'theme.json');
    const r = await codeOfAsync(() => p.addBytes(json, null));
    check('TP-add-over-skipped-folder', r === 'none' && p.list().length === 1 && Buffer.compare(fs.readFileSync(path.join(added, LIGHT_ID, 'theme.json')), json) === 0 &&
      fs.readdirSync(added).join() === LIGHT_ID && fs.readdirSync(path.join(added, LIGHT_ID)).join() === 'theme.json', r + ' ' + fs.readdirSync(added).join());
  }
  {
    const added = tdir();
    const only = JSON.parse(fixture('themes', 'dev.evecyno.test.lowbase', 'theme.json').toString()) as J;
    only.themes = [(only.themes as J[])[1]];
    fs.mkdirSync(path.join(added, 'dev.evecyno.test.lowbase'));
    fs.writeFileSync(path.join(added, 'dev.evecyno.test.lowbase', 'theme.json'), JSON.stringify(only));
    const { p } = packagesIn(added, tdir());
    const got = p.list().find(x => x.id === 'dev.evecyno.test.lowbase');
    check('TP-all-refused-listed', got !== undefined && got.themes.length === 0 && got.refused.length === 1 && got.refused[0].theme === 'dim' && p.theme('pkg:dev.evecyno.test.lowbase/dim') === undefined);
    await p.remove('dev.evecyno.test.lowbase');
    check('TP-all-refused-remove', p.list().length === 0 && !fs.existsSync(path.join(added, 'dev.evecyno.test.lowbase')));
  }
  // A storage failure answers unavailable and names no path
  {
    const base = tdir();
    fs.writeFileSync(path.join(base, 'file'), 'x');
    const { p } = packagesIn(path.join(base, 'file', 'themes'), tdir());
    const m = await msgOfAsync(() => p.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), null));
    check('TP-add-storage-unavailable', await codeOfAsync(() => p.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), null)) === 'unavailable' && !m.includes(base), m);
  }

  // TP-bundled, TP-shadow
  {
    let on: string[] = [];
    const { p } = packagesIn(path.join(tdir(), 'themes'), BUNDLED_DIR, () => on);
    check('TP-bundled-offer', p.list().length === 0 && p.offers().length === 1 && p.offers()[0].id === CTP && p.offers()[0].name === 'Catppuccin themes' &&
      p.offers()[0].version === '1.0.0' && p.offers()[0].themes === 4, JSON.stringify(p.offers()));
    on = [CTP];
    check('TP-bundled-on', p.offers().length === 0 && p.list().length === 1 && p.list()[0].source === 'bundled' && p.list()[0].licenseText !== null &&
      (p.list()[0].licenseText ?? '').includes('MIT License') && p.theme(K_MOCHA)?.name === 'Mocha');
    // TP-shadow: an added package with the bundled id wins
    await p.addBytes(lightAs(CTP, '0.0.1'), null);
    check('TP-shadow', p.list().length === 1 && p.list()[0].source === 'added' && p.list()[0].name === 'Test light' && p.theme(K_MOCHA) === undefined && p.theme(`pkg:${CTP}/day`) !== undefined);
    await p.remove(CTP);
    check('TP-shadow-removed-bundled-back', p.list().length === 1 && p.list()[0].source === 'bundled' && p.theme(K_MOCHA) !== undefined);
  }

  // TP-license
  {
    const added = path.join(tdir(), 'themes');
    const { p } = packagesIn(added, tdir());
    await p.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), Buffer.from('MIT\nline two\tTabbed\u0007bell\u0000nul\r\n', 'utf8'));
    check('TP-license', p.list()[0].licenseText === 'MIT\nline two\tTabbedbellnul\n', JSON.stringify(p.list()[0].licenseText));
    check('TP-license-reload', packagesIn(added, tdir()).p.list()[0].licenseText === 'MIT\nline two\tTabbedbellnul\n');
    const before = fs.readdirSync(added).join();
    const bad = Buffer.from([0x4d, 0xff, 0xfe, 0x49]);
    check('TP-license-invalid-utf8', await codeOfAsync(() => p.addBytes(lightAs('dev.example.lic'), bad)) === 'bad_params' && fs.readdirSync(added).join() === before);
    check('TP-license-too-large', await codeOfAsync(() => p.addBytes(lightAs('dev.example.lic'), Buffer.alloc(MAX_LICENSE_BYTES + 1, 0x61))) === 'bad_params');
    const html = '<script>alert(1)</script>';
    await p.addBytes(lightAs('dev.example.html'), Buffer.from(html));
    check('TP-license-html-kept-as-text', p.list().find(x => x.id === 'dev.example.html')?.licenseText === html);
  }

  // TP-picked
  {
    const d = tdir();
    const f = path.join(d, 'theme.json');
    fs.writeFileSync(f, fixture('themes', LIGHT_ID, 'theme.json'));
    const none = await readPickedPackage(f);
    check('TP-picked-no-license', Buffer.compare(none.json, fixture('themes', LIGHT_ID, 'theme.json')) === 0 && none.license === null);
    fs.writeFileSync(path.join(d, 'LICENSE.md'), 'md');
    check('TP-picked-license-md', (await readPickedPackage(f)).license?.toString() === 'md');
    fs.writeFileSync(path.join(d, 'LICENSE.txt'), 'txt');
    check('TP-picked-license-txt-before-md', (await readPickedPackage(f)).license?.toString() === 'txt');
    fs.writeFileSync(path.join(d, 'LICENSE'), 'plain');
    check('TP-picked-license-first', (await readPickedPackage(f)).license?.toString() === 'plain');
    // refusals: names no path
    const big = path.join(tdir(), 'big.json');
    fs.writeFileSync(big, Buffer.alloc(MAX_THEME_JSON_BYTES + 1, 0x20));
    const mBig = await msgOfAsync(() => readPickedPackage(big));
    check('TP-picked-too-big', await codeOfAsync(() => readPickedPackage(big)) === 'bad_params' && mBig.includes('larger than') && !mBig.includes(big), mBig);
    const exact = path.join(tdir(), 'exact.json');
    fs.writeFileSync(exact, Buffer.alloc(MAX_THEME_JSON_BYTES, 0x20));
    check('TP-picked-at-cap', (await readPickedPackage(exact)).json.length === MAX_THEME_JSON_BYTES);
    const dirAsFile = tdir();
    check('TP-picked-directory', await codeOfAsync(() => readPickedPackage(dirAsFile)) === 'bad_params' && !(await msgOfAsync(() => readPickedPackage(dirAsFile))).includes(dirAsFile));
    check('TP-picked-missing', await codeOfAsync(() => readPickedPackage(path.join(d, 'nope.json'))) === 'bad_params');
    const bigLic = tdir();
    fs.writeFileSync(path.join(bigLic, 'theme.json'), fixture('themes', LIGHT_ID, 'theme.json'));
    fs.writeFileSync(path.join(bigLic, 'LICENSE'), Buffer.alloc(MAX_LICENSE_BYTES + 1, 0x61));
    check('TP-picked-license-too-big', await codeOfAsync(() => readPickedPackage(path.join(bigLic, 'theme.json'))) === 'bad_params');
    if (process.platform !== 'win32') {
      const sym = tdir();
      fs.writeFileSync(path.join(sym, 'theme.json'), fixture('themes', LIGHT_ID, 'theme.json'));
      fs.writeFileSync(path.join(sym, 'real.txt'), 'secret');
      fs.symlinkSync(path.join(sym, 'real.txt'), path.join(sym, 'LICENSE'));
      const mSym = await msgOfAsync(() => readPickedPackage(path.join(sym, 'theme.json')));
      check('TP-picked-license-symlink', await codeOfAsync(() => readPickedPackage(path.join(sym, 'theme.json'))) === 'bad_params' && !mSym.includes(sym), mSym);
      const sym2 = tdir();
      fs.symlinkSync(path.join(d, 'theme.json'), path.join(sym2, 'theme.json'));
      check('TP-picked-json-symlink', await codeOfAsync(() => readPickedPackage(path.join(sym2, 'theme.json'))) === 'bad_params');
      // a directory is not a licence, and a broken link is not "absent"
      const dl = tdir();
      fs.writeFileSync(path.join(dl, 'theme.json'), fixture('themes', LIGHT_ID, 'theme.json'));
      fs.mkdirSync(path.join(dl, 'LICENSE'));
      check('TP-picked-license-directory', await codeOfAsync(() => readPickedPackage(path.join(dl, 'theme.json'))) === 'bad_params');
      // a symlinked package folder is not scanned
      const added = tdir();
      fs.symlinkSync(path.join(FIX, 'themes', LIGHT_ID), path.join(added, LIGHT_ID));
      check('TP-scan-symlinked-folder', packagesIn(added, tdir()).p.list().length === 0);
    }
  }

  // AS-*
  {
    const f = path.join(tdir(), 'appearance.json');
    const s = new AppearanceStore(f);
    s.load();
    check('AS-defaults', JSON.stringify(s.get()) === JSON.stringify(APPEARANCE_DEFAULTS) && JSON.stringify(s.get()) === '{"theme":"cyno","accents":{},"fonts":{"display":null,"body":null,"mono":null},"density":"normal","motion":null,"textSize":100,"bundled":[]}' &&
      !s.readOnly && !fs.existsSync(f), JSON.stringify(s.get()));
    const g = s.get(); g.accents.x = 'y'; g.bundled.push('z');
    check('AS-get-copy', Object.keys(s.get().accents).length === 0 && s.get().bundled.length === 0 && Object.isFrozen(APPEARANCE_DEFAULTS));
    let seen = 0;
    s.onChange(() => { seen++; });
    s.set({ theme: K_MOCHA, accents: { [K_MOCHA]: 'mauve' }, fonts: { display: 'figtree', body: null, mono: null }, density: 'compact', bundled: [CTP] });
    s.set({ fonts: { mono: 'system' } } as Partial<AppearanceData>);
    const want = { theme: K_MOCHA, accents: { [K_MOCHA]: 'mauve' }, fonts: { display: 'figtree', body: null, mono: 'system' }, density: 'compact', motion: null, textSize: 100, bundled: [CTP] };
    check('AS-merge-fonts', JSON.stringify(s.get()) === JSON.stringify(want) && seen === 2, JSON.stringify(s.get()));
    s.set({ theme: K_MOCHA });
    check('AS-unchanged-no-event', seen === 2);
    const disk = JSON.parse(fs.readFileSync(f, 'utf8')) as J;
    const s2 = new AppearanceStore(f); s2.load();
    check('AS-roundtrip', disk.version === 1 && JSON.stringify(s2.get()) === JSON.stringify(want) && fs.readdirSync(path.dirname(f)).join() === 'appearance.json', JSON.stringify(disk));
    const un = (() => { let n = 0; const off = s.onChange(() => { n++; }); off(); s.set({ theme: 'cyno' }); return n; })();
    check('AS-unsubscribe', un === 0);
  }
  {
    const f = path.join(tdir(), 'appearance.json');
    const s = new AppearanceStore(f); s.load();
    for (let i = 0; i < 65; i++) s.set({ accents: { ...s.get().accents, [`pkg:dev.example.cap/t${i}`]: 'sky' } });
    const keys = Object.keys(s.get().accents);
    check('AS-accents-cap-64', keys.length === 64 && !keys.includes('pkg:dev.example.cap/t0') && keys[0] === 'pkg:dev.example.cap/t1' && keys[63] === 'pkg:dev.example.cap/t64', `${keys.length} ${keys[0]}`);
    const s2 = new AppearanceStore(f); s2.load();
    check('AS-accents-cap-persisted', Object.keys(s2.get().accents).length === 64);
    // a hand-edited file with more entries is cut the same way on load
    const many: Record<string, string> = {};
    for (let i = 0; i < 70; i++) many[`pkg:dev.example.cap/t${i}`] = 'sky';
    fs.writeFileSync(f, JSON.stringify({ version: 1, accents: many }));
    const s3 = new AppearanceStore(f); s3.load();
    check('AS-accents-cap-on-load', Object.keys(s3.get().accents).length === 64 && Object.keys(s3.get().accents)[0] === 'pkg:dev.example.cap/t6');
  }
  {
    const d = tdir();
    const f = path.join(d, 'appearance.json');
    fs.writeFileSync(f, '{');
    const s = new AppearanceStore(f);
    quietWarn(() => s.load());
    const left = fs.readdirSync(d);
    check('AS-corrupt-quarantine', JSON.stringify(s.get()) === JSON.stringify(APPEARANCE_DEFAULTS) && !s.readOnly && left.length === 1 && left[0].startsWith('appearance.json.corrupt-'), left.join());
    for (const [label, body] of [['array', '[]'], ['version', '{"version":2,"theme":"cyno"}'], ['no-version', '{"theme":"cyno"}']] as const) {
      const dd = tdir(); const ff = path.join(dd, 'appearance.json');
      fs.writeFileSync(ff, body);
      const st = new AppearanceStore(ff); quietWarn(() => st.load());
      check(`AS-corrupt-${label}`, JSON.stringify(st.get()) === JSON.stringify(APPEARANCE_DEFAULTS) && fs.readdirSync(dd).some(n => n.includes('.corrupt-')));
    }
    // a good object with bad fields keeps the good ones
    const dd = tdir(); const ff = path.join(dd, 'appearance.json');
    fs.writeFileSync(ff, JSON.stringify({ version: 1, theme: '../x', accents: { 'pkg:dev.example.a/b': 'Sky!', 'pkg:dev.example.a/c': 'sky', cyno: 'sky', '__proto__': 'sky' }, fonts: { display: 'comic', body: 'figtree', evil: 'system' }, density: 'huge', bundled: [CTP, '../x', 5, CTP] }));
    const st = new AppearanceStore(ff); st.load();
    check('AS-lenient-fields', JSON.stringify(st.get()) === JSON.stringify({ theme: 'cyno', accents: { 'pkg:dev.example.a/c': 'sky' }, fonts: { display: null, body: 'figtree', mono: null }, density: 'normal', motion: null, textSize: 100, bundled: [CTP] }) &&
      !fs.readdirSync(dd).some(n => n.includes('.corrupt-')), JSON.stringify(st.get()));
  }
  {
    const d = tdir();
    const f = path.join(d, 'appearance.json');
    const content = JSON.stringify({ version: 1, theme: K_MOCHA, accents: {}, fonts: {}, density: 'normal', bundled: [CTP] });
    fs.writeFileSync(f, content);
    const s = new AppearanceStore(f, busyIo);
    quietWarn(() => s.load());
    const code = codeOfSync(() => s.set({ theme: 'cyno' }));
    const code2 = codeOfSync(() => s.forgetPackage(CTP));
    check('AS-locked-readonly', s.readOnly && code === 'unavailable' && code2 === 'unavailable' && JSON.stringify(s.get()) === JSON.stringify(APPEARANCE_DEFAULTS) &&
      fs.readFileSync(f, 'utf8') === content && fs.readdirSync(d).join() === 'appearance.json', `${code} ${code2}`);
    // the same store object recovers on a later load, once the file can be read
    const s2 = new AppearanceStore(f); s2.load();
    check('AS-unlocked-later', !s2.readOnly && s2.get().theme === K_MOCHA);
  }
  {
    const f = path.join(tdir(), 'appearance.json');
    const s = new AppearanceStore(f); s.load();
    const bads: [string, unknown][] = [
      ['theme-number', { theme: 5 }], ['theme-junk', { theme: '../x' }], ['theme-bare-id', { theme: 'nope' }], ['theme-reserved', { theme: 'pkg:dev.example.a/constructor' }],
      ['font-comic', { fonts: { display: 'comic' } }], ['font-role', { fonts: { title: 'system' } }], ['fonts-array', { fonts: [] }],
      ['density', { density: 'huge' }], ['accents-key', { accents: { cyno: 'sky' } }], ['accents-value', { accents: { 'pkg:dev.example.a/b': 5 } }],
      ['unknown-field', { version: 2 }], ['bundled-junk', { bundled: ['../x'] }], ['not-object', null],
    ];
    const wrong = bads.filter(([, p]) => codeOfSync(() => s.set(p as Partial<AppearanceData>)) !== 'bad_params').map(b => b[0]);
    check('AS-bad-patch', wrong.length === 0 && JSON.stringify(s.get()) === JSON.stringify(APPEARANCE_DEFAULTS) && !fs.existsSync(f), wrong.join());
    const partial = codeOfSync(() => s.set({ theme: K_MOCHA, fonts: { display: 'comic' } } as unknown as Partial<AppearanceData>));
    check('AS-bad-patch-atomic', partial === 'bad_params' && s.get().theme === 'cyno');
  }
  {
    // forgetPackage
    const f = path.join(tdir(), 'appearance.json');
    const s = new AppearanceStore(f); s.load();
    s.set({ theme: K_MOCHA, accents: { [K_MOCHA]: 'mauve', [K_LATTE]: 'blue', 'pkg:dev.example.keep/x': 'sky' }, bundled: [CTP, 'dev.example.keep'] });
    s.forgetPackage(CTP);
    check('AS-forget', s.get().theme === 'cyno' && JSON.stringify(s.get().accents) === '{"pkg:dev.example.keep/x":"sky"}' && s.get().bundled.length === 2, JSON.stringify(s.get()));
    s.forgetPackage('dev.example.keep', true);
    check('AS-forget-unbundle', s.get().bundled.join() === CTP && Object.keys(s.get().accents).length === 0);
    // a package id that is a prefix of another is not confused with it
    s.set({ accents: { 'pkg:dev.example.a/x': 'sky', 'pkg:dev.example.a.b/x': 'sky' } });
    s.forgetPackage('dev.example.a');
    check('AS-forget-exact-package', JSON.stringify(s.get().accents) === '{"pkg:dev.example.a.b/x":"sky"}');
  }

  // SV-*
  {
    const e = env();
    e.store.set({ theme: 'pkg:dev.example.gone/x' });
    const eff = e.svc.effective();
    check('SV-effective-fallback', eff.key === 'cyno' && eff.fallback && eff.name === 'Cyno' && e.store.get().theme === 'pkg:dev.example.gone/x' && e.svc.attrs()['data-theme'] === 'cyno' &&
      e.svc.windowColor() === '#030507', JSON.stringify(eff.key));
    check('SV-effective-cyno', (() => { e.store.set({ theme: 'cyno' }); const c = e.svc.effective(); return c.key === 'cyno' && !c.fallback && c.accent === null && c.scheme === 'dark' && c.values === CYNO; })());
  }
  {
    const e = env();
    check('SV-bundled-off-is-fallback', (() => { e.store.set({ theme: K_MOCHA }); return e.svc.effective().fallback && e.svc.effective().key === 'cyno'; })());
    const added = e.svc.addBundled(CTP);
    check('SV-bundled-add', added.result === 'added' && added.id === CTP && added.name === 'Catppuccin themes' && added.themes === 4 && added.refused.length === 0 &&
      e.packages.list().length === 1 && e.packages.offers().length === 0 && e.store.get().bundled.join() === CTP, JSON.stringify(added));
    // the stored Mocha applies the moment its package is on
    const eff = e.svc.effective();
    check('SV-fallback-recovers', eff.key === K_MOCHA && !eff.fallback && eff.name === 'Mocha' && eff.scheme === 'dark' && eff.accent === 'sky', JSON.stringify([eff.key, eff.accent]));
    check('SV-bundled-add-unknown', codeOfSync(() => e.svc.addBundled('nope')) === 'not_found' && codeOfSync(() => e.svc.addBundled(CTP)) === 'not_found');
    await e.svc.remove(CTP);
    check('SV-bundled-remove', e.packages.offers().length === 1 && e.packages.offers()[0].id === CTP && e.packages.list().length === 0 && e.store.get().bundled.length === 0 &&
      e.store.get().theme === 'cyno', JSON.stringify(e.store.get()));
    check('SV-remove-not-found', await codeOfAsync(() => e.svc.remove(CTP)) === 'not_found' && await codeOfAsync(() => e.svc.remove('nope')) === 'not_found');
  }
  {
    const e = env();
    e.svc.addBundled(CTP);
    e.svc.set({ theme: K_MOCHA });
    check('SV-accent-default', e.svc.effective().accent === 'sky' && e.svc.effective().values.roles['--c-ice'] === '#89dceb', e.svc.effective().values.roles['--c-ice']);
    e.svc.set({ accent: 'mauve' });
    check('SV-accent-set', e.svc.effective().accent === 'mauve' && e.svc.effective().values.roles['--c-ice'] === '#cba6f7' && e.store.get().accents[K_MOCHA] === 'mauve' &&
      e.svc.attrs()['data-accent'] === 'mauve');
    e.svc.set({ theme: K_LATTE });
    check('SV-accent-latte-default', e.svc.effective().accent === 'mauve' && e.svc.effective().scheme === 'light' && Object.keys(e.store.get().accents).join() === K_MOCHA);
    e.svc.set({ accent: 'blue' });
    e.svc.set({ theme: K_MACCHIATO });
    check('SV-accent-macchiato-default', e.svc.effective().accent === 'sky');
    e.svc.set({ theme: K_MOCHA });
    check('SV-accent-per-theme', e.svc.effective().accent === 'mauve' && (e.svc.set({ theme: K_LATTE }), e.svc.effective().accent === 'blue') && (e.svc.set({ theme: K_MOCHA }), e.svc.effective().accent === 'mauve'));
    // theme and accent in one patch; a variant of another theme is not accepted
    e.svc.set({ theme: K_LATTE, accent: 'red' });
    check('SV-set-theme-and-accent', e.svc.effective().key === K_LATTE && e.svc.effective().accent === 'red');
    check('SV-set-errors', codeOfSync(() => e.svc.set({ accent: 'nope' })) === 'not_found' && codeOfSync(() => e.svc.set({ accent: 5 as unknown as string })) === 'bad_params' &&
      codeOfSync(() => e.svc.set({ theme: 'pkg:dev.example.nope/x' })) === 'not_found' && codeOfSync(() => e.svc.set({ theme: 'nope' })) === 'bad_params' &&
      codeOfSync(() => e.svc.set({ theme: 5 as unknown as string })) === 'bad_params' && codeOfSync(() => e.svc.set({ foo: 1 } as never)) === 'bad_params' &&
      codeOfSync(() => e.svc.set(null as never)) === 'bad_params');
    check('SV-set-atomic', codeOfSync(() => e.svc.set({ theme: K_MOCHA, accent: 'nope' })) === 'not_found' && e.svc.effective().key === K_LATTE);
    e.svc.set({ theme: 'cyno' });
    check('SV-accent-on-cyno', codeOfSync(() => e.svc.set({ accent: 'sky' })) === 'not_found' && e.svc.effective().accent === null && !('data-accent' in e.svc.attrs()));
    // a stored accent the package no longer has falls back to the default
    e.store.set({ theme: K_MOCHA, accents: { [K_MOCHA]: 'gone' } });
    check('SV-accent-stale-variant', e.svc.effective().accent === 'sky');
  }
  {
    const e = env();
    check('SV-fonts-cyno', JSON.stringify(e.svc.effective().fonts) === JSON.stringify(CYNO.fonts) && JSON.stringify(e.svc.effective().userFonts) === '{"display":null,"body":null,"mono":null}');
    e.svc.addBundled(CTP);
    e.svc.set({ theme: K_MOCHA });
    check('SV-fonts-theme-suggestion', e.svc.effective().fonts.display === 'figtree' && e.svc.effective().fonts.mono === 'jetbrains-mono');
    e.svc.set({ fonts: { display: 'space-grotesk' } });
    const eff = e.svc.effective();
    check('SV-fonts', eff.fonts.display === 'space-grotesk' && eff.userFonts.display === 'space-grotesk' && eff.fonts.body === 'figtree' && eff.userFonts.body === null);
    e.svc.set({ fonts: { display: null } });
    check('SV-fonts-null-resets', e.svc.effective().fonts.display === 'figtree' && e.svc.effective().userFonts.display === null);
    check('SV-fonts-bad', codeOfSync(() => e.svc.set({ fonts: { display: 'comic' as FontKey } })) === 'bad_params' && codeOfSync(() => e.svc.set({ fonts: { title: 'system' } as never })) === 'bad_params' &&
      codeOfSync(() => e.svc.set({ fonts: 'system' as never })) === 'bad_params');
    // the user's fonts belong to the user, not the theme
    e.svc.set({ fonts: { display: 'system' }, theme: 'cyno' });
    check('SV-fonts-kept-across-themes', e.svc.effective().fonts.display === 'system' && e.svc.effective().fonts.body === 'space-grotesk');
  }
  {
    const e = env();
    check('SV-attrs-cyno', JSON.stringify(e.svc.attrs()) === '{"data-theme":"cyno","data-density":"normal","data-motion":"full"}', JSON.stringify(e.svc.attrs()));
    e.svc.addBundled(CTP);
    e.svc.set({ theme: K_MOCHA, accent: 'mauve', fonts: { display: 'space-grotesk' } });
    check('SV-attrs', JSON.stringify(e.svc.attrs()) === `{"data-theme":"${K_MOCHA}","data-accent":"mauve","data-density":"normal","data-motion":"full","data-font-display":"space-grotesk"}`, JSON.stringify(e.svc.attrs()));
    check('SV-window-color', e.svc.windowColor() === '#11111b' && (e.svc.set({ theme: 'cyno' }), e.svc.windowColor() === '#030507') && (e.svc.set({ theme: K_LATTE }), e.svc.windowColor() === '#dce0e8'), e.svc.windowColor());
  }
  {
    const e = env();
    const a = e.svc.css();
    check('SV-css-initial', a.rev === 1 && a.text.startsWith('/* EVE-Cyno themes') && !a.text.includes('data-theme'), String(a.rev));
    check('SV-css-stable', e.svc.css().rev === 1 && e.svc.css().text === a.text);
    e.svc.addBundled(CTP);
    const b = e.svc.css();
    check('SV-css-rev-add-bundled', b.rev === 2 && b.text.includes(`[data-theme="${K_MOCHA}"]`));
    e.svc.set({ theme: K_MOCHA });
    e.svc.set({ theme: K_LATTE, accent: 'red' });
    e.svc.set({ fonts: { body: 'system' } });
    check('SV-css-rev-switch-unchanged', e.svc.css().rev === 2 && e.svc.css().text === b.text);
    await e.packages.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), null);
    const c = e.svc.css();
    check('SV-css-rev-add', c.rev === 3 && c.text.includes(`[data-theme="pkg:${LIGHT_ID}/day"]`));
    await e.svc.remove(LIGHT_ID);
    check('SV-css-rev-remove', e.svc.css().rev === 4 && !e.svc.css().text.includes(LIGHT_ID));
    // text identical to an earlier state, but the rev only moves forward
    e.svc.set({ theme: 'cyno' });
    await e.svc.remove(CTP);
    check('SV-css-rev-monotonic', e.svc.css().rev === 5 && e.svc.css().text === a.text);
  }
  {
    // SV-remove-active: an added package with variants, the stored theme is in it
    const e = env();
    const ctp = JSON.parse(fs.readFileSync(path.join(BUNDLED_DIR, CTP, 'theme.json'), 'utf8')) as J;
    ctp.id = 'dev.example.ctp';
    await e.packages.addBytes(Buffer.from(JSON.stringify(ctp)), null);
    const key = 'pkg:dev.example.ctp/mocha';
    e.svc.set({ theme: key, accent: 'mauve' });
    e.store.set({ accents: { ...e.store.get().accents, 'pkg:dev.example.other/x': 'sky' } });
    check('SV-remove-active-before', e.svc.effective().key === key && e.svc.effective().accent === 'mauve');
    let events = 0;
    e.svc.onChange(() => { events++; });
    await e.svc.remove('dev.example.ctp');
    check('SV-remove-active', e.store.get().theme === 'cyno' && JSON.stringify(e.store.get().accents) === '{"pkg:dev.example.other/x":"sky"}' && !e.svc.effective().fallback &&
      !fs.existsSync(path.join(e.addedDir, 'dev.example.ctp')) && events >= 1, JSON.stringify(e.store.get()));
    // removing another package leaves the choice alone
    await e.packages.addBytes(Buffer.from(JSON.stringify(ctp)), null);
    e.svc.addBundled(CTP);
    e.svc.set({ theme: K_MOCHA });
    await e.svc.remove('dev.example.ctp');
    check('SV-remove-other-keeps-theme', e.store.get().theme === K_MOCHA && e.svc.effective().key === K_MOCHA);
  }
  {
    // an added package that shadows a bundled one: removing it brings the bundled themes back, the stored theme is reset 
    const e = env();
    e.svc.addBundled(CTP);
    await e.packages.addBytes(lightAs(CTP, '0.0.1'), null);
    e.svc.set({ theme: `pkg:${CTP}/day` });
    await e.svc.remove(CTP);
    check('SV-remove-shadow', e.store.get().theme === 'cyno' && e.store.get().bundled.join() === CTP && e.packages.list()[0].source === 'bundled' && !fs.existsSync(path.join(e.addedDir, CTP)));
  }
  {
    const e = env();
    check('SV-density-gated', codeOfSync(() => e.svc.set({ density: 'compact' })) === 'bad_params' && codeOfSync(() => e.svc.set({ density: 'huge' as never })) === 'bad_params' &&
      e.svc.effective().density === 'normal' && e.svc.attrs()['data-density'] === 'normal');
    e.svc.set({ density: 'normal' });
    // a hand-edited file with compact does not change the page
    e.store.set({ density: 'compact' });
    check('SV-density-stored-compact-ignored', e.svc.effective().density === 'normal' && e.svc.attrs()['data-density'] === 'normal');
  }
  {
    // a locked settings file: the service reports unavailable, the packages still work
    const dir = tdir();
    const file = path.join(dir, 'appearance.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, theme: K_MOCHA, bundled: [CTP] }));
    const e = env({ io: busyIo, file, addedDir: path.join(dir, 'themes') });
    await e.packages.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), null);
    check('SV-locked', e.store.readOnly && codeOfSync(() => e.svc.set({ theme: 'cyno' })) === 'unavailable' && codeOfSync(() => e.svc.addBundled(CTP)) === 'unavailable' &&
      e.svc.effective().key === 'cyno' && fs.readFileSync(file, 'utf8').includes(K_MOCHA), String(e.store.readOnly));
    await e.svc.remove(LIGHT_ID);
    check('SV-locked-remove-added-ok', e.packages.list().length === 0 && !fs.existsSync(path.join(dir, 'themes', LIGHT_ID)));
    check('SV-locked-unbundle-unavailable', await codeOfAsync(() => e.svc.remove(CTP)) === 'not_found');
  }
  {
    // malformed input is bad_params
    const e = env();
    check('SV-malformed-bad-params', await codeOfAsync(() => e.svc.remove({} as never)) === 'bad_params' && codeOfSync(() => e.svc.addBundled(5 as never)) === 'bad_params' &&
      codeOfSync(() => e.svc.addBundled({} as never)) === 'bad_params');
    e.svc.addBundled(CTP);
    e.svc.set({ theme: K_MOCHA });
    check('SV-accent-malformed-bad-params', codeOfSync(() => e.svc.set({ accent: 'Sky!' })) === 'bad_params' && codeOfSync(() => e.svc.set({ accent: '' })) === 'bad_params' &&
      codeOfSync(() => e.svc.set({ accent: 'nope' })) === 'not_found');
  }
  {
    // events
    const e = env();
    let n = 0;
    const off = e.svc.onChange(() => { n++; });
    e.svc.addBundled(CTP);
    const afterAdd = n;
    e.svc.set({ theme: K_MOCHA });
    const afterSet = n;
    e.svc.set({ theme: K_MOCHA });
    const afterSame = n;
    await e.packages.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), null);
    const afterPkg = n;
    off();
    e.svc.set({ theme: 'cyno' });
    check('SV-events', afterAdd >= 1 && afterSet > afterAdd && afterSame === afterSet && afterPkg > afterSame && n === afterPkg, [afterAdd, afterSet, afterSame, afterPkg, n].join());
  }
  {
    // a reload over the same files (a restart) gives the same state
    const e = env();
    e.svc.addBundled(CTP);
    await e.packages.addBytes(fixture('themes', LIGHT_ID, 'theme.json'), null);
    e.svc.set({ theme: K_MOCHA, accent: 'pink', fonts: { mono: 'system' } });
    const css = e.svc.css().text;
    const e2 = env({ file: e.file, addedDir: e.addedDir });
    check('SV-restart', e2.svc.effective().key === K_MOCHA && e2.svc.effective().accent === 'pink' && e2.svc.effective().userFonts.mono === 'system' &&
      e2.svc.css().text === css && JSON.stringify(e2.svc.attrs()) === JSON.stringify(e.svc.attrs()));
  }
}

// ---- the page's decision of when to apply an appearance event (renderer-src/theme.ts runs it) --------------------------------
{
  const A = { 'data-theme': 'pkg:a.b.c/x' }, B = { 'data-theme': 'cyno' }, C = { 'data-theme': 'pkg:a.b.c/y' };
  const J = (v: unknown): string => JSON.stringify(v);
  const loadOf = (st: { do: string; load?: number }): number => (st.do === 'reload' ? st.load ?? -1 : -1);
  // A page that does not know its loaded revision treats the first event as stale and reloads the sheet once
  const s1 = newApplyState(null);
  const e1 = onAppearance(s1, { attrs: A, cssRev: 3 });
  check('APPLY-unknown-rev-reloads', e1.do === 'reload' && s1.rev === '3' && s1.loading);
  check('APPLY-load-applies-pending', J(onSheetDone(s1, loadOf(e1))) === J(A) && !s1.loading);
  const e2 = onAppearance(s1, { attrs: B, cssRev: 3 });
  check('APPLY-same-rev-applies', e2.do === 'apply' && J(e2.attrs) === J(B));
  // An add (new rev) then a switch while the sheet loads: the switch replaces the pending attributes, nothing is applied early
  const s2 = newApplyState('1');
  const r = onAppearance(s2, { attrs: A, cssRev: 2 });
  const d = onAppearance(s2, { attrs: C, cssRev: 2 });
  check('APPLY-defer-replaces-pending', r.do === 'reload' && d.do === 'defer' && J(onSheetDone(s2, loadOf(r))) === J(C));
  check('APPLY-second-fire-is-nothing', onSheetDone(s2, loadOf(r)) === null);
  const e3 = onAppearance(s2, { attrs: B, cssRev: 2 });
  check('APPLY-late-timer-after-switch', e3.do === 'apply' && onSheetDone(s2, loadOf(r)) === null);
  const s3 = newApplyState('1');
  const f1 = onAppearance(s3, { attrs: A, cssRev: 2 });
  const f2 = onAppearance(s3, { attrs: C, cssRev: 3 });
  check('APPLY-latest-load-only', f1.do === 'reload' && f2.do === 'reload' && onSheetDone(s3, loadOf(f1)) === null && J(onSheetDone(s3, loadOf(f2))) === J(C));
  check('APPLY-known-rev-no-reload', onAppearance(newApplyState('5'), { attrs: A, cssRev: 5 }).do === 'apply');
  // MO-*: the motion level 
  {
    const lvl = (e: ReturnType<typeof env>) => `${e.svc.effective().motion}/${String(e.svc.effective().motionChoice)}`;
    const table: [boolean, 'full' | 'reduced' | 'off' | null, string][] = [
      [false, null, 'full/null'], [true, null, 'reduced/null'],
      [false, 'full', 'full/full'], [true, 'full', 'full/full'], [false, 'reduced', 'reduced/reduced'], [true, 'reduced', 'reduced/reduced'],
      [false, 'off', 'off/off'], [true, 'off', 'off/off'],
    ];
    const bad = table.filter(([sys, st, want]) => { const e = env(); e.svc.setSystemReduce(sys); e.svc.set({ motion: st }); return lvl(e) !== want; });
    check('MO-resolution-table', bad.length === 0, JSON.stringify(bad));
    const e = env();
    let seen = 0;
    e.svc.onChange(() => { seen++; });
    e.svc.setSystemReduce(true);
    check('MO-emit-on-resolved-change', seen === 1 && e.svc.attrs()['data-motion'] === 'reduced');
    e.svc.setSystemReduce(true);
    check('MO-no-emit-on-repeat', seen === 1);
    e.svc.set({ motion: 'off' });
    check('MO-emit-on-set', seen === 2 && e.svc.attrs()['data-motion'] === 'off');
    e.svc.setSystemReduce(false);
    check('MO-no-emit-under-stored-choice', seen === 2);
    e.svc.set({ motion: 'off' });
    check('MO-no-emit-on-same-set', seen === 2);
    e.svc.set({ motion: null });
    check('MO-emit-on-follow', seen === 3 && e.svc.attrs()['data-motion'] === 'full');
    check('MO-set-refuses-junk', codeOfSync(() => e.svc.set({ motion: 'fast' as never })) === 'bad_params' && codeOfSync(() => e.svc.set({ motion: 1 as never })) === 'bad_params' &&
      codeOfSync(() => e.svc.setSystemReduce('yes' as never)) === 'bad_params' && lvl(e) === 'full/null');
    // store round trip and a corrupt value
    e.svc.set({ motion: 'reduced' });
    const s2 = new AppearanceStore(e.file); s2.load();
    const disk = JSON.parse(fs.readFileSync(e.file, 'utf8')) as J;
    check('MO-store-roundtrip', s2.get().motion === 'reduced' && disk.motion === 'reduced' && disk.version === 1);
    const f2 = path.join(tdir(), 'appearance.json');
    for (const v of ['fast', 3, {}, true]) {
      fs.writeFileSync(f2, JSON.stringify({ version: 1, theme: 'cyno', motion: v }));
      const s3 = new AppearanceStore(f2); s3.load();
      if (s3.get().motion !== null) check('MO-store-corrupt-null', false, JSON.stringify(v));
    }
    fs.writeFileSync(f2, JSON.stringify({ version: 1, theme: 'cyno' }));
    const s4 = new AppearanceStore(f2); s4.load();
    check('MO-store-corrupt-null', s4.get().motion === null);
    // the test-build default (existing GUI modes run at Off) sits between the choice and the system
    const t = env();
    t.svc.setTestDefault('off');
    check('MO-test-default-off-over-system', t.svc.effective().motion === 'off' && t.svc.effective().motionChoice === null);
    t.svc.set({ motion: 'full' });
    check('MO-stored-wins-over-test-default', t.svc.effective().motion === 'full');
    t.svc.set({ motion: null }); t.svc.setTestDefault(null); t.svc.setSystemReduce(true);
    check('MO-test-default-cleared-follows-system', t.svc.effective().motion === 'reduced');
    // hostscheme injects the level from the late getter (the service's attrs)
    const inj2 = injectHtmlAttrs('<html lang="en"><head>', e.svc.attrs());
    check('MO-hostscheme-injects-data-motion', /^<html lang="en" data-theme="cyno" data-density="normal" data-motion="reduced">/.test(inj2), inj2);
    // the persisted-schema rule: appearance.json exactly as build 0.1.0 wrote it (no `motion`), with non-default values, version 1
    {
      const old = { version: 1, theme: K_MOCHA, accents: { [K_MOCHA]: 'mauve' }, fonts: { display: 'figtree', body: null, mono: 'system' }, density: 'compact', bundled: [CTP] };
      const f010 = path.join(tdir(), 'appearance.json');
      fs.writeFileSync(f010, JSON.stringify(old, null, 2) + '\n');
      const s010 = new AppearanceStore(f010); s010.load();
      const g = s010.get();
      check('MO-0.1.0-file-loads-with-motion-null', g.theme === old.theme && JSON.stringify(g.accents) === JSON.stringify(old.accents) && JSON.stringify(g.fonts) === JSON.stringify(old.fonts) &&
        g.density === old.density && JSON.stringify(g.bundled) === JSON.stringify(old.bundled) && g.motion === null && !s010.readOnly, JSON.stringify(g));
      s010.set({ motion: 'off' });
      const back = JSON.parse(fs.readFileSync(f010, 'utf8')) as J;
      const kept = (Object.keys(old) as (keyof typeof old)[]).every(k => JSON.stringify(back[k]) === JSON.stringify(old[k]));
      check('MO-0.1.0-fields-survive-motion-set', kept && back.version === 1 && back.motion === 'off', JSON.stringify(back));
    }
    // the host-page getter: DEFAULT_ATTRS (no service yet) never carries data-motion; the late getter that serves the pages carries the service's level.
    check('MO-default-attrs-without-motion', JSON.stringify(Object.keys(DEFAULT_ATTRS)) === '["data-theme","data-density"]' && !('data-motion' in DEFAULT_ATTRS), JSON.stringify(DEFAULT_ATTRS));
    // wire.ts and hostui/appearance.ts import electron: load them against a stub, as selftest-popouts does
    {
      const Mod = require('node:module') as { _load: (req: string, ...a: unknown[]) => unknown };
      const realLoad = Mod._load;
      const stub = { BaseWindow: class {}, dialog: {}, nativeTheme: {}, systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: true }) } };
      Mod._load = function (this: unknown, req: string, ...a: unknown[]) { return req === 'electron' ? stub : realLoad.call(this, req, ...a); };
      try {
        const wire = require('./themes/wire') as typeof import('./themes/wire');
        const handlers = new Map<string, (p: unknown, from: unknown, wc: number, meta: unknown) => unknown>();
        const casts: string[] = [];
        const server = { register: (m: string, fn: (p: unknown, from: unknown, wc: number, meta: unknown) => unknown) => { handlers.set(m, fn); }, emit: () => {} };
        check('MO-late-attrs-before-wire-is-default', wire.lateHtmlAttrs() === DEFAULT_ATTRS);
        const w = wire.wireAppearance({ server: server as never, addedDir: path.join(tdir(), 'themes'), file: path.join(tdir(), 'appearance.json'), bundledDir: BUNDLED_DIR,
          parent: () => undefined, recolor: () => {}, log: () => {}, broadcast: (ev: string) => { casts.push(ev); }, themeOf: () => ({}) });
        const svc = w.parts().service;
        svc.setTestDefault(null); svc.setSystemReduce(true);
        const late = wire.lateHtmlAttrs();
        check('MO-hostscheme-through-lateHtmlAttrs', late['data-motion'] === 'reduced' && late['data-theme'] === 'cyno' && 'data-css-rev' in late &&
          /^<html lang="en" data-theme="cyno" data-density="normal" data-motion="reduced" data-css-rev="\d+">/.test(injectHtmlAttrs('<html lang="en"><head>', late)), JSON.stringify(late));
        // appearance.systemMotion refuses anything but { reduce: boolean }
        const sm = handlers.get('appearance.systemMotion')!;
        const codes = [null, [], {}, { reduce: 'yes' }, { reduce: 1 }, 'true'].map(p => codeOfSync(() => sm(p, 0, 0, {})));
        check('MO-systemMotion-bad-params', codes.every(c => c === 'bad_params'), codes.join());
        check('MO-systemMotion-accepts-boolean', codeOfSync(() => sm({ reduce: false }, 0, 0, {})) === 'none' && svc.systemReduces() === false && wire.lateHtmlAttrs()['data-motion'] === 'full');
        // a text-size-only change: the pages hear appearance.applied, the plugins' ThemeInfo is unchanged so no theme.changed goes out 
        {
          const sent: string[] = [];
          (server as { emit: unknown }).emit = (ev: string) => { sent.push(ev); };
          svc.setTestDefault('off');
          casts.length = 0;
          const sizeBefore = svc.effective().textSize;
          svc.set({ textSize: sizeBefore === 125 ? 110 : 125 });
          check('TS-wire-textsize-only: appearance.applied, no theme.changed', sent.includes('appearance.applied') && casts.length === 0, `${sent.join()} / ${casts.join()}`);
          svc.set({ motion: 'reduced' });
          check('TS-wire-theme-change-still-broadcasts', casts.includes('theme.changed'), casts.join());
        }
        // The zoom keys respect the display: Ctrl+= stops at the largest step that fits (Settings greys out the others), a step kept from a
        // larger display still steps down with Ctrl+-, and Ctrl+0 always resets. The keys go through the app's one tracker, as every host page's handler does.
        {
          const { textZoom: tz } = require('./textzoom') as typeof import('./textzoom');
          const kdir = tdir();
          const wk = wire.wireAppearance({ server: { register: () => {}, emit: () => {} } as never, addedDir: path.join(kdir, 'themes'), file: path.join(kdir, 'appearance.json'),
            bundledDir: BUNDLED_DIR, parent: () => undefined, recolor: () => {}, log: () => {}, textSizeFits: s => s <= 110 });
          const ks = wk.parts().service;
          const seen: number[] = [];
          const press = (key: string): void => { tz.handleKey({ preventDefault: () => {} }, { type: 'keyDown', key, control: true, meta: false }); seen.push(ks.effective().textSize); };
          press('='); press('='); press('=');
          ks.set({ textSize: 150 }); // kept from a larger display
          press('='); press('-'); press('='); press('-'); press('0');
          check('TS-wire-keys-respect-fits: Ctrl+= stops at 110 (the largest that fits), 150 steps down to 125 and stays there on Ctrl+=, Ctrl+- and Ctrl+0 unaffected',
            j(seen) === '[110,110,110,150,125,125,110,100]', j(seen));
          tz.set(100);
        }
        // The steps that fit follow the display: `refitTextSizes` tells the pages (`appearance.applied`, so Settings reads `appearance.view` again)
        // when the steps that fit differ from what the last `appearance.view` answered, and stays quiet when they do not.
        {
          let fitMax = 110;
          const sent: string[] = [];
          const rh = new Map<string, (p: unknown, from: unknown, wc: number, meta: unknown) => unknown>();
          const rdir = tdir();
          const wr = wire.wireAppearance({ server: { register: (m: string, fn: (p: unknown, from: unknown, wc: number, meta: unknown) => unknown) => { rh.set(m, fn); }, emit: (ev: string) => { sent.push(ev); } } as never,
            addedDir: path.join(rdir, 'themes'), file: path.join(rdir, 'appearance.json'), bundledDir: BUNDLED_DIR, parent: () => undefined, recolor: () => {}, log: () => {}, textSizeFits: s => s <= fitMax });
          const view = () => rh.get('appearance.view')!({}, 'main', 0, {}) as AppearanceView;
          sent.length = 0;
          wr.refitTextSizes(); // no page has read the steps yet: told
          const unread = sent.length;
          const v1 = view(); // Settings reads them
          wr.refitTextSizes(); // nothing moved since: quiet
          const same = sent.length;
          fitMax = 150; wr.refitTextSizes(); // the window went to a larger display: told
          const moved = sent.length;
          const v2 = view(); // a page read the new steps (the window reopened there, say)
          wr.refitTextSizes();
          const again = sent.length;
          fitMax = 110; wr.refitTextSizes(); // back on the smaller display: told, compared with what the last view answered
          check('TS-wire-refit: the pages hear appearance.applied when the steps that fit differ from the last view, not when they match',
            unread === 1 && same === 1 && moved === 2 && again === 2 && sent.length === 3 && sent.every(e => e === 'appearance.applied')
            && v1.textSizes.filter(s => s.fits).length === 3 && v2.textSizes.every(s => s.fits), j({ unread, same, moved, again, sent }));
        }
      } finally { Mod._load = realLoad; }
    }
  }
}

// ---- TS-*: the text size in appearance.json, the service and the Appearance view -------------------------------
{
  const disk = (f: string): J => JSON.parse(fs.readFileSync(f, 'utf8')) as J;
  // the store: the default, every step round trips, one write and one event per real change
  {
    const f = path.join(tdir(), 'appearance.json');
    const s = new AppearanceStore(f); s.load();
    check('TS-store-default-100', s.get().textSize === 100 && APPEARANCE_DEFAULTS.textSize === 100 && !fs.existsSync(f));
    let seen = 0;
    s.onChange(() => { seen++; });
    s.set({ textSize: 100 });
    check('TS-store-default-set-no-write-no-event', seen === 0 && !fs.existsSync(f));
    const bad = TEXT_SIZES.filter(t => { s.set({ textSize: t }); const s2 = new AppearanceStore(f); s2.load(); return s.get().textSize !== t || s2.get().textSize !== t || disk(f).textSize !== t || disk(f).version !== 1; });
    check('TS-store-roundtrip-every-step', bad.length === 0 && seen === TEXT_SIZES.length, `${bad.join()} seen ${seen}`);
    const before = fs.readFileSync(f, 'utf8');
    s.set({ textSize: 150 });
    check('TS-store-repeat-no-write-no-event', seen === TEXT_SIZES.length && fs.readFileSync(f, 'utf8') === before);
    // the writes of the other fields keep the size
    s.set({ theme: K_MOCHA, bundled: [CTP] });
    s.forgetPackage(CTP, true);
    check('TS-store-other-writes-keep-size', s.get().textSize === 150 && disk(f).textSize === 150 && s.get().theme === 'cyno' && s.get().bundled.length === 0, j(disk(f)));
  }
  // lenient read: the raw JSON of the field and the size it reads as; the file is neither quarantined nor rewritten, the other fields stay
  {
    const table: [string, number][] = [
      ['', 100], ['null', 100], ['"125"', 100], ['true', 100], ['{}', 100], ['[125]', 100], ['1e999', 100], ['-1e999', 100],
      ['0', 90], ['-5', 90], ['50', 90], ['89.9', 90], ['92', 90], ['95', 100], ['105', 100], ['112', 110], ['117.5', 110], ['118', 125],
      ['137.5', 125], ['140', 150], ['175', 150], ['200', 150], ['1e9', 150],
      ...TEXT_SIZES.map((t): [string, number] => [String(t), t]),
    ];
    const wrong: string[] = [];
    for (const [raw, want] of table) {
      const d = tdir(); const ff = path.join(d, 'appearance.json');
      const body = `{"version":1,"theme":"${K_MOCHA}","motion":"off"${raw === '' ? '' : `,"textSize":${raw}`},"bundled":["${CTP}"]}`;
      fs.writeFileSync(ff, body);
      const st = new AppearanceStore(ff); st.load();
      const g = st.get();
      if (g.textSize !== want || g.theme !== K_MOCHA || g.motion !== 'off' || g.bundled.join() !== CTP || st.readOnly || fs.readFileSync(ff, 'utf8') !== body ||
        fs.readdirSync(d).join() !== 'appearance.json') wrong.push(`${raw || 'missing'}->${g.textSize}`);
    }
    check('TS-store-lenient: missing or not a number 100, clamped to 90..150, snapped to the nearest step (a tie towards 100), file kept as it is', wrong.length === 0, wrong.join(' '));
  }
  // strict write: only an exact step, checked before anything is applied
  {
    const f = path.join(tdir(), 'appearance.json');
    const s = new AppearanceStore(f); s.load();
    const bads: unknown[] = [105, 95, 100.5, 0, -100, 175, 200, '125', '100', null, NaN, Infinity, true, {}, [125], undefined];
    const wrong = bads.filter(v => codeOfSync(() => s.set({ textSize: v } as never)) !== 'bad_params').map(v => j(v) ?? String(v));
    check('TS-store-strict-patch', wrong.length === 0 && s.get().textSize === 100 && !fs.existsSync(f), wrong.join());
    check('TS-store-strict-patch-atomic', codeOfSync(() => s.set({ theme: K_MOCHA, textSize: 105 } as never)) === 'bad_params' && s.get().theme === 'cyno' && !fs.existsSync(f));
  }
  // a busy file: read-only for the session at the default, never overwritten; a corrupt file: quarantined, the default; a failed save changes nothing
  {
    const d = tdir(); const f = path.join(d, 'appearance.json');
    const content = JSON.stringify({ version: 1, theme: K_MOCHA, textSize: 125, bundled: [CTP] });
    fs.writeFileSync(f, content);
    const s = new AppearanceStore(f, busyIo);
    quietWarn(() => s.load());
    check('TS-store-locked', s.readOnly && s.get().textSize === 100 && codeOfSync(() => s.set({ textSize: 110 })) === 'unavailable' && s.get().textSize === 100 &&
      fs.readFileSync(f, 'utf8') === content && fs.readdirSync(d).join() === 'appearance.json');
    const s2 = new AppearanceStore(f); s2.load();
    check('TS-store-unlocked-later', !s2.readOnly && s2.get().textSize === 125);
    const dc = tdir(); const fc = path.join(dc, 'appearance.json');
    fs.writeFileSync(fc, JSON.stringify({ version: 2, textSize: 150 }));
    const sc = new AppearanceStore(fc); quietWarn(() => sc.load());
    check('TS-store-corrupt-100', sc.get().textSize === 100 && !sc.readOnly && fs.readdirSync(dc).some(n => n.includes('.corrupt-')));
    const sf = new AppearanceStore(path.join(tdir(), 'gone', 'appearance.json')); sf.load();
    let ev = 0; sf.onChange(() => { ev++; });
    check('TS-store-save-fails', quietWarn(() => codeOfSync(() => sf.set({ textSize: 125 }))) === 'unavailable' && sf.get().textSize === 100 && ev === 0);
  }
  // the persisted-schema rule: appearance.json exactly as build 0.1.0 wrote it (no `motion`, no `textSize`), with non-default values, version 1
  {
    const old = { version: 1, theme: K_MOCHA, accents: { [K_MOCHA]: 'mauve' }, fonts: { display: 'figtree', body: null, mono: 'system' }, density: 'compact', bundled: [CTP] };
    const keys010 = Object.keys(old);
    const same010 = (o: J): boolean => keys010.filter(k => k !== 'version').every(k => j(o[k]) === j((old as J)[k]));
    const f010 = path.join(tdir(), 'appearance.json');
    const raw010 = JSON.stringify(old, null, 2) + '\n';
    fs.writeFileSync(f010, raw010);
    const s010 = new AppearanceStore(f010); s010.load();
    const g = s010.get();
    check('TS-0.1.0-file-loads-with-text-size-100', same010(g as unknown as J) && g.motion === null && g.textSize === 100 && !s010.readOnly && fs.readFileSync(f010, 'utf8') === raw010, j(g));
    s010.set({ textSize: 125 });
    const back = disk(f010);
    // build 0.1.0 accepts an object with version 1 and reads only its own keys: the new keys are the only extra ones, every 0.1.0 key is unchanged
    const extra = Object.keys(back).filter(k => !keys010.includes(k)).sort();
    check('TS-0.1.0-fields-survive-text-size-set', same010(back) && back.version === 1 && back.textSize === 125 && j(extra) === j(['motion', 'textSize']), j(back));
    // a beta tester goes back to 0.1.0, whose next save writes only its own keys; this build then reads every other choice and the default size
    fs.writeFileSync(f010, JSON.stringify(Object.fromEntries(keys010.map(k => [k, back[k]])), null, 2) + '\n');
    const sBack = new AppearanceStore(f010); sBack.load();
    check('TS-0.1.0-downgrade-forgets-only-the-size', same010(sBack.get() as unknown as J) && sBack.get().textSize === 100 && !sBack.readOnly, j(sBack.get()));
  }
  // the same pair for the current shape (with `motion`, before this field)
  {
    const cur = { version: 1, theme: K_MOCHA, accents: { [K_MOCHA]: 'mauve' }, fonts: { display: 'figtree', body: null, mono: 'system' }, density: 'compact', motion: 'reduced', bundled: [CTP] };
    const keys = Object.keys(cur).filter(k => k !== 'version');
    const sameCur = (o: J): boolean => keys.every(k => j(o[k]) === j((cur as J)[k]));
    const fc = path.join(tdir(), 'appearance.json');
    const rawc = JSON.stringify(cur, null, 2) + '\n';
    fs.writeFileSync(fc, rawc);
    const sc = new AppearanceStore(fc); sc.load();
    check('TS-current-file-loads-with-text-size-100', sameCur(sc.get() as unknown as J) && sc.get().textSize === 100 && fs.readFileSync(fc, 'utf8') === rawc, j(sc.get()));
    sc.set({ textSize: 150 });
    const backc = disk(fc);
    check('TS-current-fields-survive-text-size-set', sameCur(backc) && backc.version === 1 && backc.textSize === 150 && Object.keys(backc).length === Object.keys(cur).length + 1, j(backc));
  }
  // the service: effective size, strict set, an event only on a real change; the html attributes, the stylesheet and the plugin theme do not carry the size
  {
    const e = env();
    check('TS-svc-default-100', e.svc.effective().textSize === 100);
    const attrs0 = j(e.svc.attrs()), info0 = j(e.svc.pluginInfo(PALETTE[0].cls)), rev0 = e.svc.css().rev;
    let seen = 0;
    e.svc.onChange(() => { seen++; });
    e.svc.set({ textSize: 100 });
    check('TS-svc-no-emit-on-default', seen === 0 && !fs.existsSync(e.file));
    e.svc.set({ textSize: 125 });
    check('TS-svc-set-emits-once', seen === 1 && e.svc.effective().textSize === 125 && e.store.get().textSize === 125);
    e.svc.set({ textSize: 125 });
    e.svc.set({ textSize: 125, motion: null });
    check('TS-svc-no-emit-on-same-set', seen === 1);
    const info = e.svc.pluginInfo(PALETTE[0].cls);
    check('TS-svc-attrs-css-plugin-theme-unchanged', j(e.svc.attrs()) === attrs0 && j(info) === info0 && !('textSize' in info) && e.svc.css().rev === rev0, j(e.svc.attrs()));
    const junk: unknown[] = [105, 0, 175, '125', null, NaN, true, {}];
    const wrong = junk.filter(v => codeOfSync(() => e.svc.set({ textSize: v } as never)) !== 'bad_params').map(v => j(v) ?? String(v));
    check('TS-svc-set-refuses-junk', wrong.length === 0 && e.svc.effective().textSize === 125 && seen === 1, wrong.join());
    check('TS-svc-set-atomic', codeOfSync(() => e.svc.set({ fonts: { display: 'figtree' }, textSize: 105 } as never)) === 'bad_params' &&
      codeOfSync(() => e.svc.set({ theme: 'pkg:dev.example.nope/x', textSize: 150 })) === 'not_found' && e.svc.effective().textSize === 125 && e.svc.effective().userFonts.display === null && seen === 1);
    e.svc.set({ motion: 'off', textSize: 110 });
    check('TS-svc-with-motion-one-event', seen === 2 && e.svc.effective().textSize === 110 && e.svc.effective().motion === 'off' && disk(e.file).textSize === 110);
    const e2 = env({ file: e.file, addedDir: e.addedDir });
    check('TS-svc-restart', e2.svc.effective().textSize === 110);
    // a package theme carries the size the same way as Cyno
    e2.svc.addBundled(CTP);
    e2.svc.set({ theme: K_MOCHA, textSize: 150 });
    check('TS-svc-package-theme', e2.svc.effective().key === K_MOCHA && e2.svc.effective().textSize === 150, e2.svc.effective().key);
    const dir = tdir(); const file = path.join(dir, 'appearance.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, textSize: 150 }));
    const l = env({ io: busyIo, file, addedDir: path.join(dir, 'themes') });
    check('TS-svc-locked', codeOfSync(() => l.svc.set({ textSize: 125 })) === 'unavailable' && l.svc.effective().textSize === 100 && fs.readFileSync(file, 'utf8').includes('150'));
  }
  // the Appearance view and `appearance.set`; hostui/appearance.ts imports electron, so it loads against a stub as in the MO block
  {
    // the page-side step type and the host's agree both ways (buildView checks the other way)
    const back: TextSize[] = [] as TextSizePct[];
    const Mod = require('node:module') as { _load: (req: string, ...a: unknown[]) => unknown };
    const realLoad = Mod._load;
    const stub = { BaseWindow: class {}, dialog: {}, nativeTheme: {}, systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: false }) } };
    Mod._load = function (this: unknown, req: string, ...a: unknown[]) { return req === 'electron' ? stub : realLoad.call(this, req, ...a); };
    try {
      const ha = require('./hostui/appearance') as typeof import('./hostui/appearance');
      const e = env();
      const parts = { service: e.svc, packages: e.packages, store: e.store };
      const v0 = ha.buildView(parts);
      check('TS-view-default-every-step-fits', back.length === 0 && v0.textSize === 100 && j(v0.textSizes) === j(TEXT_SIZES.map(pct => ({ pct, fits: true }))), j([v0.textSize, v0.textSizes]));
      const handlers = new Map<string, (p: unknown, from: unknown, wc: number, meta: unknown) => unknown>();
      const server = { register: (m: string, fn: (p: unknown, from: unknown, wc: number, meta: unknown) => unknown) => { handlers.set(m, fn); }, emit: () => {} };
      ha.registerAppearance(server as never, { parts: () => parts, pick: async () => null, textSizeFits: s => s <= 110 });
      const set = handlers.get('appearance.set')!, view = handlers.get('appearance.view')!;
      check('TS-handler-set', codeOfSync(() => set({ textSize: 150 }, 'popout:x', 0, {})) === 'not_permitted' && e.svc.effective().textSize === 100 &&
        codeOfSync(() => set({ textSize: 105 }, 'main', 0, {})) === 'bad_params' && codeOfSync(() => set({ textSize: 150 }, 'main', 0, {})) === 'none' && e.svc.effective().textSize === 150);
      const v1 = view({}, 'main', 0, {}) as AppearanceView;
      check('TS-view-size-and-fits', v1.textSize === 150 && j(v1.textSizes) === j([90, 100, 110, 125, 150].map(pct => ({ pct, fits: pct <= 110 }))), j(v1.textSizes));
      const dir = tdir(); const file = path.join(dir, 'appearance.json');
      fs.writeFileSync(file, JSON.stringify({ version: 1, textSize: 150 }));
      const l = env({ io: busyIo, file, addedDir: path.join(dir, 'themes') });
      const vl = ha.buildView({ service: l.svc, packages: l.packages, store: l.store });
      check('TS-view-locked', vl.readOnly && vl.textSize === 100 && vl.textSizes.length === TEXT_SIZES.length);
    } finally { Mod._load = realLoad; }
  }
}

// ---- the plugin-facing theme
async function task6(): Promise<void> {
  // FONT_STACKS transcribes the draft's --font-* lines (tokens.themes-draft.css:32-36)
  check('FS-stacks', FONT_STACKS.display['space-grotesk'] === '"Space Grotesk", system-ui, sans-serif' && FONT_STACKS.body.figtree === '"Figtree", system-ui, sans-serif' &&
    FONT_STACKS.mono['jetbrains-mono'] === '"JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace' && FONT_STACKS.display.system === 'system-ui, sans-serif' &&
    FONT_STACKS.body.system === 'system-ui, sans-serif' && FONT_STACKS.mono.system === 'ui-monospace, "SF Mono", Consolas, monospace');
  const { svc } = env();
  const cls = PALETTE[0]; // c-intel, orange
  const t = svc.pluginInfo(cls.cls);
  check('TI-cyno', t.id === 'cyno' && t.name === 'Cyno' && t.scheme === 'dark' && t.density === 'normal' && t.colors.background === '#06080c' && t.colors.text === '#e8eef7' &&
    t.colors.window === CYNO.roles['--c-window'] && t.colors.surface === '#0b0f17' && t.colors.raised === '#121a28' && t.colors.line === '#2a3a55' &&
    t.colors.textMuted === '#8595b0' && t.colors.textDim === '#7e8da9' && t.colors.ok === '#6ed878' && t.colors.warn === '#ffb84d' && t.colors.bad === '#ff5b6a', JSON.stringify(t));
  check('TI-shape', Object.keys(t.colors).sort().join() === 'background,bad,line,ok,own,raised,surface,text,textDim,textMuted,warn,window' && !('accent' in t.colors) &&
    !JSON.stringify(t).includes('#4ad6f5') && t.radius === 2 && t.fonts.display === FONT_STACKS.display['space-grotesk'] && t.fonts.mono === FONT_STACKS.mono['jetbrains-mono']);
  check('TI-own-per-plugin', PALETTE.every(p => svc.pluginInfo(p.cls).colors.own === CYNO.roles[`--c-pal-${p.slot}` as RoleKey]) && svc.pluginInfo('nope').colors.own === CYNO.roles['--c-pal-orange']);
  const e = env();
  await e.packages.addBytes(lightAs(LIGHT_ID), null);
  e.svc.set({ theme: `pkg:${LIGHT_ID}/day` });
  const l = e.svc.pluginInfo(cls.cls);
  const lv = e.svc.effective().values;
  check('TI-light', l.id === `pkg:${LIGHT_ID}/day` && l.scheme === 'light' && l.colors.background === lv.roles['--c-void'] && l.colors.text === lv.roles['--c-fg'] &&
    l.colors.own === lv.roles['--c-pal-orange'] && l.colors.background !== t.colors.background, JSON.stringify(l));
  // TI-motion (API 1.28.0): pluginInfo carries the resolved level for each stored/system pair, and one change event per level change
  {
    const tbl: [boolean, 'full' | 'reduced' | 'off' | null, string][] = [
      [false, null, 'full'], [true, null, 'reduced'], [false, 'full', 'full'], [true, 'full', 'full'],
      [false, 'reduced', 'reduced'], [true, 'reduced', 'reduced'], [false, 'off', 'off'], [true, 'off', 'off'],
    ];
    const bad = tbl.filter(([sys, st, want]) => { const m = env(); m.svc.setSystemReduce(sys); m.svc.set({ motion: st }); const i = m.svc.pluginInfo(cls.cls); return i.motion !== want || i.motion !== m.svc.effective().motion; });
    check('TI-motion-level', bad.length === 0 && Object.keys(t).includes('motion'), JSON.stringify(bad));
    const m = env();
    let seen = 0, last = '';
    m.svc.onChange(() => { seen++; last = m.svc.pluginInfo(cls.cls).motion; });
    m.svc.setSystemReduce(true);
    check('TI-motion-changed-once', seen === 1 && last === 'reduced', `${seen} ${last}`);
    m.svc.setSystemReduce(true); m.svc.set({ motion: 'reduced' }); m.svc.setSystemReduce(false);   // storing a level sends one event; the system flip under a stored level changes nothing and sends none
    check('TI-motion-store-then-system-flip-one-event', seen === 2 && last === 'reduced' && m.svc.pluginInfo(cls.cls).motion === 'reduced', `${seen} ${last}`);
    m.svc.set({ motion: 'off' });
    check('TI-motion-set-once', seen === 3 && last === 'off', `${seen} ${last}`);
  }
  e.svc.set({ fonts: { body: 'figtree', mono: 'system' } });
  const f = e.svc.pluginInfo(cls.cls).fonts;
  check('TI-user-fonts', f.body === FONT_STACKS.body.figtree && f.mono === FONT_STACKS.mono.system, JSON.stringify(f));
}

// ---- the synced tokens.css, Figtree ---------------------------------------------------------------------------
{
  const tokens = fs.readFileSync(path.join(__dirname, 'renderer', 'host', 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const m = /:root, \[data-theme="cyno"\] \{([^{}]*)\}/.exec(tokens);
  const decls = new Map<string, string>();
  for (const d of (m?.[1] ?? '').split(';')) { const i = d.indexOf(':'); if (i > 0) decls.set(d.slice(0, i).trim(), d.slice(i + 1).trim()); }
  const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, '0');
  const norm = (v: string): string => {
    const r = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v);
    if (r) return '#' + hex2(+r[1]) + hex2(+r[2]) + hex2(+r[3]) + (r[4] === undefined ? '' : hex2(+r[4] * 255));
    return v.toLowerCase();
  };
  const fontKey = (v: string | undefined) => (/^var\(--font-([a-z-]+)\)$/.exec(v ?? '')?.[1] ?? '') as string;
  const px = (v: string | undefined) => (/^(\d+)px$/.exec(v ?? '') ? Number(/^(\d+)px$/.exec(v ?? '')![1]) : NaN);
  const diffs: string[] = [];
  for (const k of ROLE_KEYS) if (norm(decls.get(k) ?? '') !== CYNO.roles[k]) diffs.push(`${k}: ${decls.get(k)} vs ${CYNO.roles[k]}`);
  if (decls.get('--k-glow') !== `${CYNO.glow}%`) diffs.push('--k-glow');
  for (const r of ['display', 'body', 'mono'] as const) if (fontKey(decls.get(`--f-${r}-theme`)) !== CYNO.fonts[r]) diffs.push(`--f-${r}-theme`);
  const rad = { base: px(decls.get('--radius')), sm: px(decls.get('--radius-sm')), md: px(decls.get('--radius-md')), lg: px(decls.get('--radius-lg')) };
  if (j(rad) !== j(CYNO.radius)) diffs.push('radius ' + j(rad));
  if (decls.get('--scheme') !== CYNO.scheme) diffs.push('--scheme');
  check('THM-cyno-matches-tokens', !!m && diffs.length === 0, diffs.join(' | '));
  const undeclared = ROLE_KEYS.filter(k => !decls.has(k));
  const extra = [...decls.keys()].filter(k => k.startsWith('--c-') && !k.startsWith('--c-backdrop') && !(ROLE_KEYS as readonly string[]).includes(k));
  check('THM-role-keys-declared', !!m && undeclared.length === 0 && extra.length === 0, `undeclared: ${undeclared.join(' ')} extra: ${extra.join(' ')}`);
  const figDir = path.join(__dirname, 'renderer', 'host', 'fonts', 'figtree');
  const figFiles = fs.existsSync(figDir) ? fs.readdirSync(figDir) : [];
  { // every url(...) of fonts.css names a file the build copied, and the build copied nothing else
    const fontsDir = path.join(__dirname, 'renderer', 'host', 'fonts');
    const urls = new Set([...fs.readFileSync(path.join(__dirname, 'renderer', 'host', 'fonts.css'), 'utf8').matchAll(/url\(([^)]*)\)/g)].map(u => u[1].trim()));
    const files = new Set(fs.readdirSync(fontsDir, { recursive: true, withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith('.woff2')).map(e => `fonts/${path.relative(fontsDir, path.join(e.parentPath, e.name)).split(path.sep).join('/')}`));
    const missing = [...urls].filter(u => !files.has(u)), unused = [...files].filter(f => !urls.has(f));
    check('FONT-urls-exist', urls.size > 0 && missing.length === 0 && unused.length === 0, `missing: ${missing.join(' ')} unused: ${unused.join(' ')}`);
  }
  check('FONT-figtree', figFiles.filter(f => f.endsWith('.woff2')).length === 8 && fs.existsSync(path.join(figDir, 'LICENSE')) && /SIL OPEN FONT LICENSE/i.test(fs.readFileSync(path.join(figDir, 'LICENSE'), 'utf8')), figFiles.join(' '));
}
function j(v: unknown): string { return JSON.stringify(v); }

task4().then(task6).then(() => {
  fs.rmSync(T4_ROOT, { recursive: true, force: true }); // after task6: its env() calls also use the root
  suite.end();
  process.exit();
}, (e: unknown) => {
  console.log(`FAIL task4 threw: ${(e as Error)?.stack ?? String(e)}`);
  process.exit(1);
});

// ---- TS-zoom: the host views' zoom tracker (textzoom.ts, no Electron) ---------------------------------------------------------------------
{
  const mk = () => {
    const ev = new Map<string, () => void>();
    const wc = { mode: '', f: 1, destroyed: false, setZoomMode(m: string) { wc.mode = m; }, setZoomFactor(f: number) { wc.f = f; }, getZoomFactor: () => wc.f,
      isDestroyed: () => wc.destroyed, on: (e: string, fn: () => void) => { ev.set(e, fn); }, once: (e: string, fn: () => void) => { ev.set(e, fn); } };
    return { wc, ev };
  };
  const z = new TextZoom();
  check('TS-zoom-default: 100, factor 1, isolated creation preferences', z.get() === 100 && z.factor() === 1 && JSON.stringify(z.webPreferences()) === '{"zoomMode":"isolated","zoomFactor":1}');
  const a = mk(), b = mk();
  z.track(a.wc as never);
  check('TS-zoom-track-applies-isolated-and-factor', a.wc.mode === 'isolated' && a.wc.f === 1);
  check('TS-zoom-set-returns-change', z.set(125) === true && z.set(125) === false && z.set(137 as never) === false && z.get() === 125);
  z.set(125);
  z.track(b.wc as never);
  check('TS-zoom-late-track-gets-current-factor', b.wc.f === 1.25 && a.wc.f === 1.25);
  z.set(150);
  check('TS-zoom-set-reaches-every-tracked-view', a.wc.f === 1.5 && b.wc.f === 1.5 && z.webPreferences().zoomFactor === 1.5);
  a.wc.f = 1; a.ev.get('did-navigate')?.();
  check('TS-zoom-did-navigate-reapplies', a.wc.f === 1.5);
  let heard = 0; const off = z.onChange(() => { heard++; });
  z.set(150); z.set(90); off(); z.set(100);
  check('TS-zoom-onChange-only-on-change-and-unsubscribes', heard === 1);
  b.wc.destroyed = true; b.ev.get('destroyed')?.();
  z.set(110);
  check('TS-zoom-destroyed-view-untracked', b.wc.f !== 1.1 && a.wc.f === 1.1);
  check('TS-zoom-cssWidth-divides: 1280 DIP at 150 is 853, mode narrow', (() => { const y = new TextZoom(); y.set(150); return Math.round(y.cssWidth(1280)) === 853; })());
  // Key routing: every host page and plugin main page swallow the zoom chords; a chord that maps to an action also steps the size through the stepper.
  const kz = new TextZoom();
  const press = (key: string, extra: Record<string, unknown> = {}) => { let prevented = false; const handled = kz.handleKey({ preventDefault: () => { prevented = true; } }, { type: 'keyDown', key, control: true, meta: false, ...extra } as never); return { handled, prevented }; };
  const steps: string[] = [];
  const lone = press('=');
  check('TS-keys-route-no-stepper: swallowed (the page never zooms) but nothing steps', lone.handled && lone.prevented && steps.length === 0);
  kz.setKeyStepper(a2 => { steps.push(a2); });
  const r1 = press('='), r2 = press('-'), r3 = press('0');
  check('TS-keys-route-steps: = up, - down, 0 reset, each swallowed', JSON.stringify(steps) === '["up","down","reset"]' && r1.prevented && r2.prevented && r3.prevented);
  steps.length = 0;
  const rep = press('=', { isAutoRepeat: true }), alt = press('=', { alt: true });
  check('TS-keys-route-repeat-and-alt: swallowed, never step', steps.length === 0 && rep.prevented && alt.prevented);
  const other = press('a'), plain = press('=', { control: false });
  check('TS-keys-route-other-keys-untouched: not handled, not prevented, no step', !other.handled && !other.prevented && !plain.handled && !plain.prevented && steps.length === 0);
  kz.setKeyStepper(() => { throw new Error('boom'); });
  check('TS-keys-route-stepper-throw-is-contained', press('=').prevented);
}
