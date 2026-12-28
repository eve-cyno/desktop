// The list Worker: a thin shell around ListEngine. Every message is checked with parseMessage; a bad one gets a `bad_message`
// answer. Nothing here throws: an engine fault becomes an `error` answer, so one bad message cannot stop the Worker.
import { ListEngine } from './engine.js';
import type { WorkerMsg } from './protocol.js';
import { createQueryRunner, createTreeRunner } from './runners.js';
import { runData, type MessageHandler } from './shell.js';

export type Post = (m: WorkerMsg, transfer: Transferable[]) => void;

/** The one `onmessage` of the Worker, with the post function injected (tests pass a recorder). Messages run one after another, each to the end. */
export function makeShell(engine: MessageHandler, post: Post): (data: unknown) => void {
  return (data: unknown): void => {
    for (const r of runData(engine, data)) {
      try { post(r, transferList(r)); } catch { /* the page is gone; nothing to tell */ }
    }
  };
}

/** The buffers of an answer that can move without a copy: only `ready` carries typed arrays. */
function transferList(r: WorkerMsg): Transferable[] {
  return r.type === 'ready' ? [r.packIndex.stationIds.buffer, r.packIndex.systemIds.buffer, r.packIndex.shipOrContainerTypeIds.buffer] : [];
}

// Start only inside a dedicated Worker (the module is also imported by tests).
const scope = globalThis as unknown as { WorkerGlobalScope?: unknown; postMessage?: (m: unknown, t: Transferable[]) => void; onmessage?: unknown };
if (typeof scope.WorkerGlobalScope === 'function' && typeof scope.postMessage === 'function') {
  const post = scope.postMessage.bind(scope);
  const shell = makeShell(new ListEngine(createQueryRunner(), createTreeRunner()),(m, t) => post(m, t));
  scope.onmessage = (e: { data: unknown }): void => shell(e.data);
}
