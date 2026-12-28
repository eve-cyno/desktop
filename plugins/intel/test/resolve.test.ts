import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveWord } from '../src/logic/resolve.js';
import { bundled } from './bundled.js';

const u = bundled();
const regionId = (name: string): number => [...u.regionNames].find(([, n]) => n === name)![0];
const NONE: ReadonlySet<number> = new Set();
const only = (name: string): ReadonlySet<number> => new Set([regionId(name)]);
const nameOf = (i: number): string => u.names[i];

test('a structured full name is exact, in any case', () => {
  for (const w of ['G95F-H', 'g95f-h']) {
    const r = resolveWord(u, w, NONE);
    assert.equal(r?.confidence, 'exact');
    assert.equal(nameOf(r!.index), 'G95F-H');
    assert.deepEqual(r!.candidates, [r!.index]);
  }
});
test('a plain-word name alone is ambiguous with one candidate (C1)', () => {
  const r = resolveWord(u, 'Jita', NONE);
  assert.equal(r?.confidence, 'ambiguous');
  assert.equal(r!.index, -1);
  assert.deepEqual(r!.candidates.map(nameOf), ['Jita']);
});
test('a plain-word name in a trusted region is region', () => {
  const r = resolveWord(u, 'Keba', only('Aridia'));
  assert.equal(r?.confidence, 'region');
  assert.equal(nameOf(r!.index), 'Keba');
});
test('a plain-word name in another region stays ambiguous', () => assert.equal(resolveWord(u, 'Keba', only('Fountain'))?.confidence, 'ambiguous'));
test('an abbreviation with one match in the trusted regions is region', () => {
  const r = resolveWord(u, 'B-D', only('Cloud Ring'));
  assert.equal(r?.confidence, 'region');
  assert.equal(nameOf(r!.index), 'B-DBYQ');
});
test('an abbreviation with no trusted region is ambiguous with all candidates', () => {
  assert.equal(resolveWord(u, 'B-D', NONE)?.confidence, 'ambiguous');
  assert.equal(resolveWord(u, 'B-D', NONE)?.candidates.length, 2);
  assert.equal(resolveWord(u, 'J-R', NONE)?.candidates.length, 3);
  assert.equal(resolveWord(u, 'B-D', NONE)?.index, -1);
});
test('an abbreviation with several matches in the trusted regions is ambiguous', () => {
  const both = new Set(resolveWord(u, 'B-D', NONE)!.candidates.map(i => u.region[i]));
  assert.equal(resolveWord(u, 'B-D', both)?.confidence, 'ambiguous');
});
test('an abbreviation under 3 characters, a ship and a plain word are no system', () => {
  for (const w of ['C-', 'Hurricane', 'the', '', 'nv']) assert.equal(resolveWord(u, w, only('Cloud Ring')), null, w);
});
test('a prefix needs a digit or a hyphen: a plain-word prefix is no system', () => assert.equal(resolveWord(u, 'Kebanan', only('Aridia')), null));
