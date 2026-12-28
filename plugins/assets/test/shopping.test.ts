// The shopping list (stockpiles): one `<type name><TAB><quantity>` line per missing item.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shoppingList } from '../src/logic/shopping.js';
import type { StockRow } from '../src/logic/stockpile.js';

const row = (typeId: number, target: number, have: number, state: StockRow['state']): StockRow =>
  ({ typeId, target, need: target, have, missing: Math.max(0, target - have), state });

const names = new Map<number, string>([
  [1, 'Antimatter Charge M'], [2, 'Cap Booster 400'], [3, 'Hobgoblin II'], [4, 'Vexor Navy Issue'], [5, 'Mobile Depot'],
  [6, 'Nanite Repair Paste'], [7, 'Medium Armor Repairer II'],
]);
const nameOf = (id: number): string => names.get(id) ?? `type ${id}`;

const board: StockRow[] = [
  row(1, 5000, 4000, 'near'), row(2, 200, 170, 'near'), row(3, 50, 25, 'below'), row(4, 2, 1, 'below'), row(5, 1, 0, 'below'),
  row(6, 1000, 1200, 'at'), row(7, 4, 4, 'at'),
];

test('board 5.2: 5 lines, tab-separated, no digit separators, first line Antimatter Charge M<TAB>1000', () => {
  const r = shoppingList(board, nameOf);
  assert.equal(r.lines, 5);
  assert.equal(r.text.split('\n')[0], 'Antimatter Charge M\t1000');
  assert.equal(r.text, 'Antimatter Charge M\t1000\nCap Booster 400\t30\nHobgoblin II\t25\nVexor Navy Issue\t1\nMobile Depot\t1');
  assert.ok(!r.text.endsWith('\n'));
});

test('no line for missing 0; nothing missing gives empty text and 0 lines', () => {
  const r = shoppingList(board.slice(5), nameOf);
  assert.deepEqual(r, { text: '', lines: 0 });
  assert.deepEqual(shoppingList([], nameOf), { text: '', lines: 0 });
});

test('large quantities have no digit separators', () => {
  assert.equal(shoppingList([row(1, 1234567, 0, 'below')], nameOf).text, 'Antimatter Charge M\t1234567');
});
