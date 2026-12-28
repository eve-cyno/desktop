// Untrusted text (fit names, descriptions, comments, community fields): what the page does to a string before it is drawn. Follows the AI Chat rule
// (plugins/aichat/src/logic/sanitize.ts, re-implemented here, not imported): bidi controls gone from every field; one-line fields also lose the invisible
// characters and become one line; multi-line text keeps LF, tab, ZWJ/ZWNJ (emoji, joined scripts) and the directional marks. Every untrusted field also gets
// dir="auto" (the core CSS isolates it with unicode-bidi). Text is only ever written with textContent.

// Gone everywhere: embedding, override and isolate controls U+202A..U+202E, U+2066..U+2069.
const BIDI = '\\u202A-\\u202E\\u2066-\\u2069';
// Gone from one-line fields: marks and invisible characters, so a name cannot hide text in itself, and the Unicode tag block.
const INVISIBLE = '\\u200E\\u200F\\u061C\\u200B-\\u200D\\u2060\\uFEFF\\u180E\\u2061-\\u2064\\u034F\\u115F\\u1160\\u3164\\uFFF9-\\uFFFB\\u{E0000}-\\u{E007F}';
const LINE_DROP = new RegExp(`[${BIDI}${INVISIBLE}]`, 'gu');
const ANY_CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;

/** A name, a title, a one-line field, an aria-label built from them: one line, no hidden characters. */
export function cleanLine(s: string): string {
  return s.replace(LINE_DROP, '').replace(ANY_CONTROL, ' ').replace(/ {2,}/g, ' ').trim();
}

const FLAG_BASE = 0x1f3f4; // black flag: start of an emoji flag sequence made of tag characters (England, Scotland, Wales)
const TAG_FIRST = 0xe0000, TAG_LAST = 0xe007f;

/** Multi-line text (a description, a comment): bidi controls and stray tag characters gone, CR and CRLF become LF, other C0/C1 controls become a space. */
export function cleanText(s: string): string {
  let out = '';
  let inFlag = false;
  const chars = Array.from(s.replace(/\r\n?/g, '\n'));
  for (const ch of chars) {
    const cp = ch.codePointAt(0)!;
    if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) continue;
    if (cp >= TAG_FIRST && cp <= TAG_LAST) {
      if (!inFlag) continue;
      if (cp === TAG_LAST) inFlag = false;
      out += ch;
      continue;
    }
    inFlag = cp === FLAG_BASE;
    if ((cp < 0x20 && cp !== 9 && cp !== 10) || (cp >= 0x7f && cp <= 0x9f)) out += ' ';
    else out += ch;
  }
  return out;
}

/** Puts untrusted text into an element: cleaned, as text, with dir="auto". */
export function setUntrusted(e: HTMLElement, text: string, opts: { multiline?: boolean } = {}): void {
  e.setAttribute('dir', 'auto');
  e.textContent = opts.multiline === true ? cleanText(text) : cleanLine(text);
}
