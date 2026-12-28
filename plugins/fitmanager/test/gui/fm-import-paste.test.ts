// FM-import-paste: Ctrl+V outside a text field opens Import with the clipboard text; Read shows the counts; Import adds the fits to Local; pasting
// the same text again links instead of copying. No AI Chat; services present, never called; every step is scanned.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { btn, byClass, dialogOf, fmRig, nameOfRow, offBoards, treeItems, type FmRig, until } from '../rig.js';
import { RIFTER } from './shellrig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const THREE = [RIFTER, ['[Rifter, Second Rifter]', 'Small Armor Repairer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n'),
  ['[Rifter, With a bad line]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', 'Totally Unknown Module', '', '', ''].join('\n')].join('\n\n');
const SECOND = ['[Rifter, Second Rifter]', 'Small Armor Repairer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
const local = (x: FmRig) => byClass(x.root, 'fm-pane').find((p) => p.classNames().includes('fm-tree-pane'))!;

async function pasteAndRead(x: FmRig, text: string): Promise<void> {
  x.root.dispatch('paste', { clipboardData: { getData: () => text } });
  await x.step('IM-1 with the clipboard text');
  assert.equal(dialogOf(x.root)!.querySelector('textarea')!.value, text);
  btn(dialogOf(x.root)!, t('fm.im.1.act.read')).click();
  await until(() => x.app.state().importDialog.kind === 'preview'); await x.step('IM-8');
}
const intoLocal = async (x: FmRig): Promise<void> => {
  byClass(dialogOf(x.root)!, 'fm-seg')[0]!.querySelectorAll('input')[2]!.dispatch('change');
  btn(dialogOf(x.root)!, t('fm.im.9.act.import')).click();
  await until(() => x.app.state().importDialog.kind === 'closed'); await x.step('IM-12');
};

describe('FM-import-paste', () => {
  test('Ctrl+V opens Import with the text; IM-8 counts the fits and the unread line; Import fills Local; IM-12 says so', async () => {
    r = await fmRig({ granted: [] });
    await pasteAndRead(r, THREE);
    // Catches: the summary counting blocks wrongly, or the unread line of the third fit being dropped silently (summary and badge).
    const plan = r.app.state().importDialog.plan!;
    assert.equal(plan.fits.length, 3);
    assert.equal(byClass(dialogOf(r.root)!, 'fm-bdg').length, 1);
    assert.equal(byClass(dialogOf(r.root)!, 'fm-bdg')[0]!.textContent.includes(t('fm.im.8.unread.one', { n: 1 })), true);
    await intoLocal(r);
    // Catches: the toast naming the wrong count or place, or the fits not reaching the library.
    assert.equal(r.app.state().fits, 3);
    assert.equal(byClass(r.root, 'fm-toast')[0]!.textContent.includes(t('fm.im.12', { n: 3, place: t('fm.im.9.local') })), true);
    // The tree shows them under Local once opened.
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('tree');
    assert.deepEqual(treeItems(local(r)).map(nameOfRow).filter((n) => /Rifter · /.test(n)).sort(), ['Rifter · Second Rifter', 'Rifter · Rifter Test', 'Rifter · With a bad line'].sort());
    assert.deepEqual(r.hostReads, []);
  });

  test('an import selects the imported fit and reveals it in the tree (owner test 2, E9)', async () => {
    r = await fmRig({ granted: [] });
    await pasteAndRead(r, RIFTER); await intoLocal(r);
    await until(() => r!.app.editorRow() !== null && treeItems(r!.root).some((n) => r!.doc.activeElement === n));
    const id = r.app.editorRow()!.id;
    // Catches: the imported fit staying unselected so the player has to search Local for it.
    assert.equal((await r.app.loadFit(id))!.row.name, 'Rifter Test');
    assert.equal(nameOfRow(r.doc.activeElement as FakeNode), 'Rifter · Rifter Test', 'the tree row of the imported fit has the focus');
  });

  test('review 4: the reveal of an import opens the drawer and the library panel (a narrow window closed both when the fit opened)', async () => {
    r = await fmRig({ granted: [] });
    r.root.clientWidth = 400;                                      // the very narrow layout (panel tabs, drawer)
    await pasteAndRead(r, RIFTER); await intoLocal(r);
    await until(() => r!.app.editorRow() !== null && treeItems(r!.root).some((n) => r!.doc.activeElement === n));
    // Catches: the row being focused while the pane is display:none (below 900px the drawer is closed, below 560px the editor panel is shown), so the focus goes nowhere.
    assert.equal(r.root.getAttribute('data-panel'), 'library');
    assert.equal(local(r).getAttribute('data-open'), 'true');
  });

  test('a wide window keeps the editor panel after an import reveal (the FMR-ring walk resizes the window afterwards)', async () => {
    r = await fmRig({ granted: [] });
    r.root.clientWidth = 1280;
    await pasteAndRead(r, RIFTER); await intoLocal(r);
    await until(() => r!.app.editorRow() !== null && treeItems(r!.root).some((n) => r!.doc.activeElement === n));
    // Catches: the reveal switching to the library panel on a wide window, so a later resize below 560px showed the library and hid the editor (ring 0 px at 540x420).
    assert.equal(r.root.getAttribute('data-panel'), 'editor');
  });

  test('review 3: importing a fit that is already in the library selects the existing row', async () => {
    r = await fmRig({ granted: [] });
    await pasteAndRead(r, RIFTER); await intoLocal(r);
    await until(() => r!.app.editorRow() !== null);
    const first = r.app.editorRow()!.id;
    await pasteAndRead(r, SECOND); await intoLocal(r);
    await until(() => r!.app.editorRow()?.name === 'Second Rifter');
    await r.app.settled();
    // Catches: a linked entry leaving the editor and the tree where they were, because the run named no row to show.
    await pasteAndRead(r, RIFTER); await intoLocal(r);
    await until(() => r!.app.editorRow()?.id === first);
    assert.equal(r.app.state().fits, 2, 'nothing was copied');
  });

  test('pasting the same text again says the fits are already there (linked) and adds none', async () => {
    r = await fmRig({ granted: [] });
    await pasteAndRead(r, THREE); await intoLocal(r);
    await pasteAndRead(r, THREE);
    // Catches: duplicates copied into the library on a second import (linked note: "duplicates linked").
    assert.equal(r.app.state().importDialog.plan!.alreadyInLibrary, 3);
    assert.equal(dialogOf(r.root)!.textContent.includes(t('fm.im.8.linked', { k: 3 })), true);
    await intoLocal(r);
    assert.equal(r.app.state().fits, 3);
  });

  test('Ctrl+V inside a text field does not open Import; text that is not a fit gets IM-7 and keeps the text', async () => {
    r = await fmRig({ granted: [] });
    const box = r.root.querySelector('input[type="search"]')!;
    box.focus(); box.dispatch('paste', { clipboardData: { getData: () => RIFTER } }); await r.step('paste into search');
    // Catches: the window hijacking a paste meant for the search box.
    assert.equal(dialogOf(r.root), undefined);
    r.root.dispatch('paste', { clipboardData: { getData: () => 'Gila with two launchers' } }); await r.step('IM-1');
    btn(dialogOf(r.root)!, t('fm.im.1.act.read')).click(); await until(() => byClass(r!.root, 'fm-msg').length > 0); await r.step('IM-7');
    // Catches: a failed read clearing the box, so a typo costs the whole paste.
    assert.equal(byClass(dialogOf(r.root)!, 'fm-msg')[0]!.textContent, t('fm.im.7'));
    assert.equal(dialogOf(r.root)!.querySelector('textarea')!.value, 'Gila with two launchers');
    assert.equal(r.app.state().fits, 0);
  });
});
