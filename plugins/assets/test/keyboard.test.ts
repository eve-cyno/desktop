// Keyboard paths: every view of the first release is reachable and usable from the keyboard, on the fake DOM with the real components.
//
// Two kinds of check:
//  1. Walk-through: key presses go through a bubbling dispatch (target, its ancestors, then the document, like a browser), and the focus, the ARIA state and the
//     open or closed state are read after each one. The page is booted on the fakes (as test/list-page.test.ts does) so the shell, the grid, the tree, the search box,
//     the dialogs and the details panel are the real ones, wired as in production.
//  2. Audit: every interactive element in the rendered views (button, input, select, link, and the widget roles radio, tab, menuitem, option, combobox) must have an
//     accessible name (aria-label, aria-labelledby, visible text, label text, title or placeholder) and must be reachable: a tab stop, or a member of a roving group
//     (tablist, radiogroup, menu) that the walk-through proves moves with the arrows. An element that is neither is a finding. The findings that exist today are listed
//     in KNOWN_GAPS below, each with the reason; a test fails when the list and the rendered views disagree, in either direction, so a fixed gap must leave the list.
//
// Tab itself is the browser's: the tests check the Tab order (document order of the tab stops) and the Tab traps the dialogs implement. Never pass a FakeNode to
// assert.equal: the checks compare booleans, numbers and strings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { openPlaceName } from '../src/view/placename.js';
import { openSyncDetails } from '../src/view/syncdetails.js';
import { createShell } from '../src/view/shell.js';
import { resolveKey } from '../src/view/keys.js';
import { createIntro, createNoCharacters } from '../src/view/firstrun.js';
import { firstSyncBanner } from '../src/view/status.js';
import { emptyNothing } from '../src/view/empty.js';
import type { StatusInput } from '../src/logic/statusline.js';
import { S06, S13, S37, SHELL } from '../src/strings.js';
import { fakeHost } from './fakes/host.js';
import { FakeClock } from './fakes/clock.js';
import { SCOPE_ASSETS, SCOPE_WALLET } from './fakes/esi.js';
import { makeDom, byClass, elements, type FakeNode, type FakeDocument } from './fakes/dom.js';
import { characterA } from './fixtures/assets.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { T0, pressStart } from './helpers/rig.js';
import { textsOf } from './helpers/boards.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B } from './fixtures/worth.js';
import { openShortcuts } from '../src/view/shortcuts.js';

// ---- the browser's key dispatch -------------------------------------------------------------------------------------------------------
interface KeyInit { ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean }
/** keydown on `target`, bubbling through its ancestors and then the document; stops where a listener calls stopPropagation. */
function press(doc: FakeDocument, target: FakeNode, key: string, mods: KeyInit = {}): { defaultPrevented: boolean } {
  let stopped = false;
  const ev = {
    type: 'keydown', key, target, defaultPrevented: false, ...mods,
    preventDefault() { ev.defaultPrevented = true; },
    stopPropagation() { stopped = true; },
  };
  for (let n: FakeNode | null = target; n && !stopped; n = n.parentNode) for (const f of n.listeners.get('keydown') ?? []) f(ev as never);
  if (!stopped) for (const f of doc.listeners.get('keydown') ?? []) f(ev as never);
  return { defaultPrevented: ev.defaultPrevented };
}
/** The key goes to the element that has the focus. */
const key = (doc: FakeDocument, k: string, mods: KeyInit = {}) => press(doc, doc.activeElement!, k, mods);

// ---- queries ------------------------------------------------------------------------------------------------------------------------
const tag = (n: FakeNode): string => n.tagName.toLowerCase();
const role = (n: FakeNode): string => n.getAttribute('role') ?? '';
const hasClass = (n: FakeNode, c: string): boolean => (n.getAttribute('class') ?? '').split(/\s+/).includes(c);
const active = (doc: FakeDocument): FakeNode => doc.activeElement!;
const isActive = (doc: FakeDocument, n: FakeNode | undefined | null): boolean => !!n && doc.activeElement === n;
const rowOf = (n: FakeNode): FakeNode => n.parentNode!;
const rowIndex = (doc: FakeDocument): number => Number(rowOf(active(doc)).getAttribute('aria-rowindex'));
const colIndex = (doc: FakeDocument): number => Number(active(doc).getAttribute('aria-colindex'));
const tabStopIn = (root: FakeNode): FakeNode | undefined => elements(root).find((n) => n.getAttribute('tabindex') === '0');
const buttonText = (root: FakeNode, text: string): FakeNode => {
  const b = elements(root).find((n) => tag(n) === 'button' && n.textContent.trim() === text);
  assert.ok(b, `button "${text}" exists`);
  return b;
};
const byLabel = (root: FakeNode, label: string): FakeNode => {
  const n = elements(root).find((e) => e.getAttribute('aria-label') === label);
  assert.ok(n, `element labelled "${label}" exists`);
  return n;
};

// ---- the audit ----------------------------------------------------------------------------------------------------------------------
const WIDGET_ROLES = new Set(['radio', 'tab', 'menuitem', 'option', 'combobox', 'switch', 'checkbox', 'button']);
// `grid`: the sort buttons of the header are reached with ArrowUp from the first row ('grid header' test). The row actions of the tree (`.as-ract`) are reached by
// Shift+Enter, `t` and `n` on the row ('tree: row keys' test).
const ROVING_GROUPS = new Set(['tablist', 'radiogroup', 'menu', 'grid']);
const NATIVE = new Set(['button', 'input', 'select', 'textarea']);

const isControl = (n: FakeNode): boolean =>
  (NATIVE.has(tag(n)) || (tag(n) === 'a' && n.hasAttribute('href')) || WIDGET_ROLES.has(role(n))) && !n.hasAttribute('disabled') && !n.hasAttribute('hidden');

/** Text a screen reader reads from the node: text nodes, skipping what is aria-hidden. */
function visibleText(n: FakeNode): string {
  if (n.nodeType === 3) return n.data;
  if (n.getAttribute('aria-hidden') === 'true') return '';
  return n.childNodes.map(visibleText).join('');
}
function nameOf(root: FakeNode, n: FakeNode): string {
  const label = n.getAttribute('aria-label')?.trim();
  if (label) return label;
  const by = n.getAttribute('aria-labelledby');
  if (by) {
    const text = by.split(/\s+/).map((id) => elements(root).find((e) => e.getAttribute('id') === id)).filter(Boolean).map((e) => visibleText(e!)).join(' ').trim();
    if (text) return text;
  }
  const own = visibleText(n).trim();
  if (own) return own;
  if (n.parentNode && tag(n.parentNode) === 'label') { const t = visibleText(n.parentNode).trim(); if (t) return t; }
  const id = n.getAttribute('id');
  const forLabel = id === null ? undefined : elements(root).find((e) => tag(e) === 'label' && e.getAttribute('for') === id);
  if (forLabel) { const t = visibleText(forLabel).trim(); if (t) return t; }
  return (n.getAttribute('title') ?? n.getAttribute('placeholder') ?? '').trim();
}

type Reach = 'tab' | 'roving' | 'none';
function reachOf(n: FakeNode): Reach {
  const ti = n.getAttribute('tabindex');
  if (ti === null || Number(ti) >= 0) return 'tab';
  for (let p = n.parentNode; p; p = p.parentNode) if (ROVING_GROUPS.has(role(p)) || hasClass(p, 'as-ract')) return 'roving';
  return 'none';
}
interface Found { key: string; name: string; reach: Reach }
/** `tag.class` (first class) or `tag[role]`: stable across the test data. */
const keyOf = (n: FakeNode): string => `${tag(n)}${role(n) ? `[${role(n)}]` : ''}${(n.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)[0] ? `.${(n.getAttribute('class') ?? '').split(/\s+/)[0]}` : ''}`;
function audit(root: FakeNode): Found[] {
  return elements(root).filter(isControl).map((n) => ({ key: keyOf(n), name: nameOf(root, n), reach: reachOf(n) }));
}
/** The tab stops in document order: what Tab visits. */
const tabOrder = (root: FakeNode): FakeNode[] => elements(root).filter((n) => (isControl(n) && reachOf(n) === 'tab') || n.getAttribute('tabindex') === '0');

/** Findings of the audit. Each key is a control that no key reaches. */
// Closed since: the sort buttons of the grid header (ArrowUp from the first row, Enter sorts) and the tree row actions (Shift+Enter, `t`, `n`).
const KNOWN_GAPS = {
  grid: [],
  tree: [],
} as const;

function auditView(label: string, root: FakeNode, gaps: readonly string[] = []): Found[] {
  const found = audit(root);
  const nameless = found.filter((f) => f.name === '').map((f) => f.key);
  assert.deepEqual(nameless, [], `${label}: every interactive element has an accessible name`);
  const none = [...new Set(found.filter((f) => f.reach === 'none').map((f) => f.key))].sort();
  assert.deepEqual(none, [...gaps].sort(), `${label}: elements no key reaches (known gaps)`);
  const stops = found.filter((f) => f.reach === 'tab').length, roving = found.filter((f) => f.reach === 'roving').length;
  console.log(`keyboard audit ${label}: ${found.length} interactive elements, ${stops} tab stops, ${roving} in roving groups, ${found.length - stops - roving} unreachable`);
  return found;
}

// ---- the page on the fakes -------------------------------------------------------------------------------------------------------
async function rig(o: { start?: boolean } = {}) {
  const chars = [{ id: 1, name: 'Dask Morrow' }];
  const h = fakeHost({ start: T0, characters: chars, settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS, SCOPE_WALLET], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  if (o.start !== false) await pressStart(h);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => new FakeWorker() } });
  return { h, dom, app, doc: dom.doc, root: dom.root };
}
type Rig = Awaited<ReturnType<typeof rig>>;
const settle = async (r: Pick<Rig, 'h'>, ms = 120_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000); };
/** A page with the list drawn; the grid box gets a height (the fake DOM has none). */
async function listPage() {
  const r = await rig();
  await settle(r);
  const vp = byClass(r.root, 'as-vp')[0]!;
  vp.clientHeight = 600;
  return { ...r, vp };
}
const gridOf = (root: FakeNode): FakeNode => byClass(root, 'as-grid').find((g) => role(g) === 'grid')!;
const countText = (root: FakeNode): string => byClass(root, 'as-count')[0]?.textContent ?? '';
const searchInput = (root: FakeNode): FakeNode => elements(root).find((e) => tag(e) === 'input' && e.getAttribute('type') === 'search')!;
const tabButton = (root: FakeNode, i: number): FakeNode => byClass(root, 'as-tab')[i]!;
const focusGridCell = (r: { doc: FakeDocument; root: FakeNode }): FakeNode => {
  const cell = tabStopIn(gridOf(r.root));
  assert.ok(cell, 'the grid has a tab stop');
  cell.focus();
  return cell;
};

// ---- shell: tabs ----------------------------------------------------------------------------------------------------------------------
test('shell tabs: one tab stop, arrows and Home/End move and select, Ctrl+1/Ctrl+2 switch Items and Tree', async () => {
  const p = await listPage();
  const { doc, root } = p;
  const strip = byClass(root, 'as-tabs')[0]!;
  assert.equal(role(strip), 'tablist');
  const stops = byClass(root, 'as-tab').filter((b) => b.getAttribute('tabindex') === '0');
  assert.equal(stops.length, 1, 'roving tabindex: one tab stop in the strip');
  assert.equal(stops[0]!.getAttribute('aria-selected'), 'true');
  assert.equal(stops[0]!.textContent, 'Items');

  tabButton(root, 0).focus();
  key(doc, 'ArrowDown');
  assert.equal(tabButton(root, 1).getAttribute('aria-selected'), 'true', 'ArrowDown selects Tree');
  assert.equal(isActive(doc, tabButton(root, 1)), true, 'and moves the focus to it');
  assert.equal(byClass(root, 'as-tree').length, 1, 'the tree is in the panel');
  key(doc, 'ArrowUp');
  assert.equal(tabButton(root, 0).getAttribute('aria-selected'), 'true');
  assert.equal(byClass(root, 'as-tree').length, 0);
  key(doc, 'ArrowUp');
  assert.equal(tabButton(root, 9).getAttribute('aria-selected'), 'true', 'ArrowUp wraps to the last tab');
  key(doc, 'Home');
  assert.equal(tabButton(root, 0).getAttribute('aria-selected'), 'true');
  key(doc, 'End');
  assert.equal(tabButton(root, 9).getAttribute('aria-selected'), 'true');
  key(doc, 'Home');

  press(doc, tabButton(root, 0), '2', { ctrlKey: true });
  assert.equal(tabButton(root, 1).getAttribute('aria-selected'), 'true', 'Ctrl+2 is Tree');
  press(doc, tabButton(root, 1), '1', { ctrlKey: true });
  assert.equal(tabButton(root, 0).getAttribute('aria-selected'), 'true', 'Ctrl+1 is Items');
  p.app.stop();
});

// ---- search ---------------------------------------------------------------------------------------------------------------------------
test('search: / and Ctrl+F focus it, typing filters, Escape clears and stays, a second Escape goes to the grid, ArrowDown goes to the grid', async () => {
  const p = await listPage();
  const { doc, root } = p;
  const input = searchInput(root);
  const total = countText(root);
  assert.match(total, /^\d+ items$/);

  const cell = focusGridCell(p);
  assert.equal(press(doc, cell, '/').defaultPrevented, true);
  assert.equal(isActive(doc, input), true, '/ focuses the search box');
  press(doc, input, 'Escape'); // leaves the box (empty): to the grid
  assert.equal(rowOf(active(doc)) !== null && role(gridOf(root)) === 'grid' && gridOf(root).contains(active(doc)), true, 'Esc on an empty box moves to the grid');
  press(doc, active(doc), 'f', { ctrlKey: true });
  assert.equal(isActive(doc, input), true, 'Ctrl+F focuses the search box');

  input.value = 'tritanium';
  input.fire('input');
  await settle(p, 2000);
  assert.match(countText(root), /^\d+ of \d+ items$/, 'typing narrows the list');
  assert.equal(elements(root).some((e) => e.getAttribute('aria-label') === 'Clear search'), true, 'the clear button appears');

  const e1 = key(doc, 'Escape');
  assert.equal(e1.defaultPrevented, true);
  assert.equal(input.value, '', 'first Escape clears');
  assert.equal(isActive(doc, input), true, 'and keeps the focus in the box');
  await settle(p, 2000);
  assert.equal(countText(root), total, 'the list is whole again');
  key(doc, 'Escape');
  assert.equal(gridOf(root).contains(active(doc)), true, 'second Escape moves the focus to the grid');
  assert.equal(active(doc).getAttribute('tabindex'), '0');

  input.focus();
  key(doc, 'ArrowDown');
  assert.equal(gridOf(root).contains(active(doc)), true, 'ArrowDown in the box goes to the grid');
  p.app.stop();
});

// ---- grid and details -----------------------------------------------------------------------------------------------------------------
test('grid: roving tab stop, arrows, Home/End, Ctrl+Home/End, PgUp/PgDn, selection keys', async () => {
  const p = await listPage();
  const { doc, root } = p;
  const grid = gridOf(root);
  const cells = elements(grid).filter((n) => role(n) === 'gridcell');
  assert.equal(cells.filter((c) => c.getAttribute('tabindex') === '0').length, 1, 'exactly one tab stop in the grid cells');
  const rows = Number(grid.getAttribute('aria-rowcount')), cols = Number(grid.getAttribute('aria-colcount'));
  assert.ok(rows > 21 && cols >= 3, `enough data to page (${rows} rows)`);

  focusGridCell(p);
  assert.deepEqual([rowIndex(doc), colIndex(doc)], [2, 1], 'the tab stop is the first cell');
  key(doc, 'ArrowDown');
  assert.equal(rowIndex(doc), 3);
  key(doc, 'ArrowRight');
  assert.equal(colIndex(doc), 2);
  key(doc, 'ArrowLeft');
  assert.equal(colIndex(doc), 1);
  key(doc, 'ArrowUp');
  assert.equal(rowIndex(doc), 2);
  key(doc, 'End');
  assert.equal(colIndex(doc), cols, 'End: last column');
  key(doc, 'Home');
  assert.equal(colIndex(doc), 1, 'Home: first column');
  key(doc, 'PageDown');
  const page = rowIndex(doc) - 2;
  assert.ok(page >= 10, `PageDown moves a page (${page} rows)`);
  key(doc, 'PageUp');
  assert.equal(rowIndex(doc), 2, 'PageUp goes back');
  key(doc, 'End', { ctrlKey: true });
  assert.deepEqual([rowIndex(doc), colIndex(doc)], [rows, cols], 'Ctrl+End: last row, last column');
  key(doc, 'Home', { ctrlKey: true });
  assert.deepEqual([rowIndex(doc), colIndex(doc)], [2, 1], 'Ctrl+Home: first row, first column');
  assert.equal(grid.contains(active(doc)), true);
  assert.equal(grid.getAttribute('aria-multiselectable'), 'true');

  key(doc, ' ');
  assert.equal(rowOf(active(doc)).getAttribute('aria-selected'), 'true', 'Space selects the row');
  assert.match(countText(root), /1 selected/);
  key(doc, 'ArrowDown', { shiftKey: true });
  assert.match(countText(root), /2 selected/, 'Shift+Arrow extends');
  key(doc, 'a', { ctrlKey: true });
  assert.match(countText(root), new RegExp(`${rows - 1} selected`), 'Ctrl+A selects all');
  p.app.stop();
});

test('grid: Enter opens the details panel with the focus inside, Esc closes it and the focus returns to the cell', async () => {
  const p = await listPage();
  const { doc, root } = p;
  focusGridCell(p);
  key(doc, 'ArrowDown');
  const opener = active(doc);
  assert.equal(byClass(root, 'as-detail').length, 0);
  assert.equal(key(doc, 'Enter').defaultPrevented, true);
  await settle(p, 1000);
  const panel = byClass(root, 'as-detail')[0];
  assert.ok(panel, 'the details panel is open');
  assert.equal(panel.contains(active(doc)), true, 'the focus is in the panel');
  assert.equal(panel.getAttribute('aria-label') !== '' && panel.getAttribute('aria-label') !== null, true, 'the panel is named by the item');
  // everything in it can be reached and named
  const found = audit(panel);
  assert.ok(found.length >= 3, 'close and the actions are controls');
  assert.deepEqual(found.filter((f) => f.name === '' || f.reach !== 'tab').map((f) => f.key), []);

  key(doc, 'Escape');
  assert.equal(byClass(root, 'as-detail').length, 0, 'Esc closes the panel');
  assert.equal(isActive(doc, opener), true, 'and the focus is back on the cell that opened it');
  p.app.stop();
});

test('grid header: ArrowUp from the first row reaches the sort buttons, arrows move, Enter sorts and says so, Shift+Enter adds a key, ArrowDown goes back', async () => {
  const p = await listPage();
  const { doc, root } = p;
  const polite = (): string => (elements(root).find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();
  const headCol = (): number => Number(active(doc).parentNode!.getAttribute('aria-colindex'));
  const headerCell = (i: number): FakeNode => byClass(gridOf(root), 'as-cell').filter((c) => role(c) === 'columnheader')[i]!;
  focusGridCell(p);
  key(doc, 'ArrowRight');
  key(doc, 'ArrowRight');
  assert.equal(colIndex(doc), 3);
  assert.equal(key(doc, 'ArrowUp').defaultPrevented, true);
  assert.equal(hasClass(active(doc), 'as-hc'), true, 'ArrowUp on the first row moves to the header');
  assert.equal(headCol(), 3, 'in the same column');
  key(doc, 'ArrowLeft');
  assert.equal(headCol(), 2);
  key(doc, 'Home');
  assert.equal(headCol(), 1);
  key(doc, 'End');
  assert.equal(headCol(), Number(gridOf(root).getAttribute('aria-colcount')), 'End: last column');
  key(doc, 'Home');

  key(doc, 'Enter');
  await settle(p, 1000);
  assert.equal(headerCell(0).getAttribute('aria-sort'), 'ascending', 'Enter sorts by the column (Item, lowest first)');
  assert.equal(hasClass(active(doc), 'as-hc') && headCol() === 1, true, 'and the focus stays on the sort button after the header is drawn again');
  assert.equal(polite(), S06.sorted(S06.columns.name, 'asc'), 'the sort is announced');
  key(doc, ' ');
  await settle(p, 1000);
  assert.equal(headerCell(0).getAttribute('aria-sort'), 'descending', 'Space on the same column flips it');
  key(doc, 'ArrowRight');
  key(doc, 'Enter', { shiftKey: true });
  await settle(p, 1000);
  assert.equal(byClass(gridOf(root), 'as-sk').length > 0, true, 'Shift+Enter adds the column as another sort key');
  assert.equal(headerCell(0).getAttribute('aria-sort'), 'descending', 'the first key stays');

  key(doc, 'ArrowDown');
  assert.equal(role(active(doc)), 'gridcell', 'ArrowDown goes back to the data');
  assert.deepEqual([rowIndex(doc), colIndex(doc)], [2, 2]);
  p.app.stop();
});

/** The result lines floating over the status block (`data-x=overlay`). */
const overlayLines = (root: FakeNode): string[] => elements(root).filter((n) => n.getAttribute('data-x') === 'overlay').map((n) => n.textContent.trim());

test('Ctrl+C: the `Copied n rows.` line does not follow the user to another tab', async () => {
  await withClipboard(async () => {
    const p = await listPage();
    focusGridCell(p);
    key(p.doc, 'c', { ctrlKey: true });
    await settle(p, 1000);
    assert.deepEqual(overlayLines(p.root), ['Copied 1 row.']);
    const tab = byClass(p.root, 'as-tab')[0]!;
    tab.focus();
    press(p.doc, tab, '8', { ctrlKey: true });
    await settle(p, 1000);
    assert.equal(byClass(p.root, 'as-tab')[7]!.getAttribute('aria-selected'), 'true', 'Wallet');
    assert.deepEqual(overlayLines(p.root), [], 'no result line on Wallet');
    p.app.stop();
  });
});

test('Ctrl+C (r2 L-3): the tab changes before the rows arrive: no `Copied n rows.` line appears on the other tab, the copy is announced instead', async () => {
  await withClipboard(async () => {
    const p = await listPage();
    focusGridCell(p);
    key(p.doc, 'c', { ctrlKey: true });
    const tab = byClass(p.root, 'as-tab')[0]!;
    tab.focus();
    press(p.doc, tab, '8', { ctrlKey: true }); // at once, before the copy ends
    await settle(p, 1000);
    assert.equal(byClass(p.root, 'as-tab')[7]!.getAttribute('aria-selected'), 'true', 'Wallet');
    assert.deepEqual(overlayLines(p.root), [], 'no result line on Wallet');
    p.app.stop();
  });
});

test('Ctrl+C (r2 MM3): while an export runs, the copy is announced and the export progress stays on the status block', async () => {
  await withClipboard(async () => {
    const p = await listPage();
    focusGridCell(p);
    key(p.doc, 'e', { ctrlKey: true });
    const menu = byClass(p.root, 'as-menu')[0]!;
    (p.h as unknown as { files: { gesture(): void } }).files.gesture();
    elements(menu).filter((n) => n.getAttribute('role') === 'menuitem')[0]!.fire('click', {} as never); // This view as CSV…: the job is running, nothing has settled yet
    const progress = (): number => elements(p.root).filter((n) => tag(n) === 'button' && n.textContent.trim() === 'Cancel').length;
    assert.equal(progress(), 1, 'the export progress line is on the status block');
    focusGridCell(p);
    key(p.doc, 'c', { ctrlKey: true });
    await Promise.resolve(); await Promise.resolve();
    await new Promise<void>((r) => setImmediate(r));
    const region = (elements(p.root).find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();
    if (overlayLines(p.root).some((l) => l.startsWith('Copied'))) assert.fail('the copy line must not replace the export progress');
    assert.equal(region, 'Copied 1 row.', 'announced instead');
    p.app.stop();
  });
});

test('owner-eye 12: the polite region of the tab that is left is emptied, so a later dump or screen reader does not meet its text on another tab', async () => {
  const p = await listPage();
  const region = (): string => (elements(p.root).find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();
  focusGridCell(p);
  key(p.doc, 'c', { ctrlKey: true }); // no clipboard in this rig: the refusal is announced
  await settle(p, 1000);
  assert.notEqual(region(), '', 'precondition: the region holds the refusal');
  const tab = byClass(p.root, 'as-tab')[0]!;
  tab.focus();
  press(p.doc, tab, '8', { ctrlKey: true });
  await settle(p, 1000);
  assert.equal(byClass(p.root, 'as-tab')[7]!.getAttribute('aria-selected'), 'true');
  assert.equal(region(), '');
  p.app.stop();
});

/** A stand-in for `navigator.clipboard` for the length of `fn`. */
async function withClipboard(fn: (written: string[]) => Promise<void>): Promise<void> {
  const written: string[] = [];
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t: string) => { written.push(t); } } }, configurable: true, writable: true });
  try { await fn(written); } finally { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete (globalThis as { navigator?: unknown }).navigator; }
}

test('grid: Ctrl+C copies the selected rows as tab-separated lines of the rendered cells and says how many', async () => {
  await withClipboard(async (written) => {
    const p = await listPage();
    const { doc, root } = p;
    focusGridCell(p);
    key(doc, ' ');
    key(doc, 'ArrowDown', { shiftKey: true });
    assert.match(countText(root), /2 selected/);
    const shown = byClass(gridOf(root), 'as-row').filter((r) => role(r) === 'row' && r.getAttribute('aria-rowindex') !== '1').slice(0, 2)
      .map((r) => r.childNodes.map((c) => c.textContent).join('\t'));
    assert.equal(key(doc, 'c', { ctrlKey: true }).defaultPrevented, true, 'the grid takes Ctrl+C');
    await settle(p, 1000);
    assert.equal(written.length, 1, 'one write to the clipboard');
    const lines = written[0]!.split('\n');
    assert.equal(lines.length, 2, 'a line per selected row, no header');
    assert.equal(lines.every((l) => l.split('\t').length === Number(gridOf(root).getAttribute('aria-colcount'))), true, 'a field per column');
    assert.deepEqual(lines, shown, 'the same text the cells show');
    // The count is a visible result line, in the overlay of the CSV `Saved` line; the status block is the live region, so it is not announced twice.
    assert.deepEqual(overlayLines(root), ['Copied 2 rows.']);
    assert.equal(elements(root).some((n) => n.getAttribute('aria-live') === 'polite' && n.textContent.trim() === 'Copied 2 rows.'), false);
    // it leaves after 5 s, and with the tab: Wallet shows no copy line
    await settle(p, 6000);
    assert.deepEqual(overlayLines(root), []);
    p.app.stop();
  });
});

test('grid: Ctrl+C with no selection copies the row with the focus', async () => {
  await withClipboard(async (written) => {
    const p = await listPage();
    focusGridCell(p);
    key(p.doc, 'c', { ctrlKey: true });
    await settle(p, 1000);
    assert.equal(written.length, 1);
    assert.equal(written[0]!.split('\n').length, 1);
    assert.deepEqual(overlayLines(p.root), ['Copied 1 row.'], 'the singular');
    p.app.stop();
  });
});

// ---- Ctrl+F and Ctrl+E act on the page behind, so they do nothing under a dialog or a menu --------------------------------------
test('AU-I2 resolveKey: Ctrl+F and Ctrl+E are null while a dialog or a menu is open, and live otherwise', () => {
  const st = (o: { dialogOpen?: boolean; menuOpen?: boolean }) => ({ dialogOpen: false, menuOpen: false, detailOpen: false, searchActive: false, ...o });
  for (const k of ['f', 'e']) {
    assert.equal(resolveKey({ key: k, ctrlKey: true }, st({ dialogOpen: true })), null, `Ctrl+${k} under a dialog`);
    assert.equal(resolveKey({ key: k, ctrlKey: true }, st({ menuOpen: true })), null, `Ctrl+${k} under a menu`);
  }
  assert.deepEqual(resolveKey({ key: 'f', ctrlKey: true }, st({})), { type: 'focus-search' });
  assert.deepEqual(resolveKey({ key: 'e', ctrlKey: true }, st({})), { type: 'export' });
  assert.deepEqual(resolveKey({ key: 'e', ctrlKey: true }, { ...st({ dialogOpen: true }), exportOpen: true }), { type: 'export' }, 'an open Export menu is toggled shut by Ctrl+E');
});

test('AU-I2 page: Ctrl+F with the filter dialog open keeps the focus inside the dialog; Ctrl+E with the More menu open opens no Export menu', async () => {
  const p = await listPage();
  const { doc, root } = p;
  buttonText(root, '+ Filter').click();
  const dlg = byClass(root, 'as-dlg')[0]!;
  assert.equal(dlg.contains(active(doc)), true, 'precondition: the focus is in the dialog');
  key(doc, 'f', { ctrlKey: true });
  assert.equal(dlg.contains(active(doc)), true, 'Ctrl+F leaves the focus in the dialog');
  key(doc, 'Escape');
  assert.equal(byClass(root, 'as-dlg').length, 0);

  const more = buttonText(root, 'More');
  more.focus();
  more.click();
  assert.equal(byClass(root, 'as-menu').length, 1);
  key(doc, 'e', { ctrlKey: true });
  assert.equal(byClass(root, 'as-menu').length, 1, 'no second menu is stacked over the More menu');
});

// ---- the Export menu and the More menu close when the user leaves them -----------------------------------------------------------
/** A pointerdown on `target` as the browser sends it to the capturing listeners of the document. */
const pointerDown = (doc: FakeDocument, target: FakeNode): void => { for (const f of doc.listeners.get('pointerdown') ?? []) f({ type: 'pointerdown', target } as never); };

test('AU-M1 Export menu: Tab, a pointerdown outside and a focusout to an outside element close it; the page is not left in dialogOpen', async () => {
  const p = await listPage();
  const { doc, root, app } = p;
  const open = (): FakeNode => { key(doc, 'e', { ctrlKey: true }); return byClass(root, 'as-menu')[0]!; };
  const exportBtn = buttonText(root, 'Export');

  let menu = open();
  assert.equal(byClass(root, 'as-menu').length, 1);
  key(doc, 'Tab');
  assert.equal(byClass(root, 'as-menu').length, 0, 'Tab closes the Export menu');
  assert.equal(isActive(doc, exportBtn), true, 'and the focus is on the Export button, Tab goes on from there');

  menu = open();
  pointerDown(doc, menu.childNodes[0]!);
  assert.equal(byClass(root, 'as-menu').length, 1, 'a pointerdown inside the menu keeps it');
  pointerDown(doc, exportBtn);
  assert.equal(byClass(root, 'as-menu').length, 1, 'a pointerdown on the Export button is its own toggle');
  pointerDown(doc, gridOf(root));
  assert.equal(byClass(root, 'as-menu').length, 0, 'a pointerdown outside closes it');

  menu = open();
  menu.fire('focusout', { relatedTarget: menu.childNodes[1]! } as never);
  assert.equal(byClass(root, 'as-menu').length, 1, 'a focusout inside the menu keeps it');
  const outside = searchInput(root);
  outside.focus();
  menu.fire('focusout', { relatedTarget: outside } as never);
  assert.equal(byClass(root, 'as-menu').length, 0, 'a focusout to an outside element closes it');
  assert.equal(isActive(doc, outside), true, 'and the focus stays where the user put it');

  void app;
  key(doc, '/');
  assert.equal(isActive(doc, searchInput(root)), true, '/ works again (no stuck dialogOpen)');
});

test('AU-M1 More menu: Tab, a pointerdown outside and a focusout to an outside element close it', async () => {
  const p = await listPage();
  const { doc, root } = p;
  const more = buttonText(root, 'More');
  const open = (): FakeNode => { more.focus(); more.click(); return byClass(root, 'as-menu')[0]!; };

  let menu = open();
  key(doc, 'Tab');
  assert.equal(byClass(root, 'as-menu').length, 0, 'Tab closes the More menu');
  assert.equal(isActive(doc, more), true, 'and the focus is on the More button');
  assert.equal(more.getAttribute('aria-expanded'), 'false');

  menu = open();
  pointerDown(doc, menu.childNodes[0]!);
  assert.equal(byClass(root, 'as-menu').length, 1, 'a pointerdown inside keeps it');
  pointerDown(doc, gridOf(root));
  assert.equal(byClass(root, 'as-menu').length, 0, 'a pointerdown outside closes it');

  menu = open();
  const outside = searchInput(root);
  outside.focus();
  menu.fire('focusout', { relatedTarget: outside } as never);
  assert.equal(byClass(root, 'as-menu').length, 0, 'a focusout to an outside element closes it');
  assert.equal(isActive(doc, outside), true, 'and the focus stays where the user put it');
  key(doc, '1', { ctrlKey: true });
  assert.equal(tabButton(root, 0).getAttribute('aria-selected'), 'true', 'Ctrl+1 works (menu state is clear)');
});

// ---- More menu and column chooser -----------------------------------------------------------------------------------------------------
test('More menu and column chooser: open, toggle, move, Done, focus trap, Esc, focus restore', async () => {
  const p = await listPage();
  const { doc, root } = p;
  const more = buttonText(root, 'More');
  more.focus();
  more.click();
  const menu = byClass(root, 'as-menu')[0]!;
  assert.equal(role(menu), 'menu');
  const items = menu.childNodes;
  assert.equal(isActive(doc, items[0]), true, 'the first item has the focus');
  assert.deepEqual(items.map((i) => i.getAttribute('tabindex')), ['0', '-1', '-1']);
  key(doc, 'ArrowDown');
  assert.equal(isActive(doc, items[1]), true);
  key(doc, 'End');
  assert.equal(isActive(doc, items[2]), true);
  key(doc, 'ArrowDown');
  assert.equal(isActive(doc, items[0]), true, 'wraps');
  key(doc, 'Escape');
  assert.equal(byClass(root, 'as-menu').length, 0, 'Esc closes the menu');
  assert.equal(isActive(doc, more), true, 'and the focus returns to More');

  more.click();
  buttonText(root, SHELL.menu.columns).click();
  const scrim = byClass(root, 'as-scrim')[0]!;
  const dlg = byClass(scrim, 'as-dlg')[0]!;
  assert.equal(role(dlg), 'dialog');
  assert.equal(dlg.getAttribute('aria-modal'), 'true');
  assert.equal(nameOf(root, dlg), S13.title, 'named by its title');
  assert.equal(dlg.contains(active(doc)), true, 'the focus is in the dialog');
  assert.equal(tag(active(doc)), 'input', 'on a checkbox');
  const grid = gridOf(root);
  const headers = (): string[] => byClass(grid, 'as-cell').filter((c) => role(c) === 'columnheader').map((c) => c.textContent.trim());
  const before = headers();

  // toggle: Space on a checkbox is a click in the browser, which flips it and fires change
  const box = active(doc);
  const rowLabel = rowLabelOf(box);
  const wasOn = headers().includes(rowLabel);
  (box as FakeNode & { checked?: boolean }).checked = !((box as FakeNode & { checked?: boolean }).checked ?? false);
  box.fire('change');
  assert.equal(headers().includes(rowLabel), !wasOn, `toggling ${rowLabel} changes the grid header`);
  assert.notDeepEqual(headers(), before);

  // move: the arrow button keeps the focus (on itself, or on its pair at the end)
  const down = elements(byLabel(dlg, rowLabel)).find((b) => b.getAttribute('aria-label') === 'Move down')!;
  down.focus();
  down.click();
  assert.equal(active(doc).getAttribute('aria-label'), 'Move down', 'the focus stays on the Move down button after the move');
  assert.equal(rowLabelOf(active(doc)), rowLabel, 'of the same column');

  // trap
  const stops = elements(dlg).filter((n) => (tag(n) === 'button' || tag(n) === 'input') && !n.hasAttribute('disabled'));
  stops.at(-1)!.focus();
  assert.equal(press(doc, active(doc), 'Tab').defaultPrevented, true);
  assert.equal(isActive(doc, stops[0]), true, 'Tab on the last control goes to the first');
  assert.equal(press(doc, active(doc), 'Tab', { shiftKey: true }).defaultPrevented, true);
  assert.equal(isActive(doc, stops.at(-1)), true, 'Shift+Tab on the first goes to the last');
  assert.equal(stops.at(-1)!.textContent, 'Done');

  // Done restores
  buttonText(dlg, 'Done').click();
  assert.equal(byClass(root, 'as-scrim').length, 0, 'Done closes the dialog');
  assert.equal(isActive(doc, more), true, 'the focus is back on More');

  // Esc closes it too
  more.click();
  buttonText(root, SHELL.menu.columns).click();
  assert.equal(byClass(root, 'as-scrim').length, 1);
  key(doc, 'Escape');
  assert.equal(byClass(root, 'as-scrim').length, 0, 'Esc closes the dialog');
  assert.equal(isActive(doc, more), true);
  p.app.stop();
});
/** The column name of the `.as-colrow` group that holds `control`. */
function rowLabelOf(control: FakeNode): string {
  let n: FakeNode | null = control;
  while (n && !hasClass(n, 'as-colrow')) n = n.parentNode;
  return n?.getAttribute('aria-label') ?? '';
}

// ---- tree -----------------------------------------------------------------------------------------------------------------------------
test('tree: Group by arrows, row keys (arrows, Home/End, Right, Left, Enter, *), and the actions without a key path (finding)', async () => {
  const p = await listPage();
  const { doc, root } = p;
  press(doc, focusGridCell(p), '2', { ctrlKey: true });
  await settle(p, 2000);
  const tree = byClass(root, 'as-tree')[0]!;
  assert.equal(role(tree), 'treegrid');
  const vp = byClass(tree, 'as-vp')[0]!;
  const rowsOf = (): FakeNode[] => byClass(tree, 'as-row');
  assert.ok(rowsOf().length > 0, 'tree rows are drawn');
  const cellStops = elements(tree).filter((n) => role(n) === 'gridcell' && n.getAttribute('tabindex') === '0');
  assert.equal(cellStops.length, 1, 'one tab stop in the tree');

  // Group by: a radio group with a roving stop; arrows switch and move
  const radios = elements(root).filter((n) => role(n) === 'radio');
  assert.deepEqual(radios.map((r) => r.textContent), ['Place', 'Owner']);
  assert.deepEqual(radios.map((r) => r.getAttribute('tabindex')), ['0', '-1']);
  radios[0]!.focus();
  key(doc, 'ArrowRight');
  await settle(p, 1000);
  assert.deepEqual(radios.map((r) => r.getAttribute('aria-checked')), ['false', 'true'], 'ArrowRight picks Owner');
  assert.equal(isActive(doc, radios[1]), true, 'and moves the focus to it');
  key(doc, 'ArrowLeft');
  await settle(p, 1000);
  assert.deepEqual(radios.map((r) => r.getAttribute('aria-checked')), ['true', 'false']);
  assert.equal(vp.childNodes.length > 0, true);

  // rows
  const lv = (n: FakeNode): number => Number(rowOf(n).getAttribute('aria-level'));
  const at = (): number => Number(rowOf(active(doc)).getAttribute('aria-rowindex'));
  tabStopIn(tree)!.focus();
  const first = at();
  key(doc, 'ArrowDown');
  await settle(p, 1000);
  assert.equal(at(), first + 1, 'ArrowDown');
  key(doc, 'ArrowUp');
  await settle(p, 1000);
  assert.equal(at(), first, 'ArrowUp');
  key(doc, 'End');
  await settle(p, 1000);
  const last = at();
  key(doc, 'Home');
  await settle(p, 1000);
  assert.equal(at(), first, 'Home');
  assert.ok(last > first, 'End moves down the list');

  // Right opens a closed folder, then enters it; Left goes to the parent, then closes
  assert.equal(rowOf(active(doc)).getAttribute('aria-expanded'), 'false', 'the first row is a closed folder');
  key(doc, 'ArrowRight');
  await settle(p, 1000);
  assert.equal(rowOf(active(doc)).getAttribute('aria-expanded'), 'true', 'Right opens it');
  assert.equal(at(), first, 'and keeps the focus on it');
  key(doc, 'ArrowRight');
  await settle(p, 1000);
  assert.equal(at(), first + 1, 'Right again goes to the first child');
  assert.equal(lv(active(doc)), 2);
  key(doc, 'ArrowLeft');
  await settle(p, 1000);
  assert.equal(at(), first, 'Left on a child goes to its parent');
  key(doc, 'ArrowLeft');
  await settle(p, 1000);
  assert.equal(rowOf(active(doc)).getAttribute('aria-expanded'), 'false', 'Left on an open folder closes it');
  key(doc, 'Enter');
  await settle(p, 1000);
  assert.equal(rowOf(active(doc)).getAttribute('aria-expanded'), 'true', 'Enter opens');
  key(doc, 'Enter');
  await settle(p, 1000);
  assert.equal(rowOf(active(doc)).getAttribute('aria-expanded'), 'false', 'Enter closes');
  const closedRows = Number(tree.getAttribute('aria-rowcount'));
  key(doc, '*');
  await settle(p, 1000);
  assert.ok(Number(tree.getAttribute('aria-rowcount')) > closedRows, '* opens everything below the folder');

  // Shift+Enter is Show in list; it needs the filters of a later release (a "Container is ..." condition), so the page leaves it unwired and the tab stays
  key(doc, 'Enter', { shiftKey: true });
  await settle(p, 1000);
  assert.equal(tabButton(root, 1).getAttribute('aria-selected'), 'true', 'Show in list does nothing in P1: the page does not pass onShowInList');
  p.app.stop();
});

/** Moves the tree focus down (and opens everything first) until the row with the focus has the action `text`; returns the focused cell. */
async function toRowWith(p: Awaited<ReturnType<typeof listPage>>, tree: FakeNode, text: string): Promise<FakeNode> {
  buttonText(p.root, 'Expand all').click();
  await settle(p, 1000);
  tabStopIn(tree)!.focus();
  key(p.doc, 'Home');
  await settle(p, 1000);
  const has = (): boolean => elements(rowOf(active(p.doc))).some((n) => tag(n) === 'button' && n.textContent.trim() === text);
  for (let i = 0; i < 80 && !has(); i++) { key(p.doc, 'ArrowDown'); await settle(p, 1000); }
  assert.equal(has(), true, `a row with "${text}" is reachable`);
  return active(p.doc);
}

test('tree: row keys n (Name this place) and t (Try again) open the dialog and re-queue the lookup; the dialog saves a place name through the store', async () => {
  const p = await rig();
  // the structure of the fixture answered 403 for this character before: the place is "no access", so it has all three actions
  await p.h.db.write({ statements: [{ sql: "INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (1, 1020000000001, 'forbidden', NULL, NULL, NULL, ?1, ?1)", params: [T0] }] });
  await settle(p);
  const { doc, root } = p;
  const vp = byClass(root, 'as-vp')[0]!;
  vp.clientHeight = 600;
  press(doc, tabButton(root, 0), '2', { ctrlKey: true });
  await settle(p, 2000);
  const tree = byClass(root, 'as-tree')[0]!;

  // Try again (t): the page asks the engine to look the structure up again
  const asked: number[] = [];
  p.app.engine!.tryAgainPlace = async (id: number) => { asked.push(id); };
  await toRowWith({ ...p, vp }, tree, 'Try again');
  const row = active(doc);
  assert.equal(key(doc, 't').defaultPrevented, true);
  assert.deepEqual(asked, [1020000000001]);

  // Name this place (n): the dialog opens with the focus in Name; Save writes place_name and the tree shows the name
  assert.equal(key(doc, 'n').defaultPrevented, true);
  await settle(p, 1000);
  const dlg = byClass(root, 'as-dlg')[0]!;
  assert.equal(role(dlg), 'dialog');
  const [nameBox, systemBox] = elements(dlg).filter((n) => tag(n) === 'input');
  assert.equal(isActive(doc, nameBox), true, 'the focus is in the Name field');
  nameBox!.value = 'Home base';
  systemBox!.value = 'Jita';
  buttonText(dlg, 'Save').click();
  await settle(p, 2000);
  assert.equal(byClass(root, 'as-dlg').length, 0, 'Save closes the dialog');
  const saved = await p.h.db.query({ sql: 'SELECT location_id, name, system_id FROM place_name', params: [] });
  assert.deepEqual(saved.rows.map((r) => [Number(r[0]), String(r[1])]), [[1020000000001, 'Home base']]);
  assert.equal(saved.rows[0]![2] !== null, true, 'Jita resolved to a system id from the universe pack');
  // the place moved to its system (closed): the row with Name this place is the named one, and its label has the name
  const named = await toRowWith({ ...p, vp }, tree, 'Name this place…');
  assert.equal(byClass(rowOf(named), 'as-tname')[0]!.textContent.includes('Home base'), true, 'the tree shows the new name');
  assert.equal(row.getAttribute('tabindex') !== null, true);

  // a named place: Remove name deletes the row
  key(doc, 'n');
  await settle(p, 1000);
  buttonText(byClass(root, 'as-dlg')[0]!, 'Remove name').click();
  await settle(p, 2000);
  assert.equal((await p.h.db.query({ sql: 'SELECT COUNT(*) FROM place_name', params: [] })).rows[0]![0], 0);
  p.app.stop();
});

// ---- the audits of the rendered views -------------------------------------------------------------------------------------------------
test('audit: Items view (shell, search, grid) and the More menu', async () => {
  const p = await listPage();
  const found = auditView('items', p.root, KNOWN_GAPS.grid);
  assert.ok(found.some((f) => f.key === 'input' && f.name === SHELL.searchPlaceholder), 'the search box is named');
  const stops = tabOrder(p.root);
  const names = stops.map((n) => nameOf(p.root, n));
  assert.equal(names.indexOf(SHELL.searchPlaceholder) < names.indexOf(SHELL.syncNow), true, 'Tab order: search before Sync now');
  // Tab order = document order: bar (scope, search, tools), status, then the tab strip, then the grid
  const order = stops.map((n) => (hasClass(n, 'as-tab') ? 'tab' : gridOf(p.root).contains(n) ? 'grid' : tag(n)));
  assert.equal(order.indexOf('tab') < order.indexOf('grid'), true, 'the tab strip comes before the grid');
  assert.equal(order.filter((x) => x === 'tab').length, 1);
  assert.equal(order.filter((x) => x === 'grid').length, 1, 'the grid is one tab stop');
  buttonText(p.root, 'More').click();
  auditView('items + More menu', p.root, KNOWN_GAPS.grid);
  p.app.stop();
});

test('audit: Tree view, and the name of every control in the Group by bar', async () => {
  const p = await listPage();
  press(p.doc, focusGridCell(p), '2', { ctrlKey: true });
  await settle(p, 2000);
  auditView('tree', p.root, KNOWN_GAPS.tree);
  p.app.stop();
});

test('audit: column chooser and details panel', async () => {
  const p = await listPage();
  buttonText(p.root, 'More').click();
  buttonText(p.root, SHELL.menu.columns).click();
  const dlg = byClass(p.root, 'as-dlg')[0]!;
  const found = auditView('columns dialog', dlg);
  assert.equal(found.length, 15 + 30 + 2, 'a checkbox per column but the fixed one, two arrows per column minus the two at the ends, Reset and Done');
  assert.equal(found.some((f) => f.name === 'Move up'), true);
  key(p.doc, 'Escape');
  focusGridCell(p);
  key(p.doc, 'Enter');
  await settle(p, 1000);
  auditView('details panel', byClass(p.root, 'as-detail')[0]!);
  p.app.stop();
});

// ---- place-name dialog and sync details ----------------------------------------------------------------------------------------------
test('place-name dialog: focus in the Name field, Tab trap both ways, Esc closes the suggestions first, then the dialog, and the opener gets the focus back', () => {
  const { doc, root } = makeDom();
  const host = doc.createElement('div'); root.appendChild(host);
  const opener = doc.createElement('button'); opener.textContent = 'Name this place…'; host.appendChild(opener);
  opener.focus();
  const sys = [{ id: 30000142, name: 'Jita', region: 'The Forge' }, { id: 30000144, name: 'Perimeter', region: 'The Forge' }];
  const closed: string[] = [];
  const dlg = openPlaceName(doc, {
    host, label: 'Structure 1020000000001', idPrefix: 'np', removable: true, name: 'Home',
    suggest: (q) => sys.filter((s) => s.name.toLowerCase().startsWith(q.toLowerCase())), resolve: (t) => sys.find((s) => s.name === t)?.id ?? null,
    onSave() {}, onRemove() {}, onClose: () => closed.push('closed'),
  });
  assert.equal(isActive(doc, dlg.nameInput), true, 'the focus is in the Name field');
  assert.equal(nameOf(dlg.root, dlg.root.childNodes[0]!) !== '', true, 'the dialog is named by its title');
  const found = auditView('place-name dialog', dlg.root);
  assert.ok(found.length >= 5, 'Close, Name, System, Remove name, Cancel, Save');

  const stops = tabOrder(dlg.root);
  stops.at(-1)!.focus();
  assert.equal(press(doc, active(doc), 'Tab').defaultPrevented, true);
  assert.equal(isActive(doc, stops[0]), true, 'Tab on the last goes to the first');
  assert.equal(press(doc, active(doc), 'Tab', { shiftKey: true }).defaultPrevented, true);
  assert.equal(isActive(doc, stops.at(-1)), true, 'Shift+Tab on the first goes to the last');

  // suggestions: type, ArrowDown shows the list; Esc closes the list and keeps the dialog
  dlg.systemInput.focus();
  dlg.systemInput.value = 'J';
  dlg.systemInput.fire('input');
  assert.equal(elements(dlg.root).some((n) => role(n) === 'listbox'), true, 'the suggestions are shown');
  assert.equal(elements(dlg.root).filter((n) => role(n) === 'option').every((n) => nameOf(dlg.root, n) !== ''), true, 'options have names');
  key(doc, 'Escape');
  assert.equal(elements(dlg.root).some((n) => role(n) === 'listbox'), false, 'the first Esc closes the suggestions');
  assert.equal(dlg.isOpen, true);
  key(doc, 'Escape');
  assert.equal(dlg.isOpen, false, 'the second closes the dialog');
  assert.deepEqual(closed, ['closed']);
  assert.equal(isActive(doc, opener), true, 'the focus returns to the opener');
});

function syncInput(now: number): StatusInput {
  return { rows: [], price: { fetchedAt: now, nextDueAt: now + 3600_000, errorCode: null }, names: new Map(), now, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null };
}
test('sync details (S37): focus inside, Tab trap both ways, names on every control, Esc closes and restores the focus', () => {
  const { doc } = makeDom();
  const now = Date.UTC(2026, 10, 3, 14, 20);
  const shell = createShell(doc, { clock: new FakeClock(now) });
  const opener = shell.syncBtn;
  opener.focus();
  const d = openSyncDetails(doc, { host: shell.root, before: shell.announcer.region, input: syncInput(now), onTryAgain() {}, onSyncNow() {}, onClose() {} });
  const dlg = byClass(shell.root, 'as-dlg')[0]!;
  assert.equal(dlg.contains(active(doc)), true, 'the focus is in the dialog');
  assert.equal(nameOf(shell.root, dlg), S37.title, 'named by its title');
  auditView('sync details', dlg);
  const stops = tabOrder(dlg);
  assert.ok(stops.length >= 2);
  stops.at(-1)!.focus();
  press(doc, active(doc), 'Tab');
  assert.equal(isActive(doc, stops[0]), true);
  press(doc, active(doc), 'Tab', { shiftKey: true });
  assert.equal(isActive(doc, stops.at(-1)), true);
  // the shell closes it on Esc (main.ts routes the 'dialog' target); here the close button and the API
  stops[0]!.click();
  d.close();
  assert.equal(d.isOpen, false);
  assert.equal(isActive(doc, opener), true, 'the focus returns to the opener');
});

// ---- first run: S01-S05 ---------------------------------------------------------------------------------------------------------------
test('first run: S01 focus on Start and the Tab order, S02 has no control, S03 Open Assets is the only control until it is enabled', async () => {
  const r = await rig({ start: false });
  const { doc, root } = r;
  assert.equal(r.app.screen(), 'intro');
  const start = buttonText(root, 'Start first sync');
  assert.equal(isActive(doc, start), true, 'S01: the focus is on Start');
  const found = auditView('S01', root);
  assert.deepEqual(found.map((f) => f.name), ['Start first sync'], 'Start is the only control and the first Tab stop');
  assert.equal(tabOrder(root)[0] === start, true);

  start.click();
  await r.h.clock.advance(50); // the fake clock settles the whole call chain per step, so a 1 s step would already finish the first character
  assert.equal(r.app.screen(), 'first-sync');
  const open = buttonText(root, 'Open Assets');
  const s03 = auditView('S03', root);
  assert.equal(s03.some((f) => f.name === 'Open Assets'), false, 'Open Assets is disabled at first, so it is not an interactive element yet');
  await settle(r, 120_000);
  assert.equal(open.hasAttribute('disabled'), false, 'Open Assets is enabled after the first character is done');
  assert.equal(tabOrder(root).some((n) => n === open), true, 'and it is a tab stop');
  open.focus();
  open.click();
  assert.equal(r.app.screen(), 'shell');
  r.app.stop();

  const none = makeDom();
  none.root.appendChild(createNoCharacters(none.doc).root);
  assert.deepEqual(auditView('S02', none.root).map((f) => f.name), [], 'S02 is text only: nothing to reach, nothing unnamed');
});

test('first run: S04 banner and S05 empty block', () => {
  const { doc, root } = makeDom();
  const banner = firstSyncBanner(doc, 1, 3, () => {});
  root.appendChild(banner);
  const found = auditView('S04', root);
  assert.deepEqual(found.map((f) => f.name), ['Show progress']);
  assert.equal(found[0]!.reach, 'tab');
  const empty = makeDom();
  empty.root.appendChild(emptyNothing(empty.doc, { who: 'Dask Morrow', due: '14:20' }));
  assert.deepEqual(auditView('S05', empty.root).map((f) => f.name), [], 'S05 is text only');
  const intro = makeDom();
  const view = createIntro(intro.doc, { names: ['A', 'B'], onStart() {} });
  intro.root.appendChild(view.root);
  view.focusStart();
  assert.equal(isActive(intro.doc, view.startBtn), true);
});

// ---- the later views, the shortcuts dialog, the tile and the status item ----------------------------------------------
/** A page with the Worth fixture seeded, on the real shell; the tile and status ports record what the page pushes. */
async function p2Rig() {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  const tiles: { lines?: string[]; severity?: string; badge?: string }[] = [], items: { id: string; text: string; tooltip?: string; command?: string }[] = [];
  (h as { tile?: unknown }).tile = { setSummary: async (p: (typeof tiles)[number]) => { tiles.push(p); } };
  (h as { status?: unknown }).status = { set: async (p: (typeof items)[number]) => { items.push(p); } };
  await openStore(h.db);
  await pressStart(h);
  seedWorth(h.db, worthFixture());
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => new FakeWorker() } });
  const r = { h, dom, app, doc: dom.doc, root: dom.root, tiles, items };
  await settle(r, 10_000);
  return r;
}
const shellTab = async (r: Awaited<ReturnType<typeof p2Rig>>, n: string): Promise<void> => {
  const tab = byClass(r.root, 'as-tab')[0]!;
  tab.focus();
  press(r.doc, tab, n, { ctrlKey: true });
  await settle(r, 3_000);
};

/** Stockpiles is the tenth tab and has no Ctrl digit (strip order): a click opens it. */
const openStockpiles = async (r: Awaited<ReturnType<typeof p2Rig>>): Promise<void> => {
  byClass(r.root, 'as-tab')[9]!.click();
  await settle(r, 3_000);
};

test('A1 (P2): Worth, Orders, Jobs, Wallet and Contracts (Ctrl+3, Ctrl+5, Ctrl+6, Ctrl+8, Ctrl+9) name every control and leave none that no key reaches', async () => {
  const r = await p2Rig();
  for (const [k, label] of [['3', 'Worth'], ['5', 'Orders'], ['6', 'Jobs'], ['8', 'Wallet'], ['9', 'Contracts']] as const) {
    await shellTab(r, k);
    assert.equal(byClass(r.root, 'as-tab')[Number(k) - 1]!.getAttribute('aria-selected'), 'true', `Ctrl+${k} selects ${label}`);
    const found = auditView(`${label} (P2)`, r.root);
    assert.ok(found.length > 0);
  }
  r.app.stop();
});

test('A1 (T7.3): the Stockpiles tab (clicked: the tenth tab has no digit) with the scope button hidden; every control is named and reached by a key; F2 opens the target; leaving brings the scope button back', async () => {
  const r = await p2Rig();
  r.h.db.raw.exec(`INSERT INTO stockpile (id, name, multiplier, near_pct, places, count_jobs, count_sell_orders, count_buy_orders, updated_at) VALUES (1, 'Ratting kit', 1, 80, '[]', 0, 0, 0, 1)`);
  r.h.db.raw.exec('INSERT INTO stockpile_item (stockpile_id, type_id, target) VALUES (1, 34, 5000), (1, 35, 10)');
  const scope = byClass(r.root, 'as-scope')[0]!;
  assert.equal(/visibility:hidden/.test(scope.getAttribute('style') ?? ''), false, 'shown on Items');
  await openStockpiles(r);
  assert.equal(byClass(r.root, 'as-tab')[9]!.getAttribute('aria-selected'), 'true', 'a click selects Stockpiles');
  assert.equal(byClass(r.root, 'as-tab')[9]!.textContent, 'Stockpiles');
  assert.match(scope.getAttribute('style') ?? '', /visibility:hidden/, 'the scope button is invisible on Stockpiles but keeps its slot: the search box does not jump (owner-eye 14)');
  assert.equal(scope.hasAttribute('hidden'), false, 'not display:none');
  assert.equal(byClass(r.root, 'as-split').length, 1, 'the Stockpiles view is in the panel');
  const found = auditView('Stockpiles', byClass(r.root, 'as-split')[0]!);
  assert.ok(found.length > 0);
  const cell = byClass(r.root, 'as-row').find((x) => x.textContent.startsWith('Tritanium'))!.childNodes[1]!;
  cell.click();
  press(r.doc, cell, 'F2');
  const input = byClass(r.root, 'as-cedit')[0]!;
  assert.ok(input, 'F2 opens the target cell');
  assert.equal(isActive(r.doc, input), true);
  press(r.doc, input, 'Escape');
  assert.equal(byClass(r.root, 'as-cedit').length, 0, 'Esc closes it');
  assert.equal(isActive(r.doc, cell), true, 'the focus is back on the cell');
  await shellTab(r, '1');
  assert.equal(/visibility:hidden/.test(scope.getAttribute('style') ?? ''), false, 'the scope button is back on Items');
  assert.equal(byClass(r.root, 'as-split').length, 0);
  r.app.stop();
});

test('review G9 L-5: ? does not open Keyboard shortcuts over the stockpile editor, and the shortcuts dialog does open from the stockpile pane when no dialog is open', async () => {
  const r = await p2Rig();
  await openStockpiles(r);
  await settle(r, 1_000);
  const scrims = (): number => byClass(r.root, 'as-scrim').length;
  const newBtn = byClass(r.root, 'as-btn').find((b) => b.textContent.trim() === '+ New stockpile')!;
  newBtn.click();
  await settle(r, 1_000);
  assert.equal(scrims(), 1, 'the editor is open');
  const cancel = byClass(r.root, 'as-btn').find((b) => b.textContent.trim() === 'Cancel')!;
  cancel.focus();
  press(r.doc, cancel, '?', { shiftKey: true });
  assert.equal(scrims(), 1, 'no second dialog over the editor');
  press(r.doc, cancel, 'Escape');
  assert.equal(scrims(), 0, 'the editor closed');
  press(r.doc, r.doc.activeElement ?? r.root, '?', { shiftKey: true });
  assert.equal(scrims(), 1, 'with no dialog open the shortcuts dialog opens');
  r.app.stop();
});

test('A20 (T5.4): Ctrl+4 opens History; Left and Right move between points and the polite region reads the tooltip; Show as table and Show as chart swap with the focus kept', async () => {
  const r = await p2Rig();
  const ins = r.h.db.raw.prepare(`INSERT OR REPLACE INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk,
    escrow_isk, contracts_isk, items, priced, price_as_of, sell_items, sell_priced, null_lines) VALUES (?, 'char', ?, ?, 'hour', ?, 1000, 0, 0, 0, 10, 10, ?, 0, 0, 0)`);
  for (let k = 1; k <= 30; k++) ins.run(CHAR_A, CHAR_A, T0 - k * 3_600_000, 1_000_000 + k * 1000, T0 - k * 3_600_000);
  await shellTab(r, '4');
  assert.equal(byClass(r.root, 'as-tab')[3]!.textContent, 'History');
  assert.equal(byClass(r.root, 'as-tab')[3]!.getAttribute('aria-selected'), 'true', 'Ctrl+4 is History');
  await settle(r, 3_000);
  assert.equal(byClass(r.root, 'as-hist').length, 1, 'the History view is in the panel');
  const politeText = (): string => (byClass(r.root, 'as-sr').find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();
  const chart = byClass(r.root, 'as-chart')[0]!;
  chart.focus();
  chart.fire('focus', {} as never); // the fake DOM's focus() fires no event
  const tip = (): string => textsOf(byClass(r.root, 'as-ptip')[0]!)[0]!;
  const at = (): string => tip();
  const last = at();
  assert.equal(politeText(), last, 'focus reads the last point');
  press(r.doc, chart, 'ArrowLeft');
  const prev = at();
  assert.notEqual(prev, last, 'Left moves to the previous point');
  assert.equal(politeText(), prev, 'the polite region reads the tooltip');
  press(r.doc, chart, 'ArrowRight');
  assert.equal(at(), last, 'Right moves back');
  assert.equal(politeText(), last);
  const swap = byClass(r.root, 'as-hhead')[0]!.childNodes.find((n: FakeNode) => /^Show as/.test(n.textContent))!;
  swap.focus();
  swap.click();
  assert.equal(swap.textContent, 'Show as chart');
  assert.equal(isActive(r.doc, swap), true, 'the focus stays on the swap button');
  assert.equal(byClass(r.root, 'as-htbl').length, 1, 'the table shows');
  swap.click();
  assert.equal(swap.textContent, 'Show as table');
  assert.equal(isActive(r.doc, swap), true);
  assert.equal(byClass(r.root, 'as-chart')[0], chart, 'the chart element is the same');
  r.app.stop();
});

test('A3: the shortcuts dialog traps Tab on its one control and returns the focus on Esc and on Close', async () => {
  const r = await p2Rig();
  const opener = byClass(r.root, 'as-tab')[0]!;
  opener.focus();
  press(r.doc, opener, '?', { shiftKey: true });
  const dlg = byClass(r.root, 'as-dlg')[0]!;
  assert.ok(dlg, 'the dialog is open');
  assert.equal(role(dlg), 'dialog');
  assert.equal(dlg.getAttribute('aria-modal'), 'true');
  const stops = tabOrder(dlg);
  assert.equal(stops.length, 1, 'one control: Close');
  assert.equal(isActive(r.doc, stops[0]), true, 'the focus starts on Close');
  const tab = key(r.doc, 'Tab');
  assert.equal(tab.defaultPrevented, true, 'Tab stays inside');
  assert.equal(isActive(r.doc, stops[0]), true);
  press(r.doc, stops[0]!, '?', { shiftKey: true });
  assert.equal(byClass(r.root, 'as-dlg').length, 1, 'a second ? does not stack a dialog');
  key(r.doc, 'Escape');
  assert.equal(byClass(r.root, 'as-dlg').length, 0, 'Esc closes it');
  assert.equal(isActive(r.doc, opener), true, 'the focus returns to the opener');
  press(r.doc, opener, '?', { shiftKey: true });
  tabOrder(byClass(r.root, 'as-dlg')[0]!)[0]!.click();
  assert.equal(byClass(r.root, 'as-dlg').length, 0, 'Close closes it');
  assert.equal(isActive(r.doc, opener), true);
  r.app.stop();
});

test('the shortcuts dialog is a standalone view too: one Close control, the list is text', () => {
  const { doc, root } = makeDom();
  const d = openShortcuts(doc, { host: root, before: null as never, onClose() {} });
  assert.deepEqual(auditView('S47', root).map((f) => f.name), ['Close']);
  d.close();
});

test('the tile and the status item get a first update on open, then at most one a minute', async () => {
  const r = await p2Rig();
  assert.ok(r.tiles.length >= 1, 'the tile has a summary');
  assert.ok(r.items.length >= 1 && r.items.at(-1)!.id === 'sync' && r.items.at(-1)!.command === 'sync-now', 'the status item is the Assets item');
  assert.match((r.tiles.at(-1)!.lines ?? []).join('|'), /Synced .* 2 characters/);
  const n = r.tiles.length;
  await settle(r, 50_000);
  assert.ok(r.tiles.length - n <= 1, `no more than one push in 50 s (got ${r.tiles.length - n})`);
  r.app.stop();
});

// The business filter dialogs are inside the main.ts dialog gate, and Esc from outside closes them.
test('review M-2/M-10: with the Orders filter dialog open, ? Ctrl+1 and Ctrl+E open nothing, and Esc from outside closes the dialog', async () => {
  const r = await p2Rig();
  await shellTab(r, '5');
  const scrims = (): number => byClass(r.root, 'as-scrim').length;
  const filterBtn = byClass(r.root, 'as-btn').find((b) => b.textContent.trim() === '+ Filter')!;
  filterBtn.click();
  assert.equal(scrims(), 1, 'the entry dialog is open');
  const tab = byClass(r.root, 'as-tab')[0]!;
  press(r.doc, tab, '?', { shiftKey: true });
  assert.equal(scrims(), 1, 'no shortcuts dialog over it');
  press(r.doc, tab, '1', { ctrlKey: true });
  assert.equal(byClass(r.root, 'as-tab')[4]!.getAttribute('aria-selected'), 'true', 'Ctrl+1 does not switch the tab under the modal');
  press(r.doc, tab, 'e', { ctrlKey: true });
  assert.equal(byClass(r.root, 'as-menu').length, 0, 'no Export menu over it');
  press(r.doc, tab, 'Escape');
  assert.equal(scrims(), 0, 'Esc from outside closes the dialog');
  r.app.stop();
});

// The removal guard's hide re-reads the Stockpiles tab; no other event does it.
test('review M-5: the guard hides a character while Stockpiles is open: Have drops B at once, with no other event', async () => {
  const r = await p2Rig();
  r.h.db.raw.exec(`INSERT INTO stockpile (id, name, multiplier, near_pct, places, count_jobs, count_sell_orders, count_buy_orders, updated_at) VALUES (1, 'Kit', 1, 80, '[]', 0, 0, 0, 1)`);
  r.h.db.raw.exec('INSERT INTO stockpile_item (stockpile_id, type_id, target) VALUES (1, 34, 5000)');
  await openStockpiles(r);
  await settle(r, 3_000);
  const row = (): string => byClass(r.root, 'as-row').find((x) => x.textContent.startsWith('Tritanium'))!.childNodes.map((c) => c.textContent.trim()).join('|');
  assert.match(row(), /1,200/, `A (1,000) and B (200): ${row()}`);
  r.h.characters.set([{ id: CHAR_A, name: 'Aster' }]);
  r.app.engine!.events.emit({ type: 'characters-check', job: { ownerCharId: CHAR_B, kind: 'assets', subjectId: CHAR_B } });
  await settle(r, 3_000);
  assert.doesNotMatch(row(), /1,200/, `B is out of Have: ${row()}`);
  assert.match(row(), /1,000/);
  r.app.stop();
});

// The shell's Esc chain reaches the stockpile dialogs; the focus is outside the dialog (on the tab), as after a click on the scrim.
test('FL-2 M-10: with the stockpile editor open, Esc pressed outside the dialog closes it', async () => {
  const r = await p2Rig();
  await openStockpiles(r);
  await settle(r, 1_000);
  const scrims = (): number => byClass(r.root, 'as-scrim').length;
  byClass(r.root, 'as-btn').find((b) => b.textContent.trim() === '+ New stockpile')!.click();
  await settle(r, 1_000);
  assert.equal(scrims(), 1, 'the editor is open');
  press(r.doc, byClass(r.root, 'as-tab')[0]!, 'Escape');
  assert.equal(scrims(), 0, 'Esc from outside closed the editor');
  r.app.stop();
});
