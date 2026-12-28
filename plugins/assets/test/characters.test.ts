import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemovalGuard, CHECK_INTERVAL_MS } from '../src/sync/characters.js';
import { FakeCharacters } from './fakes/characters.js';
import { FakeClock } from './fakes/clock.js';
import { OWNER, openFresh, seedSync } from './store-util.js';
import type { FakeDb } from './fakes/db.js';
import { OWNED_TABLES, LOCAL_TABLES } from '../src/store/schema.js';

// Defence in depth for a character the host no longer lists: hidden at once, deleted at the next check at least 10 minutes later, local rows kept.
const B = 9002;
const MIN = 60_000;
const count = (db: FakeDb, t: string, owner?: number) =>
  (db.raw.prepare(owner === undefined ? `SELECT COUNT(*) c FROM ${t}` : `SELECT COUNT(*) c FROM ${t} WHERE owner_char_id = ?`).get(...(owner === undefined ? [] : [owner])) as { c: number }).c;

async function setup(chars = [{ id: OWNER, name: 'A' }, { id: B, name: 'B' }]) {
  const { db, store } = await openFresh();
  seedSync(db, OWNER, OWNER); seedSync(db, B, B);
  for (const o of [OWNER, B]) {
    db.raw.prepare(`INSERT INTO asset VALUES (?, 'char', ?, 1, 34, 5, 60003760, 'station', 'Hangar', 0, 0, NULL, 1, 'station', 0)`).run(o, o);
    db.raw.prepare(`INSERT INTO owner_ref VALUES (?, 'ref', 'char', ?)`).run(o, o);
  }
  db.raw.prepare(`INSERT INTO custom_price VALUES (34, 'item', 5, 1)`).run();
  const characters = new FakeCharacters(chars);
  const clock = new FakeClock(1_000_000);
  const hides: number[][] = [];
  const guard = createRemovalGuard({ characters, store, clock, onHide: (ids: number[]) => hides.push(ids) });
  return { db, store, characters, clock, guard, hides };
}

test('all owners present: nothing hidden, nothing deleted', async () => {
  const { db, guard } = await setup();
  const r = await guard.check();
  assert.deepEqual(r, { hidden: [], deleted: [] });
  assert.equal(guard.isHidden(B), false);
  assert.equal(count(db, 'asset'), 2);
});

test('an absent owner is hidden at once and its rows stay', async () => {
  const { db, characters, guard, hides } = await setup();
  characters.set([{ id: OWNER, name: 'A' }]);
  const r = await guard.check();
  assert.deepEqual(r.hidden, [B]);
  assert.deepEqual(r.deleted, []);
  assert.equal(guard.isHidden(B), true);
  assert.equal(guard.isHidden(OWNER), false);
  assert.deepEqual([...guard.hiddenOwners()], [B]);
  assert.deepEqual(hides, [[B]]);
  assert.equal(count(db, 'asset', B), 1);
});

test('a second check less than 10 minutes later deletes nothing', async () => {
  const { db, characters, clock, guard } = await setup();
  characters.set([{ id: OWNER, name: 'A' }]);
  await guard.check();
  clock.jump(CHECK_INTERVAL_MS - 1);
  const r = await guard.check();
  assert.deepEqual(r.deleted, []);
  assert.equal(count(db, 'asset', B), 1);
});

test('still absent at a check 10 minutes later: every owned table is cleared for that owner, the other owner and local tables stay', async () => {
  const { db, characters, clock, guard } = await setup();
  characters.set([{ id: OWNER, name: 'A' }]);
  await guard.check();
  clock.jump(CHECK_INTERVAL_MS);
  const r = await guard.check();
  assert.deepEqual(r.deleted, [B]);
  for (const t of OWNED_TABLES) assert.equal(count(db, t, B), 0, t);
  assert.equal(count(db, 'asset', OWNER), 1);
  assert.equal(count(db, 'sync_state', OWNER), 1);
  assert.equal(count(db, 'custom_price'), 1);
  assert.ok(LOCAL_TABLES.includes('custom_price'));
  assert.ok(db.writes.some((w) => w.name === 'owner.delete'));
  assert.equal(guard.isHidden(B), false, 'nothing left to hide');
});

test('a transient empty list hides everyone but deletes nothing once the list returns', async () => {
  const { db, characters, clock, guard } = await setup();
  characters.set([]);
  const r1 = await guard.check();
  assert.deepEqual(r1.hidden.sort(), [OWNER, B].sort());
  characters.set([{ id: OWNER, name: 'A' }, { id: B, name: 'B' }]);
  clock.jump(CHECK_INTERVAL_MS);
  const r2 = await guard.check();
  assert.deepEqual(r2, { hidden: [], deleted: [] });
  assert.equal(guard.isHidden(B), false);
  assert.equal(count(db, 'asset'), 2);
});

test('a character that comes back resets the wait: absence must be consecutive', async () => {
  const { db, characters, clock, guard } = await setup();
  characters.set([{ id: OWNER, name: 'A' }]);
  await guard.check();
  clock.jump(6 * MIN);
  characters.set([{ id: OWNER, name: 'A' }, { id: B, name: 'B' }]);
  await guard.check();
  clock.jump(6 * MIN);
  characters.set([{ id: OWNER, name: 'A' }]);
  const r = await guard.check(); // first absence again, 12 min after the first one
  assert.deepEqual(r.deleted, []);
  assert.equal(count(db, 'asset', B), 1);
});

test('a rejected characters.list() changes nothing, deletes nothing', async () => {
  const { db, characters, clock, guard } = await setup();
  characters.set([{ id: OWNER, name: 'A' }]);
  await guard.check();
  clock.jump(CHECK_INTERVAL_MS);
  characters.list = async () => { throw new Error('host busy'); };
  const r = await guard.check();
  assert.deepEqual(r, { hidden: [], deleted: [] });
  assert.equal(guard.isHidden(B), true);
  assert.equal(count(db, 'asset', B), 1);
});

test('a failed delete keeps the owner hidden and retries at the next check', async () => {
  const { db, characters, clock, guard } = await setup();
  characters.set([{ id: OWNER, name: 'A' }]);
  await guard.check();
  clock.jump(CHECK_INTERVAL_MS);
  db.failNext({ match: 'owner.delete', code: 'unavailable' });
  const r1 = await guard.check();
  assert.deepEqual(r1.deleted, []);
  assert.equal(count(db, 'asset', B), 1);
  assert.equal(guard.isHidden(B), true);
  const r2 = await guard.check();
  assert.deepEqual(r2.deleted, [B]);
  assert.equal(count(db, 'asset', B), 0);
});

test('start() checks at once and then every 10 minutes; stop() ends the timer', async () => {
  const { characters, clock, guard } = await setup();
  characters.set([{ id: OWNER, name: 'A' }]);
  await guard.start();
  assert.equal(guard.isHidden(B), true);
  assert.equal(clock.pending, 1);
  await clock.advance(CHECK_INTERVAL_MS);
  assert.equal(guard.isHidden(B), false, 'deleted at the second check');
  guard.stop();
  assert.equal(clock.pending, 0);
});

test('F4 I3: the owners are the union over every owned table: rows written late (names, structures) after the owner delete leave no orphan', async () => {
  const { db, store } = await openFresh();
  const characters = new FakeCharacters([{ id: OWNER, name: 'A' }]);
  const clock = new FakeClock(1_000_000);
  // the owner has no sync_state and no asset row any more, only rows a late names / structures upsert wrote
  db.raw.prepare(`INSERT INTO item_name VALUES (?, 1, 2, 'x', 5)`).run(B);
  db.raw.prepare(`INSERT INTO entity_name VALUES (?, 3, 'station', 'y', 5)`).run(B);
  db.raw.prepare(`INSERT INTO structure VALUES (?, 4, 'ok', 'z', 1, 2, 5, 6)`).run(B);
  const guard = createRemovalGuard({ characters, store, clock });
  const r1 = await guard.check();
  assert.deepEqual(r1.hidden, [B]);
  clock.jump(CHECK_INTERVAL_MS);
  const r2 = await guard.check();
  assert.deepEqual(r2.deleted, [B]);
  for (const t of OWNED_TABLES) assert.equal(count(db, t, B), 0, t);
  // and a row that arrives after the delete is found by the next checks and deleted again
  db.raw.prepare(`INSERT INTO item_name VALUES (?, 1, 2, 'late', 5)`).run(B);
  assert.deepEqual((await guard.check()).hidden, [B]);
  clock.jump(CHECK_INTERVAL_MS);
  assert.deepEqual((await guard.check()).deleted, [B]);
  assert.equal(count(db, 'item_name', B), 0);
});

test('F4 I4: extraOwners are owners too (a local summary of a character the tables no longer know); onDelete follows the owner.delete write', async () => {
  const { characters, store, clock } = await setup();
  const hides: number[][] = [], deletes: number[][] = [];
  const guard = createRemovalGuard({
    characters, store, clock, extraOwners: () => [7777], onHide: (ids) => hides.push(ids), onDelete: (ids) => deletes.push(ids),
  });
  characters.set([{ id: OWNER, name: 'A' }, { id: B, name: 'B' }]);
  assert.deepEqual((await guard.check()).hidden, [7777]);
  assert.deepEqual(hides, [[7777]]);
  assert.deepEqual(deletes, []);
  clock.jump(CHECK_INTERVAL_MS);
  assert.deepEqual((await guard.check()).deleted, [7777]);
  assert.deepEqual(deletes, [[7777]]);
});

test('an unknown owner that appears in the list is not touched (a new character gets rows at the next sync)', async () => {
  const { db, characters, guard } = await setup();
  characters.set([{ id: OWNER, name: 'A' }, { id: B, name: 'B' }, { id: 9003, name: 'C' }]);
  const r = await guard.check();
  assert.deepEqual(r, { hidden: [], deleted: [] });
  assert.equal(count(db, 'sync_state'), 2);
});
