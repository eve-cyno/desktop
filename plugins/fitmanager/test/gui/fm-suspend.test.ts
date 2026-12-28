// FM-suspend: the page is closed (the host suspends the plugin window) and opened again over the same storage and library: the open fit, the compare
// picks and the tree expansion come back as they were. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { FIT_A, FIT_B, FIT_C, byClass, centre, fmRig, offBoards, row, seedLocal, shared, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });

const cmpBtn = (x: FmRig) => byClass(x.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith(t('fm.cp.title')))!;

describe('FM-suspend', () => {
  test('a new page over the same storage opens the same fit, keeps the two compare picks and the expanded tree', async () => {
    const share = shared();
    const a = await fmRig({ share, granted: [] }); open.push(a);
    await seedLocal(a, FIT_A, FIT_B, FIT_C);
    await a.app.expand('root:local'); await a.app.expand('folder:@unfiled'); await a.step('opened');
    row(a.root, /Bravo/).focus(); row(a.root, /Bravo/).key('Enter'); await a.step('Bravo open');
    row(a.root, /Alpha/).focus(); row(a.root, /Alpha/).key(' ');
    row(a.root, /Charlie/).focus(); row(a.root, /Charlie/).key(' '); await a.step('two picks');
    assert.equal(a.app.state().picks.length, 2);
    a.app.stop();                                                   // the host closes the window; prefs were written as the user went on

    const b = await fmRig({ share, granted: [] }); open.push(b);
    await b.step('restored');
    // Catches: the window coming back empty (first-run pane or no fit) after a suspend.
    assert.equal(b.app.state().library.kind, 'ready');
    // Catches: the last open fit not restored or restored as another fit.
    assert.equal(b.app.editorRow()!.name, 'Bravo Rifter');
    assert.equal(centre(b.root).textContent.includes('Bravo Rifter'), true);
    // Catches: compare picks lost on a restart: the count on the button and the checks in the tree must both come back.
    assert.equal(b.app.state().picks.length, 2);
    assert.equal(byClass(cmpBtn(b), 'fm-n')[0]!.textContent, '2');
    assert.equal(cmpBtn(b).classNames().includes('is-pri'), true);
    assert.equal(row(b.root, /Alpha/).getAttribute('aria-checked'), 'true');
    assert.equal(row(b.root, /Charlie/).getAttribute('aria-checked'), 'true');
    assert.equal(row(b.root, /Bravo/).getAttribute('aria-checked'), 'false');
    // Catches: the tree collapsing so the user has to find the fit again.
    assert.equal(row(b.root, t('fm.tr.local')).getAttribute('aria-expanded'), 'true');
    assert.deepEqual(b.hostReads, []);
  });

  test('a pick whose fit was deleted before the restart is dropped, not shown as a ghost', async () => {
    const share = shared();
    const a = await fmRig({ share, granted: [] }); open.push(a);
    await seedLocal(a, FIT_A, FIT_B);
    await a.app.expand('root:local'); await a.app.expand('folder:@unfiled'); await a.step('opened');
    row(a.root, /Alpha/).focus(); row(a.root, /Alpha/).key(' '); row(a.root, /Bravo/).focus(); row(a.root, /Bravo/).key(' '); await a.step('picks');
    const gone = a.app.state().picks[0]!, kept = a.app.state().picks[1]!;
    await a.app.deleteRows([gone]); a.app.stop();
    const b = await fmRig({ share, granted: [] }); open.push(b);
    await b.step('restored');
    // Catches: a pick that points at a deleted fit surviving the restart (Compare would open a column that cannot load).
    assert.deepEqual(b.app.state().picks, [kept]);
    assert.equal(cmpBtn(b).hasAttribute('disabled'), false, 'one pick: Compare is plain, not primary');
    assert.equal(cmpBtn(b).classNames().includes('is-pri'), false);
  });
});
