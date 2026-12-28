// The Prices panel on the fake DOM. Asserts compare strings and attribute values only: never a DOM node with deepEqual
// (cyclic nodes, the 2026-10-30 OOM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { AS_OF, FakeData, OrdersBook, hubTable, order } from './fakes/data.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache } from '../src/prices/cache.js';
import { mountPrices } from '../src/ui/prices.js';
import { priceCell, priceTip } from '../src/ui/item.js';
import type { MarketView } from '../src/ui/item.js';
import type { Depth, LadderStep } from '../src/prices/depth.js';
import type { StructureCell } from '../src/prices/structure.js';

const T0 = Date.parse(AS_OF) + 60_000;
const CHAR = 90000001;
const TRIT = 34, PYE = 35, MEX = 36, HURRICANE = 641, WHALE = 700, LEVIATHAN = 701, BOWHEAD = 702;
const NAMES: Record<number, string> = { [TRIT]: 'Tritanium', [PYE]: 'Pyerite', [MEX]: 'Mexallon', [HURRICANE]: 'Hurricane', [WHALE]: 'Whale', [LEVIATHAN]: 'Leviathan', [BOWHEAD]: 'Bowhead' };
const BIG_UNIT = 900719925474099n; // 9 007 199 254 740.99 ISK in hundredths (under 2^53); times 11 it passes 2^53 and is odd, so a Number cannot hold it

function fakeEngine(calls: { search: unknown[]; recipe: unknown[] } = { search: [], recipe: [] }) {
  const recipes: Record<number, unknown> = {
    [HURRICANE]: { typeId: HURRICANE, name: 'Hurricane', blueprint: 10000, marketOnly: false, activities: [{ kind: 'manufacturing', activity: 1, inputs: [{ typeId: TRIT, quantity: 1000 }, { typeId: PYE, quantity: 500 }, { typeId: MEX, quantity: 100 }] }] },
    [WHALE]: { typeId: WHALE, name: 'Whale', blueprint: 10001, marketOnly: false, activities: [{ kind: 'manufacturing', activity: 1, inputs: [{ typeId: TRIT, quantity: 11 }] }] },
    // The client reviver turns every integer above 2^53 into a bigint; it may hand a small one as a bigint too.
    [LEVIATHAN]: { typeId: LEVIATHAN, name: 'Leviathan', blueprint: 10002, marketOnly: false, activities: [{ kind: 'manufacturing', activity: 1, inputs: [
      { typeId: TRIT, quantity: 5n }, { typeId: PYE, quantity: 2n ** 53n + 1n }, { typeId: MEX, quantity: 100 }] }] },
    // Two inputs of one type, each a safe integer, whose sum passes 2^53.
    [BOWHEAD]: { typeId: BOWHEAD, name: 'Bowhead', blueprint: 10003, marketOnly: false, activities: [{ kind: 'manufacturing', activity: 1, inputs: [
      { typeId: TRIT, quantity: Number.MAX_SAFE_INTEGER }, { typeId: TRIT, quantity: 2n }] }] },
  };
  return {
    calls,
    async search(p: unknown) {
      calls.search.push(p);
      const text = String((p as { text: string }).text).toLowerCase();
      return Object.keys(recipes).map(Number).filter((id) => NAMES[id]!.toLowerCase().includes(text)).map((id) => ({ typeId: id, name: NAMES[id], group: id === WHALE ? 'Titan' : 'Combat Battlecruiser', category: 'Ship' }));
    },
    async recipe(p: unknown) {
      calls.recipe.push(p);
      const id = (p as { typeId: number }).typeId;
      if (id === 999) throw Object.assign(new Error('engine down'), { code: 'engine_error' });
      return recipes[id] ?? { typeId: id, name: NAMES[id] ?? `Type ${id}`, blueprint: 0, marketOnly: true, activities: [] };
    },
  };
}

function rig(o: { latencyMs?: number; data?: null; table?: unknown } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const clock = new FakeClock(T0);
  const broker = new FakeBroker(clock, o.latencyMs ?? 1_000);
  const book = new OrdersBook(clock, broker);
  const gw = new EsiGateway({ esi: book.port(), clock, timer: clock });
  const data = o.data === null ? undefined : new FakeData(clock, o.table ?? hubTable({ [TRIT]: 4.35, [PYE]: 12.5, [MEX]: 80.01 }), 0);
  const cache = new PriceCache({ gateway: gw, ...(data ? { data } : {}), clock, timer: clock, characterId: CHAR });
  const calls = { search: [] as unknown[], recipe: [] as unknown[] };
  const root = mount(doc.createElement('div')); root.setAttribute('id', 'in-root');
  const view = mountPrices(root as unknown as HTMLElement, { engine: fakeEngine(calls), cache, nowMs: clock.now, timer: clock });
  return { clock, broker, book, data, cache, root, view, calls };
}

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const rows = (root: El): El[] => byT(root, 'material-row');
const rowOf = (root: El, id: number): El => rows(root).find((r) => r.getAttribute('data-id') === String(id))!;
const cellT = (row: El, t: string): string => { const x = byT(row, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!.textContent; };
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

async function pick(r: ReturnType<typeof rig>, text: string, id: number): Promise<void> {
  const input = one(r.root, 'price-search'); input.value = text;
  one(r.root, 'price-search-go').fire('click');
  await flush();
  const hit = byT(r.root, 'search-result').find((h) => h.getAttribute('data-id') === String(id))!;
  assert.ok(hit, 'the product is listed');
  hit.fire('click');
  await flush();
}

test('empty: a search box and the empty message, no materials', () => {
  const r = rig();
  assert.equal(byT(r.root, 'msg-empty').length, 1);
  assert.equal(one(r.root, 'price-search').getAttribute('aria-label'), 'Search a product');
  assert.equal(rows(r.root).length, 0);
});

test('search lists the products; picking one reads its recipe and shows one row per material with the estimate first', async () => {
  const r = rig();
  r.book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  r.book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]);
  r.book.set(MEX, [[order({ order_id: 3, type_id: MEX, price: 80.5 })]]);
  const input = one(r.root, 'price-search'); input.value = 'hurr';
  one(r.root, 'price-search-go').fire('click');
  await flush();
  assert.deepEqual(r.calls.search, [{ text: 'hurr', kind: 'buildable', limit: 20 }]);
  const hits = byT(r.root, 'search-result');
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.textContent.includes('Hurricane'), true);
  assert.equal(hits[0]!.textContent.includes('Combat Battlecruiser'), true);
  assert.equal(rows(r.root).length, 0, 'nothing is priced before a pick');
  hits[0]!.fire('click');
  await flush();
  assert.equal(cellT(one(r.root, 'product'), 'product-name'), 'Hurricane');
  assert.equal(rows(r.root).length, 3);
  // estimate first: the table price, "Fetching depth" while the ESI call is in the air
  const trit = rowOf(r.root, TRIT);
  assert.equal(cellT(trit, 'mat-name'), 'Tritanium');
  assert.equal(cellT(trit, 'mat-qty'), '1,000');
  assert.equal(cellT(trit, 'mat-unit'), '4.35');
  assert.equal(cellT(trit, 'mat-total'), '4,350.00');
  assert.equal(trit.getAttribute('data-s'), 'fetching');
  assert.equal(cellT(trit, 'mat-state'), 'Fetching depth');
  assert.equal(cellT(trit, 'mat-source'), 'hub estimate');
  assert.equal(cellT(trit, 'mat-age'), '1 min ago');
  assert.equal(cellT(one(r.root, 'materials-total'), 'total-amount'), '18,601.00 ISK');
  assert.equal(one(r.root, 'price-line').getAttribute('data-k'), 'fill');
  assert.equal(one(r.root, 'price-line').textContent.includes('0 of 3 types have depth prices'), true);
  // the fake clock moves: the ESI calls land, depth replaces the estimates, ages restart from the fetch time
  await r.clock.advance(1_000);
  await settle();
  const after = rowOf(r.root, TRIT);
  assert.equal(after.getAttribute('data-s'), 'depth');
  assert.equal(cellT(after, 'mat-state'), 'Depth');
  assert.equal(cellT(after, 'mat-source'), 'market depth');
  assert.equal(cellT(after, 'mat-unit'), '4.40');
  assert.equal(cellT(after, 'mat-total'), '4,400.00');
  assert.equal(cellT(after, 'mat-age'), 'just now');
  assert.equal(one(r.root, 'price-line').getAttribute('data-k'), 'settled');
  assert.equal(one(r.root, 'price-line').textContent.includes('All 3 types have depth prices'), true);
});

test('ages come from asOf and fetchedAt: advancing the clock moves them, with no price event', async () => {
  const r = rig({ latencyMs: 200_000 });
  await pick(r, 'hurr', HURRICANE);
  assert.equal(cellT(rowOf(r.root, TRIT), 'mat-age'), '1 min ago');
  await r.clock.advance(120_000);
  assert.equal(cellT(rowOf(r.root, TRIT), 'mat-age'), '3 min ago');
  assert.equal(byT(rowOf(r.root, TRIT), 'mat-age')[0]!.getAttribute('data-old'), null);
  await r.clock.advance(2 * 3_600_000);
  assert.equal(cellT(rowOf(r.root, TRIT), 'mat-age').endsWith('h ago'), true);
  assert.equal(byT(rowOf(r.root, TRIT), 'mat-age')[0]!.getAttribute('data-old'), '1');
});

test('the materials total is the sum of the line totals and is flagged partial while a type has no price', async () => {
  const r = rig({ table: hubTable({ [TRIT]: 4.35, [PYE]: 12.5 }) }); // no Mexallon price
  await pick(r, 'hurr', HURRICANE);
  const mex = rowOf(r.root, MEX);
  assert.equal(cellT(mex, 'mat-unit'), '—');
  const tot = one(r.root, 'materials-total');
  assert.equal(cellT(tot, 'total-amount'), '10,600.00 ISK');
  assert.equal(cellT(tot, 'total-note').includes('1 of 3 types has no price yet; the total is partial.'), true);
});

test('ruling: no_sell_orders shows "No sell orders at Jita 4-4 now"; the estimate is for reference, never the price', async () => {
  const r = rig();
  r.book.set(TRIT, [[]]); r.book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]); r.book.set(MEX, [[order({ order_id: 3, type_id: MEX, price: 80.5 })]]);
  await pick(r, 'hurr', HURRICANE);
  await r.clock.advance(1_000);
  const trit = rowOf(r.root, TRIT);
  assert.equal(cellT(trit, 'mat-unit'), '—');
  assert.equal(cellT(trit, 'mat-total'), '—');
  const note = cellT(trit, 'mat-note');
  assert.equal(note.startsWith('No sell orders at Jita 4-4 now'), true);
  assert.equal(note.includes('4.35'), true, 'the estimate appears as a reference');
  assert.equal(note.includes('for reference only'), true);
  assert.equal(byT(trit, 'mat-error').length, 0);
  // the total leaves the type out, flagged partial: 500 x 12.60 + 100 x 80.50
  assert.equal(cellT(one(r.root, 'materials-total'), 'total-amount'), '14,350.00 ISK');
  assert.equal(cellT(one(r.root, 'materials-total'), 'total-note').includes('1 of 3'), true);
});

test('ruling: estimate_unavailable (developer folder) shows the official-install line and depth prices still fill', async () => {
  const r = rig({ data: null });
  r.book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  r.book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]);
  r.book.set(MEX, [[order({ order_id: 3, type_id: MEX, price: 80.5 })]]);
  await pick(r, 'hurr', HURRICANE);
  const line = one(r.root, 'price-line');
  assert.equal(line.getAttribute('data-k'), 'official');
  assert.equal(line.textContent.includes('Hub estimates need the official install'), true);
  assert.equal(cellT(rowOf(r.root, TRIT), 'mat-unit'), '—', 'no estimate, no price yet');
  assert.equal(rowOf(r.root, TRIT).getAttribute('data-s'), 'fetching', 'no depth, no reason, no failure: fetching');
  assert.equal(cellT(rowOf(r.root, TRIT), 'mat-state'), 'Fetching depth');
  await r.clock.advance(1_000);
  const trit = rowOf(r.root, TRIT);
  assert.equal(trit.getAttribute('data-s'), 'depth');
  assert.equal(cellT(trit, 'mat-unit'), '4.40');
  assert.equal(one(r.root, 'price-line').getAttribute('data-k'), 'settled', 'every type has depth now');
});

test('a failed depth call keeps the estimate, says why and a Try again that asks again after the hold', async () => {
  const r = rig({ latencyMs: 0 });
  r.broker.failNext.push(FakeBroker.error('not_found'));
  r.book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]); r.book.set(MEX, [[order({ order_id: 3, type_id: MEX, price: 80.5 })]]);
  r.book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  await pick(r, 'hurr', HURRICANE);
  await r.clock.advance(0);
  const failedRows = rows(r.root).filter((x) => x.getAttribute('data-s') === 'failed');
  assert.equal(failedRows.length, 1);
  const row = failedRows[0]!;
  assert.equal(cellT(row, 'mat-state'), 'Failed');
  assert.equal(cellT(row, 'mat-error').includes('ESI does not know it'), true);
  assert.equal(cellT(row, 'mat-error').includes('The estimate is kept'), true);
  const hold = new Date(r.clock.now() + 60_000).toISOString().slice(11, 16);
  assert.equal(cellT(row, 'mat-error').includes(`; it tries again at ${hold} UTC`), true, 'the failed row names the time it tries again');
  assert.equal(one(row, 'price-retry').textContent.includes('Try again'), true, 'UX-X-02: the button reads Try again');
  assert.equal(one(row, 'price-retry').getAttribute('disabled'), '', 'Retry is disabled inside the hold');
  assert.equal(byT(row, 'mat-error')[0]!.getAttribute('data-k'), 'bad');
  assert.notEqual(cellT(row, 'mat-unit'), '—', 'the estimate stays as the price');
  const id = Number(row.getAttribute('data-id'));
  const before = r.broker.calls.length;
  one(row, 'price-retry').fire('click');
  await r.clock.advance(0);
  assert.equal(r.broker.calls.length, before, 'inside the 60 s hold a retry asks nothing');
  await r.clock.advance(60_000);
  assert.equal(one(rowOf(r.root, id), 'price-retry').getAttribute('disabled'), null, 'Retry is enabled again after the hold');
  one(rowOf(r.root, id), 'price-retry').fire('click');
  await r.clock.advance(0);
  assert.equal(r.broker.calls.length > before, true, 'after the hold it asks again');
  assert.equal(rowOf(r.root, id).getAttribute('data-s'), 'depth');
});

test('a failed read with a retryAt shows it as a time', async () => {
  const r = rig({ latencyMs: 0 });
  r.data!.reject = Object.assign(new Error('no copy yet'), { code: 'unavailable', retryAt: T0 + 90_000 });
  for (const t of [TRIT, PYE, MEX]) r.book.status.set(t, 500);
  await pick(r, 'hurr', HURRICANE);
  await r.clock.advance(0);
  const row = rowOf(r.root, TRIT);
  assert.equal(row.getAttribute('data-s'), 'failed');
  const err = cellT(row, 'mat-error');
  assert.equal(err.includes('ESI is not answering now'), true);
  assert.equal(err.includes('the hub price list is not answering now'), true, 'the estimate read failed too: its cause is named');
  assert.equal(err.includes('12:02 UTC'), true, 'retryAt as a time');
});

test('money is bigint end to end: a line total above 2^53 reaches the screen digit for digit', async () => {
  const r = rig({ table: hubTable({ [TRIT]: 9007199254740.99 }) });
  assert.notEqual(BigInt(Number(BIG_UNIT * 11n)), BIG_UNIT * 11n, 'the case is past what a Number can hold');
  await pick(r, 'whale', WHALE);
  const trit = rowOf(r.root, TRIT);
  assert.equal(cellT(trit, 'mat-unit'), '9,007,199,254,740.99');
  assert.equal(cellT(trit, 'mat-total'), '99,079,191,802,150.89');
  assert.equal(cellT(one(r.root, 'materials-total'), 'total-amount'), '99,079,191,802,150.89 ISK');
});

test('a bigint quantity is kept: 5n lists the input with 5; one above 2^53 shows an error row, never a skip; a number is unchanged', async () => {
  const r = rig();
  await pick(r, 'levi', LEVIATHAN);
  assert.deepEqual(rows(r.root).map((x) => x.getAttribute('data-id')), [String(TRIT), String(PYE), String(MEX)], 'every input has a row');
  const trit = rowOf(r.root, TRIT);
  assert.equal(cellT(trit, 'mat-qty'), '5');
  assert.equal(cellT(trit, 'mat-unit'), '4.35');
  assert.equal(cellT(trit, 'mat-total'), '21.75');
  const mex = rowOf(r.root, MEX);
  assert.equal(cellT(mex, 'mat-qty'), '100');
  assert.equal(cellT(mex, 'mat-total'), '8,001.00');
  const pye = rowOf(r.root, PYE);
  assert.equal(pye.getAttribute('data-s'), 'failed');
  assert.equal(cellT(pye, 'mat-name'), 'Pyerite');
  assert.equal(cellT(pye, 'mat-qty'), '9,007,199,254,740,993', 'the digits are exact');
  assert.equal(cellT(pye, 'mat-unit'), '—');
  assert.equal(cellT(pye, 'mat-total'), '—');
  assert.equal(cellT(pye, 'mat-state'), 'Failed');
  assert.equal(byT(pye, 'price-retry').length, 0, 'no Retry: asking ESI again cannot help');
  const err = one(pye, 'mat-error');
  assert.equal(err.getAttribute('data-k'), 'bad');
  assert.equal(err.textContent, 'The recipe quantity 9,007,199,254,740,993 is too large to price exactly.');
  const tot = one(r.root, 'materials-total');
  assert.equal(cellT(tot, 'total-amount'), '8,022.75 ISK', 'the error row adds nothing to the total');
  assert.equal(byT(tot, 'total-note').length, 0, 'the error row has its own message; it is not "no price yet"');
  // depth arrives for every type: the error row stays an error row
  await r.clock.advance(1_000);
  await settle();
  assert.equal(rowOf(r.root, PYE).getAttribute('data-s'), 'failed');
  assert.equal(cellT(rowOf(r.root, PYE), 'mat-total'), '—');
});

test('a too-large row is never requested and never holds the price line open', async () => {
  const r = rig();
  r.book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]); r.book.set(MEX, [[order({ order_id: 3, type_id: MEX, price: 80.5 })]]);
  const asked: number[] = [];
  const orig = r.cache.request.bind(r.cache);
  (r.cache as { request: (ids: number[]) => Promise<unknown> }).request = (ids: number[]) => { asked.push(...ids); return orig(ids); };
  await pick(r, 'levi', LEVIATHAN);
  assert.equal(asked.includes(PYE), false, 'the cache is never asked for the too-large type');
  await r.clock.advance(1_000);
  await settle();
  const line = one(r.root, 'price-line');
  assert.equal(line.getAttribute('data-k'), 'settled');
  assert.equal(line.textContent.includes('All 2 types have depth prices.'), true);
  assert.equal(byT(one(r.root, 'materials-total'), 'total-note').length, 0, 'the error row is not "no price yet"');
});

test('two inputs of one type whose sum passes 2^53 give one error row with the exact sum', async () => {
  const r = rig();
  await pick(r, 'bowh', BOWHEAD);
  assert.equal(rows(r.root).length, 1);
  const trit = rowOf(r.root, TRIT);
  assert.equal(trit.getAttribute('data-s'), 'failed');
  assert.equal(cellT(trit, 'mat-qty'), '9,007,199,254,740,993');
  assert.equal(byT(trit, 'mat-error').length, 1);
});

test('a search with no hit keeps the empty message', async () => {
  const r = rig();
  const input = one(r.root, 'price-search'); input.value = 'zzzz';
  one(r.root, 'price-search-go').fire('click');
  await flush();
  assert.equal(byT(r.root, 'search-result').length, 0);
  assert.equal(byT(r.root, 'msg-empty').length, 1);
});

test('typing in the box keeps focus across a price event (the input is not rebuilt)', async () => {
  const r = rig();
  r.book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  await pick(r, 'hurr', HURRICANE);
  const input = one(r.root, 'price-search');
  input.focus();
  await r.clock.advance(1_000);
  assert.equal(one(r.root, 'price-search') === input, true, 'the same node');
  assert.equal(doc.activeElement === input, true, 'still focused');
});

// ---- the price trio and its tooltip (pure markup from a MarketView) ----

const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const MKT = 'Amarr VIII (Oris) - Emperor Family Academy';
const steps = (...l: [bigint, bigint][]): LadderStep[] => l.map(([price, qty]) => ({ price, qty }));
const depthOf = (ladder: LadderStep[], min = 2): Depth => ({ ladder, fetchedAt: ago(min), expiresAt: ago(min - 5), pages: 1 });
// Two orders at 4.20 are one level of 3 400.
const LADDER = steps([420n, 2000n], [420n, 1400n], [421n, 5000n], [425n, 5000n], [430n, 100n]);
const hubCell = (min = 6, unit = 412n, buy: bigint | 'estimate_missing' = 398n) =>
  ({ estimate: { unit, asOf: ago(min), hub: 'jita' as const, book: { buy, sellVolume: 1, buyVolume: 1 } } });
const mv = (o: Partial<MarketView> = {}): MarketView =>
  ({ hubName: 'Jita', marketName: MKT, need: 12_000n, now: NOW, hub: hubCell(), mine: { depth: depthOf(LADDER) }, ...o });

/** The element written as the board writes its markup. */
function html(e: El): string {
  if (e.tag === '#text') return e.text;
  const attrs = [...(e.type ? [['type', e.type]] : []), ...e.attrs].map(([k, v]) => ` ${k}="${v}"`).join('');
  return `<${e.tag}${attrs}>${e.text}${e.kids.map(html).join('')}</${e.tag}>`;
}
const draw = (v: MarketView): El => { (globalThis as { document: unknown }).document = doc; return priceCell(v) as unknown as El; };
const chipOf = (t: string, old = false): string => `<span class="in-agechip" data-t="px-age"${old ? ' data-old="1"' : ''}>${t}</span>`;
const level = (p: string, q: string): string => `<span class="in-lvl" data-t="px-level"><span>${p}</span><span>${q}</span></span>`;
const heads = (m: string): string => `<span class="in-lvl"><span>S · Jita sell 4.12</span>${chipOf('6 min')}</span><span class="in-lvl"><span>B · Jita buy 3.98</span>${chipOf('6 min')}</span><span class="in-lvl"><span>M · ${MKT}</span>${m}</span>`;
const LEVELH = '<span class="in-lvlh">Cheapest levels: price, quantity</span>';
const hubValues = '<span class="in-px-v" data-t="px-sell" title="Jita sell, read 6 min ago"><b>S</b>4.12</span><span class="in-px-v" data-t="px-buy" title="Jita buy, read 6 min ago"><b>B</b>3.98</span>';
const cellHtml = (id: string, mine: string, tip: string, thin = false): string =>
  `<span class="in-pxw"${thin ? ' data-s="thin"' : ''}><button type="button" class="in-px" data-t="px" aria-describedby="${id}">${hubValues}${mine}</button><span class="in-px-tip" role="tooltip" id="${id}" data-t="px-tip">${tip}</span></span>`;
const idOf = (c: El): string => one(c, 'px-tip').getAttribute('id')!;

test('the trio and its tooltip are the board markup, covered: best price with the quantity at it, own ages, covered within N levels', () => {
  const c = draw(mv());
  assert.match(idOf(c), /^in-px-tip-\d+$/);
  assert.equal(html(c), cellHtml(idOf(c),
    '<span class="in-px-v" data-t="px-mine" title="My market, read 2 min ago"><b>M</b>4.20 ×3.4k</span>',
    heads(chipOf('2 min')) + LEVELH + level('4.20', '3,400') + level('4.21', '5,000') + level('4.25', '5,000') + level('4.30', '100')
    + '<span class="in-need" data-t="px-need">Needs 12,000 · covered within 3 levels</span>'));
});

test('one level covering the need is said in the singular', () => {
  assert.equal(one(draw(mv({ need: 3_400n })), 'px-need').textContent, 'Needs 3,400 · covered within 1 level');
});

test('every tooltip has its own id and the button is described by it', () => {
  const a = draw(mv()), b = draw(mv());
  assert.notEqual(idOf(a), idOf(b));
  assert.equal(one(b, 'px').getAttribute('aria-describedby'), idOf(b));
});

test('thin: at most 5 levels, the need not covered within them marks the cell, the value and the line', () => {
  const ladder = [...LADDER, ...steps([431n, 1n], [432n, 999_999n])];
  const c = draw(mv({ need: 20_000n, mine: { depth: depthOf(ladder) } }));
  assert.equal(html(c), cellHtml(idOf(c),
    '<span class="in-px-v" data-t="px-mine" data-s="thin" title="My market, read 2 min ago"><b>M</b>4.20 ×3.4k</span>',
    heads(chipOf('2 min')) + LEVELH + level('4.20', '3,400') + level('4.21', '5,000') + level('4.25', '5,000') + level('4.30', '100') + level('4.31', '1')
    + '<span class="in-need" data-t="px-need" data-s="thin">Needs 20,000 · 13,501 at or under 4.31 · 6,499 short</span>', true));
});

test('empty market: a read with no sell order says so, with the age of the read and no levels', () => {
  const c = draw(mv({ mine: { depth: depthOf([]) } }));
  assert.equal(html(c), cellHtml(idOf(c),
    `<span class="in-px-v" data-t="px-mine" data-s="empty"><b>M</b>No sell orders at ${MKT}</span>`,
    heads(chipOf('2 min')) + `<span class="in-need" data-t="px-need" data-s="empty">Needs 12,000 · No sell orders at ${MKT}</span>`));
});

test('estimate: my market is the hub and its depth is not read yet, so M is the estimate with no quantity', () => {
  const c = draw(mv({ mine: undefined, mineIsHub: true }));
  assert.equal(html(c), cellHtml(idOf(c),
    '<span class="in-px-v" data-t="px-mine" data-s="estimate" title="Estimate, order depth not read yet"><b>M</b>4.12</span>',
    heads(chipOf('estimate'))));
});

test('off: another market with no depth (a structure state, a failure, nothing read) shows a dash, never the hub estimate', () => {
  const cell = { structureId: 1, typeId: 34, pending: false };
  const mines: (StructureCell | undefined)[] = [undefined, cell, { ...cell, state: 'no_access', retryAt: ago(-15) },
    { ...cell, state: 'failed', error: { code: 'deny_limit', at: ago(0) }, retryAt: ago(-5) }];
  for (const mine of mines) {
    const c = draw(mv({ mine }));
    assert.equal(html(c), cellHtml(idOf(c),
      `<span class="in-px-v" data-t="px-mine" data-s="off" title="No prices from ${MKT}"><b>M</b>—</span>`, heads('')));
  }
});

test('depth wins over the estimate, and stays shown beside an error and past its expiry, with its own old age', () => {
  const mine = { depth: depthOf(LADDER, 180), error: { code: 'esi_502', at: ago(1) } };
  const c = draw(mv({ mine, mineIsHub: true }));
  assert.equal(one(c, 'px-mine').textContent, 'M4.20 ×3.4k');
  assert.equal(one(c, 'px-mine').getAttribute('title'), 'My market, read 3 h ago');
  const ages = byT(c, 'px-age');
  assert.equal(ages.map((a) => `${a.textContent}:${a.getAttribute('data-old')}`).join(' '), '6 min:null 6 min:null 3 h:1');
});

test('ages come from the injected now: just now, and old past one hour on the hub values', () => {
  const c = draw(mv({ hub: hubCell(0), mine: { depth: depthOf(LADDER, 0) } }));
  assert.equal(one(c, 'px-sell').getAttribute('title'), 'Jita sell, read just now');
  assert.equal(byT(c, 'px-age').map((a) => a.textContent).join(' '), 'just now just now just now');
  const old = draw(mv({ hub: hubCell(120) }));
  assert.equal(byT(old, 'px-age').map((a) => a.getAttribute('data-old') ?? '-').join(''), '11-');
});

test('a hub with buy orders only: S is a dash with no age, B is shown; the other way round and no hub answer at all', () => {
  const book = { buy: 398n, sellVolume: 0, buyVolume: 1 };
  const buyOnly = draw(mv({ hub: { buyOnly: { asOf: ago(6), hub: 'jita', book } }, mineIsHub: true, mine: undefined }));
  assert.equal(one(buyOnly, 'px-sell').textContent, 'S—');
  assert.equal(one(buyOnly, 'px-sell').getAttribute('title'), null);
  assert.equal(one(buyOnly, 'px-buy').textContent, 'B3.98');
  assert.equal(one(buyOnly, 'px-mine').getAttribute('data-s'), 'off', 'no estimate to stand in for M');
  assert.equal(byT(buyOnly, 'px-age').length, 1);
  const noBuy = draw(mv({ hub: hubCell(6, 412n, 'estimate_missing') }));
  assert.equal(one(noBuy, 'px-buy').textContent, 'B—');
  assert.equal(one(noBuy, 'px-buy').getAttribute('title'), null);
  const none = draw(mv({ hub: undefined, mine: undefined }));
  assert.equal(one(none, 'px').textContent, 'S—B—M—');
  assert.equal(byT(none, 'px-age').length, 0);
});

test('an order book of the hub that was read gives S and B its best orders and its own age; an empty side is a dash, and one that was not read stays with the hub table', () => {
  const book: Depth = { ...depthOf(steps([415n, 10n], [420n, 90n]), 2), buyLadder: steps([401n, 5n], [400n, 7n]) };
  const c = draw(mv({ hub: { ...hubCell(9), depth: book } }));
  assert.deepEqual(['px-sell', 'px-buy'].map((t) => [one(c, t).textContent, one(c, t).getAttribute('title')]), [['S4.15', 'Jita sell, read 2 min ago'], ['B4.01', 'Jita buy, read 2 min ago']]);
  assert.ok(one(c, 'px-tip').textContent.startsWith('S · Jita sell 4.152 minB · Jita buy 4.012 min'), one(c, 'px-tip').textContent);
  const sellOnly = draw(mv({ hub: { ...hubCell(9), depth: depthOf(steps([415n, 10n]), 2) } }));
  assert.deepEqual(['px-sell', 'px-buy'].map((t) => one(sellOnly, t).getAttribute('title')), ['Jita sell, read 2 min ago', 'Jita buy, read 9 min ago']);
  const bare = (o: Partial<Depth>): El => draw(mv({ hub: { ...hubCell(9), depth: { ...book, ...o } } }));
  const both = (x: El): (string | null)[] => ['px-sell', 'px-buy'].flatMap((t) => [one(x, t).textContent, one(x, t).getAttribute('title')]);
  assert.deepEqual(both(bare({ ladder: [] })), ['S\u2014', null, 'B4.01', 'Jita buy, read 2 min ago'], 'read, and nobody sells');
  assert.deepEqual(both(bare({ buyLadder: [] })), ['S4.15', 'Jita sell, read 2 min ago', 'B\u2014', null], 'read, and nobody buys');
  const alone = draw(mv({ hub: { depth: book } }));
  assert.equal(one(alone, 'px-sell').textContent, 'S4.15', 'a book without a row in the hub table');
});

test('the hub and market names are the ones given; a name is text, never markup', () => {
  const c = draw(mv({ hubName: 'Hek', marketName: '<b>x</b>', mine: { depth: depthOf([]) } }));
  assert.equal(one(c, 'px-sell').getAttribute('title'), 'Hek sell, read 6 min ago');
  assert.equal(one(c, 'px-mine').textContent, 'MNo sell orders at <b>x</b>');
  assert.ok(one(c, 'px-tip').textContent.startsWith('S · Hek sell 4.12'));
  assert.ok(one(c, 'px-tip').textContent.includes('B · Hek buy 3.98'));
});

test('prices and quantities are shortened as on the board, from the exact bigints, rounding half up', () => {
  const price = (h: bigint): string => one(draw(mv({ hub: hubCell(6, h) })), 'px-sell').textContent.slice(1);
  const cases: [bigint, string][] = [[5n, '0.05'], [99_999n, '999.99'], [100_000n, '1,000'], [417_550n, '4,176'], [99_999_949n, '999,999'],
    [100_000_000n, '1.00M'], [123_450_000n, '1.23M'], [123_500_000n, '1.24M'], [10_000_000_000n, '100M'], [10_050_000_000n, '101M'],
    [100_000_000_000n, '1.00B'], [123_456_789_012_345n, '1,234.57B']];
  for (const [h, want] of cases) assert.equal(price(h), want, `price ${h}`);
  const qty = (q: bigint): string => one(draw(mv({ mine: { depth: depthOf(steps([420n, q])) } })), 'px-mine').textContent.split('×')[1]!;
  const qs: [bigint, string][] = [[999n, '999'], [1_000n, '1k'], [1_250n, '1.3k'], [9_949n, '9.9k'], [10_500n, '11k'], [999_499n, '999k'],
    [1_000_000n, '1M'], [1_500_000n, '1.5M'], [12_500_000n, '13M']];
  for (const [q, want] of qs) assert.equal(qty(q), want, `quantity ${q}`);
});

test('priceTip is the tooltip alone, without an id unless one is given', () => {
  (globalThis as { document: unknown }).document = doc;
  const tip = priceTip(mv()) as unknown as El;
  assert.equal(tip.getAttribute('id'), null);
  assert.equal(tip.getAttribute('data-t'), 'px-tip');
  assert.equal(byT(tip, 'px-level').length, 4);
});

test('a read that runs is not "no prices": a dash with no title, and a pending read with an older depth shows the depth', () => {
  const c = draw(mv({ mine: { pending: true } }));
  assert.equal(html(c), cellHtml(idOf(c), '<span class="in-px-v" data-t="px-mine" data-s="off"><b>M</b>—</span>', heads('')));
  const old = draw(mv({ mine: { pending: true, depth: depthOf(LADDER) } }));
  assert.equal(one(old, 'px-mine').textContent, 'M4.20 ×3.4k');
  assert.equal(one(old, 'px-mine').getAttribute('title'), 'My market, read 2 min ago');
});

test('the hub estimate for M says "depth not read yet" only while it may still be read: too large or failed is "Estimate"', () => {
  const title = (mine: MarketView['mine']): string | null => one(draw(mv({ mine, mineIsHub: true })), 'px-mine').getAttribute('title');
  assert.equal(title({ pending: false, depthReason: 'depth_too_large' }), 'Estimate');
  assert.equal(title({ pending: false, error: { code: 'esi_502', at: ago(1) } }), 'Estimate');
  assert.equal(title({ pending: true }), 'Estimate, order depth not read yet');
  assert.equal(title({ pending: true, error: { code: 'esi_502', at: ago(1) } }), 'Estimate, order depth not read yet', 'a failed read that runs again is not final');
});

test('a short price or quantity that rounds up to the next unit is written in that unit', () => {
  const price = (h: bigint): string => one(draw(mv({ hub: hubCell(6, h) })), 'px-sell').textContent.slice(1);
  const cases: [bigint, string][] = [
    [99_999_949n, '999,999'], [99_999_950n, '1.00M'], // 999 999.50 ISK
    [9_999_499_999n, '99.99M'], [9_999_500_000n, '100M'], // 99 995 000 ISK
    [99_949_999_999n, '999M'], [99_950_000_000n, '1.00B'], [99_999_999_950n, '1.00B']]; // 999 500 000 ISK
  for (const [h, want] of cases) assert.equal(price(h), want, `price ${h}`);
  const qty = (q: bigint): string => one(draw(mv({ mine: { depth: depthOf(steps([420n, q])) } })), 'px-mine').textContent.split('×')[1]!;
  assert.equal(qty(999_499n), '999k');
  assert.equal(qty(999_500n), '1M');
});

test('a row that needs nothing has no need line, with levels or with no sell order', () => {
  const c = draw(mv({ need: 0n }));
  assert.equal(byT(c, 'px-need').length, 0);
  assert.equal(byT(c, 'px-level').length, 4);
  assert.equal(byT(draw(mv({ need: 0n, mine: { depth: depthOf([]) } })), 'px-need').length, 0);
});
