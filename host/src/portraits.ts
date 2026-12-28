// Character portraits for the top bar chips and (API 1.7.0) the map. The host fetches the image from CCP's image server, keeps it on disk for a week and hands out data: URLs
// (the CSP stays img-src 'self' data:). The image server takes a size only in a query string, so the fetch sends one fixed `?size=128` (about 6 KB; the default 512 px image is about 200 KB, over the 64 KiB cap). Nothing here logs an id or a name; cache files are named by a hash of the id (not a secret: ids are guessable, the hash only keeps them out of casual listings).
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { fetchBounded } from './fetchbounded';
import { writeFileAtomic } from './atomicfile';

export const PORTRAIT_BASE = 'https://images.evetech.net';
export const PORTRAIT_MAX_BYTES = 64 * 1024, PORTRAIT_TIMEOUT_MS = 5000;
export const PORTRAIT_TTL_MS = 7 * 24 * 3600 * 1000, PORTRAIT_NEGATIVE_MS = 60_000;
/** The server's default is 512 px (about 200 KB); 128 px is about 6 KB and covers a 26 px chip at 2x. */
export const PORTRAIT_QUERY = '?size=128';
export const PORTRAIT_MAX_ID = 2 ** 31;

export interface PortraitDeps { fetch: typeof fetchBounded; dir: string; now: () => number; base?: string; userAgent?: string; allowLoopbackHttp?: boolean }

/** The data: URL prefix for these bytes: PNG and JPEG only (by their first bytes; the response carries no type we trust), else null. */
function mime(b: Buffer): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}
const toUrl = (b: Buffer): string | null => { const m = mime(b); return m ? `data:${m};base64,${b.toString('base64')}` : null; };
const validId = (id: unknown): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= PORTRAIT_MAX_ID;

export class Portraits {
  private failedAt = new Map<number, number>();
  private inflight = new Map<number, Promise<string | null>>();
  private forgotten = new Map<number, number>();   // forget() count per id: a fetch that began before a forget() does not write its image back
  constructor(private readonly d: PortraitDeps) {}

  private file(id: number): string { return path.join(this.d.dir, `${crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 32)}.img`); }

  /** A data: URL, or null (bad id, offline, too large, not an image). Never throws; a failure is not tried again for a minute. */
  get(characterId: number): Promise<string | null> {
    if (!validId(characterId)) return Promise.resolve(null);
    const hit = this.inflight.get(characterId); if (hit) return hit;
    const p: Promise<string | null> = this.load(characterId).finally(() => { if (this.inflight.get(characterId) === p) this.inflight.delete(characterId); });
    this.inflight.set(characterId, p);
    return p;
  }

  forget(characterId: number): void {
    if (!validId(characterId)) return;
    this.failedAt.delete(characterId);
    this.forgotten.set(characterId, (this.forgotten.get(characterId) ?? 0) + 1);
    this.inflight.delete(characterId);
    try { fs.rmSync(this.file(characterId), { force: true }); } catch { /* nothing to forget */ }
  }

  /** Deletes every cached image that is not one of `ids`' (a character removed while the app was not running leaves no model entry to forget). Files are named by hash, so this is the only way to find them. */
  retain(ids: Iterable<number>): void {
    const keep = new Set<string>();
    for (const id of ids) if (validId(id)) keep.add(path.basename(this.file(id)));
    let names: string[];
    try { names = fs.readdirSync(this.d.dir); } catch { return; }
    for (const n of names) if (/^[0-9a-f]{32}\.img$/.test(n) && !keep.has(n)) { try { fs.rmSync(path.join(this.d.dir, n), { force: true }); } catch { /* left for the next call */ } }
  }

  private async load(id: number): Promise<string | null> {
    const f = this.file(id), now = this.d.now(), gen = this.forgotten.get(id) ?? 0;
    try {
      const st = fs.statSync(f);
      if (st.size > PORTRAIT_MAX_BYTES) fs.rmSync(f, { force: true }); // a tampered or corrupt file is never read whole
      else if (now - st.mtimeMs < PORTRAIT_TTL_MS) { const url = toUrl(fs.readFileSync(f)); if (url) return url; }
    } catch { /* no cache file */ }
    const failed = this.failedAt.get(id);
    if (failed !== undefined && now - failed < PORTRAIT_NEGATIVE_MS) return null;
    let r: Awaited<ReturnType<typeof fetchBounded>>;
    try { r = await this.d.fetch(`${this.d.base ?? PORTRAIT_BASE}/characters/${id}/portrait`, { userAgent: this.d.userAgent ?? 'EVE-Cyno', query: PORTRAIT_QUERY, maxBytes: PORTRAIT_MAX_BYTES, timeoutMs: PORTRAIT_TIMEOUT_MS, allowLoopbackHttp: this.d.allowLoopbackHttp }); }
    catch { r = { ok: false, error: 'offline' }; }
    const stale = (): boolean => (this.forgotten.get(id) ?? 0) !== gen;   // forgotten while the fetch was on its way
    if (!r.ok || r.status !== 200) { if (!stale()) this.failedAt.set(id, now); return null; }
    const url = toUrl(r.body);
    if (!url) { if (!stale()) this.failedAt.set(id, now); return null; }
    this.failedAt.delete(id);
    if (stale()) return url;   // forgotten while the image was on its way: served this once, kept nowhere
    try { fs.mkdirSync(this.d.dir, { recursive: true }); writeFileAtomic(f, r.body); fs.utimesSync(f, now / 1000, now / 1000); }   // the age is the host's clock, so the cache and its tests share one
    catch { /* the image is still served this time */ }
    return url;
  }
}
