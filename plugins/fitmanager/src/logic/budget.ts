// The plugin's view of the host's budget. The host counts EVERY method of a plugin in one bucket (host/src/hostapi/registry.ts: RATE_PER_SECOND = 100 a second, burst 100; the
// `fit` namespace has its own 50 a second on top, which limitEngine paces). Bulk work (the badge pass of the tree, the fits: filter, the Fly as strip of the pilots that are not
// shown, rehash, an ESI swap-in) makes a body read and an engine call per unit; paced by the engine bucket alone it still spent the whole bucket (50 + 50 a second), and the first
// calls of a freshly loaded page (characters.list, clipboard.subscribe, dataapi.status) or of a click were refused with `rate_limited`.
// So: every host call is counted here (`meterHost`, the only place that wraps the namespaces), and bulk work calls `room()` first, which waits until the bucket would still hold
// `keep` tokens afterwards. Interactive calls never wait here. The numbers are the host's; the bucket starts EMPTY in a new page, because the page that was unloaded before it may
// have left the host's bucket empty and a page cannot ask the host for its level: bulk work starts about 0.7 s after the load, the startup calls are not held back at all.
export const HOST_RATE_PER_SECOND = 100;
/** Tokens that bulk work leaves in the host's bucket for interactive and startup calls. */
export const BULK_KEEP = 70;
/**
 * Tokens that the store's reads leave in the bucket (HostDeps.pace). A page start makes a bounded number of calls on its own: the library load is now ONE counts statement plus a
 * count and a page per root that is open (about a dozen `db.query` for the default tree, pinned by test/startupcalls.test.ts at no more than 20 in the first tick), and the
 * settings, characters and clipboard calls (about fifteen). Those are inherent, so they are not held back like bulk work, but the reads wait while fewer than STARTUP_KEEP
 * tokens would be left, so a click in the first moments still finds a token.
 */
export const STARTUP_KEEP = 20;

export interface HostBudget {
  /** One host call was made (any namespace). */
  note(): void;
  /** Resolves when `cost` more calls would still leave the reserve in the bucket. */
  room(cost?: number, keep?: number): Promise<void>;
  /** The estimated tokens in the host's bucket. */
  tokens(): number;
}

export interface HostBudgetOptions {
  rate?: number;
  keep?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** the level the estimate starts at (default 0: the bucket of the previous page is unknown) */
  startTokens?: number;
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function createHostBudget(o: HostBudgetOptions = {}): HostBudget {
  const rate = o.rate ?? HOST_RATE_PER_SECOND;
  const keep = o.keep ?? BULK_KEEP;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? realSleep;
  let tokens = Math.min(rate, o.startTokens ?? 0); let at = now();
  const refill = (): void => { const t = now(); tokens = Math.min(rate, tokens + Math.max(0, t - at) * rate / 1000); at = t; };
  return {
    note() { refill(); tokens = Math.max(0, tokens - 1); },
    async room(cost = 1, reserve = keep) {
      for (;;) {
        refill();
        if (tokens - cost >= reserve) return;
        await sleep(Math.max(1, Math.ceil((reserve + cost - tokens) * 1000 / rate)));
      }
    },
    tokens() { refill(); return tokens; },
  };
}

/**
 * A copy of the host object whose namespace methods count one call each in `budget`. Event hooks (`onChanged` and the like) only register a listener and cost the host nothing. The host's own
 * objects are not wrapped in place (a preload object may be frozen); a property that is not a namespace object is copied as it is.
 */
export function meterHost<T extends object>(host: T, budget: HostBudget): T {
  if (host === null || typeof host !== 'object') return host;                 // no host object at all: nothing to count
  const out: Record<string, unknown> = {};
  for (const [name, ns] of Object.entries(host)) {
    if (ns === null || typeof ns !== 'object') { out[name] = ns; continue; }
    const copy: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(ns as Record<string, unknown>)) {
      copy[key] = typeof member === 'function' && !/^on[A-Z]/.test(key)
        ? (...args: unknown[]): unknown => { budget.note(); return (member as (...a: unknown[]) => unknown).apply(ns, args); }
        : member;
    }
    out[name] = copy;
  }
  return out as T;
}
