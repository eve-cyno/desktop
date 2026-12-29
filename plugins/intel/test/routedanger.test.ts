import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AVOID_STATES } from '../src/logic/camps.js';
import { avoidList, dangerLayer, headText, hopNames, hopText, readLegs, routeDanger, systemText, type Leg } from '../src/logic/routedanger.js';
import type { GateRow, GatesNow } from '../src/logic/datasets.js';
import { bundled } from './bundled.js';

const u = bundled();
const id = (n: string): number => u.ids[u.byName.get(n.toLowerCase())!];
const gate = (over: Partial<GateRow> & { system_id: number; to_system_id: number }): GateRow => ({
  state: 'kills', ship_kills_60m: 1, ship_kills_120m: 1, pod_kills_60m: 0, pod_kills_120m: 0, structure_kills_60m: 0,
  first_kill: '2026-11-14T11:30:00Z', last_kill: '2026-11-14T11:50:00Z', groups: 1, attackers: [], no_alliance_kills: 0,
  dictor_hic: false, smartbomb: false, max_attackers: 3, ...over,
});
const snap = (gates: GateRow[], systems: GatesNow['systems'] = []): GatesNow => ({
  format: 'intel-gates-now', version: 1, generated_at: '2026-11-14T12:00:00Z', window_s: 7200, radius_m: 150000, credit: 'zKillboard; killmails are Fenris Creations game data (ESI)',
  feed: { newest_killmail_time: '2026-11-14T11:58:00Z', delay_p50_s: 240, delay_p90_s: 540, delay_samples: 400 }, gates, systems,
});
const A = id('Tama'), B = id('Sivala'), C = id('Jita'), D = id('Perimeter');
const legs = (...ids: number[]): Leg[] => ids.map(i => ({ id: i }));

test('bridge hop has no gate row: the flag sits on legs[i+1]', () => {
  const g = snap([gate({ system_id: B, to_system_id: C, state: 'likely_camp' }), gate({ system_id: C, to_system_id: B, state: 'fight' })]);
  const l = legs(A, B, C, D);
  l[2].bridge = true;   // the leg the bridge enters: hop 1 (B > C) is the bridge hop
  const r = routeDanger(l, g);
  assert.deepEqual(r.hops.map(h => h.bridge), [false, true, false]);
  assert.equal(r.hops[1].leaving, null);
  assert.equal(r.hops[1].arriving, null);
  assert.equal(r.hops[1].rank, 0);
  assert.equal(r.worst, null, 'the camped gates sit on the bridge hop only');
});

test('bridge flag on legs[i] only leaves hop i a gate hop', () => {
  const g = snap([gate({ system_id: B, to_system_id: C, state: 'likely_camp' })]);
  const l = legs(A, B, C, D);
  l[1].bridge = true;   // hop 0 (A > B) is the bridge hop; hop 1 (B > C) is a gate hop
  const r = routeDanger(l, g);
  assert.equal(r.hops[1].bridge, false);
  assert.equal(r.hops[1].leaving?.state, 'likely_camp');
  assert.equal(r.hops[0].bridge, true);
  assert.equal(r.worst, r.hops[1]);
});

test('both gate ends joined: the leaving gate in legs[i], the arriving gate in legs[i+1], the worse one ranks the hop', () => {
  const g = snap([gate({ system_id: A, to_system_id: B, state: 'kills' }), gate({ system_id: B, to_system_id: A, state: 'likely_camp' }), gate({ system_id: A, to_system_id: C, state: 'fight' })]);
  const h = routeDanger(legs(A, B), g).hops[0];
  assert.equal(h.leaving?.state, 'kills');
  assert.equal(h.arriving?.state, 'likely_camp');
  assert.equal(h.rank, 3);
  assert.equal(h.from, A); assert.equal(h.to, B);
});

test('worst hop by rank then ship kills; a hop with no gate state is never the worst', () => {
  const g = snap([
    gate({ system_id: A, to_system_id: B, state: 'likely_camp', ship_kills_60m: 3 }),
    gate({ system_id: B, to_system_id: C, state: 'likely_camp', ship_kills_60m: 7 }),
    gate({ system_id: C, to_system_id: D, state: 'gank', ship_kills_60m: 40 }),
  ]);
  const r = routeDanger(legs(A, B, C, D), g);
  assert.equal(r.worst?.index, 1, 'same rank: more ship kills wins; a lower rank never does');
  assert.equal(routeDanger(legs(A, B), snap([])).worst, null);
});

test('an unknown state ranks 0 and a malformed row is skipped', () => {
  const bad = { ...gate({ system_id: A, to_system_id: B }), attackers: 'x' } as unknown as GateRow;
  const r = routeDanger(legs(A, B, C), snap([bad, gate({ system_id: B, to_system_id: C, state: 'mystery' })]));
  assert.deepEqual(r.hops.map(h => h.rank), [0, 0]);
  assert.equal(r.worst, null);
});

test('the system part is the system arrived in', () => {
  const g = snap([], [{ system_id: B, ship_kills_60m: 4, pod_kills_60m: 2, ship_kills_120m: 4, last_kill: '2026-11-14T11:50:00Z' }, { system_id: C, ship_kills_60m: 1, pod_kills_60m: 0, ship_kills_120m: 1, last_kill: '2026-11-14T11:50:00Z' }]);
  const hops = routeDanger(legs(A, B, C, D), g).hops;
  assert.deepEqual(hops.map(systemText), ['4 ships, 2 pods', '1 ship', 'none']);
});

test('avoid list capped at 256 worst, worst first, the cut counted', () => {
  const gates: GateRow[] = [];
  for (let i = 0; i < 300; i++) gates.push(gate({ system_id: 1000 + i, to_system_id: 1, state: i < 20 ? 'likely_camp' : 'gank', ship_kills_60m: i }));
  gates.push(gate({ system_id: 5000, to_system_id: 1, state: 'kills', ship_kills_60m: 99 }));
  const r = avoidList(snap(gates), DEFAULT_AVOID_STATES);
  assert.equal(r.ids.length, 256);
  assert.equal(r.cut, 300 - 256, 'the `kills` system is never counted: it is below the threshold');
  assert.equal(r.ids[0], 1019, 'likely camps first, most kills first');
  assert.ok(!r.ids.includes(5000));
  assert.ok(r.ids.slice(0, 20).every(x => x >= 1000 && x < 1020));
  assert.ok(!r.ids.includes(1000 + 20), 'the weakest gank gates (1 kill..) fall off the end');
});

test('avoid list: one entry per system and the route ends stay out', () => {
  const g = snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp' }), gate({ system_id: A, to_system_id: C, state: 'fight' }), gate({ system_id: B, to_system_id: A, state: 'gank' })]);
  assert.deepEqual(avoidList(g, DEFAULT_AVOID_STATES).ids, [A, B]);
  assert.deepEqual(avoidList(g, DEFAULT_AVOID_STATES, [A]).ids, [B]);
  assert.deepEqual(avoidList(g, ['likely_camp']).ids, [A], 'only the checked states count');
  assert.deepEqual(avoidList(g, ['gank']).ids, [B]);
  assert.deepEqual(avoidList(g, []).ids, [], 'no state checked: nothing is avoided');
  assert.deepEqual(avoidList(g, ['possible_camp']).ids, [], 'possible_camp is unknown');
  assert.deepEqual(avoidList(snap([gate({ system_id: A, to_system_id: B, state: 'kills' })]), ['kills']).ids, [A], 'kills counts when it is checked');
});

test('readLegs: a route, no route, and nonsense', () => {
  assert.equal(readLegs({ found: false, legs: [] }), null);
  assert.deepEqual(readLegs({ found: true, jumps: 0, legs: [{ id: A }] })?.map(l => l.id), [A], 'From equal to To: one leg, zero jumps');
  assert.equal(readLegs({ found: true, legs: [] }), null);
  assert.equal(readLegs({ found: true, legs: [{ id: A }, { id: 'x' }] }), null);
  assert.equal(readLegs(null), null);
  assert.deepEqual(readLegs({ found: true, jumps: 1, legs: [{ id: A, name: 'Tama' }, { id: B, bridge: true }] })?.map(l => [l.id, l.bridge]), [[A, false], [B, true]]);
});

test('head sentence and the worst hop sentence are the data tool wording', () => {
  const g = snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp', ship_kills_60m: 4, ship_kills_120m: 4, attackers: [{ alliance_id: 2001, name: 'Example Alliance 1', kills: 4 }] })]);
  const l = legs(A, B, C); l[2].bridge = true;
  const r = routeDanger(l, g), n = hopNames(u, l);
  assert.equal(headText(l, r, n, 7200), '2 jumps, 1 by jump bridge. Worst hop 1: Tama > Sivala, Likely camp.');
  assert.match(hopText(r.worst!, g, n)!, /^Tama > Sivala gate in Tama \(-?\d\.\d (high|low|null)-sec\): 4 ship kills in the last 30 min, by Example Alliance 1 \(4\)\. Likely camp\.$/);
  assert.match(headText(legs(A, B), routeDanger(legs(A, B), snap([])), n, 7200), /^1 jump\. No gate kills/);
});

test('the empty route head names the file window_s: 2 hours at 7200, 90 min at 5400', () => {
  const l = legs(A, B), n = hopNames(u, l), r = routeDanger(l, snap([]));
  assert.equal(headText(l, r, n, 7200), '1 jump. No gate kills on this route in the last 2 hours.');
  assert.equal(headText(l, r, n, 5400), '1 jump. No gate kills on this route in the last 90 min.');
});

test('the layer draws the route and one marker per camped system, expiry renewed from now', () => {
  const g = snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp' }), gate({ system_id: C, to_system_id: B, state: 'gank' })]);
  const l = legs(A, B, C), r = routeDanger(l, g), n = hopNames(u, l);
  const x = dangerLayer(l, r, g, n, 1_000_000), y = dangerLayer(l, r, g, n, 1_060_000);
  assert.deepEqual(x.routes.map(q => [q.id, q.type, q.legs, q.expiresAt]), [['danger', 'gate', [A, B, C], 1_120_000]]);
  assert.deepEqual(x.markers.map(m => [m.system, m.kind, m.label]), [[A, 'info', 'worst hop'], [C, 'info', 'hop 2']]);
  assert.equal(y.markers[0].expiresAt, 1_180_000);
  assert.ok(x.markers.every(m => (m.text ?? '').length <= 200));
});

test('the route label stays within the Map limit of 40 characters', () => {
  const l: Leg[] = [{ id: 99000001, name: 'A'.repeat(30) }, { id: 99000002, name: 'B'.repeat(30) }];
  const g = snap([]), r = routeDanger(l, g);
  const x = dangerLayer(l, r, g, hopNames(u, l), 1_000_000);
  assert.equal(x.routes[0].label!.length, 40);
});

test('a one-leg route has no hops, says 0 jumps and sends no route to the Map', () => {
  const l = legs(A), g = snap([]), r = routeDanger(l, g), n = hopNames(u, l);
  assert.deepEqual(r.hops, []);
  assert.equal(headText(l, r, n, 7200), '0 jumps. No gate kills on this route in the last 2 hours.');
  assert.deepEqual(dangerLayer(l, r, g, n, 1_000_000).routes, []);
});

test('a marker text over 200 characters ends with an ellipsis within 200, never a silent cut', () => {
  const g = snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp', attackers: [{ alliance_id: 1, name: 'x'.repeat(300), kills: 3 }] })]);
  const l = legs(A, B), r = routeDanger(l, g), n = hopNames(u, l);
  const m = dangerLayer(l, r, g, n, 0).markers[0].text!;
  assert.equal(m.length, 200);
  assert.ok(m.endsWith('…'));
});

test('a route marker\'s `at` is the last kill of its gate, never later than now; the expiry is counted from now', () => {
  const now = Date.parse('2026-11-14T12:03:00Z');
  const at = (last_kill: string) => {
    const g = snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp', last_kill })]);
    const l = legs(A, B);
    return dangerLayer(l, routeDanger(l, g), g, hopNames(u, l), now).markers[0];
  };
  assert.equal(at('2026-11-14T11:13:00Z').at, Date.parse('2026-11-14T11:13:00Z'));
  assert.equal(at('2026-11-14T12:30:00Z').at, now);
  assert.equal(at('2026-11-14T11:13:00Z').expiresAt, now + 120_000);
});
