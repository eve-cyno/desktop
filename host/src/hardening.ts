// Start-up hardening of the packaged app, kept out of main.ts. No Electron import: main.ts passes the pieces in, so every rule is
// unit-tested (selftest-hardening.ts).
//  - Chromium's remote debugging switches are not covered by the Electron fuses. A packaged build given one refuses to start before any
//    profile, lock, window or sidecar exists, so a second instance carrying one never reaches the running instance either; the running
//    instance's second-instance handler ignores such an argv as well.
//  - Every renderer is sandboxed (app.enableSandbox, before ready), whatever its webPreferences say.
//  - One renderer process per site, in every build: Chromium's process-per-site switch. A plugin's main
//    view and its overlay pages (one site, one partition) share a renderer; two plugins never do (each has its own partition, and Chromium
//    never puts two partitions in one process); host pages and the thumbnail views run in other partitions. Cost: weaker per-frame
//    isolation inside one plugin (accepted). Chromium reads the switch at each navigation; it is set here, before ready, so no
//    renderer of any build starts without it.
//  - SIGTERM, SIGINT and SIGHUP end the app through the one quit path.

export const REFUSED = 'REFUSED_DEBUG_SWITCH';
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe'] as const;

/**
 * The first remote debugging switch in an argument list, or undefined. `--remote-debugging-port=<n>`, `--remote-debugging-port <n>` (the bare
 * name; Chromium itself reads only the `=` form) and `--remote-debugging-pipe` all count, with the prefixes Chromium accepts (`--`, `-`, and `/`
 * on Windows), in any letter case (Windows switch names are case-insensitive; refusing a case variant elsewhere costs nothing). A lone `--`
 * ends the switches, as in Chromium.
 */
export function debugSwitchIn(argv: readonly string[], platform: string = process.platform): string | undefined {
  for (const a of argv) {
    if (a === '--') return undefined;
    const m = /^(--?|\/)([^=]+)(?:=.*)?$/s.exec(a);
    if (!m || (m[1] === '/' && platform !== 'win32')) continue;
    const name = m[2].toLowerCase();
    if ((DEBUG_SWITCHES as readonly string[]).includes(name)) return name;
  }
  return undefined;
}

/**
 * Refuses a debugging switch, in a packaged build only: logs `REFUSED_DEBUG_SWITCH <switch>` and exits with code 1. `hasSwitch` is Chromium's
 * parsed command line, a second source next to argv. Returns true when it refused.
 */
export function refuseDebugSwitch(o: { argv: readonly string[]; packaged: boolean; hasSwitch?: (name: string) => boolean; log: (line: string) => void; exit: (code: number) => void }): boolean {
  if (!o.packaged) return false;
  const found = debugSwitchIn(o.argv) ?? DEBUG_SWITCHES.find(n => o.hasSwitch?.(n) === true);
  if (!found) return false;
  o.log(`${REFUSED} ${found}`);
  o.exit(1);
  return true;
}

/** Whether the running instance may act on a second instance's argv (show its window): not when it carries a debugging switch of a packaged build. */
export const allowSecondInstance = (argv: readonly string[], packaged: boolean): boolean => !(packaged && debugSwitchIn(argv) !== undefined);

/** Everything that must run before the app is ready, first thing in main.ts. Returns true when the start was refused (`exit` has run). */
export function hardenStartup(app: { enableSandbox(): void; commandLine: { hasSwitch(n: string): boolean; appendSwitch(n: string, v?: string): void } }, o: { argv: readonly string[]; packaged: boolean; exit: (code: number) => void; env?: NodeJS.ProcessEnv }): boolean {
  if (refuseDebugSwitch({ ...o, hasSwitch: n => app.commandLine.hasSwitch(n), log: l => console.error(l) })) return true;
  app.enableSandbox(); // only legal before ready
  app.commandLine.appendSwitch('process-per-site'); // every build, packaged or not, test or product
  // Chromium's own stderr log (display.cc "Frame latency is negative" several times a second, 2 GB of journal in 2 days) is off: fatal only.
  // Our logger and console.error are not Chromium's logging. EVE_CYNO_CHROMIUM_LOG=1 restores it for debugging. A level or logging the user
  // chose (--log-level, --enable-logging, --v, --vmodule, ELECTRON_ENABLE_LOGGING) is left alone.
  const env = o.env ?? process.env;
  const userLogging = env.EVE_CYNO_CHROMIUM_LOG === '1' || env.ELECTRON_ENABLE_LOGGING !== undefined || app.commandLine.hasSwitch('log-level') || app.commandLine.hasSwitch('enable-logging') || app.commandLine.hasSwitch('v') || app.commandLine.hasSwitch('vmodule');
  if (!userLogging) app.commandLine.appendSwitch('log-level', '3');
  return false;
}

export const QUIT_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;

/**
 * Routes the quit signals into `quit`, which must be idempotent (makeQuit is: a second signal does nothing). A runtime that refuses a signal
 * makes `on` throw: that one is skipped, the others still register. Each signal is logged by name (no path). Returns the registered signals.
 */
export function installSignalQuit(proc: { on(sig: string, fn: () => void): unknown }, quit: () => void, log: (line: string) => void = () => {}): string[] {
  const done: string[] = [];
  for (const sig of QUIT_SIGNALS) {
    try {
      proc.on(sig, () => { log(`quit on ${sig}`); quit(); });
      done.push(sig);
    } catch { /* not available here */ }
  }
  return done;
}

/**
 * The app's own listeners outside the egress process, for EgressHost.reserve: a plugin with the localNetwork permission never reaches them on
 * this computer. The sign-in callback always; in an unpackaged run also Chromium's DevTools port (`debugSwitch`: the value of
 * --remote-debugging-port) and Node's inspector port (a packaged app has neither: refuseDebugSwitch and the fuses). A value that is no port is
 * left out, because the egress process starts no proxy with a list it cannot read. Limit: --remote-debugging-port=0 lets Chromium pick a port
 * that is not known here.
 */
export function appListenerPorts(o: { callbackPort: number; packaged: boolean; debugSwitch: string; inspectorPort: number }): number[] {
  const debug = o.packaged ? [] : [/^[0-9]+$/.test(o.debugSwitch) ? Number(o.debugSwitch) : 0, o.inspectorPort];
  return [...new Set([o.callbackPort, ...debug])].filter(p => Number.isInteger(p) && p > 0 && p < 65536);
}
