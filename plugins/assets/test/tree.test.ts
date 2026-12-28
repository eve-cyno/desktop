// Tree keys, flag folders, folder totals, ordering, windows and node_total rows, on generated fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import { ColumnSet, BIT_SINGLETON } from '../src/worker/columns.js';
import type { HolderChunkMsg, TreeRowOut } from '../src/worker/protocol.js';
import { MAX_WINDOW, MAX_TREE_WINDOW } from '../src/worker/protocol.js';
import { PRICE_STATES } from '../src/worker/engine.js';
import { TreeRunner, YIELD_EVERY, type TreeContext, type TreeWindow } from '../src/worker/tree.js';
import { buildKey, childKey, parseKey, placeChain, isPersistentKey, persistentKeys, ExpandState, compareChildren, rowVolume, describeTotals } from '../src/logic/tree.js';
import { characterA, generate, type AssetRow } from './fixtures/assets.js';
import { T } from './fixtures/packs.js';

const JITA = 60003760;
const STRUCTURE = 1020000000001;
const SYSTEM = 30000142;
const FORGE = 10000002;
const ctx: TreeContext = {
  regionName: id => (id === FORGE ? 'The Forge' : `Region ${id}`),
  systemName: id => (id === SYSTEM ? 'Jita' : `System ${id}`),
  time: { basis: 'utc', now: Date.UTC(2026, 10, 4, 12), timeZone: 'UTC' },
};
const VOLUME: Record<number, number> = { [T.tritanium]: 0.01, [T.pyerite]: 0.01, [T.mammoth]: 255000, [T.cargoContainer]: 1000 };

function typesFor(c: ColumnSet): void {
  const m = new Map<number, { name: string; group: string | null; category: string | null; volume: number | null; packaged: number | null; rank: number }>();
  for (const [name, id] of Object.entries(T)) m.set(id, { name: name.charAt(0).toUpperCase() + name.slice(1), group: null, category: null, volume: VOLUME[id] ?? 1, packaged: null, rank: 0 });
  m.delete(T.missing);
  c.setTypes(m);
}

const rawFlags = new WeakMap<ColumnSet, Map<string, number>>();

/** ESI-shape rows -> one holder in a column set. Roots follow the location chain; a cycle or a missing container makes an unknown root (depth 0). */
function load(c: ColumnSet, holder: number, rows: AssetRow[], priced = true): void {
  const sorted = [...rows].sort((a, b) => a.item_id - b.item_id);
  const by = new Map(sorted.map(r => [r.item_id, r]));
  const rootOf = (r: AssetRow): { root: number; depth: number } => {
    let cur = r, depth = 0;
    const seen = new Set<number>();
    for (;;) {
      const up = by.get(cur.location_id);
      if (!up || seen.has(cur.item_id)) return depth > 18 || seen.has(cur.item_id) ? { root: r.item_id, depth: 0 } : { root: cur.location_id, depth };
      seen.add(cur.item_id);
      cur = up; depth++;
    }
  };
  // The page sends RAW ESI flag names (`ShipHangar`); the column set turns them into labels. The loader's flag table only grows, like here.
  const flagIdx = rawFlags.get(c) ?? new Map<string, number>();
  rawFlags.set(c, flagIdx);
  const names: string[] = [];
  const info = sorted.map(r => rootOf(r));
  const flags = sorted.map(r => {
    let i = flagIdx.get(r.location_flag);
    if (i === undefined) { i = c.flags.length + names.length; flagIdx.set(r.location_flag, i); names.push(r.location_flag); }
    return i;
  });
  const n = sorted.length;
  const chunk: HolderChunkMsg = {
    type: 'holder-chunk', gen: 1, holder,
    itemId: Float64Array.from(sorted, r => r.item_id), typeId: Int32Array.from(sorted, r => r.type_id), quantity: Float64Array.from(sorted, r => r.quantity),
    locationId: Float64Array.from(sorted, (r, i) => (info[i]!.depth === 0 && info[i]!.root === r.item_id ? r.item_id : r.location_id)),
    rootId: Float64Array.from(info, x => x.root), rootType: new Uint8Array(n), flag: Uint16Array.from(flags), flagNames: names,
    bits: Uint8Array.from(sorted, r => (r.is_singleton ? BIT_SINGLETON : 0)), depth: Uint8Array.from(info, x => (x.depth > 18 ? 0 : x.depth)), names: [],
  };
  assert.ok(c.appendChunk(chunk));
  c.finishHolder(holder);
  c.roots.forEach((r, i) => { if (r.label === '') c.roots[i] = { ...r, label: `Unknown place ${r.id}` }; });
  if (priced) for (let r = c.segment(holder)!.start; r < c.length; r++) c.value[r] = c.quantity[r]! * 10;
}

function holders(c: ColumnSet, names: string[]): void { names.forEach((name, idx) => c.setHolder({ idx, ownerId: 9000 + idx, name, attention: false, dataAsOf: null })); }
function places(c: ColumnSet): void {
  c.setRoot({ id: JITA, kind: 'station', label: 'Jita IV - Moon 4', systemId: SYSTEM, regionId: FORGE, rank: 0 });
  c.setRoot({ id: SYSTEM, kind: 'system', label: 'In space', systemId: SYSTEM, regionId: FORGE, rank: 0 });
}
function fixtureSet(): ColumnSet {
  const c = new ColumnSet(characterA().length);
  places(c); holders(c, ['Alice']); typesFor(c);
  load(c, 0, characterA());
  return c;
}
function all(g: Generator<void, TreeWindow>): TreeWindow { for (;;) { const r = g.next(); if (r.done) return r.value; } }
function drain<T>(g: Generator<void, T>): T { for (;;) { const r = g.next(); if (r.done) return r.value; } }
function win(t: TreeRunner, start = 0, count = MAX_WINDOW): TreeWindow { return all(t.window(start, count)); }
function open(t: TreeRunner, ...keys: string[]): void { for (const k of keys) assert.equal(drain(t.toggle(k, true)), true, k); }
const labels = (w: TreeWindow) => w.rows.map(r => r.label);
const find = (w: TreeWindow, label: string): TreeRowOut => { const r = w.rows.find(x => x.label === label); assert.ok(r, `row ${label} in ${labels(w).join(' | ')}`); return r; };

// ---- keys (logic) ----
test('keys: build, child, parse round trip; garbage parses to null', () => {
  // An item part names the item by (holder, item id), never by row index: rows move when a holder is swapped.
  const parts = [{ kind: 'r', n: 10000002 }, { kind: 's', n: 30000142 }, { kind: 'p', n: 60003760 }, { kind: 'f', n: 2 }, { kind: 'i', n: 1020000000017, holder: 3 }] as const;
  const key = buildKey(parts);
  assert.equal(key, 'r:10000002/s:30000142/p:60003760/f:2/i:3:1020000000017');
  assert.deepEqual(parseKey(key), parts);
  assert.equal(childKey('', 'o', 9000), 'o:9000');
  assert.equal(childKey('o:9000', 'r', 5), 'o:9000/r:5');
  assert.equal(childKey('p:1/f:0', 'i', 77, 2), 'p:1/f:0/i:2:77');
  for (const bad of ['', '/', 'x:1', 'r:', 'r:-1', 'r:1.5', 'r:1//s:2', 'r:1/', 'r:01a', 'p:99999999999999999999',
    'i:5', 'i:1:', 'i:1:2:3', 'i:01:2', 'i:1:-2', 'r:1:2', 'p:3/f:0/i:5']) assert.equal(parseKey(bad), null, bad);
});

test('keys: place chain is region/system/place, or the place alone without a region or system', () => {
  assert.deepEqual(placeChain({ id: 5, systemId: 7, regionId: 9 }), [{ kind: 'r', n: 9 }, { kind: 's', n: 7 }, { kind: 'p', n: 5 }]);
  assert.deepEqual(placeChain({ id: 5, systemId: null, regionId: null }), [{ kind: 'p', n: 5 }]);
  assert.deepEqual(placeChain({ id: 5, systemId: 7, regionId: null }), [{ kind: 'p', n: 5 }]);
});

test('keys: only owner, region, system and place keys persist (tree:open)', () => {
  assert.ok(isPersistentKey('r:1') && isPersistentKey('r:1/s:2/p:3') && isPersistentKey('o:4/r:1/s:2/p:3'));
  assert.ok(!isPersistentKey('r:1/s:2/p:3/f:0') && !isPersistentKey('p:3/f:0/i:0:5') && !isPersistentKey('zzz'));
  assert.deepEqual(persistentKeys(['r:1', 'r:1/s:2/p:3/f:0', 'p:9', 'p:9/f:1/i:0:2', 'bad']), ['r:1', 'p:9']);
});

test('expand state: open, close, close under a prefix, persistent subset', () => {
  const e = new ExpandState();
  e.set('r:1', true); e.set('r:1/s:2', true); e.set('r:1/s:2/p:3/f:0', true); e.set('r:10', true);
  assert.ok(e.isOpen('r:1') && !e.isOpen('r:1/s:3'));
  e.closeUnder('r:1');
  assert.ok(e.isOpen('r:1') && !e.isOpen('r:1/s:2') && !e.isOpen('r:1/s:2/p:3/f:0') && e.isOpen('r:10'), 'r:10 is not under r:1/');
  e.set('r:1', false);
  assert.deepEqual(e.persistent(), ['r:10']);
});

test('ordering: folders first, then by value descending, NaN last, ties by row', () => {
  const rows = [
    { folder: false, value: 5, row: 1 }, { folder: true, value: 1, row: 2 }, { folder: false, value: NaN, row: 3 },
    { folder: false, value: 50, row: 4 }, { folder: true, value: 9, row: 5 }, { folder: false, value: 5, row: 0 },
  ];
  rows.sort(compareChildren);
  assert.deepEqual(rows.map(r => r.row), [5, 2, 4, 0, 1, 3]);
});

test('volume: packaged for stacks when the pack has it, full for singletons, 0 for an unknown type', () => {
  const t = { name: 'x', group: null, category: null, volume: 100, packaged: 10, rank: 0 };
  assert.equal(rowVolume(3, true, t), 300);
  assert.equal(rowVolume(3, false, t), 30);
  assert.equal(rowVolume(3, false, { ...t, packaged: null }), 300);
  assert.equal(rowVolume(3, true, undefined), 0);
});

test('describeTotals: n items, ISK and volume; unpriced rows never add a 0 value; tooltip names unpriced rows', () => {
  const d = describeTotals({ items: 41, value: 1_500_000, unpriced: 0, volume: 12.5 }, true);
  assert.equal(d.meta, '41 items · 1.5 M ISK · 12.5 m³');
  assert.equal(d.title, '');
  assert.equal(describeTotals({ items: 1, value: 0, unpriced: 1, volume: 0 }, false).meta, '1 item · –');
  assert.equal(describeTotals({ items: 4, value: 10, unpriced: 3, volume: 0 }, false).title, '3 without a price');
});

// ---- place mode on the hand fixture ----
test('place mode: regions first, then places without a region at level 1; levels and sets', () => {
  const t = new TreeRunner(fixtureSet(), ctx);
  const w = win(t);
  assert.deepEqual(labels(w), ['The Forge', 'Unknown place 1020000000001', 'Unknown place 1100', 'Unknown place 1101']);
  assert.equal(w.rows[0]!.key, `r:${FORGE}`);
  assert.equal(w.rows[1]!.level, 1);
  assert.ok(w.rows.every(r => r.level === 1));
  assert.deepEqual(w.rows.map(r => r.posInSet), w.rows.map((_, i) => i + 1));
  assert.ok(w.rows.every(r => r.setSize === w.rows.length));
  assert.equal(w.total, w.rows.length);
});

test('place mode: region > system > place > flag folder > container > flag folder > items, keyed by path', () => {
  const c = fixtureSet();
  const t = new TreeRunner(c, ctx);
  const rKey = `r:${FORGE}`, sKey = `${rKey}/s:${SYSTEM}`, pKey = `${sKey}/p:${JITA}`;
  open(t, rKey);
  let w = win(t);
  assert.equal(w.rows[1]!.key, sKey); assert.equal(w.rows[1]!.label, 'Jita'); assert.equal(w.rows[1]!.level, 2);
  open(t, sKey);
  w = win(t);
  const jita = find(w, 'Jita IV - Moon 4');
  assert.equal(jita.key, pKey); assert.equal(jita.level, 3); assert.ok(jita.folder);
  assert.ok(w.rows.some(r => r.label === 'In space' && r.key === `${sKey}/p:${SYSTEM}`), 'the in-space root is a place under its system');
  open(t, pKey);
  w = win(t);
  const hangar = find(w, 'Hangar'), safety = find(w, 'Asset Safety');
  assert.equal(hangar.level, 4); assert.ok(hangar.folder); assert.ok(!hangar.open);
  assert.ok(hangar.key.startsWith(`${pKey}/f:`));
  // open the Hangar folder: containers/ships first (value desc), then stacks
  open(t, hangar.key);
  w = win(t);
  const kids = w.rows.slice(w.rows.findIndex(r => r.key === hangar.key) + 1).filter(r => r.level === 5);
  const firstStack = kids.findIndex(r => !r.folder);
  assert.ok(firstStack > 0 && kids.slice(0, firstStack).every(r => r.folder) && kids.slice(firstStack).every(r => !r.folder), 'folders before stacks');
  assert.ok(safety.key !== hangar.key);
  const mammoth = kids.find(r => r.label === 'Mammoth');
  assert.ok(mammoth && mammoth.folder && mammoth.key.startsWith(`${hangar.key}/i:`));
  // the Mammoth holds 2 stacks, both flagged Cargo: one flag folder
  open(t, mammoth.key);
  w = win(t);
  const at = w.rows.findIndex(r => r.key === mammoth.key);
  const cargo = w.rows[at + 1]!;
  assert.equal(cargo.label, 'Cargo'); assert.equal(cargo.level, 6); assert.equal(cargo.meta.split(' · ')[0], '2 items');
});

/** Oracle: the rows under a root-level flag, counted by walking parents. */
function oracleHangar(c: ColumnSet, rootId: number, flagLabel: string): { items: number; value: number } {
  let items = 0, value = 0;
  for (let r = 0; r < c.length; r++) {
    let top = r;
    while (c.parent[top]! >= 0) top = c.parent[top]!;
    if (c.roots[c.root[top]!]!.id === rootId && c.flags[c.flag[top]!]!.label === flagLabel) { items++; value += c.value[r]!; }
  }
  return { items, value };
}

test('folder totals count every descendant row (P1-D14) and match an oracle; place, system and region add up', () => {
  const c = fixtureSet();
  const t = new TreeRunner(c, ctx);
  const rKey = `r:${FORGE}`, sKey = `${rKey}/s:${SYSTEM}`, pKey = `${sKey}/p:${JITA}`;
  open(t, rKey, sKey, pKey);
  const w = win(t);
  const hangar = find(w, 'Hangar');
  const want = oracleHangar(c, JITA, 'Hangar');
  assert.ok(want.items > 20, 'the fixture has a deep chain');
  const [n, isk] = hangar.meta.split(' · ');
  assert.equal(n, `${want.items} items`);
  assert.ok(isk!.endsWith('ISK'));
  const sys = w.rows.find(r => r.key === sKey)!;
  const jita = w.rows.find(r => r.key === pKey)!;
  const inSpace = find(w, 'In space');
  const total = (m: string) => Number(m.split(' ')[0]!.replace(/,/g, ''));
  assert.equal(total(jita.meta), total(hangar.meta) + total(find(w, 'Asset Safety').meta));
  assert.equal(total(sys.meta), total(jita.meta) + total(inSpace.meta));
  assert.equal(total(w.rows.find(r => r.key === rKey)!.meta), total(sys.meta));
});

test('P1-D14: Ship hangar 41 items = 3 ships + 38 contents', () => {
  const rows: AssetRow[] = [];
  let id = 1;
  for (let s = 0; s < 3; s++) {
    const ship = id++;
    rows.push({ item_id: ship, type_id: T.mammoth, quantity: 1, location_id: JITA, location_type: 'station', location_flag: 'ShipHangar', is_singleton: true });
    const inside = s === 0 ? 38 : 0;
    for (let k = 0; k < inside; k++) rows.push({ item_id: id++, type_id: T.tritanium, quantity: 5, location_id: ship, location_type: 'item', location_flag: 'Cargo', is_singleton: false });
  }
  const c = new ColumnSet(rows.length); places(c); holders(c, ['Alice']); typesFor(c); load(c, 0, rows);
  const t = new TreeRunner(c, ctx);
  open(t, `r:${FORGE}`, `r:${FORGE}/s:${SYSTEM}`, `r:${FORGE}/s:${SYSTEM}/p:${JITA}`);
  const f = find(win(t), 'Ship hangar');
  assert.equal(f.meta.split(' · ')[0], '41 items');
  open(t, f.key);
  const ship = win(t).rows.find(r => r.label === 'Mammoth' && r.folder)!;
  assert.equal(ship.meta.split(' · ')[0], '38 items', 'a ship row shows its contents');
});

test('unpriced rows are counted in the tooltip and add no value', () => {
  const rows = generate(60, 3).filter(r => r.location_type === 'station').slice(0, 10);
  const c = new ColumnSet(rows.length); places(c); holders(c, ['Alice']); typesFor(c);
  load(c, 0, rows.map(r => ({ ...r, location_id: JITA })));
  c.value[0] = NaN; c.value[1] = NaN;
  const t = new TreeRunner(c, ctx);
  open(t, `r:${FORGE}`, `r:${FORGE}/s:${SYSTEM}`);
  const place = find(win(t), 'Jita IV - Moon 4');
  assert.equal(place.title, '2 without a price');
  let sum = 0;
  for (let r = 0; r < c.length; r++) if (!Number.isNaN(c.value[r]!)) sum += c.value[r]!;
  assert.equal(place.meta, describeTotals({ items: c.length, value: sum, unpriced: 2, volume: volumeOf(c) }, true).meta);
});
function volumeOf(c: ColumnSet): number {
  let v = 0;
  for (let r = 0; r < c.length; r++) v += rowVolume(c.quantity[r]!, (c.bits[r]! & BIT_SINGLETON) !== 0, c.types.get(c.typeId[r]!));
  return v;
}

test('rows without a region sit at level 1 after the regions, in label order', () => {
  const t = new TreeRunner(fixtureSet(), ctx);
  const w = win(t);
  const i = w.rows.findIndex(r => r.key.startsWith('p:'));
  assert.ok(i > 0);
  assert.ok(w.rows.slice(0, i).every(r => r.key.startsWith('r:')));
  const rest = w.rows.slice(i).map(r => r.label);
  assert.deepEqual(rest, [...rest].sort());
});

test('windows: start, count, clamp; total follows open state; collapse hides rows', () => {
  const t = new TreeRunner(fixtureSet(), ctx);
  const closed = win(t).total;
  open(t, `r:${FORGE}`);
  assert.equal(win(t).total, closed + 1);
  const a = win(t, 0, 2), b = win(t, 1, 2);
  assert.equal(a.rows.length, 2);
  assert.equal(a.rows[1]!.key, b.rows[0]!.key);
  assert.equal(win(t, 1000, 5).rows.length, 0);
  assert.equal(win(t, 1000, 5).total, closed + 1);
  assert.equal(drain(t.toggle(`r:${FORGE}`, false)), true);
  assert.equal(win(t).total, closed);
  assert.equal(drain(t.toggle('r:424242', true)), false, 'unknown key');
  assert.equal(drain(t.toggle('zzz', true)), false, 'unparsable key');
});

test('leaf rows carry the price state index of their row (S24 marks); folders carry none', () => {
  const c = fixtureSet();
  c.priceState.fill(PRICE_STATES.indexOf('stale'));
  const t = new TreeRunner(c, ctx);
  drain(t.expandAll());
  const w = win(t, 0, MAX_WINDOW);
  const leaves = w.rows.filter(r => !r.folder), folders = w.rows.filter(r => r.folder);
  assert.ok(leaves.length > 0 && folders.length > 0);
  assert.ok(leaves.every(r => r.ps === PRICE_STATES.indexOf('stale')), 'every leaf');
  assert.ok(folders.every(r => r.ps === undefined), 'no folder');
  c.priceState[c.length - 1] = PRICE_STATES.indexOf('custom');
  t.invalidate();
  assert.ok(win(t, 0, MAX_WINDOW).rows.every(r => r.folder || r.ps !== undefined));
});

test('expand all opens every folder below a node; collapse all closes them again', () => {
  const t = new TreeRunner(fixtureSet(), ctx);
  const closed = win(t).total;
  assert.equal(drain(t.toggle(`r:${FORGE}`, true, true)), true);
  const all1 = win(t, 0, MAX_WINDOW);
  assert.ok(all1.total > closed + 20);
  assert.ok(all1.rows.filter(r => r.key.startsWith(`r:${FORGE}`)).every(r => !r.folder || r.open), 'every folder below the region is open');
  assert.equal(drain(t.toggle(`r:${FORGE}`, false, true)), true);
  assert.equal(win(t).total, closed);
  drain(t.expandAll());
  assert.ok(win(t).total >= all1.total);
  t.collapseAll();
  assert.equal(win(t).total, closed);
});

test('open keys survive a rebuild (prices changed) and totals follow the new values', () => {
  const c = fixtureSet();
  const t = new TreeRunner(c, ctx);
  open(t, `r:${FORGE}`, `r:${FORGE}/s:${SYSTEM}`);
  const before = find(win(t), 'Jita IV - Moon 4').meta;
  for (let r = 0; r < c.length; r++) c.value[r] = c.value[r]! * 2;
  t.invalidate();
  const w = win(t);
  assert.notEqual(find(w, 'Jita IV - Moon 4').meta, before);
  assert.ok(w.rows.some(r => r.key === `r:${FORGE}/s:${SYSTEM}/p:${JITA}`));
});

// ---- owner mode ----
test('owner mode: owner > region > system > place; owner totals have no volume; old data is flagged', () => {
  const c = new ColumnSet(400);
  places(c);
  c.setHolder({ idx: 0, ownerId: 9100, name: 'Zed', attention: false, dataAsOf: null });
  c.setHolder({ idx: 1, ownerId: 9101, name: 'Alice', attention: false, dataAsOf: ctx.time.now - 3 * 3600_000 });
  c.setHolder({ idx: 2, ownerId: 9102, name: 'Empty', attention: false, dataAsOf: null });
  typesFor(c);
  load(c, 0, generate(150, 1).map(r => ({ ...r, location_id: r.location_type === 'station' ? JITA : r.location_id })));
  load(c, 1, generate(100, 2).map(r => ({ ...r, location_id: r.location_type === 'station' ? JITA : r.location_id })));
  const t = new TreeRunner(c, ctx);
  t.setMode('owner');
  let w = win(t);
  assert.deepEqual(labels(w), ['Alice', 'Zed'], 'owners by name; an owner with no rows has no node');
  assert.equal(w.rows[0]!.key, 'o:9101');
  assert.ok(w.rows[0]!.meta.startsWith('100 items · ') && !w.rows[0]!.meta.includes('m³'));
  assert.ok(w.rows[0]!.meta.includes('data from '), w.rows[0]!.meta);
  assert.ok(!w.rows[1]!.meta.includes('data from'));
  open(t, 'o:9101', `o:9101/r:${FORGE}`, `o:9101/r:${FORGE}/s:${SYSTEM}`);
  w = win(t);
  const jita = find(w, 'Jita IV - Moon 4');
  assert.equal(jita.key, `o:9101/r:${FORGE}/s:${SYSTEM}/p:${JITA}`);
  assert.equal(jita.level, 4);
  // only this owner's rows
  assert.equal(Number(jita.meta.split(' ')[0]), 100 - unknownRoots(c, 1));
  t.setMode('place');
  assert.equal(win(t).rows[0]!.key.startsWith('r:'), true);
});
function unknownRoots(c: ColumnSet, holder: number): number {
  const s = c.segment(holder)!;
  let n = 0;
  for (let r = s.start; r < s.end; r++) {
    let top = r;
    while (c.parent[top]! >= 0) top = c.parent[top]!;
    if (c.roots[c.root[top]!]!.id !== JITA) n++;
  }
  return n;
}

// ---- node_total rows ----
test('holderTotals: root nodes and container nodes of one holder match an oracle; container totals are their contents', () => {
  const c = fixtureSet();
  const t = new TreeRunner(c, ctx);
  const nodes = drain(t.holderTotals(0));
  const jita = nodes.find(n => n.kind === 'root' && n.id === JITA)!;
  assert.equal(jita.items, oracleHangar(c, JITA, 'Hangar').items + oracleHangar(c, JITA, 'Asset Safety').items);
  assert.ok(jita.volume > 0 && jita.unpriced === 0);
  const mammoth = nodes.find(n => n.kind === 'item' && n.id === 1001)!;
  assert.equal(mammoth.items, 2);
  assert.equal(mammoth.value, (40000 + 900) * 10);
  assert.equal(nodes.find(n => n.kind === 'item' && n.id === 1003)!.items, 3, 'depth-3 container: two containers and a stack');
  assert.ok(!nodes.some(n => n.kind === 'item' && n.id === 1011), 'a stack is not a container node');
  assert.equal(new Set(nodes.map(n => `${n.kind}:${n.id}`)).size, nodes.length);
  assert.deepEqual(drain(t.holderTotals(7)), [], 'a holder with no rows');
});

test('holderTotals: other holders are not counted', () => {
  const c = new ColumnSet(300);
  places(c); holders(c, ['A', 'B']); typesFor(c);
  load(c, 0, generate(100, 4).filter(r => r.location_type === 'station').map(r => ({ ...r, location_id: JITA })));
  load(c, 1, generate(100, 5).filter(r => r.location_type === 'station').map(r => ({ ...r, location_id: JITA })));
  const t = new TreeRunner(c, ctx);
  const a = drain(t.holderTotals(0)).find(n => n.kind === 'root')!;
  assert.equal(a.items, c.segment(0)!.end - c.segment(0)!.start);
});

// ---- item keys survive a swap, display labels, lazy nodes ----
const stackRow = (id: number, loc: number, flag: string, type: number = T.tritanium, locType: AssetRow['location_type'] = 'item'): AssetRow =>
  ({ item_id: id, type_id: type, quantity: 5, location_id: loc, location_type: locType, location_flag: flag, is_singleton: false });
const boxRow = (id: number, flag = 'Hangar'): AssetRow =>
  ({ item_id: id, type_id: T.cargoContainer, quantity: 1, location_id: JITA, location_type: 'station', location_flag: flag, is_singleton: true });

test('F5a B2b: a swap of holder A moves the rows of holder B, yet the open container of B stays open (item keys are holder + item id)', () => {
  const c = new ColumnSet(400); places(c); holders(c, ['Alice', 'Bob']); typesFor(c);
  load(c, 0, characterA());
  load(c, 1, [boxRow(5000), stackRow(5001, 5000, 'Unlocked'), stackRow(5002, 5000, 'Unlocked'), stackRow(5003, JITA, 'Hangar', T.pyerite, 'station')]);
  const rowOfBox = c.findRow(1, 5000);
  const t = new TreeRunner(c, ctx);
  const rKey = `r:${FORGE}`, sKey = `${rKey}/s:${SYSTEM}`, pKey = `${sKey}/p:${JITA}`;
  open(t, rKey, sKey, pKey);
  const hangar = find(win(t), 'Hangar');
  const boxKey = `${hangar.key}/i:1:5000`;
  open(t, hangar.key, boxKey);
  const before = win(t);
  const at = before.rows.findIndex(r => r.key === boxKey);
  assert.ok(at >= 0 && before.rows[at]!.open, 'the container of Bob is open');
  assert.equal(before.rows[at + 1]!.label, 'Unlocked');

  // Alice's hourly swap: her rows go, the same rows come back at the tail; Bob's rows move up.
  c.dropHolder(0);
  load(c, 0, characterA());
  assert.notEqual(c.findRow(1, 5000), rowOfBox, 'the row of the container moved');
  t.invalidate();
  const after = win(t);
  const at2 = after.rows.findIndex(r => r.key === boxKey);
  assert.ok(at2 >= 0, 'the same key names the same container');
  assert.ok(after.rows[at2]!.open, 'it is still open');
  assert.equal(after.rows[at2 + 1]!.label, 'Unlocked');
  assert.equal(after.rows[at2 + 1]!.meta.split(' · ')[0], '2 items');
  assert.deepEqual(t.expand.persistent().sort(), [rKey, sKey, pKey].sort(), 'only o, r, s and p keys persist');
  // a key of a dropped item names no folder
  assert.equal(drain(t.toggle(`${hangar.key}/i:1:999999`, true)), false);
  assert.equal(drain(t.toggle(`${hangar.key}/i:7:5000`, true)), false, 'a holder with no rows');
  assert.equal(drain(t.toggle(`${hangar.key}/i:0:5000`, true)), false, 'the item belongs to another holder');
});

test('F5a B3: flag folders show display labels made from RAW ESI flag names', () => {
  const rows: AssetRow[] = [
    boxRow(1, 'ShipHangar'), stackRow(2, 1, 'HiSlot0', T.shieldExtender), stackRow(3, JITA, 'CorpSAG1', T.tritanium, 'station'),
    stackRow(4, JITA, 'SpecializedOreHold', T.pyerite, 'station'),
  ];
  const c = new ColumnSet(10); places(c); holders(c, ['Alice']); typesFor(c); load(c, 0, rows);
  assert.deepEqual(c.flags.map(f => f.label), ['Ship hangar', 'High slot 1', 'Division 1', 'Specialized ore hold']);
  const t = new TreeRunner(c, ctx);
  const rKey = `r:${FORGE}`, sKey = `${rKey}/s:${SYSTEM}`, pKey = `${sKey}/p:${JITA}`;
  open(t, rKey, sKey, pKey);
  const w = win(t);
  assert.deepEqual(w.rows.filter(r => r.level === 4).map(r => r.label), ['Division 1', 'Ship hangar', 'Specialized ore hold']);
  const ship = find(w, 'Ship hangar');
  open(t, ship.key);
  const box = win(t).rows.find(r => r.level === 5)!;
  open(t, box.key);
  assert.ok(win(t).rows.some(r => r.label === 'High slot 1' && r.level === 6));
});

/** Forces garbage collection from a test (node --test starts no --expose-gc). */
function gcFn(): () => void { v8.setFlagsFromString('--expose-gc'); return vm.runInNewContext('gc') as () => void; }

test('F5a B5: a folder of 200 000 children builds nodes for the requested window only; the heap stays small and the first window is fast', () => {
  const n = 200_000;
  const rows: AssetRow[] = [];
  for (let i = 0; i < n; i++) rows.push(stackRow(100_000 + i, JITA, 'Hangar', i % 2 ? T.tritanium : T.pyerite, 'station'));
  for (const id of [10, 11, 12]) { rows.push(boxRow(id)); for (let k = 0; k < 5; k++) rows.push(stackRow(id * 100 + k, id, 'Unlocked')); }
  const c = new ColumnSet(rows.length); places(c); holders(c, ['A']); typesFor(c); load(c, 0, rows);
  const t = new TreeRunner(c, ctx);
  const rKey = `r:${FORGE}`, sKey = `${rKey}/s:${SYSTEM}`, pKey = `${sKey}/p:${JITA}`;
  open(t, rKey, sKey, pKey);
  const hangar = find(win(t), 'Hangar');
  const gc = gcFn();
  gc();
  const heap0 = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  open(t, hangar.key);
  const top = win(t);
  const ms = performance.now() - t0;
  gc();
  const grown = process.memoryUsage().heapUsed - heap0;
  console.log(`F5a tree: open of a 200 000-child folder + first window ${ms.toFixed(1)} ms, heap +${(grown / 1e6).toFixed(1)} MB`);
  assert.equal(top.rows.length, MAX_WINDOW);
  assert.equal(top.total, 4 + n + 3);
  assert.ok(grown < 10e6, `heap grew by ${(grown / 1e6).toFixed(1)} MB`);
  assert.ok(ms < 1500, `${ms} ms`);

  // a container child opens in place: its flag folder follows it, the window after it goes on with the next child
  const box = top.rows[4]!;
  assert.ok(box.folder && box.level === 5);
  open(t, box.key);
  const w2 = win(t);
  assert.equal(w2.total, top.total + 1);
  assert.equal(w2.rows[4]!.key, box.key);
  assert.equal(w2.rows[5]!.label, 'Unlocked'); assert.equal(w2.rows[5]!.level, 6);
  assert.ok(w2.rows[6]!.folder && w2.rows[6]!.level === 5 && w2.rows[6]!.posInSet === 2);
  const last = win(t, w2.total - 1, 5);
  assert.equal(last.rows.length, 1);
  assert.equal(last.rows[0]!.posInSet, n + 3);
  assert.equal(last.rows[0]!.setSize, n + 3);

  // Expand all builds nodes for folders only, never for the 200 000 stacks
  drain(t.expandAll());
  gc();
  const grown2 = process.memoryUsage().heapUsed - heap0;
  assert.ok(grown2 < 10e6, `heap grew by ${(grown2 / 1e6).toFixed(1)} MB after Expand all`);
  const all = win(t);
  assert.equal(all.total, 4 + n + 3 + 3 /* the Unlocked folders */ + 15 /* their stacks */);
  assert.ok(all.rows.slice(0, 20).every(r => r.folder || r.level === 7), 'the three containers open with their stacks');
});

// ---- generator behaviour and large trees ----
test('generators yield every 4096 rows while the index and totals are built', () => {
  const n = 3 * YIELD_EVERY + 100;
  const rows = generate(n, 6);
  const c = new ColumnSet(n); places(c); holders(c, ['A']); typesFor(c);
  load(c, 0, rows.map(r => ({ ...r, location_id: r.location_type === 'station' ? JITA : r.location_id })));
  const t = new TreeRunner(c, ctx);
  let yields = 0;
  const g = t.window(0, 10);
  for (;;) { const r = g.next(); if (r.done) break; yields++; }
  assert.ok(yields >= 3, `yielded ${yields} times`);
  yields = 0;
  const g2 = t.window(0, 10); // built: no more yields
  for (;;) { const r = g2.next(); if (r.done) break; yields++; }
  assert.equal(yields, 0);
});

test('L5: a node with 50 000 children serves windows of at most 200 rows (MAX_TREE_WINDOW)', () => {
  const n = 50_000;
  const rows: AssetRow[] = [];
  for (let i = 0; i < n; i++) rows.push({ item_id: 100 + i, type_id: i % 2 ? T.tritanium : T.pyerite, quantity: 1 + (i % 97), location_id: JITA, location_type: 'station', location_flag: 'Hangar', is_singleton: false });
  const c = new ColumnSet(n); places(c); holders(c, ['A']); typesFor(c); load(c, 0, rows);
  const t = new TreeRunner(c, ctx);
  open(t, `r:${FORGE}`, `r:${FORGE}/s:${SYSTEM}`, `r:${FORGE}/s:${SYSTEM}/p:${JITA}`);
  const hangar = find(win(t), 'Hangar');
  assert.equal(hangar.meta.split(' · ')[0], '50,000 items');
  const t0 = performance.now();
  open(t, hangar.key);
  const top = win(t);
  const ms = performance.now() - t0;
  console.log(`L5 tree: open of a 50 000-children folder + first window ${ms.toFixed(1)} ms (target 200 ms)`);
  assert.equal(top.rows.length, MAX_WINDOW);
  assert.equal(top.total, 4 + 50_000, 'region, system, place, folder, then the children');
  const mid = win(t, 25_000, 500);
  assert.equal(mid.rows.length, MAX_TREE_WINDOW, 'a window never exceeds 200 rows');
  assert.ok(mid.rows.every(r => r.level === 5 && r.setSize === 50_000));
  assert.equal(mid.rows[0]!.posInSet, 25_000 - 4 + 1);
  // value descending: the first stacks are the largest quantities
  const v = (r: TreeRowOut) => Number(r.meta.split(' · ')[0]!.replace(/,/g, ''));
  assert.ok(v(top.rows[4]!) >= v(top.rows[40]!));
  const last = win(t, top.total - 1, 5);
  assert.equal(last.rows.length, 1);
  assert.equal(last.rows[0]!.posInSet, 50_000);
});

test('folder rows that are items (a ship, a container) carry their type for the picture; places, flags and owners none', () => {
  const t = new TreeRunner(fixtureSet(), ctx);
  const rKey = `r:${FORGE}`, sKey = `${rKey}/s:${SYSTEM}`, pKey = `${sKey}/p:${JITA}`;
  open(t, rKey, sKey, pKey);
  let w = win(t);
  const hangar = find(w, 'Hangar');
  open(t, hangar.key);
  w = win(t);
  const mammoth = find(w, 'Mammoth');
  assert.ok(mammoth.folder);
  assert.equal(typeof mammoth.typeId, 'number');
  assert.equal(mammoth.variant, 'icon');
  for (const r of w.rows.filter((x) => x.folder && x.key !== mammoth.key && !x.key.includes('/i:'))) assert.equal(r.typeId, undefined, r.label);
});
