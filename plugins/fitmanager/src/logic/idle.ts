// The idle queue: engine calls that nobody waits for run here, at most `maxInFlight` at once (default 4).
// A waiting 'now' task starts before any waiting 'idle' task; each kind is first come first served. The cap holds for 'now' too.
import type { Priority } from '../engine/types.js';

export interface IdleQueue {
  run<T>(task: () => Promise<T>, priority: Priority): Promise<T>;
  inFlight(): number;
  pending(): number;
  peak(): number;
}

export function createIdleQueue(o: { maxInFlight?: number } = {}): IdleQueue {
  const max = o.maxInFlight ?? 4;
  const waiting: Record<Priority, Array<() => void>> = { now: [], idle: [] };
  let running = 0;
  let peak = 0;

  const pump = (): void => {
    while (running < max) {
      const next = waiting.now.shift() ?? waiting.idle.shift();
      if (!next) return;
      next();
    }
  };

  return {
    run<T>(task: () => Promise<T>, priority: Priority): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting[priority].push(() => {
          running++;
          peak = Math.max(peak, running);
          const done = (): void => { running--; pump(); };
          let p: Promise<T>;
          try { p = task(); } catch (e) { p = Promise.reject(e); }
          p.then(resolve, reject).finally(done);
        });
        pump();
      });
    },
    inFlight: () => running,
    pending: () => waiting.now.length + waiting.idle.length,
    peak: () => peak,
  };
}

/** Row badges are validated a few at a time. */
export function batchesOf<T>(items: T[], size = 5): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
