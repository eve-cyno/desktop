// The OpenAI-compatible Chat Completions API (POST {baseUrl}/chat/completions, streamed over SSE) and its model list (GET {baseUrl}/models):
// DeepInfra, OpenRouter, LM Studio. The base URL carries the version path. The key goes in a Bearer header, and only when there is one
// (local servers take none); an error carries the fixed sentence of its code, and the provider's own text goes to AiError.logDetail (redacted).
import { sseEvents } from '../sse';
import { AI_BUSY, AiError, type AiMessage, type AiModelInfo, type ProviderEntry, type UpstreamEvent, type UpstreamRequest } from '../types';
import { STREAM_LIMITS, LIST_LIMITS, bodyError, isBusyType, isQuotaText, logDetail, send, type ProviderClient } from './common';

const headersFor = (key: string | null, json: boolean): Record<string, string> => {
  const h: Record<string, string> = {};
  if (json) h['content-type'] = 'application/json';
  if (key !== null) h.authorization = `Bearer ${key}`;
  return h;
};

type WireMessage = Record<string, unknown>;

/** The system prompt goes first as a system message; assistant toolCalls become tool_calls (arguments as a JSON string); a tool message keeps its call id. */
function wireMessages(req: UpstreamRequest): WireMessage[] {
  const out: WireMessage[] = req.system ? [{ role: 'system', content: req.system }] : [];
  for (const m of req.messages as AiMessage[]) {
    if (m.role === 'tool') out.push({ role: 'tool', tool_call_id: m.callId, content: m.content });
    else if (m.role === 'user' || !m.toolCalls?.length) out.push({ role: m.role, content: m.content });
    else out.push({ role: 'assistant', content: m.content || null, tool_calls: m.toolCalls.map(c => ({ id: c.callId, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } })) });
  }
  return out;
}

function wireBody(req: UpstreamRequest): string {
  const body: Record<string, unknown> = { model: req.model, messages: wireMessages(req), max_tokens: req.maxTokens, stream: true, stream_options: { include_usage: true } };
  if (req.tools.length) body.tools = req.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  return JSON.stringify(body);
}

const END_REASONS: Record<string, 'stop' | 'tool_use' | 'max_tokens'> = { stop: 'stop', tool_calls: 'tool_use', function_call: 'tool_use', length: 'max_tokens' };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The arguments of a finished tool call: the parsed object, `{}` when the model sent none, null when what it sent is not a JSON object. */
function parseArguments(json: string): Record<string, unknown> | null {
  if (json.trim() === '') return {};
  try { const v: unknown = JSON.parse(json); return isObject(v) ? v : null; } catch { return null; }
}

async function* stream(entry: ProviderEntry, key: string | null, req: UpstreamRequest, signal: AbortSignal, limits?: Partial<typeof STREAM_LIMITS>): AsyncIterable<UpstreamEvent> {
  const res = await send(entry, key, '/chat/completions', 'POST', headersFor(key, true), wireBody(req), { ...STREAM_LIMITS, ...limits }, signal);
  if (!res) return; // aborted
  const calls = new Map<number, { id: string; name: string; json: string }>(); // tool calls by index, their arguments arriving in fragments
  let usage: { inputTokens: number; outputTokens: number } | null = null, reason: 'stop' | 'tool_use' | 'max_tokens' | null = null;
  try {
    for await (const sse of sseEvents(res.body)) {
      // sseEvents yields every event of a chunk already parsed. An abort lands while this generator is suspended at a yield: after it, no event may reach the caller.
      if (signal.aborted) return;
      if (sse.data === '[DONE]') {
        // A server that never sent a finish_reason still ends its tool calls here.
        for (const [, c] of [...calls].sort((a, b) => a[0] - b[0])) { yield { type: 'tool_call', callId: c.id, name: c.name, arguments: parseArguments(c.json) }; if (signal.aborted) return; }
        const end = reason ?? (calls.size ? 'tool_use' : 'stop');
        if (usage) { yield { type: 'usage', ...usage }; if (signal.aborted) return; }
        yield { type: 'end', reason: end === 'stop' && calls.size ? 'tool_use' : end }; // some servers say stop after tool calls
        return;
      }
      let d: unknown;
      try { d = JSON.parse(sse.data); } catch { throw new AiError('provider_unreachable', 'bad event'); }
      if (!isObject(d)) throw new AiError('provider_unreachable', 'bad event');
      if (isObject(d.error)) throw new AiError('provider_rejected', logDetail('stream error', `${String(d.error.type ?? '')} ${String(d.error.message ?? '')}`.trim(), key), undefined, (isBusyType(d.error.type) || isBusyType(d.error.code)) && !isQuotaText(`${String(d.error.type ?? '')} ${String(d.error.code ?? '')}`) ? AI_BUSY : undefined);
      if (isObject(d.usage)) usage = { inputTokens: num(d.usage.prompt_tokens), outputTokens: num(d.usage.completion_tokens) };
      const choice = Array.isArray(d.choices) && isObject(d.choices[0]) ? d.choices[0] : null;
      if (!choice) continue; // the usage-only chunk has no choices
      const delta = isObject(choice.delta) ? choice.delta : {};
      if (typeof delta.content === 'string' && delta.content !== '') { yield { type: 'text', delta: delta.content }; if (signal.aborted) return; }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          if (!isObject(tc)) continue;
          const index = typeof tc.index === 'number' ? tc.index : calls.size;
          const f = isObject(tc.function) ? tc.function : {};
          let c = calls.get(index);
          if (!c) { c = { id: '', name: '', json: '' }; calls.set(index, c); }
          if (typeof tc.id === 'string' && tc.id !== '') c.id = tc.id;
          if (typeof f.name === 'string') c.name += f.name;
          if (typeof f.arguments === 'string') c.json += f.arguments;
        }
      }
      if (typeof choice.finish_reason === 'string') reason = END_REASONS[choice.finish_reason] ?? 'stop';
    }
  } catch (e) {
    const err = bodyError(e, signal);
    if (err) throw err;
    return;
  }
  if (!signal.aborted) throw new AiError('provider_unreachable', 'stream ended before [DONE]'); // the loop ended without [DONE]
}

async function listModels(entry: ProviderEntry, key: string | null, signal: AbortSignal): Promise<AiModelInfo[]> {
  const res = await send(entry, key, '/models', 'GET', headersFor(key, false), undefined, LIST_LIMITS, signal);
  if (!res) throw new AiError('provider_unreachable', 'aborted');
  const parts: Buffer[] = [];
  try { for await (const c of res.body) parts.push(c); } catch (e) { throw bodyError(e, signal) ?? new AiError('provider_unreachable', 'aborted'); }
  let data: unknown;
  try { data = (JSON.parse(Buffer.concat(parts).toString('utf8')) as { data?: unknown }).data; } catch { data = null; }
  if (!Array.isArray(data)) throw new AiError('provider_unreachable', 'bad model list', { badList: true });
  return data.filter((m): m is Record<string, unknown> & { id: string } => isObject(m) && typeof m.id === 'string' && m.id !== '')
    .map(m => ({ id: m.id, tools: true, maxContext: typeof m.context_length === 'number' && m.context_length > 0 ? m.context_length : null }));
}

export const openaiClient: ProviderClient = { stream, listModels };
