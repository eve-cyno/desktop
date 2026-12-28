// The release mode of a hotkey (plugin API 1.29.0, `HotkeyBinding.trigger: 'release'`). The press starts a watch of the chord's own key,
// and the binding fires once, when a read says the key is up again: one event per press however long the key is held, and the release
// is the user's gesture. Only the key state is read (X11: cynod's `keys.down`, Windows: GetAsyncKeyState), and only between the press
// and the release; nothing is injected and no keyboard hook is installed.
//
// - A press while the watch runs (OS auto-repeat) is swallowed, as the repeat gate does.
// - The very first read fails, or does not answer within `firstReadMs`: the release cannot be seen, so the binding fires at once, as a
//   press (`unreadable`). The watch then holds like the repeat gate: closed until a read says up, or `timeoutMs` after the last press
//   it swallowed, so the hold stays one press.
// - A later read that fails counts as "still down".
// - A key held longer than `capMs` fires nothing (`capped`). The watch stays closed until the key is up (or that same repeat deadline),
//   so the long hold never fires later.
export type ReleaseHandlers = { up(): void; unreadable(): void; capped(): void };
export type ReleaseWatch = { trigger(h: ReleaseHandlers): { fired: boolean; settled: Promise<void> } };

/** A key held longer than this fires nothing. */
export const RELEASE_CAP_MS = 10_000;

export function createReleaseWatch(o: {
  isDown: () => Promise<boolean>;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  pollMs?: number;
  capMs?: number;
  firstReadMs?: number;
  timeoutMs?: number;
}): ReleaseWatch {
  const pollMs = o.pollMs ?? 50, capMs = o.capMs ?? RELEASE_CAP_MS, firstReadMs = o.firstReadMs ?? 250, timeoutMs = o.timeoutMs ?? 2000;
  const safe = (f: () => void) => { try { f(); } catch { /* a handler that throws never keeps the watch closed */ } };
  let open = true;
  let deadline = 0;
  return {
    trigger(h) {
      deadline = o.now() + timeoutMs; // every press, swallowed or not, renews the deadline (it bounds a watch that has already answered)
      if (!open) return { fired: false, settled: Promise.resolve() };
      open = false;
      const cap = o.now() + capMs;
      const settled = (async () => {
        let first = true, spent = false; // spent: the watch has answered (unreadable or capped) and only waits for the key to go up
        for (;;) {
          const now = o.now();
          const remaining = (spent ? deadline : first ? now + firstReadMs : cap) - now;
          if (remaining <= 0) {
            if (spent) break;
            spent = true; safe(h.capped);
            continue;
          }
          const read = (async () => o.isDown())().then(v => v, () => 'error' as const);
          const r = await Promise.race([read, o.wait(remaining).then(() => 'timeout' as const)]);
          if (first) {
            first = false;
            if (r === 'error' || r === 'timeout') { spent = true; safe(h.unreadable); continue; }
          }
          if (r === false) { if (!spent) safe(h.up); break; }
          if (r === true || r === 'error') await o.wait(pollMs);
          // 'timeout': loop again; the cap or the (maybe renewed) deadline decides
        }
        open = true;
      })();
      return { fired: true, settled };
    },
  };
}
