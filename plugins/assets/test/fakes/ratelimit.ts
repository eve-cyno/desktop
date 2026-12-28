// The host's call limit as a fake. Every call a plugin page makes goes through the host's dispatcher (host/src/hostapi/registry.ts Dispatcher.dispatch),
// which takes one token of the plugin's bucket first: the host's own TokenBuckets (host/src/tokenbucket.ts, imported here as it is) with RATE_PER_SECOND 100
// (100 tokens, refilled at 100 a second, shared by every call of the plugin). An empty bucket refuses the call before it runs: `rate_limited` with the method's
// name as the message. The preload hands a rejection to the page as a plain object `{ code, message }` (host/src/preload-plugin.ts), not an Error, and so does
// this fake. The bucket runs on the fake clock, so a burst at one virtual instant is refused the way a burst within one real second is.
// The fakes of test/fakes have no such limit of their own: wrap the FakeHost with `limitHost` to give a page or an engine the host's limit.
import { TokenBuckets } from '@eve-cyno/host/tokenbucket.js';
import type { HostPort } from '../../src/ports.js';
import type { FakeHost } from './host.js';

/** host/src/hostapi/registry.ts RATE_PER_SECOND (pacing.test.ts reads that file and checks it is still this number). */
export const HOST_RATE_PER_SECOND = 100;
const PLUGIN = 'dev.evecyno.assets';

export interface HostLimitLog {
  /** Every call that reached the limit, with its virtual time and method. */
  calls: { at: number; method: string }[];
  /** The calls the limit refused. */
  refused: { at: number; method: string }[];
}

/** The calls of `log` per method, as `method: n` lines sorted by count (for an assertion message). */
export function callCounts(log: HostLimitLog['calls']): string {
  const n = new Map<string, number>();
  for (const c of log) n.set(c.method, (n.get(c.method) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([m, k]) => `${m}: ${k}`).join(', ');
}

/** The most calls within any one second of virtual time (a sliding window over `log`). */
export function peakPerSecond(log: HostLimitLog['calls']): number {
  let peak = 0;
  for (let i = 0, j = 0; i < log.length; i++) {
    while (log[i]!.at - log[j]!.at >= 1000) j++;
    peak = Math.max(peak, i - j + 1);
  }
  return peak;
}

/** The dispatcher's check alone: `take(method)` is false when the host would refuse the call; `log` records every call and every refusal. */
export function hostLimiter(now: () => number, rate = HOST_RATE_PER_SECOND): { take(method: string): boolean; log: HostLimitLog } {
  const buckets = new TokenBuckets(rate, now);
  const log: HostLimitLog = { calls: [], refused: [] };
  return {
    log,
    take(method) {
      const at = now();
      log.calls.push({ at, method });
      if (buckets.take(PLUGIN)) return true;
      log.refused.push({ at, method });
      return false;
    },
  };
}

/**
 * `h`'s ports behind the host's call limit. The clock, the random source, `settings.onChanged` (a subscription, not a call) and the services' `handle`
 * (registered once at start) pass through.
 */
export function limitHost(h: FakeHost, o: { rate?: number; now?: () => number } = {}): { host: HostPort; log: HostLimitLog } {
  // `now`: the bucket's clock (Date.now for a page on the real clock, realHost)
  const { take, log } = hostLimiter(o.now ?? (() => h.clock.now()), o.rate);
  const limited = <A extends unknown[], R>(method: string, f: (...a: A) => Promise<R>) => (...a: A): Promise<R> =>
    take(method) ? f(...a) : Promise.reject({ code: 'rate_limited', message: method });
  const host: HostPort = {
    esi: { get: limited('esi.get', (p) => h.esi.get(p)), lookup: limited('esi.lookup', (p) => h.esi.lookup(p)) },
    db: {
      migrate: limited('db.migrate', (p) => h.db.migrate(p)),
      query: limited('db.query', (p) => h.db.query(p)),
      write: limited('db.write', (p, name?: string) => h.db.write(p, name)),
      usage: limited('db.usage', () => h.db.usage()),
    },
    data: { getPack: limited('data.getPack', (p) => h.data.getPack(p)) },
    characters: { list: limited('characters.list', () => h.characters.list()) },
    settings: { get: limited('settings.get', () => h.settings.get()), onChanged: (f) => h.settings.onChanged(f) },
    files: {
      saveText: limited('files.saveText', (p) => h.files.saveText(p)),
      beginSave: limited('files.beginSave', (p) => h.files.beginSave(p)),
      writeChunk: limited('files.writeChunk', (p) => h.files.writeChunk(p)),
      endSave: limited('files.endSave', () => h.files.endSave()),
      abortSave: limited('files.abortSave', () => h.files.abortSave()),
    },
    services: h.services,
    clock: h.clock,
    rand: h.rand,
  };
  return { host, log };
}
