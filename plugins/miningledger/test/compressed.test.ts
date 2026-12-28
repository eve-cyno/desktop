// Ore priced as its compressed form (1:1, same minerals): the choice in summary.ts, the CSV column.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, createSession, type Session } from '../src/ledger.js';
import type { Basis, Prices } from '../src/prices.js';
import { summarize, type OreRow } from '../src/summary.js';
import { REPROCESS } from '../src/reprocess.generated.js';
import { toCsv } from '../src/csv.js';
import { residue, y } from './fixtures.js';

const SHINING_LOPARITE = 46317, SHINING_LOPARITE_C = 62506, LOPARITE = 45512, LOPARITE_C = 62504;
const noNames = () => null;
type Form = OreRow & { priceForm?: 'compressed' | 'ore' | null };

/** A price book: Jita sell and average by id; on the Jita basis an id with no sell shows its average, flagged (the real book does the same). */
function book(avg: Record<number, number>, jita: Record<number, number> = {}, pending: number[] = []): Prices {
  return {
    async ensure() {}, async refresh() {},
    price(id: number, basis: Basis) {
      if (basis === 'average') return { isk: avg[id] ?? null, fallback: false };
      if (jita[id] !== undefined) return { isk: jita[id]!, fallback: false };
      return avg[id] !== undefined ? { isk: avg[id]!, fallback: true } : { isk: null, fallback: false };
    },
    status() { return 'ok' as const; },
    jitaPending(id: number) { return pending.includes(id); },
    label(b: Basis) { return { text: `label ${b}`, stale: false }; },
  } as unknown as Prices;
}
/** Every mineral of the ore at `price`. */
function minerals(typeId: number, price: number): Record<number, number> {
  return Object.fromEntries(REPROCESS[typeId]!.materials.map(([id]) => [id, price]));
}
/** Mineral value of one unit at the given per-mineral price. */
function perUnit(typeId: number, price: number): number {
  const e = REPROCESS[typeId]!;
  return e.materials.reduce((n, [, q]) => n + q * price, 0) / e.portion;
}
function mine(ore: string, units: number): Session {
  const s = createSession();
  applyEvent(s, y('a', 0, ore, units));
  return s;
}
const first = (s: Session, p: Prices, basis: Basis) => summarize(s, p, basis, 1000, noNames).totalOres[0]! as Form;

test('Jita basis: Shining Loparite is priced at its compressed sell (34,040), never the raw troll order', () => {
  const m = minerals(SHINING_LOPARITE, 100_000); // 144,000 ISK of minerals a unit: the guard limit is 288,000
  const p = book({ ...m }, { ...m, [SHINING_LOPARITE]: 33_990_000, [SHINING_LOPARITE_C]: 34_040 });
  const o = first(mine('Shining Loparite', 10), p, 'jita');
  assert.equal(o.price, 34_040);
  assert.equal(o.isk, 340_400);
  assert.equal(o.priceForm, 'compressed');
  assert.equal(o.fallback, false);
  assert.equal(o.jitaIgnored, undefined);
});

test('average basis: Loparite is priced at its compressed average (8,589.81), not the raw 7,328.75', () => {
  const p = book({ [LOPARITE]: 7328.75, [LOPARITE_C]: 8589.81 });
  const o = first(mine('Loparite', 100), p, 'average');
  assert.equal(o.price, 8589.81);
  assert.equal(o.priceForm, 'compressed');
});

test('a compressed form with no price falls back to the raw ore price; neither priced is unpriced', () => {
  const o = first(mine('Loparite', 100), book({ [LOPARITE]: 7328.75 }), 'average');
  assert.equal(o.price, 7328.75);
  assert.equal(o.priceForm, 'ore');
  const none = first(mine('Loparite', 100), book({}), 'average');
  assert.equal(none.price, null);
  assert.equal(none.priced, false);
  assert.equal(none.priceForm, null);
});

test('an ore with no compressed id is priced raw, form ore', () => {
  const o = first(mine('Pyroxeres 0-Grade', 10), book({ 95395: 7 }, {}), 'average');
  assert.equal(o.price, 7);
  assert.equal(o.priceForm, 'ore');
});

test('pending across both forms: compressed Jita still loading shows the raw average, pending; once its sell arrives it is priced as compressed, not pending', () => {
  const m = minerals(LOPARITE, 100);
  const loading = first(mine('Loparite', 10), book({ ...m, [LOPARITE]: 7000, [LOPARITE_C]: 8000 }, { ...m }, [LOPARITE_C]), 'jita');
  assert.equal(loading.fallback, true);
  assert.equal(loading.pending, true);
  const per = perUnit(LOPARITE, 100);
  const arrived = first(mine('Loparite', 10), book({ ...m, [LOPARITE]: 7000, [LOPARITE_C]: 8000 }, { ...m, [LOPARITE_C]: Math.round(per) }, [LOPARITE]), 'jita');
  assert.equal(arrived.price, Math.round(per));
  assert.equal(arrived.priceForm, 'compressed');
  assert.equal(arrived.fallback, false);
  assert.equal(arrived.pending, false);
});

test('the Jita guard ignores a compressed troll price and falls to the raw price', () => {
  const m = minerals(LOPARITE, 100);
  const per = perUnit(LOPARITE, 100);
  const troll = Math.round(per * 5), ok = Math.round(per * 1.5);
  const o = first(mine('Loparite', 10), book({ ...m, [LOPARITE]: 10, [LOPARITE_C]: 10 }, { ...m, [LOPARITE_C]: troll, [LOPARITE]: ok }), 'jita');
  assert.equal(o.price, ok);
  assert.equal(o.priceForm, 'ore');
  assert.equal(o.fallback, false);
  assert.equal(o.jitaIgnored, undefined);
  // both guarded: the averages, compressed first, flagged
  const b = first(mine('Loparite', 10), book({ ...m, [LOPARITE]: 10, [LOPARITE_C]: 11 }, { ...m, [LOPARITE_C]: troll, [LOPARITE]: troll }), 'jita');
  assert.equal(b.price, 11);
  assert.equal(b.fallback, true);
  assert.equal(b.jitaIgnored, true);
  assert.equal(b.priceForm, 'compressed');
});

test('residue and the reprocessed remainder use the same compressed price', () => {
  const m = minerals(LOPARITE, 1);
  const s = mine('Loparite', 150); // one portion of 100 reprocesses, 50 remain
  applyEvent(s, residue('a', 1, 10));
  const raw = summarize(s, book({ ...m, [LOPARITE]: 7000 }), 'average', 1000, noNames);
  const comp = summarize(s, book({ ...m, [LOPARITE]: 7000, [LOPARITE_C]: 8000 }), 'average', 1000, noNames);
  assert.equal(raw.chars[0]!.residueIsk, 10 * 7000);
  assert.equal(comp.chars[0]!.residueIsk, 10 * 8000);
  assert.equal(comp.totals.residueIsk, 10 * 8000);
  assert.equal(comp.totalOres[0]!.repro.remainderUnits, 50);
  assert.equal(comp.totalOres[0]!.repro.isk! - raw.totalOres[0]!.repro.isk!, 50 * 1000);
});

test('CSV: price_form is the last column: compressed, ore or empty on ore rows; empty on residue and rate rows', () => {
  const s = mine('Loparite', 100);
  applyEvent(s, y('a', 1, 'Veldspar', 100));
  applyEvent(s, residue('a', 2, 3));
  const toRows = (p: Prices): string[][] => toCsv(summarize(s, p, 'average', 120_000, noNames), '2026-12-19 10:00', 'average', Date.UTC(2026, 11, 18)).split('\n').filter((l) => l !== '').map((l) => l.split(','));
  const rows = toRows(book({ [LOPARITE]: 7000, [LOPARITE_C]: 8000, 1230: 10 }));
  const n = rows[0]!.length;
  assert.equal(rows[0]![n - 1], 'price_form');
  for (const r of rows) assert.equal(r.length, n, r.join(','));
  const form = (ore: string): string | undefined => rows.find((r) => r[2] === ore)![n - 1];
  assert.equal(form('Loparite'), 'compressed');
  assert.equal(form('Veldspar'), 'ore');
  assert.equal(form('(residue)'), '');
  assert.equal(form('(rate mining)'), '');
  assert.equal(form('(rate session)'), '');
  const none = toRows(book({}));
  assert.equal(none.find((r) => r[2] === 'Loparite')![n - 1], '');
});
