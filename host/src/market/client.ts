// The marketplace index client: fetches the signed head, verifies it with the index keys, fetches the catalog it names, caches
// the three files and re-verifies them at every load. No Electron: every effect goes through MarketClientDeps (wire.ts passes the real
// ones; selftest-market-client.ts fakes the clock and the timers and runs the real fetch and fs against test/fake-release/server.mjs).
// Trust, in this order, on every check (nothing here skips a step):
//  1. GET the head and its signature (fetchBounded: a byte cap and a time limit each, no query, no cookie, the fixed User-Agent);
//  2. verifyIndexHead: the minisign signature with the keys given (the index keys only: trustedKeys('index', ...)), the head parser, the
//     trusted comment against the parsed `generated` (indexformat.ts). Only now is any field of the head used;
//  3. anti-rollback against state.json `seen` and the head held in memory: an older `generated`, or the same `generated` with
//     another catalog hash, is `rollback`;
//  4. the catalog: the held one when the head names its hash and catalog.json on disk is it, else downloaded with the declared
//     size as the byte cap and checked against the head's size and SHA-256 (a mismatch is `verify_failed`) before one byte of it is parsed;
//     a catalog `generated` older than the newest one seen is `rollback` too;
//  5. the cache: catalog.json, then the signature and the head, then state.json `seen` last. Nothing is written before step 4 passed.
// At load() (local, synchronous, no request) the cached head and its signature are verified again with the keys and the cached catalog is
// matched to the head and parsed again: a cached file is never used on trust. A cache older than `seen` is not held.
// The ETag sent as If-None-Match is the held head's, kept in memory: set when a commit of that head succeeded, or at load from state.json
// when its `seen` names the head load verified. A 304 therefore confirms only the head the client holds (never one a failed write left).
// A private source's client (`etagless`) sends none and keeps none: a tag the source chose, sent back at every check and after a restart,
// would be a stable id of the install. One an earlier build stored is dropped at load.
// Fetch window (private sources only, the same clients): the sig and catalog requests start at most FETCH_WINDOW_MS after the head's 200
// arrived (a clock that went back refuses too). Past it nothing more is sent and the check ends `offline`, so a source cannot learn how long
// an install sat between its requests (a suspend, a network change). A held catalog needs only the sig request, so only that is checked.
// The held catalog is frozen all the way down: no consumer can drop or change a revocation.
// Freshness: a held head past `expires` (local clock) is stale: still held and still shown, its revocations still apply, installs
// are off. After `verify_failed`, `rollback`, `bad_index` or `too_large` (an index that fails a check of the trust chain)
// installs and updates stay off until a head verifies again (installGate); the block is kept in state.json `blocked` (restored by load(), so
// a restart does not lift it; a state.json held by another process at load keeps installs off until it reads) and cleared by a
// verified head or a 304 for the held one, never by a check that holds nothing.
// `admit` (admit.ts listingAdmit, passed by wire.ts: the names rule and device-name ids) drops listings from every catalog parsed, downloaded or cached.
// Schedule: one check when start() runs, then every 4 h after each check ends; after `verify_failed` one retry 10 min later, then 4 h.
// checkOn() false (the one "Check for updates" switch) sends nothing: no request from checkNow, no first check, a scheduled check skipped.
// checkChanged() (main.ts calls it when the app updater's setCheck changed the switch) acts at once: off ends a check in flight
// (nothing of it is written) and cancels the schedule; on runs one check now and arms the schedule again. Either way the listeners hear it
// (the Marketplace's "update checks are off" state comes and goes without a reload).
// Log: `MARKET <phase> [<reason>]` once per change, plus `MARKET catalog dropped=<n>` and `MARKET shots-dropped <n>`
// (versions whose screenshots were removed) once per catalog, write failures by code and
// `MARKET fetch_window step=<sig|catalog>` for a fetch window refusal; never a URL, a path, a time or a value from the index.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { fetchBounded, FetchError } from '../fetchbounded';
import type { MinisignKey } from '../minisign';
import { readJsonDetailed, writeFileAtomic } from '../atomicfile';
import type { ReadIO } from '../atomicfile';
import { SEMVER, isPluginId, readRegularFile } from '../manifest';
import { recordOf } from './records';
import type { InstallRecord } from './records';
import {
  INDEX_EVERY_MS, INDEX_RETRY_MS, INDEX_TIMEOUT_MS, MAX_CATALOG_BYTES, MAX_HEAD_BYTES, MAX_INDEX_SIG_BYTES,
  catalogMatches, isIndexTime, isRevocationReason, parseCatalog, verifyIndexHead, type Catalog, type IndexHead, type Listing,
} from './indexformat';

/** The fetch window of a private source's client: how long after the head's 200 the sig and catalog requests may still start. */
export const FETCH_WINDOW_MS = 60_000;

export type IndexError = 'offline' | 'unavailable' | 'verify_failed' | 'rollback' | 'bad_index' | 'too_large' | 'disk' | 'unconfigured';
/**
 * The verified index the client holds: `verifiedAt` is when a check last confirmed it (a verified download or a 304 for it); the catalog's
 * SHA-256 and declared size as the head names them.
 */
export type Held = { generated: string; expires: string; verifiedAt: number; catalogSha256: string; catalogSize: number };
export type IndexState =
  | { phase: 'idle' | 'checking'; held: Held | null }
  | { phase: 'ok'; held: Held; checkedAt: number }
  | { phase: 'stale'; held: Held; checkedAt: number | null }
  | { phase: 'error'; reason: IndexError; held: Held | null; checkedAt: number | null };
export type MarketClientDeps = {
  dir: string; keys: readonly MinisignKey[]; indexUrl: string | null; prefix: string; allowLoopbackHttp: boolean;
  userAgent: string; fetch: typeof fetchBounded; checkOn: () => boolean; now: () => number; later: (fn: () => void, ms: number) => () => void;
  /** parseCatalog's `admit`: a listing it refuses (or throws on) is dropped and counted in `dropped`. */
  admit?: (l: Listing) => boolean;
  /** The read seam of `<dir>/state.json` (tests: a file held by another process on Windows). */
  stateIO?: ReadIO;
  /**
   * A private source's client (market/sources.ts MarketSources): every listing of every catalog this client parses (downloaded
   * or cached) goes through `tag` before `admit` reads it and before the catalog is held. Null drops the listing, counted in `dropped` like
   * one `admit` refuses; so is one `tag` throws on.
   */
  tag?: (l: Listing) => Listing | null;
  /** A private source's id: this client's log lines read `MARKET source=<id> ...` (never a URL or a name). Another form reads `source=unknown`. */
  logTag?: string;
  /**
   * A private source's client (market/sources.ts MarketSources) uses no ETag: fetchIndex sends no If-None-Match, a commit stores none and
   * load() drops one an earlier build stored, so a source cannot hand an install a tag of its own and read it back. Every check then fetches
   * the head again (a 304 is never asked for), and no ETag is held in memory either. Absent: false (the official index keeps its ETag),
   * except that a client given `tag` is etagless all the same (fail closed).
   */
  etagless?: boolean;
};
/** Why a check closed the install gate until a head verifies again: state.json `blocked`. */
export type InstallBlock = 'verify_failed' | 'rollback' | 'bad_index' | 'too_large';
const BLOCKS: readonly InstallBlock[] = ['verify_failed', 'rollback', 'bad_index', 'too_large'];
const isBlock = (v: unknown): v is InstallBlock => (BLOCKS as readonly unknown[]).includes(v);
export type InstallGate = { ok: true } | { ok: false; reason: 'none' | 'stale' | InstallBlock };

/** The newest verified index: its head's `generated`, its catalog's SHA-256 and its catalog's own `generated` (anti-rollback). */
export type MarketSeen = { generated: string; catalog: string; catalogGenerated?: string };
/**
 * `<dir>/state.json`. `etag` is the held head's (never an `etagless` client's); `verifiedAt` when it was last confirmed; `blocked` why
 * installs are off until a head verifies again. Also here: `autoPlugins` (absent = on), `skipped`, `refused` (id -> a version the registry refused to load once
 * swapped in: not fetched by itself again until a newer one), `notifiedRevoked` (id -> the revoked version its notice was posted for),
 * `revocations` (the revocations applied) and `staged` (`dir`: the staged folder relative to `<userData>/plugins/staging`, '/'-separated,
 * `<random>/<id>`; the installer's recover() keeps that `<random>` folder; `dev`/`ino`: that folder's identity, which the crash repair at a
 * start asks of the installed folder; `prev` and `auto`, written right before its swap: the install record the swap replaces (null: none)
 * and whether the update applies by itself (its notice is owed), which that repair puts back and posts).
 */
export type MarketStateData = {
  etag?: string; seen?: MarketSeen; verifiedAt?: number; blocked?: InstallBlock; autoPlugins?: boolean; skipped?: Record<string, string>;
  refused?: Record<string, string>; notifiedRevoked?: Record<string, string>; staged?: Record<string, MarketStaged>; revocations?: MarketRevocations;
};
/** One staged plugin update in state.json. */
export type MarketStaged = { version: string; sha256: string; dir: string; dev?: string; ino?: string; prev?: InstallRecord | null; auto?: boolean };
/** One revocation as state.json keeps it (the catalog's, without its id: the key). */
export type RecordedRevocation = { versions: '*' | string[]; reason: string; date: string };
/**
 * The revocations Revocations applied (market/revocation.ts), with the head they came from (`generated`, the
 * catalog's SHA-256). They apply too while no fresh verified catalog at least that new is held, so a lost or refused cache never lifts one.
 */
export type MarketRevocations = { generated: string; catalog: string; list: Record<string, RecordedRevocation> };

const log = (line: string): void => { console.log(line); };
const LOG_TAG = /^[A-Za-z0-9_-]{1,32}$/;
/** A `MARKET ...` line of a private source's client (`tag`, its id): `MARKET source=<tag> ...`. Without a tag the line as it is. */
const tagLine = (line: string, tag: string | undefined): string =>
  tag === undefined ? line : line.replace(/^MARKET /, `MARKET source=${LOG_TAG.test(tag) ? tag : 'unknown'} `);
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[A-Z0-9_]{1,24}$/.test(c) ? c : 'error'; };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const SHA = /^[0-9a-f]{64}$/;
/** An entity tag as RFC 9110 writes it (strong or weak): never a control character, so it is safe to send back as If-None-Match. */
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]{0,200}"$/;
const isVersion = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && SEMVER.test(v);
const isId = (v: string): boolean => isPluginId(v);
/** The ETag a response carried, when it is one that may be sent back. */
const etagOf = (v: string | null | undefined): string | null => (typeof v === 'string' && ETAG.test(v) ? v : null);
/** Freezes a parsed JSON value and everything in it (no cycles: it came from JSON). */
function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); }
  return v;
}

/** The fetch results as the index client names them (the updater's updateErrorOf, with `bad_url` read as a broken index). */
export function indexErrorOf(e: FetchError): IndexError {
  switch (e) {
    case 'offline': case 'timeout': case 'not_public': return 'offline'; // not_public: the host answered only non-public addresses, so no connection was made
    case 'http_status': return 'unavailable';
    case 'bad_url': return 'bad_index';
    case 'too_large': return 'too_large';
  }
}

/** One log line per phase change: the phase and a reason, never a URL, a path or a value from the index. */
export function marketLogLine(s: IndexState): string {
  return s.phase === 'error' ? `MARKET error ${s.reason}` : `MARKET ${s.phase}`;
}

function readRecord<T>(v: unknown, ok: (k: string, x: unknown) => x is T): Record<string, T> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, T> = Object.create(null); // no inherited member answers a lookup by plugin id
  for (const [k, x] of Object.entries(v)) if (isId(k) && ok(k, x)) out[k] = x;
  return Object.keys(out).length > 0 ? out : undefined;
}
// A folder identity as market/records.ts keeps it (decimal strings; device 0 on Windows, inode never 0).
const isDev = (v: unknown): boolean => typeof v === 'string' && /^(0|[1-9]\d{0,19})$/.test(v);
const isIno = (v: unknown): boolean => typeof v === 'string' && /^[1-9]\d{0,19}$/.test(v);
const isStaged = (_k: string, x: unknown): x is MarketStaged =>
  isObj(x) && isVersion(x.version) && typeof x.sha256 === 'string' && SHA.test(x.sha256) && typeof x.dir === 'string' && x.dir.length > 0 && x.dir.length <= 255 && !x.dir.includes('\0')
  && ((x.dev === undefined && x.ino === undefined) || (isDev(x.dev) && isIno(x.ino)));
/** A staged entry isStaged accepted, with its known fields only: a `prev` that is no install record (nor null) or an `auto` that is no boolean reads as absent. */
function stagedCopy(x: MarketStaged): MarketStaged {
  const prev = x.prev === null ? null : recordOf(x.prev);
  return {
    version: x.version, sha256: x.sha256, dir: x.dir, ...(x.dev !== undefined && x.ino !== undefined ? { dev: x.dev, ino: x.ino } : {}),
    ...(x.prev === null || prev !== null ? { prev } : {}), ...(typeof x.auto === 'boolean' ? { auto: x.auto } : {}),
  };
}
// Every revocation parseRevocation accepts reads back: no cap on the versions (the catalog's size bounds them), the reason
// by the catalog's own rule (code points, not UTF-16 units).
const isRecordedRevocation = (_k: string, x: unknown): x is RecordedRevocation =>
  isObj(x) && (x.versions === '*' || (Array.isArray(x.versions) && x.versions.length >= 1 && x.versions.every(isVersion)))
  && isRevocationReason(x.reason) && typeof x.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.date);
/** state.json `revocations`: a malformed head reads as absent; an entry that is malformed is left out (its key or its value). */
function readRevocations(v: unknown): MarketRevocations | undefined {
  if (!isObj(v) || !isIndexTime(v.generated) || typeof v.catalog !== 'string' || !SHA.test(v.catalog) || !isObj(v.list)) return undefined;
  const list = readRecord(v.list, isRecordedRevocation) ?? Object.create(null) as Record<string, RecordedRevocation>;
  for (const k of Object.keys(list)) { const r = list[k]; list[k] = { versions: r.versions === '*' ? '*' : [...r.versions], reason: r.reason, date: r.date }; }
  return { generated: v.generated, catalog: v.catalog, list };
}

/**
 * What read() found: `ok` or `missing` (the fields are the file's), `busy` (held by another process on Windows: the
 * fields are unknown, never an empty file) or `quarantined` (corrupt, moved aside: what it held is unknown). A caller that would remove or write
 * over something because a field is absent acts only on `ok` or `missing`.
 */
export type MarketStateStatus = 'ok' | 'missing' | 'busy' | 'quarantined';
export type MarketStateRead = MarketStateData & { status: MarketStateStatus };

/** `<dir>/state.json`: read with every known field checked (a malformed field reads as absent), patched atomically. */
export class MarketStateFile {
  /** `io`: the read seam (tests: a file held by another process on Windows). `logTag`: a private source's id, for its log line (tagLine). */
  constructor(private readonly file: string, private readonly io?: ReadIO, private readonly logTag?: string) {}

  read(): MarketStateRead {
    const r = readJsonDetailed(this.file, isObj, this.io);
    const v = r.status === 'ok' && isObj(r.value) ? r.value : {};
    const out: MarketStateRead = { status: r.status };
    if (typeof v.etag === 'string' && ETAG.test(v.etag)) out.etag = v.etag;
    const s = v.seen;
    if (isObj(s) && isIndexTime(s.generated) && typeof s.catalog === 'string' && SHA.test(s.catalog)) {
      out.seen = { generated: s.generated, catalog: s.catalog };
      if (isIndexTime(s.catalogGenerated)) out.seen.catalogGenerated = s.catalogGenerated;
    }
    if (typeof v.verifiedAt === 'number' && Number.isFinite(v.verifiedAt)) out.verifiedAt = v.verifiedAt;
    if (isBlock(v.blocked)) out.blocked = v.blocked;
    if (typeof v.autoPlugins === 'boolean') out.autoPlugins = v.autoPlugins;
    const skipped = readRecord(v.skipped, (_k, x): x is string => isVersion(x));
    if (skipped) out.skipped = skipped;
    const refused = readRecord(v.refused, (_k, x): x is string => isVersion(x));
    if (refused) out.refused = refused;
    const notified = readRecord(v.notifiedRevoked, (_k, x): x is string => isVersion(x) || x === '*');
    if (notified) out.notifiedRevoked = notified;
    const staged = readRecord(v.staged, isStaged);
    if (staged) { for (const k of Object.keys(staged)) staged[k] = stagedCopy(staged[k]); out.staged = staged; }
    const revocations = readRevocations(v.revocations);
    if (revocations) out.revocations = revocations;
    return out;
  }

  /**
   * Merges `p` into the file (keys it does not know are kept; a key given as undefined is removed) and writes it atomically. False when
   * it could not be written, or when the file is held by another process (Windows): a good file is never replaced by a partial one.
   */
  patch(p: Partial<MarketStateData>): boolean {
    try {
      const r = readJsonDetailed(this.file, isObj, this.io);
      if (r.status === 'busy') return false;
      const v: Record<string, unknown> = { ...(r.status === 'ok' && isObj(r.value) ? r.value : {}), ...p }; // JSON leaves out a key set to undefined
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileAtomic(this.file, JSON.stringify(v, null, 2) + '\n');
      return true;
    } catch (e) { log(tagLine(`MARKET state_write_failed ${codeOf(e)}`, this.logTag)); return false; }
  }
}

/** A cached file, read with its cap (no link followed, a regular file only), or null. */
function readCached(file: string, max: number): Buffer | null {
  try { const b = readRegularFile(file, 'market cache', max, m => new Error(m)); return b.length > 0 ? b : null; } catch { return null; }
}

const seenOf = (head: IndexHead, catalog: Catalog): MarketSeen => ({ generated: head.generated, catalog: head.catalog.sha256, catalogGenerated: catalog.generated });
/** 'rollback' when the head is behind `floor`, 'same' when it is the floor's index, 'newer' otherwise. */
function headVersus(head: IndexHead, floor: MarketSeen | null): 'rollback' | 'same' | 'newer' {
  if (!floor) return 'newer';
  const g = Date.parse(head.generated), f = Date.parse(floor.generated);
  if (g < f) return 'rollback';
  if (g === f) return head.catalog.sha256 === floor.catalog ? 'same' : 'rollback';
  return 'newer';
}
/** A catalog older than the newest catalog seen(a re-signed head may name an older catalog, never one older than seen). */
const catalogBehind = (catalog: Catalog, floor: MarketSeen | null): boolean =>
  !!floor?.catalogGenerated && Date.parse(catalog.generated) < Date.parse(floor.catalogGenerated);

type Fresh = { head: IndexHead; headBytes: Buffer; sigText: string; catalog: Catalog; catBytes: Buffer | null; etag: string | null };
type Outcome = { kind: 'fresh'; x: Fresh } | { kind: 'not_modified' } | { kind: 'error'; reason: IndexError };

export class MarketClient {
  private st: IndexState = { phase: 'idle', held: null };
  private held: Held | null = null;
  private cat: Catalog | null = null;
  private heldSeen: MarketSeen | null = null; // `seen` of the held index (the floor when state.json lost it)
  private etag: string | null = null; // the held head's ETag: sent as If-None-Match, so a 304 can confirm only the head held
  private blocked: InstallBlock | null = null; // installs off until a head verifies again
  private blockUnsaved = false; // state.json `blocked` may differ from `blocked` (its write failed): written again at the next set()
  private blockUnknown = false; // state.json was held by another process at load: its `blocked` is read again (installGate) before installs open
  private blockTriedAt = 0;
  private loaded = false;
  private started = false;
  private stopped = false;
  private retryUsed = false;
  private cycleP: Promise<IndexState> | null = null;
  private cycleGen = 0; // the checkGen the check in flight started under
  private checkGen = 0; // goes up when the switch goes off: a check started before changes nothing after its fetch
  private tickCancel: (() => void) | null = null; // the next scheduled check
  private fetchAbort: AbortController | null = null;
  private readonly cancels = new Set<() => void>();
  private readonly listeners = new Set<(s: IndexState) => void>();
  private told = 0; // how many times the listeners were told (checkChanged tells them once when no check did)
  private readonly store: MarketStateFile;
  private readonly files: { head: string; sig: string; catalog: string };
  /** Fail closed: `etagless`, or any client given `tag` (every private source's, `make` and `trial`; the official one never is). */
  private readonly noEtag: boolean;

  constructor(private readonly d: MarketClientDeps) {
    this.noEtag = d.etagless === true || d.tag !== undefined;
    this.store = new MarketStateFile(path.join(d.dir, 'state.json'), d.stateIO, d.logTag);
    this.files = { head: path.join(d.dir, 'index.json'), sig: path.join(d.dir, 'index.json.minisig'), catalog: path.join(d.dir, 'catalog.json') };
  }

  /** The state; a held head that expired since it was last checked reads as stale. */
  state(): IndexState {
    const s = this.st;
    if ((s.phase === 'ok' || s.phase === 'idle') && s.held && this.expired(s.held)) return copy({ phase: 'stale', held: s.held, checkedAt: s.phase === 'ok' ? s.checkedAt : null });
    return copy(s);
  }
  /** The verified catalog held (fresh, stale, or kept after a failed check), or null; frozen. Its revocations apply in every one of those. */
  catalog(): Catalog | null { return this.cat; }
  /** The marketplace shows only while a verified catalog is held. */
  visible(): boolean { return this.held !== null; }
  onChange(fn: (s: IndexState) => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }

  /** The "Check for updates" switch as this client reads it (off: no request; a switch that throws reads as off). */
  checksOn(): boolean { return this.checkOn(); }

  /** An install's first precondition: a verified catalog, no failed verify, rollback, broken or oversized index since, not past `expires`. */
  installGate(): InstallGate {
    if (!this.held) return { ok: false, reason: 'none' };
    if (this.blockUnknown && !this.readBlock()) return { ok: false, reason: 'none' }; // fail closed until state.json reads
    if (this.blocked) return { ok: false, reason: this.blocked };
    if (this.expired(this.held)) return { ok: false, reason: 'stale' };
    return { ok: true };
  }

  /** The cache, verified again (local only, no request). Runs once; main.ts calls it before any plugin starts. */
  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (this.d.keys.length > 0) this.loadCache();
    if (this.noEtag) this.dropEtag();
    this.blockUnknown = true;
    this.readBlock(); // a block of an earlier run still holds (any InstallBlock)
    if (!this.configured()) this.set({ phase: 'error', reason: 'unconfigured', held: this.held, checkedAt: null });
    else if (this.held && this.expired(this.held)) this.set({ phase: 'stale', held: this.held, checkedAt: null });
    else this.set({ phase: 'idle', held: this.held });
  }

  /** The first check now(main.ts calls it right after the registry's discovery), then the schedule. Nothing when unconfigured or off. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.load();
    if (!this.configured() || !this.checkOn()) return;
    this.tick();
  }

  /**
   * The "Check for updates" switch changed (main.ts: the app updater's setCheck, through market/wire.ts UpdateCheckSwitch);
   * checkOn() tells which way. Off: the schedule is cancelled and a check in flight ends at once (its requests are aborted, nothing of it is
   * written, the held index stays); checkNow sends nothing until it is on. On: one check now, then the schedule (also when start() found the
   * switch off). No check before start(), after stop() or while unconfigured. The listeners hear every call but after stop():
   * the state a check set, or else the state as it is (no log line: the phase did not change), so a view that shows the switch is drawn again.
   */
  checkChanged(): void {
    if (this.stopped) return;
    const told = this.told;
    if (this.started && !this.checkOn()) {
      this.checkGen++;
      this.tickCancel?.();
      this.tickCancel = null;
      this.fetchAbort?.abort();
      if (this.st.phase === 'checking') this.set({ phase: 'idle', held: this.held });
    } else if (this.started && this.configured()) this.tick();
    if (this.told === told) this.tell(this.st);
  }

  /** Cancels the schedule and ends a check in flight at once (nothing of it is written). The held index stays. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const c of this.cancels) { try { c(); } catch { /* gone */ } }
    this.cancels.clear();
    this.fetchAbort?.abort();
    if (this.st.phase === 'checking') this.set({ phase: 'idle', held: this.held });
  }

  /** One check now; concurrent calls share one run. Sends nothing when stopped, unconfigured or switched off. */
  async checkNow(): Promise<IndexState> {
    this.load();
    if (this.stopped || !this.configured() || !this.checkOn()) return this.state();
    return this.cycle();
  }

  // ---- internals ---------------------------------------------------------------------------------------------------------------

  private parseOpts(): { prefix: string; tag?: (l: Listing) => Listing | null; admit?: (l: Listing) => boolean } {
    return { prefix: this.d.prefix, ...(this.d.tag ? { tag: this.d.tag } : {}), ...(this.d.admit ? { admit: this.d.admit } : {}) };
  }

  /** parseCatalog with this client's prefix, `tag` (a private source's listings go through it first) and `admit` (it reads what `tag` made). */
  private parse(bytes: Buffer, head: IndexHead): Catalog {
    return parseCatalog(bytes, head, this.parseOpts());
  }

  private log(line: string): void { log(tagLine(line, this.d.logTag)); }

  private configured(): boolean {
    return this.d.keys.length > 0 && this.d.indexUrl !== null && this.d.indexUrl === `${this.d.prefix}index.json`;
  }
  private checkOn(): boolean { try { return this.d.checkOn() === true; } catch { return false; } }
  private expired(h: Held): boolean { return this.d.now() > Date.parse(h.expires); }

  private set(s: IndexState): void {
    if (this.blockUnsaved) this.saveBlock(); // a block (or its lift) that could not be written is tried again
    this.st = s;
    this.log(marketLogLine(s)); // every set() is a change of phase or reason
    this.tell(s);
  }
  /** The listeners, with a copy of `s`. */
  private tell(s: IndexState): void {
    this.told++;
    for (const fn of [...this.listeners]) { try { fn(copy(s)); } catch { /* a listener must not break the client */ } }
  }

  /**
   * state.json `blocked` into memory while it is unknown (a busy read is no lifted block). True once read (ok, missing, or
   * quarantined: what a corrupt file held is gone). While it is held, one read a second at most (each busy read waits for the file).
   */
  private readBlock(): boolean {
    if (!this.blockUnknown) return true;
    const now = this.d.now();
    if (this.blockTriedAt !== 0 && now - this.blockTriedAt < 1000) return false;
    this.blockTriedAt = now;
    const r = this.store.read();
    if (r.status === 'busy') { this.log('MARKET state_busy'); return false; }
    this.blocked = r.blocked ?? null;
    this.blockUnknown = false;
    return true;
  }
  /** `blocked` to state.json (a lift removes the key) with `extra`; a failed write leaves it pending for the next set(). */
  private saveBlock(extra: Partial<MarketStateData> = {}): void {
    this.blockUnsaved = !this.store.patch({ ...extra, blocked: this.blocked ?? undefined });
  }

  /** An etagless client's state.json loses an ETag an earlier build stored (held by another process: kept until the next load, never sent). */
  private dropEtag(): void {
    const s = this.store.read();
    if (s.status === 'ok' && s.etag !== undefined) this.store.patch({ etag: undefined });
  }

  /** A timer that stop() cancels; the returned function cancels it alone. */
  private schedule(fn: () => void, ms: number): () => void {
    if (this.stopped) return () => {};
    let cancel: () => void = () => {};
    cancel = this.d.later(() => { this.cancels.delete(cancel); fn(); }, ms);
    this.cancels.add(cancel);
    return () => { this.cancels.delete(cancel); cancel(); };
  }

  /**
   * One check now, then the next 4 h after it ended (10 min after a first verify_failed). Switched off by the time it comes (without
   * checkChanged: the switch read again), it sends nothing and the schedule goes on. Never two schedules: a pending tick goes first, and a
   * check the switch ended sets none.
   */
  private tick(): void {
    this.tickCancel?.();
    this.tickCancel = null;
    if (this.stopped) return;
    if (!this.checkOn()) { this.next(INDEX_EVERY_MS); return; }
    const g = this.checkGen;
    void this.cycle().then(s => {
      if (this.stopped || g !== this.checkGen) return; // switched off meanwhile: checkChanged cancelled the schedule (on again: a new tick)
      const failed = s.phase === 'error' && s.reason === 'verify_failed';
      let ms = INDEX_EVERY_MS;
      if (failed && !this.retryUsed) { this.retryUsed = true; ms = INDEX_RETRY_MS; } else if (!failed) this.retryUsed = false;
      this.next(ms);
    });
  }
  private next(ms: number): void { this.tickCancel?.(); this.tickCancel = this.schedule(() => { this.tickCancel = null; this.tick(); }, ms); }

  /** The cached head, signature and catalog, verified as on a download; held only when not behind `seen`. */
  private loadCache(): void {
    const head = readCached(this.files.head, MAX_HEAD_BYTES), sig = readCached(this.files.sig, MAX_INDEX_SIG_BYTES), cat = readCached(this.files.catalog, MAX_CATALOG_BYTES);
    if (!head && !sig && !cat) return; // no cache yet
    const refuse = (): void => { this.log('MARKET cache_refused'); };
    if (!head || !sig || !cat) return refuse();
    const v = verifyIndexHead(head, sig.toString('utf8'), this.d.keys, this.d.prefix);
    if (!v.ok) return refuse();
    let catalog: Catalog;
    try { catalog = this.parse(cat, v.head); } catch { return refuse(); } // its size and SHA-256 against the head first
    const s = this.store.read();
    if (headVersus(v.head, s.seen ?? null) === 'rollback' || catalogBehind(catalog, s.seen ?? null)) return refuse();
    const seen = seenOf(v.head, catalog);
    // The cache is newer than `seen` (a run ended between the cache and state.json): `seen` catches up, so the floor never falls back.
    // state.json's ETag stands for this head only when its `seen` already named it (commit clears the ETag before it writes a new head).
    // The same `generated` is the same head: headVersus refused one with another catalog above.
    const named = s.seen?.generated === seen.generated;
    if (!s.seen || s.seen.generated !== seen.generated || s.seen.catalogGenerated !== seen.catalogGenerated) this.store.patch({ seen });
    let verifiedAt = s.verifiedAt;
    if (verifiedAt === undefined) { try { verifiedAt = fs.statSync(this.files.head).mtimeMs; } catch { verifiedAt = this.d.now(); } }
    this.adopt(v.head, catalog, verifiedAt, named && !this.noEtag ? etagOf(s.etag) : null);
  }

  /** Holds a verified head and its catalog (frozen); `etag` is that head's, or null when none was stored for it. */
  private adopt(head: IndexHead, catalog: Catalog, verifiedAt: number, etag: string | null): void {
    const fresh = !this.cat || this.held?.catalogSha256 !== head.catalog.sha256;
    if (catalog.dropped > 0 && fresh) this.log(`MARKET catalog dropped=${catalog.dropped}`);
    if (catalog.shotsDropped > 0 && fresh) this.log(`MARKET shots-dropped ${catalog.shotsDropped}`);
    this.held = { generated: head.generated, expires: head.expires, verifiedAt, catalogSha256: head.catalog.sha256, catalogSize: head.catalog.size };
    this.cat = deepFreeze(catalog);
    this.heldSeen = seenOf(head, catalog);
    this.etag = etag;
  }

  private cycle(): Promise<IndexState> {
    if (this.cycleP) {
      if (this.cycleGen === this.checkGen) return this.cycleP;
      // The check in flight is one the switch ended (off, then on again before it settled): a new one runs once it has.
      return this.cycleP.then(() => (this.stopped || !this.checkOn() ? this.state() : this.cycle()));
    }
    const g = this.checkGen;
    this.cycleGen = g;
    const p = this.runCheck(g).catch((e: unknown): IndexState => {
      this.log(`MARKET check_failed ${codeOf(e)}`); // a bug or an fs throw: never a crash, never a message (it may carry a path)
      if (!this.stopped && g === this.checkGen) this.set({ phase: 'error', reason: 'disk', held: this.held, checkedAt: this.d.now() });
      return this.state();
    }).finally(() => { if (this.cycleP === p) this.cycleP = null; });
    this.cycleP = p;
    return p;
  }

  private async runCheck(g: number): Promise<IndexState> {
    this.set({ phase: 'checking', held: this.held });
    const ac = new AbortController();
    this.fetchAbort = ac;
    let r: Outcome;
    try { r = await this.fetchIndex(ac.signal); } finally { if (this.fetchAbort === ac) this.fetchAbort = null; }
    if (this.stopped || g !== this.checkGen) return this.state(); // stop() or the switch turned off ended it: nothing changes, nothing is written
    const now = this.d.now();
    if (r.kind === 'error') {
      if (isBlock(r.reason)) {
        this.blocked = r.reason;
        this.blockUnknown = false; // a check decided it: what state.json held before no longer matters
        if (this.held) this.saveBlock(); // with nothing held there is nothing to install from (and nothing is written)
      }
      this.set({ phase: 'error', reason: r.reason, held: this.held, checkedAt: now });
      return this.state();
    }
    if (r.kind === 'not_modified') {
      // A 304 answers only a request that named the held head's ETag: the server still serves the head this client verified.
      const h = this.held!;
      this.held = { ...h, verifiedAt: now };
      this.blocked = null;
      this.blockUnknown = false; // a check decided it: what state.json held before no longer matters
      this.saveBlock({ verifiedAt: now });
      return this.settle(now);
    }
    const written = this.commit(r.x, now);
    // Verified: its revocations apply even when the cache could not be written. Its ETag only when stored with it: after a failed write
    // state.json may still carry the previous head's ETag, and the next request sends none.
    this.adopt(r.x.head, r.x.catalog, now, written && !this.noEtag ? etagOf(r.x.etag) : null);
    this.blocked = null;
    this.blockUnknown = false; // a check decided it: what state.json held before no longer matters
    // The commit wrote the lift with the head; a commit that failed leaves state.json as it was, so a block written before holds at the next
    // start (it fails closed) until a head is committed, and no block that is still pending is written over the head just verified.
    this.blockUnsaved = false;
    if (!written) { this.set({ phase: 'error', reason: 'disk', held: this.held, checkedAt: now }); return this.state(); }
    return this.settle(now);
  }

  private settle(now: number): IndexState {
    const h = this.held!;
    this.set(this.expired(h) ? { phase: 'stale', held: h, checkedAt: now } : { phase: 'ok', held: h, checkedAt: now });
    return this.state();
  }

  /** Steps 1-4 of the trust chain: a verified head and its catalog, a 304 for the held head, or the error to show. */
  private async fetchIndex(signal: AbortSignal): Promise<Outcome> {
    const url = this.d.indexUrl!;
    const opts = (maxBytes: number) => ({ maxBytes, timeoutMs: INDEX_TIMEOUT_MS, userAgent: this.d.userAgent, allowLoopbackHttp: this.d.allowLoopbackHttp, signal });
    const st = this.store.read();
    // The held head's own (memory, never state.json): a 304 must stand for the head held. An etagless client sends none.
    const etag = this.held && !this.noEtag ? this.etag : null;
    const hr = await this.d.fetch(url, { ...opts(MAX_HEAD_BYTES), etag });
    if (!hr.ok) return { kind: 'error', reason: indexErrorOf(hr.error) };
    if (hr.status === 304) return etag && this.held ? { kind: 'not_modified' } : { kind: 'error', reason: 'unavailable' };
    // The fetch window (private sources only): measured from the head's 200, checked before each later request starts.
    const t0 = this.d.now();
    const late = (step: 'sig' | 'catalog'): boolean => {
      if (!this.noEtag) return false;
      const age = this.d.now() - t0;
      if (age >= 0 && age <= FETCH_WINDOW_MS) return false;
      this.log(`MARKET fetch_window step=${step}`);
      return true;
    };
    if (late('sig')) return { kind: 'error', reason: 'offline' };
    const sr = await this.d.fetch(`${url}.minisig`, opts(MAX_INDEX_SIG_BYTES));
    if (!sr.ok) return { kind: 'error', reason: indexErrorOf(sr.error) };
    if (sr.status !== 200) return { kind: 'error', reason: 'unavailable' };
    const sigText = sr.body.toString('utf8');
    const v = verifyIndexHead(hr.body, sigText, this.d.keys, this.d.prefix);
    if (!v.ok) return { kind: 'error', reason: v.reason };
    const head = v.head;
    const floors = [st.seen ?? null, this.heldSeen];
    if (floors.some(f => headVersus(head, f) === 'rollback')) return { kind: 'error', reason: 'rollback' };
    let catalog: Catalog, catBytes: Buffer | null = null;
    // The same catalog (its SHA-256 and its declared size): not downloaded again, while catalog.json on disk is that catalog. A copy that is
    // not (a write that failed, a file lost or damaged since) is fetched again, so the commit writes it.
    if (this.held && this.cat && this.held.catalogSha256 === head.catalog.sha256 && this.held.catalogSize === head.catalog.size && this.catalogCached(head)) catalog = this.cat;
    else {
      if (late('catalog')) return { kind: 'error', reason: 'offline' };
      const cr = await this.d.fetch(head.catalog.url, opts(head.catalog.size)); // the declared size is the cap: a longer body is too_large
      if (!cr.ok) return { kind: 'error', reason: indexErrorOf(cr.error) };
      if (cr.status !== 200) return { kind: 'error', reason: 'unavailable' };
      if (!catalogMatches(cr.body, head)) return { kind: 'error', reason: 'verify_failed' };
      try { catalog = this.parse(cr.body, head); }
      catch (e) { return { kind: 'error', reason: (e as { code?: unknown })?.code === 'too_large' ? 'too_large' : 'bad_index' }; }
      catBytes = cr.body;
    }
    if (floors.some(f => catalogBehind(catalog, f))) return { kind: 'error', reason: 'rollback' };
    return { kind: 'fresh', x: { head, headBytes: hr.body, sigText, catalog, catBytes, etag: hr.etag } };
  }

  /** catalog.json on disk is the catalog `head` names (its size and SHA-256). */
  private catalogCached(head: IndexHead): boolean {
    const b = readCached(this.files.catalog, MAX_CATALOG_BYTES);
    return b !== null && catalogMatches(b, head);
  }

  /**
   * Step 5: the old ETag goes first (it must never stand for the new head), then catalog.json, the signature, the head, `seen` last. An
   * etagless client stores no ETag.
   */
  private commit(x: Fresh, now: number): boolean {
    try {
      fs.mkdirSync(this.d.dir, { recursive: true });
      if (this.store.read().etag !== undefined && !this.store.patch({ etag: undefined })) return false;
      if (x.catBytes) writeFileAtomic(this.files.catalog, x.catBytes);
      writeFileAtomic(this.files.sig, x.sigText);
      writeFileAtomic(this.files.head, x.headBytes);
    } catch (e) { this.log(`MARKET cache_write_failed ${codeOf(e)}`); return false; }
    return this.store.patch({ seen: seenOf(x.head, x.catalog), etag: this.noEtag ? undefined : etagOf(x.etag) ?? undefined, verifiedAt: now, blocked: undefined });
  }
}

function copy(s: IndexState): IndexState { return { ...s, held: s.held ? { ...s.held } : null } as IndexState; }
