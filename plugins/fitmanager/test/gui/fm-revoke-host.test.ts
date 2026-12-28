// FM-revoke, host store variant: a Characters revoke makes the host delete the owned rows (cached in-game lists, overlays, origins, as-of times)
// and keep the NULL-owner library. The page torn down by the revoke reopens without the characters namespace: the library is there, My characters
// shows the not-granted notice, there is no first-run pane and no stand-in line (this is not the development stand-in), and a draft made from a gone in-game fit shows the "source gone" line.
// The host's own owner delete is not in the fake store, so the plugin's backstop deletes the owned rows at the start of the page that opens without the
// characters namespace (purgeAbsentOwners); this test goes through that path and does not delete anything itself. (In the app the host's delete runs first.)
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { createHostStore } from '../../src/store/hoststore.js';
import { CHARS } from '../fakes.js';
import { createFakeHostStore } from '../fakehoststore.js';
import { FIT_A, FIT_B, FIT_C, byClass, fmRig, offBoards, row, seedLocal, shared, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });

describe('FM-revoke (host store)', () => {
  test('after the revoke the library is there, My characters shows LB-3, no LB-1 and no ST-3; the in-game lists are gone from the store', async () => {
    const host = createFakeHostStore();
    const openStore = async () => { const s = createHostStore({ db: host.db }); await s.open(); return s; };
    const a = await fmRig({ share: shared(), openStore }); open.push(a);
    await seedLocal(a, FIT_A, FIT_B, FIT_C);
    for (const c of CHARS) await a.app.refreshCharacter(c.id);
    await a.app.expand('root:characters'); await a.step('library of three, in-game lists read');
    const ownedBefore = (await host.tables()).fits!.filter((r) => r.owner !== null).length;
    assert.ok(ownedBefore >= CHARS.length, `the ESI read must have stored owned lists (${ownedBefore})`);
    assert.equal(a.app.state().backend, 'host');
    a.app.stop();

    // Revoke: the page that opens next has no characters namespace; its start purges what the gone characters owned.
    const b = await fmRig({ share: shared(), granted: null, openStore, esi: 'none' }); open.push(b);
    await b.step('after the revoke');
    // Catches: a revoke that wipes the NULL-owner library (the host store keeps it), or the first-run pane showing over a kept library.
    assert.equal(b.app.state().library.kind, 'ready');
    assert.equal(b.app.state().fits, 3);
    assert.equal(byClass(b.root, 'fm-empty').filter((e) => e.querySelector('h3')?.textContent === t('fm.lb.empty.title')).length, 0);
    // Catches: the not-granted notice missing (the person would see "No characters yet" and be sent to add one instead of to Settings > Privacy).
    assert.equal(b.app.state().characters.kind, 'notGranted');
    assert.equal(byClass(b.root, 'fm-tree-pane')[0]!.textContent.includes(t('fm.lb.3')), true);
    assert.equal(b.rec.of('esi', 'get').length, 0, 'no ESI read without the characters namespace');
    // Catches: the stand-in line on the host store (it names the development stand-in).
    assert.equal(byClass(b.root, 'fm-status').map((f) => f.textContent).join('|').includes(t('fm.st.3')), false);
    await b.app.expand('root:local'); await b.app.expand('folder:@unfiled'); await b.step('Local open');
    for (const n of ['Alpha', 'Bravo', 'Charlie']) assert.ok(row(b.root, new RegExp(n)));
    // Catches: owned rows (fits, bodies, index, overlays, origins, as-of times) that survive the revoke, or a purge that takes the NULL-owner library with it.
    const after = await host.tables();
    for (const [table, recs] of Object.entries(after)) for (const r of recs) assert.equal(r.owner === null || r.owner === undefined, true, `${table} still holds an owned row`);
    assert.equal(after.fits!.length, 3, 'the three Local fits stay');
    assert.equal(after.bodies!.length, 3); assert.equal(after.fits_index!.length, 3);
    const reader = await openStore();
    assert.equal((await reader.counts()).root.characters, 0, 'no count of an in-game fit');
    for (const c of CHARS) assert.equal(await reader.asOf!(c.id), null, 'the as-of time went with the list');
    assert.deepEqual(b.hostReads, []);
  });
});
