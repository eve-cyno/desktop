// The Build or buy view switch and the Raw materials view.
// The By stage guard below pins today's table over off-default plans (golden file test/fixtures/views/stage.golden.json, generated from the code before the switch existed, commit ff9cada2f; a missing file FAILS, only `UPDATE_GOLDEN=1` writes it).
// One later change altered one thing in it: the pressed Pace and Longest job buttons say the jobs of the drawn plan.
// The layout work changed one more: an empty hint cell has no data-l (the stacked table drew "Hint:" with nothing after it).
// A group with a split item names no saving and no finish effect: "Part bought, part built" (the cases with b split).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { El } from './fakedom.js';
import { buildRig, flush, byT, one, text, world, cellsOf, TRIT, PYER, MEXA, CARBIDE, type RigOpts } from './fakes/views-rig.js';
import { doc } from './fakedom.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOME_STATION = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home' } as never;
const golden = join(root, 'test', 'fixtures', 'views', 'stage.golden.json');

/** One line per element: depth, tag, sorted attributes, own text. The view bar is left out: it is the one thing the switch adds.
 * So is the class `in-lined` (the table the busy line and the row lines follow), which the golden file is older than. */
function ser(e: El, depth: number, out: string[]): void {
  if (e.getAttribute('data-t') === 'view-bar') return;
  const attrs = [...e.attrs.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${k === 'class' ? v.replace(/ in-lined$/, '') : v}`).join(' ');
  out.push(`${' '.repeat(depth)}${e.tag} ${attrs} | ${e.text}`);
  for (const k of e.kids) ser(k, depth + 1, out);
}
// The golden predates the best-price marks (wizard-best.test.ts holds them): the legend, the glyphs, the tint classes and the verdict line of a
// cell's title are left out, so the guard still holds every other byte of the table. So is the line about Home prices above it (review-late-random.test.ts holds it).
export const snapshot = (body: El): string => {
  const out: string[] = []; ser(body, 0, out);
  const lines: string[] = [];
  let legend = -1;
  for (const line of out.join('\n').replace(/title=(?:Best price|Same cost)[^\n|]*\n/g, 'title=').split('\n')) {
    const depth = line.length - line.trimStart().length;
    if (legend >= 0 && depth > legend) continue;
    legend = line.includes('data-t=best-legend') ? depth : -1;
    if (legend < 0 && !line.includes('data-t=best-mark') && !line.includes('data-t=home-scope-note')) lines.push(line.replace(/(class=[^=]*?) in-(best|part|tie)(?= |$)/, '$1'));
  }
  return lines.join('\n');
};

/** Off-default plans: every one has a Buy or a split set, stock present, custom slots or no price. */
export const CASES: Record<string, RigOpts> = {
  'buy c (ghost below)': { dec: ['c'] },
  'buy b, split a leaf row': { dec: ['b'], split: { f: 10 } },
  'split b': { split: { b: 40 } },
  'side buy basis': { dec: ['c'], basis: { v: 2, side: 'buy', hub: 'jita', from: { side: false, home: false, haul: false } } as never },
  'custom slots, split': { dec: ['c'], split: { b: 25 }, slots: { 'group:30': { manufacturing: 2 } } },
  'no price on one leaf': { dec: ['c'], extra: { [PYER]: null } },
  // Home: Pyerite and Carbide have depth at Home (units and unit prices in hundredths of ISK); the rest falls to the hub.
  'home basis': { dec: ['c'], basis: { v: 2, side: 'sell', hub: 'jita', from: { side: false, home: true, haul: false } } as never, home: { market: HOME_STATION, ladder: { [PYER]: { price: 700, qty: 120 }, [CARBIDE]: { price: 1200, qty: 500 } } } },
  'market set (M column)': { dec: ['b'], split: { f: 10 }, home: { market: HOME_STATION, ladder: { [PYER]: { price: 700, qty: 120 }, [TRIT]: { price: 400, qty: 5000 } } } },
  'partial stock': { world: world({ d: { typeId: TRIT, demand: 100, stock: 70, sell: 500, bid: 450 }, f: { typeId: MEXA, demand: 50, stock: 10, sell: 1200, bid: 1100 } }) },
};

test('By stage guard: today\'s table over off-default plans is unchanged', async () => {
  const got: Record<string, string> = {};
  for (const [name, o] of Object.entries(CASES)) {
    const r = await buildRig(o);
    got[name] = snapshot(r.body);
    // Open every group once: the split controls and the bought lines live in the opened rows.
    for (let pass = 0; pass < 3; pass++) { for (const x of byT(r.body, 'group-expand')) if (x.text === '▸') x.fire('click'); await flush(); }
    got[name + ' (open)'] = snapshot(r.body);
    r.close();
  }
  if (process.env['UPDATE_GOLDEN'] === '1') {
    mkdirSync(dirname(golden), { recursive: true });
    writeFileSync(golden, JSON.stringify(got, null, 1) + '\n');
    return;
  }
  assert.ok(existsSync(golden), 'the golden file is missing: regenerate it from the code before the switch (UPDATE_GOLDEN=1), never from this code');
  const want = JSON.parse(readFileSync(golden, 'utf8')) as Record<string, string>;
  assert.deepEqual(Object.keys(got), Object.keys(want));
  for (const k of Object.keys(want)) assert.equal(got[k], want[k], `By stage drifted: ${k}`);
});

// ---- the view switch and the Raw materials view ----
const chips = (r: { body: El }): El[] => byT(r.body, 'view-chip');
const press = async (r: { body: El }, id: string): Promise<void> => { chips(r).find((x) => x.getAttribute('data-id') === id)!.fire('click'); await flush(); };
const cell = (row: El, t: string): string => text(one(row, t));
const rowOf = (r: { body: El }, name: string): El => byT(r.body, 'mat-row').find((x) => x.getAttribute('data-id') === name)!;

test('view bar: the three chips as board frame 51 draws them, By stage pressed first', async () => {
  const r = await buildRig({ dec: ['c'] });
  const bar = one(r.body, 'view-bar');
  assert.equal(bar.className, 'in-viewbar');
  assert.equal(one(bar, 'build-view').className, 'in-seg');
  assert.deepEqual(chips(r).map((x) => [x.getAttribute('data-id'), x.getAttribute('aria-pressed'), text(x)]), [['stage', 'true', 'By stage'], ['tree', 'false', 'Tree'], ['raw', 'false', 'Raw materials']]);
  assert.equal(text(one(bar, 'view-note')), 'Same decisions in all three views.');
  // Board frame 51: the my-market / price-age chips row, then the bar, then hint-note.
  const kids = r.body.kids, at = kids.indexOf(bar);
  assert.equal(kids[at + 1], one(r.body, 'best-legend'), 'the best-price legend follows the bar');
  assert.equal(kids[at + 2], one(r.body, 'hint-note'), 'then hint-note');
  assert.ok(at > kids.indexOf(kids.find((x) => x.className === 'in-wchips')!), 'the bar follows the in-wchips row');
  r.close();
});

test('switching By stage, Raw, By stage keeps the decisions and the table, and asks the engine nothing', async () => {
  const r = await buildRig({ dec: ['c'], split: { b: 25 }, slots: { 'group:30': { manufacturing: 2 } } });
  const dec = [...r.s.dec], split = [...r.s.buyQty.entries()], before = snapshot(r.body), calls = r.plans();
  await press(r, 'raw');
  assert.equal(one(r.body, 'view-bar').querySelectorAll('[aria-pressed="true"]').map((x) => x.getAttribute('data-id')).join(), 'raw');
  assert.equal(byT(r.body, 'hint-note').length, 0, 'the table is gone in Raw');
  assert.ok(byT(r.body, 'mat-row').length > 0);
  await press(r, 'stage');
  assert.deepEqual([...r.s.dec], dec); assert.deepEqual([...r.s.buyQty.entries()], split);
  assert.equal(snapshot(r.body), before, 'the table is the one it was');
  assert.equal(r.plans(), calls, 'no plan call for a switch');
  r.close();
});

test('Raw: one row per bought type with needed, from stock, to buy, unit and line, stock at 0 with its market value in brackets', async () => {
  const r = await buildRig({ dec: ['c'] });
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'mat-count')), '2 leaf materials, at Jita sell');
  assert.deepEqual(text(one(r.body, 'mat-header')), 'ItemNeededFrom stockTo buyUnit priceLine cost');
  // Rows by name, in the order line cost high to low (Pyerite 1,600, Carbide 1,040).
  assert.deepEqual(byT(r.body, 'mat-row').map((x) => x.getAttribute('data-id')), ['Pyerite', 'Carbide']);
  const p = rowOf(r, 'Pyerite'), c = rowOf(r, 'Carbide');
  assert.deepEqual(['mat-need', 'mat-stock', 'mat-qty', 'mat-price', 'mat-total'].map((t) => cell(p, t)), ['200', '—', '200', '8.00', '1,600']);
  assert.deepEqual(['mat-need', 'mat-stock', 'mat-qty', 'mat-price', 'mat-total'].map((t) => cell(c, t)), ['100', '20(market 260 ISK)', '80', '13.00', '1,040']);
  assert.equal(text(one(c, 'stock-market')), '(market 260 ISK)');
  assert.equal(one(c, 'mat-name').className, 'in-name');
  assert.equal(one(c, 'mat-total').getAttribute('data-l'), 'Line cost');
  assert.equal(r.plans() > 0, true);
  r.close();
});

test('Raw total equals the table\'s total-buy when every price is present, after the same decisions', async () => {
  for (const o of [{ dec: ['c'] }, { dec: ['b'] }, { split: { b: 40 } }, { dec: ['c'], basis: CASES['side buy basis']!.basis }] as RigOpts[]) {
    const r = await buildRig(o);
    const tbl = text(one(one(r.body, 'buy-totals'), 'total-buy')).replace(/^Buy total at \S+ sell /, '');
    await press(r, 'raw');
    assert.equal(text(one(r.body, 'cost-total').all().find((x) => x.tag === 'b')!), tbl, JSON.stringify(Object.keys(o)));
    assert.equal(text(one(r.body, 'cost-total')), `Still to buy, at Jita sell${tbl}`);
    r.close();
  }
});

test('Raw Needed: a plain Buy shows the plan\'s demand, and Needed less From stock is the bought quantity and the line', async () => {
  const w = world();
  const r = await buildRig({ dec: ['c'], world: w });
  await press(r, 'raw');
  const c = rowOf(r, 'Carbide');
  assert.equal(cell(c, 'mat-need'), String(w.c.demand), 'the plan\'s demand for the bought node');
  assert.equal(cell(c, 'mat-stock'), `${w.c.stock}${cell(c, 'stock-market')}`);
  assert.equal(cell(c, 'mat-qty'), String(w.c.demand - w.c.stock), 'what the table\'s buy line says');
  assert.equal(cell(c, 'mat-total'), String((w.c.demand - w.c.stock) * 13).replace(/\B(?=(\d{3})+$)/g, ','), 'quantity times the 13.00 unit');
  const pyer = rowOf(r, 'Pyerite');
  assert.equal(cell(pyer, 'mat-need'), String(w.e.demand));
  r.close();
});

// What Needed means off a plain Buy (the plan's deviation, see the wizard-views.ts header):
//  - a split of a built node (Engine, 40 of 100 bought): From stock is "—" and Needed is the bought part, 40;
//  - a type that several bought nodes share (Pyerite under Engine, 200, and under Avatar, 50 with 10 on hand): one row, Needed is the sum of
//    the demands (250), From stock the stock those nodes use (10), To buy what is left (240).
test('Raw Needed: a split shows the bought part with no stock, a shared type sums the demands of its nodes', async () => {
  const r = await buildRig({ split: { b: 40 } });
  await press(r, 'raw');
  const eng = rowOf(r, 'Engine');
  assert.deepEqual(['mat-need', 'mat-stock', 'mat-qty'].map((t) => cell(eng, t)), ['40', '—', '40']);
  r.close();
  const w = world({ f: { typeId: PYER, demand: 50, stock: 10, sell: 800, bid: 720 } });
  const sh = await buildRig({ world: w });
  await press(sh, 'raw');
  const rows = byT(sh.body, 'mat-row').filter((x) => x.getAttribute('data-id') === 'Pyerite');
  assert.equal(rows.length, 1, 'one row per type');
  assert.deepEqual(['mat-need', 'mat-qty'].map((t) => cell(rows[0]!, t)), [String(w.e.demand + w.f.demand), String(w.e.demand + w.f.demand - 10)]);
  assert.equal(cell(rows[0]!, 'mat-stock').replace(/\(.*$/, ''), '10');
  sh.close();
});

const NOTE = 'Stock counts as 0 ISK in every cost and total; its market value at Jita sell is shown in brackets. Only what you buy is listed: the leaves of the tree. Built items and their inputs are not repeated here.';
const NOTE_BID = NOTE.replace('Jita sell is shown', 'Jita buy is shown');
test('Raw note names the basis the stock bracket is read at: buy under side buy, sell otherwise', async () => {
  const buy = await buildRig({ dec: ['c'], basis: CASES['side buy basis']!.basis });
  await press(buy, 'raw');
  assert.equal(text(one(buy.body, 'raw-note')), NOTE_BID);
  buy.close();
  const sell = await buildRig({ dec: ['c'] });
  await press(sell, 'raw');
  assert.equal(text(one(sell.body, 'raw-note')), NOTE);
  sell.close();
});

test('Raw markup: in-rows, cost-total and raw-note are siblings of in-sec (frames 61 and 70 to 72), and the item cell has no copy button', async () => {
  const r = await buildRig({ dec: ['c'] });
  await press(r, 'raw');
  const sec = r.body.kids.find((x) => x.className === 'in-sec')!;
  assert.deepEqual(sec.kids.map((x) => x.tag), ['h3', 'span'], 'in-sec holds the heading and the count only');
  const at = r.body.kids.indexOf(sec);
  assert.deepEqual(r.body.kids.slice(at + 1).map((x) => x.className), ['in-rows in-lined', 'in-tot', 'in-note in-subline']);
  const item = one(rowOf(r, 'Carbide'), 'item');
  assert.equal(item.className, 'in-item');
  assert.deepEqual(item.kids.map((x) => x.getAttribute('data-t')), ['item-ico', 'mat-name']);
  assert.equal(item.all().filter((x) => x.tag === 'button' || /copy/.test(x.getAttribute('data-t') ?? '')).length, 0);
  r.close();
  const e = await buildRig({ world: world({ d: { typeId: TRIT, demand: 100, stock: 100, sell: 500, bid: 450 }, e: { typeId: PYER, demand: 200, stock: 200, sell: 800, bid: 720 } }) });
  await press(e, 'raw');
  const es = e.body.kids.find((x) => x.className === 'in-sec')!;
  assert.deepEqual(e.body.kids.slice(e.body.kids.indexOf(es)).map((x) => x.className), ['in-sec', 'in-note in-subline'], 'frame 72: the section and the one line');
  e.close();
});

test('Raw builds no By stage table: no observer, no day estimate, no price pull, and By stage comes back whole', async () => {
  const observed: unknown[] = [];
  const G = globalThis as { IntersectionObserver?: unknown };
  const was = G.IntersectionObserver;
  G.IntersectionObserver = class { observe(e: unknown): void { observed.push(e); } disconnect(): void { /* no-op */ } };
  try {
    const r = await buildRig({ dec: ['c'], split: { b: 25 } });
    for (let pass = 0; pass < 3; pass++) { for (const x of byT(r.body, 'group-expand')) if (x.text === '▸') x.fire('click'); await flush(); }
    const stage = snapshot(r.body), calls = r.cl.calls.length, seen = observed.length;
    await press(r, 'raw');
    await flush(); await flush();
    assert.equal(observed.length, seen, 'Raw observes no row');
    assert.equal(r.cl.calls.length, calls, 'Raw asks the engine nothing');
    assert.equal(byT(r.body, 'group-expand').length, 0);
    await press(r, 'stage');
    assert.equal(snapshot(r.body), stage, 'By stage is what it was, rebuilt from clean registries');
    r.close();
  } finally { G.IntersectionObserver = was; }
});

test('a view chip keeps the keyboard focus through the redraw', async () => {
  const r = await buildRig({ dec: ['c'] });
  for (const id of ['raw', 'stage', 'tree']) {
    chips(r).find((x) => x.getAttribute('data-id') === id)!.focus();
    await press(r, id);
    const now = chips(r).find((x) => x.getAttribute('data-id') === id)!;
    assert.ok(doc.activeElement === now, `${id}: the new chip has the focus`);
  }
  r.close();
});

test('Raw prices a row by the table\'s rule: a missing bid is not "unpriced" (the buy price falls back to sell), a missing sell is', async () => {
  // The table's predicate is "sell or buy null"; shortfallOf gives buy the sell price when there is no bid, so only a missing sell leaves a row unpriced.
  const cells = cellsOf(world());
  const c = cells.get(PYER) as never as { depth: object };
  cells.set(PYER, { ...c, depth: { ...c.depth, buyLadder: [] } } as never);
  const again = await buildRig({ dec: ['c'], cells });
  const tbl = text(one(one(again.body, 'buy-totals'), 'total-buy')).replace(/^Buy total at \S+ sell /, '');
  await press(again, 'raw');
  assert.equal(cell(rowOf(again, 'Pyerite'), 'mat-price'), '8.00', 'priced');
  assert.equal(text(one(again.body, 'cost-total').all().find((x) => x.tag === 'b')!), tbl, 'the total is the table\'s');
  assert.ok(!/no price/.test(text(one(again.body, 'raw-note'))));
  again.close();
});

const priced = (r: { body: El }): string[] => byT(r.body, 'mat-row').filter((x) => cell(x, 'mat-price') !== '—').map((x) => cell(x, 'mat-total'));

test('Raw (frame 70): a material without a price reads "—" for unit price and line cost, last, and stays out of the total', async () => {
  const r = await buildRig({ dec: ['c'], extra: { [PYER]: null } });
  assert.equal(byT(r.body, 'buy-totals').length, 0, 'the table shows no total');
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'mat-count')), '2 leaf materials, at Jita sell');
  const rows = byT(r.body, 'mat-row');
  assert.equal(rows.length, 2);
  const [ok, np] = rows as [El, El];
  assert.deepEqual(['mat-need', 'mat-stock', 'mat-qty', 'mat-price', 'mat-total'].map((t) => cell(np, t)), ['200', '—', '200', '—', '—']);
  assert.equal(cell(ok, 'mat-total'), '1,040', 'the priced row comes first');
  assert.equal(one(np, 'mat-price').getAttribute('data-l'), 'Unit price');
  assert.equal(one(np, 'mat-total').getAttribute('data-l'), 'Line cost');
  // The total is the sum of the priced rows: 1,040 hundredths-of-ISK-whole units, 10.40 ISK.
  assert.equal(text(one(r.body, 'cost-total')), `Still to buy, at Jita sell${text(one(r.body, 'cost-total').all().find((x) => x.tag === 'b')!)}`);
  assert.equal(text(one(r.body, 'cost-total').all().find((x) => x.tag === 'b')!), '1,040 ISK');
  assert.equal(text(one(r.body, 'raw-note')), `1 material has no price; the total counts the rest. ${NOTE}`, 'unpriced alone');
  assert.equal(one(r.body, 'raw-note').className, 'in-note in-subline');
  r.close();
});

test('Raw (frame 71): two unpriced materials read "materials have", the total is the priced rows\' sum, and the table has no total-buy', async () => {
  const r = await buildRig({ extra: { [PYER]: null, [TRIT]: null } });
  assert.equal(byT(r.body, 'buy-totals').length, 0);
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'raw-note')), `2 materials have no price; the total counts the rest. ${NOTE}`);
  assert.equal(byT(r.body, 'mat-row').filter((x) => cell(x, 'mat-price') === '—' && cell(x, 'mat-total') === '—').length, 2);
  assert.deepEqual(priced(r), []);
  assert.equal(byT(r.body, 'cost-total').length, 0, 'nothing priced, so no total to show');
  r.close();
});

test('Raw: the partial total is the sum of the priced lines, equal to what the full-price plan charges for them', async () => {
  const full = await buildRig({ extra: { [PYER]: [800, 720] } });
  await press(full, 'raw');
  const lines = Object.fromEntries(byT(full.body, 'mat-row').map((x) => [cell(x, 'mat-need'), cell(x, 'mat-total')]));
  full.close();
  const r = await buildRig({ extra: { [PYER]: null } });
  await press(r, 'raw');
  const sum = priced(r).reduce((a, x) => a + Number(x.replace(/,/g, '')), 0);
  assert.ok(sum > 0);
  assert.deepEqual(priced(r), [lines['100']!], 'the priced row keeps its cost');
  assert.equal(text(one(r.body, 'cost-total').all().find((x) => x.tag === 'b')!), `${sum.toLocaleString('en-US')} ISK`);
  r.close();
});

test('Raw (frame 72): stock covers every material, so no table, no total, count 0 and the one line', async () => {
  const r = await buildRig({ world: world({ d: { typeId: TRIT, demand: 100, stock: 100, sell: 500, bid: 450 }, e: { typeId: PYER, demand: 200, stock: 200, sell: 800, bid: 720 } }) });
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'mat-count')), '0 leaf materials');
  assert.equal(byT(r.body, 'mat-row').length, 0);
  assert.equal(byT(r.body, 'mat-header').length, 0);
  assert.equal(byT(r.body, 'cost-total').length, 0);
  assert.equal(text(one(r.body, 'raw-note')), 'Nothing to buy: stock covers every material.');
  assert.equal(one(r.body, 'raw-note').className, 'in-note in-subline');
  r.close();
});

test('Raw: with every price present the note is today\'s alone and the rows carry no dash', async () => {
  const r = await buildRig({ dec: ['c'] });
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'raw-note')), NOTE);
  assert.ok(byT(r.body, 'mat-row').every((x) => cell(x, 'mat-price') !== '—' && cell(x, 'mat-total') !== '—'));
  r.close();
});

test('Raw lists nothing but what is bought: the ghost rows below a bought node are not repeated', async () => {
  const r = await buildRig({ dec: ['c'] });
  await press(r, 'raw');
  assert.equal(byT(r.body, 'mat-row').length, 2, 'Tritanium sits under the bought Carbide and is not listed');
  r.close();
});

test('narrow (420 px) and light: a CSS-rule and data-w check (the fake DOM measures no overflow): the bar wraps, the Raw rows stack, the rules widen nothing', async () => {
  const css = readFileSync(join(root, 'static', 'main.css'), 'utf8');
  assert.match(css, /\.in-viewbar\{[^}]*flex-wrap:wrap/);
  // The fake DOM has no layout engine: the grid of a Raw row (fixed columns 110+110+110+100+140) is stacked by the container rules at 762 and 480 px.
  for (const w of ['762', '480']) {
    const blocks: string[] = [];
    for (let at = css.indexOf(`@container (max-width:${w}px)`); at >= 0; at = css.indexOf(`@container (max-width:${w}px)`, at + 1)) blocks.push(css.slice(at, css.indexOf('\n}\n', at)));
    assert.ok(blocks.some((x) => /\.in-cols\.in-mt(?:,[^{]*)?\{display:flex;flex-wrap:wrap/.test(x)), `at ${w}`);
  }
  assert.ok(!/\[data-scheme="light"\][^{]*\.(?:in-viewbar|in-mt-bb)[^{]*\{[^}]*(?:width|min-width|padding)/.test(css), 'no light-theme rule widens the bar or the rows');
  const r = await buildRig({ dec: ['c'], width: 420 });
  assert.equal(one(r.body, 'view-bar').getAttribute('data-w'), null);
  assert.equal(r.body.querySelectorAll('[data-w]').find((x) => x.className === 'in-m1')!.getAttribute('data-w'), 's');
  await press(r, 'raw');
  assert.equal(r.body.querySelectorAll('[data-w]').find((x) => x.className === 'in-m1')!.getAttribute('data-w'), 's');
  r.close();
});

// ---- more view cases ----
test('Raw names a blocked node above the list and marks the total as incomplete', async () => {
  const r = await buildRig({ blocked: ['b'], world: world({ f: { typeId: MEXA, demand: 50, stock: 10, sell: 1200, bid: 1100 } }) });
  await press(r, 'raw');
  const notes = byT(r.body, 'blocked-note');
  assert.equal(notes.length, 1);
  assert.match(text(notes[0]!), /Blocked: needs a Sotiyo/);
  assert.equal(byT(notes[0]!, 'edit-places').length, 1);
  assert.equal(byT(r.body, 'cost-total').length, 1);
  assert.match(text(one(r.body, 'raw-note')), /^Blocked items are not planned; the total counts the rest\. /);
  r.close();
});

test('Raw without a blocked node carries no blocked note and no incomplete wording', async () => {
  const r = await buildRig({ dec: ['c'] });
  await press(r, 'raw');
  assert.equal(byT(r.body, 'blocked-note').length, 0);
  assert.ok(!/Blocked items/.test(text(one(r.body, 'raw-note'))));
  r.close();
});

test('Raw while prices load shows the estimate tail and holds the "no price" note until the reads are in', async () => {
  const r = await buildRig({ dec: ['c'], extra: { [PYER]: null }, reading: { n: 1, m: 3 } });
  await press(r, 'raw');
  assert.equal(byT(r.body, 'estimate-chip').length, 1);
  assert.equal(byT(r.body, 'cost-note').length, 1);
  assert.ok(!/no price/.test(text(one(r.body, 'raw-note'))), 'a type not read yet is not unpriced');
  await press(r, 'tree');
  assert.equal(byT(r.body, 'estimate-chip').length, 1, 'the Tree says it too');
  r.close();
});

const BLK_ALONE = 'Blocked items are not planned; the total counts the rest. ';
test('Raw note wording (board revision 3): blocked alone, blocked with 1 or 2 unpriced as one sentence, unpriced alone, and a blocked node in no group', async () => {
  let r = await buildRig({ blocked: ['b'], world: world({ f: { typeId: MEXA, demand: 50, stock: 10, sell: 1200, bid: 1100 } }) });
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'raw-note')), `${BLK_ALONE}${NOTE}`, 'blocked alone');
  r.close();
  r = await buildRig({ blocked: ['b'], world: world({ f: { typeId: MEXA, demand: 50, stock: 10, sell: 1200, bid: 1100 } }), extra: { [MEXA]: null } });
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'raw-note')), `Blocked items are not planned and 1 material has no price; the total counts the rest. ${NOTE}`, 'blocked + 1 unpriced');
  r.close();
  r = await buildRig({ blocked: ['orphan'], extra: { [PYER]: null, [TRIT]: null } });
  await press(r, 'raw');
  assert.equal(byT(r.body, 'blocked-note').length, 0, 'no group carries the blocked row');
  assert.equal(text(one(r.body, 'raw-note')), `Blocked items are not planned and 2 materials have no price; the total counts the rest. ${NOTE}`, 'blocked in no group + 2 unpriced');
  r.close();
  r = await buildRig({ blocked: ['orphan'] });
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'raw-note')), `${BLK_ALONE}${NOTE}`, 'a blocked node in no group still shows the prefix');
  r.close();
  r = await buildRig({ extra: { [PYER]: null } });
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'raw-note')), `1 material has no price; the total counts the rest. ${NOTE}`, 'unpriced alone');
  r.close();
  r = await buildRig({ blocked: ['orphan'], world: world({ d: { typeId: TRIT, demand: 100, stock: 100, sell: 500, bid: 450 }, e: { typeId: PYER, demand: 200, stock: 200, sell: 800, bid: 720 } }) });
  await press(r, 'raw');
  assert.equal(text(one(r.body, 'raw-note')), 'Blocked items are not planned. Nothing to buy: stock covers every material.', 'orphan blocked node with nothing to buy: the empty branch');
  r.close();
  r = await buildRig({ blocked: ['orphan'], extra: { [PYER]: null }, reading: { n: 1, m: 3 } });
  await press(r, 'raw');
  const note = text(one(r.body, 'raw-note'));
  assert.ok(note.startsWith(BLK_ALONE), 'blocked prefix while prices are reading');
  assert.ok(!/no price/.test(note), 'a type not read yet is not unpriced, even next to a blocked node');
  r.close();
});
