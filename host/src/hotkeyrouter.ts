// Which path carries a chord, and the cross-path dedupe. Pure.
export type HotkeyPath = 'x11' | 'portal' | 'win32';

/**
 * Linux: the X11 grab, unless the setting says `portal` or the grab did not register (`x11Ok` false) while the setting is `auto`.
 * Windows: always RegisterHotKey. `null`: no path (setting `x11` and a failed grab, or another OS).
 */
export function choosePath(platform: NodeJS.Platform, setting: 'auto' | 'x11' | 'portal', x11Ok: boolean): HotkeyPath | null {
  if (platform === 'win32') return 'win32';
  if (platform !== 'linux') return null;
  if (setting === 'portal') return 'portal';
  if (x11Ok) return 'x11';
  return setting === 'auto' ? 'portal' : null;
}

/**
 * A chord is on one path only. If a press still arrives through two (a stale grab, a portal session that outlived a change), the second
 * one within `windowMs` is one press too many: refused. Presses on the same path are the gate's business, not this one's.
 */
export class DedupeRouter {
  private last = new Map<string, { path: HotkeyPath; at: number }>();

  constructor(private now: () => number, private windowMs = 250) {}

  accept(canonical: string, path: HotkeyPath): boolean {
    const t = this.now(), prev = this.last.get(canonical);
    if (prev && prev.path !== path && t - prev.at < this.windowMs) return false;
    this.last.set(canonical, { path, at: t });
    return true;
  }

  forget(canonical: string): void { this.last.delete(canonical); }
}
