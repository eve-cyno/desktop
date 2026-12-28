import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePack } from '../src/data/pack.js';
import { band, displaySecurity, findByName, indexOf, neighbours } from '../src/data/universe.js';
import { largestComponent } from '../src/logic/graph.js';
import { tinyPack } from './fixtures.js';
import { bundled } from './bundled.js';

// The bundled pack is produced by the host's build; the checks against it run when it is in the tree.
const u = bundled();

test('decodes the bundled pack', () => { assert.equal(u!.count, 5485); assert.equal(u!.drawnCount, 5228); assert.equal(u!.regions.size, 70); });
test('Jita is in The Forge at 0.9, high, with 7 gate neighbours', () => {
  const j = indexOf(u!, 30000142); assert.equal(displaySecurity(u!.security[j]), 0.9); assert.equal(band(u!.security[j]), 'high'); assert.equal(neighbours(u!, j).length, 7);
});
test('Pochven and the Jove regions are not drawn; Zarzakh is', () => {
  assert.equal(u!.drawn[indexOf(u!, 30000021)], 0); assert.equal(u!.drawn[indexOf(u!, 30001449)], 0); assert.equal(u!.drawn[indexOf(u!, 30100000)], 1);
});

test('a system without position2D sits next to its placed gate neighbours', () => {
  const t = decodePack(tinyPack({ systems: [{ id: 1, name: 'A', x2: 0, y2: 0 }, { id: 2, name: 'B', x2: 10, y2: 0 }, { id: 3, name: 'C', x2: null, y2: null }], gates: [[0, 2], [1, 2]] }), 'x');
  const c = indexOf(t, 3);
  assert.equal(t.drawn[c], 1); assert.equal(t.drawnCount, 3);
  assert.ok(Math.hypot(t.x2[c] - 5, t.y2[c]) <= 5.001);
});
test('the placement offset is half the median length of the placed gates, on y', () => {
  const t = decodePack(tinyPack({ systems: [{ id: 1, name: 'A', x2: 0, y2: 0 }, { id: 2, name: 'B', x2: 10, y2: 0 }, { id: 3, name: 'C', x2: null, y2: null }], gates: [[0, 1], [0, 2], [1, 2]] }), 'x');
  const c = indexOf(t, 3);
  assert.equal(t.x2[c], 5); assert.equal(t.y2[c], 5);
});
test('a system without position2D and without a placed neighbour is not drawn', () => {
  const t = decodePack(tinyPack({ systems: [{ id: 1, name: 'A', x2: 0, y2: 0 }, { id: 2, name: 'B', x2: 10, y2: 0 }, { id: 3, name: 'C', x2: null, y2: null }, { id: 4, name: 'D', x2: null, y2: null }], gates: [[0, 1], [2, 3]] }), 'x');
  assert.equal(t.drawn[indexOf(t, 3)], 0); assert.equal(t.drawn[indexOf(t, 4)], 0); assert.ok(Number.isNaN(t.x2[indexOf(t, 3)])); assert.equal(t.drawnCount, 2);
});
test('only the largest gate component is drawn; ids, names, adjacency and regions are indexed', () => {
  const t = decodePack(tinyPack({
    systems: [{ id: 10, name: 'Aa' }, { id: 11, name: 'Bb' }, { id: 12, name: 'Cc' }, { id: 20, name: 'Xx', region: 2 }, { id: 21, name: 'Yy', region: 2 }],
    gates: [[0, 1], [1, 2], [3, 4]], regions: [[1, 'R1'], [2, 'R2']],
  }), 'v7');
  assert.equal(t.version, 'v7'); assert.equal(t.count, 5); assert.equal(t.drawnCount, 3);
  assert.deepEqual([...neighbours(t, 1)], [0, 2]);
  assert.equal(findByName(t, 'bB'), 1); assert.equal(findByName(t, 'nope'), -1); assert.equal(indexOf(t, 999), -1);
  assert.equal(t.regions.get(1)!.drawn, true); assert.equal(t.regions.get(2)!.drawn, false); assert.deepEqual(t.regions.get(2)!.systems, [3, 4]);
  assert.deepEqual([...largestComponent(t)], [1, 1, 1, 0, 0]);
});
test('displaySecurity: 0.945913 -> 0.9, 0.034555 -> 0.1, 0.749913 -> 0.7, 0.650146 -> 0.7, 0 -> 0, -0.249902 -> -0.2', () => {
  assert.equal(displaySecurity(0.945913), 0.9); assert.equal(displaySecurity(0.034555), 0.1); assert.equal(displaySecurity(0.749913), 0.7);
  assert.equal(displaySecurity(0.650146), 0.7); assert.ok(Object.is(displaySecurity(0), 0)); assert.equal(displaySecurity(-0.249902), -0.2);
});
test('band follows the display value: 0.45 is high, 0.04 is low, 0 is null', () => {
  assert.equal(band(0.45), 'high'); assert.equal(band(0.04), 'low'); assert.equal(band(0), 'null'); assert.equal(band(-0.3), 'null'); assert.equal(band(0.44), 'low');
});
test('rejects another pack format', () => assert.throws(() => decodePack(tinyPack({ format: 2 }), 'x'), /pack format/));
test('rejects a missing column and non-JSON bytes', () => {
  assert.throws(() => decodePack(tinyPack({ systems: [{ id: 1, name: 'A' }], dropColumn: 'security' }), 'x'), /pack format/);
  assert.throws(() => decodePack(new Uint8Array([1, 2, 3]), 'x'), /pack format/);
});
