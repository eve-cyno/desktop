// The scope of each tab. The mask narrows the list, the tree and worth; a scope's owner refs go with a removed
// character; a scope that lost every character falls back to All once, with its line on the status line. The menu and the chooser against the board are
// design-scope.test.ts; this file proves the state (scope-state.ts), the store side (store/ownerref.ts), the Worker side (protocol, engine, tree) and the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOADED_VIEWS, SCOPE_VIEWS, isScopeView, maskOf, parseScopeValue, resolveScope, scopeLabel, scopeValue, type ScopeWorld,
} from '../src/pages/scope-state.js';
import {
  deleteScopeStatements, listSavedScopes, refsOf, saveScopeStatements, savedScopeRef, savedScopeRefs, scopeTabRef, tabScopeStatements, uiValues,
} from '../src/store/ownerref.js';
import { refRows } from '../src/logic/ownerref.js';
import { openStore } from '../src/store/store.js';
import { parseMessage, type HolderChunkMsg, type Msg, type TreeRowsMsg, type WorkerMsg } from '../src/worker/protocol.js';
import { ListEngine } from '../src/worker/engine.js';
import { createQueryRunner, createTreeRunner } from '../src/worker/runners.js';
import { boot, type App } from '../src/pages/main.js';
import type { HolderInfo } from '../src/pages/list-feed.js';
import { CHECK_INTERVAL_MS } from '../src/sync/characters.js';
import { Q20_KEY } from '../src/sync/q20.js';
import { S20 } from '../src/strings.js';
import { FakeDb } from './fakes/db.js';
import { byClass, elements, makeDom, type FakeNode } from './fakes/dom.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { loadBoard, framesOf, findAll, shapeOfBoard, shapeOfFake, diffShapes } from './helpers/boards.js';
import { generate, type AssetRow } from './fixtures/assets.js';
import { typesPackBytes, universePackBytes } from './fixtures/packs.js';
import {
  A, B, MIN, NAMES, T_START, advance, listTotal, localSnapshot, ownedLeft, rowsOf, scanCells, seedLocal, syncedWorld, type Synced,
} from './helpers/removal-world.js';

// ---- pure ------------------------------------------------------------------------------------------------------------------------
const CH = [{ id: 1, name: 'Aster' }, { id: 2, name: 'Brennik' }, { id: 3, name: 'Corva' }];
const world = (over: Partial<ScopeWorld> = {}): ScopeWorld => ({
  chars: CH, groups: [{ id: 'g1', name: 'Miners', characterIds: [3, 1, 99] }], saved: [{ id: 4, name: 'Industry', ids: [2, 3], n: 2 }], tab: { ids: [3, 2], n: 2 }, ...over,
});

test('stored value: all, group:<id>, saved:<id>, custom round-trip; anything else (a character id, a bad group id, saved:0) reads as All', () => {
  for (const v of ['all', 'group:g-1.x', 'saved:12', 'custom']) assert.equal(scopeValue(parseScopeValue(v)), v);
  for (const v of [undefined, '', '9001', 'char:9001', 'group:', 'group:a b', `group:${'x'.repeat(65)}`, 'saved:0', 'saved:-1', 'saved:x']) {
    assert.deepEqual(parseScopeValue(v), { kind: 'all' }, String(v));
  }
});

test('resolve: members are the listed ones in the host order; labels and the checked item follow S20; a gone group or saved scope reads All silently', () => {
  const g = resolveScope({ kind: 'group', id: 'g1' }, world());
  assert.deepEqual([g.members, g.label, g.checked, g.fallback], [[1, 3], 'Group: Miners', 'group:g1', null]);
  const s = resolveScope({ kind: 'saved', id: 4 }, world());
  assert.deepEqual([s.members, s.label, s.checked], [[2, 3], 'Industry', 'saved:4']);
  const c = resolveScope({ kind: 'custom' }, world());
  assert.deepEqual([c.members, c.label, c.checked], [[2, 3], '2 characters', null]);
  const one = resolveScope({ kind: 'custom' }, world({ tab: { ids: [3], n: 1 } }));
  assert.deepEqual([one.members, one.label, one.checked], [[3], 'Corva', 'char:3']);
  for (const st of [{ kind: 'group', id: 'gone' }, { kind: 'saved', id: 77 }] as const) {
    assert.deepEqual(resolveScope(st, world()), { stored: { kind: 'all' }, members: null, label: 'All characters', checked: 'all', fallback: null });
  }
  const emptyGroup = resolveScope({ kind: 'group', id: 'g1' }, world({ groups: [{ id: 'g1', name: 'Miners', characterIds: [99] }] }));
  assert.equal(emptyGroup.fallback, null, 'a group is the host\'s: no line when it has nobody listed');
  assert.equal(emptyGroup.members, null);
  assert.equal(scopeLabel({ kind: 'custom', names: ['a', 'b', 'c'] }), '3 characters');
});

test('resolve: a saved or custom scope with no character left falls back to All with the S20 line', () => {
  const s = resolveScope({ kind: 'saved', id: 4 }, world({ chars: [CH[0]!] }));
  assert.deepEqual([s.stored, s.members, s.label, s.fallback], [{ kind: 'all' }, null, 'All characters', S20.fallback('Industry')]);
  assert.equal(s.fallback, 'The scope "Industry" has no characters left; showing all characters.');
  const c = resolveScope({ kind: 'custom' }, world({ chars: [CH[0]!], tab: { ids: [3, 2], n: 2 } }));
  assert.equal(c.fallback, 'The scope "2 characters" has no characters left; showing all characters.');
});

test('mask: the holder indexes of the members\' holders, ascending; null for All', () => {
  const h = (idx: number, owner: number): HolderInfo => ({ idx, ownerId: owner, name: '', attention: false, dataAsOf: null, ownerCharId: owner, holderId: owner, nextDueAt: 0 });
  const holders = [h(4, 2), h(0, 1), h(2, 3), h(3, 1)];
  assert.deepEqual(maskOf([1, 3], holders), [0, 2, 3]);
  assert.deepEqual(maskOf([], holders), []);
  assert.equal(maskOf(null, holders), null);
});

// ---- the store: only `scope:` refs of the named kind are read, replaced or deleted ---------------------------------------------------
const OTHERS: [number, string][] = [
  [1, 'filter:saved:3'], [2, 'filter:saved:3#1'], [1, 'filter:live:items'], [1, 'q20:c1'], [2, 'q20:c2'], [1, 'scope:tab:tree'], [2, 'scope:saved:30'], [1, 'scope:tab:itemsx'],
];
async function storeWorld() {
  const db = new FakeDb();
  const store = await openStore(db);
  const ins = db.raw.prepare("INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?, ?, 'char', ?)");
  for (const [id, ref] of OTHERS) ins.run(id, ref, id);
  const others = (): string => JSON.stringify(db.raw.prepare(
    `SELECT * FROM owner_ref WHERE ref IN (${OTHERS.map(() => '?').join(',')}) ORDER BY ref, owner_char_id`).all(...OTHERS.map((o) => o[1])));
  const before = others();
  assert.equal((JSON.parse(before) as unknown[]).length, OTHERS.length);
  return { db, store, others, before };
}

test('store: tab and saved scope writes touch their own ref only; filter:, q20: and the other scope rows survive every operation', async () => {
  const { store, others, before } = await storeWorld();
  await store.write('t', tabScopeStatements('items', 'custom', refRows(scopeTabRef('items'), [2, 1])));
  assert.deepEqual((await refsOf(store, scopeTabRef('items'))).map((r) => r.holderId), [1, 2]);
  assert.equal(others(), before);
  await store.write('t', saveScopeStatements(3, 'Pair', refRows(savedScopeRef(3), [1, 2]), 5));
  assert.equal(others(), before);
  assert.deepEqual((await savedScopeRefs(store)).filter((r) => r.ref === 'scope:saved:3').map((r) => r.holderId), [1, 2]);
  assert.deepEqual((await listSavedScopes(store)).map((s) => s.name), ['Pair']);
  const ui = await uiValues(store, ['scope:items', 'scope-n:tab:items', 'scope-n:saved:3']);
  assert.deepEqual([...ui].sort(), [['scope-n:saved:3', '2'], ['scope-n:tab:items', '2'], ['scope:items', 'custom']]);
  await store.write('t', saveScopeStatements(3, 'Pair', refRows(savedScopeRef(3), [2]), 6));
  assert.deepEqual((await refsOf(store, savedScopeRef(3))).map((r) => r.holderId), [2], 'saving over replaces the members');
  await store.write('t', deleteScopeStatements(3));
  await store.write('t', tabScopeStatements('items', 'all', []));
  assert.deepEqual(await refsOf(store, scopeTabRef('items')), []);
  assert.deepEqual(await refsOf(store, savedScopeRef(3)), []);
  assert.deepEqual(await listSavedScopes(store), []);
  assert.deepEqual([...await uiValues(store, ['scope:items', 'scope-n:tab:items', 'scope-n:saved:3'])], [['scope:items', 'all']]);
  assert.equal(others(), before, 'filter:, q20: and other scope rows are untouched');
  assert.throws(() => tabScopeStatements('it%', 'custom', []), /not a filter or scope ref/);
});

// ---- the Worker -----------------------------------------------------------------------------------------------------------------
test('protocol: a scope message names items or tree and a mask of distinct holder indexes, or null', () => {
  assert.deepEqual(parseMessage({ type: 'scope', view: 'items', mask: [0, 2] }), { type: 'scope', view: 'items', mask: [0, 2] });
  assert.deepEqual(parseMessage({ type: 'scope', view: 'tree', mask: null }), { type: 'scope', view: 'tree', mask: null });
  for (const bad of [{ view: 'worth', mask: [] }, { view: 'items', mask: [1, 1] }, { view: 'items', mask: [-1] }, { view: 'items', mask: [1.5] },
    { view: 'items', mask: [70000] }, { view: 'items', mask: 'x' }, { view: 'items' }]) {
    assert.equal(parseMessage({ type: 'scope', ...bad }), null, JSON.stringify(bad));
  }
});

const NOW = 1_800_000_000_000;
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
function chunk(holder: number, rows: AssetRow[]): HolderChunkMsg {
  const sorted = [...rows].sort((a, b) => a.item_id - b.item_id);
  const by = new Map(sorted.map((r) => [r.item_id, r]));
  const info = sorted.map((r) => {
    let cur = r, depth = 0;
    for (let up = by.get(cur.location_id); up && depth < 18; up = by.get(cur.location_id)) { cur = up; depth++; }
    return { root: cur.location_id, depth };
  });
  const n = sorted.length;
  return {
    type: 'holder-chunk', gen: 1, holder, itemId: Float64Array.from(sorted, (r) => r.item_id), typeId: Int32Array.from(sorted, (r) => r.type_id),
    quantity: Float64Array.from(sorted, (r) => r.quantity), locationId: Float64Array.from(sorted, (r) => r.location_id), rootId: Float64Array.from(info, (x) => x.root),
    rootType: new Uint8Array(n), flag: new Uint16Array(n), flagNames: holder === 0 ? ['Hangar'] : [], bits: new Uint8Array(n), depth: Uint8Array.from(info, (x) => x.depth), names: [],
  };
}
function engine(): { e: ListEngine; a: AssetRow[]; b: AssetRow[]; run(m: Msg): WorkerMsg[] } {
  const e = new ListEngine(createQueryRunner(), createTreeRunner());
  const a = generate(120, 1), b = generate(80, 2);
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW }, { idx: 1, ownerId: 9002, name: 'Beta', attention: false, dataAsOf: NOW }] });
  e.run({ type: 'load-begin', gen: 1, total: a.length + b.length });
  e.run(chunk(0, a)); e.run(chunk(1, b));
  e.run({ type: 'load-end', gen: 1 });
  return { e, a, b, run: (m) => e.run(m) };
}
const result = (r: WorkerMsg[]) => r.find((x) => x.type === 'result') as Extract<WorkerMsg, { type: 'result' }>;
const tops = (r: WorkerMsg[]): string[] => (r.find((x) => x.type === 'tree-rows') as TreeRowsMsg).rows.filter((x) => x.level === 1).map((x) => x.label);

test('engine: the Items mask narrows the result and its total; the Tree mask narrows the top level; each view keeps its own', () => {
  const k = engine();
  let gen = 10;
  const query = (search?: string) => result(k.run({ type: 'query', gen: ++gen, sort: [{ col: 'name', dir: 'asc' }], ...(search ? { search } : {}) }));
  assert.deepEqual([query().count, query().total], [200, 200]);
  assert.deepEqual(k.run({ type: 'scope', view: 'items', mask: [1] }), []);
  assert.deepEqual([query().count, query().total], [80, 80]);
  const rows = (k.run({ type: 'window', gen, start: 0, count: 200, cols: ['name'] }).find((x) => x.type === 'rows') as Extract<WorkerMsg, { type: 'rows' }>).rows;
  assert.equal(rows.length, 80);
  const bIds = new Set(k.b.map((r) => r.item_id));
  assert.ok(rows.every((r) => bIds.has(r.itemId)), 'only rows of holder 1');
  const narrowed = query('a');
  assert.equal(narrowed.total, 80, 'a search narrows inside the scope; the total is the scope\'s');
  assert.ok(narrowed.count <= 80);
  k.run({ type: 'tree-mode', gen: ++gen, mode: 'owner' });
  assert.deepEqual(tops(k.run({ type: 'tree-window', gen: ++gen, start: 0, count: 80 })), ['Alpha', 'Beta'], 'the Items scope leaves the tree');
  k.run({ type: 'scope', view: 'tree', mask: [0] });
  assert.deepEqual(tops(k.run({ type: 'tree-window', gen: ++gen, start: 0, count: 80 })), ['Alpha']);
  k.run({ type: 'scope', view: 'tree', mask: [] });
  assert.deepEqual(tops(k.run({ type: 'tree-window', gen: ++gen, start: 0, count: 80 })), []);
  k.run({ type: 'scope', view: 'tree', mask: null });
  assert.deepEqual(tops(k.run({ type: 'tree-window', gen: ++gen, start: 0, count: 80 })), ['Alpha', 'Beta']);
  assert.equal(query().total, 80, 'the Tree scope leaves the list');
  k.run({ type: 'scope', view: 'items', mask: null });
  assert.equal(query().total, 200);
});

// ---- the page ---------------------------------------------------------------------------------------------------------------------
/** A Worker double that keeps the scope and worth messages the page posts. */
class RecWorker extends FakeWorker {
  readonly sent: { type: string; view?: string; mask?: number[] | null }[] = [];
  /** The gen of the last query the page posted. */
  lastQuery = 0;
  override postMessage(m: unknown): void {
    const x = m as { type: string; view?: string; mask?: number[] | null; gen?: number };
    if (x.type === 'scope' || x.type === 'worth') this.sent.push({ type: x.type, view: x.view, mask: x.mask === null ? null : x.mask ? [...x.mask] : undefined });
    if (x.type === 'query') this.lastQuery = x.gen!;
    super.postMessage(m);
  }
  /** The last mask posted for `view` (`scope` messages for items and tree, `worth` for worth). */
  mask(view: 'items' | 'tree' | 'worth'): number[] | null | undefined {
    return (view === 'worth' ? this.sent.filter((m) => m.type === 'worth') : this.sent.filter((m) => m.type === 'scope' && m.view === view)).at(-1)?.mask;
  }
}
/** The item ids of the first `count` rows of the page's last query, asked of the Worker the way the grid asks (a `window` of that gen). */
async function windowIds(s: Synced, w: RecWorker, count = 80): Promise<number[]> {
  const got: { rows: { itemId: number }[] }[] = [];
  const orig = w.onmessage!;
  const gen = w.lastQuery;
  w.onmessage = (e) => { const m = e.data as { type: string; gen: number; rows: { itemId: number }[] }; if (m.type === 'rows' && m.gen === gen) got.push(m); orig(e); };
  try {
    w.postMessage({ type: 'window', gen, start: 0, count, cols: ['name'] });
    await advance(s.h, 100);
  } finally { w.onmessage = orig; }
  assert.equal(got.length, 1, 'the Worker answers the window');
  return got[0]!.rows.map((r) => r.itemId);
}
async function reboot(s: Synced): Promise<{ app: App; root: FakeNode; workers: RecWorker[] }> {
  s.app.stop();
  const dom = makeDom();
  const workers: RecWorker[] = [];
  const app = await boot(s.h, dom.doc, dom.root, { list: { createWorker: () => { const w = new RecWorker(); workers.push(w); return w; } } });
  s.app = app; s.dom = dom;
  await advance(s.h, 30_000);
  return { app, root: dom.root, workers };
}
const scopeBtn = (root: FakeNode): FakeNode => byClass(root, 'as-scope')[0]!;
const scopeMenu = (root: FakeNode): FakeNode | undefined => elements(root).find((e) => e.getAttribute('id') === 'sc-menu');
async function openMenu(s: Synced, root: FakeNode): Promise<FakeNode> {
  scopeBtn(root).click();
  await advance(s.h, 2000);
  const m = scopeMenu(root);
  assert.ok(m, 'the scope menu is open');
  return m;
}
async function pick(s: Synced, root: FakeNode, text: string): Promise<void> {
  const item = byClass(await openMenu(s, root), 'as-mi').find((b) => b.textContent.startsWith(text));
  assert.ok(item, `the menu has "${text}"`);
  item.click();
  await advance(s.h, 5000);
}
const tab = async (s: Synced, root: FakeNode, i: number): Promise<void> => { byClass(root, 'as-tab')[i]!.click(); await advance(s.h, 3000); };
const treeTops = (root: FakeNode): string[] => byClass(root, 'as-row').filter((r) => r.getAttribute('aria-level') === '1').map((r) => byClass(r, 'as-tname')[0]?.textContent ?? '');
const ui = (s: Synced): Record<string, string> => Object.fromEntries(rowsOf(s.h, 'ui_state').map((r) => [String(r.key), String(r.value)]));
const scopeRefs = (s: Synced): string[] => rowsOf(s.h, 'owner_ref', "WHERE ref LIKE 'scope:%' ORDER BY ref, owner_char_id").map((r) => `${r.ref}=${r.owner_char_id}`);
const keptRefs = (s: Synced): string => JSON.stringify(rowsOf(s.h, 'owner_ref', "WHERE ref NOT LIKE 'scope:%' ORDER BY ref, owner_char_id"));

test('page: each tab keeps its scope; the mask narrows the list, the tree and worth; no character id in ui_state; filter: and q20: rows stay', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root, workers } = await reboot(s);
  const kept = keptRefs(s);
  assert.equal(listTotal(root), 339, 'precondition: both characters (39 + 300)');
  assert.equal(scopeBtn(root).textContent, 'All characters');
  const names = byClass(await openMenu(s, root), 'as-mi').map((b) => b.textContent);
  assert.deepEqual(names, ['All characters', 'Aria Vex', 'Borin Kade', 'Choose…']);
  byClass(scopeMenu(root)!, 'as-mi')[0]!.fire('keydown', { key: 'Escape' });
  assert.equal(scopeMenu(root), undefined);

  await pick(s, root, 'Aria Vex');
  assert.equal(listTotal(root), 39, 'Items shows A only');
  assert.equal(scopeBtn(root).textContent, 'Aria Vex');
  assert.deepEqual(ui(s)['scope:items'], 'custom');
  assert.deepEqual(scopeRefs(s), [`scope:tab:items=${A}`]);
  assert.deepEqual(workers.at(-1)!.sent.filter((m) => m.type === 'scope').at(-1), { type: 'scope', view: 'items', mask: [0] });

  await tab(s, root, 1);
  assert.equal(scopeBtn(root).textContent, 'All characters', 'the Tree tab has its own scope');
  elements(root).find((e) => e.getAttribute('role') === 'radio' && e.textContent === 'Owner')!.click();
  await advance(s.h, 3000);
  assert.deepEqual(treeTops(root), [NAMES[A], NAMES[B]]);
  await pick(s, root, 'Borin Kade');
  assert.deepEqual(treeTops(root), [NAMES[B]], 'the tree shows B only');
  assert.equal(scopeBtn(root).textContent, 'Borin Kade');

  await tab(s, root, 2);
  assert.equal(scopeBtn(root).textContent, 'All characters');
  const before = workers.at(-1)!.sent.filter((m) => m.type === 'worth').length;
  await pick(s, root, 'Aria Vex');
  const worth = workers.at(-1)!.sent.filter((m) => m.type === 'worth');
  assert.ok(worth.length > before, 'worth asked again');
  assert.deepEqual(worth.at(-1)!.mask, [0], 'worth counts A only');

  await tab(s, root, 0);
  assert.equal(scopeBtn(root).textContent, 'Aria Vex');
  assert.equal(listTotal(root), 39);
  // the Worker dies: the fallback engine gets the scope again with the other state
  workers.at(-1)!.die();
  await advance(s.h, 20_000);
  assert.equal(listTotal(root), 39, 'the scope survives the Worker fallback');

  assert.deepEqual(scanCells(s.h, ['ui_state', 'saved_scope'], { ids: new Set([A, B]), names: [NAMES[A]!, NAMES[B]!] }), [], 'no character id or name in ui_state');
  assert.deepEqual([ui(s)['scope:items'], ui(s)['scope:tree'], ui(s)['scope:worth']], ['custom', 'custom', 'custom']);
  assert.deepEqual(scopeRefs(s), [`scope:tab:items=${A}`, `scope:tab:tree=${B}`, `scope:tab:worth=${A}`]);
  assert.equal(keptRefs(s), kept, 'filter: and q20: rows survive every scope write');

  // a reboot reads the scopes back: no write, the same labels
  const snap = localSnapshot(s.h, [Q20_KEY]);
  const again = await reboot(s);
  assert.equal(listTotal(again.root), 39);
  assert.equal(scopeBtn(again.root).textContent, 'Aria Vex');
  assert.deepEqual(localSnapshot(s.h, [Q20_KEY]), snap, 'mounting writes nothing');

  await pick(s, again.root, 'All characters');
  assert.equal(listTotal(again.root), 339);
  assert.deepEqual(ui(s)['scope:items'], 'all');
  assert.deepEqual(scopeRefs(s), [`scope:tab:tree=${B}`, `scope:tab:worth=${A}`]);
  assert.equal(keptRefs(s), kept);
  s.app.stop();
});

test('page: Choose… saves a scope; a ref is written only for a listed character; Delete scope sets the tab to All', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root } = await reboot(s);
  const kept = keptRefs(s);
  await pick(s, root, 'Choose…');
  const dlg = byClass(root, 'as-dlg')[0]!;
  const boxes = elements(dlg).filter((e) => e.tagName === 'input' && e.getAttribute('type') === 'checkbox') as (FakeNode & { checked: boolean })[];
  assert.deepEqual(boxes.map((b) => b.checked), [true, true], 'All ticks every character');
  // A leaves the host while the dialog is open: Save writes B only
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  byClass(dlg, 'as-btn').find((b) => b.textContent === 'Save as…')!.click();
  const input = byClass(dlg, 'as-input')[0]!;
  input.value = 'The pair';
  input.fire('keydown', { key: 'Enter' });
  await advance(s.h, 5000);
  assert.equal(byClass(root, 'as-dlg').length, 0);
  const id = Number(rowsOf(s.h, 'saved_scope')[0]!.id);
  assert.deepEqual(rowsOf(s.h, 'saved_scope').map((r) => r.name), ['The pair']);
  assert.deepEqual(scopeRefs(s), [`scope:saved:${id}=${B}`], 'no ref for the character the host no longer lists');
  assert.equal(ui(s)['scope:items'], `saved:${id}`);
  assert.equal(scopeBtn(root).textContent, 'The pair');
  // the host lists A again: the saved scope stays as saved (B), the menu shows it checked
  s.h.characters.set([{ id: A, name: NAMES[A]! }, { id: B, name: NAMES[B]! }]);
  const menu = await openMenu(s, root);
  const item = byClass(menu, 'as-mi').find((b) => b.textContent === 'The pair')!;
  assert.equal(item.getAttribute('aria-checked'), 'true');
  item.fire('keydown', { key: 'Escape' });
  await pick(s, root, 'Choose…');
  const dlg2 = byClass(root, 'as-dlg')[0]!;
  assert.equal(byClass(dlg2, 'as-help')[0]?.textContent, 'The pair');
  byClass(dlg2, 'as-btn').find((b) => b.textContent === 'Delete scope')!.click();
  const confirm = byClass(root, 'as-dlg').find((d) => d.getAttribute('role') === 'alertdialog')!;
  byClass(confirm, 'as-btn').find((b) => b.textContent === 'Delete')!.click();
  await advance(s.h, 5000);
  assert.deepEqual(rowsOf(s.h, 'saved_scope'), []);
  assert.deepEqual(scopeRefs(s), []);
  assert.equal(ui(s)['scope:items'], 'all');
  assert.equal(scopeBtn(root).textContent, 'All characters');
  assert.equal(listTotal(root), 339);
  assert.equal(keptRefs(s), kept);
  s.app.stop();
});

test('page: refs drop with a removed owner; the menu counts the loss; a scope with no character left falls back to All once, with the S20 line', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  seedLocal(s.h); // saved scope 3 "The pair" (A, B), Items custom (A, B)
  const raw = s.h.db.raw;
  raw.prepare("INSERT INTO saved_scope (id, name, updated_at) VALUES (5, 'Hauler alts', 1)").run();
  raw.prepare("INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?, 'scope:saved:5', 'char', ?)").run(A, A);
  for (const [k, v] of [['scope:tree', 'saved:5'], ['scope-n:saved:5', '1'], ['scope-n:saved:3', '2'], ['scope-n:tab:items', '2']]) {
    raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)').run(k, v);
  }
  let { root } = await reboot(s);
  await tab(s, root, 1);
  assert.equal(scopeBtn(root).textContent, 'Hauler alts', 'precondition: the Tree tab shows the saved scope of A');

  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  s.h.db.deleteOwner(A); // the host deletes A's rows, owner refs included
  const kept = keptRefs(s);
  assert.deepEqual(ownedLeft(s.h, A), {});
  assert.deepEqual(scopeRefs(s), [`scope:saved:3=${B}`, `scope:tab:items=${B}`], 'A\'s scope refs went with it');
  raw.prepare("DELETE FROM ui_state WHERE key = 'filter:items'").run(); // the board's status frame has no line for a live filter that lost A (list-corp-filter.test.ts covers that line)
  ({ root } = await reboot(s));
  assert.equal(listTotal(root), 300, 'Items: the custom scope keeps B');
  assert.equal(scopeBtn(root).textContent, NAMES[B]);
  const lines = byClass(root, 'as-sline').map((l) => l.textContent);
  const fallback = 'The scope "Hauler alts" has no characters left; showing all characters.';
  assert.equal(lines[1], fallback, 'the S20 line is under the first status line');
  assert.equal(lines.filter((l) => l === fallback).length, 1);
  assert.equal(ui(s)['scope:tree'], 'all', 'the fallback is written');
  await tab(s, root, 1);
  assert.equal(scopeBtn(root).textContent, 'All characters');
  // the status line against S20 frame 4 (the board's third S20 frame): three lines, the fallback second
  const status = byClass(root, 'as-status')[0]!;
  const board = findAll(framesOf(loadBoard('scope'), 'S20')[3]!.root, 'as-status')[0]!;
  assert.equal(lines.length, 3, JSON.stringify(lines));
  assert.deepEqual(diffShapes(shapeOfBoard(board), shapeOfFake(status)), []);
  const menu = await openMenu(s, root);
  assert.deepEqual(byClass(menu, 'as-mi').map((b) => b.textContent), ['All characters', NAMES[B], 'The pair (1 removed)', 'Hauler alts (1 removed)', 'Choose…']);
  byClass(menu, 'as-mi')[0]!.fire('keydown', { key: 'Escape' });
  assert.equal(keptRefs(s), kept, 'filter: and q20: rows of B stay');

  // once: the next boot shows no line and writes nothing
  const snap = localSnapshot(s.h, [Q20_KEY]);
  ({ root } = await reboot(s));
  assert.ok(!byClass(root, 'as-sline').some((l) => l.textContent === fallback), 'the line shows once');
  assert.deepEqual(localSnapshot(s.h, [Q20_KEY]), snap);
  // picking a scope clears a shown line: covered by the controller (note(null)); the saved scope of nobody is still offered, and picking it falls back silently
  await tab(s, root, 1);
  await pick(s, root, 'Hauler alts');
  assert.equal(scopeBtn(root).textContent, 'All characters');
  assert.equal(ui(s)['scope:tree'], 'all');
  assert.deepEqual(scanCells(s.h, ['ui_state', 'saved_scope'], { ids: new Set([A, B]), names: [NAMES[A]!, NAMES[B]!] }), []);
  s.app.stop();
});

test('page: a character hidden while the page runs leaves the scopes at once: the saved scope of only that character falls back to All with the S20 line, no reboot', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  seedLocal(s.h); // saved scope 3 "The pair" (A, B), Items custom (A, B)
  const raw = s.h.db.raw;
  raw.prepare("INSERT INTO saved_scope (id, name, updated_at) VALUES (5, 'Hauler alts', 1)").run();
  raw.prepare("INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?, 'scope:saved:5', 'char', ?)").run(A, A);
  for (const [k, v] of [['scope:tree', 'saved:5'], ['scope-n:saved:5', '1'], ['scope-n:saved:3', '2'], ['scope-n:tab:items', '2']]) {
    raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)').run(k, v);
  }
  const { root, workers } = await reboot(s);
  await tab(s, root, 1);
  assert.equal(scopeBtn(root).textContent, 'Hauler alts', 'precondition: the Tree tab shows the saved scope of A');
  const w = workers.at(-1)!;
  assert.deepEqual([w.mask('items'), w.mask('tree')], [[0, 1], [0]], 'precondition: Items custom (A, B), Tree A\'s');
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  // the removal guard's next check hides A; the page re-reads its holders and its scopes without a reboot
  await advance(s.h, T_START + CHECK_INTERVAL_MS + MIN - s.h.clock.now());
  assert.equal(scopeBtn(root).textContent, 'All characters', 'the Tree tab falls back live');
  assert.equal(ui(s)['scope:tree'], 'all', 'the fallback is written');
  const fallback = 'The scope "Hauler alts" has no characters left; showing all characters.';
  assert.equal(byClass(root, 'as-sline').filter((l) => l.textContent === fallback).length, 1, 'the S20 line shows once');
  assert.deepEqual(scanCells(s.h, ['ui_state', 'saved_scope'], { ids: new Set([A, B]), names: [NAMES[A]!, NAMES[B]!] }), []);
  // the Worker, the button, the menu and the checklist follow at once
  assert.deepEqual([w.mask('items'), w.mask('tree')], [[1], null], 'Items: B\'s holder only; Tree: All');
  await tab(s, root, 0);
  assert.equal(scopeBtn(root).textContent, NAMES[B], 'Items: the custom scope keeps B');
  assert.equal(listTotal(root), 300);
  const menu = await openMenu(s, root);
  assert.deepEqual(byClass(menu, 'as-mi').map((b) => b.textContent), ['All characters', NAMES[B], 'The pair (1 removed)', 'Hauler alts (1 removed)', 'Choose…']);
  byClass(menu, 'as-mi')[0]!.fire('keydown', { key: 'Escape' });
  await pick(s, root, 'Choose…');
  const dlg = byClass(root, 'as-dlg')[0]!;
  assert.deepEqual(byClass(dlg, 'as-check').map((c) => c.textContent), [NAMES[B]], 'the checklist lists B only');
  byClass(dlg, 'as-btn').find((b) => b.textContent === 'Cancel')!.click();
  await tab(s, root, 2);
  assert.deepEqual(w.mask('worth'), [1], 'Worth counts B\'s holder only');
  s.app.stop();
});

// ---- the load order against the Worker, Replace, one write per change, a failed scope read ---------------------
const checks = (dlg: FakeNode): (FakeNode & { checked: boolean })[] => elements(dlg).filter((e) => e.tagName === 'input' && e.getAttribute('type') === 'checkbox') as (FakeNode & { checked: boolean })[];
const scopeWrites = (s: Synced, from: number): string[] => s.h.db.writes.slice(from).map((x) => x.name).filter((n) => n.startsWith('scope.'));
async function saveAsName(s: Synced, root: FakeNode, name: string, untick: number[] = []): Promise<void> {
  await pick(s, root, 'Choose…');
  const dlg = byClass(root, 'as-dlg')[0]!;
  for (const i of untick) checks(dlg)[i]!.checked = false;
  byClass(dlg, 'as-btn').find((b) => b.textContent === 'Save as…')!.click();
  const input = byClass(dlg, 'as-input')[0]!;
  input.value = name;
  input.fire('keydown', { key: 'Enter' });
  await advance(s.h, 5000);
}
async function deleteOpenScope(s: Synced, root: FakeNode): Promise<void> {
  await pick(s, root, 'Choose…');
  byClass(byClass(root, 'as-dlg')[0]!, 'as-btn').find((b) => b.textContent === 'Delete scope')!.click();
  const confirm = byClass(root, 'as-dlg').find((d) => d.getAttribute('role') === 'alertdialog')!;
  byClass(confirm, 'as-btn').find((b) => b.textContent === 'Delete')!.click();
  await advance(s.h, 5000);
}

test('page: S16 Choose characters narrows every tab that shows All, so the chosen characters load', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  // each holder counts 1.5 million rows: both together pass the cap, one alone fits (the rows sent are the real ones)
  const query = s.h.db.query.bind(s.h.db);
  s.h.db.query = async (p) => {
    const r = await query(p);
    return p.sql.startsWith('SELECT count(*) FROM asset WHERE owner_char_id') ? { ...r, rows: [[1_500_000]] } : r;
  };
  const { root, workers } = await reboot(s);
  const block = byClass(root, 'as-empty').find((e) => e.textContent.includes('Too many items for one view'));
  assert.ok(block, 'precondition: S16 with every tab on All');
  byClass(block, 'as-btn').find((b) => b.textContent === 'Choose characters')!.click();
  await advance(s.h, 2000);
  const dlg = byClass(root, 'as-dlg')[0]!;
  checks(dlg)[1]!.checked = false; // B
  byClass(dlg, 'as-btn').find((b) => b.textContent === 'Show')!.click();
  await advance(s.h, 10_000);
  assert.ok(!byClass(root, 'as-empty').some((e) => e.textContent.includes('Too many items')), 'S16 is gone');
  assert.equal(listTotal(root), 39, 'A\'s rows load');
  assert.equal(scopeBtn(root).textContent, NAMES[A]);
  assert.deepEqual([ui(s)['scope:items'], ui(s)['scope:tree'], ui(s)['scope:worth']], ['custom', 'custom', 'custom']);
  assert.deepEqual(scopeRefs(s), [`scope:tab:items=${A}`, `scope:tab:tree=${A}`, `scope:tab:worth=${A}`]);
  const w = workers.at(-1)!;
  assert.deepEqual([w.mask('items'), w.mask('tree')], [[0], [0]]);
  const ids = await windowIds(s, w);
  assert.equal(ids.length, 39);
  assert.ok(ids.every((id) => s.items[A]!.has(id)));
  s.app.stop();
});

test('page: a scope change that drops a holder asks the Worker again once the drop landed: the Items rows stay, whichever tab changed', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root, workers } = await reboot(s);
  const w = workers.at(-1)!;
  const rowsOfA = async (what: string): Promise<void> => {
    const ids = await windowIds(s, w);
    assert.equal(ids.length, 39, `${what}: the window has A's rows`);
    assert.ok(ids.every((id) => s.items[A]!.has(id)), what);
  };
  await pick(s, root, 'Aria Vex'); // Items {A}
  await tab(s, root, 1);
  await pick(s, root, 'Aria Vex'); // Tree {A}
  await tab(s, root, 2);
  await pick(s, root, 'Aria Vex'); // Worth {A}: B leaves the load set, the change is Worth's
  await tab(s, root, 0);
  assert.equal(listTotal(root), 39);
  await rowsOfA('after a Worth change');
  // Items to All loads B again; back to A drops it, the change is Items'
  await pick(s, root, 'All characters');
  assert.equal(listTotal(root), 339);
  await pick(s, root, 'Aria Vex');
  assert.equal(listTotal(root), 39);
  await rowsOfA('after an Items change');
  s.app.stop();
});

test('page: Replace from one tab updates every tab that shows the saved scope', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  seedLocal(s.h); // saved scope 3 "The pair" (A, B)
  for (const [k, v] of [['scope:items', 'saved:3'], ['scope:tree', 'saved:3'], ['scope:worth', 'saved:3'], ['scope-n:saved:3', '2']]) {
    s.h.db.raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)').run(k, v);
  }
  const { root, workers } = await reboot(s);
  const w = workers.at(-1)!;
  assert.equal(scopeBtn(root).textContent, 'The pair');
  assert.deepEqual([w.mask('items'), w.mask('tree')], [[0, 1], [0, 1]], 'precondition');
  await saveAsName(s, root, 'The pair', [1]); // B unticked, saved over the scope the tab shows
  assert.deepEqual(scopeRefs(s).filter((r) => r.startsWith('scope:saved:')), [`scope:saved:3=${A}`]);
  assert.deepEqual([w.mask('items'), w.mask('tree')], [[0], [0]], 'the Tree tab follows the new members');
  await tab(s, root, 2);
  assert.deepEqual(w.mask('worth'), [0], 'so does Worth');
  assert.equal(scopeBtn(root).textContent, 'The pair');
  s.app.stop();
});

test('page: a save and a delete are one write each; a failed write changes neither the store nor the tabs', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root } = await reboot(s);
  await pick(s, root, 'Aria Vex');
  assert.equal(ui(s)['scope:items'], 'custom');
  // a failed save: no scope, the tab keeps its scope
  s.h.db.failNext({ match: 'scope.save', code: 'unavailable' });
  await saveAsName(s, root, 'Solo');
  assert.deepEqual(rowsOf(s.h, 'saved_scope'), []);
  assert.equal(ui(s)['scope:items'], 'custom');
  assert.equal(scopeBtn(root).textContent, NAMES[A]);
  // a save: the scope and the tab in one write
  let mark = s.h.db.writes.length;
  await saveAsName(s, root, 'Solo');
  assert.deepEqual(scopeWrites(s, mark), ['scope.save']);
  const id = Number(rowsOf(s.h, 'saved_scope')[0]!.id);
  assert.equal(ui(s)['scope:items'], `saved:${id}`);
  assert.equal(scopeBtn(root).textContent, 'Solo');
  await tab(s, root, 1);
  await pick(s, root, 'Solo');
  assert.equal(ui(s)['scope:tree'], `saved:${id}`);
  // a failed delete: the scope and both tabs stay
  s.h.db.failNext({ match: 'scope.delete', code: 'unavailable' });
  await deleteOpenScope(s, root);
  assert.deepEqual(rowsOf(s.h, 'saved_scope').map((r) => r.name), ['Solo']);
  assert.deepEqual([ui(s)['scope:items'], ui(s)['scope:tree']], [`saved:${id}`, `saved:${id}`], 'no tab left pointing at a deleted scope, none moved');
  assert.equal(scopeBtn(root).textContent, 'Solo');
  // a delete: the scope and every tab that showed it in one write
  mark = s.h.db.writes.length;
  await deleteOpenScope(s, root);
  assert.deepEqual(scopeWrites(s, mark), ['scope.delete']);
  assert.deepEqual(rowsOf(s.h, 'saved_scope'), []);
  assert.deepEqual([ui(s)['scope:items'], ui(s)['scope:tree']], ['all', 'all']);
  assert.equal(scopeBtn(root).textContent, 'All characters');
  await tab(s, root, 0);
  assert.equal(scopeBtn(root).textContent, 'All characters');
  s.app.stop();
});

test('page: when the scopes cannot be read, a removed character still leaves the scopes, the menu and the checklist', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  seedLocal(s.h); // saved scope 3 "The pair" (A, B), Items custom (A, B)
  s.h.db.raw.prepare("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('scope-n:tab:items', '2')").run();
  const { root, workers } = await reboot(s);
  assert.equal(scopeBtn(root).textContent, '2 characters', 'precondition');
  const query = s.h.db.query.bind(s.h.db);
  s.h.db.query = async (p) => {
    if (p.sql.includes('FROM saved_scope')) throw Object.assign(new Error('injected'), { code: 'unavailable' });
    return query(p);
  };
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  await advance(s.h, T_START + CHECK_INTERVAL_MS + MIN - s.h.clock.now());
  assert.equal(scopeBtn(root).textContent, NAMES[B], 'the custom scope keeps B');
  assert.deepEqual(workers.at(-1)!.mask('items'), [1]);
  assert.equal(listTotal(root), 300);
  const menu = await openMenu(s, root);
  assert.deepEqual(byClass(menu, 'as-mi').map((b) => b.textContent), ['All characters', NAMES[B], 'The pair (1 removed)', 'Choose…']);
  byClass(menu, 'as-mi')[0]!.fire('keydown', { key: 'Escape' });
  await pick(s, root, 'Choose…');
  assert.deepEqual(byClass(byClass(root, 'as-dlg')[0]!, 'as-check').map((c) => c.textContent), [NAMES[B]]);
  s.app.stop();
});

// ---- a hide while a holder reloads, a throw after the drops, a delete that waits in the write queue, a save of no listed character ----------
/** A gate the test opens: `wait` resolves once `open` was called. */
function gate(): { wait: Promise<void>; open(): void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => { open = r; });
  return { wait, open };
}
/** The `swap` event of the assets run of `owner` (its holder is the character). */
const swapOf = (s: Synced, owner: number) => {
  const r = s.h.db.raw.prepare("SELECT subject_id FROM sync_state WHERE kind = 'assets' AND owner_char_id = ?").get(owner) as { subject_id: number };
  return { type: 'swap' as const, job: { ownerCharId: owner, kind: 'assets' as const, subjectId: r.subject_id }, rows: 0 };
};

test('page: a character hidden while a holder reloads: the list asks again once the drop landed, so the Items rows stay', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root, workers } = await reboot(s);
  const w = workers.at(-1)!;
  assert.equal(listTotal(root), 339, 'precondition');
  // B's swap reload waits on its rows; A's holder-drop queues behind it
  const g = gate();
  let hold = true;
  const query = s.h.db.query.bind(s.h.db);
  s.h.db.query = async (p) => {
    if (hold && p.sql.includes('FROM asset a LEFT JOIN item_name') && p.params?.[0] === B) await g.wait;
    return query(p);
  };
  s.app.engine!.events.emit(swapOf(s, B));
  await advance(s.h, 2000);
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  await advance(s.h, T_START + CHECK_INTERVAL_MS + MIN - s.h.clock.now());
  assert.ok(Object.keys(ownedLeft(s.h, A)).length > 0, 'precondition: A is hidden, not yet deleted');
  hold = false;
  g.open();
  await advance(s.h, 10_000);
  assert.equal(listTotal(root), 300);
  const ids = await windowIds(s, w);
  assert.equal(ids.length, 80, 'the window has rows: the Worker was asked again after the drop');
  assert.ok(ids.every((id) => s.items[B]!.has(id)));
  s.app.stop();
});

test('page: a throw while the lists ask again after a scope drop is caught (no unhandled rejection)', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root } = await reboot(s);
  await pick(s, root, 'Aria Vex'); // Items {A}
  await tab(s, root, 1);
  await pick(s, root, 'Aria Vex'); // Tree {A}
  await tab(s, root, 2);
  const lost: unknown[] = [];
  const onLost = (e: unknown): void => { lost.push(e); };
  process.on('unhandledRejection', onLost);
  // the Worth tab's debounce timer throws when the re-query after the drops arms it (a send on a page that went away)
  const setTimeout = s.h.clock.setTimeout.bind(s.h.clock);
  s.h.clock.setTimeout = ((f: () => void, ms: number) => {
    if (new Error().stack?.includes('afterData')) throw new Error('injected: the page went away');
    return setTimeout(f, ms);
  }) as typeof s.h.clock.setTimeout;
  try {
    await pick(s, root, 'Aria Vex'); // Worth {A}: B leaves the load set
    await new Promise((r) => globalThis.setTimeout(r, 50));
  } finally {
    s.h.clock.setTimeout = setTimeout;
    process.off('unhandledRejection', onLost);
  }
  assert.deepEqual(lost.map(String), []);
  s.app.stop();
});

test('page: a saved scope whose delete waits in the write queue is not offered: a pick of it cannot leave a tab on the deleted scope', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root } = await reboot(s);
  await pick(s, root, 'Aria Vex');
  await saveAsName(s, root, 'Solo');
  const id = Number(rowsOf(s.h, 'saved_scope')[0]!.id);
  assert.equal(ui(s)['scope:items'], `saved:${id}`, 'precondition');
  // a Tree pick holds the write queue, so the delete waits behind it
  const g = gate();
  let held = false;
  const write = s.h.db.write.bind(s.h.db);
  s.h.db.write = async (p, name = '') => { if (name === 'scope.tab' && !held) { held = true; await g.wait; } return write(p, name); };
  await tab(s, root, 1);
  await pick(s, root, 'Aria Vex');
  await tab(s, root, 0);
  await deleteOpenScope(s, root);
  assert.ok(held, 'precondition: the queue is held');
  assert.deepEqual(rowsOf(s.h, 'saved_scope').map((r) => r.name), ['Solo'], 'precondition: the delete waits');
  s.app.engine!.events.emit(swapOf(s, A)); // the page reads its scopes again while the delete waits
  await advance(s.h, 5000);
  const menu = await openMenu(s, root);
  const items = byClass(menu, 'as-mi').map((b) => b.textContent);
  byClass(menu, 'as-mi').find((b) => b.textContent === 'Solo')?.click(); // the pick the menu must not offer
  if (scopeMenu(root)) byClass(menu, 'as-mi')[0]!.fire('keydown', { key: 'Escape' });
  g.open();
  await advance(s.h, 5000);
  assert.deepEqual(rowsOf(s.h, 'saved_scope'), []);
  assert.ok(!items.includes('Solo'), items.join(', '));
  assert.equal(ui(s)['scope:items'], 'all', 'no tab names the deleted scope');
  assert.equal(scopeBtn(root).textContent, 'All characters');
  s.app.stop();
});

test('page: a failed delete offers the saved scope again', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root } = await reboot(s);
  await pick(s, root, 'Aria Vex');
  await saveAsName(s, root, 'Solo');
  s.h.db.failNext({ match: 'scope.delete', code: 'unavailable' });
  await deleteOpenScope(s, root);
  // the menu cannot read the saved scopes again: it offers them as last known
  const query = s.h.db.query.bind(s.h.db);
  s.h.db.query = async (p) => {
    if (p.sql.includes('FROM saved_scope')) throw Object.assign(new Error('injected'), { code: 'unavailable' });
    return query(p);
  };
  const menu = await openMenu(s, root);
  assert.ok(byClass(menu, 'as-mi').some((b) => b.textContent === 'Solo'));
  byClass(menu, 'as-mi')[0]!.fire('keydown', { key: 'Escape' });
  s.app.stop();
});

test('page: Save as of characters the host no longer lists at the write: the tab shows All in memory and in the store', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  const { root, workers } = await reboot(s);
  await pick(s, root, 'Aria Vex');
  const list = s.h.characters.list.bind(s.h.characters);
  let calls = 0;
  s.h.characters.list = async () => { calls++; throw Object.assign(new Error('injected'), { code: 'unavailable' }); };
  try {
    await saveAsName(s, root, 'Solo');
  } finally { s.h.characters.list = list; }
  assert.ok(calls > 0, 'precondition: the save read the host list');
  assert.equal(ui(s)['scope:items'], 'all');
  assert.equal(scopeBtn(root).textContent, 'All characters');
  assert.equal(workers.at(-1)!.mask('items'), null);
  s.app.stop();
});

// ---- the business tabs (S20 "Each tab remembers its scope") ----------------------------------------------
const TAB_NAMES = ['Items', 'Tree', 'Worth', 'History', 'Orders', 'Jobs', 'Blueprints', 'Wallet', 'Contracts', 'Stockpiles'];
const tabAt = (root: FakeNode, name: string): number => { const i = byClass(root, 'as-tab').findIndex((t) => t.textContent.startsWith(name)); assert.ok(i >= 0, `tab ${name}`); return i; };
const dataRows = (root: FakeNode): FakeNode[] => byClass(root, 'as-row').filter((r) => r.getAttribute('class') === 'as-row');
const footTitles = (root: FakeNode): string[] => elements(byClass(root, 'as-foot')[0] ?? root).filter((e) => e.tagName === 'span' && e.getAttribute('title')).map((e) => e.getAttribute('title')!);
const money = (t: string): number => Number(t.replace(/[^0-9.]/g, ''));
/** B has no business rows in the fixture: two open sell orders for it, so Orders differs per scope. */
function seedBOrders(s: Synced): void {
  const ins = s.h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, issued_at, state, duration, escrow, is_corporation, region_id, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, 34, ?, 1000, 0, 5, 5, ?, 'open', 90, NULL, 0, NULL, 1, 1)`);
  ins.run(B, B, 7001, 60003760, s.h.clock.now() - 3_600_000);
  ins.run(B, B, 7002, 60003760, s.h.clock.now() - 7_200_000);
}

test('T6.4 SCOPE_VIEWS has the business tabs; the loaded views stay Items, Tree and Worth (S16 never widens for a business tab)', () => {
  assert.deepEqual([...SCOPE_VIEWS], ['items', 'tree', 'worth', 'history', 'orders', 'jobs', 'blueprints', 'wallet', 'contracts']);
  assert.deepEqual([...LOADED_VIEWS], ['items', 'tree', 'worth']);
  assert.equal(isScopeView('stockpiles'), false, 'Stockpiles has no scope (OQ3 a)');
  assert.ok(isScopeView('orders') && isScopeView('contracts'));
});

test('T6.4 page: each business tab keeps its own scope; Orders rows and footer follow it; the load and the Worker masks are untouched; Stockpiles hides the button', { timeout: 240_000 }, async () => {
  const s = await syncedWorld();
  seedBOrders(s);
  const { root, workers } = await reboot(s);
  assert.deepEqual(byClass(root, 'as-tab').map((t) => t.textContent.replace(/\d+/g, '').trim()).slice(0, 10), TAB_NAMES);
  const itemsMasks = workers.at(-1)!.sent.filter((m) => m.type === 'scope').length;
  await tab(s, root, tabAt(root, 'Orders'));
  assert.equal(scopeBtn(root).textContent, 'All characters');
  const all = dataRows(root).length, footAll = footTitles(root).map(money);
  assert.ok(all >= 4, `Orders under All: A's and B's (${all})`);
  await pick(s, root, 'Aria Vex');
  const nA = dataRows(root).length, footA = footTitles(root).map(money);
  assert.equal(scopeBtn(root).textContent, 'Aria Vex');
  await pick(s, root, 'Borin Kade');
  const nB = dataRows(root).length, footB = footTitles(root).map(money);
  assert.equal(nB, 2, 'B\'s two orders');
  assert.equal(nA + nB, all, 'the scopes partition the rows');
  assert.ok(footA.length > 0 && footA.length === footB.length && footA.length === footAll.length);
  footAll.forEach((v, i) => assert.equal(v, footA[i]! + footB[i]!, `footer line ${i}: All = A + B (the footer counts the members only)`));
  assert.notEqual(footA[0], footAll[0]);
  assert.deepEqual(ui(s)['scope:orders'], 'custom');
  assert.equal(ui(s)['scope:jobs'], undefined, 'Jobs is untouched');
  assert.deepEqual(scopeRefs(s), [`scope:tab:orders=${B}`]);
  assert.equal(workers.at(-1)!.sent.filter((m) => m.type === 'scope').length, itemsMasks, 'no Worker mask for a business tab');

  // each tab has its own scope
  for (const name of ['Jobs', 'Wallet', 'Contracts']) { await tab(s, root, tabAt(root, name)); assert.equal(scopeBtn(root).textContent, 'All characters', name); }
  await pick(s, root, 'Aria Vex'); // on Contracts
  await tab(s, root, tabAt(root, 'Wallet'));
  assert.equal(scopeBtn(root).textContent, 'All characters');
  await tab(s, root, tabAt(root, 'Orders'));
  assert.equal(scopeBtn(root).textContent, 'Borin Kade');
  assert.equal(dataRows(root).length, 2);
  await tab(s, root, 0);
  assert.equal(scopeBtn(root).textContent, 'All characters');
  assert.equal(listTotal(root), 339, 'Items is not narrowed by a business scope');

  // History applies; Stockpiles hides the button and back
  await tab(s, root, tabAt(root, 'Stockpiles'));
  assert.match(scopeBtn(root).getAttribute('style') ?? '', /visibility:hidden/, 'invisible on Stockpiles, slot kept');
  await tab(s, root, tabAt(root, 'History'));
  assert.equal(scopeBtn(root).getAttribute('hidden'), null);
  assert.equal(scopeBtn(root).getAttribute('style'), null);

  // a reboot reads the business scopes back
  const again = await reboot(s);
  await tab(s, again.root, tabAt(again.root, 'Orders'));
  assert.equal(scopeBtn(again.root).textContent, 'Borin Kade');
  assert.equal(dataRows(again.root).length, 2);
  assert.deepEqual(scanCells(s.h, ['ui_state', 'saved_scope'], { ids: new Set([A, B]), names: [NAMES[A]!, NAMES[B]!] }), [], 'no character id or name in ui_state');
  s.app.stop();
});

test('T6.4 RF5a-style: a business tab whose saved scope lost its only character falls back to All once, with the S20 line; the tab reads All at once', { timeout: 240_000 }, async () => {
  const s = await syncedWorld();
  seedBOrders(s);
  const raw = s.h.db.raw;
  raw.prepare("INSERT INTO saved_scope (id, name, updated_at) VALUES (5, 'Hauler alts', 1)").run();
  raw.prepare("INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?, 'scope:saved:5', 'char', ?)").run(A, A);
  for (const [k, v] of [['scope:orders', 'saved:5'], ['scope-n:saved:5', '1']]) raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)').run(k, v);
  const { root } = await reboot(s);
  await tab(s, root, tabAt(root, 'Orders'));
  assert.equal(scopeBtn(root).textContent, 'Hauler alts');
  const nA = dataRows(root).length;
  const openOf = (id: number): number => Number((raw.prepare("SELECT COUNT(*) AS c FROM market_order WHERE owner_char_id = ? AND is_corporation = 0 AND state = 'open'").get(id) as { c: number }).c);
  assert.equal(nA, openOf(A), 'precondition: A\'s orders only');
  assert.ok(openOf(B) > 0 && !root.textContent.includes('Borin Kade'), 'precondition: B has orders the scope hides');
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  await advance(s.h, T_START + CHECK_INTERVAL_MS + MIN - s.h.clock.now());
  assert.equal(scopeBtn(root).textContent, 'All characters');
  assert.equal(ui(s)['scope:orders'], 'all');
  assert.equal(dataRows(root).length, 2, 'All listed characters now: B\'s two orders, none of the removed A');
  assert.ok(!root.textContent.includes('Aria Vex'));
  const fallback = 'The scope "Hauler alts" has no characters left; showing all characters.';
  assert.equal(byClass(root, 'as-sline').filter((l) => l.textContent === fallback).length, 1, 'the S20 line shows once');
  s.app.stop();
});
