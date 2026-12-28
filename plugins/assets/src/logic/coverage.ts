// Coverage text and rounding. Pure.
import { S23COV } from '../strings.js';
import { fmtInt } from './format.js';

export interface CoverageCounts { items: number; priced: number; missing: number; stale: number; pending: number; copies: number }

/**
 * The coverage percentage, rounded down. `items === 0` -> null (no coverage line). Otherwise p = priced / items:
 *  p < 0.99:        floor(100 p)            (33, 99 only from 0.99 on);
 *  0.99 <= p < 1:   floor(1000 p) / 10      (99, 99.5, 99.9; one decimal);
 *  priced === items: 100, and 100 only then.
 * Use integer arithmetic (priced * 1000 / items) so that 99/100 gives exactly 99 and never 98.9.
 */
export function coveragePercent(items: number, priced: number): number | null {
  if (items <= 0) return null;
  if (priced >= items) return 100;
  if (priced * 1000 >= items * 990) return Math.floor((priced * 1000) / items) / 10;
  return Math.floor((priced * 100) / items);
}

/**
 * The coverage line. null when `items === 0`. While any row is pending: exactly `Partial: prices are still loading`.
 * Otherwise `Pricing done: <p> % of items have a price`, then ` · <n> without a price` when missing > 0, then ` · <n> stale` when stale > 0.
 * `<p>` has no trailing `.0` (99, not 99.0); `<n>` is a whole number with commas (fmtInt).
 */
export function coverageLine(c: CoverageCounts): string | null {
  const parts = coverageParts(c);
  return parts === null ? null : parts.map((x) => x.text).join(' · ');
}

/** The pieces of the coverage line, in order; the `without a price` piece is the one the Worth tab turns into a button (`unpriced`). Null when there is no line. */
export function coverageParts(c: CoverageCounts): { text: string; unpriced?: true }[] | null {
  if (c.items === 0) return null;
  if (c.pending > 0) return [{ text: S23COV.pending }];
  const p = coveragePercent(c.items, c.priced);
  if (p === null) return null;
  const parts: { text: string; unpriced?: true }[] = [{ text: S23COV.priced(String(p)) }];
  if (c.missing > 0) parts.push({ text: S23COV.withoutPrice(fmtInt(c.missing)), unpriced: true });
  if (c.stale > 0) parts.push({ text: S23COV.stale(fmtInt(c.stale)) });
  return parts;
}

/**
 * The coverage notes that apply, in this order:
 *  `Includes corporation assets.` when corp (the corporations are counted)
 *  `PLEX in the account vault is not counted: ESI does not report it.` when plex
 *  `<n> blueprint copies count as 0 ISK. Set a price to count them.` when copies > 1 (n with commas);
 *  `1 blueprint copy counts as 0 ISK. Set a price to count it.`   when copies === 1 (the singular for 1);
 *  `Contracts count their items where known, otherwise their asking price. The items of a contract are unknown until ...` when contractsOn (the whole text is S23COV.contracts)
 *  `Partial: <i> of <n> characters are synced.`                       when syncedCharacters < totalCharacters
 */
export function coverageNotes(o: { corp?: boolean; plex?: boolean; copies: number; contractsOn: boolean; syncedCharacters: number; totalCharacters: number }): string[] {
  const out: string[] = [];
  if (o.corp) out.push(S23COV.includesCorp); // first
  if (o.plex) out.push(S23COV.plex);
  if (o.copies === 1) out.push(S23COV.copyOne);
  else if (o.copies > 1) out.push(S23COV.copies(fmtInt(o.copies)));
  if (o.contractsOn) out.push(S23COV.contracts);
  if (o.syncedCharacters < o.totalCharacters) out.push(S23COV.partialChars(fmtInt(o.syncedCharacters), fmtInt(o.totalCharacters)));
  return out;
}
