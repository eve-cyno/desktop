// What implants give (plugin API 1.21.0 `fit.implantBonuses`): the page-memory cache of the answers and the texts of a bonus line, a total and a set factor.
// The cache is keyed by the implant ids of a clone, so it lives in this closure only: never in the store, `storage` or `ui:v1`, and nothing here is logged.
import type { EngineClient, EngineFit, Evaluation, FitImplantBonus, FitImplantSetFactor, FitImplantTarget, FitImplantTotal, ImplantBonusesResult, Priority } from '../engine/types.js';
import { MINUS } from './format.js';
import { implantKey } from './implantchoice.js';
import { t } from './strings.js';
import { cleanLine } from '../pages/sanitize.js';

/** The most answers kept; the oldest is dropped first. */
export const MAX_CACHED = 64;

export interface ImplantBonuses {
  /**
   * The bonuses of these implants, resolved together. `slots` (parallel to `ids`) lets the call keep one implant per slot (the first); callers that hold no slots (an ESI clone or the active
   * clone has one per slot by the game's rule) leave it out. An empty list answers an empty result without a call. A failure is never cached.
   */
  get(ids: readonly number[], opts?: { slots?: ReadonlyArray<number | null | undefined>; priority?: Priority }): Promise<ImplantBonusesResult>;
  /** Clears the cache and follows the engine's meta (a new SDE build clears it). */
  start(): void;
  /** Clears the cache and stops following the engine. */
  stop(): void;
}

const EMPTY = (): ImplantBonusesResult => ({ items: [], totals: [], sets: [], unknown: [], ignored: [] });

/** The ids with one implant per known slot: the first of a slot stays, an id of unknown slot stays. */
function bySlot(ids: readonly number[], slots?: ReadonlyArray<number | null | undefined>): number[] {
  if (slots === undefined) return [...ids];
  const seen = new Set<number>(); const out: number[] = [];
  ids.forEach((id, i) => {
    const s = slots[i];
    if (typeof s === 'number') { if (seen.has(s)) return; seen.add(s); }
    out.push(id);
  });
  return out;
}

export function createImplantBonuses(engine: Pick<EngineClient, 'implantBonuses' | 'onMetaChange'>): ImplantBonuses {
  const cache = new Map<string, ImplantBonusesResult>();
  const inflight = new Map<string, Promise<ImplantBonusesResult>>();
  let epoch = 0;
  let off: (() => void) | null = null;
  const clear = (): void => { epoch++; cache.clear(); inflight.clear(); };
  return {
    get(ids, opts = {}) {
      const list = bySlot(ids, opts.slots);
      if (list.length === 0) return Promise.resolve(EMPTY());
      const key = implantKey(list);
      const hit = cache.get(key);
      if (hit !== undefined) return Promise.resolve(hit);
      const pending = inflight.get(key);
      if (pending !== undefined) return pending;
      const mine = epoch;
      const p = engine.implantBonuses(list, opts.priority).then((r) => {
        if (mine === epoch) {
          inflight.delete(key);
          cache.set(key, r);
          while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
        }
        return r;
      }, (e: unknown) => { if (mine === epoch) inflight.delete(key); throw e; });
      inflight.set(key, p);
      return p;
    },
    start() { clear(); off?.(); off = engine.onMetaChange(clear); },
    stop() { clear(); off?.(); off = null; },
  };
}

/** Up to 2 decimals, no trailing zeros ("2", "1.1", "2.01"); the sign is added by the caller. */
function plain(n: number): string {
  const r = Math.round(Math.abs(n) * 100) / 100;
  return String(r);
}
/** A signed figure: "+3", "+2.01", U+2212 for a negative one. */
function signed(n: number): string {
  const r = Math.round(n * 100) / 100;
  if (r === 0) return '0';                                  // a figure that rounds to 0 has no sign ("+0" and "−0" say a change that is not shown)
  return r < 0 ? MINUS + plain(r) : `+${plain(r)}`;
}

/** Units of the game's client by id: 105, 121 and 124 read as percent, 104 as a multiplier, 120, 139 and none as a plain number. */
type Shape = 'pct' | 'mult' | 'add' | 'unit';
function shapeOf(unitId: number | null, unit: string): Shape {
  if (unitId === 105 || unitId === 121 || unitId === 124) return 'pct';
  if (unitId === 104) return 'mult';
  if (unitId === null || unitId === 120 || unitId === 139 || cleanLine(unit) === '') return 'add';
  return 'unit';
}
function valueText(shape: Shape, value: number, unit: string): string {
  switch (shape) {
    case 'pct': return t('fm.imp.v.pct', { v: signed(value) });
    case 'mult': return t('fm.imp.v.mult', { v: plain(value) });
    case 'add': return t('fm.imp.v.add', { v: signed(value) });
    default: return t('fm.imp.v.unit', { v: signed(value), unit: cleanLine(unit) });
  }
}
const line = (attr: string, value: string): string => (attr === '' ? value : t('fm.imp.bonus.row', { attr, value }));

/** One bonus line of an implant: "Perception Modifier +3", "Shield Boost Bonus +2.01 %", "Set bonus ×2". A set-key row always reads as a multiplier, whatever its unit. */
export function bonusText(b: FitImplantBonus): string {
  const name = cleanLine(b.name);
  if (b.setKey) return line(name === '' ? t('fm.imp.bonus.setKey') : name, valueText('mult', b.value, b.unit));
  return line(name, valueText(shapeOf(b.unitId, b.unit), b.value, b.unit));
}

/** One total of the whole set: the same units; a product total reads as a multiplier. */
export function totalText(total: FitImplantTotal): string {
  const shape = total.combine === 'product' ? 'mult' : shapeOf(total.unitId, total.unit);
  return line(cleanLine(total.name), valueText(shape, total.value, total.unit));
}

/** The most target names a total line shows; the rest read "+n more". */
const MAX_TARGETS = 2;

/**
 * What a total applies to, in the order ship, pilot, group names, skill names (the cut to two names is made after the sort): "Ship", "Pilot", a group or skill name, joined with ", ", at most two and then "+n more" ("Energy Weapon, Hybrid Weapon +2 more"). "" for no target: the line has no suffix.
 * A group or skill without a name (it should have one) is left out.
 */
const KIND_RANK: Record<string, number> = { ship: 0, pilot: 1, group: 2, skill: 3 };
const rankOf = (k: string): number => KIND_RANK[k] ?? 4;
/** The targets in the board's order: ship, pilot, group names, skill names (stable within a kind). */
export function sortTargets(targets: readonly FitImplantTarget[]): FitImplantTarget[] {
  return targets.map((g, i) => ({ g, i })).sort((a, b) => rankOf(a.g.kind) - rankOf(b.g.kind) || a.i - b.i).map((x) => x.g);
}
/** The rank of a line's first target kind (ship 0 ... skill 3); a line with no target ranks after all. */
export function firstTargetRank(targets: readonly FitImplantTarget[]): number {
  const s = sortTargets(targets);
  return s.length === 0 ? 9 : rankOf(s[0]!.kind);
}
export function targetLabel(targets: readonly FitImplantTarget[]): string {
  const names = sortTargets(targets)
    .map((g) => (g.kind === 'ship' ? t('fm.imp.target.ship') : g.kind === 'pilot' ? t('fm.imp.target.pilot') : cleanLine(g.name ?? '')))
    .filter((n) => n !== '');
  const shown = names.slice(0, MAX_TARGETS).join(', ');
  return names.length > MAX_TARGETS ? `${shown} ${t('fm.imp.sum.more', { n: names.length - MAX_TARGETS })}` : shown;
}

/** One line of the Whole set block: its text and the target it applies to ("" for none: the set factor lines). */
export interface SumLine { text: string; target: string }

/** "Crystal set bonus ×2.01 on 6 implants". */
export function factorText(s: FitImplantSetFactor): string {
  const k = s.typeIds.length;
  const text = t(k === 1 ? 'fm.imp.sum.set.one' : 'fm.imp.sum.set', { family: cleanLine(s.family), x: plain(s.factor), k }).trim();
  // No family name: the line starts at "set bonus" (the same words as the set-key row's name, "Set bonus"), capitalised.
  return cleanLine(s.family) === '' ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/**
 * What the rail's Details popover needs, made by the app: the implants the shown pilot is computed with, their bonuses, and the one extra evaluation of the open fit
 * without implants (`idle` priority, the input of the rail minus `implants`). It runs only while the popover is open.
 */
export interface ImplantDetails {
  /** The implant type ids of the shown pilot (the skill source input): empty for none, All skills V and All skills 0 without a set. */
  ids(): readonly number[];
  bonuses: Pick<ImplantBonuses, 'get'>;
  evaluateWithout(fit: EngineFit): Promise<Evaluation>;
}
