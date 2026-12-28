import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORT_URL, sourceLabel, supportSourceOf } from '../src/logic/sources.js';

const LABELS: Array<[string | undefined, string | undefined]> = [
  ['workbench', 'EVE Workbench'],
  ['abysstracker', 'Abyss Tracker'],
  ['gustavmannfred', 'gustavmannfred'],
  ['Fixture Workbench', 'Fixture Workbench'],
  ['Workbench', 'Workbench'],
  ['EVE Workbench', 'EVE Workbench'],
  [' workbench', ' workbench'],
  ['', undefined],
  [undefined, undefined],
];
for (const [key, want] of LABELS) {
  test(`sourceLabel(${JSON.stringify(key)}) is ${JSON.stringify(want)}`, () => {
    assert.equal(sourceLabel(key), want);
  });
}

const GATE: Array<[{ sourceName?: string } | null | undefined, string | null]> = [
  [{ sourceName: 'workbench' }, 'workbench'],
  [{ sourceName: 'abysstracker' }, 'abysstracker'],
  [{}, null],
  [null, null],
  [undefined, null],
  [{ sourceName: '' }, null],
  [{ sourceName: 'Workbench' }, null],
  [{ sourceName: 'EVE Workbench' }, null],
  [{ sourceName: 'Abyss Tracker' }, null],
  [{ sourceName: 'gustavmannfred' }, null],
];
for (const [p, want] of GATE) {
  test(`supportSourceOf(${JSON.stringify(p)}) is ${JSON.stringify(want)}`, () => {
    assert.equal(supportSourceOf(p), want);
  });
}

test('the support address is a plain https URL on eveworkbench.com', () => {
  const url = new URL(SUPPORT_URL);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.host, 'eveworkbench.com');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  assert.equal(url.href, SUPPORT_URL);
});
