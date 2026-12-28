// Stockpile counts. Pure rules: root sets, need, state, the Also count choices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FITTED_FLAG, needOf, rootSet, stockRow, countedHave, type PlaceWorld, type StockpileDef } from '../src/logic/stockpile.js';

const def = (over: Partial<StockpileDef> = {}): StockpileDef => ({
  id: 1, name: 'Ratting kit', multiplier: 1, nearPct: 80, places: [], countJobs: false, countSell: false, countBuy: false, ...over,
});

test('stockRow: the board 5.1 rows', () => {
  assert.deepEqual(stockRow(5000, 4000, def(), 0), { typeId: 0, target: 5000, need: 5000, have: 4000, missing: 1000, state: 'near' });
  assert.deepEqual(stockRow(50, 25, def(), 0), { typeId: 0, target: 50, need: 50, have: 25, missing: 25, state: 'below' });
  assert.deepEqual(stockRow(1000, 1200, def(), 0), { typeId: 0, target: 1000, need: 1000, have: 1200, missing: 0, state: 'at' });
});

test('stockRow: near and below edges, target 0 is at', () => {
  assert.equal(stockRow(200, 160, def(), 0).state, 'near'); // exactly 80 %
  assert.equal(stockRow(200, 159, def(), 0).state, 'below');
  assert.equal(stockRow(200, 200, def(), 0).state, 'at');
  assert.equal(stockRow(0, 0, def(), 0).state, 'at');
  assert.equal(stockRow(0, 0, def(), 0).missing, 0);
  assert.equal(stockRow(10, 5, def({ nearPct: 100 }), 0).state, 'below');
  assert.equal(stockRow(10, 9, def({ nearPct: 50 }), 0).state, 'near');
});

test('needOf: multiplier 1.5 on target 3 gives 5; stockRow uses it', () => {
  assert.equal(needOf(3, 1.5), 5);
  assert.equal(needOf(4, 1), 4);
  const r = stockRow(3, 1, def({ multiplier: 1.5 }), 0);
  assert.equal(r.need, 5);
  assert.equal(r.missing, 4);
  assert.equal(r.target, 3);
});

test('needOf: float products do not round up by one', () => {
  assert.equal(needOf(100, 1.1), 110);
  assert.equal(needOf(100, 1.15), 115);
  assert.equal(needOf(100, 0.1), 10);
  assert.equal(needOf(100, 2.5), 250);
  assert.equal(needOf(3, 0.1), 1, 'a real fraction still rounds up');
});

test('countedHave: each Also count choice adds its own quantity only', () => {
  const q = { base: 100, jobs: 10, sell: 20, buy: 40 };
  assert.equal(countedHave(def(), q), 100);
  assert.equal(countedHave(def({ countJobs: true }), q), 110);
  assert.equal(countedHave(def({ countSell: true }), q), 120);
  assert.equal(countedHave(def({ countBuy: true }), q), 140);
  assert.equal(countedHave(def({ countJobs: true, countSell: true, countBuy: true }), q), 170);
});

const world: PlaceWorld = {
  stationsBySystem: new Map([[100, [60001, 60002]], [200, [60003]]]),
  structuresBySystem: new Map([[100, [1000000000001]]]),
  systemsByRegion: new Map([[10, [100, 200]], [11, []]]),
};

test('rootSet: a place gives its id', () => {
  assert.deepEqual(rootSet([{ kind: 'place', id: 60001 }], world), [60001]);
});

test('rootSet: a system includes its stations, its structures and the system itself (items in space)', () => {
  const r = rootSet([{ kind: 'system', id: 100 }], world);
  assert.deepEqual([...(r ?? [])].sort((a, b) => a - b), [100, 60001, 60002, 1000000000001]);
});

test('rootSet: a region gives its systems\' sets; unknown ids give just the id; duplicates drop', () => {
  const r = rootSet([{ kind: 'region', id: 10 }], world);
  assert.deepEqual([...(r ?? [])].sort((a, b) => a - b), [100, 200, 60001, 60002, 60003, 1000000000001]);
  assert.deepEqual(rootSet([{ kind: 'region', id: 11 }], world), []);
  assert.deepEqual(rootSet([{ kind: 'system', id: 999 }], world), [999]);
  const both = rootSet([{ kind: 'place', id: 60001 }, { kind: 'system', id: 100 }], world) ?? [];
  assert.equal(new Set(both).size, both.length);
});

test('rootSet: an empty places list is null (every place)', () => {
  assert.equal(rootSet([], world), null);
});

test('FITTED_FLAG: matches slot flags with a number, nothing else', () => {
  for (const f of ['HiSlot0', 'MedSlot7', 'LoSlot3', 'RigSlot2', 'SubSystemSlot4']) assert.ok(FITTED_FLAG.test(f), f);
  for (const f of ['Hangar', 'Cargo', 'DroneBay', 'HiSlot', 'XHiSlot0', 'HiSlot0x', 'FighterBay', 'Unlocked']) assert.ok(!FITTED_FLAG.test(f), f);
});
