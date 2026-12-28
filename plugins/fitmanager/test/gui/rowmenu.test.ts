// Addendum board: the row menu of a fit row. Seven entries in the same order everywhere; one that does not apply is aria-disabled, never hidden,
// and its reason is the tooltip of the active entry. The solver entries (Fix, Downgrade, Convert for the shown character) come after Move to folder…, and only with a character shown.
// The shell tests drive the real tree (right click, Menu key, Shift+F10).
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { FakeNode as FakeNodeClass, byClass, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import type { LibraryRow } from '../../src/logic/model.js';
import { t } from '../../src/logic/strings.js';
import * as libmenus from '../../src/pages/libmenus.js';
import { FIT_A, FIT_B, FIT_C, asDoc, asEl, fmRig, offBoards, row, searchBox, seedLocal, treeItems, type, until, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const menuOf = (x: FmRig): FakeNode | undefined => byRole(x.root, 'menu')[0];
const labels = (m: FakeNode): string[] => byRole(m, 'menuitem').map((b) => b.children[0]!.textContent);
const disabled = (m: FakeNode): string[] => byRole(m, 'menuitem').filter((b) => b.getAttribute('aria-disabled') === 'true').map((b) => b.children[0]!.textContent);
const item = (m: FakeNode, label: string): FakeNode => { const b = byRole(m, 'menuitem').find((x) => x.children[0]!.textContent === label); assert.ok(b, label); return b; };
const tipOf = (x: FmRig): string | null => byRole(x.root, 'tooltip').filter((n) => n.closest('.fm-float') !== null && n.closest('.fm-menu') === null && n.parentNode?.classNames().includes('fm-float') === true)[0]?.textContent ?? null;

/** A row of the model as the tree holds it, seeded as Local. */
async function localRow(x: FmRig): Promise<LibraryRow> {
  await seedLocal(x, FIT_A);
  await x.app.expand('root:local'); await x.app.expand('folder:@unfiled'); await x.step('opened');
  const found = x.app.tree()!.flatten().map((f) => f.node?.row).find((rw) => rw !== undefined && rw.name === 'Alpha Rifter');
  assert.ok(found);
  return found;
}
const as = (base: LibraryRow, over: Partial<LibraryRow>): LibraryRow => ({ ...base, ...over, provenance: over.provenance ?? base.provenance });

interface Spies { copied: string[]; copiedMany: string[][]; saved: string[][]; notes: string[]; solver: string[]; batch: Array<{ label: string; refs: string[] }>; deleted: string[][]; reimported: string[] }
function lib(x: FmRig, pilot: libmenus.LibMenusDeps['pilot'] = () => null, extra: Partial<libmenus.LibMenusDeps> = {}): { menus: libmenus.LibMenus; spies: Spies } {
  const spies: Spies = { copied: [], copiedMany: [], saved: [], notes: [], solver: [], batch: [], deleted: [], reimported: [] };
  const menus = libmenus.mount(asDoc(x.doc), asEl(x.root), {
    app: x.app, pilot,
    solver: { open: (k) => { spies.solver.push(k); } },
    batch: { open: (s) => { spies.batch.push({ label: s.label, refs: s.fits.map((f) => f.ref) }); } },
    exp: {
      copyFit: async (i) => { spies.copied.push(i.name); return { kind: 'copied', copied: true, text: '', id: 'fm.ex.1', message: '' }; },
      copyFits: async (is) => { spies.copiedMany.push(is.map((i) => i.name)); return { kind: 'copied', copied: true, text: '', id: 'fm.ex.1', message: '' }; },
      saveFits: async (items) => { spies.saved.push(items.map((i) => i.name)); },
      notify: (text) => { spies.notes.push(text); },
    },
    confirmDelete: (rows) => { spies.deleted.push(rows.map((rw) => rw.name)); },
    onReimport: (id) => { spies.reimported.push(id); }, select: () => undefined,
    ...extra,
  });
  return { menus, spies };
}
const anchor = (x: FmRig): HTMLElement => { const a = x.doc.createElement('div'); a.setAttribute('tabindex', '0'); x.root.appendChild(a); return asEl(a); };
const PILOT = { id: 9001, name: 'Vela Nyx', label: 'Vela Nyx · as of 14:02', input: { kind: 'allV' as const } };

describe('MN-1 the row menu of a Local fit', () => {
  test('seven entries in the board order; Copy attribution and Re-import are disabled, not hidden; F2 and Del are shown', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus } = lib(r); menus.rowMenu(rw, anchor(r));
    const m = menuOf(r)!;
    // Catches: an entry that does not apply being left out, so the same menu looks different on every row.
    assert.deepEqual(labels(m), ['Copy EFT', 'Save EFT file', 'Copy attribution', 'Re-import', 'Rename', 'Move to folder…', 'Delete from the tree']);
    assert.deepEqual(disabled(m), ['Copy attribution', 'Re-import']);
    assert.equal(m.getAttribute('aria-label'), 'Alpha Rifter');
    assert.equal(byClass(m, 'fm-menu-h')[0]!.textContent, 'Alpha Rifter');
    assert.equal(byClass(item(m, 'Rename'), 'fm-k')[0]!.textContent, 'F2');
    assert.equal(byClass(item(m, 'Delete from the tree'), 'fm-k')[0]!.textContent, 'Del');
    assert.equal(m.closest('.fm-float')!.parentNode, r.root);
  });
  test('a disabled entry stays reachable by the arrows and its reason is the tooltip; Enter on it does nothing', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus, spies } = lib(r); menus.rowMenu(rw, anchor(r));
    const m = menuOf(r)!;
    assert.equal(r.doc.activeElement, item(m, 'Copy EFT'));
    for (let i = 0; i < 3; i++) (r.doc.activeElement as FakeNode).key('ArrowDown');
    assert.equal(r.doc.activeElement, item(m, 'Re-import'));
    assert.equal(tipOf(r), t('fm.mn.2.reimport'));
    (r.doc.activeElement as FakeNode).key('Enter');
    assert.deepEqual(spies.reimported, []);
    assert.ok(menuOf(r), 'the menu stays open');
    (r.doc.activeElement as FakeNode).key('ArrowDown');
    assert.equal(tipOf(r), null, 'Rename applies to a Local fit: no tooltip');
  });
  test('L7(d): Copy attribution on a fit that has none is disabled with the board reason as its tooltip', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus } = lib(r); menus.rowMenu(rw, anchor(r));
    item(menuOf(r)!, 'Copy attribution').dispatch('focus', { bubbles: false });
    assert.equal(tipOf(r), 'Only community fits have an attribution.');
    assert.equal(tipOf(r), t('fm.mn.2.attribution'));
  });
  test('Escape closes the menu and gives the focus back to the row; Tab closes it', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus } = lib(r); const a = anchor(r); menus.rowMenu(rw, a);
    (r.doc.activeElement as FakeNode).key('Escape');
    assert.equal(menuOf(r), undefined);
    assert.equal(r.doc.activeElement, a);
    menus.rowMenu(rw, a);
    (r.doc.activeElement as FakeNode).key('Tab');
    assert.equal(menuOf(r), undefined);
  });
  test('Copy EFT, Save EFT file and Delete from the tree act on the row and close the menu', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus, spies } = lib(r);
    menus.rowMenu(rw, anchor(r)); item(menuOf(r)!, 'Copy EFT').click(); await until(() => spies.copied.length === 1);
    assert.deepEqual(spies.copied, ['Alpha Rifter']); assert.equal(menuOf(r), undefined);
    menus.rowMenu(rw, anchor(r)); item(menuOf(r)!, 'Save EFT file').click(); await until(() => spies.saved.length === 1);
    assert.deepEqual(spies.saved, [['Alpha Rifter']]);
    menus.rowMenu(rw, anchor(r)); item(menuOf(r)!, 'Delete from the tree').click();
    assert.deepEqual(spies.deleted, [['Alpha Rifter']]);
  });
  test('Rename opens a dialog; the new name is stored and the tree shows it', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus } = lib(r); menus.rowMenu(rw, anchor(r)); item(menuOf(r)!, 'Rename').click();
    const dlg = byRole(r.root, 'dialog')[0]!;
    const input = dlg.querySelector('input')!;
    assert.equal(input.value, 'Alpha Rifter');
    input.value = '  Alpha  Two '; input.dispatch('input');
    byClass(dlg, 'fm-btn').find((b) => b.textContent === 'Rename')!.click();
    await until(() => byRole(r!.root, 'dialog').length === 0);
    await r.settle();
    assert.ok(treeItems(r.root).some((n) => n.textContent.includes('Alpha Two')));
    assert.equal((await r.app.loadFit(rw.id))!.body.name, 'Alpha Two');
  });
});

describe('MN-2 the row menu by source', () => {
  test('an imported collection fit: Re-import applies and asks for its collection; Rename is disabled with the board reason', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const imported = as(rw, { root: 'corporation', ownerKey: 'coll:c1', provenance: { source: 'file', ref: { kind: 'file', collectionId: 'c1', block: 0 } } });
    const { menus, spies } = lib(r); menus.rowMenu(imported, anchor(r));
    const m = menuOf(r)!;
    assert.deepEqual(labels(m).length, 7);
    assert.deepEqual(disabled(m), ['Copy attribution', 'Rename', 'Move to folder…'], 'M5: the folder loader reads Local only, so a Corporation or Alliance row cannot be moved');
    item(m, 'Rename').dispatch('focus', { bubbles: false });
    assert.equal(tipOf(r), 'Only fits in Local can be renamed. Editing makes a local draft you can name.');
    item(m, 'Move to folder…').dispatch('focus', { bubbles: false });
    assert.equal(tipOf(r), 'Only fits in your library can be moved.');
    item(m, 'Re-import').click();
    assert.deepEqual(spies.reimported, ['c1']);
  });
  test('a community fit: Copy attribution applies, Delete from the tree is disabled with its reason', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const community = as(rw, { root: 'community', ownerKey: 'src:EVE Workbench', provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f1' }, author: 'Pilot Nim', sourceName: 'EVE Workbench', sourceUrl: 'https://example.invalid/w/f1', license: 'Test License 1.0' } });
    const { menus, spies } = lib(r); menus.rowMenu(community, anchor(r));
    const m = menuOf(r)!;
    assert.deepEqual(disabled(m), ['Re-import', 'Rename', 'Move to folder…', 'Delete from the tree']);
    item(m, 'Move to folder…').dispatch('focus', { bubbles: false });
    assert.equal(tipOf(r), 'Only fits in your library can be moved.');
    item(m, 'Delete from the tree').dispatch('focus', { bubbles: false });
    assert.equal(tipOf(r), 'Community copies cannot be deleted here.');
    item(m, 'Delete from the tree').click();
    assert.deepEqual(spies.deleted, [], 'a disabled entry does nothing');
  });
  test('an in-game fit: only Copy EFT, Save EFT file and Move to folder… apply', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const game = as(rw, { root: 'characters', ownerKey: 'char:9001', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 9001, fittingId: 5 } } });
    const { menus } = lib(r); menus.rowMenu(game, anchor(r));
    const m = menuOf(r)!;
    assert.deepEqual(disabled(m), ['Copy attribution', 'Re-import', 'Rename', 'Move to folder…', 'Delete from the tree']);
    item(m, 'Delete from the tree').dispatch('focus', { bubbles: false });
    assert.equal(tipOf(r), 'Fits in the game are not changed from here.');
  });
});

describe('LB-24 Delete from game in the row menu (plan L8-16)', () => {
  const gameRow = (rw: LibraryRow): LibraryRow => as(rw, { root: 'characters', ownerKey: 'char:9001', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 9001, fittingId: 5 } } });
  test('absent on a Local row, and absent on an in-game row when the shell gives no delete', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const calls: string[] = [];
    const withDelete = lib(r, () => null, { deleteFromGame: (row) => { calls.push(row.name); } }).menus;
    withDelete.rowMenu(rw, anchor(r));
    assert.ok(!labels(menuOf(r)!).includes(t('fm.lb.24.title')));
    withDelete.close();
    assert.equal(menuOf(r), undefined);
    lib(r).menus.rowMenu(gameRow(rw), anchor(r));
    assert.ok(!labels(menuOf(r)!).includes(t('fm.lb.24.title')));
    assert.deepEqual(calls, []);
  });
  test('the last entry of an in-game row; a synthetic click calls nothing; the user\'s click hands the row and its trusted event to the shell once', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const calls: Array<{ name: string; trusted: boolean }> = [];
    lib(r, () => null, { deleteFromGame: (row, ev) => { calls.push({ name: row.name, trusted: ev.isTrusted }); } }).menus.rowMenu(gameRow(rw), anchor(r));
    const m = menuOf(r)!;
    const all = labels(m);
    assert.equal(all[all.length - 1], t('fm.lb.24.title'));
    item(m, t('fm.lb.24.title')).click();
    assert.deepEqual(calls, [], 'HTMLElement.click() is never trusted');
    assert.ok(menuOf(r), 'and the menu stays open');
    item(m, t('fm.lb.24.title')).dispatch('click');
    assert.deepEqual(calls, [{ name: rw.name, trusted: true }]);
  });
});

describe('several rows checked: one rule for every action (coordinator 2026-11-09; board R-1)', () => {
  async function three(): Promise<{ rows: LibraryRow[] }> {
    const rw = await localRow(r!);
    const B = as(rw, { id: 'b', name: 'Bravo Rifter' }); const C = as(rw, { id: 'c', name: 'Charlie Rifter' });
    return { rows: [rw, B, C] };
  }
  test('with the row and two others checked the labels carry the count and Copy EFT, Save EFT, Move and Delete act on all of them', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    const rows = r.app.tree()!.flatten().flatMap((f) => (f.node?.row ? [f.node.row] : []));
    assert.equal(rows.length >= 3, true);
    const picked = rows.slice(0, 3);
    for (const x of picked) r.app.togglePick(x.id);
    const { menus, spies } = lib(r); menus.rowMenu(picked[0]!, anchor(r));
    const m = menuOf(r)!;
    assert.deepEqual(labels(m), ['Copy EFT (3)', 'Save EFT (3)', 'Copy attribution', 'Re-import', 'Rename', 'Move (3) to folder…', 'Delete (3)']);
    assert.deepEqual(disabled(m), ['Copy attribution', 'Re-import', 'Rename']);
    assert.equal(byClass(m, 'fm-menu-h')[0]!.textContent, '3 fits', 'the header is about the checked fits, not the one under the pointer (131)');
    item(m, 'Delete (3)').click();
    assert.equal(spies.deleted[0]!.length, 3);
    menus.rowMenu(picked[0]!, anchor(r)); item(menuOf(r)!, 'Save EFT (3)').click(); await until(() => spies.saved.length === 1);
    assert.equal(spies.saved[0]!.length, 3);
    menus.rowMenu(picked[0]!, anchor(r)); item(menuOf(r)!, 'Copy EFT (3)').click(); await until(() => spies.copiedMany.length === 1);
    assert.deepEqual(spies.copiedMany[0]!.length, 3);
  });
  test('Copy EFT of several fits puts the fits in one text with one blank line between them', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    const items = [];
    for (const f of r.app.tree()!.flatten()) if (f.node?.row) { const got = await r.app.loadFit(f.node.row.id); items.push({ name: got!.row.name, fit: got!.body.fit, provenance: got!.row.provenance }); }
    const out = await r.app.copyEfts(items);
    assert.equal(out.copied, true);
    assert.equal(r.copied.at(-1)!.split(/\n\n(?=\[)/).length, 2, JSON.stringify(r.copied.at(-1)));
    assert.ok(/\]\n[\s\S]*\n\n\[/.test(r.copied.at(-1)!));
  });
  void three;
  // Del and the menu act on the same rows. A pick that holds a row that cannot be deleted (a community copy, an in-game fit) deletes the others.
  test('L1: with a community copy among the checked rows the menu says Delete (2), is enabled, and hands the two deletable rows over; none deletable: disabled with the reason', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    const rows = r.app.tree()!.flatten().flatMap((f) => (f.node?.row ? [f.node] : []));
    assert.equal(rows.length >= 3, true);
    const nodes = rows.slice(0, 3);
    nodes[2]!.row = { ...nodes[2]!.row!, root: 'community' };          // the tree holds one row object per node: this one now reads as a community copy
    for (const n of nodes) r.app.togglePick(n.row!.id);
    const { menus, spies } = lib(r); menus.rowMenu(nodes[0]!.row!, anchor(r));
    const m = menuOf(r)!;
    assert.deepEqual(labels(m).at(-1), 'Delete (2)');
    assert.equal(disabled(m).includes('Delete (2)'), false);
    item(m, 'Delete (2)').click();
    assert.deepEqual(spies.deleted, [[nodes[0]!.row!.name, nodes[1]!.row!.name]]);
    r.app.clearPicks();
    menus.rowMenu(nodes[2]!.row!, anchor(r));
    assert.deepEqual(labels(menuOf(r)!).at(-1), 'Delete from the tree');
    assert.ok(disabled(menuOf(r)!).includes('Delete from the tree'));
    item(menuOf(r)!, 'Delete from the tree').dispatch('focus', { bubbles: false });
    assert.equal(tipOf(r), 'Community copies cannot be deleted here.');
    // several rows checked and none of them deletable: the label counts the rows checked, never "Delete (0)"
    r.app.clearPicks();
    for (const n of nodes) { n.row = { ...n.row!, root: 'community' }; r.app.togglePick(n.row.id); }
    menus.rowMenu(nodes[0]!.row!, anchor(r));
    const none = menuOf(r)!;
    assert.deepEqual(labels(none).at(-1), 'Delete (3)');
    assert.ok(disabled(none).includes('Delete (3)'), 'closed: nothing among them can be deleted');
    assert.equal(labels(none).some((l) => l === 'Delete (0)'), false);
    item(none, 'Delete (3)').dispatch('focus', { bubbles: false });
    assert.equal(tipOf(r), 'Community copies cannot be deleted here.');
  });
});

describe('13.1 entry points in the row menu', () => {
  test('without a shown character the menu has none of Fix, Downgrade, Convert', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus } = lib(r); menus.rowMenu(rw, anchor(r));
    assert.equal(labels(menuOf(r)!).some((l) => /^Fix|^Downgrade|^Convert/.test(l)), false);
  });
  test('with a character: Fix, Downgrade and Convert for them come after Move to folder…, before Delete; Fix and Downgrade open the fit and then their dialog', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus, spies } = lib(r, () => PILOT); menus.rowMenu(rw, anchor(r));
    const l = labels(menuOf(r)!);
    assert.deepEqual(l.slice(5), ['Move to folder…', 'Fix for Vela Nyx', 'Downgrade to what Vela Nyx can use', 'Convert for Vela Nyx…', 'Delete from the tree']);
    item(menuOf(r)!, 'Fix for Vela Nyx').click(); await until(() => spies.solver.length === 1);
    assert.equal(r.app.editorRow()?.id, rw.id, 'the fit was opened in the editor first');
    menus.rowMenu(rw, anchor(r)); item(menuOf(r)!, 'Downgrade to what Vela Nyx can use').click(); await until(() => spies.solver.length === 2);
    assert.deepEqual(spies.solver, ['refit', 'downgrade']);
  });
  test('Convert opens the batch dialog with this fit as the source', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const { menus, spies } = lib(r, () => PILOT); menus.rowMenu(rw, anchor(r));
    item(menuOf(r)!, 'Convert for Vela Nyx…').click(); await until(() => spies.batch.length === 1);
    assert.deepEqual(spies.batch, [{ label: 'Alpha Rifter', refs: [rw.id] }]);
  });
});

describe('13.1 Convert with several rows checked (coordinator ruling 2026-11-10)', () => {
  async function three(x: FmRig): Promise<LibraryRow[]> {
    await seedLocal(x, FIT_A, FIT_B, FIT_C);
    await x.app.expand('root:local'); await x.app.expand('folder:@unfiled'); await x.step('opened');
    const rows = x.app.tree()!.flatten().flatMap((f) => (f.node?.row ? [f.node.row] : []));
    assert.equal(rows.length >= 3, true);
    return rows.slice(0, 3);
  }
  test('one row: "Convert for {name}…"; three checked rows: "Convert (3) for {name}…"', async () => {
    r = await fmRig({ granted: [] }); const picked = await three(r);
    const { menus } = lib(r, () => PILOT);
    menus.rowMenu(picked[0]!, anchor(r));
    assert.deepEqual(labels(menuOf(r)!).filter((l) => l.startsWith('Convert')), ['Convert for Vela Nyx…']);
    for (const x of picked) r.app.togglePick(x.id);
    menus.rowMenu(picked[0]!, anchor(r));
    assert.deepEqual(labels(menuOf(r)!).filter((l) => l.startsWith('Convert')), ['Convert (3) for Vela Nyx…']);
  });
  test('Convert (3) opens the batch dialog with all three checked fits as sources', async () => {
    r = await fmRig({ granted: [] }); const picked = await three(r);
    for (const x of picked) r.app.togglePick(x.id);
    const { menus, spies } = lib(r, () => PILOT); menus.rowMenu(picked[1]!, anchor(r));
    item(menuOf(r)!, 'Convert (3) for Vela Nyx…').click(); await until(() => spies.batch.length === 1);
    assert.equal(spies.batch[0]!.label, 'Checked fits');
    assert.deepEqual([...spies.batch[0]!.refs].sort(), picked.map((x) => x.id).sort());
  });
  test('Fix and Downgrade stay single: one entry each, on the right-clicked row, with several rows checked', async () => {
    r = await fmRig({ granted: [] }); const picked = await three(r);
    for (const x of picked) r.app.togglePick(x.id);
    const { menus, spies } = lib(r, () => PILOT); menus.rowMenu(picked[1]!, anchor(r));
    const l = labels(menuOf(r)!);
    assert.equal(l.filter((x) => x.startsWith('Fix')).length, 1);
    assert.equal(l.filter((x) => x.startsWith('Downgrade')).length, 1);
    item(menuOf(r)!, 'Fix for Vela Nyx').click(); await until(() => spies.solver.length === 1);
    assert.equal(r.app.editorRow()?.id, picked[1]!.id);
  });
});

describe('MN-1 the real tree opens the menu', () => {
  test('a right click, the Menu key and Shift+F10 on a fit row open its menu; the menu has no AI element', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    const rowEl = row(r.root, /Alpha/);
    const ev = rowEl.dispatch('contextmenu', { clientX: 40, clientY: 50 });
    assert.equal(ev.defaultPrevented, true);
    assert.deepEqual(labels(menuOf(r)!).slice(0, 2), ['Copy EFT', 'Save EFT file']);
    (r.doc.activeElement as FakeNode).key('Escape');
    assert.equal(r.doc.activeElement, row(r.root, /Alpha/));
    row(r.root, /Alpha/).key('ContextMenu'); assert.ok(menuOf(r));
    (r.doc.activeElement as FakeNode).key('Escape');
    row(r.root, /Alpha/).key('F10', { shiftKey: true }); assert.ok(menuOf(r));
    const float = menuOf(r)!.closest('.fm-float')!;
    assert.ok(float.style.props.has('--x') && float.style.props.has('--y'), 'placed from the row');
    await r.step('menu open');
  });
});

describe('MN-1 the search results open the same row menu', () => {
  test('a right click, the Menu key and Shift+F10 on a local search-result row open its menu', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A);
    const box = searchBox(r.root); box.focus(); type(box, 'alpha'); await r.step('typing');
    const hit = () => byClass(r!.root, 'fm-srr').find((n) => /Alpha/.test(n.textContent))!;
    assert.ok(hit(), 'a result row');
    const ev = hit().dispatch('contextmenu', { clientX: 40, clientY: 50 });
    assert.equal(ev.defaultPrevented, true);
    assert.deepEqual(labels(menuOf(r)!).slice(0, 2), ['Copy EFT', 'Save EFT file']);
    (r.doc.activeElement as FakeNode).key('Escape');
    hit().key('ContextMenu'); assert.ok(menuOf(r), 'Menu key');
    (r.doc.activeElement as FakeNode).key('Escape');
    assert.equal(menuOf(r), undefined);
    hit().key('F10', { shiftKey: true }); assert.ok(menuOf(r), 'Shift+F10');
    const float = menuOf(r)!.closest('.fm-float')!;
    assert.ok(float.style.props.has('--x') && float.style.props.has('--y'), 'placed from the row');
  });
  test('a plain F10 opens nothing', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A);
    const box = searchBox(r.root); box.focus(); type(box, 'alpha'); await r.step('typing');
    byClass(r.root, 'fm-srr').find((n) => /Alpha/.test(n.textContent))!.key('F10');
    assert.equal(menuOf(r), undefined);
  });
});

describe('a menu stays inside the window (finding 2 of the owner-eye review)', () => {
  const proto = FakeNodeClass.prototype as unknown as { getBoundingClientRect(): unknown };
  const real = proto.getBoundingClientRect;
  afterEach(() => { proto.getBoundingClientRect = real; });
  const box = (left: number, top: number, w: number, h: number) => ({ x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h });
  test('near the bottom edge the menu opens upwards from the pointer and ends above the status line; near the right edge it is moved back in', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const status = r.doc.createElement('footer'); status.className = 'fm-status'; r.root.appendChild(status);
    proto.getBoundingClientRect = function (this: FakeNode) {
      if (this === (r!.root as unknown as FakeNode)) return box(0, 0, 1280, 800);
      if (this.classNames().includes('fm-status')) return box(0, 775, 1280, 25);
      if (this.classNames().includes('fm-float')) return box(0, 0, 230, 300);
      return box(0, 0, 0, 0);
    };
    const { menus } = lib(r); menus.rowMenu(rw, anchor(r), { x: 1200, y: 700 });
    const float = byClass(r.root, 'fm-float')[0]!;
    assert.equal(float.style.props.get('--y'), String(700 - 300), 'flipped up: it ends at the pointer');
    assert.equal(float.style.props.get('--x'), String(1280 - 4 - 230), 'moved back inside the right edge');
    menus.close();
    menus.rowMenu(rw, anchor(r), { x: 40, y: 300 });
    const f2 = byClass(r.root, 'fm-float')[0]!;
    assert.equal(f2.style.props.get('--y'), '300', 'room below: placed at the pointer');
    assert.equal(f2.style.props.get('--x'), '40');
  });
  test('a menu does not cover the disclaimer line either: the bottom edge is the top of the status line or of .fm-legal, whichever is higher', async () => {
    r = await fmRig({ granted: [] }); const rw = await localRow(r);
    const legal = byClass(r.root, 'fm-legal')[0]!;
    proto.getBoundingClientRect = function (this: FakeNode) {
      if (this === (r!.root as unknown as FakeNode)) return box(0, 0, 1280, 800);
      if (this === legal) return box(0, 770, 1280, 30);
      if (this.classNames().includes('fm-float')) return box(0, 0, 230, 300);
      return box(0, 0, 0, 0);
    };
    const { menus } = lib(r); menus.rowMenu(rw, anchor(r), { x: 40, y: 470 });
    const float = byClass(r.root, 'fm-float')[0]!;
    // Catches: the menu ending at the window edge (800) and covering the disclaimer, when it only stops above the status line.
    assert.equal(float.style.props.get('--y'), String(470 - 300), 'flipped up: 470 + 300 would end at 770, on the disclaimer');
  });
});
