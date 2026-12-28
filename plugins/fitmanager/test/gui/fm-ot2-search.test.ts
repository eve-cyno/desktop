// Board owner-test-2, section C, on the real shell and app: the delete confirmation of a search is in the page (the scrim stands under the
// window root, not in the pane the search layer takes out of the page), Delete works from the picks and from the focused row, x ends the search, picks have no cap
// and Compare is off above 4 with the reason in a status line. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { FIT_A, FIT_B, FIT_C, btn, byClass, byName, byRole, fmRig, nameOfRow, offBoards, searchBox, seedLocal, treeItems, type, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const rows = (x: FmRig): FakeNode[] => byClass(x.root, 'fm-srr').filter((n) => n.getAttribute('role') === 'option' && byClass(n, 'fm-cb').length > 0);
const cmpBtn = (x: FmRig): FakeNode => byClass(x.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith(t('fm.cp.title')))!;
const header = (x: FmRig): FakeNode => byClass(x.root, 'fm-ph').find((n) => n.textContent.startsWith(t('fm.sr.results')))!;
const search = async (x: FmRig, q = 'rifter'): Promise<FakeNode> => { const box = searchBox(x.root); box.focus(); type(box, q); await x.step('typing'); return box; };
const statusTexts = (x: FmRig): string[] => byClass(x.root, 'fm-status').map((n) => n.textContent);

describe('owner test 2: search, pick and delete', () => {
  test('search rows carry a check box and aria-checked; the cb click and Space pick; the header shows Delete {n}; the list is multiselectable', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    await search(r);
    assert.equal(rows(r).length, 3);
    assert.equal(byRole(r.root, 'listbox')[0]!.getAttribute('aria-multiselectable'), 'true');
    for (const row of rows(r)) { assert.equal(row.getAttribute('aria-checked'), 'false'); assert.equal(row.children[0]!.classNames().includes('fm-cb'), true); }
    assert.equal(byName(header(r), /^Delete \d+$/, 'button').length, 0);
    byClass(rows(r)[0]!, 'fm-cb')[0]!.click(); await r.step('pick');
    assert.equal(rows(r)[0]!.getAttribute('aria-checked'), 'true');
    assert.equal(r.app.state().picks.length, 1);
    assert.equal(byName(header(r), /^Delete \d+$/, 'button')[0]!.textContent, 'Delete 1');
    const shown = r.app.editorRow()?.id;
    rows(r)[1]!.focus(); rows(r)[1]!.key(' '); await r.step('space');
    assert.equal(rows(r)[1]!.getAttribute('aria-checked'), 'true');
    assert.equal(byName(header(r), /^Delete \d+$/, 'button')[0]!.textContent, 'Delete 2');
    // a click on the row (not the check box) still opens the fit
    assert.equal(r.app.editorRow()?.id, shown, 'neither the check box nor Space opens a fit');
    rows(r).find((n) => !n.textContent.includes(r!.app.editorRow()!.name))!.click(); await r.step('open');
    assert.notEqual(r.app.editorRow()?.id, shown, 'a click on the row opens it');
  });

  test('Delete while searching: the confirmation is in the page under the window root and works end to end; Esc brings the focus back to the search row', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    await search(r);
    // Catches: the scrim in the tree pane, which the search layer takes out of the page (the dialog showed only after Esc).
    byClass(rows(r)[0]!, 'fm-cb')[0]!.click(); byClass(rows(r)[1]!, 'fm-cb')[0]!.click(); await r.step('picks');
    assert.equal(treeItems(r.root).length, 0, 'the tree pane is out of the page while searching');
    rows(r)[1]!.focus(); rows(r)[1]!.key('Delete'); await r.step('Delete key');
    const scrim = byClass(r.root, 'fm-scrim')[0]!;
    assert.ok(scrim, 'the scrim is in the page');
    assert.equal(scrim.parentNode, r.root, 'the scrim stands directly under the window root and covers the whole window');
    const dlg = byRole(scrim, 'alertdialog')[0]!;
    assert.equal(dlg.getAttribute('aria-label'), 'Delete 2 fits?');
    assert.equal(r.doc.activeElement, btn(dlg, t('fm.lb.23.act.cancel')));
    dlg.key('Escape'); await r.step('Esc');
    assert.equal(byClass(r.root, 'fm-scrim').length, 0);
    assert.equal(r.app.state().fits, 3, 'Esc deletes nothing');
    assert.equal(rows(r).includes(r.doc.activeElement as FakeNode), true, `the focus is back on a search row, not lost: ${(r.doc.activeElement as FakeNode | null)?.tagName} ${(r.doc.activeElement as FakeNode | null)?.className} in page ${r.root.contains(r.doc.activeElement as FakeNode)}`);
    // the header button asks the same question; Delete 2 fits removes them
    byName(header(r), 'Delete 2', 'button')[0]!.click(); await r.step('button');
    btn(byRole(r.root, 'alertdialog')[0]!, 'Delete 2 fits').click(); await r.step('deleted');
    assert.equal(r.app.state().fits, 1);
    assert.deepEqual(r.app.state().picks, []);
    assert.equal(byClass(r.root, 'fm-scrim').length, 0);
  });

  test('picks made in the tree and out of sight of the results are not deleted from search (owner-eye review, High)', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    for (const row of treeItems(r.root).filter((n) => /Rifter · /.test(nameOfRow(n)))) byClass(row, 'fm-cb')[0]!.click();
    await r.step('three picks in the tree');
    assert.equal(r.app.state().picks.length, 3);
    await search(r, 'zzzzqq');
    // Catches: the search header offering "Delete 3" for fits the result list does not show (the user could delete fits they cannot see).
    assert.equal(byName(header(r), /^Delete \d+$/, 'button').length, 0);
  });

  test('Delete on a row with no picks asks about that row', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B); await r.step('seeded');
    await search(r);
    rows(r)[0]!.focus(); rows(r)[0]!.key('Delete'); await r.step('Delete key');
    assert.equal(byRole(byClass(r.root, 'fm-scrim')[0]!, 'alertdialog')[0]!.getAttribute('aria-label'), 'Delete 1 fit?');
    byRole(r.root, 'alertdialog')[0]!.key('Escape');
    assert.equal(r.app.state().fits, 2);
  });

  test('x (Close search) ends the search like emptying the box, and the focus goes into the tree', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B); await r.step('seeded');
    const box = await search(r);
    const x = byName(header(r), t('fm.sr.close'), 'button')[0]!;
    assert.ok(x, 'the close button is next to the ? button');
    assert.equal(x.textContent, '×');
    assert.deepEqual(byClass(header(r), 'fm-acts')[0]!.children.map((b) => b.getAttribute('aria-label') ?? b.textContent), [t('fm.sr.syntax'), t('fm.sr.close')]);
    x.click(); await r.step('close');
    assert.equal(box.value, '');
    assert.equal(r.app.state().search.view.state, 'idle');
    assert.equal(byClass(r.root, 'fm-sr').length, 0, 'the results are gone');
    assert.equal(treeItems(r.root).length > 0, true, 'the tree is back');
    const at = r.doc.activeElement as FakeNode;
    assert.equal(at.closest('.fm-tree-pane')?.getAttribute('aria-label'), t('fm.lb.pane'), 'the focus is in the tree pane');
  });

  test('picks have no cap: 20 picked, Compare is disabled with the reason in a status line, Delete counts the deletable ones', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    const ids = Array.from({ length: 17 }, (_, i) => `ghost${i}`);
    r.app.pickMany(ids); await r.step('many');
    for (const row of treeItems(r.root)) void row;
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    for (const row of treeItems(r.root).filter((n) => /Rifter · /.test(nameOfRow(n)))) byClass(row, 'fm-cb')[0]!.click();
    await r.step('picked');
    assert.equal(r.app.state().picks.length, 20);
    assert.equal(cmpBtn(r).hasAttribute('disabled'), true, 'Compare is off above 4');
    assert.equal(byClass(cmpBtn(r), 'fm-n')[0]!.textContent, '20');
    assert.equal(cmpBtn(r).classNames().includes('is-pri'), false);
    assert.equal(statusTexts(r).includes('Compare holds up to 4 fits. 20 picked.'), true, statusTexts(r).join(' | '));
    const line = byClass(r.root, 'fm-status').find((n) => n.textContent.startsWith('Compare holds'))!;
    assert.equal(line.getAttribute('role'), 'status');
    assert.equal(byClass(line, 'fm-dot').length, 0);
    // 3 deletable picks in the library: the header says so
    assert.equal(byName(byClass(r.root, 'fm-ph')[0]!, /^Delete \d+$/, 'button')[0]!.textContent, 'Delete 3');
    // back to 3 picks: Compare is on again and the line is gone
    r.app.clearPicks(); await r.step('cleared');
    r.app.pickMany(['a', 'b', 'c']); await r.step('three');
    assert.equal(cmpBtn(r).hasAttribute('disabled'), false);
    assert.equal(statusTexts(r).some((s) => s.startsWith('Compare holds')), false);
  });
});

describe('owner test 3, U3: Shift-click range under search', () => {
  const shift = { shiftKey: true } as const;
  const checked = (x: FmRig): boolean[] => rows(x).map((n) => n.getAttribute('aria-checked') === 'true');
  test('check box on result 1, Shift-click on result 3 picks 1 to 3 with one pickMany; the editor does not change; the picks stay after a re-render', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    await search(r);
    const shown = r.app.editorRow()?.id;
    let calls = 0; const orig = r.app.pickMany; r.app.pickMany = (ids) => { calls += 1; orig.call(r!.app, ids); };
    byClass(rows(r)[0]!, 'fm-cb')[0]!.click(); await r.step('pick 1');
    rows(r)[2]!.dispatch('click', shift); await r.step('shift');
    assert.deepEqual(checked(r), [true, true, true]);
    assert.equal(r.app.state().picks.length, 3);
    assert.equal(calls, 1);
    assert.equal(r.app.editorRow()?.id, shown, 'Shift-click does not open a fit');
    await r.step('settle'); await r.step('settle again');
    assert.deepEqual(checked(r), [true, true, true], 'nothing deselects by itself (only Esc/clear does)');
  });
  test('Shift-click on the check box of result 3 picks the range, like the tree', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    await search(r);
    byClass(rows(r)[0]!, 'fm-cb')[0]!.click(); await r.step('pick 1');
    byClass(rows(r)[2]!, 'fm-cb')[0]!.dispatch('click', shift); await r.step('shift on the box');
    assert.deepEqual(checked(r), [true, true, true]);
  });
  test('a backwards range from the new anchor', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    await search(r);
    byClass(rows(r)[2]!, 'fm-cb')[0]!.click(); await r.step('pick 3');
    rows(r)[0]!.dispatch('click', shift); await r.step('shift up');
    assert.deepEqual(checked(r), [true, true, true]);
    byClass(rows(r)[1]!, 'fm-cb')[0]!.click(); await r.step('untick 2');   // not the anchor any more: toggling off keeps the old anchor
    assert.deepEqual(checked(r), [true, false, true]);
  });
  test('a Shift-click with no anchor picks that one row', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    await search(r);
    rows(r)[1]!.dispatch('click', shift); await r.step('shift');
    assert.deepEqual(checked(r), [false, true, false]);
  });
  test('a pick made in the tree and not among the results is not an anchor', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    const treeRow = treeItems(r.root).find((n) => /Alpha Rifter/.test(nameOfRow(n)))!;
    byClass(treeRow, 'fm-cb')[0]!.click(); await r.step('tree pick');
    await search(r, 'Charlie');
    assert.equal(rows(r).length, 1);
    rows(r)[0]!.dispatch('click', shift); await r.step('shift');
    assert.equal(r.app.state().picks.length, 2, 'the tree pick stays, the result row is added alone');
    assert.deepEqual(checked(r), [true]);
  });
  test('Shift-mousedown on a result row is default-prevented, a plain mousedown is not; Delete acts on the range', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    await search(r);
    assert.equal(rows(r)[1]!.dispatch('mousedown', shift).defaultPrevented, true);
    assert.equal(rows(r)[1]!.dispatch('mousedown', {}).defaultPrevented, false);
    byClass(rows(r)[0]!, 'fm-cb')[0]!.click(); rows(r)[2]!.dispatch('click', shift); await r.step('range');
    byName(header(r), 'Delete 3', 'button')[0]!.click(); await r.step('delete');
    assert.equal(byRole(r.root, 'alertdialog')[0]!.getAttribute('aria-label'), 'Delete 3 fits?');
  });
  test('a click without Shift still opens the fit', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    await search(r);
    const shown = r.app.editorRow()?.id;
    rows(r).find((n) => !n.textContent.includes(r!.app.editorRow()!.name))!.click(); await r.step('open');
    assert.notEqual(r.app.editorRow()?.id, shown);
    assert.equal(r.app.state().picks.length, 0);
  });
});
