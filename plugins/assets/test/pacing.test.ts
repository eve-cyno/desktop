// The host refuses a plugin's calls past 100 a second (host/src/hostapi/registry.ts, test/fakes/ratelimit.ts). The first sync of two characters,
// driven through the page (welcome, Start, first-sync screen, Open Assets, the Items list) on fakes behind the host's own limiter, must end with every job `ok` for both characters,
// the price book loaded, every first-sync line complete and the Items list read: a `rate_limited` refusal is a short wait and the same call again, never lost data,
// a job left `never` or a stuck first-sync screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from '../src/pages/main.js';
import { realHost } from '../src/host.js';
import type { EsiPort, HostPort } from '../src/ports.js';
import { EsiClient } from '../src/sync/esi.js';
import { ErrorGuard, PluginPause } from '../src/logic/guard.js';
import { CallGate } from '../src/logic/scheduler.js';
import { FakeClock } from './fakes/clock.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import {
  FakeEsi, SCOPE_ASSETS, SCOPE_CONTRACTS, SCOPE_JOBS, SCOPE_ORDERS, SCOPE_STRUCTURES, SCOPE_WALLET, type EsiAssetRow,
} from './fakes/esi.js';
import { HOST_RATE_PER_SECOND, limitHost, callCounts, peakPerSecond } from './fakes/ratelimit.js';
import { DB_IN_FLIGHT, PACE_BURST, PACE_PER_SECOND, Pacer, RETRY_WAITS_MS, pacedHost } from '../src/pace.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { generate } from './fixtures/assets.js';
import { T } from './fixtures/packs.js';
import { contractRows, jobRow, journalRows, orderRow, transactionRows } from './fixtures/business.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { textsOf } from './helpers/boards.js';
import { T0 } from './helpers/rig.js';

const ONE = 90000101, TWO = 90000102;
const OPEN_STRUCTURE = 1020000000001, NO_ACCESS = 1039999999999;
const SCOPES = [SCOPE_ASSETS, SCOPE_STRUCTURES, SCOPE_WALLET, SCOPE_ORDERS, SCOPE_JOBS, SCOPE_CONTRACTS];
const KINDS = ['assets', 'asset_names', 'structures', 'names', 'wallet', 'journal', 'transactions', 'orders', 'jobs', 'contracts'];

/** Hangar stacks in a structure the character can see and in one it cannot (403): the structures job has work. */
const inStructures = (base: number): EsiAssetRow[] => [OPEN_STRUCTURE, NO_ACCESS].flatMap((sid, k) => [0, 1].map((i) => ({
  item_id: base + k * 10 + i, type_id: T.tritanium, quantity: 10 + i, location_id: sid, location_type: 'item', location_flag: 'Hangar', is_singleton: false,
} as EsiAssetRow)));

/** The world, smaller pages: Pilot One 850 assets, 420 journal rows, 330 transactions, 26 orders, 18 jobs, 90 contracts; Ąśka Test a quarter of that. */
function world(h: FakeHost): void {
  const plan = [
    { id: ONE, assets: 850, seed: 7, journal: 420, txns: 330, orders: 26, jobs: 18, contracts: 90, from: 1 },
    { id: TWO, assets: 232, seed: 8, journal: 140, txns: 90, orders: 7, jobs: 5, contracts: 12, from: 100_000 },
  ];
  for (const p of plan) {
    h.esi.account(p.id, {
      scopes: SCOPES,
      assets: [...(generate(p.assets, p.seed) as EsiAssetRow[]), ...inStructures(p.from + 50_000_000)],
      business: {
        wallet: 48_200_000 + p.id, journal: journalRows(p.journal, p.from), transactions: transactionRows(p.txns, p.from),
        orders: Array.from({ length: p.orders }, (_, i) => orderRow(p.from + i)), jobs: Array.from({ length: p.jobs }, (_, i) => jobRow(p.from + i)),
        contracts: contractRows(p.contracts, p.from),
      },
    });
  }
  h.esi.structure(OPEN_STRUCTURE, { name: 'Keepstar', access: 'ok' });
  h.esi.structure(NO_ACCESS, { name: 'Hidden', access: 'forbidden' });
  h.esi.prices(Object.values(T).filter((id) => id !== T.missing).map((type_id, i) => ({ type_id, average_price: 10 + i, adjusted_price: 11 + i })));
}

const button = (root: FakeNode, text: RegExp): FakeNode | undefined =>
  byClass(root, 'as-btn').find((b) => text.test(b.textContent.trim())) ?? byClass(root, 'primary').find((b) => text.test(b.textContent.trim()));

interface Row { owner_char_id: number; kind: string; state: string; error_code: string | null; fails: number }

/**
 * Start on the welcome, then the first sync until every job of both characters is ok, the book is in and the first-sync screen is complete (10 virtual minutes at most), then Open Assets.
 * `paced`: the page's ports go through pace.ts as realHost() wires them; without it the host's refusals reach the engine and the page (the engine alone).
 */
async function firstSync(paced: boolean) {
  const h = fakeHost({ start: T0, characters: [{ id: ONE, name: 'Pilot One' }, { id: TWO, name: 'Ąśka Test' }], settings: { hourlyDays: 90, syncPaused: false }, esi: { pageSize: 100, latencyMs: 30 } });
  world(h);
  const { host: limited, log } = limitHost(h);
  const host = paced ? pacedHost(limited) : limited;
  const dom = makeDom();
  const app = await boot(host, dom.doc, dom.root, { list: { createWorker: () => new FakeWorker() } });
  assert.equal(app.screen(), 'intro');
  button(dom.root, /^Start first sync$/)!.click();

  const rows = (): Row[] => h.db.raw.prepare('SELECT owner_char_id, kind, state, error_code, fails FROM sync_state ORDER BY owner_char_id, kind').all() as unknown as Row[];
  const prices = (): { fetched: number | null; n: number } => ({
    fetched: (h.db.raw.prepare('SELECT fetched_at AS f FROM price_book WHERE id = 1').get() as { f: number | null } | undefined)?.f ?? null,
    n: (h.db.raw.prepare('SELECT count(*) AS n FROM price').get() as { n: number }).n,
  });
  const allOk = (): boolean => {
    const r = rows();
    return [ONE, TWO].every((id) => KINDS.every((k) => r.some((x) => x.owner_char_id === id && x.kind === k && x.state === 'ok')));
  };
  const s03Done = (): boolean => {
    const t = textsOf(dom.root);
    return t.filter((x) => x === 'Wallet, orders, jobs, contracts: 6 of 6').length === 2 && t.includes('Prices (ESI average): done');
  };
  const dump = (): string => `\n${rows().map((r) => `${r.owner_char_id} ${r.kind} ${r.state} ${r.error_code ?? ''} fails=${r.fails}`).join('\n')}\nprices ${JSON.stringify(prices())}`
    + `\ncalls ${log.calls.length} (peak ${peakPerSecond(log.calls)} in one second): ${callCounts(log.calls)}\nrefused ${log.refused.length}: ${callCounts(log.refused)}`
    + `\nS03: ${textsOf(dom.root).filter((x) => /: |Prices|About|minute/.test(x)).join(' | ')}`;

  let done = false;
  for (let t = 0; t < 10 * 60_000 && !done; t += 100) { await h.clock.advance(100); done = allOk() && prices().n > 0 && s03Done(); }
  assert.ok(allOk(), `every job of both characters is ok${dump()}`);
  assert.ok(prices().fetched !== null && prices().n > 0, `the price book is loaded${dump()}`);
  assert.ok(s03Done(), `S03: both business lines 6 of 6 and the prices line done${dump()}`);
  for (const [table, col] of [['market_order', 'owner_char_id'], ['industry_job', 'owner_char_id'], ['contract', 'owner_char_id'], ['txn', 'owner_char_id']] as const) {
    for (const id of [ONE, TWO]) {
      const n = (h.db.raw.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${col} = ?`).get(id) as { n: number }).n;
      assert.ok(n > 0, `${table} rows of ${id}${dump()}`);
    }
  }

  // Open Assets: the Items list reads the stored rows
  button(dom.root, /^Open Assets$/)!.click();
  assert.equal(app.screen(), 'shell');
  for (let t = 0; t < 20_000; t += 100) await h.clock.advance(100);
  return { h, dom, app, log, dump };
}

test('rate limit, the engine alone: under the host\'s 100 calls a second a first sync of two characters ends with every job ok, prices loaded and S03 complete', async () => {
  const { app, log, dump } = await firstSync(false);
  assert.ok(log.refused.length > 0, `precondition: the host refused calls of the unpaced page${dump()}`);
  app.stop();
});

test('rate limit, through the page\'s pacer: the host refuses nothing, every job ends ok, prices load, S03 completes and the Items list reads the store', async () => {
  const { dom, app, log, dump } = await firstSync(true);
  assert.equal(log.refused.length, 0, `the host refused nothing${dump()}`);
  // the packs are read and decoded once for the engine and the first-sync screen, once for the shell: not again for each place or swap that screen shows
  assert.equal(log.calls.filter((c) => c.method === 'data.getPack').length, 4, `two packs, two readers${dump()}`);
  assert.ok(!textsOf(dom.root).includes('Could not read your items'), `the Items list read the store${dump()}`);
  assert.ok(byClass(dom.root, 'as-row').length > 1, `the Items list has rows${dump()}`);
  app.stop();
});

// ---- the pacer (src/pace.ts) on its own

/** A HostPort whose db.query answers after `ms` virtual ms (0: at once) and records every call start; esi.get rejects with what `esiAnswer` says. */
function countingHost(o: { ms?: number; refuse?: (n: number, method: string) => unknown } = {}) {
  const h = fakeHost({ start: T0 });
  const starts: { at: number; method: string }[] = [];
  let n = 0;
  const answer = <T>(method: string, value: T): Promise<T> => {
    starts.push({ at: h.clock.now(), method });
    const refusal = o.refuse?.(n++, method);
    if (refusal !== undefined) return Promise.reject(refusal);
    return o.ms ? new Promise<T>((resolve) => { h.clock.setTimeout(() => resolve(value), o.ms!); }) : Promise.resolve(value);
  };
  const host = {
    ...h,
    db: { ...h.db, query: () => answer('db.query', { columns: [], rows: [], more: false, cursor: null }), write: () => answer('db.write', { changes: [1] }) },
    esi: { get: () => answer('esi.get', { status: 200, body: [], pages: 1, lastModified: null, etag: null, expiresAt: null, fromCache: false }), lookup: () => answer('esi.lookup', { status: 200, body: [] }) },
    files: { saveText: async () => { starts.push({ at: h.clock.now(), method: 'files.saveText' }); return true; } },
  } as unknown as HostPort;
  return { h, host, starts };
}

test('pacer: a burst of 300 calls at one instant goes out PACE_BURST at once, then PACE_PER_SECOND a second, in call order; the host\'s limit refuses none', async () => {
  const h = fakeHost({ start: T0 });
  const { host: limited, log } = limitHost(h);
  const paced = pacedHost(limited);
  const order: number[] = [];
  const all = Array.from({ length: 300 }, (_, i) => paced.settings.get().then(() => { order.push(i); }));
  assert.equal(log.calls.length, PACE_BURST, 'the burst goes out at once');
  for (let t = 0; t < 4000; t += 10) await h.clock.advance(10);
  await Promise.all(all);
  assert.equal(log.refused.length, 0);
  assert.deepEqual(order, Array.from({ length: 300 }, (_, i) => i), 'in call order');
  const last = log.calls[log.calls.length - 1]!.at - T0;
  assert.ok(last >= (300 - PACE_BURST) / PACE_PER_SECOND * 1000 - 20 && last <= (300 - PACE_BURST) / PACE_PER_SECOND * 1000 + 50, `the last call at ${last} ms`);
  assert.ok(peakPerSecond(log.calls) <= PACE_BURST + PACE_PER_SECOND, `peak ${peakPerSecond(log.calls)}`);
});

test('pacer: the hub table port\'s calls take tokens like the others: a burst past PACE_BURST waits', async () => {
  const h = fakeHost({ start: T0 });
  let started = 0;
  const hubTable = { async get() { started++; return { ok: false as const, reason: 'unavailable' as const }; }, async retryAt() { started++; return null; }, async refresh() { started++; return { ok: true as const }; } };
  const paced = pacedHost({ ...h, hubTable } as HostPort);
  for (let i = 0; i < PACE_BURST + 20; i++) void [paced.hubTable!.get, paced.hubTable!.retryAt!, paced.hubTable!.refresh!][i % 3]!();
  assert.equal(started, PACE_BURST, 'the burst goes out at once, the rest waits for tokens');
  await h.clock.advance(1000);
  assert.equal(started, PACE_BURST + 20);
});

test('pacer: a call with a token free and nobody waiting goes out in the same synchronous step; a save goes ahead of the waiting calls', async () => {
  const { h, host, starts } = countingHost();
  const paced = pacedHost(host);
  void paced.db.query({ sql: 'SELECT 1' });
  assert.equal(starts.length, 1, 'no await before the call');
  for (let i = 0; i < 100; i++) void paced.esi.get({ characterId: 1, path: '/x' });
  const before = starts.length;
  void paced.files!.saveText({ suggestedName: 'a.csv', text: 'x' });
  await h.clock.advance(Math.ceil(1000 / PACE_PER_SECOND));
  assert.equal(starts[before]?.method, 'files.saveText', 'the save (a user gesture) is the next call out');
});

test('pacer: a refusal of the host\'s call limit or of the full database queue is sent again after a short wait, a write too; other refusals pass through', async () => {
  // the first two tries of every call are refused by the host's limit (the message is the method's name), then it answers
  const tries = new Map<string, number>();
  const { h, host, starts } = countingHost({
    refuse: (_n, m) => {
      const k = (tries.get(m) ?? 0) + 1; tries.set(m, k);
      if (m === 'db.write') return k <= 1 ? { code: 'rate_limited', message: 'too many database calls' } : undefined;
      if (m === 'esi.lookup') return { code: 'rate_limited', message: 'paused after too many ESI errors' }; // ESI's own: never retried here
      return k <= 2 ? { code: 'rate_limited', message: m } : undefined;
    },
  });
  const paced = pacedHost(host);
  const q = paced.db.query({ sql: 'SELECT 1' });
  const w = paced.db.write({ statements: [] });
  const l = paced.esi.lookup({ kind: 'universe_names', characterId: 1, ids: [1] }).then(() => 'ok', (e: { code: string; message: string }) => `${e.code} ${e.message}`);
  for (let t = 0; t < 2000; t += 10) await h.clock.advance(10);
  assert.deepEqual(await q, { columns: [], rows: [], more: false, cursor: null });
  assert.deepEqual(await w, { changes: [1] });
  assert.equal(await l, 'rate_limited paused after too many ESI errors', 'ESI\'s rate_limited reaches the caller as it came');
  assert.equal(starts.filter((s) => s.method === 'db.query').length, 3);
  assert.equal(starts.filter((s) => s.method === 'db.write').length, 2);
  assert.equal(starts.filter((s) => s.method === 'esi.lookup').length, 1);
  const q2 = starts.filter((s) => s.method === 'db.query');
  assert.ok(q2[1]!.at - q2[0]!.at >= RETRY_WAITS_MS[0]! && q2[1]!.at - q2[0]!.at < 2 * RETRY_WAITS_MS[0]!, 'the first new try after the first wait');
});

test('pacer: a call the host keeps refusing is given up after the last wait with the host\'s rejection', async () => {
  const { h, host, starts } = countingHost({ refuse: (_n, m) => ({ code: 'rate_limited', message: m }) });
  const paced = pacedHost(host);
  const r = paced.db.query({ sql: 'SELECT 1' }).then(() => 'answered', (e: { code: string; message: string }) => `${e.code} ${e.message}`);
  for (let t = 0; t < 20_000; t += 50) await h.clock.advance(50);
  assert.equal(await r, 'rate_limited db.query');
  assert.equal(starts.length, RETRY_WAITS_MS.length + 1);
});

test('pacer: at most DB_IN_FLIGHT database calls are out at once; the other calls pass them', async () => {
  const { h, host, starts } = countingHost({ ms: 5000 });
  const paced = pacedHost(host);
  for (let i = 0; i < DB_IN_FLIGHT + 4; i++) void paced.db.query({ sql: 'SELECT 1' });
  void paced.esi.get({ characterId: 1, path: '/x' });
  await h.clock.advance(1);
  assert.equal(starts.filter((s) => s.method === 'db.query').length, DB_IN_FLIGHT);
  assert.equal(starts.filter((s) => s.method === 'esi.get').length, 1, 'the ESI call went past the waiting database calls');
  await h.clock.advance(5000);
  assert.equal(starts.filter((s) => s.method === 'db.query').length, DB_IN_FLIGHT + 4, 'the rest go as the first ones are answered');
});

test('pacer: a refused call goes back to the head of the queue: later calls do not overtake it (applied order stays A, B)', async () => {
  const h = fakeHost({ start: T0 });
  const pacer = new Pacer(h.clock, () => 0, {});
  const order: string[] = [];
  let refuseA = true;
  const a = pacer.call({ db: true }, () => { if (refuseA) { refuseA = false; return Promise.reject({ code: 'rate_limited', message: 'db.write' }); } order.push('A'); return Promise.resolve(); });
  await h.clock.advance(0);
  const b = pacer.call({ db: true }, () => { order.push('B'); return Promise.resolve(); });
  await h.clock.advance(1);
  assert.deepEqual(order, [], 'B waits for A\'s wait to end');
  await h.clock.advance(500);
  await Promise.all([a, b]);
  assert.deepEqual(order, ['A', 'B']);
});

test('pacer: two jobs refused together are sent again in the order they were called, whichever wait ends first', async () => {
  const h = fakeHost({ start: T0 });
  const rands = [0, 0.99]; // A waits 50 ms, B 74 ms: A is back first and must not be overtaken by B
  const pacer = new Pacer(h.clock, () => rands.shift() ?? 0, {});
  const order: string[] = [];
  const refused: Record<string, boolean> = { A: true, B: true };
  const job = (n: string) => pacer.call({ db: true }, () => { if (refused[n]) { refused[n] = false; return Promise.reject({ code: 'rate_limited', message: 'db.write' }); } order.push(n); return Promise.resolve(); });
  const a = job('A'), b = job('B');
  await h.clock.advance(0);
  const c = job('C'); // sent after the refusals were seen: it goes after both
  for (let t = 0; t < 600; t += 10) await h.clock.advance(10);
  await Promise.all([a, b, c]);
  assert.deepEqual(order, ['A', 'B', 'C']);
});

test('pacer: a refused gesture call (backup, restore, save) goes back to the front of the queue, ahead of a later gesture call', async () => {
  const h = fakeHost({ start: T0 });
  const pacer = new Pacer(h.clock, () => 0, { perSecond: 1, burst: 1 }); // one token: the second gesture call waits in the queue
  const ran: string[] = [];
  let refuse = true;
  void pacer.call({ first: true }, () => { if (refuse) { refuse = false; return Promise.reject({ code: 'rate_limited', message: 'files.saveText' }); } ran.push('G1'); return Promise.resolve(); });
  void pacer.call({ first: true }, () => { ran.push('G2'); return Promise.resolve(); });
  await h.clock.advance(3000);
  assert.deepEqual(ran, ['G1', 'G2']);
});

test('pacer: a full database queue holds only the database jobs; a refusal that names the method holds every job', async () => {
  const h = fakeHost({ start: T0 });
  const pacer = new Pacer(h.clock, () => 0, {});
  const ran: string[] = [];
  let first = true;
  void pacer.call({ db: true }, () => { if (first) { first = false; return Promise.reject({ code: 'rate_limited', message: 'too many database calls' }); } ran.push('db1'); return Promise.resolve(); });
  await h.clock.advance(0);
  void pacer.call({}, () => { ran.push('esi'); return Promise.resolve(); });
  void pacer.call({ db: true }, () => { ran.push('db2'); return Promise.resolve(); });
  await h.clock.advance(1);
  assert.deepEqual(ran, ['esi'], 'the ESI call went out; the database call waits');
  await h.clock.advance(500);
  assert.deepEqual(ran, ['esi', 'db1', 'db2']);
  const ran2: string[] = [];
  let again = true;
  void pacer.call({}, () => { if (again) { again = false; return Promise.reject({ code: 'rate_limited', message: 'esi.get' }); } ran2.push('esi1'); return Promise.resolve(); });
  await h.clock.advance(0);
  void pacer.call({ db: true }, () => { ran2.push('db'); return Promise.resolve(); });
  void pacer.call({}, () => { ran2.push('esi2'); return Promise.resolve(); });
  await h.clock.advance(1);
  assert.deepEqual(ran2, [], 'a method-name refusal holds everything');
  await h.clock.advance(500);
  assert.deepEqual(ran2, ['esi1', 'db', 'esi2']);
});

test('pacer: a gesture database call (backup, restore) is not held by DB_IN_FLIGHT', async () => {
  const h = fakeHost({ start: T0 });
  const pacer = new Pacer(h.clock, () => 0, {});
  for (let i = 0; i < DB_IN_FLIGHT; i++) void pacer.call({ db: true }, () => new Promise(() => {}));
  let ran = false;
  void pacer.call({ db: true, first: true }, () => { ran = true; return Promise.resolve(true); });
  assert.equal(ran, true, 'went out in the same synchronous step');
});

test('pacer: the in-flight cap keeps the host\'s waiting bytes under 8 MiB for the largest write (WRITE_MAX_BYTES, STORE_MAX_WAITING_BYTES read from their sources)', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const store = readFileSync(join(here, '..', '..', 'src', 'store', 'store.ts'), 'utf8');
  const host = readFileSync(join(here, '..', '..', '..', '..', 'host', 'src', 'storehost.ts'), 'utf8');
  const writeMax = Number(/export const WRITE_MAX_BYTES = ([\d_]+);/.exec(store)?.[1]?.replace(/_/g, ''));
  const m = /export const STORE_MAX_WAITING_BYTES = (\d+) \* 1024 \* 1024;/.exec(host);
  assert.ok(writeMax > 0 && m, 'both constants found');
  const waitingMax = Number(m![1]) * 1024 * 1024;
  assert.ok(DB_IN_FLIGHT * writeMax <= waitingMax, `${DB_IN_FLIGHT} writes of ${writeMax} bytes in flight, cap ${waitingMax}`);
});

test('pacer: the page\'s budget is under the host\'s (RATE_PER_SECOND of host/src/hostapi/registry.ts, the fake\'s HOST_RATE_PER_SECOND)', () => {
  const registry = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'host', 'src', 'hostapi', 'registry.ts'), 'utf8');
  const rate = Number(/export const RATE_PER_SECOND = (\d+);/.exec(registry)?.[1]);
  assert.equal(rate, HOST_RATE_PER_SECOND, 'the fake limit is the host\'s');
  assert.ok(PACE_PER_SECOND < rate && PACE_BURST < rate, `${PACE_PER_SECOND} a second, burst ${PACE_BURST}, under ${rate}`);
});

test('realHost: the page\'s ports are paced; 150 database reads at once on the host\'s limit (real clock) are all answered and none is refused', async () => {
  const h = fakeHost({ start: Date.now() });
  const { host: limited, log } = limitHost(h, { now: () => Date.now() });
  const eve = { db: limited.db, esi: limited.esi, data: limited.data, characters: limited.characters, settings: limited.settings };
  const port = realHost(eve);
  const rows = await Promise.all(Array.from({ length: 150 }, () => port.db.query({ sql: 'SELECT 1 AS one' }).then((r) => r.rows[0]?.[0])));
  assert.ok(rows.every((v) => v === 1));
  assert.equal(log.refused.length, 0, callCounts(log.refused));
});

// ---- what reaches the sync engine when a refusal is not paced away (the pacer gave up, or a caller outside it)

test('EsiClient: a refusal of the host\'s call limit (a plain object, the method\'s name) is no plugin pause and no guard failure; a page asks again after the share wait', async () => {
  const clock = new FakeClock(T0);
  const esi = new FakeEsi(clock, { latencyMs: 0, pageSize: 20 });
  esi.account(7, { scopes: [SCOPE_ASSETS], assets: generate(30, 3) as EsiAssetRow[] });
  let refuse = 2;
  const port: EsiPort = {
    get: (p) => (refuse-- > 0 ? Promise.reject({ code: 'rate_limited', message: 'esi.get' }) : esi.get(p)),
    lookup: (p) => esi.lookup(p),
  };
  const pause = new PluginPause(), guard = new ErrorGuard();
  const client = new EsiClient({ esi: port, gate: new CallGate(), guard, pause, clock, rand: () => 0.5 });
  const first = await client.get({ characterId: 7, path: '/characters/7/wallet' });
  assert.deepEqual(first.outcome, { kind: 'reject', code: 'rate_limited', message: 'esi.get' });
  assert.equal(pause.until, 0, 'not the ESI error-limit pause');
  assert.equal(guard.blockedUntil(), 0);
  const page = client.assetsPage(7, 1);
  for (let i = 0; i < 30; i++) await clock.advance(100);
  const r = await page;
  assert.equal(r.status, 200, 'the same page asked again after a short wait');
  assert.equal(r.shareWaits, 1);
  assert.equal(pause.until, 0);
  // ESI's own rate_limited is still the plugin pause
  const paused: EsiPort = { get: () => Promise.reject({ code: 'rate_limited', message: 'paused after too many ESI errors' }), lookup: (p) => esi.lookup(p) };
  const pause2 = new PluginPause();
  await new EsiClient({ esi: paused, gate: new CallGate(), guard: new ErrorGuard(), pause: pause2, clock, rand: () => 0.5 }).get({ characterId: 7, path: '/characters/7/wallet' });
  assert.ok(pause2.until > clock.now(), 'the error-limit pause pauses the plugin');
});
