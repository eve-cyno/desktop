// Prices for the ledger: dataapi calls, the fetch rule, retries, the cache and the labels.
//
// Rules:
// - One `get_average_prices` call per batch of up to 200 type ids, then one `get_market_price` call per type id
//   (hub jita). Calls run one after the other: the shared live limit is 5 a minute.
// - A failed or rejected average call is retried every RETRY_MS, at most MAX_RETRIES times, then the state is
//   `failed` until `refresh()`. A failed best-sell call only makes that id fall back to the average.
// - A price of 0 or null is "no price". An unresolved id never gets a price.
// - The cache holds numbers and ids only. It is validated field by field and ignored when anything is off.

import type { DataApiResult } from '@eve-cyno/plugin-api';

export type Basis = 'average' | 'jita';

export interface PriceBook {
  average: Map<number, number>;
  jita: Map<number, number>;
  /** Ids shown on the Jita basis with the average, because the best-sell call failed or found no sell price. */
  jitaFallback: Set<number>;
  /** The average snapshot's date (UTC midnight, ms), or null. */
  asOf: number | null;
  /** When the prices were fetched (ms), or null before the first fetch or cache. */
  fetchedAt: number | null;
  unresolved: number[];
}

/** The two shapes of the API's `DataApiResult`, as far as this module reads them. */
export type DataApiResultLike = DataApiResult;

export interface PriceDeps {
  call(p: { tool: string; arguments: Record<string, unknown> }): Promise<DataApiResultLike>;
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  load(): Promise<unknown>;
  save(v: unknown): Promise<void>;
  onChange(): void;
}

/** `unavailable`: no data API is granted, so prices can never come (not the same as `none`, which only means nothing was asked yet). */
export type PriceStatus = 'none' | 'loading' | 'ok' | 'retrying' | 'failed' | 'unavailable';

export interface Prices {
  ensure(typeIds: number[]): Promise<void>;
  refresh(typeIds: number[]): Promise<void>;
  book(): PriceBook;
  price(typeId: number, basis: Basis): { isk: number | null; fallback: boolean };
  status(): PriceStatus;
  /** True while the id shows the average on the Jita basis only because its best-sell call has not had its turn yet (not a failure). */
  jitaPending(typeId: number): boolean;
  label(basis: Basis): { text: string; stale: boolean } | null;
  loadCache(): Promise<void>;
}

export const RETRY_MS = 60_000;
export const MAX_RETRIES = 5;
export const AVERAGE_BATCH = 200;
const STALE_MS = 2 * 3600_000;
const MAX_CACHE_ROWS = 10_000;
/** At most this many get_market_price calls in any rolling PACE_WINDOW_MS (the live limit of 5 a minute is shared with other tools). */
export const MARKET_PER_WINDOW = 4;
export const PACE_WINDOW_MS = 60_000;

// ---------------------------------------------------------------------------------------------------------------
// The tool shapes. The two function pairs below are the only place that knows argument and field names.
// The shapes come from the data API's OpenAPI (read 2026-10-31), not from a live call.
// ---------------------------------------------------------------------------------------------------------------

function averageArgs(typeIds: number[]): Record<string, unknown> {
  return { type_ids: typeIds };
}

/** Prices by id (null: no price), the ids the answer called unresolved, and the snapshot date. Null when the answer is not the expected shape. */
function parseAverage(data: unknown): { prices: Map<number, number | null>; unresolved: Set<number>; asOf: number | null } | null {
  if (!isRecord(data) || !Array.isArray(data.prices)) return null;
  // The server may omit an empty list; a present value must still be an array.
  const unresolvedRaw: unknown = data.unresolved === undefined ? [] : data.unresolved;
  if (!Array.isArray(unresolvedRaw)) return null;
  const prices = new Map<number, number | null>();
  for (const row of data.prices) {
    if (!isRecord(row) || !isId(row.type_id)) return null;
    const v = row.average_isk;
    if (v !== null && typeof v !== 'number') return null;
    prices.set(row.type_id, usablePrice(v));
  }
  const unresolved = new Set<number>();
  for (const u of unresolvedRaw) {
    if (typeof u !== 'string') return null;
    const m = /^type_id (\d+)$/.exec(u); // names are ignored: the ids asked for are checked against `prices` instead
    if (m) unresolved.add(Number(m[1]));
  }
  let asOf: number | null = null;
  if (typeof data.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.as_of)) {
    const t = Date.parse(`${data.as_of}T00:00:00Z`);
    asOf = Number.isFinite(t) ? t : null;
  }
  return { prices, unresolved, asOf };
}

function marketArgs(typeId: number): Record<string, unknown> {
  return { type_id: typeId, hub: 'jita' };
}

/** The best sell price (null: no sell price), or undefined when the answer is not the expected shape. `data` null is an unknown id: no price. */
function parseMarket(data: unknown, typeId: number): { isk: number | null } | undefined {
  if (data === null) return { isk: null };
  if (!isRecord(data)) return undefined;
  if (data.type_id !== typeId) return { isk: null }; // an answer about another type is not a price for this one
  const v = data.best_sell_isk;
  if (v !== null && typeof v !== 'number') return undefined;
  return { isk: usablePrice(v) };
}

/** 0, null, negative and non-finite numbers are "no price". */
function usablePrice(v: number | null): number | null {
  return v !== null && Number.isFinite(v) && v > 0 ? v : null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isId(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

// ---------------------------------------------------------------------------------------------------------------

/** Whether the compressed form's Jita sell `isk` is a price the view would use (the outlier guard); when it is not, the raw ore's Jita call is still made. */
export type CompressedSellUsable = (rawId: number, compressedId: number, isk: number, book: Prices) => boolean;

/**
 * `pairs` maps a raw ore id to its compressed id (1:1: one unit compressed is one unit of ore, same minerals). The compressed form is the one that trades,
 * so the best-sell calls run in this order: compressed ore ids, then the other ids (minerals, ores with no compressed form), then a raw ore id whose
 * compressed form is paired, and that last call is skipped when the compressed form has a usable Jita sell (`compressedSellUsable` says whether the outlier guard accepts it; absent: any sell is usable): the raw ore is only a fallback price.
 */
export function createPrices(d: PriceDeps | null, pairs: ReadonlyMap<number, number> = new Map(), compressedSellUsable?: CompressedSellUsable): Prices {
  const average = new Map<number, number>();
  const jita = new Map<number, number>();
  const jitaFallback = new Set<number>();
  /** Resolved ids whose best-sell call is still to come (queued behind the pacer or in flight). */
  const jitaPending = new Set<number>();
  const unresolved = new Set<number>();
  let asOf: number | null = null;
  /** When each id in the book was fetched (ms). Cache-loaded ids carry the cache's time. */
  const times = new Map<number, number>();
  /** The cache's fetch time while the book has no id with its own time (an empty cached book). */
  let cacheFetchedAt: number | null = null;
  let fromCache = false;
  /** Fetch start times of the last market calls (pacing). */
  let marketTimes: number[] = [];
  let refreshing: Promise<void> | null = null;

  let state: PriceStatus = d === null ? 'unavailable' : 'none';
  /** Ids whose average call succeeded (they are in the book, priced or not, or unresolved). */
  const known = new Set<number>();
  /** Ids waiting for a fetch, or in flight. */
  const queued = new Set<number>();
  /** The part of `queued` not yet taken by the runner. */
  let wanted: number[] = [];
  let runner: Promise<void> | null = null;
  let retries = 0;
  let timer: { handle: unknown } | null = null;

  /** A render error in the host's callback must not break the fetch state machine. */
  function notify(): void {
    try {
      d?.onChange();
    } catch {
      // ignored on purpose
    }
  }

  function setState(s: PriceStatus): void {
    state = s;
    notify();
  }

  /** The oldest fetch time among the ids in the book: the label and the cache follow the oldest price. */
  function oldest(): number | null {
    let min: number | null = null;
    for (const t of times.values()) if (min === null || t < min) min = t;
    return min ?? cacheFetchedAt;
  }

  /** Waits until another market call fits in the rolling window (at most MARKET_PER_WINDOW per PACE_WINDOW_MS). */
  async function pace(): Promise<void> {
    if (!d) return;
    for (;;) {
      const t = d.now();
      // A call stamped in the future (the wall clock stepped back) no longer counts, and no wait is longer than one window.
      marketTimes = marketTimes.filter((x) => x > t - PACE_WINDOW_MS && x <= t);
      if (marketTimes.length < MARKET_PER_WINDOW) {
        marketTimes.push(t);
        return;
      }
      const wait = Math.min(Math.max(marketTimes[0] + PACE_WINDOW_MS - t, 0), PACE_WINDOW_MS);
      await new Promise<void>((resolve) => {
        d.setTimeout(resolve, wait);
      });
    }
  }

  function clearTimer(): void {
    if (timer && d) d.clearTimeout(timer.handle);
    timer = null;
  }

  function enqueue(ids: number[]): void {
    for (const id of ids) {
      if (!isId(id) || known.has(id) || queued.has(id)) continue;
      queued.add(id);
      wanted.push(id);
    }
  }

  /** Starts the runner when it is idle and there is work. Returns the running promise, or an already resolved one. */
  function kick(): Promise<void> {
    if (!runner && wanted.length > 0) runner = run();
    return runner ?? Promise.resolve();
  }

  async function run(): Promise<void> {
    try {
      let committed = false;
      while (wanted.length > 0) {
        const ids = wanted;
        wanted = [];
        setState('loading');
        const result = await fetchIds(ids);
        committed = committed || result.committed;
        if (!result.ok) {
          if (committed) await persist();
          failed();
          return;
        }
        retries = 0;
        setState('ok');
        if (result.committed) await persist();
      }
    } finally {
      runner = null;
    }
  }

  /** One failed round: schedule a retry, or give up after MAX_RETRIES retries. The ids stay in `wanted`. */
  function failed(): void {
    if (!d) return;
    if (retries >= MAX_RETRIES) {
      setState('failed');
      return;
    }
    retries++;
    clearTimer(); // there is never one here; this keeps a double schedule impossible
    timer = {
      handle: d.setTimeout(() => {
        timer = null;
        void kick();
      }, RETRY_MS),
    };
    setState('retrying');
  }

  /** Average calls in batches, each followed by the best-sell calls of its resolved ids. Ids of a failed batch go back to `wanted`. */
  async function fetchIds(all: number[]): Promise<{ ok: boolean; committed: boolean }> {
    const ids = jitaOrder(all);
    let ok = true;
    let committed = false;
    for (let i = 0; i < ids.length; i += AVERAGE_BATCH) {
      const batch = ids.slice(i, i + AVERAGE_BATCH);
      const parsed = ok ? await callAverage(batch) : null;
      if (!parsed) {
        ok = false;
        wanted.push(...batch); // still in `queued`
        continue;
      }
      const resolved = commitAverage(batch, parsed);
      committed = true;
      notify(); // the averages show now; the best sells follow at the market pace
      for (const id of resolved) {
        const c = pairs.get(id);
        const cs = c === undefined ? undefined : jita.get(c);
        if (c !== undefined && cs !== undefined && !jitaFallback.has(c) && (compressedSellUsable === undefined || compressedSellUsable(id, c, cs, self))) {
          // The compressed form has a usable sell: the raw call is not needed. An old raw sell (cache or earlier fetch) must not pass for a fresh one.
          jita.delete(id);
          jitaFallback.add(id);
          jitaPending.delete(id);
          notify();
          continue;
        }
        await fetchJita(id);
      }
    }
    return { ok, committed };
  }

  /** Stable: compressed ids first, other ids next, raw ore ids with a compressed form last. */
  function jitaOrder(ids: number[]): number[] {
    if (pairs.size === 0) return ids;
    const compressed = new Set(pairs.values());
    const rank = (id: number): number => (compressed.has(id) ? 0 : pairs.has(id) ? 2 : 1);
    return ids.map((id, i) => ({ id, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i).map((x) => x.id);
  }

  async function callAverage(batch: number[]): Promise<ReturnType<typeof parseAverage>> {
    const r = await safeCall('get_average_prices', averageArgs(batch));
    return r ? parseAverage(r.data) : null;
  }

  /** The ok:true result of a call, or null for ok:false or a rejection (any reason counts as a failed call). */
  async function safeCall(tool: string, args: Record<string, unknown>): Promise<Extract<DataApiResultLike, { ok: true }> | null> {
    if (!d) return null;
    try {
      const r = await d.call({ tool, arguments: args });
      return r.ok ? r : null;
    } catch {
      return null;
    }
  }

  /** Puts the answer into the book. Returns the ids that are resolved, in request order. */
  function commitAverage(batch: number[], parsed: NonNullable<ReturnType<typeof parseAverage>>): number[] {
    const resolved: number[] = [];
    if (fromCache) dropCachedOnly(batch);
    const now = d ? d.now() : 0;
    for (const id of batch) {
      known.add(id);
      times.set(id, now);
      queued.delete(id);
      // An id is unresolved when the answer says so or does not mention it.
      if (parsed.unresolved.has(id) || !parsed.prices.has(id)) {
        unresolved.add(id);
        average.delete(id);
        jita.delete(id);
        jitaFallback.delete(id);
        jitaPending.delete(id);
        continue;
      }
      unresolved.delete(id);
      resolved.push(id);
      // Until its best-sell call lands, the id keeps its old best sell; with none it shows the average on the Jita basis, flagged.
      if (jita.has(id)) jitaFallback.delete(id); else jitaFallback.add(id);
      jitaPending.add(id);
      const p = parsed.prices.get(id) ?? null;
      if (p === null) average.delete(id);
      else average.set(id, p);
    }
    if (parsed.asOf !== null) asOf = parsed.asOf;
    return resolved;
  }

  /** First fresh commit after a cache load: ids that only the cache knew are dropped, so no old value sits under a fresh age. */
  function dropCachedOnly(batch: number[]): void {
    const keep = (id: number): boolean => known.has(id) || batch.includes(id);
    for (const id of [...times.keys()]) if (!keep(id)) times.delete(id);
    for (const m of [average, jita]) for (const id of [...m.keys()]) if (!keep(id)) m.delete(id);
    for (const set of [jitaFallback, unresolved]) for (const id of [...set]) if (!keep(id)) set.delete(id);
    cacheFetchedAt = null;
    asOf = null; // the cache's date goes with the cache; the fresh answer sets its own (or none)
    fromCache = false;
  }

  async function fetchJita(id: number): Promise<void> {
    await pace();
    const r = await safeCall('get_market_price', marketArgs(id));
    const m = r ? parseMarket(r.data, id) : undefined;
    jitaPending.delete(id);
    if (m && m.isk !== null) {
      jita.set(id, m.isk);
      jitaFallback.delete(id);
    } else {
      jita.delete(id);
      jitaFallback.add(id);
    }
    notify();
  }

  async function persist(): Promise<void> {
    const fetchedAt = oldest();
    if (!d || fetchedAt === null) return;
    const snapshot = {
      v: 1,
      fetchedAt,
      asOf,
      average: [...average],
      jita: [...jita],
      fallback: [...jitaFallback],
      unresolved: [...unresolved],
    };
    try {
      await d.save(snapshot);
    } catch {
      // The cache is a convenience; a failed save changes nothing for the user.
    }
  }

  async function loadCache(): Promise<void> {
    if (!d) return;
    let raw: unknown;
    try {
      raw = await d.load();
    } catch {
      return;
    }
    // A fetch may have committed while the load was pending: fresh data wins.
    if (known.size > 0) return;
    const c = parseCache(raw, d.now());
    if (!c) return;
    times.clear();
    average.clear();
    jita.clear();
    jitaFallback.clear();
    unresolved.clear();
    for (const [id, v] of c.average) average.set(id, v);
    for (const [id, v] of c.jita) jita.set(id, v);
    for (const id of c.fallback) jitaFallback.add(id);
    for (const id of c.unresolved) unresolved.add(id);
    for (const id of [...average.keys(), ...jita.keys(), ...jitaFallback, ...unresolved]) times.set(id, c.fetchedAt);
    asOf = c.asOf;
    cacheFetchedAt = c.fetchedAt;
    fromCache = true;
    // `known` stays as it is: a fresh start still fetches.
    if (state === 'none') setState('ok');
    else notify();
  }

  async function ensure(typeIds: number[]): Promise<void> {
    if (!d) return;
    enqueue(typeIds);
    // While retrying or failed, the ids wait: the retry (or refresh) takes them. No second schedule, no extra call.
    if (state === 'retrying' || state === 'failed') return;
    await kick();
  }

  function refresh(typeIds: number[]): Promise<void> {
    if (!d) return Promise.resolve();
    if (refreshing) return refreshing;
    const p = (async (): Promise<void> => {
      while (runner) await runner;
      clearTimer();
      retries = 0;
      for (const id of typeIds) known.delete(id); // old values stay in the book until the new ones arrive
      enqueue(typeIds);
      await kick();
    })().finally(() => {
      refreshing = null;
    });
    refreshing = p;
    return p;
  }

  function price(typeId: number, basis: Basis): { isk: number | null; fallback: boolean } {
    if (unresolved.has(typeId)) return { isk: null, fallback: false };
    if (basis === 'average') return { isk: average.get(typeId) ?? null, fallback: false };
    const j = jita.get(typeId);
    if (j !== undefined) return { isk: j, fallback: false };
    const a = average.get(typeId);
    return a !== undefined ? { isk: a, fallback: true } : { isk: null, fallback: false };
  }

  function label(basis: Basis): { text: string; stale: boolean } | null {
    const fetchedAt = oldest();
    if (!d || fetchedAt === null) return null;
    const age = Math.max(0, d.now() - fetchedAt);
    const cached = fromCache ? ' (cached)' : '';
    const text =
      basis === 'average'
        ? `Prices: ESI average, fetched ${formatAge(age)} ago${cached}. Not a sell price.`
        : `Prices: Jita best sell, fetched ${formatAge(age)} ago${cached}.`;
    return { text, stale: age > STALE_MS };
  }

  const self: Prices = {
    ensure,
    refresh,
    book: () => ({ average, jita, jitaFallback, asOf, fetchedAt: oldest(), unresolved: [...unresolved] }),
    price,
    status: () => state,
    jitaPending: (typeId) => jitaPending.has(typeId),
    label,
    loadCache,
  };
  return self;
}

/** Whole minutes up to and including 119, then hours rounded to the nearest: the shown age never goes down. */
function formatAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 120 ? `${minutes} min` : `${Math.round(ms / 3600_000)} h`;
}

interface CacheContent {
  fetchedAt: number;
  asOf: number | null;
  average: Array<[number, number]>;
  jita: Array<[number, number]>;
  fallback: number[];
  unresolved: number[];
}

/** The cache content when every field has the right type, else null. */
function parseCache(raw: unknown, now: number): CacheContent | null {
  if (!isRecord(raw) || raw.v !== 1) return null;
  const { fetchedAt, asOf } = raw;
  if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt) || fetchedAt < 0 || fetchedAt > now) return null;
  if (asOf !== null && (typeof asOf !== 'number' || !Number.isFinite(asOf))) return null;
  const average = parsePairs(raw.average);
  const jita = parsePairs(raw.jita);
  const fallback = parseIds(raw.fallback);
  const unresolved = parseIds(raw.unresolved);
  if (!average || !jita || !fallback || !unresolved) return null;
  return { fetchedAt, asOf, average, jita, fallback, unresolved };
}

function parsePairs(v: unknown): Array<[number, number]> | null {
  if (!Array.isArray(v) || v.length > MAX_CACHE_ROWS) return null;
  const out: Array<[number, number]> = [];
  for (const row of v) {
    if (!Array.isArray(row) || row.length !== 2) return null;
    const [id, p] = row as unknown[];
    if (!isId(id) || typeof p !== 'number' || !Number.isFinite(p) || p <= 0) return null;
    out.push([id, p]);
  }
  return out;
}

function parseIds(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length > MAX_CACHE_ROWS) return null;
  const out: number[] = [];
  for (const id of v) {
    if (!isId(id)) return null;
    out.push(id);
  }
  return out;
}
