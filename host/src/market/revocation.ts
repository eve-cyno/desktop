// Revocation: plugins and theme packages the marketplace revoked, by id, over every root (marketplace, manual and bundled
// plugins), for the versions listed or '*'. Pure: the index client, the registry, the theme service and the notice center come in as deps.
//  - Where a revocation comes from. The verified catalog the index client holds (fresh, stale, or kept after a failed check) and the
//    revocations applied before, kept in market/state.json `revocations` with the head they came from. Only a FRESH
//    verified catalog (installGate ok: held, not past `expires`, no failed verify or rollback since) whose head is at least as new as that
//    record is the one source; a revocation it does not list is lifted. In every other case (no catalog held because the cache was refused
//    or lost between its writes, a stale index, a rollback, an older cache after a failed cache write) the record applies too, so nothing
//    lifts a revocation: a stale or rolled-back state never undoes one, and `held` null never does.
//  - apply() runs on every index change (MarketClient.onChange) and once after the registry's discovery (main.ts). The registry hook
//    (RegistryDeps.revoked = revocationOf) stops a plugin registered at a revoked version before anything starts it; applyRevocations
//    disables a running one at once (the egress proxy first, then the page) and lifts one no longer revoked.
//  - The record is the catalog's list as parseRevocation accepts it: every entry of an id (merged into one, its versions uncut), each
//    reason by the catalog's rule, so a restart that holds no catalog applies exactly what was applied.
//  - One notice per id and version (state.json `notifiedRevoked`): a refresh or a restart does not repeat it; a lift forgets it, so the same
//    version revoked again is told again. The notice is posted even when the file cannot be written (the user must hear it); the write is
//    tried again at the next apply.
//  - A revoked theme package that was added is removed (ThemeService.remove: the stored theme falls back to Cyno). A bundled theme package
//    is never revocable (values only; it changes with the app).
//  - Nothing of a revoked plugin's data is removed: no reset wipe, no storage, no grant, no files. It stays installed and disabled.
//  - state.json held by another process (Windows) is no empty record: the catalog alone applies, nothing is written,
//    and the next apply() reads it again.
//  - With `sources`, each private source's revocations come from its own client and are kept in its own record,
//    market/sources/<id>/state.json `revocations`, by the same rules (a source's fresh verified catalog is the authority for its own record;
//    a source offline or with its cache lost keeps applying what it recorded). A source's revocations reach only the plugins installed from
//    it (install records: boundSource), never a manual, an official or another source's plugin, nor a theme package (theme packages come
//    only from the official index); the official index's reach every plugin, a source's included. An install from a source asks with
//    `from` (Installer); without it, the plugin's own binding decides. The notices stay one map in market/state.json `notifiedRevoked`
//    (applyRevocations names a plugin once per run, whichever index revoked it); a source's notice and the Home tile name the source;
//    the notice quotes the name). The source is read before the notice counts as told, and a source side that cannot be read
//    is told as "its source" (a throw on the official side still falls back to the marketplace's words): the registry names an id once, so a notice lost there is never posted.
//  - A plugin that comes with the app (registry.fromBundledRoot) never takes a source's revocation, whatever an
//    install record names. While the binding is not known (records.ts `busy`: the install records held by another process at the start,
//    Windows; or a throw), no source's revocation takes a plugin it did not hold already: the one it held at that version while the binding
//    was known stays while the source still revokes it, nothing new is held, recorded or told, and a notice told is not forgotten. This was
//    "every source's revocations count" (fail closed), which let any source disable official, manual and bundled plugins in that window,
//    against docs/user-guide.md ("A source can revoke only the plugins you installed from it"). It stays closed for the installed folder:
//    the same unknown binding holds every plugin there off (`source_busy`, SourcePlugins.holdOf, retried every 5 s), an official one included.
//    A retry is owed whenever a source would have revoked one of those plugins (or a notice was kept): apply() runs again after
//    REVOCATION_RETRY_MS, doubled while it is still owed, at most REVOCATION_RETRY_MAX_MS; stop() ends it (the quit path).
//    The official index's side is unchanged: it never needs the binding.
// Versions match by semver equality (build metadata does not count); a version that is not semver matches only '*'.
// Log lines: `MARKET revoked <id> <version>`, `MARKET revoked_theme <id> <version>`, `MARKET revocation_binding_busy` (a retry armed) and
// write failures by code; never a path, a name or a reason.
import * as semver from 'semver';
import type { MarketClient, MarketRevocations, MarketStateFile, RecordedRevocation } from './client';
import type { PluginRegistry } from '../loader';
import type { Catalog, Revocation } from './indexformat';
import { revokedNotice } from '../hostnotices';

export type RevocationDeps = {
  client: Pick<MarketClient, 'catalog' | 'onChange' | 'state' | 'installGate'>;
  /** `fromBundledRoot`: a plugin that comes with the app takes no private source's revocation; absent, none does. */
  registry: Pick<PluginRegistry, 'applyRevocations' | 'manifestOf'> & Partial<Pick<PluginRegistry, 'fromBundledRoot'>>;
  /** The theme packages that were added (never a bundled one) and their versions; `remove` is ThemeService.remove (wire.ts revocationThemes). */
  themes: { addedIds(): string[]; versionOf(id: string): string | null; remove(id: string): Promise<void> };
  /** market/state.json (the client's file: `notifiedRevoked` and `revocations` are this module's keys). */
  state: MarketStateFile;
  notice(n: { title: string; body: string }): void;
  nameOf(id: string): string;
  /** The private sources (market/sources.ts MarketSources, the install records' boundSource); absent, the official index only. */
  sources?: RevocationSources;
  /** The retry's timer (apply() again while a binding is not known); absent, a real one that does not keep the process alive. */
  later?: (fn: () => void, ms: number) => () => void;
};
/** Each private source's client and state file, its changes, and the source an installed plugin is bound to. */
export type RevocationSources = {
  /** The sources that have a client now. */
  sourceIds(): string[];
  client(sourceId: string): Pick<MarketClient, 'catalog' | 'state' | 'installGate'> | undefined;
  /** market/sources/<id>/state.json: the source's `revocations` record (its client keeps its own keys there). Throws for a malformed id. */
  stateFile(sourceId: string): MarketStateFile;
  /** Every client's state changes, with its source (null: the official index's, which `client` of the deps tells). */
  onChange(fn: (sourceId: string | null) => void): () => void;
  /** records.ts boundSource: a source id, null (the official index), undefined (no record) or `busy` (not known). */
  boundSource(id: string): string | null | undefined | 'busy';
  /** The source's name as the user gave it (the notice and the Home tile name the index that revoked a plugin); undefined without a client. */
  name?(sourceId: string): string | undefined;
};

/** The first wait of the retry owed while a binding is not known (the source plugins' rhythm, sourceplugins.ts SOURCE_RETRY_MS), and the longest. */
export const REVOCATION_RETRY_MS = 5_000;
export const REVOCATION_RETRY_MAX_MS = 300_000;
const realLater = (fn: () => void, ms: number): (() => void) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); };

const log = (line: string): void => { console.log(line); };
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[A-Za-z_]{1,32}$/.test(c) ? c : 'error'; };

/** The revocation in `list` of `id` at `version` ('*' or a version listed, by semver equality), or null. */
export function revocationAmong(list: readonly Revocation[], id: string, version: string): Revocation | null {
  const v = semver.valid(version);
  return list.find(r => r.id === id && (r.versions === '*' || (v !== null && r.versions.some(x => semver.valid(x) !== null && semver.eq(x, v))))) ?? null;
}

const toList = (rec: Record<string, RecordedRevocation> | null): Revocation[] =>
  rec ? Object.keys(rec).map(id => ({ id, versions: rec[id].versions, reason: rec[id].reason, date: rec[id].date })) : [];
const recorded = (r: Revocation): RecordedRevocation => ({ versions: r.versions === '*' ? '*' : [...r.versions], reason: r.reason, date: r.date });
/**
 * One id's two revocations as one: every version of either, uncut ('*' when either says so); the reason and date of `text`. Two entries
 * of one id in one catalog, or the record and a catalog that is not the authority.
 */
function merged(a: RecordedRevocation, b: RecordedRevocation, text: RecordedRevocation): RecordedRevocation {
  const versions = a.versions === '*' || b.versions === '*' ? '*' : [...new Set([...a.versions, ...b.versions])];
  return { versions, reason: text.reason, date: text.date };
}
const isNewer = (a: { generated: string }, b: { generated: string }): boolean => Date.parse(a.generated) > Date.parse(b.generated);
const sameRecord = (a: MarketRevocations | null, b: MarketRevocations): boolean =>
  a !== null && a.generated === b.generated && a.catalog === b.catalog
  && JSON.stringify(Object.keys(a.list).sort().map(k => [k, a.list[k]])) === JSON.stringify(Object.keys(b.list).sort().map(k => [k, b.list[k]]));

type Held = { catalog: Catalog | null; record: Record<string, RecordedRevocation> | null; authority: { generated: string; catalog: string } | null };
/** One index's side of the revocations: the official index's (sourceId null) or a private source's, each with its own record and state file. */
type Side = { sourceId: string | null; state: MarketStateFile; rec: MarketRevocations | null; recUnsaved: boolean; unread: boolean };
type SideClient = Pick<MarketClient, 'catalog' | 'state' | 'installGate'>;

export class Revocations {
  private readonly official: Side;
  private readonly sides = new Map<string, Side>(); // the private sources' sides, made when first needed
  private readonly notified: Record<string, string> = Object.create(null) as Record<string, string>;
  private notifiedUnsaved = false;
  private readonly removing = new Set<string>();
  private readonly fns = new Set<() => void>();
  private applying = false;
  private again = false;
  // The private source whose revocation held each installed plugin at a version (J([id, version])) the last time its binding was known.
  private readonly applied = new Map<string, string>();
  private timer: (() => void) | undefined; // the owed retry's cancel, while one is armed
  private wait = REVOCATION_RETRY_MS; // the next retry's delay (backoff)
  private stopped = false;

  constructor(private readonly d: RevocationDeps) {
    this.official = { sourceId: null, state: d.state, rec: null, recUnsaved: false, unread: true };
    this.load(this.official);
    d.client.onChange(() => this.apply());
    d.sources?.onChange(sourceId => { if (sourceId !== null) this.apply(); }); // the official index's changes come through d.client
  }

  /**
   * The side's record from its state file, once it reads (ok, missing, or corrupt and moved aside); the official one also brings the notices
   * told. A busy read (Windows: another process holds the file) is no empty record: until a later apply() reads it, the catalog alone applies
   * and nothing is written. Notices told meanwhile are kept with the ones read.
   */
  private load(side: Side): void {
    const s = side.state.read();
    if (s.status === 'busy') { log(side.sourceId === null ? 'MARKET revocation_state_busy' : `MARKET source=${side.sourceId} revocation_state_busy`); return; }
    side.unread = false;
    side.rec = s.revocations ?? null;
    if (side.sourceId !== null) return;
    const told = Object.keys(this.notified).length > 0;
    for (const [id, v] of Object.entries(s.notifiedRevoked ?? {})) if (!Object.hasOwn(this.notified, id)) this.notified[id] = v;
    if (told) this.notifiedUnsaved = true;
  }

  /**
   * The revocation that covers `version` of `id`, or null: the registry's hook, the installer's check, the updates, the Marketplace page's
   * marker. The official index's always count; a private source's only for the index `from` names (null: the official one alone), or, without
   * `from`, for the source the installed plugin is bound to (never for a bundled one; while the binding is not known, only the hold its source
   * had applied: see the header).
   */
  revocationOf(id: string, version: string, from?: string | null): Revocation | null {
    const official = this.among(this.official, id, version);
    if (official || !this.d.sources || from === null) return official;
    if (from !== undefined) { const side = this.side(from); return side ? this.among(side, id, version) : null; }
    return this.ownSide(id, version).r;
  }

  /**
   * The private source whose revocation holds `version` of the installed plugin `id` (revocationOf's rule without `from`), by its name
   * ('' when it has no client now: removed, or the store not read); undefined when the official index revokes it, or nothing does.
   */
  revokedBy(id: string, version: string): string | undefined {
    if (!this.d.sources || this.among(this.official, id, version)) return undefined;
    let own;
    try { own = this.ownSide(id, version); } catch { return ''; }
    if (!own.r || own.sid === null) return undefined;
    try { const n = this.d.sources.name?.(own.sid); return typeof n === 'string' ? n : ''; } catch { return ''; }
  }

  /** The quit path: the owed retry ends and none is armed again. */
  stop(): void {
    this.stopped = true;
    this.timer?.();
    this.timer = undefined;
  }

  /**
   * The plugins `ids` move from the private source `from` (removed, or not known after a damaged store) to the
   * source `to`; what `from` recorded against them joins `to`'s record first, so a source added again never runs a plugin it had revoked.
   * The record keeps the newer head of the two, so only a fresh catalog of `to` at least that new can lift it. True when nothing was to be
   * kept or the record was written; false when either record cannot be read now or the write failed (the caller then leaves the plugins
   * where they are: fail closed).
   */
  adopt(from: string, to: string, ids: readonly string[]): boolean {
    const a = this.side(from), b = this.side(to);
    if (!a || !b) return false;
    if (a.unread) this.load(a);
    if (b.unread) this.load(b);
    if (a.unread || b.unread) return false; // a record held by another process is not known: nothing moves (fail closed)
    const carried = a.rec ? ids.filter(id => Object.hasOwn(a.rec!.list, id)) : [];
    if (carried.length === 0 || !a.rec) return true;
    const list: Record<string, RecordedRevocation> = Object.create(null);
    if (b.rec) for (const k of Object.keys(b.rec.list)) list[k] = b.rec.list[k];
    for (const id of carried) list[id] = Object.hasOwn(list, id) ? merged(list[id], a.rec.list[id], a.rec.list[id]) : a.rec.list[id];
    const stamp = b.rec && !isNewer(a.rec, b.rec) ? b.rec : a.rec; // the newer head: an older catalog of `to` never lifts what `from` saw
    const next: MarketRevocations = { generated: stamp.generated, catalog: stamp.catalog, list };
    if (!this.save(b, next)) { log(`MARKET source=${to} revocation_adopt_failed`); return false; }
    b.rec = next;
    b.recUnsaved = false;
    return true;
  }

  /** `fn` runs after an apply() that changed what is revoked (a plugin named, a revocation recorded or lifted, a theme package removed). */
  onChange(fn: () => void): () => void { this.fns.add(fn); return () => { this.fns.delete(fn); }; }

  /** Applies the revocations now (see the header). Never throws; a call made while one runs is folded into it. */
  apply(): void {
    if (this.applying) { this.again = true; return; }
    this.applying = true;
    let changed = false;
    try {
      do {
        this.again = false;
        try { changed = this.applyOnce() || changed; } catch (e) { log(`MARKET revocation_failed ${codeOf(e)}`); }
      } while (this.again);
    } finally { this.applying = false; }
    if (changed) for (const fn of [...this.fns]) { try { fn(); } catch { /* a listener must not stop the others */ } }
  }

  // ---- internals ---------------------------------------------------------------------------------------------------------------

  /** The private sources to look at: those with a client now and those already read (a source without a client keeps its record). */
  private sourceIds(): string[] {
    let now: string[] = [];
    try { now = this.d.sources?.sourceIds() ?? []; } catch (e) { log(`MARKET revocation_sources_failed ${codeOf(e)}`); }
    return [...new Set([...now, ...this.sides.keys()])];
  }

  /** The private source's side (its state file read once made), or null for an id that is no source id. */
  private side(sourceId: string): Side | null {
    const had = this.sides.get(sourceId);
    if (had) return had;
    if (!this.d.sources) return null;
    let state: MarketStateFile;
    try { state = this.d.sources.stateFile(sourceId); } catch { return null; }
    const side: Side = { sourceId, state, rec: null, recUnsaved: false, unread: true };
    this.sides.set(sourceId, side);
    this.load(side);
    return side;
  }

  private clientOf(side: Side): SideClient | undefined {
    if (side.sourceId === null) return this.d.client;
    try { return this.d.sources?.client(side.sourceId); } catch { return undefined; }
  }

  /** The installed plugin's binding (records.ts), `busy` when it cannot be read (a throw included). */
  private bound(id: string): string | null | undefined | 'busy' {
    try { return this.d.sources ? this.d.sources.boundSource(id) : null; } catch { return 'busy'; }
  }

  /** A plugin that comes with the app (registered from a root that is not the installed one); a throw reads as not bundled. */
  private bundled(id: string): boolean {
    try { return this.d.registry.fromBundledRoot?.(id) === true; } catch { return false; }
  }

  /** The private source whose revocations reach the installed plugin `id`: its own; none for a bundled, an official or a manual one; `busy` while not known. */
  private reach(id: string): string | null | 'busy' {
    if (this.bundled(id)) return null;
    const b = this.bound(id);
    return b === 'busy' ? 'busy' : typeof b === 'string' ? b : null;
  }

  /**
   * The revocation of `version` of the installed plugin `id` that its own source holds (`sid`), or null. While its binding is not known,
   * only the hold applied while it was known, as long as that source still revokes the version; when there is none and some source would
   * revoke it, a retry is owed.
   */
  private ownSide(id: string, version: string): { r: Revocation | null; sid: string | null } {
    const key = JSON.stringify([id, version]);
    const to = this.reach(id);
    if (to !== 'busy') {
      const side = to !== null ? this.side(to) : null;
      const r = side ? this.among(side, id, version) : null;
      if (r && to !== null) this.applied.set(key, to); else this.applied.delete(key);
      return { r, sid: r ? to : null };
    }
    const had = this.applied.get(key);
    const side = had !== undefined ? this.side(had) : null;
    const r = side ? this.among(side, id, version) : null;
    if (!r) {
      this.applied.delete(key);
      if (this.sourceIds().some(sid => { const s = this.side(sid); return s !== null && this.among(s, id, version) !== null; })) this.owe();
    }
    return { r, sid: r && had !== undefined ? had : null };
  }

  /** apply() again later (see the header), unless a retry is armed already or after stop(). */
  private owe(): void {
    if (this.timer !== undefined || this.stopped) return;
    const ms = this.wait;
    this.wait = Math.min(ms * 2, REVOCATION_RETRY_MAX_MS);
    log('MARKET revocation_binding_busy');
    this.timer = (this.d.later ?? realLater)(() => {
      this.timer = undefined;
      this.apply();
      if (this.timer === undefined) this.wait = REVOCATION_RETRY_MS; // nothing owed any more: the next one starts short again
    }, ms);
  }

  /** The revocation of `id` at `version` the side holds (its catalog, or its record while it still applies), or null. */
  private among(side: Side, id: string, version: string): Revocation | null {
    const s = this.held(side);
    return (s.catalog ? revocationAmong(s.catalog.revoked, id, version) : null) ?? revocationAmong(toList(s.record), id, version);
  }

  /** The side's catalog held, and its record when it still applies (see the header); `authority`: the fresh head that alone decides now. */
  private held(side: Side): Held {
    const c = this.clientOf(side);
    const catalog = c?.catalog() ?? null;
    const held = c?.state().held ?? null;
    const fresh = c !== undefined && catalog !== null && held !== null && c.installGate().ok;
    const authority = fresh && (side.rec === null || isNewer(held, side.rec) || (held.generated === side.rec.generated && held.catalogSha256 === side.rec.catalog))
      ? { generated: held.generated, catalog: held.catalogSha256 } : null;
    return { catalog, record: authority ? null : side.rec?.list ?? null, authority };
  }

  private applyOnce(): boolean {
    let changed = false;
    const privateSides = this.sourceIds().map(sid => this.side(sid)).filter((x): x is Side => x !== null);
    for (const side of [this.official, ...privateSides]) {
      if (side.unread) this.load(side);
      // The record and the theme side each in their own try: a throw there never skips the registry.
      try { changed = this.record(side) || changed; } catch (e) { log(`MARKET revocation_record_failed ${codeOf(e)}`); }
    }
    const ids = this.d.registry.applyRevocations();
    for (const id of ids) {
      const m = this.d.registry.manifestOf(id);
      if (!m) continue;
      log(`MARKET revoked ${id} ${m.version}`);
      changed = true;
      if (this.notified[id] === m.version) continue; // told already (this run or an earlier one)
      // The source that revoked it is read before the notice counts as told: the registry names an id once, so a throw
      // here after `notified` was set lost the notice for good. A source that cannot be read now is told in the marketplace's words.
      let by: string | undefined;
      try { by = this.revokedBy(id, m.version); } catch (e) { log(`MARKET revoked_by_failed ${codeOf(e)}`); }
      this.notified[id] = m.version;
      this.notifiedUnsaved = true;
      try { this.d.notice(revokedNotice(this.d.nameOf(id), by)); } catch (e) { log(`MARKET revoked_notice_failed ${codeOf(e)}`); }
    }
    // A lifted revocation forgets its notice: the same version revoked again later is told again. One whose binding is not known now is
    // not known to be lifted: its notice stays until the retry reads the binding.
    for (const id of Object.keys(this.notified)) {
      if (this.revocationOf(id, this.notified[id]) !== null) continue;
      if (this.d.sources && this.reach(id) === 'busy') { this.owe(); continue; }
      delete this.notified[id];
      this.notifiedUnsaved = true;
    }
    if (this.notifiedUnsaved && !this.official.unread) this.notifiedUnsaved = !this.d.state.patch({ notifiedRevoked: { ...this.notified } });
    try {
      for (const id of this.d.themes.addedIds()) {
        const v = this.d.themes.versionOf(id);
        // Theme packages come only from the official index: only its revocations remove one.
        if (v === null || this.removing.has(id) || this.among(this.official, id, v) === null) continue;
        this.removing.add(id);
        changed = true;
        log(`MARKET revoked_theme ${id} ${v}`);
        void this.d.themes.remove(id).catch(e => log(`MARKET revoked_theme_remove_failed ${codeOf(e)}`)).finally(() => { this.removing.delete(id); });
      }
    } catch (e) { log(`MARKET revoked_theme_failed ${codeOf(e)}`); }
    return changed;
  }

  /**
   * Keeps the side's revocations that apply to what is here in its state file, with the newest head they came from: for the official index,
   * a registered plugin, an added theme package, or an id recorded before; for a private source, a registered plugin bound to it (never a
   * bundled one, nor one whose binding is not known), or an id recorded before. The fresh authority replaces the record (a revocation it
   * does not list is gone); otherwise the record only grows. True when the record changed.
   */
  private record(side: Side): boolean {
    if (side.unread) return false; // the record on disk is unknown: never written over
    const s = this.held(side);
    const sid = side.sourceId;
    const here = new Set(sid === null ? this.d.themes.addedIds() : []);
    const reaches = (id: string): boolean => sid === null || this.reach(id) === sid;
    const relevant = (id: string): boolean => (side.rec !== null && Object.hasOwn(side.rec.list, id))
      || (reaches(id) && (here.has(id) || this.d.registry.manifestOf(id) !== undefined));
    const list: Record<string, RecordedRevocation> = Object.create(null);
    if (!s.authority && side.rec) for (const k of Object.keys(side.rec.list)) list[k] = side.rec.list[k];
    const fromCatalog = new Set<string>();
    for (const r of s.catalog?.revoked ?? []) {
      if (!relevant(r.id)) continue;
      const add = recorded(r);
      if (!Object.hasOwn(list, r.id)) list[r.id] = add;
      // A second entry of one id in this catalog: both kept, the first entry's text (the one revocationAmong finds first). The record and a
      // catalog that is not the authority: both kept, the catalog's text.
      else if (fromCatalog.has(r.id)) list[r.id] = merged(list[r.id], add, list[r.id]);
      else list[r.id] = merged(list[r.id], add, add);
      fromCatalog.add(r.id);
    }
    const held = this.clientOf(side)?.state().held ?? null;
    let stamp = s.authority ?? (side.rec ? { generated: side.rec.generated, catalog: side.rec.catalog } : null);
    if (!s.authority && held && s.catalog && (!stamp || isNewer(held, stamp))) stamp = { generated: held.generated, catalog: held.catalogSha256 };
    if (!stamp) return false; // nothing held, nothing recorded: nothing to keep
    const next: MarketRevocations = { generated: stamp.generated, catalog: stamp.catalog, list };
    if (sameRecord(side.rec, next)) {
      if (side.recUnsaved) side.recUnsaved = !this.save(side, next);
      return false;
    }
    const lifted = side.rec !== null && Object.keys(side.rec.list).some(k => !Object.hasOwn(list, k));
    const added = Object.keys(list).some(k => side.rec === null || !Object.hasOwn(side.rec.list, k));
    side.rec = next;
    side.recUnsaved = !this.save(side, next);
    return lifted || added;
  }

  private save(side: Side, r: MarketRevocations): boolean {
    return side.state.patch({ revocations: { generated: r.generated, catalog: r.catalog, list: { ...r.list } } });
  }
}
