// The EFT line rule of the real engine, in one place. It mirrors `cynod/internal/engine/parse.go` (handleParse) and
// `fit/eftlines.go` (eftHeaderRE, eftNameRE): the fake engine parses with it, and the doctrine scanner uses it so its blocks start at the
// engine's headers; the importer pairs a block with a fit by header line (`ParsedFit.line`). Change it only together with the Go side and the contract tests (`test/engine.contract.test.ts`).
//
// Per line of `text.split('\n')`:
//   1. a blank line or a Markdown code fence (three backticks and an optional language tag) is skipped;
//   2. a line that starts with `//` is a comment;
//   3. `[Empty <High|Hi|Med|Mid|Medium|Low|Rig|Sub...> slot]` is a placeholder, never a header;
//   4. `[<hull>,` starts a fit: the comma is required, the closing `]` is optional and text may follow it;
//   5. anything else is an item line (before the first header it belongs to the first fit, as an unresolved line).

/** Go's `unicode.IsSpace` set, which `strings.TrimSpace` strips. JS `trim()` differs: it also strips U+FEFF and keeps U+0085. */
const GO_SPACE = '\\t\\n\\v\\f\\r \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const GO_TRIM = new RegExp(`^[${GO_SPACE}]+|[${GO_SPACE}]+$`, 'gu');

/** Go's `strings.TrimSpace`. */
export function goTrim(s: string): string { return s.replace(GO_TRIM, ''); }

const FENCE = /^```[A-Za-z0-9_-]*$/;
// Go's `\s` is `[\t\n\f\r ]` (no \v, nothing beyond ASCII); `iu` folds case the way Go's `(?i)` does.
const PLACEHOLDER = /^\[empty[\t\n\f\r ]+(high|hi|med|mid|medium|low|rig|sub[A-Za-z0-9_]*)[\t\n\f\r ]+slot\]$/iu;
const HEADER = /^\[([\s\S]+?),/;
const NAME = /^\[[\s\S]+?,[\t\n\f\r ]*([\s\S]*?)[\t\n\f\r ]*\]?[\t\n\f\r ]*$/;

export type EftLineKind = 'blank' | 'fence' | 'comment' | 'placeholder' | 'header' | 'item';
export interface EftLine {
  kind: EftLineKind;
  /** The line trimmed the way Go does. */
  text: string;
  /** `header` only: the hull name as written (trimmed) and the fit name after the first comma. */
  hull?: string;
  name?: string;
}

/** Classifies one raw line (no `\n` in it) by the rule above. */
export function classifyEftLine(raw: string): EftLine {
  const text = goTrim(raw);
  if (text === '') return { kind: 'blank', text };
  if (FENCE.test(text)) return { kind: 'fence', text };
  if (text.startsWith('//')) return { kind: 'comment', text };
  if (PLACEHOLDER.test(text)) return { kind: 'placeholder', text };
  const m = HEADER.exec(text);
  const hull = m ? goTrim(m[1]!) : '';
  if (m && hull !== '') return { kind: 'header', text, hull, name: NAME.exec(text)?.[1] ?? '' };
  return { kind: 'item', text };
}

/** The header of a line (`[Hull, Name` with an optional `]` and optional text after it), or `null` when the line is anything else. */
export function eftHeader(raw: string): { hull: string; name: string; text: string } | null {
  const l = classifyEftLine(raw);
  return l.kind === 'header' ? { hull: l.hull!, name: l.name!, text: l.text } : null;
}
