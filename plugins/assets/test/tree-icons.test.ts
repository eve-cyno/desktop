// Item pictures in the Tree: a leaf row carries a slot after the lead, bound to its type and kind of picture; a folder only when it is an item; the slot stays with the pooled row across draws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass } from './fakes/dom.js';
import { createTree, type TreeClient } from '../src/view/tree.js';
import { createIconLoader, SETTLE_MS, type IconClock, type TypeIconCall } from '../src/view/icons.js';
import type { TreeRowOut } from '../src/worker/protocol.js';

const rows: TreeRowOut[] = [
  { key: 'h:0', level: 1, setSize: 1, posInSet: 1, folder: true, open: true, label: 'Aster Quill', meta: '', title: '' },
  { key: 'h:0/i:1', level: 2, setSize: 2, posInSet: 1, folder: false, open: false, label: 'Tritanium', meta: '1 · 2 ISK', title: '', typeId: 34, variant: 'icon' },
  { key: 'h:0/i:2', level: 2, setSize: 2, posInSet: 2, folder: false, open: false, label: 'Raven Blueprint', meta: '1 · 2 ISK', title: '', typeId: 641, variant: 'bpc' },
];
const client: TreeClient = {
  async setMode() {}, async toggle() {}, async expandAll() {}, async collapseAll() {},
  async window(start, count) { return { start, total: rows.length, rows: rows.slice(start, start + count) }; },
};
async function make(on: boolean) {
  let t = 0, seq = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: IconClock = { now: () => t, setTimeout: (f, ms) => { timers.set(++seq, { at: t + ms, f }); return seq; }, clearTimeout: (h) => { timers.delete(h as number); } };
  const asked: Array<[number, string | undefined]> = [];
  const port: TypeIconCall = async (p) => { asked.push([p.typeId, p.variant]); return `data:image/png;base64,AA${p.typeId}`; };
  const icons = createIconLoader(on ? port : null, { clock });
  const { doc, root } = makeDom();
  const view = createTree(doc, { client, viewportRows: 10, icons });
  const host = doc.createElement('div'); root.appendChild(host);
  view.mount(host);
  await view.load(); await view.settled();
  const tick = async (ms: number): Promise<void> => { t += ms; for (const [id, v] of [...timers]) if (v.at <= t) { timers.delete(id); v.f(); } for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { view, asked, tick };
}

test('leaf rows carry a picture slot, folders none; the names are unchanged', async () => {
  const { view } = await make(true);
  assert.equal(byClass(view.grid, 'as-pic').length, 2);
  assert.deepEqual(byClass(view.grid, 'as-tname').map((n) => n.textContent), ['Aster Quill', 'Tritanium', 'Raven Blueprint']);
  assert.equal(byClass(view.grid, 'as-tcell')[0]!.childNodes.some((c) => (c.getAttribute?.('class') ?? '').includes('as-pic')), false);
});

test('after the settle time the leaves ask with their kind of picture', async () => {
  const { asked, tick } = await make(true);
  await tick(SETTLE_MS);
  assert.deepEqual(asked.sort((a, b) => a[0] - b[0]), [[34, 'icon'], [641, 'bpc']]);
});

test('a folder that is an item (a ship) gets its type picture, a folder without a type none', async () => {
  rows.push({ key: 'h:0/i:3', level: 2, setSize: 3, posInSet: 3, folder: true, open: false, label: 'Drake "Old Faithful"', meta: '', title: '', typeId: 24698, variant: 'icon' });
  try {
    const { view, asked, tick } = await make(true);
    assert.equal(byClass(view.grid, 'as-pic').length, 3);
    assert.equal(byClass(view.grid, 'as-tname')[3]!.textContent, 'Drake "Old Faithful"');
    await tick(SETTLE_MS);
    assert.ok(asked.some((a) => a[0] === 24698));
  } finally { rows.pop(); }
});

test('no picture port: no slot', async () => {
  const { view } = await make(false);
  assert.equal(byClass(view.grid, 'as-pic').length, 0);
});
