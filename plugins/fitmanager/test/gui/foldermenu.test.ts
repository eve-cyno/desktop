// Addendum board: the folder menu, the New folder and Rename folder dialogs, Move to folder, and "Convert for {character}…" on folder and
// collection menus. The shell tests drive the real tree (right click, F2); the Convert tests mount the menus with a stand-in character.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { byClass, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import type { LibraryRow } from '../../src/logic/model.js';
import { t } from '../../src/logic/strings.js';
import * as libmenus from '../../src/pages/libmenus.js';
import { FIT_A, FIT_B, FIT_C, asDoc, asEl, fmRig, offBoards, row, seedLocal, until, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const menu = (x: FmRig): FakeNode | undefined => byRole(x.root, 'menu')[0];
const labels = (m: FakeNode): string[] => byRole(m, 'menuitem').map((b) => b.children[0]!.textContent);
const entry = (m: FakeNode, label: string): FakeNode => { const b = byRole(m, 'menuitem').find((n) => n.children[0]!.textContent === label); assert.ok(b, label); return b; };
const dlg = (x: FmRig): FakeNode => byRole(x.root, 'dialog').at(-1)!;
const btnOf = (d: FakeNode, label: string): FakeNode => { const b = byClass(d, 'fm-btn').find((n) => n.textContent === label); assert.ok(b, label); return b; };
const typeIn = (d: FakeNode, v: string): void => { const i = d.querySelector('input')!; i.value = v; i.dispatch('input'); };
const open = async (x: FmRig): Promise<void> => { await x.app.expand('root:local'); await x.app.expand('folder:@unfiled'); await x.step('opened'); };
const folders = (x: FmRig) => x.app.ops().folders();
/** The folder a fit is stored in, read by a second app over the same store (no cache of this window). */
async function storedFolder(x: FmRig, id: string): Promise<string | null | undefined> {
  const fresh = await fmRig({ share: x.share, mountShell: false });
  try { return (await fresh.app.loadFit(id))?.row.folderId; } finally { fresh.done(); }
}
const PILOT = { id: 9990001, name: 'Fixture Pilot A', label: 'x', input: { kind: 'allV' as const } };

describe('MN-3 the folder menu', () => {
  test('the Local root offers New folder…; a folder offers New folder… and Rename folder… (F2)', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await open(r);
    await r.app.ops().createFolder(null, 'PvP'); await r.step('folder');
    row(r.root, t('fm.tr.local')).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    // Catches: the root menu carrying Rename (the root has no name of its own to change).
    assert.deepEqual(labels(menu(r)!), ['New folder…']);
    assert.equal(byClass(menu(r)!, 'fm-menu-h')[0]!.textContent, 'Local');
    (r.doc.activeElement as FakeNode).key('Escape');
    row(r.root, 'PvP').dispatch('contextmenu', { clientX: 1, clientY: 1 });
    assert.deepEqual(labels(menu(r)!), ['New folder…', 'Rename folder…']);
    assert.equal(byClass(entry(menu(r)!, 'Rename folder…'), 'fm-k')[0]!.textContent, 'F2');
  });
  test('Drafts and Unfiled have no menu without a character; the root of Community has none', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await open(r);
    row(r.root, t('fm.tr.unfiled')).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    assert.equal(menu(r), undefined);
    row(r.root, t('fm.tr.community')).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    assert.equal(menu(r), undefined);
  });
  test('with a character a folder and a collection carry Convert for {character}…, which opens the batch dialog with their fits', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B); await open(r);
    const f = await r.app.ops().createFolder(null, 'PvP'); assert.equal(f.kind, 'ok'); await open(r);
    const rows = r.app.tree()!.flatten().flatMap((x) => (x.node?.row ? [x.node.row] : []));
    await r.app.ops().moveRows([rows[0]!], (f as { folder: { id: string } }).folder.id); await r.step('moved');
    const opened: Array<{ label: string; refs: string[] }> = [];
    const menus = libmenus.mount(asDoc(r.doc), asEl(r.root), {
      app: r.app, pilot: () => PILOT, solver: { open: () => undefined }, batch: { open: (s) => { opened.push({ label: s.label, refs: s.fits.map((x) => x.ref) }); } },
      exp: { copyFit: async () => ({ kind: 'failed', copied: false }), copyFits: async () => ({ kind: 'failed', copied: false }), saveFits: async () => undefined, notify: () => undefined },
      confirmDelete: () => undefined, onReimport: () => undefined, select: () => undefined,
    });
    const node = r.app.tree()!.node(`folder:${(f as { folder: { id: string } }).folder.id}`)!;
    const a = asEl(r.doc.createElement('div')); r.root.appendChild(a as never);
    menus.nodeMenu(node, a);
    assert.deepEqual(labels(menu(r)!), ['New folder…', 'Rename folder…', 'Convert for Fixture Pilot A…']);
    entry(menu(r)!, 'Convert for Fixture Pilot A…').click();
    await until(() => opened.length === 1);
    assert.deepEqual(opened[0]!.label, 'PvP'); assert.deepEqual(opened[0]!.refs, [rows[0]!.id]);
    const coll = { key: 'coll:c1', kind: 'collection', label: 'Kestrel Works doctrines', parentKey: 'root:corporation', level: 1, count: 0, badges: [], expandable: true, expanded: false } as never;
    menus.nodeMenu(coll, a);
    assert.deepEqual(labels(menu(r)!), ['Convert for Fixture Pilot A…']);
    menus.nodeMenu({ ...(coll as object), key: 'root:corporation', kind: 'root' } as never, a);
    assert.equal(menu(r), undefined, 'no menu on a root that is not Local');
  });
});

describe('MN-4 New folder and Rename folder', () => {
  test('New folder: "In Local" and an empty field; Create stays off until there is a name; Create stores it and the tree shows it', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await open(r);
    row(r.root, t('fm.tr.local')).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    entry(menu(r)!, 'New folder…').click(); await until(() => byRole(r!.root, 'dialog').length === 1);
    const d = dlg(r);
    assert.equal(d.getAttribute('aria-label'), 'New folder');
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, 'In Local');
    assert.equal(byClass(d, 'fm-lbl')[0]!.textContent, 'Folder name');
    assert.equal(btnOf(d, 'Create').disabled, true);
    typeIn(d, '  Abyss '); assert.equal(btnOf(d, 'Create').disabled, false);
    btnOf(d, 'Create').click(); await until(() => byRole(r!.root, 'dialog').length === 0); await r.step('created');
    assert.deepEqual((await folders(r)).map((f) => f.name), ['Abyss']);
    assert.ok(row(r.root, 'Abyss'));
  });
  test('M7: two quick presses of Create make one folder (the second read of the names must not run before the first write lands)', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await open(r);
    row(r.root, t('fm.tr.local')).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    entry(menu(r)!, 'New folder…').click(); await until(() => byRole(r!.root, 'dialog').length === 1);
    const d = dlg(r);
    typeIn(d, 'Abyss');
    btnOf(d, 'Create').click(); btnOf(d, 'Create').click();
    await until(() => byRole(r!.root, 'dialog').length === 0); await r.step('created');
    assert.deepEqual((await folders(r)).map((f) => f.name), ['Abyss'], 'one folder, not two with one name');
  });
  test('a name that is taken in the same place gives the board error and keeps the dialog; the same name elsewhere is fine', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await open(r);
    const a = await r.app.ops().createFolder(null, 'Abyss'); await r.app.ops().createFolder(null, 'PvP'); await r.step('two');
    row(r.root, 'Abyss').dispatch('contextmenu', { clientX: 1, clientY: 1 });
    entry(menu(r)!, 'Rename folder…').click(); await until(() => byRole(r!.root, 'dialog').length === 1);
    const d = dlg(r);
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, 'Abyss is renamed in Local; its fits stay in it.');
    typeIn(d, 'PvP'); btnOf(d, 'Rename').click();
    await until(() => byRole(d, 'alert').length === 1);
    assert.equal(byRole(d, 'alert')[0]!.textContent, "A folder named 'PvP' already exists here.");
    assert.ok(byClass(d, 'fm-field')[0]!.classNames().includes('is-bad'));
    assert.equal(btnOf(d, 'Rename').disabled, true, 'board MN-4: with the error shown Rename is off');
    typeIn(d, 'Abyss runs'); assert.equal(byRole(d, 'alert').length, 0, 'typing clears the error'); assert.equal(btnOf(d, 'Rename').disabled, false);
    btnOf(d, 'Rename').click(); await until(() => byRole(r!.root, 'dialog').length === 0);
    assert.deepEqual((await folders(r)).map((f) => f.name).sort(), ['Abyss runs', 'PvP']);
    assert.equal(a.kind, 'ok');
  });
  test('F2 on a folder opens Rename folder; four levels at most: a fifth is refused with the board text', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await open(r);
    let parent: string | null = null;
    for (const n of ['A', 'B', 'C', 'D']) { const f = await r.app.ops().createFolder(parent, n); assert.equal(f.kind, 'ok'); parent = (f as { folder: { id: string } }).folder.id; }
    const tooDeep = await r.app.ops().createFolder(parent, 'E');
    assert.deepEqual(tooDeep, { kind: 'error', text: 'Folders go at most 4 levels deep.' });
    await r.step('four'); row(r.root, 'A').focus(); row(r.root, 'A').key('F2');
    await until(() => byRole(r!.root, 'dialog').length === 1);
    assert.equal(dlg(r).getAttribute('aria-label'), 'Rename folder');
  });
});

describe('MN-5 Move to folder', () => {
  async function setup(...texts: string[]): Promise<LibraryRow[]> {
    await seedLocal(r!, ...texts); await open(r!);
    await r!.app.ops().createFolder(null, 'PvP'); await r!.step('folder');
    return r!.app.tree()!.flatten().flatMap((x) => (x.node?.row ? [x.node.row] : []));
  }
  test('the picker lists Local, Drafts, the folders and Unfiled; the folder the fit is in carries Current and cannot be the target; Move moves it', async () => {
    r = await fmRig({ granted: [] }); const rows = await setup(FIT_A);
    row(r.root, /Alpha/).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    entry(menu(r)!, 'Move to folder…').click(); await until(() => byRole(r!.root, 'dialog').length === 1);
    const d = dlg(r);
    assert.equal(d.getAttribute('aria-label'), 'Move to folder');
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, "Choose where 'Alpha Rifter' goes. Folders nest at most 4 levels.");
    const items = byRole(d, 'treeitem');
    assert.deepEqual(items.map((n) => byClass(n, 'fm-nm')[0]!.textContent), ['Local', 'Drafts', 'PvP', 'Unfiled']);
    // Catches: a fit that can be "moved" to the folder it is already in, or into Drafts when it is no draft.
    assert.equal(items[3]!.getAttribute('aria-selected'), 'true');
    assert.ok(items[3]!.textContent.includes('Current'));
    assert.equal(items[1]!.getAttribute('aria-disabled'), 'true');
    assert.equal(btnOf(d, 'Move').disabled, true);
    items[2]!.click();
    assert.equal(btnOf(d, 'Move').disabled, false);
    btnOf(d, 'Move').click(); await until(() => byRole(r!.root, 'dialog').length === 0); await r.settle();
    const f = await folders(r);
    assert.equal(await storedFolder(r, rows[0]!.id), f[0]!.id);
  });
  test('KI-12: a Local collection fit with no folder cannot be "moved" to Unfiled (a no-op, like its current folder); a real folder still can', async () => {
    r = await fmRig({ granted: [] });
    await r.app.importOpen(); await r.app.importRead(FIT_A); await r.app.importRun({ kind: 'local', label: 'Local set' }); await r.settle();
    await r.app.expand('root:local'); await r.app.ops().createFolder(null, 'PvP'); await r.step('folder');
    const coll = r.app.tree()!.flatten().find((x) => x.node?.kind === 'collection' && x.node.parentKey === 'root:local')!.node!;
    await r.app.expand(coll.key); await r.step('collection');
    const fit = r.app.tree()!.flatten().find((x) => x.node?.parentKey === coll.key && x.node.row)!.node!.row!;
    row(r.root, /Alpha/).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    entry(menu(r)!, 'Move to folder…').click(); await until(() => byRole(r!.root, 'dialog').length === 1);
    const d = dlg(r);
    const item = (name: string): FakeNode => byRole(d, 'treeitem').find((n) => byClass(n, 'fm-nm')[0]!.textContent === name)!;
    // Catches: Unfiled offered as a target for a fit whose folder is already none (moveRows would write nothing).
    item('Unfiled').click();
    assert.equal(btnOf(d, 'Move').disabled, true);
    byRole(d, 'tree')[0]!.key('Enter'); await r.settle();
    assert.equal(byRole(r.root, 'dialog').length, 1, 'Enter on the no-op choice moves nothing and keeps the dialog');
    item('PvP').click();
    assert.equal(btnOf(d, 'Move').disabled, false);
    btnOf(d, 'Move').click(); await until(() => byRole(r!.root, 'dialog').length === 0); await r.settle();
    assert.equal(await storedFolder(r, fit.id), (await folders(r))[0]!.id);
  });
  test('arrows move the choice, Enter moves, and the keys line is on the board', async () => {
    r = await fmRig({ granted: [] }); const rows = await setup(FIT_A);
    row(r.root, /Alpha/).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    entry(menu(r)!, 'Move to folder…').click(); await until(() => byRole(r!.root, 'dialog').length === 1);
    const d = dlg(r);
    assert.equal(byClass(d, 'fm-hint')[1]!.textContent, '↑ ↓ move · → opens a folder · Enter moves · Esc closes');
    const tree = byRole(d, 'tree')[0]!;
    (r.doc.activeElement as FakeNode).key('ArrowUp');
    assert.equal(byRole(d, 'treeitem').find((n) => n.getAttribute('aria-selected') === 'true')!.textContent.startsWith('PvP'), true);
    tree.key('Enter'); await until(() => byRole(r!.root, 'dialog').length === 0); await r.settle();
    assert.notEqual(await storedFolder(r, rows[0]!.id), null);
  });
  test('several checked fits: the title counts them; New folder… in the picker makes a folder and chooses it', async () => {
    r = await fmRig({ granted: [] }); const rows = await setup(FIT_A, FIT_B, FIT_C);
    for (const x of rows.slice(0, 3)) r.app.togglePick(x.id);
    row(r.root, /Alpha/).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    entry(menu(r)!, 'Move (3) to folder…').click(); await until(() => byRole(r!.root, 'dialog').length === 1);
    const d = dlg(r);
    assert.equal(d.getAttribute('aria-label'), 'Move 3 fits to folder');
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, 'Choose where the 3 checked fits go.');
    btnOf(d, 'New folder…').click(); await until(() => byRole(r!.root, 'dialog').length === 2);
    typeIn(dlg(r), 'Night shift'); btnOf(dlg(r), 'Create').click(); await until(() => byRole(r!.root, 'dialog').length === 1);
    await until(() => byRole(d, 'treeitem').some((n) => n.textContent.startsWith('Night shift')));
    const sel = byRole(d, 'treeitem').find((n) => n.getAttribute('aria-selected') === 'true')!;
    assert.ok(sel.textContent.startsWith('Night shift'));
    btnOf(d, 'Move').click(); await until(() => byRole(r!.root, 'dialog').length === 0); await r.settle();
    const night = (await folders(r)).find((f) => f.name === 'Night shift')!;
    for (const x of rows.slice(0, 3)) assert.equal(await storedFolder(r, x.id), night.id);
  });
});
