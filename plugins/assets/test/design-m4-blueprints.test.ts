// The Blueprints tab against design/board-m4-blueprints-2026-11-14.html, frame by frame: the wide table, the empty state,
// the corporations that give no blueprints, the narrow layout, the blueprint details banner (menu, direct, disabled), the tooltip,
// and the CSS of the board's third <style> in static/style.css. Each view is fed with the rows read back from the frame, then its `.as-main` is compared with the frame's:
// tag, classes (board-only `bd-*` dropped), roles and aria-* with their values, nesting; then every text run and the cell titles.
// Frame facts the plugin cannot draw: the wide, narrow and banner frames draw 8, 3 and 5 rows of 236 (a sampled board: the count, the aria-rowcount and the foot's `of 236` cannot come
// from the rows shown, so those values are left out of their comparison); the board's tooltips are chrome (`bd-tip`), the plugin's are `title`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadBoard, frameByCaption, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, type BNode, type Shape } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { createBlueprintsView, sortBlueprints, BLUEPRINTS_SORT, type BlueprintLine, type BlueprintsModel, type CorpNote } from '../src/view/blueprints.js';
import type { TabFilterUi } from '../src/view/filterbar.js';
import { type TimeOpts } from '../src/logic/format.js';
import { S55, S56 } from '../src/strings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const board = loadBoard('m4-blueprints');
const rawMain = (cap: string): BNode => findAll(frameByCaption(board, cap).root, 'as-main')[0]!;
/**
 * The board draws its rows in no sort order although the header says Name ascending (a sampled board); the view sorts by name. The frame's rows are put in the
 * view's order (and their aria-rowindex follows), so every row and cell is still compared with the row of the frame it came from.
 */
function mainOf(cap: string): BNode {
  const m = rawMain(cap);
  const grid = findAll(m, 'as-grid')[0];
  if (!grid) return m;
  const vp = grid.kids.find((k) => hasCls(k, 'as-vp'))!;
  const rows = vp.kids.filter((k) => hasCls(k, 'as-row') && !hasCls(k, 'as-head'));
  const lines = linesOf(m);
  const order = sortBlueprints(lines, BLUEPRINTS_SORT).map((l) => lines.indexOf(l));
  const sorted = order.map((i, at) => ({ ...rows[i]!, attrs: { ...rows[i]!.attrs, 'aria-rowindex': String(at + 2) } }));
  vp.kids = [...vp.kids.filter((k) => !rows.includes(k)), ...sorted];
  return m;
}
const NOW = Date.parse('2026-11-14T14:20:00Z');
const TIME: TimeOpts = { basis: 'utc', now: NOW, timeZone: 'UTC' };

// ---- the frame as a model ------------------------------------------------------------------------------------------------------------
const hasCls = (n: BNode, c: string): boolean => (n.attrs.class ?? '').split(/\s+/).includes(c);
const rowsOfGrid = (m: BNode): BNode[] => findAll(m, 'as-row').filter((r) => !hasCls(r, 'as-head'));
const cellsOf = (r: BNode): BNode[] => r.kids.filter((k) => hasCls(k, 'as-cell'));
const txt = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(txt).join(''));
const orNull = (s: string): number | null => (s.trim() === '–' ? null : Number(s.replace(/,/g, '')));

function linesOf(m: BNode): BlueprintLine[] {
  return rowsOfGrid(m).map((r, i): BlueprintLine => {
    const c = cellsOf(r);
    const kind = txt(c[1]!), v = findAll(c[7]!, 'as-v')[0]!;
    const copy = kind === 'Copy', stack = /^(\d+) originals$/.exec(kind);
    const ps = v.attrs['data-ps'] === 'est' ? 'estimated' : v.attrs['data-ps']!;
    const full = c[7]!.attrs.title ?? '';
    return {
      id: i + 1, name: txt(c[0]!), copy, stack: stack ? Number(stack[1]) : 1,
      me: orNull(txt(c[2]!)), te: orNull(txt(c[3]!)), runs: orNull(txt(c[4]!)), detail: !c[2]!.kids.some((k) => k.tag === 'span' && k.attrs.title !== undefined),
      owner: txt(c[5]!), ownerSince: null, place: txt(c[6]!), ps,
      value: copy ? 0 : /^[\d,]+ ISK$/.test(full) ? Number(full.replace(/[^\d]/g, '')) : null,
    };
  });
}
const model = (m: BNode, o: Partial<BlueprintsModel> = {}): BlueprintsModel => ({ rows: linesOf(m), time: TIME, corpNotes: [], corpTotal: 0, noDetail: [], firstSync: false, ...o });

function panel(): { doc: ReturnType<typeof makeDom>['doc']; main: FakeNode } {
  const { doc } = makeDom();
  const main = doc.createElement('div');
  main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel'); main.setAttribute('aria-label', 'Blueprints');
  return { doc, main };
}
/** The page's filter bar as the view takes it: `.as-viewbar` with the count (`<b>n</b> blueprints`) and `+ Filter` and `Load` (the real one is tested on the page). */
function stubFilter(doc: ReturnType<typeof makeDom>['doc']): TabFilterUi {
  const el = (tag: string, cls: string, kids: unknown[] = []): FakeNode => { const n = doc.createElement(tag); n.setAttribute('class', cls); for (const k of kids) n.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k as FakeNode); return n; };
  const count = el('span', 'as-count');
  const load = el('button', 'as-btn sm', ['Load']); load.setAttribute('type', 'button'); load.setAttribute('aria-haspopup', 'menu'); load.setAttribute('aria-expanded', 'false');
  const add = el('button', 'as-btn sm', ['+ Filter']); add.setAttribute('type', 'button');
  const viewbar = el('div', 'as-viewbar', [count, el('span', 'as-vb-r', [add, load])]);
  return {
    viewbar, filters: el('div', 'as-filters'), hasFilters: false, activeCount: 0, setLead() {}, clearFilters() {},
    setCount(shown: number, total: number) { while (count.childNodes.length > 0) count.removeChild(count.childNodes[0]!); const b = doc.createElement('b'); b.appendChild(doc.createTextNode(String(total))); count.appendChild(b); count.appendChild(doc.createTextNode(` blueprints`)); void shown; },
  } as unknown as TabFilterUi;
}
function render(m: BlueprintsModel, host: Parameters<typeof createBlueprintsView>[2] = {}) {
  const { doc, main } = panel();
  const view = createBlueprintsView(doc, main, { filter: stubFilter(doc), ...host });
  view.render(m);
  return { view, main, doc };
}
/** The shape of a node with the values of the named attributes blanked (a sampled board: see the header). */
const blank = (s: Shape, re: RegExp): Shape => ({ ...s, attrs: s.attrs.map((a) => (re.test(a.split('=')[0]!) ? a.split('=')[0]! : a)), kids: s.kids.map((k) => blank(k, re)) });
/** The panel's own parts: the table and the foot (compared in their own tests) are dropped from both sides. */
const bare = (s: Shape): Shape => ({ ...s, kids: s.kids.filter((k) => !k.cls.includes('as-grid') && !k.cls.includes('as-foot')) });
const same = (want: BNode, got: FakeNode, what: string, except?: RegExp, drop = false): void => {
  const w = drop ? bare(shapeOfBoard(want)) : shapeOfBoard(want), g = drop ? bare(shapeOfFake(got)) : shapeOfFake(got);
  assert.deepEqual(diffShapes(except ? blank(w, except) : w, except ? blank(g, except) : g), [], what);
};
/** Texts and titles and accessible names of the cells of every row, a cell per entry. */
const cellTextsB = (m: BNode): string[][] => rowsOfGrid(m).map((r) => cellsOf(r).map((c) => `${textsOf(c).join('|')}@${c.attrs.title ?? ''}@${c.attrs['aria-label'] ?? ''}`));
const cellTextsF = (m: FakeNode): string[][] => byClass(m, 'as-row').filter((r) => r.getAttribute('class') === 'as-row').map((r) => byClass(r, 'as-cell').map((c) => `${textsOf(c).join('|')}@${c.getAttribute('title') ?? ''}@${c.getAttribute('aria-label') ?? ''}`));

// ---- CSS ---------------------------------------------------------------------------------------------------------------------------
test('CSS: the rules of the board\'s third <style> ("new for M4") are in static/style.css, byte for byte apart from the board-only .bd-* rules', async () => {
  const port: any = await import(pathToFileURL(join(root, 'scripts', 'port-css.mjs')).href);
  const html = readFileSync(join(root, 'design', 'board-m4-blueprints-2026-11-14.html'), 'utf8');
  const rules = port.splitRules(port.styles(html)[2] as string) as Array<{ text: string; prelude: string }>;
  const ported = rules.filter((r) => port.portable(r)), chrome = rules.filter((r) => !port.portable(r));
  assert.deepEqual(ported.map((r) => r.prelude), ['.as-bpn', '.as-bpn>div', '.as-bpn>div+div', '.as-bpn .as-bpo']);
  assert.ok(chrome.every((r) => /^\.bd-/.test(r.prelude)), 'only board chrome stays out');
  const css = readFileSync(join(root, 'static', 'style.css'), 'utf8');
  const from = css.indexOf('/* board: m4-blueprints');
  assert.ok(from > 0);
  const rest = css.slice(from).split('\n').slice(1).join('\n');
  const next = rest.indexOf('/* board:');
  assert.equal((next < 0 ? rest : rest.slice(0, next)).trim(), ported.map((r) => r.text).join('\n'), 'the section is exactly the ported rules, in order');
});
test('the sprite holds the blueprints icon of the board', () => {
  const html = readFileSync(join(root, 'static', 'main.html'), 'utf8');
  assert.ok(html.includes('<symbol id="as-i-blueprints"'));
});

// ---- the board has the frames the tests rely on ---------------------------------------------------------------------------------------
test('the board has the frames the tests rely on', () => {
  for (const cap of ['BP-1 Wide', 'BP-5 Empty', 'BP-6 First', 'BP-7 First', 'BP-8 Partly', 'BP-9 Scope', 'BP-10 Every', 'BP-11 Narrow', 'BP-12 Three', 'BP-13 One', 'BP-14 Tooltip', 'BP-15 The action']) assert.ok(frameByCaption(board, cap), cap);
  assert.equal(linesOf(mainOf('BP-1 Wide')).length, 8);
});

// ---- the table, wide and narrow ----------------------------------------------------------------------------------------------------------
test('BP-1: the table, its columns, kinds, dashes, owners, places and value cells equal the frame', () => {
  const m = mainOf('BP-1 Wide');
  const { main } = render(model(m));
  const grid = byClass(main, 'as-grid')[0]!;
  same(findAll(m, 'as-grid')[0]!, grid, 'grid', /^aria-rowcount$/);
  assert.deepEqual(cellTextsF(grid), cellTextsB(m));
  const lines = linesOf(m);
  assert.ok(lines.some((l) => l.copy) && lines.some((l) => l.stack > 1), 'the frame has a copy and a stack');
  assert.equal(byClass(main, 'as-note')[0]!.textContent, S55.note);
});
test('BP-1: the sort header (Name ascending) and the column order', () => {
  const m = mainOf('BP-1 Wide');
  const { main } = render(model(m));
  const heads = (n: FakeNode): string[] => byClass(n, 'as-cell').filter((c) => c.getAttribute('role') === 'columnheader').map((c) => `${c.textContent}:${c.getAttribute('aria-sort') ?? ''}`);
  const want = findAll(m, 'as-cell').filter((c) => c.attrs.role === 'columnheader').map((c) => `${txt(c)}:${c.attrs['aria-sort'] ?? ''}`);
  assert.deepEqual(heads(byClass(main, 'as-grid')[0]!), want);
});
test('BP-11: the narrow frame is the same table (the narrow tracks are the board\'s)', () => {
  const m = mainOf('BP-11 Narrow');
  const { main } = render(model(m));
  const grid = byClass(main, 'as-grid')[0]!;
  same(findAll(m, 'as-grid')[0]!, grid, 'grid', /^aria-rowcount$/);
  assert.ok((grid.getAttribute('style') ?? '').includes('--as-cols-n:minmax(0,1fr) 96px 88px'), grid.getAttribute('style') ?? '');
  assert.equal(findAll(m, 'as-grid')[0]!.attrs.style!.includes('--as-cols-n:minmax(0,1fr) 96px 88px'), true);
});

// ---- empty -------------------------------------------------------------------------------------------------------------------
test('BP-5: no blueprints, the empty block and no foot', () => {
  const m = mainOf('BP-5 Empty');
  const { main } = render(model(m));
  same(findAll(m, 'as-empty')[0]!, byClass(main, 'as-empty')[0]!, 'empty');
  assert.deepEqual(textsOf(byClass(main, 'as-empty')[0]!), [S55.empty]);
  assert.equal(byClass(main, 'as-foot').length, 0);
  assert.equal(byClass(main, 'as-grid').length, 0);
});
test('BP-6: first sync, early: the banner, the zero count and the empty text equal the frame', () => {
  const m = mainOf('BP-6 First');
  const { main } = render(model(m, { firstSync: true, progress: { done: 1, total: 6 } }));
  same(m, main, 'panel');
  assert.deepEqual(textsOf(main).filter((t) => t !== ''), textsOf(m).filter((t) => t !== ''));
  assert.deepEqual(textsOf(byClass(main, 'as-empty')[0]!), [S55.emptyFirst]);
  assert.equal(textsOf(byClass(main, 'as-banner')[0]!)[0], 'First sync: 1 of 6 characters done. Totals are partial until it ends.');
});
test('BP-7: first sync, 3 of 6 done: the banner above the rows of the finished characters', () => {
  const m = mainOf('BP-7 First');
  const { main } = render(model(m, { firstSync: true, progress: { done: 3, total: 6 } }));
  same(findAll(m, 'as-banner')[0]!, byClass(main, 'as-banner')[0]!, 'banner');
  assert.deepEqual(textsOf(byClass(main, 'as-banner')[0]!), textsOf(findAll(m, 'as-banner')[0]!));
  assert.equal(byClass(main, 'as-banner')[0]!.getAttribute('data-tone'), null);
  same(m, main, 'panel without the grid and the foot', /^aria-rowcount$/, true);
});
test('BP-8: partly synced: the warn banner with the Details link and Sync now', () => {
  const m = mainOf('BP-8 Partly');
  const { main } = render(model(m, { partial: { count: 2, total: 6 } }));
  same(findAll(m, 'as-banner')[0]!, byClass(main, 'as-banner')[0]!, 'banner');
  assert.deepEqual(textsOf(byClass(main, 'as-banner')[0]!), textsOf(findAll(m, 'as-banner')[0]!));
  same(m, main, 'panel without the grid and the foot', undefined, true);
});
test('BP-6 to BP-8: Show progress and Details open the sync details, Sync now syncs', () => {
  const calls: string[] = [];
  const host = { onDetails: () => { calls.push('details'); }, onSyncNow: () => { calls.push('sync'); } };
  const a = render(model(mainOf('BP-5 Empty'), { firstSync: true, progress: { done: 1, total: 6 } }), host);
  elements(byClass(a.main, 'as-banner')[0]!).find((n) => n.tagName === 'button')!.click();
  const b = render(model(mainOf('BP-5 Empty'), { partial: { count: 2, total: 6 } }), host);
  const btns = elements(byClass(b.main, 'as-banner')[0]!).filter((n) => n.tagName === 'button');
  btns[0]!.click(); btns[1]!.click();
  assert.deepEqual(calls, ['details', 'details', 'sync']);
});

// ---- corporations that give no blueprints ----------------------------------------------------------------------------------
function notesOf(m: BNode): CorpNote[] {
  return findAll(m, 'as-bpn').flatMap((l) => l.kids.filter((k) => k.attrs.role === 'listitem')).map((li): CorpNote => {
    const st = findAll(li, 'as-st')[0]!;
    const role = txt(st) === S55.noRole;
    const reader = /allowed yet for (.+?), who reads/.exec(st.attrs.title ?? '')?.[1] ?? null;
    return { name: txt(findAll(li, 'as-bpo')[0]!), state: role ? 'no_role' : 'no_permission', reader, readerId: role ? null : 7 };
  });
}
test('BP-9: three corporations in scope, rows of the first, a line for each of the other two (no banner while one is readable)', () => {
  const m = mainOf('BP-9 Scope');
  const notes = notesOf(m);
  assert.deepEqual(notes.map((x) => x.state), ['no_role', 'no_permission']);
  const { main } = render(model(m, { corpNotes: notes, corpTotal: 3 }));
  const got = byClass(main, 'as-bpn')[0]!;
  same(findAll(m, 'as-bpn')[0]!, got, 'bpn');
  assert.deepEqual(textsOf(got), textsOf(findAll(m, 'as-bpn')[0]!));
  assert.deepEqual(elements(got).filter((n) => n.getAttribute('title')).map((n) => n.getAttribute('title')), findAll(findAll(m, 'as-bpn')[0]!, 'as-st').map((s) => s.attrs.title));
  assert.equal(byClass(main, 'as-banner').length, 0);
  same(m, main, 'panel without the grid and the foot', undefined, true);
});
test('BP-10: every corporation in scope unreadable: the banner, the two lines, No blueprints.', () => {
  const m = mainOf('BP-10 Every');
  const notes = notesOf(m);
  const { main } = render(model(m, { corpNotes: notes, corpTotal: 2 }));
  same(m, main, 'panel', undefined, true);
  assert.deepEqual(textsOf(main).filter((t) => t !== ''), textsOf(m).filter((t) => t !== ''));
  assert.equal(textsOf(byClass(main, 'as-banner')[0]!)[0], S55.notRead('2 corporations'));
});
test('Turn on: opens the Characters page for the reader of the corporation (one call, the reader\'s id)', () => {
  const m = mainOf('BP-9 Scope');
  const calls: number[] = [];
  const { main } = render(model(m, { corpNotes: notesOf(m), corpTotal: 3 }), { onTurnOn: (id) => { calls.push(id); } });
  const turn = elements(main).filter((n) => n.tagName === 'button' && n.textContent === S55.turnOn);
  assert.equal(turn.length, 1, 'only the No permission line has the button');
  turn[0]!.click();
  assert.deepEqual(calls, [7]);
});

// ---- the blueprint details banner ----------------------------------------------------------------------------------------------------------
const people = (n: number): { id: number; name: string }[] => ['Aster Quill', 'Corva Lune', 'Elin Varo'].slice(0, n).map((name, i) => ({ id: 100 + i, name }));
test('BP-13: one character without detail: the banner, and the action opens that character directly', () => {
  const m = mainOf('BP-13 One');
  const calls: number[] = [];
  const { main } = render(model(m, { noDetail: people(1) }), { onAllow: (id) => { calls.push(id); } });
  same(findAll(m, 'as-banner')[0]!, byClass(main, 'as-banner')[0]!, 'banner');
  assert.deepEqual(textsOf(byClass(main, 'as-banner')[0]!), textsOf(findAll(m, 'as-banner')[0]!));
  const b = elements(main).find((n) => n.tagName === 'button' && n.textContent === S56.allow)!;
  b.click();
  assert.deepEqual(calls, [100]);
  assert.equal(byClass(main, 'as-menu').length, 0);
  same(m, main, 'panel without the grid and the foot', undefined, true);
});
test('BP-13: the three cells of a character without detail are a dash with the S56 tooltip', () => {
  const m = mainOf('BP-13 One');
  const rows = linesOf(m);
  assert.ok(rows.slice(0, 3).every((r) => !r.detail));
  const { main } = render(model(m, { noDetail: people(1) }));
  assert.deepEqual(cellTextsF(byClass(main, 'as-grid')[0]!), cellTextsB(m));
  assert.equal(elements(main).filter((n) => n.tagName === 'span' && n.getAttribute('title') === S56.dashTitle).length, 3 * rows.filter((r) => !r.detail).length);
});
test('BP-12: three characters without detail: the action opens a menu with one item per character, the first has the focus', () => {
  const m = mainOf('BP-12 Three');
  const calls: number[] = [];
  const { main, doc } = render(model(m, { noDetail: people(3) }), { onAllow: (id) => { calls.push(id); } });
  const b = elements(main).find((n) => n.tagName === 'button' && n.textContent === S56.allow)!;
  assert.equal(b.getAttribute('aria-haspopup'), 'menu');
  b.click();
  const menu = byClass(main, 'as-menu')[0]!;
  assert.ok(menu);
  const wantMenu = findAll(mainOf('BP-12 Three'), 'as-menu')[0]!;
  same(wantMenu, menu, 'menu', /^$/);
  assert.deepEqual(textsOf(menu), textsOf(wantMenu));
  assert.equal(b.getAttribute('aria-expanded'), 'true');
  assert.equal((doc as any).activeElement, menu.childNodes[0], 'the first item has the focus');
  // the banner and the open button equal the frame's
  same(findAll(m, 'as-banner')[0]!, byClass(main, 'as-banner')[0]!, 'banner');
  (menu.childNodes[1] as FakeNode).click();
  assert.deepEqual(calls, [101], 'the second character');
  assert.equal(byClass(main, 'as-menu').length, 0, 'the menu closes');
  assert.equal(b.getAttribute('aria-expanded'), 'false');
});
test('BP-12: Escape closes the menu and the focus goes back to the button', () => {
  const m = mainOf('BP-12 Three');
  const { main, doc } = render(model(m, { noDetail: people(3) }));
  const b = elements(main).find((n) => n.tagName === 'button' && n.textContent === S56.allow)!;
  b.click();
  const first = byClass(main, 'as-menu')[0]!.childNodes[0] as FakeNode;
  first.fire('keydown', { key: 'Escape' });
  assert.equal(byClass(main, 'as-menu').length, 0);
  assert.equal((doc as any).activeElement, b);
});
test('BP-15: the action is disabled while the Characters page opens, and enabled again after', async () => {
  const m = mainOf('BP-15 The action');
  let done: () => void = () => undefined;
  const { main } = render(model(m, { noDetail: people(3).slice(0, 1) }), { onAllow: () => new Promise<void>((r) => { done = r; }) });
  const b = elements(main).find((n) => n.tagName === 'button' && n.textContent === S56.allow)!;
  b.click();
  assert.equal(b.getAttribute('disabled') !== null, true);
  const want = findAll(findAll(m, 'as-banner')[0]!, 'as-btn')[0]!;
  assert.equal(want.attrs.disabled !== undefined, true, 'the frame draws the disabled button');
  done();
  await new Promise((r) => setImmediate(r));
  assert.equal(b.getAttribute('disabled'), null);
});
test('BP-14: the tooltip text of a dash cell is the S56 text of the board', () => {
  const tip = findAll(frameByCaption(board, 'BP-14 Tooltip').root, 'bd-tip')[0]!;
  assert.equal(txt(tip), S56.dashTitle);
});

// ---- the foot and the count ----------------------------------------------------------------------------------------------------------
test('the foot adds the value of the rows shown (full figure in the title) and the note; a copy counts 0', () => {
  const m = mainOf('BP-2 Kind');
  const lines = linesOf(m);
  assert.equal(lines.length, 2);
  const { main } = render(model(m));
  const foot = byClass(main, 'as-foot')[0]!;
  const want = findAll(m, 'as-foot')[0]!;
  same(want, foot, 'foot');
  assert.deepEqual(textsOf(foot), textsOf(want));
  assert.deepEqual(elements(foot).filter((n) => n.getAttribute('title')).map((n) => n.getAttribute('title')), ['0 ISK']);
});
test('BP-3 foot: an original at 4.8 M and a copy at 0', () => {
  const m = mainOf('BP-3 Place');
  const { main } = render(model(m));
  const foot = byClass(main, 'as-foot')[0]!;
  assert.deepEqual(textsOf(foot), textsOf(findAll(m, 'as-foot')[0]!));
  assert.deepEqual(elements(foot).filter((n) => n.getAttribute('title')).map((n) => n.getAttribute('title')), ['4,800,000 ISK']);
});
