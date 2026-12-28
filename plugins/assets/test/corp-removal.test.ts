// Corporation rows go with their reader. A host owner delete (the character left the vault) and the plugin's own second pass remove the
// reader's corporation rows in every holder table; a Privacy revoke of Characters wipes them with the rest of the owned data and keeps the local rows; "Clear its data"
// deletes only after the confirm and only that corporation; a character that moved to another corporation loses its rows of the old one. Virtual time, invented ids.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { corpRunners } from '../src/sync/corp-run.js';
import { createRemovalGuard, CHECK_INTERVAL_MS } from '../src/sync/characters.js';
import { clearCorporationData } from '../src/sync/corp-clear.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import {
  SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_DIVISIONS, SCOPE_CORP_JOBS, SCOPE_CORP_ORDERS, SCOPE_CORP_ROLES, SCOPE_CORP_WALLETS,
} from './fakes/esi.js';
import { CORP_A, CORP_B, MEMBER_B, READER_A, STANDBY_A, corpWorld } from './fixtures/corp.js';
import { T0, pressStart, testPack } from './helpers/rig.js';
import { hostOps } from './helpers/removal-world.js';

const ALL = [SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_ROLES, SCOPE_CORP_DIVISIONS, SCOPE_CORP_ORDERS, SCOPE_CORP_JOBS, SCOPE_CORP_WALLETS];
const FULL = ['Director', 'Accountant', 'Factory_Manager'];

// Both corporations are read: CORP_A by its first member, CORP_B by its only member (it holds no role, so only its link and roles exist).
interface Rig { h: FakeHost; store: Store; engine: Engine }
async function rig(): Promise<Rig> {
  const w = corpWorld();
  const ids = [READER_A, STANDBY_A, MEMBER_B];
  const h = fakeHost({ start: T0, characters: ids.map((id) => ({ id, name: `Test Pilot ${id}` })), esi: { pageSize: 2 } });
  for (const a of w.accounts) if (ids.includes(a.id)) h.esi.account(a.id, { scopes: ALL, corporationId: a.corporationId, roles: a.roles.includes('Director') ? FULL : a.roles, birthday: a.birthday });
  for (const c of w.corporations) h.esi.corporation(c.id, c);
  const store = await openStore(h.db);
  await pressStart(h);
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => testPack(), runners: corpRunners(), corporations: async () => true });
  return { h, store, engine };
}
async function synced(): Promise<Rig> {
  const r = await rig();
  await r.engine.start();
  for (let t = 0; t < 180_000; t += 1000) await r.h.clock.advance(1000);
  seedBlueprints(r.h.db.raw, READER_A, CORP_A);
  return r;
}
/** One corporation blueprint and one personal blueprint of the reader (invented ids). */
function seedBlueprints(raw: FakeHost['db']['raw'], owner: number, corp: number): void {
  const ins = raw.prepare('INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs) VALUES (?, ?, ?, ?, 999001, 1, \'Hangar\', 1, 10, 20, -1)');
  ins.run(owner, 'corp', corp, 8800001);
  ins.run(owner, 'char', owner, 8800002);
}
const n = (r: Rig, sql: string): number => Number((r.h.db.raw.prepare(`SELECT count(*) AS n FROM ${sql}`).get() as { n: number }).n);
/** The corporation's rows in every holder table (not the links, not the job rows). */
const corpRows = (r: Rig, corp: number): number =>
  n(r, `asset WHERE holder_kind = 'corp' AND holder_id = ${corp}`) + n(r, `item_name WHERE holder_id = ${corp} AND holder_id <> owner_char_id`)
  + n(r, `node_total WHERE holder_id = ${corp} AND holder_id <> owner_char_id`) + n(r, `market_order WHERE holder_id = ${corp} AND holder_id <> owner_char_id`)
  + n(r, `industry_job WHERE holder_id = ${corp} AND holder_id <> owner_char_id`) + n(r, `wallet WHERE holder_id = ${corp} AND holder_id <> owner_char_id`)
  + n(r, `corp_division WHERE corporation_id = ${corp}`) + n(r, `blueprint WHERE holder_kind = 'corp' AND holder_id = ${corp}`);
const jobRows = (r: Rig, corp: number): number => n(r, `sync_state WHERE kind LIKE 'corp\\_%' ESCAPE '\\' AND subject_id = ${corp}`);

test('the fixture reads: corporation rows exist and are owned by the reader', async () => {
  const r = await synced();
  assert.ok(corpRows(r, CORP_A) > 10, 'the corporation was read');
  assert.equal(n(r, `asset WHERE holder_kind = 'corp' AND owner_char_id <> ${READER_A}`), 0);
  assert.ok(jobRows(r, CORP_A) >= 5);
});

test('I30: the reader leaves the vault (host owner delete): its corporation rows are gone in every holder table, local rows stay', async () => {
  const r = await synced();
  r.h.db.raw.prepare(`INSERT INTO custom_price VALUES (34, 'item', 5, 1)`).run();
  await r.engine.stop();
  const personal = n(r, `asset WHERE holder_kind = 'char'`);
  r.h.db.deleteOwner(READER_A);
  assert.equal(corpRows(r, CORP_A), 0);
  assert.equal(n(r, `asset WHERE holder_kind = 'corp'`), 0);
  assert.equal(n(r, 'blueprint'), 0, 'the owner delete takes its blueprints');
  assert.equal(n(r, `sync_state WHERE owner_char_id = ${READER_A}`), 0);
  assert.equal(n(r, 'custom_price'), 1);
  assert.ok(personal >= 0);
});

test('I30 / 6.8: the plugin second pass deletes the absent reader\'s corporation rows after the grace time, and only those of the absent character', async () => {
  const r = await synced();
  await r.engine.stop();
  const before = corpRows(r, CORP_A);
  const guard = createRemovalGuard({ characters: r.h.characters, store: r.store, clock: r.h.clock });
  r.h.characters.set([{ id: STANDBY_A, name: 'x' }, { id: MEMBER_B, name: 'y' }]);
  assert.deepEqual((await guard.check()).hidden, [READER_A]);
  assert.equal(corpRows(r, CORP_A), before, 'hidden at once, nothing deleted yet');
  await r.h.clock.advance(CHECK_INTERVAL_MS + 1000);
  assert.deepEqual((await guard.check()).deleted, [READER_A]);
  assert.equal(corpRows(r, CORP_A), 0);
  assert.equal(n(r, `corp_link WHERE owner_char_id = ${READER_A}`), 0);
  assert.equal(n(r, `corp_link WHERE owner_char_id = ${STANDBY_A}`), 1, 'the standby keeps its link');
});

test('Privacy revoke of Characters (host wipe of the owned tables): corporation rows go, local rows stay', async () => {
  const r = await synced();
  await r.engine.stop();
  r.h.db.raw.prepare(`INSERT INTO custom_price VALUES (34, 'item', 5, 1)`).run();
  assert.ok(corpRows(r, CORP_A) > 0);
  hostOps(r.h.db).ownedWipe();
  assert.equal(corpRows(r, CORP_A), 0);
  for (const t of ['asset', 'asset_stage', 'value_point', 'corp_link', 'corp_division', 'wallet', 'market_order', 'industry_job', 'node_total', 'item_name', 'sync_state']) assert.equal(n(r, t), 0, t);
  assert.equal(n(r, 'custom_price'), 1);
});

test('Clear its data: nothing is deleted before the confirm, a refusal deletes nothing', async () => {
  const r = await synced();
  await r.engine.stop();
  const before = corpRows(r, CORP_A);
  let asked = 0;
  assert.equal(await clearCorporationData({ store: r.store, confirm: async () => { asked++; assert.equal(corpRows(r, CORP_A), before, 'rows still there while the dialog is open'); return false; } }, CORP_A), false);
  assert.equal(asked, 1);
  assert.equal(corpRows(r, CORP_A), before);
});

test('Clear its data: after the confirm only that corporation goes (rows and job rows), the personal rows, the other corporation and the links stay', async () => {
  const r = await synced();
  await r.engine.stop();
  // a second corporation's rows, by hand, owned by another character (CORP_B has no readable role in the fixture)
  r.h.db.raw.prepare(`INSERT INTO wallet (owner_char_id, holder_id, division, balance, as_of) VALUES (?, ?, 1, 5, ?)`).run(MEMBER_B, CORP_B, T0);
  r.h.db.raw.prepare(`INSERT INTO corp_division (owner_char_id, corporation_id, kind, division, name) VALUES (?, ?, 'hangar', 1, 'Other')`).run(MEMBER_B, CORP_B);
  const personal = n(r, `asset WHERE holder_kind = 'char'`), links = n(r, 'corp_link'), otherB = corpRows(r, CORP_B), roles = n(r, `sync_state WHERE kind = 'roles'`);
  assert.ok(corpRows(r, CORP_A) > 0 && jobRows(r, CORP_A) > 0);
  assert.equal(await clearCorporationData({ store: r.store, confirm: async () => true }, CORP_A), true);
  assert.equal(corpRows(r, CORP_A), 0);
  assert.equal(jobRows(r, CORP_A), 0, 'its job rows go too');
  assert.equal(corpRows(r, CORP_B), otherB);
  assert.equal(n(r, `asset WHERE holder_kind = 'char'`), personal);
  assert.equal(n(r, `blueprint WHERE holder_kind = 'char'`), 1, 'the personal blueprint stays');
  assert.equal(n(r, 'corp_link'), links);
  assert.equal(n(r, `sync_state WHERE kind = 'roles'`), roles);
});

test('Clear its data: the reader reads the corporation again at the next roles run', async () => {
  const r = await synced();
  assert.equal(await clearCorporationData({ store: r.store, confirm: async () => true, settle: () => r.engine.idle() }, CORP_A), true);
  assert.equal(corpRows(r, CORP_A), 0);
  for (let t = 0; t < 2 * 3_600_000 + 600_000; t += 5000) await r.h.clock.advance(5000);
  assert.ok(corpRows(r, CORP_A) > 10, 'read again');
});

test('a character that moved to another corporation loses its rows of the old one at the next reconcile', async () => {
  const r = await synced();
  await r.engine.stop();
  const before = corpRows(r, CORP_A);
  assert.ok(before > 0);
  // the link now names another corporation (what linkWrite does after char_public answered with a new corporation)
  r.h.db.raw.prepare('UPDATE corp_link SET corporation_id = ? WHERE owner_char_id = ?').run(CORP_B, READER_A);
  const { reconcileCorporations } = await import('../src/sync/corp-run.js');
  await reconcileCorporations({ store: r.store, clock: r.h.clock, events: r.engine.events, characters: [READER_A, STANDBY_A, MEMBER_B], job: { ownerCharId: READER_A, kind: 'roles', subjectId: READER_A } });
  assert.equal(n(r, `asset WHERE holder_kind = 'corp' AND holder_id = ${CORP_A} AND owner_char_id = ${READER_A}`), 0);
  assert.equal(n(r, `sync_state WHERE owner_char_id = ${READER_A} AND subject_id = ${CORP_A} AND kind LIKE 'corp\\_%' ESCAPE '\\'`), 0);
});
