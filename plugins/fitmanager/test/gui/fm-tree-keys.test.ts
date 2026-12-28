// FM-tree-keys: the tree pattern keys on the real shell and app; Space checks two fits; Compare opens; Escape clears the checks.
// Real keydown events at the focused row only. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { FIT_A, FIT_B, FIT_C, btn, byClass, byRole, centre, fmRig, nameOfRow, offBoards, row, seedLocal, treeItems, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const focused = (x: FmRig): FakeNode => x.doc.activeElement as FakeNode;
const press = async (x: FmRig, key: string, init = {}): Promise<void> => { focused(x).key(key, init); await x.step(`key ${key}`); };
const names = (x: FmRig): string[] => treeItems(x.root).map(nameOfRow);
const cmpBtn = (x: FmRig): FakeNode => byClass(x.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith(t('fm.cp.title')))!;

describe('FM-tree-keys', () => {
  test('arrows walk, Right opens and enters, Left leaves, Home and End jump; exactly one row is in the tab order', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C); await r.step('seeded');
    row(r.root, t('fm.tr.local')).focus();
    await press(r, 'ArrowRight');                                         // opens Local
    // Catches: ArrowRight on a closed node not expanding it (the user would have to find the mouse).
    assert.equal(row(r.root, t('fm.tr.local')).getAttribute('aria-expanded'), 'true');
    await press(r, 'ArrowRight');                                         // enters the first child (Drafts)
    assert.equal(nameOfRow(focused(r)), t('fm.tr.drafts'));
    await press(r, 'ArrowDown');                                          // Unfiled
    assert.equal(nameOfRow(focused(r)), t('fm.tr.unfiled'));
    await press(r, 'ArrowRight');                                         // the folder opens
    await press(r, 'ArrowRight');                                         // first fit
    assert.equal(nameOfRow(focused(r)).startsWith('Rifter · '), true);
    // Catches: two rows tabbable at once (roving tabindex broken) or none.
    assert.equal(treeItems(r.root).filter((n) => n.getAttribute('tabindex') === '0').length, 1);
    assert.equal(focused(r).getAttribute('tabindex'), '0');
    await press(r, 'End'); assert.equal(focused(r), treeItems(r.root).at(-1));
    await press(r, 'Home'); assert.equal(focused(r), treeItems(r.root)[0]);
    await press(r, 'ArrowDown'); assert.equal(focused(r), treeItems(r.root)[1]);
    await press(r, 'ArrowUp'); assert.equal(focused(r), treeItems(r.root)[0]);
    // Left on an open root closes it.
    row(r.root, t('fm.tr.local')).focus(); await press(r, 'ArrowLeft');
    assert.equal(row(r.root, t('fm.tr.local')).getAttribute('aria-expanded'), 'false');
    assert.deepEqual(r.hostReads, []);
  });

  test('Space checks two fits, the Compare button gets the count and turns primary, clicking it opens Compare; Escape clears the checks', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    const a = row(r.root, /Alpha/); a.focus();
    await press(r, ' ');
    // Catches: Space on a fit toggling nothing, or moving focus away (the next Space would then check another row).
    assert.equal(row(r.root, /Alpha/).getAttribute('aria-checked'), 'true');
    assert.equal(focused(r), row(r.root, /Alpha/));
    assert.equal(cmpBtn(r).classNames().includes('is-pri'), false);
    assert.equal(byClass(cmpBtn(r), 'fm-n')[0]!.textContent, '1');
    row(r.root, /Charlie/).focus(); await press(r, ' ');
    assert.equal(byClass(cmpBtn(r), 'fm-n')[0]!.textContent, '2');
    assert.equal(cmpBtn(r).classNames().includes('is-pri'), true);
    assert.equal(row(r.root, /Bravo/).getAttribute('aria-checked'), 'false');
    cmpBtn(r).click(); await r.step('Compare');
    // Catches: Compare opening on the wrong fits or not at all.
    assert.equal(byClass(r.root, 'fm-cmp').length, 1);
    assert.equal(centre(r.root).getAttribute('aria-label'), t('fm.cp.title'));
    const heads = byClass(centre(r.root), 'fm-cmp')[0]!.textContent;
    assert.match(heads, /Alpha Rifter/); assert.match(heads, /Charlie Rifter/); assert.doesNotMatch(heads, /Bravo/);
    // Escape in the tree clears the checks.
    row(r.root, /Alpha/).focus(); await press(r, 'Escape');
    assert.equal(r.app.state().picks.length, 0);
    assert.equal(row(r.root, /Alpha/).getAttribute('aria-checked'), 'false');
    assert.equal(cmpBtn(r).hasAttribute('disabled'), true);
  });

  test('Enter opens a fit in the editor; type-ahead jumps to the next name; * opens the siblings', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    row(r.root, /Alpha/).focus();
    await press(r, 'c');
    // Catches: type-ahead stuck on the first row or jumping to a row that does not start with the letter.
    assert.match(nameOfRow(focused(r)), /Charlie/);
    await press(r, 'Enter');
    // Catches: Enter on a fit toggling the check box instead of opening it.
    assert.equal(r.app.state().focus, 'editor');
    assert.equal(r.app.editorRow()!.name, 'Charlie Rifter');
    assert.equal(r.app.state().picks.length, 0);
    row(r.root, t('fm.tr.local')).focus(); await press(r, '*');
    assert.equal(row(r.root, t('fm.tr.community')).getAttribute('aria-expanded'), 'true');
  });

  test('Delete on two checked fits asks first (LB-23); confirming removes them and clears the checks and Compare', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B, FIT_C);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    row(r.root, /Alpha/).focus(); await press(r, ' '); row(r.root, /Bravo/).focus(); await press(r, ' ');
    assert.equal(cmpBtn(r).classNames().includes('is-pri'), true);
    await press(r, 'Delete');
    const dlg = byRole(r.root, 'alertdialog')[0]!;
    // Catches: Delete removing fits without asking, or asking about another number of fits.
    assert.equal(dlg.textContent.includes(t('fm.lb.del.body', { n: 2, place: t('fm.tr.local') })), true);
    assert.equal(dlg.getAttribute('aria-label'), t('fm.lb.del.title', { n: 2 }));
    assert.equal(r.app.state().fits, 3);
    btn(dlg, t('fm.lb.del.act', { n: 2 })).click(); await r.step('deleted');
    assert.equal(r.app.state().fits, 1);
    assert.deepEqual(treeItems(r.root).map(nameOfRow).filter((n) => /Rifter · /.test(n)), ['Rifter · Charlie Rifter']);
    // Catches: the picks of deleted fits staying (Compare stays primary and would open columns that cannot load).
    assert.deepEqual(r.app.state().picks, []);
    assert.equal(cmpBtn(r).hasAttribute('disabled'), true);
  });
});
