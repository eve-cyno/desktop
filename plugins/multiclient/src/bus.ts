// The page bus between the main page and the overlay pages. Both guards check every field and accept nothing extra.
import type { CharKey, GlobalSettings, OverlayKey, Profile, Rect } from './logic/types.js';
import { LIMITS } from './logic/limits.js';
import { isCharKey, isOverlayKey } from './logic/ids.js';
import { migrateProfile } from './logic/profile.js';
import { CHIP_LEVEL, CHIP_ORDER } from './vendor/gamelog-state/index.js';
import type { Chip, ChipId, Level } from './vendor/gamelog-state/index.js';

export const CHANNEL = 'dev.evecyno.multiclient/v1';

/**
 * What one thumbnail shows: the top chip and the words of the rest. Every time in `chip` (`since`, `until`, `lastVolley`) is on THIS PC's clock:
 * the engine converts the log times with `CharacterState.toPc` before it builds this. `more` = the other chip ids in `CHIP_ORDER` order, at most 8.
 */
export type BusStatus = { level: Level; frame: 'none' | 'attention' | 'alert'; chip: Chip | null; more: ChipId[]; late: boolean };

export type ToOverlay =
  | { t: 'config'; profile: Profile; settings: GlobalSettings; skipped: CharKey[] }
  | { t: 'bind'; overlayKey: OverlayKey; windowId: number | null; name: string | null }
  | { t: 'state'; activeWindowId: number | null; hidden: boolean }
  // The main page moves/resizes an overlay THROUGH the overlay page (a hover-zoomed overlay makes the host refuse a main-page setBounds batch): the bounds are its unzoomed place.
  | { t: 'place'; overlayKey: OverlayKey; bounds: Rect }
  | { t: 'status'; overlayKey: OverlayKey; view: BusStatus }
  // Badges look: `on` = the badge overlay could not open, so this thumbnail draws its Chip (its page keeps data-look="badges").
  | { t: 'bfallback'; overlayKey: OverlayKey; on: boolean }
  // Badges look: the host id of this thumbnail's badge overlay (null = none). The thumbnail page puts it into its setBounds batches when the size changes.
  | { t: 'bbound'; overlayKey: OverlayKey; badgeId: number | null }
  // Group select: whether this thumbnail is in the main page's selection (never persisted); the page draws data-selected.
  | { t: 'selection'; overlayKey: OverlayKey; selected: boolean };
export type ToMain =
  | { t: 'hello'; overlayKey: OverlayKey }
  | { t: 'placed'; overlayKey: OverlayKey; bounds: Rect }
  | { t: 'toggleSkip'; overlayKey: OverlayKey }
  // Shift+right click on a thumbnail: toggle its selection.
  | { t: 'select'; overlayKey: OverlayKey }
  // Group move and resize (row 41): the dragged or wheeled selected thumbnail reports each step; `dx`/`dy` are the DIP offset since the drag began, `factor` multiplies its size per step. The main page moves the rest.
  | { t: 'gmove'; overlayKey: OverlayKey; dx: number; dy: number }
  | { t: 'gresize'; overlayKey: OverlayKey; factor: number }
  | { t: 'error'; overlayKey: OverlayKey; code: string }
  // A badge overlay has no key (the host caps saved keys at 256): its page says which overlay it is, and the main page answers with `bbind`.
  | { t: 'bhello'; overlayId: number };
/** To the badge overlay pages (the Badges look). A page takes `bbind` for its own overlay id only, and the rest for its bound key only. */
export type ToBadge =
  | { t: 'bbind'; overlayKey: OverlayKey; overlayId: number | null }
  | { t: 'bstatus'; overlayKey: OverlayKey; view: BusStatus }
  | { t: 'bhover'; overlayKey: OverlayKey; hover: boolean }
  // The thumbnail's slot state, sent when it is not live (unavailable, closed) and when it is live again: the badge page draws nothing for a closed slot (an unavailable one keeps its badges, as the board says).
  | { t: 'bslot'; overlayKey: OverlayKey; state: 'live' | 'unavailable' | 'closed' }
  // The frame layer draws the ring: it needs the thumbnail's bind (which window), the active window and the selection, the same messages the thumbnail page takes.
  | Extract<ToOverlay, { t: 'config' | 'state' | 'bind' | 'selection' }>
  // The config for a badge page that has just said hello: the thumbnail pages ignore it (they answer a `config` with a window-list round, N+3 host calls).
  | { t: 'bconfig'; profile: Profile; skipped: CharKey[] };

const STR_MAX = 64;
type Rec = Record<string, unknown>;

/** A plain object (own prototype Object.prototype) whose own keys are exactly `keys`, `t` among them. */
function shape(v: unknown, keys: readonly string[]): v is Rec {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return false;
  const own = Object.keys(v);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}
const coord = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e6;
const winId = (n: unknown): boolean => n === null || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
const short = (s: unknown): boolean => typeof s === 'string' && s.length <= STR_MAX;
const nullableShort = (s: unknown): boolean => s === null || short(s);

function isRect(v: unknown): v is Rect {
  return shape(v, ['x', 'y', 'width', 'height']) && coord(v.x) && coord(v.y) && coord(v.width) && coord(v.height) && (v.width as number) >= 0 && (v.height as number) >= 0;
}
function isSettings(v: unknown): v is GlobalSettings {
  if (!shape(v, ['snap', 'zoomOnHover', 'zoomFactor', 'hideDelayMs'])) return false;
  const z = v.zoomFactor, h = v.hideDelayMs;
  return typeof v.snap === 'boolean' && typeof v.zoomOnHover === 'boolean'
    && typeof z === 'number' && Number.isFinite(z) && z >= LIMITS.zoomFactor[0] && z <= LIMITS.zoomFactor[1]
    && typeof h === 'number' && Number.isFinite(h) && h >= 0 && h <= 600000;
}

const LEVELS: readonly string[] = ['none', 'info', 'ok', 'attention', 'alert'];
const FRAMES: readonly string[] = ['none', 'attention', 'alert'];
const TIME_MAX = 1e13, RATE_MAX = 1e7, EXPECTED_MAX = 3_600_000;
const num = (n: unknown, lo: number, hi: number): boolean => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const time = (n: unknown): boolean => num(n, -TIME_MAX, TIME_MAX);
const rate = (n: unknown): boolean => num(n, 0, RATE_MAX);
const expected = (n: unknown): boolean => num(n, 0, EXPECTED_MAX);
/** Every element, by index: `Array.prototype.every` skips the holes of a sparse array, which would let `[,]` through. */
function all(a: readonly unknown[], ok: (v: unknown) => boolean): boolean {
  for (let i = 0; i < a.length; i++) if (!ok(a[i])) return false;
  return true;
}
const isChipId = (v: unknown): v is ChipId => typeof v === 'string' && (CHIP_ORDER as readonly string[]).includes(v);

/** The chip fields beyond id, level and since, per chip id: required and optional ones, each with its value check. */
type Field = (n: unknown) => boolean;
const CHIP_FIELDS: Readonly<Record<ChipId, { req: Readonly<Record<string, Field>>; opt: Readonly<Record<string, Field>> }>> = {
  tackled: { req: { tackle: (v) => v === 'scramble' || v === 'disruption' }, opt: { until: time } },
  attack: { req: { dpsIn: rate }, opt: { repIn: rate } },
  jammed: { req: {}, opt: { until: time } },
  miningStopped: { req: { reason: (v) => v === 'HoldFull' || v === 'AsteroidDepleted' || v === 'TargetLost' }, opt: { lastVolley: time } },
  miningStalled: { req: {}, opt: { expectedMs: expected, lastVolley: time } },
  repaired: { req: { repIn: rate }, opt: {} },
  miningActive: { req: {}, opt: { expectedMs: expected, lastVolley: time } },
  quiet: { req: {}, opt: {} },
  unsupported: { req: {}, opt: {} },
};

function isChip(v: unknown): v is Chip {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return false;
  const c = v as Rec;
  if (!isChipId(c.id)) return false;
  const f = CHIP_FIELDS[c.id];
  if (c.level !== CHIP_LEVEL[c.id] || !time(c.since)) return false;
  for (const k of Object.keys(c)) if (k !== 'id' && k !== 'level' && k !== 'since' && !Object.hasOwn(f.req, k) && !Object.hasOwn(f.opt, k)) return false;
  for (const [k, ok] of Object.entries(f.req)) if (!Object.hasOwn(c, k) || !ok(c[k])) return false;
  for (const [k, ok] of Object.entries(f.opt)) if (Object.hasOwn(c, k) && !ok(c[k])) return false;
  return true;
}

function isBusStatus(v: unknown): v is BusStatus {
  if (!shape(v, ['level', 'frame', 'chip', 'more', 'late'])) return false;
  if (typeof v.level !== 'string' || !LEVELS.includes(v.level) || typeof v.frame !== 'string' || !FRAMES.includes(v.frame) || typeof v.late !== 'boolean') return false;
  if (v.chip !== null && !isChip(v.chip)) return false;
  const more = v.more;
  if (!Array.isArray(more) || more.length > CHIP_ORDER.length - 1 || !all(more, isChipId) || new Set(more).size !== more.length) return false;
  return v.chip === null ? more.length === 0 : !more.includes((v.chip as Chip).id);
}

function profileAndSkipped(v: Rec): boolean {
  const sk = v.skipped;
  if (!Array.isArray(sk) || sk.length > LIMITS.overlays || !all(sk, isCharKey)) return false;
  const p = migrateProfile(v.profile);
  return p.ok && !p.changed;
}

export function isToMain(v: unknown): v is ToMain {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, 't')) return false;
  switch ((v as Rec).t) {
    case 'hello': case 'toggleSkip': case 'select': return shape(v, ['t', 'overlayKey']) && isOverlayKey(v.overlayKey);
    case 'gmove': return shape(v, ['t', 'overlayKey', 'dx', 'dy']) && isOverlayKey(v.overlayKey) && Number.isSafeInteger(v.dx) && Number.isSafeInteger(v.dy) && Math.abs(v.dx as number) <= 100000 && Math.abs(v.dy as number) <= 100000;
    case 'gresize': return shape(v, ['t', 'overlayKey', 'factor']) && isOverlayKey(v.overlayKey) && typeof v.factor === 'number' && Number.isFinite(v.factor) && v.factor >= 0.05 && v.factor <= 20;
    case 'placed': return shape(v, ['t', 'overlayKey', 'bounds']) && isOverlayKey(v.overlayKey) && isRect(v.bounds);
    case 'bhello': return shape(v, ['t', 'overlayId']) && Number.isSafeInteger(v.overlayId) && (v.overlayId as number) >= 0;
    case 'error': return shape(v, ['t', 'overlayKey', 'code']) && isOverlayKey(v.overlayKey) && typeof v.code === 'string' && v.code.length >= 1 && v.code.length <= STR_MAX;
    default: return false;
  }
}

export function isToOverlay(v: unknown): v is ToOverlay {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, 't')) return false;
  switch ((v as Rec).t) {
    case 'config': return shape(v, ['t', 'profile', 'settings', 'skipped']) && isSettings(v.settings) && profileAndSkipped(v);
    case 'bind': return shape(v, ['t', 'overlayKey', 'windowId', 'name']) && isOverlayKey(v.overlayKey) && winId(v.windowId) && nullableShort(v.name);
    case 'place': return shape(v, ['t', 'overlayKey', 'bounds']) && isOverlayKey(v.overlayKey) && isRect(v.bounds) && v.bounds.width >= 32 && v.bounds.width <= 4096 && v.bounds.height >= 18 && v.bounds.height <= 4096; // the host's overlay size range
    case 'state': return shape(v, ['t', 'activeWindowId', 'hidden']) && winId(v.activeWindowId) && typeof v.hidden === 'boolean';
    case 'status': return shape(v, ['t', 'overlayKey', 'view']) && isOverlayKey(v.overlayKey) && isBusStatus(v.view);
    case 'bbound': return shape(v, ['t', 'overlayKey', 'badgeId']) && isOverlayKey(v.overlayKey) && winId(v.badgeId);
    case 'selection': return shape(v, ['t', 'overlayKey', 'selected']) && isOverlayKey(v.overlayKey) && typeof v.selected === 'boolean';
    case 'bfallback': return shape(v, ['t', 'overlayKey', 'on']) && isOverlayKey(v.overlayKey) && typeof v.on === 'boolean';
    default: return false;
  }
}

export function isToBadge(v: unknown): v is ToBadge {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, 't')) return false;
  switch ((v as Rec).t) {
    case 'config': case 'state': case 'bind': case 'selection': return isToOverlay(v);
    case 'bconfig': return shape(v, ['t', 'profile', 'skipped']) && profileAndSkipped(v);
    case 'bbind': return shape(v, ['t', 'overlayKey', 'overlayId']) && isOverlayKey(v.overlayKey) && winId(v.overlayId);
    case 'bstatus': return shape(v, ['t', 'overlayKey', 'view']) && isOverlayKey(v.overlayKey) && isBusStatus(v.view);
    case 'bhover': return shape(v, ['t', 'overlayKey', 'hover']) && isOverlayKey(v.overlayKey) && typeof v.hover === 'boolean';
    case 'bslot': return shape(v, ['t', 'overlayKey', 'state']) && isOverlayKey(v.overlayKey) && (v.state === 'live' || v.state === 'unavailable' || v.state === 'closed');
    default: return false;
  }
}
