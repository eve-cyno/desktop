// The plugin's settings, kept under the storage key `settings` (logic/store.ts). Pure: no DOM, no host. Nothing stored is trusted:
// the document is rebuilt field by field, an unknown `v` reads as the defaults, a missing or wrong-typed field as its default, a number
// out of range is clamped and rounded, and no other member is ever read or carried on. v 2 (overlay controls) adds the display the spot
// belongs to and the opacity; a v 1 document reads as v 2 on the primary display at full opacity, which is where v 1 put the overlay.
import { DRIVER_DEFAULTS } from './driver.js';
import type { DisplayRef } from './geometry.js';

export type Anchor = 'tl' | 'tr' | 'bl' | 'br';
export type Density = 'normal' | 'compact';
/** m3 per hour or m3 per minute. */
export type RateUnit = 'h' | 'min';

export interface Settings {
  readonly v: 2;
  /** The overlay is shown. */
  readonly visible: boolean;
  /** The screen corner the overlay sits in. */
  readonly anchor: Anchor;
  /** px from the corner (the geometry clamps the result inside the work area). */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly widthPx: number;
  readonly density: Density;
  readonly unit: RateUnit;
  /** Stall tolerance, percent of the learned cycle. */
  readonly tolerancePct: number;
  /** Seconds added to the stall deadline. */
  readonly extraWaitS: number;
  /** The display the corner and offsets are measured on (its id and bounds); null is the primary display. */
  readonly display: DisplayRef | null;
  /** Percent of the panel background that is drawn (20-100); text, bars and borders stay solid. */
  readonly opacity: number;
  /** The chord that shows or hides the overlay, in the host grammar; '' is no hotkey (the default: the player sets it). */
  readonly chordToggle: string;
  /** The chord of Reset all but Hauler/Command; '' is no hotkey. */
  readonly chordReset: string;
}

type NumberField = 'offsetX' | 'offsetY' | 'widthPx' | 'tolerancePct' | 'extraWaitS' | 'opacity';

/**
 * Inclusive ranges, whole numbers. Tolerance, extra wait and width are the board's (header and the `min`/`max` of its inputs); the
 * board gives the offsets none, so they are kept to 0-8192 px (an 8K display) and logic/geometry.ts clamps the overlay to the display.
 */
export const SETTINGS_LIMITS: Readonly<Record<NumberField, readonly [number, number]>> = Object.freeze({
  offsetX: Object.freeze([0, 8192] as const),
  offsetY: Object.freeze([0, 8192] as const),
  widthPx: Object.freeze([340, 560] as const),
  tolerancePct: Object.freeze([10, 100] as const),
  extraWaitS: Object.freeze([0, 600] as const),
  opacity: Object.freeze([20, 100] as const),
});

/**
 * The board's defaults: visible, Top right, 24 and 96 px, 440 px, Normal, m3 per hour, the primary display, 100 % opacity; tolerance and
 * extra wait are the driver's.
 */
export const SETTINGS_DEFAULTS: Settings = Object.freeze({
  v: 2,
  visible: true,
  anchor: 'tr',
  offsetX: 24,
  offsetY: 96,
  widthPx: 440,
  density: 'normal',
  unit: 'h',
  tolerancePct: DRIVER_DEFAULTS.tolerancePct,
  extraWaitS: DRIVER_DEFAULTS.extraWaitS,
  display: null,
  opacity: 100,
  chordToggle: '',
  chordReset: '',
});

const CHORD_KEY = /^(?:F(?:[1-9]|1\d|2[0-4])|[A-Z]|\d|NUM\d)$/;
const FREE_KEY = /^(?:F\d|NUM)/;

/** True when `s` is a chord of the host grammar (host/src/chords.ts; the same rule as the Abyss Overlay): modifiers Control/Ctrl, Alt,
 *  Shift once each, exactly one key from F1-F24, A-Z, 0-9, Num0-Num9; a letter or a top-row digit needs a modifier. The host stays the judge. */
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

/** A stored chord: a valid chord or the empty string (no hotkey); anything else keeps `d`. */
const chordOf = (x: unknown, d: string): string => (x === '' || isChord(x) ? (x as string) : d);

const ANCHORS: readonly Anchor[] = ['tl', 'tr', 'bl', 'br'];
const DENSITIES: readonly Density[] = ['normal', 'compact'];
const UNITS: readonly RateUnit[] = ['h', 'min'];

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

function build(base: Settings, p: Rec): Settings {
  return Object.freeze({
    v: 2,
    visible: typeof own(p, 'visible') === 'boolean' ? (own(p, 'visible') as boolean) : base.visible,
    anchor: pick(own(p, 'anchor'), ANCHORS, base.anchor),
    offsetX: num(own(p, 'offsetX'), SETTINGS_LIMITS.offsetX, base.offsetX),
    offsetY: num(own(p, 'offsetY'), SETTINGS_LIMITS.offsetY, base.offsetY),
    widthPx: num(own(p, 'widthPx'), SETTINGS_LIMITS.widthPx, base.widthPx),
    density: pick(own(p, 'density'), DENSITIES, base.density),
    unit: pick(own(p, 'unit'), UNITS, base.unit),
    tolerancePct: num(own(p, 'tolerancePct'), SETTINGS_LIMITS.tolerancePct, base.tolerancePct),
    extraWaitS: num(own(p, 'extraWaitS'), SETTINGS_LIMITS.extraWaitS, base.extraWaitS),
    // Read from storage (base: the defaults) a bad display is the primary display; in a patch it keeps the current one.
    display: displayOf(p, base.display),
    opacity: num(own(p, 'opacity'), SETTINGS_LIMITS.opacity, base.opacity),
    chordToggle: chordOf(own(p, 'chordToggle'), base.chordToggle),
    chordReset: chordOf(own(p, 'chordReset'), base.chordReset),
  });
}

/**
 * The stored document as settings. Fails closed: anything but a v 1 or v 2 object reads as the defaults; a bad field as its default. A v 1
 * document has no display and no opacity, so it reads as the primary display at 100 %.
 */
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
