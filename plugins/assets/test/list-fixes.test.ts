// Fixes of the list page and its views, on the fakes with the real components (Worker double: test/helpers/fake-worker.ts):
//   Ctrl+C and the details Copy say so when the clipboard refuses (the plugin session refuses all permissions), the details panel follows its item by
//   (holder, itemId) across a swap, a state-message error does not turn the list into the error block, S16 has no Open tree yet, Esc on the Tree tab keeps the
//   focus, the tree follows the density and the window size, place names are cut at the protocol limit.
// Never pass a FakeNode to assert.equal: the checks compare strings, numbers and booleans.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { tooManyBlock } from '../src/pages/list-page.js';
import { readPlaces, readPrices } from '../src/pages/list-feed.js';
import { openPlaceName, MAX_PLACE_NAME } from '../src/view/placename.js';
import { FALLBACK_TEXT as FALLBACK_FROM_CLIENT } from '../src/pages/worker-client.js';
import { FALLBACK_TEXT, LIST_TEXT, NODE_TEXT, PLACE_TEXT, S06, S16, S12, S38 } from '../src/strings.js';
import { classifyRoot } from '../src/logic/places.js';
import { MAX_TEXT } from '../src/worker/protocol.js';
import { describeTotals } from '../src/logic/tree.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS } from './fakes/esi.js';
import { makeDom, byClass, elements, type FakeNode, type FakeDocument } from './fakes/dom.js';
import { characterA } from './fixtures/assets.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { T0, pressStart } from './helpers/rig.js';

/** The Worker double that keeps the messages the page posted. */
class RecWorker extends FakeWorker {
  readonly msgs: Array<Record<string, unknown>> = [];
  override postMessage(m: unknown): void { this.msgs.push(m as Record<string, unknown>); super.postMessage(m); }
}

async function rig(o: { chars?: number; compact?: boolean } = {}) {
  const n = o.chars ?? 1;
  const chars = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: i === 0 ? 'Dask Morrow' : `Char ${i + 1}` }));
  const h = fakeHost({ start: T0, characters: chars, settings: { hourlyDays: 90, syncPaused: false } });
  for (const c of chars) h.esi.account(c.id, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  if (o.compact) (dom.doc as unknown as { documentElement: unknown }).documentElement = { getAttribute: (k: string) => (k === 'data-density' ? 'compact' : null) };
  const workers: RecWorker[] = [];
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new RecWorker(); workers.push(w); return w; } } });
  return { h, dom, app, workers };
}
type Rig = Awaited<ReturnType<typeof rig>>;

const settle = async (h: Rig['h'], ms = 120_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
const polite = (root: FakeNode): string => (byClass(root, 'as-sr').find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();
const grid = (root: FakeNode): FakeNode => byClass(root, 'as-grid')[0]!;
const selectAllAndCopy = (root: FakeNode): void => {
  grid(root).fire('keydown', { key: 'a', ctrlKey: true } as never);
  grid(root).fire('keydown', { key: 'c', ctrlKey: true } as never);
};

/** `navigator` for the length of `fn`: `clipboard` is the stand-in or absent. */
async function withNavigator(clipboard: unknown, fn: () => Promise<void>): Promise<void> {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: clipboard === undefined ? {} : { clipboard }, configurable: true, writable: true });
  try { await fn(); } finally { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete (globalThis as { navigator?: unknown }).navigator; }
}
/** `ResizeObserver` for the length of `fn`: the callbacks the page registered. */
async function withResizeObserver(fn: (fire: (target: FakeNode) => void) => Promise<void>): Promise<void> {
  const watching: Array<{ f: () => void; nodes: unknown[] }> = [];
  const g = globalThis as { ResizeObserver?: unknown };
  const had = g.ResizeObserver;
  g.ResizeObserver = class {
    private readonly w: { f: () => void; nodes: unknown[] };
    constructor(f: () => void) { this.w = { f, nodes: [] }; watching.push(this.w); }
    observe(n: unknown): void { this.w.nodes.push(n); }
    disconnect(): void {}
  };
  // a browser calls the callback of the observers that watch the node whose size changed
  try { await fn((target) => watching.filter((w) => w.nodes.includes(target)).forEach((w) => w.f())); } finally { if (had === undefined) delete g.ResizeObserver; else g.ResizeObserver = had; }
}
/** keydown on `target`, bubbling through its ancestors and then the document like a browser. */
function press(doc: FakeDocument, target: FakeNode, key: string): void {
  let stopped = false;
  const ev = { type: 'keydown', key, target, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
  for (let n: FakeNode | null = target; n && !stopped; n = n.parentNode) for (const f of n.listeners.get('keydown') ?? []) f(ev as never);
  if (!stopped) for (const f of doc.listeners.get('keydown') ?? []) f(ev as never);
}
const searchInput = (root: FakeNode): FakeNode => elements(root).find((e) => e.tagName === 'input' && e.getAttribute('type') === 'search')!;
const treeMessages = (w: RecWorker, type: string): Array<Record<string, unknown>> => w.msgs.filter((m) => m.type === type);

// ---- the fake DOM -----------------------------------------------------------------------------------------------------------------------
test('fake DOM: focus() on a removed element, or inside a removed subtree, does nothing (a real browser does the same)', () => {
  const { doc, root } = makeDom();
  const a = doc.createElement('div'), b = doc.createElement('button'), c = doc.createElement('button');
  root.appendChild(a); a.appendChild(b); root.appendChild(c);
  c.focus();
  a.remove();
  b.focus();
  assert.equal(doc.activeElement, c, 'the focus stays where it was');
  root.appendChild(a);
  b.focus();
  assert.equal(doc.activeElement, b, 'put back, it can be focused again');
});

// ---- 1: copy ----------------------------------------------------------------------------------------------------------------------------
test('Ctrl+C: when the clipboard refuses, the page says so (nothing was copied)', async () => {
  await withNavigator({ writeText: async () => { throw new Error('NotAllowedError'); } }, async () => {
    const { h, dom, app } = await rig();
    await settle(h);
    selectAllAndCopy(dom.root);
    await settle(h, 2000);
    assert.equal(polite(dom.root), LIST_TEXT.copyFailed);
    app.stop();
  });
});

test('Ctrl+C: with no clipboard at all, the page says so', async () => {
  await withNavigator(undefined, async () => {
    const { h, dom, app } = await rig();
    await settle(h);
    selectAllAndCopy(dom.root);
    await settle(h, 2000);
    assert.equal(polite(dom.root), LIST_TEXT.copyFailed);
    app.stop();
  });
});

test('Ctrl+C: a working clipboard still gets the rows and the count is announced', async () => {
  const written: string[] = [];
  await withNavigator({ writeText: async (t: string) => { written.push(t); } }, async () => {
    const { h, dom, app } = await rig();
    await settle(h);
    selectAllAndCopy(dom.root);
    await settle(h, 2000);
    assert.equal(written.length, 1);
    assert.match(elements(dom.root).filter((n) => n.getAttribute('data-x') === 'overlay').map((n) => n.textContent.trim())[0] ?? '', /^Copied \d+ rows\.$/, 'the visible line');
    app.stop();
  });
});

test('details Copy: written to the clipboard and announced; a refusal is announced too', async () => {
  const written: string[] = [];
  await withNavigator({ writeText: async (t: string) => { written.push(t); } }, async () => {
    const { h, dom, app } = await rig();
    await settle(h);
    grid(dom.root).fire('keydown', { key: 'Enter' });
    await settle(h, 2000);
    byClass(dom.root, 'as-actions')[0]!.childNodes.find((b) => b.textContent === S12.actions.copy)!.click();
    await settle(h, 1000);
    assert.equal(written.length, 1);
    assert.ok(written[0]!.startsWith('Type\t'), written[0]);
    assert.equal(polite(dom.root), LIST_TEXT.copiedDetails);
    app.stop();
  });
  await withNavigator({ writeText: async () => { throw new Error('NotAllowedError'); } }, async () => {
    const { h, dom, app } = await rig();
    await settle(h);
    grid(dom.root).fire('keydown', { key: 'Enter' });
    await settle(h, 2000);
    byClass(dom.root, 'as-actions')[0]!.childNodes.find((b) => b.textContent === S12.actions.copy)!.click();
    await settle(h, 1000);
    assert.equal(polite(dom.root), LIST_TEXT.copyDetailsFailed);
    app.stop();
  });
});

// ---- 2a: the open item survives a swap --------------------------------------------------------------------------------------------------
const field = (root: FakeNode, label: string): string => {
  const dl = byClass(root, 'as-dl')[0]!;
  const i = dl.childNodes.findIndex((n) => n.tagName === 'dt' && n.textContent === label);
  return dl.childNodes[i + 1]!.textContent;
};
const swapOf = (h: Rig['h'], owner: number) => {
  const r = h.db.raw.prepare("SELECT subject_id FROM sync_state WHERE kind = 'assets' AND owner_char_id = ?").get(owner) as { subject_id: number };
  return { type: 'swap' as const, job: { ownerCharId: owner, kind: 'assets' as const, subjectId: r.subject_id }, rows: 0 };
};

test('the details panel follows its item (holder, itemId) when a swap reloads a holder and the row indexes move', async () => {
  const { h, dom, app } = await rig({ chars: 2 });
  await settle(h);
  grid(dom.root).fire('keydown', { key: 'Enter' });
  await settle(h, 2000);
  const owner = field(dom.root, 'Owner'), itemId = field(dom.root, 'Item ID'), type = field(dom.root, 'Type');
  // holder 0 reloads: its rows come back after those of holder 1, so every row index moves
  app.engine!.events.emit(swapOf(h, 1));
  await settle(h, 5000);
  assert.equal(byClass(dom.root, 'as-detail').length, 1, 'the panel is still open');
  assert.deepEqual([field(dom.root, 'Owner'), field(dom.root, 'Item ID'), field(dom.root, 'Type')], [owner, itemId, type], 'and still shows the same item');
  app.stop();
});

test('the details panel closes with an announcement when its item is gone after a swap', async () => {
  const { h, dom, app } = await rig({ chars: 2 });
  await settle(h);
  grid(dom.root).fire('keydown', { key: 'Enter' });
  await settle(h, 2000);
  const itemId = Number(field(dom.root, 'Item ID').replace(/,/g, ''));
  h.db.raw.prepare('DELETE FROM asset WHERE item_id = ?').run(itemId);
  app.engine!.events.emit(swapOf(h, 1));
  app.engine!.events.emit(swapOf(h, 2));
  await settle(h, 5000);
  assert.equal(byClass(dom.root, 'as-detail').length, 0, 'the panel closed');
  assert.equal(polite(dom.root), LIST_TEXT.detailGone);
  app.stop();
});

// ---- 7: errors and long names -----------------------------------------------------------------------------------------------------------
test('a gen-0 bad_message (a state message was refused) does not turn the list into the error block', async () => {
  const { h, dom, app, workers } = await rig();
  await settle(h);
  workers[0]!.onmessage?.({ data: { type: 'error', gen: 0, code: 'bad_message' } });
  await settle(h, 1000);
  assert.equal(byClass(dom.root, 'as-grid').length, 1, 'the grid stays');
  assert.equal(elements(dom.root).some((e) => e.textContent === LIST_TEXT.errorTitle), false);
  app.stop();
});

// Hardening: the Worth page counts its own gen; its refused request must not turn the list into the error block when the numbers meet.
test('a bad_message that belongs to the Worth request does not turn the list into the error block, even with the list query gen', async () => {
  const { h, dom, app, workers } = await rig();
  await settle(h);
  for (let g = 0; g <= 40; g++) workers[0]!.onmessage?.({ data: { type: 'error', gen: g, code: 'bad_message', of: 'worth' } });
  await settle(h, 1000);
  assert.equal(byClass(dom.root, 'as-grid').length, 1, 'the grid stays');
  assert.equal(elements(dom.root).some((e) => e.textContent === LIST_TEXT.errorTitle), false);
  app.stop();
});

test('an error that belongs to the load or to the query still shows the error block', async () => {
  const { h, dom, app, workers } = await rig();
  await settle(h);
  workers[0]!.onmessage?.({ data: { type: 'error', gen: 0, code: 'bad_pack' } });
  await settle(h, 1000);
  assert.equal(elements(dom.root).some((e) => e.textContent === LIST_TEXT.errorTitle), true, 'a pack the Worker cannot read: nothing can be listed');
  app.stop();
});

test('a place name longer than the protocol limit is cut: in the dialog (typed or saved) and in the places the page sends', async () => {
  const { doc, root } = makeDom();
  const host = doc.createElement('div'); root.appendChild(host);
  const saved: Array<{ name: string; systemId: number | null }> = [];
  const dlg = openPlaceName(doc, { host, label: 'Structure 9 (no access)', suggest: () => [], resolve: () => null, onSave: (v) => saved.push(v) });
  dlg.nameInput.value = 'x'.repeat(MAX_PLACE_NAME + 500);
  dlg.nameInput.fire('input');
  assert.equal(dlg.nameInput.value.length, MAX_PLACE_NAME, 'cut while typing or pasting');
  dlg.nameInput.value = 'y'.repeat(MAX_PLACE_NAME + 500); // set without an input event
  byClass(dlg.root, 'primary')[0]!.click();
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.name.length, MAX_PLACE_NAME, 'cut on save');
  dlg.systemInput.value = 'z'.repeat(MAX_PLACE_NAME + 500);
  dlg.systemInput.fire('input');
  assert.equal(dlg.systemInput.value.length, MAX_PLACE_NAME);

  const long = 'n'.repeat(9000);
  const rows = (name: string): ((q: { name: string }) => Promise<{ rows: unknown[][] }>) => async (q) => ({
    rows: q.name === 'list.roots' ? [[1, 'other'], [2, 'other']] : q.name === 'list.placeNames' ? [[1, long, null]] : q.name === 'structures.rows' ? [[5, 2, 'ok', name, 30000142, null, 0, 0]] : [],
  });
  const store = { all: rows(long) } as never;
  const packs = { types: { station: () => undefined }, universe: { systemIds: () => [] } } as never;
  const places = await readPlaces(store, packs, [5]);
  const named = places.find((p) => p.id === 1)!, structure = places.find((p) => p.id === 2)!;
  assert.ok(named.label.length <= MAX_TEXT && named.label.endsWith(' (your name)'), 'a named place keeps its suffix');
  assert.equal(structure.label.length, MAX_TEXT, 'a long ESI name is cut');
});

test('review S: a place takes its structure name only from the rows of a listed owner (an `ok` row of a hidden owner labels no listed root)', async () => {
  const HIDDEN = 7, LISTED = 8, SID = 1_035_000_000_001;
  const store = {
    all: async (q: { name: string }) => ({
      rows: q.name === 'list.roots' ? [[SID, 'item']]
        : q.name === 'structures.rows' ? [[HIDDEN, SID, 'ok', 'Hidden Fortizar', 30000142, null, 0, 0], [LISTED, SID, 'forbidden', null, 30000142, null, 0, 0]] : [],
    }),
  } as never;
  const packs = { types: { station: () => undefined }, universe: { systemIds: () => [], system: () => undefined } } as never;
  const [place] = await readPlaces(store, packs, [LISTED]);
  assert.deepEqual({ kind: place!.kind, label: place!.label }, { kind: 'no_access', label: PLACE_TEXT.noAccess(SID) }, 'the listed owner\'s own row: no access');
  const [both] = await readPlaces(store, packs, [HIDDEN, LISTED]);
  assert.equal(both!.label, 'Hidden Fortizar', 'precondition: the row names it while its owner is listed');
});

// ---- 9: S16 -----------------------------------------------------------------------------------------------------------------------------
test('S16 has no Open tree in P1 (the tree cannot load over the cap); Choose characters stays', () => {
  const { doc } = makeDom();
  const root = tooManyBlock(doc, { count: 2_500_000, cap: 2_000_000 });
  const buttons = elements(root).filter((e) => e.tagName === 'button').map((b) => b.textContent);
  assert.deepEqual(buttons, [S16.choose]);
  assert.ok(root.textContent.includes(S16.title));
});

// ---- 12 and 13: the Tree tab ------------------------------------------------------------------------------------------------------------
test('Esc in the search box on the Tree tab puts the focus on the tree, not on a grid that is not in the page', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  const input = searchInput(dom.root);
  input.focus();
  press(dom.doc, input, 'Escape');
  const at = dom.doc.activeElement;
  assert.ok(at, 'something has the focus');
  const tree = byClass(dom.root, 'as-tree')[0]!;
  assert.equal(tree.contains(at), true, 'inside the tree');
  assert.equal(at.getAttribute('tabindex'), '0', 'on its tab stop');
  app.stop();
});

test('Tree tab: the number of rows asked follows the row height (28 px, 22 px compact)', async () => {
  for (const [compact, per] of [[false, 28], [true, 22]] as const) {
    const { h, dom, app, workers } = await rig({ compact });
    await settle(h);
    byClass(dom.root, 'as-main')[0]!.clientHeight = 700;
    byClass(dom.root, 'as-tab')[1]!.click();
    await settle(h, 2000);
    const last = treeMessages(workers[0]!, 'tree-window').at(-1)!;
    assert.equal(last.count, Math.min(80, Math.floor((700 - 70) / per) + 12), compact ? 'compact' : 'comfortable');
    app.stop();
  }
});

test('Tree tab (r3, L3): below 480 px the window covers the panel with the SHORTEST row (a 40 px leaf), 78 px folder rows being the tallest; from 480 px it is rows of 28 px or 22 px as before', async () => {
  for (const [width, compact, count] of [[360, false, Math.ceil((700 - 70) / 40) + 12], [360, true, Math.ceil((700 - 70) / 40) + 12], [479, false, Math.ceil((700 - 70) / 40) + 12], [480, false, Math.floor((700 - 70) / 28) + 12], [480, true, Math.floor((700 - 70) / 22) + 12]] as const) {
    const { h, dom, app, workers } = await rig({ compact });
    await settle(h);
    byClass(dom.root, 'as')[0]!.clientWidth = width;
    byClass(dom.root, 'as-main')[0]!.clientHeight = 700;
    byClass(dom.root, 'as-tab')[1]!.click();
    await settle(h, 2000);
    const last = treeMessages(workers[0]!, 'tree-window').at(-1)!;
    assert.equal(last.count, count, `${width} px${compact ? ' compact' : ''}`);
    app.stop();
  }
});

test('Tree tab (r4 L3): at any panel height the rows asked, at the shortest row of the width, are as tall as the panel: no blank band below the last row (360 x 1400, 360 x 2400, 1280 tall, compact, 4K)', async () => {
  // [width, compact, panel height, shortest row px]: below 480 px a leaf row is 40 px whatever the density
  for (const [width, compact, height, min] of [[360, false, 1400, 40], [360, true, 2400, 40], [420, false, 1300, 40], [1280, false, 1300, 28], [1280, true, 1300, 22], [1280, false, 2400, 28], [1280, true, 2160, 22]] as const) {
    const { h, dom, app, workers } = await rig({ compact });
    await settle(h);
    byClass(dom.root, 'as')[0]!.clientWidth = width;
    byClass(dom.root, 'as-main')[0]!.clientHeight = height;
    byClass(dom.root, 'as-tab')[1]!.click();
    await settle(h, 2000);
    const last = treeMessages(workers[0]!, 'tree-window').at(-1)!;
    assert.ok(Number(last.count) * min >= height - 70, `${width} x ${height}${compact ? ' compact' : ''}: ${last.count} rows of ${min} px cover ${height - 70} px`);
    app.stop();
  }
});

test('Tree tab (r3): below 480 px a view bar that wraps onto a second line (70 px) takes its extra 36 px off the rows (720 px: 28 rows with it, 29 without)', async () => {
  const { h, dom, app, workers } = await rig();
  await settle(h);
  byClass(dom.root, 'as')[0]!.clientWidth = 360;
  byClass(dom.root, 'as-main')[0]!.clientHeight = 720;
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  byClass(dom.root, 'as-fixed')[0]!.offsetHeight = 70; // the bar is mounted with the tab: measured on the next fit
  byClass(dom.root, 'as-tab')[0]!.click(); await settle(h, 500);
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  assert.equal(treeMessages(workers[0]!, 'tree-window').at(-1)!.count, Math.ceil((720 - 70 - 36) / 40) + 12);
  app.stop();
});

test('Tree tab (r3 M1): at 1280 px the one-line view bar (37 px) is part of the 70 px already: a 714 px panel asks for floor((714 - 70) / 28) + 12 rows', async () => {
  const { h, dom, app, workers } = await rig();
  await settle(h);
  byClass(dom.root, 'as')[0]!.clientWidth = 1280;
  byClass(dom.root, 'as-main')[0]!.clientHeight = 714;
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  byClass(dom.root, 'as-fixed')[0]!.offsetHeight = 37;
  byClass(dom.root, 'as-tab')[0]!.click(); await settle(h, 500);
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  assert.equal(treeMessages(workers[0]!, 'tree-window').at(-1)!.count, Math.floor((714 - 70) / 28) + 12);
  app.stop();
});

test('Tree tab: a window resize asks for the rows that fit now', async () => {
  await withResizeObserver(async (fire) => {
    const { h, dom, app, workers } = await rig();
    await settle(h);
    const main = byClass(dom.root, 'as-main')[0]!;
    main.clientHeight = 700;
    byClass(dom.root, 'as-tab')[1]!.click();
    await settle(h, 2000);
    const before = treeMessages(workers[0]!, 'tree-window').length;
    main.clientHeight = 1000;
    fire(main);
    await settle(h, 2000);
    const w = treeMessages(workers[0]!, 'tree-window');
    assert.ok(w.length > before, 'the tree asked again');
    assert.equal(w.at(-1)!.count, Math.floor((1000 - 70) / 28) + 12);
    app.stop();
  });
});

// ---- 10: the en dash on the tree rows ---------------------------------------------------------------------------------------------------
test('every missing value in the tree is the board en dash, never an em dash', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  const expand = byClass(dom.root, 'as-btn').find((b) => b.textContent === 'Expand all')!;
  expand.click();
  await settle(h, 2000);
  const text = byClass(dom.root, 'as-tmeta').map((n) => n.textContent).join('\n');
  assert.ok(text.length > 0);
  assert.equal(text.includes('—'), false, 'no em dash');
  app.stop();
});

// ---- 19: strings ------------------------------------------------------------------------------------------------------------------------
test('the texts that lived outside strings.ts are there, byte for byte, and the old homes use them', () => {
  assert.equal(LIST_TEXT.errorTitle, 'Could not read your items');
  assert.equal(LIST_TEXT.copied(1), 'Copied 1 row.');
  assert.equal(LIST_TEXT.tooManyToCopy, 'Too many rows to copy. Export them as CSV.');
  assert.equal(FALLBACK_TEXT, 'Lists respond slower here: filtering runs on the page.');
  assert.equal(FALLBACK_FROM_CLIENT, FALLBACK_TEXT);
  assert.equal(PLACE_TEXT.inSpace, 'In space');
  assert.equal(PLACE_TEXT.noAccess(7), 'Unknown structure \u00b7 #0007');
  assert.equal(NODE_TEXT.owner(3), 'Owner 3');
  assert.equal(NODE_TEXT.flag(4), 'Flag 4');
  assert.equal(NODE_TEXT.unknownType(5), 'Unknown type 5');
  assert.equal(NODE_TEXT.dataFrom('14:20'), 'data from 14:20');
  assert.equal(NODE_TEXT.withoutPrice('3'), '3 without a price');
  const ctx = { stations: new Map(), systems: new Set([9]), structures: new Map([[7, { state: 'forbidden' as const, name: null, systemId: null }]]), placeNames: new Map() };
  assert.equal(classifyRoot({ id: 9, rootType: 'solar_system' }, ctx).label, PLACE_TEXT.inSpace);
  assert.equal(classifyRoot({ id: 7, rootType: 'other' }, ctx).label, PLACE_TEXT.noAccess(7));
  assert.equal(classifyRoot({ id: 8, rootType: 'other' }, ctx).label, S06.cell.unknownPlace(8));
  assert.equal(describeTotals({ items: 4, value: 10, unpriced: 3, volume: 0 }, false).title, NODE_TEXT.withoutPrice('3'));
});

// ---- the whole price book and every place name pass the real engine's page limit; a removed character leaves the list --------------------
test('the price book (15 000 rows) and the place names (12 000 rows) are read whole on the real engine', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }] });
  const store = await openStore(h.db);
  const addPrice = h.db.raw.prepare('INSERT INTO price VALUES (?, ?, ?)');
  const addName = h.db.raw.prepare('INSERT INTO place_name VALUES (?, ?, NULL, 1)');
  h.db.raw.exec('BEGIN');
  for (let i = 1; i <= 15_000; i++) addPrice.run(i, i, i + 0.5);
  for (let i = 1; i <= 12_000; i++) addName.run(1_000_000 + i, `Place ${i}`);
  h.db.raw.exec('COMMIT');
  const feed = await readPrices(store, 6);
  assert.equal(feed.msg.typeIds.length, 15_000);
  assert.equal(feed.msg.typeIds[14_999], 15_000);
  const roots = Array.from({ length: 12_000 }, (_, i) => [1_000_001 + i, 'other']);
  const real = store.all.bind(store);
  const viaStore = { all: (q: Parameters<typeof real>[0]) => (q.name === 'list.roots' ? Promise.resolve({ columns: [], rows: roots, more: false, cursor: null }) : real(q)) } as never;
  const packs = { types: { station: () => undefined }, universe: { systemIds: () => [] } } as never;
  const places = await readPlaces(viaStore, packs, [1]);
  assert.equal(places.length, 12_000);
  assert.ok(places.every((p) => p.label.endsWith(' (your name)')), 'every root found its stored name');
});

test('a character removed from the host leaves the list and the Worker at once; the others stay and the open panel of a dropped item closes', async () => {
  const { h, dom, app, workers } = await rig({ chars: 2 });
  await settle(h);
  const total = (): number => Number(/^([\d,]+) items$/.exec(byClass(dom.root, 'as-count')[0]?.textContent ?? '')?.[1]?.replace(/,/g, ''));
  const before = total();
  assert.ok(before > 0);
  grid(dom.root).fire('keydown', { key: 'Enter' });
  await settle(h, 2000);
  const owner = field(dom.root, 'Owner');
  const gone = owner === 'Dask Morrow' ? 1 : 2;
  const rest = owner === 'Dask Morrow' ? [{ id: 2, name: 'Char 2' }] : [{ id: 1, name: 'Dask Morrow' }];
  const drops = (): number => treeMessages(workers[0]!, 'holder-drop').length;
  const dropsBefore = drops();
  h.characters.set(rest);
  await app.engine!.events.emit({ type: 'characters-check' } as never);
  await settle(h, 5000);
  assert.ok(drops() > dropsBefore, 'the Worker was told to drop the holder');
  assert.equal(total(), before / 2, `the rows of character ${gone} left the list`);
  assert.equal(byClass(dom.root, 'as-detail').length, 0, 'the panel of the dropped item closed');
  assert.equal(polite(dom.root), LIST_TEXT.detailGone);
  app.stop();
});

test('Ctrl+C on rows whose owner needs attention copies the owner name the cell shows, without the mark or the hidden text', async () => {
  const written: string[] = [];
  await withNavigator({ writeText: async (t: string) => { written.push(t); } }, async () => {
    const { h, dom, app } = await rig();
    await settle(h);
    // the owner gets a lost-token row; the next asset swap (a changed list) refreshes the holders, as the page does on any swap
    h.db.raw.prepare("UPDATE sync_state SET state = 'reauth' WHERE owner_char_id = 1 AND kind = 'structures'").run();
    h.esi.mutate(1, (rows) => { rows.pop(); });
    await settle(h, 2 * 3_600_000);
    const marks = byClass(dom.root, 'as-attn');
    assert.ok(marks.length > 0, 'the grid shows the attention mark on the owner cell');
    const cell = marks[0]!.parentNode!;
    const shown = cell.childNodes.filter((n) => n !== marks[0] && !(n.getAttribute?.('class') ?? '').includes('as-sr')).map((n) => n.textContent).join('');
    assert.equal(shown, 'Dask Morrow', 'the cell text is the owner name');
    assert.ok((cell.getAttribute('title') ?? byClass(cell, 'as-sr')[0]?.textContent ?? '').length > 0, 'the cell carries the needs-attention note');
    selectAllAndCopy(dom.root);
    await settle(h, 2000);
    assert.equal(written.length, 1);
    const owners = new Set(written[0]!.split('\n').map((l) => l.split('\t')).filter((c) => c.some((x) => x === shown)).map((c) => c.find((x) => x === shown)!));
    assert.deepEqual([...owners], [shown], 'the copied owner cell is the same name');
    assert.ok(!written[0]!.includes(S38.ownerMark + 'Dask') && !written[0]!.includes('needs re-authorising'), 'no mark and no hidden text in the copy');
    app.stop();
  });
});

test('D8: a price book that lands while the list is still mounting reaches the Worker (Worth was stuck on "Waiting for prices")', async () => {
  const chars = [{ id: 1, name: 'Dask Morrow' }];
  const h = fakeHost({ start: T0, characters: chars, settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  // The price call waits until mount() has read the price book (it reads the places next), so the book lands inside the mount window.
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const realGet = h.esi.get.bind(h.esi);
  h.esi.get = async (p: Parameters<typeof realGet>[0]) => { if (p.path === '/markets/prices') await gate; return realGet(p); };
  const realQuery = h.db.query.bind(h.db);
  let released = false;
  let priceRunEnded = false;
  h.db.query = async (p: Parameters<typeof realQuery>[0]) => {
    if (!released && p.sql.includes('SELECT DISTINCT root_id')) { released = true; release(); for (let i = 0; i < 20 && !priceRunEnded; i++) await h.clock.advance(1000); }
    return realQuery(p);
  };
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const workers: RecWorker[] = [];
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new RecWorker(); workers.push(w); return w; } } });
  app.engine?.events.on((e) => { if (e.type === 'run-end' && e.job.kind === 'prices') priceRunEnded = true; });
  await settle(h, 30_000);
  const priceMsgs = workers.flatMap((w) => w.msgs).filter((m) => m.type === 'prices');
  assert.ok(priceMsgs.length > 0, 'the Worker was sent a prices message');
  assert.notEqual(priceMsgs[priceMsgs.length - 1]!.fetchedAt, null, 'the last prices message carries the book, not "no book yet"');
  app.stop();
});

test('D7: typing in the search box on the Tree tab narrows the tree (the Worker is told, the window is asked again); clearing brings it back', async () => {
  const { h, dom, app, workers } = await rig();
  await settle(h);
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  const input = searchInput(dom.root);
  const windowsBefore = treeMessages(workers[0]!, 'tree-window').length;
  input.value = 'tritanium';
  input.fire('input', {} as never);
  await settle(h, 2000);
  const sent = workers[0]!.msgs.filter((m) => m.type === 'tree-search');
  assert.deepEqual(sent.map((m) => m.text), ['tritanium']);
  assert.ok(treeMessages(workers[0]!, 'tree-window').length > windowsBefore, 'the tree window was asked again');
  input.value = '';
  input.fire('input', {} as never);
  await settle(h, 2000);
  assert.deepEqual(workers[0]!.msgs.filter((m) => m.type === 'tree-search').map((m) => m.text), ['tritanium', '']);
  app.stop();
});

test('legal: the shell, the first-run intro and the no-characters page each end with the Fenris footer (legal board LG-1, LG-5, LG-6)', async () => {
  // the assertive live region (visually hidden, added on first use) may follow the footer
  const lastClass = (root: FakeNode): string | null => { const page = root.childNodes[0]!; const kids = page.childNodes.filter((n) => n.getAttribute('class') !== 'as-sr'); return kids[kids.length - 1]!.getAttribute('class'); };
  const { h, dom, app } = await rig();
  await settle(h);
  assert.equal(lastClass(dom.root), 'as-legal', 'the shell');
  assert.equal(byClass(dom.root, 'as-legal')[0]!.textContent, 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.');
  app.stop();
  const bare = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  await openStore(bare.db);
  const d2 = makeDom();
  const a2 = await boot(bare, d2.doc, d2.root);
  assert.equal(a2.screen(), 'intro');
  assert.equal(lastClass(d2.root), 'as-legal', 'the intro');
  a2.stop();
  const none = fakeHost({ start: T0, characters: [], settings: { hourlyDays: 90, syncPaused: false } });
  await openStore(none.db);
  const d3 = makeDom();
  const a3 = await boot(none, d3.doc, d3.root);
  assert.equal(a3.screen(), 'no-characters');
  assert.equal(lastClass(d3.root), 'as-legal', 'no characters');
  a3.stop();
});
