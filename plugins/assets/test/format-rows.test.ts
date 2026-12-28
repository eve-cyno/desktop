// The display rows the Worker sends for the grid (message `rows`): names, numbers, places, container paths, flags, price marks, owner mark.
// Expected texts are the cells of board-list (the list frames), so a drift from the board fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BIT_ATTENTION, BIT_COPY, BIT_SINGLETON, ColumnSet, type TypeEntry } from '../src/worker/columns.js';
import { PRICE_STATES, type EngineEnv } from '../src/worker/engine.js';
import { renderRows } from '../src/worker/format-rows.js';
import type { HolderChunkMsg, WindowMsg } from '../src/worker/protocol.js';
import type { Universe } from '../src/logic/universepack.js';

const NOW = Date.parse('2026-11-02T13:20:00Z'); // 14:20 in Warsaw
const type = (name: string, o: Partial<TypeEntry> = {}): TypeEntry => ({ name, group: null, category: null, volume: null, packaged: null, rank: 0, ...o });
const TYPES = new Map<number, TypeEntry>([
  [1, type('Mammoth', { group: 'Industrial', category: 'Ship', volume: 3_550_000 })],
  [2, type('Isogen', { group: 'Mineral', category: 'Material', volume: 0.01 })],
  [3, type('Tritanium', { group: 'Mineral', category: 'Material', volume: 0.01 })],
  [4, type('Station Container', { group: 'Container', category: 'Celestial', volume: 1000 })],
  [5, type('Pyerite', { group: 'Mineral', category: 'Material', volume: 0.01 })],
  [6, type('Raven Blueprint', { group: 'Blueprint', category: 'Blueprint', volume: 0.01 })],
  [7, type('Nitrogen Fuel Block', { volume: 5, packaged: 5 })],
  [8, type('Vexor', { volume: 15_000, packaged: 10_000 })],
]);

function env(o: Partial<EngineEnv> = {}): EngineEnv {
  return { now: NOW, timeBasis: 'local', timeZone: 'Europe/Warsaw', staleHours: 6, types: null, universe: null, pricesFailed: false, ...o };
}

type R = { id: number; type: number; qty: number; loc: number; root: number; flag: number; bits?: number; name?: string };
function chunk(holder: number, rows: R[], flagNames: string[] = []): HolderChunkMsg {
  const n = rows.length;
  return {
    type: 'holder-chunk', gen: 1, holder,
    itemId: Float64Array.from(rows.map((r) => r.id)), typeId: Int32Array.from(rows.map((r) => r.type)), quantity: Float64Array.from(rows.map((r) => r.qty)),
    locationId: Float64Array.from(rows.map((r) => r.loc)), rootId: Float64Array.from(rows.map((r) => r.root)), rootType: new Uint8Array(n),
    flag: Uint16Array.from(rows.map((r) => r.flag)), flagNames, bits: Uint8Array.from(rows.map((r) => r.bits ?? 0)), depth: new Uint8Array(n),
    names: rows.flatMap((r, i): [number, string][] => (r.name ? [[i, r.name]] : [])),
  };
}

const STATION = 60003760, STRUCT = 1046632155117, MIST = 1;
/** flags: 0 Hangar, 1 ShipHangar, 2 Cargo, 3 Unlocked, 4 MedSlot1, 5 DroneBay */
function fixture(): ColumnSet {
  const c = new ColumnSet(0);
  c.setTypes(TYPES);
  c.setRoot({ id: STATION, kind: 'station', label: 'Kessra IV - Moon 3 - Sample Logistics Depot', systemId: 30000142, regionId: 10000002, rank: 0 });
  c.setRoot({ id: STRUCT, kind: 'no_access', label: `Structure ${STRUCT} (no access)`, systemId: null, regionId: null, rank: 0 });
  c.setHolder({ idx: 0, ownerId: 9001, name: 'Aster Quill', attention: false, dataAsOf: null });
  c.setHolder({ idx: 1, ownerId: 9002, name: 'Dask Morrow', attention: true, dataAsOf: Date.parse('2026-11-02T08:12:00Z') });
  const ok = c.appendChunk(chunk(0, [
    { id: 100, type: 1, qty: 1, loc: STATION, root: STATION, flag: 1, bits: BIT_SINGLETON, name: 'Hauler 1' },
    { id: 101, type: 2, qty: 92_400, loc: 100, root: STATION, flag: 2 },
    { id: 102, type: 3, qty: 4_200_000, loc: STATION, root: STATION, flag: 0 },
    { id: 103, type: 4, qty: 1, loc: STATION, root: STATION, flag: 0, bits: BIT_SINGLETON, name: 'Ore 3' },
    { id: 104, type: 5, qty: 600_000, loc: 103, root: STATION, flag: 3 },
    { id: 105, type: 99001234, qty: 3, loc: STATION, root: STATION, flag: 0 },
    { id: 106, type: 6, qty: 1, loc: STATION, root: STATION, flag: 0, bits: BIT_COPY },
    { id: 107, type: 7, qty: 2_400, loc: STATION, root: STATION, flag: 0 },
    { id: 108, type: 8, qty: 3, loc: STATION, root: STATION, flag: 0 },
    { id: 109, type: 2, qty: 5, loc: 100, root: STATION, flag: 4 },
    { id: 110, type: 2, qty: 5, loc: 100, root: STATION, flag: 5 },
  ], ['Hangar', 'ShipHangar', 'Cargo', 'Unlocked', 'MedSlot1', 'DroneBay']));
  assert.ok(ok);
  assert.ok(c.appendChunk(chunk(1, [{ id: 200, type: 3, qty: 25, loc: STRUCT, root: STRUCT, flag: 0, bits: BIT_ATTENTION }])));
  c.finishHolder(0); c.finishHolder(1);
  const price = (id: number, v: number, state: (typeof PRICE_STATES)[number]) => { const r = idx(c, id); c.value[r] = v; c.priceState[r] = PRICE_STATES.indexOf(state); };
  price(100, 151_600_000, 'fresh'); price(101, 4_158_000, 'fresh'); price(102, 21_000_000, 'stale'); price(103, NaN, 'missing'); price(104, 54_000_000, 'custom');
  price(105, NaN, 'missing'); price(106, 0, 'estimated'); price(107, 1_344_000, 'fresh'); price(108, NaN, 'pending'); price(109, 1, 'fresh'); price(110, 1, 'fresh');
  price(200, 125, 'fresh');
  return c;
}
const idx = (c: ColumnSet, itemId: number): number => { for (let r = 0; r < c.length; r++) if (c.itemId[r] === itemId) return r; throw new Error(`no item ${itemId}`); };
const win = (cols: string[], start = 0, count = 80): WindowMsg => ({ type: 'window', gen: 1, start, count, cols });
const one = (c: ColumnSet, itemId: number, cols: string[], e = env()) => renderRows(c, Int32Array.of(idx(c, itemId)), win(cols), e)[0]!;

test('default columns of the Mammoth row: the cells of board-list S06', () => {
  const c = fixture();
  const r = one(c, 100, ['name', 'quantity', 'value', 'place', 'container', 'owner', 'volume']);
  assert.deepEqual(r.cells, ['Mammoth "Hauler 1"', '1', '151.6 M', 'Kessra IV - Moon 3 - Sample Logistics Depot', 'Ship hangar', 'Aster Quill', '3,550,000 m³']);
  assert.equal(r.labels[2], '151.6 M ISK');
  assert.equal(r.titles[2], '151,600,000 ISK');
  assert.deepEqual([3, 4].map((i) => r.titles[i]), [r.cells[3], r.cells[4]], 'Place and Container carry their full text as the title (the cell clips it)');
  assert.equal(r.state, 'fresh');
  assert.equal(r.row, idx(c, 100));
  assert.equal(r.itemId, 100);
});

test('window: only the asked part of the order, in order, and at most the end of the order', () => {
  const c = fixture();
  const order = Int32Array.from([5, 3, 1, 0]);
  const rows = renderRows(c, order, win(['name'], 1, 2), env());
  assert.deepEqual(rows.map((x) => x.row), [3, 1]);
  assert.deepEqual(renderRows(c, order, win(['name'], 3, 10), env()).map((x) => x.row), [0]);
  assert.deepEqual(renderRows(c, order, win(['name'], 9, 10), env()), []);
});

test('container path: flag of the top item, each container as type "name", the own flag unless it is a plain container flag', () => {
  const c = fixture();
  assert.equal(one(c, 101, ['container']).cells[0], 'Ship hangar › Mammoth "Hauler 1" › Cargo');
  assert.equal(one(c, 109, ['container']).cells[0], 'Ship hangar › Mammoth "Hauler 1" › Mid slot 2');
  assert.equal(one(c, 110, ['container']).cells[0], 'Ship hangar › Mammoth "Hauler 1" › Drone bay');
  assert.equal(one(c, 104, ['container']).cells[0], 'Hangar › Station Container "Ore 3"');
  assert.equal(one(c, 102, ['container']).cells[0], 'Hangar');
});

test('container path: Auto fit is a plain flag too, so it is left out after the first step (F5b)', () => {
  const c = new ColumnSet(0);
  c.setTypes(TYPES);
  c.setRoot({ id: STATION, kind: 'station', label: 'Kessra IV', systemId: 30000142, regionId: 10000002, rank: 0 });
  c.setHolder({ idx: 0, ownerId: 9001, name: 'Aster Quill', attention: false, dataAsOf: null });
  // flags: 0 ShipHangar, 1 AutoFit (raw ESI names, as the page sends them)
  assert.ok(c.appendChunk(chunk(0, [
    { id: 100, type: 1, qty: 1, loc: STATION, root: STATION, flag: 0, bits: BIT_SINGLETON },
    { id: 101, type: 2, qty: 5, loc: 100, root: STATION, flag: 1 },
  ], ['ShipHangar', 'AutoFit'])));
  c.finishHolder(0);
  const r = c.findRow(0, 101);
  const cell = renderRows(c, Int32Array.of(r), { type: 'window', gen: 1, start: 0, count: 1, cols: ['container', 'flag'] }, env())[0]!.cells;
  assert.equal(cell[1], 'Auto fit');
  assert.equal(cell[0], 'Ship hangar › Mammoth', 'no "Auto fit" step in the path');
});

test('a flag name that is already a label stays as it is; a raw name is labelled', () => {
  const c = new ColumnSet(0);
  c.setTypes(TYPES);
  c.setRoot({ id: STATION, kind: 'station', label: 'S', systemId: null, regionId: null, rank: 0 });
  c.setHolder({ idx: 0, ownerId: 1, name: 'A', attention: false, dataAsOf: null });
  c.appendChunk(chunk(0, [{ id: 1, type: 2, qty: 1, loc: STATION, root: STATION, flag: 0 }, { id: 2, type: 2, qty: 1, loc: STATION, root: STATION, flag: 1 }, { id: 3, type: 2, qty: 1, loc: STATION, root: STATION, flag: 2 }],
    ['Asset Safety', 'SpecializedOreHold', 'HiSlot0']));
  assert.deepEqual([1, 2, 3].map((id) => one(c, id, ['flag']).cells[0]), ['Asset Safety', 'Specialized ore hold', 'High slot 1']);
});

test('price marks: custom, stale, estimated, missing, pending (S24) with accessible name and full figure', () => {
  const c = fixture();
  const v = (id: number) => { const r = one(c, id, ['value']); return { cell: r.cells[0], label: r.labels[0], title: r.titles[0], state: r.state }; };
  assert.deepEqual(v(104), { cell: '54.0 M', label: '54.0 M ISK, custom', title: '54,000,000 ISK', state: 'custom' });
  assert.deepEqual(v(102), { cell: '21.0 M', label: '21.0 M ISK, stale', title: '21,000,000 ISK', state: 'stale' });
  assert.deepEqual(v(106), { cell: '~0', label: '0 ISK, estimated', title: '0 ISK', state: 'estimated' });
  assert.deepEqual(v(105), { cell: '–', label: 'No price', title: null, state: 'missing' });
  assert.deepEqual(v(108), { cell: '', label: 'Waiting for prices', title: null, state: 'pending' });
});

test('price column is the price per unit; a value of 0 is not "missing"', () => {
  const c = fixture();
  const r = one(c, 102, ['price', 'value']);
  assert.deepEqual(r.cells, ['5', '21.0 M']);
  assert.equal(r.labels[0], '5 ISK, stale');
  assert.equal(r.titles[0], '5 ISK');
  assert.equal(one(c, 105, ['price']).cells[0], '–');
});

test('unknown type, unknown place and empty optional cells are dashes or board texts', () => {
  const c = fixture();
  const r = one(c, 105, ['name', 'group', 'volume', 'copy', 'single']);
  assert.deepEqual(r.cells, ['Unknown type 99001234', '–', '–', '–', '–']);
  c.roots[c.rootIndex(STRUCT)]!.label = '';
  assert.equal(one(c, 200, ['place']).cells[0], `Unknown place ${STRUCT}`);
  assert.equal(one(c, 106, ['copy']).cells[0], 'Yes');
  assert.equal(one(c, 100, ['single']).cells[0], 'Yes');
});

test('volume: singletons use the volume, stacks the packaged volume; under 1 m³ two decimals', () => {
  const c = fixture();
  assert.equal(one(c, 102, ['volume']).cells[0], '42,000 m³');
  assert.equal(one(c, 106, ['volume']).cells[0], '0.01 m³');
  assert.equal(one(c, 108, ['volume']).cells[0], '30,000 m³'); // 3 x packaged 10,000
  assert.equal(one(c, 107, ['volume']).cells[0], '12,000 m³');
});

test('owner with attention: mark text for the grid (title and hidden text), time in the basis', () => {
  const c = fixture();
  const r = one(c, 200, ['owner']);
  assert.equal(r.cells[0], 'Dask Morrow');
  assert.equal(r.titles[0], 'Data from 09:12: needs re-authorising.');
  assert.equal(r.labels[0], ', data from 09:12: needs re-authorising.');
  const utc = one(c, 200, ['owner'], env({ timeBasis: 'utc' }));
  assert.equal(utc.titles[0], 'Data from 08:12 UTC: needs re-authorising.');
  assert.equal(one(c, 100, ['owner']).titles[0], null);
});

test('system, region and item id', () => {
  const c = fixture();
  const universe = { system: (id: number) => (id === 30000142 ? { name: 'Kessra', regionId: 10000002 } : undefined), regionName: (id: number) => (id === 10000002 ? 'The Forge' : undefined) } as unknown as Universe;
  const r = one(c, 100, ['system', 'region', 'itemId'], env({ universe }));
  assert.deepEqual(r.cells, ['Kessra', 'The Forge', '100']);
  assert.deepEqual(one(c, 200, ['system', 'region']).cells, ['–', '–']);
});

test('an unknown column id gives an empty cell; the arrays always have one entry per asked column', () => {
  const c = fixture();
  const r = one(c, 100, ['nope', 'name']);
  assert.deepEqual(r.cells, ['', 'Mammoth "Hauler 1"']);
  assert.equal(r.labels.length, 2); assert.equal(r.titles.length, 2);
});

test('picture: every row carries its type id; a copy shows the copy, an original blueprint the original, the rest the item', () => {
  const c = fixture();
  const pic = (id: number) => { const r = one(c, id, ['name']); return [r.typeId, r.variant]; };
  assert.deepEqual(pic(100), [1, 'icon']); // ship
  assert.deepEqual(pic(106), [6, 'bpc']); // blueprint copy
  assert.deepEqual(pic(105), [99001234, 'icon']); // a type the pack does not know
  c.bits[idx(c, 106)] = 0; // the same blueprint as an original
  assert.deepEqual(pic(106), [6, 'bp']);
});
