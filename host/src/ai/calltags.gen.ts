// GENERATED from host/shared/calltags.ts by scripts/sync-shared.mjs: do not edit.
// The tags of the text tool protocol: where a call opens and closes in the model's reply. One grammar for every reader: AI Chat's parser and `defuse`
// (plugins/aichat/src/logic/textproto.ts) and the host's `blocks=` count of an ask reply (host/src/ai/service.ts). Pure, and it imports nothing:
// host/scripts/sync-shared.mjs copies it to plugins/aichat/src/logic/calltags.gen.ts and host/src/ai/calltags.gen.ts.
// Two forms open a call. The protocol's own `<tool_call>` (exactly so: lower case, no space), closed by `</tool_call>`. And the native markup a Claude model
// sometimes writes as plain text when it has no tools: `<invoke name="NAME">`, closed by `</invoke>`, its body only `<parameter name="KEY">VALUE</parameter>`
// items. The native tags take any ASCII case of the tag and attribute names; 1 to 16 spaces, tabs, CRs or LFs between the tag name and `name`; 0 to 16 around
// `=` and before `>` (in a closing tag too); a value in double quotes of at most 256 characters with no `"`, `<` or `>`. Nothing else is a native tag: no space
// after `<` or `</`, no other attribute, no single quotes, no namespace prefix, no self-closing tag.
// Every native tag starts with a NATIVE_TAG match (`<invoke`, `</invoke`, `<parameter`, `</parameter`, any case, before whitespace or `>`), and every scan
// below starts at one. CALL_LIKE (`looksLikeCall`: what looks like a call tag, read or not) is broader, and every NATIVE_TAG match is one of its matches.
// `defuse` breaks every CALL_LIKE match, so a defused text holds no tag of either form and nothing `looksLikeCall` flags. Every quantifier is
// bounded, so each scan is linear.

export const OPEN = '<tool_call>';
export const CLOSE = '</tool_call>';

/** The whitespace a tag allows, as the body of a character class: space, tab, CR and LF. Every tag pattern below takes it from here. */
const WS = ' \\t\\r\\n';
const W1 = `[${WS}]{1,16}`;
const W0 = `[${WS}]{0,16}`;
/** ` name="VALUE">`: the one attribute of a native opening tag. Group 1 is the value. */
const ATTR = `${W1}name${W0}=${W0}"([^"<>]{0,256})"${W0}>`;
const INVOKE_OPEN = `<invoke${ATTR}`;
const INVOKE_CLOSE = `<\\/invoke${W0}>`;
const PARAM_OPEN = `<parameter${ATTR}`;
const PARAM_CLOSE = `<\\/parameter${W0}>`;
const NATIVE_TAG = `<(\\/?(?:invoke|parameter)(?=[${WS}>]))`;
/** The protocol tag as `defuse` breaks it: any case, and up to 16 whitespace characters before and after a `/` (the parser itself reads `<tool_call>` only). */
const TOOL_CALL_TAG = `<(${W0}\\/?${W0})tool_call`;

/** Where a call opens: `[start, end)` is the opening tag; `name` is the raw value of a native tag's name, null for the `<tool_call>` form. */
export interface Opening { start: number; end: number; name: string | null }

/**
 * The openings of `text`, from left to right: `next(from)` is the first opening that starts at or after `from`, or null; `from` never goes back. Each form's
 * next match is kept between calls (none of them can start inside another: a tag holds no `<` after its first character), so a forward scan reads the text once.
 */
export function scanner(text: string): (from: number) => Opening | null {
  const re = new RegExp(INVOKE_OPEN, 'gi');
  let json = -2; // the index of the next OPEN at or after the last `from`; -2: not searched yet; -1: none left
  let native: RegExpExecArray | null | undefined; // the same for the native opening tag; undefined: not searched yet; null: none left
  return (from) => {
    if (json === -2 || (json >= 0 && json < from)) json = text.indexOf(OPEN, from);
    if (native === undefined || (native !== null && native.index < from)) { re.lastIndex = from; native = re.exec(text); }
    if (json < 0 && native === null) return null;
    if (native === null || (json >= 0 && json < native.index)) return { start: json, end: json + OPEN.length, name: null };
    return { start: native.index, end: native.index + native[0].length, name: native[1]! };
  };
}

/** The closing tag of the block `o` opens: the first one after its opening tag, or null when the block runs to the end of the text. */
export function closeOf(text: string, o: Opening): { start: number; end: number } | null {
  if (o.name === null) {
    const at = text.indexOf(CLOSE, o.end);
    return at < 0 ? null : { start: at, end: at + CLOSE.length };
  }
  const re = new RegExp(INVOKE_CLOSE, 'gi');
  re.lastIndex = o.end;
  const m = re.exec(text);
  return m === null ? null : { start: m.index, end: m.index + m[0].length };
}

/**
 * The parameter items of a native block's body, in order, as the raw key and the raw value text (the value runs to the first closing tag after its opening
 * tag). Null when the body is anything else: text outside the items (whitespace aside), an opening tag that is not a parameter tag, an item with no closing
 * tag, or more than `max` items.
 */
export function paramsOf(body: string, max: number): { key: string; value: string }[] | null {
  const open = new RegExp(PARAM_OPEN, 'iy');
  const close = new RegExp(PARAM_CLOSE, 'gi');
  const space = new RegExp(`[${WS}]*`, 'y');
  const items: { key: string; value: string }[] = [];
  let at = 0;
  for (;;) {
    space.lastIndex = at;
    space.exec(body);
    at = space.lastIndex;
    if (at === body.length) return items;
    if (items.length >= max) return null;
    open.lastIndex = at;
    const m = open.exec(body);
    if (m === null) return null;
    close.lastIndex = open.lastIndex;
    const c = close.exec(body);
    if (c === null) return null;
    items.push({ key: m[1]!, value: body.slice(open.lastIndex, c.index) });
    at = c.index + c[0].length;
  }
}

/** The longest opening tag of either form: `<invoke`, 16 whitespace characters, `name`, 16, `=`, 16, a quoted value of 256, 16, `>`. */
export const OPENING_MAX = 7 + 16 + 4 + 16 + 1 + 16 + 258 + 16 + 1;

/** The openings of both forms in `text`, those inside a block or with no closing tag too (the host's `blocks=` count; not the parser's calls). */
export function countOpenings(text: string): number {
  const next = scanner(text);
  let n = 0;
  for (let o = next(0); o !== null; o = next(o.end)) n++;
  return n;
}

/**
 * `countOpenings` over a text that arrives in pieces (a streamed reply), holding fewer than OPENING_MAX characters of it: `push` each piece; `count` is the
 * openings of the text so far. An opening cut between two pieces counts once, when its final piece arrives. Every opening tag ends with `>` and holds no `<`
 * after its first character, so an opening found is never found again, and one that has not closed yet starts in the characters kept.
 */
export class OpeningCounter {
  count = 0;
  private tail = '';
  push(piece: string): void {
    const text = this.tail + piece;
    const next = scanner(text);
    let at = 0;
    for (let o = next(0); o !== null; o = next(o.end)) { this.count++; at = o.end; }
    this.tail = text.slice(Math.max(at, text.length - (OPENING_MAX - 1)));
  }
  /** The characters kept for an opening that is not complete yet. */
  get held(): number { return this.tail.length; }
}

const NATIVE_TAG_ONE = new RegExp(NATIVE_TAG, 'i');
/** True when `s` holds the start of a native tag (open or close, invoke or parameter). */
export const hasNativeTag = (s: string): boolean => NATIVE_TAG_ONE.test(s);

/**
 * What looks like the start of a call tag, read or not: `<tool_call`, `<invoke`, `<parameter` or the native wrapper `<function_calls`, open or closing, any
 * case, with up to 16 whitespace characters after `<` and around a `/`, and an optional `prefix:`. Broader than the parser on purpose (every NATIVE_TAG match
 * and every `<tool_call` is one): it finds a call the model meant but the parser could not read, and markup that must never be shown as an answer.
 */
const CALL_LIKE = `<${W0}\\/?${W0}(?:[a-z][\\w-]{0,31}:)?(?:tool_call|invoke|parameter|function_calls)\\b`;
const CALL_LIKE_ONE = new RegExp(CALL_LIKE, 'i');
/** True when `text` holds a CALL_LIKE match: AI Chat's correction of unreadable call markup (toolloop.ts) and its finalAnswer test (askrun.ts). */
export const looksLikeCall = (text: string): boolean => CALL_LIKE_ONE.test(text);

/**
 * Where AI Chat's cleanMessage (plugins/aichat/src/logic/sanitize.ts, which finalAnswer runs before looksLikeCall) changes a text so that a tag start can
 * appear: it drops the bidi controls U+202A..U+202E and U+2066..U+2069 and the tag block U+E0000..U+E007F, writes CR LF as LF (dropped characters between
 * them too), and turns every other control character but tab, LF and CR into a space.
 */
const CLEANED = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]|\uDB40[\uDC00-\uDC7F]|\r\n/;

/**
 * The index in `text` of the `<` of every CALL_LIKE match in `text` as cleanMessage leaves it (every tag-block character dropped, a little more than it
 * drops), from left to right. A `<` is never dropped or changed, so each match maps back to one.
 */
function cleanedStarts(text: string): number[] {
  const view: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) continue;
    if (c === 0xdb40) { const d = text.charCodeAt(i + 1); if (d >= 0xdc00 && d <= 0xdc7f) { i++; continue; } }
    // A CR waits in cleanMessage until the next character it keeps: an LF then makes one LF with it, even with dropped characters between.
    // Dropped characters are never pushed, so the view ends in that CR exactly when CR, dropped characters and this LF came in a row.
    if (c === 10 && view[view.length - 1] === '\r') { view.pop(); at.pop(); }
    view.push((c < 0x20 && c !== 9 && c !== 10 && c !== 13) || (c >= 0x7f && c <= 0x9f) ? ' ' : text.charAt(i));
    at.push(i);
  }
  const v = view.join('');
  const re = new RegExp(CALL_LIKE, 'gi');
  const starts: number[] = [];
  for (let m = re.exec(v); m !== null; m = re.exec(v)) starts.push(at[m.index]!);
  return starts;
}

const TOOL_CALL_TAG_ALL = new RegExp(TOOL_CALL_TAG, 'gi');
const CALL_LIKE_ALL = new RegExp(CALL_LIKE, 'gi');
/**
 * Text from outside the model (a tool result, a fit name, the domain note, the user's request) as the model may read it under the text protocol: every
 * `<tool_call` and `</tool_call` (any case, whitespace inside allowed) is written `<tool-call` and `</tool-call`, and the `<` of every other CALL_LIKE match
 * (every native tag start among them) is written `‹` (U+2039, which no normalization turns back into `<`), in the text as it is and in the text as
 * cleanMessage leaves it. Same length. A defused text holds no opening of either form, so it never parses as a call, and looksLikeCall finds nothing in it,
 * before or after cleanMessage. It is not proof against the model: a model that writes the text back with `<` for `‹` writes markup, which toolloop.ts
 * corrects and finalAnswer never shows.
 */
export function defuse(content: string): string {
  const t = content.replace(TOOL_CALL_TAG_ALL, '<$1tool-call').replace(CALL_LIKE_ALL, (m) => `\u2039${m.slice(1)}`);
  if (!CLEANED.test(t)) return t;
  let out = '';
  let from = 0;
  for (const i of cleanedStarts(t)) { out += `${t.slice(from, i)}\u2039`; from = i + 1; }
  return out + t.slice(from);
}
