// The shipped pages are the design board's plugin part: the CSS block and the icon sprite are cut out of the snapshot and compared byte
// for byte, and every class, data-t hook, row data-state value and data attribute the plugin uses is one the board lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './nonode.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test/ -> the plugin root
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

// The snapshot of the accepted board. A later change replaces it (the old snapshot leaves in the same commit), so the test reads the one there is.
const BOARD = /^board-mining-overlay-\d{4}-\d{2}-\d{2}\.html$/;
const boards = readdirSync(join(root, 'design')).filter((n) => BOARD.test(n));
const snap = boards.length === 1 ? read('design', boards[0]!) : '';

test('design/ holds exactly one board snapshot', () => assert.equal(boards.length, 1, boards.join(', ')));

test('the snapshot carries its source line (Artifact, version, path, sha256) and the rest hashes to that sha256', () => {
  const nl = snap.indexOf('\n'), line = snap.slice(0, nl);
  const m = /^<!-- source: claude-design-artifact design-system version \d+-[0-9a-f]+ project\/eve-cyno\/project\/plugin-mining-overlay\.html sha256 ([0-9a-f]{64}) -->$/.exec(line);
  assert.ok(m, line);
  assert.equal(createHash('sha256').update(snap.slice(nl + 1)).digest('hex'), m[1]);
});

// The pin: the board's Artifact version and the sha256 of its served bytes (the Hotkeys frames record a chord by pressing it and draw its capture and duplicate refusal).
test('the snapshot is the pinned board version', () => {
  assert.match(snap.split('\n')[0]!, /version 1797678874-7c1f project\/eve-cyno\/project\/plugin-mining-overlay\.html sha256 bd997f9b041e9743637eb344e061b85af6c0bb6bac73a65569dd4293ae3f0291 -->$/);
});

// The plugin CSS is the first part of the one <style>, from the plugin CSS comment to the board scaffolding comment.
const STYLE_FROM = '<style>\n/* ===== plugin CSS (ported byte for byte):';
const STYLE_TO = '\n\n/* ===== board scaffolding only (bd-*): not ported ===== */';
function pluginCss(): string {
  const a = snap.indexOf(STYLE_FROM), b = snap.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the snapshot has its plugin CSS block');
  // The shipped file drops the porting note from the first comment (the release archive carries no internal note; the ledger does the same).
  const head = snap.slice(a + '<style>\n'.length, b).replace('plugin CSS (ported byte for byte):', 'plugin CSS:');
  return head;
}
function sprite(): string {
  const a = snap.indexOf('<svg class="mo-sprite"'), b = snap.indexOf('</svg>', a);
  assert.ok(a >= 0 && b > a, 'the snapshot has its sprite');
  return snap.slice(a, b + '</svg>'.length);
}
const listed = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(snap);
  assert.ok(m, `the snapshot lists ${label}`);
  return m[1]!.trim().split(/\s+/);
};
const CLASSES = (): Set<string> => new Set([...listed('Classes used \\(mo-\\*\\)')]);
const HOOKS = (): Set<string> => new Set([...listed('data-t hooks')]);
const ROW_STATES = (): Set<string> => new Set(listed('data-state values \\(rows\\)'));
const CAPTURE_STATES = (): Set<string> => new Set(listed('data-state values \\(chord capture\\)'));
const OTHER_ATTRS = (): Set<string> => new Set(listed('Other data attributes'));
const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();

test('static/style.css is the snapshot plugin CSS, byte for byte (the porting note of its first comment aside)', () => {
  const css = read('static', 'style.css');
  assert.equal(css, pluginCss());
  assert.ok(css.startsWith('/* ===== plugin CSS: reads only --mo-* ===== */\n'), 'the first comment without the porting note');
});

test('the board lists are its own markup: classes, data-t hooks, row states and other data attributes', () => {
  const body = snap.slice(snap.indexOf('</head>'));
  const cls = [...body.matchAll(/\bclass="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)).filter((c) => c.startsWith('mo-'));
  assert.deepEqual(sorted(cls), sorted(CLASSES()));
  assert.deepEqual(sorted([...body.matchAll(/\bdata-t="([^"]*)"/g)].map((m) => m[1]!)), sorted(HOOKS()));
  assert.deepEqual(sorted([...body.matchAll(/\bdata-state="([^"]*)"/g)].map((m) => m[1]!)), sorted([...ROW_STATES(), ...CAPTURE_STATES()]), 'the row states and the capture chip');
  assert.ok(CAPTURE_STATES().size > 0 && body.includes('data-state="recording"'), 'the board draws the capture chip');
  assert.deepEqual(sorted([...body.matchAll(/<div class="mo-row"[^>]*\bdata-state="([^"]*)"/g)].map((m) => m[1]!)), sorted(ROW_STATES()), 'every listed state is a row state');
  const others = [...body.matchAll(/\b(data-[a-z][a-z0-9-]*)/g)].map((m) => m[1]!).filter((a) => a !== 'data-t' && a !== 'data-state' && !a.startsWith('data-bd-'));
  assert.deepEqual(sorted(others), sorted(OTHER_ATTRS()));
  const css = pluginCss().replace(/--mo-[a-z0-9-]*/g, '');
  for (const c of CLASSES()) assert.ok(css.includes(`.${c}`), `class ${c} has a rule in the plugin CSS`);
});

const PAGES: Array<[string, string, RegExp]> = [
  ['main.html', 'pages/main.js', /<div class="mo-pg" data-t="page" role="region" aria-label="Mining Overlay settings"><\/div>/],
  ['overlay.html', 'pages/overlay.js', /<div class="mo-ov" data-t="overlay" role="group" aria-label="Mining overlay"><\/div>/],
];

test('main.html and overlay.html carry the snapshot sprite byte for byte, link style.css and their module, run no inline script and have the board root', () => {
  for (const [page, module, rootEl] of PAGES) {
    const html = read('static', page);
    assert.ok(html.includes(sprite()), `${page}: sprite`);
    assert.match(html, /<link rel="stylesheet" href="style\.css">/, page);
    assert.ok(html.includes(`<script type="module" src="${module}"></script>`), `${page}: ${module}`);
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1, `${page}: one script`);
    assert.equal(scripts[0]![1], '', `${page}: no inline script`);
    assert.ok(!/\son[a-z]+\s*=/i.test(html), `${page}: no event-handler attribute`);
    assert.match(html, rootEl, page);
  }
  assert.deepEqual(readdirSync(join(root, 'static')).sort(), ['main.html', 'overlay.html', 'style.css'], 'static/ holds the two pages and the CSS');
});

// What ships and is not the board CSS: the two pages and every source file (the vendored package aside), comments stripped.
const vendorDir = join(root, 'src', 'vendor') + sep;
function shipped(): Array<{ name: string; text: string }> {
  const pages = readdirSync(join(root, 'static')).filter((n) => n.endsWith('.html')).map((n) => ({ name: `static/${n}`, text: read('static', n).replace(/<!--[\s\S]*?-->/g, ' ') }));
  const src = walk(join(root, 'src')).filter((f) => f.endsWith('.ts') && !f.startsWith(vendorDir))
    .map((f) => ({ name: relative(root, f), text: stripComments(readFileSync(f, 'utf8')) }));
  assert.ok(src.some((s) => s.name.endsWith('host.ts')), 'the scan sees src/');
  return [...pages, ...src];
}
// A literal value of a data attribute: markup and selectors (data-x="v"), setAttribute('data-x', 'v') and el.dataset.x = 'v'.
// A template value (`${...}`) is not checked here; the page tests check what such a value can be.
function valuesOf(text: string, attr: string, prop: string): string[] {
  const q = '[\'"`]';
  return [
    ...text.matchAll(new RegExp(`\\bdata-${attr}\\s*=\\s*${q}([^'"\`]*)${q}`, 'g')),
    ...text.matchAll(new RegExp(`${q}data-${attr}${q}\\s*,\\s*${q}([^'"\`]*)${q}`, 'g')),
    ...text.matchAll(new RegExp(`\\.dataset\\.${prop}\\s*=\\s*${q}([^'"\`]*)${q}`, 'g')),
  ].map((m) => m[1]!).filter((v) => !v.includes('$'));
}

test('the value scan sees every spelling', () => {
  assert.deepEqual(valuesOf(`<div data-t="row">`, 't', 't'), ['row']);
  assert.deepEqual(valuesOf(`q('[data-t="hold-text"]'); el.setAttribute('data-t', 'rate'); el.dataset.t = 'cycle';`, 't', 't'), ['hold-text', 'rate', 'cycle']);
  assert.deepEqual(valuesOf(`el.dataset.state = 'stalled'; el.setAttribute("data-state", "full"); x = \`data-state="\${s}"\``, 'state', 'state'), ['full', 'stalled']);
  assert.deepEqual(valuesOf(`data-tolerance="3"`, 't', 't'), []);
});

test('the shipped pages and src/** use only classes the board lists, and only icons the sprite defines', () => {
  const classes = CLASSES(), symbols = new Set([...sprite().matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]!));
  assert.ok(symbols.size > 5, 'the sprite has its symbols');
  for (const { name, text } of shipped()) {
    const t = text.replace(/--mo-[a-z0-9-]*/g, ''); // CSS variables are not classes
    for (const m of t.matchAll(/\bmo-i-[a-z0-9-]+/g)) assert.ok(symbols.has(m[0]), `${name}: icon ${m[0]} is not in the sprite`);
    for (const m of t.replace(/\bmo-i-[a-z0-9-]+/g, '').matchAll(/\bmo-[a-z][a-z0-9-]*/g)) assert.ok(classes.has(m[0]), `${name}: class ${m[0]} is not on the board`);
  }
});

test('the shipped pages and src/** use only data-t hooks and row data-state values the board lists', () => {
  const hooks = HOOKS(), states = ROW_STATES();
  for (const { name, text } of shipped()) {
    for (const v of valuesOf(text, 't', 't')) assert.ok(hooks.has(v), `${name}: data-t ${v} is not on the board`);
    for (const v of valuesOf(text, 'state', 'state')) assert.ok(states.has(v) || CAPTURE_STATES().has(v), `${name}: data-state ${v} is not on the board`);
  }
});

test('the shipped pages and src/** set only the data attributes the board lists (and data-scheme, which its theme line names)', () => {
  assert.ok(snap.includes('The plugin sets data-scheme on .mo-ov and .mo-pg.'), 'the board names data-scheme');
  const allowed = new Set([...OTHER_ATTRS(), 'data-t', 'data-state', 'data-scheme']);
  for (const { name, text } of shipped()) {
    for (const m of text.matchAll(/\b(data-[a-z][a-z0-9-]*)/g)) assert.ok(allowed.has(m[1]!), `${name}: ${m[1]} is not on the board`);
    for (const m of text.matchAll(/\.dataset\.([A-Za-z][A-Za-z0-9]*)/g)) {
      const attr = `data-${m[1]!.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
      assert.ok(allowed.has(attr), `${name}: dataset.${m[1]} (${attr}) is not on the board`);
    }
  }
});

test('nothing board-only ships: no bd-* class and no data-bd-* attribute in static/ or the built folder', () => {
  const id = JSON.parse(read('plugin.json')).id as string;
  const dist = join(root, 'dist', id);
  assert.ok(existsSync(dist), 'dist/<id> is missing: run scripts/build.mjs before this test');
  for (const f of [...walk(join(root, 'static')), ...walk(dist)]) {
    const text = readFileSync(f, 'utf8');
    assert.ok(!/\bbd-[a-z]/.test(text), `${relative(root, f)}: a bd-* class`);
    assert.ok(!text.includes('data-bd-'), `${relative(root, f)}: a data-bd-* attribute`);
  }
});
