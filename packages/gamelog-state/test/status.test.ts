import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CharacterState, CHIP_ORDER, CHIP_LEVEL, VERIFIED, DEFAULT_OPTIONS, QUIET_MS, UNSUPPORTED, urgency,
} from '../src/status.js';
import type { ChipId, StatusView, LogMeta } from '../src/status.js';
import type { GameEvent } from '../src/types.js';
import { yieldAt, stopAt, dmgIn, repIn, ewarIn, noticeAt } from './events.js';

const T0 = 1_000_000_000_000;   // a whole second
const t = (s: number): number => T0 + s * 1000;
const LAG = 800;   // the default lag of test/events.ts
/** This PC's clock for log second `s`. */
const pc = (s: number, lag = LAG): number => t(s) + lag;
const ids = (v: StatusView): ChipId[] => v.chips.map((c) => c.id);
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 0.001, `${a} is not ${b}`);
const meta = (o: Partial<LogMeta> = {}): LogMeta => ({ present: true, lastLineAt: null, parsedShare: 1, eventLines: 0, ...o });

/** Three volleys 60 s apart (0, 60, 120 s): the cycle is learned, the deadline is 120 + 78 s. */
function mine(s: CharacterState, o?: { lag?: number }): void {
  for (const x of [0, 60, 120]) s.feed(yieldAt(t(x), 100, o));
}
/** One incoming player hit per second in [from, to): hot at once, and the damage and rep sums are steady. */
function fight(s: CharacterState, from: number, to: number, o?: { rep?: number; dmg?: number; lag?: number }): void {
  for (let x = from; x < to; x++) {
    s.feed(dmgIn(t(x) + 500, o?.dmg ?? 120, { player: true, ref: 1, lag: o?.lag }));
    if (o?.rep) s.feed(repIn(t(x) + 500, o.rep, 'shield', 2, { lag: o?.lag }));
  }
}

/** One incoming rep per second in [from, to). */
function reps(s: CharacterState, from: number, to: number, hp: number, resource: 'shield' | 'armor' | 'hull' = 'shield'): void {
  for (let x = from; x < to; x++) s.feed(repIn(t(x) + 500, hp, resource, 2));
}

test('the chip tables agree: order, levels, every chip verified in v1', () => {
  assert.deepEqual([...CHIP_ORDER], ['tackled', 'attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired', 'miningActive', 'quiet', 'unsupported']);
  assert.equal(new Set(CHIP_ORDER).size, 9);
  for (const id of CHIP_ORDER) assert.equal(VERIFIED[id], true, id);
  assert.deepEqual(
    CHIP_ORDER.map((id) => CHIP_LEVEL[id]),
    ['alert', 'alert', 'attention', 'attention', 'attention', 'info', 'ok', 'info', 'info'],
  );
  assert.equal(DEFAULT_OPTIONS.tHot, 50);
  assert.equal(DEFAULT_OPTIONS.tolerancePct, 25);
  assert.equal(DEFAULT_OPTIONS.unverified, false);
  for (const id of CHIP_ORDER) assert.equal(DEFAULT_OPTIONS.chips[id], true, id);
  assert.equal(QUIET_MS, 600_000);
  assert.deepEqual({ ...UNSUPPORTED }, { minLines: 20, maxShare: 0.5 });
});

test('priority follows the spec order', () => {
  // Tackled, attack, jammed, mining stopped, quiet and unsupported at once.
  const a = new CharacterState();
  mine(a);
  a.feed(stopAt(t(125), 'HoldFull'));
  a.feed(ewarIn(t(126), 'jam'));
  a.feed(ewarIn(t(128), 'scramble'));
  fight(a, 128, 130);
  a.meta(meta({ lastLineAt: pc(130) - QUIET_MS, parsedShare: 0.4, eventLines: 20 }));
  const va = a.view(pc(130));
  assert.deepEqual(ids(va), ['tackled', 'attack', 'jammed', 'miningStopped', 'quiet', 'unsupported']);
  assert.equal(va.level, 'alert');
  assert.equal(va.frame, 'alert');

  // Mining stalled, being repaired and quiet.
  const b = new CharacterState();
  mine(b);
  reps(b, 205, 210, 80);
  b.meta(meta({ lastLineAt: pc(211) - QUIET_MS }));
  const vb = b.view(pc(211));
  assert.deepEqual(ids(vb), ['miningStalled', 'repaired', 'quiet']);

  // Being repaired and mining active.
  const c = new CharacterState();
  mine(c);
  reps(c, 125, 130, 80, 'armor');
  assert.deepEqual(ids(c.view(pc(131))), ['repaired', 'miningActive']);

  // Whatever the mix, a view is sorted by CHIP_ORDER.
  for (const v of [va, vb]) {
    const ranks = ids(v).map((id) => CHIP_ORDER.indexOf(id));
    assert.deepEqual(ranks, [...ranks].sort((x, y) => x - y));
  }
});

test('attack and repairs share one chip with both numbers', () => {
  const s = new CharacterState();
  fight(s, 0, 10, { rep: 80 });
  const v = s.view(pc(10));
  assert.deepEqual(ids(v), ['attack']);   // no separate repaired chip
  const c = v.chips[0]!;
  assert.equal(c.level, 'alert');
  near(c.dpsIn, 120);
  near(c.repIn, 80);
  assert.ok(c.since >= t(0) && c.since <= t(2), 'since is when it turned hot');
  // Without reps the chip carries dpsIn only.
  const n = new CharacterState();
  fight(n, 0, 10);
  const nc = n.view(pc(10)).chips[0]!;
  near(nc.dpsIn, 120);
  assert.equal('repIn' in nc, false);
});

test('repaired alone is info', () => {
  const s = new CharacterState();
  for (let x = 0; x < 10; x++) s.feed(repIn(t(x) + 500, 80, 'shield', 2));
  const v = s.view(pc(10));
  assert.deepEqual(ids(v), ['repaired']);
  const c = v.chips[0]!;
  assert.equal(c.level, 'info');
  near(c.repIn, 80);
  assert.equal('dpsIn' in c, false);
  assert.equal(v.level, 'info');
  assert.equal(v.frame, 'none');
  // Hull reps count too (their phrases are unverified, rare).
  const h = new CharacterState();
  for (let x = 0; x < 5; x++) h.feed(repIn(t(x) + 500, 50, 'hull', 2));
  assert.deepEqual(ids(h.view(pc(5))), ['repaired']);
  // The spell ends once the reps stop and the average has decayed.
  assert.deepEqual(ids(s.view(pc(40))), []);
  // A capacitor transfer is not a rep.
  const k = new CharacterState();
  k.feed(repIn(t(0), 80, 'capacitor', 2));
  assert.deepEqual(ids(k.view(pc(5))), []);
});

test('jammed and repaired absent until unverified is on', () => {
  const unverified: Record<ChipId, boolean> = { ...VERIFIED, jammed: false, repaired: false };
  const s = new CharacterState(undefined, unverified);
  s.feed(ewarIn(t(0), 'jam'));
  for (let x = 0; x < 5; x++) s.feed(repIn(t(x) + 500, 80, 'shield', 2));
  s.feed(ewarIn(t(4), 'scramble'));
  assert.deepEqual(ids(s.view(pc(5))), ['tackled']);   // the verified chips are there
  assert.deepEqual(s.take(pc(5)).map((x) => x.chip), ['tackled']);
  assert.equal(s.view(pc(5)).frame, 'alert');
  s.setOptions({ unverified: true });
  assert.deepEqual(ids(s.view(pc(5))), ['tackled', 'jammed', 'repaired']);
  s.setOptions({ unverified: false });
  assert.deepEqual(ids(s.view(pc(5))), ['tackled']);
  // An unverified chip raises no frame either.
  const j = new CharacterState(undefined, unverified);
  j.feed(ewarIn(t(0), 'jam'));
  assert.equal(j.view(pc(25)).chips.length, 0);
  // The shipped table has no unverified chip, so by default they show.
  const d = new CharacterState();
  d.feed(ewarIn(t(0), 'jam'));
  assert.deepEqual(ids(d.view(pc(5))), ['jammed']);
});

test('jammed after 2 s; tackle and stop at once', () => {
  const j = new CharacterState();
  j.feed(ewarIn(t(0), 'jam'));
  assert.deepEqual(ids(j.view(t(1) + 999 + LAG)), []);
  const v = j.view(pc(2));
  assert.deepEqual(ids(v), ['jammed']);
  assert.equal(v.chips[0]!.since, t(0));
  assert.equal(v.chips[0]!.until, t(20));
  assert.deepEqual(ids(j.view(pc(19))), ['jammed']);
  assert.deepEqual(ids(j.view(pc(20))), []);

  const k = new CharacterState();
  k.feed(ewarIn(t(0), 'scramble'));
  const vk = k.view(pc(0));
  assert.deepEqual(ids(vk), ['tackled']);
  assert.equal(vk.chips[0]!.tackle, 'scramble');
  assert.equal(vk.chips[0]!.since, t(0));
  assert.equal(vk.chips[0]!.until, t(12));
  const d = new CharacterState();
  d.feed(ewarIn(t(0), 'disruption'));
  assert.equal(d.view(pc(0)).chips[0]!.tackle, 'disruption');

  const m = new CharacterState();
  mine(m);
  m.feed(stopAt(t(125), 'AsteroidDepleted'));
  const vm = m.view(pc(125));
  assert.deepEqual(ids(vm), ['miningStopped']);
  assert.equal(vm.chips[0]!.reason, 'AsteroidDepleted');
  assert.equal(vm.chips[0]!.since, t(125));
  assert.equal(vm.chips[0]!.lastVolley, t(120));
  assert.equal(vm.frame, 'attention');

  // A stop line from a character that did not mine is not a mining stop.
  const r = new CharacterState();
  r.feed(stopAt(t(5), 'TargetLost'));
  assert.deepEqual(ids(r.view(pc(5))), []);
});

test('mining stalled carries the cycle and the last volley; mining active the same', () => {
  const s = new CharacterState();
  mine(s);
  const a = s.view(pc(130));
  assert.deepEqual(ids(a), ['miningActive']);
  assert.equal(a.chips[0]!.level, 'ok');
  assert.equal(a.chips[0]!.expectedMs, 60_000);
  assert.equal(a.chips[0]!.lastVolley, t(120));
  assert.equal(a.late, false);
  // 120 s + 60 s + 15 s tolerance = 195 s: late, still active, a tooltip hint only.
  const l = s.view(pc(196));
  assert.deepEqual(ids(l), ['miningActive']);
  assert.equal(l.late, true);
  assert.equal(l.frame, 'none');
  // The deadline is 120 + 60 + 15 + 3 = 198 s (no extra wait).
  assert.deepEqual(ids(s.view(pc(198))), ['miningActive']);
  const st = s.view(pc(199));
  assert.deepEqual(ids(st), ['miningStalled']);
  assert.equal(st.chips[0]!.expectedMs, 60_000);
  assert.equal(st.chips[0]!.lastVolley, t(120));
  assert.equal(st.chips[0]!.since, t(198));
  assert.equal(st.frame, 'attention');
  assert.equal(st.level, 'attention');
  // A jump ends it.
  s.feed(noticeAt(t(200), 'Jump'));
  assert.deepEqual(ids(s.view(pc(201))), []);
});

test('a switched-off chip is never produced', () => {
  const chips = { ...DEFAULT_OPTIONS.chips };
  const s = new CharacterState({ chips: { ...chips, tackled: false, attack: false, miningActive: false } });
  mine(s);
  s.feed(ewarIn(t(125), 'scramble'));
  fight(s, 125, 130, { rep: 50 });
  s.feed(ewarIn(t(126), 'jam'));
  const v = s.view(pc(130));
  assert.deepEqual(ids(v), ['jammed', 'repaired']);   // with attack off, the reps get their own chip
  assert.deepEqual(s.take(pc(130)).map((x) => x.chip), ['jammed']);
  assert.equal(v.frame, 'attention');
  s.setOptions({ chips: { ...chips, jammed: false, repaired: false, attack: false } });
  const w = s.view(pc(131));
  assert.deepEqual(ids(w), ['tackled', 'miningActive']);
  s.setOptions({ chips });
  assert.ok(ids(s.view(pc(131))).includes('attack'));
  // setOptions with a partial chips map keeps the other switches.
  s.setOptions({ chips: { ...chips, tackled: false } });
  assert.equal(ids(s.view(pc(131))).includes('tackled'), false);
});

test('quiet only with a window, after 10 min', () => {
  const last = pc(100);
  const s = new CharacterState();
  s.meta(meta({ present: false, lastLineAt: last }));
  assert.deepEqual(ids(s.view(last + QUIET_MS + 1000)), []);   // no window
  s.meta(meta({ present: true, lastLineAt: last }));
  assert.deepEqual(ids(s.view(last + QUIET_MS - 1)), []);
  const v = s.view(last + QUIET_MS);
  assert.deepEqual(ids(v), ['quiet']);
  assert.equal(v.chips[0]!.level, 'info');
  assert.equal(v.frame, 'none');
  // No line ever seen: there is no time to measure from.
  s.meta(meta({ present: true, lastLineAt: null }));
  assert.deepEqual(ids(s.view(last + 10 * QUIET_MS)), []);
});

test('unsupported at 20 lines and share 0.4, not at 19', () => {
  const s = new CharacterState();
  s.meta(meta({ parsedShare: 0.4, eventLines: 19 }));
  assert.deepEqual(ids(s.view(pc(5))), []);
  s.meta(meta({ parsedShare: 0.4, eventLines: 20 }));
  const v = s.view(pc(6));
  assert.deepEqual(ids(v), ['unsupported']);
  assert.equal(v.chips[0]!.level, 'info');
  s.meta(meta({ parsedShare: 0.5, eventLines: 200 }));
  assert.deepEqual(ids(s.view(pc(7))), []);   // 0.5 is not below 0.5
  s.meta(meta({ parsedShare: 0.49, eventLines: 200 }));
  assert.deepEqual(ids(s.view(pc(8))), ['unsupported']);
});

test('frame levels', () => {
  const frame = (s: CharacterState, x: number): string => s.view(pc(x)).frame;
  assert.equal(frame(new CharacterState(), 0), 'none');

  // Combat engaged (NPC damage below T_hot) is attention, with no chip.
  const e = new CharacterState();
  for (let x = 0; x < 6; x++) e.feed(dmgIn(t(x) + 500, 10));
  const ve = e.view(pc(6));
  assert.deepEqual([ve.frame, ve.level, ve.chips.length], ['attention', 'attention', 0]);

  // Hot is alert.
  const h = new CharacterState();
  fight(h, 0, 5);
  assert.equal(frame(h, 5), 'alert');
  // Tackled is alert.
  const k = new CharacterState();
  k.feed(ewarIn(t(0), 'scramble'));
  assert.equal(frame(k, 1), 'alert');
  // Jammed, stopped, stalled: attention.
  const j = new CharacterState();
  j.feed(ewarIn(t(0), 'jam'));
  assert.equal(frame(j, 12), 'attention');   // combat has cooled (10 s); the jam chip holds the frame
  assert.deepEqual(ids(j.view(pc(12))), ['jammed']);
  assert.equal(frame(j, 21), 'none');
  const st = new CharacterState();
  mine(st);
  st.feed(stopAt(t(125), 'HoldFull'));
  assert.equal(frame(st, 126), 'attention');
  const sl = new CharacterState();
  mine(sl);
  assert.equal(frame(sl, 130), 'none');
  assert.equal(frame(sl, 199), 'attention');
  // Alert wins over attention.
  fight(st, 126, 130);
  assert.equal(frame(st, 130), 'alert');
  // Info chips do not colour the frame.
  const q = new CharacterState();
  q.meta(meta({ parsedShare: 0, eventLines: 50 }));
  const vq = q.view(pc(0));
  assert.deepEqual([vq.frame, vq.level], ['none', 'info']);
});

test('take: one transition per rising edge', () => {
  const s = new CharacterState();
  assert.deepEqual(s.take(pc(0)), []);
  s.feed(ewarIn(t(1), 'scramble'));
  assert.deepEqual(s.take(pc(1)), [{ chip: 'tackled', at: t(1) }]);
  assert.deepEqual(s.take(pc(2)), []);
  s.feed(ewarIn(t(8), 'scramble'));   // renewed: still the same spell
  assert.deepEqual(s.take(pc(9)), []);
  assert.deepEqual(s.take(pc(25)), []);   // expired
  s.feed(ewarIn(t(30), 'scramble'));   // a new spell
  assert.deepEqual(s.take(pc(30)), [{ chip: 'tackled', at: t(30) }]);

  // Two edges in one take; info and ok chips never transition.
  const m = new CharacterState();
  mine(m);
  assert.deepEqual(m.take(pc(130)), []);   // mining active is ok, not an alert
  m.feed(ewarIn(t(131), 'jam'));
  m.feed(ewarIn(t(131), 'disruption'));
  m.feed(repIn(t(132), 80, 'shield', 2));
  assert.deepEqual(m.take(pc(134)).map((x) => x.chip), ['tackled', 'jammed']);
  // Mining stalls: one edge; it stays one.
  assert.deepEqual(m.take(pc(199)), [{ chip: 'miningStalled', at: t(198) }]);
  assert.deepEqual(m.take(pc(200)), []);
  assert.deepEqual(m.take(pc(250)), []);

  // Mining stopped, then attack.
  const a = new CharacterState();
  mine(a);
  a.feed(stopAt(t(125), 'HoldFull'));
  a.feed(dmgIn(t(126), 5, { player: true, ref: 3 }));
  assert.deepEqual(a.take(pc(127)).map((x) => x.chip), ['attack', 'miningStopped']);
});

test('historical: replay events build state, take() stays empty', () => {
  const rp = (e: GameEvent): GameEvent => ({ ...e, replay: true });
  const s = new CharacterState();
  for (const x of [0, 60, 120]) s.feed(rp(yieldAt(t(x), 100)));
  s.feed(rp(stopAt(t(125), 'HoldFull')));
  s.feed(rp(ewarIn(t(126), 'scramble')));
  s.feed(rp(dmgIn(t(127), 5, { player: true, ref: 3 })));
  // The state is built: a view over that moment shows it. No transition, then or later.
  const v = s.view(pc(128));
  assert.deepEqual(ids(v), ['tackled', 'attack', 'miningStopped']);
  assert.deepEqual(s.take(pc(128)), []);
  assert.deepEqual(s.take(pc(129)), []);

  // A live edge after the replay is reported.
  s.feed(ewarIn(t(130), 'jam'));
  assert.deepEqual(s.take(pc(133)), [{ chip: 'jammed', at: t(130) }]);

  // A live event straight after replay events (before any take) still reports its own edge, and only that.
  const r = new CharacterState();
  r.feed(rp(ewarIn(t(0), 'scramble')));
  r.view(pc(1));
  r.feed(ewarIn(t(2), 'jam'));
  assert.deepEqual(r.take(pc(4)), [{ chip: 'jammed', at: t(2) }]);

  // Replay events leave the lag alone (their rx is when the replay began): a live view is in log time of the live events.
  const l = new CharacterState();
  l.feed({ ...dmgIn(t(990), 1), rx: t(990) - 5000, replay: true });
  l.feed(ewarIn(t(1000), 'scramble'));
  assert.deepEqual(ids(l.view(pc(1011))), ['tackled']);   // a lag of -5 s would have lapsed it
  assert.deepEqual(l.take(pc(1011)), [{ chip: 'tackled', at: t(1000) }]);
});

test('urgency: tackled beats stalled; ties by the longest time', () => {
  const tackled = new CharacterState();
  tackled.feed(ewarIn(t(190), 'scramble'));
  const stalled = new CharacterState();
  mine(stalled);
  const none = new CharacterState();
  const at = pc(199);
  const vt = tackled.view(at);
  const vs = stalled.view(at);
  const vn = none.view(at);
  assert.deepEqual(ids(vt), ['tackled']);
  assert.deepEqual(ids(vs), ['miningStalled']);
  assert.deepEqual(urgency(vt), [0, t(190)]);
  assert.deepEqual(urgency(vs), [CHIP_ORDER.indexOf('miningStalled'), t(198)]);
  assert.deepEqual(urgency(vn), [CHIP_ORDER.length, 0]);
  const sorted = [vn, vs, vt].sort((a, b) => {
    const [ra, sa] = urgency(a);
    const [rb, sb] = urgency(b);
    return ra - rb || sa - sb;
  });
  assert.deepEqual(sorted, [vt, vs, vn]);

  // Same chip: the one that has held longer is first.
  const early = new CharacterState();
  early.feed(ewarIn(t(100), 'scramble'));
  const late = new CharacterState();
  late.feed(ewarIn(t(105), 'scramble'));
  const ve = early.view(pc(106));
  const vl = late.view(pc(106));
  assert.deepEqual(urgency(ve), [0, t(100)]);
  assert.deepEqual(urgency(vl), [0, t(105)]);
  assert.ok(urgency(ve)[1] < urgency(vl)[1]);
});

test('PC clock skew gives the same view', () => {
  // The same story in log time; this PC's clock is `lag` ms ahead of EVE's (negative: behind). Times in the view are log time.
  const story = (lag: number): { views: StatusView[]; takes: unknown[] } => {
    const s = new CharacterState();
    const o = { lag };
    for (const x of [0, 60, 120]) s.feed(yieldAt(t(x), 100, o));
    s.feed(ewarIn(t(190), 'scramble', o));
    fight(s, 195, 200, { rep: 40, lag });
    const last = pc(200, lag);
    s.meta(meta({ lastLineAt: last, parsedShare: 1, eventLines: 30 }));
    const views = [s.view(pc(201, lag)), s.view(pc(201, lag) + 500)];
    const takes = [s.take(pc(201, lag) + 500)];
    s.feed(stopAt(t(203), 'HoldFull', o));
    views.push(s.view(pc(204, lag)));
    takes.push(s.take(pc(204, lag)));
    // Later still: quiet, and the stall has been abandoned.
    s.meta(meta({ lastLineAt: last, parsedShare: 1, eventLines: 30 }));
    views.push(s.view(last + QUIET_MS + 1000 + 1000));
    takes.push(s.take(last + QUIET_MS + 2000));
    return { views, takes };
  };
  const base = story(0);
  assert.deepEqual(ids(base.views[0]!), ['tackled', 'attack', 'miningStalled']);
  assert.deepEqual(base.takes[0], [{ chip: 'tackled', at: t(190) }, { chip: 'attack', at: base.views[0]!.chips[1]!.since }, { chip: 'miningStalled', at: t(198) }]);
  assert.ok(ids(base.views[3]!).includes('quiet'));
  for (const lag of [-90_000, 300_000]) {
    const o = story(lag);
    assert.deepEqual(o.views, base.views, `views at lag ${lag}`);
    assert.deepEqual(o.takes, base.takes, `transitions at lag ${lag}`);
  }
});

test('setOptions: tHot and tolerance reach the trackers', () => {
  // 60 HP/s of NPC damage is hot at tHot 50, not at 200.
  const hot = (o?: { tHot: number }): boolean => {
    const s = new CharacterState(o);
    for (let x = 0; x < 20; x++) s.feed(dmgIn(t(x) + 500, 60));
    return ids(s.view(pc(20))).includes('attack');
  };
  assert.equal(hot(), true);
  assert.equal(hot({ tHot: 200 }), false);
  const s = new CharacterState();
  for (let x = 0; x < 20; x++) s.feed(dmgIn(t(x) + 500, 60));
  s.setOptions({ tHot: 200 });
  // The trackers get the new value for the seconds counted from now on; a fresh fight at 60 stays below 200.
  const f = new CharacterState();
  f.setOptions({ tHot: 200 });
  for (let x = 0; x < 20; x++) f.feed(dmgIn(t(x) + 500, 60));
  assert.equal(ids(f.view(pc(20))).includes('attack'), false);

  // Tolerance 25 % of a 60 s cycle: stalled at 199 s. At 100 %: the deadline is 120 + 60 + 60 + 3 = 243 s.
  const m = new CharacterState();
  mine(m);
  m.setOptions({ tolerancePct: 100 });
  assert.deepEqual(ids(m.view(pc(199))), ['miningActive']);
  assert.deepEqual(ids(m.view(pc(244))), ['miningStalled']);
});

test('replay under PC clock skew: a replayed chip never raises a transition (both paths)', () => {
  for (const lag of [0, 300_000, -90_000]) {
    const o = { lag };
    const rp = (e: GameEvent): GameEvent => ({ ...e, replay: true });
    // Path 1: replay, then a live event, then take.
    const a = new CharacterState();
    a.feed(rp(ewarIn(t(0), 'scramble', o)));
    a.feed(ewarIn(t(2), 'jam', o));
    assert.deepEqual(a.take(pc(4, lag)), [{ chip: 'jammed', at: t(2) }], `path 1, lag ${lag}`);
    assert.deepEqual(a.take(pc(5, lag)), [], `path 1 again, lag ${lag}`);
    // Path 2: replay, take (before any live line), live event, take.
    const b = new CharacterState();
    b.feed(rp(ewarIn(t(0), 'scramble', o)));
    assert.deepEqual(b.take(pc(1, lag)), [], `path 2 first take, lag ${lag}`);
    b.feed(ewarIn(t(2), 'jam', o));
    assert.deepEqual(b.take(pc(4, lag)), [{ chip: 'jammed', at: t(2) }], `path 2, lag ${lag}`);
    assert.deepEqual(b.take(pc(5, lag)), [], `path 2 again, lag ${lag}`);
  }
});

test('a view before the first live line does not swallow the live damage that follows (skew +300 s)', () => {
  for (const lag of [300_000, -90_000, 0]) {
    const s = new CharacterState();
    s.feed({ ...dmgIn(t(0), 5, { lag }), replay: true });
    s.view(pc(5, lag));   // PC time before any live sample
    fight(s, 10, 20, { lag });
    const c = s.view(pc(21, lag)).chips.find((x) => x.id === 'attack');
    assert.ok(c, `attack chip at lag ${lag}`);
    near(c.dpsIn, 120);
  }
});

test('lagMs, toPc and toLog convert between log time and this PC\'s clock', () => {
  const s = new CharacterState();
  assert.equal(s.lagMs(), 0);
  assert.equal(s.toPc(t(5)), t(5));
  assert.equal(s.toLog(t(5)), t(5));
  s.feed({ ...ewarIn(t(0), 'scramble'), replay: true, rx: t(0) + 77_000 });
  assert.equal(s.lagMs(), 0);   // replay does not feed the lag
  s.feed(ewarIn(t(10), 'scramble', { lag: 300_000 }));
  assert.equal(s.lagMs(), 300_000);
  assert.equal(s.toPc(t(10)), t(10) + 300_000);
  assert.equal(s.toLog(t(10) + 300_000), t(10));
  const v = s.view(s.toPc(t(11)));
  assert.equal(s.toPc(v.chips[0]!.until!), t(22) + 300_000);
  const n = new CharacterState();
  n.feed(ewarIn(t(10), 'scramble', { lag: -90_000 }));
  assert.equal(n.lagMs(), -90_000);
  assert.equal(n.toLog(t(10) - 90_000), t(10));
});

test('default options are frozen and not shared', () => {
  assert.ok(Object.isFrozen(DEFAULT_OPTIONS.chips));
  const s = new CharacterState();
  s.setOptions({ chips: { ...DEFAULT_OPTIONS.chips, quiet: false } });
  assert.equal(DEFAULT_OPTIONS.chips.quiet, true);
});

test('NPC damage below tHot raises no attack chip and no take() edge: volleys 20 s apart', () => {
  const s = new CharacterState();
  const edges: string[] = [];
  for (let x = 0; x < 130; x++) {
    if (x < 100 && x % 20 === 0) s.feed(dmgIn(t(x) + 500, 150));
    assert.ok(!ids(s.view(pc(x))).includes('attack'), `attack chip at ${x}`);
    edges.push(...s.take(pc(x)).map((e) => e.chip));
  }
  assert.deepEqual(edges, []);
});

test('a header-only log (lastLineAt 0) does not show quiet', () => {
  const s = new CharacterState();
  s.meta(meta({ lastLineAt: 0 }));
  assert.ok(!ids(s.view(pc(1))).includes('quiet'));
  assert.ok(!ids(s.view(pc(7200))).includes('quiet'));
});

test('setOptions: the extra wait delays Mining stalled by exactly that many seconds', () => {
  const s = new CharacterState();
  mine(s);
  s.setOptions({ stallExtraWaitMs: 60_000 });   // the deadline is 198 s + 60 s
  assert.deepEqual(ids(s.view(pc(199))), ['miningActive']);
  assert.deepEqual(ids(s.view(pc(258))), ['miningActive']);
  assert.deepEqual(ids(s.view(pc(259))), ['miningStalled']);
  assert.equal(s.view(pc(259)).chips[0]!.since, t(258));
  const z = new CharacterState();
  mine(z);
  z.setOptions({ stallExtraWaitMs: 60_000 });
  z.setOptions({ stallExtraWaitMs: 0 });
  assert.deepEqual(ids(z.view(pc(199))), ['miningStalled']);
  assert.equal(z.view(pc(199)).chips[0]!.since, t(198));
});

// ---- holds ---------------------------------------------------------------------------------------------------------------------------------
import { HOLD_IDS, HOLD_DEFAULT_MS } from '../src/status.js';
import type { StateOptions } from '../src/status.js';
const hold = (o: Partial<StateOptions['holdMs']>): Partial<StateOptions> => ({ holdMs: { ...HOLD_DEFAULT_MS, ...o } });
/** The first whole log second in [from, to] at which `id` is not shown (the view is read every second, as the engine does). */
function endsAt(s: CharacterState, id: ChipId, from: number, to: number): number | null {
  for (let x = from; x <= to; x++) if (!ids(s.view(pc(x))).includes(id)) return x;
  return null;
}

test('holds: ids and the engine defaults are today\'s behaviour', () => {
  assert.deepEqual([...HOLD_IDS], ['tackled', 'attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired']);
  assert.deepEqual({ ...DEFAULT_OPTIONS.holdMs }, { tackled: 12_000, attack: 0, jammed: 20_000, miningStopped: 600_000, miningStalled: 600_000, repaired: 0 });
});

test('holds: tackled lasts from the last line by the hold; a change applies to a tackle already running', () => {
  const s = new CharacterState(hold({ tackled: 30_000 }));
  s.feed(ewarIn(t(1), 'scramble'));
  s.feed(ewarIn(t(5), 'disruption'));
  assert.equal(endsAt(s, 'tackled', 2, 60), 35);
  const u = new CharacterState(hold({ tackled: 30_000 }));   // a fresh state: the view above ran past the end, and an ended flag stays ended
  u.feed(ewarIn(t(1), 'scramble'));
  u.feed(ewarIn(t(5), 'disruption'));
  assert.equal(u.view(pc(34)).chips[0]?.until, t(35));
  const r = new CharacterState();   // default 12 s
  r.feed(ewarIn(t(1), 'scramble'));
  assert.ok(ids(r.view(pc(10))).includes('tackled'));
  r.setOptions(hold({ tackled: 30_000 }));
  assert.equal(endsAt(r, 'tackled', 11, 60), 31);
  r.setOptions(hold({ tackled: 12_000 }));   // back: the running flag shortens, it is already past 13
  assert.ok(!ids(r.view(pc(32))).includes('tackled'));
});

test('holds: jammed lasts from the last jam line by the hold', () => {
  const s = new CharacterState(hold({ jammed: 40_000 }));
  s.feed(ewarIn(t(1), 'jam'));
  s.feed(ewarIn(t(3), 'jam'));
  assert.equal(endsAt(s, 'jammed', 4, 80), 43);
  const r = new CharacterState();
  r.feed(ewarIn(t(1), 'jam'));
  r.setOptions(hold({ jammed: 60_000 }));
  assert.equal(endsAt(r, 'jammed', 4, 90), 61);
});

const npcFight = (s: CharacterState): void => { for (let x = 0; x < 10; x++) s.feed(dmgIn(t(x) + 500, 120, { ref: 1 })); };   // NPC hits: no 10 s player hold of the window
test('holds: Under attack stays by the hold after the last damage line seen while hot; later sub-threshold damage does not extend it', () => {
  const run = (o?: Partial<StateOptions>): { end: number | null; since: number | undefined } => {
    const s = new CharacterState(o);
    npcFight(s);   // lines at 0.5 .. 9.5 s
    let since: number | undefined;
    for (let x = 0; x < 10; x++) { const c = s.view(pc(x)).chips.find((k) => k.id === 'attack'); if (c) since ??= c.since; }
    for (let x = 10; x < 17; x++) s.view(pc(x));
    s.feed(dmgIn(t(17) + 100, 3, { ref: 7 }));   // a small NPC hit, below the threshold, once the window is no longer hot
    return { end: endsAt(s, 'attack', 17, 60), since };
  };
  const plain = run();
  assert.ok(plain.end === 17, `no hold: ends with the state (${plain.end})`);
  const held = run(hold({ attack: 10_000 }));
  assert.equal(held.end, 20);   // 9.5 s + 10 s = 19.5 s
  const s = new CharacterState(hold({ attack: 10_000 }));
  npcFight(s);
  const first = s.view(pc(5)).chips.find((k) => k.id === 'attack')!;
  for (let x = 10; x < 15; x++) s.view(pc(x));
  const late = s.view(pc(17)).chips.find((k) => k.id === 'attack')!;
  assert.equal(late.since, first.since, 'the spell keeps its start');
});

test('holds: Being repaired lingers after the reps stop', () => {
  const run = (o?: Partial<StateOptions>): number | null => {
    const s = new CharacterState(o);
    reps(s, 0, 10, 100);
    for (let x = 0; x < 10; x++) s.view(pc(x));
    return endsAt(s, 'repaired', 10, 120);
  };
  const plain = run();
  const held = run(hold({ repaired: 20_000 }));
  assert.ok(plain !== null && held !== null && held > plain, `${plain} < ${held}`);
  assert.equal(held, 30);   // last rep line at 9.5 s + 20 s = 29.5 s
});

test('holds: mining stopped and stalled clear at since + hold', () => {
  const a = new CharacterState(hold({ miningStopped: 60_000 }));
  mine(a);
  a.feed(stopAt(t(125), 'HoldFull'));
  assert.ok(ids(a.view(pc(184))).includes('miningStopped'));
  assert.ok(!ids(a.view(pc(185))).includes('miningStopped'));
  const b = new CharacterState(hold({ miningStalled: 60_000 }));
  mine(b);
  const at = (x: number): ChipId[] => ids(b.view(pc(x)));
  assert.ok(at(199).includes('miningStalled'));
  assert.ok(at(257).includes('miningStalled'));
  assert.ok(!at(259).includes('miningStalled'));
  const d = new CharacterState();   // the default hold is the abandon time: unchanged
  mine(d);
  assert.ok(ids(d.view(pc(700))).includes('miningStalled'));
});

// ---- a raised hold never brings back a chip that already cleared -----------------------------------------------------------------------------
test('holds: a raised tackle hold does not revive a cleared chip or notify again', () => {
  const s = new CharacterState();   // 12 s
  s.feed(ewarIn(t(1), 'scramble'));
  assert.equal(s.take(pc(2)).length, 1);
  assert.ok(!ids(s.view(pc(20))).includes('tackled'));
  s.take(pc(20));
  s.setOptions(hold({ tackled: 30_000 }));
  assert.deepEqual(s.take(pc(21)), []);
  assert.ok(!ids(s.view(pc(21))).includes('tackled'));
});

test('holds: a slow edit of the tackle hold (30, 12, 120) cannot revive it through the in-between value', () => {
  const s = new CharacterState(hold({ tackled: 30_000 }));
  s.feed(ewarIn(t(1), 'scramble'));
  s.take(pc(2));
  s.setOptions(hold({ tackled: 12_000 }));
  assert.ok(!ids(s.view(pc(20))).includes('tackled'));
  s.setOptions(hold({ tackled: 120_000 }));
  assert.deepEqual(s.take(pc(21)), []);
  assert.ok(!ids(s.view(pc(22))).includes('tackled'));
});

test('holds: a raised tackle hold still extends a chip that is shown, and a new line starts a fresh one', () => {
  const s = new CharacterState();
  s.feed(ewarIn(t(1), 'scramble'));
  s.take(pc(2));
  s.setOptions(hold({ tackled: 30_000 }));
  assert.ok(ids(s.view(pc(20))).includes('tackled'));
  assert.ok(!ids(s.view(pc(32))).includes('tackled'));
  s.setOptions(hold({ tackled: 60_000 }));
  s.feed(ewarIn(t(40), 'scramble'));
  assert.ok(ids(s.view(pc(41))).includes('tackled'));
  assert.ok(ids(s.view(pc(95))).includes('tackled'));
});

test('holds: lowering a hold while the chip is shown clears it at once', () => {
  const s = new CharacterState(hold({ tackled: 60_000 }));
  s.feed(ewarIn(t(1), 'scramble'));
  s.feed(ewarIn(t(1), 'jam'));
  assert.ok(ids(s.view(pc(20))).includes('tackled'));
  s.setOptions(hold({ tackled: 12_000, jammed: 20_000 }));
  assert.ok(!ids(s.view(pc(21))).includes('tackled'));
});

test('holds: a raised jam hold does not revive a cleared jammed chip', () => {
  const s = new CharacterState();   // 20 s
  s.feed(ewarIn(t(1), 'jam'));
  s.feed(ewarIn(t(3), 'jam'));
  s.take(pc(5));
  assert.ok(!ids(s.view(pc(30))).includes('jammed'));
  s.setOptions(hold({ jammed: 60_000 }));
  assert.deepEqual(s.take(pc(31)), []);
  assert.ok(!ids(s.view(pc(31))).includes('jammed'));
});

test('holds: a raised repaired hold does not revive a cleared chip; a hold raised while it shows applies', () => {
  const s = new CharacterState(hold({ repaired: 5_000 }));
  reps(s, 0, 10, 100);
  for (let x = 0; x < 10; x++) s.take(pc(x));
  const end = endsAt(s, 'repaired', 10, 60)!;
  assert.ok(end !== null);
  s.setOptions(hold({ repaired: 60_000 }));
  assert.deepEqual(s.take(pc(end + 2)), []);
  assert.ok(!ids(s.view(pc(end + 3))).includes('repaired'));
  const r = new CharacterState();
  reps(r, 0, 10, 100);
  for (let x = 0; x < 10; x++) r.take(pc(x));
  r.setOptions(hold({ repaired: 60_000 }));   // raised while the reps still run: it applies
  assert.ok(ids(r.view(pc(40))).includes('repaired'));
});

test('holds: a raised mining hold does not revive a cleared stopped or stalled chip', () => {
  const a = new CharacterState(hold({ miningStopped: 60_000 }));
  mine(a);
  a.feed(stopAt(t(125), 'HoldFull'));
  assert.ok(ids(a.view(pc(184))).includes('miningStopped'));
  assert.ok(!ids(a.view(pc(185))).includes('miningStopped'));
  a.setOptions(hold({ miningStopped: 600_000 }));
  assert.deepEqual(a.take(pc(190)).filter((x) => x.chip === 'miningStopped'), []);
  assert.ok(!ids(a.view(pc(191))).includes('miningStopped'));
  const b = new CharacterState(hold({ miningStalled: 60_000 }));
  mine(b);
  assert.ok(ids(b.view(pc(257))).includes('miningStalled'));
  assert.ok(!ids(b.view(pc(259))).includes('miningStalled'));
  b.setOptions(hold({ miningStalled: 600_000 }));
  assert.ok(!ids(b.view(pc(260))).includes('miningStalled'));
  const c = new CharacterState(hold({ miningStalled: 600_000 }));   // shown, then lowered: clears at once
  mine(c);
  assert.ok(ids(c.view(pc(230))).includes('miningStalled'));
  c.setOptions(hold({ miningStalled: 10_000 }));
  assert.ok(!ids(c.view(pc(231))).includes('miningStalled'));
});

test('holds: a second hot spell inside the attack hold keeps the chip start (review L4)', () => {
  const s = new CharacterState(hold({ attack: 30_000 }));
  fight(s, 0, 10);
  const first = s.view(pc(5)).chips.find((k) => k.id === 'attack')!;
  for (let x = 10; x < 25; x++) s.view(pc(x));
  assert.ok(ids(s.view(pc(24))).includes('attack'), 'held');
  fight(s, 25, 35);
  const again = s.view(pc(34)).chips.find((k) => k.id === 'attack')!;
  assert.equal(again.since, first.since);
});

test('holds: a raised disruption hold does not revive a cleared chip', () => {
  const s = new CharacterState();
  s.feed(ewarIn(t(1), 'disruption'));
  s.take(pc(2));
  assert.ok(!ids(s.view(pc(20))).includes('tackled'));
  s.setOptions(hold({ tackled: 60_000 }));
  assert.deepEqual(s.take(pc(21)), []);
  assert.ok(!ids(s.view(pc(21))).includes('tackled'));
});

test('holds: a one-line repaired spell with hold 0 takes a raised hold while it shows', () => {
  const s = new CharacterState();
  s.feed(repIn(t(10) + 500, 100, 'shield', 2));
  for (let x = 10; x < 14; x++) s.view(pc(x));
  s.setOptions(hold({ repaired: 60_000 }));
  assert.ok(ids(s.view(pc(40))).includes('repaired'));
});

test('holds: an ended tackle flag stays ended if the log time steps back', () => {
  const s = new CharacterState();
  s.feed(ewarIn(t(1), 'scramble'));
  s.view(pc(20));
  assert.ok(!ids(s.view(pc(5))).includes('tackled'));
});
