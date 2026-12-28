// Counts: rules CR1-CR4 on the fixture and on small synthetic series.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDetector, type Detector, type DetectorInput } from '../src/logic/detector.js';
import { newCounters, toInput, type Input } from '../src/logic/edge.js';
import { QUIET_S, roomCounts, type TypeCount } from '../src/logic/counts.js';
import { npcByName } from '../src/tables/tables.js';
import { BASE_MS, FIXTURE_KEY, fixtureEvents } from './fixtures/run-2026-11-23.js';

const id = (name: string): number => npcByName(name)!.typeId;
const c0 = newCounters();
const FIX: Input[] = fixtureEvents().flatMap((e) => { const i = toInput(e, c0); return i === null ? [] : [i]; });
const T = (s: number): number => BASE_MS + s * 1000;
const line = (s: number, typeId: number, weapon = true): Input => ({ kind: 'line', key: FIXTURE_KEY, t: T(s), typeId, weapon });
const upTo = (s: number): Detector => {
  const d = createDetector();
  for (const i of FIX) if (i.t <= T(s)) d.push(i);
  return d;
};
const countsOf = (d: Detector, room: number): Map<number, TypeCount> =>
  new Map(roomCounts(d.run!.rooms[room - 1]!).map((c) => [c.typeId, c]));
const shownOf = (d: Detector, room: number): Record<string, number> =>
  Object.fromEntries([...countsOf(d, room)].map(([k, c]) => [k, c.shown]));

const S96 = id('Sparkneedle Tessella');
const S104 = id('Strikeneedle Tessella');
const S108 = id('Striking Leshak');
const S15 = id('Blinding Leshak');

test('CR2: the first volley counts equal the spike table (7 of 7 types) and room 3 (2, 1, 1)', () => {
  const r1 = countsOf(upTo(800), 1);
  assert.deepEqual([S96, S104, S108, S15].map((t) => r1.get(t)!.shown), [5, 1, 2, 1]);
  const r2 = countsOf(upTo(1000), 2);
  assert.deepEqual(['Devoted Smith', 'Devoted Fisher', 'Devoted Knight'].map((n) => r2.get(id(n))!.shown), [3, 2, 2]);
  const r3 = countsOf(upTo(1260), 3);
  assert.deepEqual(['Gazedimmer Tessella', 'Spotlighter Tessella', 'Bathyic Abyssal Overmind'].map((n) => r3.get(id(n))!.shown), [2, 1, 1]);
});

test('CR2: before any kill the first volley is shown, with max equal (96: 5 at 737)', () => {
  const d = upTo(800);
  const c = countsOf(d, 1).get(S96)!;
  assert.deepEqual([c.shown, c.max], [5, 5]);
  assert.equal(countsOf(upTo(737), 1).get(S96)!.shown, 5, 'shown at the first second, open');
});

test('CR3/CR4: counts only rise to max seen and drop as kills land (96: 5 at 843, shows 4 from 845)', () => {
  assert.equal(countsOf(upTo(844), 1).get(S96)!.shown, 5, 'one low second is not a drop');
  assert.equal(countsOf(upTo(843), 1).get(S96)!.shown, 5);
  assert.equal(countsOf(upTo(845), 1).get(S96)!.shown, 5, 'second 845 is still open until a later line');
  assert.equal(countsOf(upTo(846), 1).get(S96)!.shown, 4);
  const full = countsOf(upTo(894), 1).get(S96)!;
  assert.deepEqual([full.shown, full.max], [4, 5]);
});

test('CR1: mixed volleys count MI plus DI (96 at 863: 3 MI + 1 DI = 4; 23 at 975: 2 MI + 1 DI = 3)', () => {
  assert.equal(countsOf(upTo(1000), 1).get(S96)!.shown, 4);
  assert.equal(countsOf(upTo(1000), 2).get(id('Devoted Smith'))!.shown, 3);
  const d = createDetector();
  for (const i of [line(0, 1), line(0, 1), line(0, 1), line(0, 1), line(2, 1), line(2, 1), line(2, 1, true), line(4, 1)]) d.push(i);
  assert.equal(countsOf(d, 1).get(1)!.shown, 4);
});

test('CR1: NI is not a weapon line (Devoted Smith neuts twice per cycle while 3 deal damage)', () => {
  const smith = id('Devoted Smith');
  const d = upTo(1000);
  assert.equal(countsOf(d, 2).get(smith)!.shown, 3);
  assert.equal(countsOf(d, 2).get(smith)!.max, 3);
  // presence lines (neut, our fire) never add to the count
  const e = createDetector();
  for (const i of [line(0, 1), line(0, 1, false), line(0, 1, false), line(2, 1)]) e.push(i);
  assert.equal(countsOf(e, 1).get(1)!.shown, 1);
});

test('CR3: a closed second above shown raises it at once (a late shooter)', () => {
  const d = createDetector();
  for (const i of [line(0, 1), line(2, 1), line(2, 1), line(4, 1)]) d.push(i);
  const c = countsOf(d, 1).get(1)!;
  assert.deepEqual([c.shown, c.max], [2, 2]);
});

test('CR4: silence never lowers shown; two low seconds in a row do; a lone low second between high ones does not', () => {
  const d = createDetector();
  for (const i of [line(0, 1), line(0, 1), line(0, 1), line(100, 1), line(101, 9)]) d.push(i);
  assert.equal(countsOf(d, 1).get(1)!.shown, 3, 'a long silence');
  const e = createDetector();
  for (const [s, n] of [[0, 3], [2, 2], [4, 3], [6, 3], [8, 2], [10, 2], [12, 3]] as const) for (let k = 0; k < n; k++) e.push(line(s, 1));
  assert.equal(countsOf(e, 1).get(1)!.shown, 2, 'the pair 2, 2 at 8 and 10 dropped to 2; the 3 at 12 is still open');
  e.push(line(14, 1));
  assert.equal(countsOf(e, 1).get(1)!.shown, 3, 'the closed 3 raises it again (CR3)');
});

test('CR4: two low seconds set shown to the higher of the two', () => {
  const d = createDetector();
  for (const [s, n] of [[0, 5], [2, 3], [4, 4], [6, 4]] as const) for (let k = 0; k < n; k++) d.push(line(s, 1));
  d.push(line(8, 1));
  assert.equal(countsOf(d, 1).get(1)!.shown, 4);
});

test('quiet: no line of the type for 15 s on the room newest t dims it, keeps the count (104 quiet from 798 to 885)', () => {
  assert.equal(QUIET_S, 15);
  assert.equal(countsOf(upTo(790), 1).get(S104)!.quiet, false);
  const q = countsOf(upTo(800), 1).get(S104)!;
  assert.deepEqual([q.quiet, q.shown], [true, 1]);
  assert.equal(countsOf(upTo(880), 1).get(S104)!.quiet, true);
  assert.equal(countsOf(upTo(890), 1).get(S104)!.quiet, false, 'our fire at 886 shows it is still there');
  assert.equal(countsOf(upTo(800), 1).get(S96)!.quiet, false);
});

test('manual rooms and markers split counts: lines after the press count in the new room only', () => {
  const d = createDetector();
  const inputs: DetectorInput[] = [line(0, 1), line(0, 1), line(2, 1), line(2, 1), { kind: 'manual', key: FIXTURE_KEY, t: T(3) }, line(4, 1), line(6, 1)];
  for (const i of inputs) d.push(i);
  assert.equal(countsOf(d, 1).get(1)!.shown, 2);
  assert.equal(countsOf(d, 2).get(1)!.shown, 1);
});

test('an empty room has no counts', () => {
  const d = createDetector();
  d.push({ kind: 'manual', key: FIXTURE_KEY, t: T(1) });
  assert.deepEqual(roomCounts(d.run!.rooms[0]!), []);
});
