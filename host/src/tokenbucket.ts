// Token buckets keyed by string: `rate` tokens, refilled at `rate` per second, a burst of `rate`. Shared by the host method
// dispatcher (per plugin) and the service broker (per consumer and provider). Pure (no Electron).
export class TokenBuckets {
  private buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private readonly rate: number, private readonly now: () => number = Date.now) {}

  /** Takes one token for `key`; false when the bucket is empty. */
  take(key: string): boolean {
    const t = this.now();
    const b = this.buckets.get(key) ?? { tokens: this.rate, at: t };
    b.tokens = Math.min(this.rate, b.tokens + Math.max(0, t - b.at) * this.rate / 1000);
    b.at = t;
    const ok = b.tokens >= 1;
    if (ok) b.tokens -= 1;
    this.buckets.set(key, b);
    return ok;
  }

  delete(key: string): void { this.buckets.delete(key); }

  /** Drops every bucket whose key satisfies `pred`. */
  deleteWhere(pred: (key: string) => boolean): void {
    for (const k of [...this.buckets.keys()]) if (pred(k)) this.buckets.delete(k);
  }

  get size(): number { return this.buckets.size; }
}
