// Finish sooner re-plans with the date-setting chain bought and reports the finish and the cost it changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import type { FPlan } from '../src/ui/wizard-plan.js';
import { chainKeys, finishSooner, soonerView } from '../src/ui/sooner.js';

(globalThis as { document: unknown }).document = doc;
const D = 86_400;
const mk = (end: number, total: bigint): FPlan => ({
  nodes: [
    { key: 'hull', typeId: 3, kind: 'manufacturing', activity: 1, depth: 0, demand: 1, stock: 0, buildCost: 1n, buyCost: null },
    { key: 'cap', typeId: 2, kind: 'manufacturing', activity: 1, depth: 1, demand: 1, stock: 0, buildCost: 1n, buyCost: 5n },
    { key: 'rea', typeId: 4, kind: 'reaction', activity: 11, depth: 2, demand: 1, stock: 0, buildCost: 1n, buyCost: 5n },
    { key: 'buyme', typeId: 5, kind: 'leaf', activity: 0, depth: 2, demand: 1, stock: 0, buildCost: null, buyCost: 5n },
  ],
  jobs: [
    { id: 'j1', node: 'rea', typeId: 4, activity: 11, seconds: 30 * D, start: 0, end: Math.min(30 * D, end) },
    { id: 'j2', node: 'cap', typeId: 2, activity: 1, seconds: 20 * D, start: 30 * D, end: Math.min(50 * D, end) },
    { id: 'j3', node: 'hull', typeId: 3, activity: 1, seconds: 10 * D, start: 50 * D, end },
    { id: 'j4', node: 'buyme', typeId: 5, activity: 0, seconds: 1, start: 0, end: 1 },
  ],
  criticalPath: ['j1', 'j2', 'j3', 'j9'], cost: { total, fees: 0n }, haul: null,
}) as unknown as FPlan;

test('chainKeys: the nodes of the critical path, the final item and bought nodes left out, each once, in chain order', () => {
  assert.deepEqual(chainKeys(mk(60 * D, 10n)), ['rea', 'cap']);
});

test('finishSooner: re-plans once with the chain bought and returns the finish and cost delta', async () => {
  const base = mk(60 * D, 1000n);
  const calls: string[][] = [];
  const r = await finishSooner(base, (keys) => { calls.push([...keys]); return Promise.resolve(mk(25 * D, 1300n)); });
  assert.deepEqual(calls, [['rea', 'cap']]);
  assert.deepEqual({ keys: r!.keys, dEnd: r!.dEnd, dCost: r!.dCost }, { keys: ['rea', 'cap'], dEnd: -35 * D, dCost: 300n });
});

test('finishSooner: nothing to buy on the chain, or a plan that is not faster, offers nothing', async () => {
  const none = { ...mk(60 * D, 1n), criticalPath: [] } as FPlan;
  assert.equal(await finishSooner(none, () => Promise.reject(new Error('no'))), null);
  assert.equal(await finishSooner(mk(60 * D, 1n), () => Promise.resolve(mk(60 * D, 2n))), null);
});

test('soonerView: shows the finish and cost deltas and applies the chain', () => {
  let applied: string[] | null = null;
  const v = soonerView({ sooner: { keys: ['rea', 'cap'], plan: mk(25 * D, 1300n), dEnd: -35 * D, dCost: 300n }, baseTotal: 1000n, onApply: (k) => { applied = k; } }) as unknown as El;
  const t = v.textContent.replace(/\s+/g, ' ');
  assert.match(t, /Finish sooner/);
  assert.match(t, /35 d sooner/);
  assert.match(t, /2 items/);
  v.querySelectorAll('[class="in-btn"]')[0]!.fire('click');
  assert.deepEqual(applied, ['rea', 'cap']);
});
