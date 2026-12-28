import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEvent, characterMiningMs, createSession, miningTimeMs, newSession, sessionClockMs, unitsOf,
  CLOCK_FREEZE_MS, MIN_RATE_MS, type LedgerEvent, type Session,
} from '../src/ledger.js';
import { applyAll, crit, cycles, interleave, residue, shuffle, snapshot, stop, y } from './fixtures.js';

const FAR = 4e12; // a `nowMs` far after every event
const byT = (a: LedgerEvent, b: LedgerEvent): number => a.t - b.t;

// Rule: the small counter freezes after 15 min of silence from every character and resumes at the next event; silence
// beyond 15 min is never counted. Model: the union of [t, t + 15 min] over every event time, from firstYieldT, clamped at now.

test('the session clock runs from the first yield; inside the 15 min window it counts only up to now', () => {
  assert.equal(CLOCK_FREEZE_MS, 900_000);
  const s = applyAll(createSession(), [y('a', 100), y('a', 280), crit('a', 300)]);
  assert.equal(sessionClockMs(s, 700_000), 600_000);
  assert.equal(sessionClockMs(s, 1_000_000), 900_000);
  assert.equal(sessionClockMs(s, 1_200_000), 1_100_000);
  assert.equal(sessionClockMs(s, FAR), 300_000 + 900_000 - 100_000);
});

test('events every 60 s for 1 h, now far in the future: 1 h + 15 min', () => {
  const s = applyAll(createSession(), cycles('a', 61, 60, [0])); // 0..3600 s
  assert.equal(sessionClockMs(s, FAR), 3_600_000 + 900_000);
  assert.deepEqual(s.clockSpans, [[0, 4_500_000]]);
});

test('two bursts 3 h apart: both bursts plus 2 x 15 min; the silence is not counted', () => {
  const s = applyAll(createSession(), [...cycles('a', 31, 60, [0]), ...cycles('a', 31, 60, [0], 12_600)]); // 0..1800 s, 12600..14400 s
  assert.equal(sessionClockMs(s, FAR), 2 * (1_800_000 + 900_000));
  assert.equal(s.clockSpans.length, 2);
  assert.equal(sessionClockMs(s, 5_000_000), 2_700_000); // frozen inside the silence
  assert.equal(sessionClockMs(s, 12_610_000), 2_710_000); // resumed from the event that ended it
});

test('a new event after 2 h of silence adds 15 min, not 2 h', () => {
  const s = applyAll(createSession(), [y('a', 100), y('a', 280)]);
  assert.equal(sessionClockMs(s, FAR), 280_000 + 900_000 - 100_000);
  applyEvent(s, residue('a', 280 + 7200)); // any event of the session, mining or not
  assert.equal(sessionClockMs(s, 7_490_000), 1_080_000 + 10_000);
  assert.equal(sessionClockMs(s, FAR), 1_080_000 + 900_000);
});

test('a gap of exactly 15 min counts in full; 15 min + 1 s leaves that 1 s out', () => {
  const exact = applyAll(createSession(), [y('a', 0), y('a', 900)]);
  assert.deepEqual(exact.clockSpans, [[0, 1_800_000]]);
  assert.equal(sessionClockMs(exact, 1_000_000), 1_000_000);
  assert.equal(sessionClockMs(exact, FAR), 1_800_000);

  const over = applyAll(createSession(), [y('a', 0), y('a', 901)]);
  assert.deepEqual(over.clockSpans, [[0, 900_000], [901_000, 1_801_000]]);
  assert.equal(sessionClockMs(over, 1_000_000), 999_000);
  assert.equal(sessionClockMs(over, FAR), 1_800_000); // the 1 s of silence is out; the last window ends 1 s later
});

test('no plain yield: the session clock is 0; windows before the first yield are clipped to it', () => {
  const none = applyAll(createSession(), [crit('a', 100), residue('a', 101), stop('a', 102, 'HoldFull')]);
  assert.equal(none.lastEventT, 101_000); // the stop line of a key with no yield is ignored
  assert.equal(sessionClockMs(none, 500_000), 0);
  assert.equal(miningTimeMs(none, 500_000), 0);

  const s = applyAll(createSession(), [crit('a', 100), y('a', 400)]);
  assert.equal(sessionClockMs(s, FAR), 900_000);
});

const clockStreams = (): LedgerEvent[][] => [
  [...cycles('a', 20, 60, [0]), stop('a', 1145, 'HoldFull'), ...cycles('a', 10, 60, [0], 9000)],
  [crit('b', 30), ...cycles('b', 5, 180, [0, 2], 500), residue('b', 1500), y('b', 2500)],
  [y('c', 30_000), y('c', 30_060)],
];

test('the clock is order independent: a full shuffle (steps back inside one key too) and a cross-key interleave give the sorted value', () => {
  const streams = clockStreams();
  const sorted = streams.flat().sort(byT);
  const ref = applyAll(createSession(), sorted);
  for (const input of [shuffle(sorted, 7), shuffle(sorted, 1234), interleave(streams, 99), streams.flat()]) {
    const s = applyAll(createSession(), input);
    assert.deepEqual(s.clockSpans, ref.clockSpans);
    for (const now of [600_000, 2_000_000, 9_100_000, 30_030_000, FAR]) assert.equal(sessionClockMs(s, now), sessionClockMs(ref, now));
  }
  assert.deepEqual(ref.clockSpans, [[0, 2_400_000], [2_500_000, 3_400_000], [9_000_000, 10_440_000], [30_000_000, 30_960_000]]);
  assert.equal(sessionClockMs(ref, FAR), 2_400_000 + 900_000 + 1_440_000 + 960_000);
});

test('reading the clocks twice gives the same value and does not change the session', () => {
  const s = applyAll(createSession(), clockStreams().flat().sort(byT));
  const before = snapshot(s);
  for (const now of [700_000, 9_100_000, FAR]) {
    assert.equal(sessionClockMs(s, now), sessionClockMs(s, now));
    assert.equal(miningTimeMs(s, now), miningTimeMs(s, now));
    for (const c of s.characters.values()) assert.equal(characterMiningMs(c, now), characterMiningMs(c, now));
  }
  assert.equal(snapshot(s), before);
});

test('newSession clears the view; the old history replayed changes nothing; newer events count', () => {
  const old = [...cycles('a', 3, 180, [0]), crit('a', 361), stop('a', 365, 'HoldFull'), ...cycles('b', 2, 60, [0], 100)].sort(byT);
  const s = applyAll(createSession(), old);
  const latest = s.lastEventT!;
  assert.equal(latest, 365_000);
  newSession(s, latest);
  // One ms past the latest event: events at the latest second belong to the old session (replay keeps `t < baselineT` out).
  assert.equal(s.baselineT, latest + 1);
  assert.equal(s.characters.size, 0);
  assert.equal(s.firstYieldT, null);
  assert.equal(s.lastEventT, null);
  assert.deepEqual(s.clockSpans, []);
  assert.equal(sessionClockMs(s, FAR), 0);
  assert.equal(miningTimeMs(s, FAR), 0);

  const cleared = snapshot(s);
  applyAll(s, old);
  assert.equal(snapshot(s), cleared);
  assert.equal(sessionClockMs(s, FAR), 0);

  applyEvent(s, y('a', 400));
  assert.equal(s.characters.size, 1);
  assert.equal(s.firstYieldT, 400_000);
  assert.equal(sessionClockMs(s, 430_000), 30_000);
  assert.equal(sessionClockMs(s, FAR), 900_000);
  assert.equal(characterMiningMs(s.characters.get('a')!, FAR), 225_000);
});

const mixedStreams = (): LedgerEvent[][] => [
  [...cycles('a', 8, 180, [0, 2, 4]), crit('a', 183), residue('a', 184), stop('a', 1265, 'HoldFull'), ...cycles('a', 3, 180, [0], 1400)].sort(byT),
  [...cycles('b', 20, 60, [0], 300), crit('b', 301, 'Scordite', 7), stop('b', 1441, 'TargetLost'), y('b', 1500, 'Scordite'), y('b', 2200)].sort(byT),
];
const mixed = (): LedgerEvent[] => mixedStreams().flat().sort(byT);

/** The order-independent outputs of a session: clocks at a few `now`s and units per key and ore. */
function outputs(s: Session): string {
  const units: Record<string, Record<string, number>> = {};
  for (const [k, c] of [...s.characters].sort(([a], [b]) => (a < b ? -1 : 1))) units[k] =Object.fromEntries([...c.ores.keys()].sort().map((o) => [o, unitsOf(c, o)]));
  const nows = [1_000_000, 1_450_000, 2_300_000, FAR];
  return JSON.stringify({ mining: nows.map((n) => miningTimeMs(s, n)), clock: nows.map((n) => sessionClockMs(s, n)), units });
}

test('replay equals live, sorted or shuffled across keys: one batch, or one event at a time with reads between, gives the same session', () => {
  const ref = applyAll(createSession(), mixed());
  for (const events of [mixed(), interleave(mixedStreams(), 4242), interleave(mixedStreams(), 77)]) {
    const replay = applyAll(createSession(), events);
    const live = createSession();
    for (const e of events) {
      applyEvent(live, e);
      const now = e.t + 250;
      for (const c of live.characters.values()) characterMiningMs(c, now);
      miningTimeMs(live, now);
      sessionClockMs(live, now);
    }
    assert.equal(snapshot(replay), snapshot(ref));
    assert.equal(snapshot(live), snapshot(ref));
    assert.equal(outputs(replay), outputs(ref));
    assert.equal(outputs(live), outputs(ref));
  }
});

test('replay after New session equals live: a fresh session with the stored baseline rebuilds the same view', () => {
  const all = mixed();
  const cut = all.findIndex((e) => e.t > 1300_000);
  const old = all.slice(0, cut);
  const newer = all.slice(cut);
  const live = applyAll(createSession(), old);
  newSession(live, live.lastEventT!);
  applyAll(live, newer);

  const replay = createSession();
  replay.baselineT = live.baselineT; // what the plugin stores and sets before the host replays the session file
  applyAll(replay, all);
  assert.equal(snapshot(replay), snapshot(live));
  assert.ok(live.firstYieldT! > 1300_000);
});

test('clocks under MIN_RATE_MS come back as they are: readiness is the caller\'s rule', () => {
  assert.equal(MIN_RATE_MS, 60_000);
  const s = applyAll(createSession(), [y('a', 100)]);
  assert.equal(sessionClockMs(s, 130_000), 30_000);
  assert.equal(sessionClockMs(s, 100_500), 500);
  assert.equal(characterMiningMs(s.characters.get('a')!, 130_000), 30_000);
  assert.equal(miningTimeMs(s, 130_000), 30_000);
});
