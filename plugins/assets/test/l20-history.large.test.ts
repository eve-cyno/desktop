// 30 owners x 365 days on the store fake, once with hourlyDays = 365 (262 800 hourly rows) and once with 90 (the default). Times `historyQuery` plus
// `bucketize` for every range. One resolution per range: 7d, 30d and 90d read hourly buckets, 1y and all read the last point of each UTC day, thinned in SQL.
// The target is 200 ms; the gate is 1 s for every range. The times are recorded as diagnostics and in the README.
// Run with: systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1200 node --test --test-concurrency=1 build/test/l20-history.large.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { FakeDb } from './fakes/db.js';
import { openStore } from '../src/store/store.js';
import { historyQuery, pointFromHistoryRow } from '../src/store/queries-history.js';
import { bucketize, RANGE_DAYS, type HistRange } from '../src/logic/history.js';
import { cutoffOf } from '../src/logic/retention.js';
import { valuePointsYear } from './fixtures/m2.js';
import { DAY, HOUR, NOW } from './fixtures/business.js';

const OWNERS = Array.from({ length: 30 }, (_, i) => 9001 + i);
const RANGES: HistRange[] = ['7d', '30d', '90d', '1y', 'all'];
const GATE_MS = 1000;

for (const hourlyDays of [365, 90]) {
  test(`L20: history query plus bucketize, 30 owners x 365 days, hourlyDays = ${hourlyDays} (target 200 ms, gate 1 s)`, { timeout: 1_200_000 }, async (t) => {
    const db = new FakeDb({ now: () => NOW });
    const store = await openStore(db);
    const rows = valuePointsYear({ owners: OWNERS, days: 365, hourlyDays, now: NOW });
    const ins = db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk,
      escrow_isk, contracts_isk, items, priced, price_as_of, sell_items, sell_priced, null_lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    db.raw.exec('BEGIN');
    for (const r of rows) ins.run(r.ownerCharId, r.holderKind, r.holderId, r.takenAt, r.tier, r.itemsIsk, r.walletIsk, r.sellOrdersIsk, r.escrowIsk, r.contractsIsk,
      r.items, r.priced, r.priceAsOf, r.sellItems, r.sellPriced, r.nullLines);
    db.raw.exec('COMMIT');
    t.diagnostic(`L20 hourlyDays ${hourlyDays}: ${rows.length} stored rows`);

    const cutoff = cutoffOf(NOW, hourlyDays);
    const run = async (range: HistRange): Promise<{ ms: number; queryMs: number; n: number; buckets: number }> => {
      const daily = range === '1y' || range === 'all';
      const from = range === 'all' ? 0 : NOW - RANGE_DAYS[range] * DAY - 3 * HOUR;
      const t0 = performance.now();
      const res = await store.all(historyQuery(OWNERS, from, cutoff, daily));
      const points = res.rows.map(pointFromHistoryRow);
      const queryMs = performance.now() - t0;
      const { buckets } = bucketize(points, { range, now: NOW, appliedDays: hourlyDays });
      const ms = performance.now() - t0;
      const newest = buckets[buckets.length - 1]!;
      assert.equal(newest.missing, 0);
      assert.equal(newest.counts.items.items, 30 * 100);
      if (daily) assert.ok(points.length <= 30 * 367, `${range}: ${points.length} rows cross the store`);
      return { ms, queryMs, n: points.length, buckets: buckets.length };
    };
    await run('7d'); // warm-up: the statement cache and the page cache
    for (const range of RANGES) {
      const r = await run(range);
      t.diagnostic(`L20 hourlyDays ${hourlyDays} ${range}: ${r.n} rows, ${r.buckets} buckets, query + bucketize ${r.ms.toFixed(1)} ms (query and row mapping ${r.queryMs.toFixed(1)} ms)`);
      assert.ok(r.ms < GATE_MS, `${range} took ${r.ms.toFixed(0)} ms, over the ${GATE_MS} ms gate`);
    }
  });
}
