// What the page reads out of an answer, per the board: plain text with its line breaks, inline code between single backticks on one line, and fenced blocks
// between lines of three backticks. Nothing else: no bold, italic, headings, lists or tables; no HTML, no links, no images (a URL stays text).
// A fence info string (the language after the three backticks) is dropped. The line break next to a fence line is not drawn.
// A fence without its end (an answer still being written) is a block that runs to the end. The whole text is parsed again at each change; no state is kept.
// Linear in the length of the text, and no recursion: nothing here nests.
export type MdInline = { t: 'text' | 'code'; text: string };
export type MdBlock = { t: 'p'; inline: MdInline[] } | { t: 'pre'; text: string };

const FENCE = '```';

/** Text and `code` runs of one stretch of lines. A backtick without a partner on its line stays a backtick. */
function inline(text: string): MdInline[] {
  const out: MdInline[] = [];
  let from = 0, i = 0;
  let nlAt = -2; // the next line feed at or after i (-1: none left); found again only when i has passed it, so the scan stays linear
  while (i < text.length) {
    if (text.charCodeAt(i) !== 96) { i++; continue; }
    const j = text.indexOf('`', i + 1);
    if (nlAt !== -1 && nlAt < i + 1) nlAt = text.indexOf('\n', i + 1);
    if (j > i + 1 && (nlAt < 0 || nlAt > j)) {
      if (i > from) out.push({ t: 'text', text: text.slice(from, i) });
      out.push({ t: 'code', text: text.slice(i + 1, j) });
      from = i = j + 1;
    } else i++;
  }
  if (from < text.length) out.push({ t: 'text', text: text.slice(from) });
  return out;
}

export function parseMarkdown(text: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  let para: string[] = [];
  let fence: string[] | null = null;
  const flush = (): void => {
    const joined = para.join('\n');
    para = [];
    if (joined !== '') blocks.push({ t: 'p', inline: inline(joined) });
  };
  let pos = 0;
  for (;;) {
    let nl = text.indexOf('\n', pos);
    const last = nl < 0;
    if (last) nl = text.length;
    const line = text.slice(pos, nl);
    pos = nl + 1;
    if (fence !== null) {
      if (line.trimEnd() === FENCE) { blocks.push({ t: 'pre', text: fence.join('\n') }); fence = null; }
      else if (!(last && line === '')) fence.push(line); // the empty rest after the last line feed of an open block is no line of it
    } else if (line.startsWith(FENCE) && !line.includes('`', FENCE.length)) {
      flush();
      fence = [];
    } else para.push(line);
    if (last) break;
  }
  if (fence !== null) blocks.push({ t: 'pre', text: fence.join('\n') });
  else flush();
  return blocks;
}
