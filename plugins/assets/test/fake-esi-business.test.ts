import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from './fakes/clock.js';
import { FakeEsi, SCOPE_ASSETS, SCOPE_CONTRACTS, SCOPE_JOBS, SCOPE_ORDERS, SCOPE_WALLET, SCOPE_BLUEPRINTS, BUSINESS_CACHE_MS, type EsiCode, type BizKind } from './fakes/esi.js';
import { businessWorld, contractRow, contractRows, journalRows, jobRow, orderRow, transactionRows, THIRD_PARTY } from './fixtures/business.js';

// The business routes of the fake ESI: scopes, paging, from_id, include_completed, cache ages, the query allow-list.
const ALL = [SCOPE_WALLET, SCOPE_ORDERS, SCOPE_JOBS, SCOPE_CONTRACTS, SCOPE_BLUEPRINTS];
const P = (id: number, what: string) => `/characters/${id}/${what}`;
type Get = Parameters<FakeEsi['get']>[0];
const setup = (opts: ConstructorParameters<typeof FakeEsi>[1] = {}, scopes = ALL) => {
  const clock = new FakeClock(1_000_000);
  const esi = new FakeEsi(clock, opts);
  esi.account(1, { scopes, business: businessWorld()[9001] });
  const get = async (p: Get) => { const s = esi.get(p).then((ok) => ({ ok }), (err: Error & { code: EsiCode }) => ({ err })); await clock.advance(200); return s; };
  const ok = async (p: Get) => { const r = await get(p); assert.ok('ok' in r, 'err' in r ? `${r.err.code}: ${r.err.message}` : ''); return r.ok; };
  const err = async (p: Get) => { const r = await get(p); assert.ok('err' in r, 'expected a rejection'); return r.err; };
  return { clock, esi, get, ok, err };
};

test('wallet: the balance as a bare number, no paging', async () => {
  const { ok } = setup();
  const r = await ok({ characterId: 1, path: P(1, 'wallet') });
  assert.equal(r.status, 200);
  assert.equal(r.body, 250_000);
  assert.equal(r.pages, null);
});
test('journal: newest id first, paged at pageSize with X-Pages, a page past the end is 404', async () => {
  const { esi, ok } = setup({ pageSize: 20 });
  esi.business(1, { journal: journalRows(45) });
  const p1 = await ok({ characterId: 1, path: P(1, 'wallet/journal'), query: { page: 1 } });
  assert.equal(p1.pages, 3);
  assert.deepEqual((p1.body as { id: number }[]).map((r) => r.id).slice(0, 3), [45, 44, 43]);
  const p3 = await ok({ characterId: 1, path: P(1, 'wallet/journal'), query: { page: 3 } });
  assert.equal((p3.body as unknown[]).length, 5);
  const p4 = await ok({ characterId: 1, path: P(1, 'wallet/journal'), query: { page: 4 } });
  assert.equal(p4.status, 404);
  const none = await ok({ characterId: 1, path: P(1, 'wallet/journal') });
  assert.equal((none.body as unknown[]).length, 20, 'no page = page 1');
});
test('transactions: newest first, from_id gives the rows below it, so a reader walks back until empty', async () => {
  const { esi, ok } = setup({ pageSize: 10 });
  esi.business(1, { transactions: transactionRows(25) });
  const seen: number[] = [];
  let from: number | undefined;
  for (let i = 0; i < 10; i++) {
    const r = await ok({ characterId: 1, path: P(1, 'wallet/transactions'), ...(from === undefined ? {} : { query: { from_id: from } }) });
    const ids = (r.body as { transaction_id: number }[]).map((x) => x.transaction_id);
    assert.equal(r.pages, null);
    if (ids.length === 0) break;
    seen.push(...ids);
    from = ids[ids.length - 1];
  }
  assert.deepEqual(seen, Array.from({ length: 25 }, (_, i) => 25 - i));
});
test('orders: the character\'s orders with is_corporation, in the order given', async () => {
  const { ok } = setup();
  const r = await ok({ characterId: 1, path: P(1, 'orders') });
  const rows = r.body as { order_id: number; is_corporation: boolean; is_buy_order?: boolean; escrow?: number }[];
  assert.deepEqual(rows.map((o) => o.order_id), [1, 2, 3]);
  assert.deepEqual(rows.map((o) => o.is_corporation), [false, false, true]);
  assert.equal(rows[1]!.escrow, 50_000);
  assert.equal(rows[0]!.is_buy_order, undefined);
});
test('jobs: include_completed=true gives every status; without it only the active ones', async () => {
  const { ok } = setup();
  const all = await ok({ characterId: 1, path: P(1, 'industry/jobs'), query: { include_completed: true } });
  assert.deepEqual((all.body as { status: string }[]).map((j) => j.status), ['active', 'ready', 'delivered', 'cancelled']);
  const live = await ok({ characterId: 1, path: P(1, 'industry/jobs'), query: { include_completed: false } });
  assert.deepEqual((live.body as { status: string }[]).map((j) => j.status), ['active', 'ready']);
});
test('contracts: newest id first and paged', async () => {
  const { esi, ok } = setup({ pageSize: 10 });
  esi.business(1, { contracts: contractRows(23) });
  const p1 = await ok({ characterId: 1, path: P(1, 'contracts'), query: { page: 1 } });
  assert.equal(p1.pages, 3);
  assert.equal((p1.body as { contract_id: number }[])[0]!.contract_id, 23);
  assert.equal(((await ok({ characterId: 1, path: P(1, 'contracts'), query: { page: 3 } })).body as unknown[]).length, 3);
});
test('scope per route: wallet, journal, transactions need the wallet scope; orders, jobs and contracts their own; not_permitted names the scope', async () => {
  const cases: [string, string, Get['query']][] = [
    ['wallet', SCOPE_WALLET, undefined], ['wallet/journal', SCOPE_WALLET, undefined], ['wallet/transactions', SCOPE_WALLET, undefined],
    ['orders', SCOPE_ORDERS, undefined], ['industry/jobs', SCOPE_JOBS, { include_completed: true }], ['contracts', SCOPE_CONTRACTS, undefined],
  ];
  for (const [what, scope, query] of cases) {
    const { err } = setup({}, ALL.filter((s) => s !== scope));
    const e = await err({ characterId: 1, path: P(1, what), ...(query ? { query } : {}) });
    assert.equal(e.code, 'not_permitted', what);
    assert.ok(e.message.includes(scope), what);
    const { ok: ok2 } = setup({}, [scope]);
    assert.equal((await ok2({ characterId: 1, path: P(1, what), ...(query ? { query } : {}) })).status, 200, what);
  }
});
test('the assets scope alone opens no business route; a business scope alone does not open assets', async () => {
  const { err } = setup({}, [SCOPE_ASSETS]);
  assert.equal((await err({ characterId: 1, path: P(1, 'wallet') })).code, 'not_permitted');
  const s = setup({}, [SCOPE_WALLET]);
  s.esi.account(2, { scopes: [SCOPE_WALLET], assets: [] });
  assert.equal((await s.err({ characterId: 2, path: '/characters/2/assets' })).code, 'not_permitted');
});
test('the query allow-list per route: only its own key, with the right type; a path of another character is bad_params', async () => {
  const { err } = setup();
  const bad = async (what: string, query: Get['query'], id = 1) => (await err({ characterId: 1, path: P(id, what), ...(query ? { query } : {}) })).code;
  assert.equal(await bad('wallet', { page: 1 }), 'bad_params');
  assert.equal(await bad('orders', { page: 1 }), 'bad_params');
  assert.equal(await bad('wallet/journal', { from_id: 5 }), 'bad_params');
  assert.equal(await bad('wallet/transactions', { page: 1 }), 'bad_params');
  assert.equal(await bad('wallet/transactions', { from_id: 0 }), 'bad_params');
  assert.equal(await bad('industry/jobs', { include_completed: 1 }), 'bad_params');
  assert.equal(await bad('industry/jobs', { page: 1 }), 'bad_params');
  assert.equal(await bad('contracts', { include_completed: true }), 'bad_params');
  assert.equal(await bad('contracts', { page: 0 }), 'bad_params');
  assert.equal(await bad('wallet', undefined, 2), 'bad_params');
  assert.equal((await err({ characterId: 1, path: '/characters/1/wallet/extra' })).code, 'bad_params');
});
test('cache ages per route (spec 6.1): wallet 120 s, journal 3600 s, orders 1200 s, jobs and contracts 300 s, blueprints 3600 s; Expires follows the answer', async () => {
  const { ok, clock } = setup();
  const cases: [BizKind, string, Get['query']][] = [
    ['wallet', 'wallet', undefined], ['journal', 'wallet/journal', undefined], ['transactions', 'wallet/transactions', undefined],
    ['orders', 'orders', undefined], ['jobs', 'industry/jobs', { include_completed: true }], ['contracts', 'contracts', undefined], ['blueprints', 'blueprints', undefined],
  ];
  for (const [kind, what, query] of cases) {
    const r = await ok({ characterId: 1, path: P(1, what), ...(query ? { query } : {}) });
    assert.equal(r.expiresAt, clock.now() + BUSINESS_CACHE_MS[kind], kind);
  }
  assert.deepEqual(Object.values(BUSINESS_CACHE_MS), [120_000, 3_600_000, 3_600_000, 1_200_000, 300_000, 300_000, 3_600_000]);
});
test('a read inside the cache age is a cache hit (no request); after it, a 304 revalidation while the data is unchanged', async () => {
  const { esi, ok, clock } = setup();
  const a = await ok({ characterId: 1, path: P(1, 'wallet') });
  assert.equal(a.fromCache, false);
  const b = await ok({ characterId: 1, path: P(1, 'wallet') });
  assert.equal(b.fromCache, true);
  assert.equal(esi.cacheHits, 1);
  await clock.advance(120_000);
  const c = await ok({ characterId: 1, path: P(1, 'wallet') });
  assert.equal(c.fromCache, true);
  assert.equal(esi.revalidations, 1);
  assert.equal(esi.requests.at(-1)!.status, 304);
  esi.business(1, { wallet: 1 });
  await clock.advance(120_000);
  const d = await ok({ characterId: 1, path: P(1, 'wallet') });
  assert.equal(d.body, 1);
  assert.equal(d.fromCache, false);
});
test('Last-Modified is per kind and moves only when that kind changes', async () => {
  const { esi, ok, clock } = setup({ cacheAgeMs: null });
  const w1 = (await ok({ characterId: 1, path: P(1, 'wallet') })).lastModified;
  const o1 = (await ok({ characterId: 1, path: P(1, 'orders') })).lastModified;
  await clock.advance(5000);
  esi.mutateBusiness(1, 'orders', (rows) => { rows.push(orderRow(9)); });
  assert.equal((await ok({ characterId: 1, path: P(1, 'wallet') })).lastModified, w1);
  const o2 = await ok({ characterId: 1, path: P(1, 'orders') });
  assert.ok(o2.lastModified! > o1!);
  assert.equal((o2.body as unknown[]).length, 4);
});
test('mutateBusiness changes a list in place (a job delivered); business() copies its input', async () => {
  const { esi, ok } = setup({ cacheAgeMs: null });
  const jobs = [jobRow(1)];
  esi.business(1, { jobs });
  jobs[0]!.status = 'cancelled';
  esi.mutateBusiness(1, 'jobs', (rows) => { rows[0]!.status = 'delivered'; });
  const r = await ok({ characterId: 1, path: P(1, 'industry/jobs'), query: { include_completed: true } });
  assert.equal((r.body as { status: string }[])[0]!.status, 'delivered');
});
test('a cached body is a copy: mutating the world after a cached answer changes neither that answer nor a later cache hit', async () => {
  const { esi, ok } = setup();
  const first = await ok({ characterId: 1, path: P(1, 'orders') });
  const n = (first.body as unknown[]).length;
  (first.body as unknown[]).push('caller scribble');
  esi.mutateBusiness(1, 'orders', (rows) => { rows.push(orderRow(9)); rows[0]!.price = 1; });
  const hit = await ok({ characterId: 1, path: P(1, 'orders') });
  assert.equal(hit.fromCache, true);
  assert.equal((hit.body as unknown[]).length, n, 'neither the world mutation nor the caller scribble reached the cache');
  assert.notEqual((hit.body as { price: number }[])[0]!.price, 1);
  assert.notEqual(hit.body, first.body, 'each answer is its own object');
});
test('business routes count against the same rate share and take the fault rules by path and page', async () => {
  const { esi, get, ok } = setup({ cacheAgeMs: null });
  esi.fault({ path: /wallet\/journal/, page: 1, times: 1 }, { status: 502 });
  assert.equal((await ok({ characterId: 1, path: P(1, 'wallet/journal'), query: { page: 1 } })).status, 502);
  assert.equal((await ok({ characterId: 1, path: P(1, 'wallet/journal'), query: { page: 1 } })).status, 200);
  esi.fault({ path: /orders/ }, { reject: 'timeout' });
  const r = await get({ characterId: 1, path: P(1, 'orders') });
  assert.ok('err' in r && r.err.code === 'timeout');
});
test('lookup universe_names answers names for ids set with universe(), 404 for an unknown id, and needs no scope', async () => {
  const { esi, clock } = setup({}, []);
  esi.universe(THIRD_PARTY, 'Some Pilot', 'character');
  esi.universe(98000001, 'Some Corp', 'corporation');
  const settle = async (ids: number[]) => { const p = esi.lookup({ kind: 'universe_names', characterId: 1, ids }); await clock.advance(200); return p; };
  const r = await settle([THIRD_PARTY, 98000001]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, [{ id: THIRD_PARTY, name: 'Some Pilot', category: 'character' }, { id: 98000001, name: 'Some Corp', category: 'corporation' }]);
  assert.equal((await settle([THIRD_PARTY, 5])).status, 404);
});
test('the hand world: contract 501 is in both characters\' lists; 9002 has no other business', async () => {
  const w = businessWorld();
  assert.ok(w[9001]!.contracts!.some((c) => c.contract_id === 501 && c.assignee_id === 9002));
  assert.deepEqual(w[9002]!.contracts!.map((c) => c.contract_id), [501]);
  assert.equal(contractRow(1).issuer_id, 9001);
  assert.equal(w[9002]!.wallet, 30_000);
});
