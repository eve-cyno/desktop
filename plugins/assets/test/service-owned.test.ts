// The `assets.owned` service, methods `status` and `owned`, and its refusals: the `SV` tests and the service part of the privacy check. Every call goes through the
// services broker fake (manifest schemas, Ajv 2020, 256 KiB caps) with an attested `ctx`, except where a test calls a handler directly to show it does not
// trust the broker (step 4). `worth` sums are in service-worth.test.ts, the page boot in service-boot.test.ts, the timing in l6-owned.large.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_MAX_BYTES, OWNED_MESSAGES, OWNER_MAX_TYPES, STORE_WAIT_MS } from '../src/service/owned.js';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { SERVICE_MAX_BYTES } from './fakes/services.js';
import { fakeHost } from './fakes/host.js';
import { FakeSettings } from './fakes/settings.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, type EsiAssetRow } from './fakes/esi.js';
import { characterA, generate } from './fixtures/assets.js';
import { T } from './fixtures/packs.js';
import { CHAR_A, CHAR_B, EXPECT, HOUR, JITA, T0, TYPE } from './fixtures/worth.js';
import { pressStart, testPack } from './helpers/rig.js';
import {
  CONSUMER, LOG_LINE, NAMES, call, ctxOf, nameOf, placeAndItemIds, referenceItems, refused, scanAnswer, seedAssets, seedExpectPoints, seedPoint,
  seedSync, simplePoint, world,
} from './helpers/owned.js';

const A = CHAR_A, B = CHAR_B;
/** Synced and listed, never in the default ctx. */
const X = 9003;
/** Listed and attested, with assets rows but no `assets` sync_state row (only a wallet row). */
const Z = 9004;
/** The hand fixture's owner in the sums test. */
const H = 9005;
const UNOWNED = 123456;
const M = OWNED_MESSAGES;
const range = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => from + i);
const typesOf = (w: { db: { raw: { prepare(s: string): { all(): unknown[] } } } }): number[] =>
  (w.db.raw.prepare('SELECT DISTINCT type_id AS t FROM asset ORDER BY type_id').all() as { t: number }[]).map((r) => Number(r.t));

// ---------------------------------------------------------------- schemas

test('SV1: params and results of status, owned and worth (both by values) validate against plugin.json; the broker refuses nothing', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  const types = [...typesOf(w), UNOWNED];
  await call(w, 'status', {});
  await call(w, 'status', { characterIds: [A] });
  await call(w, 'owned', { typeIds: types });
  await call(w, 'owned', { typeIds: types, by: 'total' });
  await call(w, 'owned', { typeIds: types, by: 'owner', characterIds: [A, B] });
  await call(w, 'worth', {});
  await call(w, 'worth', { by: 'owner' });
  await call(w, 'owned', { typeIds: range(1, 1000) });
  await call(w, 'owned', { typeIds: range(1, OWNER_MAX_TYPES), by: 'owner' });
  assert.deepEqual(w.services.log.map((r) => [r.method, r.outcome, r.refusal ?? null]), [
    ['status', 'ok', null], ['status', 'ok', null], ['owned', 'ok', null], ['owned', 'ok', null], ['owned', 'ok', null], ['worth', 'ok', null], ['worth', 'ok', null],
    ['owned', 'ok', null], ['owned', 'ok', null],
  ]);
});

test('SV1: an extra property, a duplicate id, 1 001 type ids and 101 character ids are bad_params at the broker; 101 type ids by owner at the handler', async () => {
  const w = await world();
  const atBroker: [string, unknown][] = [
    ['status', { foo: 1 }], ['owned', { typeIds: [34], extra: true }], ['worth', { by: 'total', x: 1 }],
    ['owned', { typeIds: [34, 34] }], ['status', { characterIds: [A, A] }],
    ['owned', { typeIds: range(1, 1001) }], ['worth', { characterIds: range(1, 101) }], ['owned', { typeIds: [34], characterIds: range(1, 101) }],
  ];
  for (const [method, params] of atBroker) {
    await refused(call(w, method as 'status', params), 'bad_params');
    assert.equal(w.services.log.at(-1)!.refusal, 'params_invalid', `${method} ${JSON.stringify(params).slice(0, 60)} is the broker's refusal`);
  }
  await refused(call(w, 'owned', { typeIds: range(1, OWNER_MAX_TYPES + 1), by: 'owner' }), 'bad_params', M.ownerTypes);
  assert.equal(w.services.log.at(-1)!.refusal, undefined, 'the schema lets 101 type ids by owner through: the handler refuses');
});

test('SV1 / 4.3 step 4: a handler called directly refuses what the schema should have refused (it never trusts the broker)', async () => {
  const w = await world();
  const ctx = ctxOf([A, B]);
  const cases: [keyof typeof w.svc, unknown, string][] = [
    ['status', null, M.badParams], ['status', [], M.badParams], ['status', 'x', M.badParams], ['status', { characterIds: [] }, M.badParams],
    ['status', { characterIds: [0] }, M.badParams], ['status', { characterIds: [1.5] }, M.badParams], ['status', { characterIds: [String(A)] }, M.badParams],
    ['status', { characterIds: range(1, 101) }, M.badParams], ['status', { extra: 1 }, M.badParams], ['status', { characterIds: [A, A] }, M.duplicateIds],
    ['owned', {}, M.badParams], ['owned', { typeIds: [] }, M.badParams], ['owned', { typeIds: [-1] }, M.badParams], ['owned', { typeIds: [2 ** 53] }, M.badParams],
    ['owned', { typeIds: range(1, 1001) }, M.badParams], ['owned', { typeIds: [34], by: 'place' }, M.badParams],
    ['owned', { typeIds: [34, 34] }, M.duplicateIds], ['owned', { typeIds: [34], characterIds: [B, B] }, M.duplicateIds],
    ['owned', { typeIds: range(1, OWNER_MAX_TYPES + 1), by: 'owner' }, M.ownerTypes],
    ['worth', { by: 1 }, M.badParams], ['worth', { by: 'owner', x: 1 }, M.badParams], ['worth', { characterIds: 'all' }, M.badParams],
  ];
  for (const [method, params, message] of cases) {
    if (method === 'register') continue;
    await refused(w.svc[method](params, CONSUMER, ctx), 'bad_params', message);
  }
  assert.ok(Object.values(M).every((m) => !/\d/.test(m)), 'no fixed text holds a digit');
});

// ---------------------------------------------------------------- sums

/** The hand fixture (stacks, cargo, a fitted module, nested containers, Asset Safety, a blueprint copy, a type with no pack entry) on H, plus ties. */
function seedHand(w: { db: Parameters<typeof seedAssets>[0] }): void {
  seedSync(w.db, H);
  seedAssets(w.db, H, characterA().map((r) => ({
    item_id: r.item_id, type_id: r.type_id, quantity: r.quantity, location_id: r.location_id, location_type: r.location_type, location_flag: r.location_flag,
    is_copy: r.is_blueprint_copy ? 1 : 0,
  })));
  // a tie on laser2: A 7 and H 7 below B 9 (quantity desc, then character id asc)
  seedAssets(w.db, A, [{ item_id: 90_001, type_id: T.laser2, quantity: 7 }]);
  seedAssets(w.db, B, [{ item_id: 90_002, type_id: T.laser2, quantity: 4 }, { item_id: 90_003, type_id: T.laser2, quantity: 5 }]);
  seedAssets(w.db, H, [{ item_id: 90_004, type_id: T.laser2, quantity: 7 }]);
}

test('SV2: owned equals a direct SUM per type over every row (stacks, cargo, fitted, nested, Asset Safety, copies); unowned left out; order as asked', async () => {
  const w = await world({ chars: [A, B, H] });
  seedHand(w);
  const ctx = ctxOf([A, B, H]);
  const asked = [UNOWNED, TYPE.bpc, T.tritanium, T.mexallon, T.shieldExtender, TYPE.typeM, T.laser2, T.isogen, T.rifter, 777_777, T.drake];
  const r = await call(w, 'owned', { typeIds: asked }, { ctx });
  assert.deepEqual(r.items, referenceItems(w.db, [A, B, H], asked, 'total'));
  assert.deepEqual(r.items.map((i: { typeId: number }) => i.typeId), asked.filter((t) => t !== UNOWNED && t !== 777_777), 'the order asked; unowned types are absent');
  // hand-checked figures: Tritanium = A 1 000 + B 200 + H (120 000 + 40 000 + 77 + 1); the BPC = A's two copies + H's one
  const q = new Map<number, number>(r.items.map((i: { typeId: number; quantity: number }) => [i.typeId, i.quantity]));
  assert.equal(q.get(T.tritanium), 1_000 + 200 + 120_000 + 40_000 + 77 + 1);
  assert.equal(q.get(TYPE.bpc), 3);
  assert.equal(q.get(T.shieldExtender), 2 + 1, "A's stack of two and H's fitted module");
  assert.equal(q.get(TYPE.typeM), 5 + 3, 'a type with no pack entry still counts');
  assert.equal(q.get(T.mexallon), 300, 'three containers down');
  assert.ok(r.items.every((i: object) => !('owners' in i)), 'no owners key by total');
});

test('SV2: by owner, owners are sorted by quantity desc then character id asc, and list only owners with some', async () => {
  const w = await world({ chars: [A, B, H] });
  seedHand(w);
  const ctx = ctxOf([A, B, H]);
  const asked = [T.laser2, T.tritanium, T.mammoth, UNOWNED];
  const r = await call(w, 'owned', { typeIds: asked, by: 'owner' }, { ctx });
  assert.deepEqual(r.items, referenceItems(w.db, [A, B, H], asked, 'owner'));
  assert.deepEqual(r.items[0], { typeId: T.laser2, quantity: 23, owners: [{ characterId: B, quantity: 9 }, { characterId: A, quantity: 7 }, { characterId: H, quantity: 7 }] });
  assert.deepEqual(r.items[2], { typeId: T.mammoth, quantity: 1, owners: [{ characterId: H, quantity: 1 }] }, 'A and B own no Mammoth: not listed with 0');
});

test('SV2: status and owned carry asOf (oldest snapshot), characters and complete; before the first sync ready is false and items empty, not an error', async () => {
  const w = await world({ chars: [A, B, H] });
  seedSync(w.db, H, { lastOkAt: T0 + 30 * 60_000, dataAsOf: T0 - HOUR });
  const ctx = ctxOf([A, B, H]);
  assert.deepEqual(await call(w, 'status', {}, { ctx }), { ready: true, characters: 3, complete: true, asOf: T0 - HOUR });
  const o = await call(w, 'owned', { typeIds: [T.tritanium] }, { ctx });
  assert.deepEqual({ asOf: o.asOf, characters: o.characters, complete: o.complete }, { asOf: T0 - HOUR, characters: 3, complete: true });

  const fresh = await world({ worth: false, chars: [A, B] });
  seedSync(fresh.db, A, { lastOkAt: null, dataAsOf: null });
  seedSync(fresh.db, B, { lastOkAt: null, dataAsOf: null });
  assert.deepEqual(await call(fresh, 'status'), { ready: false, characters: 2, complete: false, asOf: null });
  assert.deepEqual(await call(fresh, 'owned', { typeIds: [T.tritanium] }), { asOf: null, characters: 2, complete: false, items: [] });

  // one of two synced: ready, not complete, asOf from the synced one only
  seedSync(fresh.db, A, { lastOkAt: T0, dataAsOf: T0 - 5 * 60_000 });
  assert.deepEqual(await call(fresh, 'status'), { ready: true, characters: 2, complete: false, asOf: T0 - 5 * 60_000 });
});

// ---------------------------------------------------------------- characters counted

/** X synced and listed but outside the default ctx; Z listed and attested, with rows but no assets sync_state row; a corp holder on A. */
async function sv3World(): Promise<Awaited<ReturnType<typeof world>>> {
  const w = await world({ chars: [A, B, X, Z] });
  seedSync(w.db, X);
  seedAssets(w.db, X, [{ item_id: 80_001, type_id: T.tritanium, quantity: 5_000 }]);
  seedSync(w.db, Z, { kind: 'wallet' });
  seedAssets(w.db, Z, [{ item_id: 80_002, type_id: T.tritanium, quantity: 7_000 }]);
  seedAssets(w.db, A, [{ item_id: 80_003, type_id: T.tritanium, quantity: 999_999 }], { kind: 'corp', id: 98_000_001 });
  return w;
}
const tritOf = (r: { items: { typeId: number; quantity: number }[] }): number | undefined => r.items.find((i) => i.typeId === T.tritanium)?.quantity;

test('SV3: a ctx narrower than the synced owners counts only the ctx', async () => {
  const w = await sv3World();
  const r = await call(w, 'owned', { typeIds: [T.tritanium] }, { ctx: ctxOf([A]) });
  assert.equal(r.characters, 1);
  assert.equal(tritOf(r), 1_000);
  assert.deepEqual(await call(w, 'status', {}, { ctx: ctxOf([A, B]) }), { ready: true, characters: 2, complete: true, asOf: T0 }, 'X is synced and listed, not attested');
});

test('SV3: characterIds outside the ctx are dropped and never widen it; unknown ids are dropped without a word', async () => {
  const w = await sv3World();
  const r = await call(w, 'owned', { typeIds: [T.tritanium], characterIds: [A, X, 424_242] }, { ctx: ctxOf([A]) });
  assert.equal(r.characters, 1);
  assert.equal(tritOf(r), 1_000);
  assert.deepEqual(await call(w, 'status', { characterIds: [X] }, { ctx: ctxOf([A]) }), { ready: false, characters: 0, complete: false, asOf: null });
  assert.deepEqual(await call(w, 'owned', { typeIds: [T.tritanium], characterIds: [B] }, { ctx: ctxOf([A, B]) }).then((x) => [x.characters, tritOf(x)]), [1, 200], 'a filter narrows');
});

test('SV3: a character the host no longer lists is never counted, even when attested', async () => {
  const w = await sv3World();
  w.characters.set([A].map((id) => ({ id, name: nameOf(id) })));
  const r = await call(w, 'owned', { typeIds: [T.tritanium] }, { ctx: ctxOf([A, B]) });
  assert.equal(r.characters, 1);
  assert.equal(tritOf(r), 1_000);
});

test('SV3: an attested, listed character without an assets sync_state row is not counted; corporation holder rows never count', async () => {
  const w = await sv3World();
  const ctx = ctxOf([A, B, Z]);
  assert.deepEqual(await call(w, 'status', {}, { ctx }), { ready: true, characters: 2, complete: true, asOf: T0 });
  const r = await call(w, 'owned', { typeIds: [T.tritanium], by: 'owner' }, { ctx });
  assert.deepEqual(r.items, [{ typeId: T.tritanium, quantity: 1_200, owners: [{ characterId: A, quantity: 1_000 }, { characterId: B, quantity: 200 }] }]);
});

test('SV3: a call without ctx is bad_params "the host did not attest the caller", for every method', async () => {
  const w = await world();
  for (const [m, p] of [['status', {}], ['owned', { typeIds: [34] }], ['worth', {}]] as const) {
    await refused(call(w, m, p, { ctx: null }), 'bad_params', 'the host did not attest the caller');
  }
});

// ---------------------------------------------------------------- size guard

const MANY = range(3001, 100);
async function manyWorld(n: number): Promise<Awaited<ReturnType<typeof world>>> {
  const ids = MANY.slice(0, n);
  const w = await world({ worth: false, chars: ids });
  for (const id of ids) {
    seedSync(w.db, id);
    seedAssets(w.db, id, range(1, 100).map((t) => ({ item_id: id * 1000 + t, type_id: t, quantity: 1 })));
  }
  return w;
}
/** The exact answer `owned` must give for `n` owners each holding one of every type 1-100, by owner (owners tie on quantity: id asc). */
function manyAnswer(n: number): object {
  const ids = MANY.slice(0, n);
  return { asOf: T0, characters: n, complete: true, items: range(1, 100).map((t) => ({ typeId: t, quantity: n, owners: ids.map((id) => ({ characterId: id, quantity: 1 })) })) };
}

test('SV4: 100 types x 100 owners by owner is bad_params "answer too large; ask for fewer types" from the handler; the broker records no 256 KiB refusal', async () => {
  const w = await manyWorld(100);
  assert.ok(JSON.stringify(manyAnswer(100)).length > SERVICE_MAX_BYTES, 'precondition: the answer would pass the broker cap');
  await refused(call(w, 'owned', { typeIds: range(1, 100), by: 'owner' }, { ctx: ctxOf(MANY) }), 'bad_params', 'answer too large; ask for fewer types');
  assert.deepEqual(w.services.log.map((r) => r.refusal ?? null), [null]);
  // by total the same data is small and answers
  const t = await call(w, 'owned', { typeIds: range(1, 100) }, { ctx: ctxOf(MANY) });
  assert.equal(t.items.length, 100);
});

test('SV4: the guard sits at 240 KiB (245 760 UTF-8 bytes of JSON), below the broker cap: the largest answer under it passes, the next is refused', async () => {
  assert.equal(ANSWER_MAX_BYTES, 245_760);
  const bytesOf = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
  let n = 1;
  while (bytesOf(manyAnswer(n + 1)) <= ANSWER_MAX_BYTES) n++;
  const over = bytesOf(manyAnswer(n + 1));
  assert.ok(over > ANSWER_MAX_BYTES && over <= SERVICE_MAX_BYTES, `precondition: ${n + 1} owners land between the guard and the broker cap`);
  const ok = await manyWorld(n);
  const r = await call(ok, 'owned', { typeIds: range(1, 100), by: 'owner' }, { ctx: ctxOf(MANY.slice(0, n)) });
  assert.deepEqual(r, manyAnswer(n));
  const big = await manyWorld(n + 1);
  await refused(call(big, 'owned', { typeIds: range(1, 100), by: 'owner' }, { ctx: ctxOf(MANY.slice(0, n + 1)) }), 'bad_params', 'answer too large; ask for fewer types');
  assert.equal(big.services.log.at(-1)!.refusal, undefined);
});

// ---------------------------------------------------------------- SV5 privacy shape after a first sync

const SV5 = [2001, 2002, 2003];
const SHIFT = 5_000_000_000_000; // the hand fixture's item ids are small: shifted so that no id can equal a count or a quantity

test('SV5: after a first sync, every answer holds only 4.2 keys, no string and no item, location or root id', { timeout: 120_000 }, async () => {
  const hand = characterA();
  const inList = new Set(hand.map((r) => r.item_id));
  const shifted = hand.map((r) => ({ ...r, item_id: r.item_id + SHIFT, location_id: r.location_type === 'item' && inList.has(r.location_id) ? r.location_id + SHIFT : r.location_id }));
  const h = fakeHost({ start: T0, characters: SV5.map((id) => ({ id, name: nameOf(id) })), esi: { pageSize: 20 } });
  h.esi.account(SV5[0]!, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: shifted as EsiAssetRow[] });
  h.esi.account(SV5[1]!, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: generate(45, 21) as EsiAssetRow[] });
  h.esi.account(SV5[2]!, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: [] });
  h.esi.structure(1020000000001, { name: 'Keepstar', access: 'ok' });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const store: Store = await openStore(h.db);
  await pressStart(h);
  const pack = testPack();
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => pack });
  await engine.start({ spread: false });
  const synced = (): boolean => (h.db.raw.prepare("SELECT count(*) AS n FROM sync_state WHERE kind = 'assets' AND last_ok_at IS NOT NULL").get() as { n: number }).n === 3;
  for (let t = 0; t < 15 * 60_000 && !(synced() && engine.snapshot().running === 0); t += 100) await h.clock.advance(100);
  engine.stop();
  assert.ok(synced(), 'precondition: the first sync of the three characters ended');
  seedPoint(h.db, simplePoint(SV5[0]!, h.clock.now(), 1_234_567, 30, 25));
  seedPoint(h.db, simplePoint(SV5[1]!, h.clock.now(), 7_654_321, 45, 44));

  const w = await world({ db: h.db, clock: h.clock, characters: h.characters, worth: false });
  const ctx = ctxOf(SV5);
  const forbidden = placeAndItemIds(h.db);
  const types = typesOf(w);
  const answers: [string, unknown, string[]][] = [
    ['status', await call(w, 'status', {}, { ctx }), ['asOf', 'characters', 'complete', 'ready']],
    ['owned total', await call(w, 'owned', { typeIds: [...types, UNOWNED] }, { ctx }), ['asOf', 'characters', 'complete', 'items']],
    ['owned owner', await call(w, 'owned', { typeIds: types.slice(0, OWNER_MAX_TYPES), by: 'owner' }, { ctx }), ['asOf', 'characters', 'complete', 'items']],
    ['worth total', await call(w, 'worth', {}, { ctx }), ['asOf', 'characters', 'complete', 'coverage', 'priceAsOf', 'total']],
    ['worth owner', await call(w, 'worth', { by: 'owner' }, { ctx }), ['asOf', 'characters', 'complete', 'coverage', 'owners', 'priceAsOf', 'total']],
  ];
  for (const [what, a, keys] of answers) {
    assert.deepEqual(Object.keys(a as object).sort(), keys, `${what}: exactly the keys of 4.2`);
    assert.deepEqual(scanAnswer(a, forbidden), [], what);
  }
  const ownedTotal = answers[1]![1] as { items: object[] };
  const ownedOwner = answers[2]![1] as { items: { owners: object[] }[] };
  assert.ok(ownedTotal.items.length > 0 && ownedTotal.items.every((i) => Object.keys(i).sort().join() === 'quantity,typeId'));
  assert.ok(ownedOwner.items.every((i) => Object.keys(i).sort().join() === 'owners,quantity,typeId' && i.owners.every((o) => Object.keys(o).sort().join() === 'characterId,quantity')));
  const worthOwner = answers[4]![1] as { owners: object[] };
  // The first sync itself writes a value point for every synced character, the empty third one included: three owners, not two.
  assert.ok(worthOwner.owners.length === SV5.length && worthOwner.owners.every((o) => Object.keys(o).sort().join() === 'characterId,coverage,total'));
});

// ---------------------------------------------------------------- refusals and the order of checks

test('SV6: shareOwned off is unavailable "sharing is off in Assets" for every method; on again answers the next call', async () => {
  const w = await world({ settings: { shareOwned: false } });
  for (const [m, p] of [['status', {}], ['owned', { typeIds: [34] }], ['worth', {}]] as const) await refused(call(w, m, p), 'unavailable', 'sharing is off in Assets');
  w.settings.set('shareOwned', true);
  assert.equal((await call(w, 'status')).characters, 2, 'read on every call');
});

test('SV6b: only the boolean true turns shareOwned on: absent (an unchecked stored value, S1) or a non-boolean is "sharing is off in Assets" for every method', async () => {
  for (const s of [undefined, 'yes', 1, 'true', null]) {
    const w = await world({ settingsPort: new FakeSettings(s === undefined ? {} : { shareOwned: s }) });
    for (const [m, p] of [['status', {}], ['owned', { typeIds: [34] }], ['worth', {}]] as const) await refused(call(w, m, p), 'unavailable', 'sharing is off in Assets');
  }
  const on = await world({ settingsPort: new FakeSettings({ shareOwned: true }) });
  assert.equal((await call(on, 'status')).characters, 2);
  on.settings.set('shareOwned', 0);
  await refused(call(on, 'status'), 'unavailable', 'sharing is off in Assets');
});

test('SV6: a consumer neither built in nor first party, or not on the allowlist, is unavailable "Assets answers built-in plugins only"', async () => {
  const w = await world();
  await refused(call(w, 'status', {}, { ctx: ctxOf([A, B], false) }), 'unavailable', 'Assets answers built-in plugins only');
  await refused(call(w, 'owned', { typeIds: [34] }, { consumer: 'dev.evecyno.other' }), 'unavailable', 'Assets answers built-in plugins only');
  // The module's own list: the built-in test consumer is not on it. The full accept table is in service-accept.test.ts.
  const shipped = await world({ allowed: null });
  await refused(call(shipped, 'worth', {}, { consumer: CONSUMER, ctx: ctxOf([A, B], true) }), 'unavailable', 'Assets answers built-in plugins only');
});

test('SV6: the store down, never opened, failed or still opening after 20 s is unavailable "Assets cannot open its data"', async () => {
  const down = await world();
  down.db.down = true;
  for (const [m, p] of [['status', {}], ['owned', { typeIds: [34] }], ['worth', {}]] as const) await refused(call(down, m, p), 'unavailable', 'Assets cannot open its data');
  await refused(call(await world({ storeReady: async () => null }), 'status'), 'unavailable', 'Assets cannot open its data');
  await refused(call(await world({ storeReady: async () => { throw Object.assign(new Error('migrate failed'), { code: 'internal' }); } }), 'status'), 'unavailable', 'Assets cannot open its data');

  assert.equal(STORE_WAIT_MS, 20_000);
  const slow = await world({ storeReady: () => new Promise<Store | null>(() => undefined) });
  let settled = false;
  const p = call(slow, 'status').finally(() => { settled = true; });
  p.catch(() => undefined);
  await slow.clock.advance(STORE_WAIT_MS - 1);
  assert.equal(settled, false, 'still waiting before 20 s');
  await slow.clock.advance(1);
  await refused(p, 'unavailable', 'Assets cannot open its data');
});

test('SV6: a store that opens within the wait is answered', async () => {
  const late = await world({ storeReady: (store, clock) => new Promise<Store | null>((res) => { clock.setTimeout(() => res(store), 5_000); }) });
  const p = call(late, 'status');
  await late.clock.advance(5_000);
  assert.deepEqual(await p, { ready: true, characters: 2, complete: true, asOf: T0 });
});

test('4.3: a query that fails is internal "query failed"', async () => {
  const w = await world();
  w.db.raw.exec('DROP TABLE value_point');
  await refused(call(w, 'worth'), 'internal', 'query failed');
  w.db.raw.exec('DROP TABLE asset');
  await refused(call(w, 'owned', { typeIds: [34] }), 'internal', 'query failed');
});

test('4.3: the checks run in order: attestation, the accept rule, sharing, store, params', async () => {
  const off = await world({ settings: { shareOwned: false } });
  await refused(call(off, 'status', {}, { ctx: null, consumer: 'dev.evecyno.other' }), 'bad_params', 'the host did not attest the caller');
  const w = await world();
  await refused(call(w, 'status', {}, { ctx: null, consumer: 'dev.evecyno.other' }), 'bad_params', 'the host did not attest the caller');
  w.db.down = true;
  await refused(call(w, 'status', {}, { ctx: ctxOf([A], false) }), 'unavailable', 'Assets answers built-in plugins only');
  await refused(w.svc.owned({ typeIds: [34, 34] }, CONSUMER, ctxOf([A])), 'unavailable', 'Assets cannot open its data');
  w.db.down = false;
  await refused(w.svc.owned({ typeIds: [34, 34] }, CONSUMER, ctxOf([A])), 'bad_params', M.duplicateIds);
});

// ---------------------------------------------------------------- removal

test('SV7: after the host deletes a character, the next answer leaves it out', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  w.db.deleteOwner(A);
  assert.deepEqual(await call(w, 'status'), { ready: true, characters: 1, complete: true, asOf: T0 });
  assert.equal(tritOf(await call(w, 'owned', { typeIds: [T.tritanium] })), 200);
  assert.equal((await call(w, 'worth')).total, EXPECT.B.total);
});

test('SV7: with the host delete off, a character gone from characters.list() is left out at once, its rows still stored', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  w.characters.set([{ id: B, name: nameOf(B) }]);
  assert.equal((await call(w, 'status')).characters, 1);
  assert.equal(tritOf(await call(w, 'owned', { typeIds: [T.tritanium] })), 200);
  assert.equal((await call(w, 'worth')).total, EXPECT.B.total);
  assert.ok((w.db.raw.prepare('SELECT count(*) AS n FROM asset WHERE owner_char_id = ?').get(A) as { n: number }).n > 0, 'no delete ran');
});

// ---------------------------------------------------------------- privacy (service part): one log line per call, nothing else

test('P4: each call logs one line "assets.owned.<method> <ok|code>"; a broker refusal never reaches the handler and logs nothing', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  await call(w, 'status');
  await call(w, 'owned', { typeIds: [T.tritanium] });
  await call(w, 'worth', { by: 'owner' });
  await refused(call(w, 'owned', { typeIds: [34] }, { ctx: null }), 'bad_params');
  await refused(call(w, 'status', { extra: 1 }), 'bad_params');
  w.settings.set('shareOwned', false);
  await refused(call(w, 'worth'), 'unavailable');
  w.settings.set('shareOwned', true);
  w.db.raw.exec('DROP TABLE value_point');
  await refused(call(w, 'worth'), 'internal');
  assert.deepEqual(w.logs, ['assets.owned.status ok', 'assets.owned.owned ok', 'assets.owned.worth ok', 'assets.owned.owned bad_params', 'assets.owned.worth unavailable', 'assets.owned.worth internal']);
  assert.ok(w.logs.every((l) => LOG_LINE.test(l)));
});

test('P4: by default the line goes to the console, and the console gets nothing else (no name, place or ISK figure)', async () => {
  const w = await world({ log: 'console' });
  seedExpectPoints(w.db);
  const seen: string[] = [];
  const keep = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  for (const k of Object.keys(keep) as (keyof typeof keep)[]) console[k] = (...a: unknown[]) => { seen.push(a.map(String).join(' ')); };
  try {
    await call(w, 'status');
    await call(w, 'worth', { by: 'owner' });
    await refused(call(w, 'owned', { typeIds: [34] }, { consumer: 'dev.evecyno.other' }), 'unavailable');
  } finally { Object.assign(console, keep); }
  assert.deepEqual(seen, ['assets.owned.status ok', 'assets.owned.worth ok', 'assets.owned.owned unavailable']);
  const text = seen.join('\n');
  for (const n of Object.values(NAMES)) assert.ok(!text.includes(n));
  assert.ok(!text.includes(String(EXPECT.all.total)) && !text.includes(String(JITA)));
});

// A port that rejects with a coded error of its own (a `.code`, digits in the text) is a failed read: internal "query failed".
// Neither its code nor its text passes; the log line is the handler's own.
test('4.3: characters.list() or settings.get() rejecting with a coded error is internal "query failed"; no foreign code or digit passes', async () => {
  const foreign = (): Error => Object.assign(new Error('character 90000001 is gone (403)'), { code: 'unavailable' });
  const chars = await world();
  chars.characters.list = async () => { throw foreign(); };
  const a = await refused(call(chars, 'status'), 'internal', 'query failed');
  assert.doesNotMatch(a.message, /\d/);
  assert.deepEqual(chars.logs, ['assets.owned.status internal']);
  const settings = await world();
  settings.settings.get = async () => { throw Object.assign(new Error('settings 42 locked'), { code: 'bad_params' }); };
  const b = await refused(call(settings, 'worth'), 'internal', 'query failed');
  assert.doesNotMatch(b.message, /\d/);
  assert.deepEqual(settings.logs, ['assets.owned.worth internal']);
});
