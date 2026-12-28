// The special rows of the Tree view (board frames 64 to 69): ghost, stock-covered, no-price and split rows. Every test starts from an
// off-default plan (custom slots, a Buy set, stock, a row with no price), and the figures are compared with the table's own for the same key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { El } from './fakedom.js';
import { buildRig, flush, byT, one, text, world, PYER, TRIT, MEXA, type RigOpts, type Rig } from './fakes/views-rig.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const COVERED_TIME = 'Covered by stock: nothing to build';
const OFF: RigOpts = {
  edges: true, dec: ['c'], slots: { 'group:30': { manufacturing: 2 } }, extra: { [PYER]: null },
  world: world({ d: { typeId: TRIT, demand: 100, stock: 70, sell: 500, bid: 450 }, f: { typeId: MEXA, demand: 50, stock: 10, sell: 1200, bid: 1100 } }),
};
const press = async (r: { body: El }, id: string): Promise<void> => { byT(r.body, 'view-chip').find((x) => x.getAttribute('data-id') === id)!.fire('click'); await flush(); };
const rows = (r: { body: El }): El[] => byT(r.body, 'tree-row');
const names = (r: { body: El }): Array<string | null> => rows(r).map((x) => x.getAttribute('data-id'));
const rowsNamed = (r: { body: El }, name: string): El[] => rows(r).filter((e) => e.getAttribute('data-id') === name);
const rowNamed = (r: { body: El }, name: string): El => { const x = rowsNamed(r, name); assert.equal(x.length, 1, name); return x[0]!; };
const inRow = (row: El, t: string): El => { const x = byT(row, t); assert.equal(x.length, 1, t); return x[0]!; };
const tree = async (o: RigOpts = OFF): Promise<Rig> => { const r = await buildRig(o); await press(r, 'tree'); return r; };
const openAll = async (r: { body: El }): Promise<void> => { for (let pass = 0; pass < 3; pass++) { for (const x of byT(r.body, 'group-expand')) if (x.text === '▸') x.fire('click'); await flush(); } };
const tableItem = (r: { body: El }, key: string): El => byT(r.body, 'decision-item').find((x) => x.getAttribute('data-key') === key)!;
const btns = (host: El): El[] => host.kids.filter((k) => k.tag === 'button');
const pressed = (host: El): string => btns(host).map((b) => b.getAttribute('aria-pressed')).join();
const ghosts = (r: { body: El }): Array<string | null> => rows(r).filter((x) => x.getAttribute('data-s') === 'ghost').map((x) => x.getAttribute('data-id'));

test('a ghost row (frame 64): dimmed, no chevron, no decision, the hint names the bought parent; the parent keeps its chevron and a count', async () => {
  const r = await tree();
  const g = rowNamed(r, 'Tritanium');
  assert.equal(g.getAttribute('data-s'), 'ghost');
  assert.equal(g.getAttribute('data-depth'), '3');
  assert.equal(g.getAttribute('data-key'), null, 'a ghost is not selectable');
  assert.equal(byT(g, 'row-toggle').length, 0);
  assert.equal(byT(g, 'decision').length, 0);
  assert.equal(one(g, 'item').kids.find((k) => k.getAttribute('data-t') === null && k.className.includes('in-name'))?.className, 'in-name in-dim');
  const why = 'Not built: Carbide is bought';
  assert.equal(inRow(g, 'row-need').getAttribute('data-dim'), '1');
  const cb = inRow(g, 'cost-build');
  assert.deepEqual([text(cb), cb.getAttribute('title'), cb.getAttribute('data-dim')], ['—', why, '1']);
  assert.deepEqual([text(inRow(g, 'days-added')), inRow(g, 'days-added').getAttribute('data-dim')], ['—', '1']);
  assert.deepEqual([text(inRow(g, 'cost-buy')), inRow(g, 'cost-buy').getAttribute('data-dim')], ['—', '1']);
  assert.equal(inRow(g, 'decision-off').className, 'in-dim');
  const h = inRow(g, 'build-hint');
  assert.deepEqual([text(h), h.getAttribute('data-k'), h.className], [why, 'none', 'in-bbhint']);
  assert.equal(byT(g, 'finish-effect').length, 0);
  const cols = [...inRow(g, 'row-need').parent!.kids].filter((k) => k.getAttribute('data-l') !== null).map((k) => k.getAttribute('data-l'));
  assert.deepEqual(cols, ['Need', 'Build cost', 'Buy S', 'Build time', 'Decision', 'Hint']);
  const p = rowNamed(r, 'Carbide');
  assert.equal(inRow(p, 'row-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(text(inRow(p, 'row-below')), '+1');
  assert.equal(pressed(inRow(p, 'decision')), 'false,true');
  r.close();
});

test('ghost rows are in no total, no registry and no price request: Raw and the plan buy list leave them out, and Buy S of every live node equals the table\'s', async () => {
  const t = await tree(), g = await buildRig(OFF);
  await openAll(g);
  assert.deepEqual(ghosts(t), ['Tritanium']);
  // Only the live rows with a table row carry a finish-effect span (the registry the pump paints).
  assert.equal(byT(t.body, 'finish-effect').length, rows(t).filter((x) => x.getAttribute('data-s') !== 'ghost' && byT(x, 'build-hint').length > 0 && byT(x, 'finish-effect').length > 0).length);
  assert.equal(byT(rowNamed(t, 'Tritanium'), 'finish-effect').length, 0);
  for (const [key, name] of [['a', 'Avatar'], ['b', 'Engine'], ['c', 'Carbide']] as const) {
    assert.equal(text(inRow(rowNamed(t, name), 'cost-buy')), text(inRow(tableItem(g, key), 'cost-buy')), `${name} S`);
  }
  await press(t, 'raw');
  assert.equal(byT(t.body, 'mat-row').filter((x) => x.getAttribute('data-id') === 'Tritanium').length, 0, 'the ghost is not a raw material to buy');
  t.close(); g.close();
});

test('clicking Buy on a node turns its subtree to ghosts and Build brings it back, with the table\'s change line and Undo', async () => {
  const t = await tree({ ...OFF, dec: [] }), g = await buildRig({ ...OFF, dec: [] });
  await openAll(g);
  assert.deepEqual(ghosts(t), []);
  btns(inRow(rowNamed(t, 'Engine'), 'decision'))[1]!.fire('click');
  btns(inRow(tableItem(g, 'b'), 'decision-toggle'))[1]!.fire('click');
  await flush();
  assert.deepEqual(ghosts(t), ['Carbide', 'Tritanium', 'Pyerite']);
  assert.equal(text(inRow(rowNamed(t, 'Carbide'), 'build-hint')), 'Not built: Engine is bought');
  assert.equal(text(inRow(rowNamed(t, 'Engine'), 'row-below')), '+3');
  assert.equal(text(one(t.body, 'change-line')), text(one(g.body, 'change-line')));
  btns(inRow(rowNamed(t, 'Engine'), 'decision'))[0]!.fire('click');
  await flush();
  assert.deepEqual(ghosts(t), []);
  assert.equal(byT(rowNamed(t, 'Carbide'), 'decision').length, 1);
  btns(inRow(tableItem(g, 'b'), 'decision-toggle'))[0]!.fire('click'); await flush();
  btns(inRow(rowNamed(t, 'Engine'), 'decision'))[1]!.fire('click');
  btns(inRow(tableItem(g, 'b'), 'decision-toggle'))[1]!.fire('click'); await flush();
  assert.equal(text(one(t.body, 'change-line')), text(one(g.body, 'change-line')));
  one(t.body, 'change-undo').fire('click'); one(g.body, 'change-undo').fire('click'); await flush();
  assert.deepEqual([...t.s.dec].sort(), []);
  assert.deepEqual(ghosts(t), []);
  assert.equal(text(one(t.body, 'change-line')), text(one(g.body, 'change-line')));
  t.close(); g.close();
});

test('switching views keeps the decisions and the ghost rows', async () => {
  const r = await tree();
  const shown = names(r), calls = r.cl.calls.length;
  await press(r, 'stage'); await press(r, 'raw'); await press(r, 'tree');
  assert.deepEqual(names(r), shown);
  assert.deepEqual(ghosts(r), ['Tritanium']);
  assert.deepEqual([...r.s.dec], ['c']);
  assert.equal(r.cl.calls.length, calls);
  r.close();
});

test('a shared type is a ghost under a bought parent and live under a built one', async () => {
  const r = await tree({ ...OFF, dec: ['b'], shared: true });
  const c = rowsNamed(r, 'Carbide');
  assert.equal(c.length, 2);
  const ghost = c.filter((x) => x.getAttribute('data-s') === 'ghost'), live = c.filter((x) => x.getAttribute('data-s') !== 'ghost');
  assert.deepEqual([ghost.length, live.length], [1, 1]);
  assert.equal(text(inRow(ghost[0]!, 'build-hint')), 'Not built: Engine is bought');
  assert.equal(byT(ghost[0]!, 'decision').length, 0);
  assert.equal(byT(live[0]!, 'decision').length, 1);
  assert.equal(text(inRow(ghost[0]!, 'row-need')), '100');
  assert.equal(text(inRow(live[0]!, 'row-need')), '30');
  // Tritanium too: a ghost below the ghost Carbide, live below the live one.
  assert.deepEqual(rowsNamed(r, 'Tritanium').map((x) => x.getAttribute('data-s')).sort(), ['ghost', null]);
  r.close();
});

test('a stock-covered row shows the From stock chip and the table\'s cost and hint (frame 65)', async () => {
  const o: RigOpts = { ...OFF, dec: [], world: world({ ...OFF.world, c: { demand: 100, stock: 100 } }) };
  const t = await tree(o), g = await buildRig(o);
  await openAll(g);
  const row = rowNamed(t, 'Carbide');
  const chip = inRow(row, 'from-stock-chip');
  assert.deepEqual([text(chip), chip.getAttribute('data-s'), chip.className, chip.getAttribute('data-l')], ['From stock', 'manual', 'in-chip', 'Decision']);
  assert.equal(byT(row, 'decision').length, 0);
  assert.equal(text(inRow(row, 'cost-build')), text(inRow(tableItem(g, 'c'), 'cost-build')));
  assert.equal(inRow(row, 'cost-build').getAttribute('title'), inRow(tableItem(g, 'c'), 'cost-build').getAttribute('title'));
  assert.ok(byT(row, 'stock-market').length > 0, 'the market price stays beside the stock cost');
  assert.equal(text(inRow(row, 'build-hint')), 'Covered by stock');
  assert.equal(inRow(row, 'build-hint').getAttribute('data-k'), 'none');
  assert.equal(text(inRow(row, 'days-added')), '—');
  t.close(); g.close();
});

test('a no-price row builds only: Buy is disabled with the table\'s reason, the line says why (frame 66)', async () => {
  const o: RigOpts = { ...OFF, dec: [], unpriced: ['c'] };
  const t = await tree(o), g = await buildRig(o);
  await openAll(g);
  const row = rowNamed(t, 'Carbide');
  const tg = inRow(row, 'decision'), tgT = inRow(tableItem(g, 'c'), 'decision-toggle');
  assert.equal(pressed(tg), 'true,false');
  assert.equal(btns(tg)[1]!.getAttribute('disabled'), '');
  assert.equal(btns(tg)[1]!.getAttribute('title'), btns(tgT)[1]!.getAttribute('title'));
  const line = inRow(row, 'noprice-line');
  assert.equal(line.className, 'in-note in-subline');
  assert.equal(line.parent, row, 'a child of the row, after the main line');
  assert.ok(row.kids.indexOf(line) > 0, 'after the main line');
  assert.ok(byT(g.body, 'noprice-line').some((x) => text(x) === text(line)), 'the table says the same');
  assert.equal(text(inRow(row, 'cost-buy')), text(inRow(tableItem(g, 'c'), 'cost-buy')));
  assert.equal(text(inRow(row, 'build-hint')), 'No price to compare');
  assert.equal(inRow(row, 'build-hint').getAttribute('data-k'), 'none');
  // A raw leaf without a price (Pyerite) has no toggle and no such line: it is only ever bought.
  assert.equal(byT(rowNamed(t, 'Pyerite'), 'noprice-line').length, 0);
  assert.equal(byT(rowNamed(t, 'Pyerite'), 'decision').length, 0);
  // Clicking the disabled Buy changes nothing.
  btns(tg)[1]!.fire('click'); await flush();
  assert.deepEqual([...t.s.dec], []);
  t.close(); g.close();
});

test('a split row shows the Bought chip, "Part bought, part built" and the partial line (frame 67)', async () => {
  const o: RigOpts = { ...OFF, dec: [], split: { c: 30 } };
  const t = await tree(o), g = await buildRig(o);
  await openAll(g);
  const row = rowNamed(t, 'Carbide');
  const chip = inRow(row, 'bought-chip');
  assert.deepEqual([text(chip), chip.getAttribute('data-s'), chip.getAttribute('data-l')], ['Bought 30 · built 50', 'manual', 'Decision']);
  assert.equal(byT(row, 'decision').length, 0);
  const h = inRow(row, 'build-hint');
  assert.deepEqual([text(h), h.getAttribute('data-k')], ['Part bought, part built', 'none']);
  const pl = inRow(row, 'partial-line');
  assert.equal(pl.parent, row);
  assert.equal(text(pl), '20 from stock · build 50 / buy 30');
  assert.equal(pl.className, 'in-note in-subline');
  assert.ok(byT(g.body, 'partial-line').some((x) => text(x) === text(pl)), 'the table says the same');
  assert.equal(text(inRow(row, 'cost-buy')), text(inRow(tableItem(g, 'c'), 'cost-buy')));
  t.close(); g.close();
});

test('a part-covered row without a split has the partial line and a toggle', async () => {
  const r = await tree({ ...OFF, dec: [] });
  const row = rowNamed(r, 'Carbide');
  assert.equal(text(inRow(row, 'partial-line')), '20 from stock · build 80');
  assert.equal(byT(row, 'decision').length, 1);
  // The line follows a Buy in place.
  btns(inRow(row, 'decision'))[1]!.fire('click'); await flush();
  assert.equal(text(inRow(rowNamed(r, 'Carbide'), 'partial-line')), '20 from stock · buy 80');
  r.close();
});

test('a tree with a no-price row and a partial total: Raw counts the unpriced materials and totals the rest', async () => {
  const r = await tree({ ...OFF, dec: [], unpriced: ['c'] });
  assert.equal(byT(rowNamed(r, 'Carbide'), 'noprice-line').length, 1);
  await press(r, 'raw');
  assert.equal(byT(r.body, 'cost-total').length, 1, 'the priced rows are totalled');
  assert.match(text(one(r.body, 'raw-note')), /no price; the total counts the rest/);
  r.close();
});

test('collapsing a bought parent hides its ghost rows, and every root collapsed is the top level (the boards draw no collapse-all control)', async () => {
  const r = await tree();
  inRow(rowNamed(r, 'Carbide'), 'row-toggle').fire('click'); await flush();
  assert.deepEqual(ghosts(r), []);
  assert.equal(text(inRow(rowNamed(r, 'Carbide'), 'row-below')), '+1');
  inRow(rowNamed(r, 'Carbide'), 'row-toggle').fire('click'); await flush();
  assert.deepEqual(ghosts(r), ['Tritanium']);
  inRow(rowNamed(r, 'Avatar'), 'row-toggle').fire('click'); await flush();
  assert.deepEqual(names(r), ['Avatar']);
  assert.equal(byT(r.body, 'tree-control').length + byT(r.body, 'collapse-all').length, 0);
  r.close();
});

test('narrow and light: the special rows carry the labels the narrow layout prints, and the stylesheet dims them (CSS rule + data-w; the fake DOM has no layout)', async () => {
  const r = await tree({ ...OFF, dec: [], split: { c: 30 }, width: 420 });
  assert.equal(r.body.querySelectorAll('[data-w="s"]').length > 0, true);
  for (const x of rows(r)) assert.ok(byT(x, 'row-need').length === 1 && inRow(x, 'row-need').getAttribute('data-l') === 'Need');
  r.close();
  const g = await tree({ ...OFF, width: 420 });
  const ghostRow = rowNamed(g, 'Tritanium');
  assert.deepEqual([...inRow(ghostRow, 'row-need').parent!.kids].map((k) => k.getAttribute('data-l')).filter((l) => l !== null), ['Need', 'Build cost', 'Buy S', 'Build time', 'Decision', 'Hint']);
  g.close();
  const css = readFileSync(join(root, 'static', 'main.css'), 'utf8');
  assert.match(css, /\.in-num\[data-dim="1"\]\{color:var\(--in-text-dim\)\}/);
  assert.match(css, /\.in-cols\.in-tr>\[data-l\]:not\(:first-child\)::before\{content:attr\(data-l\)/);
  assert.match(css, /\.in\[data-scheme="light"\][^{]*\.in-tg/);
});

// Split rows of the Tree.
test('a raw input never draws the partial line (it can only be bought), whatever the stock', async () => {
  for (const stock of [30, 70]) {
    const r = await tree({ ...OFF, dec: [], world: world({ ...OFF.world, d: { typeId: TRIT, demand: 100, stock, sell: 500, bid: 450 } }) });
    const raws = rowsNamed(r, 'Tritanium').filter((x) => x.getAttribute('data-s') !== 'ghost');
    assert.ok(raws.length > 0);
    for (const row of raws) assert.equal(byT(row, 'partial-line').length, 0, `stock ${stock}`);
    assert.equal(byT(rowNamed(r, 'Carbide'), 'partial-line').length, 1, 'a group row keeps its line');
    r.close();
  }
});

/** A fake IntersectionObserver that records the elements it observes, until a disconnect; restore() puts the global back. */
function fakeIO(): { seen: El[]; restore: () => void } {
  const G = globalThis as { IntersectionObserver?: unknown };
  const was = G.IntersectionObserver, seen: El[] = [];
  G.IntersectionObserver = class { observe(e: El): void { seen.push(e); } unobserve(): void { /* no-op */ } disconnect(): void { seen.length = 0; } };
  return { seen, restore: () => { G.IntersectionObserver = was; } };
}
const attached = (r: { body: El }, e: El): boolean => { for (let p: El | null = e; p !== null; p = p.parent) if (p === r.body) return true; return false; };

test('a split row\'s finish span is never observed or registered: every observed element is on the page', async () => {
  const io = fakeIO();
  try {
    const r = await buildRig({ ...OFF, dec: [], split: { c: 30 }, many: 13 });
    await press(r, 'tree'); await flush();
    const split = rowNamed(r, 'Carbide');
    assert.equal(text(inRow(split, 'build-hint')), 'Part bought, part built', 'the split row is in the Tree');
    assert.equal(byT(split, 'finish-effect').length, 0, 'its hint holds no finish span');
    assert.ok(io.seen.length > 0, 'the other rows are observed');
    for (const e of io.seen) assert.ok(attached(r, e), 'an observed span left the page with a replaced hint');
    r.close();
  } finally { io.restore(); }
});

// The Tree observed with its own counter, which a split row left behind wanted()'s.
test('a Tree of more than twelve timed rows observes every finish span, whatever split, ghost and covered rows come first', async () => {
  const io = fakeIO();
  try {
    const r = await buildRig({ ...OFF, dec: ['c'], split: { b: 30, x1: 30, x2: 30 }, many: 13, world: world({ ...OFF.world, f: { typeId: MEXA, demand: 50, stock: 50, sell: 1200, bid: 1100 } }) });
    await press(r, 'tree'); await flush();
    assert.equal(rowsNamed(r, 'Tritanium').filter((x) => x.getAttribute('data-s') === 'ghost').length, 1, 'a ghost row');
    assert.match(text(inRow(rowNamed(r, 'Engine'), 'build-hint')), /Part bought/, 'a split row');
    assert.equal(text(inRow(rowNamed(r, 'Mexallon'), 'build-hint')), 'Covered by stock', 'a stock-covered row');
    // The rows the pump times: group rows with a price (a raw input has an unregistered finish span).
    const timed = rows(r).filter((x) => x.getAttribute('data-s') !== 'ghost' && (/^Type 9\d{4}$/.test(x.getAttribute('data-id') ?? '') || x.getAttribute('data-id') === 'Carbide') && byT(x, 'finish-effect').length > 0);
    assert.ok(timed.length > 10, `${timed.length} timed rows`);
    const seen = new Set<El>(io.seen);
    // The observer's set is what the pump waits on beyond the eager twelve: a timed row left out of it is never timed.
    // wanted() lists Engine (split, 1st), Carbide, x1 and x2 (split), then x3...x13: positions 13 to 15 are x11 to x13 (beyond the eager twelve), the rows an unequal counter left out.
    for (const x of timed.slice(-3)) assert.ok(seen.has(inRow(x, 'finish-effect')), `${x.getAttribute('data-id')} is observed`);
    assert.equal(timed.at(-1)!.getAttribute('data-id'), 'Type 90012');
    for (const e of io.seen) assert.ok(attached(r, e));
    r.close();
  } finally { io.restore(); }
});

test('a full-stock raw input says Covered by stock and carries the covered-time title like a group row', async () => {
  const r = await tree({ ...OFF, dec: [], world: world({ ...OFF.world, f: { typeId: MEXA, demand: 50, stock: 50, sell: 1200, bid: 1100 } }) });
  const row = rowNamed(r, 'Mexallon');
  assert.equal(byT(row, 'from-stock-chip').length, 1);
  assert.equal(text(inRow(row, 'build-hint')), 'Covered by stock');
  assert.equal(inRow(row, 'days-added').getAttribute('title'), COVERED_TIME);
  r.close();
});

test('selecting a raw tree row and switching to By stage throws nothing and leaves no stale selection on a table row', async () => {
  const r = await tree({ ...OFF, dec: [] });
  const raw = rowsNamed(r, 'Pyerite').find((x) => x.getAttribute('data-key') !== null)!;
  raw.fire('click'); await flush();
  await press(r, 'stage');
  await openAll(r);
  assert.ok(byT(r.body, 'decision-item').length > 0, 'By stage has item rows to check');
  const sel = byT(r.body, 'decision-item').filter((x) => x.getAttribute('aria-selected') === 'true');
  assert.deepEqual(sel.map((x) => x.getAttribute('data-key')), []);
  await press(r, 'tree');
  r.close();
});

// Stacked (main.css) a cell reads "<data-l>: <value>", so an empty hint cell has none. A raw material row has no hint.
test('a hint cell in the Tree is labelled only while it shows something: raw material rows are not', async () => {
  const r = await tree();
  const hint = (name: string): El => inRow(rowsNamed(r, name)[0]!, 'build-hint');
  assert.equal(text(hint('Pyerite')), '', 'a raw material has nothing to hint');
  assert.equal(hint('Pyerite').getAttribute('data-l'), null);
  for (const h of byT(r.body, 'build-hint')) assert.equal(h.getAttribute('data-l'), text(h) === '' ? null : 'Hint', `hint cell "${text(h)}"`);
  r.close();
});
