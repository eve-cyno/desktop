// The shipped page is the design board's plugin part, byte for byte: the CSS block and the icon sprite are cut out of the snapshot and compared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const snap = read('design', 'plugin-miningledger-html-2026-12-19.html');

// The plugin CSS is the first <style>, from the plugin CSS comment to its </style>; the next <style> is board only.
const STYLE_FROM = '<style>\n/* ===== plugin CSS';
const STYLE_TO = '\n</style>\n<style>\n/* ===== board only';
// The CSS comes from the board of 2026-12-22: the 2026-12-19 plugin CSS plus the session table and product line rules. Sprite and hooks stay with the snapshot.
const yieldBoard = read('design', 'board-ml-yield-2026-12-22.html');
const YIELD_HOOKS = ['products', 'product-row', 'product-rest', 'product-raw', 'product-total', 'made-row'];
function pluginCss(from = yieldBoard): string {
  const a = from.indexOf(STYLE_FROM), b = from.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the snapshot has its plugin CSS block');
  // The shipped file drops the porting note from the first comment (the archive carries no internal notes, see archive-clean.test.ts).
  return from.slice(a + '<style>\n'.length, b).replace('plugin CSS (ported byte for byte):', 'plugin CSS:') + '\n';
}
function sprite(): string {
  const a = snap.indexOf('<svg class="ml-sprite"'), b = snap.indexOf('</svg>', a);
  assert.ok(a >= 0 && b > a, 'the snapshot has its sprite');
  return snap.slice(a, b + '</svg>'.length);
}
const BOARD_HOOKS = new Set((/^data-t hooks: (.*)$/m.exec(snap)?.[1] ?? '').trim().split(/\s+/).concat(YIELD_HOOKS));

// The legal footer (board-legal-footers-2026-11-10, L-ML) is a later board: its rule follows the snapshot CSS.
const legalBoard = readFileSync(join(root, '..', '..', 'docs', 'open_design_sync', 'board-legal-footers-2026-11-10.html'), 'utf8');
const legalRules = legalBoard.split('\n').filter((l) => l.startsWith('.ml-legal{'));
const LEGAL_CSS = '/* ===== legal footer ===== */\n' + legalRules.join('\n') + '\n';

test('the ML-YIELD board is the pinned one; it only adds CSS to the snapshot and names its new hooks', () => {
  assert.equal(createHash('sha256').update(yieldBoard).digest('hex'), '9242b5b4e8035f46432fc9a8c00cc16891ea302d51432dec1b2e42a0d4148fca');
  const next = pluginCss().split('\n');
  for (const line of pluginCss(snap).split('\n')) assert.ok(next.includes(line), line);
  for (const h of YIELD_HOOKS) assert.ok(yieldBoard.includes(`data-t="${h}"`), h);
});

test('static/style.css is the board plugin CSS, byte for byte, then the legal board rule', () => {
  assert.equal(legalRules.length, 1);
  assert.equal(read('static', 'style.css'), pluginCss() + LEGAL_CSS);
});

test('static/main.html carries the snapshot sprite byte for byte, links the CSS and the module, and has the #app root', () => {
  const html = read('static', 'main.html');
  assert.ok(html.includes(sprite()), 'sprite');
  assert.match(html, /<link rel="stylesheet" href="style\.css">/);
  assert.match(html, /<script type="module" src="main\.js"><\/script>/);
  assert.match(html, /<main id="app"><\/main>/);
});

test('the board lists the hooks the spec needs', () => {
  for (const h of ['ml', 'hero-active', 'hero-session', 'totals', 'price-line', 'price-note', 'price-basis', 'row', 'row-toggle', 'ore-block', 'ore-row', 'residue-row',
    'state-waiting', 'state-replay', 'state-noprice', 'btn-refresh-prices', 'btn-new-session', 'btn-export', 'name-it']) assert.ok(BOARD_HOOKS.has(h), h);
});

test('view.ts invents no data-t hook and no ml- class', () => {
  const view = read('src', 'view.ts');
  for (const m of view.matchAll(/'data-t', '([^']+)'/g)) assert.ok(BOARD_HOOKS.has(m[1]!), `hook ${m[1]} is not on the board`);
  assert.ok([...view.matchAll(/'data-t', '/g)].length > 10, 'the view sets hooks through one spelling');
  const css = pluginCss() + LEGAL_CSS;
  const stripped = view.replace(/--ml-[a-z0-9-]*/g, '').replace(/ml-i-/g, '');
  for (const m of stripped.matchAll(/\bml-[a-z][a-z0-9-]*/g)) assert.ok(css.includes(`.${m[0]}`), `class ${m[0]} is not in the plugin CSS`);
});

test('the snapshot is the pinned design file plus its one Source line', () => {
  const m = /^Source: .*version (\S+), file \S+ .*sha256 ([0-9a-f]{64});/m.exec(snap);
  assert.ok(m, 'the Source line carries the Artifact version and sha256');
  assert.equal(m[1], '1797681895-c424');
  const served = snap.replace(/^Source: .*\n/m, '');
  assert.equal(createHash('sha256').update(served).digest('hex'), m[2]);
});

test('narrow panes: the toolbar wraps, labels stay on one line, headers get their own column width', () => {
  const css = pluginCss();
  const narrow = css.slice(css.indexOf('@container (max-width:480px)'));
  assert.match(narrow, /\.ml-tools\{[^}]*flex-wrap:wrap/);
  assert.match(narrow, /\.ml-btn,\.ml-seg button\{white-space:nowrap\}/);
  assert.match(narrow, /repeat\(3,minmax\(76px,1fr\)\)/);
  assert.match(narrow, /\.ml-head>\*,\.ml-ore-head>\*\{[^}]*overflow-wrap:normal;word-break:keep-all;letter-spacing:0/);
  assert.match(narrow, /\.ml-head>\.ml-num,\.ml-ore-head>\.ml-num\{font:inherit;color:inherit\}/);
});
