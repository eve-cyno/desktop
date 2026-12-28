// The column chooser dialog (S13) and its persisted shape. (test/columns.test.ts is the Worker's column set.)
// The board comparison is in design-list.test.ts; here: the model, the dialog's keys and focus, the `ui_state` row, and the grid taking the visible list.
// Never pass a FakeNode to assert.equal with a failing check that could walk the tree: the checks below compare strings, numbers and booleans.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, type FakeNode, type FakeEvent } from './fakes/dom.js';
import {
  openColumns, defaultPrefs, normalizePrefs, visibleColumns, togglePrefs, movePrefs, dbColumnsStore, COLUMNS_KEY, ALL_COLUMNS, type ColumnPrefs,
} from '../src/view/columns.js';
import { createGrid, DEFAULT_COLUMNS } from '../src/view/grid.js';
import { S06, S13 } from '../src/strings.js';
import { openFresh } from './store-util.js';

function setup(prefs: ColumnPrefs = defaultPrefs()) {
  const { doc } = makeDom();
  const host = doc.createElement('div');
  const sr = doc.createElement('div');
  host.appendChild(sr);
  const opener = doc.createElement('button');
  host.appendChild(opener);
  opener.focus();
  const changes: ColumnPrefs[] = [];
  let closed = 0;
  const dlg = openColumns(doc, { host, before: sr, prefs, onChange: (p) => changes.push(p), onClose: () => { closed++; } });
  return { doc, host, sr, opener, dlg, changes, closed: () => closed };
}
const rows = (root: FakeNode): FakeNode[] => byClass(root, 'as-colrow');
const rowFor = (root: FakeNode, id: string): FakeNode => rows(root).find((r) => r.getAttribute('aria-label') === S06.columns[id as keyof typeof S06.columns])!;
const cb = (r: FakeNode): FakeNode => r.childNodes[0]!.childNodes[0]!;
const up = (r: FakeNode): FakeNode => r.childNodes[1]!;
const down = (r: FakeNode): FakeNode => r.childNodes[2]!;
const labels = (root: FakeNode): string[] => rows(root).map((r) => r.getAttribute('aria-label')!);
const press = (n: FakeNode, k: string, shift = false): FakeEvent => n.fire('keydown', { key: k, shiftKey: shift });
/** `n` single moves (negative: up). */
const moveBy = (p: ColumnPrefs, id: string, n: number): ColumnPrefs => { for (let i = 0; i < Math.abs(n); i++) p = movePrefs(p, id, n < 0 ? -1 : 1); return p; };
function toggle(box: FakeNode, on: boolean): void { (box as unknown as { checked: boolean }).checked = on; box.fire('change'); }

// ---- the model ------------------------------------------------------------------------------------------------------------------
test('defaultPrefs: the sixteen columns, the seven default ones on, in the default order', () => {
  const p = defaultPrefs();
  assert.equal(p.order.length, 16);
  assert.equal(new Set(p.order).size, 16);
  assert.deepEqual(visibleColumns(p), [...DEFAULT_COLUMNS]);
  assert.deepEqual([...ALL_COLUMNS].sort(), Object.keys(S06.columns).sort());
});

test('normalizePrefs: garbage, a wrong version or a wrong shape gives the default', () => {
  const d = visibleColumns(defaultPrefs());
  for (const raw of [undefined, null, 5, 'x', '{', '[]', '{"v":2,"order":[],"hidden":[]}', { v: 1 }, { v: 1, order: 'a', hidden: [] }, { v: 1, order: [], hidden: 'a' }, { v: 1, order: [1, 2], hidden: [] }]) {
    assert.deepEqual(visibleColumns(normalizePrefs(raw)), d, JSON.stringify(raw));
  }
});

test('normalizePrefs: unknown ids and duplicates dropped, missing ones appended, Item forced on; a JSON string is read', () => {
  const p = normalizePrefs(JSON.stringify({ v: 1, order: ['value', 'bogus', 'value', 'name'], hidden: ['name', 'zzz', 'value', 'value'] }));
  assert.deepEqual(p.order.slice(0, 2), ['value', 'name']);
  assert.equal(p.order.length, 16);
  assert.equal(new Set(p.order).size, 16);
  assert.deepEqual(p.hidden, ['value']);
  assert.equal(visibleColumns(p)[0], 'name');
});

test('togglePrefs and movePrefs are pure; Item cannot be turned off; the ends do not move', () => {
  const p = defaultPrefs();
  const on = togglePrefs(p, 'price', true);
  assert.deepEqual(visibleColumns(on), ['name', 'quantity', 'price', 'value', 'place', 'container', 'owner', 'volume']);
  assert.equal(visibleColumns(p).includes('price'), false, 'the input is not changed');
  assert.deepEqual(togglePrefs(p, 'name', false), p);
  const off = togglePrefs(on, 'value', false);
  assert.equal(visibleColumns(off).includes('value'), false);
  assert.equal(visibleColumns(togglePrefs(off, 'value', true)).includes('value'), true);
  const m = movePrefs(p, 'volume', -1);
  assert.deepEqual(visibleColumns(m).slice(-2), ['volume', 'owner']);
  assert.deepEqual(movePrefs(p, 'name', -1), p);
  assert.deepEqual(movePrefs(p, 'itemId', 1), p);
});

test('moving a hidden column changes the order among all sixteen, and shows only once it is turned on', () => {
  let p = movePrefs(defaultPrefs(), 'price', 1);
  assert.equal(p.order.indexOf('price'), p.order.indexOf('value') + 1);
  assert.equal(visibleColumns(p).includes('price'), false);
  p = togglePrefs(p, 'price', true);
  const v = visibleColumns(p);
  assert.equal(v.indexOf('price'), v.indexOf('value') + 1);
});

// ---- the dialog -----------------------------------------------------------------------------------------------------------------
test('the dialog lists all sixteen columns; Item is checked and disabled; the ends have disabled arrows', () => {
  const { dlg } = setup();
  assert.equal(rows(dlg.root).length, 16);
  assert.equal(rowFor(dlg.root, 'name').childNodes[0]!.childNodes[0]!.hasAttribute('disabled'), true);
  assert.equal(up(rowFor(dlg.root, 'name')).hasAttribute('disabled'), true);
  assert.equal(down(rowFor(dlg.root, 'itemId')).hasAttribute('disabled'), true);
  assert.equal(up(rowFor(dlg.root, 'quantity')).hasAttribute('disabled'), false);
  assert.equal(cb(rowFor(dlg.root, 'quantity')).hasAttribute('checked'), true);
  assert.equal(cb(rowFor(dlg.root, 'price')).hasAttribute('checked'), false);
});

test('it opens before the live region with the first enabled checkbox focused', () => {
  const { host, sr, dlg, doc } = setup();
  assert.equal(host.childNodes.indexOf(dlg.root), host.childNodes.indexOf(sr) - 1);
  assert.equal(doc.activeElement, cb(rowFor(dlg.root, 'quantity')));
  assert.equal(dlg.isOpen, true);
});

test('a checkbox shows or hides a column at once; onChange gets the new prefs each time', () => {
  const { dlg, changes } = setup();
  toggle(cb(rowFor(dlg.root, 'price')), true);
  toggle(cb(rowFor(dlg.root, 'group')), true);
  assert.equal(changes.length, 2);
  assert.deepEqual(visibleColumns(changes[1]!), ['name', 'quantity', 'price', 'value', 'place', 'container', 'owner', 'volume', 'group']);
  assert.deepEqual(visibleColumns(dlg.prefs()), visibleColumns(changes[1]!));
  assert.equal(cb(rowFor(dlg.root, 'price')).hasAttribute('checked'), true, 'the list shows the new state');
  toggle(cb(rowFor(dlg.root, 'price')), false);
  assert.equal(visibleColumns(changes[2]!).includes('price'), false);
});

test('Move up and Move down reorder the rows; focus stays on the button that moved the row', () => {
  const { dlg, changes, doc } = setup();
  up(rowFor(dlg.root, 'value')).click();
  assert.deepEqual(labels(dlg.root).slice(0, 4), ['Item', 'Quantity', 'Value', 'Price']);
  assert.equal(doc.activeElement, up(rowFor(dlg.root, 'value')));
  assert.deepEqual(changes[0]!.order.slice(0, 4), ['name', 'quantity', 'value', 'price']);
  down(rowFor(dlg.root, 'value')).click();
  down(rowFor(dlg.root, 'value')).click();
  assert.deepEqual(labels(dlg.root).slice(1, 5), ['Quantity', 'Price', 'Place', 'Value']);
  assert.equal(doc.activeElement, down(rowFor(dlg.root, 'value')));
});

test('a button that becomes disabled at an end hands the focus to its pair', () => {
  const { dlg, doc } = setup();
  up(rowFor(dlg.root, 'quantity')).click();
  assert.equal(labels(dlg.root)[0], 'Quantity');
  assert.equal(up(rowFor(dlg.root, 'quantity')).hasAttribute('disabled'), true);
  assert.equal(doc.activeElement, down(rowFor(dlg.root, 'quantity')));
  for (let i = 0; i < 20; i++) down(rowFor(dlg.root, 'quantity')).click();
  assert.equal(labels(dlg.root).at(-1), 'Quantity');
  assert.equal(doc.activeElement, up(rowFor(dlg.root, 'quantity')));
});

test('a checkbox keeps the focus after the list is repainted', () => {
  const { dlg, doc } = setup();
  cb(rowFor(dlg.root, 'price')).focus();
  toggle(cb(rowFor(dlg.root, 'price')), true);
  assert.equal(doc.activeElement, cb(rowFor(dlg.root, 'price')));
});

test('Reset to default restores the seven columns and their order', () => {
  const { dlg, changes } = setup(moveBy(togglePrefs(defaultPrefs(), 'region', true), 'owner', -2));
  const reset = byClass(dlg.root, 'as-btn').find((b) => b.textContent === S13.reset)!;
  reset.click();
  assert.deepEqual(visibleColumns(changes.at(-1)!), [...DEFAULT_COLUMNS]);
  assert.deepEqual(labels(dlg.root).slice(0, 2), ['Item', 'Quantity']);
});

test('Done closes, returns the focus to the opener and reports once', () => {
  const { dlg, opener, doc, host, closed } = setup();
  byClass(dlg.root, 'as-btn').find((b) => b.textContent === S13.done)!.click();
  assert.equal(dlg.isOpen, false);
  assert.equal(host.contains(dlg.root), false);
  assert.equal(doc.activeElement, opener);
  assert.equal(closed(), 1);
  dlg.close();
  assert.equal(closed(), 1);
});

test('Esc acts as Done and the key does not travel further', () => {
  const { dlg, opener, doc, closed } = setup();
  let stopped = false;
  const e = dlg.root.fire('keydown', { key: 'Escape', stopPropagation() { stopped = true; } } as never);
  assert.equal(e.defaultPrevented, true);
  assert.equal(stopped, true);
  assert.equal(dlg.isOpen, false);
  assert.equal(doc.activeElement, opener);
  assert.equal(closed(), 1);
});

test('Tab and Shift+Tab stay inside the dialog', () => {
  const { dlg, doc } = setup();
  const enabled = (): FakeNode[] => {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode): void => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; if ((c.tagName === 'button' || c.tagName === 'input') && !c.hasAttribute('disabled')) out.push(c); walk(c); } };
    walk(dlg.root);
    return out;
  };
  const list = enabled();
  assert.ok(list.length > 30);
  list.at(-1)!.focus();
  const t = press(dlg.root, 'Tab');
  assert.equal(t.defaultPrevented, true);
  assert.equal(doc.activeElement, list[0]);
  press(dlg.root, 'Tab', true);
  assert.equal(doc.activeElement, list.at(-1));
  list[1]!.focus();
  press(dlg.root, 'Tab');
  assert.equal(doc.activeElement, list[2]);
});

test('the dialog is a modal dialog named by its title', () => {
  const { dlg } = setup();
  const d = byClass(dlg.root, 'as-dlg')[0]!;
  assert.equal(d.getAttribute('role'), 'dialog');
  assert.equal(d.getAttribute('aria-modal'), 'true');
  const t = d.getAttribute('aria-labelledby')!;
  const h2 = byClass(dlg.root, 'as-dlg-h')[0]!.childNodes[0]!;
  assert.equal(h2.getAttribute('id'), t);
  assert.equal(h2.textContent, S13.title);
});

test('two chooser dialogs of one id prefix can be told apart by prefix', () => {
  const { doc } = makeDom();
  const host = doc.createElement('div');
  const dlg = openColumns(doc, { host, idPrefix: 'x', prefs: defaultPrefs(), onChange: () => {} });
  assert.equal(byClass(dlg.root, 'as-dlg')[0]!.getAttribute('aria-labelledby'), 'x-t');
  dlg.close();
});

// ---- the persisted row ----------------------------------------------------------------------------------------------------------
test('dbColumnsStore: nothing stored gives the default; save then load round-trips; a second save replaces the row', async () => {
  const { db } = await openFresh();
  const store = dbColumnsStore(db);
  assert.deepEqual(visibleColumns(await store.load()), [...DEFAULT_COLUMNS]);
  const p = moveBy(togglePrefs(defaultPrefs(), 'group', true), 'group', -3);
  await store.save(p);
  assert.deepEqual(visibleColumns(await store.load()), visibleColumns(p));
  const q = togglePrefs(p, 'region', true);
  await store.save(q);
  const rowsInDb = db.raw.prepare('SELECT key, value FROM ui_state').all() as { key: string; value: string }[];
  assert.equal(rowsInDb.length, 1);
  assert.equal(rowsInDb[0]!.key, COLUMNS_KEY);
  assert.equal(COLUMNS_KEY, 'columns:items');
  assert.deepEqual(visibleColumns(await store.load()), visibleColumns(q));
});

test('the stored value is small and versioned', async () => {
  const { db } = await openFresh();
  await dbColumnsStore(db).save(defaultPrefs());
  const v = (db.raw.prepare('SELECT value FROM ui_state WHERE key = ?').get(COLUMNS_KEY) as { value: string }).value;
  const o = JSON.parse(v) as { v: number; order: string[]; hidden: string[] };
  assert.equal(o.v, 1);
  assert.deepEqual(Object.keys(o).sort(), ['hidden', 'order', 'v']);
  assert.ok(v.length < 400, `${v.length} bytes`);
});

test('dbColumnsStore: a corrupt stored value gives the default, not an error', async () => {
  const { db } = await openFresh();
  db.raw.prepare('INSERT INTO ui_state (key, value) VALUES (?, ?)').run(COLUMNS_KEY, '{not json');
  assert.deepEqual(visibleColumns(await dbColumnsStore(db).load()), [...DEFAULT_COLUMNS]);
});

// ---- the grid takes the visible list ----------------------------------------------------------------------------------------------
test('the grid follows each change: setColumns(visibleColumns(prefs)) redraws the header and asks the Worker for the new columns', () => {
  const { doc } = makeDom();
  const asked: string[][] = [];
  const grid = createGrid(doc, { requestWindow: (_s, _c, cols) => asked.push(cols) }, {});
  grid.vp.clientHeight = 300;
  grid.setCount(10);
  const head = (): string[] => byClass(grid.root, 'as-head')[0]!.childNodes.map((c) => c.textContent);
  assert.deepEqual(head(), ['Item', 'Quantity', 'Value', 'Place', 'Container', 'Owner', 'Volume']);
  const { host } = (() => { const h = doc.createElement('div'); return { host: h }; })();
  const dlg = openColumns(doc, { host, prefs: defaultPrefs(), onChange: (p) => grid.setColumns(visibleColumns(p)) });
  toggle(cb(rowFor(dlg.root, 'price')), true);
  assert.deepEqual(head(), ['Item', 'Quantity', 'Price', 'Value', 'Place', 'Container', 'Owner', 'Volume']);
  assert.equal(grid.root.getAttribute('aria-colcount'), '8');
  assert.deepEqual(asked.at(-1), ['name', 'quantity', 'price', 'value', 'place', 'container', 'owner', 'volume']);
  down(rowFor(dlg.root, 'quantity')).click();
  assert.deepEqual(head().slice(0, 3), ['Item', 'Price', 'Quantity']);
  toggle(cb(rowFor(dlg.root, 'volume')), false);
  assert.equal(grid.root.getAttribute('aria-colcount'), '7');
});

test('setColumns with an id the grid does not know skips it', () => {
  const { doc } = makeDom();
  const grid = createGrid(doc, { requestWindow: () => {} }, {});
  grid.setColumns(['name', 'nope', 'value']);
  assert.equal(grid.root.getAttribute('aria-colcount'), '2');
});
