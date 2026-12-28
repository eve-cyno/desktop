// The app updater: checks the signed release manifest, downloads the file for this platform, verifies it and installs it at quit.
// No Electron: every effect goes through UpdaterDeps (wire.ts passes the real ones; selftest-updater.ts fakes the clock, the notices and
// the installer spawn, and runs the real fetch, download and fs against test/fake-release/server.mjs).
// Trust chain, in this order, every time (nothing here skips a step):
//  1. GET latest.json and latest.json.minisig (HTTPS, a byte cap and a time limit each; fetchBounded);
//  2. the minisign signature over the manifest bytes, with the release purpose keys only (`keys`: trustedKeys('release', ...));
//  3. the trusted comment `eve-cyno-desktop release stable <version>`, then the strict parser, then the comment against the parsed
//     channel and version: only now is any field used;
//  4. no downgrade, no rollback; 5. the file's size and SHA-256 from the verified manifest, checked on download, at reuse (read again
//     only when its size or mtime changed) and, in full, at quit.
// State lives in <state>/updates.json (<state> = UpdaterDeps.userData: the profile, or its test-updater/ for a test build; wire.ts): `check` and `auto` (the user's; default true), `seen` (the highest verified release), `staged`
// (the verified download waiting), `installing` (set right before an install) and `notified` (each notice once per version).
// `setCheck` is the "Check for updates" switch and its only writer (the plugin index checks and the plugin updates follow it
// too: `onCheck` tells market/wire.ts's UpdateCheckSwitch, which MarketClient and PluginUpdates read), `info()` what Settings > Updates shows
// beside the state, and `restartNow` the "Restart now" that main.ts follows with the app's quit (hostui/updates.ts).
// `downloadNow` is the page's "Download now" with "Update automatically" off. It runs one Check now in which the
// release it holds takes the automatic path (the same trust chain, rules, download, verification and staging; nothing here is a second
// verifier), and the file it stages installs at quit with auto off too.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { verifyMinisign, type MinisignKey } from '../minisign';
import type { downloadVerified, fetchBounded, FetchError } from '../fetchbounded';
import { readJsonDetailed, writeFileAtomic, type ReadIO } from '../atomicfile';
import { UPDATE_AVAILABLE, UPDATE_MANUAL, UPDATE_READY } from '../hostnotices';
import {
  CHECK_DELAY_MS, CHECK_EVERY_MS, CLEAN_START_MS, MAX_MANIFEST_BYTES, PLATFORM_KEYS, RELEASE_URL_PREFIX,
  cmpVersion, isReleased, isVersion, parseReleaseManifest, releaseComment,
  type PlatformKey, type ReleaseFile, type ReleaseManifest,
} from './manifest';
import {
  appImagePrevious, appImageStaged, installKind, installerName, installerVersion, runInstaller, sessionEnv, swapAppImage, updatesDir,
  type InstallKind, type SpawnLike, type UpdaterFs,
} from './apply';

export type UpdateError = 'offline' | 'unavailable' | 'verify_failed' | 'rollback' | 'bad_manifest' | 'too_large' | 'hash_mismatch' | 'disk' | 'unconfigured' | 'install_failed';
export type UpdateState =
  | { phase: 'idle' } | { phase: 'checking' } | { phase: 'current'; checkedAt: number }
  | { phase: 'available'; version: string; notes: string; checkedAt: number }
  | { phase: 'downloading'; version: string; received: number; total: number }
  | { phase: 'ready'; version: string }
  | { phase: 'manual'; version: string; reason: 'not_writable' | 'portable' | 'dev' | 'unsupported' }
  | { phase: 'error'; reason: UpdateError; checkedAt: number | null };
export type UpdaterDeps = {
  version: string; productName: string; platform: NodeJS.Platform; arch: string; env: NodeJS.ProcessEnv; execPath: string; userData: string;
  /** XDG_SESSION_TYPE as the session gave it (main.ts's `realSessionType`; undefined: none), for the relaunch's environment. */
  sessionType: string | undefined;
  keys: readonly MinisignKey[]; manifestUrl: string | null; allowLoopbackHttp: boolean;
  fetch: typeof fetchBounded; download: typeof downloadVerified; fs: UpdaterFs; spawn: SpawnLike;
  now: () => number; later: (fn: () => void, ms: number) => () => void; notice: (n: { title: string; body: string }) => void;
  /** Test seam for reading updates.json (a Windows lock). */
  readIO?: ReadIO;
};

export const MANIFEST_TIMEOUT_MS = 30_000;
export const DOWNLOAD_IDLE_MS = 60_000;
/** How often a config file that was locked (Windows) is read again, until it can be. */
export const CFG_RECHECK_MS = 5_000;
const PROGRESS_EVERY_MS = 250;

/** The fetch and download results as the updater names them. */
export function updateErrorOf(e: FetchError | 'size_mismatch' | 'hash_mismatch' | 'disk'): UpdateError {
  switch (e) {
    case 'offline': case 'timeout': case 'not_public': return 'offline'; // not_public: never asked by the updater (no publicOnly); a connection not made
    case 'http_status': return 'unavailable';
    case 'bad_url': return 'bad_manifest';
    case 'too_large': return 'too_large';
    case 'size_mismatch': case 'hash_mismatch': return 'hash_mismatch';
    case 'disk': return 'disk';
  }
}

/** One log line per phase change: the phase and a version or a reason, never a path, a URL or a number of bytes. */
export function updaterLogLine(s: UpdateState): string {
  switch (s.phase) {
    case 'available': case 'downloading': case 'ready': return `UPDATER ${s.phase} ${s.version}`;
    case 'manual': return `UPDATER manual ${s.version} ${s.reason}`;
    case 'error': return `UPDATER error ${s.reason}`;
    default: return `UPDATER ${s.phase}`;
  }
}
const log = (line: string): void => { console.log(line); };

/**
 * The Linux relaunch after "Restart now", run as `/bin/sh -c RELAUNCH_SH sh <pid> <target>`: it waits for process `<pid>`
 * (this app) to end, at most 10 s in 0.1 s steps, so the new instance never loses the single-instance lock to the old one, then `exec`s
 * the target. The target is the script's second argument, never part of its text, so no character of the path is ever read as shell.
 */
export const RELAUNCH_SH = 'i=0; while [ "$i" -lt 100 ] && kill -0 "$1" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done; exec "$2"';

/**
 * `seen`: the size and mtime of the file when its bytes last hashed to `sha256` (so a recheck does not read it again). `chosen`: staged
 * by "Download now" in this run, so it stays ready and installs at quit with "Update automatically" off (never set on a file of an earlier run).
 */
type Staged = { version: string; sha256: string; size: number; file: string; seen?: { size: number; mtimeMs: number }; chosen?: boolean };
type Seen = { version: string; released: string };
type Cfg = { check: boolean; auto: boolean; seen?: Seen; installing?: string; staged?: { version: string; sha256: string; size: number }; notified: { ready?: string; manual?: string } };
type Patch = { check?: boolean; auto?: boolean; seen?: Seen; installing?: string | null; staged?: { version: string; sha256: string; size: number } | null; notified?: { ready?: string; manual?: string } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const SHA = /^[0-9a-f]{64}$/;
const sha256 = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');

export class Updater {
  private st: UpdateState = { phase: 'idle' };
  private readonly listeners = new Set<(s: UpdateState) => void>();
  private readonly checkListeners = new Set<(on: boolean) => void>(); // onCheck: every setCheck, after the updater acted on it
  private readonly cancels = new Set<() => void>();
  private cycleP: Promise<UpdateState> | null = null;
  private cycleManual = false; // the check in flight is a Check now (true) or the schedule's (false)
  private cycleGen = 0; // the checkGen it started under
  private forcedP: Promise<UpdateState> | null = null; // the forced check that follows a scheduled one a Check now joined
  private checkGen = 0; // goes up when "Check for updates" goes off: a check started before changes nothing after its next await
  private checkMem: boolean | null = null; // the switch as set in this run (it holds even when updates.json could not be written)
  private tickCancel: (() => void) | null = null; // the next scheduled check
  private tickAt = 0; // when it is due (d.now() clock)
  private abort: AbortController | null = null; // the download in flight
  private fetchAbort: AbortController | null = null; // the manifest fetch in flight
  private inited = false;
  private started = false;
  private stopped = false;
  private sessionEnded = false;
  private relaunch = false;
  private ready: Staged | null = null; // the verified staged file (matches a manifest verified in this session)
  private candidate: Staged | null = null; // a staged file from an earlier run, used only once a fresh manifest names it
  private blocked: string | null = null; // install_failed: the version auto mode does not download again
  private lastAvailable: { version: string; notes: string; checkedAt: number } | null = null;
  private pressed: string | null = null; // the release "Download now" was pressed for, while its run lasts ("Update automatically" off clears it)
  private downloadP: Promise<UpdateState> | null = null; // that run: every press meanwhile shares it
  private readonly noticed = new Set<string>();
  private cynodUp: () => boolean = () => true;
  private progressAt = 0;
  private readonly kind: InstallKind;
  private readonly target: string | null; // $APPIMAGE (appimage kind only)
  private readonly file: string;

  constructor(private readonly d: UpdaterDeps) {
    const exists = (f: string): boolean => { try { d.fs.stat(f); return true; } catch { return false; } };
    this.kind = installKind(d.env, d.execPath, d.platform, exists, d.productName);
    this.target = this.kind === 'appimage' && d.env.APPIMAGE ? d.env.APPIMAGE : null;
    this.file = path.join(d.userData, 'updates.json');
  }

  state(): UpdateState { return { ...this.st }; }
  onChange(fn: (s: UpdateState) => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  auto(): boolean { return this.cfg().auto; }

  /**
   * The start-up work (local only), then the schedule: a check 60 s after start and every 6 h after the end of each check. `cynodUp`
   * says whether the sidecar runs: the clean start waits for 60 s with it up.
   */
  start(o: { cynodUp?: () => boolean } = {}): void {
    if (this.started || this.stopped) return;
    this.started = true;
    if (o.cynodUp) this.cynodUp = o.cynodUp;
    this.init();
    this.schedule(() => this.cleanStart(), CLEAN_START_MS);
    if (!this.configured()) return;
    if (!this.checkOn()) return; // checks off entirely, not even a scheduled one
    this.scheduleChecks(CHECK_DELAY_MS);
  }

  /** The quit: one more try to write the switches a locked file could not take (main.ts: onFlushAll). */
  flushWaiting(): void {
    if (this.waiting.check === undefined && this.waiting.auto === undefined) return;
    this.writeCfg({});
  }

  /** Cancels the schedule and aborts a running download (its `.part` goes with it). A ready update stays ready for the quit. */
  stop(): void {
    this.flushWaiting();
    this.stopped = true;
    for (const c of this.cancels) { try { c(); } catch { /* gone */ } }
    this.cancels.clear();
    this.abort?.abort();
    this.fetchAbort?.abort();
    if (this.st.phase === 'checking' || this.st.phase === 'downloading') this.set({ phase: 'idle' });
  }

  /**
   * One check now (and, in auto mode, the download). Concurrent calls share one run. A check also retries an install_failed version. One
   * that comes while a scheduled check runs waits for it and then runs one forced check (the scheduled one does not retry an
   * install_failed version, and it may have asked before the user did); every Check now meanwhile shares that one.
   */
  async checkNow(): Promise<UpdateState> {
    this.init();
    if (this.stopped || !this.configured() || !this.checkOn()) return this.state();
    if (this.cycleP && !this.cycleManual && this.cycleGen === this.checkGen) {
      const scheduled = this.cycleP;
      this.forcedP ??= scheduled.then(() => { this.forcedP = null; return this.checkNow(); });
      return this.forcedP;
    }
    return this.cycle(true);
  }

  /**
   * "Download now": the release `available` shows, with "Update automatically" off, through the automatic path. It
   * acts only in `available` with "Check for updates" on and no check running; anything else changes nothing and answers the state as it is.
   * It runs one Check now (`cycle(true)`: the whole trust chain and the rollback rule again, as a check does, and an install_failed version is retried as
   * Check now retries it) in which the release it was pressed for, `lastAvailable` (the updater's own, never a caller's), takes the path
   * `auto` takes: reuse of a verified staged file, else the download, verified (size, SHA-256) and staged by `download`. When the fresh
   * manifest names another release, that one is only shown (`available`), never downloaded. Every press meanwhile shares the run; a Check
   * now, the schedule or "Update automatically" switched on join it (`cycle`), so there is never a second download. "Update automatically"
   * switched off or "Check for updates" off end it as they end an automatic download. The file it stages is `chosen`: it stays ready, and
   * Restart now and the quit install it, with auto off.
   */
  async downloadNow(): Promise<UpdateState> {
    this.init();
    if (this.downloadP) return this.downloadP;
    const s = this.st, held = this.lastAvailable;
    if (this.stopped || this.cycleP || s.phase !== 'available' || !held || s.version !== held.version || !this.configured() || !this.checkOn()) return this.state();
    this.pressed = held.version;
    const p = this.cycle(true).finally(() => { if (this.downloadP === p) { this.downloadP = null; this.pressed = null; } });
    this.downloadP = p;
    return p;
  }

  /**
   * "Check for updates". Off: the schedule is cancelled and a check in flight ends at once (its manifest fetch and its
   * download are aborted: the sockets close and a `.part` goes); nothing is asked again until it is on, and a ready update stays ready for
   * the quit. On (from off): one check now, then the 6 h schedule. Kept in updates.json `check`. Every call then reaches the `onCheck`
   * listeners with `on` (the plugin index checks and the plugin updates follow this switch).
   */
  setCheck(on: boolean): void {
    const was = this.checkOn();
    this.checkMem = on;
    this.writeCfg({ check: on });
    if (!on) { // off always cancels: with the file locked `was` is unknown (it reads false), and the schedule or a check may still run
      this.checkGen++;
      this.tickCancel?.();
      this.tickCancel = null;
      this.fetchAbort?.abort();
      this.abort?.abort();
      if (this.st.phase === 'checking' || this.st.phase === 'downloading') this.set({ phase: 'idle' });
    } else if (on !== was && this.started && !this.stopped && this.configured()) this.scheduleChecks(0);
    for (const fn of [...this.checkListeners]) { try { fn(on); } catch { /* a listener must not break the updater */ } }
  }

  /** Hears every setCheck (its value, once the updater acted on it): market/wire.ts UpdateCheckSwitch.follow. */
  onCheck(fn: (on: boolean) => void): () => void { this.checkListeners.add(fn); return () => { this.checkListeners.delete(fn); }; }

  /** What Settings > Updates shows beside the state: this build, its install kind, the two switches and `latest` = `seen`. */
  info(): { version: string; kind: InstallKind; auto: boolean; check: boolean; latest: { version: string; released: string } | null; unread?: true } {
    const c = this.cfg();
    // `unread`: the file is locked and the user has not chosen in this run, so the switches below are not the user's (Settings must not say "off").
    const unread = this.cfgBusy && this.checkMem === null && this.waiting.check === undefined;
    return { version: this.d.version, kind: this.kind, auto: this.waiting.auto ?? c.auto, check: this.checkMem ?? c.check, latest: c.seen ? { version: c.seen.version, released: c.seen.released } : null, ...(unread ? { unread: true as const } : {}) };
  }

  /**
   * "Update automatically". On: with a release `available`, its download starts (a run in flight, a Download now's included, is joined:
   * never a second download). Off (from on): the download in flight ends and a ready file goes, a Download now's too; the release is
   * `available` again. Off when it already was off changes nothing (a Download now in flight or its ready file stays).
   */
  setAuto(on: boolean): void {
    const was = this.cfg().auto;
    this.writeCfg({ auto: on });
    if (on) { if (this.st.phase === 'available' && this.started && !this.stopped && this.checkOn()) void this.cycle(false); return; } // checks off: nothing is asked
    if (!was && !this.cfgBusy) return; // locked file: the switch is not known, so the download in flight ends too
    this.pressed = null; // a Download now whose run has not reached its download yet does not start it
    this.abort?.abort();
    if (this.ready) { this.drop(this.ready); this.ready = null; }
    if (this.lastAvailable && (this.st.phase === 'ready' || this.st.phase === 'downloading')) {
      this.set({ phase: 'available', ...this.lastAvailable });
      this.noticeOnce('available', this.lastAvailable.version);
    }
  }

  /** A Windows session end or a Linux shutdown: no install this time (a detached installer killed by logoff breaks the install). */
  sessionEnding(): void { this.sessionEnded = true; }

  /**
   * "Restart now": true when the install at the coming quit will run, and then that install also starts the new version
   * (Linux: RELAUNCH_SH; Windows: the installer's `--force-run`); the caller quits next (main.ts: the tray's quitApp). False, and nothing
   * is marked, when no update is ready (a kind that does not install itself never is), after a session end, with "Update automatically"
   * off (unless Download now staged the file: `chosen`), or when the staged file changed since it was verified: that file then goes and the
   * state says `hash_mismatch` (the quit would drop it).
   */
  async restartNow(): Promise<boolean> {
    const s = this.ready;
    if (this.st.phase !== 'ready' || !s) return false; // only `appimage` and `nsis` ever reach ready
    if (!(await this.stillVerified(s))) { // the size and mtime it was verified with: not read again unless they moved
      if (this.ready === s) { this.drop(s); this.ready = null; this.set({ phase: 'error', reason: 'hash_mismatch', checkedAt: this.d.now() }); }
      return false;
    }
    // After the check, which may have hashed for a while: what installOnQuit asks too, so true means the install will run.
    if (this.st.phase !== 'ready' || this.ready !== s || this.sessionEnded || !this.installs(s)) return false;
    this.relaunch = true;
    return true;
  }

  /**
   * Called in the quit path after the sidecar exited. Re-hashes the staged file, writes `installing`, then swaps the AppImage or starts the
   * installer. False when nothing was installed (nothing ready, auto off and the file not one Download now staged, a session end, a changed
   * file, a failed step). After "Restart now" on Linux, an install that does not happen (a changed file, the state file, a failed swap) still
   * starts the unchanged AppImage again, so the user gets the app back (a failed swap then shows install_failed); a session
   * end starts nothing.
   */
  installOnQuit(): boolean {
    const s = this.ready;
    if (this.st.phase !== 'ready' || !s) return false;
    if (this.sessionEnded) { log('UPDATER install_skipped session_end'); return false; }
    if (!this.installs(s)) { log('UPDATER install_skipped auto_off'); return false; }
    const back = (): false => { if (this.relaunch && this.kind === 'appimage' && this.target) this.relaunchAppImage(this.target); return false; };
    if (!this.rehash(s)) { this.drop(s); this.ready = null; log('UPDATER install_skipped changed'); return back(); }
    if (!this.writeCfg({ installing: s.version })) { log('UPDATER install_skipped state'); return back(); }
    if (this.kind === 'appimage' && this.target) {
      const r = swapAppImage(s.file, this.target, this.d.fs);
      if (!r.ok) { log(`UPDATER install_failed ${r.step} ${r.code}`); return back(); }
      this.writeCfg({ staged: null });
      if (this.relaunch) this.relaunchAppImage(this.target);
      log(`UPDATER installed ${s.version}`);
      return true;
    }
    if (this.kind === 'nsis') {
      const ok = runInstaller(s.file, this.d.spawn, { relaunch: this.relaunch });
      log(ok ? `UPDATER installer_started ${s.version}` : 'UPDATER install_failed spawn');
      return ok;
    }
    return false;
  }

  // ---- internals ---------------------------------------------------------------------------------------------------------------

  /** A ready file installs at quit with "Update automatically" on, or when Download now staged it in this run (`chosen`). */
  private installs(s: Staged): boolean { return this.cfg().auto || s.chosen === true; }

  private set(s: UpdateState): void {
    this.st = s;
    for (const fn of [...this.listeners]) { try { fn({ ...s }); } catch { /* a listener must not break the updater */ } }
  }

  /** A timer that stop() cancels; the returned function cancels it alone. */
  private schedule(fn: () => void, ms: number): () => void {
    if (this.stopped) return () => {};
    let cancel: () => void = () => {};
    cancel = this.d.later(() => { this.cancels.delete(cancel); fn(); }, ms);
    this.cancels.add(cancel);
    return () => { this.cancels.delete(cancel); cancel(); };
  }

  /** The check schedule: a check `ms` from now (0: at once), then one 6 h after the end of each. Checks switched off end it (checkGen). */
  private scheduleChecks(ms: number): void {
    const g = this.checkGen;
    // Never two schedules: a check timer still pending goes first, and so does one set meanwhile when this check ends.
    const next = (fn: () => void, after: number): void => { this.tickCancel?.(); this.tickAt = this.d.now() + after; this.tickCancel = this.schedule(fn, after); };
    const tick = (): void => {
      this.tickCancel = null;
      void this.cycle(false).finally(() => { if (!this.stopped && g === this.checkGen) next(tick, CHECK_EVERY_MS); });
    };
    this.tickCancel?.();
    this.tickCancel = null;
    if (ms === 0) tick(); else next(tick, ms);
  }

  /** "Check for updates": the switch as set in this run, else updates.json (absent: on). */
  private checkOn(): boolean { return this.checkMem ?? this.cfg().check; }

  private configured(): boolean {
    const ok = this.d.keys.length > 0 && this.d.manifestUrl !== null && isVersion(this.d.version);
    if (!ok && !(this.st.phase === 'error' && this.st.reason === 'unconfigured')) this.set({ phase: 'error', reason: 'unconfigured', checkedAt: null });
    return ok;
  }

  private platformKey(): PlatformKey | null {
    const k = `${this.d.platform}-${this.d.arch}`;
    return (PLATFORM_KEYS as readonly string[]).includes(k) ? k as PlatformKey : null;
  }

  /** The user's switches a busy file could not take yet. */
  private waiting: { check?: boolean; auto?: boolean } = {};
  private busyLogged = false;
  private cfgBusy = false; // the last cfg() read found the file locked
  private logBusy(): void { if (!this.busyLogged) { this.busyLogged = true; log('UPDATER config_busy'); } }

  private recheckCancel: (() => void) | null = null;
  private initBusy = false; // init() ran while the file was locked: its staged-file work is done again once it can be read

  /** A locked file is read again every CFG_RECHECK_MS (the timer ends with stop()) until it can be read: unknown is neither on nor off. */
  private armRecheck(): void {
    if (this.recheckCancel || this.stopped) return;
    this.recheckCancel = this.schedule(() => { this.recheckCancel = null; this.recheck(); }, CFG_RECHECK_MS);
  }

  private recheck(): void {
    if (this.stopped) return;
    if (readJsonDetailed(this.file, isObj, this.d.readIO).status === 'busy') { this.armRecheck(); return; }
    this.cfgBusy = false; this.busyLogged = false;
    this.flushWaiting(); // the user's switches made meanwhile go on top of the file's values (nothing waits: nothing is written)
    if (this.initBusy) {
      this.initBusy = false;
      // init() drops stale staged files: never while a download of this run still writes its .part
      // A download that finished meanwhile is `ready` (or its file is staged): init() would drop it, so it does nothing then.
      const again = (): void => { if (!this.stopped && !this.ready) { this.inited = false; this.init(); } };
      if (this.cycleP) void this.cycleP.then(again, again); else again();
    }
    const on = this.checkOn();
    if (!this.started || !this.configured()) return;
    // One schedule always follows a recovery: a check may have ended on the lock, or checks were switched on while locked, with only the 6 h timer
    // pending, or "Check now" still runs. scheduleChecks replaces a pending tick, so there are never two.
    // A check already due sooner than CHECK_DELAY_MS stays: a lock seen over and over must not push the next check away each time.
    if (on && !(this.tickCancel && this.tickAt - this.d.now() <= CHECK_DELAY_MS)) this.scheduleChecks(CHECK_DELAY_MS);
    for (const fn of [...this.checkListeners]) { try { fn(on); } catch { /* a listener must not break the updater */ } }
    this.set({ ...this.st }); // the page redraws from the values now known
  }

  private cfg(): Cfg {
    const r = readJsonDetailed(this.file, isObj, this.d.readIO);
    // A locked file (Windows) says nothing about the user's switches: nothing is fetched and nothing downloads until it can be read again.
    this.cfgBusy = r.status === 'busy';
    if (r.status === 'busy') { this.logBusy(); this.armRecheck(); return { check: false, auto: false, notified: {} }; }
    this.busyLogged = false;
    const v = r.status === 'ok' && isObj(r.value) ? r.value : {};
    const c: Cfg = { check: v.check !== false, auto: v.auto !== false, notified: {} };
    if (isObj(v.seen) && isVersion(v.seen.version) && isReleased(v.seen.released)) c.seen = { version: v.seen.version, released: v.seen.released };
    if (isVersion(v.installing)) c.installing = v.installing;
    if (isObj(v.staged) && isVersion(v.staged.version) && typeof v.staged.sha256 === 'string' && SHA.test(v.staged.sha256) && Number.isSafeInteger(v.staged.size) && (v.staged.size as number) > 0) {
      c.staged = { version: v.staged.version, sha256: v.staged.sha256, size: v.staged.size as number };
    }
    if (isObj(v.notified)) {
      if (isVersion(v.notified.ready)) c.notified.ready = v.notified.ready;
      if (isVersion(v.notified.manual)) c.notified.manual = v.notified.manual;
    }
    return c;
  }

  /** Merges into updates.json (keys it does not know are kept) and writes it atomically; false when it could not be written. */
  private writeCfg(p: Patch): boolean {
    try {
      const r = readJsonDetailed(this.file, isObj, this.d.readIO);
      if (r.status === 'busy') {
        // Never write over a file that is only locked. The user's own switches wait and are written with the next write that can read the file.
        this.logBusy();
        this.armRecheck();
        if (p.check !== undefined) this.waiting.check = p.check;
        if (p.auto !== undefined) this.waiting.auto = p.auto;
        return false;
      }
      const v: Record<string, unknown> = r.status === 'ok' && isObj(r.value) ? { ...r.value } : {};
      if (this.waiting.check !== undefined && p.check === undefined) v.check = this.waiting.check;
      if (this.waiting.auto !== undefined && p.auto === undefined) v.auto = this.waiting.auto;
      for (const [k, x] of Object.entries(p)) { if (x === null) delete v[k]; else if (x !== undefined) v[k] = x; }
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileAtomic(this.file, JSON.stringify(v, null, 2) + '\n');
      this.waiting = {};
      return true;
    } catch (e) { log(`UPDATER state_write_failed ${codeOf(e)}`); return false; }
  }

  private exists(f: string): boolean { try { this.d.fs.stat(f); return true; } catch { return false; } }
  private rm(f: string): void { try { this.d.fs.unlink(f); } catch { /* not there */ } }
  private drop(s: Staged): void {
    this.rm(s.file);
    const c = this.cfg().staged;
    if (c && c.version === s.version) this.writeCfg({ staged: null });
  }

  /** The staged file is still the verified one: a regular file (not a link) of the verified size with the verified SHA-256. Reads it whole. */
  private rehash(s: Staged): boolean {
    try {
      const st = this.d.fs.stat(s.file);
      if (!st.isFile() || st.size !== s.size) return false;
      if (sha256(this.d.fs.readFile(s.file)) !== s.sha256) return false;
      s.seen = { size: st.size, mtimeMs: st.mtimeMs };
      return true;
    } catch { return false; }
  }

  /**
   * In-session form of `rehash`: a file whose size and mtime are what they were when it last hashed right is not read again. Any
   * other file (a staged file of an earlier run, or one touched since) is hashed once, streamed and async (never a blocking read of
   * up to 512 MiB on the main thread), and counts only when its size and mtime did not move while it was read. The quit path always calls
   * `rehash`.
   */
  private async stillVerified(s: Staged): Promise<boolean> {
    let before: { size: number; mtimeMs: number };
    try {
      const st = this.d.fs.stat(s.file);
      if (!st.isFile() || st.size !== s.size) return false;
      if (s.seen && s.seen.size === st.size && s.seen.mtimeMs === st.mtimeMs) return true;
      before = { size: st.size, mtimeMs: st.mtimeMs };
      if ((await this.d.fs.hashFile(s.file)) !== s.sha256) return false;
      const after = this.d.fs.stat(s.file);
      if (!after.isFile() || after.size !== before.size || after.mtimeMs !== before.mtimeMs) return false;
    } catch { return false; }
    s.seen = before;
    return true;
  }

  private stagedPath(version: string): string | null {
    if (this.kind === 'appimage' && this.target) return appImageStaged(this.target);
    if (this.kind === 'nsis') return path.join(updatesDir(this.d.userData), installerName(this.d.productName, version));
    return null;
  }

  /** At start: `.part` files and staged files for versions <= the running one go; a newer staged file waits for a fresh manifest. */
  private init(): void {
    if (this.inited) return;
    this.inited = true;
    const c = this.cfg(), running = this.d.version;
    this.initBusy = this.cfgBusy;
    if (!isVersion(running)) return;
    const rec = c.staged;
    if (this.kind === 'appimage' && this.target) {
      const staged = appImageStaged(this.target);
      this.rm(staged + '.part');
      if (rec && cmpVersion(rec.version, running) > 0 && this.exists(staged)) this.candidate = { ...rec, file: staged };
      else { this.rm(staged); if (rec) this.writeCfg({ staged: null }); }
    }
    if (this.d.platform === 'win32') {
      const dir = updatesDir(this.d.userData);
      let names: string[] = [];
      try { if (this.d.fs.stat(dir).isDirectory()) names = fs.readdirSync(dir); } catch { /* none yet */ } // never through a link
      for (const n of names) {
        const f = path.join(dir, n);
        if (/\.part$/i.test(n)) { this.rm(f); continue; }
        const v = installerVersion(this.d.productName, n);
        if (v === null) continue;
        if (this.kind === 'nsis' && rec && rec.version === v && cmpVersion(v, running) > 0 && !this.candidate) this.candidate = { ...rec, file: f };
        else this.rm(f);
      }
      if (rec && !this.candidate && this.kind === 'nsis') this.writeCfg({ staged: null });
    }
    if (c.installing && cmpVersion(c.installing, running) > 0) {
      this.blocked = c.installing;
      // The install did not happen, so `$APPIMAGE` still holds this version: a `.previous` beside it is a copy of it, maybe cut short by a
      // kill during the copy, and never the way back.
      if (this.kind === 'appimage' && this.target) this.rm(appImagePrevious(this.target));
      this.set({ phase: 'error', reason: 'install_failed', checkedAt: null });
    }
  }

  /** Clean start: after 60 s with the sidecar up, `installing` is cleared and `.<basename>.previous` deleted. Retried while cynod is down. */
  private cleanStart(): void {
    if (!this.cynodUp()) { this.schedule(() => this.cleanStart(), CLEAN_START_MS); return; }
    if (this.blocked) return; // the install did not happen: nothing of it to clean
    const c = this.cfg();
    if (c.installing && isVersion(this.d.version) && cmpVersion(c.installing, this.d.version) <= 0) this.writeCfg({ installing: null });
    if (this.kind === 'appimage' && this.target) this.rm(appImagePrevious(this.target));
  }

  /**
   * One notice per version and slot (updates.json `notified`): `ready`, or `manual` for a release this copy does not install by itself. That
   * slot holds two texts: `manual` (a `manual` state: get it from Discord) and `available` ("Update automatically" off: Download now in
   * Settings > Updates); a version gets one of the two, whichever came first.
   */
  private noticeOnce(kind: 'ready' | 'manual' | 'available', version: string): void {
    const slot = kind === 'ready' ? 'ready' : 'manual';
    const key = `${slot}:${version}`;
    if (this.noticed.has(key)) return;
    this.noticed.add(key);
    const c = this.cfg();
    if (c.notified[slot] === version) return;
    this.writeCfg({ notified: { ...c.notified, [slot]: version } });
    const n = kind === 'ready' ? UPDATE_READY(version) : kind === 'available' ? UPDATE_AVAILABLE(version) : UPDATE_MANUAL(version);
    try { this.d.notice(n); } catch { /* the notice is a courtesy */ }
  }

  private cycle(manual: boolean): Promise<UpdateState> {
    if (this.cycleP) {
      if (this.cycleGen === this.checkGen) return this.cycleP;
      // A check that "Check for updates" off ended is still unwinding (it changes nothing more): this one starts once it is gone.
      return this.cycleP.then(() => (this.stopped || !this.checkOn() ? this.state() : this.cycle(manual)));
    }
    const g = this.checkGen;
    this.cycleGen = g;
    this.cycleManual = manual;
    const p = this.runCycle(manual, g).catch((e: unknown): UpdateState => {
      log(`UPDATER cycle_failed ${codeOf(e)}`); // the code only, never a message (it may carry a path)
      if (this.live(g)) this.set({ phase: 'error', reason: 'disk', checkedAt: this.d.now() }); // a bug or an fs throw: never a crash; after stop() or checks off nothing changes (n5)
      return this.state();
    }).finally(() => { if (this.cycleP === p) this.cycleP = null; });
    this.cycleP = p;
    return p;
  }

  /** The check started under `g` may still change the state: not stopped, and "Check for updates" not switched off since. */
  private live(g: number): boolean { return !this.stopped && g === this.checkGen; }

  /** Steps 1-3 of the trust chain. Returns the verified manifest, or the error to show. */
  private async verifiedManifest(): Promise<{ ok: true; m: ReleaseManifest } | { ok: false; reason: UpdateError }> {
    const url = this.d.manifestUrl!;
    const ac = new AbortController(); // stop() ends the fetch in flight
    this.fetchAbort = ac;
    const o = { maxBytes: MAX_MANIFEST_BYTES, timeoutMs: MANIFEST_TIMEOUT_MS, userAgent: `EVE-Cyno/${this.d.version}`, allowLoopbackHttp: this.d.allowLoopbackHttp, signal: ac.signal };
    try { return await this.verifiedWith(url, o); } finally { if (this.fetchAbort === ac) this.fetchAbort = null; }
  }

  private async verifiedWith(url: string, o: Parameters<typeof fetchBounded>[1]): Promise<{ ok: true; m: ReleaseManifest } | { ok: false; reason: UpdateError }> {
    const mr = await this.d.fetch(url, o);
    if (!mr.ok) return { ok: false, reason: updateErrorOf(mr.error) };
    if (mr.status !== 200) return { ok: false, reason: 'unavailable' };
    const sr = await this.d.fetch(`${url}.minisig`, o);
    if (!sr.ok) return { ok: false, reason: updateErrorOf(sr.error) };
    if (sr.status !== 200) return { ok: false, reason: 'unavailable' };
    const v = verifyMinisign(mr.body, sr.body.toString('utf8'), this.d.keys);
    if (!v.ok) return { ok: false, reason: 'verify_failed' };
    let m: ReleaseManifest;
    // A product build's files must sit under RELEASE_URL_PREFIX; a test build's fake server names its own origin's /desktop/.
    const prefix = this.d.allowLoopbackHttp ? new URL('../', url).href : RELEASE_URL_PREFIX; // <origin>/desktop/ of <origin>/desktop/stable/latest.json
    try { m = parseReleaseManifest(mr.body, prefix); }
    catch (e) { return { ok: false, reason: (e as { code?: unknown })?.code === 'too_large' ? 'too_large' : 'bad_manifest' }; }
    if (v.trusted !== releaseComment(m.channel, m.version)) return { ok: false, reason: 'verify_failed' };
    return { ok: true, m };
  }

  private async runCycle(manual: boolean, g: number): Promise<UpdateState> {
    const quiet = this.st.phase === 'ready' && this.ready !== null; // a recheck while ready keeps showing ready unless the answer changes it
    if (!quiet) this.set({ phase: 'checking' });
    const r = await this.verifiedManifest();
    if (!this.live(g)) return this.state();
    const now = this.d.now();
    if (!r.ok) {
      if (quiet) return this.state(); // a failed recheck: the update verified earlier in this run stays ready
      this.set({ phase: 'error', reason: r.reason, checkedAt: now }); // verify_failed included: no notice, the next check retries
      return this.state();
    }
    const m = r.m, running = this.d.version, c = this.cfg();
    // A locked config does not say whether "Update automatically" is on: unknown is not off. A verified file stays, nothing is dropped or fetched.
    if (this.cfgBusy) { if (!quiet) this.set({ phase: 'idle' }); return this.state(); }
    const dropStaged = (): void => {
      for (const s of [this.ready, this.candidate]) if (s) this.drop(s);
      this.ready = null; this.candidate = null;
    };
    // The rollback rule comes first: a manifest older than a release already seen is `rollback` even when it is not newer than
    // the running version, so a mirror turned back to the running release after a newer one was seen never reads "Up to date".
    if (c.seen && (cmpVersion(m.version, c.seen.version) < 0 || (m.version === c.seen.version && Date.parse(m.released) < Date.parse(c.seen.released)))) {
      dropStaged(); // a staged file is used only when a fresh verified manifest names it
      this.set({ phase: 'error', reason: 'rollback', checkedAt: now });
      return this.state();
    }
    if (cmpVersion(m.version, running) <= 0) {
      this.remember(m, c.seen);
      dropStaged();
      this.set({ phase: 'current', checkedAt: now });
      return this.state();
    }
    this.remember(m, c.seen);
    const key = this.platformKey(), file: ReleaseFile | undefined = key ? m.files[key] : undefined;
    const manualState = (reason: 'not_writable' | 'portable' | 'dev' | 'unsupported'): UpdateState => {
      dropStaged();
      this.set({ phase: 'manual', version: m.version, reason });
      this.noticeOnce('manual', m.version);
      return this.state();
    };
    if (!file) return manualState('unsupported');
    if (this.kind === 'dev' || this.kind === 'portable') return manualState(this.kind);
    if (this.kind === 'appimage' && !this.appImageWritable()) return manualState('not_writable');
    this.lastAvailable = { version: m.version, notes: m.notes, checkedAt: now };
    const autoOff = (): UpdateState => {
      dropStaged(); // auto off downloads or installs only what Download now asked for, so nothing else waits on disk either
      this.set({ phase: 'available', version: m.version, notes: m.notes, checkedAt: now });
      this.noticeOnce('available', m.version);
      return this.state();
    };
    // With auto off, the automatic path below is taken only by the release a Download now in flight was pressed for (`asked`), or kept for
    // the ready file Download now staged for this very release (`kept`: rechecked, never downloaded again unasked). Read again after each await.
    const asked = (): boolean => this.pressed === m.version;
    const kept = (): boolean => this.ready?.chosen === true && this.ready.version === m.version;
    if (!c.auto && !asked() && !kept()) return autoOff();
    if (this.blocked === m.version && !manual) {
      dropStaged(); // the install of this version failed; auto mode does not try it again, checkNow does
      this.set({ phase: 'error', reason: 'install_failed', checkedAt: now });
      return this.state();
    }
    if (manual && this.blocked) { this.blocked = null; this.writeCfg({ installing: null }); }
    const have = this.ready ?? this.candidate;
    if (have) {
      const same = have.version === m.version && have.sha256 === file.sha256 && have.size === file.size;
      const verified = same && await this.stillVerified(have);
      // The hash may have taken a while: stop(), "Check for updates" off or "Update automatically" off may have run meanwhile (setAuto(false)
      // drops a ready file).
      if (!this.live(g)) return this.state();
      const au = this.cfg().auto;
      if (this.cfgBusy) { if (!quiet) this.set({ phase: 'idle' }); return this.state(); } // the file was locked meanwhile: unknown is not off
      if (!au && !asked() && !kept()) return autoOff();
      if (verified) {
        this.candidate = null; this.ready = have;
        this.set({ phase: 'ready', version: m.version });
        this.noticeOnce('ready', m.version);
        return this.state();
      }
      dropStaged();
      if (!this.cfg().auto && !this.cfgBusy && !asked()) return autoOff(); // a Download now file that changed goes; it is fetched again only when asked
    }
    this.set({ phase: 'available', version: m.version, notes: m.notes, checkedAt: now });
    return this.download(m, file);
  }

  private remember(m: ReleaseManifest, seen: Seen | undefined): void {
    if (!seen || cmpVersion(m.version, seen.version) > 0 || (m.version === seen.version && Date.parse(m.released) > Date.parse(seen.released))) {
      this.writeCfg({ seen: { version: m.version, released: m.released } });
    }
  }

  private appImageWritable(): boolean {
    if (!this.target) return false;
    try { this.d.fs.access(path.dirname(this.target), fs.constants.W_OK); this.d.fs.access(this.target, fs.constants.W_OK); return true; }
    catch { return false; }
  }

  private async download(m: ReleaseManifest, file: ReleaseFile): Promise<UpdateState> {
    const dest = this.stagedPath(m.version);
    const fail = (reason: UpdateError): UpdateState => { this.set({ phase: 'error', reason, checkedAt: this.d.now() }); return this.state(); };
    if (!dest) return fail('disk');
    if (this.kind === 'nsis') {
      const dir = path.dirname(dest);
      try { fs.mkdirSync(dir, { recursive: true }); } catch { return fail('disk'); }
      try { if (!this.d.fs.stat(dir).isDirectory()) return fail('disk'); } catch { return fail('disk'); } // a link or a file there: never written through
    }
    const ac = new AbortController();
    this.abort = ac;
    this.progressAt = 0;
    this.set({ phase: 'downloading', version: m.version, received: 0, total: file.size });
    const r = await this.d.download(file.url, dest, {
      size: file.size, sha256: file.sha256, idleTimeoutMs: DOWNLOAD_IDLE_MS, userAgent: `EVE-Cyno/${this.d.version}`,
      allowLoopbackHttp: this.d.allowLoopbackHttp, signal: ac.signal,
      onProgress: n => {
        const t = this.d.now();
        if (this.st.phase !== 'downloading' || (t - this.progressAt < PROGRESS_EVERY_MS && n < file.size)) return;
        this.progressAt = t;
        this.set({ phase: 'downloading', version: m.version, received: n, total: file.size });
      },
    });
    if (this.abort === ac) this.abort = null;
    if (ac.signal.aborted) { this.rm(dest); return this.state(); } // stopped, or auto switched off: nothing is staged
    if (!r.ok) return fail(updateErrorOf(r.error));
    const staged: Staged = { version: m.version, sha256: file.sha256, size: file.size, file: dest, chosen: this.pressed === m.version };
    try {
      if (this.kind === 'appimage') this.d.fs.chmod(dest, 0o755);
      const st = this.d.fs.stat(dest); // its bytes hashed right while they streamed in: remembered, not read again (m3)
      staged.seen = { size: st.size, mtimeMs: st.mtimeMs };
    } catch { this.rm(dest); return fail('disk'); }
    if (!this.writeCfg({ staged: { version: staged.version, sha256: staged.sha256, size: staged.size } })) { this.rm(dest); return fail('disk'); }
    if (this.kind === 'nsis') this.removeOtherInstallers(dest);
    this.ready = staged;
    this.set({ phase: 'ready', version: m.version });
    this.noticeOnce('ready', m.version);
    return this.state();
  }

  private removeOtherInstallers(keep: string): void {
    const dir = path.dirname(keep), own = path.basename(keep);
    // Windows file names are case-insensitive: a name that differs from the staged one only in case is that file.
    const same = (n: string): boolean => (this.d.platform === 'win32' ? n.toLowerCase() === own.toLowerCase() : n === own);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const n of names) if (!same(n) && installerVersion(this.d.productName, n) !== null) this.rm(path.join(dir, n));
  }

  /**
   * "Restart now" on Linux: `/bin/sh` runs RELAUNCH_SH detached, which starts the AppImage once this process ended (at most 10 s on).
   * It is spawned here, in the quit's install, so only after the sidecar exited and right before the app exits. Its environment is this
   * process's with the real session type put back (sessionEnv), so the new instance does not take main.ts's x11 for it.
   */
  private relaunchAppImage(target: string): void {
    try {
      const p = this.d.spawn('/bin/sh', ['-c', RELAUNCH_SH, 'sh', String(process.pid), target], { detached: true, stdio: 'ignore', env: sessionEnv(process.env, this.d.sessionType) });
      p.on('error', () => {}); p.unref();
    }
    catch { log('UPDATER relaunch_failed'); }
  }
}

const codeOf = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[A-Z0-9_]{1,24}$/.test(c) ? c : 'error'; };
