// One hotkey press must make one focus change (FC rule), however long the key is held. OS key repeat re-delivers
// the trigger (X11 grab: yes; Windows RegisterHotKey without MOD_NOREPEAT: yes), so after a trigger the gate stays
// closed until the key is up. The key state is only read, never injected.
//
// Safety net: the gate also re-opens `timeoutMs` after the LAST trigger it swallowed. Auto-repeat keeps renewing that
// deadline while the key is held, so a long hold stays one press even if the key state cannot be read; a hung or
// failing reader costs at most `timeoutMs` after the key is released, never a stuck hotkey. Neither the reader nor
// the action is waited for past the deadline.
export type Gate = { trigger(run: () => Promise<void>): { fired: boolean; settled: Promise<void> } };

export function createRepeatGate(o: {
  isDown: () => Promise<boolean>;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  pollMs?: number;
  timeoutMs?: number;
}): Gate {
  const pollMs = o.pollMs ?? 50, timeoutMs = o.timeoutMs ?? 2000;
  let open = true;
  let deadline = 0;
  return {
    trigger(run) {
      deadline = o.now() + timeoutMs; // every trigger, swallowed or not, renews the deadline
      if (!open) return { fired: false, settled: Promise.resolve() };
      open = false;
      void (async () => run())().catch(() => {});
      const settled = (async () => {
        for (;;) {
          const remaining = deadline - o.now();
          if (remaining <= 0) break;
          // Unreadable key state counts as "still down" until the deadline.
          const read = (async () => o.isDown())().catch(() => true);
          const r = await Promise.race([read, o.wait(remaining).then(() => 'deadline' as const)]);
          if (r === false) break;
          if (r === true) await o.wait(pollMs);
          // 'deadline': loop again; the deadline may have been renewed meanwhile
        }
        open = true;
      })();
      return { fired: true, settled };
    },
  };
}
