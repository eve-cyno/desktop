// The page bus between the main page and the overlay page (the shape of multi-client's bus.ts). Both guards check every field and accept
// nothing extra: a plain object, exactly the listed own keys, every value in its range. A row carries figures and texts only: its key, the
// label the labels module gave, no character id and no ship.
import type { Density, RateUnit } from './settings.js';
import type { RowState, RowView } from './rows.js';

export const CHANNEL = 'dev.evecyno.miningoverlay/v1';
/** More rows than this are refused (the vault holds far fewer characters). */
export const MAX_ROWS = 64;
/** The longest label in code points (not UTF-16 units): the labels module cuts a name to this many. */
export const MAX_LABEL = 64;

export type Scheme = 'dark' | 'light';
/** The free edge of the overlay, where the width grip sits: left for the anchors tr and br, right for tl and bl. */
export type Grip = 'left' | 'right';
/** The largest screen coordinate a drag message carries (DIP; any real desktop is far smaller). */
export const MAX_SCREEN = 1_000_000;

/** One row as the overlay draws it. Texts are the normal-density ones; the overlay shortens them itself for compact (logic/compact.ts). */
export interface OverlayRow {
  key: string;
  label: string;
  state: RowState;
  word: string;
  cycle: string;
  cycleP: number;
  late: boolean;
  rate: string;
  holdPct: string;
  holdNote: string;
  holdP: number;
  /** False: no hull is set (data-hull="0"). */
  hull: boolean;
  /** The hold bar is an estimate (data-est="1"). */
  est: boolean;
}

export type ToOverlay =
  /** `opacity` is the panel background in percent, 20 to 100 (the overlay sets --mo-alpha from it). */
  | { t: 'config'; density: Density; unit: RateUnit; scheme: Scheme; opacity: number }
  | { t: 'rows'; logFound: boolean; rows: OverlayRow[] }
  | { t: 'state'; hidden: boolean }
  /** Move mode: the overlay draws its edit frame while `on`, with the width grip on the `grip` edge. */
  | { t: 'move'; on: boolean; grip: Grip };
export type ToMain =
  | { t: 'hello' }
  | { t: 'size'; height: number }
  /** A pointer on the grip band (`move`) or the width grip (`width`), as a whole screen point. The main page computes the rect. */
  | { t: 'drag'; phase: 'start' | 'move' | 'end'; what: 'move' | 'width'; sx: number; sy: number }
  /** The Done button of the edit frame. */
  | { t: 'done' };

/** The row the overlay gets for a RowView and its label. The hold bar is always an estimate. */
export function toBusRow(v: RowView, label: string): OverlayRow {
  return {
    key: v.key, label, state: v.state, word: v.word, cycle: v.cycle, cycleP: v.cycleP, late: v.late, rate: v.rate,
    holdPct: v.holdPct, holdNote: v.holdNote, holdP: v.holdP, hull: v.hull, est: true,
  };
}

type Rec = Record<string, unknown>;

/** A plain object (own prototype Object.prototype) whose own keys are exactly `keys`. */
function shape(v: unknown, keys: readonly string[]): v is Rec {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return false;
  const own = Object.keys(v);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}
const str = (n: number) => (x: unknown): boolean => typeof x === 'string' && x.length <= n;
/** At most MAX_LABEL code points (a code point is at most two UTF-16 units, so the cheap test goes first). */
const label = (x: unknown): boolean => typeof x === 'string' && x.length <= 2 * MAX_LABEL && [...x].length <= MAX_LABEL;
const percent = (x: unknown): boolean => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 100;
const bool = (x: unknown): boolean => typeof x === 'boolean';
const screen = (x: unknown): boolean => typeof x === 'number' && Number.isInteger(x) && Math.abs(x) <= MAX_SCREEN;
const opacity = (x: unknown): boolean => typeof x === 'number' && Number.isInteger(x) && x >= 20 && x <= 100;
const STATES: readonly string[] = ['mining', 'learning', 'stalled', 'stopped', 'full', 'nodata'];
const ROW_KEYS = ['key', 'label', 'state', 'word', 'cycle', 'cycleP', 'late', 'rate', 'holdPct', 'holdNote', 'holdP', 'hull', 'est'] as const;

function isRow(v: unknown): v is OverlayRow {
  if (!shape(v, ROW_KEYS)) return false;
  return typeof v.key === 'string' && v.key.length >= 1 && v.key.length <= 128
    && label(v.label) && typeof v.state === 'string' && STATES.includes(v.state)
    && str(32)(v.word) && str(64)(v.cycle) && percent(v.cycleP) && bool(v.late) && str(32)(v.rate)
    && str(16)(v.holdPct) && str(32)(v.holdNote) && percent(v.holdP) && bool(v.hull) && bool(v.est);
}

/** Every element, by index: `Array.prototype.every` skips the holes of a sparse array, which would let `[,]` through. */
function rowsOk(a: unknown): a is OverlayRow[] {
  if (!Array.isArray(a) || a.length > MAX_ROWS) return false;
  const seen = new Set<string>();
  for (let i = 0; i < a.length; i++) {
    const r: unknown = a[i];
    if (!isRow(r) || seen.has(r.key)) return false;
    seen.add(r.key);
  }
  return true;
}

export function isToOverlay(v: unknown): v is ToOverlay {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, 't')) return false;
  switch ((v as Rec).t) {
    case 'config': return shape(v, ['t', 'density', 'unit', 'scheme', 'opacity']) && (v.density === 'normal' || v.density === 'compact')
      && (v.unit === 'h' || v.unit === 'min') && (v.scheme === 'dark' || v.scheme === 'light') && opacity(v.opacity);
    case 'rows': return shape(v, ['t', 'logFound', 'rows']) && typeof v.logFound === 'boolean' && rowsOk(v.rows);
    case 'state': return shape(v, ['t', 'hidden']) && typeof v.hidden === 'boolean';
    case 'move': return shape(v, ['t', 'on', 'grip']) && bool(v.on) && (v.grip === 'left' || v.grip === 'right');
    default: return false;
  }
}

export function isToMain(v: unknown): v is ToMain {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, 't')) return false;
  switch ((v as Rec).t) {
    case 'hello': return shape(v, ['t']);
    case 'size': return shape(v, ['t', 'height']) && typeof v.height === 'number' && Number.isInteger(v.height) && v.height >= 1 && v.height <= 100000;
    case 'drag': return shape(v, ['t', 'phase', 'what', 'sx', 'sy']) && (v.phase === 'start' || v.phase === 'move' || v.phase === 'end')
      && (v.what === 'move' || v.what === 'width') && screen(v.sx) && screen(v.sy);
    case 'done': return shape(v, ['t']);
    default: return false;
  }
}
