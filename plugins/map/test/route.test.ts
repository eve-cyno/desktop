import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePack } from '../src/data/pack.js';
import { band, indexOf, type Universe } from '../src/data/universe.js';
import { within } from '../src/logic/graph.js';
import { distancesFrom, findDrawnRoute, findRoute, ZARZAKH_ID } from '../src/logic/route.js';
import { propose } from '../src/logic/proposal.js';
import type { ConnectionGraph } from '../src/logic/connections.js';
import { LIMITS } from '../src/logic/limits.js';
import { tinyPack } from './fixtures.js';
import { bundled } from './bundled.js';
import { zz } from './zarzakh.js';

const u = bundled();
const none: ReadonlySet<number> = new Set();
const J = u ? indexOf(u, 30000142) : -1;
const A = u ? indexOf(u, 30002187) : -1;   // Amarr

const tiny = (secs: number[], gates: [number, number][]) =>
  decodePack(tinyPack({ systems: secs.map((s, i) => ({ id: i + 1, name: 'S' + i, security: s })), gates }), 'x');

test('fastest Jita to Amarr is 11 jumps', () => assert.equal(findRoute(u!, J, A, 'fastest', none)!.length - 1, 11));
test('safest Jita to Amarr is 34 jumps through high-sec only', () => {
  const p = findRoute(u!, J, A, 'safest', none)!;
  assert.equal(p.length - 1, 34); assert.ok(p.every(i => band(u!.security[i]) === 'high'));
});
test('fastest takes the lower index on a tie', () => {
  const t = tiny([0.5, 0.5, 0.5, 0.5], [[0, 1], [0, 2], [1, 3], [2, 3]]);
  assert.deepEqual(findRoute(t, 0, 3, 'fastest', none), [0, 1, 3]);
});
test('safest takes the longer high-sec path over a short low-sec one', () => {
  const t = tiny([0.5, 0.2, 0.5, 0.5, 0.5], [[0, 1], [1, 4], [0, 2], [2, 3], [3, 4]]);
  assert.deepEqual(findRoute(t, 0, 4, 'safest', none), [0, 2, 3, 4]);
  assert.deepEqual(findRoute(t, 0, 4, 'fastest', none), [0, 1, 4]);
});
test('avoid never enters an avoided system; from and to are never avoided', () => {
  const t = tiny([0.5, 0.5, 0.5, 0.5], [[0, 1], [0, 2], [1, 3], [2, 3]]);
  assert.deepEqual(findRoute(t, 0, 3, 'fastest', new Set([1])), [0, 2, 3]);
  assert.deepEqual(findRoute(t, 0, 3, 'fastest', new Set([0, 3])), [0, 1, 3]);
});
test('no path between gate components is null', () => assert.equal(findRoute(u!, J, indexOf(u!, 30000021), 'fastest', none), null));
test('an avoid list that cuts the graph gives null', () => {
  const t = tiny([0.5, 0.5, 0.5], [[0, 1], [1, 2]]);
  assert.equal(findRoute(t, 0, 2, 'fastest', new Set([1])), null);
});
test('from equal to to is a zero-jump route', () => {
  const t = tiny([0.5, 0.5], [[0, 1]]);
  assert.deepEqual(findRoute(t, 1, 1, 'safest', new Set([1])), [1]);
});
test('within 0 is the start and within reaches by jumps', () => {
  const t = tiny([0.5, 0.5, 0.5, 0.5], [[0, 1], [1, 2], [2, 3]]);
  assert.deepEqual([...within(t, 0, 0)], [[0, 0]]);
  assert.deepEqual([...within(t, 1, 1)].sort((a, b) => a[0] - b[0]), [[0, 1], [1, 0], [2, 1]]);
});
test('within 1 of Jita is Jita and its 7 neighbours', () => assert.equal(within(u!, J, 1).size, 8));
test('within 10 of Jita stays under LIMITS.withinResult', () => { const n = within(u!, J, 10).size; assert.ok(n <= 617 && n <= LIMITS.withinResult); });
test('100 random routes each take under 50 ms', () => {
  let s = 12345; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const drawn: number[] = []; for (let i = 0; i < u!.count; i++) if (u!.drawn[i]) drawn.push(i);
  let worst = 0;
  for (let k = 0; k < 100; k++) {
    const a = drawn[Math.floor(rnd() * drawn.length)], b = drawn[Math.floor(rnd() * drawn.length)];
    const t0 = performance.now(); findRoute(u!, a, b, k % 2 ? 'safest' : 'fastest', none); worst = Math.max(worst, performance.now() - t0);
  }
  assert.ok(worst < 50, 'worst ms ' + Math.round(worst));
});

test('findDrawnRoute: Pochven ends, avoided ends and an undrawn path are no route; a normal route is unchanged', () => {
  const K = indexOf(u!, 30000021);   // Kuharah, Pochven: in the pack, not drawn
  assert.equal(u!.drawn[K], 0);
  assert.equal(findDrawnRoute(u!, K, J, 'fastest', none), null);
  assert.equal(findDrawnRoute(u!, J, K, 'fastest', none), null);
  assert.equal(findDrawnRoute(u!, K, K, 'fastest', none), null);
  assert.equal(findDrawnRoute(u!, J, A, 'fastest', new Set([J])), null);
  assert.deepEqual(findDrawnRoute(u!, J, A, 'fastest', none), findRoute(u!, J, A, 'fastest', none));
});

// ---- jump bridges: a bridge hop costs one gate jump -----------------------------------------------------------------------------------------------------
import { adjacency } from '../src/logic/jumpbridges.js';
import { findRouteDetailed } from '../src/logic/route.js';

// 0-1-2-3-4-5-6 is a gate chain of seven; a bridge 1 <-> 5 shortens 0..6 from 6 jumps to 4.
const chain = (secs: number[] = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], extra: { x2?: (number | null)[] } = {}) =>
  decodePack(tinyPack({ systems: secs.map((s, i) => ({ id: i + 1, name: 'S' + i, security: s, ...(extra.x2 && extra.x2[i] === null ? { x2: null, y2: null } : {}) })), gates: secs.slice(1).map((_, i) => [i, i + 1] as [number, number]) }), 'x');
const gates7 = chain();
const jb = (...e: [number, number][]) => adjacency(e);

test('jump bridges: a bridge shortens the route, and the bridge hop is marked', () => {
  const r = findRouteDetailed(gates7, 0, 6, 'fastest', none, jb([1, 5]))!;
  assert.deepEqual(r.path, [0, 1, 5, 6]); assert.deepEqual(r.bridgeHops, [false, true, false]);
  assert.deepEqual(findRoute(gates7, 0, 6, 'fastest', none, jb([1, 5])), [0, 1, 5, 6], 'findRoute takes the same option');
});
test('jump bridges: no map, an empty map and the switch off all give the gate route', () => {
  const gate = [0, 1, 2, 3, 4, 5, 6];
  assert.deepEqual(findRoute(gates7, 0, 6, 'fastest', none), gate);
  assert.deepEqual(findRoute(gates7, 0, 6, 'fastest', none, undefined), gate);
  assert.deepEqual(findRoute(gates7, 0, 6, 'fastest', none, new Map()), gate);
  const r = findRouteDetailed(gates7, 0, 6, 'fastest', none)!;
  assert.deepEqual(r.path, gate); assert.deepEqual(r.bridgeHops, [false, false, false, false, false, false]);
});
test('jump bridges work both ways', () => {
  const m = jb([1, 5]);
  assert.deepEqual(findRoute(gates7, 6, 0, 'fastest', none, m), [6, 5, 1, 0]);
  assert.deepEqual(findRouteDetailed(gates7, 6, 0, 'fastest', none, m)!.bridgeHops, [false, true, false]);
  assert.deepEqual(findRoute(gates7, 0, 6, 'fastest', none, jb([5, 1])), [0, 1, 5, 6], 'the edge written the other way round');
});
test('jump bridges: a bridge end on the avoid list is never entered', () => {
  assert.deepEqual(findRoute(gates7, 0, 6, 'fastest', new Set([5]), jb([1, 5])), null, 'the only way past 5 is through it');
  const ring = decodePack(tinyPack({ systems: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: 'R' + i, security: 0.5 })), gates: [[0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 7]] }), 'x');
  assert.deepEqual(findRoute(ring, 0, 7, 'fastest', new Set(), jb([0, 3])), [0, 3, 7], 'a bridge 0 <-> 3 is the short way');
  assert.deepEqual(findRoute(ring, 0, 7, 'fastest', new Set([3]), jb([0, 3])), [0, 4, 5, 6, 7], 'with 3 avoided the bridge is useless');
  assert.deepEqual(findRoute(ring, 0, 3, 'fastest', new Set([3]), jb([0, 3])), [0, 3], 'the destination is never avoided');
});
test('jump bridges: safest counts the system a bridge enters', () => {
  // 0 -(bridge)- 3 where 3 is low-sec; the gate way 0-1-2-4... all high. Safest takes the longer high-sec gates, fastest takes the bridge.
  const t = decodePack(tinyPack({ systems: [0.5, 0.5, 0.5, 0.2, 0.5].map((s, i) => ({ id: i + 1, name: 'T' + i, security: s })), gates: [[0, 1], [1, 2], [2, 4], [3, 4]] }), 'x');
  const m = jb([0, 3]);
  assert.deepEqual(findRoute(t, 0, 4, 'fastest', none, m), [0, 3, 4]);
  assert.deepEqual(findRoute(t, 0, 4, 'safest', none, m), [0, 1, 2, 4]);
  // a bridge into high-sec is as good as a gate for safest
  const h = decodePack(tinyPack({ systems: [0.5, 0.5, 0.5, 0.5, 0.5].map((s, i) => ({ id: i + 1, name: 'H' + i, security: s })), gates: [[0, 1], [1, 2], [2, 3], [3, 4]] }), 'x');
  assert.deepEqual(findRoute(h, 0, 4, 'safest', none, jb([0, 3])), [0, 3, 4]);
});
test('jump bridges: a bridge to a system the map does not draw is never used by the panel route', () => {
  const g2 = chain(undefined, { x2: [0, 1, 2, 3, 4, 5, 6] });
  assert.deepEqual(findDrawnRoute(g2, 0, 6, 'fastest', none, jb([1, 5])), [0, 1, 5, 6]);
  // 3 is not drawn and has no gate; bridges 0 <-> 3 <-> 5 would be the shortest way from 0 to 5 (2 jumps), the drawn gates take 4
  const ring = decodePack(tinyPack({ systems: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, name: 'Q' + i, ...(i === 3 ? { x2: null, y2: null } : {}) })), gates: [[0, 1], [1, 2], [2, 4], [4, 5]] }), 'x');
  assert.equal(ring.drawn[3], 0);
  assert.deepEqual(findRoute(ring, 0, 5, 'fastest', none, jb([0, 3], [3, 5])), [0, 3, 5], 'the bare router does not know what is drawn');
  assert.deepEqual(findDrawnRoute(ring, 0, 5, 'fastest', none, jb([0, 3], [3, 5])), [0, 1, 2, 4, 5], 'the panel route never enters it');
  assert.equal(findDrawnRoute(ring, 0, 3, 'fastest', none, jb([0, 3])), null, 'and an undrawn end is no route');
});
test('jump bridges: the panel route refuses ends on the avoid list as before', () => {
  assert.equal(findDrawnRoute(gates7, 0, 6, 'fastest', new Set([6]), jb([1, 5])), null);
});
test('jump bridges: a bridge between gate neighbours is a gate hop (gates win a tie)', () => {
  const r = findRouteDetailed(gates7, 0, 2, 'fastest', none, jb([0, 1], [1, 2]))!;
  assert.deepEqual(r.bridgeHops, [false, false]);
});
test('jump bridges: the real C-N4OD to Jita route drops from 30 jumps to 2 with a bridge to Perimeter', () => {
  const c = indexOf(u!, 30000142) >= 0 ? u!.byName.get('c-n4od')! : -1, per = u!.byName.get('perimeter')!;
  assert.equal(findRoute(u!, c, J, 'fastest', none)!.length - 1, 30);
  const r = findRouteDetailed(u!, c, J, 'fastest', none, jb([c, per]))!;
  assert.equal(r.path.length - 1, 2); assert.deepEqual(r.bridgeHops, [true, false]);
});

test('jump bridges: an equal-length gate route beats a bridge route, wherever the two part', () => {
  // gates 0-1, 0-2, 2-3 and a bridge 1 <-> 3: [0,1,3] (bridge) and [0,2,3] (gates) are both two jumps
  const t = decodePack(tinyPack({ systems: [0, 1, 2, 3].map(i => ({ id: i + 1, name: 'E' + i })), gates: [[0, 1], [0, 2], [2, 3]] }), 'x');
  const r = findRouteDetailed(t, 0, 3, 'fastest', none, jb([1, 3]))!;
  assert.deepEqual(r.path, [0, 2, 3]); assert.deepEqual(r.bridgeHops, [false, false]);
  // a bridge that is really shorter is still taken, and the cost of the epsilon never adds up to a jump
  assert.deepEqual(findRoute(gates7, 0, 6, 'fastest', none, jb([1, 5])), [0, 1, 5, 6]);
  assert.deepEqual(findRoute(gates7, 0, 6, 'fastest', none, jb([0, 3], [3, 6])), [0, 3, 6]);
});

// Zarzakh (system id 30100000): entering it by gate locks the pilot for six hours, so a search does not leave it again unless it started there.
// Index 2 is Zarzakh. 0-1-2-3 is the short way through it, 0-4-5-6-3 the long way round.
const short = [0, 1, 2, 3], long = [0, 4, 5, 6, 3];

test('a route that would transit Zarzakh goes round it unless transit is on', () => {
  const t = zz();
  assert.deepEqual(findRoute(t, 0, 3, 'fastest', none), long);
  assert.deepEqual(findRoute(t, 0, 3, 'safest', none), long);
  assert.deepEqual(findRoute(t, 0, 3, 'fastest', none, undefined, true), short);
  assert.deepEqual(findDrawnRoute(t, 0, 3, 'fastest', none), long);
  assert.deepEqual(findDrawnRoute(t, 0, 3, 'fastest', none, undefined, true), short);
});
test('a route may start or end at Zarzakh', () => {
  const t = zz();
  assert.deepEqual(findRoute(t, 0, 2, 'fastest', none), [0, 1, 2]);
  assert.deepEqual(findRoute(t, 2, 3, 'fastest', none), [2, 3]);
  assert.deepEqual(findRoute(t, 2, 4, 'fastest', none), [2, 1, 0, 4]);
});
test('leaving Zarzakh by a jump bridge or a wormhole is blocked too', () => {
  const t = zz();
  const jb = new Map([[2, [6]], [6, [2]]]);   // 0-1-2=6-3 by bridge would be 4 jumps, the same as the long way; 0 to 6 by bridge is 3 against 3
  assert.deepEqual(findRoute(t, 1, 6, 'fastest', none, jb), [1, 0, 4, 5, 6]);
  assert.deepEqual(findRoute(t, 1, 6, 'fastest', none, jb, true), [1, 2, 6]);
  const hole = { to: 6, expiresAt: 1e12, minutesPerJump: 0, bufferMin: 0, penalty: 0, consumer: 'c', hub: 'thera' as const, sig: 'AAA-000' };
  const cx = { theraIdx: t.count, edges: new Map([[2, [hole]]]), count: 1 } as unknown as ConnectionGraph;
  assert.deepEqual(findRouteDetailed(t, 1, 6, 'fastest', none, undefined, cx, 0)!.path, [1, 0, 4, 5, 6]);
  assert.deepEqual(findRouteDetailed(t, 1, 6, 'fastest', none, undefined, cx, 0, true)!.path, [1, 2, 6]);
  assert.deepEqual(findRouteDetailed(t, 2, 6, 'fastest', none, undefined, cx, 0)!.path, [2, 6], 'starting there, the hole is usable');
});
test('gate distances follow the Zarzakh rule and never enter an avoided system', () => {
  const t = zz();
  assert.deepEqual([...distancesFrom(t, 0, 'fastest')], [0, 1, 2, 4, 1, 2, 3]);
  assert.deepEqual([...distancesFrom(t, 0, 'fastest', none, true)], [0, 1, 2, 3, 1, 2, 3]);
  assert.deepEqual([...distancesFrom(t, 2, 'fastest')], [2, 1, 0, 1, 3, 3, 2]);
  assert.deepEqual([...distancesFrom(t, 0, 'fastest', new Set([4]), true)], [0, 1, 2, 3, -1, 5, 4]);
  assert.deepEqual([...distancesFrom(t, 0, 'fastest', new Set([0]))], [-1, -1, -1, -1, -1, -1, -1]);
});
test('the proposal search takes the Zarzakh switch', () => {
  const t = zz(), a = { from: 0, to: 3, mode: 'fastest' as const, avoid: none, hidden: new Set<string>() };
  assert.deepEqual(propose(t, null, a).gate!.path, long);
  assert.deepEqual(propose(t, null, { ...a, through: true }).gate!.path, short);
});
