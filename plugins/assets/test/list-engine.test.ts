// ListEngine and the Worker shell: init, load, prices, query plumbing, yields, bad input. Runners are stubs or spies.
// (The sync engine's tests are in engine.test.ts; this file has its own name.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BIT_COPY } from '../src/worker/columns.js';
import { ListEngine, PRICE_STATES, stubQueryRunner, stubTreeRunner, YIELD_ROWS, type QueryRunner } from '../src/worker/engine.js';
import type { HolderChunkMsg, Msg, QueryMsg, WorkerMsg } from '../src/worker/protocol.js';
import { makeShell } from '../src/worker/worker.js';
import { T, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const ROOT = 60003760;
const NOW = 1_800_000_000_000;
interface Row { id: number; type?: number; qty?: number; loc?: number; bits?: number }

function chunk(holder: number, rows: Row[], gen = 1): HolderChunkMsg {
  const n = rows.length;
  return {
    type: 'holder-chunk', gen, holder,
    itemId: Float64Array.from(rows, r => r.id), typeId: Int32Array.from(rows, r => r.type ?? T.tritanium), quantity: Float64Array.from(rows, r => r.qty ?? 1),
    locationId: Float64Array.from(rows, r => r.loc ?? ROOT), rootId: new Float64Array(n).fill(ROOT), rootType: new Uint8Array(n),
    flag: new Uint16Array(n), flagNames: holder === 0 && gen === 1 ? ['Hangar'] : [], bits: Uint8Array.from(rows, r => r.bits ?? 0), depth: new Uint8Array(n),
    names: [],
  };
}
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const init: Msg = { type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW };
const holders: Msg = {
  type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW }, { idx: 1, ownerId: 9002, name: 'Beta', attention: false, dataAsOf: null }],
};
const q = (gen: number): QueryMsg => ({ type: 'query', gen, sort: [{ col: 'name', dir: 'asc' }] });

function loaded(): ListEngine {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run(init); e.run(holders);
  e.run({ type: 'load-begin', gen: 1, total: 4 });
  e.run(chunk(0, [{ id: 100, loc: ROOT, type: T.rifter }, { id: 101, loc: 100 }, { id: 99, loc: 100 }].sort((a, b) => a.id - b.id)));
  e.run(chunk(1, [{ id: 200 }]));
  e.run({ type: 'load-end', gen: 1 });
  return e;
}

test('init: ready carries the pack index and the types version; a broken pack answers pack_format', () => {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  const [r] = e.run(init);
  assert.equal(r.type, 'ready');
  if (r.type !== 'ready') return;
  assert.equal(r.typesVersion, 'test');
  assert.ok(r.packIndex.stationIds.includes(ROOT));
  assert.ok(r.packIndex.systemIds.includes(30000142));
  assert.ok(r.packIndex.shipOrContainerTypeIds.includes(T.rifter) && r.packIndex.shipOrContainerTypeIds.includes(T.cargoContainer));
  assert.deepEqual(e.run({ ...init, types: new ArrayBuffer(4) } as Msg), [{ type: 'error', gen: 0, code: 'pack_format' }]);
});

test('load: chunks append, a child that sorts before its container gets its parent at load-end, loaded counts rows', () => {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run(init); e.run(holders);
  assert.deepEqual(e.run({ type: 'load-begin', gen: 3, total: 4 }), []);
  e.run(chunk(0, [{ id: 99, loc: 100 }]));
  e.run(chunk(0, [{ id: 100, loc: ROOT, type: T.rifter }, { id: 101, loc: 100 }], 3));
  assert.equal(e.cols.parent[0], -1, 'its container came in a later chunk: open until the holder is done');
  e.run(chunk(1, [{ id: 200 }], 3));
  assert.equal(e.cols.parent[0], 1, 'resolved when the next holder starts');
  const out = e.run({ type: 'load-end', gen: 3 });
  assert.deepEqual(out, [{ type: 'loaded', gen: 3, rows: 4, total: 4 }]);
  assert.deepEqual(Array.from(e.cols.parent.subarray(0, 4)), [1, -1, 1, -1]);
  assert.equal(e.cols.holders.get(1)?.name, 'Beta');
  assert.equal(e.cols.types.get(T.rifter)?.name, 'Rifter');
});

test('a chunk the column set refuses answers bad_chunk with its gen and changes nothing', () => {
  const e = loaded();
  const n = e.cols.length;
  assert.deepEqual(e.run(chunk(1, [{ id: 150 }], 7)), [{ type: 'error', gen: 7, code: 'bad_chunk' }]); // holder 1 is not at the tail... after 200, 150 is unsorted
  assert.equal(e.cols.length, n);
});

test('F5a B15: holder-totals in the middle of a load does not finish the holder in load (its parents arrive in a later chunk)', () => {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run(init); e.run(holders);
  e.run({ type: 'load-begin', gen: 1, total: 4 });
  e.run(chunk(0, [{ id: 50 }]));
  e.run(chunk(1, [{ id: 99, loc: 100 }]));
  const [t] = e.run({ type: 'holder-totals', gen: 2, holder: 0 });
  assert.equal(t.type, 'totals');
  e.run(chunk(1, [{ id: 100, loc: ROOT, type: T.rifter }, { id: 101, loc: 100 }]));
  e.run({ type: 'load-end', gen: 1 });
  assert.deepEqual(Array.from(e.cols.parent.subarray(0, 4)), [-1, 2, -1, 2], 'the child that sorted before its container has its parent');
  // totals of the holder that is still loading see the parents found so far, and the later chunks still resolve the rest
  const f = new ListEngine(stubQueryRunner, stubTreeRunner);
  f.run(init); f.run(holders);
  f.run({ type: 'load-begin', gen: 1, total: 3 });
  f.run(chunk(0, [{ id: 99, loc: 100 }]));
  f.run({ type: 'holder-totals', gen: 2, holder: 0 });
  f.run(chunk(0, [{ id: 100 }], 2));
  f.run({ type: 'load-end', gen: 1 });
  assert.deepEqual(Array.from(f.cols.parent.subarray(0, 2)), [1, -1]);
});

test('F5a B6: load-begin allocates exactly the announced rows, not the next power of two', () => {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run({ type: 'load-begin', gen: 1, total: 1_048_577 });
  assert.equal(e.cols.capacity, 1_048_577);
  assert.equal(e.cols.allocatedBytes(), 1_048_577 * 43, '43 bytes per row at 1 048 577 rows, not 86');
  // the next announcement adds to what is loaded; a chunk that outgrows the announcement still fits (doubling is for unannounced growth only)
  const f = new ListEngine(stubQueryRunner, stubTreeRunner);
  f.run(holders);
  f.run({ type: 'load-begin', gen: 1, total: 3 });
  assert.equal(f.cols.capacity, 3);
  f.run(chunk(0, [{ id: 1 }, { id: 2 }, { id: 3 }]));
  f.run({ type: 'load-begin', gen: 2, total: 5 });
  assert.equal(f.cols.capacity, 8);
  f.run(chunk(1, Array.from({ length: 9 }, (_, i) => ({ id: i + 1 }))));
  assert.equal(f.cols.length, 12);
  assert.ok(f.cols.capacity >= 12);
});

test('holder-drop removes the rows; a reload of the holder works', () => {
  const e = loaded();
  e.run({ type: 'holder-drop', holder: 0 });
  assert.equal(e.cols.length, 1);
  assert.equal(e.cols.itemId[0], 200);
  e.run({ type: 'load-begin', gen: 2, total: 1 });
  e.run(chunk(0, [{ id: 5 }], 2));
  assert.deepEqual(e.run({ type: 'load-end', gen: 2 }), [{ type: 'loaded', gen: 2, rows: 2, total: 1 }]);
});

test('prices: values and price states by the 7.2 rules; settings re-evaluate staleness; custom wins; copies are estimated at 0', () => {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run(init); e.run(holders);
  e.run({ type: 'load-begin', gen: 1, total: 3 });
  e.run(chunk(0, [{ id: 1, qty: 10 }, { id: 2, type: T.pyerite, qty: 2 }, { id: 3, type: T.drakeBpc, bits: BIT_COPY }]));
  e.run({ type: 'load-end', gen: 1 });
  const state = (r: number): string => PRICE_STATES[e.cols.priceState[r]];
  assert.deepEqual([0, 1, 2].map(state), ['pending', 'pending', 'estimated']);
  assert.ok(Number.isNaN(e.cols.value[0]));

  const prices = (fetchedAt: number | null, custom: { typeId: number; variant: string; isk: number; setAt: number }[] = []): Msg => ({
    type: 'prices', typeIds: Int32Array.of(T.tritanium), average: Float64Array.of(5), adjusted: Float64Array.of(4), fetchedAt, staleHours: 24, failed: false, custom,
  });
  e.run(prices(NOW));
  assert.deepEqual([0, 1, 2].map(state), ['fresh', 'missing', 'estimated']);
  assert.equal(e.cols.value[0], 50);
  assert.ok(Number.isNaN(e.cols.value[1]), 'never 0');
  e.run({ type: 'settings', timeBasis: 'utc', staleHours: 24, now: NOW + 25 * 3_600_000 });
  assert.equal(state(0), 'stale');
  e.run(prices(NOW, [{ typeId: T.tritanium, variant: 'item', isk: 7, setAt: NOW }]));
  assert.deepEqual([state(0), e.cols.value[0]], ['custom', 70]);
});

test('places set root labels and regions from the universe; unknown roots seen in chunks are replaced in place', () => {
  const e = loaded();
  const at = e.cols.rootIndex(ROOT);
  e.run({ type: 'places', roots: [{ id: ROOT, kind: 'station', label: 'Jita IV', systemId: 30000142 }] });
  assert.equal(e.cols.rootIndex(ROOT), at);
  assert.equal(e.cols.roots[at].label, 'Jita IV');
  assert.equal(typeof e.cols.roots[at].regionId, 'number');
});

test('query, window, detail and tree plumbing: gens are echoed; windows before a query are empty; load-end re-runs the last query', () => {
  const seen: number[] = [];
  const spy: QueryRunner = {
    ...stubQueryRunner,
    *run(cols, m, env) { seen.push(m.gen); return yield* stubQueryRunner.run(cols, m, env); },
  };
  const e = new ListEngine(spy, stubTreeRunner);
  e.run(init); e.run(holders);
  assert.deepEqual(e.run({ type: 'window', gen: 1, start: 0, count: 5, cols: ['id'] }), [{ type: 'rows', gen: 1, start: 0, rows: [] }]);
  e.run({ type: 'load-begin', gen: 2, total: 2 });
  e.run(chunk(0, [{ id: 1 }, { id: 2 }]));
  assert.deepEqual(e.run(q(4)), [{ type: 'result', gen: 4, count: 2, total: 2 }]);
  const [w] = e.run({ type: 'window', gen: 4, start: 1, count: 5, cols: ['id', 'name'] });
  assert.equal(w.type, 'rows');
  if (w.type === 'rows') assert.deepEqual(w.rows.map(r => [r.row, r.cells]), [[1, ['2', 'Tritanium']]]);
  assert.deepEqual(e.run({ type: 'detail', gen: 5, row: 0 }), [{ type: 'detail', gen: 5, fields: { row: 0, itemId: 1, via: null, hub: null } }]);
  assert.deepEqual(e.run({ type: 'detail', gen: 6, row: 9 }), [{ type: 'error', gen: 6, code: 'bad_row' }]);
  assert.deepEqual(e.run({ type: 'tree-window', gen: 8, start: 0, count: 10 }), [{ type: 'tree-rows', gen: 8, start: 0, total: 0, rows: [] }]);
  const end = e.run({ type: 'load-end', gen: 2 });
  assert.deepEqual(end.map(r => r.type), ['loaded', 'result']);
  assert.deepEqual(seen, [4, 4], 'the last query ran again at load-end, with its own gen');
});

test('holder-totals answers the root totals through the tree runner', () => {
  const e = loaded();
  const [t] = e.run({ type: 'holder-totals', gen: 3, holder: 0 });
  assert.equal(t.type, 'totals');
  if (t.type === 'totals') assert.deepEqual(t.nodes.map(n => [n.kind, n.id, n.items]), [['root', ROOT, 3]]);
});

test('bulk work yields every 4096 rows so the page can slice it', () => {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run(init); e.run(holders);
  assert.equal(YIELD_ROWS, 4096);
  const n = 4096 * 2 + 10;
  e.run({ type: 'load-begin', gen: 1, total: n });
  let yields = 0;
  const g = e.handle(chunk(0, Array.from({ length: n }, (_, i) => ({ id: i + 1 }))));
  for (;;) { const r = g.next(); if (r.done) break; yields++; }
  assert.equal(yields, 2);
  yields = 0;
  const g2 = e.handle(q(1));
  for (;;) { const r = g2.next(); if (r.done) { assert.equal((r.value[0] as { count: number }).count, n); break; } yields++; }
  assert.equal(yields, 2);
});

test('the Worker shell: bad input gets bad_message, an engine fault gets internal, nothing throws, ready transfers its arrays', () => {
  const posts: { m: WorkerMsg; transfer: Transferable[] }[] = [];
  const boom: QueryRunner = { ...stubQueryRunner, run() { throw new Error('boom'); } };
  const shell = makeShell(new ListEngine(boom), (m, transfer) => posts.push({ m, transfer }));
  shell(null);
  shell({ type: 'query', gen: 5, sort: 'x' });
  shell({ type: 'nope' });
  assert.deepEqual(posts.map(p => p.m), [
    { type: 'error', gen: 0, code: 'bad_message' }, { type: 'error', gen: 5, code: 'bad_message' }, { type: 'error', gen: 0, code: 'bad_message' },
  ]);
  posts.length = 0;
  shell(q(9));
  assert.deepEqual(posts.map(p => p.m), [{ type: 'error', gen: 9, code: 'internal' }]);
  posts.length = 0;
  shell(init);
  assert.equal(posts[0].m.type, 'ready');
  assert.equal(posts[0].transfer.length, 3);
});

// Anchor: `result` carries the new index of the anchored item; -1 when it is not in the result; absent when the query has no anchor.
test('anchor: result returns the order index of the anchored item id, -1 when absent, nothing when the query has none', () => {
  const e = loaded(); // holder 0: 99, 100, 101; holder 1: 200 (stub order = load order)
  assert.deepEqual(e.run({ ...q(2), anchor: 101 }), [{ type: 'result', gen: 2, count: 4, total: 4, anchor: 2 }]);
  assert.deepEqual(e.run({ ...q(3), anchor: 200 }), [{ type: 'result', gen: 3, count: 4, total: 4, anchor: 3 }]);
  assert.deepEqual(e.run({ ...q(4), anchor: 555 }), [{ type: 'result', gen: 4, count: 4, total: 4, anchor: -1 }]);
  assert.deepEqual(e.run(q(5)), [{ type: 'result', gen: 5, count: 4, total: 4 }]);
});

test('anchor: after holder-drop and a fresh load of that holder, load-end re-runs the query and finds the item at its new index', () => {
  const e = loaded();
  e.run({ ...q(2), anchor: 101 });
  e.run({ type: 'holder-drop', holder: 0 });
  e.run({ type: 'load-begin', gen: 3, total: 4 });
  e.run(chunk(0, [{ id: 50 }, { id: 99, loc: 50 }, { id: 100 }, { id: 101, loc: 100 }], 3));
  // the query carried the anchor, so the re-run at load-end answers it without the page repeating the query
  const out = e.run({ type: 'load-end', gen: 3 });
  assert.deepEqual(out, [{ type: 'loaded', gen: 3, rows: 5, total: 4 }, { type: 'result', gen: 2, count: 5, total: 5, anchor: 4 }]);
  // load-end may carry a newer anchor, which replaces the query's
  const out2 = e.run({ type: 'load-end', gen: 4, anchor: 50 });
  assert.deepEqual(out2[1], { type: 'result', gen: 2, count: 5, total: 5, anchor: 1 });
  // and the anchored item gone after the reload is -1
  e.run({ type: 'holder-drop', holder: 0 });
  assert.deepEqual(e.run({ type: 'load-end', gen: 5 })[1], { type: 'result', gen: 2, count: 1, total: 1, anchor: -1 });
});
