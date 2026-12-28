// science jobs run at the project's manufacturing facility (plan/input.ts withScienceSites).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withScienceSites } from '../src/plan/input.js';
import { buildPlanCall } from '../src/plan/run.js';

const SCI = ['activity:3', 'activity:4', 'activity:5', 'activity:8'];
const assignOf = (i: Record<string, unknown>): Record<string, string> => (i.assign ?? {}) as Record<string, string>;
const sci = (i: Record<string, unknown>): Record<string, string | undefined> => Object.fromEntries(SCI.map((k) => [k, assignOf(i)[k]]));

test('withScienceSites: activity:1 alone gives all four science keys that profile', () => {
  const out = withScienceSites({ targets: [], assign: { 'activity:1': 'home' } });
  assert.deepEqual(sci(out), { 'activity:3': 'home', 'activity:4': 'home', 'activity:5': 'home', 'activity:8': 'home' });
  assert.equal(assignOf(out)['activity:1'], 'home');
});

test('withScienceSites: the profile with most manufacturing selectors wins', () => {
  const out = withScienceSites({ assign: { 'group:1': 'A', 'group:2': 'B', 'group:3': 'A', 'group:4': 'A' } });
  assert.equal(assignOf(out)['activity:5'], 'A');
});

test('withScienceSites: a tie goes to the profile met first in key order', () => {
  assert.equal(assignOf(withScienceSites({ assign: { 'group:1': 'A', 'group:2': 'B' } }))['activity:8'], 'A');
  assert.equal(assignOf(withScienceSites({ assign: { 'group:2': 'B', 'group:1': 'A' } }))['activity:8'], 'B');
});

test('withScienceSites: an existing science selector stays, the others get the majority', () => {
  const out = withScienceSites({ assign: { 'group:1': 'A', 'group:2': 'A', 'activity:8': 'B' } });
  assert.deepEqual(sci(out), { 'activity:3': 'A', 'activity:4': 'A', 'activity:5': 'A', 'activity:8': 'B' });
});

test('withScienceSites: activity:11 and node: selectors do not count', () => {
  const out = withScienceSites({ assign: { 'activity:11': 'R', 'node:5:1': 'N', 'group:1': 'A' } });
  assert.equal(assignOf(out)['activity:5'], 'A');
});

test('withScienceSites: a top-level manufacturing, only reactions, or no assign returns the input unchanged', () => {
  const m = { manufacturing: { structureTypeId: 0 }, assign: { 'group:1': 'A' } };
  assert.equal(withScienceSites(m), m);
  const r = { assign: { 'activity:11': 'R' } };
  assert.equal(withScienceSites(r), r);
  const n = { targets: [] };
  assert.equal(withScienceSites(n), n);
});

test('withScienceSites: neither the argument nor its assign is mutated', () => {
  const input = { targets: [{ typeId: 1 }], assign: { 'group:1': 'A', 'group:2': 'B', 'group:3': 'A' } };
  const before = structuredClone(input);
  const out = withScienceSites(input);
  assert.deepEqual(input, before);
  assert.equal(out.assign !== input.assign, true, 'a new assign object');
});

test('buildPlanCall: group picks put the science keys into params.assign and leave the input alone', () => {
  const input = { targets: [{ typeId: 2048, quantity: 1, goal: 'build' }], assign: { 'group:1': 'home' } };
  const before = structuredClone(input);
  const { params } = buildPlanCall(input, { now: 0, skills: {} } as never);
  assert.deepEqual(sci(params as Record<string, unknown>), { 'activity:3': 'home', 'activity:4': 'home', 'activity:5': 'home', 'activity:8': 'home' });
  assert.deepEqual(input, before);
});
