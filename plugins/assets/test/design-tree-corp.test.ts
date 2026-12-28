// The frames Tree by place with the office of a corporation and Tree by owner with a corporation owner row of the corporation board
// (design/board-m3-corp-2026-11-11.html) against the tree view on the fake DOM. Same method as design-tree.test.ts: the view is fed the rows the Worker would send, rebuilt
// from the board frame itself (the name title that differs from the label is the row's `tip`, the Worker's `Office of Corp: <name>`).
// Exceptions (written, not silent): rows other than `.bd-hot` are compared without their `.as-ract` actions (the board draws them on the focused or hovered row only);
// both frames omit `aria-rowcount` and `aria-rowindex` (LOOSE: neither name nor value).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode, type Shape, type ShapeOpts } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createTree, type TreeClient, type TreePage } from '../src/view/tree.js';
import { PRICE_STATES, type TreeRowOut } from '../src/worker/protocol.js';

const board = loadBoard('m3-corp');
const LOOSE: ShapeOpts = { attrNames: /^(role|aria-(?!rowcount|rowindex).+|data-ps|data-folder)$/ };
const frameOf = (id: string): BNode => board.frames.find((f) => f.caption.startsWith(`${id} `))!.root;
const has = (n: BNode, c: string): boolean => (n.attrs.class ?? '').split(/\s+/).includes(c);
function plain(n: BNode, skip: string[] = []): string {
  if (n.tag === '#text') return n.text ?? '';
  if (skip.some((c) => has(n, c))) return '';
  return n.kids.map((k) => plain(k, skip)).join('');
}
function toRow(r: BNode, i: number, owners: boolean): TreeRowOut {
  const cell = r.kids.find((k) => k.tag !== '#text')!;
  const name = findAll(cell, 'as-tname')[0]!, meta = findAll(cell, 'as-tmeta')[0]!;
  const label = plain(name);
  const level = Number(r.attrs['aria-level']);
  const ps = findAll(meta, 'as-v')[0]?.attrs['data-ps'];
  const state = ps === undefined ? -1 : PRICE_STATES.indexOf(ps === 'est' ? 'estimated' : (ps as (typeof PRICE_STATES)[number]));
  return {
    key: owners && level === 1 ? `o:${i + 1}` : `i:${i}`, level, setSize: Number(r.attrs['aria-setsize']), posInSet: Number(r.attrs['aria-posinset']), folder: r.attrs['data-folder'] === '1',
    open: r.attrs['aria-expanded'] === 'true', label, meta: plain(meta, ['as-sr', 'as-pm']), title: '', ...(name.attrs.title !== undefined && name.attrs.title !== label ? { tip: name.attrs.title } : {}),
    ...(state >= 0 ? { ps: state } : {}),
  };
}
const gridOf = (root: BNode): BNode => findAll(root, 'as-tree')[0]!;
const rowsOf = (root: BNode): BNode[] => findAll(gridOf(root), 'as-row');
function dropRact(s: Shape): Shape { return { ...s, kids: s.kids.filter((k) => !k.cls.includes('as-ract')).map(dropRact) }; }
function mineShape(grid: FakeNode, hot: Set<number>, o: ShapeOpts): Shape {
  const s = shapeOfFake(grid, o);
  const vp = s.kids[0]!;
  return { ...s, kids: [{ ...vp, kids: vp.kids.map((k, i) => (hot.has(i) ? k : dropRact(k))) }] };
}
async function render(root: BNode, owners: boolean) {
  const { doc } = makeDom();
  const brows = rowsOf(root);
  const rows = brows.map((r, i) => toRow(r, i, owners));
  const page = async (): Promise<TreePage> => ({ start: 0, total: rows.length, rows });
  const client: TreeClient = { setMode: async () => undefined, toggle: async () => undefined, expandAll: async () => undefined, collapseAll: async () => undefined, window: page };
  const view = createTree(doc, { client, viewportRows: brows.length, mode: owners ? 'owner' : 'place', placeKind: () => undefined, attention: () => null });
  view.setCount(Number(plain(findAll(root, 'as-count')[0]!).replace(/\D/g, '').replace(/\s*items$/, '')));
  await view.load();
  await view.settled();
  const hot = new Set(brows.map((r, i) => (has(r, 'bd-hot') ? i : -1)).filter((i) => i >= 0));
  return { view, hot, brows };
}

test('M3-1: the tree by place with an office folder: shape, texts, the Office title and the Corp: prefix of the two fallbacks', async () => {
  const root = frameOf('M3-1');
  const { view, hot, brows } = await render(root, false);
  assert.deepEqual(diffShapes(shapeOfBoard(findAll(root, 'as-viewbar')[0]!), shapeOfFake(view.bar)), []);
  assert.deepEqual(diffShapes(shapeOfBoard(gridOf(root), LOOSE), mineShape(view.grid, hot, LOOSE)), []);
  const mine = byClass(view.grid, 'as-row');
  brows.forEach((b, i) => assert.deepEqual(textsOf(mine[i]!).filter((t) => t !== 'Show in list'), textsOf(b).filter((t) => t !== 'Show in list'), `row ${i + 1}`));
  const office = mine[brows.findIndex((b) => plain(b).includes('Office'))]!;
  assert.equal(byClass(office, 'as-tname')[0]!.getAttribute('title'), 'Office of Corp: Sample Holdings');
  assert.equal(view.grid.getAttribute('aria-label'), 'Items by place');
});

test('M3-2: the tree by owner: the corporation owner row after the characters, the data-from row of a corporation no longer readable', async () => {
  const root = frameOf('M3-2');
  const { view, hot, brows } = await render(root, true);
  assert.deepEqual(diffShapes(shapeOfBoard(findAll(root, 'as-viewbar')[0]!), shapeOfFake(view.bar)), []);
  assert.deepEqual(diffShapes(shapeOfBoard(gridOf(root), LOOSE), mineShape(view.grid, hot, LOOSE)), []);
  const mine = byClass(view.grid, 'as-row');
  brows.forEach((b, i) => assert.deepEqual(textsOf(mine[i]!).filter((t) => t !== 'Show in list'), textsOf(b).filter((t) => t !== 'Show in list'), `row ${i + 1}`));
  assert.equal(view.grid.getAttribute('aria-label'), 'Items by owner');
});
