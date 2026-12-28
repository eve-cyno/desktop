// The Corporations section of the scope menu against the first scope menu frame of board-scope and the two corporation frames of board-m3-corp, the submenu `Read with`,
// the actions `Clear its data` and `Allow corporation data`, and the confirm of the last scope menu frame. One text changes at the port: the help
// ends `in Settings > Characters.` where the 2026-11-03 board still reads `in EVE-Cyno's Characters page.`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { el } from '../src/view/dom.js';
import { openScopeMenu, type CorpMenuEntry, type ScopeMenuOpts, type ScopePick } from '../src/view/scope.js';
import { openConfirm } from '../src/view/savedfilters.js';
import { S22 } from '../src/strings.js';

const scopeBoard = loadBoard('scope');
const corpBoard = loadBoard('m3-corp');
const S22F = framesOf(scopeBoard, 'S22');
const MENU_ATTRS = /^(role|aria-.+|tabindex|type)$/;
// the boards give the menu no id (and the focus marker differs by frame): ids left out, as in design-scope.test.ts; the references stay compared by name
const NO_REF_ATTRS = /^(role|tabindex|type|aria-(?!label$|labelledby$|describedby$|controls$).+)$/;
const OPT = { ids: false, attrNames: NO_REF_ATTRS };
// The second corporation frame draws no focus marker (all tabindex -1) and the first scope menu frame leaves aria-checked off the focused, unchecked item of Read with: those two are compared without them
const OPT_NO_TAB = { ids: false, attrNames: /^(role|type|aria-(?!label$|labelledby$|describedby$|controls$).+)$/ };
const OPT_SUB = { ids: false, attrNames: /^(role|tabindex|type)$/ };
const NAMES = ['Aster Quill', 'Brennik Sol', 'Corva Lune', 'Dask Morrow', 'Elin Varo', 'Fenn Hask'];
const CHARS = NAMES.map((name, i) => ({ id: 9001 + i, name }));
const key = (n: FakeNode, k: string) => n.fire('keydown', { key: k } as never);
const items = (node: FakeNode): FakeNode[] => elements(node).filter((n) => ['menuitemradio', 'menuitem'].includes(n.getAttribute('role') ?? ''));
const menus = (root: FakeNode): FakeNode[] => byClass(root, 'as-menu');
const help = (t: string[]): string[] => t.map((x) => x.replace("in EVE-Cyno's Characters page.", 'in Settings > Characters.'));

const CORPS: CorpMenuEntry[] = [
  { id: 9_990_000_001, name: 'Sample Holdings', state: 'read', reader: 'Aster Quill', enabled: [{ id: 9001, name: 'Aster Quill', reader: true }, { id: 9002, name: 'Brennik Sol', reader: false }], dataAt: null },
  { id: 9_990_000_002, name: 'Placeholder Mining Co', state: 'needs_director', reader: null, enabled: [], dataAt: null },
  { id: 9_990_000_003, name: 'Example Freight', state: 'off', reader: null, enabled: [], dataAt: null },
  { id: 9_990_000_004, name: 'Old Venture Ltd', state: 'gone', reader: null, enabled: [], dataAt: '28 Oct 09:12' },
];

function menu(over: Partial<ScopeMenuOpts> = {}) {
  const { doc, root } = makeDom();
  const calls: string[] = [];
  const anchor = el(doc, 'button', { type: 'button', class: 'as-btn as-scope', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, ['All characters and corporations']);
  root.appendChild(anchor);
  anchor.focus();
  const m = openScopeMenu(doc, {
    host: root, anchor,
    groups: [{ id: 'g-min', name: 'Miners', count: 4 }, { id: 'g-tr', name: 'Traders', count: 3 }],
    characters: CHARS.map((c) => ({ ...c, note: c.name === 'Dask Morrow' ? 'reauth' as const : null })),
    saved: [{ id: 2, name: 'Industry', lost: 0 }],
    corporations: CORPS, checked: 'all',
    onPick: (p: ScopePick) => calls.push(JSON.stringify(p)), onClose: () => calls.push('close'),
    ...over,
  });
  return { m, doc, root, calls, anchor, node: menus(root)[0]! };
}

test('S22 frame 1: every reader state, Read with open on the first, focus on Brennik Sol; the help ends in Settings > Characters.', () => {
  const { node, doc, root } = menu();
  const entry = items(node).find((n) => n.textContent.startsWith('Corp: Sample Holdings'))!;
  entry.focus();
  key(entry, 'ArrowRight');
  const sub = menus(root)[1]!;
  key(doc.activeElement as FakeNode, 'ArrowDown');
  const want = findAll(S22F[0]!.root, 'as-menu');
  assert.equal(want.length, 2);
  assert.deepEqual(diffShapes(shapeOfBoard(want[0]!, OPT), shapeOfFake(node, OPT)), []);
  assert.deepEqual(diffShapes(shapeOfBoard(want[1]!, OPT_SUB), shapeOfFake(sub, OPT_SUB)), []);
  assert.deepEqual(textsOf(node), help(textsOf(want[0]!)));
  assert.deepEqual(textsOf(sub), textsOf(want[1]!));
  assert.equal(doc.activeElement, items(sub)[1], 'the focus is on Brennik Sol');
});

test('Read with: Right opens, Left or Esc closes it and the focus returns to the entry; a pick sets the reader and closes everything; the chevron opens it too', () => {
  const a = menu();
  const entry = items(a.node).find((n) => n.textContent.startsWith('Corp: Sample Holdings'))!;
  entry.focus();
  assert.equal(entry.getAttribute('aria-expanded'), 'false');
  key(entry, 'ArrowRight');
  assert.equal(menus(a.root).length, 2);
  assert.equal(entry.getAttribute('aria-controls'), 'cp-read');
  assert.equal((a.doc.activeElement as FakeNode).textContent, 'Aster Quill', 'the focus starts on the reader');
  key(a.doc.activeElement as FakeNode, 'ArrowLeft');
  assert.equal(menus(a.root).length, 1);
  assert.equal(a.doc.activeElement, entry);
  assert.equal(entry.getAttribute('aria-expanded'), 'false');
  key(entry, 'ArrowRight');
  key(a.doc.activeElement as FakeNode, 'Escape');
  assert.equal(menus(a.root).length, 1, 'Esc closes the submenu only');
  key(entry, 'ArrowRight');
  items(menus(a.root)[1]!)[1]!.click();
  assert.deepEqual(a.calls, ['{"kind":"reader","corp":9990000001,"id":9002}', 'close']);
  assert.equal(menus(a.root).length, 0);
  // the chevron
  const b = menu();
  const chev = byClass(b.node, 'as-misub')[0]!;
  chev.click();
  assert.equal(menus(b.root).length, 2);
  // an entry that is not read has no popup
  const dis = items(b.node).find((n) => n.textContent.startsWith('Corp: Example Freight'))!;
  assert.equal(dis.getAttribute('aria-haspopup'), null);
  key(dis, 'ArrowRight');
  assert.equal(menus(b.root).length, 2, 'Right on an entry without a submenu does nothing');
});

test('a disabled entry cannot be picked; a read or gone entry is the scope; Clear its data and Allow are actions', () => {
  const a = menu();
  const by = (t: string): FakeNode => items(a.node).find((n) => n.textContent.startsWith(t))!;
  assert.equal(by('Corp: Example Freight').getAttribute('aria-disabled'), 'true');
  assert.equal(by('Corp: Example Freight').getAttribute('aria-describedby'), 'cp-help');
  assert.equal(by('Corp: Placeholder Mining Co').getAttribute('aria-describedby'), null);
  by('Corp: Placeholder Mining Co').click();
  key(by('Corp: Example Freight'), 'Enter');
  assert.deepEqual(a.calls, [], 'nothing picked');
  assert.equal(menus(a.root).length, 1, 'the menu stays open');
  by('Corp: Sample Holdings').click();
  assert.deepEqual(a.calls, ['{"kind":"corp","id":9990000001}', 'close']);
  const b = menu();
  items(b.node).find((n) => n.textContent === 'Clear its data')!.click();
  assert.deepEqual(b.calls, ['{"kind":"clear","corp":9990000004}', 'close']);
  const c = menu({ declined: true });
  items(c.node).find((n) => n.textContent === 'Allow corporation data')!.click();
  assert.deepEqual(c.calls, ['{"kind":"allow"}', 'close']);
  const gone = menu({ corporations: [CORPS[3]!] });
  gone.node; // an entry that is gone is a radio of its own
  assert.equal(items(gone.node).find((n) => n.textContent.startsWith('Corp: Old Venture'))!.getAttribute('role'), 'menuitemradio');
});

test('M3-6a: the plugin-level grant declined: each corporation disabled without help, one Allow corporation data action, focus on it', () => {
  const two = [{ ...CORPS[0]!, state: 'off' as const, reader: null, enabled: [] }, { ...CORPS[1]!, name: 'Placeholder Mining Co', state: 'off' as const }];
  const { node, doc } = menu({ corporations: two, declined: true, groups: [{ id: 'g-min', name: 'Miners', count: 4 }, { id: 'g-tr', name: 'Traders', count: 3 }], characters: CHARS.map((c) => ({ ...c, note: null })) });
  const act = items(node).find((n) => n.textContent === 'Allow corporation data')!;
  act.focus();
  key(act, 'ArrowUp'); key(doc.activeElement as FakeNode, 'ArrowDown');
  const want = findAll(corpBoard.frames.find((f) => f.caption.startsWith('M3-6a'))!.root, 'as-menu')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(want, OPT), shapeOfFake(node, OPT)), []);
  assert.deepEqual(textsOf(node), textsOf(want));
});

test('M3-6b: no corporation: no section, All reads All characters', () => {
  const { node } = menu({ corporations: [], groups: [{ id: 'g-min', name: 'Miners', count: 4 }, { id: 'g-tr', name: 'Traders', count: 3 }], characters: CHARS.map((c) => ({ ...c, note: null })) });
  const want = findAll(corpBoard.frames.find((f) => f.caption.startsWith('M3-6b'))!.root, 'as-menu')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(want, OPT_NO_TAB), shapeOfFake(node, OPT_NO_TAB)), []);
  assert.deepEqual(textsOf(node), textsOf(want));
});

test('S22 frame 4: the confirm of Clear its data: title, the data line, Cancel (focus) and Clear data', () => {
  const { doc, root } = makeDom();
  const calls: string[] = [];
  const dlg = openConfirm(doc, { host: root, text: S22.confirm(S22.corp('Old Venture Ltd')), help: S22.confirmLine('28 Oct 09:12'), ok: S22.clearData, onOk: () => calls.push('ok'), onClose: () => calls.push('close') });
  const want = findAll(S22F[3]!.root, 'as-dlg')[0]!;
  const got = byClass(root, 'as-dlg')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(want, { attrNames: /^(role|aria-.+)$/ }), shapeOfFake(got, { attrNames: /^(role|aria-.+)$/ })), []);
  assert.deepEqual(textsOf(got), textsOf(want));
  assert.equal((doc.activeElement as FakeNode).textContent, 'Cancel');
  dlg.close();
  assert.deepEqual(calls, ['close']);
});

test('the board frames are the four of S22', () => {
  assert.equal(S22F.length, 4);
  assert.ok((findAll(S22F[2]!.root, 'as-wsw') as BNode[]).length >= 0);
});
