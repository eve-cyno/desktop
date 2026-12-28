// The status settings of the install (not of a profile; storage key K.status): which chips show, the two sensitivities, the notification switches and the
// muted characters. Like the profile, nothing stored is trusted: migrateStatusSettings rebuilds the document field by field.
import type { CharKey } from './types.js';
import { isCharKey } from './ids.js';
import { CHIP_ORDER, HOLD_IDS } from '../vendor/gamelog-state/index.js';
import type { ChipId, HoldId } from '../vendor/gamelog-state/index.js';

export interface StatusSettings {
  v: 1;
  /** Master switch ("Show statuses"): off means no chip, no frame, no status notification and a stopped status engine; the Game events permission stays granted. */
  show: boolean;
  /** "Show status frame" (additive inside v 1, default on): off draws no coloured border (dashed red, dotted amber) on thumbnails; chips and notifications stay. */
  frame: boolean;
  /** Which chips a thumbnail may show. */
  chips: Record<ChipId, boolean>;
  /** HP/s of incoming damage that raises Under attack. */
  tHot: number;
  /** Mining stall tolerance, percent of the usual cycle. */
  tolerancePct: number;
  /** Extra wait in seconds added to the mining stall deadline (0 = Mining stalled shows as soon as the learned cycle plus the tolerance has passed). */
  stallExtraWaitS: number;
  /** Hold per status in whole seconds (additive inside v 1): how long the chip stays after its trigger last held. Tackled and Jammed count from the last log line; Under attack and Being repaired 0 = ends with the state; Mining stopped and stalled count from the start of the chip. */
  holdS: Record<HoldId, number>;
  /** Also show the chips whose log phrases were never seen in a real log (none in this version). */
  unverified: boolean;
  /** `on` is the master switch; `per` one switch per chip. A chip hidden with `chips[id] = false` raises no transition, so its notification stays silent even when `per[id]` is on. */
  notify: { on: boolean; per: Record<ChipId, boolean> };
  /** Characters that send no status notifications (their chip stays). */
  muted: CharKey[];
}

export const STATUS_LIMITS = { tHot: [10, 2000], tolerancePct: [10, 100], stallExtraWaitS: [0, 600], muted: 64,
  holdS: { tackled: [10, 600], attack: [0, 600], jammed: [20, 600], miningStopped: [10, 600], miningStalled: [10, 600], repaired: [0, 600] },
} as const;

/** The default holds in seconds (Tackled 30 where the engine alone keeps 12). */
export const HOLD_DEFAULT_S: Readonly<Record<HoldId, number>> = Object.freeze({ tackled: 30, attack: 0, jammed: 20, miningStopped: 600, miningStalled: 600, repaired: 0 });

const NOTIFY_DEFAULT: ReadonlySet<ChipId> = new Set<ChipId>(['tackled', 'miningStalled']);
const perChip = (f: (id: ChipId) => boolean): Record<ChipId, boolean> => Object.fromEntries(CHIP_ORDER.map((id) => [id, f(id)])) as Record<ChipId, boolean>;

export function defaultStatusSettings(): StatusSettings {
  return {
    v: 1,
    show: true,
    frame: true,
    chips: perChip(() => true),
    tHot: 50, tolerancePct: 25, stallExtraWaitS: 0, holdS: { ...HOLD_DEFAULT_S }, unverified: false,
    notify: { on: true, per: perChip((id) => NOTIFY_DEFAULT.has(id)) },
    muted: [],
  };
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

export function migrateStatusSettings(raw: unknown): { ok: true; settings: StatusSettings; changed: boolean } | { ok: false; error: 'invalid' | 'newer' } {
  if (!isRec(raw)) return { ok: false, error: 'invalid' };
  const v = own(raw, 'v');
  if (typeof v === 'number' && v > 1) return { ok: false, error: 'newer' };
  if (v !== 1) return { ok: false, error: 'invalid' };

  let changed = false;
  const mark = (): void => { changed = true; };
  const section = (x: unknown, known: readonly string[]): Rec => {
    if (!isRec(x)) { mark(); return {}; }
    if (Object.keys(x).some((k) => !known.includes(k))) mark();
    return x;
  };
  const bool = (x: unknown, d: boolean): boolean => { if (typeof x === 'boolean') return x; mark(); return d; };
  const num = (x: unknown, d: number, [lo, hi]: readonly [number, number] | readonly number[]): number => {
    if (typeof x !== 'number' || !Number.isFinite(x)) { mark(); return d; }
    const n = Math.round(Math.min(Math.max(x, lo), hi));
    if (n !== x) mark();
    return n;
  };
  const flags = (x: unknown, d: Record<ChipId, boolean>): Record<ChipId, boolean> => {
    const s = section(x, CHIP_ORDER);
    return perChip((id) => bool(own(s, id), d[id]));
  };

  const d = defaultStatusSettings();
  const top = section(raw, ['v', 'show', 'frame', 'chips', 'tHot', 'tolerancePct', 'stallExtraWaitS', 'holdS', 'unverified', 'notify', 'muted']);
  const hs = section(own(top, 'holdS'), HOLD_IDS);
  const nt = section(own(top, 'notify'), ['on', 'per']);
  const muted: CharKey[] = [];
  const mRaw = own(top, 'muted');
  if (Array.isArray(mRaw)) {
    for (const k of mRaw) {
      if (!isCharKey(k) || muted.includes(k) || muted.length >= STATUS_LIMITS.muted) { mark(); continue; }
      muted.push(k);
    }
  } else mark();
  const settings: StatusSettings = {
    v: 1,
    show: bool(own(top, 'show'), d.show),
    frame: bool(own(top, 'frame'), d.frame),
    chips: flags(own(top, 'chips'), d.chips),
    tHot: num(own(top, 'tHot'), d.tHot, STATUS_LIMITS.tHot),
    tolerancePct: num(own(top, 'tolerancePct'), d.tolerancePct, STATUS_LIMITS.tolerancePct),
    stallExtraWaitS: num(own(top, 'stallExtraWaitS'), d.stallExtraWaitS, STATUS_LIMITS.stallExtraWaitS),
    holdS: Object.fromEntries(HOLD_IDS.map((id) => [id, num(own(hs, id), d.holdS[id], STATUS_LIMITS.holdS[id])])) as Record<HoldId, number>,
    unverified: bool(own(top, 'unverified'), d.unverified),
    notify: { on: bool(own(nt, 'on'), d.notify.on), per: flags(own(nt, 'per'), d.notify.per) },
    muted,
  };
  return { ok: true, settings, changed };
}
