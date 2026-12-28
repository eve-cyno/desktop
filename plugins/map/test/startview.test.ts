import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREFS_KEY, Prefs, defaultPrefs, parsePrefs } from '../src/app/prefs.js';
import { startView } from '../src/logic/startview.js';
import { indexOf } from '../src/data/universe.js';
import { bundled } from './bundled.js';

const u = bundled();
const FORGE = [...u.regions.values()].find(r => r.name === 'The Forge')!.id;
const JITA = 30000142;
const saved = (over: Partial<ReturnType<typeof defaultPrefs>> = {}) => ({ ...defaultPrefs(), ...over });

test('first run (the defaults) opens New Eden fit-all', () => {
  assert.deepEqual(startView(defaultPrefs(), u), { view: 'universe', regionId: null, centre: -1 });
});
test('the last viewed region is where the map opens, even when New Eden was the tab at quit', () => {
  assert.deepEqual(startView(saved({ view: 'universe', regionId: FORGE }), u), { view: 'region', regionId: FORGE, centre: -1 });
  assert.deepEqual(startView(saved({ view: 'region', regionId: FORGE }), u), { view: 'region', regionId: FORGE, centre: -1 });
});
test('regions and distance come back as they were, keeping the region tab', () => {
  assert.deepEqual(startView(saved({ view: 'regions', regionId: FORGE }), u), { view: 'regions', regionId: FORGE, centre: -1 });
  const d = startView(saved({ view: 'distance', regionId: FORGE, distance: { center: JITA, jumps: 5 } }), u);
  assert.deepEqual(d, { view: 'distance', regionId: FORGE, centre: indexOf(u, JITA) });
});
test('a region the pack does not have or does not draw, and a centre that is not drawn, fall back', () => {
  assert.deepEqual(startView(saved({ view: 'region', regionId: 99999999 }), u), { view: 'universe', regionId: null, centre: -1 });
  const pochven = [...u.regions.values()].find(r => !r.systems.some(i => u.drawn[i]));
  if (pochven) assert.equal(startView(saved({ view: 'universe', regionId: pochven.id }), u).view, 'universe');
  const kuharah = 30000021;   // Pochven: in the pack, not drawn
  assert.equal(startView(saved({ view: 'distance', distance: { center: kuharah, jumps: 5 } }), u).centre, -1);
});
test('the persisted view round-trips through the store: the region survives a New Eden tab', async () => {
  let held: unknown = null;
  const storage = { get: async () => held, set: async (a: { key: string; value: unknown }) => { held = a.value; assert.equal(a.key, PREFS_KEY); return true as const; } };
  const p = new Prefs(storage);
  await p.load();
  const state = saved({ view: 'universe', regionId: FORGE });
  p.save(state); await p.flush();
  const back = await new Prefs(storage).load();
  assert.deepEqual(back, state);
  assert.deepEqual(startView(back, u), { view: 'region', regionId: FORGE, centre: -1 });
  assert.equal(parsePrefs({ v: 1, view: 'universe', regionId: FORGE }).regionId, FORGE);
});

import { adoptLateRegion } from '../src/logic/startview.js';
test('late prefs, universe not there yet: the region goes into the pending state and the first write keeps it', () => {
  const pending = { view: 'universe' as const, regionId: null, distance: { center: null, jumps: 5 } };
  const r = adoptLateRegion({ restore: pending, regionId: null }, FORGE, true);
  assert.equal(r.report, false); assert.equal(r.hold.restore!.regionId, FORGE);
  assert.deepEqual(startView({ ...r.hold.restore!, ...{} }, u), { view: 'region', regionId: FORGE, centre: -1 }, 'the first view the universe opens is that region, and what it reports has regionId');
  assert.equal(pending.regionId, null, 'the input is not changed');
});
test('late prefs, universe already shown: the tab comes back and the state is reported, so the next write has the region', () => {
  const r = adoptLateRegion({ restore: null, regionId: null }, FORGE, true);
  assert.deepEqual(r, { hold: { restore: null, regionId: FORGE }, report: true });
  assert.equal(adoptLateRegion({ restore: null, regionId: null }, 99999999, false).report, false, 'a region the pack does not draw is not adopted');
});
test('late prefs never replace a region the user already holds, and null adopts nothing', () => {
  const held = { restore: null, regionId: 10000043 };
  assert.deepEqual(adoptLateRegion(held, FORGE, true), { hold: held, report: false });
  assert.equal(adoptLateRegion({ restore: null, regionId: null }, null, true).report, false);
});
