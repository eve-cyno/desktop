// The S44 Data and backup dialog (view/datadialog.ts) on the fake DOM against the second section of board-data (frames 2.1-2.6; the Other plugins section is the corporation sharing board's): class sets, nesting,
// role and aria attributes with their values, and the texts. Never pass a FakeNode to assert.equal: compare shapes, texts, strings and booleans.
//
// Exceptions (written, not silent):
//  - ids are not compared, so neither is the value of aria-labelledby: the board numbers the heading per frame (as-dt-1 ... as-dt-6). Each dialog is checked
//    as "labelled by its own h2" instead.
//  - 2.1, 2.2 and 2.4 were drawn before the row `Other plugins` (2.7): the rendered dialog is compared with that last section cut out, and the
//    section is compared with frame 2.7 on its own.
//  - 2.2 draws both done texts at once ("drawn together here"); the port shows one result line at a time, so each section is compared on its own.
//  - 2.3 and 2.4: the host asks before it replaces the database and its API cannot tell the three restore errors apart, so the port
//    shows no confirm of its own and every restore failure reads `The backup could not be read.`. Only the `Unreadable` strip of 2.3 is reachable; 2.4's
//    confirm is the same alertdialog markup as 2.5 and 2.6 and is compared on shape only.
//  - Copy only (docs/open_design_sync/divergence.md): the Delete my own data text also names the price basis and hub, the outbid marks and the
//    reprocessing yield; the board keeps the earlier text, which is mapped to the shipped one before the texts are compared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode, type Shape } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { openDataDialog, type DataDialog, type DataDialogOpts } from '../src/view/datadialog.js';
import { S44 } from '../src/strings.js';

const board = loadBoard('data');
const MB = 1_048_576;
const USAGE = { bytes: 212 * MB, quotaBytes: 1024 * MB };
const OPTS = { ids: false, valuesExcept: /^aria-labelledby$/ };

const frame = (cap: string): BNode => frameByCaption(board, `S44 Data and backup · ${cap}`).root;
const scrims = (cap: string): BNode[] => findAll(frame(cap), 'as-scrim');
const isSec = (s: Shape): boolean => s.cls.includes('as-sec');
/** The dialog without its last section (the Addendum's Other plugins row, which the pre-Addendum frames do not draw). */
function withoutShare(s: Shape): Shape {
  const walk = (x: Shape): Shape => {
    let kids = x.kids.map(walk);
    if (x.cls.includes('as-dlg-b')) {
      const secs = kids.map((k, i) => (isSec(k) ? i : -1)).filter((i) => i >= 0);
      kids = kids.filter((_, i) => i !== secs.at(-1));
    }
    return { ...x, kids };
  };
  return walk(s);
}

function open(o: Partial<DataDialogOpts> = {}) {
  const dom = makeDom();
  const root = dom.doc.createElement('div');
  root.setAttribute('class', 'as');
  const live = dom.doc.createElement('div');
  root.appendChild(live);
  const opener = dom.doc.createElement('button');
  root.appendChild(opener);
  opener.focus();
  const calls: string[] = [];
  const dlg: DataDialog = openDataDialog(dom.doc, {
    host: root, before: live, usage: USAGE, share: { owned: true, stock: true, industry: true, corp: false }, onAction: (a) => calls.push(a), onClose: () => calls.push('closed'), ...o,
  });
  return { ...dom, root, live, opener, dlg, calls };
}
const sections = (n: FakeNode): FakeNode[] => byClass(n, 'as-sec');
const sectionOf = (n: FakeNode, title: string): FakeNode => {
  const s = sections(n).find((x) => textsOf(x)[0] === title);
  if (!s) throw new Error(`no section ${title}`);
  return s;
};
const boardSection = (cap: string, title: string, nth = 0): BNode => findAll(frame(cap), 'as-sec').filter((s) => textsOf(s)[0] === title)[nth]!;
const button = (n: FakeNode, text: string): FakeNode => {
  const b = elements(n).find((x) => x.tagName === 'button' && textsOf(x).join('') === text);
  if (!b) throw new Error(`no button ${text}`);
  return b;
};
const labelledByOwnH2 = (dlgNode: FakeNode): boolean => {
  const h2 = elements(dlgNode).find((x) => x.tagName === 'h2');
  return h2 !== undefined && dlgNode.getAttribute('aria-labelledby') === h2.getAttribute('id') && (h2.getAttribute('id') ?? '') !== '';
};

/** The board draws the earlier text of Delete my own data (with stockpiles and watched stations). */
const BOARD_OWN_TEXT = 'Deletes your saved filters, scopes, custom prices, place names, stockpiles, watched stations and layouts. Character data stays.';
/** The shipped text also names the four meta choices the delete resets (divergence.md); the board keeps the earlier text. */
const R2_OWN_TEXT = 'Deletes your saved filters, scopes, custom prices, place names, stockpiles, watched stations and layouts, and resets the price basis and hub, '
  + 'the outbid marks and the reprocessing yield. Character data stays.';
const withR2Own = (texts: string[]): string[] => texts.map((t) => (t === BOARD_OWN_TEXT ? R2_OWN_TEXT : t));
/**
 * Copy-only differences from the board: Assets shares every place; the board keeps the earlier sentence.
 * The stock and the blueprints line say what Industry may tell AI Chat; the board keeps "It stays on this computer."
 * The corporation line adds what AI Chat may see of corporation data; the board keeps the shorter text.
 */
const BOARD_STOCK_TEXT = 'Industry sees item quantities at the places you choose, so it can plan with what is there. It stays on this computer.';
const BOARD_INDUSTRY_TEXT = 'Industry sees your blueprints (ME, TE, runs) and your industry jobs, so it can tick off steps. It stays on this computer.';
const BOARD_CORP_TEXT = "Industry also sees your corporation's hangars, blueprints and jobs. Assets reads them with your roles: Director for hangars and blueprints, Factory Manager for jobs. It stays off until you turn it on yourself.";
const withStockText = (texts: string[]): string[] =>
  texts.map((t) => (t === BOARD_STOCK_TEXT ? S44.share.lines.stock.text : t === BOARD_INDUSTRY_TEXT ? S44.share.lines.industry.text
    : t === BOARD_CORP_TEXT ? S44.share.lines.corp.text : t));

test('S44 2.1: the dialog has the board classes, nesting, roles, aria names and texts; focus on Back up…; labelled by its own h2', () => {
  const r = open();
  const want = shapeOfBoard(scrims('the dialog over the Items list')[0]!, OPTS);
  const got = withoutShare(shapeOfFake(r.dlg.root, OPTS));
  assert.deepEqual(diffShapes(want, got), []);
  const share = sectionOf(r.dlg.root, S44.share.title);
  assert.deepEqual(textsOf(r.dlg.root).filter((t) => !textsOf(share).includes(t)), withR2Own(textsOf(scrims('the dialog over the Items list')[0]!)));
  assert.equal(r.doc.activeElement === button(r.dlg.root, 'Back up…'), true, 'the focus is on Back up…');
  assert.equal(labelledByOwnH2(byClass(r.dlg.root, 'as-dlg')[0]!), true);
});

test('S44 2.1: the usage bar is decorative and as wide as the share used (212 of 1,024 MB: 21%); no usage reads as dashes, an empty bar', () => {
  const r = open();
  const bar = byClass(r.dlg.root, 'as-share')[0]!;
  assert.equal(bar.getAttribute('aria-hidden'), 'true');
  assert.equal(bar.childNodes[0]!.getAttribute('style'), 'width:21%');
  const none = open({ usage: null });
  assert.equal(textsOf(byClass(none.dlg.root, 'as-usage')[0]!)[0], 'Assets uses – MB of – MB on this computer.');
  assert.equal(byClass(none.dlg.root, 'as-share')[0]!.childNodes[0]!.getAttribute('style'), 'width:0%');
  const full = open({ usage: { bytes: 2048 * MB, quotaBytes: 1024 * MB } });
  assert.equal(byClass(full.dlg.root, 'as-share')[0]!.childNodes[0]!.getAttribute('style'), 'width:100%');
});

test('S44 2.2: the done texts sit in a status line with a check, under their own section (each compared with its board section)', () => {
  const r = open();
  r.dlg.showResult('backup', { tone: 'ok', text: S44.backup.done });
  assert.deepEqual(diffShapes(shapeOfBoard(boardSection('the done texts', 'Back up')), shapeOfFake(sectionOf(r.dlg.root, 'Back up'))), []);
  assert.deepEqual(textsOf(sectionOf(r.dlg.root, 'Back up')), textsOf(boardSection('the done texts', 'Back up')));
  r.dlg.showResult('restore', { tone: 'ok', text: S44.restore.done });
  assert.deepEqual(diffShapes(shapeOfBoard(boardSection('the done texts', 'Restore')), shapeOfFake(sectionOf(r.dlg.root, 'Restore'))), []);
  assert.deepEqual(textsOf(sectionOf(r.dlg.root, 'Restore')), textsOf(boardSection('the done texts', 'Restore')));
  assert.equal(byClass(r.dlg.root, 'as-res').filter((p) => p.getAttribute('role') !== null).length, 1, 'one result line at a time');
});

test('S44 2.3 (A4): a restore failure is the Unreadable strip: .as-res.as-err, role alert, The backup could not be read.', () => {
  const r = open();
  r.dlg.showResult('restore', { tone: 'err', text: S44.restore.failed });
  const want = boardSection('the three restore errors', 'Restore', 2);
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(sectionOf(r.dlg.root, 'Restore'))), []);
  assert.deepEqual(textsOf(sectionOf(r.dlg.root, 'Restore')), textsOf(want));
});

test('S44 2.5 and 2.6: each delete confirm is an alertdialog stacked over the dialog, focus on Cancel; its classes, roles and texts are the board frame', async () => {
  for (const [kind, cap, btn] of [['deleteOwn', 'Delete my own data: the confirm', 'Delete my own data'], ['deleteAll', 'Delete everything: the confirm', 'Delete everything']] as const) {
    const r = open();
    const answer = r.dlg.confirm(kind);
    const all = byClass(r.root, 'as-scrim');
    assert.equal(all.length, 2, 'the confirm is a second scrim');
    assert.equal(r.root.childNodes.indexOf(all[1]!) === r.root.childNodes.indexOf(all[0]!) + 1, true, 'stacked right after the dialog, before the live region');
    const want = scrims(cap)[0]!;
    assert.deepEqual(diffShapes(shapeOfBoard(want, OPTS), shapeOfFake(all[1]!, OPTS)), []);
    assert.deepEqual(textsOf(all[1]!), textsOf(want));
    assert.equal(labelledByOwnH2(byClass(all[1]!, 'as-dlg')[0]!), true);
    assert.equal(r.doc.activeElement === button(all[1]!, 'Cancel'), true, `${kind}: the focus is on Cancel`);
    button(all[1]!, 'Cancel').click();
    assert.equal(await answer, false);
    assert.equal(byClass(r.root, 'as-scrim').length, 1, 'Cancel takes the confirm away and leaves the dialog');
    void btn;
  }
});

test('S44 2.4 (A4): the restore confirm frame is the same alertdialog markup as the delete confirms, over the same dialog', () => {
  const r = open();
  void r.dlg.confirm('deleteOwn');
  const [under, over] = byClass(r.root, 'as-scrim');
  const [wantUnder, wantOver] = scrims('Restore: the confirm over the dialog');
  assert.deepEqual(diffShapes(shapeOfBoard(wantUnder!, OPTS), withoutShare(shapeOfFake(under!, OPTS))), []);
  assert.deepEqual(diffShapes(shapeOfBoard(wantOver!, OPTS), shapeOfFake(over!, OPTS)), []);
});

// The Other plugins section is drawn by the corporation sharing board (replaces frame 2.7 of board-data; docs/open_design_sync/divergence.md): four switch lines.
const sharing = loadBoard('m3-sharing');
const sharingSec = (cap: string): BNode => findAll(frameByCaption(sharing, cap).root, 'as-sec')[0]!;
const ALL_ON = { owned: true, stock: true, industry: true, corp: false };
const ALL_OFF = { owned: false, stock: false, industry: false, corp: false };

test('S44 Other plugins (M3 board): defaults frame and narrow frame, all-off frame, byte for byte in shape and text; live when a setting changes', () => {
  const on = open({ share: ALL_ON });
  const secOf = (r: ReturnType<typeof open>) => sectionOf(r.dlg.root, 'Other plugins');
  for (const cap of ['S44 Other plugins: defaults, corporation data off', 'S44 Other plugins: narrow']) {
    assert.deepEqual(diffShapes(shapeOfBoard(sharingSec(cap)), shapeOfFake(secOf(on))), [], cap);
    assert.deepEqual(textsOf(secOf(on)), withStockText(textsOf(sharingSec(cap))), cap);
  }
  const off = open({ share: ALL_OFF });
  assert.deepEqual(diffShapes(shapeOfBoard(sharingSec('S44 Other plugins: everything off')), shapeOfFake(secOf(off))), []);
  assert.deepEqual(textsOf(secOf(off)), withStockText(textsOf(sharingSec('S44 Other plugins: everything off'))));
  on.dlg.setShare(ALL_OFF);
  assert.deepEqual(textsOf(secOf(on)), withStockText(textsOf(sharingSec('S44 Other plugins: everything off'))));
  assert.deepEqual(diffShapes(shapeOfBoard(sharingSec('S44 Other plugins: everything off')), shapeOfFake(secOf(on))), []);
  on.dlg.setShare(ALL_ON);
  assert.deepEqual(textsOf(secOf(on)), withStockText(textsOf(sharingSec('S44 Other plugins: narrow'))));
  // a mix keeps the defaults lead; each line follows its own switch
  on.dlg.setShare({ owned: false, stock: true, industry: false, corp: true });
  assert.deepEqual(textsOf(secOf(on)).filter((t) => /^[A-Za-z ]+: (on|off)\.$/.test(t)), ['Totals: off.', 'Stock at places: on.', 'Blueprints and jobs: off.', 'Corporation data: on.']);
  assert.equal(textsOf(secOf(on))[1], S44.share.lead);
  const secs = sections(on.dlg.root);
  assert.equal(textsOf(secs.at(-1)!)[0], 'Other plugins', 'the row is the last section, before the credits line');
  assert.equal(textsOf(byClass(on.dlg.root, 'as-dlg-b')[0]!).at(-1), S44.credits, 'the credits line (7.6) closes the panel');
});

test('S44: the buttons call their action; busy disables the four actions, not Close; Close and a second close tell the host once and return the focus', () => {
  const r = open();
  for (const t of ['Back up…', 'Restore…', 'Delete my own data', 'Delete everything']) button(r.dlg.root, t).click();
  assert.deepEqual(r.calls, ['backup', 'restore', 'deleteOwn', 'deleteAll']);
  r.dlg.setBusy(true);
  for (const t of ['Back up…', 'Restore…', 'Delete my own data', 'Delete everything']) assert.equal(button(r.dlg.root, t).hasAttribute('disabled'), true, t);
  assert.equal(elements(r.dlg.root).find((x) => x.getAttribute('aria-label') === 'Close')!.hasAttribute('disabled'), false);
  r.dlg.setBusy(false);
  assert.equal(button(r.dlg.root, 'Back up…').hasAttribute('disabled'), false);
  r.dlg.close();
  r.dlg.close();
  assert.equal(r.calls.filter((c) => c === 'closed').length, 1);
  assert.equal(r.dlg.isOpen, false);
  assert.equal(r.doc.activeElement === r.opener, true, 'the focus returns to the opener');
});

test('S44 keys: Esc on the dialog closes it; Esc on a confirm cancels the confirm only; Tab stays inside each', async () => {
  const r = open();
  const answer = r.dlg.confirm('deleteAll');
  const [dlgScrim, confirmScrim] = byClass(r.root, 'as-scrim');
  const tab = confirmScrim!.fire('keydown', { key: 'Tab' });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(r.doc.activeElement === button(confirmScrim!, 'Delete everything'), true, 'Tab goes from Cancel to the confirm button');
  confirmScrim!.fire('keydown', { key: 'Tab' });
  assert.equal(r.doc.activeElement === button(confirmScrim!, 'Cancel'), true, 'and back');
  confirmScrim!.fire('keydown', { key: 'Escape' });
  assert.equal(await answer, false);
  assert.equal(r.dlg.isOpen, true);
  assert.equal(r.doc.activeElement === button(r.dlg.root, 'Delete everything'), true, 'the focus returns to the button that asked');
  dlgScrim!.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(r.doc.activeElement === button(r.dlg.root, 'Delete my own data'), true);
  dlgScrim!.fire('keydown', { key: 'Escape' });
  assert.equal(r.dlg.isOpen, false);
});

test('S44 strings are the board texts (the three failure texts the board does not draw are listed as gaps)', () => {
  const drawn = textsOf(frame('the dialog over the Items list'));
  assert.equal(drawn.filter((x) => x === BOARD_OWN_TEXT).length, 1, 'the frame draws the M4 text');
  assert.equal(S44.deleteOwn.text, R2_OWN_TEXT, 'the string is the R2 text (section 6 of the assets-carries plan), the only mapped text');
  const t = withR2Own(drawn);
  for (const s of [S44.title, S44.backup.title, S44.backup.text, S44.backup.button, S44.restore.title, S44.restore.text, S44.restore.button,
    S44.deleteOwn.title, S44.deleteOwn.text, S44.deleteOwn.button, S44.deleteAll.title, S44.deleteAll.text, S44.deleteAll.button, S44.credits,
    S44.usage('212', '1,024')]) assert.equal(t.includes(s), true, s);
  const done = textsOf(frame('the done texts'));
  for (const s of [S44.backup.done, S44.restore.done]) assert.equal(done.includes(s), true, s);
  assert.equal(textsOf(frame('the three restore errors')).includes(S44.restore.failed), true);
  const c5 = textsOf(frame('Delete my own data: the confirm')), c6 = textsOf(frame('Delete everything: the confirm'));
  for (const s of [S44.deleteOwn.confirm, S44.deleteOwn.ok, S44.cancel]) assert.equal(c5.includes(s), true, s);
  for (const s of [S44.deleteAll.confirm, S44.deleteAll.ok]) assert.equal(c6.includes(s), true, s);
  const share = new Set(withStockText([...textsOf(sharingSec('S44 Other plugins: defaults, corporation data off')), ...textsOf(sharingSec('S44 Other plugins: everything off'))]));
  for (const s of [S44.share.title, S44.share.lead, S44.share.leadOff, S44.share.each, ...Object.values(S44.share.lines).map((l) => l.text)]) assert.equal(share.has(s), true, s);
  // The two frames draw each line as on or as off (corporation data is drawn off only); the labels are the board's.
  for (const l of Object.values(S44.share.lines)) assert.equal(share.has(`${l.label}: on.`) || share.has(`${l.label}: off.`), true, l.label);
});
