import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CombatWindow, COMBAT } from '../src/combat.js';
import { dmgIn, missIn, repIn, ewarIn, neutIn } from './events.js';

const T0 = 1_000_000;   // a whole second, so second `s` runs from T0 + 1000 s to T0 + 1000 (s + 1)
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.001, `${a} is not ${b}`);

/** One damage line of `hp` in the middle of each second in [from, to). */
function dps(w: CombatWindow, from: number, to: number, hp: number, o?: { player?: boolean; ref?: number }): void {
  for (let s = from; s < to; s++) w.feed(dmgIn(T0 + s * 1000 + 500, hp, o));
}

test('60 HP/s of NPC damage turns hot after the 2 s hold, not before', () => {
  const w = new CombatWindow({ tHot: 50 });
  dps(w, 0, 20, 60);
  assert.equal(w.at(T0 + 1999).state, 'engaged');   // second 0 is not counted before 2000
  assert.equal(w.at(T0 + 3000).state, 'engaged');
  assert.equal(w.at(T0 + 3999).state, 'engaged');
  const s = w.at(T0 + 4000);
  assert.equal(s.state, 'hot');
  near(s.dpsIn, 60);
  assert.equal(s.playerAttack, false);
});

test('one NPC volley, however large, is never hot', () => {
  for (const hp of [115, 300, 1000]) {
    const w = new CombatWindow({ tHot: 50 });
    w.feed(dmgIn(T0 + 500, hp));
    for (let ms = 0; ms <= 40_000; ms += 500) assert.notEqual(w.at(T0 + ms).state, 'hot', `${hp} HP at ${ms}`);
  }
});

test('150 HP of NPC damage every 20 s (8 HP/s on average) is never hot', () => {
  const w = new CombatWindow({ tHot: 50 });
  for (let s = 0; s < 100; s += 20) w.feed(dmgIn(T0 + s * 1000 + 500, 150));
  for (let ms = 0; ms <= 130_000; ms += 500) assert.notEqual(w.at(T0 + ms).state, 'hot', `at ${ms}`);
});

test('120 HP/s of NPC damage turns hot within 4 s', () => {
  const w = new CombatWindow({ tHot: 50 });
  dps(w, 0, 20, 120);
  assert.equal(w.at(T0 + 1999).state, 'engaged');
  assert.equal(w.at(T0 + 4000).state, 'hot');
});

test('30 HP/s of NPC damage stays engaged', () => {
  const w = new CombatWindow({ tHot: 50 });
  dps(w, 0, 20, 30);
  for (const ms of [2000, 5000, 10_000, 15_000, 20_000]) assert.equal(w.at(T0 + ms).state, 'engaged', `at ${ms}`);
  near(w.at(T0 + 20_000).dpsIn, 30);
});

test('one player hit turns hot at once', () => {
  const w = new CombatWindow({ tHot: 50 });
  assert.equal(w.at(T0).state, 'idle');
  w.feed(dmgIn(T0, 5, { player: true, ref: 9 }));
  const s = w.at(T0);
  assert.equal(s.state, 'hot');
  assert.equal(s.playerAttack, true);
  assert.equal(w.at(T0 + 9999).state, 'hot');
  const after = w.at(T0 + 10_000);
  assert.equal(after.playerAttack, false);
  assert.equal(after.state, 'cooling');
  // An NPC hit of the same size is only engaged.
  const n = new CombatWindow({ tHot: 50 });
  n.feed(dmgIn(T0, 5));
  assert.equal(n.at(T0).state, 'engaged');
});

test('hysteresis: hot is left only below 0.7 x tHot', () => {
  const steady = new CombatWindow({ tHot: 50 });
  dps(steady, 0, 30, 40);   // 40 is below tHot (50) but above 0.7 x tHot (35): never turns hot on its own
  assert.equal(steady.at(T0 + 30_000).state, 'engaged');

  const w = new CombatWindow({ tHot: 50 });
  dps(w, 0, 10, 60);
  dps(w, 10, 20, 40);
  dps(w, 20, 40, 25);
  assert.equal(w.at(T0 + 4000).state, 'hot');
  assert.equal(w.at(T0 + 21_000).state, 'hot');   // dpsIn has fallen to about 40, still above 35
  assert.ok(w.at(T0 + 21_000).dpsIn < 50);
  assert.equal(w.at(T0 + 35_000).state, 'engaged');   // settled near 25, below 35
  assert.ok(w.at(T0 + 35_000).dpsIn < 35);
});

test('setTHot applies to the seconds counted afterwards', () => {
  const w = new CombatWindow({ tHot: 50 });
  dps(w, 0, 20, 40);
  assert.equal(w.at(T0 + 3000).state, 'engaged');
  w.setTHot(30);
  assert.equal(w.at(T0 + 8000).state, 'hot');
});

test('cooling after 10 s, idle 30 s later', () => {
  const w = new CombatWindow({ tHot: 50 });
  assert.equal(w.at(T0).state, 'idle');
  w.feed(missIn(T0));
  assert.equal(w.at(T0).state, 'engaged');
  assert.equal(w.at(T0 + 9999).state, 'engaged');
  const c = w.at(T0 + COMBAT.coolAfterMs);
  assert.equal(c.state, 'cooling');
  assert.equal(c.since, T0 + 10_000);
  assert.equal(w.at(T0 + 39_999).state, 'cooling');
  const i = w.at(T0 + 10_000 + COMBAT.idleAfterMs);
  assert.equal(i.state, 'idle');
  assert.equal(i.since, T0 + 40_000);
});

test('a hostile line during cooling makes it engaged again', () => {
  const w = new CombatWindow({ tHot: 50 });
  w.feed(missIn(T0));
  assert.equal(w.at(T0 + 15_000).state, 'cooling');
  w.feed(neutIn(T0 + 16_000, 10));
  const s = w.at(T0 + 16_000);
  assert.equal(s.state, 'engaged');
  assert.equal(s.since, T0 + 16_000);
});

test('scramble and disruption last 12 s from the last attempt, jam 20 s, neut 10 s', () => {
  const w = new CombatWindow({ tHot: 50 });
  w.feed(ewarIn(T0, 'scramble'));
  let s = w.at(T0);
  assert.equal(s.tackle, 'scramble');
  assert.equal(s.tackledUntil, T0 + 12_000);
  assert.equal(w.at(T0 + 11_999).tackle, 'scramble');
  s = w.at(T0 + 12_000);
  assert.equal(s.tackle, null);
  assert.equal(s.tackledUntil, null);

  // Each line renews the flag from its own time.
  const r = new CombatWindow({ tHot: 50 });
  r.feed(ewarIn(T0, 'disruption'));
  r.feed(ewarIn(T0 + 5000, 'disruption'));
  assert.equal(r.at(T0 + 16_999).tackle, 'disruption');
  assert.equal(r.at(T0 + 16_999).tackledUntil, T0 + 17_000);
  assert.equal(r.at(T0 + 17_000).tackle, null);

  // Both at once: the scramble is reported while it lasts, the countdown runs to the later expiry, then the disruptor shows.
  const b = new CombatWindow({ tHot: 50 });
  b.feed(ewarIn(T0, 'scramble'));
  b.feed(ewarIn(T0 + 6000, 'disruption'));
  assert.equal(b.at(T0 + 8000).tackle, 'scramble');
  assert.equal(b.at(T0 + 8000).tackledUntil, T0 + 18_000);
  assert.equal(b.at(T0 + 13_000).tackle, 'disruption');
  assert.equal(b.at(T0 + 18_000).tackle, null);

  const j = new CombatWindow({ tHot: 50 });
  j.feed(ewarIn(T0, 'jam'));
  s = j.at(T0 + 19_999);
  assert.equal(s.jammedSince, T0);
  assert.equal(s.jammedUntil, T0 + 20_000);
  s = j.at(T0 + 20_000);
  assert.equal(s.jammedSince, null);
  assert.equal(s.jammedUntil, null);

  // A renewed jam keeps its start; a jam after a lapse starts afresh.
  const k = new CombatWindow({ tHot: 50 });
  k.feed(ewarIn(T0, 'jam'));
  k.feed(ewarIn(T0 + 8000, 'jam'));
  s = k.at(T0 + 27_999);
  assert.equal(s.jammedSince, T0);
  assert.equal(s.jammedUntil, T0 + 28_000);
  k.feed(ewarIn(T0 + 40_000, 'jam'));
  assert.equal(k.at(T0 + 40_000).jammedSince, T0 + 40_000);

  const n = new CombatWindow({ tHot: 50 });
  assert.equal(n.at(T0).neutUntil, null);
  n.feed(neutIn(T0, 25));
  assert.equal(n.at(T0 + 9999).neutUntil, T0 + 10_000);
  assert.equal(n.at(T0 + 10_000).neutUntil, null);
});

test('outgoing ewar sets no flag and does not engage', () => {
  const w = new CombatWindow({ tHot: 50 });
  w.feed({ ...ewarIn(T0, 'scramble'), direction: 'out' });
  w.feed({ ...ewarIn(T0, 'jam'), direction: 'out' });
  w.feed({ ...neutIn(T0, 10), kind: 'NeutOut', direction: 'out' });
  const s = w.at(T0 + 100);
  assert.equal(s.tackle, null);
  assert.equal(s.tackledUntil, null);
  assert.equal(s.jammedSince, null);
  assert.equal(s.jammedUntil, null);
  assert.equal(s.neutUntil, null);
  assert.equal(s.state, 'idle');
});

test('capacitor transfer is not a rep', () => {
  const w = new CombatWindow({ tHot: 50 });
  w.feed(repIn(T0 + 200, 100, 'capacitor', 3));
  w.feed({ ...repIn(T0 + 300, 100, 'capacitor', 3), kind: 'RepOut', direction: 'out' });
  const s = w.at(T0 + 2000);
  assert.equal(s.repIn, 0);
  assert.equal(s.repOut, 0);
  assert.equal(s.logi, 0);
  assert.equal(s.netLoss, 0);

  const a = new CombatWindow({ tHot: 50 });
  a.feed(repIn(T0 + 200, 100, 'armor', 3));
  near(a.at(T0 + 2000).repIn, 100);
});

test('repIn and logi from two sources', () => {
  const w = new CombatWindow({ tHot: 50 });
  w.feed(repIn(T0 + 100, 50, 'armor', 5));
  w.feed(repIn(T0 + 400, 70, 'shield', 6));
  w.feed(repIn(T0 + 800, 10, 'armor', 5));   // the same source again
  let s = w.at(T0 + 2000);
  near(s.repIn, 130);
  assert.equal(s.logi, 2);
  assert.equal(s.state, 'idle');   // reps alone are not hostile
  assert.equal(w.at(T0 + 10_099).logi, 2);
  s = w.at(T0 + 10_800);
  assert.equal(s.logi, 0);
});

test('attackers counts distinct sources in the last 10 s', () => {
  const w = new CombatWindow({ tHot: 50 });
  w.feed(dmgIn(T0 + 100, 10, { ref: 1 }));
  w.feed(dmgIn(T0 + 200, 10, { ref: 2 }));
  w.feed(dmgIn(T0 + 300, 10, { ref: 2 }));
  w.feed({ ...missIn(T0 + 400), entity: 'Sentry Alpha' });
  assert.equal(w.at(T0 + 1000).attackers, 3);   // refs 1, 2 and a named entity without a ref
  assert.equal(w.at(T0 + 10_350).attackers, 1);   // only the line at +400 is within 10 s
  assert.equal(w.at(T0 + 10_400).attackers, 0);
});

test('a line of the same second arriving 900 ms late still counts', () => {
  const w = new CombatWindow({ tHot: 50 });
  w.feed(dmgIn(T0 + 5200, 40));
  assert.equal(w.at(T0 + 6900).dpsIn, 0);   // second 5 ended at 6000 and counts from 7000
  w.feed(dmgIn(T0 + 5800, 30));   // 900 ms after the second ended
  near(w.at(T0 + 7000).dpsIn, 70);
});

test('netLoss is the worst 3 s mean in the last 10 s', () => {
  const w = new CombatWindow({ tHot: 50 });
  // damage 90 in seconds 3, 4 and 5; 30 HP of reps in second 4.
  for (const s of [3, 4, 5]) w.feed(dmgIn(T0 + s * 1000 + 500, 90));
  w.feed(repIn(T0 + 4600, 30, 'armor', 7));
  // net per second: 90, 60, 90 => mean 80.
  near(w.at(T0 + 12_000).netLoss, 80);   // seconds 1..10 are counted and in the window
  // Seconds 3..5 have left the window once the last counted second is 15 (window 6..15).
  near(w.at(T0 + 17_000).netLoss, 0);

  // Reps above damage are not a loss.
  const r = new CombatWindow({ tHot: 50 });
  r.feed(dmgIn(T0 + 500, 10));
  r.feed(repIn(T0 + 600, 100, 'shield', 7));
  assert.equal(r.at(T0 + 4000).netLoss, 0);
});

test('a lone player hit does not leave hot latched after a long silence', () => {
  const w = new CombatWindow({ tHot: 50 });
  w.feed(dmgIn(T0, 5, { player: true, ref: 9 }));
  assert.equal(w.at(T0).state, 'hot');
  assert.equal(w.at(T0 + 30_000).state, 'cooling');
  w.feed(missIn(T0 + 60_000));
  assert.equal(w.at(T0 + 60_000).state, 'engaged');
});

test('after the averages decay, the next fight seeds afresh and turns hot after the hold', () => {
  const w = new CombatWindow({ tHot: 50 });
  dps(w, 0, 10, 60);
  assert.equal(w.at(T0 + 10_000).state, 'hot');
  assert.equal(w.at(T0 + 50_000).state, 'idle');
  assert.equal(w.at(T0 + 50_000).dpsIn, 0);
  dps(w, 60, 80, 60);
  assert.equal(w.at(T0 + 63_999).state, 'engaged');
  const s = w.at(T0 + 64_000);
  assert.equal(s.state, 'hot');
  near(s.dpsIn, 60);
});

test('tackledSince: the first line of an unbroken run of scramble and disruption, a new run after a gap', () => {
  const w = new CombatWindow({ tHot: 50 });
  assert.equal(w.at(T0).tackledSince, null);
  w.feed(ewarIn(T0, 'scramble'));
  w.feed(ewarIn(T0 + 6000, 'disruption'));
  w.feed(ewarIn(T0 + 11_000, 'scramble'));
  assert.equal(w.at(T0 + 12_000).tackledSince, T0);
  assert.equal(w.at(T0 + 22_999).tackledSince, T0);
  assert.equal(w.at(T0 + 23_000).tackledSince, null);
  w.feed(ewarIn(T0 + 40_000, 'disruption'));
  assert.equal(w.at(T0 + 40_000).tackledSince, T0 + 40_000);
  // A line of the same run that arrives late moves the start back.
  w.feed(ewarIn(T0 + 38_000, 'scramble'));
  assert.equal(w.at(T0 + 41_000).tackledSince, T0 + 38_000);
});
