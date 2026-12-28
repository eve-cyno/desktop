// The Markdown a copy of the chat writes (issue #57): pure, no DOM and no host. It reads only what the page shows (role, text, state, error, and per tool call its
// name, state, reason and attribution). It never reads Conversation.messages (tool arguments and results live there), ids, provider, model or any reasoning.
import type { ChatItem } from './history.js';
import { cleanLine } from './sanitize.js';
import { REASON_LINE, W } from './words.js';

const FOOTER_URL = 'https://eve-cyno.dev';
const LEGAL = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
const STOPPED = '_The answer stopped before it finished._';
const MAX_FIELD = 300;

const footer = (date: string): string => `\n---\nExported from EVE-Cyno · ${FOOTER_URL} · ${date}\n${LEGAL}`;

/** One-line text that stays inert Markdown: hidden characters gone, one space between words, cut at 300 characters, Markdown and HTML characters escaped. */
function esc(s: string): string {
  let t = cleanLine(s).replace(/\s+/g, ' ').trim();
  const cp = Array.from(t);
  if (cp.length > MAX_FIELD) t = cp.slice(0, MAX_FIELD).join('').trimEnd();
  t = t.replace(/[\\`*_[\]<>|]/g, '\\$&');
  return t.replace(/^(\d+)\./, '$1\\.').replace(/^[#+-]/, '\\$&');
}

/** A code span needs a non-empty name; a name of only backticks becomes "(unnamed)". */
const codeName = (name: string): string => cleanLine(name).replace(/`/g, '') || '(unnamed)';

/** An https URL with the Markdown characters percent-encoded (never backslash-escaped, that would break the link); an underscore between letters or digits stays, it is inert there; '' for anything else. */
function safeUrl(raw: string): string {
  try {
    const x = new URL(raw);
    return x.protocol === 'https:' && x.href.length <= 2048 ? x.href.replace(/[\\`*[\]<>|()]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()) : '';
  } catch { return ''; }
}

/**
 * The model's answer as exported text must not fetch anything when it is opened in a Markdown viewer that loads images: `![` becomes `!\[` (the bracket is escaped, so no image
 * syntax is left, also for an answer that already holds `\![`) and every `<` that starts a tag, closing tag, comment or declaration becomes `&lt;` (no HTML: `<img>`, `<image>`, `<input type=image>`,
 * `<link>`, `<style>`, `background=`). Links stay links (a link is followed by a click, an image is fetched on opening). Code fences are not read specially: the escapes show there as `!\[` and `&lt;`, which is harmless.
 */
export const noImages = (text: string): string => text.replace(/!\[/g, '!\\[').replace(/<(?=[A-Za-z/!?])/g, '&lt;');

/** The text, with a closing fence appended when a code fence is still open at its end (a stopped answer), so what follows stays Markdown. */
function closeFence(text: string): string {
  let open = '';
  let indent = '';
  for (const line of text.split(/\r\n|\r|\n/)) {
    const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) continue;
    if (open === '') {
      if (m[2][0] === '`' && m[3].includes('`')) continue; // a backtick fence's info string has no backtick: this is an inline code span
      open = m[2];
      indent = m[1];
    } else if (m[2][0] === open[0] && m[2].length >= open.length && m[3].trim() === '') open = '';
  }
  return open === '' ? text : `${text}\n${indent}${open}`;
}
const quote = (text: string): string => text.split(/\r\n|\r|\n/).map((l) => `> ${l}`).join('\n');

function stepsBlock(a: ChatItem): string {
  const out: string[] = ['## Steps', ''];
  a.tools.forEach((t, i) => {
    const state = t.notRun ? W.notRun : t.ok ? W.done : W.noResult;
    out.push(`${i + 1}. \`${codeName(t.tool)}\` · ${state}`);
    const reason = !t.ok && !t.notRun && t.reason !== undefined ? REASON_LINE[t.reason] : undefined;
    if (reason !== undefined) out.push(`   - Reason: ${esc(reason)}`);
    for (const at of t.attribution) {
      const lic = at.license ? ` (${esc(at.license)})` : '';
      const u = safeUrl(at.url);
      const url = u ? ` ${u}` : '';
      out.push(`   - Source: ${esc(at.name)}${lic}${url}`);
    }
  });
  return out.join('\n');
}

function pair(q: ChatItem | undefined, a: ChatItem | undefined, steps: boolean): string {
  const parts: string[] = [];
  if (q) parts.push(quote(q.text));
  if (a) {
    if (a.text) parts.push(closeFence(noImages(a.text)));
    if (steps && a.tools.length > 0) parts.push(stepsBlock(a));
    if (a.state === 'stopped') parts.push(STOPPED);
    else if (a.state === 'error' && a.error) parts.push(`_${esc(a.error.message)}_`);
  }
  return parts.join('\n\n');
}

const head = (title: string): string => `# ${esc(title).replace(/(?<!\\)#+$/, (h) => h.replace(/#/g, '\\#')) || W.conversation}`;
const wrap = (title: string, body: string, date: string): string => `${head(title)}\n\n${body}\n${footer(date)}`;

/** The whole conversation. `date`: YYYY-MM-DD (UTC). */
export function exportMarkdown(o: { title: string; items: readonly ChatItem[]; steps: boolean; date: string }): string {
  const blocks: string[] = [];
  for (let i = 0; i < o.items.length; i++) {
    if (o.items[i].role === 'user') {
      const next = o.items[i + 1];
      if (next && next.role === 'assistant') { blocks.push(pair(o.items[i], next, o.steps)); i++; } else blocks.push(pair(o.items[i], undefined, o.steps));
    } else blocks.push(pair(undefined, o.items[i], o.steps));
  }
  return wrap(o.title, blocks.join('\n\n---\n\n'), o.date);
}

/** The assistant item at `index` with the user item before it. */
export function answerMarkdown(o: { title: string; items: readonly ChatItem[]; index: number; steps: boolean; date: string }): string {
  const a = o.items[o.index]?.role === 'assistant' ? o.items[o.index] : undefined;
  const q = a && o.items[o.index - 1]?.role === 'user' ? o.items[o.index - 1] : undefined;
  return wrap(o.title, pair(q, a, o.steps), o.date);
}

/** The status line after a copy: the message count and the size (one decimal below 10 kB, whole kB above). */
export function copiedNote(md: string, messages: number): string {
  const kb = new TextEncoder().encode(md).length / 1000;
  const size = Number(kb.toFixed(1)) < 10 ? kb.toFixed(1) : String(Math.round(kb));
  return `Copied ${messages === 1 ? '1 message' : `${messages} messages`}, ${size} kB.`;
}
