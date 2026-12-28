// A fake clock for the app tests: timers fire only when `advance` passes them.
export function clock() {
  let now = 0; let seq = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    set: (fn: () => void, ms: number): number => { const id = seq++; timers.set(id, { at: now + ms, fn }); return id; },
    clear: (id: number): void => { timers.delete(id); },
    advance: (ms: number): void => { const end = now + ms; for (;;) { const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!next) break; now = next[1].at; timers.delete(next[0]); next[1].fn(); } now = end; },
    now: (): number => now,
    pending: () => timers.size,
  };
}
