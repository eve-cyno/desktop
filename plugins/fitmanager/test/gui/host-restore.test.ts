// Host store backup and restore through the app (API 1.13.0): the click calls db.backup / db.restore, a restore reloads the library state (counts, tree,
// "Restored {n} fits") and the schema is checked again; characters that are gone are left out. The fake host store holds the "file" (test/fakehoststore.ts).
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { createHostStore } from '../../src/store/hoststore.js';
import { createFakeHostStore } from '../fakehoststore.js';
import { FIT_A, FIT_B, FIT_C, fmRig, offBoards, seedLocal, shared, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });

describe('host store: backup and restore through the app', () => {
  test('back up, lose a fit, restore: the count and the tree follow the file, one db.backup and one db.restore, the schema is checked again', async () => {
    const host = createFakeHostStore();
    const openStore = async () => { const s = createHostStore({ db: host.db }); await s.open(); return s; };
    const a = await fmRig({ share: shared(), openStore }); open.push(a);
    await seedLocal(a, FIT_A, FIT_B, FIT_C);
    assert.equal(a.app.state().backend, 'host'); assert.equal(a.app.state().fits, 3);
    const session = await a.app.backup();
    assert.equal(session.kind, 'one');
    assert.equal(await session.next(), 'done');
    assert.equal(host.calls.backup, 1);
    // Catches: a delete after the backup that the restore does not undo, or a count that keeps the pre-restore number.
    const ids = (await host.store.rows({ limit: 10 })).rows.map((r) => r.id);
    await a.app.deleteRows([ids[0]!]); await a.settle();
    assert.equal(a.app.state().fits, 2);
    const migrates = host.calls.migrate;
    assert.equal(await a.app.restore(), 'done'); await a.settle();
    assert.equal(host.calls.restore, 1);
    assert.equal(a.app.state().fits, 3);
    assert.ok(host.calls.migrate > migrates, 'the schema was checked again after the swap');
    assert.deepEqual((await host.store.rows({ limit: 10 })).rows.map((r) => r.id).sort(), [...ids].sort());
  });

  test('a closed restore dialog changes nothing and the app answers cancelled', async () => {
    const host = createFakeHostStore();
    const openStore = async () => { const s = createHostStore({ db: host.db }); await s.open(); return s; };
    const a = await fmRig({ share: shared(), openStore }); open.push(a);
    await seedLocal(a, FIT_A);
    await (await a.app.backup()).next();
    await seedLocal(a, FIT_B);
    host.cancelDialogs(true);
    assert.equal(await a.app.restore(), 'cancelled');
    assert.equal(a.app.state().fits, 2);
  });
});
