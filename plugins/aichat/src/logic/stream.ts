// The page has one `ai.onEvent` handler and no way to take it off, so this adapter owns it and routes events to the stream that asked for them.
// Pure: it talks to the AiNamespace it is given and nothing else.
import type { AiChatRequest, AiEvent, AiNamespace } from '@eve-cyno/plugin-api';

export type AiStream = { id: string; events: AsyncIterable<AiEvent>; abort(): Promise<void> };

/** The events of one stream, waiting for the iterator. A failed `chat` is kept here and thrown by the iterator, once. */
class Route {
  private buf: AiEvent[] = [];
  private wake: (() => void) | null = null;
  failure: { error: unknown } | null = null;
  ended = false;

  push(e: AiEvent): void { this.buf.push(e); this.notify(); }
  fail(error: unknown): void { this.failure = { error }; this.notify(); }
  private notify(): void { const w = this.wake; this.wake = null; w?.(); }

  async next(): Promise<AiEvent> {
    for (;;) {
      if (this.failure) throw this.failure.error;
      const e = this.buf.shift();
      if (e) return e;
      await new Promise<void>((r) => { this.wake = r; });
    }
  }
}

let counter = 0;
/** [A-Za-z0-9_-]{1,64}, the host's rule; unique among this page's streams by the counter. */
const defaultId = (): string => `s${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export class AiStreams {
  private routes = new Map<string, Route>();

  /** Open routes; a test reads it to see that an ended or failed stream leaves none behind. */
  get routeCount(): number { return this.routes.size; }

  constructor(private ai: Pick<AiNamespace, 'chat' | 'abort' | 'onEvent'>, private newId: () => string = defaultId) {
    ai.onEvent((e) => {
      const r = this.routes.get(e?.id); // an id this page did not open (or one that has ended) is not ours
      if (!r) return;
      r.push(e);
      // The route is dropped here. If the host never ends an aborted stream, it stays in the map until the page unloads (accepted: two streams at most).
      if (e.type === 'end') { r.ended = true; this.routes.delete(e.id); }
    });
  }

  /**
   * Starts a stream. `chat` is called once. A rejection of `chat` (bad_params for a reused id, rate_limited for a third open stream) is thrown by the
   * iterator, with the host's own error, so the caller can tell it from a provider failure, which always arrives as `error` then `end`.
   * The iterator ends after the `end` event; leaving it early aborts the stream.
   * `req.gesture` (API 1.23.0, a gesture grant) passes through to `chat` as given; this adapter never reads, keeps or logs it.
   */
  open(req: Omit<AiChatRequest, 'id'>): AiStream {
    const id = this.newId();
    const route = new Route();
    let started: Promise<boolean>;
    if (this.routes.has(id)) {
      // A reused id: only the new stream fails (what the host would answer); the open one, and its route, are not touched.
      route.fail(Object.assign(new Error('stream id already in use'), { code: 'bad_params' }));
      started = Promise.resolve(false);
    } else {
      this.routes.set(id, route); // before `chat`, so no event can arrive unrouted
      let call: Promise<true>;
      try { call = this.ai.chat({ ...req, id }); } catch (e) { call = Promise.reject(e); }
      started = call.then(() => true, (e: unknown) => { route.fail(e); if (this.routes.get(id) === route) this.routes.delete(id); return false; });
    }

    let aborted = false;
    // Once, and not after the end or a failed start: the host has no stream to close then. It never throws; a stream the host lost ends by itself.
    const abort = async (): Promise<void> => {
      if (aborted || route.ended || route.failure) return;
      aborted = true;
      try { if (await started) await this.ai.abort({ id }); } catch { /* nothing left to close */ }
    };

    const iterate = async function* (): AsyncGenerator<AiEvent> {
      try {
        for (;;) {
          const e = await route.next();
          yield e;
          if (e.type === 'end') return;
        }
      } finally {
        if (!route.ended) void abort();
      }
    };
    return { id, events: iterate(), abort };
  }
}
