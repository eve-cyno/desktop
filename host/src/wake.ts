// Starts a plugin for a window that shows it (a suspended or stopped one). A failed start is logged by error code only and marks the
// plugin crashed so the window shows the crash panel with Restart; a plugin that was switched off meanwhile is not a crash.
export function makeWake(d: {
  restart: (id: string) => Promise<void>;
  state: (id: string) => string | undefined;
  fail: (id: string) => void;
  log: (code: string) => void;
}): (id: string) => Promise<void> {
  return async id => {
    try { await d.restart(id); }
    catch (e) {
      d.log(String((e as { code?: string })?.code ?? 'error'));
      if (d.state(id) !== 'disabled') d.fail(id);
    }
  };
}
