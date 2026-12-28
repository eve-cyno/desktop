import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AlarmEngine, type Alarm } from '../src/logic/alarm.js';
import { within } from '../src/logic/distance.js';
import type { Reference } from '../src/logic/location.js';
import { parseLine } from '../src/logic/parse.js';
import { SystemState, type StateChange, type SystemEntry } from '../src/logic/state.js';
import { bundled, bundledShips, fixtureLines } from './bundled.js';

const u = bundled();
const ships = bundledShips();
const LIMIT = 300_000;
const JITA = u.byName.get('jita')!;
const atJumps = (n: number): number => [...within(u, [JITA], n).entries()].find(([, j]) => j === n)![0];

function rig() {
  const c = { t: 1_000_000 };
  const engine = new AlarmEngine({ u, now: () => c.t, limitMs: LIMIT });
  engine.setConfig({ loudJumps: 2, quietJumps: 5, sound: true });
  const me: Reference = { label: 'Test Pilot Alpha', system: JITA, kind: 'character' };
  engine.setReferences([me]);
  return { c, engine, me };
}
const entry = (system: number, over: Partial<SystemEntry> = {}): SystemEntry => ({
  system, pilots: new Set(), plus: 3, ships: new Map(), flags: new Set(), firstAt: 0, lastAt: 0, expiresAt: 0, closed: false, localCount: null, reports: 1, silent: false, ...over,
});
const change = (type: StateChange['type'], system: number, over: Partial<SystemEntry> = {}): StateChange => ({ type, entry: entry(system, over), before: 0 });
const moved = (r: ReturnType<typeof rig>, system: number): Alarm[] => {
  const m: Reference = { ...r.me, system };
  r.engine.setReferences([m]);
  return r.engine.onMoved([m], [entry(atJumps(5))]);
};

test('opened at 2 jumps is an alert with sound', () => {
  const a = rig().engine.onChange(change('opened', atJumps(2)));
  assert.equal(a?.severity, 'alert'); assert.equal(a?.sound, true);
});
test('opened at 3 jumps is attention, and the sound setting still counts', () => {
  const a = rig().engine.onChange(change('opened', atJumps(3)));
  assert.equal(a?.severity, 'attention'); assert.equal(a?.sound, true);
});
test('opened at 6 jumps says nothing', () => {
  assert.equal(rig().engine.onChange(change('opened', atJumps(6))), null);
});
test('grew in range fires, then nothing for 5 minutes', () => {
  const r = rig();
  assert.notEqual(r.engine.onChange(change('grew', atJumps(2))), null);
  r.engine.sent(true);
  r.c.t += LIMIT - 1;
  assert.equal(r.engine.onChange(change('grew', atJumps(2))), null);
  r.c.t += 1;
  assert.notEqual(r.engine.onChange(change('grew', atJumps(2))), null);
});
test('quiet, then the count grows at 2 jumps after a move: fires inside the 5 minutes', () => {
  const r = rig();
  const s = atJumps(3);
  assert.equal(r.engine.onChange(change('opened', s))?.severity, 'attention');
  r.engine.setReferences([{ ...r.me, system: [...within(u, [s], 2).entries()].find(([i, j]) => j === 2 && within(u, [i], 2).has(s))![0] }]);
  r.c.t += 1000;
  assert.equal(r.engine.onChange(change('grew', s))?.severity, 'alert');
});
test('updated, closed and expired say nothing', () => {
  for (const t of ['updated', 'closed', 'expired'] as const) assert.equal(rig().engine.onChange(change(t, atJumps(1))), null, t);
});
test('a closed entry says nothing even when it grew', () => {
  assert.equal(rig().engine.onChange(change('grew', atJumps(1), { closed: true })), null);
});
test('a silent entry says nothing, in onChange and in onMoved (C16)', () => {
  const r = rig();
  assert.equal(r.engine.onChange(change('opened', atJumps(1), { silent: true })), null);
  r.engine.setReferences([]);
  assert.deepEqual(r.engine.onMoved([r.me], [entry(atJumps(1), { silent: true })]), []);
});
test('a Local list alone says nothing', () => {
  assert.equal(rig().engine.onChange(change('opened', atJumps(1), { reports: 0, localCount: 12 })), null);
});
test('nv at 1 jump is an alert', () => {
  assert.equal(rig().engine.onChange(change('opened', atJumps(1), { flags: new Set(['nv']), plus: 0 }))?.severity, 'alert');
});
test('onMoved into range of an open entry fires by the same thresholds and shares the limit', () => {
  const r = rig();
  const far = atJumps(9);
  const s = atJumps(1);
  r.engine.setReferences([{ ...r.me, system: far }]);
  assert.equal(r.engine.onChange(change('opened', s)), null, 'out of range');
  const here: Reference = { ...r.me, system: JITA };
  r.engine.setReferences([here]);
  const a = r.engine.onMoved([here], [entry(s)]);
  assert.equal(a.length, 1); assert.equal(a[0].severity, 'alert');
  r.engine.sent(true);
  assert.equal(r.engine.onChange(change('grew', s)), null, 'the limit is shared');
});
test('onMoved from quiet to loud fires with the limit spent', () => {
  const r = rig();
  const s = atJumps(5);
  assert.equal(r.engine.onChange(change('opened', s))?.severity, 'attention');
  r.engine.sent(true);
  const m: Reference = { ...r.me, system: [...within(u, [s], 2).keys()][0] };
  r.engine.setReferences([m]);
  assert.equal(r.engine.onMoved([m], [entry(s)])[0]?.severity, 'alert');
});
test('onMoved closer inside one ring: nothing with the limit spent, then it fires', () => {
  const r = rig();
  const s = atJumps(5);
  assert.equal(r.engine.onChange(change('opened', s))?.severity, 'attention');
  r.engine.sent(true);
  const fromS = within(u, [s], 4);
  const ring = (j: number): number => [...fromS.entries()].find(([, n]) => n === j)![0];
  const step = (system: number): Alarm[] => { const m: Reference = { ...r.me, system }; r.engine.setReferences([m]); return r.engine.onMoved([m], [entry(s)]); };
  assert.deepEqual(step(ring(4)), []);
  r.c.t += LIMIT;
  assert.equal(step(ring(3))[0]?.severity, 'attention');
});
test('onMoved no closer says nothing, and moving away and back counts as closer', () => {
  const r = rig();
  const s = atJumps(3);
  assert.notEqual(r.engine.onChange(change('opened', s)), null);
  r.engine.sent(true);
  r.c.t += LIMIT;
  const m: Reference = { ...r.me, system: JITA };
  r.engine.setReferences([m]);
  assert.deepEqual(r.engine.onMoved([m], [entry(s)]), [], 'the same jumps');
  const away: Reference = { ...r.me, system: atJumps(9) };
  r.engine.setReferences([away]);
  assert.deepEqual(r.engine.onMoved([away], [entry(s)]), []);
  r.engine.setReferences([m]);
  assert.equal(r.engine.onMoved([m], [entry(s)]).length, 1);
});
test('editing the home systems fires nothing, now or at another character\'s move', () => {
  const r = rig();
  const s = atJumps(8);
  r.engine.onChange(change('opened', s));
  const home: Reference = { label: u.names[s], system: s, kind: 'home' };
  r.engine.setReferences([r.me, home]);
  assert.deepEqual(r.engine.onMoved([r.me], [entry(s)]), [], 'the character did not get closer');
});
test('alarmSound off means no sound on an alert', () => {
  const r = rig();
  r.engine.setConfig({ loudJumps: 2, quietJumps: 5, sound: false });
  const a = r.engine.onChange(change('opened', atJumps(1)));
  assert.equal(a?.severity, 'alert'); assert.equal(a?.sound, false);
});
test('a loud threshold above the quiet one acts as both equal', () => {
  const r = rig();
  r.engine.setConfig({ loudJumps: 6, quietJumps: 2, sound: true });
  assert.equal(r.engine.onChange(change('opened', atJumps(6)))?.severity, 'alert');
  assert.equal(r.engine.onChange(change('opened', atJumps(7))), null);
});
test('0 and 0 still alarm in the very system', () => {
  const r = rig();
  r.engine.setConfig({ loudJumps: 0, quietJumps: 0, sound: true });
  assert.equal(r.engine.onChange(change('opened', JITA))?.severity, 'alert');
  assert.equal(r.engine.onChange(change('opened', atJumps(1))), null);
});
test('no reference means no alarm', () => {
  const r = rig();
  r.engine.setReferences([]);
  assert.equal(r.engine.onChange(change('opened', atJumps(1))), null);
});
test('the title says Hostile, or the ship when there is one type', () => {
  const r = rig();
  const s = atJumps(2);
  assert.equal(r.engine.onChange(change('opened', s))?.title, `Hostile x3 in ${u.names[s]}`);
  const one = change('opened', atJumps(1), { plus: 0, ships: new Map([[1, { typeId: 1, name: 'Hurricane', group: 'x', count: 3 }]]) });
  assert.equal(r.engine.onChange(one)?.title, `Hurricane x3 in ${u.names[one.entry.system]}`);
  const two = change('opened', atJumps(4), { ships: new Map([[1, { typeId: 1, name: 'Hurricane', group: 'x', count: 3 }], [2, { typeId: 2, name: 'Sabre', group: 'x', count: 1 }]]) });
  assert.ok(r.engine.onChange(two)?.title.startsWith('Hostile x'));
});
test('the body names the reference; a home says so', () => {
  const r = rig();
  assert.equal(r.engine.onChange(change('opened', atJumps(2)))?.body, '2 jumps from Test Pilot Alpha');
  assert.equal(r.engine.onChange(change('opened', atJumps(1)))?.body, '1 jump from Test Pilot Alpha');
  r.engine.setReferences([{ label: 'Jita', system: JITA, kind: 'home' }]);
  assert.equal(r.engine.onChange(change('opened', atJumps(3)))?.body, '3 jumps from home: Jita');
});
test('every alarm of the fixtures carries only table values, never a pilot', () => {
  for (const row of fixtureLines()) {
    if (row.kind !== 'report') continue;
    const now = 1_000_000;
    const lastSystem = row.lastSystem === undefined ? -1 : u.byName.get(row.lastSystem.toLowerCase()) ?? -1;
    const trusted = new Set((row.trusted ?? []).map(Number));
    const p = parseLine(row.text, { u, ships, trusted, lastSystem });
    const change2 = new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => now }).apply(p, now);
    if (change2 === null) continue;
    const engine = new AlarmEngine({ u, now: () => now, limitMs: LIMIT });
    engine.setConfig({ loudJumps: 2, quietJumps: 5, sound: true });
    engine.setReferences([{ label: 'Me', system: change2.entry.system, kind: 'character' }]);
    const a = engine.onChange(change2);
    assert.notEqual(a, null, row.text);
    assert.equal(a!.body, '0 jumps from Me');
    const m = /^(.+) x(\d+) in (.+)$/.exec(a!.title);
    assert.ok(m !== null, a!.title);
    assert.equal(u.byName.has(m![3].toLowerCase()), true);
    assert.ok(m![1] === 'Hostile' || [...change2.entry.ships.values()].some(s => s.name === m![1]), a!.title);
    assert.ok(!/pilot/i.test(a!.title) && !/pilot/i.test(a!.body), a!.title);
  }
});
test('a refused alarm keeps its count: the next one says how many were held back, and its limit is not spent', () => {
  const r = rig();
  const s = atJumps(1), t = atJumps(2);
  assert.notEqual(r.engine.onChange(change('opened', s)), null);
  r.engine.sent(false);
  const next = r.engine.onChange(change('opened', t));
  assert.equal(next?.held, 1);
  assert.ok(next?.body.endsWith('+1 more'), next?.body);
  r.engine.sent(true);
  const after = r.engine.onChange(change('grew', s));
  assert.equal(after?.held, 0, 'the count went out');
  assert.ok(after !== null, 'the refused system can still alarm');
});
test('a carrier refused too hands its count on', () => {
  const r = rig();
  r.engine.onChange(change('opened', atJumps(1)));
  r.engine.sent(false);
  r.engine.onChange(change('opened', atJumps(2)));
  r.engine.sent(false);
  assert.equal(r.engine.onChange(change('opened', atJumps(3)))?.held, 2);
});
test('onMoved sends the nearest first: the host takes three', () => {
  const r = rig();
  const far = atJumps(5), near = atJumps(1);
  const away: Reference = { ...r.me, system: atJumps(9) };
  r.engine.setReferences([away]);
  const here: Reference = { ...r.me, system: JITA };
  r.engine.setReferences([here]);
  assert.deepEqual(r.engine.onMoved([here], [entry(far), entry(near)]).map(a => a.system), [near, far]);
});
test('a burst does not end in silence: the worst refused alarm comes back when the host can take it', () => {
  const r = rig();
  const quiet = atJumps(4), loud = atJumps(1);
  assert.notEqual(r.engine.onChange(change('opened', quiet)), null);
  assert.notEqual(r.engine.onChange(change('opened', loud)), null);
  r.engine.sent(false); r.engine.sent(false);
  const open = [entry(quiet), entry(loud)];
  assert.equal(r.engine.retry(open), null, 'not before the host can take it');
  r.c.t += 10_000;
  const a = r.engine.retry(open);
  assert.equal(a?.system, loud); assert.equal(a?.severity, 'alert'); assert.equal(a?.sound, true);
  assert.ok(a?.body.endsWith('+1 more'), a?.body);
  r.engine.sent(true);
  assert.equal(r.engine.retry(open), null, 'once');
});
test('a retry refused again is tried again; a closed or far system is not', () => {
  const r = rig();
  const s = atJumps(1);
  r.engine.onChange(change('opened', s));
  r.engine.sent(false);
  r.c.t += 10_000;
  assert.notEqual(r.engine.retry([entry(s)]), null);
  r.engine.sent(false);
  r.c.t += 10_000;
  assert.notEqual(r.engine.retry([entry(s)]), null);
  r.engine.sent(false);
  r.c.t += 10_000;
  assert.equal(r.engine.retry([]), null, 'the report ended');
  r.engine.onChange(change('opened', atJumps(2)));
  r.engine.sent(false);
  r.engine.setReferences([]);
  r.c.t += 10_000;
  assert.equal(r.engine.retry([entry(atJumps(2))]), null, 'nobody is near it now');
});
test('two refused alarms on a system spend no limit, and a shown one keeps it', () => {
  const r = rig();
  const s = atJumps(1);
  r.engine.setReferences([{ ...r.me, system: atJumps(5) }]);
  const home = [...within(u, [s], 4).entries()].find(([, j]) => j === 4)![0];
  r.engine.setReferences([{ ...r.me, system: home }]);
  assert.equal(r.engine.onChange(change('opened', s))?.severity, 'attention');
  r.engine.setReferences([{ ...r.me, system: JITA }]);
  assert.equal(r.engine.onChange(change('grew', s))?.severity, 'alert');
  r.engine.sent(false); r.engine.sent(false);
  assert.notEqual(r.engine.onChange(change('grew', s)), null, 'neither was shown');
  r.engine.sent(true);
  assert.equal(r.engine.onChange(change('grew', s)), null, 'this one was');
});
test('a reference that left holds no check: back at the same spot it counts, by the limit', () => {
  const r = rig();
  const s = atJumps(1);
  assert.notEqual(r.engine.onChange(change('opened', s)), null);
  r.engine.sent(true);
  r.engine.setReferences([]);
  r.engine.setReferences([r.me]);
  assert.equal(r.engine.onMoved([r.me], [entry(s)]).length, 0, 'a blip stays under the limit');
  r.engine.setReferences([]);
  r.c.t += LIMIT;
  r.engine.setReferences([r.me]);
  assert.equal(r.engine.onMoved([r.me], [entry(s)]).length, 1);
});
test('a tick does not swallow a move: a closer place waits for onMoved', () => {
  const r = rig();
  const s = atJumps(4);
  assert.notEqual(r.engine.onChange(change('opened', s)), null);
  r.engine.sent(true);
  r.c.t += LIMIT;
  const m: Reference = { ...r.me, system: [...within(u, [s], 1).entries()].find(([, j]) => j === 1)![0] };
  r.engine.setReferences([m]);
  assert.equal(r.engine.onMoved([m], [entry(s)]).length, 1);
});
test('20 systems in one second: no throw, and what the host refused is counted', () => {
  const r = rig();
  const near = [...within(u, [JITA], 5).keys()].slice(0, 20);
  let accepted = 0, refused = 0;
  for (const s of near) {
    const a = r.engine.onChange(change('opened', s));
    assert.notEqual(a, null);
    if (accepted < 3) { accepted++; r.engine.sent(true); } else { refused++; r.engine.sent(false); }
  }
  assert.equal(accepted, 3); assert.equal(refused, 17);
  r.c.t += 10_000;
  const later = r.engine.onChange(change('grew', near[19]));
  assert.ok(later !== null); assert.equal(later!.held, 17);
});
test('closest names the nearest entry that could alarm and spends no limit', () => {
  const r = rig();
  const a = entry(atJumps(4)), b = entry(atJumps(2)), silent = entry(atJumps(1), { silent: true });
  assert.equal(r.engine.closest([]), null);
  assert.equal(r.engine.closest([a, b, silent])?.title, `Hostile x3 in ${u.names[b.system]}`);
  assert.equal(r.engine.closest([a, b])?.severity, 'alert');
  assert.notEqual(r.engine.onChange(change('opened', b.system)), null, 'the limit was not spent');
});
test('sent with nothing pending does nothing', () => {
  const r = rig();
  r.engine.sent(false);
  assert.equal(r.engine.onChange(change('opened', atJumps(1)))?.held, 0);
});
