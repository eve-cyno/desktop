// The best-price mark of the Build or buy rows (board block 3). Build cost against the price the plan buys at; a mark is a tint,
// a glyph and a title, never colour alone. The rig's plan: Engine builds for 400 ISK and buys for 50 ISK a unit of demand (w.b.demand), Carbide
// builds for 100 ISK and buys for 1,040 ISK. Buy figures are the engine's, so the price cells only decide whether a figure is on the price basis of the plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { El } from './fakedom.js';
import { freshUntil, type PriceCell } from '../src/prices/cache.js';
import { buildRig, cellsOf, depthCell, flush, byT, one, text, world, ENGINE, CARBIDE, TRIT, PYER, MEXA, MANY, NOW, type RigOpts, type Rig, type World } from './fakes/views-rig.js';

const HOME = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home' } as never;
const BUY_SIDE = { v: 2, side: 'buy', hub: 'jita', from: { side: false, home: false, haul: false } } as never;
const HAUL = { v: 2, side: 'sell', hub: 'jita', haul: { rateH: 1235, feeE4: 150, maxM3E4: 3_000_000, minRewardH: 5_000 }, from: { side: false, home: false, haul: false } } as never;
const HAUL_BUY = { ...(HAUL as object), side: 'buy' } as never;
/** Engine buys for 250 ISK, under its 400 ISK build cost. */
const cheapBuy = (o: Partial<World> = {}): World => world({ b: { demand: 5, stock: 0 }, ...o });

const openAll = async (r: { body: El }): Promise<void> => { for (let pass = 0; pass < 3; pass++) { for (const x of byT(r.body, 'group-expand')) if (x.text === '▸') x.fire('click'); await flush(); } };
const open = async (o: RigOpts = {}): Promise<Rig> => { const r = await buildRig({ edges: true, ...o }); await openAll(r); return r; };
const press = async (r: { body: El }, id: string): Promise<void> => { byT(r.body, 'view-chip').find((x) => x.getAttribute('data-id') === id)!.fire('click'); await flush(); };
const item = (r: { body: El }, key: string): El => byT(r.body, 'decision-item').find((x) => x.getAttribute('data-key') === key)!;
const group = (r: { body: El }, label: RegExp): El => byT(r.body, 'decision-row').find((x) => label.test(text(x)))!;
const treeRowOf = (r: { body: El }, key: string): El => byT(r.body, 'tree-row').find((x) => x.getAttribute('data-key') === key)!;

const KINDS = ['in-best', 'in-part', 'in-tie'];
interface Seen { kind: string; glyph: string; title: string }
/** The mark of one cell of a row: null when unmarked. A marked cell starts with its glyph, hidden from a screen reader, and has a title. */
const mark = (row: El, t: string): Seen | null => {
  const cell = byT(row, t)[0]!;
  const kind = KINDS.filter((k) => cell.hasClass(k));
  const glyphs = byT(cell, 'best-mark');
  if (kind.length === 0) { assert.equal(glyphs.length, 0, `${t}: a glyph on an unmarked cell`); return null; }
  assert.equal(kind.length, 1, `${t}: ${cell.className}`);
  assert.equal(glyphs.length, 1, t);
  assert.equal(cell.kids[0], glyphs[0], `${t}: the glyph comes first`);
  assert.equal(glyphs[0]!.getAttribute('aria-hidden'), 'true');
  return { kind: kind[0]!, glyph: text(glyphs[0]!), title: (cell.getAttribute('title') ?? '').split('\n')[0]! };
};
/** `build/buyS/buyB` of a table row: the class of each marked cell, '-' when unmarked. */
const marks = (row: El): string => ['cost-build', 'cost-buy', 'cost-buy-b'].map((t) => mark(row, t)?.kind.slice(3) ?? '-').join(' ');
const cellsWith = (w: World, type: number, cell: PriceCell): Map<number, PriceCell> => cellsOf(w).set(type, cell);
const thin = (type: number, sell: number, bid: number, qty: bigint): PriceCell => {
  const c = depthCell(type, sell, bid) as PriceCell & { depth: { ladder: Array<{ qty: bigint }> } };
  c.depth.ladder[0]!.qty = qty;
  return c;
};
const failed = (type: number, unit: bigint): PriceCell => ({ typeId: type, state: 'failed', pending: false, estimate: { unit, asOf: '2026-12-04T11:00:00Z', hub: 'jita', book: { buy: unit } } }) as unknown as PriceCell;
/** What the real engine sends for a bought node: its Build cost stays on it (400 ISK here) with no jobs, and no sign that a price below it is thin. */
const keepBuild = async (_p: unknown, run: () => Promise<unknown>): Promise<unknown> => {
  type Plan = { nodes?: Array<{ key: string; buildCost: number | null }> };
  const out = await run() as { result?: Plan } & Plan;
  for (const n of (out.result ?? out).nodes ?? []) if (n.key === 'b') n.buildCost = 40000;
  return out;
};
const reading = (type: number, sell: number, bid: number): PriceCell => ({ ...depthCell(type, sell, bid), pending: true }) as PriceCell;

test('build cheaper: the Build cost cell of the group and the item is marked, the Buy cells are not', async () => {
  const r = await open();
  for (const row of [item(r, 'b'), item(r, 'c'), group(r, /Reactions/)]) assert.equal(marks(row), 'best - -', text(row));
  assert.deepEqual(mark(item(r, 'c'), 'cost-build'), { kind: 'in-best', glyph: '✓', title: 'Best price: build' });
  r.close();
});

test('a marked cell keeps the hover it had under the best-price line: the Jobs and Materials split, the price source', async () => {
  const r = await open();
  const plain = await open({ world: cheapBuy() });
  const title = (row: El, t: string): string => byT(row, t)[0]!.getAttribute('title') ?? '';
  assert.match(title(item(r, 'b'), 'cost-build'), /^Best price: build\n.*ISK/);
  assert.match(title(item(plain, 'b'), 'cost-buy'), /^Best price: buy at Jita sell\. You chose Build: it costs 150 ISK more\nJita sell: 250\.00 ISK$/);
  r.close(); plain.close();
});

test('buy cheaper: the Buy S cell is marked; the title names the price basis and what the other choice costs more', async () => {
  const r = await open({ world: cheapBuy() });
  for (const row of [item(r, 'b'), group(r, /Capital components/)]) {
    assert.equal(marks(row), '- best -', text(row));
    const m = mark(row, 'cost-buy')!;
    assert.equal(m.glyph, '✓');
    assert.match(m.title, /^Best price: buy at Jita sell\. You chose Build: it costs 150 ISK more$/);
  }
  r.close();
});

test('the same cost on both sides is a tie on both cells', async () => {
  const r = await open({ world: world({ b: { demand: 8, stock: 0 } }) });
  const row = item(r, 'b');
  assert.equal(marks(row), 'tie tie -');
  for (const t of ['cost-build', 'cost-buy']) assert.deepEqual(mark(row, t), { kind: 'in-tie', glyph: '=', title: 'Same cost to build and to buy' });
  r.close();
});

test('part of the units at the home market at a good price: the part mark, with the two counts in the title', async () => {
  const r = await open({ world: cheapBuy(), home: { market: HOME, read: true, ladder: { [ENGINE]: { price: 4000, qty: 2 } } } });
  const row = item(r, 'b');
  assert.equal(marks(row), '- part -');
  const m = mark(row, 'cost-buy')!;
  assert.equal(m.glyph, '◐');
  assert.match(m.title, /^Best price: buy; the home market has 2 of 5 at a good price, the rest from Jita\. You chose Build: it costs /);
  r.close();
});

test('every unit at the home market: a plain best mark that says the home market', async () => {
  const r = await open({ world: cheapBuy(), home: { market: HOME, read: true, ladder: { [ENGINE]: { price: 4000, qty: 500 } } } });
  assert.match(mark(item(r, 'b'), 'cost-buy')!.title, /^Best price: buy at the home market\. You chose Build/);
  assert.equal(marks(item(r, 'b')), '- best -');
  r.close();
});

test('under the Jita buy basis the Buy B cell carries the mark, never Buy S', async () => {
  const r = await open({ world: cheapBuy(), basis: BUY_SIDE });
  const row = item(r, 'b');
  assert.equal(marks(row), '- - best');
  assert.match(mark(row, 'cost-buy-b')!.title, /^Best price: buy at Jita buy\. You chose Build/);
  assert.equal(text(one(r.body, 'best-legend')).includes('(Jita buy)'), true);
  // The Tree shows no Buy B column: a buy winner is not marked there, and the dearer Build is not either.
  await press(r, 'tree');
  assert.equal(mark(treeRowOf(r, 'b'), 'cost-build'), null);
  assert.equal(mark(treeRowOf(r, 'b'), 'cost-buy'), null);
  assert.equal(mark(treeRowOf(r, 'c'), 'cost-build')?.kind, 'in-best');
  r.close();
});

test('a tie under the Jita buy basis marks Build only in the Tree', async () => {
  const r = await open({ world: world({ b: { demand: 8, stock: 0 } }), basis: BUY_SIDE });
  await press(r, 'tree');
  assert.equal(mark(treeRowOf(r, 'b'), 'cost-build')?.kind, 'in-tie');
  assert.equal(mark(treeRowOf(r, 'b'), 'cost-buy'), null);
  r.close();
});

test('Tree: the same marks as the table, on rows and never on a ghost row or a raw input', async () => {
  const r = await open({ world: cheapBuy() });
  await press(r, 'tree');
  assert.equal(mark(treeRowOf(r, 'b'), 'cost-buy')?.kind, 'in-best');
  assert.equal(mark(treeRowOf(r, 'b'), 'cost-build'), null);
  assert.deepEqual(mark(treeRowOf(r, 'c'), 'cost-build'), { kind: 'in-best', glyph: '✓', title: 'Best price: build' });
  for (const k of ['d', 'e', 'f']) for (const t of ['cost-build', 'cost-buy']) assert.equal(mark(treeRowOf(r, k), t), null, `${k} ${t}`);
  r.close();
  const g = await open({ dec: ['b'] });
  await press(g, 'tree');
  for (const x of byT(g.body, 'tree-row').filter((x) => x.getAttribute('data-key') !== 'a' && x.getAttribute('data-key') !== 'f')) assert.equal(mark(x, 'cost-build') ?? mark(x, 'cost-buy'), null, text(x));
  assert.equal(mark(treeRowOf(g, 'b'), 'cost-build') ?? mark(treeRowOf(g, 'b'), 'cost-buy'), null, 'a bought row of the Tree');
  g.close();
});

test('no mark on a covered row, a row with no price, a split row, a blocked row, or under a bought node', async () => {
  const cases: Array<[string, RigOpts, string]> = [
    ['covered', { world: world({ c: { demand: 100, stock: 100 } }) }, 'c'],
    ['no price', { unpriced: ['c'] }, 'c'],
    ['under a bought node', { dec: ['b'] }, 'c'],
  ];
  for (const [name, o, key] of cases) {
    const r = await open(o);
    for (const x of byT(r.body, 'decision-item').filter((x) => x.getAttribute('data-key') === key)) assert.equal(marks(x), '- - -', name);
    await press(r, 'tree');
    // Under a bought node the Tree's rows are ghosts with no key: every row but the root, the bought node and its sibling raw line is one.
    const rows = key === 'c' && o.dec ? byT(r.body, 'tree-row').filter((x) => !['a', 'b', 'f'].includes(String(x.getAttribute('data-key')))) : [treeRowOf(r, key)];
    assert.ok(rows.length > 0, `${name}, tree rows`);
    for (const x of rows) for (const t of ['cost-build', 'cost-buy']) assert.equal(mark(x, t), null, `${name}, tree`);
    r.close();
  }
  const b = await open({ blocked: ['b'] });
  for (const x of [...byT(b.body, 'decision-item'), ...byT(b.body, 'decision-row')]) if (byT(x, 'cost-build').length > 0 && /Engine|Capital components/.test(text(x))) assert.equal(marks(x), '- - -', 'blocked');
  b.close();
});

test('a blocked row takes the marks off its whole group, not off the other rows of the stage', async () => {
  const r = await open({ blocked: ['b'], many: 1, cells: cellsOf(world()).set(MANY, depthCell(MANY, 500, 450)) });
  assert.equal(marks(group(r, /Capital components/)), '- - -');
  assert.equal(marks(item(r, 'x1')), 'best - -', 'the other row of the group is judged');
  r.close();
});

test('a split row: the Tree marks nothing, the table follows the hint', async () => {
  const r = await open({ split: { b: 40 } });
  assert.equal(marks(item(r, 'b')), 'best - -');
  assert.equal(marks(group(r, /Capital components/)), '- - -', 'its group has no saving to follow');
  await press(r, 'tree');
  for (const t of ['cost-build', 'cost-buy']) assert.equal(mark(treeRowOf(r, 'b'), t), null, t);
});

test('a price still being read, with no order book yet, of the row or of a material, gives no mark', async () => {
  for (const [name, type, row] of [['the row', ENGINE, 'b'], ['a material', TRIT, 'c']] as const) {
    const w = cheapBuy();
    const cell = { ...estimate(type, 500n), pending: true } as PriceCell;
    const r = await open({ world: w, cells: cellsWith(w, type, cell) });
    assert.equal(marks(item(r, row)), '- - -', name);
    r.close();
  }
});

test('a material priced from the estimate or past the end of the sell ladder takes the build cost off the basis: no mark, also one level up', async () => {
  for (const [name, cell] of [['thin ladder', thin(TRIT, 500, 450, 1n)], ['failed depth', failed(TRIT, 500n)]] as const) {
    const w = world();
    const r = await open({ world: w, cells: cellsWith(w, TRIT, cell) });
    assert.equal(marks(item(r, 'c')), '- - -', `${name}: Carbide`);
    assert.equal(marks(item(r, 'b')), '- - -', `${name}: Engine takes Carbide`);
    assert.equal(marks(group(r, /Reactions/)), '- - -', `${name}: the group`);
    r.close();
  }
  // A cheaper Buy is not marked either: the Build side is off the basis.
  const w = cheapBuy();
  const r = await open({ world: w, cells: cellsWith(w, PYER, thin(PYER, 800, 720, 1n)) });
  assert.equal(marks(item(r, 'b')), '- - -');
  assert.equal(marks(item(r, 'c')), 'best - -', 'Carbide takes no Pyerite');
  r.close();
});

test('a buy price past the end of the ladder is off the basis: no mark, whichever side is cheaper', async () => {
  const w = cheapBuy();
  const r = await open({ world: w, cells: cellsWith(w, ENGINE, thin(ENGINE, 5000, 4800, 1n)) });
  assert.equal(marks(item(r, 'b')), '- - -');
  r.close();
  const x = world();
  const y = await open({ world: x, cells: cellsWith(x, ENGINE, thin(ENGINE, 5000, 4800, 1n)) });
  assert.equal(marks(item(y, 'b')), '- - -');
  y.close();
  // Nor is a tie.
  const t = world({ b: { demand: 8, stock: 0 } });
  const z = await open({ world: t, cells: cellsWith(t, ENGINE, thin(ENGINE, 5000, 4800, 1n)) });
  assert.equal(marks(item(z, 'b')), '- - -');
  z.close();
});

test('the end of the home ladder alone is not off the basis: a short home ladder and a deep hub ladder keep the part mark', async () => {
  const w = cheapBuy();
  const home = { market: HOME, read: true, ladder: { [ENGINE]: { price: 4000, qty: 2 } } };
  const deep = await open({ world: w, home, cells: cellsWith(w, ENGINE, thin(ENGINE, 5000, 4800, 3n)) });
  assert.equal(marks(item(deep, 'b')), '- part -', 'the hub holds the other 3');
  deep.close();
  const short = await open({ world: w, home, cells: cellsWith(w, ENGINE, thin(ENGINE, 5000, 4800, 2n)) });
  assert.equal(marks(item(short, 'b')), '- - -', 'the hub holds 2 of the other 3');
  short.close();
});

test('under the Jita buy basis a price with no buy order, or read from the estimate, is uncertain: no mark', async () => {
  for (const cell of [{ ...depthCell(ENGINE, 5000, 4800) as object, depth: { ...depthCell(ENGINE, 5000, 4800).depth!, buyLadder: [] } } as unknown as PriceCell, failed(ENGINE, 5000n)]) {
    const w = cheapBuy();
    const r = await open({ world: w, basis: BUY_SIDE, cells: cellsWith(w, ENGINE, cell) });
    assert.equal(marks(item(r, 'b')), '- - -');
    r.close();
  }
});

test('the legend sits between the view bar and the table, in By stage and Tree, never in Raw', async () => {
  const r = await open();
  const legend = one(r.body, 'best-legend');
  assert.equal(legend.tag, 'p');
  assert.equal(legend.className, 'in-note');
  const kids = legend.parentNode!.kids;
  const at = kids.indexOf(legend);
  assert.equal(kids[at - 1]!.getAttribute('data-t'), 'view-bar');
  assert.deepEqual(legend.kids.map((k) => k.className), ['in-key in-best', '']);
  assert.equal(text(legend.kids[0]!), '✓Best price');
  assert.equal(text(legend.kids[1]!), 'Colours mark the side with the lower project cost; Buy is at the price the plan buys at (Jita sell)');
  await press(r, 'tree');
  assert.equal(byT(r.body, 'best-legend').length, 1);
  await press(r, 'raw');
  assert.equal(byT(r.body, 'best-legend').length, 0);
  r.close();
});

test('the legend has the part key only with a home market set', async () => {
  const r = await open({ home: { market: HOME, read: true, ladder: { [ENGINE]: { price: 4000, qty: 2 } } } });
  const legend = one(r.body, 'best-legend');
  assert.deepEqual(legend.kids.map((k) => k.className), ['in-key in-best', 'in-key in-part', '']);
  assert.equal(text(legend.kids[1]!), '◐Best price, part from the home market');
  for (const k of legend.kids.slice(0, 2)) assert.equal(byT(k, 'best-mark')[0]!.getAttribute('aria-hidden'), 'true');
  r.close();
});

test('the legend names the prices the plan buys at: the home market first, then the hub', async () => {
  const away = { market: HOME, read: true, ladder: { [ENGINE]: { price: 4000, qty: 2 } } };
  const atHub = { market: { ...(HOME as object), stationId: 60003760 } as never, ladder: {} };
  const haul = { basis: HAUL, deps: { volumes: volumesOf(null) } };
  const cases: Array<[RigOpts, string]> = [
    [{ home: away }, 'home market, then Jita sell'],
    [{ ...haul, home: away }, 'home market, then Jita sell + haul'],
    [haul, 'Jita sell + haul'],
    [{ home: atHub }, 'home market sell'],
    // Nothing is hauled from a home market at the hub.
    [{ ...haul, home: atHub }, 'home market sell'],
    [{ basis: BUY_SIDE }, 'Jita buy'],
    [{ ...haul, basis: HAUL_BUY }, 'Jita buy + haul'],
    [{ basis: BUY_SIDE, home: atHub }, 'Jita buy'],
    [{ ...haul, basis: HAUL_BUY, home: atHub }, 'Jita buy'],
    // The buy side takes the cheaper home market orders first too, and its bid is landed.
    [{ basis: BUY_SIDE, home: away }, 'home market, then Jita buy'],
    [{ ...haul, basis: HAUL_BUY, home: away }, 'home market, then Jita buy + haul'],
  ];
  for (const [o, basis] of cases) {
    const r = await open(o);
    assert.equal(text(one(r.body, 'best-legend').kids.at(-1)!), `Colours mark the side with the lower project cost; Buy is at the price the plan buys at (${basis})`);
    r.close();
  }
});

test('under the Jita buy basis with hauling the mark title names the haul: the bid is landed', async () => {
  const r = await open({ world: cheapBuy(), basis: HAUL_BUY, deps: { volumes: volumesOf(null) } });
  assert.equal(mark(item(r, 'b'), 'cost-buy-b')!.title.split('. You')[0], 'Best price: buy at Jita buy + haul');
  r.close();
});

test('the title of a mark at a home market at the hub names no haul: nothing is hauled', async () => {
  const w = cheapBuy();
  const r = await open({ world: w, basis: HAUL, deps: { volumes: volumesOf(null) }, home: { market: { ...(HOME as object), stationId: 60003760 } as never, ladder: {} } });
  assert.equal(mark(item(r, 'b'), 'cost-buy')!.title.split('. You')[0], 'Best price: buy at the home market');
  r.close();
});

test('at a home market at the hub under the buy side the mark title names the hub bid as the legend does: nothing is hauled', async () => {
  const w = cheapBuy();
  const r = await open({ world: w, basis: HAUL_BUY, deps: { volumes: volumesOf(null) }, home: { market: { ...(HOME as object), stationId: 60003760 } as never, ladder: {} } });
  assert.equal(mark(item(r, 'b'), 'cost-buy-b')!.title.split('. You')[0], 'Best price: buy at Jita buy');
  r.close();
});

test('the legend of a plan past the job limit names the home market its rows are priced with', async () => {
  // Only the split plan is too large; its rows are planned with splitting off.
  const tooMany = async (p: unknown, run: () => Promise<unknown>): Promise<unknown> => {
    if ((p as { split?: { thirtyDays?: boolean } }).split?.thirtyDays !== true) return run();
    throw Object.assign(new Error('industry: the answer is larger than the client takes'), { name: 'IndustryError', code: 'too_large' });
  };
  const r = await open({ gate: tooMany, home: { market: HOME, read: true, ladder: { [ENGINE]: { price: 4000, qty: 2 } } } });
  assert.ok(byT(r.body, 'msg-error').some((x) => text(x).includes('The plan is too large')), 'the plan is refused');
  assert.equal(text(one(r.body, 'best-legend').kids.at(-1)!), 'Colours mark the side with the lower project cost; Buy is at the price the plan buys at (home market, then Jita sell)');
  r.close();
});

test('past the job limit a group with a split item says that it is on both sides, and keeps the mark of the two figures of its row', async () => {
  const tooMany = async (p: unknown, run: () => Promise<unknown>): Promise<unknown> => {
    if ((p as { split?: { thirtyDays?: boolean } }).split?.thirtyDays !== true) return run();
    throw Object.assign(new Error('industry: the answer is larger than the client takes'), { name: 'IndustryError', code: 'too_large' });
  };
  const r = await open({ gate: tooMany, split: { b: 40 } });
  const row = group(r, /Capital components/);
  assert.equal(text(one(row, 'build-hint')), 'Part bought, part built');
  assert.equal(marks(row), 'best - -');
  r.close();
});

test('the title of a mark names the formula only the Build has to buy', async () => {
  const FORMULA = 46166;
  const r = await open({ formula: FORMULA, cells: cellsWith(world(), FORMULA, depthCell(FORMULA, 5_000_000, 4_000_000)) });
  // Carbide builds for 100 ISK and buys for 1,040 ISK, and the formula costs 50,000 ISK: the mark is on the dearer cell of the two.
  assert.equal(text(one(item(r, 'c'), 'build-hint')).replace(/Finish.*$/, ''), 'Buy saves 49,060 ISK (building needs a formula, 50,000 ISK)');
  assert.equal(mark(item(r, 'c'), 'cost-buy')!.title, 'Best price: buy at Jita sell. You chose Build: it costs 49,060 ISK more. Building also needs a reaction formula (50,000 ISK)');
  r.close();
});

test('the title of a mark says what the other choice costs more', async () => {
  const buy = await open({ dec: ['b'], gate: keepBuild });
  assert.equal(mark(item(buy, 'b'), 'cost-build')!.title, 'Best price: build. You chose Buy: it costs 4,600 ISK more');
  buy.close();
  const build = await open({ world: cheapBuy() });
  assert.equal(mark(item(build, 'b'), 'cost-buy')!.title, 'Best price: buy at Jita sell. You chose Build: it costs 150 ISK more');
  build.close();
});

test('a bought row: the Build cost is judged by the prices below it, which the decided plan no longer has', async () => {
  const cases: Array<[string, number, PriceCell | null, string]> = [
    ['deep ladders', TRIT, null, 'best - -'],
    ['a direct material past its ladder', PYER, thin(PYER, 800, 720, 1n), '- - -'],
    ['a material two levels down past its ladder', TRIT, thin(TRIT, 500, 450, 1n), '- - -'],
    ['a material priced from the estimate', TRIT, failed(TRIT, 500n), '- - -'],
    ['a material still being read', TRIT, { ...estimate(TRIT, 500n), pending: true } as PriceCell, '- - -'],
    ['a material with its order book in and another read still out', TRIT, reading(TRIT, 500, 450), 'best - -'],
    ['a part the plan builds: its own buy price does not matter', CARBIDE, thin(CARBIDE, 1300, 1200, 1n), 'best - -'],
  ];
  for (const [name, type, cell, want] of cases) {
    const w = world();
    const r = await open({ world: w, dec: ['b'], gate: keepBuild, ...(cell === null ? {} : { cells: cellsWith(w, type, cell) }) });
    assert.equal(marks(item(r, 'b')), want, name);
    await press(r, 'tree');
    const tree = treeRowOf(r, 'b');
    assert.equal(mark(tree, 'cost-build')?.kind ?? null, want === 'best - -' ? 'in-best' : null, `${name}, tree`);
    r.close();
  }
});

test('a bought row above another bought part: the part counts at its buy price, not at what is below it', async () => {
  for (const [type, cell, want] of [[TRIT, thin(TRIT, 500, 450, 1n), 'best - -'], [CARBIDE, thin(CARBIDE, 1300, 1200, 1n), '- - -']] as const) {
    const w = world();
    const r = await open({ world: w, dec: ['b', 'c'], gate: keepBuild, cells: cellsWith(w, type, cell) });
    assert.equal(marks(item(r, 'b')), want, String(type));
    r.close();
  }
});

test('a bought row whose inputs are not known has no mark: nothing says its Build cost is complete', async () => {
  const r = await open({ edges: false, dec: ['b'], gate: keepBuild });
  assert.equal(marks(item(r, 'b')), '- - -');
  r.close();
});

/** Starts from `dec`, presses Build or Buy of item `key` and reads the marks of Engine (b), in the table and the Tree, while the new plan is held and after it. */
const switched = async (o: { dec: string[]; key: string; to: 'build' | 'buy'; cell: PriceCell | null; fails?: boolean; shared?: boolean }): Promise<string[]> => {
  // The new plan is held from the start: the page also asks for it ahead, for the dates of the row, and would have it cached.
  const next = new Set(o.dec);
  if (o.to === 'buy') next.add(o.key); else next.delete(o.key);
  let holding = true;
  const held: Array<() => void> = [];
  const gate = async (p: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> => {
    const buys = Object.entries((p.decisions ?? {}) as Record<string, { choice?: string }>).filter(([, d]) => d.choice === 'buy').map(([k]) => k);
    if (buys.length === next.size && buys.every((k) => next.has(k))) {
      if (holding) await new Promise<void>((go) => { held.push(go); });
      if (o.fails === true) throw new Error('boom');
    }
    return keepBuild(p, run);
  };
  const w = world();
  const r = await open({ world: w, dec: o.dec, many: 1, gate, ...(o.shared === true ? { shared: true } : {}), ...(o.cell === null ? {} : { cells: cellsWith(w, o.cell.typeId, o.cell) }) });
  const both = async (): Promise<string> => {
    // Changing the view draws the rows again, whatever plan is on screen.
    await press(r, 'tree');
    const tree = mark(treeRowOf(r, 'b'), 'cost-build')?.kind.slice(3) ?? '-';
    await press(r, 'stage');
    await openAll(r);
    return `${marks(item(r, 'b'))} / ${tree}`;
  };
  const out = [await both()];
  one(item(r, o.key), 'decision-toggle').kids[o.to === 'build' ? 0 : 1]!.fire('click');
  await flush();
  assert.equal(r.s.dec.has(o.key), o.to === 'buy', 'the choice is taken at once');
  out.push(await both());
  assert.ok(held.length > 0, 'the new plan is held');
  holding = false;
  for (const go of held.splice(0)) go();
  for (let i = 0; i < 3; i++) await flush();
  assert.equal(/The plan could not be updated/.test(text(r.body)), o.fails === true);
  out.push(await both());
  r.close();
  return out;
};
const NONE = '- - - / -', BUILD = 'best - - / best';

// The hint, and so the mark, comes from the plans of both choices of the row; the held or failed plan is one of them.
test('a row just switched from Buy to Build has no mark until the plan of its other choice is there; then the drawn plan judges it', async () => {
  // x1 stays bought, so the new plan is not the cached all-build plan.
  const o = { dec: ['b', 'x1'], key: 'b', to: 'build' as const };
  assert.deepEqual(await switched({ ...o, cell: thin(PYER, 800, 720, 1n) }), [NONE, NONE, NONE]);
  assert.deepEqual(await switched({ ...o, cell: { ...estimate(PYER, 800n), pending: true } as PriceCell }), [NONE, NONE, NONE]);
  assert.deepEqual(await switched({ ...o, cell: null }), [NONE, NONE, BUILD]);
});

test('a row switched to Build whose plan fails has no mark: nothing says what the switch saves', async () => {
  const o = { dec: ['b', 'x1'], key: 'b', to: 'build' as const, fails: true };
  assert.deepEqual(await switched({ ...o, cell: thin(PYER, 800, 720, 1n) }), [NONE, NONE, NONE]);
  assert.deepEqual(await switched({ ...o, cell: null }), [NONE, NONE, NONE]);
});

test('a part switched below a bought row counts as the new plan has it, once that plan is there', async () => {
  // Carbide is live under Avatar too, so it can be switched while Engine is bought.
  const toBuild = { dec: ['b', 'c'], key: 'c', to: 'build' as const, shared: true };
  assert.deepEqual(await switched({ ...toBuild, cell: thin(CARBIDE, 1300, 1250, 1n) }), [NONE, NONE, BUILD]);
  assert.deepEqual(await switched({ ...toBuild, cell: thin(TRIT, 500, 450, 1n) }), [NONE, NONE, NONE]);
  const toBuy = { dec: ['b'], key: 'c', to: 'buy' as const, shared: true };
  assert.deepEqual(await switched({ ...toBuy, cell: thin(TRIT, 500, 450, 1n) }), [NONE, NONE, BUILD]);
  assert.deepEqual(await switched({ ...toBuy, cell: thin(TRIT, 500, 450, 1n), fails: true }), [NONE, NONE, NONE]);
});

const estimate = (type: number, unit: bigint): PriceCell => ({ ...failed(type, unit), state: 'estimate' }) as PriceCell;
/** The marks of Engine (b) in the table and the Tree. Changing the view draws the rows again, whatever plan is on screen. */
const redrawn = async (r: Rig): Promise<string> => {
  await press(r, 'tree');
  const tree = mark(treeRowOf(r, 'b'), 'cost-build')?.kind.slice(3) ?? '-';
  await press(r, 'stage');
  await openAll(r);
  return `${marks(item(r, 'b'))} / ${tree}`;
};
const pickSide = (side: 'sell' | 'buy') => (r: Rig): void => { byT(r.body, 'basis-pick').find((x) => x.getAttribute('data-id') === side || text(x) === `Jita ${side}`)!.fire('click'); };
/** The marks of Engine (b) with the first plan, while the plan `change` asks for is held, and after it landed or failed. */
const replannedBy = async (change: (r: Rig) => void, o: RigOpts & { fails?: boolean } = {}): Promise<string[]> => {
  let hold = false;
  const held: Array<() => void> = [];
  const gate = async (p: unknown, run: () => Promise<unknown>): Promise<unknown> => {
    if (hold) { await new Promise<void>((go) => { held.push(go); }); if (o.fails === true) throw new Error('boom'); }
    return keepBuild(p, run);
  };
  const r = await open({ deps: { repriceMs: 0 }, ...o, gate });
  const out = [await redrawn(r)];
  hold = true;
  change(r);
  for (let i = 0; i < 20 && held.length === 0; i++) await new Promise((go) => { setTimeout(go, 5); });
  assert.ok(held.length > 0, 'the new plan is held');
  out.push(await redrawn(r));
  // Every request is let go until none is left: a plan takes more than one.
  for (let i = 0; i < 8; i++) { for (const go of held.splice(0)) go(); await flush(); }
  hold = false;
  for (const go of held.splice(0)) go();
  await flush();
  out.push(await redrawn(r));
  r.close();
  return out;
};
const lands = (cell: PriceCell) => (r: Rig): void => { r.cells.set(cell.typeId, cell); r.pricesChanged(); };

test('a price that lands after the plan does not clear the doubt of the figures on screen: only the plan made from it does', async () => {
  for (const dec of [[], ['b']]) {
    for (const was of [estimate(PYER, 800n), { ...estimate(PYER, 800n), pending: true } as PriceCell]) {
      const start = (): RigOpts => ({ dec, cells: cellsWith(world(), PYER, was) });
      const change = lands(depthCell(PYER, 800, 720));
      assert.deepEqual(await replannedBy(change, start()), [NONE, NONE, BUILD], `lands, ${dec.join()}`);
      assert.deepEqual(await replannedBy(change, { ...start(), fails: true }), [NONE, NONE, NONE], `fails, ${dec.join()}`);
    }
  }
});

test('a switch of the price side: the figures on screen are judged at the side their plan was priced at', async () => {
  for (const dec of [[], ['b']]) {
    // Past its sell ladder, with a bid: a floor at Jita sell, sure at Jita buy.
    const cells = (): RigOpts => ({ dec, cells: cellsWith(world(), PYER, thin(PYER, 800, 720, 1n)) });
    assert.deepEqual(await replannedBy(pickSide('buy'), cells()), [NONE, NONE, BUILD]);
    assert.deepEqual(await replannedBy(pickSide('buy'), { ...cells(), fails: true }), [NONE, NONE, NONE]);
    assert.deepEqual(await replannedBy(pickSide('sell'), { ...cells(), basis: BUY_SIDE }), [BUILD, BUILD, NONE]);
    assert.deepEqual(await replannedBy(pickSide('sell'), { ...cells(), basis: BUY_SIDE, fails: true }), [BUILD, BUILD, BUILD]);
  }
});

test('a switch of the price side: a Buy mark stays in the column of the plan on screen until the new plan is there', async () => {
  const S = '- best - / -', B = '- - best / -';
  assert.deepEqual(await replannedBy(pickSide('buy'), { world: cheapBuy() }), [S, S, B]);
  assert.deepEqual(await replannedBy(pickSide('buy'), { world: cheapBuy(), fails: true }), [S, S, S]);
  assert.deepEqual(await replannedBy(pickSide('sell'), { world: cheapBuy(), basis: BUY_SIDE }), [B, B, S]);
});

test('an order book read again without a new plan changes no mark: the figures are still those of the first book', async () => {
  const shallow = thin(PYER, 800, 720, 1n), deep = depthCell(PYER, 800, 720);
  for (const dec of [[], ['b']]) {
    for (const [was, now, want] of [[shallow, deep, NONE], [deep, shallow, BUILD]] as const) {
      const r = await open({ dec, gate: keepBuild, cells: cellsWith(world(), PYER, was), deps: { repriceMs: 0 } });
      await wait();
      const plans = r.plans();
      assert.ok(plans > 0);
      assert.equal(await redrawn(r), want);
      lands(now)(r);
      await wait();
      assert.equal(await redrawn(r), want);
      assert.equal(r.plans(), plans, 'no plan was made');
      r.close();
    }
  }
});

test('an order book that runs out after the plan changes no mark: it is judged at the clock of the plan', async () => {
  let at = NOW;
  const w = world();
  const cells = cellsOf(w);
  const r = await open({ world: w, gate: keepBuild, cells, deps: { clock: { now: () => at } } as never });
  assert.equal(await redrawn(r), BUILD);
  const plans = r.plans();
  at = Math.max(...[...cells.values()].map((c) => freshUntil(c.depth!))) + 60_000;
  assert.equal(await redrawn(r), BUILD);
  assert.equal(r.plans(), plans, 'the same plan is drawn');
  r.close();
});

test('an order book that was in when the plan was made marks the row, also when another read of the type was still out', async () => {
  const w = world();
  const r = await open({ world: w, gate: keepBuild, cells: cellsWith(w, TRIT, reading(TRIT, 500, 450)), deps: { repriceMs: 0 } });
  await wait();
  assert.equal(await redrawn(r), BUILD);
  const plans = r.plans();
  lands(depthCell(TRIT, 500, 450))(r);
  await wait();
  assert.equal(await redrawn(r), BUILD, 'the other read lands');
  assert.equal(r.plans(), plans, 'no new plan');
  r.close();
});

test('units all from the home market: a hub price with no book yet that is still being read gives no mark, one that is not read does not matter', async () => {
  for (const [pending, want] of [[true, '- - -'], [false, '- best -']] as const) {
    const w = cheapBuy();
    const r = await open({ world: w, home: { market: HOME, read: true, ladder: { [ENGINE]: { price: 4000, qty: 50 } } }, cells: cellsWith(w, ENGINE, { ...estimate(ENGINE, 5000n), pending } as PriceCell) });
    assert.equal(marks(item(r, 'b')), want, `pending: ${pending}`);
    r.close();
  }
});

// --- One rule: a mark compares two figures of the drawn plan, both on its price basis. ---
type HubPlan = { nodes: Array<{ key: string; stage?: string }>; jobs: Array<{ id: string; inputs?: Array<{ typeId: number; quantity: number }> }> };
/** Engine takes 30 of the 80 Carbide in one group, so the group's 50 left to buy are priced at the present hub walk, which is not the plan's price. */
const hubGate = async (_p: unknown, run: () => Promise<unknown>): Promise<unknown> => {
  const out = await run() as { result?: HubPlan } & HubPlan;
  const plan = out.result ?? out;
  plan.nodes.find((n) => n.key === 'c')!.stage = 'capital-components';
  for (const i of plan.jobs.find((j) => j.id === 'b')!.inputs!) if (i.typeId === CARBIDE) i.quantity = 30;
  return out;
};
const hubWorld = (): World => cheapBuy({ c: { demand: 80, stock: 0 } });
const wait = async (): Promise<void> => { await new Promise((go) => { setTimeout(go, 60); }); await flush(); };
/** The marks of each row type that shows node `key`: the item row, its group and the Tree row. */
const everyRow = async (r: Rig, key: string, label: RegExp): Promise<Record<string, string>> => {
  const kind = (row: El, t: string): string => mark(row, t)?.kind.slice(3) ?? '-';
  await press(r, 'tree');
  const tree = treeRowOf(r, key);
  const out: Record<string, string> = { tree: `${kind(tree, 'cost-build')} ${kind(tree, 'cost-buy')}` };
  await press(r, 'stage');
  await openAll(r);
  return { ...out, item: marks(item(r, key)), group: marks(group(r, label)) };
};
const NEUTRAL = { tree: '- -', item: '- - -', group: '- - -' };
const CAPITAL = /Capital components/;

test('the one rule: no row type is marked when a side is off the basis of the drawn plan, whichever side is cheaper', async () => {
  const stale = (type: number, sell: number, bid: number): PriceCell => {
    const c = depthCell(type, sell, bid);
    return { ...c, depth: { ...c.depth!, fetchedAt: '2026-12-04T08:00:00Z', expiresAt: '2026-12-04T09:00:00Z' } } as PriceCell;
  };
  const noBid = (type: number, sell: number, bid: number): PriceCell => {
    const c = depthCell(type, sell, bid);
    return { ...c, depth: { ...c.depth!, buyLadder: [] } } as unknown as PriceCell;
  };
  const worlds: Array<[string, () => World]> = [['Build cheaper', () => world()], ['Buy cheaper', () => cheapBuy()], ['a tie', () => world({ b: { demand: 8, stock: 0 } })]];
  const of: Array<[string, number, number, number]> = [['the row', ENGINE, 5000, 4800], ['a material', PYER, 800, 720], ['a material two levels down', TRIT, 500, 450]];
  const off: Array<[string, (type: number, sell: number, bid: number) => PriceCell | null, boolean]> = [
    ['an estimate', (t, p) => failed(t, BigInt(p)), false],
    ['an estimate still being read', (t, p) => ({ ...failed(t, BigInt(p)), state: 'estimate', pending: true }) as PriceCell, false],
    ['thin input', (t, p, b) => thin(t, p, b, 1n), false],
    ['a book too old at the plan clock', stale, false],
    ['no price record', () => null, false],
    ['no bid under side buy', noBid, true],
    ['an estimate under side buy', (t, p) => failed(t, BigInt(p)), true],
  ];
  for (const [w0, make] of worlds) {
    for (const dec of [[], ['b']]) {
      const o = (): RigOpts => ({ world: make(), dec, ...(dec.length > 0 ? { gate: keepBuild } : {}) });
      const sane = await open(o());
      const seen = await everyRow(sane, 'b', CAPITAL);
      if (w0 !== 'a tie' || dec.length === 0) for (const [t, m] of Object.entries(seen)) if (dec.length === 0 || t === 'item') assert.match(m, /best|tie/, `${w0}, ${dec.join()}: ${t} is marked on one basis`);
      sane.close();
      for (const [name, cellOf, buySide] of off) {
        for (const [who, type, sell, bid] of of) {
          const w = make(), cells = cellsOf(w), cell = cellOf(type, sell, bid);
          if (cell === null) cells.delete(type); else cells.set(type, cell);
          const r = await open({ ...o(), world: w, cells, ...(buySide ? { basis: BUY_SIDE } : {}) });
          assert.deepEqual(await everyRow(r, 'b', CAPITAL), NEUTRAL, `${w0}, bought: ${dec.join()}, ${name} of ${who}`);
          r.close();
        }
      }
    }
  }
});

test('the one rule: a group line priced at the present hub walk marks no group; its item is marked on the figures of the plan alone, also after the prices moved', async () => {
  const fell = (r: Rig): void => { for (const [t, p] of [[CARBIDE, 100], [TRIT, 50], [PYER, 80], [ENGINE, 500]] as const) r.cells.set(t, depthCell(t, p, p - 5)); r.pricesChanged(); };
  const home = { market: HOME, ladder: { [CARBIDE]: { price: 100, qty: 500 } } };
  // The item has one price, the plan's own: 80 units, also the 30 that Engine takes.
  const ITEM = { ...NEUTRAL, tree: 'best -', item: 'best - -' };
  const cases: Array<[string, RigOpts, boolean, Record<string, string>]> = [
    ['Buy cheaper', { cells: cellsWith(hubWorld(), CARBIDE, depthCell(CARBIDE, 10, 9)) }, false, ITEM],
    ['Home cheaper than the hub walk', { cells: cellsWith(hubWorld(), CARBIDE, depthCell(CARBIDE, 1000, 900)), home }, false, NEUTRAL],
    ['hauling', { cells: cellsWith(hubWorld(), CARBIDE, depthCell(CARBIDE, 10, 9)), basis: HAUL }, false, NEUTRAL],
    ['the market fell and no plan came', { cells: cellsWith(hubWorld(), CARBIDE, depthCell(CARBIDE, 1000, 900)) }, true, ITEM],
    ['an estimate landed and no plan came', { cells: cellsWith(hubWorld(), CARBIDE, ({ ...failed(CARBIDE, 1000n), state: 'estimate' }) as PriceCell) }, true, NEUTRAL],
  ];
  for (const [name, o, falls, want] of cases) {
    let fail = false;
    const gate = async (p: unknown, run: () => Promise<unknown>): Promise<unknown> => { if (fail) throw new Error('boom'); return hubGate(p, run); };
    const r = await open({ world: hubWorld(), gate, deps: { repriceMs: 0 }, ...o });
    assert.deepEqual(await everyRow(r, 'c', CAPITAL), want, name);
    if (falls) {
      fail = true;
      fell(r);
      await wait();
      assert.deepEqual(await everyRow(r, 'c', CAPITAL), want, `${name}, after`);
    }
    r.close();
  }
});

// --- Every input of the comparison was read, or there is no mark. ---
const STRUCTURE = { v: 1, kind: 'structure', structureId: 1_035_000_007_946, name: 'Home', characterId: 90000001 } as never;
const FEES_DOWN = { ok: false, error: { code: 'http_503', message: 'down' } };
const allFees = { ok: true, data: new Map([ENGINE, CARBIDE, TRIT, PYER].map((t) => [t, 100n])) };
const feesOf = (adjusted: unknown, indices: unknown): RigOpts['deps'] => ({ fees: { adjustedPrices: async () => adjusted, costIndices: async () => indices } as never });
const never = (): Promise<never> => new Promise(() => undefined);
const unreadHome = (requestMarket: () => Promise<void>): RigOpts => ({ home: { market: HOME, read: true, ladder: {} }, market: { requestMarket, marketCell: () => undefined } as never, deps: { marketTimeoutMs: 5 } });
const refused = { on: () => () => undefined, request: async () => undefined, cell: (_s: number, t: number) => ({ typeId: t, pending: false, state: 'forbidden' }) } as never;
const volumesOf = (skip: number | null) => async (ids: readonly number[]): Promise<ReadonlyMap<number, number | null>> => new Map(ids.map((t) => [t, t === skip ? null : 0.01] as const));
const WORLDS: Array<[string, () => World]> = [['Build cheaper', () => world()], ['Buy cheaper', () => cheapBuy()], ['a tie', () => world({ b: { demand: 8, stock: 0 } })]];

test('an input of the comparison that was not read marks no row type, whichever side is cheaper', async () => {
  const cases: Array<[string, RigOpts]> = [
    ['the Home read is still out at its limit', unreadHome(never)],
    ['the Home read failed', unreadHome(async () => { throw new Error('down'); })],
    ['the Home structure refuses the read', { home: { market: STRUCTURE, read: true, ladder: {} }, deps: { structures: refused } }],
    ['no reader for the Home structure', { home: { market: STRUCTURE, read: true, ladder: {} } }],
    ['the adjusted prices failed', { deps: feesOf(FEES_DOWN, { ok: true, data: new Map() }) }],
    ['the cost indices failed', { deps: feesOf(allFees, FEES_DOWN) }],
    ['hauling without a reader of the volumes', { basis: HAUL }],
    ['hauling, the volumes still out at their limit', { basis: HAUL, deps: { volumes: never, volumeTimeoutMs: 5 } }],
    ['hauling, the volumes failed', { basis: HAUL, deps: { volumes: async () => { throw new Error('down'); } } }],
    ['hauling, no volume of the row', { basis: HAUL, deps: { volumes: volumesOf(ENGINE) } }],
    ['hauling, no volume of a material', { basis: HAUL, deps: { volumes: volumesOf(PYER) } }],
    ['hauling, no volume of a material two levels down', { basis: HAUL, deps: { volumes: volumesOf(TRIT) } }],
  ];
  for (const [w0, make] of WORLDS) for (const [name, o] of cases) {
    const r = await open({ world: make(), ...o });
    await wait();
    await openAll(r);
    assert.deepEqual(await everyRow(r, 'b', CAPITAL), NEUTRAL, `${w0}: ${name}`);
    r.close();
  }
});

test('the control: with every input read the rows are marked, also with a Home market with nothing on sale and with hauling', async () => {
  const cases: Array<[string, RigOpts]> = [
    ['no Home, no hauling', {}],
    ['an empty Home market', { home: { market: HOME, read: true, ladder: {} } }],
    ['hauling with every volume', { basis: HAUL, deps: { volumes: volumesOf(null) } }],
    ['the Home market is the hub itself, which has no second book and no hauling', { basis: HAUL, home: { market: { ...(HOME as object), stationId: 60003760 } as never, ladder: {} }, market: { requestMarket: never }, deps: { marketTimeoutMs: 5 } }],
  ];
  for (const [w0, make] of WORLDS) for (const [name, o] of cases) {
    const r = await open({ world: make(), ...o });
    await wait();
    await openAll(r);
    for (const [t, m] of Object.entries(await everyRow(r, 'b', CAPITAL))) assert.match(m, /best|tie/, `${w0}: ${name}: ${t}`);
    r.close();
  }
});

test('hauling with the volume of one side unread: that side has no hauling cost in the plan, the other has', async () => {
  const buys: Array<Map<number, bigint>> = [];
  const seen = async (p: unknown, run: () => Promise<unknown>): Promise<unknown> => {
    const prices = (p as { snapshots?: { prices?: Record<string, { unit: bigint }> } }).snapshots?.prices ?? {};
    buys.push(new Map(Object.entries(prices).map(([t, e]) => [Number(t), BigInt(e.unit)])));
    return run();
  };
  const r = await open({ basis: HAUL, deps: { volumes: volumesOf(PYER) }, gate: seen });
  const got = buys.at(-1)!;
  assert.equal(got.get(PYER), 800n, 'the unread one is at the bare hub price');
  assert.ok(got.get(ENGINE)! > 5000n, 'the read one carries its hauling');
  r.close();
});

test('a material wholly in stock whose volume was not read marks nothing above it either', async () => {
  const w = world({ e: { typeId: PYER, demand: 200, stock: 200, sell: 800, bid: 720 } });
  for (const [skip, want] of [[null, 'best - -'], [PYER, '- - -']] as const) {
    const r = await open({ world: w, basis: HAUL, deps: { volumes: volumesOf(skip) } });
    assert.equal((await everyRow(r, 'b', CAPITAL)).item, want);
    r.close();
  }
});

test('volumes that land while the first plan is being made, after their limit, start one more plan once it is drawn', async () => {
  let land: () => void = () => undefined, go: () => void = () => undefined, n = 0;
  const held = new Promise<void>((x) => { go = x; });
  const opened = open({
    basis: HAUL, gate: async (p, run) => { if (Object.keys((p as { snapshots?: { prices?: object } }).snapshots?.prices ?? {}).length > 0 && ++n === 1) await held; return run(); },
    deps: { volumeTimeoutMs: 5, volumes: (ids) => new Promise((x) => { land = () => x(new Map(ids.map((t) => [t, 0.01] as const))); }) },
  });
  await wait();
  assert.equal(n, 1, 'the first plan is being made');
  land();
  await flush();
  go();
  const r = await opened;
  await wait();
  assert.ok(n > 1, 'made again with the volumes');
  await openAll(r);
  assert.equal((await everyRow(r, 'b', CAPITAL)).item, 'best - -');
  r.close();
});

test('a plan for a landed read that fails is not made again by every redraw', async () => {
  let land: () => void = () => undefined, down = false, tries = 0;
  const r = await open({
    basis: HAUL, gate: async (_p, run) => { if (down) { tries++; throw new Error('engine down'); } return run(); },
    deps: { volumeTimeoutMs: 5, volumes: (ids) => new Promise((x) => { land = () => x(new Map(ids.map((t) => [t, 0.01] as const))); }) },
  });
  await wait();
  down = true;
  land();
  await wait();
  assert.ok(tries > 0, 'it was asked for');
  const was = tries;
  for (const id of ['tree', 'stage', 'tree', 'stage']) { await press(r, id); await wait(); }
  assert.equal(tries, was);
  r.close();
});

test('a Home read that lands after its limit is judged on the next plan, which it starts itself, once', async () => {
  const out: Array<() => void> = [];
  const land = (): void => { landed = true; for (const go of out.splice(0)) go(); };
  let landed = false;
  const depth = { ladder: [], fetchedAt: '2026-12-04T11:59:00Z', expiresAt: '2026-12-04T13:00:00Z', pages: 1 };
  const r = await open({
    home: { market: HOME, read: true, ladder: {} }, deps: { marketTimeoutMs: 5 },
    market: { requestMarket: () => new Promise<void>((go) => { out.push(go); }), marketCell: (_m: unknown, t: number) => (landed ? { typeId: t, pending: false, depth } : undefined) } as never,
  });
  await wait();
  await openAll(r);
  assert.deepEqual(await everyRow(r, 'b', CAPITAL), NEUTRAL, 'before');
  const before = r.plans();
  land();
  await wait();
  assert.ok(r.plans() > before, 'the landed read asks for the plan itself, with no redraw');
  await openAll(r);
  assert.equal((await everyRow(r, 'b', CAPITAL)).item, 'best - -', 'after');
  const plans = r.plans();
  await wait();
  assert.equal(r.plans(), plans, 'the plan is not made again and again');
  r.close();
});

test('volumes that land after their limit are judged on the next plan, which they start themselves', async () => {
  let land: () => void = () => undefined;
  const r = await open({ basis: HAUL, deps: { volumeTimeoutMs: 5, volumes: (ids) => new Promise((go) => { land = () => go(new Map(ids.map((t) => [t, 0.01] as const))); }) } });
  await wait();
  await openAll(r);
  assert.deepEqual(await everyRow(r, 'b', CAPITAL), NEUTRAL, 'before');
  const before = r.plans();
  land();
  await wait();
  assert.ok(r.plans() > before, 'the landed read asks for the plan itself, with no redraw');
  await openAll(r);
  assert.equal((await everyRow(r, 'b', CAPITAL)).item, 'best - -', 'after');
  r.close();
});

/** The plan as the engine answers it when these types have no price: its total is the sum of the rest, marked incomplete, with a warning per type it buys. */
const lacking = (types: (buys: ReadonlySet<string>) => number[], extra: Record<string, unknown>[] = []) => async (p: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> => {
  const out = await run() as { totals: Record<string, unknown>; warnings: unknown[]; buyList: Array<{ typeId: number }> };
  const buys = new Set(Object.entries((p.decisions ?? {}) as Record<string, { choice?: string }>).filter(([, d]) => d.choice === 'buy').map(([k]) => k));
  const none = types(buys).filter((t) => out.buyList.some((b) => b.typeId === t));
  return none.length === 0 && extra.length === 0 ? out
    : { ...out, totals: { ...out.totals, incomplete: true }, warnings: [...out.warnings, ...none.map((typeId) => ({ code: 'price_missing', typeId, severity: 'blocking' })), ...extra] };
};
/** The plan buys Mexallon too, for the hull alone. */
const bare = (): World => world({ f: { typeId: MEXA, demand: 50, stock: 0, sell: 1200, bid: 1100 } });
const hintOf = (r: { body: El }, key: string): string => text(one(item(r, key), 'build-hint')).replace(/Finish.*$/, '');

test('one raw material without a price: a row that does not touch it keeps its saving, a row whose switch changes its units claims none', async () => {
  // Mexallon goes into the hull alone; Tritanium goes into Carbide, so a bought Carbide (or the Engine above it) buys none.
  const mexa = await open({ world: bare(), gate: lacking(() => [MEXA]) });
  assert.deepEqual([hintOf(mexa, 'b'), hintOf(mexa, 'c')], ['Build saves 4,600 ISK', 'Build saves 940 ISK']);
  mexa.close();
  const trit = await open({ world: bare(), gate: lacking(() => [TRIT]) });
  assert.deepEqual([hintOf(trit, 'b'), hintOf(trit, 'c')], ['No total to compare', 'No total to compare']);
  assert.deepEqual([marks(item(trit, 'b')), marks(item(trit, 'c'))], ['- - -', '- - -']);
  trit.close();
  // The same type stays without a price on both sides, but the Buy needs fewer units of it.
  const fewer = await open({ world: bare(), gate: async (p, run) => {
    const out = await lacking(() => [MEXA])(p, run) as { buyList: Array<{ typeId: number; quantity: number }> };
    const buys = (p.decisions as Record<string, unknown> | undefined)?.c !== undefined;
    return { ...out, buyList: out.buyList.map((b) => (buys && b.typeId === MEXA ? { ...b, quantity: b.quantity - 1 } : b)) };
  } });
  assert.deepEqual([hintOf(fewer, 'b'), hintOf(fewer, 'c')], ['Build saves 4,600 ISK', 'No total to compare']);
  fewer.close();
});

test('a plan that lacks more than prices, or another price on each side, has no total to compare', async () => {
  const swap = await open({ world: bare(), gate: lacking((buys) => (buys.has('c') ? [PYER] : [MEXA])) });
  assert.equal(hintOf(swap, 'c'), 'No total to compare');
  swap.close();
  const fee = await open({ world: bare(), gate: lacking(() => [MEXA], [{ code: 'adjusted_price_missing', typeId: TRIT, severity: 'blocking' }]) });
  assert.deepEqual([hintOf(fee, 'b'), hintOf(fee, 'c')], ['No total to compare', 'No total to compare']);
  fee.close();
});

test('a formula without a price on the Build side alone: no saving is claimed', async () => {
  const r = await open({ formula: 46166 });
  assert.deepEqual([hintOf(r, 'b'), hintOf(r, 'c')], ['No total to compare', 'No total to compare']);
  r.close();
});
