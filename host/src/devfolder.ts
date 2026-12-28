// One plugin loaded from a folder the user picked (Settings > Plugins > Developer), behind one setting that is off by default.
// Pure Node (no Electron): the picker, the watcher and the log are injected (main.ts: the folder dialog, watchDir, the console).
// The folder plugin is a trust boundary: it is added with `addPluginDir(dir, { folder: true })`, so it gets the checks of an installed
// plugin (strict: no hard-linked files; the `skip` and `admit` hooks) and never takes an id that is registered already (built-in,
// installed or fixture): that entry is never touched, and only the entry this folder registered is ever reloaded or removed.
// Grants, prompts and the egress proxy are the registry's, as for any plugin. Grants are kept by plugin id, so a folder whose plugin the
// user has not allowed yet (another folder or id, or the setting switched off and on since) is asked as an install (`startAdded`'s `fresh`): it
// never runs on the grant an earlier folder of the same id was given. Nothing loads before `start()` (after the registry's first scan).
// The folder path goes to the page only: a log line carries a code, never a path or an id.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { readJsonDetailed, writeFileAtomic, type ReadIO } from './atomicfile';
import { coded } from './errors';
import type { PluginRegistry } from './loader';
import type { OwnerDeletes } from './ownerdelete';
import type { DevFolderView } from '../shared/hostui';

export type DevProblem = 'id_taken' | 'not_loadable' | 'not_a_folder';
/** The folder and the plugin id the user allowed (a grant is kept by id: the same folder naming another id is not allowed). */
export type DevAllowed = { folder: string; id: string };
type DevSetting = { on: boolean; folder: string | null; allowed: DevAllowed | null };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPath = (v: unknown): boolean => v === null || (typeof v === 'string' && v.length > 0);
const isAllowed = (v: unknown): v is DevAllowed => isObj(v) && typeof v.folder === 'string' && v.folder.length > 0 && typeof v.id === 'string' && v.id.length > 0;
// `allowed` is not checked here: any other value (an old string, a damaged entry) reads as not allowed, and the setting and folder stay.
const accept = (v: unknown): boolean => isObj(v) && typeof v.on === 'boolean' && isPath(v.folder);
// A code is logged only when it looks like one: an error text could carry a path.
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(c) ? c : 'error'; };
const isFolder = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
// The folder's identity: a folder deleted and made again (rm -rf && cp -r) is another one, and a watch of the old one hears nothing.
const identity = (p: string): string | null => { try { const st = fs.statSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; } catch { return null; } };
const noop = (): void => {};
const asFp = (fp: DevFingerprint | 'fail_open' | null): DevFingerprint | null => (typeof fp === 'object' ? fp : null);
const notStarted = (): Error => coded('unavailable', 'the plugins are not scanned yet');

/** The bound of a fingerprint: past it the watcher fails open (every event reloads, as with no comparison at all). */
export const DEV_FP_MAX_ENTRIES = 4000;
export const DEV_FP_MAX_BYTES = 32 * 1024 * 1024;
/**
 * `stat`: one sorted line per entry (relpath, size, mtime, ctime, inode: an editor that saves by rename with the same size and mtime still
 * differs); `hash`: sha256 over length-prefixed relpaths and bytes, null when it was not taken.
 */
export type DevFingerprint = { stat: string; hash: string | null };

/**
 * The folder's content as the watcher compares it. It walks with lstat (no symlink is followed; `.git` is skipped) and reads
 * no file unless the stat lines differ from `prevStat` (or none is given): then it hashes every file. Null: the folder is missing.
 * `fail_open`: over DEV_FP_MAX_ENTRIES entries or DEV_FP_MAX_BYTES (summed from stat, before any read), or the walk failed midway.
 * Times and the inode are read as bigints: a 64-bit file id or a nanosecond time is not rounded into another file's line.
 */
export function fingerprint(folder: string, prevStat?: string | null): DevFingerprint | 'fail_open' | null {
  try { if (!fs.statSync(folder).isDirectory()) return null; } catch { return null; }
  const lines: string[] = [], files: string[] = [], other: string[] = [];
  let entries = 0, bytes = 0;
  try {
    const stack = [''];
    while (stack.length > 0) {
      const dir = stack.pop()!;
      for (const name of fs.readdirSync(path.join(folder, dir))) {
        if (name === '.git') continue;
        if (++entries > DEV_FP_MAX_ENTRIES) return 'fail_open';
        const rel = dir === '' ? name : `${dir}/${name}`;
        const st = fs.lstatSync(path.join(folder, rel), { bigint: true });
        const key = JSON.stringify(rel);
        if (st.isFile()) {
          bytes += Number(st.size);
          if (bytes > DEV_FP_MAX_BYTES) return 'fail_open';
          lines.push(`${key}:${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}`);
          files.push(rel);
        } else {
          const line = st.isDirectory() ? `${key}:dir` : st.isSymbolicLink() ? `${key}:link:${JSON.stringify(fs.readlinkSync(path.join(folder, rel)))}` : `${key}:other`;
          lines.push(line);
          other.push(line);
          if (st.isDirectory()) stack.push(rel);
        }
      }
    }
    const stat = lines.sort().join('\n');
    if (prevStat !== undefined && prevStat !== null && stat === prevStat) return { stat, hash: null };
    const h = createHash('sha256');
    for (const line of other.sort()) h.update(`${line}\n`);
    for (const rel of files.sort()) {
      const data = fs.readFileSync(path.join(folder, rel));
      h.update(`${JSON.stringify(rel)}:${data.length}\n`);
      h.update(data);
    }
    return { stat, hash: h.digest('hex') };
  } catch { return 'fail_open'; }
}

/**
 * `<userData>/dev-folder.json`: `{on, folder, allowed}`. `allowed` is the folder and the plugin id the user allowed while the setting stayed
 * on (null: none; cleared when the setting goes off or another folder is chosen). A missing, unreadable or invalid file reads as off with no
 * folder (a damaged one is moved aside by readJsonDetailed). A set writes the whole file atomically and changes the value in memory only
 * once the write succeeded.
 */
export class DevFolderStore {
  private value: DevSetting = { on: false, folder: null, allowed: null };
  /** The file was locked (Windows) at the last read: `value` is "off", not the user's setting, and a write would replace it. */
  private unread = false;

  constructor(private readonly file: string, private readonly io?: ReadIO) { this.load(); }

  private load(): void {
    const r = readJsonDetailed(this.file, accept, this.io);
    this.unread = r.status === 'busy';
    if (r.status === 'ok') {
      const v = r.value as Record<string, unknown>;
      this.value = { on: v.on === true, folder: typeof v.folder === 'string' ? v.folder : null, allowed: isAllowed(v.allowed) ? { folder: v.allowed.folder, id: v.allowed.id } : null };
    }
  }

  get(): { on: boolean; folder: string | null; allowed: DevAllowed | null } { return { ...this.value, allowed: this.value.allowed && { ...this.value.allowed } }; }

  /** A locked file (still locked at this set) is `unavailable`: writing would replace the user's folder and its allowance with a guess. */
  set(p: { on?: boolean; folder?: string | null; allowed?: DevAllowed | null }): void {
    if (this.unread) {
      this.load();
      if (this.unread) throw coded('unavailable', 'the developer folder setting cannot be read yet');
    }
    const pick = <K extends keyof DevSetting>(k: K): DevSetting[K] => (p[k] === undefined ? this.value[k] : p[k] as DevSetting[K]);
    const next: DevSetting = { on: pick('on'), folder: pick('folder'), allowed: pick('allowed') };
    writeFileAtomic(this.file, JSON.stringify(next, null, 2) + '\n');
    this.value = next;
  }
}

export type DevLoaderDeps = {
  store: DevFolderStore;
  registry: Pick<PluginRegistry, 'addPluginDir' | 'startAdded' | 'reload' | 'remove' | 'manifestOf' | 'dirOf' | 'state'>;
  /** A folder plugin asked as an install (a fresh id, or a folder not allowed yet) first deletes the leftover database of an earlier copy of the id; a reload of the same folder keeps it. Absent: nothing is deleted. */
  ownerDeletes?: Pick<OwnerDeletes, 'freshInstall'>;
  /** The folder picker: the chosen path, or null when it was closed. */
  pick: () => Promise<string | null>;
  /** Watches the folder (recursively); returns the stop function. */
  watch: (dir: string, onChange: () => void) => () => void;
  /** One log line: a code, never a path. */
  log: (code: string) => void;
  /** The quiet time after the last change in the folder before it is read again (default 300 ms). */
  debounceMs?: number;
  /** The content check (default `fingerprint`); a seam for the tests. */
  fingerprint?: typeof fingerprint;
  /** The clock and timers of the watcher (default: the monotonic performance.now and the global timers); a seam for the tests. */
  timers?: DevTimers;
};

export type DevTimers = { now: () => number; setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (h: unknown) => void };
// Monotonic: a wall clock stepped back would put the end of a quiet window hours ahead and defer every event until then.
const realTimers: DevTimers = { now: () => performance.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: h => clearTimeout(h as ReturnType<typeof setTimeout>) };
/** The trailing check's backoff after dropped events, and the least gap between two watcher reloads of an over-bound folder. */
export const DEV_BACKOFF_MIN_MS = 2000;
export const DEV_BACKOFF_MAX_MS = 30_000;
type Fire = 'later' | 'deferred' | 'trail' | 'fail';
/** What an event inside a quiet window does: deferred to one check at its end, dropped (arming one trailing check), or ignored. */
type Quiet = 'defer' | 'drop' | 'ignore';

/**
 * Loads the chosen folder while the setting is on, reads it again after a change in it (debounced) or on Reload, and unloads it when the
 * setting goes off or another folder is chosen. Every step runs one after the other; each one ends with the listeners told. Until `start()`
 * every call but `view` is `unavailable`: before the first scan a folder could take the id of a built-in plugin and run on its grant.
 */
export class DevPluginLoader {
  private id: string | null = null;    // the plugin this folder registered
  private dir: string | null = null;   // its directory as the registry holds it: the entry is ours only while dirOf answers it
  private problem: DevProblem | null = null;
  private unwatch: (() => void) | null = null;
  private watched: string | null = null; // the identity of the watched folder
  private watchGen = 0;                // an event of a stopped watch is dropped
  private timer: unknown = null;       // the debounce (`later`) or the check deferred to the end of a quiet window
  private trail: unknown = null;       // the trailing check after events dropped in a quiet window
  private failTimer: unknown = null;   // the next allowed watcher reload of an over-bound folder
  private tail: Promise<unknown> = Promise.resolve();
  private started = false;
  private picking = false;
  private halted = false;              // stop(): no watch is made again until the next call of the user
  private epoch = 0;                   // a watcher check queued before stop() or an unload is dropped
  private fns: (() => void)[] = [];
  private readonly debounceMs: number;
  private readonly t: DevTimers;
  private sig: DevFingerprint | null = null;   // what the registered plugin was read from (null: unknown or over the bound)
  private tried: DevFingerprint | null = null; // what a load that failed was read from: the same stat lines are not tried again
  private quietUntil = 0;              // after a read, events until then are probably its echoes (see onEvent)
  private quietMode: Quiet = 'defer';  // see onEvent
  private backoff = DEV_BACKOFF_MIN_MS; // the trailing check's delay: doubles while it finds nothing, back to the least on a change or Reload
  private failGap = DEV_BACKOFF_MIN_MS; // over the bound: the least gap between two watcher reloads, doubling to the cap
  private lastRead = 0;                // when the folder was last read (a load or a reload)
  private nChecks = 0;                 // fingerprints taken (load, reread and the watcher's check)
  private nRereads = 0;                // reads of the folder (a reload or a load again)

  constructor(private readonly d: DevLoaderDeps) { this.debounceMs = d.debounceMs ?? 300; this.t = d.timers ?? realTimers; }

  /** Counters for a soak (no log line): fingerprints taken and folder reads (reload or load) since the loader was made. */
  counts(): { checks: number; rereads: number } { return { checks: this.nChecks, rereads: this.nRereads }; }

  /** Loads the folder when the setting is on. Call it after the registry's first scan, so every other plugin holds its id already. Once. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.queue(async () => {
      this.halted = false;
      const s = this.d.store.get();
      if (s.on && s.folder !== null) await this.load(s.folder);
    });
  }

  view(): DevFolderView {
    const s = this.d.store.get();
    const id = this.current();
    const m = id !== null ? this.d.registry.manifestOf(id) : undefined;
    return { on: s.on, folder: s.folder, plugin: id !== null && m ? { id, name: m.name, version: m.version } : null, problem: this.problem };
  }

  /** The switch. On loads the chosen folder (none chosen: nothing yet); off unloads its plugin and stops the watch. */
  setOn(on: boolean): Promise<DevFolderView> {
    if (!this.started) return Promise.reject(notStarted());
    return this.queue(async () => {
      const s = this.d.store.get();
      if (s.on === on) return; // nothing changes: a stopped loader stays stopped (`halted` is cleared only where a watch is made)
      this.halted = false;
      this.d.store.set(on ? { on } : { on, allowed: null }); // off: the next load is asked afresh
      if (!on) await this.unload();
      else if (s.folder !== null) await this.load(s.folder);
    });
  }

  /**
   * Opens the picker (one at a time: `busy`). A closed picker changes nothing; a path that is not a folder is `not_a_folder` and is not kept
   * (the plugin of the chosen folder stays). A folder replaces the chosen one: its plugin is unloaded, and the new one loads while the setting is on.
   */
  async pickFolder(): Promise<DevFolderView> {
    if (!this.started) throw notStarted();
    if (this.picking) throw Object.assign(new Error('the folder picker is open'), { code: 'busy' });
    this.picking = true;
    let p: string | null;
    try { p = await this.d.pick(); } finally { this.picking = false; }
    return this.queue(async () => {
      if (p === null) return;
      if (!isFolder(p)) { this.problem = 'not_a_folder'; this.d.log('DEV_FOLDER_NOT_A_FOLDER'); return; } // no watch: a stopped loader stays stopped
      this.halted = false;
      await this.unload();
      this.d.store.set({ folder: p, allowed: null }); // another folder: asked afresh
      if (this.d.store.get().on) await this.load(p);
    });
  }

  /** Reads the folder again now (Reload): the registered plugin is reloaded, one that did not load is added again. */
  reloadNow(): Promise<DevFolderView> {
    if (!this.started) return Promise.reject(notStarted());
    return this.queue(() => {
      this.halted = false;
      this.backoff = DEV_BACKOFF_MIN_MS; this.failGap = DEV_BACKOFF_MIN_MS;
      this.dropPending(); // this read covers every check owed so far: none follows it but the read's own echo
      return this.reread();
    });
  }

  /** True for the plugin this folder registered, while the registry still holds it from this folder. */
  isFolderPlugin(id: string): boolean { return id === this.current(); }

  onChange(fn: () => void): void { this.fns.push(fn); }

  /** Stops the watch and a pending or queued watcher check (the plugin stays registered); no watch is made again until the next call. */
  stop(): void { this.halted = true; this.stopWatch(); }

  // ---- internals ---------------------------------------------------------------------------------------------------

  // The id of the folder's entry while it is still the one this folder registered (an install of the same id may have replaced it).
  private current(): string | null {
    return this.id !== null && this.dir !== null && this.d.registry.dirOf(this.id) === this.dir ? this.id : null;
  }

  private queue(fn: () => Promise<void>): Promise<DevFolderView> {
    const p = this.tail.then(fn);
    this.tail = p.catch(noop);
    return p.finally(() => this.changed()).then(() => this.view());
  }

  private changed(): void {
    for (const fn of this.fns) try { fn(); } catch { /* a listener must not stop the loader */ }
  }

  // Called only while the folder has no registered plugin. The watch is made again: one that failed (the folder deleted and made again, or
  // closed on an error) hears nothing more.
  // `taken`: the watcher's fingerprint of this folder, taken before this read (absent: taken here).
  private async load(folder: string, taken?: ReturnType<typeof fingerprint>): Promise<void> {
    this.closeWatch();
    this.sig = null; this.tried = null;
    if (!isFolder(folder)) { this.problem = 'not_a_folder'; this.d.log('DEV_FOLDER_NOT_A_FOLDER'); return; }
    this.watchFolder(folder); // also while it does not load: a fix in the folder loads it
    const fp = taken !== undefined ? taken : this.check(folder); // before the read: a change during it differs from this and is read again
    let r: { ok: true; id: string } | { ok: false; code: string };
    try { r = this.d.registry.addPluginDir(folder, { folder: true }); } catch (e) { r = { ok: false, code: codeOf(e) }; }
    this.readDone();
    if (!r.ok) {
      this.problem = r.code === 'id_taken' ? 'id_taken' : 'not_loadable';
      this.tried = asFp(fp); // the watcher tries it again only when its stat lines change
      this.d.log(`DEV_PLUGIN_NOT_LOADED ${codeOf(r)}`);
      return;
    }
    this.id = r.id;
    this.dir = this.d.registry.dirOf(r.id) ?? null;
    this.sig = asFp(fp);
    this.problem = null;
    this.d.log('DEV_PLUGIN_LOADED');
    // Its consent is settled as for any added plugin (a prompt that waits holds back nothing else), and it starts per its activation events.
    // A folder whose plugin the user has not allowed (since the setting went on) is asked as an install: the id's grant is not its own.
    const id = r.id, a = this.d.store.get().allowed, fresh = !(a !== null && a.folder === folder && a.id === id);
    void (fresh && this.d.ownerDeletes ? this.d.ownerDeletes.freshInstall(id, false).catch(e => { this.d.log(`DEV_PLUGIN_FRESH_DELETE_FAILED ${codeOf(e)}`); }) : Promise.resolve())   // a failed delete stays owed: the start gate holds the plugin
      .then(() => this.d.registry.startAdded(id, { fresh })).then(() => this.allowedNow(id, folder), e => this.d.log(`DEV_PLUGIN_NOT_STARTED ${codeOf(e)}`));
  }

  // The folder's plugin settled with a grant (it is not disabled): it is the folder the grant was given for.
  private allowedNow(id: string, folder: string): void {
    const s = this.d.store.get();
    if (this.current() !== id || !s.on || s.folder !== folder || (s.allowed?.folder === folder && s.allowed.id === id) || this.d.registry.state(id) === 'disabled') return;
    try { this.d.store.set({ allowed: { folder, id } }); } catch (e) { this.d.log(`DEV_FOLDER_NOT_SAVED ${codeOf(e)}`); }
  }

  // The watcher's path. One fingerprint per check, taken before any read and handed to the read, so a change during the
  // read differs from it and is read again. A registered plugin is compared with what it was read from (`sig`): the stat lines first, and
  // only when they differ the hash (a touch or a copy made again refreshes the stat lines, so the next check reads no file). A folder
  // whose load failed is compared with what that load read (`tried`, stat lines only: a touch or a fixed hard link is tried again). An
  // unchanged folder is not read, but its watch is made again (a folder made again with the same content needs its new watch). A missing
  // folder, a changed one or an unknown fingerprint is read. Over the bound nothing can be compared: the watcher reloads at most once per
  // `failGap` after the last read (2 s doubling to 30 s; back to 2 s on Reload or once the folder is within the bound), and a later event
  // waits for that trailing check.
  private async rereadIfChanged(kind: Fire): Promise<void> {
    const s = this.d.store.get();
    if (!s.on || s.folder === null) return;
    if (kind !== 'trail') this.clearTrail(); // this check also covers the events the trailing check was owed
    const loaded = this.current() !== null;
    const known = loaded ? this.sig : this.tried;
    const fp = this.check(s.folder, known?.stat);
    if (known !== null && typeof fp === 'object' && fp !== null && (fp.stat === known.stat || (loaded && fp.hash !== null && fp.hash === known.hash))) {
      if (loaded) this.sig = { stat: fp.stat, hash: known.hash };
      this.watchFolder(s.folder);
      if (kind === 'trail') this.backoff = Math.min(this.backoff * 2, DEV_BACKOFF_MAX_MS);
      // After the walk, so its echoes fall in the window. Only the check that followed an outside event's check ('deferred') arms a
      // trailing check; the trailing (or over-bound) check's own echo is ignored, so an unchanged folder's chain ends there.
      this.quiet(kind === 'later' ? 'defer' : kind === 'deferred' ? 'drop' : 'ignore');
      return;
    }
    if (fp === 'fail_open') {
      // The accepted exception: over the bound there is nothing to compare, so on Windows (every read echoes) the folder is read again
      // once per gap forever, at most once per 30 s in steady state.
      const wait = this.lastRead + this.failGap - this.t.now();
      if (wait > 0) { if (this.failTimer === null) this.failTimer = this.t.setTimeout(() => this.fire('fail'), wait); return; }
      this.failGap = Math.min(this.failGap * 2, DEV_BACKOFF_MAX_MS);
    } else { this.failGap = DEV_BACKOFF_MIN_MS; this.backoff = DEV_BACKOFF_MIN_MS; }
    await this.reread(fp);
  }

  // The Reload button and a changed folder: always read. `taken`: the watcher's fingerprint, taken before this read (absent: taken here).
  private async reread(taken?: ReturnType<typeof fingerprint>): Promise<void> {
    const s = this.d.store.get();
    if (!s.on || s.folder === null) return;
    this.nRereads++;
    const id = this.current();
    if (id === null) { this.id = null; this.dir = null; await this.load(s.folder, taken); return; }
    const fp = taken !== undefined ? taken : this.check(s.folder);
    this.sig = null; this.tried = null;
    try {
      await this.d.registry.reload(id);
      this.sig = asFp(fp);
      this.problem = null;
      this.d.log('DEV_PLUGIN_RELOADED');
      this.watchFolder(s.folder); // the folder may have been made again: a watch of the old one hears nothing
      this.allowedNow(id, s.folder); // it started, so its grant was allowed
    } catch (e) {
      // A folder that no longer passes leaves nothing registered (the registry's reload); one that passed but did not start stays loaded.
      // Either way the content was read: the watcher reads it again only when it changes.
      if (this.current() === null) { this.id = null; this.dir = null; this.problem = 'not_loadable'; this.tried = asFp(fp); this.d.log(`DEV_PLUGIN_NOT_LOADED ${codeOf(e)}`); }
      else { this.problem = null; this.sig = asFp(fp); this.d.log(`DEV_PLUGIN_NOT_STARTED ${codeOf(e)}`); }
    } finally { this.readDone(); }
  }

  // Only the entry this folder registered is removed: an entry another source put in its place stays.
  private async unload(): Promise<void> {
    this.stopWatch();
    const id = this.current();
    this.id = null; this.dir = null; this.problem = null; this.sig = null; this.tried = null;
    if (id === null) return;
    try { await this.d.registry.remove(id); this.d.log('DEV_PLUGIN_UNLOADED'); }
    catch (e) { this.d.log(`DEV_PLUGIN_UNLOAD_FAILED ${codeOf(e)}`); }
  }

  // Watches the folder unless a watch of this same folder (its identity) is running, or the loader was stopped.
  private watchFolder(folder: string): void {
    if (this.halted) return;
    const now = identity(folder);
    if (this.unwatch && now !== null && now === this.watched) return;
    this.closeWatch();
    const gen = ++this.watchGen;
    this.watched = now;
    this.unwatch = this.d.watch(folder, () => { if (gen === this.watchGen) this.onEvent(); });
  }

  // Ends the watch; a check already due still runs.
  private closeWatch(): void {
    this.watchGen++;
    const stop = this.unwatch;
    this.unwatch = null;
    this.watched = null;
    try { stop?.(); } catch { /* already stopped */ }
  }

  // Ends the watch and every pending check; one already queued is dropped (the epoch).
  private stopWatch(): void {
    this.closeWatch();
    this.epoch++;
    if (this.timer !== null) { this.t.clearTimeout(this.timer); this.timer = null; }
    if (this.failTimer !== null) { this.t.clearTimeout(this.failTimer); this.failTimer = null; }
    this.clearTrail();
  }

  // Reload: every pending watcher timer is cleared and a check already queued is dropped (the epoch).
  private dropPending(): void {
    this.epoch++;
    if (this.timer !== null) { this.t.clearTimeout(this.timer); this.timer = null; }
    if (this.failTimer !== null) { this.t.clearTimeout(this.failTimer); this.failTimer = null; }
    this.clearTrail();
  }

  private clearTrail(): void { if (this.trail !== null) { this.t.clearTimeout(this.trail); this.trail = null; } }

  private check(folder: string, prevStat?: string): ReturnType<typeof fingerprint> {
    this.nChecks++;
    return (this.d.fingerprint ?? fingerprint)(folder, prevStat);
  }

  // A read of the folder (load or reload) ended: its echoes are deferred to one check.
  private readDone(): void { this.lastRead = this.t.now(); this.quiet('defer'); }

  private quiet(mode: Quiet): void { this.quietUntil = this.t.now() + this.debounceMs; this.quietMode = mode; }

  // On Windows fs.watch reports last-access changes, so our own reads (the walk's readdir, the hash, the registry's read) come back as
  // events, after the read (fs.watch delivers them asynchronously). Settling, per `debounceMs` window: after a read or the check of an
  // outside event ('defer') an event is deferred to one check at the window's end; after that deferred check ('drop') an event is dropped
  // and arms one trailing check `backoff` later (2 s, doubling to 30 s while it finds nothing; a change or Reload sets it back); after the
  // trailing check ('ignore') an event is ignored and arms nothing. So an unchanged folder settles after an outside event in at most three
  // stat-only walks (its check, the deferred one, one trailing one) and no file read, then takes no check until the next outside event.
  // A real change whose events were all dropped is read by the trailing check; one whose only events fall in the window after a trailing
  // check is lost until its next event or Reload (the accepted loss). Over the bound, events are ignored while a reload is due
  // (`failTimer`): it reads whatever changed since.
  private onEvent(): void {
    if (this.failTimer !== null) return;
    const wait = this.quietUntil - this.t.now();
    if (wait > 0) {
      if (this.quietMode === 'ignore') return;
      if (this.quietMode === 'drop') { if (this.trail === null) this.trail = this.t.setTimeout(() => this.fire('trail'), this.backoff); return; }
      if (this.timer === null) this.timer = this.t.setTimeout(() => this.fire('deferred'), wait);
      return;
    }
    this.later();
  }

  // A burst of changes (an editor's save, a build writing many files) is read once, `debounceMs` after the last one.
  private later(): void {
    if (this.timer !== null) this.t.clearTimeout(this.timer);
    this.timer = this.t.setTimeout(() => this.fire('later'), this.debounceMs);
  }

  private fire(kind: Fire): void {
    if (kind === 'trail') this.trail = null; else if (kind === 'fail') this.failTimer = null; else this.timer = null;
    const epoch = this.epoch;
    void this.queue(async () => { if (epoch === this.epoch && !this.halted) await this.rereadIfChanged(kind); }).catch(noop);
  }
}
