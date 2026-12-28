// Text on its way to `fit.parse` (a paste, a file, a drag-drop, a backup chunk, a model's EFT): the host refuses a C0 control other than tab, LF and CR with bad_params,
// so one stray NUL (a clipboard that ends in one, a file saved with one) would reject a whole import. Each such control becomes a space; the three allowed ones stay.
const C0_NOT_WS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

export function cleanParseText(text: string): string {
  return text.replace(C0_NOT_WS, ' ');
}
