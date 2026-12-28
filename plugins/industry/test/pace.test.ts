// The pace and longest-job selector writes the board's hooks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { paceView } from '../src/ui/pace.js';

(globalThis as { document: unknown }).document = doc;
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const rows = [{ id: '1:1:0', typeId: 1, activity: 1, runs: 1, seconds: 40 * 86_400 }, { id: '2:1:0', typeId: 2, activity: 1, runs: 1, seconds: 5 * 86_400 }, { id: '3:1:0', typeId: 3, activity: 1, runs: 1, seconds: 2 * 3_600 }] as never;
const mkView = (cap: number | null, set: (c: number | null) => void = () => undefined): El => paceView({ rows, cap, onCap: set, onFastest: () => undefined }) as unknown as El;

test('pace: the board hooks, Fewest jobs pressed with no cap, five longest-job presets and Custom', () => {
  const v = mkView(null);
  assert.equal(v.getAttribute('data-t'), 'pace');
  const pace = byT(v, 'pace-pick');
  assert.deepEqual(pace.map((b) => b.getAttribute('data-v')), ['few', 'fast']);
  assert.deepEqual(pace.map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
  assert.deepEqual(byT(v, 'maxjob-pick').map((b) => b.getAttribute('data-v')), ['30', '14', '7', '3', '1']);
  assert.equal(byT(v, 'maxjob-custom').length, 1);
});

test('pace: a preset calls onCap with its seconds; the preset shows the jobs it would run', () => {
  const got: Array<number | null> = [];
  const v = mkView(null, (c) => got.push(c));
  byT(v, 'maxjob-pick')[1]!.fire('click');
  byT(v, 'pace-pick')[0]!.fire('click');
  assert.deepEqual(got, [14 * 86_400, 30 * 86_400]);
  assert.match(byT(v, 'maxjob-pick')[0]!.textContent, /30 d/);
  assert.match(byT(v, 'maxjob-pick')[0]!.textContent, /3 jobs/);
});

test('KI-43: Fastest asks for the choice that ends first, not for one-day jobs, and its text says so', () => {
  const got: string[] = [];
  const v = paceView({ rows, cap: 86_400, onCap: () => got.push('cap'), onFastest: () => got.push('fastest'), endS: 9 * 86_400, jobs: 7 }) as unknown as El;
  const fast = byT(v, 'pace-pick')[1]!;
  fast.fire('click');
  assert.deepEqual(got, ['fastest']);
  assert.equal(fast.getAttribute('aria-pressed'), 'false', 'one-day jobs alone are not Fastest');
  assert.equal(fast.textContent, 'Fastestends first', 'no count of a plan nobody worked out');
  assert.match(v.textContent, /Fastest tries each Longest job choice and takes the one that ends first\.$/);
  const found = paceView({ rows, cap: 7 * 86_400, onCap: () => undefined, onFastest: () => undefined, endS: 9 * 86_400, jobs: 7, fastest: true }) as unknown as El;
  assert.deepEqual(byT(found, 'pace-pick').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  assert.match(byT(found, 'pace-pick')[1]!.textContent, /7 jobs · 9 d/);
  // The button itself says which Longest job it took, also one that is none of the presets.
  assert.equal(byT(found, 'pace-pick')[1]!.textContent, 'FastestLongest job 7 d · 7 jobs · 9 d');
  assert.deepEqual(byT(found, 'maxjob-pick').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent), ['7 d · 7 jobs']);
  const own = paceView({ rows, cap: 12 * 3_600, onCap: () => undefined, onFastest: () => undefined, endS: 9 * 86_400, jobs: 7, fastest: true }) as unknown as El;
  assert.equal(byT(own, 'pace-pick')[1]!.textContent, 'FastestLongest job 12 h · 7 jobs · 9 d');
  const day = paceView({ rows, cap: 86_400, onCap: () => undefined, onFastest: () => undefined, endS: 9 * 86_400, jobs: 7, fastest: true }) as unknown as El;
  assert.equal(byT(day, 'pace-pick')[1]!.textContent, 'FastestLongest job 1 d · 7 jobs · 9 d', 'one day reads as on its preset');
});

test('pace: the pressed preset follows the cap; a cap off the presets presses Custom', () => {
  assert.equal(byT(mkView(7 * 86_400), 'maxjob-pick')[2]!.getAttribute('aria-pressed'), 'true');
  const odd = mkView(10 * 3_600);
  assert.equal(byT(odd, 'maxjob-custom')[0]!.getAttribute('aria-pressed'), 'true');
  assert.equal((byT(odd, 'custom-value')[0] as unknown as { value: string }).value, '10');
  assert.equal((byT(odd, 'custom-unit')[0] as unknown as { value: string }).value, 'h');
  assert.equal(byT(odd, 'custom-unit').length, 1);
});

test('pace: Custom takes whole hours from 1 h to 30 d and ignores the rest', () => {
  const got: Array<number | null> = [];
  const v = mkView(10 * 3_600, (c) => got.push(c));
  const val = byT(v, 'custom-value')[0] as unknown as El & { value: string };
  val.value = '2'; val.fire('change');
  val.value = '0'; val.fire('change');
  val.value = '900'; val.fire('change');
  assert.deepEqual(got, [2 * 3_600]);
});

test('pace: the pressed preset shows its days beside its jobs when the end of the plan is known; the other does not', () => {
  const v = paceView({ rows, cap: null, onCap: () => undefined, onFastest: () => undefined, endS: 40 * 86_400 }) as unknown as El;
  const pace = byT(v, 'pace-pick');
  assert.match(pace[0]!.textContent, /3 jobs · 40 d/);
  assert.doesNotMatch(pace[1]!.textContent, / d$/);
  const none = paceView({ rows, cap: null, onCap: () => undefined, onFastest: () => undefined }) as unknown as El;
  assert.doesNotMatch(byT(none, 'pace-pick')[0]!.textContent, /40 d/);
});

test('KI-38: the pressed buttons say how many jobs the drawn plan has, the others count the first pass', () => {
  const texts = (cap: number): string[] => { const v = paceView({ rows, cap, onCap: () => undefined, onFastest: () => undefined, jobs: 7 }) as unknown as El; return [byT(v, 'pace-pick')[0]!, ...byT(v, 'maxjob-pick')].map((b) => /\d+ jobs?$/.exec(b.textContent)![0]); };
  assert.deepEqual(texts(30 * 86_400), ['7 jobs', '7 jobs', '3 jobs', '3 jobs', '3 jobs', '3 jobs']);
  assert.deepEqual(texts(86_400), ['3 jobs', '3 jobs', '3 jobs', '3 jobs', '3 jobs', '7 jobs']);
});

test('KI-38: with pilots of different skills the counts of the other buttons are estimates and say so', () => {
  const v = paceView({ rows, cap: 86_400, onCap: () => undefined, onFastest: () => undefined, jobs: 7, about: true }) as unknown as El;
  assert.deepEqual([byT(v, 'pace-pick')[0]!, ...byT(v, 'maxjob-pick')].map((b) => /(about )?\d+ jobs?$/.exec(b.textContent)![0]),
    ['about 3 jobs', 'about 3 jobs', 'about 3 jobs', 'about 3 jobs', 'about 3 jobs', '7 jobs']);
});
