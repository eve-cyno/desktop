// The install records: <userData>/market/installed.json keeps, for each plugin installed from the marketplace, its version, the
// archive's SHA-256, the listing's firstParty flag, the installed folder's device and inode (decimal strings of the bigint lstat) and when.
// A folder in the installed root is `market` only while its device, inode and version match its record (sourceOf); a folder replaced by a
// copy (a new inode) or edited to another version is `manual` (the prompt says "not signed"; the names rule treats it as a manual install).
// `bundled` is the caller's answer (isBuiltIn): sourceOf answers from the records and the folder only.
// Read once, lazily, with every known field checked: a missing or unreadable file is empty, a malformed one is moved aside as
// installed.json.corrupt-<ms> (readJsonDetailed) and read as empty, never thrown; a malformed record is dropped alone; unknown fields
// are dropped. A write replaces the whole file atomically (writeFileAtomic: a temporary file, fsync, rename, mode 0600), and the records in
// memory change only once it succeeded. Windows: a file held by another process (a scanner) reads as empty for now and is never written
// over (set and delete throw `busy`); it is read again at the next call.
// A plugin installed from a private source is bound to it. Its record also holds `source` (the source's local random id,
// market/sources.ts), `sourceUrl` (the source's index URL) and `sourceKeys` (the source's pinned keys, each its fingerprint and key id): the
// rebinding data that lets a source added again take its plugins back, which Change key rewrites (rebind). The three come together or not at
// all; a record without them is the official index's, as every record of a 0.1.0 profile is. A private record is never first-party. Nothing
// here is sent anywhere: the URL and the keys are the ones sources.json holds, the id is local.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readJsonDetailed, writeFileAtomic } from '../atomicfile';
import type { ReadIO } from '../atomicfile';
import { SEMVER, isPluginId } from '../manifest';
import type { PluginSource } from './names';

/** One pinned key of a private source as a record keeps it: the SHA-256 of its 32 key bytes (to match a key), its key id (to show one). */
export type SourceKeyRef = { fingerprint: string; keyId: string };
/** A private source's binding in an install record: its id and the rebinding data (its index URL and its pinned keys, primary first). */
export type RecordSource = { source: string; sourceUrl: string; sourceKeys: SourceKeyRef[] };
/** The fields of a binding are all there or none is (recordOf); none: the official index. */
export type InstallRecord = { version: string; sha256: string; firstParty: boolean; dev: string; ino: string; at: string } & Partial<RecordSource>;
/** Seams (tests): the read (atomicfile's ReadIO), the whole-file write, the lstat that names a folder. */
export type RecordsIO = { read?: ReadIO; write?: (file: string, data: string) => void; lstat?: typeof fs.lstatSync };

const SHA = /^[0-9a-f]{64}$/;
const DEV = /^(0|[1-9]\d{0,19})$/; // lstat reports device 0 on Windows (manifest.ts sameRegularFile): kept as it is, on both sides
const INO = /^[1-9]\d{0,19}$/; // inode 0 is a volume without file ids: never an identity
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const SOURCE_ID = /^[0-9a-f]{16}$/; // sources.ts: 16 lower hex, random
const KEY_ID = /^[0-9A-F]{16}$/; // minisign.ts keyIdOf: the 64-bit id as minisign prints it
const MAX_SOURCE_URL = 300; // sources.ts MAX_INDEX_URL
const MAX_SOURCE_KEYS = 2; // sources.ts MAX_SOURCE_KEYS: a primary and a standby
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const recordsError = (code: string): Error & { code: string } => Object.assign(new Error(`install records: ${code}`), { code });

/** An index URL as a source keeps it (sources.ts checkIndexUrl, without the rules that depend on the build): canonical, http(s), /index.json. */
function sourceUrlOk(u: unknown): u is string {
  if (typeof u !== 'string' || u.length > MAX_SOURCE_URL) return false;
  let p: URL;
  try { p = new URL(u); } catch { return false; }
  return p.href === u && (p.protocol === 'https:' || p.protocol === 'http:') && p.username === '' && p.password === '' && p.search === '' && p.hash === ''
    && p.pathname.endsWith('/index.json');
}

/** The binding of `v` with its known fields only: undefined when it has none (the official index), null when one is missing or malformed. */
function bindingOf(v: Record<string, unknown>): RecordSource | undefined | null {
  const { source, sourceUrl, sourceKeys } = v;
  if (source === undefined && sourceUrl === undefined && sourceKeys === undefined) return undefined;
  if (typeof source !== 'string' || !SOURCE_ID.test(source) || !sourceUrlOk(sourceUrl)) return null;
  if (!Array.isArray(sourceKeys) || sourceKeys.length < 1 || sourceKeys.length > MAX_SOURCE_KEYS) return null;
  const keys: SourceKeyRef[] = [];
  for (const k of sourceKeys as unknown[]) {
    if (!isObj(k) || typeof k.fingerprint !== 'string' || !SHA.test(k.fingerprint) || typeof k.keyId !== 'string' || !KEY_ID.test(k.keyId)) return null;
    if (keys.some(x => x.fingerprint === k.fingerprint)) return null;
    keys.push({ fingerprint: k.fingerprint, keyId: k.keyId });
  }
  return { source, sourceUrl, sourceKeys: keys };
}

/**
 * The record with its known fields only, or null when one of them is missing or malformed (also market/state.json's staged `prev`). A
 * binding is kept whole (its own copy of the keys); a private one that claims first-party is malformed (only the official index's
 * listings can be first-party).
 */
export function recordOf(v: unknown): InstallRecord | null {
  if (!isObj(v)) return null;
  const { version, sha256, firstParty, dev, ino, at } = v;
  if (typeof version !== 'string' || version.length > 256 || !SEMVER.test(version)) return null;
  if (typeof sha256 !== 'string' || !SHA.test(sha256) || typeof firstParty !== 'boolean') return null;
  if (typeof dev !== 'string' || !DEV.test(dev) || typeof ino !== 'string' || !INO.test(ino)) return null;
  if (typeof at !== 'string' || !AT.test(at) || !Number.isFinite(Date.parse(at))) return null;
  const bound = bindingOf(v);
  if (bound === null || (bound !== undefined && firstParty)) return null;
  return { version, sha256, firstParty, dev, ino, at, ...(bound ?? {}) };
}

/** The private source a record binds its plugin to (a copy), or null: the official index (no record names one either). */
export function recordSource(r: InstallRecord | null | undefined): RecordSource | null {
  if (!r || r.source === undefined || r.sourceUrl === undefined || r.sourceKeys === undefined) return null;
  return { source: r.source, sourceUrl: r.sourceUrl, sourceKeys: r.sourceKeys.map(k => ({ fingerprint: k.fingerprint, keyId: k.keyId })) };
}

/** A copy that shares nothing with `r` (its keys included). */
const copyRecord = (r: InstallRecord): InstallRecord => {
  const { source: _s, sourceUrl: _u, sourceKeys: _k, ...rest } = r;
  return { ...rest, ...(recordSource(r) ?? {}) };
};

/**
 * A folder's identity as a record keeps it (lstat, bigint, so large Windows file ids compare exactly): null for anything but a real folder
 * (a link is not followed), or on a volume without file ids (inode 0). The installer takes the record's identity with this same function.
 */
export function dirIdentity(dir: string, lstat: typeof fs.lstatSync = fs.lstatSync): { dev: string; ino: string } | null {
  try {
    const st = lstat(dir, { bigint: true });
    if (!st.isDirectory() || st.ino === 0n) return null;
    return { dev: String(st.dev), ino: String(st.ino) };
  } catch { return null; }
}

type Held = Record<string, InstallRecord>;
const empty = (): Held => Object.create(null) as Held; // no inherited member answers a lookup by plugin id

export class InstallRecords {
  private held: Held | null = null; // null: not read yet, or the file was held by another process at the last try

  constructor(private readonly file: string, private readonly io: RecordsIO = {}) {}

  private load(): Held | null {
    if (this.held) return this.held;
    const r = readJsonDetailed(this.file, isObj, this.io.read);
    if (r.status === 'busy') return null;
    const m = empty();
    if (r.status === 'ok' && isObj(r.value)) {
      for (const [id, v] of Object.entries(r.value)) {
        const rec = isPluginId(id) ? recordOf(v) : null;
        if (rec) m[id] = rec;
      }
    }
    return (this.held = m);
  }

  /** The records to change: never a view of a file that could not be read (it would replace the good one). */
  private writable(): Held {
    const m = this.load();
    if (!m) throw recordsError('busy');
    return m;
  }

  private save(next: Held): void {
    const out: Record<string, InstallRecord> = {};
    for (const id of Object.keys(next).sort()) out[id] = next[id]; // plugin ids only (never __proto__)
    const data = JSON.stringify(out, null, 2) + '\n';
    if (this.io.write) this.io.write(this.file, data);
    else {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileAtomic(this.file, data);
    }
    this.held = next;
  }

  /** A copy of the record (the held one cannot be changed through it, its keys included). */
  get(id: string): InstallRecord | undefined {
    const m = this.load();
    return m && Object.hasOwn(m, id) ? copyRecord(m[id]) : undefined;
  }

  /**
   * The index the installed plugin `id` is bound to: a private source's id; null, the official index (a record without a source,
   * every record of a 0.1.0 profile); undefined, no index (no record: a manual or bundled plugin); `busy` while the file is held by another
   * process (not known: never read as the official index).
   */
  boundSource(id: string): string | null | undefined | 'busy' {
    const m = this.load();
    if (!m) return 'busy';
    return Object.hasOwn(m, id) ? m[id].source ?? null : undefined;
  }

  /**
   * Every record as [id, copy], by id (the source plugins' rebinding, sourceplugins.ts, reads them to find the plugins a source takes back);
   * `busy` while the file is held by another process (never an empty list).
   */
  entries(): Array<[string, InstallRecord]> | 'busy' {
    const m = this.load();
    if (!m) return 'busy';
    return Object.keys(m).sort().map(id => [id, copyRecord(m[id])]);
  }

  /**
   * Binds every record `pick` chooses to the source `to` (Change key rewrites the keys of that source's records), in one write;
   * returns their ids. Nothing chosen: nothing is written. Throws `bad_record` when `to` is malformed or a chosen record is first-party (a
   * private record never is), `busy`, or the write's error code; the records change only once the write succeeded.
   */
  rebind(pick: (id: string, r: InstallRecord) => boolean, to: RecordSource): string[] {
    const m = this.writable();
    const next = Object.assign(empty(), m);
    const ids: string[] = [];
    for (const id of Object.keys(m)) {
      if (!pick(id, copyRecord(m[id]))) continue;
      const { source: _s, sourceUrl: _u, sourceKeys: _k, ...rest } = m[id];
      const rec = recordOf({ ...rest, source: to.source, sourceUrl: to.sourceUrl, sourceKeys: to.sourceKeys });
      if (!rec) throw recordsError('bad_record');
      next[id] = rec;
      ids.push(id);
    }
    if (ids.length > 0) this.save(next);
    return ids;
  }

  /** Writes the record (known fields only). Throws `bad_record` for a malformed one or id, `busy`, or the write's error code. */
  set(id: string, r: InstallRecord): void {
    const rec = recordOf(r);
    if (typeof id !== 'string' || !isPluginId(id) || !rec) throw recordsError('bad_record');
    const next = Object.assign(empty(), this.writable());
    next[id] = rec;
    this.save(next);
  }

  /** Removes the record (uninstall). No record: nothing is written. Throws `busy` or the write's error code. */
  delete(id: string): void {
    const m = this.writable();
    if (!Object.hasOwn(m, id)) return;
    const next = Object.assign(empty(), m);
    delete next[id];
    this.save(next);
  }

  /** `market` while the folder `dir` is the recorded one (device, inode) at the recorded version; otherwise `manual`. */
  sourceOf(id: string, version: string, dir: string): PluginSource {
    const r = this.get(id);
    if (!r || r.version !== version) return 'manual';
    const now = dirIdentity(dir, this.io.lstat);
    return now !== null && now.dev === r.dev && now.ino === r.ino ? 'market' : 'manual';
  }
}
