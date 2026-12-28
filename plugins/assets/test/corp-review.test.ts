// Corporation edge cases. Orphan rows of every holder table, the first-reader wait read from sync_state, the refused set in the hourly
// choice and the conditional reader write, `roles` as the code of a roles-only no_role, a 403 of the names lookup, corporation 403s kept out of the own guard,
// the corporations gate, and the fake ESI's role rule and token order. Virtual time only; every id is invented (fixtures/corp.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { EsiClient } from '../src/sync/esi.js';
import { CORP_CALL } from '../src/sync/esi.js';
import { ErrorGuard, PluginPause } from '../src/logic/guard.js';
import { CallGate } from '../src/logic/scheduler.js';
import { chooseReader, type CorpMember } from '../src/logic/corp.js';
import { corpRunners, reconcileCorporations } from '../src/sync/corp-run.js';
import { readerWrite, refusedQuery } from '../src/store/queries-corp.js';
import type { EngineEvent } from '../src/sync/events.js';
import { FakeClock } from './fakes/clock.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import {
  FakeEsi, SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_DIVISIONS, SCOPE_CORP_JOBS, SCOPE_CORP_ORDERS, SCOPE_CORP_ROLES, SCOPE_CORP_WALLETS,
} from './fakes/esi.js';
import { CORP_A, CORP_B, MEMBER_A, READER_A, STANDBY_A, corpWorld, type CorpWorld } from './fixtures/corp.js';
import { T0, pressStart, testPack } from './helpers/rig.js';

const ALL = [SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_ROLES, SCOPE_CORP_DIVISIONS, SCOPE_CORP_ORDERS, SCOPE_CORP_JOBS, SCOPE_CORP_WALLETS];
const HOUR = 3_600_000;
const MIN = 60_000;

interface Rig { h: FakeHost; store: Store; engine: Engine; events: EngineEvent[]; gate: { on: boolean } }
/** `roles` of an account are given to ESI as they are (the other suites turn a Director into the full set). */
async function rig(o: { chars?: number[]; world?: CorpWorld; pageSize?: number } = {}): Promise<Rig> {
  const w = o.world ?? corpWorld();
  const ids = o.chars ?? [READER_A, STANDBY_A];
  const h = fakeHost({ start: T0, characters: ids.map((id) => ({ id, name: `Test Pilot ${id}` })), esi: { pageSize: o.pageSize ?? 2 } });
  for (const a of w.accounts) h.esi.account(a.id, { scopes: ALL, corporationId: a.corporationId, roles: a.roles, birthday: a.birthday });
  for (const c of w.corporations) h.esi.corporation(c.id, c);
  const store = await openStore(h.db);
  await pressStart(h);
  const gate = { on: true };
  const engine = new Engine({
    store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => testPack(), runners: corpRunners(), corporations: async () => gate.on,
  });
  const events: EngineEvent[] = [];
  engine.events.on((e) => events.push(e));
  return { h, store, engine, events, gate };
}
async function advance(r: Rig, ms: number): Promise<void> { for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000); }
const n = (r: Pick<Rig, 'h'>, sql: string): number => Number((r.h.db.raw.prepare(`SELECT count(*) AS n FROM ${sql}`).get() as { n: number }).n);
const readers = (r: Pick<Rig, 'h'>, corp = CORP_A): number[] =>
  (r.h.db.raw.prepare('SELECT owner_char_id FROM corp_link WHERE corporation_id = ? AND is_reader = 1').all(corp) as { owner_char_id: number }[]).map((x) => x.owner_char_id);
const stateOf = (r: Pick<Rig, 'h'>, owner: number, kind: string, corp = CORP_A): Record<string, unknown> | undefined =>
  r.h.db.raw.prepare('SELECT * FROM sync_state WHERE owner_char_id = ? AND kind = ? AND subject_id = ?').get(owner, kind, corp) as Record<string, unknown> | undefined;
const noEvents = { emit: () => {} } as never;
const jobOf = { ownerCharId: READER_A, kind: 'roles', subjectId: READER_A } as const;

// ---- 1: orphan rows in every holder table
test('1: a reader with no asset right (Accountant) that leaves a corporation loses its wallets, orders, divisions, jobs, totals and job rows of it', async () => {
  const w = corpWorld();
  w.accounts.find((a) => a.id === READER_A)!.roles = ['Accountant'];
  const r = await rig({ world: w, chars: [READER_A] });
  await r.engine.start();
  await advance(r, 120_000);
  await r.engine.stop();
  const db = r.h.db.raw;
  assert.equal(n(r, "asset WHERE holder_kind = 'corp'"), 0, 'an Accountant reads no assets');
  assert.ok(n(r, `wallet WHERE holder_id = ${CORP_A}`) > 0 && n(r, `market_order WHERE holder_id = ${CORP_A}`) > 0, 'it has wallets and orders');
  // the other holder tables, by hand in the shapes corp-run writes
  db.prepare(`INSERT INTO node_total (owner_char_id, holder_id, node_kind, node_id, items, value_isk, unpriced, volume_m3) VALUES (?, ?, 'root', 1, 3, 9, 0, 1)`).run(READER_A, CORP_A);
  db.prepare(`INSERT INTO industry_job (owner_char_id, holder_id, job_id, activity_id, status, blueprint_type_id, product_type_id, runs, output_location_id, station_id, start_at, end_at)
    VALUES (?, ?, 9000001, 1, 'active', 1, 2, 7, 3, 3, ?, ?)`).run(READER_A, CORP_A, T0, T0 + HOUR);
  db.prepare(`INSERT INTO corp_division (owner_char_id, corporation_id, kind, division, name) VALUES (?, ?, 'hangar', 1, 'Main hangar')`).run(READER_A, CORP_A);
  const bp = db.prepare("INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs) VALUES (?, ?, ?, ?, 999001, 1, 'Hangar', 1, 10, 20, -1)");
  bp.run(READER_A, 'corp', CORP_A, 8800001); bp.run(READER_A, 'char', READER_A, 8800002);
  // the character now belongs to another corporation (what linkWrite stores after char_public answered with it)
  db.prepare('UPDATE corp_link SET corporation_id = ? WHERE owner_char_id = ?').run(CORP_B, READER_A);
  await reconcileCorporations({ store: r.store, clock: r.h.clock, events: noEvents, characters: [READER_A], job: jobOf });
  for (const t of ['wallet', 'market_order', 'node_total', 'industry_job', 'item_name']) assert.equal(n(r, `${t} WHERE holder_id = ${CORP_A}`), 0, t);
  assert.equal(n(r, `corp_division WHERE corporation_id = ${CORP_A}`), 0, 'corp_division');
  assert.equal(n(r, `blueprint WHERE holder_kind = 'corp'`), 0, 'a corporation blueprint is an orphan row too');
  assert.equal(n(r, `blueprint WHERE holder_kind = 'char'`), 1, 'the personal blueprint stays');
  assert.equal(n(r, `sync_state WHERE subject_id = ${CORP_A} AND kind LIKE 'corp\\_%' ESCAPE '\\'`), 0, 'its corporation job rows of the old corporation');
});

// The corporation blueprint is the only corporation row of the old corporation, so only `blueprint` in the orphan query can find it.
test('1: an orphan corporation blueprint alone (no other corporation row, no sync_state) is deleted by the reconcile', async () => {
  const r = await rig({ chars: [READER_A] });
  const db = r.h.db.raw;
  db.prepare('INSERT INTO corp_link (owner_char_id, corporation_id, is_reader, roles, roles_checked_at) VALUES (?, ?, 0, ?, ?)').run(READER_A, CORP_B, '["Director"]', T0);
  db.prepare("INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs) VALUES (?, 'corp', ?, 8800001, 999001, 1, 'Hangar', 1, 10, 20, -1)").run(READER_A, CORP_A);
  assert.equal(n(r, 'sync_state'), 0, 'no sync_state row');
  assert.equal(n(r, `blueprint WHERE holder_kind = 'corp' AND holder_id = ${CORP_A}`), 1);
  await reconcile(r, [READER_A]);
  assert.equal(n(r, `blueprint WHERE holder_kind = 'corp' AND holder_id = ${CORP_A}`), 0, 'the old corporation blueprint is gone');
});

// ---- 2: the first reader waits for `roles` answers read from sync_state
function seedLinks(r: Rig, rows: { id: number; roles: string | null; state: string; link: boolean; reader?: boolean }[]): void {
  const db = r.h.db.raw;
  for (const x of rows) {
    db.prepare(`INSERT OR REPLACE INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) VALUES (?, 'roles', ?, ?, 0)`).run(x.id, x.id, x.state);
    if (x.link) db.prepare('INSERT OR REPLACE INTO corp_link (owner_char_id, corporation_id, is_reader, roles, roles_checked_at) VALUES (?, ?, ?, ?, ?)').run(x.id, CORP_A, x.reader ? 1 : 0, x.roles, T0);
  }
}
const reconcile = (r: Rig, chars: number[], store: Pick<Store, 'all' | 'write'> = r.store): Promise<void> =>
  reconcileCorporations({ store, clock: r.h.clock, events: noEvents, characters: chars, job: jobOf });

test('2: the first reader waits while a listed character has not answered roles (never); a failed answer without any link counts as answered', async () => {
  const r = await rig({ chars: [READER_A, STANDBY_A] });
  seedLinks(r, [{ id: READER_A, roles: null, state: 'never', link: false }, { id: STANDBY_A, roles: '["Director"]', state: 'ok', link: true }]);
  await reconcile(r, [READER_A, STANDBY_A]);
  assert.deepEqual(readers(r), [], 'the first character has not answered: nobody is chosen yet, the standby is not taken just for answering first');
  r.h.db.raw.prepare("UPDATE sync_state SET state = 'error' WHERE owner_char_id = ? AND kind = 'roles'").run(READER_A); // its public read keeps failing: no link, ever
  await reconcile(r, [READER_A, STANDBY_A]);
  assert.deepEqual(readers(r), [STANDBY_A], 'a character with no link whose roles job failed no longer blocks a corporation it is not in');
});

// ---- 3: the refused set in the choice, the conditional write
const member = (charId: number, o: Partial<CorpMember> = {}): CorpMember => ({ charId, corporationId: CORP_A, roles: ['Director'], rolesState: 'ok', isReader: false, ...o });

test('3: chooseReader prefers a character that was not refused; a refused one stays only when nobody else can take over', () => {
  const order = [1, 2, 3];
  const ms = [member(1), member(2, { isReader: true, rolesState: 'scope_missing' }), member(3)];
  assert.equal(chooseReader(ms, order), 1);
  assert.equal(chooseReader(ms, order, new Set([1])), 3, 'the refused first character is passed over');
  assert.equal(chooseReader([member(1, { isReader: true })], order, new Set([1])), 1, 'a refused stored reader with no one else stays');
  assert.equal(chooseReader([member(1, { isReader: true }), member(2)], order, new Set([1])), 2, 'a refused stored reader is replaced by a standby');
});

test('3: the hourly reconcile does not hand the corporation back to a character that got a 403 within the window', async () => {
  const r = await rig({ chars: [READER_A, STANDBY_A, MEMBER_A] });
  seedLinks(r, [
    { id: READER_A, roles: '["Director"]', state: 'ok', link: true },
    { id: STANDBY_A, roles: '["Director"]', state: 'scope_missing', link: true, reader: true },
    { id: MEMBER_A, roles: '["Director"]', state: 'ok', link: true },
  ]);
  r.h.db.raw.prepare(`INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, error_code) VALUES (?, 'corp_jobs', ?, 'no_role', ?, '403')`).run(READER_A, CORP_A, T0 + 3 * HOUR);
  await reconcile(r, [READER_A, STANDBY_A, MEMBER_A]);
  assert.deepEqual(readers(r), [MEMBER_A]);
});

test('3: the reader write is conditional: a hand-over made by another run after the links were read is not overwritten', async () => {
  const r = await rig({ chars: [READER_A, STANDBY_A] });
  seedLinks(r, [
    { id: READER_A, roles: '["Director"]', state: 'ok', link: true, reader: true },
    { id: STANDBY_A, roles: '["Director"]', state: 'ok', link: true },
  ]);
  const flipping: Pick<Store, 'all' | 'write'> = {
    write: (name, st) => r.store.write(name, st),
    all: async (q) => {
      const res = await r.store.all(q);
      if (q.name === 'corp.links') r.h.db.raw.prepare('UPDATE corp_link SET is_reader = CASE WHEN owner_char_id = ? THEN 1 ELSE 0 END').run(STANDBY_A); // a failover, meanwhile
      return res;
    },
  };
  await reconcile(r, [READER_A, STANDBY_A], flipping);
  assert.deepEqual(readers(r), [STANDBY_A], 'the older choice (the first character) did not win');
  assert.equal(n(r, `sync_state WHERE owner_char_id = ${READER_A} AND kind = 'corp_assets'`), 0, 'and it created no jobs for the old reader');
  // unit: the same on the batch itself
  const b = readerWrite(CORP_A, READER_A, T0, undefined, STANDBY_A);
  await r.store.write(b.name, b.statements);
  assert.deepEqual(readers(r), [READER_A], 'it applies while the stored reader is the expected one');
  const stale = readerWrite(CORP_A, STANDBY_A, T0, undefined, STANDBY_A);
  await r.store.write(stale.name, stale.statements);
  assert.deepEqual(readers(r), [READER_A], 'and not when it is not');
});

// ---- 4: roles-only no_role is no refusal
test('4: refusedQuery lists real 403 rows only; a no_role from the roles alone (code roles) is no refusal', async () => {
  const r = await rig();
  seedLinks(r, [{ id: READER_A, roles: '["Director"]', state: 'ok', link: true }, { id: STANDBY_A, roles: '["Director"]', state: 'ok', link: true }]);
  const ins = r.h.db.raw.prepare(`INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, error_code) VALUES (?, 'corp_jobs', ?, 'no_role', ?, ?)`);
  ins.run(READER_A, CORP_A, T0 + HOUR, '403');
  ins.run(STANDBY_A, CORP_A, T0 + HOUR, 'roles');
  const rows = (await r.store.all(refusedQuery(CORP_A, T0))).rows.map((x) => Number(x[1]));
  assert.deepEqual(rows, [READER_A]);
  assert.deepEqual((await r.store.all(refusedQuery(null, T0 + 2 * HOUR))).rows, [], 'an expired window refuses nobody');
});

test('4: a second failover skips the character that already got a 403 (it is not handed the corporation back)', async () => {
  const w = corpWorld();
  w.accounts.find((a) => a.id === MEMBER_A)!.roles = ['Director'];
  const r = await rig({ world: w, chars: [READER_A, STANDBY_A, MEMBER_A] });
  await r.engine.start();
  await advance(r, 120_000);
  assert.deepEqual(readers(r), [READER_A]);
  r.h.esi.setRoles(READER_A, []);
  await advance(r, 12 * MIN);
  assert.deepEqual(readers(r), [STANDBY_A]);
  r.h.esi.setRoles(STANDBY_A, []);
  await advance(r, 12 * MIN);
  assert.deepEqual(readers(r), [MEMBER_A], 'the first character was refused already: the third one takes over');
  assert.equal(stateOf(r, READER_A, 'corp_jobs')?.error_code, '403');
});

// ---- 5: a 403 on the names lookup
test('5: a 403 on the corporation names lookup is the 6.4 no_role of a corporation kind and fails over', async () => {
  const r = await rig({ chars: [READER_A, STANDBY_A] });
  r.h.esi.fault({ path: /^lookup:corporation_asset_names$/ }, { status: 403 }); // once
  r.h.esi.fault({ path: /^lookup:corporation_asset_names$/ }, { status: 403 });
  await r.engine.start();
  await advance(r, 300_000);
  const st = stateOf(r, READER_A, 'corp_asset_names');
  assert.equal(st?.state, 'no_role');
  assert.equal(st?.error_code, '403');
  assert.ok(r.events.some((e) => e.type === 'reader-change' && e.from === READER_A && e.to === STANDBY_A), 'the corporation went to the standby');
  assert.equal(r.engine.snapshot().guardUntil, 0);
});

// ---- 6: corporation 403s stay out of the own guard
test('6: twelve corporation 403 answers leave the own guard open (CORP_CALL); twelve server errors on a personal route trip it', async () => {
  const clock = new FakeClock(T0);
  const esi = new FakeEsi(clock, { latencyMs: 0 });
  esi.account(7, { scopes: [SCOPE_CORP_WALLETS, SCOPE_ASSETS], assets: [], corporationId: CORP_A, roles: [] });
  esi.fault({ path: /^\/characters\/7\/assets$/ }, { status: 500 });
  esi.corporation(CORP_A, corpWorld().corporations[0]!);
  const guard = new ErrorGuard();
  const client = new EsiClient({ esi, gate: new CallGate(), guard, pause: new PluginPause(), clock, rand: () => 0.5 });
  for (let i = 0; i < 12; i++) { assert.equal((await client.get({ characterId: 7, path: `/corporations/${CORP_A}/wallets` }, CORP_CALL)).status, 403); await clock.advance(1000); } // the rate share refills a credit a second
  assert.equal(guard.blockedUntil(), 0);
  for (let i = 0; i < 12; i++) { await client.get({ characterId: 7, path: '/characters/7/assets' }, { assetPage: false }); await clock.advance(1000); }
  assert.ok(guard.blockedUntil() > 0, 'control: the same number of failures on a personal route trip the guard');
});

// ---- 7: the corporations gate
test('7: corporations() turning false after a sync: no corporation call follows, the data stays', async () => {
  const r = await rig({ chars: [READER_A] });
  await r.engine.start();
  await advance(r, 120_000);
  const rows = n(r, "asset WHERE holder_kind = 'corp'");
  assert.ok(rows > 0);
  r.gate.on = false;
  await advance(r, 5_000);
  const from = r.h.clock.now();
  await advance(r, 3 * HOUR);
  const later = r.h.esi.requests.filter((x) => x.at >= from && (x.path.startsWith('/corporations/') || /\/roles$/.test(x.path) || /^\/characters\/\d+$/.test(x.path)));
  assert.deepEqual(later.map((x) => x.path), [], 'no corporation, roles or public call');
  assert.equal(n(r, "asset WHERE holder_kind = 'corp'"), rows, 'the data stays');
});

// ---- 8: the fake models the role rule and the broker's token order
test('8: a Director-only reader reads orders, jobs and wallets too (D6, modelled in the fake)', async () => {
  const w = corpWorld();
  w.accounts.find((a) => a.id === READER_A)!.roles = ['Director'];
  const r = await rig({ world: w, chars: [READER_A] });
  await r.engine.start();
  await advance(r, 120_000);
  for (const k of ['corp_assets', 'corp_divisions', 'corp_orders', 'corp_jobs', 'corp_wallets']) assert.equal(stateOf(r, READER_A, k)?.state, 'ok', k);
  assert.equal(r.h.esi.requests.filter((x) => x.status === 403).length, 0);
});

test('8: the fake fails on a dead token before it looks at the character scopes (cynod broker.go: AccessToken, then the scope)', async () => {
  const esi = new FakeEsi(new FakeClock(T0), { latencyMs: 0 });
  esi.account(7, { scopes: [], token: 'dead', assets: [] });
  await assert.rejects(esi.get({ characterId: 7, path: '/characters/7/assets' }), (e: { code?: string }) => e.code === 'unavailable');
});
