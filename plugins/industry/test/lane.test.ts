// The one time lane of Build or buy (board frame of the lane) on the fake DOM, and the plan read that feeds it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { laneView as view } from '../src/ui/lane.js';
import type { LaneOpts } from '../src/ui/lane.js';
import { read } from '../src/ui/wizard-plan.js';
import type { FJob, FPlan } from '../src/ui/wizard-plan.js';

(globalThis as { document: unknown }).document = doc;
const D = 86_400;
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();
const rows = (root: El): El[] => root.querySelectorAll('[class="in-lrow"]');
const rowNamed = (root: El, label: string): El => { const r = rows(root).find((x) => text(x).startsWith(label)); assert.ok(r, `row ${label}`); return r!; };

const job = (id: string, node: string, typeId: number, activity: number, start: number, end: number): FJob =>
  ({ id, node, typeId, activity, seconds: end - start, start, end, stage: activity === 11 ? 'reactions' : 'hull-assembly' });
// A reaction (days 0-10), a component (10-60, two jobs), the hull (60-88); the engine's chain is reaction, component job 2, hull.
const jobs = [job('1:11:0', 'rx', 1, 11, 0, 10 * D), job('2:1:0', 'cap', 2, 1, 10 * D, 30 * D), job('2:1:1', 'cap', 2, 1, 30 * D, 60 * D), job('3:1:0', 'hull', 3, 1, 60 * D, 88 * D)];
const node = (key: string, typeId: number, depth: number, activity: number) => ({ key, typeId, kind: 'manufacturing', activity, depth, demand: 1, stock: 0, buildCost: null, buyCost: null });
const plan = (js: FJob[], criticalPath: string[]): FPlan =>
  ({ jobs: js, criticalPath, nodes: [node('hull', 3, 0, 1), node('cap', 2, 1, 1), node('rx', 1, 2, 11), node('bought', 4, 1, 0)] }) as unknown as FPlan;
const names = new Map([[1, 'Carbide'], [2, 'Engine'], [3, 'Avatar'], [4, 'Isogen']]);
const NOW = Date.UTC(2026, 11, 21);
const lane = (o: Partial<LaneOpts> = {}): El => view({ plan: plan(jobs, ['1:11:0', '2:1:1', '3:1:0']), names, now: NOW, selected: null, was: null, open: new Set<string>(), onSelect: () => undefined, ...o }) as unknown as El;

test('lane: one section with an axis of today, the end length and its date, and a labelled bar per item', () => {
  const l = lane();
  assert.equal(l.getAttribute('data-t'), 'time-lane');
  const axis = rowNamed(l, 'Time');
  assert.match(text(axis), /today/);
  assert.match(text(axis), /88 d · 19 Mar 2027/);
  assert.equal(byT(l, 'lane-bar').filter((b) => b.getAttribute('data-k') === 'hull').length >= 1, true);
  const rx = byT(rowNamed(l, 'Reactions · 1 job'), 'lane-bar')[0]!;
  assert.equal(rx.getAttribute('data-k'), 'rx');
  assert.equal(text(rx), 'Carbide · 10 d');
  assert.equal(rx.getAttribute('style'), '--l:0.00;--w:11.11;--n:14');
  assert.equal(text(byT(rowNamed(l, 'Manufacturing · 3 jobs'), 'lane-bar').find((b) => b.getAttribute('data-v') === 'cap')!), 'Engine · 50 d');
});

test('lane: the nodes of the critical path are marked as the ones that set the date; the others are not', () => {
  const l = lane({ plan: plan(jobs, ['1:11:0', '2:1:1', '3:1:0']) });
  const chain = byT(rowNamed(l, 'Sets the date'), 'lane-bar');
  assert.deepEqual(chain.map((b) => b.getAttribute('data-v')), ['rx', 'cap', 'hull']);
  assert.ok(chain.every((b) => b.getAttribute('data-crit') === '1'));
  const off = lane({ plan: plan(jobs, ['3:1:0']) });
  assert.deepEqual(byT(rowNamed(off, 'Sets the date'), 'lane-bar').map((b) => b.getAttribute('data-v')), ['hull']);
  assert.equal(byT(rowNamed(off, 'Reactions'), 'lane-bar')[0]!.getAttribute('data-crit'), null);
  assert.equal(byT(rowNamed(off, 'Manufacturing'), 'lane-bar').find((b) => b.getAttribute('data-v') === 'hull')!.getAttribute('data-crit'), '1');
});

test('lane: a bar click hands its row key out; the selected row lights it and shows its jobs one by one', () => {
  const picked: string[] = [];
  const l = lane({ onSelect: (k) => picked.push(k) });
  byT(rowNamed(l, 'Manufacturing'), 'lane-bar').find((b) => b.getAttribute('data-v') === 'cap')!.fire('click');
  assert.deepEqual(picked, ['cap']);
  assert.ok(byT(l, 'lane-bar').every((b) => b.getAttribute('aria-pressed') === 'false'), 'nothing is selected before the caller says so');
  const s = lane({ selected: 'cap' });
  assert.ok(byT(rowNamed(s, 'Manufacturing'), 'lane-bar').find((b) => b.getAttribute('data-v') === 'cap')!.getAttribute('aria-pressed') === 'true');
  const mine = byT(rowNamed(s, 'Engine · 2 jobs'), 'lane-bar');
  assert.equal(mine.length, 2);
  assert.ok(mine.every((b) => b.getAttribute('aria-pressed') === 'true'));
});

test('lane: a selected row that is bought says it has no jobs on the lane', () => {
  const s = lane({ selected: 'bought' });
  assert.equal(text(s.querySelectorAll('[class="in-note"]')[0]!), 'Isogen is bought, so it has no jobs on the lane.');
  assert.equal(lane({ selected: 'cap' }).querySelectorAll('[class="in-note"]').length, 0);
});

test('lane: the previous drawn plan end reads "was N d" beside Time, only when it differs', () => {
  assert.equal(text(rowNamed(lane({ was: 100 * D }), 'Time').querySelectorAll('[class="in-was"]')[0]!), 'was 100 d');
  assert.equal(rowNamed(lane({ was: 88 * D }), 'Time').querySelectorAll('[class="in-was"]').length, 0);
  assert.equal(rowNamed(lane(), 'Time').querySelectorAll('[class="in-was"]').length, 0);
});

test('lane: a plan without jobs shows the empty state, not an axis', () => {
  const l = lane({ plan: plan([], []) });
  assert.equal(text(l.querySelectorAll('[class="in-empty"]')[0]!), 'No jobs in this plan: everything is bought or in stock.');
  assert.equal(byT(l, 'lane-bar').length, 0);
});

// A group with more than 4 bars starts closed, as one line with a strip.
const many = (n: number, activity: number): FJob[] => Array.from({ length: n }, (_, i) => job(`${10 + i}:${activity}:0`, `n${i}`, 10 + i, activity, i * D, (i + 1) * D));
const expander = (row: El): El | null => row.querySelector('[class="in-btn in-xp"]');
const strip = (row: El): string[] => row.querySelectorAll('[class="in-track"]')[0]!.kids.map((k) => `${k.tag} ${k.getAttribute('data-k')} ${k.getAttribute('aria-hidden')} ${k.getAttribute('style')}`);

test('lane: a group with 4 bars shows them with no expander; one with 5 starts closed as a strip', () => {
  const four = rowNamed(lane({ plan: plan(many(4, 11), []) }), 'Reactions · 4 jobs');
  assert.equal(expander(four), null);
  assert.equal(byT(four, 'lane-bar').length, 4);
  const five = rowNamed(lane({ plan: plan(many(5, 11), []) }), '▸Reactions · 5 jobs');
  const x = expander(five)!;
  assert.equal(x.getAttribute('type'), 'button');
  assert.equal(x.getAttribute('aria-expanded'), 'false');
  assert.equal(x.getAttribute('aria-label'), 'Show items of Reactions');
  assert.equal(x.getAttribute('data-t'), null);
  assert.equal(byT(five, 'lane-bar').length, 0);
});

test('lane: the row that sets the date never has an expander', () => {
  const js = many(6, 1);
  const chain = rowNamed(lane({ plan: plan(js, js.map((j) => j.id!)) }), 'Sets the date');
  assert.equal(expander(chain), null);
  assert.equal(byT(chain, 'lane-bar').length, 6);
});

test('lane: the strip joins job spans that touch or overlap, per kind, and draws the hull last', () => {
  // Five nodes of manufacturing: components at days 0-10, 10-20 (touching), 5-8 (inside) and 40-50; the hull at 45-100, over the last one.
  const js = [job('a', 'cap', 2, 1, 0, 10 * D), job('b', 'n1', 11, 1, 10 * D, 20 * D), job('c', 'n2', 12, 1, 5 * D, 8 * D),
    job('d', 'n3', 13, 1, 40 * D, 50 * D), job('e', 'hull', 3, 1, 45 * D, 100 * D)];
  const r = rowNamed(lane({ plan: plan(js, []) }), '▸Manufacturing · 5 jobs');
  assert.deepEqual(strip(r), ['i cap true --l:0.00;--w:19.61', 'i cap true --l:39.22;--w:9.80', 'i hull true --l:44.12;--w:53.92']);
});

test('lane: the strip uses the jobs, not the item spans: a gap inside one item stays a gap', () => {
  const js = [job('a', 'n0', 10, 11, 0, 10 * D), job('b', 'n0', 10, 11, 90 * D, 100 * D), ...[1, 2, 3, 4].map((i) => job(`c${i}`, `n${i}`, 10 + i, 11, 0, 10 * D))];
  assert.deepEqual(strip(rowNamed(lane({ plan: plan(js, []) }), '▸Reactions')), ['i rx true --l:0.00;--w:9.80', 'i rx true --l:88.24;--w:9.80']);
  assert.deepEqual(strip(rowNamed(lane({ plan: plan(many(5, 8), []) }), '▸Invention')), ['i cap true --l:0.00;--w:83.33']);
});

test('lane: the expander opens and closes its group in place, keeps the focus, and the open set outlives a redraw', () => {
  const open = new Set<string>();
  const o = { plan: plan(many(5, 11), []), open };
  const l = lane(o);
  (l as unknown as { docRoot: boolean }).docRoot = true;
  const r = rowNamed(l, '▸Reactions');
  const x = expander(r)!;
  x.focus();
  x.fire('click');
  assert.equal(expander(r), x, 'the same button stays');
  assert.equal(doc.activeElement, x as unknown);
  assert.equal(x.getAttribute('aria-expanded'), 'true');
  assert.equal(x.getAttribute('aria-label'), 'Hide items of Reactions');
  assert.equal(x.textContent, '▾');
  assert.equal(byT(r, 'lane-bar').length, 5);
  assert.equal(r.querySelectorAll('[aria-hidden="true"]').length, 0, 'the strip is gone');
  const again = rowNamed(lane(o), '▾Reactions');
  assert.equal(expander(again)!.getAttribute('aria-expanded'), 'true');
  assert.equal(byT(again, 'lane-bar').length, 5);
  x.fire('click');
  assert.equal(x.getAttribute('aria-expanded'), 'false');
  assert.equal(byT(r, 'lane-bar').length, 0);
  assert.equal(strip(r).length, 1);
  assert.equal(expander(rowNamed(lane(o), '▸Reactions'))!.getAttribute('aria-expanded'), 'false');
});

test('lane: the selected row draws jobs with the same start and end as one bar that says how many', () => {
  const js = [0, 1, 2, 3, 4].map((i) => job(`2:1:${i}`, 'cap', 2, 1, 0, 30 * D)).concat(job('2:1:5', 'cap', 2, 1, 30 * D, 60 * D));
  const mine = byT(rowNamed(lane({ plan: plan(js, ['2:1:3']), selected: 'cap' }), 'Engine · 6 jobs'), 'lane-bar');
  assert.deepEqual(mine.map((b) => b.getAttribute('title')), ['Engine · 5 jobs · 30 d · day 0 to 30', 'Engine · 30 d · day 30 to 60']);
  assert.ok(mine.every((b) => b.getAttribute('aria-label') === b.getAttribute('title') && b.getAttribute('aria-pressed') === 'true' && text(b) === ''));
  assert.deepEqual(mine.map((b) => b.getAttribute('data-crit')), ['1', null]);
  assert.equal(mine[0]!.getAttribute('style'), '--l:0.00;--w:50.00;--n:0');
});

test('lane: the selected row label, which can be cut, has the full text as its title', () => {
  const label = rowNamed(lane({ selected: 'cap' }), 'Engine · 2 jobs').querySelector('[class="in-ll"]')!;
  assert.equal(label.getAttribute('title'), 'Engine · 2 jobs');
  assert.equal(text(label), 'Engine · 2 jobs');
});

test('lane: the selected row follows the groups\' rule: past 4 bars one line with the strip and the expander, kept over a re-plan', () => {
  const bars = (n: number): FJob[] => Array.from({ length: n }, (_, i) => job(`2:1:${i}`, 'cap', 2, 1, i * 2 * D, (i * 2 + 1) * D));
  const four = rowNamed(lane({ plan: plan(bars(4), []), selected: 'cap' }), 'Engine · 4 jobs');
  assert.equal(expander(four), null);
  assert.equal(byT(four, 'lane-bar').length, 4);
  const open = new Set<string>();
  const o = { plan: plan(bars(5), []), selected: 'cap', open };
  const r = rowNamed(lane(o), '▸Engine · 5 jobs');
  const x = expander(r)!;
  assert.equal(x.getAttribute('aria-expanded'), 'false');
  assert.equal(x.getAttribute('aria-label'), 'Show items of Engine');
  assert.equal(x.getAttribute('data-id'), 'cap', 'a caller finds the same expander again after a redraw by its id');
  assert.equal(byT(r, 'lane-bar').length, 0);
  assert.equal(strip(r).length, 5);
  assert.equal(r.querySelector('[class="in-ll"]')!.getAttribute('title'), 'Engine · 5 jobs', 'the label can be cut');
  x.fire('click');
  assert.equal(byT(r, 'lane-bar').length, 5);
  assert.ok(byT(r, 'lane-bar').every((b) => b.getAttribute('aria-pressed') === 'true'));
  const again = rowNamed(lane({ ...o, plan: plan(bars(6), []) }), '▾Engine · 6 jobs');
  assert.equal(byT(again, 'lane-bar').length, 6, 'open stays open over a re-plan');
  assert.equal(expander(rowNamed(lane({ ...o, selected: 'bought', plan: plan(many(5, 11), []) }), '▸Reactions'))!.getAttribute('aria-expanded'), 'false', 'opening the selected row opens no group');
});

test('read: the engine critical path, the job ids and the pilot of each job reach the plan', () => {
  const r = read({
    nodes: [{ key: 'n1', typeId: 5, kind: 'manufacturing', activity: 1, depth: 0, demand: 1, stock: 0, jobIds: ['5:1:0'] }],
    jobs: [{ id: '5:1:0', typeId: 5, activity: 1, seconds: 100, start: 0, end: 100, characterId: 90000001, member: 'Pilot A' }],
    criticalPath: ['5:1:0', 7],
  }, [], []);
  assert.deepEqual(r.criticalPath, ['5:1:0']);
  assert.equal(r.jobs[0]!.id, '5:1:0');
  assert.equal(r.jobs[0]!.node, 'n1');
  assert.equal(r.jobs[0]!.characterId, 90000001);
  assert.equal(r.jobs[0]!.member, 'Pilot A');
  assert.deepEqual(read({ nodes: [], jobs: [] }, [], []).criticalPath, []);
});

test('lane: an end in the year of today has no year; one in another year has it', () => {
  const l = lane({ now: Date.UTC(2026, 0, 10) });
  assert.match(text(rowNamed(l, 'Time')), /88 d · 8 Apr(?! 20)/);
  assert.match(text(rowNamed(lane(), 'Time')), /88 d · 19 Mar 2027/);
});

test('lane: an end near the start of the axis keeps its label inside: left-aligned below half the axis, else right-aligned', () => {
  const endClass = (end: number): string => {
    const one = job('1:11:0', 'rx', 1, 11, 0, end);
    const found = lane({ plan: plan([one], ['1:11:0']) }).querySelector('[class="in-tick in-end in-l-al"]');
    return found === null ? 'right' : 'left';
  };
  assert.equal(endClass(3_660), 'left'); // 61 min on a 6 h axis: 17 %
  assert.equal(endClass(3 * 3_600), 'right'); // 3 h on a 6 h axis: 50 %
});
