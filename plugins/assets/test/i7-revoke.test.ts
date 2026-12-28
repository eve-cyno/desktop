// The user revokes Assets' access to every character. The host wipes the owned tables (keep none: every
// row of every owner) and the page reloads with no character. Every owned table is empty and the service answers as for no character; the local rows
// (saved filters, saved scopes, custom prices, place names, UI state) stay, and the sync report's index map (owned) goes with them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNED_TABLES } from '../src/store/schema.js';
import { Q20_KEY } from '../src/sync/q20.js';
import { makeDom } from './fakes/dom.js';
import {
  A, B, LOCAL_SEED, ask, advance, bootPage, hostOps, localSnapshot, ownedLeft, q20Ids, rowsOf, seedLocal, syncedWorld,
} from './helpers/removal-world.js';


test('I7: revoke: every owned row goes; saved filters, saved scopes, custom prices, place names and UI state stay; the service answers for nobody', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  seedLocal(s.h);
  await advance(s.h, 5000);
  for (const id of [A, B]) assert.ok(Object.keys(ownedLeft(s.h, id)).length >= 5, `precondition: ${id} is synced`);
  assert.deepEqual(q20Ids(s.h), [A, B], 'precondition: the Q20 summary holds both');
  const local = localSnapshot(s.h, [Q20_KEY]);
  s.h.characters.set([]);
  hostOps(s.h.db).ownedWipe(); // keep none: the host deletes every row of every owned table
  s.app.stop();
  const dom = makeDom();
  s.app = await bootPage(s.h, dom, s.workers);
  await advance(s.h, 30_000);
  assert.equal(s.app.screen(), 'no-characters');
  for (const t of OWNED_TABLES) assert.equal(rowsOf(s.h, t).length, 0, `${t} is empty`);
  assert.deepEqual(localSnapshot(s.h, [Q20_KEY]), local, 'every local row stays');
  assert.equal(rowsOf(s.h, 'saved_filter', `WHERE id = ${LOCAL_SEED.filterId}`).length, 1);
  assert.equal(rowsOf(s.h, 'saved_scope', `WHERE id = ${LOCAL_SEED.scopeId}`).length, 1);
  assert.equal(rowsOf(s.h, 'custom_price', `WHERE type_id = ${LOCAL_SEED.customType}`).length, 1);
  assert.equal(rowsOf(s.h, 'place_name', `WHERE location_id = ${LOCAL_SEED.placeId}`).length, 1);
  assert.deepEqual(q20Ids(s.h), [], 'the Q20 summary holds no id (the guard drops the ids it still names)');
  assert.deepEqual(await ask(s, 'status'), { ready: false, characters: 0, complete: false, asOf: null });
  const owned = await ask(s, 'owned', { typeIds: [34, 35] });
  assert.equal(owned.characters, 0);
  assert.deepEqual(owned.items, []);
  const worth = await ask(s, 'worth', { by: 'owner' });
  assert.equal(worth.characters, 0);
  assert.equal(worth.total, null);
  assert.deepEqual(worth.owners ?? [], []);
  s.app.stop();
});
