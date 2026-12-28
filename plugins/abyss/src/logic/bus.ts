// The page bus between the main page and the overlay page (the shape of the Mining Overlay's bus.ts). Both guards check every field and
// accept nothing extra: a plain object, exactly the listed own keys, every value in its range. The `hud` message carries the HUD view
// model and nothing else: type ids, numbers and the board's wording, never an entity name, a key or a log line (privacy).
import { CHIP_ORDER, RESIST_TYPES, type BandKey } from './advice.js';
import type { Density } from './settings.js';
import type { HudModel, HudRow, HudState } from './view.js';

export const CHANNEL = 'dev.evecyno.abyss/v1';
/** More rows than this are refused (a room holds far fewer NPC types). */
export const MAX_ROWS = 64;

export type Scheme = 'dark' | 'light';
/** The free edge of the overlay, where the width grip sits: left for the anchors tr and br, right for tl and bl. */
export type Grip = 'left' | 'right';
/** The largest screen coordinate a drag message carries (DIP; any real desktop is far smaller). */
export const MAX_SCREEN = 1_000_000;

export type ToOverlay =
  /** `opacity` is the panel background in percent, 20 to 100 (the overlay sets --ab-alpha from it). */
  | { t: 'config'; density: Density; scheme: Scheme; opacity: number }
  | { t: 'hud'; model: HudModel }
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

type Rec = Record<string, unknown>;

/** A plain object (own prototype Object.prototype) whose own keys are exactly `keys`. */
function shape(v: unknown, keys: readonly string[]): v is Rec {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return false;
  const own = Object.keys(v);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}
const nonEmpty = (n: number) => (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= n;
const bool = (x: unknown): x is boolean => typeof x === 'boolean';
const screen = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && Math.abs(x) <= MAX_SCREEN;
const whole = (lo: number, hi: number) => (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;

const HUD_STATES: readonly string[] = ['nolog', 'norun', 'waiting', 'room'];
const BANDS: readonly string[] = ['first', 'next', 'last', 'unrated'] satisfies readonly BandKey[];

function isChip(v: unknown): boolean {
  return shape(v, ['k', 'label', 'title']) && typeof v.k === 'string' && (CHIP_ORDER as readonly string[]).includes(v.k) && nonEmpty(16)(v.label) && nonEmpty(40)(v.title);
}

function chipsOk(a: unknown): boolean {
  if (!Array.isArray(a) || a.length > CHIP_ORDER.length) return false;
  const seen = new Set<string>();
  for (let i = 0; i < a.length; i++) {
    const c: unknown = a[i];
    if (!isChip(c)) return false;
    const k = (c as Rec).k as string;
    if (seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

function isRow(v: unknown): v is HudRow {
  if (!shape(v, ['typeId', 'name', 'state', 'band', 'count', 'chips', 'damage', 'weak', 'ramp'])) return false;
  const { band, count, weak } = v;
  if (!shape(band, ['key', 'word']) || typeof band.key !== 'string' || !BANDS.includes(band.key) || !nonEmpty(32)(band.word)) return false;
  if (!shape(count, ['shown', 'max', 'text']) || !whole(0, 99999)(count.shown) || !whole(0, 99999)(count.max) || count.shown > count.max || !nonEmpty(32)(count.text)) return false;
  if (!shape(weak, ['text', 'type']) || !nonEmpty(64)(weak.text) || !(weak.type === null || (typeof weak.type === 'string' && (RESIST_TYPES as readonly string[]).includes(weak.type)))) return false;
  return whole(1, 0x7fffffff)(v.typeId) && nonEmpty(80)(v.name) && (v.state === 'active' || v.state === 'quiet')
    && chipsOk(v.chips) && nonEmpty(64)(v.damage) && (v.ramp === null || nonEmpty(64)(v.ramp));
}

/** Every element, by index: `Array.prototype.every` skips the holes of a sparse array, which would let `[,]` through. */
function rowsOk(a: unknown): a is HudRow[] {
  if (!Array.isArray(a) || a.length > MAX_ROWS) return false;
  const seen = new Set<number>();
  for (let i = 0; i < a.length; i++) {
    const r: unknown = a[i];
    if (!isRow(r) || seen.has(r.typeId)) return false;
    seen.add(r.typeId);
  }
  return true;
}

const isEmpty = (e: unknown): boolean => shape(e, ['title', 'body']) && nonEmpty(80)(e.title) && nonEmpty(300)(e.body);

export function isHudModel(v: unknown): v is HudModel {
  if (!shape(v, ['state', 'room', 'tierChip', 'weatherLine', 'partial', 'empty', 'rows'])) return false;
  const { state, room, tierChip } = v;
  if (typeof state !== 'string' || !HUD_STATES.includes(state)) return false;
  if (!shape(tierChip, ['text', 'set']) || !nonEmpty(64)(tierChip.text) || !bool(tierChip.set)) return false;
  if (!(v.weatherLine === null || nonEmpty(300)(v.weatherLine)) || !(v.partial === null || nonEmpty(120)(v.partial))) return false;
  if (!rowsOk(v.rows)) return false;
  const s = state as HudState;
  if (s === 'nolog' || s === 'norun') {
    return room === null && v.partial === null && v.rows.length === 0 && isEmpty(v.empty);
  }
  if (!shape(room, ['n', 'mode']) || !whole(1, 99999)(room.n) || (room.mode !== 'auto' && room.mode !== 'manual')) return false;
  if (s === 'waiting') return v.rows.length === 0 && isEmpty(v.empty);
  return v.rows.length > 0 && v.empty === null;
}

export function isToOverlay(v: unknown): v is ToOverlay {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, 't')) return false;
  switch ((v as Rec).t) {
    case 'config': return shape(v, ['t', 'density', 'scheme', 'opacity']) && (v.density === 'normal' || v.density === 'compact') && (v.scheme === 'dark' || v.scheme === 'light') && whole(20, 100)(v.opacity);
    case 'hud': return shape(v, ['t', 'model']) && isHudModel(v.model);
    case 'state': return shape(v, ['t', 'hidden']) && typeof v.hidden === 'boolean';
    case 'move': return shape(v, ['t', 'on', 'grip']) && bool(v.on) && (v.grip === 'left' || v.grip === 'right');
    default: return false;
  }
}

export function isToMain(v: unknown): v is ToMain {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, 't')) return false;
  switch ((v as Rec).t) {
    case 'hello': return shape(v, ['t']);
    case 'size': return shape(v, ['t', 'height']) && whole(1, 100000)(v.height);
    case 'drag': return shape(v, ['t', 'phase', 'what', 'sx', 'sy']) && (v.phase === 'start' || v.phase === 'move' || v.phase === 'end')
      && (v.what === 'move' || v.what === 'width') && screen(v.sx) && screen(v.sy);
    case 'done': return shape(v, ['t']);
    default: return false;
  }
}
