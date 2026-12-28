// The owner-delete protocol: one pending-delete record (`FilePendingStore`
// behind `PendingStore`), one in-process writer queue, one lock per plugin (not the grant queue), the character-removal order (record, stop, vault.remove, delete, restart, clear),
// the replay at start and the start gate (`blocked`). This module is the store layer: `removeCharacter`, `revoke`, `resetFile`, `uninstallData`, `freshInstall`,
// `replay`, `blocked`, `owing`, `orphans`. `narrow` comes with the wiring into the grant, vault and uninstall paths.
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicfile';
import { coded } from './errors';
import { isPluginId } from './manifest';
import type { StoreHost, StoreOps } from './storehost';

/** What is still owed for one plugin. `vault`: character ids whose vault removal is owed with it (replayed). `owned`: character ids whose rows must go (or 'all'); `keep`: delete every owner not in this list; `file`: the whole database file (covers `owned`). */
export type PendingItem = { owned?: number[] | 'all'; keep?: number[] | 'none'; file?: true; restore?: true; /** Sweep: delete the rows of every owner the trusted vault list does not hold (skipped when the list is not trusted). */ sweep?: true; vault?: number[]; at: number; tries: number; error?: string };
/** The pending-delete file (`<userData>/pending-store-deletes.json`), injected so a test can fail a write or "restart" with the same content. `save` throws when it cannot write. */
export interface PendingStore { load(): Record<string, PendingItem>; save(items: Record<string, PendingItem>): void; /** The last `load` could not read the record (locked, torn, too big, not ours): what is owed is unknown, so the start gate holds. */ unreadable?(): boolean; /** Moves a record that cannot be parsed (not one that is only locked) aside as `<file>.bad-<ts>` and answers whether it did. */ setAside?(): boolean }
/** What the host knows about plugins. */
export interface PluginControl {
  /** Registered plugins with a `db` block and their quota. */
  withDb(): { id: string; quotaMB: number }[];
  isRunning(id: string): boolean;
  /** Stops the page and awaits its store process's exit (`PluginRegistry` teardown). */
  stop(id: string): Promise<void>;
  /** Starts the plugin again (not called for a plugin whose delete is owed). */
  start(id: string, why?: 'replay'): Promise<void>;
}
export interface OwnerDeleteDeps {
  userData: string;
  pending: PendingStore;
  store: Pick<StoreHost, 'close' | 'whileOpen' | 'deleteFiles' | 'restoreFile'> & Partial<Pick<StoreHost, 'release'>>;
  plugins: PluginControl;
  /** `remove` is `VaultService.remove`; `list` is `vault.list` (the trusted ids; null: the vault is not available). */
  vault: { remove(characterId: number): Promise<void>; list(): Promise<number[] | null> };
  /** Which characters the plugin may see by its grant: 'all', 'none' (also while Characters is revoked) or the selected ids. A restore drops the rows of everyone else. */
  granted(pluginId: string): 'all' | 'none' | number[];
  /** Prunes `grants.selected` of every plugin (saved: `setSaved`). */
  pruneSelected(characterId: number): void;
  /** A host notice about a delete that did not finish (the plugin name is the caller's). */
  failedNotice(pluginId: string): void;
  /** The pending record could not be read and was set aside: some owed deletes are lost. */
  lostNotice?(): void;
  /** One line per failed delete: a code only, never a path or a message. */
  log?(line: string): void;
  /** The clock of the sweep retries (tests); the default timer never keeps the process alive. */
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(t: unknown): void };
}
/** When a failed sweep runs again in the same session; the last delay repeats until it goes through or the app quits. */
const SWEEP_RETRY_MS = [5_000, 30_000, 120_000, 600_000] as const;
const REAL_TIMERS: NonNullable<OwnerDeleteDeps['timers']> = {
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, clearTimeout: t => clearTimeout(t as NodeJS.Timeout),
};


const FILE_VERSION = 1;
const MAX_FILE_BYTES = 256 * 1024, MAX_ITEMS = 256, MAX_IDS = 1000, MAX_TRIES = 1_000_000;
/** The quota an orphan database is opened with: it only bounds growth, and a delete never grows the file. */
const ORPHAN_QUOTA_MB = 64;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const idList = (v: unknown): number[] | undefined => (Array.isArray(v) && v.length <= MAX_IDS && v.every(isId) ? [...new Set(v as number[])] : undefined);

/** Reads one stored item; anything that does not look like one this module wrote is dropped (undefined). */
function readItem(v: unknown): PendingItem | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const r = v as Record<string, unknown>;
  const out: PendingItem = { at: isId(r.at) && r.at >= 0 ? r.at : 0, tries: isId(r.tries) && r.tries >= 0 ? Math.min(r.tries, MAX_TRIES) : 0 };
  if (r.owned === 'all') out.owned = 'all'; else if (r.owned !== undefined) { const l = idList(r.owned); if (!l) return undefined; out.owned = l; }
  if (r.keep === 'none') out.keep = 'none'; else if (r.keep !== undefined) { const l = idList(r.keep); if (!l) return undefined; out.keep = l; }
  if (r.vault !== undefined) { const l = idList(r.vault); if (!l) return undefined; out.vault = l; }
  if (r.file === true) out.file = true;
  if (r.restore === true) out.restore = true;
  if (r.sweep === true) out.sweep = true;
  if (typeof r.error === 'string') out.error = r.error.slice(0, 80);
  return out;
}

/** `<userData>/pending-store-deletes.json` (`{ version: 1, items }`): atomic writes, bounded size and count, a plugin-id check on load. A file that is too big, unreadable or not ours loads as empty and is never written over unseen: `save` throws then. */
export class FilePendingStore implements PendingStore {
  private bad = false;
  /** The last bad read was a parse, shape, version or size failure (not a lock): the content is not ours and never will be. */
  private broken = false;
  constructor(private readonly file: string) {}
  unreadable(): boolean { return this.bad; }
  setAside(): boolean {
    if (!this.bad || !this.broken) return false;
    try { fs.renameSync(this.file, `${this.file}.bad-${Date.now()}`); } catch { return false; }
    this.bad = false; this.broken = false;
    return true;
  }
  load(): Record<string, PendingItem> {
    this.bad = false; this.broken = false;
    let text: string;
    for (let attempt = 0; ; attempt++) {
      try {
        if (fs.statSync(this.file).size > MAX_FILE_BYTES) { this.bad = true; this.broken = true; console.warn('STORE_DELETE_RECORDS_IGNORED'); return {}; }
        text = fs.readFileSync(this.file, 'utf8');
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? '';
        if (['EBUSY', 'EPERM', 'EACCES'].includes(code) && attempt < 2) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); continue; }   // a lock (Windows) usually ends within a moment
        if (code !== 'ENOENT') this.bad = true;   // locked or unreadable: do not write over what may be there
        return {};
      }
    }
    let j: unknown;
    try { j = JSON.parse(text); } catch { this.bad = true; this.broken = true; return {}; }
    const items = (j as { version?: unknown; items?: unknown } | null)?.items;
    if ((j as { version?: unknown } | null)?.version !== FILE_VERSION || typeof items !== 'object' || items === null) { this.bad = true; this.broken = true; return {}; }
    const out: Record<string, PendingItem> = {};
    for (const [id, v] of Object.entries(items)) {
      const it = isPluginId(id) ? readItem(v) : undefined;
      if (it && Object.keys(out).length < MAX_ITEMS) out[id] = it; else console.warn('STORE_DELETE_RECORD_DROPPED');
    }
    return out;
  }
  save(items: Record<string, PendingItem>): void {
    if (this.bad) { this.load(); if (this.bad) throw coded('unavailable', 'the delete records cannot be read'); }
    if (Object.keys(items).length > MAX_ITEMS) throw coded('unavailable', 'too many delete records');
    const text = JSON.stringify({ version: FILE_VERSION, items });
    if (text.length > MAX_FILE_BYTES) throw coded('unavailable', 'the delete records are too large');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, text);
  }
}

/** The merge of a new debt into an old record: `file` covers `owned`; `'all'` covers a list; lists union; `keep` lists intersect (an owner outside every keep is deleted); `tries` is kept. */
export function mergeItem(old: PendingItem | undefined, add: Partial<PendingItem>, now: number): PendingItem {
  const out: PendingItem = { at: old?.at ?? now, tries: old?.tries ?? 0 };
  const file = old?.file === true || add.file === true;
  if (file) out.file = true;
  const owned = (a: PendingItem['owned'], b: PendingItem['owned']): PendingItem['owned'] => (a === undefined ? b : b === undefined ? a : a === 'all' || b === 'all' ? 'all' : [...new Set([...a, ...b])]);
  const o = file ? undefined : owned(old?.owned, add.owned);
  if (o !== undefined) {
    if (o !== 'all' && o.length > MAX_IDS) throw coded('unavailable', 'too many characters in one delete record');
    out.owned = o;
  }
  const keepOf = (k: PendingItem['keep']): number[] | undefined => (k === undefined ? undefined : k === 'none' ? [] : k);
  const ka = keepOf(old?.keep), kb = keepOf(add.keep);
  if (ka !== undefined || kb !== undefined) { const k = ka === undefined ? kb! : kb === undefined ? ka : ka.filter(x => kb.includes(x)); out.keep = k.length === 0 ? 'none' : k; }
  const v = [...new Set([...(old?.vault ?? []), ...(add.vault ?? [])])];
  if (v.length > 0) { if (v.length > MAX_IDS) throw coded('unavailable', 'too many characters in one delete record'); out.vault = v; }
  if (old?.restore || add.restore) out.restore = true;
  if (!file && (old?.sweep || add.sweep)) out.sweep = true;
  if (old?.error !== undefined) out.error = old.error;
  return out;
}

/** What is left of `cur` after `done` was carried out (undefined: nothing owed any more). `vault` is settled separately and is not touched here. */
function subtract(cur: PendingItem, done: PendingItem): PendingItem | undefined {
  const out: PendingItem = { ...cur };
  if (done.file) { delete out.file; delete out.keep; delete out.restore; delete out.sweep; }
  if (done.sweep) delete out.sweep;
  if (done.restore) delete out.restore;
  if (done.keep !== undefined && JSON.stringify(cur.keep) === JSON.stringify(done.keep)) delete out.keep;
  if (done.file || done.owned === 'all') { if (out.owned !== undefined && !out.file) delete out.owned; if (done.file) delete out.owned; }
  else if (Array.isArray(done.owned) && Array.isArray(out.owned)) { const rest = out.owned.filter(x => !(done.owned as number[]).includes(x)); if (rest.length > 0) out.owned = rest; else delete out.owned; }
  if (done.owned === 'all' && cur.file !== true) delete out.owned;
  return owes(out) ? out : undefined;
}
const owes = (it: PendingItem): boolean => it.file === true || it.owned === 'all' || (Array.isArray(it.owned) && it.owned.length > 0) || it.keep !== undefined || it.restore === true || it.sweep === true || (it.vault?.length ?? 0) > 0;
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' ? c.slice(0, 40) : 'error'; };
/** The process's reason code when `whileOpen` carries one, else the message (a fake or a host error with a closed text). */
const reasonOf = (e: unknown): string => {
  const r = (e as { reason?: unknown } | null)?.reason;
  if (typeof r === 'string') return r;
  if (codeOf(e) === 'not_found') return 'not_found';
  return e instanceof Error ? e.message : '';
};
/** The log's form of a failure: the process's reason or the error code (a file system code like EBUSY too) when it is a plain code, never free text (a message may hold a path). */
const logReason = (e: unknown): string => [reasonOf(e), codeOf(e)].find(r => /^(?:[a-z][a-z_]{0,39}|E[A-Z0-9_]{1,39})$/.test(r)) ?? 'error';
type Outcome = 'done' | 'newer' | 'skipped' | Error;

export class OwnerDeletes {
  private writer: Promise<unknown> = Promise.resolve();
  private locks = new Map<string, Promise<unknown>>();
  /** Whether a sweep has run against a trusted vault list in this session (the start sweep is skipped while the keychain is closed; the first trusted vault state then runs it). The session counts as swept only while `skipped` and `failed` are empty too. */
  private swept = false;
  /** The plugins whose sweep was dropped because the list was not trusted when their turn came: the next trusted vault state sweeps again, whatever the plugins after them met. */
  private skipped = new Set<string>();
  /**
   * The plugins whose sweep failed in this session: each stays held and is tried again (SWEEP_RETRY_MS). `trusted`: the vault list was trusted once, so a list that is not
   * trusted later no longer drops the mark. `live`: the sweep stopped a running plugin, which is started again as one that ran.
   */
  private failed = new Map<string, { trusted: boolean; live: boolean }>();
  private retryTimer: { t: unknown } | undefined;
  private retries = 0;
  private retrying: Promise<void> | undefined;
  private ended = false;
  constructor(readonly deps: OwnerDeleteDeps) {}

  // ---- the record ------------------------------------------------------------------------------------------------------------------------

  /** Read-modify-write of the pending file, one at a time in this process. `fn` returns whether it changed anything; a save that throws rejects (the caller refuses or goes on, as its step says). */
  private update<T>(fn: (items: Record<string, PendingItem>) => T, changed: (r: T) => boolean = () => true): Promise<T> {
    const run = async (): Promise<T> => {
      let items = this.deps.pending.load();
      let healed = false;
      // A record that cannot be parsed is set aside whole; what it owed is unknown, so every plugin with a database gets a safe rebuild (restore + sweep: a trusted sweep sets the owner rows right again; lost `file` debts cannot be rebuilt).
      if (this.deps.pending.unreadable?.() === true && this.deps.pending.setAside?.() === true) {
        items = {};
        const now = Date.now();
        for (const id of this.targets()) items[id] = mergeItem(undefined, { restore: true, sweep: true }, now);
        healed = true;
        try { this.deps.lostNotice?.(); } catch { /* a notice never breaks the record */ }
      }
      const r = fn(items);
      if (healed || changed(r)) this.deps.pending.save(items);
      return r;
    };
    const p = this.writer.then(run, run);
    this.writer = p.catch(() => undefined);
    return p;
  }
  private add(ids: string[], debt: Partial<PendingItem>): Promise<Map<string, PendingItem | undefined>> {
    return this.update(items => {
      const before = new Map<string, PendingItem | undefined>();
      const now = Date.now();
      for (const id of ids) {
        if (!isPluginId(id)) throw coded('bad_params', 'invalid plugin id');
        before.set(id, items[id] ? structuredClone(items[id]) : undefined);
        items[id] = mergeItem(items[id], debt, now);
      }
      return before;
    });
  }
  /**
   * Takes back the debt that this call added (a strict failure whose caller keeps the old state): `drop` removes this call's own part from what stands now, then what was owed before
   * the call (`before`) is put back. What another call added in between stays.
   */
  private async retract(before: Map<string, PendingItem | undefined>, drop: (cur: PendingItem) => PendingItem): Promise<void> {
    try {
      await this.update(items => {
        for (const [id, old] of before) {
          const cur = items[id];
          if (!cur) { if (old) items[id] = old; continue; }
          const next = drop(structuredClone(cur));
          if (old) {
            if (old.file) next.file = true;
            if (old.keep !== undefined) next.keep = next.keep === undefined ? old.keep : mergeItem({ at: 0, tries: 0, keep: next.keep }, { keep: old.keep }, 0).keep;
            if (old.restore) next.restore = true;
            if (old.sweep) next.sweep = true;
            if (old.owned !== undefined) next.owned = next.owned === undefined ? old.owned : next.owned === 'all' || old.owned === 'all' ? 'all' : [...new Set([...next.owned, ...old.owned])];
            if (old.vault?.length) next.vault = [...new Set([...(next.vault ?? []), ...old.vault])];
          }
          if (owes(next)) items[id] = next; else delete items[id];
        }
        return 0;
      });
    } catch { /* the record stays; a replay deletes what the call meant to delete */ }
  }
  private async mark(id: string, f: (it: PendingItem) => void): Promise<void> {
    try { await this.update(items => { const it = items[id]; if (it) f(it); return 0; }); } catch { /* best effort */ }
  }

  /** Runs `fn` for one plugin after the earlier work on it: the per-plugin lock (the grant queue is not used). */
  private withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const p = prev.then(fn, fn);
    const tail = p.catch(() => undefined);
    this.locks.set(id, tail);
    void tail.then(() => { if (this.locks.get(id) === tail) this.locks.delete(id); });
    return p;
  }

  /** Runs `fn` holding the locks of all `ids` (taken in sorted order, so two callers cannot wait on each other): for a record write that must not interleave with another call's add, step and retract. */
  private withLocks<T>(ids: string[], fn: () => Promise<T>): Promise<T> {
    const sorted = [...new Set(ids)].sort();
    const go = (i: number): Promise<T> => (i >= sorted.length ? fn() : this.withLock(sorted[i]!, () => go(i + 1)));
    return go(0);
  }

  // ---- the delete step of one plugin ----------------------------------------------------------------------------------------------------------

  private quotaOf(id: string): number { return this.deps.plugins.withDb().find(p => p.id === id)?.quotaMB ?? ORPHAN_QUOTA_MB; }

  /** record -> stop -> wipe -> clear for one plugin, under its lock. The record was written by the caller. A newer file is never deleted and keeps the record; a failure keeps it too (tries + 1, a log line, a notice). `retry`: a timed retry gives no second notice and does nothing after the quit. */
  private step(id: string, retry = false): Promise<Outcome> { return this.withLock(id, () => this.stepLocked(id, retry)); }
  /** The step itself; the caller holds the plugin's lock. */
  private stepLocked(id: string, retry = false): Promise<Outcome> {
    return (async (): Promise<Outcome> => {
      if (retry && this.ended) return 'skipped';
      const stored = this.deps.pending.load()[id];
      if (!stored) return 'done';
      // The rows of a character go only after its vault removal stands. An id whose removal is still owed (a replay where `vault.remove` failed) stays out of this step and stays owed.
      const item: PendingItem = Array.isArray(stored.owned) && stored.vault !== undefined ? { ...stored, owned: stored.owned.filter(x => !stored.vault!.includes(x)) } : stored;
      if (Array.isArray(item.owned) && item.owned.length === 0) delete item.owned;
      const rows = item.owned === 'all' || (Array.isArray(item.owned) && item.owned.length > 0) || item.keep !== undefined || item.restore === true;
      if (!item.file && !rows && item.sweep !== true) return 'skipped';   // only a vault removal is owed
      let allowed: number[] | null = null, live = false;
      // A sweep that failed against a trusted list is owed until it goes through: a list that is not trusted now neither drops it nor releases the plugin.
      const stays = (): boolean => item.sweep === true && item.file !== true && allowed === null && this.failed.get(id)?.trusted === true;
      const failedStep = (): void => {
        if (item.sweep !== true) return;
        const f = this.failed.get(id);
        this.failed.set(id, { trusted: f?.trusted === true || allowed !== null, live: f?.live === true || live });
        this.armRetry();
      };
      try {
        // The allowed ids come only from a list read while the vault is trusted. Untrusted: the sweep is dropped without a delete (and without stopping the plugin).
        if (item.sweep === true && item.file !== true) {
          allowed = await this.deps.vault.list().catch(() => null);
          if (retry && this.ended) return 'skipped';
          if (!rows && stays()) { this.deps.log?.(`STORE_DELETE_FAILED ${id} vault_untrusted`); return 'skipped'; }
          if (allowed !== null) { this.swept = true; this.skipped.delete(id); } else if (!stays()) this.skipped.add(id);
          if (allowed === null && !rows) { await this.update(items => { const cur = items[id]; if (cur) { const rest = subtract(cur, { sweep: true, at: 0, tries: 0 }); if (rest) items[id] = rest; else delete items[id]; } return 0; }); return 'done'; }
        }
        if (this.deps.plugins.isRunning(id)) { live = true; await this.deps.plugins.stop(id); }
        const wiped = await this.wipe(id, item, allowed);
        if (wiped === 'newer') {
          this.deps.log?.(`STORE_DELETE_FAILED ${id} newer_file`);
          await this.mark(id, it => { it.error = 'newer_file'; it.tries++; });
          failedStep();
          if (!retry) this.deps.failedNotice(id);
          return 'newer';
        }
        const done: PendingItem = wiped === 'held' ? { ...item, restore: undefined } : { ...item };   // a restore with no trusted vault list is still owed
        if (stays()) delete done.sweep;
        await this.update(items => { const cur = items[id]; if (cur) { const rest = subtract(cur, done); if (rest) items[id] = rest; else delete items[id]; } return 0; });
        if (item.restore === true && wiped !== 'held') this.deps.store.release?.(id);   // the drop of a restore is done: the plugin may open the file
        return 'done';
      } catch (e) {
        this.deps.log?.(`STORE_DELETE_FAILED ${id} ${logReason(e)}`);
        await this.mark(id, it => { it.error = codeOf(e); it.tries++; });
        failedStep();
        if (!retry) { try { this.deps.failedNotice(id); } catch { /* a notice never breaks the step */ } }
        return e instanceof Error ? e : new Error('delete failed');
      }
    })();
  }

  private async wipe(id: string, item: PendingItem, allowed: number[] | null): Promise<'wiped' | 'newer' | 'held'> {
    const { store } = this.deps;
    if (item.file) { await store.deleteFiles(id); return 'wiped'; }
    const kept = item.restore ? await this.keepList(id) : null;   // a restore that did not finish: the rows of owners the plugin may not see go (null: the vault is not trusted, nothing to go by: the restore stays owed)
    const held = item.restore === true && kept === null;
    try {
      await store.whileOpen(id, this.quotaOf(id), async ops => {
        if (kept !== null) await this.dropUnseen(ops, kept);
        if (item.owned === 'all') await ops.ownedWipe(); else if (Array.isArray(item.owned) && item.owned.length > 0) await ops.ownerDelete(item.owned);
        if (item.keep !== undefined && item.owned !== 'all') { if (item.keep === 'none') await ops.ownedWipe(); else await ops.ownerKeep(item.keep); }
        if (item.sweep === true && allowed !== null) await ops.sweep(allowed);
        // The copy this open may have made holds the deleted rows too. A sweep with nothing owed to a named owner keeps it: it may be the only copy of the plugin's local rows.
        if (item.owned !== undefined || item.keep !== undefined || item.restore === true) await ops.removeQuarantined();
      });
      return held ? 'held' : 'wiped';
    } catch (e) {
      const r = reasonOf(e);
      if (r === 'not_found') return 'wiped';        // no database: nothing to delete, and none was made
      if (r === 'newer_file') return 'newer';        // never deleted: a newer EVE-Cyno wrote it
      // Damaged twice in a session: deleted whole, but only for a delete somebody asked for. A sweep runs unattended, and the copy the first damage set aside may be the only copy of the
      // plugin's local rows: the sweep fails, stays owed and the plugin stays held.
      if (r === 'damaged_again' && (item.owned !== undefined || item.keep !== undefined || item.restore === true)) { await store.deleteFiles(id); return 'wiped'; }
      throw e;
    }
  }

  /**
   * The ids the plugin may see now, for a restore: its grant (all, a selection, none) cut by the vault's trusted list. `null`: the vault list is not trusted (locked, down, a
   * read that failed), so nothing may be decided from it and the drop is skipped. `'none'`: nobody, so every owned row goes.
   */
  private async keepList(id: string): Promise<number[] | 'none' | null> {
    const g = this.deps.granted(id);
    if (g === 'none') return 'none';
    const list = await this.deps.vault.list().catch(() => null);
    if (list === null) return null;
    const seen = g === 'all' ? list : g.filter(x => list.includes(x));
    return seen.length === 0 ? 'none' : seen;
  }
  private async dropUnseen(ops: StoreOps, keep: number[] | 'none'): Promise<void> {
    if (keep === 'none') await ops.ownedWipe(); else await ops.ownerKeep(keep);
  }

  private targets(): string[] { return [...new Set([...this.deps.plugins.withDb().map(p => p.id), ...this.orphans()])]; }

  // ---- the events ----------------------------------------------------------------------------------------------------------------------

  /** The character is removed from the vault and its rows from every plugin database (running, stopped, orphan). Resolves when the vault removal stands; a failed delete stays owed. */
  async removeCharacter(characterId: number): Promise<void> {
    if (!isId(characterId)) throw coded('bad_params', 'invalid character id');
    const { plugins, vault } = this.deps;
    const ids = this.targets();
    let before = new Map<string, PendingItem | undefined>();
    if (ids.length > 0) before = await this.withLocks(ids, () => this.add(ids, { owned: [characterId], vault: [characterId] }));   // step 1: refuses (throws) before anything changes
    const stopped: string[] = [];
    const restart = async (): Promise<void> => {
      for (const id of stopped) if (!this.blocked(id)) { try { await plugins.start(id); } catch { /* the plugin shows its own error */ } }
    };
    // A plugin that cannot be stopped fails the call with the record kept: the replay finishes the removal (nothing may read the character after a half step).
    for (const id of ids) if (plugins.isRunning(id)) { stopped.push(id); await plugins.stop(id); }   // step 2
    try { await vault.remove(characterId); } catch (e) {
      const left = await vault.list().catch(() => null);
      if (left === null || left.includes(characterId)) {   // When the id is gone from the list, the removal stands
        await this.withLocks(ids, () => this.retract(before, cur => ({ ...cur, ...(Array.isArray(cur.owned) ? { owned: cur.owned.filter(x => x !== characterId) } : {}), vault: (cur.vault ?? []).filter(x => x !== characterId) })));   // under the plugin locks: a concurrent call's step and retract cannot interleave with this one
        await restart();
        throw e;
      }
    }
    try { this.deps.pruneSelected(characterId); } catch { /* the rows go regardless */ }
    await this.withLocks(ids, () => this.settleVaultOf(ids, characterId));
    for (const id of ids) await this.step(id);   // step 4: a failure keeps the record and the removal
    await restart();                               // step 5: only plugins with nothing owed
  }

  /** Carries out the vault removals that are still owed (a crash between the record and the removal, or a removal that failed): the id is removed when the vault still holds it (or the list is not available), then the debt is settled. A removal that fails stays owed; the rows of its character stay too. */
  private async settleVaultDebts(): Promise<void> {
    const owed = Object.entries(this.deps.pending.load());
    const ids = owed.map(([id]) => id);
    const vaultIds = [...new Set(owed.flatMap(([, it]) => it.vault ?? []))];
    for (const cid of vaultIds) {
      try {
        const list = await this.deps.vault.list().catch(() => null);
        if (list === null || list.includes(cid)) await this.deps.vault.remove(cid);
        await this.settleVault(ids, it => { if (it.vault) { it.vault = it.vault.filter(x => x !== cid); if (it.vault.length === 0) delete it.vault; } });
      } catch { /* the removal stays owed; the rows of this character stay with it */ continue; }
    }
  }

  /** The vault no longer holds the id: the owed removal is settled (a save that fails leaves it owed, and the replay finds the id gone). */
  private async settleVaultOf(ids: string[], characterId: number): Promise<void> {
    await this.settleVault(ids, it => { if (it.vault) { it.vault = it.vault.filter(x => x !== characterId); if (it.vault.length === 0) delete it.vault; } });
  }
  private async settleVault(ids: string[], f: (it: PendingItem) => void): Promise<void> {
    try { await this.update(items => { for (const id of ids) { const it = items[id]; if (it) { f(it); if (!owes(it)) delete items[id]; } } return 0; }); } catch { /* the replay settles it */ }
  }

  /**
   * The plugin's selection shrinks, or it gets no characters at all ('none'): every owned row whose owner is not in `keep` goes (the rows of every character the plugin no longer
   * sees, not just the ones that were just taken away). Strict: a failed delete rejects and the caller keeps the old grant. A running plugin is stopped first and started again after
   * (also after a failure); `restart: false` leaves that to a caller that restarts it itself (the grant hooks, which run inside the plugin's grant queue).
   */
  async narrow(pluginId: string, keep: number[] | 'none', o: { restart?: boolean } = {}): Promise<void> {
    if (!isPluginId(pluginId)) throw coded('bad_params', 'invalid plugin id');
    if (keep !== 'none' && (!Array.isArray(keep) || !keep.every(isId))) throw coded('bad_params', 'invalid character ids');
    const wasRunning = this.deps.plugins.isRunning(pluginId);
    const restart = async (): Promise<void> => { if (o.restart !== false && wasRunning && !this.blocked(pluginId)) { try { await this.deps.plugins.start(pluginId); } catch { /* shows its own error */ } } };
    // add, step and retract run under one lock: no other call's step can carry out a debt this call is about to take back
    const out = await this.withLock(pluginId, async () => {
      const before = await this.add([pluginId], { keep: keep === 'none' || keep.length === 0 ? 'none' : keep });
      const r = await this.stepLocked(pluginId);
      if (r !== 'done') await this.retract(before, cur => { const next = { ...cur }; delete next.keep; return next; });
      return r;
    });
    if (out === 'done') { await restart(); return; }
    await restart();
    throw out instanceof Error ? out : coded('unavailable', out === 'newer' ? 'the database was written by a newer EVE-Cyno' : 'the delete could not run');
  }

  /** Strict delete of one plugin's data for a revoke, a reset, an uninstall or a fresh install: the caller keeps its old state when this rejects. */
  private async strict(id: string, debt: Partial<PendingItem>, keep: boolean): Promise<void> {
    const wasRunning = this.deps.plugins.isRunning(id);
    const out = await this.withLock(id, async () => {
      const before = await this.add([id], debt);
      const r = await this.stepLocked(id);
      if (r !== 'done' && !keep) await this.retract(before, cur => { const next = { ...cur }; if (debt.file) delete next.file; if (debt.owned !== undefined) delete next.owned; return next; });
      return r;
    });
    if (out === 'done') return;
    if (wasRunning && !this.blocked(id)) { try { await this.deps.plugins.start(id); } catch { /* shows its own error */ } }
    throw out instanceof Error ? out : coded('unavailable', out === 'newer' ? 'the database was written by a newer EVE-Cyno' : 'the delete could not run');
  }

  /** Revoke: `deleteFile` false deletes the owned rows, true the database file. */
  revoke(pluginId: string, deleteFile: boolean): Promise<void> {
    return this.strict(pluginId, deleteFile ? { file: true } : { owned: 'all' }, false);
  }

  /** The permission reset, an install over a stale record and the start-time reset all end here. Never creates a missing `db/`. */
  resetFile(pluginId: string): Promise<void> { return this.strict(pluginId, { file: true }, false); }

  /** Uninstall step 2 (the database file; the record merges with or drops the id). A failure keeps the record, so the retry and the replay both finish it. */
  uninstallData(pluginId: string): Promise<void> { return this.strict(pluginId, { file: true }, true); }

  /** A fresh ask for an id with a leftover database deletes it before the first start; a reload of the same folder (`sameFolder`) keeps it. */
  async freshInstall(pluginId: string, sameFolder: boolean): Promise<void> {
    if (sameFolder) return;
    await this.resetFile(pluginId);
  }

  /**
   * Restore: `src` (a file the user picked) replaces the plugin's database. Order: 1 the record (`restore`), 2 the plugin's store closes and the file is checked in the process
   * (this plugin's id, `quick_check`, no trigger or foreign virtual table, the quota) BEFORE anything is replaced, 3 the swap, 4 the drop of the rows of owners the plugin may not
   * see (its grant cut by the vault's trusted list; skipped when the list is not trusted), 5 the record is cleared. The plugin page is NOT stopped (it asked for this): its next
   * call opens the restored file. A refusal before the swap changes nothing and takes the record back; a failure after it keeps the record, so the replay drops the rows and the
   * plugin stays off until then (a crash in between is the same). Resolves when the restored file stands and the drop is done.
   */
  async restore(pluginId: string, src: string): Promise<void> {
    if (!isPluginId(pluginId)) throw coded('bad_params', 'invalid plugin id');
    try {
      await this.withLock(pluginId, async () => {
        const before = await this.add([pluginId], { restore: true });
        try {
          const kept = await this.keepList(pluginId);   // read under the lock: the grant and the vault as they stand when the swap runs
          if (kept === null) throw coded('unavailable', 'the vault is not available; restore again when the keychain is open');   // nothing may be decided from it, so nothing is swapped in
          await this.deps.store.restoreFile(pluginId, this.quotaOf(pluginId), src, ops => this.dropUnseen(ops, kept));
        } catch (e) {
          if ((e as { swapped?: unknown } | null)?.swapped !== true) await this.retract(before, cur => { const next = { ...cur }; delete next.restore; return next; });
          throw e;
        }
      });
    } catch (e) {
      if ((e as { swapped?: unknown } | null)?.swapped === true) {   // the file is the user's; the drop is owed
        await this.mark(pluginId, it => { it.error = codeOf(e); it.tries++; });
        try { this.deps.failedNotice(pluginId); } catch { /* a notice never breaks the step */ }
      }
      throw e;
    }
    await this.update(items => { const cur = items[pluginId]; if (cur) { const rest = subtract(cur, { restore: true, at: 0, tries: 0 }); if (rest) items[pluginId] = rest; else delete items[pluginId]; } return 0; });
    this.deps.store.release?.(pluginId);
  }

  // ---- start ---------------------------------------------------------------------------------------------------------------------------

  /** At the start: replays every owed delete before the owing plugins start. */
  async replay(): Promise<void> {
    const { vault, plugins } = this.deps;
    // Every plugin database is marked for the start sweep before anything awaits the vault, so no plugin gets its database before the sweep decides (an untrusted list clears the mark without a delete).
    try { const t = this.targets(); if (t.length > 0) await this.add(t, { sweep: true }); } catch { /* no mark: no sweep this start; the first trusted vault state runs it */ }
    const owed = Object.entries(this.deps.pending.load());
    const registered = new Set(plugins.withDb().map(p => p.id));
    const ids = owed.map(([id]) => id);
    // The vault removals first (a crash between the record and the removal): once they are out nothing can fetch the character again.
    await this.settleVaultDebts();
    for (const [id] of owed) {
      const out = await this.step(id);
      if (out === 'done' && !this.blocked(id) && registered.has(id) && !plugins.isRunning(id)) { try { await plugins.start(id, 'replay'); } catch { /* shows its own error */ } }
    }
  }

  /**
   * The sweep: deletes the rows of every owner the vault does not hold, in every plugin database (running ones are stopped and started again). The vault list must be trusted (VaultService.trustedIds:
   * the keychain open, or only the SSO down); otherwise nothing is deleted. Catches what has no host event: `vault.setAside` (a trusted empty list wipes every owned row, local rows stay) and
   * and the cynod CLI `sso remove`. A mark that cannot be saved rejects; a delete that fails stays owed like any other.
   */
  async sweep(): Promise<void> {
    const ids = this.targets();
    if (ids.length === 0) return;
    const was = ids.filter(id => this.deps.plugins.isRunning(id));
    const owedBefore = Object.keys(this.deps.pending.load()).filter(id => ids.includes(id) && !was.includes(id));   // plugins held for an owed delete: they start when it is done
    await this.settleVaultDebts();   // the first trusted state retries the removals that failed at the start
    await this.add(ids, { sweep: true });
    for (const id of ids) if (await this.step(id) === 'done' && !this.blocked(id) && (was.includes(id) || owedBefore.includes(id))) this.failed.delete(id);   // started below, so no retry has to
    for (const id of was) if (!this.deps.plugins.isRunning(id) && !this.blocked(id)) { try { await this.deps.plugins.start(id); } catch { /* shows its own error */ } }
    for (const id of owedBefore) if (!this.deps.plugins.isRunning(id) && !this.blocked(id)) { try { await this.deps.plugins.start(id, 'replay'); } catch { /* shows its own error */ } }
  }
  /** The first trusted vault state of the session runs the sweep the start could not. Once every plugin was swept against a trusted list and no vault removal is owed, a later state runs only the sweeps that failed (none: a no-op). */
  sweepOnce(): Promise<void> {
    if (this.ended) return Promise.resolve();
    if (this.skipped.size > 0) { const t = this.targets(); for (const id of [...this.skipped]) if (!t.includes(id)) this.skipped.delete(id); }   // removed since: nothing left to sweep
    if (!this.swept || this.skipped.size > 0 || this.vaultOwed()) return this.sweep();
    return this.failed.size > 0 ? this.retryFailed() : Promise.resolve();
  }
  /** Forgets the failed sweeps that the record no longer owes (this retry or another call finished them) and starts each plugin that is free now. An unreadable record says nothing, so then all stay. */
  private async settleFailed(): Promise<void> {
    const { plugins, pending } = this.deps;
    let items: Record<string, PendingItem>;
    try { items = pending.load(); if (pending.unreadable?.() === true) return; } catch { return; }
    for (const [id, { live }] of [...this.failed]) {
      if (this.ended) return;
      if (items[id]?.sweep === true) continue;
      this.failed.delete(id);   // before the start, so no plugin is started twice
      // read now, not when the sweep failed: the plugin may have been removed since
      try { if (!this.blocked(id) && plugins.withDb().some(p => p.id === id) && !plugins.isRunning(id)) await plugins.start(id, live ? undefined : 'replay'); } catch { /* a start shows its own error */ }
    }
  }
  /** One timer for all failed sweeps; none while a retry runs (its end arms the next) or after the quit. */
  private armRetry(): void {
    if (this.ended || this.retrying || this.retryTimer || this.failed.size === 0) return;
    const ms = SWEEP_RETRY_MS[Math.min(this.retries++, SWEEP_RETRY_MS.length - 1)]!;
    this.retryTimer = { t: (this.deps.timers ?? REAL_TIMERS).setTimeout(() => { this.retryTimer = undefined; void this.retryFailed(); }, ms) };
  }
  private dropRetry(): void {
    if (this.retryTimer) (this.deps.timers ?? REAL_TIMERS).clearTimeout(this.retryTimer.t);
    this.retryTimer = undefined;
  }
  /** Runs the owed step of each plugin whose sweep failed, and starts a plugin once nothing is owed for it. One at a time: a second caller gets the run in progress. A plugin that owes nothing is not touched. */
  private retryFailed(): Promise<void> {
    if (this.ended) return Promise.resolve();
    if (this.retrying) return this.retrying;
    this.dropRetry();
    const run = async (): Promise<void> => {
      for (const id of [...this.failed.keys()]) {
        if (!this.failed.has(id)) continue;   // settled while an earlier plugin's step ran
        try { await this.step(id, true); } catch { /* tried again */ }
        if (this.ended) return;
        await this.settleFailed();
      }
    };
    this.retrying = run().then(() => {
      this.retrying = undefined;
      if (this.failed.size === 0) this.retries = 0;
      this.armRetry();
    });
    return this.retrying;
  }
  /** The quit: no retry runs or is armed from here on. What is still owed stays in the record for the next start. */
  stopRetries(): void { this.ended = true; this.dropRetry(); }
  /** A vault removal is still owed: every trusted vault state retries it. */
  private vaultOwed(): boolean { return Object.values(this.deps.pending.load()).some(it => (it.vault?.length ?? 0) > 0); }
  /** After `vault.setAside`: the sweep runs again whatever ran before; with the state not yet trusted it is skipped and the first trusted state runs it. */
  sweepAfterSetAside(): Promise<void> { this.swept = false; return this.sweep(); }

  /** The start gate: true while a delete is owed for the plugin (first scan, begin, restart, update swap, dev reload all ask this). */
  blocked(pluginId: string): boolean {
    if (this.deps.pending.load()[pluginId] !== undefined) return true;
    // An unreadable record may owe a delete for any plugin with a database: hold them all rather than start one with a delete unknown. Every call reads the file again, so a lock that ends lifts the hold.
    return this.deps.pending.unreadable?.() === true && this.targets().includes(pluginId);
  }

  /** Ids of the plugins with an owed delete, for the Retry rows. */
  owing(): string[] { return Object.keys(this.deps.pending.load()); }

  /** Ids found by scanning `<userData>/plugins/<valid id>/db/` that no registered plugin owns (skips `installed` and links). */
  orphans(): string[] {
    const root = path.join(this.deps.userData, 'plugins');
    const known = new Set(this.deps.plugins.withDb().map(p => p.id));
    let names: string[];
    try { names = fs.readdirSync(root); } catch { return []; }
    const out: string[] = [];
    for (const n of names) {
      if (n === 'installed' || !isPluginId(n) || known.has(n)) continue;
      try {
        const d = fs.lstatSync(path.join(root, n)), db = fs.lstatSync(path.join(root, n, 'db'));
        if (d.isDirectory() && !d.isSymbolicLink() && db.isDirectory() && !db.isSymbolicLink()) out.push(n);
      } catch { /* no db dir */ }
    }
    return out.sort();
  }
}
