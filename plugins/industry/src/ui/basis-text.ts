// What Review says about the prices of its plan: the source that really priced what the plan buys, read from the plan on screen.
import { counted } from '../plural.js';
import { HUB_LABEL, entryOf, formulaBasis } from '../prices/basis.js';
import { nameOf } from './market.js';
import { pricedFrom } from './wizard-plan.js';
import type { FPlan } from './wizard-plan.js';

/** Where the bought items of a plan are priced: whether some of them come from Home, whether some come from the hub, and how many items the hub sells at its sell price because it has no buy order for them, and how many formulas the plan charges (always at sell, so they never count as `noBid`); `homeKnown`: Home was read for everything bought at the hub. */
function sourcesOf(plan: FPlan): { home: boolean; hub: boolean; noBid: number; formulas: number; homeKnown: boolean } {
  const from = pricedFrom(plan), own = from?.own;
  const lines = [...plan.buyLines.map((b) => ({ ...b, formula: false })), ...(plan.formulas?.lines ?? []).filter((f) => f.cost !== null).map((f) => ({ typeId: f.typeId, quantity: 1, formula: true }))]
    .filter((b) => b.quantity > 0 && own?.has(b.typeId) !== true);
  const formulaTypes = new Set(lines.filter((b) => b.formula).map((b) => b.typeId));
  const heldOf = (t: number): bigint => plan.home?.fill.get(t) ?? 0n;
  // A formula is judged at sell (formulaBasis), as the plan priced it; an item at the project's basis.
  const hubEntry = (t: number): ReturnType<typeof entryOf> => (from === undefined ? null : entryOf(formulaTypes.has(t) ? formulaBasis(from.basis) : from.basis, from.cells.get(t), undefined, from.now));
  // An item the hub has no price for is charged at the Home price to the last unit, however few Home has.
  const atHub = new Set(lines.filter((b) => heldOf(b.typeId) < b.quantity && (from === undefined || hubEntry(b.typeId) !== null)).map((b) => b.typeId));
  const noBid = from?.side !== 'buy' ? [] : [...atHub].filter((t) => !formulaTypes.has(t) && hubEntry(t)?.fallback !== undefined);
  const formulas = from?.side !== 'buy' ? 0 : [...atHub].filter((t) => formulaTypes.has(t)).length;
  return { home: lines.some((b) => heldOf(b.typeId) > 0n), hub: atHub.size > 0, noBid: noBid.length, formulas, homeKnown: [...atHub].every((t) => from?.homeRead.has(t) === true) };
}

/** The price basis of a plan in words, to follow "priced at"; `side` is for a plan nothing is known about. */
export function basisText(plan: FPlan, hubName: string, side: 'sell' | 'buy'): string {
  const from = pricedFrom(plan);
  const hubLabel = from === undefined ? hubName : HUB_LABEL[from.basis.hub];
  const at = sourcesOf(plan);
  const sold = [...(at.noBid === 0 ? [] : [`${counted(at.noBid, 'item')} with no buy orders`]), ...(at.formulas === 0 ? [] : [counted(at.formulas, 'formula')])].join(' and ');
  const hub = `${hubLabel} ${from?.side ?? side}${sold === '' ? '' : ` (${hubLabel} sell for ${sold})`}`;
  const hauled = at.hub && plan.home?.atHub !== true && (plan.haul?.contracts ?? 0) > 0 ? `, with hauling from ${hubLabel}` : '';
  const set = from?.basis.home;
  if (plan.home === null || set === undefined) return `${hub}${hauled}`;
  const home = nameOf(set);
  if (plan.home.atHub) return `${hub}, your home market`;
  if (!at.home) return at.hub ? `${hub}${hauled}${at.homeKnown ? `; nothing is bought at ${home}` : ''}` : hub;
  return at.hub ? `${home} sell first, then ${hub} for the rest${hauled}` : `${home} sell`;
}

/** What to say while the project has no hauling; null when nothing has to be moved from the hub. */
export function unhauledText(plan: FPlan, hubName: string): string | null {
  const at = sourcesOf(plan);
  if (plan.home?.atHub === true || !at.hub) return null;
  const from = pricedFrom(plan);
  const hub = from === undefined ? hubName : HUB_LABEL[from.basis.hub];
  const what = at.home ? `The prices above leave out the cost of moving what you buy at ${hub}.` : `The prices above are ${hub} prices without the cost of moving them.`;
  return `${what} Fill the hauling fields on Projects › Defaults, then use them for this project.`;
}
