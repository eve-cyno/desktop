import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, createSession, unitsOf } from '../src/ledger.js';
import type { Basis, Prices } from '../src/prices.js';
import { summarize } from '../src/summary.js';
import { crit, residue, y } from './fixtures.js';

const ICE = 16264; // Blue Ice, 1000 m3 per unit
const VELD = 1230; // Veldspar, 0.1 m3 per unit

function fakePrices(avg: Record<number, number>): Prices {
  return {
    async ensure() {}, async refresh() {},
    price(id: number, basis: Basis) { return basis === 'average' ? { isk: avg[id] ?? null, fallback: false } : { isk: null, fallback: false }; },
    status() { return 'ok' as const; },
    jitaPending() { return false; },
    label(b: Basis) { return { text: `label ${b}`, stale: false }; },
  } as unknown as Prices;
}
function fakeJita(jita: Record<number, number>): Prices {
  return {
    async ensure() {}, async refresh() {},
    price(id: number, basis: Basis) { return basis === 'average' ? { isk: 5, fallback: false } : { isk: jita[id] ?? null, fallback: false }; },
    status() { return 'ok' as const; },
    jitaPending() { return false; },
    label(b: Basis) { return { text: `label ${b}`, stale: false }; },
  } as unknown as Prices;
}
const noNames = () => null;

test('residue goes to the ore of the latest yield of the same key', () => {
  const s = createSession();
  applyEvent(s, y('a', 10, 'Blue Ice', 1));
  applyEvent(s, residue('a', 10, 1)); // the fixture: "You mined 1 units of Blue Ice", then "Additional 1 units ... as residue"
  applyEvent(s, y('a', 20, 'Veldspar', 60));
  applyEvent(s, residue('a', 21, 4));
  applyEvent(s, y('b', 22, 'Scordite', 5));
  applyEvent(s, residue('b', 23, 2));
  const a = s.characters.get('a')!;
  assert.deepEqual([...a.residueByOre], [['Blue Ice', 1], ['Veldspar', 4]]);
  assert.equal(a.residueUnattributed, 0);
  assert.equal(a.residueUnits, 5);
  assert.deepEqual([...s.characters.get('b')!.residueByOre], [['Scordite', 2]]);
  assert.equal(unitsOf(a), 61);
});

test('a crit line is a MiningYield too: residue after it goes to its ore', () => {
  const s = createSession();
  applyEvent(s, y('a', 1, 'Veldspar'));
  applyEvent(s, crit('a', 2, 'Scordite', 10));
  applyEvent(s, residue('a', 3, 3));
  assert.deepEqual([...s.characters.get('a')!.residueByOre], [['Scordite', 3]]);
});

test('residue with no yield yet is unattributed; it still counts in residueUnits', () => {
  const s = createSession();
  applyEvent(s, residue('a', 5, 7));
  const c = s.characters.get('a')!;
  assert.equal(c.residueUnattributed, 7);
  assert.equal(c.residueByOre.size, 0);
  assert.equal(c.residueUnits, 7);
  applyEvent(s, y('a', 6, 'Veldspar'));
  applyEvent(s, residue('a', 7, 2));
  assert.equal(c.residueUnattributed, 7);
  assert.equal(c.residueUnits, 9);
});

test('replay with a clock step back: residue follows the latest applied yield, an earlier one does not move it', () => {
  const s = createSession();
  applyEvent(s, y('a', 100, 'Veldspar'));
  applyEvent(s, y('a', 50, 'Blue Ice', 1)); // clock step back, applied later
  applyEvent(s, residue('a', 50, 1));
  const c = s.characters.get('a')!;
  assert.deepEqual([...c.residueByOre], [['Blue Ice', 1]]);
  // a step back with no prior yield of the key: unattributed
  const s2 = createSession();
  applyEvent(s2, residue('a', 40, 3));
  applyEvent(s2, y('a', 30, 'Veldspar'));
  assert.equal(s2.characters.get('a')!.residueUnattributed, 3);
});

test('summary: residue units, m3, isk, share per character and totals; never added to units or ISK', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Blue Ice', 3));
  applyEvent(s, residue('a', 0, 1));
  applyEvent(s, y('b', 0, 'Veldspar', 90));
  applyEvent(s, residue('b', 0, 10));
  const vm = summarize(s, fakePrices({ [ICE]: 100, [VELD]: 2 }), 'average', 100_000, noNames);
  const a = vm.chars.find((c) => c.key === 'a')!;
  assert.equal(a.residueUnits, 1);
  assert.equal(a.residueM3, 1000);
  assert.equal(a.residueIsk, 100);
  assert.equal(a.residueShare, 0.25); // 1 / (3 + 1)
  assert.equal(a.residuePartialM3, false);
  assert.equal(a.residuePartialIsk, false);
  assert.equal(a.units, 3);
  assert.equal(a.isk, 300);
  const b = vm.chars.find((c) => c.key === 'b')!;
  assert.ok(Math.abs(b.residueM3 - 1) < 1e-9);
  assert.equal(b.residueIsk, 20);
  assert.equal(b.residueShare, 0.1);
  assert.equal(vm.totals.residueUnits, 11);
  assert.ok(Math.abs(vm.totals.residueM3 - 1001) < 1e-9);
  assert.equal(vm.totals.residueIsk, 120);
  assert.equal(vm.totals.residueShare, 11 / 104);
  assert.equal(vm.totals.units, 93);
  assert.equal(vm.totals.isk, 480);
});

test('summary: unpriced ore gives no ISK, unattributed units give partial and no m3/ISK; no residue gives share 0', () => {
  const s = createSession();
  applyEvent(s, residue('a', 0, 5));
  applyEvent(s, y('a', 1, 'Veldspar', 10));
  applyEvent(s, residue('a', 1, 2));
  const vm = summarize(s, fakePrices({}), 'average', 100_000, noNames);
  const a = vm.chars[0]!;
  assert.equal(a.residueUnits, 7);
  assert.equal(a.residueIsk, null);
  assert.ok(Math.abs(a.residueM3 - 0.2) < 1e-9);
  assert.equal(a.residuePartialM3, true);
  assert.equal(a.residuePartialIsk, false); // no ISK at all: a plain dash, not a lower bound
  assert.equal(a.residueShare, 7 / 17);
  const t = createSession();
  applyEvent(t, y('a', 0));
  const v2 = summarize(t, fakePrices({ [VELD]: 1 }), 'average', 100_000, noNames);
  assert.equal(v2.totals.residueShare, 0);
  assert.equal(v2.chars[0]!.residuePartialM3, false);
});

test('summary: an unpriced attributed ore alone gives no ISK and no partial flag; mixed with a priced ore it is a lower bound', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 10));
  applyEvent(s, residue('a', 0, 2));
  const none = summarize(s, fakePrices({}), 'average', 100_000, noNames);
  assert.equal(none.chars[0]!.residueIsk, null);
  assert.equal(none.chars[0]!.residuePartialIsk, false);
  assert.equal(none.chars[0]!.residuePartialM3, false);
  applyEvent(s, y('a', 1, 'Scordite', 10));
  applyEvent(s, residue('a', 1, 3));
  const mixed = summarize(s, fakePrices({ [VELD]: 2 }), 'average', 100_000, noNames);
  assert.equal(mixed.chars[0]!.residueIsk, 4);
  assert.equal(mixed.chars[0]!.residuePartialIsk, true);
  assert.equal(mixed.totals.residuePartialIsk, true);
});

test('summary: an unknown ore name has no volume: m3 partial, no ISK', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Not An Ore', 10));
  applyEvent(s, residue('a', 0, 4));
  const vm = summarize(s, fakePrices({ [VELD]: 2 }), 'average', 100_000, noNames);
  const c = vm.chars[0]!;
  assert.equal(c.residueUnits, 4);
  assert.equal(c.residueM3, 0);
  assert.equal(c.residueIsk, null);
  assert.equal(c.residuePartialM3, true);
  assert.equal(c.residuePartialIsk, false);
});

test('summary: residue uses the same basis and price as the ore rows (Jita)', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 10));
  applyEvent(s, residue('a', 0, 10));
  const p = fakeJita({ [VELD]: 3 });
  const vm = summarize(s, p, 'jita', 100_000, noNames);
  assert.equal(vm.chars[0]!.ores[0]!.price, 3);
  assert.equal(vm.chars[0]!.residueIsk, 30);
  assert.equal(vm.totals.residueIsk, 30);
  const avg = summarize(s, p, 'average', 100_000, noNames);
  assert.equal(avg.chars[0]!.residueIsk, 50);
});
