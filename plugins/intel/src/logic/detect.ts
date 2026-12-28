// What a pasted or copied text is. The parser has the last word on each line; this only splits the text and keeps out what no line of intel looks like.
// It knows no system names, so it does not judge the words: a rule on sentences or punctuation here dropped real reports.
// A real Local list and a raw d-scan have not been seen yet, so both detectors stay off. The Local rule below is a shape only and unverified; a d-scan has no rule.
export const DETECT_LOCAL = false;
export const DETECT_DSCAN = false;

export interface DetectOptions { local: boolean; dscan: boolean }
export interface Detected { kind: 'intel' | 'local' | 'dscan' | 'other'; lines: string[]; total: number /* the text's lines that hold something */ }
export interface ChatLine { speaker: string; text: string; at: number | null }

const LOG_LINE = /^\[\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*\]\s*(.+?)\s+>\s+(.*)$/;   // the chat log's shape: `[ 2026.10.30 12:33:45 ] Pilot > text`, in UTC
const BARE_URL = /^(?:https?:\/\/|www\.)\S+$/i;
const NAME_LINE = /^[A-Za-z0-9][A-Za-z0-9' -]{2,36}$/;
const MAX_TEXT = 16 * 1024;   // the host's clipboard limit; the paste box gets the same
const MAX_LINE = 300;
const MAX_WORDS = 24;         // the longest real report of the capture has 23

/** The speaker, the message and the log time of a line copied from the chat; any other line is all message. */
export function splitChat(line: string): ChatLine {
  const m = LOG_LINE.exec(line);
  if (m === null) return { speaker: '', text: line, at: null };
  return { speaker: m[7], text: m[8], at: Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) };
}

function plausible(message: string): boolean {
  const t = message.trim();
  return t !== '' && !BARE_URL.test(t) && t.split(/\s+/).length <= MAX_WORDS;
}

/** Unverified: at least two lines, each shaped like a character name. */
const looksLikeLocal = (lines: string[]): boolean => lines.length >= 2 && lines.every(l => NAME_LINE.test(l) && l.split(' ').length <= 3);

export function detect(text: string, opts: DetectOptions = { local: DETECT_LOCAL, dscan: DETECT_DSCAN }): Detected {
  if (text.length > MAX_TEXT) return { kind: 'other', lines: [], total: 0 };
  const all = text.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '');
  if (opts.local && looksLikeLocal(all)) return { kind: 'local', lines: all, total: all.length };
  const lines = all.filter(l => l.length <= MAX_LINE && plausible(splitChat(l).text));
  return { kind: lines.length === 0 ? 'other' : 'intel', lines, total: all.length };
}
