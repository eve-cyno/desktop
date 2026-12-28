// The host chord: Ctrl+K opens the command palette, in the host page and in a plugin view. Pure (no Electron).
// `key` decides: a Latin letter k, either case. `code` decides only when the layout has no Latin letter on that key (Cyrillic, Greek,
// ...), so a layout that puts another Latin letter on the physical K key (Colemak: Ctrl+E) keeps its own shortcut.
export type KeyInput = { key: string; code: string; control: boolean; shift: boolean; alt: boolean; meta: boolean; isAutoRepeat?: boolean };

const LATIN_LETTER = /^[a-z]$/i;

/** Whether the key press is the host chord. A held key (auto-repeat) is never the chord: it fires once. */
export function isHostChord(i: KeyInput): boolean {
  if (!i.control || i.shift || i.alt || i.meta || i.isAutoRepeat === true) return false;
  if (typeof i.key !== 'string') return false;
  return i.key.toLowerCase() === 'k' || (i.code === 'KeyK' && !LATIN_LETTER.test(i.key));
}

/** Whether the key press is Ctrl+K in any repeat state: the plugin must never see it, held or not. */
export function isHostChordKey(i: KeyInput): boolean {
  return isHostChord({ ...i, isAutoRepeat: false });
}
