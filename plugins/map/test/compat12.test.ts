// Back-compat characterization: what a 1.2 consumer sees, pinned before 1.3 changes anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePack } from '../src/data/pack.js';
import { indexOf } from '../src/data/universe.js';
import { LayerStore } from '../src/logic/layers.js';
import { ConnectionStore } from '../src/logic/connections.js';
import { adjacency } from '../src/logic/jumpbridges.js';
import { registerHandlers } from '../src/service/handlers.js';
import { tinyPack } from './fixtures.js';

const NOW = 1_790_000_000_000;
const JITA = 30000142, PERI = 30000144, NIJI = 30000145, AMARR = 30002187, POCHVEN = 30000021, THERA = 31000005;
const filler = Array.from({ length: 12 }, (_, i) => ({ id: 40000000 + i, name: `F${i}` }));
const u = decodePack(tinyPack({
  systems: [{ id: JITA, name: 'Jita', security: 0.9 }, { id: PERI, name: 'Perimeter', security: 0.9 }, { id: NIJI, name: 'Niji', security: 0.3 },
    { id: AMARR, name: 'Amarr', security: 1 }, { id: POCHVEN, name: 'Pochven One', security: -0.3 }, ...filler],
  gates: [[0, 1], [1, 2], [2, 3]],
}), 'x');
const c = 'a.b.c';
const bridges = () => adjacency([[indexOf(u, JITA), indexOf(u, AMARR)]]);

function setup() {
  const store = new LayerStore(u, () => NOW, '0123456789abcdef');
  const raw = new Map<string, (p: unknown, c: string, x?: unknown) => unknown>();
  const cx = new ConnectionStore(u, () => NOW);
  registerHandlers({ handle: (_i, m, fn) => { raw.set(m, fn as any); } }, { store: () => store, universe: () => u, jumpBridges: bridges, connections: () => cx });
  const h = async (m: string, p: unknown, ctx?: unknown): Promise<any> => raw.get(m)!(p, c, ctx);
  return { h, store, cx };
}

test('1.2 route Jita to Amarr fastest answers the same legs and jumps as before 1.3', async () => {
  const { h } = setup();
  const r = await h('route', { from: JITA, to: AMARR, type: 'gate', mode: 'fastest' });
  assert.deepEqual(r, { epoch: '0123456789abcdef', found: true, jumps: 3, legs: [
    { id: JITA, name: 'Jita', security: 0.9, band: 'high' }, { id: PERI, name: 'Perimeter', security: 0.9, band: 'high' },
    { id: NIJI, name: 'Niji', security: 0.3, band: 'low' }, { id: AMARR, name: 'Amarr', security: 1, band: 'high' }] });
});
test('1.2 route with useJumpBridges answers bridge legs without wormhole or sig', async () => {
  const { h } = setup();
  const r = await h('route', { from: JITA, to: AMARR, type: 'gate', useJumpBridges: true });
  assert.equal(r.jumps, 1);
  assert.deepEqual(r.legs.map((l: any) => [l.id, l.bridge ?? false]), [[JITA, false], [AMARR, true]]);
  for (const l of r.legs) { assert.equal('wormhole' in l, false); assert.equal('sig' in l, false); }
});
test('1.2 route never contains 31000005 even when connections are stored', async () => {
  const { h, cx } = setup();
  const conn = (id: string, system: number) => ({ id, hub: 'thera', system, maxShip: 'xlarge', eol: false, expiresAt: NOW + 7_200_000 });
  await h('setConnections', { asOf: NOW, credit: 'X', policy: { penalty: 0 }, connections: [conn('a', JITA), conn('b', AMARR)] }, { builtIn: true });
  assert.equal(cx.sources()[0].count, 2);
  for (const extra of [{}, { useConnections: false }, { useJumpBridges: true }]) {
    const r = await h('route', { from: JITA, to: AMARR, type: 'gate', ...extra });
    assert.ok(r.legs.every((l: any) => l.id !== THERA && !('wormhole' in l) && !('sig' in l)), JSON.stringify(extra));
    assert.deepEqual(Object.keys(r).sort(), ['epoch', 'found', 'jumps', 'legs']);
  }
  assert.equal((await h('route', { from: JITA, to: AMARR, type: 'gate' })).jumps, 3);
});
test('1.2 route never lists 31000005 and refuses it as an end', async () => {
  const { h } = setup();
  const r = await h('route', { from: JITA, to: AMARR, type: 'gate' });
  assert.ok(r.legs.every((l: any) => l.id !== THERA));
  await assert.rejects(h('route', { from: JITA, to: THERA, type: 'gate' }), (e: any) => e.code === 'not_found');
});
test('1.2 setLayer, updateMarkers, removeMarkers, clearLayer answers are unchanged', async () => {
  const { h } = setup();
  const e = '0123456789abcdef';
  assert.deepEqual(await h('setLayer', { layerId: 'x', label: 'X', markers: [{ id: 'm1', system: JITA, kind: 'hostile' }, { id: 'm2', system: THERA, kind: 'ping' }, { id: 'm3', system: POCHVEN, kind: 'info' }],
    routes: [{ id: 'r1', type: 'gate', legs: [JITA, PERI] }, { id: 'j', type: 'jump', legs: [JITA, PERI] }] }),
    { epoch: e, accepted: { markers: 1, routes: 1 }, ignored: { areas: 0, jumpRoutes: 1 },
      skipped: [{ index: 1, kind: 'marker', code: 'unknown_system' }, { index: 2, kind: 'marker', code: 'not_drawn' }], skippedCount: 2 });
  assert.deepEqual(await h('updateMarkers', { layerId: 'x', markers: [{ id: 'm4', system: PERI, kind: 'ping' }] }), { epoch: e, layerKnown: true, accepted: 1, skipped: [], skippedCount: 0 });
  assert.deepEqual(await h('removeMarkers', { layerId: 'x', ids: ['m1', 'nope'] }), { epoch: e, layerKnown: true, removed: 1 });
  assert.deepEqual(await h('removeMarkers', { layerId: 'none', ids: ['m1'] }), { epoch: e, layerKnown: false, removed: 0 });
  assert.deepEqual(await h('clearLayer', {}), { epoch: e, cleared: 1 });
});
test('1.2 system and systemsWithin answers are unchanged', async () => {
  const { h } = setup();
  const s = await h('system', { id: JITA });
  assert.equal(s.id, JITA); assert.equal(s.name, 'Jita'); assert.equal(s.band, 'high'); assert.equal(s.drawn, true); assert.deepEqual(s.neighbours, [PERI]);
  assert.ok(!s.neighbours.includes(THERA));
  const w = await h('systemsWithin', { id: PERI, jumps: 1 });
  assert.equal(w.center, PERI);
  assert.deepEqual(w.systems, [{ id: PERI, jumps: 0 }, { id: JITA, jumps: 1 }, { id: NIJI, jumps: 1 }]);
});
