// The plugin's settings, kept under the storage key `settings` (logic/store.ts). Pure: no DOM, no host. Nothing stored is trusted:
// the document is rebuilt field by field, an unknown `v` reads as the defaults, a missing or wrong-typed field as its default, a number
// out of range is clamped and rounded, and no other member is ever read or carried on. Tier and weather are the player's pick (the game
// log does not say); they are stored, and never a name, an id or a key. v 2 (overlay controls) adds the display the spot belongs to and
// the opacity; a v 1 document reads as v 2 on the primary display at full opacity, which is where v 1 put the overlay.
import type { DisplayRef } from './geometry.js';

export type Anchor = 'tl' | 'tr' | 'bl' | 'br';
export type Density = 'normal' | 'compact';
export const WEATHERS = ['electrical', 'dark', 'exotic', 'firestorm', 'gamma'] as const;
export type Weather = (typeof WEATHERS)[number];

export interface Settings {
  readonly v: 2;
  /** Abyssal tier 0-6, or null when not picked. */
  readonly tier: number | null;
  readonly weather: Weather | null;
  readonly visible: boolean;
  readonly anchor: Anchor;
  /** px from the corner (the geometry clamps the result inside the work area). */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly widthPx: number;
  readonly density: Density;
  /** Seconds of quiet that open a new room when a new type shows up. */
  readonly gapS: number;
  /** Rooms open by themselves from the gap rule; off: only the New room button and the chord. */
  readonly autoRooms: boolean;
  /** The New room hotkey chord, in the host grammar; '' is none. It starts empty (there are no default chords) and is recorded by pressing it. */
  readonly chord: string;
  /** The display the corner and offsets are measured on (its id and bounds); null is the primary display. */
  readonly display: DisplayRef | null;
  /** Percent of the panel background that is drawn (20-100); text, bars and borders stay solid. */
  readonly opacity: number;
}

type NumberField = 'offsetX' | 'offsetY' | 'widthPx' | 'gapS' | 'opacity';

/** Inclusive ranges, whole numbers. */
export const SETTINGS_LIMITS: Readonly<Record<NumberField | 'tier', readonly [number, number]>> = Object.freeze({
  offsetX: Object.freeze([0, 8192] as const),
  offsetY: Object.freeze([0, 8192] as const),
  widthPx: Object.freeze([340, 560] as const),
  gapS: Object.freeze([6, 60] as const),
  opacity: Object.freeze([20, 100] as const),
  tier: Object.freeze([0, 6] as const),
});

export const SETTINGS_DEFAULTS: Settings = Object.freeze({
  v: 2,
  tier: null,
  weather: null,
  visible: true,
  anchor: 'tl',
  offsetX: 24,
  offsetY: 96,
  widthPx: 520,
  density: 'normal',
  gapS: 15,
  autoRooms: true,
  chord: '',
  display: null,
  opacity: 100,
});

const ANCHORS: readonly Anchor[] = ['tl', 'tr', 'bl', 'br'];
const DENSITIES: readonly Density[] = ['normal', 'compact'];

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

function pick<T extends string>(x: unknown, allowed: readonly T[], d: T): T {
  return typeof x === 'string' && (allowed as readonly string[]).includes(x) ? (x as T) : d;
}

function num(x: unknown, [lo, hi]: readonly [number, number], d: number): number {
  if (typeof x !== 'number' || !Number.isFinite(x)) return d;
  return Math.min(Math.max(Math.round(x), lo), hi); // Math.max(-0, 0) is +0: a -0 from Math.round never comes out
}

const CHORD_KEY = /^(?:F(?:[1-9]|1\d|2[0-4])|[A-Z]|\d|NUM\d)$/;
const FREE_KEY = /^(?:F\d+|NUM\d)$/; // the host: F-keys and Num0-Num9 (CHORD_KEY already bounds F1-F24); a bare F is a letter

/** True when `s` is a chord of the host grammar (host/src/chords.ts): modifiers Control/Ctrl, Alt, Shift once each, exactly one key
 *  from F1-F24, A-Z, 0-9, Num0-Num9; a letter or a top-row digit needs a modifier. The host stays the judge; this only keeps junk out. */
export function isChord(s: unknown): s is string {
  if (typeof s !== 'string' || s.length === 0 || s.length > 64) return false;
  let ctrl = false, alt = false, shift = false;
  let key: string | null = null;
  for (const raw of s.split('+')) {
    const t = raw.trim().toUpperCase();
    if (t === 'CONTROL' || t === 'CTRL') { if (ctrl) return false; ctrl = true; continue; }
    if (t === 'ALT') { if (alt) return false; alt = true; continue; }
    if (t === 'SHIFT') { if (shift) return false; shift = true; continue; }
    if (!CHORD_KEY.test(t) || key !== null) return false;
    key = t;
  }
  if (key === null) return false;
  return FREE_KEY.test(key) || ctrl || alt || shift;
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** A saved display: a finite id and finite bounds with a positive whole size, rounded; anything else is undefined (not a display). */
function display(x: unknown): DisplayRef | undefined {
  if (!isRec(x)) return undefined;
  const id = own(x, 'id'), bx = own(x, 'x'), by = own(x, 'y'), bw = own(x, 'width'), bh = own(x, 'height');
  if (!finite(id) || !finite(bx) || !finite(by) || !finite(bw) || !finite(bh)) return undefined;
  const r = (n: number): number => Math.round(n) + 0; // + 0 turns a -0 into 0
  const width = r(bw), height = r(bh);
  if (width <= 0 || height <= 0) return undefined;
  return Object.freeze({ id: r(id), x: r(bx), y: r(by), width, height });
}

/** The display member of `p`: an explicit null is the primary display, a valid display replaces, anything else keeps `d`. */
function displayOf(p: Rec, d: DisplayRef | null): DisplayRef | null {
  const x = own(p, 'display');
  return x === null ? null : (display(x) ?? d);
}

function tierOf(x: unknown, d: number | null): number | null {
  if (x === null) return null;
  if (typeof x !== 'number' || !Number.isFinite(x)) return d;
  return num(x, SETTINGS_LIMITS.tier, 0);
}

function build(base: Settings, p: Rec): Settings {
  const w = own(p, 'weather');
  const t = own(p, 'tier');
  const c = own(p, 'chord');
  return Object.freeze({
    v: 2,
    tier: tierOf(t, base.tier),
    weather: w === null ? null : typeof w === 'string' && (WEATHERS as readonly string[]).includes(w) ? (w as Weather) : base.weather,
    visible: typeof own(p, 'visible') === 'boolean' ? (own(p, 'visible') as boolean) : base.visible,
    anchor: pick(own(p, 'anchor'), ANCHORS, base.anchor),
    offsetX: num(own(p, 'offsetX'), SETTINGS_LIMITS.offsetX, base.offsetX),
    offsetY: num(own(p, 'offsetY'), SETTINGS_LIMITS.offsetY, base.offsetY),
    widthPx: num(own(p, 'widthPx'), SETTINGS_LIMITS.widthPx, base.widthPx),
    density: pick(own(p, 'density'), DENSITIES, base.density),
    gapS: num(own(p, 'gapS'), SETTINGS_LIMITS.gapS, base.gapS),
    autoRooms: typeof own(p, 'autoRooms') === 'boolean' ? (own(p, 'autoRooms') as boolean) : base.autoRooms,
    chord: c === '' ? '' : isChord(c) ? c : base.chord,
    // Read from storage (base: the defaults) a bad display is the primary display; in a patch it keeps the current one.
    display: displayOf(p, base.display),
    opacity: num(own(p, 'opacity'), SETTINGS_LIMITS.opacity, base.opacity),
  });
}

/** The stored document as settings. Fails closed: anything but a v 1 or v 2 object reads as the defaults; a bad field as its default. A v 1
 *  document has no display and no opacity, so it reads as the primary display at 100 %. */
export function readSettings(raw: unknown): Settings {
  try {
    if (!isRec(raw)) return SETTINGS_DEFAULTS;
    const v = own(raw, 'v');
    if (v !== 1 && v !== 2) return SETTINGS_DEFAULTS;
    return build(SETTINGS_DEFAULTS, raw);
  } catch {
    return SETTINGS_DEFAULTS; // a member that throws on read (never JSON, but nothing stored is trusted)
  }
}

/** `cur` with the valid fields of `patch` (clamped); an invalid or unknown field changes nothing, and `v` is never patched. */
export function patchSettings(cur: Settings, patch: unknown): Settings {
  try {
    return isRec(patch) ? build(cur, patch) : cur;
  } catch {
    return cur;
  }
}
