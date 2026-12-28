// The write/restore sequencing of the clipboard test mode (`--test=clipboard`), with the clipboard, the app, the window and the process
// passed in so a Node selftest can drive it with fakes. No Electron import. The test touches the real clipboard of the desktop it runs on.
import { rawFormat } from './clipboard';

export type TestClipboard = {
  readText(): Promise<string>;
  has(format: string): Promise<boolean>;
  writeText(text: string): Promise<void>;
  /** The text and the hint format in one atomic write. */
  writeHinted(text: string, hint: string): Promise<void>;
};
type Prevent = { preventDefault(): void };
export type Emitter = { on(event: string, fn: (e: Prevent) => void): unknown };
export type SessionApi = { writeText(text: string): Promise<void>; writeWithHint(text: string): Promise<void> };

/**
 * Saves the clipboard text, runs `steps`, and writes the text back exactly once on every way out: pass, a failed or throwing step, the
 * timeout, any number of SIGINT/SIGTERM/SIGHUP, a window close, before-quit. Refuses to start (and writes nothing) when the platform has no
 * hint format, the clipboard is unreadable or it carries the hint.
 */
export function clipboardSession(o: {
  clipboard: TestClipboard;
  hint: string | undefined;
  win: Emitter; app: Emitter; proc: { on(event: string, fn: () => void): unknown };
  steps(api: SessionApi): Promise<void>;
  onFinish?: () => void;
  exit(ok: boolean, why: string): void;
  sleep(ms: number): Promise<void>;
  restoreMs?: number;
  timeoutMs?: number;
}): void {
  const { clipboard } = o;
  let saved: string | null = null;
  let finished = false; // the restore has begun: no write starts any more
  let exited = false;   // `exit` has been called: only now may a close or a quit go through
  let touched = false;
  let inflight: Promise<void> = Promise.resolve();
  const restore = async () => {
    await inflight.catch(() => undefined);
    if (!touched || saved === null) return;
    try { await clipboard.writeText(saved); } catch { /* nothing more can be done */ }
  };
  const finish = async (ok: boolean, why = '') => {
    if (finished) return;
    finished = true;
    try { o.onFinish?.(); } catch { /* best effort */ }
    await Promise.race([restore(), o.sleep(o.restoreMs ?? 3000)]);
    exited = true;
    o.exit(ok, why);
  };
  const put = (write: () => Promise<void>): Promise<void> => {
    if (finished) return Promise.reject(new Error('finished'));
    touched = true;
    inflight = write();
    return inflight;
  };
  // Prevented until `exit` runs, also during the restore (finish is idempotent and bounded by the restore timeout, so nothing can hang).
  const guardExit = (e: Prevent) => { if (exited) return; e.preventDefault(); void finish(false, 'closed before the end'); };
  o.win.on('close', guardExit);
  o.app.on('before-quit', guardExit);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) o.proc.on(sig, () => void finish(false, `signal ${sig}`));
  const api: SessionApi = {
    writeText: text => put(() => clipboard.writeText(text)),
    async writeWithHint(text) {
      const hint = o.hint;
      if (hint === undefined) throw new Error('CB-hint-write: no password-manager hint format on this platform');
      await put(() => clipboard.writeHinted(text, hint));
      if (!await clipboard.has(rawFormat(hint))) throw new Error('CB-hint-write: the hint format did not reach the clipboard (the check would prove nothing)');
      if (await clipboard.readText() !== text) throw new Error('CB-hint-write: the text did not reach the clipboard with the hint');
    },
  };
  setTimeout(() => void finish(false, 'timeout'), o.timeoutMs ?? 60_000).unref();
  void (async () => {
    if (o.hint === undefined) throw new Error('CB-no-hint-platform: this platform has no password-manager hint format to test with');
    const t = await clipboard.readText().catch(() => null);
    if (typeof t !== 'string') throw new Error('CB-start-read: the clipboard cannot be read');
    const hinted = await clipboard.has(rawFormat(o.hint)).catch(() => null);
    if (hinted !== false) throw new Error('CB-start-hint: the clipboard carries a password-manager hint (or cannot be asked); clear the password from the clipboard first');
    saved = t;
    if (finished) return;
    await o.steps(api);
    await finish(true);
  })().catch(e => void finish(false, String((e as Error).message ?? e)));
}
