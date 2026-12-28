import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from './fakes/clock.js';
import { FakeEsi, SCOPE_CORP_ASSETS, SCOPE_CORP_DIVISIONS, SCOPE_CORP_JOBS, SCOPE_CORP_ORDERS, SCOPE_CORP_ROLES, SCOPE_CORP_WALLETS, type EsiCode } from './fakes/esi.js';
import { fakeHost } from './fakes/host.js';
import {
  CORP_A, CORP_A_NAMES, CORP_B, MEMBER_A, MEMBER_B, READER_A, STANDBY_A, corpAssetsA, corpWorld, divisionsA, type CorpWorld,
} from './fixtures/corp.js';
import { SCOPE_ASSETS } from './fakes/esi.js';

// The corporation routes of the fake ESI, its call log, and the permissions fake.
// All ids and names are invented (fixtures/corp.ts).
type Get = Parameters<FakeEsi['get']>[0];
const ALL = [SCOPE_CORP_ASSETS, SCOPE_CORP_ROLES, SCOPE_CORP_DIVISIONS, SCOPE_CORP_JOBS, SCOPE_CORP_ORDERS, SCOPE_CORP_WALLETS];

function setup(o: { pageSize?: number; scopes?: Partial<Record<number, string[]>>; world?: CorpWorld } = {}) {
  const clock = new FakeClock(1_000_000);
  const esi = new FakeEsi(clock, { pageSize: o.pageSize ?? 1000 });
  const w = o.world ?? corpWorld();
  for (const a of w.accounts) esi.account(a.id, { scopes: o.scopes?.[a.id] ?? [SCOPE_ASSETS, ...ALL], corporationId: a.corporationId, roles: a.roles, birthday: a.birthday });
  for (const c of w.corporations) esi.corporation(c.id, c);
  const get = async (p: Get) => { const s = esi.get(p).then((ok) => ({ ok }), (err: Error & { code: EsiCode }) => ({ err })); await clock.advance(200); return s; };
  const ok = async (p: Get) => { const r = await get(p); assert.ok('ok' in r, 'err' in r ? `${r.err.code}: ${r.err.message}` : ''); return r.ok; };
  const err = async (p: Get) => { const r = await get(p); assert.ok('err' in r, 'expected a rejection'); return r.err; };
  return { clock, esi, ok, err };
}

test('a character without the corporation scopes gets not_permitted "has not granted" and no call is logged', async () => {
  const { esi, err } = setup({ scopes: { [READER_A]: [SCOPE_ASSETS] } });
  for (const [path, scope] of [
    [`/characters/${READER_A}/roles`, SCOPE_CORP_ROLES], [`/corporations/${CORP_A}/assets`, SCOPE_CORP_ASSETS], [`/corporations/${CORP_A}/divisions`, SCOPE_CORP_DIVISIONS],
    [`/corporations/${CORP_A}/orders`, SCOPE_CORP_ORDERS], [`/corporations/${CORP_A}/industry/jobs`, SCOPE_CORP_JOBS], [`/corporations/${CORP_A}/wallets`, SCOPE_CORP_WALLETS],
  ] as const) {
    const e = await err({ characterId: READER_A, path });
    assert.equal(e.code, 'not_permitted', path);
    assert.match(e.message, new RegExp(`character ${READER_A} has not granted ${scope.replace(/\./g, '\\.')}`), path);
  }
  const e = await err({ characterId: READER_A, path: `/corporations/${CORP_A}/assets` });
  assert.equal(e.code, 'not_permitted');
  assert.deepEqual(esi.requests, [], 'a call refused by the local scope check never reaches ESI and is not logged');
});

test('a lookup of corporation asset names without the scope is refused the same way and not logged', async () => {
  const { esi, clock } = setup({ scopes: { [READER_A]: [SCOPE_ASSETS] } });
  const p = esi.lookup({ kind: 'corporation_asset_names', characterId: READER_A, corporationId: CORP_A, ids: [1_000_004] }).then(() => 'ok', (e: Error & { code: string }) => `${e.code}: ${e.message}`);
  await clock.advance(200);
  assert.match(await p, /^not_permitted: character 9990000901 has not granted esi-assets\.read_corporation_assets\.v1/);
  assert.deepEqual(esi.requests, []);
});

test('public character: the corporation of any character, no scope, any token; an unknown character is 404', async () => {
  const { ok, esi } = setup({ scopes: { [MEMBER_B]: [] } });
  const r = await ok({ characterId: MEMBER_B, path: `/characters/${READER_A}` });
  assert.equal(r.status, 200);
  assert.equal((r.body as { corporation_id: number }).corporation_id, CORP_A);
  assert.equal((r.body as { name: string }).name, `Test Pilot ${READER_A}`);
  assert.equal((await ok({ characterId: MEMBER_B, path: `/characters/${MEMBER_B}` })).status, 200);
  assert.equal((await ok({ characterId: MEMBER_B, path: '/characters/123' })).status, 404);
  assert.equal(esi.requests.length, 3);
});

test('roles answer: the roles of the calling character only; another character id is bad_params', async () => {
  const { ok, err } = setup();
  const r = await ok({ characterId: READER_A, path: `/characters/${READER_A}/roles` });
  assert.deepEqual((r.body as { roles: string[] }).roles, ['Director', 'Accountant']);
  assert.deepEqual((await ok({ characterId: MEMBER_A, path: `/characters/${MEMBER_A}/roles` })).body, { roles: [], roles_at_hq: [], roles_at_base: [], roles_at_other: [] });
  assert.equal((await err({ characterId: READER_A, path: `/characters/${STANDBY_A}/roles` })).code, 'bad_params');
});

test('corporation assets: a Director reads, pages of pageSize with X-Pages, page past the end is 404, no page = page 1', async () => {
  const { ok } = setup({ pageSize: 2 });
  const p1 = await ok({ characterId: READER_A, path: `/corporations/${CORP_A}/assets`, query: { page: 1 } });
  assert.equal(p1.status, 200); assert.equal(p1.pages, 3);
  assert.deepEqual((p1.body as { item_id: number }[]).map((r) => r.item_id), [1_000_001, 1_000_002]);
  assert.equal(((await ok({ characterId: READER_A, path: `/corporations/${CORP_A}/assets`, query: { page: 3 } })).body as unknown[]).length, 1);
  assert.equal((await ok({ characterId: READER_A, path: `/corporations/${CORP_A}/assets`, query: { page: 4 } })).status, 404);
  assert.equal(((await ok({ characterId: READER_A, path: `/corporations/${CORP_A}/assets` })).body as unknown[]).length, 2);
});

test('a member without the role, or of another corporation, gets 403 from ESI (a logged call); the standby Director reads the same rows', async () => {
  const { ok, esi } = setup();
  const a = await ok({ characterId: MEMBER_A, path: `/corporations/${CORP_A}/assets` });
  assert.equal(a.status, 403);
  const b = await ok({ characterId: MEMBER_B, path: `/corporations/${CORP_A}/divisions` });
  assert.equal(b.status, 403, 'not a member of that corporation');
  const s = await ok({ characterId: STANDBY_A, path: `/corporations/${CORP_A}/assets` });
  assert.deepEqual(s.body, corpAssetsA());
  assert.deepEqual(esi.requests.map((r) => [r.characterId, r.status]), [[MEMBER_A, 403], [MEMBER_B, 403], [STANDBY_A, 200]]);
});

test('corporation B has no reader: its member holds no role, every corporation read is 403', async () => {
  const { ok } = setup();
  for (const path of [`/corporations/${CORP_B}/assets`, `/corporations/${CORP_B}/divisions`, `/corporations/${CORP_B}/wallets`, `/corporations/${CORP_B}/orders`, `/corporations/${CORP_B}/industry/jobs`]) {
    assert.equal((await ok({ characterId: MEMBER_B, path })).status, 403, path);
  }
});

test('divisions: hangar and wallet names; the third hangar division has none', async () => {
  const { ok } = setup();
  const r = await ok({ characterId: READER_A, path: `/corporations/${CORP_A}/divisions` });
  assert.deepEqual(r.body, divisionsA());
  assert.equal((r.body as { hangar: { division: number; name?: string }[] }).hangar[2]!.name, undefined);
});

test('wallets: seven divisions with a balance; orders and jobs by role (Accountant reads orders and wallets, a Director reads every route, D6; a member with no role reads none)', async () => {
  const { ok } = setup();
  const w = await ok({ characterId: READER_A, path: `/corporations/${CORP_A}/wallets` });
  assert.equal((w.body as unknown[]).length, 7);
  assert.equal((await ok({ characterId: READER_A, path: `/corporations/${CORP_A}/orders` })).status, 200);
  assert.equal((await ok({ characterId: STANDBY_A, path: `/corporations/${CORP_A}/wallets` })).status, 200, 'D6: a Director reads every route');
  assert.equal((await ok({ characterId: STANDBY_A, path: `/corporations/${CORP_A}/orders` })).status, 200);
  assert.equal((await ok({ characterId: MEMBER_A, path: `/corporations/${CORP_A}/wallets` })).status, 403, 'no role, no read');
  assert.equal((await ok({ characterId: MEMBER_A, path: `/corporations/${CORP_A}/orders` })).status, 403);
});

test('jobs: the active ones without include_completed, all with it; pages of pageSize', async () => {
  const { esi, clock, ok } = setup({ pageSize: 2 });
  esi.setRoles(READER_A, ['Director', 'Factory_Manager']);
  const path = `/corporations/${CORP_A}/industry/jobs`;
  const active = await ok({ characterId: READER_A, path, query: { page: 1 } });
  assert.equal(active.status, 200);
  assert.deepEqual((active.body as { status: string }[]).map((j) => j.status), ['active', 'active']);
  assert.equal(active.pages, 1);
  const all = await ok({ characterId: READER_A, path, query: { page: 1, include_completed: true } });
  assert.equal(all.pages, 2);
  assert.equal(((await ok({ characterId: READER_A, path, query: { page: 2, include_completed: true } })).body as { status: string }[])[0]!.status, 'delivered');
  void clock;
});

test('query keys: only the keys the broker allows per corporation route', async () => {
  const { err } = setup();
  assert.equal((await err({ characterId: READER_A, path: `/corporations/${CORP_A}/divisions`, query: { page: 1 } })).code, 'bad_params');
  assert.equal((await err({ characterId: READER_A, path: `/corporations/${CORP_A}/assets`, query: { include_completed: true } })).code, 'bad_params');
  assert.equal((await err({ characterId: READER_A, path: `/corporations/${CORP_A}/assets/` })).code, 'bad_params', 'a trailing slash is refused');
  assert.equal((await err({ characterId: READER_A, path: `/corporations/${CORP_A}/assets`, query: { page: 0 } })).code, 'bad_params');
});

test('corporation asset names: a Director reads the names of corporation assets; an unknown id is 404; a plain member is 403; corporationId is required for the corporation kinds only', async () => {
  const { esi, clock } = setup();
  const look = async (p: Parameters<FakeEsi['lookup']>[0]) => { const s = esi.lookup(p).then((ok) => ({ ok }), (e: Error & { code: EsiCode }) => ({ e })); await clock.advance(200); return s; };
  const r = await look({ kind: 'corporation_asset_names', characterId: READER_A, corporationId: CORP_A, ids: [1_000_004, 1_000_003] });
  assert.ok('ok' in r);
  assert.deepEqual(r.ok.body, [{ item_id: 1_000_004, name: CORP_A_NAMES[1_000_004] }, { item_id: 1_000_003, name: 'None' }]);
  const u = await look({ kind: 'corporation_asset_names', characterId: READER_A, corporationId: CORP_A, ids: [42] });
  assert.ok('ok' in u); assert.equal(u.ok.status, 404);
  const m = await look({ kind: 'corporation_asset_names', characterId: MEMBER_A, corporationId: CORP_A, ids: [1_000_004] });
  assert.ok('ok' in m); assert.equal(m.ok.status, 403);
  const no = await look({ kind: 'corporation_asset_names', characterId: READER_A, ids: [1_000_004] });
  assert.ok('e' in no); assert.equal(no.e.code, 'bad_params');
  const extra = await look({ kind: 'character_asset_names', characterId: READER_A, corporationId: CORP_A, ids: [1] });
  assert.ok('e' in extra); assert.equal(extra.e.code, 'bad_params');
});

test('the call log: the corporation routes are logged with the character that signed them, and the plain character routes still work beside them', async () => {
  const { esi, ok } = setup();
  await ok({ characterId: READER_A, path: `/corporations/${CORP_A}/wallets` });
  await ok({ characterId: STANDBY_A, path: `/characters/${READER_A}` });
  assert.deepEqual(esi.requests.map((r) => [r.characterId, r.path, r.status]), [[READER_A, `/corporations/${CORP_A}/wallets`, 200], [STANDBY_A, `/characters/${READER_A}`, 200]]);
});

test('permissions fake: get gives granted and declined; request validates, answers, and a grant reaches the fake ESI plugin check', async () => {
  const h = fakeHost({ characters: corpWorld().characters, permissions: { required: [SCOPE_ASSETS], optional: ALL } });
  for (const a of corpWorld().accounts) h.esi.account(a.id, { scopes: [SCOPE_ASSETS, ...ALL], corporationId: a.corporationId, roles: a.roles });
  h.esi.corporation(CORP_A, corpWorld().corporations[0]!);
  assert.deepEqual(await h.permissions.get(), { granted: {}, declined: { esi: [...ALL].sort() } });
  const refused = h.esi.get({ characterId: READER_A, path: `/corporations/${CORP_A}/assets` }).then(() => 'ok', (e: Error & { code: string }) => `${e.code}: ${e.message}`);
  await h.clock.advance(200);
  assert.match(await refused, /^not_permitted: the plugin's manifest does not list esi-assets\.read_corporation_assets\.v1/);
  assert.equal(h.esi.requests.length, 0);
  await assert.rejects(h.permissions.request({ esi: ['esi-skills.read_skills.v1'] }), { code: 'bad_params' });
  await assert.rejects(h.permissions.request({ esi: [] }), { code: 'bad_params' });
  assert.equal(await h.permissions.request({ esi: [SCOPE_CORP_ASSETS] }), 'granted');
  assert.deepEqual(await h.permissions.get(), { granted: { esi: [SCOPE_CORP_ASSETS] }, declined: { esi: ALL.filter((s) => s !== SCOPE_CORP_ASSETS).sort() } });
  assert.equal(await h.permissions.request({ esi: [SCOPE_CORP_ASSETS] }), 'granted', 'granted already: no question');
  const okp = h.esi.get({ characterId: READER_A, path: `/corporations/${CORP_A}/assets` }); await h.clock.advance(200);
  assert.equal((await okp).status, 200);
  h.permissions.answer = 'declined';
  assert.equal(await h.permissions.request({ esi: [SCOPE_CORP_DIVISIONS] }), 'declined');
  assert.deepEqual(h.permissions.requests, [[SCOPE_CORP_ASSETS], [SCOPE_CORP_ASSETS], [SCOPE_CORP_DIVISIONS]]);
});

test('characters fake: open records the call (character, reauth) and answers true; an unknown character is not_found', async () => {
  const h = fakeHost({ characters: corpWorld().characters });
  assert.equal(await h.characters.open!({ characterId: READER_A, reauth: true }), true);
  assert.equal(await h.characters.open!(), true);
  await assert.rejects(h.characters.open!({ characterId: 1 }), { code: 'not_found' });
  await assert.rejects(h.characters.open!({ reauth: true }), { code: 'bad_params' });
  assert.deepEqual(h.characters.opened, [{ characterId: READER_A, reauth: true }, {}]);
});
