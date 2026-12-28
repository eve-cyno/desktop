// parseMessage accepts every page -> Worker message and refuses anything else without throwing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, badMessage, MAX_WORTH_ROWS, MAX_ROWS, MAX_WINDOW, MAX_TREE_WINDOW, MSG_TYPES, type Msg } from '../src/worker/protocol.js';

function chunk(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'holder-chunk', gen: 3, holder: 1,
    itemId: new Float64Array([10, 11]), typeId: new Int32Array([34, 35]), quantity: new Float64Array([5, 1]),
    locationId: new Float64Array([60003760, 10]), rootId: new Float64Array([60003760, 60003760]), rootType: new Uint8Array([0, 0]),
    flag: new Uint16Array([0, 1]), flagNames: ['Hangar', 'Cargo'], bits: new Uint8Array([0, 1]), depth: new Uint8Array([0, 1]),
    names: [[1, 'My Ship']], ...over,
  };
}

const valid: Record<string, unknown>[] = [
  { type: 'init', types: new ArrayBuffer(4), universe: new ArrayBuffer(4), timeZone: 'Europe/Warsaw', timeBasis: 'local', now: 1_700_000_000_000 },
  { type: 'prices', typeIds: new Int32Array([34]), average: new Float64Array([5.5]), adjusted: new Float64Array([5.1]), fetchedAt: 1, staleHours: 24, failed: false,
    custom: [{ typeId: 34, variant: 'item', isk: 6, setAt: 2 }] },
  { type: 'prices', typeIds: new Int32Array(0), average: new Float64Array(0), adjusted: new Float64Array(0), fetchedAt: null, staleHours: 24, failed: true, custom: [] },
  { type: 'places', roots: [{ id: 60003760, kind: 'station', label: 'Jita IV', systemId: 30000142 }, { id: 5, kind: 'unknown', label: 'Unknown place 5', systemId: null }] },
  { type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alice', attention: false, dataAsOf: 1 }, { idx: 1, ownerId: 9002, name: 'Bob', attention: true, dataAsOf: null }] },
  { type: 'load-begin', gen: 1, total: 100000 },
  chunk(),
  chunk({ itemId: new Float64Array(0), typeId: new Int32Array(0), quantity: new Float64Array(0), locationId: new Float64Array(0), rootId: new Float64Array(0),
    rootType: new Uint8Array(0), flag: new Uint16Array(0), flagNames: [], bits: new Uint8Array(0), depth: new Uint8Array(0), names: [] }),
  { type: 'holder-drop', holder: 2 },
  { type: 'load-end', gen: 1 },
  { type: 'load-end', gen: 1, anchor: 10_000_000_123 },
  { type: 'query', gen: 2, sort: [] },
  { type: 'query', gen: 2, sort: [], anchor: 77 },
  { type: 'query', gen: 2, search: 'trit', conds: [{ k: 'itemIs', typeId: 34 }], sort: [{ col: 'value', dir: 'desc' }, { col: 'name', dir: 'asc' }] },
  { type: 'window', gen: 2, start: 0, count: 40, cols: ['name', 'qty'] },
  { type: 'detail', gen: 4, row: 7 },
  { type: 'detail', gen: 4, holder: 1, itemId: 1048874835329 },
  { type: 'tree-mode', gen: 5, mode: 'owner' },
  { type: 'tree-toggle', gen: 5, key: 'r:10000002/s:30000142', open: true },
  { type: 'tree-toggle', gen: 5, key: 'r:10000002', open: false, all: true },
  { type: 'tree-expand', gen: 5, all: true },
  { type: 'tree-expand', gen: 5, all: false },
  { type: 'tree-window', gen: 5, start: 120, count: 80 },
  { type: 'holder-totals', gen: 6, holder: 0 },
  { type: 'settings', timeBasis: 'utc', staleHours: 12, now: 5 },
  { type: 'worth', gen: 7, lines: { items: true, sellOrders: true, escrow: false, contracts: true, wallet: true }, by: 'owner', mask: [0, 1], orders: [], contracts: [], wallets: [{ holder: 0, balance: 10 }] },
  { type: 'export-rows', gen: 2, start: 0, count: 1000 },
  { type: 'scope', view: 'items', mask: [0] },
  { type: 'scope', view: 'tree', mask: null },
  { type: 'tree-search', text: 'tritanium' },
  { type: 'tree-contents', gen: 8, key: 'r:10000002/s:30000142/p:60003760' },
];

test('every message of plan 7.2 parses, and parseMessage returns it unchanged in content', () => {
  const types = new Set<string>();
  for (const m of valid) {
    const got = parseMessage(m);
    assert.notEqual(got, null, `${String(m.type)} should parse`);
    assert.equal((got as Msg).type, m.type);
    types.add(m.type as string);
  }
  assert.deepEqual([...types].sort(), [...new Set<string>(MSG_TYPES)].sort(), 'a sample for every page -> Worker message type, and no sample for an unknown one');
});

test('the parsed message carries the payload fields', () => {
  const q = parseMessage({ type: 'query', gen: 2, search: 'x', conds: [{ k: 'flagIs', flag: 3 }], sort: [{ col: 'a', dir: 'asc' }] });
  assert.deepEqual(q, { type: 'query', gen: 2, search: 'x', conds: [{ k: 'flagIs', flag: 3 }], sort: [{ col: 'a', dir: 'asc' }] });
  const t = parseMessage({ type: 'tree-toggle', gen: 1, key: 'k', open: true });
  assert.deepEqual(t, { type: 'tree-toggle', gen: 1, key: 'k', open: true });
});

test('Cond: all five kinds, placeIn with exactly one selector', () => {
  const ok = (c: unknown) => parseMessage({ type: 'query', gen: 1, conds: [c], sort: [] }) !== null;
  assert.ok(ok({ k: 'placeIn', rootIds: [1, 2] }));
  assert.ok(ok({ k: 'placeIn', systemId: 30000142 }));
  assert.ok(ok({ k: 'placeIn', regionId: 10000002 }));
  assert.ok(ok({ k: 'containerIs', itemId: 99, holder: 1 }));
  assert.ok(ok({ k: 'flagIs', flag: 0 }));
  assert.ok(ok({ k: 'ownerIn', ownerIds: [] }));
  assert.ok(ok({ k: 'itemIs', typeId: 34 }));
  assert.ok(!ok({ k: 'placeIn' }));
  assert.ok(!ok({ k: 'placeIn', systemId: 1, regionId: 2 }));
  assert.ok(!ok({ k: 'placeIn', rootIds: [1.5] }));
  assert.ok(!ok({ k: 'placeIn', systemId: -1 }));
  assert.ok(!ok({ k: 'containerIs', itemId: 1 }));
  assert.ok(!ok({ k: 'flagIs', flag: 70000 }));
  assert.ok(!ok({ k: 'ownerIn', ownerIds: 'x' }));
  assert.ok(!ok({ k: 'itemIs', typeId: '34' }));
  assert.ok(!ok({ k: 'hiddenIs' }), 'P2 conditions are not in P1');
  assert.ok(!ok(null));
});

test('unknown, missing or non-object input is refused', () => {
  for (const x of [null, undefined, 0, 'init', [], [{ type: 'init' }], {}, { type: 'nope' }, { type: 5 }, () => 1]) {
    assert.equal(parseMessage(x), null, String(x));
  }
});

test('integer ranges: gen, counts, holder index, windows', () => {
  const bad: Record<string, unknown>[] = [
    { type: 'load-begin', gen: -1, total: 1 }, { type: 'load-begin', gen: 1.5, total: 1 }, { type: 'load-begin', gen: 1, total: NaN },
    { type: 'load-end' }, { type: 'load-end', gen: '1' }, { type: 'load-end', gen: 1, anchor: -1 }, { type: 'load-end', gen: 1, anchor: 1.5 },
    { type: 'query', gen: 1, sort: [], anchor: '5' }, { type: 'query', gen: 1, sort: [], anchor: -2 },
    { type: 'holder-drop', holder: 65536 }, { type: 'holder-drop', holder: -1 },
    { type: 'window', gen: 1, start: 0, count: MAX_WINDOW + 1, cols: [] },
    { type: 'window', gen: 1, start: -1, count: 1, cols: [] },
    { type: 'window', gen: 1, start: 0, count: 1, cols: [''] },
    { type: 'window', gen: 1, start: 0, count: 1, cols: 'name' },
    { type: 'tree-window', gen: 1, start: 0, count: MAX_TREE_WINDOW + 1 },
    { type: 'detail', gen: 1, row: Infinity },
    // by identity (exactly one of `row` or `holder` + `itemId`
    { type: 'detail', gen: 1 }, { type: 'detail', gen: 1, holder: 0 }, { type: 'detail', gen: 1, itemId: 5 },
    { type: 'detail', gen: 1, row: 1, holder: 0, itemId: 5 }, { type: 'detail', gen: 1, holder: 65536, itemId: 5 }, { type: 'detail', gen: 1, holder: 0, itemId: -1 },
    { type: 'holder-totals', gen: 1, holder: 'a' },
    { type: 'tree-mode', gen: 1, mode: 'region' },
    { type: 'tree-toggle', gen: 1, key: '', open: true },
    { type: 'tree-toggle', gen: 1, key: 'k', open: 'yes' },
    { type: 'tree-toggle', gen: 1, key: 'k', open: true, all: 1 },
    { type: 'tree-expand', gen: 1 },
    { type: 'tree-expand', gen: 1, all: 1 },
    { type: 'tree-expand', all: true },
    { type: 'tree-contents', gen: 1, key: '' }, { type: 'tree-contents', gen: 1 }, { type: 'tree-contents', key: 'p:1' }, { type: 'tree-contents', gen: 1, key: 'p'.repeat(513) },
    { type: 'query', gen: 1 },
    { type: 'query', gen: 1, sort: [{ col: 'a', dir: 'up' }] },
    { type: 'query', gen: 1, sort: [], search: 5 },
    { type: 'query', gen: 1, sort: [], conds: 'x' },
    { type: 'settings', timeBasis: 'gmt', staleHours: 1, now: 1 },
    { type: 'settings', timeBasis: 'utc', staleHours: -1, now: 1 },
    { type: 'settings', timeBasis: 'utc', staleHours: 1 },
  ];
  for (const m of bad) assert.equal(parseMessage(m), null, JSON.stringify(m));
});

test('init: buffers and strings are checked', () => {
  const base = valid[0];
  for (const over of [{ types: new Uint8Array(4) }, { universe: 'x' }, { timeZone: '' }, { timeBasis: 'x' }, { now: 'now' }, { now: NaN }]) {
    assert.equal(parseMessage({ ...base, ...over }), null, JSON.stringify(Object.keys(over)));
  }
});

test('prices: array lengths must match, custom entries are checked', () => {
  const base = valid[1];
  assert.equal(parseMessage({ ...base, average: new Float64Array(2) }), null);
  assert.equal(parseMessage({ ...base, adjusted: new Float64Array(0) }), null);
  assert.equal(parseMessage({ ...base, typeIds: [34] }), null);
  assert.equal(parseMessage({ ...base, custom: [{ typeId: 1 }] }), null);
  assert.equal(parseMessage({ ...base, failed: 0 }), null);
});

test('places and holders: shapes, kinds, duplicate holder indices', () => {
  assert.equal(parseMessage({ type: 'places', roots: [{ id: 1, kind: 'planet', label: 'x', systemId: null }] }), null);
  assert.equal(parseMessage({ type: 'places', roots: [{ id: 1, kind: 'station', label: 'x' }] }), null);
  assert.equal(parseMessage({ type: 'places', roots: 'x' }), null);
  const h = { idx: 0, ownerId: 1, name: 'A', attention: false, dataAsOf: null };
  assert.equal(parseMessage({ type: 'holders', holders: [h, h] }), null);
  assert.equal(parseMessage({ type: 'holders', holders: [{ ...h, idx: 70000 }] }), null);
  assert.equal(parseMessage({ type: 'holders', holders: [{ ...h, attention: 'no' }] }), null);
});

test('holder-chunk: typed array kinds and equal lengths, name rows in range', () => {
  const bad: Record<string, unknown>[] = [
    chunk({ typeId: new Int32Array(3) }),
    chunk({ locationId: new Float64Array(1) }),
    chunk({ depth: new Uint8Array(0) }),
    chunk({ itemId: [10, 11] }),
    chunk({ flag: new Uint8Array(2) }),
    chunk({ quantity: new Float32Array(2) }),
    chunk({ flagNames: [1] }),
    chunk({ flagNames: 'Hangar' }),
    chunk({ names: [[2, 'out of range']] }),
    chunk({ names: [[-1, 'neg']] }),
    chunk({ names: [[0, 5]] }),
    chunk({ names: [[0]] }),
    chunk({ names: 'x' }),
    chunk({ holder: 70000 }),
    chunk({ gen: 'x' }),
  ];
  for (const m of bad) assert.equal(parseMessage(m), null, JSON.stringify(Object.keys(m).filter(k => m[k] === undefined)));
});

test('a hostile getter does not throw', () => {
  const evil = { get type(): string { throw new Error('boom'); } };
  assert.equal(parseMessage(evil), null);
});

test('badMessage answers bad_message with the gen of the input when it has one', () => {
  assert.deepEqual(badMessage({ type: 'window', gen: 9 }), { type: 'error', gen: 9, code: 'bad_message' });
  assert.deepEqual(badMessage(null), { type: 'error', gen: 0, code: 'bad_message' });
  assert.deepEqual(badMessage({ gen: -2 }), { type: 'error', gen: 0, code: 'bad_message' });
});

test('F5a B16: load-begin total is capped at MAX_ROWS (a forged total must not reserve gigabytes)', () => {
  assert.equal(MAX_ROWS, 2_000_000);
  assert.deepEqual(parseMessage({ type: 'load-begin', gen: 1, total: MAX_ROWS }), { type: 'load-begin', gen: 1, total: MAX_ROWS });
  assert.equal(parseMessage({ type: 'load-begin', gen: 1, total: MAX_ROWS + 1 }), null);
  assert.equal(parseMessage({ type: 'load-begin', gen: 1, total: 200_000_000 }), null);
  assert.equal(parseMessage({ type: 'load-begin', gen: 1, total: Number.MAX_SAFE_INTEGER }), null);
});

test('F5a B7: one overlong place label is cut to the limit; the rest of the places message is kept', () => {
  const long = 'x'.repeat(5000);
  const m = parseMessage({
    type: 'places', roots: [{ id: 1, kind: 'station', label: 'Jita IV', systemId: 30000142 }, { id: 2, kind: 'named', label: long, systemId: null }],
  });
  assert.ok(m && m.type === 'places');
  assert.equal(m.roots.length, 2);
  assert.equal(m.roots[0]!.label, 'Jita IV');
  assert.equal(m.roots[1]!.label.length, 4096);
  assert.equal(m.roots[1]!.label, long.slice(0, 4096));
  // a cut never splits a surrogate pair
  const emoji = `${'y'.repeat(4095)}\u{1F680}`;
  const e = parseMessage({ type: 'places', roots: [{ id: 3, kind: 'named', label: emoji, systemId: null }] });
  assert.ok(e && e.type === 'places');
  assert.equal(e.roots[0]!.label, 'y'.repeat(4095));
  // other faults of a root still refuse the message
  assert.equal(parseMessage({ type: 'places', roots: [{ id: 1, kind: 'station', label: 5, systemId: null }] }), null);
});

// The Worth row cap counts a contract's item rows as well as the contract itself.
test('worth row cap counts contract items: a contract with MAX_WORTH_ROWS items is refused, one with one fewer fits', () => {
  const c = (n: number): Record<string, unknown> => ({
    contractId: 1, contractType: 'item_exchange', status: 'outstanding', issuerId: 5, assigneeId: null, acceptorId: null, forCorporation: false, price: 1, buyout: null,
    issuedAt: 1, expiresAt: null, startLocationId: null, items: Array.from({ length: n }, () => ({ typeId: 34, isCopy: false, quantity: 1 })),
  });
  const msg = (n: number): Record<string, unknown> => ({ type: 'worth', gen: 7, lines: { items: true, sellOrders: true, escrow: false, contracts: true, wallet: true }, by: 'owner', mask: [0],
    orders: [], contracts: [{ holder: 0, rows: [c(n)] }], wallets: [] });
  assert.notEqual(parseMessage(msg(MAX_WORTH_ROWS - 1)), null, 'the contract row plus its items equal the cap');
  assert.equal(parseMessage(msg(MAX_WORTH_ROWS)), null, 'one more is over the cap');
});

// orders_history stores expired and cancelled orders; a state word the parser did not know refused the whole Worth message.
test('worth: an order of any short state word parses (expired, cancelled); a missing, non-string or overlong state is refused', () => {
  const order = (state: unknown): Record<string, unknown> => ({ typeId: 34, isBuy: false, volumeRemain: 1, escrow: null, issuedAt: 1, state, isCorporation: false, locationId: 60003760 });
  const msg = (state: unknown): Record<string, unknown> => ({ type: 'worth', gen: 7, lines: { items: true, sellOrders: true, escrow: false, contracts: true, wallet: true }, by: 'owner', mask: [0],
    orders: [{ holder: 0, rows: [order(state)] }], contracts: [], wallets: [] });
  for (const s of ['open', 'gone', 'expired', 'cancelled']) assert.notEqual(parseMessage(msg(s)), null, s);
  for (const s of [undefined, 5, null, 'x'.repeat(33)]) assert.equal(parseMessage(msg(s)), null, String(s));
});

test('a refused worth message answers an error that says it belongs to Worth; a refused list message does not', () => {
  assert.deepEqual(badMessage({ type: 'worth', gen: 4 }), { type: 'error', gen: 4, code: 'bad_message', of: 'worth' });
  assert.deepEqual(badMessage({ type: 'query', gen: 4 }), { type: 'error', gen: 4, code: 'bad_message' });
  assert.deepEqual(badMessage(null), { type: 'error', gen: 0, code: 'bad_message' });
});
