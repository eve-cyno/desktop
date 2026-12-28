// Item pictures in the Items grid: the Item column carries a slot per pooled cell, bound to the row's type on every draw; the other columns carry none; the floor of the Item column grows by the picture only while pictures are on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createGrid, ICON_PX, withIcon, COLUMNS, type GridHost } from '../src/view/grid.js';
import { createIconLoader, SETTLE_MS, type IconClock, type TypeIconCall } from '../src/view/icons.js';
import type { RowOut } from '../src/worker/protocol.js';

const row = (i: number, v: RowOut['variant'] = 'icon'): RowOut => ({ row: i, itemId: 1000 + i, typeId: 500 + i, variant: v, cells: [`Item ${i}`, String(i)], labels: [null, null], titles: [null, null], state: 'fresh' });
function rig(on: boolean) {
  let t = 0, seq = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: IconClock = { now: () => t, setTimeout: (f, ms) => { timers.set(++seq, { at: t + ms, f }); return seq; }, clearTimeout: (h) => { timers.delete(h as number); } };
  const asked: number[] = [];
  const port: TypeIconCall = async (p) => { asked.push(p.typeId); return `data:image/png;base64,AA${p.typeId}`; };
  const icons = createIconLoader(on ? port : null, { clock });
  const { doc } = makeDom();
  const host: GridHost = { requestWindow() {} };
  const grid = createGrid(doc, host, { columns: ['name', 'quantity'], icons });
  grid.vp.clientHeight = 300;
  grid.setCount(100);
  const tick = async (ms: number): Promise<void> => { t += ms; for (const [id, v] of [...timers]) if (v.at <= t) { timers.delete(id); v.f(); } for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { grid, asked, tick };
}

test('the Item column carries one picture slot per cell, the others none; names are the same as before', () => {
  const { grid } = rig(true);
  grid.setRows({ start: 0, rows: Array.from({ length: 12 }, (_, i) => row(i)) });
  const rows = grid.vp.childNodes.slice(1, 13); // the rows that have data
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.equal(byClass(r.childNodes[0]!, 'as-pic').length, 1);
    assert.equal(byClass(r.childNodes[1]!, 'as-pic').length, 0);
  }
  assert.equal(rows[3]!.childNodes[0]!.textContent, 'Item 3'); // a picture adds no text (copy and CSV read the text)
});

test('visible rows ask after they settle; the answer is painted; a scroll rebinds the pooled slots', async () => {
  const { grid, asked, tick } = rig(true);
  grid.setRows({ start: 0, rows: Array.from({ length: 12 }, (_, i) => row(i)) });
  assert.deepEqual(asked, []);
  await tick(SETTLE_MS);
  for (let i = 0; i < 4; i++) await tick(0); // four questions at a time, the newest row first: the first row is served in the last round
  assert.ok(asked.length > 0 && asked.length <= 12);
  const first = byClass(grid.vp.childNodes[1]!, 'as-pic')[0]!;
  assert.equal(first.getAttribute('data-s'), 'ready');
  assert.equal((first.firstChild as FakeNode).getAttribute('src'), 'data:image/png;base64,AA500');
  // the answer for the same cell now shows another item: the old picture goes at once
  grid.setRows({ start: 0, rows: Array.from({ length: 12 }, (_, i) => row(i + 40)) });
  assert.equal(first.getAttribute('data-s'), 'wait');
  assert.equal((first.firstChild as FakeNode).getAttribute('src'), null);
});

test('a blueprint copy asks for the copy picture', async () => {
  const { grid, asked, tick } = rig(true);
  grid.setRows({ start: 0, rows: [row(1, 'bpc')] });
  await tick(SETTLE_MS);
  assert.deepEqual(asked, [501]);
});

test('without a host port: no slot, no change of the floor', () => {
  const on = rig(true), off = rig(false);
  off.grid.setRows({ start: 0, rows: [row(1)] });
  assert.equal(byClass(off.grid.root, 'as-pic').length, 0);
  const minw = (g: { root: FakeNode }): number => Number(/--as-minw:(\d+)px/.exec(g.root.getAttribute('style')!)![1]);
  assert.equal(minw(on.grid) - minw(off.grid), ICON_PX);
  assert.match(on.grid.root.getAttribute('style')!, /--as-cols:minmax\(178px,2fr\) 84px;/);
  assert.match(off.grid.root.getAttribute('style')!, /--as-cols:minmax\(150px,2fr\) 84px;/);
});

test('withIcon raises the first floor of a track, fixed or minmax, and leaves the rest', () => {
  assert.equal(withIcon('minmax(150px,2fr)'), `minmax(${150 + ICON_PX}px,2fr)`);
  assert.equal(withIcon('120px'), `${120 + ICON_PX}px`);
  assert.equal(COLUMNS.name!.icon, true);
  assert.equal(COLUMNS.quantity!.icon, undefined);
});
