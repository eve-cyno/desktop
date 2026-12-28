// Click shortcuts: which menu entry a modifier click on a system runs, and the pure pick decision.
import type { MenuEntry, ClickBinding } from './menu.js';

/** The modifiers and button held at the press. Only the primary button (0) can carry a shortcut. */
export interface ClickMods { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean; button: number }

/** What a click does: the plain pick (navigate or pin), nothing, or run a menu entry (never navigates or pins). */
export type PickDecision = { kind: 'pick' } | { kind: 'none' } | { kind: 'entry'; entryId: string };

function binding(m: ClickMods): ClickBinding | null {
  if (m.button !== 0 || m.alt || m.meta) return null;   // Alt, Meta and the other buttons are unassigned; Ctrl+Alt, Shift+Alt and any set with Meta stay plain
  if (m.ctrl && m.shift) return 'ctrl+shift';
  if (m.ctrl) return 'ctrl';
  if (m.shift) return 'shift';
  return null;
}

/** The entry whose `click` matches the modifier set, or null. */
export function shortcutFor(m: ClickMods, entries: readonly MenuEntry[]): MenuEntry | null {
  const b = binding(m);
  return b ? entries.find(e => e.click === b) ?? null : null;
}

/** `hit`: the click landed on a system. `on`: the clickShortcuts setting. */
export function decidePick(m: ClickMods, hit: boolean, entries: readonly MenuEntry[], on: boolean): PickDecision {
  if (!on) return { kind: 'pick' };
  const e = shortcutFor(m, entries);
  if (!e) return { kind: 'pick' };
  return hit ? { kind: 'entry', entryId: e.id } : { kind: 'none' };
}
