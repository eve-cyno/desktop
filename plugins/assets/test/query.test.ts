// Query execution over a column set loaded from the generated fixture. Every result is compared with a brute-force reference.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ColumnSet } from '../src/worker/columns.js';
import type { TypeEntry } from '../src/worker/columns.js';
import type { Cond, HolderChunkMsg } from '../src/worker/protocol.js';
import { runQuery, runQuerySync, SORT_COLS } from '../src/worker/query.js';
import type { QueryResult } from '../src/worker/query.js';
import { generate } from './fixtures/assets.js';
import type { AssetRow } from './fixtures/assets.js';
import { CATEGORIES, GROUPS, STATION_IDS, TYPES } from './fixtures/packs.js';

const SYSTEMS = [30000142, 30002187, 30002659, 30002510, 30002053];

function typeTable(): Map<number, TypeEntry> {
  const m = new Map<number, TypeEntry>();
  for (const t of TYPES) {
    const g = GROUPS.find(x => x.id === t.group)!;
    m.set(t.id, { name: t.name, group: g.name, category: CATEGORIES.find(c => c[0] === g.category)![1], volume: t.volume, packaged: t.packaged, rank: 0 });
  }
  return m;
}

/** One holder's rows as a chunk: sorted by item id, root resolved through the container chain, flags interned into `known`. */
function toChunk(holder: number, rows: AssetRow[], known: string[]): HolderChunkMsg {
  const sorted = [...rows].sort((a, b) => a.item_id - b.item_id);
  const byId = new Map(sorted.map(r => [r.item_id, r]));
  const rootOf = (r: AssetRow): number => { let x = r; while (x.location_type === 'item' && byId.has(x.location_id)) x = byId.get(x.location_id)!; return x.location_id; };
  const flagNames: string[] = [];
  const flagIdx = (f: string): number => {
    let i = known.indexOf(f);
    if (i < 0) { i = known.length; known.push(f); flagNames.push(f); }
    return i;
  };
  const n = sorted.length;
  return {
    type: 'holder-chunk', gen: 1, holder,
    itemId: Float64Array.from(sorted, r => r.item_id), typeId: Int32Array.from(sorted, r => r.type_id), quantity: Float64Array.from(sorted, r => r.quantity),
    locationId: Float64Array.from(sorted, r => r.location_id), rootId: Float64Array.from(sorted, rootOf), rootType: new Uint8Array(n),
    flag: Uint16Array.from(sorted, r => flagIdx(r.location_flag)), flagNames, bits: new Uint8Array(n), depth: new Uint8Array(n),
    // a custom name on every 50th row that is a container or ship type
    names: sorted.flatMap((r, i): [number, string][] => (i % 50 === 0 && r.is_singleton ? [[i, `Name ${r.item_id % 97}`]] : [])),
  };
}

/** Two holders of `n` rows each; values set on every third row so some rows stay NaN. */
function load(n: number): ColumnSet {
  const a = generate(n, 1), b = generate(n, 2);
  const c = new ColumnSet(2 * n);
  c.setTypes(typeTable());
  c.setHolder({ idx: 0, ownerId: 9001, name: 'Alice Alpha', attention: false, dataAsOf: null });
  c.setHolder({ idx: 1, ownerId: 9002, name: 'Bob Beta', attention: false, dataAsOf: null });
  STATION_IDS.forEach((id, i) => c.setRoot({ id, kind: 'station', label: `Station ${id}`, systemId: SYSTEMS[i % 5]!, regionId: 10000000 + (i % 2), rank: 0 }));
  const known: string[] = [];
  for (const [h, rows] of [[0, a], [1, b]] as const) {
    assert.ok(c.appendChunk(toChunk(h, rows, known)));
    c.finishHolder(h);
  }
  for (let r = 0; r < c.length; r++) c.value[r] = r % 3 === 0 ? NaN : (r * 7919) % 10007;
  return c;
}

const ids = (c: ColumnSet, res: QueryResult): number[] => Array.from(res.rows, r => c.itemId[r]);
const run = (c: ColumnSet, q: Parameters<typeof runQuerySync>[1], o?: Parameters<typeof runQuerySync>[2]) => runQuerySync(c, q, o);

test('no search, no conditions: every row, ordered by item id by default', () => {
  const c = load(1500);
  const res = run(c, { sort: [] });
  assert.equal(res.count, c.length);
  assert.equal(res.total, c.length);
  assert.equal(res.rows.length, c.length);
  assert.deepEqual(ids(c, res), Array.from({ length: c.length }, (_, r) => c.itemId[r]).sort((x, y) => x - y));
});

test('every condition filters like its brute-force reference; several are ANDed', () => {
  const c = load(2000);
  const sorted = (cond: Cond[]) => ids(c, run(c, { conds: cond, sort: [] }));
  const ref = (pred: (r: number) => boolean) => Array.from({ length: c.length }, (_, r) => r).filter(pred).map(r => c.itemId[r]).sort((x, y) => x - y);

  const some = STATION_IDS.slice(0, 3);
  assert.deepEqual(sorted([{ k: 'placeIn', rootIds: some }]), ref(r => some.includes(c.roots[c.root[r]].id)));
  assert.deepEqual(sorted([{ k: 'placeIn', systemId: SYSTEMS[1]! }]), ref(r => c.roots[c.root[r]].systemId === SYSTEMS[1]));
  assert.deepEqual(sorted([{ k: 'placeIn', regionId: 10000001 }]), ref(r => c.roots[c.root[r]].regionId === 10000001));
  assert.deepEqual(sorted([{ k: 'flagIs', flag: c.flags.findIndex(f => f.label === 'Deliveries') }]), ref(r => c.flags[c.flag[r]].label === 'Deliveries'));
  assert.deepEqual(sorted([{ k: 'ownerIn', ownerIds: [9002] }]), ref(r => c.holder[r] === 1));
  assert.deepEqual(sorted([{ k: 'ownerIn', ownerIds: [] }]), []);
  assert.deepEqual(sorted([{ k: 'itemIs', typeId: 34 }]), ref(r => c.typeId[r] === 34));
  assert.deepEqual(sorted([{ k: 'itemIs', typeId: 34 }, { k: 'ownerIn', ownerIds: [9001] }]), ref(r => c.typeId[r] === 34 && c.holder[r] === 0));
  assert.ok(sorted([{ k: 'itemIs', typeId: 34 }]).length > 0);
});

test('containerIs keeps the direct children of one container; an unknown container matches nothing', () => {
  const c = load(2000);
  let box = -1;
  for (let r = 0; r < c.length; r++) if (c.holder[r] === 0 && c.parent[r] >= 0) { box = c.parent[r]; break; }
  assert.ok(box >= 0);
  const want = Array.from({ length: c.length }, (_, r) => r).filter(r => c.parent[r] === box).map(r => c.itemId[r]);
  assert.ok(want.length > 0);
  const res = run(c, { conds: [{ k: 'containerIs', itemId: c.itemId[box], holder: 0 }], sort: [] });
  assert.deepEqual(ids(c, res), want.sort((x, y) => x - y));
  assert.equal(run(c, { conds: [{ k: 'containerIs', itemId: 1, holder: 0 }], sort: [] }).count, 0);
});

/** Reference search: all text of the row, plus type, name and flag text of every ancestor. */
function refSearch(c: ColumnSet, needle: string): number[] {
  const t = (r: number) => c.types.get(c.typeId[r]);
  const typeText = (r: number) => [t(r)?.name, t(r)?.group, t(r)?.category];
  const out: number[] = [];
  for (let r = 0; r < c.length; r++) {
    const own = [...typeText(r), c.roots[c.root[r]].label, c.holders.get(c.holder[r])!.name, c.names.get(r)];
    let all = own.some(s => s?.toLowerCase().includes(needle));
    for (let p = c.parent[r]; !all && p >= 0; p = c.parent[p]) {
      all = [...typeText(p), c.names.get(p), c.flags[c.flag[p]].label].some(s => s?.toLowerCase().includes(needle));
    }
    if (all) out.push(r);
  }
  return out.map(r => c.itemId[r]).sort((x, y) => x - y);
}

test('search: every dimension equals the reference (type, group, category, place, holder, custom name, container path)', () => {
  const c = load(3000);
  for (const text of ['trit', 'MINERAL', 'frigate', 'celestial', 'station 6001', 'alice', 'bob beta', 'name 5', 'hangar', 'unlocked', 'zzzz', 'drake']) {
    const got = ids(c, run(c, { search: text, sort: [] }));
    assert.deepEqual(got, refSearch(c, text.toLowerCase().trim()), text);
  }
  assert.ok(run(c, { search: 'trit', sort: [] }).count > 0);
  assert.ok(run(c, { search: 'unlocked', sort: [] }).count > 0); // reached only by the container path of a flag
});

test('search and conditions together', () => {
  const c = load(2000);
  const res = run(c, { search: 'trit', conds: [{ k: 'ownerIn', ownerIds: [9002] }], sort: [] });
  const want = refSearch(c, 'trit');
  const bob = new Set(Array.from({ length: c.length }, (_, r) => r).filter(r => c.holder[r] === 1).map(r => c.itemId[r]));
  assert.deepEqual(ids(c, res), want.filter(i => bob.has(i)));
});

test('narrowing: an extended text scans only the previous result and equals a full run', () => {
  const c = load(3000);
  const first = run(c, { search: 'tri', sort: [] });
  assert.equal(first.scanned, c.length);
  const narrowed = run(c, { search: 'trit', sort: [] }, { previous: first });
  assert.equal(narrowed.scanned, first.count);
  const full = run(c, { search: 'trit', sort: [] });
  assert.equal(full.scanned, c.length);
  assert.deepEqual(Array.from(narrowed.rows), Array.from(full.rows));
  // two steps
  const third = run(c, { search: 'trita', sort: [] }, { previous: narrowed });
  assert.equal(third.scanned, narrowed.count);
  assert.deepEqual(Array.from(third.rows), Array.from(run(c, { search: 'trita', sort: [] }).rows));
});

test('narrowing is refused when the text is shorter or different, the conditions change, or rows were loaded', () => {
  const c = load(1500);
  const base = run(c, { search: 'trit', conds: [{ k: 'ownerIn', ownerIds: [9001] }], sort: [] });
  assert.equal(run(c, { search: 'tri', conds: [{ k: 'ownerIn', ownerIds: [9001] }], sort: [] }, { previous: base }).scanned, c.length);
  assert.equal(run(c, { search: 'pyer', conds: [{ k: 'ownerIn', ownerIds: [9001] }], sort: [] }, { previous: base }).scanned, c.length);
  assert.equal(run(c, { search: 'trita', conds: [{ k: 'ownerIn', ownerIds: [9002] }], sort: [] }, { previous: base }).scanned, c.length);
  assert.equal(run(c, { search: 'trita', sort: [] }, { previous: base }).scanned, c.length);
  const grown = load(1600);
  assert.equal(run(grown, { search: 'trita', conds: [{ k: 'ownerIn', ownerIds: [9001] }], sort: [] }, { previous: base }).scanned, grown.length);
  // the same filters but the text extended: narrowed, with the conditions not evaluated again
  assert.equal(run(c, { search: 'trita', conds: [{ k: 'ownerIn', ownerIds: [9001] }], sort: [] }, { previous: base }).scanned, base.count);
});

test('sort: multi-key over typed columns, ties by item id, NaN values last in both directions', () => {
  const c = load(2000);
  const rows = Array.from({ length: c.length }, (_, r) => r);
  const tn = (r: number) => c.types.get(c.typeId[r])!.name;
  const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  const q = run(c, { sort: [{ col: 'quantity', dir: 'desc' }] });
  assert.deepEqual(ids(c, q), [...rows].sort((a, b) => c.quantity[b] - c.quantity[a] || c.itemId[a] - c.itemId[b]).map(r => c.itemId[r]));

  const two = run(c, { sort: [{ col: 'name', dir: 'asc' }, { col: 'quantity', dir: 'desc' }] });
  assert.deepEqual(ids(c, two), [...rows].sort((a, b) => cmpStr(tn(a).toLowerCase(), tn(b).toLowerCase()) || c.quantity[b] - c.quantity[a] || c.itemId[a] - c.itemId[b]).map(r => c.itemId[r]));

  for (const dir of ['asc', 'desc'] as const) {
    const v = run(c, { sort: [{ col: 'value', dir }] });
    const vals = Array.from(v.rows, r => c.value[r]);
    const firstNaN = vals.findIndex(Number.isNaN);
    assert.ok(firstNaN > 0);
    assert.ok(vals.slice(firstNaN).every(Number.isNaN), `NaN last, ${dir}`);
    const real = vals.slice(0, firstNaN);
    assert.deepEqual(real, [...real].sort((a, b) => (dir === 'asc' ? a - b : b - a)));
  }
});

test('sort: place, owner, flag, group, category, container and item id columns order by text rank', () => {
  const c = load(1500);
  for (const col of SORT_COLS) {
    for (const dir of ['asc', 'desc'] as const) {
      const res = run(c, { sort: [{ col, dir }] });
      assert.equal(res.count, c.length, col);
      assert.equal(new Set(res.rows).size, c.length, `${col} ${dir}: a permutation`);
    }
  }
  const place = run(c, { sort: [{ col: 'place', dir: 'asc' }] });
  const labels = Array.from(place.rows, r => c.roots[c.root[r]].label.toLowerCase());
  assert.deepEqual(labels, [...labels].sort());
  const owner = run(c, { sort: [{ col: 'owner', dir: 'desc' }] });
  assert.equal(c.holder[owner.rows[0]], 1);
  assert.equal(c.holder[owner.rows[owner.count - 1]], 0);
  // an unknown column falls back to item id
  assert.deepEqual(ids(c, run(c, { sort: [{ col: 'nope', dir: 'asc' }] })), ids(c, run(c, { sort: [] })));
});

test('search then sort: the result is the matches in the sort order', () => {
  const c = load(2000);
  const res = run(c, { search: 'pyer', sort: [{ col: 'quantity', dir: 'asc' }] });
  const qs = Array.from(res.rows, r => c.quantity[r]);
  assert.deepEqual(qs, [...qs].sort((a, b) => a - b));
  assert.deepEqual([...ids(c, res)].sort((a, b) => a - b), refSearch(c, 'pyer'));
});

test('runQuery is a generator: it yields every `yieldEvery` rows and returns the result', () => {
  const c = load(2000); // 4000 rows
  const g = runQuery(c, { search: 'trit', sort: [{ col: 'quantity', dir: 'asc' }] }, { yieldEvery: 500 });
  let yields = 0;
  let step = g.next();
  while (!step.done) { yields++; step = g.next(); }
  assert.ok(yields >= 8, `yielded ${yields} times`);
  assert.equal(step.value.total, c.length);
  assert.deepEqual(ids(c, step.value), ids(c, run(c, { search: 'trit', sort: [{ col: 'quantity', dir: 'asc' }] })));
  // the default is every 4096 rows
  const d = runQuery(load(5000), { search: 'zzz', sort: [] });
  let dy = 0;
  for (let s = d.next(); !s.done; s = d.next()) dy++;
  assert.ok(dy >= 2 && dy < 10, `default yields ${dy}`);
});

test('F5a B11: the volume sort uses the volume the cell shows (packaged for stacks): ten Vexors sort by 100 000 m3, not 150 000', () => {
  const c = new ColumnSet(5);
  c.setTypes(new Map<number, TypeEntry>([
    [1, { name: 'Vexor', group: null, category: null, volume: 15_000, packaged: 10_000, rank: 0 }],
    [2, { name: 'Ibis', group: null, category: null, volume: 120_000, packaged: null, rank: 0 }],
    [3, { name: 'Unpacked', group: null, category: null, volume: null, packaged: null, rank: 0 }],
  ]));
  const rows: [number, number, number, number][] = [ // id, type, quantity, bits
    [10, 1, 10, 0], // ten Vexors in a stack: 10 x 10 000 = 100 000
    [11, 2, 1, 1], // one assembled Ibis: 120 000
    [12, 1, 1, 1], // one assembled Vexor: 15 000
    [13, 3, 4, 0], // a type with no volume: last in both directions
  ];
  const n = rows.length;
  assert.ok(c.appendChunk({
    type: 'holder-chunk', gen: 1, holder: 0, itemId: Float64Array.from(rows, r => r[0]), typeId: Int32Array.from(rows, r => r[1]), quantity: Float64Array.from(rows, r => r[2]),
    locationId: new Float64Array(n).fill(60003760), rootId: new Float64Array(n).fill(60003760), rootType: new Uint8Array(n), flag: new Uint16Array(n), flagNames: ['Hangar'],
    bits: Uint8Array.from(rows, r => r[3]), depth: new Uint8Array(n), names: [],
  }));
  c.finishHolder(0);
  assert.deepEqual(ids(c, run(c, { sort: [{ col: 'volume', dir: 'asc' }] })), [12, 10, 11, 13]);
  assert.deepEqual(ids(c, run(c, { sort: [{ col: 'volume', dir: 'desc' }] })), [11, 10, 12, 13]);
});

test('an empty column set answers an empty result', () => {
  const res = run(new ColumnSet(0), { search: 'x', sort: [{ col: 'name', dir: 'asc' }] });
  assert.equal(res.count, 0);
  assert.equal(res.total, 0);
});
