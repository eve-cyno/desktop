// The thread pool of the plugin egress proxies' process. No imports and no Electron: main reads it to start that process
// (plugins.ts spawnEgressProc), and the process itself sizes its DNS lookup caps from it (egress.ts). It lives here, not in egress.ts,
// because main's require graph must never reach egress.ts (PK-egress-not-in-main).
//
// dns.lookup runs getaddrinfo on libuv's thread pool, and libuv runs at most (threads + 1) / 2 getaddrinfo calls at once: it counts them
// as slow I/O, which never gets every thread. The default pool has 4 threads, so 2 lookups at once (measured: Node 24, and Electron 44's
// utility process). libuv reads UV_THREADPOOL_SIZE once, when the process first uses the pool, so the variable is set in the environment
// the process starts with (utilityProcess.fork's `env`; measured: with 16 there, 8 lookups run at once).
export const EGRESS_THREADPOOL_SIZE = 16;

/**
 * The environment the egress process starts with: this process's own plus UV_THREADPOOL_SIZE, and without colour: FORCE_COLOR goes and
 * NO_COLOR=1 is set. FORCE_COLOR makes Node colour an uncaught exception's dump even on a pipe, and a colour code before a property's value
 * hid the value from main's scrub (logfile.ts scrubProcessOutput, which now strips them as well). On Windows a variable's name has no
 * case, so there any spelling of the three goes. Nothing else changes.
 */
export function egressProcEnv(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const set = ['FORCE_COLOR', 'NO_COLOR', 'UV_THREADPOOL_SIZE'];
  const ours = (k: string) => set.includes(platform === 'win32' ? k.toUpperCase() : k);
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!ours(k)) out[k] = v;
  return { ...out, NO_COLOR: '1', UV_THREADPOOL_SIZE: String(EGRESS_THREADPOOL_SIZE) };
}
