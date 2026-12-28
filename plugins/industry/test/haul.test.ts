// Hauling as landed prices. Pure arithmetic in src/prices/haul.ts, the snapshot prices under a haul, and the
// hauling breakdown of a plan's buy lines (src/plan/haul-plan.ts). All money is whole hundredths of ISK as bigint; tests name "Home" only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixedOf, fixedText, haulLine, haulOf, landed, volumeE4Of } from '../src/prices/haul.js';
import { basisOf } from '../src/prices/basis.js';
import type { Haul } from '../src/prices/basis.js';
import type { PriceEntry } from '../src/prices/entry.js';
import type { PriceCell } from '../src/prices/cache.js';
import { lineCost } from '../src/prices/linecost.js';
import { buildSnapshots, pricedOf } from '../src/plan/snapshots.js';
import type { MarketCell } from '../src/prices/cache.js';
import type { MyMarket } from '../src/store/schema.js';
import type { Live } from '../src/plan/snapshots.js';
import { planHaul } from '../src/plan/haul-plan.js';
import { planOnce } from '../src/plan/run.js';
import { engineHelper } from './fakes/oracle.js';
import { goldenDraft, goldenLive } from './fakes/plan-golden.js';

const NOW = 1_000;
const SKILLS0 = { industry: 0, advancedIndustry: 0, reactions: 0, science: 0, research: 0, metallurgy: 0 };
const FUTURE = new Date(NOW + 600_000).toISOString();
const FROM = { side: true, home: false, haul: true };
const hub = (haul: Haul | undefined) => ({ v: 2, side: 'sell', hub: 'jita', from: FROM, ...(haul === undefined ? {} : { haul }) });
const cellOf = (typeId: number, ladder: { price: bigint; qty: bigint }[]): PriceCell => ({
  typeId, state: 'depth', pending: false, depth: { ladder, fetchedAt: new Date(NOW).toISOString(), expiresAt: FUTURE, pages: 1 },
});
const HAUL: Haul = { rateH: 1235, feeE4: 150, maxM3E4: 3_000_000, minRewardH: 5_000 };

test('landed adds ceil(rate×volume) and ceil(fee×price) to unit, every ladder step and rest', () => {
  // 2.5 m³ at 12.35 ISK/m³: ceil(1235 × 25000 / 10000) = ceil(3087.5) = 3088 per unit; the fee 1.5 %: ceil(p × 150 / 10000).
  const e: PriceEntry = {
    unit: 1001n, source: 'depth',
    ladder: [{ price: 1001n, qty: 4n, orderId: 7n }, { price: 2000n, qty: 9n }],
    rest: { unit: 500n, source: 'depth', ladder: [{ price: 500n, qty: 3n, orderId: 9n }] },
  };
  const before = structuredClone(e);
  const out = landed(e, 25_000n, HAUL);
  assert.equal(out.unit, 1001n + 3088n + 16n, 'ceil(15.015) = 16');
  assert.deepEqual(out.ladder, [{ price: 4105n, qty: 4n, orderId: 7n }, { price: 2000n + 3088n + 30n, qty: 9n }], 'a step keeps qty and orderId; an exact fee adds no extra');
  assert.equal(out.source, 'depth');
  assert.equal(out.rest!.unit, 500n + 3088n + 8n, 'ceil(7.5) = 8');
  assert.deepEqual(out.rest!.ladder, [{ price: 3596n, qty: 3n, orderId: 9n }]);
  assert.deepEqual(e, before, 'the input is not changed');
  assert.deepEqual(landed({ unit: 777n, source: 'top' }, 0n, HAUL), { unit: 777n + 12n, source: 'top' }, 'no volume: only the fee, ceil(11.655) = 12');
});

test('decimal inputs convert to fixed point with the stated rounding', () => {
  assert.equal(fixedOf('12.345', 100, 'up'), 1235);
  assert.equal(fixedOf('12.345', 100, 'down'), 1234);
  assert.equal(fixedOf(' 1.5 ', 100, 'up'), 150);
  assert.equal(fixedOf('7', 100, 'up'), 700);
  assert.equal(fixedOf('0.001', 100, 'up'), 1);
  assert.equal(fixedOf('0.0', 100, 'up'), 0);
  assert.equal(fixedOf('0.00001', 10_000, 'down'), 0);
  for (const bad of ['', ' ', '1e3', '-1', '1,5', '.5', '5.', 'abc', '1.2.3', '99999999999999999999']) assert.equal(fixedOf(bad, 100, 'up'), undefined, `"${bad}" refused`);
  const ok = { rate: '12.345', fee: '1.5', maxM3: '350000', minReward: '0.001' };
  assert.deepEqual(haulOf(ok), { rateH: 1235, feeE4: 150, maxM3E4: 3_500_000_000, minRewardH: 1 });
  assert.equal(haulOf({ ...ok, maxM3: '0.00001' }), undefined, 'a max volume that floors to 0 turns hauling off');
  assert.equal(haulOf({ ...ok, fee: '100.01' }), undefined, 'a fee above 100 %');
  assert.deepEqual(haulOf({ ...ok, fee: '100' })?.feeE4, 10_000);
  for (const k of ['rate', 'fee', 'maxM3', 'minReward'] as const) {
    assert.equal(haulOf({ ...ok, [k]: '' }), undefined, `${k} empty`);
    assert.equal(haulOf({ ...ok, [k]: '1e3' }), undefined, `${k} invalid`);
  }
});

test('a stored haul with maxM3E4 0 is no haul', () => {
  assert.equal(basisOf({ priceBasis: hub({ ...HAUL, maxM3E4: 0 }) }).haul, undefined);
  assert.deepEqual(basisOf({ priceBasis: hub(HAUL) }).haul, HAUL);
});

test('a float packaged volume becomes volumeE4 by rounding, once', () => {
  assert.equal(volumeE4Of(0.01), 100n);
  assert.equal(volumeE4Of(2.5), 25_000n);
  assert.equal(volumeE4Of(0.1 + 0.2), 3000n, 'float noise is gone');
  assert.equal(volumeE4Of(0), 0n);
  assert.equal(volumeE4Of(Number.NaN), undefined);
  assert.equal(volumeE4Of(Number.POSITIVE_INFINITY), undefined);
  assert.equal(volumeE4Of(-1), undefined);
});

test('top-up = n × minimum reward − built-in hauling, never negative', () => {
  const line = { entry: { unit: 1000n, source: 'top' } as PriceEntry, qty: 10n, volumeE4: 10_000n };
  // 10 units of 1 m³ at 1.00 ISK/m³: built-in 10 × 100 = 1000; 10 m³ over 5 m³ contracts = 2.
  const h: Haul = { rateH: 100, feeE4: 0, maxM3E4: 50_000, minRewardH: 5_000 };
  assert.deepEqual(haulLine([line], h), { builtIn: 1000n, contracts: 2, topUp: 9000n, m3E4: 100_000n });
  assert.equal(haulLine([line], { ...h, minRewardH: 100 }).topUp, 0n, 'built-in 1000 exceeds 2 × 100');
  assert.deepEqual(haulLine([], h), { builtIn: 0n, contracts: 0, topUp: 0n, m3E4: 0n });
});

test('built-in hauling over a walked ladder equals Σ qty × (landed − price), the leftover at the last step', () => {
  // 1 m³ at 1.00 ISK/m³ = 100 per unit; fee 1 %.
  const h: Haul = { rateH: 100, feeE4: 100, maxM3E4: 100_000, minRewardH: 0 };
  const e: PriceEntry = { unit: 1000n, source: 'depth', ladder: [{ price: 1000n, qty: 3n, orderId: 1n }, { price: 2000n, qty: 2n, orderId: 2n }] };
  // price 1000: landed 1000 + 100 + 10 = 1110 (+110 per unit); price 2000: 2000 + 100 + 20 = 2120 (+120).
  const a = { entry: e, qty: 4n, volumeE4: 10_000n }; // 3 × 110 + 1 × 120
  const b = { entry: e, qty: 10n, volumeE4: 10_000n }; // 3 × 110 + 2 × 120 + the leftover 5 × 120 at the last step
  const r = haulLine([a, b], h);
  assert.equal(r.builtIn, 450n + 1170n);
  assert.equal(r.builtIn, lineCost(landed(e, 10_000n, h), 4n).cost! - lineCost(e, 4n).cost! + lineCost(landed(e, 10_000n, h), 10n).cost! - lineCost(e, 10n).cost!);
  assert.equal(r.m3E4, 140_000n);
  assert.equal(r.contracts, 2, 'ceil(14 m³ / 10 m³)');
  // A line the entry cannot price adds no cost but its volume.
  const none = haulLine([{ entry: { unit: 0n, source: 'top' }, qty: 5n, volumeE4: 10_000n }], h);
  assert.equal(none.builtIn, 0n);
  assert.equal(none.m3E4, 50_000n);
});

test('an item larger than one contract is flagged', () => {
  const live: Live = { now: NOW, skills: SKILLS0, prices: [cellOf(34, [{ price: 1000n, qty: 100n }]), cellOf(35, [{ price: 1000n, qty: 100n }])], volumes: new Map([[34, 3_000_001n], [35, 10_000n]]) };
  const p = planHaul([{ typeId: 34, quantity: 2 }, { typeId: 35, quantity: 2 }], live, { priceBasis: hub(HAUL) })!;
  assert.deepEqual([...p.big], [34]);
  assert.equal(p.m3E4, 2n * 3_000_001n + 2n * 10_000n, 'a large item still counts');
  assert.equal(p.contracts, Number((2n * 3_000_001n + 20_000n + 2_999_999n) / 3_000_000n));
});

test('no haul values: prices unchanged and the not-included flag set', () => {
  const prices = [cellOf(34, [{ price: 1000n, qty: 100n }])];
  const raw = buildSnapshots({ now: NOW, skills: SKILLS0, prices });
  const volumes = new Map([[34, 10_000n]]);
  assert.deepEqual(buildSnapshots({ now: NOW, skills: SKILLS0, prices, volumes, priceBasis: hub(undefined) }).prices, raw.prices, 'a v2 basis without a haul');
  assert.deepEqual(buildSnapshots({ now: NOW, skills: SKILLS0, prices, volumes, priceBasis: hub({ ...HAUL, maxM3E4: 0 }) }).prices, raw.prices, 'a max volume of 0');
  assert.deepEqual(buildSnapshots({ now: NOW, skills: SKILLS0, prices, volumes }).prices, raw.prices, 'no basis');
  assert.equal(planHaul([{ typeId: 34, quantity: 1 }], { now: NOW, skills: SKILLS0, prices, volumes }, { priceBasis: hub(undefined) }), null, 'hauling off: "Hauling not included"');
  assert.equal(planHaul([{ typeId: 34, quantity: 1 }], { now: NOW, skills: SKILLS0, prices, volumes }, {}), null);
});

test('buildSnapshots lands every priced type under a haul', () => {
  const prices = [cellOf(34, [{ price: 1000n, qty: 100n }])];
  const out = buildSnapshots({ now: NOW, skills: SKILLS0, prices, volumes: new Map([[34, 25_000n]]), priceBasis: hub(HAUL) }).prices![34]!;
  assert.equal(out.unit, 1000n + 3088n + 15n);
  assert.deepEqual(out.ladder, [{ price: 4103n, qty: 100n }]);
  assert.equal(out.source, 'depth');
});

test('an own price is never landed and has no Home ladder', () => {
  const live: Live = {
    now: NOW, skills: SKILLS0, prices: [cellOf(34, [{ price: 1000n, qty: 100n }]), cellOf(35, [{ price: 1000n, qty: 100n }])],
    volumes: new Map([[34, 25_000n], [35, 25_000n]]), ownPrices: { '34': '777' }, priceBasis: hub(HAUL),
  };
  const s = buildSnapshots(live).prices!;
  assert.deepEqual(s[34], { unit: 777n, source: 'own' }, 'raw, no ladder, no rest');
  assert.equal(s[35]!.unit, 1000n + 3088n + 15n, 'the other type is landed');
  const both = planHaul([{ typeId: 34, quantity: 5 }, { typeId: 35, quantity: 5 }], live, { priceBasis: hub(HAUL) })!;
  const only = planHaul([{ typeId: 35, quantity: 5 }], live, { priceBasis: hub(HAUL) })!;
  assert.deepEqual(both, only, 'the own-priced line adds nothing to builtIn, m3E4, contracts or topUp');
});

test('a type with no packaged volume is not landed and is listed as unknown', () => {
  const live: Live = { now: NOW, skills: SKILLS0, prices: [cellOf(34, [{ price: 1000n, qty: 100n }])], volumes: new Map(), priceBasis: hub(HAUL) };
  assert.equal(buildSnapshots(live).prices![34]!.unit, 1000n);
  const p = planHaul([{ typeId: 34, quantity: 3 }], live, { priceBasis: hub(HAUL) })!;
  assert.deepEqual([...p.unknown], [34]);
  assert.equal(p.builtIn, 0n);
  assert.equal(p.m3E4, 0n);
  assert.equal(p.contracts, 0);
});

test('engine: landed prices raise the engine total by exactly the built-in hauling', { timeout: 900_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const base = await goldenLive();
  const volumes = new Map<number, bigint>([[34, 100n], [35, 5_000n], [36, 20_000n]]);
  const { client } = await h.realClient();
  try {
    const run = async (input: Record<string, unknown>) => {
      const draft = goldenDraft();
      Object.assign(draft.input as Record<string, unknown>, input);
      const live: Live = { ...base, volumes };
      const out = await planOnce(client, draft, live);
      const r = out.result as { totals: { cost: { total: string } }; buyList: Array<{ typeId: number; quantity: number }> };
      const lines = r.buyList.filter((b) => b.quantity > 0).map((b) => ({ typeId: b.typeId, quantity: b.quantity }));
      return { total: BigInt(r.totals.cost.total), lines, live, input: out.input as { priceBasis?: unknown } };
    };
    const off = await run({ priceBasis: hub(undefined) });
    const on = await run({ priceBasis: hub(HAUL) });
    const ph = planHaul(on.lines, on.live, on.input);
    assert.ok(ph !== null && ph.builtIn > 0n, 'the plan buys something and hauls it');
    assert.equal(on.total - off.total, ph.builtIn, 'the hauling is inside the engine total, by exactly the built-in line');
  } finally { client.dispose(); }
});

test('a volume too large for a safe integer is unknown, not a throw', () => {
  assert.equal(volumeE4Of(Number.MAX_VALUE), undefined);
  assert.equal(volumeE4Of(1e12), undefined);
});

// ---- Home as a price source (hauling of the Jita part only) -------------------------------------------------------------------
const HOME_ST: MyMarket = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home' };
const homeBasis = (home: MyMarket) => ({ v: 2, side: 'sell', hub: 'jita', from: FROM, home, haul: HAUL });
const homeCellOf = (typeId: number, ladder: { price: bigint; qty: bigint }[]): MarketCell => ({ typeId, pending: false, depth: { ladder, fetchedAt: new Date(NOW).toISOString(), expiresAt: FUTURE, pages: 1 } });

test('own price skips Home', () => {
  const live: Live = {
    now: NOW, skills: SKILLS0, prices: [cellOf(34, [{ price: 1000n, qty: 100n }])], volumes: new Map([[34, 25_000n]]), ownPrices: { '34': '777' },
    home: new Map([[34, homeCellOf(34, [{ price: 5n, qty: 100n }])]]), priceBasis: homeBasis(HOME_ST),
  };
  assert.deepEqual(buildSnapshots(live).prices![34], { unit: 777n, source: 'own' }, 'the own price, no Home ladder');
  assert.equal(pricedOf(live.prices![0]!, live).home, 0n, 'no Home fill for an own price');
  const p = planHaul([{ typeId: 34, quantity: 5 }], live, { priceBasis: homeBasis(HOME_ST) })!;
  assert.equal(p.m3E4, 0n, 'no hauling, no Home fill');
});

test('hauling counts only the Jita part', () => {
  const jita = [{ price: 1000n, qty: 1000n }];
  const live: Live = {
    now: NOW, skills: SKILLS0, prices: [cellOf(34, jita), cellOf(35, jita), cellOf(36, jita)],
    volumes: new Map([[34, 25_000n], [35, 3_000_001n]]),
    home: new Map([[34, homeCellOf(34, [{ price: 500n, qty: 60n }])], [35, homeCellOf(35, [{ price: 500n, qty: 200n }])], [36, homeCellOf(36, [{ price: 500n, qty: 200n }])]]),
    priceBasis: homeBasis(HOME_ST),
  };
  const input = { priceBasis: homeBasis(HOME_ST) };
  const part = planHaul([{ typeId: 34, quantity: 100 }], live, input)!;
  const want = haulLine([{ entry: { unit: 1000n, ladder: [{ price: 1000n, qty: 1000n }], source: 'depth' }, qty: 40n, volumeE4: 25_000n }], HAUL);
  assert.deepEqual({ ...part, big: undefined, unknown: undefined }, { ...want, big: undefined, unknown: undefined }, 'the 40 units beyond Home are hauled');
  const whole = planHaul([{ typeId: 35, quantity: 100 }, { typeId: 36, quantity: 100 }], live, input)!;
  assert.equal(whole.m3E4, 0n, 'a line wholly at Home is not hauled');
  assert.equal(whole.builtIn, 0n);
  assert.equal(whole.contracts, 0);
  assert.equal(whole.big.size, 0, 'not flagged big');
  assert.equal(whole.unknown.size, 0, 'not flagged unknown (type 36 has no volume)');
});

test('Home at the hub hauls nothing', () => {
  const live: Live = {
    now: NOW, skills: SKILLS0, prices: [cellOf(34, [{ price: 1000n, qty: 100n }])], volumes: new Map([[34, 25_000n]]),
    home: new Map([[34, homeCellOf(34, [{ price: 5n, qty: 100n }])]]),
  };
  const zero = { builtIn: 0n, contracts: 0, topUp: 0n, m3E4: 0n, big: new Set<number>(), unknown: new Set<number>() };
  assert.deepEqual(planHaul([{ typeId: 34, quantity: 5 }], live, { priceBasis: homeBasis({ v: 1, kind: 'hub', hub: 'jita' }) }), zero);
  assert.deepEqual(planHaul([{ typeId: 34, quantity: 5 }], live, { priceBasis: homeBasis({ ...HOME_ST, stationId: 60003760 }) }), zero);
  assert.notEqual(planHaul([{ typeId: 34, quantity: 5 }], live, { priceBasis: { ...homeBasis(HOME_ST), haul: undefined } }), zero, 'without a haul it is still null');
});

const noJita = (typeId: number): PriceCell => ({ typeId, state: 'depth', pending: false, depth: { ladder: [], fetchedAt: new Date(NOW).toISOString(), expiresAt: FUTURE, pages: 1 } });

test('a type with no Jita entry is priced from Home alone, and nothing of it is hauled', () => {
  const live: Live = {
    now: NOW, skills: SKILLS0, prices: [noJita(34)], volumes: new Map([[34, 25_000n]]),
    home: new Map([[34, homeCellOf(34, [{ price: 500n, qty: 60n }, { price: 700n, qty: 40n }])]]), priceBasis: homeBasis(HOME_ST),
  };
  const p = buildSnapshots(live).prices![34]!;
  assert.equal(p.unit, 500n);
  assert.deepEqual(p.ladder, [{ price: 500n, qty: 60n }, { price: 700n, qty: 40n }]);
  assert.equal(p.rest, undefined, 'no Jita price, no rest');
  assert.equal(pricedOf(live.prices![0]!, live).home, 100n, 'the whole ladder');
  const h = planHaul([{ typeId: 34, quantity: 150 }], live, { priceBasis: homeBasis(HOME_ST) })!;
  assert.equal(h.contracts, 0);
  assert.equal(h.m3E4, 0n);
  assert.equal(h.builtIn, 0n);
});

test('with no Jita entry and no Home ladder the price is still missing', () => {
  const live: Live = {
    now: NOW, skills: SKILLS0, prices: [noJita(34)], volumes: new Map([[34, 25_000n]]),
    home: new Map([[34, homeCellOf(34, [])]]), priceBasis: homeBasis(HOME_ST),
  };
  assert.deepEqual(pricedOf(live.prices![0]!, live), { price: null, home: 0n });
  assert.equal(buildSnapshots(live).prices?.[34], undefined);
  assert.deepEqual(pricedOf(noJita(35), { ...live, home: undefined }), { price: null, home: 0n });
});

test('fixedText gives a stored integer back as its exact plain decimal, no grouping and no trailing zeros', () => {
  assert.equal(fixedText(85000, 100), '850');
  assert.equal(fixedText(150, 100), '1.5');
  assert.equal(fixedText(1235, 100), '12.35');
  assert.equal(fixedText(5, 100), '0.05');
  assert.equal(fixedText(0, 100), '0');
  assert.equal(fixedText(3500000000, 10_000), '350000');
  assert.equal(fixedText(1, 10_000), '0.0001');
  assert.equal(fixedText(120000000, 100), '1200000');
  assert.equal(fixedText(Number.MAX_SAFE_INTEGER, 100), '90071992547409.91');
  for (const t of ['850', '1.5', '0.05', '12.35']) assert.equal(fixedText(fixedOf(t, 100, 'up')!, 100), t, 'the inverse of fixedOf');
  for (const t of ['350000', '0.0001', '12.3456']) assert.equal(fixedText(fixedOf(t, 10_000, 'down')!, 10_000), t, 'the inverse of fixedOf at scale 10 000');
});
