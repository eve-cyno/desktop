import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageText, rowCells, type RowInput } from '../src/logic/rowview.js';
import type { ParsedLine } from '../src/logic/parse.js';
import { bundled } from './bundled.js';

const u = bundled();
const G = u.byName.get('g95f-h')!;
const T0 = 1_800_000_000_000;
const line = (o: Partial<ParsedLine> = {}): ParsedLine => ({ kind: 'report', system: G, confidence: 'exact', candidates: [G], pilots: [], plus: null, ships: [], flags: [], ...o });
const row = (o: Partial<ParsedLine> = {}, r: Partial<RowInput> = {}): RowInput => ({ at: T0 - 12_000, channel: 'I. Ftn Intel', parsed: line(o), ...r });

test('age reads seconds, minutes, hours', () => {
  assert.equal(ageText(12_000), '12s'); assert.equal(ageText(59_999), '59s');
  assert.equal(ageText(60_000), '1m'); assert.equal(ageText(3_599_000), '59m');
  assert.equal(ageText(3_600_000), '1h'); assert.equal(ageText(-5), '0s');
});
test('a report counts the line, as state counts an entry', () => {
  const c = rowCells(row({ pilots: ['a'], plus: 11, ships: [{ typeId: 1, name: 'Hurricane', group: 'g', count: 3 }, { typeId: 2, name: 'Sabre', group: 'g', count: 2 }], flags: ['gate', 'link'] }), u, T0);
  assert.deepEqual(c, { kind: 'report', age: '12s', count: '+12', system: 'G95F-H', ships: '3 Hurricane, 2 Sabre', tags: ['gate'], channel: 'I. Ftn Intel', candidates: [] });
  assert.equal(rowCells(row(), u, T0).count, '+1');
});
test('a clear reads clr, a follow-up keeps its own kind', () => {
  assert.equal(rowCells(row({ kind: 'clear' }), u, T0).count, 'clr');
  assert.equal(rowCells(row({ kind: 'clear' }), u, T0).kind, 'clear');
  assert.equal(rowCells(row({ kind: 'follow-up', plus: 3 }), u, T0).kind, 'follow-up');
});
test('an uncertain line shows ?, what the names share, and every candidate', () => {
  const a = u.byName.get('b-dbyq')!, b = u.byName.get('b-dxo9')!;
  const c = rowCells(row({ system: -1, confidence: 'ambiguous', candidates: [a, b] }), u, T0);
  assert.equal(c.kind, 'ambiguous'); assert.equal(c.count, '?'); assert.equal(c.system, 'B-D');
  assert.deepEqual(c.candidates.map(x => x.index), [a, b]);
  assert.equal(rowCells(row({ system: -1, confidence: 'ambiguous', candidates: [a] }), u, T0).system, u.names[a]);
});
test('a pasted line reads pasted', () => assert.equal(rowCells(row({}, { channel: null }), u, T0).channel, 'pasted'));
