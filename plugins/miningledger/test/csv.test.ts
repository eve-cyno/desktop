import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CharRow, OreRow, ViewModel } from '../src/summary.js';
import { toCsv, csvName } from '../src/csv.js';

const HEADER = 'session_start,character,ore,units,crit_hits,crit_units,m3,price_isk,value_isk,price_basis,price_as_of,reprocessed_value_isk,reprocessed_price_basis,remainder_units,price_form';

function ore(name: string, o: Partial<OreRow> = {}): OreRow {
  return { ore: name, units: 100, m3: 10, isk: 1000, critHits: 2, critUnits: 20, share: 1, priced: true, fallback: false, pending: false, price: 10, repro: { isk: null, reprocessable: false, remainderUnits: 0, minerals: [], mixed: false, more: null }, ...o };
}
function char(label: string, ores: OreRow[], o: Partial<CharRow> = {}): CharRow {
  return { key: label, label, state: 'mining', units: 100, m3: 10, isk: 1000, iskPerHourMining: null, iskPerHourSession: null, residueUnits: 0, residueM3: 0, residueIsk: null, residueShare: 0, residuePartialM3: false, residuePartialIsk: false, repro: { isk: null, partial: false, more: null }, ores, ...o };
}
function vm(chars: CharRow[], o: Partial<ViewModel> = {}): ViewModel {
  return {
    startT: 0, chars, totalOres: [ore('Veldspar')],
    totals: { isk: 1000, units: 100, m3: 10, residueUnits: 0, residueM3: 0, residueIsk: null, residueShare: 0, residuePartialM3: false, residuePartialIsk: false, repro: { isk: null, partial: false, more: null } },
    iskPerHourMining: 12345.6, iskPerHourSession: 6000.4, miningMs: 1, sessionMs: 1, unpricedOreTypes: 0,
    basis: 'average', priceLabel: null, priceStatus: 'ok', fallbackOres: [], pendingOres: [], ignoredJitaOres: [], fallbackMaterials: [], pendingMaterials: [], unpricedMaterials: 0, products: { rows: [], rest: null, raw: null }, ...o,
  };
}
const START = '2026-10-31 12:00';
const ASOF = Date.UTC(2026, 9, 30);

test('header exact, \\n endings, single final newline', () => {
  const out = toCsv(vm([]), START, 'average', ASOF);
  assert.equal(out.split('\n')[0], HEADER);
  assert.equal(out.includes('\r\n'), false);
  assert.equal(out.endsWith('\n'), true);
  assert.equal(out.endsWith('\n\n'), false);
});

test('rows: ore, residue, total, rates', () => {
  const m = vm([char('Alice', [ore('Veldspar', { m3: 10.456, isk: 1000.6, price: 10.006 })], { residueUnits: 7, residueM3: 7000.456, residueIsk: 700.4 })], { totalOres: [ore('Veldspar')] });
  const lines = toCsv(m, START, 'average', ASOF).split('\n');
  assert.equal(lines[1], `${START},Alice,Veldspar,100,2,20,10.46,10.01,1001,average,2026-10-30,,,,`);
  assert.equal(lines[2], `${START},Alice,(residue),7,,,7000.46,,700,,,,,,`);
  assert.equal(lines[3], `${START},(total),Veldspar,100,2,20,10.00,10.00,1000,average,2026-10-30,,,,`);
  assert.equal(lines[4], `${START},(total),(rate mining),,,,,,12346,average,2026-10-30,,,,`);
  assert.equal(lines[5], `${START},(total),(rate session),,,,,,6000,average,2026-10-30,,,,`);
  assert.equal(lines[6], '');
  assert.equal(lines.length, 7);
});

test('jita basis names and a fallback row says average', () => {
  const m = vm([char('A', [ore('Veldspar'), ore('Scordite', { fallback: true })])]);
  const lines = toCsv(m, START, 'jita', null).split('\n');
  assert.ok(lines[1]!.endsWith(',jita_best_sell,,,,,'));
  assert.ok(lines[2]!.endsWith(',average,,,,,'));
});

test('unpriced ore and null rates give empty cells', () => {
  const m = vm([char('A', [ore('Mystery', { m3: null, isk: null, price: null, priced: false })])], {
    totalOres: [ore('Mystery', { m3: null, isk: null, price: null, priced: false })], iskPerHourMining: null, iskPerHourSession: null,
  });
  const lines = toCsv(m, START, 'average', ASOF).split('\n');
  assert.equal(lines[1], `${START},A,Mystery,100,2,20,,,,,,,,,`);
  assert.equal(lines[3], `${START},(total),Mystery,100,2,20,,,,,,,,,`);
  assert.equal(lines[4], `${START},(total),(rate mining),,,,,,,,,,,,`);
});

test('RFC 4180 quoting for comma, quote and newline in a label', () => {
  const lines = toCsv(vm([char('a,b', [ore('Veldspar')]), char('say "hi"', [ore('Veldspar')]), char('x\ny', [ore('Veldspar')])]), START, 'average', ASOF);
  assert.ok(lines.includes(`${START},"a,b",Veldspar`));
  assert.ok(lines.includes(`${START},"say ""hi""",Veldspar`));
  assert.ok(lines.includes(`${START},"x\ny",Veldspar`));
});

test('formula guard: leading = + - @ tab CR gets a leading apostrophe, on labels and ore names', () => {
  for (const lead of ['=', '+', '-', '@', '\t']) {
    const out = toCsv(vm([char(`${lead}cmd`, [ore(`${lead}ore`)])]), START, 'average', ASOF);
    const line = out.split('\n')[1]!;
    assert.ok(line.startsWith(`${START},'${lead}cmd,'${lead}ore,`), JSON.stringify(line));
  }
  const cr = toCsv(vm([char('\rcmd', [ore('Veldspar')])]), START, 'average', ASOF);
  assert.ok(cr.includes(`${START},"'\rcmd",Veldspar`));
  const plain = toCsv(vm([char('Alice', [ore('Veldspar')])]), START, 'average', ASOF);
  assert.ok(plain.includes(',Alice,Veldspar,'));
});

test('csvName uses the local date', () => {
  assert.equal(csvName(new Date(2026, 9, 31)), 'mining-ledger-2026-10-31.csv');
  assert.equal(csvName(new Date(2026, 0, 5, 23, 59)), 'mining-ledger-2026-01-05.csv');
});

test('16 characters x 40 ores stays under 1 MiB', () => {
  const ores = Array.from({ length: 40 }, (_, i) => ore(`Some Long Ore Name ${i}`, { units: 123456789, isk: 987654321.5 }));
  const chars = Array.from({ length: 16 }, (_, i) => char(`Character Number ${i}`, ores, { residueUnits: 5 }));
  const out = toCsv(vm(chars, { totalOres: ores }), START, 'average', ASOF);
  assert.ok(Buffer.byteLength(out) < 1024 * 1024);
  assert.equal(out.split('\n').length, 1 + 16 * 41 + 40 + 2 + 1);
});

// the date of a price row follows where the price comes from.
const FETCHED = Date.UTC(2026, 9, 31, 8, 30);

test('a jita_best_sell row carries the fetch date, an average row (also a Jita fallback) the snapshot date', () => {
  const m = vm([char('A', [ore('Veldspar'), ore('Scordite', { fallback: true })])], { totalOres: [ore('Veldspar'), ore('Scordite', { fallback: true })], fallbackOres: ['Scordite'] });
  const lines = toCsv(m, START, 'jita', ASOF, FETCHED).split('\n');
  assert.ok(lines[1]!.endsWith(',jita_best_sell,2026-10-31,,,,'), lines[1]);
  assert.ok(lines[2]!.endsWith(',average,2026-10-30,,,,'), lines[2]);
  const avg = toCsv(vm([char('A', [ore('Veldspar')])]), START, 'average', ASOF, FETCHED).split('\n');
  assert.ok(avg[1]!.endsWith(',average,2026-10-30,,,,'));
});

test('rate rows: jita without fallbacks says jita_best_sell with the fetch date; with fallbacks or pending ores they say mixed with no date; average says average', () => {
  const rates = (m: ViewModel, b: 'average' | 'jita'): string[] => toCsv(m, START, b, ASOF, FETCHED).split('\n').filter((l) => l.includes('(rate '));
  const clean = rates(vm([char('A', [ore('Veldspar')])]), 'jita');
  assert.ok(clean.every((l) => l.endsWith(',jita_best_sell,2026-10-31,,,,')), clean.join('|'));
  for (const extra of [{ fallbackOres: ['Scordite'] }, { pendingOres: ['Scordite'] }]) {
    const mixed = rates(vm([char('A', [ore('Veldspar')])], extra), 'jita');
    assert.equal(mixed.length, 2);
    assert.ok(mixed.every((l) => l.endsWith(',mixed,,,,,')), mixed.join('|'));
  }
  const avg = rates(vm([char('A', [ore('Veldspar')])], { fallbackOres: ['x'] }), 'average');
  assert.ok(avg.every((l) => l.endsWith(',average,2026-10-30,,,,')), 'the average basis is never mixed');
});

test('rate rows say mixed on the Jita basis when an ignored ore sits on its average', () => {
  const m = vm([char('A', [ore('Veldspar')])], { ignoredJitaOres: ['Veldspar'], totalOres: [ore('Veldspar', { fallback: true, jitaIgnored: true })] });
  const rates = toCsv(m, START, 'jita', ASOF, FETCHED).split('\n').filter((l) => l.includes('(rate '));
  assert.equal(rates.length, 2);
  assert.ok(rates.every((l) => l.endsWith(',mixed,,,,,')), rates.join('|'));
});

test('rate rows say partial (a lower bound, no date) while an ore type is unpriced', () => {
  const rates = toCsv(vm([char('A', [ore('Veldspar')])], { unpricedOreTypes: 1 }), START, 'average', ASOF, FETCHED).split('\n').filter((l) => l.includes('(rate '));
  assert.equal(rates.length, 2);
  assert.ok(rates.every((l) => l.endsWith(',partial,,,,,')), rates.join('|'));
});

test('residue row without a value keeps units and m3 and leaves value_isk empty', () => {
  const m = vm([char('Alice', [ore('Veldspar')], { residueUnits: 3, residueM3: 0.3, residueIsk: null })]);
  assert.equal(toCsv(m, START, 'average', ASOF).split('\n')[2], `${START},Alice,(residue),3,,,0.30,,,,,,,,`);
  assert.equal(toCsv(m, START, 'average', ASOF).split('\n')[2]!.split(',').length, HEADER.split(',').length);
});

test('reprocessed columns: value, basis and remainder on ore lines; residue and rate lines end with three empty cells', () => {
  const sc = ore('Scordite', { units: 2537, m3: 25.37, isk: 76110, price: 30, repro: { isk: 38138, reprocessable: true, remainderUnits: 37, minerals: [], mixed: false, more: 'raw' } });
  const m = vm([char('Alice', [sc], { residueUnits: 7, residueM3: 1, residueIsk: 700 })], { totalOres: [sc] });
  const lines = toCsv(m, START, 'average', ASOF).split('\n');
  assert.ok(lines[1]!.endsWith(',38138,average,37,'), lines[1]);
  assert.ok(lines[3]!.endsWith(',38138,average,37,'), lines[3]);
  assert.ok(lines[2]!.endsWith(',,,,'), lines[2]);
  assert.ok(lines[4]!.endsWith(',,,,') && lines[5]!.endsWith(',,,,'));
  for (const l of lines.slice(1, 6)) assert.equal(l.split(',').length, HEADER.split(',').length, l);
});

test('reprocessed columns: mixed basis, jita basis, unknown value keeps the remainder, not reprocessable is empty', () => {
  const rp = (o: Partial<OreRow['repro']>): OreRow['repro'] => ({ isk: 500.4, reprocessable: true, remainderUnits: 5, minerals: [], mixed: false, more: null, ...o });
  const rows = [ore('A', { repro: rp({ mixed: true }) }), ore('B', { repro: rp({}) }), ore('C', { repro: rp({ isk: null }) }), ore('D')];
  const lines = toCsv(vm([char('X', rows)]), START, 'jita', ASOF, FETCHED).split('\n');
  assert.ok(lines[1]!.endsWith(',500,mixed,5,'), lines[1]);
  assert.ok(lines[2]!.endsWith(',500,jita_best_sell,5,'), lines[2]);
  assert.ok(lines[3]!.endsWith(',,,5,'), lines[3]);
  assert.ok(lines[4]!.endsWith(',,,,'), lines[4]);
});

test('reprocessed_price_basis: average when every component is on the average (fallback), mixed only when both bases occur', () => {
  const rp = (o: Partial<OreRow['repro']>): OreRow['repro'] => ({ isk: 500.4, reprocessable: true, remainderUnits: 5, minerals: [], mixed: true, more: null, ...o });
  const rows = [ore('A', { repro: rp({ allAverage: true }) }), ore('B', { repro: rp({ allAverage: false }) }), ore('C', { repro: rp({}) })];
  const lines = toCsv(vm([char('X', rows)]), START, 'jita', ASOF, FETCHED).split('\n');
  assert.ok(lines[1]!.endsWith(',500,average,5,'), lines[1]);
  assert.ok(lines[2]!.endsWith(',500,mixed,5,'), lines[2]);
  assert.ok(lines[3]!.endsWith(',500,mixed,5,'), lines[3]);
});

test('a lower-bound reprocessed value says partial in reprocessed_price_basis', () => {
  const o = ore('Shining Loparite', { priced: false, price: null, isk: null, repro: { isk: 21_000_000, reprocessable: true, remainderUnits: 34, minerals: [], mixed: false, lowerBound: true, more: null } });
  const line = toCsv(vm([char('Alice', [o])]), START, 'average', ASOF).split('\n')[1]!;
  assert.equal(line, `${START},Alice,Shining Loparite,100,2,20,10.00,,,,,21000000,partial,34,`);
});

test('product rows follow the rate rows: quantity, price, value and the price basis; every earlier byte is unchanged', () => {
  const base = vm([char('Alice', [ore('Veldspar')])]);
  const products = {
    rows: [
      { id: 34, name: 'Tritanium', qty: 7023, price: 4, isk: 28092 },
      { id: 35, name: 'Pyerite', qty: 2492, price: 10.006, isk: 24934.95 },
      { id: 36, name: '=Unpriced', qty: 3, price: null, isk: null },
      { id: 37, name: 'Mexallon', qty: 10, price: 50, isk: 500 },
    ],
    rest: { units: 97, isk: 3280, atLeast: false }, raw: { units: 10, isk: 1000, atLeast: false },
  };
  const before = toCsv(base, START, 'jita', ASOF, FETCHED);
  const out = toCsv({ ...base, products, fallbackMaterials: ['Pyerite'], pendingMaterials: ['Mexallon'] }, START, 'jita', ASOF, FETCHED);
  assert.equal(out.startsWith(before), true);
  assert.equal(out.slice(before.length), [
    `${START},(product),Tritanium,7023,,,,4.00,28092,jita_best_sell,2026-10-31,,,,`,
    `${START},(product),Pyerite,2492,,,,10.01,24935,average,2026-10-30,,,,`,
    `${START},(product),'=Unpriced,3,,,,,,,,,,,`,
    `${START},(product),Mexallon,10,,,,50.00,500,average,2026-10-30,,,,`,
    '',
  ].join('\n'));
  for (const l of out.slice(before.length).trimEnd().split('\n')) assert.equal(l.split(',').length, HEADER.split(',').length);
});
