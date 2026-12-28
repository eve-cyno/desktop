// The shared project total (project/total.ts): which reactions need a formula, and when the total is unknown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formulasOf, projectTotal, storable } from '../src/project/total.js';
import type { Live } from '../src/plan/snapshots.js';
import { ZERO_SKILLS } from '../src/ui/wizard-steps.js';

const live: Live = { now: 0, skills: ZERO_SKILLS };
const F = 46166;
const node = (over: Record<string, unknown> = {}) => ({ key: '16671:11', typeId: 16671, kind: 'reaction', activity: 11, demand: 100, stock: 0, runs: 1, blueprint: { typeId: F, source: 'default' }, ...over });
const answer = (nodes: unknown[], jobs: unknown[] = [], totals: unknown = { incomplete: false, cost: { total: 500 } }) => ({ nodes, jobs, buyList: [], totals });

test('formulasOf: only a reaction the plan runs; the job names the formula where the node does not', () => {
  assert.deepEqual(formulasOf(answer([node()])), [{ typeId: F, nodes: ['16671:11'] }]);
  assert.deepEqual(formulasOf(answer([node({ runs: 0, stock: 100 })])), [], 'stock covers it');
  assert.deepEqual(formulasOf(answer([node({ runs: undefined, stock: 100 })])), [], 'covered, no runs named');
  assert.deepEqual(formulasOf(answer([node({ demand: 0 })])), [], 'nobody needs it');
  assert.deepEqual(formulasOf(answer([node({ activity: 0 })])), [], 'bought');
  assert.deepEqual(formulasOf(answer([node({ blueprint: undefined })], [{ id: '16671:11:1', blueprintTypeId: F }])), [{ typeId: F, nodes: ['16671:11'] }]);
  assert.equal(formulasOf(answer([node({ blueprint: undefined })])), null, 'a formula nobody names is not known');
});

test('projectTotal: unknown when nobody asked who owns the formula of a running reaction, or the engine cost is incomplete', () => {
  assert.equal(projectTotal(answer([node()]), live, {}, null), null);
  assert.equal(projectTotal(answer([node({ runs: 0, stock: 100 })]), live, {}, null), 500n, 'no reaction runs, so no question');
  assert.equal(projectTotal(answer([node()]), live, {}, []), 500n, 'all owned');
  assert.equal(projectTotal(answer([node()]), live, {}, [{ typeId: F, nodes: ['16671:11'] }]), 500n, 'a formula with no price adds nothing, as in Build or buy');
  assert.equal(projectTotal(answer([], [], { incomplete: true, cost: { total: 500 } }), live, {}, []), null);
  assert.equal(storable(10n ** 19n), null);
});
