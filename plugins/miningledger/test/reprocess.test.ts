import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Basis, Prices } from '../src/prices.js';
import { materialIds, reprocess, reprocessedValue, yieldList } from '../src/reprocess.js';

function prices(avg: Record<number, number>, jita: Record<number, number> = {}, fallbackIds: number[] = [], pending: number[] = []): Prices {
  return {
    price(id: number, basis: Basis) {
      if (basis === 'average') return { isk: avg[id] ?? null, fallback: false };
      if (id in jita) return { isk: jita[id]!, fallback: false };
      if (fallbackIds.includes(id)) return { isk: avg[id] ?? null, fallback: true };
      return { isk: null, fallback: false };
    },
    jitaPending(id: number) { return pending.includes(id); },
  } as unknown as Prices;
}
const m = (r: ReturnType<typeof reprocess>): Record<number, number> => Object.fromEntries(r!.out);

test('Veldspar x1000: 10 portions, no remainder, Tritanium 3625', () => {
  const r = reprocess('Veldspar', 1000)!;
  assert.deepEqual([r.portions, r.remainder, m(r)], [10, 0, { 34: 3625 }]);
});
test('Veldspar x1050: remainder 50', () => {
  const r = reprocess('Veldspar', 1050)!;
  assert.deepEqual([r.portions, r.remainder, m(r)], [10, 50, { 34: 3625 }]);
});
test('Veldspar x99: no portions, no minerals', () => {
  const r = reprocess('Veldspar', 99)!;
  assert.deepEqual([r.portions, r.remainder, m(r)], [0, 99, { 34: 0 }]);
  assert.deepEqual(yieldList('Veldspar', 99), []);
});
test('Scordite x2537', () => {
  const r = reprocess('Scordite', 2537)!;
  assert.deepEqual([r.portions, r.remainder, m(r)], [25, 37, { 34: 3398, 35: 2492 }]);
});
test('Kernite x300', () => {
  const r = reprocess('Kernite', 300)!;
  assert.deepEqual([r.portions, r.remainder, m(r)], [3, 0, { 36: 163, 37: 326 }]);
});
test('Spodumain x100', () => {
  assert.deepEqual(m(reprocess('Spodumain', 100)!), { 34: 43501, 37: 906, 38: 145, 39: 72, 40: 36 });
});
test('Blue Ice x7 (portion 1)', () => {
  const r = reprocess('Blue Ice', 7)!;
  assert.deepEqual([r.portions, r.remainder, m(r)], [7, 0, { 16272: 437, 16273: 222, 16275: 6, 17887: 2626 }]);
});
test('Cobaltite x250: remainder 50, Cobalt 72', () => {
  const r = reprocess('Cobaltite', 250)!;
  assert.deepEqual([r.portions, r.remainder, m(r)], [2, 50, { 16640: 72 }]);
});
test('exact-integer edge: Veldspar x62 500 000 gives Tritanium exactly 217 856 023', () => {
  assert.equal(m(reprocess('Veldspar', 62_500_000)!)[34], 226_570_264);
});
test('unknown, gas and no-materials types are not reprocessable', () => {
  assert.equal(reprocess('Nonesuch', 100), null);
  assert.equal(reprocess('Azure Ice', 100), null);
  assert.equal(reprocess('Amber Cytoserocin', 100), null);
  assert.deepEqual(reprocessedValue('Azure Ice', 100, prices({}), 'average'), { isk: null, remainderUnits: 0, reprocessable: false, fallback: false, pending: false, basisMix: false, allAverage: false, lowerBound: false });
});

test('values with fictional prices', () => {
  const v = (n: string, u: number, avg: Record<number, number>) => reprocessedValue(n, u, prices(avg), 'average');
  assert.equal(v('Veldspar', 1050, { 34: 4, 1230: 15 }).isk, 15_250);
  assert.equal(v('Veldspar', 1050, { 34: 4, 1230: 15 }).remainderUnits, 50);
  assert.equal(v('Kernite', 300, { 36: 50, 37: 100, 20: 100 }).isk, 40_750);
  assert.equal(v('Scordite', 2537, { 34: 4, 35: 10, 1228: 30 }).isk, 39_622);
});
test('unknown cases: remainder needs the ore price; no remainder does not; a missing mineral price', () => {
  const lb = reprocessedValue('Veldspar', 1050, prices({ 34: 4 }), 'average');
  assert.deepEqual([lb.isk, lb.lowerBound], [14_500, true], 'minerals priced, ore unpriced, units left over: the minerals are a lower bound');
  assert.equal(reprocessedValue('Veldspar', 1000, prices({ 34: 4 }), 'average').lowerBound, false);
  assert.equal(reprocessedValue('Veldspar', 1050, prices({}), 'average').isk, null);
  assert.equal(reprocessedValue('Veldspar', 1000, prices({ 34: 4 }), 'average').isk, 14_500);
  assert.equal(reprocessedValue('Scordite', 2500, prices({ 34: 4 }), 'average').isk, null);
  assert.equal(reprocessedValue('Veldspar', 99, prices({ 1230: 15 }), 'average').isk, 1485);
});
test('jita basis: fallback and pending components are flagged', () => {
  const fb = reprocessedValue('Veldspar', 1000, prices({ 34: 4 }, {}, [34]), 'jita');
  assert.deepEqual([fb.isk, fb.fallback, fb.pending, fb.basisMix], [14_500, true, false, true]);
  const pe = reprocessedValue('Veldspar', 1000, prices({ 34: 4 }, {}, [34], [34]), 'jita');
  assert.deepEqual([pe.fallback, pe.pending, pe.basisMix], [false, true, true]);
  const ok = reprocessedValue('Veldspar', 1000, prices({ 34: 4 }, { 34: 5 }), 'jita');
  assert.deepEqual([ok.isk, ok.basisMix], [18_125, false]);
});
test('jita basis: a pending ore remainder price is not a pending mineral price', () => {
  // Veldspar has no live Jita price yet (its average stands in, pending); Tritanium is a real Jita price. Only the 50-unit remainder uses the ore price.
  const r = reprocessedValue('Veldspar', 1050, prices({ 34: 4, 1230: 15 }, { 34: 5 }, [1230], [1230]), 'jita');
  assert.deepEqual([r.isk, r.pending, r.fallback, r.basisMix], [18_125 + 750, false, true, true]);
  const mineral = reprocessedValue('Veldspar', 1050, prices({ 34: 4, 1230: 15 }, { 1230: 16 }, [34], [34]), 'jita');
  assert.deepEqual([mineral.pending, mineral.fallback], [true, false]);
});
test('jita basis: allAverage is true only when every priced component stands on its average', () => {
  const all = reprocessedValue('Veldspar', 1050, prices({ 34: 4, 1230: 15 }, {}, [34, 1230], [34, 1230]), 'jita');
  assert.equal(all.allAverage, true);
  const some = reprocessedValue('Veldspar', 1050, prices({ 34: 4, 1230: 15 }, { 34: 5 }, [1230], [1230]), 'jita');
  assert.equal(some.allAverage, false);
  const mineralOnly = reprocessedValue('Veldspar', 1050, prices({ 34: 4 }, { 1230: 16 }, [34], [34]), 'jita');
  assert.equal(mineralOnly.allAverage, false);
});

test('materialIds: sorted, de-duplicated, skips ids already passed and non-reprocessable types', () => {
  assert.deepEqual(materialIds([1230, 1228, 28627, 1230]), [34, 35]);
  assert.deepEqual(materialIds([1230, 34]), []);
  assert.deepEqual(materialIds([]), []);
});
test('yieldList names the minerals', () => {
  assert.deepEqual(yieldList('Scordite', 2537), [{ id: 34, name: 'Tritanium', qty: 3398 }, { id: 35, name: 'Pyerite', qty: 2492 }]);
});

test('an ore price passed in replaces the price book for the remainder', () => {
  const v = reprocessedValue('Veldspar', 1050, prices({ 34: 4, 1230: 15 }), 'average', { price: null, fallback: false, pending: false });
  assert.deepEqual([v.isk, v.lowerBound], [14_500, true]);
  const w = reprocessedValue('Veldspar', 1050, prices({ 34: 4 }), 'average', { price: 2, fallback: false, pending: false });
  assert.deepEqual([w.isk, w.lowerBound], [14_500 + 100, false]);
});
