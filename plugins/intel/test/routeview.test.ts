import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, type El } from './fakedom.js';
import { bundled } from './bundled.js';
import type { DatasetView, GateRow, GateState, GatesNow } from '../src/logic/datasets.js';
import { DEFAULT_AVOID_STATES } from '../src/logic/camps.js';
import type { MapMarker, MapRoute } from '../src/logic/markers.js';
import type { Reference } from '../src/logic/location.js';

(globalThis as any).document = doc;
const { mountRoute } = await import('../src/pages/routeview.js');

const u = bundled();
const idx = (n: string): number => u.byName.get(n.toLowerCase())!;
const id = (n: string): number => u.ids[idx(n)];
const NOW = Date.parse('2026-11-14T12:03:00Z');
const gate = (over: Partial<GateRow> & { system_id: number; to_system_id: number }): GateRow => ({
  state: 'kills', ship_kills_60m: 1, ship_kills_120m: 1, pod_kills_60m: 0, pod_kills_120m: 0, structure_kills_60m: 0,
  first_kill: '2026-11-14T11:30:00Z', last_kill: '2026-11-14T11:50:00Z', groups: 1, attackers: [], no_alliance_kills: 0,
  dictor_hic: false, smartbomb: false, max_attackers: 3, ...over,
});
const snap = (gates: GateRow[], systems: GatesNow['systems'] = []): GatesNow => ({
  format: 'intel-gates-now', version: 1, generated_at: '2026-11-14T12:00:00Z', window_s: 7200, radius_m: 150000, credit: 'zKillboard; killmails are Fenris Creations game data (ESI)',
  feed: { newest_killmail_time: '2026-11-14T11:58:00Z', delay_p50_s: 240, delay_p90_s: 540, delay_samples: 400 }, gates, systems,
});
const ok = (data: GatesNow): DatasetView<GatesNow> => ({ kind: 'ok', data, ageSec: 180, stale: false, feedBehind: false });
const GATES = snap(
  [gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'likely_camp', ship_kills_60m: 4, ship_kills_120m: 4, pod_kills_60m: 2, pod_kills_120m: 2, attackers: [{ alliance_id: 2001, name: 'Example Alliance 1', kills: 4 }] }),
    gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'gank', ship_kills_60m: 2, ship_kills_120m: 2 })],
  [{ system_id: id('Sivala'), ship_kills_60m: 4, pod_kills_60m: 2, ship_kills_120m: 4, last_kill: '2026-11-14T11:50:00Z' }],
);
const LEGS = [{ id: id('Tama') }, { id: id('Sivala') }, { id: id('Jita') }, { id: id('Perimeter') }];
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function rig(over: { gates?: DatasetView<GatesNow> | null; layer?: 'none' | 'ok' | 'missing'; answer?: (p: any) => unknown; avoidStates?: GateState[]; mapOn?: boolean } = {}) {
  const refs: Reference[] = [];
  const wants: [string, boolean][] = [];
  const state = { gates: over.gates === undefined ? ok(GATES) : over.gates, layer: over.layer ?? 'ok', now: NOW };
  const listeners: (() => void)[] = [];
  const sets: { markers: MapMarker[]; routes: MapRoute[] }[] = []; let clears = 0, wakes = 0;
  const calls: any[] = [];
  const saved: GateState[][] = [];
  const savedMap: boolean[] = [];
  const answer = over.answer ?? (() => ({ found: true, jumps: 3, legs: LEGS }));
  const parent = doc.createElement('div') as unknown as HTMLElement;
  const view = mountRoute(parent, {
    ctl: { want: (v, on) => { wants.push([v, on]); }, gatesNow: () => state.gates, onChange: f => { listeners.push(f); } },
    u, now: () => state.now, origins: () => refs,
    route: async p => { calls.push(p); return answer(p); },
    avoidStates: over.avoidStates ?? [...DEFAULT_AVOID_STATES], saveAvoidStates: v => { saved.push([...v]); },
    mapOn: over.mapOn ?? false, saveMapOn: on => { savedMap.push(on); },
    layer: state.layer === 'none' ? null : { set: (markers, routes) => { sets.push({ markers, routes }); }, clear: () => { clears++; }, wake: () => { wakes++; }, state: () => (state.layer === 'missing' ? 'missing' : 'ok') },
  });
  const body = (): El => (parent as unknown as El).kids[0];
  const q = (hook: string): El[] => body().querySelectorAll(`[data-t="${hook}"]`);
  const check = async (from = 'Tama', to = 'Perimeter'): Promise<void> => {
    q('route-from')[0].value = from; q('route-to')[0].value = to;
    q('route-form')[0].fire('submit'); await settle();
  };
  return { view, wants, refs, state, sets, calls, saved, savedMap, wakes: () => wakes, clears: () => clears, body, q, check, fire: () => { for (const f of listeners) f(); } };
}

test('open(true) asks for the route data and open(false) lets it go; idle shows the form and the hint, nothing asked of the Map', () => {
  const r = rig();
  r.view.open(true); r.view.refresh();
  assert.deepEqual(r.wants, [['route', true]]);
  r.view.open(false);
  assert.deepEqual(r.wants.at(-1), ['route', false]);
  assert.equal(r.body().getAttribute('data-state'), 'idle');
  assert.equal(r.q('route-state')[0].textContent, 'Route danger' + 'Each hop is checked against the gate kills of the last 2 hours.');
  assert.equal(r.calls.length, 0, 'nothing is asked before Check route');
  for (const h of ['route-form', 'route-from', 'route-to', 'route-bridges', 'route-avoid', 'route-avoid-states', 'route-go', 'route-map']) assert.equal(r.q(h).length, 1, h);
  assert.equal(r.q('route-map')[0].getAttribute('aria-checked'), 'false');
});

test('Check route asks the Map for a gate route with the bridge switch, and shows the hops with the worst one named', async () => {
  const r = rig();
  r.view.refresh();
  await r.check();
  assert.deepEqual(r.calls, [{ from: 'Tama', to: 'Perimeter', type: 'gate', useJumpBridges: true }]);
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  assert.equal(r.q('route-head')[0].textContent, '3 jumps. Worst hop 1: Tama > Sivala, Likely camp.');
  const hops = r.q('route-hop');
  assert.equal(hops.length, 3);
  assert.equal(hops[0].getAttribute('data-worst'), '1');
  assert.equal(hops[1].getAttribute('data-worst'), null);
  assert.match(r.q('route-text')[0].textContent, /^Tama > Sivala gate in Tama \(.*\): 4 ship kills and 2 pods in the last \d+ min, by Example Alliance 1 \(4\)\. Likely camp\.$/);
  assert.equal(r.q('route-text').length, 1, 'only the worst hop shows its sentence');
  assert.ok(hops[0].textContent.includes('4 ships, 2 pods'));
  assert.ok(hops[2].textContent.includes('Gank pattern (high-sec)'));
  assert.equal(r.q('foot').length, 1);
  assert.equal(r.q('foot-credit')[0].textContent, GATES.credit);
  r.q('route-bridges')[0].checked = false; r.q('route-bridges')[0].fire('change');
  await r.check();
  assert.equal(r.calls.at(-1)!.useJumpBridges, false);
});

test('a bridge hop is marked, says "jump bridge, no gate" and shows no gate state', async () => {
  const legs = [{ id: id('Tama') }, { id: id('Sivala') }, { id: id('Jita'), bridge: true }, { id: id('Perimeter') }];
  const r = rig({ answer: () => ({ found: true, jumps: 3, legs }) });
  r.view.refresh();
  await r.check();
  const hop = r.q('route-hop')[1];
  assert.equal(hop.getAttribute('data-bridge'), '1');
  assert.ok(hop.textContent.includes('jump bridge, no gate'));
  assert.equal(hop.all().filter(k => k.hasClass('in-state')).length, 0);
  assert.equal(r.q('route-head')[0].textContent, '3 jumps, 1 by jump bridge. Worst hop 1: Tama > Sivala, Likely camp.');
});

test('route not found: a message instead of the rows', async () => {
  const r = rig({ answer: () => ({ found: false, jumps: 0, legs: [] }) });
  r.view.refresh();
  await r.check('Tama', 'Jita');
  assert.equal(r.body().getAttribute('data-state'), 'not_found');
  assert.equal(r.q('route-state')[0].textContent, 'No route foundThe map found no route from Tama to Jita with these settings.');
  assert.equal(r.q('route-hop').length, 0);
});

test('the Map cannot be asked: one message, the form stays', async () => {
  const r = rig({ answer: () => { throw { code: 'not_permitted' }; } });
  r.view.refresh();
  await r.check();
  assert.equal(r.body().getAttribute('data-state'), 'unavailable');
  assert.equal(r.q('route-form').length, 1);
  assert.equal(r.q('route-hop').length, 0);
});

test('map missing keeps list: the switch is disabled and the banner says why, the hops stay', async () => {
  for (const layer of ['missing', 'none'] as const) {
    const r = rig({ layer });
    r.view.refresh();
    await r.check();
    assert.equal(r.q('route-hop').length, 3);
    assert.ok(r.q('route-map')[0].hasAttribute('disabled'));
    const b = r.q('route-banner')[0];
    assert.equal(b.getAttribute('data-state'), 'info');
    assert.equal(b.textContent, 'The Map plugin is missing or off, so nothing is drawn on the map. The list keeps working.');
    r.q('route-map')[0].fire('click');
    assert.equal(r.sets.length, 0);
  }
});

test('route drawn on the map with hop markers, expiresAt renewed on each refresh; off clears the layer', async () => {
  const r = rig();
  r.view.refresh();
  await r.check();
  assert.equal(r.sets.length, 0, 'off by default');
  r.q('route-map')[0].fire('click');
  assert.deepEqual(r.wants.at(-1), ['mapRoute', true]);
  assert.equal(r.q('route-map')[0].getAttribute('aria-checked'), 'true');
  assert.equal(r.sets.length, 1);
  assert.deepEqual(r.sets[0].routes.map(x => [x.id, x.type, x.legs, x.expiresAt]), [['danger', 'gate', LEGS.map(l => l.id), NOW + 120_000]]);
  assert.deepEqual(r.sets[0].markers.map(m => [m.system, m.kind, m.label, m.expiresAt]), [[id('Tama'), 'info', 'worst hop', NOW + 120_000], [id('Jita'), 'info', 'hop 3', NOW + 120_000]]);
  r.state.now = NOW + 60_000;
  r.fire();
  assert.equal(r.sets.length, 2);
  assert.equal(r.sets[1].routes[0].expiresAt, NOW + 180_000);
  assert.equal(r.sets[1].markers[0].expiresAt, NOW + 180_000);
  r.q('route-map')[0].fire('click');
  assert.deepEqual(r.wants.at(-1), ['mapRoute', false]);
  assert.equal(r.clears(), 1);
  r.fire();
  assert.equal(r.sets.length, 2, 'off again: nothing more is drawn');
});

test('a Map that goes missing while the switch is on ends the map request and keeps the hops', async () => {
  const r = rig();
  r.view.refresh();
  await r.check();
  r.q('route-map')[0].fire('click');
  r.state.layer = 'missing';
  r.fire();
  assert.deepEqual(r.wants.at(-1), ['mapRoute', false]);
  assert.equal(r.clears(), 1);
  assert.equal(r.q('route-hop').length, 3);
});

test('a remembered switch: nothing asked of the Map data until there is a route answer, then the drawing without a click', async () => {
  const r = rig({ mapOn: true });
  r.view.open(false); r.view.refresh();
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapRoute'), []);
  assert.equal(r.sets.length, 0);
  r.view.open(true); r.view.refresh();
  assert.equal(r.q('route-map')[0].getAttribute('aria-checked'), 'true');
  await r.check();
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapRoute'), [['mapRoute', true]]);
  assert.equal(r.sets.length, 1);
  assert.deepEqual(r.savedMap, [], 'only a click writes');
  r.q('route-map')[0].fire('click');
  assert.deepEqual(r.savedMap, [false]);
  assert.deepEqual(r.wants.at(-1), ['mapRoute', false]);
});

test('a remembered switch and a missing Map: unchecked and disabled, nothing fetched or written; drawn again when the Map answers', async () => {
  const r = rig({ mapOn: true, layer: 'missing' });
  r.view.refresh();
  await r.check();
  const sw = (): El => r.q('route-map')[0];
  assert.equal(sw().getAttribute('aria-checked'), 'false');
  assert.ok(sw().hasAttribute('disabled'));
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapRoute'), []);
  sw().fire('click');
  assert.deepEqual(r.savedMap, []);
  assert.equal(r.sets.length + r.clears(), 0);
  r.state.layer = 'ok'; r.fire();
  assert.equal(sw().getAttribute('aria-checked'), 'true');
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapRoute'), [['mapRoute', true]]);
  assert.equal(r.sets.length, 1);
});

test('Avoid camped systems sends the camped systems, not the route ends, and the cap banner says what was left out', async () => {
  const many: GateRow[] = [];
  for (let i = 0; i < 300; i++) many.push(gate({ system_id: 40000 + i, to_system_id: 1, state: 'gank', ship_kills_60m: 2 }));
  const r = rig({ gates: ok(snap([...GATES.gates, ...many], GATES.systems)) });
  r.view.refresh();
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  await r.check();
  const sent = r.calls[0];
  assert.equal(sent.avoid.length, 256);
  assert.ok(!sent.avoid.includes(id('Tama')) && !sent.avoid.includes(id('Perimeter')), 'the route ends stay out: the Map answers not found otherwise');
  const b = r.q('route-banner')[0];
  assert.equal(b.getAttribute('data-state'), 'cut');
  assert.equal(b.textContent, 'Avoiding the 256 worst camped systems; 45 more are not avoided.');
  r.q('route-avoid')[0].checked = false; r.q('route-avoid')[0].fire('change');
  await r.check();
  assert.equal('avoid' in r.calls[1], false);
  assert.equal(r.q('route-banner').length, 0);
});

test('the gates file states: loading, newer, not published', async () => {
  for (const [gates, state] of [[null, 'loading'], [{ kind: 'newer' }, 'newer'], [{ kind: 'not_published' }, 'not_published'], [{ kind: 'unavailable' }, 'unavailable']] as const) {
    const r = rig({ gates: gates as DatasetView<GatesNow> | null });
    r.view.refresh();
    await r.check();
    assert.equal(r.body().getAttribute('data-state'), state);
    assert.equal(r.q('route-hop').length, 0);
    assert.equal(r.q('route-state').length, 1);
  }
});

test('system names from the Map or the file are text, never markup', async () => {
  const evil = '<b>x</b>\u0007';
  const legs = [{ id: 99000001, name: evil }, { id: id('Sivala') }];
  const r = rig({ answer: () => ({ found: true, jumps: 1, legs }) });
  r.view.refresh();
  await r.check('Tama', evil);
  const hop = r.q('route-hop')[0];
  assert.ok(hop.textContent.includes(evil));
  assert.equal(hop.all().filter(k => k.tag === 'b').length, 0);
});

test('a file this reader cannot read keeps the form, says so once, and takes the drawing off the map', async () => {
  const r = rig();
  r.view.refresh();
  await r.check();
  r.q('route-map')[0].fire('click');
  const warns: unknown[][] = []; const was = console.warn; console.warn = (...a: unknown[]) => { warns.push(a); };
  try { r.state.gates = ok({ ...GATES, generated_at: 'not a date' }); r.fire(); } finally { console.warn = was; }
  assert.equal(r.body().getAttribute('data-state'), 'unavailable');
  assert.equal(warns.length, 1);
  assert.equal(r.clears(), 1);
  assert.equal(r.q('route-form').length, 1);
});

test('a second Check route supersedes a slow first one', async () => {
  const waits: ((v: unknown) => void)[] = [];
  const parent = doc.createElement('div') as unknown as HTMLElement;
  const view = mountRoute(parent, {
    ctl: { want: () => undefined, gatesNow: () => ok(GATES), onChange: () => undefined }, avoidStates: [...DEFAULT_AVOID_STATES], saveAvoidStates: () => undefined, mapOn: false, saveMapOn: () => undefined, u, now: () => NOW, origins: () => [],
    route: () => new Promise(res => { waits.push(res); }), layer: null,
  });
  view.refresh();
  const body = (): El => (parent as unknown as El).kids[0];
  const form = body().querySelectorAll('[data-t="route-form"]')[0];
  form.fire('submit'); await settle();   // empty fields: nothing asked
  assert.equal(waits.length, 0);
  body().querySelectorAll('[data-t="route-from"]')[0].value = 'Tama'; body().querySelectorAll('[data-t="route-to"]')[0].value = 'Perimeter';
  form.fire('submit'); form.fire('submit'); await settle();
  assert.equal(waits.length, 2);
  waits[1]({ found: true, legs: LEGS }); await settle();
  waits[0]({ found: false, legs: [] }); await settle();
  assert.equal(body().getAttribute('data-state'), 'ready', 'the older answer arrived last and is dropped');
});

test('a Map that rejects a name (not_found, bad_params) says "No route found"; any other fault says the Map is unavailable', async () => {
  for (const code of ['not_found', 'bad_params']) {
    const r = rig({ answer: () => { throw { code }; } });
    r.view.refresh();
    await r.check('Tama', 'Nowhere');
    assert.equal(r.body().getAttribute('data-state'), 'not_found', code);
    assert.equal(r.q('route-state')[0].textContent, 'No route foundThe map found no route from Tama to Nowhere with these settings.');
  }
  for (const code of ['not_permitted', 'unavailable', 'weird']) {
    const r = rig({ answer: () => { throw { code }; } });
    r.view.refresh();
    await r.check();
    assert.equal(r.body().getAttribute('data-state'), 'unavailable', code);
  }
});

test('Avoid on while the gates file is still loading waits for it: no call without avoid, the loading message, then the call carries avoid', async () => {
  const r = rig({ gates: null });
  r.view.refresh();
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  await r.check();
  assert.equal(r.calls.length, 0, 'nothing goes out without the avoid list');
  assert.equal(r.body().getAttribute('data-state'), 'loading');
  r.state.gates = ok(GATES);
  r.fire(); await settle();
  assert.equal(r.calls.length, 1);
  assert.ok(Array.isArray(r.calls[0].avoid) && r.calls[0].avoid.length > 0);
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  r.fire(); await settle();
  assert.equal(r.calls.length, 1, 'asked once');
});

test('a non-ok gates file under Avoid shows its own message, and a newer Check route drops the wait', async () => {
  const r = rig({ gates: { kind: 'not_published' } });
  r.view.refresh();
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  await r.check();
  assert.equal(r.body().getAttribute('data-state'), 'not_published');
  const w = rig({ gates: null });
  w.view.refresh();
  w.q('route-avoid')[0].checked = true; w.q('route-avoid')[0].fire('change');
  await w.check();
  w.q('route-avoid')[0].checked = false; w.q('route-avoid')[0].fire('change');
  await w.check();
  assert.equal(w.calls.length, 1);
  assert.equal('avoid' in w.calls[0], false);
  w.state.gates = ok(GATES); w.fire(); await settle();
  assert.equal(w.calls.length, 1, 'the old wait is gone');
});

test('an old drawing does not outlive the answer: not found, a Map error or a non-ok file take it off the map once', async () => {
  const r = rig();
  r.view.refresh();
  await r.check();
  r.q('route-map')[0].fire('click');
  assert.equal(r.sets.length, 1);
  r.state.gates = { kind: 'unavailable' }; r.fire();
  assert.equal(r.clears(), 1);
  r.fire();
  assert.equal(r.clears(), 1, 'cleared once, not on every refresh');
  r.state.gates = ok(GATES); r.fire();
  assert.equal(r.sets.length, 2);
});

test('a route that is not found takes the drawing off the map', async () => {
  let found = true;
  const r = rig({ answer: () => (found ? { found: true, jumps: 3, legs: LEGS } : { found: false, jumps: 0, legs: [] }) });
  r.view.refresh();
  await r.check();
  r.q('route-map')[0].fire('click');
  assert.equal(r.sets.length, 1);
  found = false;
  await r.check('Tama', 'Jita');
  assert.equal(r.clears(), 1);
});

test('From is filled from the origins when the view opens and the field is still empty, never over what the user typed', () => {
  const r = rig();
  r.view.refresh();
  assert.equal(r.q('route-from')[0].value, '');
  r.refs.push({ label: 'Pilot', system: idx('Tama'), kind: 'character' });
  r.view.open(true);
  assert.equal(r.q('route-from')[0].value, 'Tama');
  r.q('route-from')[0].value = 'Jita';
  r.view.open(false); r.view.open(true);
  assert.equal(r.q('route-from')[0].value, 'Jita');
});

test('From equal to To: a zero-jump route, not "No route found"', async () => {
  const r = rig({ answer: () => ({ found: true, jumps: 0, legs: [{ id: id('Tama') }] }) });
  r.view.refresh();
  r.q('route-map')[0].fire('click');
  await r.check('Tama', 'Tama');
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  assert.equal(r.q('route-head')[0].textContent, '0 jumps. No gate kills on this route in the last 2 hours.');
  assert.equal(r.q('route-hop').length, 0);
  assert.equal(r.sets[0].routes.length, 0, 'a one-leg route is not sent to the Map');
});

test('the Map is asked once, on the first open, never at mount', () => {
  const r = rig();
  r.view.refresh();
  assert.equal(r.wakes(), 0);
  r.view.open(true);
  assert.equal(r.wakes(), 1);
  r.view.open(false); r.view.open(true);
  assert.equal(r.wakes(), 1);
});

// ---- snapshot age (rules of 2026-11-14)
const GEN = Date.parse('2026-11-14T12:00:00Z');
const OLD_S = 'This snapshot is 25 min old; camps may have changed.';
const OOD_S = 'Gate camp data is out of date (last update 3 h ago).';
const QUIET = ok(snap([]));   // a route with no gate kills: the head would otherwise read "No gate kills on this route in the last 2 hours"

test('old snapshot: the age banner comes before the cut banner and the head', async () => {
  const r = rig();
  r.state.now = GEN + 25 * 60_000;
  r.view.refresh();
  await r.check();
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  const b = r.q('route-banner');
  assert.equal(b.length, 1);
  assert.equal(b[0].getAttribute('data-state'), 'stale');
  assert.equal(b[0].textContent, OLD_S);
  const kids = r.body().kids;
  assert.ok(kids.indexOf(b[0]) < kids.indexOf(r.q('route-head')[0]));
  assert.equal(r.q('route-hop').length, 3);
  assert.ok(!r.q('route-avoid')[0].hasAttribute('disabled'), 'old data is not out of date: Avoid stays usable');
});

test('old snapshot with a capped avoid list: the age banner first, then the cut banner', async () => {
  const many: GateRow[] = [];
  for (let i = 0; i < 300; i++) many.push(gate({ system_id: 40000 + i, to_system_id: 1, state: 'gank', ship_kills_60m: 2 }));
  const r = rig({ gates: ok(snap([...GATES.gates, ...many], GATES.systems)) });
  r.state.now = GEN + 25 * 60_000;
  r.view.refresh();
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  await r.check();
  const b = r.q('route-banner');
  assert.deepEqual(b.map(x => x.getAttribute('data-state')), ['stale', 'cut']);
  assert.equal(b[0].textContent, OLD_S);
});

test('out of date: the head holds the out-of-date sentence and is never empty, no route-hop, no route-state, data-state out_of_date, a one-line dated footer and the credit, nothing drawn', async () => {
  const r = rig({ gates: QUIET });
  r.view.refresh();
  await r.check();
  r.q('route-map')[0].fire('click');
  assert.equal(r.sets.length, 1);
  r.state.now = GEN + 3 * 3_600_000;
  r.fire();
  assert.equal(r.body().getAttribute('data-state'), 'out_of_date');
  const head = r.q('route-head')[0];
  assert.equal(head.textContent, OOD_S);
  assert.notEqual(head.textContent, '');
  assert.ok(!r.body().textContent.includes('No gate kills on this route'));
  assert.equal(head.getAttribute('id'), 'in-route-head');
  assert.equal(head.getAttribute('role'), 'status');
  assert.equal(r.q('route-hop').length, 0);
  assert.equal(r.q('route-state').length, 0);
  assert.equal(r.q('route-banner').length, 0);
  assert.equal(r.body().all().filter(k => k.hasClass('in-head')).length, 0, 'no list head');
  const feeds = r.body().all().filter(k => k.tag === 'ul' && k.hasClass('in-feed'));
  assert.equal(feeds.length, 1);
  assert.equal(feeds[0].kids.length, 0, 'an empty list keeps the footer at the bottom');
  assert.equal(r.q('foot-age')[0].textContent, 'Kills up to 2026-11-14 11:58 UTC; snapshot 2026-11-14 12:00 UTC.');
  assert.equal(r.q('foot-delay').length, 0);
  assert.equal(r.q('foot-caveat').length, 0);
  assert.equal(r.q('foot-credit').length, 1);
  assert.equal(r.sets.length, 1, 'nothing new drawn');
  assert.equal(r.clears(), 1, 'the old drawing is cleared');
});

test('out of date: Avoid camped systems is disabled, aria-describedby names the head that holds the sentence, title is the sentence, and Check route sends no avoid', async () => {
  const r = rig();
  r.view.refresh();
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  r.state.now = GEN + 3 * 3_600_000;
  await r.check();
  const box = r.q('route-avoid')[0];
  assert.ok(box.hasAttribute('disabled'));
  assert.equal(box.getAttribute('aria-describedby'), 'in-route-head');
  const target = r.body().all().find(k => k.getAttribute('id') === 'in-route-head')!;
  assert.equal(target, r.q('route-head')[0]);
  assert.equal(target.textContent, OOD_S);
  assert.equal(box.getAttribute('title'), OOD_S);
  assert.equal(box.checked, true, 'the check stays as the user left it');
  assert.equal(r.calls.length, 1);
  assert.equal('avoid' in r.calls[0], false);
  assert.equal(r.body().getAttribute('data-state'), 'out_of_date');
  assert.equal(r.q('route-banner').length, 0, 'no cut banner');
});

test('out of date: the Avoid title reads the same age as the head, even when the clock moves between the reads of one redraw', async () => {
  const r = rig();
  r.view.refresh();
  let t = GEN + 2 * 3_600_000 + 10 * 60_000;
  Object.defineProperty(r.state, 'now', { get: () => { const v = t; t += 61 * 60_000; return v; } });   // every read of the clock is an hour later than the one before
  await r.check();
  const head = r.q('route-head')[0].textContent;
  assert.match(head, /^Gate camp data is out of date \(last update \d+ h ago\)\.$/);
  assert.equal(r.q('route-avoid')[0].getAttribute('title'), head, 'one age per redraw: the title is the head sentence');
});

test('out of date in idle: Avoid is disabled with the title, no aria-describedby', () => {
  const r = rig();
  r.state.now = GEN + 3 * 3_600_000;
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'idle');
  const box = r.q('route-avoid')[0];
  assert.ok(box.hasAttribute('disabled'));
  assert.equal(box.getAttribute('title'), OOD_S);
  assert.equal(box.getAttribute('aria-describedby'), null);
});

test('out of date, route not found: Avoid is disabled with the title only', async () => {
  const r = rig({ answer: () => ({ found: false, jumps: 0, legs: [] }) });
  r.state.now = GEN + 3 * 3_600_000;
  r.view.refresh();
  await r.check();
  assert.equal(r.body().getAttribute('data-state'), 'not_found');
  const box = r.q('route-avoid')[0];
  assert.ok(box.hasAttribute('disabled'));
  assert.equal(box.getAttribute('title'), OOD_S);
  assert.equal(box.getAttribute('aria-describedby'), null);
});

test('current again: Avoid is enabled, no title, no aria-describedby, and the kept check builds the avoid list', async () => {
  const r = rig();
  r.view.refresh();
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  r.state.now = GEN + 3 * 3_600_000;
  await r.check();
  assert.ok(r.q('route-avoid')[0].hasAttribute('disabled'));
  r.state.now = GEN + 3 * 60_000;
  r.fire();
  const box = r.q('route-avoid')[0];
  assert.ok(!box.hasAttribute('disabled'));
  assert.equal(box.getAttribute('title'), null);
  assert.equal(box.getAttribute('aria-describedby'), null);
  assert.equal(box.checked, true);
  await r.check();
  assert.ok(Array.isArray(r.calls.at(-1).avoid) && r.calls.at(-1).avoid.length > 0, 'the avoid list is built again');
  assert.equal(r.body().getAttribute('data-state'), 'ready');
});

test('a refresh keeps the focus on a form field and the switch (the form is not detached)', async () => {
  const r = rig();
  r.view.refresh();
  await r.check();
  for (const h of ['route-from', 'route-to', 'route-map', 'route-go']) {
    const f = r.q(h)[0];
    f.focus(); r.fire(); r.view.refresh();
    assert.equal(doc.activeElement, f, h);
  }
});

// ---- the "Count as camped" picker (board frames 44-46)
const boxes = (r: ReturnType<typeof rig>): El[] => r.q('route-avoid-states')[0].querySelectorAll('[value]');
const checkedOf = (r: ReturnType<typeof rig>): string[] => boxes(r).filter(b => b.checked).map(b => b.getAttribute('value')!);
const tick = (r: ReturnType<typeof rig>, state: string, on: boolean): void => { const b = boxes(r).find(x => x.getAttribute('value') === state)!; b.checked = on; b.fire('change'); };
const many300 = (state: GateState): GatesNow => snap(Array.from({ length: 300 }, (_, i) => gate({ system_id: 40000 + i, to_system_id: 1, state, ship_kills_60m: 2 })));

test('the avoid-states picker: a labelled group of four checkboxes in picker order, all but Kills checked, disabled until Avoid is on', () => {
  const r = rig();
  r.view.refresh();
  const g = r.q('route-avoid-states')[0];
  assert.equal(g.getAttribute('role'), 'group');
  assert.equal(g.getAttribute('aria-label'), 'States that count as camped');
  assert.ok(g.hasClass('in-field') && g.hasClass('in-field-fit'));
  assert.equal(g.kids[0].textContent, 'Count as camped');
  assert.ok(g.kids[0].hasClass('in-lab') && g.kids[1].hasClass('in-checks'));
  assert.deepEqual(boxes(r).map(b => b.getAttribute('value')), ['fight', 'likely_camp', 'gank', 'kills']);
  assert.deepEqual(g.querySelectorAll('[value]').map(b => b.parent!.textContent), ['Fight', 'Likely camp', 'Gank pattern', 'Kills']);
  assert.ok(boxes(r).every(b => b.type === 'checkbox' && b.parent!.hasClass('in-check')));
  assert.deepEqual(checkedOf(r), ['fight', 'likely_camp', 'gank']);
  assert.ok(boxes(r).every(b => b.hasAttribute('disabled')), 'Avoid is off: the picker is disabled');
  const form = r.q('route-form')[0].kids.map(k => k.getAttribute('data-t') ?? k.kids.map(c => c.getAttribute('data-t')).find(Boolean));
  assert.ok(form.indexOf('route-avoid-states') === form.indexOf('route-avoid') + 1, 'right after Avoid camped systems');
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  assert.ok(boxes(r).every(b => !b.hasAttribute('disabled')), 'Avoid on: enabled');
  r.q('route-avoid')[0].checked = false; r.q('route-avoid')[0].fire('change');
  assert.ok(boxes(r).every(b => b.hasAttribute('disabled')));
  assert.deepEqual(checkedOf(r), ['fight', 'likely_camp', 'gank'], 'their checks stay as they were');
});

test('the avoid-states picker starts from the stored set and a change is saved in picker order, fire and forget', () => {
  const r = rig({ avoidStates: ['kills', 'fight'] });
  r.view.refresh();
  assert.deepEqual(checkedOf(r), ['fight', 'kills']);
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  tick(r, 'gank', true);
  assert.deepEqual(r.saved, [['fight', 'gank', 'kills']]);
  tick(r, 'fight', false); tick(r, 'gank', false); tick(r, 'kills', false);
  assert.deepEqual(r.saved.at(-1), [], 'an empty set is saved as such');
});

test('Avoid sends only the systems with a gate in a checked state; Kills counts when checked; nothing checked sends no avoid', async () => {
  const mixed = snap([
    gate({ system_id: 50001, to_system_id: 1, state: 'likely_camp' }), gate({ system_id: 50002, to_system_id: 1, state: 'gank' }),
    gate({ system_id: 50003, to_system_id: 1, state: 'kills' }), gate({ system_id: 50004, to_system_id: 1, state: 'fight' }),
  ]);
  const run = async (states: GateState[]): Promise<any> => {
    const r = rig({ gates: ok(mixed), avoidStates: states });
    r.view.refresh();
    r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
    await r.check();
    return r.calls[0];
  };
  assert.deepEqual([...(await run(['fight', 'likely_camp', 'gank'])).avoid].sort(), [50001, 50002, 50004]);
  assert.deepEqual([...(await run(['kills'])).avoid], [50003]);
  assert.deepEqual([...(await run(['fight', 'likely_camp', 'gank', 'kills'])).avoid].sort(), [50001, 50002, 50003, 50004]);
  assert.equal('avoid' in (await run([])), false, 'no state checked: no avoid list');
  assert.equal('avoid' in (await run(['likely_camp'])), true);
  const live = rig({ gates: ok(mixed) });
  live.view.refresh();
  live.q('route-avoid')[0].checked = true; live.q('route-avoid')[0].fire('change');
  tick(live, 'gank', false); tick(live, 'fight', false); tick(live, 'likely_camp', false);
  await live.check();
  assert.equal('avoid' in live.calls[0], false, 'the set read at Check route is the one on the screen');
});

test('hop rows always show every state: no show picker, a hidden kill on a hop would read as safe', async () => {
  const r = rig({ avoidStates: [] });
  r.view.refresh();
  await r.check();
  assert.ok(r.q('route-hop')[0].textContent.includes('Likely camp'));
  assert.ok(r.q('route-hop')[2].textContent.includes('Gank pattern'));
  assert.equal(r.body().querySelectorAll('[data-t="route-show-states"]').length, 0);
});

test('out of date: the picker is disabled with the head as its description; current again, it follows Avoid', async () => {
  const r = rig();
  r.q('route-avoid');
  r.view.refresh();
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  await r.check();
  assert.ok(boxes(r).every(b => !b.hasAttribute('disabled')));
  r.state.now = Date.parse('2026-11-14T12:00:00Z') + 3 * 3_600_000;
  r.fire();
  assert.equal(r.body().getAttribute('data-state'), 'out_of_date');
  assert.ok(boxes(r).every(b => b.hasAttribute('disabled')));
  assert.equal(r.q('route-avoid-states')[0].getAttribute('aria-describedby'), 'in-route-head');
  assert.deepEqual(checkedOf(r), ['fight', 'likely_camp', 'gank'], 'their checks stay as they were');
  r.state.now = NOW;
  r.fire();
  assert.ok(boxes(r).every(b => !b.hasAttribute('disabled')));
  assert.equal(r.q('route-avoid-states')[0].getAttribute('aria-describedby'), null);
  const idle = rig();
  idle.state.now = Date.parse('2026-11-14T12:00:00Z') + 3 * 3_600_000;
  idle.view.refresh();
  assert.ok(boxes(idle).every(b => b.hasAttribute('disabled')), 'out of date in idle: disabled');
  assert.equal(idle.q('route-avoid-states')[0].getAttribute('aria-describedby'), null, 'no head drawn, nothing to describe it');
});

// ---- the trimmed banner (board frame 46)
const trimmed = (over: Partial<GatesNow>): DatasetView<GatesNow> => ok({ ...GATES, trimmed: true, ...over });
const TRIM = (parts: string): string => `The collector trimmed this snapshot to keep it small: ${parts} are not listed; a hop may read No gate kills or none for them.`;

test('trimmed snapshot: the banner names both parts, a zero part is left out, singular for 1; before the avoid cut banner', async () => {
  const cases: [Partial<GatesNow>, string | null][] = [
    [{ trimmed_gates: 37, trimmed_systems: 12 }, TRIM('37 gates with kills only and 12 systems with the oldest kills')],
    [{ trimmed_gates: 1, trimmed_systems: 1 }, TRIM('1 gate with kills only and 1 system with the oldest kills')],
    [{ trimmed_gates: 5, trimmed_systems: 0 }, TRIM('5 gates with kills only')],
    [{ trimmed_gates: 0, trimmed_systems: 9 }, TRIM('9 systems with the oldest kills')],
    [{}, 'The collector trimmed this snapshot to keep it small: some gates with kills only or systems are not listed; a hop may read No gate kills or none for them.'],
    [{ trimmed_gates: 0, trimmed_systems: 0 }, null],
  ];
  for (const [over, text] of cases) {
    const r = rig({ gates: trimmed(over) });
    r.view.refresh();
    await r.check();
    const cut = r.q('route-banner').filter(b => b.getAttribute('data-state') === 'cut');
    if (text === null) assert.equal(cut.length, 0, JSON.stringify(over));
    else { assert.equal(cut.length, 1, JSON.stringify(over)); assert.equal(cut[0].textContent, text); }
  }
  const r = rig({ gates: ok({ ...many300('gank'), trimmed: true, trimmed_gates: 4, trimmed_systems: 0 }) });
  r.view.refresh();
  r.q('route-avoid')[0].checked = true; r.q('route-avoid')[0].fire('change');
  await r.check();
  const banners = r.q('route-banner');
  assert.equal(banners.length, 2);
  assert.match(banners[0].textContent, /^The collector trimmed/);
  assert.match(banners[1].textContent, /^Avoiding the 256 worst/);
  assert.ok(banners.every(b => b.getAttribute('data-state') === 'cut'));
});

test('trimmed and out of date: no trim banner; not trimmed: none; the old banner comes first', async () => {
  const od = rig({ gates: trimmed({ trimmed_gates: 3, trimmed_systems: 1 }) });
  od.state.now = Date.parse('2026-11-14T12:00:00Z') + 3 * 3_600_000;
  od.view.refresh();
  await od.check();
  assert.equal(od.q('route-banner').length, 0);
  const plain = rig();
  plain.view.refresh();
  await plain.check();
  assert.equal(plain.q('route-banner').length, 0);
  const old = rig({ gates: trimmed({ trimmed_gates: 3, trimmed_systems: 1 }) });
  old.state.now = Date.parse('2026-11-14T12:00:00Z') + 25 * 60_000;
  old.view.refresh();
  await old.check();
  assert.deepEqual(old.q('route-banner').map(b => b.getAttribute('data-state')), ['stale', 'cut']);
});

test('the danger marker text over 200 characters ends with an ellipsis (the Map limit)', async () => {
  const g = snap([gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'likely_camp', ship_kills_60m: 4, attackers: [{ alliance_id: 1, name: 'x'.repeat(300), kills: 4 }] })]);
  const r = rig({ gates: ok(g) });
  r.view.refresh();
  await r.check();
  r.q('route-map')[0].fire('click');
  const text = r.sets.at(-1)!.markers[0].text!;
  assert.equal(text.length, 200);
  assert.ok(text.endsWith('…'));
});

test('open(false) marks the body data-off and open(true) clears it; the body never moves in the tree', () => {
  const r = rig();
  const parent = r.body().parent!, kids = parent.kids.slice();
  r.view.open(true);
  assert.equal(r.body().hasAttribute('data-off'), false);
  r.view.open(false);
  assert.equal(r.body().getAttribute('data-off'), '');
  assert.deepEqual(parent.kids, kids);
  r.view.open(true);
  assert.equal(r.body().hasAttribute('data-off'), false);
  assert.deepEqual(parent.kids, kids);
});

test('a refresh while data-off sends the danger layer and builds nothing; opening the tab draws the current state', async () => {
  const r = rig({ mapOn: true });
  r.view.open(true); r.view.refresh();
  await r.check();
  const before = r.body().kids.slice(), sent = r.sets.length, head = r.q('route-head')[0].textContent;
  r.view.open(false);
  r.state.gates = ok(snap([gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'fight', ship_kills_60m: 9, ship_kills_120m: 9 })]));
  r.state.now = NOW + 60_000; r.fire(); r.view.refresh();
  assert.ok(r.sets.length > sent, 'the layer is renewed behind another tab');
  assert.equal(r.sets.at(-1)!.markers[0].expiresAt, NOW + 180_000);
  assert.deepEqual(r.body().kids, before, 'the tree is as it was');
  assert.equal(r.q('route-head')[0].textContent, head);
  r.view.open(true); r.view.refresh();
  assert.notEqual(r.q('route-head')[0].textContent, head, 'the current answer');
  assert.match(r.q('route-head')[0].textContent!, /A fight|Fight|fight/);
});

test('behind another tab a file that stops being readable still takes the drawing off the map', async () => {
  const r = rig({ mapOn: true });
  r.view.open(true); r.view.refresh();
  await r.check();
  r.view.open(false);
  const clears = r.clears();
  r.state.gates = { kind: 'unavailable' }; r.fire();
  assert.equal(r.clears(), clears + 1);
});
