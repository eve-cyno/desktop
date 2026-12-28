// A fake of the host's `esi.get` for public routes, with the broker's own server-side rate share, and a fake clock with timers.
// The share copies cynod/internal/broker/budget.go at the desktop commit this plugin builds on: one bucket per (plugin,
// "public"), ShareBurst = 20 tokens, ShareRate = 1 per second, created full at the first call (budget.go:15-16, :71-89); an empty
// bucket refuses the call with `rate_limited`, "plugin rate share exhausted" (budget.go:86); an answer from the cache that sent
// no request gives the token back only when FromCache && !Revalidated (broker.go:416), so a 304 revalidation (fromCache,
// revalidated) keeps it spent. This file is written from the broker, not from src/prices/bucket.ts, so a test that runs the
// gateway against it checks the client bucket against the server's. With `orderShare` it is a host of plugin API 1.37.0 or later:
// `/markets/{region_id}/orders` spends a bucket of its own (budget.go MarketOrderBurst = 250, the same rate); without it, an older host.
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';

/** A fake clock with one timer list. `advance` fires the due timers in time order and lets the promise chains settle after each. */
export class FakeClock {
  private t: number;
  private seq = 0;
  private timers: Array<{ at: number; seq: number; fn: () => void }> = [];
  constructor(start = 0) { this.t = start; }
  now = (): number => this.t;
  set = (fn: () => void, ms: number): unknown => {
    const h = { at: this.t + Math.max(0, ms), seq: this.seq++, fn };
    this.timers.push(h);
    return h;
  };
  clear = (h: unknown): void => { this.timers = this.timers.filter((x) => x !== h); };
  pending(): number { return this.timers.length; }
  /** The moments the timers now set are due. */
  due(): number[] { return this.timers.map((x) => x.at); }
  /** Moves the clock forward by `ms`, firing every timer due on the way. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    await settle();
    for (;;) {
      let next: { at: number; seq: number; fn: () => void } | undefined;
      for (const x of this.timers) if (x.at <= end && (!next || x.at < next.at || (x.at === next.at && x.seq < next.seq))) next = x;
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = next.at;
      next.fn();
      await settle();
    }
    this.t = end;
    await settle();
  }
}

/** Lets every queued promise reaction run (a macrotask runs only once the microtask queue is empty). */
export const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

export const SERVER_BURST = 20;
export const SERVER_PER_SECOND = 1;
export const SERVER_ORDER_BURST = 250;
export const SHARE_MESSAGE = 'plugin rate share exhausted';
export const PAUSED_TEXT = 'paused after too many ESI errors'; // budget.go PausedMessage

type Coded = Error & { code: string };
const coded = (code: string, message: string): Coded => Object.assign(new Error(message), { code });

export interface BrokerCall { at: number; path: string; query?: EsiGetParams['query']; fromCache: boolean }

/** The broker's bucket names, as this fake calls them. */
export type Share = 'public' | 'orders';

export class FakeBroker {
  /** Calls the broker accepted, in order, with the fake time they arrived. */
  readonly calls: BrokerCall[] = [];
  /** Calls refused for an empty share. */
  refusals = 0;
  /** Paths answered from the cache (the token is given back). */
  readonly cached = new Set<string>();
  /** Paths revalidated with a 304: fromCache is true, but the server keeps the token spent. */
  readonly revalidated = new Set<string>();
  /** While true, every call is refused with the broker's error pause (PausedMessage). */
  paused = false;
  /** Errors thrown by the next calls, in order, after the share is taken (an ESI or host failure). */
  readonly failNext: Coded[] = [];
  inFlight = 0;
  maxInFlight = 0;
  private readonly buckets: Partial<Record<Share, { tokens: number; at: number }>> = {};

  constructor(private readonly clock: FakeClock, private readonly latencyMs = 0, private readonly o: { orderShare?: boolean } = {}) {}

  /** Spends `n` share tokens from outside the gateway (another page of the same plugin). */
  drain(n: number, of: Share = 'public'): void { for (let i = 0; i < n; i++) this.take(of); }

  /** The share left now, for assertions. */
  share(of: Share = 'public'): number { return this.refill(of).tokens; }

  private refill(of: Share): { tokens: number; at: number } {
    const now = this.clock.now(), size = of === 'orders' ? SERVER_ORDER_BURST : SERVER_BURST;
    const b = (this.buckets[of] ??= { tokens: size, at: now });
    const d = now - b.at;
    if (d > 0) {
      b.tokens = Math.min(size, b.tokens + (d / 1000) * SERVER_PER_SECOND);
      b.at = now;
    }
    return b;
  }

  private take(of: Share): boolean {
    const b = this.refill(of);
    if (b.tokens < 1) return false;
    b.tokens--;
    return true;
  }

  get = (p: EsiGetParams): Promise<EsiResult> => {
    if (this.paused) {
      this.refusals++;
      return Promise.reject(coded('rate_limited', PAUSED_TEXT));
    }
    const of: Share = this.o.orderShare === true && /^\/markets\/\d+\/orders$/.test(p.path) ? 'orders' : 'public';
    if (!this.take(of)) {
      this.refusals++;
      return Promise.reject(coded('rate_limited', SHARE_MESSAGE));
    }
    const fail = this.failNext.shift();
    const trueHit = !fail && this.cached.has(p.path);
    const fromCache = trueHit || (!fail && this.revalidated.has(p.path));
    if (trueHit) { const b = this.buckets[of]!; b.tokens = Math.min(of === 'orders' ? SERVER_ORDER_BURST : SERVER_BURST, b.tokens + 1); }
    this.calls.push({ at: this.clock.now(), path: p.path, query: p.query, fromCache });
    const answer = (): EsiResult => ({
      status: 200, body: { path: p.path, query: p.query ?? null }, pages: 1, lastModified: null, etag: null,
      expiresAt: this.clock.now() + 300_000, fromCache,
    });
    if (this.latencyMs <= 0) return fail ? Promise.reject(fail) : Promise.resolve(answer());
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    return new Promise((resolve, reject) => {
      this.clock.set(() => { this.inFlight--; if (fail) reject(fail); else resolve(answer()); }, this.latencyMs);
    });
  };

  /** Builds an error the next call throws. */
  static error(code: string, message = code): Coded { return coded(code, message); }
}
