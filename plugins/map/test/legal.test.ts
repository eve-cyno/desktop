// The Fenris Creations disclaimer (board-legal-footers-2026-11-10, frame L-MAP): footer.map-legal, the last child of div.map in the static markup, below .map-main (never over the canvas).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const TEXT = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
const here = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const html = here('static/main.html');
const css = here('static/main.css');
const board = readFileSync(new URL('../../../../docs/open_design_sync/board-legal-footers-2026-11-10.html', import.meta.url), 'utf8');

test('legal: main.html has one footer.map-legal with role contentinfo and the exact text', () => {
  const m = [...html.matchAll(/<footer\b[^>]*>([\s\S]*?)<\/footer>/g)];
  assert.equal(m.length, 1);
  assert.equal(m[0][0], `<footer class="map-legal" role="contentinfo">${TEXT}</footer>`);
  assert.equal(m[0][1], TEXT);
});

test('legal: the footer is the last child of div.map: right after the end of .map-main, then the closing div of .map', () => {
  const i = html.indexOf('<footer class="map-legal"');
  const tail = html.slice(i);
  assert.match(tail, /^<footer class="map-legal" role="contentinfo">[^<]*<\/footer>\n<\/div>\n<script type="module" src="pages\/main\.js"><\/script>/);
  // the two lines before it close .map-main (after the last aside) and nothing else
  assert.match(html.slice(0, i), /<\/aside>\n<\/div>\n$/);
  // it is not inside .map-main or the stage: the lines between the opening of .map-main and the footer balance their divs
  const mainAt = html.indexOf('<div class="map-main">');
  const between = html.slice(mainAt, i);
  const opens = (between.match(/<div\b/g) ?? []).length, closes = (between.match(/<\/div>/g) ?? []).length;
  assert.equal(opens, closes, '.map-main is closed before the footer');
  assert.ok(html.indexOf('<div class="map-bar">') < mainAt && mainAt < i);
});

test('legal: main.css holds the board .map-legal rule byte for byte, once, and .map-main still shrinks (flex:1 1 auto, min-height:0)', () => {
  const rules = board.split('\n').filter(l => l.startsWith('.map-legal{'));
  assert.equal(rules.length, 1);
  assert.equal(css.split(rules[0]).length - 1, 1);
  assert.ok(css.includes('.map-main{display:flex;flex:1 1 auto;min-height:0}'));
  const START = '/* ===== follow-up port F (board-legal-footers-2026-11-10.html, the .map-legal rule and the .map-main clip), byte for byte ===== */\n';
  assert.ok(board.split('\n').includes('.map-main{overflow:hidden}'));
  assert.ok(css.endsWith(START + rules[0] + '\n.map-main{overflow:hidden}\n/* ===== end follow-up port F ===== */\n'));
});
