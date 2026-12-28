// The main page's copy of what the plugin keeps in `eveCyno.storage`: the profile index, the active profile, per-scope layouts and the remembered names.
// Storage is read once (load); everything after that is served from memory and written back (layouts and names debounced, profiles at once).
// Nothing stored is trusted: a profile goes through migrateProfile, a layout is rebuilt entry by entry. A profile written by a NEWER plugin version
// is never overwritten (see `status`): the plugin runs on a default profile in memory until setProfile(..., { replaceNewer: true }).
import type { StorageNamespace } from '@eve-cyno/plugin-api';
import { isCharKey, isOverlayKey, isProfileId } from '../logic/ids.js';
import { LIMITS } from '../logic/limits.js';
import { defaultProfile, migrateProfile, newProfileId } from '../logic/profile.js';
import { defaultStatusSettings, migrateStatusSettings, type StatusSettings } from '../logic/statussettings.js';
import { K, parseLayoutKey } from '../logic/storekeys.js';
import type { CharKey, OverlayKey, Profile, Rect, WindowLite } from '../logic/types.js';
import { askAgain, codeOf } from './retry.js';
import type { Timers } from './visibility.js';

export type ProfileStatus = 'ok' | 'newer' | 'invalid';
/** What the settings view reads to explain why the profile it shows is a default: `profile` 'newer' = stored by a newer plugin version (kept untouched),
 *  'invalid' = stored but unreadable (kept untouched); `index` 'invalid' = the profile index is unreadable (no profile is written until it is replaced).
 *  `error` = the error code when load() gave up (storage unavailable after the backoff, or another error): the plugin runs on defaults.
 *  `write` = the code of the last storage write that failed (null after a write that worked).
 *  While profile/index is not ok or `error` is set, nothing is written except by setProfile (layouts and names stay in memory). */
export interface StoreStatus { profile: ProfileStatus; index: 'ok' | 'invalid'; error: string | null; write: string | null }
export type StoreEvent = 'profile' | 'layout' | 'names' | 'status' | 'statusSettings';
export type Scope = 'flat' | CharKey;
/** Why the status settings in force are the defaults: the stored document is from a newer plugin version ('newer', kept untouched) or unreadable ('invalid'). */
export type StatusSettingsProblem = 'newer' | 'invalid';
export interface ProfileMeta { id?: string; name: string; accent: string }
/** What importProfiles did: the new profile ids, the layouts it stored and the layouts it left out. */
export interface ImportResult { ids: string[]; layouts: number; dropped: number }
/** Errors of the profile operations carry a `code`: limit, last, name_empty, name_dup, unread, index, readonly, unknown, empty. */
export type StoreErrorCode = 'limit' | 'last' | 'name_empty' | 'name_dup' | 'unread' | 'index' | 'readonly' | 'unknown' | 'empty';
const BAD_NAME_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
/** A profile name as stored: control and format characters out, trimmed, at most 40 code points. */
export function cleanProfileName(s: string): string { return Array.from(String(s).replace(BAD_NAME_CHARS, ' ').replace(/\s+/g, ' ').trim()).slice(0, LIMITS.nameChars).join('').trim(); }

const NAMES_MAX = 256;
const LOAD_BACKOFF_MS = [1000, 2000, 4000, 8000];
const READ_TIMEOUT_MS = 30_000;
/** At most this many storage reads of a snapshot are in flight (the host's cap of 100 calls a second is shared with every overlay page). */
const READ_CONCURRENCY = 4;
/** `fn` over `items`, at most `n` at a time; results in the order of `items`. */
async function inPool<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { for (;;) { const i = next++; if (i >= items.length) return; out[i] = await fn(items[i]); } }));
  return out;
}
/** At most 40 code points and 64 UTF-16 units: the bus (bind name) drops anything longer. */
function clip(s: string): string {
  let out = '';
  let n = 0;
  for (const ch of s) { if (n >= LIMITS.nameChars || out.length + ch.length > 64) break; out += ch; n++; }
  return out;
}
const RETRY_MS = 5000;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const isRect = (r: unknown): r is Rect => typeof r === 'object' && r !== null && finite((r as Rect).x) && finite((r as Rect).y) && finite((r as Rect).width) && finite((r as Rect).height) && (r as Rect).width > 0 && (r as Rect).height > 0;
const copyRect = (r: Rect): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });

export class Store {
  private ids: string[] = ['p1'];
  private active = 'p1';
  private prof: Profile = defaultProfile('p1', 'Default');
  private st: StoreStatus = { profile: 'ok', index: 'ok', error: null, write: null };
  private layouts = new Map<Scope, Record<string, Rect>>();
  private nameMap: Record<CharKey, string> = {};
  private ss: StatusSettings = defaultStatusSettings(); // per install, not per profile
  private ssProblem: StatusSettingsProblem | null = null;
  private meta = new Map<string, ProfileMeta>(); // id -> name and accent of every profile in the index (the view's select)
  private waiting = new Map<string, unknown>(); // storage key -> pending write timer
  private listeners = new Set<(e: StoreEvent) => void>();
  private readonly debounceMs: number;
  private readonly clock: Timers<unknown>;

  private readonly storage: Pick<StorageNamespace, 'get' | 'set' | 'keys' | 'delete'>;
  private readonly raw: Pick<StorageNamespace, 'get' | 'set' | 'keys' | 'delete'>;
  constructor(storage: Pick<StorageNamespace, 'get' | 'set' | 'keys' | 'delete'>, opts: { debounceMs?: number; timers?: Timers<unknown> } = {}) {
    this.debounceMs = opts.debounceMs ?? 250;
    this.clock = opts.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) };
    this.raw = storage;
    this.storage = {
      get: ((a: never) => this.again(() => storage.get(a))) as typeof storage.get,
      set: ((a: never) => this.again(() => storage.set(a))) as typeof storage.set,
      keys: ((...a: never[]) => this.again(() => (storage.keys as (...x: never[]) => Promise<string[]>)(...a))) as typeof storage.keys,
      delete: ((a: never) => this.again(() => storage.delete(a))) as typeof storage.delete,
    };
  }

  /** One storage call, asked again while the host answers `rate_limited` (askAgain: RATE_BACKOFF_MS, jittered, on the store's clock); any other error, or the
   *  last refusal, goes to the caller. With `alive`, a retry is not made once it says false (the key was cancelled, deleted or written anew): that throws `cancelled`. */
  private again<T>(op: () => Promise<T>, alive?: () => boolean): Promise<T> {
    return askAgain(op, { sleep: (ms) => new Promise<void>((r) => { this.clock.set(r, ms); }), alive });
  }

  /** The newest write or delete of each key: an older one that is waiting to be asked again drops itself (`alive`). */
  private newest = new Map<string, number>();
  private epoch = 0; // bumped at every read of the storage (a start, a profile switch, create, import, reload): a write armed before it belongs to the old state
  private stamp = 0;
  private claim(key: string): () => boolean {
    const mine = ++this.stamp;
    this.newest.set(key, mine);
    return () => this.newest.get(key) === mine;
  }
  /** Deletes one key; its own retries stop when a newer write or delete of the key exists. A failure is the caller's only: flush() (a switch, a create,
   *  an import, an export) waits for the delete but never fails because of it. */
  private async del(key: string): Promise<void> {
    const alive = this.claim(key);
    this.deleting.set(key, (this.deleting.get(key) ?? 0) + 1); // the key names its profile: a read of the storage (a switch) does not cancel the delete
    const p = (async (): Promise<void> => {
      try { await this.again(() => this.raw.delete({ key }), alive); } catch (e) { if (codeOf(e) !== 'cancelled') throw e; }
    })();
    const done: Promise<void> = p.then(() => undefined, () => undefined).finally(() => { this.inflight.delete(done); });
    this.inflight.add(done); // what flush() waits for: settles with the delete, never rejects
    try { await p; } finally {
      const n = (this.deleting.get(key) ?? 1) - 1; // this delete is over, overtaken or not: the mark stays only while another delete of the key runs
      if (n > 0) this.deleting.set(key, n); else this.deleting.delete(key);
    }
  }
  private deleting = new Map<string, number>(); // key -> deletes of it in flight (the newest claim of such a key is kept across reads)

  // ---- loading ------------------------------------------------------------------------------------------------------------------------
  /** Reads the storage. A brief `unavailable` (a file lock) is retried after 1, 2, 4 and 8 s; then, and at once for any other error, the failure is
   *  put in status().error and the plugin goes on with defaults (nothing is written). Never rejects. */
  load(): Promise<void> { return this.reload(); }

  /** Reads the storage again (the same backoff), only after a failed read (a healthy store is left alone). Single flight: a call while one is running gets that run.
   *  Success clears `error` and runs the newer/invalid check on what is stored. What the plugin held while the read had failed is NOT written: layouts are dropped (the
   *  stored ones win; the spots seeded meanwhile were not the user's choices), names are added only for keys the storage does not have. Failure keeps `error`. Never rejects. */
  reload(): Promise<void> {
    if (this.running === null && this.loaded && this.st.error === null) return Promise.resolve(); // a healthy store is not read again
    return this.begin();
  }
  private begin(): Promise<void> {
    if (this.running === null) {
      const gen = ++this.gen;
      const run = this.run(gen).finally(() => { if (this.running === run) this.running = null; this.clock.clear(guard); });
      this.running = run;
      // A read that never answers must not leave the view waiting for ever: after 30 s it counts as failed (error "timeout"), so Retry can start a new read.
      // The old read is left behind: when it ends late it changes nothing.
      const guard = this.clock.set(() => {
        if (this.running !== run) return;
        this.gen++;
        this.running = null; this.loading = false;
        this.st.error = 'timeout';
        this.emit('status');
      }, READ_TIMEOUT_MS);
    }
    return this.running;
  }
  private gen = 0;
  private running: Promise<void> | null = null;
  private loaded = false; // a read has worked at least once
  private loading = false;

  private async run(gen: number): Promise<void> {
    this.loading = true;
    this.epoch++; // every write that waits to be asked again was armed for what was read before
    for (const k of [...this.newest.keys()]) if (!this.deleting.has(k)) this.newest.delete(k); // deletes stay: they are addressed by profile id
    for (const t of this.waiting.values()) this.clock.clear(t); // nothing armed before this read may write over what it finds
    this.waiting.clear(); this.pending.clear();
    const before = JSON.stringify(this.ss);
    const held = this.st.error !== null ? { layouts: new Map([...this.layouts].map(([k, v]) => [k, { ...v }] as [Scope, Record<string, Rect>])), names: { ...this.nameMap } } : null;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.doLoad();
        if (gen !== this.gen) return; // this read was given up on (timeout): its late answer changes nothing
        this.st.error = null;
        this.loaded = true;
        this.loading = false;
        if (held !== null) this.mergeHeld(held);
        this.emit('status');
        if (JSON.stringify(this.ss) !== before) this.emit('statusSettings');
        return;
      } catch (e) {
        if (gen !== this.gen) return;
        const code = codeOf(e);
        if (held !== null) { this.layouts = new Map(held.layouts); this.nameMap = { ...held.names }; } // a failed read must not drop what is held
        if (code !== 'unavailable' || attempt >= LOAD_BACKOFF_MS.length) {
          this.loading = false;
          this.st.error = code;
          this.emit('status');
          return;
        }
        await new Promise<void>((r) => { this.clock.set(r, LOAD_BACKOFF_MS[attempt]); });
      }
    }
  }

  private mergeHeld(held: { layouts: Map<Scope, Record<string, Rect>>; names: Record<CharKey, string> }): void {
    let added = false;
    for (const [k, v] of Object.entries(held.names)) if (!(k in this.nameMap)) { this.nameMap[k] = v; added = true; }
    if (added) this.later(K.names, () => this.nameMap);
  }

  private async doLoad(): Promise<void> {
    this.st = { profile: 'ok', index: 'ok', error: null, write: this.st.write };
    this.ids = ['p1'];
    const idx = await this.read(K.index);
    let first = false;
    if (idx === null) { first = true; this.ids = ['p1']; }
    else {
      const ids = (idx as { ids?: unknown } | null)?.ids;
      const ok = typeof idx === 'object' && (idx as { v?: unknown }).v === 1 && Array.isArray(ids) && ids.length >= 1 && ids.length <= LIMITS.profiles
        && ids.every(isProfileId) && new Set(ids as string[]).size === ids.length;
      if (ok) this.ids = ids as string[]; else { this.st.index = 'invalid'; this.ids = ['p1']; }
    }
    const act = await this.read(K.active);
    this.active = typeof act === 'string' && this.ids.includes(act) ? act : this.ids[0];

    const raw = await this.read(K.profile(this.active));
    if (raw === null) {
      this.prof = defaultProfile(this.active, this.active === 'p1' ? 'Default' : 'Profile');
      if (this.st.index === 'ok') await this.write(K.profile(this.active), this.prof);
    } else {
      const m = migrateProfile(raw);
      if (m.ok && m.profile.id === this.active) {
        this.prof = m.profile;
        if (m.changed && this.st.index === 'ok') await this.write(K.profile(this.active), this.prof);
      } else {
        this.st.profile = !m.ok && m.error === 'newer' ? 'newer' : 'invalid';
        this.prof = defaultProfile(this.active, 'Default');
      }
    }
    await this.loadMeta();
    if (first) await this.write(K.index, { v: 1, ids: this.ids });
    if (this.st.index === 'ok' && (first || act !== this.active)) await this.write(K.active, this.active);

    this.layouts.clear();
    for (const k of await this.storage.keys()) {
      const p = parseLayoutKey(k);
      if (p === null || p.profileId !== this.active) continue;
      const rec = await this.read(k);
      const clean = this.sanitizeLayout(rec);
      if (Object.keys(clean).length > 0) this.layouts.set(p.scope, clean);
    }
    const names = await this.read(K.names);
    this.nameMap = {};
    if (typeof names === 'object' && names !== null && !Array.isArray(names)) {
      for (const [k, v] of Object.entries(names)) if (isCharKey(k) && typeof v === 'string' && v !== '' && Object.keys(this.nameMap).length < NAMES_MAX) this.nameMap[k] = clip(v);
    }
    await this.loadStatusSettings();
  }

  /** Nothing stored = the defaults, not written. A repaired document is written back; a newer or unreadable one is kept as it is (the defaults run in memory). */
  private async loadStatusSettings(): Promise<void> {
    const raw = await this.read(K.status);
    this.ss = defaultStatusSettings();
    this.ssProblem = null;
    if (raw === null) return;
    const m = migrateStatusSettings(raw);
    if (m.ok) {
      this.ss = m.settings;
      if (m.changed) await this.write(K.status, m.settings);
    } else this.ssProblem = m.error;
  }

  private async loadMeta(): Promise<void> {
    this.meta = new Map();
    for (const id of this.ids) {
      const raw = id === this.active && this.st.profile === 'ok' ? this.prof : await this.read(K.profile(id));
      const r = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw as { name?: unknown; accent?: unknown } : {};
      const name = typeof r.name === 'string' && cleanProfileName(r.name) !== '' ? cleanProfileName(r.name) : id;
      const accent = typeof r.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.accent) ? r.accent : defaultProfile(id, '').accent;
      this.meta.set(id, { name, accent });
    }
  }

  private async read(key: string): Promise<unknown> {
    const v = await this.storage.get({ key });
    return v === undefined ? null : v;
  }
  private sanitizeLayout(rec: unknown): Record<string, Rect> {
    const out: Record<string, Rect> = {};
    if (typeof rec !== 'object' || rec === null || Array.isArray(rec)) return out;
    for (const [k, r] of Object.entries(rec)) {
      if (!isOverlayKey(k) || !isRect(r) || Object.keys(out).length >= LIMITS.overlays) continue;
      out[k] = copyRect(r);
    }
    return out;
  }

  // ---- reading ------------------------------------------------------------------------------------------------------------------------
  profile(): Profile { return this.prof; }
  activeId(): string { return this.active; }
  profileIds(): string[] { return this.ids.slice(); }
  status(): StoreStatus { return { ...this.st }; }
  /** True once storage has been read (the view is read only until then). */
  isLoaded(): boolean { return this.loaded; }
  /** Id, name and accent of every profile, in index order. */
  profiles(): Required<ProfileMeta>[] { return this.ids.map((id) => ({ id, ...(this.meta.get(id) ?? { name: id, accent: defaultProfile(id, '').accent }) })); }
  /** Why `name` cannot be the name of the ACTIVE profile: empty after cleaning, or another profile has it (case-insensitive); else null. */
  nameProblem(name: string): 'name_empty' | 'name_dup' | null {
    const n = cleanProfileName(name);
    if (n === '') return 'name_empty';
    for (const [id, m] of this.meta) if (id !== this.active && m.name.toLowerCase() === n.toLowerCase()) return 'name_dup';
    return null;
  }
  /** How many per-character layout scopes the active profile has (what turning off "layout per active character" would delete). */
  perActiveCount(): number { return [...this.layouts.keys()].filter((k) => k !== 'flat').length; }
  /** A copy of one scope's layout (overlay key -> overlay rect, DIP); empty when nothing was placed there. */
  layout(scope: Scope): Record<string, Rect> {
    const rec = this.layouts.get(scope) ?? {};
    const out: Record<string, Rect> = {};
    for (const [k, r] of Object.entries(rec)) out[k] = copyRect(r);
    return out;
  }
  names(): Record<CharKey, string> { return { ...this.nameMap }; }
  /** The status settings (a copy). */
  statusSettings(): StatusSettings { return JSON.parse(JSON.stringify(this.ss)) as StatusSettings; }
  /** Why `statusSettings()` is the defaults although something is stored; null when it is what is stored (or nothing is). */
  statusSettingsProblem(): StatusSettingsProblem | null { return this.ssProblem; }

  onChange(cb: (e: StoreEvent) => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit(e: StoreEvent): void { for (const l of [...this.listeners]) { try { l(e); } catch { /* a listener must not break the store */ } } }

  private frozen(): boolean { return this.st.profile !== 'ok' || this.st.index !== 'ok' || this.st.error !== null; }

  // ---- writing ------------------------------------------------------------------------------------------------------------------------
  /** Replaces the ACTIVE profile (its id must be the active id). Validated like anything stored. Refused while the stored one is newer/unreadable unless
   *  `replaceNewer`, and while the profile index is unreadable. Profile create/duplicate/delete/switch are here too. */
  private wq: Promise<unknown> = Promise.resolve();
  /** Profile writes run one after the other, so a read-modify-write never lands on a state that moved. */
  private pserial<T>(fn: () => Promise<T>): Promise<T> { const r = this.wq.then(fn, fn); this.wq = r.catch(() => undefined); return r; }
  setProfile(p: Profile, opts: { replaceNewer?: boolean } = {}): Promise<void> { return this.pserial(() => this.setProfileNow(p, opts)); }
  /** `fn` gets a copy of the profile in force when the write is its turn and returns the profile to store, or null for no write. */
  updateProfile(fn: (p: Profile) => Profile | null): Promise<void> {
    return this.pserial(async () => { const next = fn(JSON.parse(JSON.stringify(this.prof)) as Profile); if (next !== null) await this.setProfileNow(next); });
  }
  private async setProfileNow(p: Profile, opts: { replaceNewer?: boolean } = {}): Promise<void> {
    if (this.st.error !== null) throw new Error('storage was not read: nothing is written');
    const m = migrateProfile(p);
    if (!m.ok) throw new Error(`invalid profile (${m.error})`);
    if (m.profile.id !== this.active) throw new Error('only the active profile can be set');
    if (this.st.index !== 'ok') throw new Error('the profile index is unreadable: nothing is written');
    if (this.st.profile !== 'ok' && opts.replaceNewer !== true) throw new Error(`the stored profile is ${this.st.profile}: it is kept`);
    await this.storage.set({ key: K.profile(this.active), value: m.profile });
    this.prof = m.profile;
    this.meta.set(this.active, { name: cleanProfileName(m.profile.name) || this.active, accent: m.profile.accent });
    const was = this.st.profile;
    this.st.profile = 'ok';
    this.emit('profile');
    if (was !== 'ok') {
      this.emit('status');
      if (!this.frozen()) { for (const sc of this.layouts.keys()) this.laterLayout(sc); this.later(K.names, () => this.nameMap); } // what was held back while frozen
    }
  }

  /** Drops `linked` from every profile that has entries (one write each): the plugin runs without the `characters` namespace, so host ids and group names it got
   *  under an earlier grant must not stay. The active profile goes through setProfile; the others are rewritten as stored, minus that one field. Returns how many. */
  async dropLinked(): Promise<number> {
    if (this.st.error !== null || !this.loaded || this.st.index !== 'ok') return 0;
    let n = 0;
    for (const id of this.ids) {
      if (id === this.active) {
        if (this.st.profile === 'ok' && (this.prof.linked?.length ?? 0) > 0) { const { linked: _l, ...rest } = this.prof; await this.setProfile(rest as Profile); n++; }
        continue;
      }
      const raw = await this.read(K.profile(id));
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
      const rec = raw as Record<string, unknown>;
      const m = migrateProfile(rec);
      if (!m.ok && m.error === 'newer') continue; // a newer version's record is kept as it is
      if (!Array.isArray(rec.linked) || rec.linked.length === 0) continue;
      const { linked: _l, ...rest } = rec;
      await this.write(K.profile(id), rest);
      n++;
    }
    return n;
  }

  /** Replaces the status settings. Validated like anything stored (clamped); written at once. Refused (code unread) while the storage was not read, and (code
   *  readonly) while the stored document is newer or unreadable unless `replaceNewer`. */
  async setStatusSettings(next: StatusSettings, opts: { replaceNewer?: boolean } = {}): Promise<void> {
    if (this.st.error !== null || !this.loaded) this.fail('unread', 'storage was not read: nothing is written');
    const m = migrateStatusSettings(next);
    if (!m.ok) throw new Error(`invalid status settings (${m.error})`);
    if (this.ssProblem !== null && opts.replaceNewer !== true) this.fail('readonly', `the stored status settings are ${this.ssProblem}: they are kept`);
    await this.storage.set({ key: K.status, value: m.settings });
    this.ss = m.settings;
    this.ssProblem = null;
    this.emit('statusSettings');
  }

  /** Remembers where an overlay is in a scope: in memory at once, in storage 250 ms after the last call for that scope. */
  place(scope: Scope, key: OverlayKey, r: Rect): void {
    if (!isOverlayKey(key) || !isRect(r) || (scope !== 'flat' && !isCharKey(scope))) return;
    const rec = this.layouts.get(scope) ?? {};
    if (!(key in rec) && Object.keys(rec).length >= LIMITS.overlays) return;
    rec[key] = copyRect(r);
    this.layouts.set(scope, rec);
    this.laterLayout(scope);
    this.emit('layout');
  }

  /** Takes one overlay out of a scope's layout (undo of the first placement of a key). */
  unplace(scope: Scope, key: OverlayKey): void {
    const rec = this.layouts.get(scope);
    if (rec === undefined || !(key in rec)) return;
    delete rec[key];
    this.laterLayout(scope);
    this.emit('layout');
  }

  private laterLayout(scope: Scope): void { this.later(K.layout(this.active, scope), () => this.layouts.get(scope) ?? {}); }

  /** Sets width and height of every entry of every layout scope of the active profile to the profile's size for that key (`sizes[key]`, `sizes.login` for a
   *  login spot, else `size`); corners stay. True when something changed. The caller refreshes the overlays (MainApp.applyProfileSizes). */
  applySizes(): boolean {
    const p = this.prof;
    const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(p.sizes, k);
    let changed = false;
    for (const [scope, rec] of this.layouts) {
      let any = false;
      for (const [key, r] of Object.entries(rec)) {
        const want = has(key) ? p.sizes[key] : key.startsWith('login:') && has('login') ? p.sizes.login : p.size;
        if (r.width === want.width && r.height === want.height) continue;
        rec[key] = { x: r.x, y: r.y, width: want.width, height: want.height };
        any = true;
      }
      if (any) { changed = true; this.laterLayout(scope); }
    }
    if (changed) this.emit('layout');
    return changed;
  }

  // ---- profiles and layouts ---------------------------------------------------------------------------------------------------------------
  private fail(code: StoreErrorCode, msg: string): never { throw Object.assign(new Error(msg), { code }); }
  /** Refuses (with a code) unless writing is allowed: storage read, index readable, and (unless `allowNewer`) the active profile not newer/unreadable. */
  private writable(allowNewer = false): void {
    if (this.st.error !== null || !this.loaded) this.fail('unread', 'storage was not read: nothing is written');
    if (this.st.index !== 'ok') this.fail('index', 'the profile index is unreadable: nothing is written');
    if (this.st.profile !== 'ok' && !allowNewer) this.fail('readonly', `the stored profile is ${this.st.profile}: it is kept`);
  }
  private opq: Promise<unknown> = Promise.resolve();
  /** Profile structure operations (new, delete, switch, import) run one after the other: two at once could lose an index write or pick the same id. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.opq.then(() => undefined, () => undefined).then(() => this.wq).then(fn); // a profile write in flight (a name sync) ends first: it must not land on the next active profile
    this.opq = r.catch(() => undefined);
    return r;
  }
  private uniqueName(base: string): string {
    const stem = cleanProfileName(base) || 'Profile';
    const taken = new Set([...this.meta.values()].map((m) => m.name.toLowerCase()));
    let name = stem;
    for (let i = 2; taken.has(name.toLowerCase()); i++) { const sfx = ` (${i})`; name = Array.from(stem).slice(0, LIMITS.nameChars - sfx.length).join('').trimEnd() + sfx; }
    return name;
  }
  private cancel(match: (key: string) => boolean): void {
    for (const [k, t] of [...this.waiting]) if (match(k)) { this.clock.clear(t); this.waiting.delete(k); this.pending.delete(k); }
    for (const k of [...this.newest.keys()]) if (match(k)) this.newest.delete(k); // a write of that key that is waiting to be asked again drops itself
  }
  /** Points the store at `id` (already in the index): writes the active id, reads that profile and its layouts, tells the listeners. */
  private async activate(id: string): Promise<void> {
    await this.storage.set({ key: K.active, value: id });
    await this.begin();
    this.emit('profile');
    this.emit('layout');
  }

  /** A new profile (default settings, or with `clone` a copy of the active one with all its layouts) becomes the active profile. Its name is made up
   *  ("New profile", "<name> copy", numbered when taken); the view renames it. Refused at 16 profiles (code limit). */
  createProfile(o: { clone?: boolean } = {}): Promise<string> { return this.serial(() => this.doCreate(o)); }
  private async doCreate(o: { clone?: boolean }): Promise<string> {
    this.writable(o.clone !== true); // a New profile is also the way out of a corrupt or newer-only profile; a Clone would copy it
    if (this.ids.length >= LIMITS.profiles) this.fail('limit', `at most ${LIMITS.profiles} profiles`);
    await this.flush();
    const id = newProfileId(this.ids);
    const name = this.uniqueName(o.clone === true ? `${this.prof.name} copy` : 'New profile');
    const base = o.clone === true ? { ...(JSON.parse(JSON.stringify(this.prof)) as Profile), id, name } : defaultProfile(id, name);
    const m = migrateProfile(base);
    if (!m.ok) this.fail('unknown', 'invalid profile');
    await this.write(K.profile(id), m.profile);
    if (o.clone === true) for (const [scope, rec] of this.layouts) await this.write(K.layout(id, scope), rec);
    await this.write(K.index, { v: 1, ids: [...this.ids, id] });
    await this.activate(id);
    return id;
  }

  /** Renames the active profile. Empty (code name_empty) or another profile's name, any case (name_dup), is refused. */
  async renameProfile(name: string): Promise<void> {
    this.writable();
    const bad = this.nameProblem(name);
    if (bad !== null) this.fail(bad, bad === 'name_empty' ? 'enter a name' : 'another profile has this name');
    await this.updateProfile((p) => ({ ...p, name: cleanProfileName(name) }));
  }

  /** Deletes the active profile with its layouts; the profile before it in the index (or the first) becomes active. The last profile stays (code last). */
  deleteProfile(id: string): Promise<void> { return this.serial(() => this.doDelete(id)); }
  private async doDelete(id: string): Promise<void> {
    this.writable();
    if (id !== this.active) this.fail('unknown', 'that profile is no longer the one in force');
    if (this.ids.length <= 1) this.fail('last', 'a profile is always kept');
    const gone = this.active;
    const rest = this.ids.filter((x) => x !== gone);
    const next = rest[Math.min(Math.max(this.ids.indexOf(gone) - 1, 0), rest.length - 1)];
    this.cancel((k) => k === K.profile(gone) || parseLayoutKey(k)?.profileId === gone);
    await this.write(K.index, { v: 1, ids: rest });
    await this.activate(next);
    for (const k of await this.storage.keys()) if (k === K.profile(gone) || parseLayoutKey(k)?.profileId === gone) await this.del(k);
  }

  /** Makes another profile of the index the active one: what waits to be written goes first, then that profile and its layouts are read. Allowed from a
   *  newer/unreadable profile (nothing is written to it); refused when storage was not read or the index is unreadable. */
  switchProfile(id: string): Promise<void> { return this.serial(() => this.doSwitch(id)); }
  private async doSwitch(id: string): Promise<void> {
    this.writable(true);
    if (!this.ids.includes(id)) this.fail('unknown', 'unknown profile');
    if (id === this.active) return;
    await this.flush();
    await this.activate(id);
  }

  /** Deletes every per-character layout of the active profile (the flat one stays). Returns how many scopes went. */
  async clearPerActiveLayouts(): Promise<number> {
    this.writable();
    const stored = (await this.storage.keys()).filter((k) => { const p = parseLayoutKey(k); return p !== null && p.profileId === this.active && p.scope !== 'flat'; });
    const scopes = new Set<string>([...this.layouts.keys()].filter((k) => k !== 'flat'));
    for (const k of stored) scopes.add(parseLayoutKey(k)?.scope as string);
    this.cancel((k) => { const p = parseLayoutKey(k); return p !== null && p.profileId === this.active && p.scope !== 'flat'; });
    for (const sc of scopes) this.layouts.delete(sc);
    for (const k of stored) await this.del(k);
    if (scopes.size > 0) this.emit('layout');
    return scopes.size;
  }

  /** Deletes the layout of one scope of the active profile. */
  async resetLayout(scope: Scope): Promise<void> {
    this.writable();
    const key = K.layout(this.active, scope);
    this.cancel((k) => k === key);
    this.layouts.delete(scope);
    await this.del(key);
    this.emit('layout');
  }

  /** Stores imported profiles (already validated by importDoc) and their layouts, appends them to the index and activates the first. At most 16 profiles in
   *  all (code limit); per profile its flat layout and at most LIMITS.overlays per-character layouts (65 scopes, as importDoc and the export cut); layouts of
   *  other profiles and layouts with no valid entry are left out. The index is written last: a failure before it leaves the existing profiles as they were.
   *  Returns the new ids, how many layouts were stored and how many were left out (the import line counts these, not what it asked for). */
  importProfiles(profiles: Profile[], layouts: Record<string, Record<string, Rect>>): Promise<ImportResult> { return this.serial(() => this.doImport(profiles, layouts)); }
  private async doImport(profiles: Profile[], layouts: Record<string, Record<string, Rect>>): Promise<ImportResult> {
    this.writable();
    if (profiles.length === 0) this.fail('empty', 'nothing to import');
    if (this.ids.length + profiles.length > LIMITS.profiles) this.fail('limit', `at most ${LIMITS.profiles} profiles`);
    const clean: Profile[] = [];
    for (const p of profiles) {
      const m = migrateProfile(p);
      if (!m.ok || this.ids.includes(m.profile.id) || clean.some((c) => c.id === m.profile.id)) this.fail('unknown', 'invalid profile');
      clean.push(m.profile);
    }
    await this.flush();
    const perChar = new Map<string, number>(); // profile id -> per-character layouts stored
    let kept = 0, dropped = 0;
    for (const p of clean) await this.write(K.profile(p.id), p);
    for (const [key, rec] of Object.entries(layouts)) {
      const parsed = parseLayoutKey(key);
      if (parsed === null || !clean.some((c) => c.id === parsed.profileId)) { dropped++; continue; }
      const rects = this.sanitizeLayout(rec);
      if (Object.keys(rects).length === 0) { dropped++; continue; }
      if (parsed.scope !== 'flat') { // the flat layout is always kept, wherever it is listed
        const n = perChar.get(parsed.profileId) ?? 0;
        if (n >= LIMITS.overlays) { dropped++; continue; }
        perChar.set(parsed.profileId, n + 1);
      }
      await this.write(key, rects);
      kept++;
    }
    await this.write(K.index, { v: 1, ids: [...this.ids, ...clean.map((c) => c.id)] });
    await this.activate(clean[0].id);
    return { ids: clean.map((c) => c.id), layouts: kept, dropped };
  }

  /** Everything an export needs: every profile of the index (the stored ones are read, the active one comes from memory) and every layout of those profiles
   *  (what waits to be written is written first). Reads run together so the answer is quick. Unreadable or newer profiles are left out. */
  async snapshot(): Promise<{ profiles: Profile[]; layouts: Record<string, Record<string, Rect>>; names: Record<CharKey, string>; left: number }> {
    await this.wq;
    await this.flush();
    const profiles = (await inPool(this.ids, READ_CONCURRENCY, async (id) => {
      if (id === this.active && this.st.profile === 'ok') return this.prof;
      const m = migrateProfile(await this.read(K.profile(id)));
      return m.ok && m.profile.id === id ? m.profile : null;
    })).filter((p): p is Profile => p !== null);
    const have = new Set(profiles.map((p) => p.id));
    const keys = (await this.storage.keys()).filter((k) => { const p = parseLayoutKey(k); return p !== null && have.has(p.profileId); });
    const layouts: Record<string, Record<string, Rect>> = {};
    await inPool(keys, READ_CONCURRENCY, async (k) => {
      const clean = this.sanitizeLayout(await this.read(k));
      if (Object.keys(clean).length > 0) layouts[k] = clean;
    });
    return { profiles, layouts, names: this.names(), left: this.ids.length - profiles.length };
  }

  /** Remembers the names of the client windows listed (the host gives `character` to this plugin). */
  noteNames(windows: readonly WindowLite[]): void {
    let changed = false;
    for (const w of windows) {
      if (w.kind !== 'client' || w.key === null || !isCharKey(w.key) || typeof w.character !== 'string' || w.character === '') continue;
      const name = clip(w.character);
      if (this.nameMap[w.key] === name || (!(w.key in this.nameMap) && Object.keys(this.nameMap).length >= NAMES_MAX)) continue;
      this.nameMap[w.key] = name;
      changed = true;
    }
    if (!changed) return;
    this.later(K.names, () => this.nameMap);
    this.emit('names');
  }

  /** Writes everything that is waiting now. (A page that is going away cannot be waited for: see main.ts.) */
  async flush(): Promise<void> {
    const jobs = [...this.waiting.keys()].map((k) => this.pending.get(k)).filter((f): f is () => Promise<void> => f !== undefined);
    for (const t of this.waiting.values()) this.clock.clear(t);
    this.waiting.clear();
    await Promise.all(jobs.map((j) => j()));
    // a write or delete that is being asked again counts too: a switch or an export must see what the user last did. A write that hit `unavailable` is armed
    // again (waiting) meanwhile: drain that too, a few rounds.
    for (let round = 0; round < 5; round++) {
      while (this.inflight.size > 0) await Promise.all([...this.inflight]);
      if (this.waiting.size === 0) break;
      const more = [...this.waiting.keys()].map((k) => this.pending.get(k)).filter((f): f is () => Promise<void> => f !== undefined);
      for (const t of this.waiting.values()) this.clock.clear(t);
      this.waiting.clear();
      await Promise.all(more.map((j) => j()));
    }
  }
  private inflight = new Set<Promise<void>>();

  private pending = new Map<string, () => Promise<void>>();
  private writing = 0; // jobs of `later` that are writing or waiting to be asked again
  /** How many writes wait for their timer or are being written (or asked again) now. A test seam for the host's end-to-end checks: 0 means storage holds what the store holds. */
  pendingWrites(): number { return this.waiting.size + this.writing; }
  /** Writes `value()` to `key` after `ms`. A newer call for the same key replaces the timer. `unavailable` is retried (never over a newer pending write); any other
   *  failure is not retried and is recorded in status().write. Nothing is scheduled while frozen. */
  private later(key: string, value: () => unknown, ms: number = this.debounceMs): void {
    if (this.frozen() || this.loading) return;
    const old = this.waiting.get(key);
    if (old !== undefined) this.clock.clear(old);
    const stamp = this.claim(key), epoch = this.epoch;
    const alive = (): boolean => stamp() && epoch === this.epoch && !this.frozen() && !this.loading;
    const body = async (): Promise<void> => {
      if (this.frozen() || this.loading) return; // frozen or being read since this was armed: what is in memory is not written
      this.writing++;
      try {
        await this.again(() => this.raw.set({ key, value: value() }), alive);
        if (this.st.write !== null) { this.st.write = null; this.emit('status'); }
      } catch (e) {
        const code = codeOf(e);
        if (code === 'cancelled') return; // deleted, cancelled, written anew or the profile changed meanwhile
        if (this.st.write !== code) { this.st.write = code; this.emit('status'); }
        if (code === 'unavailable' && alive() && !this.waiting.has(key)) this.later(key, value, RETRY_MS); // the data stays in memory; a newer write is not replaced
      } finally { this.writing--; }
    };
    const job = (): Promise<void> => {
      this.waiting.delete(key); this.pending.delete(key);
      const p = body().finally(() => { this.inflight.delete(p); });
      this.inflight.add(p);
      return p;
    };
    this.pending.set(key, job);
    this.waiting.set(key, this.clock.set(() => { void job(); }, ms));
  }

  private async write(key: string, value: unknown): Promise<void> { this.claim(key); await this.storage.set({ key, value }); }
}
