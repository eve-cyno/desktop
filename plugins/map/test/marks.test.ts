// Marks around a system: one per reported enemy, on a circle of their own, a symbol when the ship is known. The numbers and the symbols come from the board plugins/map/design/board-dots-2026-11-01b.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SHIP_CLASSES } from '../src/contract/types.js';
import type { ShipClass } from '../src/contract/types.js';
import { fit, toScreen } from '../src/render/camera.js';
import type { Camera } from '../src/render/camera.js';
import { drawOverlay, nodeRadius } from '../src/render/draw.js';
import type { Overlay } from '../src/render/draw.js';
import { DOT_MIN_SPACING, dotsVisible } from '../src/render/lod.js';
import { DOT_GAP, DOT_MAX, DOT_PITCH, DOT_R, LABEL_GAP_DEG, SYMBOL_LINES, SYM_GAP, SYM_MAX, SYM_PAD, SYM_W, RING_ALPHA, RING_R0, RING_R1, marksOf, ringAt, placeMarks, symbolSize, traceSymbol } from '../src/render/marks.js';
import type { Mark } from '../src/render/marks.js';
import { readStyle } from '../src/render/style.js';
import { regionScene } from '../src/render/views.js';
import type { Scene } from '../src/render/views.js';
import { bundled } from './bundled.js';
import { recorder, type Call } from './recorder.js';

const u = bundled();
const style = readStyle(n => (n.startsWith('--map-font') ? 'sans' : `tok(${n})`));
const board = readFileSync(new URL('../../design/board-dots-2026-11-01b.html', import.meta.url), 'utf8');

const scene: Scene = regionScene(u, [...u.regions.values()].find(r => r.name === 'The Forge')!.id);
const node = [...scene.nodes][0];
const rr = nodeRadius(scene, style) + 4;
const PLAIN = 50, NAMED = 60;   // css px between neighbours: without names, with them
/** A camera that centres `node` with `spacing` css px between median neighbours. */
function cam(spacing: number): Camera {
  const scale = spacing / scene.medianNN, w = 800, h = 600;
  return { ...fit(scene.bounds, w, h, 1), scale, tx: w / 2 - u.x2[node] * scale, ty: h / 2 + u.y2[node] * scale };
}
const ov = (o: Partial<Overlay> = {}): Overlay => ({ badges: new Map([[node, 12]]), dots: new Map([[node, 12]]), routes: [], userRoute: null, hover: -1, ...o });
const known = (o: Partial<Record<ShipClass, number>>): Map<ShipClass, number> => new Map(Object.entries(o)) as Map<ShipClass, number>;
const dotArcs = (calls: Call[]): Call[] => calls.filter(c => c.op === 'arc' && c.args[2] === DOT_R);
const ringArcs = (calls: Call[]): Call[] => calls.filter(c => c.op === 'arc' && c.args[2] === rr);
const draw = (o: Overlay, spacing = PLAIN): { calls: Call[]; rings: number } => { const r = recorder(); const rings = drawOverlay(r.ctx, u, scene, cam(spacing), style, o); return { calls: r.calls, rings }; };
const close = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-6, `${a} ${b}`);
const dots = (n: number): Mark[] => marksOf(n);

test('the numbers equal the board line', () => {
  const m = /^canvas numbers: (.*)$/m.exec(board);
  assert.ok(m);
  assert.equal(m[1], `dot-r=${DOT_R} dot-pitch=${DOT_PITCH} dot-max=${DOT_MAX} dot-gap=${DOT_GAP} dot-min-spacing=${DOT_MIN_SPACING} sym-pad=${SYM_PAD} sym-max=${SYM_MAX} sym-gap=${SYM_GAP} sym-w=${SYM_W} label-gap=${LABEL_GAP_DEG}`);
});
test('the thirteen symbols equal the board, line for line and in its order', () => {
  const lines = [...board.matchAll(/^symbol (\w+): (.*)$/gm)].map(m => [m[1], m[2]]);
  assert.deepEqual(lines, SHIP_CLASSES.map(c => [c, SYMBOL_LINES[c]]));
});
test('a symbol is traced as it stands: its points, its closed paths', () => {
  const trace = (c: ShipClass): Call[] => { const r = recorder(); traceSymbol(r.ctx, c, 100, 200); return r.calls; };
  const count = (calls: Call[], op: string): number => calls.filter(k => k.op === op).length;
  assert.deepEqual(trace('carrier').map(c => [c.op, ...c.args]), [['moveTo', 100, 193.4], ['lineTo', 105.7, 200], ['lineTo', 100, 206.6], ['lineTo', 94.3, 200], ['closePath']]);
  assert.equal(count(trace('corvette'), 'closePath'), 0);
  assert.deepEqual([count(trace('battlecruiser'), 'moveTo'), count(trace('battlecruiser'), 'closePath')], [2, 1]);
  assert.deepEqual([count(trace('freighter'), 'moveTo'), count(trace('freighter'), 'closePath')], [2, 2]);
});

test('marksOf: known ships are symbols, the rest of the count are dots', () => {
  assert.deepEqual(marksOf(3, known({ cruiser: 2 })), ['cruiser', 'cruiser', null]);
  assert.deepEqual(marksOf(2), [null, null]);
  assert.deepEqual(marksOf(1, known({ capsule: 1 } as never)), [null]);
});
test('marksOf: the heaviest ships come first, whatever the map holds', () => {
  assert.deepEqual(marksOf(5, known({ frigate: 1, cruiser: 1, dreadnought: 1, mining: 1 })), ['dreadnought', 'cruiser', 'frigate', 'mining', null]);
});
test('marksOf: at most 8 symbols and 24 marks, a ninth known ship is a dot', () => {
  const m = marksOf(24, known({ cruiser: 24 }));
  assert.equal(m.length, DOT_MAX); assert.equal(m.filter(x => x === 'cruiser').length, SYM_MAX); assert.equal(m.filter(x => x === null).length, 16);
  assert.deepEqual(marksOf(9, known({ cruiser: 9 })), [...Array(8).fill('cruiser'), null]);
  const big = marksOf(40, known({ dreadnought: 2 }));
  assert.equal(big.length, DOT_MAX); assert.deepEqual(big.slice(0, 3), ['dreadnought', 'dreadnought', null]);
});
test('marksOf: a list above the count is cut to it', () => assert.deepEqual(marksOf(1, known({ battleship: 5 })), ['battleship']));

test('placeMarks: dots start at 12 o\'clock and go clockwise at even steps', () => {
  const q = placeMarks(rr, dots(4), false);
  close(q.at[0].x, 0); close(q.at[0].y, -q.r); close(q.at[1].x, q.r); close(q.at[1].y, 0); close(q.at[2].x, 0); close(q.at[2].y, q.r);
});
test('placeMarks: the circle clears the ring and grows to keep the pitch', () => {
  assert.equal(placeMarks(rr, dots(1), false).r, rr + DOT_GAP);
  const full = placeMarks(rr, dots(24), false);
  assert.equal(full.at.length, 24);
  assert.ok(2 * Math.PI * full.r / 24 >= DOT_PITCH - 1e-9);
});
test('placeMarks: a symbol clears the ring by half the largest symbol', () => {
  assert.equal(placeMarks(rr, ['cruiser'], false).r, rr + SYM_GAP + 8 / 2);
  close(placeMarks(rr, ['shuttle', 'cruiser'], false).r, rr + SYM_GAP + 12.6 / 2);
});
test('placeMarks: no two neighbours touch', () => {
  const marks = marksOf(24, known({ dreadnought: 2, carrier: 2, battleship: 2, cruiser: 2 }));
  for (const named of [false, true]) {
    const { at } = placeMarks(rr, marks, named);
    for (let k = 0; k < at.length; k++) {
      const a = at[k], b = at[(k + 1) % at.length];
      const size = (m: Mark): number => (m === null ? DOT_R * 2 : symbolSize(m));
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= (size(a.mark) + size(b.mark)) / 2 - 1e-9, `${k}: ${String(a.mark)} ${String(b.mark)}`);
    }
  }
});
test('placeMarks: with names shown the circle leaves 3 o\'clock free, the marks still go round', () => {
  for (const marks of [dots(1), dots(4), dots(24), marksOf(12, known({ battleship: 1, cruiser: 3 })), marksOf(24, known({ cruiser: 24 }))]) {
    const { at, r } = placeMarks(rr, marks, true);
    close(at[0].y, -r);
    for (const m of at) assert.ok(Math.abs(Math.atan2(m.y, m.x)) * 180 / Math.PI >= LABEL_GAP_DEG / 2 - 1e-9, `${m.x} ${m.y}`);
  }
  assert.ok(placeMarks(rr, dots(24), true).at.at(-1)!.x < 0, 'the last mark ends up left of the node');
});

test('12 enemies draw 12 dots, in the ring colour, in one path', () => {
  const { calls } = draw(ov());
  const arcs = dotArcs(calls);
  assert.equal(arcs.length, 12);
  const firstDot = calls.indexOf(arcs[0]), fill = calls.slice(firstDot).find(c => c.op === 'fill')!;
  assert.equal(fill.fill, 'tok(--map-ring)');
  assert.equal(calls.slice(firstDot, calls.indexOf(fill)).filter(c => c.op === 'beginPath').length, 0);
});
test('40 enemies draw 24 dots and the badge still says 40', () => {
  const { calls } = draw(ov({ badges: new Map([[node, 40]]), dots: new Map([[node, 40]]) }));
  assert.equal(dotArcs(calls).length, DOT_MAX);
  assert.ok(calls.some(c => c.op === 'fillText' && c.args[0] === '40'));
});
test('3 enemies with 2 known cruisers draw 2 symbols and 1 dot, outlined in the label colour in one path', () => {
  const { calls } = draw(ov({ badges: new Map([[node, 3]]), dots: new Map([[node, 3]]), classes: new Map([[node, known({ cruiser: 2 })]]) }));
  assert.equal(dotArcs(calls).length, 1);
  const lines = calls.filter(c => c.op === 'closePath');
  assert.equal(lines.length, 2);
  const first = calls.indexOf(lines[0]), stroke = calls.slice(first).find(c => c.op === 'stroke')!;
  assert.equal(stroke.stroke, 'tok(--map-label)'); assert.equal(stroke.lineWidth, SYM_W);
  assert.equal(calls.slice(first, calls.indexOf(stroke)).filter(c => c.op === 'beginPath').length, 0);
  assert.ok(calls.indexOf(stroke) < calls.findIndex(c => c.op === 'roundRect'), 'symbols go under the badge');
});
test('with no known ship no symbol is traced', () => {
  assert.equal(draw(ov()).calls.filter(c => c.op === 'closePath').length, 0);
});
test('a system with classes keeps them to itself', () => {
  const other = [...scene.nodes][1];
  const { calls } = draw(ov({ badges: new Map([[node, 2], [other, 2]]), dots: new Map([[node, 2], [other, 2]]), classes: new Map([[other, known({ cruiser: 1 })]]) }));
  assert.equal(calls.filter(c => c.op === 'closePath').length, 1);
  assert.equal(dotArcs(calls).length, 3);
});
test('marks are drawn before the badges, and the badge sits outside the circle', () => {
  const { calls } = draw(ov({ badges: new Map([[node, 24]]), dots: new Map([[node, 24]]) }));
  const box = calls.find(c => c.op === 'roundRect')!;
  assert.ok(calls.lastIndexOf(dotArcs(calls).at(-1)!) < calls.indexOf(box));
  const c = cam(PLAIN), [x, y] = toScreen(c, u.x2[node], u.y2[node]), r = placeMarks(rr, dots(24), false).r;
  assert.equal(box.args[0], x + r - 1); assert.equal(box.args[1], y - r - 9);
});
test('with names shown the drawn marks leave the name free', () => {
  const c = cam(NAMED), [x, y] = toScreen(c, u.x2[node], u.y2[node]);
  for (const a of dotArcs(draw(ov(), NAMED).calls)) {
    const deg = Math.abs(Math.atan2((a.args[1] as number) - y, (a.args[0] as number) - x)) * 180 / Math.PI;
    assert.ok(deg >= LABEL_GAP_DEG / 2 - 1e-9, String(deg));
  }
});
test('a system just outside the pane still draws the marks that reach in', () => {
  const at = (past: number): Call[] => { const r = recorder(), c = cam(PLAIN); drawOverlay(r.ctx, u, scene, { ...c, tx: c.tx - c.width / 2 - past }, style, ov()); return r.calls; };
  assert.equal(dotArcs(at(40)).length, 12);
  assert.equal(dotArcs(at(60)).length, 0);
});
test('without marks the badge stays where it was', () => {
  const box = draw(ov({ dots: new Map() })).calls.find(c => c.op === 'roundRect')!;
  const c = cam(PLAIN), [x, y] = toScreen(c, u.x2[node], u.y2[node]);
  assert.equal(box.args[0], x + rr - 1); assert.equal(box.args[1], y - rr - 9);
});
test('below dot-min-spacing: no marks, the ring and the badge stay', () => {
  assert.equal(dotsVisible(scene.medianNN, DOT_MIN_SPACING / scene.medianNN), true);
  assert.equal(dotsVisible(scene.medianNN, (DOT_MIN_SPACING - 1) / scene.medianNN), false);
  const { calls } = draw(ov({ classes: new Map([[node, known({ cruiser: 2 })]]) }), DOT_MIN_SPACING - 1);
  assert.equal(dotArcs(calls).length, 0);
  assert.equal(calls.filter(c => c.op === 'closePath').length, 0);
  assert.equal(ringArcs(calls).length, 1);
  assert.ok(calls.some(c => c.op === 'fillText' && c.args[0] === '12'));
});
test('the return value counts rings, not marks', () => {
  assert.equal(draw(ov()).rings, 1);
  assert.equal(draw(ov({ dots: undefined })).rings, 1);
});
test('no dots entry: a report marker with count 12 draws no marks', () => {
  const { calls } = draw(ov({ dots: new Map() }));
  assert.equal(dotArcs(calls).length, 0);
  assert.ok(calls.some(c => c.op === 'fillText' && c.args[0] === '12'));
  assert.equal(dotArcs(draw(ov({ dots: undefined })).calls).length, 0);
});
test('a mark needs a ring: marks of a system the scene leaves out are not drawn', () => {
  const inScene = new Set(scene.nodes), outside = u.ids.findIndex((_, i) => !inScene.has(i));
  assert.ok(outside >= 0);
  assert.equal(dotArcs(draw(ov({ badges: new Map([[outside, 12]]), dots: new Map([[outside, 12]]) })).calls).length, 0);
});

test('LOD-dots-by-disc: a scene with median 0 shows dots once the disc is big enough', () => {
  assert.equal(dotsVisible(0, 5, 3), false);
  assert.equal(dotsVisible(0, 5, 9), true);
});

test('ringAt: the board ring runs radius 16 to 42 px on a cubic ease-out and alpha 0.85 to 0, clamped outside 0..1', () => {
  assert.deepEqual(ringAt(0), { r: 16, a: 0.85 });
  assert.equal(RING_R0, 16); assert.equal(RING_R1, 42); assert.equal(RING_ALPHA, 0.85);
  const e = ringAt(1); assert.equal(e.r, 42); assert.equal(e.a, 0);
  const h = ringAt(0.5); assert.ok(Math.abs(h.r - (16 + 26 * 0.875)) < 1e-9, 'cubic ease-out: 87.5 percent of the way at half time'); assert.ok(Math.abs(h.a - 0.425) < 1e-9);
  assert.deepEqual(ringAt(-3), ringAt(0)); assert.deepEqual(ringAt(7), ringAt(1));
  let prev = ringAt(0); for (let k = 1; k <= 20; k++) { const x = ringAt(k / 20); assert.ok(x.r >= prev.r && x.a <= prev.a); prev = x; }
});
