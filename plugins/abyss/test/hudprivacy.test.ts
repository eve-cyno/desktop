// Privacy on the overlay path: the fixture with invented players goes through the edge, the detector, the counts, the view model, the
// bus guard and the overlay view. No invented name, no non-NPC object, no weapon text and no key reaches a bus message or the overlay DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDetector, type Detector } from '../src/logic/detector.js';
import { newCounters, toInput } from '../src/logic/edge.js';
import { isToOverlay, type ToOverlay } from '../src/logic/bus.js';
import { hudModel, type HudInput, type HudModel } from '../src/logic/view.js';
import { OverlayView } from '../src/pages/overlayview.js';
import type { Weather } from '../src/logic/settings.js';
import { asDoc, FDoc, FEl, FText } from './fakedom.js';
import { BASE_MS, FIXTURE_KEY, NON_NPC_OBJECT, fixtureEvents, withPlayers } from './fixtures/run-2026-11-23.js';

const SECRETS = ['Pilot Alpha', 'INV1', 'Pilot Bravo', 'Pilot', NON_NPC_OBJECT, 'Fixture Weapon', 'Fixture', FIXTURE_KEY];
const T = (s: number): number => BASE_MS + s * 1000;

/** The detector after the fixture (with invented players) up to second `upTo`. */
function detectorAt(upTo: number): Detector {
  const d = createDetector();
  const c = newCounters();
  for (const e of withPlayers(fixtureEvents())) { const i = toInput(e, c); if (i !== null && i.t <= T(upTo)) d.push(i); }
  return d;
}

/** The DOM as text: tags, every attribute and every text node. */
function html(e: FEl): string {
  const att = ['class', 'role', 'aria-label', 'aria-hidden', 'href', 'title', 'data-t', 'data-state', 'data-band', 'data-type', 'data-k', 'data-mode', 'data-set', 'data-partial', 'data-density', 'data-scheme']
    .map((n) => (e.getAttribute(n) === null ? '' : ` ${n}="${e.getAttribute(n)!}"`)).join('');
  return `<${e.tag}${att}>${e.childNodes.map((n) => (n instanceof FText ? n.data : html(n))).join('')}</${e.tag}>`;
}

interface Frame { name: string; model: HudModel }
function frames(): Frame[] {
  const out: Frame[] = [];
  const BASE = { logFound: true };
  const weathers: Array<Weather | null> = [null, 'firestorm', 'exotic', 'electrical', 'gamma', 'dark'];
  const m = (name: string, i: Partial<HudInput> & { run: HudInput['run'] }): void => { out.push({ name, model: hudModel({ ...BASE, tier: 4, weather: 'firestorm', partial: false, ...i }) }); };
  m('H3 nolog', { logFound: false, run: null });
  m('H3 norun', { run: null });
  for (const s of [740, 800, 880, 940, 1000, 1150, 1250]) m(`H1 room at ${String(s)} s`, { run: detectorAt(s).run });
  m('H3 partial', { partial: true, run: detectorAt(800).run });
  m('H3 tier not set', { tier: null, weather: null, run: detectorAt(800).run });
  m('H3 weather without tier', { tier: null, weather: 'exotic', run: detectorAt(800).run });
  const w = detectorAt(800);
  w.push({ kind: 'manual', key: FIXTURE_KEY, t: T(805) });
  m('H3 waiting', { run: w.run });
  for (const wx of weathers) for (const tier of [null, 0, 6]) m(`H5 weather ${String(wx)} tier ${String(tier)}`, { tier, weather: wx, run: detectorAt(880).run });
  return out;
}

test('every state of the HUD frames: the invented names, the object, the weapon text and the key reach neither the bus nor the overlay', () => {
  const fs = frames();
  assert.ok(fs.length > 20);
  const states = new Set(fs.map((f) => f.model.state));
  assert.deepEqual([...states].sort(), ['nolog', 'norun', 'room', 'waiting']);
  for (const density of ['normal', 'compact'] as const) {
    const doc = new FDoc(), root = doc.createElement('div');
    root.setAttribute('class', 'ab-ov'); root.setAttribute('data-t', 'overlay');
    const view = new OverlayView(asDoc(doc), root as never, () => true);
    const cfg: ToOverlay = { t: 'config', density, scheme: 'dark', opacity: 100 };
    assert.ok(isToOverlay(cfg));
    view.setConfig({ density, scheme: 'dark', opacity: 100 });
    for (const f of fs) {
      const msg: ToOverlay = { t: 'hud', model: f.model };
      assert.ok(isToOverlay(msg), `${f.name}: the bus guard accepts the model`);
      assert.deepEqual(Object.keys(msg), ['t', 'model'], 'the message carries the model and nothing else');
      const wire = JSON.stringify(msg);
      view.setModel(f.model);
      const dom = html(root);
      for (const s of SECRETS) {
        assert.ok(!wire.includes(s), `${f.name}: bus message holds "${s}"`);
        assert.ok(!dom.includes(s), `${f.name}: overlay DOM holds "${s}"`);
      }
    }
    // not vacuous: the NPC names of the fixture do show
    const room = fs.find((f) => f.name === 'H1 room at 800 s')!;
    view.setModel(room.model);
    assert.ok(html(root).includes('Sparkneedle Tessella'));
  }
});

test('the model of a run holds only the keys the view model defines (no extra member rides along)', () => {
  const m = frames().find((f) => f.name === 'H1 room at 800 s')!.model;
  assert.deepEqual(Object.keys(m).sort(), ['empty', 'partial', 'room', 'rows', 'state', 'tierChip', 'weatherLine']);
  for (const r of m.rows) assert.deepEqual(Object.keys(r).sort(), ['band', 'chips', 'count', 'damage', 'name', 'ramp', 'state', 'typeId', 'weak']);
});

test('P4: no console call while the fixture runs through to the overlay', () => {
  const con = console as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  let calls = 0;
  for (const k of Object.keys(con)) { if (typeof con[k] === 'function') { saved.set(k, con[k]); con[k] = () => { calls++; }; } }
  try {
    const doc = new FDoc(), root = doc.createElement('div');
    const view = new OverlayView(asDoc(doc), root as never, () => true);
    view.setConfig({ density: 'normal', scheme: 'dark', opacity: 100 });
    for (const f of frames()) { isToOverlay({ t: 'hud', model: f.model }); view.setModel(f.model); }
  } finally { for (const [k, v] of saved) con[k] = v; }
  assert.equal(calls, 0);
});
