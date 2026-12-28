// The outbid mark of one order. Pure rules; ids are invented (characters, corporations, structures) or real NPC stations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markOrder, markOrders, centsEqual, type OrderInput, type MarkCtx } from '../src/logic/outbid.js';
import { OUTBID_TEXT } from '../src/strings.js';
import { HUB_STATION_IDS } from '../src/logic/hubtable.js';

const NPC = 60_005_000;             // an NPC station that is not a hub
const JITA = 60_003_760;
const STRUCT = 1_900_000_000_001;   // invented structure id
const T = 1_800_000_000;            // seconds
const book = (o: Partial<{ bestSell: number | null; bestBuy: number | null; asOf: number }> = {}) =>
  ({ bestSell: 100, bestBuy: 50, asOf: T, ...o });
const order = (o: Partial<OrderInput> = {}): OrderInput => ({ isBuy: false, price: 110, locationId: NPC, issuedAtMs: (T - 600) * 1000, corporation: false, ...o });
const ctx = (o: Partial<MarkCtx> = {}): MarkCtx => ({ marksOn: true, hubMarks: false, watched: new Set([NPC, STRUCT]), ...o });

test('sell: outbid when the best other sell is lower', () => {
  const r = markOrder(order(), ctx({ stationBook: book({ bestSell: 100 }) }));
  assert.equal(r.mark, 'outbid');
  assert.deepEqual(r.tip, { place: NPC, side: 'sell', bestOther: 100, yours: 110, asOf: T, source: 'station' });
});
test('sell: tied when the best other equals your price', () => assert.equal(markOrder(order({ price: 100 }), ctx({ stationBook: book() })).mark, 'tied'));
test('sell: best when the best other is higher', () => assert.equal(markOrder(order({ price: 90 }), ctx({ stationBook: book() })).mark, 'best'));
test('buy: outbid when the best other buy is higher', () => assert.equal(markOrder(order({ isBuy: true, price: 40 }), ctx({ stationBook: book() })).mark, 'outbid'));
test('buy: tied', () => assert.equal(markOrder(order({ isBuy: true, price: 50 }), ctx({ stationBook: book() })).mark, 'tied'));
test('buy: best when the best other is lower', () => assert.equal(markOrder(order({ isBuy: true, price: 60 }), ctx({ stationBook: book() })).mark, 'best'));
test('best when no competing order on that side (null best other), both sides', () => {
  assert.equal(markOrder(order(), ctx({ stationBook: book({ bestSell: null }) })).mark, 'best');
  assert.equal(markOrder(order({ isBuy: true }), ctx({ stationBook: book({ bestBuy: null }) })).mark, 'best');
});
test('cents: compared after rounding to cents', () => {
  assert.ok(centsEqual(100.004, 100));
  assert.ok(!centsEqual(100.006, 100));
  assert.equal(markOrder(order({ price: 100.001 }), ctx({ stationBook: book({ bestSell: 100.0 }) })).mark, 'tied');
  assert.equal(markOrder(order({ price: 100.02 }), ctx({ stationBook: book({ bestSell: 100.01 }) })).mark, 'outbid');
  assert.equal(markOrder(order({ price: 100.01 }), ctx({ stationBook: book({ bestSell: 100.02 }) })).mark, 'best');
});
test('newer than the book: dash', () => {
  const r = markOrder(order({ issuedAtMs: (T + 1) * 1000 }), ctx({ stationBook: book() }));
  assert.deepEqual([r.mark, r.reason, r.text], ['dash', 'newerThanBook', OUTBID_TEXT.newerThanBook]);
  assert.equal(OUTBID_TEXT.newerThanBook, 'Your order is newer than the book.');
  assert.equal(markOrder(order({ issuedAtMs: T * 1000 }), ctx({ stationBook: book() })).mark, 'outbid');
});
test('watched station without a book: pending', () => {
  const r = markOrder(order(), ctx());
  assert.equal(r.mark, 'pending');
  assert.equal(r.text, OUTBID_TEXT.pending);
  assert.equal(OUTBID_TEXT.pending, 'Not read yet: first read after the next orders sync.');
});
test('caller failure reason passes through, ahead of a held book', () => {
  const r = markOrder(order({ locationId: STRUCT }), ctx({ stationBook: book(), failure: { reason: 'noMarketAccess', text: 'No market access at this structure.' } }));
  assert.deepEqual([r.mark, r.reason, r.text], ['dash', 'noMarketAccess', 'No market access at this structure.']);
  assert.equal(markOrder(order(), ctx({ failure: { reason: 'bad_params' } })).reason, 'bad_params');
});
test('marks off: none', () => assert.equal(markOrder(order(), ctx({ marksOn: false, stationBook: book() })).mark, 'none'));
test('unwatched non-hub place: none', () => assert.equal(markOrder(order({ locationId: 61_000_000 }), ctx({ stationBook: book() })).mark, 'none'));
test('corporation rows behave like personal', () => {
  const c = ctx({ stationBook: book() });
  assert.deepEqual(markOrder(order({ corporation: true }), c), markOrder(order(), c));
});
test('hub dash without a hubName reads "the hub" in lower case', () => {
  assert.equal(markOrder(order({ locationId: JITA }), { ...hubCtx(null, NEWER_TABLE) }).text, 'No sell orders at the hub in the hub table.');
});
test('hub order with hubMarks false: none, whatever is held', () => {
  const hub = { best: 100, asOf: T };
  for (const isBuy of [false, true]) assert.equal(markOrder(order({ locationId: JITA, isBuy }), ctx({ hubRow: hub, watched: new Set([JITA]), stationBook: book() })).mark, 'none');
});
// The hub rule: a table built before the order was issued is a dash first (a station book follows the same rule); then equal and worse (or no best) are bestOrTied, better is outbid.
// A hub table is "newer" when asOf x 1000 >= issuedAtMs (the order is issued at T - 600 s); "older" is asOf below that.
const hubCtx = (best: number | null, asOf: number) => ctx({ hubMarks: true, hubRow: { best, asOf } });
const NEWER_TABLE = T, OLDER_TABLE = T - 1200;
const dashed = (r: ReturnType<typeof markOrder>) => [r.mark, r.reason, r.text];
const DASH = ['dash', 'newerThanBook', OUTBID_TEXT.newerThanBook];

test('hub sell, table not older than the order: equal and worse are bestOrTied, better is outbid', () => {
  const o = order({ locationId: JITA, price: 110 });
  assert.equal(markOrder(o, hubCtx(110, NEWER_TABLE)).mark, 'bestOrTied');
  assert.equal(markOrder(o, hubCtx(100, NEWER_TABLE)).mark, 'outbid');
  assert.deepEqual(markOrder(o, hubCtx(100, NEWER_TABLE)).tip, { place: JITA, side: 'sell', bestOther: 100, yours: 110, asOf: T, source: 'hub' });
  assert.equal(markOrder(o, hubCtx(120, NEWER_TABLE)).mark, 'bestOrTied');
  assert.equal(markOrder(o, hubCtx(110, (T - 600))).mark, 'bestOrTied', 'a table built the second the order was issued is not older');
});
test('hub sell, table older than the order: dash newerThanBook before any price comparison (equal, better, worse, null)', () => {
  // Without the dash rule the first three would be bestOrTied, outbid, bestOrTied, bestOrTied: each assertion below fails (the better one fails as `outbid`).
  const o = order({ locationId: JITA, price: 110 });
  for (const best of [110, 100, 120, null]) assert.deepEqual(dashed(markOrder(o, hubCtx(best, OLDER_TABLE))), DASH, `best ${best}`);
  assert.equal(markOrder(o, hubCtx(100, OLDER_TABLE)).tip!.source, 'hub');
});
test('hub buy, table not older than the order: equal and worse are bestOrTied, better is outbid', () => {
  const o = order({ locationId: JITA, isBuy: true, price: 50 });
  assert.equal(markOrder(o, hubCtx(50, NEWER_TABLE)).mark, 'bestOrTied');
  assert.equal(markOrder(o, hubCtx(55, NEWER_TABLE)).mark, 'outbid');
  assert.equal(markOrder(o, hubCtx(45, NEWER_TABLE)).mark, 'bestOrTied');
});
test('hub buy, table older than the order: dash newerThanBook (equal, better, worse, null)', () => {
  const o = order({ locationId: JITA, isBuy: true, price: 50 });
  for (const best of [50, 55, 45, null]) assert.deepEqual(dashed(markOrder(o, hubCtx(best, OLDER_TABLE))), DASH, `best ${best}`);
});
test('hub ids: HUB_STATION_IDS is the one list of hubtable.ts and holds the five hubs', () => {
  assert.deepEqual([...HUB_STATION_IDS].sort((a, b) => a - b), [60003760, 60004588, 60005686, 60008494, 60011866]);
});
// (dormant: the only caller keeps hubMarks false): the three dashes of a hub order, the words of the board.
test('hub order, hubMarks true, no table held: dash hubNoTable', () => {
  for (const isBuy of [false, true]) assert.deepEqual(dashed(markOrder(order({ locationId: JITA, isBuy }), ctx({ hubMarks: true, hubName: 'Jita' }))), ['dash', 'hubNoTable', 'Hub prices are not available yet.']);
});
test('hub order, hubMarks true, a table held with no row for the type: dash hubNoRow with the hub name', () => {
  const r = markOrder(order({ locationId: JITA }), ctx({ hubMarks: true, hubHeld: true, hubName: 'Jita' }));
  assert.deepEqual(dashed(r), ['dash', 'hubNoRow', 'Jita has no price for this item in the hub table.']);
  assert.equal(markOrder(order({ locationId: JITA }), ctx({ hubMarks: true, hubHeld: false, hubName: 'Jita' })).reason, 'hubNoTable');
});
test('hub order, hubMarks true, a row with no order on the side: dash hubNoSide, the side word follows the order (it used to be bestOrTied)', () => {
  const sell = markOrder(order({ locationId: JITA }), { ...hubCtx(null, NEWER_TABLE), hubName: 'Jita' });
  assert.deepEqual(dashed(sell), ['dash', 'hubNoSide', 'No sell orders at Jita in the hub table.']);
  assert.deepEqual(dashed(markOrder(order({ locationId: JITA, isBuy: true }), { ...hubCtx(null, NEWER_TABLE), hubName: 'Jita' })), ['dash', 'hubNoSide', 'No buy orders at Jita in the hub table.']);
});
test('hub order with hubMarks false: none in all three new cases (the product draws nothing)', () => {
  for (const isBuy of [false, true]) {
    const o = order({ locationId: JITA, isBuy });
    assert.equal(markOrder(o, ctx({ hubName: 'Jita' })).mark, 'none');
    assert.equal(markOrder(o, ctx({ hubHeld: true, hubName: 'Jita' })).mark, 'none');
    assert.equal(markOrder(o, ctx({ hubRow: { best: null, asOf: NEWER_TABLE }, hubHeld: true, hubName: 'Jita' })).mark, 'none');
  }
});
test('markOrders maps a batch in order', () => {
  const rs = markOrders([order(), order({ price: 90 })], () => ctx({ stationBook: book() }));
  assert.deepEqual(rs.map((r) => r.mark), ['outbid', 'best']);
});
