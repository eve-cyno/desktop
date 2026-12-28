// The dimensions of the search on a hand-made column set, and the helpers around them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ColumnSet } from '../src/worker/columns.js';
import type { TypeEntry } from '../src/worker/columns.js';
import type { HolderChunkMsg } from '../src/worker/protocol.js';
import { buildMatchTables, canNarrow, condKey, parseSearch, RowMatcher } from '../src/logic/search.js';

const JITA = 60003760, AMARR = 60008494;
const TRIT = 34, RIFTER = 587, BOX = 3296, PYER = 35;

interface Row { id: number; type: number; loc: number; root: number; flag: number; name?: string }
function chunk(holder: number, rows: Row[], flagNames: string[] = []): HolderChunkMsg {
  const n = rows.length;
  return {
    type: 'holder-chunk', gen: 1, holder,
    itemId: Float64Array.from(rows, r => r.id), typeId: Int32Array.from(rows, r => r.type), quantity: new Float64Array(n).fill(1),
    locationId: Float64Array.from(rows, r => r.loc), rootId: Float64Array.from(rows, r => r.root), rootType: new Uint8Array(n),
    flag: Uint16Array.from(rows, r => r.flag), flagNames, bits: new Uint8Array(n), depth: new Uint8Array(n),
    names: rows.flatMap((r, i): [number, string][] => (r.name === undefined ? [] : [[i, r.name]])),
  };
}
const type = (name: string, group: string, category: string, rank = 0): TypeEntry => ({ name, group, category, volume: 1, packaged: null, rank });

/**
 * Holder 0 (Alice): row 0 = 100 a box named "Ammo Crate" in Jita (flag Hangar), row 1 = 101 Tritanium in the box (flag Cargo),
 * row 2 = 102 Tritanium at Amarr (Hangar), row 3 = 103 a Rifter in Jita (Hangar). Holder 1 (Bob): row 4 = 200 Pyerite in Jita (Hangar).
 */
function fixture(): ColumnSet {
  const c = new ColumnSet(5);
  c.setTypes(new Map([
    [TRIT, type('Tritanium', 'Mineral', 'Material')], [RIFTER, type('Rifter', 'Frigate', 'Ship')],
    [BOX, type('Cargo Container', 'Cargo Container', 'Celestial')], [PYER, type('Pyerite', 'Mineral', 'Material')],
  ]));
  c.setHolder({ idx: 0, ownerId: 9001, name: 'Alice Alpha', attention: false, dataAsOf: null });
  c.setHolder({ idx: 1, ownerId: 9002, name: 'Bob Beta', attention: false, dataAsOf: null });
  c.setRoot({ id: JITA, kind: 'station', label: 'Jita IV - Moon 4', systemId: 30000142, regionId: 10000002, rank: 0 });
  c.setRoot({ id: AMARR, kind: 'station', label: 'Amarr VIII', systemId: 30002187, regionId: 10000043, rank: 0 });
  assert.ok(c.appendChunk(chunk(0, [
    { id: 100, type: BOX, loc: JITA, root: JITA, flag: 0, name: 'Ammo Crate' },
    { id: 101, type: TRIT, loc: 100, root: JITA, flag: 1 },
    { id: 102, type: TRIT, loc: AMARR, root: AMARR, flag: 0 },
    { id: 103, type: RIFTER, loc: JITA, root: JITA, flag: 0 },
  ], ['Hangar', 'Cargo'])));
  c.finishHolder(0);
  assert.ok(c.appendChunk(chunk(1, [{ id: 200, type: PYER, loc: JITA, root: JITA, flag: 0 }])));
  c.finishHolder(1);
  return c;
}

/** Rows that match `text`, in row order. */
function hits(c: ColumnSet, text: string, geo = {}): number[] {
  const m = new RowMatcher(c, buildMatchTables(c, parseSearch(text), geo));
  const out: number[] = [];
  for (let r = 0; r < c.length; r++) if (m.matches(r)) out.push(r);
  return out;
}

test('type name matches, case-folded', () => {
  assert.deepEqual(hits(fixture(), 'RIFT'), [3]);
  assert.deepEqual(hits(fixture(), 'pyer'), [4]);
});

test('type group and category match', () => {
  assert.deepEqual(hits(fixture(), 'mineral'), [1, 2, 4]); // 101 and 102 Tritanium, 200 Pyerite; the box holds 101 only by path
  assert.deepEqual(hits(fixture(), 'frigate'), [3]);
  assert.deepEqual(hits(fixture(), 'ship'), [3]);
  assert.deepEqual(hits(fixture(), 'celestial'), [0, 1]); // the box and, by its container path, what it holds
});

test('place label matches', () => {
  assert.deepEqual(hits(fixture(), 'amarr'), [2]);
  assert.deepEqual(hits(fixture(), 'moon 4'), [0, 1, 3, 4]);
});

test('system and region names match through the geography lookup, and not without it', () => {
  const geo = { systems: new Map([[30002187, 'Amarr']]), regions: new Map([[10000002, 'The Forge']]) };
  assert.deepEqual(hits(fixture(), 'forge', geo), [0, 1, 3, 4]);
  assert.deepEqual(hits(fixture(), 'forge'), []);
  assert.deepEqual(hits(fixture(), 'amarr', geo), [2]);
});

test('holder name matches every row of the holder', () => {
  assert.deepEqual(hits(fixture(), 'alice'), [0, 1, 2, 3]);
  assert.deepEqual(hits(fixture(), 'bob'), [4]);
});

test('custom name matches the row and, by the container path, the rows inside', () => {
  assert.deepEqual(hits(fixture(), 'ammo'), [0, 1]);
});

test('container path: an ancestor type matches its contents', () => {
  const c = fixture();
  assert.deepEqual(hits(c, 'cargo container'), [0, 1]);
});

test('container path: an ancestor flag matches its contents, the row own flag does not (plan 7.3)', () => {
  const c = fixture();
  // a Rifter holding a module whose flag is "Cargo": add holder 2 with 300 (Rifter, Hangar) holding 301 (flag Cargo) holding 302 (flag Hangar)
  c.setHolder({ idx: 2, ownerId: 9003, name: 'Cy', attention: false, dataAsOf: null });
  assert.ok(c.appendChunk(chunk(2, [
    { id: 300, type: RIFTER, loc: JITA, root: JITA, flag: 0 }, { id: 301, type: TRIT, loc: 300, root: JITA, flag: 1 }, { id: 302, type: PYER, loc: 301, root: JITA, flag: 0 },
  ])));
  c.finishHolder(2);
  const got = hits(c, 'cargo').filter(r => r >= 5);
  assert.deepEqual(got, [7]); // 302 sits in 301, whose flag is Cargo; 301 itself has that flag but no ancestor with it
});

test('no match, and no text', () => {
  assert.deepEqual(hits(fixture(), 'zzz'), []);
  assert.equal(parseSearch('   '), '');
});

test('a parent cycle ends the walk and does not throw', () => {
  const c = new ColumnSet(2);
  c.setTypes(new Map([[TRIT, type('Tritanium', 'Mineral', 'Material')]]));
  c.setRoot({ id: JITA, kind: 'station', label: 'Jita', systemId: null, regionId: null, rank: 0 });
  assert.ok(c.appendChunk(chunk(0, [{ id: 1, type: TRIT, loc: 2, root: JITA, flag: 0 }, { id: 2, type: TRIT, loc: 1, root: JITA, flag: 0 }], ['Hangar'])));
  c.finishHolder(0);
  assert.deepEqual(hits(c, 'zzz'), []);
  assert.deepEqual(hits(c, 'trit'), [0, 1]);
});

test('parseSearch folds case and white space; canNarrow and condKey', () => {
  assert.equal(parseSearch('  TriT   Ore '), 'trit ore');
  assert.equal(parseSearch(undefined), '');
  assert.ok(canNarrow('trit', 'trita'));
  assert.ok(!canNarrow('trit', 'tri'));
  assert.ok(!canNarrow('', 'a'));
  assert.ok(!canNarrow('trit', 'pyer'));
  assert.equal(condKey(undefined), '');
  assert.equal(condKey([]), '');
  assert.equal(condKey([{ k: 'flagIs', flag: 1 }]), condKey([{ k: 'flagIs', flag: 1 }]));
  assert.notEqual(condKey([{ k: 'flagIs', flag: 1 }]), condKey([{ k: 'flagIs', flag: 2 }]));
});
