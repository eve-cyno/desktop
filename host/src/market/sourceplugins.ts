// The plugins of the private sources: what keeps them off while their source is
// not live, and what brings them back. Pure: the source store, the install records, the index clients and the revocations come in as deps.
//  - holdOf(id) is the registry's `sourceHold` (loader.ts): a plugin bound to a private source (its install record names one) runs only while
//    that source is live, that is in the store and with its index client made (MarketSources.sync). Otherwise it is held off, never
//    uninstalled, its data kept: `source_removed` (the user removed the source: a removal marker), `source_unknown` (no marker: the store was
//    damaged and set aside, lost, or the marker evicted), `source_busy` (the store or the install records cannot be read now, or the client
//    is not made yet). A plugin with no record or an official record is never held here.
//  - remove(): the source leaves the store with a marker, its client stops, its plugins are held at once (Revocations.apply runs the
//    registry's applyRevocations, which reads holdOf). Nothing of them is touched: folder, record, grant, data.
//  - add(): the source is kept (a new id) and its client made; every held plugin whose record names the same index URL (sourceUrl) and
//    shares a key fingerprint with the new keys (sourceKeys) is bound to it (InstallRecords.rebind: its source the new id, its keys the new
//    ones) and returns to the state it had. Same URL but no shared fingerprint (a rotated key): not bound unless the user confirmed it
//    (`restore`, the Add dialog's "Restore its plugins" with the old key id from the record); unconfirmed it stays off and the new source's
//    listing of its id reads id_taken. A plugin bound to a source keeps what that source revoked: its recorded revocations of the rebound ids
//    join the new source's record first (Revocations.adopt), so a source added again never runs a plugin it had revoked; a record that cannot
//    be read or written leaves the plugin where it was (fail closed). The same holds after a damaged or lost store.
//  - changeKey(): Change key keeps the source's id and rewrites the keys every record of it keeps. A rewrite that fails (`failed`: the store
//    keeps the new key) is tried again on refresh until it is written. The first refresh (market.load() at start) and
//    start() (main.ts, after the staged updates are applied and confirmed) also rewrite any record whose keys differ from its live source's:
//    a run that ended before the rewrite, or a rollback or crash repair of an update that wrote an older record back.
//    Only a record with its source's index URL: one with another URL is never rebound without the user.
//  - A store held by another process (Windows) is no empty list: no client is made for it (MarketSources.sync) and its plugins stay off
//    (`source_busy`) until it reads; refresh() reads it again, makes the clients and applies the holds and the revocations, a private
//    source's cached ones included. Install records held by another process hold every plugin of the installed folder
//    (`source_busy`, an official one included: its binding is not known). refresh() runs at start (main.ts start()), on every state change of an
//    index client, and on its own timer while the store has not been read or holdOf has answered `source_busy` for a read that failed
//    since the last apply: the holds lift with "Check for updates" off too. The timer backs off: SOURCE_RETRY_MS,
//    doubled each time, at most SOURCE_RETRY_MAX_MS. A source in the store whose index client could not be made owes no retry.
//    stop() ends the timer (the quit path).
// Log lines: `MARKET source=<id> restored <n>`, `MARKET source=<id> restore_failed <code>`, `MARKET source=<id> rekey_failed <code>` (once
// per code until a rewrite of the source succeeds or none is left), `MARKET source=<id> rekeyed <n>` (a rewrite done on a retry),
// `MARKET source=<id> rekey_skipped <n>` (records of the source with another index URL, left as they are; once per run); never a URL, a name
// or a path.
import { isSourceHold } from '../loader';
import type { DisabledBy, SourceHold } from '../loader';
import type { InstallRecords, RecordSource } from './records';
import { recordSourceOf, sourceKeyInfo } from './sources';
import type { MarketSources, PrivateSource, RemovedMarker, SourceInput, SourceStore } from './sources';

/** A held plugin of a source added again under a key it does not know: its id and the key ids its record keeps (the dialog shows them). */
export type RotatedPlugin = { id: string; keyIds: string[]; keys: { keyId: string; fingerprint: string }[] };
/** The held plugins an index URL and keys would take back: `same` (a shared key fingerprint), `rotated` (none: needs the user's confirmation). */
export type Orphans = { same: string[]; rotated: RotatedPlugin[] };
/** What a rebinding did: `restored` the ids bound to the source now, `rotated` those left off (not confirmed), `failed` the code of a part not done. */
export type Restored = { restored: string[]; rotated: RotatedPlugin[]; failed?: string };

export type SourcePluginsDeps = {
  store: Pick<SourceStore, 'status' | 'get' | 'list' | 'bindingOf' | 'add' | 'remove' | 'setKeys'>;
  records: Pick<InstallRecords, 'boundSource' | 'entries' | 'rebind'>;
  /** The index clients: a source is live while it has one; sync() makes and stops them after the store. */
  sources: Pick<MarketSources, 'client' | 'sync' | 'onChange'>;
  /** Revocations.adopt: the revocations `from` recorded against `ids` join `to`'s record; false when either record cannot be read or written. */
  adopt(from: string, to: string, ids: readonly string[]): boolean;
  /** Revocations.apply: the registry's holds and revocations applied again (and their notices). */
  apply(): void;
  /** The retry's timer (default an unref'd setTimeout; the self-test passes a fake). */
  later?(fn: () => void, ms: number): () => void;
};
/**
 * How long refresh() first waits before it tries a held store, held install records or a failed record rewrite again.
 * Each retry that still owes one waits twice as long, at most SOURCE_RETRY_MAX_MS; once nothing is owed the next wait is SOURCE_RETRY_MS
 * again.
 */
export const SOURCE_RETRY_MS = 5_000;
export const SOURCE_RETRY_MAX_MS = 300_000;
const realLater = (fn: () => void, ms: number): (() => void) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); };

/**
 * The hold of the installed plugin `id` (loader.ts SourceHold), or null: no record, an official record, or a live source. `live`: the source
 * has its index client; absent (main.ts before the sources are made), no source is live. Every read that fails is `source_busy`.
 */
export function sourceHoldOf(id: string, d: { records: Pick<InstallRecords, 'boundSource'>; store?: Pick<SourceStore, 'bindingOf'>; live?: (sourceId: string) => boolean }): SourceHold | null {
  let bound: unknown;
  try { bound = d.records.boundSource(id); } catch { return 'source_busy'; }
  if (bound === undefined || bound === null) return null; // no record (a manual plugin) or the official index's
  if (bound === 'busy' || typeof bound !== 'string' || !d.store) return 'source_busy';
  let binding: unknown;
  try { binding = d.store.bindingOf(bound); } catch { return 'source_busy'; }
  if (binding === 'removed') return 'source_removed';
  if (binding === 'unknown') return 'source_unknown';
  if (binding !== 'bound' || !d.live) return 'source_busy';
  try { return d.live(bound) === true ? null : 'source_busy'; } catch { return 'source_busy'; }
}

/**
 * The first run's sign-in (main.ts firstRunAsks, grants.ts firstRunGrants) asks only for a plugin that can run: not switched off by the user, not held
 * off by a revocation or by its source (a removed, unknown or held one, never asked while it is off), and with no grant yet.
 */
export function firstRunEligible(d: { userOff: boolean; disabledBy: DisabledBy | undefined; granted: boolean }): boolean {
  return !d.userOff && d.disabledBy !== 'revoked' && !isSourceHold(d.disabledBy) && !d.granted;
}

const log = (line: string): void => { console.log(line); };
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[A-Za-z_]{1,32}$/.test(c) ? c : 'error'; };
const coded = (code: string): Error & { code: string } => Object.assign(new Error(`source plugins: ${code}`), { code });
/** The fingerprints of the key lines; a line that does not parse has none. */
const fingerprintsOf = (lines: readonly string[]): Set<string> => {
  const out = new Set<string>();
  for (const l of lines) { try { out.add(sourceKeyInfo(l).fingerprint); } catch { /* not a key: shares nothing */ } }
  return out;
};
type Orphan = { id: string; from: string; same: boolean; keyIds: string[]; keys: { keyId: string; fingerprint: string }[] };
/** The same keys in the same order (fingerprint and key id each). */
const sameKeys = (a: RecordSource['sourceKeys'] | undefined, b: RecordSource['sourceKeys']): boolean =>
  Array.isArray(a) && a.length === b.length && a.every((k, i) => k.fingerprint === b[i].fingerprint && k.keyId === b[i].keyId);

export class SourcePlugins {
  private ready = false; // the store has been read once and the clients made after it (refresh)
  private owed = false; // holdOf answered `source_busy` since the last apply: the holds are applied again (refresh)
  private rekeyOwed = false; // a Change key's record rewrite failed: it is tried again (refresh)
  private timer: (() => void) | undefined; // the retry's cancel, while one is set
  private wait = SOURCE_RETRY_MS; // the next retry's delay (backoff)
  private readonly failLogged = new Map<string, Set<string>>(); // per source, the rekey_failed codes logged since its last rewrite
  private readonly skipLogged = new Set<string>(); // the sources whose rekey_skipped line this run has logged
  private stopped = false;

  constructor(private readonly d: SourcePluginsDeps) {
    d.sources.onChange(() => this.refresh());
  }

  /**
   * The registry's `sourceHold` (see sourceHoldOf). A `source_busy` answer from a read that failed (the store or the records held) owes a
   * retry: the holds are applied again on the timer. A source in the store with no index client (its client could not be made) owes none:
   * no retry makes one; the next sync after a store change (add, Change key) is followed by an apply.
   */
  holdOf(id: string): SourceHold | null {
    let noClient = false;
    const h = sourceHoldOf(id, { records: this.d.records, store: this.d.store, live: sid => {
      const live = this.d.sources.client(sid) !== undefined;
      noClient = !live;
      return live;
    } });
    if (h === 'source_busy' && !noClient) { this.owed = true; this.retry(); }
    return h;
  }

  /**
   * One refresh() later, unless one is set already or after stop(). Each wait is twice the one before, at most SOURCE_RETRY_MAX_MS; a retry
   * that owes nothing more sets the next wait back to SOURCE_RETRY_MS.
   */
  private retry(): void {
    if (this.timer !== undefined || this.stopped) return;
    const ms = this.wait;
    this.wait = Math.min(ms * 2, SOURCE_RETRY_MAX_MS);
    this.timer = (this.d.later ?? realLater)(() => {
      this.timer = undefined;
      this.refresh();
      if (this.timer === undefined) this.wait = SOURCE_RETRY_MS;
    }, ms);
  }

  /** `MARKET source=<id> rekey_failed <code>`, once per source and code until a rewrite of that source succeeds or none is left. */
  private rekeyFailed(sourceId: string, code: string): void {
    const seen = this.failLogged.get(sourceId) ?? new Set<string>();
    if (seen.has(code)) return;
    seen.add(code);
    this.failLogged.set(sourceId, seen);
    log(`MARKET source=${sourceId} rekey_failed ${code}`);
  }

  /** The quit path: the retry's timer ends and refresh() does nothing more. */
  stop(): void {
    this.stopped = true;
    const t = this.timer;
    this.timer = undefined;
    t?.();
  }

  /**
   * The held plugins (bound to a removed or unknown source) whose record names `indexUrl`, each with whether it shares a key fingerprint with
   * `keys`. Throws coded `busy` while the records or the store are held.
   */
  private orphans(indexUrl: string, keys: readonly string[]): Orphan[] {
    const all = this.d.records.entries();
    if (all === 'busy') throw coded('busy');
    const url = indexUrl.trim(), fps = fingerprintsOf(keys), out: Orphan[] = [];
    for (const [id, r] of all) {
      if (typeof r.source !== 'string' || r.sourceUrl !== url || !Array.isArray(r.sourceKeys)) continue;
      const b = this.d.store.bindingOf(r.source);
      if (b === 'busy') throw coded('busy');
      if (b !== 'removed' && b !== 'unknown') continue; // a live source keeps its plugins (Change key rewrites them)
      out.push({ id, from: r.source, same: r.sourceKeys.some(k => fps.has(k.fingerprint)), keyIds: r.sourceKeys.map(k => k.keyId), keys: r.sourceKeys.map(k => ({ keyId: k.keyId, fingerprint: k.fingerprint })) });
    }
    return out;
  }

  /** The held plugins the index URL and key lines would take back (the Add dialog asks about `rotated`). Throws coded `busy` while the records are held. */
  orphansFor(indexUrl: string, keys: readonly string[]): Orphans {
    const o = this.orphans(indexUrl, keys);
    return { same: o.filter(x => x.same).map(x => x.id), rotated: o.filter(x => !x.same).map(x => ({ id: x.id, keyIds: x.keyIds, keys: x.keys })) };
  }

  /**
   * Adds the source (SourceStore.add: throws `refused` with the refusals, `busy`, or the write's code) and makes its client; then binds the
   * held plugins it takes back (`restore`: the rotated ones too, the user confirmed) and applies the holds. A rebinding that could not be done
   * leaves the source kept and the plugins off (`failed`); restore() can try again.
   */
  add(input: SourceInput, o: { restore?: boolean } = {}): Restored & { source: PrivateSource } {
    const source = this.d.store.add(input);
    this.d.sources.sync();
    let r: Restored;
    try { r = this.restore(source.id, { rotated: o.restore === true }); } catch (e) {
      const code = codeOf(e);
      log(`MARKET source=${source.id} restore_failed ${code}`);
      this.d.apply();
      r = { restored: [], rotated: [], failed: code };
    }
    return { source, ...r };
  }

  /** Binds the held plugins `sourceId` takes back (`rotated`: those under a key it does not know too) and applies the holds. Throws `not_found`, `busy`. */
  restore(sourceId: string, o: { rotated?: boolean } = {}): Restored {
    if (this.d.store.status() === 'busy') throw coded('busy');
    const source = this.d.store.get(sourceId);
    if (!source) throw coded('not_found');
    const found = this.orphans(source.indexUrl, source.keys);
    const take = found.filter(x => x.same || o.rotated === true);
    const rotated = found.filter(x => !x.same && o.rotated !== true).map(x => ({ id: x.id, keyIds: x.keyIds, keys: x.keys }));
    // What each old source revoked moves first; a record that cannot be carried keeps its plugins where they are.
    const byFrom = new Map<string, string[]>();
    for (const x of take) byFrom.set(x.from, [...(byFrom.get(x.from) ?? []), x.id]);
    const ids = new Set<string>();
    let failed: string | undefined;
    for (const [from, list] of byFrom) {
      let ok = false;
      try { ok = this.d.adopt(from, sourceId, list) === true; } catch { ok = false; }
      if (ok) for (const id of list) ids.add(id); else failed = 'revocations';
    }
    let restored: string[] = [];
    if (ids.size > 0) {
      const to = recordSourceOf(source);
      try { restored = this.d.records.rebind((id, r) => ids.has(id) && r.source !== undefined && byFrom.has(r.source), to).sort(); } catch (e) { failed = codeOf(e); }
    }
    if (restored.length > 0) log(`MARKET source=${sourceId} restored ${restored.length}`);
    if (failed !== undefined) log(`MARKET source=${sourceId} restore_failed ${failed}`);
    this.d.apply();
    return failed !== undefined ? { restored, rotated, failed } : { restored, rotated };
  }

  /** Removes the source (a marker; throws `not_found`, `busy`, or the write's code); its plugins are held at once. `off`: their ids (null while the records are held). */
  remove(sourceId: string): { marker: RemovedMarker; off: string[] | null } {
    const marker = this.d.store.remove(sourceId);
    this.d.sources.sync();
    this.d.apply();
    const all = this.d.records.entries();
    return { marker, off: all === 'busy' ? null : all.filter(([, r]) => r.source === sourceId).map(([id]) => id) };
  }

  /** Change key: the source keeps its id and plugins; every record of it keeps the new keys. Throws as SourceStore.setKeys. */
  changeKey(sourceId: string, keys: readonly string[]): { source: PrivateSource; rebound: string[]; failed?: string } {
    const source = this.d.store.setKeys(sourceId, keys);
    this.d.sources.sync();
    let rebound: string[] = [], failed: string | undefined;
    this.failLogged.delete(sourceId); // a new Change key: its own failure is logged, its retries' same code is not
    try { rebound = this.d.records.rebind((_id, r) => r.source === sourceId, recordSourceOf(source)).sort(); } catch (e) {
      failed = codeOf(e);
      this.rekeyFailed(sourceId, failed);
      this.rekeyOwed = true; // the store keeps the new key: refresh writes the records again
      this.retry();
    }
    this.d.apply();
    return failed !== undefined ? { source, rebound, failed } : { source, rebound };
  }

  /**
   * The start's refresh (main.ts, after installer.recover(), applyStaged() and confirmStarted()): the records are rewritten against the store
   * again, then refresh() runs. The first refresh() fires earlier, from market.load(), and a rollback or a crash repair of a staged update
   * after it can write back a record an earlier run kept, with the keys from before a Change key.
   */
  start(): void {
    this.rekeyOwed = true;
    this.refresh();
    this.restoreOwed();
  }

  /**
   * A source whose held plugins were not bound (an Add whose restore failed because the records or the revocations could not be
   * written, or any orphan that names the same URL) is retried at start. Each source takes back the held plugins of its own URL under its own key (never a rotated key: that needs the user). Held records or store: the
   * next start. A failure is logged by restore() as `restore_failed <code>`.
   */
  private restoreOwed(): void {
    if (this.stopped || !this.ready) return;
    let sources: PrivateSource[];
    try { sources = this.d.store.status() === 'busy' ? [] : this.d.store.list(); } catch { return; }
    for (const s of sources) {
      try {
        if (this.orphans(s.indexUrl, s.keys).some(x => x.same)) this.restore(s.id);
      } catch (e) { log(`MARKET source=${s.id} restore_failed ${codeOf(e)}`); }
    }
  }

  /**
   * At start, on a state change of an index client and on the retry's timer: a store that could not be read before (held by another
   * process) is read again; once it reads, the clients are made after it and the holds and revocations applied. After that, the holds are
   * applied again only while a retry is owed (holdOf answered `source_busy`: held install records, a store held later). A store still held
   * owes the next retry.
   */
  refresh(): void {
    if (this.stopped) return;
    if (!this.ready) {
      if (this.d.store.status() === 'busy') { this.retry(); return; }
      this.ready = true;
      this.owed = false;
      this.d.sources.sync();
      this.rekey(); // the start: records a run before this one could not rewrite
      this.d.apply();
      return;
    }
    if (this.rekeyOwed) this.rekey();
    if (!this.owed) return;
    this.owed = false;
    this.d.apply(); // each holdOf that still answers `source_busy` owes the next retry
  }

  /**
   * The records of each source in the store whose keys differ from the store's are written again (a Change key whose
   * rewrite failed). Only a record with its source's index URL: one with another URL is never rebound without the user (restore()
   * takes only the same URL), and is logged once per source as `rekey_skipped <n>`. One that cannot be written now
   * (held records or store, a failed write) owes the next retry.
   */
  private rekey(): void {
    this.rekeyOwed = false;
    let all: ReturnType<SourcePluginsDeps['records']['entries']>;
    try { all = this.d.store.status() === 'busy' ? 'busy' : this.d.records.entries(); } catch { all = 'busy'; }
    if (all === 'busy') { this.rekeyOwed = true; this.retry(); return; }
    const wants = new Map<string, RecordSource | null>(), drift = new Map<string, RecordSource>(), skipped = new Map<string, number>();
    for (const [, r] of all) {
      if (typeof r.source !== 'string') continue;
      if (!wants.has(r.source)) { const s = this.d.store.get(r.source); wants.set(r.source, s ? recordSourceOf(s) : null); }
      const want = wants.get(r.source);
      if (!want) continue; // removed or not known: restore() binds it, not this
      if (r.sourceUrl !== want.sourceUrl) skipped.set(r.source, (skipped.get(r.source) ?? 0) + 1);
      else if (!sameKeys(r.sourceKeys, want.sourceKeys)) drift.set(r.source, want);
    }
    for (const [sid, n] of skipped) {
      if (this.skipLogged.has(sid)) continue;
      this.skipLogged.add(sid);
      log(`MARKET source=${sid} rekey_skipped ${n}`);
    }
    for (const sid of [...this.failLogged.keys()]) if (!drift.has(sid)) this.failLogged.delete(sid); // nothing of it left to rewrite
    for (const [sid, want] of drift) {
      try {
        const n = this.d.records.rebind((_id, r) => r.source === sid && r.sourceUrl === want.sourceUrl && !sameKeys(r.sourceKeys, want.sourceKeys), want).length;
        this.failLogged.delete(sid);
        log(`MARKET source=${sid} rekeyed ${n}`);
      } catch (e) {
        this.rekeyFailed(sid, codeOf(e));
        this.rekeyOwed = true;
      }
    }
    if (this.rekeyOwed) this.retry();
  }
}
