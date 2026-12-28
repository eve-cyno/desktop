// The station-book runner for watched NPC stations.
//
// One job of kind `station_book`, subject 0. Every character has a row (the engine's per-character rows); only the row of the FIRST enabled character does the reads
// (`characters.list()` order), the others end at once. It is made due after every orders sync (personal and corporation, `queueStationBooks`) and after a station is
// added (the Stations dialog nudges the engine, Engine.nudge). It runs only while the outbid marks are on (meta `outbid_on`) and a station is watched; otherwise it sends nothing.
//
// A cycle reads the public region book, one request per distinct (region, type) a listed character (one the host lists now, not one turned off whose rows
// wait for the removal guard) has an open order for at a watched station of that region, so two stations of
// one region, two characters and a corporation share the reads. The reads are sequential (never two in flight), every page, the first page sent WITHOUT `page`; the
// broker adds the fixed `order_type=all` and sends no token. Books are read oldest first. A book is written only once all its pages came: one (region, type) is one
// write, and a book that did not finish keeps its rows and their age.
//
// Stops: the first non-2xx answer other than a per-type 404 ends the cycle (the error budget and the 4 in flight are per plugin, a pause would stop asset and order
// syncs too). `bad_params` is a host without the broker change: the cycle stops, meta `station_book_stop` says so for the view (marks show `–`), and the engine,
// which stops a job for the session on `bad_params`, sends no further request.
//
// Structures: a watched structure of kind `structure` is read with `GET /markets/structures/{id}`, one read set per structure whatever the number of
// types, every page, the first page sent WITHOUT `page`. The reader is an enabled character that holds the optional group `structure markets`: the characters with an open
// order at the structure first, then the others, in `characters.list()` order. A character without the scope (the host answers `not_permitted` with no request, also a plugin
// that declined it) is skipped; a 403 (no docking or market access) blocks that (structure, character) pair for 6 h (the same window as `no_role`), kept in
// meta so a restart keeps it. A cycle sends at most ONE 403 per structure (it ends that structure's tries; the other characters follow in a later cycle), so 10
// blocked structures cost at most 10 403s, and nothing once their pairs are blocked. A structure that no enabled character can read (every one without the scope, or blocked)
// loses its `station_book` rows and gets meta `structure_status:<id>` (`no_access` after a refusal or a lost book, else `no_scope`); its `watch_station` row stays. An unfinished book (a page lost after page 1) keeps its rows and age.
// A 403 on a later page blocks that pair as on page 1; the unfinished book keeps its rows and age, and the cycle goes on.
// A character that holds the group but whose token needs the user is not a missing group: the book, its age and the status stay (a stale `no_scope` goes). A 404 on
// page 1 (ESI does not know the structure, it was destroyed or unanchored) clears its rows with `no_access`, so an old book does not keep its age for ever, and
// holds it for GONE_MS (24 h, the wait for a lookup 404) in meta `structure_gone:<id>`: no cycle asks it before then, so a destroyed structure costs one 404 a
// day in the broker's error budget (30 in 60 s), not one per cycle. Its removal (the Stations dialog has no Try again: remove and add asks at once), Delete my own
// data and the tidy pass (unwatched, or the wait is over) drop the key.
//
// Pacing: the broker pauses the whole plugin for 60 s when its structure 403s reach StructureDenyBudget (20) within ErrorWindow (60 s),
// one window shared with the name lookups. Every structure-market request (every page) first asks the session's window (StructureSession.market:
// MARKET_DENY_PER_WINDOW = 20 - 1 - 5 = 14 in any rolling 60 s), and every 403 is recorded there (a 200 is not). A full window ends the structure part of the cycle;
// the cycle still tidies and ends `ok`, due again when the window has room (`nextAt`). The window is seeded once per session from the block rows whose 403 is still
// inside the broker's window, because the broker's window outlives a plugin restart.
// Own orders, the station-only rows, the newer-than-book dash and the engine nudge after an add are the station rules, unchanged.
//
// Marks need an exact "best among the others": the best sell and buy are taken among orders at the watched station that are NOT the user's own. Own orders are known
// by id (every open row of `market_order`, personal and corporation), read again just before each book's write. An order of another character's sync that lands mid-cycle
// is then known for every book written after it; for a book written before it, the sync's nudge (queueStationBooks) hit this running job, and the engine keeps such a
// nudge (Entry.dueAgain) and makes the job due now once this cycle's outcome is recorded: one more cycle, so no mark is left from an earlier own-id set. That holds
// for a complete and a malformed cycle; a cycle stopped by a failed call runs again at its retry time instead (no stop for the session: the retry is that cycle). No row time can tell a landing: an orders row's last_ok_at is when its response came, before its write.
// An own order placed after the last orders sync is not known by id yet and could tie with itself; the runner starts right after each orders sync, so the window is small. Only orders located AT the watched station count: a buy order elsewhere in the region
// whose range covers the station is in the region's book but is not at the station, so it never changes `best_buy` there.
import type { Outcome } from '../logic/backoff.js';
import { HUB_STATION_IDS } from '../logic/hubtable.js';
import type { SqlValue } from '../ports.js';
import { NO_ROLE_MS } from '../logic/backoff.js';
import { DENY_WINDOW_MS, GONE_MS, type LookupWindow } from '../logic/structures.js';
import {
  STATION_JOB_KIND, STATION_STOP_KEY, STRUCTURE_BLOCK_PREFIX, STRUCTURE_GONE_PREFIX, STRUCTURE_STATUS_PREFIX, outbidOn, statusText, structureBlockQuery, structureBlocks,
  structureGone, type StructureStatus,
} from '../store/stations.js';
import { getPatiently } from './market-run.js';
import type { RunContext, RunResult, Runner } from './runners.js';

interface BookOrder { orderId: number; locationId: number; isBuy: boolean; price: number; volume: number; typeId: number }

function bookOrderOf(r: Record<string, unknown>): BookOrder | null {
  const id = r.order_id, loc = r.location_id, price = r.price, vol = r.volume_remain;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || typeof loc !== 'number' || !Number.isSafeInteger(loc)
    || typeof price !== 'number' || !Number.isFinite(price) || typeof vol !== 'number' || !Number.isSafeInteger(vol) || typeof r.is_buy_order !== 'boolean') return null;
  return { orderId: id, locationId: loc, isBuy: r.is_buy_order, price, volume: vol, typeId: typeof r.type_id === 'number' ? r.type_id : 0 };
}

interface Pair { region: number; typeId: number; oldest: number }

/**
 * Only the open orders of the characters the host lists now drive a read (the `listed` rule of store/queries-business.ts, over the JSON array `?1`). A character
 * turned off for the plugin keeps its rows until the removal guard deletes them (sync/characters.ts), and its orders are hidden at once: they cost no request either.
 */
const LISTED_ORDER = 'o.owner_char_id IN (SELECT value FROM json_each(?1))';
const listedParam = (ctx: RunContext): SqlValue[] => [JSON.stringify([...ctx.characters])];

const PAIRS_SQL = `SELECT w.region_id, o.type_id, COALESCE((SELECT MIN(b.fetched_at) FROM station_book b JOIN watch_station w2 ON w2.location_id = b.location_id
 WHERE w2.region_id = w.region_id AND b.type_id = o.type_id), 0)
 FROM market_order o JOIN watch_station w ON w.location_id = o.location_id
 WHERE o.state = 'open' AND w.kind = 'station' AND ${LISTED_ORDER} GROUP BY w.region_id, o.type_id`;

/** The distinct (region, type) pairs to read, oldest book first (never read first), then by region and type so the order is fixed. */
async function pairsOf(ctx: RunContext): Promise<Pair[]> {
  const r = await ctx.store.all({ name: 'stationbook.pairs', sql: PAIRS_SQL, params: listedParam(ctx), keyset: ['region_id', 'type_id'] });
  return r.rows.map(x => ({ region: Number(x[0]), typeId: Number(x[1]), oldest: Number(x[2]) })).sort((a, b) => a.oldest - b.oldest || a.region - b.region || a.typeId - b.typeId);
}

async function ownOrderIds(ctx: RunContext): Promise<Set<number>> {
  const r = await ctx.store.all({ name: 'stationbook.own', sql: "SELECT DISTINCT order_id FROM market_order WHERE state = 'open'", params: [], keyset: ['order_id'] });
  return new Set(r.rows.map(x => Number(x[0])));
}

async function stationsOf(ctx: RunContext): Promise<Map<number, number[]>> {
  const r = await ctx.store.all({ name: 'stationbook.stations', sql: "SELECT region_id, location_id FROM watch_station WHERE kind = 'station'", params: [], keyset: ['location_id'] });
  const byRegion = new Map<number, number[]>();
  for (const x of r.rows) {
    const loc = Number(x[1]);
    if (HUB_STATION_IDS.has(loc)) continue; // a hub is the hub table's, never a watched station (the add refuses it; an old row is skipped)
    const k = Number(x[0]);
    byRegion.set(k, [...(byRegion.get(k) ?? []), loc]);
  }
  return byRegion;
}

// No `nextDueAt`: the engine's own default for a kind without a timer (one source); the job runs again at the next nudge.
const idle = (ctx: RunContext): RunResult => ({ status: 'ok', fetchedAt: ctx.clock.now() });
const stopMeta = (value: string | null) => value === null
  ? { sql: `DELETE FROM meta WHERE key = '${STATION_STOP_KEY}'`, params: [] as SqlValue[] }
  : { sql: `INSERT OR REPLACE INTO meta (key, value) VALUES ('${STATION_STOP_KEY}', ?1)`, params: [value] as SqlValue[] };

/** What one station's rows say, from the orders of its region book: the best sell and buy among the others, and the volumes among the others. */
export function stationRow(orders: readonly BookOrder[], station: number, own: ReadonlySet<number>): { bestSell: number | null; bestBuy: number | null; sellVolume: number; buyVolume: number } {
  let bestSell: number | null = null, bestBuy: number | null = null, sellVolume = 0, buyVolume = 0;
  for (const o of orders) {
    if (o.locationId !== station || own.has(o.orderId)) continue;
    if (o.isBuy) { buyVolume += o.volume; if (bestBuy === null || o.price > bestBuy) bestBuy = o.price; }
    else { sellVolume += o.volume; if (bestSell === null || o.price < bestSell) bestSell = o.price; }
  }
  return { bestSell, bestBuy, sellVolume, buyVolume };
}

/** The watched structures that have an open order of a listed character (nothing to read otherwise), oldest book first, then by id. */
async function structuresOf(ctx: RunContext): Promise<number[]> {
  const r = await ctx.store.all({
    name: 'stationbook.structures',
    sql: `SELECT w.location_id, COALESCE((SELECT MIN(b.fetched_at) FROM station_book b WHERE b.location_id = w.location_id), 0) FROM watch_station w
 WHERE w.kind = 'structure' AND EXISTS (SELECT 1 FROM market_order o WHERE o.location_id = w.location_id AND o.state = 'open' AND ${LISTED_ORDER})`,
    params: listedParam(ctx), keyset: ['location_id'],
  });
  return r.rows.map(x => ({ id: Number(x[0]), oldest: Number(x[1]) })).sort((a, b) => a.oldest - b.oldest || a.id - b.id).map(x => x.id);
}

/** The characters to try for a structure: those with an open order there first (they dock there), then the others, each group in the host's order. */
async function readersOf(ctx: RunContext, structure: number): Promise<number[]> {
  const r = await ctx.store.all({ name: 'stationbook.structureOwners', sql: "SELECT DISTINCT owner_char_id FROM market_order WHERE location_id = ?1 AND state = 'open'", params: [structure], keyset: ['owner_char_id'] });
  const has = new Set(r.rows.map(x => Number(x[0])));
  return [...ctx.characters.filter(c => has.has(c)), ...ctx.characters.filter(c => !has.has(c))];
}

const metaSet = (key: string, value: string | null) => value === null
  ? { sql: 'DELETE FROM meta WHERE key = ?1', params: [key] as SqlValue[] }
  : { sql: 'INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)', params: [key, value] as SqlValue[] };
const statusKey = (structure: number): string => `${STRUCTURE_STATUS_PREFIX}${structure}`;

/** A 403 (no docking access) and a 404 (unknown structure) are this structure's answer, not a failure of the plugin: they stay out of the error guard (as contract items). */
const ANSWERS = { assetPage: false, answers: [403, 404] as readonly number[] };
/** A refusal that asked nothing, not a stop: the character does not hold `structure markets` (also a plugin that declined it). */
const lacksScope = (o: Outcome): boolean => o.kind === 'reject' && o.code === 'not_permitted';
/** A refusal that asked nothing, not a stop: the character holds the group, but its token needs the user (re-authorization). */
const needsReauth = (o: Outcome): boolean => o.kind === 'reject' && o.code === 'unavailable' && /re-authorization needed/.test(o.message ?? '');
const is403 = (o: Outcome): boolean => o.kind === 'http' && o.status === 403;

/** How one structure ended: `again` when a 403 (page 1 or a later page) left characters of it untried; `full` when the deny window had no room for its next request. */
type StructureEnd = { again: boolean; full: boolean };
const NEXT: StructureEnd = { again: false, full: false };
const FULL: StructureEnd = { again: false, full: true };

/**
 * The session's structure-market deny window, seeded on its first use in the session (before any request of it): a block row is written at its 403 with the
 * value 403 time + NO_ROLE_MS (a 403 on any page), so the rows whose 403 lies inside the last DENY_WINDOW_MS are recorded. Accepted undercount: a 403 whose block
 * row is gone (the structure was removed, or a removed character's block was tidied) is not seen after a restart.
 */
async function marketWindow(ctx: RunContext): Promise<LookupWindow> {
  const m = ctx.structures.market;
  m.seeded ??= (async () => {
    const now = ctx.clock.now();
    const at = (await ctx.store.all(structureBlockQuery)).rows.map(r => Number(r[1]) - NO_ROLE_MS)
      .filter(t => Number.isFinite(t) && t > now - DENY_WINDOW_MS && t <= now).sort((a, b) => a - b);
    for (const t of at) m.window.record(t);
  })().catch((e: unknown) => { m.seeded = null; throw e; }); // a failed read seeds nothing: the next run tries again
  await m.seeded;
  return m.window;
}

/** One structure. Returns a result to end the cycle with, or how it ended (StructureEnd). `gone`: the 24 h waits after a 404 (structureGone). */
async function readStructure(ctx: RunContext, structure: number, blocks: Map<string, number>, gone: Map<number, number>, window: LookupWindow): Promise<RunResult | StructureEnd> {
  if ((gone.get(structure) ?? 0) > ctx.clock.now()) return NEXT; // ESI did not know it; its rows and `no_access` were written with the wait
  const path = `/markets/structures/${structure}`;
  const cands = await readersOf(ctx, structure);
  let reader: number | null = null;
  let first: Awaited<ReturnType<typeof getPatiently>> | null = null;
  let refused = 0, reauth = 0, got403 = false, untried = false;
  for (const c of cands) {
    if ((blocks.get(`${structure}:${c}`) ?? 0) > ctx.clock.now()) { refused++; continue; }
    if (got403) { untried = true; break; }
    if (ctx.shouldAbort()) return { status: 'aborted' };
    await ctx.waitForCalls();
    if (!window.canAsk(ctx.clock.now())) return FULL; // this request could be a 403: it waits for room
    const r = await getPatiently(ctx, { characterId: c, path }, ANSWERS); // the first page goes without `page`
    if (r.outcome.kind === 'ok') { reader = c; first = r; break; }
    if (is403(r.outcome)) {
      const now = ctx.clock.now();
      window.record(now);
      refused++; got403 = true;
      blocks.set(`${structure}:${c}`, now + NO_ROLE_MS);
      await ctx.store.write('stationbook.block', [metaSet(`${STRUCTURE_BLOCK_PREFIX}${structure}:${c}`, String(now + NO_ROLE_MS))]);
      continue;
    }
    if (r.outcome.kind === 'http' && r.outcome.status === 404) {
      // ESI does not know the structure (destroyed or unanchored): any character gets the same answer. Its old book goes, so it does not keep its age for ever,
      // and it waits GONE_MS before any cycle asks it again (each 404 counts in the broker's error budget).
      await ctx.store.write('stationbook.gone', [
        { sql: 'DELETE FROM station_book WHERE location_id = ?1', params: [structure] },
        metaSet(statusKey(structure), statusText({ kind: 'no_access' })),
        metaSet(`${STRUCTURE_GONE_PREFIX}${structure}`, String(ctx.clock.now() + GONE_MS)),
      ]);
      return NEXT;
    }
    if (needsReauth(r.outcome)) { reauth++; continue; }
    if (lacksScope(r.outcome)) continue;
    return stopped(ctx, r.outcome);
  }
  if (reader === null || first === null) {
    if (untried) return { again: true, full: false };
    if (reauth > 0) {
      // A character that holds the group may read it once the user signs it in again: the book and its age stay, and a `no_scope` would be wrong.
      await ctx.store.write('stationbook.reauth', [{ sql: "DELETE FROM meta WHERE key = ?1 AND value = 'no_scope'", params: [statusKey(structure)] }]);
      return NEXT;
    }
    // No enabled character can read it: its rows go, the watch row stays, and the dialog and the marks say why. A structure that was read before (it held a book) or that a
    // character was refused at has lost its access (`No market access at this structure.`); one never read, with nobody holding the group, needs the group.
    const held = await ctx.store.all({ name: 'stationbook.held', sql: 'SELECT DISTINCT location_id FROM station_book WHERE location_id = ?1', params: [structure], keyset: ['location_id'] });
    const why: StructureStatus = refused > 0 || held.rows.length > 0 ? { kind: 'no_access' } : { kind: 'no_scope' };
    await ctx.store.write('stationbook.noreader', [
      { sql: 'DELETE FROM station_book WHERE location_id = ?1', params: [structure] },
      metaSet(statusKey(structure), statusText(why)),
    ]);
    return NEXT;
  }
  const orders: BookOrder[] = [];
  let asOfMs: number | null = null;
  let total = 1;
  await ctx.store.write('stationbook.on', [metaSet(statusKey(structure), statusText({ kind: 'on', characterId: reader }))]);
  for (let page = 1; page <= total; page++) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    let r = first;
    if (page > 1) {
      await ctx.waitForCalls();
      if (!window.canAsk(ctx.clock.now())) return FULL; // unfinished: the old rows and their age stay
      r = await getPatiently(ctx, { characterId: reader, path, query: { page } }, ANSWERS);
      if (r.outcome.kind === 'http' && r.outcome.status === 404) return NEXT; // a page was lost since page 1 named the count: unfinished, the old rows and their age stay
      if (is403(r.outcome)) {
        // Refused after page 1 (the access went mid-read): the pair is blocked as after a page-1 403, and the 403 counts in the broker's window. The book is
        // unfinished, so its old rows and age stay. The cycle goes on; a character of the structure not blocked yet reads it in a later cycle.
        const now = ctx.clock.now();
        window.record(now);
        blocks.set(`${structure}:${reader}`, now + NO_ROLE_MS);
        await ctx.store.write('stationbook.block', [metaSet(`${STRUCTURE_BLOCK_PREFIX}${structure}:${reader}`, String(now + NO_ROLE_MS))]);
        const left = cands.slice(cands.indexOf(reader) + 1).some(c => (blocks.get(`${structure}:${c}`) ?? 0) <= now);
        return left ? { again: true, full: false } : NEXT;
      }
    }
    if (r.outcome.kind !== 'ok') return stopped(ctx, r.outcome);
    if (!Array.isArray(r.body)) return malformedStop(ctx);
    for (const x of r.body) {
      const o = typeof x === 'object' && x !== null ? bookOrderOf(x as Record<string, unknown>) : null;
      if (o === null) return malformedStop(ctx);
      orders.push(o);
    }
    if (page === 1) total = Math.max(1, r.meta?.pages ?? 1);
    const lm = r.meta?.lastModified ?? null;
    if (lm !== null && (asOfMs === null || lm < asOfMs)) asOfMs = lm;
  }
  if (ctx.shouldAbort()) return { status: 'aborted' };
  const fetchedAt = Math.floor(ctx.clock.now() / 1000);
  const asOf = asOfMs === null ? fetchedAt : Math.floor(asOfMs / 1000);
  const own = await ownOrderIds(ctx);
  const types = await ctx.store.all({ name: 'stationbook.structureTypes', sql: "SELECT DISTINCT type_id FROM market_order WHERE location_id = ?1 AND state = 'open'", params: [structure], keyset: ['type_id'] });
  await ctx.store.write('stationbook.structureBook', [
    { sql: 'DELETE FROM station_book WHERE location_id = ?1', params: [structure] },
    ...types.rows.map(t => {
      const type = Number(t[0]);
      const s = stationRow(orders.filter(o => o.typeId === type), structure, own);
      return {
        sql: 'INSERT OR REPLACE INTO station_book (location_id, type_id, best_sell, best_buy, sell_volume, buy_volume, as_of, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
        params: [structure, type, s.bestSell, s.bestBuy, s.sellVolume, s.buyVolume, asOf, fetchedAt] as SqlValue[],
      };
    }),
    metaSet(statusKey(structure), null),
  ]);
  return NEXT;
}

/**
 * The block and status rows of a structure that is not watched, and a block whose window is over or whose character was removed, are removed. A character is
 * removed once its rows are gone (the host's per-owner delete or the removal guard took its `sync_state` rows, the ownerLive rule of store/queries.ts); one the host only
 * stopped listing (turned off for the plugin) keeps its blocks until they end, so turning it on again before its rows are removed costs no 403. A 404 wait
 * goes with an unwatched structure and once it is over (the cycle that ended it has asked again).
 */
async function tidyStructureMeta(ctx: RunContext): Promise<void> {
  const r = await ctx.store.all({
    name: 'stationbook.structureMeta',
    sql: `SELECT key, value FROM meta WHERE key LIKE '${STRUCTURE_BLOCK_PREFIX}%' OR key LIKE '${STRUCTURE_STATUS_PREFIX}%' OR key LIKE '${STRUCTURE_GONE_PREFIX}%'`,
    params: [], keyset: ['key'],
  });
  if (r.rows.length === 0) return;
  const w = await ctx.store.all({ name: 'stationbook.structureIds', sql: "SELECT location_id FROM watch_station WHERE kind = 'structure'", params: [], keyset: ['location_id'] });
  const watched = new Set(w.rows.map(x => Number(x[0])));
  const o = await ctx.store.all({ name: 'stationbook.owners', sql: 'SELECT DISTINCT owner_char_id FROM sync_state', params: [], keyset: ['owner_char_id'] });
  const live = new Set(o.rows.map(x => Number(x[0])));
  const now = ctx.clock.now();
  const drop = r.rows.filter(x => {
    const key = String(x[0]);
    if (key.startsWith(STRUCTURE_STATUS_PREFIX)) return !watched.has(Number(key.slice(STRUCTURE_STATUS_PREFIX.length)));
    if (key.startsWith(STRUCTURE_GONE_PREFIX)) return !watched.has(Number(key.slice(STRUCTURE_GONE_PREFIX.length))) || !(Number(x[1]) > now);
    const [sid, cid] = key.slice(STRUCTURE_BLOCK_PREFIX.length).split(':').map(Number);
    return !watched.has(sid!) || !live.has(cid!) || !(Number(x[1]) > now);
  }).map(x => metaSet(String(x[0]), null));
  if (drop.length > 0) await ctx.store.write('stationbook.tidy', drop);
}

/** The book rows of every location that is not watched any more. */
const ORPHANS_SQL = 'DELETE FROM station_book WHERE location_id NOT IN (SELECT location_id FROM watch_station)';

/**
 * A station removed (the Stations dialog, Delete my own data) while a cycle reads it: the cycle still writes its book rows, and for a structure its status,
 * block and 404-wait meta, after the removal. The end of a complete cycle drops them, and so does a run that is idle (marks off, or nothing watched), here. A cycle that
 * stopped (`stopped()`, `malformedStop()`) or returned `aborted` never tidies: the orphans stay until the next complete or idle cycle. A run that ends in
 * `bad_params` stops the job for the session, so its orphans stay until a restart.
 */
async function tidyUnwatched(ctx: RunContext): Promise<void> {
  await tidyStructureMeta(ctx);
  await ctx.store.write('stationbook.orphans', [{ sql: ORPHANS_SQL, params: [] }]);
}

async function run(ctx: RunContext): Promise<RunResult> {
  const owner = ctx.job.ownerCharId;
  if (ctx.characters[0] !== owner) return idle(ctx); // the first enabled character reads; the others' rows have nothing to do
  if (!(await outbidOn(ctx.store))) { await tidyUnwatched(ctx); return idle(ctx); } // marks off: no request at all
  const byRegion = await stationsOf(ctx);
  const structures = await structuresOf(ctx);
  if (byRegion.size === 0 && structures.length === 0) { await tidyUnwatched(ctx); return idle(ctx); }
  const pairs = (await pairsOf(ctx)).filter(p => byRegion.has(p.region));

  for (const pair of pairs) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const path = `/markets/${pair.region}/orders`;
    const orders: BookOrder[] = [];
    let asOfMs: number | null = null;
    let total = 1;
    for (let page = 1; page <= total; page++) {
      if (ctx.shouldAbort()) return { status: 'aborted' };
      await ctx.waitForCalls();
      // The first page goes without `page`: the host's route answers page 1 then and names the page count (X-Pages).
      const r = await getPatiently(ctx, { characterId: owner, path, query: page === 1 ? { type_id: pair.typeId } : { type_id: pair.typeId, page } });
      if (r.outcome.kind === 'http' && r.outcome.status === 404) {
        // page 1: the type is not traded in this region (nothing to write, nothing wrong). Later page: the book lost a page since page 1 named the count, so the
        // book is unfinished and keeps its old rows and age (never a partial write). Either way the next pair.
        total = 0; break;
      }
      if (r.outcome.kind !== 'ok') return stopped(ctx, r.outcome);
      const body = r.body;
      if (!Array.isArray(body)) return malformedStop(ctx);
      for (const x of body) {
        const o = typeof x === 'object' && x !== null ? bookOrderOf(x as Record<string, unknown>) : null;
        if (o === null) return malformedStop(ctx);
        orders.push(o);
      }
      if (page === 1) total = Math.max(1, r.meta?.pages ?? 1);
      const lm = r.meta?.lastModified ?? null;
      if (lm !== null && (asOfMs === null || lm < asOfMs)) asOfMs = lm; // the oldest page names the book's age: a newer-than-book mark is then never too optimistic
    }
    if (total === 0) continue;
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const fetchedAt = Math.floor(ctx.clock.now() / 1000);
    const asOf = asOfMs === null ? fetchedAt : Math.floor(asOfMs / 1000);
    const own = await ownOrderIds(ctx); // just before the write: an orders sync of another character may have landed since the cycle began
    // One write per finished book: every watched station of the region gets its row (no other order: both sides null, volumes 0, so the mark says `Best`).
    await ctx.store.write('stationbook.book', (byRegion.get(pair.region) ?? []).map(station => {
      const s = stationRow(orders, station, own);
      return {
        sql: 'INSERT OR REPLACE INTO station_book (location_id, type_id, best_sell, best_buy, sell_volume, buy_volume, as_of, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
        params: [station, pair.typeId, s.bestSell, s.bestBuy, s.sellVolume, s.buyVolume, asOf, fetchedAt] as SqlValue[],
      };
    }));
  }
  let window: LookupWindow | null = null;
  let wait = false;
  if (structures.length > 0) {
    window = await marketWindow(ctx);
    const blocks = await structureBlocks(ctx.store, ctx.clock.now());
    const gone = await structureGone(ctx.store, ctx.clock.now());
    for (const structure of structures) {
      if (ctx.shouldAbort()) return { status: 'aborted' };
      const r = await readStructure(ctx, structure, blocks, gone, window);
      if ('status' in r) return r;
      if (r.full) { wait = true; break; } // the window is full: the structure part ends here, the rest of the cycle goes on
      wait ||= r.again;
    }
  }
  await tidyStructureMeta(ctx);
  // A complete cycle: rows of a watched station for a type the user has no open order for any more are not needed, nor the rows of a location removed while
  // the cycle read it, and the stop mark of an earlier cycle goes.
  await ctx.store.write('stationbook.done', [
    { sql: ORPHANS_SQL, params: [] },
    {
      sql: `DELETE FROM station_book WHERE location_id IN (SELECT location_id FROM watch_station) AND type_id NOT IN
 (SELECT o.type_id FROM market_order o JOIN watch_station w ON w.location_id = o.location_id WHERE o.state = 'open' AND w.location_id = station_book.location_id)`,
      params: [],
    },
    stopMeta(null),
  ]);
  // An orders sync that landed mid-cycle nudged this running job: the engine runs it again once this outcome is recorded (Entry.dueAgain).
  // A 403 left characters untried, or the deny window was full: the job is due when the window has room for one more 403 (`nextAt`: now when it has room
  // already). Each pair is tried once per cycle and a refused pair is blocked, so this ends; the window spreads the tries over the minutes it needs.
  if (wait && window !== null) { const now = ctx.clock.now(); return { status: 'ok', fetchedAt: now, nextDueAt: window.nextAt(now) }; }
  return idle(ctx);
}

/**
 * A body that is not a book stops THIS cycle only: `malformed` is recorded for the view, the job ends `ok` and runs again at the next nudge
 * (the next orders sync). Only `bad_params` stops the session: the engine ends the job for good on a failed `internal`, so a malformed body is not returned as one.
 */
async function malformedStop(ctx: RunContext): Promise<RunResult> {
  await ctx.store.write('stationbook.stop', [stopMeta('malformed')]);
  return idle(ctx);
}

/** The cycle ends at the first non-2xx other than a per-type 404. The reason is kept for the view; the engine records the outcome and its own ladder. */
async function stopped(ctx: RunContext, outcome: Outcome): Promise<RunResult> {
  if (outcome.kind === 'reject' && lacksScope(outcome) && /has not granted/.test(outcome.message ?? '')) return { status: 'failed', outcome }; // the engine retries it in 15 min (scope_missing): not a stop, no dash
  const why = outcome.kind === 'reject' ? outcome.code : outcome.kind === 'http' ? `http_${outcome.status}` : 'unknown';
  await ctx.store.write('stationbook.stop', [stopMeta(why)]);
  return { status: 'failed', outcome };
}

export const stationBookRunner: Runner = { kind: STATION_JOB_KIND, timerS: null, scope: 'character', subjectOf: () => 0, run };
