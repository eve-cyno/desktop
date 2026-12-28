// The corporation sync kinds end to end through the engine on the fake ESI and the real store engine:
// a change of reader leaves no doubled rows, only the enabled reader makes corporation calls, roles are read first, failover on a 403, paging and
// the unchanged-snapshot shortcut of corp_assets, divisions, wallets, orders, jobs, names, office locations. Virtual time only; every id is invented
// (fixtures/corp.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent } from '../src/sync/events.js';
import { builtinRunners } from '../src/sync/runners.js';
import { corpRunners, reconcileCorporations } from '../src/sync/corp-run.js';
import { readerWrite } from '../src/store/queries-corp.js';
import { loadRoots } from '../src/sync/structures-run.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import {
  SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_DIVISIONS, SCOPE_CORP_JOBS, SCOPE_CORP_ORDERS, SCOPE_CORP_ROLES, SCOPE_CORP_WALLETS,
} from './fakes/esi.js';
import { CORP_A, CORP_B, MEMBER_A, MEMBER_B, OFFICE_STRUCTURE, READER_A, STANDBY_A, corpWorld, type CorpWorld } from './fixtures/corp.js';
import { T0, pressStart, testPack } from './helpers/rig.js';

const ALL = [SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_ROLES, SCOPE_CORP_DIVISIONS, SCOPE_CORP_ORDERS, SCOPE_CORP_JOBS, SCOPE_CORP_WALLETS];
const HOUR = 3_600_000;
const MIN = 60_000;
/** The fake ESI wants Factory_Manager for jobs (CORP_ROLES); the plugin treats Director as enough, so the tests give a Director the roles ESI would check. */
const FULL = ['Director', 'Accountant', 'Factory_Manager'];

interface Rig { h: FakeHost; store: Store; engine: Engine; events: EngineEvent[] }
async function rig(o: { chars?: number[]; scopes?: Partial<Record<number, string[]>>; world?: CorpWorld; pageSize?: number; corporations?: boolean; all?: boolean } = {}): Promise<Rig> {
  const w = o.world ?? corpWorld();
  const ids = o.chars ?? [READER_A, STANDBY_A, MEMBER_A];
  const h = fakeHost({ start: T0, characters: ids.map((id) => ({ id, name: `Test Pilot ${id}` })), esi: { pageSize: o.pageSize ?? 2 } });
  for (const a of w.accounts) h.esi.account(a.id, { scopes: o.scopes?.[a.id] ?? ALL, corporationId: a.corporationId, roles: a.roles.includes('Director') ? FULL : a.roles, birthday: a.birthday });
  for (const c of w.corporations) h.esi.corporation(c.id, c);
  const store = await openStore(h.db);
  await pressStart(h);
  const engine = new Engine({
    store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => testPack(),
    runners: o.all ? builtinRunners() : corpRunners(), ...(o.corporations === false ? {} : { corporations: async () => true }),
  });
  const events: EngineEvent[] = [];
  engine.events.on((e) => events.push(e));
  return { h, store, engine, events };
}
async function advance(r: Rig, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000);
}
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map((x) => ({ ...x }));
const count = (r: Rig, table: string, where = '1'): number => Number(all(r, `SELECT count(*) AS n FROM ${table} WHERE ${where}`)[0]!.n);
const corpCalls = (r: Rig, from = 0): { characterId: number; path: string }[] => r.h.esi.requests.filter((x) => x.at >= from && x.path.startsWith('/corporations/'));
const stateOf = (r: Rig, owner: number, kind: string, corp = CORP_A): Record<string, unknown> | undefined =>
  all(r, `SELECT * FROM sync_state WHERE owner_char_id = ${owner} AND kind = '${kind}' AND subject_id = ${corp}`)[0];
/** Every holder table: the rows of the corporation, by owner. */
const HOLDER_COUNTS: [string, string][] = [
  ['asset', "holder_kind = 'corp'"], ['item_name', 'holder_id <> owner_char_id'], ['market_order', 'holder_id <> owner_char_id'],
  ['industry_job', 'holder_id <> owner_char_id'], ['wallet', 'holder_id <> owner_char_id'], ['corp_division', '1'],
];
const rowsOfCorp = (r: Rig, table: string, filter: string, owner?: number): number =>
  count(r, table, `${filter} AND ${table === 'corp_division' ? 'corporation_id' : 'holder_id'} = ${CORP_A}${owner === undefined ? '' : ` AND owner_char_id = ${owner}`}`);

test('registry: the corporation kinds are registered, corp-gated, and the corporation ones are lazy', () => {
  const by = new Map(builtinRunners().map((x) => [x.kind, x]));
  assert.deepEqual(by.get('char_public')?.corp, { lazy: false, always: true }, 'char_public runs without the grant too (the public page: S22 lists the corporations as off)');
  assert.deepEqual(by.get('roles')?.corp, { lazy: false }, 'roles');
  for (const k of ['corp_assets', 'corp_asset_names', 'corp_divisions', 'corp_orders', 'corp_jobs', 'corp_wallets'] as const) assert.deepEqual(by.get(k)?.corp, { lazy: true }, k);
  assert.equal(by.get('assets')?.corp, undefined);
});

test('without the corporation scopes granted (no corporations dep) nothing of M3 exists: no row, no call', async () => {
  const r = await rig({ corporations: false, all: true });
  await r.engine.start();
  await advance(r, 60_000);
  assert.equal(count(r, 'sync_state', "kind IN ('char_public','roles') OR kind LIKE 'corp_%'"), 0);
  assert.equal(r.h.esi.requests.filter((x) => /\/roles$|^\/corporations\//.test(x.path) || /^\/characters\/\d+$/.test(x.path)).length, 0);
  assert.equal(count(r, 'corp_link'), 0);
});

test('I32: two of three characters enabled: corporation calls come from the reader only, the not-enabled character never reaches the fake', async () => {
  const r = await rig({ scopes: { [MEMBER_A]: [SCOPE_ASSETS] } });
  await r.engine.start();
  await advance(r, 120_000);
  const calls = corpCalls(r);
  assert.ok(calls.length > 0, 'the reader reads the corporation');
  assert.deepEqual([...new Set(calls.map((c) => c.characterId))], [READER_A], 'only the reader asks for corporation data');
  const roles = r.h.esi.requests.filter((x) => x.path.endsWith('/roles')).map((x) => x.characterId).sort();
  assert.deepEqual(roles, [READER_A, STANDBY_A], 'the character without the scopes is refused locally and never logged');
  // the probe of the character without the scopes: scope_missing, no guard failure, no attention
  assert.equal(stateOf(r, MEMBER_A, 'roles', MEMBER_A)?.state, 'scope_missing');
  assert.equal(r.engine.snapshot().guardUntil, 0, 'a scope_missing probe never counts for the own guard');
  assert.equal(r.events.some((e) => e.type === 'attention' && e.job.ownerCharId === MEMBER_A), false, 'no attention for a character the user did not turn the data on for');
  // links: every character has one, the reader flag is the reader's alone
  assert.equal(count(r, 'corp_link'), 3);
  assert.deepEqual(all(r, 'SELECT owner_char_id FROM corp_link WHERE is_reader = 1').map((x) => x.owner_char_id), [READER_A]);
  assert.deepEqual(all(r, `SELECT owner_char_id FROM sync_state WHERE kind = 'corp_assets' AND subject_id = ${CORP_A}`).map((x) => x.owner_char_id), [READER_A], 'the standby has no corporation job');
});

test('the reader reads everything: assets (paged), divisions with names, wallets, orders, jobs, the container name, the office as a place', async () => {
  const r = await rig({ pageSize: 2 });
  await r.engine.start();
  await advance(r, 180_000);
  for (const k of ['corp_assets', 'corp_divisions', 'corp_wallets', 'corp_orders', 'corp_jobs', 'corp_asset_names'] as const) assert.equal(stateOf(r, READER_A, k)?.state, 'ok', k);
  assert.equal(rowsOfCorp(r, 'asset', "holder_kind = 'corp'", READER_A), 5);
  assert.equal(stateOf(r, READER_A, 'corp_assets')?.pages, 3, 'five rows in pages of two');
  assert.equal(rowsOfCorp(r, 'wallet', 'holder_id <> owner_char_id', READER_A), 7);
  assert.equal(rowsOfCorp(r, 'market_order', 'holder_id <> owner_char_id', READER_A), 3);
  assert.equal(count(r, 'market_order', 'is_corporation = 1'), 3, 'corporation orders carry is_corporation = 1 (D5)');
  assert.equal(rowsOfCorp(r, 'industry_job', 'holder_id <> owner_char_id', READER_A), 3);
  // In the store: seven hangar and seven wallet divisions, the unnamed one has no name (the view says Division 3)
  assert.equal(count(r, 'corp_division', `kind = 'hangar' AND corporation_id = ${CORP_A}`), 7);
  assert.equal(count(r, 'corp_division', `kind = 'hangar' AND division = 3 AND name IS NULL`), 1);
  assert.equal(count(r, 'corp_division', `kind = 'hangar' AND division = 1 AND name = 'Main hangar'`), 1);
  assert.equal(count(r, 'corp_division', `kind = 'wallet' AND division = 1 AND name = 'Master wallet'`), 1);
  // the container's name
  assert.ok(all(r, `SELECT name FROM item_name WHERE owner_char_id = ${READER_A} AND holder_id = ${CORP_A}`).some((x) => x.name === 'Alpha Spare Parts'));
  // 6.5: the office folder's structure is a candidate for a name lookup
  assert.ok((await loadRoots(r.store)).some((x) => x.rootId === OFFICE_STRUCTURE && x.rootType === 'other'));
});

test('U31: a reader whose roles allow only orders and wallets: assets, divisions and jobs are no_role with no ESI call', async () => {
  const w = corpWorld();
  w.accounts.find((a) => a.id === READER_A)!.roles = ['Accountant'];
  const r = await rig({ world: w, chars: [READER_A] });
  await r.engine.start();
  await advance(r, 120_000);
  for (const k of ['corp_assets', 'corp_divisions', 'corp_jobs', 'corp_asset_names'] as const) {
    assert.equal(stateOf(r, READER_A, k)?.state, 'no_role', k);
    assert.equal(stateOf(r, READER_A, k)?.error_code, 'roles', `${k}: from the roles alone, no 403 was answered`);
  }
  for (const k of ['corp_orders', 'corp_wallets'] as const) assert.equal(stateOf(r, READER_A, k)?.state, 'ok', k);
  const paths = corpCalls(r).map((c) => c.path);
  assert.ok(paths.every((p) => /\/(orders|wallets)$/.test(p)), `only orders and wallets are asked: ${paths.join(', ')}`);
  assert.equal(count(r, 'asset', "holder_kind = 'corp'"), 0);
  assert.equal(r.engine.snapshot().guardUntil, 0, 'a no_role with no call is no failure');
});

test('a corporation whose only member holds no role: every read is no_role, no corporation call at all', async () => {
  const r = await rig({ chars: [MEMBER_B] });
  await r.engine.start();
  await advance(r, 120_000);
  assert.deepEqual(corpCalls(r), []);
  for (const k of ['corp_assets', 'corp_divisions', 'corp_orders', 'corp_jobs', 'corp_wallets'] as const) assert.equal(stateOf(r, MEMBER_B, k, CORP_B)?.state, 'no_role', k);
});

test('U30: a 403 of a kind the roles allowed fails over: the next standby with the role becomes the reader and the event names both', async () => {
  const r = await rig({ chars: [READER_A, STANDBY_A] });
  await r.engine.start();
  await advance(r, 120_000);
  assert.equal(stateOf(r, READER_A, 'corp_assets')?.state, 'ok');
  assert.deepEqual(all(r, 'SELECT owner_char_id FROM corp_link WHERE is_reader = 1').map((x) => x.owner_char_id), [READER_A]);
  // ESI no longer lets the reader read (its roles in the store still say Director): the 5-minute kinds meet the 403 first
  r.h.esi.setRoles(READER_A, []);
  await advance(r, 12 * MIN);
  const change = r.events.filter((e) => e.type === 'reader-change');
  assert.equal(change.length, 1, 'several refused kinds hand the corporation over once');
  const c = change[0]!;
  assert.ok(c.type === 'reader-change' && c.from === READER_A && c.to === STANDBY_A && c.job.subjectId === CORP_A, 'old and new reader');
  assert.deepEqual(all(r, 'SELECT owner_char_id FROM corp_link WHERE is_reader = 1').map((x) => x.owner_char_id), [STANDBY_A]);
  assert.equal(stateOf(r, STANDBY_A, 'corp_assets')?.state, 'ok');
  // the refused reader keeps a no_role row (the 6 h memory); no other corporation job of it is left
  assert.ok(['corp_jobs', 'corp_wallets'].some((k) => stateOf(r, READER_A, k)?.state === 'no_role'));
  assert.equal(count(r, 'sync_state', `owner_char_id = ${READER_A} AND kind LIKE 'corp_%' AND state <> 'no_role'`), 0);
  // In every holder table: only the new reader owns the corporation's rows now
  for (const [table, filter] of HOLDER_COUNTS) {
    assert.equal(rowsOfCorp(r, table, filter, READER_A), 0, `${table}: the old reader's rows are gone`);
    assert.ok(rowsOfCorp(r, table, filter, STANDBY_A) > 0, `${table}: the new reader's rows are there`);
  }
  assert.equal(r.engine.snapshot().guardUntil, 0, 'a 403 on a corporation kind is no guard failure');
  // no ping-pong: the refused character is not made reader again within the window
  await advance(r, 60 * MIN);
  assert.equal(r.events.filter((e) => e.type === 'reader-change').length, 1);
});

test('U30: a 403 with no standby that holds the role leaves the kind no_role and the reader where it is', async () => {
  const r = await rig({ chars: [READER_A] });
  await r.engine.start();
  await advance(r, 120_000);
  r.h.esi.setRoles(READER_A, []);
  await advance(r, 12 * MIN);
  assert.equal(r.events.some((e) => e.type === 'reader-change'), false);
  assert.equal(stateOf(r, READER_A, 'corp_jobs')?.state, 'no_role');
  assert.equal(stateOf(r, READER_A, 'corp_jobs')?.error_code, '403');
  assert.equal(r.engine.snapshot().guardUntil, 0, 'a 403 on a corporation kind is an expected answer, not a guard failure');
  assert.ok(count(r, 'asset', "holder_kind = 'corp'") > 0, 'the data stays until a new reader replaces it');
  // the answer is not asked again for 6 h: no more jobs calls in the next 5 hours
  const before = r.h.esi.requests.filter((x) => x.path.endsWith('/industry/jobs') && x.status === 403).length;
  await advance(r, 5 * HOUR);
  assert.equal(r.h.esi.requests.filter((x) => x.path.endsWith('/industry/jobs') && x.status === 403).length, before);
});

test('I31: a reader whose scopes go is replaced at the next roles run; the new reader replaces every row of the corporation, nothing is doubled', async () => {
  const r = await rig({ chars: [READER_A, STANDBY_A] });
  await r.engine.start();
  await advance(r, 120_000);
  assert.ok(rowsOfCorp(r, 'asset', "holder_kind = 'corp'", READER_A) > 0);
  // the user turns the corporation data off for the first character: its token loses the scopes
  r.h.esi.account(READER_A, { scopes: [SCOPE_ASSETS], corporationId: CORP_A, roles: ['Director'] });
  await advance(r, HOUR + 5 * 60_000);
  assert.deepEqual(all(r, 'SELECT owner_char_id FROM corp_link WHERE is_reader = 1').map((x) => x.owner_char_id), [STANDBY_A]);
  await advance(r, 5 * 60_000);
  for (const [table, filter] of HOLDER_COUNTS) {
    assert.equal(rowsOfCorp(r, table, filter, READER_A), 0, `${table}: nothing of the old reader is left`);
    assert.ok(rowsOfCorp(r, table, filter, STANDBY_A) > 0, `${table}: the new reader owns the rows`);
  }
  assert.equal(count(r, 'asset', "holder_kind = 'corp'"), 5, 'five assets, not ten');
});

test('corp_assets: the 6.3 unchanged-snapshot shortcut: the same list is confirmed, nothing rewritten', async () => {
  const r = await rig({ chars: [READER_A], pageSize: 2 });
  await r.engine.start();
  await advance(r, 120_000);
  const first = stateOf(r, READER_A, 'corp_assets')!;
  assert.equal(first.state, 'ok');
  const swaps = r.events.filter((e) => e.type === 'swap' && e.job.kind === 'corp_assets').length;
  assert.equal(swaps, 1);
  const rowsBefore = JSON.stringify(all(r, "SELECT * FROM asset WHERE holder_kind = 'corp' ORDER BY item_id"));
  await advance(r, HOUR + 5 * 60_000);
  const second = stateOf(r, READER_A, 'corp_assets')!;
  assert.equal(second.state, 'ok');
  assert.ok(Number(second.last_ok_at) > Number(first.last_ok_at), 'the run happened');
  assert.equal(second.data_as_of, first.data_as_of, 'the snapshot keeps its own time');
  assert.equal(r.events.filter((e) => e.type === 'swap' && e.job.kind === 'corp_assets').length, swaps, 'no second swap');
  assert.equal(JSON.stringify(all(r, "SELECT * FROM asset WHERE holder_kind = 'corp' ORDER BY item_id")), rowsBefore);
});

test('corp_orders: an order ESI no longer lists becomes gone; a corporation order is never a personal one', async () => {
  const r = await rig({ chars: [READER_A] });
  await r.engine.start();
  await advance(r, 120_000);
  assert.equal(count(r, 'market_order', "state = 'open'"), 3);
  r.h.esi.mutateCorporation(CORP_A, (c) => { c.orders.pop(); });
  await advance(r, 25 * 60_000);
  assert.equal(count(r, 'market_order', "state = 'open'"), 2);
  assert.equal(count(r, 'market_order', "state = 'gone'"), 1);
  assert.equal(count(r, 'market_order', 'is_corporation = 0'), 0);
});

test('a character that left the corporation: its link is replaced and the corporation it left is no longer its own', async () => {
  const r = await rig({ chars: [MEMBER_A] });
  await r.engine.start();
  await advance(r, 60_000);
  assert.deepEqual(all(r, 'SELECT corporation_id FROM corp_link').map((x) => x.corporation_id), [CORP_A]);
  r.h.esi.setCorporation(MEMBER_A, CORP_B);
  await advance(r, 25 * HOUR);
  assert.deepEqual(all(r, 'SELECT corporation_id FROM corp_link').map((x) => x.corporation_id), [CORP_B]);
});

// A change of reader deletes the old reader's rows in every holder table at once, so a new reader that gets no_role for a kind leaves none of the old one's behind.
test('I31/D10: the write that makes another character the reader deletes the old reader\'s rows in every holder table before the new reader has read anything', async () => {
  const r = await rig({ chars: [READER_A, STANDBY_A] });
  await r.engine.start();
  await advance(r, 120_000);
  for (const [table, filter] of HOLDER_COUNTS) assert.ok(rowsOfCorp(r, table, filter, READER_A) > 0, `precondition ${table}`);
  r.engine.stop?.();
  const bp = r.h.db.raw.prepare("INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs) VALUES (?, ?, ?, ?, 999001, 1, 'Hangar', 1, 10, 20, -1)");
  bp.run(READER_A, 'corp', CORP_A, 8800001); bp.run(READER_A, 'char', READER_A, 8800002);
  const b = readerWrite(CORP_A, STANDBY_A, r.h.clock.now(), undefined, READER_A);
  await r.store.write(b.name, b.statements);
  assert.deepEqual(all(r, 'SELECT owner_char_id FROM corp_link WHERE is_reader = 1 AND corporation_id = ' + CORP_A).map((x) => x.owner_char_id), [STANDBY_A]);
  for (const [table, filter] of HOLDER_COUNTS) assert.equal(rowsOfCorp(r, table, filter, READER_A), 0, `${table}: the old reader's rows are gone`);
  assert.equal(rowsOfCorp(r, 'blueprint', "holder_kind = 'corp'", READER_A), 0, 'blueprint: the old reader\'s corporation rows are gone');
  assert.equal(count(r, 'blueprint', "holder_kind = 'char'"), 1, 'the personal blueprint stays');
});

// Only a failover after a 403 says "<old> lost the role"; a reconcile that replaces the reader (a scope missing, a lost token) emits no reader-change.
test('reconcile: a reader replaced because its token needs a new sign-in emits no reader-change', async () => {
  const r = await rig({ chars: [READER_A, STANDBY_A] });
  await r.engine.start();
  await advance(r, 120_000);
  r.engine.stop?.();
  const seen: EngineEvent[] = [];
  await reconcileCorporations({ store: r.store, clock: r.h.clock, events: { emit: (e: EngineEvent) => seen.push(e) } as never, characters: [READER_A, STANDBY_A], job: { ownerCharId: READER_A, kind: 'roles', subjectId: READER_A } }, new Map([[READER_A, 'reauth']]));
  assert.deepEqual(all(r, 'SELECT owner_char_id FROM corp_link WHERE is_reader = 1 AND corporation_id = ' + CORP_A).map((x) => x.owner_char_id), [STANDBY_A], 'the reader moved');
  assert.equal(seen.some((e) => e.type === 'reader-change'), false);
});
