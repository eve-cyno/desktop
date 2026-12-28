// The change line of Build or buy (fixed slot, role=status), its baseline and the nodes a change made unnecessary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import type { FPlan } from '../src/ui/wizard-plan.js';
import { changeLine, goneKeys, totalsOf } from '../src/ui/change.js';

(globalThis as { document: unknown }).document = doc;
const D = 86_400;
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();
const P = (keys: string[], total: bigint | null, end: number, extra: Partial<FPlan> = {}): FPlan => ({
  nodes: keys.map((key) => ({ key })), jobs: [{ id: 'a', end }, { id: 'b', end: end / 2 }], cost: total === null ? null : { total, fees: 0n }, haul: null, ...extra,
}) as unknown as FPlan;
const start = Date.UTC(2026, 11, 21);

test('totalsOf: the plan total with the haul, the last job end and the job count', () => {
  assert.deepEqual(totalsOf(P(['a'], 500n, 3 * D, { haul: { builtIn: 0n, topUp: 7n } as never })), { total: 507n, end: 3 * D, jobs: 2 });
  assert.equal(totalsOf(P([], null, 0)).total, null);
});

test('goneKeys: the keys the first plan has and the second does not', () => {
  assert.equal(goneKeys(P(['a', 'b', 'c'], 1n, 1), P(['a'], 1n, 1)), 2);
  assert.equal(goneKeys(P(['a'], 1n, 1), P(['a', 'z'], 1n, 1)), 0);
});

const line = (o: Record<string, unknown> = {}): El => changeLine({
  label: null, now: { total: 100_000_000_000n, end: 88 * D, jobs: 243 }, was: null, count: 0, gone: 0, start, onUndo: () => undefined, onReset: () => undefined, ...o,
} as never) as unknown as El;

test('idle: the fixed slot says it is Cyno\'s plan and has no Undo or Reset', () => {
  const l = line();
  assert.equal(l.getAttribute('role'), 'status');
  assert.equal(l.getAttribute('data-t'), 'change-line');
  assert.equal(l.getAttribute('aria-live'), 'polite');
  assert.match(text(l), /^Cyno's plan\. Change any row or group/);
  assert.equal(byT(l, 'change-undo').length, 0);
  assert.equal(byT(l, 'change-reset').length, 0);
});

test('KI-54: a figure that reads the same before and after is not shown twice; a small change of You pay shows alone', () => {
  const near = (total: bigint, end: number): string => text(line({ label: 'Longest job', was: { total, end, jobs: 243 }, count: 1 }));
  assert.equal(near(99_990_000_000n, 88 * D + 3_600), 'Longest job · You pay ▲100,000 ISKUndo1 changeReset');
  assert.equal(near(100_000_000_020n, 88 * D), 'Longest job' + 'Undo1 changeReset', 'less than one ISK');
  assert.match(near(100_000_000_000n, 88 * D + 11 * 3_600 + 86_400), /Done in 89 → 88 d/);
});

test('only the date moves: the line prints the dates alone; only the length moves: the length alone', () => {
  const near = (end: number): string => text(line({ label: 'x', was: { total: 100_000_000_000n, end, jobs: 243 }, count: 1 }));
  assert.equal(near(88 * D - 9 * 3_600), 'x · Done 18 Mar 2027 → 19 Mar 2027Undo1 changeReset');
  const hours = text(line({ label: 'x', was: { total: 1n, end: 5 * 3_600, jobs: 1 }, now: { total: 1n, end: 4 * 3_600, jobs: 1 }, count: 1 }));
  assert.match(hours, /^x · Done in 5 h → 4 hUndo/);
});

test('the job count stands once: a label that names the jobs of its change leaves the count of the line out', () => {
  const was = { total: 100_000_000_000n, end: 88 * D, jobs: 239 };
  assert.equal(text(line({ label: 'Longest job: 7 days → 14 days · jobs 239 → 243', saysJobs: true, was, count: 1 })), 'Longest job: 7 days → 14 days · jobs 239 → 243Undo1 changeReset');
  assert.match(text(line({ label: 'Avatar: Buy', was, count: 1 })), /239 → 243 jobs/);
});

test('a change that moved neither the finish nor the jobs says so, and not beside figures that moved', () => {
  const l = (was: object): string => text(line({ label: 'Longest job: 7 days → 14 days', same: true, was, count: 1 }));
  assert.equal(l({ total: 100_000_000_000n, end: 88 * D, jobs: 243 }), 'Longest job: 7 days → 14 days · same finish, same jobsUndo1 changeReset');
  assert.doesNotMatch(l({ total: 100_000_000_000n, end: 90 * D, jobs: 243 }), /same finish/);
  assert.doesNotMatch(l({ total: 100_000_000_000n, end: 88 * D, jobs: 240 }), /same finish/);
});

test('changed: what changed, the totals against the baseline, the jobs, the nodes not needed, Undo, the count and Reset', () => {
  let undo = 0; let reset = 0;
  const l = line({ label: 'Avatar: Buy', was: { total: 96_000_000_000n, end: 90 * D, jobs: 300 }, count: 31, gone: 54, onUndo: () => { undo++; }, onReset: () => { reset++; } });
  const t = text(l);
  assert.match(t, /^Avatar: Buy · You pay 960 M ISK → 1\.00 B ISK/);
  assert.match(t, /\+4\.2 %/);
  assert.match(t, /Done in 90 → 88 d \(21 Mar 2027 → 19 Mar 2027\)/);
  assert.match(t, /300 → 243 jobs/);
  assert.match(t, /54 more not needed/);
  assert.match(t, /31 changes/);
  byT(l, 'change-undo')[0]!.fire('click');
  byT(l, 'change-reset')[0]!.fire('click');
  assert.deepEqual([undo, reset], [1, 1]);
});

test('changed: a cheaper plan marks the delta down, one change is singular, no node gone leaves that part out', () => {
  const t = text(line({ label: 'x', was: { total: 110_000_000_000n, end: 88 * D, jobs: 243 }, count: 1, gone: 0 }));
  assert.match(t, /▼/);
  assert.match(t, /-9\.1 %/);
  assert.match(t, /1 change(?!s)/);
  assert.doesNotMatch(t, /more not needed/);
});

test('the change line rounds first, then chooses the unit', () => {
  const t = text(line({ label: 'x', now: { total: 99_999_999_900n, end: 88 * D, jobs: 243 }, was: { total: 99_999_950n, end: 88 * D, jobs: 243 }, count: 1 }));
  assert.match(t, /You pay 1 M ISK → 1\.00 B ISK/);
});
