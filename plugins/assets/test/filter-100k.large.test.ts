// 100 000 generated rows in ListEngine, three filters timed; the numbers are recorded in the README.
// Run alone: systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1200 node plugins/assets/scripts/test.mjs --large
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ListEngine } from '../src/worker/engine.js';
import type { Cond, HolderChunkMsg, WorkerMsg } from '../src/worker/protocol.js';
import { STATION_IDS, T, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const ROWS = 100_000, PAGE = 5000, NOW = 1_800_000_000_000;
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const TYPE_IDS = [T.tritanium, T.pyerite, T.mexallon, T.isogen, T.nocxium, T.shieldExtender, T.laser, T.laser2, T.rifter, T.mammoth, T.drake];

test('L-filter: 100 000 rows, three filters (time recorded)', () => {
  const e = new ListEngine();
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW });
  e.run({ type: 'places', roots: STATION_IDS.map((id, i) => ({ id, kind: 'station' as const, label: `Station ${String(i).padStart(2, '0')}`, systemId: i < 5 ? [30000142, 30002187, 30002659, 30002510, 30002053][i]! : null })) });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW }] });
  e.run({ type: 'load-begin', gen: 1, total: ROWS });
  for (let from = 0; from < ROWS; from += PAGE) {
    const m: HolderChunkMsg = {
      type: 'holder-chunk', gen: 1, holder: 0,
      itemId: new Float64Array(PAGE), typeId: new Int32Array(PAGE), quantity: new Float64Array(PAGE), locationId: new Float64Array(PAGE),
      rootId: new Float64Array(PAGE), rootType: new Uint8Array(PAGE), flag: new Uint16Array(PAGE), flagNames: from === 0 ? ['Hangar'] : [],
      bits: new Uint8Array(PAGE), depth: new Uint8Array(PAGE), names: [],
    };
    for (let i = 0; i < PAGE; i++) {
      const n = from + i;
      m.itemId[i] = 1_000_000_000 + n; m.typeId[i] = TYPE_IDS[n % TYPE_IDS.length]!; m.quantity[i] = 1 + ((n * 7919) % 5000);
      m.rootId[i] = STATION_IDS[n % STATION_IDS.length]!; m.locationId[i] = m.rootId[i]!; m.bits[i] = n % 7 === 0 ? 1 : 0;
    }
    assert.deepEqual(e.run(m), []);
  }
  e.run({ type: 'load-end', gen: 1 });
  assert.equal(e.cols.length, ROWS);

  const runs: [string, Cond][] = [
    ['text contains "trit" on name', { k: 'filter', spec: { all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'trit' } }] } }],
    ['quantity > 2500 AND place in system 30000142 AND single is no', { k: 'filter', spec: { all: [
      { col: 'quantity', cond: { type: 'number', op: '>', value: 2500 } }, { col: 'place', cond: { type: 'place', op: 'in', placeIds: [30000142] } },
      { col: 'single', cond: { type: 'yesno', op: 'no' } }] } }],
    ['name matches ^(tri|pye|laser).*(ium|ite|II)$ (Any column contains "station 0" in the any-of group)', { k: 'filter', spec: {
      all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: '^(tri|pye|medium).*(ium|ite|II)$' } }],
      anyOf: [{ col: null, cond: { type: 'text', op: 'contains', value: 'station 0' } }, { col: 'quantity', cond: { type: 'number', op: 'between', lo: 1, hi: 100 } }] } }],
  ];
  runs.forEach(([label, cond], i) => {
    const t0 = performance.now();
    const out: WorkerMsg[] = e.run({ type: 'query', gen: 20 + i, sort: [{ col: 'itemId', dir: 'asc' }], conds: [cond] });
    const ms = performance.now() - t0;
    const r = out[0]!;
    assert.equal(r.type, 'result', JSON.stringify(r));
    if (r.type !== 'result') return;
    console.log(`L-filter ${ROWS} rows, ${label}: ${ms.toFixed(0)} ms, ${r.count} rows`);
    assert.ok(r.count > 0 && r.count < ROWS, `${label}: ${r.count} rows`);
    assert.ok(ms <= 5000, `${label} took ${ms.toFixed(0)} ms`);
  });
});
