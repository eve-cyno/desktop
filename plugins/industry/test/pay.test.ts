// The three tiles of Build or buy (You pay with its Split table, Done in, Buying it instead), the Split rows from a plan, and the formulas the plan would have to buy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { lacksOf, read, stateAt, totalWithHaul } from '../src/ui/wizard-plan.js';
import type { FPlan, JobFee } from '../src/ui/wizard-plan.js';
import { splitRows, stockValue, tilesView } from '../src/ui/pay.js';
import { createM1 } from '../src/ui/m1.js';
import type { M1Note } from '../src/ui/m1.js';
import { quote } from '../src/ui/quote.js';
import { formulaNotes } from '../src/ui/formulas.js';
import { changeLine, goneKeys, totalsOf } from '../src/ui/change.js';
import { priceFormulas } from '../src/ui/formulas.js';
import type { PriceCell } from '../src/prices/cache.js';
import type { Live } from '../src/plan/snapshots.js';

(globalThis as { document: unknown }).document = doc;
const D = 86_400;
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const flat = (e: El): string => [e.text, ...e.kids.map(flat)].join(' ');
const text = (e: El): string => flat(e).replace(/\s+/g, ' ').trim();
const fee = (eiv: bigint, tax: bigint, scc: bigint, alpha: bigint, total: bigint): JobFee => ({ eiv, index: 100n, structureCost: 10000n, rigCost: 10000n, tax, scc, alpha, total });

// Two jobs with fees (hundredths of ISK); the rates are x10000: tax 5 %, SCC 4 %, alpha 0, so taxes are 9 % of the EIV.
const plan = (over: Partial<FPlan> = {}): FPlan => ({
  nodes: [{ key: 'hull', typeId: 3, kind: 'manufacturing', activity: 1, depth: 0, demand: 1, stock: 0, buildCost: null, buyCost: null }],
  jobs: [
    { id: '3:1:0', node: 'hull', typeId: 3, activity: 1, seconds: 57 * D, start: 0, end: 57 * D, stage: 'hull-assembly', fee: fee(10_000_000_000n, 500n, 400n, 0n, 1_200_000_000n) },
    { id: '2:1:0', node: 'cap', typeId: 2, activity: 1, seconds: 10 * D, start: 0, end: 10 * D, stage: 'components', fee: fee(5_000_000_000n, 500n, 400n, 0n, 600_000_000n) },
  ],
  criticalPath: ['3:1:0'], cost: { total: 100_000_000_000n, fees: 1_800_000_000n }, haul: { builtIn: 10_000_000_000n, contracts: 3, topUp: 2_000_000_000n, m3E4: 5_000_000n, big: false, unknown: [] },
  ...over,
}) as unknown as FPlan;
const names = new Map([[3, 'Avatar']]);
const tiles = (p: FPlan, o: Record<string, unknown> = {}): El => tilesView({ plan: p, names, now: Date.UTC(2026, 11, 21), was: null, open: false, onToggle: () => undefined, instead: { cost: null, why: 'no_sell_orders', name: 'Avatar', hub: 'Jita' }, ...o } as never) as unknown as El;

test('read keeps the engine fee of each job and the blueprint of a node', () => {
  const p = read({ nodes: [{ typeId: 1, kind: 'reaction', activity: 11, key: '1:11', jobIds: ['1:11:0'], blueprint: { typeId: 9, source: 'owned', me: 0, te: 0 } }],
    jobs: [{ id: '1:11:0', typeId: 1, activity: 11, seconds: 5, start: 0, end: 5, fee: { eiv: 100, index: 2, structureCost: 3, rigCost: 4, tax: 5, scc: 6, alpha: 0, total: 7 } }], totals: { cost: { total: 1 } } }, [], []);
  assert.deepEqual(p.jobs[0]!.fee, { eiv: 100n, index: 2n, structureCost: 3n, rigCost: 4n, tax: 5n, scc: 6n, alpha: 0n, total: 7n });
  assert.deepEqual(p.nodes[0]!.blueprint, { typeId: 9, source: 'owned' });
  const none = read({ nodes: [], jobs: [{ id: 'a', typeId: 1, activity: 1, seconds: 1, start: 0, end: 1 }], totals: {} }, [], []);
  assert.equal(none.jobs[0]!.fee, undefined);
});

test('Split rows: materials, job fees, taxes and hauling sum to the plan total', () => {
  const p = plan();
  const rows = splitRows(p);
  const by = (l: string): bigint => rows.find((r) => r.label === l)!.h;
  // taxes: 1e10 x 900/10000 = 900,000,000 and 5e9 x 900/10000 = 450,000,000
  assert.equal(by('Taxes'), 1_350_000_000n);
  assert.equal(by('Job fees'), 1_800_000_000n - 1_350_000_000n);
  assert.equal(by('Materials'), 100_000_000_000n - 1_800_000_000n - 10_000_000_000n);
  assert.equal(by('Hauling'), 12_000_000_000n);
  assert.equal(rows.reduce((a, r) => a + r.h, 0n), totalWithHaul(p));
});

test('Split rows: a plan with no fee on its jobs shows the fees as one row and no taxes', () => {
  const p = plan({ jobs: [], haul: null });
  const rows = splitRows(p);
  assert.deepEqual(rows.map((r) => r.label), ['Materials', 'Job fees']);
  assert.equal(rows.reduce((a, r) => a + r.h, 0n), totalWithHaul(p));
});

test('tiles: You pay and Cost after stock both equal the plan total, with the stable hook', () => {
  const p = plan();
  const t = tiles(p);
  const pay = byT(t, 'you-pay')[0]!;
  assert.match(text(pay), /^You pay 1\.02 B ISK/);
  assert.match(text(pay), /Cost after stock 1\.02 B ISK/);
  assert.equal(pay.querySelectorAll('[class="in-n"]').length >= 1, true);
  assert.equal(totalWithHaul(p), 102_000_000_000n);
});

test('tiles: Split opens the table whose rows sum to You pay; the toggle is aria-expanded', () => {
  let n = 0;
  const closed = tiles(plan(), { onToggle: () => { n++; } });
  const sp = byT(closed, 'pay-split')[0]!;
  assert.equal(sp.getAttribute('aria-expanded'), 'false');
  assert.equal(text(sp), 'Split');
  assert.equal(closed.querySelectorAll('[role="dialog"]').length, 0);
  sp.fire('click');
  assert.equal(n, 1);
  const open = tiles(plan(), { open: true });
  assert.equal(byT(open, 'pay-split')[0]!.getAttribute('aria-expanded'), 'true');
  const dlg = open.querySelectorAll('[role="dialog"]')[0]!;
  assert.equal(dlg.getAttribute('aria-label'), 'You pay, split');
  assert.match(text(dlg), /Materials .*Job fees .*Taxes .*Hauling .*You pay 1\.02 B ISK$/);
});

test('tiles: Done in reads the plan end, its date, the job count and the longest job; the previous plan shows as was', () => {
  const t = tiles(plan(), { was: { total: 100_000_000_000n, end: 60 * D, jobs: 3 } });
  const done = byT(t, 'done-in')[0]!;
  assert.match(text(done), /^Done in 57 d · 16 Feb 2027/);
  assert.match(text(done), /2 jobs · longest job 57 d, the Avatar/);
  assert.match(text(done), /was 60 d/);
  assert.match(text(byT(t, 'you-pay')[0]!), /was 1\.00 B ISK/);
  // A figure that reads the same as before has no was.
  const p = plan(), near = tiles(p, { was: { total: totalsOf(p).total! + 1n, end: totalsOf(p).end + 60, jobs: 3 } });
  assert.doesNotMatch(text(byT(near, 'you-pay')[0]!), /was/);
  assert.doesNotMatch(text(byT(near, 'done-in')[0]!), /was/);
});

test('tiles: Buying it instead says Not sold with no sell orders, else the price and the saving', () => {
  const none = byT(tiles(plan()), 'buy-instead')[0]!;
  assert.match(text(none), /Buying it instead Not sold/);
  assert.match(text(none), /No Avatar sell orders in Jita\./);
  const sold = byT(tiles(plan(), { instead: { cost: 130_000_000_000n, why: null, name: 'Avatar', hub: 'Jita' } }), 'buy-instead')[0]!;
  assert.match(text(sold), /1\.30 B ISK/);
  assert.match(text(sold), /Building saves 280 M ISK/);
});

test('tiles: Buying it instead shows a dash and no saving while its price is being read', () => {
  const t = byT(tiles(plan(), { instead: { cost: null, why: null, name: 'Avatar', hub: 'Jita', loading: true } }), 'buy-instead')[0]!;
  assert.match(text(t), /^Buying it instead — Reading the Avatar price in Jita\.$/);
});

const cellOf = (typeId: number, o: Partial<PriceCell> = {}): PriceCell => ({ typeId, state: 'estimate', pending: false, estimate: { unit: 25_000n } as never, ...o }) as PriceCell;
const live: Live = { now: Date.UTC(2026, 11, 21), skills: {} as never };
const emptyDepth = { ladder: [], fetchedAt: new Date(Date.UTC(2026, 11, 21)).toISOString(), expiresAt: new Date(Date.UTC(2026, 11, 22)).toISOString() };

test('quote: a priced item costs unit x quantity; no sell orders and no cell are told apart', () => {
  assert.deepEqual(quote(cellOf(5), live, 4n), { cost: 100_000n, why: null });
  assert.deepEqual(quote(cellOf(5, { estimate: undefined, depth: emptyDepth as never, state: 'depth' }), live, 1n), { cost: null, why: 'no_sell_orders' });
  assert.deepEqual(quote(undefined, live, 1n), { cost: null, why: 'unread' });
});

test('formulas to buy: each is priced through the price reader; no sell orders keeps the same state the rows use; the total counts the priced ones', () => {
  const cells = new Map([[7, cellOf(7)], [8, cellOf(8, { estimate: undefined, depth: emptyDepth as never, state: 'depth' })]]);
  const f = priceFormulas([{ typeId: 7, name: 'Carbide Reaction Formula' }, { typeId: 8, name: 'Oxy Reaction Formula' }, { typeId: 9, name: 'Lost Formula' }], (t) => cells.get(t), live);
  assert.deepEqual(f.lines.map((l) => [l.typeId, l.cost, l.why]), [[7, 25_000n, null], [8, null, 'no_sell_orders'], [9, null, 'unread']]);
  assert.equal(f.total, 25_000n);
  assert.equal(priceFormulas([], () => undefined, live).lines.length, 0);
});

const fPricing = (): ReturnType<typeof priceFormulas> => priceFormulas([{ typeId: 7, name: 'Carbide Reaction Formula' }, { typeId: 8, name: 'Oxy Reaction Formula' }], (t) => (t === 7 ? cellOf(7) : cellOf(8, { estimate: undefined, depth: emptyDepth as never, state: 'depth' })), live);

test('formulas count once in You pay, Cost after stock and the Split table; an unpriced one is named and left out, never added as 0', () => {
  const base = plan();
  const withF = plan({ formulas: fPricing() });
  assert.equal(totalWithHaul(withF), totalWithHaul(base)! + 25_000n, 'the plan total holds the priced formulas');
  const open = tiles(withF, { open: true });
  assert.match(text(byT(open, 'you-pay')[0]!), /^You pay 1\.02 B ISK/);
  const dlg = open.querySelectorAll('[role="dialog"]')[0]!;
  assert.match(text(dlg), /Formulas 250 ISK/);
  assert.match(text(dlg), /Oxy Reaction Formula: no sell orders/);
  assert.equal(splitRows(withF).reduce((a, r) => a + r.h, 0n), totalWithHaul(withF), 'the Split rows still sum to You pay');
  assert.match(text(byT(open, 'you-pay')[0]!), /1 formula not priced, left out of the total/);
  assert.doesNotMatch(text(open), /NaN|undefined/);
});

test('formulas: the Split lists three unpriced formulas and "N more" opens the rest, so the list never scrolls inside the dialog', () => {
  const lost = Array.from({ length: 7 }, (_, i) => ({ typeId: 100 + i, name: `Lost Formula ${i}` }));
  const p = plan({ formulas: priceFormulas(lost, () => undefined, live) });
  const rowsOf = (v: El): El[] => v.querySelectorAll('[role="dialog"]')[0]!.all().filter((r) => r.tag === 'tr').filter((r) => /not counted/.test(text(r)));
  const short = tiles(p, { open: true });
  assert.equal(rowsOf(short).length, 3);
  const more = byT(short, 'split-more');
  assert.equal(more.length, 1);
  assert.equal(text(more[0]!), '4 more formulas');
  let pressed = 0;
  const wired = tiles(p, { open: true, onAll: () => { pressed++; } });
  byT(wired, 'split-more')[0]!.fire('click');
  assert.equal(pressed, 1);
  const all = tiles(p, { open: true, all: true });
  assert.equal(rowsOf(all).length, 7);
  assert.equal(text(byT(all, 'split-more')[0]!), 'Show fewer', 'the button stays, to close the list again');
  assert.equal(byT(tiles(plan({ formulas: priceFormulas(lost.slice(0, 3), () => undefined, live) }), { open: true }), 'split-more').length, 0, 'three fit without a button');
});

test('formulas: the button of the Split keeps the keyboard focus over the redraw it causes, and closes the list again', () => {
  const lost = Array.from({ length: 7 }, (_, i) => ({ typeId: 100 + i, name: `Lost Formula ${i}` }));
  const r = read({
    nodes: [{ typeId: 3, kind: 'manufacturing', activity: 1, key: '3:1', depth: 0, demand: 1, buyCost: 5 }],
    jobs: [{ id: '3:1:0', typeId: 3, activity: 1, seconds: D, start: 0, end: D }],
    warnings: [], totals: { cost: { total: 1000 }, incomplete: false },
  }, [], []);
  const p = { ...r, haul: null, pass1Jobs: [], formulas: priceFormulas(lost, () => undefined, live) } as unknown as FPlan;
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: (() => undefined) as never, getDec: () => new Set<string>(), setDec: () => undefined,
    getCap: () => null, setCap: async () => undefined, madeOf: () => ({ dec: new Set<string>(), assume: '' }), replan: async () => p, resetAssume: async () => undefined, offDefault: () => true,
    state: () => ({ dec: new Set<string>(), a: {} }), keyOf: () => '', planAt: async () => p,
    width: () => 0, decided: () => undefined, ghosts: () => 0, timeoutMs: 1,
  });
  m1.update(p, new Map([[3, 'Avatar'], [34, 'Tritanium']]));
  const root = m1.host as unknown as El;
  mount(root);
  byT(root, 'pay-split')[0]!.fire('click');
  const more = (): El => byT(root, 'split-more')[0]!;
  assert.equal(text(more()), '4 more formulas');
  more().focus();
  const proto = Object.getPrototypeOf(more()) as { scrollIntoView: (o?: unknown) => void };
  const was = proto.scrollIntoView;
  const seen: Array<{ el: El; o: unknown }> = [];
  proto.scrollIntoView = function (this: El, o?: unknown): void { seen.push({ el: this, o }); };
  try {
    more().fire('click');
    assert.equal(text(more()), 'Show fewer');
    assert.equal(doc.activeElement, more(), 'the button of the new drawing has the focus');
    assert.equal(seen.length, 0, 'opening the list does not move the page');
    more().fire('click');
    assert.equal(text(more()), '4 more formulas');
    assert.equal(doc.activeElement, more());
    assert.equal(seen.length, 1, 'closing the list brings the button back into view: the list was long and the player is far below it');
    assert.equal(seen[0]!.el, more());
    assert.deepEqual(seen[0]!.o, { block: 'center' });
  } finally { proto.scrollIntoView = was; }
});

test('formulas: the "was" value counts them too, so a baseline with formulas and the same plan shows no change', () => {
  const withF = plan({ formulas: { ...fPricing(), total: 5_000_000_000n } });
  const same = tiles(withF, { was: totalsOf(withF) });
  assert.doesNotMatch(text(byT(same, 'you-pay')[0]!), /was /);
  const earlier = tiles(withF, { was: totalsOf(plan()) });
  assert.match(text(byT(earlier, 'you-pay')[0]!), /was 1\.02 B ISK/);
});

test('formulas: none priced adds nothing to the total and says so', () => {
  const f = priceFormulas([{ typeId: 8, name: 'Oxy Reaction Formula' }], () => cellOf(8, { estimate: undefined, depth: emptyDepth as never, state: 'depth' }), live);
  const p = plan({ formulas: f });
  assert.equal(totalWithHaul(p), totalWithHaul(plan()));
  assert.match(text(byT(tiles(p), 'you-pay')[0]!), /1 formula not priced, left out of the total/);
  assert.equal(splitRows(p).some((r) => r.label === 'Formulas'), false);
});

// The engine's buyCost of a node is the cost of the part its stock does not cover (0 when fully covered), so the value
// of the stock is the used quantity at the price the plan would pay, never a share of buyCost.
const stockNode = (key: string, typeId: number, demand: number, stock: number, buyCost: bigint | null) => ({ key, typeId, kind: 'material', activity: 0, depth: 1, demand, stock, buildCost: null, buyCost });
const unitPrice = (m: ReadonlyMap<number, bigint>) => (l: { typeId: number; qty: number }): bigint | null => (m.has(l.typeId) ? m.get(l.typeId)! * BigInt(l.qty) : null);

test('stock value: the used quantity at the plan price, not a share of buyCost; null when a used type has no price or nothing is used', () => {
  // The case: 43,560 of 78,408 Carbonide (buyCost = the 34,848 not covered) and 400 of 400 Alloy (fully covered: buyCost 0).
  const p = plan({ nodes: [stockNode('c', 16670, 78_408, 43_560, 248_970_490_560n), stockNode('a', 16655, 400, 400, 0n), stockNode('z', 5, 10, 0, 9_999n)] as never });
  const price = unitPrice(new Map([[16670, 7_144_470n], [16655, 4_185_900n]]));
  assert.equal(stockValue(p, price), 43_560n * 7_144_470n + 400n * 4_185_900n);
  assert.equal(stockValue(plan({ nodes: [stockNode('k', 1, 10, 500, null)] as never }), unitPrice(new Map([[1, 100n]]))), 1_000n, 'stock above the demand counts the demand');
  assert.equal(stockValue(p, unitPrice(new Map([[16670, 7_144_470n]]))), null, 'a used type with no price leaves the line out, never counted as 0');
  assert.equal(stockValue(plan({ nodes: [stockNode('k', 1, 10, 0, 100n)] as never }), unitPrice(new Map([[1, 100n]]))), null);
});

test('tiles: "Your stock covers X of it" is the used stock at the plan price; a fully covered node (buyCost 0) still counts', () => {
  const p = plan({ nodes: [stockNode('k', 1, 10, 10, 0n)] as never });
  assert.match(text(tiles(p, { stockPrice: unitPrice(new Map([[1, 5_000_000n]])) })), /Your stock covers 500,000 ISK of it \(counted free\)/);
  assert.doesNotMatch(text(tiles(p)), /Your stock covers/, 'no price source, no line');
  assert.doesNotMatch(text(tiles(plan(), { stockPrice: unitPrice(new Map()) })), /Your stock covers/);
});

test('tiles: You pay names the bought items with no price, up to three, with the reason Buying it instead uses', () => {
  const incomplete = plan({ cost: null });
  const np = (n: number): Array<{ name: string; why: 'no_sell_orders' | 'unread' | null }> => Array.from({ length: n }, (_, i) => ({ name: `Item ${i + 1}`, why: i === 0 ? 'no_sell_orders' : 'unread' }));
  const pay = (n: number): string => text(byT(tiles(incomplete, { notPriced: np(n) }), 'you-pay')[0]!);
  assert.match(pay(1), /Not priced: Item 1 \(no sell orders in Jita\)\. Build it, or switch Prices to Jita buy\.$/);
  assert.match(pay(2), /Not priced: Item 1 \(no sell orders in Jita\), Item 2 \(the order book could not be read\)\. Build it/);
  assert.match(pay(5), /Not priced: Item 1 \(no sell orders in Jita\), Item 2 \(the order book could not be read\), Item 3 \(the order book could not be read\) and 2 more\. Build it/);
  assert.doesNotMatch(text(byT(tiles(plan(), { notPriced: np(2) }), 'you-pay')[0]!), /Not priced/, 'a complete plan has a number, no line');
  assert.doesNotMatch(text(byT(tiles(incomplete), 'you-pay')[0]!), /Not priced: /, 'no list, no line');
});

// The page's own host (createM1) over a plan read from an engine result, as Build or buy draws it.
const youPay = (warnings: Array<Record<string, unknown>>, o: { nodes?: Array<Record<string, unknown>>; cell?: (t: number) => unknown } = {}): string => {
  const r = read({
    nodes: o.nodes ?? [{ typeId: 3, kind: 'manufacturing', activity: 1, key: '3:1', depth: 0, demand: 1, buyCost: 5 }],
    jobs: [{ id: '3:1:0', typeId: 3, activity: 1, seconds: D, start: 0, end: D }],
    warnings: warnings.map((w) => ({ severity: 'blocking', typeId: 0, detail: '', ...w })),
    totals: { cost: { total: 1000 }, incomplete: true },
  }, [], []);
  const p = { ...r, haul: null, pass1Jobs: [] } as unknown as FPlan;
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: (o.cell ?? (() => undefined)) as never, getDec: () => new Set<string>(), setDec: () => undefined,
    getCap: () => null, setCap: async () => undefined, madeOf: () => ({ dec: new Set<string>(), assume: '' }), replan: async () => p, resetAssume: async () => undefined, offDefault: () => true,
    state: () => ({ dec: new Set<string>(), a: {} }), keyOf: () => '', planAt: async () => p,
    width: () => 0, decided: () => undefined, ghosts: () => 0, timeoutMs: 1,
  });
  m1.update(p, new Map([[3, 'Avatar'], [34, 'Tritanium']]));
  return text(byT(m1.host as unknown as El, 'you-pay')[0]!);
};
const depthCell = (): unknown => ({ typeId: 3, state: 'depth', pending: false, depth: { fetchedAt: new Date(0).toISOString(), expiresAt: new Date(3_600_000).toISOString(), buy: [], sell: [] } });

test('You pay is a dash from a missing fee input only: the line names it and gives no Jita buy advice', () => {
  const s = youPay([{ code: 'adjusted_price_missing', typeId: 34 }], { cell: depthCell });
  assert.match(s, /Not priced: Tritanium \(no job fee data\)\.$/);
  assert.match(youPay([{ code: 'fee_incomplete', typeId: 3 }, { code: 'index_missing' }], { cell: depthCell }), /Not priced: Avatar \(no job fee data\)\.$/);
});

test('You pay is a dash from a price the plan could not read: the warning names it and keeps the advice', () => {
  assert.match(youPay([{ code: 'price_missing', typeId: 34 }]), /Not priced: Tritanium \(the order book could not be read\)\. Build it, or switch Prices to Jita buy\.$/);
});

test('You pay is a dash from any other blocking warning, or from none: a line still says why', () => {
  assert.match(youPay([{ code: 'job_limit', typeId: 34 }]), /Not priced: Tritanium \(A step would need more jobs than a plan can hold; it is not planned\)\.$/);
  assert.match(youPay([]), /Not priced: Avatar \(the plan is incomplete\)\.$/);
});

// A dash always says why, also while the prices are read, and the reason follows a price that lands without a re-plan.
const lateRig = (): { tile: () => El; put: (c: unknown) => void; why: () => El | undefined } => {
  const nodes = [{ typeId: 3, kind: 'manufacturing', activity: 1, key: '3:1', depth: 0, demand: 1, buyCost: 5 }, { typeId: 34, kind: 'leaf', activity: 0, key: '34:0', depth: 1, demand: 5 }];
  const cells = new Map<number, unknown>([[3, depthCell()], [34, { typeId: 34, state: 'queued', pending: true }]]);
  const r = read({ nodes, jobs: [{ id: '3:1:0', typeId: 3, activity: 1, seconds: D, start: 0, end: D }], warnings: [], totals: { cost: { total: 1000 }, incomplete: true } }, [], []);
  const p = { ...r, haul: null, pass1Jobs: [], priced: new Map([[34, 'queued']]) } as unknown as FPlan;
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: ((t: number) => cells.get(t)) as never, getDec: () => new Set<string>(), setDec: () => undefined,
    getCap: () => null, setCap: async () => undefined, madeOf: () => ({ dec: new Set<string>(), assume: '' }), replan: async () => p, resetAssume: async () => undefined, offDefault: () => true,
    state: () => ({ dec: new Set<string>(), a: {} }), keyOf: () => '', planAt: async () => p,
    width: () => 0, decided: () => undefined, ghosts: () => 0, timeoutMs: 1,
  });
  m1.update(p, new Map([[3, 'Avatar'], [34, 'Tritanium']]));
  const tile = (): El => byT(m1.host as unknown as El, 'you-pay')[0]!;
  mount(m1.host as unknown as El);
  return { tile, put: (c) => { cells.set(34, c); (m1 as unknown as { prices: () => void }).prices(); }, why: () => tile().all().find((e) => /^(Not priced|Reading)/.test(text(e)) && e.hasClass('in-tl')) };
};

test('You pay is a dash while a price is still read: the line says so', () => {
  assert.equal(text(lateRig().why()!), 'Reading Jita prices; the total follows.');
});

test('a price that lands with no order names the item on the tile, with no other redraw', () => {
  const x = lateRig();
  x.put({ typeId: 34, state: 'failed', pending: false });
  assert.match(text(x.why()!), /^Not priced: Tritanium \(/);
});

test('a price that lands after the plan is not called missing before the re-plan', () => {
  const x = lateRig();
  x.put({ typeId: 34, state: 'depth', pending: false, depth: { fetchedAt: new Date(0).toISOString(), expiresAt: new Date(3_600_000).toISOString(), ladder: [{ price: 100n, qty: 10n }], buy: [], sell: [] } });
  assert.equal(text(x.why()!), 'Reading Jita prices; the total follows.');
});

test('the tiles drawn again for a price keep the focus on the Split link', () => {
  const x = lateRig();
  byT(x.tile(), 'pay-split')[0]!.focus();
  x.put({ typeId: 34, state: 'failed', pending: false });
  assert.equal(doc.activeElement?.getAttribute('data-t'), 'pay-split');
});

// The page CSS cuts a `.in-tl` that is a direct child of a tile to one line with an ellipsis: the reason has to be readable whole.
test('the reason line is not a direct child of the tile, so it wraps', () => {
  const x = lateRig();
  const direct = (): boolean => x.tile().childNodes.includes(x.why()!);
  assert.equal(direct(), false);
  x.put({ typeId: 34, state: 'failed', pending: false });
  assert.equal(direct(), false);
});

test('an estimate-only cell with no read running does not hide the line; a running read does', () => {
  const nodes = [{ typeId: 3, kind: 'manufacturing', activity: 1, key: '3:1', depth: 0, demand: 1, buyCost: 5 }, { typeId: 34, kind: 'leaf', activity: 0, key: '34:0', depth: 1, demand: 5 }];
  const cell = (state: string, pending: boolean) => (t: number): unknown => (t === 34 ? { typeId: t, state, pending } : depthCell());
  assert.match(youPay([], { nodes, cell: cell('estimate', false) }), /Not priced: Tritanium/);
  assert.doesNotMatch(youPay([], { nodes, cell: cell('estimate', true) }), /Not priced/);
  assert.doesNotMatch(youPay([], { nodes, cell: cell('queued', true) }), /Not priced/);
});

// A re-plan that is not a change (prices landing) moves the baseline; a later change is shown against the plan it changed.
const rePlan = (total: bigint, endS: number, jobs: number): FPlan => ({
  nodes: [{ key: '20187:1', typeId: 20187, kind: 'manufacturing', activity: 1, depth: 0, demand: 1, stock: 0, buildCost: null, buyCost: null }],
  jobs: Array.from({ length: jobs }, (_, i) => ({ id: `20187:1:${i}`, node: '20187:1', typeId: 20187, activity: 1, seconds: endS, start: 0, end: endS })),
  criticalPath: ['20187:1:0'], cost: { total, fees: 0n }, haul: null, formulas: null, pass1Jobs: null,
} as unknown as FPlan);
// A plan is made from the rig's Buy set and its assumption version (`assume`): a note moves the version, as the wizard's assumption change does.
// As in the wizard, a change is handed to m1 when it is made (a Buy set through `decisions`, an assumption through `noting`), before its plan.
const rig = (): { m1: ReturnType<typeof createM1>; note: (l: string) => void; setDec: (k: string[]) => void } => {
  let dec = new Set<string>();
  let assume = 0;
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => dec, setDec: (s) => { dec = new Set(s); }, getCap: () => null, setCap: async () => undefined,
    madeOf: () => ({ dec: new Set(dec), assume: String(assume) }), replan: async () => rePlan(0n, 0, 1), resetAssume: async () => undefined, offDefault: () => true, width: () => 0, decided: () => undefined, ghosts: () => 0, timeoutMs: 1,
    state: () => ({ dec, a: { assume } }), keyOf: (a) => String(a.assume), planAt: () => new Promise<FPlan>(() => undefined),
  });
  return { m1, note: (l) => { assume += 1; m1.noting({ head: () => l, tail: () => 'effects', undo: async () => undefined }); }, setDec: (k) => { dec = new Set(k); m1.decisions(); } };
};
const B1 = 100_000_000_000n;

test('a re-plan at new prices before the first change moves the baseline: the Longest job line shows no You pay change and the tile no was', () => {
  const x = rig();
  const names = new Map([[20187, 'Obelisk']]);
  x.m1.update(rePlan(107n * B1 / 100n, 16.5 * D, 37), names);
  const before = rePlan(103n * B1 / 100n, 16.5 * D, 37), after = rePlan(103n * B1 / 100n, 7.2 * D, 62);
  x.m1.update(before, names);
  x.note('Longest job: 30 days → 1 day');
  x.m1.update(after, names);
  const line = text(byT(x.m1.host as unknown as El, 'change-line')[0]!);
  assert.doesNotMatch(line, /You pay/);
  assert.match(line, /37 → 62 jobs/);
  assert.doesNotMatch(text(byT(x.m1.host as unknown as El, 'you-pay')[0]!), /was /);
  assert.match(text(byT(x.m1.host as unknown as El, 'done-in')[0]!), /was 17 d/);
});

test('a re-plan at new prices after a change moves the baseline by the same amount: the price move is not credited to the change', () => {
  const x = rig();
  const names = new Map([[20187, 'Obelisk']]);
  x.m1.update(rePlan(100n * B1 / 100n, 16.5 * D, 37), names);
  x.setDec(['20187:1']);
  x.m1.update(rePlan(90n * B1 / 100n, 16.5 * D, 37), names); // the Buy itself
  const own = text(byT(x.m1.host as unknown as El, 'change-line')[0]!).match(/▼\d+ \w+ ISK/)![0];
  x.m1.update(rePlan(90n * B1 / 100n + 1_000_000_000n, 16.5 * D, 37), names); // reprice +10 M
  const after = text(byT(x.m1.host as unknown as El, 'change-line')[0]!).match(/▼\d+ \w+ ISK/)![0];
  assert.equal(after, own, 'the line shows the Buy\'s own saving, as before the reprice');
});

test('"was" survives a re-plan whose total is still unknown and moves exactly once when the total lands', () => {
  const x = rig();
  const names = new Map([[20187, 'Obelisk']]);
  const noTotal = (): FPlan => { const p = rePlan(0n, 16.5 * D, 37) as unknown as { cost: null; blocking: unknown[] }; p.cost = null; p.blocking = []; return p as unknown as FPlan; };
  x.m1.update(rePlan(100n * B1 / 100n, 16.5 * D, 37), names);
  x.setDec(['20187:1']);
  x.m1.update(rePlan(90n * B1 / 100n, 16.5 * D, 37), names); // the Buy
  x.m1.update(noTotal(), names); // price loading
  assert.match(text(byT(x.m1.host as unknown as El, 'you-pay')[0]!), /was 1\.00 B ISK/, 'was survives the null total');
  x.m1.update(rePlan(95n * B1 / 100n, 16.5 * D, 37), names); // price lands: +5 B vs the last known 90 B
  assert.match(text(byT(x.m1.host as unknown as El, 'you-pay')[0]!), /was 1\.05 B ISK/, 'was moves once by the known difference');
});

test('"was" keeps the pre-change total when the change re-plan itself has no total yet and the price lands later', () => {
  const x = rig();
  const names = new Map([[20187, 'Obelisk']]);
  const noTotal = (): FPlan => { const p = rePlan(0n, 16.5 * D, 37) as unknown as { cost: null; blocking: unknown[] }; p.cost = null; p.blocking = []; return p as unknown as FPlan; };
  x.m1.update(rePlan(100n * B1 / 100n, 16.5 * D, 37), names);
  x.setDec(['20187:1']);
  x.m1.update(noTotal(), names); // the Buy: the bought item's price is still loading
  x.m1.update(rePlan(90n * B1 / 100n, 16.5 * D, 37), names); // the price lands: not a change
  const pay = text(byT(x.m1.host as unknown as El, 'you-pay')[0]!);
  assert.match(pay, /was 1\.00 B ISK/, 'was stays at the plan before the change, so the saving shows');
  assert.match(pay, /You pay 900 M ISK/, 'now differs from was');
});

test('"was" is never null once a total is known: a change before the first total lands seeds it at the next known total', () => {
  const x = rig();
  const names = new Map([[20187, 'Obelisk']]);
  const noTotal = (): FPlan => { const p = rePlan(0n, 16.5 * D, 37) as unknown as { cost: null; blocking: unknown[] }; p.cost = null; p.blocking = []; return p as unknown as FPlan; };
  x.m1.update(noTotal(), names); // the first plan: prices still loading
  x.setDec(['20187:1']);
  x.m1.update(noTotal(), names); // the Buy, still no total
  x.m1.update(rePlan(95n * B1 / 100n, 16.5 * D, 37), names); // prices land: not a change
  x.setDec([]);
  x.m1.update(rePlan(95n * B1 / 100n, 16.5 * D, 37), names);
  x.setDec(['20187:1']);
  x.m1.update(rePlan(90n * B1 / 100n, 16.5 * D, 37), names); // a later change, against a known baseline
  assert.match(text(byT(x.m1.host as unknown as El, 'you-pay')[0]!), /was 950 M ISK/, 'was is present');
});

// Undo and note removal are change reverts, not non-change re-plans: "was" keeps the first plan's total.
type RigNote = M1Note;
const undoRig = (totalFor: (dec: Set<string>) => bigint): { m1: ReturnType<typeof createM1>; names: Map<number, string>; replan: (d?: string[]) => void; setDec: (d: string[]) => void; setAssume: (v: number) => void; stamp: (p: FPlan, dec: string[]) => FPlan } => {
  let dec = new Set<string>();
  let assume = 0;
  // A plan stamped here was made for that Buy set (a plan made before a later decision); any other one for the rig's Buy set now.
  const stamped = new WeakMap<FPlan, Set<string>>();
  const names = new Map([[20187, 'Obelisk'], [1, 'X'], [2, 'Y']]);
  const plan = (): FPlan => rePlan(totalFor(dec), 16.5 * D, 37);
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => dec, setDec: (s) => { dec = new Set(s); }, getCap: () => null, setCap: async () => undefined,
    madeOf: (p) => ({ dec: new Set(stamped.get(p) ?? dec), assume: String(assume) }), replan: async () => plan(), resetAssume: async () => undefined, offDefault: () => true, width: () => 0,
    decided: () => { m1.decisions(); m1.update(plan(), names); }, ghosts: () => 0, timeoutMs: 1,
    state: () => ({ dec, a: { assume } }), keyOf: (a) => String(a.assume), planAt: async (st) => rePlan(totalFor(new Set(st.dec)), 16.5 * D, 37),
  });
  // As in the wizard, a Buy set is handed to m1 when it is made (`decisions`), before its plan; an assumption change through `noting`.
  return { m1, names, setDec: (d) => { dec = new Set(d); m1.decisions(); }, replan: (d) => { if (d !== undefined) { dec = new Set(d); m1.decisions(); } m1.update(plan(), names); }, setAssume: (v) => { assume = v; }, stamp: (p, d) => { stamped.set(p, new Set(d)); return p; } };
};
const pay = (m1: ReturnType<typeof createM1>): string => text(byT(m1.host as unknown as El, 'you-pay')[0]!);
const line = (m1: ReturnType<typeof createM1>): string => text(byT(m1.host as unknown as El, 'change-line')[0]!);

test('Undo of the second change keeps was at the first plan and the line shows the first change against it', () => {
  const x = undoRig((d) => (d.has('1:1') && d.has('2:1') ? 130n : d.has('1:1') ? 110n : 100n) * B1 / 100n);
  x.replan();
  x.replan(['1:1']);
  x.replan(['1:1', '2:1']);
  byT(x.m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  assert.match(pay(x.m1), /1\.10 B ISK/);
  assert.match(pay(x.m1), /was 1\.00 B ISK/);
  assert.match(line(x.m1), /You pay 1\.00 B ISK → 1\.10 B ISK ▲100 M ISK \(\+10\.0 %\)/);
  assert.match(line(x.m1), /X: Buy/);
  assert.match(text(x.m1.host as unknown as El), /Undo/);
  byT(x.m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  assert.doesNotMatch(pay(x.m1), /was /, 'after the last change is undone the tile is back to the plan');
});

test('IND-073 m1: a note whose plan lands after a later Buy was counted stays below that Buy: the changes keep the order they were made in', () => {
  const x = undoRig((d) => (d.has('1:1') ? 950n : 1000n) * 100_000_000n);
  const first = rePlan(1000n * 100_000_000n, 16.5 * D, 37);
  x.m1.update(first, x.names);
  x.setAssume(1); // the Longest job change is made (handed to m1 at once), its plan is on the way
  x.m1.noting({ head: () => 'Longest job: 30 days → 1 day', tail: () => 'effects', undo: async () => undefined });
  x.setDec(['1:1']); // then a Buy, whose plan lands first
  x.m1.update(rePlan(950n * 100_000_000n, 7.2 * D, 62), x.names);
  const capPlan = x.stamp(rePlan(1000n * 100_000_000n, 7.2 * D, 62), []); // the cap's own plan, made before the Buy, lands last
  x.m1.update(capPlan, x.names);
  x.m1.update(rePlan(950n * 100_000_000n, 7.2 * D, 62), x.names); // the next plan for the state now draws it
  assert.match(line(x.m1), /X: Buy · You pay 1\.00 B ISK → 950 M ISK/, 'the Buy was made last, so the line names it');
  assert.match(line(x.m1), /2 changes/);
});

test('IND-073 m1: a change whose plan was drawn before its note came is shown against the plan it started from', () => {
  const x = undoRig(() => 1000n * 100_000_000n);
  const first = rePlan(1000n * 100_000_000n, 16.5 * D, 37), side = rePlan(900n * 100_000_000n, 10 * D, 10);
  x.m1.update(first, x.names);
  x.setAssume(1); // a Prices change, handed to m1 when made; its plan is drawn after
  x.m1.noting({ head: () => 'Prices: Jita sell → Jita buy', tail: () => 'effects', undo: async () => undefined });
  x.m1.update(side, x.names);
  x.m1.update(rePlan(900n * 100_000_000n, 10 * D, 10), x.names);
  assert.match(pay(x.m1), /was 1\.00 B ISK/, 'was is the plan the change started from, not the change\'s own plan');
});

test('IND-073 m1: a re-plan at rest that is not a counted change is the plan at rest: a later change is shown against it', () => {
  const x = undoRig((d) => (d.has('1:1') ? 850n : 1000n) * 100_000_000n);
  x.m1.update(rePlan(1000n * 100_000_000n, 16.5 * D, 37), x.names);
  x.setAssume(1); // an assumption the wizard writes no note for (made for a new assumption, so not a price move either)
  x.m1.update(rePlan(900n * 100_000_000n, 16.5 * D, 37), x.names);
  x.setDec(['1:1']);
  x.m1.update(rePlan(850n * 100_000_000n, 16.5 * D, 37), x.names);
  assert.match(pay(x.m1), /was 900 M ISK/, 'the Buy is shown against the plan it was made on');
  assert.match(line(x.m1), /X: Buy · You pay 900 M ISK → 850 M ISK/);
});

test('IND-073 m1: a plan made for a Buy set the user has left lands late: drawn, never counted as a change', () => {
  const x = undoRig((d) => (d.has('1:1') ? 950n : 1000n) * 100_000_000n);
  x.m1.update(rePlan(1000n * 100_000_000n, 16.5 * D, 37), x.names);
  x.setDec(['1:1']);
  x.m1.update(rePlan(950n * 100_000_000n, 16.5 * D, 37), x.names); // the Buy
  x.m1.update(x.stamp(rePlan(1100n * 100_000_000n, 16.5 * D, 37), []), x.names); // a price re-plan made before the Buy, landing after it
  x.m1.update(rePlan(950n * 100_000_000n, 16.5 * D, 37), x.names); // the next plan for the Buy set now
  assert.match(line(x.m1), /X: Buy · You pay 1\.00 B ISK → 950 M ISK/, 'the late plan is no Build change and no new baseline');
  assert.match(line(x.m1), /1 change/);
  assert.match(pay(x.m1), /was 1\.00 B ISK/);
});

test('a note removed from its own row after a later Buy: was stays the first plan', () => {
  const x = undoRig((d) => (d.has('1:1') ? 1050n : 1000n) * 100_000_000n);
  const first = rePlan(1000n * 100_000_000n, 16.5 * D, 37), side = rePlan(900n * 100_000_000n, 10 * D, 10);
  x.m1.update(first, x.names);
  const n: RigNote = { head: () => 'Prices: Jita sell → Jita buy', tail: () => 'effects', undo: async () => undefined };
  x.setAssume(1);
  x.m1.noting(n);
  x.m1.update(side, x.names); // the side buy: 900 M
  x.setDec(['1:1']);
  x.m1.update(rePlan(950n * 100_000_000n, 16.5 * D, 37), x.names); // Buy X: +50 M
  x.setAssume(0);
  x.m1.reverting(n); // the Prices row's own Undo
  x.m1.update(rePlan(1050n * 100_000_000n, 16.5 * D, 37), x.names);
  assert.match(pay(x.m1), /was 1\.00 B ISK/);
  assert.match(line(x.m1), /You pay 1\.00 B ISK → 1\.05 B ISK ▲50 M ISK/);
  assert.match(line(x.m1), /X: Buy · .*1 change/, 'only the note undone left the stack: the Buy made after it stays');
});

test('IND-074 m1: a later Buy counts only its own rows no longer needed, though the earlier Buy\'s plan was never drawn', async () => {
  // Buy X then Buy Y inside one re-plan's wait: the plan for "X bought" is never drawn, so it is asked for; Y's rows are its plan's ghosts less X's.
  const ghostsOf = (d: ReadonlySet<string>): number => (d.has('1:1') ? 4 : 0) + (d.has('2:1') ? 3 : 0);
  const made = new WeakMap<FPlan, Set<string>>();
  let dec = new Set<string>();
  const planOf = (d: Set<string>): FPlan => { const p = rePlan(1000n * 100_000_000n, 16.5 * D, 37); made.set(p, new Set(d)); return p; };
  const names = new Map([[20187, 'Obelisk'], [1, 'X'], [2, 'Y']]);
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => dec, setDec: (x) => { dec = new Set(x); }, getCap: () => null, setCap: async () => undefined,
    madeOf: (p) => ({ dec: new Set(made.get(p) ?? dec), assume: '0' }), replan: async () => planOf(dec), resetAssume: async () => undefined, offDefault: () => true, width: () => 0,
    decided: () => { m1.decisions(); }, ghosts: (p) => ghostsOf(made.get(p) ?? new Set()), timeoutMs: 1,
    state: () => ({ dec, a: { assume: 0 } }), keyOf: (a) => String(a.assume), planAt: async (st) => { asked.push([...st.dec].sort()); return planOf(new Set(st.dec)); },
  });
  const asked: string[][] = [];
  m1.update(planOf(dec), names);
  dec = new Set(['1:1']); m1.decisions();
  dec = new Set(['1:1', '2:1']); m1.decisions();
  m1.update(planOf(dec), names);
  await new Promise((r) => setImmediate(r));
  assert.match(line(m1), /^Y: Buy · 3 more not needed/, 'Y names its own 3 rows, not the 7 of both Buys');
  assert.deepEqual(asked, [['1:1']], 'the engine is asked only for the state the page never drew, not for one it draws');
  byT(m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  assert.match(line(m1), /^X: Buy · 4 more not needed/, 'X keeps its own 4');
});

test('IND-074 m1: a plan asked for another state shares the wizard\'s skill-check cache, and reads that state\'s decisions and assumptions', () => {
  const s = { dec: new Set(['9:1']), assume: { a: 1 }, basis: null, other: 7 };
  const st = { dec: new Set(['1:1']), assume: { a: 2 }, basis: { b: 3 } };
  const at = stateAt(s as never, st as never) as unknown as typeof s & { basis: unknown };
  assert.equal(lacksOf(at as never), lacksOf(s as never), 'one cache per wizard, whichever state a plan is made for');
  assert.notEqual(lacksOf({} as never), lacksOf(s as never));
  assert.deepEqual([...at.dec], ['1:1']);
  assert.deepEqual(at.assume, { a: 2 });
  assert.deepEqual(at.basis, { b: 3 });
  assert.equal(at.other, 7, 'the rest is the wizard state itself');
});

// A rig that counts the plans m1 asks the engine for; `price` is the price epoch the next plans are made at.
const askRig = (): { m1: ReturnType<typeof createM1>; asked: string[][]; buy: (k: string) => void; drawNow: () => void; prices: () => void } => {
  const made = new WeakMap<FPlan, { dec: Set<string>; epoch: number }>();
  let dec = new Set<string>();
  let price = 0;
  const planOf = (d: Set<string>): FPlan => { const p = rePlan(BigInt(1000 - 10 * d.size + price) * 100_000_000n, 16.5 * D, 37); made.set(p, { dec: new Set(d), epoch: price }); return p; };
  const names = new Map([[20187, 'Obelisk'], [1, 'A'], [2, 'B'], [3, 'C'], [4, 'D']]);
  const asked: string[][] = [];
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => dec, setDec: (x) => { dec = new Set(x); }, getCap: () => null, setCap: async () => undefined,
    madeOf: (p) => ({ dec: new Set(made.get(p)?.dec ?? dec), assume: '0', epoch: made.get(p)?.epoch ?? price }), replan: async () => planOf(dec), resetAssume: async () => undefined, offDefault: () => true, width: () => 0,
    decided: () => { m1.decisions(); }, ghosts: () => 0, timeoutMs: 1,
    state: () => ({ dec, a: { assume: 0 } }), keyOf: (a) => String(a.assume), planAt: async (st) => { asked.push([...st.dec].sort()); return planOf(new Set(st.dec)); },
  });
  m1.update(planOf(dec), names);
  return {
    m1, asked, buy: (k) => { dec = new Set([...dec, k]); m1.decisions(); }, drawNow: () => { m1.update(planOf(dec), names); },
    prices: () => { price += 1; m1.update(planOf(dec), names); },
  };
};

test('IND-074 m1: toggles inside one re-plan\'s wait ask the engine for nothing until the plan now is drawn, then only for what the line shows', async () => {
  const x = askRig();
  for (const k of ['1:1', '2:1', '3:1', '4:1']) x.buy(k);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(x.asked, [], 'no plan is asked for before the wizard draws the plan for the state now');
  x.drawNow();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(x.asked, [['1:1', '2:1', '3:1']], 'only the newest change\'s plan before: "was" is the plan drawn first, the state now is drawn by the wizard');
  assert.match(line(x.m1), /^D: Buy · You pay/);
  byT(x.m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(x.asked.slice(1), [['1:1', '2:1']], 'Undo brings C to the top: its plan before is asked for then');
  assert.match(line(x.m1), /^C: Buy · You pay/);
});

test('IND-074 m1: a price move with four changes on the stack asks again only for the newest change\'s plan before and "was"', async () => {
  const x = askRig();
  for (const k of ['1:1', '2:1', '3:1', '4:1']) x.buy(k);
  x.drawNow();
  await new Promise((r) => setImmediate(r));
  x.asked.length = 0;
  x.prices();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(x.asked.map((a) => a.join(',')).sort(), ['', '1:1,2:1,3:1'], 'two plans at the new prices, not two per change');
  assert.match(line(x.m1), /^D: Buy · You pay/);
});


// A rig whose engine fails the plans asked for while `fails` says so; `asked` counts the plans asked for, by Buy set.
const failRig = (fails: (n: number) => boolean, sync = false): { m1: ReturnType<typeof createM1>; asked: string[]; buy: (k: string) => void; drawNow: () => void; redraw: () => void } => {
  const made = new WeakMap<FPlan, Set<string>>();
  let dec = new Set<string>();
  let last: FPlan | null = null;
  const planOf = (d: Set<string>): FPlan => { const p = rePlan(BigInt(1000 - 10 * d.size) * 100_000_000n, 16.5 * D, 37); made.set(p, new Set(d)); return p; };
  const names = new Map([[20187, 'Obelisk'], [1, 'A'], [2, 'B']]);
  const asked: string[] = [];
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => dec, setDec: (x) => { dec = new Set(x); }, getCap: () => null, setCap: async () => undefined,
    madeOf: (p) => ({ dec: new Set(made.get(p) ?? dec), assume: '0', epoch: 0 }), replan: async () => planOf(dec), resetAssume: async () => undefined, offDefault: () => true, width: () => 0,
    // The rows a Buy leaves not needed: 4 for A, 3 for B. Only a change whose two plans are known shows its own.
    decided: () => { m1.decisions(); }, ghosts: (p) => (made.get(p)?.has('1:1') ? 4 : 0) + (made.get(p)?.has('2:1') ? 3 : 0), timeoutMs: 1,
    state: () => ({ dec, a: { assume: 0 } }), keyOf: (a) => String(a.assume),
    // `sync`: the engine throws before it returns its promise.
    planAt: (st) => {
      asked.push([...st.dec].sort().join(','));
      if (fails(asked.length)) { if (sync) throw new Error('engine'); return Promise.reject(new Error('engine')); }
      return Promise.resolve(planOf(new Set(st.dec)));
    },
  });
  const draw = (): void => { last = planOf(dec); m1.update(last, names); };
  draw();
  return { m1, asked, buy: (k) => { dec = new Set([...dec, k]); m1.decisions(); }, drawNow: draw, redraw: () => { m1.update(last!, names); } };
};
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); };

test('IND-074 m1: a plan asked for that fails once is asked again at once: the change shows its figures with no further draw', async () => {
  const x = failRig((n) => n === 1);
  x.buy('1:1'); x.buy('2:1');
  x.drawNow();
  await settle();
  assert.deepEqual(x.asked, ['1:1', '1:1'], 'the plan for "A bought" (never drawn) asked for twice: the first answer failed');
  assert.match(line(x.m1), /^B: Buy · You pay .* · 3 more not needed/, 'the figures follow the second answer, with no draw in between');
});

test('IND-074 m1: a plan asked for that keeps failing is asked a bounded number of times, however often the page redraws; a new plan drawn asks again', async () => {
  const x = failRig(() => true);
  x.buy('1:1'); x.buy('2:1');
  x.drawNow();
  await settle();
  for (let i = 0; i < 20; i += 1) { x.redraw(); await settle(); }
  assert.equal(x.asked.length, 3, 'three tries in all, not one per redraw');
  assert.match(line(x.m1), /^B: Buy/, 'the change keeps its name');
  assert.doesNotMatch(line(x.m1), /not needed/, 'and shows no figures of its own');
  x.drawNow();
  await settle();
  assert.equal(x.asked.length, 6, 'a new plan drawn for the state now gives the failed plan three tries more');
});

test('IND-074 m1: an engine that throws before it answers counts as a failed answer: asked a bounded number of times however often the page redraws', async () => {
  const x = failRig(() => true, true);
  x.buy('1:1'); x.buy('2:1');
  x.drawNow();
  await settle();
  for (let i = 0; i < 20; i += 1) { x.redraw(); await settle(); }
  assert.equal(x.asked.length, 3, 'three tries in all, not one per redraw');
  assert.match(line(x.m1), /^B: Buy/);
});

test('IND-074 m1: a plan that fails after the page is closed is not asked again: a closed page makes no engine call', async () => {
  const made = new WeakMap<FPlan, Set<string>>();
  let dec = new Set<string>();
  const planOf = (d: Set<string>): FPlan => { const p = rePlan(BigInt(1000 - 10 * d.size) * 100_000_000n, 16.5 * D, 37); made.set(p, new Set(d)); return p; };
  const names = new Map([[20187, 'Obelisk'], [1, 'A'], [2, 'B']]);
  const fails: Array<() => void> = [];
  let asked = 0;
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => dec, setDec: (x) => { dec = new Set(x); }, getCap: () => null, setCap: async () => undefined,
    madeOf: (p) => ({ dec: new Set(made.get(p) ?? dec), assume: '0', epoch: 0 }), replan: async () => planOf(dec), resetAssume: async () => undefined, offDefault: () => true, width: () => 0,
    decided: () => { m1.decisions(); }, ghosts: () => 0, timeoutMs: 1, state: () => ({ dec, a: { assume: 0 } }), keyOf: (a) => String(a.assume),
    // Every plan asked for is held until the test fails it.
    planAt: () => { asked += 1; return new Promise<FPlan>((_, reject) => { fails.push(() => { reject(new Error('engine')); }); }); },
  });
  dec = new Set(['1:1']); m1.decisions();
  dec = new Set(['1:1', '2:1']); m1.decisions();
  m1.update(planOf(dec), names);
  await settle();
  const before = asked;
  assert.ok(before > 0, 'the page asked for the plans of the change');
  m1.dispose();
  for (const f of fails.splice(0)) f();
  await settle();
  assert.equal(asked, before, 'a failed answer after the page closed asks the engine for nothing more');
});

// A rig whose plans are made from the state they are asked for: `totals` by Buy set, an assumption `assume` the notes set.
const stateRig = (totals: (dec: ReadonlySet<string>, assume: number) => bigint): {
  m1: ReturnType<typeof createM1>; s: { dec: Set<string>; assume: number }; plan: (p?: number) => FPlan; note: (l: string, to: number) => void;
  hold: () => () => void;
} => {
  // A plan carries the prices it was made at (`epoch`), as the wizard's plans carry the price epoch.
  const made = new WeakMap<FPlan, { dec: Set<string>; assume: number; epoch: number }>();
  const s = { dec: new Set<string>(), assume: 0 };
  let price = 0;
  // `hold` keeps Reset's assumption reset on its way until the returned call lets it finish.
  let gate: Promise<void> | null = null;
  const planOf = (dec: ReadonlySet<string>, assume: number): FPlan => { const p = rePlan(totals(dec, assume) + BigInt(price) * B1 / 100n, 16.5 * D, 37); made.set(p, { dec: new Set(dec), assume, epoch: price }); return p; };
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => s.dec, setDec: (d) => { s.dec = new Set(d); }, getCap: () => null, setCap: async () => undefined,
    madeOf: (p) => { const m = made.get(p)!; return { dec: new Set(m.dec), assume: String(m.assume), epoch: m.epoch }; }, replan: async () => planOf(s.dec, s.assume),
    resetAssume: async () => { if (gate !== null) await gate; s.assume = 0; }, offDefault: () => s.assume !== 0, width: () => 0, decided: () => undefined, ghosts: () => 0, timeoutMs: 1,
    state: () => ({ dec: s.dec, a: { assume: s.assume } }), keyOf: (a) => String(a.assume), planAt: async (st) => planOf(st.dec, st.a.assume as number),
  });
  return {
    m1, s, plan: (p) => { if (p !== undefined) price = p; return planOf(s.dec, s.assume); },
    note: (l, to) => { s.assume = to; m1.noting({ head: () => l, tail: () => 'effects', undo: async () => undefined }); },
    hold: () => { let go = (): void => undefined; gate = new Promise((r) => { go = r; }); return () => { gate = null; go(); }; },
  };
};
const obelisk = new Map([[20187, 'Obelisk'], [1, 'X']]);

test('IND-074 m1: Reset after two changes that cancel out leaves no change on the line', async () => {
  const x = stateRig(() => B1);
  x.m1.update(x.plan(), obelisk);
  x.note('Longest job: 30 → 7', 1);
  x.m1.update(x.plan(), obelisk);
  x.note('Longest job: 7 → 30', 0);
  x.m1.update(x.plan(), obelisk);
  byT(x.m1.host as unknown as El, 'change-reset')[0]!.fire('click');
  await new Promise((r) => setImmediate(r));
  x.m1.update(x.plan(), obelisk);
  assert.doesNotMatch(line(x.m1), /Undo/, 'the second change set what Reset went back to: it is no change left over');
});

test('IND-074 m1: a Buy the wizard takes back by itself (no price, for certain) leaves the line with it', () => {
  const x = stateRig((dec) => (dec.has('1:1') ? 90n : 100n) * B1 / 100n);
  x.m1.update(x.plan(), obelisk);
  x.s.dec = new Set(['1:1']); x.m1.decisions();
  x.m1.update(x.plan(), obelisk);
  assert.match(line(x.m1), /^X: Buy/);
  x.s.dec = new Set();
  x.m1.update(x.plan(), obelisk);
  assert.doesNotMatch(line(x.m1), /Undo/, 'a Buy no longer in effect is no change');
});

test('IND-074 m1: a change that did not take (refused or failed, its old value put back) leaves the line; the change before it is the top again', () => {
  const x = stateRig((dec, a) => (dec.has('1:1') ? 90n : 100n) * B1 / 100n + BigInt(a) * B1 / 10n);
  x.m1.update(x.plan(), obelisk);
  x.s.dec = new Set(['1:1']); x.m1.decisions();
  x.m1.update(x.plan(), obelisk);
  const n = { head: () => 'Longest job: 30 → 7', tail: () => 'effects', undo: async () => undefined };
  x.s.assume = 1; x.m1.noting(n);
  x.s.assume = 0; x.m1.dropped(n);
  x.m1.update(x.plan(), obelisk);
  assert.match(line(x.m1), /^X: Buy/);
  assert.doesNotMatch(line(x.m1), /Longest job/, 'the refused change is no change');
});

test('IND-074 m1: back at the state before the changes, a plan at new prices is "was": the price move is not credited to the changes', () => {
  const x = stateRig((dec) => (dec.has('1:1') ? 90n : 100n) * B1 / 100n);
  x.m1.update(x.plan(), obelisk);
  x.s.dec = new Set(['1:1']); x.m1.decisions();
  x.m1.update(x.plan(), obelisk);
  x.s.dec = new Set(); x.m1.decisions();
  x.m1.update(x.plan(5), obelisk); // the Build's plan carries new prices: +50 M
  assert.match(line(x.m1), /^X: Build/);
  const pay = text(byT(x.m1.host as unknown as El, 'you-pay')[0]!);
  assert.match(pay, /You pay 1\.05 B ISK/);
  assert.doesNotMatch(pay, /was /, 'the state is the one before the changes: You pay is "was"');
});

test('IND-074 m1: a Buy made before the first plan is drawn: "was" is the plan the engine is asked for, for the state before it', async () => {
  const x = stateRig((dec) => (dec.has('1:1') ? 90n : 100n) * B1 / 100n);
  x.s.dec = new Set(['1:1']); x.m1.decisions();
  x.m1.update(x.plan(), obelisk);
  await new Promise((r) => setImmediate(r));
  const pay = text(byT(x.m1.host as unknown as El, 'you-pay')[0]!);
  assert.match(pay, /You pay 900 M ISK/);
  assert.match(pay, /was 1\.00 B ISK/, 'was is the plan without the Buy');
});

test('IND-074 m1: prices that move while a Buy waits for its plan are not credited to the Buy: its line shows its own saving at the new prices', async () => {
  const x = stateRig((dec) => (dec.has('1:1') ? 950n : 1000n) * 100_000_000n);
  x.m1.update(x.plan(), obelisk); // at rest: 1.00 B
  x.s.dec = new Set(['1:1']); x.m1.decisions(); // Buy X: saves 50 M; its plan is on the way
  x.m1.update(x.plan(10), obelisk); // prices moved +100 M before it was drawn: the plan drawn carries both
  await new Promise((r) => setImmediate(r));
  assert.match(line(x.m1), /^X: Buy · You pay 1\.10 B ISK → 1\.05 B ISK ▼50 M ISK/, 'the Buy\'s own saving, at the new prices');
  assert.match(pay(x.m1), /was 1\.10 B ISK/, '"was" is the plan before the Buy at the new prices');
});

test('IND-074 m1: while the plan before the changes at new prices is on its way, no "was" total from the old prices is shown', () => {
  const x = stateRig((dec) => (dec.has('1:1') ? 950n : 1000n) * 100_000_000n);
  x.m1.update(x.plan(), obelisk);
  x.s.dec = new Set(['1:1']); x.m1.decisions();
  x.m1.update(x.plan(10), obelisk);
  assert.doesNotMatch(line(x.m1), /You pay/, 'no You pay figure against the old prices');
  assert.doesNotMatch(pay(x.m1), /was /);
});

test('IND-074 m1: a Buy made while Reset is on its way is a change of its own after the Reset, not part of "was"', async () => {
  const x = stateRig((dec, a) => (dec.has('1:1') ? 950n : 1000n) * 100_000_000n + (dec.has('2:1') ? -30n : 0n) * 100_000_000n + BigInt(a) * 10n * 100_000_000n);
  const names = new Map([[20187, 'Obelisk'], [1, 'X'], [2, 'Y']]);
  x.m1.update(x.plan(), names);
  x.note('Longest job: 30 → 7', 1);
  x.m1.update(x.plan(), names);
  x.s.dec = new Set(['1:1']); x.m1.decisions();
  x.m1.update(x.plan(), names);
  const release = x.hold();
  byT(x.m1.host as unknown as El, 'change-reset')[0]!.fire('click');
  x.s.dec = new Set([...x.s.dec, '2:1']); x.m1.decisions(); // the player buys Y while Reset's assumption reset is still on its way
  x.m1.update(x.plan(), names); // the plan for the state half way (Buy set back, Longest job not yet) is drawn
  await new Promise((r) => setImmediate(r));
  assert.match(pay(x.m1), /was 1\.00 B ISK/, 'meanwhile "was" stays the state Reset goes to, not the state half way');
  release();
  await new Promise((r) => setImmediate(r));
  x.m1.update(x.plan(), names);
  await new Promise((r) => setImmediate(r));
  assert.match(line(x.m1), /^Y: Buy · You pay 1\.00 B ISK → 970 M ISK ▼30 M ISK/, 'the Buy made during Reset is the only change, against the state Reset went to');
  assert.match(line(x.m1), /1 change/);
  byT(x.m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  assert.deepEqual([...x.s.dec], [], 'its Undo takes it back');
});

test('IND-074 m1: a Buy Reset took back and the player makes again while Reset is on its way is the newest change, in the order made', async () => {
  const x = stateRig((dec) => (dec.has('2:1') ? 970n : 1000n) * 100_000_000n + (dec.has('3:1') ? -20n : 0n) * 100_000_000n);
  const names = new Map([[20187, 'Obelisk'], [2, 'Y'], [3, 'Z']]);
  x.m1.update(x.plan(), names);
  x.s.dec = new Set(['2:1']); x.m1.decisions();
  x.m1.update(x.plan(), names);
  const release = x.hold();
  byT(x.m1.host as unknown as El, 'change-reset')[0]!.fire('click');
  x.s.dec = new Set(['3:1']); x.m1.decisions(); // Z first
  x.s.dec = new Set(['3:1', '2:1']); x.m1.decisions(); // then Y again
  release();
  await new Promise((r) => setImmediate(r));
  x.m1.update(x.plan(), names);
  await new Promise((r) => setImmediate(r));
  assert.match(line(x.m1), /^Y: Buy .*2 changes/, 'Y was made last');
  byT(x.m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  assert.deepEqual([...x.s.dec], ['3:1'], 'Undo takes back Y, the newest');
});

test('IND-074 m1: a Buy the wizard drops in a redraw of the same plan is not folded into the player\'s next change', async () => {
  const x = stateRig((dec) => (dec.has('2:1') ? 950n : 1000n) * 100_000_000n + (dec.has('9:1') ? -10n : 0n) * 100_000_000n);
  const names = new Map([[20187, 'Obelisk'], [2, 'Y'], [9, 'K']]);
  x.s.dec = new Set(['9:1', '2:1']);
  const p0 = x.plan();
  x.m1.update(p0, names);
  x.s.dec.delete('9:1'); // a certain lost price: the wizard drops K's Buy while it draws the same plan again
  x.m1.update(p0, names);
  x.s.dec = new Set(); x.m1.decisions(); // the player sets Y to Build
  x.m1.update(x.plan(), names);
  await new Promise((r) => setImmediate(r));
  assert.match(line(x.m1), /^Y: Build/, 'the line names the player\'s change only');
  byT(x.m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  assert.deepEqual([...x.s.dec], ['2:1'], 'Undo puts back Y only: K\'s Buy was dropped by the wizard, not by the player');
});

test('IND-074 m1: a Buy and a Build of the same rows inside one re-plan\'s wait are no change; other rows, or a row whose plan was drawn, are changes of their own', async () => {
  const x = stateRig((dec) => (dec.has('1:1') ? 950n : 1000n) * 100_000_000n + (dec.has('2:1') ? -30n : 0n) * 100_000_000n);
  const names = new Map([[20187, 'Obelisk'], [1, 'X'], [2, 'Y']]);
  const tick = (): Promise<unknown> => new Promise((r) => setImmediate(r));
  x.m1.update(x.plan(), names);
  x.s.dec = new Set(['1:1']); x.m1.decisions(); // Buy X
  x.s.dec = new Set(); x.m1.decisions(); // and Build X again before the Buy's plan is drawn
  x.m1.update(x.plan(), names);
  await tick();
  assert.doesNotMatch(line(x.m1), /Undo/, 'X there and back inside one wait is no change');
  x.s.dec = new Set(['1:1', '2:1']); x.m1.decisions(); // a group Buy of X and Y
  x.s.dec = new Set(); x.m1.decisions(); // and the group Build
  x.m1.update(x.plan(), names);
  await tick();
  assert.doesNotMatch(line(x.m1), /Undo/, 'a group there and back inside one wait is no change');
  x.s.dec = new Set(['1:1']); x.m1.decisions(); // Buy X
  x.s.dec = new Set(['1:1', '2:1']); x.m1.decisions(); // then Buy Y: other rows
  x.m1.update(x.plan(), names);
  await tick();
  assert.match(line(x.m1), /^Y: Buy .*2 changes/, 'Buy X and Buy Y are two changes');
  x.s.dec = new Set(['1:1']); x.m1.decisions(); // Build Y, whose Buy's plan was drawn
  x.m1.update(x.plan(), names);
  await tick();
  assert.match(line(x.m1), /^Y: Build .*3 changes/, 'a Build after the Buy was drawn is a change of its own');
  byT(x.m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  assert.deepEqual([...x.s.dec].sort(), ['1:1', '2:1'], 'its Undo buys Y again');
});

test('IND-074 m1: a Buy and a Build of the same row made while Reset is on its way (its assumption still to put back) are no change', async () => {
  const x = stateRig((dec, a) => (dec.has('1:1') ? 950n : 1000n) * 100_000_000n + BigInt(a) * 10n * 100_000_000n);
  const names = new Map([[20187, 'Obelisk'], [1, 'X']]);
  const tick = (): Promise<unknown> => new Promise((r) => setImmediate(r));
  x.m1.update(x.plan(), names);
  x.note('Longest job: 30 → 7', 1);
  x.m1.update(x.plan(), names);
  const release = x.hold();
  byT(x.m1.host as unknown as El, 'change-reset')[0]!.fire('click');
  x.s.dec = new Set(['1:1']); x.m1.decisions(); // Buy X while Longest job is not yet back
  x.s.dec = new Set(); x.m1.decisions(); // and Build X again inside the same wait
  release();
  await tick();
  x.m1.update(x.plan(), names);
  await tick();
  assert.doesNotMatch(line(x.m1), /Undo/, 'X there and back is no change, whatever Reset has still to put back');
});

test('IND-074 m1: an assumption change queued at its click and run after a later Buy is below that Buy: Undo takes back the Buy first', async () => {
  const x = stateRig((dec, a) => (dec.has('1:1') ? 950n : 1000n) * 100_000_000n + BigInt(a) * 10n * 100_000_000n);
  const names = new Map([[20187, 'Obelisk'], [1, 'X']]);
  const tick = (): Promise<unknown> => new Promise((r) => setImmediate(r));
  x.m1.update(x.plan(), names);
  const at = x.m1.reserve(); // the Longest job click, queued while another change is in flight
  x.s.dec = new Set(['1:1']); x.m1.decisions(); // a Buy made meanwhile
  x.m1.update(x.plan(), names);
  x.s.assume = 1; x.m1.noting({ head: () => 'Longest job: 30 → 7', tail: () => 'effects', undo: async () => undefined }, at); // the queued change runs now
  x.m1.update(x.plan(), names);
  await tick();
  assert.match(line(x.m1), /^X: Buy .*2 changes/, 'the Buy was made after the Longest job click: it is the newest change');
  byT(x.m1.host as unknown as El, 'change-undo')[0]!.fire('click');
  assert.deepEqual([...x.s.dec], [], 'Undo takes back the Buy');
  assert.equal(x.s.assume, 1, 'and keeps the Longest job change');
  x.m1.update(x.plan(), names);
  await tick();
  assert.match(line(x.m1), /^Longest job: 30 → 7 .*1 change/, 'the Longest job change is the one left');
});

test('IND-074 m1: Reset clears the line at its click, while its assumption reset is still on its way: no Undo or Reset left to press', async () => {
  const x = stateRig((dec, a) => (dec.has('1:1') ? 950n : 1000n) * 100_000_000n + BigInt(a) * 10n * 100_000_000n);
  x.m1.update(x.plan(), obelisk);
  x.note('Longest job: 30 → 7', 1);
  x.m1.update(x.plan(), obelisk);
  x.s.dec = new Set(['1:1']); x.m1.decisions();
  x.m1.update(x.plan(), obelisk);
  const release = x.hold();
  byT(x.m1.host as unknown as El, 'change-reset')[0]!.fire('click');
  await new Promise((r) => setImmediate(r));
  assert.doesNotMatch(line(x.m1), /Undo|Reset/, 'the changes are gone from the line at the click, not when the assumption reset lands');
  release();
  await new Promise((r) => setImmediate(r));
  x.m1.update(x.plan(), obelisk);
  assert.doesNotMatch(line(x.m1), /Undo/);
});

// A model-based check. Random player actions interleave with plans landing in any order, plans for states already left, plans drawn
// again, plans at prices a newer plan replaced, re-plans merged by the debounce and planAt answers that fail. The actions: Buy and Build toggles
// of one row or of a group (a toggle back inside one re-plan's wait is no change), Undo, a note undone from its own row, Longest job and Prices
// changes (one clicked while another is in flight is queued at its click and runs later, in its click's place), a refused or failed change, a
// Buy the wizard drops for a lost price, Reset (with toggles made while its assumption reset is on its way, Longest job and Prices commits made
// then, which take no effect, and Reset pressed while a change is in flight or queued: the queued commits are dropped, and Reset's own Longest
// job and Prices resets wait behind the change in flight and are no change of their own; the change in flight and each of Reset's own resets
// may take, be refused or fail, and a change Reset could not put back stays) and price moves at any time. After every step the
// line is checked against a sequential model of the changes made; when every plan has landed, the line and the tiles must be exactly what the
// model draws. The model works its expectations out from the actions it made, never from m1's state.
test('IND-074 m1: the change line matches a sequential model of the changes under any plan order (200 seeds)', async () => {
  const U = 100_000_000n;
  const ITEMS = ['1:1', '2:1', '3:1'] as const;
  const W: Record<string, bigint> = { '1:1': 70n, '2:1': -40n, '3:1': 25n };
  const G: Record<string, number> = { '1:1': 2, '2:1': 3, '3:1': 1 };
  const CAPS = [30, 7, 1] as const;
  const END: Record<number, number> = { 30: 16.5 * D, 7: 10 * D, 1: 7.2 * D };
  const JOBS: Record<number, number> = { 30: 37, 7: 50, 1: 62 };
  const names = new Map([[20187, 'Obelisk'], [1, 'X'], [2, 'Y'], [3, 'Z']]);
  type A = { cap: number; side: 'sell' | 'buy' };
  type St = { dec: ReadonlySet<string>; a: A };
  type Field = 'cap' | 'side';
  const keyS = (st: St): string => JSON.stringify([[...st.dec].sort(), st.a.cap, st.a.side]);
  const keyD = (dec: ReadonlySet<string>): string => [...dec].sort().join();
  const rand = (seed: number): (() => number) => { let t = seed >>> 0; return () => { t = (t + 0x6d2b79f5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; }; };
  const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
  const flatTxt = (e: El): string => text(e);
  const nameOfK = (k: string): string => names.get(Number(k.split(':')[0]))!;

  const run = async (seed: number): Promise<void> => {
    const rnd = rand(seed);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    // The prices: `P` sets the figures, `E` is the price epoch, moved by every price move; a plan carries both.
    let P = 0;
    let E = 0;
    // While the test brings the page to rest, no planAt answer fails (a failed one is asked again at once, at most three times, so its change's figures may still be pending).
    let calm = false;
    const made = new WeakMap<FPlan, { st: St; p: number; e: number }>();
    const planOf = (st: St, p: number): FPlan => {
      // Not additive: a price move moves each change's own figures, and a change's figures depend on the changes below it.
      const pp = BigInt(p), capT = st.a.cap === 1 ? 30n : st.a.cap === 7 ? 12n : 0n;
      const total = (1000n + 7n * pp + [...st.dec].reduce((x, k) => x + W[k]! * (4n + pp), 0n) + capT * (2n + pp) + (st.a.side === 'buy' ? -55n * (st.a.cap === 1 ? 2n : 1n) : 0n)) * U;
      const pl = rePlan(total, END[st.a.cap]!, JOBS[st.a.cap]! - 3 * st.dec.size);
      made.set(pl, { st: { dec: new Set(st.dec), a: { ...st.a } }, p, e: E });
      return pl;
    };
    const ghostsOf = (pl: FPlan): number => { const m = made.get(pl); return [...(m?.st.dec ?? [])].reduce((x, k) => x + G[k]! * (m!.st.a.cap === 1 ? 2 : 1), 0); };
    // The world: the wizard's state, as m1 reads it. Some runs start with a Buy already made.
    const start = rnd() < 0.5 ? ['3:1'] : [];
    // The starting state: the user's default side (Settings), and a project that starts at the defaults or was saved off them (the other side,
    // a cap off 30 d). Reset sends the side to the default, not to where the project started, and the cap to where the line started.
    const DEF: A['side'] = rnd() < 0.5 ? 'sell' : 'buy';
    const startA: A = { cap: rnd() < 0.5 ? 30 : pick(CAPS), side: rnd() < 0.5 ? DEF : DEF === 'sell' ? 'buy' : 'sell' };
    const s = { dec: new Set<string>(start), assume: { ...startA } };
    const cur = (): St => ({ dec: new Set(s.dec), a: { ...s.assume } });
    // Plans and planAt answers on their way, landed in any order.
    type Fly = { kind: 'plan'; plan: FPlan; by: number } | { kind: 'ask'; go: () => void };
    let fly: Fly[] = [];
    let action = 0;
    const landed: FPlan[] = [];
    const send = (): void => {
      action += 1;
      // The debounce: the plan the previous action asked for may be merged into this one (never drawn).
      if (rnd() < 0.3) { const i = fly.findLastIndex((f) => f.kind === 'plan' && f.by === action - 1); if (i >= 0) fly.splice(i, 1); }
      fly.push({ kind: 'plan', plan: planOf(cur(), P), by: action });
    };
    // The sequential model: the changes in the order made, each with what it set. A Buy change keeps the label it was made with and the count of
    // plans for the state now drawn when it was made: while no newer one is drawn, it waits for its plan.
    type Note = M1Note & { field: Field; prev: number | string; value: number | string };
    type REntry = { seq: number; buy?: { set: Map<string, boolean>; label: string; drawn: number }; note?: Note };
    let model: REntry[] = [];
    let rseq = 0;
    // The state before the first change: a Buy the wizard drops that no change made moves it.
    const s0 = { dec: new Set<string>(start), a: { ...startA } };
    // Reset on its way: its own Longest job and Prices resets run (or wait behind the change in flight) and each may take, be refused or fail.
    // `held`: the changes Reset took off the line at its click, plus a change an Undo in flight then put back; once Reset is done, a change whose
    // row is still off its default stays (Reset could not put it back), with every change before it on that row, so each Undo still works.
    let resetOn = false;
    let held: REntry[] = [];
    // Where Reset sends each row, fixed at its click: the side to the default, the cap to the one the line started from.
    let resetTo: A = { ...startA };
    // Reset moved where the line starts (a row it put back that started off its default): "was" is hidden until the plan for the new start
    // lands, never the old start's.
    let startMoved = false;
    // The Longest job commits m1 makes (`setCap`): Reset's own, never one the player clicks while Reset is on its way.
    let capCalls = 0;
    // Replays the changes from `s0`; a Buy change that no longer changes anything leaves for good.
    const replay = (): Array<{ e: REntry; before: St; after: St }> => {
      let st: St = { dec: new Set(s0.dec), a: { ...s0.a } };
      const out: Array<{ e: REntry; before: St; after: St }> = [];
      const keep: REntry[] = [];
      for (const e of model) {
        const dec = new Set(st.dec);
        const a = { ...st.a };
        if (e.buy !== undefined) { for (const [k, on] of e.buy.set) if (on) dec.add(k); else dec.delete(k); } else (a as Record<string, unknown>)[e.note!.field] = e.note!.value;
        const after: St = { dec, a };
        if (e.buy !== undefined && keyS(after) === keyS(st)) continue;
        keep.push(e);
        out.push({ e, before: st, after });
        st = after;
      }
      model = keep;
      return out;
    };
    const labelOf = (e: REntry): string => (e.buy !== undefined ? e.buy.label : e.note!.head());
    // The assumption row being applied (rows locked) and how it ends; the note a row's own Undo would revert; the commits queued meanwhile (one
    // per row, the last commit wins and keeps the row's place), with their place among the changes from the click.
    const seqOf = new Map<Note, number>();
    // `own`: one of Reset's own resets: Reset waits for it. Any change may take, be refused or fail: the one in flight at Reset's click too.
    type Busy = { note: Note | null; reverts: Note | null; back: () => void; own?: () => void };
    let busy = null as Busy | null;
    // Set inside the apply's closures, so read through a call: the compiler would otherwise narrow it to null.
    const busyNow = (): Busy | null => busy;
    let lastNote: Note | null = null;
    const lastNoteNow = (): Note | null => lastNote;
    type Queued = { value: number | string; rAt: number; mAt: number; own?: () => void };
    const queue = new Map<Field, Queued>();
    // The wizard: a reset Reset starts while a change is in flight waits behind it in the queue, as Reset's own entry; Reset is done after it ran.
    const ownWaits: Array<Promise<void>> = [];
    const ownQueue = (field: Field, value: number | string): void => { ownWaits.push(new Promise<void>((res) => { queue.set(field, { value, rAt: 0, mAt: m1.reserve(), own: res }); })); };
    // The draws the model counts: a plan for the state now, not at prices a plan drawn before replaced (the wizard draws every plan through here).
    let prevPl: FPlan | null = null;
    let maxEp: number | null = null;
    let draws = 0;

    const m1 = createM1({
      now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => s.dec, setDec: (d) => { s.dec = new Set(d); }, getCap: () => s.assume.cap,
      // Reset's own Longest job reset: it waits behind the change in flight, or runs now as a change of the row (nothing when the cap is held).
      setCap: (c) => {
        capCalls += 1;
        if (busyNow() !== null) { ownQueue('cap', c as number); return Promise.resolve(); }
        if (s.assume.cap === c) return Promise.resolve();
        return new Promise<void>((res) => { apply('cap', c as number, false, null, { value: c as number, rAt: 0, mAt: m1.reserve(), own: res }); });
      },
      madeOf: (pl) => { const m = made.get(pl)!; return { dec: new Set(m.st.dec), assume: JSON.stringify(m.st.a), epoch: m.e }; },
      replan: async () => planOf(cur(), P),
      // Reset's assumption reset: the commits the player queued are dropped; the side is put back now, or behind the change in flight; Reset is
      // done once its own resets ran. A change Reset could not put back stays, with the changes before it on its row.
      resetAssume: async () => {
        for (const [f, q] of queue) if (q.own === undefined) queue.delete(f);
        if (busyNow() !== null) ownQueue('side', DEF);
        else if (s.assume.side !== DEF) await new Promise<void>((res) => { apply('side', DEF, false, null, { value: DEF, rAt: 0, mAt: m1.reserve(), own: res }); });
        while (ownWaits.length > 0) await Promise.all(ownWaits.splice(0));
        const kept = held.filter((e) => s.assume[e.note!.field] !== resetTo[e.note!.field]);
        // A row Reset put back starts where Reset sent it; a row it could not put back keeps its changes, from where it started.
        const was = keyS(s0);
        for (const f of ['cap', 'side'] as const) if (!kept.some((e) => e.note!.field === f)) (s0.a as Record<string, unknown>)[f] = s.assume[f];
        if (keyS(s0) !== was) startMoved = true;
        model = [...kept, ...model].sort((x, y) => x.seq - y.seq);
        held = [];
        lastNote = null;
        resetOn = false;
      },
      // The wizard's answer: the Prices row is off its default; the pace selector has none.
      offDefault: (n) => ((n as Partial<Note>).field === 'side' ? s.assume.side !== DEF : null),
      width: () => 0, decided: () => { m1.decisions(); send(); }, ghosts: ghostsOf, timeoutMs: 1,
      state: () => ({ dec: s.dec, a: { assume: s.assume } }), keyOf: (a) => JSON.stringify(a.assume),
      planAt: (st) => { const pl = planOf({ dec: new Set(st.dec), a: { ...(st.a.assume as A) } }, P); return new Promise<FPlan>((res, rej) => { fly.push({ kind: 'ask', go: () => (!calm && rnd() < 0.25 ? rej(new Error('engine')) : res(pl)) }); }); },
    });
    const host = m1.host as unknown as El;
    const upd = (pl: FPlan): void => {
      if (pl !== prevPl) {
        prevPl = pl;
        const m = made.get(pl)!;
        if (keyS(m.st) === keyS(cur()) && (maxEp === null || m.e >= maxEp)) { maxEp = m.e; draws += 1; }
      }
      m1.update(pl, names);
    };

    // A Buy or Build of `items` (a row toggles; a group sets every row it holds to `on`).
    const toggle = (items: readonly string[], on: boolean | null): void => {
      const set = new Map<string, boolean>();
      for (const k of items) {
        const v = on ?? !s.dec.has(k);
        if (v !== s.dec.has(k)) set.set(k, v);
        if (v) s.dec.add(k); else s.dec.delete(k);
      }
      if (set.size > 0) {
        const t = replay().at(-1);
        if (t?.e.buy !== undefined && t.e.buy.drawn === draws && keyD(s.dec) === keyD(t.before.dec)) model.pop();
        else {
          const verb = [...set.values()][0] ? 'Buy' : 'Build';
          model.push({ seq: ++rseq, buy: { set, label: set.size === 1 ? `${nameOfK([...set.keys()][0]!)}: ${verb}` : `${set.size} items: ${verb}`, drawn: draws } });
        }
      }
      m1.decisions(); send();
    };

    // The wizard's applyChange, start and end; `q`: a commit run from the queue, in the place of its click.
    const apply = (field: Field, value: number | string, undo: boolean, reverts: Note | null, q?: Queued): void => {
      if (q === undefined) lastNote = null;
      m1.settle();
      const prev = s.assume[field];
      (s.assume as Record<string, unknown>)[field] = value;
      let note: Note | null = null;
      let restore: (() => void) | null = null;
      if (reverts !== null) {
        restore = m1.reverting(reverts);
        model = model.filter((e) => e.note !== reverts);
      } else if (q?.own !== undefined) {
        // One of Reset's own resets: the wizard notes it, m1 takes it as Reset's (no change of its own).
        const head = `Reset ${field}`;
        m1.noting({ head: () => head, tail: () => head, undo: async () => undefined }, q.mAt);
      } else if (!undo) {
        const head = field === 'cap' ? `Longest job: ${prev} → ${value}` : `Price basis: ${prev} → ${value}`;
        note = { field, prev, value, head: () => head, tail: (f, t) => `Δ ${(totalsOf(t).total! - totalsOf(f).total!) / U}`, undo: async () => { if (busy === null) apply(field, prev, true, note); } };
        const at = q === undefined ? ++rseq : q.rAt;
        m1.noting(note, q?.mAt);
        model.push({ seq: at, note });
        model.sort((x, y) => x.seq - y.seq);
        seqOf.set(note, at);
      }
      const n = note, r = reverts;
      busy = { note, reverts, own: q?.own, back: () => {
        (s.assume as Record<string, unknown>)[field] = prev;
        if (n !== null) { m1.dropped(n); model = model.filter((e) => e.note !== n); held = held.filter((e) => e.note !== n); }
        else if (restore !== null) {
          restore();
          // An Undo in flight at Reset's click that does not take puts its change back among the ones Reset took off.
          const back = { seq: seqOf.get(r!)!, note: r! };
          if (resetOn) held.push(back); else { model.push(back); model.sort((x, y) => x.seq - y.seq); }
        } else m1.settle();
      } };
      send();
    };
    // The queue runs once the change in flight ends: the first commit whose value is not the one held already.
    const drain = (): void => {
      for (const [field, q] of queue) {
        queue.delete(field);
        if (s.assume[field] === q.value) { q.own?.(); continue; }
        apply(field, q.value, false, null, q);
        return;
      }
    };
    const finish = (how: 'took' | 'refused' | 'failed'): void => {
      const b = busyNow();
      if (b === null) return;
      busy = null;
      if (how === 'took') { if (b.note !== null) lastNote = b.note; } else { b.back(); send(); }
      b.own?.();
      drain();
    };

    const check = (step: string, full: boolean): void => {
      const rows = replay();
      const want = rows.at(-1)?.after ?? s0;
      // While Reset is on its way its own resets are still running: only the Buy set is in place.
      const now = cur();
      if (resetOn) assert.equal(keyD(now.dec), keyD(want.dec), `${step}: the world's Buy set is the model's`);
      else assert.equal(keyS(now), keyS(want), `${step}: the world is the model's state`);
      assert.equal(m1.resetting(), resetOn, `${step}: Reset is on its way exactly while the model has it on its way`);
      const ln = flatTxt(byT(host, 'change-line')[0]!);
      const topR = rows.at(-1);
      if (topR === undefined) assert.doesNotMatch(ln, /Undo/, `${step}: no change, no Undo: ${ln}`);
      else {
        assert.equal(ln.startsWith(labelOf(topR.e)), true, `${step}: the line names the newest change "${labelOf(topR.e)}": ${ln}`);
        assert.match(ln, new RegExp(`Undo ${rows.length} changes?\\b`), `${step}: ${rows.length} changes: ${ln}`);
        if (!startMoved) assert.notEqual(m1.wasEnd(), null, `${step}: was is never null while a change is shown`);
        const from = planOf(topR.before, P), to = planOf(topR.after, P);
        const gone = Math.max(0, ghostsOf(to) - ghostsOf(from)) || goneKeys(from, to);
        const g = /(\d+) more not needed/.exec(ln);
        if (g !== null) assert.equal(Number(g[1]), gone, `${step}: the newest change's own rows: ${ln}`);
        // Between events the figures may still be those at the prices before the last move (the new ones are on their way); at rest they are exact.
        const n = topR.e.note;
        if (n !== undefined && ln.startsWith(`${labelOf(topR.e)} · Δ`)) assert.equal([P, 0, 1, 2, 3].some((q) => ln.startsWith(`${labelOf(topR.e)} · ${n.tail(planOf(topR.before, q), planOf(topR.after, q))} `)), true, `${step}: the note's own figures: ${ln}`);
      }
      if (!full) return;
      const nowP = planOf(now, P);
      const was = topR === undefined ? null : totalsOf(planOf(s0, P));
      const e = topR?.e;
      const label = e === undefined ? null : e.buy !== undefined ? labelOf(e) : `${labelOf(e)} · ${e.note!.tail(planOf(topR!.before, P), planOf(topR!.after, P))}`;
      const gone = topR === undefined ? 0 : ((f: FPlan, t: FPlan) => Math.max(0, ghostsOf(t) - ghostsOf(f)) || goneKeys(f, t))(planOf(topR.before, P), planOf(topR.after, P));
      const wantLine = changeLine({ label, now: totalsOf(nowP), was, count: rows.length, gone, start: 0, onUndo: () => undefined, onReset: () => undefined, controls: true }) as unknown as El;
      assert.equal(ln, flatTxt(wantLine), `${step}: the line at rest`);
      const tilesWant = tilesView({ plan: nowP, names, now: 0, was, open: false, onToggle: () => undefined, instead: { cost: null, why: 'unread', name: 'Obelisk', hub: 'Jita' }, notPriced: [] }) as unknown as El;
      assert.equal(flatTxt(host.kids[0]!), flatTxt(tilesWant), `${step}: the tiles at rest`);
    };

    // One plan or answer lands. A plan for the state now made at prices before the last move was overtaken by the price re-plan, so the wizard
    // never draws it.
    const land = (i: number): void => {
      const f = fly.splice(i, 1)[0]!;
      if (f.kind !== 'plan') { f.go(); return; }
      const m = made.get(f.plan)!;
      if (keyS(m.st) === keyS(cur()) && m.e !== E) return;
      landed.push(f.plan);
      upd(f.plan);
    };
    const rest = async (step: string): Promise<void> => {
      calm = true;
      // Everything on its way lands; a change in flight takes, and the commits queued behind it run, one at a time.
      for (let guard = 0; guard < 2000; guard++) {
        if (fly.length > 0) land(Math.floor(rnd() * fly.length));
        else if (busyNow() !== null) finish('took');
        else break;
        await tick();
      }
      // The wizard draws the plan for the state now last; a new plan drawn gives a plan that failed its three tries again.
      const pl = planOf(cur(), P);
      landed.push(pl);
      upd(pl);
      for (let guard = 0; fly.length > 0 && guard < 500; guard++) { land(Math.floor(rnd() * fly.length)); await tick(); }
      calm = false;
      startMoved = false;
      check(step, true);
    };

    upd(planOf(cur(), P));
    const log: string[] = [];
    for (let i = 0; i < 40; i++) {
      const r = rnd();
      // While Reset is on its way the player can only toggle rows; plans and prices go on landing; a Longest job or Prices commit takes no effect.
      const calmPage = !resetOn;
      let step: string;
      if (r < 0.18) {
        const item = pick(ITEMS);
        step = `toggle ${item}`;
        toggle([item], null);
      } else if (r < 0.24) {
        const items = ITEMS.filter(() => rnd() < 0.7);
        const on = rnd() < 0.5;
        step = `group ${on ? 'Buy' : 'Build'} ${items.join('+')}`;
        toggle(items, on);
      } else if (r < 0.31) {
        step = 'undo';
        const u = byT(host, 'change-undo')[0];
        const topE = replay().at(-1)?.e;
        if (calmPage && u !== undefined && topE !== undefined) {
          if (topE.buy !== undefined) model.pop();
          u.fire('click');
        }
      } else if (r < 0.36) {
        step = 'row undo';
        const n = lastNoteNow();
        if (calmPage && busy === null && n !== null && model.some((e) => e.note === n)) void n.undo();
      } else if (r < 0.47) {
        step = 'side change';
        const field: Field = rnd() < 0.5 ? 'cap' : 'side';
        const value = field === 'cap' ? pick(CAPS.filter((c) => c !== s.assume.cap)) : s.assume.side === 'sell' ? 'buy' : 'sell';
        if (!calmPage) {
          // The pace selector m1 draws commits nothing now; the wizard's Prices row asks m1 and commits nothing either.
          step = `${field} change during Reset`;
          const before = JSON.stringify([s.assume, [...queue.keys()], capCalls]);
          if (field === 'cap') byT(host, 'maxjob-pick')[4]!.fire('click');
          else if (!m1.resetting()) apply(field, value, false, null);
          assert.equal(JSON.stringify([s.assume, [...queue.keys()], capCalls]), before, `seed ${seed}: a ${field} commit made while Reset is on its way takes no effect`);
        } else if (busy === null) apply(field, value, false, null);
        else { step = `${field} change queued`; queue.set(field, { value, rAt: ++rseq, mAt: m1.reserve() }); }
      } else if (r < 0.55) {
        const how = rnd();
        step = how < 0.6 ? 'change took' : how < 0.8 ? 'change refused' : 'change failed';
        finish(how < 0.6 ? 'took' : how < 0.8 ? 'refused' : 'failed');
      } else if (r < 0.60) {
        step = 'reset';
        const btn = byT(host, 'change-reset')[0];
        if (calmPage && btn !== undefined && replay().length > 0) {
          // Pressed while a change is in flight: it may still take, be refused or fail; the commits queued behind it are dropped; Reset's own
          // resets wait behind it.
          const b = busyNow();
          if (b !== null) step = queue.size > 0 ? 'reset over a change in flight and queued' : 'reset over a change in flight';
          resetOn = true;
          resetTo = { cap: s0.a.cap, side: DEF };
          held = replay().filter((x) => x.e.note !== undefined).map((x) => x.e);
          model = [];
          btn.fire('click');
          send();
        }
      } else if (r < 0.64) {
        step = 'lost price';
        // The wizard drops a Buy whose price is gone for certain while it draws the same plan again, then plans again.
        if (calmPage && s.dec.size > 0 && prevPl !== null) {
          const k = pick([...s.dec].sort());
          s.dec.delete(k);
          const by = replay().reverse().find((x) => x.e.buy?.set.has(k) === true);
          if (by !== undefined) by.e.buy!.set.set(k, false); else s0.dec.delete(k);
          upd(prevPl);
          send();
        }
      } else if (r < 0.70) {
        step = 'prices';
        // Prices move at any time, inside a change's wait too: the re-plan carries the new epoch, and no change is ever credited with the move.
        E += 1;
        P = (P + 1 + Math.floor(rnd() * 3)) % 4;
        send();
      } else if (r < 0.75) {
        step = 'redraw';
        if (prevPl !== null) upd(prevPl);
      } else if (r < 0.79) {
        step = 'old plan';
        // A plan for a state already left, or for the state now at prices a plan drawn since replaced.
        const old = landed.filter((pl) => { const m = made.get(pl)!; return keyS(m.st) !== keyS(cur()) || (maxEp !== null && m.e < maxEp); });
        if (old.length > 0) upd(pick(old));
      } else {
        step = 'land';
        if (fly.length > 0) land(Math.floor(rnd() * fly.length));
      }
      await tick();
      log.push(step);
      check(`seed ${seed}, step ${i} (${log.slice(-6).join(', ')})`, false);
      if (rnd() < 0.12) await rest(`seed ${seed}, step ${i} at rest (${log.slice(-6).join(', ')})`);
    }
    await rest(`seed ${seed}, end (${log.slice(-6).join(', ')})`);
  };
  for (let seed = 1; seed <= 200; seed++) {
    try { await run(seed); } catch (e) { (e as Error).message = `seed ${seed}: ${(e as Error).message}`; throw e; }
  }
});

test('formulaNotes: the off note only with the flag; nothing for a plan without either', () => {
  assert.deepEqual(formulaNotes({}), []);
  assert.deepEqual(formulaNotes({ formulasOff: false }), []);
  assert.deepEqual(formulaNotes({ formulasOff: true }), ['Blueprints could not be read from Assets: reaction formulas are left out of the total.']);
});

// Fastest works out the plan of each Longest job choice on the press and takes the one that ends first.
const paceRig = (ends: Record<number, number | Error | 'refused' | 'never'>, cap = 30 * D) => {
  const s = { dec: new Set<string>(), cap };
  const asked: number[] = [], set: Array<number | null> = [], made = new WeakMap<FPlan, number>();
  let gate: Promise<void> | null = null, resets: Promise<void> | null = null;
  const planOf = (c: number): FPlan => {
    const e = ends[c / D]!;
    const p = { ...rePlan(B1, typeof e === 'number' ? e * D : 1, 1000 - c / D), pass1Jobs: [], capTotal: null, capJobs: e === 'refused' ? ['1:1'] : [] } as unknown as FPlan;
    made.set(p, c);
    return p;
  };
  const key = (c: unknown): string => String(c);
  const m1 = createM1({
    now: () => 0, hub: 'Jita', cell: () => undefined, getDec: () => s.dec, setDec: (d) => { s.dec = new Set(d); },
    getCap: () => s.cap, setCap: async (c) => { set.push(c); s.cap = c!; m1.update(planOf(c!), obelisk); },
    madeOf: (p) => ({ dec: new Set(s.dec), assume: key(made.get(p)) }), replan: async () => planOf(s.cap),
    resetAssume: async () => { await resets; }, offDefault: () => null, width: () => 0, decided: () => undefined, ghosts: () => 0, timeoutMs: 20,
    state: () => ({ dec: s.dec, a: { assume: { longestJobS: s.cap } } }), keyOf: (a) => key((a.assume as { longestJobS: number }).longestJobS),
    planAt: async (st) => {
      const c = (st.a.assume as { longestJobS: number }).longestJobS;
      asked.push(c / D);
      await gate;
      const e = ends[c / D];
      if (e === 'never') await new Promise(() => undefined);
      if (e instanceof Error) throw e;
      return planOf(c);
    },
  });
  m1.update(planOf(cap), obelisk);
  const host = m1.host as unknown as El;
  const at = (hook: string, v: string): El => byT(host, hook).find((b) => b.getAttribute('data-v') === v)!;
  const tick = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  return {
    m1, s, asked, set, host, at, tick, help: (): string => byT(host, 'pace')[0]!.all().find((k) => k.attrs.get('class') === 'in-pacehelp')!.textContent,
    press: async (): Promise<void> => { at('pace-pick', 'fast').fire('click'); await tick(); },
    hold: (): (() => void) => { let go = (): void => undefined; gate = new Promise((r) => { go = r; }); return () => { gate = null; go(); }; },
    holdReset: (): void => { resets = new Promise(() => undefined); },
  };
};
/** The days of the Avatar on one pilot with ten slots of each kind, measured with the engine. */
const AVATAR_ONE = { 30: 257.87, 14: 251.68, 7: 244.12, 3: 250.27, 1: 267.85 };

test('KI-43: Fastest takes the choice whose plan ends first, not the one-day jobs', async () => {
  const x = paceRig(AVATAR_ONE);
  await x.tick();
  assert.deepEqual(x.asked, [], 'no plan is worked out before the press');
  await x.press();
  assert.deepEqual(x.asked, [30, 14, 7, 3, 1]);
  assert.deepEqual(x.set, [7 * D]);
  assert.equal(x.at('pace-pick', 'fast').getAttribute('aria-pressed'), 'true');
  assert.equal(x.at('maxjob-pick', '7').getAttribute('aria-pressed'), 'true');
  assert.match(x.at('pace-pick', 'fast').textContent, /993 jobs · 244 d/);
  assert.match(x.help(), /takes the one that ends first\.$/);
});

test('KI-43: choices that end together leave the longest one, and the one already set stays', async () => {
  const x = paceRig({ 30: 9, 14: 8, 7: 8, 3: 8, 1: 8.5 });
  await x.press();
  assert.deepEqual(x.set, [14 * D], 'the fewest jobs of those that end first');
  const own = paceRig({ 30: 9, 14: 8, 7: 8, 3: 8, 1: 8.5, 0.5: 7 }, D / 2);
  await own.press();
  assert.deepEqual(own.set, [D / 2], 'a longest job of the player\'s own that ends sooner is not made worse');
});

test('KI-43: a choice that would be refused is passed over', async () => {
  const size = new Error('too many jobs'); size.name = 'PlanSizeError';
  const x = paceRig({ 30: 9, 14: 8, 7: 7, 3: 'refused', 1: size });
  await x.press();
  assert.deepEqual(x.set, [7 * D]);
});

test('KI-43: a plan that fails or does not answer changes nothing and says so', async () => {
  const bad = paceRig({ ...AVATAR_ONE, 3: new Error('engine') });
  await bad.press();
  assert.deepEqual(bad.set, []);
  assert.equal(bad.help(), 'Fastest could not be worked out.');
  const late = paceRig({ ...AVATAR_ONE, 3: 'never' });
  await late.press();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(late.set, []);
  assert.equal(late.help(), 'Fastest was not worked out in time.');
  assert.equal(late.at('pace-pick', 'fast').getAttribute('aria-pressed'), 'false');
});

test('KI-43: another choice made while Fastest is worked out wins; a redraw does not stop it and a second press asks nothing more', async () => {
  const x = paceRig(AVATAR_ONE);
  let go = x.hold();
  await x.press();
  assert.equal(x.help(), 'Working out each Longest job choice…');
  x.at('maxjob-pick', '14').fire('click');
  go(); await x.tick();
  assert.deepEqual(x.set, [14 * D]);
  assert.match(x.help(), /ends first\.$/);
  const y = paceRig(AVATAR_ONE);
  go = y.hold();
  await y.press();
  y.m1.update({ ...rePlan(B1, 257.87 * D, 970), capTotal: null } as unknown as FPlan, obelisk);
  assert.equal(y.help(), 'Working out each Longest job choice…');
  await y.press();
  go(); await y.tick();
  assert.deepEqual([y.asked, y.set], [[30, 14, 7, 3, 1], [7 * D]]);
});

test('KI-43: Fastest is pressed only while its answer holds', async () => {
  const x = paceRig(AVATAR_ONE);
  await x.press();
  x.at('maxjob-pick', '3').fire('click'); await x.tick();
  assert.equal(x.at('pace-pick', 'fast').getAttribute('aria-pressed'), 'false', 'another choice');
  x.at('maxjob-pick', '7').fire('click'); await x.tick();
  assert.equal(x.at('pace-pick', 'fast').getAttribute('aria-pressed'), 'true', 'back on it');
  x.s.dec = new Set(['1:1']); x.m1.decisions();
  x.at('maxjob-pick', '7').fire('click'); await x.tick();
  assert.equal(x.at('pace-pick', 'fast').getAttribute('aria-pressed'), 'false', 'a Buy may move what ends first');
});

test('KI-43: Fastest does nothing while Reset is on its way or once the page is closed', async () => {
  const x = paceRig(AVATAR_ONE);
  x.holdReset();
  x.m1.reset(); await x.tick();
  await x.press();
  assert.deepEqual(x.asked, []);
  const y = paceRig(AVATAR_ONE), go = y.hold();
  await y.press();
  y.m1.dispose();
  go(); await y.tick();
  assert.deepEqual([y.asked, y.set], [[30], []]);
});
