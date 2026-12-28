// The 0.1.0 rule: a profile written by Fit manager 0.1.0 opens with the newer code, which only adds JSON, never changes DDL or a migration version.
// The profile here: a store at schema version 3 with fits, bodies, an overlay, an origin and a run and an EMPTY proposals table; `ui:v1` without `dockPinned`; no `asks:v1`.
// All data is synthetic (no real character id or name). The `ui:v1` dock case is included.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetRecord } from './fakedom.js';
import { createHostStore } from '../src/store/hoststore.js';
import { MIGRATIONS } from '../src/store/schema.js';
import { clean, ownerOf, type Proposal } from '../src/logic/proposals.js';
import { PREFS_KEY } from '../src/app/prefs.js';
import { createFakeHostStore } from './fakehoststore.js';
import { byClass, fmRig, shared, type FmRig } from './rig.js';
import { body, draftFromEsi, fit, localEntry, plainDraft } from './storefixtures.js';
import { CHARS, fakeServices, fixture } from './fakes.js';
import type { DbStatement, DbValue } from '@eve-cyno/plugin-api';
import type { Run } from '../src/logic/model.js';

beforeEach(() => resetRecord());
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });

const PILOT = CHARS[0]!.id;
/** The keys ui:v1 had in 0.1.0 and the one added later. Anything else written is a leak. */
const UI_KEYS = ['lastFit', 'expanded', 'picks', 'lastCharacter', 'damagePattern'];
const UI_KEYS_L7 = [...UI_KEYS, 'dockPinned'];

async function userVersion(host: ReturnType<typeof createFakeHostStore>): Promise<number> {
  const r = await host.fake.query({ sql: 'PRAGMA user_version' });
  return Number(r.rows[0]![0]);
}
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** The 0.1.0 schema, frozen from git tag desktop-v0.1.0 (test/fixtures/schema-0.1.0.json): it does not follow today's schema.ts. */
const FROZEN = fixture<{ schemaVersion: number; migrations: Array<{ version: number; statements: string[]; owned: Array<{ table: string; column: string }> }> }>('schema-0.1.0.json');
async function masterSql(host: ReturnType<typeof createFakeHostStore>): Promise<Record<string, string>> {
  const r = await host.fake.query({ sql: "SELECT name AS k, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'fits_fts_%'" });
  return Object.fromEntries(r.rows.map((x) => [String(x[0]), squash(String(x[1]))]));
}

/**
 * A 0.1.0 profile built without today's store code: the database is migrated with the FROZEN 0.1.0 migrations and the rows are inserted raw through host.db, in the column
 * layout the 0.1.0 store wrote. The proposals table exists since v1 and was never written.
 */
async function profile010() {
  const host = createFakeHostStore();
  for (const m of FROZEN.migrations) await host.db.migrate({ version: m.version, statements: m.statements, owned: m.owned });
  const local = [localEntry('Local one'), localEntry('Local two'), plainDraft()];
  const fromGame = draftFromEsi(PILOT, 501);
  const entries = [...local, fromGame.entry];
  const j = (v: unknown): string => JSON.stringify(v) as string;
  const st = (sql: string, params: Record<string, DbValue>): DbStatement => ({ sql, params });
  const statements: DbStatement[] = [
    ...entries.flatMap((e) => [
      st('INSERT INTO fits (id, owner, hash, ref_key, design_key, root, owner_key, folder_id, collection_id, kind, name, sort_name, doctrine, data) VALUES (:id, NULL, :hash, :rk, :dk, :root, :ok, NULL, NULL, :kind, :name, :sn, NULL, :data)', { id: e.row.id, hash: e.row.hash, rk: `local/${e.row.id}`, dk: e.row.designKey, root: e.row.root, ok: e.row.ownerKey, kind: e.row.kind, name: e.row.name, sn: e.row.name.toLowerCase(), data: j(e.row) }),
      st('INSERT INTO bodies (id, owner, data) VALUES (:id, NULL, :data)', { id: e.row.id, data: j(e.body) }),
      st('INSERT INTO fits_fts (id, owner, names, text) VALUES (:id, NULL, :names, :text)', { id: e.row.id, names: '[]', text: e.row.name.toLowerCase() }),
    ]),
    st('INSERT INTO origins (id, owner, data) VALUES (:id, :o, :data)', { id: fromGame.origin.id, o: PILOT, data: j(fromGame.origin) }),
    st('INSERT INTO esi_overlay (key, owner, data) VALUES (:k, :o, :data)', { k: `esi/${PILOT}/h-1/Name`, o: PILOT, data: j({ key: `esi/${PILOT}/h-1/Name`, tags: ['t'], folderId: null }) }),
    st('INSERT INTO folders (id, data) VALUES (:id, :data)', { id: 'fo1', data: j({ id: 'fo1', parentId: null, name: 'Conversion results 2026-11-01' }) }),
    st('INSERT INTO runs (id, owner, data) VALUES (:id, :o, :data)', { id: 'run-1', o: PILOT, data: j({ id: 'run-1', jobId: 'job-1', characterId: PILOT, folderId: 'fo1', refs: [], hulls: [587], policy: { baseline: 'flown', allowT2toT1: true, allowRigChanges: false }, read: [] } as Run) }),
  ];
  await host.db.write({ statements });
  return { host, ids: entries.map((e) => e.row.id).sort() };
}
const kept = (t: Awaited<ReturnType<ReturnType<typeof createFakeHostStore>['tables']>>) => JSON.stringify({ origins: t.origins, esi_overlay: t.esi_overlay, folders: t.folders, runs: t.runs, proposals: t.proposals });
const stored = (t: Awaited<ReturnType<ReturnType<typeof createFakeHostStore>['tables']>>) =>
  JSON.stringify({ fits: t.fits, bodies: t.bodies, fits_index: t.fits_index, origins: t.origins, esi_overlay: t.esi_overlay, folders: t.folders, runs: t.runs, collections: t.collections, proposals: t.proposals });

describe('0.1.0 profile opens with the L7 code', () => {
  test('the frozen 0.1.0 database is version 3 with the 0.1.0 DDL; today\'s schema.ts is the same list (L7 adds no DDL); the new store code migrates it without changing a row, the DDL or the version', async () => {
    const { host } = await profile010();
    assert.equal(FROZEN.schemaVersion, 3);
    assert.equal(await userVersion(host), FROZEN.schemaVersion, 'user_version is the 0.1.0 value');
    const master = await masterSql(host);
    for (const m of FROZEN.migrations) for (const st of m.statements) {
      const name = /^CREATE (?:UNIQUE )?(?:VIRTUAL )?(?:TABLE|INDEX) (\w+)/.exec(st)![1]!;
      assert.equal(master[name], squash(st), `${name} is the 0.1.0 DDL`);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(MIGRATIONS)), FROZEN.migrations, 'today\'s migrations equal the 0.1.0 ones: no DDL change, no new version');
    const before = stored(await host.tables());
    assert.deepEqual((await host.tables()).proposals, [], 'empty in every 0.1.0 profile');
    const fresh = createHostStore({ db: host.db }); await fresh.open();                    // the newer code, a new session, the same database
    assert.equal(await userVersion(host), FROZEN.schemaVersion);
    assert.deepEqual(await masterSql(host), master, 'migrate left the DDL as it was');
    assert.equal(stored(await host.tables()), before, 'migrate changed nothing');
    assert.deepEqual(await fresh.proposals.list(), []);
    assert.equal((await fresh.rows({ limit: 50 })).total, 4);
  });

  test('the app starts on it: the library and the run are there, no dock is drawn, ui:v1 keeps its 0.1.0 shape, asks:v1 is never written, and a proposal can be put and read', async () => {
    const { host, ids } = await profile010();
    const sh = shared();
    await sh.storage.set({ key: PREFS_KEY, value: { lastFit: null, expanded: ['root:local'], picks: [], lastCharacter: PILOT, damagePattern: 'kinetic' } });
    const before = kept(await host.tables());
    const openStore = async () => { const s = createHostStore({ db: host.db }); await s.open(); return s; };
    const r = await fmRig({ share: sh, openStore, esi: 'none' }); open.push(r);
    await r.settle();
    assert.equal(r.app.state().backend, 'host');
    assert.equal(r.app.state().fits, ids.length, 'every fit of the profile is in the library');
    assert.deepEqual((await host.store.rows({ limit: 50 })).rows.map((x) => x.id).sort(), ids);
    assert.equal((await host.store.runs.list()).length, 1, 'the run is there');
    assert.equal(byClass(r.root, 'fm-dock').length + byClass(r.root, 'fm-dkg').length + byClass(r.root, 'fm-ask').length, 0, 'no dock, no ask field without AI Chat');
    assert.equal(kept(await host.tables()), before, 'starting changed no origin, overlay, folder, run or proposal row');
    assert.equal(await userVersion(host), FROZEN.schemaVersion);
    // a pref write (opening a fit) keeps the 0.1.0 shape: only known keys, the stored pick survives
    await r.app.openRow((await host.store.rows({ limit: 1 })).rows[0]!); await r.settle();
    const ui = (await r.storage.get({ key: PREFS_KEY })) as Record<string, unknown>;
    for (const k of Object.keys(ui)) assert.ok(UI_KEYS_L7.includes(k), `ui:v1 got an unexpected key ${k}`);
    for (const k of UI_KEYS) assert.ok(k in ui, `ui:v1 lost ${k}`);
    assert.ok(!('dockPinned' in ui), 'dockPinned stays absent until the user pins (T14)');
    assert.equal(r.app.dock().model().pinned, false); assert.equal(r.app.dock().model().visible, false);
    assert.equal(ui.damagePattern, 'kinetic');
    assert.equal((await r.storage.keys()).includes('asks:v1'), false, 'asks:v1 is not written without an ask');
    // the first proposal row ever
    const p: Proposal = clean({ id: 'pr-1', title: 'Swap the afterburner', kind: 'edit', body: body('b-pr-1', 'Proposed', fit(587, [3001])), skill: { kind: 'character', characterId: PILOT }, consumer: 'dev.evecyno.aichat', createdAt: 1000, askId: 'ask-1', askedAt: 900 });
    await host.store.proposals.put(p, ownerOf(p));
    assert.deepEqual(await host.store.proposals.get('pr-1'), p);
    assert.deepEqual((await host.tables()).proposals!.map((x) => x.owner), [PILOT]);
  });

  test('held proposals (heldBy, privacy ruling M1) are JSON only: the 0.1.0 DDL and version stay, a 0.1.0 proposals table is empty so nothing migrates, a row without heldBy still reads, and the start sweep deletes a row tied to an absent pilot', async () => {
    const { host } = await profile010();
    const before = await masterSql(host);
    assert.deepEqual((await host.tables()).proposals, [], 'no 0.1.0 profile holds a proposal: there is nothing to convert');
    const s = createHostStore({ db: host.db }); await s.open();
    const other = CHARS[1]!.id;
    const old = clean({ id: 'pr-old', title: 'Single owner', kind: 'edit', body: body('b-old', 'Old', fit(587, [3001])), skill: { kind: 'character', characterId: PILOT }, consumer: 'dev.evecyno.aichat', createdAt: 1000 });
    const held = clean({ id: 'pr-held', title: 'Held', kind: 'edit', body: body('b-held', 'Held', fit(587, [3001])), skill: { kind: 'allV' }, consumer: 'dev.evecyno.aichat', createdAt: 1000, heldBy: [PILOT, other] });
    await s.proposals.put(old, ownerOf(old)); await s.proposals.put(held, ownerOf(held));
    assert.deepEqual(await masterSql(host), before, 'the DDL is the 0.1.0 DDL');
    assert.equal(await userVersion(host), FROZEN.schemaVersion);
    assert.equal((await s.proposals.get('pr-old'))!.heldBy, undefined, 'a single-owner row reads as before');
    assert.deepEqual((await s.proposals.get('pr-held'))!.heldBy, [PILOT, other]);
    assert.deepEqual((await host.tables()).proposals!.map((x) => [x.id, x.owner]).sort(), [['pr-held', PILOT], ['pr-old', PILOT]]);
    await s.purgeAbsentOwners([PILOT]);                                    // `other` is gone: the host deleted by owner, which finds nothing here
    assert.deepEqual((await s.proposals.list()).map((x) => x.id), ['pr-old']);
  });

  test('a 0.1.0 ui:v1 without dockPinned reads as every window did before, and the host-store profile has no asks:v1 to read', async () => {
    const { host } = await profile010();
    const sh = shared();
    assert.deepEqual(await sh.storage.keys(), []);
    await sh.storage.set({ key: PREFS_KEY, value: { lastFit: null, expanded: [], picks: [], lastCharacter: null } });   // an older value still: no damagePattern either
    const openStore = async () => { const s = createHostStore({ db: host.db }); await s.open(); return s; };
    const r = await fmRig({ share: sh, openStore, esi: 'none' }); open.push(r);
    await r.settle();
    assert.equal(r.app.state().library.kind, 'ready');
    assert.equal(r.app.damagePattern(), 'uniform');
    assert.equal(r.app.dock().model().pinned, false, 'a 0.1.0 ui:v1 without dockPinned opens fine: the dock is not pinned and not drawn');
    assert.equal(byClass(r.root, 'fm-dock').length, 0);
    assert.equal((await r.storage.get({ key: PREFS_KEY }) as Record<string, unknown>).dockPinned, undefined, 'the start did not write the key');
    assert.equal((await r.storage.keys()).includes('asks:v1'), false);
  });
});

describe('the 0.1.0 profile and the stored SV-14 policy (L7 DK-3)', () => {
  test('the proposals table of a 0.1.0 profile is empty and opens with AI Chat; a row stored without `policy` (every row before the field) is a card with no SV-14 line', async () => {
    const { host } = await profile010();
    assert.deepEqual((await host.tables()).proposals, [], 'empty in every 0.1.0 profile: nothing can hold a policy there');
    const p: Proposal = clean({ id: 'pr-2', title: 'No policy yet', kind: 'refit', body: body('b-pr-2', 'Proposed', fit(587, [3001])), skill: { kind: 'allV' }, consumer: 'dev.evecyno.aichat', createdAt: Date.now() - 60_000 });
    assert.equal('policy' in p, false);
    await host.store.proposals.put(p, ownerOf(p));
    const sh = shared();
    const openStore = async () => { const s = createHostStore({ db: host.db }); await s.open(); return s; };
    const r = await fmRig({ share: sh, openStore, esi: 'none', allowTraffic: true, services: fakeServices({ aichat: (m) => (m === 'askInfo' ? { ready: true, needsGesture: false } : {}) }) }); open.push(r);
    await r.settle(); await r.settle();
    const cards = byClass(r.root, 'fm-card');
    assert.equal(cards.length, 1, 'the row opens as a card');
    assert.deepEqual(byClass(cards[0]!, 'fm-card-s').map((x) => x.textContent).filter((x) => x.startsWith('No rule was given')), [], 'no rule line without a stored policy');
    assert.deepEqual((await host.store.proposals.get('pr-2')), p, 'the start did not rewrite the row');
  });
});
