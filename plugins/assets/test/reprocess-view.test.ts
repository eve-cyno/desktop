// The behaviour of the reprocess panel, the yield dialog and the page that joins them (pages/reprocess-page.ts): the exact value of a preset, the stored preset
// on reopen (including the two presets that give the same full value), the input forms, the keyboard and the focus across a redraw. The frames are in design-m4-reprocess.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { createReprocessPanel, coverageOf, type MaterialRow, type ReprocessModel } from '../src/view/reprocess.js';
import { openYieldDialog } from '../src/view/yield-dialog.js';
import { DEFAULT_YIELDS, matchOrePreset, orePresetYield, parseYieldInput, type OrePreset } from '../src/logic/reprocess-presets.js';
import { DEFAULT_PRESET, parseYield, setYieldBatch, type StoredYield } from '../src/store/reprocess-yield.js';
import { createReprocessPage } from '../src/pages/reprocess-page.js';
import { decodeTypes } from '../src/logic/typespack.js';
import type { PriceCtx } from '../src/logic/worth.js';

// ---- the yield dialog ---------------------------------------------------------------------------------------------------------
const DEF: StoredYield = { yields: { ...DEFAULT_YIELDS }, preset: DEFAULT_PRESET };
function dlg(initial: StoredYield = DEF) {
  const { doc, root: host } = makeDom();
  const opener = doc.createElement('button');
  host.appendChild(opener);
  opener.focus();
  const saved: StoredYield[] = [];
  let closed = 0;
  const d = openYieldDialog(doc, { host, initial, onSave: (v) => saved.push(v), onClose: () => closed++ });
  const scrim = d.root as FakeNode;
  const btn = (text: string): FakeNode => byClass(scrim, 'as-btn').find((b) => b.textContent === text) ?? byClass(scrim, 'as-mi').find((b) => b.textContent === text)!;
  const input = (id: string): FakeNode => byClass(scrim, 'as-input').find((i) => i.getAttribute('id') === id)!;
  const type = (id: string, v: string): void => { const i = input(id); i.value = v; i.fire('input'); };
  const step = (label: string): FakeNode => byClass(scrim, 'as-pref').find((p) => p.childNodes[0]!.textContent === label)!.childNodes[1]!;
  /** Opens the menu of a step and picks an item by its words. */
  const pick = (label: string, item: string): void => { step(label).click(); byClass(scrim, 'as-mi').find((m) => m.textContent === item)!.click(); };
  return { doc, host, opener, d, scrim, saved, btn, input, type, step, pick, closed: () => closed };
}
const PICKED = (place: OrePreset['place'], structure: 'athanor' | 'tatara', rig: 'none' | 't1' | 't2', implant: 0 | 1 | 2 | 4): OrePreset => ({ place, structure, rig, implant });

test('a preset fills the exact value: the field shows one decimal, Save stores the full value and the preset', () => {
  const t = dlg();
  t.pick('Place', 'High-sec structure');
  const want = PICKED('high', 'tatara', 't2', 4);
  assert.equal(t.input('ry-o').value, '72.4'.replace('72.4', (Math.round(orePresetYield(want) * 10) / 10).toFixed(1)));
  t.btn('Save').click();
  assert.equal(t.saved.length, 1);
  assert.equal(t.saved[0]!.yields.ore, orePresetYield(want), 'the exact value, not the text of the field');
  assert.notEqual(t.saved[0]!.yields.ore, Number(t.input('ry-o').value));
  assert.deepEqual(t.saved[0]!.preset, want);
  assert.equal(t.closed(), 1);
});

test('picking a step keeps the other steps; Place NPC drops Structure and Rig, and the Implant step stays', () => {
  const t = dlg();
  t.pick('Rig', 'T1');
  t.pick('Implant', 'None');
  t.pick('Place', 'NPC station');
  assert.deepEqual(byClass(t.scrim, 'as-pref').map((p) => p.childNodes[0]!.textContent), ['Place', 'Implant']);
  assert.equal(t.input('ry-o').value, '69.6');
  t.btn('Save').click();
  assert.deepEqual(t.saved[0]!.preset, { place: 'npc', implant: 0 });
  // back to a structure: it takes the structure and rig it had before the NPC station
  const u = dlg({ yields: { ...DEFAULT_YIELDS, ore: orePresetYield({ place: 'npc', implant: 2 }) }, preset: { place: 'npc', implant: 2 } });
  u.pick('Place', 'Low-sec structure');
  u.btn('Save').click();
  assert.deepEqual(u.saved[0]!.preset, PICKED('low', 'tatara', 't2', 2));
});

test('typing in the ore field makes the picker read Custom, saves the typed value with no preset, and a pick refills the field', () => {
  const t = dlg();
  t.type('ry-o', '91,5');
  assert.equal(t.step('Place').textContent, 'Custom');
  assert.equal(byClass(t.scrim, 'as-pref').length, 1);
  t.btn('Save').click();
  assert.deepEqual(t.saved[0], { yields: { ...DEFAULT_YIELDS, ore: 91.5 }, preset: null });
  const u = dlg();
  u.type('ry-o', '91');
  u.pick('Place', 'Null-sec structure');
  assert.equal(u.input('ry-o').value, '90.6');
  u.btn('Save').click();
  assert.equal(u.saved[0]!.yields.ore, orePresetYield(DEFAULT_PRESET));
});

test('the input forms of the board: a comma is accepted; `1e2`, `88%` and an empty field are refused with the board\'s text and the focus goes to the first', () => {
  assert.deepEqual(parseYieldInput('88,5'), { ok: true, value: 88.5 });
  for (const bad of ['1e2', '88%', '', '88x', '101', '-1', '1,2,3']) assert.deepEqual(parseYieldInput(bad), { ok: false }, bad);
  for (const bad of ['1e2', '88%', '']) {
    const t = dlg();
    t.type('ry-g', bad);
    t.btn('Save').click();
    assert.equal(t.saved.length, 0, bad);
    assert.equal(t.input('ry-g').getAttribute('aria-invalid'), 'true');
    assert.equal(t.input('ry-g').getAttribute('aria-describedby'), 'ry-g-e');
    assert.equal(byClass(t.scrim, 'as-err')[0]!.textContent, 'Enter a number from 0 to 100.');
    assert.equal(t.doc.activeElement, t.input('ry-g'));
    t.type('ry-g', '88,5');
    t.btn('Save').click();
    assert.equal(t.saved[0]!.yields.gas, 88.5);
    assert.equal(byClass(t.scrim, 'as-err').length, 0, 'a refused field loses its error once the dialog saves');
  }
});

test('a second refused Save leaves one error per field (the old one is replaced), and the tax field has its own id, label and error id', () => {
  const t = dlg();
  t.type('ry-tx', 'x');
  t.btn('Save').click();
  t.btn('Save').click();
  assert.equal(byClass(t.scrim, 'as-err').length, 1);
  assert.equal(byClass(t.scrim, 'as-err')[0]!.getAttribute('id'), 'ry-tx-e');
  assert.equal(t.input('ry-tx').getAttribute('aria-describedby'), 'ry-tx-e');
  assert.equal(byClass(t.scrim, 'as-lab').find((l) => l.getAttribute('for') === 'ry-tx')!.textContent, 'Station tax (%)');
  assert.equal(byClass(t.scrim, 'as-dlg')[0]!.getAttribute('aria-labelledby'), 'ry-t');
  assert.equal(byClass(t.scrim, 'as-dlg-h')[0]!.childNodes[0]!.getAttribute('id'), 'ry-t', 'the title keeps ry-t');
  const ids = elements(t.scrim).map((n) => n.getAttribute('id')).filter((x): x is string => x !== null);
  assert.equal(new Set(ids).size, ids.length, `every id is used once: ${ids.join(' ')}`);
  t.type('ry-tx', '5');
  t.btn('Save').click();
  assert.equal(byClass(t.scrim, 'as-err').length, 0);
  assert.equal(t.saved[0]!.yields.tax, 5);
});

test('Reset to defaults puts the best-case values back and does not save', () => {
  const t = dlg({ yields: { ore: 70, gas: 80, other: 40, tax: 5 }, preset: null });
  assert.equal(byClass(t.scrim, 'as-help').length, 2, 'no defaults note while the values differ');
  t.btn('Reset to defaults').click();
  assert.deepEqual(['ry-o', 'ry-g', 'ry-e2', 'ry-tx'].map((id) => t.input(id).value), ['90.6', '95.0', '55.0', '0']);
  assert.equal(t.saved.length, 0);
  assert.equal(byClass(t.scrim, 'as-help').length, 3, 'the defaults note is back');
  t.btn('Save').click();
  assert.deepEqual(t.saved[0], DEF, 'saved after the reset: the exact defaults and the best-case preset');
});

// ---- the stored preset on reopen ----------------------------------------------------------------------------------------------
const reopen = (v: StoredYield): StoredYield => { const b = setYieldBatch(v); return { yields: parseYield(b.statements[0]!.params[0]).yields, preset: parseYield(b.statements[0]!.params[0]).preset }; };

test('full-precision collision: no rig + 2 % implant and the high-sec Athanor with a T1 rig and no implant are both 72.38583; each reopens on the one that was picked', () => {
  const A = PICKED('high', 'athanor', 't1', 0), B = PICKED('high', 'athanor', 'none', 2);
  assert.equal(orePresetYield(A), orePresetYield(B), 'the premise');
  assert.ok(Math.abs(orePresetYield(A) - 72.38583) < 1e-6);
  assert.deepEqual(matchOrePreset(orePresetYield(B)), matchOrePreset(orePresetYield(A)), 'the exact match alone cannot tell them apart');
  for (const want of [A, B]) {
    const t = dlg();
    t.pick('Structure', 'Athanor');
    t.pick('Place', 'High-sec structure');
    t.pick('Rig', want.rig === 't1' ? 'T1' : 'None');
    t.pick('Implant', want.implant === 0 ? 'None' : '2 %');
    t.btn('Save').click();
    assert.deepEqual(t.saved[0]!.preset, want);
    const again = reopen(t.saved[0]!);
    assert.deepEqual(again.preset, want, 'the stored preset wins on reopen');
    const u = dlg(again);
    assert.deepEqual(byClass(u.scrim, 'as-pref').map((p) => p.childNodes[1]!.textContent), ['High-sec structure', 'Athanor', want.rig === 't1' ? 'T1' : 'None', want.implant === 0 ? 'None' : '2 %']);
    u.btn('Save').click();
    assert.deepEqual(u.saved[0]!.preset, want, 'saving again keeps it');
    assert.equal(u.saved[0]!.yields.ore, orePresetYield(want));
  }
});

test('without a stored preset, or when it no longer gives the value, the exact match is the fallback; a value no preset gives reads Custom', () => {
  const A = PICKED('high', 'athanor', 't1', 0);
  const j = (o: object): string => JSON.stringify({ ore: orePresetYield(A), gas: 95, other: 55, tax: 0, ...o });
  assert.deepEqual(parseYield(j({})).preset, matchOrePreset(orePresetYield(A)));
  assert.deepEqual(parseYield(j({ preset: PICKED('null', 'tatara', 't2', 4) })).preset, matchOrePreset(orePresetYield(A)), 'a stored preset that gives another value is dropped');
  assert.deepEqual(parseYield(j({ preset: { place: 'x' } })).preset, matchOrePreset(orePresetYield(A)), 'a stored preset that is not whole is dropped');
  assert.equal(parseYield(j({ ore: 91 })).preset, null);
  const t = dlg({ yields: { ...DEFAULT_YIELDS, ore: 91 }, preset: null });
  assert.equal(t.step('Place').textContent, 'Custom');
  assert.equal(t.input('ry-o').value, '91.0');
});

test('a value that does not read back whole is the defaults and counts as not saved', () => {
  for (const bad of [undefined, null, '', '{', '[]', '{"ore":101,"gas":95,"other":55,"tax":0}', '{"ore":90,"gas":"95","other":55,"tax":0}', '{"ore":90,"gas":95,"other":55}']) {
    const s = parseYield(bad);
    assert.equal(s.saved, false, String(bad));
    assert.deepEqual(s.yields, DEFAULT_YIELDS);
  }
  assert.equal(parseYield('{"ore":90,"gas":95,"other":55,"tax":0}').saved, true);
});

// ---- keyboard and focus (dialog) ----------------------------------------------------------------------------------------------
test('keys: Down opens a menu on its checked item, Esc closes the menu first and then the dialog, and the focus returns to the opener', () => {
  const t = dlg();
  assert.equal(t.doc.activeElement, t.input('ry-o'), 'the focus starts on the ore field');
  const place = t.step('Place');
  place.focus();
  place.fire('keydown', { key: 'ArrowDown' });
  const items = byClass(t.scrim, 'as-mi');
  assert.equal(place.getAttribute('aria-expanded'), 'true');
  assert.equal(t.doc.activeElement, items[3], 'the checked item (Null-sec structure)');
  items[3]!.fire('keydown', { key: 'ArrowDown' });
  assert.equal(t.doc.activeElement, items[0], 'Down wraps');
  items[0]!.fire('keydown', { key: 'End' });
  assert.equal(t.doc.activeElement, items[3]);
  items[3]!.fire('keydown', { key: 'Escape' });
  assert.equal(byClass(t.scrim, 'as-mi').length, 0);
  assert.equal(t.doc.activeElement, place, 'Esc in a menu puts the focus on its button');
  assert.equal(t.d.isOpen, true, 'the first Esc closed only the menu');
  t.scrim.fire('keydown', { key: 'Escape' });
  assert.equal(t.d.isOpen, false);
  assert.equal(t.doc.activeElement, t.opener);
  assert.equal(t.closed(), 1);
});

test('keys: Enter on a menu item picks it and the focus is on the step button of the redrawn picker; Enter in a field saves; Tab stays inside', () => {
  const t = dlg();
  t.step('Rig').click();
  const t1 = byClass(t.scrim, 'as-mi').find((m) => m.textContent === 'T1')!;
  t1.focus();
  t1.fire('keydown', { key: 'Enter' });
  assert.equal(t.doc.activeElement, t.step('Rig'), 'focus survives the redraw');
  assert.equal(t.step('Rig').textContent, 'T1');
  const first = byClass(t.scrim, 'as-ib')[0]!;
  const save = t.btn('Save');
  save.focus();
  const e = t.scrim.fire('keydown', { key: 'Tab' });
  assert.equal(e.defaultPrevented, true);
  assert.equal(t.doc.activeElement, first, 'Tab on the last control goes to the first');
  t.scrim.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(t.doc.activeElement, save, 'Shift+Tab on the first goes to the last');
  t.input('ry-tx').fire('keydown', { key: 'Enter' });
  assert.equal(t.saved.length, 1);
});

// ---- the panel ----------------------------------------------------------------------------------------------------------------
const ROW = (name: string, quantity: number, state: MaterialRow['state'], value: number, tip: string | null = null): MaterialRow => ({ name, quantity, state, unit: value / quantity, value, tip });
const model = (o: Partial<ReprocessModel> = {}): ReprocessModel => ({
  subtitle: '2 selected items', materials: [ROW('Tritanium', 100, 'fresh', 500), ROW('Pyerite', 10, 'missing', NaN)], materialsValue: 500, itemsValue: 900,
  noMaterials: [{ name: 'Plaque' }], belowBatch: [{ name: 'Scordite', quantity: 60, portion: 100 }], yields: { ...DEFAULT_YIELDS }, bestCase: true, ...o,
});
function panelRig(m = model()) {
  const { doc, root } = makeDom();
  const body = doc.createElement('div');
  root.appendChild(body);
  const opener = doc.createElement('button');
  body.appendChild(opener);
  opener.focus();
  let closed = 0, change = 0;
  const panel = createReprocessPanel(doc, { body, host: { onClose: () => closed++, onChange: () => change++ } });
  panel.open(m);
  return { doc, body, panel, opener, closed: () => closed, change: () => change, aside: () => byClass(body, 'as-detail')[0]! };
}

test('the panel: the focus starts on Close, Esc closes it and returns the focus to the opener', () => {
  const p = panelRig();
  assert.equal(p.doc.activeElement, byClass(p.aside(), 'as-detail-x')[0]);
  p.aside().fire('keydown', { key: 'Escape' });
  assert.equal(p.panel.isOpen, false);
  assert.equal(byClass(p.body, 'as-detail').length, 0);
  assert.equal(p.doc.activeElement, p.opener);
  assert.equal(p.closed(), 1);
});

test('the panel: an update keeps the open lists and puts the focus back on the control that had it, also after a re-render', () => {
  const p = panelRig();
  const show = (n: number): FakeNode => byClass(p.aside(), 'as-link')[n]!;
  show(0).focus();
  show(0).click();
  assert.equal(show(0).textContent, 'Hide');
  assert.equal(p.doc.activeElement, show(0), 'the focus is on the redrawn Hide');
  p.panel.update(model({ materialsValue: 600 }));
  assert.equal(show(0).textContent, 'Hide', 'the open list stays open');
  assert.equal(p.doc.activeElement, show(0));
  const change = byClass(p.aside(), 'as-link').find((b) => b.textContent === 'Change…')!;
  change.focus();
  change.click();
  assert.equal(p.change(), 1);
  p.panel.update(model({ bestCase: false }));
  assert.equal(p.doc.activeElement, byClass(p.aside(), 'as-link').find((b) => b.textContent === 'Change…'));
  assert.equal(byClass(p.aside(), 'as-rp-y')[0]!.textContent.includes('Best-case'), false);
  // the focus is elsewhere (a dialog is open over the panel): an update does not take it
  p.opener.focus();
  p.panel.update(model());
  assert.equal(p.doc.activeElement, p.opener);
});

test('the panel: materials are sorted by value, largest first, with no value last; a cell carries the hub reason before the full figure', () => {
  const p = panelRig(model({ materials: [ROW('A', 1, 'missing', NaN), ROW('B', 1, 'fresh', 10), ROW('C', 1, 'estimated', 20_000, 'Jita best sell, 3 min old.')], noMaterials: [], belowBatch: [] }));
  assert.deepEqual(byClass(p.aside(), 'as-tbl')[0]!.childNodes[1]!.childNodes.map((tr) => tr.childNodes[0]!.textContent), ['C', 'B', 'A']);
  const v = byClass(p.aside(), 'as-v').filter((x) => x.getAttribute('data-ps') === 'est');
  assert.equal(v[0]!.getAttribute('title'), 'Jita best sell, 3 min old.\n20,000 ISK');
  assert.equal(v[0]!.textContent, '~20.0 kest.');
});

test('the coverage line (7.4, cumulative): priced of all, then without a price, stale and estimated, each while its count is above 0; Partial while a price is pending', () => {
  const r = (s: MaterialRow['state']): MaterialRow => ROW('x', 1, s, s === 'missing' || s === 'pending' ? NaN : 1);
  assert.equal(coverageOf([r('fresh'), r('fresh')]), '2 of 2 materials priced');
  assert.equal(coverageOf([r('fresh'), r('missing'), r('stale'), r('estimated')]), '3 of 4 materials priced · 1 without a price · 1 stale · 1 estimated');
  assert.equal(coverageOf([r('fresh'), r('missing'), r('stale')]), '2 of 3 materials priced · 1 without a price · 1 stale', 'a missing material does not hide the stale one');
  assert.equal(coverageOf([r('stale'), r('stale'), r('estimated'), r('estimated'), r('estimated')]), '5 of 5 materials priced · 2 stale · 3 estimated');
  assert.equal(coverageOf([r('fresh'), r('stale'), r('estimated')]), '3 of 3 materials priced · 1 stale · 1 estimated');
  assert.equal(coverageOf([r('estimated'), r('estimated')]), '2 of 2 materials priced · 2 estimated');
  assert.equal(coverageOf([r('pending'), r('fresh')]), 'Partial: prices are still loading');
});

test('the unit price: up to two decimals below 1,000 ISK (cell and tooltip), the compact figure from 1,000; the Value column keeps the compact figure', () => {
  const unit = (name: string, state: MaterialRow['state'], u: number, value: number): MaterialRow => ({ name, quantity: 10, state, unit: u, value, tip: null });
  const p = panelRig(model({ materials: [unit('A', 'fresh', 4.083, 41), unit('B', 'estimated', 98, 980), unit('C', 'fresh', 2240, 22_400), unit('D', 'fresh', 0.5, 5)], noMaterials: [], belowBatch: [] }));
  const cells = byClass(p.aside(), 'as-tbl')[0]!.childNodes[1]!.childNodes.map((tr) => { const v = byClass(tr.childNodes[2]!, 'as-v')[0]!; return `${tr.childNodes[0]!.textContent} ${v.textContent} | ${v.getAttribute('title')}`; });
  assert.deepEqual(cells, ['C 2.2 k | 2,240 ISK', 'B ~98est. | 98 ISK', 'A 4.08 | 4.08 ISK', 'D 0.5 | 0.5 ISK']);
  assert.equal(byClass(byClass(p.aside(), 'as-tbl')[0]!.childNodes[1]!.childNodes[2]!.childNodes[3]!, 'as-v')[0]!.textContent, '41', 'the Value cell is the compact figure');
});

test('a type with no materials says why: a material itself (a mineral) or just that it has none', () => {
  const p = panelRig(model({ noMaterials: [{ name: 'Tritanium', isMaterial: true }, { name: 'Plaque', isMaterial: false }, { name: 'Other' }], belowBatch: [] }));
  byClass(p.aside(), 'as-link')[0]!.click();
  assert.deepEqual(byClass(p.aside(), 'as-dl')[0]!.childNodes.map((c) => c.textContent), ['Tritanium', 'Has no materials: it is a material itself', 'Plaque', 'Has no materials', 'Other', 'Has no materials']);
});

// ---- the page -----------------------------------------------------------------------------------------------------------------
const TRIT = 34, VELD = 1230;
function pack() {
  return decodeTypes(new TextEncoder().encode(JSON.stringify({
    format: 1, id: 'sde.types', version: 't', categories: [[6, 'Ship'], [25, 'Asteroid'], [4, 'Material']],
    groups: { id: [462, 18], name: ['Veldspar', 'Mineral'], category: [25, 4] }, containerGroups: [],
    types: { id: [TRIT, VELD], name: ['Tritanium', 'Veldspar'], group: [18, 462], volume: [1, 1], packaged: [null, null], market: [1, 1] },
    stations: { id: [], name: [], system: [] },
    materials: { type: [VELD], material: [TRIT], quantity: [400] }, portion: { type: [VELD], size: [100] },
  })));
}
const T0 = 1_700_000_000_000;
const price = (): PriceCtx => ({ book: { fetchedAt: T0 }, prices: new Map([[TRIT, { average: 5, adjusted: 4 }], [VELD, { average: 20, adjusted: 20 }]]), custom: () => undefined, now: T0, staleHours: 6 });

test('the page: opens the panel for the inputs at the saved yield, the dialog saves to meta reprocess_yield, and the panel is drawn again with it', async () => {
  const { doc, root } = makeDom();
  const body = doc.createElement('div'), scrimHost = doc.createElement('div');
  root.appendChild(body); root.appendChild(scrimHost);
  let meta: string | undefined;
  const writes: string[] = [];
  const store = {
    all: async () => ({ rows: meta === undefined ? [] : [[meta]] }),
    write: async (name: string, statements: Array<{ params: unknown[] }>) => { writes.push(name); meta = statements[0]!.params[0] as string; },
  };
  const page = createReprocessPage({
    doc, store: store as never, body, root: scrimHost, types: () => pack(), price, time: () => ({ basis: 'utc', now: T0, timeZone: 'UTC' }), isDead: () => false,
  });
  await page.open([{ typeId: VELD, quantity: 250 }, { typeId: TRIT, quantity: 5 }], '2 selected items');
  const aside = byClass(body, 'as-detail')[0]!;
  assert.ok(aside, 'the panel is drawn');
  // 2 whole batches of 100 at the default ore yield: floor(400 x 2 x yield)
  assert.deepEqual(byClass(aside, 'as-tbl')[0]!.childNodes[1]!.childNodes.map((tr) => tr.childNodes[0]!.textContent + ' ' + tr.childNodes[1]!.textContent), [`Tritanium ${Math.floor(800 * DEFAULT_YIELDS.ore / 100)}`]);
  assert.match(byClass(aside, 'as-rp-y')[0]!.textContent, /Yield used: ore 90\.6 %.*Best-case defaults\. Change…/);
  assert.match(byClass(aside, 'as-rp-n')[0]!.textContent, /^1 item cannot be reprocessed\.Show which$/, 'Tritanium has no materials');
  byClass(aside, 'as-link')[0]!.click();
  assert.deepEqual(byClass(byClass(body, 'as-detail')[0]!, 'as-dl')[0]!.childNodes.map((c) => c.textContent), ['Tritanium', 'Has no materials: it is a material itself'], 'the pack lists Tritanium as an output of Veldspar');
  byClass(byClass(body, 'as-detail')[0]!, 'as-link')[0]!.click();
  // Change… opens the dialog; picking the NPC station and saving writes the meta key and redraws
  byClass(aside, 'as-link').find((b) => b.textContent === 'Change…')!.click();
  await new Promise((r) => setTimeout(r, 0));
  const scrim = byClass(scrimHost, 'as-scrim')[0]!;
  assert.ok(scrim, 'the yield dialog is open');
  assert.equal(page.dialogOpen, true);
  byClass(scrim, 'as-pref')[0]!.childNodes[1]!.click();
  byClass(scrim, 'as-mi').find((m) => m.textContent === 'NPC station')!.click();
  byClass(scrim, 'as-btn').find((b) => b.textContent === 'Save')!.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(writes, ['reprocess.setYield']);
  assert.deepEqual(JSON.parse(meta!).preset, { place: 'npc', implant: 4 });
  const again = byClass(body, 'as-detail')[0]!;
  assert.match(byClass(again, 'as-rp-y')[0]!.textContent, /Yield used: ore 72\.4 %.*tax 0 %\. Change…$/, 'no Best-case defaults once a yield is saved');
  assert.equal(byClass(again, 'as-tbl')[0]!.childNodes[1]!.childNodes[0]!.childNodes[1]!.textContent, String(Math.floor(800 * orePresetYield({ place: 'npc', implant: 4 }) / 100)));
  assert.equal(page.dialogOpen, false);
  assert.equal(page.isOpen, true);
});

// ---- the toolbar button -------------------------------------------------------------------------------------------------------
import { createFilterBar } from '../src/view/filterbar.js';
test('the toolbar: `Reprocess…` is first in the right group of the view bar (S53-1), with and without a filter, and goes when the selection does', () => {
  const { doc } = makeDom();
  const count = doc.createElement('span'); count.setAttribute('class', 'as-count');
  const bar = createFilterBar(doc, { count, labels: { col: () => '', place: () => '' }, onAdd() {}, onAddAny() {}, onClear() {}, onEdit() {}, onRemove() {}, onSave() {}, onLoad() {} } as never);
  const btn = doc.createElement('button'); btn.textContent = 'Reprocess…';
  const right = (): string[] => byClass(bar.viewbar as FakeNode, 'as-vb-r')[0]?.childNodes.map((c) => c.textContent) ?? [];
  assert.deepEqual(right(), ['+ Filter', 'Load']);
  bar.setReprocess(btn);
  assert.deepEqual(right(), ['Reprocess…', '+ Filter', 'Load']);
  bar.set({ all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'x' } }] } as never);
  assert.deepEqual(right(), ['Reprocess…'], 'with a filter the other two buttons are in the filter row');
  bar.setReprocess(null);
  assert.deepEqual(right(), []);
});
