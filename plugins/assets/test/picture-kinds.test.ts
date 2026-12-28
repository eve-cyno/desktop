// Which picture each list asks for: the type and the kind (`bp` for a blueprint original, `bpc` for a copy, else `icon`). The image server answers 400 for the `icon` of a blueprint,
// and a list that shows the wrong type draws the wrong picture without any error: so every list is checked for both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createIconLoader, setIcons, SETTLE_MS, type IconClock, type TypeIconCall } from '../src/view/icons.js';
import { cellsOf as orderCells, type OrderLine } from '../src/view/orders.js';
import { txnCells } from '../src/view/wallet.js';
import { stockNameCell } from '../src/view/stockpiles.js';
import { orderLines, txnLines } from '../src/pages/business-page.js';
import { searchTypes } from '../src/logic/placesearch.js';
import { shipSections, type ShipChild } from '../src/logic/shipview.js';
import { picVariant } from '../src/logic/pictures.js';
import { createDetails, type DetailData } from '../src/view/details.js';
import { openAddItem } from '../src/view/stockpile-editor.js';
import { decodeTypes } from '../src/logic/typespack.js';
import { decodeUniverse } from '../src/logic/universepack.js';
import type { Packs } from '../src/pages/list-feed.js';
import type { TypesPack } from '../src/logic/typespack.js';
import { typesPackBytes, universePackBytes, T } from './fixtures/packs.js';

const packs = (): Packs => { const t = typesPackBytes(), u = universePackBytes(); return { types: decodeTypes(t, 'test'), universe: decodeUniverse(u, 'test'), typesBytes: t, universeBytes: u }; };
const TIME = { basis: 'local' as const, now: Date.UTC(2026, 11, 27, 12), timeZone: 'UTC' };
const BP = T.drakeBpc; // a blueprint type in the fixture pack (category 9)

test('picVariant: a copy is bpc, a blueprint original bp, everything else icon', () => {
  assert.equal(picVariant(9, true), 'bpc');
  assert.equal(picVariant(9), 'bp');
  assert.equal(picVariant(4), 'icon');
  assert.equal(picVariant(undefined), 'icon');
  assert.equal(picVariant(4, true), 'bpc');
});

const own = { owner_char_id: 1, holder_id: 1 };
const o = () => ({ packs: packs(), places: new Map<number, string>(), names: new Map<number, string>(), since: new Map<number, number>(), clients: new Map<number, string>() });

test('Orders: the line of a market blueprint is an original (bp), a mineral is icon, and each keeps its own type', () => {
  const row = (id: number, type: number) => ({ ...own, order_id: id, type_id: type, is_buy: 0, price: 1, volume_remain: 1, volume_total: 1, location_id: 1, region_id: null, issued_at: null, duration: null, escrow: null });
  const lines = orderLines([row(1, BP), row(2, T.tritanium)], o());
  const icons = lines.map((l) => orderCells(l as OrderLine, TIME)[0]!.icon);
  assert.deepEqual(icons, [{ typeId: BP, variant: 'bp' }, { typeId: T.tritanium, variant: 'icon' }]);
});

test('Transactions: the same, and the cell carries the line\'s own type', () => {
  const row = (id: number, type: number) => ({ ...own, id, at: 1, type_id: type, quantity: 1, unit_price: 1, client_id: 1, location_id: null, is_buy: 0 });
  const lines = txnLines([row(1, BP), row(2, T.pyerite)], o());
  assert.deepEqual(lines.map((l) => txnCells(l, TIME)[2]!.icon), [{ typeId: BP, variant: 'bp' }, { typeId: T.pyerite, variant: 'icon' }]);
});

test('Stockpiles: the Item cell carries the line\'s type and kind', () => {
  const l = { name: 'Drake Blueprint', typeId: BP, variant: 'bp' as const } as never;
  assert.deepEqual(stockNameCell(l).icon, { typeId: BP, variant: 'bp' });
  assert.deepEqual(stockNameCell({ name: 'Isogen', typeId: T.isogen } as never).icon, { typeId: T.isogen, variant: 'icon' });
});

test('add-item search: a blueprint hit is bp, the others icon', () => {
  const hits = searchTypes(packs().types, 'drake');
  assert.deepEqual(hits.map((h) => [h.id, h.variant]).sort(), [[T.drake, 'icon'], [BP, 'bp']].sort());
});

const pack = { type: (id: number) => ({ id, category: id === 1 || id === 2 ? 9 : 4 }) } as unknown as TypesPack;
test('fit lines: a blueprint line is bpc only when every stack of it is a copy', () => {
  const c = (typeId: number, isCopy: boolean): ShipChild => ({ typeId, quantity: 1, flag: 'Cargo', isCopy });
  const v = shipSections([c(1, true), c(1, true), c(2, true), c(2, false), c(3, false)], pack, { book: { fetchedAt: 0 }, prices: new Map(), custom: () => undefined, now: 0, staleHours: 6 });
  const by = new Map(v.sections[0]!.lines.map((l) => [l.typeId, l.variant]));
  assert.deepEqual([by.get(1), by.get(2), by.get(3)], ['bpc', 'bp', 'icon']);
});

function loader() {
  let t = 0, seq = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: IconClock = { now: () => t, setTimeout: (f, ms) => { timers.set(++seq, { at: t + ms, f }); return seq; }, clearTimeout: (h) => { timers.delete(h as number); } };
  const asked: Array<[number, string | undefined]> = [];
  const port: TypeIconCall = async (p) => { asked.push([p.typeId, p.variant]); return 'data:image/png;base64,AA'; };
  const l = createIconLoader(port, { clock });
  const tick = async (ms: number): Promise<void> => { t += ms; for (const [id, v] of [...timers]) if (v.at <= t) { timers.delete(id); v.f(); } for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { l, asked, tick };
}

test('fit lines in the details panel and the add-item list draw the picture of their type and kind', async () => {
  const { l, asked, tick } = loader();
  setIcons(l);
  try {
    const { doc } = makeDom();
    const body = doc.createElement('div');
    const ship = { sections: [{ title: 'Cargo', lines: [{ typeId: 11, quantity: 1, variant: 'bpc' as const }, { typeId: 12, quantity: 3, variant: 'icon' as const }] }], modules: 0, isk: 0, unpriced: 0, names: new Map<number, string>() };
    const fields = { row: 1, itemId: 5, typeId: 99, variant: 'icon', state: 'fresh', cells: { name: 'Drake', category: 'Ship' }, labels: {}, titles: {}, quantity: 1, single: true, copy: false, customName: null, owner: { holder: 1, ownerId: 1, name: 'A', dataAsOf: null }, attention: false, place: null, unitVolume: 1 } as unknown as DetailData;
    const d = createDetails(doc, { body, client: { detail: async () => fields, find: async () => fields, ship: async () => ship } as never, env: { time: () => TIME, priceFetchedAt: () => 0, customSetAt: () => null } as never });
    await d.open(1);
    await tick(SETTLE_MS + 10);
    assert.deepEqual(asked.filter(([id]) => id !== 99).sort((a, b) => a[0] - b[0]), [[11, 'bpc'], [12, 'icon']]);
    asked.length = 0;
    const root = doc.createElement('div');
    openAddItem(doc, { host: root, stockpiles: [{ id: 5, name: 'Kit' }], stockpileId: 5, type: null, searchTypes: () => [{ id: 21, name: 'Drake Blueprint', group: 'BP', variant: 'bp' }, { id: 22, name: 'Isogen', group: 'Mineral', variant: 'icon' }], onAdd: async () => {} });
    const input = byClass(root, 'as-input').find((i: FakeNode) => i.tagName === 'input' && (i.getAttribute('aria-label') ?? '').length > 0 && i.getAttribute('autocomplete') === 'off')!;
    input.value = 'dr'; input.fire('input');
    await tick(SETTLE_MS + 10);
    assert.deepEqual(asked.sort((a, b) => a[0] - b[0]), [[21, 'bp'], [22, 'icon']]);
  } finally { setIcons(null); }
});

test('SKINs (91) and relics (34) have no picture to ask for: variant none, everywhere the kind is decided', () => {
  assert.equal(picVariant(91), 'none');
  assert.equal(picVariant(34), 'none');
  assert.equal(picVariant(4), 'icon');
  assert.equal(picVariant(9), 'bp');
});
