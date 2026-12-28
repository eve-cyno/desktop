// Price book parsing and the price rules, in order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBook, refreshBook, unitPrice, type PriceEntry } from '../src/logic/prices.js';
import { T } from './fixtures/packs.js';

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const customs = new Map<string, number>();
const custom = (typeId: number, variant: 'item' | 'copy') => customs.get(`${typeId}:${variant}`);
const book = { fetchedAt: NOW - H };
type P = Parameters<typeof unitPrice>[0];
const price = (o: Partial<P>) => unitPrice({
  typeId: T.tritanium, isCopy: false, quantity: 10, custom, book, price: { average: 5, adjusted: 4 }, now: NOW, staleHours: 6, ...o,
});

test('rule 1: a custom price wins, per variant, even without a book or a market price', () => {
  customs.clear();
  customs.set(`${T.tritanium}:item`, 7);
  customs.set(`${T.drakeBpc}:copy`, 1_000_000);
  customs.set(`${T.pyerite}:item`, 0);
  const a = price({});
  assert.deepEqual([a.state, a.reason, a.unit, a.value], ['custom', null, 7, 70]);
  const noBook = price({ book: null, price: undefined });
  assert.deepEqual([noBook.state, noBook.unit], ['custom', 7]);
  const bpc = price({ typeId: T.drakeBpc, isCopy: true, quantity: 1 });
  assert.deepEqual([bpc.state, bpc.unit, bpc.value], ['custom', 1_000_000, 1_000_000]);
  const zero = price({ typeId: T.pyerite, quantity: 3 });
  assert.deepEqual([zero.state, zero.unit, zero.value], ['custom', 0, 0], 'a custom 0 ISK is a value');
  // the item variant does not price a copy, the copy variant does not price an item
  assert.equal(price({ typeId: T.tritanium, isCopy: true }).state, 'estimated');
  assert.equal(price({ typeId: T.drakeBpc, isCopy: false, price: undefined }).state, 'missing');
  customs.clear();
});

test('rule 2: a blueprint copy without a custom price is 0 ISK, estimated, reason copy, even before a book', () => {
  customs.clear();
  for (const bk of [book, null]) {
    const r = price({ isCopy: true, quantity: 4, book: bk, price: { average: 99, adjusted: 99 } });
    assert.deepEqual([r.state, r.reason, r.unit, r.value], ['estimated', 'copy', 0, 0]);
  }
});

test('rule 3: no book yet is pending with no value (NaN), never 0', () => {
  customs.clear();
  const r = price({ book: null, price: undefined });
  assert.equal(r.state, 'pending');
  assert.ok(Number.isNaN(r.unit) && Number.isNaN(r.value));
});

test('rule 4: average > 0 is fresh, or stale when the book is older than priceStaleHours', () => {
  customs.clear();
  const fresh = price({ quantity: 1000 });
  assert.deepEqual([fresh.state, fresh.reason, fresh.unit, fresh.value], ['fresh', null, 5, 5000]);
  assert.equal(price({ book: { fetchedAt: NOW - 6 * H } }).state, 'fresh', 'exactly 6 h is not older');
  const stale = price({ book: { fetchedAt: NOW - 6 * H - 1 } });
  assert.deepEqual([stale.state, stale.unit, stale.value], ['stale', 5, 50]);
  assert.equal(price({ book: { fetchedAt: NOW - 2 * H }, staleHours: 1 }).state, 'stale');
  assert.equal(price({ book: { fetchedAt: NOW - 2 * H }, staleHours: 12 }).state, 'fresh');
});

test('rule 5: average missing or 0 and adjusted > 0 is estimated, reason adjusted', () => {
  customs.clear();
  for (const average of [null, 0]) {
    const r = price({ price: { average, adjusted: 4.5 }, quantity: 2 });
    assert.deepEqual([r.state, r.reason, r.unit, r.value], ['estimated', 'adjusted', 4.5, 9]);
  }
});

test('rule 6: otherwise missing, with NaN and never 0 ISK', () => {
  customs.clear();
  for (const p of [undefined, { average: null, adjusted: null }, { average: 0, adjusted: 0 }, { average: 0, adjusted: null }]) {
    const r = price({ price: p });
    assert.equal(r.state, 'missing');
    assert.ok(Number.isNaN(r.unit) && Number.isNaN(r.value));
    assert.notEqual(r.value, 0);
  }
});

test('parseBook: a good book gives entries; missing prices are null', () => {
  const r = parseBook([{ type_id: 34, average_price: 5.5, adjusted_price: 5.1 }, { type_id: 35, adjusted_price: 2 }, { type_id: 36 }]);
  assert.deepEqual(r, { ok: true, entries: [
    { typeId: 34, average: 5.5, adjusted: 5.1 }, { typeId: 35, average: null, adjusted: 2 }, { typeId: 36, average: null, adjusted: null },
  ] });
  assert.deepEqual(parseBook([]), { ok: true, entries: [] });
});

test('parseBook is all or nothing: one malformed entry refuses the book', () => {
  const good = { type_id: 34, average_price: 5.5, adjusted_price: 5.1 };
  const bad: unknown[] = [
    null, 'x', [], {}, { type_id: 0 }, { type_id: -3 }, { type_id: 1.5 }, { type_id: '34' },
    { type_id: 34, average_price: '5' }, { type_id: 34, average_price: Number.NaN }, { type_id: 34, adjusted_price: Number.POSITIVE_INFINITY },
  ];
  for (const b of bad) assert.equal(parseBook([good, b, good]).ok, false, JSON.stringify(b));
  for (const body of [null, {}, 'book', 42, undefined]) assert.equal(parseBook(body).ok, false);
});

test('refreshBook: a malformed answer keeps the old book and reports an error code; a good one replaces it', () => {
  const old: PriceEntry[] = [{ typeId: 34, average: 5, adjusted: 4 }];
  const refused = refreshBook(old, [{ type_id: 34, average_price: 6 }, { type_id: 'bad' }]);
  assert.deepEqual(refused, { book: old, replaced: false, errorCode: 'bad_book' });
  assert.equal(refreshBook(null, 'nope').book, null);
  const ok = refreshBook(old, [{ type_id: 34, average_price: 6 }]);
  assert.deepEqual(ok, { book: [{ typeId: 34, average: 6, adjusted: null }], replaced: true, errorCode: null });
});
