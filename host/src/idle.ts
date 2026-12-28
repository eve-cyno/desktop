// Idle tracking for plugin suspension. Pure (no Electron). A plugin counts as touched when its page becomes ready and on
// every message it sends; a plugin with no record (never started, or forgotten) is never reported idle.
export const IDLE_MS = 1_800_000; // 30 minutes

export class IdleTracker {
  private last = new Map<string, number>();
  constructor(private now: () => number = () => performance.now()) {} // monotonic: a clock change never suspends or keeps a plugin

  touch(pluginId: string): void { this.last.set(pluginId, this.now()); }
  forget(pluginId: string): void { this.last.delete(pluginId); }

  /** Of `ids`, those with no activity for IDLE_MS that `isHeld` does not hold (subscriptions, overlays, slots, hotkeys, calls in flight). */
  idle(ids: string[], isHeld: (id: string) => boolean): string[] {
    const t = this.now();
    return ids.filter(id => { const l = this.last.get(id); return l !== undefined && t - l >= IDLE_MS && !isHeld(id); });
  }
}
