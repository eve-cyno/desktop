// Waits until a page's webContents is destroyed. `webContents.close()` only asks, so anything that clears the page's data waits for `destroyed`
// first. Defence in depth: measured on Electron 44 (Linux), `close()` runs no unload or page-hide handler that can persist a
// write, so the wait also covers a later change of that. Pure (no Electron).
export type Closable = {
  isDestroyed(): boolean;
  once(event: 'destroyed', fn: () => void): unknown;
  removeListener(event: 'destroyed', fn: () => void): unknown;
};

/** Longest wait for a page to go (ms). A page that is still there after it is logged by code and the caller goes on. */
export const DESTROY_WAIT_MS = 3000;

/** Resolves when `wc` is destroyed (at once if it already is), or after `ms`; never rejects. Register before calling `close()`. */
export function whenDestroyed(wc: Closable, ms: number = DESTROY_WAIT_MS): Promise<void> {
  if (wc.isDestroyed()) return Promise.resolve();
  return new Promise<void>(resolve => {
    const done = (): void => { clearTimeout(timer); wc.removeListener('destroyed', done); resolve(); };
    const timer = setTimeout(() => { console.warn('PLUGIN_CLOSE_TIMEOUT'); done(); }, ms);
    wc.once('destroyed', done);
  });
}
