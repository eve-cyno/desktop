// The list, tree, search, details and columns wired into the page. The page boots on the fakes with a first sync that completes; the
// Worker is the real shell and engine behind a double (test/helpers/fake-worker.ts). Nodes are never passed to assert.equal; texts and flags are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { FALLBACK_TEXT } from '../src/pages/worker-client.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS } from './fakes/esi.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { characterA } from './fixtures/assets.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { textsOf } from './helpers/boards.js';
import { T0, pressStart } from './helpers/rig.js';

async function rig(o: { chars?: number } = {}) {
  const n = o.chars ?? 1;
  const chars = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: i === 0 ? 'Dask Morrow' : `Char ${i + 1}` }));
  const h = fakeHost({ start: T0, characters: chars, settings: { hourlyDays: 90, syncPaused: false } });
  for (const c of chars) h.esi.account(c.id, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new FakeWorker(); workers.push(w); return w; } } });
  return { h, dom, app, workers };
}
type Rig = Awaited<ReturnType<typeof rig>>;

const settle = async (h: Rig['h'], ms = 120_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
const polite = (root: FakeNode): string => (byClass(root, 'as-sr').find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();
const countText = (root: FakeNode): string => byClass(root, 'as-count')[0]?.textContent ?? '';
const dataRows = (root: FakeNode): FakeNode[] => byClass(root, 'as-row').filter((r) => !(r.getAttribute('class') ?? '').includes('as-head'));
const byLabel = (root: FakeNode, tag: string, label: string): FakeNode => {
  const n = elements(root).find((e) => e.tagName === tag && e.getAttribute('aria-label') === label);
  assert.ok(n, `${tag} "${label}" exists`);
  return n;
};
const headerOf = (root: FakeNode, name: string): FakeNode => {
  const n = byClass(root, 'as-cell').find((c) => c.getAttribute('role') === 'columnheader' && c.textContent.startsWith(name));
  assert.ok(n, `header ${name} exists`);
  return n;
};
const type = (root: FakeNode, text: string): void => {
  const input = elements(root).find((e) => e.tagName === 'input' && e.getAttribute('type') === 'search')!;
  input.value = text;
  input.fire('input');
};

test('the list appears after the first swap: the shell stays empty before it', async () => {
  const { h, dom, app } = await rig();
  assert.equal(byClass(dom.root, 'as-grid').length, 0, 'no snapshot yet: no grid');
  await settle(h);
  assert.equal(byClass(dom.root, 'as-grid').length, 1);
  assert.match(countText(dom.root), /^\d+ items$/);
  assert.ok(dataRows(dom.root).length > 0, 'rows are drawn');
  assert.equal(headerOf(dom.root, 'Value').getAttribute('aria-sort'), 'descending', 'the default sort is Value, highest first');
  app.stop();
});

test('search sends a query and announces "n of total items"; clearing it announces all', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  const total = Number(/^(\d+) items$/.exec(countText(dom.root))![1]);
  type(dom.root, 'tritanium');
  await settle(h, 2000);
  const m = /^(\d+) of (\d+) items$/.exec(countText(dom.root));
  assert.ok(m, `count line: ${countText(dom.root)}`);
  assert.equal(Number(m[2]), total);
  assert.ok(Number(m[1]) > 0 && Number(m[1]) < total);
  assert.equal(polite(dom.root), `${m[1]} of ${m[2]} items`);
  type(dom.root, '');
  await settle(h, 2000);
  assert.equal(countText(dom.root), `${total} items`);
  app.stop();
});

test('a search that finds nothing shows S10 with Clear search; pressing it restores the list', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  type(dom.root, 'zzzz-no-such-thing');
  await settle(h, 2000);
  assert.ok(textsOf(dom.root).includes('No items match'));
  const clear = byClass(dom.root, 'as-btn').find((b) => b.textContent === 'Clear search')!;
  clear.click();
  await settle(h, 2000);
  assert.equal(byClass(dom.root, 'as-empty').length, 0);
  assert.ok(dataRows(dom.root).length > 0);
  app.stop();
});

test('the Tree tab shows the tree; Owner mode and Expand all go to the Worker', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  assert.equal(byClass(dom.root, 'as-tree').length, 1, 'the tree grid is mounted');
  assert.equal(byClass(dom.root, 'as-viewbar').length, 1);
  assert.ok(textsOf(dom.root).includes('Group by:'));
  const counts = byClass(dom.root, 'as-count');
  assert.equal(counts.length, 1, 'the items view count line left with it; the tree bar has its own (board-ot3-2 TC-1)');
  assert.equal(counts[0]!.parentNode, byClass(dom.root, 'as-viewbar')[0], 'in the Group by bar');
  assert.match(counts[0]!.textContent, /^[\d,]+ items$/);
  const before = dataRows(dom.root).length;
  assert.ok(before > 0, 'tree rows are drawn');
  const owner = elements(dom.root).find((e) => e.getAttribute('role') === 'radio' && e.textContent === 'Owner')!;
  owner.click();
  await settle(h, 2000);
  assert.equal(owner.getAttribute('aria-checked'), 'true');
  const expand = byClass(dom.root, 'as-btn').find((b) => b.textContent === 'Expand all')!;
  expand.click();
  await settle(h, 2000);
  assert.ok(dataRows(dom.root).length > before, 'Expand all draws more rows');
  byClass(dom.root, 'as-tab')[0]!.click();
  await settle(h, 2000);
  assert.equal(byClass(dom.root, 'as-grid').length, 1);
  assert.equal(byClass(dom.root, 'as-tree').length, 0);
  app.stop();
});

test('Enter on a row opens the details panel; Close details removes it', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  assert.equal(byClass(dom.root, 'as-detail').length, 0);
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'Enter' });
  await settle(h, 2000);
  assert.equal(byClass(dom.root, 'as-detail').length, 1);
  byClass(dom.root, 'as-detail-x')[0]!.click();
  assert.equal(byClass(dom.root, 'as-detail').length, 0);
  app.stop();
});

test('review G9 L-10: the details panel of an Items row has Add to stockpile…, and it opens the add dialog for that item (the page wires it end to end)', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'Enter' });
  await settle(h, 2000);
  const add = elements(byClass(dom.root, 'as-detail')[0]!).find((e) => e.tagName === 'button' && e.textContent === 'Add to stockpile…');
  assert.ok(add, 'the button is in the details');
  add.click();
  await settle(h, 1000);
  const dlg = byClass(dom.root, 'as-dlg')[0];
  assert.ok(dlg, 'the add dialog opened');
  assert.equal(byClass(dlg, 'as-dlg-h')[0]!.textContent.startsWith('Add to stockpile'), true);
  app.stop();
});

// The list page hands the details a `back` target, and the details panel is rebuilt under the add dialog by a timeBasis
// change. Esc closes the dialog and the focus returns to the panel's current Add to stockpile… button, not to a detached one or to nothing.
test('FL-1 M-8: with the add dialog open over the details, a timeBasis change rebuilds the panel; Esc returns the focus to the new Add to stockpile… button', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'Enter' });
  await settle(h, 2000);
  const addBtn = (): FakeNode | undefined => elements(byClass(dom.root, 'as-detail')[0] ?? dom.root).find((e) => e.tagName === 'button' && e.textContent === 'Add to stockpile…');
  const first = addBtn();
  assert.ok(first, 'the button is in the details');
  first.focus();
  first.click();
  await settle(h, 1000);
  const dlg = byClass(dom.root, 'as-dlg')[0];
  assert.ok(dlg, 'the add dialog opened');
  assert.ok(dlg.contains(dom.doc.activeElement as FakeNode), 'the focus is in the dialog');
  const target = dom.doc.activeElement;
  const logged = dom.doc.focusLog.length;
  h.settings.set('timeBasis', 'utc');
  await settle(h, 3000);
  const rebuilt = addBtn();
  assert.ok(rebuilt && rebuilt !== first, 'the panel was rebuilt: the button is a new node');
  assert.equal(dom.doc.activeElement, target, 'the refresh left the focus in the dialog');
  assert.equal(dom.doc.focusLog.slice(logged).some((n) => byClass(dom.root, 'as-detail')[0]!.contains(n)), false, 'the refresh never moved the focus into the panel, not even for a moment');
  // Esc as the browser sends it: from the focused node up to the document, where the shell listens
  let stopped = false;
  const ev = { type: 'keydown', key: 'Escape', target, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
  for (let n: FakeNode | null = target as FakeNode; n && !stopped; n = n.parentNode) for (const f of n.listeners.get('keydown') ?? []) f(ev as never);
  if (!stopped) for (const f of dom.doc.listeners.get('keydown') ?? []) f(ev as never);
  await settle(h, 1000);
  assert.equal(byClass(dom.root, 'as-dlg').length, 0, 'Esc closed the dialog');
  assert.equal(dom.doc.activeElement, addBtn(), 'the focus is on the rebuilt button');
  app.stop();
});

/** Opens the details of the Drake (a singleton ship with one fitted module in the fixture) of the first character. */
async function openDrake(r: Rig): Promise<FakeNode | undefined> {
  await settle(r.h);
  type(r.dom.root, 'Drake');
  await settle(r.h, 2000);
  const row = dataRows(r.dom.root).find((x) => textsOf(x).includes('Drake'));
  assert.ok(row, 'a Drake row');
  byClass(row, 'as-cell').find((c) => c.getAttribute('role') === 'gridcell')!.fire('click');
  byClass(r.dom.root, 'as-grid')[0]!.fire('keydown', { key: 'Enter' });
  await settle(r.h, 2000);
  return byClass(r.dom.root, 'as-detail')[0];
}

test('details of a ship show its fit (S35): the page answers client.ship from the store, with the owner and the price context', async () => {
  const r = await rig({ chars: 2 });
  const a = await openDrake(r);
  assert.ok(a, 'the panel is open');
  const sects = byClass(a, 'as-sects')[0];
  assert.ok(sects, 'the fit part is there');
  assert.deepEqual(byClass(sects, 'as-sect-h').map((h) => textsOf(h)[0]), ['Mid slots']);
  assert.match(textsOf(sects)[0]!, /^Fitted: 1 module ·/, 'one module, not two: the other character holds an item with the same id');
  r.app.stop();
});

test('details of a ship: a character the host does not list now gets no fit (spec 6.8)', async () => {
  const r = await rig();
  await settle(r.h);
  (r.h.characters as unknown as { list: () => Promise<unknown[]> }).list = async () => [];
  type(r.dom.root, 'Drake');
  await settle(r.h, 2000);
  const row = dataRows(r.dom.root).find((x) => textsOf(x).includes('Drake'));
  assert.ok(row, 'a Drake row is listed (the grid still has it)');
  byClass(row, 'as-cell').find((c) => c.getAttribute('role') === 'gridcell')!.fire('click');
  byClass(r.dom.root, 'as-grid')[0]!.fire('keydown', { key: 'Enter' });
  await settle(r.h, 2000);
  assert.equal(byClass(r.dom.root, 'as-detail').length, 1, 'the panel opened');
  assert.equal(byClass(r.dom.root, 'as-sects').length, 0);
  r.app.stop();
});

test('a new result clears the selection', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  const grid = byClass(dom.root, 'as-grid')[0]!;
  grid.fire('keydown', { key: 'a', ctrlKey: true } as never);
  assert.ok(byClass(dom.root, 'as-count')[0]!.textContent.includes('selected'), 'Ctrl+A selects');
  type(dom.root, 'tritanium');
  await settle(h, 2000);
  assert.ok(!countText(dom.root).includes('selected'), countText(dom.root));
  app.stop();
});

test('the Worker dies: the status line says the lists run on the page, the rows are loaded again and the search still works', async () => {
  const { h, dom, app, workers } = await rig();
  await settle(h);
  const total = countText(dom.root);
  assert.ok(!textsOf(byClass(dom.root, 'as-status')[0]!).includes(FALLBACK_TEXT));
  workers[0]!.die();
  await settle(h, 20_000);
  assert.ok(textsOf(byClass(dom.root, 'as-status')[0]!).includes(FALLBACK_TEXT), 'fallback text in the status line');
  assert.equal(countText(dom.root), total, 'the same rows are back');
  assert.ok(dataRows(dom.root).length > 0);
  type(dom.root, 'tritanium');
  await settle(h, 5000);
  assert.match(countText(dom.root), /^\d+ of \d+ items$/);
  app.stop();
});

test('hiding the column the list is sorted by puts the sort back to the default', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  byClass(headerOf(dom.root, 'Quantity'), 'as-hc')[0]!.click();
  await settle(h, 2000);
  assert.equal(headerOf(dom.root, 'Quantity').getAttribute('aria-sort'), 'descending');
  assert.equal(headerOf(dom.root, 'Value').getAttribute('aria-sort'), null);
  // More > Columns… then switch Quantity off
  byClass(dom.root, 'as-btn').find((b) => b.textContent.startsWith('More'))!.click();
  byClass(dom.root, 'as-mi').find((b) => b.textContent.startsWith('Columns'))!.click();
  const row = byClass(dom.root, 'as-colrow').find((r) => r.getAttribute('aria-label') === 'Quantity')!;
  const box = elements(row).find((e) => e.tagName === 'input')!;
  (box as unknown as { checked: boolean }).checked = false;
  box.fire('change');
  await settle(h, 2000);
  assert.equal(elements(dom.root).filter((e) => e.getAttribute('role') === 'columnheader' && e.textContent.startsWith('Quantity')).length, 0, 'the column is gone');
  assert.equal(headerOf(dom.root, 'Value').getAttribute('aria-sort'), 'descending', 'sorted by Value again');
  app.stop();
});

test('a character without a snapshot yet and no characters at all keep the first-run screens', async () => {
  const h = fakeHost({ start: T0, characters: [] });
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => new FakeWorker() } });
  assert.equal(app.screen(), 'no-characters');
  assert.equal(byClass(dom.root, 'as-grid').length, 0);
  app.stop();
});

// The Items row menu is wired end to end (ContextMenu key, pick, add dialog for that item, Esc back to the grid), and a pick whose row is gone returns the focus.
test('M-9: ContextMenu on a row opens the item menu; Add to stockpile… opens the add dialog for that item; Esc returns the focus to the grid', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  const grid = byClass(dom.root, 'as-grid')[0]!;
  grid.focus();
  grid.fire('keydown', { key: 'ContextMenu' });
  await settle(h, 500);
  const menu = byClass(dom.root, 'as-menu')[0];
  assert.ok(menu, 'the row menu opened');
  const pick = elements(menu).find((e) => e.textContent === 'Add to stockpile…')!;
  pick.click();
  await settle(h, 1500);
  const dlg = byClass(dom.root, 'as-dlg')[0];
  assert.ok(dlg, 'the add dialog opened');
  assert.equal(byClass(dlg, 'as-dlg-h')[0]!.textContent.startsWith('Add to stockpile'), true);
  const scrim = byClass(dom.root, 'as-scrim')[0]!;
  scrim.fire('keydown', { key: 'Escape' });
  await settle(h, 500);
  assert.equal(byClass(dom.root, 'as-scrim').length, 0, 'Esc closed it');
  assert.equal(dom.doc.activeElement === grid || grid.contains(dom.doc.activeElement), true, 'the focus is back in the grid');
  app.stop();
});

test('M-9: a pick whose row is gone (the Worker has no detail for it) opens no dialog and puts the focus back where the menu was opened', async () => {
  const { h, dom, app, workers } = await rig();
  await settle(h);
  const grid = byClass(dom.root, 'as-grid')[0]!;
  grid.focus();
  grid.fire('keydown', { key: 'ContextMenu' });
  await settle(h, 500);
  const menu = byClass(dom.root, 'as-menu')[0]!;
  const w = workers[0]!, post = w.postMessage.bind(w);
  w.postMessage = (m: unknown): void => {
    const x = m as { type?: string; gen?: number };
    if (x.type === 'detail') queueMicrotask(() => w.onmessage?.({ data: { type: 'detail', gen: x.gen, fields: null } }));
    else post(m);
  };
  elements(menu).find((e) => e.textContent === 'Add to stockpile…')!.click();
  await settle(h, 1500);
  assert.equal(byClass(dom.root, 'as-dlg').length, 0, 'no dialog for a row that is gone');
  assert.equal(dom.doc.activeElement === grid || grid.contains(dom.doc.activeElement), true, 'the focus went back to the grid');
  app.stop();
});
