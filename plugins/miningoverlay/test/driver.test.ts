// The driver: one per character key. Its clock is a copy of CharacterState.view (packages/gamelog-state/src/status.ts): live events
// feed the lag, replayed ones do not; during the replay a key with no live event is read at its newest replayed log time, after it at
// the page clock; the tracker gets only the lag above the lowest lag seen. It steps the tracker to each event's time inside a batch, and
// a 1 s tick moves it on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent } from '@eve-cyno/plugin-api';
import { Driver, DRIVER_DEFAULTS } from '../src/logic/driver.js';
import { rowView } from '../src/logic/rows.js';
import { KEY_A, KEY_B, RETRIEVER, at, noticeAt, run, stopAt, volleys, yieldAt } from './fixtures.js';

test('defaults: tolerance 25 %, extra wait 150 s (coordinator ruling for this plugin; Multi-client keeps 0)', () => {
  assert.deepEqual({ ...DRIVER_DEFAULTS }, { tolerancePct: 25, extraWaitS: 150 });
  assert.ok(Object.isFrozen(DRIVER_DEFAULTS));
});

test('replay: before the first live event, "now" is the newest replayed log time, whatever the PC clock says', () => {
  const d = new Driver(KEY_A, { extraWaitS: 0 });
  d.feed(volleys(run(0, 4, 60), { replay: true, rx: at(5000) }));
  const v = d.view(at(5000) + 5 * 3_600_000);   // the PC clock is hours past the last replayed line
  assert.equal(v.logNow, at(180));
  assert.equal(v.snap.state, 'active', 'read at the PC clock the replayed miner would be abandoned');
  assert.equal(d.lagMs(), 0, 'no lag before a live event');
});

test('replay: replayed events never feed the lag; the first live event does', () => {
  const d = new Driver(KEY_A);
  // The newest replayed line was written 200 ms before the replay started: as a lag it would win the minimum.
  d.feed([...volleys(run(0, 3, 60), { replay: true, rx: at(120) + 200 })]);
  assert.equal(d.lagMs(), 0);
  // Live lines follow the replay within the lag window (60 s by arrival), so a replayed arrival would still count.
  d.feed([yieldAt(at(150), 100, 'Veldspar', { lag: 800 })]);
  assert.equal(d.lagMs(), 800);
  const v = d.view(at(150) + 800 + 1000);
  assert.equal(v.logNow, at(151), 'live: now is the PC clock minus the lag');
});

test('lag floor: a PC clock five minutes ahead does not delay a stall (the tracker gets only the lag above the lowest seen)', () => {
  const d = new Driver(KEY_A, { extraWaitS: 0 });
  const off = 300_800;   // clock offset plus 800 ms delay
  d.feed(volleys(run(0, 4, 60), { lag: off }));
  // deadline = 180 + 60 + max(15, 5) + 0 + max(3, 2 x 0) = 258 s; with the raw lag it would be 180 + 78 - 3 + 601.6 s.
  assert.equal(d.view(at(258) + off).snap.state, 'late');
  const s = d.view(at(258) + off + 1).snap;
  assert.equal(s.state, 'stalled');
  assert.equal(s.deadline, at(258));
});

test('lag floor: a line delay above the floor widens the lag part of the deadline (2 x the excess)', () => {
  const d = new Driver(KEY_A, { extraWaitS: 0 });
  for (const s of run(0, 4, 60)) { d.feed(volleys([s], { lag: 800 })); d.view(at(s) + 800); }
  // Lines now arrive 10 s later; once the 800 ms arrivals leave the 60 s window the lag is 10.8 s, the floor stays 0.8 s.
  for (const s of [240, 300, 360]) { d.feed(volleys([s], { lag: 10_800 })); d.view(at(s) + 10_800); }
  assert.equal(d.lagMs(), 10_800);
  const v = d.view(at(370) + 10_800);
  assert.equal(v.snap.state, 'active');
  // 360 + 60 + max(15, 5) + 0 + max(3, 2 x 10) = 455 s.
  assert.equal(v.snap.deadline, at(455));
});

test('a 500-event replay batch steps the tracker to every event: a late volley inside the batch re-stamps "since"', () => {
  const d = new Driver(KEY_A, { extraWaitS: 0, hullTypeId: RETRIEVER });
  // 500 volleys, 60 s apart, except one that comes 77 s after the one before: late (after 60 + 15 s), not stalled (deadline 78 s).
  const secs: number[] = [];
  for (let i = 0, s = 0; i < 500; i++) { secs.push(s); s += i === 249 ? 77 : 60; }
  const batch = volleys(secs, { replay: true, rx: at(secs.at(-1)! + 5) });
  assert.equal(batch.length, 500);
  d.feed(batch);
  const v = d.view(at(secs.at(-1)!) + 1);
  assert.equal(v.snap.state, 'active');
  assert.equal(v.snap.since, at(secs[250]!), 'active again since the late volley: only a step at that volley sees the late state');
  assert.equal(v.hold.fill, 500 * 10, 'every event of the batch is fed');
});

test('a batch out of order is handled in log-time order', () => {
  const a = new Driver(KEY_A, { extraWaitS: 0 }), b = new Driver(KEY_A, { extraWaitS: 0 });
  const evs = volleys(run(0, 5, 60));
  a.feed(evs);
  b.feed([...evs].reverse());
  assert.deepEqual(b.view(at(240) + 800 + 500), a.view(at(240) + 800 + 500));
});

test('a 1 s tick reaches stalled and abandoned on time (defaults: deadline = last + 60 + 15 + 150 + 3 s)', () => {
  const d = new Driver(KEY_A);
  d.feed(volleys(run(0, 4, 60)));
  let stalledAt: number | null = null, abandonedAt: number | null = null, since: number | null = null;
  for (let s = 181; s <= 1100; s++) {
    const snap = d.view(at(s) + 800).snap;
    if (snap.state === 'stalled' && stalledAt === null) { stalledAt = s; since = snap.since; }
    if (snap.state === 'abandoned' && abandonedAt === null) abandonedAt = s;
  }
  assert.equal(stalledAt, 409, 'stalled at the first tick past the deadline (408 s)');
  assert.equal(since, at(408));
  assert.equal(abandonedAt, 1008, 'abandoned 10 minutes after the deadline');
});

test('settings apply at once: extra wait 0 and tolerance 50 % move the deadline', () => {
  const d = new Driver(KEY_A);
  d.feed(volleys(run(0, 4, 60)));
  assert.equal(d.view(at(259) + 800).snap.state, 'late');
  d.setExtraWait(0);
  assert.equal(d.view(at(259) + 800).snap.state, 'stalled');
  const e = new Driver(KEY_A, { extraWaitS: 0 });
  e.feed(volleys(run(0, 4, 60)));
  e.setTolerance(50);
  assert.equal(e.view(at(273) + 800).snap.state, 'late');
  assert.equal(e.view(at(274) + 800).snap.state, 'stalled');
});

test('the driver reads only its own key, only the mining and notice kinds, and marks a key that has had a yield', () => {
  const d = new Driver(KEY_A);
  assert.equal(d.mined, false);
  d.feed([noticeAt(at(0), 'Undock'), { key: KEY_A, t: at(1), rx: at(1) + 800, kind: 'DamageIn', amount: 5 } as GameEvent]);
  assert.equal(d.mined, false);
  d.feed(volleys([10], { key: KEY_B }));
  assert.equal(d.mined, false);
  assert.equal(d.view(at(11) + 800).snap.state, 'unknown');
  d.feed(volleys([20]));
  assert.equal(d.mined, true);
});

test('the clock never goes back: a tick earlier than the last one reads the same moment', () => {
  const d = new Driver(KEY_A, { extraWaitS: 0 });
  d.feed(volleys(run(0, 4, 60)));
  const late = d.view(at(300) + 800);
  assert.equal(late.snap.state, 'stalled');
  const back = d.view(at(200) + 800);
  assert.equal(back.logNow, at(300));
  assert.equal(back.snap.state, 'stalled');
});

test('Reset hold stamps the driver\'s log "now" and returns it; a driver that saw nothing has no now', () => {
  assert.equal(new Driver(KEY_A).resetHold(), null);
  const d = new Driver(KEY_A, { hullTypeId: RETRIEVER });
  d.feed(volleys(run(0, 3, 60)));
  d.view(at(150) + 800);
  assert.equal(d.resetHold(), at(150));
  assert.equal(d.view(at(151) + 800).hold.fill, 0);
});

// ---- after the replay: the page clock -----------------------------------------------------------------------------------------------
// cynod replays the newest Gamelog of every character at any age. Once the replay is over, a key with no live line is read at the page
// clock the main page passes (this PC's clock minus the lowest lag of the keys with a live line; the PC clock when none has one).

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const replayed = (): GameEvent[] => volleys(run(0, 6, 60), { replay: true });   // last line at(300); deadline at(528)
const replayedFull = (): GameEvent[] => [...replayed(), stopAt(at(300), 'HoldFull', { replay: true })];

test('after the replay: a week-old replay of yields reads at the page clock: No data, silent 10 min', () => {
  const d = new Driver(KEY_A);
  d.feed(replayed());
  assert.equal(d.live, false);
  const v = d.view(at(300) + WEEK, 0);
  assert.equal(v.logNow, at(300) + WEEK);
  assert.equal(v.snap.state, 'abandoned');
  const r = rowView(KEY_A, v, 'h');
  assert.equal(r.state, 'nodata');
  assert.equal(r.cycle, 'silent 10 min');
});

test('after the replay: a week-old replay that ends in Hold full is No data, and mining again starts from empty (MQ2)', () => {
  const d = new Driver(KEY_A, { hullTypeId: RETRIEVER });
  d.feed(replayedFull());
  assert.equal(rowView(KEY_A, d.view(at(300) + WEEK), 'h').state, 'full', 'during the replay the replayed hold is full');
  const r = rowView(KEY_A, d.view(at(300) + WEEK, 0), 'h');
  assert.equal(r.state, 'nodata');
  assert.equal(r.cycle, 'silent 10 min');
  assert.deepEqual(d.view(at(300) + WEEK + 1000, 0).hold, { fill: 0, full: false, fullT: null, unknownOre: false });
  d.feed([yieldAt(at(300) + WEEK + 5000)]);
  assert.equal(d.view(at(300) + WEEK + 5800, 0).hold.fill, 10);
});

test('after the replay: a replayed Hold full is judged once, at the first read at the page clock: 10 min old goes, younger stays', () => {
  const old = new Driver(KEY_A);
  old.feed(replayedFull());
  assert.equal(old.view(at(900), 0).hold.full, false, 'exactly 10 minutes after the line that filled it');
  const fresh = new Driver(KEY_A);
  fresh.feed(replayedFull());
  assert.equal(fresh.view(at(899), 0).hold.full, true);
  const r = rowView(KEY_A, fresh.view(at(300) + DAY, 0), 'h');
  assert.equal(r.state, 'full', 'then it follows the live rule: it stays until an Undock, a Reset hold or the next cycle (MQ2)');
  assert.equal(r.cycle, 'hold full 24 h 00 m ago');
});

test('after the replay: a miner already stalled when the page restarts shows Stalled, then No data', () => {
  const d = new Driver(KEY_A);
  d.feed(replayed());
  assert.equal(rowView(KEY_A, d.view(at(600), 0), 'h').state, 'stalled');
  assert.equal(d.view(at(1127), 0).snap.state, 'stalled');
  assert.equal(d.view(at(1128), 0).snap.state, 'abandoned');
});

test('after the replay: a fresh replay still shows its state at the page clock', () => {
  const d = new Driver(KEY_A);
  d.feed(replayed());
  const v = d.view(at(330), 0);
  assert.equal(v.logNow, at(330));
  const r = rowView(KEY_A, v, 'h');
  assert.equal(r.state, 'mining');
  assert.equal(r.cycle, '30 s / 60 s');
});

test('after the replay: the page lag moves the page clock (this PC 100 s ahead of the log)', () => {
  const d = new Driver(KEY_A);
  d.feed(replayed());
  const v = d.view(at(600), 100_000);
  assert.equal(v.logNow, at(500));
  assert.equal(rowView(KEY_A, v, 'h').state, 'mining', 'at the PC clock alone it would be Stalled');
});

test('a live full hold is never judged: at the page clock it stays full past 10 minutes (MQ2)', () => {
  const d = new Driver(KEY_A);
  d.feed([...volleys(run(0, 6, 60)), stopAt(at(300), 'HoldFull')]);
  assert.equal(rowView(KEY_A, d.view(at(300) + 20 * 60_000 + 800, 0), 'h').state, 'full');
});

test('a key with a live line keeps its own lag; the page lag is only for keys with none', () => {
  const d = new Driver(KEY_A);
  d.feed(volleys(run(0, 6, 60), { lag: 800 }));
  assert.equal(d.live, true);
  assert.equal(d.view(at(400) + 800, 100_000).logNow, at(400));
});
