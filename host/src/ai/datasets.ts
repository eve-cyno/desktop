// The host side of `eveCyno.dataapi.dataset` (API 1.25.0): the published intel datasets of the data API, one shared cache for every plugin.
// The plugin gives a name from a fixed list and nothing else; the host builds the address, sends a plain GET (no data key, no plugin id, no query,
// the host's User-Agent) through fetchBounded (4 MiB, 30 s), and asks the server again only after the dataset's fixed refresh floor. One request
// per name is in flight at a time, whoever asked. A 200 must be a JSON object whose `format` is the name and whose `version` is an integer; it is
// kept in memory and on disk (`<dir>/<name>.json` with `<name>.meta.json` { etag, fetchedAt, sha256 }, each written by writeFileAtomicAsync),
// so an offline start serves the last copy. A pair on disk that is missing a half, unreadable, not a regular file within its cap or not from one
// download is deleted. A 404 withdraws the file: the copy leaves memory and disk.
// The answers a plugin sees are the host's own sentences; nothing of the server's text reaches it. Pure (no Electron).
//
// API 1.27.0 (Assets): the same fetcher serves a second name through a second front door, the hub price table `market-hubs`
// behind the data pack `market.hubs` (`hubPack`, for datapacks.ts). It is not a DatasetName, so `dataapi.dataset` cannot reach it. Its own
// settings (RULES): the 16 MiB cap, opt-in gzip with the same cap on the inflated body, the constant `User-Agent: EVE-Cyno` (no version), the
// server's `Retry-After` read on a failure, and the all-or-nothing table check. Pull-driven: nothing is sent before the first `getPack`,
// and the host keeps no timer; the floor and the back-off are checked when a plugin asks (hubDue). Past the held table's `nextBuildAt`,
// before the next table is out, the server answers the held table with `max-age=0` (a due answer). The host then waits the overrun so far by the server's
// clock, w = max(1, min(900, ceil((Date - nextBuildAt) / 1000))) seconds from the answer's `Date` header (the host reads no `Retry-After` on a 200
// or a 304, which the Cloudflare edge drops there), and allows an earlier download then (soonOf), never later than its own floor, and names it on getPack's
// answer as `retryAt`. A later answer of the same table names another only while its wait is at least the time since the table's first earlier retry, and
// before the table's first due answer + one table period; that time is measured at the request's start, so the time a request
// is out does not end the chain. A client clock ahead of the server's asks at its own nextBuildAt and gets an answer dated before it: the host
// then waits the time left by the server's clock, w = max(1, min(900, ceil((nextBuildAt - Date) / 1000))) seconds from the answer, once per table version, and the
// chain starts only at an answer at or past nextBuildAt by the `Date`.
//
// API 1.37.0: a third name through a door of its own, the order-book file `hub-depth` behind the data pack `market.depth` (`depthPack`). It follows every rule of
// the hub price table (PACK_FILES lists the two): the same request but for the path, the same cap, floor, back-off and earlier retry, its own slot and its own pair
// on disk, and its own whole-file check (parseHubDepth). Both files try again 60 s after a try that got no answer at all, then twice as long each time (backoff).
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DatasetName, DatasetResult } from '@eve-cyno/plugin-api';
import { writeFileAtomicAsync } from '../atomicfile';
import { TEST_BUILD } from '../buildinfo';
import { coded } from '../errors';
import { fetchBounded, type FetchResult } from '../fetchbounded';
import { checkJson } from '../jsonvalue';
import { MAX_PACK_BYTES, type DynamicPack, type DynamicPackInfo } from '../datapacks';
import { unavailableUntil } from '../hostapi/registry';
import type { RefreshPackResult } from '@eve-cyno/plugin-api';
import { DATAAPI_ORIGIN } from './dataapi';

export const DATASET_NAMES: readonly DatasetName[] = ['intel-gates-now', 'intel-systems-hour', 'intel-gates-profile'];
/**
 * The refresh floor of each dataset: the `max-age` the data API sets for the file. Fixed here, never read from a response header:
 * fetchBounded hands back only the status, the body and the ETag, and a buggy page loop must not be able to make the host ask more often.
 */
export const DATASET_FLOOR_MS: Record<DatasetName, number> = { 'intel-gates-now': 60_000, 'intel-systems-hour': 300_000, 'intel-gates-profile': 3_600_000 };
export const DATASET_LIMITS = { perMinute: 60, maxBytes: 4 * 1024 * 1024, timeoutMs: 30_000 };
/** The hub price table (the `market.hubs` pack): fetched here, but not a DatasetName, so `dataapi.dataset` refuses it as an unknown name. */
export const MARKET_HUBS = 'market-hubs';
/** The order books of the hubs (the `market.depth` pack): fetched here too, and no DatasetName either. */
export const MARKET_DEPTH = 'hub-depth';
/** The files behind the downloaded data packs, by file name, with the pack each one serves. Everything the hub price table does below holds for each of them. */
const PACK_FILES = { [MARKET_HUBS]: 'market.hubs', [MARKET_DEPTH]: 'market.depth' } as const;
type PackFile = keyof typeof PACK_FILES;
const isPackFile = (name: string): name is PackFile => Object.hasOwn(PACK_FILES, name);
/** The settings of both files. */
export const MARKET_HUBS_LIMITS = {
  /** The wire body and the inflated body: the host pack cap (`MAX_PACK_BYTES`), the same 16 MiB as the server's `MarketHubsMaxBytes` (eve-cyno-data dataapi/datasets.go). */
  maxBytes: MAX_PACK_BYTES,
  /** `getPack` before the first copy waits for the download up to 30 s, the dataset fetch timeout above. */
  timeoutMs: DATASET_LIMITS.timeoutMs,
  /** The back-off when the server sent no `Retry-After` and no table is held: the hub build period, 15 min (`DATAAPI_HUB_PRICES_EVERY` default). */
  defaultPeriodMs: 15 * 60_000,
  /** The first wait after a try that got no answer at all (no connection, or one that ended before a response); it doubles with each such try in a row, up to the period. A try with any response waits the whole period, also when its body was cut or could not be read. */
  offlineRetryMs: 60_000,
  /**
   * The shortest table period (`nextBuildAt` - `builtAt`) the host takes, 5 min: the server's `MinHubPricesEvery` (eve-cyno-data
   * config/config.go), the lowest `DATAAPI_HUB_PRICES_EVERY` it starts with. A correct server never gives less (the next build starts at a tick at least one
   * cycle after this one's), and the period is the floor and the back-off, so a shorter one would make every client ask that often.
   */
  minPeriodMs: 5 * 60_000,
  /** The least wait of the earlier retry (soonOf): 1 s, the unit of the `Date` header, so an answer dated `nextBuildAt` itself still waits (the max(1, ...) of the formula). */
  soonMinMs: 1000,
  /**
   * The longest wait of the earlier retry: 900 s, the route's longest `max-age` (`memoryMaxAgeMax`, eve-cyno-data dataapi/datasets_memory.go), the cap of
   * the server's own overrun formula that the host now applies to the answer's `Date`.
   */
  soonMaxMs: 900_000,
};
/** The constant, with no version, so every install sends the same request. */
export const MARKET_HUBS_USER_AGENT = 'EVE-Cyno';
/** The one sentence of a downloaded pack that cannot be served (the same words as every other pack, datapacks.ts). */
const PACK_UNAVAILABLE = 'data pack unavailable';

/** The sentences a plugin may see. */
export const DATASET_MESSAGES = {
  not_published: 'The data API has not published this dataset yet.',
  unavailable: 'The data API is not available right now.',
};

const WINDOW_MS = 60_000;
const ETAG = /^[\x20-\x7e]{1,256}$/; // a header value that can go back as If-None-Match: printable ASCII, no line break
const SHA256 = /^[0-9a-f]{64}$/;
const META_MAX_BYTES = 4096; // { etag (256 at most), fetchedAt, sha256 } is far below this
/** The temp name writeFileAtomicAsync gives `<file>`: `<file>.<pid>.<12 lowercase hex>.tmp`. */
const TEMP_SUFFIX = /^\.\d+\.[0-9a-f]{12}\.tmp$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isName = (v: unknown): v is DatasetName => typeof v === 'string' && (DATASET_NAMES as readonly string[]).includes(v);
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
/** Every name this fetcher downloads: the intel datasets (the `dataapi.dataset` door) and the files of the downloaded packs (a pack door each). */
type FetchName = DatasetName | PackFile;

/** The dataset in `body` when it is one: a plain JSON object (checkJson: no own __proto__, not too deep) with `format === name` and an integer `version`. */
function parseDataset(name: DatasetName, body: Buffer): Record<string, unknown> | null {
  let v: unknown;
  try { v = JSON.parse(body.toString('utf8')); } catch { return null; }
  if (!isObj(v) || v.format !== name || !Number.isInteger(v.version)) return null;
  return checkJson(v, DATASET_LIMITS.maxBytes).ok ? v : null;
}

/** What the host keeps of a hub table besides its bytes: its identity (`builtAt` as the table gave it) and its two times in epoch ms. */
export type HubTable = { version: string; builtAt: number; nextBuildAt: number };
/** The five hubs in the server's order with their region and station ids (`hubprices.Hubs()` in eve-cyno-data, the `get_market_price` list). */
const HUBS: readonly { key: string; region: number; station: number }[] = [
  { key: 'jita', region: 10000002, station: 60003760 }, { key: 'amarr', region: 10000043, station: 60008494 }, { key: 'dodixie', region: 10000032, station: 60011866 },
  { key: 'rens', region: 10000030, station: 60004588 }, { key: 'hek', region: 10000042, station: 60005686 },
];
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/; // the server's RFC 3339 UTC form, the one the assets plugin parses
const utcMs = (v: unknown): number | null => {
  if (typeof v !== 'string' || !UTC.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const price = (v: unknown): boolean => v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0);
const volume = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * The hub table in `body` when it is one, checked all or nothing before use: the server's
 * `hubprices.ValidateJSON` rules (`format` "market-hubs", `version` 1, `builtAt`, `nextBuildAt` and every `asOf` UTC times, exactly the five hubs in
 * order with their region and station ids, five columns of one length, type ids ascending, unique and above 0, prices finite and above 0 or null,
 * volumes whole numbers of 0 or more), plus the two the host needs and the assets plugin also asks: `nextBuildAt` after `builtAt` (the table's
 * period is the floor and the back-off) and at least one row. The period is also at least `MARKET_HUBS_LIMITS.minPeriodMs`, 5 min,
 * the server's `MinHubPricesEvery`: this holds for a table from the network and for the pair read back from disk.
 */
export function parseHubTable(body: Buffer): HubTable | null {
  let v: unknown;
  try { v = JSON.parse(body.toString('utf8')); } catch { return null; }
  if (!isObj(v) || v.format !== MARKET_HUBS || v.version !== 1) return null;
  const builtAt = utcMs(v.builtAt), nextBuildAt = utcMs(v.nextBuildAt);
  if (builtAt === null || nextBuildAt === null || nextBuildAt - builtAt < MARKET_HUBS_LIMITS.minPeriodMs) return null;
  if (!Array.isArray(v.hubs) || v.hubs.length !== HUBS.length) return null;
  let rows = 0;
  for (const [i, h] of v.hubs.entries()) {
    const want = HUBS[i];
    if (!isObj(h) || h.key !== want.key || h.region !== want.region || h.station !== want.station || utcMs(h.asOf) === null) return null;
    const t = h.types;
    if (!isObj(t)) return null;
    const { id, sell, buy, sellVolume, buyVolume } = t;
    if (!Array.isArray(id) || !Array.isArray(sell) || !Array.isArray(buy) || !Array.isArray(sellVolume) || !Array.isArray(buyVolume)) return null;
    const n = id.length;
    if (sell.length !== n || buy.length !== n || sellVolume.length !== n || buyVolume.length !== n) return null;
    let last = 0;
    for (let j = 0; j < n; j++) {
      const tid: unknown = id[j];
      if (typeof tid !== 'number' || !Number.isInteger(tid) || tid <= last) return null; // ascending from above 0: unique and positive
      last = tid;
      if (!price(sell[j]) || !price(buy[j]) || !volume(sellVolume[j]) || !volume(buyVolume[j])) return null;
    }
    rows += n;
  }
  return rows > 0 ? { version: v.builtAt as string, builtAt, nextBuildAt } : null;
}

/** The largest price in the order-book file, in hundredths of an ISK (10^15): the server leaves a type with a higher one out. */
const MAX_HUNDREDTHS = 1e15;
const whole = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
/** Type ids: whole numbers above 0, ascending, so each at most once. */
const typeIds = (v: unknown): v is number[] => {
  if (!Array.isArray(v)) return false;
  let last = 0;
  for (const id of v as unknown[]) { if (!whole(id, last + 1)) return false; last = id; }
  return true;
};

/**
 * The order-book file in `body` when it is one, checked all or nothing before use with the server's own rules (`hubprices.ValidateDepthJSON` in eve-cyno-data):
 * `format` "hub-depth", `version` 1; one to five of the known hubs in the server's order, each at most once, with their region and station and an `asOf` not after
 * `builtAt`; `skip` and the type ids ascending, unique, above 0 and with no id in both; the four type columns of one length, `price` and `qty` of one length; `n`
 * summing to the number of steps; the first price of a type and then the differences whole and above 0, no price over 10^15 hundredths; every quantity whole and above
 * 0; `buy` and `buyQty` both 0 or both above 0, and never both 0 for a type with no step. As for the hub price table, the host also asks for a period of
 * `MARKET_HUBS_LIMITS.minPeriodMs` or more and for at least one type.
 */
export function parseHubDepth(body: Buffer): HubTable | null {
  let v: unknown;
  try { v = JSON.parse(body.toString('utf8')); } catch { return null; }
  if (!isObj(v) || v.format !== MARKET_DEPTH || v.version !== 1) return null;
  const builtAt = utcMs(v.builtAt), nextBuildAt = utcMs(v.nextBuildAt);
  if (builtAt === null || nextBuildAt === null || nextBuildAt - builtAt < MARKET_HUBS_LIMITS.minPeriodMs) return null;
  if (!Array.isArray(v.hubs)) return null;
  let rows = 0, lastHub = -1;
  for (const h of v.hubs as unknown[]) {
    if (!isObj(h)) return null;
    const at = HUBS.findIndex(x => x.key === h.key && x.region === h.region && x.station === h.station);
    if (at <= lastHub) return null; // not a known hub (-1), out of order or twice
    lastHub = at;
    const asOf = utcMs(h.asOf);
    if (asOf === null || asOf > builtAt || !typeIds(h.skip) || !isObj(h.types) || !isObj(h.steps)) return null;
    const { id, n, buy, buyQty } = h.types, { price: steps, qty } = h.steps;
    if (!typeIds(id) || !Array.isArray(n) || !Array.isArray(buy) || !Array.isArray(buyQty) || !Array.isArray(steps) || !Array.isArray(qty)) return null;
    if (n.length !== id.length || buy.length !== id.length || buyQty.length !== id.length || qty.length !== steps.length) return null;
    const skipped = new Set(h.skip);
    let pos = 0;
    for (let j = 0; j < id.length; j++) {
      const count: unknown = n[j];
      if (skipped.has(id[j]) || !whole(count, 0, steps.length - pos) || !whole(buy[j], 0, MAX_HUNDREDTHS) || !whole(buyQty[j], 0)) return null;
      if ((buy[j] === 0) !== (buyQty[j] === 0) || (count === 0 && buy[j] === 0)) return null;
      let last = 0;
      for (const end = pos + count; pos < end; pos++) {
        const step: unknown = steps[pos];
        if (!whole(step, 1, MAX_HUNDREDTHS - last) || !whole(qty[pos], 1)) return null;
        last += step;
      }
    }
    if (pos !== steps.length) return null;
    rows += id.length;
  }
  return rows > 0 ? { version: v.builtAt as string, builtAt, nextBuildAt } : null;
}

/**
 * The per-name settings of the one fetcher. `maxBytes` holds the wire body, `gzip` opts in to `Accept-Encoding: gzip` with a cap on the
 * inflated body, `userAgent` is the header (the host's versioned one, or a constant), `retryAfter` reads the server's `Retry-After` on a failure, `date` reads
 * the answer's `Date` on a 200 or a 304 (the earlier retry past the held table's `nextBuildAt`), and
 * `check` is the content check of a 200 body. The intel names keep their request byte for byte (`EVE-Cyno/<appVersion>`, no `Accept-Encoding`).
 */
type Rule = {
  maxBytes: number; gzip: { maxBytes: number } | null; userAgent: (host: string) => string; retryAfter: boolean; date: boolean; noAnswer: boolean; check: (body: Buffer) => Checked | null;
};
type Checked = { data: Record<string, unknown> | null; table: HubTable | null };
const intelRule = (name: DatasetName): Rule => ({
  maxBytes: DATASET_LIMITS.maxBytes, gzip: null, userAgent: host => host, retryAfter: false, date: false, noAnswer: false,
  check: body => { const data = parseDataset(name, body); return data ? { data, table: null } : null; },
});
const packRule = (parse: (body: Buffer) => HubTable | null): Rule => ({
  maxBytes: MARKET_HUBS_LIMITS.maxBytes, gzip: { maxBytes: MARKET_HUBS_LIMITS.maxBytes }, userAgent: () => MARKET_HUBS_USER_AGENT, retryAfter: true, date: true, noAnswer: true,
  check: body => { const table = parse(body); return table ? { data: null, table } : null; },
});
const RULES: Record<FetchName, Rule> = {
  'intel-gates-now': intelRule('intel-gates-now'), 'intel-systems-hour': intelRule('intel-systems-hour'), 'intel-gates-profile': intelRule('intel-gates-profile'),
  [MARKET_HUBS]: packRule(parseHubTable), [MARKET_DEPTH]: packRule(parseHubDepth),
};

/** An HTTP date in the IMF-fixdate form (`Sun, 06 Nov 1994 08:49:37 GMT`), the one the route and the Cloudflare edge send. */
const HTTP_DATE = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * The time a `Retry-After` names (epoch ms), counted from `at`: delta seconds or an HTTP date. Null when there is none or it names no time after
 * `at` (0 seconds or a date not ahead would let a plugin's next call download at once, again and again): the table period or the default stands.
 */
export function retryAfterAt(v: string | undefined, at: number): number | null {
  if (v === undefined) return null;
  const t = v.trim();
  let when: number;
  if (/^\d+$/.test(t)) when = at + Number(t) * 1000;
  else if (HTTP_DATE.test(t)) when = Date.parse(t);
  else return null;
  return Number.isSafeInteger(when) && when > at ? when : null;
}

/** The time a `Date` header names (epoch ms, Date.parse), or null when there is none or it is not an HTTP date in the IMF-fixdate form. */
function answerDateAt(v: string | undefined): number | null {
  if (v === undefined) return null;
  const t = v.trim();
  if (!HTTP_DATE.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isSafeInteger(ms) ? ms : null;
}

/**
 * The copy the host keeps of one name: the parsed file (intel) or the raw bytes and the table's times (the hub table, whose bytes go to the
 * plugin as they are, with their SHA-256), its ETag, when it was last downloaded or confirmed by a 304 (epoch ms), and the file's SHA-256.
 */
type Copy = { data: Record<string, unknown> | null; body: Buffer | null; table: HubTable | null; etag: string | null; fetchedAt: number; sha: string };
/**
 * The earlier retries of one hub table: its `version`, the time of the due answer that named its first earlier retry (`from`), and that retry's time (`first`).
 * soonOf measures a later wait against the time since `first` and caps the retries before `from` + one table period.
 */
type SoonChain = { version: string; from: number; first: number };
/**
 * An earlier retry soonOf names: its time, and whether the answer was due by its `Date` (at or past the held table's `nextBuildAt`: the chain past `nextBuildAt`) or before
 * it (`due: false`, a client clock ahead of the server's: the table's one retry before its `nextBuildAt`).
 */
type Soon = { when: number; due: boolean };
/**
 * One name's state. `last` is the outcome of the last try (a copy read from disk counts as `ok`); `triedAt` is when that try was (null: no try since
 * the start, the copy's fetchedAt stands in). `loading` reads the disk once; `pending` is the one request in flight. `retryAt` (the hub table only):
 * the earliest time of the next download after a failed try, null after a success (a 304 included) and before the first try. `soonAt` (the hub table only):
 * the earlier retry after a success with the local clock at or past the held table's `nextBuildAt` (soonOf, from the answer's `Date`), null when none is pending;
 * `soon` is the chain of earlier retries past `nextBuildAt` of the last table that had one (null before any); `soonEarly` is the version of the last table that
 * had its one earlier retry before its `nextBuildAt` by the `Date` (null before any). All three live in memory only, like `retryAt`.
 * `offline` (a pack file only, in memory only): the tries in a row up to now that ended without any response, 0 after a response of any kind and after a timeout. What is said of the hub
 * table here and below holds for each pack file.
 */
type Slot = {
  copy: Copy | null; last: 'ok' | 'stale' | 'not_published' | 'unavailable'; triedAt: number | null; loading: Promise<void> | null; pending: Promise<void> | null;
  retryAt: number | null; soonAt: number | null; soon: SoonChain | null; soonEarly: string | null; offline: number;
};

export class DatasetBroker {
  private readonly base: string;
  private readonly now: () => number;
  private readonly slots = new Map<FetchName, Slot>();
  private readonly minute = new Map<string, number[]>(); // per plugin: when its calls of the last minute came

  constructor(private readonly o: {
    base: string; dir: string; now?: () => number;
    testCa?: Buffer; // test builds only (fetchBounded ignores it elsewhere): the fake server's certificate
    userAgent?: string; log?: (line: string) => void;
  }) {
    // The product always asks the real origin: a base other than DATAAPI_ORIGIN exists in test builds only (main.ts takes it from the test environment there).
    this.base = (TEST_BUILD ? o.base : DATAAPI_ORIGIN).replace(/\/+$/, '');
    this.now = o.now ?? Date.now; // wall clock: fetchedAt is epoch ms and outlives a restart; a clock that went back makes the host ask again
  }

  /** One dataset for one plugin. An unknown name is `bad_params` and the 61st call of a minute `rate_limited` (both thrown, nothing sent); the rest is a DatasetResult. */
  async dataset(pluginId: string, name: string): Promise<DatasetResult> {
    if (!isName(name)) throw coded('bad_params', `name must be one of ${DATASET_NAMES.join(', ')}`);
    this.takeMinute(pluginId); // a cached answer counts as well
    const slot = await this.loaded(name);
    if (this.due(name, slot)) await this.join(name, slot);
    return this.answer(name, slot);
  }

  /**
   * The `market.hubs` pack door (API 1.27.0; datapacks.ts calls it for `data.getPack`, `data.packVersion` and `data.refreshPack` after the method's own
   * checks). It takes no input at all: the request is the same for every plugin and every profile.
   */
  readonly hubPack: DynamicPack = this.door(MARKET_HUBS);
  /** The `market.depth` pack door (API 1.37.0): the same rules, and no input either. */
  readonly depthPack: DynamicPack = this.door(MARKET_DEPTH);

  private door(name: PackFile): DynamicPack {
    return { get: () => this.hubGet(name), info: () => this.hubInfo(name), refresh: () => this.hubRefresh(name) };
  }

  // ---- the pack files (the hub table and the order books) ----

  /**
   * getPack: the held copy, after a download first when one is due (hubDue). Before the first copy it waits for that download (30 s at most, its time limit).
   * While an earlier retry is pending (soonOf) its time is the answer's `retryAt`: the plugin calls again then. packVersion does not name it (hubInfo): it
   * is the read for the failure line, and no download failed.
   */
  private async hubGet(name: PackFile): Promise<DynamicPackInfo & { bytes: Uint8Array }> {
    const s = await this.loaded(name);
    if (this.hubDue(s)) await this.join(name, s);
    const info = this.hubInfoOf(name, s);
    return { ...info, ...(s.soonAt !== null ? { retryAt: s.soonAt } : {}), bytes: new Uint8Array(s.copy!.body!) }; // a copy into a fresh ArrayBuffer: never the held Buffer
  }

  /** packVersion: the held copy's info, or the rejection of no copy. Never a download (the read for the retry time of the failure line). */
  private async hubInfo(name: PackFile): Promise<DynamicPackInfo> {
    return this.hubInfoOf(name, await this.loaded(name));
  }

  /**
   * refreshPack (the Refresh button): it never bypasses the floor. It refuses while a failure back-off runs (`retry_later`, until
   * `retryAt`) and while a table is held and no download is due (`fresh`, `nextAt` = the time the floor opens, hubOpensAt: the held table's
   * `nextBuildAt`, or one table period after the last download, or the earlier retry soonOf named); neither sends a request. Otherwise it downloads at
   * once, joining a download already running.
   */
  private async hubRefresh(name: PackFile): Promise<RefreshPackResult> {
    const s = await this.loaded(name);
    const now = this.now(), t = s.copy?.table ?? null;
    if (!this.clockBack(s, now)) {
      if (s.retryAt !== null && now < s.retryAt) return { ok: false, reason: 'retry_later', retryAt: s.retryAt };
      if (s.retryAt === null && t) {
        const opens = this.hubOpensAt(s, t);
        if (now < opens) return { ok: false, reason: 'fresh', nextAt: opens };
      }
    }
    await this.join(name, s);
    if (s.retryAt !== null) return { ok: false, reason: 'unavailable', retryAt: s.retryAt };
    return { ok: true, version: this.hubInfoOf(name, s).version };
  }

  /** The info of the held copy (with `retryAt` while the last download failed), else the rejection: `unavailable` with `retryAt` after a failed download, plain before any. */
  private hubInfoOf(name: PackFile, s: Slot): DynamicPackInfo {
    const c = s.copy;
    if (c?.table && c.body) return { id: PACK_FILES[name], version: c.table.version, sha256: c.sha, size: c.body.length, ...(s.retryAt !== null ? { retryAt: s.retryAt } : {}) };
    if (s.retryAt !== null) throw unavailableUntil(PACK_UNAVAILABLE, s.retryAt);
    throw coded('unavailable', PACK_UNAVAILABLE);
  }

  /** A clock that went back: now is before the last try (before any try: before the kept copy's download). The host then asks again, as for the intel names. */
  private clockBack(s: Slot, now: number): boolean {
    const ref = s.triedAt ?? s.copy?.fetchedAt ?? null;
    return ref !== null && now < ref;
  }

  /**
   * Whether a getPack downloads first. After a failed try: once `retryAt` is reached, never before (the rejection or the held
   * copy answers at once). With no copy and no failed try: yes. With a copy: once the floor opens (hubOpensAt).
   */
  private hubDue(s: Slot): boolean {
    const now = this.now();
    if (this.clockBack(s, now)) return true;
    if (s.retryAt !== null) return now >= s.retryAt;
    const t = s.copy?.table;
    if (!t) return true;
    return now >= this.hubOpensAt(s, t);
  }

  /**
   * With table `t` held and no back-off running: the time the floor opens, when the next download is due (getPack downloads, refreshPack stops answering
   * `fresh`). The floor is the table period (`nextBuildAt` - `builtAt`), counted from the last try (before any try: the kept copy's download).
   * A download made before the held table's `nextBuildAt` does not delay the next past it: due at `nextBuildAt`. One made at or after it that brought no newer
   * table (a 304, the same table, or a newer table already past its own `nextBuildAt`) waits one period. The body's times are the server's clock, the last
   * try is the client's: due at the latest one period after the last try, so a client clock behind the server, or a table built in the
   * future by a server clock bug, holds the copy for one period at most. When that last try named an earlier retry (soonOf), due then.
   */
  private hubOpensAt(s: Slot, t: HubTable): number {
    const ref = s.triedAt ?? s.copy!.fetchedAt;
    const floor = ref + (t.nextBuildAt - t.builtAt);
    if (ref < t.nextBuildAt) return Math.min(t.nextBuildAt, floor);
    return s.soonAt !== null && s.soonAt < floor ? s.soonAt : floor;
  }

  /**
   * The earlier retry after a success answered at `at` (a 304, or a 200 that was kept) to a request sent at `t0`, from the answer's `Date` header `date`. Past
   * the held table's `nextBuildAt`, before the next table is published, the server answers the held table with `max-age=0` (a due answer) and no `Retry-After`
   * (the Cloudflare edge drops a `Retry-After` on a 200 or a 304, and replays a stored one, so the data API stopped sending it, v0.12.2). The host then
   * waits the overrun so far by the server's clock, the server's own formula from server fields: w = max(1, min(900,
   * ceil((Date - nextBuildAt) / 1000))) seconds (`soonMinMs`, `soonMaxMs`), counted from `at`, the local time of the answer. The held table (after the answer: the
   * same one, or a newer table already past its own `nextBuildAt`) gives `nextBuildAt`, and the local clock must be past it at `at` (hubOpensAt uses the earlier
   * retry only then). A `Date` that is missing, not an HTTP date (answerDateAt), or more than one table period before or after `nextBuildAt` is not believed: no
   * earlier retry. The time must come before the floor (`at` + the table period, so the wait is also capped at one period).
   * A `Date` before `nextBuildAt` with the local clock past it is a client clock ahead of the server's: the request came before
   * the server's `nextBuildAt`, so the answer is not due. The wait is then the time left by the server's clock, nextBuildAt - Date, under the same rule (whole
   * seconds of the `Date`, 1 to 900 s, less than one period), and only once per table version (`s.soonEarly`, set by refresh), so a `Date` that stays before
   * `nextBuildAt` adds one request per table at most; it is no due answer and starts no chain (`due: false`).
   * A table's first due answer, at or past `nextBuildAt` by the `Date`, starts its chain (`s.soon`, set by refresh). A later due answer of the same table
   * names another earlier retry only when its request started at or after the chain's first retry, its wait is at least the time from that first retry to the
   * request's start `t0` (the start, so the time the request was out does not count against the server's wait), and the time is before the chain's first
   * answer + one table period. The next request starts at or after `when` = `at` + w >= `t0` + (`t0` - first), so the time since the first retry at least
   * doubles from one request start to the next: a `Date` that does not move (a constant overrun) cannot make a client poll, and a table gets about
   * log2(period / 1 s) + 3 requests at most from its first due answer to its floor (12 for a 10- or 15-minute period; 13 with the one retry before
   * `nextBuildAt`), while a build that overruns is followed as the overrun grows (1, 1, 2, 4, ... s).
   * The time and whether the answer was due, else null (the floor stands).
   */
  private soonOf(t0: number, at: number, date: string | undefined, s: Slot): Soon | null {
    const t = s.copy?.table;
    if (!t || at < t.nextBuildAt) return null;
    const served = answerDateAt(date), period = t.nextBuildAt - t.builtAt;
    if (served === null) return null;
    const over = served - t.nextBuildAt;
    if (over < -period || over > period) return null; // a Date no table period explains
    const wait = Math.max(MARKET_HUBS_LIMITS.soonMinMs, Math.min(MARKET_HUBS_LIMITS.soonMaxMs, Math.ceil(Math.abs(over) / 1000) * 1000));
    const when = at + wait;
    if (when >= at + period) return null;
    if (over < 0) return s.soonEarly === t.version ? null : { when, due: false }; // not due by the server's clock: the table's one retry before nextBuildAt
    const c = s.soon;
    if (c === null || c.version !== t.version) return { when, due: true };
    // a clock that went back before the first retry would give a negative time since it, which any wait would pass
    return t0 >= c.first && wait >= t0 - c.first && when < c.from + period ? { when, due: true } : null;
  }

  /**
   * The back-off after a failed try of the hub table at `at`: the server's `Retry-After` when it sent one, else the held table's own
   * period, else, with no copy held, the hub build period. No minimum. A try that got no response at all (`s.offline` of them in a row,
   * this one counted) waits 60 s, then twice as long each time, up to that period, so a connection that comes back is used soon. A response of any kind, a cut or
   * unreadable body included, means the server was asked: the whole period.
   */
  private backoff(at: number, retryAfter: string | undefined, s: Slot): number {
    const t = s.copy?.table;
    const period = t ? t.nextBuildAt - t.builtAt : MARKET_HUBS_LIMITS.defaultPeriodMs;
    if (s.offline > 0) return at + Math.min(period, MARKET_HUBS_LIMITS.offlineRetryMs * 2 ** (s.offline - 1));
    return retryAfterAt(retryAfter, at) ?? at + period;
  }

  // ---- state ----

  private slot(name: FetchName): Slot {
    let s = this.slots.get(name);
    if (!s) { s = { copy: null, last: 'unavailable', triedAt: null, loading: null, pending: null, retryAt: null, soonAt: null, soon: null, soonEarly: null, offline: 0 }; this.slots.set(name, s); }
    return s;
  }

  /** The slot after its one disk read. */
  private async loaded(name: FetchName): Promise<Slot> {
    const s = this.slot(name);
    s.loading ??= this.load(name, s);
    await s.loading;
    return s;
  }

  /** Waits for the one request of `name`, starting it when none runs. No await between the test and the assignment: a second caller (any plugin, either door) finds the request of the first. */
  private async join(name: FetchName, s: Slot): Promise<void> {
    s.pending ??= this.refresh(name, s).finally(() => { s.pending = null; });
    await s.pending;
  }

  /** Whether the floor since the last try (before the first try: since the kept copy's download) has passed. A negative age is a clock that went back. */
  private due(name: DatasetName, s: Slot): boolean {
    const ref = s.triedAt ?? s.copy?.fetchedAt ?? null;
    if (ref === null) return true;
    const age = this.now() - ref;
    return age < 0 || age >= DATASET_FLOOR_MS[name];
  }

  private answer(name: DatasetName, s: Slot): DatasetResult {
    if (s.copy?.data && (s.last === 'ok' || s.last === 'stale')) return { ok: true, name, data: s.copy.data, fetchedAt: s.copy.fetchedAt, stale: s.last === 'stale' };
    if (s.last === 'not_published') return { ok: false, reason: 'not_published', message: DATASET_MESSAGES.not_published };
    return { ok: false, reason: 'unavailable', message: DATASET_MESSAGES.unavailable };
  }

  private takeMinute(pluginId: string): void {
    const t = this.now();
    const times = (this.minute.get(pluginId) ?? []).filter(x => x <= t && x > t - WINDOW_MS); // out of the minute, or from a clock that has since gone back
    this.minute.set(pluginId, times);
    if (times.length >= DATASET_LIMITS.perMinute) throw coded('rate_limited', `at most ${DATASET_LIMITS.perMinute} dataset calls a minute`);
    times.push(t);
  }

  // ---- network ----

  /**
   * One request for `name`, with the name's own settings (RULES). Never throws: the outcome lands in the slot. For the hub table every try sets `retryAt`:
   * null after a success (an accepted 200 or a 304), the back-off after anything else (a bad or older table, a 404, a failure); a refused table
   * leaves the held copy in memory and on disk as it was (all or nothing). Every try also sets `soonAt`: the earlier retry after a success (soonOf,
   * from the answer's `Date`), else null (a failure clears it and starts the back-off). A table's first earlier retry from a due answer (at or past `nextBuildAt`
   * by the `Date`) starts its chain (`soon`); a retry before `nextBuildAt` by the `Date` starts none and marks the table as having had its one (`soonEarly`).
   */
  private async refresh(name: FetchName, s: Slot): Promise<void> {
    const rule = RULES[name];
    const t0 = this.now();
    let r: FetchResult;
    try {
      r = await fetchBounded(`${this.base}/v1/datasets/${name}.json`, {
        userAgent: rule.userAgent(this.o.userAgent ?? 'EVE-Cyno'), etag: s.copy?.etag ?? null, maxBytes: rule.maxBytes, timeoutMs: DATASET_LIMITS.timeoutMs,
        allowLoopbackHttp: TEST_BUILD, testCa: this.o.testCa, ...(rule.gzip ? { gzip: rule.gzip } : {}), ...(rule.retryAfter ? { retryAfter: true } : {}),
        ...(rule.date ? { date: true } : {}), ...(rule.noAnswer ? { noAnswer: true } : {}),
      });
    } catch { r = { ok: false, error: 'offline' }; }
    const at = this.now();
    s.triedAt = at;
    const hub = isPackFile(name);
    s.offline = !r.ok && r.noAnswer ? s.offline + 1 : 0;
    let status: string, failed = false;
    if (r.ok && r.status === 304 && s.copy) {
      s.copy = { ...s.copy, fetchedAt: at };
      s.last = 'ok';
      status = '304';
      await this.writeMeta(name, s.copy);
    } else if (r.ok && r.status === 200) {
      const got = rule.check(r.body);
      // Never back to an older table. A held builtAt more than one table period after now is no measure (a server clock bug): a
      // corrected table replaces it. Within one period it still is (a client clock a little behind the server).
      const held = s.copy?.table;
      const older = !!got?.table && !!held && held.builtAt <= at + (held.nextBuildAt - held.builtAt) && got.table.builtAt < held.builtAt;
      if (got && !older) {
        const etag = r.etag !== null && ETAG.test(r.etag) ? r.etag : null;
        s.copy = { data: got.data, body: got.table ? r.body : null, table: got.table, etag, fetchedAt: at, sha: sha256(r.body) };
        s.last = 'ok';
        status = '200';
        await this.writePair(name, r.body, s.copy);
      } else {
        s.last = 'unavailable'; // not this dataset in a shape the host knows: never served (the hub table: the held copy still is), and the old copy stays for a later 304
        status = older ? 'older' : 'invalid';
        failed = true;
      }
    } else if (!r.ok && r.error === 'http_status' && r.status === 404) {
      if (hub) s.retryAt = this.backoff(at, r.retryAfter, s); // counted from the copy held when the try failed
      s.copy = null; // the file was withdrawn: a later failure or an offline start must not serve it
      s.last = 'not_published';
      status = '404';
      await this.removeQuietly([this.file(name), this.metaFile(name)]);
    } else {
      s.last = s.copy ? 'stale' : 'unavailable';
      status = r.ok ? 'unexpected' : r.error === 'http_status' ? String(r.status ?? 'http') : r.error;
      failed = true;
    }
    if (hub && status !== '404') s.retryAt = failed ? this.backoff(at, r.ok ? undefined : r.retryAfter, s) : null;
    if (hub) {
      const soon = failed || status === '404' ? null : this.soonOf(t0, at, r.ok ? r.date : undefined, s);
      s.soonAt = soon?.when ?? null;
      const version = s.copy?.table?.version;
      if (soon !== null && version !== undefined) {
        if (!soon.due) s.soonEarly = version; // the table's one retry before its nextBuildAt by the server's clock: no chain starts from it
        else if (s.soon?.version !== version) s.soon = { version, from: at, first: soon.when }; // the table's first earlier retry past nextBuildAt
      }
    }
    try { this.o.log?.(`datasets: name=${name} status=${status} ms=${Math.max(0, at - t0)}`); } catch { /* a logger must not stop a request */ }
  }

  // ---- disk ----

  private file(name: FetchName): string { return path.join(this.o.dir, `${name}.json`); }
  private metaFile(name: FetchName): string { return path.join(this.o.dir, `${name}.meta.json`); }

  /**
   * Reads the kept pair once. Anything wrong with it (a half missing, unreadable, not a regular file, over its cap, another download's data,
   * another format) deletes both halves.
   */
  private async load(name: FetchName, s: Slot): Promise<void> {
    const data = this.file(name), meta = this.metaFile(name);
    await this.removeTemps(name);
    const body = await this.readBounded(data, RULES[name].maxBytes);
    const metaBytes = await this.readBounded(meta, META_MAX_BYTES);
    if (body === 'missing' && metaBytes === 'missing') return; // nothing kept (a 0.1.0 profile has no datasets/ at all): nothing to read, nothing to create
    const copy = body instanceof Buffer && metaBytes instanceof Buffer ? this.restore(name, body, metaBytes.toString('utf8')) : null;
    if (!copy) { await this.removeQuietly([data, meta]); return; }
    s.copy = copy;
    s.last = 'ok';
  }

  /**
   * One half of the pair, never read past its cap: 'missing' when there is no entry, null when the entry is not a regular file (a symlink, a
   * device, a FIFO, a directory), is larger than `max` or cannot be read. lstat first, then an O_NOFOLLOW open checked again with fstat, so a
   * symlink to /dev/zero or a huge file is never read in full. A FIFO swapped in between lstat and open is opened O_NONBLOCK (so open cannot
   * block a libuv thread) and the fstat check rejects it. The buffer has the size of the file and one byte more, which shows a file that grew: a pack
   * keeps this buffer as long as the app runs.
   */
  private async readBounded(file: string, max: number): Promise<Buffer | 'missing' | null> {
    let st: fs.Stats;
    try { st = await fs.promises.lstat(file); } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : null; }
    if (!st.isFile() || st.size > max) return null;
    let fh: fs.promises.FileHandle;
    try { fh = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)); } catch { return null; }
    try {
      const fst = await fh.stat();
      if (!fst.isFile() || fst.size > max) return null;
      const buf = Buffer.alloc(fst.size + 1);
      let n = 0;
      for (;;) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
        if (bytesRead === 0) break;
        n += bytesRead;
        if (n > fst.size) return null; // grew after the stat
      }
      return buf.subarray(0, n);
    } catch { return null; } finally { await fh.close().catch(() => undefined); }
  }

  /**
   * Deletes the temp files writeFileAtomicAsync leaves when the app stops between a write and its rename: `<name>.json.<pid>.<hex>.tmp` and
   * `<name>.meta.json.<pid>.<hex>.tmp` of this name only. No `datasets/` (a 0.1.0 profile): nothing to do, and nothing is created.
   */
  private async removeTemps(name: FetchName): Promise<void> {
    let entries: string[];
    try { entries = await fs.promises.readdir(this.o.dir); } catch { return; }
    const heads = [`${name}.json`, `${name}.meta.json`];
    const temps = entries.filter(e => heads.some(h => e.startsWith(h) && TEMP_SUFFIX.test(e.slice(h.length))));
    await this.removeQuietly(temps.map(e => path.join(this.o.dir, e)));
  }

  private restore(name: FetchName, body: Buffer, metaText: string): Copy | null {
    let m: unknown;
    try { m = JSON.parse(metaText); } catch { return null; }
    if (!isObj(m) || !(m.etag === null || (typeof m.etag === 'string' && ETAG.test(m.etag))) || typeof m.fetchedAt !== 'number' || !Number.isFinite(m.fetchedAt) || m.fetchedAt < 0) return null;
    if (typeof m.sha256 !== 'string' || !SHA256.test(m.sha256) || m.sha256 !== sha256(body)) return null;
    const got = RULES[name].check(body);
    return got ? { data: got.data, body: got.table ? body : null, table: got.table, etag: m.etag as string | null, fetchedAt: m.fetchedAt, sha: m.sha256 } : null;
  }

  /**
   * The data, then its meta, each by writeFileAtomicAsync (a unique O_EXCL | O_NOFOLLOW temp file, fsync, a rename retried while Windows holds the
   * target, a directory fsync): a reader finds the old file or the new one, never part of one, and a meta never names data it does not match
   * (its sha256). A failure drops both halves (the copy in memory still answers until the app stops).
   */
  private async writePair(name: FetchName, body: Buffer, c: Copy): Promise<void> {
    try {
      await fs.promises.mkdir(this.o.dir, { recursive: true });
      await writeFileAtomicAsync(this.file(name), body);
      await writeFileAtomicAsync(this.metaFile(name), this.metaBytes(c));
    } catch { await this.removeQuietly([this.file(name), this.metaFile(name)]); }
  }

  /** After a 304 only the meta changes (the new fetchedAt). */
  private async writeMeta(name: FetchName, c: Copy): Promise<void> {
    try { await writeFileAtomicAsync(this.metaFile(name), this.metaBytes(c)); } catch { await this.removeQuietly([this.file(name), this.metaFile(name)]); }
  }

  private metaBytes(c: Copy): Buffer { return Buffer.from(JSON.stringify({ etag: c.etag, fetchedAt: c.fetchedAt, sha256: c.sha })); }

  private async removeQuietly(files: string[]): Promise<void> {
    for (const f of files) { try { await fs.promises.rm(f, { force: true }); } catch { /* best effort: the next load tries again */ } }
  }
}
