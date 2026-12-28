// Reaction formulas a plan has to buy are always priced at the hub's sell orders, also under the hub buy basis (a bid for a formula is a joke).
// Everything else a plan buys keeps the project's basis. The rule has one source (formulaLive); these tests hold every place to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MarketCell, PriceCell } from '../src/prices/cache.js';
import { basisOf, formulaBasis, formulaStored } from '../src/prices/basis.js';
import { priceFormulas } from '../src/ui/formulas.js';
import { formulasLine } from '../src/ui/assume-drawer.js';
import { booksOut, extrasOf, projectParts, projectTotal, sumTotal, totalLacks, volumesOut } from '../src/project/total.js';
import type { Live } from '../src/plan/snapshots.js';
import { ZERO_SKILLS } from '../src/ui/wizard-steps.js';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { pricedOf } from '../src/plan/snapshots.js';

(globalThis as { document: unknown }).document = doc;

const NOW = 1_000;
const FUTURE = new Date(NOW + 600_000).toISOString();
const step = (price: bigint, qty: bigint) => ({ price, qty });
const depth = (ask: ReturnType<typeof step>[], bid: ReturnType<typeof step>[]) => ({ ladder: ask, buyLadder: bid, fetchedAt: new Date(NOW).toISOString(), expiresAt: FUTURE, pages: 1 });
const cell = (typeId: number, ask: ReturnType<typeof step>[], bid: ReturnType<typeof step>[]): PriceCell => ({ typeId, state: 'depth', pending: false, depth: depth(ask, bid) }) as PriceCell;
const home = (typeId: number, ask: ReturnType<typeof step>[]): MarketCell => ({ typeId, pending: false, depth: depth(ask, []) }) as MarketCell;
const FROM = { side: true, home: false, haul: false };
const basis = (side: 'sell' | 'buy', extra: Record<string, unknown> = {}) => ({ v: 2, side, hub: 'jita', from: FROM, ...extra });
const HOME = { v: 1, kind: 'station', stationId: 60008494, systemId: 30002187, regionId: 10000043, name: 'Amarr VIII' };
const HAUL = { rateH: 100, feeE4: 100, maxM3E4: 3_500_000_000, minRewardH: 1 };

const F = 46166, F2 = 46167, F3 = 46168, ITEM = 34;
// F: bid 1 and asks 46,000; F2: a bid and no asks; F3: bid 1, asks 100.
const cells = [cell(F, [step(46_000n, 5n)], [step(1n, 5n)]), cell(F2, [], [step(1n, 5n)]), cell(F3, [step(100n, 5n)], [step(1n, 5n)]), cell(ITEM, [step(1_000n, 500n)], [step(900n, 500n)])];
const liveOf = (over: Partial<Live> = {}): Live => ({ now: NOW, skills: ZERO_SKILLS, prices: cells, ...over });
const list = [{ typeId: F, name: 'A Formula' }, { typeId: F2, name: 'B Formula' }, { typeId: F3, name: 'C Formula' }];
const cellOf = (t: number) => cells.find((c) => c.typeId === t);
const price = (b: unknown, over: Partial<Live> = {}) => priceFormulas(list, cellOf, liveOf({ priceBasis: b, ...over }));

test('at buy a formula costs the ask, never the bid; no ask means no price and it is left out of the total', () => {
  const buy = price(basis('buy')), sell = price(basis('sell'));
  assert.deepEqual(buy.lines.map((l) => [l.typeId, l.cost, l.why]), [[F, 46_000n, null], [F2, null, 'no_sell_orders'], [F3, 100n, null]]);
  assert.equal(buy.total, 46_100n);
  assert.deepEqual(buy.lines, sell.lines, 'sell and buy charge the same');
  assert.equal(price(undefined).total, 46_100n, 'no basis is hub sell: unchanged');
  assert.equal(price({ v: 1, side: 'buy', hub: 'jita' }).total, 46_100n, 'the stored v1 buy reads the same');
  assert.equal(price({ v: 1, side: 'buy', hub: 'amarr' }).atSell, true);
  assert.equal((formulaStored({ v: 1, side: 'buy', hub: 'amarr' }) as { hub: string }).hub, 'amarr', 'the hub of the basis stays');
});

test('at buy a formula is priced with Home in front, at sell: Home cheaper than the hub sell but dearer than the bid costs the Home price', () => {
  const b = basis('buy', { home: HOME, from: { ...FROM, home: false } });
  const homeMap = new Map([[F, home(F, [step(30_000n, 5n)])]]);
  assert.equal(price(b, { home: homeMap }).lines[0]!.cost, 30_000n);
  assert.equal(price(basis('sell', { home: HOME }), { home: homeMap }).lines[0]!.cost, 30_000n, 'as at sell');
});

test('at buy with hauling the haul is on the sell price', () => {
  const b = basis('buy', { haul: HAUL });
  const s = basis('sell', { haul: HAUL });
  const volumes = new Map([[F, 100_000n]]);
  const hub = (basisV: unknown) => price(basisV, { volumes: volumes as never }).lines[0]!.cost!;
  assert.ok(hub(s) > 46_000n, 'landed above the ask');
  assert.equal(hub(b), hub(s));
});

test('a normal item at buy still costs the bid; formulas of the same plan are charged at sell', () => {
  assert.equal(String(pricedOf(cellOf(ITEM)!, liveOf({ priceBasis: basis('buy') })).price!.unit), '900', 'an item at buy: the bid');
  assert.equal(String(pricedOf(cellOf(ITEM)!, liveOf({ priceBasis: basis('sell') })).price!.unit), '1000');
  const b = basisOf({ priceBasis: basis('buy') });
  assert.equal(formulaBasis(b).side, 'sell');
  assert.equal(formulaBasis(basisOf({ priceBasis: basis('sell') })).side, 'sell');
  assert.equal(formulaBasis(basisOf({ priceBasis: { v: 1, side: 'market', hub: 'jita', market: HOME } })).side, 'market', 'market is not touched');
  const stored = basis('buy');
  assert.equal(formulaStored(basis('sell')) !== undefined, true);
  assert.deepEqual(formulaStored(stored), { ...stored, side: 'sell' });
  assert.equal(stored.side, 'buy', 'the stored value is not changed');
});

// The same plan, at sell and at buy.
const node = (key: string, over: Record<string, unknown> = {}) => ({ key, typeId: 16671, kind: 'reaction', activity: 11, demand: 100, stock: 0, runs: 1, blueprint: { typeId: F, source: 'default' }, ...over });
const answer = (): unknown => ({ nodes: [node('a:11'), node('b:11', { blueprint: { typeId: F2, source: 'default' } }), node('c:11', { blueprint: { typeId: F3, source: 'default' } })], jobs: [], buyList: [{ typeId: ITEM, quantity: 10, cost: 9_000 }], totals: { incomplete: false, cost: { total: 500 } } });
const toBuy = [{ typeId: F, nodes: ['a:11'] }, { typeId: F2, nodes: ['b:11'] }, { typeId: F3, nodes: ['c:11'] }];

test('the project total charges the same for its formulas at sell and at buy; totalLacks agrees', () => {
  const at = (side: 'sell' | 'buy') => { const input = { priceBasis: basis(side) }; return { parts: projectParts(answer(), liveOf(), input, toBuy)!, total: projectTotal(answer(), liveOf(), input, toBuy), lacks: totalLacks(answer(), liveOf(), input, toBuy) }; };
  const sell = at('sell'), buy = at('buy');
  assert.equal(sell.parts.formulas!.total, 46_100n);
  assert.equal(buy.parts.formulas!.total, 46_100n, 'before: 2 ISK (the bids), now the asks');
  assert.equal(buy.total, 500n + 46_100n);
  assert.equal(buy.total, sell.total);
  assert.deepEqual(buy.lacks, sell.lacks);
  assert.deepEqual(buy.lacks, { formulas: 1 }, 'the formula with no ask is named, not priced at its bid');
  assert.equal(sumTotal(500n, buy.parts), 46_600n);
  assert.equal(extrasOf([node('a:11')], [], liveOf(), { priceBasis: basis('buy') }, toBuy).formulas!.atSell, true);
});

test('the estimate mark waits for the volume of a formula at the quantity it needs at sell, not at the bid', () => {
  const none = new Set<number>();
  const h = (side: 'sell' | 'buy', homeAsk: bigint) => ({ priceBasis: basis(side, { home: HOME, haul: HAUL }), homeMap: new Map([[F, home(F, [step(homeAsk, 5n)])]]) });
  // Home sells F below the hub ask (30,000 < 46,000) and above the bid (1): at sell Home fills it, so no volume is waited for.
  for (const side of ['sell', 'buy'] as const) {
    const x = h(side, 30_000n);
    const live = liveOf({ priceBasis: x.priceBasis, home: x.homeMap, volumeNone: none });
    assert.deepEqual([...volumesOut([{ typeId: F }], live, { priceBasis: x.priceBasis })], [], `${side}: Home fills the one formula`);
    const y = h(side, 60_000n);
    assert.deepEqual([...volumesOut([{ typeId: F }], liveOf({ priceBasis: y.priceBasis, home: y.homeMap, volumeNone: none }), { priceBasis: y.priceBasis })], [F], `${side}: the hub fills it, its volume is waited for`);
  }
  const x = h('buy', 60_000n);
  const live = liveOf({ priceBasis: x.priceBasis, home: x.homeMap, volumeNone: none });
  assert.deepEqual([...volumesOut([{ typeId: ITEM, quantity: 1 }], live, { priceBasis: x.priceBasis })], [ITEM], 'an item line is judged at the project basis (the bid: Home 60,000 is not below it)');
  assert.deepEqual([...booksOut([{ typeId: F }], liveOf({ priceBasis: x.priceBasis, home: x.homeMap, volumeNone: none }), { priceBasis: x.priceBasis })].includes(F), true);
});

test('the drawer says the sell price at buy, and only then', () => {
  const t = (e: unknown): string => { const f = (n: El): string => [n.text, ...n.kids.map(f)].join(' '); return f(e as El).replace(/\s+/g, ' '); };
  assert.match(t(formulasLine(price(basis('buy')))), /3 to buy, about .* ISK at sell orders \(1 formula not priced, left out\), counted in You pay\./);
  assert.doesNotMatch(t(formulasLine(price(basis('sell')))), /at sell orders/);
});

test('the basis text says Jita sell for the formulas at buy, beside the items with no buy orders, and judges them by the ask', async () => {
  const { pricedAt } = await import('../src/ui/wizard-plan.js');
  const { basisText } = await import('../src/ui/basis-text.js');
  const NOBID = 36;
  const all = [...cells, cell(NOBID, [step(500n, 100n)], [])];
  const made = (side: 'sell' | 'buy', formulas: boolean, buyLines: { typeId: number; quantity: number }[]) => {
    const input = { priceBasis: basis(side) };
    const live = liveOf({ prices: all, priceBasis: input.priceBasis });
    const pin = { lv: { feesRead: true, typeIds: all.map((c) => c.typeId) }, live, refused: false, volumeVer: 0, homeVer: 0, epoch: 0, homeSeen: new Map() };
    const f = formulas ? priceFormulas(list, (t) => all.find((c) => c.typeId === t), live) : undefined;
    return pricedAt({ buyLines, buy: buyLines, home: null, haul: null, ...(f === undefined ? {} : { formulas: f }) } as never, input, pin as never);
  };
  assert.equal(basisText(made('buy', true, [{ typeId: ITEM, quantity: 10 }]), 'Jita', 'buy'), 'Jita buy (Jita sell for 2 formulas)', 'the unpriced formula is not counted');
  assert.equal(basisText(made('buy', true, [{ typeId: ITEM, quantity: 10 }, { typeId: NOBID, quantity: 3 }]), 'Jita', 'buy'), 'Jita buy (Jita sell for 1 item with no buy orders and 2 formulas)');
  assert.equal(basisText(made('buy', false, [{ typeId: ITEM, quantity: 10 }]), 'Jita', 'buy'), 'Jita buy', 'no formula: unchanged');
  assert.equal(basisText(made('sell', true, [{ typeId: ITEM, quantity: 10 }]), 'Jita', 'sell'), 'Jita sell', 'sell: unchanged');
});
