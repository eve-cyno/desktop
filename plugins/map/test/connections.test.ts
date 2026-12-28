import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePack } from '../src/data/pack.js';
import { indexOf } from '../src/data/universe.js';
import { ConnectionStore, THERA_ID, type Connection, type Policy } from '../src/logic/connections.js';
import { tinyPack } from './fixtures.js';

const NOW = 1_790_000_000_000;
const MIN = 60_000;
const JITA = 30000142, PERI = 30000144, NIJI = 30000145, AMARR = 30002187, POCHVEN = 30000021, TURNUR = 30002086;
// Chain Jita-Perimeter-Niji-Amarr-Turnur (drawn); Pochven One and the fillers have no gate (in the pack, not drawn).
const filler = Array.from({ length: 12 }, (_, i) => ({ id: 40000000 + i, name: `F${i}` }));
const u = decodePack(tinyPack({
  systems: [{ id: JITA, name: 'Jita' }, { id: PERI, name: 'Perimeter' }, { id: NIJI, name: 'Niji' }, { id: AMARR, name: 'Amarr' }, { id: TURNUR, name: 'Turnur' },
    { id: POCHVEN, name: 'Pochven One' }, ...filler],
  gates: [[0, 1], [1, 2], [2, 3], [3, 4]],
}), 'x');
const A = 'a.b.one', B = 'a.b.two';
const conn = (id: string, over: Partial<Connection> = {}): Connection => ({ id, hub: 'thera', system: JITA, maxShip: 'xlarge', eol: false, expiresAt: NOW + 3_600_000, ...over });
const fresh = () => {
  let now = NOW; const s = new ConnectionStore(u, () => now);
  return { s, tick: (ms: number) => { now += ms; } };
};
const push = (s: ConnectionStore, who: string, connections: Connection[], over: { asOf?: number; policy?: Policy } = {}) =>
  s.set(who, { asOf: over.asOf ?? NOW, credit: 'Test', ...(over.policy ? { policy: over.policy } : {}), connections });
const none = new Set<string>();
const ids = (s: ConnectionStore, opts: Parameters<ConnectionStore['usable']>[0] = { hidden: none }) =>
  [...s.usable(opts).edges.values()].flat().filter(e => e.to === u.count).map(e => e.id).sort();

test('a set replaces the consumer\'s previous set and leaves other consumers alone', () => {
  const { s } = fresh();
  push(s, A, [conn('a1'), conn('a2')]); push(s, B, [conn('b1')]);
  push(s, A, [conn('a3')]);
  assert.deepEqual(ids(s), ['a3', 'b1']);
  assert.deepEqual(s.sources().map(x => [x.consumer, x.count]), [[A, 1], [B, 1]]);
  assert.equal(s.clear(A), 1); assert.equal(s.clear(A), 0);
  assert.deepEqual(ids(s), ['b1']);
});
test('201 connections from one consumer store 200 and skip one with limit', () => {
  const { s } = fresh();
  const r = push(s, A, Array.from({ length: 201 }, (_, i) => conn(`c${i}`)));
  assert.equal(r.stored, 200); assert.deepEqual(r.skipped, [{ id: 'c200', code: 'limit' }]);
});
test('the total over all consumers stops at 400', () => {
  const { s } = fresh();
  const mk = (p: string, n: number) => Array.from({ length: n }, (_, i) => conn(`${p}${i}`));
  assert.equal(push(s, 'p.one', mk('a', 200)).stored, 200);
  assert.equal(push(s, 'p.two', mk('b', 200)).stored, 200);
  const r = push(s, 'p.three', mk('c', 5));
  assert.equal(r.stored, 0); assert.ok(r.skipped.every(x => x.code === 'limit')); assert.equal(r.skipped.length, 5);
  // a consumer replacing its own set is measured against the others only
  assert.equal(push(s, 'p.one', mk('d', 200)).stored, 200);
});
test('a set with asOf 30 minutes old is used and 30 minutes and 1 ms old is not', () => {
  const { s } = fresh();
  assert.equal(push(s, A, [conn('x')], { asOf: NOW - 30 * MIN }).stale, false);
  assert.deepEqual(ids(s), ['x']);
  assert.equal(push(s, A, [conn('x')], { asOf: NOW - 30 * MIN - 1 }).stale, true);
  assert.deepEqual(ids(s), []);
});
test('a set pushed already stale is stored, answered stale, and not used', () => {
  const { s, tick } = fresh();
  const r = push(s, A, [conn('x'), conn('y')], { asOf: NOW - 31 * MIN });
  assert.equal(r.stale, true); assert.equal(r.stored, 2);
  assert.deepEqual(ids(s), []);
  assert.deepEqual(s.sources().map(x => [x.count, x.stale]), [[2, true]]);
  // a fresh set stays usable until the clock passes 30 minutes, then goes stale but stays stored
  push(s, A, [conn('x')]); assert.deepEqual(ids(s), ['x']);
  tick(30 * MIN + 1); assert.deepEqual(ids(s), []); assert.equal(s.sources()[0].count, 1);
});
test('a connection is dropped from use at its expiresAt', () => {
  const { s, tick } = fresh();
  push(s, A, [conn('x', { expiresAt: NOW + 10 * MIN }), conn('y', { expiresAt: NOW + 20 * MIN })]);
  tick(10 * MIN - 1); assert.deepEqual(ids(s), ['x', 'y']);
  tick(1); assert.deepEqual(ids(s), ['y']);
  tick(10 * MIN); assert.deepEqual(ids(s), []);
});
test('a connection already expired at the push is skipped with expired', () => {
  const { s } = fresh();
  assert.deepEqual(push(s, A, [conn('x', { expiresAt: NOW })]).skipped, [{ id: 'x', code: 'expired' }]);
});
test('an exit that is not in the pack is skipped with unknown_system', () => {
  const { s } = fresh();
  const r = push(s, A, [conn('x', { system: 30999999 }), conn('y')]);
  assert.deepEqual(r.skipped, [{ id: 'x', code: 'unknown_system' }]); assert.equal(r.stored, 1);
});
test('an exit in J-space is skipped with wspace', () => {
  const { s } = fresh();
  const r = push(s, A, [conn('x', { system: 31000123 }), conn('t', { system: THERA_ID })]);
  assert.deepEqual(r.skipped, [{ id: 'x', code: 'wspace' }, { id: 't', code: 'wspace' }]); assert.equal(r.stored, 0);
});
test('policy out of range is bad_params, never clamped', () => {
  const { s } = fresh();
  const bad: Policy[] = [{ minSaving: 0 }, { minSaving: 51 }, { minSaving: 2.5 }, { penalty: -1 }, { penalty: 11 }, { penalty: 1.5 },
    { minutesPerJump: 0.4 }, { minutesPerJump: 5.1 }, { minutesPerJump: NaN }, { bufferMin: -1 }, { bufferMin: 241 }, { bufferMin: 1.5 }, { maxShip: 'huge' as never }];
  for (const policy of bad) assert.throws(() => push(s, A, [conn('x')], { policy }), { code: 'bad_params' }, JSON.stringify(policy));
  assert.equal(s.sources().length, 0, 'a refused call stores nothing');
  for (const policy of [{ minSaving: 1 }, { minSaving: 50 }, { penalty: 0 }, { penalty: 10 }, { minutesPerJump: 0.5 }, { minutesPerJump: 5 }, { bufferMin: 0 }, { bufferMin: 240 }, { maxShip: 'capital' as const }])
    assert.doesNotThrow(() => push(s, A, [conn('x')], { policy }), JSON.stringify(policy));
  assert.throws(() => s.set(A, { asOf: NOW, credit: '', connections: [] }), { code: 'bad_params' });
  assert.throws(() => s.set(A, { asOf: NOW, credit: 'x'.repeat(81), connections: [] }), { code: 'bad_params' });
  assert.throws(() => push(s, A, [conn('d'), conn('d')]), { code: 'bad_params' });
});
test('maxShip and allowEol: the call wins over the policy, the policy over large and false', () => {
  const { s } = fresh();
  const set = (policy?: Policy) => push(s, A, [conn('small', { maxShip: 'small' }), conn('large', { maxShip: 'large' }), conn('cap', { maxShip: 'capital' }), conn('eol', { maxShip: 'capital', eol: true })], policy ? { policy } : {});
  set(); assert.deepEqual(ids(s), ['cap', 'large'], 'defaults: large, no EOL');
  set({ maxShip: 'capital', allowEol: true }); assert.deepEqual(ids(s), ['cap', 'eol'], 'the policy');
  assert.deepEqual(ids(s, { hidden: none, maxShip: 'small', allowEol: false }), ['cap', 'large', 'small'], 'the call wins over the policy');
  assert.deepEqual(ids(s, { hidden: none, allowEol: false }), ['cap'], 'a call without maxShip keeps the policy size');
});
test('a hidden source contributes no edge', () => {
  const { s } = fresh();
  push(s, A, [conn('a')]); push(s, B, [conn('b')]);
  assert.deepEqual(ids(s, { hidden: new Set([A]) }), ['b']);
  assert.deepEqual(ids(s, { hidden: new Set([A, B]) }), []);
});
test('usable edges run both ways with the signature of the system the pilot leaves', () => {
  const { s } = fresh();
  push(s, A, [conn('t', { sigHub: 'HUB-001', sigExit: 'EXT-002' }), conn('u', { hub: 'turnur', system: NIJI, sigHub: 'TUR-1' })], { policy: { penalty: 3, minutesPerJump: 2, bufferMin: 10 } });
  const g = s.usable({ hidden: none });
  const jita = indexOf(u, JITA), niji = indexOf(u, NIJI), turnur = indexOf(u, TURNUR);
  assert.equal(g.theraIdx, u.count); assert.equal(g.count, 2);
  assert.deepEqual(g.edges.get(jita)!.map(e => [e.to, e.sig, e.hub]), [[u.count, 'EXT-002', 'thera']]);
  assert.deepEqual(g.edges.get(u.count)!.map(e => [e.to, e.sig]), [[jita, 'HUB-001']]);
  assert.deepEqual(g.edges.get(niji)!.map(e => [e.to, e.sig, e.hub]), [[turnur, undefined, 'turnur']]);
  assert.deepEqual(g.edges.get(turnur)!.map(e => [e.to, e.sig]), [[niji, 'TUR-1']]);
  assert.deepEqual(g.edges.get(jita)![0], { id: 't', consumer: A, hub: 'thera', to: u.count, sig: 'EXT-002', maxShip: 'xlarge', eol: false, expiresAt: NOW + 3_600_000, penalty: 3, minutesPerJump: 2, bufferMin: 10 });
});
test('an exit the map does not draw is stored but gives no edge', () => {
  const { s } = fresh();
  assert.equal(push(s, A, [conn('p', { system: POCHVEN })]).stored, 1);
  assert.deepEqual(ids(s), []);
});
test('policy defaults and a consumer with no set', () => {
  const { s } = fresh();
  assert.deepEqual(s.policy('nobody'), { propose: false, maxShip: undefined, allowEol: undefined, minSaving: 5, penalty: 1, minutesPerJump: 1, bufferMin: 30 });
  push(s, A, [], { policy: { propose: true, penalty: 4 } });
  assert.equal(s.policy(A).propose, true); assert.equal(s.policy(A).penalty, 4); assert.equal(s.policy(A).bufferMin, 30);
});
test('onChange fires on set and on a clear that removed something', () => {
  const { s } = fresh(); let n = 0; s.onChange(() => { n++; });
  push(s, A, [conn('x')]); s.clear(A); s.clear(A);
  assert.equal(n, 2);
});

test('hopUsable: a hop over one usable connection, in both directions, and a hop via Thera from exit to exit', () => {
  const { s } = fresh();
  push(s, A, [conn('x', { system: JITA }), conn('y', { system: AMARR }), conn('t', { system: NIJI, hub: 'turnur' })]);
  const J = u.byId.get(JITA)!, M = u.byId.get(AMARR)!, N = u.byId.get(NIJI)!, T = u.byId.get(TURNUR)!;
  assert.equal(s.hopUsable(J, M), true, 'exit to exit via Thera');
  assert.equal(s.hopUsable(M, J), true);
  assert.equal(s.hopUsable(N, T), true, 'exit to the Turnur hub');
  assert.equal(s.hopUsable(T, N), true);
  assert.equal(s.hopUsable(J, N), false, 'a Thera exit and a Turnur exit share no hub');
  assert.equal(s.hopUsable(J, J), false);
  assert.equal(s.hopUsable(J, M, new Set([A])), false, 'a hidden source gives no hop');
  assert.equal(s.hopUsable(J, u.byId.get(PERI)!), false, 'a gate hop is not a connection hop');
});

test('drawn: the exits with hub, size label and end of life, the Turnur lines and the diamond; a hidden source adds none', () => {
  const { s } = fresh();
  push(s, A, [conn('t', { maxShip: 'capital' }), conn('u', { hub: 'turnur', system: NIJI, maxShip: 'medium', eol: true })]);
  const jita = indexOf(u, JITA), niji = indexOf(u, NIJI), turnur = indexOf(u, TURNUR);
  const d = s.drawn(none);
  assert.deepEqual([...d.exits].sort((a, b) => a.idx - b.idx), [{ idx: jita, hub: 'thera', size: 'Cap', eol: false }, { idx: niji, hub: 'turnur', size: 'M', eol: true }].sort((a, b) => a.idx - b.idx));
  assert.deepEqual(d.lines, [{ a: niji, b: turnur, eol: true }]);
  assert.equal(d.turnur, turnur); assert.deepEqual(d.vias, []);
  const only = fresh(); push(only.s, A, [conn('t')]);
  assert.deepEqual(only.s.drawn(none).lines, []); assert.equal(only.s.drawn(none).turnur, null);
  assert.deepEqual(s.drawn(new Set([A])), { exits: [], lines: [], turnur: null, vias: [] });
});
