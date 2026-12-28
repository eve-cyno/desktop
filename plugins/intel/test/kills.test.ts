import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, type MapOutput, type OnDemand } from '../src/app/app.js';
import { nearestTo } from '../src/logic/distance.js';
import { attackersText, iskText, killsHead, readActivity, readKills, type KillsView } from '../src/logic/kills.js';
import type { MapMarker } from '../src/logic/markers.js';
import { MapWriter } from '../src/logic/mapwriter.js';
import { ChannelRegions } from '../src/logic/regions.js';
import { SystemState } from '../src/logic/state.js';
import { bundled, bundledShips } from './bundled.js';

const u = bundled();
const T0 = Date.parse('2026-11-01T12:45:00Z');
const G = u.byName.get('g95f-h')!, GID = u.ids[G], N = u.adj[u.adjStart[G]];
const ATTR = [{ name: 'zKillboard', url: 'https://zkillboard.com/', license: 'CC' }];
const LIST = { system: 'G95F-H', hours: 1, as_of: '2026-11-01T12:40:00Z', count: 2, kills: [
  { time: '2026-11-01T12:30:00Z', ship: 'Hurricane', value: 48_200_000, attackers: 6, url: 'https://zkillboard.com/kill/1/' },
  { time: '2026-11-01T12:10:00Z', ship: 'Capsule', value: 10_000, attackers: 1, url: 'https://zkillboard.com/kill/2/' },
] };
const hit = (data: unknown) => ({ ok: true as const, tool: 't', text: 'x', data, attribution: ATTR });

function rig(o: { tools?: string[]; answer?: OnDemand['call']; map?: OnDemand['map']; waypoint?: OnDemand['setWaypoint']; chars?: { id: number; label: string; system: number }[]; noDemand?: boolean } = {}) {
  const calls: { tool: string; arguments: Record<string, unknown> }[] = [], maps: [string, any][] = [], waypoints: unknown[] = [];
  const marks: MapMarker[] = [], removed: string[] = [];
  let all: (() => MapMarker[]) | null = null;
  const killsLayer: MapOutput = { put: m => { marks.push(m); }, remove: id => { removed.push(id); }, setAll: f => { all = f; }, state: () => 'ok' };
  const reports: MapMarker[] = [];
  const writer: MapOutput = { put: m => { reports.push(m); }, remove: () => undefined, setAll: () => undefined, state: () => 'ok' };
  let tools = 0;
  const demand: OnDemand = {
    tools: async () => { tools++; return (o.tools ?? ['get_recent_kills', 'get_system_activity']).map(name => ({ name })); },
    call: async p => { calls.push(p); return o.answer !== undefined ? o.answer(p) : hit(LIST); },
    map: async (m, p) => { maps.push([m, p]); return o.map !== undefined ? o.map(m, p) : { found: true, jumps: 1, legs: [{ id: u.ids[N] }, { id: GID }] }; },
    setWaypoint: async p => { waypoints.push(p); return o.waypoint !== undefined ? o.waypoint(p) : true; },
    characters: () => o.chars ?? [{ id: 90000001, label: 'Test Pilot Alpha', system: N }],
  };
  const app = new App({
    universe: u, ships: bundledShips(), state: new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => T0 }), writer, regions: new ChannelRegions(u),
    now: () => T0, saveRegions: () => undefined, detect: { local: false, dscan: false }, killsLayer, ...(o.noDemand === true ? {} : { demand }),
  });
  return { app, calls, maps, waypoints, marks, removed, reports, all: () => all, tools: () => tools };
}

test('a report asks nothing of the network and sets nothing in the game: only a click does', () => {
  const r = rig();
  r.app.intake('G95F-H +3 hurricane', { channel: 'I. Ftn Intel', speaker: 'Pilot1', at: T0 });
  r.app.tick();
  assert.equal(r.reports.length, 1);
  assert.deepEqual([r.tools(), r.calls.length, r.maps.length, r.waypoints.length], [0, 0, 0, 0]);
});
test('kills sends the system and nothing else', async () => {
  const r = rig();
  await r.app.kills(G);
  assert.deepEqual(r.calls, [{ tool: 'get_recent_kills', arguments: { system: 'G95F-H' } }]);
});
test('the list comes with attribution and no field the server might add', async () => {
  const r = rig({ answer: async () => hit({ ...LIST, kills: [{ ...LIST.kills[0], character_name: 'Pilot1', victim: { name: 'Pilot2' } }] }) });
  const v = await r.app.kills(G);
  assert.equal(v.state, 'ready');
  if (v.state !== 'ready') return;
  assert.deepEqual(Object.keys(v.kills[0]).sort(), ['attackers', 'ship', 'time', 'url', 'value']);
  assert.ok(!JSON.stringify(v).includes('Pilot'));
  assert.equal(v.attribution, 'Sources: zKillboard');
  assert.equal(v.sources, 'zKillboard · https://zkillboard.com/ · CC');
});
test('kills go on the kills sub-layer as a report: no dots, nothing added to the enemy count, and the first one creates it', async () => {
  const r = rig();
  await r.app.kills(G);
  const [m] = r.all()!();
  assert.deepEqual({ ...m }, { id: `k${GID}`, system: GID, kind: 'report', count: 0, label: '2 kills', at: T0, expiresAt: T0 + 3_600_000 });
  assert.equal(r.reports.length, 0, 'the reports layer does not change');
  await r.app.kills(G);
  assert.equal(r.marks.length, 1, 'the next one is a put');
});
test('a quiet hour takes the mark off and draws none', async () => {
  const empty = (): Promise<ReturnType<typeof hit>> => Promise.resolve(hit({ ...LIST, count: 0, kills: [] }));
  let quiet = false;
  const r = rig({ answer: () => (quiet ? empty() : Promise.resolve(hit(LIST))) });
  await r.app.kills(G);
  quiet = true;
  const v = await r.app.kills(G);
  assert.equal(v.state, 'empty');
  assert.deepEqual(r.removed, [`k${GID}`]);
  const fresh = rig({ answer: () => empty() });
  await fresh.app.kills(G);
  assert.deepEqual([fresh.all(), fresh.marks.length, fresh.removed.length], [null, 0, 0]);
});
test('without the tool it falls back to the hourly counters, says so, and draws nothing', async () => {
  const r = rig({ tools: ['get_system_activity'], answer: async () => hit({ systems: [{ system: 'G95F-H', system_id: GID, jumps: 41, ship_kills: 3, pod_kills: 2, npc_kills: 145 }], unresolved: [] }) });
  const v = await r.app.kills(G);
  assert.deepEqual(r.calls, [{ tool: 'get_system_activity', arguments: { systems: ['G95F-H'] } }]);
  assert.equal(v.state, 'hourly');
  assert.match(killsHead(v), /^Hourly counters, no kill list yet: 3 ships, 2 pods, 41 jumps in the last hour\.$/);
  assert.equal(r.all(), null);
});
test('quota is a normal state that names the wait', async () => {
  const r = rig({ answer: async () => ({ ok: false, reason: 'quota', message: 'm', retryAfterSec: 42 }) });
  const v = await r.app.kills(G);
  assert.deepEqual(v, { state: 'quota', retryAfterSec: 42 });
  assert.equal(killsHead(v), 'Out of free data calls for now. Try again in 42 s.');
  assert.equal(killsHead({ state: 'quota', retryAfterSec: null }), 'Out of free data calls for now. Try again later.');
});
test('any other reason shows the sentence of the host', async () => {
  const r = rig({ answer: async () => ({ ok: false, reason: 'key_required', message: 'This tool needs a data key.' }) });
  assert.deepEqual(await r.app.kills(G), { state: 'refused', message: 'This tool needs a data key.' });
});
test('a host refusal, a bad answer, a system outside the table and no service stay inside the block', async () => {
  const limit = rig({ answer: async () => { throw { code: 'rate_limited' }; } });
  assert.deepEqual(await limit.app.kills(G), { state: 'quota', retryAfterSec: null });
  for (const data of [null, 'x', [], {}, { kills: 'x' }]) assert.equal((await rig({ answer: async () => hit(data) }).app.kills(G)).state, 'refused', JSON.stringify(data));
  assert.equal((await rig({ answer: async () => { throw { code: 'unavailable' }; } }).app.kills(G)).state, 'refused');
  assert.equal((await rig().app.kills(-1)).state, 'refused');
  assert.equal((await rig({ noDemand: true }).app.kills(G)).state, 'refused');
});
test('hostile list entries are dropped, cut or left blank', () => {
  const v = readKills({ count: 'many', as_of: 'never', kills: [null, 7, {}, { ship: '' }, { ship: 'X'.repeat(500), value: -1, attackers: 1.5, time: 'x', url: 'javascript:alert(1)' }, { ship: 'Y', url: 'https://evil.example/kill/1/' }, { ship: 'Z', url: 'https://zkillboard.com/kill/123/?x=1' }] }, []);
  assert.equal(v?.state, 'ready');
  if (v?.state !== 'ready') return;
  assert.equal(v.kills.length, 3);
  assert.deepEqual(v.kills[0], { time: null, ship: 'X'.repeat(64), value: null, attackers: null, url: '' });
  assert.equal(v.kills[1].url, '');
  assert.equal(v.kills[2].url, '', 'the host would refuse it: no dead button');
  assert.equal(v.count, 3); assert.equal(v.asOf, null);
});
test('more than ten entries stop at ten, and the total stays', () => {
  const kills = Array.from({ length: 50 }, () => LIST.kills[0]);
  const v = readKills({ count: 50, kills }, ATTR)!;
  assert.equal(v.state === 'ready' && v.kills.length, 10);
  assert.equal(killsHead(v), 'Last hour: newest 10 of 50 kills');
});
test('activity with a missing counter is no answer', () => {
  assert.equal(readActivity({ systems: [{ jumps: 1, ship_kills: 2 }] }, []), null);
  assert.equal(readActivity({ systems: [] }, []), null);
});
test('the words of the block', () => {
  const ready: KillsView = { state: 'ready', asOf: Date.parse('2026-11-01T12:40:00Z'), count: 1, kills: [{ time: 1, ship: 'S', value: 1, attackers: 1, url: '' }], attribution: '', sources: '' };
  assert.equal(killsHead(ready), 'Last hour: 1 kill, as of 12:40 UTC');
  assert.equal(killsHead({ state: 'empty', asOf: null, attribution: '', sources: '' }), 'No kills here in the last hour.');
  assert.deepEqual([null, 950, 10_000, 48_200_000, 993_836_839, 1_200_000_000, 2_500_000_000_000].map(iskText), ['', '950', '10.0k', '48.2m', '993.8m', '1.2b', '2.5t']);
  assert.deepEqual([null, 1, 6].map(attackersText), ['', '1 attacker', '6 attackers']);
});

test('route uses the bridges, starts at the nearest selected character and draws in routes', async () => {
  const far = u.adj[u.adjStart[N]] === G ? u.adj[u.adjStart[N] + 1] : u.adj[u.adjStart[N]];
  const r = rig({ chars: [{ id: 1, label: 'Far', system: far }, { id: 2, label: 'Near', system: N }] });
  assert.equal(await r.app.route(G), 'Route on the map: 1 jump from Near.');
  assert.deepEqual(r.maps[0], ['route', { from: u.ids[N], to: GID, type: 'gate', useJumpBridges: true }]);
  assert.deepEqual(r.maps[1], ['setLayer', { layerId: 'routes', label: 'Route', routes: [{ id: 'route', type: 'gate', legs: [u.ids[N], GID], label: 'To G95F-H', expiresAt: T0 + 3_600_000 }] }]);
  assert.ok(!JSON.stringify(r.maps).includes('Near'), 'no character name reaches the map');
  assert.equal(r.calls.length, 0, 'the location goes to no data call');
});
test('route says why when it cannot draw', async () => {
  assert.match(await rig({ chars: [] }).app.route(G), /^No selected character is online/);
  const here = rig({ chars: [{ id: 1, label: 'Here', system: G }] });
  assert.equal(await here.app.route(G), 'Here is already in G95F-H.');
  assert.equal(here.maps.length, 0);
  assert.equal(await rig({ map: async () => ({ found: false, legs: [] }) }).app.route(G), 'No route from Test Pilot Alpha to G95F-H.');
  assert.equal(await rig({ map: async () => { throw { code: 'unavailable' }; } }).app.route(G), 'The map did not answer: no route drawn.');
  assert.equal(await rig({ map: async m => (m === 'route' ? { found: true, legs: [{ id: 1 }, { id: 2 }] } : { skippedCount: 1 }) }).app.route(G), 'The map did not answer: no route drawn.');
  assert.equal(await rig({ noDemand: true }).app.route(G), 'The map did not answer: no route drawn.');
});
test('a reference that gates cannot reach still gets the first item, and nothing to pick is null', () => {
  assert.equal(nearestTo(u, G, []), null);
  const a = { system: -1 }, b = { system: -2 };
  assert.equal(nearestTo(u, G, [a, b]), a);
});

test('waypoint sends the system id for that character and says so', async () => {
  const r = rig();
  assert.equal(await r.app.waypoint(G, 90000001), 'Waypoint set for Test Pilot Alpha: G95F-H.');
  assert.deepEqual(r.waypoints, [{ characterId: 90000001, destinationId: GID }]);
});
test('a click that came too late says to click again; a character without the scope points at re-authorization', async () => {
  const say = (code: string, message: string) => rig({ waypoint: async () => { throw { code, message }; } }).app.waypoint(G, 90000001);
  assert.equal(await say('not_permitted', 'no user gesture'), 'The click came too late. Click again.');
  assert.equal(await say('not_permitted', 'character 1 has not granted esi-ui.write_waypoint.v1; re-authorise it'), 'Test Pilot Alpha has not allowed waypoints. Re-authorise the character in Settings, Characters.');
  assert.equal(await say('not_permitted', 'ESI refused the waypoint; re-authorise the character'), 'Test Pilot Alpha has not allowed waypoints. Re-authorise the character in Settings, Characters.');
  assert.equal(await say('not_found', 'character'), 'Test Pilot Alpha is not selected for Intel any more.');
  assert.equal(await say('rate_limited', 'x'), 'ESI is busy. Try again in a minute.');
  assert.equal(await say('unavailable', 'x'), 'The waypoint was not set.');
  assert.equal(await rig({ noDemand: true }).app.waypoint(G, 1), 'The waypoint was not set.');
});

test('the writer keeps to its sub-layer', async () => {
  const sent: [string, any][] = [];
  const w = new MapWriter({ call: async (m, p) => { sent.push([m, p]); return { epoch: 'e', layerKnown: true }; }, schedule: fn => { fn(); }, flushMs: 1, layer: 'kills', label: 'Kills' });
  w.setAll(() => []);
  await new Promise(r => setImmediate(r));
  assert.equal(sent[0][1].layerId, 'kills'); assert.equal(sent[0][1].label, 'Kills');
});

test('iskText rounds first, then chooses the unit', () => {
  const cases: Array<[number, string]> = [
    [0, '0'], [950, '950'], [999.4, '999'], [999.5, '1.0k'], [999_949, '999.9k'], [999_950, '1.0m'], [999_999_999, '1.0b'],
    [999_949_999_999, '999.9b'], [999_950_000_000, '1.0t'], [1_234_000_000_000_000, '1234.0t'], [-999_999, '-1.0m'], [-950, '-950'],
  ];
  assert.deepEqual(cases.map(([v]) => iskText(v)), cases.map(([, s]) => s));
});
