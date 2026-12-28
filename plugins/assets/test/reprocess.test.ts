// The reprocessing logic. First: the golden parity with the data repo's own sde.GetReprocessingYield (fixtures/reprocess-golden.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeTypes } from '../src/logic/typespack.js';
import { reprocess, yieldKindOf, ORE_CATEGORY, GAS_GROUP, type Yields } from '../src/logic/reprocess.js';
import { hubBasisName, type HubPriceCtx } from '../src/logic/prices.js';
import type { PriceCtx } from '../src/logic/worth.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const golden = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'reprocess-golden.json'), 'utf8')) as {
  _header: string;
  cases: { typeId: number; quantity: number; portion: number; batches: number; leftover: number; status: string; expected: [number, number][] | null }[];
  pack: Record<string, { portion: number; materials: [number, number][] | null }>;
};

interface T { id: number; name: string; group: number; portion?: number; mats?: [number, number][] }
const CATEGORIES: [number, string][] = [[6, 'Ship'], [25, 'Asteroid'], [2, 'Celestial'], [4, 'Material'], [8, 'Charge'], [7, 'Module']];
const GROUPS: [number, string, number][] = [[25, 'Frigate', 6], [462, 'Veldspar', 25], [465, 'Ice', 25], [4168, 'Compressed Gas', 2], [711, 'Gas Clouds', 2], [18, 'Mineral', 4], [85, 'Hybrid Charge', 8], [771, 'Missile Launcher', 7]];
function pack(types: T[], withMaterials = true, withPortion = true) {
  const mats: [number, number, number][] = [];
  const por: [number, number][] = [];
  for (const t of types) { for (const m of t.mats ?? []) mats.push([t.id, m[0], m[1]]); if (t.portion && t.portion > 1) por.push([t.id, t.portion]); }
  mats.sort((a, b) => a[0] - b[0] || a[1] - b[1]); por.sort((a, b) => a[0] - b[0]);
  return decodeTypes(new TextEncoder().encode(JSON.stringify({
    format: 1, id: 'sde.types', version: 't', categories: CATEGORIES,
    groups: { id: GROUPS.map(g => g[0]), name: GROUPS.map(g => g[1]), category: GROUPS.map(g => g[2]) }, containerGroups: [],
    types: { id: types.map(t => t.id), name: types.map(t => t.name), group: types.map(t => t.group), volume: types.map(() => 1), packaged: types.map(() => null), market: types.map(() => 1) },
    stations: { id: [], name: [], system: [] },
    ...(withMaterials ? { materials: { type: mats.map(m => m[0]), material: mats.map(m => m[1]), quantity: mats.map(m => m[2]) } } : {}),
    ...(withPortion ? { portion: { type: por.map(m => m[0]), size: por.map(m => m[1]) } } : {}),
  })));
}
const VELD = 1230, ICE = 16264, GAS = 62399, RIFTER = 587, CHARGE = 222, TRIT = 34, PYE = 35, CLAY = 27038, UNPUB = 27029;
const TYPES: T[] = [
  { id: TRIT, name: 'Tritanium', group: 18 }, { id: PYE, name: 'Pyerite', group: 18 },
  { id: VELD, name: 'Veldspar', group: 462, portion: 100, mats: [[TRIT, 400]] },
  { id: ICE, name: 'Blue Ice', group: 465, mats: [[TRIT, 50], [PYE, 25]] },
  { id: GAS, name: 'Compressed Fullerite-C50', group: 4168, mats: [[TRIT, 100]] },
  { id: RIFTER, name: 'Rifter', group: 25, mats: [[TRIT, 1000], [PYE, 200]] },
  { id: CHARGE, name: 'Antimatter Charge S', group: 85, portion: 100, mats: [[TRIT, 3], [PYE, 1]] },
  { id: CLAY, name: 'Clay Pigeon', group: 25, mats: [[UNPUB, 50], [TRIT, 10]] },
];
const P = pack(TYPES);
const Y = (ore = 50, gas = 50, other = 50, tax = 0): Yields => ({ ore, gas, other, tax });

const T0 = 1_700_000_000_000;
const ctx = (over: Partial<PriceCtx> = {}): PriceCtx => ({
  book: { fetchedAt: T0 - 3_600_000 }, prices: new Map([[TRIT, { average: 5, adjusted: 4 }], [PYE, { average: null, adjusted: 8 }], [VELD, { average: 20, adjusted: 20 }], [RIFTER, { average: 100, adjusted: 90 }]]),
  custom: () => undefined, now: T0, staleHours: 6, ...over,
});

test('P6.1 golden parity with sde.GetReprocessingYield at 50 %: batches, leftovers, status and every material (as sorted sets)', () => {
  assert.match(golden._header, /3682781_20261110/);
  assert.ok(golden.cases.length >= 20);
  const types: T[] = Object.entries(golden.pack).map(([id, p]) => ({ id: Number(id), name: `T${id}`, group: 18, portion: p.portion, mats: p.materials?.length ? p.materials : undefined }));
  const gp = pack(types);
  const seen = new Set<string>();
  for (const c of golden.cases) {
    const r = reprocess([{ typeId: c.typeId, quantity: c.quantity }], Y(), gp, ctx());
    seen.add(c.status);
    if (c.status === 'ok') {
      assert.deepEqual(r.notReprocessable, [], String(c.typeId));
      assert.deepEqual(r.belowOneBatch, [], String(c.typeId));
      const want = c.expected!.filter(([, q]) => q > 0).map(([m, q]) => [m, q]).sort((a, b) => a[0]! - b[0]!);
      const got = r.materials.map(m => [m.typeId, m.quantity]).sort((a, b) => a[0]! - b[0]!);
      assert.deepEqual(got, want, `type ${c.typeId} x ${c.quantity}`);
      assert.equal(r.leftovers.reduce((s, l) => s + l.units, 0), c.leftover, `leftover of ${c.typeId}`);
    } else if (c.status === 'below_one_batch') {
      assert.deepEqual(r.belowOneBatch, [{ typeId: c.typeId, quantity: c.quantity, portion: c.portion }]);
      assert.deepEqual(r.materials, []);
    } else {
      assert.equal(c.status, 'not_reprocessable');
      assert.deepEqual(r.notReprocessable, [{ typeId: c.typeId, quantity: c.quantity }]);
      assert.deepEqual(r.materials, []);
    }
  }
  assert.deepEqual([...seen].sort(), ['below_one_batch', 'not_reprocessable', 'ok']);
});

test('P6.1 parity also holds for one call with every golden case at once (sums per material)', () => {
  const types: T[] = Object.entries(golden.pack).map(([id, p]) => ({ id: Number(id), name: `T${id}`, group: 18, portion: p.portion, mats: p.materials?.length ? p.materials : undefined }));
  const ok = golden.cases.filter(c => c.status === 'ok');
  const sum = new Map<number, number>();
  const qty = new Map<number, number>();
  for (const c of ok) qty.set(c.typeId, (qty.get(c.typeId) ?? 0) + c.quantity);
  // The data tool floors per type call; one combined call sums the quantities first, so compare against the data tool per merged type.
  const merged = [...qty].map(([typeId, quantity]) => ({ typeId, quantity }));
  const r = reprocess(merged, Y(), pack(types), ctx());
  for (const [typeId, quantity] of qty) {
    const p = golden.pack[typeId]!;
    const batches = Math.floor(quantity / p.portion);
    for (const [m, q] of p.materials ?? []) sum.set(m, (sum.get(m) ?? 0) + Math.floor(q * batches * 0.5));
  }
  assert.deepEqual(r.materials.map(m => [m.typeId, m.quantity]).sort((a, b) => a[0]! - b[0]!), [...sum].filter(([, q]) => q > 0).sort((a, b) => a[0] - b[0]));
});

test('batches and leftovers: units below a full batch are not reprocessed and not valued', () => {
  const r = reprocess([{ typeId: VELD, quantity: 250 }], Y(100), P, ctx());
  assert.deepEqual(r.materials.map(m => [m.typeId, m.quantity]), [[TRIT, 800]]);
  assert.deepEqual(r.leftovers, [{ typeId: VELD, units: 50 }]);
  // items worth counts only the 200 reprocessed units: 200 x 20 ISK, not 250
  assert.equal(r.itemsValue, 4000);
  assert.equal(r.reprocessedUnits, 200);
});

test('floor per material after the yield: floor(quantity per batch x batches x yield)', () => {
  const r = reprocess([{ typeId: ICE, quantity: 3 }], Y(88.5), P, ctx());
  assert.deepEqual(r.materials.map(m => [m.typeId, m.quantity]), [[TRIT, Math.floor(50 * 3 * 0.885)], [PYE, Math.floor(25 * 3 * 0.885)]]);
  assert.deepEqual(r.materials.map(m => m.quantity), [132, 66]);
});

test('a type below one batch is listed with its quantity and portion; no materials come from it', () => {
  const r = reprocess([{ typeId: CHARGE, quantity: 99 }, { typeId: VELD, quantity: 1 }], Y(), P, ctx());
  assert.deepEqual(r.belowOneBatch, [{ typeId: CHARGE, quantity: 99, portion: 100 }, { typeId: VELD, quantity: 1, portion: 100 }]);
  assert.deepEqual(r.materials, []);
  assert.equal(r.reprocessedUnits, 0);
  assert.equal(r.itemsValue, 0);
});

test('a type with no materials row cannot be reprocessed; an id in no pack too', () => {
  const r = reprocess([{ typeId: TRIT, quantity: 10 }, { typeId: 999999, quantity: 2 }], Y(), P, ctx());
  assert.deepEqual(r.notReprocessable, [{ typeId: TRIT, quantity: 10 }, { typeId: 999999, quantity: 2 }]);
  assert.deepEqual(r.materials, []);
  const noData = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(), pack(TYPES, false, false), ctx());
  assert.deepEqual(noData.notReprocessable, [{ typeId: RIFTER, quantity: 1 }], 'a pack from before the materials key');
});

test('the same type twice adds up before batching', () => {
  const r = reprocess([{ typeId: VELD, quantity: 60 }, { typeId: VELD, quantity: 60 }], Y(100), P, ctx());
  assert.deepEqual(r.materials.map(m => m.quantity), [400]);
  assert.deepEqual(r.leftovers, [{ typeId: VELD, units: 20 }]);
});

test('materials of several inputs are summed per material type', () => {
  const r = reprocess([{ typeId: RIFTER, quantity: 2 }, { typeId: VELD, quantity: 100 }], Y(100, 100, 100), P, ctx());
  assert.deepEqual(r.materials.map(m => [m.typeId, m.quantity]), [[TRIT, 2400], [PYE, 400]]);
});

test('tax is an integer step: 0.4 % of 5250 gives 5229 (a float 5250 x 0.996 is 5228), and fractional taxes floor exactly', () => {
  // 7 Rifters x 1000 Tritanium x 75 % = 5250 before the tax.
  const at = (tax: number) => reprocess([{ typeId: RIFTER, quantity: 7 }], Y(100, 100, 75, tax), P, ctx()).materials.find(m => m.typeId === TRIT)?.quantity;
  assert.equal(at(0), 5250);
  assert.equal(at(0.4), 5229);
  assert.equal(at(0.01), 5249);      // 5250 x 0.9999 = 5249.475
  assert.equal(at(2.5), 5118);       // 5250 x 0.975 = 5118.75
  assert.equal(at(0.02), 5248);      // 5250 x 0.9998 = 5248.95
  assert.equal(at(100), undefined, 'all taxed away');
});

test('tax stays exact when afterYield x kept passes 2^53 (afterYield 9 249 605 781, tax 1.0621 %)', () => {
  // 5781 units x 1 600 001 Tritanium = 9 249 605 781 after a 100 % yield. The old `afterYield * keptMillionths / 1e6` multiplied 9.25e9 by 989 379 (9.15e15 > 2^53):
  // it rounded the product and returned 9151365718; the exact floor is 9151365717.
  const big = pack([{ id: TRIT, name: 'Tritanium', group: 18 }, { id: 99001, name: 'Big Rock', group: 25, mats: [[TRIT, 1_600_001]] }]);
  const afterYield = 1_600_001 * 5781;
  const exact = Number(BigInt(afterYield) * 989_379n / 1_000_000n);
  assert.equal(exact, 9151365717);
  const r = reprocess([{ typeId: 99001, quantity: 5781 }], Y(100, 100, 100, 1.0621), big, ctx());
  assert.equal(r.materials.find(m => m.typeId === TRIT)?.quantity, exact);
});

test('tax: floor(units x (1 - tax)) on each material after the yield', () => {
  const none = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 55, 0), P, ctx());
  assert.deepEqual(none.materials.map(m => m.quantity), [550, 110]);
  const t = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 55, 5), P, ctx());
  assert.deepEqual(t.materials.map(m => m.quantity), [Math.floor(550 * 0.95), Math.floor(110 * 0.95)]);
  assert.deepEqual(t.materials.map(m => m.quantity), [522, 104]);
  const full = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 100, 100), P, ctx());
  assert.deepEqual(full.materials, [], 'everything taxed away: no zero-quantity line');
  assert.equal(t.yields.tax, 5);
});

test('kind by category and group: category 25 ore yield, group 4168 gas yield, everything else other', () => {
  assert.equal(ORE_CATEGORY, 25);
  assert.equal(GAS_GROUP, 4168);
  assert.equal(yieldKindOf(P, VELD), 'ore');
  assert.equal(yieldKindOf(P, ICE), 'ore');
  assert.equal(yieldKindOf(P, GAS), 'gas');
  assert.equal(yieldKindOf(P, RIFTER), 'other');
  assert.equal(yieldKindOf(P, CHARGE), 'other');
  assert.equal(yieldKindOf(P, 999999), 'other', 'a type in no pack');
  const y = Y(90, 80, 70);
  const r = reprocess([{ typeId: VELD, quantity: 100 }, { typeId: GAS, quantity: 1 }, { typeId: RIFTER, quantity: 1 }], y, P, ctx());
  // Tritanium: ore 400 x .9 = 360, gas 100 x .8 = 80, other 1000 x .7 = 700
  assert.equal(r.materials.find(m => m.typeId === TRIT)!.quantity, 360 + 80 + 700);
  assert.equal(r.materials.find(m => m.typeId === PYE)!.quantity, 140);
});

test('yields are clamped to 0..100 as the data repo clamps them', () => {
  const r = reprocess([{ typeId: VELD, quantity: 100 }], Y(150), P, ctx());
  assert.equal(r.materials[0]!.quantity, 400);
  assert.deepEqual(reprocess([{ typeId: VELD, quantity: 100 }], Y(-5), P, ctx()).materials, []);
});

test('materials carry the price, the state and the value of priceOf; totals skip unpriced lines and count them', () => {
  const r = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 100), P, ctx());
  const trit = r.materials.find(m => m.typeId === TRIT)!;
  assert.equal(trit.price.state, 'fresh');
  assert.equal(trit.price.unit, 5);
  assert.equal(trit.value, 5000);
  const pye = r.materials.find(m => m.typeId === PYE)!;
  assert.equal(pye.price.state, 'estimated');
  assert.equal(pye.price.reason, 'adjusted');
  assert.equal(pye.value, 1600);
  assert.equal(r.materialsValue, 6600);
  assert.equal(r.materialsUnpriced, 0);
  assert.equal(r.itemsValue, 100);
  // missing: the book is held but has no entry; pending: no book
  const miss = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 100), P, ctx({ prices: new Map([[TRIT, { average: 5, adjusted: 4 }]]) }));
  assert.equal(miss.materials.find(m => m.typeId === PYE)!.price.state, 'missing');
  assert.ok(Number.isNaN(miss.materials.find(m => m.typeId === PYE)!.value));
  assert.equal(miss.materialsValue, 5000);
  assert.equal(miss.materialsUnpriced, 1);
  assert.equal(miss.itemsUnpriced, 1);
  assert.equal(miss.itemsValue, 0);
  const pend = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 100), P, ctx({ book: null }));
  assert.ok(pend.materials.every(m => m.price.state === 'pending'));
  assert.equal(pend.materialsValue, 0);
  assert.equal(pend.materialsUnpriced, 2);
  // stale
  const stale = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 100), P, ctx({ now: T0 + 24 * 3_600_000 }));
  assert.equal(stale.materials.find(m => m.typeId === TRIT)!.price.state, 'stale');
});

test('a hub basis prices materials and items by the hub, with the fallback as estimated', () => {
  const hub: HubPriceCtx = { key: 'jita', side: 'sell', table: { asOf: T0 - 60_000, price: (id) => (id === TRIT ? 6 : id === RIFTER ? 150 : null) } };
  const r = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 100), P, ctx({ hub }));
  const trit = r.materials.find(m => m.typeId === TRIT)!;
  assert.equal(trit.price.state, 'fresh');
  assert.equal(trit.price.unit, 6);
  assert.equal(trit.price.via!.from, 'hub');
  assert.equal(hubBasisName(trit.price.via!.hub, trit.price.via!.side), 'jita_sell');
  const pye = r.materials.find(m => m.typeId === PYE)!;
  assert.equal(pye.price.state, 'estimated');
  assert.equal(pye.price.reason, 'hub_fallback');
  assert.equal(r.itemsValue, 150, 'the items are valued at the same basis');
  const oldHub: HubPriceCtx = { ...hub, table: { asOf: T0 - 24 * 3_600_000, price: hub.table!.price } };
  assert.equal(reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 100), P, ctx({ hub: oldHub })).materials.find(m => m.typeId === TRIT)!.price.state, 'stale');
  // a hub chosen but no table held: the ESI result with its ESI state
  const none = reprocess([{ typeId: RIFTER, quantity: 1 }], Y(100, 100, 100), P, ctx({ hub: { key: 'jita', side: 'sell', table: null } }));
  assert.equal(none.materials.find(m => m.typeId === TRIT)!.price.unit, 5);
});

test('a material in no pack (an unpublished one) is still counted, valued as missing and named by the fallback label', () => {
  const r = reprocess([{ typeId: CLAY, quantity: 4 }], Y(100, 100, 100), P, ctx());
  const u = r.materials.find(m => m.typeId === UNPUB)!;
  assert.equal(u.quantity, 200);
  assert.equal(u.known, false);
  assert.equal(u.name, `Unknown type ${UNPUB}`);
  assert.equal(u.price.state, 'missing');
  assert.equal(r.materialsUnpriced, 1);
  const k = r.materials.find(m => m.typeId === TRIT)!;
  assert.equal(k.known, true);
  assert.equal(k.name, 'Tritanium');
});

test('the result states the yields and the tax used; an empty input is an empty result', () => {
  const y = Y(12.5, 30, 40, 1.5);
  const r = reprocess([], y, P, ctx());
  assert.deepEqual(r.yields, y);
  assert.notEqual(r.yields, y, 'a copy');
  assert.deepEqual(r.materials, []);
  assert.equal(r.materialsValue, 0);
  assert.equal(r.itemsValue, 0);
});

test('quantities of 0 or below are ignored', () => {
  const r = reprocess([{ typeId: VELD, quantity: 0 }, { typeId: RIFTER, quantity: -3 }], Y(), P, ctx());
  assert.deepEqual(r.notReprocessable, []);
  assert.deepEqual(r.belowOneBatch, []);
  assert.deepEqual(r.materials, []);
});
