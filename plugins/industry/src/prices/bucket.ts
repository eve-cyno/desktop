// The client-side token buckets of the public-ESI gateway (gateway.ts). They follow the broker's rate shares (cynod/internal/broker/budget.go), refilled
// continuously and capped at the burst: 20 tokens for the public calls, and from plugin API 1.37.0 a bucket of 250 for the region order books alone; both get 1 per
// second. An older host counts the order books in the 20. So within one page load a call the gateway lets go finds a token on the server: the client takes its token
// at the same moment or earlier than the broker does, and the broker refills meanwhile. The buckets do not mirror the broker across reloads: they start
// full on every page load, while the broker keeps its count for the plugin, and all plugins together share 500 order-book calls, so a call can
// be refused with "plugin rate share exhausted". The gateway puts each such call back in its lane (gateway.ts, rate refusal) and
// it goes again after the refill: nothing is lost. The level is not persisted on purpose. No refund on `fromCache`: the broker refunds only a true cache hit
// (FromCache && !Revalidated) and EsiResult cannot tell a 304 revalidation apart. Within one page load the client level may be below the server's, never above; right
// after a reload it may be above. The level is kept in milli-tokens, whole numbers, so the refill has no rounding drift.

export interface Clock { now(): number }

/** The broker's public share: the bucket holds this many tokens and starts full on each page load (the broker's may not be). */
export const BURST = 20;
/** The broker's share for the region order books (`/markets/{region_id}/orders`), on a host that has it (gateway.ts MARKET_ORDER_SHARE_API). */
export const ORDER_BURST = 250;
/** Tokens added per second. */
export const RATE_PER_SECOND = 1;

const MILLI = 1000;

/** Whether a host's plugin API version (`capabilities().api`) is `least` or later, compared number by number; false for no version or one that is not numbers. */
export function apiAtLeast(api: string | undefined, least: string): boolean {
  if (api === undefined || !/^\d+(\.\d+)*$/.test(api)) return false;
  const a = api.split('.').map(Number), b = least.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

export class TokenBucket {
  readonly capacity: number;
  readonly perSecond: number;
  private level: number; // milli-tokens
  private at: number;

  constructor(private readonly clock: Clock, o: { capacity?: number; perSecond?: number } = {}) {
    this.capacity = o.capacity ?? BURST;
    this.perSecond = o.perSecond ?? RATE_PER_SECOND;
    if (!Number.isSafeInteger(this.capacity) || this.capacity < 1) throw new RangeError('capacity must be a whole number >= 1');
    if (!Number.isSafeInteger(this.perSecond) || this.perSecond < 1) throw new RangeError('perSecond must be a whole number >= 1');
    this.level = this.capacity * MILLI;
    this.at = clock.now();
  }

  /** Brings the level up to now: one milli-token per millisecond per token a second. A clock that goes back adds nothing. */
  private refill(): void {
    const now = this.clock.now();
    const d = Math.floor(now - this.at);
    if (d <= 0) return;
    this.level = Math.min(this.capacity * MILLI, this.level + d * this.perSecond);
    this.at = now;
  }

  /** Whole tokens available now. */
  tokens(): number { this.refill(); return Math.floor(this.level / MILLI); }

  /** Spends one token; false when there is none. */
  take(): boolean {
    this.refill();
    if (this.level < MILLI) return false;
    this.level -= MILLI;
    return true;
  }

  /** Spends every token (the host refused a call for its rate: the server bucket is empty). */
  empty(): void { this.refill(); this.level = 0; }

  /** Milliseconds until a token is free; 0 when one is free now. */
  msUntilToken(): number {
    this.refill();
    return this.level >= MILLI ? 0 : Math.ceil((MILLI - this.level) / this.perSecond);
  }

  /** One refill period: the time one token takes to come back. */
  get periodMs(): number { return Math.ceil(MILLI / this.perSecond); }
}
