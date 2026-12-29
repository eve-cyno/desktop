import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, type El } from './fakedom.js';
import { bundled } from './bundled.js';
import type { DatasetView, GateRow, GateState, GatesNow, GatesProfile } from '../src/logic/datasets.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MapMarker } from '../src/logic/markers.js';
import { DEFAULT_SHOW_STATES } from '../src/logic/camps.js';

(globalThis as any).document = doc;
const { mountCamps } = await import('../src/pages/campsview.js');

function fixtureDir(): string {
  for (let up = 0; up < 8; up++) {
    const d = join(process.cwd(), ...Array(up).fill('..'), 'plugins', 'intel', 'test', 'fixtures');
    if (existsSync(d)) return d;
  }
  throw new Error('fixtures missing');
}
const u = bundled();
const idx = (n: string): number => u.byName.get(n.toLowerCase())!;
const id = (n: string): number => u.ids[idx(n)];
const NOW = Date.parse('2026-11-14T12:03:00Z');

const gate = (over: Partial<GateRow> & { system_id: number; to_system_id: number }): GateRow => ({
  state: 'kills', ship_kills_60m: 1, ship_kills_120m: 1, pod_kills_60m: 0, pod_kills_120m: 0, structure_kills_60m: 0,
  first_kill: '2026-11-14T11:30:00Z', last_kill: '2026-11-14T11:50:00Z', groups: 1, attackers: [], no_alliance_kills: 0,
  dictor_hic: false, smartbomb: false, max_attackers: 3, ...over,
});
const snap = (gates: GateRow[], feed: Partial<GatesNow['feed']> = {}): GatesNow => ({
  format: 'intel-gates-now', version: 1, generated_at: '2026-11-14T12:00:00Z', window_s: 7200, radius_m: 150000, credit: 'zKillboard; killmails are Fenris Creations game data (ESI)',
  feed: { newest_killmail_time: '2026-11-14T11:58:00Z', delay_p50_s: 240, delay_p90_s: 540, delay_samples: 400, ...feed }, gates, systems: [],
});
const ok = (data: GatesNow, stale = false): DatasetView<GatesNow> => ({ kind: 'ok', data, ageSec: 180, stale, feedBehind: false });
const GATES = [
  gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'likely_camp', ship_kills_60m: 4, ship_kills_120m: 4, pod_kills_60m: 2, pod_kills_120m: 2, attackers: [{ alliance_id: 2001, name: 'Example Alliance 1', kills: 3 }, { alliance_id: 2002, name: 'Example Alliance 2', kills: 1 }], dictor_hic: true }),
  gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'gank', ship_kills_60m: 3, ship_kills_120m: 3, attackers: [{ alliance_id: 2003, name: '', kills: 2 }], no_alliance_kills: 1 }),
  gate({ system_id: id('Perimeter'), to_system_id: id('Jita'), state: 'kills' }),
];

function rig(over: { gates?: DatasetView<GatesNow> | null; profile?: DatasetView<GatesProfile> | null; layer?: 'none' | 'ok' | 'missing'; origins?: { label: string; system: number; kind: 'character' | 'home' }[]; states?: GateState[]; mapOn?: boolean } = {}) {
  const wants: [string, boolean][] = [];
  const state = { gates: over.gates === undefined ? ok(snap(GATES)) : over.gates, profile: over.profile ?? null, layer: over.layer ?? 'ok', profileCalls: 0, now: NOW };
  const listeners: (() => void)[] = [];
  const saved: GateState[][] = [];
  const sets: MapMarker[][] = []; let offs = 0, wakes = 0;
  const savedMap: boolean[] = [];
  const parent = doc.createElement('div') as unknown as HTMLElement;
  const view = mountCamps(parent, {
    ctl: {
      want: (v, on) => { wants.push([v, on]); }, gatesNow: () => state.gates, profile: () => state.profile,
      loadProfile: () => { state.profileCalls++; return Promise.resolve(); }, onChange: f => { listeners.push(f); },
    },
    states: over.states ?? [...DEFAULT_SHOW_STATES], saveStates: v => { saved.push([...v]); },
    mapOn: over.mapOn ?? false, saveMapOn: on => { savedMap.push(on); },
    u, now: () => state.now, origins: () => over.origins ?? [{ label: 'Kel Marrow', system: idx('Tama'), kind: 'character' }, { label: 'Jita', system: idx('Jita'), kind: 'home' }],
    layer: state.layer === 'none' ? null : { set: m => { sets.push(m); }, off: () => { offs++; }, wake: () => { wakes++; }, state: () => (state.layer === 'missing' ? 'missing' : 'ok') },
  });
  const body = (): El => (parent as unknown as El).kids[0];
  const q = (hook: string): El[] => body().querySelectorAll(`[data-t="${hook}"]`);
  return { view, wants, state, sets, saved, savedMap, wakes: () => wakes, offs: () => offs, body, q, fire: () => { for (const f of listeners) f(); } };
}

test('open(true) asks for the camps data and open(false) lets it go', () => {
  const r = rig();
  r.view.open(true); r.view.open(false);
  assert.deepEqual(r.wants, [['camps', true], ['camps', false]]);
});

test('loading: no answer yet', () => {
  const r = rig({ gates: null });
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'loading');
  assert.equal(r.q('camps-state')[0].textContent, 'Loading gate campsAsking the data service.');
  assert.equal(r.q('camps-row').length, 0);
});

test('ready: the rows, sorted by jumps, the origins note, the footer and the credit', () => {
  const r = rig();
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  assert.equal(r.q('camps-origins')[0].textContent, 'By jumps from Kel Marrow and home Jita');
  const rows = r.q('camps-row');
  assert.equal(rows.length, 3);
  const first = rows[0].querySelectorAll('[data-t="camps-text"]');
  assert.equal(first.length, 0, 'rows start closed');
  assert.equal(rows[0].getAttribute('data-open'), '0');
  assert.match(rows[0].textContent, /^0 jLikely camp/);
  assert.match(rows[0].textContent, /Tama/);
  assert.match(rows[0].textContent, /Likely camp/);
  assert.match(rows[0].textContent, /4ships, 2 pods/);
  assert.match(rows[0].textContent, /Example Alliance 1 \(3\), Example Alliance 2 \(1\)/);
  assert.match(rows[0].textContent, /13m/);
  assert.match(rows[1].textContent, /Jita/);
  assert.match(rows[1].textContent, /an alliance not yet named \(2\), no alliance \(1\)/);
  assert.equal(r.q('foot-age')[0].textContent, 'Kills up to 11:58 UTC (5 min ago); snapshot 12:00 UTC.');
  assert.equal(r.q('foot-delay')[0].textContent, 'zKillboard published kills a median of 4 min after they happened (last 24 hours).');
  assert.equal(r.q('foot-caveat')[0].textContent, 'Only kills that reached zKillboard count; a camp that kills nothing is invisible.');
  assert.equal(r.q('foot-credit')[0].textContent, 'zKillboard; killmails are Fenris Creations game data (ESI)');
});

test('no origins: the note says so, the jumps column is empty and the rows are sorted by state', () => {
  const r = rig({ origins: [] });
  r.view.refresh();
  assert.equal(r.q('camps-origins')[0].textContent, 'No character online and no home system: sorted by state.');
  const rows = r.q('camps-row');
  assert.match(rows[0].textContent, /^–Likely camp/);
  assert.match(rows[1].textContent, /Gank pattern/);
});

test('the feed may be behind: the caveat sits in .in-behind', () => {
  const r = rig({ gates: ok(snap(GATES, { newest_killmail_time: '2026-11-14T11:40:00Z' })) });
  r.view.refresh();
  assert.equal(r.q('foot-age')[0].textContent, 'Kills up to 11:40 UTC (23 min ago); snapshot 12:00 UTC. The killmail feed may be behind.');
  const span = r.q('foot-age')[0].kids.find(k => k.hasClass('in-behind'))!;
  assert.equal(span.textContent, ' The killmail feed may be behind.');
});

test('a row opens to the exact sentence, and the 28-day profile is asked for and shown when it arrives', () => {
  const r = rig();
  r.view.refresh();
  const main = r.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0];
  main.fire('click');
  assert.equal(r.state.profileCalls, 1);
  const row = r.q('camps-row')[0];
  assert.equal(row.getAttribute('data-open'), '1');
  assert.equal(r.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, r.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0], 'the keyboard focus stays on the clicked row');
  assert.equal(r.q('camps-text')[0].textContent, 'Tama > Sivala gate in Tama (0.3 low-sec): 4 ship kills and 2 pods in the last 30 min, by Example Alliance 1 (3), Example Alliance 2 (1). Interdictor or HIC seen. Likely camp.');
  assert.equal(r.q('camps-profile').length, 0, 'nothing until the profile has arrived');
  const hours = Array.from({ length: 24 }, (_, h) => (h === 17 ? 6 : h >= 18 && h < 21 ? 5 : 0));
  r.state.profile = { kind: 'ok', ageSec: 1, stale: false, feedBehind: false, data: { format: 'intel-gates-profile', version: 1, generated_at: '2026-11-14T00:20:00Z', credit: 'c', window_start: 'a', window_end: 'b', history_days: 28, gates: [{ system_id: id('Tama'), to_system_id: id('Sivala'), ship_kills: 20, camp_days: 11, kill_days: 9, hours }] } };
  r.fire();
  assert.equal(r.q('camps-profile')[0].textContent, 'Ship kills on 9 of the last 28 days, busiest 17:00-18:00 UTC (6 of 20).');
  assert.equal(r.q('camps-row')[0].getAttribute('data-open'), '1', 'the open row stays open across the refresh');
  r.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].fire('click');
  assert.equal(r.q('camps-text').length, 0);
});

test('a short history is not special: no 7-day minimum, the days are the file\'s', () => {
  const r = rig({ profile: { kind: 'ok', ageSec: 1, stale: false, feedBehind: false, data: { format: 'intel-gates-profile', version: 1, generated_at: 'x', credit: 'c', window_start: 'a', window_end: 'b', history_days: 3, gates: [{ system_id: id('Tama'), to_system_id: id('Sivala'), ship_kills: 2, camp_days: 1, kill_days: 1, hours: [] }] } } });
  r.view.refresh();
  r.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].fire('click');
  assert.equal(r.q('camps-profile')[0].textContent, 'Ship kills on 1 of the last 3 days.');
  assert.ok(!r.body().textContent.includes('Too little history'));
});

test('a profile file without kill_days counts ship kills; a gate missing from a trimmed profile says so, from an untrimmed one reads zero days', () => {
  const prof = (over: object, gates: object[]) => ({ kind: 'ok' as const, ageSec: 1, stale: false, feedBehind: false, data: { format: 'intel-gates-profile' as const, version: 1, generated_at: 'x', credit: 'c', window_start: 'a', window_end: 'b', history_days: 28, gates, ...over } as GatesProfile });
  const g = [{ system_id: id('Tama'), to_system_id: id('Sivala'), ship_kills: 37, camp_days: 11, hours: [] }];
  const r = rig({ profile: prof({}, g) });
  r.view.refresh();
  r.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].fire('click');
  assert.equal(r.q('camps-profile')[0].textContent, '37 ship kills in the last 28 days.');
  const missing = rig({ profile: prof({ trimmed: true, trimmed_gates: 5 }, []) });
  missing.view.refresh();
  missing.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].fire('click');
  assert.equal(missing.q('camps-profile')[0].textContent, 'No profile for this gate: the profile was trimmed to keep it small.');
  const plain = rig({ profile: prof({}, []) });
  plain.view.refresh();
  plain.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].fire('click');
  assert.equal(plain.q('camps-profile')[0].textContent, 'No ship kills in the 28-day profile.', 'window_end "b" does not parse');
  const dated = rig({ profile: prof({ window_end: '2026-11-15T00:20:00Z' }, []) });
  dated.view.refresh();
  dated.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].fire('click');
  assert.equal(dated.q('camps-profile')[0].textContent, 'No ship kills in the 28-day profile up to 2026-11-15 00:20 UTC.');
});

test('empty: the empty answer, the snapshot line and the credit, nothing else', () => {
  const r = rig({ gates: ok(snap([])) });
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'empty');
  assert.equal(r.q('camps-state')[0].textContent, 'No kills seenNo kills seen on gates of New Eden in the last 2 hours. That is not proof of safety: only kills that reached zKillboard count.');
  assert.equal(r.q('foot-age')[0].textContent, 'Kills up to 11:58 UTC (5 min ago); snapshot 12:00 UTC.');
  assert.equal(r.q('foot-delay').length, 0);
  assert.equal(r.q('foot-caveat').length, 0);
  assert.equal(r.q('foot-credit').length, 1);
});

test('stale: the list stays and the banner says since when', () => {
  const r = rig({ gates: ok(snap(GATES), true) });
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  assert.equal(r.q('camps-row').length, 3);
  const b = r.q('camps-banner');
  assert.equal(b.length, 1);
  assert.equal(b[0].getAttribute('data-state'), 'stale');
  assert.equal(b[0].textContent, 'Not refreshed since 12:00 UTC. The data API is not available right now.');
});

test('newer, not published and unavailable show their sentence and no numbers', () => {
  const cases: [DatasetView<GatesNow>, string, string][] = [
    [{ kind: 'newer' }, 'newer', 'Published in a newer formatUpdate the app to read it. Nothing is shown from a format this version does not know.'],
    [{ kind: 'not_published' }, 'not_published', 'Not published on this server yetThe data API has not published this dataset yet.'],
    [{ kind: 'unavailable' }, 'unavailable', 'Not availableThe data API is not available right now.'],
  ];
  for (const [view, state, text] of cases) {
    const r = rig({ gates: view });
    r.view.refresh();
    assert.equal(r.body().getAttribute('data-state'), state);
    assert.equal(r.q('camps-state')[0].textContent, text);
    assert.equal(r.q('camps-row').length, 0);
    assert.equal(r.q('foot').length, 0);
  }
});

test('Show on map: on asks for mapCamps and draws info markers that renew with each refresh; off empties the layer', () => {
  const r = rig();
  r.view.refresh();
  const sw = r.q('camps-map')[0];
  assert.equal(sw.getAttribute('role'), 'switch');
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.equal(r.sets.length, 0, 'switched off: nothing is drawn');
  sw.fire('click');
  assert.deepEqual(r.wants.at(-1), ['mapCamps', true]);
  assert.equal(r.q('camps-map')[0].getAttribute('aria-checked'), 'true');
  assert.equal(r.sets.length, 1);
  assert.deepEqual(r.sets[0].map(m => [m.kind, m.label, m.expiresAt]), [['info', 'camp', NOW + 120_000], ['info', 'gank', NOW + 120_000]], 'one marker per camped system; a kills-only system gets none');
  r.state.now = NOW + 60_000;
  r.fire();
  assert.equal(r.sets.length, 2);
  assert.equal(r.sets[1][0].expiresAt, NOW + 180_000);
  r.q('camps-map')[0].fire('click');
  assert.deepEqual(r.wants.at(-1), ['mapCamps', false]);
  assert.equal(r.offs(), 2, 'off says so to the layer (the first refresh did too)');
  assert.equal(r.q('camps-map')[0].getAttribute('aria-checked'), 'false');
  r.fire();
  assert.equal(r.sets.length, 2, 'off again: no more markers');
});

test('Map missing: the switch is disabled, the banner says why, the list keeps working', () => {
  for (const layer of ['missing', 'none'] as const) {
    const r = rig({ layer });
    r.view.refresh();
    assert.equal(r.q('camps-row').length, 3);
    assert.ok(r.q('camps-map')[0].hasAttribute('disabled'));
    const b = r.q('camps-banner')[0];
    assert.equal(b.getAttribute('data-state'), 'info');
    assert.equal(b.textContent, 'The Map plugin is missing or off, so nothing is drawn on the map. The list keeps working.');
  }
});

test('a Map that goes missing while the switch is on: disabled and unchecked, nothing fetched, sent or written; the wish applies when it answers again', () => {
  const r = rig({ mapOn: true });
  r.view.refresh();
  assert.deepEqual(r.wants.at(-1), ['mapCamps', true]);
  const drawn = r.sets.length;
  r.state.layer = 'missing';
  r.fire();
  assert.deepEqual(r.wants.at(-1), ['mapCamps', false]);
  assert.equal(r.sets.length, drawn, 'nothing is sent to a Map that is gone');
  assert.equal(r.offs(), 0, 'and nothing relabels the layer');
  assert.equal(r.q('camps-row').length, 3);
  const sw = r.q('camps-map')[0];
  assert.ok(sw.hasAttribute('disabled'));
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.equal(r.q('camps-banner').length, 1);
  sw.fire('click');
  assert.deepEqual(r.savedMap, [], 'a missing Map writes nothing');
  r.state.layer = 'ok';
  r.fire();
  assert.deepEqual(r.wants.at(-1), ['mapCamps', true]);
  assert.equal(r.sets.length, drawn + 1, 'drawn again without a click');
  assert.equal(r.q('camps-map')[0].getAttribute('aria-checked'), 'true');
  assert.ok(!r.q('camps-map')[0].hasAttribute('disabled'));
});

test('a Map missing from the first refresh asks for no data and sends nothing', () => {
  const r = rig({ mapOn: true, layer: 'missing' });
  r.view.refresh();
  assert.deepEqual(r.wants, []);
  assert.equal(r.sets.length + r.offs(), 0);
  r.state.layer = 'ok';
  r.fire();
  assert.deepEqual(r.wants.at(-1), ['mapCamps', true]);
  assert.equal(r.sets.length, 1);
});

test('the stored switch on: markers go out without the tab ever being opened, and no list is built for a hidden view', () => {
  const r = rig({ mapOn: true });
  r.view.open(false);
  r.view.refresh();
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapCamps'), [['mapCamps', true]]);
  assert.equal(r.sets.length, 1);
  assert.deepEqual(r.sets[0].map(m => m.system).sort(), [id('Jita'), id('Tama')].sort());
  assert.equal(r.q('camps-row').length, 0, 'no list DOM while the view is off');
  assert.equal(r.body().kids.length, 0);
  r.view.open(true); r.view.refresh();
  assert.equal(r.q('camps-row').length, 3, 'the list is there once the tab opens');
});

test('an unchanged set is sent again only for the minute renewal', () => {
  const r = rig({ mapOn: true });
  r.view.refresh(); r.fire(); r.view.refresh();
  assert.equal(r.sets.length, 1);
  r.state.now = NOW + 30_000; r.fire();
  assert.equal(r.sets.length, 1);
  r.state.now = NOW + 60_000; r.fire();
  assert.equal(r.sets.length, 2);
  assert.equal(r.sets[1][0].expiresAt, NOW + 180_000);
});

test('a switch off from the start names the layer as off, once, and fetches nothing', () => {
  const r = rig({ mapOn: false });
  r.view.open(false);
  r.view.refresh(); r.fire(); r.state.now = NOW + 60_000; r.fire();
  assert.equal(r.offs(), 1);
  assert.equal(r.sets.length, 0);
  assert.deepEqual(r.wants.filter(w => w[0] === 'mapCamps'), []);
});

test('only a click writes the switch', () => {
  const r = rig({ mapOn: true });
  r.view.open(true); r.view.refresh(); r.fire();
  assert.deepEqual(r.savedMap, []);
  r.q('camps-map')[0].fire('click');
  assert.deepEqual(r.savedMap, [false]);
  r.q('camps-map')[0].fire('click');
  assert.deepEqual(r.savedMap, [false, true]);
});

test('a gate with a destination outside the universe shows with its id (the golden gates-now file)', () => {
  const golden = JSON.parse(readFileSync(join(fixtureDir(), 'intel-gates-now.v1.golden.json'), 'utf8')) as GatesNow;
  const known = golden.gates.filter(g => u.byId.has(g.system_id));
  assert.ok(known.length > 0 && known.some(g => !u.byId.has(g.to_system_id)));
  const r = rig({ gates: ok(golden) });
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  assert.ok(r.q('camps-row').length > 0);
  assert.ok(r.q('camps-row').some(row => /gate to 3100000\d/.test(row.textContent)));
});

test('every gate dropped (unknown systems, unknown states): the empty state, not an empty list', () => {
  const r = rig({ gates: ok(snap([gate({ system_id: 31000001, to_system_id: id('Sivala'), state: 'fight' }), gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'mystery' })])) });
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'empty');
  assert.equal(r.q('camps-row').length, 0);
});

test('a malformed row is skipped, and a refresh that cannot read the file keeps the page filled', () => {
  const bad = { ...GATES[0], attackers: 'x' } as unknown as GateRow;
  const r = rig({ gates: ok(snap([bad, GATES[1]])) });
  r.view.refresh();
  assert.equal(r.q('camps-row').length, 1);
  const broken = rig({ gates: ok({ ...snap(GATES), generated_at: 'not a date' }) });
  assert.doesNotThrow(() => broken.view.refresh());
  assert.ok(broken.q('camps-origins').length === 1 && broken.q('camps-map').length === 1, 'the tools stay');
  assert.equal(broken.body().getAttribute('data-state'), 'unavailable');
  assert.equal(broken.q('camps-state').length, 1);
});


test('text from the file goes in as text: a "<b>" alliance name and a control character never become markup', () => {
  const evil = 'Evil <b>bold</b>\u0007';
  const r = rig({ gates: ok(snap([gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'likely_camp', ship_kills_60m: 3, attackers: [{ alliance_id: 2001, name: evil, kills: 3 }] })])) });
  r.view.refresh();
  r.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].fire('click');
  const all = r.body().all();
  assert.ok(!all.some(e => e.tag === 'b' && e.textContent === 'bold'), 'no element made from the name');
  assert.ok(all.every(e => e.tag !== 'b' || e.parent?.hasClass('in-msg') === true));
  assert.ok(r.q('camps-row')[0].textContent.includes('Evil <b>bold</b> (3)'));
  assert.ok(r.q('camps-text')[0].textContent.includes('Evil <b>bold</b> (3)'));
  assert.ok(!/[\u0000-\u001f]/.test(r.q('camps-row')[0].textContent));
  r.q('camps-map')[0].fire('click');
  assert.ok(!/[\u0000-\u001f]/.test(r.sets[0][0].text ?? ''));
});

test('a refresh that cannot read the file logs once, takes the markers off the map and keeps the tools', () => {
  const r = rig();
  r.view.refresh();
  r.q('camps-map')[0].fire('click');
  assert.equal(r.sets.at(-1)!.length, 2);
  const warns: unknown[][] = [];
  const was = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a); };
  try {
    r.state.gates = ok({ ...snap(GATES), generated_at: 'not a date' });
    r.fire();
  } finally { console.warn = was; }
  assert.equal(r.body().getAttribute('data-state'), 'unavailable');
  assert.equal(warns.length, 1);
  assert.match(String(warns[0][0]), /^intel: gate camps could not be read/);
  assert.deepEqual(r.sets.at(-1), [], 'the old markers do not stay on the map');
  assert.equal(r.q('camps-origins').length, 1);
  assert.equal(r.q('camps-map').length, 1);
  assert.equal(r.q('camps-state').length, 1, 'the tools stay and one message follows, whatever the layout');
});

test('the unavailable page keeps the banner of a missing Map (layout counted, not hard-coded)', () => {
  const r = rig({ layer: 'missing', gates: ok({ ...snap(GATES), generated_at: 'not a date' }) });
  const was = console.warn; console.warn = () => undefined;
  try { r.view.refresh(); } finally { console.warn = was; }
  assert.equal(r.q('camps-banner').length, 1);
  assert.equal(r.q('camps-state').length, 1);
});

test('the Map is asked once, on the first open, never at mount', () => {
  const r = rig();
  r.view.refresh();
  assert.equal(r.wakes(), 0, 'mount asks nothing');
  r.view.open(true);
  assert.equal(r.wakes(), 1);
  r.view.open(false); r.view.open(true);
  assert.equal(r.wakes(), 1, 'a second open asks nothing');
  r.view.open(false);
  assert.equal(r.wakes(), 1, 'closing asks nothing');
});

test('the markers leave the map when the gates file turns non-ok; the layer stays, empty', () => {
  const r = rig();
  r.view.refresh();
  r.q('camps-map')[0].fire('click');
  assert.equal(r.sets.length, 1);
  r.state.gates = { kind: 'unavailable' };
  r.fire();
  assert.equal(r.sets.length, 2);
  assert.deepEqual(r.sets.at(-1), [], 'the old drawing must not outlive the answer');
  r.fire();
  assert.equal(r.sets.length, 2, 'emptied once');
});

// ---- snapshot age (rules of 2026-11-14)
const GEN = Date.parse('2026-11-14T12:00:00Z');
const OLD_S = 'This snapshot is 25 min old; camps may have changed.';
const OOD_S = 'Gate camp data is out of date (last update 3 h ago).';

test('old snapshot: a stale banner with the age sentence, rows kept', () => {
  const r = rig();
  r.state.now = GEN + 25 * 60_000;
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  const b = r.q('camps-banner');
  assert.equal(b.length, 1);
  assert.equal(b[0].getAttribute('data-state'), 'stale');
  assert.equal(b[0].textContent, OLD_S);
  assert.equal(r.q('camps-row').length, 3);
  assert.match(r.q('foot-age')[0].textContent, /^Kills up to 11:58 UTC \(27 min ago\); snapshot 12:00 UTC\.$/);
  const kids = r.body().kids;
  assert.ok(kids.indexOf(b[0]) < kids.findIndex(k => k.hasClass('in-head')), 'the banner comes before the list head');
});

test('old and empty: the banner first, then the empty message', () => {
  const r = rig({ gates: ok(snap([])) });
  r.state.now = GEN + 25 * 60_000;
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'empty');
  assert.equal(r.q('camps-banner')[0].textContent, OLD_S);
  assert.match(r.q('camps-state')[0].textContent, /^No kills seen/);
});

test('exactly 4 min is current: no age banner', () => {
  const r = rig();
  r.state.now = GEN + 4 * 60_000;
  r.view.refresh();
  assert.equal(r.q('camps-banner').length, 0);
});

test('out of date: no camps-row, the out-of-date message in camps-state, a one-line dated footer and the credit, data-state unavailable, the camps layer emptied', () => {
  const r = rig();
  r.q('camps-map');
  r.view.refresh();
  r.q('camps-map')[0].fire('click');
  assert.equal(r.sets.length, 1);
  r.state.now = GEN + 3 * 3_600_000;
  r.fire();
  assert.equal(r.body().getAttribute('data-state'), 'unavailable');
  assert.equal(r.q('camps-row').length, 0);
  assert.equal(r.body().all().filter(k => k.hasClass('in-head')).length, 0, 'no list head');
  assert.equal(r.q('camps-state').length, 1);
  assert.equal(r.q('camps-state')[0].textContent, `Out of date${OOD_S}`);
  assert.equal(r.q('camps-state')[0].kids[0].tag, 'b');
  assert.equal(r.q('foot-age')[0].textContent, 'Kills up to 2026-11-14 11:58 UTC; snapshot 2026-11-14 12:00 UTC.');
  assert.equal(r.q('foot-delay').length, 0);
  assert.equal(r.q('foot-caveat').length, 0);
  assert.equal(r.q('foot-credit').length, 1);
  assert.equal(r.q('camps-banner').length, 0);
  assert.equal(r.sets.length, 2);
  assert.deepEqual(r.sets.at(-1), [], 'the old drawing is gone, the layer stays');
});

test('out of date and empty: never No kills seen', () => {
  const r = rig({ gates: ok(snap([])) });
  r.state.now = GEN + 3 * 3_600_000;
  r.view.refresh();
  assert.ok(!r.body().textContent.includes('No kills seen'));
  assert.equal(r.q('camps-state')[0].textContent, `Out of date${OOD_S}`);
});

test('host stale and out of date: both the host-stale banner and the message', () => {
  const r = rig({ gates: ok(snap(GATES), true) });
  r.state.now = GEN + 3 * 3_600_000;
  r.view.refresh();
  assert.equal(r.q('camps-banner').length, 1);
  assert.equal(r.q('camps-banner')[0].textContent, 'Not refreshed since 12:00 UTC. The data API is not available right now.');
  assert.equal(r.q('camps-state')[0].textContent, `Out of date${OOD_S}`);
});

test('a negative age (the clock behind the file) is current', () => {
  const r = rig();
  r.state.now = GEN - 5 * 3_600_000;
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'ready');
  assert.equal(r.q('camps-banner').length, 0);
});

test('a refresh keeps the focus on the Show on map switch', () => {
  const r = rig();
  r.view.refresh();
  const sw = r.q('camps-map')[0];
  sw.focus(); r.fire(); r.view.refresh();
  assert.equal(doc.activeElement, sw);
  assert.equal(r.q('camps-map')[0], sw, 'the same node');
});

// ---- the "Show" picker (board frames 38-43)
const pboxes = (r: ReturnType<typeof rig>): El[] => r.q('camps-states')[0].querySelectorAll('[value]');
const pchecked = (r: ReturnType<typeof rig>): string[] => pboxes(r).filter(b => b.checked).map(b => b.getAttribute('value')!);
const ptick = (r: ReturnType<typeof rig>, state: string, on: boolean): void => { const b = pboxes(r).find(x => x.getAttribute('value') === state)!; b.checked = on; b.fire('change'); };
const cutBanners = (r: ReturnType<typeof rig>): string[] => r.q('camps-banner').filter(b => b.getAttribute('data-state') === 'cut').map(b => b.textContent);

test('the Show picker: a second .in-tools row under the origins row, a labelled group of four checkboxes in picker order, all four on the first run', () => {
  const r = rig();
  r.view.refresh();
  const g = r.q('camps-states')[0];
  assert.ok(g.hasClass('in-tools'));
  assert.equal(g.getAttribute('role'), 'group');
  assert.equal(g.getAttribute('aria-label'), 'States to show');
  assert.equal(g.kids[0].textContent, 'Show');
  assert.ok(g.kids[0].hasClass('in-lab') && g.kids[1].hasClass('in-checks'));
  assert.deepEqual(pboxes(r).map(b => b.getAttribute('value')), ['fight', 'likely_camp', 'gank', 'kills']);
  assert.deepEqual(pboxes(r).map(b => b.parent!.textContent), ['Fight', 'Likely camp', 'Gank pattern', 'Kills']);
  assert.ok(pboxes(r).every(b => b.type === 'checkbox' && b.parent!.hasClass('in-check')));
  assert.deepEqual(pchecked(r), ['fight', 'likely_camp', 'gank', 'kills']);
  const kids = r.body().kids;
  assert.ok(kids[0].hasClass('in-tools') && kids[1] === g, 'the origins row, then the picker row');
});

test('the stored set starts the picker and the list; each change is saved in picker order, an empty set too', () => {
  const r = rig({ states: ['gank', 'fight'] });
  r.view.refresh();
  assert.deepEqual(pchecked(r), ['fight', 'gank']);
  assert.equal(r.q('camps-row').length, 1, 'of the three gates only the Jita gank gate is in the stored set');
  ptick(r, 'kills', true);
  assert.deepEqual(r.saved, [['fight', 'gank', 'kills']]);
  for (const s of ['fight', 'gank', 'kills']) ptick(r, s, false);
  assert.deepEqual(r.saved.at(-1), []);
});

test('the list and the markers show only the checked states, and a change redraws them at once', () => {
  const r = rig();
  r.view.refresh();
  assert.equal(r.q('camps-row').length, 3);
  r.q('camps-map')[0].fire('click');
  assert.equal(r.sets.at(-1)!.length, 2, 'a marker for every camped system, none for the kills row');
  ptick(r, 'kills', false);
  assert.equal(r.q('camps-row').length, 2);
  assert.ok(!r.body().textContent.includes('Kills, no camp pattern'));
  assert.deepEqual(r.sets.at(-1)!.map(m => m.system).sort(), [id('Jita'), id('Tama')].sort(), 'the markers follow the list');
  ptick(r, 'likely_camp', false); ptick(r, 'fight', false);
  assert.equal(r.q('camps-row').length, 1);
  assert.match(r.q('camps-row')[0].textContent, /Gank pattern/);
  assert.deepEqual(r.sets.at(-1)!.map(m => m.system), [id('Jita')]);
});

test('no state checked: "No gates listed" / "No state is checked.", no footer, nothing drawn, the layer emptied', () => {
  const r = rig();
  r.view.refresh();
  r.q('camps-map')[0].fire('click');
  for (const s of ['fight', 'likely_camp', 'gank']) ptick(r, s, false);
  ptick(r, 'kills', false);
  assert.equal(r.body().getAttribute('data-state'), 'empty');
  assert.equal(r.q('camps-state')[0].textContent, 'No gates listedNo state is checked.');
  assert.equal(r.q('foot').length, 0);
  assert.equal(r.q('camps-row').length, 0);
  assert.deepEqual(r.sets.at(-1), [], 'the old drawing is gone');
});

test('nothing in the checked states while other states have kills: the sentence names the labels, singular for one, and counts the other gates; footer line 1 and the credit', () => {
  const r = rig({ states: ['gank'], gates: ok(snap([GATES[0], GATES[2]])) });
  r.view.refresh();
  assert.equal(r.body().getAttribute('data-state'), 'empty');
  assert.equal(r.q('camps-state')[0].textContent, 'No gates listedNo gate is in the checked state (Gank pattern); 2 gates had kills in the last 2 hours in other states. Check those states to list them. That is not proof of safety: only kills that reached zKillboard count.');
  assert.equal(r.q('foot-age')[0].textContent, 'Kills up to 11:58 UTC (5 min ago); snapshot 12:00 UTC.');
  assert.equal(r.q('foot-delay').length, 0); assert.equal(r.q('foot-caveat').length, 0);
  assert.equal(r.q('foot-credit').length, 1);
  const two = rig({ states: ['gank', 'fight'], gates: ok(snap([GATES[2]])) });
  two.view.refresh();
  assert.equal(two.q('camps-state')[0].textContent, 'No gates listedNo gate is in the checked states (Fight, Gank pattern); 1 gate had kills in the last 2 hours in other states. Check those states to list them. That is not proof of safety: only kills that reached zKillboard count.');
});

test('the other-states count adds trimmed_gates while Kills is unchecked, "or more" without counts, and nothing while Kills is checked', () => {
  const g = (over: Partial<GatesNow>): DatasetView<GatesNow> => ok({ ...snap([GATES[2], GATES[0]]), trimmed: true, ...over });
  const text = (r: ReturnType<typeof rig>): string => r.q('camps-state')[0].textContent;
  const base = (n: string): string => `No gates listedNo gate is in the checked state (Gank pattern); ${n} had kills in the last 2 hours in other states. Check those states to list them. That is not proof of safety: only kills that reached zKillboard count.`;
  const a = rig({ states: ['gank'], gates: g({ trimmed_gates: 5, trimmed_systems: 0 }) }); a.view.refresh();
  assert.equal(text(a), base('7 gates'));
  const b = rig({ states: ['gank'], gates: g({}) }); b.view.refresh();
  assert.equal(text(b), base('2 or more gates'));
  const c = rig({ states: ['gank'], gates: ok({ ...snap([GATES[2]]), trimmed: true, trimmed_gates: 0 }) }); c.view.refresh();
  assert.equal(text(c), base('1 gate'));
  const d = rig({ states: ['gank'], gates: ok({ ...snap([GATES[2]]), trimmed: true, trimmed_gates: 3 }) }); d.view.refresh();
  assert.equal(text(d), base('4 gates'));
  assert.equal(cutBanners(a).length, 1, 'the empty (below) answer carries the trim banner whatever the Show set is');
});

test('a list with rows shows no below-threshold sentence; an empty file keeps its own empty sentence even with a state unchecked', () => {
  const r = rig({ states: ['fight'], gates: ok(snap([])) });
  r.view.refresh();
  assert.equal(r.q('camps-state')[0].textContent, 'No kills seenNo kills seen on gates of New Eden in the last 2 hours. That is not proof of safety: only kills that reached zKillboard count.');
});

test('the empty sentence names the file window: 30 min for a 1800 s window', () => {
  const r = rig({ gates: ok({ ...snap([]), window_s: 1800 }) });
  r.view.refresh();
  assert.equal(r.q('camps-state')[0].textContent, 'No kills seenNo kills seen on gates of New Eden in the last 30 min. That is not proof of safety: only kills that reached zKillboard count.');
});

// ---- the trimmed banner (frames 42 and 43)
const T37 = '37 more gates with kills only, anywhere in New Eden, not listed: the collector trimmed the snapshot to keep it small.';
test('trimmed snapshot: a cut banner after the stale banner and before the list head; singular; without counts; none for only systems or when Kills is unchecked', () => {
  const t = (over: Partial<GatesNow>, states?: GateState[], stale = false) => { const r = rig({ states, gates: ok({ ...snap(GATES), trimmed: true, ...over }, stale) }); r.view.refresh(); return r; };
  let r = t({ trimmed_gates: 37, trimmed_systems: 2 }, undefined, true);
  assert.deepEqual(r.q('camps-banner').map(b => [b.getAttribute('data-state'), b.textContent.slice(0, 20)]), [['stale', 'Not refreshed since '], ['cut', '37 more gates with k']]);
  assert.equal(cutBanners(r)[0], T37);
  const kids = r.body().kids;
  assert.ok(kids.indexOf(r.q('camps-banner')[1]) < kids.findIndex(k => k.hasClass('in-head')));
  assert.equal(cutBanners(t({ trimmed_gates: 1 }))[0], '1 more gate with kills only, anywhere in New Eden, not listed: the collector trimmed the snapshot to keep it small.');
  assert.equal(cutBanners(t({}))[0], 'More gates with kills only, anywhere in New Eden, may be missing: the collector trimmed the snapshot to keep it small.');
  assert.deepEqual(cutBanners(t({ trimmed_gates: 0, trimmed_systems: 6 })), []);
  assert.deepEqual(cutBanners(t({ trimmed_gates: 37 }, ['fight', 'likely_camp', 'gank'])), [], 'Kills unchecked: nothing checked is missing');
  r = t({ trimmed_gates: 37 }, ['kills']);
  assert.deepEqual(cutBanners(r), [T37], 'Kills checked alone');
  const plain = rig(); plain.view.refresh();
  assert.deepEqual(cutBanners(plain), [], 'a file that is not trimmed: none');
});

test('trimmed and out of date: no trim banner; trimmed and empty: the banner still comes', () => {
  const od = rig({ gates: ok({ ...snap(GATES), trimmed: true, trimmed_gates: 3 }) });
  od.state.now = GEN + 3 * 3_600_000;
  od.view.refresh();
  assert.deepEqual(cutBanners(od), []);
  const empty = rig({ gates: ok({ ...snap([]), trimmed: true, trimmed_gates: 3 }) });
  empty.view.refresh();
  assert.equal(cutBanners(empty).length, 1);
});

test('the row sentence: three alliances and "2 more alliances"; the fight sentence over camp_window_s; the extra sentence', () => {
  const g = gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'fight', ship_kills_60m: 9, ship_kills_120m: 9, pod_kills_60m: 3, pod_kills_120m: 3, structure_kills_60m: 1, groups: 5, no_alliance_kills: 1,
    attackers: [{ alliance_id: 1, name: 'A1', kills: 5 }, { alliance_id: 2, name: 'A2', kills: 3 }, { alliance_id: 3, name: 'A3', kills: 2 }] });
  const r = rig({ gates: ok({ ...snap([g]), camp_window_s: 1800 }) });
  r.view.refresh();
  assert.match(r.q('camps-row')[0].textContent, /A1 \(5\), A2 \(3\), A3 \(2\), 2 more alliances, no alliance \(1\)/);
  r.q('camps-row')[0].querySelectorAll('[aria-expanded]')[0].fire('click');
  assert.equal(r.q('camps-text')[0].textContent, 'Tama > Sivala gate in Tama (0.3 low-sec): 9 ship kills, 3 pods and 1 structure kill in the last 30 min, by A1 (5), A2 (3), A3 (2), 2 more alliances and attackers in no alliance (1). A fight, not a camp.');
});

test('a well-formed row in a state this reader does not know counts into the below sentence, as in the data tool (possible_camp, mystery)', () => {
  const below = `No gates listedNo gate is in the checked states (Fight, Likely camp, Gank pattern, Kills); 1 gate had kills in the last 2 hours in other states. Check those states to list them. That is not proof of safety: only kills that reached zKillboard count.`;
  for (const state of ['possible_camp', 'mystery']) {
    const r = rig({ gates: ok(snap([gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: state as GateState })])) });
    r.view.refresh();
    assert.equal(r.q('camps-state')[0].textContent, below, state);
  }
  const unknownSystem = rig({ gates: ok(snap([gate({ system_id: 31000001, to_system_id: id('Sivala'), state: 'mystery' as GateState })])) });
  unknownSystem.view.refresh();
  assert.match(unknownSystem.q('camps-state')[0].textContent, /^No kills seen/, 'a gate in an unknown system counts nowhere');
});

test('a trimmed file with Kills unchecked and no row in a shown state still shows the trim banner on the empty path', () => {
  const r = rig({ states: ['fight', 'gank'], gates: ok({ ...snap([]), trimmed: true, trimmed_gates: 4 }) });
  r.view.refresh();
  assert.match(r.q('camps-state')[0].textContent, /^No kills seen/);
  assert.deepEqual(cutBanners(r), ['4 more gates with kills only, anywhere in New Eden, not listed: the collector trimmed the snapshot to keep it small.']);
  const none = rig({ states: [], gates: ok({ ...snap([]), trimmed: true, trimmed_gates: 4 }) });
  none.view.refresh();
  assert.equal(cutBanners(none).length, 1, 'no state checked: the banner too');
});

test('a gate in possible_camp (a file of the old writer) is not listed', () => {
  const r = rig({ gates: ok(snap([gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'possible_camp' as GateState })])) });
  r.view.refresh();
  assert.equal(r.q('camps-row').length, 0);
  assert.equal(r.body().getAttribute('data-state'), 'empty');
});

test('the picker is built once: a redraw keeps the node and the focus on a checkbox', () => {
  const r = rig();
  r.view.refresh();
  const g = r.q('camps-states')[0], box = pboxes(r)[1];
  box.focus(); r.fire(); r.view.refresh();
  assert.equal(r.q('camps-states')[0], g);
  assert.equal(doc.activeElement, box);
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

test('a newer kill on a shown gate is sent at once: the Map card counts the age from it', () => {
  const r = rig({ mapOn: true });
  r.view.refresh();
  assert.equal(r.sets.length, 1);
  r.state.gates = ok(snap(GATES.map(g => ({ ...g, last_kill: '2026-11-14T12:01:00Z' }))));
  r.state.now = NOW + 5_000; r.fire();
  assert.equal(r.sets.length, 2);
  assert.ok(r.sets[1].every(m => m.at === Date.parse('2026-11-14T12:01:00Z')));
});
