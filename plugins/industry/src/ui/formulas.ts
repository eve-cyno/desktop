// The cost of the reaction formulas the plan would have to buy. Each one is priced through the plugin's own price reader
// (quote.ts: the same Jita and Home path as every bought item); no new network permission. A formula is always priced at the hub's sell orders
// (formulaLive), also when the project's basis is hub buy: a bid for a formula is a joke. A formula with no sell order (at the hub or at Home)
// stays unpriced, with the reason the rows already use, never priced at the bid; the total counts the priced ones only.
import { formulaLive } from '../plan/snapshots.js';
import type { Live } from '../plan/snapshots.js';
import type { PriceCell } from '../prices/cache.js';
import type { NoEntryWhy } from '../prices/entry.js';
import { quote } from './quote.js';

export interface FormulaLine { typeId: number; name: string; cost: bigint | null; why: NoEntryWhy | null }
/** `atSell`: the project's side is buy and the formulas were priced at sell orders instead, the hub's or Home's (the drawer says so). Never stored. */
export interface FormulaPricing { lines: FormulaLine[]; total: bigint; atSell?: true }

/** Each formula once, in the order given, priced for one copy at sell; `total` is the sum of the priced ones. */
export function priceFormulas(list: ReadonlyArray<{ typeId: number; name: string }>, cellOf: (typeId: number) => PriceCell | undefined, live: Live): FormulaPricing {
  const lines: FormulaLine[] = [], atSell = formulaLive(live);
  let total = 0n;
  for (const f of list) {
    const q = quote(cellOf(f.typeId), atSell, 1n);
    lines.push({ typeId: f.typeId, name: f.name, cost: q.cost, why: q.why });
    if (q.cost !== null) total += q.cost;
  }
  return { lines, total, ...(atSell === live ? {} : { atSell: true as const }) };
}

export const FORMULAS_OFF_NOTE = 'Blueprints could not be read from Assets: reaction formulas are left out of the total.';

/**
 * What the total leaves out about reaction formulas, as sentences: the formulas with no price, and (when Assets does not share blueprints and
 * the plan runs a reaction) all of them. Build or buy and Review say the same words from here.
 */
export function formulaNotes(plan: { formulas?: FormulaPricing; formulasOff?: boolean }): string[] {
  const unpriced = (plan.formulas?.lines ?? []).filter((l) => l.cost === null).length;
  return [
    ...(unpriced > 0 ? [`${unpriced} ${unpriced === 1 ? 'formula' : 'formulas'} not priced, left out of the total`] : []),
    ...(plan.formulasOff === true ? [FORMULAS_OFF_NOTE] : []),
  ];
}
