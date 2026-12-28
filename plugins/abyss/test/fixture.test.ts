// Anchors of the synthetic fixture: every number the analysis note gives (docs/spikes/abyss-gamelog.md) must hold in the expanded events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent } from '@eve-cyno/plugin-api';
import { BASE_MS, FIXTURE_KEY, MARKER_CANDIDATES, NON_NPC_OBJECT, ROWS, fixtureEvents, withPlayers } from './fixtures/run-2026-11-23.js';

const ev = fixtureEvents();
const sec = (e: GameEvent): number => (e.t - BASE_MS) / 1000;
const isNpcWeapon = (e: GameEvent): boolean => (e.kind === 'MissIn' || e.kind === 'DamageIn') && e.entity !== undefined;
const weapon = ev.filter(isNpcWeapon);
/** Weapon lines of one NPC name in one second. */
const count = (name: string, s: number): number => weapon.filter((e) => e.entity === name && sec(e) === s).length;
const nonNotice = ev.filter((e) => e.kind !== 'Notice');
const combatSecs = [...new Set(nonNotice.map(sec))].sort((a, b) => a - b);

test('rows are tagged spike or filler', () => {
  assert.ok(ROWS.length > 0);
  for (const r of ROWS) assert.ok(r.tag === 'spike' || r.tag === 'filler');
  assert.ok(ROWS.some((r) => r.tag === 'spike') && ROWS.some((r) => r.tag === 'filler'));
});

test('events: one key, 1 s resolution, sorted, rx = t', () => {
  assert.ok(ev.every((e) => e.key === FIXTURE_KEY));
  assert.equal(FIXTURE_KEY, 'a'.repeat(32));
  assert.ok(ev.every((e) => e.t % 1000 === 0 && e.rx === e.t));
  for (let i = 1; i < ev.length; i++) assert.ok(ev[i - 1]!.t <= ev[i]!.t);
  assert.equal(new Date(BASE_MS).toISOString(), '2026-11-23T19:58:00.000Z');
});

test('travel: Jump notices at 182, 224, 254 and nothing from 255 to 736', () => {
  const notices = ev.filter((e) => e.kind === 'Notice');
  assert.deepEqual(notices.map(sec), [182, 224, 254]);
  assert.ok(notices.every((e) => e.notice === 'Jump'));
  assert.equal(combatSecs[0], 737);
  assert.ok(!ev.some((e) => sec(e) > 254 && sec(e) < 737));
});

test('first combat 737, 930 and 1140; room gaps 36 and 61 s', () => {
  assert.ok(combatSecs.includes(737) && combatSecs.includes(930) && combatSecs.includes(1140));
  assert.equal(combatSecs.at(-1), 1260);
  const gaps = combatSecs.slice(1).map((s, i) => ({ from: combatSecs[i]!, gap: s - combatSecs[i]! })).filter((g) => g.gap > 5);
  assert.deepEqual(gaps, [{ from: 894, gap: 36 }, { from: 1079, gap: 61 }]);
});

test('no pause over 5 s inside a room', () => {
  for (const [a, b] of [[737, 894], [930, 1079], [1140, 1260]] as const) {
    const s = combatSecs.filter((x) => x >= a && x <= b);
    assert.equal(s[0], a);
    assert.equal(s.at(-1), b);
    for (let i = 1; i < s.length; i++) assert.ok(s[i]! - s[i - 1]! <= 5, `pause before ${s[i]}`);
  }
});

test('first-volley table (weapon lines per type per second)', () => {
  assert.equal(count('Sparkneedle Tessella', 737), 5);
  assert.equal(count('Strikeneedle Tessella', 737), 1);
  assert.equal(count('Striking Leshak', 746), 2);
  assert.equal(count('Blinding Leshak', 746), 1);
  assert.equal(count('Devoted Smith', 930), 3);
  assert.equal(count('Devoted Fisher', 930), 2);
  assert.equal(count('Devoted Knight', 932), 2);
  assert.equal(count('Gazedimmer Tessella', 1140), 2);
  assert.equal(count('Spotlighter Tessella', 1140), 1);
  assert.equal(count('Bathyic Abyssal Overmind', 1146), 1);
});

test('cycles repeat the counts; 96 falls to 4 at 843; mixed volleys at 863 and 975', () => {
  for (const s of [737, 739, 741]) assert.equal(count('Sparkneedle Tessella', s), 5);
  for (const s of [746, 751, 756]) assert.equal(count('Striking Leshak', s), 2);
  for (const s of [930, 935, 940]) assert.equal(count('Devoted Smith', s), 3);
  assert.equal(count('Sparkneedle Tessella', 841), 5);
  assert.equal(count('Sparkneedle Tessella', 843), 4);
  assert.equal(count('Sparkneedle Tessella', 845), 4);
  const at = (s: number, name: string, kind: string): number => ev.filter((e) => sec(e) === s && e.entity === name && e.kind === kind).length;
  assert.equal(at(863, 'Sparkneedle Tessella', 'MissIn'), 3);
  assert.equal(at(863, 'Sparkneedle Tessella', 'DamageIn'), 1);
  assert.equal(at(975, 'Devoted Smith', 'MissIn'), 2);
  assert.equal(at(975, 'Devoted Smith', 'DamageIn'), 1);
});

test('Strikeneedle: last weapon line 783, our fire 886 to 894; neuts twice per Smith cycle', () => {
  const s104 = weapon.filter((e) => e.entity === 'Strikeneedle Tessella').map(sec);
  assert.equal(Math.max(...s104), 783);
  const out = ev.filter((e) => e.kind === 'DamageOut' && e.entity === 'Strikeneedle Tessella').map(sec);
  assert.deepEqual(out.filter((s) => s >= 886), [886, 888, 890, 892, 894]);
  for (const s of [930, 935, 940]) assert.equal(ev.filter((e) => sec(e) === s && e.kind === 'NeutIn' && e.entity === 'Devoted Smith').length, 2);
});

test('non-NPC objects at 812, 990, 1024 and 1163', () => {
  const o = ev.filter((e) => e.entity === NON_NPC_OBJECT);
  assert.equal(NON_NPC_OBJECT, 'Fixture Cache Object');
  assert.deepEqual(o.map(sec), [812, 990, 1024, 1163]);
  assert.ok(o.every((e) => e.kind === 'DamageOut'));
});

test('type sets per room', () => {
  const types = (a: number, b: number): string[] => [...new Set(weapon.filter((e) => sec(e) >= a && sec(e) <= b).map((e) => e.entity!))].sort();
  assert.deepEqual(types(737, 894), ['Blinding Leshak', 'Sparkneedle Tessella', 'Strikeneedle Tessella', 'Striking Leshak']);
  assert.deepEqual(types(930, 1079), ['Devoted Fisher', 'Devoted Knight', 'Devoted Smith']);
  assert.deepEqual(types(1140, 1260), ['Bathyic Abyssal Overmind', 'Gazedimmer Tessella', 'Spotlighter Tessella']);
});

test('withPlayers adds only invented players and keeps the order', () => {
  const p = withPlayers(ev);
  assert.ok(p.length > ev.length);
  const added = p.filter((e) => !ev.includes(e));
  assert.ok(added.length > 0 && added.every((e) => e.entityIsPlayer === true || e.entity === 'Pilot Bravo'));
  assert.ok(added.some((e) => e.entity === 'Pilot Alpha[INV1]' && e.entityIsPlayer === true));
  assert.ok(added.some((e) => e.entity === 'Pilot Bravo'));
  for (let i = 1; i < p.length; i++) assert.ok(p[i - 1]!.t <= p[i]!.t);
  assert.ok(!ev.some((e) => e.entity?.startsWith('Pilot')));
});

test('marker candidates are seconds, not events', () => {
  assert.deepEqual([...MARKER_CANDIDATES], [741, 745, 930, 934, 1144, 1149]);
});
