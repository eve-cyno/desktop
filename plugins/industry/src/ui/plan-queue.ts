// The plan scheduler of Build or buy: the engine answers one request at a time, so a finish-date plan sent early makes the
// next click wait. Foreground jobs (the plan the player is waiting for) start at once; background jobs (finish dates) start one at a time,
// only while no foreground job runs, nothing is held and the player has been idle for idleMs. A foreground job so waits behind at most one
// background job. A job that has started always runs to its end: its plan is cached under its key, and often is the one the next click needs.
// Pure: no DOM, no engine import, the timers come in.

export const BG_IDLE_MS = 200;
/** A background job's answer for "a foreground job goes first, start me again": see `bg`. */
export const AGAIN: unique symbol = Symbol('again');

export interface PlanQueueDeps {
  setTimer(fn: () => void, ms: number): unknown; clearTimer(h: unknown): void; idleMs?: number;
  /** Which queued background job starts next, as an index of their keys (in the order they were queued); asked at each start, for never less than two. Without it: the first. */
  pick?(keys: ReadonlyArray<string | undefined>): number;
}

export interface PlanQueue {
  /** Foreground job: starts at once, also from inside another job. Background starts wait until every foreground job has settled and idleMs has passed. */
  fg<T>(job: () => Promise<T>): Promise<T>;
  /** Stop background starts now (a decision armed the debounce). Only release() ends it: a foreground job that settles does not, because a newer decision may still be waiting for its debounce. */
  hold(): void;
  /** End the hold, whoever took it: holds do not stack. */
  release(): void;
  /** New generation: queued background jobs of older generations resolve null and never start. Returns the new generation (the first is 0). */
  bump(): number;
  /**
   * Background job, started when its turn comes (`key` names it for `pick`). Null when it was dropped before it started (bump, dispose) or its generation is not the current one.
   * A job that answers AGAIN goes back to the front of the queue, uncounted, and is started again when its turn comes.
   * A job that never settles blocks every later background job, also after a bump: the caller must bound its job with a timeout.
   */
  bg<T>(gen: number, job: () => Promise<T | typeof AGAIN>, key?: string): Promise<T | null>;
  /** fg: running. bg: queued or running. bgDone of bgTotal: the progress of the current batch, which a bump or the first job after an empty queue starts anew. */
  pending(): { fg: number; bg: number; bgDone: number; bgTotal: number };
  /** Calls back after each change of pending(). Returns the function that removes the listener. */
  on(cb: () => void): () => void;
  /** Queued background jobs resolve null and none starts again; running jobs and later foreground jobs still settle. */
  dispose(): void;
}

export function planQueue(deps: PlanQueueDeps): PlanQueue {
  const idleMs = deps.idleMs ?? BG_IDLE_MS;
  const listeners = new Set<() => void>();
  let queue: Array<{ key: string | undefined; start: () => void; drop: () => void }> = [];
  let gen = 0;
  let fgRunning = 0;
  let bgRunning = false;
  let bgDone = 0;
  let bgTotal = 0;
  let held = false;
  let idle: { h: unknown } | null = null;
  let disposed = false;

  // Always the last step of a change: a listener may call back into the queue, and one that throws must not break a job.
  const changed = (): void => { for (const cb of [...listeners]) try { cb(); } catch (e) { console.error('industry: a plan queue listener failed', e); } };
  const stopIdle = (): void => { if (idle !== null) { deps.clearTimer(idle.h); idle = null; } };
  // A timer that ends under a hold or a foreground job starts nothing (next() looks), and the end of either arms a new one.
  const startIdle = (): void => {
    stopIdle();
    if (disposed) return;
    idle = { h: deps.setTimer(() => { idle = null; next(); }, idleMs) };
  };
  const next = (): void => {
    if (bgRunning || held || fgRunning > 0 || idle !== null) return;
    const i = queue.length > 1 ? deps.pick?.(queue.map((x) => x.key)) ?? 0 : 0;
    queue.splice(i, 1)[0]?.start();
  };
  const dropQueued = (): void => { const old = queue; queue = []; for (const j of old) j.drop(); };

  return {
    async fg(job) {
      fgRunning++;
      try {
        const p = job();
        changed();
        return await p;
      } finally {
        fgRunning--;
        startIdle();
        changed();
      }
    },
    hold() { held = true; },
    release() { if (held) { held = false; startIdle(); } },
    bump() {
      gen++;
      bgDone = 0;
      bgTotal = 0;
      dropQueued();
      changed();
      return gen;
    },
    bg<T>(g: number, job: () => Promise<T | typeof AGAIN>, key?: string): Promise<T | null> {
      if (disposed || g !== gen) return Promise.resolve(null);
      return new Promise<T | null>((resolve, reject) => {
        const run = async (): Promise<void> => {
          bgRunning = true;
          let again = false;
          try {
            const r = await job();
            if (r !== AGAIN) resolve(r);
            else if (g === gen && !disposed) again = true;
            else resolve(null);
          } catch (e) { reject(e); }
          bgRunning = false;
          if (again) queue.unshift(entry);
          else if (g === gen) bgDone++;
          next();
          changed();
        };
        const entry = { key, start: () => { void run(); }, drop: () => { resolve(null); } };
        if (!bgRunning && queue.length === 0) { bgDone = 0; bgTotal = 0; }
        bgTotal++;
        queue.push(entry);
        next();
        changed();
      });
    },
    pending: () => ({ fg: fgRunning, bg: queue.length + (bgRunning ? 1 : 0), bgDone, bgTotal }),
    on(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    dispose() {
      disposed = true;
      listeners.clear();
      stopIdle();
      dropQueued();
    },
  };
}
