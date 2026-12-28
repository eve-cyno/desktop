// Row mapping: every line of the plan's state table (Settled design, "Engine: from game events to rows"), through the real driver.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent } from '@eve-cyno/plugin-api';
import { Driver } from '../src/logic/driver.js';
import { rowView, type RowView } from '../src/logic/rows.js';
import { DASH } from '../src/logic/format.js';
import { ID_A, KEY_A, NAME_A, RETRIEVER, at, critAt, noticeAt, residueAt, run, stopAt, volleys } from './fixtures.js';

/** A driver with the Retriever (27,500 m3) and extra wait 0 unless given. */
const drive = (evs: GameEvent[], o: ConstructorParameters<typeof Driver>[1] = {}): Driver => {
  const d = new Driver(KEY_A, { extraWaitS: 0, hullTypeId: RETRIEVER, ...o });
  d.feed(evs);
  return d;
};
/** The row at log second `s` (live events arrive 800 ms late, so the PC clock is 800 ms ahead of log time). */
const row = (d: Driver, s: number, unit: 'h' | 'min' = 'h'): RowView => rowView(KEY_A, d.view(at(s) + 800), unit);
const pick = (r: RowView): Partial<RowView> => ({ state: r.state, word: r.word, cycle: r.cycle, late: r.late, rate: r.rate, holdPct: r.holdPct, holdNote: r.holdNote });

test('unknown: No data, "no cycle seen", no rate, no hold figure (a crit or residue alone is no cycle)', () => {
  for (const evs of [[], [critAt(at(0))], [residueAt(at(0), 50)]]) {
    const r = row(drive(evs), 5);
    assert.deepEqual(pick(r), { state: 'nodata', word: 'No data', cycle: 'no cycle seen', late: false, rate: DASH, holdPct: '', holdNote: DASH });
    assert.equal(r.cycleP, 0);
    assert.equal(r.holdP, 0);
  }
});

test('learning: "learning, N of 3" with N the volleys of the current run, no cycle bar, window rate, estimate and time to full', () => {
  const one = row(drive(volleys([0])), 10);
  assert.deepEqual(pick(one), { state: 'learning', word: 'Learning', cycle: 'learning, 1 of 3', late: false, rate: DASH, holdPct: '~0%', holdNote: DASH });
  const two = row(drive(volleys([0, 60])), 70);
  // 10 m3 over 60 s = 600 m3/h; 27,480 m3 left at 10 m3 a minute = 2,748 min.
  assert.deepEqual(pick(two), { state: 'learning', word: 'Learning', cycle: 'learning, 2 of 3', late: false, rate: '600', holdPct: '~0%', holdNote: '~45 h 48 min' });
  assert.equal(two.cycleP, 0);
});

test('active: Mining, "38 s / 60 s" (since the last volley / learned cycle), cycle bar, window rate', () => {
  const r = row(drive(volleys(run(0, 4, 60))), 218);
  assert.deepEqual(pick(r), { state: 'mining', word: 'Mining', cycle: '38 s / 60 s', late: false, rate: '600', holdPct: '~0%', holdNote: '~45 h 46 min' });
  assert.equal(r.cycleP, 63);
  assert.equal(r.hull, true);
});

test('late: still Mining, with the late hint only; the cycle bar is full', () => {
  const r = row(drive(volleys(run(0, 4, 60))), 257);
  assert.deepEqual(pick(r), { state: 'mining', word: 'Mining', cycle: '77 s / 60 s', late: true, rate: '600', holdPct: '~0%', holdNote: '~45 h 46 min' });
  assert.equal(r.cycleP, 100);
});

test('stalled: "2 m 40 s / 60 s", the rate decays, the hold is paused', () => {
  const d = drive(volleys(run(0, 4, 60)));
  const r = row(d, 340);
  // 40 m3 over the 340 s since the first volley of the run: 423.5 m3/h, shown as 420.
  assert.deepEqual(pick(r), { state: 'stalled', word: 'Stalled', cycle: '2 m 40 s / 60 s', late: false, rate: '420', holdPct: '~0%', holdNote: 'paused' });
  assert.equal(r.cycleP, 100);
  assert.equal(row(d, 600).rate, '240', 'it keeps decaying');
});

test('stopped, AsteroidDepleted or TargetLost: Stopped, "stopped 4 m ago", rate 0, hold held', () => {
  for (const stop of ['AsteroidDepleted', 'TargetLost'] as const) {
    const r = row(drive([...volleys(run(0, 4, 60)), stopAt(at(200), stop)]), 440);
    assert.deepEqual(pick(r), { state: 'stopped', word: 'Stopped', cycle: 'stopped 4 m ago', late: false, rate: '0', holdPct: '~0%', holdNote: 'held' });
    assert.equal(r.cycleP, 0);
  }
});

test('stopped, HoldFull: Hold full, "hold full 1 m ago", rate 0, "~100%" full', () => {
  const r = row(drive([...volleys(run(0, 4, 60)), stopAt(at(200), 'HoldFull')]), 260);
  assert.deepEqual(pick(r), { state: 'full', word: 'Hold full', cycle: 'hold full 1 m ago', late: false, rate: '0', holdPct: '~100%', holdNote: 'full' });
  assert.equal(r.holdP, 100);
  assert.equal(r.cycleP, 0);
});

test('abandoned: No data, "silent 10 min", no rate, no hold figure', () => {
  const d = drive(volleys(run(0, 4, 60)));
  assert.equal(d.view(at(858) + 800).snap.state, 'abandoned');
  const r = row(d, 858);
  assert.deepEqual(pick(r), { state: 'nodata', word: 'No data', cycle: 'silent 10 min', late: false, rate: DASH, holdPct: '', holdNote: DASH });
  assert.equal(r.holdP, 0);
});

test('abandoned by a Jump right after a cycle is No data, "no cycle seen" until 10 silent minutes have passed', () => {
  const d = drive([...volleys(run(0, 4, 60)), noticeAt(at(200), 'Jump')]);
  assert.equal(d.view(at(201) + 800).snap.state, 'abandoned');
  assert.equal(row(d, 201).cycle, 'no cycle seen');
  assert.equal(row(d, 779).cycle, 'no cycle seen');
  assert.equal(row(d, 780).cycle, 'silent 10 min');
});

test('no hull: the state and figures as above, hull false (data-hull="0"), "Hull not set" and an empty bar', () => {
  const evs = volleys(run(0, 4, 60));
  for (const [s, state] of [[218, 'mining'], [70, 'learning'], [340, 'stalled']] as const) {
    const d = drive(s === 70 ? volleys([0, 60]) : evs, { hullTypeId: null });
    const r = row(d, s);
    assert.equal(r.state, state);
    assert.equal(r.hull, false);
    assert.equal(r.holdPct, '');
    assert.equal(r.holdNote, 'Hull not set');
    assert.equal(r.holdP, 0);
    assert.notEqual(r.rate, DASH);
  }
  const withHull = row(drive(evs), 218);
  assert.equal(withHull.hull, true);
});

test('the unit setting: m3 per minute rounds to a whole number', () => {
  assert.equal(row(drive(volleys(run(0, 4, 60))), 218, 'min').rate, '10');
});

test('privacy: a row built from events that carry a character id and an entity holds no name and no id, only the key', () => {
  const o = { characterId: ID_A, entity: NAME_A };
  const d = drive([...volleys(run(0, 4, 60), o), stopAt(at(200), 'HoldFull', o)]);
  for (const s of [150, 210, 900]) {
    const r = row(d, s);
    const text = JSON.stringify(r);
    assert.ok(!text.includes(NAME_A), text);
    assert.ok(!text.includes(String(ID_A)), text);
    assert.equal(r.key, KEY_A);
    assert.deepEqual(Object.keys(r).sort(), ['cycle', 'cycleP', 'holdNote', 'holdP', 'holdPct', 'hull', 'key', 'late', 'rate', 'state', 'unknownOre', 'word']);
  }
  const view = JSON.stringify(d.view(at(901) + 800));
  assert.ok(!view.includes(NAME_A) && !view.includes(String(ID_A)), 'nor does the driver view');
});
