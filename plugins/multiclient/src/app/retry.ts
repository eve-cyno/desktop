// `rate_limited` is the host's cap of 100 calls a second per plugin, shared by all its pages: ten overlay pages and the main page can use it up together
// (a start, a profile switch). It is transient, so the main page asks such a call again after a short wait. One scheme for the main page: the Store's storage
// calls, the start's window reads, the app settings, a hotkey `register` and (as later passes) a visibility update. Two callers keep their own bounds on
// top of the same idea: a hotkey press (only inside its gesture credit, app/hotkeys.ts) and the overlay page (capped rounds, pages/overlay.ts). The badge
// page asks its start's `overlays.self()` again with these waits and no last try (the last wait repeats): a badge that gave up would never draw.

/** The waits before each new try; the refusal after the last one is the caller's. About 4.7 s in all (7 s with the random extra). */
export const RATE_BACKOFF_MS: readonly number[] = [150, 300, 600, 1200, 2400];

/** The host's error code, or 'error' when the error carries none. */
export const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' && c !== '' ? c : 'error'; };
export const isLimited = (e: unknown): boolean => codeOf(e) === 'rate_limited';
/** `ms` plus up to 50 % more at random: callers that were refused together do not all ask again at one moment. */
export const jitter = (ms: number): number => Math.round(ms * (1 + Math.random() / 2));

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise<void>((r) => { setTimeout(r, ms); });

/** One host call, asked again (RATE_BACKOFF_MS, jittered) while the host answers `rate_limited`; any other error, or the refusal after the last wait, goes to
 *  the caller. With `alive`, a retry is not made once it says false (after the wait): that throws `cancelled`. */
export async function askAgain<T>(op: () => Promise<T>, o: { sleep?: Sleep; alive?: () => boolean } = {}): Promise<T> {
  const sleep = o.sleep ?? realSleep;
  for (let n = 0; ; n++) {
    try { return await op(); } catch (e) {
      if (!isLimited(e) || n >= RATE_BACKOFF_MS.length) throw e;
      await sleep(jitter(RATE_BACKOFF_MS[n]));
      if (o.alive !== undefined && !o.alive()) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
    }
  }
}
