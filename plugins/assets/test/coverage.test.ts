// Coverage text and rounding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverageLine, coverageNotes, coveragePercent, type CoverageCounts } from '../src/logic/coverage.js';

const c = (items: number, priced: number, o: Partial<CoverageCounts> = {}): CoverageCounts => ({ items, priced, missing: items - priced, stale: 0, pending: 0, copies: 0, ...o });

test('U11 percent: no line for 0 items; floor to a whole number; one decimal from 99; 100 only when all are priced', () => {
  assert.equal(coveragePercent(0, 0), null);
  assert.equal(coveragePercent(3, 1), 33);        // 33.33 -> 33
  assert.equal(coveragePercent(3, 2), 66);        // 66.66 -> 66 (floor, never 67)
  assert.equal(coveragePercent(5, 0), 0);
  assert.equal(coveragePercent(100, 99), 99);     // exactly 0.99 -> 99
  assert.equal(coveragePercent(1000, 999), 99.9); // 0.999
  assert.equal(coveragePercent(10_000, 9_999), 99.9); // 0.9999 -> 99.9, never 100
  assert.equal(coveragePercent(1000, 995), 99.5); // 0.995
  assert.equal(coveragePercent(10_000, 9_899), 98); // 0.9899 < 0.99 -> floor(98.99) = 98
  assert.equal(coveragePercent(1, 1), 100);
  assert.equal(coveragePercent(2_000_000, 2_000_000), 100);
});

test('U11 line: the percent text, then without-a-price, then stale', () => {
  assert.equal(coverageLine(c(0, 0)), null);
  assert.equal(coverageLine(c(3, 1)), 'Pricing done: 33 % of items have a price · 2 without a price');
  assert.equal(coverageLine(c(100, 99)), 'Pricing done: 99 % of items have a price · 1 without a price');
  assert.equal(coverageLine(c(1000, 999)), 'Pricing done: 99.9 % of items have a price · 1 without a price');
  assert.equal(coverageLine(c(10_000, 9_999)), 'Pricing done: 99.9 % of items have a price · 1 without a price');
  assert.equal(coverageLine(c(1, 1)), 'Pricing done: 100 % of items have a price');
  // 2 000 items, 1 500 priced of which 40 stale, 500 without a price: 75 %.
  assert.equal(coverageLine(c(2000, 1500, { stale: 40 })), 'Pricing done: 75 % of items have a price · 500 without a price · 40 stale');
  // All priced, 3 stale: no "without a price" part.
  assert.equal(coverageLine(c(10, 10, { stale: 3 })), 'Pricing done: 100 % of items have a price · 3 stale');
  assert.equal(coverageLine(c(1200, 1200, { stale: 1200 })), 'Pricing done: 100 % of items have a price · 1,200 stale');
});

test('U11 pending: any pending row turns the whole line into the partial text', () => {
  assert.equal(coverageLine(c(5, 0, { missing: 0, pending: 5 })), 'Partial: prices are still loading');
  assert.equal(coverageLine(c(5, 3, { missing: 1, pending: 1 })), 'Partial: prices are still loading');
});

test('S23 notes: copies (plural, singular), contracts, partial characters, in this order', () => {
  assert.deepEqual(coverageNotes({ copies: 0, contractsOn: false, syncedCharacters: 2, totalCharacters: 2 }), []);
  assert.deepEqual(coverageNotes({ copies: 1, contractsOn: false, syncedCharacters: 2, totalCharacters: 2 }),
    ['1 blueprint copy counts as 0 ISK. Set a price to count it.']);
  assert.deepEqual(coverageNotes({ copies: 1234, contractsOn: true, syncedCharacters: 1, totalCharacters: 3 }), [
    '1,234 blueprint copies count as 0 ISK. Set a price to count them.',
    'Contracts count their items where known, otherwise their asking price. The items of a contract are unknown until they have been read, or when the game no longer lists them; an auction then counts its buyout, or its price when it has none. Only your own outstanding item exchanges and auctions count: contracts assigned to you and contracts in progress do not. Expired contracts still hold their items until you delete them in the game. Contracts issued on behalf of a corporation do not count.',
    'Partial: 1 of 3 characters are synced.',
  ]);
});

test('S23 notes: the PLEX note comes first when it applies', () => {
  assert.deepEqual(coverageNotes({ plex: true, copies: 2, contractsOn: false, syncedCharacters: 1, totalCharacters: 1 }), [
    'PLEX in the account vault is not counted: ESI does not report it.',
    '2 blueprint copies count as 0 ISK. Set a price to count them.',
  ]);
});
