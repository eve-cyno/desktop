import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApplyGate } from '../src/app/applygate.js';

test('a change rings; the same place twice does nothing; a move rings again', () => {
  const g = new ApplyGate();
  assert.equal(g.observe(1, 5), 'ring');
  assert.equal(g.observe(1, 5), 'skip');
  assert.equal(g.observe(1, 6), 'ring');
});
test('the first apply after a restore is quiet, the next change rings', () => {
  const g = new ApplyGate(); g.restore();
  assert.equal(g.observe(1, 5), 'quiet');
  assert.equal(g.observe(1, 5), 'skip');
  assert.equal(g.observe(1, 6), 'ring');
});
test('a pick after a restore rings, and so does Re-centre', () => {
  const g = new ApplyGate(); g.restore(); g.reset();
  assert.equal(g.observe(2, 7), 'ring');
  g.restore(); g.recenter(2, 7);
  assert.equal(g.observe(2, 8), 'ring');
  g.recenter(2, 9);
  assert.equal(g.observe(2, 9), 'skip');
});
test('an answer that moved nothing uses up the restore quiet: the next jump rings', () => {
  const g = new ApplyGate(); g.restore(); g.answered();
  assert.equal(g.observe(1, 5), 'ring');
});
