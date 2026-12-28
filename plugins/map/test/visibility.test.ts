import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexOf } from '../src/data/universe.js';
import { LayerStore, USER } from '../src/logic/layers.js';
import { layerKey, Visibility } from '../src/logic/visibility.js';
import { cardModel } from '../src/logic/card.js';
import { Prefs, defaultPrefs } from '../src/app/prefs.js';
import { bundled } from './bundled.js';
import { clock } from './clock.js';

const u = bundled();
const JITA = 30000142, PERI = 30000144, AMARR = 30002187, TURNUR = 30002086;
const OWNER = 'dev.evecyno.intel';
const NOW = 1_790_000_000_000;
const store = () => new LayerStore(u, () => NOW);
const none = { hidden: [], kinds: null, tags: null };

test('layerKey is the JSON pair', () => assert.equal(layerKey('a.b', 'x'), '["a.b","x"]'));

test('only shown hostile markers feed the dots, summed per system', () => {
  const s = store(), j = indexOf(u, JITA), a = indexOf(u, AMARR);
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [
    { id: 'h1', system: JITA, kind: 'hostile', count: 5 }, { id: 'h2', system: JITA, kind: 'hostile' },
    { id: 'r', system: JITA, kind: 'report', count: 12 }, { id: 'f', system: AMARR, kind: 'friendly', count: 3 },
  ] });
  const ov = new Visibility(none).overlay(s, -1);
  assert.equal(ov.dots!.get(j), 6);
  assert.equal(ov.dots!.has(a), false);
  assert.equal(ov.badges.get(j), 18, 'the badge still sums every kind');
});
test('the known ships of shown hostile markers add up per class and system', () => {
  const s = store(), j = indexOf(u, JITA), a = indexOf(u, AMARR);
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [
    { id: 'h1', system: JITA, kind: 'hostile', count: 5, ships: [{ class: 'cruiser', count: 2 }] }, { id: 'h2', system: JITA, kind: 'hostile', count: 3, ships: [{ class: 'cruiser', count: 1 }, { class: 'frigate', count: 1 }] },
    { id: 'h3', system: AMARR, kind: 'hostile', count: 2 }, { id: 'r', system: AMARR, kind: 'report', count: 9, ships: [{ class: 'carrier', count: 9 }] },
  ] });
  const ov = new Visibility(none).overlay(s, -1);
  assert.deepEqual([...ov.classes!.get(j)!], [['cruiser', 3], ['frigate', 1]]);
  assert.equal(ov.classes!.has(a), false, 'a report marker has no marks, and no ships');
  assert.equal(new Visibility({ ...none, hidden: [layerKey(OWNER, 'a')] }).overlay(s, -1).classes!.size, 0);
});
test('a list above the marker\'s count is cut to it, the heaviest class first', () => {
  const s = store(), j = indexOf(u, JITA);
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [{ id: 'h', system: JITA, kind: 'hostile', count: 3, ships: [{ class: 'frigate', count: 5 }, { class: 'dreadnought', count: 2 }] }] });
  assert.deepEqual([...new Visibility(none).overlay(s, -1).classes!.get(j)!], [['dreadnought', 2], ['frigate', 1]]);
});
test('count 0 adds no dots; a hidden layer and a kind filter remove them', () => {
  const s = store();
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [{ id: 'z', system: PERI, kind: 'hostile', count: 0 }, { id: 'h', system: JITA, kind: 'hostile', count: 3, tags: ['nv'] }] });
  assert.equal(new Visibility(none).overlay(s, -1).dots!.has(indexOf(u, PERI)), false);
  assert.equal(new Visibility({ ...none, hidden: [layerKey(OWNER, 'a')] }).overlay(s, -1).dots!.size, 0);
  assert.equal(new Visibility({ ...none, kinds: ['report'] }).overlay(s, -1).dots!.size, 0);
  assert.equal(new Visibility({ ...none, tags: ['gate'] }).overlay(s, -1).dots!.size, 0);
  assert.equal(new Visibility({ ...none, tags: ['nv'] }).overlay(s, -1).dots!.size, 1);
});

test('hidden layer stays hidden after setLayer and after reload', async () => {
  const s = store();
  const put = () => s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [{ id: 'm1', system: JITA, kind: 'report' }], routes: [{ id: 'r', type: 'gate', legs: [JITA, PERI] }] });
  put();
  // The user hides the layer: it is stored by key, in the prefs.
  const prefs = { ...defaultPrefs(), hidden: [layerKey(OWNER, 'a')] };
  let v = new Visibility(prefs);
  assert.equal(v.overlay(s, -1).badges.size, 0);
  assert.equal(v.overlay(s, -1).routes.length, 0);
  // The consumer sends the layer again: a new Layer object, the same key, still hidden.
  put();
  assert.equal(v.isLayerShown(OWNER, 'a'), false);
  assert.equal(v.overlay(s, -1).badges.size, 0);
  assert.equal(v.overlay(s, -1).routes.length, 0);
  // A reload: the prefs go through storage and come back, the store is empty and refilled by the consumer.
  const mem = new Map<string, unknown>(); const cl = clock();
  const storage = { get: async ({ key }: { key: string }) => JSON.parse(JSON.stringify(mem.get(key) ?? null)), set: async ({ key, value }: { key: string; value: unknown }) => { mem.set(key, JSON.parse(JSON.stringify(value))); return true as const; } };
  const w = new Prefs(storage, (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); });
  await w.load(); w.save(prefs); await w.flush();
  const back = await new Prefs(storage).load();
  v = new Visibility(back);
  const s2 = store();
  s2.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [{ id: 'm1', system: JITA, kind: 'report' }] });
  assert.equal(v.isLayerShown(OWNER, 'a'), false);
  assert.equal(v.overlay(s2, -1).badges.size, 0);
  // Another layer of the same consumer is not hidden with it.
  s2.setLayer(OWNER, { layerId: 'b', label: 'Other', markers: [{ id: 'm1', system: JITA, kind: 'report' }] });
  assert.equal(v.overlay(s2, -1).badges.size, 1);
});

test('kind and tag filters hide markers but keep the layer row', () => {
  const s = store();
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [
    { id: 'h', system: JITA, kind: 'hostile', tags: ['Fleet'] }, { id: 'r', system: PERI, kind: 'report', tags: ['No visual'] }, { id: 'n', system: AMARR, kind: 'report' }] });
  const at = (v: Visibility) => [...v.overlay(s, -1).badges.keys()].sort((a, b) => a - b);
  const [j, p, a] = [JITA, PERI, AMARR].map(id => indexOf(u, id));
  assert.deepEqual(at(new Visibility(none)), [j, p, a].sort((x, y) => x - y));
  assert.deepEqual(at(new Visibility({ ...none, kinds: ['hostile'] })), [j]);
  assert.deepEqual(at(new Visibility({ ...none, kinds: ['hostile', 'report'] })), [j, p, a].sort((x, y) => x - y));   // kinds OR
  assert.deepEqual(at(new Visibility({ ...none, tags: ['Fleet', 'No visual'] })), [j, p].sort((x, y) => x - y));       // tags OR
  assert.deepEqual(at(new Visibility({ ...none, kinds: ['report'], tags: ['Fleet', 'No visual'] })), [p]);            // the groups AND
  assert.deepEqual(at(new Visibility({ ...none, kinds: ['ping'] })), []);
  assert.equal(s.layers().length, 1);   // the layer is still there for its row
  assert.equal(new Visibility({ ...none, kinds: ['ping'] }).isLayerShown(OWNER, 'a'), true);
});

test('badge sums counts of shown markers per system', () => {
  const s = store();
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [
    { id: '1', system: JITA, kind: 'report', count: 3 }, { id: '2', system: JITA, kind: 'hostile' }, { id: '3', system: JITA, kind: 'hostile', count: 4 }, { id: '4', system: PERI, kind: 'info', count: 0 }] });
  s.setLayer('dev.evecyno.fleet', { layerId: 'f', label: 'Fleet', markers: [{ id: '1', system: JITA, kind: 'ping', count: 10 }] });
  const j = indexOf(u, JITA);
  assert.equal(new Visibility(none).overlay(s, -1).badges.get(j), 18);
  assert.equal(new Visibility({ ...none, kinds: ['hostile'] }).overlay(s, -1).badges.get(j), 5);
  assert.equal(new Visibility({ ...none, hidden: [layerKey('dev.evecyno.fleet', 'f')] }).overlay(s, -1).badges.get(j), 8);
  assert.equal(new Visibility(none).overlay(s, 7).hover, 7);
});

test('routes: consumer routes and the user route are told apart and follow hiding', () => {
  const s = store();
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', routes: [{ id: 'r', type: 'gate', legs: [JITA, PERI] }] });
  s.setLayer(USER, { layerId: 'route', label: 'Your route', routes: [{ id: 'r', type: 'gate', legs: [PERI, JITA] }] });
  const ov = new Visibility(none).overlay(s, -1);
  assert.deepEqual(ov.routes, [[indexOf(u, JITA), indexOf(u, PERI)]]);
  assert.deepEqual(ov.userRoute, [indexOf(u, PERI), indexOf(u, JITA)]);
  const h = new Visibility({ ...none, hidden: [layerKey(USER, 'route')] }).overlay(s, -1);
  assert.equal(h.userRoute, null); assert.equal(h.routes.length, 1);
});

test('count 0 (allowed by the contract) keeps the ring and draws no badge', async () => {
  const { drawOverlay } = await import('../src/render/draw.js');
  const { universeScene } = await import('../src/render/views.js');
  const { fit } = await import('../src/render/camera.js');
  const { readStyle } = await import('../src/render/style.js');
  const s = store();
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [{ id: 'z', system: JITA, kind: 'report', count: 0 }, { id: 'c', system: AMARR, kind: 'report', count: 2 }] });
  const ov = new Visibility(none).overlay(s, -1);
  assert.equal(ov.badges.get(indexOf(u, JITA)), 0);
  const scene = universeScene(u), cam = fit(scene.bounds, 800, 600, 1);
  const calls: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k: string) => (k === 'measureText' ? () => ({ width: 6 }) : k in t ? t[k] : (...a: unknown[]) => { calls.push(k === 'fillText' ? `fillText ${a[0]}` : k); } ), set: (t, k: string, v) => { t[k] = v; return true; } });
  drawOverlay(ctx as never, u, scene, cam, readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#fff')), ov);
  assert.equal(calls.filter(c => c === 'arc').length, 2, 'two rings');
  assert.deepEqual(calls.filter(c => c.startsWith('fillText')), ['fillText 2']);
});

test('VIS-card-hidden-layer / kind / tag / more-count: the hover card lists only shown markers', () => {
  const s = store(), i = indexOf(u, JITA);
  s.setLayer('a.one', { layerId: 'x', label: 'X', markers: [{ id: 'm1', system: JITA, kind: 'hostile', label: 'seen-A', tags: ['red'] }] });
  s.setLayer('b.two', { layerId: 'y', label: 'Y', markers: [{ id: 'm2', system: JITA, kind: 'info', label: 'seen-B', tags: ['blue'] }] });
  const labels = (v: Visibility) => v.markersAt(s, i).map(m => m.label).sort();
  assert.deepEqual(labels(new Visibility(none)), ['seen-A', 'seen-B']);
  assert.deepEqual(labels(new Visibility({ ...none, hidden: [layerKey('a.one', 'x')] })), ['seen-B']);
  assert.deepEqual(labels(new Visibility({ ...none, kinds: ['hostile'] })), ['seen-A']);
  assert.deepEqual(labels(new Visibility({ ...none, tags: ['blue'] })), ['seen-B']);
  const six = store();
  six.setLayer('a.one', { layerId: 'x', label: 'X', markers: Array.from({ length: 6 }, (_, k) => ({ id: `s${k}`, system: JITA, kind: 'info' as const })) });
  six.setLayer('b.two', { layerId: 'y', label: 'Y', markers: [{ id: 'h1', system: JITA, kind: 'info' }, { id: 'h2', system: JITA, kind: 'info' }] });
  const shown = new Visibility({ ...none, hidden: [layerKey('b.two', 'y')] }).markersAt(six, i);
  assert.equal(shown.length, 6);
  assert.equal(cardModel(u, i, shown, NOW).more, 1);
});

import { areaRows } from '../src/logic/card.js';
test('areas ride with their sub-layer: a hidden sub-layer draws none and the kind and tag filters do not touch them', () => {
  const s = store();
  s.setLayer(OWNER, { layerId: 'a', label: 'A', areas: { legend: 'Heat', scale: 'heat', items: [{ id: 'i', scope: 'system', ids: [JITA], value: 3, label: 'L', text: 'T' }] } });
  s.setLayer(OWNER, { layerId: 'b', label: 'B', areas: { legend: 'Div', scale: 'diverging', min: -10, max: 10, items: [{ id: 'i', scope: 'system', ids: [JITA], value: 7.25 }] } });
  assert.deepEqual(new Visibility(none).overlay(s, -1).areas!.map(a => a.layerId), ['a', 'b']);
  assert.deepEqual(new Visibility({ ...none, hidden: [layerKey(OWNER, 'a')] }).overlay(s, -1).areas!.map(a => a.layerId), ['b']);
  assert.equal(new Visibility({ ...none, kinds: ['hostile'], tags: ['x'] }).overlay(s, -1).areas!.length, 2);
  const j = indexOf(u, JITA), shown = new Visibility(none).areasShown(s);
  assert.deepEqual(areaRows(u, shown, j), [{ scale: 'heat', step: 5, legend: 'Heat', value: '3', text: 'L: T' }, { scale: 'diverging', step: 5, legend: 'Div', value: '+7.3' }]);
  assert.deepEqual(areaRows(u, shown, indexOf(u, PERI)), [], 'a system no area shades gets no row');
  assert.deepEqual(cardModel(u, j, [], NOW, areaRows(u, shown, j)).areas.length, 2);
});

// The connections source (board "Layers"): a source is hidden by its own key, and hiding it hides what it put on the map.
import { ConnectionStore } from '../src/logic/connections.js';
import { sourceKey } from '../src/logic/visibility.js';
test('hiding the source hides its markers and its proposal', () => {
  const s = store(), j = indexOf(u, JITA);
  const cs = new ConnectionStore(u, () => NOW);
  cs.set(OWNER, { asOf: NOW, credit: 'EVE-Scout', policy: { propose: true }, connections: [
    { id: 'c1', hub: 'thera', system: JITA, maxShip: 'xlarge', eol: false, expiresAt: NOW + 3_600_000, sigExit: 'AAA-111' },
    { id: 'c2', hub: 'turnur', system: AMARR, maxShip: 'medium', eol: true, expiresAt: NOW + 3_600_000 },
  ] });
  s.setLayer(OWNER, { layerId: 'a', label: 'Intel', markers: [{ id: 'm', system: PERI, kind: 'report', count: 2 }] });
  const shown = new Visibility(none);
  assert.equal(sourceKey(OWNER), '["dev.evecyno.intel",null]');
  assert.equal(shown.isSourceShown(OWNER), true);
  const ov = shown.overlay(s, -1, cs);
  assert.equal(ov.connections!.exits.length, 2);
  assert.deepEqual(ov.connections!.exits.map(e => [e.idx, e.hub, e.size, e.eol]), [[j, 'thera', 'XL', false], [indexOf(u, AMARR), 'turnur', 'M', true]]);
  assert.equal(ov.connections!.lines.length, 1, 'a Turnur exit has its line');
  assert.equal(ov.connections!.turnur, indexOf(u, TURNUR));
  assert.equal(ov.badges.get(indexOf(u, PERI)), 2);

  const off = new Visibility({ ...none, hidden: [sourceKey(OWNER)] });
  assert.equal(off.isSourceShown(OWNER), false);
  assert.deepEqual([...off.hiddenSources()], [OWNER]);
  const ov2 = off.overlay(s, -1, cs);
  assert.equal(ov2.badges.size, 0, 'its markers are gone');
  assert.equal(ov2.connections!.exits.length, 0, 'its connections and its proposal are gone');
  assert.equal(ov2.connections!.turnur, null);
  assert.equal(off.markersAt(s, indexOf(u, PERI)).length, 0);
  assert.equal(off.isLayerShown(OWNER, 'a'), false);
  assert.equal(off.isLayerShown('other.owner', 'a'), true, 'another owner is untouched');
  assert.equal(new Visibility({ ...none, hidden: [layerKey(OWNER, 'a')] }).isSourceShown(OWNER), true, 'hiding one layer keeps the source');
  assert.equal(cs.usable({ hidden: off.hiddenSources() }).count, 0, 'a search skips the hidden source');
});
