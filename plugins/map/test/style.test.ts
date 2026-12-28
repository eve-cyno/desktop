import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CANVAS_TOKENS, readStyle, secKey, secToken } from '../src/render/style.js';

test('readStyle reads every listed token and fails on a missing one', () => {
  const seen: string[] = [];
  const st = readStyle(n => { seen.push(n); return n === '--map-font-body' ? ' Space Grotesk, sans-serif ' : ` #${n.length} `; });
  assert.deepEqual(CANVAS_TOKENS.filter(t => !seen.includes(t)), [], 'every token was read');
  assert.equal(Object.keys(st.colors).length, CANVAS_TOKENS.length); assert.equal(st.colors['--map-gate'], `#${'--map-gate'.length}`, 'values are trimmed');
  assert.equal(st.font, 'Space Grotesk, sans-serif');
  assert.deepEqual([st.nodeR, st.ringW, st.gateW, st.labelSize, st.labelMin], [3, 2, 1, 11, 60]);
  for (const missing of [...CANVAS_TOKENS, '--map-font-body']) {
    assert.throws(() => readStyle(n => (n === missing ? '  ' : '#fff')), (e: Error) => e.message === `style token ${missing}`, missing);
  }
});

test('the display-security rule: NN = max(0, round(display security x 10)), two digits', () => {
  assert.equal(secKey(1.0), '10'); assert.equal(secKey(0.9459), '09'); assert.equal(secKey(0.5), '05'); assert.equal(secKey(0.45), '05');
  assert.equal(secKey(0.04), '01', 'a security in (0, 0.05) shows as 0.1'); assert.equal(secKey(0.0), '00'); assert.equal(secKey(-0), '00');
  assert.equal(secKey(-0.3), '00', 'negative clamps to 00'); assert.equal(secKey(-1), '00');
  assert.equal(secToken(0.9), '--map-sec-09'); assert.ok(CANVAS_TOKENS.includes(secToken(-0.7)));
});

import { dotRadius, DOT_R_MIN } from '../src/render/style.js';
test('dotRadius: small at a tight star spacing, grows with the spacing, never past node-r', () => {
  assert.ok(dotRadius(2.84, 3) < 1.5, 'New Eden at fit on 900 x 600 (2.84 px between neighbours)');
  assert.equal(dotRadius(0, 3), DOT_R_MIN); assert.equal(dotRadius(Number.NaN, 3), DOT_R_MIN); assert.equal(dotRadius(-5, 3), DOT_R_MIN);
  assert.equal(dotRadius(60, 3), 3); assert.equal(dotRadius(1e9, 3), 3);
  let last = 0;
  for (let m = 0; m <= 30; m += 0.5) { const r = dotRadius(m, 3); assert.ok(r >= last && r >= DOT_R_MIN && r <= 3); last = r; }
  assert.ok(dotRadius(2.84, 3) < dotRadius(4.4, 3), 'a larger window (more pixels between neighbours) gets larger dots');
});

import { GATE_MIN_RATIO, RING_MIN_RATIO, liftContrast, ratioOf } from '../src/render/contrast.js';
const THEMES: [string, string, string, string, string, string][] = [   // name, ground, ink, ring token, gate token, scheme (the token pairs are static/main.css)
  ['cyno', '#030507', '#e8eef7', '#ff8a1f', '#34445f', 'dark'], ['latte', '#dce0e8', '#4c4f69', '#e5640c', '#aab3c6', 'light'],
  ['frappe', '#232634', '#c6d0f5', '#ff8a1f', '#34445f', 'dark'], ['macchiato', '#181926', '#cad3f5', '#ff8a1f', '#34445f', 'dark'], ['mocha', '#11111b', '#cdd6f4', '#ff8a1f', '#34445f', 'dark'],
];
test('readStyle lifts the ring to 3:1 and the gate lines to 2:1 against the ground, and never past 3:1 for the gate', () => {
  for (const [name, ground, ink, ring, gate] of THEMES) {
    const st = readStyle(n => ({ '--map-ground': ground, '--map-label': ink, '--map-ring': ring, '--map-gate': gate }[n] ?? (n.startsWith('--map-font') ? 'sans' : '#123456')));
    assert.ok(ratioOf(st.colors['--map-ring'], ground)! >= RING_MIN_RATIO, `${name} ring`);
    const g = ratioOf(st.colors['--map-gate'], ground)!;
    assert.ok(g >= GATE_MIN_RATIO && g <= 3, `${name} gate ${g}`);
    if (ratioOf(gate, ground)! < GATE_MIN_RATIO) assert.ok(g < GATE_MIN_RATIO + 0.1, `${name} gate lifted to the gate target, not the ring's: ${g}`);
    if (ratioOf(ring, ground)! >= RING_MIN_RATIO) assert.equal(st.colors['--map-ring'], ring, `${name} ring unchanged where already 3:1`);
    if (ratioOf(gate, ground)! >= GATE_MIN_RATIO) assert.equal(st.colors['--map-gate'], gate, `${name} gate unchanged where already 2:1`);
  }
});
test('liftContrast: deterministic, minimal, and leaves unparsable or hopeless input alone', () => {
  assert.equal(liftContrast('#e5640c', '#dce0e8', '#4c4f69', 3), liftContrast('#e5640c', '#dce0e8', '#4c4f69', 3));
  assert.equal(liftContrast('#ff8a1f', '#030507', '#e8eef7', 3), '#ff8a1f');
  assert.equal(liftContrast('tok(x)', '#000000', '#ffffff', 3), 'tok(x)');
  assert.equal(liftContrast('#fff', '#fff', '#fff', 2), '#fff', 'ink equal to the ground cannot help');
  const lifted = liftContrast('#aab3c6', '#dce0e8', '#4c4f69', 2);
  assert.ok(ratioOf(lifted, '#dce0e8')! >= 2 && ratioOf(lifted, '#dce0e8')! < 2.05, 'the smallest lift, not the full ink');
});

test('the count badge keeps the ring colour (lifted with it) when the board gives them one colour', () => {
  const st = readStyle(n => ({ '--map-ground': '#dce0e8', '--map-label': '#4c4f69', '--map-ring': '#e5640c', '--map-badge': '#e5640c', '--map-gate': '#aab3c6' }[n] ?? (n.startsWith('--map-font') ? 'sans' : '#123456')));
  assert.equal(st.colors['--map-ring'], '#cb601c'); assert.equal(st.colors['--map-badge'], '#cb601c');
  const other = readStyle(n => ({ '--map-ground': '#dce0e8', '--map-label': '#4c4f69', '--map-ring': '#e5640c', '--map-badge': '#112233', '--map-gate': '#aab3c6' }[n] ?? (n.startsWith('--map-font') ? 'sans' : '#123456')));
  assert.equal(other.colors['--map-badge'], '#112233', 'a badge that is not the ring colour is left alone');
});

test('a switch that is on and forced by the rules looks on, not dimmed', () => {
  assert.match(readFileSync(new URL('../../static/main.css', import.meta.url), 'utf8'), /\.map-tgl\[aria-checked="true"\]\[aria-disabled="true"\]\{opacity:1\}/);
  assert.match(readFileSync(new URL('../../static/main.css', import.meta.url), 'utf8'), /\.map-tgl \.map-sw\{height:16px;border-radius:8px;background:var\(--map-line\)\}/);
});
