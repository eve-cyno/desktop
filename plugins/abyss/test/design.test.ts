// The shipped overlay page is the design board's plugin part: the CSS block and the icon sprite are cut out of the snapshot and compared
// byte for byte; every class, data-t hook, data-state value and data attribute the overlay code uses is one the board lists, and the
// overlay frames of the board (H1 to H6) use nothing the code does not draw. The main page frames are not covered here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './nonode.js';
import { OverlayView } from '../src/pages/overlayview.js';
import { CHIP_ORDER } from '../src/logic/advice.js';
import type { HudModel, HudRow } from '../src/logic/view.js';
import { FAMILY_NOTES } from '../src/tables/families.js';
import { chipText, weatherLine, weatherRow } from '../src/tables/weather.js';
import { WEATHERS } from '../src/logic/settings.js';
import { asDoc, FDoc } from './fakedom.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test/ -> the plugin root
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

const BOARD = /^board-abyss-overlay-\d{4}-\d{2}-\d{2}\.html$/;
const boards = readdirSync(join(root, 'design')).filter((n) => BOARD.test(n));
const snap = boards.length === 1 ? read('design', boards[0]!) : '';
const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();

test('design/ holds exactly one board snapshot', () => assert.equal(boards.length, 1, boards.join(', ')));

test('the snapshot carries its source line (Artifact, version, path, sha256) and the rest hashes to that sha256', () => {
  const nl = snap.indexOf('\n'), line = snap.slice(0, nl);
  const m = /^<!-- source: claude-design-artifact design-system version \d+-[0-9a-f]+ project\/eve-cyno\/project\/plugin-abyss-overlay\.html sha256 ([0-9a-f]{64}) -->$/.exec(line);
  assert.ok(m, line);
  assert.equal(createHash('sha256').update(snap.slice(nl + 1)).digest('hex'), m[1]);
});

// The pin: the board's Artifact version and the sha256 of its served bytes (the hotkey records a chord by pressing it: .ab-chord, .ab-x and .ab-none, no typed field).
test('the snapshot is the pinned board version', () => {
  assert.match(snap.split('\n')[0]!, /version 1797679836-c8af project\/eve-cyno\/project\/plugin-abyss-overlay\.html sha256 9baef2915182cf7dededb7a0b2af3b1826b4a9d11bd7a1717fe3595a0e542b28 -->$/);
});

const STYLE_FROM = '<style>\n/* ===== plugin CSS (to be ported byte for byte):';
const STYLE_TO = '\n\n/* ===== board scaffolding only (bd-*): not ported ===== */';
function pluginCss(): string {
  const a = snap.indexOf(STYLE_FROM), b = snap.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the snapshot has its plugin CSS block');
  // The shipped file drops the porting note from the first comment (the release archive carries no internal note).
  return snap.slice(a + '<style>\n'.length, b).replace('plugin CSS (to be ported byte for byte):', 'plugin CSS:') + '\n';
}
function sprite(): string {
  const a = snap.indexOf('<svg class="ab-sprite"'), b = snap.indexOf('</svg>', a);
  assert.ok(a >= 0 && b > a, 'the snapshot has its sprite');
  return snap.slice(a, b + '</svg>'.length);
}
const listed = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(snap);
  assert.ok(m, `the snapshot lists ${label}`);
  return m[1]!.trim().split(/\s+/);
};
const CLASSES = (): Set<string> => new Set(listed('Classes used \\(ab-\\*\\)'));
const HOOKS = (): Set<string> => new Set(listed('data-t hooks'));
const STATES = (): Set<string> => new Set(listed('data-state values'));
/** The header line "Other data attributes: data-band data-density ...; data-band first last ...; ..." keeps the attribute names before the first ";". */
const OTHER_ATTRS = (): Set<string> => {
  const m = /^Other data attributes: ([^;]*)/m.exec(snap);
  assert.ok(m, 'the snapshot lists the other data attributes');
  return new Set(m[1]!.trim().split(/\s+/));
};

// The overlay frames: the sections whose caption starts with H1 to H6 (dark and light).
function overlayFrames(): string {
  const parts = snap.split('<section class="bd-board">').slice(1).filter((s) => /^<div class="bd-cap"><b>H[1-6] /.test(s));
  assert.equal(parts.length, 12, 'H1 to H6, dark and light');
  return parts.join('\n');
}
function ownAttrs(html: string, name: string): string[] { return [...html.matchAll(new RegExp(`\\b${name}="([^"]*)"`, 'g'))].map((m) => m[1]!); }
const classesOf = (html: string): string[] => ownAttrs(html, 'class').flatMap((c) => c.split(/\s+/)).filter((c) => c.startsWith('ab-'));
const dataAttrsOf = (html: string): string[] => [...html.matchAll(/\s(data-[a-z][a-z0-9-]*)=/g)].map((m) => m[1]!).filter((a) => !a.startsWith('data-bd-'));

test('static/style.css is the snapshot plugin CSS, byte for byte (the porting note of its first comment aside)', () => {
  const css = read('static', 'style.css');
  assert.equal(css, pluginCss());
  assert.ok(css.startsWith('/* ===== plugin CSS: reads only --ab-* ===== */\n'), 'the first comment without the porting note');
});

test('the board lists are its own markup: classes, data-t hooks, data-state values and data attributes', () => {
  const body = snap.slice(snap.indexOf('</head>'));
  assert.deepEqual(sorted(classesOf(body)), sorted(CLASSES()));
  assert.deepEqual(sorted(ownAttrs(body, 'data-t')), sorted(HOOKS()));
  assert.deepEqual(sorted(ownAttrs(body, 'data-state')), sorted(STATES()));
  const others = dataAttrsOf(body).filter((a) => a !== 'data-t' && a !== 'data-state');
  assert.deepEqual(sorted(others), sorted(OTHER_ATTRS()));
  const css = pluginCss().replace(/--ab-[a-z0-9-]*/g, '');
  for (const c of CLASSES()) assert.ok(css.includes(`.${c}`), `class ${c} has a rule in the plugin CSS`);
});

test('overlay.html carries the snapshot sprite byte for byte, links style.css and its module, runs no inline script and has the board root', () => {
  const html = read('static', 'overlay.html');
  assert.ok(html.includes(sprite()), 'sprite');
  assert.match(html, /<link rel="stylesheet" href="style\.css">/);
  assert.ok(html.includes('<script type="module" src="pages/overlay.js"></script>'));
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'one script');
  assert.equal(scripts[0]![1], '', 'no inline script');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no event-handler attribute');
  assert.match(html, /<div class="ab-ov" data-t="overlay" role="group" aria-label="Abyss overlay"><\/div>/);
  assert.ok(!html.includes('fc-notice') && !/Fenris/.test(html), 'the FC notice is the main page only (L9)');
  assert.ok(readdirSync(join(root, 'static')).includes('overlay.html') && readdirSync(join(root, 'static')).includes('style.css'));
});

// What ships and is not the board CSS: the overlay page and the overlay code, comments stripped.
function overlayCode(): Array<{ name: string; text: string }> {
  const files = ['src/pages/overlay.ts', 'src/pages/overlayview.ts', 'src/logic/bus.ts', 'src/logic/geometry.ts', 'src/logic/theme.ts'];
  return [{ name: 'static/overlay.html', text: read('static', 'overlay.html').replace(/<!--[\s\S]*?-->/g, ' ') },
    ...files.map((f) => ({ name: f, text: stripComments(read(...f.split('/'))) }))];
}
function valuesOf(text: string, attr: string): string[] {
  const q = '[\'"`]';
  return [
    ...text.matchAll(new RegExp(`\\bdata-${attr}\\s*=\\s*${q}([^'"\`]*)${q}`, 'g')),
    ...text.matchAll(new RegExp(`${q}data-${attr}${q}\\s*,\\s*${q}([^'"\`]*)${q}`, 'g')),
  ].map((m) => m[1]!).filter((v) => !v.includes('$'));
}

test('the overlay code uses only classes the board lists, and only icons the sprite defines', () => {
  const classes = CLASSES(), symbols = new Set([...sprite().matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]!));
  assert.ok(symbols.size > 5, 'the sprite has its symbols');
  for (const { name, text } of overlayCode()) {
    const t = text.replace(/--ab-[a-z0-9-]*/g, '').replace(/\bab-i-(?=\$\{)/g, ''); // the band icon is `#ab-i-${band key}`, checked below
    for (const m of t.matchAll(/\bab-i-[a-z0-9-]+/g)) assert.ok(symbols.has(m[0]), `${name}: icon ${m[0]} is not in the sprite`);
    for (const m of t.replace(/\bab-i-[a-z0-9-]+/g, '').matchAll(/\bab-[a-z][a-z0-9-]*/g)) assert.ok(classes.has(m[0]), `${name}: class ${m[0]} is not on the board`);
  }
});

test('every band has its icon in the sprite, and so has each fixed icon the view names', () => {
  const symbols = new Set([...sprite().matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]!));
  for (const k of ['first', 'next', 'last', 'unrated']) assert.ok(symbols.has(`ab-i-${k}`), k);
  for (const i of ['vortex', 'wx', 'warn']) assert.ok(symbols.has(`ab-i-${i}`), i);
});

test('the overlay code uses only data-t hooks, data-state values and data attributes the board lists (and data-scheme, which its theme line names)', () => {
  assert.ok(snap.includes('The plugin sets data-scheme on .ab-ov and .ab-pg.'), 'the board names data-scheme');
  const hooks = HOOKS(), states = STATES(), allowed = new Set([...OTHER_ATTRS(), 'data-t', 'data-state', 'data-scheme']);
  for (const { name, text } of overlayCode()) {
    for (const v of valuesOf(text, 't')) assert.ok(hooks.has(v), `${name}: data-t ${v} is not on the board`);
    for (const v of valuesOf(text, 'state')) assert.ok(states.has(v), `${name}: data-state ${v} is not on the board`);
    for (const m of text.matchAll(/\b(data-[a-z][a-z0-9-]*)/g)) assert.ok(allowed.has(m[1]!), `${name}: ${m[1]} is not on the board`);
    assert.ok(!/\.dataset\b/.test(text), `${name}: dataset is not used (the scan reads attribute names)`);
  }
});

// The rendered check: every class, hook, state and attribute the view writes for a model that shows everything is in the overlay frames
// of the board, and the overlay frames use nothing the view does not write.
function chipsAll(): HudRow['chips'] { return CHIP_ORDER.map((k) => ({ k, label: k.toUpperCase(), title: k })); }
function everything(): HudModel[] {
  const base = { tierChip: { text: 'T4 Raging, Firestorm', set: true }, weatherLine: 'w', partial: null, empty: null };
  const r = (typeId: number, band: 'first' | 'next' | 'last' | 'unrated', o: Partial<HudRow> = {}): HudRow => ({
    typeId, name: `N${String(typeId)}`, state: 'active', band: { key: band, word: band }, count: { shown: 1, max: 1, text: 'x1' }, chips: [], damage: 'd', weak: { text: 'w', type: null }, ramp: null, ...o,
  });
  const rows = [r(1, 'first', { chips: chipsAll(), ramp: 'r', count: { shown: 1, max: 2, text: 'x1 of 2' } }), r(2, 'next', { state: 'quiet' }), r(3, 'last'), r(4, 'unrated')];
  return [
    { ...base, state: 'room', room: { n: 1, mode: 'auto' }, partial: 'p', rows },
    { ...base, state: 'room', room: { n: 2, mode: 'manual' }, tierChip: { text: 'Tier and weather not set', set: false }, rows },
    { ...base, state: 'waiting', room: { n: 3, mode: 'manual' }, rows: [], empty: { title: 't', body: 'b' } },
    { ...base, state: 'norun', room: null, rows: [], empty: { title: 't', body: 'b' } },
    { ...base, state: 'nolog', room: null, rows: [], empty: { title: 't', body: 'b' } },
  ];
}

test('the view writes exactly the board overlay frames vocabulary (ab-sprite from overlay.html included)', () => {
  const doc = new FDoc(), el = doc.createElement('div');
  el.setAttribute('class', 'ab-ov'); el.setAttribute('data-t', 'overlay');
  const view = new OverlayView(asDoc(doc), el as never, () => true);
  const classes = new Set<string>(['ab-sprite']), hooks = new Set<string>(), states = new Set<string>(), attrs = new Set<string>();
  const seen = (e: ReturnType<FDoc['createElement']>): void => {
    for (const c of (e.getAttribute('class') ?? '').split(/\s+/)) if (c !== '') classes.add(c);
    for (const [n, set] of [['data-t', hooks], ['data-state', states]] as const) { const v = e.getAttribute(n); if (v !== null) set.add(v); }
    for (const n of ['data-band', 'data-density', 'data-k', 'data-mode', 'data-partial', 'data-set', 'data-type']) if (e.getAttribute(n) !== null) attrs.add(n);
  };
  for (const density of ['normal', 'compact'] as const) {
    view.setConfig({ density, scheme: 'dark', opacity: 100 });
    for (const m of everything()) { view.setModel(m); seen(el); for (const e of el.all()) seen(e); }
  }
  const frames = overlayFrames();
  assert.deepEqual(sorted(classes), sorted(classesOf(frames).concat('ab-sprite')), 'classes');
  assert.deepEqual(sorted(hooks), sorted(ownAttrs(frames, 'data-t')), 'data-t hooks');
  assert.deepEqual(sorted(states), sorted(ownAttrs(frames, 'data-state')), 'data-state values');
  assert.deepEqual(sorted(attrs), sorted(dataAttrsOf(frames).filter((a) => a !== 'data-t' && a !== 'data-state')), 'data attributes');
  for (const c of classes) assert.ok(CLASSES().has(c), c);
  for (const h of hooks) assert.ok(HOOKS().has(h), h);
  for (const s of states) assert.ok(STATES().has(s), s);
  // the values of the attributes the frames use
  const valuesIn = (a: string): string[] => sorted(ownAttrs(frames, a));
  assert.deepEqual(valuesIn('data-k'), sorted(CHIP_ORDER), 'every chip key is on the board');
  assert.deepEqual(valuesIn('data-band'), ['first', 'last', 'next', 'unrated']);
  assert.deepEqual(valuesIn('data-mode'), ['auto', 'manual']);
  assert.deepEqual(valuesIn('data-density'), ['compact', 'normal']);
  assert.deepEqual(valuesIn('data-state'), ['active', 'nolog', 'norun', 'quiet', 'room', 'waiting']);
});

// The words the code takes from its tables are the board's: decoded text of the board's overlay frames.
const decode = (s: string): string => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');

test('the D0 texts the owner enabled are the board strings: every weather line and row, and the four family notes', () => {
  const d0 = snap.slice(snap.indexOf('D0 Draft texts'));
  const esc = (t: string): string => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;').replace(/</g, '&lt;');
  const lower = d0.toLowerCase();
  for (const w of WEATHERS) for (const tier of [null, 0, 4]) {
    assert.ok(d0.includes(esc(weatherLine(w, tier))), weatherLine(w, tier));
  }
  for (const w of WEATHERS) for (const tier of [null, 4]) { // the board draws the table for tier 4 and for no tier
    // The board capitalises the cells of a table row; the sentence is the same.
    assert.ok(lower.includes(esc(weatherRow(w, tier)).toLowerCase()), weatherRow(w, tier));
  }
  for (const [f, t] of Object.entries(FAMILY_NOTES)) assert.ok(d0.includes(esc(t)), f);
});

test('weather lines, tier chips, empty-state copy and the partial strip are strings of the board', () => {
  const board = decode(snap);
  const wanted: string[] = [];
  for (const w of WEATHERS) for (const tier of [null, 0, 4]) wanted.push(weatherLine(w, tier));
  for (const tier of [null, 0, 3, 4, 6]) for (const w of [null, ...WEATHERS]) wanted.push(chipText(tier, w).text);
  wanted.push('No game log found', 'No Abyssal run yet', 'Waiting for the first volley', 'Some log lines were dropped. Counts may be low.');
  const missing = wanted.filter((s) => !board.includes(s));
  // The board draws the tier-and-weather chips it needs for its frames (H1, H3, H5); the rest of the combinations are built by one rule.
  const chipsOnly = missing.filter((s) => /^(T\d |Tier not set|Tier and)/.test(s));
  assert.deepEqual(missing.filter((s) => !chipsOnly.includes(s)), [], 'every wording that is not a chip combination is on the board');
  for (const s of ['T4 Raging, Firestorm', 'Tier and weather not set', 'T3 Fierce, weather not set', 'Tier not set, Exotic']) assert.ok(board.includes(s), s);
});

test('no board-only markup ships: no bd-* class and no data-bd-* attribute in static/ or the built folder', () => {
  const id = JSON.parse(read('plugin.json')).id as string;
  const dist = join(root, 'dist', id);
  assert.ok(existsSync(dist), 'dist/<id> is missing: run scripts/build.mjs before this test');
  for (const f of [...walk(join(root, 'static')), ...walk(dist)]) {
    const text = readFileSync(f, 'utf8');
    assert.ok(!/(?<![\w-])bd-[a-z]/.test(text), `${relative(root, f)}: a bd-* class`);
    assert.ok(!text.includes('data-bd-'), `${relative(root, f)}: a data-bd-* attribute`);
  }
});
