// The own error guard and the plugin-wide pause state.
import { rateLimitDelayMs } from './backoff.js';

/** 10 failures in 60 s stop new non-user calls for 60 s. A failure counts at the time it is recorded. */
export class ErrorGuard {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly pauseMs: number;
  private failures: number[] = [];
  private until = 0;
  constructor(opts?: { limit?: number; windowMs?: number; pauseMs?: number }) {
    this.limit = opts?.limit ?? 10;
    this.windowMs = opts?.windowMs ?? 60_000;
    this.pauseMs = opts?.pauseMs ?? 60_000;
  }
  recordFailure(at: number): void {
    this.failures.push(at);
    this.failures = this.failures.filter(t => t > at - this.windowMs);
    if (this.failures.length >= this.limit) {
      this.until = Math.max(this.until, at + this.pauseMs);
      this.failures = []; // the failures that tripped the guard do not count again
    }
  }
  /** May a call start now? A user-asked call may always start. */
  allows(now: number, userAsked: boolean): boolean { return userAsked || now >= this.until; }
  /** Time until which non-user calls are blocked (0 = not blocked). */
  blockedUntil(): number { return this.until; }
}

/** Plugin-wide pause: 420 and rate_limited. */
export class PluginPause {
  private end = 0;
  private count = 0;
  /** An answer 420: pause 60 s. Returns the end time. */
  on420(now: number): number { return (this.end = Math.max(this.end, now + 60_000)); }
  /** A rate_limited rejection: pause by the backoff ladder, counting consecutive ones. Returns the end time. */
  onRateLimited(now: number, rand: () => number): number {
    const delay = rateLimitDelayMs(this.count, rand);
    this.count++;
    return (this.end = Math.max(this.end, now + delay));
  }
  /** Any 2xx resets the consecutive count. */
  onSuccess(): void { this.count = 0; }
  active(now: number): boolean { return now < this.end; }
  get until(): number { return this.end; }
  get consecutive(): number { return this.count; }
}
