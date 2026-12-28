// `assets.stock` 1.0.0, character rows. The `ST` tests are the contract tests; the
// rest pin asOf, the absent switch (off) and the handler's own params check (the broker is never trusted). Corporation rows: service-corp.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_MAX_BYTES } from '../src/service/common.js';
import { STOCK_MESSAGES } from '../src/service/stock.js';
import { PLACE_TEXT } from '../src/strings.js';
import { T } from './fixtures/packs.js';
import { CHAR_A, CHAR_B, HOUR, JITA, T0 } from './fixtures/worth.js';
import { CONSUMER, ctxOf, nameOf, refused, seedSync } from './helpers/owned.js';
import { STOCK_LOG_LINE, inTransaction, itemIds, scanStock, seedStock, stockCall, stockWorld, type StockWorld } from './helpers/stock.js';

const AMARR_STATION = 60008494; // in Amarr (Domain)
const JITA_SYS = 30000142, PERIMETER = 30000144, FORGE = 10000002, DOMAIN = 10000043;
const STRUCTURE = 1_035_000_000_001; // a structure in Jita
const NAMED = 1_040_000_000_002; // a root only the user's place name knows
const UNKNOWN = 1_050_000_000_003;
const ok = (p: Promise<unknown>): Promise<any> => p;

function seedStructure(w: StockWorld, owner: number, id: number, name: string, systemId: number, state = 'ok'): void {
  w.db.raw.prepare(`INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, ?, ?, ?, 35832, ?, ?)`)
    .run(owner, id, state, name, systemId, T0, T0 + HOUR);
}
function seedPlaceName(w: StockWorld, id: number, name: string, systemId: number | null): void {
  w.db.raw.prepare('INSERT INTO place_name (location_id, name, system_id, set_at) VALUES (?, ?, ?, ?)').run(id, name, systemId, T0);
}

/** A's ship at Jita with cargo and fitted modules, a container with ore, and hangar ore; B's ore at Amarr. */
function seedShip(w: StockWorld): void {
  seedStock(w.db, CHAR_A, [
    { item: 5_000_000_001, type: T.tritanium, qty: 100, root: JITA },
    { item: 5_000_000_002, type: T.rifter, qty: 1, root: JITA },
    { item: 5_000_000_003, type: T.tritanium, qty: 10, root: JITA, flag: 'Cargo', parent: 5_000_000_002 },
    { item: 5_000_000_004, type: T.shieldExtender, qty: 1, root: JITA, flag: 'HiSlot0', parent: 5_000_000_002 },
    { item: 5_000_000_005, type: T.shieldExtender, qty: 1, root: JITA, flag: 'MedSlot3', parent: 5_000_000_002 },
    { item: 5_000_000_006, type: T.shieldExtender, qty: 1, root: JITA, flag: 'LoSlot7', parent: 5_000_000_002 },
    { item: 5_000_000_007, type: T.shieldExtender, qty: 1, root: JITA, flag: 'RigSlot2', parent: 5_000_000_002 },
    { item: 5_000_000_008, type: T.shieldExtender, qty: 1, root: JITA, flag: 'SubSystemSlot1', parent: 5_000_000_002 },
    { item: 5_000_000_009, type: T.shieldExtender, qty: 2, root: JITA, flag: 'Cargo', parent: 5_000_000_002 },
    { item: 5_000_000_010, type: T.cargoContainer, qty: 1, root: JITA },
    { item: 5_000_000_011, type: T.tritanium, qty: 5, root: JITA, flag: 'Unlocked', parent: 5_000_000_010 },
    { item: 5_000_000_012, type: T.tritanium, qty: 7, root: JITA, flag: 'Unlocked', parent: 5_000_000_010 },
  ]);
  seedStock(w.db, CHAR_B, [{ item: 5_000_000_101, type: T.tritanium, qty: 40, root: AMARR_STATION }]);
}

const row = (typeId: number, placeId: number, owner: number, flagClass: string, quantity: number) =>
  ({ typeId, placeId, holder: 'char', ownerKey: String(owner), flagClass, quantity });

test('ST2 fitted slots never appear; Cargo under a ship is `ship`, Unlocked under a container is `container` (D9, F5); rows add up per class', async () => {
  const w = await stockWorld();
  seedShip(w);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium, T.shieldExtender] }, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(a.rows, [
    row(T.tritanium, JITA, CHAR_A, 'container', 12),
    row(T.tritanium, JITA, CHAR_A, 'hangar', 100),
    row(T.tritanium, JITA, CHAR_A, 'ship', 10),
    row(T.shieldExtender, JITA, CHAR_A, 'ship', 2),
  ]);
});

test('ST3 counted characters only: outside ctx never appears even when listed, and listed-only is not enough; the characterIds filter narrows', async () => {
  const w = await stockWorld();
  seedShip(w);
  const onlyA = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }, { ctx: ctxOf([CHAR_A]) }));
  assert.ok(onlyA.rows.length > 0 && onlyA.rows.every((r: { ownerKey: string }) => r.ownerKey === String(CHAR_A)));
  const onlyB = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }, { ctx: ctxOf([CHAR_B]) }));
  assert.deepEqual(onlyB.rows, [row(T.tritanium, AMARR_STATION, CHAR_B, 'hangar', 40)]);
  // Attested but not listed by the host: never counted.
  w.characters.set([{ id: CHAR_B, name: nameOf(CHAR_B) }]);
  const both = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }));
  assert.deepEqual(both.rows, [row(T.tritanium, AMARR_STATION, CHAR_B, 'hangar', 40)]);
  w.characters.set([{ id: CHAR_A, name: nameOf(CHAR_A) }, { id: CHAR_B, name: nameOf(CHAR_B) }]);
  const filtered = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], characterIds: [CHAR_B, 9999] }));
  assert.deepEqual(filtered.rows, [row(T.tritanium, AMARR_STATION, CHAR_B, 'hangar', 40)], 'a filter narrows; an unknown id is dropped');
});

test('ST4 no assets sync_state row: no rows; a character removed from the host list between two calls drops out at once', async () => {
  const w = await stockWorld({ synced: [CHAR_A] });
  seedShip(w);
  seedSync(w.db, CHAR_B, { kind: 'blueprints' }); // another kind does not count
  const first = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }));
  assert.ok(first.rows.length > 0);
  assert.ok(first.rows.every((r: { ownerKey: string }) => r.ownerKey === String(CHAR_A)), 'B has no assets snapshot');
  w.characters.set([{ id: CHAR_B, name: nameOf(CHAR_B) }]);
  const second = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }));
  assert.deepEqual(second, { asOf: null, asOfByOwner: {}, rows: [] });
});

test('asOf is the oldest last_ok_at of the counted characters, null when none counts', async () => {
  const w = await stockWorld({ synced: [] });
  seedSync(w.db, CHAR_A, { lastOkAt: T0 });
  seedSync(w.db, CHAR_B, { lastOkAt: T0 - HOUR, dataAsOf: T0 - 2 * HOUR });
  seedShip(w);
  assert.equal((await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }))).asOf, T0 - HOUR);
  assert.equal((await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }, { ctx: ctxOf([CHAR_A]) }))).asOf, T0);
  assert.equal((await ok(stockCall(w, 'places', {}, { ctx: ctxOf([CHAR_B]) }))).asOf, T0 - HOUR);
  assert.deepEqual(await stockCall(w, 'stockAt', { typeIds: [T.tritanium] }, { ctx: ctxOf([9003]) }), { asOf: null, asOfByOwner: {}, rows: [] });
});

test('ST-asOfByOwner (1.1.0, K2.7): two characters with different snapshot ages give two values keyed by owner key; a counted owner without a snapshot is null', async () => {
  const w = await stockWorld({ synced: [] });
  seedSync(w.db, CHAR_A, { lastOkAt: T0 });
  seedSync(w.db, CHAR_B, { lastOkAt: T0 - HOUR, dataAsOf: T0 - 2 * HOUR });
  seedShip(w);
  const both = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }));
  assert.deepEqual(both.asOfByOwner, { [String(CHAR_A)]: T0, [String(CHAR_B)]: T0 - HOUR });
  assert.equal(both.asOf, T0 - HOUR, 'asOf stays the oldest');
  // An owner with no rows of the asked types still has its snapshot time: its zero is as old as that.
  const none = await ok(stockCall(w, 'stockAt', { typeIds: [T.drake] }));
  assert.deepEqual(none.rows, []);
  assert.deepEqual(none.asOfByOwner, { [String(CHAR_A)]: T0, [String(CHAR_B)]: T0 - HOUR });
  // The characterIds filter narrows the map as it narrows asOf.
  assert.deepEqual((await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], characterIds: [CHAR_A] }))).asOfByOwner, { [String(CHAR_A)]: T0 });
  // No counted character: an empty map.
  assert.deepEqual((await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }, { ctx: ctxOf([9003]) }))).asOfByOwner, {});
  const w2 = await stockWorld({ synced: [] });
  seedSync(w2.db, CHAR_A, { lastOkAt: null });
  seedSync(w2.db, CHAR_B, { lastOkAt: T0 });
  const n = await ok(stockCall(w2, 'stockAt', { typeIds: [T.tritanium] }));
  assert.deepEqual(n.asOfByOwner, { [String(CHAR_A)]: null, [String(CHAR_B)]: T0 });
  assert.equal(n.asOf, T0);
});

test('ST-1.0.0-shape (K2.7): without asOfByOwner a stockAt answer is the 1.0.0 answer, field for field; places is unchanged', async () => {
  const w = await stockWorld({ synced: [] });
  seedSync(w.db, CHAR_A, { lastOkAt: T0 });
  seedSync(w.db, CHAR_B, { lastOkAt: T0 - HOUR });
  seedShip(w);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }));
  assert.deepEqual(Object.keys(a).sort(), ['asOf', 'asOfByOwner', 'rows']);
  const { asOfByOwner: _new, ...old } = a;
  assert.deepEqual(old, {
    asOf: T0 - HOUR,
    rows: [row(T.tritanium, JITA, CHAR_A, 'container', 12), row(T.tritanium, JITA, CHAR_A, 'hangar', 100), row(T.tritanium, JITA, CHAR_A, 'ship', 10),
      row(T.tritanium, AMARR_STATION, CHAR_B, 'hangar', 40)],
  });
  const p = await ok(stockCall(w, 'places', {}));
  assert.deepEqual(Object.keys(p).sort(), ['asOf', 'places']);
});

test('ST5 typeIds: 0 and 1,001 ids are bad_params, 1,000 are answered; unknown keys are bad_params (broker and handler alike)', async () => {
  const w = await stockWorld();
  seedShip(w);
  const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: ids(1000) }));
  assert.deepEqual(a.rows.map((r: { typeId: number }) => r.typeId), [T.tritanium, T.tritanium, T.tritanium, T.tritanium, T.rifter]);
  const bad: unknown[] = [
    { typeIds: [] }, { typeIds: ids(1001) }, {}, { typeIds: [34], extra: 1 }, { typeIds: [0] }, { typeIds: [34, 34] }, { typeIds: [1.5] },
    { typeIds: [34], places: [{ kind: 'planet', id: 1 }] }, { typeIds: [34], places: [{ kind: 'place', id: 1, x: 1 }] },
    { typeIds: [34], holders: [] }, { typeIds: [34], holders: ['alliance'] }, { typeIds: [34], characterIds: [] }, null, [34],
  ];
  for (const p of bad) {
    await refused(stockCall(w, 'stockAt', p), 'bad_params');
    await refused(w.svc.stockAt(p, CONSUMER, ctxOf([CHAR_A])), 'bad_params', STOCK_MESSAGES.badParams);
  }
  for (const p of [{ extra: 1 }, { holders: [] }, { characterIds: [0] }, null]) {
    await refused(stockCall(w, 'places', p), 'bad_params');
    await refused(w.svc.places(p, CONSUMER, ctxOf([CHAR_A])), 'bad_params', STOCK_MESSAGES.badParams);
  }
  // holders omitted means char; corp with shareCorp off adds no rows and the marker (corporation rows: service-corp.test.ts).
  const corp = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: ['char', 'corp'], characterIds: [CHAR_B] }));
  assert.deepEqual(corp.rows, [row(T.tritanium, AMARR_STATION, CHAR_B, 'hangar', 40)]);
});

function seedPlaces(w: StockWorld): void {
  seedStructure(w, CHAR_A, STRUCTURE, 'Tatara Prime', JITA_SYS);
  seedPlaceName(w, NAMED, 'Safe spot', JITA_SYS);
  seedStock(w.db, CHAR_A, [
    { item: 6_000_000_001, type: T.tritanium, qty: 1, root: JITA },
    { item: 6_000_000_002, type: T.tritanium, qty: 2, root: STRUCTURE, rootType: 'other' },
    { item: 6_000_000_003, type: T.tritanium, qty: 3, root: PERIMETER, rootType: 'solar_system' },
    { item: 6_000_000_004, type: T.tritanium, qty: 4, root: AMARR_STATION },
    { item: 6_000_000_005, type: T.tritanium, qty: 5, root: NAMED, rootType: 'other' },
    { item: 6_000_000_006, type: T.tritanium, qty: 6, root: UNKNOWN, rootType: 'other' },
    { item: 6_000_000_007, type: T.shieldExtender, qty: 1, root: 1_060_000_000_004, rootType: 'other', flag: 'HiSlot1', parent: 6_000_000_999 },
  ]);
  seedStock(w.db, CHAR_B, [{ item: 6_000_000_101, type: T.tritanium, qty: 9, root: 60010001 }]);
}

test('ST6 places filter: a place keeps that root; a system and a region go through rootSet (stations, structures, in space)', async () => {
  const w = await stockWorld();
  seedPlaces(w);
  const at = async (places: unknown) => (await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], places }, { ctx: ctxOf([CHAR_A]) }))).rows
    .map((r: { placeId: number; quantity: number }) => [r.placeId, r.quantity]);
  assert.deepEqual(await at([{ kind: 'place', id: STRUCTURE }]), [[STRUCTURE, 2]]);
  assert.deepEqual(await at([{ kind: 'system', id: JITA_SYS }]), [[JITA, 1], [STRUCTURE, 2]]);
  assert.deepEqual(await at([{ kind: 'region', id: FORGE }]), [[PERIMETER, 3], [JITA, 1], [STRUCTURE, 2]]);
  assert.deepEqual(await at([{ kind: 'region', id: DOMAIN }, { kind: 'place', id: UNKNOWN }]), [[AMARR_STATION, 4]], 'an unresolved root is no place (D11)');
  assert.deepEqual(await at([]), [[PERIMETER, 3], [JITA, 1], [AMARR_STATION, 4], [STRUCTURE, 2]], 'an empty list is every place');
  assert.deepEqual(await at([{ kind: 'system', id: 31_999_999 }]), [], 'an unknown system has no roots but itself');
});

test('ST6 D14: a system or region filter without packs is `item data is not ready`; a place filter needs no packs', async () => {
  // 'throw': a port that throws synchronously is the same failure, never `internal`.
  for (const packs of ['none', 'fail', 'throw'] as const) {
    const w = await stockWorld({ packs });
    seedPlaces(w);
    for (const kind of ['system', 'region'] as const) {
      await refused(stockCall(w, 'stockAt', { typeIds: [T.tritanium], places: [{ kind, id: kind === 'system' ? JITA_SYS : FORGE }] }), 'unavailable', STOCK_MESSAGES.notReady);
    }
    const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], places: [{ kind: 'place', id: JITA }] }, { ctx: ctxOf([CHAR_A]) }));
    assert.deepEqual(a.rows, [row(T.tritanium, JITA, CHAR_A, 'hangar', 1)]);
    await refused(stockCall(w, 'places', {}), 'unavailable', STOCK_MESSAGES.notReady);
  }
});

test('ST7 ownerKey is String(charId); only fixed keys; no item id, flag or name in a stockAt row; no item id in places', async () => {
  const w = await stockWorld();
  seedShip(w);
  seedPlaces(w);
  const ids = itemIds(w.db);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium, T.shieldExtender, T.rifter, T.cargoContainer] }));
  assert.ok(a.rows.length >= 8);
  assert.deepEqual(scanStock(a, 'stockAt', ids), []);
  assert.deepEqual(new Set(a.rows.map((r: { ownerKey: string }) => r.ownerKey)), new Set([String(CHAR_A), String(CHAR_B)]));
  const json = JSON.stringify(a);
  for (const leak of ['Hangar', 'Cargo', 'Unlocked', 'HiSlot', 'Tatara', 'Safe spot', 'Jita', nameOf(CHAR_A), nameOf(CHAR_B)]) assert.ok(!json.includes(leak), leak);
  const p = await ok(stockCall(w, 'places', {}));
  assert.deepEqual(scanStock(p, 'places', ids), []);
  for (const leak of ['Hangar', 'Cargo', nameOf(CHAR_A), nameOf(CHAR_B)]) assert.ok(!JSON.stringify(p).includes(leak), leak);
});

test('ST10 places: only roots with a counted row, holderKinds char, name and kind from classifyRoot', async () => {
  const w = await stockWorld();
  seedPlaces(w);
  const p = await ok(stockCall(w, 'places', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(p, {
    asOf: T0,
    places: [
      { placeId: PERIMETER, name: PLACE_TEXT.inSpace, systemId: PERIMETER, kind: 'system', holderKinds: ['char'] },
      { placeId: JITA, name: 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', systemId: JITA_SYS, kind: 'station', holderKinds: ['char'] },
      { placeId: AMARR_STATION, name: 'Amarr VIII (Oris) - Emperor Family Academy', systemId: 30002187, kind: 'station', holderKinds: ['char'] },
      { placeId: STRUCTURE, name: 'Tatara Prime', systemId: JITA_SYS, kind: 'structure', holderKinds: ['char'] },
    ],
  }, 'B\'s root is not counted; the root holding only a fitted module is no place; a root with no ok structure row is no place, named or not (D11)');
  const b = await ok(stockCall(w, 'places', { characterIds: [CHAR_B] }));
  assert.deepEqual(b.places.map((x: { placeId: number }) => x.placeId), [60010001]);
  // A structure only an uncounted character resolved is not named by it.
  const w2 = await stockWorld();
  seedStructure(w2, CHAR_B, STRUCTURE, 'Tatara Prime', JITA_SYS);
  seedStock(w2.db, CHAR_A, [{ item: 7_000_000_001, type: T.tritanium, qty: 1, root: STRUCTURE, rootType: 'other' }]);
  const c = await ok(stockCall(w2, 'places', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.equal(c.places[0].kind, 'structure', 'B is listed by the host, so its lookup names the place (as on the Assets pages)');
  w2.characters.set([{ id: CHAR_A, name: nameOf(CHAR_A) }]);
  const d = await ok(stockCall(w2, 'places', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.equal(d.places[0].kind, 'unknown', 'a character the host no longer lists names nothing');
});

test('ST1 size guard: an answer of exactly ANSWER_MAX_BYTES (ASCII, one byte a character) is answered; one byte more is unavailable with no rows', async () => {
  const w = await stockWorld({ synced: [CHAR_A] });
  const N = 2400;
  const item = (i: number) => 8_000_000_000 + i;
  inTransaction(w.db, () => {
    seedStock(w.db, CHAR_A, Array.from({ length: N }, (_, i) => ({ item: item(i), type: T.tritanium, qty: 1, root: 1_000_000 + i, rootType: 'station' })));
  });
  const params = { typeIds: [T.tritanium] };
  const base = JSON.stringify(await stockCall(w, 'stockAt', params)).length;
  let missing = ANSWER_MAX_BYTES - base;
  assert.ok(missing > 0 && missing < (N - 1) * 14, `base ${base}`);
  const up = w.db.raw.prepare('UPDATE asset SET quantity = ? WHERE item_id = ?');
  let i = 0;
  inTransaction(w.db, () => {
    for (; missing > 0; i += 1) { const d = Math.min(14, missing); up.run(10 ** d, item(i)); missing -= d; }
  });
  const exact = await ok(stockCall(w, 'stockAt', params));
  assert.equal(new TextEncoder().encode(JSON.stringify(exact)).length, ANSWER_MAX_BYTES);
  assert.equal(exact.rows.length, N);
  // 1.1.0: the guard counts the whole answer, asOfByOwner included; without it the answer would be under the cap.
  assert.deepEqual(exact.asOfByOwner, { [String(CHAR_A)]: T0 });
  up.run(10, item(i)); // one more digit
  const err = await refused(stockCall(w, 'stockAt', params), 'unavailable', STOCK_MESSAGES.tooLarge);
  assert.equal(Object.keys(err).includes('rows'), false);
});

test('ST-bytes-under / ST-bytes-over: the guard counts UTF-8 bytes; multi-byte place names just under 245 760 bytes answer, just over are refused below the broker cap', async () => {
  const LIMIT = 245_760;
  const N = 600;
  const id = (i: number) => 1_036_000_000_000 + i;
  const w = await stockWorld({ synced: [CHAR_A] });
  inTransaction(w.db, () => {
    for (let i = 0; i < N; i += 1) seedStructure(w, CHAR_A, id(i), '€'.repeat(100), JITA_SYS);
    seedStock(w.db, CHAR_A, Array.from({ length: N }, (_, i) => ({ item: 8_100_000_000 + i, type: T.tritanium, qty: 1, root: id(i), rootType: 'other' })));
  });
  const bytesOf = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
  const ctx = ctxOf([CHAR_A]);
  const base = bytesOf(await ok(stockCall(w, 'places', {}, { ctx })));
  // Each extra '€' adds three bytes and one character; spread them over the first names, at most 300 more per name.
  let extra = Math.floor((LIMIT - base) / 3);
  assert.ok(extra > 0 && extra < (N - 1) * 300, `base ${base}`);
  const rename = w.db.raw.prepare('UPDATE structure SET name = ? WHERE owner_char_id = ? AND structure_id = ?');
  let i = 0;
  inTransaction(w.db, () => {
    for (; extra > 0; i += 1) { const d = Math.min(300, extra); rename.run('€'.repeat(100 + d), CHAR_A, id(i)); extra -= d; }
  });
  const under = await ok(stockCall(w, 'places', {}, { ctx }));
  const underBytes = bytesOf(under);
  assert.ok(underBytes <= LIMIT && underBytes > LIMIT - 3, `ST-bytes-under: ${underBytes} bytes`);
  assert.equal(under.places.length, N);
  // ST-bytes-over: one more '€' on the last name, which has not grown: over the guard in bytes, far under it in characters, under the broker's 256 KiB.
  rename.run('€'.repeat(101), CHAR_A, id(N - 1));
  const overBytes = underBytes + 3;
  const overChars = JSON.stringify(under).length + 1;
  assert.ok(overBytes > LIMIT && overBytes <= 256 * 1024 && overChars < LIMIT, `precondition: ${overChars} characters, ${overBytes} bytes`);
  await refused(stockCall(w, 'places', {}, { ctx }), 'unavailable', STOCK_MESSAGES.tooLarge);
  assert.equal(w.services.log.at(-1)!.refusal, undefined, 'the handler refused it, not the broker');
});

test('ST8 100k rows over 2,000 places with no filter: unavailable (size), never a cut answer', async () => {
  const w = await stockWorld({ synced: [CHAR_A] });
  const types = Array.from({ length: 50 }, (_, i) => 100 + i);
  inTransaction(w.db, () => {
    const seeds = [];
    for (let p = 0; p < 2000; p += 1) for (let t = 0; t < 50; t += 1) seeds.push({ item: 9_000_000_000 + p * 50 + t, type: types[t]!, qty: 1, root: 2_000_000 + p, rootType: 'station' });
    seedStock(w.db, CHAR_A, seeds);
  });
  await refused(stockCall(w, 'stockAt', { typeIds: types }), 'unavailable', STOCK_MESSAGES.tooLarge);
  // A filter that fits is still answered.
  const one = await ok(stockCall(w, 'stockAt', { typeIds: [types[0]!], places: [{ kind: 'place', id: 2_000_000 }] }));
  assert.deepEqual(one.rows, [row(100, 2_000_000, CHAR_A, 'hangar', 1)]);
});

test('ST9 shareStock false is `sharing is off in Assets` (D8); on again answers the next call, no restart', async () => {
  const w = await stockWorld({ settings: { shareStock: false } });
  seedShip(w);
  await refused(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }), 'unavailable', STOCK_MESSAGES.sharingOff);
  await refused(stockCall(w, 'places', {}), 'unavailable', STOCK_MESSAGES.sharingOff);
  w.settings.set('shareStock', true);
  assert.ok((await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }))).rows.length > 0);
  w.settings.set('shareStock', false);
  await refused(stockCall(w, 'places', {}), 'unavailable', STOCK_MESSAGES.sharingOff);
});

test('ST9b only the boolean true turns shareStock on: absent (an unchecked stored value, S1) or a non-boolean is `sharing is off in Assets` on every method', async () => {
  for (const settings of [{}, { shareStock: 'yes' }, { shareStock: 1 }, { shareStock: 'true' }, { shareStock: null }] as Record<string, unknown>[]) {
    const w = await stockWorld({ settings });
    seedShip(w);
    await refused(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }), 'unavailable', STOCK_MESSAGES.sharingOff);
    await refused(stockCall(w, 'places', {}), 'unavailable', STOCK_MESSAGES.sharingOff);
  }
  const w = await stockWorld({ settings: { shareStock: true } });
  seedShip(w);
  assert.ok((await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }))).rows.length > 0);
  assert.ok((await ok(stockCall(w, 'places', {}))).places.length > 0);
  w.settings.set('shareStock', 0);
  await refused(stockCall(w, 'places', {}), 'unavailable', STOCK_MESSAGES.sharingOff);
});

test('ST11 log: exactly one line per call, `assets.stock.<method> <code>`', async () => {
  const w = await stockWorld();
  seedShip(w);
  await stockCall(w, 'stockAt', { typeIds: [T.tritanium] });
  await stockCall(w, 'places', {});
  await refused(w.svc.stockAt({ typeIds: [] }, CONSUMER, ctxOf([CHAR_A])), 'bad_params');
  await refused(w.svc.places({}, CONSUMER, undefined), 'bad_params');
  await refused(stockCall(w, 'places', {}, { consumer: 'dev.evecyno.other' }), 'unavailable');
  w.settings.set('shareStock', false);
  await refused(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }), 'unavailable');
  assert.deepEqual(w.logs, [
    'assets.stock.stockAt ok', 'assets.stock.places ok', 'assets.stock.stockAt bad_params', 'assets.stock.places bad_params',
    'assets.stock.places unavailable', 'assets.stock.stockAt unavailable',
  ]);
  for (const l of w.logs) assert.match(l, STOCK_LOG_LINE);
});

test('messages: fixed, digit-free, shared texts are the kernel\'s', async () => {
  const { SERVICE_MESSAGES } = await import('../src/service/common.js');
  for (const k of Object.keys(SERVICE_MESSAGES) as (keyof typeof SERVICE_MESSAGES)[]) assert.equal(STOCK_MESSAGES[k], SERVICE_MESSAGES[k]);
  assert.equal(STOCK_MESSAGES.notReady, 'item data is not ready');
  for (const t of Object.values(STOCK_MESSAGES)) assert.doesNotMatch(t, /\d/);
});

// A root the swap could not reach is stored as root_type 'unknown' with a container or ship id as root_id, and a ship parked in
// another player's carrier is a root of type 'item' (that player's ship id). Neither is a place: only a station, a solar system, or a root whose structure
// row is ok is answered (a 403 on a foreign ship id cannot be told apart from a locked structure, so forbidden is no place either). No row, no
// place and no label carries the other ids.
const CONTAINER_ROOT = 1_070_000_000_001; // 'unknown': an unreached container
const FOREIGN_SHIP = 1_070_000_000_002; // 'item': another player's carrier holds it; its structure lookup answered 403
const GONE_ROOT = 1_070_000_000_003; // 'item' whose lookup answered 404
const FORBIDDEN = 1_070_000_000_004; // 'item': a structure the character may not look up
function seedFakeRoots(w: StockWorld, o: { holderKind?: 'char' | 'corp'; holderId?: number } = {}): void {
  seedStructure(w, CHAR_A, GONE_ROOT, 'Gone', JITA_SYS, 'gone');
  seedStructure(w, CHAR_A, FORBIDDEN, 'Locked', JITA_SYS, 'forbidden');
  seedStructure(w, CHAR_A, STRUCTURE, 'Tatara Prime', JITA_SYS);
  seedStructure(w, CHAR_A, FOREIGN_SHIP, 'Their carrier', JITA_SYS, 'forbidden');
  seedPlaceName(w, FOREIGN_SHIP, 'Their carrier', JITA_SYS);
  seedStock(w.db, CHAR_A, [
    { item: 8_000_000_001, type: T.tritanium, qty: 1, root: JITA },
    { item: 8_000_000_002, type: T.tritanium, qty: 2, root: CONTAINER_ROOT, rootType: 'unknown' },
    { item: 8_000_000_003, type: T.tritanium, qty: 3, root: FOREIGN_SHIP, rootType: 'item' },
    { item: 8_000_000_004, type: T.tritanium, qty: 4, root: GONE_ROOT, rootType: 'item' },
    { item: 8_000_000_005, type: T.tritanium, qty: 5, root: FORBIDDEN, rootType: 'item' },
    { item: 8_000_000_006, type: T.tritanium, qty: 6, root: STRUCTURE, rootType: 'item' },
    { item: 8_000_000_007, type: T.tritanium, qty: 7, root: PERIMETER, rootType: 'solar_system' },
    { item: 8_000_000_008, type: T.tritanium, qty: 8, root: CONTAINER_ROOT + 10, rootType: 'other' },
  ].map((r) => ({ ...r, ...o })));
}
const FAKE_ROOTS = [CONTAINER_ROOT, FOREIGN_SHIP, GONE_ROOT, FORBIDDEN, CONTAINER_ROOT + 10];

test('D11 an unknown or unresolved item root is never a placeId, a place or a label; stations, systems and ok structures are; a forbidden root is not', async () => {
  const w = await stockWorld();
  seedFakeRoots(w);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(a.rows.map((r: { placeId: number; quantity: number }) => [r.placeId, r.quantity]),
    [[PERIMETER, 7], [JITA, 1], [STRUCTURE, 6]]);
  const p = await ok(stockCall(w, 'places', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(p.places.map((x: { placeId: number }) => x.placeId), [PERIMETER, JITA, STRUCTURE]);
  for (const id of FAKE_ROOTS) {
    const where = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], places: [{ kind: 'place', id }] }, { ctx: ctxOf([CHAR_A]) }));
    assert.deepEqual(where.rows, [], `a place filter on ${id} answers nothing`);
    for (const ans of [a, p, where]) assert.ok(!JSON.stringify(ans).includes(String(id)), `${id} leaked`);
  }
  assert.ok(!JSON.stringify(p).includes('Their carrier'), 'a user name on a fake root is no place either');
});
