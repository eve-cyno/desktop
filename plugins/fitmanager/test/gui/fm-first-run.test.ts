// FM-first-run: a library with nothing in it shows the first-run pane; Paste fit opens the import dialog; the first fit leaves the empty state. The whole walk runs with
// no AI Chat; the services port is present and never called: every step is scanned for AI text and the trap on globalThis.eveCyno must stay unread.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { btn, byClass, byRole, centre, dialogOf, fmRig, offBoards, searchBox, type, type FmRig, until } from '../rig.js';
import { RIFTER } from './shellrig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

describe('FM-first-run', () => {
  test('LB-1 in the editor place with its actions; Paste fit opens IM-1; a pasted fit imports and the empty state goes', async () => {
    r = await fmRig({ granted: [] });
    await r.step('first run');
    // Catches: the window opening on a blank or half-drawn pane when the library holds nothing.
    assert.equal(r.app.state().library.kind, 'empty');
    const empty = byClass(centre(r.root), 'fm-empty')[0]!;
    assert.equal(empty.querySelector('h3')!.textContent, t('fm.lb.empty.title'));
    assert.deepEqual(byClass(empty, 'fm-acts')[0]!.children.map((b) => b.textContent), [t('fm.lb.empty.act.paste'), t('fm.lb.empty.act.open'), t('fm.lb.empty.act.search'), t('fm.mn.10.new'), t('fm.ed.1.act.pick')]);
    // Catches: the no-character notice missing when the host grants no character (the first-run user has none).
    assert.match(byClass(r.root, 'fm-tree-pane')[0]!.textContent, new RegExp(t('fm.lb.4').slice(0, 20)));

    btn(r.root, t('fm.lb.empty.act.paste')).click();
    await r.step('IM-1');
    // Catches: Paste fit doing nothing, or opening a dialog with another title than fm.im.1.
    assert.equal(dialogOf(r.root)!.getAttribute('aria-label'), t('fm.im.1.title'));
    assert.equal(btn(r.root, t('fm.im.1.act.read')).hasAttribute('disabled'), true);
    type(r.root.querySelector('textarea')!, RIFTER);
    btn(r.root, t('fm.im.1.act.read')).click();
    await until(() => r!.app.state().importDialog.kind === 'preview'); await r.step('IM-8');
    // Local needs no collection name; Corporation, the default, does.
    byClass(dialogOf(r.root)!, 'fm-seg')[0]!.querySelectorAll('input')[2]!.dispatch('change');
    btn(dialogOf(r.root)!, t('fm.im.9.act.import')).click();
    await until(() => r!.app.state().fits === 1); await r.step('imported');
    // Catches: the first-run pane staying after the library has its first fit.
    assert.equal(r.app.state().library.kind, 'ready');
    assert.equal(byClass(centre(r.root), 'fm-empty').filter((e) => e.querySelector('h3')?.textContent === t('fm.lb.empty.title')).length, 0);
    assert.equal(dialogOf(r.root), undefined);
    assert.equal(byRole(r.root, 'treeitem').length > 0, true);
  });

  test('Search community (LB-1) moves focus to the search box; the AI-off counter stays zero', async () => {
    r = await fmRig({ granted: [] });
    btn(r.root, t('fm.lb.empty.act.search')).click(); await r.step('search focus');
    // Catches: the action leaving focus on the button, so `/` typing goes nowhere.
    assert.equal(r.doc.activeElement, searchBox(r.root));
    // Catches: any code path reaching for the AI namespaces (24.6: the service handlers are never invoked).
    assert.deepEqual(r.hostReads, []);
    assert.ok(r.scans.length >= 1);
  });
});
