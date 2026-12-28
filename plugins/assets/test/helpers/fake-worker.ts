// A Worker double for the page tests: the real Worker shell (parseMessage + ListEngine) behind the `WorkerLike` surface. Answers arrive as microtasks, the way a
// Worker's messages arrive after the posting task. `die()` raises the Worker's `error` event, which sends the client to its on-page fallback.
import { ListEngine } from '../../src/worker/engine.js';
import { makeShell } from '../../src/worker/worker.js';
import { createQueryRunner, createTreeRunner } from '../../src/worker/runners.js';
import type { WorkerLike } from '../../src/pages/worker-client.js';

export class FakeWorker implements WorkerLike {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessageerror: ((e: unknown) => void) | null = null;
  /** The types of the messages the page posted, in order. */
  readonly posted: string[] = [];
  /** The `conds` of every query the page posted, as JSON text, in order (`null` for a query with none). */
  readonly queries: string[] = [];
  terminated = false;
  private dead = false;
  private readonly shell = makeShell(new ListEngine(createQueryRunner(), createTreeRunner()), (m) => {
    queueMicrotask(() => { if (!this.dead) this.onmessage?.({ data: m }); });
  });

  postMessage(m: unknown): void {
    if (this.dead) return;
    this.posted.push((m as { type?: string }).type ?? '?');
    if ((m as { type?: string }).type === 'query') this.queries.push(JSON.stringify((m as { conds?: unknown }).conds ?? null));
    this.shell(m);
  }
  terminate(): void { this.terminated = true; this.dead = true; }
  /** The Worker crashes: nothing more is answered and `onerror` fires. */
  die(): void { this.dead = true; this.onerror?.(new Error('worker crashed')); }
}
