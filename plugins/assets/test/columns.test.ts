// The typed-array column set. Segments per holder, parent by binary search, drop holder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ColumnSet, BYTES_PER_ROW } from '../src/worker/columns.js';
import type { HolderChunkMsg } from '../src/worker/protocol.js';

interface Row { id: number; type?: number; qty?: number; loc: number; root?: number; flag?: number; bits?: number; depth?: number; name?: string }

/** One chunk from rows (the caller keeps `id` ascending, as `db.query` does). */
function chunk(holder: number, rows: Row[], flagNames: string[] = []): HolderChunkMsg {
  const n = rows.length;
  return {
    type: 'holder-chunk', gen: 1, holder,
    itemId: Float64Array.from(rows, r => r.id), typeId: Int32Array.from(rows, r => r.type ?? 34), quantity: Float64Array.from(rows, r => r.qty ?? 1),
    locationId: Float64Array.from(rows, r => r.loc), rootId: Float64Array.from(rows, r => r.root ?? 60003760), rootType: new Uint8Array(n),
    flag: Uint16Array.from(rows, r => r.flag ?? 0), flagNames, bits: Uint8Array.from(rows, r => r.bits ?? 0), depth: Uint8Array.from(rows, r => r.depth ?? 0),
    names: rows.flatMap((r, i): [number, string][] => (r.name === undefined ? [] : [[i, r.name]])),
  };
}

const ROOT = 60003760;
/** A set that already holds the flag 'Hangar' (index 0), as after the first chunk of a load. */
function seeded(cap: number): ColumnSet {
  const c = new ColumnSet(cap);
  c.flags.push({ label: 'Hangar', rank: 0 });
  return c;
}
/** Holder 0: ship 100 (at root) holds 101 and 102; 102 is a container holding 103 (depth 2). Holder 1: 200 at root. */
function two(): ColumnSet {
  const c = new ColumnSet(5);
  assert.ok(c.appendChunk(chunk(0, [
    { id: 100, loc: ROOT, name: 'Raven' }, { id: 101, loc: 100, depth: 1 }, { id: 102, loc: 100, depth: 1 }, { id: 103, loc: 102, depth: 2 },
  ], ['Hangar'])));
  c.finishHolder(0);
  assert.ok(c.appendChunk(chunk(1, [{ id: 200, loc: ROOT }])));
  c.finishHolder(1);
  return c;
}

test('43 bytes per row: the column widths of plan 7.1', () => {
  assert.equal(BYTES_PER_ROW, 8 + 4 + 8 + 2 + 4 + 2 + 4 + 8 + 1 + 1 + 1);
  assert.equal(BYTES_PER_ROW, 43);
  const c = new ColumnSet(1000);
  assert.equal(c.capacity, 1000);
  assert.equal(c.allocatedBytes(), 1000 * 43);
  assert.ok(c.itemId instanceof Float64Array && c.typeId instanceof Int32Array && c.quantity instanceof Float64Array && c.holder instanceof Uint16Array);
  assert.ok(c.root instanceof Int32Array && c.flag instanceof Uint16Array && c.parent instanceof Int32Array && c.value instanceof Float64Array);
  assert.ok(c.priceState instanceof Uint8Array && c.bits instanceof Uint8Array && c.depth instanceof Uint8Array);
});

test('rows append in order; column values land; value starts NaN, priceState 0', () => {
  const c = two();
  assert.equal(c.length, 5);
  assert.deepEqual(Array.from(c.itemId.subarray(0, 5)), [100, 101, 102, 103, 200]);
  assert.deepEqual(Array.from(c.holder.subarray(0, 5)), [0, 0, 0, 0, 1]);
  assert.deepEqual(Array.from(c.depth.subarray(0, 5)), [0, 1, 1, 2, 0]);
  assert.ok(Number.isNaN(c.value[0]) && c.priceState[0] === 0);
  assert.equal(c.names.get(0), 'Raven');
  assert.equal(c.names.size, 1);
  assert.deepEqual(c.flags.map(f => f.label), ['Hangar']);
});

test('segments: one contiguous run per holder, sorted by item id', () => {
  const c = two();
  assert.deepEqual(c.segments, [{ holder: 0, start: 0, end: 4 }, { holder: 1, start: 4, end: 5 }]);
  assert.deepEqual(c.segment(1), { holder: 1, start: 4, end: 5 });
  assert.equal(c.segment(7), undefined);
});

test('a holder loads over several chunks; the segment grows', () => {
  const c = seeded(4);
  assert.ok(c.appendChunk(chunk(0, [{ id: 1, loc: ROOT }, { id: 2, loc: ROOT, name: 'a' }])));
  assert.ok(c.appendChunk(chunk(0, [{ id: 3, loc: ROOT, name: 'b' }, { id: 4, loc: ROOT }])));
  assert.deepEqual(c.segments, [{ holder: 0, start: 0, end: 4 }]);
  assert.equal(c.names.get(1), 'a');
  assert.equal(c.names.get(2), 'b');
});

test('refused chunks change nothing: unsorted ids, non-tail holder, flag out of range', () => {
  const c = two();
  const before = c.length;
  assert.equal(c.appendChunk(chunk(1, [{ id: 200, loc: ROOT }])), false, 'not above the last id');
  assert.equal(c.appendChunk(chunk(1, [{ id: 300, loc: ROOT }, { id: 299, loc: ROOT }])), false, 'unsorted inside the chunk');
  assert.equal(c.appendChunk(chunk(0, [{ id: 999, loc: ROOT }])), false, 'holder 0 is not the tail segment');
  assert.equal(c.appendChunk(chunk(2, [{ id: 5, loc: ROOT, flag: 3 }], ['x'])), false, 'flag index 3 with 2 flags');
  assert.equal(c.length, before);
  assert.equal(c.segments.length, 2);
  assert.equal(c.flags.length, 1, 'flag names of a refused chunk are not kept');
});

test('parent: binary search in the holder segment, root children have -1', () => {
  const c = two();
  assert.deepEqual(Array.from(c.parent.subarray(0, 5)), [-1, 0, 0, 2, -1]);
  assert.equal(c.parentOf(3), 2);
  assert.equal(c.parentOf(0), -1);
});

test('findRow: exact hit, miss, and it stays inside the holder segment', () => {
  const c = two();
  assert.equal(c.findRow(0, 102), 2);
  assert.equal(c.findRow(0, 100), 0);
  assert.equal(c.findRow(0, 103), 3);
  assert.equal(c.findRow(0, 104), -1);
  assert.equal(c.findRow(0, 99), -1);
  assert.equal(c.findRow(0, 200), -1, 'row 4 belongs to holder 1');
  assert.equal(c.findRow(1, 200), 4);
  assert.equal(c.findRow(5, 200), -1);
});

test('a parent that sorts after its child (container created later) is found at finishHolder', () => {
  const c = seeded(3);
  assert.ok(c.appendChunk(chunk(0, [{ id: 10, loc: 30, depth: 1 }, { id: 20, loc: ROOT }])));
  assert.deepEqual(Array.from(c.parent.subarray(0, 2)), [-1, -1], 'not known yet');
  assert.ok(c.appendChunk(chunk(0, [{ id: 30, loc: ROOT }])));
  c.finishHolder(0);
  assert.deepEqual(Array.from(c.parent.subarray(0, 3)), [2, -1, -1]);
});

test('a parent in another holder or missing stays -1', () => {
  const c = seeded(2);
  assert.ok(c.appendChunk(chunk(0, [{ id: 10, loc: 999 }])));
  assert.ok(c.appendChunk(chunk(1, [{ id: 11, loc: 10 }])));
  c.finishHolder(0); c.finishHolder(1);
  assert.deepEqual(Array.from(c.parent.subarray(0, 2)), [-1, -1]);
});

test('root table: one entry per root id, index in the root column, placeholder until places arrive', () => {
  const c = seeded(3);
  assert.ok(c.appendChunk(chunk(0, [{ id: 1, loc: 500, root: 500 }, { id: 2, loc: 600, root: 600 }, { id: 3, loc: 500, root: 500 }])));
  assert.deepEqual(Array.from(c.root.subarray(0, 3)), [0, 1, 0]);
  assert.equal(c.roots.length, 2);
  assert.equal(c.rootIndex(600), 1);
  assert.equal(c.rootIndex(1), -1);
  assert.equal(c.roots[0].kind, 'unknown');
  c.setRoot({ id: 500, kind: 'station', label: 'Jita IV', systemId: 30000142, regionId: 10000002, rank: 3 });
  assert.equal(c.roots.length, 2, 'upsert keeps the index');
  assert.equal(c.roots[0].label, 'Jita IV');
  assert.equal(c.root[0], 0);
});

test('flag table grows with the new names of each chunk; indices are the page\'s', () => {
  const c = new ColumnSet(3);
  assert.ok(c.appendChunk(chunk(0, [{ id: 1, loc: ROOT, flag: 0 }, { id: 2, loc: ROOT, flag: 1 }], ['Hangar', 'Cargo'])));
  assert.ok(c.appendChunk(chunk(0, [{ id: 3, loc: ROOT, flag: 2 }], ['DroneBay'])));
  assert.deepEqual(c.flags.map(f => f.label), ['Hangar', 'Cargo', 'Drone bay'], 'the table holds display labels, made from the ESI names (F5a B3)');
  assert.deepEqual(Array.from(c.flag.subarray(0, 3)), [0, 1, 2]);
});

test('growth by doubling when the announced count was short', () => {
  const c = seeded(2);
  const rows = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, loc: ROOT }));
  assert.ok(c.appendChunk(chunk(0, rows)));
  assert.equal(c.length, 9);
  assert.equal(c.capacity, 16, "doubles from 2 to the first power-of-two multiple that fits (floor 16)");
  assert.equal(c.itemId[8], 9);
  assert.equal(c.allocatedBytes(), 16 * 43);
});

test('dropHolder in the middle: later rows move up, parents and names follow, other holders untouched', () => {
  const c = seeded(8);
  c.setHolder({ idx: 1, ownerId: 9, name: 'B', attention: false, dataAsOf: null });
  assert.ok(c.appendChunk(chunk(0, [{ id: 1, loc: ROOT, name: 'a0' }, { id: 2, loc: 1, depth: 1 }])));
  assert.ok(c.appendChunk(chunk(1, [{ id: 10, loc: ROOT, name: 'b0' }, { id: 11, loc: 10, depth: 1 }, { id: 12, loc: 11, depth: 2 }])));
  assert.ok(c.appendChunk(chunk(2, [{ id: 20, loc: ROOT, name: 'c0' }, { id: 21, loc: 20, depth: 1 }])));
  [0, 1, 2].forEach(h => c.finishHolder(h));
  assert.deepEqual(Array.from(c.parent.subarray(0, 7)), [-1, 0, -1, 2, 3, -1, 5]);
  assert.equal(c.dropHolder(1), true);
  assert.equal(c.length, 4);
  assert.deepEqual(Array.from(c.itemId.subarray(0, 4)), [1, 2, 20, 21]);
  assert.deepEqual(Array.from(c.holder.subarray(0, 4)), [0, 0, 2, 2]);
  assert.deepEqual(Array.from(c.parent.subarray(0, 4)), [-1, 0, -1, 2]);
  assert.deepEqual(c.segments, [{ holder: 0, start: 0, end: 2 }, { holder: 2, start: 2, end: 4 }]);
  assert.deepEqual([...c.names.entries()].sort((a, b) => a[0] - b[0]), [[0, 'a0'], [2, 'c0']]);
  assert.equal(c.findRow(2, 21), 3);
  assert.equal(c.findRow(1, 10), -1);
  assert.equal(c.holders.get(1)?.name, 'B', 'the holder table entry stays: only rows go');
});

test('dropHolder of the last, an unknown holder, and a reload after a drop', () => {
  const c = two();
  assert.equal(c.dropHolder(9), false);
  assert.equal(c.dropHolder(1), true);
  assert.equal(c.length, 4);
  assert.ok(c.appendChunk(chunk(1, [{ id: 201, loc: ROOT }])));
  c.finishHolder(1);
  assert.equal(c.findRow(1, 201), 4);
  assert.equal(c.dropHolder(0), true);
  assert.equal(c.length, 1);
  assert.equal(c.itemId[0], 201);
  assert.equal(c.holder[0], 1);
  assert.equal(c.names.size, 0, 'the name of row 0 went with its holder');
  assert.equal(c.dropHolder(1), true);
  assert.equal(c.length, 0);
  assert.deepEqual(c.segments, []);
});

test('dropHolder discards the pending parents of a half-loaded holder', () => {
  const c = seeded(3);
  assert.ok(c.appendChunk(chunk(0, [{ id: 10, loc: 30, depth: 1 }])));
  assert.equal(c.dropHolder(0), true);
  assert.ok(c.appendChunk(chunk(0, [{ id: 30, loc: ROOT }])));
  c.finishHolder(0);
  assert.equal(c.parent[0], -1);
});

test('type table lookup', () => {
  const c = new ColumnSet(0);
  c.setTypes(new Map([[34, { name: 'Tritanium', group: 'Mineral', category: 'Material', volume: 0.01, packaged: null, rank: 5 }]]));
  assert.equal(c.types.get(34)?.name, 'Tritanium');
  assert.equal(c.types.get(35), undefined);
});
