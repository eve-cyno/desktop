// Opt-in live check of the three AI provider clients against real servers. NOT part of test.sh; nothing runs it by itself:
//   npm --prefix host run livetest:providers
// Each provider is tried only when the owner set its variables in the shell (the key lives in an environment variable and nowhere else; it is never printed):
//   ollama             LIVETEST_OLLAMA_URL (default http://127.0.0.1:11434, set LIVETEST_OLLAMA=1 to try it), LIVETEST_OLLAMA_MODEL (default: the first model it lists)
//   openai-compatible  LIVETEST_OPENAI_URL (the base with its version path, e.g. https://api.openai.com/v1), LIVETEST_OPENAI_KEY, LIVETEST_OPENAI_MODEL (required)
//   anthropic          LIVETEST_ANTHROPIC_KEY, LIVETEST_ANTHROPIC_URL (default https://api.anthropic.com), LIVETEST_ANTHROPIC_MODEL (default: the first model it lists)
// For each it runs the product's own client (host/src/ai/providers): the model list, a short answer (text, usage, an end event), and a tool round (the model is
// asked to call a tool, the call is answered, the model answers again). Output: PASS/FAIL/SKIP lines with booleans, counts and lengths only: no key, no model
// text, no address, no provider message. A real request costs a few tokens at a hosted provider.
import type { AiMessage, AiTool, ProviderEntry, ProviderKind, UpstreamEvent, UpstreamRequest } from './ai/types';
import { AiError } from './ai/types';
import { clientFor } from './ai/providers';

let failed = 0;
const check = (label: string, ok: boolean, extra = ''): void => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`); };
const env = (k: string): string | null => { const v = process.env[k]; return v !== undefined && v !== '' ? v : null; };

const ECHO: AiTool = { name: 'echo', description: 'Returns the text it is given. Call it when asked to echo something.', inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'The text to echo' } }, required: ['text'] } };

type Run = { events: UpstreamEvent[]; code: string | null };
async function run(kind: ProviderKind, entry: ProviderEntry, key: string | null, req: UpstreamRequest): Promise<Run> {
  const events: UpstreamEvent[] = [];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 90_000);
  try { for await (const e of clientFor(kind).stream(entry, key, req, ctl.signal)) events.push(e); return { events, code: null }; }
  catch (e) { return { events, code: e instanceof AiError ? e.code : 'error' }; }
  finally { clearTimeout(timer); }
}

async function tryProvider(kind: ProviderKind, name: string, baseUrl: string, key: string | null, wantModel: string | null, trusted: boolean): Promise<void> {
  const entry: ProviderEntry = { id: name, kind, name, baseUrl, models: [], defaultModel: null, trusted, hasKey: key !== null };
  const client = clientFor(kind);
  const ctl = new AbortController();
  let models;
  try { models = await client.listModels(entry, key, ctl.signal); } catch (e) { check(`LIVE-${name}-models: the model list is read`, false, `code=${e instanceof AiError ? e.code : 'error'}${e instanceof AiError && e.info?.status ? ' status=' + e.info.status : ''}`); return; }
  check(`LIVE-${name}-models: the model list is read`, true, `${models.length} models`);
  const model = wantModel ?? models[0]?.id ?? null;
  if (model === null) { check(`LIVE-${name}-model: a model to ask`, false, 'the list is empty and no model was named'); return; }
  const listed = models.find(m => m.id === model);
  console.log(`INFO LIVE-${name}: model id ${model.length} chars, listed=${listed !== undefined}, tools=${listed?.tools ?? 'unknown'}`);

  // A short answer.
  const ask: UpstreamRequest = { model, system: 'Answer in one short sentence.', messages: [{ role: 'user', content: 'Say hello.' }], tools: [], maxTokens: 64, providerTools: true };
  const a = await run(kind, entry, key, ask);
  const text = a.events.filter((e): e is Extract<UpstreamEvent, { type: 'text' }> => e.type === 'text').map(e => e.delta).join('');
  check(`LIVE-${name}-answer: text arrives and the stream ends`, a.code === null && text.length > 0 && a.events.at(-1)?.type === 'end', `code=${a.code ?? 'none'} text ${text.length} chars, ${a.events.length} events`);
  const usage = a.events.find((e): e is Extract<UpstreamEvent, { type: 'usage' }> => e.type === 'usage');
  check(`LIVE-${name}-usage: token counts are reported`, usage !== undefined && usage.inputTokens > 0 && usage.outputTokens > 0, usage ? `in=${usage.inputTokens} out=${usage.outputTokens}` : 'none');

  // A tool round.
  const user: AiMessage = { role: 'user', content: 'Call the echo tool with the text "ping". Do not answer in words before you call it.' };
  const first = await run(kind, entry, key, { model, system: 'You can call tools.', messages: [user], tools: [ECHO], maxTokens: 256, providerTools: true });
  const call = first.events.find((e): e is Extract<UpstreamEvent, { type: 'tool_call' }> => e.type === 'tool_call');
  const tooled = listed?.tools !== false;
  if (call === undefined) {
    const why = `code=${first.code ?? 'none'}, ${first.events.length} events, no tool_call`;
    if (tooled) check(`LIVE-${name}-tool-call: the model asks for the tool`, false, why);
    else console.log(`SKIP LIVE-${name}-tool-call: the list says the model has no tools (${why})`);
    return;
  }
  check(`LIVE-${name}-tool-call: the model asks for the tool`, call.name === 'echo' && call.callId !== '' && call.arguments !== null && typeof call.arguments.text === 'string', `name ok=${call.name === 'echo'} id ${call.callId.length} chars args ok=${call.arguments !== null && typeof call.arguments.text === 'string'}`);
  check(`LIVE-${name}-tool-end: the round ends with tool_use`, first.events.at(-1)?.type === 'end' && (first.events.at(-1) as { reason?: string }).reason === 'tool_use');
  const history: AiMessage[] = [user, { role: 'assistant', content: '', toolCalls: [{ callId: call.callId, name: call.name, arguments: call.arguments }] }, { role: 'tool', callId: call.callId, name: call.name, content: JSON.stringify({ text: 'ping' }) }];
  const second = await run(kind, entry, key, { model, system: 'You can call tools.', messages: history, tools: [ECHO], maxTokens: 256, providerTools: true });
  const answer = second.events.filter((e): e is Extract<UpstreamEvent, { type: 'text' }> => e.type === 'text').map(e => e.delta).join('');
  check(`LIVE-${name}-tool-result: the provider accepts the result and answers`, second.code === null && answer.length > 0, `code=${second.code ?? 'none'} text ${answer.length} chars`);
}

async function main(): Promise<void> {
  let tried = 0;
  const ollamaUrl = env('LIVETEST_OLLAMA_URL') ?? (env('LIVETEST_OLLAMA') !== null ? 'http://127.0.0.1:11434' : null);
  if (ollamaUrl !== null) { tried++; await tryProvider('ollama', 'ollama', ollamaUrl, null, env('LIVETEST_OLLAMA_MODEL'), false); } else console.log('SKIP ollama: set LIVETEST_OLLAMA=1 (or LIVETEST_OLLAMA_URL)');

  const oaUrl = env('LIVETEST_OPENAI_URL'), oaModel = env('LIVETEST_OPENAI_MODEL');
  if (oaUrl !== null && oaModel !== null) { tried++; await tryProvider('openai-compatible', 'openai', oaUrl, env('LIVETEST_OPENAI_KEY'), oaModel, false); } else console.log('SKIP openai-compatible: set LIVETEST_OPENAI_URL, LIVETEST_OPENAI_MODEL and LIVETEST_OPENAI_KEY');

  const anKey = env('LIVETEST_ANTHROPIC_KEY');
  if (anKey !== null) { tried++; await tryProvider('anthropic', 'anthropic', env('LIVETEST_ANTHROPIC_URL') ?? 'https://api.anthropic.com', anKey, env('LIVETEST_ANTHROPIC_MODEL'), false); } else console.log('SKIP anthropic: set LIVETEST_ANTHROPIC_KEY');

  console.log(failed > 0 ? `LIVE_FAIL ${failed} failed` : tried === 0 ? 'LIVE_SKIP no provider was configured' : 'LIVE_PASS');
  process.exitCode = failed > 0 ? 1 : 0;
}

void main().catch(e => { console.log(`LIVE_FAIL ${(e as Error).name}`); process.exitCode = 1; });
