import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PriceCell, MarketCell } from '../src/prices/cache.js';
import { basisOf, heldCost, homeEntry, homeIsHub, marketGapText, marketGaps, priceEntries, shortfallOf, storedBasis, withSide } from '../src/prices/basis.js';
import { noEntryWhy, toPriceEntry } from '../src/prices/entry.js';
import { buildSnapshots, pricedOf } from '../src/plan/snapshots.js';
import type { Live } from '../src/plan/snapshots.js';
import type { PriceEntry } from '../src/prices/entry.js';
import type { MyMarket } from '../src/store/schema.js';
import { canonicalJson } from '../src/plan/canonical.js';
import { planOnce } from '../src/plan/run.js';
import { MAX_HUNDREDTHS } from '../src/prices/hubs.js';
import { engineHelper } from './fakes/oracle.js';
import { goldenDraft, goldenLive, goldenPrices } from './fakes/plan-golden.js';
const SKILLS0 = { industry: 0, advancedIndustry: 0, reactions: 0, science: 0, research: 0, metallurgy: 0 };

const NOW = 1_000;
const FUTURE = new Date(NOW + 600_000).toISOString();
const step = (price: bigint, qty: bigint) => ({ price, qty });
const cell = (typeId: number, o: Partial<PriceCell> = {}): PriceCell => ({ typeId, state: 'depth', pending: false, ...o });
const depthOf = (ladder: ReturnType<typeof step>[], buyLadder?: ReturnType<typeof step>[]) => ({
  ladder, ...(buyLadder ? { buyLadder } : {}), fetchedAt: new Date(NOW).toISOString(), expiresAt: FUTURE, pages: 1,
});
const hubCell = (typeId: number, bid?: bigint): PriceCell => cell(typeId, {
  depth: depthOf([step(1000n, 5000n), step(1200n, 5000n)], bid === undefined ? [] : [step(bid, 100n)]),
});
const cache = (cells: PriceCell[], mk: MarketCell[] = []) => ({
  cell: (t: number) => cells.find((c) => c.typeId === t),
  market: (t: number) => mk.find((c) => c.typeId === t),
});

test('basisOf: absent and legacy values are hub sell, the stored shapes read back', () => {
  assert.equal(basisOf({}).side, 'sell');
  assert.equal(basisOf({ priceBasis: 'depth' }).side, 'sell');
  assert.equal(basisOf({ priceBasis: 'estimate' }).side, 'sell');
  assert.equal(basisOf({ priceBasis: { v: 9, side: 'buy', hub: 'jita' } }).side, 'sell', 'an unknown version reads as sell');
  assert.equal(basisOf({}).hub, 'jita');
  const b = basisOf({ priceBasis: { v: 1, side: 'buy', hub: 'amarr' } });
  assert.equal(b.side, 'buy');
  assert.equal(b.hub, 'amarr');
  const m = basisOf({ priceBasis: { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'station', stationId: 1, systemId: 2, regionId: 3, name: 'X' } } });
  assert.equal(m.side, 'market');
  assert.equal(basisOf({ priceBasis: { v: 1, side: 'market', hub: 'jita' } }).side, 'sell', 'market without a market reads as sell');
});

test('priceEntries: sell is today\'s entry, buy is the bid as a top price, no bid falls back to sell with the reason', () => {
  const c = cache([hubCell(34, 900n), hubCell(35)]);
  const sell = priceEntries(basisOf({}), [34], c, NOW);
  assert.equal(sell.get(34)!.entry.source, 'depth');
  assert.equal(String(sell.get(34)!.entry.unit), '1000');
  const buy = priceEntries(basisOf({ priceBasis: { v: 1, side: 'buy', hub: 'jita' } }), [34, 35], c, NOW);
  assert.equal(String(buy.get(34)!.entry.unit), '900');
  assert.equal(buy.get(34)!.entry.source, 'top');
  assert.equal(buy.get(34)!.fallback, undefined);
  assert.equal(String(buy.get(35)!.entry.unit), '1000');
  assert.equal(buy.get(35)!.entry.source, 'depth');
  assert.equal(buy.get(35)!.fallback, 'no buy orders, priced at sell');
});

test('priceEntries: the bid comes from the estimate book when there is no depth', () => {
  const est = cell(36, { state: 'estimate', estimate: { unit: 2000n, asOf: 'x', hub: 'jita', book: { buy: 1500n, sellVolume: 1, buyVolume: 1 } } });
  const miss = cell(37, { state: 'estimate', estimate: { unit: 2000n, asOf: 'x', hub: 'jita', book: { buy: 'estimate_missing', sellVolume: 1, buyVolume: 0 } } });
  const e = priceEntries(basisOf({ priceBasis: { v: 1, side: 'buy', hub: 'jita' } }), [36, 37], cache([est, miss]), NOW);
  assert.equal(String(e.get(36)!.entry.unit), '1500');
  assert.equal(e.get(37)!.fallback, 'no buy orders, priced at sell');
  assert.equal(String(e.get(37)!.entry.unit), '2000');
});

test('priceEntries: market side uses the market ladder, else the hub entry', () => {
  const mk: MarketCell = { typeId: 34, pending: false, depth: depthOf([step(800n, 7500n)]) };
  const b = basisOf({ priceBasis: { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'hub', hub: 'amarr' } } });
  const e = priceEntries(b, [34, 35], cache([hubCell(34), hubCell(35)], [mk]), NOW);
  assert.equal(String(e.get(34)!.entry.unit), '800');
  assert.equal(String(e.get(35)!.entry.unit), '1000');
});

test('shortfallOf: 10,000 wanted, 7,500 on the market: 2,500 from the hub at sell and at buy', () => {
  const mk: MarketCell = { typeId: 34, pending: false, depth: depthOf([step(800n, 7500n)]) };
  const s = shortfallOf({ typeId: 34, qty: 10_000 }, { hub: hubCell(34, 900n), market: mk }, NOW);
  assert.equal(String(s.short), '2500');
  assert.equal(String(s.sell), String(2500n * 1000n));
  assert.equal(String(s.buy), String(2500n * 900n));
  assert.equal(s.buyFallback, false);
});

test('shortfallOf: the sell walk goes up the ladder, past its end at the last price; no bid prices the buy at sell', () => {
  const mk: MarketCell = { typeId: 34, pending: false, depth: depthOf([]) };
  const s = shortfallOf({ typeId: 34, qty: 12_000 }, { hub: hubCell(34), market: mk }, NOW);
  assert.equal(String(s.short), '12000');
  assert.equal(String(s.sell), String(5000n * 1000n + 5000n * 1200n + 2000n * 1200n));
  assert.equal(String(s.buy), String(s.sell));
  assert.equal(s.buyFallback, true);
  const none = shortfallOf({ typeId: 34, qty: 100 }, { hub: hubCell(34, 900n), market: { typeId: 34, pending: false, depth: depthOf([step(1n, 500n)]) } }, NOW);
  assert.equal(String(none.short), '0');
  assert.equal(String(none.sell), '0');
});

test('buildSnapshots: a buy basis sends the bid as a top price, an absent basis gives today\'s snapshot', () => {
  const live = { now: NOW, skills: SKILLS0, prices: [hubCell(34, 900n)] };
  const today = buildSnapshots(live).prices![34]!;
  assert.equal(today.source, 'depth');
  assert.deepEqual(buildSnapshots({ ...live, priceBasis: undefined }).prices, buildSnapshots(live).prices);
  const buy = buildSnapshots({ ...live, priceBasis: { v: 1, side: 'buy', hub: 'jita' } }).prices![34]!;
  assert.equal(String(buy.unit), '900');
  assert.equal(buy.source, 'top');
  assert.equal(buy.ladder, undefined);
});

test('heldCost: the market ladder walked cheapest first for what is held, nothing without a market', () => {
  const mk: MarketCell = { typeId: 34, pending: false, depth: depthOf([step(800n, 7500n)]) };
  assert.equal(String(heldCost({ qty: 10_000 }, mk)), String(7500n * 800n));
  assert.equal(String(heldCost({ qty: 100 }, mk)), String(100n * 800n));
  assert.equal(String(heldCost({ qty: 100 }, undefined)), '0');
});

// The market side sends the hub's sell entry as the engine's `rest` (engine 2.4.0 PriceEntry.rest), so what the market ladder
// cannot fill is priced from the hub by the engine itself, not past the market ladder's end.
const MARKET = { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'hub', hub: 'amarr' } } as const;

test('buildSnapshots: a market entry carries the hub sell ladder as rest; no rest without a market ladder or on sell and buy', () => {
  const mk: MarketCell = { typeId: 34, pending: false, depth: depthOf([step(800n, 7500n)]) };
  const live = { now: NOW, skills: SKILLS0, prices: [hubCell(34, 900n)], market: new Map([[34, mk]]) };
  const json = canonicalJson(buildSnapshots({ ...live, priceBasis: MARKET }).prices![34]);
  assert.ok(json.includes('"rest":{'), json);
  assert.ok(json.includes('"rest":{"ladder":[{"price":1000,"qty":5000},{"price":1200,"qty":5000}]'), json);
  assert.ok(json.startsWith('{"ladder":[{"price":800,"qty":7500}]'), json);
  assert.ok(!canonicalJson(buildSnapshots(live).prices![34]).includes('"rest"'), 'sell has no rest');
  assert.ok(!canonicalJson(buildSnapshots({ ...live, priceBasis: { v: 1, side: 'buy', hub: 'jita' } }).prices![34]).includes('"rest"'), 'buy has no rest');
  const empty: MarketCell = { typeId: 34, pending: false, depth: depthOf([]) };
  const all = canonicalJson(buildSnapshots({ ...live, market: new Map([[34, empty]]), priceBasis: MARKET }).prices![34]);
  assert.ok(!all.includes('"rest"'), 'an empty market ladder: the hub entry prices the whole quantity');
  assert.ok(all.startsWith('{"ladder":[{"price":1000,'), all);
});

test('buildSnapshots: a rest outside the ISK range is refused like a ladder step', () => {
  const mk: MarketCell = { typeId: 34, pending: false, depth: depthOf([step(800n, 7500n)]) };
  const bad = cell(34, { depth: depthOf([step(MAX_HUNDREDTHS + 1n, 1n)]) });
  assert.throws(() => buildSnapshots({ now: NOW, skills: SKILLS0, prices: [bad], market: new Map([[34, mk]]), priceBasis: MARKET }), /below zero or too large/);
});

test('engine 2.4.0: a market-basis buy costs the market ladder part plus the hub-sell shortfall', { timeout: 900_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const base = await goldenLive();
  const draft = goldenDraft();
  (draft.input as Record<string, unknown>).priceBasis = { ...MARKET };
  const tri = goldenPrices()[0]!;
  const mk: MarketCell = { typeId: 34, pending: false, depth: { ladder: [{ price: 300n, qty: 1000n }, { price: 350n, qty: 500n }], fetchedAt: tri.depth!.fetchedAt, expiresAt: tri.depth!.expiresAt, pages: 1 } };
  const { client } = await h.realClient();
  let got: { buyList: { typeId: number; quantity: number; cost?: unknown }[]; warnings: { code: string; typeId?: number }[] };
  try {
    got = (await planOnce(client, draft, { ...base, market: new Map([[34, mk]]) })).result as typeof got;
  } finally { client.dispose(); }
  const line = got.buyList.find((b) => b.typeId === 34);
  assert.ok(line !== undefined, 'the plan buys Tritanium');
  assert.ok(line.quantity > 1500, `more than the market holds: ${line.quantity}`);
  const want = heldCost({ qty: line.quantity }, mk) + shortfallOf({ typeId: 34, qty: line.quantity }, { hub: tri, market: mk }, base.now).sell!;
  assert.equal(String(line.cost), String(want));
  assert.ok(got.warnings.some((w) => w.code === 'price_rest_used' && w.typeId === 34), 'the engine says it used the rest');
});

test('marketGaps: only the market-not-read gap counts, and only under a market basis', () => {
  const mk: MarketCell = { typeId: 34, pending: false, depth: depthOf([step(800n, 7500n)]) };
  const market = new Map([[34, mk]]);
  const basis = basisOf({ priceBasis: MARKET });
  const live = (prices: PriceCell[], m = market) => ({ now: NOW, prices, market: m });
  const noHub = [cell(34, { state: 'failed' })];
  assert.deepEqual(marketGaps(live(noHub), basis), [], 'marketGaps is the market-not-read gap only');
  assert.deepEqual(marketGaps(live([hubCell(34, 900n)], new Map()), basis), [34], 'a market cell not read');
  assert.deepEqual(marketGaps(live([cell(34, { state: 'failed' })], new Map()), basisOf({})), [], 'a hub basis has no market gap');
});

test('marketGapText names the configured hub', () => {
  assert.match(marketGapText(1, 'x', 'dodixie'), /such as Dodixie sell/);
  assert.doesNotMatch(marketGapText(1, 'x', 'dodixie'), /Jita/);
  assert.match(marketGapText(1, 'x'), /such as Jita sell/, 'the default hub');
});

// toPriceEntry is null in three cases, and only the first is the hub having no sell order. A stale or missing reading is no proof of that.
test('R5: each null case of toPriceEntry has its reason; a priced cell has none', () => {
  const PAST = new Date(NOW - 1).toISOString();
  const OLD = new Date(NOW - 15 * 60_000 - 1).toISOString(); // read more than the 15 minute reuse ago
  const est = { unit: 900n, asOf: '', hub: 'jita' } as never;
  const cases: [string, PriceCell, string | null][] = [
    ['unexpired depth, no sell order', cell(34, { depth: depthOf([]) }), 'no_sell_orders'],
    ['expired depth, no estimate', cell(34, { state: 'estimate', depth: { ...depthOf([step(1000n, 5n)]), fetchedAt: OLD, expiresAt: PAST } }), 'stale'],
    ['expired empty depth, no estimate', cell(34, { state: 'estimate', depth: { ...depthOf([]), fetchedAt: OLD, expiresAt: PAST } }), 'stale'],
    ['queued, nothing read', cell(34, { state: 'queued', pending: true }), 'unread'],
    ['failed, no estimate', cell(34, { state: 'failed', error: { code: 'esi_500', at: '' } } as never), 'unread'],
    ['none', cell(34, { state: 'none' } as never), 'unread'],
    ['unexpired depth with a sell order', hubCell(34), null],
    ['expired depth with an estimate', cell(34, { state: 'estimate', estimate: est, depth: { ...depthOf([]), fetchedAt: OLD, expiresAt: PAST } }), null],
    ['failed with an estimate', cell(34, { state: 'failed', estimate: est }), null],
  ];
  for (const [name, c, why] of cases) {
    assert.equal(toPriceEntry(c, NOW) === null, why !== null, `${name}: toPriceEntry`);
    assert.equal(noEntryWhy(c, NOW), why, name);
  }
});

test('marketGapText says why, what happened and what to do (retry, or choose a hub basis such as Jita)', () => {
  const t = marketGapText(2, 'nothing was priced');
  assert.match(t, /my market could not be read for 2 items/, 'why');
  assert.match(t, /still reading or the read failed/, 'cause');
  assert.match(t, /Try again in a moment/, 'retry');
  assert.match(t, /choose a hub price basis such as Jita/, 'the way out');
  assert.match(marketGapText(1, 'x'), /for 1 item \(/, 'singular');
});

// ---- priceBasis v2: home, haul and from beside side and hub ----

const HOME = { v: 1 as const, kind: 'station' as const, stationId: 60000001, systemId: 30000001, regionId: 10000001, name: 'Home' };
const HAUL = { rateH: 120_000, feeE4: 150, maxM3E4: 3_500_000_000, minRewardH: 1_000_000 };
const FROM = { side: true, home: false, haul: true };
const v2 = (side: 'sell' | 'buy', o: Record<string, unknown> = { home: HOME, haul: HAUL, from: FROM }) => ({ v: 2, side, hub: 'jita', ...o });

test('basisOf reads v1 market and v2 sell/buy with haul', () => {
  const m = basisOf({ priceBasis: { v: 1, side: 'market', hub: 'amarr', market: HOME } });
  assert.deepEqual(m, { side: 'market', hub: 'amarr', market: HOME }, 'v1 market maps as before');
  assert.deepEqual(basisOf({ priceBasis: v2('sell') }), { side: 'sell', hub: 'jita', home: HOME, haul: HAUL, from: FROM });
  assert.deepEqual(basisOf({ priceBasis: v2('buy', { haul: HAUL, from: FROM }) }), { side: 'buy', hub: 'jita', haul: HAUL, from: FROM });
  assert.deepEqual(basisOf({ priceBasis: { ...v2('buy'), hub: 'amarr' } }).hub, 'amarr');
  assert.equal(basisOf({ priceBasis: { ...v2('buy'), side: 'market' } }).side, 'sell', 'v2 has no market side');
  // Damaged parts are dropped one by one, never read as numbers or names.
  assert.equal(basisOf({ priceBasis: v2('buy', { haul: { ...HAUL, feeE4: 10_001 }, from: FROM }) }).haul, undefined, 'a fee over 100 %');
  assert.equal(basisOf({ priceBasis: v2('buy', { haul: { ...HAUL, rateH: -1 }, from: FROM }) }).haul, undefined, 'a negative rate');
  assert.equal(basisOf({ priceBasis: v2('buy', { haul: { rateH: 1 }, from: FROM }) }).haul, undefined, 'a partial haul');
  const noHome = basisOf({ priceBasis: v2('buy', { home: { v: 1, kind: 'nowhere' }, from: FROM }) });
  assert.deepEqual(noHome, { side: 'buy', hub: 'jita', from: FROM }, 'a damaged home is dropped, the rest reads');
});

test('a v2 basis without a valid from is read as hub sell by basisOf (plan 2.3: from is required)', () => {
  for (const from of [undefined, { side: 1 }, { side: true, home: true }, 'yes']) {
    const stored = from === undefined ? v2('buy', { home: HOME, haul: HAUL }) : v2('buy', { home: HOME, haul: HAUL, from });
    assert.deepEqual(basisOf({ priceBasis: stored }), { side: 'sell', hub: 'jita' }, JSON.stringify(from));
  }
  assert.equal(storedBasis(basisOf({ priceBasis: { v: 2, side: 'sell', hub: 'jita' } })), undefined, 'a bare v2 is not a valid v2');
});

test('withSide on a v2 without a valid from takes the v1 path, so nothing unreadable is stored back', () => {
  const bad = v2('buy', { home: HOME, haul: HAUL });
  assert.deepEqual(withSide(bad as never, 'buy'), { v: 1, side: 'buy', hub: 'jita' }, 'a buy switch is a v1 buy');
  assert.equal(withSide(bad as never, 'sell'), undefined, 'a sell switch is absent, as hub sell');
  assert.deepEqual(withSide(v2('sell', { from: { side: 1 } }) as never, 'buy'), { v: 1, side: 'buy', hub: 'jita' });
});

test('withSide keeps haul, home and from; a v2 sell is never undefined', () => {
  const buy = v2('buy');
  const sell = withSide(buy as never, 'sell');
  assert.deepEqual(sell, v2('sell'), 'only side changes');
  assert.deepEqual(buy, v2('buy'), 'the input is not changed');
  assert.deepEqual(withSide(v2('sell', { haul: HAUL, from: FROM }) as never, 'buy'), v2('buy', { haul: HAUL, from: FROM }));
  assert.deepEqual(withSide(v2('sell', { from: FROM }) as never, 'sell'), v2('sell', { from: FROM }), 'a v2 sell with only from stays v2');
  assert.deepEqual(storedBasis({ side: 'sell', hub: 'jita', haul: HAUL, from: FROM }), v2('sell', { haul: HAUL, from: FROM }), 'a sell with haul is stored as v2');
  assert.deepEqual(storedBasis({ side: 'sell', hub: 'jita', home: HOME, from: FROM }), v2('sell', { home: HOME, from: FROM }));
  assert.deepEqual(storedBasis({ side: 'sell', hub: 'jita', from: FROM }), v2('sell', { from: FROM }));
});

test('withSide on a v1 or absent basis behaves as storedBasis did', () => {
  assert.equal(withSide(undefined, 'sell'), undefined, 'absent to sell: absent');
  assert.deepEqual(withSide(undefined, 'buy'), { v: 1, side: 'buy', hub: 'jita' });
  assert.deepEqual(withSide(undefined, 'market', HOME), { v: 1, side: 'market', hub: 'jita', market: HOME });
  assert.equal(withSide(undefined, 'market'), undefined, 'market without a market: absent');
  const b1 = { v: 1 as const, side: 'buy' as const, hub: 'amarr' as const };
  assert.equal(withSide(b1, 'sell'), undefined, 'v1 buy to sell: absent, as today');
  assert.deepEqual(withSide(b1, 'market', HOME), { v: 1, side: 'market', hub: 'amarr', market: HOME });
  assert.deepEqual(withSide({ v: 1, side: 'market', hub: 'jita', market: HOME }, 'buy'), { v: 1, side: 'buy', hub: 'jita' });
});

test('withSide takes the page hub on the v1 or absent path and a valid v2 keeps its own', () => {
  assert.deepEqual(withSide(undefined, 'buy', undefined, 'amarr'), { v: 1, side: 'buy', hub: 'amarr' });
  assert.deepEqual(withSide({ v: 1, side: 'market', hub: 'jita', market: HOME }, 'buy', undefined, 'amarr'), { v: 1, side: 'buy', hub: 'amarr' });
  assert.deepEqual(withSide(v2('sell', { from: FROM }) as never, 'buy', undefined, 'amarr'), v2('buy', { from: FROM }), 'a valid v2 keeps its hub');
});

test('storedBasis(basisOf(v2)) deep-equals its v2 input', () => {
  for (const side of ['sell', 'buy'] as const) {
    for (const o of [{ home: HOME, haul: HAUL, from: FROM }, { haul: HAUL, from: FROM }, { home: HOME, from: FROM }, { from: FROM }]) {
      const stored = v2(side, o);
      assert.deepEqual(storedBasis(basisOf({ priceBasis: stored })), stored, `${side} ${Object.keys(o).join('+')}`);
    }
  }
});

// ---- Home as a price source ---------------------------------------------------------------------------------------------------
const homeCell = (typeId: number, ladder: ReturnType<typeof step>[]): MarketCell => ({ typeId, pending: false, depth: depthOf(ladder) });
const jitaEntry = (): PriceEntry => ({ unit: 1000n, source: 'depth', ladder: [{ price: 1000n, qty: 10n }, { price: 1100n, qty: 10n }] });

test('home ladder keeps only steps below Jita landed, rest is Jita landed', () => {
  const home = homeCell(34, [step(1500n, 5n), step(800n, 5n), step(900n, 3n), step(1000n, 2n)]);
  const jita = jitaEntry();
  const before = structuredClone(jita);
  const e = homeEntry(home, jita, NOW)!;
  assert.deepEqual(e.ladder, [step(800n, 5n), step(900n, 3n)], 'sorted ascending; a step at or above the Jita unit is dropped');
  assert.equal(e.unit, 800n);
  assert.equal(e.source, 'depth');
  assert.deepEqual(e.rest, { unit: 1000n, ladder: [{ price: 1000n, qty: 10n }, { price: 1100n, qty: 10n }], source: 'depth' });
  assert.notEqual(e.rest!.ladder, jita.ladder, 'the rest ladder is a copy');
  assert.deepEqual(jita, before, 'the input is not changed');
  const all = homeEntry(home, null, NOW)!;
  assert.equal(all.ladder!.length, 4, 'with no Jita price every Home step stays');
  assert.equal(all.rest, undefined, 'and there is no rest');
  assert.equal(homeEntry(undefined, jita, NOW), jita, 'no Home read: the Jita entry unchanged');
  assert.equal(homeEntry({ typeId: 34, pending: true, depth: depthOf([step(1n, 1n)]) }, jita, NOW), jita, 'a pending Home read is not usable');
  assert.equal(homeEntry(homeCell(34, [step(1n, 1n)]), jita, NOW + 10_000_000), jita, 'an expired Home read is not usable');
});

test('no cheaper home step: the Jita landed entry alone (no empty ladder with rest)', () => {
  const jita = jitaEntry();
  assert.equal(homeEntry(homeCell(34, [step(1000n, 5n), step(1200n, 5n)]), jita, NOW), jita);
  assert.equal(homeEntry(homeCell(34, []), jita, NOW), jita, 'an empty Home ladder');
  assert.equal(homeEntry(homeCell(34, []), null, NOW), null, 'nothing anywhere');
});

test('rest is never nested', () => {
  const withRest: PriceEntry = { unit: 1000n, source: 'depth', ladder: [{ price: 1000n, qty: 4n }], rest: { unit: 1300n, source: 'depth' } };
  const e = homeEntry(homeCell(34, [step(700n, 2n)]), withRest, NOW)!;
  assert.deepEqual(e.rest, { unit: 1000n, ladder: [{ price: 1000n, qty: 4n }], source: 'depth' });
  assert.equal(e.rest!.rest, undefined);
});

const HOME_ST: MyMarket = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home' };
const FROM9 = { side: true, home: false, haul: false };
const basis9 = (home: MyMarket | undefined, haul = false) => ({ v: 2, side: 'sell', hub: 'jita', from: FROM9, ...(home === undefined ? {} : { home }), ...(haul ? { haul: { rateH: 1235, feeE4: 150, maxM3E4: 3_000_000, minRewardH: 5_000 } } : {}) });

test('Home at Jita (hub jita or station 60003760) uses the raw Jita entry: no haul, no ladder split', () => {
  assert.equal(homeIsHub({ v: 1, kind: 'hub', hub: 'jita' }, 'jita'), true);
  assert.equal(homeIsHub({ v: 1, kind: 'hub', hub: 'amarr' }, 'jita'), false);
  assert.equal(homeIsHub({ v: 1, kind: 'station', stationId: 60003760, systemId: 1, regionId: 2, name: 'Home' }, 'jita'), true);
  assert.equal(homeIsHub(HOME_ST, 'jita'), false);
  assert.equal(homeIsHub({ v: 1, kind: 'structure', structureId: 60003760, name: 'Home', characterId: 1 }, 'jita'), false, 'a structure is never the hub');
  const prices = [cell(34, { depth: depthOf([step(1000n, 100n)]) })];
  const live: Live = { now: NOW, skills: SKILLS0, prices, volumes: new Map([[34, 25_000n]]), home: new Map([[34, homeCell(34, [step(10n, 50n)])]]) };
  for (const home of [{ v: 1, kind: 'hub', hub: 'jita' }, { v: 1, kind: 'station', stationId: 60003760, systemId: 1, regionId: 2, name: 'Home' }] as MyMarket[]) {
    const r = pricedOf(prices[0]!, { ...live, priceBasis: basis9(home, true) });
    assert.equal(r.home, 0n);
    assert.deepEqual(r.price, { unit: 1000n, ladder: [step(1000n, 100n)], source: 'depth' }, 'raw: not landed, no Home split');
  }
  const away = pricedOf(prices[0]!, { ...live, priceBasis: basis9(HOME_ST, false) });
  assert.equal(away.home, 50n, 'a Home elsewhere does split');
  assert.equal(away.price!.unit, 10n);
});
