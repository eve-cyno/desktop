// The wallet, journal and transactions runners end to end through the engine on the fake ESI and the
// real store engine. Virtual time only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore, type Store } from '../src/store/store.js';
import { historySkips } from '../src/sync/valuepoint.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent } from '../src/sync/events.js';
import { builtinRunners, type Runner } from '../src/sync/runners.js';
import { journalRunner, transactionsRunner, walletRunner } from '../src/sync/wallet-run.js';
import { priorityClass, selectDue, type JobKind, type JobView, type Stops } from '../src/logic/scheduler.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_WALLET, type BusinessData, type FakeEsiOptions } from './fakes/esi.js';
import { DAY, NOW, iso, journalRow, transactionRow, transactionRows } from './fixtures/business.js';
import { pressStart } from './helpers/rig.js';

const ME = 9001;
const MIN = 60_000;

interface Call { at: number; path: string; query: Record<string, string | number | boolean> | undefined }
interface Rig { h: FakeHost; store: Store; engine: Engine; events: EngineEvent[]; calls: Call[] }
async function rig(o: {
  runners: Runner[]; business?: BusinessData; scopes?: string[]; token?: 'ok' | 'dead'; esi?: FakeEsiOptions;
  /** The transactions answer to `from_id` also holds the row whose id equals it (ESI may be inclusive; the fake is exclusive). */
  inclusive?: boolean;
}): Promise<Rig> {
  const h = fakeHost({ start: NOW, characters: [{ id: ME, name: 'Alpha' }], esi: { pageSize: 10, ...o.esi } });
  h.esi.account(ME, { scopes: o.scopes ?? [SCOPE_WALLET], token: o.token, business: o.business ?? {} });
  const store = await openStore(h.db);
  await pressStart(h);
  // Every call that reaches the port, a cache hit and a refused one too (the fake's `requests` holds only the requests it served).
  const calls: Call[] = [];
  const esi: EsiPort = {
    get: p => {
      calls.push({ at: h.clock.now(), path: p.path, query: p.query });
      const from = p.query?.from_id;
      if (o.inclusive && TXN.test(p.path) && typeof from === 'number') return h.esi.get({ ...p, query: { ...p.query, from_id: from + 1 } });
      return h.esi.get(p);
    },
    lookup: p => h.esi.lookup(p),
  };
  const engine = new Engine({ store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: o.runners });
  const events: EngineEvent[] = [];
  engine.events.on(e => events.push(e));
  return { h, store, engine, events, calls };
}
/** Advances virtual time in 1 s steps (each step fires the due timers and flushes microtasks). */
async function advance(r: Rig, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000);
}
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map(x => ({ ...x }));
const count = (r: Rig, table: string): number => Number(all(r, `SELECT count(*) AS n FROM ${table}`)[0]!.n);
interface StateRow { state: string; next_due_at: number; last_try_at: number | null; fails: number; error_code: string | null; error_note: string | null; cursor: number | null; pages: number | null }
const stateOf = (r: Rig, kind: JobKind): StateRow => {
  const x = all(r, `SELECT * FROM sync_state WHERE owner_char_id = ${ME} AND kind = '${kind}'`)[0];
  assert.ok(x, `sync_state ${kind}`);
  return x as unknown as StateRow;
};
const requests = (r: Rig, path: RegExp, from = 0): Call[] => r.calls.filter(x => x.at >= from && path.test(x.path));
const JOURNAL = /\/wallet\/journal$/;
const TXN = /\/wallet\/transactions$/;

/** 30 days of journal, one row a day: 3 pages of 10 at the fake's page size. */
const month = () => Array.from({ length: 30 }, (_, i) => journalRow(i + 1, { date: iso(NOW - (i + 1) * DAY + 3_600_000), context_id: 5000 + i, context_id_type: 'market_transaction_id' }));

// ---- registry
test('registry: wallet, journal and transactions are character jobs with the 6.1 timers', () => {
  const by = new Map(builtinRunners().map(x => [x.kind, x]));
  for (const [kind, timerS] of [['wallet', 120], ['journal', 3600], ['transactions', 3600]] as const) {
    const x = by.get(kind);
    assert.ok(x, kind);
    assert.equal(x.timerS, timerS, kind);
    assert.equal(x.scope, 'character', kind);
    assert.equal(x.subjectOf(77), 77, kind);
  }
});

// ---- wallet
test('wallet: the balance is upserted for (owner, owner, division 1) with as_of = the answer Last-Modified; the next run updates the same row', async () => {
  const r = await rig({ runners: [walletRunner], business: { wallet: 250_000 } });
  await r.engine.start();
  await advance(r, 5000);
  const lm1 = r.events.find((e): e is Extract<EngineEvent, { type: 'call' }> => e.type === 'call')?.lastModified;
  assert.ok(typeof lm1 === 'number');
  assert.deepEqual(all(r, 'SELECT owner_char_id, holder_id, division, balance, as_of FROM wallet'), [{ owner_char_id: ME, holder_id: ME, division: 1, balance: 250_000, as_of: lm1 }]);
  assert.equal(stateOf(r, 'wallet').state, 'ok');
  await r.h.clock.advance(10_000);
  r.h.esi.business(ME, { wallet: 300_000.5 });
  await advance(r, 4 * MIN);
  const rows = all(r, 'SELECT balance, as_of FROM wallet');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.balance, 300_000.5);
  assert.ok(Number(rows[0]!.as_of) > lm1, 'as_of follows the newer answer');
  assert.equal(requests(r, /\/wallet$/).length, 2);
  r.engine.stop();
});

// ---- journal
test('journal: a 30-day journal over 3 pages is read page by page and upserted; the row maps every column', async () => {
  const r = await rig({ runners: [journalRunner], business: { journal: month() } });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(requests(r, JOURNAL).map(x => x.query?.page), [1, 2, 3]);
  assert.equal(count(r, 'journal'), 30);
  const one = all(r, 'SELECT * FROM journal WHERE id = 7')[0]!;
  assert.deepEqual(one, {
    owner_char_id: ME, holder_id: ME, division: 1, id: 7, at: NOW - 7 * DAY + 3_600_000, ref_type: 'player_trading', amount: 1007, balance: 1_000_007,
    description: 'entry 7', reason: null, context_id: 5006, context_type: 'market_transaction_id', first_party_id: 9001, second_party_id: 777, tax: null, tax_receiver_id: null,
  });
  // Each page is its own write, in page order: a later failure cannot take an applied page back.
  assert.equal(r.h.db.writes.filter(w => w.name === 'wallet.journal').length, 3);
  const st = stateOf(r, 'journal');
  assert.equal(st.state, 'ok');
  assert.equal(st.pages, 3);
  r.engine.stop();
});

test('journal: page 2 fails -> page 1 is kept, state incomplete (page 2 of 3); the next run reads every page again and completes', async () => {
  const r = await rig({ runners: [journalRunner], business: { journal: month() } });
  r.h.esi.fault({ path: JOURNAL, page: 2, times: 1 }, { status: 503 });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(count(r, 'journal'), 10, 'page 1 stays');
  assert.deepEqual(all(r, 'SELECT min(id) AS lo, max(id) AS hi FROM journal'), [{ lo: 21, hi: 30 }], 'page 1: the highest ids');
  let st = stateOf(r, 'journal');
  assert.equal(st.state, 'incomplete');
  assert.equal(st.error_code, '503');
  assert.equal(st.error_note, 'page 2 of 3');
  assert.equal(st.fails, 1);
  assert.equal(st.next_due_at - st.last_try_at!, MIN, 'the 5xx ladder');
  const end = r.events.filter((e): e is Extract<EngineEvent, { type: 'run-end' }> => e.type === 'run-end').at(-1)!;
  assert.equal(end.incomplete, true);
  assert.ok(r.events.some(e => e.type === 'attention' && e.job.kind === 'journal'));
  const t1 = r.h.clock.now();
  await advance(r, 2 * MIN);
  assert.deepEqual(requests(r, JOURNAL, t1).map(x => x.query?.page), [1, 2, 3], 'every page again');
  assert.equal(count(r, 'journal'), 30);
  st = stateOf(r, 'journal');
  assert.equal(st.state, 'ok');
  assert.equal(st.fails, 0);
  r.engine.stop();
});

test('journal: a share refusal on page 2 is waited out on the same page; the run completes', async () => {
  const r = await rig({ runners: [journalRunner], business: { journal: month() } });
  r.h.esi.fault({ path: JOURNAL, page: 2, times: 2 }, { reject: 'rate_limited', message: 'plugin rate share exhausted' });
  await r.engine.start();
  await advance(r, 15_000);
  assert.deepEqual(requests(r, JOURNAL).map(x => x.query?.page), [1, 2, 2, 2, 3]);
  assert.equal(count(r, 'journal'), 30);
  assert.equal(stateOf(r, 'journal').state, 'ok');
  r.engine.stop();
});

// ---- transactions
test('transactions: newest first, then from_id backwards to an empty page; the next run stops at a page of stored ids', async () => {
  const r = await rig({ runners: [transactionsRunner], business: { transactions: transactionRows(25) } });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(requests(r, TXN).map(x => x.query?.from_id), [undefined, 16, 6, 1]);
  assert.equal(count(r, 'txn'), 25);
  const one = all(r, 'SELECT * FROM txn WHERE id = 3')[0]!;
  assert.deepEqual(one, {
    owner_char_id: ME, holder_id: ME, division: 1, id: 3, at: NOW - 3 * MIN, type_id: transactionRow(3).type_id, quantity: 100, unit_price: 5, client_id: 777,
    location_id: 60003760, is_buy: 0, is_personal: 1, journal_ref_id: 900_003,
  });
  let st = stateOf(r, 'transactions');
  assert.equal(st.state, 'ok');
  assert.equal(st.cursor, null, 'the walk finished');
  r.h.esi.mutateBusiness(ME, 'transactions', rows => { rows.push(transactionRow(26), transactionRow(27), transactionRow(28, { is_buy: true, unit_price: 6 })); });
  const t1 = r.h.clock.now();
  await advance(r, 70 * MIN);
  assert.deepEqual(requests(r, TXN, t1).map(x => x.query?.from_id), [undefined], 'page 1 holds a stored id: it is written and the walk stops');
  assert.equal(count(r, 'txn'), 28);
  assert.deepEqual(all(r, 'SELECT is_buy, unit_price FROM txn WHERE id = 28'), [{ is_buy: 1, unit_price: 6 }]);
  st = stateOf(r, 'transactions');
  assert.equal(st.state, 'ok');
  r.engine.stop();
});

test('transactions: a walk that failed part way is walked to its end by the next run (the stored newest page does not stop it)', async () => {
  const r = await rig({ runners: [transactionsRunner], business: { transactions: transactionRows(25) } });
  r.h.esi.fault({ path: TXN, nth: 3, times: 1 }, { status: 502 });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(count(r, 'txn'), 20);
  let st = stateOf(r, 'transactions');
  assert.equal(st.state, 'incomplete');
  assert.equal(st.error_code, '502');
  assert.equal(st.error_note, 'page 3');
  assert.equal(st.cursor, 6, 'where the walk goes on');
  const t1 = r.h.clock.now();
  await advance(r, 2 * MIN);
  assert.deepEqual(requests(r, TXN, t1).map(x => x.query?.from_id), [undefined, 16, 6, 1]);
  assert.equal(count(r, 'txn'), 25);
  st = stateOf(r, 'transactions');
  assert.equal(st.state, 'ok');
  assert.equal(st.cursor, null);
  r.engine.stop();
});

test('transactions: ESI answering from_id inclusively (the row with id = from_id comes again) still walks to the end, each row once, no error', async () => {
  const r = await rig({ runners: [transactionsRunner], business: { transactions: transactionRows(25) }, inclusive: true });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(requests(r, TXN).map(x => x.query?.from_id), [undefined, 16, 7, 1]);
  assert.equal(count(r, 'txn'), 25);
  assert.deepEqual(all(r, 'SELECT count(DISTINCT id) AS n, min(id) AS lo, max(id) AS hi FROM txn'), [{ n: 25, lo: 1, hi: 25 }]);
  const st = stateOf(r, 'transactions');
  assert.equal(st.state, 'ok');
  assert.equal(st.error_code, null);
  assert.equal(st.cursor, null);
  r.engine.stop();
});

test('transactions: a page skipped by too_large leaves the cursor set, so the next run walks to the end and fills the gap', async () => {
  const r = await rig({ runners: [transactionsRunner], business: { transactions: transactionRows(25) } });
  let n = 0;
  const write = r.h.db.write.bind(r.h.db);
  r.h.db.write = async (req, name) => {
    if (name === 'wallet.txn' && ++n === 2) throw Object.assign(new Error('quota'), { code: 'too_large' });
    return write(req, name);
  };
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(requests(r, TXN).map(x => x.query?.from_id), [undefined, 16, 6, 1]);
  assert.equal(count(r, 'txn'), 15, 'ids 15..6 were skipped');
  let st = stateOf(r, 'transactions');
  assert.equal(st.state, 'ok');
  assert.notEqual(st.cursor, null, 'the walk left a gap');
  const t1 = r.h.clock.now();
  await advance(r, 70 * MIN);
  assert.deepEqual(requests(r, TXN, t1).map(x => x.query?.from_id), [undefined, 16, 6, 1], 'the stored newest page does not stop it');
  assert.equal(count(r, 'txn'), 25);
  st = stateOf(r, 'transactions');
  assert.equal(st.state, 'ok');
  assert.equal(st.cursor, null);
  r.engine.stop();
});

// ---- quota: history writes are skipped and counted
test('too_large: a journal page and a transactions page are skipped and counted on the one history counter (S41 input set); the other pages are stored and the runs end ok', async () => {
  const r = await rig({ runners: [journalRunner, transactionsRunner], business: { journal: month(), transactions: transactionRows(25) } });
  r.h.db.failNext({ match: 'wallet.journal', code: 'too_large' });
  r.h.db.failNext({ match: 'wallet.txn', code: 'too_large' });
  await r.engine.start();
  await advance(r, 15_000);
  assert.equal(count(r, 'journal'), 20);
  assert.equal(count(r, 'txn'), 15);
  const s = historySkips(r.store);
  assert.equal(s.skipped, 2, 'one refused journal write + one refused transactions write, on the counter the value points use');
  assert.ok(s.fullAt !== null, 'S41: the database is full');
  assert.equal(count(r, 'meta WHERE key = \'history_skipped\''), 0, 'no second, persisted counter');
  assert.equal(stateOf(r, 'journal').state, 'ok');
  assert.equal(stateOf(r, 'transactions').state, 'ok');
  r.engine.stop();
});

// ---- the 6.4 table through the engine, for `wallet`
test('6.4 table for wallet: 5xx, timeout, 420, not granted, lost token, bad params', async () => {
  const cases: { name: string; setup: (r: Rig) => void; scopes?: string[]; token?: 'dead'; state: string; code: string; waitMs: number | null }[] = [
    { name: '503', setup: r => r.h.esi.fault({ path: /\/wallet$/ }, { status: 503 }), state: 'error', code: '503', waitMs: MIN },
    { name: 'timeout', setup: r => r.h.esi.fault({ path: /\/wallet$/ }, { reject: 'timeout' }), state: 'error', code: 'timeout', waitMs: 30_000 },
    { name: '420', setup: r => r.h.esi.fault({ path: /\/wallet$/ }, { status: 420 }), state: 'paused', code: '420', waitMs: MIN },
    { name: 'scope', setup: () => undefined, scopes: [], state: 'scope_missing', code: 'not_permitted', waitMs: 15 * MIN },
    { name: 'token', setup: () => undefined, token: 'dead', state: 'reauth', code: 'unavailable', waitMs: 15 * MIN },
    { name: 'bad_params', setup: r => r.h.esi.fault({ path: /\/wallet$/ }, { reject: 'bad_params' }), state: 'error', code: 'bad_params', waitMs: null },
  ];
  for (const c of cases) {
    const r = await rig({ runners: [walletRunner, journalRunner], business: { wallet: 1 }, scopes: c.scopes, token: c.token });
    c.setup(r);
    await r.engine.start();
    await advance(r, 3000);
    const st = stateOf(r, 'wallet');
    assert.equal(st.state, c.state, c.name);
    assert.equal(st.error_code, c.code, c.name);
    if (c.waitMs !== null) assert.equal(st.next_due_at - st.last_try_at!, c.waitMs, c.name);
    if (c.name === 'token') assert.equal(stateOf(r, 'journal').state, 'reauth', 'a lost token holds for the character');
    if (c.name === 'bad_params') {
      await advance(r, 30 * MIN);
      assert.equal(requests(r, /\/wallet$/).length, 1, 'stopped for the session');
    }
    assert.equal(count(r, 'wallet'), 0, c.name);
    r.engine.stop();
  }
});

// ---- class order with the business kinds
test('U1: business kinds are class 2 (1 when asked), after user-asked jobs and before prices, names, structures and assets', () => {
  const kinds: JobKind[] = ['wallet', 'journal', 'transactions', 'orders', 'jobs', 'contracts'];
  for (const k of kinds) {
    assert.equal(priorityClass(k, false), 2, k);
    assert.equal(priorityClass(k, true), 1, k);
  }
  const go: Stops = { firstRunDone: true, syncPaused: false, pluginPausedUntil: 0, guardUntil: 0 };
  const job = (kind: JobKind, nextDueAt: number, userAsked = false): JobView =>
    ({ ownerCharId: 1, kind, subjectId: kind === 'structures' ? 0 : 1, nextDueAt, notBefore: 0, running: false, userAsked, stoppedThisSession: false });
  const out = selectDue({
    jobs: [job('assets', 0), job('structures', 5), job('asset_names', 0), job('prices', 0), job('transactions', 30), job('journal', 20), job('wallet', 10), job('assets', 50, true)],
    now: 1000, stops: go, charOrder: [1],
  });
  assert.deepEqual(out.map(j => j.kind), ['assets', 'wallet', 'journal', 'transactions', 'prices', 'asset_names', 'structures', 'assets']);
  assert.equal(out[0]!.userAsked, true);
});
