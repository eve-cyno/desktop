// board-data on the fake DOM, one section per frame. Export: 1.1 the menu with 3 rows selected, 1.2 the menu with no selection, 1.3 saving, 1.4 the
// result lines. Each view part is compared with the frame: tag, classes (board-only `bd-*` dropped), roles, aria-* and the attributes named in each section, with
// their values, nesting and texts. Then the wiring through the page (boot on the fakes): Ctrl+E, Esc, This view, Selected rows, and the privacy check.
// The Data and backup frames are sections of their own below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, type BNode, type Frame, type ShapeOpts } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { EXPORT_MENU_STYLE, openExportMenu, progressLine, resultLine, type ExportLine } from '../src/view/exportmenu.js';
import type { CopyLine } from '../src/pages/export.js';
import { createCopier } from '../src/pages/list-copy.js';
import { ERR_BAD_PACK } from '../src/worker/engine.js';
import { createShell } from '../src/view/shell.js';
import { LIST_TEXT, S43 } from '../src/strings.js';
import { boot } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS } from './fakes/esi.js';
import { characterA } from './fixtures/assets.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { T0, pressStart } from './helpers/rig.js';
import { ITEMS_CSV_HEADER, csvFileName } from '../src/logic/csv.js';
import { ORDERS_CSV_HEADER, ordersCsvRow, CONTRACTS_CSV_HEADER, contractsCsvRow, JOBS_CSV_HEADER, jobsCsvRow, JOURNAL_CSV_HEADER, journalCsvRow, TRANSACTIONS_CSV_HEADER, transactionsCsvRow } from '../src/logic/business-csv.js';

const board = loadBoard('data');
const frame = (cap: string): Frame => frameByCaption(board, cap);
const one = (f: Frame, cls: string): BNode => { const n = findAll(f.root, cls); assert.equal(n.length, 1, `${f.caption}: one .${cls}`); return n[0]!; };
const exportBtnOf = (f: Frame): BNode => findAll(one(f, 'as-tools'), 'as-btn').find((b) => textsOf(b).includes('Export'))!;
/** The menu's attributes that matter besides role and aria-*: its place, the roving tab stop and the button type. */
const MENU_OPTS: ShapeOpts = { attrNames: /^(role|aria-.*|style|tabindex|type)$/ };
const LINE_OPTS: ShapeOpts = { attrNames: /^(role|aria-.*|data-tone|type|href)$/ };
const same = (want: BNode, got: FakeNode, o: ShapeOpts, what: string): void => {
  const d = diffShapes(shapeOfBoard(want, o), shapeOfFake(got, o));
  assert.deepEqual(d, [], `${what}:\n${d.join('\n')}`);
  assert.deepEqual(textsOf(got), textsOf(want), `${what}: texts`);
};

function menuOn(selected: number) {
  const dom = makeDom();
  const shell = createShell(dom.doc, { clock: { setTimeout: () => 0, clearTimeout: () => undefined } });
  dom.root.appendChild(shell.root);
  const picks: string[] = [];
  const menu = openExportMenu(dom.doc, { host: shell.root, before: shell.announcer.region, button: shell.exportBtn, canView: true, selected, onPick: (p) => picks.push(p) });
  return { dom, shell, menu, picks };
}

// ---- 1.1 · S43 Export · menu with 3 rows selected ------------------------------------------------------------------------------
test('1.1: the Export menu with rows selected: three entries, Selected rows focused, Export expanded', () => {
  const f = frame('1.1 ·');
  const { dom, shell, menu } = menuOn(3);
  same(one(f, 'as-menu'), menu.node, MENU_OPTS, '1.1 menu');
  assert.equal(EXPORT_MENU_STYLE, one(f, 'as-menu').attrs.style);
  assert.equal(dom.doc.activeElement?.textContent, S43.selectedRows, 'the focus is on Selected rows (bd-focus)');
  assert.equal(textsOf(one(f, 'as-menu').kids.find((k) => (k.attrs.class ?? '').includes('bd-focus'))!).join(''), S43.selectedRows);
  same(exportBtnOf(f), shell.exportBtn, { attrNames: /^(role|aria-.*|type)$/ }, '1.1 Export button');
  assert.equal(menu.node.parentNode, shell.root, 'the menu sits in the shell root, as the More menu');
});

test('1.1: Up, Down, Home, End rove the entries; a pick closes the menu without moving the focus; Esc is the page\'s (close returns the focus to Export)', () => {
  const { dom, shell, menu, picks } = menuOn(3);
  const items = byClass(menu.node, 'as-mi');
  menu.node.fire('keydown', { key: 'ArrowDown', target: dom.doc.activeElement } as never);
  assert.equal(dom.doc.activeElement, items[2]);
  assert.deepEqual(items.map((i) => i.getAttribute('tabindex')), ['-1', '-1', '0']);
  menu.node.fire('keydown', { key: 'ArrowDown', target: dom.doc.activeElement } as never);
  assert.equal(dom.doc.activeElement, items[0], 'Down wraps');
  menu.node.fire('keydown', { key: 'End', target: dom.doc.activeElement } as never);
  assert.equal(dom.doc.activeElement, items[2]);
  items[1]!.click();
  assert.deepEqual(picks, ['selected']);
  assert.equal(menu.isOpen, false);
  assert.equal(byClass(shell.root, 'as-menu').length, 0);
  assert.equal(shell.exportBtn.getAttribute('aria-expanded'), 'false');
  const again = openExportMenu(dom.doc, { host: shell.root, before: shell.announcer.region, button: shell.exportBtn, canView: true, selected: 1, onPick: () => undefined });
  again.close();
  assert.equal(dom.doc.activeElement, shell.exportBtn);
});

// ---- 1.2 · S43 Export · menu with no selection -----------------------------------------------------------------------------------
test('1.2: with no selection the selection entries are aria-disabled, do nothing, and are skipped by the arrows; This view has the focus', () => {
  const f = frame('1.2 ·');
  const { dom, shell, menu, picks } = menuOn(0);
  same(one(f, 'as-menu'), menu.node, MENU_OPTS, '1.2 menu');
  same(exportBtnOf(f), shell.exportBtn, { attrNames: /^(role|aria-.*|type)$/ }, '1.2 Export button');
  const items = byClass(menu.node, 'as-mi');
  assert.equal(dom.doc.activeElement, items[0]);
  items[1]!.click(); items[2]!.click();
  assert.deepEqual(picks, []);
  assert.equal(menu.isOpen, true);
  menu.node.fire('keydown', { key: 'ArrowDown', target: items[0] } as never);
  assert.equal(dom.doc.activeElement, items[0], 'the only enabled entry keeps the focus');
});

// ---- 1.3 · S43 Export · saving ---------------------------------------------------------------------------------------------------
test('1.3: the progress line `Saving 31,000 of 84,212 rows…` with Cancel; the count changes in place', () => {
  const f = frame('1.3 ·');
  const want = findAll(one(f, 'as-status'), 'as-sline')[2]!;
  const dom = makeDom();
  let cancels = 0;
  const p = progressLine(dom.doc, 0, 84212, () => { cancels++; });
  p.update(31000, 84212);
  same(want, p.line, LINE_OPTS, '1.3 progress');
  p.cancel.click();
  assert.equal(cancels, 1);
  assert.equal(exportBtnOf(f).attrs['aria-expanded'], 'false', 'the menu is closed while saving');
});

// ---- 1.4 · S43 Export · the result lines -----------------------------------------------------------------------------------------
test('1.4: the seven lines: the five export results and the two copy results are the status line (8.2 commas)', () => {
  const f = frame('1.4 ·');
  const wants = findAll(f.root, 'as-status').map((s) => findAll(s, 'as-sline')[0]!);
  const lines: ExportLine[] = [
    { kind: 'saved', rows: 84212 }, { kind: 'cancelled' }, { kind: 'failed', reason: 'disk' }, { kind: 'failed', reason: 'write' }, { kind: 'failed', reason: 'size' },
    { kind: 'copied', rows: 3 }, { kind: 'too-many' },
  ];
  assert.equal(wants.length, lines.length);
  const dom = makeDom();
  lines.forEach((l, i) => same(wants[i]!, resultLine(dom.doc, l), LINE_OPTS, `1.4 line ${i + 1}`));
  // the same words as Ctrl+C says them (list-copy.ts, the business tables)
  assert.equal(textsOf(wants[5]!).join(''), LIST_TEXT.copied(3));
  assert.equal(textsOf(wants[6]!).join(''), LIST_TEXT.tooManyToCopy);
  assert.equal(resultLine(dom.doc, { kind: 'copied', rows: 84212 }).textContent, 'Copied 84,212 rows.', 'a row count has the thousands separator (8.2)');
  assert.equal(LIST_TEXT.copied(1), 'Copied 1 row.');
  assert.equal(csvFileName('items', Date.parse('2026-11-03T12:00:00Z'), 'utc', 'UTC'), 'assets-items-2026-11-03.csv', 'the file name of the board');
});

// ---- wiring through the page (S43 on the Items list) ------------------------------------------------------------------------------
/**
 * A FakeWorker that can hold the queries it is sent (answered on `release`, after any later message: an order the real Worker, which answers in order,
 * never produces), answer every `export-rows` with an `error` of the request's gen and `exportError`'s code instead of the rows (`internal`: an engine
 * fault in the export; another code: a failure of the list under that gen while the export waits), run the last query again under its gen in the other
 * order just before the next `export-rows` (as a load-end does; the same length, a new version), or run it again now (`rerun`, as a load-end does).
 */
class ScriptedWorker extends FakeWorker {
  holdQueries = false;
  failExports = false;
  exportError = 'internal';
  rerunOnExport = false;
  private held: unknown[] = [];
  private last: Record<string, unknown> | null = null;
  override postMessage(m: unknown): void {
    const t = (m as { type?: string }).type;
    if (t === 'query' && this.holdQueries) { this.held.push(m); return; }
    if (t === 'query') this.last = m as Record<string, unknown>;
    if (t === 'export-rows' && this.rerunOnExport && this.last) {
      this.rerunOnExport = false;
      super.postMessage({ ...this.last, sort: [{ col: 'itemId', dir: 'desc' }] });
    }
    if (t === 'export-rows' && this.failExports) {
      const gen = (m as { gen: number }).gen;
      queueMicrotask(() => this.onmessage?.({ data: { type: 'error', gen, code: this.exportError } }));
      return;
    }
    super.postMessage(m);
  }
  release(): void { this.holdQueries = false; for (const m of this.held.splice(0)) super.postMessage(m); }
  rerun(): void { if (this.last) super.postMessage({ ...this.last }); }
}

async function rig(worker: () => FakeWorker = () => new FakeWorker()) {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false, timeBasis: 'utc' } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: worker } });
  for (let t = 0; t < 120_000; t += 1000) await h.clock.advance(1000);
  return { h, dom, app };
}
const key = (dom: ReturnType<typeof makeDom>, k: string, ctrl = false): void => {
  for (const f of dom.doc.listeners.get('keydown') ?? []) f({ key: k, ctrlKey: ctrl, target: dom.doc.activeElement, defaultPrevented: false, preventDefault() {} } as never);
};
const exportBtn = (root: FakeNode): FakeNode => byClass(root, 'as-btn').find((b) => textsOf(b).includes('Export'))!;
const statusTexts = (root: FakeNode): string[] => textsOf(byClass(root, 'as-status')[0]!);
const menuItem = (root: FakeNode, text: string): FakeNode => byClass(byClass(root, 'as-menu')[0]!, 'as-mi').find((b) => b.textContent.startsWith(text))!;
const settle = async (h: Awaited<ReturnType<typeof rig>>['h']): Promise<void> => { for (let i = 0; i < 20; i++) await h.clock.advance(100); };
const countOf = (root: FakeNode): number => Number((byClass(root, 'as-count')[0]!.textContent.match(/[\d,]+/)?.[0] ?? '0').replace(/,/g, ''));
/** A click on the sort button of the Items grid's column `name`: the page sends a new query. */
const sortBy = (root: FakeNode, name: string): void => {
  const head = byClass(root, 'as-cell').find((c) => c.getAttribute('role') === 'columnheader' && c.textContent.startsWith(name))!;
  byClass(head, 'as-hc')[0]!.click();
};
const lastLine = (root: FakeNode): FakeNode => byClass(root, 'as-status')[0]!.childNodes.at(-1)!;

test('wiring: Ctrl+E opens the Export menu (1.2 with no selection), Ctrl+E again or Esc closes it and the focus returns to Export', async () => {
  const { dom, app } = await rig();
  key(dom, 'e', true);
  const menu = byClass(dom.root, 'as-menu');
  assert.equal(menu.length, 1);
  same(one(frame('1.2 ·'), 'as-menu'), menu[0]!, MENU_OPTS, 'Ctrl+E menu');
  assert.equal(exportBtn(dom.root).getAttribute('aria-expanded'), 'true');
  key(dom, 'Escape');
  assert.equal(byClass(dom.root, 'as-menu').length, 0);
  assert.equal(dom.doc.activeElement, exportBtn(dom.root));
  assert.equal(exportBtn(dom.root).getAttribute('aria-expanded'), 'false');
  exportBtn(dom.root).click();
  assert.equal(byClass(dom.root, 'as-menu').length, 1, 'the button opens it too');
  key(dom, 'e', true);
  assert.equal(byClass(dom.root, 'as-menu').length, 0, 'a second Ctrl+E closes it');
  app.stop();
});

test('wiring: This view as CSV writes the Items list (header + every row), then `Saved n rows.` is the export line', async () => {
  const { h, dom, app } = await rig();
  const count = Number((byClass(dom.root, 'as-count')[0]!.textContent.match(/[\d,]+/)?.[0] ?? '0').replace(/,/g, ''));
  assert.ok(count > 0, 'the list has rows');
  key(dom, 'e', true);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  assert.equal(byClass(dom.root, 'as-menu').length, 0);
  await settle(h);
  assert.equal(h.files.files.length, 1);
  const file = h.files.files[0]!;
  assert.match(file.name, /^assets-items-\d{4}-\d\d-\d\d\.csv$/);
  const lines = file.text().split('\n').filter((l) => l !== '');
  assert.equal(lines[0], ITEMS_CSV_HEADER.join(','));
  assert.equal(lines.length, count + 1);
  assert.equal(statusTexts(dom.root).at(-1), S43.saved(count));
  app.stop();
});

test('wiring polish: `Saved n rows.` is a transient overlay: it leaves by itself after a few seconds and never takes a line of the layout', async () => {
  const { h, dom, app } = await rig();
  const count = countOf(dom.root);
  key(dom, 'e', true);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  const line = lastLine(dom.root);
  assert.equal(line.textContent, S43.saved(count));
  assert.equal(line.getAttribute('data-x'), 'overlay', 'drawn over the status block (position: absolute in the CSS), not in its flow');
  const before = statusTexts(dom.root).length;
  await h.clock.advance(1_000);
  assert.equal(statusTexts(dom.root).at(-1), S43.saved(count), 'still there a second later');
  await h.clock.advance(6_000);
  assert.ok(!statusTexts(dom.root).includes(S43.saved(count)), 'gone after 7 s in all');
  assert.equal(statusTexts(dom.root).length, before - 1);
  // a failure stays until the next export: the user has to read it
  key(dom, 'e', true);
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  await h.clock.advance(30_000);
  assert.equal(lastLine(dom.root).textContent, S43.failed('write'));
  assert.notEqual(lastLine(dom.root).getAttribute('data-x'), 'overlay', 'a failure stays and is in the flow of the status block');
  app.stop();
});

test('wiring: Ctrl+A, then Selected rows as CSV (1.1 focus) writes the selection; Cancel during the save aborts it with no file', async () => {
  const { h, dom, app } = await rig();
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'a', ctrlKey: true } as never);
  key(dom, 'e', true);
  assert.equal(dom.doc.activeElement?.textContent, S43.selectedRows, 'the selection entry has the focus');
  assert.equal(menuItem(dom.root, S43.selectedRows).getAttribute('aria-disabled'), null);
  h.files.gesture();
  const release = h.files.stall();
  menuItem(dom.root, S43.selectedRows).click();
  await settle(h);
  const progress = byClass(dom.root, 'as-status')[0]!.childNodes.at(-1)!;
  assert.match(progress.textContent, /^Saving \d[\d,]* of \d[\d,]* rows…Cancel$/);
  const cancel = byClass(progress, 'as-btn')[0]!;
  assert.equal(dom.doc.activeElement, cancel, 'Cancel has the focus while saving');
  cancel.click();
  release();
  await settle(h);
  assert.equal(h.files.files.length, 0);
  assert.equal(h.files.streamOpen, false);
  assert.equal(statusTexts(dom.root).at(-1), S43.cancelled);
  assert.equal(dom.doc.activeElement, exportBtn(dom.root), 'the focus goes back to Export');
  app.stop();
});

test('wiring P5: an export with no user gesture shows `Export failed: the file could not be written.` and writes no file', async () => {
  const { h, dom, app } = await rig();
  key(dom, 'e', true);
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  assert.equal(h.files.files.length, 0);
  assert.equal(h.files.dialogs.length, 0);
  const last = byClass(dom.root, 'as-status')[0]!.childNodes.at(-1)!;
  assert.equal(last.getAttribute('data-tone'), 'bad');
  assert.equal(last.textContent, S43.failed('write'));
  app.stop();
});

test('wiring: a sort sent before the menu opened fails This view (`write`, no file); a result between open and pick fails Selected rows at once and This view writes the new list', async () => {
  const { h, dom, app } = await rig();
  // The sort, the menu and the pick before the Worker's result: the menu named the list on screen, the Worker now holds the sorted one.
  sortBy(dom.root, 'Quantity');
  key(dom, 'e', true);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  assert.equal(h.files.files.length, 0, 'no file of another list');
  assert.equal(h.files.streamOpen, false);
  assert.equal(lastLine(dom.root).getAttribute('data-tone'), 'bad');
  assert.equal(lastLine(dom.root).textContent, S43.failed('write'));
  // Ctrl+A and the menu, then a sort's result lands (it clears the selection), then Selected rows: no dialog, no file, the failure.
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'a', ctrlKey: true } as never);
  key(dom, 'e', true);
  assert.equal(menuItem(dom.root, S43.selectedRows).getAttribute('aria-disabled'), null);
  sortBy(dom.root, 'Quantity');
  await settle(h);
  const dialogs = h.files.dialogs.length;
  h.files.gesture();
  menuItem(dom.root, S43.selectedRows).click();
  await settle(h);
  assert.equal(h.files.dialogs.length, dialogs, 'no save dialog for a selection of an old list');
  assert.equal(h.files.files.length, 0);
  assert.equal(lastLine(dom.root).textContent, S43.failed('write'));
  // This view is the list on screen at the pick: a result between open and pick of the current query is that list, written whole.
  const count = countOf(dom.root);
  key(dom, 'e', true);
  sortBy(dom.root, 'Quantity');
  await settle(h);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  assert.equal(h.files.dialogs.length, dialogs + 1);
  assert.equal(h.files.files.length, 1);
  assert.equal(h.files.files[0]!.text().split('\n').filter((l) => l !== '').length, count + 1);
  assert.equal(lastLine(dom.root).textContent, S43.saved(count));
  app.stop();
});

test('wiring: a load-end runs the query again (same gen) between open and pick: This view writes the list shown; Selected rows fails at once', async () => {
  const w = new ScriptedWorker();
  const { h, dom, app } = await rig(() => w);
  const count = countOf(dom.root);
  key(dom, 'e', true);
  w.rerun();
  await settle(h);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  assert.equal(h.files.files.length, 1, 'This view: no reason to fail, the list on screen is written');
  assert.equal(h.files.files[0]!.text().split('\n').filter((l) => l !== '').length, count + 1);
  assert.equal(lastLine(dom.root).textContent, S43.saved(count));
  // the re-run cleared the selection the menu named: nothing to write, no dialog
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'a', ctrlKey: true } as never);
  key(dom, 'e', true);
  w.rerun();
  await settle(h);
  const dialogs = h.files.dialogs.length;
  h.files.gesture();
  menuItem(dom.root, S43.selectedRows).click();
  await settle(h);
  assert.equal(h.files.dialogs.length, dialogs);
  assert.equal(h.files.files.length, 1);
  assert.equal(lastLine(dom.root).textContent, S43.failed('write'));
  app.stop();
});

test('wiring: the list run again under the same gen during the export (a load-end, the same length) fails it; no file mixes lists', async () => {
  const w = new ScriptedWorker();
  const { h, dom, app } = await rig(() => w);
  w.rerunOnExport = true;
  key(dom, 'e', true);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  assert.equal(w.rerunOnExport, false, 'the Worker ran the query again before the first window');
  assert.equal(h.files.files.length, 0);
  assert.equal(h.files.streamOpen, false);
  assert.equal(lastLine(dom.root).textContent, S43.failed('write'));
  app.stop();
});

test('wiring (out of order, holdQueries): an export answered before a sort the page sent earlier writes the rows shown (the menu names the last result)', async () => {
  const w = new ScriptedWorker();
  const { h, dom, app } = await rig(() => w);
  const count = countOf(dom.root);
  assert.ok(count > 0);
  w.holdQueries = true;
  sortBy(dom.root, 'Quantity');
  key(dom, 'e', true);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  assert.equal(h.files.files.length, 1, 'the list of the last result, as the grid shows it');
  assert.equal(h.files.files[0]!.text().split('\n').filter((l) => l !== '').length, count + 1);
  assert.equal(statusTexts(dom.root).at(-1), S43.saved(count));
  w.release();
  await settle(h);
  app.stop();
});

test('wiring: with a sort the Worker has not answered, the real Worker answers it first: This view gets no rows of its gen and fails `write` after the dialog', async () => {
  const { h, dom, app } = await rig();
  sortBy(dom.root, 'Quantity');
  key(dom, 'e', true);
  const dialogs = h.files.dialogs.length;
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  assert.equal(h.files.dialogs.length, dialogs + 1, 'the save dialog opened at the pick');
  assert.equal(h.files.files.length, 0, 'the export-rows of the older gen answered count 0: no file');
  assert.equal(h.files.streamOpen, false);
  assert.equal(lastLine(dom.root).textContent, S43.failed('write'));
  app.stop();
});

test('wiring: an error of another kind under the export\'s gen fails the export and still shows the list\'s error block', async () => {
  const w = new ScriptedWorker();
  const { h, dom, app } = await rig(() => w);
  w.failExports = true;
  w.exportError = ERR_BAD_PACK;
  key(dom, 'e', true);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h);
  assert.equal(h.files.files.length, 0);
  assert.equal(h.files.streamOpen, false);
  assert.equal(lastLine(dom.root).textContent, S43.failed('write'));
  assert.ok(textsOf(dom.root).includes(LIST_TEXT.errorTitle), 'the list shows its error block');
  app.stop();
});

test('wiring: a Worker error for an export window fails the export at once and leaves the list as it is', async () => {
  const w = new ScriptedWorker();
  const { h, dom, app } = await rig(() => w);
  const grid = byClass(dom.root, 'as-grid')[0]!;
  w.failExports = true;
  key(dom, 'e', true);
  h.files.gesture();
  menuItem(dom.root, S43.thisView).click();
  await settle(h); // 2 s: far less than the 30 s an unanswered window waits
  assert.equal(h.files.files.length, 0);
  assert.equal(h.files.streamOpen, false);
  assert.equal(lastLine(dom.root).textContent, S43.failed('write'));
  assert.equal(byClass(dom.root, 'as-grid')[0], grid, 'the grid stays (no error block)');
  assert.ok(countOf(dom.root) > 0);
  app.stop();
});

/** Runs `f` with a clipboard that keeps what is written (`ok`) or refuses it; the global navigator is put back after. */
async function withClipboard(ok: boolean, f: (written: string[]) => Promise<void>): Promise<void> {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const written: string[] = [];
  const writeText = async (t: string): Promise<void> => { if (!ok) throw new Error('refused'); written.push(t); };
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText } }, configurable: true, writable: true });
  try { await f(written); } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete (globalThis as { navigator?: unknown }).navigator; }
}
const polite = (root: FakeNode): string => (byClass(root, 'as-sr').find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();

test('wiring 1.4: Copy selected rows draws `Copied n rows.` as the export line (the status line is read, not announced twice); a refused copy is announced only', async () => {
  const { h, dom, app } = await rig();
  const count = countOf(dom.root);
  const want = findAll(frame('1.4 ·').root, 'as-status').map((s) => findAll(s, 'as-sline')[0]!)[5]!;
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'a', ctrlKey: true } as never);
  await withClipboard(true, async (written) => {
    key(dom, 'e', true);
    menuItem(dom.root, S43.copyRows).click();
    await settle(h);
    assert.equal(written.length, 1);
    assert.equal(written[0]!.split('\n').length, count);
    const d = diffShapes(shapeOfBoard(want, LINE_OPTS), shapeOfFake(lastLine(dom.root), LINE_OPTS));
    assert.deepEqual(d, [], `the copy line:\n${d.join('\n')}`);
    assert.equal(lastLine(dom.root).textContent, LIST_TEXT.copied(count));
    assert.ok(!polite(dom.root).includes('Copied'), 'the line is in the status (role=status), not announced a second time');
  });
  await withClipboard(false, async () => {
    key(dom, 'e', true);
    menuItem(dom.root, S43.copyRows).click();
    await settle(h);
    assert.ok(polite(dom.root).includes(LIST_TEXT.copyFailed), 'a refused copy is announced');
    assert.notEqual(lastLine(dom.root).textContent, LIST_TEXT.copyFailed, '1.4 has no line for it');
  });
  app.stop();
});

test('wiring: a copy that ends while an export saves is announced; the progress line with Cancel stays', async () => {
  const { h, dom, app } = await rig();
  const count = countOf(dom.root);
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'a', ctrlKey: true } as never);
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let land!: () => void;
  const writeText = (): Promise<void> => new Promise((r) => { land = r; });
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText } }, configurable: true, writable: true });
  try {
    key(dom, 'e', true);
    menuItem(dom.root, S43.copyRows).click();
    await settle(h); // the rows came; the clipboard has not answered yet
    key(dom, 'e', true);
    h.files.gesture();
    const release = h.files.stall();
    menuItem(dom.root, S43.thisView).click();
    await settle(h);
    land();
    await settle(h);
    assert.match(lastLine(dom.root).textContent, /^Saving .*Cancel$/, 'the progress line stays');
    assert.ok(polite(dom.root).includes(LIST_TEXT.copied(count)));
    release();
    await settle(h);
  } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete (globalThis as { navigator?: unknown }).navigator; }
  app.stop();
});

test('copy (list-copy): too many rows hands the `too-many` line to the menu; a copy with no line to hand says its words', async () => {
  const said: string[] = [], got: CopyLine[] = [];
  const copier = createCopier({
    clock: { setTimeout: () => 0, clearTimeout: () => undefined }, requestWindow: () => undefined, gen: () => 1, resultCount: () => 60_000,
    selectedCount: () => 60_000, columns: () => [], say: (t) => said.push(t), isDead: () => false,
  });
  await copier.copyRanges([[0, 49_999]], (l) => got.push(l));
  assert.deepEqual(got, [{ kind: 'too-many' }]);
  assert.deepEqual(said, []);
  await copier.copyRanges([[0, 49_999]]);
  assert.deepEqual(said, [LIST_TEXT.tooManyToCopy]);
});

test('wiring: the Worth tab offers nothing to export (every entry disabled)', async () => {
  const { dom, app } = await rig();
  const worth = elements(dom.root).find((e) => e.getAttribute('role') === 'tab' && e.textContent.includes('Worth'))!;
  worth.click();
  key(dom, 'e', true);
  assert.deepEqual(byClass(byClass(dom.root, 'as-menu')[0]!, 'as-mi').map((b) => b.getAttribute('aria-disabled')), ['true', 'true', 'true']);
  app.stop();
});

// ---- the business CSVs (snake case after the board columns, ids added) ------------------------------------------------------------
test('business CSVs: headers and raw cells', () => {
  assert.equal(ORDERS_CSV_HEADER.join(','), 'item,kind,price,remaining,of,place,region,issued,expires,owner,escrow,state,order_id');
  assert.equal(JOBS_CSV_HEADER.join(','), 'activity,blueprint,product,runs,place,status,ends,owner,job_id');
  assert.equal(JOURNAL_CSV_HEADER.join(','), 'time,character,type,amount,balance,description,reason,journal_id');
  assert.equal(TRANSACTIONS_CSV_HEADER.join(','), 'time,character,item,quantity,unit_price,total,kind,place,client,transaction_id');
  assert.equal(CONTRACTS_CSV_HEADER.join(','), 'type,status,title,issuer,assignee,price,reward,collateral,volume,issued,expires,from,to,owner,contract_id');
  for (const h of [ORDERS_CSV_HEADER, JOBS_CSV_HEADER, JOURNAL_CSV_HEADER, TRANSACTIONS_CSV_HEADER, CONTRACTS_CSV_HEADER]) assert.ok(h.every((c) => /^[a-z][a-z0-9_]*$/.test(c)), h.join(','));
  const at = Date.parse('2026-11-02T13:20:00Z');
  assert.deepEqual(ordersCsvRow({ id: 7, item: 'Tritanium', buy: true, price: 4.5, remain: 10, total: 20, place: 'Jita', region: 'The Forge', issuedAt: at, expiresAt: null, owner: 'A', state: 'cancelled', ownerSince: null, escrow: 45 }),
    ['Tritanium', 'buy', 4.5, 10, 20, 'Jita', 'The Forge', { utcMs: at }, null, 'A', 45, 'cancelled', 7]);
  assert.deepEqual(jobsCsvRow({ id: 3, activity: 'Manufacturing', blueprint: 'Rifter Blueprint', product: 'Rifter', runs: 2, place: 'Jita', status: 'active', endAt: at, completedAt: null, owner: 'A', ownerSince: null }),
    ['Manufacturing', 'Rifter Blueprint', 'Rifter', 2, 'Jita', 'active', { utcMs: at }, 'A', 3]);
  assert.deepEqual(journalCsvRow({ id: 9, owner: 'A', at, refType: 'bounty_prizes', amount: -5, balance: 100, description: null, reason: 'x' }), [{ utcMs: at }, 'A', 'bounty_prizes', -5, 100, null, 'x', 9]);
  assert.deepEqual(transactionsCsvRow({ id: 11, owner: 'A', at, item: 'Pyerite', quantity: 3, unitPrice: 2.5, buy: false, place: null, client: 'B' }), [{ utcMs: at }, 'A', 'Pyerite', 3, 2.5, 7.5, 'sell', null, 'B', 11]);
  assert.equal(contractsCsvRow({ id: 5, type: 'courier', status: 'outstanding', title: null, issuer: 'A', assignee: null, price: null, reward: 1e6, collateral: 2e6, volume: 300, issuedAt: at, expiresAt: at, from: 'Jita', to: 'Amarr', owner: 'A', ownerSince: null }).length, CONTRACTS_CSV_HEADER.length);
});
