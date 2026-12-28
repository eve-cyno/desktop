// Untrusted text: what the page does to a string from the model, the user, a tool or the data API before it is stored or drawn (the board's
// "Untrusted text: direction and control characters" rule). Pure. Every untrusted field also has dir="auto" and unicode-bidi:isolate in the CSS.

// Gone from every field: embedding, override and isolate controls (U+202A..U+202E, U+2066..U+2069).
const BIDI = '\\u202A-\\u202E\\u2066-\\u2069';
// Gone from one-line fields only: the directional marks, the Arabic letter mark, the zero-width and other invisible characters (so a name cannot hide text
// in itself): U+200E U+200F U+061C U+200B..U+200D U+2060 U+FEFF U+180E U+2061..U+2064 U+034F U+115F U+1160 U+3164 U+FFF9..U+FFFB, and the Unicode tag block.
const INVISIBLE = '\\u200E\\u200F\\u061C\\u200B-\\u200D\\u2060\\uFEFF\\u180E\\u2061-\\u2064\\u034F\\u115F\\u1160\\u3164\\uFFF9-\\uFFFB\\u{E0000}-\\u{E007F}';
const LINE_DROP = new RegExp(`[${BIDI}${INVISIBLE}]`, 'gu');
const ANY_CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;

/** A conversation title, a tool name, a citation name, licence or URL, a reason line, an aria-label or title built from them: one line, no hidden characters. */
export function cleanLine(s: string): string {
  return s.replace(LINE_DROP, '').replace(ANY_CONTROL, ' ').replace(/ {2,}/g, ' ').trim();
}

const FLAG_BASE = 0x1f3f4; // black flag: the start of an emoji flag sequence (England, Scotland, Wales) made of tag characters
const TAG_FIRST = 0xe0000, TAG_LAST = 0xe007f; // the Unicode tag block; U+E007F cancels a tag sequence

/**
 * The text of a message (user or model). Gone: U+202A..U+202E, U+2066..U+2069 and the tag block U+E0000..U+E007F, except the tag characters of an emoji flag
 * sequence (U+1F3F4 followed by tag characters up to and including U+E007F). Kept: line feed and tab, ZWJ and ZWNJ (emoji sequences, joined scripts), the marks
 * U+200E and U+200F. Every other C0 and C1 control becomes a space. CR LF and CR become LF.
 *
 * It works on the joined text, however the text arrives: `push` takes a delta and gives the cleaned part of the text up to there, `end` the rest.
 * What has to wait for the next delta is kept: a CR (it may be the first half of a CR LF) and a high surrogate (the first half of an astral character).
 * Characters that are dropped do not count: CR, RLO, LF is one LF.
 */
export class TextCleaner {
  private crWaits = false;
  private high = '';
  private inFlag = false;

  push(delta: string): string {
    let s = this.high + delta;
    this.high = '';
    const last = s.charCodeAt(s.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) { this.high = s.slice(-1); s = s.slice(0, -1); }
    let out = '';
    for (const ch of s) {
      const cp = ch.codePointAt(0)!;
      if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) continue;
      if (cp >= TAG_FIRST && cp <= TAG_LAST) {
        if (!this.inFlag) continue;
        if (cp === TAG_LAST) this.inFlag = false;
        out += this.take(ch);
        continue;
      }
      this.inFlag = cp === FLAG_BASE;
      if (cp === 13) { if (this.crWaits) out += '\n'; this.crWaits = true; continue; }
      if (cp === 10) { out += '\n'; this.crWaits = false; continue; } // a waiting CR and this LF are one line feed
      if ((cp < 0x20 && cp !== 9) || (cp >= 0x7f && cp <= 0x9f)) out += this.take(' ');
      else out += this.take(ch);
    }
    return out;
  }

  /** A character that stays: a CR that was waiting is a line feed of its own. */
  private take(ch: string): string {
    if (!this.crWaits) return ch;
    this.crWaits = false;
    return `\n${ch}`;
  }

  /** The end of the text: a CR that was waiting is a line feed; a half character is kept as it is. */
  end(): string {
    const out = (this.crWaits ? '\n' : '') + this.high;
    this.crWaits = false;
    this.high = '';
    this.inFlag = false;
    return out;
  }
}

export function cleanMessage(s: string): string {
  const c = new TextCleaner();
  return c.push(s) + c.end();
}
