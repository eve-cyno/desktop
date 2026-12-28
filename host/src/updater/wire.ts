// The updater in the product (main.ts): its configuration from the build kind, the real dependencies, and the quit step that installs
// after the sidecar exited. No Electron import: main.ts passes the app's values in.
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { STOP_GRACE_MS } from '../cynod';
import { downloadVerified, fetchBounded } from '../fetchbounded';
import { trustedKeys } from '../trustkeys';
import type { MinisignKey } from '../minisign';
import { MANIFEST_URL } from './manifest';
import { nodeUpdaterFs, type SpawnLike } from './apply';
import { Updater, updaterLogLine, type UpdateState, type UpdaterDeps } from './updater';


/**
 * A product build pins the product release keys (PRODUCT_KEYS.release: the primary and the standby; with none it would be `unconfigured` and send no request) and
 * asks MANIFEST_URL over HTTPS. A test build holds only the test release key and asks only `EVECYNO_TEST_UPDATE_URL`, an
 * http://127.0.0.1:<port>/ URL (without it: unconfigured, so a test build never asks the real host); `EVECYNO_TEST_APPIMAGE` stands in
 * for $APPIMAGE (the executable's own directory then counts as the mount). A product build ignores both variables.
 */
export function updaterConfig(o: { testBuild: boolean; env: NodeJS.ProcessEnv; execPath: string }): { keys: readonly MinisignKey[]; manifestUrl: string | null; allowLoopbackHttp: boolean; env: NodeJS.ProcessEnv } {
  const { EVECYNO_TEST_UPDATE_URL: testUrl, EVECYNO_TEST_APPIMAGE: testImage, ...rest } = o.env;
  if (!o.testBuild) return { keys: trustedKeys('release', false), manifestUrl: MANIFEST_URL, allowLoopbackHttp: false, env: rest };
  let url: string | null = null;
  try {
    const u = new URL(testUrl ?? '');
    if (u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port !== '' && !u.search && !u.hash && !u.username && !u.password && u.href === testUrl) url = u.href;
  } catch { /* unset or not a URL: unconfigured */ }
  const env: NodeJS.ProcessEnv = { ...rest };
  if (testImage && path.isAbsolute(testImage)) { env.APPIMAGE = testImage; env.APPDIR = path.dirname(o.execPath); }
  else { delete env.APPIMAGE; delete env.APPDIR; } // a test run never updates a real AppImage it was not pointed at
  return { keys: trustedKeys('release', true), manifestUrl: url, allowLoopbackHttp: url !== null, env };
}

const nodeSpawn: SpawnLike = (file, args, opts) => spawn(file, args, opts);

type AppUpdaterOpts = {
  version: string; userData: string; execPath: string; testBuild: boolean; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; arch: string;
  notice: (n: { title: string; body: string }) => void;
  sessionType: string | undefined;
};
/**
 * The updater's state folder (updates.json, and updates/ on Windows). A test build's userData is already its own profile (paths.ts
 * profileFor); as a second guard it keeps the state under <userData>/test-updater too, so a test-key-verified `seen`, `notified`,
 * `installing` or `staged` never steers the product, and the product's never steers a test run.
 */
export const updaterStateDir = (userData: string, testBuild: boolean): string => (testBuild ? path.join(userData, 'test-updater') : userData);

/** The product's dependencies: the build-kind config, the real fetch, download, fs and spawn, and unref'd timers. */
export function appUpdaterDeps(o: AppUpdaterOpts): UpdaterDeps {
  const cfg = updaterConfig({ testBuild: o.testBuild, env: o.env, execPath: o.execPath });
  return {
    version: o.version, productName: o.testBuild ? 'EVE-Cyno Test' : 'EVE-Cyno', platform: o.platform, arch: o.arch, env: cfg.env,
    execPath: o.execPath, userData: updaterStateDir(o.userData, o.testBuild), sessionType: o.sessionType, keys: cfg.keys, manifestUrl: cfg.manifestUrl, allowLoopbackHttp: cfg.allowLoopbackHttp,
    fetch: fetchBounded, download: downloadVerified, fs: nodeUpdaterFs, spawn: nodeSpawn, now: Date.now,
    later: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    notice: o.notice,
  };
}

/** The product's updater, started: checks 60 s after start and every 6 h; one log line per phase change. */
export function startAppUpdater(o: AppUpdaterOpts & { cynodUp: () => boolean }): Updater {
  const u = new Updater(appUpdaterDeps(o));
  let last = '';
  u.onChange((s: UpdateState) => { const l = updaterLogLine(s); if (l !== last) { last = l; console.log(l); } });
  u.start({ cynodUp: o.cynodUp });
  return u;
}

type CynodLike = { readonly running: boolean; once(event: 'cynod.exited', fn: () => void): unknown; removeListener(event: 'cynod.exited', fn: () => void): unknown };

/** Windows, a quit without an update: how long the app waits for the sidecar's own stop (Cynod.stop kills it STOP_GRACE_MS in). */
export const CYNOD_STOP_WAIT_MS = STOP_GRACE_MS + 1_000;
/**
 * A quit with an update ready, on both systems: how long the app waits for the sidecar's exit before it skips the install. Longer than
 * STOP_GRACE_MS, so it never races the stop: Windows kills the sidecar then, and on Linux the SIGTERM'd sidecar drains a
 * token rotation for about as long (serve's handler grace, then the rotation drain) before it exits.
 */
export const CYNOD_EXIT_WAIT_MS = CYNOD_STOP_WAIT_MS;

/**
 * The last step of the quit path (makeQuit's `exit`): with an update ready, waits for the sidecar to exit (at most CYNOD_EXIT_WAIT_MS: a
 * running cynod holds files the install replaces; past that the install is skipped this time), installs, then exits. Without one it exits at
 * once, as before, except with `waitExit` (Windows): a child process ends with a Windows app, so the app waits for the sidecar to finish its
 * own stop first (a token rotation it drains, vault.Drain), at most CYNOD_STOP_WAIT_MS. The update wait was 5 s before (on
 * Windows and on Linux) and raced the sidecar's own stop. `onWait` runs when a wait starts (main.ts
 * hides every window, so the app looks gone at once); a throw from it changes nothing. Runs once. After "Restart now" the install is also what
 * starts the new version (Linux: RELAUNCH_SH, which first waits for this process to end), so nothing is started while this waits, and a
 * wait that runs out installs and starts nothing.
 */
export function quitInstall(o: {
  updater: () => Pick<Updater, 'state' | 'installOnQuit'> | undefined; cynod: () => CynodLike | undefined; exit: (code: number) => void;
  later?: (fn: () => void, ms: number) => () => void; log?: (line: string) => void; waitExit?: boolean; onWait?: () => void;
}): (code: number) => void {
  const later = o.later ?? ((fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
  const log = o.log ?? (l => console.log(l));
  const waiting = (): void => { try { o.onWait?.(); } catch { /* the wait and the exit go on */ } };
  let done = false;
  return code => {
    if (done) return;
    done = true;
    const u = o.updater();
    let ready = false;
    try { ready = u?.state().phase === 'ready'; } catch { /* no update then */ }
    if (!u || !ready) {
      const c = o.waitExit ? o.cynod() : undefined;
      if (!c || !c.running) { o.exit(code); return; }
      let settled = false;
      const gone = (): void => { if (settled) return; settled = true; cancel(); o.exit(code); };
      const cancel = later(() => {
        if (settled) return;
        settled = true;
        try { c.removeListener('cynod.exited', gone); } catch { /* gone */ }
        o.exit(code);
      }, CYNOD_STOP_WAIT_MS);
      c.once('cynod.exited', gone);
      waiting();
      if (!c.running) gone(); // it exited between the check and the subscription
      return;
    }
    const install = (): void => {
      try { u.installOnQuit(); } catch { try { log('UPDATER install_failed error'); } catch { /* exit anyway */ } }
      o.exit(code);
    };
    const c = o.cynod();
    if (!c || !c.running) { install(); return; }
    let settled = false;
    const onExit = (): void => { if (settled) return; settled = true; cancel(); install(); };
    const cancel = later(() => {
      if (settled) return;
      settled = true;
      try { c.removeListener('cynod.exited', onExit); } catch { /* gone */ }
      try { log('UPDATER install_skipped cynod_running'); } catch { /* exit anyway */ }
      o.exit(code);
    }, CYNOD_EXIT_WAIT_MS);
    c.once('cynod.exited', onExit);
    waiting();
    if (!c.running) onExit(); // it exited between the check and the subscription
  };
}
