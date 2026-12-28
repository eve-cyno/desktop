// Message shapes between the page (client.ts) and the Worker (worker.js). Types only: this file emits no code.
// The line serializer (serializeParams) and parser (parseLine) live in client.ts, so client.js ships as one file with no import.

/** Why the Worker or the engine is gone. */
export type FatalReason = 'compile' | 'start' | 'engine';

export type ToWorker = { t: 'req'; id: number; line: string };

export type FromWorker =
  | { t: 'ready'; memBytes: number }
  | { t: 'res'; id: number; line: string; memBytes: number }
  /** `industryHandle` rejected: `reason` is the thrown message. */
  | { t: 'fail'; id: number; reason: string; memBytes?: number }
  | { t: 'fatal'; reason: FatalReason };

/** The part of a Worker the client uses (the fake of the tests implements it too). */
export interface WorkerLike {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}
