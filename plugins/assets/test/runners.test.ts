// The real query and tree runners behind ListEngine, end to end on a generated fixture: load, search, sort, window,
// tree modes, toggle, holder totals, detail, and the caches (ranks, narrowing, tree) after labels, swaps and prices change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BIT_COPY, BIT_SINGLETON } from '../src/worker/columns.js';
import { ListEngine } from '../src/worker/engine.js';
import { createQueryRunner, createTreeRunner } from '../src/worker/runners.js';
import type { HolderChunkMsg, Msg, PlaceRootMsg, RowOut, TotalsMsg, TreeRowsMsg, WorkerMsg } from '../src/worker/protocol.js';
import { characterA, generate, type AssetRow } from './fixtures/assets.js';
import { STATION_IDS, T, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const NOW = 1_800_000_000_000;
const SYSTEMS = [30000142, 30002187, 30002659, 30002510, 30002053];
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const init: Msg = { type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW };

/** Roots as the page sends them: every station of the fixture gets a label and a system. */
function places(rename: Record<number, string> = {}): Msg {
  const roots: PlaceRootMsg[] = STATION_IDS.map((id, i) => ({ id, kind: 'station', label: rename[id] ?? `Station ${String(i).padStart(2, '0')}`, systemId: SYSTEMS[i % SYSTEMS.length]! }));
  return { type: 'places', roots };
}

/** ESI-shape rows -> one chunk of a holder. Parents come before children in the fixture, but the chunk sorts by item id like the loader. */
function chunk(holder: number, rows: AssetRow[], flags: string[]): HolderChunkMsg {
  const sorted = [...rows].sort((a, b) => a.item_id - b.item_id);
  const by = new Map(sorted.map(r => [r.item_id, r]));
  const info = sorted.map(r => {
    let cur = r, depth = 0;
    for (let up = by.get(cur.location_id); up && depth < 18; up = by.get(cur.location_id)) { cur = up; depth++; }
    return { root: cur.location_id, depth };
  });
  const fresh: string[] = [];
  const idx = sorted.map(r => { // RAW ESI flag names, as the page sends them
    let i = flags.indexOf(r.location_flag);
    if (i < 0) { i = flags.length; flags.push(r.location_flag); fresh.push(r.location_flag); }
    return i;
  });
  const n = sorted.length;
  return {
    type: 'holder-chunk', gen: 1, holder,
    itemId: Float64Array.from(sorted, r => r.item_id), typeId: Int32Array.from(sorted, r => r.type_id), quantity: Float64Array.from(sorted, r => r.quantity),
    locationId: Float64Array.from(sorted, r => r.location_id), rootId: Float64Array.from(info, x => x.root), rootType: new Uint8Array(n),
    flag: Uint16Array.from(idx), flagNames: fresh,
    bits: Uint8Array.from(sorted, r => (r.is_singleton ? BIT_SINGLETON : 0) | (r.is_blueprint_copy ? BIT_COPY : 0)), depth: Uint8Array.from(info, x => x.depth), names: [],
  };
}

const prices = (): Msg => ({
  type: 'prices', typeIds: Int32Array.of(T.tritanium, T.pyerite, T.mexallon, T.isogen, T.nocxium, T.laser, T.rifter),
  average: Float64Array.of(5, 9, 70, 120, 1500, 40000, 400000), adjusted: Float64Array.of(4, 8, 60, 100, 1400, 30000, 300000),
  fetchedAt: NOW, staleHours: 24, failed: false, custom: [],
});

interface Rig { e: ListEngine; flags: string[]; A: AssetRow[]; B: AssetRow[]; gen: number }

function rig(a: AssetRow[] = generate(2000, 1), b: AssetRow[] = generate(1000, 2)): Rig {
  const e = new ListEngine(createQueryRunner(), createTreeRunner());
  const r: Rig = { e, flags: [], A: a, B: b, gen: 10 };
  e.run(init);
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW }, { idx: 1, ownerId: 9002, name: 'Beta', attention: false, dataAsOf: NOW }] });
  e.run(places());
  e.run({ type: 'prices', typeIds: new Int32Array(0), average: new Float64Array(0), adjusted: new Float64Array(0), fetchedAt: null, staleHours: 24, failed: false, custom: [] });
  e.run({ type: 'load-begin', gen: 1, total: a.length + b.length });
  e.run(chunk(0, a, r.flags));
  e.run(chunk(1, b, r.flags));
  e.run({ type: 'load-end', gen: 1 });
  return r;
}

function one<K extends WorkerMsg['type']>(replies: WorkerMsg[], type: K): Extract<WorkerMsg, { type: K }> {
  const m = replies.find(x => x.type === type);
  assert.ok(m, `no ${type} in ${JSON.stringify(replies.map(x => x.type))}`);
  return m as Extract<WorkerMsg, { type: K }>;
}

const query = (r: Rig, search: string | undefined, sort: { col: string; dir: 'asc' | 'desc' }[]): { count: number } =>
  one(r.e.run({ type: 'query', gen: ++r.gen, ...(search === undefined ? {} : { search }), sort }), 'result');
const windowOf = (r: Rig, cols: string[], start = 0, count = 80): RowOut[] => one(r.e.run({ type: 'window', gen: ++r.gen, start, count, cols }), 'rows').rows;
const treeWindow = (r: Rig, start = 0, count = 80): TreeRowsMsg => one(r.e.run({ type: 'tree-window', gen: ++r.gen, start, count }), 'tree-rows');
const totals = (r: Rig, holder: number): TotalsMsg => one(r.e.run({ type: 'holder-totals', gen: ++r.gen, holder }), 'totals');

test('M2 #9b: the real QueryRunner yields on the 4096-row scan: a 2 * 4096 + 10 row query yields a fixed number of times', () => {
  const st = STATION_IDS[0]!;
  const n = 4096 * 2 + 10;
  const rows: AssetRow[] = Array.from({ length: n }, (_, i) => ({ item_id: i + 1, type_id: T.tritanium, quantity: 1, location_id: st, location_type: 'station', location_flag: 'Hangar', is_singleton: false }));
  const r = rig(rows, []);
  const g = r.e.handle({ type: 'query', gen: ++r.gen, sort: [{ col: 'itemId', dir: 'asc' }] });
  let yields = 0;
  for (;;) { const s = g.next(); if (s.done) { assert.equal((s.value.find(x => x.type === 'result') as { count: number }).count, n); break; } yields++; }
  assert.equal(yields, 3, `yields: ${yields}`); // two in the scan (rows 4096 and 8192) and one after the filter
});

test('load, search and sort by name: only matching rows, in order, with the grid cells of format-rows', () => {
  const r = rig();
  const all = [...r.A, ...r.B];
  const res = query(r, 'tritanium', [{ col: 'name', dir: 'asc' }]);
  assert.equal(res.count, all.filter(x => x.type_id === T.tritanium).length);
  const rows = windowOf(r, ['name', 'quantity', 'owner']);
  assert.equal(rows.length, 80);
  assert.ok(rows.every(x => x.cells[0] === 'Tritanium'));
  assert.ok(rows.every(x => x.cells[2] === 'Alpha' || x.cells[2] === 'Beta'));
  const ids = rows.map(x => x.itemId);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'equal names tie by item id');
  const byQty = query(r, 'tritanium', [{ col: 'quantity', dir: 'desc' }]);
  assert.equal(byQty.count, res.count);
  const q2 = windowOf(r, ['quantity']).map(x => r.e.cols.quantity[x.row]!);
  assert.deepEqual(q2, [...q2].sort((a, b) => b - a));
});

test('F5a B3: the grid cell, the tree folder and the search all use the display label of a RAW ESI flag name', () => {
  const st = STATION_IDS[0]!;
  const row = (id: number, type: number, loc: number, flag: string, single: boolean): AssetRow =>
    ({ item_id: id, type_id: type, quantity: 1, location_id: loc, location_type: loc === st ? 'station' : 'item', location_flag: flag, is_singleton: single });
  const r = rig([row(1, T.mammoth, st, 'ShipHangar', true), row(2, T.shieldExtender, 1, 'HiSlot0', true), row(3, T.tritanium, st, 'CorpSAG1', false)], []);
  assert.deepEqual(r.e.cols.flags.map(f => f.label), ['Ship hangar', 'High slot 1', 'Division 1']);
  query(r, undefined, [{ col: 'itemId', dir: 'asc' }]);
  assert.deepEqual(windowOf(r, ['flag']).map(x => x.cells[0]), ['Ship hangar', 'High slot 1', 'Division 1']);
  // by label: the module sits in a ship that is in the Ship hangar (a row matches by the flag of its ancestors)
  assert.equal(query(r, 'ship hangar', [{ col: 'itemId', dir: 'asc' }]).count, 1);
  assert.equal(query(r, 'division 1', [{ col: 'itemId', dir: 'asc' }]).count, 0, 'the own flag of a row does not match');
  assert.equal(query(r, 'ShipHangar', [{ col: 'itemId', dir: 'asc' }]).count, 0, 'the raw name is not a label');
  const open = one(r.e.run({ type: 'tree-expand', gen: ++r.gen, all: true }), 'tree-rows');
  const labels = open.rows.map(x => x.label);
  assert.ok(labels.includes('Ship hangar') && labels.includes('High slot 1') && labels.includes('Division 1'), labels.join(' | '));
  assert.ok(!labels.some(l => /Hangar|Slot|CorpSAG/.test(l) && l !== 'Ship hangar' && l !== 'High slot 1'), 'no raw name');
});

test('search finds a station by its system and region name (geo names come from the universe pack)', () => {
  const r = rig();
  const forge = r.A.concat(r.B).filter(x => x.location_type === 'station' && STATION_IDS.indexOf(x.location_id) % 5 === 0).length;
  assert.ok(forge > 0);
  assert.ok(query(r, 'jita', [{ col: 'itemId', dir: 'asc' }]).count >= forge, 'system name matches the root');
  assert.ok(query(r, 'the forge', [{ col: 'itemId', dir: 'asc' }]).count >= forge, 'region name matches the root');
  assert.equal(query(r, 'no such thing anywhere', [{ col: 'itemId', dir: 'asc' }]).count, 0);
});

test('narrowing: a longer text after a swap with equal row count still reads the new rows', () => {
  const r = rig();
  query(r, 'tritaniu', [{ col: 'name', dir: 'asc' }]);
  const B2 = generate(1000, 3);
  r.e.run({ type: 'load-begin', gen: 2, total: B2.length });
  r.e.run({ type: 'holder-drop', holder: 1 });
  r.e.run(chunk(1, B2, r.flags));
  r.e.run({ type: 'load-end', gen: 2 });
  assert.equal(r.e.cols.length, r.A.length + B2.length);
  const want = [...r.A, ...B2].filter(x => x.type_id === T.tritanium).length;
  assert.equal(query(r, 'tritanium', [{ col: 'name', dir: 'asc' }]).count, want);
});

test('GP-I1: a prices message that moves rows across a value condition changes the answer of an identical re-query (no narrowing from stale values)', () => {
  const r = rig();
  const q = (): number => one(r.e.run({
    type: 'query', gen: ++r.gen, search: 'tritanium', sort: [{ col: 'itemId', dir: 'asc' }],
    conds: [{ k: 'filter', spec: { all: [{ col: 'value', cond: { type: 'number', op: '>', value: 0 } }] } }],
  }), 'result').count;
  const trit = [...r.A, ...r.B].filter(x => x.type_id === T.tritanium).length;
  assert.ok(trit > 0);
  assert.equal(q(), 0, 'no price book: every value is NaN, nothing passes');
  r.e.run(prices());
  assert.equal(q(), trit, 'the book prices tritanium: the identical query must see the new values');
  r.e.run({ ...prices(), average: Float64Array.of(0, 9, 70, 120, 1500, 40000, 400000), adjusted: Float64Array.of(0, 8, 60, 100, 1400, 30000, 300000) } as Msg);
  assert.equal(q(), 0, 'and the same when a row drops out');
});

test('GP-I1: a settings message keeps the identical re-query consistent with the repriced rows', () => {
  const r = rig();
  r.e.run(prices());
  const q = (): number => one(r.e.run({
    type: 'query', gen: ++r.gen, search: 'tritanium', sort: [{ col: 'itemId', dir: 'asc' }],
    conds: [{ k: 'filter', spec: { all: [{ col: 'value', cond: { type: 'number', op: '>', value: 0 } }] } }],
  }), 'result').count;
  const before = q();
  r.e.run({ type: 'settings', timeBasis: 'utc', staleHours: 1, now: NOW + 48 * 3_600_000 });
  assert.equal(q(), before, 'stale prices still count as values');
});

test('ranks: a renamed place re-sorts the list although no table changed its size', () => {
  const r = rig();
  const firstPlace = (): string => windowOf(r, ['place'], 0, 1)[0]!.cells[0]!;
  query(r, undefined, [{ col: 'place', dir: 'asc' }]);
  assert.equal(firstPlace(), 'Station 00');
  const last = STATION_IDS[STATION_IDS.length - 1]!;
  const used = r.e.cols.roots.some(x => x.id === last);
  assert.ok(used, 'the fixture uses the last station');
  r.e.run(places({ [last]: 'AAA first' }));
  query(r, undefined, [{ col: 'place', dir: 'asc' }]);
  assert.equal(firstPlace(), 'AAA first');
});

test('sort by price, system, region, single and copy', () => {
  const r = rig(characterA(), generate(500, 2));
  r.e.run(prices());
  query(r, undefined, [{ col: 'price', dir: 'desc' }]);
  const unit = (row: number): number => r.e.cols.value[row]! / r.e.cols.quantity[row]!;
  const byPrice = windowOf(r, ['price']).map(x => unit(x.row));
  const finite = byPrice.filter(v => !Number.isNaN(v));
  assert.deepEqual(finite, [...finite].sort((a, b) => b - a));
  assert.ok(finite.length > 10 && finite[0]! > finite[finite.length - 1]!);

  const uni = r.e.env.universe!;
  const sysName = (row: number): string => { const s = r.e.cols.roots[r.e.cols.root[row]!]!.systemId; return s === null ? '￿' : uni.system(s)!.name.toLowerCase(); };
  query(r, undefined, [{ col: 'system', dir: 'asc' }]);
  const sys = windowOf(r, ['system']).map(x => sysName(x.row));
  assert.deepEqual(sys, [...sys].sort());
  assert.equal(sys[0], 'amarr');

  query(r, undefined, [{ col: 'region', dir: 'desc' }]);
  const regs = windowOf(r, ['region']).map(x => x.cells[0]!);
  assert.equal(regs[0], 'The Forge', 'descending: The Forge sorts after Domain and Sinq Laison');
  assert.ok(regs.every(x => x !== ''));

  query(r, undefined, [{ col: 'copy', dir: 'desc' }]);
  assert.equal(windowOf(r, ['copy'], 0, 1)[0]!.itemId, 1031, 'the one blueprint copy comes first');
  query(r, undefined, [{ col: 'single', dir: 'desc' }]);
  const single = windowOf(r, ['single']).map(x => (r.e.cols.bits[x.row]! & BIT_SINGLETON) !== 0);
  assert.deepEqual(single, [...single].sort((a, b) => Number(b) - Number(a)));
  assert.ok(single[0]);
  query(r, undefined, [{ col: 'single', dir: 'asc' }]);
  assert.ok(!((r.e.cols.bits[windowOf(r, ['single'], 0, 1)[0]!.row]! & BIT_SINGLETON) !== 0));
});

test('window: slices of the order, empty without a query, cells follow the requested columns', () => {
  const e = new ListEngine(createQueryRunner(), createTreeRunner());
  assert.deepEqual(one(e.run({ type: 'window', gen: 1, start: 0, count: 5, cols: ['name'] }), 'rows').rows, []);
  const r = rig();
  query(r, undefined, [{ col: 'itemId', dir: 'asc' }]);
  const a = windowOf(r, ['itemId', 'name'], 0, 10), b = windowOf(r, ['itemId'], 5, 10);
  assert.equal(a.length, 10);
  assert.deepEqual(a.slice(5).map(x => x.itemId), b.slice(0, 5).map(x => x.itemId));
  assert.equal(a[0]!.cells[0], String(a[0]!.itemId));
  assert.equal(a[0]!.cells.length, 2);
  assert.ok(a.every(x => x.cells[1] !== ''));
});

test('tree: place mode lists regions first with names from the universe; toggle opens, expand-all opens everything', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  const top = treeWindow(r);
  assert.ok(top.total > 0 && top.rows.length > 0);
  assert.ok(top.rows.every(x => x.level === 1 && x.folder && !x.open));
  assert.ok(top.rows.some(x => x.label === 'The Forge'));
  assert.ok(top.rows.some(x => x.label === 'Domain'));
  const forge = top.rows.find(x => x.label === 'The Forge')!;
  const open = one(r.e.run({ type: 'tree-toggle', gen: ++r.gen, key: forge.key, open: true }), 'tree-rows');
  assert.ok(open.total > top.total);
  const rows = treeWindow(r, 0, 80).rows;
  assert.ok(rows.some(x => x.level === 2 && x.label === 'Jita'), 'a system node under the region');
  assert.ok(rows.some(x => x.key === forge.key && x.open));
  const all = one(r.e.run({ type: 'tree-toggle', gen: ++r.gen, key: forge.key, open: true, all: true }), 'tree-rows');
  assert.ok(all.total > open.total);
  assert.ok(treeWindow(r, 0, 80).rows.some(x => x.level >= 4), 'flag folders and items appear below the places');
});

test('tree: tree-expand opens every folder (all: true) or closes them all (all: false); the reply is window 0..200', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  const closed = treeWindow(r);
  const opened = one(r.e.run({ type: 'tree-expand', gen: ++r.gen, all: true }), 'tree-rows');
  assert.equal(opened.start, 0);
  assert.ok(opened.total > closed.total);
  assert.ok(opened.rows.length <= 200 && opened.rows.some(x => x.level >= 3));
  const shut = one(r.e.run({ type: 'tree-expand', gen: ++r.gen, all: false }), 'tree-rows');
  assert.equal(shut.total, closed.total);
  assert.ok(shut.rows.every(x => x.level === 1 && !x.open));
});

test('tree: owner mode puts the owners on level 1', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'owner' });
  const top = treeWindow(r);
  assert.deepEqual(top.rows.map(x => x.label), ['Alpha', 'Beta']);
  assert.ok(top.rows.every(x => x.level === 1));
});

test('holder-totals: root nodes add up to the rows of the holder; prices change the values', () => {
  const r = rig();
  const t = totals(r, 1);
  const roots = t.nodes.filter(n => n.kind === 'root');
  assert.equal(roots.reduce((s, n) => s + n.items, 0), r.B.length);
  assert.equal(roots.reduce((s, n) => s + n.unpriced, 0), r.B.length, 'no prices yet');
  r.e.run(prices());
  const priced = totals(r, 1).nodes.filter(n => n.kind === 'root');
  assert.ok(priced.reduce((s, n) => s + n.value, 0) > 0, 'the tree was rebuilt after the price book arrived');
  assert.ok(priced.reduce((s, n) => s + n.unpriced, 0) < r.B.length);
  assert.deepEqual(totals(r, 7).nodes, [], 'an unknown holder has no nodes');
});

test('tree: a swap drops the old tree', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'owner' });
  const before = treeWindow(r);
  const b = before.rows.find(x => x.label === 'Beta')!;
  one(r.e.run({ type: 'tree-toggle', gen: ++r.gen, key: b.key, open: true }), 'tree-rows');
  const totalBefore = treeWindow(r).total;
  r.e.run({ type: 'holder-drop', holder: 1 });
  const after = treeWindow(r);
  assert.ok(!after.rows.some(x => x.label === 'Beta'), 'no rows of the dropped holder remain');
  assert.ok(after.total < totalBefore);
});

test('detail: the cells of every column, the price state and the item; a row out of range is an error', () => {
  const r = rig(characterA(), []);
  r.e.run(prices());
  const row = r.e.cols.findRow(0, 1001);
  assert.ok(row >= 0);
  const d = one(r.e.run({ type: 'detail', gen: ++r.gen, row }), 'detail').fields as {
    row: number; itemId: number; typeId: number; state: string; cells: Record<string, string>; labels: Record<string, string | null>; titles: Record<string, string | null>;
    quantity: number; unitVolume: number | null;
  };
  assert.equal(typeof d.unitVolume, 'number', 'the volume of one unit travels with the detail');
  assert.equal(Number(d.cells.volume!.replace(/[^\d.]/g, '')), d.unitVolume! * d.quantity);
  assert.equal(d.row, row);
  assert.equal(d.itemId, 1001);
  assert.equal(d.typeId, T.mammoth);
  assert.equal(d.cells.name, 'Mammoth');
  assert.equal(d.cells.owner, 'Alpha');
  assert.equal(d.cells.single, 'Yes');
  assert.equal(d.cells.place, 'Station 00');
  assert.equal(d.cells.system, 'Jita');
  assert.equal(d.cells.region, 'The Forge');
  assert.ok(['fresh', 'stale', 'estimated', 'missing', 'pending', 'custom'].includes(d.state));
  assert.ok('value' in d.cells && 'value' in d.labels && 'value' in d.titles);
  const err = r.e.run({ type: 'detail', gen: ++r.gen, row: r.e.cols.length + 5 });
  assert.equal(err[0]!.type, 'error');
});

test('detail by identity: the row of (holder, itemId) is found again after the rows moved; an item that is gone is an error (F5b)', () => {
  const r = rig();
  const idB = r.B[5]!.item_id, idA = r.A[5]!.item_id;
  const before = r.e.cols.findRow(1, idB);
  assert.ok(before >= 0);
  const f = (m: { holder: number; itemId: number }) => r.e.run({ type: 'detail', gen: ++r.gen, ...m });
  const d = one(f({ holder: 1, itemId: idB }), 'detail').fields as { row: number; itemId: number; owner: { holder: number } | null };
  assert.equal(d.row, before);
  assert.equal(d.itemId, idB);
  assert.equal(d.owner?.holder, 1);
  // holder 0 reloads: its rows leave and come back at the tail, so every row of holder 1 moves up
  r.e.run({ type: 'holder-drop', holder: 0 });
  r.e.run({ type: 'load-begin', gen: 1, total: r.A.length });
  r.e.run(chunk(0, r.A, r.flags));
  r.e.run({ type: 'load-end', gen: 1 });
  const after = r.e.cols.findRow(1, idB);
  assert.notEqual(after, before, 'the row index of the item changed');
  assert.equal((one(f({ holder: 1, itemId: idB }), 'detail').fields as { row: number }).row, after);
  assert.equal((one(f({ holder: 0, itemId: idA }), 'detail').fields as { owner: { holder: number } }).owner.holder, 0);
  const gone = f({ holder: 1, itemId: 999_999_999_999 });
  assert.deepEqual(gone.map((m) => [m.type, (m as { code?: string }).code]), [['error', 'bad_row']]);
  assert.equal(f({ holder: 7, itemId: idB })[0]!.type, 'error', 'a holder that does not exist');
});

test('D7 tree search: a search keeps the matches and the containers above them, shows every folder open, and clearing it brings the old tree back', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  const before = treeWindow(r, 0, 200);
  const beforeKeys = before.rows.map(x => x.key);
  assert.ok(before.rows.every(x => !x.open), 'the fixture tree starts closed');

  r.e.run({ type: 'tree-search', text: 'Tritanium' });
  const found = treeWindow(r, 0, 200);
  assert.ok(found.total > 0 && found.total !== before.total, 'the search changes the tree');
  assert.ok(found.rows.some(x => x.folder && x.open), 'folders on the way to a match are open');
  const leaves = found.rows.filter(x => !x.folder);
  assert.ok(leaves.length > 0, 'a match is in the window');
  assert.ok(leaves.every(x => x.label.includes('Tritanium')), `only matching items are leaves: ${leaves.map(x => x.label).slice(0, 3).join(', ')}`);

  r.e.run({ type: 'tree-search', text: 'no such thing anywhere' });
  assert.equal(treeWindow(r, 0, 200).total, 0, 'no match, an empty tree');

  r.e.run({ type: 'tree-search', text: '' });
  const back = treeWindow(r, 0, 200);
  assert.equal(back.total, before.total);
  assert.deepEqual(back.rows.map(x => x.key), beforeKeys);
  assert.ok(back.rows.every(x => !x.open), 'the open keys were not changed by the search');
});

test('D7 tree search: rows that arrive later are searched too, and a swap keeps the text', () => {
  const r = rig(generate(500, 1), []);
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  r.e.run({ type: 'tree-search', text: 'tritanium' });
  const first = treeWindow(r, 0, 200).total;
  r.e.run({ type: 'prices', typeIds: Int32Array.of(T.tritanium), average: Float64Array.of(5), adjusted: Float64Array.of(4), fetchedAt: NOW, staleHours: 24, failed: false, custom: [] });
  assert.equal(treeWindow(r, 0, 200).total, first, 'a price change rebuilds the tree with the same search');
});

test('A2 tree search: a match that is a container stays closed, the places above it open, and the user can open and close folders, Expand all and Collapse all, while a search is set', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  const send = (m: Msg) => one(r.e.run(m), 'tree-rows');
  const win = () => treeWindow(r, 0, 200);
  r.e.run({ type: 'tree-search', text: 'Alpha' }); // every row of the holder Alpha matches: every ship and container is a match
  const found = win();
  assert.ok(found.rows.length > 0 && found.rows.some(x => x.folder && x.open), 'the places on the way to the matches are open');
  const closedMatches = found.rows.filter(x => x.folder && !x.open && x.level >= 4);
  assert.ok(closedMatches.length > 0, `matching containers stay closed: ${found.rows.map(x => `${x.level}${x.folder ? (x.open ? '-' : '+') : '.'}`).join(' ')}`);
  const shut = closedMatches[0]!;
  send({ type: 'tree-toggle', gen: ++r.gen, key: shut.key, open: true });
  assert.equal(win().rows.find(x => x.key === shut.key)!.open, true, 'a click opens a matching container during the search');
  assert.ok(win().total > found.total, 'and its contents appear');
  send({ type: 'tree-toggle', gen: ++r.gen, key: shut.key, open: false });
  assert.equal(win().total, found.total, 'a second click closes it again');
  const top = found.rows.find(x => x.folder && x.open)!;
  send({ type: 'tree-toggle', gen: ++r.gen, key: top.key, open: false });
  assert.equal(win().rows.find(x => x.key === top.key)!.open, false, 'a place can be closed during the search');
  assert.ok(win().total < found.total);
  send({ type: 'tree-expand', gen: ++r.gen, all: true });
  assert.ok(win().total > found.total, 'Expand all opens the matching containers too');
  assert.ok(win().rows.every(x => !x.folder || x.open), 'every folder is open');
  send({ type: 'tree-expand', gen: ++r.gen, all: false });
  assert.ok(win().rows.every(x => !x.folder || !x.open) && win().total < found.total, 'Collapse all closes every folder');
  // Ctrl+click on a folder: everything under it
  const first = win().rows.find(x => x.folder)!;
  send({ type: 'tree-toggle', gen: ++r.gen, key: first.key, open: true, all: true });
  assert.ok(win().rows.filter(x => x.key.startsWith(`${first.key}/`)).every(x => !x.folder || x.open), 'open under a folder opens its whole subtree');
  send({ type: 'tree-toggle', gen: ++r.gen, key: first.key, open: false, all: true });
  assert.equal(win().rows.filter(x => x.key.startsWith(`${first.key}/`)).length, 0, 'close under a folder hides its subtree');
  // a reload keeps the user's choices; a new text starts over
  r.e.run({ type: 'prices', typeIds: Int32Array.of(T.tritanium), average: Float64Array.of(5), adjusted: Float64Array.of(4), fetchedAt: NOW, staleHours: 24, failed: false, custom: [] });
  assert.equal(win().rows.filter(x => x.key.startsWith(`${first.key}/`)).length, 0, 'a price change keeps the closed folder');
  r.e.run({ type: 'tree-search', text: 'Alph' });
  assert.equal(win().total, found.total, 'a new search text starts from the default view');
});

test('A2 tree search: the saved open keys are not touched by anything done during the search and come back after it', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  const forge = treeWindow(r).rows.find(x => x.label === 'The Forge')!;
  one(r.e.run({ type: 'tree-toggle', gen: ++r.gen, key: forge.key, open: true }), 'tree-rows'); // saved: The Forge open
  const openTotal = treeWindow(r, 0, 200).total;
  r.e.run({ type: 'tree-search', text: 'Tritanium' });
  one(r.e.run({ type: 'tree-toggle', gen: ++r.gen, key: forge.key, open: false }), 'tree-rows');
  one(r.e.run({ type: 'tree-expand', gen: ++r.gen, all: false }), 'tree-rows'); // Collapse all
  one(r.e.run({ type: 'tree-expand', gen: ++r.gen, all: true }), 'tree-rows'); // Expand all
  r.e.run({ type: 'tree-search', text: '' });
  assert.equal(treeWindow(r, 0, 200).total, openTotal, 'the tree is as it was before the search: The Forge still open, nothing else');
});

test('A2 tree search: containers that do not match but hold a match are open (the leaf shows); Ctrl on a folder re-opens subfolders the user closed', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  r.e.run({ type: 'tree-search', text: 'Tritanium' });
  const rows = treeWindow(r, 0, 400).rows;
  assert.ok(rows.some(x => !x.folder && x.label.includes('Tritanium')), 'a matching leaf is visible, so every container above it is open');
  const at = rows.findIndex((x, i) => x.folder && x.open && rows[i + 1] !== undefined && rows[i + 1]!.folder && rows[i + 1]!.open && rows[i + 1]!.level === x.level + 1);
  assert.ok(at >= 0, 'an open folder with an open subfolder exists');
  const [outer, inner] = [rows[at]!, rows[at + 1]!];
  one(r.e.run({ type: 'tree-toggle', gen: ++r.gen, key: inner.key, open: false }), 'tree-rows');
  assert.equal(treeWindow(r, 0, 400).rows.find(x => x.key === inner.key)!.open, false);
  one(r.e.run({ type: 'tree-toggle', gen: ++r.gen, key: outer.key, open: true, all: true } as Msg), 'tree-rows');
  assert.equal(treeWindow(r, 0, 400).rows.find(x => x.key === inner.key)!.open, true, 'the subtree toggle overrides the earlier choice below it');
});

test('A2 follow-up: during a search the totals of a folder count the matches only, not the containers kept for the path', () => {
  const r = rig();
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  r.e.run({ type: 'tree-search', text: 'Tritanium' });
  one(r.e.run({ type: 'tree-expand', gen: ++r.gen, all: true }), 'tree-rows');
  const first = treeWindow(r, 0, 200);
  const rows = [...first.rows];
  for (let at = 200; at < first.total; at += 200) rows.push(...treeWindow(r, at, 200).rows);
  const leaves = rows.filter(x => !x.folder && x.label.includes('Tritanium')).length;
  assert.ok(leaves > 0);
  const count = (m: string): number => Number(/^([\d,]+) item/.exec(m)?.[1]?.replace(/,/g, '') ?? NaN);
  const top = rows.filter(x => x.level === 1 && x.folder);
  assert.equal(top.reduce((a, x) => a + count(x.meta), 0), leaves, 'the top folders add up to the matching stacks shown');
});

// ---- tree-contents (everything inside a node, for Reprocess… in the Tree toolbar) ----
const contents = (r: Rig, key: string): Extract<WorkerMsg, { type: 'tree-contents' }> => one(r.e.run({ type: 'tree-contents', gen: ++r.gen, key }), 'tree-contents');

test('tree-contents: an owner holds every row of its holder, as one stack per type with the quantities summed; a key that names no folder answers nothing', () => {
  const r = rig(characterA(), []);
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'owner' });
  const owner = treeWindow(r).rows.find(x => x.label === 'Alpha')!;
  const c = contents(r, owner.key);
  assert.equal(c.items, Number(/^([\d,]+) items/.exec(owner.meta)![1]!.replace(/,/g, '')), 'the count of the owner node\'s own totals');
  assert.equal(new Set(c.stacks.map(([t]) => t)).size, c.stacks.length, 'one stack per type');
  const trit = c.stacks.find(([t]) => t === T.tritanium)!;
  assert.equal(trit[1], r.A.filter(x => x.type_id === T.tritanium).reduce((n, x) => n + x.quantity, 0), 'tritanium everywhere in the holder, summed');
  assert.deepEqual(contents(r, 'o:424242'), { type: 'tree-contents', gen: r.gen, key: 'o:424242', found: false, items: 0, stacks: [] });
  assert.deepEqual(contents(r, 'not a key').stacks, []);
});

/** A station with a Hangar (tritanium 10, pyerite 5, a Mammoth holding tritanium 3) and a Ship hangar (tritanium 7). */
function stationRig(): Rig {
  const st = STATION_IDS[0]!;
  const row = (id: number, type: number, qty: number, loc: number, flag: string, single = false): AssetRow =>
    ({ item_id: id, type_id: type, quantity: qty, location_id: loc, location_type: loc === st ? 'station' : 'item', location_flag: flag, is_singleton: single });
  const r = rig([row(1, T.tritanium, 10, st, 'Hangar'), row(2, T.pyerite, 5, st, 'Hangar'), row(3, T.mammoth, 1, st, 'Hangar', true), row(4, T.tritanium, 3, 3, 'Cargo'), row(5, T.tritanium, 7, st, 'ShipHangar')], []);
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  return r;
}
const allRows = (r: Rig): TreeRowsMsg['rows'] => one(r.e.run({ type: 'tree-expand', gen: ++r.gen, all: true }), 'tree-rows').rows;
const stacksOf = (c: { stacks: Array<[number, number]> }): Array<[number, number]> => [...c.stacks].sort((a, b) => a[0] - b[0]);

test('tree-contents: a place node holds every row below it, the container\'s cargo included', () => {
  const r = stationRig();
  const place = allRows(r).find(x => /\/p:\d+$/.test(x.key))!;
  const c = contents(r, place.key);
  assert.equal(c.found, true);
  assert.equal(c.items, 5);
  assert.deepEqual(stacksOf(c), [[T.pyerite, 5], [T.tritanium, 20], [T.mammoth, 1]].sort((a, b) => a[0]! - b[0]!));
});

test('tree-contents: a flag folder holds its own rows and what they hold, not the rows of the other folders', () => {
  const r = stationRig();
  const rows = allRows(r);
  const hangar = rows.find(x => /\/f:\d+$/.test(x.key) && x.label === 'Hangar')!;
  const c = contents(r, hangar.key);
  assert.equal(c.items, 4, 'tritanium, pyerite, the Mammoth and its cargo');
  assert.deepEqual(stacksOf(c), [[T.pyerite, 5], [T.tritanium, 13], [T.mammoth, 1]].sort((a, b) => a[0]! - b[0]!));
  const ship = rows.find(x => /\/f:\d+$/.test(x.key) && x.label === 'Ship hangar')!;
  assert.deepEqual(contents(r, ship.key).stacks, [[T.tritanium, 7]]);
});

test('tree-contents: a container row holds what is inside it, not itself', () => {
  const r = stationRig();
  const mammoth = allRows(r).find(x => x.label.includes('Mammoth') && x.folder)!;
  const c = contents(r, mammoth.key);
  assert.equal(c.items, 1);
  assert.deepEqual(c.stacks, [[T.tritanium, 3]]);
});

test('tree-contents: during a search only the matches are counted, not the containers kept for the path', () => {
  const r = stationRig();
  const place = allRows(r).find(x => /\/p:\d+$/.test(x.key))!;
  r.e.run({ type: 'tree-search', text: 'Tritanium' });
  const c = contents(r, place.key);
  assert.equal(c.items, 3, 'the three tritanium stacks; the Mammoth is kept for the path only');
  assert.deepEqual(c.stacks, [[T.tritanium, 20]]);
});

test('tree-contents: a big node is read in slices (the Worker yields), as the other long steps are', () => {
  const st = STATION_IDS[0]!;
  const n = 4096 * 2 + 10;
  const rows: AssetRow[] = Array.from({ length: n }, (_, i) => ({ item_id: i + 1, type_id: T.tritanium, quantity: 1, location_id: st, location_type: 'station', location_flag: 'Hangar', is_singleton: false }));
  const r = rig(rows, []);
  r.e.run({ type: 'tree-mode', gen: ++r.gen, mode: 'place' });
  const place = allRows(r).find(x => /\/p:\d+$/.test(x.key))!;
  const g = r.e.handle({ type: 'tree-contents', gen: ++r.gen, key: place.key });
  let yields = 0;
  for (;;) { const s = g.next(); if (s.done) { assert.equal((s.value.find(x => x.type === 'tree-contents') as { items: number }).items, n); break; } yields++; }
  assert.ok(yields >= 2, `yields: ${yields}`);
});
