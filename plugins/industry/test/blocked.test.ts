// blockedOf names only the nodes the engine could not plan (no job), one entry per node, keyed `typeId:activity`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockedOf } from '../src/ui/wizard-plan.js';

const warn = (code: string, node: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ code, node, typeId: Number(node.split(':')[0]), severity: 'blocking', ...extra });
const job = (typeId: number, activity: number): Record<string, unknown> => ({ id: `${typeId}:${activity}:0`, typeId, activity, seconds: 60, start: 0, end: 60 });

test('blockedOf: a jobless node with a placement code is blocked, with the node key in typeId:activity form', () => {
  const b = blockedOf({ warnings: [warn('supercap_requires_sotiyo', '23773:1')], jobs: [] });
  assert.deepEqual(b.map((x) => [x.typeId, x.node, x.code]), [[23773, '23773:1', 'supercap_requires_sotiyo']]);
});
test('blockedOf: rig_factor_nonpositive and int64_overflow on a node that keeps its job are not blocks', () => {
  const x = { warnings: [warn('rig_factor_nonpositive', '100:1'), warn('int64_overflow', '200:11')], jobs: [job(100, 1), job(200, 11)] };
  assert.deepEqual(blockedOf(x), []);
});
test('blockedOf: the same codes on a node with no job are blocks', () => {
  const x = { warnings: [warn('rig_factor_nonpositive', '100:1'), warn('int64_overflow', '200:11')], jobs: [job(300, 1)] };
  assert.deepEqual(blockedOf(x).map((b) => b.node), ['100:1', '200:11']);
});
test('blockedOf: a warning that names a job is not a block', () => {
  assert.deepEqual(blockedOf({ warnings: [warn('job_limit', '100:1', { jobId: '100:1:0' })], jobs: [] }), []);
});
test('blockedOf: two warnings on one node give one entry; a non-blocking warning gives none', () => {
  const x = { warnings: [warn('reaction_highsec', '100:11'), warn('service_missing', '100:11'), warn('reaction_highsec', '101:11', { severity: 'warning' })], jobs: [] };
  assert.deepEqual(blockedOf(x).map((b) => b.node), ['100:11']);
});
