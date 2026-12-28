// The keyboard path of the route menu: Shift+F10 and the ContextMenu key open it for the pinned system.

/** Shown when the key is pressed with no system pinned or highlighted. */
export const NOTHING_PINNED = 'Find a system first, then press Shift+F10.';

interface KeyLike { key: string; shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }

/** Shift+F10 (no other modifier) or the ContextMenu key. */
export function isMenuKey(e: KeyLike): boolean {
  if (e.key === 'ContextMenu') return true;
  return e.key === 'F10' && !!e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
}

/** The system the key opens the menu for: the pinned one, else the highlighted one, else -1. */
export function menuKeyTarget(pinned: number, highlight: number): number { return pinned >= 0 ? pinned : highlight >= 0 ? highlight : -1; }
