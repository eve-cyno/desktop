// Route search with wormhole connections (contract 1.3.0), on the bundled pack with a fixed clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { band, indexOf, neighbours } from '../src/data/universe.js';
import { ConnectionStore, type Connection, type Policy, type ShipSize } from '../src/logic/connections.js';
import { findDrawnRouteDetailed, findRoute, findRouteDetailed, THERA_ID, THERA_SECURITY } from '../src/logic/route.js';
import type { RouteMode } from '../src/contract/types.js';
import { bundled } from './bundled.js';

const u = bundled();
const NOW = 1_790_000_000_000;
const MIN = 60_000;
const none: ReadonlySet<number> = new Set();
const idx = (id: number) => { const i = indexOf(u, id); assert.ok(i >= 0, `${id} is in the pack`); return i; };
const JITA = 30000142, AMARR = 30002187, ANSILA = 30000132, BHIZHEBA = 30002282, DQ = 30004759;   // DQ: 1DQ1-A, null-sec Delve
const J = idx(JITA), A = idx(AMARR), TH = u.count;

const conn = (id: string, system: number, over: Partial<Connection> = {}): Connection =>
  ({ id, hub: 'thera', system, maxShip: 'xlarge', eol: false, expiresAt: NOW + 16 * 60 * MIN, ...over });
/** A store at NOW with one set per consumer; returns the graph a search may use. */
const graph = (sets: Record<string, { conns: Connection[]; policy?: Policy }>, opts: { maxShip?: ShipSize; allowEol?: boolean } = {}) => {
  const s = new ConnectionStore(u, () => NOW);
  for (const [who, v] of Object.entries(sets)) s.set(who, { asOf: NOW, credit: 'Test', connections: v.conns, ...(v.policy ? { policy: v.policy } : {}) });
  return s.usable({ hidden: new Set(), ...opts });
};
const thera = (conns: Connection[], policy?: Policy) => graph({ 'dev.evecyno.thera': { conns, ...(policy ? { policy } : {}) } });
const route = (from: number, to: number, mode: RouteMode, cx: ReturnType<typeof graph>, avoid: ReadonlySet<number> = none) =>
  findRouteDetailed(u, from, to, mode, avoid, undefined, cx, NOW);
const ids = (path: number[]) => path.map(i => i === TH ? THERA_ID : u.ids[i]);
const gate = (from: number, to: number, mode: RouteMode) => findRoute(u, from, to, mode, none)!;

test('fastest Jita to Amarr with Thera exits in both is Jita, Thera, Amarr', () => {
  const r = route(J, A, 'fastest', thera([conn('j', JITA), conn('a', AMARR)]))!;
  assert.deepEqual(ids(r.path), [JITA, THERA_ID, AMARR]);
  assert.deepEqual(r.wormholeHops, [true, true]);
  assert.deepEqual(r.bridgeHops, [false, false]);
  assert.equal(r.plain, 2);
  assert.equal(THERA_ID, 31000005); assert.equal(band(THERA_SECURITY), 'null');
});

test('without cx the arrays and the answer are exactly the 1.2 ones', () => {
  let s = 4242; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const drawn: number[] = []; for (let i = 0; i < u.count; i++) if (u.drawn[i]) drawn.push(i);
  const empty = thera([]);
  assert.equal(empty.count, 0);
  let found = 0;
  for (let k = 0; k < 20; k++) {
    const a = drawn[Math.floor(rnd() * drawn.length)], b = drawn[Math.floor(rnd() * drawn.length)];
    for (const mode of ['fastest', 'safest'] as const) {
      const plainPath = findRoute(u, a, b, mode, none);
      const d = findRouteDetailed(u, a, b, mode, none);
      if (!plainPath) { assert.equal(d, null); assert.equal(route(a, b, mode, empty), null); continue; }
      found++;
      assert.deepEqual(d, { path: plainPath, bridgeHops: plainPath.slice(1).map(() => false) });   // no wormhole fields without cx
      const c = route(a, b, mode, empty)!;
      assert.deepEqual(c.path, plainPath);
      assert.deepEqual(c.bridgeHops, d!.bridgeHops);
      assert.deepEqual(c.wormholeHops, d!.bridgeHops);
      assert.equal(c.plain, plainPath.length - 1);
    }
  }
  assert.ok(found >= 20, `${found} of 40 pairs had a route`);
});

test('Thera is never a start or an end', () => {
  const cx = thera([conn('j', JITA), conn('a', AMARR)]);
  for (const mode of ['fastest', 'safest'] as const) {
    assert.equal(route(TH, A, mode, cx), null);
    assert.equal(route(J, TH, mode, cx), null);
    assert.equal(route(TH, TH, mode, cx), null);
  }
  assert.throws(() => findRouteDetailed(u, J, A, 'fastest', none, undefined, cx));   // a graph without a clock is a caller bug
});

test('avoiding 31000005 uses no Thera edge', () => {
  const r = route(J, A, 'fastest', thera([conn('j', JITA), conn('a', AMARR)]), new Set([TH]))!;
  assert.deepEqual(r.path, gate(J, A, 'fastest'));
  assert.ok(r.wormholeHops!.every(h => !h));
});

test('a connection smaller than the ship is not used', () => {
  const sets = { 'dev.evecyno.thera': { conns: [conn('j', JITA, { maxShip: 'medium' }), conn('a', AMARR)] } };
  assert.deepEqual(route(J, A, 'fastest', graph(sets, { maxShip: 'large' }))!.path, gate(J, A, 'fastest'));
  assert.deepEqual(ids(route(J, A, 'fastest', graph(sets, { maxShip: 'medium' }))!.path), [JITA, THERA_ID, AMARR]);
});

test('an end-of-life connection is used only with allowEol', () => {
  const sets = { 'dev.evecyno.thera': { conns: [conn('j', JITA), conn('a', AMARR, { eol: true })] } };
  assert.deepEqual(route(J, A, 'fastest', graph(sets))!.path, gate(J, A, 'fastest'));
  assert.deepEqual(ids(route(J, A, 'fastest', graph(sets, { allowEol: true }))!.path), [JITA, THERA_ID, AMARR]);
});

test('time check: expiresAt one ms short of jumps times minutesPerJump plus buffer is not used, one minute more is', () => {
  // Entry Ansila is 2 plain jumps from Jita: the hole there must outlive 2 x 1.5 min + 30 min.
  assert.equal(gate(J, idx(ANSILA), 'fastest').length - 1, 2);
  const need = 2 * 1.5 * MIN + 30 * MIN;
  const at = (expiresAt: number) => route(J, A, 'fastest', thera([conn('s', ANSILA, { expiresAt }), conn('a', AMARR)], { minutesPerJump: 1.5, bufferMin: 30 }))!;
  assert.deepEqual(at(NOW + need - 1).path, gate(J, A, 'fastest'));
  assert.deepEqual(at(NOW + need).path, gate(J, A, 'fastest'));   // the hole must outlive the trip strictly
  assert.deepEqual(ids(at(NOW + need + MIN).path), [JITA, 30000138, ANSILA, THERA_ID, AMARR]);
});

test('time check uses the plain count of the cheapest path to the entry (known approximation)', () => {
  // Safest reaches Amarr in 34 jumps over high-sec (fastest: 11). A hole at Amarr that outlives 20 minutes would do for the
  // 11-jump path, but the search only checks the cheapest path to the entry, so it needs more than 34 minutes.
  const safeToAmarr = gate(J, A, 'safest').length - 1;
  assert.equal(safeToAmarr, 34); assert.equal(gate(J, A, 'fastest').length - 1, 11);
  const at = (expiresAt: number) => route(J, idx(DQ), 'safest', thera([conn('a', AMARR, { expiresAt }), conn('d', DQ)], { minutesPerJump: 1, bufferMin: 0 }))!;
  assert.ok(!at(NOW + 20 * MIN).path.includes(TH));
  assert.ok(!at(NOW + safeToAmarr * MIN).path.includes(TH));
  const r = at(NOW + (safeToAmarr + 1) * MIN);
  assert.deepEqual(ids(r.path.slice(-3)), [AMARR, THERA_ID, DQ]);
  assert.equal(r.plain, safeToAmarr + 2);
});

test('both Thera exits must pass the time check', () => {
  // Leaving Thera after 1 jump: the Amarr hole must outlive 1 min + 30 min.
  const at = (expiresAt: number) => route(J, A, 'fastest', thera([conn('j', JITA), conn('a', AMARR, { expiresAt })]))!;
  assert.deepEqual(at(NOW + 31 * MIN).path, gate(J, A, 'fastest'));
  assert.deepEqual(ids(at(NOW + 32 * MIN).path), [JITA, THERA_ID, AMARR]);
  const early = route(J, A, 'fastest', thera([conn('j', JITA, { expiresAt: NOW + 30 * MIN }), conn('a', AMARR)]))!;
  assert.deepEqual(early.path, gate(J, A, 'fastest'));   // at Jita (0 jumps) the hole must outlive the 30-minute buffer strictly
});

test('safest charges Thera as null-sec and never prefers it over an all-high-sec route', () => {
  const cx = thera([conn('j', JITA), conn('a', AMARR), conn('d', DQ)]);
  const safe = route(J, A, 'safest', cx)!;
  assert.deepEqual(safe.path, gate(J, A, 'safest'));
  assert.ok(safe.path.every(i => band(u.security[i]) === 'high'));
  assert.deepEqual(ids(route(J, A, 'fastest', cx)!.path), [JITA, THERA_ID, AMARR]);
  // Against a gate route with many null-sec systems, Thera (one null-sec entry) wins in safest too.
  assert.deepEqual(ids(route(J, idx(DQ), 'safest', cx)!.path), [JITA, THERA_ID, DQ]);
});

test('safest charges Turnur as low-sec', () => {
  const cx = thera([conn('j', JITA, { hub: 'turnur' }), conn('a', AMARR, { hub: 'turnur' })]);
  assert.deepEqual(route(J, A, 'fastest', cx)!.path, [J, idx(30002086), A]);
  assert.deepEqual(route(J, A, 'safest', cx)!.path, gate(J, A, 'safest'));
});

test('penalty adds to each wormhole jump in both modes', () => {
  // Fastest: Jita-Thera-Amarr is 2 jumps against 11 by gate: used up to penalty 4 (2 + 2 x 4 = 10), not at 5 (12).
  const viaThera = (penalty: number) => route(J, A, 'fastest', thera([conn('j', JITA), conn('a', AMARR)], { penalty }))!.path.includes(TH);
  assert.equal(viaThera(4), true); assert.equal(viaThera(5), false);
  // Both modes: from null-sec 1DQ1-A, DQ-Thera-Amarr (2 plain) against DQ-Turnur-Bhizheba-Amarr (3 plain); each route enters
  // exactly one system below high-sec (its hub), so in safest too only the jumps and the penalties differ.
  const T = idx(30002086), D = idx(DQ);
  const pick = (mode: RouteMode, pThera: number, pTurnur: number) => route(D, A, mode, graph({
    'a.thera': { conns: [conn('d', DQ), conn('a', AMARR)], policy: { penalty: pThera } },
    'b.turnur': { conns: [conn('td', DQ, { hub: 'turnur' }), conn('tb', BHIZHEBA, { hub: 'turnur' })], policy: { penalty: pTurnur } },
  }))!.path;
  for (const mode of ['fastest', 'safest'] as const) {
    assert.deepEqual(pick(mode, 0, 0), [D, TH, A], mode);        // 2 against 3
    assert.deepEqual(pick(mode, 1, 0), [D, T, idx(BHIZHEBA), A], mode);   // 2 + 2 against 3
    assert.deepEqual(pick(mode, 1, 1), [D, TH, A], mode);        // 4 against 5
  }
});

test('a Turnur connection is a Turnur to exit edge', () => {
  const T = idx(30002086);
  const r = route(T, A, 'fastest', thera([conn('a', AMARR, { hub: 'turnur' })]))!;
  assert.deepEqual(r.path, [T, A]);
  assert.deepEqual(r.wormholeHops, [true]);
  assert.equal(r.wormholeEdges![0]!.hub, 'turnur');
  assert.equal(route(A, T, 'fastest', thera([conn('a', AMARR, { hub: 'turnur' })]))!.path.length, 2);   // both ways
  assert.ok(!route(T, A, 'fastest', thera([conn('a', AMARR, { hub: 'turnur' })]))!.path.includes(TH));
});

test('leg sig is the signature in the system the pilot leaves', () => {
  const cx = thera([conn('j', JITA, { sigHub: 'THJ-111', sigExit: 'JIT-222' }), conn('a', AMARR, { sigHub: 'THA-333', sigExit: 'AMA-444' })]);
  const r = route(J, A, 'fastest', cx)!;
  assert.deepEqual(r.wormholeEdges!.map(e => e?.sig), ['JIT-222', 'THA-333']);
  const back = route(A, J, 'fastest', cx)!;
  assert.deepEqual(back.wormholeEdges!.map(e => e?.sig), ['AMA-444', 'THJ-111']);
  // A gate leg carries no edge and so no sig.
  const mixed = route(J, A, 'fastest', thera([conn('s', ANSILA, { sigExit: 'ANS-555' }), conn('a', AMARR)]))!;
  assert.deepEqual(mixed.wormholeEdges!.map(e => e?.sig ?? null), [null, null, 'ANS-555', null]);
});

test('ties still go to the lower index', () => {
  // Two Thera exits next to Amarr: Jita-Thera-X-Amarr costs 3 through either; the lower index wins whatever the push order.
  const [lo, hi] = [...neighbours(u, A)].sort((a, b) => a - b).slice(0, 2);
  for (const order of [[hi, lo], [lo, hi]]) {
    const r = route(J, A, 'fastest', thera([conn('j', JITA), ...order.map((x, k) => conn('x' + k, u.ids[x], { sigHub: String(x) }))], { penalty: 0 }))!;
    assert.deepEqual(r.path, [J, TH, lo, A]);
  }
});

test('the drawn route accepts connections and exempts Thera from the drawn check', () => {
  const cx = thera([conn('j', JITA), conn('a', AMARR)]);
  assert.equal(u.drawn[TH], undefined, 'Thera has no drawn flag');
  const r = findDrawnRouteDetailed(u, J, A, 'fastest', none, undefined, cx, NOW)!;
  assert.deepEqual(ids(r.path), [JITA, THERA_ID, AMARR]);
  assert.deepEqual(r.wormholeHops, [true, true]);
  assert.deepEqual(findDrawnRouteDetailed(u, J, A, 'fastest', none)?.path, gate(J, A, 'fastest'), 'without cx it is the gate route');
});
