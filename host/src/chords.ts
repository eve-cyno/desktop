// Hotkey chords. A chord is tokens joined by `+`, case-insensitive: any of the modifiers Control (alias Ctrl), Alt and Shift, each
// at most once, and exactly one key from F1-F24, A-Z, 0-9 and Num0-Num9. A letter or a top-row digit needs a modifier; an F key and a
// numpad key do not (`Num5` alone is a chord). `Super` and modifier-only chords are not chords. Pure (no Electron, no platform calls).
//
// Num0-Num9 are the keypad digits as the keypad sends them with NumLock on, and nothing else: VK_NUMPAD0-9 (0x60-0x69) for RegisterHotKey,
// keysyms KP_0-KP_9 (0xffb0-0xffb9) for the X11 grab and the key-state reads, `KP_<n>` on the portal (that spelling is not yet
// confirmed on a real desktop session). The keypad's other keys (decimal, separator, operators, Enter) and its NumLock-off meanings (arrows, Home, End,
// PgUp, PgDn, Insert, Clear/Begin) are never registered for a chord. A numpad chord fires with NumLock on; with NumLock off the key
// goes to the focused window, on purpose:
// - Windows: the keypad sends VK_CLEAR, VK_UP and so on, which RegisterHotKey(VK_NUMPAD<n>) does not match; the key reaches the game
//   as usual. Shift with a keypad digit while NumLock is on makes Windows send the NumLock-off key (with Shift released), so a
//   `Shift+Num<n>` chord does not fire there (reasoned from the Windows keyboard rules; no Windows run yet).
// - X11: Electron's grab holds the keycode with and without NumLock (measured 2026-10-23 under Xvfb, XKB evdev/us: with NumLock off
//   the key reached no window and nothing fired), so a keypad chord is cynod's grab instead (`hotkeys.keypadGrabs`, hotkeys.ts): the
//   keycode only in states that hold the NumLock modifier. docs/platform-notes.md has both measurements.

export type KeyName = `F${number}` | `Num${number}` | string;
export type Chord = { ctrl: boolean; alt: boolean; shift: boolean; key: KeyName };

const KEY = /^(?:F([1-9]|1\d|2[0-4])|([A-Z])|(\d)|NUM(\d))$/;

/** The key of one token (already upper-cased), or null. */
function keyOf(t: string): KeyName | null {
  const m = KEY.exec(t);
  if (!m) return null;
  if (m[1]) return `F${m[1]}`;
  if (m[2]) return m[2];
  if (m[3]) return m[3];
  return `Num${m[4]}`;
}

/** The chord a string spells, or null when it is not one. */
export function parseChord(s: string): Chord | null {
  if (typeof s !== 'string' || s.length === 0 || s.length > 64) return null;
  const c: Chord = { ctrl: false, alt: false, shift: false, key: '' };
  let key: KeyName | null = null;
  for (const raw of s.split('+')) {
    const t = raw.trim().toUpperCase();
    if (t === 'CONTROL' || t === 'CTRL') { if (c.ctrl) return null; c.ctrl = true; continue; }
    if (t === 'ALT') { if (c.alt) return null; c.alt = true; continue; }
    if (t === 'SHIFT') { if (c.shift) return null; c.shift = true; continue; }
    const k = keyOf(t);
    if (k === null || key !== null) return null; // an unknown token (Super, ...) or a second key
    key = k;
  }
  if (key === null) return null;
  c.key = key;
  if (!isF(key) && !isNum(key) && !c.ctrl && !c.alt && !c.shift) return null; // letters and top-row digits need a modifier (numpad keys do not)
  return c;
}

/** `Control+Alt+Shift+Key`, in that order: the identity of a chord. */
export function canonical(c: Chord): string {
  return [c.ctrl ? 'Control' : '', c.alt ? 'Alt' : '', c.shift ? 'Shift' : '', c.key].filter(Boolean).join('+');
}

/** The Electron accelerator: `Num0` is `num0`. */
export function accelerator(c: Chord): string {
  return canonical({ ...c, key: c.key.startsWith('Num') ? c.key.toLowerCase() : c.key });
}

const isF = (k: KeyName): boolean => /^F\d/.test(k);
const isNum = (k: KeyName): boolean => /^Num\d$/.test(k);
/** A keypad digit (Num0-Num9): on X11 cynod grabs it (with NumLock on only), never Electron. */
export const isNumpadKey = isNum;
const num = (k: KeyName, prefix: string): number => Number(k.slice(prefix.length));

/** The X11 keysym of the key. */
export function keysym(k: KeyName): number {
  if (isF(k)) return 0xffbe + num(k, 'F') - 1;
  if (k.startsWith('Num')) return 0xffb0 + num(k, 'Num');
  if (k >= 'A' && k <= 'Z') return 0x61 + k.charCodeAt(0) - 0x41;
  return 0x30 + Number(k);
}

/** The Windows virtual-key code of the key. */
export function vk(k: KeyName): number {
  if (isF(k)) return 0x70 + num(k, 'F') - 1;
  if (k.startsWith('Num')) return 0x60 + num(k, 'Num');
  if (k >= 'A' && k <= 'Z') return k.charCodeAt(0);
  return 0x30 + Number(k);
}

export const MOD_ALT = 0x1, MOD_CONTROL = 0x2, MOD_SHIFT = 0x4, MOD_NOREPEAT = 0x4000;

/** `RegisterHotKey` modifiers; MOD_NOREPEAT is always set (one WM_HOTKEY per press). */
export function win32Mods(c: Chord): number {
  return (c.alt ? MOD_ALT : 0) | (c.ctrl ? MOD_CONTROL : 0) | (c.shift ? MOD_SHIFT : 0) | MOD_NOREPEAT;
}

/** The portal's `preferred_trigger`: `CTRL+ALT+SHIFT+F9`. Letters are lower case and numpad keys `KP_n`, as XKB names them. */
export function portalTrigger(c: Chord): string {
  const key = c.key.startsWith('Num') ? `KP_${c.key.slice(3)}` : c.key.length === 1 && c.key >= 'A' ? c.key.toLowerCase() : c.key;
  return [c.ctrl ? 'CTRL' : '', c.alt ? 'ALT' : '', c.shift ? 'SHIFT' : '', key].filter(Boolean).join('+');
}
