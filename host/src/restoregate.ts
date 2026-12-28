// On a hidden start (`--hidden`, startHidden): pop-outs are not reopened until the main window is first opened. The gate runs
// `restore` once, at the first `mainOpened()`; a visible start opens the main window at once, so it restores at once.
export function restoreGate(restore: () => void): { mainOpened(): void } {
  let done = false;
  return { mainOpened: () => { if (done) return; done = true; restore(); } };
}
