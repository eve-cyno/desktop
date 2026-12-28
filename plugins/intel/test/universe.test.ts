import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeUniverse } from '../src/data/universe.js';
import { bundled } from './bundled.js';

const u = bundled();
const name = (i: number): string => u.names[i];
const neighbours = (i: number): number[] => [...u.adj.subarray(u.adjStart[i], u.adjStart[i + 1])];

test('the bundled pack decodes with every system named', () => {
  assert.equal(u.ids.length, 5485);
  assert.equal(u.names.length, 5485);
  assert.equal(u.byName.size, u.ids.length);
});
test('Jita is found by a lower-case name and by id', () => {
  const j = u.byName.get('jita');
  assert.notEqual(j, undefined);
  assert.equal(u.ids[j!], 30000142);
  assert.equal(u.byId.get(30000142), j);
});
test('gate links run both ways', () => {
  const j = u.byName.get('jita')!;
  const p = u.byName.get('perimeter')!;
  assert.ok(neighbours(j).map(name).includes('Perimeter'));
  assert.ok(neighbours(p).map(name).includes('Jita'));
});
test('a region has its name', () => {
  const j = u.byName.get('jita')!;
  assert.equal(u.regionNames.get(u.region[j]), 'The Forge');
  assert.equal(u.regionNames.size, 70);
});
test('any other format throws', () => {
  const bytes = (o: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(o));
  assert.throws(() => decodeUniverse(bytes({ format: 2, systems: { id: [] }, regions: [], gates: [] }), 'x'), /pack format/);
  assert.throws(() => decodeUniverse(new TextEncoder().encode('not json'), 'x'), /pack format/);
  assert.throws(() => decodeUniverse(bytes({ format: 1, systems: { id: [1], name: ['a'], region: [1] }, regions: [], gates: [0] }), 'x'), /pack format/);
  assert.throws(() => decodeUniverse(bytes({ format: 1, systems: { id: [1], name: ['a'], region: [1] }, regions: [], gates: [] }), 'x'), /pack format/, 'missing security');
  assert.throws(() => decodeUniverse(bytes({ format: 1, systems: { id: [1], name: ['a'], region: [1], security: [0.5] }, regions: [], gates: [0, 9] }), 'x'), /pack format/);
});
