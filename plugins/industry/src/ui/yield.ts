// Gives the event loop a turn: a plan's work on the page is cut into tasks, so a click or a frame gets in between them.

/** Resolves in a new task: `scheduler.yield` where the browser has it, else a message posted to ourselves (no timer clamp). */
export function yieldTask(): Promise<void> {
  const s = (globalThis as { scheduler?: { yield?(): Promise<void> } }).scheduler;
  if (typeof s?.yield === 'function') return s.yield();
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
    ch.port2.postMessage(null);
  });
}
