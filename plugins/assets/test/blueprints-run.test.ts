// The blueprint kinds end to end through the engine on the fake ESI and the real store engine: paging, kinds from `quantity`,
// the hourly timer, a missing scope (no call, `scope_missing`), the corporation reader rules (`No role` without a call, a missing corporation scope), the stale delete of a complete
// read only, and two follow-ups: (a) an orphan corporation blueprint is cleaned up, (b) the reader's blueprint rows survive an asset sync. Virtual time; every id is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { builtinRunners } from '../src/sync/runners.js';
import { blueprintOf } from '../src/sync/blueprints-run.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import {
  SCOPE_ASSETS, SCOPE_BLUEPRINTS, SCOPE_CORP_ASSETS, SCOPE_CORP_BLUEPRINTS, SCOPE_CORP_DIVISIONS, SCOPE_CORP_JOBS, SCOPE_CORP_ORDERS, SCOPE_CORP_ROLES, SCOPE_CORP_WALLETS,
  type EsiBlueprintRow,
} from './fakes/esi.js';
import { CORP_A, READER_A, STANDBY_A, corpWorld } from './fixtures/corp.js';
import { T0, pressStart, testPack } from './helpers/rig.js';

const HOUR = 3_600_000;
const CORP_ALL = [SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_ROLES, SCOPE_CORP_DIVISIONS, SCOPE_CORP_ORDERS, SCOPE_CORP_JOBS, SCOPE_CORP_WALLETS];
const CHAR = 9_990_000_951;

const bp = (item: number, o: Partial<EsiBlueprintRow> = {}): EsiBlueprintRow =>
  ({ item_id: item, type_id: 999_001, location_id: 60_003_760, location_flag: 'Hangar', quantity: -1, material_efficiency: 10, time_efficiency: 20, runs: -1, ...o });
const list = (n: number, from = 5_000_001, o: Partial<EsiBlueprintRow> = {}): EsiBlueprintRow[] => Array.from({ length: n }, (_, i) => bp(from + i, o));

interface Rig { h: FakeHost; store: Store; engine: Engine }
async function rig(o: { scopes?: string[]; chars?: number[]; corp?: boolean; pageSize?: number; blueprints?: EsiBlueprintRow[]; corpBlueprints?: EsiBlueprintRow[]; roles?: Record<number, string[]> } = {}): Promise<Rig> {
  const w = corpWorld();
  const ids = o.chars ?? [CHAR];
  const h = fakeHost({ start: T0, characters: ids.map((id) => ({ id, name: `Test Pilot ${id}` })), esi: { pageSize: o.pageSize ?? 2 } });
  for (const id of ids) {
    const a = w.accounts.find((x) => x.id === id);
    h.esi.account(id, {
      scopes: o.scopes ?? [SCOPE_ASSETS, SCOPE_BLUEPRINTS, ...(o.corp ? CORP_ALL : [])], corporationId: a?.corporationId, roles: o.roles?.[id] ?? a?.roles ?? [],
      ...(a ? { birthday: a.birthday } : {}), business: { blueprints: o.blueprints ?? [] },
    });
  }
  for (const c of w.corporations) h.esi.corporation(c.id, { ...c, blueprints: c.id === CORP_A ? o.corpBlueprints ?? [] : [] });
  const store = await openStore(h.db);
  await pressStart(h);
  const engine = new Engine({
    store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => testPack(), runners: builtinRunners(),
    ...(o.corp ? { corporations: async () => true } : {}),
  });
  return { h, store, engine };
}
async function advance(r: Rig, ms: number, step = 1000): Promise<void> { for (let t = 0; t < ms; t += step) await r.h.clock.advance(step); }
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map((x) => ({ ...x }));
const count = (r: Rig, where: string): number => Number(all(r, `SELECT count(*) AS n FROM blueprint WHERE ${where}`)[0]!.n);
const state = (r: Rig, owner: number, kind: string, subject = owner): Record<string, unknown> | undefined =>
  all(r, `SELECT * FROM sync_state WHERE owner_char_id = ${owner} AND kind = '${kind}' AND subject_id = ${subject}`)[0];
const calls = (r: Rig, re: RegExp): number => r.h.esi.requests.filter((x) => re.test(x.path)).length;

test('registry: `blueprints` is a character kind with the ESI cache timer, `corp_blueprints` a lazy corporation kind with the same', () => {
  const by = new Map(builtinRunners().map((x) => [x.kind, x]));
  assert.equal(by.get('blueprints')?.timerS, 3600);
  assert.equal(by.get('blueprints')?.corp, undefined);
  assert.equal(by.get('corp_blueprints')?.timerS, 3600);
  assert.deepEqual(by.get('corp_blueprints')?.corp, { lazy: true });
});

test('blueprintOf: a row needs every integer field and a flag; anything else is malformed', () => {
  assert.deepEqual(blueprintOf({ ...bp(1) }), { itemId: 1, typeId: 999_001, locationId: 60_003_760, locationFlag: 'Hangar', quantity: -1, me: 10, te: 20, runs: -1 });
  assert.equal(blueprintOf({ ...bp(1), runs: undefined } as never), null);
  assert.equal(blueprintOf({ ...bp(1), location_flag: 5 } as never), null);
});

test('the kinds come from `quantity` (-1 original, -2 copy, n a stack) and every page is read: 5 rows in pages of 2 are 3 calls', async () => {
  const rows = [bp(1), bp(2, { quantity: -2, runs: 30, material_efficiency: 9, time_efficiency: 18 }), bp(3, { quantity: 3, material_efficiency: 0, time_efficiency: 0 }), bp(4), bp(5)];
  const r = await rig({ blueprints: rows });
  await r.engine.start();
  await advance(r, 60_000);
  assert.equal(state(r, CHAR, 'blueprints')?.state, 'ok');
  assert.equal(calls(r, /blueprints$/), 3);
  assert.deepEqual(all(r, `SELECT item_id, quantity, me, te, runs, holder_kind, holder_id FROM blueprint WHERE owner_char_id = ${CHAR} ORDER BY item_id`).map((x) => [x.item_id, x.quantity, x.me, x.te, x.runs, x.holder_kind, x.holder_id]),
    [[1, -1, 10, 20, -1, 'char', CHAR], [2, -2, 9, 18, 30, 'char', CHAR], [3, 3, 0, 0, -1, 'char', CHAR], [4, -1, 10, 20, -1, 'char', CHAR], [5, -1, 10, 20, -1, 'char', CHAR]]);
});

test('pacing: the next read is due after ESI\'s 3600 s cache age (an hour, not before), and it reads again then', async () => {
  const r = await rig({ blueprints: list(2) });
  await r.engine.start();
  await advance(r, 60_000);
  const row = state(r, CHAR, 'blueprints')!;
  assert.ok(Number(row.next_due_at) - Number(row.last_ok_at) >= HOUR, 'due no sooner than an hour after the read');
  const first = calls(r, /blueprints$/);
  await advance(r, 30 * 60_000, 10_000);
  assert.equal(calls(r, /blueprints$/), first, 'nothing inside the hour');
  await advance(r, 40 * 60_000, 10_000);
  assert.ok(calls(r, /blueprints$/) > first, 'read again after the hour');
});

test('a blueprint ESI no longer lists goes after a complete read; a read that fails after page 1 removes nothing', async () => {
  const r = await rig({ blueprints: list(5) });
  await r.engine.start();
  await advance(r, 60_000);
  assert.equal(count(r, `owner_char_id = ${CHAR}`), 5);
  r.h.esi.mutateBusiness(CHAR, 'blueprints', (rows) => { rows.splice(0, 2); });
  r.h.esi.fault({ path: /blueprints$/, page: 2 }, { status: 500 });
  await advance(r, 70 * 60_000, 10_000);
  assert.equal(count(r, `owner_char_id = ${CHAR}`), 5, 'page 2 failed: the list is incomplete, nothing is removed');
  r.h.esi.clearFaults();
  await advance(r, 3 * HOUR, 10_000);
  assert.equal(count(r, `owner_char_id = ${CHAR}`), 3, 'a complete read drops the two it no longer lists');
});

test('without the scope the job is scope_missing and no blueprint request is made (the tab falls back to the asset rows)', async () => {
  const r = await rig({ scopes: [SCOPE_ASSETS], blueprints: list(3) });
  await r.engine.start();
  await advance(r, 60_000);
  assert.equal(state(r, CHAR, 'blueprints')?.state, 'scope_missing');
  assert.equal(calls(r, /blueprints$/), 0);
  assert.equal(count(r, '1'), 0);
});

test('a corporation reader (Director) reads the corporation list: holder kind corp, owned by the reader', async () => {
  const r = await rig({ corp: true, chars: [READER_A], scopes: [...CORP_ALL, SCOPE_CORP_BLUEPRINTS], corpBlueprints: list(3, 7_000_001, { quantity: -2, runs: 10 }) });
  await r.engine.start();
  await advance(r, 180_000);
  assert.equal(state(r, READER_A, 'corp_blueprints', CORP_A)?.state, 'ok');
  assert.equal(count(r, `holder_kind = 'corp' AND holder_id = ${CORP_A} AND owner_char_id = ${READER_A}`), 3);
  assert.equal(calls(r, /^\/corporations\/\d+\/blueprints$/), 2, 'three rows in pages of two');
});

test('No role: a reader without the Director role gets no_role from its roles with no request; a 403 would be the same state', async () => {
  const r = await rig({ corp: true, chars: [READER_A], scopes: [...CORP_ALL, SCOPE_CORP_BLUEPRINTS], roles: { [READER_A]: ['Accountant'] }, corpBlueprints: list(3, 7_000_001) });
  await r.engine.start();
  await advance(r, 180_000);
  assert.equal(state(r, READER_A, 'corp_blueprints', CORP_A)?.state, 'no_role');
  assert.equal(state(r, READER_A, 'corp_blueprints', CORP_A)?.error_code, 'roles');
  assert.equal(calls(r, /^\/corporations\/\d+\/blueprints$/), 0);
  assert.equal(count(r, "holder_kind = 'corp'"), 0);
});

test('No permission: a Director whose token lacks the corporation blueprint scope has scope_missing for that kind only; the other corporation data keeps syncing', async () => {
  const r = await rig({ corp: true, chars: [READER_A], corpBlueprints: list(3, 7_000_001) });
  // the token of the reader holds every corporation scope except the blueprint one (the default of `rig` for a corp run)
  await r.engine.start();
  await advance(r, 180_000);
  assert.equal(state(r, READER_A, 'corp_blueprints', CORP_A)?.state, 'scope_missing');
  assert.equal(state(r, READER_A, 'corp_divisions', CORP_A)?.state, 'ok');
  assert.equal(calls(r, /^\/corporations\/\d+\/blueprints$/), 0);
});

// Carry (a): an orphan corporation blueprint is cleaned up.
test('carry (a): a character that left its corporation loses the corporation blueprints it read', async () => {
  const r = await rig({ corp: true, chars: [READER_A], scopes: [...CORP_ALL, SCOPE_CORP_BLUEPRINTS, SCOPE_BLUEPRINTS], corpBlueprints: list(3, 7_000_001) });
  await r.engine.start();
  await advance(r, 180_000);
  assert.equal(count(r, `holder_kind = 'corp' AND holder_id = ${CORP_A}`), 3);
  r.h.esi.setCorporation(READER_A, 9_990_000_002);
  await advance(r, 25 * HOUR, 10_000);
  assert.equal(count(r, `holder_kind = 'corp' AND holder_id = ${CORP_A}`), 0, 'the corporation it left has none of its rows');
});

test('carry (a): when the reader changes, the former reader\'s corporation blueprints are gone and the new reader\'s list stands', async () => {
  const r = await rig({ corp: true, chars: [READER_A, STANDBY_A], scopes: [...CORP_ALL, SCOPE_CORP_BLUEPRINTS, SCOPE_BLUEPRINTS], corpBlueprints: list(3, 7_000_001) });
  await r.engine.start();
  await advance(r, 180_000);
  assert.equal(count(r, `holder_kind = 'corp' AND owner_char_id = ${READER_A}`), 3);
  r.h.esi.setRoles(READER_A, []); // the reader loses its role: the next 403 hands the corporation to the standby Director
  await advance(r, 3 * HOUR, 10_000);
  assert.equal(count(r, `holder_kind = 'corp' AND owner_char_id = ${READER_A}`), 0, 'no row of the former reader');
  assert.equal(count(r, `holder_kind = 'corp' AND owner_char_id = ${STANDBY_A}`), 3, 'the new reader read the list');
});

// Carry (b): an asset sync never removes the reader's blueprint rows.
test('carry (b): the current reader\'s blueprint rows survive an asset sync (personal and corporation)', async () => {
  const r = await rig({ corp: true, chars: [READER_A], scopes: [...CORP_ALL, SCOPE_CORP_BLUEPRINTS, SCOPE_BLUEPRINTS], blueprints: list(2), corpBlueprints: list(3, 7_000_001) });
  await r.engine.start();
  await advance(r, 180_000);
  assert.equal(count(r, `owner_char_id = ${READER_A}`), 5);
  const before = calls(r, /\/assets$/);
  r.h.esi.mutate(READER_A, (rows) => { rows.push({ item_id: 123, type_id: 34, quantity: 1, location_id: 60_003_760, location_type: 'station', location_flag: 'Hangar', is_singleton: false }); });
  r.h.esi.mutateCorporation(CORP_A, (c) => { c.assets.push({ item_id: 1_000_099, type_id: 34, quantity: 1, location_id: 1_000_001, location_type: 'item', location_flag: 'CorpSAG1', is_singleton: false }); });
  await advance(r, 70 * 60_000, 10_000);
  assert.ok(calls(r, /\/assets$/) > before, 'an asset sync ran');
  assert.equal(count(r, `owner_char_id = ${READER_A}`), 5, 'the blueprint rows are still there');
  assert.equal(count(r, `holder_kind = 'corp' AND owner_char_id = ${READER_A}`), 3);
});

test('BP-6 to BP-8: the run says `page k of n` as it reads, and a failure after page 1 is persisted as `incomplete` (`page 2 of 3`) with the pages read kept', async () => {
  const r = await rig({ blueprints: list(5) });
  const pages: string[] = [];
  r.engine.events.on((e) => { if (e.type === 'page' && e.job.kind === 'blueprints') pages.push(`${e.k}/${e.n}`); });
  r.h.esi.fault({ path: /blueprints$/, page: 2 }, { status: 500 });
  await r.engine.start();
  await advance(r, 60_000);
  assert.equal(state(r, CHAR, 'blueprints')?.state, 'incomplete');
  assert.equal(state(r, CHAR, 'blueprints')?.error_note, 'page 2 of 3');
  assert.equal(count(r, `owner_char_id = ${CHAR}`), 2, 'page 1 is kept');
  assert.deepEqual(pages, ['1/3']);
  r.h.esi.clearFaults();
  await advance(r, 3 * HOUR, 10_000);
  assert.equal(state(r, CHAR, 'blueprints')?.state, 'ok');
  assert.ok(pages.includes('3/3'));
});

test('review 3: the scope goes (a later run is refused locally): the character\'s personal blueprint rows are deleted, the corporation rows stay', async () => {
  const r = await rig({ corp: true, chars: [READER_A], scopes: [...CORP_ALL, SCOPE_CORP_BLUEPRINTS, SCOPE_BLUEPRINTS], blueprints: list(2), corpBlueprints: list(3, 7_000_001) });
  await r.engine.start();
  await advance(r, 180_000);
  assert.equal(count(r, "holder_kind = 'char'"), 2);
  assert.equal(count(r, "holder_kind = 'corp'"), 3);
  r.h.esi.setScopes(READER_A, [...CORP_ALL, SCOPE_CORP_BLUEPRINTS]);
  await advance(r, 70 * 60_000, 10_000);
  assert.equal(state(r, READER_A, 'blueprints')?.state, 'scope_missing');
  assert.equal(count(r, "holder_kind = 'char'"), 0, 'the personal rows left with the access');
  assert.equal(count(r, "holder_kind = 'corp'"), 3, 'the corporation rows are the corporation\'s: they stay');
});

test('review minor: a 404 past page 1 keeps every stored blueprint (the read is partial, nothing is deleted) and the corporation list likewise', async () => {
  const r = await rig({ corp: true, chars: [READER_A], scopes: [...CORP_ALL, SCOPE_CORP_BLUEPRINTS, SCOPE_BLUEPRINTS], blueprints: list(5), corpBlueprints: list(5, 7_000_001) });
  await r.engine.start();
  await advance(r, 180_000);
  assert.equal(count(r, "holder_kind = 'char'"), 5);
  assert.equal(count(r, "holder_kind = 'corp'"), 5);
  r.h.esi.fault({ path: /blueprints$/, page: 2 }, { status: 404 });
  await advance(r, 70 * 60_000, 10_000);
  assert.equal(count(r, "holder_kind = 'char'"), 5, 'page 2 is gone: the rows of the pages not read stay');
  assert.equal(count(r, "holder_kind = 'corp'"), 5);
  assert.equal(state(r, READER_A, 'blueprints')?.state, 'ok');
});

test('review minor: a character without the optional group is quiet: no attention event for its scope_missing', async () => {
  const r = await rig({ scopes: [SCOPE_ASSETS], blueprints: list(3) });
  const seen: string[] = [];
  r.engine.events.on((e) => { if (e.type === 'attention') seen.push(`${e.job.kind}:${e.state}`); });
  await r.engine.start();
  await advance(r, 60_000);
  assert.equal(state(r, CHAR, 'blueprints')?.state, 'scope_missing');
  assert.deepEqual(seen.filter((x) => x.startsWith('blueprints')), []);
});
