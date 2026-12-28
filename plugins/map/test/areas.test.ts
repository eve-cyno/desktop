// System areas: the scale, the draw order and the draw calls, against the numbers of design/board-map-areas-2026-11-14b.html (its header comment and its script).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodePack } from '../src/data/pack.js';
import { indexOf } from '../src/data/universe.js';
import { AREA, areaRadius, domainOf, drawAreas, formatValue, shadesOf, stepOf } from '../src/render/areas.js';
import type { StoredAreas } from '../src/logic/layers.js';
import { fit } from '../src/render/camera.js';
import { readStyle } from '../src/render/style.js';
import { universeScene } from '../src/render/views.js';
import { tinyPack } from './fixtures.js';
import { recorder } from './recorder.js';

const board = readFileSync(new URL('../../design/board-map-areas-2026-11-14b.html', import.meta.url), 'utf8');
const A = 30000001, B = 30000002, C = 30000003, D = 30000004, POCHVEN = 30000021;
const u = decodePack(tinyPack({
  systems: [{ id: A, name: 'A' }, { id: B, name: 'B' }, { id: C, name: 'C' }, { id: D, name: 'D' }, { id: POCHVEN, name: 'Pochven One' }],
  gates: [[0, 1], [1, 2], [2, 3]],
}), 'x');
const areas = (over: Partial<StoredAreas>): StoredAreas => ({ owner: 'a.b.c', layerId: 'x', legend: 'L', scale: 'heat', items: [], ignored: 0, ...over });
const item = (id: string, ids: number[], value: number) => ({ id, scope: 'system' as const, ids, value });

test('the constants are the board\'s canvas numbers', () => {
  const m = /^canvas numbers: area-k=(\S+) area-r-min=(\S+) area-r-max=(\S+) area-core=(\S+) area-alpha=(\S+) area-steps=(\S+) area-halo=(\S+)$/m.exec(board);
  assert.ok(m);
  assert.deepEqual([AREA.k, AREA.rMin, AREA.rMax, AREA.core, AREA.alpha, AREA.steps, AREA.halo], m.slice(1).map(Number));
});

test('heat scale maps min..max to the board\'s ramp', () => {
  const d = domainOf('heat', [], 0, 100);
  assert.deepEqual(d, [0, 100]);
  // step = 1 + floor(5 * (v - lo) / (hi - lo)), at most 5; the value is clamped into the domain first
  assert.deepEqual([0, 19.9, 20, 39.9, 40, 59.9, 60, 79.9, 80, 99.9, 100].map(v => stepOf(v, d, 'heat')), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5]);
  assert.equal(stepOf(-50, d, 'heat'), 1); assert.equal(stepOf(500, d, 'heat'), 5);
  assert.equal(stepOf(100, domainOf('cool', [], 0, 400), 'cool'), 2);
});
test('diverging: symmetric domain around 0, midpoint step 3', () => {
  const d = domainOf('diverging', [], -100, 60);
  assert.deepEqual(d, [-100, 100]);
  assert.deepEqual([-100, -61, -60, -21, -20, 0, 19.9, 20, 60, 100].map(v => stepOf(v, d, 'diverging')), [1, 1, 2, 2, 3, 3, 3, 4, 5, 5]);
});
test('no min/max: the values\' own range', () => {
  assert.deepEqual(domainOf('heat', [4, 12, 8], undefined, undefined), [4, 12]);
  assert.deepEqual(domainOf('heat', [4, 12, 8], 0, undefined), [0, 12]);
  assert.deepEqual(domainOf('diverging', [-30, 10], undefined, undefined), [-30, 30]);
  const s = shadesOf(u, areas({ items: [item('a', [A], 1), item('b', [B], 5), item('c', [C], 9)] }));
  assert.deepEqual(s.domain, [1, 9]); assert.deepEqual(s.shades.map(x => x.step), [1, 3, 5]);
});
test('a zero-width domain: step 5 (heat, cool) or step 3 (diverging)', () => {
  assert.equal(stepOf(7, domainOf('heat', [7], undefined, undefined), 'heat'), 5);
  assert.equal(stepOf(7, domainOf('cool', [7], undefined, undefined), 'cool'), 5);
  assert.equal(stepOf(0, domainOf('diverging', [0], undefined, undefined), 'diverging'), 3);
});
test('unknown system ids skipped', () => {
  const s = shadesOf(u, areas({ items: [item('a', [A, 31000005, POCHVEN, 1], 3), item('b', [B], 5)] }));
  assert.deepEqual(s.shades.map(x => x.idx).sort(), [indexOf(u, A), indexOf(u, B)].sort(), 'an unknown id and a system the map does not draw get no disc');
  assert.deepEqual(s.domain, [3, 5], 'the range is the drawn systems\' values');
});
test('a system in two items takes the later item; discs go in ascending strength', () => {
  const s = shadesOf(u, areas({ items: [item('a', [A, B], 9), item('b', [A], 1), item('c', [C], 5)] }));
  assert.deepEqual(s.shades.map(x => [x.idx, x.value]), [[indexOf(u, A), 1], [indexOf(u, C), 5], [indexOf(u, B), 9]]);
  const d = shadesOf(u, areas({ scale: 'diverging', min: -10, max: 10, items: [item('a', [A], -9), item('b', [B], 2), item('c', [C], 5)] }));
  assert.deepEqual(d.shades.map(x => x.idx), [indexOf(u, B), indexOf(u, C), indexOf(u, A)], 'diverging orders by |value|');
});
test('radius: 0.6 of the median gate distance on screen, clamped to 8..22', () => {
  assert.equal(areaRadius(2), AREA.rMin); assert.equal(areaRadius(20), 12); assert.equal(areaRadius(100), AREA.rMax); assert.equal(areaRadius(Number.NaN), AREA.rMin);
});
test('numbers: at most one decimal; diverging carries a sign', () => {
  assert.equal(formatValue(148.44, 'heat'), '148.4'); assert.equal(formatValue(12, 'cool'), '12'); assert.equal(formatValue(64, 'diverging'), '+64'); assert.equal(formatValue(-35, 'diverging'), '-35'); assert.equal(formatValue(0, 'diverging'), '0');
});
test('drawAreas: one gradient per (sub-layer, step), every disc drawn at its own place with translate', () => {
  const style = readStyle(n => (n.startsWith('--map-font') ? 'sans' : `tok(${n})`));
  const s = universeScene(u), cam = fit(s.bounds, 800, 600, 1);
  const { ctx, calls } = recorder();
  const l1 = areas({ min: 0, max: 10, items: [item('a', [A, B, C], 10), item('b', [D], 0)] }), l2 = areas({ min: 0, max: 10, items: [item('c', [A, B], 10)] });
  drawAreas(ctx, u, s, cam, style, [l1, l2]);
  assert.equal(calls.filter(c => c.op === 'arc').length, 6, 'one disc per shaded system of each sub-layer');
  assert.equal(calls.filter(c => c.op === 'createRadialGradient').length, 3, 'sub-layer 1 has steps 5 and 1, sub-layer 2 has step 5');
  assert.ok(calls.filter(c => c.op === 'arc').every(c => c.args[0] === 0 && c.args[1] === 0), 'arcs are centred at 0,0 under a translate');
  assert.equal(calls.filter(c => c.op === 'translate').length, 6);
});
test('drawAreas: one gradient disc per drawn system, in the step\'s token, nothing for a hidden-free empty list', () => {
  const style = readStyle(n => (n.startsWith('--map-font') ? 'sans' : `tok(${n})`));
  const s = universeScene(u), cam = fit(s.bounds, 800, 600, 1);
  const { ctx, calls } = recorder();
  drawAreas(ctx, u, s, cam, style, [areas({ min: 0, max: 10, items: [item('a', [A], 0), item('b', [B], 10)] })]);
  assert.equal(calls.filter(c => c.op === 'arc').length, 2);
  assert.equal(calls.filter(c => c.op === 'createRadialGradient').length, 2);
  const stops = calls.filter(c => c.op === 'addColorStop');
  assert.deepEqual(stops.map(c => c.args[0]), [0, AREA.core, 1, 0, AREA.core, 1]);
  assert.ok(String(stops[0].args[1]).includes('--map-heat-1') && String(stops[3].args[1]).includes('--map-heat-5'), String(stops[0].args[1]));
  const none = recorder(); drawAreas(none.ctx, u, s, cam, style, []); assert.equal(none.calls.length, 0);
});
