// Marketplace screenshots: the host fetches a listing's screenshots from the index mirror on demand,
// checks them against the signed catalog, keeps them on disk and hands them out as data: URLs (the host page's CSP stays img-src 'self' data:).
// Modelled on Portraits (portraits.ts): in-flight dedupe, a negative cache, atomic writes, a cache folder.
// - Which shots: the newest version (by semver) of a listing in the official catalog. The fetcher reads that catalog only, so a private
//   source's listing, which lives in its own catalog, is never found here; the RPC refuses a `sourceId` before this.
//   An unknown id, no held catalog, or an index past the version's list rejects with the `not_found` code, which the RPC passes on as it
//   stands; every other problem (network, disk, a refused file) is the value `{state: 'failed'}`, never a throw.
// - Where from: only `${prefix}shots/<sha256>.<png|webp>`, the name matching the item's sha256. The prefix is MARKET_URL_PREFIX; a test build
//   that allows loopback http (marketConfig) may pass its own index folder. Fetched with the bounded helper (HTTPS only, the fixed User-Agent,
//   no cookies, no query), a byte cap equal to the declared size and a 15 s limit.
// - Checks (on bytes from the network and from the cache alike): the size equals the declared size (at most SHOT_MAX_BYTES), the SHA-256
//   equals the declared one, and sniffShot's type and sides equal the declared extension and sides (sniffShot never sees a name, so the
//   type check is here). The data: URL's MIME type is the sniffed type.
// - When: the cache is always read. A fetch happens only when update checks are on, the listing was allowed with allow(id) (a gesture;
//   the set lasts until the switch value changes or the app quits), or the call passes `allowed` (the product always passes false; the parameter exists for the selftests' direct calls). Otherwise an uncached shot is `off`.
// - Cache: `<dir>/<sha256>.<ext>`, read through one descriptor opened without following a link (POSIX; lstat only on Windows); a file
//   that fails a check is deleted (and fetched again when a fetch is allowed); a hit touches its mtime through that descriptor (POSIX), or
//   by path after the checks pass (Windows, where the read-only descriptor cannot set times; like the open there, it follows a link swapped
//   in after the lstat); after each write the folder's shot files are trimmed to SHOT_CACHE_BYTES, oldest mtime first, and a crashed write's
//   temp files older than 60 s go. Other files are never touched.
// - Logs: `MARKET shot-ok` (a fetched shot passed and was served) and `MARKET shot-failed <why>`; never a URL, sha, path, id or time.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeFileAtomic } from '../atomicfile';
import { TEST_BUILD } from '../buildinfo';
import { coded } from '../errors';
import type { FetchError, FetchResult, fetchBounded } from '../fetchbounded';
import { newestVersion } from './versions';
import { MARKET_URL_PREFIX, SHOT_MAX_BYTES, SHOT_NAME_RE, type Catalog, type Listing, type ListingShot } from './indexformat';
import { sniffShot } from './shotimage';

export const SHOT_CACHE_BYTES = 33_554_432, SHOT_TIMEOUT_MS = 15_000, SHOT_NEGATIVE_MS = 60_000, SHOT_TMP_STALE_MS = 60_000;
/** A temp file of writeFileAtomic for a shot file: `<shot name>.<pid>.<12 hex>.tmp`. */
export const SHOT_TMP_RE = new RegExp(`^${SHOT_NAME_RE.source.slice(1, -1)}\\.\\d+\\.[0-9a-f]{12}\\.tmp$`);

export type ShotReply = { state: 'ok'; url: string } | { state: 'off' } | { state: 'failed' };
export type MarketShotsDeps = {
  fetch: typeof fetchBounded; dir: string; now: () => number; userAgent: string; allowLoopbackHttp: boolean;
  /** The live update-check switch. */
  checkOn: () => boolean;
  /** The held official catalog, or null. */
  catalog: () => Catalog | null;
  /** The index folder (marketConfig's prefix); used only in a test build with allowLoopbackHttp, else MARKET_URL_PREFIX. */
  prefix?: string;
  /** Where the two log lines go (console.log by default). */
  log?: (line: string) => void;
};

type Refusal = 'size' | 'hash' | 'header' | 'type' | 'sides';
type Declared = { shot: ListingShot; name: string; ext: 'png' | 'webp'; key: string };

const FAILED: ShotReply = { state: 'failed' }, OFF: ShotReply = { state: 'off' };

export class MarketShots {
  private failedAt = new Map<string, number>();
  private inflight = new Map<string, Promise<ShotReply>>();
  private allowed = new Set<string>();
  private lastCheck: boolean;
  constructor(private readonly d: MarketShotsDeps) { this.lastCheck = this.readCheck(); }

  /**
   * Allows fetches for an official listing until the switch value changes or the app quits (the Load screenshots gesture). False, and
   * nothing allowed, for an id that is not an official listing of the held catalog.
   */
  allow(id: string): boolean {
    this.sync();
    if (!this.listing(id)) return false;
    this.allowed.add(id);
    return true;
  }

  /** The switch changed: every allow() is forgotten. get() and allow() also notice a change on their own; this call covers a double toggle. */
  checkChanged(): void { this.lastCheck = this.readCheck(); this.allowed.clear(); }

  /**
   * The shot at `index` of listing `id`'s newest version. Rejects with the `not_found` code when there is no such shot (see the header);
   * resolves `ok` with a data: URL, `off` (not cached, no fetch allowed) or `failed` otherwise.
   * `allowed` is always false in the product (registerMarket never forwards a page value); the parameter is for the selftests' direct calls.
   */
  async get(id: string, index: number, allowed: boolean): Promise<ShotReply> {
    const shot = this.lookup(id, index);
    this.sync();
    try { return await this.load(id, shot, allowed); }
    catch { this.log('MARKET shot-failed internal'); return FAILED; }
  }

  private log(line: string): void { (this.d.log ?? ((l: string) => { console.log(l); }))(line); }
  private readCheck(): boolean { try { return this.d.checkOn() === true; } catch { return false; } }
  private sync(): void { if (this.readCheck() !== this.lastCheck) this.checkChanged(); }

  private listing(id: string): Listing | null {
    let c: Catalog | null;
    try { c = this.d.catalog(); } catch { c = null; }
    const l = c?.plugins.find(p => p.id === id);
    return l && l.versions.length > 0 ? l : null;
  }

  private lookup(id: string, index: number): ListingShot {
    const l = typeof id === 'string' ? this.listing(id) : null;
    if (!l) throw coded('not_found', 'listing');
    const shot = Number.isInteger(index) && index >= 0 ? newestVersion(l).screenshots?.[index] : undefined;
    if (!shot) throw coded('not_found', 'screenshot');
    return shot;
  }

  private prefix(): string { return TEST_BUILD && this.d.allowLoopbackHttp && this.d.prefix !== undefined ? this.d.prefix : MARKET_URL_PREFIX; }

  /** The item's file name and type when its URL is a mirror URL under the prefix named by its own sha256, and its size is in range; else null. */
  private declared(shot: ListingShot): Declared | null {
    const base = `${this.prefix()}shots/`;
    if (typeof shot.url !== 'string' || !shot.url.startsWith(base)) return null;
    const name = shot.url.slice(base.length);
    if (!SHOT_NAME_RE.test(name) || name.slice(0, 64) !== shot.sha256) return null;
    if (!Number.isSafeInteger(shot.size) || shot.size < 1 || shot.size > SHOT_MAX_BYTES) return null;
    return { shot, name, ext: name.endsWith('.png') ? 'png' : 'webp', key: `${name} ${shot.size} ${shot.width}x${shot.height}` };
  }

  /** Null when the bytes are the declared shot, else the first failed check. */
  private refusal(b: Buffer, d: Declared): Refusal | null {
    if (b.length !== d.shot.size) return 'size';
    if (crypto.createHash('sha256').update(b).digest('hex') !== d.shot.sha256) return 'hash';
    const s = sniffShot(b);
    if (!s) return 'header';
    if (s.type !== d.ext) return 'type';
    if (s.width !== d.shot.width || s.height !== d.shot.height) return 'sides';
    return null;
  }

  private file(d: Declared): string { return path.join(this.d.dir, d.name); }
  private remove(f: string): void { try { fs.rmSync(f, { force: true }); } catch { /* left for the next read or trim */ } }

  /** The cached bytes when the file passes every check (its mtime is touched), else null; a file that fails is deleted. */
  private readCache(d: Declared): Buffer | null {
    const f = this.file(d);
    let st: fs.Stats;
    try { st = fs.lstatSync(f); } catch { return null; }
    if (st.isFile() && st.size === d.shot.size) {   // another size is never read (declared() caps the size at SHOT_MAX_BYTES)
      const b = readExact(f, d.shot.size, x => this.refusal(x, d) === null, this.d.now() / 1000);
      if (b === 'miss') return null;
      if (b !== null) return b;
    }
    this.remove(f);
    this.log('MARKET shot-failed cache');
    return null;
  }

  private async load(id: string, shot: ListingShot, allowed: boolean): Promise<ShotReply> {
    const d = this.declared(shot);
    if (!d) { this.log('MARKET shot-failed url'); return FAILED; }
    const hit = this.readCache(d);
    if (hit) return dataUrl(hit, d.ext);
    if (!(allowed === true || this.readCheck() || this.allowed.has(id))) return OFF;
    const failed = this.failedAt.get(d.key);
    if (failed !== undefined && this.d.now() - failed < SHOT_NEGATIVE_MS) return FAILED;
    const on = this.inflight.get(d.key);
    if (on) return on;
    const p: Promise<ShotReply> = this.fetchOne(d).finally(() => { if (this.inflight.get(d.key) === p) this.inflight.delete(d.key); });
    this.inflight.set(d.key, p);
    return p;
  }

  private fail(d: Declared, why: FetchError | Refusal): ShotReply {
    this.failedAt.set(d.key, this.d.now());
    this.log(`MARKET shot-failed ${why}`);
    return FAILED;
  }

  private async fetchOne(d: Declared): Promise<ShotReply> {
    let r: FetchResult;
    try { r = await this.d.fetch(d.shot.url, { userAgent: this.d.userAgent, maxBytes: d.shot.size, timeoutMs: SHOT_TIMEOUT_MS, allowLoopbackHttp: this.d.allowLoopbackHttp }); }
    catch { r = { ok: false, error: 'offline' }; }
    if (!r.ok) return this.fail(d, r.error);
    if (r.status !== 200) return this.fail(d, 'http_status');
    const why = this.refusal(r.body, d);
    if (why) return this.fail(d, why);
    this.failedAt.delete(d.key);
    const f = this.file(d), t = this.d.now() / 1000;
    try {
      fs.mkdirSync(this.d.dir, { recursive: true });
      writeFileAtomic(f, r.body);
      fs.utimesSync(f, t, t);   // the host's clock, so the trim order and its tests share one
      this.trim(d.name);
    } catch { /* the shot is still served this time */ }
    this.log('MARKET shot-ok');
    return dataUrl(r.body, d.ext);
  }

  /**
   * Removes shot files, oldest mtime first, until the folder's shots fit SHOT_CACHE_BYTES; `keep` (just written) is never removed. Also removes
   * the temp files of a write that crashed (SHOT_TMP_RE) once older than SHOT_TMP_STALE_MS by the host clock; a younger one may be a write in
   * flight. Only regular files (lstat: a link is never followed or removed).
   */
  private trim(keep: string): void {
    let names: string[];
    try { names = fs.readdirSync(this.d.dir); } catch { return; }
    const files: { name: string; size: number; mtime: number }[] = [];
    const now = this.d.now();
    for (const name of names) {
      const shot = SHOT_NAME_RE.test(name);
      if (!shot && !SHOT_TMP_RE.test(name)) continue;
      const f = path.join(this.d.dir, name);
      try {
        const st = fs.lstatSync(f);
        if (!st.isFile()) continue;
        if (shot) files.push({ name, size: st.size, mtime: st.mtimeMs });
        else if (now - st.mtimeMs > SHOT_TMP_STALE_MS) this.remove(f);
      } catch { /* gone meanwhile */ }
    }
    let total = files.reduce((s, x) => s + x.size, 0);
    files.sort((a, b) => a.mtime - b.mtime || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const x of files) {
      if (total <= SHOT_CACHE_BYTES) break;
      if (x.name === keep) continue;
      this.remove(path.join(this.d.dir, x.name));
      total -= x.size;
    }
  }
}

// Opening with O_NOFOLLOW refuses a link swapped in after the lstat; O_NONBLOCK keeps a FIFO swapped in from blocking the open. Both are
// absent on Windows (0 there).
const O_NOFOLLOW: number = fs.constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK: number = fs.constants.O_NONBLOCK ?? 0;

/**
 * Exactly `size` bytes of the regular file `f`, read through one descriptor whose fstat is a regular file of that size, and accepted by `ok`
 * (the caller's content checks); then the file's times are set to `t` (seconds) by touchCached: on POSIX through that same descriptor only,
 * so a link swapped in after the read never gets its target touched; on Windows, where the descriptor cannot set times, by path after the
 * checks passed (a failed touch still returns the bytes). Null when refused (a link, not a regular file, another size, a short read, `ok`
 * false): the caller deletes it. `miss` when it is gone or unreadable. Never reads more than `size` bytes.
 * POSIX opens with O_NOFOLLOW, so a link swapped in after the caller's lstat is refused; Windows has no O_NOFOLLOW, so there the caller's
 * lstat is the only link check, for the read and for the by-path touch alike (the fstat size and the bounded read still hold).
 */
function readExact(f: string, size: number, ok: (b: Buffer) => boolean, t: number): Buffer | null | 'miss' {
  let fd: number;
  try { fd = fs.openSync(f, fs.constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK); }
  catch (e) { const c = (e as NodeJS.ErrnoException)?.code; return c === 'ELOOP' || c === 'EMLINK' ? null : 'miss'; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size !== size) return null;
    const b = Buffer.alloc(size);
    let n = 0;
    while (n < size) { const k = fs.readSync(fd, b, n, size - n, n); if (k === 0) break; n += k; }
    if (n !== size) return null;
    let good = false;
    try { good = ok(b); } catch { /* a check that throws refuses */ }
    if (!good) return null;
    touchCached(fd, f, t);
    return b;
  } catch { return 'miss'; }
  finally { try { fs.closeSync(fd); } catch { /* nothing to keep */ } }
}

/**
 * Sets the times of the cached file `f`, open as `fd`, to `t` (seconds); a failure is ignored (the bytes are still served). First through
 * the descriptor, which touches exactly the file that was read. Where the descriptor cannot set times, POSIX (`noFollow`, the default where
 * O_NOFOLLOW exists) leaves it untouched and never touches by path, so a link swapped in after the read never gets its target touched.
 * Windows (no O_NOFOLLOW) falls back to a touch by path: libuv opens O_RDONLY there without FILE_WRITE_ATTRIBUTES, so futimes always fails
 * with EPERM; the by-path touch follows a link swapped in after the caller's lstat, as the open there does. Exported for the selftest.
 */
export function touchCached(fd: number, f: string, t: number, noFollow: boolean = O_NOFOLLOW !== 0): void {
  try { fs.futimesSync(fd, t, t); return; } catch { /* below */ }
  if (noFollow) return;
  try { fs.utimesSync(f, t, t); } catch { /* still served */ }
}

/** The data: URL of checked bytes: the type is the sniffed one, which the checks made equal to the declared extension. */
const dataUrl = (b: Buffer, type: 'png' | 'webp'): ShotReply => ({ state: 'ok', url: `data:image/${type};base64,${b.toString('base64')}` });
