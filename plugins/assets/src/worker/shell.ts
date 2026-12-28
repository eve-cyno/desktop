// The one way a message from the page reaches the engine, for the Worker (worker.ts) and for the page fallback (pages/worker-client.ts), so both answer alike:
// the message is checked with parseMessage, a bad one gets `bad_message`, an engine fault gets `error/internal`. Nothing here throws.
import { ERR_INTERNAL } from './engine.js';
import { badMessage, parseMessage, type Msg, type WorkerMsg } from './protocol.js';

/** What the shell needs from an engine (ListEngine, or a double in tests). */
export interface MessageHandler { handle(m: Msg): Generator<void, WorkerMsg[], void> }

/** Handles one raw message to its replies. It yields where the engine yields, so the page can run it in slices; the Worker drains it at once. */
export function* handleData(engine: MessageHandler, data: unknown): Generator<void, WorkerMsg[], void> {
  const m = parseMessage(data);
  if (!m) return [badMessage(data)];
  try {
    return yield* engine.handle(m);
  } catch {
    return [{ type: 'error', gen: 'gen' in m ? m.gen : 0, code: ERR_INTERNAL, ...(m.type === 'worth' ? { of: 'worth' as const } : {}) }];
  }
}

/** Runs `handleData` to the end. */
export function runData(engine: MessageHandler, data: unknown): WorkerMsg[] {
  const g = handleData(engine, data);
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}
