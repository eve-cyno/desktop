// Item type icons (plugin API 1.34.0 `images.typeIcon`), modelled on portraits.ts. The host fetches the picture from Fenris Creations'
// image server, keeps it on disk for 30 days and hands out data: URLs (the plugin CSP stays img-src 'self' data:). This is host egress to
// one fixed origin, not a way out for a plugin: the host builds the URL, the plugin only picks one public type id from the published set of
// the verified `sde.types` pack, a variant and a size from closed enums. The bounds that keep the side channel small,
// each tested in selftest-typeicons.ts:
// - the id must be a member of the types pack (read by the host for itself, never from the plugin); an unknown id makes no request;
// - fetchBounded: HTTPS, at most 3 redirects, same origin only, 5 s, 64 KiB; the bytes must start as PNG or JPEG, or nothing is written;
// - at most 4 fetches in flight host-wide, one per (id, variant, size) at a time; per plugin a bucket of 64 network fetches, 8 a second back;
//   an empty bucket answers null at once; a cache hit, a negative-cache hit and joining a fetch in flight cost nothing;
// - a call waiting for one of the 4 slots waits in its plugin's queue (at most 64, one burst; a call past that answers null at once and
//   gets its token back); the queues are served one plugin at a time in turn, so one plugin cannot starve the others;
// - a 404 is not asked again for 24 h, any other failure for 60 s (memory only, expired entries dropped every 256 failures and sweeps);
// - the disk holds at most 4 096 files and 48 MiB, the oldest mtime evicted first, checked at startup and every 256 writes; a file over
//   64 KiB is deleted unread; a write's temp file left by a crash is deleted after a minute; a file dated in the future is not fresh;
// - hits are kept as data: URLs in memory (at most 512 entries and 8 Mi characters, least recently used out first), under the same
//   freshness rule as the file;
// - `enabled()` false (the host setting "Item images" off): no request at all, also for a call already queued when it was turned off; a
//   file already on disk is still served, even past its TTL;
// - an id set that does not settle in 10 s counts as a failure, so no call waits on it for ever; a read that succeeds later is kept.
// Nothing here logs an id or a plugin id; cache files are named by a hash of the key.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { fetchBounded } from './fetchbounded';
import { writeFileAtomic } from './atomicfile';
import { coded } from './errors';

export const TYPE_ICON_BASE = 'https://images.evetech.net';
export const TYPE_ICON_MAX_BYTES = 64 * 1024, TYPE_ICON_TIMEOUT_MS = 5000;
export const TYPE_ICON_TTL_MS = 30 * 24 * 3600 * 1000;
export const TYPE_ICON_NOT_FOUND_MS = 24 * 3600 * 1000, TYPE_ICON_FAILURE_MS = 60_000;
export const TYPE_ICON_MAX_FILES = 4096, TYPE_ICON_MAX_DISK_BYTES = 48 * 1024 * 1024, TYPE_ICON_SWEEP_EVERY = 256;
export const TYPE_ICON_MAX_NEGATIVE = 4096;
export const TYPE_ICON_MAX_INFLIGHT = 4, TYPE_ICON_BURST = 64, TYPE_ICON_REFILL_PER_S = 8;
export const TYPE_ICON_MAX_QUEUED = 64, TYPE_ICON_IDS_TIMEOUT_MS = 10_000;
export const TYPE_ICON_MEMO_ENTRIES = 512, TYPE_ICON_MEMO_CHARS = 8 * 1024 * 1024;
export const TYPE_ICON_MAX_ID = 2 ** 31 - 1;
export const TYPE_ICON_VARIANTS = ['icon', 'bp', 'bpc'] as const;
export const TYPE_ICON_SIZES = [32, 64] as const;
export type TypeIconVariant = typeof TYPE_ICON_VARIANTS[number];
export type TypeIconSize = typeof TYPE_ICON_SIZES[number];

export interface TypeIconDeps {
  fetch: typeof fetchBounded; dir: string; now: () => number;
  /** The published type ids, read once (from the verified `sde.types` pack: `typeIdsFromPack`); a failure is asked again after 60 s. */
  typeIds: () => Promise<ReadonlySet<number>>;
  /** The host setting "Item images": false means no request is made. */
  enabled: () => boolean;
  base?: string; userAgent?: string; allowLoopbackHttp?: boolean;
  /** How long the id set may take before the call counts it as failed (TYPE_ICON_IDS_TIMEOUT_MS); the selftest shortens it. */
  idsTimeoutMs?: number;
}

const CACHE_NAME = /^[0-9a-f]{32}\.img$/;
/** writeFileAtomic's temp file for a cache file (`<file>.<pid>.<hex>.tmp`): left behind only by a crash mid-write. */
const TEMP_NAME = /^[0-9a-f]{32}\.img\.\d+\.[0-9a-f]+\.tmp$/;
const TEMP_STALE_MS = 60_000;
/** A file is fresh while younger than the TTL; one dated more than a minute ahead of the clock is not (it would stay fresh for ever). */
const fresh = (now: number, mtime: number): boolean => now - mtime < TYPE_ICON_TTL_MS && mtime - now <= 60_000;

/** The data: URL prefix for these bytes: PNG and JPEG only (by their first bytes; the response carries no type we trust), else null. */
function mime(b: Buffer): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}
const toUrl = (b: Buffer): string | null => {
  if (b.length > TYPE_ICON_MAX_BYTES) return null;
  const m = mime(b);
  return m ? `data:${m};base64,${b.toString('base64')}` : null;
};

type Req = { typeId: number; variant: TypeIconVariant; size: TypeIconSize };
/** The checked call: a non-integer id, or a variant or size outside the enums, is `bad_params`. A range or membership miss is not checked here. */
export function parseTypeIconParams(p: unknown): Req {
  if (typeof p !== 'object' || p === null || Array.isArray(p)) throw coded('bad_params', 'params must be { typeId, variant?, size? }');
  const o = p as Record<string, unknown>;
  if (typeof o.typeId !== 'number' || !Number.isInteger(o.typeId)) throw coded('bad_params', 'typeId must be an integer');
  const variant = o.variant === undefined ? 'icon' : o.variant;
  if (!(TYPE_ICON_VARIANTS as readonly unknown[]).includes(variant)) throw coded('bad_params', "variant must be 'icon', 'bp' or 'bpc'");
  const size = o.size === undefined ? 64 : o.size;
  if (!(TYPE_ICON_SIZES as readonly unknown[]).includes(size)) throw coded('bad_params', 'size must be 32 or 64');
  return { typeId: o.typeId, variant: variant as TypeIconVariant, size: size as TypeIconSize };
}

/** The published type ids of the `sde.types` pack (`types.id`, a column of integers); anything else rejects. */
export function typeIdsFromPack(get: () => Promise<{ bytes: Uint8Array }>): () => Promise<ReadonlySet<number>> {
  return async () => {
    const { bytes } = await get();
    const o = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')) as { types?: { id?: unknown } };
    const ids = o?.types?.id;
    if (!Array.isArray(ids) || !ids.every(i => typeof i === 'number' && Number.isInteger(i))) throw new Error('types pack: no id column');
    return new Set<number>(ids as number[]);
  };
}

type Bucket = { tokens: number; at: number };

export class TypeIcons {
  private inflight = new Map<string, Promise<string | null>>();
  private failedUntil = new Map<string, number>();
  private buckets = new Map<string, Bucket>();
  private ids: Promise<ReadonlySet<number>> | null = null;
  private idsFailedAt = -Infinity;
  private running = 0;
  /** The calls waiting for a slot, one queue per plugin; the Map's order is the turn order (a served plugin moves to the end). */
  private waiting = new Map<string, ((go: boolean) => void)[]>();
  /** Data URLs of recent hits by cache file path, least recently used first. */
  private memo = new Map<string, { url: string; mtime: number }>();
  private memoChars = 0;
  private writes = 0;
  private failures = 0;

  constructor(private readonly d: TypeIconDeps) { this.sweep(); }

  private file(key: string): string { return path.join(this.d.dir, `${crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)}.img`); }

  /**
   * A data: URL, or null (unknown id, setting off with nothing cached, empty bucket, offline, 404, too large, not an image). Rejects only with
   * `bad_params`. Every step after the id set is read runs in one synchronous turn, so the in-flight check and its entry cannot race.
   */
  async get(pluginId: string, params: unknown): Promise<string | null> {
    const { typeId, variant, size } = parseTypeIconParams(params);
    if (typeId < 1 || typeId > TYPE_ICON_MAX_ID) return null;
    const ids = await this.typeIds();
    if (!ids || !ids.has(typeId)) return null;
    const key = `${typeId}/${variant}/${size}`;
    const hit = this.inflight.get(key); if (hit) return hit;
    const now = this.d.now(), enabled = this.d.enabled();
    const cached = this.readCached(key, now, !enabled);
    if (cached) return cached;
    if (!enabled) return null;
    const until = this.failedUntil.get(key);
    if (until !== undefined) { if (now < until) return null; this.failedUntil.delete(key); }
    if (!this.take(pluginId, now)) return null;
    const p: Promise<string | null> = this.load(pluginId, key, typeId, variant, size).finally(() => { if (this.inflight.get(key) === p) this.inflight.delete(key); });
    this.inflight.set(key, p);
    return p;
  }

  /** The id set, read once; a failure answers null and is asked again after TYPE_ICON_FAILURE_MS. */
  private async typeIds(): Promise<ReadonlySet<number> | null> {
    if (!this.ids) {
      if (this.d.now() - this.idsFailedAt < TYPE_ICON_FAILURE_MS) return null;
      const ms = this.d.idsTimeoutMs ?? TYPE_ICON_IDS_TIMEOUT_MS;
      const read = Promise.resolve().then(() => this.d.typeIds());
      const timed: Promise<ReadonlySet<number>> = new Promise<ReadonlySet<number>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('type ids: timed out')), ms);   // cleared when the read settles
        read.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
      });
      this.ids = timed;
      // A read that succeeds after the timeout is kept while no other read has started, so the next call has the set without asking again.
      read.then(v => {
        if (this.ids === null || this.ids === timed) { this.ids = Promise.resolve(v); this.idsFailedAt = -Infinity; }
      }, () => { /* the timed promise carries the failure */ });
    }
    const p = this.ids;
    try { return await p; }
    catch { if (this.ids === p) { this.ids = null; this.idsFailedAt = this.d.now(); } return null; }
  }

  /**
   * The cached picture when it is fresh (or `anyAge`): from memory, else from the file. A file over the cap is deleted unread, a file that
   * is not an image is deleted.
   */
  private readCached(key: string, now: number, anyAge: boolean): string | null {
    const f = this.file(key);
    const m = this.memo.get(f);
    if (m && (anyAge || fresh(now, m.mtime))) { this.memo.delete(f); this.memo.set(f, m); return m.url; }
    try {
      const st = fs.lstatSync(f);
      if (!st.isFile() || st.size > TYPE_ICON_MAX_BYTES) { this.forget(f); fs.rmSync(f, { force: true }); return null; }
      if (!anyAge && !fresh(now, st.mtimeMs)) return null;
      const url = toUrl(fs.readFileSync(f));
      if (!url) { this.forget(f); fs.rmSync(f, { force: true }); return null; }
      this.remember(f, url, st.mtimeMs);
      return url;
    } catch { return null; }
  }

  private remember(f: string, url: string, mtime: number): void {
    this.forget(f);
    this.memo.set(f, { url, mtime });
    this.memoChars += url.length;
    for (const [k, v] of this.memo) {
      if (this.memo.size <= TYPE_ICON_MEMO_ENTRIES && this.memoChars <= TYPE_ICON_MEMO_CHARS) break;
      this.memo.delete(k); this.memoChars -= v.url.length;
    }
  }
  private forget(f: string): void {
    const m = this.memo.get(f);
    if (m) { this.memo.delete(f); this.memoChars -= m.url.length; }
  }

  /** One token of the plugin's bucket (64, refilled at 8 a second), or false when it is empty. */
  private take(pluginId: string, now: number): boolean {
    const b = this.buckets.get(pluginId) ?? { tokens: TYPE_ICON_BURST, at: now };
    b.tokens = Math.min(TYPE_ICON_BURST, b.tokens + Math.max(0, now - b.at) * TYPE_ICON_REFILL_PER_S / 1000);
    b.at = now;
    this.buckets.set(pluginId, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  /** Gives back the token a call took when the call makes no request after all. */
  private refund(pluginId: string): void {
    const b = this.buckets.get(pluginId);
    if (b) b.tokens = Math.min(TYPE_ICON_BURST, b.tokens + 1);
  }

  /** A slot (true), at once or in the plugin's turn; false at once when the plugin's queue is full. Decided synchronously when no wait is due. */
  private slot(pluginId: string): Promise<boolean> {
    if (this.running < TYPE_ICON_MAX_INFLIGHT) { this.running++; return Promise.resolve(true); }
    const q = this.waiting.get(pluginId) ?? [];
    if (q.length >= TYPE_ICON_MAX_QUEUED) return Promise.resolve(false);
    this.waiting.set(pluginId, q);
    return new Promise<boolean>(r => q.push(r));   // the slot is handed over by release(): `running` stays as it is
  }
  /** Hands the slot to the first plugin in turn, which then moves to the end of the turn order; with no one waiting the slot is freed. */
  private release(): void {
    for (const [pluginId, q] of this.waiting) {
      const next = q.shift()!;
      this.waiting.delete(pluginId);
      if (q.length) this.waiting.set(pluginId, q);
      next(true);
      return;
    }
    this.running--;
  }

  private async load(pluginId: string, key: string, typeId: number, variant: TypeIconVariant, size: TypeIconSize): Promise<string | null> {
    if (!await this.slot(pluginId)) { this.refund(pluginId); return null; }
    // The setting may have been turned off while this call waited: no request, no negative entry; a file on disk is still served, at any
    // age. A throwing setting counts as off, so the slot is always given back.
    let on: boolean;
    try { on = this.d.enabled(); } catch { on = false; }
    if (!on) { this.release(); this.refund(pluginId); return this.readCached(key, this.d.now(), true); }
    let r: Awaited<ReturnType<typeof fetchBounded>>;
    try {
      r = await this.d.fetch(`${this.d.base ?? TYPE_ICON_BASE}/types/${typeId}/${variant}`, {
        userAgent: this.d.userAgent ?? 'EVE-Cyno', query: `?size=${size}`, maxBytes: TYPE_ICON_MAX_BYTES, timeoutMs: TYPE_ICON_TIMEOUT_MS, allowLoopbackHttp: this.d.allowLoopbackHttp,
      });
    } catch { r = { ok: false, error: 'offline' }; }
    finally { this.release(); }
    const now = this.d.now();
    if (!r.ok || r.status !== 200) { this.failed(key, now, !r.ok && r.status === 404 ? TYPE_ICON_NOT_FOUND_MS : TYPE_ICON_FAILURE_MS); return null; }
    const url = toUrl(r.body);
    if (!url) { this.failed(key, now, TYPE_ICON_FAILURE_MS); return null; }
    const f = this.file(key);
    this.forget(f);
    try {
      fs.mkdirSync(this.d.dir, { recursive: true });
      writeFileAtomic(f, r.body);
      fs.utimesSync(f, now / 1000, now / 1000);   // the age is the host's clock, so the cache and its tests share one
      this.remember(f, url, now);
      if (++this.writes % TYPE_ICON_SWEEP_EVERY === 0) this.sweep();
    } catch { /* the picture is still served this time */ }
    return url;
  }

  /**
   * A negative-cache entry. Every 256 failures the expired ones are dropped. The map never holds more than TYPE_ICON_MAX_NEGATIVE: past
   * that the expired ones go, then the oldest, so an offline host cannot grow it to the size of the key space.
   */
  private failed(key: string, now: number, ms: number): void {
    this.failedUntil.set(key, now + ms);
    if (++this.failures % TYPE_ICON_SWEEP_EVERY === 0) this.trimFailed(now);
    if (this.failedUntil.size <= TYPE_ICON_MAX_NEGATIVE) return;
    this.trimFailed(now);
    for (const k of this.failedUntil.keys()) {
      if (this.failedUntil.size <= TYPE_ICON_MAX_NEGATIVE) break;
      this.failedUntil.delete(k);
    }
  }
  private trimFailed(now: number): void {
    for (const [k, until] of this.failedUntil) if (now >= until) this.failedUntil.delete(k);
  }

  /**
   * Holds the disk to its caps: deletes cache files over 64 KiB (unread), then the oldest by mtime until at most 4 096 files and 48 MiB are
   * left. Only names this class writes are touched: also a write's temp file older than a minute (a crash mid-write). Also drops expired
   * negative-cache entries.
   */
  sweep(): void {
    const now = this.d.now();
    this.trimFailed(now);
    let names: string[];
    try { names = fs.readdirSync(this.d.dir); } catch { return; }
    const kept: { f: string; size: number; mtime: number }[] = [];
    for (const n of names) {
      if (TEMP_NAME.test(n)) {
        const f = path.join(this.d.dir, n);
        try { if (now - fs.lstatSync(f).mtimeMs > TEMP_STALE_MS) fs.rmSync(f, { force: true }); } catch { /* gone meanwhile */ }
        continue;
      }
      if (!CACHE_NAME.test(n)) continue;
      const f = path.join(this.d.dir, n);
      try {
        const st = fs.lstatSync(f);
        if (!st.isFile() || st.size > TYPE_ICON_MAX_BYTES) { this.forget(f); fs.rmSync(f, { force: true }); continue; }
        kept.push({ f, size: st.size, mtime: st.mtimeMs });
      } catch { /* gone meanwhile */ }
    }
    kept.sort((a, b) => a.mtime - b.mtime);
    let bytes = kept.reduce((a, k) => a + k.size, 0), count = kept.length;
    for (const k of kept) {
      if (count <= TYPE_ICON_MAX_FILES && bytes <= TYPE_ICON_MAX_DISK_BYTES) break;
      this.forget(k.f);
      try { fs.rmSync(k.f, { force: true }); } catch { /* left for the next sweep */ }
      count--; bytes -= k.size;
    }
  }
}
