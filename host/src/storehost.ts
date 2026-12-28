// Main's side of the plugin database. One process per plugin (a utilityProcess in the app, a scripted
// stand-in or child_process.fork in tests), started at the plugin's first `db` call; no Electron import, like egresshost.ts.
//  - Calls: one FIFO per plugin, one in flight, at most STORE_MAX_WAITING waiting and STORE_MAX_WAITING_BYTES of waiting params (`rate_limited`
//    beyond). The result of a call goes straight from the process to the page over a reply port; main only sees `done` or `error`.
//  - Time caps by kill and respawn: the call fails `timeout`, the process is killed, the next call opens a new one (never two at once on one file).
//  - Closes: stop, suspend and uninstall close gracefully (the call in flight ends), killed after STORE_STOP_KILL_MS; idle processes close after
//    STORE_IDLE_MS (killed after STORE_IDLE_KILL_MS); stopAll (the quit) ends everything for good.
//  - Crashes: an unexpected exit fails the call in flight `unavailable`; the process comes back after 0, 1, 5, then 30 s; 5 unexpected exits within
//    10 minutes give up until the plugin is stopped and started again.
// Every error a plugin sees is built here from a closed table keyed by the process's reason codes: a Node `fs` message or a path never passes.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { coded } from './errors';
import { renameWithRetryAsync } from './atomicfile';
import type { ChildLike, Timers } from './egresshost';

export type StoreKind = 'migrate' | 'query' | 'write' | 'usage';
export type StoreErrorCode = 'bad_params' | 'too_large' | 'timeout' | 'unavailable' | 'rate_limited' | 'internal' | 'not_permitted';
/** What `call` rejects with: the API error the plugin sees (a host error: its message reaches the plugin as it is). */
export interface StoreCallError { code: StoreErrorCode; message: string }

/** Time constants of the database process. */
export const STORE_IDLE_MS = 120_000;
export const STORE_CALL_MS: Record<StoreKind, number> = { query: 10_000, write: 30_000, migrate: 120_000, usage: 5_000 };
export const STORE_OPEN_MS = 60_000;
export const STORE_IDLE_KILL_MS = 10_000;
export const STORE_STOP_KILL_MS = 2_000;
/** stopAll (the quit): every process gets this long in all, the rest is killed. */
export const STORE_QUIT_MS = 1_000;
/** After a failed open, the next call tries again at most this often. */
export const STORE_OPEN_RETRY_MS = 5_000;
export const STORE_RESTART_MS: readonly number[] = [0, 1_000, 5_000, 30_000];
export const STORE_GIVE_UP = { exits: 5, windowMs: 600_000 };
export const STORE_MAX_WAITING = 32;
export const STORE_MAX_WAITING_BYTES = 8 * 1024 * 1024;
/** The database file's name inside the process's working directory (the process refuses any other). */
export const STORE_FILE = 'main.sqlite';
/** Beside the database: the copy `VACUUM INTO` makes (a backup) and the staged file of a restore (checked in the process, then renamed over `main.sqlite`). Both are removed by every delete of the files. */
export const BACKUP_TMP = 'backup.tmp';
export const RESTORE_TMP = 'restore.tmp';
/** Beside the database during a restore: the old file and its log, set aside until the new one stands (or put back). Removed by every delete of the files. */
export const RESTORE_OLD = 'restore.old';

export interface StoreCall {
  pluginId: string;
  quotaMB: number;
  /** The page connection the result port belongs to. */
  page: number;
  /** The preload's call id (the result carries it over the reply port). */
  id: number;
  kind: StoreKind;
  /** The picked, exact-size params. */
  p: unknown;
  /** The params' byte count from `pick` (the waiting budget). */
  bytes: number;
}
export interface StorePorts { forProc: unknown; forPreload: unknown }
export interface StoreHostDeps {
  /** Starts the process for a plugin (plugins.ts `spawnStoreProc` in the app). The database path checks happen in here; a throw is an open failure. */
  spawn(pluginId: string): ChildLike;
  timers: Timers;
  now(): number;
  /** One MessageChannelMain per page connection and process lifetime. */
  makePorts(page: number): StorePorts;
  /** Hands the preload's end to the page's webContents (`eve-cyno:store-port`). */
  sendToPage(page: number, port: unknown): void;
  /** A host notice about the plugin's database: the host sends at most one per plugin per session. `kind` is a closed word; the caller owns the text. */
  notice(pluginId: string, kind: 'damaged'): void;
  log(code: string): void;
  /** The checked, NON-creating database directory of a plugin (storepath.ts `existingDbDir`); undefined when there is none. Used by `whileOpen` and `deleteFiles` only, which never make a directory. Absent: `whileOpen` trusts the caller and `deleteFiles` has no files to remove. */
  dbDir?(pluginId: string): string | undefined;
  /** The rename of a restore (a test injects a failure); default: `renameWithRetryAsync`. */
  rename?(from: string, to: string): Promise<void>;
}

const fixed = (code: StoreErrorCode, message: string): StoreCallError => ({ code, message });
const DETAIL: Record<string, string> = {
  guard: 'guard: the statement is not allowed', sql: 'sql: the statement is not valid', statement: 'statement: the statement is not valid',
  owned: 'owned: the declaration is not valid', cursor: 'cursor: the cursor is not valid',
};
// A path-like run (a path with at least two separators, or a UNC prefix) never reaches a plugin, whatever a library put in the text.
const PATHLIKE = /(?:[A-Za-z]:)?[\\/][^\s"'`)\]]*[\\/][^\s"'`)\]]*|\\\\[^\s"'`)\]]+/g;
const detailOf = (reason: string, detail: string | undefined): string => {
  const d = typeof detail === 'string' && detail.length > 0 ? detail.replace(PATHLIKE, '<path>').replace(/[\r\n]+/g, ' ') : DETAIL[reason] ?? 'bad params';
  return d.length > 200 ? `${d.slice(0, 199)}…` : d;
};

/** The cause codes of a quarantine (store-core `DamageCause`); main logs nothing else. */
const QUARANTINE_CAUSES: ReadonlySet<string> = new Set(['notadb', 'corrupt', 'check_failed', 'foreign_id', 'trigger', 'fts5_option', 'reserved_name', 'host_view', 'default_fn']);

/** The closed table: a process reason to the API error. Texts are fixed, hold no path, and are at most 200 characters. */
export function reasonToError(reason: string, detail?: string): StoreCallError {
  switch (reason) {
    case 'guard': case 'sql': case 'statement': case 'owned': case 'cursor': case 'bad_params': return fixed('bad_params', detailOf(reason, detail));
    case 'unsafe_int': return fixed('bad_params', 'a value is outside the safe integer range');
    case 'full_quota': return fixed('too_large', 'the database is full');
    case 'toobig': return fixed('too_large', 'a value is larger than 1 MiB');
    case 'nomem': return fixed('too_large', 'the statement needs more memory than the store allows');
    case 'stopped': return fixed('unavailable', 'the database process stopped');
    case 'gave_up': return fixed('unavailable', 'the database stopped; restart EVE-Cyno');
    case 'open_failed': return fixed('unavailable', 'the database could not be opened');
    case 'full_disk': return fixed('unavailable', 'the disk is full');
    case 'busy': return fixed('unavailable', 'the database is busy');
    case 'damaged': return fixed('unavailable', 'the database was damaged and was replaced');
    case 'damaged_again': return fixed('unavailable', 'the database is damaged again; restart EVE-Cyno');
    case 'newer_file': return fixed('unavailable', 'the database was written by a newer EVE-Cyno');
    case 'page_gone': return fixed('unavailable', 'the page went away');
    case 'unsupported': return fixed('unavailable', 'the database does not support this yet');
    case 'bad_backup': return fixed('unavailable', 'the file is not a backup of this plugin\'s database');
    default: return fixed('internal', 'internal error'); // host_schema, internal and anything a process invents
  }
}
const throwable = (e: StoreCallError): Error => coded(e.code, e.message);

/** The owner-delete ops a `whileOpen` callback may run (store-proc.ts `hostOp`). Each is one all-or-nothing transaction, ends with wal_checkpoint(TRUNCATE) and rejects `busy` when the log could not be truncated. `sweep` is ownerKeep over the allowed ids, or ownedWipe for an empty list. */
export interface StoreOps { ownerDelete(characterIds: number[]): Promise<void>; /** Deletes the rows of every owner NOT in `keep` (a non-empty list; a selection that shrinks). */ ownerKeep(keep: number[]): Promise<void>; ownedWipe(): Promise<void>; wipeAll(): Promise<void>; sweep(allowed: number[]): Promise<void>; /** Removes `.corrupt-*` copies and their `-wal`. */ removeQuarantined(): Promise<void>; /** Backup: `VACUUM INTO backup.tmp` beside the database. */ backup(): Promise<void>; /** The restore check of the staged `restore.tmp` (`bad_backup`, `newer_file`, `full_quota`). */ verifyBackup(): Promise<void> }

/** The message surface main uses on the child; a utilityProcess takes the reply port in the transfer list. */
type StoreChild = ChildLike & { postMessage(msg: unknown, transfer?: unknown[]): void };

type Entry = { c: StoreCall; resolve(): void; reject(e: Error): void; n: number };
type TimerKey = 'callTimer' | 'openTimer' | 'killTimer' | 'restartTimer';
type Plugin = {
  id: string;
  child?: StoreChild;
  /** `open` is sent, `opened` not yet. */
  opening: boolean;
  ready: boolean;
  /** `close` was sent (or a kill is under way): no call goes to this process. */
  leaving: boolean;
  /** The exit of a process that was killed or closed on purpose is not a crash. */
  expected: boolean;
  queue: Entry[];
  waitingBytes: number;
  inflight?: Entry;
  callTimer?: unknown;
  openTimer?: unknown;
  killTimer?: unknown;
  restartTimer?: unknown;
  /** The ports given to the current process: one per page connection. */
  pages: Set<number>;
  quotaMB: number;
  sentQuotaMB: number;
  lastActive: number;
  exits: number[];
  gaveUp: boolean;
  noticed: boolean;
  /** When a damaged file of this plugin was set aside in this app session (null: none); sent in every `open`. */
  quarantinedAt: number | null;
  checked: boolean;
  openBlockedUntil: number;
  exitWaiters: (() => void)[];
  /** A delete is under way (counted, a `whileOpen` or `deleteFiles` holds the plugin). Set before the close; blocks the call pump, new calls and the restart timer. */
  deleting: number;
  /** A restore swapped the file but its drop of foreign owners' rows did not finish: no call reaches the file until `release` (the replay cleared the record) or the files are deleted. */
  held: boolean;
  hostChain?: Promise<void>;
  /** Serialises `whileOpen` and `deleteFiles` on this plugin: one process on the file at a time. */
  lock: Promise<void>;
  /** The host op in flight in a `whileOpen` process, and the open being waited for. */
  hostOp?: { n: number; resolve(): void; reject(e: Error): void; timer?: unknown };
  openWait?: { resolve(): void; reject(e: Error): void };
};

/** A host error that also carries the process's reason code (`newer_file`, `damaged_again`, ...), so OwnerDeletes can choose between keeping and deleting a file. */
export type StoreReasonError = Error & { reason: string };
const reasoned = (reason: string, detail?: string): StoreReasonError => Object.assign(throwable(reasonToError(reason, detail)), { reason });
const IN_USE = new Set(['EBUSY', 'EPERM', 'EACCES']);

export class StoreHost {
  private plugins = new Map<string, Plugin>();
  private seq = 0;
  private stopped = false;
  private quarantineFns: ((pluginId: string, at: number, cause: string) => void)[] = [];

  constructor(private deps: StoreHostDeps) {}

  /** Resolves when the process has answered the call (`done`); the result itself goes over the page's reply port. Rejects with a coded host error. */
  call(c: StoreCall): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const P = this.plugin(c.pluginId);
      if (this.stopped || P.deleting > 0) { reject(throwable(reasonToError('stopped'))); return; }   // a delete holds the plugin: no call may spawn a process on the file
      if (P.held) { reject(throwable(fixed('unavailable', 'the database is being restored; try again later'))); return; }
      if (P.gaveUp) { reject(throwable(reasonToError('gave_up'))); return; }
      if (P.queue.length >= STORE_MAX_WAITING || P.waitingBytes + c.bytes > STORE_MAX_WAITING_BYTES) { reject(throwable(fixed('rate_limited', 'too many database calls'))); return; }
      P.queue.push({ c, resolve, reject, n: ++this.seq });
      P.waitingBytes += c.bytes;
      this.pump(P);
    });
  }

  /** A call is running in the process (not a waiting one): the plugin is held against idle suspension. */
  inFlight(pluginId: string): boolean { return this.plugins.get(pluginId)?.inflight !== undefined; }

  /** Plugin ids with a live process. */
  running(): string[] { return [...this.plugins.values()].filter(P => P.child !== undefined).map(P => P.id); }

  /** The page reloaded or closed: its reply port closes (`pageGone`) and its waiting calls fail `unavailable`. A call in flight ends; its result is dropped. */
  pageGone(page: number): void {
    for (const P of this.plugins.values()) {
      const keep: Entry[] = [];
      for (const e of P.queue) {
        if (e.c.page === page) { P.waitingBytes -= e.c.bytes; e.reject(throwable(reasonToError('page_gone'))); } else keep.push(e);
      }
      P.queue = keep;
      if (P.pages.delete(page)) this.post(P, { op: 'pageGone', page });
    }
  }

  /** Graceful close (stop, suspend, uninstall): resolves on exit, kills after STORE_STOP_KILL_MS. Also ends a pending restart and clears a give-up. */
  close(pluginId: string): Promise<void> {
    const P = this.plugins.get(pluginId);
    if (!P) return Promise.resolve();
    this.clear(P, 'restartTimer');
    P.gaveUp = false; P.exits = [];
    this.failWaiting(P, 'stopped');
    return this.leave(P, STORE_STOP_KILL_MS);
  }

  /** The 60 s idle tick; `pressure` closes every process with no call whatever its idle time. */
  idleTick(pressure: boolean): void {
    const now = this.deps.now();
    for (const P of this.plugins.values()) {
      if (!P.child || !P.ready || P.leaving || P.inflight || P.hostOp || P.deleting > 0 || P.queue.length > 0) continue;   // a host op or a delete holds the process
      if (pressure || now - P.lastActive >= STORE_IDLE_MS) void this.leave(P, STORE_IDLE_KILL_MS);
    }
  }

  /** The quit: close everything, wait at most STORE_QUIT_MS, kill the rest, never restart. */
  stopAll(): Promise<void> {
    this.stopped = true;
    const waits: Promise<void>[] = [];
    for (const P of this.plugins.values()) {
      this.clear(P, 'restartTimer');
      this.failWaiting(P, 'stopped');
      waits.push(this.leave(P, STORE_QUIT_MS));
    }
    return Promise.all(waits).then(() => undefined);
  }

  /** Told when a process set a damaged file aside (the host deletes the kept copy on every owner delete, revoke, reset and uninstall). */
  onQuarantine(fn: (pluginId: string, at: number, cause: string) => void): void { this.quarantineFns.push(fn); }
  /**
   * A short-lived process for an owner delete of a plugin that may not be running. It uses the plugin's own entry (one process per file):
   * `deleting` is set first, any process is closed and its exit awaited, a new one opens the file (never creating a missing database: `not_found`), `fn` runs
   * its ops, and the process is closed and its exit awaited before this resolves. Two of these (or a `deleteFiles`) on one plugin run one after the other.
   * A failed open rejects with the process's reason (`newer_file`, `damaged_again`, ...) in `.reason`.
   */
  whileOpen<T>(pluginId: string, quotaMB: number, fn: (ops: StoreOps) => Promise<T>): Promise<T> {
    if (this.stopped) return Promise.reject(throwable(reasonToError('stopped')));
    return this.exclusive(this.plugin(pluginId), async P => {
      await this.close(P.id);
      this.recoverMain(P.id);
      if (this.deps.dbDir) {
        const dir = this.deps.dbDir(P.id);
        if (dir === undefined || !fs.existsSync(path.join(dir, STORE_FILE))) throw coded('not_found', 'no database');
      }
      return await this.openedRun(P, quotaMB, fn);
    });
  }

  /** Starts the process for `P` (the plugin is held and closed), runs `fn` with the ops, and closes the process again, awaiting its exit. */
  private async openedRun<T>(P: Plugin, quotaMB: number, fn: (ops: StoreOps) => Promise<T>): Promise<T> {
    try {
      await new Promise<void>((resolve, reject) => {
        P.openWait = { resolve, reject };
        this.start(P, quotaMB);
        if (!P.child) { P.openWait = undefined; reject(throwable(reasonToError('open_failed'))); }
      });
      return await fn(this.opsOf(P));
    } finally {
      P.openWait = undefined;
      if (P.child) await this.leave(P, STORE_STOP_KILL_MS);
    }
  }

  /**
   * Sets `deleting`, closes the process and awaits its exit, then removes `db/main.sqlite`, `-wal`, `-shm` and every `main.sqlite.corrupt-*` (a link is unlinked, never
   * followed; nothing is created). A file that cannot go (Windows: `EBUSY`, `EPERM`, `EACCES`) rejects `unavailable`; it never reports success then.
   */
  deleteFiles(pluginId: string): Promise<void> {
    return this.exclusive(this.plugin(pluginId), async P => {
      await this.close(P.id);
      const dir = this.deps.dbDir?.(P.id);
      if (dir === undefined) return;
      removeDbFiles(dir);
      P.held = false;
      P.checked = false; P.quarantinedAt = null; P.noticed = false;   // a database made later is a new one
    });
  }

  /**
   * Backup: a consistent copy of the plugin's database written to `dest` (a path the user picked in a host dialog). The copy is made by `VACUUM INTO` in the plugin's own
   * process when it is running (its calls go on), else in a short-lived one; it lands beside the database as `backup.tmp`, is copied to a temp name next to `dest`, renamed over
   * `dest`, and `backup.tmp` is removed whatever happens. A missing database is `not_found`.
   */
  async backupTo(pluginId: string, quotaMB: number, dest: string): Promise<void> {
    const P = this.plugin(pluginId);
    const dir = (): string => {
      this.recoverMain(pluginId);
      const d = this.deps.dbDir?.(pluginId);
      if (d === undefined || !fs.existsSync(path.join(d, STORE_FILE))) throw coded('not_found', 'no database');
      return d;
    };
    const tmp = path.join(dir(), BACKUP_TMP);
    const mapped = (e: unknown): Error => { const r = (e as { reason?: unknown } | null)?.reason; return typeof r === 'string' ? throwable(reasonToError(r)) : e as Error; };
    try {
      if (P.child && P.ready && !P.leaving && P.deleting === 0) await this.hostCall(P, { op: 'backup' });
      else await this.whileOpen(pluginId, quotaMB, ops => ops.backup());
      const part = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        await fs.promises.copyFile(tmp, part, fs.constants.COPYFILE_EXCL);
        await renameWithRetryAsync(part, dest);
      } catch (e) { await fs.promises.unlink(part).catch(() => undefined); throw (e as { code?: unknown }).code === 'unavailable' ? e : coded('unavailable', 'the backup file could not be written'); }
    } catch (e) { throw mapped(e); } finally { await fs.promises.rm(tmp, { force: true }).catch(() => undefined); }
  }

  /**
   * Restore, the file part: the plugin is held and its process closed, `src` (a regular file the user picked) is copied to `restore.tmp` beside the database, the process
   * checks it (`verifyBackup`: this plugin's id, `quick_check`, the schema check, the size against the quota), and only then is `restore.tmp` renamed over `main.sqlite` (the old
   * file and its `-wal` are set aside first and put back when the swap fails; the old file was closed with its log truncated). Any failure before the rename removes `restore.tmp` and leaves the database as it was.
   * `after` runs with the new file open, still holding the plugin (the drop of the rows the plugin may not see); an error from it carries `swapped: true`. The caller
   * (OwnerDeletes.restore) owns the record. A missing database is `not_found`.
   */
  restoreFile(pluginId: string, quotaMB: number, src: string, after?: (ops: StoreOps) => Promise<void>): Promise<void> {
    return this.exclusive(this.plugin(pluginId), async P => {
      await this.close(P.id);
      this.recoverMain(P.id);
      const dir = this.deps.dbDir?.(P.id);
      if (dir === undefined || !fs.existsSync(path.join(dir, STORE_FILE))) throw coded('not_found', 'no database');
      const stage = path.join(dir, RESTORE_TMP);
      const clean = (): void => { for (const sfx of ['', '-wal', '-shm', '.vac', '.vac-journal']) fs.rmSync(`${stage}${sfx}`, { force: true }); };   // .vac: the check's vacuum copy
      clean();
      try {
        const st = fs.lstatSync(src);
        if (!st.isFile()) throw coded('unavailable', 'the backup is not a file');
        if (st.size > quotaMB * 1024 * 1024 * 2) throw coded('too_large', 'the backup is larger than the database may be');
        await fs.promises.copyFile(src, stage, fs.constants.COPYFILE_EXCL);
        await this.openedRun(P, quotaMB, ops => ops.verifyBackup());
      } catch (e) {
        clean();
        const r = (e as { reason?: unknown } | null)?.reason;
        throw r === 'full_quota' ? coded('too_large', 'the backup is larger than the database may be') : typeof r === 'string' ? throwable(reasonToError(r)) : (e as { code?: unknown }).code === undefined || (e as { code?: unknown }).code === 'ENOENT' ? coded('unavailable', 'the backup could not be read') : e;
      }
      // main.sqlite never goes missing: the old file and its log are linked (else copied) to restore.old*, the log goes, and the stage is renamed over main.sqlite in one step. A failed rename leaves
      // main.sqlite as it was and the log is put back; restore.old* are dropped only once the new file stands. A crash at any point leaves main.sqlite (or, from older builds, restore.old for `recoverMain`).
      const rename = this.deps.rename ?? renameWithRetryAsync;
      const old = (sfx: string): string => path.join(dir, `${RESTORE_OLD}${sfx}`), main = (sfx: string): string => path.join(dir, `${STORE_FILE}${sfx}`);
      const dropOld = (): void => { for (const sfx of ['', '-wal', '-shm']) fs.rmSync(old(sfx), { force: true }); };
      const keepAside = (from: string, to: string): void => { try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to); } };
      try {
        dropOld();
        const aside: string[] = [];
        for (const sfx of ['', '-wal']) {
          if (!fs.existsSync(main(sfx))) continue;
          keepAside(main(sfx), old(sfx));
          aside.push(sfx);
        }
        try {
          fs.rmSync(main('-wal'), { force: true });   // a log of the old file must not meet the new one
          fs.rmSync(main('-shm'), { force: true });   // an index of the old log: derived, safe to lose
          await rename(stage, main(''));
        } catch (e) {
          if (aside.includes('-wal')) { try { fs.rmSync(main('-wal'), { force: true }); fs.copyFileSync(old('-wal'), main('-wal')); } catch { /* restore.old-wal stays for the next try */ } }
          throw e;
        }
      } catch {
        clean();
        // restore.old* stay when the log could not be put back; otherwise they are only copies of the files that stand
        if (!fs.existsSync(main('-wal')) === !fs.existsSync(old('-wal'))) dropOld();
        throw coded('unavailable', 'the database files are in use; try again');
      }
      try { dropOld(); } catch { /* the aside copy goes with the next delete of the files */ }
      P.checked = false; P.quarantinedAt = null; P.noticed = false;   // the next open checks the restored file like a first open
      if (after) {   // still held: no call reaches the restored file before the rows the plugin may not see are gone
        try { await this.openedRun(P, quotaMB, after); P.held = false; } catch (e) { P.held = true; throw Object.assign(e instanceof Error ? e : coded('unavailable', 'the restore did not finish'), { swapped: true }); }
      }
    });
  }

  /**
   * A restore that died (or an older build) between setting main.sqlite aside and renaming the stage in leaves `restore.old` and no `main.sqlite`. The old file is put back before anything
   * opens, looks for or replaces the database: an empty database must never start in its place.
   */
  private recoverMain(pluginId: string): void {
    const dir = this.deps.dbDir?.(pluginId);
    if (dir === undefined) return;
    try {
      if (fs.existsSync(path.join(dir, STORE_FILE)) || !fs.existsSync(path.join(dir, RESTORE_OLD))) return;
      for (const sfx of ['', '-wal']) if (fs.existsSync(path.join(dir, `${RESTORE_OLD}${sfx}`))) fs.renameSync(path.join(dir, `${RESTORE_OLD}${sfx}`), path.join(dir, `${STORE_FILE}${sfx}`));
      fs.rmSync(path.join(dir, `${RESTORE_OLD}-shm`), { force: true });
      this.deps.log('STORE_RESTORE_RECOVERED');
    } catch { /* the aside file stays; the next open tries again */ }
  }

  /** Lifts the hold a failed restore drop put on the plugin (OwnerDeletes: the record is cleared). */
  release(pluginId: string): void { const P = this.plugins.get(pluginId); if (P) P.held = false; }

  /** Runs `fn` with the plugin held: `deleting` is raised before anything awaits, so no call and no restart slips in between the close and the delete. */
  private exclusive<T>(P: Plugin, fn: (P: Plugin) => Promise<T>): Promise<T> {
    const prev = P.lock;
    let release!: () => void;
    P.lock = new Promise<void>(r => { release = r; });
    P.deleting++;
    this.clear(P, 'restartTimer');
    return (async () => {
      try { await prev; return await fn(P); } finally { P.deleting--; release(); if (P.deleting === 0) this.pump(P); }
    })();
  }

  private opsOf(P: Plugin): StoreOps {
    return {
      ownerDelete: ids => this.hostCall(P, { op: 'ownerDelete', characterIds: ids }),
      ownerKeep: keep => this.hostCall(P, { op: 'ownerKeep', characterIds: keep }),
      ownedWipe: () => this.hostCall(P, { op: 'ownedWipe' }),
      wipeAll: () => this.hostCall(P, { op: 'wipeAll' }),
      sweep: allowed => allowed.length === 0 ? this.hostCall(P, { op: 'ownedWipe' }) : this.hostCall(P, { op: 'ownerKeep', characterIds: allowed }),   // every owner not in `allowed` goes; an empty list is the wipe of all owned rows (local rows stay)
      backup: () => this.hostCall(P, { op: 'backup' }),
      verifyBackup: () => this.hostCall(P, { op: 'verifyBackup' }),
      removeQuarantined: () => this.hostCall(P, { op: 'removeQuarantined' }),
    };
  }

  private hostCall(P: Plugin, m: { op: string } & Record<string, unknown>): Promise<void> {
    const run = (): Promise<void> => new Promise<void>((resolve, reject) => {
      if (!P.child || !P.ready || P.leaving) { reject(throwable(reasonToError('stopped'))); return; }
      const n = ++this.seq, ms = STORE_CALL_MS.migrate;
      const op = { n, resolve, reject, timer: undefined as unknown };
      op.timer = this.deps.timers.setTimeout(() => { if (P.hostOp === op) { P.hostOp = undefined; this.deps.log('STORE_TIMEOUT hostop'); reject(throwable(fixed('timeout', `the delete ran longer than ${Math.round(ms / 1000)} s`))); this.kill(P); } }, ms);
      P.hostOp = op;
      if (!this.post(P, { ...m, n })) this.endHostOp(P, 'stopped');
    });
    const next = (P.hostChain ?? Promise.resolve()).then(run, run);
    P.hostChain = next.then(() => undefined, () => undefined);
    return next;
  }

  private endHostOp(P: Plugin, reason?: string, detail?: string): void {
    const op = P.hostOp;
    if (!op) return;
    P.hostOp = undefined;
    if (op.timer !== undefined) this.deps.timers.clearTimeout(op.timer);
    if (reason === undefined) op.resolve(); else op.reject(reasoned(reason, detail));
  }

  // ---- internals ---------------------------------------------------------------------------------------------------

  private plugin(id: string): Plugin {
    let P = this.plugins.get(id);
    if (!P) {
      P = { id, opening: false, ready: false, leaving: false, expected: false, queue: [], waitingBytes: 0, pages: new Set(), quotaMB: 1, sentQuotaMB: 0, lastActive: this.deps.now(),
        exits: [], gaveUp: false, noticed: false, quarantinedAt: null, checked: false, openBlockedUntil: 0, exitWaiters: [], deleting: 0, held: false, lock: Promise.resolve() };
      this.plugins.set(id, P);
    }
    return P;
  }

  private clear(P: Plugin, k: TimerKey): void {
    if (P[k] !== undefined) { this.deps.timers.clearTimeout(P[k]); P[k] = undefined; }
  }

  private post(P: Plugin, m: object, transfer?: unknown[]): boolean {
    const c = P.child;
    if (!c) return false;
    try { if (transfer) c.postMessage(m, transfer); else c.postMessage(m); return true; } catch { return false; }
  }

  private failWaiting(P: Plugin, reason: string): void {
    const q = P.queue;
    P.queue = []; P.waitingBytes = 0;
    for (const e of q) e.reject(throwable(reasonToError(reason)));
  }

  /** Starts the next thing: a process when calls wait and none is up, or the next call when the process is ready and free. */
  private pump(P: Plugin): void {
    if (this.stopped || P.leaving || P.deleting > 0) return;
    if (!P.child) {
      if (P.queue.length === 0 || P.restartTimer !== undefined || P.gaveUp) return;
      if (P.openBlockedUntil > this.deps.now()) { this.failWaiting(P, 'open_failed'); return; }
      this.start(P, P.queue[0]!.c.quotaMB);
      return;
    }
    if (!P.ready || P.inflight || P.queue.length === 0) return;
    const e = P.queue.shift()!;
    P.waitingBytes -= e.c.bytes;
    if (e.c.quotaMB !== P.sentQuotaMB) { P.sentQuotaMB = e.c.quotaMB; this.post(P, { op: 'quota', quotaPages: e.c.quotaMB * 256 }); }
    if (!P.pages.has(e.c.page)) {
      const ports = this.deps.makePorts(e.c.page);
      if (!this.post(P, { op: 'page', page: e.c.page }, [ports.forProc])) { e.reject(throwable(reasonToError('stopped'))); this.pump(P); return; }
      P.pages.add(e.c.page);
      this.deps.sendToPage(e.c.page, ports.forPreload);
    }
    P.inflight = e;
    const ms = STORE_CALL_MS[e.c.kind];
    P.callTimer = this.deps.timers.setTimeout(() => this.timedOut(P, e, ms), ms);
    if (!this.post(P, { op: 'call', n: e.n, page: e.c.page, id: e.c.id, kind: e.c.kind, p: e.c.p })) this.finish(P, e, throwable(reasonToError('stopped')));
  }

  private start(P: Plugin, quotaMB: number): void {
    this.recoverMain(P.id);
    let c: StoreChild;
    try { c = this.deps.spawn(P.id) as StoreChild; } catch (err) {
      this.deps.log(`STORE_SPAWN_FAILED ${String((err as { code?: unknown })?.code ?? 'error')}`);
      P.openBlockedUntil = this.deps.now() + STORE_OPEN_RETRY_MS;
      this.failWaiting(P, 'open_failed');
      return;
    }
    P.child = c; P.opening = true; P.ready = false; P.leaving = false; P.expected = false; P.pages = new Set();
    c.on('message', m => { if (P.child === c) this.receive(P, m); });
    c.on('exit', code => { if (P.child === c) this.exited(P, code); });
    // Recorded before `open` is sent: a check that outlives the open cap is not repeated by the respawn.
    const first = !P.checked;
    P.checked = true;
    P.quotaMB = P.sentQuotaMB = quotaMB;
    this.post(P, { op: 'open', file: STORE_FILE, pluginId: P.id, quotaPages: quotaMB * 256, firstInSession: first, quarantinedAt: P.quarantinedAt, mainPid: process.pid });
    P.openTimer = this.deps.timers.setTimeout(() => { P.openTimer = undefined; if (P.child === c && P.opening) { this.deps.log('STORE_OPEN_TIMEOUT'); this.kill(P); } }, STORE_OPEN_MS);
  }

  private receive(P: Plugin, m: unknown): void {
    if (!m || typeof m !== 'object') return;
    const msg = m as Record<string, unknown>;
    switch (msg.op) {
      case 'opened':
        if (!P.opening) return;
        P.opening = false; P.ready = true; this.clear(P, 'openTimer');
        P.lastActive = this.deps.now();
        if (P.openWait) { const w = P.openWait; P.openWait = undefined; w.resolve(); }
        this.pump(P);
        return;
      case 'openFailed': {
        if (!P.opening) return;
        P.opening = false; this.clear(P, 'openTimer');
        const why = typeof msg.reason === 'string' ? msg.reason.slice(0, 32) : 'open_failed';
        this.deps.log(`STORE_OPEN_FAILED ${why}`);
        P.openBlockedUntil = this.deps.now() + STORE_OPEN_RETRY_MS;
        this.failWaiting(P, why);
        if (P.openWait) { const w = P.openWait; P.openWait = undefined; w.reject(reasoned(why)); }
        this.kill(P);
        return;
      }
      case 'done': case 'error': {
        if (P.hostOp && msg.n === P.hostOp.n) { this.endHostOp(P, msg.op === 'done' ? undefined : typeof msg.reason === 'string' ? msg.reason : 'internal', typeof msg.detail === 'string' ? msg.detail : undefined); return; }
        const e = P.inflight;
        if (!e || typeof msg.n !== 'number' || msg.n !== e.n) return; // main does not wait for this n
        if (msg.op === 'done') this.finish(P, e);
        else this.finish(P, e, throwable(reasonToError(typeof msg.reason === 'string' ? msg.reason : 'internal', typeof msg.detail === 'string' ? msg.detail : undefined)));
        return;
      }
      case 'quarantined': {
        const at = typeof msg.at === 'number' && Number.isSafeInteger(msg.at) && msg.at >= 0 ? msg.at : this.deps.now();
        const cause = typeof msg.cause === 'string' && QUARANTINE_CAUSES.has(msg.cause) ? msg.cause : 'unknown';   // a code from the closed set, never text read from the file
        P.quarantinedAt = at;   // sent with every later `open`: the once-per-session limit outlives the process
        this.deps.log(`STORE_QUARANTINED ${cause}`); // the cause code only, no path
        for (const fn of this.quarantineFns) { try { fn(P.id, at, cause); } catch { /* a listener never breaks the host */ } }
        if (!P.noticed) {   // also inside a host delete or sweep: a database replaced under the user is always announced
          P.noticed = true; try { this.deps.notice(P.id, 'damaged'); } catch { /* the notice is best effort */ } }
        return;
      }
      default: return; // `closed` and anything else: the exit says the rest
    }
  }

  private finish(P: Plugin, e: Entry, err?: Error): void {
    if (P.inflight !== e) return;
    P.inflight = undefined;
    this.clear(P, 'callTimer');
    P.lastActive = this.deps.now();
    if (err) e.reject(err); else e.resolve();
    this.pump(P);
  }

  private timedOut(P: Plugin, e: Entry, ms: number): void {
    P.callTimer = undefined;
    if (P.inflight !== e) return;
    this.deps.log(`STORE_TIMEOUT ${e.c.kind}`);
    P.inflight = undefined;
    e.reject(throwable(fixed('timeout', `the statement ran longer than ${Math.round(ms / 1000)} s`)));
    this.kill(P); // an open write or migrate is rolled back by the WAL at the next open; waiting calls get a new process once this one is gone
  }

  /** Kills the process on purpose (a time cap, a failed open): its exit is not a crash. */
  private kill(P: Plugin): void {
    const c = P.child;
    if (!c) return;
    P.expected = true; P.leaving = true;
    this.clear(P, 'openTimer'); this.clear(P, 'killTimer');
    try { c.kill(); } catch { /* already gone */ }
  }

  /** The graceful close: `close` is sent, the process ends its call and runs its maintenance; `killMs` is the cap. Resolves on exit. */
  private leave(P: Plugin, killMs: number): Promise<void> {
    const c = P.child;
    if (!c) return Promise.resolve();
    const done = new Promise<void>(r => P.exitWaiters.push(r));
    if (!P.leaving) {
      P.leaving = true; P.expected = true;
      this.post(P, { op: 'close' });
      P.killTimer = this.deps.timers.setTimeout(() => { P.killTimer = undefined; if (P.child === c) { try { c.kill(); } catch { /* already gone */ } } }, killMs);
    }
    return done;
  }

  private exited(P: Plugin, code: number | null): void {
    const expected = P.expected;
    P.child = undefined; P.opening = false; P.ready = false; P.leaving = false; P.expected = false; P.pages = new Set();
    this.clear(P, 'callTimer'); this.clear(P, 'openTimer'); this.clear(P, 'killTimer');
    const e = P.inflight;
    P.inflight = undefined;
    if (e) e.reject(throwable(reasonToError('stopped')));
    this.endHostOp(P, 'stopped');
    if (P.openWait) { const w = P.openWait; P.openWait = undefined; w.reject(reasoned('stopped')); }
    const waiters = P.exitWaiters;
    P.exitWaiters = [];
    for (const w of waiters) w();
    if (this.stopped) { this.failWaiting(P, 'stopped'); return; }
    if (expected) { this.pump(P); return; } // a kill or a close: waiting calls get a new process now
    this.deps.log(`STORE_PROC_EXIT ${String(code)}`);
    if (P.deleting > 0) return; // a delete holds the plugin: a crash inside it is the delete's failure, not a reason to respawn
    const now = this.deps.now();
    P.exits = [...P.exits.filter(t => now - t < STORE_GIVE_UP.windowMs), now];
    if (P.exits.length >= STORE_GIVE_UP.exits) {
      P.gaveUp = true;
      this.deps.log('STORE_PROC_GAVE_UP'); // code only
      this.failWaiting(P, 'gave_up');
      return;
    }
    const delay = STORE_RESTART_MS[Math.min(P.exits.length - 1, STORE_RESTART_MS.length - 1)] ?? 30_000;
    P.restartTimer = this.deps.timers.setTimeout(() => {
      P.restartTimer = undefined;
      if (this.stopped || P.gaveUp || P.child || P.deleting > 0) return;
      this.start(P, P.quotaMB);
    }, delay);
  }
}

/** Removes the database files of one directory (checked by the caller, never created here). A link is unlinked, never followed; a directory under a database name is refused. */
function removeDbFiles(dir: string): void {
  const names = [STORE_FILE, `${STORE_FILE}-wal`, `${STORE_FILE}-shm`, BACKUP_TMP, RESTORE_TMP, `${RESTORE_TMP}-wal`, `${RESTORE_TMP}-shm`, `${RESTORE_TMP}.vac`, `${RESTORE_TMP}.vac-journal`, RESTORE_OLD, `${RESTORE_OLD}-wal`, `${RESTORE_OLD}-shm`];
  let entries: string[];
  try { entries = fs.readdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw coded('unavailable', 'the database files could not be listed'); }
  for (const f of entries) {
    if (!names.includes(f) && !f.startsWith(`${STORE_FILE}.corrupt-`)) continue;
    const p = path.join(dir, f);
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) fs.unlinkSync(p);
      else if (st.isFile()) fs.rmSync(p, { force: true, maxRetries: 3, retryDelay: 100 });
      else throw coded('not_permitted', 'a database path is not a file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      if (IN_USE.has((e as NodeJS.ErrnoException).code ?? '')) throw coded('unavailable', 'the database files are in use; try again');
      if ((e as { code?: unknown }).code === 'not_permitted') throw e;
      throw coded('unavailable', 'the database files could not be removed');
    }
  }
  try { fs.rmdirSync(dir); } catch { /* other files in it, or already gone */ }
}
