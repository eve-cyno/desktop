// View model: subject choice, the HUD model on the fixture, states, order, counts, privacy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDetector, type Detector, type DetectorInput } from '../src/logic/detector.js';
import { newCounters, toInput, type Input } from '../src/logic/edge.js';
import { hudModel, pickSubject, pressNewRoom, type HudInput } from '../src/logic/view.js';
import { aliasIdByName, npcByName } from '../src/tables/tables.js';
import { BASE_MS, FIXTURE_KEY, NON_NPC_OBJECT, fixtureEvents, withPlayers } from './fixtures/run-2026-11-23.js';

const T = (s: number): number => BASE_MS + s * 1000;
const id = (n: string): number => npcByName(n)!.typeId;
const line = (key: string, s: number, typeId: number, weapon = true): Input => ({ kind: 'line', key, t: T(s), typeId, weapon });
function fixtureDetector(events = fixtureEvents(), upTo = Infinity): Detector {
  const d = createDetector();
  const c = newCounters();
  for (const e of events) { const i = toInput(e, c); if (i !== null && i.t <= T(upTo)) d.push(i); }
  return d;
}
const BASE: Omit<HudInput, 'run'> = { logFound: true, tier: 4, weather: 'firestorm', partial: false };
const model = (d: Detector, o: Partial<Omit<HudInput, 'run'>> = {}) => hudModel({ ...BASE, ...o, run: d.run });

test('states: nolog beats everything; no run is norun; an empty manual room is waiting; a room with rows is room', () => {
  assert.equal(hudModel({ ...BASE, logFound: false, run: fixtureDetector().run }).state, 'nolog');
  assert.equal(hudModel({ ...BASE, run: null }).state, 'norun');
  const d = fixtureDetector(fixtureEvents(), 800);
  assert.equal(model(d).state, 'room');
  d.push({ kind: 'manual', key: FIXTURE_KEY, t: T(805) });
  const w = model(d);
  assert.equal(w.state, 'waiting');
  assert.equal(w.room?.n, 2);
  assert.equal(w.room?.mode, 'manual');
  assert.equal(w.rows.length, 0);
  assert.deepEqual(w.empty, { title: 'Waiting for the first volley', body: 'Room 2 was started by you. The first NPC that fires fills it.' });
  assert.equal(hudModel({ ...BASE, logFound: false, run: null }).empty?.title, 'No game log found');
  assert.equal(hudModel({ ...BASE, run: null }).empty?.title, 'No Abyssal run yet');
  assert.equal(model(fixtureDetector(fixtureEvents(), 800)).empty, null);
});

test('an automatic room with no weapon line yet (a presence line only) is not "started by you"', () => {
  const d = createDetector();
  d.push({ kind: 'line', key: FIXTURE_KEY, t: T(10), typeId: 1, weapon: false });
  const w = model(d);
  assert.equal(w.state, 'waiting');
  assert.equal(w.room?.mode, 'auto');
  assert.equal(w.empty?.title, 'Waiting for the first volley');
  assert.equal(w.empty?.body, 'Room 1: waiting for the first volley');
});

test('an ended run reads as no run', () => {
  const d = fixtureDetector();
  d.push({ kind: 'end', key: FIXTURE_KEY, t: T(1300) });
  assert.equal(model(d).state, 'norun');
});

test('room 1 of the fixture: rows by type id, counts, order by band then score then name', () => {
  const m = model(fixtureDetector(fixtureEvents(), 800));
  assert.equal(m.room?.n, 1);
  assert.equal(m.room?.mode, 'auto');
  const want = ['Sparkneedle Tessella', 'Strikeneedle Tessella', 'Striking Leshak', 'Blinding Leshak'].map(id).sort((x, y) => x - y);
  assert.deepEqual(m.rows.map((r) => r.typeId).sort((x, y) => x - y), want);
  const rank = { first: 0, next: 1, last: 2, unrated: 3 } as const;
  for (let i = 1; i < m.rows.length; i++) {
    const a = m.rows[i - 1]!, b = m.rows[i]!;
    assert.ok(rank[a.band.key] <= rank[b.band.key]);
  }
  const spark = m.rows.find((r) => r.name === 'Sparkneedle Tessella')!;
  assert.equal(spark.count.text, 'x5');
  assert.equal(spark.state, 'active');
});

test('count text: "xN of M" when the shown count is below the highest seen; quiet keeps the count', () => {
  const full = model(fixtureDetector());
  const r1 = fixtureDetector(fixtureEvents(), 894);
  const spark = model(r1).rows.find((r) => r.name === 'Sparkneedle Tessella')!;
  assert.equal(spark.count.shown, 4);
  assert.equal(spark.count.max, 5);
  assert.equal(spark.count.text, 'x4 of 5');
  assert.ok(full.rows.length > 0);
  const quiet = model(fixtureDetector(fixtureEvents(), 800)).rows.find((r) => r.name === 'Strikeneedle Tessella')!;
  assert.equal(quiet.state, 'quiet');
  assert.equal(quiet.count.text, 'x1');
});

test('rows are keyed once per type id (no duplicates) and a presence-only type has no row', () => {
  const d = createDetector();
  const k = 'k'.repeat(32);
  d.push(line(k, 0, id('Devoted Knight')));
  d.push(line(k, 1, id('Devoted Knight')));
  d.push(line(k, 2, id('Devoted Smith'), false));
  const m = hudModel({ ...BASE, run: d.run });
  assert.deepEqual(m.rows.map((r) => r.typeId), [id('Devoted Knight')]);
});

test('header: room number and mode, the tier chip and the weather line; Dark shows its line', () => {
  const d = fixtureDetector(fixtureEvents(), 800);
  const m = model(d);
  assert.deepEqual(m.tierChip, { text: 'T4 Raging, Firestorm', set: true });
  assert.equal(m.weatherLine, 'Firestorm: thermal resist -50 or 70 % for everyone. Deal thermal damage.');
  assert.equal(model(d, { weather: 'dark' }).weatherLine, "Dark: turret range -50 or 70 % for everyone. No resist hole: hit each NPC's weak type.");
  assert.equal(model(d, { weather: 'dark' }).tierChip.text, 'T4 Raging, Dark');
  assert.equal(model(d, { weather: null }).weatherLine, null);
  assert.equal(model(d, { tier: null, weather: 'exotic' }).weatherLine, 'Exotic: kinetic resist -30 to 70 % for everyone. Deal kinetic damage.');
  assert.equal(model(d, { tier: null, weather: 'exotic' }).tierChip.text, 'Tier not set, Exotic');
  assert.deepEqual(model(d, { tier: null, weather: null }).tierChip, { text: 'Tier and weather not set', set: false });
});

test('partial shows the strip text only with a room or a waiting state', () => {
  const d = fixtureDetector(fixtureEvents(), 800);
  assert.equal(model(d).partial, null);
  assert.equal(model(d, { partial: true }).partial, 'Some log lines were dropped. Counts may be low.');
  assert.equal(hudModel({ ...BASE, partial: true, run: null }).partial, null);
  assert.equal(hudModel({ ...BASE, partial: true, logFound: false, run: d.run }).partial, null);
});

test('subject: the key whose current room opened last; ties go to the newest line; ended runs lose; then key order', () => {
  const a = createDetector(), b = createDetector();
  const m = new Map([['a'.repeat(32), a], ['b'.repeat(32), b]]);
  assert.equal(pickSubject(m), null);
  a.push(line('a'.repeat(32), 0, 96));
  assert.equal(pickSubject(m), 'a'.repeat(32));
  b.push(line('b'.repeat(32), 5, 96));
  assert.equal(pickSubject(m), 'b'.repeat(32));
  a.push(line('a'.repeat(32), 8, 104)); // same room as before (gap under 15 s): openedT is still 0
  assert.equal(pickSubject(m), 'b'.repeat(32));
  b.push({ kind: 'manual', key: 'b'.repeat(32), t: T(50) });
  a.push({ kind: 'manual', key: 'a'.repeat(32), t: T(50) });
  a.push(line('a'.repeat(32), 60, 96));
  assert.equal(pickSubject(m), 'a'.repeat(32)); // both rooms opened at 50; a has the newest line
  b.push({ kind: 'end', key: 'b'.repeat(32), t: T(70) });
  a.push({ kind: 'end', key: 'a'.repeat(32), t: T(70) });
  assert.equal(pickSubject(m), 'a'.repeat(32)); // both ended and level: smaller key
});

test('subject: a live run beats an ended one', () => {
  const a = createDetector(), b = createDetector();
  a.push(line('a'.repeat(32), 10, 96));
  b.push(line('b'.repeat(32), 0, 96));
  a.push({ kind: 'end', key: 'a'.repeat(32), t: T(11) });
  assert.equal(pickSubject(new Map([['a'.repeat(32), a], ['b'.repeat(32), b]])), 'b'.repeat(32));
});

test('the manual press acts on the subject only', () => {
  const ka = 'a'.repeat(32), kb = 'b'.repeat(32);
  const a = createDetector(), b = createDetector();
  a.push(line(ka, 0, 96));
  b.push(line(kb, 5, 96));
  const m = new Map([[ka, a], [kb, b]]);
  assert.equal(pressNewRoom(m, T(20)), kb);
  assert.equal(b.run!.rooms.length, 2);
  assert.equal(a.run!.rooms.length, 1);
  assert.equal(pressNewRoom(new Map(), T(20)), null);
});

test('privacy: the model over a run with players holds no player name, cache object, weapon text or key', () => {
  const d = fixtureDetector(withPlayers(fixtureEvents()));
  for (const up of [800, 1000, 1260]) {
    const dd = fixtureDetector(withPlayers(fixtureEvents()), up);
    const j = JSON.stringify(model(dd, { partial: true }));
    for (const bad of ['Pilot', 'INV1', 'Bravo', 'Alpha', NON_NPC_OBJECT, 'Fixture', 'Weapon', FIXTURE_KEY]) assert.equal(j.includes(bad), false, bad);
  }
  const j = JSON.stringify(model(d));
  assert.equal(j.includes(FIXTURE_KEY), false);
  const row = model(d).rows[0]!;
  assert.deepEqual(Object.keys(row).sort(), ['band', 'chips', 'count', 'damage', 'name', 'ramp', 'state', 'typeId', 'weak']);
});

// plain Drifter names
test('Drifter rows: Karybdis shows its tier figure, with no tier no dps figure; Scylla shows 40 dps', () => {
  const d = createDetector();
  d.push(line(FIXTURE_KEY, 0, aliasIdByName('Karybdis Tyrannos')!));
  d.push(line(FIXTURE_KEY, 1, aliasIdByName('Scylla Tyrannos')!));
  const t3 = model(d, { tier: 3 });
  assert.match(t3.rows.find((r) => r.name === 'Karybdis Tyrannos')!.damage, /300 dps/);
  assert.match(t3.rows.find((r) => r.name === 'Scylla Tyrannos')!.damage, /40 dps/);
  const none = model(d, { tier: null });
  assert.doesNotMatch(none.rows.find((r) => r.name === 'Karybdis Tyrannos')!.damage, /dps|NaN/);
});

test('a fourth room starts a new run: the HUD reads Room 1 after three rooms', () => {
  const d = createDetector();
  for (const [s, n] of [[0, 'Sparkneedle Tessella'], [100, 'Devoted Smith'], [200, 'Gazedimmer Tessella'], [300, 'Striking Leshak']] as const) d.push(line(FIXTURE_KEY, s, id(n)));
  assert.equal(model(d).room?.n, 1, 'the fourth room is room 1 of a new run');
  assert.equal(d.run!.index, 2);
  // three rooms of that run by presses with a line each; a fourth press starts the next run at room 1
  d.push(line(FIXTURE_KEY, 400, id('Devoted Smith')));
  d.push(line(FIXTURE_KEY, 500, id('Gazedimmer Tessella')));
  assert.equal(model(d).room?.n, 3);
  d.push({ kind: 'manual', key: FIXTURE_KEY, t: T(550) });
  assert.deepEqual([d.run!.index, model(d).room?.n], [3, 1]);
});
