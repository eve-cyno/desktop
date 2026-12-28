// The first set of frames of design/board-m4-orders-2026-11-14.html, frame by frame: marks off (the offer), its help,
// marks on (the Market column, tooltips), no station, the legend, the Stations dialog with NPC rows, and the CSS of the
// board's third <style>. Also the three store-stop frames of #wb (the last is dormant). Out of scope here: the other #wb frames and every structure frame. Shapes: tag, classes (board-only `bd-*` dropped), roles and aria values,
// nesting; then every text run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createOrdersView, markCell, type OrderLine, type OrdersHost, type OrdersModel, type OrderMark } from '../src/view/orders.js';
import { openStations, type StationsModel } from '../src/view/stations.js';
import { openStationsDialog, stationsModel } from '../src/pages/stations-page.js';
import { outbidModel } from '../src/pages/business-page.js';
import { stationMarks, stationStopLine, bookKey } from '../src/logic/ordermarks.js';
import { markOrder } from '../src/logic/outbid.js';
import { searchStations, stationPlace, type StationPacks } from '../src/logic/stationsearch.js';
import { HUB_STATION_IDS } from '../src/logic/hubtable.js';
import { OUTBID_TEXT, S30, S52 } from '../src/strings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const board = loadBoard('m4-orders');
const frame = (cap: string): BNode => frameByCaption(board, cap).root;
const OPTS = { ids: false };
const sameShape = (want: BNode, got: FakeNode, what: string): void => assert.deepEqual(diffShapes(shapeOfBoard(want, OPTS), shapeOfFake(got, OPTS)), [], what);
const sameText = (want: BNode, got: FakeNode, what: string): void => assert.deepEqual(textsOf(got), textsOf(want), what);
const MIN = 60_000;
const NOW = Date.parse('2026-11-14T14:40:00Z');
const T = { basis: 'utc', now: NOW, timeZone: 'UTC' } as const;
const one = (n: BNode, cls: string): BNode => { const r = findAll(n, cls); assert.ok(r.length > 0, cls); return r[0]!; };

// ---- CSS ----------------------------------------------------------------------------------------------------------------------
test('CSS: the rules of the board\'s third <style> ("new for M4") are in static/style.css, byte for byte apart from the board-only .bd-* rules', async () => {
  const port: any = await import(pathToFileURL(join(root, 'scripts', 'port-css.mjs')).href);
  const third = port.styles(readFileSync(join(root, 'design', 'board-m4-orders-2026-11-14.html'), 'utf8'))[2] as string;
  const rules = port.splitRules(third) as Array<{ text: string; prelude: string }>;
  const ported = rules.filter((r) => port.portable(r)), chrome = rules.filter((r) => !port.portable(r));
  assert.ok(chrome.every((r) => /^\.bd-/.test(r.prelude)), 'only board chrome stays out');
  assert.ok(ported.some((r) => r.prelude === '.as-stn') && ported.some((r) => r.prelude === '.as-input:disabled'));
  const css = readFileSync(join(root, 'static', 'style.css'), 'utf8');
  const from = css.indexOf('/* board: m4-orders');
  assert.ok(from > 0);
  const after = css.indexOf('/* board: ', from + 1); // the sections of later boards are not this board's
  const rest = css.slice(from, after < 0 ? undefined : after).split('\n').slice(1).join('\n').trim();
  // the rules the board copied from board-m4-prices are in the file already (identical text is kept once)
  const mine = ported.filter((r) => !css.slice(0, from).includes(r.text));
  assert.equal(rest, mine.map((r) => r.text).join('\n'), 'the section is exactly the new ported rules, in order');
  assert.ok(mine.length >= 7);
});

// ---- the Orders tab -----------------------------------------------------------------------------------------------------------
let seq = 0;
const line = (o: Partial<OrderLine> & { item: string }): OrderLine => ({
  id: ++seq, buy: false, price: 100, remain: 1, total: 1, place: 'Udoven VII - Placeholder Trade Hub', region: 'Example Expanse', issuedAt: NOW - 3_600_000, expiresAt: NOW + 86_400_000,
  owner: 'Aster Quill', state: 'open', ownerSince: null, escrow: null, ...o,
});
function rig(model: Partial<OrdersModel>, host: OrdersHost = {}, filter?: 'closed') {
  const { doc } = makeDom();
  const main = doc.createElement('div');
  main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel'); main.setAttribute('aria-label', 'Orders');
  const view = createOrdersView(doc, main, host);
  if (filter) view.setFilter(filter);
  view.render({ rows: [], notGranted: 0, foot: { sell: 2_379_596_000, escrow: 401_840_000 }, time: T, ...model });
  return { doc, main, view };
}
const noop: OrdersHost = { outbid: { onSwitch() {}, onStations() {}, onHelp() {} } };
const marks = (...m: Array<[OrderLine, OrderMark]>): Map<OrderLine, OrderMark> => new Map(m);

test('OA-1: marks off: no Market column, the switch (Off checked), the offer under the view bar, the footer note', () => {
  const f = frame('OA-1');
  const l = line({ item: 'Orca' });
  const { main } = rig({ rows: [l], outbid: { on: false, stations: 0, marks: marks() } }, noop);
  const wantBar = one(f, 'as-viewbar');
  const gotBar = byClass(main, 'as-viewbar')[0]!;
  // the board's bar also holds `+ Filter` and `Load` (the page's filter bar, tested elsewhere): compare the switch group
  sameShape(one(wantBar, 'as-prefs'), byClass(gotBar, 'as-prefs')[0]!, 'OA-1 switch shape');
  sameText(one(wantBar, 'as-prefs'), byClass(gotBar, 'as-prefs')[0]!, 'OA-1 switch text');
  sameShape(one(f, 'as-banner'), byClass(main, 'as-banner')[0]!, 'OA-1 offer shape');
  sameText(one(f, 'as-banner'), byClass(main, 'as-banner')[0]!, 'OA-1 offer text');
  const heads = byClass(main, 'as-hc').map((h) => h.textContent);
  // the marks-off frame of the board still draws the Market column; the view leaves it out while the marks are off (assets-icons board, Orders): the room goes to the item name
  assert.deepEqual(heads.slice(0, 4), ['Item', 'Kind', 'Price', 'Remaining']);
  assert.equal(textsOf(byClass(main, 'as-note')[0]!)[0], textsOf(one(f, 'as-note'))[0]);
  // marks off: the cell is empty even when the page holds a mark
  const { main: m2 } = rig({ rows: [l], outbid: { on: false, stations: 1, marks: marks([l, { kind: 'best', tip: 'x' }]) } }, noop);
  assert.equal(byClass(m2, 'as-st').length, 0);
});

test('OA-1 switch: On and Turn on outbid marks call onSwitch(true); Off calls onSwitch(false); arrows and Home and End move the choice', () => {
  const calls: boolean[] = [];
  const l = line({ item: 'Orca' });
  const host: OrdersHost = { outbid: { onSwitch: (on) => calls.push(on), onStations() {}, onHelp() {} } };
  const { main, doc } = rig({ rows: [l], outbid: { on: false, stations: 0, marks: marks() } }, host);
  const radios = byClass(byClass(main, 'as-prefs')[0]!, 'as-seg')[0]!.childNodes.filter((c) => c.nodeType === 1) as FakeNode[];
  assert.deepEqual(radios.map((r) => `${r.textContent}:${r.getAttribute('aria-checked')}:${r.getAttribute('tabindex')}`), ['Off:true:0', 'On:false:-1']);
  radios[1]!.click();
  byClass(main, 'as-btns')[0]!.childNodes.filter((c) => c.nodeType === 1)[0]!.click?.();
  const seg = byClass(byClass(main, 'as-prefs')[0]!, 'as-seg')[0]!;
  radios[0]!.focus();
  seg.fire('keydown', { key: 'ArrowRight', preventDefault() {} } as never);
  seg.fire('keydown', { key: 'End', preventDefault() {} } as never);
  seg.fire('keydown', { key: 'Home', preventDefault() {} } as never);
  assert.deepEqual(calls, [true, true, true, true, false]);
  // the last key was Home: the focus follows the choice it asked for (Off)
  assert.equal(doc.activeElement, radios[0]);
});

// ---- focus across a rebuild --------------------------------------------------------------------------------------------------
function focusRig(first: Partial<OrdersModel>) {
  const { doc, main, view } = rig({ rows: [line({ item: 'Orca' })], ...first }, noop);
  const radios = byClass(byClass(main, 'as-prefs')[0]!, 'as-seg')[0]!.childNodes.filter((c) => c.nodeType === 1) as FakeNode[];
  const rows = view.shownLines();
  const again = (outbid: OrdersModel['outbid']): void => view.render({ rows: [...rows], notGranted: 0, foot: { sell: 1, escrow: 1 }, time: T, outbid });
  return { doc, main, view, radios, again };
}
test('I1: a switch flip that rebuilds the panel keeps the focus on the radio that was pressed', () => {
  const { doc, radios, again } = focusRig({ outbid: { on: false, stations: 0, marks: marks() } });
  radios[1]!.focus();
  assert.equal(doc.activeElement, radios[1]);
  again({ on: true, stations: 1, marks: marks() }); // the offer goes: the panel is built again
  assert.equal(doc.activeElement, radios[1]);
  radios[0]!.focus();
  again({ on: false, stations: 1, marks: marks() }); // the offer comes back
  assert.equal(doc.activeElement, radios[0]);
});

test('I1: the offer button that goes with the offer hands the focus to the switch radio that is checked', () => {
  const { doc, main, radios, again } = focusRig({ outbid: { on: false, stations: 0, marks: marks() } });
  const turnOn = byClass(byClass(main, 'as-banner')[0]!, 'as-btn')[0]!;
  turnOn.focus();
  assert.equal(doc.activeElement, turnOn);
  again({ on: true, stations: 1, marks: marks() });
  assert.equal(byClass(main, 'as-banner').length, 0);
  assert.equal(doc.activeElement, radios[1], 'On is checked now');
});

test('I1: the focus a closing Stations dialog gives to the notice button that is gone then lands on the switch radio that is checked', () => {
  const { doc, main, radios, again } = focusRig({ outbid: { on: true, stations: 0, marks: marks() } });
  const opener = byClass(byClass(main, 'as-banner')[0]!, 'as-btn')[0]!;
  opener.focus(); // the dialog's onClose: opener.focus(), then the page reads again
  again({ on: true, stations: 1, marks: marks() }); // a station was added: the notice goes
  assert.equal(byClass(main, 'as-banner').length, 0);
  assert.equal(doc.activeElement, radios[1]);
});

test('I1: a rebuild leaves the focus alone when it was not inside the panel', () => {
  const { doc, again } = focusRig({ outbid: { on: false, stations: 0, marks: marks() } });
  const outside = doc.createElement('button');
  outside.focus();
  again({ on: true, stations: 1, marks: marks() });
  assert.equal(doc.activeElement, outside);
});

test('OA-2: What does this do? asks the page for the help at the link', () => {
  let anchor: FakeNode | null = null;
  const l = line({ item: 'Orca' });
  const { main } = rig({ rows: [l], outbid: { on: false, stations: 0, marks: marks() } }, { outbid: { onSwitch() {}, onStations() {}, onHelp: (a) => { anchor = a; } } });
  const link = byClass(byClass(main, 'as-banner')[0]!, 'as-link')[0]!;
  link.click();
  assert.equal(anchor, link);
  const f = frame('OA-2');
  assert.equal(textsOf(one(f, 'as-menu-hint')).join(''), S52.help);
  assert.equal(one(f, 'as-hlp').attrs['aria-label'], S52.helpLabel);
});

/** The rows of the board's marks-on frame as lines and marks (the structure row belongs to the structure tests and is left out). */
const books = (asOf: number): Map<string, { bestSell: number | null; bestBuy: number | null; asOf: number }> => new Map([
  [bookKey(1, 11), { bestSell: 489_950, bestBuy: null, asOf }], [bookKey(1, 12), { bestSell: 18_200, bestBuy: 49, asOf }], [bookKey(2, 13), { bestSell: null, bestBuy: 72, asOf: asOf - 5 * MIN / 1000 }],
]);
function oa3() {
  const asOf = (NOW - 9 * MIN) / 1000;
  const L = {
    newer: line({ item: 'Orca', price: 1_640_000_000, issuedAt: NOW - 2 * MIN }), best: line({ item: 'Hobgoblin II', price: 489_900, issuedAt: NOW - 3_600_000 }),
    outSell: line({ item: 'Compressed Veldspar', price: 18_500, issuedAt: NOW - 3_600_000 }), tied: line({ item: 'Mexallon', buy: true, price: 72, issuedAt: NOW - 3_600_000 }),
    outBuy: line({ item: 'Isogen', buy: true, price: 48, issuedAt: NOW - 3_600_000 }), newer2: line({ item: 'Tritanium', buy: true, price: 5, issuedAt: NOW - MIN }),
    none: line({ item: 'Megacyte' }),
  } as Record<string, OrderLine>;
  const places = new Map([[1, 'Udoven VII - Placeholder Trade Hub'], [2, 'Talvik II - Sample Mining Station']]);
  const input = (l: OrderLine, loc: number, type: number) => ({ key: l, typeId: type, input: { isBuy: l.buy, price: l.price, locationId: loc, issuedAtMs: l.issuedAt!, corporation: false } });
  const bk = books(asOf);
  // the Tied and Isogen books are read 14 and 9 min ago
  bk.set(bookKey(2, 13), { bestSell: null, bestBuy: 72, asOf: (NOW - 14 * MIN) / 1000 });
  bk.set(bookKey(1, 14), { bestSell: null, bestBuy: 49, asOf });
  bk.set(bookKey(1, 15), { bestSell: null, bestBuy: 9, asOf });
  const lines = [input(L.newer!, 1, 16), input(L.best!, 1, 11), input(L.outSell!, 1, 12), input(L.tied!, 2, 13), input(L.outBuy!, 1, 14), input(L.newer2!, 1, 15), input(L.none!, 3, 17)];
  bk.set(bookKey(1, 16), { bestSell: 1, bestBuy: null, asOf });
  const m = stationMarks(lines, { watched: new Set([1, 2]), books: bk, stop: null, now: NOW, placeName: (id) => places.get(id) ?? '' });
  return { L, m };
}
const titlesOfB = (n: BNode): string[] => [...(n.attrs.title !== undefined ? [n.attrs.title] : []), ...n.kids.flatMap(titlesOfB)];
const titlesOfF = (n: FakeNode): string[] => [...(n.getAttribute?.('title') != null ? [n.getAttribute('title')!] : []), ...n.childNodes.filter((c) => c.nodeType === 1).flatMap((c) => titlesOfF(c))];

test('OA-3: every station mark of the board (Best, Tied, Outbid, the newer-than-book dash, empty) has the board\'s cell: markup, text, tooltip and accessible name', () => {
  const f = frame('OA-3');
  const { L, m } = oa3();
  const { main } = rig({ rows: Object.values(L), outbid: { on: true, stations: 2, marks: m } }, noop);
  const cells = byClass(main, 'as-cell').filter((c) => c.getAttribute('role') === 'gridcell' && c.getAttribute('aria-colindex') === '4');
  const got = cells.map((c) => JSON.stringify({ shape: c.childNodes.filter((k) => k.nodeType === 1).map((k) => shapeOfFake(k, OPTS)), text: textsOf(c), titles: titlesOfF(c), label: c.getAttribute('aria-label') }));
  const wantCells = findAll(f, 'as-cell').filter((c) => c.attrs.role === 'gridcell' && c.attrs['aria-colindex'] === '4');
  const want = wantCells.map((c) => JSON.stringify({ shape: c.kids.filter((k) => k.tag !== '#text').map((k) => shapeOfBoard(k, OPTS)), text: textsOf(c), titles: titlesOfB(c), label: c.attrs['aria-label'] ?? null }));
  // the board draws ten rows: the structure row is not covered here; every other distinct cell of ours must be one of the board's
  const known = new Set(want);
  for (const g of new Set(got)) assert.ok(known.has(g), `a Market cell the board does not draw: ${g}`);
  // and each kind appears: Best, Tied, Outbid (sell and buy), the dash, the empty cell
  const words = got.map((g) => (JSON.parse(g) as { text: string[] }).text.join(''));
  assert.deepEqual([...new Set(words)].sort(), ['', 'Best', 'Outbid', 'Tied', '–'].sort());
  // the footer note with stations added
  assert.equal(textsOf(byClass(main, 'as-note')[0]!)[0], textsOf(one(f, 'as-note'))[0]);
  // the Stations… button sits in the switch group
  const btn = byClass(byClass(main, 'as-prefs')[0]!, 'as-btn')[0]!;
  assert.equal(btn.textContent, S52.stations);
  sameShape(one(f, 'as-prefs'), byClass(main, 'as-prefs')[0]!, 'OA-3 switch group shape');
});

test('OA-3: hub orders and places that are not added have an empty cell (no hub mark in Wave A)', () => {
  const hub = [...HUB_STATION_IDS][0]!;
  const l = line({ item: 'Orca' });
  const m = stationMarks([{ key: l, typeId: 1, input: { isBuy: false, price: 1, locationId: hub, issuedAtMs: 1, corporation: false } }], { watched: new Set([hub]), books: new Map(), stop: null, now: NOW, placeName: () => '' });
  assert.deepEqual(m.get(l), { kind: 'none' });
  assert.deepEqual(markCell({ createElement: () => { throw new Error('no node'); } } as never, { kind: 'none' }), { text: '' });
});

test('OA-4: marks on and no station: the notice with Stations… and the footer note', () => {
  const f = frame('OA-4');
  const l = line({ item: 'Orca' });
  let opened: unknown = null;
  const { main } = rig({ rows: [l], outbid: { on: true, stations: 0, marks: marks() } }, { outbid: { onSwitch() {}, onStations: (o) => { opened = o; }, onHelp() {} } });
  const banner = byClass(main, 'as-banner')[0]!;
  sameShape(one(f, 'as-banner'), banner, 'OA-4 notice shape');
  sameText(one(f, 'as-banner'), banner, 'OA-4 notice text');
  assert.equal(textsOf(byClass(main, 'as-note')[0]!)[0], textsOf(one(f, 'as-note'))[0]);
  byClass(banner, 'as-btn')[0]!.click();
  assert.ok(opened);
});

test('the Market column is there only while outbid marks are on', () => {
  const l = line({ item: 'Orca' });
  const heads = (m: FakeNode): string[] => byClass(m, 'as-hc').map((h) => h.textContent);
  const off = rig({ rows: [l], outbid: { on: false, stations: 0, marks: marks() } }, { outbid: { onSwitch() {}, onStations() {}, onHelp() {} } });
  assert.equal(heads(off.main).includes('Market'), false);
  const on = rig({ rows: [l], outbid: { on: true, stations: 0, marks: marks() } }, { outbid: { onSwitch() {}, onStations() {}, onHelp() {} } });
  assert.ok(heads(on.main).includes('Market'));
});

test('turning the marks off while the table is sorted by Market goes back to the default sort', () => {
  const l = line({ item: 'Orca' });
  const on = { rows: [l], outbid: { on: true, stations: 0, marks: marks() } };
  const { main, view } = rig(on, { outbid: { onSwitch() {}, onStations() {}, onHelp() {} } });
  byClass(main, 'as-hc').find((h) => h.textContent.startsWith('Market'))!.click();
  const sorted = (): string[] => byClass(main, 'as-cell').filter((h) => h.getAttribute('role') === 'columnheader' && h.getAttribute('aria-sort')).map((h) => h.textContent.replace(/\s.*$/, ''));
  assert.deepEqual(sorted(), ['Market']);
  view.render({ ...on, outbid: { on: false, stations: 0, marks: marks() }, notGranted: 0, foot: { sell: 0, escrow: 0 }, time: T });
  assert.deepEqual(sorted(), ['Issued']);
});

test('turning the marks off removes only the Market key: Item then Market by Shift-click leaves Item', () => {
  const l = line({ item: 'Orca' });
  const on = { rows: [l], outbid: { on: true, stations: 0, marks: marks() } };
  const { main, view } = rig(on, { outbid: { onSwitch() {}, onStations() {}, onHelp() {} } });
  const head = (name: string): any => byClass(main, 'as-hc').find((h) => h.textContent.startsWith(name))!;
  head('Item').click();
  (head('Market') as any).fire('click', { shiftKey: true });
  // a multi-key sort numbers its headers ("Item1", "Market2, sort key 2, ...")
  const sorted = (): string[] => byClass(main, 'as-cell').filter((h) => h.getAttribute('role') === 'columnheader' && /^[A-Za-z]+\d/.test(h.textContent)).map((h) => h.textContent.replace(/\d.*$/, ''));
  assert.deepEqual(sorted(), ['Item', 'Market']);
  view.render({ ...on, outbid: { on: false, stations: 0, marks: marks() }, notGranted: 0, foot: { sell: 0, escrow: 0 }, time: T });
  const primary = byClass(main, 'as-cell').filter((h) => h.getAttribute('role') === 'columnheader' && h.getAttribute('aria-sort')).map((h) => h.textContent.replace(/\d.*$/, ''));
  assert.deepEqual(primary, ['Item']);
  assert.deepEqual(sorted(), []); // one key left: no numbers
});

test('OA-5: the legend is a reference frame; the two texts the order logic gives (pending, newer than the book) are the board\'s', () => {
  const f = frame('OA-5 The marks');
  const dd = findAll(f, 'as-legend')[0]!.kids.filter((k) => k.tag === 'dd').map((k) => textsOf(k).join(''));
  assert.ok(dd.includes(OUTBID_TEXT.newerThanBook) && dd.includes(OUTBID_TEXT.pending));
  const dts = findAll(f, 'as-legend')[0]!.kids.filter((k) => k.tag === 'dt');
  const pend = dts.map((d) => findAll(d, 'as-pend')[0]).find(Boolean)!;
  const { doc } = makeDom();
  const cell = doc.createElement('div');
  markCell(doc, { kind: 'pending' }).fill!(cell, doc);
  const got = cell.childNodes[0] as FakeNode;
  assert.equal(got.getAttribute('class'), 'as-pend');
  assert.equal(got.getAttribute('role'), pend.attrs.role);
  assert.equal(got.getAttribute('aria-label'), pend.attrs['aria-label']);
  assert.equal(got.getAttribute('title'), pend.attrs.title);
  assert.equal(S30.columns.market, 'Market');
});

test('marks: tooltip words, one case each: no other order gives the OB-6 text, a book just read says updated just now', () => {
  const l = line({ item: 'X', price: 5 });
  const mk = (book: { bestSell: number | null; bestBuy: number | null; asOf: number } | null, stop: string | null = null) => stationMarks(
    [{ key: l, typeId: 1, input: { isBuy: false, price: 5, locationId: 1, issuedAtMs: 1, corporation: false } }],
    { watched: new Set([1]), books: new Map(book ? [[bookKey(1, 1), book]] : []), stop, now: NOW, placeName: () => 'Udoven VII - Placeholder Trade Hub' },
  ).get(l);
  assert.deepEqual(mk({ bestSell: null, bestBuy: null, asOf: NOW / 1000 }), { kind: 'best', tip: 'No other sell order at Udoven VII, book updated just now. Your price 5 ISK.' });
  assert.equal((mk({ bestSell: 4, bestBuy: null, asOf: NOW / 1000 }) as { tip: string }).tip, 'Lowest other sell at Udoven VII: 4 ISK, book updated just now. Your price 5 ISK.');
  assert.deepEqual(mk(null), { kind: 'pending' });
});

test('page: a corporation order goes through outbidModel as a corporation order, its mark aligned with its line', async () => {
  const personal = line({ item: 'P', price: 5, issuedAt: 1 }), corp = line({ item: 'C', price: 5, issuedAt: 1, owner: 'Example Corp' });
  const rows = [{ type_id: 1, location_id: 1, is_corporation: 0, holder_id: 1, owner_char_id: 1 }, { type_id: 2, location_id: 1, is_corporation: 1, holder_id: 77, owner_char_id: 1 }];
  const read = { async all(q: Q) { return { columns: [], rows: ({ 'stations.outbidOn': [['1']], 'stations.watched': [[1, 'station', 10, 5]], 'orders.stationBook': [[1, 1, 4, null, (NOW - 9 * MIN) / 1000], [1, 2, 9, null, (NOW - 9 * MIN) / 1000]] } as Record<string, unknown[][]>)[q.name] ?? [] }; } } as never;
  const m = await outbidModel(read, [personal, corp], rows, new Map([[1, 'Udoven VII - Hub']]), NOW);
  assert.equal(m.marks.get(personal)!.kind, 'outbid');
  // the corporation's line is aligned with `rows[1]` (type 2, whose best other sell is 9): a shifted row would read type 1 and say Outbid
  assert.equal(m.marks.get(corp)!.kind, 'best');
  assert.equal(m.marks.size, 2);
  const only = await outbidModel(read, [corp], [rows[1]!], new Map([[1, 'Udoven VII - Hub']]), NOW);
  assert.equal(only.marks.get(corp)!.kind, 'best');
});

test('station_book_stop: bad_params turns every watched mark into a dash with the Station book line; another reason keeps the books\' marks', () => {
  const l = line({ item: 'X', price: 5 });
  const run = (stop: string | null) => stationMarks([{ key: l, typeId: 1, input: { isBuy: false, price: 5, locationId: 1, issuedAtMs: 1, corporation: false } }],
    { watched: new Set([1]), books: new Map([[bookKey(1, 1), { bestSell: 4, bestBuy: null, asOf: (NOW - 9 * MIN) / 1000 }]]), stop, now: NOW, placeName: () => 'Udoven VII' }).get(l)!;
  assert.deepEqual(run('bad_params'), { kind: 'dash', tip: 'Station book: EVE-Cyno sent a request ESI cannot accept.' });
  for (const why of ['http_503', 'malformed', 'rate_limited', null]) assert.equal(run(why).kind, 'outbid', String(why));
  // the dash cell: accessible name and tooltip are the line
  const { doc } = makeDom();
  const c = markCell(doc, run('bad_params'));
  assert.equal(c.label, 'Station book: EVE-Cyno sent a request ESI cannot accept.');
});

// ---- the store-stop frames of the board's section #wb ---------------------------------------------------------------------
const tipTexts = (f: BNode): string[] => findAll(f, 'bd-tip').map((t) => textsOf(t).join(''));

test('OB-5: a bad_params stop gives the dash its board tooltip (and accessible name); no other stop code does', () => {
  const f = frame('OB-5');
  const want = tipTexts(f)[0]!;
  assert.equal(want, 'Station book: EVE-Cyno sent a request ESI cannot accept.');
  const l = line({ item: 'X', price: 5 });
  const run = (stop: string | null) => stationMarks([{ key: l, typeId: 1, input: { isBuy: false, price: 5, locationId: 1, issuedAtMs: 1, corporation: false } }],
    { watched: new Set([1]), books: new Map([[bookKey(1, 1), { bestSell: 4, bestBuy: null, asOf: (NOW - 9 * MIN) / 1000 }]]), stop, now: NOW, placeName: () => 'Udoven VII' }).get(l)!;
  const { doc } = makeDom();
  const c = markCell(doc, run('bad_params'));
  assert.equal(c.label, want);
  const holder = doc.createElement('div'); c.fill!(holder as never, undefined as never);
  assert.equal(titlesOfF(holder).join('|'), want);
  for (const why of ['http_503', 'malformed', 'rate_limited', 'scope_missing', 'unknown']) assert.notEqual(run(why).kind, 'dash', why);
});

test('OB-5 for every session stop of the station book: store fault, internal, not_permitted, not_found (and bad_params)', () => {
  const l = line({ item: 'X', price: 5 });
  const run = (stop: string | null) => stationMarks([{ key: l, typeId: 1, input: { isBuy: false, price: 5, locationId: 1, issuedAtMs: 1, corporation: false } }],
    { watched: new Set([1]), books: new Map([[bookKey(1, 1), { bestSell: 4, bestBuy: null, asOf: (NOW - 9 * MIN) / 1000 }]]), stop, now: NOW, placeName: () => 'Udoven VII' }).get(l)!;
  const want: Record<string, string> = {
    store: 'Station book: Assets could not save the last update.',
    internal: 'Station book: EVE-Cyno failed internally.',
    not_permitted: 'Station book: This plugin is not allowed to read that.',
    not_found: 'Station book: The character is not known to EVE-Cyno.',
    bad_params: 'Station book: EVE-Cyno sent a request ESI cannot accept.',
  };
  for (const [code, text] of Object.entries(want)) {
    assert.deepEqual(run(code), { kind: 'dash', tip: text }, code);
    assert.equal(stationStopLine(code), text, code);
  }
});

test('OB-5: the Stations dialog shows the same state line, in the board\'s markup, on EVERY added station (NPC and structure) while the stop is bad_params, and only then', async () => {
  const f = frame('OB-5');
  const want = findAll(f, 'as-colrow');
  assert.equal(want.length, 3);
  const line0 = 'Station book: EVE-Cyno sent a request ESI cannot accept.';
  const world = (stop: unknown[][]) => fakeStore({
    'stations.watched': [[100, 'station', 10, 1], [101, 'station', 11, 1], [1_900_000_000_001, 'structure', 12, 1]],
    'orders.stationAge': [[100, (NOW - 9 * MIN) / 1000]],
    'stations.stop': stop,
  });
  const deps = (stop: unknown[][]) => ({ store: world(stop), host: { characters: { list: async () => [] }, clock: { now: () => NOW } } as never });
  const m = await stationsModel(deps([['bad_params']]), packs);
  assert.equal(m.watched.length, 3);
  for (const w of m.watched) assert.deepEqual(w.state, { tone: 'warn', icon: 'alert', text: line0 }, String(w.id));
  const { doc, host } = mount();
  const d = openStations(doc, { host, model: m, suggest: () => [], onAdd: noRun, onRemove: noRun });
  const got = byClass(d.root, 'as-st');
  assert.equal(got.length, 3);
  const wantSt = want.map((r) => one(r, 'as-st'));
  got.forEach((g, i) => { sameShape(wantSt[i]!, g, `row ${i} shape`); sameText(wantSt[i]!, g, `row ${i} text`); });
  // another stop, or none, leaves the book age and the not-read states as they were
  for (const stop of [[['http_503']], [['malformed']], []]) {
    const o = await stationsModel(deps(stop), packs);
    assert.equal(o.watched[0]!.state.text, 'Book 9 min old');
    assert.ok(o.watched.every((w) => w.state.text !== line0));
  }
});

// A store stop of the station book is the engine's record (`bookStop`), not a meta write: both surfaces show the line at once, on the first read after the run-end.
test('OB-5 store stop: the Stations dialog and the dash show the Station book line from bookStop alone (no meta, no feed), and `internal` too', async () => {
  const world = fakeStore({ 'stations.watched': [[100, 'station', 10, 1]], 'orders.stationAge': [[100, (NOW - 9 * MIN) / 1000]], 'stations.stop': [] });
  const deps = (bookStop?: () => string | null) => ({ store: world, host: { characters: { list: async () => [] }, clock: { now: () => NOW } } as never, ...(bookStop ? { bookStop } : {}) });
  const storeLine = 'Station book: Assets could not save the last update.';
  assert.equal((await stationsModel(deps(), packs)).watched[0]!.state.text, 'Book 9 min old');
  assert.equal((await stationsModel(deps(() => null), packs)).watched[0]!.state.text, 'Book 9 min old');
  assert.deepEqual((await stationsModel(deps(() => 'store'), packs)).watched[0]!.state, { tone: 'warn', icon: 'alert', text: storeLine });
  assert.equal((await stationsModel(deps(() => 'internal'), packs)).watched[0]!.state.text, stationStopLine('internal'));
  const l = line({ item: 'X', price: 5, issuedAt: 1 });
  const row = { type_id: 1, location_id: 1, is_corporation: 0, holder_id: 1, owner_char_id: 1 };
  const rows = { 'stations.outbidOn': [['1']], 'stations.watched': [[1, 'station', 10, 5]], 'orders.stationBook': [[1, 1, 4, null, (NOW - 9 * MIN) / 1000]] };
  const spy = { async all(q: Q) { return { columns: [], rows: (rows as Record<string, unknown[][]>)[q.name] ?? [] }; } } as never;
  const places = new Map([[1, 'Udoven VII - Hub']]);
  assert.equal((await outbidModel(spy, [l], [row], places, NOW)).marks.get(l)!.kind, 'outbid');
  assert.deepEqual((await outbidModel(spy, [l], [row], places, NOW, () => 'store')).marks.get(l), { kind: 'dash', tip: storeLine });
  assert.equal((await outbidModel(spy, [l], [row], places, NOW, () => 'internal')).marks.get(l)!.kind, 'dash');
});

test('OB-6: a Best with no other order at the station says so, with the book age and your price; sell and buy; a book just read says updated just now', () => {
  const f = frame('OB-6');
  assert.deepEqual(tipTexts(f), [
    'No other sell order at Udoven VII, book 9 min old. Your price 489,900 ISK.',
    'No other buy order at Talvik II, book 14 min old. Your price 72 ISK.',
  ]);
  const a = line({ item: 'Hobgoblin II', price: 489_900 }), b = line({ item: 'Mexallon', buy: true, price: 72 });
  const place = new Map([[1, 'Udoven VII - Placeholder Trade Hub'], [2, 'Talvik II - Sample Mining Station']]);
  const mk = (age1: number) => stationMarks([
    { key: a, typeId: 11, input: { isBuy: false, price: 489_900, locationId: 1, issuedAtMs: 1, corporation: false } },
    { key: b, typeId: 13, input: { isBuy: true, price: 72, locationId: 2, issuedAtMs: 1, corporation: false } },
  ], { watched: new Set([1, 2]), books: new Map([[bookKey(1, 11), { bestSell: null, bestBuy: null, asOf: (NOW - age1 * MIN) / 1000 }], [bookKey(2, 13), { bestSell: null, bestBuy: null, asOf: (NOW - 14 * MIN) / 1000 }]]), stop: null, now: NOW, placeName: (id) => place.get(id)! });
  const m = mk(9);
  assert.deepEqual(m.get(a), { kind: 'best', tip: tipTexts(f)[0] });
  assert.deepEqual(m.get(b), { kind: 'best', tip: tipTexts(f)[1] });
  const { doc } = makeDom();
  const holder = doc.createElement('div'); markCell(doc, m.get(a)).fill!(holder as never, undefined as never);
  assert.deepEqual(titlesOfF(holder), [tipTexts(f)[0]]);
  assert.equal((mk(0).get(a) as { tip: string }).tip, 'No other sell order at Udoven VII, book updated just now. Your price 489,900 ISK.');
});

test('OB-7 (dormant): the three hub dashes carry the board\'s words; nothing is drawn while hubMarks is false (the only caller, stationMarks, never turns it on)', () => {
  const f = frame('OB-7');
  assert.deepEqual(tipTexts(f), ['Hub prices are not available yet.', 'Jita has no price for this item in the hub table.', 'No sell orders at Jita in the hub table.']);
  assert.ok(textsOf(f).join(' ').includes('No buy orders at Jita in the hub table.'));
  const o = { isBuy: false, price: 5, locationId: [...HUB_STATION_IDS][0]!, issuedAtMs: 1, corporation: false };
  const on = { marksOn: true, hubMarks: true, watched: new Set<number>(), hubName: 'Jita' };
  assert.equal(markOrder(o, on).text, tipTexts(f)[0]);
  assert.equal(markOrder(o, { ...on, hubHeld: true }).text, tipTexts(f)[1]);
  assert.equal(markOrder(o, { ...on, hubHeld: true, hubRow: { best: null, asOf: 2 } }).text, tipTexts(f)[2]);
  assert.equal(markOrder({ ...o, isBuy: true }, { ...on, hubHeld: true, hubRow: { best: null, asOf: 2 } }).text, 'No buy orders at Jita in the hub table.');
  // through the orders tab nothing is drawn for a hub order: the cell stays empty
  const l = line({ item: 'Orca' });
  const m = stationMarks([{ key: l, typeId: 1, input: o }], { watched: new Set(), books: new Map(), stop: null, now: NOW, placeName: () => 'Jita' });
  assert.deepEqual(m.get(l), { kind: 'none' });
  assert.equal(markCell(makeDom().doc, m.get(l)).text, '');
});

// ---- the page's read ------------------------------------------------------------------------------------------------------------
type Q = { name: string };
function fakeStore(over: Record<string, unknown[][]>) {
  const writes: Array<{ name: string; statements: Array<{ sql: string; params: unknown[] }> }> = [];
  return {
    writes,
    async all(q: Q) { return { columns: [], rows: over[q.name] ?? [] }; },
    async write(name: string, statements: Array<{ sql: string; params: unknown[] }>) { writes.push({ name, statements }); return statements.map(() => 1); },
  } as never;
}
test('page: marks off reads no station book; on reads the watched stations, their books and the stop', async () => {
  const names: string[] = [];
  const spy = (rows: Record<string, unknown[][]>) => ({ async all(q: Q) { names.push(q.name); return { columns: [], rows: rows[q.name] ?? [] }; } }) as never;
  const l = line({ item: 'X', price: 5, issuedAt: 1 });
  const row = { type_id: 1, location_id: 1, is_corporation: 0, holder_id: 1, owner_char_id: 1 };
  const off = await outbidModel(spy({}), [l], [row], new Map(), NOW);
  assert.deepEqual(off, { on: false, stations: 0, marks: new Map() });
  assert.deepEqual(names, ['stations.outbidOn'], 'no station read while off');
  names.length = 0;
  const none = await outbidModel(spy({ 'stations.outbidOn': [['1']] }), [l], [row], new Map(), NOW);
  assert.equal(none.on, true); assert.equal(none.stations, 0); assert.equal(none.marks.size, 0);
  assert.ok(!names.includes('orders.stationBook'));
  const on = await outbidModel(spy({ 'stations.outbidOn': [['1']], 'stations.watched': [[1, 'station', 10, 5]], 'orders.stationBook': [[1, 1, 4, null, (NOW - 9 * MIN) / 1000]] }), [l], [row], new Map([[1, 'Udoven VII - Hub']]), NOW);
  assert.equal(on.stations, 1);
  assert.equal(on.marks.get(l)!.kind, 'outbid');
  const closed = await outbidModel(spy({ 'stations.outbidOn': [['1']], 'stations.watched': [[1, 'station', 10, 5]] }), [{ ...l, state: 'expired' }], [row], new Map(), NOW);
  assert.equal(closed.marks.size, 0, 'a closed order has no mark');
});

// ---- the Stations dialog --------------------------------------------------------------------------------------------------------
const packs: StationPacks = {
  types: {
    stationIds: () => new Set([100, 101, 102, 103, ...HUB_STATION_IDS]),
    station: (id) => (HUB_STATION_IDS.has(id) ? { name: `Hub ${id}`, systemId: 5 }
      : ({ 100: { name: 'Udoven VII - Placeholder Trade Hub', systemId: 1 }, 101: { name: 'Talvik II - Sample Mining Station', systemId: 2 }, 102: { name: 'Talvik III - Moon 2 - Sample Refinery Hub', systemId: 2 },
        103: { name: 'Talvikko V - Placeholder Academy', systemId: 3 } } as Record<number, { name: string; systemId: number }>)[id]),
  },
  universe: {
    system: (id) => ({ 1: { name: 'Udoven', regionId: 10 }, 2: { name: 'Talvik', regionId: 11 }, 3: { name: 'Talvikko', regionId: 12 }, 5: { name: 'Jita', regionId: 13 } } as Record<number, { name: string; regionId: number }>)[id],
    regionName: (id) => ({ 10: 'Example Expanse', 11: 'Sample Region', 12: 'Placeholder Reach', 13: 'The Forge' } as Record<number, string>)[id],
  },
};
const mount = () => { const { doc } = makeDom(); const host = doc.createElement('div'); return { doc, host }; };
const model1: StationsModel = {
  watched: [{ id: 100, name: 'Udoven VII - Placeholder Trade Hub', sub: 'Udoven · Example Expanse', state: { tone: 'ok', icon: 'check', text: 'Book 9 min old' } },
    { id: 101, name: 'Talvik II - Sample Mining Station', sub: 'Talvik · Sample Region', state: { tone: 'own', icon: 'clock', text: S52.dialog.notRead } }],
  where: [{ id: 7, name: 'Hesk II - Sample Freight Terminal', sub: 'Hesk · Example Expanse · 3 orders' }, { id: 8, name: 'Brennik III - Moon 1 - Placeholder Depot', sub: 'Brennik · Placeholder Reach · 1 order' }],
};
const noRun = async (): Promise<StationsModel> => model1;

test('SD-1: the dialog with added NPC stations and the places of the user\'s orders (the structure row of the board is P5c)', () => {
  const { doc, host } = mount();
  const d = openStations(doc, { host, model: model1, suggest: () => [], onAdd: noRun, onRemove: noRun });
  const f = frame('SD-1');
  const rows = (n: BNode): BNode[] => findAll(n, 'as-colrow');
  const wantRows = rows(f);
  const gotRows = byClass(d.root, 'as-colrow');
  for (const [i, j] of [[0, 0], [1, 1], [3, 2], [4, 3]] as const) { // board rows: 3 added (the third is a structure) then 2 places
    sameShape(wantRows[i]!, gotRows[j]!, `SD-1 row ${i}`);
    sameText(wantRows[i]!, gotRows[j]!, `SD-1 row ${i} text`);
  }
  const wantInput = one(f, 'as-input'), gotInput = byClass(d.root, 'as-input')[0]!;
  assert.equal(gotInput.getAttribute('id'), wantInput.attrs.id);
  assert.equal(gotInput.getAttribute('placeholder'), wantInput.attrs.placeholder);
  assert.equal(gotInput.getAttribute('autocomplete'), wantInput.attrs.autocomplete);
  assert.equal(textsOf(byClass(d.root, 'as-help')[0]!)[0], textsOf(findAll(f, 'as-help')[0]!)[0]);
  assert.equal(byClass(d.root, 'as-lab')[0]!.textContent, 'Your stations · 2');
  const dlg = byClass(d.root, 'as-dlg')[0]!;
  assert.equal(dlg.getAttribute('data-w'), 'wide'); assert.equal(dlg.getAttribute('aria-modal'), 'true');
  assert.deepEqual(byClass(d.root, 'as-dlg-f')[0]!.childNodes.filter((c) => c.nodeType === 1).map((c) => c.textContent), ['Done']);
  const head = byClass(d.root, 'as-dlg-h')[0]!;
  sameShape(one(f, 'as-dlg-h'), head, 'SD-1 header');
});

test('SD-2: typing opens the combobox: the listbox of NPC stations, the first active; hubs and added stations are not suggested', () => {
  const { doc, host } = mount();
  const d = openStations(doc, { host, model: { watched: model1.watched.slice(0, 1), where: [] }, suggest: (q) => searchStations(packs, q, new Set([100])), onAdd: noRun, onRemove: noRun });
  d.input.value = 'Talv';
  d.input.fire('input');
  const f = frame('SD-2');
  const wantField = findAll(f, 'as-field').find((x) => findAll(x, 'as-sugg').length > 0)!;
  sameShape(wantField, byClass(d.root, 'as-field').find((x) => byClass(x, 'as-sugg').length > 0)!, 'SD-2 field');
  sameText(wantField, byClass(d.root, 'as-field').find((x) => byClass(x, 'as-sugg').length > 0)!, 'SD-2 field text');
  const wi = one(f, 'as-input');
  for (const a of ['role', 'aria-expanded', 'aria-controls', 'aria-autocomplete', 'aria-activedescendant']) assert.equal(d.input.getAttribute(a), wi.attrs[a], a);
  assert.deepEqual(byClass(d.root, 'as-opt').map((o) => o.getAttribute('id')), ['ad-o1', 'ad-o2', 'ad-o3']);
  // a hub name never shows
  d.input.value = 'Hub 6';
  d.input.fire('input');
  assert.equal(byClass(d.root, 'as-opt').length, 0);
  assert.equal(d.input.getAttribute('role'), null);
});

test('SD-3a: no station added: the status line replaces the list', () => {
  const { doc, host } = mount();
  const d = openStations(doc, { host, model: { watched: [], where: model1.where }, suggest: () => [], onAdd: noRun, onRemove: noRun });
  const f = frame('SD-3a');
  const wantP = findAll(f, 'as-help').find((p) => p.attrs.role === 'status')!;
  const gotP = byClass(d.root, 'as-help').find((p) => p.getAttribute('role') === 'status')!;
  sameShape(wantP, gotP, 'SD-3a status shape');
  sameText(wantP, gotP, 'SD-3a status text');
  assert.equal(byClass(d.root, 'as-lab').filter((l) => l.textContent.startsWith('Your stations')).length, 0);
});

test('SD-6: the state of an added NPC station is a book age or "not read yet" (the structure states are P5c)', () => {
  const f = frame('SD-6');
  const st = findAll(f, 'as-st').map((s) => textsOf(s).join(''));
  assert.ok(st.includes('Book 9 min old'));
  assert.ok(model1.watched[0]!.state.text === 'Book 9 min old');
  const sd1 = findAll(frame('SD-1'), 'as-st').map((s) => textsOf(s).join(''));
  assert.ok(sd1.includes(S52.dialog.notRead));
});

test('Stations keyboard and focus: the focus starts in the search field; Down and Enter add the active suggestion; Esc closes the list first, then the dialog and the focus returns to the opener; Tab stays inside', async () => {
  const { doc, host } = mount();
  const opener = doc.createElement('button');
  host.appendChild(opener);
  opener.focus();
  const added: number[] = [], removed: number[] = [];
  let closed = 0;
  const d = openStations(doc, {
    host, model: { watched: [], where: model1.where }, suggest: (q) => searchStations(packs, q, new Set()),
    onAdd: async (id) => { added.push(id); return model1; }, onRemove: async (id) => { removed.push(id); return { watched: [], where: [] }; }, onClose: () => { closed++; },
  });
  assert.equal(doc.activeElement, d.input);
  d.input.value = 'Talvik';
  d.input.fire('input');
  d.input.fire('keydown', { key: 'ArrowDown', preventDefault() {} } as never);
  assert.equal(d.input.getAttribute('aria-activedescendant'), 'ad-o2');
  d.input.fire('keydown', { key: 'Enter', preventDefault() {} } as never);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(added.length, 1);
  assert.equal(d.input.value, '', 'the field is cleared after an add');
  assert.equal(doc.activeElement, d.input);
  assert.equal(byClass(d.root, 'as-colrow').length > 0, true, 'the list is drawn again from the model the page answered');
  byClass(byClass(d.root, 'as-colrow')[0]!, 'as-btn')[0]!.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(removed.length, 1);
  assert.equal(byClass(d.root, 'as-colrow').length, 0);
  // Esc with a list open closes the list only
  d.input.value = 'Talvik';
  d.input.fire('input');
  d.input.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} } as never);
  assert.equal(byClass(d.root, 'as-sugg').length, 0);
  assert.equal(d.isOpen, true);
  // Tab from the last control wraps to the first, Shift+Tab from the first to the last
  const done = byClass(d.root, 'as-dlg-f')[0]!.childNodes.find((c) => c.nodeType === 1) as FakeNode;
  done.focus();
  d.root.fire('keydown', { key: 'Tab', preventDefault() {} } as never);
  assert.equal(doc.activeElement, byClass(d.root, 'as-ib')[0], 'Tab leaves the last control for the first: the close button');
  d.input.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} } as never);
  assert.equal(d.isOpen, false);
  assert.equal(closed, 1);
  assert.equal(doc.activeElement, opener);
});

// ---- the page's dialog: region from the universe pack, the job owner, the hub refusal ----------------------------------------------
test('the region of a station comes from sde.universe through its system, the job owner is the first listed character', async () => {
  assert.deepEqual(stationPlace(packs, 101), { name: 'Talvik II - Sample Mining Station', sub: 'Talvik · Sample Region', regionId: 11 });
  assert.equal(stationPlace(packs, 999), null);
  const store = fakeStore({});
  const { doc, host: h } = mount();
  let closed = 0;
  const nudges: unknown[][] = [];
  const d = await openStationsDialog({
    doc, store, host: { characters: { list: async () => [{ id: 9001, name: 'A' }, { id: 9002, name: 'B' }] }, clock: { now: () => NOW } } as never, root: h, packs: async () => packs, onClose: () => { closed++; },
    nudge: async (...a) => { nudges.push(a); },
  });
  d.input.value = 'Talvik II';
  d.input.fire('input');
  d.input.fire('keydown', { key: 'Enter', preventDefault() {} } as never);
  await new Promise((r) => setTimeout(r, 0));
  const w = (store as unknown as { writes: Array<{ name: string; statements: Array<{ sql: string; params: unknown[] }> }> }).writes[0]!;
  assert.equal(w.name, 'stations.add');
  assert.deepEqual(w.statements[0]!.params, [101, 'station', 11, Math.floor(NOW / 1000)], 'location, kind, the region of Talvik, added_at');
  assert.equal(w.statements.length, 1, 'the watch row only: the job is made due through the engine');
  assert.deepEqual(nudges, [['station_book', 9001, 0]], 'the engine nudge makes the station-book job of the first character due');
  d.close();
  assert.equal(closed, 1);
});

test('no character listed: the station is added without a job owner and no job is made due', async () => {
  const store = fakeStore({});
  const { doc, host: h } = mount();
  const nudges: unknown[][] = [];
  const d = await openStationsDialog({ doc, store, host: { characters: { list: async () => [] }, clock: { now: () => NOW } } as never, root: h, packs: async () => packs, onClose() {}, nudge: async (...a) => { nudges.push(a); } });
  d.input.value = 'Talvik II';
  d.input.fire('input');
  d.input.fire('keydown', { key: 'Enter', preventDefault() {} } as never);
  await new Promise((r) => setTimeout(r, 0));
  const writes = (store as unknown as { writes: Array<{ name: string; statements: unknown[] }> }).writes;
  assert.equal(writes[0]!.name, 'stations.add');
  assert.equal(writes[0]!.statements.length, 1, 'the watch row only');
  assert.deepEqual(nudges, [], 'no character: no job is nudged');
  d.close();
});

test('the search hides the five hubs, and the store refuses them as well', async () => {
  const hub = [...HUB_STATION_IDS][0]!;
  assert.deepEqual(searchStations(packs, 'Hub 6', new Set()), []);
  const store = fakeStore({});
  const { addWatchStation } = await import('../src/store/stations.js');
  assert.deepEqual(await addWatchStation(store, { locationId: hub, kind: 'station', regionId: 13, now: NOW }), { ok: false, reason: 'hub' });
});

test('the dialog model: the age of a book, "not read yet", and the places of open orders not added yet (hubs and added stations left out)', async () => {
  const hub = [...HUB_STATION_IDS][0]!;
  const store = fakeStore({
    'stations.watched': [[100, 'station', 10, 1], [101, 'station', 11, 1]],
    'orders.stationAge': [[100, (NOW - 9 * MIN) / 1000]],
    'orders.places': [[100, 4], [hub, 9], [102, 2], [103, 1], [999, 1]],
  });
  const m = await stationsModel({ store, host: { characters: { list: async () => [] }, clock: { now: () => NOW } } as never }, packs);
  assert.deepEqual(m.watched.map((w) => [w.id, w.state.text]), [[100, 'Book 9 min old'], [101, S52.dialog.notRead]]);
  assert.deepEqual(m.where.map((w) => [w.id, w.sub]), [[102, 'Talvik · Sample Region · 2 orders'], [103, 'Talvikko · Placeholder Reach · 1 order']]);
});

// ---- a double press on Stations… opens one dialog ----------------------------------------------------------------------------
import { fakeHost } from './fakes/host.js';
import { openStore } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { createBusinessPage } from '../src/pages/business-page.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B, T0 } from './fixtures/worth.js';

test('page: pressing Stations… twice before the dialog is open opens one dialog', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  const store = await openStore(h.db);
  seedWorth(h.db, worthFixture());
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('outbid_on', '1')").run();
  const dom = makeDom();
  const main = dom.doc.createElement('div');
  const page = createBusinessPage({ host: h, store, doc: dom.doc, shell: { main, announcer: { polite() {} } } as never, events: new EventBus() });
  page.show('orders');
  await h.clock.advance(200);
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
  const opener = byClass(byClass(main, 'as-banner')[0]!, 'as-btn')[0]!;
  assert.equal(opener.textContent, S52.stations);
  opener.click();
  opener.click();
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
  assert.equal(byClass(main, 'as-dlg').length, 1, 'one dialog');
  page.stop();
});

// ---- a re-read while the Stations dialog is open ------------------------------------------------------------------------------
/** The Orders tab with the marks on and no station watched: the notice with Stations…; the dialog goes into the `.as` root, outside the tab panel. */
async function pageRig() {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  const store = await openStore(h.db);
  seedWorth(h.db, worthFixture());
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('outbid_on', '1')").run();
  const dom = makeDom();
  const root = dom.doc.createElement('div');
  const main = dom.doc.createElement('div');
  root.appendChild(main);
  const events = new EventBus();
  const page = createBusinessPage({ host: h, store, doc: dom.doc, shell: { root, main, announcer: { polite() {} } } as never, events });
  const settle = async (): Promise<void> => { await h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  page.show('orders');
  await settle();
  // a station is added (the dialog's add, or another window's): the page sees it at its next read
  const addStation = (): void => { h.db.raw.prepare("INSERT INTO watch_station (location_id, kind, region_id, added_at) VALUES (60000001, 'station', 10000002, 1)").run(); };
  const stationBookEnd = (e: Record<string, unknown>): void => events.emit({ type: 'run-end', job: { ownerCharId: CHAR_A, kind: 'station_book', subjectId: 0 }, errorCode: null, state: 'ok', result: 'ok', ...e } as never);
  return { h, dom, root, main, page, settle, addStation, stationBookEnd };
}

test('page: the Stations dialog closes after a re-read took its opener (the notice went): the focus lands on the checked switch radio, never on body', async () => {
  const { dom, root, main, page, settle, addStation, stationBookEnd } = await pageRig();
  const opener = byClass(byClass(main, 'as-banner')[0]!, 'as-btn')[0]!;
  assert.equal(opener.textContent, S52.stations);
  opener.focus();
  opener.click();
  await settle();
  assert.equal(byClass(root, 'as-dlg').length, 1, 'the dialog is open');
  addStation();
  stationBookEnd({}); // the nudged station-book cycle ends while the dialog is open: the tab reads again
  await settle();
  assert.equal(byClass(main, 'as-banner').length, 0, 'the notice went with the re-read');
  assert.ok(opener.isDetached(), 'its Stations… button left the page');
  assert.equal(page.closeDialog(), true);
  const on = byClass(byClass(main, 'as-prefs')[0]!, 'as-seg')[0]!.childNodes.filter((c) => c.nodeType === 1)[1] as FakeNode;
  assert.equal(on.getAttribute('aria-checked'), 'true');
  assert.equal(dom.doc.activeElement, on, 'the switch radio that is checked');
  await settle(); // the close's own re-read keeps it there
  assert.equal(dom.doc.activeElement, on);
  page.stop();
});

test('page: the Stations dialog closes with its opener still on the page: the focus goes back to the opener', async () => {
  const { dom, main, page, settle } = await pageRig();
  const opener = byClass(byClass(main, 'as-banner')[0]!, 'as-btn')[0]!;
  opener.focus();
  opener.click();
  await settle();
  assert.equal(page.closeDialog(), true);
  assert.equal(dom.doc.activeElement, opener);
  page.stop();
});

test('page: a failed station-book run (bad_params) reads the Orders tab again, so the marks show its stop', async () => {
  const { main, page, settle, addStation, stationBookEnd } = await pageRig();
  assert.equal(byClass(main, 'as-banner').length, 1, 'the notice: no station yet');
  addStation();
  stationBookEnd({ result: 'failed', state: 'error', errorCode: 'bad_params' });
  await settle();
  assert.equal(byClass(main, 'as-banner').length, 0, 'the tab was read again');
  page.stop();
});
