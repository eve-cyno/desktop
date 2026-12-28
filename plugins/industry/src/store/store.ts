// The Industry plugin's Store over the host's key-value storage (`eveCyno.storage`). It loads every key once on open, keeps a cache
// of validated values and serves reads from it synchronously, as copies. Writes are validated and size-checked before the host
// call, run one at a time, and reach the cache only after the host has accepted them: a failed write leaves the cache as it was.
// A stored value that fails its validator is moved aside to `quarantine:<key>:<ms>` (unless the host refuses the copy for good),
// its key goes back to the empty form, `meta.lastReset` records it, and the onReset handler hears of it once.
import type { StorageNamespace } from '@eve-cyno/plugin-api';
import { DRAFT_KEY, MARKET_KEY, META_KEY, PROJ_INDEX_KEY, SETTINGS_KEY, facKey, factsKey, keyFamily, quarantineKey, revKey } from './keys.js';
import { MIGRATIONS, freshMeta, readMeta, stepsFrom } from './migrate.js';
import type { Step } from './migrate.js';
import { BUDGET_BASIS, STORE_FULL_TEXT, allowsNewProject, entryBytes, fitsChunk, fitsValue, levelOf } from './budget.js';
import type { Usage } from './budget.js';
import { SCHEMA_VERSION } from './schema.js';
import type { Draft, Fact, FacilityProfile, Meta, MyMarket, ProjectEntry, ProjectStatus, Revision, Settings } from './schema.js';
import {
  validateDraft, validateFact, validateFacility, validateMarket, validateProjectIndex, validateRevision, validateSettings, validateStored,
} from './validate.js';
import type { Problem } from './validate.js';

export type StoreErrorCode = 'invalid' | 'too_large' | 'store_full' | 'unavailable' | 'schema_newer' | 'failed';

export class StoreError extends Error {
  readonly code: StoreErrorCode;
  /** True when the same call may succeed later (the host could not write now). */
  readonly retryable: boolean;
  readonly problems?: Problem[];
  constructor(code: StoreErrorCode, message: string, o: { retryable?: boolean; problems?: Problem[] } = {}) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
    this.retryable = o.retryable ?? false;
    if (o.problems) this.problems = o.problems;
  }
}

export type ResetInfo = { at: string; keys: string[]; reason: string };
export type MigrationStep = Step;
/** `migrations` replaces the schema version and the step table (tests inject a step; the default is SCHEMA_VERSION and MIGRATIONS). */
export type StoreOptions = { now?: () => number; migrations?: { version: number; steps: Record<number, MigrationStep> } };

const enc = new TextEncoder();
const utf8 = (s: string): number => enc.encode(s).length;
const copy = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);

/** Maps a host error ({code, message}) to a StoreError. */
function fromHost(e: unknown): StoreError {
  const code = (e as { code?: unknown })?.code;
  const msg = (e as { message?: unknown })?.message;
  const text = typeof msg === 'string' ? msg : 'storage call failed';
  if (code === 'unavailable') return new StoreError('unavailable', text, { retryable: true });
  if (code === 'too_large') return new StoreError('store_full', text);
  if (code === 'bad_params') return new StoreError('invalid', text);
  return new StoreError('failed', text);
}

export class Store {
  private readonly cache = new Map<string, unknown>();
  /** Bytes per key: UTF-8 bytes of the value's JSON plus the key's length, for every plugin key in storage. */
  private readonly sizes = new Map<string, number>();
  private tail: Promise<unknown> = Promise.resolve();
  private pendingReset: ResetInfo | null = null;
  private readonly resetHandlers: Array<(i: ResetInfo) => void> = [];
  /** A meta the host could not write (on open or at a level change): written before the next write. */
  private metaPending = false;
  /** The schema of the meta in storage (null: none there). A pending meta at another schema blocks every write until it lands. */
  private diskSchema: number | null = null;
  /**
   * The host refused a write with `too_large` (its quota is spent): usage() reads `full` whatever the Store counts. Cleared by a
   * successful delete or a successful write that adds bytes, and on reopen.
   */
  private hostFull = false;

  private constructor(private readonly storage: StorageNamespace, private readonly now: () => number) {}

  static async open(storage: StorageNamespace, o: StoreOptions = {}): Promise<Store> {
    const st = new Store(storage, o.now ?? Date.now);
    await st.load(o.migrations?.version ?? SCHEMA_VERSION, o.migrations?.steps ?? MIGRATIONS);
    return st;
  }

  private iso(): string { return new Date(this.now()).toISOString(); }

  /**
   * Reads every key, runs the migration steps on the raw stored values, then validates. Nothing is written before the corrupt
   * values are quarantined: a quarantine the host cannot write now aborts the open with a retryable error.
   */
  private async load(version: number, steps: Record<number, MigrationStep>): Promise<void> {
    let keys: string[];
    const raw = new Map<string, unknown>();
    try {
      keys = await this.storage.keys();
      for (const k of keys) raw.set(k, await this.storage.get({ key: k }));
    } catch (e) { throw fromHost(e); }
    for (const [k, v] of raw) this.sizes.set(k, utf8(JSON.stringify(v)) + k.length);

    const state = readMeta(raw, META_KEY, version);
    if (state.kind === 'newer') {
      throw new StoreError('schema_newer', `the store holds schema ${state.schema}; this build reads up to ${version}`);
    }
    if (state.kind === 'ok') this.diskSchema = state.meta.schema;

    // The values the steps see: the Store's own keys, as stored (meta and quarantine copies aside).
    const work = new Map<string, unknown>();
    for (const [k, v] of raw) {
      const f = keyFamily(k);
      if (f && f.family !== 'meta' && f.family !== 'quarantine') work.set(k, v);
    }
    const migrated = new Set<string>();
    const from = state.kind === 'ok' ? state.meta.schema : version; // a missing or corrupt meta: the values are read as current
    for (const step of stepsFrom(from, version, steps)) {
      for (const [k, v] of step(work)) {
        if (v === null) work.delete(k); else work.set(k, v);
        migrated.add(k);
      }
    }

    const corrupt: string[] = [];
    for (const [k, v] of work) {
      const r = validateStored(k, v);
      if (r !== 'not_owned' && r.length) corrupt.push(k);
    }
    if (state.kind === 'corrupt') corrupt.unshift(META_KEY);

    const at = this.iso();
    // The stored value is what is set aside, not the migrated one.
    await this.quarantineAll(corrupt.filter(k => raw.has(k)).map(k => [k, raw.get(k)]));
    const bad = new Set(corrupt);
    for (const k of migrated) {
      if (bad.has(k)) continue;
      if (work.has(k)) await this.commit(k, work.get(k));
      else if (raw.has(k)) await this.commitDelete(k);
    }
    for (const [k, v] of work) if (!bad.has(k)) this.cache.set(k, v);
    await this.sweepOrphans(raw, bad, state.kind === 'ok' ? state.meta : null);

    let meta: Meta | null = state.kind === 'ok' ? state.meta : null;
    let metaDirty = false;
    if (!meta) { meta = freshMeta(at, version); metaDirty = true; }
    if (meta.schema !== version) { meta = { ...meta, schema: version }; metaDirty = true; }
    if (corrupt.length) {
      const reason = `corrupt value reset: ${corrupt.join(', ')}`;
      meta = { ...meta, lastReset: { at, reason: reason.length > 200 ? `${reason.slice(0, 197)}...` : reason } };
      metaDirty = true;
      this.pendingReset = { at, keys: corrupt, reason: meta.lastReset!.reason };
    }

    if (metaDirty) {
      meta = { ...meta, quotaBytesSeen: this.bytes() };
      try { await this.commit(META_KEY, meta); } catch (e) {
        if (!(e instanceof StoreError && e.retryable)) throw e;
        // The host cannot write now: meta lives in memory, counts in usage, and is written before the next write.
        this.keepMeta(meta);
      }
    } else this.cache.set(META_KEY, meta);
  }

  /**
   * Sets each corrupt value aside at `quarantine:<key>:<ms>`, then deletes the keys. Every copy is tried: a host refusal that will
   * not change (the quota) drops that value, but only after the host refused it. A failure the host may not repeat (unavailable)
   * aborts with a retryable error before any key is deleted. Once every copy is safe a delete failure, retryable or not, is
   * swallowed: the key stays, is handled again on the next open, and this open reports the reset.
   */
  private async quarantineAll(items: Array<[string, unknown]>): Promise<void> {
    for (const [key, value] of items) {
      const qk = quarantineKey(key, this.now());
      try {
        await this.storage.set({ key: qk, value });
        this.sizes.set(qk, utf8(JSON.stringify(value)) + qk.length);
      } catch (e) {
        const err = fromHost(e);
        if (err.retryable) throw err;
        /* refused for good (too large for the quota): the value is dropped */
      }
    }
    for (const [key] of items) {
      try {
        await this.storage.delete({ key });
        this.sizes.delete(key);
      } catch {
        /* still in storage (every copy is already safe): found and reset again on the next open; this open reports the reset now */
      }
      this.cache.delete(key);
    }
  }

  /**
   * Deletes the revisions and the facts of projects the index does not name: what a creation whose index write failed, and whose
   * rollback delete failed too, left behind, and what a delete that took the index entry but failed on a later key
   * left behind. Skipped while the index is corrupt, while a quarantined copy of it exists, and while `meta.lastReset` names it (a
   * corrupt index whose quarantine copy the host refused for good leaves no copy behind), so a lost index never costs the revisions
   * or the facts. A delete the host refuses now is not fatal: the key leaves the cache (it is never served), still counts in usage,
   * and goes on a later open.
   */
  private async sweepOrphans(raw: ReadonlyMap<string, unknown>, bad: ReadonlySet<string>, meta: Meta | null): Promise<void> {
    if (bad.has(PROJ_INDEX_KEY)) return;
    if (meta?.lastReset?.reason.includes(PROJ_INDEX_KEY) === true) return;
    for (const k of raw.keys()) if (k.startsWith(`quarantine:${PROJ_INDEX_KEY}:`)) return;
    const indexed = new Set(((this.cache.get(PROJ_INDEX_KEY) as ProjectEntry[] | undefined) ?? []).map(e => e.id));
    for (const k of [...this.cache.keys()]) {
      const f = keyFamily(k);
      if ((f?.family !== 'rev' && f?.family !== 'facts') || indexed.has(f.id)) continue;
      try { await this.commitDelete(k); } catch { this.cache.delete(k); }
    }
  }

  private bytes(): number { let s = 0; for (const n of this.sizes.values()) s += n; return s; }

  // ---- the write path ----

  /** One write at a time, in call order. A write that succeeds is followed by the level check on meta. */
  private queue<T>(f: () => Promise<T>): Promise<T> {
    const r = this.tail.then(async () => {
      await this.flushMeta();
      const out = await f();
      await this.noteLevel();
      return out;
    });
    this.tail = r.catch(() => undefined);
    return r;
  }

  /** Keeps a meta the host did not take in memory (counted in usage) and marks it for the next write. */
  private keepMeta(meta: Meta): void {
    this.cache.set(META_KEY, meta);
    this.sizes.set(META_KEY, entryBytes(META_KEY, utf8(JSON.stringify(meta))));
    this.metaPending = true;
  }

  /**
   * Records the usage in meta.quotaBytesSeen when it now reads as another level than the recorded value: meta is written at a
   * level change, never on every put. A meta the host cannot write stays pending; the user's write has already succeeded.
   */
  private async noteLevel(): Promise<void> {
    const meta = this.cache.get(META_KEY) as Meta | undefined;
    if (!meta) return;
    const bytes = this.bytes();
    if (levelOf(bytes) === levelOf(meta.quotaBytesSeen)) return;
    const next: Meta = { ...meta, quotaBytesSeen: bytes };
    try { await this.commit(META_KEY, next); this.metaPending = false; } catch { this.keepMeta(next); }
  }

  /**
   * Writes a meta kept in memory since open; a failure leaves it pending for the next write. While the pending meta moves the
   * schema, its failure fails the write too: a row written ahead of it would sit under the old schema, where an older build
   * quarantines a row only the new schema accepts.
   */
  private async flushMeta(): Promise<void> {
    if (!this.metaPending) return;
    try {
      await this.commit(META_KEY, this.cache.get(META_KEY));
      this.metaPending = false;
    } catch (e) {
      if ((this.cache.get(META_KEY) as Meta).schema !== this.diskSchema) throw e;
      /* still pending */
    }
  }

  /** A deep copy of the value, validated, within the host's per-value cap; throws a StoreError otherwise. */
  private prepare<T>(value: T, validate: (v: unknown) => Problem[]): { value: T; text: string } {
    let text: string | undefined;
    try { text = JSON.stringify(value); } catch { /* a cycle or a BigInt */ }
    if (text === undefined) throw new StoreError('invalid', 'value is not JSON');
    const v = JSON.parse(text) as T;
    const problems = validate(v);
    if (problems.length) {
      throw new StoreError('invalid', `invalid value: ${problems.slice(0, 3).map(p => `${p.path} ${p.reason}`).join('; ')}`, { problems });
    }
    if (!fitsValue(utf8(text))) throw new StoreError('too_large', 'value is larger than 1 MiB');
    return { value: v, text };
  }

  /**
   * Sets a key on the host, then the cache. Callers hold the queue. A write that creates a project (`newProject`) is refused
   * before the host call when the usage after it would reach 95 % of the basis (budget.ts).
   */
  private async commit(key: string, value: unknown, text = JSON.stringify(value), newProject = false): Promise<void> {
    const size = entryBytes(key, utf8(text));
    const delta = size - (this.sizes.get(key) ?? 0);
    if (newProject && !allowsNewProject(this.bytes() + delta)) throw new StoreError('store_full', STORE_FULL_TEXT);
    try { await this.storage.set({ key, value }); } catch (e) {
      const err = fromHost(e);
      if (err.code === 'store_full') this.hostFull = true;
      throw err;
    }
    this.cache.set(key, value);
    this.sizes.set(key, size);
    if (key === META_KEY) this.diskSchema = (value as Meta).schema;
    if (delta > 0) this.hostFull = false;
  }

  private async commitDelete(key: string): Promise<boolean> {
    let r: boolean;
    try { r = await this.storage.delete({ key }); } catch (e) { throw fromHost(e); }
    this.cache.delete(key);
    this.sizes.delete(key);
    if (r) this.hostFull = false; // a delete of a missing key frees nothing
    return r;
  }

  /** `isNew` tells, inside the queue, whether the write creates a project. */
  private put<T>(key: string, value: T, validate: (v: unknown) => Problem[], isNew: (v: T) => boolean = () => false): Promise<void> {
    let p: { value: T; text: string };
    try { p = this.prepare(value, validate); } catch (e) { return Promise.reject(e); }
    return this.queue(() => this.commit(key, p.value, p.text, isNew(p.value)));
  }

  /** The ids of the projects the Store holds: in the index, or with a revision or a facts chunk. */
  private knownProjects(): Set<string> {
    const ids = new Set<string>();
    for (const e of (this.cache.get(PROJ_INDEX_KEY) as ProjectEntry[] | undefined) ?? []) ids.add(e.id);
    for (const k of this.cache.keys()) {
      const f = keyFamily(k);
      if (f?.family === 'rev' || f?.family === 'facts') ids.add(f.id);
    }
    return ids;
  }

  // ---- settings ----

  getSettings(): Settings { return copy((this.cache.get(SETTINGS_KEY) as Settings | undefined) ?? {}); }
  setSettings(s: Settings): Promise<void> { return this.put(SETTINGS_KEY, s, validateSettings); }

  /** The user's own market, or null when none is stored or the stored one was corrupt (quarantined on open). */
  getMarket(): MyMarket | null { return copy((this.cache.get(MARKET_KEY) as MyMarket | undefined) ?? null); }
  /** Stores the user's own market; refused with `invalid` unless validateMarket passes. */
  setMarket(m: MyMarket): Promise<void> { return this.put(MARKET_KEY, m, validateMarket); }
  /** Forgets the user's own market (no-op when none is stored). */
  clearMarket(): Promise<void> { return this.queue(() => this.commitDelete(MARKET_KEY)).then(() => undefined); }

  // ---- facilities ----

  listFacilities(): FacilityProfile[] {
    const out: FacilityProfile[] = [];
    for (const [k, v] of this.cache) if (keyFamily(k)?.family === 'fac') out.push(copy(v as FacilityProfile));
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  getFacility(id: string): FacilityProfile | null {
    const v = this.cache.get(`fac:${id}`);
    return v === undefined ? null : copy(v as FacilityProfile);
  }
  /** Stores a profile as given; validateFacility decides which fields ESI may fill (schema.ts ESI_FIELDS). */
  putFacility(f: FacilityProfile): Promise<void> {
    let key: string;
    try { key = facKey(f?.id); } catch { return Promise.reject(new StoreError('invalid', 'facility id must be a UUIDv7')); }
    return this.put(key, f, x => validateFacility(x, f.id));
  }
  deleteFacility(id: string): Promise<boolean> {
    let key: string;
    try { key = facKey(id); } catch { return Promise.reject(new StoreError('invalid', 'facility id must be a UUIDv7')); }
    return this.queue(() => this.commitDelete(key));
  }

  // ---- projects ----

  getProjectIndex(): ProjectEntry[] { return copy((this.cache.get(PROJ_INDEX_KEY) as ProjectEntry[] | undefined) ?? []); }
  /** An entry with an id the Store does not hold creates a project: refused at 95 % (budget.ts). */
  putProjectIndex(entries: ProjectEntry[]): Promise<void> {
    return this.put(PROJ_INDEX_KEY, entries, validateProjectIndex, v => {
      const known = this.knownProjects();
      return v.some(e => !known.has(e.id));
    });
  }

  getRev(id: string, n: number): Revision | null {
    let key: string;
    try { key = revKey(id, n); } catch { return null; }
    const v = this.cache.get(key);
    return v === undefined ? null : copy(v as Revision);
  }
  putRev(r: Revision): Promise<void> {
    let key: string;
    try { key = revKey(r?.id, r?.rev); } catch { return Promise.reject(new StoreError('invalid', 'revision needs a UUIDv7 id and rev 1..99999')); }
    return this.put(key, r, x => validateRevision(x, r.id, r.rev), v => !this.knownProjects().has(v.id));
  }

  /**
   * Creates a project: revision 1 first, then the index entry. Refused before any host call when the id is already known, the
   * entry and revision disagree, or the revision is not a valid revision 1; refused with STORE_FULL_TEXT at 95 %. An index write
   * failure deletes the revision again and rethrows the index error; if that delete fails too, the revision is dropped from the
   * cache and the orphan sweep removes it on the next open.
   */
  createProject(entry: ProjectEntry, rev: Revision): Promise<void> {
    let key: string;
    let r: { value: Revision; text: string };
    try {
      key = revKey(rev?.id, 1);
      if (entry?.id !== rev.id) throw new StoreError('invalid', 'the index entry and the revision name other projects');
      if (rev.rev !== 1 || rev.baseRev !== null || entry.headRev !== 1) throw new StoreError('invalid', 'a new project starts at revision 1');
      if (this.knownProjects().has(rev.id)) throw new StoreError('invalid', 'the project already exists');
      r = this.prepare(rev, x => validateRevision(x, rev.id, 1));
    } catch (e) { return Promise.reject(e instanceof StoreError ? e : new StoreError('invalid', 'revision needs a UUIDv7 id')); }
    return this.queue(async () => {
      if (this.knownProjects().has(rev.id)) throw new StoreError('invalid', 'the project already exists');
      const idx = this.prepare([...((this.cache.get(PROJ_INDEX_KEY) as ProjectEntry[] | undefined) ?? []), entry], validateProjectIndex);
      await this.commit(key, r.value, r.text, true);
      try {
        await this.commit(PROJ_INDEX_KEY, idx.value, idx.text);
      } catch (e) {
        try { await this.commitDelete(key); } catch { this.cache.delete(key); }
        throw e;
      }
    });
  }

  /**
   * Adds the next revision of a project: the revision first, then the index entry that names it as the head.
   * Refused before any host call unless the project exists, `entry` and `rev` name it, `rev.rev` is the old head + 1, `rev.baseRev`
   * is the old head and `entry.headRev` is `rev.rev`; refused with STORE_FULL_TEXT at 95 %. An index write failure deletes the new
   * revision again and rethrows, as createProject does. Then only the last three revisions are kept: older ones are deleted, and a
   * failed delete is left to a later call (the orphan sweep never removes a revision of an indexed project). A caller that read the entry
   * before an await gives `entry` as a function of the entry as it is when the write's turn comes, so a pause, a rename or a card write
   * made meanwhile is never overwritten.
   */
  addRevision(entry: ProjectEntry | ((now: ProjectEntry) => ProjectEntry), rev: Revision): Promise<void> {
    let key: string;
    let r: { value: Revision; text: string };
    const check = (): { value: ProjectEntry[]; text: string } => {
      const idx = (this.cache.get(PROJ_INDEX_KEY) as ProjectEntry[] | undefined) ?? [];
      const at = idx.findIndex(e => e.id === rev.id);
      if (at < 0) throw new StoreError('invalid', 'no such project');
      const next = typeof entry === 'function' ? entry(copy(idx[at]!)) : entry;
      if (next?.id !== rev.id) throw new StoreError('invalid', 'the index entry and the revision name other projects');
      const old = idx[at]!.headRev;
      if (rev.rev !== old + 1 || rev.baseRev !== old || next.headRev !== rev.rev) {
        throw new StoreError('invalid', `the next revision of this project is ${old + 1}, based on ${old}`);
      }
      return this.prepare(idx.map((e, i) => (i === at ? next : e)), validateProjectIndex);
    };
    try {
      key = revKey(rev?.id, rev?.rev);
      check();
      r = this.prepare(rev, x => validateRevision(x, rev.id, rev.rev));
    } catch (e) { return Promise.reject(e instanceof StoreError ? e : new StoreError('invalid', 'revision needs a UUIDv7 id and rev 1..99999')); }
    return this.queue(async () => {
      const idx = check();
      await this.commit(key, r.value, r.text, true);
      try {
        await this.commit(PROJ_INDEX_KEY, idx.value, idx.text);
      } catch (e) {
        try { await this.commitDelete(key); } catch { this.cache.delete(key); this.sizes.delete(key); }
        throw e;
      }
      const old: number[] = [];
      for (const k of this.cache.keys()) {
        const f = keyFamily(k);
        if (f?.family === 'rev' && f.id === rev.id && f.n < rev.rev - 2) old.push(f.n);
      }
      for (const n of old.sort((a, b) => a - b)) {
        try { await this.commitDelete(revKey(rev.id, n)); } catch { /* kept until the next revision */ }
      }
    });
  }

  /**
   * Sets a project's status in its index entry: `paused`, `done` (Track saw every job delivered) and
   * `archived` (marked done by hand, chip "Done (manual)") projects are neither tracked nor reserving (runner.ts), so they
   * release their claims. Refused before any host call for an unknown project or another status.
   */
  setStatus(id: string, status: 'active' | 'paused' | 'done' | 'archived'): Promise<void> {
    const next = (): { value: ProjectEntry[]; text: string } => {
      if (status !== 'active' && status !== 'paused' && status !== 'done' && status !== 'archived') throw new StoreError('invalid', 'a status is active, paused, done or archived');
      const idx = (this.cache.get(PROJ_INDEX_KEY) as ProjectEntry[] | undefined) ?? [];
      if (!idx.some(e => e.id === id)) throw new StoreError('invalid', 'no such project');
      return this.prepare(idx.map(e => (e.id === id ? { ...e, status } : e)), validateProjectIndex);
    };
    try { next(); } catch (e) { return Promise.reject(e); }
    return this.queue(async () => { const idx = next(); await this.commit(PROJ_INDEX_KEY, idx.value, idx.text); });
  }

  /**
   * Patches one index entry inside the queue (the runner's card write): the entry is read when the write's turn comes, so a
   * setStatus or deleteProject queued earlier is never overwritten. Skipped (false) when the entry is gone, its head is another
   * revision, or its status is no longer `expect.status`. Refused before any host call for another status in the patch.
   */
  patchEntry(id: string, expect: { headRev: number; status: ProjectStatus }, patch: { summary?: ProjectEntry['summary']; status?: 'done' }): Promise<boolean> {
    if (patch.status !== undefined && patch.status !== 'done') return Promise.reject(new StoreError('invalid', 'a card write only sets done'));
    return this.queue(async () => {
      const idx = (this.cache.get(PROJ_INDEX_KEY) as ProjectEntry[] | undefined) ?? [];
      const at = idx.findIndex(e => e.id === id);
      const cur = idx[at];
      if (cur === undefined || cur.headRev !== expect.headRev || cur.status !== expect.status) return false;
      const p = this.prepare(idx.map((e, i) => (i === at ? { ...e, ...patch } : e)), validateProjectIndex);
      await this.commit(PROJ_INDEX_KEY, p.value, p.text);
      return true;
    });
  }

  /**
   * Deletes a project: the index entry first, so a failed index write leaves the project whole; then
   * every revision (its basis holds the claims) and every facts chunk. A delete the host refuses after the index write is rethrown
   * once the others are tried, and the key stays in the cache so a second call removes it (the orphan sweep on a later open also
   * removes the revisions and the facts chunks of a project that left the index). Refused before any host call when the Store holds nothing of the project.
   */
  deleteProject(id: string): Promise<void> {
    const keysOf = (): string[] => [...this.cache.keys()].filter(k => {
      const f = keyFamily(k);
      return (f?.family === 'rev' || f?.family === 'facts') && f.id === id;
    });
    if (!this.knownProjects().has(id)) return Promise.reject(new StoreError('invalid', 'no such project'));
    return this.queue(async () => {
      const idx = (this.cache.get(PROJ_INDEX_KEY) as ProjectEntry[] | undefined) ?? [];
      if (idx.some(e => e.id === id)) {
        const p = this.prepare(idx.filter(e => e.id !== id), validateProjectIndex);
        await this.commit(PROJ_INDEX_KEY, p.value, p.text);
      }
      let first: unknown;
      for (const k of keysOf()) {
        try { await this.commitDelete(k); } catch (e) { first ??= e; }
      }
      if (first !== undefined) throw first;
    });
  }

  /** Deletes one revision; false when there was none. */
  deleteRev(id: string, n: number): Promise<boolean> {
    let key: string;
    try { key = revKey(id, n); } catch { return Promise.reject(new StoreError('invalid', 'revision needs a UUIDv7 id and rev 1..99999')); }
    return this.queue(() => this.commitDelete(key));
  }

  /** The chunk numbers of a project's facts, in order. */
  private chunks(id: string): number[] {
    const ns: number[] = [];
    for (const k of this.cache.keys()) {
      const f = keyFamily(k);
      if (f?.family === 'facts' && f.id === id) ns.push(f.n);
    }
    return ns.sort((a, b) => a - b);
  }
  getFacts(id: string): Fact[] {
    const out: Fact[] = [];
    for (const n of this.chunks(id)) out.push(...copy(this.cache.get(factsKey(id, n)) as Fact[]));
    return out;
  }
  /** Appends a fact to the project's last chunk, or opens a new chunk when the last one would pass 256 KiB. */
  appendFact(id: string, fact: Fact): Promise<void> {
    let p: { value: Fact; text: string };
    try {
      factsKey(id, 0);
      p = this.prepare(fact, validateFact);
    } catch (e) { return Promise.reject(e instanceof StoreError ? e : new StoreError('invalid', 'project id must be a UUIDv7')); }
    return this.queue(async () => {
      const ns = this.chunks(id);
      let n = ns.length ? ns[ns.length - 1]! : 0;
      const last = (this.cache.get(factsKey(id, n)) as Fact[] | undefined) ?? [];
      let chunk = [...last, p.value];
      let text = JSON.stringify(chunk);
      if (last.length && !fitsChunk(utf8(text))) { n++; chunk = [p.value]; text = JSON.stringify(chunk); }
      await this.commit(factsKey(id, n), chunk, text, !this.knownProjects().has(id));
    });
  }

  /**
   * Appends a batch of facts in order: the last chunk is filled, then a new chunk opens each time the next fact
   * would pass 256 KiB, one `set` per chunk touched, in chunk order. An empty batch or one invalid fact refuses the whole batch
   * before any host call. A failed `set` puts the chunks written before it back as they were, so a batch is kept whole or not at all.
   */
  appendFacts(id: string, facts: Fact[]): Promise<void> {
    let ps: Fact[];
    try {
      factsKey(id, 0);
      if (!Array.isArray(facts) || facts.length === 0) throw new StoreError('invalid', 'a batch holds at least one fact');
      ps = facts.map(f => this.prepare(f, validateFact).value);
    } catch (e) { return Promise.reject(e instanceof StoreError ? e : new StoreError('invalid', 'project id must be a UUIDv7')); }
    return this.queue(async () => {
      const ns = this.chunks(id);
      let n = ns.length ? ns[ns.length - 1]! : 0;
      const writes: Array<{ n: number; chunk: Fact[]; text: string; before: Fact[] | undefined }> = [];
      let before = this.cache.get(factsKey(id, n)) as Fact[] | undefined;
      let chunk = [...(before ?? [])];
      for (const f of ps) {
        const next = [...chunk, f];
        if (chunk.length && !fitsChunk(utf8(JSON.stringify(next)))) {
          writes.push({ n, chunk, text: JSON.stringify(chunk), before });
          n++; before = undefined; chunk = [f];
        } else chunk = next;
      }
      writes.push({ n, chunk, text: JSON.stringify(chunk), before });
      const fresh = !this.knownProjects().has(id);
      const done: typeof writes = [];
      try {
        for (const w of writes) {
          if (w.before !== undefined && w.chunk.length === w.before.length) continue;
          await this.commit(factsKey(id, w.n), w.chunk, w.text, fresh && done.length === 0);
          done.push(w);
        }
      } catch (e) {
        for (const w of done.reverse()) {
          try {
            if (w.before === undefined) await this.commitDelete(factsKey(id, w.n));
            else await this.commit(factsKey(id, w.n), w.before);
          } catch { /* the facts stay; the batch is not retried by the Store */ }
        }
        throw e;
      }
    });
  }

  // ---- wizard draft ----

  /** The wizard draft in progress, or null when there is none (an absent key or the null an earlier version wrote). */
  getDraft(): Draft { return copy((this.cache.get(DRAFT_KEY) as Draft | undefined) ?? null); }
  /** Stores the one draft, replacing any earlier one; null is accepted (an earlier version's stored value). */
  putDraft(d: Draft): Promise<void> { return this.put(DRAFT_KEY, d, validateDraft); }
  /** Drops the draft (on project creation or discard); a no-op when there is none. */
  clearDraft(): Promise<void> { return this.queue(() => this.commitDelete(DRAFT_KEY)).then(() => undefined); }

  // ---- usage and resets ----

  usage(): Usage {
    const bytes = this.bytes();
    return { bytes, basis: BUDGET_BASIS, level: this.hostFull ? 'full' : levelOf(bytes) };
  }

  /** The handler hears of a reset once: a reset found on open goes to the first handler registered. */
  onReset(handler: (i: ResetInfo) => void): void {
    this.resetHandlers.push(handler);
    const r = this.pendingReset;
    if (r) {
      this.pendingReset = null;
      queueMicrotask(() => handler(copy(r)));
    }
  }
}
