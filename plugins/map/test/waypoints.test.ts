import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexOf } from '../src/data/universe.js';
import { findRoute } from '../src/logic/route.js';
import { MAX_WAYPOINTS, legAfterJump, routeLegs, waypointPlan } from '../src/logic/waypoints.js';
import { bundled } from './bundled.js';

const u = bundled();
const J = indexOf(u, 30000142), A = indexOf(u, 30002187);
const path = findRoute(u, J, A, 'fastest', new Set())!;

test('waypointPlan: destination sends the last system only', () => {
  assert.deepEqual(waypointPlan(u, path, 'destination'), { ok: true, ids: [30002187] });
});

test('waypointPlan: every sends each system after the start, in order', () => {
  const r = waypointPlan(u, path, 'every');
  assert.ok(r.ok);
  assert.equal(r.ids.length, path.length - 1);
  assert.deepEqual(r.ids, path.slice(1).map(i => u.ids[i]));
  assert.equal(r.ids[r.ids.length - 1], 30002187);
});

test('waypointPlan: a path of one system or none is no route', () => {
  assert.deepEqual(waypointPlan(u, [J], 'destination'), { ok: false, reason: 'no_route' });
  assert.deepEqual(waypointPlan(u, [J], 'every'), { ok: false, reason: 'no_route' });
  assert.deepEqual(waypointPlan(u, [], 'destination'), { ok: false, reason: 'no_route' });
});

test('waypointPlan: every refuses more than MAX_WAYPOINTS systems, never cuts; destination does not care', () => {
  assert.equal(MAX_WAYPOINTS, 50);
  const edge = Array.from({ length: MAX_WAYPOINTS + 1 }, (_, i) => i);   // 50 hops: allowed
  const over = Array.from({ length: MAX_WAYPOINTS + 2 }, (_, i) => i);   // 51 hops: refused
  const ok = waypointPlan(u, edge, 'every');
  assert.ok(ok.ok && ok.ids.length === 50);
  assert.deepEqual(waypointPlan(u, over, 'every'), { ok: false, reason: 'too_long' });
  assert.deepEqual(waypointPlan(u, over, 'destination'), { ok: true, ids: [u.ids[51]] });
});

// ---- wormhole legs --------------
const T = u.count;   // Thera's index in a route with connections
assert.ok(path.length >= 6);
const entry = path[2], exit = path[path.length - 3];
const wpath = [path[0], path[1], entry, T, exit, path[path.length - 2], path[path.length - 1]];
const whops = [false, false, true, true, false, false];

test('waypoints stop at the wormhole entry', () => {
  assert.deepEqual(waypointPlan(u, wpath, 'every', { wormholeHops: whops }), { ok: true, ids: [u.ids[path[1]], u.ids[entry]] });
  assert.deepEqual(waypointPlan(u, wpath, 'destination', { wormholeHops: whops }), { ok: true, ids: [u.ids[entry]] });
});

test('the next leg starts at the exit and stops at the next entry or the destination', () => {
  const last = path[path.length - 1];
  assert.deepEqual(waypointPlan(u, wpath, 'every', { wormholeHops: whops, leg: 2 }), { ok: true, ids: [u.ids[path[path.length - 2]], u.ids[last]] });
  assert.deepEqual(waypointPlan(u, wpath, 'destination', { wormholeHops: whops, leg: 2 }), { ok: true, ids: [u.ids[last]] });
  // two entries: the leg between ends at the second entry
  const [a, b, c, d, e, f, g] = path.slice(0, 7);
  assert.deepEqual(waypointPlan(u, [a, b, T, c, d, e, T, f, g], 'every', { wormholeHops: [false, true, true, false, false, true, true, false], leg: 2 }), { ok: true, ids: [u.ids[d], u.ids[e]] });
  assert.deepEqual(routeLegs(wpath, whops), [[path[0], path[1], entry], [T], [exit, path[path.length - 2], path[path.length - 1]]]);
});

test('31000005 is never sent as a waypoint', () => {
  assert.equal(u.byId.get(31000005), undefined);
  for (let leg = 0; leg < 4; leg++) for (const hops of ['every', 'destination'] as const) {
    const r = waypointPlan(u, wpath, hops, { wormholeHops: whops, leg });
    if (r.ok) assert.ok(r.ids.every(id => id !== undefined && id !== 31000005));
  }
  assert.deepEqual(waypointPlan(u, wpath, 'every', { wormholeHops: whops, leg: 1 }), { ok: false, reason: 'no_route' });
  // even a path that carries Thera without saying where the wormhole hops are
  assert.deepEqual(waypointPlan(u, wpath, 'every'), { ok: false, reason: 'no_route' });
});

test('legAfterJump: the leg that holds the pilot, so the exit leg of a Thera route is leg 2', () => {
  const p = path;
  assert.equal(legAfterJump(wpath, whops, p[0]), 0);
  assert.equal(legAfterJump(wpath, whops, entry), 0, 'at the entry the pilot has not jumped yet');
  assert.equal(legAfterJump(wpath, whops, exit), 2);
  assert.equal(legAfterJump(wpath, whops, p[p.length - 2]), 2);
  assert.equal(legAfterJump(wpath, whops, J + 5000, 1), 1, 'off the route keeps the current leg');
  assert.equal(legAfterJump(path, undefined, path[3]), 0, 'no wormhole hop, one leg');
});
