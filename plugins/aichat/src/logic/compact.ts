// History compaction of a long ask: once a request passes ASK_COMPACT.atBytes, the oldest fit tool results are replaced by a short stub, until the
// request is under the budget or nothing is left to replace. Pure: no host, no storage, no log. Only an ask uses it (runConversation's `compact` option); a chat never does.
// What a stub keeps, and nothing else: the result's own `{"status":…,"class":…` prefix, byte for byte (so isCharacterContent, characterSeen and the character-data rules read it
// exactly as they read the result), the fixed COMPACT_NOTE, and at most STUB_REFS of the session ref tokens of that same result (random tokens of the Fit page: a row's
// `f_` ref, a draft's `d_` id), so the model can still name a fit it read. No row field, no number, no name, no pilot and no note of the result is kept.
// What is never replaced: a user or assistant message (the request, the model's own words and calls), a result of the hub tools (ask_user, propose_fit), a result that
// answers the last assistant message with tool calls (the latest round), a data or error result (no fit prefix), and a stub. A stub never moves data from one message
// to another: it is built from its own message only. The stub goes through `defuse`, as every result of the text tool protocol does.
// toolloop.ts depends on this file, so this file does not depend on it: the fit prefix below repeats its FIT_CONTENT, and the ref shape its sessionRefsIn.
import type { AiMessage } from '@eve-cyno/plugin-api';
import { defuse } from './textproto.js';
import { requestBytes, textBytes } from './trim.js';

/** The request size from which an ask compacts its history: well under the host's 512 KiB, so the latest round (4 results of 16,000 characters, 3 bytes each at worst) still fits. */
export const ASK_COMPACT = { atBytes: 192 * 1024 } as const;
/** What the model reads in place of a removed result. */
export const COMPACT_NOTE = 'Removed to keep the request small. Call the tool again if you need it.';
/** The most session refs one stub keeps (a page of fit_evaluate_many has at most 50 rows). */
export const STUB_REFS = 50;

const HUB = new Set(['ask_user', 'propose_fit']);
// The start of a fit result as runFitCall builds it (toolloop.ts FIT_CONTENT): status, then class.
const FIT_HEAD = /^\{"status":"[a-z_]+","class":"[^"]*"/;
// A stub is the same start followed by `"dropped"`: a fit result has `data` third, never `dropped`.
const STUB_HEAD = /^\{"status":"[a-z_]+","class":"[^"]*","dropped":/;
// The Fit manager's session ref tokens (toolloop.ts sessionRefsIn): fit, group, character, draft, selection.
const REF = /\b[fgcdsnp]_[0-9a-f]{16}\b/g;

/** The stub of one fit result, or null when the content is not a fit result. */
export function stubOf(content: string): string | null {
  const head = FIT_HEAD.exec(content);
  if (head === null) return null;
  const refs = [...new Set(content.match(REF) ?? [])].slice(0, STUB_REFS);
  return defuse(`${head[0]},${JSON.stringify({ dropped: COMPACT_NOTE, ...(refs.length > 0 ? { refs } : {}) }).slice(1)}`);
}

/** True for the content of a stub. */
export const isStub = (content: string): boolean => STUB_HEAD.test(content);

/**
 * The messages with the oldest fit results replaced by stubs, oldest first, while `fixedBytes` (system prompt, tools, ids) and the messages are over `atBytes`.
 * A new array; the messages given are not changed. Under the budget it equals the input. When nothing is left to replace, it stops: the host's limit then applies.
 */
export function compactAsk(messages: AiMessage[], fixedBytes: number, fitNames: ReadonlySet<string>, atBytes: number = ASK_COMPACT.atBytes): AiMessage[] {
  const out = [...messages];
  let size = fixedBytes + requestBytes(out);
  if (size <= atBytes) return out;
  let lastCalls = -1; // the last assistant message with tool calls: its answers are the latest round
  for (let i = out.length - 1; i >= 0; i--) { const m = out[i]; if (m.role === 'assistant' && (m.toolCalls?.length ?? 0) > 0) { lastCalls = i; break; } }
  for (let i = 0; i < lastCalls && size > atBytes; i++) {
    const m = out[i];
    if (m.role !== 'tool' || !fitNames.has(m.name) || HUB.has(m.name) || isStub(m.content)) continue;
    const stub = stubOf(m.content);
    if (stub === null) continue;
    const saved = textBytes(m.content) - textBytes(stub);
    if (saved <= 0) continue; // a short result (a gone selection) is not made longer
    out[i] = { ...m, content: stub };
    size -= saved;
  }
  return out;
}
