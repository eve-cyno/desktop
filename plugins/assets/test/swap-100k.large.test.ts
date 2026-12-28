import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from './fixtures/assets.js';
import { HOLDER, OWNER, assetRows, openFresh, seedSync, stage, stageCountRaw, stageRows, swap } from './store-util.js';

// A swap of 100 000 staged rows for one holder; target <= 2 s on the fake db.
// Run with: systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1200 node --test --test-concurrency=1 build/test/*.large.test.js
test('L1: swap of 100 000 staged rows completes within 2 s (time recorded)', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  const rows = stageRows(generate(100_000, 7));
  for (let i = 0; i < rows.length; i += 1000) await stage(store, rows.slice(i, i + 1000));
  assert.equal(stageCountRaw(db, OWNER), 100_000);
  const t0 = performance.now();
  await swap(store);
  const ms = performance.now() - t0;
  console.log(`L1 swap 100000 rows: ${ms.toFixed(0)} ms`);
  assert.equal(assetRows(db, OWNER, HOLDER).length, 100_000);
  assert.equal(stageCountRaw(db, OWNER), 0);
  assert.ok(ms <= 2000, `swap took ${ms.toFixed(0)} ms`);
});
