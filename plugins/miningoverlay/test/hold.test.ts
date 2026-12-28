// Hold estimate: yields and crits times the ore's unit volume (residue never), full on an accepted HoldFull line, empty on Undock or
// Reset hold. A full hold stays full until an Undock, a Reset hold or the next cycle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent } from '@eve-cyno/plugin-api';
import { Driver } from '../src/logic/driver.js';
import { rowView } from '../src/logic/rows.js';
import { DASH, toFull } from '../src/logic/format.js';
import { KEY_A, RETRIEVER, VENTURE, at, compressAt, critAt, noticeAt, residueAt, run, stopAt, volleys, yieldAt } from './fixtures.js';

const drive = (evs: GameEvent[], o: ConstructorParameters<typeof Driver>[1] = {}): Driver => {
  const d = new Driver(KEY_A, { extraWaitS: 0, hullTypeId: RETRIEVER, ...o });
  d.feed(evs);
  return d;
};
const hold = (d: Driver, s: number) => d.view(at(s) + 800).hold;
const row = (d: Driver, s: number) => rowView(KEY_A, d.view(at(s) + 800), 'h');

test('yields and crits add their m3; residue adds nothing', () => {
  const d = drive([yieldAt(at(0), 1000), critAt(at(0), 500), residueAt(at(0), 1000)]);
  assert.equal(hold(d, 1).fill, 150);
  assert.equal(hold(d, 1).unknownOre, false);
});

test('an ore not in the table (or none named) adds nothing and flags the row; the row still shows its estimate', () => {
  const d = drive([yieldAt(at(0), 1000), yieldAt(at(60), 1000, 'Not An Ore'), yieldAt(at(120), 1000, null)]);
  const h = hold(d, 121);
  assert.equal(h.fill, 100);
  assert.equal(h.unknownOre, true);
  const r = row(d, 121);
  assert.equal(r.unknownOre, true);
  assert.equal(r.holdPct, '~0%');
});

test('HoldFull counts only within 10 minutes of the latest volley (the tracker\'s filter)', () => {
  assert.equal(hold(drive([yieldAt(at(0)), stopAt(at(600), 'HoldFull')]), 601).full, true);
  assert.equal(hold(drive([yieldAt(at(0)), stopAt(at(601), 'HoldFull')]), 602).full, false);
  assert.equal(hold(drive([stopAt(at(0), 'HoldFull')]), 1).full, false, 'no volley at all');
  assert.equal(hold(drive([yieldAt(at(100)), stopAt(at(99), 'HoldFull')]), 101).full, false, 'a stop older than the volley');
  const later = drive([yieldAt(at(0)), yieldAt(at(500)), stopAt(at(1050), 'HoldFull')]);
  assert.equal(hold(later, 1051).full, true, 'measured from the latest volley, not the first');
});

test('Undock empties the hold, a full one too', () => {
  const d = drive([...volleys(run(0, 4, 60)), noticeAt(at(200), 'Undock')]);
  assert.equal(hold(d, 201).fill, 0);
  const f = drive([...volleys(run(0, 4, 60)), stopAt(at(200), 'HoldFull'), noticeAt(at(300), 'Undock')]);
  assert.equal(hold(f, 301).full, false);
  assert.equal(hold(f, 301).fill, 0);
  assert.equal(row(f, 301).state, 'nodata');
});

test('Jump and Dock keep the hold (ore stays in it)', () => {
  for (const notice of ['Jump', 'Dock'] as const) {
    const d = drive([...volleys(run(0, 4, 60)), noticeAt(at(200), notice)]);
    assert.equal(hold(d, 201).fill, 40, notice);
    const f = drive([...volleys(run(0, 4, 60)), stopAt(at(200), 'HoldFull'), noticeAt(at(300), notice)]);
    assert.equal(row(f, 301).state, 'full', notice);
  }
});

test('Reset hold: a stored reset time ignores every replayed hold event at or before it', () => {
  const replay = { replay: true as const, rx: at(1000) };
  const d = drive([
    yieldAt(at(0), 100, 'Veldspar', replay), stopAt(at(50), 'HoldFull', replay), yieldAt(at(100), 100, 'Veldspar', replay),
    yieldAt(at(160), 100, 'Veldspar', replay),
  ], { resetT: at(100) });
  const h = hold(d, 161);
  assert.equal(h.full, false);
  assert.equal(h.fill, 10, 'only the yield after the reset');
  assert.equal(d.mined, true, 'the row exists all the same');
});

test('Reset hold live: the hold empties, a full one too; later lines of the same second change nothing', () => {
  const d = drive([...volleys(run(0, 4, 60)), stopAt(at(200), 'HoldFull')]);
  assert.equal(row(d, 260).state, 'full');
  d.resetHold();
  assert.equal(hold(d, 260).full, false);
  assert.equal(hold(d, 260).fill, 0);
  assert.equal(row(d, 261).state, 'stopped', 'the modules are still stopped; the hold is no longer full');
  d.feed([yieldAt(at(260), 100)]);
  assert.equal(hold(d, 262).fill, 0);
});

test('a yield after a full hold restarts the estimate from that volley (MQ2 b)', () => {
  const d = drive([...volleys(run(0, 4, 60)), stopAt(at(200), 'HoldFull'), stopAt(at(201), 'HoldFull')]);
  assert.equal(hold(d, 202).full, true);
  assert.equal(hold(d, 202).fullT, at(200), 'repeats (one line per module) change nothing');
  d.feed([yieldAt(at(200), 100)]);
  assert.equal(hold(d, 203).full, true, 'a line of the second that filled it is not a new cycle');
  d.feed([yieldAt(at(400), 1000)]);
  const h = hold(d, 401);
  assert.equal(h.full, false);
  assert.equal(h.fill, 100);
  assert.notEqual(row(d, 401).state, 'full');
});

test('full-persists: Hold full stays past the tracker\'s 10 silent minutes, until Undock, Reset hold or the next cycle (MQ2 a)', () => {
  const d = drive([...volleys(run(0, 4, 60)), stopAt(at(200), 'HoldFull')]);
  assert.equal(row(d, 220).cycle, 'hold full 20 s ago');
  assert.equal(d.view(at(1100) + 800).snap.state, 'abandoned');
  const r = row(d, 1100);
  assert.equal(r.state, 'full');
  assert.equal(r.word, 'Hold full');
  assert.equal(r.cycle, 'hold full 15 m ago');
  assert.equal(r.rate, '0');
  assert.equal(r.holdPct, '~100%');
  assert.equal(r.holdNote, 'full');
  assert.equal(row(d, 200 + 2 * 3600 + 300).cycle, 'hold full 2 h 05 m ago');
  d.feed([noticeAt(at(9000), 'Undock')]);
  assert.equal(row(d, 9001).state, 'nodata');
  assert.equal(row(d, 9001).holdNote, DASH);
});

test('percent is capped at 100 without a full line (the base hold is smaller than the real one)', () => {
  const d = drive([yieldAt(at(0), 6, 'Blue Ice'), yieldAt(at(60), 1, 'Blue Ice')], { hullTypeId: VENTURE });   // 7,000 m3 in 5,000
  const r = row(d, 61);
  assert.equal(r.holdPct, '~100%');
  assert.equal(r.holdP, 100);
  assert.equal(r.state, 'learning');
  assert.equal(r.holdNote, '~0 min');
});

test('percent rounds to a whole number with a tilde', () => {
  const d = drive([yieldAt(at(0), 1, 'Blue Ice'), yieldAt(at(60), 1, 'Blue Ice')], { hullTypeId: VENTURE });   // 2,000 of 5,000
  assert.equal(row(d, 61).holdPct, '~40%');
  assert.equal(row(d, 61).holdP, 40);
  // 1,000 m3 a minute, 3,000 m3 left.
  assert.equal(row(d, 61).holdNote, '~3 min');
});

test('time to full: hours and two-digit minutes, minutes alone under an hour', () => {
  assert.equal(toFull(128 * 60_000), '~2 h 08 min');
  assert.equal(toFull(37 * 60_000), '~37 min');
  assert.equal(toFull(37 * 60_000 + 29_000), '~37 min');
  assert.equal(toFull(59 * 60_000 + 30_000), '~1 h 00 min');
  assert.equal(toFull(10 * 3_600_000 + 5 * 60_000), '~10 h 05 min');
  assert.equal(toFull(0), '~0 min');
  assert.equal(toFull(-5), '~0 min');
});

test('the hull can be set after the fact; the estimate does not change, its share does', () => {
  const d = drive(volleys(run(0, 4, 60)), { hullTypeId: null });
  assert.equal(row(d, 200).holdNote, 'Hull not set');
  d.setHull(VENTURE);
  assert.equal(hold(d, 201).fill, 40);
  assert.equal(row(d, 201).holdPct, '~1%');
  d.setHull(12345);   // not a hull of the table
  assert.equal(row(d, 202).holdNote, 'Hull not set');
});

// In-space compression (API 1.35.0): the hold loses units x (raw volume - compressed volume), SDE compressibleTypes.
test('a compress frees units x (raw - compressed) m3, never below 0', () => {
  const d = drive([yieldAt(at(0), 10, 'Blue Ice'), compressAt(at(30), 9)]);   // 10,000 m3, then 9 x 900 freed
  assert.equal(hold(d, 31).fill, 1900);
  d.feed([compressAt(at(40), 50)]);
  assert.equal(hold(d, 41).fill, 0, 'clamped at empty');
  d.feed([yieldAt(at(60), 1, 'Blue Ice')]);
  assert.equal(hold(d, 61).fill, 1000);
});

test('a compress of an ore line: Veldspar 0.1 to 0.001 m3', () => {
  const d = drive([yieldAt(at(0), 1000), compressAt(at(30), 500, 'Veldspar')]);
  assert.equal(Math.round(hold(d, 31).fill * 1000) / 1000, 100 - 49.5);
});

test('a compress of an ore with no compressed form in the table changes nothing and flags nothing', () => {
  const d = drive([yieldAt(at(0), 10, 'Blue Ice'), compressAt(at(30), 9, 'Not An Ore'), compressAt(at(31), 9, 'Compressed Blue Ice')]);
  assert.equal(hold(d, 32).fill, 10_000);
  assert.equal(hold(d, 32).unknownOre, false);
});

test('a compress at or before the reset time is ignored (replay)', () => {
  const replay = { replay: true as const, rx: at(1000) };
  const d = drive([yieldAt(at(0), 10, 'Blue Ice', replay), compressAt(at(50), 5, 'Blue Ice', replay), yieldAt(at(160), 2, 'Blue Ice', replay),
    compressAt(at(170), 1, 'Blue Ice', replay)], { resetT: at(100) });
  assert.equal(hold(d, 171).fill, 1100, 'only the yield and the compress after the reset');
  const live = drive([yieldAt(at(0), 10, 'Blue Ice')]);
  live.resetHold();
  live.feed([yieldAt(at(60), 2, 'Blue Ice')]);
  live.feed([compressAt(at(0), 1)]);
  assert.equal(hold(live, 61).fill, 2000, 'a late line of the reset second');
});

test('a full hold compressed stays full; the next yield continues from the lowered fill, not from empty', () => {
  const d = drive([yieldAt(at(0), 10, 'Blue Ice'), stopAt(at(30), 'HoldFull'), compressAt(at(60), 10)]);
  const h = hold(d, 61);
  assert.equal(h.full, true);
  assert.equal(h.fullT, at(30));
  assert.equal(h.fill, 1000);
  d.feed([yieldAt(at(120), 1, 'Blue Ice')]);
  const after = hold(d, 121);
  assert.equal(after.full, false);
  assert.equal(after.fill, 2000);
  assert.equal(row(d, 121).holdPct, '~7%', '2,000 of the Retriever\'s 27,500 m3');
  assert.equal(d.view(at(121) + 800).snap.state === 'abandoned', false);
});

test('a compress is no yield: it gives no row and no volley', () => {
  const d = drive([compressAt(at(0), 9)]);
  assert.equal(d.mined, false);
  assert.equal(hold(d, 1).fill, 0);
  assert.equal(d.view(at(1) + 800).volleys.length, 0);
});

test('order inside one batch is log time: yield, compress, residue, yield', () => {
  const d = drive([yieldAt(at(90), 1, 'Blue Ice'), residueAt(at(61), 3), compressAt(at(60), 5), yieldAt(at(0), 5, 'Blue Ice')]);
  assert.equal(hold(d, 91).fill, 5000 - 4500 + 1000);
});
