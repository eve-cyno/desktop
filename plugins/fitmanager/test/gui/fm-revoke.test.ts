// FM-revoke (stand-in variant only): the host wipes the whole partition on a Characters revoke (IndexedDB and storage are wiped). The page
// that opens afterwards has no characters namespace (the not-granted notice on My characters), an empty library (the first-run pane with its restore line) and the stand-in line; Restore library brings back what a
// backup of the old session holds. The host-store variant (library kept) is in fm-revoke-host.test.ts. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { FIT_A, FIT_B, FIT_C, btn, byClass, byRole, centre, fmRig, offBoards, row, seedLocal, shared, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });

describe('FM-revoke (stand-in)', () => {
  test('after the revoke the page opens on LB-1 with LB-3 on My characters and ST-3; Restore library brings the backed-up fits back', async () => {
    const s1 = shared();
    const a = await fmRig({ share: s1 }); open.push(a);
    await seedLocal(a, FIT_A, FIT_B, FIT_C); await a.step('library of three');
    // The user backs up before revoking: the stand-in writes chunk files and the index last.
    const session = await a.app.backup();
    while (session.done < session.total) assert.notEqual(await session.next(), 'cancelled');
    const files = s1.sf.saved.map((f) => f.text);
    assert.ok(files.length >= 2, 'at least one chunk and the index');
    a.app.stop();

    // Revoke: the partition is wiped (fresh IndexedDB, fresh storage) and the plugin starts without the characters namespace.
    const s2 = shared(); s2.sf.opens.push(files.at(-1)!, ...files.slice(0, -1));
    const b = await fmRig({ share: s2, granted: null }); open.push(b);
    await b.step('after the revoke');
    // Catches: the stand-in keeping rows after a wipe, or the first-run pane missing (the user would see an empty tree with no way forward).
    assert.equal(b.app.state().library.kind, 'empty');
    const empty = byClass(centre(b.root), 'fm-empty')[0]!;
    assert.equal(empty.querySelector('h3')!.textContent, t('fm.lb.empty.title'));
    assert.equal(empty.textContent.includes(t('fm.lb.empty.restore')), true);
    // Catches: the not-granted notice missing (a person who revoked Characters would see "No characters yet" and be sent to add one instead of to Settings > Privacy).
    assert.equal(b.app.state().characters.kind, 'notGranted');
    assert.equal(byClass(b.root, 'fm-tree-pane')[0]!.textContent.includes(t('fm.lb.3')), true);
    assert.equal(b.rec.of('esi', 'get').length, 0, 'no ESI read without the characters namespace');
    // The stand-in line stays: this is the development stand-in.
    assert.deepEqual(byClass(b.root, 'fm-status').map((f) => f.children[1]!.textContent).includes(t('fm.st.3')), true);

    btn(b.root, t('fm.lb.empty.act.restore')).click(); await b.step('EX-6');
    const dlg = byRole(b.root, 'alertdialog')[0]!;
    assert.equal(dlg.getAttribute('aria-label'), t('fm.ex.6.title'));
    btn(dlg, t('fm.ex.6.act.restore')).click(); await b.step('restored');
    // Catches: Restore reading nothing, or reading the index but dropping chunks (all three fits must be back and visible).
    assert.equal(b.app.state().fits, 3);
    assert.equal(b.app.state().library.kind, 'ready');
    await b.app.expand('root:local'); await b.app.expand('folder:@unfiled'); await b.step('Local open');
    for (const n of ['Alpha', 'Bravo', 'Charlie']) assert.ok(row(b.root, new RegExp(n)));
    assert.equal(byClass(b.root, 'fm-empty').filter((e) => e.querySelector('h3')?.textContent === t('fm.lb.empty.title')).length, 0);
    assert.deepEqual(b.hostReads, []);
  });
});
