// The items the Build of a group takes back (src/ui/group-buys.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildsOf, buyGroup, decidedAlone, ownersOf, setOwners } from '../src/ui/group-buys.js';

test('KI-51: Build takes back what the Buy of the group set, also items that are hidden now, and no item bought before it', () => {
  const dec = new Set(['own', 'elsewhere']);
  buyGroup(dec, 'g0', ['own', 'top', 'low']);
  assert.deepEqual([...dec], ['own', 'elsewhere', 'top', 'low']);
  assert.deepEqual(buildsOf(dec, 'g0', ['own', 'top']), ['top', 'low']);
  assert.deepEqual(buildsOf(dec, 'g1', ['a']), ['a'], 'another group');
});

test('KI-51: with nothing of its own Buy on the page, Build takes every item of the group there, and the hidden ones of its Buy', () => {
  const dec = new Set<string>(['own']);
  assert.deepEqual(buildsOf(dec, 'g0', ['own', 'top']), ['own', 'top']);
  buyGroup(dec, 'g0', ['low']);
  assert.deepEqual(buildsOf(dec, 'g0', ['own', 'top']), ['low', 'own', 'top']);
});

test('KI-51: an item decided alone after the Buy of its group is the player\'s own; a set put back by Undo gets back whose Buy each item was', () => {
  const dec: Set<string> = new Set();
  buyGroup(dec, 'g0', ['a', 'b']);
  const by = new Map(ownersOf(dec));
  decidedAlone(dec, 'a');
  assert.deepEqual(buildsOf(dec, 'g0', ['a', 'b']), ['b']);
  const back = new Set(['a', 'b', 'c']);
  setOwners(back, by);
  assert.deepEqual(buildsOf(back, 'g0', ['a', 'b', 'c']), ['a', 'b'], 'an item it never set is not the group\'s');
  const less = new Set(['a']);
  setOwners(less, by);
  less.add('b');
  assert.deepEqual(buildsOf(less, 'g0', ['a', 'b']), ['a'], 'only what the set holds');
});
