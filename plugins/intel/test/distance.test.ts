import { test } from 'node:test';
import assert from 'node:assert/strict';
import { within } from '../src/logic/distance.js';
import { bundled } from './bundled.js';

const u = bundled();
const at = (name: string): number => u.byName.get(name.toLowerCase())!;

test('Jita to Perimeter is 1', () => {
  assert.equal(within(u, [at('Jita')], 5).get(at('Perimeter')), 1);
});
test('a source is 0 jumps from itself', () => {
  assert.equal(within(u, [at('Jita')], 0).get(at('Jita')), 0);
  assert.equal(within(u, [at('Jita')], 0).size, 1);
});
test('two sources take the nearer', () => {
  const near = within(u, [at('Jita'), at('Perimeter')], 3);
  assert.equal(near.get(at('Perimeter')), 0);
  assert.equal(near.get(at('Jita')), 0);
  const from = within(u, [at('Jita')], 3);
  const n = [...u.adj.subarray(u.adjStart[at('Perimeter')], u.adjStart[at('Perimeter') + 1])].find(i => from.get(i) === 2)!;
  assert.equal(near.get(n), 1);
});
test('maxJumps bounds it', () => {
  const m = within(u, [at('Jita')], 2);
  assert.ok([...m.values()].every(j => j <= 2));
  assert.equal(within(u, [at('Jita')], 2).get(at('Amarr')), undefined);
});
test('a source of -1 is ignored, and one outside the table too', () => {
  assert.equal(within(u, [-1], 5).size, 0);
  assert.equal(within(u, [u.ids.length + 5], 5).size, 0);
  assert.equal(within(u, [-1, at('Jita')], 1).get(at('Perimeter')), 1);
});
