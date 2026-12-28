// route opt-ins (useConnections, maxShip, allowEol), wormhole legs and `distances` (contract 1.3.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePack } from '../src/data/pack.js';
import { createRequire } from 'node:module';
import { LayerStore } from '../src/logic/layers.js';
import { ConnectionStore } from '../src/logic/connections.js';
import { findRoute } from '../src/logic/route.js';
import { registerHandlers } from '../src/service/handlers.js';
import { tinyPack } from './fixtures.js';
import { bundled } from './bundled.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
// ajv is the app's dependency; the plugin has none of its own.
const Ajv2020 = createRequire(join(root, '..', '..', 'host', 'package.json'))('ajv/dist/2020').default;
const newPluginAjv = () => new Ajv2020({ strict: true });
const NOW = 1_790_000_000_000;
const HOUR = 3_600_000;
const JITA = 30000142, PERI = 30000144, NIJI = 30000145, AMARR = 30002187, THERA = 31000005;
const filler = Array.from({ length: 12 }, (_, i) => ({ id: 40000000 + i, name: `F${i}` }));
// Chain Jita(0.9)-Perimeter(0.9)-Niji(0.3)-Amarr(1.0), so Jita to Amarr is 3 gate jumps and 2 through Thera.
const u = decodePack(tinyPack({
  systems: [{ id: JITA, name: 'Jita', security: 0.9 }, { id: PERI, name: 'Perimeter', security: 0.9 }, { id: NIJI, name: 'Niji', security: 0.3 }, { id: AMARR, name: 'Amarr', security: 1 }, ...filler],
  gates: [[0, 1], [1, 2], [2, 3]],
}), 'x');
const OTHER = { characterIds: [], builtIn: false, firstParty: false };
const FP = { characterIds: [], builtIn: false, firstParty: true };
const who = 'dev.evecyno.thera';
const conn = (id: string, system: number, over: Record<string, unknown> = {}) => ({ id, hub: 'thera', system, maxShip: 'xlarge', eol: false, expiresAt: NOW + 2 * HOUR, ...over });
const policy0 = { penalty: 0 };   // a free wormhole jump: Jita, Thera, Amarr (2) beats the three gates

function setup(uni = u) {
  let now = NOW;
  const store = new LayerStore(uni, () => now, '0123456789abcdef');
  const cx = new ConnectionStore(uni, () => now);
  const raw = new Map<string, (p: unknown, c: string, ctx?: unknown) => unknown>();
  registerHandlers({ handle: (_i, m, fn) => { raw.set(m, fn as any); } }, { store: () => store, universe: () => uni, connections: () => cx });
  const h = (m: string, p: unknown, ctx: unknown = OTHER, c = 'x.y.z'): Promise<any> => Promise.resolve().then(() => raw.get(m)!(p, c, ctx));
  const push = (conns: unknown[], pol: Record<string, unknown> = policy0, asOf = now) => h('setConnections', { asOf, credit: 'EvE-Scout', policy: pol, connections: conns }, FP, who);
  return { h, push, cx, advance: (ms: number) => { now += ms; } };
}
const both = [conn('j', JITA), conn('a', AMARR)];
const R = { from: JITA, to: AMARR, type: 'gate' };

test('route without useConnections never uses a stored connection', async () => {
  const { h, push } = setup();
  await push(both);
  const base = await h('route', R);
  assert.equal(base.jumps, 3);
  assert.deepEqual(await h('route', { ...R, useConnections: false }), base);
  assert.deepEqual(Object.keys(base).sort(), ['epoch', 'found', 'jumps', 'legs'], 'the answer is the 1.2 shape');
  assert.ok(base.legs.every((l: any) => !('wormhole' in l) && !('sig' in l)));
});

test('route with useConnections returns wormhole legs with wormhole true and sig, the Thera leg is 31000005, Thera, -0.99, null', async () => {
  const { h, push } = setup();
  await push([conn('j', JITA, { sigHub: 'HUB-111', sigExit: 'JIT-222' }), conn('a', AMARR, { sigHub: 'HUB-333', sigExit: 'AMA-444' })]);
  const r = await h('route', { ...R, useConnections: true });
  assert.equal(r.found, true); assert.equal(r.jumps, 2);
  assert.deepEqual(r.legs, [
    { id: JITA, name: 'Jita', security: 0.9, band: 'high' },
    { id: THERA, name: 'Thera', security: -0.99, band: 'null', wormhole: true, sig: 'JIT-222' },   // the signature in Jita, the system the pilot leaves
    { id: AMARR, name: 'Amarr', security: 1, band: 'high', wormhole: true, sig: 'HUB-333' }]);    // the signature in Thera
  assert.equal(r.plain, 2);
  assert.equal(r.stale, false);
  assert.deepEqual(r.sources, ['EvE-Scout']);
});

test('a gate route with useConnections carries plain and no wormhole leg', async () => {
  const { h, push } = setup();
  await push(both, { penalty: 10 });
  const r = await h('route', { ...R, useConnections: true });
  assert.equal(r.jumps, 3); assert.equal(r.plain, 3); assert.deepEqual(r.sources, []);
  assert.ok(r.legs.every((l: any) => !('wormhole' in l)));
});

test('from or to 31000005 is not_found, with and without useConnections', async () => {
  const { h, push } = setup();
  await push(both);
  for (const useConnections of [true, false]) {
    await assert.rejects(h('route', { from: JITA, to: THERA, type: 'gate', useConnections }), (e: any) => e.code === 'not_found');
    await assert.rejects(h('route', { from: THERA, to: AMARR, type: 'gate', useConnections }), (e: any) => e.code === 'not_found');
  }
});

test('avoid 31000005 leaves out every Thera edge; without useConnections it is ignored', async () => {
  const { h, push } = setup();
  await push(both);
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 2);
  const r = await h('route', { ...R, useConnections: true, avoid: [THERA] });
  assert.equal(r.jumps, 3); assert.ok(r.legs.every((l: any) => l.id !== THERA));
  assert.equal((await h('route', { ...R, avoid: [THERA] })).jumps, 3);
});

test('stale means some source is stale: another source with a fresh set still routes, and the answer says stale', async () => {
  const { h, push, advance, cx } = setup();
  await push(both);   // dev.evecyno.thera, asOf NOW
  advance(30 * 60_000 + 1);
  await h('setConnections', { asOf: NOW + 30 * 60_000 + 1, credit: 'Other Credit', policy: policy0, connections: both }, FP, 'dev.evecyno.other');
  assert.deepEqual(cx.sources().map(x => x.stale), [false, true]);
  const r = await h('route', { ...R, useConnections: true });
  assert.equal(r.jumps, 2, 'the fresh set routes'); assert.deepEqual(r.sources, ['Other Credit']); assert.equal(r.stale, true, 'the old set was not usable');
});

test('a stale set is not used and the answer says stale', async () => {
  const { h, push, advance } = setup();
  await push(both);
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 2);
  advance(30 * 60_000 + 1);
  const r = await h('route', { ...R, useConnections: true });
  assert.equal(r.jumps, 3); assert.equal(r.stale, true); assert.deepEqual(r.sources, []);
  const fresh = await push(both, policy0, NOW + 30 * 60_000 + 1);
  assert.equal(fresh.stale, false);
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 2);
});

test('a connection that expires is dropped from use while its set is still fresh', async () => {
  const { h, push, advance } = setup();
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 3, 'nothing stored');
  const soon = (id: string, system: number) => conn(id, system, { expiresAt: NOW + 10 * 60_000 });
  await push([soon('j', JITA), soon('a', AMARR)], { penalty: 0, bufferMin: 0 });
  advance(5 * 60_000);
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 2);
  advance(4.5 * 60_000);
  const r = await h('route', { ...R, useConnections: true });
  assert.equal(r.jumps, 3); assert.equal(r.stale, false, 'the set is fresh, only the connections ended');
});

test('maxShip on the call overrides the policy and filters the hole size', async () => {
  const { h, push } = setup();
  await push([conn('j', JITA, { maxShip: 'medium' }), conn('a', AMARR, { maxShip: 'medium' })], { ...policy0, maxShip: 'small' });
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 2, 'policy small fits a medium hole');
  assert.equal((await h('route', { ...R, useConnections: true, maxShip: 'large' })).jumps, 3, 'a large ship does not fit');
  assert.equal((await h('route', { ...R, useConnections: true, maxShip: 'medium' })).jumps, 2);
  await push([conn('j', JITA, { maxShip: 'medium' }), conn('a', AMARR, { maxShip: 'medium' })], { ...policy0, maxShip: 'capital' });
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 3, 'the policy applies when the call names no size');
  assert.equal((await h('route', { ...R, useConnections: true, maxShip: 'small' })).jumps, 2, 'the call wins over the policy');
});

test('allowEol on the call overrides the policy', async () => {
  const { h, push } = setup();
  await push([conn('j', JITA, { eol: true }), conn('a', AMARR, { eol: true })], policy0);
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 3, 'EOL is off by default');
  assert.equal((await h('route', { ...R, useConnections: true, allowEol: true })).jumps, 2);
  await push([conn('j', JITA, { eol: true }), conn('a', AMARR, { eol: true })], { ...policy0, allowEol: true });
  assert.equal((await h('route', { ...R, useConnections: true })).jumps, 2, 'the policy allows it');
  assert.equal((await h('route', { ...R, useConnections: true, allowEol: false })).jumps, 3, 'the call wins');
});

test('a bad maxShip is refused by the handler too', async () => {
  const { h } = setup();
  await assert.rejects(h('route', { ...R, useConnections: true, maxShip: 'huge' }), (e: any) => e.code === 'bad_params');
});

test('useConnections without a store answers unavailable', async () => {
  const store = new LayerStore(u, () => NOW, '0123456789abcdef');
  const raw = new Map<string, (p: unknown, c: string, ctx?: unknown) => unknown>();
  registerHandlers({ handle: (_i, m, fn) => { raw.set(m, fn as any); } }, { store: () => store, universe: () => u });
  await assert.rejects(async () => raw.get('route')!({ ...R, useConnections: true }, 'x.y.z', OTHER), (e: any) => e.code === 'unavailable');
  assert.equal(((await raw.get('route')!(R, 'x.y.z', OTHER)) as any).jumps, 3);
});

test('every route answer passes the result schema, params with the new fields pass the params schema', async () => {
  const { h, push } = setup();
  await push([conn('j', JITA, { sigHub: 'HUB-111', sigExit: 'JIT-222' }), conn('a', AMARR)]);
  const ajv = (k: 'params' | 'result', m = 'route') => newPluginAjv().compile(manifest.contributes.services[0].methods[m][k]);
  const res = ajv('result'); const par = ajv('params');
  for (const p of [R, { ...R, useConnections: true }, { ...R, useConnections: true, avoid: [THERA] }, { ...R, useConnections: true, maxShip: 'capital', allowEol: true }]) {
    assert.ok(par(p), JSON.stringify(p));
    const r = await h('route', p);
    assert.ok(res(r), JSON.stringify(res.errors));
  }
  assert.ok(!par({ ...R, maxShip: 'huge' }) && !par({ ...R, useConnections: 'yes' }) && !par({ ...R, allowEol: 1 }));
});

// ---- distances -------------------------------------------------------------------------------------------------------------------------------------
test('distances answers in the order asked, null for an unreachable or unknown system, and never lists Thera', async () => {
  const { h, push } = setup();
  await push(both);
  const r = await h('distances', { from: JITA, to: [AMARR, JITA, NIJI, 40000000, 31000005, 99999999], mode: 'fastest' });
  assert.deepEqual(r.distances, [{ to: AMARR, jumps: 3 }, { to: JITA, jumps: 0 }, { to: NIJI, jumps: 2 }, { to: 40000000, jumps: null }, { to: 31000005, jumps: null }, { to: 99999999, jumps: null }]);
  assert.equal(r.epoch, '0123456789abcdef');
  assert.equal((await h('distances', { from: 'Jita', to: [PERI] })).distances[0].jumps, 1, 'by name, the mode defaults to fastest');
  await assert.rejects(h('distances', { from: THERA, to: [JITA] }), (e: any) => e.code === 'not_found');
  await assert.rejects(h('distances', { from: 1, to: [JITA] }), (e: any) => e.code === 'not_found');
});

test('distances is open to every consumer and ignores stored connections', async () => {
  const { h, push } = setup();
  await push(both);
  assert.equal((await h('distances', { from: JITA, to: [AMARR] }, OTHER)).distances[0].jumps, 3);
  assert.equal((await h('distances', { from: JITA, to: [AMARR] }, undefined)).distances[0].jumps, 3);
});

test('distances over 256 targets is bad_params, 256 is accepted', async () => {
  const { h } = setup();
  const ids = (n: number) => Array.from({ length: n }, (_, i) => 30000142 + (i % 3));
  assert.equal((await h('distances', { from: JITA, to: ids(256) })).distances.length, 256);
  await assert.rejects(h('distances', { from: JITA, to: ids(257) }), (e: any) => e.code === 'bad_params');
  const par = newPluginAjv().compile(manifest.contributes.services[0].methods.distances.params);
  assert.ok(par({ from: JITA, to: ids(256) })); assert.ok(!par({ from: JITA, to: ids(257) })); assert.ok(!par({ from: JITA, to: [] }));
});

test('distances matches the route jump count on the real pack, in both modes', async () => {
  const real = bundled();
  const { h } = setup(real);
  const ids = [30000142, 30002187, 30000144, 30004759, 30002659, 30001363, 30000001];
  for (const mode of ['fastest', 'safest'] as const) {
    for (const from of ids) {
      const r = await h('distances', { from, to: ids, mode });
      for (const d of r.distances) {
        const p = findRoute(real, real.byId.get(from)!, real.byId.get(d.to)!, mode, new Set());
        assert.equal(d.jumps, p ? p.length - 1 : null, `${from} to ${d.to} ${mode}`);
      }
    }
  }
});

test('distances result passes the result schema', async () => {
  const { h } = setup();
  const res = newPluginAjv().compile(manifest.contributes.services[0].methods.distances.result);
  assert.ok(res(await h('distances', { from: JITA, to: [AMARR, 40000000] })));
  assert.ok(!res({ epoch: 'e', distances: Array.from({ length: 257 }, () => ({ to: 1, jumps: 0 })) }));
});
