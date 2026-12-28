// The slot timeline of the Review page (board frames slotsPilot and slotsItem) on the fake DOM, both groupings from one plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { slotLaneView, packSlots } from '../src/ui/slot-lane.js';
import type { FJob, FPlan } from '../src/ui/wizard-plan.js';

(globalThis as { document: unknown }).document = doc;
const D = 86_400;
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();
const NOW = Date.UTC(2026, 11, 21);
const job = (typeId: number, activity: number, start: number, end: number, stage: FJob['stage'], characterId?: number, member?: string, node?: string): FJob =>
  ({ typeId, activity, seconds: end - start, start, end, stage, node: node ?? `${typeId}:${activity}`, ...(characterId === undefined ? {} : { characterId }), ...(member === undefined ? {} : { member }) });
const slots = (manufacturing: number, reactions = 0) => ({ manufacturing, science: 0, reactions });
const pilots = [{ id: 11, name: 'Pilot A', slots: slots(2, 1) }, { id: 12, name: 'Pilot B', slots: slots(1) }];
const plan = (jobs: FJob[]): FPlan => ({ jobs, criticalPath: [], nodes: [], assignment: {} }) as unknown as FPlan;
const names = new Map([[1, 'Carbide'], [2, 'Engine'], [3, 'Avatar']]);
// A reaction (Pilot A, 0-10 d), two engine jobs in parallel (Pilot A and B, 10-60 d), the hull (Pilot A, 60-88 d).
const jobs = [job(1, 11, 0, 10 * D, 'reactions', 11, 'Pilot A'), job(2, 1, 10 * D, 60 * D, 'components', 11, 'Pilot A'), job(2, 1, 10 * D, 60 * D, 'components', 12, 'Pilot B'), job(3, 1, 60 * D, 88 * D, 'hull-assembly', 11, 'Pilot A')];
const view = (by: 'pilot' | 'item', p = plan(jobs), ps = pilots, onBy?: (b: 'pilot' | 'item') => void): El => slotLaneView({ plan: p, names, pilots: ps, now: NOW, by, ...(onBy === undefined ? {} : { onBy }) }) as unknown as El;
const pressed = (v: El): string[] => ['slots-by-pilot', 'slots-by-item'].map((t) => byT(v, t)[0]!.getAttribute('aria-pressed')!);

test('packSlots: jobs that overlap take separate rows, jobs that follow one another share one', () => {
  assert.deepEqual(packSlots([{ start: 0, end: 10 }, { start: 5, end: 8 }, { start: 10, end: 20 }]), [0, 1, 0]);
  assert.deepEqual(packSlots([]), []);
});

test('slots by pilot: the section, the toggle with By pilot pressed, the axis and one labelled group per pilot with its slot rows', () => {
  const v = view('pilot');
  assert.equal(v.getAttribute('data-t'), 'time-lane');
  assert.deepEqual(pressed(v), ['true', 'false']);
  assert.equal(text(byT(v, 'slots-by-pilot')[0]!), 'By pilot');
  const axis = v.querySelectorAll('[class="in-track in-axis"]')[0]!;
  assert.match(text(axis), /day 1/);
  assert.match(text(axis), /88 d · 19 Mar 2027/);
  const labels = v.querySelectorAll('[class="in-slotl"]');
  assert.deepEqual(labels.map(text), ['Pilot A · 3 slots', 'Pilot B · 1 slot']);
  assert.equal(labels[0]!.getAttribute('style'), 'grid-row:span 3');
  assert.equal(v.querySelectorAll('[class="in-slot"]').length, 4);
});

test('slots by pilot: every job is one bar with its stage, the hull marked fuel and the others rcf, placed from its start and end', () => {
  const v = view('pilot');
  const bars = byT(v, 'lane-bar');
  assert.equal(bars.length, 4);
  const rx = bars.find((b) => b.getAttribute('data-v') === 'reactions')!;
  assert.equal(rx.getAttribute('data-k'), 'rcf');
  assert.equal(rx.getAttribute('style'), 'left:0.00%;width:11.11%');
  const hull = bars.find((b) => b.getAttribute('data-v') === 'hull-assembly')!;
  assert.equal(hull.getAttribute('data-k'), 'fuel');
  assert.equal(hull.getAttribute('title'), 'Avatar · 28 d');
  // Pilot B's one slot holds one bar; the two engine jobs are in different pilots' rows.
  const rowB = v.querySelectorAll('[class="in-slot"]')[3]!;
  assert.equal(byT(rowB, 'lane-bar').length, 1);
});

test('slots by item: one row per kind of work with a bar per item, the hull row named by its item; same plan, same data', () => {
  const v = view('item');
  assert.deepEqual(pressed(v), ['false', 'true']);
  assert.deepEqual(v.querySelectorAll('[class="in-slotl"]').map(text), ['Reactions', 'Components', 'Avatar']);
  const bars = byT(v, 'lane-bar');
  assert.deepEqual(bars.map((b) => b.getAttribute('data-v')), ['reactions', 'components', 'hull-assembly']);
  assert.equal(bars[1]!.getAttribute('style'), 'left:11.11%;width:55.56%');
  assert.equal(bars[1]!.getAttribute('title'), 'Engine · 2 jobs · 50 d');
});

test('slots by item: a plan without reaction jobs says so in the Reactions row', () => {
  const v = view('item', plan(jobs.slice(1)));
  const empty = v.querySelectorAll('[class="in-empty"]');
  assert.equal(text(empty[0]!), 'Bought, no reaction jobs');
});

test('the toggle switches the grouping in place, flips aria-pressed and tells the caller', () => {
  const seen: string[] = [];
  const v = view('pilot', plan(jobs), pilots, (b) => seen.push(b));
  byT(v, 'slots-by-item')[0]!.fire('click');
  assert.deepEqual(seen, ['item']);
  assert.deepEqual(pressed(v), ['false', 'true']);
  assert.deepEqual(v.querySelectorAll('[class="in-slotl"]').map(text), ['Reactions', 'Components', 'Avatar']);
  byT(v, 'slots-by-pilot')[0]!.fire('click');
  assert.deepEqual(pressed(v), ['true', 'false']);
  assert.equal(v.querySelectorAll('[class="in-slotl"]').length, 2);
});

test('no assignment and one pilot: every job sits with that pilot, no pilot is invented', () => {
  const free = jobs.map((j) => { const { characterId: _c, member: _m, ...rest } = j; return rest as FJob; });
  const v = view('pilot', plan(free), [pilots[0]!]);
  assert.deepEqual(v.querySelectorAll('[class="in-slotl"]').map(text), ['Pilot A · 3 slots']);
  assert.equal(byT(v, 'lane-bar').length, 4);
});

test('no assignment and no pilot read: the rows are the slots the jobs need, named for no pilot', () => {
  const free = jobs.map((j) => { const { characterId: _c, member: _m, ...rest } = j; return rest as FJob; });
  const v = view('pilot', plan(free), []);
  const labels = v.querySelectorAll('[class="in-slotl"]').map(text);
  assert.equal(labels.length, 1);
  assert.match(labels[0]!, /^Your jobs · \d+ slots?$/);
});

test('a plan without jobs shows a note instead of an axis', () => {
  const v = view('pilot', plan([]));
  assert.match(text(v), /No jobs in this plan/);
  assert.equal(byT(v, 'lane-bar').length, 0);
});
