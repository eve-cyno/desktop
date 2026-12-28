// Host data packs (API 1.3.0, `eveCyno.data`): a pack is <dir>/<id>/manifest.json plus the one JSON file it names. The manifest is checked
// (id, format, a plain file name, a regular file of the declared size, the declared SHA-256), the verified bytes are cached, and every call gets
// a fresh copy. Any failure is one coded `unavailable` with one message; the log line carries the pack id and a reason, never a path.
// API 1.27.0: a pack the host downloads (`market.hubs`, DYNAMIC_PACKS) has no folder here; its source is the dataset fetcher's pack door
// (ai/datasets.ts `hubPack`; `depthPack` for `market.depth`, API 1.37.0), passed in by plugins.ts. Without a source such a pack is `unavailable` and nothing is read or sent.
// Pure (no Electron).
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RefreshPackResult } from '@eve-cyno/plugin-api';
import { coded } from './errors';
import { COMPANION_PACKS, type PackId } from './dataallow';

export const MAX_PACK_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 4096;
const FILE_NAME = /^[a-z0-9.-]+\.json$/;
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;

export type PackInfo = { id: PackId; version: string; sha256: string; size: number };
/** The packs a manifest declares that the host downloads instead of shipping them (API 1.27.0). A pack that comes with one (COMPANION_PACKS, API 1.37.0) is downloaded too. */
export const DYNAMIC_PACKS: readonly PackId[] = ['market.hubs'];
/** A downloaded pack's info: `retryAt` (epoch ms) while its last download failed, and on `get` also the host's earlier retry after a due answer (from its `Date`) (plugin API `DataPackInfo.retryAt`). */
export type DynamicPackInfo = PackInfo & { retryAt?: number };
/** The source of a downloaded pack: `get` may download, `info` never does, `refresh` is `data.refreshPack`. Each rejects with a coded error. */
export type DynamicPack = {
  get(): Promise<DynamicPackInfo & { bytes: Uint8Array }>;
  info(): Promise<DynamicPackInfo>;
  refresh(): Promise<RefreshPackResult>;
};
type Reason = 'manifest' | 'file' | 'size' | 'sha256' | 'format';
type Checked = PackInfo & { file: string };

/** Reads at most `max` bytes of `file` (the injectable part: tests count reads and the bound asked for). */
export async function readCapped(file: string, max: number): Promise<Buffer> {
  const fh = await fs.promises.open(file, 'r');
  try {
    const cap = Math.min(max, (await fh.stat()).size + 1); // one byte more than the file has: a longer read is a size mismatch
    const buf = Buffer.alloc(cap);
    let off = 0;
    while (off < cap) {
      const { bytesRead } = await fh.read(buf, off, cap - off, off);
      if (bytesRead === 0) break;
      off += bytesRead;
    }
    return buf.subarray(0, off);
  } finally { await fh.close(); }
}

export class DataPacks {
  private infos = new Map<PackId, Promise<Checked>>();
  private bytes = new Map<PackId, Promise<Buffer>>();

  /** `dir` holds <id>/manifest.json; `read` is injectable for tests; `sources` serve the downloaded packs (DYNAMIC_PACKS, COMPANION_PACKS). */
  constructor(private dir: string, private read: (file: string, max: number) => Promise<Buffer> = readCapped, private sources: Partial<Record<PackId, DynamicPack>> = {}) {}

  /** Gives a downloaded pack its source after the construction. */
  setSource(id: PackId, source: DynamicPack): void { this.sources = { ...this.sources, [id]: source }; }

  /** The source of a downloaded pack, null for a shipped one; a downloaded pack without a source is `unavailable` (no folder is ever read for it). */
  private dynamic(id: PackId): DynamicPack | null {
    if (!DYNAMIC_PACKS.includes(id) && !COMPANION_PACKS.has(id)) return null;
    const src = this.sources[id];
    if (!src) throw coded('unavailable', 'data pack unavailable');
    return src;
  }

  /** `data.refreshPack` (API 1.27.0): a downloaded pack only; a shipped one is never refreshed. */
  async refresh(id: PackId): Promise<RefreshPackResult> {
    const src = this.dynamic(id);
    if (!src) throw coded('bad_params', 'id must name a data pack that can be refreshed');
    return src.refresh();
  }

  private fail(id: PackId, reason: Reason): never {
    console.warn(`DATAPACK_UNAVAILABLE ${id} ${reason}`);
    throw coded('unavailable', 'data pack unavailable');
  }

  /** The manifest, checked and cached; a failure is not cached. A downloaded pack: its source's info (never a download). */
  async info(id: PackId): Promise<DynamicPackInfo> {
    const src = this.dynamic(id);
    if (src) return src.info();
    return this.checked(id).then(({ file: _file, ...info }) => info);
  }

  private checked(id: PackId): Promise<Checked> {
    let p = this.infos.get(id);
    if (!p) {
      p = this.check(id);
      this.infos.set(id, p);
      p.catch(() => { if (this.infos.get(id) === p) this.infos.delete(id); });
    }
    return p;
  }

  private async check(id: PackId): Promise<Checked> {
    const folder = path.join(this.dir, id);
    let m: unknown;
    try {
      const mf = path.join(folder, 'manifest.json');
      const st = fs.lstatSync(mf);
      if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return this.fail(id, 'manifest');
      m = JSON.parse(fs.readFileSync(mf, 'utf8'));
    } catch (e) {
      if ((e as { code?: string }).code === 'unavailable') throw e;
      return this.fail(id, 'manifest');
    }
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return this.fail(id, 'manifest');
    const o = m as Record<string, unknown>;
    if (o.id !== id || typeof o.version !== 'string' || !VERSION.test(o.version) || typeof o.sha256 !== 'string' || !SHA256.test(o.sha256) ||
      typeof o.size !== 'number' || !Number.isSafeInteger(o.size) || o.size < 0) return this.fail(id, 'manifest');
    if (o.format !== 1) return this.fail(id, 'format');
    if (typeof o.file !== 'string' || !FILE_NAME.test(o.file)) return this.fail(id, 'file');
    if (o.size > MAX_PACK_BYTES) return this.fail(id, 'size');
    try {
      const st = fs.lstatSync(path.join(folder, o.file));
      if (st.isSymbolicLink() || !st.isFile()) return this.fail(id, 'file');
      if (st.size !== o.size) return this.fail(id, 'size');
    } catch (e) {
      if ((e as { code?: string }).code === 'unavailable') throw e;
      return this.fail(id, 'file');
    }
    return { id, version: o.version, sha256: o.sha256, size: o.size, file: o.file };
  }

  /** The pack and its bytes: size and SHA-256 are checked once, then the bytes are cached; each call gets its own copy (a plain Uint8Array, offset 0). */
  async get(id: PackId): Promise<DynamicPackInfo & { bytes: Uint8Array }> {
    const src = this.dynamic(id);
    if (src) return src.get();
    const { file, ...info } = await this.checked(id);
    let p = this.bytes.get(id);
    if (!p) {
      p = this.load(id, file, info);
      this.bytes.set(id, p);
      p.catch(() => { if (this.bytes.get(id) === p) this.bytes.delete(id); });
    }
    const verified = await p;
    return { ...info, bytes: new Uint8Array(verified) }; // a copy into a fresh ArrayBuffer: never the pooled Node Buffer
  }

  private async load(id: PackId, file: string, info: PackInfo): Promise<Buffer> {
    let buf: Buffer;
    try { buf = await this.read(path.join(this.dir, id, file), MAX_PACK_BYTES + 1); } catch { return this.fail(id, 'file'); }
    if (buf.length !== info.size) return this.fail(id, 'size');
    if (createHash('sha256').update(buf).digest('hex') !== info.sha256) return this.fail(id, 'sha256');
    return buf;
  }
}
