import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HitGrid, HIT_PX } from '../src/render/hit.js';
import { universeScene } from '../src/render/views.js';
import { decodePack } from '../src/data/pack.js';
import { tinyPack } from './fixtures.js';

const u = decodePack(tinyPack({
  systems: [[0, 0], [10, 0], [20, 5], [30, 0]].map(([x, y], i) => ({ id: i + 1, name: 'S' + i, x2: x, y2: y })),
  gates: [[0, 1], [1, 2], [2, 3]] }), 'x');
const grid = new HitGrid(u, universeScene(u));

test('hit-test finds the nearest node inside the radius and -1 outside', () => {
  assert.equal(HIT_PX, 10);
  assert.equal(grid.nearest(1, 1, 3), 0);
  assert.equal(grid.nearest(19, 4, 3), 2);
  assert.equal(grid.nearest(5, 0, 4), -1);
  assert.equal(grid.nearest(1000, 1000, 3), -1);
});
test('hit-test breaks an exact tie by the lower index', () => assert.equal(grid.nearest(5, 0, 6), 0));
test('hit-test with a radius wider than a cell still finds the nearest', () => assert.equal(grid.nearest(28, 0, 100), 3));
test('hit-test on a single-node scene finds it', () => {
  const e = decodePack(tinyPack({ systems: [{ id: 1, name: 'A' }] }), 'x');
  assert.equal(new HitGrid(e, universeScene(e)).nearest(0, 0, 100), 0);
});
