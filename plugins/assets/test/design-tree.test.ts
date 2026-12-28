// S17, S18 and S19 on the fake DOM against the frames of board-tree (class sets, ids, nesting, role and aria attributes with their values, texts),
// plus the Show in list chip and the Name this place dialog. The tree is fed the rows the Worker would send, rebuilt from the board frame itself.
// Leaf rows: the board draws the value as `.as-v[data-ps]` with its `.as-pm` mark. A leaf row carries its price state (`TreeRowOut.ps`, read from the
// board's `data-ps`) and the value text in `meta`; the view draws `.as-v` and the mark from them, so the board's leaf rows are compared whole: the `.as-v` path
// (class, `data-ps`, mark) and every text.
// These tests run without `onReprocess`, so no row is selected (`aria-selected` stays "false"); the reprocess test (design-m4-reprocess.test.ts) supersedes them on `aria-selected`,
// where the focused row is the selected node.
// Exceptions (written, not silent):
//  - Row actions (`.as-ract`) are drawn by the board only on the focused or hovered row; the view builds them on every folder row (hover reveals them),
//    so rows other than `.bd-hot` are compared without them.
//  - S18, S19 and the excerpt frames omit `aria-rowcount` and `aria-rowindex`; the S17 frame has both and is compared in full (LOOSE: neither name nor value).
//  - The Name field of "Name this place" is a wrapping `label.as-field` in the new-name frame and `div.as-field > label[for]` in the error frame (a board inconsistency);
//    the dialog draws the first form until a field is in error, then the second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, shapeOfBoard, shapeOfFake, diffShapes, classSet, textsOf, type BNode, type Shape, type ShapeOpts } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createTree, type TreeClient, type TreePage } from '../src/view/tree.js';
import { openPlaceName, type SystemOption } from '../src/view/placename.js';
import { containerChip } from '../src/view/chips.js';
import { PRICE_STATES, type TreeRowOut } from '../src/worker/protocol.js';
import type { PlaceKind } from '../src/logic/places.js';

const board = loadBoard('tree');
// The attributes that count, with their values: role, aria-*, and the two data attributes the tree rows and the price marks carry.
const FULL: ShapeOpts = { attrNames: /^(role|aria-.+|data-ps|data-folder)$/ };
const LOOSE: ShapeOpts = { attrNames: /^(role|aria-(?!rowcount|rowindex).+|data-ps|data-folder)$/ };

// ---- board rows -> the rows the Worker sends -------------------------------------------------------------------------------------
const has = (n: BNode, c: string): boolean => (n.attrs.class ?? '').split(/\s+/).includes(c);
/** Text of a node, leaving out the subtrees whose class is in `skip`. */
function plain(n: BNode, skip: string[] = []): string {
  if (n.tag === '#text') return n.text ?? '';
  if (skip.some((c) => has(n, c))) return '';
  return n.kids.map((k) => plain(k, skip)).join('');
}
const PLACE_KEYS: Record<string, string> = {
  'Unknown structure · #5117': 'p:1046632155117', 'Unknown place 1031775502218': 'p:1031775502218', 'Home citadel (your name)': 'p:77',
};
function toRow(r: BNode, i: number, owners: boolean): TreeRowOut {
  const cell = r.kids.find((k) => k.tag !== '#text')!;
  const name = findAll(cell, 'as-tname')[0]!, meta = findAll(cell, 'as-tmeta')[0]!;
  const label = plain(name);
  const level = Number(r.attrs['aria-level']);
  // the name title is the full label except on a no-access row, where it is the note
  const title = [name.attrs.title !== label ? name.attrs.title : '', meta.attrs.title].filter(Boolean).join(' ');
  const key = PLACE_KEYS[label] ?? (owners && level === 1 ? `o:${i + 1}` : `i:${i}`);
  // a leaf row carries the price state of its value: the board's `data-ps` (`est` is the state `estimated`)
  const ps = findAll(meta, 'as-v')[0]?.attrs['data-ps'];
  const state = ps === undefined ? -1 : PRICE_STATES.indexOf(ps === 'est' ? 'estimated' : (ps as (typeof PRICE_STATES)[number]));
  return {
    key, level, setSize: Number(r.attrs['aria-setsize']), posInSet: Number(r.attrs['aria-posinset']), folder: r.attrs['data-folder'] === '1',
    open: r.attrs['aria-expanded'] === 'true', label, meta: plain(meta, ['as-sr', 'as-pm']), title, ...(state >= 0 ? { ps: state } : {}),
  };
}
const gridOf = (root: BNode): BNode => findAll(root, 'as-tree')[0]!;
const rowsOf = (root: BNode): BNode[] => findAll(gridOf(root), 'as-row');

function staticClient(rows: TreeRowOut[], total: number): TreeClient {
  const page = async (): Promise<TreePage> => ({ start: 0, total, rows });
  return { setMode: async () => undefined, toggle: async () => undefined, expandAll: async () => undefined, collapseAll: async () => undefined, window: page };
}

// ---- shapes -----------------------------------------------------------------------------------------------------------------------
function dropRact(s: Shape): Shape { return { ...s, kids: s.kids.filter((k) => !k.cls.includes('as-ract')).map(dropRact) }; }
/** Rows other than the hot ones lose their actions in the view's shape. */
function mineShape(grid: FakeNode, hot: Set<number>, o: ShapeOpts): Shape {
  const s = shapeOfFake(grid, o);
  const vp = s.kids[0]!;
  return { ...s, kids: [{ ...vp, kids: vp.kids.map((k, i) => (hot.has(i) ? k : dropRact(k))) }] };
}

async function render(root: BNode, o: { owners?: boolean; placeKind?: Record<number, PlaceKind>; attention?: Record<string, string>; viewportRows?: number } = {}) {
  const { doc } = makeDom();
  const brows = rowsOf(root);
  const grid = gridOf(root);
  const total = Number(grid.attrs['aria-rowcount'] ?? brows.length);
  const rows = brows.map((r, i) => toRow(r, i, o.owners === true));
  const view = createTree(doc, {
    client: staticClient(rows, total), viewportRows: o.viewportRows ?? brows.length - 12, mode: o.owners ? 'owner' : 'place',
    placeKind: (id) => o.placeKind?.[id], attention: (key) => o.attention?.[key] ?? null,
  });
  await view.load();
  await view.settled();
  const hot = new Set(brows.map((r, i) => (has(r, 'bd-hot') ? i : -1)).filter((i) => i >= 0));
  return { doc, view, hot, brows };
}
const KINDS: Record<number, PlaceKind> = { 1046632155117: 'no_access', 1031775502218: 'unknown', 77: 'named' };

// ---- S17 --------------------------------------------------------------------------------------------------------------------------
test('S17 wide frame: view bar, tree grid, 48 rows with every row attribute, texts', async () => {
  const frame = framesOf(board, 'S17')[0]!;
  const { view, hot, brows } = await render(frame.root);
  assert.equal(brows.length, 48);
  assert.deepEqual(diffShapes(shapeOfBoard(findAll(frame.root, 'as-viewbar')[0]!), shapeOfFake(view.bar)), []);
  const want = shapeOfBoard(gridOf(frame.root), FULL);
  assert.deepEqual(diffShapes(want, mineShape(view.grid, hot, FULL)), []);
  assert.equal(view.grid.getAttribute('aria-rowcount'), '1260');
  assert.equal(view.grid.getAttribute('aria-label'), 'Items by place');
  assert.deepEqual(textsOf(view.bar), textsOf(findAll(frame.root, 'as-viewbar')[0]!));
});

test('S17 texts: names and totals of the folder rows are the board texts; the Hangar tooltip sits on the totals', async () => {
  const frame = framesOf(board, 'S17')[0]!;
  const { view, brows } = await render(frame.root);
  const mine = byClass(view.grid, 'as-row');
  assert.equal(mine.length, 48);
  brows.forEach((b, i) => {
    // folder and leaf rows alike: every text of the row, the value and its mark included
    const want = textsOf(b).filter((t) => t !== 'Show in list');
    const got = textsOf(mine[i]!).filter((t) => t !== 'Show in list');
    assert.deepEqual(got, want, `row ${i + 1}`);
  });
  const leaves = brows.filter((b) => b.attrs['data-folder'] !== '1');
  assert.ok(leaves.length > 0 && leaves.every((b) => findAll(b, 'as-v').length === 1), 'the frame has leaf rows with a value');
  const hangar = mine[13]!;
  assert.equal(byClass(hangar, 'as-tmeta')[0]!.getAttribute('title'), '3 without a price');
  assert.equal(byClass(hangar, 'as-tname')[0]!.getAttribute('title'), 'Hangar', 'the full label is the name title (r3 H2)');
  const shown = byClass(hangar, 'as-ract')[0]!;
  assert.deepEqual(textsOf(shown), ['Show in list']);
  assert.equal(byClass(shown, 'as-btn')[0]!.getAttribute('aria-keyshortcuts'), 'Shift+Enter');
});

test('S17 narrow frame: same class set as the wide one', async () => {
  const frame = framesOf(board, 'S17')[2]!;
  const { view } = await render(frame.root);
  const folders = findAll(frame.root, 'as-row').filter((r) => r.attrs['data-folder'] === '1');
  assert.ok(folders.length >= 5);
  for (const r of folders) assert.deepEqual(textsOf(findAll(r, 'as-ract')[0]! as never).slice(0, 1), ['Show in list'], 'every folder row of the narrow frame carries its buttons');
  // the narrow frame draws the folder rows' buttons (always shown below 480 px); their exact set per row is covered by the S19 frames, so both sides drop them here
  const want = dropRact(shapeOfBoard(gridOf(frame.root), LOOSE));
  assert.deepEqual(diffShapes(want, mineShape(view.grid, new Set(), LOOSE)), []);
  assert.deepEqual(classSet(shapeOfFake(view.grid)).filter((c) => c !== 'as-ract' && c !== 'as-btn'), classSet(shapeOfBoard(gridOf(frame.root))).filter((c) => c !== 'as-ract' && c !== 'as-btn'));
});

test('S17 Show in list chip: the board button, its text', () => {
  const frame = framesOf(board, 'S17')[1]!;
  const { doc } = makeDom();
  const chip = containerChip(doc, 'Mammoth "Hauler 1"');
  const want = findAll(frame.root, 'as-chip')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(chip)), []);
  assert.deepEqual(textsOf(chip), textsOf(want));
});

// ---- S18 --------------------------------------------------------------------------------------------------------------------------
test('S18 owner frame: Owner selected, owner rows with the ! mark and the hidden text, texts', async () => {
  const frame = framesOf(board, 'S18')[0]!;
  const { view, hot } = await render(frame.root, { owners: true, attention: { 'o:13': '09:12' } });
  assert.deepEqual(diffShapes(shapeOfBoard(findAll(frame.root, 'as-viewbar')[0]!), shapeOfFake(view.bar)), []);
  assert.deepEqual(diffShapes(shapeOfBoard(gridOf(frame.root), LOOSE), mineShape(view.grid, hot, LOOSE)), []);
  assert.equal(view.grid.getAttribute('aria-label'), 'Items by owner');
  const radios = byClass(view.bar, 'as-seg')[0]!.childNodes;
  assert.deepEqual(radios.map((r) => r.getAttribute('aria-checked')), ['false', 'true']);
  const mine = byClass(view.grid, 'as-row');
  const dask = mine[12]!;
  assert.deepEqual(textsOf(dask).filter((t) => !t.includes('Show in list')), textsOf(rowsOf(frame.root)[12]!).filter((t) => !t.includes('Show in list')));
  assert.equal(byClass(dask, 'as-attn')[0]!.getAttribute('title'), 'Data from 09:12: needs re-authorising.');
  assert.equal(byClass(dask, 'as-attn')[0]!.textContent, '!');
});

// ---- S19 --------------------------------------------------------------------------------------------------------------------------
test('S19 five labels: structure without access shows its tooltip on the name and three actions; a named place splits "(your name)"', async () => {
  const frame = framesOf(board, 'S19')[0]!;
  const { view, hot, brows } = await render(frame.root, { placeKind: KINDS });
  assert.deepEqual(diffShapes(shapeOfBoard(gridOf(frame.root), LOOSE), mineShape(view.grid, hot, LOOSE)), []);
  const mine = byClass(view.grid, 'as-row');
  const noAction = (t: string): boolean => !/^(Show in list|Try again|Name this place…)$/.test(t);
  brows.forEach((b, i) => assert.deepEqual(textsOf(mine[i]!).filter(noAction), textsOf(b).filter(noAction), `row ${i + 1}`));
  const hotRow = mine[[...hot][0]!]!;
  assert.deepEqual(textsOf(byClass(hotRow, 'as-ract')[0]!), ['Show in list', 'Try again', 'Name this place…']);
  assert.equal(byClass(hotRow, 'as-tname')[0]!.getAttribute('title'), 'ESI does not tell your characters what this structure is. Name it yourself, or try again later. The number after # is the last four digits of its ID.');
  assert.equal(byClass(hotRow, 'as-tmeta')[0]!.getAttribute('title'), null);
  assert.equal(byClass(hotRow, 'as-btn')[1]!.getAttribute('title'), 'Ask ESI for this structure again with each character that may see it.');
  const home = mine.find((r) => byClass(r, 'as-tname')[0]!.textContent === 'Home citadel (your name)')!;
  assert.equal(byClass(home, 'as-dim')[0]!.textContent, '(your name)');
});

test('S19 Try again excerpt: the same rows without the view bar', async () => {
  const frame = framesOf(board, 'S19')[1]!;
  const { view, hot } = await render(frame.root, { placeKind: KINDS, viewportRows: 3 });
  assert.deepEqual(diffShapes(shapeOfBoard(gridOf(frame.root), LOOSE), mineShape(view.grid, hot, LOOSE)), []);
});

// ---- S19 dialog -------------------------------------------------------------------------------------------------------------------
const SYSTEMS: SystemOption[] = [
  { id: 1, name: 'Talvik', region: 'Sample Region' }, { id: 2, name: 'Talvikko', region: 'Placeholder Reach' }, { id: 3, name: 'Talvo', region: 'Example Expanse' },
];
const suggest = (q: string): SystemOption[] => SYSTEMS.filter((s) => s.name.toLowerCase().startsWith(q.toLowerCase()));
const resolve = (t: string): number | null => SYSTEMS.find((s) => s.name === t)?.id ?? null;

test('S19 Name this place, new name: scrim, dialog, combobox with three suggestions, footer without Remove', () => {
  const frame = framesOf(board, 'S19')[2]!;
  const { doc, root } = makeDom();
  const host = doc.createElement('div'); root.appendChild(host);
  const dlg = openPlaceName(doc, { host, label: 'Unknown structure · #5117', name: 'Home citadel', idPrefix: 'np', suggest, resolve, onSave() {}, onClose() {} });
  dlg.systemInput.value = 'Talv';
  dlg.systemInput.fire('input');
  const want = findAll(frame.root, 'as-scrim')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(dlg.root)), []);
  assert.deepEqual(textsOf(dlg.root), textsOf(want));
});

test('S19 Name this place on a named place: Remove name, both errors after Save, focus on the first field in error', () => {
  const frame = framesOf(board, 'S19')[3]!;
  const { doc, root } = makeDom();
  const host = doc.createElement('div'); root.appendChild(host);
  let saved = 0;
  const dlg = openPlaceName(doc, { host, label: 'Home citadel (your name)', name: 'Home citadel', systemText: 'Talvek', removable: true, idPrefix: 'np2', suggest, resolve, onSave() { saved++; }, onRemove() {}, onClose() {} });
  dlg.nameInput.value = '';
  byClass(dlg.root, 'primary')[0]!.click();
  assert.equal(saved, 0);
  const want = findAll(frame.root, 'as-scrim')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(dlg.root)), []);
  assert.deepEqual(textsOf(dlg.root), textsOf(want));
  assert.equal((doc as unknown as { activeElement: FakeNode }).activeElement, dlg.nameInput);
});

test('r3 H2: every name carries its full label as the title, a no-access row its note; the board frames say so too', async () => {
  const frame = framesOf(board, 'S17')[0]!;
  const { view } = await render(frame.root);
  const names = byClass(view.grid, 'as-tname');
  assert.ok(names.length > 10);
  for (const n of names) if (!(n.getAttribute('title') ?? '').startsWith('ESI does not tell')) assert.equal(n.getAttribute('title'), n.textContent, n.textContent);
  const bnames = findAll(frame.root, 'as-tname');
  for (const n of bnames) assert.equal(n.attrs.title, textsOf(n as never).join(''), 'board: ' + textsOf(n as never).join(''));
});
