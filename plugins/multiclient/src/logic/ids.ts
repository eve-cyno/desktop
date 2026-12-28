import type { CharKey, OverlayKey } from './types.js';
import { LIMITS } from './limits.js';

export function isCharKey(s: unknown): s is CharKey {
  return typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
}

/** A CharKey, `login:1` .. `login:<overlays>`, or `other:<8 hex>:1` .. `other:<8 hex>:<overlays>` (a window of another program, row 2). */
export function isOverlayKey(s: unknown): s is OverlayKey {
  if (isCharKey(s)) return true;
  if (typeof s !== 'string') return false;
  const m = /^(?:login|other:[0-9a-f]{8}):([1-9][0-9]{0,2})$/.exec(s);
  return m !== null && Number(m[1]) <= LIMITS.overlays;
}

/** The overlay of a window of another program: `other:` + the FNV-1a 32-bit hash of the lowercased window class + the window's place (1-based) among that class's windows. The class itself never goes into a key. */
export function otherKey(windowClass: string, n: number): OverlayKey {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(windowClass.toLowerCase())) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return `other:${h.toString(16).padStart(8, '0')}:${n}`;
}
export const isOtherKey = (s: string): boolean => s.startsWith('other:');

/** Profile and group ids: short, and safe inside a storage key. */
export function isProfileId(s: unknown): s is string {
  return typeof s === 'string' && /^[A-Za-z0-9_-]{1,16}$/.test(s);
}
