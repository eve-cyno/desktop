// Flush-on-exit wiring (no Electron import, so it is unit-tested with EventEmitter fakes). Plugin storage is written
// lazily, so every way the session can end must reach `flush` first:
//  - `before-quit` (app.quit(), window-all-closed, and a quit signal in a test mode; the product's signals go through quitApp's exit helper);
//  - powerMonitor `shutdown` (a backup on Linux, where the session can end without a before-quit);
//  - `session-end` (Windows logoff or shutdown) of EVERY window the host creates, not only the main one.
// app.exit() fires none of these: the host's exit helper flushes itself.
// `onSessionEnd` (the updater) hears the two session ends, `shutdown` and `session-end`, before the flush: no install then, since a
// detached installer killed by the logoff would leave a broken install. A plain quit (before-quit) is not a session end.
type Emitter = { on(event: string, fn: (...args: any[]) => void): unknown };
type Win = Emitter;

export function wireFlushOnExit(app: Emitter, powerMonitor: Emitter, getWindows: () => Win[], flush: () => void, onSessionEnd?: () => void): void {
  const ending = (): void => { try { onSessionEnd?.(); } catch { /* the flush still runs */ } flush(); };
  app.on('before-quit', () => flush());
  powerMonitor.on('shutdown', ending);
  const seen = new WeakSet<object>();
  const attach = (w: Win): void => {
    if (seen.has(w)) return;
    seen.add(w);
    w.on('session-end', ending);
  };
  const attachAll = (): void => { for (const w of getWindows()) attach(w); };
  attachAll();
  // BrowserWindow announces itself (the window is the event's second argument, attached even if getWindows does not list it
  // yet); a BaseWindow does not, but it gets a web contents (a view) right after it is created.
  app.on('browser-window-created', (_e: unknown, w?: Win) => { if (w) attach(w); attachAll(); });
  app.on('web-contents-created', attachAll);
}
