import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regionRects } from '../src/logic/regions.js';
import { LIMITS } from '../src/logic/limits.js';
import type { Rect, Region } from '../src/logic/types.js';
import { KEYS } from './fixtures.js';

const region = (width: number, height: number, x = 100, y = 40): Region => ({ id: 'r1', name: 'R', rect: { x, y, width, height } });
const inside = (a: Rect, b: Rect): boolean => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('one member fills the region at 16:9, centred', () => {
  const r = regionRects(region(800, 600), [KEYS[0]]);
  assert.deepEqual(r.rects[KEYS[0]], { x: 100, y: 40 + 75, width: 800, height: 450 });
  assert.equal(r.fits, 1);
  assert.deepEqual(r.unplaced, []);
});
test('tiles stay inside the region, never overlap, keep 16:9 and the minimum size, for many shapes and counts', () => {
  for (const [w, h] of [[800, 450], [1920, 1080], [1000, 1000], [600, 900], [2000, 300], [400, 250]]) {
    for (let n = 1; n <= 9; n++) {
      const reg = region(w, h, -300, 25);
      const keys = KEYS.slice(0, n);
      const r = regionRects(reg, keys);
      const placed = Object.entries(r.rects);
      assert.equal(placed.length, r.fits, `${w}x${h} n=${n}`);
      assert.equal(r.fits + r.unplaced.length, n);
      assert.deepEqual([...placed.map(([k]) => k), ...r.unplaced], keys); // member order kept, placed first
      for (const [, t] of placed) {
        assert.ok(inside(t, reg.rect), `${w}x${h} n=${n} inside`);
        assert.ok(t.width >= LIMITS.sizeMin.width && t.height >= LIMITS.sizeMin.height, `${w}x${h} n=${n} min`);
        assert.ok(t.width <= LIMITS.sizeMax.width && t.height <= LIMITS.sizeMax.height, `${w}x${h} n=${n} max`);
        assert.ok(Math.abs(t.width / t.height - 16 / 9) < 0.03, `${w}x${h} n=${n} aspect`);
      }
      for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) assert.ok(!overlap(placed[i][1], placed[j][1]), `${w}x${h} n=${n} overlap`);
    }
  }
});
test('members that do not fit are reported and keep their own place; the placed ones are the first in order', () => {
  const r = regionRects(region(400, 250), KEYS.slice(0, 5)); // 2 columns x 2 rows of 192x108 at most
  assert.equal(r.fits, 4);
  assert.deepEqual(r.unplaced, KEYS.slice(r.fits, 5));
  assert.deepEqual(Object.keys(r.rects), KEYS.slice(0, r.fits));
  const tiny = regionRects(region(150, 80), [KEYS[0], KEYS[1]]);
  assert.equal(tiny.fits, 0);
  assert.deepEqual(tiny.rects, {});
  assert.deepEqual(tiny.unplaced, [KEYS[0], KEYS[1]]);
});
test('capacity: how many 192x108 tiles the region holds', () => {
  assert.equal(regionRects(region(384, 216), KEYS).fits, 4);
  assert.equal(regionRects(region(383, 216), KEYS).fits, 2);
  assert.equal(regionRects(region(1920, 1080), KEYS).fits, 10);
});
test('no members, or a degenerate region, places nothing and does not throw', () => {
  assert.deepEqual(regionRects(region(800, 450), []), { rects: {}, fits: 0, unplaced: [] });
  assert.equal(regionRects(region(NaN, 450), [KEYS[0]]).fits, 0);
});
