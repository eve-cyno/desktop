// 1 000 000 rows in the column set. Typed-array bytes per row <= 48; the load time is recorded.
// Run alone: systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1200 node plugins/assets/scripts/test.mjs --large
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ColumnSet, BYTES_PER_ROW } from '../src/worker/columns.js';
import type { HolderChunkMsg } from '../src/worker/protocol.js';

const ROWS = 1_000_000, HOLDERS = 4, PAGE = 5000;

test('1 000 000 rows: bytes per row and load time', () => {
  const c = new ColumnSet(ROWS);
  const t0 = performance.now();
  const per = ROWS / HOLDERS;
  for (let h = 0; h < HOLDERS; h++) {
    for (let from = 0; from < per; from += PAGE) {
      const m: HolderChunkMsg = {
        type: 'holder-chunk', gen: 1, holder: h,
        itemId: new Float64Array(PAGE), typeId: new Int32Array(PAGE), quantity: new Float64Array(PAGE), locationId: new Float64Array(PAGE),
        rootId: new Float64Array(PAGE), rootType: new Uint8Array(PAGE), flag: new Uint16Array(PAGE), flagNames: from === 0 && h === 0 ? ['Hangar'] : [],
        bits: new Uint8Array(PAGE), depth: new Uint8Array(PAGE), names: [],
      };
      for (let i = 0; i < PAGE; i++) {
        const n = h * per + from + i; // row number; item ids ascend within a holder
        m.itemId[i] = 1_000_000_000 + n; m.typeId[i] = 34 + (n % 500); m.quantity[i] = 1 + (n % 97);
        m.rootId[i] = 60000000 + (n % 40); m.locationId[i] = i % 3 === 0 && i > 0 ? m.itemId[i - 1] : m.rootId[i];
        m.depth[i] = i % 3 === 0 && i > 0 ? 1 : 0;
      }
      assert.ok(c.appendChunk(m));
    }
    c.finishHolder(h);
  }
  const ms = performance.now() - t0;
  assert.equal(c.length, ROWS);
  assert.equal(c.capacity, ROWS, 'no doubling when the count is known');
  const bytes = c.allocatedBytes() / c.length;
  assert.equal(bytes, BYTES_PER_ROW);
  assert.ok(bytes <= 48, `bytes per row ${bytes}`);
  assert.equal(c.segments.length, HOLDERS);
  console.log(`L2: ${ROWS} rows, ${bytes} B/row (${(c.allocatedBytes() / 1e6).toFixed(1)} MB), load ${ms.toFixed(0)} ms`);
});
