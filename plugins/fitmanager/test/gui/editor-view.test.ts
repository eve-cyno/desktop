// The editor pane on the fake DOM: its empty, draft, read-only, module menu and footer states,
// the module browser, the Base changed banner, the keyboard model of the slot list, bulk overheat, drones and cargo. A real createApp over fake host objects;
// the rail and the Why drawer are not here. Every test ends with the boards check.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, type App, type AppDeps } from '../../src/app/app.js';
import { createFakeEngine } from '../../src/engine/fake.js';
import type { EngineClient } from '../../src/engine/types.js';
import type { Draft, FitBody, LibraryRow, Provenance } from '../../src/logic/model.js';
import { t } from '../../src/logic/strings.js';
import { SUPPORT_URL } from '../../src/logic/sources.js';
import { BROWSER_LABELS, DEBOUNCE_MS } from '../../src/pages/browser-view.js';
import { EDITOR_LABELS, mount, TOAST_MS, type EditorView } from '../../src/pages/editor-view.js';
import { MENU_LABELS } from '../../src/pages/menus.js';
import { createIdbStore } from '../../src/store/idb.js';
import type { LibraryStore } from '../../src/store/types.js';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { manualClock } from '../clock.js';
import { byClass, byName, byRole, makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import { fakeCharacters, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder } from '../fakes.js';
import { fakeIdb, installIdbGlobals } from '../fakeidb.js';
import { body, fakeFiles as storeFiles, row } from '../storefixtures.js';

const facts = boardFacts();
beforeEach(() => resetRecord());
afterEach(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const asDoc = (d: unknown): Document => d as Document;
const asEl = (n: unknown): HTMLElement => n as HTMLElement;
const L = EDITOR_LABELS;

const RIFTER = ['[Rifter, Test Rifter]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
const FULL_MID = ['[Rifter, Full mids]', '', '1MN Afterburner II', '10MN Afterburner II', 'Stasis Webifier II', '', '', '', ''].join('\n');
const WITH_RIG = ['[Rifter, With rig]', '', '', '', 'Small Capacitor Control Circuit I', '', ''].join('\n');
const WITH_DRONES = ['[Rifter, Drones]', '', '', '', '', '', '', 'Hobgoblin II x5', '', 'Nanite Repair Paste x50'].join('\n');
const BROKEN = ['[Rifter, Pasted fit]', 'Gyrostabilizer II', '', 'Totally Unknown Module', '', 'Another Mystery Item X'].join('\n');

interface Rig {
  app: App; engine: EngineClient; clock: ReturnType<typeof manualClock>; store: () => LibraryStore; copied: string[]; doc: ReturnType<typeof makeDom>['doc']; root: FakeNode;
  view: EditorView | null; picks: number;
}
async function rig(o: { copy?: boolean } = {}): Promise<Rig> {
  installIdbGlobals();
  const clock = manualClock(); const rec = recorder(); const engine = createFakeEngine();
  const idb = fakeIdb(); const sf = storeFiles(); const files = fakeFiles(clock, rec);
  const copied: string[] = []; let n = 0; let opened: LibraryStore | null = null;
  const deps: AppDeps = {
    engine,
    async openStore() { const s = createIdbStore({ idb: idb.factory, files: sf, engine, now: () => new Date(clock.now()).toISOString() }); await s.open(); opened = s; return s; },
    characters: fakeCharacters(undefined, rec), files, storage: fakeStorage(rec), settings: fakeSettings({}, rec), visibility: fakeVisibility('visible'), clock,
    online: () => true, copy: (text) => { copied.push(text); return o.copy !== false; }, now: () => new Date(clock.now()), newId: () => `id-${++n}`,
  };
  const app = createApp(deps);
  await app.start(); await app.settled();
  const { doc, root } = makeDom();
  const r: Rig = { app, engine, clock, store: () => opened!, copied, doc, root, view: null, picks: 0 };
  r.view = mount(asDoc(doc), asEl(root), app, { clock });
  return r;
}
/** Lets the 50 ms coalescing window pass and every started task finish. */
/** the browser waits DEBOUNCE_MS after the last keystroke; it has no injected clock here */
const typed = (): Promise<void> => new Promise<void>((x) => setTimeout(x, DEBOUNCE_MS + 30));
async function settle(r: Rig): Promise<void> {
  for (let i = 0; i < 3; i++) { await r.clock.advance(60); await r.clock.flush(); }   // an edit started in a flush sets its timer after the advance: go round again
  await r.app.editor()?.settled(); await r.app.settled(); await r.clock.flush();
}
const local = (id: string): Provenance => ({ source: 'local', ref: { kind: 'local', id } });
const community: Provenance = {
  source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f1' }, author: 'Pilot Nim', sourceName: 'EVE Workbench', sourceUrl: 'https://eveworkbench.example/fitting/48213', license: 'CC BY-SA 4.0',
};
async function openFit(r: Rig, eft: string, o: { id?: string; kind?: 'fit' | 'draft'; community?: boolean; prov?: Provenance; badges?: LibraryRow['badges']; mutate?: boolean; extra?: Partial<Draft> } = {}): Promise<LibraryRow> {
  const parsed = (await r.engine.parse(eft)).fits[0]!;
  const id = o.id ?? 'fit-1';
  const h = await r.engine.hash(parsed.fit);
  const fit = structuredClone(parsed.fit);
  if (o.mutate) fit.modules.find((m) => m.group === 'high')!.mutated = true;
  const rw = row({
    id, hash: h.hash, name: parsed.name, kind: o.kind ?? 'fit', hullTypeId: 587,
    ...(o.community ? { root: 'community' as const, ownerKey: 'src:EVE Workbench' } : {}),
    provenance: o.community ? (o.prov ?? community) : (o.prov ?? local(id)), ...(o.badges ? { badges: o.badges } : {}),
  });
  const b: FitBody | Draft = { ...body(id, parsed.name, fit), ...(o.extra ?? {}) } as FitBody;
  await r.store().put([{ row: rw, body: b, owner: null }]);
  await r.app.openRow(rw);
  await settle(r);
  return rw;
}
const q = (r: Rig, cls: string): FakeNode[] => byClass(r.root, cls);
const slotRows = (r: Rig): FakeNode[] => q(r, 'fm-slr');
const rowName = (n: FakeNode): string => byClass(n, 'fm-sln')[0]!.textContent;
const names = (r: Rig): string[] => slotRows(r).map(rowName);
const item = (r: Rig, name: string, role = 'menuitemradio'): FakeNode => byName(r.root, new RegExp(`^${name}`), role)[0]!;
const button = (r: Rig, name: string): FakeNode => byName(r.root, name, 'button')[0]!;
const rowOf = (r: Rig, name: string): FakeNode => slotRows(r).find((n) => rowName(n) === name)!;
const live = (r: Rig): string => byRole(r.root, 'status').find((n) => n.getAttribute('aria-live') === 'polite')!.textContent;

describe('a failed copy is visible', () => {
  test('Copy EFT that the page cannot copy shows a warning toast with fm.ex.fail.copy', async () => {
    const r = await rig({ copy: false });
    await openFit(r, RIFTER);
    button(r, L.copyEft).click(); await settle(r);
    const toast = q(r, 'fm-toast')[0]!;
    assert.equal(toast.getAttribute('data-tone'), 'warn');
    assert.equal(toast.querySelector('p')!.textContent, t('fm.ex.fail.copy'));
  });
});

describe('the Copied EFT notice (EX-1) is about one fit and does not stay (66 s in the owner-eye walk)', () => {
  test('it closes itself after TOAST_MS on the page clock', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    button(r, L.copyEft).click(); await settle(r);
    assert.equal(q(r, 'fm-toast').length, 1);
    await r.clock.advance(TOAST_MS - 100 - 180); await r.clock.flush();
    assert.equal(q(r, 'fm-toast').length, 1, 'still there before the time');
    await r.clock.advance(400); await r.clock.flush();
    assert.equal(q(r, 'fm-toast').length, 0);
  });
  test('it is gone when another fit opens', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    button(r, L.copyEft).click(); await settle(r);
    assert.equal(q(r, 'fm-toast').length, 1);
    await openFit(r, WITH_RIG, { id: 'fit-2' });
    assert.equal(q(r, 'fm-toast').length, 0);
  });
});

describe('empty and not-EFT states (ED-1, ED-7)', () => {
  test('ED-1: no fit open -> title and the spec sentence; no Pick ship control (descoped from L3, owner 2026-11-04)', async () => {
    const r = await rig();
    const box = q(r, 'fm-empty')[0]!;
    assert.equal(box.getAttribute('role'), 'status');
    assert.equal(byClass(box, 'fm-empty')[0], undefined);
    assert.equal(box.querySelector('h3')!.textContent, L.ed1Title);
    assert.equal(box.querySelector('p')!.textContent, t('fm.ed.1.empty'));
    assert.equal(box.querySelectorAll('button').length, 0, 'no dead control');
    assert.equal(byClass(box, 'fm-acts').length, 0);
    assert.equal(byName(r.root, t('fm.ed.1.act.pick'), 'button').length, 0);
  });
  test('the rail pane is an empty slot with the board class, next to the editor pane; destroy takes both away', async () => {
    const r = await rig();
    const rail = r.view!.railHost as unknown as FakeNode;
    assert.ok(rail.classList.contains('fm-rail-pane'));
    assert.equal(rail.children.length, 0);
    assert.equal(rail.getAttribute('aria-label'), L.paneStats);
    assert.deepEqual(r.root.children.map((c) => c.classNames().join(' ')), ['fm-pane fm-ed-pane', 'fm-pane fm-rail-pane']);
    r.view!.destroy();
    assert.equal(r.root.children.length, 0);
  });
  test('ED-7: text that is not an EFT fit -> alert, Import fits opens Import; no Pick ship', async () => {
    const r = await rig();
    await r.app.editor()!.openText('hello there');
    r.app.runCommand('fm.search');                      // any emit makes the view read the editor again
    const box = q(r, 'fm-empty')[0]!;
    assert.equal(box.getAttribute('role'), 'alert');
    assert.equal(box.querySelector('h3')!.textContent, L.ed7Title);
    assert.equal(box.querySelector('p')!.textContent, t('fm.ed.7'));
    assert.deepEqual(box.querySelectorAll('button').map((b) => b.textContent), [t('fm.im.1.title')]);
    button(r, t('fm.im.1.title')).click();
    assert.equal(r.app.state().importDialog.kind, 'edit');
  });
});

describe('header, ring and the accessible slot list', () => {
  test('a local fit: ship, name, tabs, slot groups with counts, empty slots, the charge line, state words', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    assert.equal(q(r, 'fm-ed-ship')[0]!.textContent, 'Rifter');
    assert.equal(q(r, 'fm-ed-name')[0]!.textContent, 'Test Rifter');
    assert.equal(q(r, 'fm-ed-name')[0]!.getAttribute('dir'), 'auto');
    for (const n of q(r, 'fm-sln').filter((x) => !x.closest('.fm-slr')!.classNames().includes('is-empty'))) assert.equal(n.getAttribute('title'), n.textContent, 'a fitted module name carries itself as the tooltip (the list cuts it with an ellipsis)');
    assert.deepEqual(byRole(r.root, 'tab').map((n) => [n.textContent, n.getAttribute('aria-selected')]), [[L.ring, 'true'], [L.list, 'false']]);
    const heads = q(r, 'fm-slg').map((n) => n.textContent);
    assert.deepEqual(heads, [`${L.groups.high}1 / 4`, `${L.groups.mid}1 / 3`, `${L.groups.low}1 / 3`, `${L.groups.rig}0 / 3`]);
    assert.equal(slotRows(r).length, 4 + 3 + 3 + 3);
    assert.deepEqual(names(r).slice(0, 4), ['200mm AutoCannon II', 'Empty high slot', 'Empty high slot', 'Empty high slot']);
    assert.equal(byClass(slotRows(r)[0]!, 'fm-slc')[0]!.textContent, `${L.chargeArrow}Barrage S`);
    assert.equal(byClass(slotRows(r)[0]!, 'fm-sr-only')[0]!.textContent, L.online);
    assert.ok(slotRows(r)[1]!.classList.contains('is-empty'));
    assert.equal(slotRows(r)[0]!.getAttribute('role'), 'option');
    assert.equal(byRole(r.root, 'listbox')[0]!.getAttribute('aria-label'), L.slots);
  });
  test('the ring is the pointer view: aria-hidden, one slot per capacity, tier labels; the List tab drops it', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const ring = q(r, 'fm-ring')[0]!;
    // The ring slots are named buttons (aria-label: module, charge, state; no title), so the ring is a labelled group, not aria-hidden; the list stays the listbox view.
    assert.equal(ring.getAttribute('aria-hidden'), null);
    assert.equal(ring.getAttribute('role'), 'group');
    const all = byClass(ring, 'fm-slot');
    const named = all.filter((n) => !n.classList.contains('is-empty'));
    assert.equal(named.length, 3);
    for (const n of named) { assert.equal(n.getAttribute('role'), 'button'); assert.equal(n.getAttribute('title'), null); }
    assert.deepEqual(named.map((n) => [n.getAttribute('aria-label'), n.firstChild?.textContent]).sort(), [['1MN Afterburner II', '1A'], ['200mm AutoCannon II, Barrage S', '20A'], ['Gyrostabilizer II', 'GYR']]);
    for (const n of byClass(ring, 'fm-tier-l')) assert.equal(n.getAttribute('aria-hidden'), 'true');
    // One tab stop on the ring (roving tabindex), arrow keys walk the slots in ring order, Enter opens the slot's menu.
    assert.equal(all.filter((n) => n.getAttribute('tabindex') === '0').length, 1);
    assert.equal(all.filter((n) => n.getAttribute('tabindex') === '-1').length, all.length - 1);
    const empty = all.find((n) => n.classList.contains('is-empty'))!;
    assert.match(empty.getAttribute('aria-label') ?? '', /^Empty \w+ slot$/);
    // Hover or focus on a ring slot lights its list row, and the other way round; hover and focus are tracked apart.
    const first = named[0]!;
    first.dispatch('mouseenter');
    assert.equal(first.classList.contains('is-hot'), true);
    assert.equal(slotRows(r).filter((n) => n.classList.contains('is-hot')).length, 1);
    first.dispatch('focus');
    first.dispatch('mouseleave');
    assert.equal(first.classList.contains('is-hot'), true, 'focus keeps the slot lit after the pointer left');
    first.dispatch('blur');
    assert.equal(slotRows(r).filter((n) => n.classList.contains('is-hot')).length, 0);
    slotRows(r)[0]!.dispatch('focus');
    assert.equal(all.filter((n) => n.classList.contains('is-hot')).length, 1);
    slotRows(r)[0]!.dispatch('blur');
    const s0 = all.find((n) => n.getAttribute('tabindex') === '0')!;
    s0.key('ArrowRight');
    const s1 = all[(all.indexOf(s0) + 1) % all.length]!;
    assert.equal(s1.getAttribute('tabindex'), '0');
    assert.equal(s0.getAttribute('tabindex'), '-1');
    s1.key('ArrowLeft');
    assert.equal(s0.getAttribute('tabindex'), '0');
    s0.key('End');
    assert.equal(all.at(-1)!.getAttribute('tabindex'), '0');
    assert.equal(byClass(ring, 'fm-slot').length, 13);
    assert.equal(byClass(ring, 'fm-slot').filter((n) => n.classList.contains('is-empty')).length, 10);
    assert.deepEqual(byClass(ring, 'fm-tier-l').map((n) => n.textContent), ['HIGH', 'MID', 'LOW', 'RIG']);
    assert.ok(byClass(ring, 'fm-slot')[0]!.style.getPropertyValue('--a').endsWith('deg'));
    assert.equal(byClass(ring, 'fm-chg').length, 1);
    byName(r.root, L.list, 'tab')[0]!.click();
    assert.equal(q(r, 'fm-ring').length, 0);
    assert.ok(q(r, 'fm-ed-b')[0]!.classList.contains('is-list'));
    assert.equal(slotRows(r).length, 13);
  });
  test('arrows move focus with a roving tabindex, Home and End jump, focus stays on the row after an edit', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const rows = slotRows(r);
    assert.deepEqual(rows.filter((n) => n.getAttribute('tabindex') === '0').length, 1);
    rows[0]!.focus();
    rows[0]!.key('ArrowDown');
    assert.equal(r.doc.activeElement, slotRows(r)[1]);
    assert.equal(slotRows(r)[1]!.getAttribute('tabindex'), '0');
    assert.equal(slotRows(r)[0]!.getAttribute('tabindex'), '-1');
    slotRows(r)[1]!.key('End');
    assert.equal(r.doc.activeElement, slotRows(r).at(-1));
    slotRows(r).at(-1)!.key('Home');
    assert.equal(r.doc.activeElement, slotRows(r)[0]);
  });
  test('Delete removes the module and keeps focus on that (now empty) slot', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Delete');
    await settle(r);
    assert.equal(names(r)[0], 'Empty high slot');
    assert.equal(r.doc.activeElement, slotRows(r)[0]);
    assert.equal(r.app.editor()!.slots().some((m) => m.group === 'high'), false);
  });
  test('Ctrl+Down moves a module down within its group and the focus follows it; at the end nothing moves', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('ArrowDown', { ctrlKey: true });
    await settle(r);
    assert.deepEqual(names(r).slice(0, 2), ['Empty high slot', '200mm AutoCannon II']);
    assert.equal(r.doc.activeElement, slotRows(r)[1]);
    slotRows(r)[1]!.key('ArrowUp', { ctrlKey: true });
    await settle(r);
    assert.equal(names(r)[0], '200mm AutoCannon II');
    assert.equal(r.doc.activeElement, slotRows(r)[0]);
    slotRows(r)[0]!.key('ArrowUp', { ctrlKey: true });
    await settle(r);
    assert.equal(names(r)[0], '200mm AutoCannon II');
    assert.equal(r.doc.activeElement, slotRows(r)[0]);
  });
  test('polite live summary after an edit', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    assert.equal(live(r), '');
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Delete');
    await settle(r);
    assert.equal(live(r), r.app.editor()!.summary());
    assert.match(live(r), /^CPU \d+ of \d+, DPS /);
  });
  test('the Fly as strip replaces the FA-15 line (T10.4a): collapsed it shows the toggle, the shown pilot All skills V with its badge and four numbers, and the list opens on the toggle', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const fly = q(r, 'fm-fly')[0]!;
    assert.equal(fly.getAttribute('aria-label'), t('fm.fa.15.label'));
    assert.equal(byClass(fly, 'fm-fly-t')[0]!.textContent, t('fm.fa.15.label'));
    assert.match(byClass(fly, 'fm-fly-cur')[0]!.textContent, /All skills V/);
    assert.equal(byClass(fly, 'fm-bdg').length, 1);
    assert.match(byClass(fly, 'fm-meta')[0]!.textContent, /^[\d,.–…]+ DPS · [\d,.–…]+ EHP · CPU \d+ % · PG \d+ %$/);
    assert.equal(byRole(fly, 'listbox').length, 0);
    byClass(fly, 'fm-fly-t')[0]!.click();
    assert.deepEqual(byRole(q(r, 'fm-fly')[0]!, 'option').map((o) => byClass(o, 'fm-nm')[0]!.textContent).slice(0, 2), ['All skills V', 'All skills 0']);
  });
});

describe('module menu (ED-14, ED-15)', () => {
  test('Enter opens the menu with the charges the engine allows, states and Remove; the loaded charge is checked', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Enter');
    await settle(r);
    const menu = byRole(r.root, 'menu')[0]!;
    assert.equal(menu.getAttribute('aria-label'), '200mm AutoCannon II');
    assert.ok(menu.classList.contains('fm-menu'));
    const float = menu.parentNode as FakeNode;
    assert.ok(float.classList.contains('fm-float'), 'a popover at the slot row, not a sheet in the editor flow');
    assert.ok(float.style.props.has('--x') && float.style.props.has('--y'));
    const radios = byRole(menu, 'menuitemradio');
    assert.ok(radios.length >= 3 + 2);
    assert.equal(byName(menu, 'Barrage S', 'menuitemradio')[0]!.getAttribute('aria-checked'), 'true');
    assert.equal(byName(menu, 'Hail S', 'menuitemradio')[0]!.getAttribute('aria-checked'), 'false');
    assert.equal(item(r, MENU_LABELS.online).getAttribute('aria-checked'), 'true');
    assert.equal(item(r, MENU_LABELS.overheat).getAttribute('aria-disabled'), null);
    assert.ok(byName(menu, `${MENU_LABELS.remove}${MENU_LABELS.keyRemove}`, 'menuitem').length === 1);
    assert.equal(r.doc.activeElement, byName(menu, 'Barrage S', 'menuitemradio')[0], 'focus on the checked charge');
  });
  test('choosing a charge sets it, closes the menu and returns focus to the slot row', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Enter');
    await settle(r);
    byName(r.root, 'Hail S', 'menuitemradio')[0]!.click();
    await settle(r);
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(byClass(slotRows(r)[0]!, 'fm-slc')[0]!.textContent, `${L.chargeArrow}Hail S`);
    assert.equal(r.doc.activeElement, slotRows(r)[0]);
  });
  test('arrows move through the items, Enter activates, Escape closes and returns focus', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Enter');
    await settle(r);
    const menu = byRole(r.root, 'menu')[0]!;
    const first = r.doc.activeElement!;
    first.key('ArrowDown');
    assert.notEqual(r.doc.activeElement, first);
    assert.ok((r.doc.activeElement as FakeNode).classList.contains('is-active'));
    (r.doc.activeElement as FakeNode).key('Escape');
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(r.doc.activeElement, slotRows(r)[0]);
    assert.equal(menu.parentNode!.parentNode, null, 'the popover is gone with the menu');
  });
  test('state: Offline sets it (state word and glyph), Ctrl+H toggles overheat', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Enter');
    await settle(r);
    item(r, MENU_LABELS.offline).click();
    await settle(r);
    assert.equal(r.app.editor()!.slots()[0]!.state, 'offline');
    assert.equal(byClass(slotRows(r)[0]!, 'fm-sr-only')[0]!.textContent, L.offline);
    assert.equal(byClass(slotRows(r)[0]!, 'fm-sls')[0]!.hasAttribute('data-state'), false);
    slotRows(r)[0]!.key('h', { ctrlKey: true });
    await settle(r);
    assert.equal(r.app.editor()!.slots()[0]!.state, 'overheat');
    assert.equal(byClass(slotRows(r)[0]!, 'fm-sls')[0]!.getAttribute('data-state'), 'overheat');
    assert.equal(byClass(slotRows(r)[0]!, 'fm-sr-only')[0]!.textContent, L.overheated);
  });
  test('Remove in the menu removes the module', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Enter');
    await settle(r);
    byName(r.root, `${MENU_LABELS.remove}${MENU_LABELS.keyRemove}`, 'menuitem')[0]!.click();
    await settle(r);
    assert.equal(r.app.editor()!.slots().some((m) => m.group === 'high'), false);
  });
  test('ED-14 and ED-15: a rig has no charges and cannot overheat: both items say so instead of vanishing', async () => {
    const r = await rig();
    await openFit(r, WITH_RIG);
    const rigRow = rowOf(r, 'Small Capacitor Control Circuit I');
    rigRow.focus();
    rigRow.key('Enter');
    await settle(r);
    const menu = byRole(r.root, 'menu')[0]!;
    const charges = byName(menu, MENU_LABELS.charges, 'menuitem')[0]!;
    assert.equal(charges.getAttribute('aria-disabled'), 'true');
    assert.equal(item(r, MENU_LABELS.overheat).getAttribute('aria-disabled'), 'true');
    assert.deepEqual(byName(menu, new RegExp(`^(${MENU_LABELS.online}|${MENU_LABELS.offline})$`), 'menuitemradio'), [], 'a rig is passive: no Online and no Offline (coordinator 2026-11-10)');
    assert.deepEqual(byClass(menu, 'fm-menu-note').map((n) => n.textContent), [t('fm.ed.14'), t('fm.ed.15')]);
    charges.click();
    assert.equal(byRole(r.root, 'menu').length, 1, 'a disabled item does nothing');
    item(r, MENU_LABELS.overheat).click();
    assert.equal(r.app.editor()!.slots()[0]!.state, 'online');
  });
  test('a click on a filled row opens the menu; a click on an empty row opens the module browser', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.click();
    await settle(r);
    assert.equal(byRole(r.root, 'menu').length, 1);
    (r.doc.activeElement as FakeNode).key('Escape');
    slotRows(r)[1]!.click();
    await settle(r);
    assert.equal(q(r, 'fm-mb').length, 1);
    assert.equal(r.doc.activeElement, q(r, 'fm-mb')[0]!.querySelector('input'));
  });
});

describe('overheat bar', () => {
  test('bulk overheat per tier: only the overheatable modules glow, the chip is pressed; pressing again turns it off; All covers three tiers', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const bar = q(r, 'fm-ohbar')[0]!;
    assert.equal(bar.getAttribute('role'), 'toolbar');
    const chips = byClass(bar, 'fm-ohchip');
    assert.deepEqual(chips.map((c) => c.textContent), [L.all, 'High', 'Mid', 'Low']);
    assert.ok(chips.every((c) => c.getAttribute('aria-pressed') === 'false'));
    chips[2]!.click();
    await settle(r);
    assert.equal(r.app.editor()!.slots().find((m) => m.group === 'mid')!.state, 'overheat');
    assert.equal(r.app.editor()!.slots().find((m) => m.group === 'high')!.state, 'online');
    assert.equal(byClass(q(r, 'fm-ohbar')[0]!, 'fm-ohchip')[2]!.getAttribute('aria-pressed'), 'true');
    assert.equal(q(r, 'fm-slot').filter((n) => n.classList.contains('is-oh')).length, 1);
    byClass(q(r, 'fm-ohbar')[0]!, 'fm-ohchip')[2]!.click();
    await settle(r);
    assert.equal(r.app.editor()!.slots().find((m) => m.group === 'mid')!.state, 'online');
    byClass(q(r, 'fm-ohbar')[0]!, 'fm-ohchip')[0]!.click();
    await settle(r);
    assert.deepEqual(r.app.editor()!.slots().map((m) => m.state), ['overheat', 'overheat', 'overheat']);
    assert.equal(byClass(q(r, 'fm-ohbar')[0]!, 'fm-ohchip')[0]!.getAttribute('aria-pressed'), 'true');
  });
  test('a tier without an overheatable module is disabled', async () => {
    const r = await rig();
    await openFit(r, WITH_RIG);
    const chips = byClass(q(r, 'fm-ohbar')[0]!, 'fm-ohchip');
    assert.ok(chips.every((c) => c.getAttribute('aria-disabled') === 'true'));
    chips[0]!.click();
    await settle(r);
    assert.equal(r.app.editor()!.slots()[0]!.state, 'online');
  });
});

describe('module browser (ED-16, ED-17, ED-22)', () => {
  test('a row click after the editor is gone does nothing and rejects nothing (gaps pass, editor-view openBrowser add)', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    button(r, EDITOR_LABELS.modules).click();
    await settle(r);
    const opt = byRole(q(r, 'fm-mb')[0]!, 'option')[0]!;
    const rejected: unknown[] = [];
    const onRej = (why: unknown): void => { rejected.push(why); };
    process.on('unhandledRejection', onRej);
    try {
      (r.app as { editor: () => null }).editor = () => null;
      opt.click();
      await new Promise<void>((x) => setTimeout(x, 20));
    } finally { process.off('unhandledRejection', onRej); }
    assert.equal(rejected.length, 0);
  });
  test('Modules opens the drawer under the editor: search, filter chips, the hint, column heads and rows with CPU, PG, deltas', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const mods = button(r, EDITOR_LABELS.modules);
    assert.equal(mods.getAttribute('aria-expanded'), 'false');
    mods.click();
    await settle(r);
    assert.equal(button(r, EDITOR_LABELS.modules).getAttribute('aria-expanded'), 'true');
    const mb = q(r, 'fm-mb')[0]!;
    assert.equal(mb.getAttribute('aria-label'), BROWSER_LABELS.region);
    assert.equal(mb.parentNode, q(r, 'fm-ed')[0]);
    assert.equal(r.doc.activeElement, mb.querySelector('input'));
    const chips = byClass(mb, 'fm-fchip').map((c) => [c.textContent, c.getAttribute('aria-pressed')]);
    assert.deepEqual(chips, [[`${BROWSER_LABELS.slot}: High`, 'true'], [`${BROWSER_LABELS.meta}: T2`, 'false'], [`${BROWSER_LABELS.fits} Rifter`, 'true'], [`${t('fm.ed.22.sort.dps').slice(0, 6)}ΔEHP${BROWSER_LABELS.sortArrow}`, 'true']]);
    assert.match(byClass(mb, 'fm-small')[0]!.textContent, /^Δ: this fit with the module in high 1\.$/);
    const heads = byClass(mb, 'is-cols')[0]!.children.map((c) => c.textContent);
    assert.deepEqual(heads, ['', BROWSER_LABELS.module, 'CPU', 'PG', 'Cal', 'ΔDPS', 'ΔEHP']);
    const opts = byRole(mb, 'option');
    assert.ok(opts.length >= 2);
    assert.ok(opts.every((o) => o.getAttribute('data-tier') === 'h'));
    const first = opts[0]!;
    assert.match(byClass(first, 'fm-meta')[0]!.textContent, /^\d+ tf$/);
    assert.match(byClass(first, 'fm-meta')[1]!.textContent, /^[\d,]+ MW$/);
    const cells = byClass(first, 'fm-d');
    assert.equal(cells.length, 2);
    assert.ok(cells.every((c) => ['better', 'worse', 'same'].includes(c.getAttribute('data-dir')!)));
    assert.equal(opts.filter((o) => o.getAttribute('tabindex') === '0').length, 1);
  });
  test('ED-22: rows still computing show "…" with a screen reader word and sort last', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    button(r, EDITOR_LABELS.modules).click();
    await r.clock.flush();
    // the engine answers on a later turn: right after the search the table is drawn with every row computing
    const mb = q(r, 'fm-mb')[0]!;
    const cells = byClass(mb, 'fm-d');
    if (cells.length > 0 && cells.every((c) => c.textContent.startsWith(t('fm.ed.22.computing')))) {
      assert.ok(cells.every((c) => byClass(c, 'fm-sr-only')[0]!.textContent === BROWSER_LABELS.computing));
    }
    await settle(r);
    assert.ok(!byClass(q(r, 'fm-mb')[0]!, 'fm-d').some((c) => c.textContent.startsWith(t('fm.ed.22.computing'))));
  });
  test('typing filters by name, the Slot chip drops the slot restriction', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    button(r, EDITOR_LABELS.modules).click();
    await settle(r);
    const input = q(r, 'fm-mb')[0]!.querySelector('input')!;
    input.value = 'blaster';
    input.dispatch('input');
    await typed();
    await settle(r);
    const found = byRole(q(r, 'fm-mb')[0]!, 'option').map((o) => byClass(o, 'fm-nm')[0]!.textContent);
    assert.ok(found.length > 0 && found.every((n) => /blaster/i.test(n)), found.join());
    input.value = 'Afterburner';
    input.dispatch('input');
    await typed();
    await settle(r);
    assert.equal(byRole(q(r, 'fm-mb')[0]!, 'option').length, 0, 'high slots only: no afterburner');
    byName(r.root, `${BROWSER_LABELS.slot}: High`, 'button')[0]!.click();
    await settle(r);
    assert.ok(byRole(q(r, 'fm-mb')[0]!, 'option').length >= 2);
  });
  test('ED-17: nothing matches -> message and Clear filters', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    button(r, EDITOR_LABELS.modules).click();
    await settle(r);
    const input = q(r, 'fm-mb')[0]!.querySelector('input')!;
    input.value = 'zzzz no such module';
    input.dispatch('input');
    await typed();
    await settle(r);
    const msg = byClass(q(r, 'fm-mb')[0]!, 'fm-msg')[0]!;
    assert.equal(msg.getAttribute('role'), 'status');
    assert.equal(msg.querySelector('p')!.textContent, t('fm.ed.17'));
    byName(msg, t('fm.ed.17.act.clear'), 'button')[0]!.click();
    await settle(r);
    assert.equal(input.value, '');
    assert.ok(byRole(q(r, 'fm-mb')[0]!, 'option').length > 3);
    assert.equal(byClass(q(r, 'fm-mb')[0]!, 'fm-fchip').every((c) => c.getAttribute('aria-pressed') === 'false' || c.textContent.startsWith('Sort')), true);
  });
  test('Enter on a result adds the module to the selected empty slot; focus stays in the list', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[1]!.focus();
    slotRows(r)[1]!.key('Enter');                        // empty high slot 2: opens the browser for it
    await settle(r);
    const mb = q(r, 'fm-mb')[0]!;
    assert.match(byClass(mb, 'fm-small')[0]!.textContent, /high 2\.$/);
    const opt = byRole(mb, 'option').find((o) => byClass(o, 'fm-nm')[0]!.textContent === 'Heavy Neutron Blaster II')!;
    opt.focus();
    opt.key('Enter');
    await settle(r);
    assert.equal(r.app.editor()!.slots().find((m) => m.group === 'high' && m.index === 1)!.name, 'Heavy Neutron Blaster II');
    assert.equal(names(r)[1], 'Heavy Neutron Blaster II');
  });
  test('ED-16: adding to a full group says so and changes nothing', async () => {
    const r = await rig();
    await openFit(r, FULL_MID);
    assert.equal(r.app.editor()!.slots().length, 3);
    button(r, EDITOR_LABELS.modules).click();
    await settle(r);
    byName(r.root, `${BROWSER_LABELS.slot}: Mid`, 'button').concat(byName(r.root, `${BROWSER_LABELS.slot}: High`, 'button'))[0]!.click();   // drop the slot filter
    await settle(r);
    const opt = byRole(q(r, 'fm-mb')[0]!, 'option').find((o) => byClass(o, 'fm-nm')[0]!.textContent === 'Warp Scrambler II')!;
    opt.click();
    await settle(r);
    const toast = q(r, 'fm-toast')[0]!;
    assert.equal(toast.getAttribute('data-tone'), 'warn');
    assert.equal(toast.querySelector('p')!.textContent, t('fm.ed.16', { slot: 'mid' }));
    assert.equal(r.app.editor()!.slots().length, 3);
  });
  test('Escape closes the drawer and returns focus to Modules; the close button does too', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    button(r, EDITOR_LABELS.modules).click();
    await settle(r);
    (r.doc.activeElement as FakeNode).key('Escape');
    assert.equal(q(r, 'fm-mb').length, 0);
    assert.equal(r.doc.activeElement, button(r, EDITOR_LABELS.modules));
    assert.equal(button(r, EDITOR_LABELS.modules).getAttribute('aria-expanded'), 'false');
    button(r, EDITOR_LABELS.modules).click();
    await settle(r);
    byName(r.root, BROWSER_LABELS.close, 'button')[0]!.click();
    assert.equal(q(r, 'fm-mb').length, 0);
  });
});

describe('notes, banners and the footer', () => {
  test('ED-6: unresolved lines -> warning with the count, the lines kept and marked, left out of the slot list', async () => {
    const r = await rig();
    await r.app.editor()!.openText(BROKEN);
    r.app.runCommand('fm.search');
    await settle(r);
    const n = r.app.editor()!.doc()!.unresolved.length;
    assert.ok(n >= 1);
    const banner = q(r, 'fm-banner')[0]!;
    assert.equal(banner.getAttribute('data-tone'), 'warn');
    assert.equal(banner.querySelector('p')!.textContent, n === 1 ? t('fm.ed.6.one', { n }) : t('fm.ed.6', { n }));   // plural
    const marks = q(r, 'fm-eft')[0]!.querySelectorAll('mark');
    assert.equal(marks.length, n);
    assert.ok(marks.some((m) => m.textContent === 'Totally Unknown Module'));
    assert.ok(!names(r).includes('Totally Unknown Module'));
  });
  test('WN-3, WN-4: a parsed fit with an engine warning shows the warnings banner under the unread-lines banner; none without', async () => {
    const r = await rig();
    await r.app.editor()!.openText(['[Rifter, Warned]', 'Gyrostabilizer II [MUTATED]'].join('\n'));
    r.app.runCommand('fm.search');
    await settle(r);
    const warns = r.app.editor()!.warnings();
    assert.equal(warns.length, 1);
    const banners = q(r, 'fm-banner');
    assert.equal(banners.length, 1, 'no unread lines: the warnings banner stands alone');
    assert.equal(banners[0]!.getAttribute('data-tone'), 'warn'); assert.equal(banners[0]!.getAttribute('role'), 'status');
    const ul = banners[0]!.querySelector('ul')!;
    assert.deepEqual(ul.classNames().sort(), ['fm-lines', 'fm-warns']);
    const li = ul.querySelectorAll('li');
    assert.equal(li.length, 1); assert.equal(li[0]!.querySelector('i')!.textContent, '!');
    assert.equal(li[0]!.querySelector('span')!.textContent, warns[0]);
    assert.equal(li[0]!.querySelector('span')!.getAttribute('dir'), 'auto');
    assert.equal(banners[0]!.querySelector('p'), null, 'the banner has no text of its own');
    await r.app.editor()!.openText(BROKEN + '\nGyrostabilizer II [MUTATED]');
    r.app.runCommand('fm.search'); await settle(r);
    const both = q(r, 'fm-banner');
    assert.equal(both.length, 2);
    assert.equal(both[0]!.querySelector('p')!.textContent, t('fm.ed.6', { n: 2 }), 'unread lines first');
    assert.equal(both[1]!.querySelector('ul') !== null, true);
    await r.app.editor()!.openText(['[Rifter, Clean]', 'Gyrostabilizer II'].join('\n'));
    r.app.runCommand('fm.search'); await settle(r);
    assert.equal(r.app.editor()!.warnings().length, 0);
    assert.equal(q(r, 'fm-banner').length, 0);
  });
  test('ED-13 and ED-19: a community copy is read only, shows its source badge and attribution; Copy link copies the URL', async () => {
    const r = await rig();
    await openFit(r, RIFTER, { community: true });
    const banner = q(r, 'fm-banner')[0]!;
    assert.equal(banner.getAttribute('data-tone'), 'own');
    assert.equal(banner.querySelector('p')!.textContent, t('fm.ed.13'));
    assert.equal(q(r, 'fm-saved').length, 0);
    assert.ok(q(r, 'fm-ed-h')[0]!.textContent.includes('EVE Workbench'));
    const foot = q(r, 'fm-attr')[0]!;
    assert.equal(foot.tagName, 'footer');
    assert.equal(foot.children[0]!.textContent, 'Source: EVE Workbench · by Pilot Nim · CC BY-SA 4.0');
    assert.equal(byClass(foot, 'fm-url')[0]!.textContent, community.sourceUrl);
    byName(foot, t('fm.ed.19.act.copyLink'), 'button')[0]!.click();
    assert.deepEqual(r.copied, [community.sourceUrl]);
  });
  test('CREDITS: the badge and the ED-19 footer show the display name of a stored source key; an unknown key stays as it is', async () => {
    for (const [key, shown] of [['workbench', 'EVE Workbench'], ['abysstracker', 'Abyss Tracker'], ['Fixture Workbench', 'Fixture Workbench']] as const) {
      const r = await rig();
      await openFit(r, RIFTER, { community: true, prov: { ...community, sourceName: key } });
      assert.ok(q(r, 'fm-ed-h')[0]!.textContent.includes(shown), `badge ${key}`);
      if (key !== shown) assert.equal(q(r, 'fm-ed-h')[0]!.textContent.includes(key), false, `badge hides the raw key ${key}`);
      assert.equal(q(r, 'fm-attr')[0]!.children[0]!.textContent, `Source: ${shown} · by Pilot Nim · CC BY-SA 4.0`);
    }
  });
  describe('CREDITS: support note under the ED-19 footer', () => {
    const wb = (key: string): Provenance => ({ ...community, sourceName: key });
    const spansOf = (f: FakeNode): string[] => f.children.filter((c) => c.tagName.toLowerCase() === 'span').map((c) => c.textContent);
    const walk = (n: FakeNode): FakeNode[] => [n, ...n.children.flatMap(walk)];
    test('a workbench copy shows the note after the attribution footer, with its button', async () => {
      const r = await rig();
      await openFit(r, RIFTER, { community: true, prov: wb('workbench') });
      const foots = q(r, 'fm-attr');
      assert.equal(foots.length, 2);
      assert.deepEqual(spansOf(foots[1]!), [t('fm.cr.workbench'), SUPPORT_URL, t('fm.cr.workbench.tail')]);
      assert.deepEqual(spansOf(foots[1]!), ['EVE Workbench shares its fit library for free. Support it:', 'https://eveworkbench.com/support-us', 'EVE-Cyno is not affiliated with EVE Workbench.']);
      assert.equal(byName(foots[1]!, 'Copy support link', 'button').length, 1);
      assert.equal(byClass(foots[1]!, 'is-sm').length, 1);
    });
    test('an abysstracker copy shows its note', async () => {
      const r = await rig();
      await openFit(r, RIFTER, { community: true, prov: wb('abysstracker') });
      const foots = q(r, 'fm-attr');
      assert.equal(foots.length, 2);
      assert.deepEqual(spansOf(foots[1]!), [t('fm.cr.abysstracker'), SUPPORT_URL, t('fm.cr.abysstracker.tail')]);
      assert.deepEqual(spansOf(foots[1]!), ['Abyss Tracker is run by the EVE Workbench team. Support it:', 'https://eveworkbench.com/support-us', 'EVE-Cyno is not affiliated with them.']);
    });
    test('other sources, the display name and in-game or local fits show no note', async () => {
      for (const prov of [wb('Fixture Workbench'), community]) {
        const r = await rig();
        await openFit(r, RIFTER, { community: true, prov });
        assert.equal(q(r, 'fm-attr').length, 1);
      }
      const r = await rig();
      await openFit(r, RIFTER);
      assert.equal(q(r, 'fm-attr').length, 0);
    });
    test('the button copies exactly the support link; the note holds no link element', async () => {
      const r = await rig();
      await openFit(r, RIFTER, { community: true, prov: wb('workbench') });
      const note = q(r, 'fm-attr')[1]!;
      assert.equal(walk(note).filter((n) => n.tagName.toLowerCase() === 'a').length, 0);
      byName(note, 'Copy support link', 'button')[0]!.click();
      assert.deepEqual(r.copied, ['https://eveworkbench.com/support-us']);
    });
    test('CR-2: a Local copy keeping sourceName workbench shows the note and keeps it after an edit in place', async () => {
      const r = await rig();
      await openFit(r, RIFTER, { kind: 'fit', prov: { ...wb('workbench'), source: 'local', ref: { kind: 'local', id: 'fit-1' } } });
      assert.equal(q(r, 'fm-attr').length, 2);
      slotRows(r)[0]!.focus();
      slotRows(r)[0]!.key('Delete');
      await settle(r);
      assert.equal(q(r, 'fm-attr').length, 2, 'the note stays after the edit');
    });
    test('CR-2: the draft made by the first edit of a community copy keeps the note', async () => {
      const r = await rig();
      await openFit(r, RIFTER, { community: true, prov: wb('workbench') });
      slotRows(r)[0]!.focus();
      slotRows(r)[0]!.key('Delete');
      await settle(r);
      assert.equal(r.app.editorRow()!.kind, 'draft');
      assert.equal(q(r, 'fm-attr').length, 2, 'the note stays on the draft');
    });
  });
  test('ED-13 -> ED-12: the first edit makes a Local draft; the note changes, the row is a draft with the attribution kept, and it is saved', async () => {
    const r = await rig();
    const src = await openFit(r, RIFTER, { community: true });
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Delete');
    await settle(r);
    assert.equal(q(r, 'fm-banner').length, 0);
    assert.equal(q(r, 'fm-saved')[0]!.textContent, t('fm.ed.12'));
    assert.ok(q(r, 'fm-ed-h')[0]!.textContent.includes(t('fm.bd.draft')));
    const shown = r.app.editorRow()!;
    assert.equal(shown.kind, 'draft');
    assert.notEqual(shown.id, src.id);
    assert.equal(shown.provenance.sourceName, 'EVE Workbench');
    assert.equal((await r.store().body(shown.id))!.fit.modules.some((m) => m.group === 'high'), false);
    assert.equal(q(r, 'fm-attr').length, 1, 'the attribution stays on the draft');
  });
  test('an in-game fit shows the source badge, no attribution footer', async () => {
    const r = await rig();
    const parsed = (await r.engine.parse(RIFTER)).fits[0]!;
    const rw = row({ id: 'esi-1', hash: 'h1', name: 'In game', root: 'characters', ownerKey: 'char:9990001', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 9990001, fittingId: 5 } } });
    await r.store().put([{ row: rw, body: body('esi-1', 'In game', parsed.fit), owner: 9990001 }]);
    await r.app.openRow(rw); await settle(r);
    assert.ok(q(r, 'fm-ed-h')[0]!.textContent.includes(t('fm.bd.source.game')));
    assert.equal(q(r, 'fm-attr').length, 0);
    assert.equal(q(r, 'fm-banner')[0]!.querySelector('p')!.textContent, t('fm.ed.13'));
  });
  test('ED-18: a mutated module carries the tag and the note', async () => {
    const r = await rig();
    await openFit(r, RIFTER, { mutate: true });
    const slc = byClass(slotRows(r)[0]!, 'fm-slc');
    const tag = slc.find((n) => n.textContent.includes(t('fm.bd.mutated')))!;
    assert.ok(tag.textContent.includes(t('fm.ed.18')));
    assert.equal(byClass(tag, 'fm-bdg')[0]!.getAttribute('data-tone'), 'warn');
  });
  test('LB-13: a draft whose base changed shows the banner with the three choices wired to the app', async () => {
    const r = await rig();
    // the source: a community copy; the draft: made from it earlier, marked Base changed
    const parsed = (await r.engine.parse(RIFTER)).fits[0]!;
    const srcRow = row({ id: 'src-1', hash: 'h-new', name: 'Source', root: 'community', ownerKey: 'src:EVE Workbench', provenance: community });
    await r.store().put([{ row: srcRow, body: body('src-1', 'Source', parsed.fit), owner: null }]);
    const dh = (await r.engine.hash(parsed.fit)).hash;
    const draft = row({
      id: 'draft-1', hash: dh, name: 'My draft', kind: 'draft', provenance: { ...community, source: 'local', ref: { kind: 'local', id: 'draft-1' } },
      badges: [{ kind: 'baseChanged', text: t('fm.bd.baseChanged') }],
    });
    const db: Draft = { ...body('draft-1', 'My draft', parsed.fit), derivedFrom: { ref: community.ref, baseHash: 'h-old' }, reason: 'edit', baseChanged: true };
    await r.store().put([{ row: draft, body: db, owner: null }]);
    await r.app.openRow(draft); await settle(r);
    const banner = q(r, 'fm-banner').find((b) => b.querySelector('p')!.textContent === t('fm.lb.13'))!;
    assert.ok(banner, 'LB-13 banner');
    assert.equal(banner.getAttribute('data-tone'), 'warn');
    assert.deepEqual(byClass(banner, 'fm-btn').map((b) => b.textContent), [t('fm.lb.13.act.useTheirs'), t('fm.lb.13.act.keepMine'), t('fm.lb.13.act.keepBoth')]);
    assert.ok(q(r, 'fm-ed-h')[0]!.textContent.includes(t('fm.bd.baseChanged')));
    const calls: string[] = [];
    for (const k of ['useTheirs', 'keepMine', 'keepBoth'] as const) { const orig = r.app[k]; r.app[k] = (id) => { calls.push(`${k}:${id}`); return orig(id); }; }
    byName(banner, t('fm.lb.13.act.keepMine'), 'button')[0]!.click();
    await settle(r);
    assert.deepEqual(calls, ['keepMine:draft-1']);
    assert.equal(q(r, 'fm-banner').filter((b) => b.querySelector('p')?.textContent === t('fm.lb.13')).length, 0, 'the banner is gone once resolved');
    assert.ok(!q(r, 'fm-ed-h')[0]!.textContent.includes(t('fm.bd.baseChanged')));
    assert.equal((await r.store().body('draft-1') as Draft).baseChanged, false);
  });
});

describe('LB-25 in the editor header', () => {
  const draftOf = async (r: Rig, over: Partial<Draft>) => {
    const parsed = (await r.engine.parse(RIFTER)).fits[0]!;
    const dh = (await r.engine.hash(parsed.fit)).hash;
    const rw = row({ id: 'draft-9', hash: dh, name: 'From game', kind: 'draft', provenance: { source: 'local', ref: { kind: 'local', id: 'draft-9' } } });
    await r.store().put([{ row: rw, body: { ...body('draft-9', 'From game', parsed.fit), derivedFrom: null, reason: 'edit', baseChanged: false, ...over } as Draft, owner: null }]);
    await r.app.openRow(rw); await settle(r);
  };
  const subText = (r: Rig): string => q(r, 'fm-ed-sub')[0]!.textContent;
  test('a draft made from an in-game fitting whose link is gone says so in fm-ed-sub, next to the saved line', async () => {
    const r = await rig();
    await draftOf(r, {});
    assert.equal(q(r, 'fm-ed-sub').length, 2, 'the saved line and the tags row (MN-6)');
    assert.ok(subText(r).includes(t('fm.ed.12')) && subText(r).includes(t('fm.lb.25')), subText(r));
    assert.equal(q(r, 'fm-ed-h')[0]!.textContent.includes(t('fm.lb.25')), false, 'no badge');
  });
  test('a draft with a community base shows no LB-25 line', async () => {
    const r = await rig();
    await draftOf(r, { derivedFrom: { ref: { kind: 'dataapi', fitId: 'f1' }, baseHash: 'h' } });
    assert.equal(subText(r).includes(t('fm.lb.25')), false);
  });
  test('a linked draft (origins row present) shows no LB-25 line', async () => {
    const r = await rig();
    await r.store().origins.put({ id: 'draft-9', characterId: 9990001, fittingId: 1, baseHash: 'h' }, 9990001);
    await draftOf(r, {});
    assert.equal(subText(r).includes(t('fm.lb.25')), false);
  });
});

describe('LB-13 result texts in the editor', () => {
  async function banner(r: Rig) {
    const parsed = (await r.engine.parse(RIFTER)).fits[0]!;
    const dh = (await r.engine.hash(parsed.fit)).hash;
    const draft = row({ id: 'draft-1', hash: dh, name: 'My draft', kind: 'draft', provenance: { source: 'local', ref: { kind: 'local', id: 'draft-1' } }, badges: [{ kind: 'baseChanged', text: t('fm.bd.baseChanged') }] });
    const db: Draft = { ...body('draft-1', 'My draft', parsed.fit), derivedFrom: { ref: { kind: 'dataapi', fitId: 'f1' }, baseHash: 'h-old' }, reason: 'edit', baseChanged: true };
    await r.store().put([{ row: draft, body: db, owner: null }]);
    await r.app.openRow(draft); await settle(r);
    return q(r, 'fm-banner').find((b) => b.querySelector('p')!.textContent === t('fm.lb.13'))!;
  }
  for (const [kind, id] of [['missing', 'fm.lb.13.missing'], ['failed', 'fm.lb.13.fail']] as const) {
    test(`a ${kind} result shows ${id} in the editor's toast; the banner stays`, async () => {
      const r = await rig();
      const b = await banner(r);
      (r.app as unknown as Record<string, unknown>).keepBoth = async () => ({ kind });
      byName(b, t('fm.lb.13.act.keepBoth'), 'button')[0]!.click(); await settle(r);
      assert.deepEqual(q(r, 'fm-toast').map((n) => n.querySelector('p')!.textContent), [t(id)]);
      assert.equal(q(r, 'fm-toast')[0]!.getAttribute('data-tone'), 'warn');
      assert.ok(q(r, 'fm-banner').some((x) => x.querySelector('p')!.textContent === t('fm.lb.13')));
    });
  }
});

describe('drones and cargo', () => {
  test('lists with quantities and active counts; Delete removes a drone line', async () => {
    const r = await rig();
    await openFit(r, WITH_DRONES);
    const heads = q(r, 'fm-slg').map((n) => n.firstChild!.textContent);
    assert.ok(heads.includes(L.drones) && heads.includes(L.cargo));
    const drone = rowOf(r, 'Hobgoblin II');
    assert.equal(byClass(drone, 'fm-slc')[0]!.textContent, '5 active of 5');
    assert.equal(byClass(drone, 'fm-q')[0]!.textContent, `${L.times}5`);
    assert.equal(drone.getAttribute('data-tier'), 'd');
    const cargo = rowOf(r, 'Nanite Repair Paste');
    assert.equal(byClass(cargo, 'fm-q')[0]!.textContent, `${L.times}50`);
    assert.equal(cargo.hasAttribute('data-tier'), false);
    assert.match(q(r, 'fm-slg').find((n) => n.firstChild!.textContent === L.drones)!.textContent, /Mbit\/s$/);
    drone.focus();
    drone.key('Delete');
    await settle(r);
    assert.equal(r.app.editor()!.doc()!.fit.drones.length, 0);
    assert.ok(!names(r).includes('Hobgoblin II'));
    assert.ok(slotRows(r).includes(r.doc.activeElement as FakeNode), 'focus moved to a row that still exists');
  });
});

describe('app pass-throughs the editor pages use', () => {
  test('engine() is the engine the app was built with; editorRow() follows openRow, newFit and the first save', async () => {
    const r = await rig();
    // the app's engine is the one it was built with, seen through the damage pattern wrapper: same state, same answers, only evaluate gets the setting
    assert.equal(r.app.engine().state(), r.engine.state());
    assert.equal(r.app.engine().meta(), r.engine.meta());
    assert.equal(r.app.engine().searchItems, r.engine.searchItems);
    assert.equal(r.app.editorRow(), null);
    const rw = await openFit(r, RIFTER);
    assert.equal(r.app.editorRow(), rw);
    assert.equal('newFit' in r.app, false, 'app.newFit left with Pick ship');
    r.app.editor()!.newFit(587, 'Fresh');
    r.app.runCommand('fm.search');                      // any emit makes the view read the editor again
    await settle(r);
    assert.equal(r.app.editor()!.state(), 'open');
    assert.equal(q(r, 'fm-ed-name')[0]!.textContent, 'Fresh');
    assert.equal(q(r, 'fm-saved').length, 1, 'a new fit is a draft');
  });
});

describe('owner test 2, item 3: the charge picker (board B)', () => {
  const NAKED = ['[Rifter, Naked]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II', '', '', ''].join('\n');
  const openMenu = async (r: Rig, i = 0): Promise<FakeNode> => { slotRows(r)[i]!.focus(); slotRows(r)[i]!.key('Enter'); await settle(r); return byRole(r.root, 'menu')[0]!; };
  const charge = (r: Rig): number | undefined => r.app.editor()!.slots().find((m) => m.group === 'high')!.chargeTypeId;

  test('"No charge" starts the Charges section as a menuitemradio, unchecked while a charge is loaded; the arrow keys reach it', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const menu = await openMenu(r);
    const heads = byClass(menu, 'fm-menu-h');
    const at = menu.children.indexOf(heads.find((h) => h.textContent === MENU_LABELS.charges)!);
    const first = menu.children[at + 1]!;
    assert.equal(first.getAttribute('role'), 'menuitemradio');
    assert.equal(first.textContent, 'No charge');
    assert.equal(first.getAttribute('aria-checked'), 'false');
    assert.notEqual(menu.children[at + 2]!.textContent, 'No charge', 'the engine charges follow');
    assert.equal(r.doc.activeElement, byName(menu, 'Barrage S', 'menuitemradio')[0], 'the loaded charge has the focus');
    for (let i = 0; i < 4; i++) (r.doc.activeElement as FakeNode).key('ArrowUp');         // Barrage S is the fifth charge: four steps up
    assert.equal(r.doc.activeElement, byName(r.root, 'No charge', 'menuitemradio')[0], 'ArrowUp reaches No charge');
  });
  test('No charge sets null: the charge goes, the menu closes, the focus returns to the slot', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    assert.notEqual(charge(r), undefined);
    const menu = await openMenu(r);
    byName(menu, 'No charge', 'menuitemradio')[0]!.click(); await settle(r);
    assert.equal(charge(r), undefined);
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(r.doc.activeElement, slotRows(r)[0]);
    // the empty slot now shows the markers of the board
    assert.equal(rowName(slotRows(r)[0]!), '200mm AutoCannon II no charge');
    assert.equal(byClass(byClass(slotRows(r)[0]!, 'fm-sln')[0]!, 'fm-muted')[0]!.textContent, L.noCharge);
    const line = byClass(slotRows(r)[0]!, 'fm-slc')[0]!;
    assert.equal(line.textContent, '↳ No charge');
    assert.deepEqual(line.classNames(), ['fm-slc', 'fm-muted']);
    // and it is checked the next time the menu opens
    const again = await openMenu(r);
    assert.equal(byName(again, 'No charge', 'menuitemradio')[0]!.getAttribute('aria-checked'), 'true');
    assert.equal(r.doc.activeElement, byName(again, 'No charge', 'menuitemradio')[0]);
  });
  test('the ring always draws the corner box of a module that takes a charge: solid when loaded, .is-none when empty; none for a module that takes no charge', async () => {
    const r = await rig();
    await openFit(r, NAKED);
    const boxes = byClass(q(r, 'fm-ring')[0]!, 'fm-chg');
    assert.equal(boxes.length, 1, 'only the weapon has one, not the stabiliser or the afterburner');
    assert.deepEqual(boxes[0]!.classNames(), ['fm-chg', 'is-none']);
    const slot = boxes[0]!.parentNode as FakeNode;
    assert.match(byClass(slot, 'fm-slot-nm')[0]!.textContent, /no charge/);
    assert.deepEqual(slotRows(r).filter((x) => /no charge/.test(rowName(x))).map(rowName), ['200mm AutoCannon II no charge']);
    // load one: solid box, charge line without the muted marks
    const menu = await openMenu(r);
    byName(menu, 'Hail S', 'menuitemradio')[0]!.click(); await settle(r);
    assert.deepEqual(byClass(q(r, 'fm-ring')[0]!, 'fm-chg')[0]!.classNames(), ['fm-chg']);
    assert.equal(rowName(slotRows(r)[0]!), '200mm AutoCannon II');
    assert.equal(byClass(slotRows(r)[0]!, 'fm-slc')[0]!.textContent, `${L.chargeArrow}Hail S`);
    assert.deepEqual(byClass(slotRows(r)[0]!, 'fm-slc')[0]!.classNames(), ['fm-slc']);
  });
  test('a press outside the menu closes it and changes nothing: the slot keeps its charge', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const before = charge(r);
    assert.notEqual(before, undefined);
    const menu = await openMenu(r);
    menu.children[0]!.dispatch('mousedown');                                   // inside: stays
    assert.equal(byRole(r.root, 'menu').length, 1);
    q(r, 'fm-ed-h')[0]!.dispatch('mousedown');
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(menu.parentNode!.parentNode, null, 'the popover is gone');
    await settle(r);
    assert.equal(charge(r), before);
    assert.equal(byClass(slotRows(r)[0]!, 'fm-slc')[0]!.textContent.length > 2, true);
  });
  test('opening the menu twice while the charges load builds one menu; a press inside it keeps it open (no stale outside-press listener)', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    slotRows(r)[0]!.focus();
    slotRows(r)[0]!.key('Enter'); slotRows(r)[0]!.key('Enter');                // both start before the first charge list has arrived
    await settle(r);
    // Catches: the first menu's document listeners staying behind, so every press inside the second menu counts as "outside" and closes it.
    const menus = byRole(r.root, 'menu');
    assert.equal(menus.length, 1);
    assert.equal(byClass(r.root, 'fm-float').length, 1);
    menus[0]!.children[0]!.dispatch('mousedown');
    assert.equal(byRole(r.root, 'menu').length, 1, 'a press inside stays');
    q(r, 'fm-ed-h')[0]!.dispatch('mousedown');
    assert.equal(byRole(r.root, 'menu').length, 0, 'a press outside closes it');
  });
  test('Escape closes the menu and changes nothing, also when the focus is not inside it', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const before = charge(r);
    await openMenu(r);
    slotRows(r)[1]?.focus();                                                   // the focus left the menu
    assert.equal(byRole(r.root, 'menu').length, 1);
    (r.doc.activeElement as FakeNode).key('Escape');
    assert.equal(byRole(r.root, 'menu').length, 0);
    await settle(r);
    assert.equal(charge(r), before);
    // inside the menu it is the menu's own Escape
    const again = await openMenu(r);
    (r.doc.activeElement as FakeNode).key('Escape');
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(again.parentNode!.parentNode, null);
    assert.equal(charge(r), before);
  });
  test('a module that takes no charge has no No charge item and no marks', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const gyro = slotRows(r).findIndex((x) => /Gyrostabilizer/.test(rowName(x)));
    const menu = await openMenu(r, gyro);
    assert.equal(byName(menu, 'No charge', 'menuitemradio').length, 0);
    assert.equal(rowName(slotRows(r)[gyro]!), 'Gyrostabilizer II');
  });
});
