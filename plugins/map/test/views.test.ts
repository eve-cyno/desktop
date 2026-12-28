import { test } from 'node:test';
import assert from 'node:assert/strict';
import { universeScene, regionScene, distanceScene, sceneHas } from '../src/render/views.js';
import { labelsVisible, LABEL_MIN_PX } from '../src/render/lod.js';
import { fit } from '../src/render/camera.js';
import { decodePack } from '../src/data/pack.js';
import { indexOf } from '../src/data/universe.js';
import { tinyPack } from './fixtures.js';
import { bundled } from './bundled.js';

// Line 0-1-2 in region 1, 3-4 in region 2; gate 2-3 crosses regions; system 5 has no gates (not drawn).
const tiny = decodePack(tinyPack({
  regions: [[1, 'R1'], [2, 'R2']],
  systems: [0, 1, 2, 3, 4, 5].map(i => ({ id: 100 + i, name: 'S' + i, region: i < 3 ? 1 : 2, x2: i * 10, y2: 0 })),
  gates: [[0, 1], [1, 2], [2, 3], [3, 4]] }), 'x');

test('universe scene holds the drawn systems and their gates', () => {
  const s = universeScene(tiny);
  assert.equal(s.kind, 'universe'); assert.equal(s.nodes.length, 5); assert.equal(s.edges.length, 8);
  assert.equal(s.stubs.length, 0); assert.equal(s.jumps, null);
  assert.equal(s.medianNN, tiny.medianNN);
});
test('region scene has its systems and stubs for gates leaving it', () => {
  const s = regionScene(tiny, 1);
  assert.deepEqual([...s.nodes].sort(), [0, 1, 2]); assert.equal(s.edges.length, 4);
  assert.deepEqual([...s.stubs], [2, 3]); assert.equal(s.regionId, 1);
  assert.deepEqual(s.bounds, { minX: 0, minY: 0, maxX: 20, maxY: 0 }); assert.equal(s.medianNN, 10);
});
test('distance scene crops to the systems within N jumps', () => {
  const s = distanceScene(tiny, 1, 1);
  assert.deepEqual([...s.nodes].sort(), [0, 1, 2]);
  assert.equal(s.jumps!.get(1), 0); assert.equal(s.jumps!.get(0), 1); assert.equal(s.center, 1);
});
test('distance scene of an undrawn centre is empty', () => assert.equal(distanceScene(tiny, 5, 3).nodes.length, 0));
test('labels follow the threshold on a tiny scene', () => {
  const s = regionScene(tiny, 1);
  assert.ok(labelsVisible(s, 3, 28)); assert.ok(!labelsVisible(s, 2.7, 28));
  assert.equal(LABEL_MIN_PX, 60);
});

const real = bundled();
test('universe scene has the 5228 drawn systems', () => assert.equal(universeScene(real!).nodes.length, 5228));
test('Fountain scene has its 115 systems and stubs for gates leaving it', () => {
  const id = [...real!.regions.values()].find(r => r.name === 'Fountain')!.id;
  const s = regionScene(real!, id);
  assert.equal(s.nodes.length, 115); assert.ok(s.stubs.length > 0);
});
test('distance scene of Jita at 1 jump has 8 nodes, jumps 0 and 1', () => {
  const s = distanceScene(real!, indexOf(real!, 30000142), 1);
  assert.equal(s.nodes.length, 8); assert.deepEqual([...new Set(s.jumps!.values())].sort(), [0, 1]);
});
test('labels show in a region at fit and in the universe only past the threshold', () => {
  const id = [...real!.regions.values()].find(r => r.name === 'Fountain')!.id;
  const f = regionScene(real!, id), un = universeScene(real!);
  const cf = fit(f.bounds, 1200, 800, 1), cu = fit(un.bounds, 1200, 800, 1);
  assert.ok(labelsVisible(f, cf.scale, 28)); assert.ok(!labelsVisible(un, cu.scale, 28));
});

test('sceneHas: a system of another region is not a node of the region scene', () => {
  const u = bundled();
  const jita = indexOf(u, 30000142), forge = u.region[jita];
  const fountain = [...u.regions.values()].find(r => r.name === 'Fountain')!;
  assert.ok(sceneHas(universeScene(u), jita)); assert.ok(sceneHas(regionScene(u, forge), jita)); assert.ok(sceneHas(distanceScene(u, jita, 1), jita));
  assert.ok(!sceneHas(regionScene(u, fountain.id), jita), 'a pin on Jita has no place in the Fountain view');
  assert.ok(!sceneHas(distanceScene(u, jita, 0), indexOf(u, 30000144)), 'outside the jumps');
});
