// The facility label rule: one pure predicate for the editor's Save and the share code (export and import), so the editor never saves a
// label that export then refuses, and a pasted code never brings in a label that looks blank or like another one. Labels arrive in untrusted
// share codes. A label holds at least one visible character and no white space at either end, also when a permitted invisible character
// stands beyond it. Refused anywhere: control, format and private-use characters, unassigned code points, line and paragraph separators,
// lone surrogates, the blank fillers (Hangul fillers, the braille blank) and every default-ignorable code point, with three exceptions that
// text needs: the direction marks U+200E, U+200F and U+061C anywhere (RTL text), a variation selector U+FE00-U+FE0F right after a visible
// character, and U+200C/U+200D between two visible characters (an emoji with its variation selector counts as one). The store's own check
// (str 1..100) is unchanged, so a profile saved before this rule still loads; only Save and share apply it. Every invisible character in this
// file is written as a \u escape (test/share.test.ts checks the sources).

/** The longest label, in UTF-16 units: the store bound (store/validate.ts facilityShape) and the corporation import name (corp.ts). */
export const LABEL_MAX = 100;

/** Why a label is refused: its length, nothing visible in it, white space at either end, or an invisible or control character. */
export type LabelProblem = 'length' | 'blank' | 'padded' | 'invisible';

/** A code point that never shows on its own: tested after the permitted invisible characters, which it also matches. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u115F\u1160\u2800\u3164\uFFA0]/u;
const SPACE = /\p{White_Space}/u;
const SELECTOR = /[\uFE00-\uFE0F]/u;
const JOINER = /[\u200C\u200D]/u;
const MARK = /[\u200E\u200F\u061C]/u;
/** The invisible characters a label may hold. */
const PERMITTED = /[\uFE00-\uFE0F\u200C-\u200F\u061C]/gu;
/** What a clash check leaves out: every format or default-ignorable code point (the permitted ones among them) and the controls that are not white space. */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]|[^\P{Cc}\p{White_Space}]/gu;

/** A character that shows: not white space, not hidden. */
const visible = (c: string | undefined): boolean => c !== undefined && !SPACE.test(c) && !HIDDEN.test(c);

/** A joiner at `i` stands between two visible characters, or after a visible character with its variation selector. */
function joins(cs: readonly string[], i: number): boolean {
  const before = cs[i - 1];
  const after = visible(before) || (before !== undefined && SELECTOR.test(before) && visible(cs[i - 2]));
  return after && visible(cs[i + 1]);
}

/** Why the label cannot be saved or shared, or null when it can. */
export function labelProblem(s: unknown): LabelProblem | null {
  if (typeof s !== 'string' || s.length < 1 || s.length > LABEL_MAX) return 'length';
  if (s.trim() === '') return 'blank';
  const bare = withoutInvisible(s);
  if (bare.trim() !== bare) return 'padded';
  const cs = Array.from(s); // code points; a lone surrogate stays one element
  let shows = false;
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i]!;
    if (JOINER.test(c)) { if (!joins(cs, i)) return 'invisible'; continue; }
    if (SELECTOR.test(c)) { if (!visible(cs[i - 1])) return 'invisible'; continue; }
    if (MARK.test(c)) continue;
    if (HIDDEN.test(c)) return 'invisible';
    if (!SPACE.test(c)) shows = true;
  }
  return shows ? null : 'blank';
}

/** The problem in words, lower case and without a full stop, for a caller that puts it in a sentence. */
export function labelReason(p: LabelProblem): string {
  switch (p) {
    case 'length': return `label must be text of 1 to ${LABEL_MAX} characters`;
    case 'blank': return 'label is blank';
    case 'padded': return 'label starts or ends with white space';
    case 'invisible': return 'label holds an invisible or control character';
  }
}

/** The label without the invisible characters it may hold. */
export const withoutInvisible = (s: string): string => s.replace(PERMITTED, '');

/**
 * The label as a clash check compares it, so two labels that look the same clash: without the characters that show nothing, each run of
 * white space as one space, no white space at either end (a label stored before the rule can have it), composed (NFC). Only for comparing;
 * the stored label keeps its own form.
 */
export const labelKey = (s: string): string => s.replace(UNSEEN, '').replace(/\p{White_Space}+/gu, ' ').trim().normalize('NFC');

/** Drops joiners left at the end of a cut label: before a suffix they would join nothing. */
export const dropTrailingJoiners = (s: string): string => s.replace(/[\u200C\u200D]+$/u, '');

/** Cuts text to at most `max` UTF-16 units without splitting a surrogate pair. */
export function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const t = s.slice(0, max);
  const last = t.charCodeAt(t.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? t.slice(0, -1) : t;
}

/**
 * The n-th suffixed label `<base> (n)` (n from 2), cut to fit 100 characters: a joiner the cut leaves at the end goes; a cut that keeps
 * only direction marks takes the base without its invisible characters.
 */
export function suffixed(base: string, n: number): string {
  const suffix = ` (${n})`;
  const max = LABEL_MAX - suffix.length;
  const candidate = dropTrailingJoiners(cut(base, max)) + suffix;
  return labelProblem(candidate) === null ? candidate : cut(withoutInvisible(base), max) + suffix;
}

/**
 * The label itself when free, otherwise the first free suffixed label from 2 up. `clash` answers for a label key (labelKey): labels that
 * look the same clash. The share import and the corporation import both take their labels here.
 */
export function freeLabel(base: string, clash: (key: string) => boolean): string {
  if (!clash(labelKey(base))) return base;
  for (let n = 2; ; n++) {
    const candidate = suffixed(base, n);
    if (!clash(labelKey(candidate))) return candidate;
  }
}
