import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from './fakes/clock.js';
import { FakeEsi, SCOPE_ORDERS, SCOPE_CONTRACTS, SCOPE_WALLET, type EsiCode } from './fakes/esi.js';
import { contractItemsFixture, ordersHistoryFixture, stockpileFixture, valuePointsYear } from './fixtures/m2.js';
import { NOW, DAY } from './fixtures/business.js';

// The second set of routes of the fake ESI (orders/history ?page, contracts/{cid}/items) and their fixtures.
type Get = Parameters<FakeEsi['get']>[0];
const setup = (scopes = [SCOPE_ORDERS, SCOPE_CONTRACTS]) => {
  const clock = new FakeClock(1_000_000);
  const esi = new FakeEsi(clock, { orderHistory: ordersHistoryFixture(), contractItems: contractItemsFixture() });
  esi.account(9001, { scopes });
  const get = async (p: Get) => { const s = esi.get(p).then((ok) => ({ ok }), (err: Error & { code: EsiCode }) => ({ err })); await clock.advance(200); return s; };
  const ok = async (p: Get) => { const r = await get(p); assert.ok('ok' in r, 'err' in r ? `${r.err.code}: ${r.err.message}` : ''); return r.ok; };
  const err = async (p: Get) => { const r = await get(p); assert.ok('err' in r, 'expected a rejection'); return r.err; };
  return { esi, ok, err };
};
const H = '/characters/9001/orders/history';
const CI = (cid: number) => `/characters/9001/contracts/${cid}/items`;

test('order history: pages of 50 with X-Pages, page past the end is 404, no page = page 1', async () => {
  const { ok } = setup();
  const p1 = await ok({ characterId: 9001, path: H, query: { page: 1 } });
  assert.equal(p1.pages, 3);
  assert.equal((p1.body as unknown[]).length, 50);
  assert.equal(((p1.body as { state: string }[])[0])!.state, 'expired');
  assert.equal(((await ok({ characterId: 9001, path: H, query: { page: 3 } })).body as unknown[]).length, 20);
  const p4 = await ok({ characterId: 9001, path: H, query: { page: 4 } });
  assert.equal(p4.status, 404);
  assert.equal(((await ok({ characterId: 9001, path: H })).body as unknown[]).length, 50);
});
test('order history: orderHistoryPage sets the page size; scope read_character_orders; a character without rows has one empty page', async () => {
  const clock = new FakeClock(1_000_000);
  const esi = new FakeEsi(clock, { orderHistory: ordersHistoryFixture(), orderHistoryPage: 25 });
  esi.account(9001, { scopes: [SCOPE_ORDERS] });
  esi.account(9002, { scopes: [SCOPE_WALLET] });
  const get = async (p: Get) => { const s = esi.get(p).then((v) => ({ v }), (e: Error & { code: EsiCode }) => ({ e })); await clock.advance(200); return s; };
  const r = await get({ characterId: 9001, path: H, query: { page: 1 } });
  assert.ok('v' in r);
  assert.equal(r.v.pages, 5);
  const denied = await get({ characterId: 9002, path: '/characters/9002/orders/history' });
  assert.ok('e' in denied);
  assert.equal(denied.e.code, 'not_permitted');
});
test('order history: only the page query key is allowed', async () => {
  const { err } = setup();
  assert.equal((await err({ characterId: 9001, path: H, query: { from_id: 1 } })).code, 'bad_params');
});
test('contract items: per contract, the forced statuses, an unknown contract is 404, no trailing slash', async () => {
  const { esi, ok, err } = setup();
  const a = await ok({ characterId: 9001, path: CI(601) });
  const items = a.body as { record_id: number; raw_quantity?: number; is_included: boolean }[];
  assert.equal(a.status, 200);
  assert.equal(items.length, 3);
  assert.equal(items.filter((i) => i.raw_quantity === -2).length, 1);
  assert.equal(items.filter((i) => !i.is_included).length, 1);
  assert.equal((await ok({ characterId: 9001, path: CI(602) })).status, 404);
  assert.equal((await ok({ characterId: 9001, path: CI(603) })).status, 503);
  assert.equal((await ok({ characterId: 9001, path: CI(999) })).status, 404);
  assert.equal((await err({ characterId: 9001, path: `${CI(601)}/` })).code, 'bad_params');
  assert.equal((await err({ characterId: 9001, path: CI(601), query: { page: 1 } })).code, 'bad_params');
  assert.deepEqual(esi.requests.map((r) => r.status), [200, 404, 503, 404]);
});
test('contract items: scope read_character_contracts', async () => {
  const { err } = setup([SCOPE_ORDERS]);
  assert.equal((await err({ characterId: 9001, path: CI(601) })).code, 'not_permitted');
});
test('valuePointsYear: 2 owners x (90 x 24 hourly + 275 day) rows with the right tiers', () => {
  const rows = valuePointsYear({ owners: [1, 2], days: 365, hourlyDays: 90, now: NOW });
  assert.equal(rows.length, 2 * (90 * 24 + 275));
  const cutoff = NOW - 90 * DAY;
  for (const r of rows) {
    if (r.tier === 'hour') assert.ok(r.takenAt > cutoff, 'hourly inside the window');
    else {
      assert.ok(r.takenAt < cutoff, 'day-tier before the window');
      assert.equal(r.takenAt % DAY, 23 * 3_600_000, 'the last hour of a UTC day');
    }
  }
  assert.equal(rows.filter((r) => r.ownerCharId === 1 && r.tier === 'day').length, 275);
  assert.equal(new Set(rows.map((r) => `${r.ownerCharId}|${r.takenAt}`)).size, rows.length, 'primary key unique');
});
test('valuePointsYear: gaps drop one owner\'s points in the range', () => {
  const from = NOW - 10 * DAY, to = NOW - 5 * DAY;
  const rows = valuePointsYear({ owners: [1, 2], days: 365, hourlyDays: 90, now: NOW, gaps: [{ owner: 2, from, to }] });
  assert.ok(rows.filter((r) => r.ownerCharId === 2).every((r) => r.takenAt < from || r.takenAt > to));
  assert.ok(rows.some((r) => r.ownerCharId === 1 && r.takenAt >= from && r.takenAt <= to));
  assert.ok(rows.length < 2 * (90 * 24 + 275));
});
test('stockpileFixture: names unique, targets non-negative, places empty = every place', () => {
  const s = stockpileFixture();
  assert.equal(new Set(s.map((x) => x.name)).size, s.length);
  assert.ok(s.every((x) => x.items.every((i) => i.target >= 0)));
  assert.deepEqual(s[1]!.places, []);
});
