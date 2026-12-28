// The one formula mark of the Assets plugin. A spreadsheet evaluates a cell that starts with = + - @ (a tab or a CR can hide the sign),
// so text that can come from another player (a journal reason, a contract title, a structure or item name) gets a leading `'` before it leaves the plugin.
// Both paths use it: the CSV export (logic/csv.ts) and the tab-separated copy (logic/tsv.ts).

/** A cell that starts like this is a formula to a spreadsheet: a sign (ASCII or full-width) after any whitespace (a tab, a CR, a space, an ideographic space), or a tab or a CR at all. */
export const FORMULA_START = /^(?:[\t\r]|[\s\u3000]*[=+\-@＝＋－＠])/;

/** `s` with a leading `'` when it starts like a formula; every other text is returned as it is. */
export function formulaMark(s: string): string {
  return FORMULA_START.test(s) ? `'${s}` : s;
}
