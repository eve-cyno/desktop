// The history query against a JS reference of the bucket rule, over the value points of fixtures/m2.ts on the store fake (the real engine and guard).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDb } from './fakes/db.js';
import { openStore } from '../src/store/store.js';
import { historyQuery, pointFromHistoryRow } from '../src/store/queries-history.js';
import { bucketize, type HistPoint } from '../src/logic/history.js';
import { cutoffOf } from '../src/logic/retention.js';
import type { ValuePointRow } from '../src/store/queries-worth.js';
import { valuePointsYear } from './fixtures/m2.js';
import { DAY, HOUR, NOW } from './fixtures/business.js';

const HOURLY_DAYS = 7;

export function toHistPoint(r: ValuePointRow): HistPoint {
  return {
    holder: r.holderId, takenAt: r.takenAt, tier: r.tier,
    lines: { items: r.itemsIsk, wallet: r.walletIsk, sellOrders: r.sellOrdersIsk, escrow: r.escrowIsk, contracts: r.contractsIsk },
    nullLines: r.nullLines, items: r.items, priced: r.priced, sellItems: r.sellItems, sellPriced: r.sellPriced, contractItems: 0, contractPriced: 0,
  };
}

/** The rule written out again, with no SQL: the last point of each (owner, holder, hour-or-day bucket) at or after `from`. */
function reference(rows: readonly ValuePointRow[], owners: readonly number[], from: number, cutoff: number, daily = false): HistPoint[] {
  const last = new Map<string, ValuePointRow>();
  for (const r of rows) {
    if (!owners.includes(r.ownerCharId) || r.takenAt < from) continue;
    const hour = !daily && r.tier === 'hour' && r.takenAt >= cutoff;
    const unit = hour ? HOUR : DAY;
    const key = `${r.ownerCharId}|${r.holderId}|${hour ? 'h' : 'd'}|${Math.floor(r.takenAt / unit)}`;
    const had = last.get(key);
    if (had === undefined || r.takenAt > had.takenAt) last.set(key, r);
  }
  return [...last.values()].map(toHistPoint);
}
const order = (a: HistPoint, b: HistPoint): number => a.holder - b.holder || a.takenAt - b.takenAt;

async function seeded(): Promise<{ db: FakeDb; rows: ValuePointRow[] }> {
  const db = new FakeDb({ now: () => NOW });
  const store = await openStore(db);
  void store;
  const rows = valuePointsYear({
    owners: [9001, 9002, 9003], days: 40, hourlyDays: HOURLY_DAYS, now: NOW,
    gaps: [{ owner: 9002, from: NOW - 30 * HOUR, to: NOW - 26 * HOUR }],
  }).map((r, i) => (i % 7 === 0 ? { ...r, sellOrdersIsk: 0, nullLines: 4 } : r));
  // Old hourly points inside one UTC day: only the later one of the two is the day's last point.
  const old = NOW - 20 * DAY;
  for (const [k, at] of [[1, old], [2, old + HOUR]] as const) {
    rows.push({ ...rows[0], takenAt: at + 7, tier: 'hour', itemsIsk: 777 * k });
  }
  const ins = db.raw.prepare(`INSERT OR REPLACE INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk,
    escrow_isk, contracts_isk, items, priced, price_as_of, sell_items, sell_priced, null_lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.raw.exec('BEGIN');
  for (const r of rows) ins.run(r.ownerCharId, r.holderKind, r.holderId, r.takenAt, r.tier, r.itemsIsk, r.walletIsk, r.sellOrdersIsk, r.escrowIsk, r.contractsIsk,
    r.items, r.priced, r.priceAsOf, r.sellItems, r.sellPriced, r.nullLines);
  db.raw.exec('COMMIT');
  return { db, rows };
}

test('the rows equal a JS reference of the bucket rule, and bucketize gives the same buckets on them', async () => {
  const { db, rows } = await seeded();
  const store = await openStore(db);
  const owners = [9001, 9002];
  const cutoff = cutoffOf(NOW, HOURLY_DAYS);
  for (const days of [3, 30, 40]) {
    const from = NOW - days * DAY - 3 * HOUR;
    const got = (await store.all(historyQuery(owners, from, cutoff))).rows.map(pointFromHistoryRow).sort(order);
    const want = reference(rows, owners, from, cutoff).sort(order);
    assert.ok(want.length > 0);
    assert.deepEqual(got, want, `${days} days`);
    for (const range of ['7d', '30d', '1y'] as const) {
      const o = { range, now: NOW, appliedDays: HOURLY_DAYS };
      assert.deepEqual(bucketize(got, o), bucketize(want, o), `${days} days, ${range}`);
    }
  }
});

test('daily: one row per holder and UTC day (the day\'s last point), and bucketize on them equals bucketize on every point for 1y and all', async () => {
  const { db, rows } = await seeded();
  const store = await openStore(db);
  const owners = [9001, 9002, 9003];
  const cutoff = cutoffOf(NOW, HOURLY_DAYS);
  const from = NOW - 40 * DAY;
  const got = (await store.all(historyQuery(owners, from, cutoff, true))).rows.map(pointFromHistoryRow).sort(order);
  const want = reference(rows, owners, from, cutoff, true).sort(order);
  assert.deepEqual(got, want);
  const days = new Set(got.map((p) => `${p.holder}|${Math.floor(p.takenAt / DAY)}`));
  assert.equal(days.size, got.length, 'one row per holder and UTC day');
  const every = rows.filter((r) => r.takenAt >= from).map(toHistPoint);
  assert.ok(got.length < every.length / 4, `${got.length} rows against ${every.length} stored`);
  for (const range of ['1y', 'all'] as const) {
    const o = { range, now: NOW, appliedDays: HOURLY_DAYS };
    assert.deepEqual(bucketize(got, o), bucketize(every, o), range);
  }
});

test('the day of the two old hourly points keeps the later one; an owner not listed never appears', async () => {
  const { db } = await seeded();
  const store = await openStore(db);
  const cutoff = cutoffOf(NOW, HOURLY_DAYS);
  const res = await store.all(historyQuery([9001], NOW - 40 * DAY, cutoff));
  const pts = res.rows.map(pointFromHistoryRow);
  assert.deepEqual([...new Set(pts.map((p) => p.holder))], [9001]);
  const old = NOW - 20 * DAY;
  const day = pts.filter((p) => Math.floor(p.takenAt / DAY) === Math.floor(old / DAY));
  assert.equal(day.length, 1);
  assert.equal(day[0].lines.items, 777 * 2);
  assert.deepEqual((await store.all(historyQuery([], NOW - 40 * DAY, cutoff))).rows, []);
});

test('the guard accepts the SQL: it is a plain read with ROW_NUMBER and json_each', async () => {
  const { db } = await seeded();
  const store = await openStore(db);
  const q = historyQuery([9001], NOW - DAY, cutoffOf(NOW, HOURLY_DAYS));
  assert.match(q.sql, /ROW_NUMBER\(\) OVER/);
  await assert.doesNotReject(store.all(q));
});
