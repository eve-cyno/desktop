// Implant sets: the set builder (#builder), My sets and the delete question (#mysets), the sheets of #narrow and the keyboard and aria of #a11y. The engine is the
// fake engine (its implants with slots), the store is an in-memory Crud behind the real createImplantSets (queue, limits, NFC, names). Names and ids are invented.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../src/engine/fake.js';
import type { ItemRow } from '../src/engine/types.js';
import { createImplantChoice, type ImplantChoiceService } from '../src/logic/implantchoice.js';
import { MAX_SETS, createImplantSets, type ImplantSet } from '../src/logic/implantsets.js';
import { t } from '../src/logic/strings.js';
import type { ClonesAdapter, ClonesAnswer } from '../src/adapters/clones.js';
import { mountImplants, type ImplantsControl } from '../src/pages/implants-view.js';
import { boardFacts, drawnOffBoards } from './boards.js';
import { byClass, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { asDoc } from './gui/railrig.js';
import { manualClock, type ManualClock } from './clock.js';
import { bonusRig, CRYSTAL3, crystal, holdBy, type BonusRig } from './implantrig.js';

const facts = boardFacts();
beforeEach(() => resetRecord());
afterEach(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const T0 = '2026-11-10T10:00:00.000Z';
const tick = (): Promise<void> => new Promise((res) => setTimeout(res, 0));
const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await tick(); };
const textOf = (n: FakeNode): string => n.textContent.trim();

interface FakeStore {
  rows: Map<string, ImplantSet>; puts: number; failPut: { code: string } | null; failList: boolean; removed: string[];
  list(): Promise<ImplantSet[]>; get(id: string): Promise<ImplantSet | null>; put(v: ImplantSet, o: null): Promise<void>; remove(id: string): Promise<void>;
}
function fakeStore(rows: ImplantSet[] = []): FakeStore {
  const s: FakeStore = {
    rows: new Map(rows.map((r) => [r.id, structuredClone(r)])), puts: 0, failPut: null, failList: false, removed: [],
    async list() { if (s.failList) throw new Error('store down'); return [...s.rows.values()].map((r) => structuredClone(r)); },
    async get(id) { const r = s.rows.get(id); return r === undefined ? null : structuredClone(r); },
    async put(v) { if (s.failPut !== null) throw Object.assign(new Error('refused'), s.failPut); s.puts++; s.rows.set(v.id, structuredClone(v)); },
    async remove(id) { s.removed.push(id); s.rows.delete(id); },
  };
  return s;
}
const row = (id: string, name: string, slots: Record<string, number>): ImplantSet => ({ v: 1, id, name, slots, createdAt: T0, updatedAt: T0 });

const engine = createFakeEngine();
/** The fake engine's implants of one slot, by name. */
async function slotItems(slot: number): Promise<ItemRow[]> { return (await engine.searchItems({ category: 'implant', implantSlot: slot, limit: 200 })).items; }
const idOf = async (slot: number, name: string): Promise<number> => (await slotItems(slot)).find((i) => i.name === name)!.typeId;

interface Rig {
  doc: ReturnType<typeof makeDom>['doc']; root: FakeNode; choice: ImplantChoiceService; ctl: ImplantsControl; store: FakeStore; full: { text: string; action: string } | null;
  down: boolean; api: ReturnType<typeof createImplantSets>;
  /** The bonus service with its call log, and the injected clock (only with `bonus`). */
  bonus: BonusRig; clock: ManualClock;
}
async function rig(o: { width?: number; rows?: ImplantSet[]; down?: boolean; fit?: number[]; held?: ClonesAnswer; bonus?: boolean } = {}): Promise<Rig> {
  const { doc, root } = makeDom();
  root.setAttribute('class', 'fm');
  root.clientWidth = o.width ?? 900;
  const chars = [{ id: 9001, name: 'Vela Nyx' }];
  const choice = createImplantChoice({ engine, characters: () => chars });
  await choice.loadSets();
  const store = fakeStore(o.rows);
  let n = 0;
  const api = createImplantSets({ store, now: () => T0, newId: () => `is-${++n}` });
  const r = { doc, root, choice, store, full: null, down: o.down === true, api, bonus: bonusRig(), clock: manualClock() } as unknown as Rig;
  const clones = o.held === undefined ? undefined : { get: () => o.held!, read: async () => ({ kind: 'ok', clones: o.held! }), optionalState: () => 'granted', request: async () => 'granted' } as unknown as ClonesAdapter;
  r.ctl = mountImplants(asDoc(doc), {
    ...(o.bonus === true ? { bonuses: r.bonus.bonuses, clock: r.clock } : {}), choice, ...(clones === undefined ? {} : { clones }), characters: () => chars, setsApi: () => (r.down ? null : api), engine, full: () => r.full,
    ...(o.fit === undefined ? {} : { fitImplants: () => o.fit! }),
  });
  root.appendChild(r.ctl.button as unknown as FakeNode);
  return r;
}
const btn = (r: Rig): FakeNode => r.ctl.button as unknown as FakeNode;
const menu = (r: Rig): FakeNode => { const m = byRole(r.root, 'menu'); assert.equal(m.length, 1, 'one open menu'); return m[0]!; };
const entry = (m: FakeNode, text: string): FakeNode => m.descendants().find((n) => (n.getAttribute('role') ?? '').startsWith('menuitem') && textOf(n) === text)!;
const dialogs = (r: Rig): FakeNode[] => r.root.descendants().filter((n) => ['dialog', 'alertdialog'].includes(n.getAttribute('role') ?? ''));
const dialogs0 = (root: FakeNode): FakeNode[] => root.descendants().filter((n) => ['dialog', 'alertdialog'].includes(n.getAttribute('role') ?? ''));
const top = (r: Rig): FakeNode => dialogs(r).at(-1)!;
const button = (d: FakeNode, text: string): FakeNode => d.querySelectorAll('button').find((b) => textOf(b) === text || b.getAttribute('aria-label') === text)!;
const selects = (d: FakeNode): FakeNode[] => d.querySelectorAll('select');
const pickIn = (sel: FakeNode, id: number | ''): void => { sel.value = String(id); sel.dispatch('change'); };
const nameInput = (d: FakeNode): FakeNode => d.querySelector('input')!;
async function openNew(r: Rig): Promise<FakeNode> {
  btn(r).click();
  entry(menu(r), 'New set…').click();
  await settle();
  return top(r);
}
async function openMine(r: Rig): Promise<FakeNode> {
  btn(r).click();
  entry(menu(r), 'My sets').click();
  await settle();
  return top(r);
}
const saved = (r: Rig): ImplantSet[] => [...r.store.rows.values()];

describe('the menu entries (IS-2)', () => {
  test('My sets and New set… are drawn when the store and the engine are given, and open the dialogs', async () => {
    const r = await rig();
    btn(r).click();
    const items = menu(r).descendants().filter((n) => (n.getAttribute('role') ?? '').startsWith('menuitem')).map(textOf);
    assert.deepEqual(items.slice(-3), ['Implant sets…', 'My sets', 'New set…']);
    entry(menu(r), 'My sets').click();
    await settle();
    assert.equal(top(r).getAttribute('aria-label'), 'My sets');
  });
});

describe('the builder (#builder, IS-13)', () => {
  test('a dialog "New set": Name with a default, Start from…, ten slot pickers that list only their slot, Cancel and Save', async () => {
    const r = await rig();
    const d = await openNew(r);
    assert.equal(d.getAttribute('role'), 'dialog');
    assert.equal(d.getAttribute('aria-modal'), 'true');
    assert.equal(d.getAttribute('aria-label'), 'New set');
    assert.equal(textOf(d.querySelector('h2')!), 'New set');
    assert.equal(nameInput(d).value, 'Implant set 1');
    assert.equal(nameInput(d).hasAttribute('maxlength'), false, 'the limit counts code points, which maxlength cannot: it is enforced on input');
    assert.equal(nameInput(d).getAttribute('aria-label'), 'Name');
    const sels = selects(d);
    assert.deepEqual(sels.map((s) => s.getAttribute('aria-label')), Array.from({ length: 10 }, (_, i) => `Slot ${i + 1}`));
    assert.equal(byClass(d, 'fm-impslot').length, 10);
    for (const [i, s] of sels.entries()) {
      const want = (await slotItems(i + 1)).map((x) => x.typeId);
      const opts = s.querySelectorAll('option');
      assert.equal(textOf(opts[0]!), 'Empty');
      for (const o of opts.slice(1)) assert.ok(want.includes(Number(o.getAttribute('value'))), `slot ${i + 1} lists a foreign implant`);
      assert.equal(opts.length - 1, want.length, `slot ${i + 1} lists every implant of the slot`);
    }
    const start = button(d, 'Start from…');
    assert.equal(start.getAttribute('aria-haspopup'), 'menu');
    assert.equal(start.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(d.querySelectorAll('footer button').map(textOf), ['Cancel', 'Save']);
    assert.equal(r.doc.activeElement, nameInput(d), 'the focus starts in the name field');
  });

  test('Save stores type ids and the name only: no owner, no character, no clone; the dialog closes and the focus returns to the Implants button', async () => {
    const r = await rig();
    const d = await openNew(r);
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha'); const beta = await idOf(2, 'Mid-grade Crystal Beta');
    nameInput(d).value = '  Abyss tank ';
    pickIn(selects(d)[0]!, alpha); pickIn(selects(d)[1]!, beta);
    button(d, 'Save').click();
    await settle();
    assert.equal(dialogs(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
    assert.deepEqual(saved(r), [{ v: 1, id: 'is-1', name: 'Abyss tank', slots: { '1': alpha, '2': beta }, createdAt: T0, updatedAt: T0 }]);
    assert.deepEqual(Object.keys(saved(r)[0]!).sort(), ['createdAt', 'id', 'name', 'slots', 'updatedAt', 'v']);
  });

  test('the default name counts up and skips a name that exists', async () => {
    const r = await rig({ rows: [row('a', 'Implant set 1', { '1': 5 }), row('b', 'implant set 2', { '1': 6 })] });
    const d = await openNew(r);
    assert.equal(nameInput(d).value, 'Implant set 3');
  });

  test('an empty name: the field is bad, aria-invalid, the error line is an alert, the focus goes to the name; nothing is written', async () => {
    const r = await rig();
    const d = await openNew(r);
    nameInput(d).value = '   ';
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(d, 'Save').click();
    await settle();
    const field = nameInput(d).parentNode!;
    assert.ok(field.classNames().includes('is-bad'));
    assert.equal(nameInput(d).getAttribute('aria-invalid'), 'true');
    const err = byClass(field, 'fm-err')[0]!;
    assert.equal(textOf(err), 'Name the set.');
    assert.equal(err.getAttribute('role'), 'alert');
    assert.equal(r.doc.activeElement, nameInput(d));
    assert.equal(r.store.puts, 0);
    nameInput(d).dispatch('input');                         // typing clears it
    assert.equal(byClass(field, 'fm-err').length, 0);
    assert.equal(nameInput(d).hasAttribute('aria-invalid'), false);
  });

  test('a set with no implant is refused with a status line; picking one clears it', async () => {
    const r = await rig();
    const d = await openNew(r);
    button(d, 'Save').click();
    await settle();
    assert.equal(r.store.puts, 0);
    const msg = byClass(d, 'fm-msg')[0]!;
    assert.equal(textOf(msg), 'Pick at least one implant.');
    assert.equal(msg.getAttribute('role'), 'status');
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    assert.equal(byClass(d, 'fm-msg').length, 0);
  });

  test('a taken name (case does not matter) says so', async () => {
    const r = await rig({ rows: [row('a', 'Abyss tank', { '1': 5 })] });
    const d = await openNew(r);
    nameInput(d).value = 'ABYSS TANK';
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(d, 'Save').click();
    await settle();
    assert.equal(textOf(byClass(nameInput(d).parentNode!, 'fm-err')[0]!), 'A set with this name exists.');
    assert.equal(r.store.puts, 0);
  });

  test('the name is cut to 50 characters (code points) and stored in NFC', async () => {
    const r = await rig();
    const d = await openNew(r);
    nameInput(d).value = `${'é'.repeat(20)}${'😀'.repeat(40)}`;     // decomposed e + acute: 20 characters in NFC
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(d, 'Save').click();
    await settle();
    const name = saved(r)[0]!.name;
    assert.equal([...name].length, 50);
    assert.equal(name, name.normalize('NFC'));
    assert.ok(name.startsWith('é'.repeat(20)));
  });

  test('typing past the limit is cut at 50 NFC code points on input; 50 astral characters (100 UTF-16 units) are allowed', async () => {
    const r = await rig();
    const d = await openNew(r);
    const input = nameInput(d);
    input.value = '😀'.repeat(50); input.dispatch('input');
    assert.equal([...input.value].length, 50, 'no cut: 100 UTF-16 units are 50 characters');
    input.value = '😀'.repeat(60); input.dispatch('input');
    assert.equal(input.value, '😀'.repeat(50));
    input.value = `${'e\u0301'.repeat(60)}`; input.dispatch('input');                     // decomposed: 60 code points in NFD, 60 in NFC
    assert.equal([...input.value.normalize('NFC')].length, 50);
    input.value = 'e\u0301'.repeat(50) + 'xyz'; input.dispatch('input');
    assert.equal([...input.value.normalize('NFC')].length, 50, 'the count is of the NFC name, not of the raw units');
  });

  test('M-5: a 100 KB paste is cut once to 50 characters (fast), and a composing input is left alone until compositionend', async () => {
    const r = await rig();
    const d = await openNew(r);
    const input = nameInput(d);
    const t0 = Date.now();
    input.value = 'e\u0301'.repeat(50_000); input.dispatch('input');
    assert.ok(Date.now() - t0 < 1000, 'linear, not quadratic');
    assert.equal([...input.value].length, 50);
    assert.equal(input.value, input.value.normalize('NFC'));
    input.value = 'x'.repeat(60); input.dispatch('input', { isComposing: true });
    assert.equal(input.value.length, 60, 'not cut while composing');
    input.dispatch('compositionend');
    assert.equal(input.value.length, 50);
  });

  test('a saved pick the engine does not list is marked: is-bad, aria-invalid, the Slot {n} line (alert); Save is refused until it is changed', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha');
    const r = await rig({ rows: [row('a', 'Abyss tank', { '1': alpha, '3': 999999 })] });
    const mine = await openMine(r);
    button(mine, 'Edit Abyss tank').click();
    await settle();
    const d = top(r);
    assert.equal(d.getAttribute('aria-label'), 'Edit Abyss tank');
    const third = selects(d)[2]!;
    const field = third.parentNode!;
    assert.ok(field.classNames().includes('is-bad'));
    assert.equal(third.getAttribute('aria-invalid'), 'true');
    assert.equal(third.value, '999999', 'the saved pick stays visible');
    const err = byClass(field, 'fm-err')[0]!;
    assert.equal(textOf(err), "Slot 3: this implant is not in the engine's data.");
    assert.equal(err.getAttribute('role'), 'alert');
    assert.equal(byClass(d, 'is-bad').filter((n) => n.classNames().includes('fm-impslot')).length, 1);
    button(d, 'Save').click();
    await settle();
    assert.equal(r.store.puts, 0, 'nothing is written while a pick is bad');
    assert.equal(r.doc.activeElement, third, 'the focus goes to the first bad picker');
    pickIn(third, '');
    assert.equal(field.classNames().includes('is-bad'), false);
    assert.equal(third.hasAttribute('aria-invalid'), false);
    button(d, 'Save').click();
    await settle();
    assert.deepEqual(saved(r)[0]!.slots, { '1': alpha });
  });

  test('100 sets: the limit line, Save is aria-disabled and writes nothing', async () => {
    const rows = Array.from({ length: MAX_SETS }, (_, i) => row(`s${i}`, `Set ${i}`, { '1': 5 }));
    const r = await rig({ rows });
    const d = await openNew(r);
    const msg = byClass(d, 'fm-msg')[0]!;
    assert.equal(textOf(msg), 'You have 100 sets. Delete one to save another.');
    assert.equal(msg.getAttribute('role'), 'status');
    assert.equal(msg.getAttribute('data-tone'), 'warn');
    const save = button(d, 'Save');
    assert.equal(save.getAttribute('aria-disabled'), 'true');
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    save.click();
    await settle();
    assert.equal(r.store.puts, 0);
  });

  test('the 100th set is stored; a 101st that races in is refused by the store logic with the same line', async () => {
    const rows = Array.from({ length: MAX_SETS - 1 }, (_, i) => row(`s${i}`, `Set ${i}`, { '1': 5 }));
    const r = await rig({ rows });
    const d = await openNew(r);
    assert.equal(byClass(d, 'fm-msg').length, 0);
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    await r.store.put(row('late', 'Late', { '1': 6 }), null);              // another window filled the last place
    button(d, 'Save').click();
    await settle();
    assert.equal(textOf(byClass(d, 'fm-msg')[0]!), 'You have 100 sets. Delete one to save another.');
    assert.equal(button(d, 'Save').getAttribute('aria-disabled'), 'true');
    assert.equal(saved(r).length, MAX_SETS);
  });

  test('the store is not open (LB-20): the alert shows at once and Save shows it again; nothing is written', async () => {
    const r = await rig({ down: true });
    const d = await openNew(r);
    const msg = byClass(d, 'fm-msg')[0]!;
    assert.equal(textOf(msg), t('fm.lb.20'));
    assert.equal(msg.getAttribute('role'), 'alert');
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(d, 'Save').click();
    await settle();
    assert.equal(textOf(byClass(d, 'fm-msg')[0]!), t('fm.lb.20'));
    assert.equal(r.store.puts, 0);
  });

  test('a write refused for space (LB-19) shows the app text in an alert and keeps the dialog', async () => {
    const r = await rig();
    r.full = { text: 'Cannot save: the library is full (498 of 500 MB). Delete fits you do not need, or back up the library first.', action: 'Back up library' };
    r.store.failPut = { code: 'full' };
    const d = await openNew(r);
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(d, 'Save').click();
    await settle();
    const msg = byClass(d, 'fm-msg')[0]!;
    assert.equal(textOf(msg), r.full.text);
    assert.equal(msg.getAttribute('role'), 'alert');
    assert.equal(dialogs(r).length, 1);
    r.store.failPut = null;
    button(d, 'Save').click();                                                 // the user tries again after making room
    await settle();
    assert.equal(dialogs(r).length, 0);
    assert.equal(saved(r).length, 1);
  });

  test('another store failure is LB-20', async () => {
    const r = await rig();
    r.store.failPut = { code: 'unavailable' };
    const d = await openNew(r);
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(d, 'Save').click();
    await settle();
    assert.equal(textOf(byClass(d, 'fm-msg')[0]!), t('fm.lb.20'));
  });

  test('two quick presses of Save store one set', async () => {
    const r = await rig();
    const d = await openNew(r);
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    const save = button(d, 'Save');
    save.click(); save.click();
    await settle();
    assert.equal(saved(r).length, 1);
  });

  test('KI-30: Cancel, Escape and Close do not close the builder while a save runs', async () => {
    const r = await rig();
    const d = await openNew(r);
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    const real = r.store.put.bind(r.store);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    let started = false;
    r.store.put = async (v, o) => { started = true; await gate; return real(v, o); };
    button(d, 'Save').click();
    await settle();
    assert.equal(started, true);
    button(d, 'Cancel').click();
    d.parentNode!.key('Escape');
    button(d, 'Close').click();
    assert.equal(dialogs(r).length, 1, 'the builder stays open while the write runs');
    release();
    await settle();
    assert.equal(saved(r).length, 1);
    assert.equal(dialogs(r).length, 0, 'it closes by itself once the write is done');
  });

  test('Cancel and Escape close without writing; the focus returns to the Implants button', async () => {
    const r = await rig();
    let d = await openNew(r);
    pickIn(selects(d)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(d, 'Cancel').click();
    assert.equal(dialogs(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
    d = await openNew(r);
    d.parentNode!.key('Escape');
    assert.equal(dialogs(r).length, 0);
    assert.equal(r.store.puts, 0);
    d = await openNew(r);
    button(d, 'Close').click();
    assert.equal(dialogs(r).length, 0);
  });
});

describe('Start from… (#builder)', () => {
  test('the menu lists the open fit, a held jump clone and the named sets; a named set fills its slots and keeps no link', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha'); const beta = await idOf(2, 'Mid-grade Crystal Beta');
    const held: ClonesAnswer = { active: { implants: [alpha] }, jumpClones: [{ id: 111, name: 'Abyss clone', implants: [beta] }] } as unknown as ClonesAnswer;
    const r = await rig({ held, fit: [alpha] });
    const d = await openNew(r);
    const start = button(d, 'Start from…');
    start.click();
    await settle();
    assert.equal(start.getAttribute('aria-expanded'), 'true');
    const m = menu(r);
    assert.equal(m.getAttribute('aria-label'), 'Start from');
    assert.equal(textOf(m.querySelector('.fm-menu-h')!), 'Start from');
    const labels = m.querySelectorAll('button').map(textOf);
    assert.deepEqual(labels.slice(0, 3), ['Active clone of Vela Nyx', 'Abyss clone of Vela Nyx', 'Implant lines of this fit']);
    assert.ok(labels.includes('Mid-grade Crystal') && labels.includes('High-grade Amulet'));
    assert.ok(m.querySelectorAll('button').every((b) => b.getAttribute('role') === 'menuitem'));
    entry(m, 'Mid-grade Crystal').click();
    await settle();
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(start.getAttribute('aria-expanded'), 'false');
    assert.equal(r.doc.activeElement, start);
    const picked = selects(d).map((s) => s.value);
    assert.deepEqual(picked.slice(0, 6).every((v) => v !== ''), true);
    assert.deepEqual(picked.slice(6), ['', '', '', '']);
    assert.equal(picked[0], String(alpha));
    assert.equal(nameInput(d).value, 'Implant set 1', 'the name is not changed');
  });

  test('ids without a known slot (a clone, the fit) are placed by the engine\'s implantSlot; an id the engine does not know is left out', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha'); const beta = await idOf(2, 'Mid-grade Crystal Beta');
    const r = await rig({ fit: [beta, alpha, 888888] });
    const d = await openNew(r);
    button(d, 'Start from…').click();
    await settle();
    entry(menu(r), 'Implant lines of this fit').click();
    await settle();
    assert.deepEqual(selects(d).slice(0, 3).map((s) => s.value), [String(alpha), String(beta), '']);
  });

  test('Start from replaces every row; ArrowDown and Enter work, Escape closes the menu and leaves the dialog', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha');
    const r = await rig({ fit: [alpha] });
    const d = await openNew(r);
    pickIn(selects(d)[3]!, await idOf(4, 'Genolution Core Augmentation CA-4'));
    button(d, 'Start from…').click();
    await settle();
    menu(r).key('Escape');
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(dialogs(r).length, 1, 'the dialog stays');
    assert.equal(r.doc.activeElement, button(d, 'Start from…'));
    button(d, 'Start from…').click();
    await settle();
    assert.equal(r.doc.activeElement, menu(r).querySelectorAll('button')[0], 'the first entry is focused');
    menu(r).key('ArrowDown');
    menu(r).key('ArrowUp');
    menu(r).key('Enter');                                                       // "Implant lines of this fit"
    await settle();
    assert.equal(selects(d)[0]!.value, String(alpha));
    assert.equal(selects(d)[3]!.value, '', 'every row was replaced');
  });
});

describe('Start from a named jump clone: the clone name is the default set name', () => {
  const startsWith = (m: FakeNode, text: string): FakeNode => m.descendants().find((n) => (n.getAttribute('role') ?? '').startsWith('menuitem') && textOf(n).startsWith(text))!;
  async function from(r: Rig, d: FakeNode, label: string): Promise<void> {
    button(d, 'Start from…').click();
    await settle();
    startsWith(menu(r), label).click();
    await settle();
  }
  const heldOf = async (name: string | undefined, active = false): Promise<ClonesAnswer> => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha'); const beta = await idOf(2, 'Mid-grade Crystal Beta');
    return { active: { implants: [alpha] }, jumpClones: [{ id: 111, ...(name === undefined ? {} : { name }), implants: active ? [] : [alpha, beta] }] } as unknown as ClonesAnswer;
  };

  test('a named clone fills the visible, editable Name field; Save stores that name and nothing of the clone list', async () => {
    const r = await rig({ held: await heldOf('FMR tank') });
    const d = await openNew(r);
    await from(r, d, 'FMR tank of');
    assert.equal(nameInput(d).value, 'FMR tank');
    assert.ok(!nameInput(d).value.includes('Vela'), 'never the character name from the label');
    nameInput(d).value = 'FMR tank edited';
    button(d, 'Save').click();
    await settle();
    assert.equal(saved(r)[0]!.name, 'FMR tank edited');
    const d2 = await openNew(r);
    await from(r, d2, 'FMR tank of');
    assert.equal(nameInput(d2).value, 'FMR tank');
    button(d2, 'Save').click();
    await settle();
    assert.deepEqual(saved(r).map((x) => x.name), ['FMR tank edited', 'FMR tank']);
    const json = JSON.stringify(saved(r));
    for (const w of ['Vela', '9001', '111', 'jumpClones', 'implants', 'active']) assert.ok(!json.includes(w), `the store holds ${w}`);
    assert.deepEqual(Object.keys(saved(r)[0]!).sort(), ['createdAt', 'id', 'name', 'slots', 'updatedAt', 'v']);
    assert.equal(r.store.puts, 2, 'only the two sets were written');
  });

  test('an unnamed clone and the active clone keep "Implant set {n}"', async () => {
    const r = await rig({ held: await heldOf(undefined) });
    const d = await openNew(r);
    await from(r, d, 'Jump clone 1 of');
    assert.equal(nameInput(d).value, 'Implant set 1');
    await from(r, d, 'Active clone of');
    assert.equal(nameInput(d).value, 'Implant set 1');
  });

  test('a typed name is not overwritten by a late Start from', async () => {
    const r = await rig({ held: await heldOf('FMR tank') });
    const d = await openNew(r);
    nameInput(d).value = 'Mine'; nameInput(d).dispatch('input');
    await from(r, d, 'FMR tank of');
    assert.equal(nameInput(d).value, 'Mine');
    assert.ok(selects(d)[0]!.value !== '', 'the implants were still copied');
  });

  test('a later source without a name puts the default back (the earlier clone name does not stay)', async () => {
    const r = await rig({ held: await heldOf('FMR tank') });
    const d = await openNew(r);
    await from(r, d, 'FMR tank of');
    await from(r, d, 'Active clone of');
    assert.equal(nameInput(d).value, 'Implant set 1');
  });

  test('two named clones in a row: the second name wins', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha');
    const held = { active: { implants: [alpha] }, jumpClones: [{ id: 1, name: 'FMR tank', implants: [alpha] }, { id: 2, name: 'FMR speed', implants: [alpha] }] } as unknown as ClonesAnswer;
    const r = await rig({ held });
    const d = await openNew(r);
    await from(r, d, 'FMR tank of');
    await from(r, d, 'FMR speed of');
    assert.equal(nameInput(d).value, 'FMR speed');
  });

  test('the name field stays visible and editable', async () => {
    const r = await rig({ held: await heldOf('FMR tank') });
    const d = await openNew(r);
    await from(r, d, 'FMR tank of');
    const n = nameInput(d);
    for (const a of ['readonly', 'disabled', 'hidden']) assert.equal(n.hasAttribute(a), false, a);
    assert.equal(n.getAttribute('type'), 'text');
  });

  test('a click before the list, then typing, then the list: the typed name stays', async () => {
    const r = await rig({ held: await heldOf('FMR tank') });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    const real = r.store.list.bind(r.store);
    r.store.list = async () => { await gate; return real(); };
    const d = await openNew(r);
    await from(r, d, 'FMR tank of');
    nameInput(d).value = 'Mine'; nameInput(d).dispatch('input');
    release();
    await settle();
    assert.equal(nameInput(d).value, 'Mine');
  });

  test('a click on an unnamed source before the list leaves no stale clone name', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha');
    const held = { active: { implants: [alpha] }, jumpClones: [{ id: 1, name: 'FMR tank', implants: [alpha] }] } as unknown as ClonesAnswer;
    const r = await rig({ held });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    const real = r.store.list.bind(r.store);
    r.store.list = async () => { await gate; return real(); };
    const d = await openNew(r);
    await from(r, d, 'FMR tank of');
    await from(r, d, 'Active clone of');
    release();
    await settle();
    assert.equal(nameInput(d).value, 'Implant set 1');
  });

  test('freeName follows the store rules: soft hyphen, U+206A and U+2028 do not hide a collision; NFC collides; a cut ending in a space is trimmed before the suffix', async () => {
    for (const [clone, taken, want] of [
      ['FMR\u00ADtank', 'FMRtank', 'FMRtank 2'],
      ['FMR\u206Atank', 'FMRtank', 'FMRtank 2'],
      ['FMR\u2028tank', 'FMRtank', 'FMRtank 2'],
      ['cafe\u0301', 'caf\u00E9', 'caf\u00E9 2'],
    ] as const) {
      const r = await rig({ held: await heldOf(clone), rows: [row('a', taken, { '1': 1 })] });
      const d = await openNew(r);
      button(d, 'Start from…').click();
      await settle();
      menu(r).querySelectorAll('button')[1]!.click();                       // the jump clone (the active clone is first)
      await settle();
      assert.equal(nameInput(d).value, want, JSON.stringify(clone));
    }
    const base = `${'y'.repeat(47)} zzzz`;                                   // 52 code points; the cut at 48 ends in a space
    const r2 = await rig({ held: await heldOf(base), rows: [row('a', base.slice(0, 50).trimEnd(), { '1': 1 })] });
    const d2 = await openNew(r2);
    await from(r2, d2, 'yyy');
    assert.equal(nameInput(d2).value, `${'y'.repeat(47)} 2`);
  });

  test('a 100-character clone name with a taken base gets a suffix within 50 code points', async () => {
    const long = 'w'.repeat(100);
    const r = await rig({ held: await heldOf(long), rows: [row('a', 'w'.repeat(50), { '1': 1 })] });
    const d = await openNew(r);
    await from(r, d, 'www');
    assert.equal(nameInput(d).value, `${'w'.repeat(48)} 2`);
  });

  test('Edit never changes the name', async () => {
    const r = await rig({ held: await heldOf('FMR tank'), rows: [row('a', 'Abyss tank', { '1': 1 })] });
    const mine = await openMine(r);
    button(mine, 'Edit Abyss tank').click();
    await settle();
    const d = top(r);
    await from(r, d, 'FMR tank of');
    assert.equal(nameInput(d).value, 'Abyss tank');
  });

  test('a clone name over 50 code points is cut to 50', async () => {
    const r = await rig({ held: await heldOf('\u{1F680}'.repeat(60)) });
    const d = await openNew(r);
    await from(r, d, '\u{1F680}');
    assert.equal([...nameInput(d).value].length, 50);
  });

  test('a taken name gets "{base} {n}"; the base is cut to leave room for the suffix, within 50 code points', async () => {
    const r = await rig({ held: await heldOf('FMR tank'), rows: [row('a', 'fmr tank', { '1': 1 }), row('b', 'FMR tank 2', { '1': 1 })] });
    const d = await openNew(r);
    await from(r, d, 'FMR tank of');
    assert.equal(nameInput(d).value, 'FMR tank 3');
    const long = 'x'.repeat(50);
    const r2 = await rig({ held: await heldOf(long), rows: [row('a', long, { '1': 1 })] });
    const d2 = await openNew(r2);
    await from(r2, d2, 'xxx');
    assert.equal(nameInput(d2).value, `${'x'.repeat(48)} 2`);
    assert.equal([...nameInput(d2).value].length, 50);
  });

  test('Start from before the store list arrives still finds a taken name: the name waits for the list', async () => {
    const r = await rig({ held: await heldOf('FMR tank'), rows: [row('a', 'FMR tank', { '1': 1 })] });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    const real = r.store.list.bind(r.store);
    r.store.list = async () => { await gate; return real(); };
    const d = await openNew(r);
    await from(r, d, 'FMR tank of');
    assert.equal(nameInput(d).value, '', 'nothing is guessed before the list');
    release();
    await settle();
    assert.equal(nameInput(d).value, 'FMR tank 2');
  });
});

describe('Start from… and the modal', () => {
  test('Tab in the Start from float does not leave the dialog: the float closes, the focus returns to the button, the key is cancelled', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha');
    const r = await rig({ fit: [alpha] });
    const d = await openNew(r);
    button(d, 'Start from…').click();
    await settle();
    assert.ok(menu(r).contains(r.doc.activeElement));
    const e = (r.doc.activeElement as FakeNode).key('Tab');
    assert.equal(e.defaultPrevented, true);
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(r.doc.activeElement, button(d, 'Start from…'));
  });
});

describe('My sets (#mysets)', () => {
  const sets = async (): Promise<ImplantSet[]> => {
    const a1 = await idOf(1, 'Mid-grade Crystal Alpha'); const a2 = await idOf(2, 'Mid-grade Crystal Beta');
    return [row('a', 'Abyss tank', { '1': a1, '2': a2 }), row('b', 'Speed', { '3': await idOf(3, 'Mid-grade Crystal Gamma') })];
  };

  test('a dialog "My sets": a list with a row per set (name, count and slots), Use, Edit and Delete named by the set, New set… and Close', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    assert.equal(d.getAttribute('aria-label'), 'My sets');
    const list = byRole(d, 'list')[0]!;
    assert.equal(list.getAttribute('aria-label'), 'My sets');
    const items = byRole(list, 'listitem');
    assert.equal(items.length, 2);
    assert.equal(textOf(items[0]!.querySelector('.fm-nm')!), 'Abyss tank2 implants · slots 1–2');
    assert.equal(textOf(items[1]!.querySelector('.fm-sub')!), '1 implant · slots 3–3');
    assert.deepEqual(items[0]!.querySelectorAll('button').map((b) => b.getAttribute('aria-label')), ['Use Abyss tank', 'Edit Abyss tank', 'Delete Abyss tank']);
    assert.deepEqual(items[0]!.querySelectorAll('button').map(textOf), ['Use', 'Edit', 'Delete']);
    assert.equal(items[0]!.querySelectorAll('button')[0]!.getAttribute('aria-pressed'), 'false');
    assert.ok(items[0]!.querySelectorAll('button')[2]!.classNames().includes('is-bad'));
    assert.deepEqual(d.querySelectorAll('footer button').map(textOf), ['New set…', 'Close']);
    assert.ok(d.querySelectorAll('footer button')[1]!.classNames().includes('is-pri'));
    assert.ok(byClass(items[0]!, 'fm-nm')[0]!.getAttribute('dir') === 'auto');
  });

  test('M5: an empty list says so in one line and the focus is on New set…, inside the dialog', async () => {
    const r = await rig({ rows: [] });
    const d = await openMine(r);
    assert.equal(textOf(d.querySelector('.fm-dlg-b')!), 'You have no saved sets yet.');
    assert.equal(byRole(d, 'list').length, 0);
    assert.equal(r.doc.activeElement, button(d, 'New set…'));
  });

  test('Use chooses the set for every row (the label follows), the button is pressed; Use again goes back to the active clones', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    const use = button(d, 'Use Abyss tank');
    use.click();
    const cur = r.choice.current();
    assert.equal(cur.kind, 'custom');
    assert.equal(cur.kind === 'custom' && cur.name, 'Abyss tank');
    assert.equal(textOf(btn(r)), 'Implants: Abyss tank ▾');
    assert.equal(use.getAttribute('aria-pressed'), 'true');
    assert.equal(button(d, 'Use Speed').getAttribute('aria-pressed'), 'false');
    assert.equal(dialogs(r).length, 1, 'the dialog stays open');
    button(d, 'Use Speed').click();
    assert.equal(use.getAttribute('aria-pressed'), 'false');
    assert.equal(button(d, 'Use Speed').getAttribute('aria-pressed'), 'true');
    button(d, 'Use Speed').click();
    assert.equal(r.choice.current().kind, 'active');
  });

  test('Edit opens the builder filled in; Save keeps the id and createdAt, and a chosen set follows the edit', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    button(d, 'Use Abyss tank').click();
    button(d, 'Edit Abyss tank').click();
    await settle();
    const b = top(r);
    assert.equal(nameInput(b).value, 'Abyss tank');
    assert.equal(selects(b)[0]!.value, String(await idOf(1, 'Mid-grade Crystal Alpha')));
    nameInput(b).value = 'Abyss tank 2';
    pickIn(selects(b)[1]!, '');
    button(b, 'Save').click();
    await settle();
    assert.equal(dialogs(r).length, 1, 'My sets is still there');
    const got = r.store.rows.get('a')!;
    assert.equal(got.name, 'Abyss tank 2');
    assert.deepEqual(Object.keys(got.slots), ['1']);
    assert.equal(got.createdAt, T0);
    assert.equal(textOf(btn(r)), 'Implants: Abyss tank 2 ▾');
    const cur = r.choice.current();
    assert.deepEqual(cur.kind === 'custom' ? Object.keys(cur.slots) : null, ['1'], 'the numbers follow the edited set');
    assert.equal(textOf(byClass(top(r), 'fm-nm')[0]!), 'Abyss tank 21 implant · slots 1–1');
    assert.equal(r.doc.activeElement, button(top(r), 'Edit Abyss tank 2'), 'the focus returns to the edited row');
  });

  test('Edit may keep its own name (not "taken")', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    button(d, 'Edit Speed').click();
    await settle();
    button(top(r), 'Save').click();
    await settle();
    assert.equal(r.store.rows.get('b')!.name, 'Speed');
    assert.equal(dialogs(r).length, 1);
  });

  test('Delete asks first (alertdialog above My sets); Cancel keeps the set', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    button(d, 'Delete Abyss tank').focus();                                    // a real click focuses the button first
    button(d, 'Delete Abyss tank').click();
    const q = top(r);
    assert.equal(r.doc.activeElement, button(q, 'Cancel'), 'the question opens with the focus on Cancel');
    assert.notEqual(q, d);
    assert.equal(q.getAttribute('role'), 'alertdialog');
    assert.equal(q.getAttribute('aria-modal'), 'true');
    assert.equal(q.getAttribute('aria-label'), 'Delete Abyss tank?');
    assert.equal(textOf(q.querySelector('h2')!), 'Delete Abyss tank?');
    assert.equal(textOf(byClass(q, 'fm-hint')[0]!), 'Fits are not changed.');
    assert.deepEqual(q.querySelectorAll('footer button').map(textOf), ['Cancel', 'Delete']);
    assert.ok(q.querySelectorAll('footer button')[1]!.classNames().includes('is-bad'));
    const scrims = byClass(r.root, 'fm-scrim');
    assert.equal(scrims.at(-1)!.contains(q), true, 'the question stands above My sets');
    button(q, 'Cancel').click();
    assert.equal(dialogs(r).length, 1);
    assert.equal(r.store.rows.size, 2);
    assert.equal(r.doc.activeElement, button(d, 'Delete Abyss tank'));
  });

  test('Delete removes the set, draws the list again and puts the focus inside; a chosen set goes back to the active clones', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    button(d, 'Use Abyss tank').click();
    button(d, 'Delete Abyss tank').click();
    button(top(r), 'Delete').click();
    await settle();
    assert.deepEqual([...r.store.rows.keys()], ['b']);
    assert.equal(r.choice.current().kind, 'active');
    assert.equal(byRole(top(r), 'listitem').length, 1);
    assert.ok(top(r).contains(r.doc.activeElement as FakeNode), 'the focus is inside My sets');
    assert.equal(dialogs(r).length, 1);
  });

  test('Escape on the question closes only the question', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    button(d, 'Delete Speed').focus();
    button(d, 'Delete Speed').click();
    (r.doc.activeElement as FakeNode).key('Escape');                           // the key goes to the focused element, as in a browser
    assert.equal(dialogs(r).length, 1);
    assert.equal(dialogs(r)[0], d);
    assert.equal(r.doc.activeElement, button(d, 'Delete Speed'), 'the focus returns to the opener');
    assert.equal(r.store.rows.size, 2);
  });

  test('Tab in the question stays in the question (wraps both ways)', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    button(d, 'Delete Speed').focus();
    button(d, 'Delete Speed').click();
    const q = top(r);
    const del = button(q, 'Delete');
    const closeX = button(q, 'Close');
    assert.equal(r.doc.activeElement, button(q, 'Cancel'));
    del.focus();
    const e = (r.doc.activeElement as FakeNode).key('Tab');                    // last control: wraps to the first control of the question
    assert.equal(e.defaultPrevented, true);
    assert.equal(r.doc.activeElement, closeX);
    const e2 = closeX.key('Tab', { shiftKey: true });
    assert.equal(e2.defaultPrevented, true);
    assert.equal(r.doc.activeElement, del);
    assert.equal(dialogs(r).length, 2, 'both dialogs are still there');
  });

  test('no sets: no list, New set… is there; New set… opens the builder above and a saved set shows in the list', async () => {
    const r = await rig();
    const d = await openMine(r);
    assert.equal(byRole(d, 'list').length, 0);
    button(d, 'New set…').click();
    await settle();
    const b = top(r);
    assert.equal(b.getAttribute('aria-label'), 'New set');
    pickIn(selects(b)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(b, 'Save').click();
    await settle();
    assert.equal(byRole(top(r), 'listitem').length, 1);
    assert.equal(textOf(byClass(top(r), 'fm-nm')[0]!), 'Implant set 11 implant · slots 1–1');
  });

  test('the store is not open, or fails to list (LB-20): the alert replaces the list', async () => {
    const r = await rig({ down: true });
    let d = await openMine(r);
    assert.equal(textOf(byClass(d, 'fm-msg')[0]!), t('fm.lb.20'));
    assert.equal(byClass(d, 'fm-msg')[0]!.getAttribute('role'), 'alert');
    button(d, 'Close').click();
    const r2 = await rig(); r2.store.failList = true;
    d = await openMine(r2);
    assert.equal(textOf(byClass(d, 'fm-msg')[0]!), t('fm.lb.20'));
  });

  test('keys: the focus starts on the first control; Tab cycles inside the dialog; Close and Escape close it and the focus goes back to the Implants button', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    assert.equal(r.doc.activeElement, button(d, 'Use Abyss tank'));
    const order = d.querySelectorAll('button').map((b) => b.getAttribute('aria-label') ?? textOf(b));
    assert.deepEqual(order, ['Close', 'Use Abyss tank', 'Edit Abyss tank', 'Delete Abyss tank', 'Use Speed', 'Edit Speed', 'Delete Speed', 'New set…', 'Close']);
    r.doc.activeElement = d.querySelectorAll('footer button')[1]!;
    d.parentNode!.key('Tab');
    assert.equal(r.doc.activeElement, d.querySelectorAll('button')[0], 'Tab from the last control wraps to the first');
    d.parentNode!.key('Escape');
    assert.equal(dialogs(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
  });

  test('the choice changing from outside moves the pressed state', async () => {
    const r = await rig({ rows: await sets() });
    const d = await openMine(r);
    r.choice.choose({ kind: 'custom', id: 'b', name: 'Speed', slots: { '3': await idOf(3, 'Mid-grade Crystal Gamma') } });
    assert.equal(button(d, 'Use Speed').getAttribute('aria-pressed'), 'true');
    r.choice.reset();
    assert.equal(button(d, 'Use Speed').getAttribute('aria-pressed'), 'false');
  });
});

describe('the narrow window (#narrow: sheets under 560 px)', () => {
  test('the builder, My sets and the question stand in a scrim.is-sheet; Start from… is a sheet menu; wide windows have no sheet', async () => {
    const r = await rig({ width: 400, rows: [row('a', 'Abyss tank', { '1': 5 })], fit: [5] });
    let d = await openNew(r);
    assert.ok(d.parentNode!.classNames().includes('is-sheet'));
    button(d, 'Start from…').click();
    await settle();
    const m = menu(r);
    assert.ok(m.parentNode!.classNames().includes('is-sheet'));
    assert.equal(byClass(r.root, 'fm-float').length, 0);
    m.parentNode!.dispatch('mousedown');                                       // a click on the scrim closes the sheet menu
    assert.equal(byRole(r.root, 'menu').length, 0);
    button(d, 'Cancel').click();
    d = await openMine(r);
    assert.ok(d.parentNode!.classNames().includes('is-sheet'));
    button(d, 'Delete Abyss tank').click();
    assert.ok(top(r).parentNode!.classNames().includes('is-sheet'));
    const wide = await rig({ width: 900 });
    const w = await openNew(wide);
    assert.equal(w.parentNode!.classNames().includes('is-sheet'), false);
    button(w, 'Start from…').click();
    await settle();
    assert.ok(menu(wide).parentNode!.classNames().includes('fm-float'));
  });

  test('the bad-slot error is the same row in the sheet', async () => {
    const r = await rig({ width: 400, rows: [row('a', 'Abyss tank', { '3': 999999 })] });
    const d = await openMine(r);
    button(d, 'Edit Abyss tank').click();
    await settle();
    assert.equal(textOf(byClass(top(r), 'fm-err')[0]!), "Slot 3: this implant is not in the engine's data.");
  });
});

describe('My sets: old empty rows, a vanished set, the choice listener, LB-19', () => {
  test('an empty old row is not listed (no "Infinity" range)', async () => {
    const r = await rig({ rows: [row('e', 'Old empty', {}), row('a', 'Abyss tank', { '1': 5 })] });
    const d = await openMine(r);
    assert.equal(byRole(d, 'listitem').length, 1);
    assert.ok(!d.textContent.includes('Infinity') && !d.textContent.includes('Old empty'));
  });

  test('Save of a set that was deleted elsewhere says so (not the LB-20 alert), disables Save and draws My sets again', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha'); const beta = await idOf(2, 'Mid-grade Crystal Beta');
    const r = await rig({ rows: [row('a', 'Abyss tank', { '1': alpha }), row('b', 'Speed', { '2': beta })] });
    const d = await openMine(r);
    button(d, 'Edit Abyss tank').click();
    await settle();
    const b = top(r);
    r.store.rows.delete('a');
    button(b, 'Save').click();
    await settle();
    const note = byRole(b, 'status').map(textOf);
    assert.deepEqual(note, ['This set is no longer there. The list shows what is left.']);
    assert.equal(byRole(b, 'alert').filter((a) => a.textContent.includes('could not be opened')).length, 0, 'not LB-20');
    assert.equal(button(b, 'Save').getAttribute('aria-disabled'), 'true');
    assert.equal(byRole(d, 'listitem').length, 1, 'My sets was refreshed');
    assert.equal(dialogs(r).length, 2);
  });

  test('M-4: the refresh after "no longer there" leaves the focus in the open builder; Escape closes the builder, not My sets', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha');
    const r = await rig({ rows: [row('a', 'Abyss tank', { '1': alpha }), row('b', 'Speed', { '2': alpha })] });
    const d = await openMine(r);
    button(d, 'Edit Abyss tank').click();
    await settle();
    const b = top(r);
    r.store.rows.delete('a');
    button(b, 'Save').click();
    await settle();
    assert.equal(byRole(d, 'listitem').length, 1, 'My sets was refreshed');
    const at = (r.doc as unknown as { activeElement: FakeNode | null }).activeElement;
    assert.ok(at !== null && b.contains(at), 'the focus is still inside the builder');
    assert.ok(!d.contains(at!));
  });

  test('destroy removes the choice listener of a kept My sets dialog', async () => {
    const r = await rig({ rows: [row('a', 'Abyss tank', { '1': 5 })] });
    let live = 0;
    const orig = r.choice.onChanged.bind(r.choice);
    r.choice.onChanged = (fn) => { live++; const off = orig(fn); return () => { live--; off(); }; };
    await openMine(r);
    assert.equal(live, 1);
    r.ctl.destroy();
    assert.equal(live, 0);
  });

  test('LB-19: a full store on Save shows the message with a Back up library button that runs the backup command', async () => {
    const calls: string[] = [];
    const { doc, root } = makeDom();
    root.setAttribute('class', 'fm');
    const choice = createImplantChoice({ engine, characters: () => [] });
    const store = fakeStore();
    store.failPut = { code: 'full' };
    const api = createImplantSets({ store, now: () => T0, newId: () => 'is-1' });
    const ctl = mountImplants(asDoc(doc), { choice, characters: () => [], setsApi: () => api, engine, full: () => ({ text: 'Cannot save: the library is full (498 of 500 MB).', action: 'Back up library' }), onBackup: () => { calls.push('backup'); } });
    root.appendChild(ctl.button as unknown as FakeNode);
    ctl.button.click();
    const m = byRole(root, 'menu')[0]!;
    m.descendants().find((n) => textOf(n) === 'New set…')!.click();
    await settle();
    const b = dialogs0(root).at(-1)!;
    pickIn(selects(b)[0]!, await idOf(1, 'Mid-grade Crystal Alpha'));
    button(b, 'Save').click();
    await settle();
    const alert = byRole(b, 'alert').find((a) => a.textContent.includes('library is full'))!;
    assert.ok(alert);
    assert.deepEqual(alert.querySelectorAll('button').map(textOf), ['Back up library']);
    assert.ok(alert.querySelector('.fm-acts'));
    alert.querySelector('button')!.click();
    assert.deepEqual(calls, ['backup']);
  });
});

describe('destroy', () => {
  test('destroying the control closes the dialogs it opened', async () => {
    const r = await rig({ rows: [row('a', 'Abyss tank', { '1': 5 })] });
    await openMine(r);
    r.ctl.destroy();
    assert.equal(dialogs(r).length, 0);
  });
});

describe('Change… of the Skills popover asks the control to open', () => {
  test('registerMenu: the control opens its menu when it is on the page, says no when it is not, and unregisters on destroy', async () => {
    const openers = new Set<(probe?: boolean) => boolean>();
    const { doc, root } = makeDom();
    root.setAttribute('class', 'fm');
    const choice = createImplantChoice({ engine, characters: () => [] });
    const ctl = mountImplants(asDoc(doc), { choice, characters: () => [], registerMenu: (open) => { openers.add(open); return () => { openers.delete(open); }; } });
    assert.equal(openers.size, 1);
    const ask = (): boolean => [...openers][0]!();
    assert.equal(ask(), false, 'the button is not in the window');
    const probe = (): boolean => [...openers][0]!(true);
    assert.equal(probe(), false, 'a probe before the button is on the page says no');
    root.appendChild(ctl.button as unknown as FakeNode);
    assert.equal(probe(), true);
    assert.equal(byRole(root, 'menu').length, 0, 'a probe opens nothing');
    assert.equal(ask(), true);
    assert.equal(byRole(root, 'menu').length, 1);
    assert.equal(ask(), true, 'asking again does not close it');
    assert.equal(byRole(root, 'menu').length, 1);
    ctl.destroy();
    assert.equal(openers.size, 0);
  });
});

describe('privacy', () => {
  test('a saved set holds ids and a name; the characters and clones the dialogs read from never reach the row', async () => {
    const alpha = await idOf(1, 'Mid-grade Crystal Alpha');
    const held: ClonesAnswer = { active: { implants: [alpha] }, jumpClones: [{ id: 111, name: 'Abyss clone', implants: [alpha] }] } as unknown as ClonesAnswer;
    const r = await rig({ held });
    const d = await openNew(r);
    button(d, 'Start from…').click();
    await settle();
    entry(menu(r), 'Abyss clone of Vela Nyx').click();
    await settle();
    nameInput(d).value = 'From a clone';
    button(d, 'Save').click();
    await settle();
    const json = JSON.stringify(saved(r));
    for (const w of ['Vela', '9001', 'Abyss clone', '111', 'location', 'characterId', 'owner']) assert.ok(!json.includes(w), `the row holds ${w}`);
    assert.deepEqual(Object.keys(saved(r)[0]!).sort(), ['createdAt', 'id', 'name', 'slots', 'updatedAt', 'v']);
  });
});

// ---- implant sets 2: My sets expand, the builder's second lines and Whole set ------------------------------------------------------------------------------------------------------
describe('My sets: the Implants expand per row (plan section 7)', () => {
  const SPEED = (): ImplantSet => row('s-1', 'Speed', { '1': crystal('Alpha'), '2': crystal('Beta'), '6': crystal('Omega') });
  const OTHER = (): ImplantSet => row('s-2', 'Other', { '7': crystal('Gamma') });
  const items = (d: FakeNode): FakeNode[] => d.querySelectorAll('.fm-srr');
  const speed = (d: FakeNode): FakeNode => items(d).find((li) => textOf(li.children[0]!).startsWith('Speed'))!;
  const other = (d: FakeNode): FakeNode => items(d).find((li) => textOf(li.children[0]!).startsWith('Other'))!;
  const toggle = (li: FakeNode): FakeNode => li.querySelector('.fm-acts')!.querySelectorAll('button')[0]!;
  const paneIn = (li: FakeNode): FakeNode | undefined => li.children.find((c) => c.classNames().includes('fm-imppane'));

  test('a disclosure button "Implants" first in .fm-acts: aria-expanded false, true, false; focus stays on it; no aria-controls', async () => {
    const r = await rig({ bonus: true, rows: [SPEED(), OTHER()] });
    const d = await openMine(r);
    const li = speed(d);
    const b = toggle(li);
    assert.equal(b.getAttribute('aria-label'), 'Implants of Speed');
    assert.match(textOf(b), /^Implants/);
    assert.equal(b.getAttribute('aria-expanded'), 'false');
    assert.equal(b.hasAttribute('aria-controls'), false);
    assert.equal(paneIn(li), undefined);
    b.focus(); b.click();
    assert.equal(b.getAttribute('aria-expanded'), 'true');
    assert.equal(r.doc.activeElement, b);
    await r.clock.flush();
    assert.equal(r.doc.activeElement, b);
    b.click();
    assert.equal(b.getAttribute('aria-expanded'), 'false');
    assert.equal(r.doc.activeElement, b);
    assert.equal(paneIn(li), undefined);
    assert.equal(b.querySelector('[aria-hidden="true"]')!.textContent, ' ▸');
  });

  test('the content sits inside the listitem after .fm-acts: the slot list with bonus lines, then Whole set; a plain box, no live region', async () => {
    const r = await rig({ bonus: true, rows: [SPEED(), OTHER()] });
    const d = await openMine(r);
    const li = speed(d);
    toggle(li).click();
    await r.clock.flush();
    assert.deepEqual(li.children.map((c) => c.classNames()[0]), ['fm-nm', 'fm-acts', 'fm-imppane']);
    const pane = paneIn(li)!;
    assert.equal(pane.hasAttribute('role'), false);
    assert.equal(pane.hasAttribute('aria-live'), false);
    assert.deepEqual(pane.children.map((c) => c.classNames()[0]), ['fm-implist', 'fm-impsum']);
    assert.deepEqual(pane.children[0]!.children.map((x) => textOf(x.children[0]!)), ['Slot 1', 'Slot 2', 'Slot 6']);
    assert.match(textOf(pane.children[0]!.children[0]!.children[2]!), /Ship Velocity Bonus \+/);
    assert.equal(textOf(pane.children[1]!.children[0]!), 'Whole set');
    assert.equal(paneIn(other(d)), undefined, 'only that row');
    assert.equal(toggle(li).textContent.includes('▾'), true);
  });

  test('an opened set stays open after load() (a refresh of the list, e.g. after an edit or another set is used)', async () => {
    const r = await rig({ bonus: true, rows: [SPEED(), OTHER()] });
    const d = await openMine(r);
    toggle(speed(d)).click(); toggle(other(d)).click();
    await r.clock.flush();
    toggle(other(d)).click();                                                          // the second is closed again
    button(other(d), 'Use Other').click();                                              // the choice changes: only the Use state is redrawn
    await settle();
    // an edit saves and load() draws the list again
    button(speed(d), 'Edit Speed').click();
    await settle();
    button(top(r), 'Save').click();
    await settle(); await r.clock.flush();
    const dd = top(r);
    assert.equal(toggle(speed(dd)).getAttribute('aria-expanded'), 'true', 'Speed was open');
    assert.ok(paneIn(speed(dd)), 'its content is drawn again');
    assert.equal(toggle(other(dd)).getAttribute('aria-expanded'), 'false');
    assert.equal(paneIn(other(dd)), undefined);
  });

  test('loading: a spinner and hidden text; a failure is one text and no Retry (closing and opening reads again)', async () => {
    const r = await rig({ bonus: true, rows: [SPEED()] });
    const d = await openMine(r);
    const li = speed(d);
    r.bonus.ctl.fail = true;
    let go!: () => void; r.bonus.ctl.gate = new Promise<void>((res) => { go = res; });
    toggle(li).click();
    assert.equal(byClass(paneIn(li)!, 'fm-impwait')[0]!.getAttribute('aria-hidden'), 'true');
    go(); r.bonus.ctl.gate = null; await r.clock.flush();
    assert.equal(textOf(byClass(paneIn(li)!, 'fm-err')[0]!), 'Implant bonuses could not be loaded.');
    assert.equal(paneIn(li)!.querySelectorAll('button').length, 0);
    r.bonus.ctl.fail = false;
    toggle(li).click(); toggle(li).click(); await r.clock.flush();
    assert.equal(byClass(paneIn(li)!, 'fm-err').length, 0);
    assert.equal(byClass(paneIn(li)!, 'fm-impsum').length, 1);
  });

  test('without the bonus service there is no disclosure button (old callers)', async () => {
    const r = await rig({ rows: [SPEED()] });
    const d = await openMine(r);
    assert.equal(speed(d).querySelector('.fm-acts')!.querySelectorAll('button').length, 3);
  });
});

describe('the builder: a second line per slot and the Whole set block (plan section 7, no live region, 150 ms)', () => {
  const lineTexts = (field: FakeNode): string[] => field.children.filter((c) => c.classNames().includes('fm-impb')).map(textOf);
  const fields = (d: FakeNode): FakeNode[] => d.querySelectorAll('.fm-impslot');
  const sum = (d: FakeNode): FakeNode | undefined => byClass(d, 'fm-impsum')[0];

  test('a pick shows its bonus texts as .fm-impb siblings of the picker, and the Whole set block follows 150 ms later; nothing is a live region', async () => {
    const r = await rig({ bonus: true });
    const d = await openNew(r);
    assert.equal(sum(d), undefined, 'no pick, no block');
    pickIn(selects(d)[0]!, crystal('Alpha'));
    assert.equal(r.bonus.calls.length, 0);
    assert.equal(fields(d)[0]!.classNames().includes('is-busy'), false, 'nothing to dim yet');
    assert.equal(byClass(sum(d)!, 'fm-impwait').length, 1, 'one state line');
    await r.clock.advance(149); assert.equal(r.bonus.calls.length, 0);
    await r.clock.advance(1);
    assert.equal(r.bonus.calls.length, 1);
    assert.deepEqual(fields(d)[0]!.children.map((c) => c.tagName), ['label', 'select', 'span']);
    assert.match(lineTexts(fields(d)[0]!)[0]!, /^Ship Velocity Bonus \+/);
    assert.equal(textOf(sum(d)!.children[0]!), 'Whole set');
    assert.equal(sum(d)!.hasAttribute('role'), false);
    assert.equal(byClass(d, 'fm-imppane').length, 0);
    for (const n of d.descendants()) assert.equal(n.hasAttribute('aria-live'), false);
    assert.equal(lineTexts(fields(d)[1]!).length, 0, 'an empty slot has no line');
  });

  test('picks changed within 150 ms are one call; the old lines are dimmed (is-busy) and the block shows one state line until the answer', async () => {
    const r = await rig({ bonus: true });
    const d = await openNew(r);
    pickIn(selects(d)[0]!, crystal('Alpha'));
    await r.clock.advance(150);
    pickIn(selects(d)[1]!, crystal('Beta')); await r.clock.advance(100);
    pickIn(selects(d)[5]!, crystal('Omega'));
    assert.equal(fields(d)[0]!.classNames().includes('is-busy'), true, 'the old line is dimmed');
    assert.equal(sum(d)!.children.length, 2, 'the heading and one state line');
    assert.equal(byClass(sum(d)!, 'fm-impwait').length, 1);
    await r.clock.advance(150);
    assert.equal(r.bonus.calls.length, 2, 'the first, then one for the last two changes');
    assert.equal(fields(d)[0]!.classNames().includes('is-busy'), false);
    assert.equal(lineTexts(fields(d)[5]!).length > 0, true);
    assert.match(textOf(sum(d)!.children[1]!), /^Crystal set bonus ×1\.25 on 1 implant$/);
  });

  test('the singular line: one implant', async () => {
    const r = await rig({ bonus: true });
    const d = await openNew(r);
    pickIn(selects(d)[5]!, crystal('Omega')); await r.clock.advance(150);
    assert.equal(textOf(sum(d)!.children[1]!), 'Crystal set bonus ×1.25 on 1 implant');
  });

  test('a failed call: one error line in the Whole set block and no second lines', async () => {
    const r = await rig({ bonus: true });
    const d = await openNew(r);
    pickIn(selects(d)[0]!, crystal('Alpha')); await r.clock.advance(150);
    assert.ok(lineTexts(fields(d)[0]!).length > 0);
    r.bonus.ctl.fail = true;
    pickIn(selects(d)[1]!, crystal('Beta')); await r.clock.advance(150);
    assert.equal(textOf(byClass(sum(d)!, 'fm-err')[0]!), 'Implant bonuses could not be loaded.');
    assert.equal(fields(d).every((f) => lineTexts(f).length === 0), true);
    assert.equal(byClass(d, 'fm-impwait').length, 0);
  });

  test('an id the engine does not know: only the IS-13 error, no second text; the others keep theirs', async () => {
    const r = await rig({ bonus: true, rows: [row('x', 'Old', { '1': crystal('Alpha'), '3': 99999 })] });
    const d = await openMine(r);
    button(d, 'Edit Old').click();
    await settle(); await r.clock.advance(150);
    const b = top(r);
    assert.equal(fields(b)[2]!.classNames().includes('is-bad'), true);
    assert.equal(lineTexts(fields(b)[2]!).length, 0);
    assert.ok(lineTexts(fields(b)[0]!).length > 0);
  });

  test('after Start from: the lines follow the copied picks, one call', async () => {
    const r = await rig({ bonus: true });
    const d = await openNew(r);
    button(d, 'Start from…').click(); await settle();
    entry(menu(r), 'Mid-grade Crystal').click(); await settle();
    await r.clock.advance(150);
    assert.equal(r.bonus.calls.length, 1);
    assert.equal(fields(d).slice(0, 6).every((f) => lineTexts(f).length > 0), true);
    assert.match(textOf(sum(d)!.children[1]!), /^Crystal set bonus ×/);
  });

  test('closing (Cancel, the close button, Save) clears the timer: nothing runs after', async () => {
    const r = await rig({ bonus: true });
    const d = await openNew(r);
    pickIn(selects(d)[0]!, crystal('Alpha'));
    assert.equal(r.clock.pending(), 1);
    button(d, 'Cancel').click();
    assert.equal(r.clock.pending(), 0);
    await r.clock.advance(500);
    assert.equal(r.bonus.calls.length, 0);
    const e = await openNew(r);
    pickIn(selects(e)[0]!, crystal('Alpha'));
    e.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === 'Close')!.click();
    assert.equal(r.clock.pending(), 0);
  });

  test('without the bonus service the builder is as before', async () => {
    const r = await rig();
    const d = await openNew(r);
    pickIn(selects(d)[0]!, crystal('Alpha'));
    assert.equal(byClass(d, 'fm-impb').length, 0);
    assert.equal(byClass(d, 'fm-impsum').length, 0);
  });
});

describe('Opus review of the port (L2 My sets and builder, L3)', () => {
  const SPEED = (): ImplantSet => row('s-1', 'Speed', { '1': crystal('Alpha'), '2': crystal('Beta'), '6': crystal('Omega') });
  const items = (d: FakeNode): FakeNode[] => d.querySelectorAll('.fm-srr');
  const speed = (d: FakeNode): FakeNode => items(d).find((li) => textOf(li.children[0]!).startsWith('Speed'))!;
  const toggle = (li: FakeNode): FakeNode => li.querySelector('.fm-acts')!.querySelectorAll('button')[0]!;
  const paneIn = (li: FakeNode): FakeNode | undefined => li.children.find((c) => c.classNames().includes('fm-imppane'));
  const fields = (d: FakeNode): FakeNode[] => d.querySelectorAll('.fm-impslot');
  const lineTexts = (field: FakeNode): string[] => field.children.filter((c) => c.classNames().includes('fm-impb')).map(textOf);

  test('L2 My sets: the answer of a pane that was closed and opened again never fills the old pane (the row\'s sequence)', async () => {
    const r = await rig({ bonus: true, rows: [SPEED()] });
    const hold = holdBy(r.bonus);
    const d = await openMine(r);
    const li = speed(d);
    toggle(li).click();
    const old = paneIn(li)!;                                                           // the first open: its read is held
    toggle(li).click();                                                                // closed: its sequence is over
    assert.equal(paneIn(li), undefined);
    toggle(li).click();                                                                // opened again: a new pane, the same read (the service shares it)
    const fresh = paneIn(li)!;
    assert.notEqual(fresh, old);
    assert.ok(hold.held() >= 1);
    hold.release(0); await r.clock.flush();
    assert.equal(byClass(fresh, 'fm-impsum').length, 1, 'the new pane has its answer');
    assert.equal(byClass(old, 'fm-impsum').length, 0, 'the old pane was not filled');
    assert.equal(old.querySelectorAll('.fm-implist').length, 0);
  });
  test('L2 My sets, failure: a failure for the closed pane is not drawn into it either', async () => {
    const r = await rig({ bonus: true, rows: [SPEED()] });
    const hold = holdBy(r.bonus);
    r.bonus.ctl.fail = true;
    const d = await openMine(r);
    const li = speed(d);
    toggle(li).click();
    const old = paneIn(li)!;
    toggle(li).click(); toggle(li).click();
    hold.release(0); await r.clock.flush();
    assert.equal(byClass(paneIn(li)!, 'fm-err').length, 1);
    assert.equal(byClass(old, 'fm-err').length, 0);
  });

  test('L2 builder, success and failure: the answer for picks left behind never replaces the lines of the current picks', async () => {
    for (const fail of [false, true]) {
      const r = await rig({ bonus: true });
      const hold = holdBy(r.bonus);
      const d = await openNew(r);
      pickIn(selects(d)[0]!, crystal('Alpha'));
      await r.clock.advance(150);                                                       // call 0: [Alpha], held
      const first = r.bonus.calls[0]!.join();
      if (fail) r.bonus.ctl.failWhen = (ids) => ids.join() === first;
      pickIn(selects(d)[1]!, crystal('Beta'));
      await r.clock.advance(150);                                                       // call 1: [Alpha, Beta], held
      assert.equal(r.bonus.calls.length, 2);
      hold.release(1); await r.clock.flush();
      const shown = d.textContent;
      assert.ok(lineTexts(fields(d)[1]!).length > 0, `fail=${fail}: the current picks have their lines`);
      hold.release(0); await r.clock.flush();
      assert.equal(d.textContent, shown, `fail=${fail}`);
      assert.equal(byClass(d, 'fm-err').length, 0, `fail=${fail}`);
    }
  });

  test('L3: destroy() stops the builder\'s 150 ms timer; no engine call happens after it', async () => {
    const r = await rig({ bonus: true });
    const d = await openNew(r);
    pickIn(selects(d)[0]!, crystal('Alpha'));
    assert.equal(r.clock.pending() > 0, true, 'the 150 ms timer is set');
    r.ctl.destroy();
    assert.equal(dialogs(r).length, 0);
    assert.equal(r.clock.pending(), 0);
    await r.clock.advance(1000);
    assert.equal(r.bonus.calls.length, 0);
  });
  test('L3: destroy() while an answer is on its way draws nothing afterwards', async () => {
    const r = await rig({ bonus: true });
    const hold = holdBy(r.bonus);
    const d = await openNew(r);
    pickIn(selects(d)[0]!, crystal('Alpha'));
    await r.clock.advance(150);
    r.ctl.destroy();
    const text = d.textContent;
    hold.release(0); await r.clock.flush();
    assert.equal(d.textContent, text);
  });
});
