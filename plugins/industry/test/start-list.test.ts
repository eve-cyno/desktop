// The copyable start list of the Review page (board frame startList) on the fake DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { startLines, startText, startListView, nextAfter } from '../src/ui/start-list.js';
import type { FJob, FPlan } from '../src/ui/wizard-plan.js';

(globalThis as { document: unknown }).document = doc;
const D = 86_400;
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();

const job = (typeId: number, activity: number, start: number, seconds: number, characterId?: number, member?: string): FJob =>
  ({ typeId, activity, seconds, start, end: start + seconds, stage: 'components', ...(characterId === undefined ? {} : { characterId }), ...(member === undefined ? {} : { member }) });
const plan = (jobs: FJob[]): FPlan => ({ jobs, criticalPath: [], nodes: [], assignment: {} }) as unknown as FPlan;
const names = new Map([[1, 'Carbon Fiber'], [2, 'Engine'], [3, 'Avatar']]);
const pilots = [{ id: 11, name: 'Pilot A' }, { id: 12, name: 'Pilot B' }];
// Pilot A: ten fibre jobs at day 0, one more at day 21; Pilot B: an engine at day 0 and one at day 3.
const two = plan([
  ...Array.from({ length: 10 }, () => job(1, 1, 0, 21 * D, 11, 'Pilot A')),
  job(3, 1, 21 * D, 28 * D, 11, 'Pilot A'),
  job(2, 1, 3 * D, 5 * 3_600, 12, 'Pilot B'),
  job(2, 1, 0, 5 * 3_600, 12, 'Pilot B'),
]);

test('start list: one line per pilot, day and item, jobs of the same item and length counted, sorted by day then pilot then item', () => {
  assert.deepEqual(startText(startLines(two, names, pilots)), [
    'Day 0 · Pilot A · install Carbon Fiber × 10 jobs of 21 d',
    'Day 0 · Pilot B · install Engine × 1 job of 5 h',
    'Day 3 · Pilot B · install Engine × 1 job of 5 h',
    'Day 21 · Pilot A · install Avatar × 1 job of 28 d',
  ]);
});

test('start list: a job of the same item at the same day but another length is its own line', () => {
  const p = plan([job(1, 1, 0, 2 * D, 11), job(1, 1, 0, 3 * D, 11)]);
  assert.deepEqual(startText(startLines(p, names, pilots)), ['Day 0 · Pilot A · install Carbon Fiber × 1 job of 2 d', 'Day 0 · Pilot A · install Carbon Fiber × 1 job of 3 d']);
});

test('start list: the member the engine named is used when the pilot is not in the list; no pilot at all names none', () => {
  const p = plan([job(1, 1, 0, 2 * D, 99, 'Character 99')]);
  assert.deepEqual(startText(startLines(p, names, pilots)), ['Day 0 · Character 99 · install Carbon Fiber × 1 job of 2 d']);
});

test('start list: no assignment and one pilot names that pilot; no assignment and no pilot names nobody', () => {
  const p = plan([job(1, 1, 0, 2 * D), job(1, 1, 0, 2 * D)]);
  assert.deepEqual(startText(startLines(p, names, [pilots[0]!])), ['Day 0 · Pilot A · install Carbon Fiber × 2 jobs of 2 d']);
  assert.deepEqual(startText(startLines(p, names, [])), ['Day 0 · install Carbon Fiber × 2 jobs of 2 d']);
});

test('start list: the view shows the lines, and Copy as text copies exactly the shown text', () => {
  const got: string[] = [];
  const v = startListView({ plan: two, names, pilots, copy: (t) => { got.push(t); return true; } }) as unknown as El;
  assert.equal(v.getAttribute('data-t'), 'start-list');
  const shown = v.querySelectorAll('[class="in-tl"]').map(text).filter((t) => t.startsWith('Day '));
  assert.equal(shown.length, 2);
  byT(v, 'start-copy')[0]!.fire('click');
  assert.deepEqual(got, [shown.join('\n')]);
  assert.equal(byT(v, 'toast').length, 1);
  assert.equal(byT(v, 'copy-fallback').length, 0);
});

test('start list: when the copy is refused a read-only field holds the same text and Close removes it', () => {
  const v = startListView({ plan: two, names, pilots, copy: () => false }) as unknown as El;
  const shown = v.querySelectorAll('[class="in-tl"]').map(text).filter((t) => t.startsWith('Day '));
  byT(v, 'start-copy')[0]!.fire('click');
  const box = byT(v, 'copy-fallback');
  assert.equal(box.length, 1);
  assert.equal(byT(v, 'copy-field')[0]!.value, shown.join('\n'));
  assert.equal(byT(v, 'toast').length, 0);
  byT(v, 'copy-close')[0]!.fire('click');
  assert.equal(byT(v, 'copy-fallback').length, 0);
});

test('start list: a plan without jobs says so and has no copy button', () => {
  const v = startListView({ plan: plan([]), names, pilots, copy: () => true }) as unknown as El;
  assert.equal(byT(v, 'start-copy').length, 0);
  assert.match(text(v), /No jobs to install/);
});

test('start list: h4 "2 · Install the first jobs", the first start day only, the Next line and the footer', () => {
  const v = startListView({ plan: two, names, pilots, copy: () => true }) as unknown as El;
  assert.match(text(v.querySelector('[class="in-step"]')!.kids[0]!), /^2 · Install the first jobs/);
  const lines = v.querySelectorAll('[class="in-tl"]').map(text);
  assert.deepEqual(lines.slice(0, 2), ['Day 0 · Pilot A · install Carbon Fiber × 10 jobs of 21 d', 'Day 0 · Pilot B · install Engine × 1 job of 5 h']);
  assert.equal(lines[2], 'The project keeps this plan; Cyno tells you when a step is due.');
  const next = v.querySelectorAll('[class="in-next"]');
  assert.equal(next.length, 1);
  assert.match(text(next[0]!), /^Next Day 3: 1 job finish, 2 more to install\.$/);
});

test('start list: nextAfter is null when every job starts on the first day', () => {
  assert.equal(nextAfter(plan([job(1, 1, 0, D), job(2, 1, 0, D)])), null);
  assert.deepEqual(nextAfter(two), { day: 3, finish: 1, more: 2 });
});

/** Records how the refused copy's field is brought to the player, and restores the fake DOM's methods. */
async function focusCalls(press: () => Promise<void> | void): Promise<unknown[][]> {
  const calls: unknown[][] = [];
  const proto = Object.getPrototypeOf(doc.createElement('textarea')) as { focus(o?: unknown): void; scrollIntoView(o?: unknown): void; select?: () => void };
  const saved = { focus: proto.focus, scroll: proto.scrollIntoView, select: proto.select };
  proto.focus = function (this: El, o?: unknown): void { calls.push([this.getAttribute('data-t'), 'focus', o]); };
  proto.scrollIntoView = function (this: El, o?: unknown): void { calls.push([this.getAttribute('data-t'), 'scroll', o]); };
  proto.select = () => undefined;
  try { await press(); await new Promise((r) => setTimeout(r, 0)); }
  finally { proto.focus = saved.focus; proto.scrollIntoView = saved.scroll; proto.select = saved.select; }
  return calls;
}
const NO_JUMP = [['copy-field', 'focus', { preventScroll: true }], ['copy-field', 'scroll', { block: 'nearest' }]];

test('start list: a refused copy focuses the field without a jump, then scrolls it into view', { timeout: 30_000 }, async () => {
  const v = startListView({ plan: two, names, pilots, copy: () => false }) as unknown as El;
  assert.deepEqual(await focusCalls(() => { byT(v, 'start-copy')[0]!.fire('click'); }), NO_JUMP);
});

test('KI-44(5): a job that starts after an invention is listed after it', () => {
  // Copy 0 to 30 min, invention 30 min to 1 h 30, then the job that builds from it (Carbon Fiber, which sorts before "invent Avatar" by name only if the start is ignored).
  const p = plan([job(1, 1, 5_400, 2 * D, 11, 'Pilot A'), job(3, 8, 1_800, 3_600, 11, 'Pilot A'), job(3, 5, 0, 1_800, 11, 'Pilot A')]);
  assert.deepEqual(startText(startLines(p, names, pilots)), [
    'Day 0 · Pilot A · install Avatar × 1 job of 30 min',
    'Day 0 · Pilot A · invent Avatar × 1 job of 1 h',
    'Day 0 · Pilot A · install Carbon Fiber × 1 job of 2 d',
  ]);
});

test('KI-44(5): an invention reads "invent <blueprint>" and comes after the copy job of its day', () => {
  const p = plan([job(3, 8, 0, 3_600, 11, 'Pilot A'), job(3, 5, 0, 1_800, 11, 'Pilot A'), job(1, 1, 0, 2 * D, 12, 'Pilot B')]);
  assert.deepEqual(startText(startLines(p, names, pilots)), [
    'Day 0 · Pilot A · install Avatar × 1 job of 30 min',
    'Day 0 · Pilot A · invent Avatar × 1 job of 1 h',
    'Day 0 · Pilot B · install Carbon Fiber × 1 job of 2 d',
  ]);
});

test('start list: within a day each pilot\'s lines stand together, pilots by their first start, copies before inventions before what is built from them', () => {
  const H = 3_600;
  const three = [...pilots, { id: 13, name: 'Pilot C' }];
  const p = plan([
    job(3, 1, 9 * H, H, 11), job(1, 1, 2 * H, H, 11),
    job(2, 1, 0, H, 13), job(2, 8, 0, H, 13), job(2, 5, 0, H, 13), job(1, 1, 8 * H, H, 13),
    job(1, 1, H, H, 12), job(3, 1, 10 * H, H, 12),
    job(1, 1, D, H, 11), job(1, 1, D + H, H, 13),
  ]);
  assert.deepEqual(startLines(p, names, three).map((l) => [l.day, l.pilot, l.activity, l.name, l.start / H]), [
    [0, 'Pilot C', 5, 'Engine', 0], [0, 'Pilot C', 8, 'Engine', 0], [0, 'Pilot C', 1, 'Engine', 0], [0, 'Pilot C', 1, 'Carbon Fiber', 8],
    [0, 'Pilot B', 1, 'Carbon Fiber', 1], [0, 'Pilot B', 1, 'Avatar', 10],
    [0, 'Pilot A', 1, 'Carbon Fiber', 2], [0, 'Pilot A', 1, 'Avatar', 9],
    [1, 'Pilot A', 1, 'Carbon Fiber', 24], [1, 'Pilot C', 1, 'Carbon Fiber', 25],
  ]);
});
