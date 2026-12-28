import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePack } from '../src/data/pack.js';
import type { Universe } from '../src/data/universe.js';
import { LayerStore } from '../src/logic/layers.js';
import { ConnectionStore } from '../src/logic/connections.js';
import { IFACE, METHODS } from '../src/contract/types.js';
import { registerHandlers, resolveRef } from '../src/service/handlers.js';
import { tinyPack } from './fixtures.js';
import { bundled } from './bundled.js';
import { zz } from './zarzakh.js';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NOW = 1_790_000_000_000;
const JITA = 30000142, PERI = 30000144, NIJI = 30000145, AMARR = 30002187, POCHVEN = 30000021;
const filler = Array.from({ length: 12 }, (_, i) => ({ id: 40000000 + i, name: `F${i}` }));
// Chain Jita(0.9)-Perimeter(0.9)-Niji(0.3)-Amarr(1.0); Pochven One has no gate.
const mk = (): Universe => decodePack(tinyPack({
  systems: [{ id: JITA, name: 'Jita', security: 0.9 }, { id: PERI, name: 'Perimeter', security: 0.9 }, { id: NIJI, name: 'Niji', security: 0.3 },
    { id: AMARR, name: 'Amarr', security: 1 }, { id: POCHVEN, name: 'Pochven One', security: -0.3 }, ...filler],
  gates: [[0, 1], [1, 2], [2, 3]],
}), 'x');
const u = mk();
// The host's attestation (ServiceCallContext); a test passes only the fields it is about, as an older host would.
type Ctx = { characterIds?: number[]; builtIn?: boolean; firstParty?: boolean };
type H = Record<string, (p: unknown, c: string, ctx?: Ctx) => Promise<any>>;
function setup(uni: Universe | null = u, jumpBridges?: () => ReadonlyMap<number, number[]> | null, rules?: () => Promise<{ avoid: number[]; throughZarzakh: boolean }>) {
  const store = uni ? new LayerStore(uni, () => NOW, '0123456789abcdef', jumpBridges ? (a, b) => jumpBridges()?.get(a)?.includes(b) ?? false : undefined) : null;
  const cx = uni ? new ConnectionStore(uni, () => NOW) : null;
  const reg: { iface: string; method: string }[] = [];
  const raw = new Map<string, (p: unknown, c: string, ctx?: Ctx) => unknown>();
  registerHandlers({ handle: (iface, method, fn) => { reg.push({ iface, method }); raw.set(method, fn as any); } }, { store: () => store, universe: () => uni, connections: () => cx, ...(jumpBridges ? { jumpBridges } : {}), ...(rules ? { rules } : {}) });
  const h: H = {};
  for (const [m, fn] of raw) h[m] = async (p, c, ctx) => fn(p, c, ctx);
  return { h, reg, store, cx };
}
const BUILT_IN: Ctx = { characterIds: [], builtIn: true, firstParty: false };
const FIRST_PARTY: Ctx = { characterIds: [], builtIn: false, firstParty: true };
const OTHER: Ctx = { characterIds: [], builtIn: false, firstParty: false };
const c = 'a.b.c';
const code = (e: unknown) => (e as { code: string }).code;
const rej = async (p: Promise<unknown>, want: string) => assert.rejects(p, (e) => code(e) === want);
const noEpoch = (r: any) => { const { epoch, ...rest } = r; return rest; };

test('registers exactly the ten methods on evecyno.map', () => {
  const { reg } = setup();
  assert.equal(METHODS.length, 10);
  assert.deepEqual(reg.map(r => r.method).sort(), [...METHODS].sort());
  assert.ok(reg.every(r => r.iface === IFACE));
});
test('system by name is case-insensitive', async () => {
  const { h } = setup();
  const r = await h.system({ name: 'jita' }, c);
  assert.equal(r.id, JITA); assert.equal(r.name, 'Jita'); assert.equal(r.regionName, 'Region One'); assert.equal(r.constellationName, 'Constellation One');
  assert.equal(r.security, 0.9); assert.equal(r.band, 'high'); assert.equal(r.drawn, true); assert.deepEqual(r.neighbours, [PERI]);
  assert.equal((await h.system({ id: NIJI }, c)).band, 'low');
  assert.equal((await h.system({ id: POCHVEN }, c)).drawn, false);
});
test('an unknown system is not_found', async () => {
  const { h } = setup();
  await rej(h.system({ name: 'Nowhere' }, c), 'not_found');
  await rej(h.system({ id: 1 }, c), 'not_found');
  await rej(h.route({ from: 'Nowhere', to: JITA, type: 'gate' }, c), 'not_found');
  await rej(h.systemsWithin({ id: 1, jumps: 2 }, c), 'not_found');
});
test('resolveRef maps ids and names, unknown is not_found', () => {
  assert.equal(resolveRef(u, JITA), 0); assert.equal(resolveRef(u, 'AMARR'), 3);
  assert.throws(() => resolveRef(u, 'x'), (e) => code(e) === 'not_found');
  assert.throws(() => resolveRef(u, 5), (e) => code(e) === 'not_found');
});
test('route returns legs from..to with security and band', async () => {
  const { h } = setup();
  const r = await h.route({ from: 'Jita', to: AMARR, type: 'gate' }, c);
  assert.equal(r.found, true); assert.equal(r.jumps, 3);
  assert.deepEqual(r.legs.map((l: any) => l.id), [JITA, PERI, NIJI, AMARR]);
  assert.deepEqual(r.legs[2], { id: NIJI, name: 'Niji', security: 0.3, band: 'low' });
});
test('route from equals to is a 0-jump route', async () => {
  const { h } = setup();
  const r = await h.route({ from: JITA, to: 'jita', type: 'gate' }, c);
  assert.deepEqual(noEpoch(r).jumps, 0); assert.deepEqual(r.legs.map((l: any) => l.id), [JITA]); assert.equal(r.found, true);
});
test('route type jump is bad_params in map 1.0', async () => {
  const { h } = setup();
  await rej(h.route({ from: JITA, to: AMARR, type: 'jump' }, c), 'bad_params');
});
test('route with no path is found false', async () => {
  const { h } = setup();
  assert.deepEqual(noEpoch(await h.route({ from: JITA, to: POCHVEN, type: 'gate' }, c)), { found: false, jumps: 0, legs: [] });
});
test('route never avoids its own from or to; a system between them on the only way still blocks', async () => {
  const { h } = setup();
  const e = { found: false, jumps: 0, legs: [] };
  assert.equal((await h.route({ from: JITA, to: AMARR, type: 'gate', avoid: [JITA] }, c)).found, true);
  assert.equal((await h.route({ from: JITA, to: AMARR, type: 'gate', avoid: [AMARR] }, c)).found, true);
  assert.deepEqual(noEpoch(await h.route({ from: JITA, to: AMARR, type: 'gate', avoid: [NIJI] }, c)), e);
});
test('route ignores unknown ids in avoid', async () => {
  const { h } = setup();
  const r = await h.route({ from: JITA, to: AMARR, type: 'gate', avoid: [1, 2, 99999999] }, c);
  assert.equal(r.found, true); assert.equal(r.jumps, 3);
});
test('route rejects non-finite numbers', async () => {
  const { h } = setup();
  await rej(h.route({ from: NaN, to: JITA, type: 'gate' }, c), 'bad_params');
  await rej(h.route({ from: JITA, to: AMARR, type: 'gate', avoid: [NaN] }, c), 'bad_params');
  await rej(h.systemsWithin({ id: JITA, jumps: Infinity }, c), 'bad_params');
  await rej(h.system({ id: NaN }, c), 'bad_params');
});
test('systemsWithin returns the center and systems by jumps then id', async () => {
  const { h } = setup();
  const r = await h.systemsWithin({ id: 'Perimeter', jumps: 1 }, c);
  assert.equal(r.center, PERI);
  assert.deepEqual(r.systems, [{ id: PERI, jumps: 0 }, { id: JITA, jumps: 1 }, { id: NIJI, jumps: 1 }]);
  assert.deepEqual((await h.systemsWithin({ id: JITA, jumps: 0 }, c)).systems, [{ id: JITA, jumps: 0 }]);
  await rej(h.systemsWithin({ id: JITA, jumps: 11 }, c), 'bad_params');
  await rej(h.systemsWithin({ id: JITA, jumps: -1 }, c), 'bad_params');
});
test('every result carries the store epoch', async () => {
  const { h } = setup();
  const rs = [
    await h.setLayer({ layerId: 'x', label: 'X' }, c), await h.updateMarkers({ layerId: 'x', markers: [] }, c),
    await h.removeMarkers({ layerId: 'x', ids: [] }, c), await h.clearLayer({}, c),
    await h.route({ from: JITA, to: AMARR, type: 'gate' }, c), await h.system({ id: JITA }, c), await h.systemsWithin({ id: JITA, jumps: 1 }, c),
    await h.setConnections({ asOf: NOW, credit: 'X', connections: [] }, c, BUILT_IN), await h.clearConnections({}, c, BUILT_IN),
  ];
  for (const r of rs) assert.equal(r.epoch, '0123456789abcdef');
});
test('the consumer argument owns the layer', async () => {
  const { h, store } = setup();
  await h.setLayer({ layerId: 'x', label: 'X', markers: [{ id: 'm', system: JITA, kind: 'report' }] }, 'p.one');
  await h.setLayer({ layerId: 'x', label: 'X', markers: [{ id: 'm', system: PERI, kind: 'report' }] }, 'p.two');
  assert.deepEqual(store!.layers().map(l => l.owner).sort(), ['p.one', 'p.two']);
  assert.equal((await h.clearLayer({ layerId: 'x' }, 'p.one')).cleared, 1);
  assert.deepEqual(store!.layers().map(l => l.owner), ['p.two']);
  assert.equal((await h.removeMarkers({ layerId: 'x', ids: ['m'] }, 'p.one')).layerKnown, false);
});
test('layer calls reject non-finite numbers before the store', async () => {
  const { h, store } = setup();
  await rej(h.setLayer({ layerId: 'x', label: 'X', markers: [{ id: 'm', system: JITA, kind: 'report', count: NaN }] }, c), 'bad_params');
  await rej(h.updateMarkers({ layerId: 'x', markers: [{ id: 'm', system: JITA, kind: 'report', expiresAt: Infinity }] }, c), 'bad_params');
  assert.equal(store!.layers().length, 0);
});
test('without a universe every method answers unavailable', async () => {
  const { h } = setup(null);
  for (const m of METHODS) await assert.rejects(h[m]({}, c, BUILT_IN), (e: any) => e.code === 'unavailable' && e.message === 'map data unavailable');
});

const real = bundled();
test('real pack: Jita, route and neighbours', async () => {
  const { h } = setup(real);
  const s = await h.system({ name: 'jita' }, c);
  assert.equal(s.id, JITA); assert.equal(s.regionName, 'The Forge'); assert.equal(s.security, 0.9); assert.equal(s.neighbours.length, 7);
  const r = await h.route({ from: 'Jita', to: AMARR, type: 'gate' }, c);
  assert.equal(r.jumps, 11); assert.equal(r.legs[0].id, JITA); assert.equal(r.legs.at(-1).id, AMARR);
  assert.equal((await h.route({ from: JITA, to: POCHVEN, type: 'gate' }, c)).found, false);
});
// samples.json `results` are these calls on the real pack (epoch 0123456789abcdef, a fixed clock); the host selftest (MM-results-ok) validates them
// against the contributed result schemas, so this equality chains the handlers to the manifest.
test('outputs equal the samples the host validates', async () => {
  const u2 = real!;
  const store = new LayerStore(u2, () => NOW, '0123456789abcdef');
  const cx = new ConnectionStore(u2, () => NOW);
  const raw = new Map<string, (p: unknown, c: string, ctx?: Ctx) => unknown>();
  registerHandlers({ handle: (_i, m, fn) => { raw.set(m, fn as any); } }, { store: () => store, universe: () => u2, connections: () => cx, jumpBridges: () => new Map([[u2.byId.get(JITA)!, [u2.byId.get(AMARR)!]], [u2.byId.get(AMARR)!, [u2.byId.get(JITA)!]]]) });
  const call = async (method: string, params: unknown) => ({ method, result: await raw.get(method)!(params, c, BUILT_IN) });
  const got = [
    await call('setLayer', { layerId: 'intel', label: 'Intel', markers: [{ id: 'm1', system: JITA, kind: 'hostile', count: 3 }, { id: 'm2', system: PERI, kind: 'ping' }, { id: 'm3', system: POCHVEN, kind: 'info' }],
      routes: [{ id: 'r1', type: 'gate', legs: [JITA, PERI] }] }),
    await call('updateMarkers', { layerId: 'intel', markers: [{ id: 'm4', system: PERI, kind: 'ping' }] }),
    await call('removeMarkers', { layerId: 'nolayer', ids: ['m1'] }),
    await call('clearLayer', {}),
    await call('route', { from: JITA, to: 'Perimeter', type: 'gate' }),
    await call('route', { from: JITA, to: AMARR, type: 'gate', useJumpBridges: true }),
    await call('system', { id: JITA }),
    await call('systemsWithin', { id: JITA, jumps: 1 }),
    await call('setConnections', { asOf: NOW, credit: 'EvE-Scout', policy: { propose: true, maxShip: 'large', minSaving: 5, penalty: 1 }, connections: [
      { id: 'c1', hub: 'thera', system: AMARR, sigHub: 'ABC-123', sigExit: 'XYZ-789', maxShip: 'xlarge', eol: false, expiresAt: NOW + 3_600_000 },
      { id: 'c2', hub: 'thera', system: 31000001, maxShip: 'large', eol: false, expiresAt: NOW + 3_600_000 },
      { id: 'c3', hub: 'turnur', system: JITA, maxShip: 'medium', eol: true, expiresAt: NOW }] }),
    await call('setConnections', { asOf: NOW, credit: 'EvE-Scout', policy: { penalty: 0 }, connections: [
      { id: 'w1', hub: 'thera', system: JITA, sigHub: 'ABC-123', sigExit: 'JIT-456', maxShip: 'xlarge', eol: false, expiresAt: NOW + 7_200_000 },
      { id: 'w2', hub: 'thera', system: AMARR, sigHub: 'DEF-789', sigExit: 'AMA-012', maxShip: 'xlarge', eol: false, expiresAt: NOW + 7_200_000 }] }),
    await call('route', { from: JITA, to: AMARR, type: 'gate', useConnections: true }),
    await call('clearConnections', {}),
    await call('distances', { from: JITA, to: [JITA, PERI, AMARR, 31000005] }),
  ];
  const samples = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'samples.json'), 'utf8')) as { results: unknown[] };
  assert.deepEqual(got, samples.results);
});

// ---- route with the user's jump bridges (opt in) ----------------------------------------------------------------------------------------------------------
import { adjacency } from '../src/logic/jumpbridges.js';
import { indexOf } from '../src/data/universe.js';
const bridged = () => adjacency([[indexOf(u, JITA), indexOf(u, AMARR)]]);
test('route ignores the user jump bridges unless the caller asks for them', async () => {
  const { h } = setup(u, bridged);
  assert.equal((await h.route({ from: JITA, to: AMARR, type: 'gate' }, c)).jumps, 3, 'omitted: gates only');
  assert.equal((await h.route({ from: JITA, to: AMARR, type: 'gate', useJumpBridges: false }, c)).jumps, 3, 'false: gates only');
  const on = await h.route({ from: JITA, to: AMARR, type: 'gate', useJumpBridges: true }, c);
  assert.equal(on.jumps, 1); assert.deepEqual(on.legs.map((l: { id: number }) => l.id), [JITA, AMARR]);
  assert.equal((await h.route({ from: AMARR, to: JITA, type: 'gate', useJumpBridges: true }, c)).jumps, 1, 'both ways');
});
test('route with useJumpBridges and no bridges loaded is the gate route; a destination on the avoid list is still routed', async () => {
  assert.equal((await setup(u).h.route({ from: JITA, to: AMARR, type: 'gate', useJumpBridges: true }, c)).jumps, 3);
  assert.equal((await setup(u, () => null).h.route({ from: JITA, to: AMARR, type: 'gate', useJumpBridges: true }, c)).jumps, 3);
  const { h } = setup(u, bridged);
  assert.equal((await h.route({ from: JITA, to: AMARR, type: 'gate', useJumpBridges: true, avoid: [AMARR] }, c)).found, true, 'the destination is not avoided');
});

test('a bridged route flags the legs a bridge enters, and setLayer accepts exactly such a route (round trip)', async () => {
  const { h } = setup(u, bridged);
  const r = await h.route({ from: JITA, to: AMARR, type: 'gate', useJumpBridges: true }, c);
  assert.deepEqual(r.legs.map((l: { id: number; bridge?: true }) => [l.id, l.bridge ?? false]), [[JITA, false], [AMARR, true]]);
  const set = await h.setLayer({ layerId: 'trip', label: 'Trip', routes: [{ id: 't', type: 'gate', legs: r.legs.map((l: { id: number }) => l.id) }] }, c);
  assert.equal(set.accepted.routes, 1); assert.deepEqual(set.skipped, []);
  const plain = await h.route({ from: JITA, to: AMARR, type: 'gate' }, c);
  assert.ok(plain.legs.every((l: { bridge?: true }) => l.bridge === undefined), 'no flag without bridges');
  // a hop that is neither a gate nor one of the user's bridges is still refused
  const forged = await h.setLayer({ layerId: 'bad', label: 'Bad', routes: [{ id: 'f', type: 'gate', legs: [JITA, NIJI] }] }, c);
  assert.equal(forged.accepted.routes, 0); assert.equal(forged.skipped[0].code, 'bad_value');
  // with no bridges loaded the bridge hop is refused too
  const none = setup(u).h;
  assert.equal((await none.setLayer({ layerId: 'x', label: 'X', routes: [{ id: 'f', type: 'gate', legs: [JITA, AMARR] }] }, c)).skipped[0].code, 'bad_value');
});

// ---- connections (1.3.0): the trust gate -------------------------------------------------------------------------------------------------------------------
const conn = (id: string, system = AMARR) => ({ id, hub: 'thera', system, maxShip: 'large', eol: false, expiresAt: NOW + 3_600_000 });
const setParams = (n = 1) => ({ asOf: NOW, credit: 'EvE-Scout', connections: Array.from({ length: n }, (_, i) => conn(`c${i}`)) });
const TRUST = 'connections are accepted only from built-in or first-party plugins';
const refused = (p: Promise<unknown>) => assert.rejects(p, (e: any) => e.code === 'bad_params' && e.message === TRUST);

test('setConnections from a built-in consumer is stored', async () => {
  const { h, cx } = setup();
  const r = await h.setConnections(setParams(), 'b.uilt.in', BUILT_IN);
  assert.deepEqual(r, { epoch: '0123456789abcdef', stored: 1, skipped: [], stale: false });
  assert.deepEqual(cx!.sources().map(s => [s.consumer, s.count]), [['b.uilt.in', 1]]);
});
test('setConnections from a first-party consumer is stored', async () => {
  const { h, cx } = setup();
  assert.equal((await h.setConnections(setParams(2), 'dev.evecyno.thera', FIRST_PARTY)).stored, 2);
  assert.deepEqual(cx!.sources().map(s => [s.consumer, s.count]), [['dev.evecyno.thera', 2]]);
});
test('setConnections from any other consumer is bad_params with the trust message', async () => {
  const { h, cx } = setup();
  await refused(h.setConnections(setParams(), 'x.y.z', OTHER));
  await refused(h.setConnections(setParams(), 'x.y.z', { characterIds: [1], builtIn: false, firstParty: false }));
  assert.deepEqual(cx!.sources(), []);
});
test('clearConnections from any other consumer is bad_params and clears nothing', async () => {
  const { h, cx } = setup();
  await h.setConnections(setParams(3), 'x.y.z', FIRST_PARTY);
  await refused(h.clearConnections({}, 'x.y.z', OTHER));
  await refused(h.clearConnections({}, 'x.y.z'));
  assert.deepEqual(cx!.sources().map(s => s.count), [3]);
  assert.deepEqual(await h.clearConnections({}, 'x.y.z', FIRST_PARTY), { epoch: '0123456789abcdef', cleared: 3 });
  assert.deepEqual(await h.clearConnections({}, 'b.uilt.in', BUILT_IN), { epoch: '0123456789abcdef', cleared: 0 });
  assert.deepEqual(cx!.sources(), []);
});
test('a ctx without firstParty (older host) is treated as not first-party', async () => {
  const { h, cx } = setup();
  await refused(h.setConnections(setParams(), 'x.y.z'));                                        // no ctx at all
  await refused(h.setConnections(setParams(), 'x.y.z', { characterIds: [], builtIn: false }));  // a 1.31 host: no firstParty field
  await refused(h.setConnections(setParams(), 'x.y.z', { characterIds: [] }));
  // a field that is not the boolean true does not count
  await refused(h.setConnections(setParams(), 'x.y.z', { builtIn: 'true', firstParty: 1 } as unknown as Ctx));
  assert.deepEqual(cx!.sources(), []);
});
test('the trust gate answers before the map data loads, and route, system and systemsWithin stay open to every consumer', async () => {
  const cold = setup(null).h;
  await refused(cold.setConnections(setParams(), 'x.y.z', OTHER));
  await refused(cold.clearConnections({}, 'x.y.z', OTHER));
  const { h } = setup();
  assert.equal((await h.route({ from: JITA, to: AMARR, type: 'gate' }, 'x.y.z', OTHER)).found, true);
  assert.equal((await h.route({ from: JITA, to: AMARR, type: 'gate' }, 'x.y.z')).found, true);
  assert.equal((await h.system({ id: JITA }, 'x.y.z', OTHER)).id, JITA);
  assert.equal((await h.systemsWithin({ id: JITA, jumps: 1 }, 'x.y.z', OTHER)).center, JITA);
});
test('setConnections answers stored, skipped and stale', async () => {
  const { h } = setup();
  const r = await h.setConnections({ asOf: NOW, credit: 'EvE-Scout', connections: [conn('ok'), conn('jspace', 31000001), conn('nowhere', 30999999),
    { ...conn('old'), expiresAt: NOW }] }, 'x.y.z', FIRST_PARTY);
  assert.deepEqual(r, { epoch: '0123456789abcdef', stored: 1, stale: false,
    skipped: [{ id: 'jspace', code: 'wspace' }, { id: 'nowhere', code: 'unknown_system' }, { id: 'old', code: 'expired' }] });
  const stale = await h.setConnections({ ...setParams(), asOf: NOW - 30 * 60_000 - 1 }, 'x.y.z', FIRST_PARTY);
  assert.deepEqual(stale, { epoch: '0123456789abcdef', stored: 1, skipped: [], stale: true });
});
test('setConnections refuses a bad policy, a bad credit, a duplicate id and non-finite numbers with bad_params', async () => {
  const { h, cx } = setup();
  await rej(h.setConnections({ ...setParams(), policy: { minSaving: 51 } }, 'x.y.z', FIRST_PARTY), 'bad_params');
  await rej(h.setConnections({ ...setParams(), credit: '' }, 'x.y.z', FIRST_PARTY), 'bad_params');
  await rej(h.setConnections({ asOf: NOW, credit: 'X', connections: [conn('a'), conn('a')] }, 'x.y.z', FIRST_PARTY), 'bad_params');
  await rej(h.setConnections({ ...setParams(), asOf: NaN }, 'x.y.z', FIRST_PARTY), 'bad_params');
  await rej(h.setConnections({ asOf: NOW, credit: 'X' }, 'x.y.z', FIRST_PARTY), 'bad_params');
  assert.deepEqual(cx!.sources(), []);
});
test('without a connection store the connection methods answer unavailable to a trusted consumer', async () => {
  const store = new LayerStore(u, () => NOW, '0123456789abcdef');
  const raw = new Map<string, (p: unknown, c: string, ctx?: Ctx) => unknown>();
  registerHandlers({ handle: (_i, m, fn) => { raw.set(m, fn as any); } }, { store: () => store, universe: () => u });
  await assert.rejects(async () => raw.get('setConnections')!(setParams(), c, BUILT_IN), (e: any) => e.code === 'unavailable');
  await assert.rejects(async () => raw.get('clearConnections')!({}, c, BUILT_IN), (e: any) => e.code === 'unavailable');
});

test('route and distances follow the saved Zarzakh switch', async () => {
  const t = zz(), c1 = t.ids[0], c4 = t.ids[3];
  const saved = { avoid: [] as number[], throughZarzakh: false };
  const { h } = setup(t, undefined, async () => saved);
  assert.equal((await h.route({ from: c1, to: c4, type: 'gate' }, c)).jumps, 4, 'round Zarzakh');
  assert.equal((await h.distances({ from: c1, to: [c4] }, c)).distances[0].jumps, 4);
  saved.throughZarzakh = true;
  assert.equal((await h.route({ from: c1, to: c4, type: 'gate' }, c)).jumps, 3, 'through it');
  assert.equal((await h.distances({ from: c1, to: [c4] }, c)).distances[0].jumps, 3);
});

test('route and distances never enter a system on the saved avoid list, and the caller\'s own list still counts', async () => {
  const t = zz(), c1 = t.ids[0], c4 = t.ids[3];
  const { h } = setup(t, undefined, async () => ({ avoid: [t.ids[4]], throughZarzakh: true }));
  const r = await h.route({ from: c1, to: c4, type: 'gate' }, c);
  assert.equal(r.jumps, 3);
  assert.equal((await h.route({ from: c1, to: c4, type: 'gate', avoid: [t.ids[1]] }, c)).found, false);
  assert.equal((await h.route({ from: c1, to: t.ids[4], type: 'gate' }, c)).jumps, 1, 'an avoided destination is still the chosen one');
  assert.deepEqual((await h.distances({ from: c1, to: [t.ids[4], t.ids[5]] }, c)).distances.map((d: { jumps: number | null }) => d.jumps), [null, 5]);
});
