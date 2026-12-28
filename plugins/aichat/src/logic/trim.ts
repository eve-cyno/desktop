// Fits a conversation into what one request may carry. Two constraints, both applied (the stricter one wins):
//  1. the model's context: `maxContext - reserve` tokens, estimated as ceil(chars / 4) per message; `maxContext: null` (unknown) keeps the last 40 messages.
//  2. the host's own limits (host/src/hostapi/aimethods.ts): at most 200 messages and at most 512 KiB of UTF-8 text in the whole request. The host
//     charges every string (content, call ids, tool names, provider, model, system, tools) in UTF-8 bytes and the arguments of a call by their JSON
//     size, so a count of characters is not enough: 24 tool results of 16 000 three-byte characters are 1.1 MB. `fixedBytes` is what the request
//     carries besides the messages (system prompt, tool definitions, provider and model ids), measured with `textBytes`.
// The oldest messages go first. An assistant message with tool calls and the `tool` messages that answer it are one unit and are never split.
// A trimmed list starts at a user message (providers refuse a conversation that opens with an assistant or a tool message). The last user message
// and everything after it (its pending tool rounds) are always kept: when they alone are over a limit, they are returned anyway with `over: true`.
// What the caller does: `dropped > 0` -> a `trimmed` notice. `over` -> send the request anyway; the host refuses it (`not_started`) and the user
// reads "start a new conversation". Nothing is emitted here.
import type { AiMessage } from '@eve-cyno/plugin-api';

export const HOST_LIMITS = { messages: 200, bytes: 512 * 1024 };
const KEEP_WITHOUT_CONTEXT = 40;

/** UTF-8 length of a string, as Buffer.byteLength counts it (a lone surrogate is 3 bytes, a pair 4). No Buffer: this runs in the page. */
export function textBytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

const argsJson = (a: Record<string, unknown> | null): string => { if (a === null) return 'null'; try { return JSON.stringify(a) ?? 'null'; } catch { return 'null'; } };

/** The bytes the host charges for one message. */
function messageBytes(m: AiMessage): number {
  if (m.role === 'user') return textBytes(m.content);
  if (m.role === 'tool') return textBytes(m.content) + textBytes(m.callId) + textBytes(m.name);
  let n = textBytes(m.content);
  for (const c of m.toolCalls ?? []) n += textBytes(c.callId) + textBytes(c.name) + textBytes(argsJson(c.arguments));
  return n;
}
/** The bytes the host charges for these messages (text only; add the system prompt and the tools yourself). */
export const requestBytes = (ms: AiMessage[]): number => ms.reduce((n, m) => n + messageBytes(m), 0);

function messageChars(m: AiMessage): number {
  if (m.role !== 'assistant') return m.content.length;
  return (m.toolCalls ?? []).reduce((n, c) => n + c.name.length + argsJson(c.arguments).length, m.content.length);
}
const messageTokens = (m: AiMessage): number => Math.ceil(messageChars(m) / 4);
export const estimateTokens = (ms: AiMessage[]): number => ms.reduce((n, m) => n + messageTokens(m), 0);

type Unit = { from: number; to: number; tokens: number; bytes: number; orphan: boolean };

/** Splits the list into units: an assistant message with its answering `tool` messages, or one message. A `tool` message with no assistant before it is an orphan. */
function units(ms: AiMessage[]): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < ms.length;) {
    let j = i + 1;
    const orphan = ms[i].role === 'tool';
    if (!orphan && ms[i].role === 'assistant' && (ms[i] as { toolCalls?: unknown[] }).toolCalls?.length) while (j < ms.length && ms[j].role === 'tool') j++;
    const part = ms.slice(i, j);
    out.push({ from: i, to: j, tokens: estimateTokens(part), bytes: requestBytes(part), orphan });
    i = j;
  }
  return out;
}

export function trimToContext(
  messages: AiMessage[], maxContext: number | null, reserve: number, o: { fixedBytes?: number } = {},
): { messages: AiMessage[]; dropped: number; over: boolean } {
  const us = units(messages);
  if (us.length === 0) return { messages: [], dropped: 0, over: false };
  const fixed = Math.max(0, o.fixedBytes ?? 0);
  const tokenBudget = maxContext === null ? Infinity : Math.max(0, maxContext - reserve - Math.ceil(fixed / 4));
  const byteBudget = HOST_LIMITS.bytes - fixed;
  const countCap = maxContext === null ? KEEP_WITHOUT_CONTEXT : HOST_LIMITS.messages;

  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { lastUser = i; break; }
  const must = lastUser < 0 ? us.length - 1 : us.findIndex((u) => u.from <= lastUser && lastUser < u.to);

  const total = { tokens: 0, bytes: 0, count: 0 };
  const add = (u: Unit): void => { total.tokens += u.tokens; total.bytes += u.bytes; total.count += u.to - u.from; };
  let start = us.length;
  while (start > must) add(us[--start]);
  for (let k = must - 1; k >= 0; k--) {
    const u = us[k];
    if (u.orphan || total.tokens + u.tokens > tokenBudget || total.bytes + u.bytes > byteBudget || total.count + (u.to - u.from) > countCap) break;
    add(u); start = k;
  }
  if (start > 0 && lastUser >= 0) while (start < must && messages[us[start].from].role !== 'user') { // start at a user message
    const u = us[start++];
    total.tokens -= u.tokens; total.bytes -= u.bytes; total.count -= u.to - u.from;
  }
  const kept = messages.slice(start === 0 ? 0 : us[start].from); // always a copy
  const over = total.tokens > tokenBudget || total.bytes > byteBudget || total.count > HOST_LIMITS.messages;
  return { messages: kept, dropped: messages.length - kept.length, over };
}
