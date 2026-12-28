// `.as` is height:100% (board base), so the page must give html, body and #app a height or the grid grows to its scroll height in the real host.
// The rule lives in static/main.html (not in the ported board CSS, which design-css.test.ts keeps byte-equal to the boards).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(root, 'static', 'main.html'), 'utf8');
const harness = readFileSync(join(root, 'scripts', 'harness.mjs'), 'utf8');

test('main.html gives html, body and #app the full height and body no margin', () => {
  const style = /<style>([^<]*)<\/style>/.exec(html);
  assert.ok(style, 'main.html has an inline page style');
  const css = style[1]!.replace(/\s+/g, '');
  assert.match(css, /html,body,#app\{[^}]*height:100%/);
  assert.match(css, /body\{[^}]*margin:0/);
});

test('the harness no longer carries its own copy of the page height rule', () => {
  assert.equal(harness.includes('html,body,#app{height:100%}'), false);
});
