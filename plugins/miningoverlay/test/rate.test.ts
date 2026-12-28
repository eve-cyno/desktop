// Rate: the volleys of the current run (at most the last 12). n >= 2: m3 of v1..v(n-1) over t(vn) - t(v1); stalled: m3 of v1..vn over
// now - t(v1), so it decays. Stopped and full: 0. No data or one volley: a dash. Shown as m3/h rounded to 10 and grouped, or m3/min whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Run, rateFor } from '../src/logic/rate.js';
import { DASH, rateText } from '../src/logic/format.js';
import { Driver } from '../src/logic/driver.js';
import { rowView } from '../src/logic/rows.js';
import { KEY_A, at, noticeAt, run, stopAt, volleys } from './fixtures.js';

const runOf = (secs: readonly number[], m3 = 10): Run => { const r = new Run(); for (const s of secs) r.add(at(s), m3); return r; };
const perHour = (r: number | null): string => rateText(r, 'h');

test('two volleys: the m3 of the first over the time between them', () => {
  const r = runOf([0, 60]);
  assert.equal(perHour(rateFor('mining', r.volleys(), at(61))), '600');
  assert.equal(rateText(rateFor('mining', r.volleys(), at(61)), 'min'), '10');
  assert.equal(perHour(rateFor('learning', r.volleys(), at(61))), '600', 'learning shows the window rate too');
});

test('twelve: only the last 12 volleys of the run count', () => {
  const r = new Run();
  r.add(at(0), 1000);
  r.add(at(60), 1000);
  for (const s of run(120, 12, 60)) r.add(at(s), 10);
  assert.equal(r.volleys().length, 12);
  assert.equal(r.volleys()[0]!.t, at(120));
  assert.equal(perHour(rateFor('mining', r.volleys(), at(841))), '600');
});

test('a stall decays: the m3 of every volley over the time since the first', () => {
  const r = runOf([0, 60, 120]);
  assert.equal(perHour(rateFor('stalled', r.volleys(), at(300))), '360');
  assert.equal(perHour(rateFor('stalled', r.volleys(), at(600))), '180');
});

test('stopped and full: 0; no data and one volley: a dash', () => {
  const r = runOf([0, 60, 120]);
  assert.equal(rateFor('stopped', r.volleys(), at(130)), 0);
  assert.equal(rateFor('full', r.volleys(), at(130)), 0);
  assert.equal(perHour(rateFor('stopped', [], at(130))), '0');
  assert.equal(rateFor('nodata', r.volleys(), at(130)), null);
  assert.equal(rateFor('mining', runOf([0]).volleys(), at(5)), null);
  assert.equal(rateFor('stalled', runOf([0]).volleys(), at(500)), null);
  assert.equal(perHour(null), DASH);
});

test('rounding: m3/h to the nearest 10 and grouped, m3/min to a whole number', () => {
  const h = (m3h: number): number => m3h / 3_600_000;
  assert.equal(rateText(h(1236), 'h'), '1,240');
  assert.equal(rateText(h(1234), 'h'), '1,230');
  assert.equal(rateText(h(12_345_678), 'h'), '12,345,680');
  assert.equal(rateText(h(994), 'h'), '990');
  assert.equal(rateText(h(1236), 'min'), '21');
  assert.equal(rateText(h(410), 'min'), '7');
  assert.equal(rateText(h(60 * 1234), 'min'), '1,234');
  assert.equal(rateText(0, 'h'), '0');
  assert.equal(rateText(0, 'min'), '0');
});

test('a volley is the yields within 1 s of its first; a crit adds to the volley; an old yield adds nothing', () => {
  const r = new Run();
  r.add(at(0), 10);
  r.add(at(0) + 1000, 10);   // the same volley
  r.add(at(60), 10);
  r.add(at(60), 5, true);    // a crit
  r.add(at(30), 99);         // older than the latest volley
  assert.deepEqual(r.volleys().map((v) => [v.t, v.m3]), [[at(0), 20], [at(60), 15]]);
  const c = new Run(); c.add(at(0), 5, true);   // a crit with no volley before it starts nothing
  assert.equal(c.volleys().length, 0);
});

test('a gap over 5 minutes starts a new run', () => {
  assert.deepEqual(runOf([0, 60, 361]).volleys().map((v) => v.t), [at(361)]);
  assert.deepEqual(runOf([0, 60, 360]).volleys().map((v) => v.t), [at(0), at(60), at(360)]);
});

test('the driver clears the run on a notice, on a stop and when the tracker clears into learning', () => {
  const rate = (d: Driver, s: number): string => rowView(KEY_A, d.view(at(s) + 800), 'h').rate;
  const base = volleys(run(0, 4, 60));
  for (const notice of ['Jump', 'Dock', 'Undock'] as const) {
    const d = new Driver(KEY_A, { extraWaitS: 0 });
    d.feed([...base, noticeAt(at(190), notice)]);
    assert.deepEqual(d.view(at(191) + 800).volleys, [], `${notice}: the run is empty at once`);
    d.feed(volleys([240]));
    assert.equal(rate(d, 241), DASH, notice);
  }
  const s = new Driver(KEY_A, { extraWaitS: 0 });
  s.feed([...base, stopAt(at(190), 'AsteroidDepleted'), ...volleys([240])]);
  assert.equal(rate(s, 241), DASH, 'stop');
  // Two stalls in a row that end by themselves (lateRuns 2): the tracker forgets the cycle and learns again from the second.
  const l = new Driver(KEY_A, { extraWaitS: 0 });
  l.feed(volleys([...run(0, 4, 60), 280, 380]));
  const r = rowView(KEY_A, l.view(at(381) + 800), 'h');
  assert.equal(r.state, 'learning');
  assert.equal(r.cycle, 'learning, 1 of 3');
  assert.equal(r.rate, DASH);
});
