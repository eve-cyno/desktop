// Message shapes between the page (client.ts) and the Worker (worker.js). Types only: this file emits no code.

/** The fields of MANIFEST.json the client compares with `engine.ready` (the build writes the file next to the module). */
export interface DogmaManifest {
  engineProtocol: number;
  engineVersion: string;
  sdeVersion: string;
  hashVersion: number;
}

/** Why the Worker or the engine is gone (the client adds `manifest` and `disposed`). */
export type FatalReason = 'compile' | 'start' | 'engine';

/** The data of the `engine.ready` event (the solver figures are additive fields). */
export interface ReadyData {
  protocol: number;
  version: string;
  sdeVersion: string;
  hashVersion: number;
  [figure: string]: unknown;
}

export type ToWorker = { t: 'req'; id: number; line: string };

export type FromWorker =
  | { t: 'ready'; data: ReadyData; memBytes: number }
  | { t: 'res'; id: number; line: string; memBytes: number }
  /** `dogmaHandle` rejected: `reason` is the bridge's Error message ("busy", "fatal", "closed", "bad_line") or another text. */
  | { t: 'fail'; id: number; reason: string }
  | { t: 'fatal'; reason: FatalReason };

/** The part of a Worker the client uses (the fake of the tests implements it too). */
export interface WorkerLike {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}
