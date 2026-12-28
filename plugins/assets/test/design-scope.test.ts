// The scope menu (S20) and the character chooser (S21) on the fake DOM against the frames of board-scope, and the fallback line on the booted page.
//
// Frames. S20: 4 of 4 (the menu open on the wide shell, the five button texts, the narrow menu with no groups and no saved scopes, the fallback line).
// S21: 7 of 7 (the checklist, the error, Save as…, a saved scope opened again, the empty name, the replace and the delete confirms).
// Id rule: the board gives frame 1 of S20 `id="sc-menu"` and `aria-controls` and frame 3 neither; it gives S21 frames 1 and 2 `aria-labelledby` (`ch-t`, `ch2-t`) and
// the error `ch2-e`, and frames 3 to 5 `aria-label="Choose characters"` with no ids. The port always uses `sc-menu`, `aria-labelledby="ch-t"` and `ch-e` (and
// `ch-ne` for the name error, with `aria-describedby` on the field): those frames are compared with ids and the reference attributes left out, then checked by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode, type Frame } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { el } from '../src/view/dom.js';
import { openChooseCharacters, openScopeMenu, type ChooseOpts, type ScopeMenuOpts, type ScopePick } from '../src/view/scope.js';
import { createShell } from '../src/view/shell.js';
import { scopeLabel } from '../src/pages/scope-state.js';
import { FakeClock } from './fakes/clock.js';

const board = loadBoard('scope');
const S20F = framesOf(board, 'S20');
const S21F = framesOf(board, 'S21');
const MENU_ATTRS = /^(role|aria-.+|tabindex|type)$/;
const NO_REF_ATTRS = /^(role|tabindex|type|aria-(?!label$|labelledby$|describedby$|controls$).+)$/;
const DLG_NO_REF = /^(role|aria-(?!label$|labelledby$|describedby$).+)$/;

const NAMES = ['Aster Quill', 'Brennik Sol', 'Corva Lune', 'Dask Morrow', 'Elin Varo', 'Fenn Hask', 'Gavra Tolle', 'Hesk Ammon', 'Ilia Brand', 'Joss Kettel', 'Kara Vend', 'Lio Marsh'];
const CHARS = NAMES.map((name, i) => ({ id: 9001 + i, name }));
const key = (n: FakeNode, k: string, more: Record<string, unknown> = {}) => n.fire('keydown', { key: k, ...more } as never);
const radios = (node: FakeNode): FakeNode[] => elements(node).filter((n) => n.getAttribute('role') === 'menuitemradio' || n.getAttribute('role') === 'menuitem');
const button = (node: FakeNode, text: string): FakeNode => elements(node).find((n) => n.tagName === 'button' && n.textContent === text)!;
const boxes = (node: FakeNode): (FakeNode & { checked: boolean })[] => elements(node).filter((n) => n.tagName === 'input' && n.getAttribute('type') === 'checkbox') as never;
const boardMenu = (f: Frame): BNode => findAll(f.root, 'as-menu')[0]!;
const boardDlg = (f: Frame): BNode => findAll(f.root, 'as-dlg')[0]!;

function menu(over: Partial<ScopeMenuOpts> = {}) {
  const { doc, root } = makeDom();
  const calls: string[] = [];
  const anchor = el(doc, 'button', { type: 'button', class: 'as-btn as-scope', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, ['All characters']);
  root.appendChild(anchor);
  anchor.focus();
  const m = openScopeMenu(doc, {
    host: root, anchor,
    groups: [{ id: 'g-min', name: 'Miners', count: 4 }, { id: 'g-tr', name: 'Traders', count: 3 }],
    characters: CHARS.map((c) => ({ ...c, note: c.name === 'Dask Morrow' ? 'reauth' as const : c.name === 'Lio Marsh' ? 'unsynced' as const : null })),
    saved: [{ id: 2, name: 'Industry', lost: 0 }, { id: 1, name: 'Hauler alts', lost: 1 }],
    checked: 'all',
    onPick: (p: ScopePick) => calls.push(JSON.stringify(p)), onClose: () => calls.push('close'),
    ...over,
  });
  const node = byClass(root, 'as-menu')[0]!;
  return { m, doc, root, node, calls, anchor };
}

// ---- S20 ------------------------------------------------------------------------------------------------------------------------
test('S20 frame 1: the menu open from the scope button, All checked, focus on Miners (4); suffixes on two characters and one saved scope', () => {
  const { node, doc, anchor } = menu();
  assert.equal(doc.activeElement, radios(node)[0], 'the checked item takes the focus');
  key(radios(node)[0]!, 'ArrowDown');
  const want = boardMenu(S20F[0]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { attrNames: MENU_ATTRS }), shapeOfFake(node, { attrNames: MENU_ATTRS })), []);
  assert.deepEqual(textsOf(node), textsOf(want));
  assert.equal(doc.activeElement, radios(node)[1]);
  const btn = findAll(S20F[0]!.root, 'as-scope')[0]!;
  assert.equal(anchor.getAttribute('aria-expanded'), btn.attrs['aria-expanded']);
  assert.equal(anchor.getAttribute('aria-controls'), btn.attrs['aria-controls']);
});

test('S20 frame 2: the button reads the scope (All, Group, one character, n characters, a saved scope); closed, it has no aria-controls', () => {
  const want = findAll(S20F[1]!.root, 'as-scope');
  assert.equal(want.length, 5);
  const got = [
    scopeLabel({ kind: 'all' }), scopeLabel({ kind: 'group', name: 'Miners' }), scopeLabel({ kind: 'custom', names: ['Aster Quill'] }),
    scopeLabel({ kind: 'custom', names: ['Aster Quill', 'Brennik Sol', 'Corva Lune'] }), scopeLabel({ kind: 'saved', name: 'Industry' }),
  ];
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(0) } as never);
  want.forEach((b, i) => {
    shell.setScopeLabel(got[i]!);
    assert.deepEqual(diffShapes(shapeOfBoard(b), shapeOfFake(shell.scopeBtn)), []);
    assert.deepEqual(textsOf(shell.scopeBtn), textsOf(b));
  });
  const { node, anchor, root } = menu();
  void node;
  key(radios(byClass(root, 'as-menu')[0]!)[0]!, 'Escape');
  assert.equal(anchor.getAttribute('aria-expanded'), 'false');
  assert.equal(anchor.getAttribute('aria-controls'), null);
});

test('S20 frame 3: narrow, two characters, no groups and no saved scopes: those sections are hidden; All has the focus', () => {
  const { node, doc } = menu({ groups: [], saved: [], characters: [{ id: 1, name: 'Aster Quill', note: null }, { id: 2, name: 'Brennik Sol', note: 'unsynced' }] });
  const want = boardMenu(S20F[2]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: NO_REF_ATTRS }), shapeOfFake(node, { ids: false, attrNames: NO_REF_ATTRS })), []);
  assert.deepEqual(textsOf(node), textsOf(want));
  assert.equal(doc.activeElement, radios(node)[0]);
  assert.equal(node.getAttribute('id'), 'sc-menu', 'the port names the menu in every frame');
});

test('S20 menu: the checked item is the scope; a pick or Choose… closes the menu first; keys move, wrap and close', () => {
  const pick = (f: (node: FakeNode) => void, over: Partial<ScopeMenuOpts> = {}): string[] => {
    const { node, calls, root, doc, anchor } = menu(over);
    f(node);
    assert.equal(byClass(root, 'as-menu').length, 0, 'closed');
    assert.equal(doc.activeElement, anchor);
    return calls;
  };
  assert.deepEqual(pick((n) => radios(n)[0]!.click()), ['{"kind":"all"}', 'close']);
  assert.deepEqual(pick((n) => radios(n)[1]!.click()), ['{"kind":"group","id":"g-min"}', 'close']);
  assert.deepEqual(pick((n) => key(radios(n)[3]!, 'Enter')), [`{"kind":"char","id":${CHARS[0]!.id}}`, 'close']);
  assert.deepEqual(pick((n) => key(radios(n)[15]!, ' ')), ['{"kind":"saved","id":2}', 'close']);
  assert.deepEqual(pick((n) => radios(n)[17]!.click()), ['{"kind":"choose"}', 'close']);
  // the checked item: a saved scope
  const s = menu({ checked: 'saved:1' });
  assert.deepEqual(radios(s.node).filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent), ['Hauler alts (1 removed)']);
  assert.equal(s.doc.activeElement, radios(s.node)[16]);
  // no item checked (a custom scope of several): the focus starts on All, nothing is checked
  const c = menu({ checked: null });
  assert.equal(radios(c.node).filter((r) => r.getAttribute('aria-checked') === 'true').length, 0);
  assert.equal(c.doc.activeElement, radios(c.node)[0]);
  // keys
  const k = menu();
  const at = (): number => radios(k.node).indexOf(k.doc.activeElement as FakeNode);
  const press = (x: string): void => { key(k.doc.activeElement as FakeNode, x); };
  press('ArrowUp'); assert.equal(at(), 17, 'Up wraps to Choose…');
  press('ArrowDown'); assert.equal(at(), 0);
  press('End'); assert.equal(at(), 17);
  press('Home'); assert.equal(at(), 0);
  assert.equal(radios(k.node).filter((r) => r.getAttribute('tabindex') === '0').length, 1, 'one tab stop');
  press('Tab');
  assert.equal(byClass(k.root, 'as-menu').length, 0);
  assert.deepEqual(k.calls, ['close']);
});

// The S20 frame 4 (the fallback line on the status line) is drawn by the page: scope.test.ts boots it and compares the status with the frame there.
test('S20: the frames are the four of the board', () => {
  assert.equal(S20F.length, 4);
  const lines = findAll(findAll(S20F[3]!.root, 'as-status')[0]!, 'as-sline');
  assert.equal(lines.length, 3);
});

// ---- S21 ------------------------------------------------------------------------------------------------------------------------
function chooser(over: Partial<ChooseOpts> = {}) {
  const { doc, root } = makeDom();
  const calls: string[] = [];
  const opener = el(doc, 'button', { type: 'button' }, ['Choose…']);
  root.appendChild(opener);
  opener.focus();
  const d = openChooseCharacters(doc, {
    host: root, returnFocus: opener, characters: CHARS, ticked: new Set([CHARS[0]!.id, CHARS[2]!.id, CHARS[4]!.id]), saved: null,
    taken: (n) => n === 'Market alts',
    onShow: (ids) => calls.push(`show ${ids.join(',')}`), onSave: (n, ids) => calls.push(`save ${n} ${ids.join(',')}`), onDelete: () => calls.push('delete'),
    onClose: () => calls.push('close'),
    ...over,
  });
  return { d, doc, root, calls, opener, node: () => byClass(root, 'as-dlg')[0]! };
}
const ticks = (node: FakeNode): boolean[] => boxes(node).map((b) => b.checked === true);
const ticksOf = (f: Frame): boolean[] => {
  const out: boolean[] = [];
  const walk = (n: BNode): void => { if (n.tag === 'input' && n.attrs.type === 'checkbox') out.push(n.attrs.checked !== undefined); n.kids.forEach(walk); };
  walk(boardDlg(f));
  return out;
};

test('S21 frame 1: the checklist, ticks from the scope, focus on the first box', () => {
  const { node, doc, root } = chooser();
  const want = findAll(S21F[0]!.root, 'as-scrim')[0]!;
  const got = byClass(root, 'as-scrim')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(got)), []);
  assert.deepEqual(textsOf(got), textsOf(want));
  assert.deepEqual(ticks(node()), ticksOf(S21F[0]!));
  assert.equal(doc.activeElement, boxes(node())[0]);
});

test('S21 frame 2: Show with nothing ticked: the error under the list, described by it; nothing is applied', () => {
  const { node, calls } = chooser();
  button(node(), 'Select none').click();
  button(node(), 'Show').click();
  const want = boardDlg(S21F[1]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: DLG_NO_REF }), shapeOfFake(node(), { ids: false, attrNames: DLG_NO_REF })), []);
  assert.deepEqual(textsOf(node()), textsOf(want));
  assert.deepEqual(ticks(node()), ticksOf(S21F[1]!));
  const list = byClass(node(), 'as-clist')[0]!;
  assert.equal(list.getAttribute('aria-describedby'), 'ch-e');
  assert.equal(byClass(node(), 'as-err')[0]!.getAttribute('id'), 'ch-e');
  assert.deepEqual(calls, []);
  button(node(), 'Select all').click();
  assert.equal(byClass(node(), 'as-err').length, 0, 'a tick clears the error');
  assert.equal(list.getAttribute('aria-describedby'), null);
  button(node(), 'Show').click();
  assert.deepEqual(calls, [`show ${CHARS.map((c) => c.id).join(',')}`, 'close']);
});

test('S21 frame 3: Save as… puts Name this scope under the list, with Cancel and Save; Cancel goes back to the checklist', () => {
  const { node, doc } = chooser({ ticked: new Set() });
  button(node(), 'Save as…').click();
  const input = elements(node()).find((n) => n.tagName === 'input' && n.getAttribute('class') === 'as-input')!;
  assert.equal(doc.activeElement, input);
  input.value = 'Market alts';
  const want = boardDlg(S21F[2]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: DLG_NO_REF }), shapeOfFake(node(), { ids: false, attrNames: DLG_NO_REF })), []);
  assert.deepEqual(textsOf(node()), textsOf(want));
  assert.equal(node().getAttribute('aria-labelledby'), 'ch-t');
  button(node(), 'Cancel').click();
  assert.equal(byClass(node(), 'as-field').length, 0);
  assert.ok(button(node(), 'Show'), 'the checklist footer is back');
});

test('S21 frame 4: a saved scope opened again: its name first, Delete scope in the footer', () => {
  const { node } = chooser({ saved: { id: 2, name: 'Industry' }, ticked: new Set() });
  const want = boardDlg(S21F[3]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: DLG_NO_REF }), shapeOfFake(node(), { ids: false, attrNames: DLG_NO_REF })), []);
  assert.deepEqual(textsOf(node()), textsOf(want));
});

test('S21 frame 5: Save with an empty name: the error under the field; Save with a name saves the ticks', () => {
  const { node, calls, doc } = chooser({ ticked: new Set() });
  button(node(), 'Select all').click();
  button(node(), 'Select none').click();
  boxes(node())[1]!.checked = true;
  boxes(node())[1]!.fire('change');
  button(node(), 'Save as…').click();
  button(node(), 'Save').click();
  const want = boardDlg(S21F[4]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: DLG_NO_REF }), shapeOfFake(node(), { ids: false, attrNames: DLG_NO_REF })), []);
  // the board ticks nothing here; the ticks are not part of the error
  assert.deepEqual(textsOf(node()), textsOf(want));
  const input = elements(node()).find((n) => n.getAttribute('class') === 'as-input')!;
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(input.getAttribute('aria-describedby'), 'ch-ne');
  assert.equal(doc.activeElement, input);
  assert.deepEqual(calls, []);
  input.value = '  Haulers ';
  key(input, 'Enter');
  assert.deepEqual(calls, [`save Haulers ${CHARS[1]!.id}`, 'close']);
});

test('S21 frame 6: Save with a taken name: the replace confirm, focus on Cancel; Replace saves', () => {
  const { node, calls, root, doc } = chooser();
  button(node(), 'Save as…').click();
  const input = elements(node()).find((n) => n.getAttribute('class') === 'as-input')!;
  input.value = 'Market alts';
  button(node(), 'Save').click();
  const dlgs = byClass(root, 'as-dlg');
  assert.equal(dlgs.length, 2);
  const q = dlgs[1]!;
  const want = boardDlg(S21F[5]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(q)), []);
  assert.deepEqual(textsOf(q), textsOf(want));
  assert.equal(doc.activeElement, button(q, 'Cancel'));
  button(q, 'Cancel').click();
  assert.equal(doc.activeElement, input);
  assert.deepEqual(calls, []);
  button(node(), 'Save').click();
  button(byClass(root, 'as-dlg')[1]!, 'Replace').click();
  assert.deepEqual(calls, [`save Market alts ${CHARS[0]!.id},${CHARS[2]!.id},${CHARS[4]!.id}`, 'close']);
  assert.equal(byClass(root, 'as-dlg').length, 0);
});

test('S21 frame 7: Delete scope asks first, focus on Cancel; Delete calls back and closes', () => {
  const { node, calls, root, doc, opener } = chooser({ saved: { id: 2, name: 'Industry' } });
  button(node(), 'Delete scope').click();
  const q = byClass(root, 'as-dlg')[1]!;
  const want = boardDlg(S21F[6]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(q)), []);
  assert.deepEqual(textsOf(q), textsOf(want));
  assert.equal(doc.activeElement, button(q, 'Cancel'));
  button(q, 'Cancel').click();
  assert.deepEqual(calls, []);
  button(node(), 'Delete scope').click();
  button(byClass(root, 'as-dlg')[1]!, 'Delete').click();
  assert.deepEqual(calls, ['delete', 'close']);
  assert.equal(byClass(root, 'as-dlg').length, 0);
  assert.equal(doc.activeElement, opener);
});

test('S21: Close, Cancel and Esc close without a call; Tab stays inside', () => {
  for (const how of ['close', 'cancel', 'esc'] as const) {
    const { node, calls, root, doc, opener } = chooser();
    if (how === 'close') elements(node()).find((n) => n.getAttribute('aria-label') === 'Close')!.click();
    else if (how === 'cancel') button(node(), 'Cancel').click();
    else key(byClass(root, 'as-scrim')[0]!, 'Escape');
    assert.deepEqual(calls, ['close'], how);
    assert.equal(byClass(root, 'as-scrim').length, 0);
    assert.equal(doc.activeElement, opener);
  }
  const { root, doc, node } = chooser();
  const last = button(node(), 'Show');
  last.focus();
  key(byClass(root, 'as-scrim')[0]!, 'Tab');
  assert.equal(doc.activeElement, elements(node()).find((n) => n.getAttribute('aria-label') === 'Close'), 'Tab wraps to the first control');
});

test('S21: the frames are the seven of the board', () => {
  assert.equal(S21F.length, 7);
});
