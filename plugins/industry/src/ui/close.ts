// The close call of a row. When the cost of building a node and the cost of buying it are within 5 % of each other, the row says
// so, as the board draws it: "Build · saves 140 M (3.7 %)" or "Buy · building saves only 2.3 % · price not checked for this amount".
// The test is exact in hundredths of ISK: |build - buy| x 20 <= the dearer cost. The saving is a share of the dearer cost.
import { el, iskShort } from './dom.js';
import { counted } from '../plural.js';
import type { FNode } from './wizard-plan.js';

export const HOOKS: string[] = [];
export const CLASSES = ['in-note', 'in-thin'];
export const STATES: string[] = [];

export interface CloseCall { pick: 'build' | 'buy'; saves: bigint; pct: number }

/** Null unless both costs are known and within 5 %; `pick` is the cheaper one (a tie builds). */
export function closeCall(n: Pick<FNode, 'buildCost' | 'buyCost'>): CloseCall | null {
  const { buildCost: b, buyCost: y } = n;
  if (b === null || y === null) return null;
  const dearer = b > y ? b : y;
  if (dearer <= 0n) return null;
  const saves = b > y ? b - y : y - b;
  if (saves * 20n > dearer) return null;
  return { pick: b <= y ? 'build' : 'buy', saves, pct: Number((saves * 10_000n) / dearer) / 100 };
}

const pctText = (p: number): string => `${(Math.round(p * 10) / 10).toFixed(1)} %`;
const iskText = (h: bigint): string => iskShort(Number(h) / 100);

export interface BuildHint { k: 'build' | 'buy' | 'close' | 'none'; text: string; pick: 'build' | 'buy' | null; /** True only for the same cost on both sides ('Close call \u00b7 Same cost'; `pick` is then 'build'). */ tie: boolean }

/** The reaction formulas only the Build side has to buy, as part of a saving: how many and what they cost. */
export interface FormulaPart { n: number; cost: bigint }

/**
 * the hint of a row or group, from its build total and its buy cost at the plan's price basis (the caller passes the cost of that
 * basis). Advice only: nothing here changes a decision. No price on either side: "No price to compare". `formula` is in `build` already: no cell
 * of the row shows it, so the hint names it ("Buy saves 9.14 M ISK (building needs a formula, 9.25 M ISK)").
 */
export function buildHint(build: bigint | null, buy: bigint | null, formula: FormulaPart | null = null): BuildHint {
  if (build === null || buy === null) return { k: 'none', text: 'No price to compare', pick: null, tie: false };
  const n = formula?.n ?? 0;
  const what = build < buy ? `${counted(n, 'formula')} to buy counted` : `building needs ${n === 1 ? 'a formula' : `${n} formulas`}`;
  const part = formula === null ? '' : `${what}, ${iskText(formula.cost)}`;
  const tail = part === '' ? '' : ` (${part})`;
  if (build === buy) return { k: 'close', text: `Close call \u00b7 Same cost${tail}`, pick: 'build', tie: true };
  const c = closeCall({ buildCost: build, buyCost: buy });
  if (c !== null) return { k: 'close', text: `Close call \u00b7 ${c.pick === 'build' ? 'Build' : 'Buy'} saves ${iskText(c.saves)} (${pctText(c.pct)}${part === '' ? '' : `; ${part}`})`, pick: c.pick, tie: false };
  const pick = build < buy ? 'build' : 'buy';
  return { k: pick, text: `${pick === 'build' ? 'Build' : 'Buy'} saves ${iskText(build < buy ? buy - build : build - buy)}${tail}`, pick, tie: false };
}

export type BestMark = 'best' | 'part' | 'tie';

export interface BestIn {
  /** What buildHint returned for this row. */
  hint: BuildHint;
  /** The row has no verdict to show: a ghost, a bought or split Tree row, or nothing left to buy. */
  blank: boolean;
  /** Fully covered by stock. */
  fully: boolean;
  blocked: boolean;
  /**
   * Both figures are of the drawn plan and on its price basis (`onPlanBasis` in wizard-late.ts). When one is not, neither cell is marked,
   * whichever is cheaper: a missing mark is fine, a false one is not.
   */
  onBasis: boolean;
  /**
   * Good-price units the home market fills (the sum over the bought lines of min(line qty, fill)), of the units bought; null without a
   * home market split (also the older `market` basis).
   */
  home: { units: number; total: number } | null;
  /** The plan's Buy cell exists in this view. */
  buyShown: boolean;
}

/**
 * the best-price mark of the Build cost cell and of the plan's Buy cell, from the same verdict as the Hint column. 'part' is a
 * best Buy of which the home market fills only some units at the good price.
 */
export function bestOf(i: BestIn): { build: BestMark | null; buy: BestMark | null } {
  const none = { build: null, buy: null };
  if (i.blank || i.fully || i.blocked || !i.onBasis || i.hint.pick === null) return none;
  if (i.hint.tie) return { build: 'tie', buy: i.buyShown ? 'tie' : null };
  if (i.hint.pick === 'build') return { build: 'best', buy: null };
  if (!i.buyShown) return none;
  const part = i.home !== null && i.home.units > 0 && i.home.units < i.home.total;
  return { build: null, buy: part ? 'part' : 'best' };
}

/**
 * The note under a close row, or null when the row is no close call. `bought` is the decision now: a bought row names what building would
 * save, a built row what it saves against buying.
 */
export function closeNote(n: Pick<FNode, 'buildCost' | 'buyCost'>, bought: boolean): HTMLElement | null {
  const c = closeCall(n);
  if (c === null) return null;
  const note = el('span', { cls: 'in-note' });
  const own = c.pick === (bought ? 'buy' : 'build');   // the decision now is the cheaper one
  const rest = own ? ` · saves ${iskText(c.saves)} (${pctText(c.pct)})` : ` · ${bought ? 'building' : 'buying'} saves only ${pctText(c.pct)}`;
  note.append(el('b', { text: bought ? 'Buy' : 'Build' }), document.createTextNode(rest));
  if (!own) note.append(document.createTextNode(' · '), el('span', { cls: 'in-thin', text: 'price not checked for this amount' }));
  return note;
}
