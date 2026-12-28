// FM-import-file: a doctrine file of 40 fits is opened inside a click and imported into Alliance under a label; the collection carries the "not live" mark (
// Re-import); importing the same designs again links them; Re-import of a changed file shows the diff and Apply ends it. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { btn, byClass, byName, dialogOf, eftFixture, fmRig, offBoards, row, type, type FmRig, until } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const LABEL = 'Northwind Compact';
/** The Import dialog, Open file inside a click (the host grants one dialog per gesture), then the preview. */
async function openFile(x: FmRig, text: string): Promise<void> {
  x.files.queueOpen(text);
  await x.files.click(async () => { btn(dialogOf(x.root)!, t('fm.im.1.act.openFile')).click(); });
  await until(() => x.app.state().importDialog.kind === 'preview'); await x.step('IM-8');
}
async function importAs(x: FmRig, kind: 1 | 2, label: string | null): Promise<void> {
  byClass(dialogOf(x.root)!, 'fm-seg')[0]!.querySelectorAll('input')[kind]!.dispatch('change');
  if (label !== null) type(dialogOf(x.root)!.querySelector('input[maxlength="60"]')!, label);
  btn(dialogOf(x.root)!, t('fm.im.9.act.import')).click();
  await until(() => x.app.state().importDialog.kind === 'closed'); await x.step('IM-12');
}

describe('FM-import-file', () => {
  test('40 fits into Alliance under a label: IM-8 counts, IM-12 toast, one collection, LB-11 on it with Re-import', async () => {
    r = await fmRig({ granted: [] });
    btn(r.root, t('fm.shell.import')).click(); await r.step('IM-1');
    await openFile(r, eftFixture('doctrine-40.eft'));
    // Catches: the file read loses fits (40 blocks must give 40) or the doctrine grouping.
    const plan = r.app.state().importDialog.plan!;
    assert.equal(plan.fits.length, 40);
    assert.equal(r.app.state().importDialog.summary, plan.summary);
    // Catches: Import enabled with no label (Alliance needs a name).
    byClass(dialogOf(r.root)!, 'fm-seg')[0]!.querySelectorAll('input')[1]!.dispatch('change');
    assert.equal(btn(dialogOf(r.root)!, t('fm.im.9.act.import')).hasAttribute('disabled'), true);
    await importAs(r, 1, LABEL);
    assert.equal(byClass(r.root, 'fm-toast')[0]!.textContent.includes(t('fm.im.12', { n: 40, place: LABEL })), true);
    // Catches: the fits landing in the wrong root (Alliance, not Local) or outside a collection.
    assert.equal(r.app.state().fits, 40);
    await r.app.expand('root:alliance'); await r.step('Alliance open');
    const coll = row(r.root, LABEL);
    assert.equal(coll.getAttribute('data-kind'), 'collection');
    coll.focus(); await r.step('LB-11');
    // Catches: the "Not live" mark missing from imported corporation and alliance fits, so they pass for readable in-game fits.
    const tip = byClass(coll, 'fm-tip')[0]!;
    assert.equal(tip.textContent.includes(t('fm.lb.11.tip')), true);
    assert.equal(btn(tip, t('fm.lb.11.act.reimport')) !== undefined, true);
    assert.deepEqual(r.hostReads, []);
  });

  test('the same file imported again into Local is linked, not copied', async () => {
    r = await fmRig({ granted: [] });
    btn(r.root, t('fm.shell.import')).click(); await r.step('IM-1');
    await openFile(r, eftFixture('doctrine-40.eft')); await importAs(r, 2, null);
    assert.equal(r.app.state().fits, 40);
    btn(r.root, t('fm.shell.import')).click(); await r.step('IM-1 again');
    await openFile(r, eftFixture('doctrine-40.eft'));
    // Catches: the preview not counting designs the library already holds (the second sentence of the preview).
    assert.equal(r.app.state().importDialog.plan!.alreadyInLibrary, 40);
    assert.equal(dialogOf(r.root)!.textContent.includes(t('fm.im.8.linked', { k: 40 })), true);
    await importAs(r, 2, null);
    // Catches: duplicates copied (80 rows) instead of linked.
    assert.equal(r.app.state().fits, 40);
    assert.equal(byClass(r.root, 'fm-toast')[0]!.textContent.includes(t('fm.im.12', { n: 40, place: t('fm.im.9.local') })), true);
  });

  test('Re-import from the LB-11 tip: the changed file gives the IM-11 diff; Apply ends it', async () => {
    r = await fmRig({ granted: [] });
    btn(r.root, t('fm.shell.import')).click(); await r.step('IM-1');
    await openFile(r, eftFixture('doctrine-40.eft')); await importAs(r, 1, LABEL);
    await r.app.expand('root:alliance'); await r.step('Alliance open');
    const coll = row(r.root, LABEL); coll.focus();
    btn(byClass(coll, 'fm-tip')[0]!, t('fm.lb.11.act.reimport')).click(); await r.step('Re-import dialog');
    await openFile(r, eftFixture('doctrine-40-reimport.eft'));
    await until(() => r!.app.state().importDialog.kind === 'diff'); await r.step('IM-11');
    // Catches: the diff counting by position instead of by block name (2 removed, 4 added, 3 changed, 35 unchanged for this file).
    const d = r.app.state().importDialog.diff!;
    assert.deepEqual([d.added, d.removed, d.changed, d.unchanged], [4, 2, 3, 35]);
    assert.equal(d.message, t('fm.im.11', { collection: LABEL, added: 4, removed: 2, changed: 3, unchanged: 35 }));
    assert.equal(byName(dialogOf(r.root)!, t('fm.im.11.act.apply')).length > 0, true);
    btn(dialogOf(r.root)!, t('fm.im.11.act.apply')).click();
    await until(() => r!.app.state().importDialog.kind === 'done'); await r.step('applied');
    assert.equal(r.app.state().importDialog.kind, 'done');
  });
});
