// The room detector: rules DR1-DR9 on the synthetic fixture and on small synthetic variants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_INPUTS, createDetector, type Detector, type DetectorInput, type Run } from '../src/logic/detector.js';
import { newCounters, toInput, type Input } from '../src/logic/edge.js';
import { roomCounts } from '../src/logic/counts.js';
import { npcByName } from '../src/tables/tables.js';
import { BASE_MS, FIXTURE_KEY, MARKER_CANDIDATES, NON_NPC_OBJECT, fixtureEvents, withPlayers } from './fixtures/run-2026-11-23.js';

const id = (name: string): number => npcByName(name)!.typeId;
const R1 = ['Sparkneedle Tessella', 'Strikeneedle Tessella', 'Striking Leshak', 'Blinding Leshak'].map(id);
const R2 = ['Devoted Smith', 'Devoted Fisher', 'Devoted Knight'].map(id);
const R3 = ['Gazedimmer Tessella', 'Spotlighter Tessella', 'Bathyic Abyssal Overmind'].map(id);
const sorted = (a: readonly number[]): number[] => [...a].sort((x, y) => x - y);

/** Fixture inputs, through the edge, in time order. */
function fixtureInputs(): Input[] {
  const c = newCounters();
  return fixtureEvents().flatMap((e) => { const i = toInput(e, c); return i === null ? [] : [i]; });
}
const FIX = fixtureInputs();
const secOf = (i: DetectorInput): number => (i.t - BASE_MS) / 1000;

function feed(d: Detector, inputs: readonly DetectorInput[], upToSec = Infinity): Detector {
  for (const i of inputs) if (secOf(i) <= upToSec) d.push(i);
  return d;
}
const T = (s: number): number => BASE_MS + s * 1000;
const line = (s: number, typeId: number, weapon = true): Input => ({ kind: 'line', key: FIXTURE_KEY, t: T(s), typeId, weapon });
const manual = (s: number): DetectorInput => ({ kind: 'manual', key: FIXTURE_KEY, t: T(s) });
const marker = (s: number): DetectorInput => ({ kind: 'marker', key: FIXTURE_KEY, t: T(s) });
const end = (s: number): DetectorInput => ({ kind: 'end', key: FIXTURE_KEY, t: T(s) });
const rooms = (d: Detector): Run['rooms'] => d.run?.rooms ?? [];
const opens = (d: Detector): number[] => rooms(d).map((r) => secOf({ kind: 'end', key: '', t: r.openedT }));

test('fixture: three rooms open at 737, 930 and 1140 with the spike type sets (gap 6, 15, 35)', () => {
  for (const gapS of [6, 15, 35]) {
    const d = feed(createDetector({ gapS }), FIX);
    assert.deepEqual(opens(d), [737, 930, 1140], `gap ${gapS}`);
    assert.deepEqual(rooms(d).map((r) => r.n), [1, 2, 3]);
    assert.deepEqual(sorted(rooms(d)[0]!.types), sorted(R1), `gap ${gapS} room 1`);
    assert.deepEqual(sorted(rooms(d)[1]!.types), sorted(R2), `gap ${gapS} room 2`);
    assert.deepEqual(sorted(rooms(d)[2]!.types), sorted(R3), `gap ${gapS} room 3`);
  }
});

test('fixture: gap 36 still splits at 930 (>=), 37 merges rooms 1 and 2, 61 splits at 1140, 62 gives one room', () => {
  assert.deepEqual(opens(feed(createDetector({ gapS: 36 }), FIX)), [737, 930, 1140]);
  assert.deepEqual(opens(feed(createDetector({ gapS: 37 }), FIX)), [737, 1140]);
  assert.deepEqual(opens(feed(createDetector({ gapS: 61 }), FIX)), [737, 1140]);
  assert.deepEqual(opens(feed(createDetector({ gapS: 62 }), FIX)), [737]);
  assert.deepEqual(opens(feed(createDetector({ gapS: 60 }), FIX)), [737, 1140]);
});

test('fixture: autoRooms off gives one room; the Jump notices before the run make no room', () => {
  assert.deepEqual(opens(feed(createDetector({ autoRooms: false }), FIX)), [737]);
  const d = feed(createDetector(), FIX, 736);
  assert.equal(d.run, null);
});

test('fixture: a type that stops firing is not removed (104 at 783, our fire at 886-894)', () => {
  const t104 = id('Strikeneedle Tessella');
  const d = feed(createDetector(), FIX, 800);
  assert.ok(rooms(d)[0]!.types.includes(t104));
  const c = roomCounts(rooms(d)[0]!).find((x) => x.typeId === t104)!;
  assert.deepEqual([c.shown, c.quiet], [1, true]);
  feed(createDetector(), FIX); // whole run
  const full = feed(createDetector(), FIX);
  const c2 = roomCounts(rooms(full)[0]!).find((x) => x.typeId === t104)!;
  assert.equal(c2.shown, 1);
});

test('DR1: the detector only sees NPC lines; the fixture players and the cache object never reach it', () => {
  const c = newCounters();
  const inputs = withPlayers(fixtureEvents()).flatMap((e) => { const i = toInput(e, c); return i === null ? [] : [i]; });
  assert.deepEqual(opens(feed(createDetector(), inputs)), [737, 930, 1140]);
  assert.ok(c.players > 0 && c.other > 0);
});

test('DR2: any NPC line, weapon or presence, opens room 1', () => {
  for (const weapon of [true, false]) {
    const d = feed(createDetector(), [line(10, 5, weapon)]);
    assert.deepEqual(rooms(d).map((r) => [r.n, r.types, r.openedT]), [[1, [5], T(10)]]);
  }
});

test('DR3: a line of a room type moves lastRoomT; a pause over the gap with no new type does not split', () => {
  const d = feed(createDetector(), [line(0, 1), line(1, 2), line(40, 1), line(41, 2)]);
  assert.equal(rooms(d).length, 1);
  assert.equal(rooms(d)[0]!.lastRoomT, T(41));
});

test('DR4: the same type set after a long pause stays one room; a new weapon type after the gap splits (>=)', () => {
  assert.equal(rooms(feed(createDetector(), [line(0, 1), line(100, 1), line(200, 1)])).length, 1);
  assert.equal(rooms(feed(createDetector(), [line(0, 1), line(14, 2)])).length, 1, 'late joiner at 14 s');
  assert.equal(rooms(feed(createDetector(), [line(0, 1), line(15, 2)])).length, 2, 'split at exactly 15 s');
  const d = feed(createDetector(), [line(0, 1), line(20, 2), line(26, 3)]);
  assert.deepEqual(rooms(d).map((r) => r.types), [[1], [2, 3]], 'Overmind-style joiner at +6 s');
});

test('DR4: autoRooms off never splits', () => {
  assert.equal(rooms(feed(createDetector({ autoRooms: false }), [line(0, 1), line(60, 2)])).length, 1);
});

test('DR5: a presence line after the gap waits; the weapon line of that type then splits with it; a pilot who shoots first', () => {
  const d = feed(createDetector(), [line(0, 1), line(30, 2, false)]);
  assert.deepEqual(rooms(d).map((r) => r.types), [[1]]);
  assert.deepEqual(d.run!.pending, [2]);
  feed(d, [line(31, 3)]);
  assert.deepEqual(rooms(d).map((r) => r.types), [[1], [3, 2]]);
  assert.deepEqual(d.run!.pending, []);
  // inside the gap the presence type joins at once
  assert.deepEqual(rooms(feed(createDetector(), [line(0, 1), line(5, 2, false)])).map((r) => r.types), [[1, 2]]);
  // pending types join when a line of a room type arrives
  const e = feed(createDetector(), [line(0, 1), line(30, 2, false), line(31, 1)]);
  assert.deepEqual(rooms(e)[0]!.types, [1, 2]);
});

test('DR5: a presence-only type has no weapon line and no count', () => {
  const d = feed(createDetector(), [line(0, 1), line(1, 2, false)]);
  assert.deepEqual(roomCounts(rooms(d)[0]!).map((c) => c.typeId), [1]);
});

test('DR6: manual opens an empty room at once; its first line of any type fills it; an empty room never splits', () => {
  const d = feed(createDetector(), [line(0, 1), line(3, 1), manual(5)]);
  assert.deepEqual(rooms(d).map((r) => [r.n, r.types.length, r.openedT, r.manual]), [[1, 1, T(0), false], [2, 0, T(5), true]]);
  feed(d, [line(100, 7)]); // a new type after a long pause fills the empty room, no third room
  assert.deepEqual(rooms(d).map((r) => r.types), [[1], [7]]);
  const e = feed(createDetector(), [line(0, 1), manual(5), manual(6)]);
  assert.equal(rooms(e).length, 2, 'a second press moves the empty room');
  assert.equal(rooms(feed(createDetector(), [manual(0)])).length, 1);
});

test('DR6: a press at the conduit with stragglers is replaced by the real split, its number reused', () => {
  const d = feed(createDetector(), [line(0, 1), line(1, 2), manual(40), line(41, 1), line(42, 2)]);
  assert.deepEqual(rooms(d).map((r) => [r.n, r.types, r.manual]), [[1, [1, 2], false], [2, [1, 2], true]]);
  feed(d, [line(60, 9)]);
  assert.deepEqual(rooms(d).map((r) => [r.n, r.types, r.manual]), [[1, [1, 2], false], [2, [9], false]]);
  assert.equal(rooms(d)[1]!.weapons.length, 1, 'the straggler lines went with the replaced room');
});

test('DR6: a manual room with a new type is kept and the next split opens room 3', () => {
  const d = feed(createDetector(), [line(0, 1), manual(5), line(6, 4), line(40, 8)]);
  assert.deepEqual(rooms(d).map((r) => [r.n, r.types]), [[1, [1]], [2, [4]], [3, [8]]]);
});

test('manual input overrides auto: a press splits two rooms of the same type set', () => {
  const d = feed(createDetector(), [line(0, 1), line(2, 1), manual(3), line(4, 1), line(6, 1)]);
  assert.equal(rooms(d).length, 2);
  assert.equal(rooms(d)[1]!.weapons.length, 2);
  const off = feed(createDetector({ autoRooms: false }), [line(0, 1), manual(3), line(4, 2)]);
  assert.equal(rooms(off).length, 2, 'a press works with autoRooms off');
});

test('DR7: markers at the spike N seconds are absorbed by the room opened 4 to 9 s before', () => {
  for (const n of MARKER_CANDIDATES) {
    const d = createDetector();
    feed(d, FIX, n);
    const before = rooms(d).length;
    d.push(marker(n));
    assert.equal(rooms(d).length, before, `marker at ${n}`);
  }
});

test('DR7: a marker in a same-set room splits and moves the lines after its t (refold, DR9)', () => {
  const lines = [line(0, 1), line(2, 1), line(4, 1), line(20, 1), line(22, 1)];
  const d = feed(createDetector(), lines);
  assert.equal(rooms(d).length, 1);
  d.push(marker(19)); // older than the newest line: inserted, run refolded
  assert.deepEqual(rooms(d).map((r) => [r.n, r.openedT, r.weapons.length]), [[1, T(0), 3], [2, T(19), 2]]);
  const direct = feed(createDetector(), [...lines.slice(0, 3), marker(19), ...lines.slice(3)]);
  assert.deepEqual(rooms(direct), rooms(d), 'same result in order and out of order');
});

test('DR7: a marker with no room opens room 1; a marker after the run end starts a new run', () => {
  assert.equal(rooms(feed(createDetector(), [marker(3)])).length, 1);
  const d = feed(createDetector(), [line(0, 1), end(5), marker(9)]);
  assert.equal(d.run!.index, 2);
  assert.equal(rooms(d).length, 1);
});

test('DR8: end closes the run and the next line opens room 1 of a new run; the HUD keeps the last room until then', () => {
  const d = feed(createDetector(), [line(0, 1), line(60, 2), end(70)]);
  assert.equal(d.run!.ended, true);
  assert.equal(rooms(d).length, 2);
  feed(d, [line(80, 1)]);
  assert.deepEqual([d.run!.index, rooms(d).map((r) => r.n), d.run!.ended], [2, [1], false]);
  const e = createDetector();
  e.push(end(1)); // nothing to end
  assert.equal(e.run, null);
});

test('DR8: the Jump notices of the fixture, then the run, then a Jump ends it', () => {
  const c = newCounters();
  const jump = toInput({ key: FIXTURE_KEY, t: T(1300), rx: T(1300), kind: 'Notice', notice: 'Jump' }, c)!;
  const d = feed(createDetector(), [...FIX, jump]);
  assert.equal(d.run!.ended, true);
  assert.equal(rooms(d).length, 3);
});

test('DR8: a line more than 20 minutes after the run\'s first line starts a new run; 20 minutes exactly does not', () => {
  const same = feed(createDetector(), [line(0, 1), line(1200, 1)]);
  assert.equal(same.run!.index, 1);
  const d = feed(createDetector(), [line(0, 1), line(1201, 1)]);
  assert.deepEqual([d.run!.index, rooms(d).length, rooms(d)[0]!.openedT], [2, 1, T(1201)]);
  // the clock runs from the first line, not from the newest: lines every 5 minutes cannot stretch a run past 20 minutes
  const chain = feed(createDetector(), [line(0, 1), line(300, 1), line(600, 1), line(900, 1), line(1200, 1), line(1500, 1)]);
  assert.deepEqual([chain.run!.index, chain.run!.startT], [2, T(1500)]);
  // a manual press 20 minutes after the first line counts as well
  const m = feed(createDetector(), [line(0, 1), manual(1201), line(1202, 2)]);
  assert.deepEqual([m.run!.index, rooms(m).map((r) => r.n)], [2, [1]]);
});

test('DR8: a run has three rooms; the fourth room, by a detected split, a press or a marker, starts a new run at room 1', () => {
  const split = feed(createDetector(), [line(0, 1), line(100, 2), line(200, 3), line(300, 4)]);
  assert.deepEqual([split.run!.index, rooms(split).map((r) => r.n), rooms(split)[0]!.types], [2, [1], [4]]);
  const press = feed(createDetector(), [line(0, 1), line(100, 2), line(200, 3), manual(250)]);
  assert.deepEqual([press.run!.index, rooms(press).map((r) => r.n), rooms(press)[0]!.manual], [2, [1], true]);
  const mk = feed(createDetector(), [line(0, 1), line(100, 2), line(200, 3), marker(250)]);
  assert.deepEqual([mk.run!.index, rooms(mk).map((r) => r.n)], [2, [1]]);
  // the third room is not the fourth: a press in room 2 still gives room 3; a second press on the empty room 3 only moves it
  const three = feed(createDetector(), [line(0, 1), line(100, 2), manual(150), manual(160)]);
  assert.deepEqual([three.run!.index, rooms(three).map((r) => r.n)], [1, [1, 2, 3]]);
  // a late joiner of the third room is a line of room 3, not a room
  const late = feed(createDetector(), [line(0, 1), line(100, 2), line(200, 3), line(205, 4)]);
  assert.deepEqual([late.run!.index, rooms(late).map((r) => r.n)], [1, [1, 2, 3]]);
  // the new run goes on: its own rooms 2 and 3, then a new run again
  const next = feed(createDetector(), [line(0, 1), line(100, 2), line(200, 3), line(300, 4), line(400, 5), line(500, 6), line(600, 7), line(700, 8)]);
  assert.deepEqual([next.run!.index, rooms(next).map((r) => r.n)], [3, [1, 2]]);
  // an ended run still ends: a dock after room 3 and a new line is room 1 of the next run, as before
  assert.equal(feed(createDetector(), [line(0, 1), line(100, 2), line(200, 3), end(250), line(300, 4)]).run!.index, 2);
});

test('DR8: no room above 3 on any input mix (the HUD and the main page read the same rooms)', () => {
  let seed = 7;
  const rnd = (): number => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const d = createDetector({ gapS: 6 });
  let t = 0;
  for (let k = 0; k < 400; k++) {
    t += 1 + rnd() * 120;
    const r = rnd();
    d.push(r < 0.7 ? line(t, 1 + Math.floor(rnd() * 8)) : r < 0.9 ? manual(t) : r < 0.95 ? marker(t) : end(t));
    for (const room of rooms(d)) assert.ok(room.n >= 1 && room.n <= 3, `room ${room.n} at step ${k}`);
    assert.ok(d.run!.lastT - d.run!.startT <= 20 * 60 * 1000 + 120_000);
  }
});

test('DR8: after a wrong split (a second wave counted as room 4) the wrong run is over 20 minutes after its own first line', () => {
  // True run A: rooms at 0, 100, 200; a second wave of a new type at 300 is wrongly room 4, so a new run starts at 300 (W). True run B follows
  // at 700 and 800: it shows as rooms 2 and 3 of W. W lasts until 300 + 1200 s; the next line after that starts a clean run at room 1.
  const d = feed(createDetector(), [line(0, 1), line(100, 2), line(200, 3), line(300, 4), line(700, 5), line(800, 6)]);
  assert.deepEqual([d.run!.index, rooms(d).map((r) => r.n)], [2, [1, 2, 3]], 'B is numbered 2 and 3 while W lasts');
  d.push(line(1500, 6));
  assert.deepEqual([d.run!.index, rooms(d).map((r) => r.n)], [2, [1, 2, 3]], 'exactly 20 minutes after 300 is still W');
  d.push(line(1501, 6));
  assert.deepEqual([d.run!.index, rooms(d).map((r) => r.n)], [3, [1]], 'one second later it is a new run at room 1');
  // a Jump or a dock ends the wrong run at once: the next run is right
  const e = feed(createDetector(), [line(0, 1), line(100, 2), line(200, 3), line(300, 4), end(650), line(700, 5), line(800, 6)]);
  assert.deepEqual([e.run!.index, rooms(e).map((r) => r.n)], [3, [1, 2]]);
});

test('DR8: the present ends stay: a dock 22 minutes after the first line still ends the run', () => {
  const d = feed(createDetector(), [line(0, 1), line(600, 2), end(1320)]);
  assert.equal(d.run!.ended, true);
});

test('DR9: an out-of-order batch gives the same rooms as the sorted one', () => {
  const sortedD = feed(createDetector(), FIX);
  const shuffled = [...FIX].sort((a, b) => ((a.t * 7919) % 1013) - ((b.t * 7919) % 1013));
  const d = feed(createDetector(), shuffled);
  assert.deepEqual(rooms(d), rooms(sortedD));
});

test('DR9: equal t keeps arrival order; the run keeps at most MAX_INPUTS inputs', () => {
  const d = feed(createDetector(), [line(0, 1), line(0, 2)]);
  assert.deepEqual(rooms(d)[0]!.types, [1, 2]);
  const big = createDetector();
  for (let k = 0; k < MAX_INPUTS + 5; k++) big.push(line(k * 0.001, 1));
  assert.ok(big.run!.inputs.length <= MAX_INPUTS);
  assert.ok(big.run!.inputs.length > MAX_INPUTS / 2);
});

test('DR9: trimming at the cap drops whole leading rooms and keeps the room numbers counting', () => {
  const cap = 40;
  const d = createDetector({ gapS: 15 }, cap);
  // three rooms of 14 inputs each (types 1, 2, 3), 60 s apart: the 41st input trips the cap with rooms [1,2,3]
  for (let room = 1; room <= 3; room++) for (let j = 0; j < 14; j++) d.push(line(room * 60 + j * 0.1, room));
  assert.deepEqual(rooms(d).map((r) => r.n), [2, 3], 'rooms after the trim');
  assert.deepEqual(rooms(d).map((r) => r.types), [[2], [3]]);
  d.push(manual(300));
  assert.deepEqual([d.run!.index, rooms(d).map((r) => r.n)], [2, [1]], 'the next room would be the fourth: a new run');
});

test('DR9: a single huge room is trimmed by its oldest tenth and keeps its number', () => {
  const d = createDetector({}, 40);
  d.push(line(0, 5));
  d.push(manual(50)); // room 2
  for (let j = 0; j < 100; j++) d.push(line(100 + j * 0.1, 7));
  assert.deepEqual(rooms(d).map((r) => r.n), [2]);
  assert.ok(d.run!.inputs.length <= 40);
});

test('DR9: a press stamped with the last line\'s t (as the main page does) trips the trim without a phantom room', () => {
  const d = createDetector({ gapS: 15 }, 40);
  for (let j = 0; j < 14; j++) d.push(line(60 + j * 0.1, 1));
  d.push(manual(60 + 13 * 0.1)); // the press carries the newest line's t
  for (let j = 0; j < 14; j++) d.push(line(100 + j * 0.1, 2));
  for (let j = 0; j < 14; j++) d.push(line(200 + j * 0.1, 3));
  assert.deepEqual(rooms(d).map((r) => r.n), [2, 3]);
  assert.equal(rooms(d)[0]!.manual, true);
  assert.deepEqual(rooms(d).map((r) => r.types), [[2], [3]]);
  d.push(manual(300));
  assert.deepEqual([d.run!.index, rooms(d).map((r) => r.n)], [2, [1]]);
});

test('DR9: many presses and many trims keep the room numbers of the untrimmed runs', () => {
  const small = createDetector({}, 100);
  const full = createDetector({}, 1_000_000);
  let t = 0;
  for (let room = 0; room < 60; room++) {
    for (let j = 0; j < 50; j++) { const i = line(t, 1); t += 0.2; small.push(i); full.push(i); }
    const p = manual(t - 0.2);
    small.push(p); full.push(p);
    assert.deepEqual(small.run!.index, full.run!.index, `run index after room ${room}`);
    const kept = rooms(small), all = rooms(full);
    assert.deepEqual(kept.map((r) => [r.n, r.manual]), all.slice(all.length - kept.length).map((r) => [r.n, r.manual]), `after room ${room}`);
    assert.ok(all.every((r) => r.n <= 3) && kept.every((r) => r.n <= 3));
  }
  assert.ok(small.run!.inputs.length <= 100);
});

test('DR9: an out-of-order input past the cap trims too', () => {
  const d = createDetector({}, 40);
  for (let j = 0; j < 35; j++) d.push(line(100 + j, 1));
  for (let j = 0; j < 10; j++) d.push(line(50 + j, 1));
  assert.ok(d.run!.inputs.length <= 40, String(d.run!.inputs.length));
});

test('setConfig refolds the current run', () => {
  const d = feed(createDetector({ gapS: 15 }), FIX);
  assert.equal(rooms(d).length, 3);
  d.setConfig({ gapS: 62 });
  assert.equal(rooms(d).length, 1);
  d.setConfig({ gapS: 6 });
  assert.equal(rooms(d).length, 3);
});

test('gap 6 and 60 edge cases on synthetic lines', () => {
  assert.equal(rooms(feed(createDetector({ gapS: 6 }), [line(0, 1), line(5, 2)])).length, 1);
  assert.equal(rooms(feed(createDetector({ gapS: 6 }), [line(0, 1), line(6, 2)])).length, 2);
  assert.equal(rooms(feed(createDetector({ gapS: 60 }), [line(0, 1), line(59, 2)])).length, 1);
  assert.equal(rooms(feed(createDetector({ gapS: 60 }), [line(0, 1), line(60, 2)])).length, 2);
});

test('privacy: players through toInput, detector and counts leave no name, cache object or weapon text anywhere', () => {
  const SECRETS = ['Pilot Alpha', 'INV1', 'Pilot Bravo', NON_NPC_OBJECT, 'Fixture Weapon'];
  const c = newCounters();
  const outs: unknown[] = [];
  const d = createDetector();
  const states: string[] = [];
  for (const e of withPlayers(fixtureEvents())) {
    const i = toInput(e, c);
    outs.push(i);
    if (i !== null) {
      d.push(i);
      states.push(JSON.stringify(d.run));
    }
  }
  const counts = rooms(d).map((r) => roomCounts(r));
  const all = JSON.stringify([outs, counts, states[states.length - 1], d.config]) + states.join('');
  for (const s of SECRETS) assert.ok(!all.includes(s), s);
  assert.ok(c.players > 0);
});

// ---- The 20 minutes start at the first NPC line, refolds restore a run exactly, the pin and the carry survive.

const sigOf = (d: Detector): string => JSON.stringify([d.run?.index, d.run?.startT, d.run?.ended, d.run?.pending, d.run?.rooms.map((r) => [r.n, r.openedT, r.manual, r.types, r.weapons.length])]);
/** Three rooms, then the press (stamped with the run's newest `t`, as pressNew does), a break, then one type every minute for 18 minutes. */
function pressBreakRun(breakS: number): DetectorInput[] {
  const a: DetectorInput[] = [line(0, 1), line(300, 2), line(600, 3), manual(600)];
  for (let s = 600 + breakS; s <= 600 + breakS + 18 * 60; s += 60) a.push(line(s, 4));
  return a;
}

test('B1: a break after New room does not count into the new run: 8 minutes, then 18 minutes stay one run, room 1', () => {
  const d = feed(createDetector(), pressBreakRun(480));
  assert.equal(d.run!.index, 2);
  assert.equal(rooms(d).length, 1);
  assert.equal(rooms(d)[0]!.n, 1);
  assert.equal(d.run!.startT, T(1080)); // the first NPC line sets the start, not the press
});

test('B1: the same after setConfig (both ways), after an older line, and the 20 minutes still end the run', () => {
  const d = feed(createDetector(), pressBreakRun(480));
  const before = sigOf(d);
  d.setConfig({ gapS: 6 });
  d.setConfig({ gapS: 15 });
  assert.equal(sigOf(d), before);
  d.push(line(1090, 4, false)); // an older presence line of the same type, inside the run
  assert.equal(d.run!.index, 2);
  assert.equal(rooms(d).length, 1);
  assert.equal(rooms(d)[0]!.n, 1);
  d.push(line(1080 + 20 * 60 + 1, 4)); // more than 20 minutes after the first line of the run
  assert.equal(d.run!.index, 3);
});

test('B1: after a trim the run keeps its start and a long break after the press is still not counted', () => {
  const d = createDetector({}, 40);
  for (const i of pressBreakRun(480)) d.push(i);
  for (let s = 2200; s < 2270; s += 2) d.push(line(s, 4)); // more lines than the cap: the run is trimmed
  assert.ok(d.run!.inputs.length <= 40);
  assert.equal(d.run!.index, 2);
  assert.equal(d.run!.startT, T(1080));
  d.setConfig({ gapS: 6 });
  d.setConfig({ gapS: 15 });
  assert.equal(d.run!.startT, T(1080));
  assert.equal(d.run!.index, 2);
});

test('N1: setConfig refolds the earlier runs too: gap 15 -> 6 -> 15 restores rooms and lines', () => {
  const a: DetectorInput[] = [];
  for (let s = 0; s < 60; s += 2) a.push(line(s, 1 + (s % 3 === 0 ? 0 : 1)));
  a.push(line(70, 3), line(90, 4), line(110, 5), line(130, 6));
  a.push(line(131, 7), line(151, 8), line(171, 9), line(191, 10));
  const d = feed(createDetector(), a);
  const before = sigOf(d);
  const idx = d.run!.index;
  d.setConfig({ gapS: 6 });
  d.setConfig({ gapS: 15 });
  assert.equal(sigOf(d), before);
  assert.equal(d.run!.index, idx);
  assert.ok(d.run!.index >= 2, 'the fixture has an earlier run');
});

const carryFixture = (): DetectorInput[] => [line(0, 1), line(100, 2), line(200, 3), line(300, 4, false), line(302, 5)];

test('N2: presence lines waiting at the fourth room are part of the new run and survive a refold', () => {
  const d = feed(createDetector(), carryFixture());
  assert.equal(d.run!.index, 2);
  assert.ok(rooms(d)[0]!.types.includes(4), 'type 4 joined room 1 of the new run');
  assert.equal(d.run!.carried.length, 1);
  const before = sigOf(d);
  d.setConfig({ gapS: 15 });
  assert.equal(sigOf(d), before);
  d.push(line(310, 5));
  d.push(line(305, 5)); // an in-run out-of-order line replays the run alone
  assert.ok(rooms(d)[0]!.types.includes(4));
});

test('N2: the carry is not optional (emptying it loses type 4 from the run)', () => {
  const d = feed(createDetector(), carryFixture());
  d.run!.carried.length = 0; // simulate a refold that forgot the carry
  const alone = createDetector();
  for (const i of d.run!.inputs) alone.push(i);
  assert.ok(!rooms(alone)[0]!.types.includes(4));
  assert.ok(rooms(d)[0]!.types.includes(4));
});

test('N4/N5: the pinned start after a trim survives a second refold; the carry survives the trim', () => {
  const d = createDetector({}, 30);
  for (const i of carryFixture()) d.push(i);
  for (let s = 400; s < 420; s++) d.push(line(s, 5));
  assert.equal(d.run!.index, 2);
  for (let s = 420; s < 480; s++) d.push(line(s, 5)); // over the cap: trim
  const run = d.run!;
  assert.ok(run.inputs.length <= 30);
  assert.equal(run.startT, T(302));
  const pinned = run.pinned;
  const start = run.startT;
  const first = run.firstN;
  d.setConfig({ gapS: 20 });
  d.setConfig({ gapS: 15 });
  assert.equal(d.run!.pinned, pinned);
  assert.equal(d.run!.startT, start);
  assert.equal(d.run!.firstN, first);
  d.push(line(430, 5)); // an older line: replay keeps the pin too
  assert.equal(d.run!.startT, start);
  assert.equal(pinned, true);
});

test('property: 2,000 seeded random sequences never give a room above 3, and setConfig with the same value changes nothing', () => {
  let seed = 7;
  const rnd = (): number => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let k = 0; k < 2000; k++) {
    let t = 0;
    const d = createDetector();
    const n = 5 + Math.floor(rnd() * 40);
    for (let j = 0; j < n; j++) {
      t += 1000 * (1 + Math.floor(rnd() * rnd() * 120));
      const r = rnd();
      const typeId = 1 + Math.floor(rnd() * 6);
      const i: DetectorInput = r < 0.6 ? { kind: 'line', key: 'k', t, typeId, weapon: true }
        : r < 0.8 ? { kind: 'line', key: 'k', t, typeId, weapon: false }
        : r < 0.9 ? { kind: 'manual', key: 'k', t }
        : r < 0.95 ? { kind: 'marker', key: 'k', t }
        : { kind: 'end', key: 'k', t };
      d.push(i);
      if (d.run !== null) for (const rm of d.run.rooms) assert.ok(rm.n <= 3, `room ${rm.n} in sequence ${k}`);
    }
    const before = sigOf(d);
    d.setConfig({ gapS: d.config.gapS });
    assert.equal(sigOf(d), before, `a no-op setConfig changed sequence ${k}`);
  }
});

const unknown = (s: number): DetectorInput => ({ kind: 'unknown', key: FIXTURE_KEY, t: T(s) });

test('B2: unknown-NPC lines count per run after its first known NPC line; no run, an ended run and a new run start at 0', () => {
  const d = createDetector();
  d.push(unknown(1)); d.push(unknown(2));
  assert.equal(d.run, null, 'an unknown line never makes a run');
  feed(d, [manual(5), unknown(6)]);
  assert.equal(d.run!.unknown, 0, 'a press alone has no known NPC yet');
  feed(d, [line(10, 1), unknown(11), unknown(12)]);
  assert.equal(d.run!.unknown, 2);
  assert.equal(d.run!.lastT, T(10), 'an unknown line moves no time');
  const before = sigOf(d);
  d.setConfig({ gapS: 6 }); d.setConfig({ gapS: 15 });
  assert.equal(sigOf(d), before);
  assert.equal(d.run!.unknown, 2, 'a refold keeps the count');
  feed(d, [end(20), unknown(21)]);
  assert.equal(d.run!.unknown, 2, 'after the end line nothing counts');
  feed(d, [line(30, 1)]);
  assert.equal(d.run!.unknown, 0);
});

test('N5: the earlier runs are dropped whole, never cut in the middle', () => {
  const d = createDetector({}, 12);
  const a: DetectorInput[] = [];
  for (let r = 0; r < 6; r++) { a.push(line(r * 100, 1), line(r * 100 + 1, 1), line(r * 100 + 2, 1), end(r * 100 + 3)); }
  feed(d, a);
  const first = sigOf(d);
  d.setConfig({ gapS: 6 }); d.setConfig({ gapS: 15 });
  assert.equal(sigOf(d), first);
  assert.equal(d.run!.rooms[0]!.openedT, T(500));
  // a late line before the run refolds whole runs only: the run it lands in starts at its own first line
  d.push(line(450, 1));
  assert.ok(d.run!.rooms.length >= 1);
});
