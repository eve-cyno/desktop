// The structure frames of design/board-m4-orders-2026-11-14.html (design-m4-orders.test.ts leaves them out): the structure rows of the Stations dialog, the ask,
// the row states, the structure cell of the Market column, and the add-structure flow (the one-item ask only when declined, then characters.open({ characterId }), never reauth).
// The dialog is drawn from the page's own read (pages/stations-page.ts on a real store), so the model, not a hand-made one, is what the board is compared with.
// Structure ids and names are invented (outside the real ranges); systems and regions are game words of the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createOrdersView, type OrderLine, type OrdersHost, type OrderMark } from '../src/view/orders.js';
import { openStations } from '../src/view/stations.js';
import { openStationsDialog, stationsModel } from '../src/pages/stations-page.js';
import { outbidModel } from '../src/pages/business-page.js';
import { stationMarks, bookKey } from '../src/logic/ordermarks.js';
import type { StationPacks } from '../src/logic/stationsearch.js';
import { openStore, type Store } from '../src/store/store.js';
import { STRUCTURE_MARKETS_SCOPE } from '../src/store/stations.js';
import { OUTBID_TEXT, S52 } from '../src/strings.js';
import { fakeHost, type FakeHost } from './fakes/host.js';

const board = loadBoard('m4-orders');
const frame = (cap: string): BNode => frameByCaption(board, cap).root;
const OPTS = { ids: false };
const sameShape = (want: BNode, got: FakeNode, what: string): void => assert.deepEqual(diffShapes(shapeOfBoard(want, OPTS), shapeOfFake(got, OPTS)), [], what);
const sameText = (want: BNode, got: FakeNode, what: string): void => assert.deepEqual(textsOf(got), textsOf(want), what);
const MIN = 60_000;
const NOW = Date.parse('2026-11-14T14:40:00Z');

// ---- the world of the board's dialog frames -----------------------------------------------------------------------------------------
const ASTER = 9001, CORVA = 9002;
const UDOVEN = 60_000_001, TALVIK = 60_000_002, HESK = 60_000_003, BRENNIK = 9_990_000_000_700; // invented station ids (Brennik sorts after the two structures, as in the row-states frame)
const KESSRA = 9_990_000_000_601, CORVA_F = 9_990_000_000_602; // invented structure ids
const packs: StationPacks = {
  types: {
    stationIds: () => new Set([UDOVEN, TALVIK, HESK, BRENNIK]),
    station: (id) => ({
      [UDOVEN]: { name: 'Udoven VII - Placeholder Trade Hub', systemId: 1 }, [TALVIK]: { name: 'Talvik II - Sample Mining Station', systemId: 2 },
      [HESK]: { name: 'Hesk II - Sample Freight Terminal', systemId: 3 }, [BRENNIK]: { name: 'Brennik III - Moon 1 - Placeholder Depot', systemId: 4 },
    } as Record<number, { name: string; systemId: number }>)[id],
  },
  universe: {
    system: (id) => ({
      1: { name: 'Udoven', regionId: 10 }, 2: { name: 'Talvik', regionId: 11 }, 3: { name: 'Hesk', regionId: 10 }, 4: { name: 'Brennik', regionId: 12 },
      5: { name: 'Kessra', regionId: 11 }, 6: { name: 'Corva', regionId: 11 },
    } as Record<number, { name: string; regionId: number }>)[id],
    regionName: (id) => ({ 10: 'Example Expanse', 11: 'Sample Region', 12: 'Placeholder Reach' } as Record<number, string>)[id],
  },
};
const KESSRA_NAME = 'Kessra IV - Moon 3 - Sample Logistics Depot';
const CORVA_NAME = 'Corva Fortizar - Example Citadel';

interface World { h: FakeHost; store: Store }
async function world(o: { permissions?: { optional: string[]; granted: string[] } } = {}): Promise<World> {
  const h = fakeHost({ start: NOW, characters: [{ id: ASTER, name: 'Aster Quill' }, { id: CORVA, name: 'Corva Lune' }], timeZone: 'UTC', ...(o.permissions ? { permissions: o.permissions } : {}) });
  const store = await openStore(h.db);
  return { h, store };
}
const sql = (w: World, text: string, ...p: Array<string | number>): void => { w.h.db.raw.prepare(text).run(...p); };
const watch = (w: World, id: number, kind: 'station' | 'structure', region: number): void => sql(w, 'INSERT INTO watch_station (location_id, kind, region_id, added_at) VALUES (?, ?, ?, ?)', id, kind, region, NOW / 1000);
const book = (w: World, id: number, ageMin: number): void => sql(w, 'INSERT INTO station_book (location_id, type_id, best_sell, best_buy, sell_volume, buy_volume, as_of, fetched_at) VALUES (?, 1, 5, 4, 1, 1, ?, ?)', id, (NOW - ageMin * MIN) / 1000, NOW / 1000);
const order = (w: World, owner: number, id: number, loc: number): void => sql(w,
  `INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total, state, first_seen_at, last_seen_at, is_corporation)
   VALUES (?, ?, ?, 37, ?, 11, 10, 0, 10, 10, 'open', ?, ?, 0)`, owner, owner, id, loc, NOW, NOW);
const structure = (w: World, id: number, name: string, system: number): void => sql(w, "INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, 'ok', ?, ?, 35834, ?, ?)", ASTER, id, name, system, NOW, NOW);
const status = (w: World, id: number, value: string): void => sql(w, 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', `structure_status:${id}`, value);
const noRun = async () => ({ watched: [], where: [] });

async function dialogOf(w: World, declined = false) {
  const { doc } = makeDom();
  const host = doc.createElement('div');
  const model = await stationsModel({ store: w.store, host: w.h }, packs, declined);
  const d = openStations(doc, { host, model, suggest: () => [], onAdd: noRun, onRemove: noRun });
  return { d, model, doc };
}
const rowsOf = (n: BNode): BNode[] => findAll(n, 'as-colrow');
const same = (want: BNode[], got: FakeNode[], what: string): void => {
  assert.equal(got.length, want.length, `${what}: row count`);
  want.forEach((r, i) => { sameShape(r, got[i]!, `${what} ${i}`); sameText(r, got[i]!, `${what} ${i} text`); });
};

// ---- the structure rows ----------------------------------------------------------------------------------------------------------------------
test('SD-1: the structure row (Needs structure markets) among the added stations; the places of orders list the other two, the added structure is not offered again', async () => {
  const w = await world();
  watch(w, UDOVEN, 'station', 10); book(w, UDOVEN, 9);
  watch(w, TALVIK, 'station', 11);
  watch(w, KESSRA, 'structure', 11); structure(w, KESSRA, KESSRA_NAME, 5); status(w, KESSRA, 'no_scope');
  order(w, ASTER, 1, KESSRA); // the structure is also a place of an order: added, so not offered again
  for (const [i, loc] of [HESK, HESK, HESK, BRENNIK].entries()) order(w, ASTER, 10 + i, loc);
  const { d } = await dialogOf(w);
  const f = frame('SD-1');
  same(rowsOf(f), byClass(d.root, 'as-colrow'), 'SD-1 row');
  assert.equal(byClass(d.root, 'as-lab')[0]!.textContent, 'Your stations · 3');
});

// ---- the ask ----------------------------------------------------------------------------------------------------------------------
test('SD-5: the ask: the banner (lock, text with the bold structure markets, one Turn on per character with orders there, Not now), then the same rows', async () => {
  const w = await world();
  watch(w, UDOVEN, 'station', 10); book(w, UDOVEN, 9);
  watch(w, KESSRA, 'structure', 11); structure(w, KESSRA, KESSRA_NAME, 5); status(w, KESSRA, 'no_scope');
  order(w, ASTER, 1, KESSRA); order(w, CORVA, 2, KESSRA);
  for (const [i, loc] of [HESK, HESK, HESK, BRENNIK].entries()) order(w, ASTER, 10 + i, loc);
  const { d } = await dialogOf(w);
  const f = frame('SD-5');
  const want = findAll(f, 'as-banner')[0]!;
  const got = byClass(d.root, 'as-banner');
  assert.equal(got.length, 1);
  sameShape(want, got[0]!, 'SD-5 banner');
  sameText(want, got[0]!, 'SD-5 banner text');
  assert.equal(got[0]!.getAttribute('role'), 'alert');
  same(rowsOf(f), byClass(d.root, 'as-colrow'), 'SD-5 row');
  // the banner sits between the help and the list, as a direct child of the body, like the board
  const body = byClass(d.root, 'as-dlg-b')[0]!;
  const kids = body.childNodes.filter((c) => c.nodeType === 1) as FakeNode[];
  assert.deepEqual(kids.slice(0, 2).map((k) => k.getAttribute('class')), ['as-help', 'as-banner']);
  // Not now dismisses the ask and nothing else: the structure stays in the list
  const buttons = byClass(got[0]!, 'as-btn');
  assert.deepEqual(buttons.map((b) => b.getAttribute('class')), ['as-btn sm primary', 'as-btn sm', 'as-btn sm']);
  buttons[2]!.click();
  assert.equal(byClass(d.root, 'as-banner').length, 0);
  assert.equal(byClass(d.root, 'as-colrow').length > 1, true);
});

test('SD-5: a structure no character has on and a character list of one: the text says "has"; no character at the structure names every character', async () => {
  const w = await world();
  watch(w, KESSRA, 'structure', 11); structure(w, KESSRA, KESSRA_NAME, 5); status(w, KESSRA, 'no_scope');
  order(w, CORVA, 2, KESSRA);
  const one = await dialogOf(w);
  assert.equal(textsOf(byClass(one.d.root, 'as-banner')[0]!.childNodes.find((c) => (c as FakeNode).tagName === 'p' || (c as FakeNode).tagName === 'P') as FakeNode).join(' '), `${KESSRA_NAME} is a structure. To read its market, turn on structure markets for a character that can dock there. Corva Lune has orders there.`.replace(/\s+/g, ' '));
  sql(w, 'DELETE FROM market_order');
  const none = await dialogOf(w);
  assert.deepEqual(byClass(byClass(none.d.root, 'as-banner')[0]!, 'as-btn').map((b) => b.textContent), ['Turn on for Aster Quill…', 'Turn on for Corva Lune…', 'Not now']);
});

// ---- the row states ----------------------------------------------------------------------------------------------------------------------
test('SD-6: the row states: structure markets on for a character (no book yet), refused by every character, a fresh book; no banner for them', async () => {
  const w = await world();
  watch(w, UDOVEN, 'station', 10); book(w, UDOVEN, 9);
  watch(w, KESSRA, 'structure', 11); structure(w, KESSRA, KESSRA_NAME, 5); status(w, KESSRA, `on:${ASTER}`);
  watch(w, CORVA_F, 'structure', 11); structure(w, CORVA_F, CORVA_NAME, 6); status(w, CORVA_F, 'no_access');
  watch(w, BRENNIK, 'station', 12); book(w, BRENNIK, 9);
  const { d } = await dialogOf(w);
  const f = frame('SD-6');
  same(rowsOf(f), byClass(d.root, 'as-colrow'), 'SD-6 row');
  assert.equal(byClass(d.root, 'as-banner').length, 0);
  assert.equal(byClass(d.root, 'as-lab')[0]!.textContent, 'Your stations · 4');
});

test('the states never invent a text: the strings are the board\'s, and an unnamed structure shows the place label of the list', async () => {
  const f = frame('SD-6');
  const board6 = new Set(findAll(f, 'as-st').map((s) => textsOf(s).join('')));
  for (const t of [S52.dialog.noAccess, S52.dialog.structureOn('Aster Quill')]) assert.ok(board6.has(t), t);
  assert.ok(new Set(findAll(frame('SD-1'), 'as-st').map((s) => textsOf(s).join(''))).has(S52.dialog.needsStructureMarkets));
  assert.equal(S52.dialog.noAccess, OUTBID_TEXT.noMarketAccess);
  const w = await world();
  watch(w, KESSRA, 'structure', 11); // no name lookup reached it
  const { model } = await dialogOf(w);
  assert.equal(model.watched[0]!.name, 'Unknown structure · #0601');
  assert.equal(model.watched[0]!.sub, 'structure');
});

// ---- the structure cell ----------------------------------------------------------------------------------------------------------------------
test('OA-3: an order at a structure that refused every character has the board\'s dash cell (text, tooltip, accessible name); a structure with a book marks like a station', async () => {
  const f = frame('OA-3');
  const wantCell = findAll(f, 'as-cell').filter((c) => c.attrs.role === 'gridcell' && c.attrs['aria-colindex'] === '4' && c.attrs['aria-label'] === OUTBID_TEXT.noMarketAccess)[0]!;
  assert.ok(wantCell);
  const { doc } = makeDom();
  const main = doc.createElement('div');
  main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel'); main.setAttribute('aria-label', 'Orders');
  const noop: OrdersHost = { outbid: { onSwitch() {}, onStations() {}, onHelp() {} } };
  const view = createOrdersView(doc, main, noop);
  const l: OrderLine = {
    id: 1, buy: false, price: 100, remain: 1, total: 1, item: 'Hobgoblin II', place: KESSRA_NAME, region: 'Sample Region', issuedAt: NOW - 3_600_000, expiresAt: NOW + 86_400_000,
    owner: 'Aster Quill', state: 'open', ownerSince: null, escrow: null,
  };
  const marks = stationMarks([{ key: l, typeId: 1, input: { isBuy: false, price: 100, locationId: KESSRA, issuedAtMs: NOW - 3_600_000, corporation: false } }],
    { watched: new Set([KESSRA]), books: new Map(), stop: null, noAccess: new Set([KESSRA]), now: NOW, placeName: () => KESSRA_NAME });
  assert.deepEqual(marks.get(l), { kind: 'dash', tip: OUTBID_TEXT.noMarketAccess });
  view.render({ rows: [l], notGranted: 0, foot: { sell: 0, escrow: 0 }, time: { basis: 'utc', now: NOW, timeZone: 'UTC' }, outbid: { on: true, stations: 1, marks } });
  const cell = byClass(main, 'as-cell').filter((c) => c.getAttribute('role') === 'gridcell' && c.getAttribute('aria-colindex') === '4')[0]!;
  assert.equal(cell.getAttribute('aria-label'), wantCell.attrs['aria-label']);
  assert.deepEqual(cell.childNodes.filter((k) => k.nodeType === 1).map((k) => shapeOfFake(k as FakeNode, OPTS)), wantCell.kids.filter((k) => k.tag !== '#text').map((k) => shapeOfBoard(k, OPTS)));
  assert.deepEqual(textsOf(cell), textsOf(wantCell));
  // the legend row of the board says the same words
  const dd = findAll(frame('OA-5 The marks'), 'as-legend')[0]!.kids.filter((k) => k.tag === 'dd').map((k) => textsOf(k).join(''));
  assert.ok(dd.some((t) => t === 'The structure refused every character that may see it; tried again after 6 h.'));
  // a structure with a book marks like a station
  const withBook = stationMarks([{ key: l, typeId: 1, input: { isBuy: false, price: 100, locationId: KESSRA, issuedAtMs: NOW - 3_600_000, corporation: false } }],
    { watched: new Set([KESSRA]), books: new Map([[bookKey(KESSRA, 1), { bestSell: 90, bestBuy: null, asOf: (NOW - 9 * MIN) / 1000 }]]), stop: null, noAccess: new Set(), now: NOW, placeName: () => KESSRA_NAME });
  assert.equal(withBook.get(l)!.kind, 'outbid');
});

test('page: marks read the structure statuses: the order model gives the dash for a structure with status no_access, a shimmer for no_scope, a mark for a held book', async () => {
  const w = await world();
  watch(w, KESSRA, 'structure', 11); status(w, KESSRA, 'no_access');
  watch(w, CORVA_F, 'structure', 11); status(w, CORVA_F, 'no_scope');
  sql(w, "INSERT OR REPLACE INTO meta (key, value) VALUES ('outbid_on', '1')");
  const mk = (id: number): OrderLine => ({ id, buy: false, price: 100, remain: 1, total: 1, item: 'X', place: 'P', region: 'R', issuedAt: NOW - 3_600_000, expiresAt: NOW + 1, owner: 'O', state: 'open', ownerSince: null, escrow: null });
  const a = mk(1), b = mk(2);
  const model = await outbidModel(w.store, [a, b], [
    { type_id: 1, location_id: KESSRA, is_corporation: 0, holder_id: 1, owner_char_id: 1 }, { type_id: 1, location_id: CORVA_F, is_corporation: 0, holder_id: 1, owner_char_id: 1 },
  ] as never, new Map(), NOW);
  assert.equal(model.stations, 2, 'structures count as watched places');
  assert.deepEqual(model.marks.get(a), { kind: 'dash', tip: OUTBID_TEXT.noMarketAccess });
  assert.deepEqual(model.marks.get(b), { kind: 'pending' });
});

// ---- the add flow ------------------------------------------------------------------------------------------------------------------
async function flow(declined: boolean, answer: 'granted' | 'declined' = 'granted') {
  const w = await world({ permissions: { optional: [STRUCTURE_MARKETS_SCOPE], granted: declined ? [] : [STRUCTURE_MARKETS_SCOPE] } });
  w.h.permissions.answer = answer;
  watch(w, KESSRA, 'structure', 11); structure(w, KESSRA, KESSRA_NAME, 5);
  order(w, ASTER, 1, KESSRA); order(w, CORVA, 2, KESSRA);
  if (!declined) status(w, KESSRA, 'no_scope'); // the group is allowed for the plugin; no character has it on
  const { doc } = makeDom();
  const root = doc.createElement('div');
  const d = await openStationsDialog({ doc, store: w.store, host: w.h, root, packs: async () => packs, onClose() {}, nudge: async () => {} });
  return { w, d };
}
const turnOnFor = (d: { root: FakeNode }, who: string): FakeNode => byClass(d.root, 'as-btn').find((b) => b.textContent === `Turn on for ${who}…`)!;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

test('S52 add, declined branch: the one-item ask (permissions.request with only structure_markets), then characters.open({ characterId }) for that character, never reauth', async () => {
  const { w, d } = await flow(true);
  assert.equal(byClass(d.root, 'as-banner').length, 1, 'declined and no cycle yet: the ask is there');
  turnOnFor(d, 'Corva Lune').click();
  await settle();
  assert.deepEqual(w.h.permissions.requests, [[STRUCTURE_MARKETS_SCOPE]], 'the one-item ask, nothing else');
  assert.deepEqual(w.h.characters.opened, [{ characterId: CORVA }], 'only the character; no reauth key at all');
  assert.equal('reauth' in w.h.characters.opened[0]!, false);
});

test('S52 add, declined branch: the user says Not now to the one-item ask: the Characters page is not opened', async () => {
  const { w, d } = await flow(true, 'declined');
  turnOnFor(d, 'Aster Quill').click();
  await settle();
  assert.deepEqual(w.h.permissions.requests, [[STRUCTURE_MARKETS_SCOPE]]);
  assert.deepEqual(w.h.characters.opened, []);
});

test('S52 add, not declined: no permissions.request; characters.open({ characterId }) at once, never reauth: true (C3.2)', async () => {
  const { w, d } = await flow(false);
  assert.equal(byClass(d.root, 'as-banner').length, 1, 'no character has it on: the ask is there');
  turnOnFor(d, 'Aster Quill').click();
  await settle();
  assert.deepEqual(w.h.permissions.requests, [], 'the plugin holds the scope: no ask');
  assert.deepEqual(w.h.characters.opened, [{ characterId: ASTER }]);
  assert.equal('reauth' in w.h.characters.opened[0]!, false);
});

test('S52 add: a structure is added from "Where your orders are" with the region of its system, kind structure, and the engine is nudged; the dialog lists it with its state', async () => {
  const w = await world({ permissions: { optional: [STRUCTURE_MARKETS_SCOPE], granted: [STRUCTURE_MARKETS_SCOPE] } });
  structure(w, KESSRA, KESSRA_NAME, 5);
  order(w, ASTER, 1, KESSRA); order(w, ASTER, 2, KESSRA);
  const { doc } = makeDom();
  const nudges: unknown[][] = [];
  const d = await openStationsDialog({ doc, store: w.store, host: w.h, root: doc.createElement('div'), packs: async () => packs, onClose() {}, nudge: async (...a) => { nudges.push(a); } });
  const where = byClass(d.root, 'as-colrow');
  assert.deepEqual(where.map((r) => textsOf(r).join('|')), [`${KESSRA_NAME}|Kessra · Sample Region · structure · 2 orders|Add`]);
  byClass(where[0]!, 'as-btn')[0]!.click();
  await settle();
  assert.deepEqual(w.h.db.raw.prepare('SELECT location_id, kind, region_id FROM watch_station').all().map((r) => ({ ...(r as object) })), [{ location_id: KESSRA, kind: 'structure', region_id: 11 }]);
  assert.deepEqual(nudges, [['station_book', ASTER, 0]]);
  assert.deepEqual(byClass(d.root, 'as-colrow').map((r) => textsOf(r).join('|')), [`${KESSRA_NAME}|Kessra · Sample Region · structure|${S52.dialog.notRead}|Remove`]);
});

test('a structure the plugin cannot name (no lookup answered) is not offered: it has no system to take a region from', async () => {
  const w = await world();
  order(w, ASTER, 1, KESSRA);
  const m = await stationsModel({ store: w.store, host: w.h }, packs);
  assert.deepEqual(m.where, []);
});
