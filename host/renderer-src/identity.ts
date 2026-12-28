// An update that changes who the plugin is (market/updates.ts identityOf): what the review prompt and the Marketplace page say about it, as text.
// The design has no drawing for it, so the prompt reuses the "Not signed" row's form (`.sum.bad`) and the page its review line (a repo-only
// fallback, divergence.md). A name or an author that only LOOKS like the old one (the host flags `lookalike`) is shown with the code points of
// the characters that differ, ASCII ones included (l and I, rn and m), so the two read differently even where they print alike.
import type { UpdateIdentity } from '../shared/hostui';

const cp = (ch: string): string => `U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

/** The code points of a text in order, "U+0072 U+006E", or "nothing" for an empty one. */
const spell = (s: string): string => (s === '' ? 'nothing' : [...s].map(cp).join(' '));

/** The parts of `a` and `b` that differ: what lies between their common start and their common end, in each. */
export function differing(a: string, b: string): [string, string] {
  const x = [...a], y = [...b];
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let q = 0;
  while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
  return [x.slice(p, x.length - q).join(''), y.slice(p, y.length - q).join('')];
}

// Double quotes and the marks that print like them: inside a value each is shown by its code point, so only the sentence's own curly quotes
// bound a name or an author (a name holding ” to “ cannot fake where it ends). Beside the ASCII one and U+201C to U+201F: the double primes U+2033 and
// U+2036, the modifier letters that draw a double quote (U+02BA double prime, U+02DD double acute accent, U+02EE double apostrophe), Hebrew gershayim
// U+05F4, the reversed low quote U+2E42, the heavy ornaments U+275D and U+275E, the ideographic ones U+301D to U+301F, the fullwidth U+FF02 and the
// ornamental double quotes U+1F676 to U+1F678.
const QUOTES = /["\u02BA\u02DD\u02EE\u05F4\u201C-\u201F\u2033\u2036\u275D\u275E\u2E42\u301D-\u301F\uFF02\u{1F676}-\u{1F678}]/gu;

/** The text between curly quotes, its quote marks spelled. */
function shown(s: string | null): string {
  return s === null ? 'none' : `“${s.replace(QUOTES, ch => `[${cp(ch)}]`)}”`;
}

/** "from “a” to “b”", with what differs spelled after it when the two only look alike. */
function change(from: string | null, to: string | null, look: boolean): string {
  const said = `from ${shown(from)} to ${shown(to)}`;
  if (!look || from === null || to === null) return said;
  const [a, b] = differing(from, to);
  return `${said} (${spell(a)} becomes ${spell(b)})`;
}

/** True when the author or the name changed to a text that looks like the old one. */
export const lookalike = (i: UpdateIdentity): boolean => i.author?.lookalike === true || i.name?.lookalike === true;

/**
 * The sentences of an identity change, one per thing that changed: a manual copy the marketplace would take over, the author, the name.
 * Empty when the host sent no change.
 */
export function identityLines(i: UpdateIdentity): string[] {
  const out: string[] = [];
  if (i.manual) out.push('The installed copy did not come from the marketplace. This update would replace it.');
  if (i.author) out.push(`Author changes ${change(i.author.from, i.author.to, i.author.lookalike === true)}.`);
  if (i.name) out.push(`Name changes ${change(i.name.from, i.name.to, i.name.lookalike === true)}.`);
  if (lookalike(i)) out.push('The new text looks like the old one but is spelled differently.');
  return out;
}

/** Why an update waits for the user: the Status tag and the card's tag say it in one word. */
export type UpdateKind = 'alike' | 'changed' | 'review';
/**
 * The one word for an update that needs the user, by precedence: looks alike > changed (another author or name, or a copy installed by hand) >
 * needs review (it asks for more). Null for a plain update.
 */
export function updateKind(r: { review: boolean; identity?: UpdateIdentity }): UpdateKind | null {
  if (r.identity && identityLines(r.identity).length > 0) return lookalike(r.identity) ? 'alike' : 'changed';
  return r.review ? 'review' : null;
}
export const KIND_WORD: Record<UpdateKind, string> = { alike: 'looks alike', changed: 'changed', review: 'needs review' };

/** A version up to its first hyphen ("1.0.0" for "1.0.0-beta.2"): the 130 px Status column holds two lines of "Update <version> · needs review". */
export const cutVersion = (v: string): string => (v.includes('-') ? v.slice(0, v.indexOf('-')) : v);

/**
 * Why an update waits for the user, as the words after the versions in Settings, Updates (the update row's sub-lines): the identity change first ("looks alike",
 * "changed (installed by hand)", "author changed", "name changed", "author and name changed", by the same precedence as `updateKind`; a copy installed by hand whose author or name also changed reads both), then "asks for new
 * permissions" (a permission reset or a background request alone is "needs review"). Empty for a plain update.
 */
export function updateWaits(r: { review: boolean; identity?: UpdateIdentity; newPermissions?: true }): string[] {
  const out: string[] = [];
  const i = r.identity;
  if (i && identityLines(i).length > 0) {
    const who = i.author && i.name ? 'author and name changed' : i.author ? 'author changed' : i.name ? 'name changed' : null;
    if (lookalike(i)) out.push('looks alike');
    else {
      if (i.manual) out.push('changed (installed by hand)'); // a hand-installed copy whose author or name also changed says both
      if (who !== null) out.push(who);
    }
  }
  if (r.newPermissions) out.push('asks for new permissions');
  else if (r.review && out.length === 0) out.push(KIND_WORD.review);
  return out;
}
