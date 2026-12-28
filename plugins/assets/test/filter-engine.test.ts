// The `filter` condition in the list Worker: the columns an entry names, the message check, pattern errors and the cap as `error` replies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ListEngine } from '../src/worker/engine.js';
import { parseMessage, type Cond, type HolderChunkMsg, type Msg, type WorkerMsg } from '../src/worker/protocol.js';
import { FilterError, runQuerySync } from '../src/worker/query.js';
import { runData } from '../src/worker/shell.js';
import { T, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const NOW = 1_800_000_000_000;
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const STATION = 60003760, OTHER = 60008494;
const TYPE_OF = [T.tritanium, T.pyerite, T.rifter, T.tritanium, T.drake];
const QTY = [1500, 1000, 1, 20, 1];
const ROOT_OF = [STATION, STATION, OTHER, OTHER, STATION];

function engine(): ListEngine {
  const e = new ListEngine();
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW });
  e.run({ type: 'places', roots: [{ id: STATION, kind: 'station', label: 'Jita IV', systemId: 30000142 }, { id: OTHER, kind: 'station', label: 'Amarr VIII', systemId: 30002187 }] });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW }] });
  e.run({ type: 'load-begin', gen: 1, total: 5 });
  const n = 5;
  const m: HolderChunkMsg = {
    type: 'holder-chunk', gen: 1, holder: 0,
    itemId: Float64Array.from([100, 101, 102, 103, 104]), typeId: Int32Array.from(TYPE_OF), quantity: Float64Array.from(QTY),
    locationId: Float64Array.from(ROOT_OF), rootId: Float64Array.from(ROOT_OF), rootType: new Uint8Array(n),
    flag: new Uint16Array(n), flagNames: ['Hangar'], bits: Uint8Array.from([0, 0, 1, 0, 1]), depth: new Uint8Array(n), names: [],
  };
  e.run(m);
  e.run({ type: 'load-end', gen: 1 });
  return e;
}
const filter = (spec: Extract<Cond, { k: 'filter' }>['spec']): Msg => ({ type: 'query', gen: 9, sort: [{ col: 'itemId', dir: 'asc' }], conds: [{ k: 'filter', spec }] });
const rowsOf = (e: ListEngine, out: WorkerMsg[]): number[] => {
  const r = out[0]!;
  assert.equal(r.type, 'result', JSON.stringify(r));
  if (r.type !== 'result') return [];
  return e.run({ type: 'window', gen: 10, start: 0, count: 10, cols: ['itemId'] }).flatMap(w => (w.type === 'rows' ? w.rows.map(x => Number(x.cells[0])) : []));
};

test('filter cond: text, number, place, yes/no and Any column read the column set', () => {
  const e = engine();
  const ids = (spec: Parameters<typeof filter>[0]) => rowsOf(e, e.run(filter(spec)));
  assert.deepEqual(ids({ all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'TRIT' } }] }), [100, 103]);
  assert.deepEqual(ids({ all: [{ col: 'quantity', cond: { type: 'number', op: '>', value: 10 } }] }), [100, 101, 103]);
  assert.deepEqual(ids({ all: [{ col: 'place', cond: { type: 'place', op: 'in', placeIds: [30002187] } }] }), [102, 103]);
  assert.deepEqual(ids({ all: [{ col: 'single', cond: { type: 'yesno', op: 'yes' } }] }), [102, 104]);
  assert.deepEqual(ids({ all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [9001] } }] }), [100, 101, 102, 103, 104]);
  assert.deepEqual(ids({ all: [{ col: null, cond: { type: 'text', op: 'contains', value: 'amarr' } }] }), [102, 103]);
  assert.deepEqual(ids({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: '^(tri|pye)' } }], anyOf: [{ col: 'quantity', cond: { type: 'number', op: '<', value: 100 } }, { col: 'single', cond: { type: 'yesno', op: 'yes' } }] }), [103]);
  assert.deepEqual(ids({ all: [{ col: 'name', cond: { type: 'text', op: 'is', value: 'x' }, off: true }] }), [100, 101, 102, 103, 104]);
});

test('filter cond: a refused pattern answers an error with the S09 text and an empty list', () => {
  const e = engine();
  const out = e.run(filter({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: '(a|a)+' } }] }));
  assert.deepEqual(out, [{ type: 'error', gen: 9, code: 'pattern_invalid', text: 'This pattern is not valid: nested repeats are not supported.' }]);
  assert.deepEqual(rowsOf(e, e.run({ type: 'query', gen: 11, sort: [{ col: 'itemId', dir: 'asc' }] })), [100, 101, 102, 103, 104]);
});

test('filter cond: a pattern run over the cap throws the timeout text', () => {
  const e = engine();
  let calls = 0;
  const cols = e.cols;
  const conds: Cond[] = [{ k: 'filter', spec: { all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: 'a' } }] } }];
  assert.throws(() => runQuerySync(cols, { sort: [], conds }, { clock: () => (calls++ === 0 ? 0 : 500) }),
    (err: unknown) => err instanceof FilterError && err.code === 'pattern_timeout' && err.text === 'This pattern took too long and was stopped. Try a simpler one.');
});

test('parseMessage checks a filter cond', () => {
  const ok = { type: 'query', gen: 1, sort: [{ col: 'name', dir: 'asc' }], conds: [{ k: 'filter', spec: { all: [{ col: 'name', cond: { type: 'text', op: 'is', value: 'x' }, off: true }], anyOf: [] } }] };
  assert.deepEqual(parseMessage(ok), ok);
  for (const bad of [
    { k: 'filter' }, { k: 'filter', spec: { all: [{ col: 'name', cond: { type: 'text', op: 'nope', value: 'x' } }] } },
    { k: 'filter', spec: { all: [{ col: 'q', cond: { type: 'number', op: '>', value: 'x' } }] } }, { k: 'filter', spec: { all: [{ col: '', cond: { type: 'yesno', op: 'yes' } }] } },
    { k: 'filter', spec: { all: Array.from({ length: 65 }, () => ({ col: null, cond: { type: 'yesno', op: 'yes' } })) } },
  ]) assert.equal(parseMessage({ ...ok, conds: [bad] }), null, JSON.stringify(bad).slice(0, 60));
});

// ---- a pattern over 500 characters is refused before compile ---------------------------------------------------------------------
const TOO_LONG = 'This pattern is too long. Use at most 500 characters.';
const matches = (value: string): Parameters<typeof filter>[0] => ({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value } }] });

test('AU-I1 carry: (?=\\B) 5 000 times is refused with the too-long text through the Worker query path', () => {
  const e = engine();
  assert.deepEqual(e.run(filter(matches('(?=\\B)'.repeat(5000)))), [{ type: 'error', gen: 9, code: 'pattern_invalid', text: TOO_LONG }]);
  assert.throws(() => runQuerySync(e.cols, { sort: [], conds: [{ k: 'filter', spec: matches('(?=\\B)'.repeat(5000)) }] }),
    (err: unknown) => err instanceof FilterError && err.code === 'pattern_invalid' && err.text === TOO_LONG);
});

test('AU-I1 carry: nesting deep enough to overflow the stack is refused as pattern_invalid, not answered as a generic engine error', () => {
  const e = engine();
  // 2 040 groups: 4 081 UTF-16 units, inside the message check (MAX_TEXT 4 096), and past the depth where compiling it threw RangeError on the main thread (~1 800).
  const deep = '('.repeat(2040) + 'a' + ')'.repeat(2040);
  assert.deepEqual(runData(e, filter(matches(deep))), [{ type: 'error', gen: 9, code: 'pattern_invalid', text: TOO_LONG }]);
});
