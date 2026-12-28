// The tree view's keyboard, windowing, group-by switch, row actions and the Name this place dialog, on a fake client that holds a small tree.
// Never pass a FakeNode to assert.equal with a failing check that could walk the tree: the checks below compare strings, numbers and keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createTree, type TreeClient, type TreePage, type TreeView } from '../src/view/tree.js';
import { PRICE_STATES } from '../src/worker/engine.js';
import { openPlaceName } from '../src/view/placename.js';
import { splitPlaceLabel, placeLabelNodes } from '../src/view/placename.js';
import type { TreeMode, TreeRowOut } from '../src/worker/protocol.js';
import type { PlaceKind } from '../src/logic/places.js';

interface N { key: string; label: string; meta?: string; title?: string; ps?: number; kids?: N[] }
class FakeClient implements TreeClient {
  open = new Set<string>();
  mode: TreeMode = 'place';
  log: string[] = [];
  maxCount = 0;
  constructor(public roots: N[], public ownerRoots: N[] = []) {}
  private list(): TreeRowOut[] {
    const out: TreeRowOut[] = [];
    const walk = (kids: N[], level: number): void => {
      kids.forEach((n, i) => {
        const folder = n.kids !== undefined;
        const row: TreeRowOut = { key: n.key, level, setSize: kids.length, posInSet: i + 1, folder, open: folder && this.open.has(n.key), label: n.label, meta: n.meta ?? '', title: n.title ?? '' };
        if (n.ps !== undefined) row.ps = n.ps;
        out.push(row);
        if (folder && this.open.has(n.key)) walk(n.kids!, level + 1);
      });
    };
    walk(this.mode === 'place' ? this.roots : this.ownerRoots, 1);
    return out;
  }
  async setMode(mode: TreeMode) { this.log.push(`mode ${mode}`); this.mode = mode; this.open.clear(); }
  async toggle(key: string, open: boolean, all?: boolean) {
    this.log.push(`toggle ${key} ${open}${all ? ' all' : ''}`);
    const find = (kids: N[]): N | undefined => { for (const n of kids) { if (n.key === key) return n; const f = n.kids && find(n.kids); if (f) return f; } return undefined; };
    const n = find(this.mode === 'place' ? this.roots : this.ownerRoots);
    if (!n?.kids) return;
    const mark = (x: N): void => { if (x.kids) { this.open.add(x.key); x.kids.forEach(mark); } };
    if (open) { if (all) mark(n); else this.open.add(key); } else this.open.delete(key);
  }
  async expandAll() { this.log.push('expandAll'); const mark = (x: N): void => { if (x.kids) { this.open.add(x.key); x.kids.forEach(mark); } }; (this.mode === 'place' ? this.roots : this.ownerRoots).forEach(mark); }
  async collapseAll() { this.log.push('collapseAll'); this.open.clear(); }
  async window(start: number, count: number): Promise<TreePage> {
    this.maxCount = Math.max(this.maxCount, count);
    const all = this.list();
    return { start, total: all.length, rows: all.slice(start, start + count) };
  }
}

/** Region r:1 > system s:1 > place p:1 > Hangar f:0 (3 items); region r:2 with a system and a leaf-less place; region r:3 closed. */
function sample(): N[] {
  return [
    { key: 'r:1', label: 'Sample Region', kids: [
      { key: 'r:1/s:1', label: 'Kessra', kids: [
        { key: 'r:1/s:1/p:1', label: 'Depot', kids: [{ key: 'r:1/s:1/p:1/f:0', label: 'Hangar', kids: [
          { key: 'r:1/s:1/p:1/f:0/i:1', label: 'Tritanium' }, { key: 'r:1/s:1/p:1/f:0/i:2', label: 'Pyerite' }, { key: 'r:1/s:1/p:1/f:0/i:3', label: 'Isogen' },
        ] }] },
      ] },
    ] },
    { key: 'r:2', label: 'Placeholder Reach', kids: [{ key: 'r:2/s:2', label: 'Talvik', kids: [] }] },
    { key: 'r:3', label: 'Example Expanse', kids: [] },
  ];
}
const key = (e: string, shift = false) => ({ key: e, shiftKey: shift });

async function make(client: FakeClient, o: Partial<Parameters<typeof createTree>[1]> = {}) {
  const { doc, root } = makeDom();
  const view = createTree(doc, { client, viewportRows: 10, ...o });
  const host = doc.createElement('div'); root.appendChild(host);
  view.mount(host);
  await view.load(); await view.settled();
  const press = async (k: string, shift = false) => { const e = view.grid.fire('keydown', key(k, shift)); await view.settled(); return e; };
  return { doc, view, press };
}
const labels = (v: TreeView): string[] => byClass(v.grid, 'as-tname').map((n) => n.textContent);
const active = (doc: { activeElement: FakeNode | null }): FakeNode => doc.activeElement!;

test('first load: treegrid roles, one tab stop on the first cell, rows from the window', async () => {
  const c = new FakeClient(sample());
  const { doc, view } = await make(c);
  assert.equal(view.grid.getAttribute('role'), 'treegrid');
  assert.equal(view.grid.getAttribute('aria-rowcount'), '3');
  assert.deepEqual(labels(view), ['Sample Region', 'Placeholder Reach', 'Example Expanse']);
  const rows = byClass(view.grid, 'as-row');
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-rowindex')), ['1', '2', '3']);
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-expanded')), ['false', 'false', 'false']);
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-level')), ['1', '1', '1']);
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-posinset')), ['1', '2', '3']);
  assert.deepEqual(byClass(view.grid, 'as-tcell').map((n) => n.getAttribute('tabindex')), ['0', '-1', '-1']);
  assert.equal(doc.activeElement, null, 'loading does not steal the focus');
  assert.equal(view.grid.getAttribute('aria-busy'), null);
});

test('Down and Up move the focus one row; Home and End jump; Up at the top and Down at the end stay', async () => {
  const c = new FakeClient(sample());
  const { doc, view, press } = await make(c);
  view.focus();
  assert.equal(view.focusKey, 'r:1');
  await press('ArrowDown');
  assert.equal(view.focusKey, 'r:2');
  assert.equal(active(doc).getAttribute('tabindex'), '0');
  assert.match(active(doc).textContent, /Placeholder Reach/);
  await press('End');
  assert.equal(view.focusKey, 'r:3');
  await press('ArrowDown');
  assert.equal(view.focusKey, 'r:3');
  await press('Home');
  assert.equal(view.focusKey, 'r:1');
  const up = await press('ArrowUp');
  assert.equal(view.focusKey, 'r:1');
  assert.equal(up.defaultPrevented, true);
  assert.deepEqual(byClass(view.grid, 'as-tcell').map((n) => n.getAttribute('tabindex')), ['0', '-1', '-1']);
});

test('Right opens a closed folder, then moves to its first child; Left closes an open folder, then moves to the parent', async () => {
  const c = new FakeClient(sample());
  const { view, press } = await make(c);
  view.focus();
  await press('ArrowRight');
  assert.deepEqual(c.log, ['toggle r:1 true']);
  assert.equal(view.focusKey, 'r:1');
  assert.deepEqual(labels(view), ['Sample Region', 'Kessra', 'Placeholder Reach', 'Example Expanse']);
  assert.equal(byClass(view.grid, 'as-row')[0]!.getAttribute('aria-expanded'), 'true');
  await press('ArrowRight');
  assert.equal(view.focusKey, 'r:1/s:1');
  await press('ArrowLeft');
  assert.equal(view.focusKey, 'r:1', 'a closed folder: Left goes to the parent');
  await press('ArrowLeft');
  assert.deepEqual(c.log.at(-1), 'toggle r:1 false');
  assert.deepEqual(labels(view), ['Sample Region', 'Placeholder Reach', 'Example Expanse']);
  await press('ArrowLeft');
  assert.equal(view.focusKey, 'r:1', 'a top-level closed folder: Left stays');
});

test('Right on a leaf and Left on a top-level leaf do nothing', async () => {
  const c = new FakeClient(sample());
  c.open = new Set(['r:1', 'r:1/s:1', 'r:1/s:1/p:1', 'r:1/s:1/p:1/f:0']);
  const { view, press } = await make(c);
  view.focus();
  await press('ArrowDown'); await press('ArrowDown'); await press('ArrowDown'); await press('ArrowDown');
  assert.equal(view.focusKey, 'r:1/s:1/p:1/f:0/i:1');
  const before = c.log.length;
  await press('ArrowRight');
  assert.equal(c.log.length, before);
  assert.equal(view.focusKey, 'r:1/s:1/p:1/f:0/i:1');
});

test('Left on a leaf goes to its parent even when the parent is above the shown window', async () => {
  const big: N = { key: 'r:1', label: 'Big', kids: Array.from({ length: 500 }, (_, i) => ({ key: `r:1/i:${i}`, label: `Item ${i}` })) };
  const c = new FakeClient([big]);
  c.open = new Set(['r:1']);
  const { view, press } = await make(c, { viewportRows: 10 });
  view.focus();
  await press('End');
  assert.equal(view.focusKey, 'r:1/i:499');
  assert.ok(view.top > 400);
  await press('ArrowLeft');
  assert.equal(view.focusKey, 'r:1');
  assert.equal(view.top, 0);
  assert.equal(byClass(view.grid, 'as-row')[0]!.getAttribute('aria-rowindex'), '1');
});

test('Enter opens and closes a folder; Shift+Enter shows it in the list; Enter on a leaf does nothing', async () => {
  const c = new FakeClient(sample());
  const shown: string[] = [];
  const { view, press } = await make(c, { onShowInList: (k) => shown.push(k) });
  view.focus();
  await press('Enter');
  assert.deepEqual(c.log, ['toggle r:1 true']);
  await press('Enter');
  assert.deepEqual(c.log, ['toggle r:1 true', 'toggle r:1 false']);
  await press('Enter', true);
  assert.deepEqual(shown, ['r:1']);
  assert.equal(c.log.length, 2);
});

test('* opens everything below the focused folder', async () => {
  const c = new FakeClient(sample());
  const { view, press } = await make(c);
  view.focus();
  await press('*');
  assert.deepEqual(c.log, ['toggle r:1 true all']);
  assert.deepEqual(labels(view), ['Sample Region', 'Kessra', 'Depot', 'Hangar', 'Tritanium', 'Pyerite', 'Isogen', 'Placeholder Reach', 'Example Expanse']);
});

test('PageDown and PageUp move by a screen; scrolling keeps the focused row in the window and at most 80 row elements', async () => {
  const kids = Array.from({ length: 50_000 }, (_, i) => ({ key: `r:1/i:${i}`, label: `Item ${i}` }));
  const c = new FakeClient([{ key: 'r:1', label: 'Big', kids }]);
  const { view, press } = await make(c, { viewportRows: 28 });
  view.focus();
  await press('Enter');
  assert.equal(view.grid.getAttribute('aria-rowcount'), '50001');
  assert.ok(byClass(view.grid, 'as-row').length <= 80);
  await press('PageDown');
  assert.equal(view.focusKey, 'r:1/i:26');
  await press('PageUp');
  assert.equal(view.focusKey, 'r:1');
  await press('End');
  assert.equal(view.focusKey, 'r:1/i:49999');
  assert.equal(byClass(view.grid, 'as-row').at(-1)!.getAttribute('aria-rowindex'), '50001');
  await press('Home');
  assert.equal(view.top, 0);
  assert.ok(c.maxCount <= 80, `asked for ${c.maxCount} rows`);
  assert.ok(byClass(view.grid, 'as-row').length <= 80);
});

test('the wheel scrolls three rows a notch, never past the end', async () => {
  const c = new FakeClient([{ key: 'r:1', label: 'Big', kids: Array.from({ length: 100 }, (_, i) => ({ key: `r:1/i:${i}`, label: `Item ${i}` })) }]);
  c.open.add('r:1');
  const { view } = await make(c, { viewportRows: 10 });
  view.grid.fire('wheel', { deltaY: 100 } as never); await view.settled();
  assert.equal(view.top, 3);
  view.grid.fire('wheel', { deltaY: -100 } as never); view.grid.fire('wheel', { deltaY: -100 } as never); await view.settled();
  assert.equal(view.top, 0);
  for (let i = 0; i < 100; i++) view.grid.fire('wheel', { deltaY: 100 } as never);
  await view.settled();
  assert.equal(view.top, 101 - 10);
});

test('V3b review: scrolling away from the selected node keeps the selection and the Reprocess… target; scrolling back shows the same row selected', async () => {
  const c = new FakeClient([{ key: 'r:1', label: 'Big', kids: Array.from({ length: 100 }, (_, i) => ({ key: `r:1/i:${i}`, label: `Item ${i}`, kids: [] })) }]);
  c.open.add('r:1');
  let pressed: [string, string] | null = null;
  const { view, press } = await make(c, { viewportRows: 10, onReprocess: (k, l) => { pressed = [k, l]; } });
  await press('ArrowDown'); await press('ArrowDown');
  assert.equal(view.focusKey, 'r:1/i:1');
  for (let i = 0; i < 20; i++) view.grid.fire('wheel', { deltaY: 100 } as never);
  await view.settled();
  assert.ok(view.top > 20, 'the selected node is far outside the window');
  assert.equal(view.focusKey, 'r:1/i:1', 'the selection stays');
  assert.equal(byClass(view.grid, 'as-row').filter((r) => r.getAttribute('aria-selected') === 'true').length, 0, 'no shown row is selected');
  assert.equal(byClass(view.grid, 'as-tcell').filter((n) => n.getAttribute('tabindex') === '0').length, 1, 'one tab stop remains in the window');
  const btn = byClass(view.bar, 'as-vb-r')[0]!.childNodes[0]!;
  assert.equal(btn.hasAttribute('disabled'), false);
  btn.click();
  assert.deepEqual(pressed, ['r:1/i:1', 'Item 1']);
  view.scrollTo(0); await view.settled();
  const sel = byClass(view.grid, 'as-row').filter((r) => r.getAttribute('aria-selected') === 'true');
  assert.deepEqual(sel.map((r) => byClass(r, 'as-tname')[0]!.textContent), ['Item 1']);
});

test('group by Owner asks the client, resets the focus and labels the grid; the radio group keeps one tab stop', async () => {
  const c = new FakeClient(sample(), [{ key: 'o:1', label: 'Aster Quill', kids: [] }, { key: 'o:2', label: 'Brennik Sol', kids: [] }]);
  const { view } = await make(c);
  const [place, owner] = byClass(view.bar, 'as-seg')[0]!.childNodes;
  owner!.click();
  await view.settled();
  assert.deepEqual(c.log, ['mode owner']);
  assert.deepEqual(labels(view), ['Aster Quill', 'Brennik Sol']);
  assert.equal(view.grid.getAttribute('aria-label'), 'Items by owner');
  assert.deepEqual([place, owner].map((b) => b!.getAttribute('aria-checked')), ['false', 'true']);
  assert.deepEqual([place, owner].map((b) => b!.getAttribute('tabindex')), ['-1', '0']);
  assert.equal(view.mode, 'owner');
  owner!.click(); await view.settled();
  assert.deepEqual(c.log, ['mode owner'], 'the same mode is not sent again');
  place!.click(); await view.settled();
  assert.equal(view.grid.getAttribute('aria-label'), 'Items by place');
});

test('leaf values carry the S24 price marks of the grid: .as-v[data-ps] and .as-pm; rows without ps stay plain text', async () => {
  const ps = (s: string) => PRICE_STATES.indexOf(s as (typeof PRICE_STATES)[number]);
  const leaf = (i: number, s: string | undefined): N => ({ key: `r:1/i:${i}`, label: `Item ${i}`, meta: `${i * 10} · 5 ISK`, ...(s === undefined ? {} : { ps: ps(s) }) });
  const kids = [leaf(1, 'fresh'), leaf(2, 'stale'), leaf(3, 'custom'), leaf(4, 'estimated'), leaf(5, 'pending'), leaf(6, 'missing'), leaf(7, undefined)];
  const c = new FakeClient([{ key: 'r:1', label: 'Sample Region', kids }]);
  c.open.add('r:1');
  const { view } = await make(c);
  const metas = byClass(view.grid, 'as-tmeta');
  const v = (i: number) => byClass(metas[i + 1]!, 'as-v')[0];
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => v(i)?.getAttribute('data-ps')), ['fresh', 'stale', 'custom', 'est', 'pending', 'missing']);
  assert.equal(v(6), undefined, 'no ps: plain text');
  assert.equal(metas[1]!.textContent, '10 · 5 ISK');
  assert.equal(byClass(metas[1]!, 'as-pm').length, 0, 'fresh has no mark');
  assert.equal(byClass(metas[2]!, 'as-pm')[0]!.textContent, 'stale');
  assert.equal(byClass(metas[3]!, 'as-pm')[0]!.textContent, 'custom');
  assert.equal(byClass(metas[4]!, 'as-pm')[0]!.textContent, 'est.');
  assert.equal(byClass(metas[5]!, 'as-pend').length, 1, 'pending shows the placeholder, not the number');
  assert.equal(byClass(metas[7]!, 'as-v').length, 0);
});

test('Expand all and Collapse all call the client and redraw', async () => {
  const c = new FakeClient(sample());
  const { view } = await make(c);
  const [expand, collapse] = byClass(view.bar, 'sm');
  assert.equal(expand!.textContent, 'Expand all');
  expand!.click(); await view.settled();
  assert.deepEqual(c.log, ['expandAll']);
  assert.equal(labels(view).length, 10, 'every folder is open, empty ones too');
  collapse!.click(); await view.settled();
  assert.deepEqual(c.log, ['expandAll', 'collapseAll']);
  assert.deepEqual(labels(view), ['Sample Region', 'Placeholder Reach', 'Example Expanse']);
  assert.equal(view.focusKey, 'r:1');
});

test('clicking a chevron toggles, clicking a cell moves the focus', async () => {
  const c = new FakeClient(sample());
  const { doc, view } = await make(c);
  byClass(view.grid, 'as-chev')[1]!.fire('click'); await view.settled();
  assert.deepEqual(c.log, ['toggle r:2 true']);
  byClass(view.grid, 'as-tcell')[2]!.fire('click');
  assert.equal(view.focusKey, 'r:2/s:2');
  assert.match(active(doc).textContent, /Talvik/);
});

test('a slower old answer does not overwrite a newer one', async () => {
  const c = new FakeClient(sample());
  const { view } = await make(c);
  const slow = c.window.bind(c);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  c.window = async (s, n) => { const p = await slow(s, n); if (c.mode === 'place' && c.log.length === 0) { c.log.push('held'); await gate; return { ...p, rows: [] }; } return p; };
  const first = view.load();
  const second = view.load();
  await second;
  release();
  await first; await view.settled();
  assert.deepEqual(labels(view), ['Sample Region', 'Placeholder Reach', 'Example Expanse']);
});

test('row actions: Show in list on every folder; Try again only on a place without access; Name this place on unknown, named and no-access places', async () => {
  const kids: N[] = [
    { key: 'p:1', label: 'Structure 1 (no access)', kids: [] }, { key: 'p:2', label: 'Unknown place 2', kids: [] },
    { key: 'p:3', label: 'Home citadel (your name)', kids: [] }, { key: 'p:4', label: 'Jita IV', kids: [] }, { key: 'i:5', label: 'Tritanium' },
  ];
  const kind: Record<number, PlaceKind> = { 1: 'no_access', 2: 'unknown', 3: 'named', 4: 'station' };
  const calls: string[] = [];
  const c = new FakeClient(kids);
  const { view } = await make(c, {
    placeKind: (id) => kind[id], onShowInList: (k) => calls.push(`list ${k}`), onTryAgain: (id) => calls.push(`again ${id}`), onNamePlace: (id) => calls.push(`name ${id}`),
  });
  const rows = byClass(view.grid, 'as-row');
  const buttons = rows.map((r) => byClass(r, 'as-ract').flatMap((a) => byClass(a, 'as-btn')).map((b) => b.textContent));
  assert.deepEqual(buttons, [['Show in list', 'Try again', 'Name this place…'], ['Show in list', 'Name this place…'], ['Show in list', 'Name this place…'], ['Show in list'], []]);
  for (const b of byClass(rows[0]!, 'as-btn')) b.click();
  for (const b of byClass(rows[2]!, 'as-btn')) b.click();
  assert.deepEqual(calls, ['list p:1', 'again 1', 'name 1', 'list p:3', 'name 3']);
  assert.deepEqual(byClass(rows[0]!, 'as-btn').map((b) => b.getAttribute('tabindex')), ['-1', '-1', '-1']);
});

test('keys typed in a row action button are left to the button', async () => {
  const c = new FakeClient([{ key: 'p:1', label: 'Structure 1 (no access)', kids: [] }]);
  const { view } = await make(c, { placeKind: () => 'no_access' });
  const btn = byClass(view.grid, 'as-btn')[0]!;
  const e = view.grid.fire('keydown', { key: 'Enter', target: btn });
  await view.settled();
  assert.equal(e.defaultPrevented, false);
  assert.deepEqual(c.log, []);
});

test('a failing client reports through onError and clears the busy mark', async () => {
  const c = new FakeClient(sample());
  const errors: unknown[] = [];
  const { view } = await make(c, { onError: (e) => errors.push(e) });
  c.window = async () => { throw new Error('worker gone'); };
  await view.load(); await view.settled();
  assert.equal(errors.length, 1);
  assert.equal(view.grid.getAttribute('aria-busy'), null);
});

test('resize changes the number of row elements, never above 200', async () => {
  const c = new FakeClient([{ key: 'r:1', label: 'Big', kids: Array.from({ length: 300 }, (_, i) => ({ key: `r:1/i:${i}`, label: `Item ${i}` })) }]);
  c.open.add('r:1');
  const { view } = await make(c, { viewportRows: 10 });
  assert.equal(byClass(view.grid, 'as-row').length, 22);
  view.resize(400); await view.settled();
  assert.equal(byClass(view.grid, 'as-row').length, 200);
  view.resize(5); await view.settled();
  assert.equal(byClass(view.grid, 'as-row').length, 17);
});

// ---- place names ------------------------------------------------------------------------------------------------------------------
test('placename: the "(your name)" suffix is split off a label', () => {
  assert.deepEqual(splitPlaceLabel('Home citadel (your name)'), { name: 'Home citadel', mine: true });
  assert.deepEqual(splitPlaceLabel('Jita IV'), { name: 'Jita IV', mine: false });
  const { doc } = makeDom();
  const parts = placeLabelNodes(doc, 'Home citadel (your name)');
  assert.equal(parts.length, 2);
  assert.equal(parts.map((p: FakeNode) => p.textContent).join(''), 'Home citadel (your name)');
});

function dialog(o: { name?: string; systemText?: string; removable?: boolean } = {}) {
  const { doc, root } = makeDom();
  const host = doc.createElement('div'); root.appendChild(host);
  const opener = doc.createElement('button'); host.appendChild(opener); opener.focus();
  const log: string[] = [];
  const systems = [{ id: 7, name: 'Talvik', region: 'Sample Region' }, { id: 8, name: 'Talvikko', region: 'Placeholder Reach' }];
  const dlg = openPlaceName(doc, {
    host, label: 'Structure 9 (no access)', name: o.name ?? '', systemText: o.systemText ?? '', removable: o.removable,
    suggest: (q) => systems.filter((s) => s.name.toLowerCase().startsWith(q.toLowerCase())),
    resolve: (t) => systems.find((s) => s.name === t)?.id ?? null,
    onSave: (v) => log.push(`save ${JSON.stringify(v)}`), onRemove: () => log.push('remove'), onClose: () => log.push('close'),
  });
  const save = byClass(dlg.root, 'primary')[0]!;
  return { doc, dlg, log, save, opener, host };
}

test('dialog: opens with the focus on Name; an empty name is refused with the error and focus on Name', () => {
  const { doc, dlg, log, save } = dialog();
  assert.equal(doc.activeElement, dlg.nameInput);
  save.click();
  assert.deepEqual(log, []);
  assert.deepEqual(byClass(dlg.root, 'as-err').map((n) => n.textContent), ['Enter a name.']);
  assert.equal(dlg.nameInput.getAttribute('aria-invalid'), 'true');
  assert.equal(dlg.nameInput.getAttribute('aria-describedby'), 'np-e1');
  assert.equal(doc.activeElement, dlg.nameInput);
});

test('dialog: an unknown system is refused; the first field in error gets the focus; the error clears when saving works', () => {
  const { doc, dlg, log, save } = dialog({ name: 'Home', systemText: 'Talvek' });
  save.click();
  assert.deepEqual(log, []);
  assert.deepEqual(byClass(dlg.root, 'as-err').map((n) => n.textContent), ['No system with that name.']);
  assert.equal(doc.activeElement, dlg.systemInput);
  dlg.systemInput.value = 'Talvik';
  save.click();
  assert.deepEqual(log, ['save {"name":"Home","systemId":7}', 'close']);
});

test('dialog: the system is optional; the name is trimmed', () => {
  const { dlg, log, save } = dialog();
  dlg.nameInput.value = '  Home citadel  ';
  save.click();
  assert.deepEqual(log, ['save {"name":"Home citadel","systemId":null}', 'close']);
});

test('dialog: typing a system opens the suggestions; Down and Enter pick one; Esc closes the list first, then the dialog', () => {
  const { doc, dlg, log, host, opener } = dialog({ name: 'Home' });
  dlg.systemInput.focus();
  dlg.systemInput.value = 'Talv';
  dlg.systemInput.fire('input');
  assert.equal(dlg.systemInput.getAttribute('aria-expanded'), 'true');
  const opts = byClass(dlg.root, 'as-opt');
  assert.deepEqual(opts.map((o) => o.textContent), ['TalvikSample Region', 'TalvikkoPlaceholder Reach']);
  assert.equal(dlg.systemInput.getAttribute('aria-activedescendant'), 'np-o1');
  dlg.systemInput.fire('keydown', { key: 'ArrowDown' });
  assert.equal(dlg.systemInput.getAttribute('aria-activedescendant'), 'np-o2');
  dlg.systemInput.fire('keydown', { key: 'Enter' });
  assert.equal(dlg.systemInput.value, 'Talvikko');
  assert.equal(dlg.systemInput.getAttribute('aria-expanded'), 'false');
  assert.equal(byClass(dlg.root, 'as-opt').length, 0);
  assert.deepEqual(log, [], 'Enter in the combobox only picks');
  dlg.systemInput.value = 'Tal'; dlg.systemInput.fire('input');
  dlg.systemInput.fire('keydown', { key: 'Escape' });
  assert.equal(byClass(dlg.root, 'as-opt').length, 0);
  assert.equal(host.contains(dlg.root), true);
  dlg.systemInput.fire('keydown', { key: 'Escape' });
  assert.equal(host.contains(dlg.root), false);
  assert.deepEqual(log, ['close']);
  assert.equal(doc.activeElement, opener, 'the focus goes back to where it was');
});

test('dialog: clicking a suggestion picks it; Remove name only on a named place; Cancel and Close just close', () => {
  const a = dialog({ name: 'Home' });
  a.dlg.systemInput.value = 'Talv'; a.dlg.systemInput.fire('input');
  byClass(a.dlg.root, 'as-opt')[0]!.fire('click');
  assert.equal(a.dlg.systemInput.value, 'Talvik');
  assert.equal(byClass(a.dlg.root, 'danger').length, 0);
  byClass(a.dlg.root, 'as-btn').find((b) => b.textContent === 'Cancel')!.click();
  assert.deepEqual(a.log, ['close']);
  const b = dialog({ name: 'Home', removable: true });
  byClass(b.dlg.root, 'danger')[0]!.click();
  assert.deepEqual(b.log, ['remove', 'close']);
  const c = dialog({ name: 'Home' });
  byClass(c.dlg.root, 'as-ib')[0]!.click();
  assert.deepEqual(c.log, ['close']);
});

test('dialog: Tab stays inside the dialog', () => {
  const { doc, dlg } = dialog({ name: 'Home' });
  const buttons = byClass(dlg.root, 'as-btn');
  const last = buttons.at(-1)!;
  last.focus();
  const e = dlg.root.fire('keydown', { key: 'Tab' });
  assert.equal(e.defaultPrevented, true);
  assert.notEqual(doc.activeElement, last);
  assert.equal(dlg.root.contains(doc.activeElement), true);
});
