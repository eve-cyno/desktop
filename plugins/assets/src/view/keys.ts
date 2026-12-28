// The keyboard map for the shell parts: focus search, Esc order, tab numbers, roving index for tab strip and menu.
// Pure: no DOM. The grid keys (arrows, Home, End, PgUp, PgDn, Space, Shift+Arrow, Ctrl+A, Ctrl+C, Enter, Right, Left, *) belong to view/grid.ts and
// view/tree.ts, and F2 (a custom price) to the grid too. `?` (the shortcuts dialog) and Ctrl+E (the Export menu) are the shell's.
// `resolveKey` answers null for the grid keys.

export type KeyEventLike = {
  key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
};
/** What is open right now; the answer to Esc depends on it. */
export type KeyState = { dialogOpen: boolean; menuOpen: boolean; detailOpen: boolean; searchActive: boolean; exportOpen?: boolean };
export type EscTarget = 'dialog' | 'menu' | 'detail' | 'search' | 'grid';
export type KeyAction = { type: 'focus-search' } | { type: 'tab'; index: number } | { type: 'esc'; target: EscTarget } | { type: 'shortcuts' } | { type: 'export' };

const FIELDS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const isField = (t: KeyEventLike['target']): boolean => !!t && (FIELDS.has((t.tagName ?? '').toUpperCase()) || t.isContentEditable === true);

export function resolveKey(e: KeyEventLike, s: KeyState): KeyAction | null {
  if (e.isComposing) return null;
  const mod = !!(e.ctrlKey || e.metaKey);
  if (e.key === 'Escape') {
    const target: EscTarget = s.dialogOpen ? 'dialog' : s.menuOpen ? 'menu' : s.detailOpen ? 'detail' : s.searchActive ? 'search' : 'grid';
    return { type: 'esc', target };
  }
  // `/`, Ctrl+F, Ctrl+E and Ctrl+1-9 act on the page behind: they do nothing while a dialog or a menu is open
  const covered = s.dialogOpen || s.menuOpen;
  if (e.key === '/' && !mod && !e.altKey && !covered && !isField(e.target)) return { type: 'focus-search' };
  // `?` is Shift+/ on most layouts, so Shift is allowed; in a field it is typed text
  if (e.key === '?' && !mod && !e.altKey && !isField(e.target)) return { type: 'shortcuts' };
  if (mod && !e.altKey && !e.shiftKey) {
    if (!covered && e.key.toLowerCase() === 'f') return { type: 'focus-search' };
    // the open Export menu counts as a dialog, but Ctrl+E still toggles it shut
    if ((!covered || s.exportOpen === true) && e.key.toLowerCase() === 'e') return { type: 'export' };
    if (!covered && /^[1-9]$/.test(e.key)) return { type: 'tab', index: Number(e.key) - 1 };
  }
  return null;
}

/** The index a vertical roving list (tab strip, menu) moves to for a key, or null when the key is not the list's. Up and Down wrap. */
export function rovingIndex(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown': return (index + 1) % count;
    case 'ArrowUp': return (index - 1 + count) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}
