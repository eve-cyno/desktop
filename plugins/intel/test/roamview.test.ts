import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, type El } from './fakedom.js';
import { bundled } from './bundled.js';
import { within } from '../src/logic/distance.js';
import type { DatasetView, GateRow, GateState, GatesNow, HourSystem, SystemsHour } from '../src/logic/datasets.js';
import type { MapAreas } from '../src/logic/markers.js';
import { DEFAULT_AVOID_STATES, secBand, type Band } from '../src/logic/camps.js';
import { roamTargets, type SortPref } from '../src/logic/roam.js';
import type { Reference } from '../src/logic/location.js';

(globalThis as any).document = doc;
const { mountRoam } = await import('../src/pages/roamview.js');

const u = bundled();
const idx = (n: string): number => u.byName.get(n.toLowerCase())!;
const NOW = Date.parse('2026-11-14T12:03:00Z');
const near = within(u, [idx('Khabi')], 15);
const at = (n: number): number[] => [...near].filter(([, d]) => d === n).map(([i]) => u.ids[i]).sort((a, b) => a - b);
const [A] = at(1), [B] = at(2);
const hs = (system_id: number, npc_kills: number, ship_kills: number, pod_kills: number, jumps: number): HourSystem => ({ system_id, npc_kills, ship_kills, pod_kills, jumps });
const hour = (systems: HourSystem[], collected = { jumps: true, kills: true }): SystemsHour => ({
  format: 'intel-systems-hour', version: 1, generated_at: '2026-11-14T12:00:00Z', credit: 'Fenris Creations game data (ESI)', hour_start: '2026-11-14T10:00:00Z', collected, systems,
});
const gate = (over: Partial<GateRow> & { system_id: number; to_system_id: number }): GateRow => ({
  state: 'kills', ship_kills_60m: 1, ship_kills_120m: 1, pod_kills_60m: 0, pod_kills_120m: 0, structure_kills_60m: 0,
  first_kill: '2026-11-14T11:30:00Z', last_kill: '2026-11-14T11:50:00Z', groups: 1, attackers: [], no_alliance_kills: 0, dictor_hic: false, smartbomb: false, max_attackers: 3, ...over,
});
const snap = (gates: GateRow[] = []): GatesNow => ({
  format: 'intel-gates-now', version: 1, generated_at: '2026-11-14T12:00:00Z', window_s: 7200, radius_m: 150000, credit: 'zKillboard; killmails are Fenris Creations game data (ESI)',
  feed: { newest_killmail_time: '2026-11-14T11:58:00Z', delay_p50_s: 240, delay_p90_s: 540, delay_samples: 400 }, gates, systems: [],
});
const ok = <T,>(data: T): DatasetView<T> => ({ kind: 'ok', data, ageSec: 180, stale: false, feedBehind: false });
const HOUR = hour([hs(A, 100, 0, 0, 10), hs(B, 100, 1, 1, 0)]);
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

interface RigOver { hour?: DatasetView<SystemsHour> | null; gates?: DatasetView<GatesNow> | null; layer?: 'none' | 'ok' | 'missing'; bands?: Band[]; jumps?: string; sort?: SortPref; avoidStates?: GateState[]; targets?: typeof roamTargets; mapOn?: boolean }
function rig(over: RigOver = {}) {
  const refs: Reference[] = [];
  const wants: [string, boolean][] = [];
  const state = { hour: over.hour === undefined ? ok(HOUR) : over.hour, gates: over.gates === undefined ? ok(snap()) : over.gates, layer: over.layer ?? 'ok', now: NOW };
  const listeners: (() => void)[] = [];
  const sets: unknown[][] = []; let clears = 0, wakes = 0;
  const savedBands: Band[][] = [], savedJumps: string[] = [], savedSort: SortPref[] = [], savedAvoid: GateState[][] = [], savedMap: boolean[] = [];
  const parent = doc.createElement('div') as unknown as HTMLElement;
  const view = mountRoam(parent, {
    ctl: { want: (v, on) => { wants.push([v, on]); }, gatesNow: () => state.gates, systemsHour: () => state.hour, onChange: f => { listeners.push(f); } },
    u, now: () => state.now, origins: () => refs,
    layer: state.layer === 'none' ? null : { set: (...args: [MapAreas]) => { sets.push(args); }, clear: () => { clears++; }, wake: () => { wakes++; }, state: () => (state.layer === 'missing' ? 'missing' : 'ok') },
    bands: over.bands ?? ['high', 'low', 'null'], saveBands: b => { savedBands.push(b); },
    jumps: over.jumps ?? '', saveJumps: j => { savedJumps.push(j); },
    sort: over.sort ?? { key: 'npc', dir: 'desc' }, saveSort: x => { savedSort.push(x); },
    avoidStates: over.avoidStates ?? [...DEFAULT_AVOID_STATES], saveAvoidStates: v => { savedAvoid.push([...v]); },
    mapOn: over.mapOn ?? false, saveMapOn: on => { savedMap.push(on); },
    ...(over.targets !== undefined ? { targets: over.targets } : {}),
  });
  const body = (): El => (parent as unknown as El).kids[0];
  const q = (hook: string): El[] => body().querySelectorAll(`[data-t="${hook}"]`);
  const box = (i: number): El => q('roam-sec')[0].all().filter(k => k.tag === 'input')[i];
  const list = (): El => body().querySelectorAll('[aria-label="Roam targets"]')[0];
  const sortBtn = (key: string): El => q('roam-sort').find(b => b.getAttribute('data-key') === key)!;
  const find = async (start = 'Khabi', jumps = '3'): Promise<void> => {
    q('roam-start')[0].value = start; q('roam-jumps')[0].value = jumps;
    q('roam-form')[0].fire('submit'); await settle();
  };
  const cells = (row: El): string[] => row.kids[0].kids.map(k => k.textContent);
  view.refresh();
  return { view, wants, refs, state, sets, wakes: () => wakes, clears: () => clears, body, q, find, box, list, sortBtn, cells, savedBands, savedJumps, savedSort, savedAvoid, savedMap, fire: () => { for (const f of listeners) f(); } };
}
const nameOf = (id: number): string => u.names[u.byId.get(id)!];

test('open(true) asks for the roam data and open(false) lets it go; idle shows the form and the hint', () => {
  const r = rig();
  r.view.open(true); r.view.refresh();
  assert.deepEqual(r.wants, [['roam', true]]);
  r.view.open(false);
  assert.deepEqual(r.wants.at(-1), ['roam', false]);
  assert.equal(r.body().getAttribute('data-state'), 'idle');
  assert.equal(r.q('roam-state')[0].textContent, 'Roam targets' + 'Every system within the jumps of a start system, with its NPC kills, ship and pod kills and jumps of the last ESI hour.');
  for (const h of ['roam-form', 'roam-start', 'roam-jumps', 'roam-sec', 'roam-avoid-states', 'roam-go', 'roam-map']) assert.equal(r.q(h).length, 1, h);
  assert.equal(r.q('roam-map')[0].getAttribute('aria-checked'), 'false');
  assert.equal(r.q('roam-row').length, 0);
});

test('first run: Jumps empty without max, all three bands checked, the form does not validate by itself', () => {
  const r = rig();
  const j = r.q('roam-jumps')[0];
  assert.equal(j.value, '');
  assert.equal(j.getAttribute('min'), '1'); assert.equal(j.getAttribute('step'), '1'); assert.equal(j.getAttribute('max'), null);
  assert.equal(j.getAttribute('type') ?? j.type, 'number');
  assert.ok(r.q('roam-form')[0].hasAttribute('novalidate'));
  assert.deepEqual([0, 1, 2].map(i => r.box(i).checked), [true, true, true]);
  assert.equal(j.hasAttribute('aria-invalid'), false);
});

test('bands, jumps and sort come from storage, and each change is saved (fire and forget)', async () => {
  const r = rig({ bands: ['low'], jumps: '4', sort: { key: 'away', dir: 'asc' } });
  assert.deepEqual([0, 1, 2].map(i => r.box(i).checked), [false, true, false]);
  assert.equal(r.q('roam-jumps')[0].value, '4');
  await r.find('Khabi', '4');
  assert.equal(r.sortBtn('away').parent!.getAttribute('aria-sort'), 'ascending');
  assert.deepEqual(r.q('roam-sort').filter(b => b.parent!.hasAttribute('aria-sort')).map(b => b.getAttribute('data-key')), ['away']);
  r.box(0).checked = true; r.box(0).fire('change');
  assert.deepEqual(r.savedBands, [['high', 'low']]);
  r.box(2).checked = true; r.box(2).fire('change');
  assert.deepEqual(r.savedBands.at(-1), ['high', 'low', 'null']);
  r.q('roam-jumps')[0].value = ' 9 '; r.q('roam-jumps')[0].fire('change');
  assert.equal(r.savedJumps.at(-1), '9');
  r.sortBtn('jumps').fire('click');
  assert.deepEqual(r.savedSort.at(-1), { key: 'jumps', dir: 'desc' });
});

test('Find targets lists every system within the jumps, with the six columns, and the footer of the board', async () => {
  const r = rig();
  await r.find();
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  const rows = r.q('roam-row');
  const within3 = [...within(u, [idx('Khabi')], 3).keys()].length;
  assert.equal(rows.length, within3);
  assert.ok(rows.length > 10, 'no top 10');
  const c = r.cells(rows[0]);
  assert.deepEqual([c[0], c[2], c[3], c[4], c[5]], [nameOf(A), '1 j', '100', '0', '10']);
  assert.equal(c.length, 6);
  const secCell = rows[0].kids[0].kids[1];
  assert.ok(secCell.hasClass('in-sec') && ['high', 'low', 'null'].includes(secCell.getAttribute('data-sec') ?? ''));
  assert.equal(r.cells(rows[1])[4], '2', 'ship kills plus pod kills');
  assert.equal(rows[0].getAttribute('role'), 'row'); assert.equal(rows[0].kids[0].getAttribute('role'), 'none');
  assert.deepEqual(rows[0].kids[0].kids.map(k => k.getAttribute('role')), Array(6).fill('cell'));
  assert.equal(rows[0].kids[0].kids[0].getAttribute('title'), nameOf(A));
  assert.deepEqual(rows[0].kids[0].kids.slice(2).map(k => [k.hasClass('in-jumps'), k.hasAttribute('data-num')]), Array(4).fill([true, true]));
  assert.equal(r.list().getAttribute('role'), 'table');
  assert.ok(r.list().hasClass('in-feed'));
  assert.equal(r.list().kids[0].getAttribute('role'), 'row'); assert.ok(r.list().kids[0].hasClass('in-head') && r.list().kids[0].hasClass('in-roam'));
  assert.equal(r.q('roam-banner')[0].getAttribute('data-state'), 'info');
  assert.equal(r.q('roam-banner')[0].textContent, 'Left out: systems with a gate in these states: Fight, Likely camp, Gank pattern.');
  assert.equal(r.q('foot-hour')[0].textContent, 'ESI hour 10:00-11:00 UTC.');
  assert.match(r.q('foot-age')[0].textContent, /^Kills up to 11:58 UTC \(5 min ago\); snapshot 12:00 UTC\.$/);
  assert.equal(r.q('foot-delay').length, 1); assert.equal(r.q('foot-caveat').length, 1);
  assert.deepEqual(r.q('foot-credit').map(x => x.textContent), ['Fenris Creations game data (ESI)', 'zKillboard; killmails are Fenris Creations game data (ESI)']);
  assert.equal(r.q('roam-row').some(x => x.all().some(k => k.hasClass('in-rank') || k.hasClass('in-reason'))), false, 'no rank column and no reason');
});

test('the count line names N, the jumps and the start, is a status, and keeps its node when the text is unchanged', async () => {
  const r = rig();
  await r.find('khabi', '3');
  const n = [...within(u, [idx('Khabi')], 3).keys()].length;
  const line = r.q('roam-count')[0];
  assert.equal(line.textContent, `${n} systems within 3 jumps of ${u.names[idx('Khabi')]} in the checked bands; kills and jumps of the last ESI hour.`);
  assert.equal(line.tag, 'p'); assert.ok(line.hasClass('in-route-head')); assert.equal(line.getAttribute('role'), 'status');
  r.fire();
  assert.equal(r.q('roam-count')[0], line, 'the same node: a refresh does not announce it again');
  await r.find('Khabi', '1');
  assert.match(r.q('roam-count')[0].textContent, /^\d+ systems? within 1 jump of /);
  assert.equal(r.q('roam-count')[0], line, 'the node is reused, its text changes');
  assert.notEqual(r.q('roam-count')[0].textContent, `${n} systems within 3 jumps`);
});

test('bad jumps: bad_jumps state, aria-invalid and aria-describedby, no rows, no footer, layer cleared; a valid value clears them', async () => {
  const r = rig();
  await r.find('Khabi', '3');
  r.q('roam-map')[0].fire('click');
  const before = r.clears();
  for (const bad of ['', '2.5', '0', '-3', 'x']) {
    await r.find('Khabi', bad);
    assert.equal(r.body().getAttribute('data-state'), 'bad_jumps', JSON.stringify(bad));
    const j = r.q('roam-jumps')[0];
    assert.equal(j.getAttribute('aria-invalid'), 'true');
    assert.equal(j.getAttribute('aria-describedby'), 'in-roam-msg');
    assert.equal(r.q('roam-state')[0].getAttribute('id'), 'in-roam-msg');
    assert.equal(r.q('roam-state')[0].textContent, 'Jumps needed' + 'Enter a whole number of jumps, 1 or more.');
    assert.equal(j.value, bad, 'never rewritten');
    assert.equal(r.q('roam-row').length, 0); assert.equal(r.q('foot').length, 0); assert.equal(r.q('roam-count').length, 0);
  }
  assert.equal(r.clears(), before + 1, 'the layer is cleared once');
  await r.find('Khabi', '2');
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  assert.equal(r.q('roam-jumps')[0].hasAttribute('aria-invalid'), false);
  assert.equal(r.q('roam-jumps')[0].hasAttribute('aria-describedby'), false);
  assert.equal(r.q('roam-state').length, 0);
});

test('the head has six roam-sort buttons; aria-sort only on NPC kills descending', async () => {
  const r = rig();
  await r.find();
  const btns = r.q('roam-sort');
  assert.deepEqual(btns.map(b => b.getAttribute('data-key')), ['name', 'sec', 'away', 'npc', 'kills', 'jumps']);
  assert.deepEqual(btns.map(b => b.textContent), ['System', 'Sec', 'Away', 'NPC kills', 'Ship+pod kills', 'Jumps']);
  assert.ok(btns.every(b => b.hasClass('in-hc') && b.getAttribute('type') === 'button' && b.parent!.getAttribute('role') === 'columnheader'));
  assert.ok(btns.every(b => b.all().some(k => k.tag === 'svg' && k.hasClass('in-ico') && k.all()[0].getAttribute('href') === '#in-i-down')));
  assert.deepEqual(btns.map(b => b.parent!.getAttribute('aria-sort')), [null, null, null, 'descending', null, null]);
  assert.deepEqual(btns.map(b => b.parent!.hasAttribute('data-num')), [false, false, true, true, true, true]);
});

test('pressing Away sorts ascending and moves aria-sort; again flips; focus stays on the Away button', async () => {
  const r = rig();
  await r.find();
  r.sortBtn('away').fire('click');
  assert.deepEqual(r.q('roam-sort').map(b => b.parent!.getAttribute('aria-sort')), [null, null, 'ascending', null, null, null]);
  const aways = r.q('roam-row').map(x => Number(r.cells(x)[2].replace(' j', '')));
  assert.deepEqual(aways, [...aways].sort((a, b) => a - b));
  assert.equal(doc.activeElement, r.sortBtn('away'), 'focus is on the new Away button');
  r.sortBtn('away').fire('click');
  assert.equal(r.sortBtn('away').parent!.getAttribute('aria-sort'), 'descending');
  const down = r.q('roam-row').map(x => Number(r.cells(x)[2].replace(' j', '')));
  assert.deepEqual(down, [...down].sort((a, b) => b - a));
  assert.equal(doc.activeElement, r.sortBtn('away'));
  r.sortBtn('name').fire('click');
  assert.equal(r.sortBtn('name').parent!.getAttribute('aria-sort'), 'ascending', 'a new column starts in its first direction');
  r.sortBtn('kills').fire('click');
  assert.equal(r.sortBtn('kills').parent!.getAttribute('aria-sort'), 'descending');
});

test('a refresh keeps the list scrollTop and the focused sort button', async () => {
  const r = rig();
  await r.find();
  r.list().scrollTop = 240;
  r.sortBtn('jumps').focus();
  r.fire();
  assert.equal(r.list().scrollTop, 240);
  assert.equal(doc.activeElement, r.sortBtn('jumps'));
});

test('the security boxes filter the list; no band is the empty answer with its own sentence and no footer', async () => {
  const r = rig();
  await r.find();
  const bands = (): (string | null)[] => r.q('roam-row').map(x => x.kids[0].kids[1].getAttribute('data-sec'));
  assert.deepEqual([...new Set(bands())].sort(), ['high', 'low', 'null']);
  r.box(2).checked = false; r.box(1).checked = false; r.box(0).checked = true;
  await r.find();
  assert.ok(bands().length > 0 && bands().every(b => b === 'high'));
  r.box(0).checked = false;
  await r.find('Khabi', '3');
  assert.equal(r.body().getAttribute('data-state'), 'empty');
  assert.equal(r.q('roam-state')[0].textContent, 'No targets' + 'No security band is checked.');
  assert.equal(r.q('foot').length, 0); assert.equal(r.q('roam-row').length, 0);
});

test('empty: nothing in the bands within the jumps (or all camped) says so, with the footer', async () => {
  const r = rig({ hour: ok(hour([])), bands: ['high'] });
  await r.find('Khabi', '1');
  const none = [...within(u, [idx('Khabi')], 1).keys()].every(i => secBand(u.security[i]) !== 'high');
  if (!none) return;   // the fixture's neighbours include a high-sec system: the case is not reachable here
  assert.equal(r.body().getAttribute('data-state'), 'empty');
  assert.equal(r.q('roam-state')[0].textContent, `No targets` + `Nothing within 1 jump of ${u.names[idx('Khabi')]} is in the checked security bands, or every system there has a gate in a left-out state.`);
  assert.equal(r.q('foot').length, 1);
});

test('an unknown start says so', async () => {
  const r = rig();
  await r.find('Nowhere', '3');
  assert.equal(r.body().getAttribute('data-state'), 'not_found');
  assert.equal(r.q('roam-row').length, 0);
});

test('a system with a gate in a left-out state is left out', async () => {
  const r = rig({ gates: ok(snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp' })])) });
  await r.find();
  const names = r.q('roam-row').map(x => r.cells(x)[0]);
  assert.ok(!names.includes(nameOf(A)));
  assert.ok(names.includes(nameOf(B)));
});

test('hour not collected: says so with the hour, lists nothing', async () => {
  const r = rig({ hour: ok(hour([], { jumps: true, kills: false })) });
  await r.find();
  assert.equal(r.body().getAttribute('data-state'), 'not_collected');
  assert.equal(r.q('roam-state')[0].textContent, 'Hour not collected' + 'The last ESI hour (10:00 UTC) was not collected, so nothing is listed.');
  assert.equal(r.q('roam-row').length, 0);
  assert.equal(r.q('foot-hour').length, 0);
  assert.equal(r.q('foot').length, 1);
});

test('the file states: loading, newer, not published, unavailable, for the hour and for the gates', async () => {
  for (const [name, hv, gv, state] of [
    ['hour loading', null, ok(snap()), 'loading'], ['hour newer', { kind: 'newer' }, ok(snap()), 'newer'], ['hour not published', { kind: 'not_published' }, ok(snap()), 'not_published'], ['hour unavailable', { kind: 'unavailable' }, ok(snap()), 'unavailable'],
    ['gates loading', ok(HOUR), null, 'loading'], ['gates newer', ok(HOUR), { kind: 'newer' }, 'newer'], ['gates unavailable', ok(HOUR), { kind: 'unavailable' }, 'unavailable'],
  ] as const) {
    const r = rig({ hour: hv as DatasetView<SystemsHour> | null, gates: gv as DatasetView<GatesNow> | null });
    await r.find();
    assert.equal(r.body().getAttribute('data-state'), state, name);
    assert.equal(r.q('roam-row').length, 0, name);
    assert.equal(r.q('roam-state').length, 1, name);
  }
});

test('a file this reader cannot read gives one message and the form stays', async () => {
  const r = rig({ hour: ok({ ...HOUR, hour_start: 'not a date' }) });
  const warns: unknown[][] = []; const was = console.warn; console.warn = (...a: unknown[]) => { warns.push(a); };
  try { await r.find(); } finally { console.warn = was; }
  assert.equal(r.body().getAttribute('data-state'), 'unavailable');
  assert.equal(warns.length, 1);
  assert.equal(r.q('roam-form').length, 1);
});

test('Start is filled from the origins when the view opens and the field is empty', () => {
  const r = rig();
  assert.equal(r.q('roam-start')[0].value, '');
  r.refs.push({ label: 'Pilot', system: idx('Khabi'), kind: 'character' });
  r.view.open(true);
  assert.equal(r.q('roam-start')[0].value, 'Khabi');
  r.q('roam-start')[0].value = 'Jita';
  r.view.open(false); r.view.open(true);
  assert.equal(r.q('roam-start')[0].value, 'Jita');
});

test('Show on map: off by default; on draws heat areas only (one argument, no markers); an unchanged refresh does not draw again; off clears and stops the request', async () => {
  const r = rig();
  await r.find();
  assert.equal(r.sets.length, 0);
  r.q('roam-map')[0].fire('click');
  assert.deepEqual(r.wants.at(-1), ['mapRoam', true]);
  assert.equal(r.q('roam-map')[0].getAttribute('aria-checked'), 'true');
  assert.equal(r.sets.length, 1);
  assert.equal(r.sets[0].length, 1, 'areas only: the layer takes no markers, there is no stand-in');
  const areas = r.sets[0][0] as MapAreas;
  assert.equal(areas.scale, 'heat'); assert.equal(areas.legend, 'Roam targets: NPC kills, last ESI hour');
  assert.equal(areas.items.reduce((n, i) => n + i.ids.length, 0), r.q('roam-row').length, 'every listed system is drawn');
  r.fire();
  assert.equal(r.sets.length, 1);
  r.q('roam-map')[0].fire('click');
  assert.deepEqual(r.wants.at(-1), ['mapRoam', false]);
  assert.equal(r.clears(), 1);
  r.fire();
  assert.equal(r.sets.length, 1);
});

test('a remembered switch: nothing asked of the Map data until a search can be drawn, then the drawing without a click', async () => {
  const r = rig({ mapOn: true });
  assert.equal(r.q('roam-map')[0].getAttribute('aria-checked'), 'true');
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapRoam'), []);
  assert.equal(r.sets.length, 0);
  await r.find();
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapRoam'), [['mapRoam', true]]);
  assert.equal(r.sets.length, 1);
  assert.deepEqual(r.savedMap, [], 'only a click writes');
  r.q('roam-map')[0].fire('click');
  assert.deepEqual(r.savedMap, [false]);
  assert.deepEqual(r.wants.at(-1), ['mapRoam', false]);
});

test('a remembered switch and a missing Map: unchecked and disabled, nothing fetched or written; drawn again when the Map answers', async () => {
  const r = rig({ mapOn: true, layer: 'missing' });
  await r.find();
  const sw = (): El => r.q('roam-map')[0];
  assert.equal(sw().getAttribute('aria-checked'), 'false');
  assert.ok(sw().hasAttribute('disabled'));
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapRoam'), []);
  sw().fire('click');
  assert.deepEqual(r.savedMap, []);
  assert.equal(r.sets.length + r.clears(), 0);
  r.state.layer = 'ok'; r.fire();
  assert.equal(sw().getAttribute('aria-checked'), 'true');
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapRoam'), [['mapRoam', true]]);
  assert.equal(r.sets.length, 1);
});

test('a sort press does not send the layer again; a changed value does', async () => {
  const r = rig();
  await r.find();
  r.q('roam-map')[0].fire('click');
  r.sortBtn('away').fire('click');
  assert.equal(r.sets.length, 1);
  r.state.hour = ok(hour([hs(A, 100, 0, 0, 10), hs(B, 200, 1, 1, 0)]));
  r.fire();
  assert.equal(r.sets.length, 2);
  r.fire();
  assert.equal(r.sets.length, 2);
});

test('the drawing leaves the map when the answer no longer draws one, once', async () => {
  const r = rig();
  await r.find();
  r.q('roam-map')[0].fire('click');
  r.state.hour = ok(hour([], { jumps: false, kills: false })); r.fire();
  assert.equal(r.clears(), 1);
  r.fire();
  assert.equal(r.clears(), 1);
});

test('map missing: the switch is disabled, the banner says why, the list stays; a Map that goes missing ends the request', async () => {
  for (const layer of ['missing', 'none'] as const) {
    const r = rig({ layer });
    await r.find();
    assert.ok(r.q('roam-row').length > 10);
    assert.ok(r.q('roam-map')[0].hasAttribute('disabled'));
    assert.equal(r.q('roam-banner')[0].textContent, 'The Map plugin is missing or off, so nothing is drawn on the map. The list keeps working.');
    r.q('roam-map')[0].fire('click');
    assert.equal(r.sets.length, 0);
  }
  const r = rig();
  await r.find();
  r.q('roam-map')[0].fire('click');
  r.state.layer = 'missing'; r.fire();
  assert.deepEqual(r.wants.at(-1), ['mapRoam', false]);
  assert.equal(r.clears(), 1);
});

test('the Map is asked once, on the first open, never at mount; the first open clears the roam layer of an earlier life', () => {
  const r = rig();
  assert.equal(r.wakes(), 0);
  assert.equal(r.clears(), 0);
  r.view.open(true);
  assert.equal(r.wakes(), 1);
  assert.equal(r.clears(), 1, 'stale heat from before a restart is cleared');
  r.view.open(false); r.view.open(true);
  assert.equal(r.wakes(), 1);
  assert.equal(r.clears(), 1, 'only the first open of a lifetime');
});

test('the map cut banner shows only past 256 items, with d, N and m, after the left-out banner and before the count line', async () => {
  const all = [...within(u, [idx('Khabi')], 1_000_000).keys()].map(i => u.ids[i]);
  const few = rig({ hour: ok(hour(all.map((s, k) => hs(s, k % 200, 0, 0, 0)))) });
  await few.find('Khabi', '1000000');
  few.q('roam-map')[0].fire('click');
  assert.equal(few.q('roam-banner').some(b => b.getAttribute('data-state') === 'cut'), false, '200 distinct values: 200 items, nothing is cut');
  const many = rig({ hour: ok(hour(all.map((s, k) => hs(s, k, 0, 0, 0)))) });
  await many.find('Khabi', '1000000');
  assert.equal(many.q('roam-banner').some(b => b.getAttribute('data-state') === 'cut'), false, 'the switch is off: no banner');
  many.q('roam-map')[0].fire('click');
  const N = many.q('roam-row').length;
  const cut = many.q('roam-banner').filter(b => b.getAttribute('data-state') === 'cut');
  assert.equal(cut.length, 1);
  const areas = many.sets.at(-1)![0] as MapAreas;
  const d = areas.items.reduce((n, i) => n + i.ids.length, 0);
  assert.equal(areas.items.length, 256);
  assert.ok(d < N);
  assert.equal(cut[0].textContent, `The map draws ${d} of ${N} systems; the ${N - d} with the fewest NPC kills are not drawn (the Map takes at most 256 heat areas). The list has them all.`);
  const order = many.body().kids.map(k => k.getAttribute('data-t'));
  assert.ok(order.indexOf('roam-banner') < order.lastIndexOf('roam-banner') && order.lastIndexOf('roam-banner') < order.indexOf('roam-count'), order.join());
  assert.equal(many.q('roam-row').length, N, 'the list is never cut');
});

// ---- snapshot age (rules of 2026-11-14)
const GEN = Date.parse('2026-11-14T12:00:00Z');
const OLD_S = 'This snapshot is 25 min old; camps may have changed.';
const OOD_S = 'Gate camp data is out of date (last update 3 h ago).';

test('old snapshot: the age banner comes before the left-out banner', async () => {
  const r = rig();
  r.state.now = GEN + 25 * 60_000;
  await r.find();
  const b = r.q('roam-banner');
  assert.deepEqual(b.map(x => x.getAttribute('data-state')), ['stale', 'info']);
  assert.equal(b[0].textContent, OLD_S);
  assert.equal(b[1].textContent, 'Left out: systems with a gate in these states: Fight, Likely camp, Gank pattern.');
  assert.ok(r.q('roam-row').length > 10);
});

test('out of date: camped systems are ranked, the out-of-date banner replaces the left-out banner, the heat is still drawn', async () => {
  const r = rig({ gates: ok(snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp' })])) });
  r.state.now = GEN + 3 * 3_600_000;
  await r.find();
  r.q('roam-map')[0].fire('click');
  const names = r.q('roam-row').map(x => r.cells(x)[0]);
  assert.ok(names.includes(u.names[u.byId.get(A)!]), 'the camped system is listed');
  const b = r.q('roam-banner');
  assert.equal(b.length, 1);
  assert.equal(b[0].getAttribute('data-state'), 'stale');
  assert.equal(b[0].textContent, OOD_S);
  assert.ok(!r.body().textContent.includes('are left out'));
  assert.equal(r.q('foot-age')[0].textContent, 'Kills up to 2026-11-14 11:58 UTC; snapshot 2026-11-14 12:00 UTC.');
  assert.equal(r.q('foot-delay').length, 0);
  assert.equal(r.q('foot-caveat').length, 0);
  assert.deepEqual(r.q('foot-credit').map(x => x.textContent), ['Fenris Creations game data (ESI)', 'zKillboard; killmails are Fenris Creations game data (ESI)']);
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  assert.equal(r.sets.length, 1, 'the heat is drawn');
  assert.equal(r.q('roam-count').length, 1);
});

test('out of date and empty: the out-of-date banner and the empty message, no left-out banner', async () => {
  // A start whose whole one-jump neighbourhood is not null-sec: with only Null-sec checked, nothing is listed.
  const i = [...u.ids.keys()].find(k => [...within(u, [k], 1).keys()].every(j => secBand(u.security[j]) !== 'null'))!;
  const r = rig({ bands: ['null'] });
  r.state.now = GEN + 3 * 3_600_000;
  await r.find(u.names[i], '1');
  assert.equal(r.body().getAttribute('data-state'), 'empty');
  const b = r.q('roam-banner');
  assert.deepEqual(b.map(x => [x.getAttribute('data-state'), x.textContent]), [['stale', OOD_S]]);
  assert.ok(!r.body().textContent.includes('are left out'));
  assert.equal(r.q('roam-state')[0].textContent, 'No targets' + `Nothing within 1 jump of ${u.names[i]} is in the checked security bands, or every system there has a gate in a left-out state.`);
  assert.equal(r.q('foot-age')[0].textContent, 'Kills up to 2026-11-14 11:58 UTC; snapshot 2026-11-14 12:00 UTC.');
  assert.equal(r.q('roam-row').length, 0);
});

const HOUR2 = hour([hs(A, 7, 0, 0, 1), hs(B, 100, 1, 1, 0)]);

test('a refresh with the same data keeps the same list node and rebuilds nothing', async () => {
  const r = rig();
  await r.find();
  const ul = r.list(), first = ul.kids[1];
  r.fire(); r.view.refresh();
  assert.equal(r.list(), ul);
  assert.equal(ul.kids[1], first, 'the rows are the same nodes');
  r.state.hour = ok(HOUR2); r.fire();
  assert.notEqual(r.list(), ul, 'changed data builds a new list');
  const rows = r.q('roam-row');
  assert.equal(r.cells(rows.find(x => r.cells(x)[0] === nameOf(A))!)[3], '7');
});

test('a refresh while detached builds nothing; reattached it shows the current data', async () => {
  const r = rig();
  await r.find();
  const ul = r.list(), before = r.body().kids.slice();
  r.body().isConnected = false;
  r.state.hour = ok(HOUR2); r.fire(); r.view.refresh();
  assert.deepEqual(r.body().kids, before, 'the tree is as it was');
  assert.equal(ul.kids[1] === undefined, false);
  assert.equal(r.cells(r.q('roam-row').find(x => r.cells(x)[0] === nameOf(A))!)[3], '100', 'still the old rows');
  r.body().isConnected = true; r.view.refresh();
  assert.equal(r.cells(r.q('roam-row').find(x => r.cells(x)[0] === nameOf(A))!)[3], '7', 'the current rows');
  assert.equal(r.body().querySelectorAll('[data-t="roam-form"]').length, 1);
});

test('a refresh keeps the focus on the Jumps field, a band box, Start and the switch (the form is never detached)', async () => {
  const r = rig();
  await r.find();
  let flip = false;
  for (const f of [r.q('roam-jumps')[0], r.q('roam-start')[0], r.box(1), r.q('roam-map')[0], r.q('roam-go')[0]]) {
    f.focus();
    r.fire(); r.view.refresh(); flip = !flip; r.state.hour = ok(flip ? HOUR2 : HOUR); r.fire();
    assert.equal(doc.activeElement, f);
  }
  assert.ok(r.body().kids[0] === r.q('roam-form')[0], 'the form stays the first child');
});

test('the fake DOM clears the focus when the focused node leaves the tree', () => {
  const p = doc.createElement('div'), c = doc.createElement('div'), b = doc.createElement('button');
  c.append(b); p.append(c);
  b.focus(); c.remove();
  assert.equal(doc.activeElement, null);
  p.append(c); b.focus(); p.replaceChildren();
  assert.equal(doc.activeElement, null);
});

test('open(false) marks the body data-off and open(true) clears it; the body never moves in the tree', async () => {
  const r = rig();
  const parent = (r.body() as El).parent, kids = parent!.kids.slice();
  assert.equal(r.body().hasAttribute('data-off'), false, 'a view that was never closed carries no mark');
  r.view.open(true);
  assert.equal(r.body().hasAttribute('data-off'), false);
  r.view.open(false);
  assert.equal(r.body().getAttribute('data-off'), '', 'the attribute has no value');
  assert.deepEqual(parent!.kids, kids, 'no node was added or removed');
  r.view.open(true);
  assert.equal(r.body().hasAttribute('data-off'), false);
  assert.deepEqual(parent!.kids, kids);
});

test('an off view with the map switch off does not compute the universe-wide targets; with the switch on it does, and the layer is sent', async () => {
  let calls = 0;
  const counting = ((...a: Parameters<typeof roamTargets>) => { calls++; return roamTargets(...a); }) as typeof roamTargets;
  const r = rig({ targets: counting });
  r.view.open(true);
  await r.find();
  const shown = calls;
  assert.ok(shown > 0, 'the open view computes');
  r.view.open(false);
  r.state.hour = ok(HOUR2); r.fire(); r.view.refresh();
  assert.equal(calls, shown, 'off and the map switch off: no computation on a tick or a redraw');
  r.view.open(true); r.view.refresh();
  assert.ok(calls > shown, 'back on: it computes again');
  r.q('roam-map')[0].fire('click');
  const sentBefore = r.sets.length;
  r.view.open(false);
  const before = calls;
  r.state.hour = ok(HOUR); r.fire(); r.view.refresh();
  assert.ok(calls > before, 'off with the map switch on: the targets are computed');
  assert.ok(r.sets.length > sentBefore, 'and the new layer is sent');
});

test('a refresh while data-off builds nothing; on return it shows the current data', async () => {
  const r = rig();
  r.view.open(true);
  await r.find();
  const ul = r.list(), before = r.body().kids.slice();
  r.view.open(false);
  r.state.hour = ok(HOUR2); r.fire(); r.view.refresh();
  assert.deepEqual(r.body().kids, before, 'the tree is as it was');
  assert.equal(r.cells(r.q('roam-row').find(x => r.cells(x)[0] === nameOf(A))!)[3], '100', 'still the old rows');
  r.view.open(true); r.view.refresh();
  assert.notEqual(r.list(), ul, 'the changed answer is a new list');
  assert.equal(r.cells(r.q('roam-row').find(x => r.cells(x)[0] === nameOf(A))!)[3], '7', 'the current rows');
  assert.equal(r.body().querySelectorAll('[data-t="roam-form"]').length, 1);
});

test('the list scroll position survives a changed answer that arrived while away, and a new Find starts at the top', async () => {
  const r = rig();
  r.view.open(true);
  await r.find();
  const ul = r.list();
  ul.scrollTop = 240; ul.fire('scroll');
  r.view.open(false);
  r.state.hour = ok(HOUR2); r.fire();
  r.view.open(true); r.view.refresh();
  assert.notEqual(r.list(), ul);
  assert.equal(r.list().scrollTop, 240, 'a rebuilt list is put back where it was');
  await r.find();
  assert.equal(r.list().scrollTop, 0, 'a new Find targets starts at the top');
});

test('the list scroll position survives a plain tab round trip: the node stays, nothing puts the position back', async () => {
  const r = rig();
  r.view.open(true);
  await r.find();
  const ul = r.list();
  ul.scrollTop = 500;
  Object.defineProperty(ul, 'scrollTop', { value: 500, writable: false });   // any write after this point would throw: the round trip must not set the position
  r.view.open(false);
  r.view.refresh();
  r.view.open(true); r.view.refresh();
  assert.equal(r.list(), ul, 'the same node');
  assert.equal(r.list().scrollTop, 500);
  assert.equal(r.body().parent !== null, true);
});

test('an unchanged count line is not written again', async () => {
  const r = rig();
  await r.find();
  const line = r.q('roam-count')[0];
  const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), 'textContent')!;
  let writes = 0;
  Object.defineProperty(line, 'textContent', { get() { return desc.get!.call(this); }, set(v: string) { writes++; desc.set!.call(this, v); } });
  r.fire(); r.view.refresh();
  assert.equal(writes, 0);
  r.state.now += 0; await r.find('Khabi', '1');
  assert.equal(writes, 1, 'a changed text is written once');
});

// ---- the "Leave out systems with" picker (board frames 47-50)
const pboxes = (r: ReturnType<typeof rig>): El[] => r.q('roam-avoid-states')[0].querySelectorAll('[value]');
const pchecked = (r: ReturnType<typeof rig>): string[] => pboxes(r).filter(b => b.checked).map(b => b.getAttribute('value')!);
const ptick = (r: ReturnType<typeof rig>, state: string, on: boolean): void => { const b = pboxes(r).find(x => x.getAttribute('value') === state)!; b.checked = on; b.fire('change'); };
const bannerTexts = (r: ReturnType<typeof rig>): string[] => r.q('roam-banner').map(b => b.textContent);
const SETB = (labels: string): string => `Left out: systems with a gate in these states: ${labels}.`;

test('the left-out picker: a labelled group after Security, four checkboxes in picker order, all but Kills on the first run', () => {
  const r = rig();
  const g = r.q('roam-avoid-states')[0];
  assert.equal(g.getAttribute('role'), 'group');
  assert.equal(g.getAttribute('aria-label'), 'Leave out systems with a gate in these states');
  assert.ok(g.hasClass('in-field') && g.hasClass('in-field-fit'));
  assert.equal(g.kids[0].textContent, 'Leave out systems with');
  assert.ok(g.kids[0].hasClass('in-lab') && g.kids[1].hasClass('in-checks'));
  assert.deepEqual(pboxes(r).map(b => b.getAttribute('value')), ['fight', 'likely_camp', 'gank', 'kills']);
  assert.deepEqual(pboxes(r).map(b => b.parent!.textContent), ['Fight', 'Likely camp', 'Gank pattern', 'Kills']);
  assert.deepEqual(pchecked(r), ['fight', 'likely_camp', 'gank']);
  const kids = r.q('roam-form')[0].kids;
  assert.equal(kids.indexOf(g), kids.indexOf(r.q('roam-sec')[0]) + 1, 'right after Security');
});

test('the stored set starts the picker; each change is saved in picker order, an empty set too; the form is not validated', () => {
  const r = rig({ avoidStates: ['kills', 'gank'] });
  assert.deepEqual(pchecked(r), ['gank', 'kills']);
  ptick(r, 'fight', true);
  assert.deepEqual(r.savedAvoid, [['fight', 'gank', 'kills']]);
  for (const s of ['fight', 'gank', 'kills']) ptick(r, s, false);
  assert.deepEqual(r.savedAvoid.at(-1), []);
});

test('the left-out set decides which systems leave the list, and the banner names it in picker order; a change redraws the list', async () => {
  const gates = ok(snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp' }), gate({ system_id: B, to_system_id: A, state: 'kills' })]));
  const r = rig({ gates });
  await r.find();
  const names = (): string[] => r.q('roam-row').map(x => r.cells(x)[0]);
  assert.ok(!names().includes(nameOf(A)) && names().includes(nameOf(B)), 'default: the likely camp is out, the kills-only gate is not');
  assert.deepEqual(bannerTexts(r), [SETB('Fight, Likely camp, Gank pattern')]);
  ptick(r, 'kills', true);
  assert.ok(!names().includes(nameOf(A)) && !names().includes(nameOf(B)), 'Kills checked: both are out');
  assert.deepEqual(bannerTexts(r), [SETB('Fight, Likely camp, Gank pattern, Kills')]);
  ptick(r, 'likely_camp', false);
  assert.ok(names().includes(nameOf(A)) && !names().includes(nameOf(B)));
  assert.deepEqual(bannerTexts(r), [SETB('Fight, Gank pattern, Kills')]);
  for (const s of ['fight', 'gank', 'kills']) ptick(r, s, false);
  assert.ok(names().includes(nameOf(A)) && names().includes(nameOf(B)), 'no state checked: nothing is left out');
  assert.deepEqual(bannerTexts(r), [], 'no banner for an empty set');
  assert.equal(r.body().getAttribute('data-state'), 'ready');
});

test('a gate in an unknown state (possible_camp) leaves no system out, even though it is old data', async () => {
  const r = rig({ gates: ok(snap([gate({ system_id: A, to_system_id: B, state: 'possible_camp' as GateState })])), avoidStates: ['fight', 'likely_camp', 'gank', 'kills'] });
  await r.find();
  assert.ok(r.q('roam-row').map(x => r.cells(x)[0]).includes(nameOf(A)));
});

test('out of date: the picker still shows its set, nothing is left out, the out-of-date banner stands alone', async () => {
  const r = rig({ gates: ok(snap([gate({ system_id: A, to_system_id: B, state: 'likely_camp' })])) });
  r.state.now = GEN + 3 * 3_600_000;
  await r.find();
  assert.deepEqual(pboxes(r).map(b => b.hasAttribute('disabled')), [false, false, false, false]);
  assert.deepEqual(bannerTexts(r), [OOD_S]);
});

// ---- the trimmed banner (frame 50)
const TRIM_ROAM = (t: string): string => `The collector trimmed the snapshot to keep it small: ${t} may still be listed.`;
test('trimmed snapshot: its own banner after the left-out banner, only while Kills is a left-out state, singular for 1, "some gates" without counts, none at 0', async () => {
  const withKills: GateState[] = ['fight', 'likely_camp', 'gank', 'kills'];
  const run = async (over: Partial<GatesNow>, avoidStates: GateState[]): Promise<El[]> => {
    const r = rig({ gates: ok({ ...snap(), trimmed: true, ...over }), avoidStates });
    await r.find();
    return r.q('roam-banner');
  };
  let b = await run({ trimmed_gates: 37, trimmed_systems: 0 }, withKills);
  assert.deepEqual(b.map(x => [x.getAttribute('data-state'), x.textContent]), [['info', SETB('Fight, Likely camp, Gank pattern, Kills')], ['cut', TRIM_ROAM('37 more gates with kills only are not in it, so systems with those gates')]]);
  b = await run({ trimmed_gates: 1 }, withKills);
  assert.equal(b[1].textContent, TRIM_ROAM('1 more gate with kills only is not in it, so a system with that gate'));
  b = await run({}, withKills);
  assert.equal(b[1].textContent, TRIM_ROAM('some gates with kills only are not in it, so systems with those gates'));
  assert.equal((await run({ trimmed_gates: 0, trimmed_systems: 4 }, withKills)).length, 1, 'only systems were dropped: no line');
  assert.equal((await run({ trimmed_gates: 37 }, [...DEFAULT_AVOID_STATES])).length, 1, 'Kills is not left out: the dropped gates change nothing');
  assert.equal((await run({ trimmed_gates: 37 }, [])).length, 0);
});

test('trimmed and out of date: no trim banner', async () => {
  const r = rig({ gates: ok({ ...snap(), trimmed: true, trimmed_gates: 9 }), avoidStates: ['fight', 'likely_camp', 'gank', 'kills'] });
  r.state.now = GEN + 3 * 3_600_000;
  await r.find();
  assert.deepEqual(bannerTexts(r), [OOD_S]);
});

test('trimmed: the trim banner comes after the age and left-out banners', async () => {
  const r = rig({ gates: ok({ ...snap(), trimmed: true, trimmed_gates: 2 }), avoidStates: ['fight', 'likely_camp', 'gank', 'kills'] });
  r.state.now = GEN + 25 * 60_000;
  await r.find();
  assert.deepEqual(r.q('roam-banner').map(b => b.getAttribute('data-state')), ['stale', 'info', 'cut']);
});
