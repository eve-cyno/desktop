// The shopping list: one `<type name><TAB><quantity>` line per item still missing. Whether the game's multibuy
// takes this form is not verified. Quantities carry no digit separators.
import type { StockRow } from './stockpile.js';

export function shoppingList(rows: readonly StockRow[], typeName: (id: number) => string): { text: string; lines: number } {
  const lines: string[] = [];
  for (const r of rows) if (r.missing > 0) lines.push(`${typeName(r.typeId)}\t${r.missing}`);
  return { text: lines.join('\n'), lines: lines.length };
}
