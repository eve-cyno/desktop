import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRUNE_AT, pruneCutoff, shouldAskPrune, prunedOf } from '../src/logic/prune.js';
import { pruneWrite } from '../src/store/queries-prune.js';
import { ASK_AGAIN_MS } from '../src/logic/retention.js';

// The prune rules. Pure; the write is checked in i20-prune.test.ts.
const at = (s: string): number => Date.parse(s);

// The cutoff is the exact UTC calendar month. `3 months` before 1 May is 1 Feb (89 days); a pruned closed order of the last day
// can come back with the next orders_history run, which only makes the deleted count slightly high. No 90-day clamp.
test('pruneCutoff: 3 months is the exact calendar month, also when that is 89 days (1 May minus 3 months is 1 Feb)', () => {
  assert.equal(pruneCutoff('3m', at('2026-05-01T00:00:00Z')), at('2026-02-01T00:00:00Z'));
  assert.equal(pruneCutoff('3m', at('2026-05-01T09:30:00Z')), at('2026-02-01T09:30:00Z'));
});

test('pruneCutoff: UTC calendar months back, the day clamped to the month length', () => {
  assert.equal(pruneCutoff('6m', at('2026-08-31T00:00:00Z')), at('2026-02-28T00:00:00Z'));
  assert.equal(pruneCutoff('1y', at('2026-08-31T00:00:00Z')), at('2025-08-31T00:00:00Z'));
  assert.equal(pruneCutoff('3m', at('2026-05-31T12:30:00Z')), at('2026-02-28T12:30:00Z'));
  assert.equal(pruneCutoff('1y', at('2028-02-29T00:00:00Z')), at('2027-02-28T00:00:00Z'));
  assert.equal(pruneCutoff('3m', at('2026-01-15T00:00:00Z')), at('2025-10-15T00:00:00Z'));
  assert.equal(pruneCutoff('6m', at('2024-08-31T00:00:00Z')), at('2024-02-29T00:00:00Z'));
});

test('shouldAskPrune: 80 % or more, and not asked within 7 days', () => {
  const now = 10 * ASK_AGAIN_MS;
  assert.equal(PRUNE_AT, 0.8);
  assert.equal(shouldAskPrune({ bytes: 79.9, quotaBytes: 100 }, null, now), false);
  assert.equal(shouldAskPrune({ bytes: 80, quotaBytes: 100 }, null, now), true);
  assert.equal(shouldAskPrune({ bytes: 100, quotaBytes: 100 }, now - ASK_AGAIN_MS + 1, now), false);
  assert.equal(shouldAskPrune({ bytes: 100, quotaBytes: 100 }, now - ASK_AGAIN_MS, now), true, 'asked again after exactly 7 days');
  assert.equal(shouldAskPrune({ bytes: 5, quotaBytes: 0 }, null, now), false, 'no quota, no question');
});

test('shouldAskPrune (review L3): NaN bytes do not ask; a stored future time counts as now, so it silences for 7 days only', () => {
  const now = 10 * ASK_AGAIN_MS;
  assert.equal(shouldAskPrune({ bytes: NaN, quotaBytes: 100 }, null, now), false, 'NaN is not at 80 %');
  assert.equal(shouldAskPrune({ bytes: 100, quotaBytes: NaN }, null, now), false);
  const future = now + 100 * ASK_AGAIN_MS;
  assert.equal(shouldAskPrune({ bytes: 100, quotaBytes: 100 }, future, now), false, 'a future time is now: just asked');
  // The stored value itself is the caller's to overwrite with `now` once it sees a future time (the page does when it records the ask).
});

test('pruneWrite: named history.prune, six statements in the plan order, never value_point', () => {
  const w = pruneWrite(123);
  assert.equal(w.name, 'history.prune');
  assert.equal(w.statements.length, 6);
  assert.deepEqual(w.statements.map((s: { sql: string }) => /DELETE FROM (\w+)/.exec(s.sql)![1]), ['journal', 'txn', 'market_order', 'industry_job', 'contract_item', 'contract']);
  for (const s of w.statements) { assert.deepEqual(s.params, [123]); assert.ok(!/value_point/.test(s.sql)); }
});

test('prunedOf: the sum of the business rows gone', () => {
  assert.equal(prunedOf([1, 2, 3, 4, 50, 5]), 15, 'the contract item statement (fifth) is not counted');
  assert.equal(prunedOf([]), 0);
});
