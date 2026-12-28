// Item pictures (board design/board-assets-icons-2026-12-27.html): the CSS of the board's second <style>, and the Items row against the real grid with pictures on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createGrid, DEFAULT_COLUMNS, type GridHost } from '../src/view/grid.js';
import { createIconLoader, type TypeIconCall } from '../src/view/icons.js';
import type { RowOut } from '../src/worker/protocol.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const board = loadBoard('assets-icons');

test('CSS: the .as-* rules of the board\'s second <style> are in static/style.css, in a section of their own', async () => {
  const port: any = await import(pathToFileURL(join(root, 'scripts', 'port-css.mjs')).href);
  const second = port.styles(readFileSync(join(root, 'design', 'board-assets-icons-2026-12-27.html'), 'utf8'))[1] as string;
  const rules = port.splitRules(second) as Array<{ text: string; prelude: string }>;
  const ported = rules.filter((r) => port.portable(r)), chrome = rules.filter((r) => !port.portable(r));
  assert.ok(chrome.every((r) => /^\.bd-/.test(r.prelude)), 'only board chrome stays out');
  assert.ok(ported.some((r) => r.prelude === '.as-pic'));
  const css = readFileSync(join(root, 'static', 'style.css'), 'utf8');
  const from = css.indexOf('/* board: assets-icons');
  assert.ok(from > 0);
  const rest = css.slice(from).split('\n').slice(1).join('\n').trim();
  const mine = ported.filter((r) => !css.slice(0, from).includes(r.text));
  assert.equal(rest, mine.map((r) => r.text).join('\n'));
});

test('Items: a data row of the first frame has the shape and the text of a real grid row with pictures on', async () => {
  const frame: BNode = frameByCaption(board, 'Items: normal, page 1228 wide, pictures ready, loading and none').root;
  const rowsB = findAll(frame, 'as-row').filter((r) => !(r.attrs['class'] ?? '').includes('as-head'));
  assert.ok(rowsB.length >= 8);
  const port: TypeIconCall = async () => null;
  const icons = createIconLoader(port);
  const { doc } = makeDom();
  const host: GridHost = { requestWindow() {} };
  const grid = createGrid(doc, host, { columns: [...DEFAULT_COLUMNS], icons });
  grid.vp.clientHeight = 300;
  grid.setCount(9);
  const out: RowOut = { row: 0, itemId: 1, typeId: 1, variant: 'icon', cells: ['Mammoth "Hauler 1"', '1', '', '', '', '', ''], labels: [null, null, null, null, null, null, null], titles: [null, null, null, null, null, null, null], state: 'fresh' };
  grid.setRows({ start: 0, rows: [out] });
  const real = byClass(grid.vp, 'as-row').filter((r: FakeNode) => !byClass(r, 'as-hc').length)[0]!;
  const pic = (n: FakeNode): FakeNode => byClass(n, 'as-pic')[0]!;
  assert.ok(pic(real), 'the Item cell has a slot');
  const want = findAll(rowsB[0]!, 'as-pic')[0]!;
  const sh = (b: BNode) => shapeOfBoard(b, { ids: false });
  assert.deepEqual(diffShapes(sh(want), shapeOfFake(pic(real), { ids: false })), []);
  assert.equal(textsOf(real).join('|').startsWith('Mammoth "Hauler 1"'), true);
  assert.deepEqual(textsOf(want as BNode), []); // the slot holds no text: copy and CSV read the names only
});
