// A manual clock with timers for the adapter tests. Time moves only through advance(); timers fire in due order, each one at its own due time,
// and the microtask/immediate queue is drained after each timer so async handlers (a refresh that awaits a fake) finish before the next one fires.
import { fakeDigestsInFlight } from '../src/engine/fake.js';
import { digestsInFlight } from '../src/logic/inflight.js';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(handle: number | undefined): void;
}

export interface ManualClock extends Clock {
  /** Moves time forward by `ms`, firing every timer that becomes due, in order. Resolves when the work they started has settled. */
  advance(ms: number): Promise<void>;
  /** Lets pending promise work finish without moving time. */
  flush(): Promise<void>;
  /** Timers set and neither fired nor cleared. */
  pending(): number;
  /** Due time of the earliest pending timer, or null. */
  nextAt(): number | null;
}

/** 2026-11-04 12:00:00 UTC. */
export const T0 = Date.UTC(2026, 10, 4, 12, 0, 0);

export function manualClock(start: number = T0): ManualClock {
  let t = start;
  let seq = 0;
  const timers = new Map<number, { at: number; order: number; fn: () => void }>();
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
    // A digest runs on a worker thread; under load it outlasts five ticks. Wait it out, then give its continuation a few ticks.
    while (fakeDigestsInFlight() + digestsInFlight() > 0) await new Promise<void>((r) => setImmediate(r));
    for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
  };
  return {
    now: () => t,
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { at: t + Math.max(0, ms), order: id, fn });
      return id;
    },
    clearTimeout(handle) { if (handle !== undefined) timers.delete(handle); },
    flush,
    pending: () => timers.size,
    nextAt: () => (timers.size === 0 ? null : Math.min(...[...timers.values()].map((x) => x.at))),
    async advance(ms) {
      const target = t + ms;
      for (;;) {
        let next: [number, { at: number; order: number; fn: () => void }] | undefined;
        for (const e of timers) if (e[1].at <= target && (next === undefined || e[1].at < next[1].at || (e[1].at === next[1].at && e[1].order < next[1].order))) next = e;
        if (next === undefined) break;
        timers.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
        await flush();
      }
      t = target;
      await flush();
    },
  };
}
