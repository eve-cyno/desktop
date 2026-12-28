import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, createSession, MIN_RATE_MS, type Session } from '../src/ledger.js';
import type { Basis, Prices } from '../src/prices.js';
import { summarize } from '../src/summary.js';
import { mineralValuePerUnit } from '../src/reprocess.js';
import { crit, residue, stop, y, cycles, applyAll } from './fixtures.js';

const VELD = 1230;
const SCOR = 1228;

function fakePrices(avg: Record<number, number>, jita: Record<number, number> = {}, fallbackIds: number[] = [], pending: number[] = []): Prices {
  return {
    async ensure() {}, async refresh() {},
    book() { throw new Error('unused'); },
    price(id: number, basis: Basis) {
      if (basis === 'average') return { isk: avg[id] ?? null, fallback: false };
      if (id in jita) return { isk: jita[id]!, fallback: false };
      if (fallbackIds.includes(id)) return { isk: avg[id] ?? null, fallback: true };
      return { isk: null, fallback: false };
    },
    status() { return 'ok' as const; },
    jitaPending(id: number) { return pending.includes(id); },
    label(b: Basis) { return { text: `label ${b}`, stale: false }; },
  } as unknown as Prices;
}
const noNames = () => null;

/** 'a' and 'b' mining Veldspar for 10 minutes, one yield per 20 s, from t=0. */
function twoMiners(): Session {
  const s = createSession();
  applyAll(s, cycles('a', 31, 20, [0]));
  applyAll(s, cycles('b', 31, 20, [5]));
  return s;
}
const NOW = 700_000;

test('per-character session ISK/h sums to the total session rate', () => {
  const s = twoMiners();
  const vm = summarize(s, fakePrices({ [VELD]: 10 }), 'average', NOW, noNames);
  assert.ok(vm.iskPerHourSession !== null);
  const sum = vm.chars.reduce((n, c) => n + (c.iskPerHourSession ?? 0), 0);
  assert.ok(Math.abs(sum - vm.iskPerHourSession) < 1e-6);
  assert.equal(vm.totals.units, 63 * 62);
  assert.equal(vm.totals.isk, 63 * 62 * 10);
});

test('mining rate uses the character own mining time (equal pace, fewer units, similar rate)', () => {
  const s = createSession();
  applyAll(s, cycles('a', 31, 20, [0]));
  applyAll(s, cycles('b', 6, 20, [5]));
  const vm = summarize(s, fakePrices({ [VELD]: 10 }), 'average', NOW, noNames);
  const a = vm.chars.find((c) => c.key === 'a')!;
  const b = vm.chars.find((c) => c.key === 'b')!;
  assert.ok(a.iskPerHourMining !== null && b.iskPerHourMining !== null);
  // both mine at one yield per 20 s, so equal mining rates though b has fewer units
  assert.ok(Math.abs(a.iskPerHourMining - b.iskPerHourMining) / a.iskPerHourMining < 0.35);
  assert.ok(a.units > b.units);
  assert.ok(vm.miningMs > 0);
});

test('clocks under 60 s give null rates', () => {
  const s = createSession();
  applyEvent(s, y('a', 0));
  applyEvent(s, y('a', 20));
  const vm = summarize(s, fakePrices({ [VELD]: 10 }), 'average', 30_000, noNames);
  assert.ok(vm.sessionMs < MIN_RATE_MS);
  assert.equal(vm.iskPerHourSession, null);
  assert.equal(vm.iskPerHourMining, null);
  assert.equal(vm.chars[0]!.iskPerHourSession, null);
  assert.equal(vm.chars[0]!.iskPerHourMining, null);
  assert.equal(vm.totals.isk, 126 * 10);
});

test('no prices: isk null, rates null, units and m3 intact', () => {
  const vm = summarize(twoMiners(), fakePrices({}), 'average', NOW, noNames);
  assert.equal(vm.totals.isk, null);
  assert.equal(vm.iskPerHourMining, null);
  assert.equal(vm.iskPerHourSession, null);
  assert.equal(vm.totals.units, 63 * 62);
  assert.ok(Math.abs(vm.totals.m3 - 63 * 62 * 0.1) < 1e-9);
  const o = vm.chars[0]!.ores[0]!;
  assert.equal(o.isk, null);
  assert.equal(o.priced, false);
  assert.equal(o.m3 !== null, true);
  assert.equal(vm.chars[0]!.isk, null);
  assert.equal(vm.unpricedOreTypes, 1);
});

test('partial prices: totals from the priced ore only, unknown ore counted, no NaN with zero mining time', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 100));
  applyEvent(s, y('a', 1, 'Mystery Rock', 50));
  // far later: mining time is tiny, clock is large through a late event
  const vm = summarize(s, fakePrices({ [VELD]: 10 }), 'average', 400_000, noNames);
  assert.equal(vm.totals.isk, 1000);
  assert.equal(vm.unpricedOreTypes, 1);
  assert.equal(vm.totals.units, 150);
  const mystery = vm.chars[0]!.ores.find((o) => o.ore === 'Mystery Rock')!;
  assert.deepEqual([mystery.m3, mystery.isk, mystery.priced, mystery.units], [null, null, false, 50]);
  for (const r of [vm.iskPerHourMining, vm.iskPerHourSession, vm.chars[0]!.iskPerHourMining, vm.chars[0]!.iskPerHourSession]) {
    assert.ok(r === null || Number.isFinite(r));
  }
  const empty = summarize(createSession(), fakePrices({ [VELD]: 10 }), 'average', 1000, noNames);
  assert.equal(empty.iskPerHourMining, null);
  assert.equal(empty.iskPerHourSession, null);
  assert.equal(empty.totals.isk, null);
  assert.equal(empty.startT, null);
});

test('a price of 0 counts as unpriced', () => {
  const vm = summarize(twoMiners(), fakePrices({ [VELD]: 0 }), 'average', NOW, noNames);
  assert.equal(vm.totals.isk, null);
  assert.equal(vm.unpricedOreTypes, 1);
  assert.equal(vm.chars[0]!.ores[0]!.priced, false);
});

test('the basis toggle changes ISK and keeps units', () => {
  const p = fakePrices({ [VELD]: 10 }, { [VELD]: 12 });
  const a = summarize(twoMiners(), p, 'average', NOW, noNames);
  const j = summarize(twoMiners(), p, 'jita', NOW, noNames);
  assert.equal(a.totals.units, j.totals.units);
  assert.equal(a.totals.isk, 63 * 62 * 10);
  assert.equal(j.totals.isk, 63 * 62 * 12);
  assert.equal(j.basis, 'jita');
  assert.deepEqual(j.priceLabel, { text: 'label jita', stale: false });
  assert.equal(j.priceStatus, 'ok');
});

test('fallback: rows and fallbackOres on the jita basis only', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 10));
  applyEvent(s, y('a', 1, 'Scordite', 10));
  const p = fakePrices({ [VELD]: 10, [SCOR]: 20 }, { [VELD]: 12 }, [SCOR]);
  const j = summarize(s, p, 'jita', 100_000, noNames);
  const rows = new Map(j.chars[0]!.ores.map((o) => [o.ore, o]));
  assert.equal(rows.get('Scordite')!.fallback, true);
  assert.equal(rows.get('Scordite')!.isk, 200);
  assert.equal(rows.get('Veldspar')!.fallback, false);
  assert.deepEqual(j.fallbackOres, ['Scordite']);
  const a = summarize(s, p, 'average', 100_000, noNames);
  assert.deepEqual(a.fallbackOres, []);
  assert.equal(a.chars[0]!.ores.every((o) => !o.fallback), true);
});

test('names callback null gives Client 1, Client 2 in first-yield order; a name is used when given', () => {
  const s = createSession();
  applyEvent(s, y('late', 50));
  applyEvent(s, y('early', 10));
  const vm = summarize(s, fakePrices({ [VELD]: 10 }), 'average', 100_000, noNames);
  assert.deepEqual(vm.chars.map((c) => [c.key, c.label]), [['early', 'Client 1'], ['late', 'Client 2']]);
  const named = summarize(s, fakePrices({ [VELD]: 10 }), 'average', 100_000, (k) => (k === 'late' ? 'Pilot' : null));
  assert.equal(named.chars.find((c) => c.key === 'late')!.label, 'Pilot');
});

test('share per ore sums to 1 for a row with units; residue and crit are carried', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 60));
  applyEvent(s, y('a', 1, 'Scordite', 30));
  applyEvent(s, crit('a', 2, 'Scordite', 10));
  applyEvent(s, residue('a', 3, 7));
  const vm = summarize(s, fakePrices({ [VELD]: 10, [SCOR]: 20 }), 'average', 100_000, noNames);
  const c = vm.chars[0]!;
  assert.ok(Math.abs(c.ores.reduce((n, o) => n + o.share, 0) - 1) < 1e-9);
  assert.equal(c.residueUnits, 7);
  assert.equal(vm.totals.residueUnits, 7);
  assert.equal(c.units, 100);
  const sc = c.ores.find((o) => o.ore === 'Scordite')!;
  assert.equal(sc.critHits, 1);
  assert.equal(sc.critUnits, 10);
  assert.equal(sc.units, 40);
  assert.equal(sc.price, 20);
  assert.ok(Math.abs(vm.totalOres.reduce((n, o) => n + o.share, 0) - 1) < 1e-9);
});

test('summarize is pure: same input, same output', () => {
  const s = twoMiners();
  const p = fakePrices({ [VELD]: 10 });
  assert.deepEqual(summarize(s, p, 'average', NOW, noNames), summarize(s, p, 'average', NOW, noNames));
});

// a miner who stops without a stop line (lasers off, docked, client closed) must not stay "mining". The shown state is idle once `now`
// is past the open interval's end (last group start + 1.25 x P), which is the moment the mining clock stops growing.
test('a character with no stop line shows idle once now is past the interval tail; a stop line keeps stopped', () => {
  const s = createSession();
  applyAll(s, cycles('a', 6, 20, [0])); // yields at 0..100 s, P = 20 s, tail 25 s: the interval ends at 125 s
  applyAll(s, [...cycles('b', 6, 20, [0]), stop('b', 101)]);
  const at = (nowMs: number) => summarize(s, fakePrices({ [VELD]: 10 }), 'average', nowMs, noNames);
  assert.equal(at(120_000).chars.find((c) => c.key === 'a')!.state, 'mining');
  const late = at(126_000);
  assert.equal(late.chars.find((c) => c.key === 'a')!.state, 'idle');
  assert.equal(late.chars.find((c) => c.key === 'b')!.state, 'stopped');
  assert.equal(late.chars.find((c) => c.key === 'b')!.stopReason, 'HoldFull');
  assert.equal(late.chars.some((c) => c.state === 'mining'), false);
  // the ledger itself is not touched by a read: an earlier now still shows mining
  assert.equal(at(100_000).chars.find((c) => c.key === 'a')!.state, 'mining');
});

test('a late start on a finished session: nobody is mining, whatever the replayed lines were', () => {
  const s = createSession();
  applyAll(s, cycles('a', 40, 12, [0]));
  applyAll(s, cycles('b', 40, 12, [3]));
  const vm = summarize(s, fakePrices({ [VELD]: 10 }), 'average', 5 * 3_600_000, noNames);
  assert.deepEqual(vm.chars.map((c) => c.state), ['idle', 'idle']);
  assert.equal(vm.totals.units, 80 * 63);
});

// a best-sell call that has not had its paced turn is "loading", not "unavailable".
test('pending ores are reported apart from fallback ones, on the jita basis only', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 10));
  applyEvent(s, y('a', 1, 'Scordite', 10));
  const p = fakePrices({ [VELD]: 10, [SCOR]: 20 }, {}, [VELD, SCOR], [SCOR]);
  const j = summarize(s, p, 'jita', 100_000, noNames);
  assert.deepEqual(j.fallbackOres, ['Veldspar']);
  assert.deepEqual(j.pendingOres, ['Scordite']);
  const rows = new Map(j.totalOres.map((o) => [o.ore, o]));
  assert.deepEqual([rows.get('Scordite')!.fallback, rows.get('Scordite')!.pending, rows.get('Scordite')!.isk], [true, true, 200], 'the average value is shown while pending');
  assert.deepEqual([rows.get('Veldspar')!.fallback, rows.get('Veldspar')!.pending], [true, false]);
  const a = summarize(s, p, 'average', 100_000, noNames);
  assert.deepEqual([a.fallbackOres, a.pendingOres], [[], []]);
});

// ---- reprocessed values ---------------------------------------------------------------------------------------------
const TRIT = 34;
const KERN = 20;
const MEX = 36;
const ISO = 37;

test('repro: Veldspar x1050 Trit 4, Veldspar 15: 16 000 against raw 31 500, marker on raw; remainder and minerals carried', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1050));
  const vm = summarize(s, fakePrices({ [VELD]: 30, [TRIT]: 4 }), 'average', 100_000, noNames);
  const o = vm.chars[0]!.ores[0]!;
  assert.deepEqual([o.isk, o.repro.isk, o.repro.reprocessable, o.repro.remainderUnits, o.repro.more], [31_500, 16_000, true, 50, 'raw']);
  assert.deepEqual(o.repro.minerals, [{ id: 34, name: 'Tritanium', qty: 3625 }]);
  assert.deepEqual(vm.chars[0]!.repro, { isk: 16_000, partial: false, more: 'raw' });
  assert.deepEqual(vm.totals.repro, { isk: 16_000, partial: false, more: 'raw' });
});

test('repro: Kernite x300 reprocessed beats raw, marker on repro', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Kernite', 300));
  const vm = summarize(s, fakePrices({ [KERN]: 100, [MEX]: 50, [ISO]: 100 }), 'average', 100_000, noNames);
  assert.deepEqual([vm.totals.isk, vm.totals.repro.isk, vm.totals.repro.more], [30_000, 40_750, 'repro']);
});

test('repro: equal values after rounding give no marker', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1000));
  // 3625 Trit x 4 = 14 500 = 1000 Veldspar x 14.5
  const vm = summarize(s, fakePrices({ [VELD]: 14.5, [TRIT]: 4 }), 'average', 100_000, noNames);
  assert.equal(vm.totals.repro.isk, 14_500);
  assert.equal(vm.chars[0]!.ores[0]!.repro.more, null);
  assert.equal(vm.totals.repro.more, null);
});

test('repro: a missing mineral price makes the value unknown, sums partial, no marker; unpriced minerals counted', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1000));
  applyEvent(s, y('a', 1, 'Scordite', 100));
  const vm = summarize(s, fakePrices({ [VELD]: 15, [SCOR]: 30, [TRIT]: 4 }), 'average', 100_000, noNames);
  const rows = new Map(vm.chars[0]!.ores.map((o) => [o.ore, o]));
  assert.equal(rows.get('Scordite')!.repro.isk, null);
  assert.equal(rows.get('Scordite')!.repro.more, null);
  assert.deepEqual(vm.chars[0]!.repro, { isk: 14_500, partial: true, more: null });
  assert.equal(vm.unpricedMaterials, 1);
});

test('repro: pooled totals reprocess the summed units: two characters with Veldspar 60 each', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 60));
  applyEvent(s, y('b', 1, 'Veldspar', 60));
  const vm = summarize(s, fakePrices({ [VELD]: 15, [TRIT]: 4 }), 'average', 100_000, noNames);
  for (const c of vm.chars) assert.equal(c.ores[0]!.repro.minerals.length, 0);
  // rows: 0 portions, remainder 60 at the ore price
  for (const c of vm.chars) assert.equal(c.repro.isk, 900);
  // total: 120 units = 1 portion, 362 Trit x 4 + 20 x 15
  assert.equal(vm.totalOres[0]!.repro.remainderUnits, 20);
  assert.equal(vm.totals.repro.isk, 362 * 4 + 20 * 15);
});

test('repro: gas counts raw in the reprocessed sum and shows no value', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1000));
  applyEvent(s, y('a', 1, 'Amber Cytoserocin', 10));
  const vm = summarize(s, fakePrices({ [VELD]: 30, [TRIT]: 4, 25268: 100 }), 'average', 100_000, noNames);
  const gas = vm.chars[0]!.ores.find((o) => o.ore === 'Amber Cytoserocin')!;
  assert.deepEqual([gas.repro.reprocessable, gas.repro.isk, gas.repro.more], [false, null, null]);
  assert.equal(vm.chars[0]!.repro.isk, 14_500 + 1000);
  assert.deepEqual([vm.chars[0]!.repro.partial, vm.chars[0]!.repro.more], [false, 'raw']);
});

test('repro: one Azure Ice row (no materials) counts at its raw value', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Azure Ice', 5));
  const vm = summarize(s, fakePrices({ 28627: 200 }), 'average', 100_000, noNames);
  assert.deepEqual(vm.chars[0]!.repro, { isk: 1000, partial: false, more: null });
});

test('repro: no marker while a component is pending or on the fallback (jita basis)', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1050));
  const base = (fb: number[], pend: number[]) =>
    summarize(s, fakePrices({ [VELD]: 30, [TRIT]: 4 }, { [VELD]: 30 }, fb, pend), 'jita', 100_000, noNames);
  const ok = base([], []);
  assert.equal(ok.chars[0]!.repro.isk, null); // Trit has no jita price and no fallback: unknown
  const tritJita = summarize(s, fakePrices({ [VELD]: 30, [TRIT]: 4 }, { [VELD]: 30, [TRIT]: 4 }), 'jita', 100_000, noNames);
  assert.equal(tritJita.chars[0]!.repro.more, 'raw');
  const fb = base([TRIT], []);
  assert.deepEqual([fb.chars[0]!.repro.isk, fb.chars[0]!.repro.more, fb.totals.repro.more, fb.chars[0]!.ores[0]!.repro.more], [16_000, null, null, null]);
  assert.deepEqual(fb.fallbackMaterials, ['Tritanium']);
  assert.deepEqual([fb.chars[0]!.repro.partial, fb.totals.repro.partial, fb.chars[0]!.ores[0]!.repro.pending], [false, false, false], 'a fully priced fallback value is not "at least": the note under the price line marks it');
  const pe = base([TRIT], [TRIT]);
  assert.deepEqual([pe.chars[0]!.repro.more, pe.pendingMaterials, pe.fallbackMaterials], [null, ['Tritanium'], []]);
  assert.deepEqual([pe.chars[0]!.repro.partial, pe.totals.repro.partial, pe.chars[0]!.ores[0]!.repro.pending], [true, true, true], 'a pending component makes the sums "at least"');
  // a raw-ore fallback blocks the marker too
  const rawFb = summarize(s, fakePrices({ [VELD]: 15, [TRIT]: 4 }, { [TRIT]: 4 }, [VELD]), 'jita', 100_000, noNames);
  assert.equal(rawFb.chars[0]!.repro.more, null);
});

test('repro: an unpriced ore blocks the marker (raw sum partial)', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1050));
  applyEvent(s, y('a', 1, 'Mystery Rock', 5));
  const vm = summarize(s, fakePrices({ [VELD]: 15, [TRIT]: 4 }), 'average', 100_000, noNames);
  assert.deepEqual(vm.chars[0]!.repro, { isk: 15_250, partial: true, more: null });
});

test('repro: values that read the same at the 0.01 M display precision get no marker, even when whole ISK differ', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1_000_000));
  // raw 14 500 000 ISK, reprocessed 14 500 496 ISK: both read 14.50 M
  const vm = summarize(s, fakePrices({ [VELD]: 14.5, [TRIT]: 4 }), 'average', 100_000, noNames);
  assert.equal(vm.totals.repro.isk, 14_500_496);
  assert.equal(vm.chars[0]!.ores[0]!.isk, 14_500_000);
  assert.deepEqual([vm.chars[0]!.ores[0]!.repro.more, vm.chars[0]!.repro.more, vm.totals.repro.more], [null, null, null]);
  // one display step apart: the marker returns
  const far = summarize(s, fakePrices({ [VELD]: 13.9, [TRIT]: 4 }), 'average', 100_000, noNames);
  assert.equal(far.totals.repro.more, 'repro');
});

// ---- Shining Loparite (46317): no average, minerals priced; Jita troll sell order ----------------------------------------------------------------------------
const SHINING = 46317;
const MIN = { 16633: 385.12, 16639: 415.64, 16644: 7275.42, 16652: 50711.36 };
const shiningMinerals = 435 * 385.12 + 435 * 415.64 + 217 * 7275.42 + 478 * 50711.36; // 12 portions at 90.6281056 %, floor per mineral over the stack
const shiningSession = (units: number): Session => { const s = createSession(); applyEvent(s, y('a', 0, 'Shining Loparite', units)); return s; };

test('repro: an unpriced ore keeps the value of its minerals as a lower bound when units are left over', () => {
  const vm = summarize(shiningSession(1234), fakePrices({ ...MIN }), 'average', 100_000, noNames);
  const o = vm.chars[0]!.ores[0]!;
  assert.deepEqual([o.priced, o.isk], [false, null]);
  assert.equal(o.repro.isk, shiningMinerals);
  assert.deepEqual([o.repro.lowerBound, o.repro.more, o.repro.remainderUnits], [true, null, 34]);
  assert.deepEqual([vm.chars[0]!.repro.isk, vm.chars[0]!.repro.partial, vm.totals.repro.partial, vm.totals.repro.more], [shiningMinerals, true, true, null]);
});

test('repro: an unpriced ore with no units left over is a complete value', () => {
  const vm = summarize(shiningSession(1200), fakePrices({ ...MIN }), 'average', 100_000, noNames);
  const o = vm.chars[0]!.ores[0]!;
  assert.equal(o.repro.isk, shiningMinerals);
  assert.deepEqual([o.repro.lowerBound === true, vm.chars[0]!.repro.partial, vm.totals.repro.partial], [false, false, false]);
});

test('repro: an unpriced mineral still makes the value unknown', () => {
  const { 16652: _x, ...some } = MIN; void _x;
  const vm = summarize(shiningSession(1234), fakePrices(some), 'average', 100_000, noNames);
  assert.equal(vm.chars[0]!.ores[0]!.repro.isk, null);
});

test('jita: a best sell above twice the mineral value is ignored (no average: unpriced, listed as ignored)', () => {
  const vm = summarize(shiningSession(1234), fakePrices({ ...MIN }, { ...MIN, [SHINING]: 33_990_000 }), 'jita', 100_000, noNames);
  const o = vm.totalOres[0]!;
  assert.deepEqual([o.priced, o.price, o.isk, o.fallback, o.jitaIgnored], [false, null, null, false, true]);
  assert.deepEqual([vm.ignoredJitaOres, vm.fallbackOres, vm.pendingOres, vm.unpricedOreTypes], [['Shining Loparite'], [], [], 1]);
  assert.equal(vm.totals.isk, null);
  assert.equal(o.repro.isk, shiningMinerals, 'the unguarded price must not leak into the remainder');
  assert.equal(o.repro.lowerBound, true);
  assert.equal(vm.totals.residueIsk, null);
});

test('jita: an ignored best sell falls back to the ore average when there is one', () => {
  const s = shiningSession(1234);
  applyEvent(s, residue('a', 2, 10));
  const vm = summarize(s, fakePrices({ ...MIN, [SHINING]: 20_000 }, { ...MIN, [SHINING]: 33_990_000 }), 'jita', 100_000, noNames);
  const o = vm.totalOres[0]!;
  assert.deepEqual([o.priced, o.price, o.isk, o.fallback, o.pending, o.jitaIgnored], [true, 20_000, 1234 * 20_000, true, false, true]);
  assert.deepEqual([vm.ignoredJitaOres, vm.fallbackOres], [['Shining Loparite'], []]);
  assert.equal(vm.totals.residueIsk, 10 * 20_000, 'residue and rows agree');
  assert.equal(o.repro.isk, shiningMinerals + 34 * 20_000, 'the remainder uses the same guarded price');
});

test('jita: the guard is strict: exactly twice the mineral value is kept, a hair above is ignored', () => {
  const jitaOf = (x: number): Prices => fakePrices({ ...MIN }, { ...MIN, [SHINING]: x });
  const m = mineralValuePerUnit(SHINING, jitaOf(1), 'jita')!;
  assert.ok(m > 0);
  const at = summarize(shiningSession(1234), jitaOf(2 * m), 'jita', 100_000, noNames);
  assert.deepEqual([at.totalOres[0]!.jitaIgnored === true, at.totalOres[0]!.price, at.ignoredJitaOres], [false, 2 * m, []]);
  const above = summarize(shiningSession(1234), jitaOf(2 * m * (1 + 1e-9)), 'jita', 100_000, noNames);
  assert.deepEqual([above.totalOres[0]!.jitaIgnored === true, above.ignoredJitaOres], [true, ['Shining Loparite']]);
});

test('jita: a normal ore (best sell near its mineral value) is not ignored', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Loparite', 1000));
  const vm = summarize(s, fakePrices({ ...MIN }, { ...MIN, 45512: 9000 }), 'jita', 100_000, noNames);
  const o = vm.totalOres[0]!;
  assert.deepEqual([o.price, o.fallback, o.jitaIgnored === true, vm.ignoredJitaOres], [9000, false, false, []]);
});

test('jita: the guard never touches a non-reprocessable ore or one with an unpriced mineral', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Azure Ice', 10));
  const vm = summarize(s, fakePrices({}, { 28627: 99_000_000 }), 'jita', 100_000, noNames);
  assert.equal(vm.totalOres[0]!.price, 99_000_000);
  const { 16652: _x, ...some } = { ...MIN }; void _x;
  const vm2 = summarize(shiningSession(100), fakePrices(some, { ...some, [SHINING]: 33_990_000 }), 'jita', 100_000, noNames);
  assert.equal(vm2.totalOres[0]!.price, 33_990_000);
});

test('compare: the marker follows the displayed text at both scales', async () => {
  const { compare } = await import('../src/summary.js');
  assert.equal(compare(2_231_000_000, 2_234_000_000), null); // both 2.23 B
  assert.equal(compare(2_231_000_000, 2_241_000_000), 'repro'); // 2.23 B vs 2.24 B
  assert.equal(compare(999_994_999, 999_995_000), 'repro'); // 999.99 M vs 1.00 B
  assert.equal(compare(null, 1), null);
});

// ---- "Reprocesses to" table (board 2026-12-22) ------------------------------------------------------------------------------------------------------
const PYER = 35;
const pilots = (key: string): string => ({ a: 'Pilot A', b: 'Pilot B' })[key]!;
function twoPilots(): Session {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1000));
  applyEvent(s, y('b', 1, 'Veldspar', 60));
  applyEvent(s, y('b', 2, 'Scordite', 2537));
  applyEvent(s, y('b', 3, 'Amber Cytoserocin', 10));
  return s;
}

test('products: pooled session stacks, several ores summed per mineral, part portions and gas at the ore price; the total is the Reprocessed tile', () => {
  const vm = summarize(twoPilots(), fakePrices({ [VELD]: 30, [SCOR]: 40, [TRIT]: 4, [PYER]: 10, 25268: 100 }), 'average', 100_000, pilots);
  // Tritanium: 3625 (10 portions of the pooled Veldspar) + 3398 (25 portions of Scordite); Pyerite 2492
  assert.deepEqual(vm.products.rows, [
    { id: TRIT, name: 'Tritanium', qty: 7023, price: 4, isk: 28_092 },
    { id: PYER, name: 'Pyerite', qty: 2492, price: 10, isk: 24_920 },
  ]);
  assert.deepEqual(vm.products.rest, { units: 97, isk: 60 * 30 + 37 * 40, atLeast: false });
  assert.deepEqual(vm.products.raw, { units: 10, isk: 1000, atLeast: false });
  assert.equal(vm.totals.repro.isk, 28_092 + 24_920 + 3280 + 1000);
  assert.equal(vm.totals.repro.partial, false);
});

test('products: an unpriced mineral has no price and no ISK and sorts last; the total is partial', () => {
  const vm = summarize(twoPilots(), fakePrices({ [VELD]: 30, [SCOR]: 40, [TRIT]: 4, 25268: 100 }), 'average', 100_000, pilots);
  assert.deepEqual(vm.products.rows.map((r) => [r.name, r.qty, r.price, r.isk]), [['Tritanium', 7023, 4, 28_092], ['Pyerite', 2492, null, null]]);
  assert.equal(vm.totals.repro.partial, true);
});

test('products: an unpriced ore leaves its part portions out of the ISK ("at least"), or shows none when no part is priced', () => {
  const some = summarize(twoPilots(), fakePrices({ [VELD]: 30, [TRIT]: 4, [PYER]: 10 }), 'average', 100_000, pilots);
  assert.deepEqual(some.products.rest, { units: 97, isk: 1800, atLeast: true });
  assert.deepEqual(some.products.raw, { units: 10, isk: null, atLeast: false });
  const none = summarize(twoPilots(), fakePrices({ [TRIT]: 4, [PYER]: 10 }), 'average', 100_000, pilots);
  assert.deepEqual(none.products.rest, { units: 97, isk: null, atLeast: false });
});

test('products: whole portions only leave no part-portion or raw line', () => {
  const s = createSession();
  applyEvent(s, y('a', 0, 'Veldspar', 1000));
  const vm = summarize(s, fakePrices({ [VELD]: 30, [TRIT]: 4 }), 'average', 100_000, noNames);
  assert.deepEqual([vm.products.rows.length, vm.products.rest, vm.products.raw], [1, null, null]);
});
