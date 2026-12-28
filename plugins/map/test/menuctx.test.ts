import { ZARZAKH_ID } from '../src/logic/route.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePack } from '../src/data/pack.js';
import type { Universe } from '../src/data/universe.js';
import type { CharRow } from '../src/app/characters.js';
import type { FollowView } from '../src/logic/follow.js';
import { adjacency } from '../src/logic/jumpbridges.js';
import { buildContext, everyFallback, menuSubline, type ContextInput } from '../src/logic/menuctx.js';
import { tinyPack } from './fixtures.js';
import { zz } from './zarzakh.js';

// SQUARE: 0-1-3 and 0-2-3 tie (avoid tests). `long`: a 72-system chain for the jump caps.
const SQUARE: [number, number][] = [[0, 1], [0, 2], [1, 3], [2, 3]];
function universe(n: number, gates: [number, number][]): Universe {
  return decodePack(tinyPack({ systems: Array.from({ length: n }, (_, i) => ({ id: 100 + i, name: 'S' + i, security: 0.5 })), gates }), 'x');
}
const u = universe(4, SQUARE);
const SEP = '·';
const FOLLOW: FollowView = { source: null, characterId: null, systemIdx: null, paused: false, note: 'none' };
const row = (id: number, name: string, online: boolean, over: Partial<CharRow> = {}): CharRow =>
  ({ id, name, online, location: { kind: 'unknown' }, systemIdx: null, drawn: false, ...over });

function input(over: Partial<ContextInput> = {}, uni: Universe = u): ContextInput {
  return {
    universe: uni, target: { kind: 'system', idx: 3, id: uni.ids[3], regionId: 1, markers: 0 }, view: 'universe', via: 'pointer', at: { x: 5, y: 6 },
    route: { from: 0, mode: 'fastest', avoid: [], useJb: false, every: false }, bridges: undefined,
    send: { available: true, busy: false, rows: [], groups: [], lastFail: new Map() },
    follow: FOLLOW, grants: { characters: true, esi: true, windows: true, clipboard: false }, shortcutsOn: true, ...over,
  };
}

// ---- route block ----
test('start: the typed or followed system as the panel resolves it; none gives no_start', () => {
  const a = buildContext(input());
  assert.equal(a.route.start, 0); assert.deepEqual(a.route.path, [0, 1, 3]); assert.equal(a.route.why, null);
  const b = buildContext(input({ route: { from: null, mode: 'fastest', avoid: [], useJb: false, every: false } }));
  assert.equal(b.route.start, null); assert.equal(b.route.path, null); assert.equal(b.route.why, 'no_start');
});
test('X is the start: is_start, no path', () => {
  const c = buildContext(input({ route: { from: 3, mode: 'fastest', avoid: [], useJb: false, every: false } }));
  assert.equal(c.route.why, 'is_start'); assert.equal(c.route.path, null); assert.equal(c.route.start, 3);
});
test('the avoid list routes around a system, and blocks when no way is left', () => {
  const around = buildContext(input({ route: { from: 0, mode: 'fastest', avoid: [u.ids[1]], useJb: false, every: false } }));
  assert.deepEqual(around.route.path, [0, 2, 3]); assert.equal(around.route.why, null);
  const blocked = buildContext(input({ route: { from: 0, mode: 'fastest', avoid: [u.ids[1], u.ids[2]], useJb: false, every: false } }));
  assert.equal(blocked.route.path, null); assert.equal(blocked.route.why, 'avoided');
});
test('an avoided target has its route and is not forced; other systems still block it', () => {
  const open = buildContext(input({ route: { from: 0, mode: 'fastest', avoid: [u.ids[3]], useJb: false, every: false, throughZarzakh: true } }));
  assert.equal(open.route.why, null); assert.equal(open.route.path?.at(-1), 3);
  assert.equal(open.route.forced, false); assert.equal(open.route.avoided, true);
  const blocked = buildContext(input({ route: { from: 0, mode: 'fastest', avoid: [u.ids[1], u.ids[2], u.ids[3]], useJb: false, every: false } }));
  assert.equal(blocked.route.why, 'avoided');
});
test('no path and nothing avoided is why none', () => {
  const split = universe(6, [...SQUARE, [4, 5]]);
  const c = buildContext(input({ target: { kind: 'system', idx: 5, id: split.ids[5], regionId: 1, markers: 0 } }, split));
  assert.equal(c.route.why, 'none'); assert.equal(c.route.path, null);
});
test('mode and jump bridges reach the search', () => {
  const chain = universe(5, [[0, 1], [1, 2], [2, 3], [3, 4]]);
  const t = { kind: 'system', idx: 4, id: chain.ids[4], regionId: 1, markers: 0 } as const;
  const gates = buildContext(input({ target: t }, chain));
  assert.equal(gates.route.path!.length - 1, 4);
  const bridged = adjacency([[0, 4]]);
  assert.deepEqual(buildContext(input({ target: t, bridges: bridged, route: { from: 0, mode: 'fastest', avoid: [], useJb: true, every: false } }, chain)).route.path, [0, 4]);
  assert.equal(buildContext(input({ target: t, bridges: bridged, route: { from: 0, mode: 'fastest', avoid: [], useJb: false, every: false } }, chain)).route.path!.length, 5);
});
test('other targets still build a context, with no route', () => {
  for (const target of [
    { kind: 'region', regionId: 1 }, { kind: 'empty', view: 'universe', regionId: null },
    { kind: 'link', fromIdx: 0, toIdx: 1, regionId: 1 }, { kind: 'character', characterId: 4, idx: null },
  ] as const) {
    const c = buildContext(input({ target }));
    assert.deepEqual(c.target, target); assert.equal(c.targetName, ''); assert.equal(c.route.path, null); assert.equal(c.route.why, null);
    assert.equal(c.route.start, 0);
  }
});
test('the context carries target name, view, via, at, grants and the setting', () => {
  const c = buildContext(input({ view: 'region', via: 'keyboard', shortcutsOn: false }));
  assert.equal(c.targetName, 'S3'); assert.equal(c.view, 'region'); assert.equal(c.via, 'keyboard'); assert.deepEqual(c.at, { x: 5, y: 6 });
  assert.equal(c.shortcutsOn, false); assert.deepEqual(c.grants, { characters: true, esi: true, windows: true, clipboard: false });
});

// ---- every jump ----
const long = universe(72, Array.from({ length: 71 }, (_, i) => [i, i + 1] as [number, number]));
const lt = (n: number) => ({ kind: 'system', idx: n, id: long.ids[n], regionId: 1, markers: 0 }) as const;
const every = { from: 0, mode: 'fastest', avoid: [], useJb: false, every: true } as const;

test('every jump: found route keeps the switch, no note', () => {
  const c = buildContext(input({ route: every }));
  assert.equal(c.route.every, true); assert.equal(c.route.everyNote, null);
});
test('every jump fallback: no path has a reason and no note', () => {
  assert.deepEqual(everyFallback(long, null, 1), { reason: 'no_route', note: null });
  assert.equal(buildContext(input({ route: { ...every, from: 3 } })).route.everyNote, null);
});
test('every jump fallback: 61 jumps is over 50', () => {
  const p = Array.from({ length: 62 }, (_, i) => i);
  assert.deepEqual(everyFallback(long, p, 1), { reason: 'too_long', note: '61 jumps, 50 at most' });
  const c = buildContext(input({ target: lt(61), route: every }, long));
  assert.equal(c.route.everyNote, '61 jumps, 50 at most'); assert.equal(c.route.every, true);
});
test('every jump fallback: n targets over 200 waypoints', () => {
  const p = Array.from({ length: 41 }, (_, i) => i);   // 40 jumps
  assert.equal(everyFallback(long, p, 5), null);
  assert.deepEqual(everyFallback(long, p, 6), { reason: 'too_many', note: '40 jumps for 6 characters, 200 waypoints at most' });
  const c = buildContext(input({ target: lt(40), route: every, send: { available: true, busy: false, rows: [], groups: [], lastFail: new Map() } }, long));
  assert.equal(c.route.everyNote, null, 'the header counts one character: the per-entry count is known only at send time');
});
test('the switch off never carries a note', () => {
  assert.equal(buildContext(input({ target: lt(61), route: { ...every, every: false } }, long)).route.everyNote, null);
});

// ---- send block ----
const ROWS = [
  row(1, 'Zed', false), row(2, 'Mia', true), row(3, 'Abe', true, { portrait: 'data:image/png;base64,AA' }), row(4, 'Bob', false), row(5, 'Fol', true),
];
test('characters: followed first, online by name, offline by name', () => {
  const c = buildContext(input({ send: { available: true, busy: false, rows: ROWS, groups: [], lastFail: new Map() }, follow: { ...FOLLOW, source: { kind: 'char', id: 5 }, characterId: 5 } }));
  assert.deepEqual(c.send.characters.map(x => x.name), ['Fol', 'Abe', 'Mia', 'Bob', 'Zed']);
  assert.deepEqual(c.send.characters.map(x => x.online), [true, true, true, false, false]);
  assert.equal(c.send.characters[1].portrait, 'data:image/png;base64,AA');
  assert.equal('portrait' in c.send.characters[0], false);
});
test('groups are the host groups only, members the map does not know are dropped', () => {
  const c = buildContext(input({ send: { available: true, busy: false, rows: ROWS, groups: [{ id: 'g', name: 'Haulers', characterIds: [2, 3, 99] }], lastFail: new Map() } }));
  assert.deepEqual(c.send.groups, [{ id: 'g', name: 'Haulers', characterIds: [2, 3] }]);
});
test('available, busy and lastFail pass through', () => {
  const lastFail = new Map<number, 'reauth'>([[2, 'reauth']]);
  const c = buildContext(input({ send: { available: false, busy: true, rows: ROWS, groups: [], lastFail } }));
  assert.equal(c.send.available, false); assert.equal(c.send.busy, true); assert.equal(c.send.lastFail, lastFail);
});
test('shortcut character: the followed one', () => {
  const c = buildContext(input({ follow: { ...FOLLOW, source: { kind: 'char', id: 2 }, characterId: 2 } }));
  assert.equal(c.send.shortcutId, 2); assert.equal(c.send.shortcutWhy, null);
});
test('shortcut character: nobody followed gives none_followed', () => {
  const c = buildContext(input());
  assert.equal(c.send.shortcutId, null); assert.equal(c.send.shortcutWhy, 'none_followed');
});
test('shortcut character: Active mode with no character in the window gives active_no_char', () => {
  const a = buildContext(input({ follow: { ...FOLLOW, source: { kind: 'active' }, characterId: null } }));
  assert.equal(a.send.shortcutId, null); assert.equal(a.send.shortcutWhy, 'active_no_char');
  const kept = buildContext(input({ follow: { ...FOLLOW, source: { kind: 'active' }, characterId: 2, note: 'active-no-character' } }));
  assert.equal(kept.send.shortcutId, null); assert.equal(kept.send.shortcutWhy, 'active_no_char');
  const ok = buildContext(input({ follow: { ...FOLLOW, source: { kind: 'active' }, characterId: 2 } }));
  assert.equal(ok.send.shortcutId, 2); assert.equal(ok.send.shortcutWhy, null);
});

// ---- header sub-line --------------
const sub = (over: Partial<ContextInput>, uni: Universe = u) => { const c = buildContext(input(over, uni)); return menuSubline(c, uni); };
test('sub-line: route found, destination only', () => assert.equal(sub({}), `From S0 ${SEP} 2 jumps ${SEP} destination only`));
test('sub-line: route found, every jump', () => assert.equal(sub({ route: { from: 0, mode: 'fastest', avoid: [], useJb: false, every: true } }), `From S0 ${SEP} 2 jumps ${SEP} every jump (2 waypoints)`));
test('sub-line: every jump cannot apply', () => assert.equal(sub({ target: lt(61), route: every }, long), `From S0 ${SEP} 61 jumps ${SEP} destination only (every jump: 50 at most)`));
test('sub-line: no start', () => assert.equal(sub({ route: { from: null, mode: 'fastest', avoid: [], useJb: false, every: false } }), 'No start: EVE routes each character from where it is'));
test('sub-line: X is the start', () => assert.equal(sub({ route: { from: 3, mode: 'fastest', avoid: [], useJb: false, every: true } }), `S3 is the start ${SEP} destination only`));
test('sub-line: avoid list blocks', () => assert.equal(sub({ route: { from: 0, mode: 'fastest', avoid: [u.ids[1], u.ids[2]], useJb: false, every: false } }), `From S0 ${SEP} no route without your avoided systems or Zarzakh`));
test('an avoided start still has its route: From is never avoided', () => {
  const c = buildContext(input({ route: { from: 0, mode: 'fastest', avoid: [u.ids[0]], useJb: false, every: false } }));
  assert.deepEqual(c.route.path, [0, 1, 3]); assert.equal(c.route.why, null);
});
test('sub-line: why none renders no sub-line (open point 10)', () => {
  const split = universe(6, [...SQUARE, [4, 5]]);
  assert.equal(sub({ target: { kind: 'system', idx: 5, id: split.ids[5], regionId: 1, markers: 0 } }, split), null);
});
test('sub-line: other targets have none', () => assert.equal(sub({ target: { kind: 'region', regionId: 1 } }), null));
test('sub-line: singular when n is 1', () => {
  assert.equal(sub({ target: { kind: 'system', idx: 1, id: u.ids[1], regionId: 1, markers: 0 }, route: { from: 0, mode: 'fastest', avoid: [], useJb: false, every: true } }), `From S0 ${SEP} 1 jump ${SEP} every jump (1 waypoint)`);
});

test('the menu route follows the Zarzakh switch, and a route it changes is marked as forced and shown jump by jump', () => {
  const t = zz();
  const off = buildContext(input({}, t));
  assert.deepEqual(off.route.path, [0, 4, 5, 6, 3]); assert.equal(off.route.forced, true); assert.equal(off.route.every, true);
  const on = buildContext(input({ route: { from: 0, mode: 'fastest', avoid: [], useJb: false, every: false, throughZarzakh: true } }, t));
  assert.deepEqual(on.route.path, [0, 1, 2, 3]); assert.equal(on.route.forced, false); assert.equal(on.route.every, false);
});

test('sub-line: a target only the Zarzakh rule blocks says why, not "destination only"', () => {
  const t = zz();
  const over = { route: { from: 0, mode: 'fastest' as const, avoid: [t.ids[4]], useJb: false, every: false, throughZarzakh: false } };
  assert.equal(sub(over, t)!.includes('destination only'), false);
  const line = decodePack(tinyPack({ systems: [{ id: 1, name: 'S0', security: 0.5 }, { id: ZARZAKH_ID, name: 'S1', security: 0.5 }, { id: 3, name: 'S2', security: 0.5 }], gates: [[0, 1], [1, 2]] }), 'x')!;
  const z = { target: { kind: 'system' as const, idx: 2, id: 3, regionId: 1, markers: 0 } };
  assert.equal(sub(z, line), `From S0 ${SEP} no route without your avoided systems or Zarzakh`);
  assert.equal(buildContext(input(z, line)).route.why, 'avoided');
});
