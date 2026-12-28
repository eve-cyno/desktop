// The Tree view of the Build or buy step (board frames 57 and 58). Every test starts from an off-default plan: custom slots, a Buy set,
// stock present, a row with no price and a partly covered total. The rows are the plan's takes; a Build or Buy is the table's decision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { El } from './fakedom.js';
import { ITEM_DAYS_EAGER } from '../src/ui/wizard-late.js';
import { buildRig, flush, byT, one, text, world, PYER, TRIT, MEXA, type RigOpts, type Rig } from './fakes/views-rig.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OFF: RigOpts = {
  edges: true, dec: ['c'], slots: { 'group:30': { manufacturing: 2 } }, extra: { [PYER]: null },
  world: world({ d: { typeId: TRIT, demand: 100, stock: 70, sell: 500, bid: 450 }, f: { typeId: MEXA, demand: 50, stock: 10, sell: 1200, bid: 1100 } }),
};
const press = async (r: { body: El }, id: string): Promise<void> => { byT(r.body, 'view-chip').find((x) => x.getAttribute('data-id') === id)!.fire('click'); await flush(); };
const rows = (r: { body: El }): El[] => byT(r.body, 'tree-row');
const rowNamed = (r: { body: El }, name: string): El => { const x = rows(r).filter((e) => e.getAttribute('data-id') === name); assert.equal(x.length, 1, name); return x[0]!; };
const inRow = (row: El, t: string): El => { const x = byT(row, t); assert.equal(x.length, 1, t); return x[0]!; };
const tree = async (o: RigOpts = OFF): Promise<Rig> => { const r = await buildRig(o); await press(r, 'tree'); return r; };
/** Open every group of the table, so its item rows exist. */
const openAll = async (r: { body: El }): Promise<void> => { for (let pass = 0; pass < 3; pass++) { for (const x of byT(r.body, 'group-expand')) if (x.text === '▸') x.fire('click'); await flush(); } };
const tableItem = (r: { body: El }, key: string): El => byT(r.body, 'decision-item').find((x) => x.getAttribute('data-key') === key)!;
const btns = (host: El): El[] => host.kids.filter((k) => k.tag === 'button');
const btn = (host: El, i: number): El => btns(host)[i]!;
const pressed = (host: El): string => btns(host).map((b) => b.getAttribute('aria-pressed')).join();

test('Tree draws rows by item name from the plan takes, with depth, parent and need per edge', async () => {
  const r = await tree();
  assert.deepEqual(rows(r).map((x) => [x.getAttribute('data-id'), x.getAttribute('data-depth')]),
    [['Avatar', '0'], ['Engine', '1'], ['Carbide', '2'], ['Tritanium', '3'], ['Pyerite', '2'], ['Mexallon', '1']]);
  assert.deepEqual(rows(r).map((x) => text(inRow(x, 'row-need'))), ['1', '100', '100', '100', '200', '50']);
  // The count below, singular and plural as the saved-project tree writes it.
  assert.equal(text(inRow(rowNamed(r, 'Avatar'), 'row-below')), '+5');
  assert.equal(inRow(rowNamed(r, 'Engine'), 'row-below').getAttribute('title'), '3 nodes below');
  assert.equal(inRow(rowNamed(r, 'Carbide'), 'row-below').getAttribute('title'), '1 node below', 'a bought node counts its ghost rows (3b)');
  assert.equal(byT(rowNamed(r, 'Pyerite'), 'row-toggle').length, 0, 'a leaf has no chevron');
  const list = one(r.body, 'tree-list');
  assert.equal(list.className, 'in-rows in-tree in-lined');
  assert.deepEqual(one(list, 'tree-header').kids.map((k) => text(k)), ['Item', 'Need', 'Build cost', 'Buy S', 'Build time', 'Decision', 'Hint']);
  assert.equal(one(r.body, 'tree-note').className, 'in-note in-subline');
  assert.ok(!list.querySelectorAll('[data-t="tree-note"]').length, 'the note is a sibling of the list');
  assert.equal(byT(r.body, 'hint-note').length, 0, 'no table under the Tree');
  // A built row carries a Build/Buy toggle on the shared decision; a raw input is only bought and has none.
  assert.equal(pressed(inRow(rowNamed(r, 'Carbide'), 'decision')), 'false,true');
  assert.equal(pressed(inRow(rowNamed(r, 'Engine'), 'decision')), 'true,false');
  assert.equal(byT(rowNamed(r, 'Pyerite'), 'decision').length, 0);
  r.close();
});

for (const buy of [true, false]) {
  test(`a tree ${buy ? 'Buy' : 'Build'} click equals the table's: same key, same change line, same Undo`, async () => {
    const key = buy ? 'b' : 'c', name = buy ? 'Engine' : 'Carbide';
    const t = await tree();
    const g = await buildRig(OFF);
    await openAll(g);
    btn(inRow(tableItem(g, key), 'decision-toggle'), buy ? 1 : 0).fire('click');
    btn(inRow(rowNamed(t, name), 'decision'), buy ? 1 : 0).fire('click');
    await flush();
    assert.deepEqual([...t.s.dec].sort(), [...g.s.dec].sort());
    assert.equal(buy ? t.s.dec.has('b') : !t.s.dec.has('c'), true);
    assert.equal(text(one(t.body, 'change-line')), text(one(g.body, 'change-line')));
    assert.ok(text(one(t.body, 'change-line')).length > 0);
    one(t.body, 'change-undo').fire('click'); one(g.body, 'change-undo').fire('click');
    await flush();
    assert.deepEqual([...t.s.dec].sort(), [...g.s.dec].sort());
    assert.deepEqual([...t.s.dec].sort(), ['c']);
    assert.equal(text(one(t.body, 'change-line')), text(one(g.body, 'change-line')));
    t.close(); g.close();
  });
}

test('a split row shows the Bought chip in the toggle\'s place (board frame 67); Buy or Build goes through the one decision', async () => {
  const r = await tree({ ...OFF, dec: [], split: { b: 25 } });
  assert.equal(byT(rowNamed(r, 'Engine'), 'decision').length, 0, 'the chip takes the toggle\'s place, as in the table');
  assert.equal(text(inRow(rowNamed(r, 'Engine'), 'bought-chip')), 'Bought 25 · built 75');
  assert.equal(r.s.buyQty.get('b'), 25);
  // Carbide shows no split: its toggle still goes through setItemDecision, and a Buy leaves the quantity on its key for a later Build.
  r.s.buyQty.set('c', 5);
  btn(inRow(rowNamed(r, 'Carbide'), 'decision'), 1).fire('click');
  await flush();
  assert.ok(r.s.dec.has('c'));
  assert.equal(r.s.buyQty.get('c'), 5);
  r.close();
});

test('By stage, Tree, Raw, Tree keeps the decisions and the collapse state and asks the engine nothing', async () => {
  const r = await tree();
  btn(inRow(rowNamed(r, 'Engine'), 'decision'), 1).fire('click');
  await flush();
  inRow(rowNamed(r, 'Avatar'), 'row-toggle').fire('click');
  await flush();
  const dec = [...r.s.dec].sort(), shown = rows(r).map((x) => x.getAttribute('data-id')), calls = r.cl.calls.length, plans = r.plans();
  await press(r, 'stage'); await press(r, 'raw'); await press(r, 'tree');
  assert.deepEqual([...r.s.dec].sort(), dec);
  assert.deepEqual(rows(r).map((x) => x.getAttribute('data-id')), shown);
  assert.equal(inRow(rowNamed(r, 'Avatar'), 'row-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(pressed(inRow(rowNamed(r, 'Avatar'), 'decision')), 'true,false');
  assert.equal(r.cl.calls.length, calls); assert.equal(r.plans(), plans);
  r.close();
});

test('Tree Buy S per node equals the table per-key S, over every node the table shows', async () => {
  const t = await tree(), g = await buildRig(OFF);
  await openAll(g);
  const names: Record<string, string> = { a: 'Avatar', b: 'Engine', c: 'Carbide' };
  let seen = 0;
  for (const [key, name] of Object.entries(names)) {
    const want = inRow(tableItem(g, key), 'cost-buy'), got = inRow(rowNamed(t, name), 'cost-buy');
    assert.equal(text(got), text(want), `${name} S`);
    assert.equal(got.getAttribute('title'), want.getAttribute('title'), `${name} S title`);
    assert.equal(got.getAttribute('data-l'), 'Buy S');
    seen++;
  }
  assert.equal(seen, 3);
  // The build time cell is the jobs span the table shows, with the same hover.
  for (const [key, name] of Object.entries(names)) {
    const want = inRow(tableItem(g, key), 'days-added'), got = inRow(rowNamed(t, name), 'days-added');
    assert.equal(text(got), text(want)); assert.equal(got.getAttribute('title'), want.getAttribute('title'));
  }
  t.close(); g.close();
});

test('a shared type shows one toggle per row and one click paints both', async () => {
  const r = await tree({ ...OFF, dec: [], shared: true });
  const carbide = rows(r).filter((x) => x.getAttribute('data-id') === 'Carbide');
  assert.equal(carbide.length, 2, 'Carbide hangs under Engine and under Avatar');
  assert.deepEqual(carbide.map((x) => byT(x, 'decision').length), [1, 1]);
  assert.deepEqual(carbide.map((x) => x.getAttribute('data-depth')).sort(), ['1', '2']);
  btn(inRow(carbide[0]!, 'decision'), 1).fire('click');
  await flush();
  assert.deepEqual([...r.s.dec], ['c']);
  const again = rows(r).filter((x) => x.getAttribute('data-id') === 'Carbide');
  assert.deepEqual(again.map((x) => pressed(inRow(x, 'decision'))), ['false,true', 'false,true']);
  // Collapsing one occurrence leaves the other where it is.
  r.close();
});

test('collapse and expand per node, and collapsing the top level is frame 58', async () => {
  const r = await tree();
  const eng = inRow(rowNamed(r, 'Engine'), 'row-toggle');
  assert.equal(eng.getAttribute('aria-expanded'), 'true'); assert.equal(eng.getAttribute('aria-label'), 'Collapse Engine');
  eng.fire('click'); await flush();
  assert.deepEqual(rows(r).map((x) => x.getAttribute('data-id')), ['Avatar', 'Engine', 'Mexallon']);
  assert.equal(text(inRow(rowNamed(r, 'Engine'), 'row-below')), '+3');
  assert.equal(inRow(rowNamed(r, 'Engine'), 'row-toggle').getAttribute('aria-label'), 'Expand Engine');
  inRow(rowNamed(r, 'Engine'), 'row-toggle').fire('click'); await flush();
  assert.equal(rows(r).length, 6);
  // The top level only: every root collapsed, as frame 58 draws it.
  inRow(rowNamed(r, 'Avatar'), 'row-toggle').fire('click'); await flush();
  assert.deepEqual(rows(r).map((x) => x.getAttribute('data-id')), ['Avatar']);
  assert.equal(inRow(rowNamed(r, 'Avatar'), 'row-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(text(inRow(rowNamed(r, 'Avatar'), 'row-below')), '+5');
  r.close();
});

test('registries follow the visible view: no stale toggle is painted after switching away or collapsing', async () => {
  const r = await tree();
  const old = inRow(rowNamed(r, 'Engine'), 'decision');
  await press(r, 'raw');
  assert.equal(byT(r.body, 'decision').length, 0);
  await press(r, 'stage'); await openAll(r);
  btn(inRow(tableItem(r, 'b'), 'decision-toggle'), 1).fire('click');
  await flush();
  assert.equal(pressed(old), 'true,false', 'a detached tree toggle is not painted by a table decision');
  await press(r, 'tree');
  assert.equal(pressed(inRow(rowNamed(r, 'Engine'), 'decision')), 'false,true', 'the tree is drawn from the decisions');
  r.close();
});

test('a tree row is selected like a table row', async () => {
  const r = await tree();
  rowNamed(r, 'Engine').fire('click');
  assert.deepEqual(rows(r).map((x) => x.getAttribute('aria-selected')), ['false', 'true', 'false', null, 'false', 'false'], 'a ghost row is not selectable');
  rowNamed(r, 'Engine').fire('click');
  assert.equal(rowNamed(r, 'Engine').getAttribute('aria-selected'), 'false');
  r.close();
});

test('narrow and light: the width flag is set and the stylesheet carries the tree rules (CSS rule + data-w; the fake DOM has no layout)', async () => {
  const r = await tree({ ...OFF, width: 420 });
  assert.equal(r.body.querySelectorAll('[data-w="s"]').length > 0, true);
  r.close();
  const css = readFileSync(join(root, 'static', 'main.css'), 'utf8');
  assert.match(css, /@container \(max-width:880px\)\{[^]*\.in-cols\.in-tr/);
  assert.match(css, /\.in-cols\.in-tr>\[data-l\]:not\(:first-child\)::before\{content:attr\(data-l\)/);
  assert.match(css, /\.in\[data-scheme="light"\][^{]*\.in-tg/);
});

// ---- more cases ----
test('a blocked node is named above the Tree list with its Edit places control, as the stage row draws it', async () => {
  const r = await buildRig({ edges: true, blocked: ['b'] });
  const stage = byT(r.body, 'blocked-note');
  assert.equal(stage.length, 1, 'By stage draws the note');
  await press(r, 'tree');
  const notes = byT(r.body, 'blocked-note');
  assert.equal(notes.length, 1);
  assert.match(text(notes[0]!), /Blocked: needs a Sotiyo in null security space/);
  assert.equal(byT(notes[0]!, 'edit-places').length, 1);
  const order = r.body.kids;
  const at = (x: El): number => order.findIndex((k) => k === x || k.all().includes(x));
  assert.ok(at(notes[0]!) >= 0 && at(notes[0]!) < at(one(r.body, 'tree-list')), 'the note sits above the list');
  r.close();
});

test('a split row in the Tree takes no eager day-estimate slot: the eager twelve are all timed', async () => {
  const G = globalThis as { IntersectionObserver?: unknown };
  const was = G.IntersectionObserver, seen: El[] = [];
  G.IntersectionObserver = class { observe(e: El): void { seen.push(e); } unobserve(): void { /* no-op */ } disconnect(): void { /* no-op */ } };
  try {
    const r = await buildRig({ edges: true, many: 13, split: { b: 40 } });
    await press(r, 'tree'); await flush();
    assert.match(text(inRow(rowNamed(r, 'Engine'), 'build-hint')), /Part bought/, 'a split row');
    const timed = byT(r.body, 'tree-row').filter((x) => x.getAttribute('data-s') !== 'ghost' && byT(x, 'finish-effect').length > 0);
    assert.ok(timed.length > 12, `${timed.length} timed rows`);
    const painted = timed.filter((x) => /^Finish/.test(byT(x, 'finish-effect')[0]!.textContent)).length;
    assert.equal(painted, ITEM_DAYS_EAGER, 'the eager twelve are timed, and the split row took none of them');
    r.close();
  } finally { G.IntersectionObserver = was; }
});

test('a decision made in the Tree does not recompute stage group plans into detached stage cells', async () => {
  const r = await buildRig({ edges: true });
  const old = byT(r.body, 'finish-effect');
  assert.ok(old.length > 0);
  for (const x of old) x.textContent = 'sentinel';
  const was = old.map((x) => x.textContent);
  await press(r, 'tree');
  btn(inRow(rowNamed(r, 'Engine'), 'decision'), 1).fire('click');
  await flush(); await flush(); await flush();
  assert.deepEqual(old.map((x) => x.textContent), was, 'the detached stage cells are left alone');
  r.close();
});
