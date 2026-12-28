// Hotkey logic: the host's chord grammar (HotkeyBinding.chord), binding ids and labels. Pure; no I/O.
import { isCharKey } from './ids.js';
import { LIMITS } from './limits.js';
import type { CharKey, Profile } from './types.js';

export const SUGGESTED = { forward: 'Shift+X', backward: 'Shift+Z' } as const;

// A Map, not an object: user text such as `__proto__` or `constructor` must not find an inherited member.
const MODS = new Map<string, string>([['control', 'Control'], ['ctrl', 'Control'], ['alt', 'Alt'], ['shift', 'Shift']]);
const MOD_ORDER = ['Control', 'Alt', 'Shift'];

/** The canonical key of a chord part, or null. `letter` marks keys that need a modifier. */
function parseKey(s: string): { key: string; bare: boolean } | null {
  let m = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(s);
  if (m !== null) return { key: `F${m[1]}`, bare: true };
  m = /^num([0-9])$/i.exec(s);
  if (m !== null) return { key: `Num${m[1]}`, bare: true };
  if (/^[a-z]$/i.test(s)) return { key: s.toUpperCase(), bare: false };
  if (/^[0-9]$/.test(s)) return { key: s, bare: false };
  return null;
}

/** The host spelling `Control+Alt+Shift+Key` of a chord, or null when it is not a valid chord. Case and surrounding spaces are forgiven. */
export function canonicalChord(s: string): string | null {
  if (typeof s !== 'string') return null;
  const parts = s.split('+').map((x) => x.trim());
  if (parts.length < 1 || parts.some((x) => x === '')) return null;
  const k = parseKey(parts[parts.length - 1]);
  if (k === null) return null;
  const mods = new Set<string>();
  for (const raw of parts.slice(0, -1)) {
    const m = MODS.get(raw.toLowerCase());
    if (m === undefined || mods.has(m)) return null; // Super, an unknown word, a repeated modifier or a second key
    mods.add(m);
  }
  if (mods.size === 0 && !k.bare) return null;
  return [...MOD_ORDER.filter((m) => mods.has(m)), k.key].join('+');
}

const keyOf = (chord: string): string => chord.slice(chord.lastIndexOf('+') + 1);

/** F13-F24: on Linux often no X keysym, so the host cannot grab them. */
export function linuxRisky(chord: string): boolean {
  const c = canonicalChord(chord);
  if (c === null) return false;
  const m = /^F(\d+)$/.exec(keyOf(c));
  return m !== null && Number(m[1]) >= 13;
}

/** A numpad key with Shift never fires on Windows (NumLock turns it into another key). */
export function windowsRisky(chord: string): boolean {
  const c = canonicalChord(chord);
  if (c === null) return false;
  return /^Num[0-9]$/.test(keyOf(c)) && c.split('+').includes('Shift');
}

/** A chord from a DOM keydown. Uses `code`, so the layout and Shift do not change the key. Null for a modifier-only press, auto-repeat,
 *  Meta (Super is invalid) or a key outside the grammar. */
export function captureChord(e: { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; repeat: boolean }): string | null {
  if (e.repeat || e.metaKey || typeof e.code !== 'string') return null;
  let key: string;
  let m: RegExpExecArray | null;
  // The host grabs the layout's letter (VK_A, the keysym of 'a'), so a letter comes from `key` when it is a single ASCII letter;
  // otherwise (Cyrillic, AltGr symbols, dead keys) from the physical `code`. Digits and F keys are layout independent in the host: from `code`.
  if ((m = /^Digit([0-9])$/.exec(e.code)) !== null) key = m[1];
  else if ((m = /^Numpad([0-9])$/.exec(e.code)) !== null) key = `Num${m[1]}`;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) key = e.code;
  else if (typeof e.key === 'string' && /^[A-Za-z]$/.test(e.key)) key = e.key.toUpperCase();
  else if ((m = /^Key([A-Z])$/.exec(e.code)) !== null) key = m[1];
  else return null;
  const parts = [e.ctrlKey ? 'Control' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', key].filter((x) => x !== '');
  return canonicalChord(parts.join('+'));
}

type Entry = { id: string; chord: string; label: string };

const FORMAT_OR_SURROGATE = /[\p{Cf}\p{Cs}]/gu;
const CONTROL_OR_SEPARATOR = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const clean = (s: string): string => String(s).replace(CONTROL_OR_SEPARATOR, ' ').replace(FORMAT_OR_SURROGATE, '').replace(/\s+/g, ' ').trim();

/** `name suffix`, at most LIMITS.nameChars code points: the name is cut, the suffix kept. Never blank (falls back to `id`). */
function label(name: string, suffix: string, id: string): string {
  const sfx = Array.from(clean(suffix));
  const room = Math.max(0, LIMITS.nameChars - sfx.length - 1);
  const n = Array.from(clean(name)).slice(0, room).join('').trim();
  const out = Array.from(clean(n === '' ? suffix : `${n} ${suffix}`)).slice(0, LIMITS.nameChars).join('').trim();
  return out === '' ? Array.from(clean(id)).slice(0, LIMITS.nameChars).join('') || id : out;
}

/** Every configured chord in priority order, with its raw (not yet validated) text. A chord's id carries its index in the profile's list. */
function candidates(p: Profile, names: Record<CharKey, string>): (Entry & { raw: string })[] {
  const out: (Entry & { raw: string })[] = [];
  const add = (id: string, raw: string, name: string, suffix: string): void => { out.push({ id, raw, chord: '', label: label(name, suffix, id) }); };
  p.groups.forEach((g, n) => {
    g.forward.forEach((c, i) => add(`g${n}.f${i}`, c, g.name, 'next'));
    g.backward.forEach((c, i) => add(`g${n}.b${i}`, c, g.name, 'previous'));
  });
  // Host groups the user gave hotkeys: the id carries the host group id, never a position, and the label the stored name, so the list depends on the stored profile only.
  for (const e of p.linked ?? []) {
    e.forward.forEach((c, i) => add(`h.${e.host}.f${i}`, c, e.name, 'next'));
    e.backward.forEach((c, i) => add(`h.${e.host}.b${i}`, c, e.name, 'previous'));
  }
  for (const k of Object.keys(p.bindings.activate).sort()) {
    if (!isCharKey(k)) continue;
    const nm = Object.prototype.hasOwnProperty.call(names, k) ? names[k] : '';
    p.bindings.activate[k].forEach((c, i) => add(i === 0 ? `act.${k}` : `act.${k}.${i}`, c, nm, 'activate'));
  }
  p.bindings.loginCycle.forEach((c, i) => add(`login.${i}`, c, '', 'Cycle login windows'));
  p.bindings.minimizeAll.forEach((c, i) => add(`minall.${i}`, c, '', 'Minimize all'));
  p.bindings.toggleHide.forEach((c, i) => add(`hide.${i}`, c, '', 'Hide thumbnails'));
  p.bindings.focusUrgent.forEach((c, i) => add(`urgent.${i}`, c, '', 'Focus the most urgent client'));
  (p.bindings.undo ?? []).forEach((c, i) => add(`undo.${i}`, c, '', 'Undo the last thumbnail edit'));
  (p.bindings.restorePositions ?? []).forEach((c, i) => add(`restore.${i}`, c, '', 'Restore EVE window positions'));
  return out;
}

/** The bindings to register: invalid chords skipped, a chord already taken by an earlier action dropped (see duplicateChords), at most LIMITS.bindings.
 *  `overflow` lists the ids of valid bindings that did not fit, lowest priority last. Priority: each group's forward then backward chords (group order),
 *  then each linked host group's (stored order, dormant ones included), activate (by character key), login cycle, minimize all, hide, focus the most urgent, undo, restore positions. The first chord of a character's activate is `act.<key>`, further ones `act.<key>.<i>`. */
export function buildBindings(p: Profile, names: Record<CharKey, string>): { bindings: { id: string; chord: string; label: string }[]; overflow: string[] } {
  const seen = new Set<string>();
  const all: Entry[] = [];
  for (const c of candidates(p, names)) {
    const chord = canonicalChord(c.raw);
    if (chord === null || seen.has(chord)) continue;
    seen.add(chord);
    all.push({ id: c.id, chord, label: c.label });
  }
  return { bindings: all.slice(0, LIMITS.bindings), overflow: all.slice(LIMITS.bindings).map((e) => e.id) };
}

export function parseBindingId(id: string): { kind: 'cycle'; group: number; dir: 1 | -1 } | { kind: 'linked'; host: string; dir: 1 | -1 } | { kind: 'activate'; key: CharKey } | { kind: 'login' } | { kind: 'minimizeAll' } | { kind: 'toggleHide' } | { kind: 'urgent' } | { kind: 'undo' } | { kind: 'restore' } | null {
  if (typeof id !== 'string') return null;
  let m = /^g(0|[1-9][0-9]*)\.([fb])(0|[1-9][0-9]*)$/.exec(id);
  if (m !== null) return { kind: 'cycle', group: Number(m[1]), dir: m[2] === 'f' ? 1 : -1 };
  m = /^h\.(g[1-9][0-9]{0,8})\.([fb])(0|[1-9][0-9]*)$/.exec(id);
  if (m !== null) return { kind: 'linked', host: m[1], dir: m[2] === 'f' ? 1 : -1 };
  m = /^act\.([0-9a-f]{32})(?:\.[1-9][0-9]*)?$/.exec(id);
  if (m !== null) return { kind: 'activate', key: m[1] };
  if (/^login\.(0|[1-9][0-9]*)$/.test(id)) return { kind: 'login' };
  if (/^minall\.(0|[1-9][0-9]*)$/.test(id)) return { kind: 'minimizeAll' };
  if (/^hide\.(0|[1-9][0-9]*)$/.test(id)) return { kind: 'toggleHide' };
  if (/^urgent\.(0|[1-9][0-9]*)$/.test(id)) return { kind: 'urgent' };
  if (/^undo\.(0|[1-9][0-9]*)$/.test(id)) return { kind: 'undo' };
  if (/^restore\.(0|[1-9][0-9]*)$/.test(id)) return { kind: 'restore' };
  return null;
}

/** Canonical chords used by two or more actions of the profile (first seen first). */
export function duplicateChords(p: Profile): string[] {
  const count = new Map<string, number>();
  for (const c of candidates(p, {})) {
    const chord = canonicalChord(c.raw);
    if (chord !== null) count.set(chord, (count.get(chord) ?? 0) + 1);
  }
  return [...count].filter(([, n]) => n >= 2).map(([c]) => c);
}

/** Every configured chord of the profile, valid or not, with the id `buildBindings` gives it (or would give it) and its label: what the settings view draws a chip
 *  and a result line for. `chord` is the canonical spelling, or null when the stored text is not a valid chord. Same order as the priority of buildBindings. */
export function allBindings(p: Profile, names: Record<CharKey, string>): { id: string; raw: string; chord: string | null; label: string }[] {
  return candidates(p, names).map((c) => ({ id: c.id, raw: c.raw, chord: canonicalChord(c.raw), label: c.label }));
}
