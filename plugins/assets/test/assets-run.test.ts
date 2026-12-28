// The paged snapshot runner (run part), driven directly with a hand-built RunContext over the fake ESI broker
// and the fake store. A partial or inconsistent sync must never replace stored rows: every test ends in `finish()`, which
// checks the write log for partial or foreign writes and the swap-time page log for consistent pages. Virtual time only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore, type Store } from '../src/store/store.js';
import { EsiClient, type CallStops, type PageCallOptions } from '../src/sync/esi.js';
import { CallGate } from '../src/logic/scheduler.js';
import { ErrorGuard, PluginPause } from '../src/logic/guard.js';
import { assetsRunnerOf } from '../src/sync/assets-run.js';
import { RunAborted, type EsiCalls, type RunContext, type RunResult, type Runner, type StructureSession, type SyncRow } from '../src/sync/runners.js';
import { EventBus, type EngineEvent } from '../src/sync/events.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import type { WriteParams } from './fakes/db.js';
import { BROKER_MODEL, SCOPE_ASSETS, type EsiAssetRow, type FakeEsiOptions } from './fakes/esi.js';
import { characterA, generate, type AssetRow } from './fixtures/assets.js';
import { assetHash, assetRows, seedOldAssets, stageCountRaw } from './store-util.js';

const OWNER = 7001;
const T0 = 1_800_000_000_000;
const H = 3_600_000;
const MINUTE = 60_000;

/** `hit`: the fake answered from its cache without asking ESI (a revalidation, a 304, is fromCache too but not a hit). */
interface PageRec { at: number; page: number; status: number; lastModified: number | null; pages: number | null; expiresAt: number | null; fromCache: boolean; hit: boolean; rows: number | null }
type GetResult = Awaited<ReturnType<EsiPort['get']>>;
interface Rig {
  h: FakeHost; store: Store; port: EsiPort; bus: EventBus; events: EngineEvent[]; queued: string[];
  pageLog: PageRec[]; violations: string[]; runFrom: number;
  st: { paused: boolean };
  /** `reply`: changes the answer the plugin sees (after `tamper`); the page log keeps the fake's own answer. */
  hooks: { beforePage?: (page: number) => void; tamper?: (page: number, body: unknown) => unknown; reply?: (page: number, res: GetResult) => GetResult; beforeSwap?: () => void };
  client: EsiClient;
  /** The runner, reading pages of the fake's page size. */
  runner: Runner;
  /** Failures the client fed into the own error guard. */
  guard: CountingGuard;
  /** Asset pages in flight at the fake, and the most seen at once. */
  flight: { now: number; max: number };
}

class CountingGuard extends ErrorGuard {
  recorded = 0;
  override recordFailure(at: number): void { this.recorded++; super.recordFailure(at); }
}

async function newRig(o: { assets: EsiAssetRow[] | AssetRow[]; pageSize: number; cacheAgeMs?: number | null; seed?: number; esi?: FakeEsiOptions }): Promise<Rig> {
  const h = fakeHost({
    start: T0, characters: [{ id: OWNER, name: 'A' }], seed: o.seed,
    esi: { ...o.esi, pageSize: o.pageSize, ...(o.cacheAgeMs !== undefined ? { cacheAgeMs: o.cacheAgeMs } : {}) },
  });
  h.esi.account(OWNER, { scopes: [SCOPE_ASSETS], assets: o.assets as EsiAssetRow[] });
  const store = await openStore(h.db);
  h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) VALUES (?, 'assets', ?, 'never', 0)").run(OWNER, OWNER);
  const bus = new EventBus();
  const events: EngineEvent[] = [];
  bus.on(e => events.push(e));
  const r = {
    h, store, bus, events, queued: [] as string[], pageLog: [] as PageRec[], violations: [] as string[], runFrom: 0, st: { paused: false }, hooks: {},
    runner: assetsRunnerOf({ pageSize: o.pageSize }), guard: new CountingGuard(), flight: { now: 0, max: 0 },
  } as unknown as Rig;
  r.port = {
    async get(p) {
      const page = typeof p.query?.page === 'number' ? p.query.page : undefined;
      const isAssets = /\/assets$/.test(p.path) && page !== undefined;
      if (isAssets) r.hooks.beforePage?.(page);
      const hits0 = h.esi.cacheHits;
      if (isAssets) { r.flight.now++; r.flight.max = Math.max(r.flight.max, r.flight.now); }
      let res: GetResult;
      let hit: boolean;
      try {
        const pending = h.esi.get(p); // a cache hit is counted synchronously, before the fake's first await
        hit = h.esi.cacheHits > hits0;
        res = await pending;
      } finally { if (isAssets) r.flight.now--; }
      if (!isAssets) return res;
      r.pageLog.push({
        at: h.clock.now(), page, status: res.status, lastModified: res.lastModified, pages: res.pages, expiresAt: res.expiresAt, fromCache: res.fromCache, hit,
        rows: Array.isArray(res.body) ? res.body.length : null,
      });
      const seen = r.hooks.tamper ? { ...res, body: r.hooks.tamper(page, res.body) } : res;
      return r.hooks.reply ? r.hooks.reply(page, seen) : seen;
    },
    lookup: p => h.esi.lookup(p),
  };
  r.client = new EsiClient({ esi: r.port, gate: new CallGate(), guard: r.guard, pause: new PluginPause(), clock: h.clock, rand: h.rand });
  // Page consistency, checked at the moment the fake db sees the swap, from the fake's own knowledge of each answer: this run read pages 1..N with page 1's
  // X-Pages; the pages ESI answered (fresh) share one lastModified; a page revalidated in this run (a 304: its body is current) may keep an older
  // one; a cache hit (a body of an earlier read) is allowed only when every page shares one lastModified. A page from the cache carries the
  // X-Pages of its last 200 (the broker's 304 keeps it), so N is the X-Pages of the fresh pages, or without one the last page with rows. Below
  // page 1's X-Pages only when page N + 1 answered 404 in this run (a list that lost pages).
  const orig = h.db.write.bind(h.db);
  h.db.write = async (p: WriteParams, name?: string) => {
    if (name === 'assets.swap') {
      const last = new Map<number, PageRec>();
      for (const x of r.pageLog.slice(r.runFrom)) if (x.status === 200) last.set(x.page, x);
      const notFound = new Set(r.pageLog.slice(r.runFrom).filter(x => x.status === 404).map(x => x.page));
      const fresh = [...last.values()].filter(x => !x.fromCache);
      const withRows = [...last.values()].filter(x => (x.rows ?? 0) > 0).map(x => x.page);
      let n = fresh[0]?.pages ?? Math.max(last.get(1)?.pages ?? 1, ...withRows);
      if (fresh.length === 0 && withRows.length > 0 && notFound.has(Math.max(...withRows) + 1)) n = Math.max(...withRows);
      for (let k = 1; k <= n; k++) if (!last.has(k)) r.violations.push(`swap without page ${k} of ${n}`);
      for (const x of fresh) if (x.pages !== n) r.violations.push(`swap with the fresh page ${x.page} of another page count`);
      for (const k of withRows) if (k > n) r.violations.push(`swap with page ${k} past the count ${n}`);
      const recs = [...last.values()];
      if (new Set(recs.filter(x => !x.fromCache).map(x => x.lastModified)).size > 1) r.violations.push('swap with fresh pages of two snapshots');
      if (recs.some(x => x.hit) && new Set(recs.map(x => x.lastModified)).size > 1) r.violations.push('swap with a cache hit of another snapshot');
      r.hooks.beforeSwap?.();
    }
    return orig(p, name);
  };
  return r;
}

function ctxFor(r: Rig, asked = false): RunContext {
  const gated = async <T>(f: () => Promise<T>): Promise<T> => { if (r.st.paused) throw new RunAborted('paused'); return f(); };
  const esi = { assetsPage: (c: number, k: number, _s?: CallStops, o?: PageCallOptions) => gated(() => r.client.assetsPage(c, k, undefined, o)) } as unknown as EsiCalls;
  return {
    job: { ownerCharId: OWNER, kind: 'assets', subjectId: OWNER }, userAsked: asked, row: readRow(r), store: r.store, esi, esiPort: r.port, clock: r.h.clock, rand: r.h.rand,
    events: r.bus, characters: [OWNER], pack: () => Promise.reject(new Error('no pack')), structures: {} as StructureSession,
    shouldAbort: () => r.st.paused,
    waitForCalls: async () => { if (r.st.paused) throw new RunAborted('paused'); },
    queueDueNow: async (kind, owner, subject) => { r.queued.push(`${kind}/${owner}/${subject}`); },
  };
}

interface Raw { owner_char_id: number; kind: string; subject_id: number; state: string; next_due_at: number; last_ok_at: number | null; last_try_at: number | null; data_as_of: number | null; etag: string | null; pages: number | null; cursor: number | null; error_code: string | null; error_note: string | null; fails: number }
function rawRow(r: Rig): Raw {
  return r.h.db.raw.prepare("SELECT * FROM sync_state WHERE owner_char_id = ? AND kind = 'assets' AND subject_id = ?").get(OWNER, OWNER) as unknown as Raw;
}
function readRow(r: Rig): SyncRow {
  const x = rawRow(r);
  return { ownerCharId: x.owner_char_id, kind: 'assets', subjectId: x.subject_id, state: x.state as SyncRow['state'], nextDueAt: x.next_due_at, lastOkAt: x.last_ok_at,
    lastTryAt: x.last_try_at, dataAsOf: x.data_as_of, etag: x.etag, pages: x.pages, cursor: x.cursor, errorCode: x.error_code, errorNote: x.error_note, fails: x.fails };
}

/** One run, with the virtual clock driven until the runner answers. */
async function runOnce(r: Rig, asked = false): Promise<RunResult> {
  r.runFrom = r.pageLog.length;
  let res: RunResult | undefined;
  let err: unknown;
  void r.runner.run(ctxFor(r, asked)).then(x => { res = x; }, e => { err = e; });
  for (let i = 0; res === undefined && err === undefined && i < 5000; i++) await r.h.clock.advance(1000);
  if (err !== undefined) throw err;
  assert.ok(res, 'the run finished within 5000 virtual seconds');
  return res;
}

/** The sync invariants over the whole write log of a test. */
function finish(r: Rig): void {
  assert.deepEqual(r.violations, [], 'INV2: every swap followed a complete, consistent page set');
  const ASSET_WRITE = /(?:INSERT(?: OR \w+)? INTO|DELETE FROM|UPDATE)\s+asset\b/i;
  for (const w of r.h.db.writes) {
    for (const sql of w.sql) {
      if (ASSET_WRITE.test(sql)) assert.equal(w.name, 'assets.swap', `INV1: only assets.swap writes asset (got ${w.name})`);
      if (/data_as_of|pages\s*=/.test(sql)) assert.equal(w.name, 'assets.swap', `INV4: only assets.swap writes data_as_of/pages (got ${w.name})`);
      if (/last_ok_at/.test(sql)) assert.ok(w.name === 'assets.swap' || w.name === 'assets.unchanged', `INV4: last_ok_at written by ${w.name}`);
      assert.ok(!/'syncing'/.test(sql), 'INV4: syncing is never persisted');
    }
  }
}

const writeNames = (r: Rig, from = 0): string[] => r.h.db.writes.slice(from).map(w => w.name);
const key = (x: { item_id: number; type_id: number; quantity: number; location_id: number; location_flag: string }) => `${x.item_id}/${x.type_id}/${x.quantity}/${x.location_id}/${x.location_flag}`;
function assertRowsEqual(r: Rig, list: readonly { item_id: number; type_id: number; quantity: number; location_id: number; location_flag: string }[]): void {
  const got = assetRows(r.h.db, OWNER, OWNER).map(x => key(x as never)).sort();
  assert.deepEqual(got, list.map(key).sort());
}
/**
 * Changes every page of the list. The fake broker, like a 304, answers a revalidated page with its cached headers, so a page whose body
 * did not change keeps its old Last-Modified; a test that wants a new snapshot must therefore touch each page.
 */
const touch = (a: EsiAssetRow[], size: number): void => { for (let i = 0; i < a.length; i += size) a[i]!.quantity += 1; };
const newItem = (id: number): EsiAssetRow => ({ item_id: id, type_id: 34, quantity: 5, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false });

/** A clean first run on the 3-page hand list, then the world changes (a new row, so lastModified moves) and the cache goes stale. */
async function afterFirstSwap(r: Rig): Promise<{ hash: string; row: Raw }> {
  const res = await runOnce(r);
  assert.equal(res.status, 'ok');
  const before = { hash: assetHash(r.h.db), row: rawRow(r) };
  r.h.esi.mutate(OWNER, a => { touch(a, PAGE); a.push(newItem(555_000_001)); });
  r.h.clock.jump(2 * H);
  return before;
}
/** `swapWrites`: swap statements the db saw in all (a rolled-back swap still counts as seen). */
function assertKept(r: Rig, before: { hash: string; row: Raw }, swapWrites = 1): void {
  assert.equal(assetHash(r.h.db), before.hash, 'INV3: asset is byte-identical');
  assert.equal(stageCountRaw(r.h.db, OWNER), 0, 'the stage is empty');
  const now = rawRow(r);
  assert.equal(now.data_as_of, before.row.data_as_of);
  assert.equal(now.pages, before.row.pages);
  assert.equal(now.last_ok_at, before.row.last_ok_at);
  assert.equal(now.etag, before.row.etag);
  assert.equal(r.h.db.writes.filter(w => w.name === 'assets.swap').length, swapWrites, 'no swap beyond the expected ones');
}

const LIST = characterA();
const PAGE = Math.ceil((LIST.length + 3) / 3); // 3 pages, and still 3 after a test adds a row or two

test('3 pages with one lastModified: one assets.swap, rows equal the list, stage empty, state ok, next try by the timer rule', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  const res = await runOnce(r);
  assert.equal(res.status, 'ok');
  assert.ok(res.status === 'ok' && res.persisted === true, 'the runner wrote the row itself');
  const p1 = r.pageLog.find(x => x.page === 1)!;
  assert.equal(p1.pages, 3);
  assert.ok(res.status === 'ok');
  assert.equal(res.fetchedAt, p1.at, 'fetchedAt = the time page 1 arrived');
  assert.equal(res.expiresAt, p1.expiresAt);
  assert.equal(res.upToDate, false, 'a swap is not "up to date"');

  const mine = writeNames(r).filter(n => n.startsWith('assets.'));
  assert.equal(mine[0], 'assets.stage.clear', 'the stage is cleared before the first page is staged');
  assert.equal(mine.at(-1), 'assets.swap', 'the swap is the last write');
  assert.equal(mine.filter(n => n === 'assets.stage.clear').length, 1);
  assert.equal(mine.filter(n => n === 'assets.stage.page').length, 3, 'one write per page');
  assert.equal(mine.filter(n => n === 'assets.swap').length, 1);

  assertRowsEqual(r, LIST);
  assert.equal(stageCountRaw(r.h.db, OWNER), 0);
  const row = rawRow(r);
  assert.equal(row.state, 'ok');
  assert.equal(row.data_as_of, p1.lastModified);
  assert.equal(row.pages, 3);
  assert.ok(row.etag);
  assert.equal(row.fails, 0);
  assert.equal(row.error_code, null);
  assert.equal(row.error_note, null);
  assert.ok(row.last_ok_at !== null && row.last_ok_at >= p1.at);
  const floor = Math.max(p1.at + H, p1.expiresAt ?? 0);
  assert.ok(row.next_due_at >= floor && row.next_due_at <= floor + 60_000, `INV6: next_due_at ${row.next_due_at - floor} ms past the floor`);

  const pages = r.events.filter(e => e.type === 'page');
  assert.deepEqual(pages.map(e => (e.type === 'page' ? e.k : 0)).sort(), [1, 2, 3]);
  assert.ok(pages.every(e => e.type === 'page' && e.n === 3));
  const swapAt = r.events.findIndex(e => e.type === 'swap');
  assert.ok(swapAt > r.events.map(e => e.type).lastIndexOf('page'), 'swap comes after the last page');
  assert.equal((r.events[swapAt] as { rows: number }).rows, LIST.length);
  assert.deepEqual([...r.queued].sort(), [`asset_names/${OWNER}/${OWNER}`, `structures/${OWNER}/0`], 'names for the holder and the structure queue are queued after the swap');
  assert.ok(r.h.esi.maxInFlight <= 3, `at most 3 asset pages in flight, saw ${r.h.esi.maxInFlight}`);
  finish(r);
});

test('an empty list (one page, no rows) swaps an empty snapshot: old rows go, the holder owns nothing', async () => {
  const r = await newRig({ assets: [], pageSize: 20 });
  seedOldAssets(r.h.db, OWNER, OWNER, [11, 12, 13]);
  const res = await runOnce(r);
  assert.equal(res.status, 'ok');
  assert.equal(assetRows(r.h.db, OWNER, OWNER).length, 0);
  assert.equal(rawRow(r).state, 'ok');
  assert.equal(rawRow(r).pages, 1);
  assert.equal(writeNames(r).filter(n => n === 'assets.swap').length, 1);
  finish(r);
});

test('every page has the stored ETag again (same page count, same digest): the stage cleared in assets.unchanged, no swap, asset untouched, state back to ok', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  assert.equal((await runOnce(r)).status, 'ok');
  const row1 = rawRow(r);
  const hash1 = assetHash(r.h.db);
  r.h.db.raw.prepare("UPDATE sync_state SET state = 'incomplete', fails = 2, error_code = '503', error_note = 'page 3 of 3' WHERE kind = 'assets'").run();
  r.h.clock.jump(2 * H); // the cache expires: every page is asked again (revalidated), ESI answers the same list
  const w0 = r.h.db.writes.length;
  const req0 = r.h.esi.requests.length;
  const swaps0 = r.events.filter(e => e.type === 'swap').length;
  const res = await runOnce(r);

  const names = writeNames(r, w0);
  assert.equal(names[0], 'assets.stage.clear');
  assert.equal(names.filter(n => n === 'assets.stage.page').length, 3, 'every page is read and staged');
  assert.equal(names.at(-1), 'assets.unchanged', 'no swap');
  assert.equal(names.length, 5);
  const unchanged = r.h.db.writes.at(-1)!;
  assert.match(unchanged.sql[0]!, /^DELETE FROM asset_stage/, 'the stage goes in the same transaction');
  assert.deepEqual(r.h.esi.requests.slice(req0).map(x => [x.query?.page, x.status]).sort(), [[1, 304], [2, 304], [3, 304]], 'all N pages asked, each a revalidation');
  assert.ok(res.status === 'ok' && res.persisted === true && res.upToDate === true);
  assert.equal(assetHash(r.h.db), hash1);
  assert.equal(stageCountRaw(r.h.db, OWNER), 0);
  const row2 = rawRow(r);
  assert.equal(row2.state, 'ok');
  assert.equal(row2.fails, 0);
  assert.equal(row2.error_code, null);
  assert.equal(row2.error_note, null);
  assert.equal(row2.data_as_of, row1.data_as_of);
  assert.equal(row2.pages, row1.pages);
  assert.equal(row2.etag, row1.etag, 'the digest stays');
  assert.ok(row2.last_ok_at! > row1.last_ok_at!, 'the confirmation moves last_ok_at');
  const run = r.pageLog.slice(r.runFrom);
  const latest = Math.max(...run.map(x => x.expiresAt!));
  assert.equal(row2.cursor, latest, 'cursor = the latest expiresAt of the pages read');
  const floor = Math.max(run.find(x => x.page === 1)!.at + H, latest);
  assert.ok(row2.next_due_at >= floor && row2.next_due_at <= floor + 60_000);
  assert.equal(r.queued.length, 2, 'no new queueing without a swap');
  assert.equal(r.events.filter(e => e.type === 'swap').length, swaps0, 'no swap event');
  finish(r);
});

test('a row appended at the end of the last page (pages 1 and 2 revalidate with their old Last-Modified): a swap, not unchanged', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  assert.equal((await runOnce(r)).status, 'ok');
  const row1 = rawRow(r);
  r.h.esi.mutate(OWNER, a => { a.push(newItem(555_000_009)); }); // page 3 only; still 3 pages
  r.h.clock.jump(2 * H);
  const res = await runOnce(r);
  assert.ok(res.status === 'ok' && res.upToDate === false, `a swap: ${JSON.stringify(res)}`);
  const run = r.pageLog.slice(r.runFrom);
  assert.deepEqual(run.map(x => [x.page, x.fromCache]).sort(), [[1, true], [2, true], [3, false]], 'pages 1 and 2 revalidated, page 3 fresh');
  assertRowsEqual(r, [...LIST, newItem(555_000_009)]);
  const row2 = rawRow(r);
  assert.equal(row2.state, 'ok');
  assert.equal(row2.data_as_of, run.find(x => x.page === 3)!.lastModified, 'data_as_of = the newest Last-Modified');
  assert.ok(row2.data_as_of! > row1.data_as_of!);
  assert.notEqual(row2.etag, row1.etag);
  assert.equal(r.h.db.writes.filter(w => w.name === 'assets.swap').length, 2);
  finish(r);
});

test('Sync now inside the cache window right after a swap whose pages were partly revalidated: unchanged by the digest, not "changed"', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  assert.equal((await runOnce(r)).status, 'ok');
  r.h.esi.mutate(OWNER, a => { a.push(newItem(555_000_010)); });
  r.h.clock.jump(2 * H);
  assert.equal((await runOnce(r)).status, 'ok');
  const hash2 = assetHash(r.h.db);
  r.h.clock.jump(MINUTE); // every page is a cache hit now, with mixed Last-Modified
  const res = await runOnce(r, true);
  assert.ok(r.pageLog.slice(r.runFrom).every(x => x.hit), 'all cache hits');
  assert.ok(res.status === 'ok' && res.upToDate === true, `unchanged: ${JSON.stringify(res)}`);
  assert.equal(rawRow(r).state, 'ok');
  assert.equal(assetHash(r.h.db), hash2);
  assert.equal(r.h.db.writes.filter(w => w.name === 'assets.swap').length, 2);
  finish(r);
});

test('Sync now inside the cache window after a "changed" run (cached pages of mixed Last-Modified, one revalidated): no swap, old rows stay, incomplete "changed"', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  const res1 = await runOnce(r);
  assert.equal(res1.status, 'ok');
  const before = { hash: assetHash(r.h.db), row: rawRow(r) };
  // pages 1 and 2 change; page 2 answers another Last-Modified (two generations among the fresh pages); page 3 revalidates with its old one
  r.h.esi.mutate(OWNER, a => { a[0]!.quantity += 1; a[PAGE]!.quantity += 1; });
  r.h.esi.skewLastModified(OWNER, 2, T0 - 12345);
  r.h.clock.jump(2 * H);
  const res2 = await runOnce(r);
  assert.ok(res2.status === 'failed' && res2.state === 'incomplete');
  assert.equal(rawRow(r).error_note, 'changed');
  assert.deepEqual(r.pageLog.slice(r.runFrom).map(x => [x.page, x.fromCache]).sort(), [[1, false], [2, false], [3, true]]);
  const cursor2 = rawRow(r).cursor!;
  assert.ok(cursor2 > r.h.clock.now(), 'the fail write keeps the cache horizon of the run');

  r.h.clock.jump(MINUTE); // Sync now: every page is a cache hit of the changed run
  const res3 = await runOnce(r, true);
  assert.ok(r.pageLog.slice(r.runFrom).every(x => x.hit), 'all cache hits');
  assert.ok(res3.status === 'failed' && res3.persisted === true && res3.state === 'incomplete', JSON.stringify(res3));
  assertKept(r, before);
  const row = rawRow(r);
  assert.equal(row.state, 'incomplete');
  assert.equal(row.error_note, 'changed');
  assert.equal(row.fails, 2);
  finish(r);
});

test('a run aborted after page 1 leaves its answers in the broker cache: the next run, inside their expiry, keeps the strict rule', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  assert.equal((await runOnce(r)).status, 'ok');
  const before = { hash: assetHash(r.h.db), row: rawRow(r) };
  r.h.clock.jump(2 * H); // past the persisted horizon
  r.hooks.beforePage = k => { if (k === 1) { r.st.paused = true; r.hooks.beforePage = undefined; } }; // page 1 is read, then Pause
  assert.deepEqual(await runOnce(r), { status: 'aborted' });
  assert.deepEqual(r.pageLog.slice(r.runFrom).map(x => x.page), [1], 'the aborted run read page 1 only');
  assert.deepEqual(rawRow(r), before.row, 'P1-D12: the aborted run wrote nothing');
  r.st.paused = false;
  // the first row goes: every later row moves up one place. Page 1 of the aborted run (still cached) and the fresh pages 2 and 3 together
  // would miss one row and keep the deleted one, with no duplicate for the count check to see.
  r.h.esi.mutate(OWNER, a => { a.shift(); });
  r.h.clock.jump(MINUTE);
  const res = await runOnce(r);
  const run = r.pageLog.slice(r.runFrom);
  assert.deepEqual(run.map(x => [x.page, x.hit]).sort(), [[1, true], [2, false], [3, false]], 'page 1 is the aborted run\'s answer');
  assert.ok(res.status === 'failed' && res.state === 'incomplete', JSON.stringify(res));
  assert.equal(rawRow(r).error_note, 'changed');
  assertKept(r, before);
  finish(r);
});

test('another writer empties part of the stage between the count check and the swap: the guard rolls the swap back, conflict, the old rows stay', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  const before = await afterFirstSwap(r);
  r.hooks.beforeSwap = () => {
    r.hooks.beforeSwap = undefined;
    r.h.db.raw.prepare('DELETE FROM asset_stage WHERE rowid IN (SELECT rowid FROM asset_stage WHERE owner_char_id = ? LIMIT 2)').run(OWNER);
  };
  const res = await runOnce(r);
  assert.ok(res.status === 'failed' && res.persisted === true && res.state === 'incomplete', JSON.stringify(res));
  assertKept(r, before, 2); // the swap was attempted and rolled back
  const row = rawRow(r);
  assert.equal(row.state, 'incomplete');
  assert.equal(row.error_code, 'conflict');
  assert.equal(row.error_note, 'changed');
  assert.equal(row.fails, 1);
  finish(r);
});

test('lastModified differs from the stored one but pages is equal: a full run, not the unchanged skip', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  assert.equal((await runOnce(r)).status, 'ok');
  r.h.esi.mutate(OWNER, a => { touch(a, PAGE); });
  r.h.clock.jump(2 * H);
  assert.equal((await runOnce(r)).status, 'ok');
  assert.equal(r.h.db.writes.filter(w => w.name === 'assets.swap').length, 2);
  finish(r);
});

test('inconsistent lastModified (fresh page 2 from another snapshot): no swap, asset hash unchanged, stage empty, incomplete "changed"; each retry past the latest page expiresAt', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  const before = await afterFirstSwap(r);
  r.h.esi.skewLastModified(OWNER, 2, T0 - 12345);
  const due = (): void => {
    const run = r.pageLog.slice(r.runFrom);
    const floor = Math.max(run.find(x => x.page === 1)!.at + H, ...run.map(x => x.expiresAt!));
    const row = rawRow(r);
    assert.ok(row.next_due_at >= floor && row.next_due_at <= floor + 60_000, `the next try: max(fetchedAt + timer, latest expiresAt) + jitter, got ${row.next_due_at - floor}`);
  };

  const res = await runOnce(r);
  assert.equal(res.status, 'failed');
  assert.ok(res.status === 'failed' && res.persisted === true && res.state === 'incomplete');
  assertKept(r, before);
  const row = rawRow(r);
  assert.equal(row.state, 'incomplete');
  assert.equal(row.error_note, 'changed');
  assert.equal(row.error_code, 'changed');
  assert.equal(row.fails, 1);
  due();

  r.h.esi.mutate(OWNER, a => { touch(a, PAGE); }); // every page fresh again, page 2 still of another snapshot
  r.h.clock.jump(2 * H);
  const again = await runOnce(r);
  assert.equal(again.status, 'failed');
  assert.equal(rawRow(r).fails, 2);
  due();
  assertKept(r, before);
  finish(r);
});

test('a duplicate item id (across pages, and inside one page) loses a row at INSERT OR IGNORE: the count check fails the run, nothing is swapped', async () => {
  const dup: [string, (a: EsiAssetRow[]) => void][] = [
    ['across pages', a => { a.push({ ...a[0]!, quantity: 9 }); }],
    ['inside one page', a => { a.splice(5, 0, { ...a[4]!, quantity: 9 }); }],
  ];
  for (const [label, mutate] of dup) {
    const r = await newRig({ assets: LIST, pageSize: PAGE });
    const before = await afterFirstSwap(r);
    r.h.esi.mutate(OWNER, mutate);
    const res = await runOnce(r);
    assert.equal(res.status, 'failed', label);
    assertKept(r, before);
    const row = rawRow(r);
    assert.equal(row.state, 'incomplete', label);
    assert.equal(row.error_code, 'conflict', label);
    assert.equal(row.error_note, 'changed', label);
    assert.equal(row.fails, 1, label);
    finish(r);
  }
});

test('a 500 on page 3: no swap, hash unchanged, stage empty, incomplete "page 3 of 3", retry after 60 s (the 5xx ladder)', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  const before = await afterFirstSwap(r);
  r.h.esi.fault({ path: /\/assets$/, page: 3 }, { status: 500 });
  const res = await runOnce(r);
  assert.ok(res.status === 'failed' && res.persisted === true && res.state === 'incomplete');
  assertKept(r, before);
  const row = rawRow(r);
  assert.equal(row.state, 'incomplete');
  assert.equal(row.error_note, 'page 3 of 3');
  assert.equal(row.error_code, '500');
  assert.equal(row.fails, 1);
  assert.equal(row.next_due_at - row.last_try_at!, MINUTE);
  finish(r);
});

test('a timeout on page 2: incomplete "page 2 of 3", error_code timeout, retry after 30 s', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  const before = await afterFirstSwap(r);
  r.h.esi.fault({ path: /\/assets$/, page: 2 }, { reject: 'timeout' });
  const res = await runOnce(r);
  assert.equal(res.status, 'failed');
  assertKept(r, before);
  const row = rawRow(r);
  assert.equal(row.state, 'incomplete');
  assert.equal(row.error_note, 'page 2 of 3');
  assert.equal(row.error_code, 'timeout');
  assert.equal(row.next_due_at - row.last_try_at!, 30_000);
  finish(r);
});

test('a store fault (stage write on page 1, on page 2, the swap write, quota): the old rows stand, the stage is cleared, incomplete with the store code', async () => {
  const cases: { label: string; arm: (r: Rig) => void; code: 'unavailable' | 'timeout' | 'too_large' | 'internal' }[] = [
    { label: 'stage write, page 1', arm: r => r.h.db.failNext({ match: 'assets.stage.page', code: 'timeout' }), code: 'timeout' },
    { label: 'stage write, page 2', arm: r => { r.hooks.beforePage = k => { if (k === 2) { r.h.db.failNext({ match: 'assets.stage.page', code: 'unavailable' }); r.hooks.beforePage = undefined; } }; }, code: 'unavailable' },
    { label: 'swap write', arm: r => r.h.db.failNext({ match: 'assets.swap', code: 'timeout' }), code: 'timeout' },
    { label: 'swap write, quota', arm: r => r.h.db.failNext({ match: 'assets.swap', code: 'too_large' }), code: 'too_large' },
  ];
  for (const c of cases) {
    const r = await newRig({ assets: LIST, pageSize: PAGE });
    const before = await afterFirstSwap(r);
    c.arm(r);
    const res = await runOnce(r);
    assert.ok(res.status === 'failed' && res.persisted === true && res.state === 'incomplete', c.label);
    assertKept(r, before, c.label.startsWith('swap') ? 2 : 1); // the faulted swap was attempted and rolled back
    const row = rawRow(r);
    assert.equal(row.state, 'incomplete', c.label);
    assert.equal(row.error_note, 'store', c.label);
    assert.equal(row.error_code, c.code, c.label);
    assert.equal(row.fails, 1, c.label);
    // The outcome also says the failure is the store's, with its store code (the engine then stops the job as a store stop, not a call stop)
    if (c.code === 'too_large') assert.deepEqual((res as { outcome: unknown }).outcome, { kind: 'reject', code: 'internal', message: (res as { outcome: { message?: string } }).outcome.message, store: 'too_large' }, 'a full database is not retried in this session');
    finish(r);
  }
});

test('the database goes down mid-run: the run reports a plain failure (nothing persisted), the next run recovers and swaps the whole list', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  r.hooks.beforePage = k => { if (k === 2) { r.h.db.down = true; r.hooks.beforePage = undefined; } };
  const res = await runOnce(r);
  r.h.db.down = false;
  assert.ok(res.status === 'failed' && res.persisted !== true, 'the failure row could not be written; the engine will try');
  assert.equal(assetRows(r.h.db, OWNER, OWNER).length, 0, 'nothing swapped');
  assert.equal(rawRow(r).state, 'never');

  const res2 = await runOnce(r);
  assert.equal(res2.status, 'ok');
  assertRowsEqual(r, LIST);
  assert.equal(stageCountRaw(r.h.db, OWNER), 0, 'the leftover stage rows of the failed run are gone');
  finish(r);
});

test('page 1 expiresAt 3 s away: the run waits past it (+1 s) and reads page 1 again once', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE, cacheAgeMs: 3000 });
  let seen = 0;
  r.hooks.beforePage = k => { if (k === 1 && ++seen === 2) r.h.esi.cacheAgeMs = H; };
  const res = await runOnce(r);
  assert.equal(res.status, 'ok');
  const p1s = r.pageLog.filter(x => x.page === 1);
  assert.equal(p1s.length, 2, 'page 1 twice');
  assert.ok(p1s[1]!.at >= p1s[0]!.expiresAt! + 1000, 'the second read is past the first expiresAt');
  assert.ok(res.status === 'ok' && res.fetchedAt === p1s[1]!.at && res.expiresAt === p1s[1]!.expiresAt, 'the timers run from the second answer');
  assertRowsEqual(r, LIST);
  finish(r);
});

test('page 1 expiresAt always 3 s away: at most 2 restarts, then the run goes on with the page it has', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE, cacheAgeMs: 3000 });
  const res = await runOnce(r);
  assert.equal(res.status, 'ok');
  assert.equal(r.pageLog.filter(x => x.page === 1).length, 3, 'the first read and two restarts');
  assertRowsEqual(r, LIST);
  finish(r);
});

test('Pause (shouldAbort) turning on after page 1: aborted silently, stage cleared, the row and the old rows untouched', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  const before = await afterFirstSwap(r);
  const rowBefore = rawRow(r);
  r.hooks.beforePage = k => { if (k === 2) { r.st.paused = true; r.hooks.beforePage = undefined; } };
  const w0 = r.h.db.writes.length;
  const res = await runOnce(r);
  assert.deepEqual(res, { status: 'aborted' });
  assertKept(r, before);
  assert.deepEqual(rawRow(r), rowBefore, 'the persisted row is untouched (P1-D12)');
  assert.ok(!writeNames(r, w0).includes('assets.fail') && !writeNames(r, w0).includes('assets.swap'));
  finish(r);
});

test('Pause before the first call: aborted at once, no write at all', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  r.st.paused = true;
  const w0 = r.h.db.writes.length;
  assert.deepEqual(await runOnce(r), { status: 'aborted' });
  assert.deepEqual(writeNames(r, w0), []);
  assert.equal(r.h.esi.requests.length, 0);
  finish(r);
});

test('page 1 failures are the engine\'s: a 503 or a missing scope comes back as an outcome, nothing is written, the row is untouched', async () => {
  const cases: { fault: Parameters<Rig['h']['esi']['fault']>[1]; outcome: object }[] = [
    { fault: { status: 503 }, outcome: { kind: 'http', status: 503 } },
    { fault: { reject: 'not_permitted', message: 'character 7001 has not granted esi-assets.read_assets.v1; re-authorise it' }, outcome: { kind: 'reject', code: 'not_permitted' } },
    { fault: { reject: 'timeout' }, outcome: { kind: 'reject', code: 'timeout' } },
  ];
  for (const c of cases) {
    const r = await newRig({ assets: LIST, pageSize: PAGE });
    r.h.esi.fault({ path: /\/assets$/, page: 1 }, c.fault);
    const rowBefore = rawRow(r);
    const w0 = r.h.db.writes.length;
    const res = await runOnce(r);
    assert.equal(res.status, 'failed');
    assert.ok(res.status === 'failed' && res.persisted !== true, 'the engine classifies and persists page 1 failures');
    assert.deepEqual(Object.fromEntries(Object.entries((res as { outcome: object }).outcome).filter(([k]) => k in c.outcome)), c.outcome);
    assert.deepEqual(writeNames(r, w0), [], 'no write');
    assert.deepEqual(rawRow(r), rowBefore);
    finish(r);
  }
});

test('a malformed page (a row without item_id) never reaches the stage: page 2 -> incomplete, page 1 -> the engine', async () => {
  const bad = (k: number) => (page: number, body: unknown) => (page === k && Array.isArray(body) ? [{ ...(body[0] as object), item_id: undefined }, ...body.slice(1)] : body);
  {
    const r = await newRig({ assets: LIST, pageSize: PAGE });
    const before = await afterFirstSwap(r);
    r.hooks.tamper = bad(2);
    const res = await runOnce(r);
    assert.ok(res.status === 'failed' && res.persisted === true);
    assertKept(r, before);
    const row = rawRow(r);
    assert.equal(row.state, 'incomplete');
    assert.equal(row.error_note, 'page 2 of 3');
    assert.equal(row.error_code, 'internal');
    finish(r);
  }
  {
    const r = await newRig({ assets: LIST, pageSize: PAGE });
    r.hooks.tamper = bad(1);
    const res = await runOnce(r);
    assert.ok(res.status === 'failed' && res.persisted !== true && res.outcome.kind === 'reject');
    assert.equal(assetRows(r.h.db).length, 0);
    assert.equal(stageCountRaw(r.h.db, OWNER), 0);
    finish(r);
  }
});

test('a body that is not an array is a malformed page too', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  const before = await afterFirstSwap(r);
  r.hooks.tamper = (page, body) => (page === 3 ? { error: 'oops' } : body);
  const res = await runOnce(r);
  assert.equal(res.status, 'failed');
  assertKept(r, before);
  assert.equal(rawRow(r).error_note, 'page 3 of 3');
  finish(r);
});

// ---- one ESI generation per run, and the page count when every page came from the broker's cache

test('F8: a revalidation run that crosses an ESI generation (page 1 a 304 of G0, pages 2 and 3 fresh of G1 whose first row moved onto page 1): no swap, the old rows stay; the next run swaps the new list', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  assert.equal((await runOnce(r)).status, 'ok');
  const before = { hash: assetHash(r.h.db), row: rawRow(r) };
  const want = [...LIST];
  r.h.clock.jump(2 * H); // past the horizon: every cached page is a revalidation
  let g1 = false;
  // ESI moves to the next generation after page 1 was read: the first row goes, every later row moves up one place
  r.hooks.beforePage = k => { if (k === 2 && !g1) { g1 = true; r.h.esi.mutate(OWNER, a => { a.shift(); }); } };
  // the pages of the next generation carry its Expires, one cache time later
  r.hooks.reply = (_k, res) => (g1 && res.expiresAt !== null ? { ...res, expiresAt: res.expiresAt + H } : res);
  const res = await runOnce(r);
  const run = r.pageLog.slice(r.runFrom);
  assert.deepEqual(run.map(x => [x.page, x.fromCache]).sort(), [[1, true], [2, false], [3, false]], 'page 1 a 304 of G0, pages 2 and 3 fresh');
  assert.ok(res.status === 'failed' && res.persisted === true && res.state === 'incomplete', `not swapped: ${JSON.stringify(res)}`);
  assert.equal(rawRow(r).error_note, 'changed');
  assertKept(r, before);
  const check = r.events.filter(e => e.type === 'pages-check').at(-1);
  assert.ok(check?.type === 'pages-check' && check.expiresSpreadMs !== null && check.expiresSpreadMs >= H - MINUTE, `the spread is reported: ${JSON.stringify(check)}`);

  r.hooks.beforePage = undefined;
  r.hooks.reply = undefined;
  r.h.clock.jump(2 * H);
  const res2 = await runOnce(r);
  assert.ok(res2.status === 'ok' && res2.upToDate === false, JSON.stringify(res2));
  assertRowsEqual(r, want.slice(1));
  finish(r);
});

test('F8: the normal revalidation run (every page a 304 of one generation) is still unchanged, with an Expires spread under a minute', async () => {
  const r = await newRig({ assets: LIST, pageSize: PAGE });
  assert.equal((await runOnce(r)).status, 'ok');
  r.h.clock.jump(2 * H);
  const res = await runOnce(r);
  assert.ok(res.status === 'ok' && res.upToDate === true, JSON.stringify(res));
  assert.ok(r.pageLog.slice(r.runFrom).every(x => x.fromCache && !x.hit), 'every page a 304');
  const check = r.events.filter(e => e.type === 'pages-check').at(-1);
  assert.ok(check?.type === 'pages-check' && check.expiresSpreadMs !== null && check.expiresSpreadMs < MINUTE, JSON.stringify(check));
  assert.equal(r.events.filter(e => e.type === 'probe').length, 0, 'page 3 is short: no page-count probe');
  finish(r);
});

const PS = 20;
const full = (): EsiAssetRow[] => generate(2 * PS, 41) as EsiAssetRow[]; // two full pages

test('F8: the list grows into page N+1 while pages 1..N stay the same (each a 304 with the old X-Pages): the run reads page N+1 and swaps the longer list; the next run is unchanged', async () => {
  const list = full();
  const r = await newRig({ assets: list, pageSize: PS });
  assert.equal((await runOnce(r)).status, 'ok');
  assert.deepEqual(r.h.esi.requests.map(x => x.query?.page).sort(), [1, 2], 'fresh pages with X-Pages: no call past page 2');
  assert.equal(r.events.filter(e => e.type === 'probe').length, 0);

  const extra = newItem(555_000_020);
  r.h.esi.mutate(OWNER, a => { a.push({ ...extra }); }); // opens page 3; pages 1 and 2 keep their bodies and ETags
  r.h.clock.jump(2 * H);
  const req0 = r.h.esi.requests.length;
  const res = await runOnce(r);
  const asked = r.h.esi.requests.slice(req0).map(x => [x.query?.page, x.status]).sort((x, y) => Number(x[0]) - Number(y[0]));
  assert.deepEqual(asked, [[1, 304], [2, 304], [3, 200]], 'pages 1 and 2 revalidated, page 3 read once');
  assert.equal(r.pageLog.slice(r.runFrom).find(x => x.page === 1)!.pages, 2, 'the 304 keeps the X-Pages of its last 200');
  assert.ok(res.status === 'ok' && res.upToDate === false, `the growth is a swap, not unchanged: ${JSON.stringify(res)}`);
  assertRowsEqual(r, [...list, extra]);
  assert.equal(rawRow(r).pages, 3);
  assert.equal(rawRow(r).state, 'ok');
  const probes = r.events.filter(e => e.type === 'probe').map(e => (e.type === 'probe' ? [e.page, e.status, e.rows] : []));
  assert.deepEqual(probes, [[3, 200, 1]], 'one probe call, its status and rows');
  assert.ok(r.events.some(e => e.type === 'page' && e.k === 3 && e.n === 3), 'page 3 reported as read');

  r.h.clock.jump(2 * H); // every page a 304 again; page 2 is full, so page 3 is read again (a 304, short): the list ends there
  const res2 = await runOnce(r);
  assert.ok(res2.status === 'ok' && res2.upToDate === true, JSON.stringify(res2));
  assert.equal(r.h.db.writes.filter(w => w.name === 'assets.swap').length, 2, 'no swap for the same list');

  // page 2 changes in place: page 1 stays a 304 with X-Pages 2 for good, page 2 is fresh with the live 3. Not "changed": the run reads to page 3.
  r.h.esi.mutate(OWNER, a => { a[PS]!.quantity += 1; });
  r.h.clock.jump(2 * H);
  const res3 = await runOnce(r);
  const run3 = r.pageLog.slice(r.runFrom).map(x => [x.page, x.fromCache, x.pages]).sort((x, y) => Number(x[0]) - Number(y[0]));
  assert.deepEqual(run3, [[1, true, 2], [2, false, 3], [3, true, 3]], 'a stale count on page 1, the live one on page 2');
  assert.ok(res3.status === 'ok' && res3.upToDate === false, `swapped, not "changed": ${JSON.stringify(res3)}`);
  assertRowsEqual(r, [...list, extra]);
  assert.equal(rawRow(r).pages, 3);
  finish(r);
});

test('F8: every page a 304 and the last one full: the page after it answers 404 or an empty list, the run is unchanged', async () => {
  for (const answer of ['404', 'empty'] as const) {
    const r = await newRig({ assets: full(), pageSize: PS });
    assert.equal((await runOnce(r)).status, 'ok');
    if (answer === 'empty') r.hooks.reply = (k, res) => (k === 3 && res.status === 404 ? { ...res, status: 200, body: [], pages: 2 } : res);
    r.h.clock.jump(2 * H);
    const res = await runOnce(r);
    assert.ok(res.status === 'ok' && res.upToDate === true, `${answer}: ${JSON.stringify(res)}`);
    const probes = r.events.filter(e => e.type === 'probe').map(e => (e.type === 'probe' ? [e.page, e.status, e.rows] : []));
    assert.deepEqual(probes, [[3, answer === '404' ? 404 : 200, answer === '404' ? null : 0]], answer);
    assert.equal(rawRow(r).pages, 2, answer);
    finish(r);
  }
});

// ---- a list that loses pages, the Expires bound, the probe's cost, the page size, workers past a stale count

/** The fake's two models of the broker (fakes/esi.ts): its defaults, and the broker's own answers. */
const MODELS: readonly (readonly [string, FakeEsiOptions])[] = [['fake defaults', {}], ['broker model', BROKER_MODEL]];
const outcomeOf = (r: Rig, x: RunResult): string => (x.status === 'ok' ? (x.upToDate ? 'unchanged' : 'swap') : `${x.status} ${rawRow(r).error_note}`);
const probesOf = (r: Rig, from = 0): number[][] => r.events.slice(from).flatMap(e => (e.type === 'probe' ? [[e.page, e.status ?? 0, e.rows ?? -1]] : []));

test('F9 I1: the list loses its full tail page while pages 1..N-1 stay the same: one 404 after a full page fails, the run after it swaps the shorter list, 12 runs later it is still unchanged', async () => {
  for (const [model, esi] of MODELS) {
    const list = generate(2 * PS + 5, 43) as EsiAssetRow[];
    const r = await newRig({ assets: list, pageSize: PS, esi });
    assert.equal((await runOnce(r)).status, 'ok');
    const before = { hash: assetHash(r.h.db), row: rawRow(r) };
    r.h.esi.mutate(OWNER, a => { a.splice(2 * PS); });
    r.h.clock.jump(2 * H);
    const res = await runOnce(r);
    // page 1 a 304 with the stale X-Pages 3, page 2 a full 304, page 3 404: one 404 after a full page may be a passing fault on a page that exists
    assert.ok(res.status === 'failed' && res.state === 'incomplete', `${model}: ${JSON.stringify(res)}`);
    assert.deepEqual([rawRow(r).error_note, rawRow(r).error_code], ['page 3 of 3', '404'], model);
    assertKept(r, before);
    const outcomes: string[] = [];
    for (let i = 0; i < 12; i++) {
      r.h.clock.jump(2 * H);
      outcomes.push(outcomeOf(r, await runOnce(r)));
    }
    assert.deepEqual(outcomes, ['swap', ...Array<string>(11).fill('unchanged')], `${model}: the same 404 twice is the end of the list`);
    assertRowsEqual(r, list.slice(0, 2 * PS));
    assert.deepEqual([rawRow(r).state, rawRow(r).pages, rawRow(r).fails], ['ok', 2, 0], model);
    assert.ok(r.pageLog.slice(r.runFrom).some(x => x.page === 3 && x.status === 404), `${model}: page 1 still names 3 pages`);
    assert.deepEqual(probesOf(r), [], `${model}: the 404 ends the list, no probe past it`);
    assert.equal(r.guard.recorded, 2,`${model}: page 3 past the stored count is no error once the snapshot ends at page 2 (M1)`);
    finish(r);
  }
});

test('F9 I1: the list loses rows so that page N-1 turns short: the fresh page N-1 names the smaller count and the run swaps at once; later runs end at the 404 after the short page', async () => {
  for (const [model, esi] of MODELS) {
    const list = generate(2 * PS + 5, 44) as EsiAssetRow[];
    const r = await newRig({ assets: list, pageSize: PS, esi });
    assert.equal((await runOnce(r)).status, 'ok');
    r.h.esi.mutate(OWNER, a => { a.splice(2 * PS - 1); }); // 39 rows: page 2 short, page 3 gone
    r.h.clock.jump(2 * H);
    const res = await runOnce(r);
    const run = r.pageLog.slice(r.runFrom).map(x => [x.page, x.status, x.fromCache, x.pages]).sort((x, y) => Number(x[0]) - Number(y[0]));
    assert.deepEqual(run, [[1, 200, true, 3], [2, 200, false, 2], [3, 404, false, 2]], `${model}: page 1 stale, page 2 fresh with the live count`);
    assert.ok(res.status === 'ok' && res.upToDate === false, `${model}: swapped, not "changed": ${JSON.stringify(res)}`);
    assertRowsEqual(r, list.slice(0, 2 * PS - 1));
    assert.equal(rawRow(r).pages, 2);
    const fails0 = r.guard.recorded;
    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++) {
      r.h.clock.jump(2 * H);
      outcomes.push(outcomeOf(r, await runOnce(r)));
      const again = r.pageLog.slice(r.runFrom).map(x => [x.page, x.status, x.fromCache]).sort((x, y) => Number(x[0]) - Number(y[0]));
      assert.deepEqual(again, [[1, 200, true], [2, 200, true], [3, 404, false]], `${model}: every page from the cache, page 3 404`);
    }
    assert.deepEqual(outcomes, ['unchanged', 'unchanged', 'unchanged'], model);
    assert.equal(r.guard.recorded, fails0,`${model}: a page past the stored count answering 404 is no error`);
    finish(r);
  }
});

test('F9 I1: a 404 on a middle page while a later page has rows, or one 404 on the last of full pages, never shrinks the list', async () => {
  {
    const r = await newRig({ assets: generate(2 * PS + 5, 45) as EsiAssetRow[], pageSize: PS });
    assert.equal((await runOnce(r)).status, 'ok');
    const before = { hash: assetHash(r.h.db), row: rawRow(r) };
    r.h.esi.fault({ path: /\/assets$/, page: 2, times: 1 }, { status: 404 });
    r.h.clock.jump(2 * H);
    const res = await runOnce(r);
    assert.ok(res.status === 'failed' && res.state === 'incomplete', JSON.stringify(res));
    assert.deepEqual([rawRow(r).error_note, rawRow(r).error_code], ['page 2 of 3', '404']);
    assertKept(r, before);
    r.h.clock.jump(2 * H);
    assert.equal(outcomeOf(r, await runOnce(r)), 'unchanged');
    finish(r);
  }
  {
    const list = generate(2 * PS, 46) as EsiAssetRow[];
    const r = await newRig({ assets: list, pageSize: PS });
    assert.equal((await runOnce(r)).status, 'ok');
    const before = { hash: assetHash(r.h.db), row: rawRow(r) };
    r.h.esi.fault({ path: /\/assets$/, page: 2, times: 1 }, { status: 404 });
    r.h.clock.jump(2 * H);
    const res = await runOnce(r);
    assert.ok(res.status === 'failed' && res.state === 'incomplete', `page 1 is full and the snapshot holds page 2: ${JSON.stringify(res)}`);
    assert.deepEqual([rawRow(r).error_note, rawRow(r).error_code], ['page 2 of 2', '404']);
    assertKept(r, before);
    r.h.clock.jump(2 * H);
    assert.equal(outcomeOf(r, await runOnce(r)), 'unchanged');
    assertRowsEqual(r, list);
    finish(r);
  }
});

test('F9 I2: Expires stamped per answer (the fake\'s default): 100 pages, the last one changes between runs, every run swaps; a crossing of generations still ends `changed`', async () => {
  const list = generate(100 * PS, 47) as EsiAssetRow[];
  const r = await newRig({ assets: list, pageSize: PS });
  assert.equal((await runOnce(r)).status, 'ok');
  for (let i = 0; i < 3; i++) {
    r.h.esi.mutate(OWNER, a => { a[a.length - 1]!.quantity += 1; }); // the fake shares the row objects with `list`
    r.h.clock.jump(2 * H);
    const res = await runOnce(r);
    const check = r.events.filter(e => e.type === 'pages-check').at(-1);
    assert.ok(check?.type === 'pages-check' && check.expiresSpreadMs !== null && check.expiresSpreadMs > MINUTE, `the spread is past 60 s: ${JSON.stringify(check)}`);
    assert.ok(res.status === 'ok' && res.upToDate === false, `run ${i}: ${JSON.stringify(res)} ${rawRow(r).error_note}`);
    assertRowsEqual(r, list);
  }
  r.h.clock.jump(2 * H);
  assert.equal(outcomeOf(r, await runOnce(r)), 'unchanged', 'the changes stop');

  const before = { hash: assetHash(r.h.db), row: rawRow(r) };
  let g1 = false;
  r.hooks.beforePage = k => { if (k === 50 && !g1) { g1 = true; r.h.esi.mutate(OWNER, a => { a.shift(); }); } };
  r.hooks.reply = (_k, res) => (g1 && res.expiresAt !== null ? { ...res, expiresAt: res.expiresAt + H } : res);
  r.h.clock.jump(2 * H);
  const res = await runOnce(r);
  assert.ok(res.status === 'failed' && res.state === 'incomplete', JSON.stringify(res));
  assert.equal(rawRow(r).error_note, 'changed');
  assertKept(r, before, 4);
  finish(r);
});

test('F9 M1: the count probe\'s 404 is no error for the own guard; inside the cache window the stored snapshot read again from the cache is not probed again', async () => {
  const r = await newRig({ assets: full(), pageSize: PS });
  assert.equal((await runOnce(r)).status, 'ok');
  r.h.clock.jump(2 * H);
  let ev0 = r.events.length;
  assert.equal(outcomeOf(r, await runOnce(r)), 'unchanged');
  assert.deepEqual(probesOf(r, ev0), [[3, 404, -1]], 'every page a 304, page 2 full: page 3 is probed');
  assert.equal(r.guard.recorded, 0,'the probe\'s 404 is an answer about the list');

  r.h.clock.jump(10 * MINUTE); // Sync now inside the cache window: pages 1 and 2 are cache hits of the run before
  ev0 = r.events.length;
  const req0 = r.h.esi.requests.length;
  assert.equal(outcomeOf(r, await runOnce(r, true)), 'unchanged');
  assert.deepEqual(probesOf(r, ev0), [], 'that generation was probed already');
  assert.deepEqual(r.h.esi.requests.slice(req0).map(x => x.query?.page), [], 'no call reached ESI');
  assert.ok(r.pageLog.slice(r.runFrom).every(x => x.hit), 'both pages cache hits');
  finish(r);
});

test('F9 M2: one full page of the run\'s page size grows into page 2 (page 1 a 304 with X-Pages 1): read and swapped; then 2 -> 1 shrinks both ways', async () => {
  for (const [model, esi] of MODELS) {
    const list = generate(PS, 48) as EsiAssetRow[];
    const r = await newRig({ assets: list, pageSize: PS, esi });
    assert.equal((await runOnce(r)).status, 'ok');
    const extra = newItem(555_000_048);
    r.h.esi.mutate(OWNER, a => { a.push({ ...extra }); });
    r.h.clock.jump(2 * H);
    let ev0 = r.events.length;
    assert.equal(outcomeOf(r, await runOnce(r)), 'swap', `${model}: 1 -> 2`);
    assert.deepEqual(probesOf(r, ev0), [[2, 200, 1]], model);
    assertRowsEqual(r, [...list, extra]);
    r.h.clock.jump(2 * H);
    assert.equal(outcomeOf(r, await runOnce(r)), 'unchanged', `${model}: the probe reads page 2 again (a 304, short)`);
    // 2 -> 1 while page 1 still names 1 page: the probe's 404 ends the list at once
    r.h.esi.mutate(OWNER, a => { a.pop(); });
    r.h.clock.jump(2 * H);
    ev0 = r.events.length;
    assert.equal(outcomeOf(r, await runOnce(r)), 'swap', `${model}: 2 -> 1 through the probe`);
    assert.deepEqual(probesOf(r, ev0), [[2, 404, -1]], model);
    assertRowsEqual(r, list);
    assert.equal(rawRow(r).pages, 1);
    finish(r);
  }
  for (const [model, esi] of MODELS) {
    // 2 -> 1 while page 1 names 2 pages: a full page 1, then page 2 404 twice
    const list = generate(PS + 1, 49) as EsiAssetRow[];
    const r = await newRig({ assets: list, pageSize: PS, esi });
    assert.equal((await runOnce(r)).status, 'ok');
    r.h.esi.mutate(OWNER, a => { a.pop(); });
    const outcomes: string[] = [];
    for (let i = 0; i < 4; i++) {
      r.h.clock.jump(2 * H);
      outcomes.push(outcomeOf(r, await runOnce(r)));
    }
    assert.deepEqual(outcomes, ['failed page 2 of 2', 'swap', 'unchanged', 'unchanged'], model);
    assertRowsEqual(r, list.slice(0, PS));
    finish(r);
  }
});

test('F9 M3: page 1 a 304 with X-Pages 2, page 2 fresh with X-Pages 40: the pages past the stale count are read 3 at a time', async () => {
  const list = full();
  const r = await newRig({ assets: list, pageSize: PS });
  assert.equal((await runOnce(r)).status, 'ok');
  const more = Array.from({ length: 38 * PS }, (_, i) => newItem(600_000_000 + i));
  r.h.esi.mutate(OWNER, a => { a[PS]!.quantity += 1; a.push(...more.map(x => ({ ...x }))); });
  r.h.clock.jump(2 * H);
  r.flight.max = 0;
  const res = await runOnce(r);
  assert.ok(res.status === 'ok' && res.upToDate === false, JSON.stringify(res));
  assert.equal(rawRow(r).pages, 40);
  assertRowsEqual(r, [...list, ...more]);
  assert.equal(r.flight.max, 3, 'growTo() starts workers up to the gate');
  finish(r);
});
