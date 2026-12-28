import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MiningTracker, MINING, p90 } from '../src/mining.js';
import { LagTracker } from '../src/time.js';
import { yieldAt, critAt, residueAt, compressAt, stopAt, noticeAt } from './events.js';
import type { GameEvent } from '../src/types.js';

const T0 = 1_000_000_000_000;   // a whole second
const t = (s: number): number => T0 + s * 1000;
/** The pause allowance added to every deadline, in seconds. */
const PG = MINING.pauseGraceMs / 1000;

/** One yield line per listed second. */
function volleys(tr: MiningTracker, secs: readonly number[]): void {
  for (const s of secs) tr.feed(yieldAt(t(s), 100));
}
/** `n` volleys `gap` seconds apart, the first at `from`. */
const run = (from: number, n: number, gap: number): number[] => Array.from({ length: n }, (_, i) => from + i * gap);

test('p90: nearest rank, 0 for nothing', () => {
  assert.equal(p90([]), 0);
  assert.equal(p90([5]), 5);
  assert.equal(p90([20, 40]), 40);
  assert.equal(p90([10, 1, 2, 3, 4, 5, 6, 7, 8, 9]), 9);
  assert.equal(p90([60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 100]), 60);   // 12 values: the 11th
});

test('unknown before any yield; crit and residue alone stay unknown', () => {
  const tr = new MiningTracker();
  assert.equal(tr.at(t(0), 800).state, 'unknown');
  tr.feed(critAt(t(1), 10));
  tr.feed(stopAt(t(2), 'HoldFull'));
  const s = tr.at(t(3), 800);
  assert.equal(s.state, 'unknown');
  assert.equal(s.lastVolley, null);
  assert.equal(s.unitsSession, 10);
});

test('learning: no stall before the third volley, stop lines still apply', () => {
  const tr = new MiningTracker();
  volleys(tr, [0, 60]);
  assert.equal(tr.at(t(61), 800).state, 'learning');
  for (const s of [200, 300, 500]) {
    const snap = tr.at(t(s), 800);
    assert.equal(snap.state, 'learning', `at ${s}`);
    assert.equal(snap.periodMs, null);
    assert.equal(snap.nextDue, null);
    assert.equal(snap.deadline, null);
  }
  // A stop line applies while learning.
  const st = new MiningTracker();
  volleys(st, [0, 60]);
  st.feed(stopAt(t(70), 'AsteroidDepleted'));
  const snap = st.at(t(71), 800);
  assert.equal(snap.state, 'stopped');
  assert.equal(snap.reason, 'AsteroidDepleted');
  // The third volley ends learning.
  volleys(tr, [120]);
  assert.equal(tr.at(t(121), 800).state, 'active');
});

test('learning in silence is abandoned after 10 minutes, never stalled', () => {
  const tr = new MiningTracker();
  volleys(tr, [0, 60]);
  assert.equal(tr.at(t(60 + 599), 800).state, 'learning');
  assert.equal(tr.at(t(60 + 600), 800).state, 'abandoned');
});

test('steady 60 s cycle: late after 75 s, stalled after 60 + max(15, 5) + pause grace + max(3, 2 x lag) s', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));   // last volley at 180
  const a = tr.at(t(180 + 30), 800);
  assert.equal(a.state, 'active');
  assert.equal(a.periodMs, 60_000);
  assert.equal(a.lastVolley, t(180));
  assert.equal(a.nextDue, t(240));
  assert.equal(a.deadline, t(258 + PG));   // 240 + 15 + pause grace + 3
  assert.equal(tr.at(t(255), 800).state, 'active');
  const late = tr.at(t(255) + 1, 800);
  assert.equal(late.state, 'late');
  assert.equal(late.since, t(255));
  assert.equal(tr.at(t(258 + PG), 800).state, 'late');
  const stalled = tr.at(t(258 + PG) + 1, 800);
  assert.equal(stalled.state, 'stalled');
  assert.equal(stalled.since, t(258 + PG));
});

test('lag 4 s adds 8 s to the deadline', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));
  const s = tr.at(t(255) + 1, 4000);
  assert.equal(s.deadline, t(240 + 15 + PG + 8));
  assert.equal(tr.at(t(263 + PG), 4000).state, 'late');
  assert.equal(tr.at(t(263 + PG) + 1, 4000).state, 'stalled');
  // 1 s of lag stays on the 3 s floor.
  assert.equal(tr.at(t(258 + PG) + 1, 1000).state, 'stalled');
  assert.equal(tr.at(t(258 + PG), 1000).state, 'late');
});

test('staggered modules: 20 s / 40 s gaps give P = 40 s and no stall', () => {
  const tr = new MiningTracker();
  const secs = [0, 20, 60, 80, 120, 140, 180, 200];
  let stalled = false;
  for (const s of secs) {
    tr.feed(yieldAt(t(s), 100));
    for (let x = s; x < s + 40; x++) if (tr.at(t(x), 800).state === 'stalled') stalled = true;
  }
  assert.equal(stalled, false);
  const snap = tr.at(t(205), 800);
  assert.equal(snap.state, 'active');
  assert.equal(snap.periodMs, 40_000);
  assert.equal(snap.nextDue, t(240));
});

test('boost on: three gaps under 0.6 P relearn without a stall', () => {
  const secs = [...run(0, 5, 60), 270, 300, 330];   // P = 60 s, then 30 s gaps
  const tr = new MiningTracker();
  let stalled = false;
  for (let x = 0; x <= 340; x++) {
    for (const s of secs) if (s === x) tr.feed(yieldAt(t(s), 100));
    const snap = tr.at(t(x), 800);
    if (snap.state === 'stalled') stalled = true;
    if (x === 300) assert.equal(snap.state, 'active', 'two short gaps keep the cycle');
  }
  assert.equal(stalled, false);
  assert.equal(tr.at(t(340), 800).state, 'learning');
  assert.equal(tr.at(t(340), 800).periodMs, null);
  // The new cycle is learned from the next volleys.
  volleys(tr, [360, 390]);
  const re = tr.at(t(391), 800);
  assert.equal(re.state, 'active');
  assert.equal(re.periodMs, 30_000);
});

test('short gaps in a row are counted, not isolated ones', () => {
  const tr = new MiningTracker();
  volleys(tr, [...run(0, 5, 60), 270, 300, 360, 390, 420]);   // 30, 30, 60, 30, 30: never three in a row
  const s = tr.at(t(421), 800);
  assert.equal(s.state, 'active');
  assert.equal(s.periodMs, 60_000);
});

test('boost off: two lates in a row relearn; the second late does not stall', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 5, 60));   // last volley at 240, deadline 240 + 60 + 15 + PG + 3
  const slow = 100 + PG;   // a new cycle, longer than the deadline allows
  assert.equal(tr.at(t(318 + PG) + 1, 800).state, 'stalled');   // silent past the deadline: a stall until a volley comes
  tr.feed(yieldAt(t(240 + slow), 100));   // late 1
  const first = tr.at(t(241 + slow), 800);
  assert.equal(first.state, 'active');
  assert.equal(first.periodMs, 60_000);
  assert.equal(first.nextDue, t(300 + slow));
  tr.feed(yieldAt(t(240 + 2 * slow), 100));   // late 2: the deadline of the first late volley passed
  const second = tr.at(t(241 + 2 * slow), 800);
  assert.equal(second.state, 'learning');
  assert.equal(second.periodMs, null);
  volleys(tr, [240 + 3 * slow, 240 + 4 * slow]);
  const re = tr.at(t(241 + 4 * slow), 800);
  assert.equal(re.state, 'active');
  assert.equal(re.periodMs, slow * 1000);
});

test('an on-time volley between two lates resets the run', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 5, 60));
  const slow = 100 + PG;
  tr.feed(yieldAt(t(240 + slow), 100));   // late 1
  tr.feed(yieldAt(t(300 + slow), 100));   // on time
  tr.feed(yieldAt(t(300 + 2 * slow), 100));   // late again, but not in a row
  const s = tr.at(t(301 + 2 * slow), 800);
  assert.equal(s.state, 'active');
  assert.equal(s.periodMs, 60_000);
});

test('crit and residue add units, are not volleys', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 3, 60));   // 3 x 100 units
  tr.feed(critAt(t(61), 40));
  tr.feed(residueAt(t(62), 7));
  tr.feed(critAt(t(150), 40));
  const s = tr.at(t(151), 800);
  assert.equal(s.unitsSession, 300 + 40 + 7 + 40);
  assert.equal(s.lastVolley, t(120));
  assert.equal(s.periodMs, 60_000);
  assert.equal(s.nextDue, t(180));
  assert.equal(s.state, 'active');
});

test('a compress is ignored: no units, no volley, no change to the cycle or the ore (API 1.35.0)', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 3, 60));
  const before = tr.at(t(121), 800);
  tr.feed(compressAt(t(122), 'Veldspar', 120));
  tr.feed(compressAt(t(170), 'Veldspar', 9));
  const s = tr.at(t(171), 800);
  assert.equal(s.unitsSession, 300);
  assert.equal(s.lastVolley, t(120));
  assert.equal(s.periodMs, 60_000);
  assert.equal(s.nextDue, t(180));
  assert.equal(s.state, before.state);
  assert.equal(s.since, before.since);
  assert.equal(s.ore, undefined);
});

test('yields within 1 s form one volley', () => {
  const tr = new MiningTracker();
  for (const s of [0, 60, 61, 120, 120, 121, 180]) tr.feed(yieldAt(t(s), 10));
  const s = tr.at(t(181), 800);
  assert.equal(s.lastVolley, t(180));
  assert.equal(s.periodMs, 60_000);   // gaps 60, 60, 60: the 61 and 121 yields joined their volleys
  assert.equal(s.unitsSession, 70);
  assert.equal(s.state, 'active');
});

test('gaps over 5 min dropped', () => {
  const tr = new MiningTracker();
  volleys(tr, [0, 400, 460, 520]);   // the 400 s gap is a pause, not a cycle
  const s = tr.at(t(521), 800);
  assert.equal(s.periodMs, 60_000);
  assert.equal(s.state, 'active');
  // A gap of exactly 5 min is still kept.
  const o = new MiningTracker();
  volleys(o, [0, 300, 360]);
  assert.equal(o.at(t(361), 800).periodMs, 300_000);
});

test('only the last 12 gaps count', () => {
  const tr = new MiningTracker();
  const secs: number[] = [0];
  for (let i = 0; i < 3; i++) secs.push(secs[secs.length - 1]! + 100);   // three old 100 s gaps
  for (let i = 0; i < 12; i++) secs.push(secs[secs.length - 1]! + 60);   // twelve 60 s gaps push them out
  volleys(tr, secs.slice(0, 4));
  assert.equal(tr.at(t(secs[3]! + 1), 800).periodMs, 100_000);
  volleys(tr, secs.slice(4));
  assert.equal(tr.at(t(secs[secs.length - 1]! + 1), 800).periodMs, 60_000);
});

test('stop with a recent yield stops at once with the reason; a stop with no yield in 10 min is ignored', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));   // last volley at 180
  tr.feed(stopAt(t(185), 'HoldFull'));
  const s = tr.at(t(186), 800);
  assert.equal(s.state, 'stopped');
  assert.equal(s.reason, 'HoldFull');
  assert.equal(s.since, t(185));
  assert.equal(s.nextDue, null);
  assert.equal(s.deadline, null);
  // A volley after the stop line (another module goes on) returns to active.
  tr.feed(yieldAt(t(240), 100));
  const back = tr.at(t(241), 800);
  assert.equal(back.state, 'active');
  assert.equal(back.reason, undefined);

  // No yield in the last 10 min: the line is ignored.
  const quiet = new MiningTracker();
  volleys(quiet, run(0, 4, 60));
  quiet.feed(stopAt(t(180 + 601), 'TargetLost'));
  assert.equal(quiet.at(t(180 + 602), 800).state, 'stalled');
  // No yield at all: ignored.
  const none = new MiningTracker();
  none.feed(stopAt(t(5), 'HoldFull'));
  assert.equal(none.at(t(6), 800).state, 'unknown');
});

test('a stop line in the same second as the last volley still stops', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));
  tr.feed(stopAt(t(180), 'AsteroidDepleted'));
  assert.equal(tr.at(t(181), 800).state, 'stopped');
});

test('stalled and stopped become abandoned after 10 min, and at once on Jump, Dock or Undock', () => {
  const stalled = new MiningTracker();
  volleys(stalled, run(0, 4, 60));   // deadline 258 + PG
  assert.equal(stalled.at(t(258 + PG) + 1, 800).state, 'stalled');
  assert.equal(stalled.at(t(258 + PG + 600) - 1, 800).state, 'stalled');
  const ab = stalled.at(t(258 + PG + 600), 800);
  assert.equal(ab.state, 'abandoned');
  assert.equal(ab.since, t(858 + PG));

  const stopped = new MiningTracker();
  volleys(stopped, run(0, 4, 60));
  stopped.feed(stopAt(t(185), 'HoldFull'));
  assert.equal(stopped.at(t(185 + 600) - 1, 800).state, 'stopped');
  assert.equal(stopped.at(t(185 + 600), 800).state, 'abandoned');

  for (const n of ['Jump', 'Dock', 'Undock'] as const) {
    const tr = new MiningTracker();
    volleys(tr, run(0, 4, 60));
    tr.feed(noticeAt(t(190), n));
    const s = tr.at(t(191), 800);
    assert.equal(s.state, 'abandoned', n);
    assert.equal(s.since, t(190));
  }
  // A notice before any yield changes nothing.
  const fresh = new MiningTracker();
  fresh.feed(noticeAt(t(1), 'Jump'));
  assert.equal(fresh.at(t(2), 800).state, 'unknown');
});

test('repeated stop lines do not postpone the abandon', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));
  for (const s of [185, 185, 300, 500, 700]) tr.feed(stopAt(t(s), s === 300 ? 'TargetLost' : 'HoldFull'));
  const s = tr.at(t(185 + 599), 800);
  assert.equal(s.state, 'stopped');
  assert.equal(s.reason, 'HoldFull');
  assert.equal(tr.at(t(185 + 600), 800).state, 'abandoned');
});

test('stopped, volley, stopped between two reads is a new stop with a new since', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));
  tr.feed(stopAt(t(185), 'HoldFull'));
  assert.equal(tr.at(t(186), 800).since, t(185));
  tr.feed(yieldAt(t(240), 100));
  tr.feed(stopAt(t(245), 'AsteroidDepleted'));
  const s = tr.at(t(246), 800);
  assert.equal(s.state, 'stopped');
  assert.equal(s.reason, 'AsteroidDepleted');
  assert.equal(s.since, t(245));
});

test('stalled, volley, stalled between two reads is a new stall with a new since', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));
  const first = tr.at(t(180 + 78 + PG) + 1, 800);
  assert.equal(first.state, 'stalled');
  tr.feed(yieldAt(t(180 + 200 + PG), 100));   // late, the cycle goes on
  const second = tr.at(t(180 + 200 + PG + 78 + PG) + 1, 800);
  assert.equal(second.state, 'stalled');
  assert.equal(second.since, t(180 + 200 + PG + 78 + PG));
});

test('a pause that ends inside the grace is on time but not a cycle: P stays', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));   // P = 60 s
  tr.feed(yieldAt(t(180 + 100), 100));   // 100 s later: past nextDue + 15 s, inside the grace
  volleys(tr, [340, 400, 460]);
  const s = tr.at(t(461), 800);
  assert.equal(s.periodMs, 60_000);
  assert.equal(s.state, 'active');
});

test('after an abandon, mining starts again from learning', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));
  tr.feed(noticeAt(t(190), 'Undock'));
  tr.feed(yieldAt(t(400), 100));
  assert.equal(tr.at(t(401), 800).state, 'learning');
  volleys(tr, [470, 540]);   // a new ship: 70 s cycle
  const s = tr.at(t(541), 800);
  assert.equal(s.state, 'active');
  assert.equal(s.periodMs, 70_000);
  assert.equal(s.unitsSession, 300, 'the units of the old session are gone');
});

test('a stalled miner that resumes after 10 minutes relearns', () => {
  const tr = new MiningTracker();
  volleys(tr, run(0, 4, 60));
  tr.feed(yieldAt(t(180 + 78 + PG + 700), 100));
  assert.equal(tr.at(t(180 + 78 + PG + 701), 800).state, 'learning');
});

test('tolerance 50 % widens late and deadline', () => {
  for (const tr of [new MiningTracker({ tolerancePct: 50 }), (() => { const m = new MiningTracker(); m.setTolerance(50); return m; })()]) {
    volleys(tr, run(0, 4, 60));
    assert.equal(tr.at(t(270), 800).state, 'active');   // nextDue 240 + 30
    assert.equal(tr.at(t(270) + 1, 800).state, 'late');
    assert.equal(tr.at(t(273 + PG), 800).state, 'late');   // 240 + 30 + pause grace + 3
    assert.equal(tr.at(t(273 + PG) + 1, 800).state, 'stalled');
    assert.equal(tr.at(t(274 + PG), 800).deadline, t(273 + PG));
  }
});

test('the 5 s floor of the tolerance applies to a short cycle', () => {
  const tr = new MiningTracker();   // P = 10 s: 25 % is 2.5 s, the floor is 5 s
  volleys(tr, run(0, 4, 10));   // last volley 30, nextDue 40
  assert.equal(tr.at(t(40) + 2500, 800).state, 'active');
  assert.equal(tr.at(t(40) + 2501, 800).state, 'late');
  assert.equal(tr.at(t(48 + PG), 800).state, 'late');   // 40 + 5 + pause grace + 3
  assert.equal(tr.at(t(48 + PG) + 1, 800).state, 'stalled');
});

test('ore and constants', () => {
  const tr = new MiningTracker();
  tr.feed({ ...yieldAt(t(0), 5), ore: 'Ore A' } as GameEvent);
  assert.equal(tr.at(t(1), 800).ore, 'Ore A');
  assert.equal(MINING.learnVolleys, 3);
  assert.equal(MINING.maxGapMs, 300_000);
});

// ---- The 2026-10 real timings (tuning set) ----
// One evening of a 10-client fleet mining in parallel (sessions 0-9, correlated pauses, ~6150-6300 s each) plus one more session:
// a small sample of independent evidence. The spec formula alone (no extra wait, the default since 2026-10-30) gives many stalled-then-resumed here; an extra wait of 150 s gives none.

interface Fixture { source: string; sessions: { events: [number, string][] }[] }

/** Replays one session with the arrival of a live feed (lag 800 ms) and probes every second. */
function replay(events: [number, string][], extraWaitMs = 0): { stalledThenResumed: number; miningHours: number } {
  const tr = new MiningTracker({ extraWaitMs });
  const lag = new LagTracker();
  const base = T0;
  const ev: GameEvent[] = events.map(([s, c]) => {
    const tm = base + s * 1000;
    if (c === 'Y') return yieldAt(tm, 100);
    if (c === 'C') return critAt(tm, 10);
    if (c === 'J') return noticeAt(tm, 'Jump');
    if (c === 'U') return noticeAt(tm, 'Undock');
    return stopAt(tm, c.slice(2) as NonNullable<GameEvent['stop']>);
  });
  const end = (events.at(-1)?.[0] ?? 0) + 900;
  let i = 0;
  let open = false;
  let resumed = 0;
  let lastVolley = -1;
  for (let s = 0; s <= end; s++) {
    const now = base + s * 1000 + 800;   // wall clock: lines of second s have arrived
    while (i < ev.length && ev[i]!.rx <= now) { lag.observe(ev[i]!.t, ev[i]!.rx); tr.feed(ev[i]!); i++; }
    const snap = tr.at(lag.logNow(now), lag.lag());
    if (snap.lastVolley !== null && snap.lastVolley !== lastVolley) {
      if (open) { resumed++; open = false; }
      lastVolley = snap.lastVolley;
    }
    if (snap.state === 'stalled') open = true;
    else if (snap.state === 'stopped' || snap.state === 'abandoned') open = false;
  }
  // Mining time: the gaps of up to 5 min between yields.
  const ys = events.filter(([, c]) => c === 'Y').map(([s]) => s);
  let ms = 0;
  for (let k = 1; k < ys.length; k++) { const g = ys[k]! - ys[k - 1]!; if (g <= MINING.maxGapMs / 1000) ms += g; }
  return { stalledThenResumed: resumed, miningHours: ms / 3600 };
}

const RESUMED_AT_0 = 38;   // measured on the fixture's 17.x mining hours
const fixture = (): Fixture => JSON.parse(readFileSync(new URL('../../test/fixtures/mining-2026-10.json', import.meta.url), 'utf8')) as Fixture;
const sum = (extraWaitMs: number): { resumed: number; hours: number } => {
  let resumed = 0;
  let hours = 0;
  for (const s of fixture().sessions) {
    const r = replay(s.events, extraWaitMs);
    resumed += r.stalledThenResumed;
    hours += r.miningHours;
  }
  return { resumed, hours };
};

test('real 2026-10 sequences with an extra wait of 150 s: at most 1 stalled-then-resumed per 8 mining hours', () => {
  assert.ok(fixture().sessions.length >= 5);
  const { resumed, hours } = sum(150_000);
  assert.ok(hours > 4, `only ${hours} mining hours in the fixture`);
  assert.ok(hours > 17 && hours < 18, `${hours} mining hours`);
  assert.equal(resumed, 0);
  assert.ok(resumed * 8 <= hours, `${resumed} stalled-then-resumed in ${hours.toFixed(2)} mining hours`);
});

test('real 2026-10 sequences with no extra wait (the default): the stalls that resume are what the extra wait setting is for', () => {
  const { resumed, hours } = sum(0);
  assert.ok(resumed * 8 > hours, `${resumed} stalled-then-resumed in ${hours.toFixed(2)} mining hours`);
  assert.equal(resumed, RESUMED_AT_0);
});
