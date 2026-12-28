// Item pictures in the business tables: a persistent slot in the columns that carry `icon`, bound to the cell's item on every draw; floors grow only while pictures are on; copy and CSV read text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass } from './fakes/dom.js';
import { createTable, withPic, textCell, type TCol } from '../src/view/table.js';
import { ICON_PX } from '../src/view/grid.js';
import { createIconLoader, SETTLE_MS, type IconClock, type TypeIconCall } from '../src/view/icons.js';
import { cellsOf as jobCells, JOB_COLUMNS } from '../src/view/jobs.js';
import { jobPics } from '../src/pages/business-page.js';
import { cellsOf as bpCells } from '../src/view/blueprints.js';

const COLS: TCol[] = [{ id: 'item', label: 'Item', track: 'minmax(150px,2fr)', keep: true, icon: true }, { id: 'n', label: 'N', track: '56px', num: true }];
function rig(on: boolean) {
  let t = 0, seq = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: IconClock = { now: () => t, setTimeout: (f, ms) => { timers.set(++seq, { at: t + ms, f }); return seq; }, clearTimeout: (h) => { timers.delete(h as number); } };
  const asked: Array<[number, string | undefined]> = [];
  const port: TypeIconCall = async (p) => { asked.push([p.typeId, p.variant]); return `data:image/png;base64,AA${p.typeId}`; };
  const icons = createIconLoader(on ? port : null, { clock });
  const { doc } = makeDom();
  const table = createTable(doc, { onSort() {} } as any, { label: 'T', columns: COLS, icons });
  (table.root.childNodes[0] as any).clientHeight = 300;
  const tick = async (ms: number): Promise<void> => { t += ms; for (const [id, v] of [...timers]) if (v.at <= t) { timers.delete(id); v.f(); } for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { table, asked, tick };
}
const rows = (n: number) => (i: number) => (i < n ? [withPic(textCell(`Item ${i}`), 600 + i, i === 1 ? 'bpc' : 'icon'), textCell(String(i))] : []);

test('the icon column has a slot that survives a redraw; the others none; the text is the name only', async () => {
  const { table, asked, tick } = rig(true);
  table.setData(5, rows(5));
  const r = table.root.childNodes[0]!.childNodes[1]!;
  assert.equal(byClass(r.childNodes[0]!, 'as-pic').length, 1);
  assert.equal(byClass(r.childNodes[1]!, 'as-pic').length, 0);
  assert.equal(r.childNodes[0]!.textContent, 'Item 0');
  const slot = byClass(r.childNodes[0]!, 'as-pic')[0]!;
  table.setData(5, rows(5));
  assert.equal(byClass(table.root.childNodes[0]!.childNodes[1]!.childNodes[0]!, 'as-pic')[0], slot);
  await tick(SETTLE_MS);
  assert.deepEqual(asked.filter(([id]) => id === 601), [[601, 'bpc']]);
  assert.equal(slot.getAttribute('data-s'), 'ready');
});

test('a cell without an item leaves a quiet slot; no loader gives no slot and the floor does not move', () => {
  const on = rig(true);
  on.table.setData(1, () => [textCell('Total'), textCell('1')]);
  assert.equal(byClass(on.table.root.childNodes[0]!.childNodes[1]!, 'as-pic')[0]!.getAttribute('data-s'), 'none');
  assert.match(on.table.root.getAttribute('style')!, new RegExp(`minmax\\(${150 + ICON_PX}px,2fr\\)`));
  const off = rig(false);
  off.table.setData(1, rows(1));
  assert.equal(byClass(off.table.root.childNodes[0]!, 'as-pic').length, 0);
  assert.match(off.table.root.getAttribute('style')!, /minmax\(150px,2fr\)/);
});

test('jobs: the blueprint and the product columns carry pictures, by activity', () => {
  assert.deepEqual(JOB_COLUMNS.filter((c) => c.icon).map((c) => c.id), ['blueprint', 'product']);
  assert.deepEqual(jobPics(1, 10, 20), { blueprintPic: { typeId: 10, variant: 'bp' }, productPic: { typeId: 20, variant: 'icon' } });
  assert.deepEqual(jobPics(5, 10, 10), { blueprintPic: { typeId: 10, variant: 'bp' }, productPic: { typeId: 10, variant: 'bpc' } });
  assert.deepEqual(jobPics(8, 10, 30), { blueprintPic: { typeId: 10, variant: 'bpc' }, productPic: { typeId: 30, variant: 'bpc' } });
  assert.deepEqual(jobPics(4, 10, 10).productPic, { typeId: 10, variant: 'bp' });
  assert.deepEqual(jobPics(1, null, null), {});
  const { doc } = makeDom();
  const j = { id: 1, activity: 'Manufacturing', blueprint: 'B', product: 'P', runs: 1, place: 'x', status: 'active', endAt: 1, completedAt: null, owner: 'o', ownerSince: null, ...jobPics(1, 10, 20) };
  const c = jobCells(doc, j, { basis: 'utc', now: 0, timeZone: 'UTC' });
  assert.deepEqual([c[1]!.icon, c[2]!.icon], [{ typeId: 10, variant: 'bp' }, { typeId: 20, variant: 'icon' }]);
});

test('blueprints: an original shows the blueprint picture, a copy the copy picture', () => {
  const { doc } = makeDom();
  const b = { id: 1, name: 'Raven Blueprint', typeId: 5, copy: false, stack: 1, me: 1, te: 1, runs: null, detail: true, place: 'p', owner: 'o', ownerSince: null, value: 1, ps: 'fresh' };
  const t = { basis: 'utc', now: 0, timeZone: 'UTC' } as const;
  assert.deepEqual(bpCells(doc, b, t)[0]!.icon, { typeId: 5, variant: 'bp' });
  assert.deepEqual(bpCells(doc, { ...b, copy: true }, t)[0]!.icon, { typeId: 5, variant: 'bpc' });
  assert.equal(bpCells(doc, { ...b, typeId: undefined }, t)[0]!.icon, undefined);
});
