import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactCycle, compactNote } from '../src/logic/compact.js';

test('compact cycle texts are the board O4 ones', () => {
  assert.equal(compactCycle('mining', '38 s / 61 s'), '38 / 61 s');
  assert.equal(compactCycle('mining', '77 s / 61 s'), '77 / 61 s');
  assert.equal(compactCycle('mining', '2 m 5 s / 61 s'), '2:05 / 61 s');
  assert.equal(compactCycle('stalled', '2 m 40 s / 61 s'), '2:40');
  assert.equal(compactCycle('stalled', '75 s / 61 s'), '1:15');
  assert.equal(compactCycle('learning', 'learning, 2 of 3'), '2 of 3');
  assert.equal(compactCycle('stopped', 'stopped 4 m ago'), 'stopped');
  assert.equal(compactCycle('full', 'hold full 14 m ago'), 'full');
  assert.equal(compactCycle('nodata', 'silent 10 min'), 'silent');
  assert.equal(compactCycle('nodata', 'no cycle seen'), 'no cycle');
});

test('a text the parser does not know stays as it is', () => {
  assert.equal(compactCycle('mining', 'odd'), 'odd');
  assert.equal(compactCycle('stalled', 'odd'), 'odd');
  assert.equal(compactCycle('learning', 'odd'), 'odd');
});

test('compact hold note drops "min" after hours only', () => {
  assert.equal(compactNote('~2 h 08 min'), '~2 h 08');
  assert.equal(compactNote('~1 h 37 min'), '~1 h 37');
  assert.equal(compactNote('~41 min'), '~41 min');
  for (const s of ['paused', 'held', 'full', 'Hull not set', '–', '']) assert.equal(compactNote(s), s);
});
