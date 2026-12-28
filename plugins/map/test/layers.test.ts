import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePack } from '../src/data/pack.js';
import { indexOf } from '../src/data/universe.js';
import { LayerStore, USER, newEpoch } from '../src/logic/layers.js';
import { LIMITS } from '../src/logic/limits.js';
import type { Marker } from '../src/contract/types.js';
import { tinyPack } from './fixtures.js';

const NOW = 1_790_000_000_000;
const JITA = 30000142, PERI = 30000144, AMARR = 30002187, POCHVEN = 30000021;
// Chain Jita-Perimeter-Niji-Amarr (drawn); Pochven One and the fillers have no gate (in the pack, not drawn).
const filler = Array.from({ length: 12 }, (_, i) => ({ id: 40000000 + i, name: `F${i}` }));
const u = decodePack(tinyPack({
  systems: [{ id: JITA, name: 'Jita' }, { id: PERI, name: 'Perimeter' }, { id: 30000145, name: 'Niji' }, { id: AMARR, name: 'Amarr' }, { id: POCHVEN, name: 'Pochven One' }, ...filler],
  gates: [[0, 1], [1, 2], [2, 3]],
}), 'x');

const mk = (system: number, over: Partial<Marker> = {}): Marker => ({ id: `m${system}-${Object.keys(over).length}`, system, kind: 'report', ...over });
const fresh = () => { let now = NOW; const s = new LayerStore(u, () => now); return { s, tick: (ms: number) => { now += ms; }, at: () => now }; };
const all = (s: LayerStore) => [...s.markers()];

test('setLayer replaces the sub-layer and returns the epoch', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [{ id: 'one', system: JITA, kind: 'report' }] });
  const r = s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [{ id: 'two', system: PERI, kind: 'hostile' }] });
  assert.equal(r.epoch, s.epoch);
  assert.deepEqual(all(s).map(m => m.id), ['two']);
  assert.deepEqual(s.layers(), [{ owner: 'a.b.c', layerId: 'x', label: 'X', markers: 1, routes: 0 }]);
});
test('setLayer keeps good markers and reports unknown and not-drawn systems', () => {
  const { s } = fresh();
  const r = s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA), mk(31000005), mk(POCHVEN)] });
  assert.deepEqual(r.accepted, { markers: 1, routes: 0 }); assert.equal(r.skippedCount, 2);
  assert.deepEqual(r.skipped, [{ index: 1, kind: 'marker', code: 'unknown_system' }, { index: 2, kind: 'marker', code: 'not_drawn' }]);
});
test('duplicate marker ids in one call are bad_params', () => {
  const { s } = fresh();
  assert.throws(() => s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [{ id: 'd', system: JITA, kind: 'report' }, { id: 'd', system: PERI, kind: 'report' }] }), { code: 'bad_params' });
  s.setLayer('a.b.c', { layerId: 'x', label: 'X' });
  assert.throws(() => s.updateMarkers('a.b.c', { layerId: 'x', markers: [{ id: 'd', system: JITA, kind: 'report' }, { id: 'd', system: JITA, kind: 'report' }] }), { code: 'bad_params' });
});
test('expiresAt in seconds is reported as expired', () => {
  const { s } = fresh();
  const r = s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA, { expiresAt: 1_793_000_000 })] });
  assert.deepEqual(r.skipped, [{ index: 0, kind: 'marker', code: 'expired' }]); assert.equal(all(s).length, 0);
});
test('expiresAt beyond 24 h is clamped', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA, { expiresAt: NOW + 10 * 86_400_000 })] });
  assert.equal(all(s)[0].expiresAt, NOW + 86_400_000);
});
test('a marker without expiresAt lives one hour', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA)] });
  assert.equal(all(s)[0].expiresAt, NOW + 3_600_000);
});
test('at in the future becomes the receive time', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA, { id: 'f', at: NOW + 5000 }), mk(PERI, { id: 'p', at: NOW - 5000 }), mk(30000145, { id: 'n' })] });
  const at = Object.fromEntries(all(s).map(m => [m.id, m.at]));
  assert.deepEqual(at, { f: NOW, p: NOW - 5000, n: NOW });
});
test('expire drops markers at their time and nextExpiry names the next one', () => {
  const { s, tick } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA, { id: 'a', expiresAt: NOW + 1000 }), mk(PERI, { id: 'b', expiresAt: NOW + 5000 })] });
  assert.equal(s.nextExpiry(), NOW + 1000);
  assert.equal(s.expire(), 0);
  tick(1000); assert.equal(s.expire(), 1); assert.deepEqual(all(s).map(m => m.id), ['b']); assert.equal(s.nextExpiry(), NOW + 5000);
  tick(4000); assert.equal(s.expire(), 1); assert.equal(s.nextExpiry(), null);
});
test('the 2001st marker of a consumer is skipped with limit', () => {
  const { s } = fresh();
  const ms = Array.from({ length: LIMITS.markersPerConsumer + 1 }, (_, i) => ({ id: `m${i}`, system: JITA, kind: 'report' as const }));
  const a = s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: ms.slice(0, 1000) });
  const b = s.setLayer('a.b.c', { layerId: 'y', label: 'Y', markers: ms.slice(1000, 2001) });
  assert.equal(a.accepted.markers, 1000); assert.equal(b.accepted.markers, 1000);
  assert.deepEqual(b.skipped, [{ index: 1000, kind: 'marker', code: 'limit' }]);
});
test('a ninth sub-layer is bad_params', () => {
  const { s } = fresh();
  for (let i = 0; i < LIMITS.sublayersPerConsumer; i++) s.setLayer('a.b.c', { layerId: `l${i}`, label: 'L' });
  assert.throws(() => s.setLayer('a.b.c', { layerId: 'l8', label: 'L' }), { code: 'bad_params' });
  assert.doesNotThrow(() => s.setLayer('a.b.c', { layerId: 'l0', label: 'L' }));
});
test('updateMarkers upserts by id; an unknown layer reports layerKnown false and changes nothing', () => {
  const { s } = fresh(); let n = 0; s.onChange(() => n++);
  const miss = s.updateMarkers('a.b.c', { layerId: 'x', markers: [mk(JITA)] });
  assert.equal(miss.layerKnown, false); assert.equal(miss.accepted, 0); assert.equal(s.layers().length, 0); assert.equal(n, 0);
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [{ id: 'a', system: JITA, kind: 'report' }] });
  const r = s.updateMarkers('a.b.c', { layerId: 'x', markers: [{ id: 'a', system: PERI, kind: 'hostile' }, { id: 'b', system: JITA, kind: 'info' }, { id: 'c', system: 31000005, kind: 'info' }] });
  assert.equal(r.layerKnown, true); assert.equal(r.accepted, 2); assert.deepEqual(r.skipped, [{ index: 2, kind: 'marker', code: 'unknown_system' }]);
  assert.deepEqual(all(s).map(m => [m.id, m.system]).sort(), [['a', PERI], ['b', JITA]]);
});
test('removeMarkers removes by id and counts', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [{ id: 'a', system: JITA, kind: 'report' }, { id: 'b', system: JITA, kind: 'report' }] });
  assert.equal(s.removeMarkers('a.b.c', { layerId: 'x', ids: ['a', 'zz'] }).removed, 1);
  assert.equal(s.removeMarkers('a.b.c', { layerId: 'nope', ids: ['a'] }).layerKnown, false);
  assert.deepEqual(all(s).map(m => m.id), ['b']);
});
test('clearLayer without layerId clears every sub-layer of the caller and nothing else', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA)] }); s.setLayer('a.b.c', { layerId: 'y', label: 'Y' });
  s.setLayer('d.e.f', { layerId: 'x', label: 'X', markers: [mk(PERI)] });
  assert.equal(s.clearLayer('a.b.c', {}).cleared, 2);
  assert.deepEqual(s.layers().map(l => l.owner), ['d.e.f']);
  assert.equal(s.clearLayer('d.e.f', { layerId: 'x' }).cleared, 1); assert.equal(s.layers().length, 0);
});
test('one consumer never touches another consumer\'s layer of the same layerId', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'A', markers: [mk(JITA)] }); s.setLayer('d.e.f', { layerId: 'x', label: 'D', markers: [mk(PERI)] });
  s.setLayer('a.b.c', { layerId: 'x', label: 'A' });
  assert.deepEqual(all(s).map(m => m.owner), ['d.e.f']);
  s.removeMarkers('a.b.c', { layerId: 'x', ids: [all(s)[0].id] }); assert.equal(all(s).length, 1);
  s.clearLayer('a.b.c', { layerId: 'x' }); assert.equal(all(s).length, 1);
});
test('gate route legs must be gate neighbours', () => {
  const { s } = fresh();
  const r = s.setLayer('a.b.c', { layerId: 'x', label: 'X', routes: [
    { id: 'bad', type: 'gate', legs: [JITA, AMARR] }, { id: 'ok', type: 'gate', legs: [JITA, PERI] }, { id: 'far', type: 'gate', legs: [JITA, 30000145] }, { id: 'unk', type: 'gate', legs: [JITA, 31000005] },
  ] });
  assert.deepEqual(r.skipped, [{ index: 0, kind: 'route', code: 'bad_value' }, { index: 2, kind: 'route', code: 'bad_value' }, { index: 3, kind: 'route', code: 'unknown_system' }]);
  assert.equal(r.accepted.routes, 1);
  const st = [...s.routes()][0]; assert.deepEqual(st.idxs, [indexOf(u, JITA), indexOf(u, PERI)]);
});
test('jump routes are counted as ignored', () => {
  const { s } = fresh();
  const r = s.setLayer('a.b.c', { layerId: 'x', label: 'X', routes: [{ id: 'j', type: 'jump', legs: [JITA, PERI] }] });
  assert.deepEqual(r.ignored, { areas: 0, jumpRoutes: 1 }); assert.equal(r.accepted.routes, 0);
});
const AREAS = { legend: 'L', scale: 'heat' as const, min: 0, max: 10, items: [
  { id: 'a1', scope: 'system' as const, ids: [JITA, PERI], value: 1 }, { id: 'a2', scope: 'region' as const, ids: [1], value: 2 }, { id: 'a3', scope: 'constellation' as const, ids: [2], value: 3 }, { id: 'a4', scope: 'system' as const, ids: [AMARR], value: 4, label: 'x' }] };
test('setLayer keeps areas; ignored.areas counts only non-system scopes', () => {
  const { s } = fresh();
  const r = s.setLayer('a.b.c', { layerId: 'x', label: 'X', areas: AREAS });
  assert.deepEqual(r.ignored, { areas: 2, jumpRoutes: 0 });
  const a = s.areasOf('a.b.c', 'x')!;
  assert.deepEqual([a.legend, a.scale, a.min, a.max], ['L', 'heat', 0, 10]);
  assert.deepEqual(a.items.map(i => i.id), ['a1', 'a4'], 'only system items are kept');
  assert.equal(a.ignored, 2);
  assert.equal(s.areasOf('a.b.c', 'other'), undefined);
  assert.deepEqual([...s.areas()].map(x => x.layerId), ['x']);
});
test('a layer sent without areas has none', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA)] });
  assert.equal(s.areasOf('a.b.c', 'x'), undefined);
});
test('clearLayer drops areas', () => {
  const { s } = fresh(); let n = 0; s.onChange(() => n++);
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', areas: AREAS });
  s.setLayer('a.b.c', { layerId: 'y', label: 'Y', areas: AREAS });
  s.clearLayer('a.b.c', { layerId: 'x' });
  assert.deepEqual([...s.areas()].map(x => x.layerId), ['y']);
  s.clearLayer('a.b.c', {});
  assert.deepEqual([...s.areas()], []); assert.equal(s.areasOf('a.b.c', 'y'), undefined);
});
test('a second setLayer replaces areas', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', areas: AREAS });
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', areas: { legend: 'M', scale: 'cool', items: [{ id: 'b', scope: 'system', ids: [JITA], value: 5 }] } });
  const a = s.areasOf('a.b.c', 'x')!;
  assert.deepEqual([a.legend, a.scale, a.items.length, a.ignored], ['M', 'cool', 1, 0]);
  s.setLayer('a.b.c', { layerId: 'x', label: 'X' });
  assert.equal(s.areasOf('a.b.c', 'x'), undefined, 'a setLayer without areas drops them');
});
test('the user\'s own layer never expires', () => {
  const { s, tick } = fresh();
  s.setLayer(USER, { layerId: 'route', label: 'Route', markers: [mk(JITA)], routes: [{ id: 'r', type: 'gate', legs: [JITA, PERI] }] });
  assert.equal(s.nextExpiry(), null); tick(10 * 86_400_000); assert.equal(s.expire(), 0); assert.equal(all(s).length, 1); assert.equal([...s.routes()].length, 1);
});
test('USER items do not count against consumer caps', () => {
  const { s } = fresh();
  for (let i = 0; i < LIMITS.sublayersPerConsumer + 2; i++) assert.doesNotThrow(() => s.setLayer(USER, { layerId: `l${i}`, label: 'L' }));
});
test('epoch is 16 hex characters and stays for the store\'s life', () => {
  const { s } = fresh(); assert.match(s.epoch, /^[0-9a-f]{16}$/); assert.match(newEpoch(), /^[0-9a-f]{16}$/);
  const e = s.epoch; s.setLayer('a.b.c', { layerId: 'x', label: 'X' }); s.clearLayer('a.b.c', {}); assert.equal(s.epoch, e);
  assert.equal(new LayerStore(u, () => NOW, 'abc').epoch, 'abc');
});
test('markersAt lists the newest report first', () => {
  const { s } = fresh();
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA, { id: 'old', at: NOW - 9000 }), mk(JITA, { id: 'new', at: NOW - 1000 }), mk(PERI, { id: 'other' })] });
  assert.deepEqual(s.markersAt(indexOf(u, JITA)).map(m => m.id), ['new', 'old']);
});
test('onChange fires once per changing call and not for a no-op', () => {
  const { s, tick } = fresh(); let n = 0; s.onChange(() => n++);
  s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA), mk(PERI)] }); assert.equal(n, 1);
  s.removeMarkers('a.b.c', { layerId: 'x', ids: ['zz'] }); assert.equal(n, 1);
  s.expire(); assert.equal(n, 1);
  s.clearLayer('d.e.f', {}); assert.equal(n, 1);
  tick(3_600_000); s.expire(); assert.equal(n, 2);
  s.clearLayer('a.b.c', {}); assert.equal(n, 3);
});

test('a route hop must be a gate or a loaded jump bridge, for the user and for a consumer alike', async () => {
  const { LayerStore, USER } = await import('../src/logic/layers.js');
  const { bundled } = await import('./bundled.js');
  const legs = [30000142, 30002187];   // Jita, Amarr: not neighbours
  const u2 = bundled(), J = u2.byId.get(30000142)!, A = u2.byId.get(30002187)!;
  const bridged = new LayerStore(u2, () => 1_790_000_000_000, '0123456789abcdef', (a, b) => (a === J && b === A) || (a === A && b === J));
  for (const owner of [USER, 'dev.x.y']) assert.equal(bridged.setLayer(owner, { layerId: 'route', label: 'R', routes: [{ id: 'route', type: 'gate', legs }] }).accepted.routes, 1, owner);
  assert.equal(bridged.setLayer(USER, { layerId: 'r2', label: 'R', routes: [{ id: 'r2', type: 'gate', legs: [30002187, 30000144] }] }).accepted.routes, 0, 'any other hop is refused, even for the user');
  const plain = new LayerStore(u2, () => 1_790_000_000_000, '0123456789abcdef');
  for (const owner of [USER, 'dev.x.y']) { const r = plain.setLayer(owner, { layerId: 'r', label: 'R', routes: [{ id: 'r', type: 'gate', legs }] }); assert.equal(r.accepted.routes, 0, owner); assert.equal(r.skipped[0].code, 'bad_value'); }
});

test('a call with only constellation or region items stores no areas (no legend with a scale from 0 to 0), and still counts them as ignored', () => {
  const { s } = fresh();
  const r = s.setLayer('a.b.c', { layerId: 'x', label: 'X', markers: [mk(JITA)], areas: { legend: 'L', scale: 'heat', items: [{ id: 'r', scope: 'region', ids: [1], value: 2 }, { id: 'c', scope: 'constellation', ids: [2], value: 3 }] } });
  assert.deepEqual(r.ignored, { areas: 2, jumpRoutes: 0 });
  assert.equal(s.areasOf('a.b.c', 'x'), undefined); assert.deepEqual([...s.areas()], []);
});
test('layers() and the panel order share one order (owner, then layer id)', () => {
  const { s } = fresh();
  for (const [o, l] of [['b.b.b', 'a'], ['a.b.c', 'z'], ['a.b.c', 'a']]) s.setLayer(o, { layerId: l, label: l, areas: { legend: 'L', scale: 'heat', items: [{ id: 'i', scope: 'system', ids: [JITA], value: 1 }] } });
  assert.deepEqual(s.layers().map(l => `${l.owner}/${l.layerId}`), ['a.b.c/a', 'a.b.c/z', 'b.b.b/a']);
  assert.deepEqual([...s.areas()].map(a => `${a.owner}/${a.layerId}`), ['a.b.c/a', 'a.b.c/z', 'b.b.b/a']);
});

test('buildRoutes accepts a usable connection hop', async () => {
  const { LayerStore, USER } = await import('../src/logic/layers.js');
  const { bundled } = await import('./bundled.js');
  const u2 = bundled(), J = u2.byId.get(30000142)!, A = u2.byId.get(30002187)!;
  const legs = [30000142, 30002187];
  const withConn = new LayerStore(u2, () => 1_790_000_000_000, '0123456789abcdef', undefined, (a, b) => (a === J && b === A) || (a === A && b === J));
  for (const owner of [USER, 'dev.x.y']) assert.equal(withConn.setLayer(owner, { layerId: 'route', label: 'R', routes: [{ id: 'route', type: 'gate', legs }] }).accepted.routes, 1, owner);
  assert.equal(withConn.setLayer(USER, { layerId: 'r2', label: 'R', routes: [{ id: 'r2', type: 'gate', legs: [30002187, 30000144] }] }).accepted.routes, 0, 'any other hop is refused');
  const none = new LayerStore(u2, () => 1_790_000_000_000, '0123456789abcdef');
  assert.equal(none.setLayer(USER, { layerId: 'route', label: 'R', routes: [{ id: 'route', type: 'gate', legs }] }).accepted.routes, 0, 'no connection, no hop');
});
