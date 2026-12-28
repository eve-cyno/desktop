// The orders, jobs and contracts runners, end to end through the engine on the fake ESI and the real
// store engine; the abort rules on a hand-made run context. Virtual time only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent } from '../src/sync/events.js';
import { builtinRunners, type RunContext, type Runner, type SyncRow } from '../src/sync/runners.js';
import { contractsRunner, jobOf, jobsRunner, ordersRunner } from '../src/sync/market-run.js';
import type { EsiCall } from '../src/sync/esi.js';
import type { JobKind } from '../src/logic/scheduler.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_CONTRACTS, SCOPE_JOBS, SCOPE_ORDERS, type BusinessData } from './fakes/esi.js';
import { DAY, HOUR, JITA, NOW, THE_FORGE, businessWorld, buyOrderRow, contractRow, contractRows, iso, jobRow, orderRow } from './fixtures/business.js';
import { T } from './fixtures/packs.js';
import { computeWorth, orderRowOf, type DbRow, type HolderData, type PriceCtx } from '../src/logic/worth.js';
import { pressStart } from './helpers/rig.js';

const A = 9001;
const B = 9002;
const MIN = 60_000;
const ALL = [SCOPE_ORDERS, SCOPE_JOBS, SCOPE_CONTRACTS];

interface Call { at: number; characterId: number; path: string; query: Record<string, string | number | boolean> | undefined }
interface Rig { h: FakeHost; engine: Engine; events: EngineEvent[]; calls: Call[] }
async function rig(o: { runners: Runner[]; chars?: { id: number; business: BusinessData; scopes?: string[] }[]; pageSize?: number }): Promise<Rig> {
  const chars = o.chars ?? [{ id: A, business: businessWorld()[A]! }];
  const h = fakeHost({ start: NOW, characters: chars.map((c, i) => ({ id: c.id, name: ['Alpha', 'Beta'][i]! })), esi: { pageSize: o.pageSize ?? 10 } });
  for (const c of chars) h.esi.account(c.id, { scopes: c.scopes ?? ALL, business: c.business });
  const store = await openStore(h.db);
  await pressStart(h);
  const calls: Call[] = [];
  const esi: EsiPort = {
    get: p => { calls.push({ at: h.clock.now(), characterId: p.characterId, path: p.path, query: p.query }); return h.esi.get(p); },
    lookup: p => h.esi.lookup(p),
  };
  const engine = new Engine({ store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: o.runners });
  const events: EngineEvent[] = [];
  engine.events.on(e => events.push(e));
  return { h, engine, events, calls };
}
async function advance(r: Rig, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000);
}
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map(x => ({ ...x }));
const count = (r: Rig, table: string, where = '1'): number => Number(all(r, `SELECT count(*) AS n FROM ${table} WHERE ${where}`)[0]!.n);
interface StateRow { state: string; next_due_at: number; last_try_at: number | null; last_ok_at: number | null; fails: number; error_code: string | null; error_note: string | null; pages: number | null }
const stateOf = (r: Rig, kind: JobKind, owner = A): StateRow => {
  const x = all(r, `SELECT * FROM sync_state WHERE owner_char_id = ${owner} AND kind = '${kind}'`)[0];
  assert.ok(x, `sync_state ${owner} ${kind}`);
  return x as unknown as StateRow;
};
const requests = (r: Rig, path: RegExp, from = 0, owner?: number): Call[] =>
  r.calls.filter(x => x.at >= from && path.test(x.path) && (owner === undefined || x.characterId === owner));
const ORDERS = /\/orders$/;
const JOBS = /\/industry\/jobs$/;
const CONTRACTS = /\/contracts$/;
const ordersOf = (r: Rig, owner = A) => all(r, `SELECT order_id, state, first_seen_at, last_seen_at, volume_remain FROM market_order WHERE owner_char_id = ${owner} ORDER BY order_id`);

// ---- registry
test('registry: orders, jobs and contracts are character jobs with the 6.1 timers', () => {
  const by = new Map(builtinRunners().map(x => [x.kind, x]));
  for (const [kind, timerS] of [['orders', 1200], ['jobs', 300], ['contracts', 300]] as const) {
    const x = by.get(kind);
    assert.ok(x, kind);
    assert.equal(x.timerS, timerS, kind);
    assert.equal(x.scope, 'character', kind);
    assert.equal(x.subjectOf(77), 77, kind);
  }
});

// ---- orders
test('orders: every order is upserted as open with is_corporation, escrow and issued_at; first_seen_at = last_seen_at = the fetch time', async () => {
  const r = await rig({ runners: [ordersRunner] });
  await r.engine.start();
  await advance(r, 5000);
  assert.equal(requests(r, ORDERS).length, 1);
  const rows = all(r, 'SELECT * FROM market_order ORDER BY order_id');
  assert.equal(rows.length, 3);
  const seen = Number(rows[0]!.first_seen_at);
  assert.ok(seen >= NOW && seen <= r.h.clock.now());
  assert.deepEqual(rows[1], {
    owner_char_id: A, holder_id: A, order_id: 2, type_id: T.shieldExtender, location_id: JITA, region_id: THE_FORGE, price: 4, is_buy: 1,
    volume_remain: 800, volume_total: 1000, min_volume: 1, order_range: 'station', duration: 90, issued_at: NOW - HOUR, escrow: 50_000, state: 'open',
    first_seen_at: seen, last_seen_at: seen, is_corporation: 0,
  });
  assert.deepEqual(rows.map(x => [x.order_id, x.is_buy, x.is_corporation, x.escrow, x.state]), [[1, 0, 0, null, 'open'], [2, 1, 0, 50_000, 'open'], [3, 0, 1, null, 'open']]);
  assert.equal(stateOf(r, 'orders').state, 'ok');
  r.engine.stop();
});

/** Advances in 1 s steps until `cond` holds (at most `maxMs`). The fake ESI caches an orders answer for 20 min, as ESI does. */
async function until(r: Rig, cond: () => boolean, maxMs: number): Promise<void> {
  for (let t = 0; t < maxMs && !cond(); t += 1000) await r.h.clock.advance(1000);
  assert.ok(cond(), 'condition not reached');
}
const ordersOk = (r: Rig, owner = A) => () => all(r, `SELECT last_ok_at FROM sync_state WHERE owner_char_id = ${owner} AND kind = 'orders'`)[0]?.last_ok_at;

test('orders: after a complete run, the holder orders not seen become gone with their last last_seen_at; seen ones are updated, new ones added', async () => {
  const r = await rig({
    runners: [ordersRunner],
    chars: [{ id: A, business: businessWorld()[A]! }, { id: B, business: { orders: [orderRow(70)] } }],
  });
  await r.engine.start();
  await advance(r, 5000);
  const first = ordersOf(r);
  const t0 = Number(first[0]!.last_seen_at);
  // Order 1 sold out (it leaves the list), order 2 partly filled, order 4 is new. B's next read fails: its run marks nothing.
  r.h.esi.mutateBusiness(A, 'orders', rows => {
    rows.splice(rows.findIndex(x => x.order_id === 1), 1);
    rows.find(x => x.order_id === 2)!.volume_remain = 500;
    rows.push(orderRow(4, { issued: iso(NOW + 10 * MIN) }));
  });
  r.h.esi.fault({ path: new RegExp(`/characters/${B}/orders$`) }, { status: 503 });
  const okBefore = ordersOk(r)();
  await until(r, () => ordersOk(r)() !== okBefore, 25 * MIN);
  const after = ordersOf(r);
  const t1 = Number(after.find(x => x.order_id === 2)!.last_seen_at);
  assert.ok(t1 > t0, 'the second run saw it later');
  assert.deepEqual(after, [
    { order_id: 1, state: 'gone', first_seen_at: t0, last_seen_at: t0, volume_remain: 10 },
    { order_id: 2, state: 'open', first_seen_at: t0, last_seen_at: t1, volume_remain: 500 },
    { order_id: 3, state: 'open', first_seen_at: t0, last_seen_at: t1, volume_remain: 2 },
    { order_id: 4, state: 'open', first_seen_at: t1, last_seen_at: t1, volume_remain: 10 },
  ]);
  assert.equal(stateOf(r, 'orders', B).error_code, '503', 'the fault fired: B\'s orders row records the failure');
  assert.deepEqual(ordersOf(r, B).map(x => [x.order_id, x.state]), [[70, 'open']], 'another holder is never touched by A\'s run');
  // The order shows up again (a stale answer of a read before): it is open again.
  r.h.esi.mutateBusiness(A, 'orders', rows => { rows.push(orderRow(1)); });
  const okMid = ordersOk(r)();
  await until(r, () => ordersOk(r)() !== okMid, 25 * MIN);
  assert.equal(ordersOf(r).find(x => x.order_id === 1)!.state, 'open');
  r.engine.stop();
});

test('RF1: an order closed by history (cancelled, expired) that a later open list still lists stays closed and counts nowhere; a gone order listed again is open', async () => {
  const r = await rig({ runners: [ordersRunner] });
  await r.engine.start();
  await advance(r, 5000);
  assert.ok(ordersOf(r).length >= 3);
  // The history sync marked the personal sell order 1 cancelled and the buy order 2 expired, with the figures history wrote; the corporation order 3 is gone.
  r.h.db.raw.prepare("UPDATE market_order SET state = 'cancelled', volume_remain = 7, price = 999 WHERE order_id = 1").run();
  r.h.db.raw.prepare("UPDATE market_order SET state = 'expired', volume_remain = 5, price = 888, escrow = 77 WHERE order_id = 2").run();
  r.h.db.raw.prepare("UPDATE market_order SET state = 'gone' WHERE order_id = 3").run();
  const okBefore = ordersOk(r)();
  await until(r, () => ordersOk(r)() !== okBefore, 25 * MIN);
  // The cached open list still lists all three.
  const st = new Map(ordersOf(r).map(x => [Number(x.order_id), x.state]));
  assert.equal(st.get(1), 'cancelled');
  assert.equal(st.get(2), 'expired');
  assert.equal(st.get(3), 'open', 'a gone order listed again becomes open');
  // A final row keeps every field as history wrote it; the stale open list (volume 10, price 110, no escrow) overwrites nothing.
  const fields = (id: number) => all(r, `SELECT volume_remain, price, escrow FROM market_order WHERE owner_char_id = ${A} AND order_id = ${id}`)[0];
  assert.deepEqual(fields(1), { volume_remain: 7, price: 999, escrow: null }, 'cancelled row keeps its figures');
  assert.deepEqual(fields(2), { volume_remain: 5, price: 888, escrow: 77 }, 'expired row keeps its figures');
  // computeWorth leaves the final orders out of Sell orders and Buy escrow.
  const only = (ids: number[]) => all(r, `SELECT * FROM market_order WHERE owner_char_id = ${A} AND order_id IN (${ids.join(',')})`).map(x => orderRowOf(x as DbRow));
  const prices: PriceCtx = { book: { fetchedAt: NOW }, prices: new Map(), custom: () => 5, now: NOW, staleHours: 6 };
  const worth = (orders: ReturnType<typeof only>) => computeWorth({ assets: null, wallet: null, orders, contracts: null, dataAsOf: NOW + 365 * DAY, holderId: A } as unknown as HolderData, prices);
  const finals = only([1, 2]);
  assert.equal(finals.length, 2);
  const w = worth(finals);
  assert.equal(w.lines.escrow, 0, 'no escrow from the expired buy order');
  assert.equal(w.counts.sellOrders.items, 0, 'no sell order counted');
  assert.equal(w.lines.sellOrders, 0, 'the cancelled personal sell order is worth nothing');
  // Positive control: the same personal sell order, open, IS counted.
  const open = worth(finals.map(o => (o.typeId === finals[0]!.typeId && !o.isBuy ? { ...o, state: 'open' as const } : o)));
  assert.equal(open.counts.sellOrders.items, 1, 'an open personal sell order is counted');
  assert.ok((open.lines.sellOrders ?? 0) > 0, 'and priced');
  r.engine.stop();
});

test('orders: a failed run (503, malformed answer, store error) marks nothing gone and keeps every stored order', async () => {
  const r = await rig({ runners: [ordersRunner] });
  await r.engine.start();
  await advance(r, 5000);
  const before = ordersOf(r);
  const st = () => stateOf(r, 'orders');
  r.h.esi.mutateBusiness(A, 'orders', rows => { rows.length = 0; rows.push(orderRow(9)); });
  r.h.esi.fault({ path: ORDERS, times: 1 }, { status: 503 });
  await until(r, () => st().state === 'error', 25 * MIN);
  assert.equal(st().error_code, '503');
  assert.deepEqual(ordersOf(r), before, '503');
  // The retry (1 min later) reads a row without a boolean is_corporation: malformed, never guessed personal.
  r.h.esi.mutateBusiness(A, 'orders', rows => { (rows[0] as unknown as Record<string, unknown>).is_corporation = 'no'; });
  await until(r, () => st().error_code === 'internal', 2 * MIN);
  assert.deepEqual(ordersOf(r), before, 'malformed');
  // The store refuses the write: the upsert and the gone mark are one write, so nothing is applied.
  r.h.esi.mutateBusiness(A, 'orders', rows => { rows[0]!.is_corporation = false; });
  await advance(r, 20 * MIN); // the malformed answer is cached (orders: 20 min), as ESI's is: the corrected list shows once that cache has expired
  r.h.db.failNext({ match: 'market.orders', code: 'unavailable' });
  const job = { ownerCharId: A, kind: 'orders' as const, subjectId: A };
  await r.engine.tryAgain(job);
  await advance(r, 5000);
  assert.ok(r.h.db.writes.some(w => w.name === 'market.orders' && w.sql.length === 2), 'the write was tried');
  assert.deepEqual(ordersOf(r), before, 'store error');
  await r.engine.tryAgain(job);
  await until(r, () => st().state === 'ok', 20 * MIN);
  assert.deepEqual(ordersOf(r).map(x => [x.order_id, x.state]), [[1, 'gone'], [2, 'gone'], [3, 'gone'], [9, 'open']]);
  r.engine.stop();
});

test('orders: a row without a boolean is_corporation is skipped, the rest applied; it still counts as seen, so its stored row is left as it was', async () => {
  const r = await rig({ runners: [ordersRunner] });
  await r.engine.start();
  await advance(r, 5000);
  const t0 = Number(ordersOf(r)[0]!.last_seen_at);
  // Order 1 sold out (it leaves the list), order 2 lost its is_corporation (and claims a new volume), order 3 goes on, order 4 is new.
  r.h.esi.mutateBusiness(A, 'orders', rows => {
    rows.splice(rows.findIndex(x => x.order_id === 1), 1);
    const two = rows.find(x => x.order_id === 2)! as unknown as Record<string, unknown>;
    delete two.is_corporation;
    two.volume_remain = 1;
    rows.push(orderRow(4, { issued: iso(NOW + 10 * MIN) }));
  });
  const okBefore = ordersOk(r)();
  await until(r, () => ordersOk(r)() !== okBefore, 25 * MIN);
  const after = ordersOf(r);
  const t1 = Number(after.find(x => x.order_id === 3)!.last_seen_at);
  assert.ok(t1 > t0);
  assert.deepEqual(after, [
    { order_id: 1, state: 'gone', first_seen_at: t0, last_seen_at: t0, volume_remain: 10 },
    { order_id: 2, state: 'open', first_seen_at: t0, last_seen_at: t0, volume_remain: 800 },
    { order_id: 3, state: 'open', first_seen_at: t0, last_seen_at: t1, volume_remain: 2 },
    { order_id: 4, state: 'open', first_seen_at: t1, last_seen_at: t1, volume_remain: 10 },
  ]);
  const st = stateOf(r, 'orders');
  assert.equal(st.state, 'ok');
  assert.equal(st.error_code, null);
  assert.equal(st.error_note, 'skipped 1 of 3');
  assert.ok(st.next_due_at >= Number(st.last_ok_at) + 20 * MIN, 'the 6.1 timer');
  r.engine.stop();
});

// ---- jobs
test('jobs: read with include_completed=true, upserted; a status change updates the row; jobs ESI no longer lists (past 90 days) are kept', async () => {
  const r = await rig({ runners: [jobsRunner] });
  await r.engine.start();
  await advance(r, 5000);
  assert.deepEqual(requests(r, JOBS).map(x => x.query), [{ include_completed: true }]);
  assert.equal(count(r, 'industry_job'), 4);
  assert.deepEqual(all(r, 'SELECT * FROM industry_job WHERE job_id = 3')[0], {
    owner_char_id: A, holder_id: A, job_id: 3, activity_id: 1, status: 'delivered', blueprint_id: 1_000_003, blueprint_type_id: T.drakeBpc,
    blueprint_location_id: JITA, output_location_id: JITA, facility_id: JITA, station_id: JITA, installer_id: A, runs: 2, licensed_runs: 10,
    product_type_id: T.drake, cost: 1500, probability: 1, start_at: NOW - HOUR, end_at: NOW + HOUR, pause_at: null, completed_at: NOW - 10 * MIN,
    successful_runs: 2,
  });
  assert.equal(stateOf(r, 'jobs').state, 'ok');
  r.h.esi.mutateBusiness(A, 'jobs', rows => {
    rows.splice(rows.findIndex(x => x.job_id === 3), 1); // aged out of ESI's 90 days
    Object.assign(rows.find(x => x.job_id === 1)!, { status: 'delivered', completed_date: iso(NOW + 2 * HOUR), successful_runs: 2 });
    rows.push(jobRow(5, { status: 'paused', pause_date: iso(NOW) }));
  });
  await advance(r, 7 * MIN);
  assert.equal(requests(r, JOBS).length, 2);
  assert.equal(count(r, 'industry_job'), 5);
  assert.deepEqual(all(r, 'SELECT job_id, status, completed_at, pause_at FROM industry_job WHERE job_id IN (1, 3, 5) ORDER BY job_id'), [
    { job_id: 1, status: 'delivered', completed_at: NOW + 2 * HOUR, pause_at: null },
    { job_id: 3, status: 'delivered', completed_at: NOW - 10 * MIN, pause_at: null },
    { job_id: 5, status: 'paused', completed_at: null, pause_at: NOW },
  ]);
  r.engine.stop();
});

// ---- contracts
test('contracts: read page by page and upserted; the row maps every column; items_state stays; contracts ESI drops (past 30 days) are kept', async () => {
  const list = [...contractRows(23), ...businessWorld()[A]!.contracts!];
  const r = await rig({ runners: [contractsRunner], chars: [{ id: A, business: { contracts: list } }] });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(requests(r, CONTRACTS).map(x => x.query?.page), [1, 2, 3]);
  assert.equal(count(r, 'contract'), 28);
  assert.equal(r.h.db.writes.filter(w => w.name === 'market.contracts').length, 3, 'one write per page');
  assert.deepEqual(all(r, 'SELECT * FROM contract WHERE contract_id = 502')[0], {
    owner_char_id: A, holder_id: A, contract_id: 502, contract_type: 'auction', status: 'outstanding', availability: 'public', issuer_id: A,
    issuer_corporation_id: 98000001, assignee_id: 0, acceptor_id: 0, for_corporation: 0, issued_at: NOW - 2 * HOUR, expires_at: NOW + 14 * DAY,
    accepted_at: null, completed_at: null, price: 300_000, reward: 0, collateral: null, buyout: 900_000, volume: 10, title: null, start_location_id: JITA,
    end_location_id: null, days_to_complete: null, items_state: 'none', items_tried_at: null, items_retry_at: null, items_note: null,
  });
  assert.deepEqual(all(r, 'SELECT contract_id, for_corporation, assignee_id FROM contract WHERE contract_id IN (501, 505) ORDER BY contract_id'), [
    { contract_id: 501, for_corporation: 0, assignee_id: B }, { contract_id: 505, for_corporation: 1, assignee_id: 0 },
  ]);
  let st = stateOf(r, 'contracts');
  assert.equal(st.state, 'ok');
  assert.equal(st.pages, 3);
  r.h.db.raw.prepare(`UPDATE contract SET items_state = 'done' WHERE contract_id = 502`).run();
  r.h.esi.mutateBusiness(A, 'contracts', rows => {
    rows.splice(0, rows.length, ...rows.filter(x => x.contract_id >= 500)); // the old ones aged out of ESI's 30 days
    Object.assign(rows.find(x => x.contract_id === 502)!, { status: 'finished', acceptor_id: 777, date_completed: iso(NOW + HOUR) });
  });
  await advance(r, 7 * MIN);
  assert.deepEqual(requests(r, CONTRACTS).map(x => x.query?.page), [1, 2, 3, 1]);
  assert.equal(count(r, 'contract'), 28, 'nothing is deleted');
  assert.deepEqual(all(r, 'SELECT status, acceptor_id, completed_at, items_state FROM contract WHERE contract_id = 502'), [
    { status: 'finished', acceptor_id: 777, completed_at: NOW + HOUR, items_state: 'done' },
  ]);
  st = stateOf(r, 'contracts');
  assert.equal(st.state, 'ok');
  assert.equal(st.pages, 1);
  r.engine.stop();
});

test('contracts: page 2 fails -> page 1 is kept, state incomplete (page 2 of 3); the next run reads every page again and completes', async () => {
  const r = await rig({ runners: [contractsRunner], chars: [{ id: A, business: { contracts: contractRows(25) } }] });
  r.h.esi.fault({ path: CONTRACTS, page: 2, times: 1 }, { status: 503 });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(count(r, 'contract'), 10, 'page 1 stays');
  let st = stateOf(r, 'contracts');
  assert.equal(st.state, 'incomplete');
  assert.equal(st.error_code, '503');
  assert.equal(st.error_note, 'page 2 of 3');
  assert.equal(st.fails, 1);
  assert.equal(st.next_due_at - st.last_try_at!, MIN, 'the 5xx ladder');
  const end = r.events.filter((e): e is Extract<EngineEvent, { type: 'run-end' }> => e.type === 'run-end').at(-1)!;
  assert.equal(end.incomplete, true);
  const t1 = r.h.clock.now();
  await advance(r, 2 * MIN);
  assert.deepEqual(requests(r, CONTRACTS, t1).map(x => x.query?.page), [1, 2, 3]);
  assert.equal(count(r, 'contract'), 25);
  st = stateOf(r, 'contracts');
  assert.equal(st.state, 'ok');
  assert.equal(st.fails, 0);
  r.engine.stop();
});

test('contracts: a store refusal that outlasts the pacer (rate_limited) is incomplete/store with the code busy, and the job retries by itself', async () => {
  const r = await rig({ runners: [contractsRunner], chars: [{ id: A, business: { contracts: contractRows(25) } }] });
  let n = 0;
  let busy = true;
  const write = r.h.db.write.bind(r.h.db);
  r.h.db.write = async (req, name) => {
    if (busy && name === 'market.contracts' && ++n === 2) { busy = false; throw { code: 'rate_limited', message: 'db.write' }; }
    return write(req, name);
  };
  await r.engine.start();
  await advance(r, 10_000);
  const st = stateOf(r, 'contracts');
  assert.equal(st.state, 'incomplete');
  assert.equal(st.error_note, 'store');
  assert.equal(st.error_code, 'busy', 'a busy store is not an internal failure');
  assert.ok(st.next_due_at > st.last_try_at!, 'a retry is scheduled');
  await advance(r, Math.max(0, st.next_due_at - r.h.clock.now()) + 30_000);
  assert.equal(stateOf(r, 'contracts').state, 'ok', 'the retry ran by itself and finished the list');
  assert.equal(count(r, 'contract'), 25);
  r.engine.stop();
});

test('contracts: a share refusal on page 2 is waited out; a store error on page 2 is incomplete with note store; a 404 past page 1 ends the list', async () => {
  let r = await rig({ runners: [contractsRunner], chars: [{ id: A, business: { contracts: contractRows(25) } }] });
  r.h.esi.fault({ path: CONTRACTS, page: 2, times: 2 }, { reject: 'rate_limited', message: 'plugin rate share exhausted' });
  await r.engine.start();
  await advance(r, 15_000);
  assert.deepEqual(requests(r, CONTRACTS).map(x => x.query?.page), [1, 2, 2, 2, 3]);
  assert.equal(stateOf(r, 'contracts').state, 'ok');
  r.engine.stop();

  r = await rig({ runners: [contractsRunner], chars: [{ id: A, business: { contracts: contractRows(25) } }] });
  let n = 0;
  const write = r.h.db.write.bind(r.h.db);
  r.h.db.write = async (req, name) => {
    if (name === 'market.contracts' && ++n === 2) throw Object.assign(new Error('db gone'), { code: 'unavailable' });
    return write(req, name);
  };
  await r.engine.start();
  await advance(r, 10_000);
  const st = stateOf(r, 'contracts');
  assert.equal(st.state, 'incomplete');
  assert.equal(st.error_note, 'store');
  assert.equal(st.error_code, 'unavailable');
  assert.equal(count(r, 'contract'), 10);
  r.engine.stop();

  r = await rig({ runners: [contractsRunner], chars: [{ id: A, business: { contracts: contractRows(25) } }] });
  r.h.esi.fault({ path: CONTRACTS, page: 3, times: 1 }, { status: 404 });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(stateOf(r, 'contracts').state, 'ok');
  assert.equal(stateOf(r, 'contracts').pages, 2);
  assert.equal(count(r, 'contract'), 20);
  r.engine.stop();
});

test('contracts: a row without a boolean for_corporation is skipped and its stored row kept; the rest of every page is applied; a page of only such rows is malformed', async () => {
  const r = await rig({ runners: [contractsRunner], chars: [{ id: A, business: { contracts: contractRows(25) } }] });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(count(r, 'contract'), 25);
  const before = all(r, 'SELECT * FROM contract WHERE contract_id = 12');
  r.h.esi.mutateBusiness(A, 'contracts', rows => {
    const bad = rows.find(x => x.contract_id === 12)! as unknown as Record<string, unknown>;
    delete bad.for_corporation;
    bad.status = 'finished';
    rows.find(x => x.contract_id === 11)!.status = 'finished';
    rows.find(x => x.contract_id === 3)!.status = 'deleted';
  });
  await advance(r, 7 * MIN);
  assert.deepEqual(all(r, 'SELECT * FROM contract WHERE contract_id = 12'), before, 'the skipped row is left as it was');
  assert.deepEqual(all(r, 'SELECT contract_id, status FROM contract WHERE contract_id IN (3, 11) ORDER BY contract_id'), [
    { contract_id: 3, status: 'deleted' }, { contract_id: 11, status: 'finished' },
  ]);
  let st = stateOf(r, 'contracts');
  assert.equal(st.state, 'ok');
  assert.equal(st.pages, 3);
  assert.equal(st.error_note, 'skipped 1 of 25');
  // Every row of page 1 without the boolean: nothing of that page is applied, the run fails as a malformed answer.
  r.h.esi.mutateBusiness(A, 'contracts', rows => { for (const x of rows.filter(y => y.contract_id > 15)) delete (x as unknown as Record<string, unknown>).for_corporation; });
  await advance(r, 7 * MIN);
  st = stateOf(r, 'contracts');
  assert.equal(st.state, 'error');
  assert.equal(st.error_code, 'internal');
  r.engine.stop();
});

// ---- the abort rules: pause, stop or the owner leaving abort before every write and page; the persisted rows stay as they were
function handCtx(kind: JobKind, answers: (q: unknown) => EsiCall, abortAfterCalls: number): { ctx: RunContext; writes: string[] } {
  const writes: string[] = [];
  let calls = 0;
  const store: Store = {
    all: async () => ({ columns: [], rows: [] }),
    pages: async function* () { /* none */ },
    write: async name => { writes.push(name); return []; },
  };
  const row: SyncRow = {
    ownerCharId: A, kind, subjectId: A, state: 'ok', nextDueAt: 0, lastOkAt: null, lastTryAt: null, dataAsOf: null, etag: null, pages: null, cursor: null,
    errorCode: null, errorNote: null, fails: 0,
  };
  const never = () => { throw new Error('not used'); };
  const ctx = {
    job: { ownerCharId: A, kind, subjectId: A }, userAsked: false, row, store,
    esi: { get: async (p: { query?: unknown }) => { calls++; return answers(p.query); }, assetsPage: never, structure: never, prices: never, lookup: never },
    esiPort: { get: never, lookup: never }, clock: { now: () => NOW, setTimeout: never }, rand: () => 0.5, events: { emit: () => undefined },
    characters: [A], pack: never, structures: never, shouldAbort: () => calls >= abortAfterCalls, waitForCalls: async () => undefined, queueDueNow: never,
  } as unknown as RunContext;
  return { ctx, writes };
}
const okCall = (body: unknown, pages: number | null = null): EsiCall => ({
  outcome: { kind: 'ok', fetchedAt: NOW, expiresAt: null } as EsiCall['outcome'], status: 200, body,
  meta: { pages, lastModified: NOW, etag: null, expiresAt: null, fromCache: false } as unknown as EsiCall['meta'],
});

test('abort: orders, jobs and contracts write nothing once the run must stop; contracts stop between pages', async () => {
  for (const [runner, body] of [
    [ordersRunner, [orderRow(1), buyOrderRow(2, 10)]], [jobsRunner, [jobRow(1)]], [contractsRunner, [contractRow(1)]],
  ] as const) {
    const { ctx, writes } = handCtx(runner.kind, () => okCall(body, 1), 1);
    let res;
    try { res = await runner.run(ctx); } catch (e) { res = { status: (e as Error).name === 'RunAborted' ? 'aborted' : 'threw' }; }
    assert.equal(res.status, 'aborted', runner.kind);
    assert.deepEqual(writes, [], runner.kind);
  }
  const { ctx, writes } = handCtx('contracts', () => okCall(contractRows(10), 3), 2);
  const seen: unknown[] = [];
  const get = ctx.esi.get;
  ctx.esi.get = async (p: Parameters<RunContext['esi']['get']>[0]) => { seen.push(p.query); return get(p); };
  // The run must stop once page 1 is written: page 2 is never asked for.
  ctx.shouldAbort = () => writes.length > 0;
  const res = await contractsRunner.run(ctx).catch(e => ({ status: (e as Error).name === 'RunAborted' ? 'aborted' : 'threw' }));
  assert.equal(res.status, 'aborted');
  assert.deepEqual(writes, ['market.contracts'], 'page 1 only');
  assert.deepEqual(seen, [{ page: 1 }]);
});

test('jobOf: a corporation job names its station location_id (ESI corp industry jobs), a character job station_id; station_id wins when both come', () => {
  const base = { job_id: 9, activity_id: 1, status: 'active', facility_id: 1_035_000_000_001 };
  assert.equal(jobOf({ ...base, location_id: JITA })?.stationId, JITA);
  assert.equal(jobOf({ ...base, station_id: JITA })?.stationId, JITA);
  assert.equal(jobOf({ ...base, station_id: JITA, location_id: 60008494 })?.stationId, JITA);
  assert.equal(jobOf({ ...base, location_id: 'x' })?.stationId, null, 'a malformed location is null, not an error');
});
