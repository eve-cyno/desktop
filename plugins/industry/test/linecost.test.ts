// B-PRICE: lineCost against the engine. The vectors below are the engine's own answers: `pricedCostRest` of eve-cyno-data industry/plan_cost.go
// at data d7c75a2 (engine 2.5.0), called from a throwaway Go test over the same inputs (cost in hundredths of ISK, short, units priced by the rest).
// They are pinned here, so this test needs no engine build; regenerate them from the Go function when the pin moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineCost } from '../src/prices/linecost.js';
import type { PriceEntry } from '../src/prices/entry.js';

type Ladder = NonNullable<PriceEntry['ladder']>;
const L = (...s: number[]): Ladder => {
  const out: Ladder = [];
  for (let i = 0; i < s.length; i += 3) out.push({ price: BigInt(s[i]!), qty: BigInt(s[i + 1]!), orderId: BigInt(s[i + 2]!) });
  return out;
};
const hub: PriceEntry = { unit: 120n, ladder: L(120, 1000, 1, 130, 5000, 2), source: 'depth' };
const hubTop: PriceEntry = { unit: 150n, source: 'top' };

interface Vector { name: string; entry: PriceEntry; qty: bigint; cost: bigint; short: boolean; rest: bigint }
const VECTORS: Vector[] = [
  { name: 'full ladder, unsorted, tie on price', entry: { unit: 100n, ladder: L(300, 10, 5, 100, 50, 9, 100, 20, 3), source: 'depth' }, qty: 70n, cost: 7000n, short: false, rest: 0n },
  { name: 'ladder exact', entry: { unit: 100n, ladder: L(100, 50, 9, 300, 10, 5), source: 'depth' }, qty: 60n, cost: 8000n, short: false, rest: 0n },
  { name: 'short ladder', entry: { unit: 100n, ladder: L(100, 50, 9, 300, 10, 5), source: 'depth' }, qty: 100n, cost: 20000n, short: true, rest: 0n },
  { name: 'top of book', entry: { unit: 1234n, source: 'top' }, qty: 77n, cost: 95018n, short: false, rest: 0n },
  { name: 'rest prices the shortfall', entry: { unit: 100n, ladder: L(100, 7500, 9), rest: hub, source: 'depth' }, qty: 10000n, cost: 1065000n, short: false, rest: 2500n },
  { name: 'rest unused', entry: { unit: 100n, ladder: L(100, 20000, 9), rest: hub, source: 'depth' }, qty: 10000n, cost: 1000000n, short: false, rest: 0n },
  { name: 'rest short too', entry: { unit: 100n, ladder: L(100, 9000, 9), rest: { unit: 120n, ladder: L(120, 400, 1, 125, 100, 2), source: 'depth' }, source: 'depth' }, qty: 10000n, cost: 1023000n, short: true, rest: 1000n },
  { name: 'rest without ladder', entry: { unit: 100n, ladder: L(100, 40, 9), rest: hubTop, source: 'depth' }, qty: 100n, cost: 13000n, short: false, rest: 60n },
  { name: 'one order covers the one unit', entry: { unit: 100n, ladder: L(100, 1, 9), rest: hub, source: 'depth' }, qty: 1n, cost: 100n, short: false, rest: 0n },
];

test('lineCost matches the engine', () => {
  for (const v of VECTORS) {
    const r = lineCost(v.entry, v.qty);
    assert.equal(r.cost, v.cost, v.name);
    // The warning the engine adds for the same line (priceWarns and buyCosts): top when no depth priced it, else short, else rest.
    const noDepth = v.entry.ladder === undefined || v.entry.ladder.length === 0;
    const top = noDepth || (v.rest > 0n && (v.entry.rest!.ladder === undefined || v.entry.rest!.ladder.length === 0));
    assert.equal(r.warn, top ? 'top' : v.short ? 'short' : v.rest > 0n ? 'rest' : null, `${v.name} warn`);
  }
});

test('lineCost: a cost past int64 is null, as the engine leaves the item out', () => {
  assert.equal(lineCost({ unit: 1_000_000_000_000_000n, source: 'top' }, 100_000n).cost, null);
});

test('lineCost: an entry with no ladder and no unit price is no price (the engine\'s hasPrice)', () => {
  assert.deepEqual(lineCost({ unit: 0n, source: 'top' }, 5n), { cost: null, warn: null });
  assert.deepEqual(lineCost({ unit: 0n, ladder: [], source: 'top' }, 5n), { cost: null, warn: null });
  assert.equal(lineCost({ unit: 0n, ladder: L(100, 10, 1), source: 'depth' }, 5n).cost, 500n, 'a ladder is a price whatever the unit');
});

test('lineCost: overflow in the ladder walk, in the shortfall and in the rest sum is null', () => {
  const big = 5_000_000_000_000_000_000n; // under int64 alone, over it twice
  assert.equal(lineCost({ unit: big, ladder: [{ price: big, qty: 1n, orderId: 1n }, { price: big, qty: 1n, orderId: 2n }], source: 'depth' }, 2n).cost, null, 'walk');
  assert.equal(lineCost({ unit: big, ladder: [{ price: big, qty: 1n, orderId: 1n }], source: 'depth' }, 2n).cost, null, 'shortfall');
  assert.equal(lineCost({ unit: 1n, ladder: [{ price: big, qty: 1n, orderId: 1n }], rest: { unit: big, source: 'top' }, source: 'depth' }, 2n).cost, null, 'rest sum');
  assert.equal(lineCost({ unit: big, source: 'top' }, 3n).cost, null, 'top of book');
});
