// The shell on the fake DOM against the layout frames of board-shell (class sets, ids, nesting, role and aria attributes with their values),
// the live-region announcer and the shell part of the keyboard map. The grid, the detail panel, the search box content and the status line
// texts are covered elsewhere: the frames are compared with those parts cut out, and the slots are checked where they sit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type Shape } from './helpers/boards.js';
import { makeDom, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createShell, TAB_IDS, type Shell, type ShellOpts } from '../src/view/shell.js';
import { createAnnouncer } from '../src/view/announce.js';
import { resolveKey, rovingIndex, type KeyState } from '../src/view/keys.js';
import * as T from '../src/strings.js';
import { openShortcuts } from '../src/view/shortcuts.js';
import { tileModel, itemModel, worthOfPoints, type SurfaceInput } from '../src/pages/surface-feed.js';
import type { StatusInput, StatusRow } from '../src/logic/statusline.js';
import type { ValuePointRow } from '../src/store/queries-worth.js';

const board = loadBoard('shell');
const WIDE = 'Items, one row selected and opened';
const MENU = 'More menu open';
const ICONS = 'List: icon tabs';
const SEARCH = 'Search open: the box takes a row of its own';

const hasCls = (s: Shape, c: string) => s.cls.includes(c);
/** Cuts the parts later tasks own: the panel content, the detail aside, the live region (sr: false), the board-only tooltip. */
function cut(s: Shape, o: { sr?: boolean; looseNames?: boolean; clearBtn?: boolean } = {}): Shape {
  const walk = (x: Shape, root: boolean): Shape => {
    let kids = x.kids.map((k) => walk(k, false));
    if (hasCls(x, 'as-main')) kids = [];
    if (hasCls(x, 'as-body')) kids = kids.filter((k) => k.tag !== 'aside');
    if (hasCls(x, 'as-tabs') && kids.length === 10) kids = kids.filter((_, i) => i !== 3 && i !== 6 && i !== 9); // the History, Blueprints and Stockpiles tabs are in no shell frame; board-history and board-business draw their panels
    kids = kids.filter((k) => !(k.tag === 'span' && k.cls.length === 0 && k.attrs.some((a) => a.startsWith('role=')))); // bd-tip (its bd-* class is already dropped)
    if (root && o.sr === false) kids = kids.filter((k) => !hasCls(k, 'as-sr'));
    if (hasCls(x, 'as-search') && o.clearBtn) kids = kids.filter((k) => k.tag !== 'button');
    let attrs = x.attrs;
    // the boards name the panel and the tabs differently from frame to frame; frames other than the wide one are compared on the names they share
    // (attributes are `name=value`: the role keeps its value, the panel's and the tabs' aria-controls go)
    if (o.looseNames && hasCls(x, 'as-main')) attrs = attrs.filter((a) => a.startsWith('role='));
    if (o.looseNames && hasCls(x, 'as-tab')) attrs = attrs.filter((a) => !a.startsWith('aria-controls'));
    return { ...x, kids, attrs };
  };
  return walk(s, true);
}
const boardShape = (cap: string, o: Parameters<typeof cut>[1] = {}, so: Parameters<typeof shapeOfBoard>[1] = {}) => cut(shapeOfBoard(frameByCaption(board, cap).root, so), o);
const fakeShape = (sh: Shell<FakeNode>, o: Parameters<typeof cut>[1] = {}, so: Parameters<typeof shapeOfFake>[1] = {}) => cut(shapeOfFake(sh.root, so), o);

function make(opts: Partial<ShellOpts> = {}) {
  const dom = makeDom();
  const clock = new FakeClock(0);
  const calls: string[] = [];
  const sh = createShell(dom.doc, {
    clock, onTab: (t) => calls.push(`tab:${t}`), onSync: () => calls.push('sync'), onExport: () => calls.push('export'), onScope: () => calls.push('scope'),
    onMore: (i) => calls.push(`more:${i}`), onEscape: (t) => calls.push(`esc:${t}`), onSearchChange: (v) => calls.push(`search:${v}`),
    ...opts,
  });
  sh.setStatus(['Synced at 14:20 · 12 characters · next update about 15:20', 'Prices: ESI average, fetched 12 min ago. Not a sell price.']);
  return { ...dom, clock, calls, sh };
}
const key = (sh: Shell<FakeNode>, k: string, init: Record<string, unknown> = {}, target?: FakeNode) => {
  const e = { key: k, target, defaultPrevented: false, preventDefault() { e.defaultPrevented = true; }, ...init };
  return { handled: sh.handleKey(e), e };
};

// ---- layout 8.1 -----------------------------------------------------------------------------------------------------------------
test('wide frame: the shell has the board classes, ids, nesting and aria names (panel content and detail cut)', () => {
  const { sh } = make();
  assert.deepEqual(diffShapes(boardShape(WIDE), fakeShape(sh)), []);
});

test('wide frame: the bar, tab and status texts are the board texts', () => {
  const { sh } = make();
  const f = frameByCaption(board, WIDE).root;
  const pick = (n: any, cls: string) => n.kids.find((k: any) => (k.attrs.class ?? '').split(' ').includes(cls));
  assert.deepEqual(textsOf(sh.bar), textsOf(pick(f, 'as-bar')));
  assert.deepEqual(textsOf(sh.status), textsOf(pick(f, 'as-status')));
  assert.deepEqual(textsOf(sh.tabs).filter((t) => t !== 'History' && t !== 'Blueprints' && t !== 'Stockpiles'), textsOf(pick(pick(f, 'as-body'), 'as-tabs')));
});

test('menu frame: the More menu opens with its items, focus goes to the first item', () => {
  const { sh, doc } = make();
  sh.openMore();
  assert.deepEqual(diffShapes(boardShape(MENU, { sr: false, looseNames: true }, { ids: false }), fakeShape(sh, { sr: false, looseNames: true }, { ids: false })), []);
  const f = frameByCaption(board, MENU).root;
  const menu = f.kids.find((k) => (k.attrs.class ?? '').includes('as-menu'))!;
  assert.deepEqual(textsOf(sh.menu!), textsOf(menu));
  assert.equal(sh.menu!.getAttribute('aria-label'), menu.attrs['aria-label']);
  assert.equal(doc.activeElement, sh.menu!.childNodes[0], 'focus goes to the first item');
});

test('icon frame: compact adds aria-label and title to the tabs and nothing else', () => {
  const { sh } = make();
  sh.setCompact(true);
  assert.deepEqual(diffShapes(boardShape(ICONS, { sr: false, looseNames: true }, { ids: false }), fakeShape(sh, { sr: false, looseNames: true }, { ids: false })), []);
  assert.equal(sh.tabs.childNodes[1].getAttribute('title'), 'Tree');
  sh.setCompact(false);
  assert.equal(sh.tabs.childNodes[1].getAttribute('title'), null);
  assert.equal(sh.tabs.childNodes[1].getAttribute('aria-label'), null);
});

test('search frame: the bar carries data-search=open and the search button aria-expanded=true', () => {
  const { sh } = make();
  sh.setCompact(true);
  sh.setSearchOpen(true);
  assert.equal(sh.bar.getAttribute('data-search'), 'open');
  assert.deepEqual(diffShapes(boardShape(SEARCH, { sr: false, looseNames: true, clearBtn: true }, { ids: false }), fakeShape(sh, { sr: false, looseNames: true }, { ids: false })), []);
  sh.setSearchOpen(false);
  assert.equal(sh.bar.getAttribute('data-search'), null);
  assert.equal(sh.searchOpenBtn.getAttribute('aria-expanded'), null);
});

test('slots: banner sits between status and body (S38 frame order), is removable; status takes nodes', () => {
  const { sh, doc } = make();
  const cls = () => sh.root.childNodes.map((c) => c.getAttribute('class'));
  assert.deepEqual(cls(), ['as-bar', 'as-status', 'as-body', 'as-sr']);
  const banner = doc.createElement('div'); banner.setAttribute('class', 'as-banner');
  sh.setBanner(banner);
  assert.deepEqual(cls(), ['as-bar', 'as-status', 'as-banner', 'as-body', 'as-sr']);
  const b2 = doc.createElement('div'); b2.setAttribute('class', 'as-banner');
  sh.setBanner(b2);
  assert.deepEqual(cls(), ['as-bar', 'as-status', 'as-banner', 'as-body', 'as-sr']);
  assert.equal(sh.root.childNodes[2], b2);
  sh.setBanner(null);
  assert.deepEqual(cls(), ['as-bar', 'as-status', 'as-body', 'as-sr']);
  const p = doc.createElement('p'); p.setAttribute('class', 'as-sline');
  sh.setStatus([p, 'text']);
  assert.equal(sh.status.childNodes.length, 2);
  assert.equal(sh.status.childNodes[1].getAttribute('class'), 'as-sline');
  assert.equal(sh.status.childNodes[1].textContent, 'text');
  assert.equal(sh.main.getAttribute('class'), 'as-main');
});

test('tabs: one selected, roving tabindex, panel ids follow, the host is told', () => {
  const { sh, calls } = make();
  assert.deepEqual([...TAB_IDS], ['items', 'tree', 'worth', 'history', 'orders', 'jobs', 'blueprints', 'wallet', 'contracts', 'stockpiles']);
  const sel = () => sh.tabs.childNodes.map((t) => `${t.getAttribute('aria-selected')}/${t.getAttribute('tabindex')}/${t.getAttribute('aria-controls')}`);
  assert.equal(sel()[0], 'true/0/as-panel-items');
  assert.equal(sel()[1], 'false/-1/null');
  sh.tabs.childNodes[1].click();
  assert.deepEqual(calls, ['tab:tree']);
  assert.equal(sh.activeTab, 'tree');
  assert.equal(sel()[1], 'true/0/as-panel-tree');
  assert.equal(sel()[0], 'false/-1/null');
  assert.equal(sh.main.getAttribute('id'), 'as-panel-tree');
  assert.equal(sh.main.getAttribute('aria-labelledby'), 'as-tab-tree');
});

test('buttons call the host and the More items close the menu', () => {
  const { sh, calls, doc } = make();
  sh.syncBtn.click(); sh.exportBtn.click(); sh.scopeBtn.click();
  assert.deepEqual(calls, ['sync', 'export', 'scope']);
  sh.setScopeLabel('Group: Miners');
  assert.deepEqual(textsOf(sh.scopeBtn), ['Group: Miners']);
  sh.moreBtn.click();
  assert.equal(sh.moreBtn.getAttribute('aria-expanded'), 'true');
  sh.moreBtn.click();
  assert.equal(sh.menu, null);
  assert.equal(sh.moreBtn.getAttribute('aria-expanded'), 'false');
  sh.moreBtn.click();
  sh.menu!.childNodes[1].click();
  assert.deepEqual(calls.slice(3), ['more:data']);
  assert.equal(sh.menu, null);
  assert.equal(doc.activeElement, sh.moreBtn, 'focus returns to More');
});

// ---- announcer ------------------------------------------------------------------------------------------------------------------
test('announcer: polite writes into the as-sr region of the shell; assertive makes its own region on first use', () => {
  const { sh, clock } = make();
  const a = sh.announcer;
  a.polite('3 items');
  assert.equal(sh.root.childNodes.at(-1)!.textContent, '3 items');
  assert.equal(sh.root.childNodes.at(-1)!.getAttribute('aria-live'), 'polite');
  a.polite('3 items'); // the same text again must still change the node, or the screen reader stays quiet
  assert.notEqual(sh.root.childNodes.at(-1)!.textContent, '');
  assert.equal(sh.root.childNodes.at(-1)!.textContent.trim(), '3 items');
  a.assertive('Sync failed');
  const live = sh.root.childNodes.filter((c) => c.getAttribute('aria-live') === 'assertive');
  assert.equal(live.length, 1);
  assert.equal(live[0].getAttribute('class'), 'as-sr');
  assert.equal(live[0].textContent, 'Sync failed');
  a.assertive('Again');
  assert.equal(sh.root.childNodes.filter((c) => c.getAttribute('aria-live') === 'assertive').length, 1);
  void clock;
});

test('announcer: filter() waits 500 ms and only the last text is spoken', async () => {
  const { doc } = makeDom();
  const clock = new FakeClock(0);
  const host = doc.createElement('div');
  const a = createAnnouncer(doc, host, clock);
  a.filter('12 items');
  await clock.advance(300);
  a.filter('7 items');
  await clock.advance(499);
  assert.equal(host.childNodes[0].textContent, '');
  await clock.advance(1);
  assert.equal(host.childNodes[0].textContent.trim(), '7 items');
  assert.equal(clock.pending, 0);
});

// ---- keyboard (8.3, shell part) -------------------------------------------------------------------------------------------------
const st = (o: Partial<KeyState> = {}): KeyState => ({ dialogOpen: false, menuOpen: false, detailOpen: false, searchActive: false, ...o });

test('keys: / and Ctrl+F focus the search, but / is typed text inside a field', () => {
  assert.deepEqual(resolveKey({ key: '/' }, st()), { type: 'focus-search' });
  assert.deepEqual(resolveKey({ key: 'f', ctrlKey: true }, st()), { type: 'focus-search' });
  assert.deepEqual(resolveKey({ key: 'F', metaKey: true }, st()), { type: 'focus-search' });
  assert.equal(resolveKey({ key: '/', target: { tagName: 'INPUT' } }, st()), null);
  assert.equal(resolveKey({ key: '/', target: { tagName: 'TEXTAREA' } }, st()), null);
  assert.equal(resolveKey({ key: '/', target: { isContentEditable: true } }, st()), null);
  assert.deepEqual(resolveKey({ key: 'f', ctrlKey: true, target: { tagName: 'INPUT' } }, st()), { type: 'focus-search' });
  assert.equal(resolveKey({ key: '/', isComposing: true }, st()), null);
});

test('keys: Esc closes the dialog, then the menu, then the detail panel, then the search, then moves focus to the grid', () => {
  const order: Partial<KeyState>[] = [{ dialogOpen: true, menuOpen: true, detailOpen: true, searchActive: true }, { menuOpen: true, detailOpen: true, searchActive: true },
    { detailOpen: true, searchActive: true }, { searchActive: true }, {}];
  assert.deepEqual(order.map((s) => (resolveKey({ key: 'Escape' }, st(s)) as any).target), ['dialog', 'menu', 'detail', 'search', 'grid']);
});

test('keys: / and Ctrl+1 to Ctrl+9 do nothing while a dialog or a menu is open', () => {
  for (const open of [{ dialogOpen: true }, { menuOpen: true }]) {
    assert.equal(resolveKey({ key: '/' }, st(open)), null);
    for (let i = 1; i <= 9; i++) assert.equal(resolveKey({ key: String(i), ctrlKey: true }, st(open)), null);
  }
});

test('keys: Ctrl+1 to Ctrl+9 pick a tab by strip index; other digits and Ctrl+Shift or Alt do not', () => {
  for (let i = 1; i <= 9; i++) assert.deepEqual(resolveKey({ key: String(i), ctrlKey: true }, st()), { type: 'tab', index: i - 1 });
  assert.equal(resolveKey({ key: '0', ctrlKey: true }, st()), null);
  assert.equal(resolveKey({ key: '1' }, st()), null);
  assert.equal(resolveKey({ key: '1', ctrlKey: true, altKey: true }, st()), null);
  assert.equal(resolveKey({ key: '1', ctrlKey: true, shiftKey: true }, st()), null);
});

test('keys: keys of the grid and of P2 states are not the shell\'s', () => {
  for (const k of ['ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', ' ', 'Enter', 'F2', '*', 'a']) assert.equal(resolveKey({ key: k }, st()), null, k);
  assert.equal(resolveKey({ key: 'a', ctrlKey: true }, st()), null);
  assert.equal(resolveKey({ key: 'e' }, st()), null);
});

test('keys: roving index for a vertical list wraps and jumps', () => {
  assert.equal(rovingIndex('ArrowDown', 0, 7), 1);
  assert.equal(rovingIndex('ArrowDown', 6, 7), 0);
  assert.equal(rovingIndex('ArrowUp', 0, 7), 6);
  assert.equal(rovingIndex('Home', 3, 7), 0);
  assert.equal(rovingIndex('End', 3, 7), 6);
  assert.equal(rovingIndex('ArrowRight', 3, 7), null);
});

// Blueprints comes after Jobs: Stockpiles is the tenth tab, and Ctrl+1 to Ctrl+9 (strip order, strings.ts) stop at Contracts.
test('shell keys: Ctrl+9 selects the ninth tab, Contracts, and is consumed; the tenth tab has no digit', () => {
  const { sh, calls } = make();
  const r = key(sh, '9', { ctrlKey: true });
  assert.equal(r.handled, true);
  assert.equal(r.e.defaultPrevented, true);
  assert.deepEqual(calls, ['tab:contracts']);
  assert.equal(sh.activeTab, 'contracts');
  assert.equal(key(sh, '4', { ctrlKey: true }).handled, true);
  assert.deepEqual(calls, ['tab:contracts', 'tab:history']);
  assert.equal(key(sh, '7', { ctrlKey: true }).handled, true);
  assert.equal(sh.activeTab, 'blueprints', 'the seventh tab');
});

test('shell keys: Ctrl+3 selects the third tab and is consumed; / focuses the search; Esc in the search clears it and moves to the grid', () => {
  const { sh, doc, calls } = make();
  const r = key(sh, '3', { ctrlKey: true });
  assert.equal(r.handled, true);
  assert.equal(r.e.defaultPrevented, true);
  assert.deepEqual(calls, ['tab:worth']);
  key(sh, '/');
  assert.equal(doc.activeElement, sh.searchInput);
  sh.searchInput.value = 'trit';
  sh.searchInput.fire('input');
  assert.deepEqual(calls.slice(1), ['search:trit']);
  const esc = key(sh, 'Escape', {}, sh.searchInput);
  assert.equal(esc.handled, true);
  assert.equal(sh.searchInput.value, '');
  assert.deepEqual(calls.slice(2), ['search:', 'esc:grid']);
  assert.equal(key(sh, 'ArrowDown').handled, false);
});

test('shell keys: in the compact layout / opens the search row first; Esc then closes it', () => {
  const { sh, doc } = make();
  sh.setCompact(true);
  key(sh, '/');
  assert.equal(sh.bar.getAttribute('data-search'), 'open');
  assert.equal(doc.activeElement, sh.searchInput);
  key(sh, 'Escape', {}, sh.searchInput);
  assert.equal(sh.bar.getAttribute('data-search'), null);
});

test('shell keys: Esc order with the menu and host panels; the host closes dialog and detail, the shell the menu', () => {
  let dialog = true, detail = true;
  const { sh, calls } = make({ state: () => ({ dialogOpen: dialog, detailOpen: detail }) });
  sh.openMore();
  key(sh, 'Escape');
  assert.deepEqual(calls, ['esc:dialog']);
  assert.ok(sh.menu, 'the menu stays while a dialog is on top');
  dialog = false;
  key(sh, 'Escape');
  assert.equal(sh.menu, null);
  key(sh, 'Escape');
  assert.deepEqual(calls, ['esc:dialog', 'esc:detail']);
  detail = false;
  key(sh, 'Escape');
  assert.deepEqual(calls.at(-1), 'esc:grid');
});

test('shell keys: arrows in the tab strip move focus and select; arrows in the menu move focus; Home and End jump', () => {
  const { sh, doc, calls } = make();
  sh.tabs.childNodes[0].focus();
  key(sh, 'ArrowDown', {}, sh.tabs.childNodes[0]);
  assert.equal(doc.activeElement, sh.tabs.childNodes[1]);
  assert.equal(sh.activeTab, 'tree');
  key(sh, 'End', {}, sh.tabs.childNodes[1]);
  assert.equal(sh.activeTab, 'stockpiles');
  assert.deepEqual(calls, ['tab:tree', 'tab:stockpiles']);
  sh.openMore();
  const items = sh.menu!.childNodes;
  key(sh, 'ArrowDown', {}, items[0]);
  assert.equal(doc.activeElement, items[1]);
  assert.equal(items[1].getAttribute('tabindex'), '0');
  assert.equal(items[0].getAttribute('tabindex'), '-1');
  key(sh, 'End', {}, items[1]);
  assert.equal(doc.activeElement, items[2]);
});

test('strings: the shell section carries the board texts', () => {
  assert.equal(T.SHELL.title, 'Assets');
  assert.equal(T.SHELL.scopeAll, 'All characters');
  assert.deepEqual(Object.values(T.SHELL.tabs), ['Items', 'Tree', 'Worth', 'History', 'Orders', 'Jobs', 'Blueprints', 'Wallet', 'Contracts', 'Stockpiles']);
});

// ---- keys and the shortcuts dialog --------------------------------------------------------------------------------------------------------
test('keys (8.3): ? opens the shortcuts (Shift allowed, not in a field, not with Ctrl or Alt); Ctrl+E opens the Export menu (also in a field)', () => {
  assert.deepEqual(resolveKey({ key: '?', shiftKey: true }, st()), { type: 'shortcuts' });
  assert.deepEqual(resolveKey({ key: '?' }, st()), { type: 'shortcuts' });
  assert.equal(resolveKey({ key: '?', target: { tagName: 'INPUT' } }, st()), null);
  assert.equal(resolveKey({ key: '?', ctrlKey: true }, st()), null);
  assert.equal(resolveKey({ key: '?', altKey: true }, st()), null);
  assert.equal(resolveKey({ key: '?', isComposing: true }, st()), null);
  assert.deepEqual(resolveKey({ key: 'e', ctrlKey: true }, st()), { type: 'export' });
  assert.deepEqual(resolveKey({ key: 'E', metaKey: true, target: { tagName: 'INPUT' } }, st()), { type: 'export' });
  assert.equal(resolveKey({ key: 'e', ctrlKey: true, shiftKey: true }, st()), null);
  assert.equal(resolveKey({ key: 'e', ctrlKey: true, altKey: true }, st()), null);
  assert.equal(resolveKey({ key: 'F2' }, st()), null, 'F2 is the grid\'s (S25), not the shell\'s');
});

test('shell keys: ? calls the host with the shortcuts item, Ctrl+E calls the Export hook; both are consumed; ? is typed text in the search box', () => {
  const r = make();
  assert.equal(key(r.sh, '?', { shiftKey: true }).handled, true);
  assert.equal(key(r.sh, 'e', { ctrlKey: true }).e.defaultPrevented, true);
  assert.deepEqual(r.calls, ['more:shortcuts', 'export']);
  const typed = key(r.sh, '?', {}, r.sh.searchInput);
  assert.equal(typed.handled, false);
  assert.equal(r.calls.length, 2);
});

const KEYS_WIDE = 'Wide: over the shell';
const KEYS_NARROW = 'Narrow: the dialog fills the pane';
const scrimOf = (cap: string) => findAll(frameByCaption(board, cap).root, 'as-scrim')[0]!;
/** The wide frame names the dialog by its title (aria-labelledby, h2 id); the narrow frame by aria-label. The build keeps the wide one. */
const dropDialogName = (s: Shape): Shape => ({ ...s, attrs: hasCls(s, 'as-dlg') ? s.attrs.filter((a) => !a.startsWith('aria-label')) : s.attrs, kids: s.kids.map(dropDialogName) });

/** The F2 row also names the Stockpiles target (divergence.md); the board keeps the earlier text. */
const BOARD_F2 = 'Edit the custom price of the focused row';
const withStockpileF2 = (texts: string[]): string[] => texts.map((t) => (t === BOARD_F2 ? "Edit the focused row's custom price or stockpile target" : t));

function openKeys() {
  const r = make();
  r.sh.moreBtn.focus();
  const dlg = openShortcuts(r.doc, { host: r.sh.root, before: r.sh.announcer.region, onClose: () => r.calls.push('closed') });
  return { ...r, dlg };
}

test('S47 wide frame: the dialog has the board classes, ids, roles, aria names, texts and key caps', () => {
  const r = openKeys();
  const want = shapeOfBoard(scrimOf(KEYS_WIDE));
  const got = shapeOfFake(r.dlg.root);
  assert.deepEqual(diffShapes(want, got), []);
  assert.deepEqual(textsOf(r.dlg.root), withStockpileF2(textsOf(scrimOf(KEYS_WIDE))));
});

test('S47 narrow frame: same classes, nesting and texts; only the dialog name differs (aria-label there, aria-labelledby in the wide frame)', () => {
  const r = openKeys();
  const want = dropDialogName(shapeOfBoard(scrimOf(KEYS_NARROW), { ids: false }));
  const got = dropDialogName(shapeOfFake(r.dlg.root, { ids: false }));
  assert.deepEqual(diffShapes(want, got), []);
  assert.deepEqual(textsOf(r.dlg.root), withStockpileF2(textsOf(scrimOf(KEYS_NARROW))));
});

test('S47 (A3): the focus goes to Close; closing returns the focus to the opener and tells the host once (the Tab trap is in keyboard.test.ts)', () => {
  const r = openKeys();
  const close = [...r.dlg.root.childNodes][0]!.childNodes[0]!.childNodes[1]!;
  assert.equal(r.doc.activeElement, close);
  r.dlg.close();
  assert.equal(r.dlg.isOpen, false);
  assert.equal(r.doc.activeElement, r.sh.moreBtn, 'the focus returns to the opener');
  assert.equal(r.calls.at(-1), 'closed');
  r.dlg.close();
  assert.equal(r.calls.filter((c) => c === 'closed').length, 1, 'a second close does nothing');
});

// ---- the tile and the status item ---------------------------------------------------------------------------------------------------
const Z = 'Europe/Berlin'; // CET in November: local = UTC + 1 h
const at = (h: number, m: number): number => Date.UTC(2026, 10, 6, h, m);
const NOW = at(13, 25);
const NAMES = new Map(Array.from({ length: 12 }, (_, i) => [i + 1, `Char ${i + 1}`] as const));
const srow = (owner: number, o: Partial<StatusRow> = {}): StatusRow => ({
  ownerCharId: owner, kind: 'assets', subjectId: owner, state: 'ok', nextDueAt: NOW + 3_600_000, lastOkAt: at(13, 20), lastTryAt: at(13, 20), errorCode: null, errorNote: null, ...o,
});
const rows12 = (over: Record<number, Partial<StatusRow>> = {}): StatusRow[] => [...NAMES.keys()].map((id) => srow(id, over[id]));
const sin = (o: Partial<StatusInput> = {}): StatusInput => ({
  rows: rows12(), price: null, names: NAMES, now: NOW, basis: 'local', timeZone: Z, staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null, ...o,
});
const point = (o: Partial<ValuePointRow> = {}): ValuePointRow => ({
  ownerCharId: 1, holderKind: 'char', holderId: 1, takenAt: NOW, tier: 'hour', itemsIsk: 412_312_445_120, walletIsk: 0, sellOrdersIsk: 0, escrowIsk: 0, contractsIsk: 0,
  items: 100, priced: 96, sellItems: 0, sellPriced: 0, contractItems: 0, contractPriced: 0, nullLines: 2 | 4 | 8 | 16, priceAsOf: NOW, ...o,
});
const ON = { items: true, wallet: true, sellOrders: true, escrow: true, contracts: true };
const surf = (o: Partial<SurfaceInput> = {}): SurfaceInput => ({ status: sin(), points: [point()], on: ON, ...o });
const frameLines = (cap: string): string[] => findAll(frameByCaption(board, cap).root, 'bd-tl')[0]!.kids.filter((k) => k.tag === 'li').map((li) => textsOf(li).join(''));
const frameSev = (cap: string): string => frameByCaption(board, cap).root.attrs['data-sev']!;
const frameBadge = (cap: string): string | null => { const t = findAll(frameByCaption(board, cap).root, 'bd-tag')[0]; return t ? textsOf(t).join('') : null; };

test('S46 tile, normal: the worth line, the sync line, severity normal, no badge (board frame)', () => {
  const t = tileModel(surf());
  assert.deepEqual(t.lines, frameLines('Tile, normal'));
  assert.equal(t.severity, frameSev('Tile, normal'));
  assert.equal(t.badge, undefined);
  assert.ok(!('title' in t), 'one title: the host header; the tile has none of its own (round 7b)');
});

test('S46 tile, 1 character needs re-authorising for under 1 h: the attention line and the badge, still normal', () => {
  const t = tileModel(surf({ status: sin({ rows: rows12({ 3: { state: 'reauth', lastTryAt: at(12, 40) } }) }) }));
  assert.deepEqual(t.lines, frameLines('Tile, 1 character needs re-authorising'));
  assert.equal(t.severity, frameSev('Tile, 1 character needs re-authorising'));
  assert.equal(t.badge, frameBadge('Tile, 1 character needs re-authorising'));
});

test('S46 tile, re-authorising for more than 1 h: severity attention, badge 2', () => {
  const t = tileModel(surf({ points: [point({ itemsIsk: 409_800_000_000, priced: 95 })], status: sin({ rows: rows12({ 3: { state: 'reauth', lastTryAt: at(12, 0) }, 4: { state: 'reauth', lastTryAt: at(12, 10) } }) }) }));
  const cap = 'Tile, attention: re-authorising';
  assert.deepEqual(t.lines, frameLines(cap));
  assert.equal(t.severity, frameSev(cap));
  assert.equal(t.badge, frameBadge(cap));
});

test('S46 tile, sync failing for more than 6 h: ESI not answering since the last good time, severity attention, no badge', () => {
  const rows = rows12(Object.fromEntries([...NAMES.keys()].map((id) => [id, { lastOkAt: at(7, 5), lastTryAt: at(13, 0) }])));
  rows[0] = { ...rows[0]!, state: 'error', errorCode: '503' };
  const t = tileModel(surf({ points: [point({ itemsIsk: 409_800_000_000, priced: 95 })], status: sin({ rows }) }));
  const cap = 'Tile, attention: sync failing';
  assert.deepEqual(t.lines, frameLines(cap));
  assert.equal(t.severity, frameSev(cap));
  assert.equal(t.badge, undefined);
  // 5 h 50 min of failing is still normal
  const soon = tileModel(surf({ status: sin({ now: at(13, 5), rows }) }));
  assert.equal(soon.severity, 'normal');
});

test('S46 tile, UTC basis: the sync line carries the UTC marker', () => {
  const t = tileModel(surf({ status: sin({ basis: 'utc' }) }));
  assert.deepEqual(t.lines, frameLines('Tile, UTC basis'));
});

test('S46 status item: the five texts, the tooltip and the command (board frame); the UTC marker follows the time', () => {
  const cap = 'Status item, the five texts';
  const frame = frameByCaption(board, cap).root;
  const want = findAll(frame, 'bd-sti').map((n) => textsOf(n).join(''));
  const tip = findAll(frame, 'bd-sti')[0]!.attrs.title;
  const items = [
    itemModel(surf()),
    itemModel(surf({ status: sin({ cycle: { characters: 12, finished: 2, who: 'Char 3', page: 1, pages: 1 } }) })),
    itemModel(surf({ status: sin({ rows: rows12({ 3: { state: 'reauth' }, 4: { state: 'reauth' } }) }) })),
    itemModel(surf({ status: sin({ rows: rows12({ 3: { state: 'error', errorCode: '503' } }) }) })),
    itemModel(surf({ status: sin({ syncPaused: true }) })),
  ];
  assert.deepEqual(items.map((i) => i!.text), want);
  assert.ok(items.every((i) => i!.tooltip === tip && i!.command === 'sync-now' && i!.id === 'sync'));
  assert.equal(itemModel(surf({ status: sin({ basis: 'utc' }) }))!.text, textsOf(findAll(frameByCaption(board, 'Status item, UTC basis').root, 'bd-sti')[0]!).join(''));
  assert.equal(itemModel(surf({ status: sin({ rows: [] }) })), null, 'no swap yet and no cycle: nothing to say');
});

test('S46: a sync row in state ok that carries an error_note (skipped <s> of <n>) is ok: no attention line, no badge, severity normal, item synced', () => {
  const status = sin({ rows: rows12({ 5: { state: 'ok', errorNote: 'skipped 2 of 9' }, 6: { kind: 'wallet', state: 'ok', errorNote: 'skipped 1 of 4' } }) });
  const t = tileModel(surf({ status }));
  assert.equal(t.lines.length, 2);
  assert.equal(t.severity, 'normal');
  assert.equal(t.badge, undefined);
  assert.equal(itemModel(surf({ status }))!.text, 'Assets: synced 14:20');
});

test('S46: a missing scope on a business kind is no attention; on an asset kind it is', () => {
  const biz = sin({ rows: [...rows12(), srow(2, { kind: 'wallet', state: 'scope_missing' })] });
  assert.equal(tileModel(surf({ status: biz })).badge, undefined);
  const asset = sin({ rows: rows12({ 2: { state: 'scope_missing' } }) });
  assert.equal(tileModel(surf({ status: asset })).badge, '1');
});

test('S46 worth (review W6): the contract item rows of a point join the coverage when the contracts line is on, and only then', () => {
  const p = point({ itemsIsk: 1000, items: 10, priced: 10, contractsIsk: 500, contractItems: 4, contractPriced: 1, nullLines: 2 | 4 | 8 });
  assert.deepEqual(worthOfPoints([p], ON, new Set([1])), { total: 1500, coverage: 78 }, '11 of 14');
  assert.deepEqual(worthOfPoints([p], { ...ON, contracts: false }, new Set([1])), { total: 1000, coverage: 100 });
});

test('S46 worth (plan 3): the total follows the line toggles, coverage follows them too, a null line adds nothing, no data gives no worth line', () => {
  const p = point({ itemsIsk: 1000, walletIsk: 500, items: 10, priced: 5, sellOrdersIsk: 300, sellItems: 4, sellPriced: 4, nullLines: 8 | 16 });
  const all = worthOfPoints([p], ON, new Set([1]));
  assert.deepEqual(all, { total: 1800, coverage: Math.floor((9 * 100) / 14) });
  assert.deepEqual(worthOfPoints([p], { ...ON, items: false }, new Set([1])), { total: 800, coverage: 100 });
  assert.deepEqual(worthOfPoints([p], { ...ON, sellOrders: false, wallet: false }, new Set([1])), { total: 1000, coverage: 50 });
  // a pending-only items line and a never-synced wallet are null (their bits are set): the total is the rest, or null
  const pending = point({ itemsIsk: 0, walletIsk: 0, items: 10, priced: 0, nullLines: 1 | 2 | 4 | 8 | 16 });
  assert.equal(worthOfPoints([pending], ON, new Set([1])).total, null);
  assert.equal(tileModel(surf({ points: [pending] })).lines[0]!.startsWith('Synced'), true, 'the worth line is left out');
  // a character the host no longer lists is left out
  assert.deepEqual(worthOfPoints([p], ON, new Set([2])), { total: null, coverage: null });
  // several holders add up
  assert.equal(worthOfPoints([point({ itemsIsk: 100 }), point({ ownerCharId: 2, holderId: 2, itemsIsk: 50 })], ON, new Set([1, 2])).total, 150);
});

test('round 7 S46: before the first sync the tile has no lines (the host shows its own placeholder, no title twice and no time); once something is synced it has them', () => {
  assert.deepEqual(tileModel(surf({ status: sin({ rows: [] }), points: [] })).lines, []);
  assert.ok(tileModel(surf({ status: sin({ rows: rows12() }) })).lines.length > 0);
});
