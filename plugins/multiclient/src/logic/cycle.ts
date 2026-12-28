// Hotkey cycling. Pure: the next window to focus is derived from the ACTIVE EVE window, never from a press counter.
import type { CharKey, WindowLite } from './types.js';

type Entry = { key: string; id: number };

/** One window per character: the lowest window id for a key. Login and other windows are never clients. */
function clientsByKey(windows: readonly WindowLite[]): Map<string, number> {
  const byKey = new Map<string, number>();
  for (const w of windows) {
    if (w.kind !== 'client' || w.key === null) continue;
    const have = byKey.get(w.key);
    if (have === undefined || w.id < have) byKey.set(w.key, w.id);
  }
  return byKey;
}

/** Index in `ring` to start from, or -1 when `activeIdx` is -1 (the ring is then entered at its first or last entry). */
function step(ring: readonly Entry[], activeIdx: number, dir: 1 | -1, isActive: (e: Entry) => boolean): number | null {
  const n = ring.length;
  if (n === 0) return null;
  if (activeIdx < 0) return ring[dir === 1 ? 0 : n - 1].id;
  for (let i = 1; i <= n; i++) {
    const e = ring[(((activeIdx + dir * i) % n) + n) % n];
    if (!isActive(e)) return e.id;
  }
  return null;
}

/** Window id to focus next, or null when there is nowhere else to go.
 *  Members that are offline or skipped are passed over; characters outside `members` are never returned,
 *  unless `members` is empty: then every client window cycles in window-id order. */
export function nextInCycle(p: { members: CharKey[]; windows: WindowLite[]; activeWindowId: number | null; skipped: ReadonlySet<CharKey>; dir: 1 | -1 }): number | null {
  const { members, windows, activeWindowId, skipped, dir } = p;
  const byKey = clientsByKey(windows);
  const active = activeWindowId === null ? undefined : windows.find((w) => w.id === activeWindowId);

  if (members.length === 0) {
    const ring: Entry[] = windows.filter((w) => w.kind === 'client' && w.key !== null && !skipped.has(w.key)).map((w) => ({ key: w.key as string, id: w.id })).sort((a, b) => a.id - b.id);
    const idx = active === undefined ? -1 : ring.findIndex((e) => e.id === active.id);
    if (idx >= 0) return step(ring, idx, dir, (e) => e.id === active?.id);
    // Active window is not in the ring (login, other, skipped or unknown): enter next to its id so a skipped client still moves on.
    if (active !== undefined && active.kind === 'client') {
      const after = ring.findIndex((e) => e.id > active.id);
      const at = dir === 1 ? (after < 0 ? 0 : after) : (after < 0 ? ring.length : after) - 1;
      return ring.length === 0 ? null : ring[((at % ring.length) + ring.length) % ring.length].id;
    }
    return step(ring, -1, dir, () => false);
  }

  // Order of the group, duplicates dropped; the active key keeps its place even if offline duplicates or skipped.
  const order: CharKey[] = [];
  for (const k of members) if (!order.includes(k)) order.push(k);
  const activeKey = active !== undefined && active.kind === 'client' && active.key !== null && order.includes(active.key) ? active.key : null;
  const eligible = (k: CharKey): boolean => byKey.has(k) && !skipped.has(k);
  if (activeKey === null) {
    const ring: Entry[] = order.filter(eligible).map((k) => ({ key: k, id: byKey.get(k) as number }));
    return step(ring, -1, dir, () => false);
  }
  const from = order.indexOf(activeKey);
  const n = order.length;
  for (let i = 1; i < n; i++) {
    const k = order[(((from + dir * i) % n) + n) % n];
    if (eligible(k)) return byKey.get(k) as number;
  }
  return null;
}

/** Rotates through the login windows in id order; from a non-login window it enters at the first (dir 1) or last (dir -1). */
export function nextLogin(windows: WindowLite[], activeWindowId: number | null, dir: 1 | -1): number | null {
  const ring: Entry[] = windows.filter((w) => w.kind === 'login').map((w) => ({ key: '', id: w.id })).sort((a, b) => a.id - b.id);
  const idx = activeWindowId === null ? -1 : ring.findIndex((e) => e.id === activeWindowId);
  return step(ring, idx, dir, (e) => e.id === activeWindowId);
}

/** A new set with `key` added, or removed when it was there. */
export function toggleSkip(skipped: ReadonlySet<CharKey>, key: CharKey): Set<CharKey> {
  const next = new Set(skipped);
  if (!next.delete(key)) next.add(key);
  return next;
}
