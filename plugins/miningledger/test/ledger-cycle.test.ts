import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEvent, characterMiningMs, createSession, miningTimeMs, p90, periodMs, sessionClockMs,
  STAGGER_MS, TAIL_FACTOR, TARGET_LOST_WINDOW_MS, type CharacterLedger, type LedgerEvent, type Session,
} from '../src/ledger.js';
import { applyAll, crit, cycles, interleave, residue, snapshot, stop, y } from './fixtures.js';

const FAR = 4e12; // a `nowMs` far after every event
const one = (s: Session, key = 'a'): CharacterLedger => s.characters.get(key)!;
const byT = (a: LedgerEvent, b: LedgerEvent): number => a.t - b.t;

/** One interval from the first group start to the last plus the tail `1.25 x P`, within 1 s. */
function assertOneRun(c: CharacterLedger, firstStartMs: number, lastStartMs: number, pMs: number): void {
  assert.equal(c.intervals.length, 1, JSON.stringify(c.intervals));
  const want = lastStartMs - firstStartMs + TAIL_FACTOR * pMs;
  const got = characterMiningMs(c, FAR);
  assert.ok(Math.abs(got - want) <= 1000, `mining ${got} ms, want ${want} ms`);
}

// ---- regression: a module stagger is never learned as the cycle ----

test('LS-1: three modules 2 s apart on a 180 s cycle: P is 180 s, one interval over the whole run', () => {
  const c = one(applyAll(createSession(), cycles('a', 40, 180, [0, 2, 4])));
  assert.equal(periodMs(c), 180_000);
  assertOneRun(c, 0, 39 * 180_000, 180_000);
});

test('LS-1: four modules 2 s apart on a 180 s cycle: P is 180 s, one interval', () => {
  const c = one(applyAll(createSession(), cycles('a', 40, 180, [0, 2, 4, 6])));
  assert.equal(periodMs(c), 180_000);
  assertOneRun(c, 0, 39 * 180_000, 180_000);
});

test('LS-1: 20 s / 40 s two-level pattern (groups every 20 s, and every 40 s offset by 10 s): P is the larger regular gap, unsplit', () => {
  const ev = [...cycles('a', 80, 20, [0]), ...cycles('a', 40, 40, [10])].sort(byT);
  const c = one(applyAll(createSession(), ev));
  assert.equal(periodMs(c), 20_000);
  assertOneRun(c, 0, 79 * 20_000, 20_000);
});

test('LS-1: a 300 s ice cycle (two modules 2 s apart): P is 300 s, one interval', () => {
  const c = one(applyAll(createSession(), cycles('a', 20, 300, [0, 2])));
  assert.equal(periodMs(c), 300_000);
  assertOneRun(c, 0, 19 * 300_000, 300_000);
});

// ---- Bridge ----

test('bridge at the 90 s floor (P = 20 s): a gap of exactly 90 s extends and counts; 91 s starts a new interval', () => {
  const base = cycles('a', 13, 20, [0]); // 0..240 s, 12 gaps of 20 s
  const s1 = applyAll(createSession(), [...base, y('a', 330)]);
  const c1 = one(s1);
  assert.equal(periodMs(c1), 20_000);
  assert.equal(c1.intervals.length, 1);
  assert.equal(characterMiningMs(c1, FAR), 330_000 + 25_000);

  const c2 = one(applyAll(createSession(), [...base, y('a', 331)]));
  assert.equal(periodMs(c2), 20_000);
  assert.equal(c2.intervals.length, 2);
  assert.deepEqual(c2.intervals[0], [0, 265_000]);
  assert.equal(characterMiningMs(c2, FAR), 265_000 + 25_000); // 265..331 s is not counted
});

test('bridge at 2.5 x P (P = 60 s, bridge 150 s): exactly 150 s extends, 151 s splits', () => {
  const base = cycles('a', 13, 60, [0]); // 0..720 s
  const c1 = one(applyAll(createSession(), [...base, y('a', 870)]));
  assert.equal(periodMs(c1), 60_000);
  assert.equal(c1.intervals.length, 1);
  assert.equal(characterMiningMs(c1, FAR), 870_000 + 75_000);

  const c2 = one(applyAll(createSession(), [...base, y('a', 871)]));
  assert.equal(c2.intervals.length, 2);
  assert.deepEqual(c2.intervals[0], [0, 795_000]);
  assert.equal(characterMiningMs(c2, FAR), 795_000 + 75_000);
});

test('before P is known the bridge is 450 s and the tail 225 s', () => {
  const c1 = one(applyAll(createSession(), [y('a', 0), y('a', 450)]));
  assert.equal(periodMs(c1), null);
  assert.equal(c1.intervals.length, 1);
  assert.equal(characterMiningMs(c1, FAR), 450_000 + 225_000);

  const c2 = one(applyAll(createSession(), [y('a', 0), y('a', 451)]));
  assert.equal(c2.intervals.length, 2);
  assert.deepEqual(c2.intervals[0], [0, 225_000]);
  assert.equal(characterMiningMs(c2, FAR), 225_000 + 225_000);
});

// ---- Groups and stored gaps ----

test('yields 180, 182, 184 are one group (one gap stored); a crit at 183 does not extend it', () => {
  const c = one(applyAll(createSession(), [y('a', 0), y('a', 2), y('a', 4), y('a', 180), y('a', 182), crit('a', 183), y('a', 184)]));
  assert.deepEqual(c.gaps, [180_000]);
  assert.equal(c.lastGroupStart, 180_000);
  assert.equal(periodMs(c), null);
});

test('a crit never chains a group: a yield within STAGGER_MS of a crit but not of the last yield starts a new group', () => {
  const st = STAGGER_MS / 1000;
  const c = one(applyAll(createSession(), [y('a', 0), y('a', 180), crit('a', 180 + st), residue('a', 180 + st), y('a', 181 + st)]));
  assert.deepEqual(c.gaps, [180_000, (st + 1) * 1000]);
});

test('a gap over 600 s is not stored; exactly 600 s is', () => {
  const over = one(applyAll(createSession(), [y('a', 0), y('a', 60), y('a', 120), y('a', 721)]));
  assert.deepEqual(over.gaps, [60_000, 60_000]);
  assert.equal(periodMs(over), 60_000);

  const at = one(applyAll(createSession(), [y('a', 0), y('a', 60), y('a', 120), y('a', 720)]));
  assert.deepEqual(at.gaps, [60_000, 60_000, 600_000]);
});

test('a gap that spans a stop line is not stored', () => {
  const c = one(applyAll(createSession(), [y('a', 0), y('a', 60), y('a', 120), stop('a', 125, 'HoldFull'), y('a', 220)]));
  assert.deepEqual(c.gaps, [60_000, 60_000]);
  assert.equal(periodMs(c), 60_000);
});

// ---- Stops ----

test('HoldFull ends the interval at the stop time; a yield after it opens a new interval', () => {
  const s = applyAll(createSession(), cycles('a', 3, 180, [0]));
  applyEvent(s, stop('a', 370, 'HoldFull'));
  const c = one(s);
  assert.deepEqual(c.intervals, [[0, 370_000]]);
  assert.equal(c.open, false);
  assert.equal(characterMiningMs(c, FAR), 370_000);
  applyEvent(s, y('a', 400));
  assert.equal(c.intervals.length, 2);
  assert.equal(c.intervals[1]![0], 400_000);
  assert.equal(c.open, true);
  assert.equal(characterMiningMs(c, FAR), 370_000 + 225_000);
});

test('a second stop line (one per module) changes nothing', () => {
  const s = applyAll(createSession(), [...cycles('a', 3, 180, [0]), stop('a', 361, 'HoldFull')]);
  const before = JSON.stringify(one(s).intervals);
  applyEvent(s, stop('a', 369, 'HoldFull'));
  assert.equal(JSON.stringify(one(s).intervals), before);
});

test('TargetLost 5 s after a yield ends the interval; 60 s after does not (state stays mining)', () => {
  const s1 = applyAll(createSession(), [...cycles('a', 3, 180, [0]), stop('a', 365, 'TargetLost')]);
  assert.deepEqual(one(s1).intervals, [[0, 365_000]]);
  assert.equal(one(s1).state, 'stopped');

  const s2 = applyAll(createSession(), cycles('a', 3, 180, [0]));
  const before = snapshot(s2);
  applyEvent(s2, stop('a', 420, 'TargetLost'));
  assert.equal(one(s2).state, 'mining');
  assert.equal(snapshot(s2), before);
  assert.equal(characterMiningMs(one(s2), FAR), 360_000 + 225_000);
});

test('TargetLost window: inside 10 s and exactly 10 s end mining; 11 s and no prior yield change nothing', () => {
  assert.equal(TARGET_LOST_WINDOW_MS, 10_000);
  const run = (tlSec: number): Session => applyAll(createSession(), [...cycles('a', 3, 180, [0]), stop('a', tlSec, 'TargetLost')]);
  const inside = one(run(369));
  assert.equal(inside.state, 'stopped');
  assert.deepEqual(inside.intervals, [[0, 369_000]]);
  const exact = one(run(370));
  assert.equal(exact.state, 'stopped');
  assert.deepEqual(exact.intervals, [[0, 370_000]]);
  const outside = run(371);
  assert.equal(one(outside).state, 'mining');
  assert.equal(one(outside).open, true);
  assert.equal(outside.lastEventT, 360_000);
  assert.equal(characterMiningMs(one(outside), FAR), 585_000);

  // A key that never yielded (a ratter's lock failure): no ledger row, the session clock is not kept alive.
  const s = applyAll(createSession(), [y('a', 100)]);
  applyEvent(s, stop('z', 104, 'TargetLost'));
  assert.equal(s.characters.has('z'), false);
  assert.equal(s.lastEventT, 100_000);
  const empty = applyAll(createSession(), [stop('z', 10, 'TargetLost')]);
  assert.equal(empty.characters.size, 0);
  assert.equal(empty.lastEventT, null);
});

// a HoldFull or AsteroidDepleted line from a key with no yield (New session mid-cycle: the next line is the stop) makes no row, no state, no clock.
test('a stop line from a key with no yield is ignored, like a TargetLost without a recent yield', () => {
  for (const reason of ['HoldFull', 'AsteroidDepleted'] as const) {
    const s = applyAll(createSession(), [stop('z', 10, reason)]);
    assert.equal(s.characters.size, 0, reason);
    assert.equal(s.lastEventT, null, reason);
    assert.equal(s.clockSpans.length, 0, reason);
  }
  // a key that only has a crit or residue line has a row but no yield: its stop line still does nothing
  const r = applyAll(createSession(), [residue('a', 5), stop('a', 6, 'HoldFull')]);
  assert.equal(one(r).state, 'idle');
  assert.equal(r.lastEventT, 5_000);
});

// ---- Union over characters ----

test('two characters mining at the same time count once in miningTimeMs and fully each in characterMiningMs', () => {
  const s = applyAll(createSession(), [...cycles('a', 3, 180, [0]), ...cycles('b', 3, 180, [0])]);
  assert.equal(characterMiningMs(one(s, 'a'), FAR), 585_000);
  assert.equal(characterMiningMs(one(s, 'b'), FAR), 585_000);
  assert.equal(miningTimeMs(s, FAR), 585_000);
});

test('non-overlapping characters add; partly overlapping ones count the union', () => {
  const apart = applyAll(createSession(), [...cycles('a', 3, 180, [0]), ...cycles('b', 3, 180, [0], 10_000)]);
  assert.equal(miningTimeMs(apart, FAR), 2 * 585_000);
  const partly = applyAll(createSession(), [...cycles('a', 3, 180, [0]), ...cycles('b', 3, 180, [0], 300)]);
  assert.equal(miningTimeMs(partly, FAR), 885_000);
});

// ---- Open interval while live ----

test('open interval: now = lastGroupStart + 30 s counts 30 s; a huge now counts only up to the tail', () => {
  const s = applyAll(createSession(), [y('a', 1000)]);
  assert.equal(characterMiningMs(one(s), 1_030_000), 30_000);
  assert.equal(miningTimeMs(s, 1_030_000), 30_000);
  assert.equal(characterMiningMs(one(s), FAR), 225_000);

  const p = applyAll(createSession(), cycles('a', 3, 60, [0])); // P = 60 s, tail 75 s
  assert.equal(characterMiningMs(one(p), 150_000), 150_000);
  assert.equal(characterMiningMs(one(p), FAR), 120_000 + 75_000);
});

// ---- out-of-order and skewed time ----

test('a clock step back inside one key never gives a negative or NaN duration', () => {
  const s = applyAll(createSession(), cycles('a', 3, 180, [0]));
  applyEvent(s, y('a', 300)); // earlier than the last yield (360)
  assert.equal(one(s).lastYieldT, 360_000);
  applyEvent(s, stop('a', 200, 'HoldFull')); // a stale stop line
  assert.equal(one(s).state, 'mining');
  applyEvent(s, y('a', 540));
  const c = one(s);
  assert.equal(periodMs(c), 180_000);
  assert.equal(c.intervals.length, 1);
  for (const [a, b] of c.intervals) assert.ok(Number.isFinite(a) && Number.isFinite(b) && b >= a);
  assert.equal(characterMiningMs(c, FAR), 540_000 + 225_000);
});

test('equal-second events: a yield and a stop in the same second give a zero-length interval, never negative', () => {
  const s = applyAll(createSession(), [y('a', 100), y('a', 100), y('a', 100), stop('a', 100, 'HoldFull')]);
  assert.deepEqual(one(s).intervals, [[100_000, 100_000]]);
  assert.equal(characterMiningMs(one(s), FAR), 0);
  applyEvent(s, y('a', 100));
  const ms = characterMiningMs(one(s), FAR);
  assert.ok(Number.isFinite(ms) && ms >= 0);
  assert.equal(ms, 225_000);
});

test('now earlier than lastEventT or than the first yield: clocks are >= 0, never NaN', () => {
  const s = applyAll(createSession(), [y('a', 100), y('a', 280), crit('a', 300)]);
  assert.equal(s.lastEventT, 300_000);
  assert.equal(sessionClockMs(s, 290_000), 190_000);
  assert.equal(sessionClockMs(s, 50_000), 0);
  assert.equal(characterMiningMs(one(s), 50_000), 0);
  assert.equal(miningTimeMs(s, 50_000), 0);
  assert.equal(sessionClockMs(createSession(), 50_000), 0);
  assert.equal(miningTimeMs(createSession(), 50_000), 0);
});

test('cross-character order does not matter: sorted, per-key file order and a shuffled interleave give the same session', () => {
  const streams: LedgerEvent[][] = [
    [...cycles('a', 6, 180, [0, 2, 4]), stop('a', 1085, 'HoldFull'), ...cycles('a', 4, 180, [0, 2], 1200)],
    [y('b', 500), crit('b', 501), residue('b', 502), ...cycles('b', 9, 60, [0], 560), ...cycles('b', 5, 60, [0], 1400)],
    [y('c', 2000), y('c', 2180), stop('c', 2185, 'TargetLost'), y('c', 2300)],
  ];
  const fileOrder = streams.flat();
  const sorted = [...fileOrder].sort(byT);
  const shuffled = interleave(streams, 12345);
  const a = applyAll(createSession(), sorted);
  const b = applyAll(createSession(), fileOrder);
  const c = applyAll(createSession(), shuffled);
  assert.equal(snapshot(b), snapshot(a));
  assert.equal(snapshot(c), snapshot(a));
  for (const now of [1_100_000, 2_190_000, FAR]) {
    assert.equal(miningTimeMs(b, now), miningTimeMs(a, now));
    assert.equal(miningTimeMs(c, now), miningTimeMs(a, now));
  }
});

test('a character with only crit and residue lines has no interval and zero mining time', () => {
  const s = applyAll(createSession(), [...cycles('a', 3, 180, [0]), crit('b', 100), residue('b', 101), crit('b', 200)]);
  const b = one(s, 'b');
  assert.deepEqual(b.intervals, []);
  assert.equal(periodMs(b), null);
  assert.equal(characterMiningMs(b, FAR), 0);
  assert.equal(miningTimeMs(s, FAR), 585_000);
});

// ---- p90 ----

test('p90 is the nearest-rank 90th percentile and does not sort its input in place', () => {
  assert.equal(p90([]), 0);
  assert.equal(p90([5]), 5);
  assert.equal(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 9);
  const xs = [140, 20, 20, 20, 140, 20, 20, 20, 140, 20, 20, 140];
  assert.equal(p90(xs), 140);
  assert.equal(xs[0], 140);
  assert.equal(xs[1], 20);
});
