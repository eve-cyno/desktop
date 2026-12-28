// The pure motion rules of the Map (src/render/motion.ts): the mode of a level and the switch, the ease curve, the camera thresholds, the layer fade length.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseMove, easeInOutCubic, interpolate, isNear, layerFadeMs, mapMotion } from '../src/render/motion.js';
import type { MoveInput, View } from '../src/render/motion.js';

test('mapMotion: the switch off or level Off is off; Reduced stays reduced; a null level follows the system', () => {
  assert.equal(mapMotion('full', () => false, true), 'full');
  assert.equal(mapMotion('full', () => false, false), 'off', 'the switch off cuts at every level');
  assert.equal(mapMotion('reduced', () => false, true), 'reduced');
  assert.equal(mapMotion('reduced', () => false, false), 'off');
  assert.equal(mapMotion('off', () => false, true), 'off');
  assert.equal(mapMotion('off', () => false, false), 'off');
  assert.equal(mapMotion(null, () => false, true), 'full');
  assert.equal(mapMotion(null, () => true, true), 'reduced');
  assert.equal(mapMotion(null, () => false, false), 'off');
  assert.equal(mapMotion('full', () => true, true), 'full', 'a typed host level wins over the system preference');
});

test('easeInOutCubic: 0, 0.5, 1, the quarter points, clamped outside', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(0.5), 0.5);
  assert.equal(easeInOutCubic(1), 1);
  assert.equal(easeInOutCubic(0.25), 4 * 0.25 ** 3);
  assert.ok(Math.abs(easeInOutCubic(0.75) - (1 - 4 * 0.25 ** 3)) < 1e-12);
  assert.ok(Math.abs(easeInOutCubic(0.45) - 4 * 0.45 ** 3) < 1e-12, 'the first half is 4k^3 right up to 0.5');
  assert.ok(Math.abs(easeInOutCubic(0.55) - (1 - (2 - 1.1) ** 3 / 2)) < 1e-12, 'the second half starts at 0.5');
  assert.equal(easeInOutCubic(-3), 0);
  assert.equal(easeInOutCubic(7), 1);
});

test('interpolate: end points exact, the scale geometric, the centre linear', () => {
  const a: View = { scale: 10, cx: 0, cy: 0 }, b: View = { scale: 40, cx: 8, cy: -4 };
  assert.deepEqual(interpolate(a, b, 0), a);
  assert.deepEqual(interpolate(a, b, 1), b);
  const m = interpolate(a, b, 0.5);
  assert.ok(Math.abs(m.scale - 20) < 1e-12, 'geometric: the mean of 10 and 40 is 20, not 25');
  assert.equal(m.cx, 4); assert.equal(m.cy, -2);
});

const pane = { width: 800, height: 600 };
const base: MoveInput = { from: { scale: 10, cx: 0, cy: 0 }, to: { scale: 10, cx: 10, cy: 0 }, pane, bridgesOnScreen: false, lastRebuildMs: 10, sceneChanged: false, widenedSide: 1, widenedArea: 1, normalArea: 1, motion: 'full' };
const mv = (over: Partial<MoveInput>) => chooseMove({ ...base, ...over });

test('M14 Q6: within one pane and 2x zoom the camera eases 240 ms', () => {
  assert.deepEqual(mv({}), { mode: 'ease', ms: 240 });
  assert.deepEqual(mv({ to: { scale: 20, cx: 10, cy: 0 } }), { mode: 'ease', ms: 240 }, 'exactly 2x is near');
  assert.deepEqual(mv({ to: { scale: 5, cx: 10, cy: 0 } }), { mode: 'ease', ms: 240 }, 'exactly 0.5x is near');
  assert.deepEqual(mv({ to: { scale: 10, cx: 80, cy: 60 } }), { mode: 'ease', ms: 240 }, 'exactly one pane away on both axes is near');
});
test('M14 Q6: just outside the pane, 2.01x and 0.49x zoom: a 180 ms cross-fade', () => {
  assert.deepEqual(mv({ to: { scale: 10, cx: 80.01, cy: 0 } }), { mode: 'fade', ms: 180 });
  assert.deepEqual(mv({ to: { scale: 10, cx: 0, cy: 60.01 } }), { mode: 'fade', ms: 180 });
  assert.deepEqual(mv({ to: { scale: 10, cx: 0, cy: -60.01 } }), { mode: 'fade', ms: 180 }, 'either direction');
  assert.deepEqual(mv({ to: { scale: 20.1, cx: 10, cy: 0 } }), { mode: 'fade', ms: 180 });
  assert.deepEqual(mv({ to: { scale: 4.9, cx: 10, cy: 0 } }), { mode: 'fade', ms: 180 });
});
test('M14 Q6: the jump bridge network on screen, or a rebuild over 32 ms, or a scene change: a cross-fade', () => {
  assert.deepEqual(mv({ bridgesOnScreen: true }), { mode: 'fade', ms: 180 });
  assert.deepEqual(mv({ lastRebuildMs: 33 }), { mode: 'fade', ms: 180 });
  assert.deepEqual(mv({ lastRebuildMs: 32 }), { mode: 'ease', ms: 240 }, '32 ms is not more than 32 ms');
  assert.deepEqual(mv({ sceneChanged: true }), { mode: 'fade', ms: 180 });
});
test('M14: a widened cache over twice the normal pixel area is a cross-fade; exactly twice still eases', () => {
  assert.deepEqual(mv({ widenedArea: 2, normalArea: 1 }), { mode: 'ease', ms: 240 });
  assert.deepEqual(mv({ widenedArea: 2.01, normalArea: 1 }), { mode: 'fade', ms: 180 });
});
test('M14: a widened cache with a side over 8192 device px is a cross-fade', () => {
  assert.deepEqual(mv({ widenedSide: 8192 }), { mode: 'ease', ms: 240 });
  assert.deepEqual(mv({ widenedSide: 8193 }), { mode: 'fade', ms: 180 });
});
test('M14 Reduced: every change is a 120 ms cross-fade, near or not; Off and switch off cut', () => {
  assert.deepEqual(mv({ motion: 'reduced' }), { mode: 'fade', ms: 120 });
  assert.deepEqual(mv({ motion: 'reduced', to: { scale: 10, cx: 500, cy: 0 }, sceneChanged: true }), { mode: 'fade', ms: 120 });
  assert.deepEqual(mv({ motion: 'off' }), { mode: 'cut', ms: 0 });
  assert.deepEqual(mv({ motion: 'off', to: { scale: 10, cx: 500, cy: 0 } }), { mode: 'cut', ms: 0 });
});
test('isNear is the board near test', () => {
  assert.equal(isNear({ scale: 2, cx: 0, cy: 0 }, { scale: 2, cx: 400, cy: 300 }, pane), true);
  assert.equal(isNear({ scale: 2, cx: 0, cy: 0 }, { scale: 2, cx: 400.5, cy: 0 }, pane), false);
});
test('M16 layerFadeMs: 240 Full, 120 Reduced, 0 Off', () => {
  assert.equal(layerFadeMs('full'), 240); assert.equal(layerFadeMs('reduced'), 120); assert.equal(layerFadeMs('off'), 0);
});
