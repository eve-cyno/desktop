// The connection push to the Map (contract 1.3.0): what goes out, when, and what never does. A fake Map port stands in for the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConnPusher, buildConnections, policyFrom, CREDIT } from '../src/logic/connpush.js';
import { parseSnapshot } from '../src/logic/connections.js';
import { supportsConnections } from '../src/logic/mapservice.js';
import { answer, raw, ROWS, T0 } from './fixtures.js';

const snap = (rows: unknown[] = ROWS) => parseSnapshot((answer(rows) as { data: unknown }).data, T0)!;
interface Call { method: string; params: any }
function rig(version: string | null = '1.3.0') {
  const r = { version: version === null ? undefined : version, calls: [] as Call[], fail: null as unknown, now: T0 + 5000 };
  const p = new ConnPusher({
    version: async () => r.version,
    call: async (method, params) => { r.calls.push({ method, params }); if (r.fail !== null) throw r.fail; return {}; },
  }, () => r.now);
  return { r, p };
}

test('supportsConnections: 1.3.0 and newer inside major 1', () => {
  assert.equal(supportsConnections('1.3.0'), true);
  assert.equal(supportsConnections('1.4.2'), true);
  assert.equal(supportsConnections('1.2.0'), false);
  assert.equal(supportsConnections('2.3.0'), false);
  assert.equal(supportsConnections(undefined), false);
  assert.equal(supportsConnections('junk'), false);
});

test('Map 1.2 gets markers and no setConnections', async () => {
  const { r, p } = rig('1.2.0');
  await p.sync(snap(), {});
  await p.sync(snap(), { propose: false });
  assert.deepEqual(r.calls, [], 'a 1.2 Map is not called by the push at all (the markers are the page toggle)');
  const none = rig(null);
  await none.p.sync(snap(), {});
  assert.deepEqual(none.r.calls, []);
});

test('Map 1.3 gets setConnections with asOf, credit and the settings as policy', async () => {
  const { r, p } = rig();
  const s = snap();
  await p.sync(s, { propose: true, minSaving: 8, allowEol: true, shipSize: 'xlarge' });
  assert.equal(r.calls.length, 1);
  const c = r.calls[0]!;
  assert.equal(c.method, 'setConnections');
  assert.equal(c.params.asOf, s.asOf);
  assert.equal(c.params.credit, CREDIT);
  assert.equal(CREDIT, 'Thera and Turnur data: EvE-Scout / Signal Cartel', 'the approved credit string (board map-connections-2026-12-19)');
  assert.ok(CREDIT.length >= 1 && CREDIT.length <= 80);
  assert.deepEqual(c.params.policy, { propose: true, maxShip: 'xlarge', allowEol: true, minSaving: 8, penalty: 1, minutesPerJump: 1, bufferMin: 30 });
  const perimeter = c.params.connections.find((x: any) => x.system === 30000144);
  assert.deepEqual(perimeter, { id: 'thera-ABC-123', hub: 'thera', system: 30000144, sigHub: 'ABC-123', sigExit: 'KQP-138', maxShip: 'xlarge', eol: false, expiresAt: T0 + 18 * 3_600_000 });
  assert.equal(c.params.connections.find((x: any) => x.system === 30002813).eol, true, 'under 4 hours is end of life');
  assert.equal(c.params.connections.find((x: any) => x.system === 30002000).hub, 'turnur');
});

test('the policy defaults and out-of-range settings never reach the Map as bad values', () => {
  assert.deepEqual(policyFrom({}), { propose: true, maxShip: 'large', allowEol: false, minSaving: 5, penalty: 1, minutesPerJump: 1, bufferMin: 30 });
  assert.equal(policyFrom({ minSaving: 0 }).minSaving, 5);
  assert.equal(policyFrom({ minSaving: 51 }).minSaving, 5);
  assert.equal(policyFrom({ minSaving: 2.5 }).minSaving, 5);
  assert.equal(policyFrom({ minSaving: 50 }).minSaving, 50);
  assert.equal(policyFrom({ shipSize: 'huge' }).maxShip, 'large');
  assert.equal(policyFrom({ propose: 'no' }).propose, true);
});

test('J-space exits are not pushed', async () => {
  const { r, p } = rig();
  await p.sync(snap(), {});
  const systems = r.calls[0]!.params.connections.map((c: any) => c.system);
  assert.equal(systems.length, 4);
  assert.ok(!systems.includes(31000005), 'the C5 exit stays out');
});

test('expired exits, unknown ship classes and duplicates are left out; at most 200 go', () => {
  const out = buildConnections(snap([
    raw({ system: 'A', id: 30000001, leftMs: 5 * 3_600_000 }),
    raw({ system: 'A', id: 30000001, leftMs: 5 * 3_600_000 }),
    raw({ system: 'Gone', id: 30000002, leftMs: -1000, hubSig: 'GON-111' }),
    raw({ system: 'Odd', id: 30000003, leftMs: 5 * 3_600_000, size: 'weird', hubSig: 'ODD-111' }),
  ]).connections, T0);
  assert.deepEqual(out.map(c => c.system), [30000001]);
  const many = Array.from({ length: 250 }, (_, i) => raw({ system: `S${i}`, id: 30000100 + i, leftMs: 5 * 3_600_000, hubSig: `H${i}` }));
  assert.equal(buildConnections(snap(many).connections.length === 250 ? snap(many).connections : [], T0).length, 200);
});

test('switching propose off sends clearConnections once', async () => {
  const { r, p } = rig();
  await p.sync(snap(), { propose: true });
  await p.sync(snap(), { propose: false });
  await p.sync(snap(), { propose: false });
  await p.sync(snap(), { propose: false });
  assert.deepEqual(r.calls.map(c => c.method), ['setConnections', 'clearConnections']);
  assert.deepEqual(r.calls[1]!.params, {});
  await p.sync(snap(), { propose: true });
  await p.sync(snap(), { propose: false });
  assert.deepEqual(r.calls.map(c => c.method), ['setConnections', 'clearConnections', 'setConnections', 'clearConnections'], 'a push in between re-arms the clear');
});

test('a settings change re-sends the last copy without a new refresh', async () => {
  const { r, p } = rig();
  await p.sync(snap(), { minSaving: 5 });
  await p.settings({ minSaving: 9 });
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[1]!.params.policy.minSaving, 9);
  const empty = rig();
  await empty.p.settings({ minSaving: 9 });
  assert.deepEqual(empty.r.calls, [], 'nothing loaded yet: nothing to push');
});

test('a refused push (bad_params) keeps the view working and logs no data', async () => {
  const logs: unknown[][] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const k of Object.keys(saved) as (keyof typeof saved)[]) console[k] = (...a: unknown[]) => { logs.push(a); };
  try {
    const { r, p } = rig();
    r.fail = { code: 'bad_params', message: 'connections are accepted only from built-in or first-party plugins' };
    await p.sync(snap(), {});
    await p.sync(snap(), { propose: false });
    r.fail = null;
    await p.sync(snap(), {});
    assert.equal(r.calls.filter(c => c.method === 'setConnections').length, 2, 'the next refresh pushes again, nothing is blocked for good');
  } finally { Object.assign(console, saved); }
  assert.deepEqual(logs, []);
});

test('the push carries no character id and no location', async () => {
  const { r, p } = rig();
  await p.sync(snap(), { propose: true, characterId: 90000001, location: 30000142, solar_system_id: 30000142, minSaving: 5 });
  const params = r.calls[0]!.params;
  assert.deepEqual(Object.keys(params).sort(), ['asOf', 'connections', 'credit', 'policy']);
  assert.deepEqual(Object.keys(params.policy).sort(), ['allowEol', 'bufferMin', 'maxShip', 'minSaving', 'minutesPerJump', 'penalty', 'propose']);
  for (const c of params.connections) assert.deepEqual(Object.keys(c).filter(k => !['id', 'hub', 'system', 'sigHub', 'sigExit', 'maxShip', 'eol', 'expiresAt'].includes(k)), []);
  const text = JSON.stringify(params);
  assert.ok(!/90000001|character|location|30000142/i.test(text));
});

// ---- the view pushes after a refresh, and holds no location in the push
import { doc, type El } from './fakedom.js';
import { fakeClock, flush } from './fixtures.js';
(globalThis as any).document = doc;
const { createView } = await import('../src/pages/mainview.js');
const { footer } = await import('../src/pages/legal.js');

test('the view pushes once per refresh and with the location on the push stays free of it', async () => {
  const clock = fakeClock();
  const calls: Call[] = [];
  const root = doc.createElement('div'); root.append(footer() as unknown as El);
  const v = createView(root as unknown as HTMLElement, {
    clock, dataCall: async () => answer() as any, route: async () => ({ found: true, jumps: 3, legs: [] }), mapSystem: async n => n,
    settings: async () => ({ propose: true, minSaving: 7 }), onSettings: () => undefined,
    location: { granted: async () => true, firstCharacter: async () => 90000001, get: async () => ({ solar_system_id: 30000142 }) },
    mapVersion: async () => '1.3.0', mapSet: async () => undefined, mapClear: async () => undefined,
    mapCall: async (method, params) => { calls.push({ method, params }); return {}; },
    copy: () => true, visible: () => true, onVisibility: () => undefined,
  }, () => undefined);
  await v.ready; await flush();
  assert.deepEqual(calls.map(c => c.method), ['setConnections']);
  assert.equal(calls[0]!.params.policy.minSaving, 7);
  assert.ok(!/90000001|30000142|character|location/i.test(JSON.stringify(calls[0]!.params)));
  v.dispose();
});
