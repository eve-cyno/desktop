// The default invention skills are the lowest levels among the ticked pilots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTriple, SCIENCE_IDS, ENCRYPTION_IDS } from '../src/plan/invention-skills.js';

const lv = (science: number, enc: number): Map<number, number> => new Map<number, number>([...SCIENCE_IDS.map((i) => [i, science] as const), ...ENCRYPTION_IDS.map((i) => [i, enc] as const)]);

test('default triple is the lowest level among the ticked pilots; unreadable skills count 0', () => {
  const chars = new Map([[1, lv(4, 3)], [2, lv(2, 0)]]);
  assert.deepEqual(defaultTriple([1, 2], chars), { science1: 2, science2: 2, encryption: 0 });
  assert.deepEqual(defaultTriple([1], chars), { science1: 4, science2: 4, encryption: 3 });
  assert.deepEqual(defaultTriple([1, 2, 3], chars), { science1: 0, science2: 0, encryption: 0 }, 'a pilot not read counts 0');
  // a pilot who has one science skill but not the others counts 0 for the missing ones
  assert.deepEqual(defaultTriple([1], new Map([[1, new Map([[11433, 5]])]])), { science1: 0, science2: 0, encryption: 0 });
});

test('no ticked or signed-in pilot gives the default 0/0/0', () => {
  assert.deepEqual(defaultTriple([], new Map()), { science1: 0, science2: 0, encryption: 0 });
});

test('the science and encryption skill ids are pinned; the other skills are never read', () => {
  assert.deepEqual([...SCIENCE_IDS].sort((a, b) => a - b), [11433, 11441, 11442, 11443, 11444, 11445, 11446, 11447, 11448, 11449, 11450, 11451, 11452, 11453, 11454, 11455, 11529, 52307, 81050]);
  assert.deepEqual([...ENCRYPTION_IDS].sort((a, b) => a - b), [21790, 21791, 23087, 23121, 52308, 55025]);
  for (const id of [30324, 30325, 30326, 30327, 30788, 3408, 3402, 3400, 22242]) {
    assert.equal(SCIENCE_IDS.includes(id) || ENCRYPTION_IDS.includes(id), false, `${id} is not read`);
  }
  // a pilot whose only levels are on the unread ids has the default 0
  assert.deepEqual(defaultTriple([1], new Map([[1, new Map([[3402, 5], [3408, 5], [30324, 5]])]])), { science1: 0, science2: 0, encryption: 0 });
});
