// Recording a chord from a DOM keydown, in the host's chord grammar (HotkeyBinding.chord): Control, Alt and Shift plus exactly one key
// (F1-F24, A-Z, 0-9, Num0-Num9); a letter or digit needs a modifier. Pure; no I/O. The same logic as the Multiclient plugin: plugins share no code.

const MOD_ORDER = ['Control', 'Alt', 'Shift'] as const;

/** The host spelling `Control+Alt+Shift+Key` of a chord, or null when it is not valid. */
export function canonicalChord(s: string): string | null {
  if (typeof s !== 'string') return null;
  const parts = s.split('+').map((x) => x.trim());
  if (parts.some((x) => x === '')) return null;
  const last = parts[parts.length - 1]!;
  let key: string, bare = false;
  let m: RegExpExecArray | null;
  if ((m = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(last)) !== null) { key = `F${m[1]}`; bare = true; }
  else if ((m = /^num([0-9])$/i.exec(last)) !== null) { key = `Num${m[1]}`; bare = true; }
  else if (/^[a-z0-9]$/i.test(last)) key = last.toUpperCase();
  else return null;
  const mods = new Set<string>();
  for (const raw of parts.slice(0, -1)) {
    const mod = raw.toLowerCase() === 'control' || raw.toLowerCase() === 'ctrl' ? 'Control' : raw.toLowerCase() === 'alt' ? 'Alt' : raw.toLowerCase() === 'shift' ? 'Shift' : null;
    if (mod === null || mods.has(mod)) return null;
    mods.add(mod);
  }
  if (mods.size === 0 && !bare) return null;
  return [...MOD_ORDER.filter((x) => mods.has(x)), key].join('+');
}

/** A chord from a DOM keydown. Null for a modifier-only press, auto-repeat, Meta (Super is invalid) or a key outside the grammar. */
export function captureChord(e: { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; repeat: boolean }): string | null {
  if (e.repeat || e.metaKey || typeof e.code !== 'string') return null;
  let key: string;
  let m: RegExpExecArray | null;
  // The host grabs the layout's letter, so a letter comes from `key` when it is a single ASCII letter, otherwise from the physical `code`.
  // Digits and F keys are layout independent in the host: from `code`.
  if ((m = /^Digit([0-9])$/.exec(e.code)) !== null) key = m[1]!;
  else if ((m = /^Numpad([0-9])$/.exec(e.code)) !== null) key = `Num${m[1]}`;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) key = e.code;
  else if (typeof e.key === 'string' && /^[A-Za-z]$/.test(e.key)) key = e.key.toUpperCase();
  else if ((m = /^Key([A-Z])$/.exec(e.code)) !== null) key = m[1]!;
  else return null;
  const parts = [e.ctrlKey ? 'Control' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', key].filter((x) => x !== '');
  return canonicalChord(parts.join('+'));
}
