// The Ollama API (POST {baseUrl}/api/chat, streamed as NDJSON) and its model list (GET /api/tags, then POST /api/show per model for the
// capabilities and the context length). Ollama normally has no key; when one is configured (a proxy in front) it goes in a Bearer header,
// a null key sends none. Tool-call arguments arrive and leave as objects, and Ollama gives no call ids: they are synthesized per stream.
import { ndjsonLines } from '../sse';
import { AiError, type AiMessage, type AiModelInfo, type ProviderEntry, type UpstreamEvent, type UpstreamRequest } from '../types';
import { STREAM_LIMITS, LIST_LIMITS, bodyError, logDetail, send, type ProviderClient } from './common';

const MAX_LISTED_MODELS = 50; // each listed model costs one /api/show
const SHOW_LIMITS = { firstByteMs: 5_000, idleMs: 5_000, totalMs: 10_000, maxBytes: 16 * 1024 * 1024 }; // a /api/show carries the whole tokenizer vocabulary
/** All the /api/show calls of one listing share this deadline: a server that hangs on them must not hold "Test connection" for 50 calls. */
const LIST_DEADLINE_MS = 30_000;

const headersFor = (key: string | null, json: boolean): Record<string, string> => {
  const h: Record<string, string> = {};
  if (json) h['content-type'] = 'application/json';
  if (key !== null) h.authorization = `Bearer ${key}`;
  return h;
};

type WireMessage = Record<string, unknown>;

/** The system prompt goes first as a system message; assistant toolCalls keep their arguments as objects; a tool message names its tool (Ollama has no call ids). */
function wireMessages(req: UpstreamRequest): WireMessage[] {
  const out: WireMessage[] = req.system ? [{ role: 'system', content: req.system }] : [];
  for (const m of req.messages as AiMessage[]) {
    if (m.role === 'tool') out.push({ role: 'tool', content: m.content, tool_name: m.name });
    else if (m.role === 'user' || !m.toolCalls?.length) out.push({ role: m.role, content: m.content });
    else out.push({ role: 'assistant', content: m.content, tool_calls: m.toolCalls.map(c => ({ function: { name: c.name, arguments: c.arguments ?? {} } })) });
  }
  return out;
}

function wireBody(req: UpstreamRequest): string {
  const body: Record<string, unknown> = { model: req.model, messages: wireMessages(req), stream: true, options: { num_predict: req.maxTokens } };
  if (req.tools.length) body.tools = req.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  return JSON.stringify(body);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The arguments of a tool call: the object as sent, `{}` when the model sent none, null when what it sent is not an object. */
const callArguments = (v: unknown): Record<string, unknown> | null => (v === undefined || v === null ? {} : isObject(v) ? v : null);

async function* stream(entry: ProviderEntry, key: string | null, req: UpstreamRequest, signal: AbortSignal, limits?: Partial<typeof STREAM_LIMITS>): AsyncIterable<UpstreamEvent> {
  const res = await send(entry, key, '/api/chat', 'POST', headersFor(key, true), wireBody(req), { ...STREAM_LIMITS, ...limits }, signal);
  if (!res) return; // aborted
  let calls = 0;
  try {
    for await (const line of ndjsonLines(res.body)) {
      // ndjsonLines yields every line of a chunk already parsed. An abort lands while this generator is suspended at a yield: after it, no event may reach the caller.
      if (signal.aborted) return;
      if (!isObject(line)) throw new AiError('provider_unreachable', 'bad event');
      if (line.error !== undefined) throw new AiError('provider_rejected', logDetail('stream error', typeof line.error === 'string' ? line.error : '', key));
      const message = isObject(line.message) ? line.message : {};
      if (typeof message.content === 'string' && message.content !== '') { yield { type: 'text', delta: message.content }; if (signal.aborted) return; }
      if (Array.isArray(message.tool_calls)) {
        for (const tc of message.tool_calls) {
          const f = isObject(tc) && isObject(tc.function) ? tc.function : null;
          if (!f || typeof f.name !== 'string') continue;
          yield { type: 'tool_call', callId: `call_${++calls}`, name: f.name, arguments: callArguments(f.arguments) };
          if (signal.aborted) return;
        }
      }
      if (line.done === true) {
        yield { type: 'usage', inputTokens: num(line.prompt_eval_count), outputTokens: num(line.eval_count) };
        if (signal.aborted) return;
        yield { type: 'end', reason: calls > 0 ? 'tool_use' : line.done_reason === 'length' ? 'max_tokens' : 'stop' }; // the done reason says stop after tool calls
        return;
      }
    }
  } catch (e) {
    const err = e instanceof Error && e.message === 'bad_body' ? new AiError('provider_unreachable', 'bad event') : bodyError(e, signal);
    if (err) throw err;
    return;
  }
  if (!signal.aborted) throw new AiError('provider_unreachable', 'stream ended before done'); // the loop ended without a done line
}

/** The whole body of a response, parsed as JSON; null when it is not JSON. Throws AiError when the body breaks. */
async function jsonBody(res: { body: AsyncIterable<Buffer> }, signal: AbortSignal): Promise<unknown> {
  const parts: Buffer[] = [];
  try { for await (const c of res.body) parts.push(c); } catch (e) { throw bodyError(e, signal) ?? new AiError('provider_unreachable', 'aborted'); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return null; }
}

/** One model's capabilities. A failure of its own (or the listing deadline) leaves it without tools and without a context size; an abort of `caller` still ends the list. */
async function describe(entry: ProviderEntry, key: string | null, id: string, signal: AbortSignal, caller: AbortSignal): Promise<AiModelInfo> {
  const plain: AiModelInfo = { id, tools: false, maxContext: null };
  try {
    const res = await send(entry, key, '/api/show', 'POST', headersFor(key, true), JSON.stringify({ model: id }), SHOW_LIMITS, signal);
    if (!res) throw new AiError('provider_unreachable', 'aborted');
    const d = await jsonBody(res, signal);
    if (!isObject(d)) return plain;
    const info = isObject(d.model_info) ? d.model_info : {};
    const ctxKey = `${String(info['general.architecture'])}.context_length` in info ? `${String(info['general.architecture'])}.context_length` : Object.keys(info).find(k => k.endsWith('.context_length'));
    const ctx = ctxKey === undefined ? null : info[ctxKey];
    return { id, tools: Array.isArray(d.capabilities) && d.capabilities.includes('tools'), maxContext: typeof ctx === 'number' && ctx > 0 ? ctx : null };
  } catch (e) {
    if (caller.aborted) throw e;
    return plain;
  }
}

/** `deadlineMs` is a parameter for the selftests; the interface's three arguments are all a caller passes. */
async function listModels(entry: ProviderEntry, key: string | null, signal: AbortSignal, deadlineMs = LIST_DEADLINE_MS): Promise<AiModelInfo[]> {
  const res = await send(entry, key, '/api/tags', 'GET', headersFor(key, false), undefined, LIST_LIMITS, signal);
  if (!res) throw new AiError('provider_unreachable', 'aborted');
  const data = await jsonBody(res, signal);
  const list = isObject(data) ? data.models : null;
  if (!Array.isArray(list)) throw new AiError('provider_unreachable', 'bad model list', { badList: true });
  const names = list.filter((m): m is Record<string, unknown> & { name: string } => isObject(m) && typeof m.name === 'string' && m.name !== '').map(m => m.name).slice(0, MAX_LISTED_MODELS);
  const deadline = AbortSignal.timeout(deadlineMs), both = AbortSignal.any([signal, deadline]);
  const out: AiModelInfo[] = [];
  for (const name of names) {
    if (signal.aborted) throw new AiError('provider_unreachable', 'aborted');
    out.push(deadline.aborted ? { id: name, tools: false, maxContext: null } : await describe(entry, key, name, both, signal)); // one at a time: a local server loads each model it is asked about
  }
  return out;
}

export const ollamaClient = { stream, listModels } satisfies ProviderClient; // listModels also takes the deadline the selftests shorten
