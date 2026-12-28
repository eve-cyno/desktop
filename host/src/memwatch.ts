// Memory pressure (pure): the fraction of memory still available, and which plugins to suspend when it is low.
// The readers are injected: `readMeminfo` returns /proc/meminfo (Linux), `sysinfo` is process.getSystemMemoryInfo() (kB).

/** Below this share of available memory the idle tick suspends hidden plugins. */
export const PRESSURE = 0.10;

/** Available memory as a share of the total, or null when it cannot be read (a read failure means no pressure). */
export function availableFraction(platform: NodeJS.Platform, readMeminfo: () => string,
                                  sysinfo: () => { total: number; free: number }): number | null {
  try {
    let avail: number, total: number;
    if (platform === 'linux') {
      const text = readMeminfo();
      const kb = (key: string): number => {
        const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
        if (!m) throw new Error('missing field');
        return Number(m[1]);
      };
      avail = kb('MemAvailable'); total = kb('MemTotal');
    } else {
      const s = sysinfo();
      avail = s.free; total = s.total;
    }
    if (!Number.isFinite(avail) || !Number.isFinite(total) || total <= 0 || avail < 0) return null;
    return avail / total;
  } catch { return null; }
}

/**
 * The plugins to suspend under pressure: running, not shown, not held, and either not `background` or a `background` plugin whose manifest says
 * `suspendUnderPressure` and whose view the host has seen hidden for the idle period (`idle`; plugins.ts). Other background plugins are never victims.
 */
export function pressureVictims(plugins: { id: string; state: string; background: boolean; shown: boolean; held: boolean; releasable?: boolean; idle?: boolean }[]): string[] {
  return plugins.filter(p => p.state === 'running' && !p.shown && !p.held && (!p.background || (p.releasable === true && p.idle === true))).map(p => p.id);
}
