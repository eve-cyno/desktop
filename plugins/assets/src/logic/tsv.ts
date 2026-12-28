// One cell of a tab-separated copy (Ctrl+C in the grid, the tables and the Export menu). Cell text can come from other players (contract titles,
// journal reasons, names): a tab or a line break would split the row or shift the columns in a spreadsheet, so each run becomes one space;
// and a text that starts with = + - @ would be evaluated as a formula when the rows are pasted, so it gets the same mark as the CSV export (logic/formula.ts).
import { FORMULA_START, formulaMark } from './formula.js';

/** A signed amount as the tables print it (`-1.2 M`, `+4,200`, `-12,400 ISK`, `-5.5 m³`, `-3%`): display text, not a formula, so it keeps its sign unmarked. */
const SIGNED_AMOUNT = /^[+-]\d[\d,]*(?:\.\d+)?(?: ?[kKMBT])?(?: ?ISK| ?m³|%)?$/;

/** `s` with every run of tabs and line breaks replaced by one space, then the formula mark unless `s` is a signed amount. */
export function tsvCell(s: string): string {
  const flat = s.replace(/[\t\r\n]+/g, ' ');
  return FORMULA_START.test(flat) && !SIGNED_AMOUNT.test(flat) ? formulaMark(flat) : flat;
}
