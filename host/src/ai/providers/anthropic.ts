// The Anthropic Messages API (POST /v1/messages, streamed over SSE) and its model list (GET /v1/models). The key goes in x-api-key and
// nowhere else; an error carries the fixed sentence of its code, and the provider's own text goes to AiError.logDetail (redacted).
import { sseEvents } from '../sse';
import { AI_BUSY, AiError, type AiMessage, type AiModelInfo, type ProviderEntry, type UpstreamEvent, type UpstreamRequest } from '../types';
import { STREAM_LIMITS, LIST_LIMITS, bodyError, isBusyType, logDetail, send, type ProviderClient } from './common';

const VERSION = '2023-06-01';

const headersFor = (key: string | null, json: boolean): Record<string, string> => {
  const h: Record<string, string> = { 'anthropic-version': VERSION };
  if (json) h['content-type'] = 'application/json';
  if (key !== null) h['x-api-key'] = key;
  return h;
};

type Block = Record<string, unknown>;
type WireMessage = { role: 'user' | 'assistant'; content: string | Block[] };

/** Assistant toolCalls become tool_use blocks; consecutive tool messages become one user message of tool_result blocks. */
function wireMessages(messages: AiMessage[]): WireMessage[] {
  const out: WireMessage[] = [];
  let results: Block[] | null = null; // the open run of tool messages
  for (const m of messages) {
    if (m.role === 'tool') {
      if (!results) { results = []; out.push({ role: 'user', content: results }); }
      results.push({ type: 'tool_result', tool_use_id: m.callId, content: m.content });
      continue;
    }
    results = null;
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (!m.toolCalls?.length) out.push({ role: 'assistant', content: m.content });
    else {
      const blocks: Block[] = m.content ? [{ type: 'text', text: m.content }] : [];
      for (const c of m.toolCalls) blocks.push({ type: 'tool_use', id: c.callId, name: c.name, input: c.arguments ?? {} });
      out.push({ role: 'assistant', content: blocks });
    }
  }
  return out;
}

function wireBody(req: UpstreamRequest): string {
  const body: Record<string, unknown> = { model: req.model, max_tokens: req.maxTokens, messages: wireMessages(req.messages), stream: true };
  if (req.system) body.system = req.system;
  if (req.tools.length) body.tools = req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  return JSON.stringify(body);
}

const END_REASONS: Record<string, 'stop' | 'tool_use' | 'max_tokens'> = { end_turn: 'stop', stop_sequence: 'stop', tool_use: 'tool_use', max_tokens: 'max_tokens' };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The arguments of a finished tool_use block: the parsed object, `{}` when the model sent no input, null when what it sent is not a JSON object. */
function parseArguments(json: string): Record<string, unknown> | null {
  if (json.trim() === '') return {};
  try { const v: unknown = JSON.parse(json); return isObject(v) ? v : null; } catch { return null; }
}

async function* stream(entry: ProviderEntry, key: string | null, req: UpstreamRequest, signal: AbortSignal, limits?: Partial<typeof STREAM_LIMITS>): AsyncIterable<UpstreamEvent> {
  const res = await send(entry, key, '/v1/messages', 'POST', headersFor(key, true), wireBody(req), { ...STREAM_LIMITS, ...limits }, signal);
  if (!res) return; // aborted
  const tools = new Map<number, { id: string; name: string; json: string }>(); // open tool_use blocks by index
  let inputTokens = 0, outputTokens = 0, reason: 'stop' | 'tool_use' | 'max_tokens' = 'stop';
  try {
    for await (const sse of sseEvents(res.body)) {
      // sseEvents yields every event of a chunk already parsed. An abort lands while this generator is suspended at a yield: after it, no event may reach the caller.
      if (signal.aborted) return;
      let d: unknown;
      try { d = JSON.parse(sse.data); } catch { throw new AiError('provider_unreachable', 'bad event'); }
      if (!isObject(d)) throw new AiError('provider_unreachable', 'bad event');
      const index = typeof d.index === 'number' ? d.index : -1;
      switch (d.type ?? sse.event) {
        case 'message_start': {
          const m = isObject(d.message) ? d.message : {}, u = isObject(m.usage) ? m.usage : {};
          inputTokens = num(u.input_tokens); outputTokens = num(u.output_tokens);
          break;
        }
        case 'content_block_start': {
          const b = isObject(d.content_block) ? d.content_block : {};
          if (b.type === 'tool_use') tools.set(index, { id: String(b.id ?? ''), name: String(b.name ?? ''), json: '' });
          break;
        }
        case 'content_block_delta': {
          const x = isObject(d.delta) ? d.delta : {};
          if (x.type === 'text_delta' && typeof x.text === 'string' && x.text !== '') { yield { type: 'text', delta: x.text }; if (signal.aborted) return; }
          else if (x.type === 'input_json_delta' && typeof x.partial_json === 'string') { const t = tools.get(index); if (t) t.json += x.partial_json; }
          break;
        }
        case 'content_block_stop': {
          const t = tools.get(index);
          if (t) { tools.delete(index); yield { type: 'tool_call', callId: t.id, name: t.name, arguments: parseArguments(t.json) }; if (signal.aborted) return; }
          break;
        }
        case 'message_delta': {
          const x = isObject(d.delta) ? d.delta : {}, u = isObject(d.usage) ? d.usage : {};
          if (typeof x.stop_reason === 'string') reason = END_REASONS[x.stop_reason] ?? 'stop';
          if (typeof u.output_tokens === 'number') outputTokens = u.output_tokens;
          if (typeof u.input_tokens === 'number') inputTokens = u.input_tokens;
          break;
        }
        case 'message_stop':
          yield { type: 'usage', inputTokens, outputTokens };
          if (signal.aborted) return;
          yield { type: 'end', reason };
          return;
        case 'error': {
          const e = isObject(d.error) ? d.error : {};
          throw new AiError('provider_rejected', logDetail('stream error', `${String(e.type ?? '')} ${String(e.message ?? '')}`.trim(), key), undefined, isBusyType(e.type) ? AI_BUSY : undefined);
        }
        default: break; // ping, and event types a later API version adds
      }
    }
  } catch (e) {
    const err = bodyError(e, signal);
    if (err) throw err;
    return;
  }
  if (!signal.aborted) throw new AiError('provider_unreachable', 'stream ended before message_stop'); // the loop ended without message_stop
}

async function listModels(entry: ProviderEntry, key: string | null, signal: AbortSignal): Promise<AiModelInfo[]> {
  const res = await send(entry, key, '/v1/models?limit=1000', 'GET', headersFor(key, false), undefined, LIST_LIMITS, signal);
  if (!res) throw new AiError('provider_unreachable', 'aborted');
  const parts: Buffer[] = [];
  try { for await (const c of res.body) parts.push(c); } catch (e) { throw bodyError(e, signal) ?? new AiError('provider_unreachable', 'aborted'); }
  let data: unknown;
  try { data = (JSON.parse(Buffer.concat(parts).toString('utf8')) as { data?: unknown }).data; } catch { data = null; }
  if (!Array.isArray(data)) throw new AiError('provider_unreachable', 'bad model list', { badList: true });
  return data.filter((m): m is { id: string } => isObject(m) && typeof m.id === 'string' && m.id !== '').map(m => ({ id: m.id, tools: true, maxContext: null }));
}

export const anthropicClient: ProviderClient = { stream, listModels };
