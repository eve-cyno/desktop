import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeThumbs, THUMB } from '../src/logic/thumbplace.js';

const W = 600, H = 400;
test('a lone group stands above its node, 40 px up and 12 px left', () => {
  const [p] = placeThumbs([{ key: 1, x: 300, y: 200, count: 1, follow: false }], [], W, H);
  assert.deepEqual(p.rc, { x: 288, y: 160, w: THUMB, h: THUMB });
  assert.equal(p.dir, 'u'); assert.equal(p.shown, 1); assert.equal(p.rest, 0);
});
test('three shown and the rest as +N; the box widens by the step and the +N button', () => {
  const [p] = placeThumbs([{ key: 1, x: 300, y: 200, count: 7, follow: false }], [], W, H);
  assert.equal(p.shown, 3); assert.equal(p.rest, 4); assert.equal(p.rc.w, 2 * 16 + 24 + 30);
});
test('a taken rectangle above moves the group below, then left', () => {
  const above = { x: 296, y: 150, w: 20, h: 20 };
  const below = { x: 296, y: 215, w: 20, h: 20 };
  assert.equal(placeThumbs([{ key: 1, x: 300, y: 200, count: 1, follow: false }], [above], W, H)[0].dir, 'd');
  const left = placeThumbs([{ key: 1, x: 300, y: 200, count: 1, follow: false }], [above, below], W, H)[0];
  assert.equal(left.dir, 'l'); assert.ok(left.rc.x + left.rc.w <= 300 - 12 + 0.01);
});
test('the followed group is placed first and keeps the best spot; the order is followed, then top to bottom', () => {
  const r = placeThumbs([
    { key: 1, x: 300, y: 300, count: 1, follow: false }, { key: 2, x: 300, y: 100, count: 1, follow: false }, { key: 3, x: 305, y: 305, count: 1, follow: true },
  ], [], W, H);
  assert.deepEqual(r.map(x => x.key), [3, 2, 1]);
  assert.equal(r[0].dir, 'u');
});
test('no thumbnails overlap each other when there is room', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ key: i, x: 100 + i * 20, y: 200, count: 1, follow: i === 0 }));
  const r = placeThumbs(items, [], W, H);
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
    const a = r[i].rc, b = r[j].rc;
    assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), `${i} overlaps ${j}`);
  }
});
test('a node at the edge is clamped into the stage', () => {
  const [p] = placeThumbs([{ key: 1, x: 2, y: 2, count: 3, follow: false }], [], 100, 60);
  assert.ok(p.rc.x >= 4 && p.rc.y >= 4);
});
