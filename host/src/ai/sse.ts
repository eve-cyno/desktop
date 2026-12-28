// Stream readers for model replies: SSE (Anthropic, OpenAI-compatible) and NDJSON (Ollama). They take the body of
// requestStream (raw byte chunks, cut anywhere) and yield whole events. A TextDecoder in stream mode keeps a character that
// is split across chunks whole. A body failure (StreamFailure) passes through to the caller untouched.
import { AiError } from './types';

export type SseEvent = { event: string; data: string }; // event defaults to 'message'

/** The longest line the readers hold while waiting for its end. A provider that sends more without a line break is not speaking SSE or NDJSON. */
export const MAX_LINE = 1024 * 1024;

// Complete lines of `buf` (any of \n, \r\n, \r) and the rest. A \r at the very end may be the first half of \r\n: it waits.
// `from` is where the scan starts: the text before it is known to hold no line end, so each byte is looked at once (a long line is not rescanned per chunk).
function takeLines(buf: string, from = 0): { lines: string[]; rest: string } {
  const lines: string[] = [];
  let start = 0;
  for (let i = from; i < buf.length; i++) {
    const c = buf[i];
    if (c !== '\n' && c !== '\r') continue;
    if (c === '\r' && i === buf.length - 1) break;
    lines.push(buf.slice(start, i));
    if (c === '\r' && buf[i + 1] === '\n') i++;
    start = i + 1;
  }
  return { lines, rest: buf.slice(start) };
}

/** Where the next scan of `rest` starts: all of it, but a trailing \r (it may pair with a \n still to come). */
const resumeAt = (rest: string): number => (rest.endsWith('\r') ? rest.length - 1 : rest.length);
const tooLong = (): AiError => new AiError('provider_unreachable', 'bad event');

export async function* sseEvents(body: AsyncIterable<Buffer>): AsyncIterable<SseEvent> {
  const dec = new TextDecoder('utf-8');
  let buf = '';
  let event = '';
  let data: string[] = [];
  let has = false;
  const feed = function* (line: string): Generator<SseEvent> {
    if (line === '') {
      if (has) yield { event: event || 'message', data: data.join('\n') };
      event = ''; data = []; has = false;
      return;
    }
    if (line.startsWith(':')) return; // a comment (keep-alive ping)
    const i = line.indexOf(':');
    const field = i < 0 ? line : line.slice(0, i);
    let value = i < 0 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') { data.push(value); has = true; }
  };
  let from = 0;
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    const { lines, rest } = takeLines(buf, from);
    buf = rest;
    from = resumeAt(rest);
    if (buf.length > MAX_LINE) throw tooLong();
    for (const l of lines) yield* feed(l);
  }
  buf += dec.decode();
  // What is left is a held lone \r or a last line without a line end. The line counts, but an event without a closing blank line does not.
  if (buf !== '') for (const l of takeLines(buf + '\n').lines) yield* feed(l);
}

export async function* ndjsonLines(body: AsyncIterable<Buffer>): AsyncIterable<unknown> {
  const dec = new TextDecoder('utf-8');
  const parse = (line: string): unknown => {
    try { return JSON.parse(line); } catch { throw new Error('bad_body'); }
  };
  let buf = '';
  let from = 0;
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    const { lines, rest } = takeLines(buf, from);
    buf = rest;
    from = resumeAt(rest);
    if (buf.length > MAX_LINE) throw tooLong();
    for (const l of lines) if (l.trim() !== '') yield parse(l);
  }
  buf += dec.decode();
  if (buf.trim() !== '') yield parse(buf);
}
