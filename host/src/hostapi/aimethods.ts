// The host methods of the `ai` namespace (API 1.4.0). Same rules as methods.ts: `pick` builds a fresh object from type-checked fields (plugin input
// is never spread), and a field it does not know is refused at every level. The plugin is the caller's own (ctx.manifest.id), never a param; a key,
// a base URL or a provider's text never reaches a reply or an event (AiService only hands out fixed shapes). Events go to the calling page only.
import type { AiChatRequest, AiEvent, AiMessage, AiTool, AiToolCall } from '@eve-cyno/plugin-api';
import { AI_LIMITS } from '../ai/service';
import type { AiService, StartOpts } from '../ai/service';
import { AI_MAX_TOOLS } from '../ai/types';
import { checkJson } from '../jsonvalue';
import { GRANT_TOKEN, type GestureGrants } from '../gesture';
import { aiNumberApi } from '../manifest';
import type { Dispatcher } from './registry';
import { fail } from './registry';

const MAX_MESSAGES = 200, MAX_TOOLS = AI_MAX_TOOLS, MAX_TOOL_CALLS = 64, MAX_TEXT_BYTES = 512 * 1024;
const MAX_NAME = 128, MAX_REF = 256; // a tool name; a provider, model or call id
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (message: string) => fail('bad_params', message);
export const none = (): Record<string, never> => ({});

/** The object, with no key outside `allowed` (an own `__proto__` key is one). `undefined` for an optional field counts as absent. */
export function only(raw: unknown, allowed: readonly string[], what: string): Record<string, unknown> {
  if (!isObj(raw)) throw bad(`${what} must be an object`);
  for (const k of Object.keys(raw)) if (!allowed.includes(k)) throw bad(`${what} has a field this method does not know`);
  return raw;
}

/** Every string a request carries is charged here: all text of one request is at most 512 KiB (UTF-8 bytes). */
class Budget {
  private left = MAX_TEXT_BYTES;
  take(bytes: number): void { this.left -= bytes; if (this.left < 0) throw bad('all text of a request must be at most 512 KiB'); }
  remaining(): number { return Math.max(0, this.left); }
}

function text(v: unknown, what: string, b: Budget, o: { min?: number; max?: number } = {}): string {
  if (typeof v !== 'string') throw bad(`${what} must be a string`);
  if (v.length < (o.min ?? 0) || (o.max !== undefined && v.length > o.max)) throw bad(`${what} has a bad length`);
  b.take(Buffer.byteLength(v, 'utf8'));
  return v;
}
const optText = (v: unknown, what: string, b: Budget, o: { min?: number; max?: number } = {}): string | undefined => (v === undefined ? undefined : text(v, what, b, o));

/** A JSON object (or `null` when `nullable`) as a fresh plain copy, charged by its JSON size. */
function jsonObject(v: unknown, what: string, b: Budget, nullable: boolean): Record<string, unknown> | null {
  if (v === null && nullable) { b.take(4); return null; }
  if (!isObj(v)) throw bad(`${what} must be an object`);
  const c = checkJson(v, b.remaining());
  if (!c.ok) throw bad(`${what} must be plain JSON within the size limit`);
  b.take(c.bytes);
  return JSON.parse(c.text) as Record<string, unknown>;
}

function pickToolCall(raw: unknown, b: Budget): AiToolCall {
  const c = only(raw, ['callId', 'name', 'arguments'], 'a tool call');
  return { callId: text(c.callId, 'callId', b, { min: 1, max: MAX_REF }), name: text(c.name, 'a tool name', b, { min: 1, max: MAX_NAME }), arguments: jsonObject(c.arguments, 'arguments', b, true) };
}

function pickMessage(raw: unknown, b: Budget): AiMessage {
  if (!isObj(raw)) throw bad('a message must be an object');
  switch (raw.role) {
    case 'user': {
      const m = only(raw, ['role', 'content'], 'a message');
      return { role: 'user', content: text(m.content, 'content', b) };
    }
    case 'assistant': {
      const m = only(raw, ['role', 'content', 'toolCalls'], 'a message');
      const content = text(m.content, 'content', b);
      if (m.toolCalls === undefined) return { role: 'assistant', content };
      if (!Array.isArray(m.toolCalls) || m.toolCalls.length > MAX_TOOL_CALLS) throw bad('toolCalls must be a list of at most 64');
      return { role: 'assistant', content, toolCalls: Array.from(m.toolCalls as unknown[], c => pickToolCall(c, b)) };
    }
    case 'tool': {
      const m = only(raw, ['role', 'callId', 'name', 'content'], 'a message');
      return { role: 'tool', callId: text(m.callId, 'callId', b, { min: 1, max: MAX_REF }), name: text(m.name, 'a tool name', b, { min: 1, max: MAX_NAME }), content: text(m.content, 'content', b) };
    }
    default: throw bad('role must be user, assistant or tool');
  }
}

function pickTool(raw: unknown, b: Budget): AiTool {
  const t = only(raw, ['name', 'description', 'inputSchema'], 'a tool');
  const inputSchema = jsonObject(t.inputSchema, 'inputSchema', b, false) as Record<string, unknown>;
  return { name: text(t.name, 'a tool name', b, { min: 1, max: MAX_NAME }), description: text(t.description, 'description', b), inputSchema };
}

/** The 1.4.0 limits of `AiChatRequest`. Nothing here knows the open streams of the plugin: `run` decides that. */
function pickChat(raw: unknown): AiChatRequest {
  const r = only(raw, ['id', 'provider', 'model', 'system', 'messages', 'tools', 'maxTokens', 'gesture'], 'params');
  const b = new Budget();
  if (typeof r.id !== 'string' || !ID.test(r.id)) throw bad('id must be 1 to 64 characters of A-Z a-z 0-9 _ -');
  const provider = optText(r.provider, 'provider', b, { min: 1, max: MAX_REF });
  const model = optText(r.model, 'model', b, { min: 1, max: MAX_REF });
  const system = optText(r.system, 'system', b);
  if (!Array.isArray(r.messages) || r.messages.length < 1 || r.messages.length > MAX_MESSAGES) throw bad(`messages must be a list of 1 to ${MAX_MESSAGES}`);
  const messages = Array.from(r.messages as unknown[], m => pickMessage(m, b)); // Array.from, not map: a hole in the list is `undefined` to the mapper, which refuses it
  let tools: AiTool[] | undefined;
  if (r.tools !== undefined) {
    if (!Array.isArray(r.tools) || r.tools.length > MAX_TOOLS) throw bad(`tools must be a list of at most ${MAX_TOOLS}`);
    tools = Array.from(r.tools as unknown[], t => pickTool(t, b));
  }
  let maxTokens: number | undefined;
  if (r.maxTokens !== undefined) {
    if (typeof r.maxTokens !== 'number' || !Number.isInteger(r.maxTokens) || r.maxTokens < 1 || r.maxTokens > AI_LIMITS.maxTokens) throw bad(`maxTokens must be a whole number from 1 to ${AI_LIMITS.maxTokens}`);
    maxTokens = r.maxTokens;
  }
  // 1.23.0: a gesture grant has the host's shape or the call is refused (the message never echoes the value)
  if (r.gesture !== undefined && (typeof r.gesture !== 'string' || !GRANT_TOKEN.test(r.gesture))) throw bad('gesture must be a gesture grant');
  const gesture = r.gesture as string | undefined;
  return {
    id: r.id, messages,
    ...(provider !== undefined ? { provider } : {}), ...(model !== undefined ? { model } : {}), ...(system !== undefined ? { system } : {}),
    ...(tools !== undefined ? { tools } : {}), ...(maxTokens !== undefined ? { maxTokens } : {}), ...(gesture !== undefined ? { gesture } : {}),
  };
}

const noGrants: Pick<GestureGrants, 'spend'> = { spend: () => ({ ok: false, why: 'unknown' }) };

/** What the host calls when a page goes away. */
export type AiPages = {
  /** Aborts the streams this page of the plugin started and has not seen end for. */
  forgetPage(pluginId: string, pageKey: string): void;
};

/**
 * `gestures`: spends one user-gesture credit of the plugin (the store `os.*` uses). A turn on the local-program provider needs one.
 * `grants` (API 1.23.0, OsServices.grants): a request that carries `gesture` pays for such a turn with one unit of that grant instead, and the turn runs in ask
 * mode (Claude Code with no tool and no MCP server). Absent: every grant is refused (fail closed).
 */
export function registerAiMethods(d: Dispatcher, ai: AiService, gestures: { consume(pluginId: string): boolean }, grants?: Pick<GestureGrants, 'spend'>): AiPages {
  // `${plugin}#${page key}` -> the ids of the streams that page started and the sink has not seen end for. AiService keys streams by plugin, so
  // this is how a closed overlay page ends its own streams (a closed port drops events without an error, so the sink never notices).
  const started = new Map<string, Set<string>>();
  const untrack = (key: string, id: string): void => { const s = started.get(key); if (s?.delete(id) && s.size === 0) started.delete(key); };
  d.register({ name: 'ai.providers', feature: 'ai', pick: none, run: async ctx => ai.providersFor(ctx.manifest.id) });
  // API 1.24.0; 1.26.0: the plugin's engines range decides the shape (a range that starts below 1.26 gets 6, 12 or 16: AiService.olderTurns)
  d.register({ name: 'ai.limits', feature: 'ai', pick: none, run: async ctx => ai.limitsFor(ctx.manifest.id, ctx.manifest.engines?.['eve-cyno-api']) });
  d.register({
    name: 'ai.chat', feature: 'ai', pick: pickChat,
    async run(ctx, req) {
      const plugin = ctx.manifest.id;
      // A reused id and a third stream are decided here, in the same synchronous turn as start(): no await between the check and the slot, so no
      // other call can take it, and start() (which throws on both) never throws. The second check is mine, not the message of an error.
      if (ai.hasOpen(plugin, req.id)) throw bad('id is already used by an open request');
      if (ai.openCount(plugin) >= AI_LIMITS.maxOpenPerPlugin) throw fail('rate_limited', `at most ${AI_LIMITS.maxOpenPerPlugin} open streams`);
      // The id is free (checked above), so a page that still lists it lists a stream that ended without its sink seeing `end`: that entry is stale.
      for (const k of [...started.keys()]) if (k.startsWith(`${plugin}#`)) untrack(k, req.id);
      const key = `${plugin}#${ctx.page?.key ?? 'main'}`;
      // API 1.26.0: the `tool` event goes only to a plugin whose engines range starts at 1.26 or later; for an older one (its AiEvent has no such kind) it is dropped
      // here, and the rest of the stream is unchanged.
      const toolEvents = aiNumberApi(ctx.manifest.engines?.['eve-cyno-api']);
      // The sink is the calling page's own channel. If it throws (the page is gone) AiService drops it, aborts the stream and frees the slot.
      const sink = (e: AiEvent): void => {
        if (e.type === 'tool' && !toolEvents) return;
        if (e.type === 'end') untrack(key, req.id);
        try { ctx.emit('ai.event', e); } catch (err) { untrack(key, req.id); throw err; }
      };
      // The grant never travels further than this function: the service gets the request without it.
      const { gesture: token, ...chat } = req;
      let gesture: boolean, opts: StartOpts = {};
      // A request that carries a grant always runs in ask mode, even where the grant is not charged: should the turn reach Claude Code after all (the
      // provider is looked at again after the lane's wait), it runs with no tool and no MCP server, never as a chat turn. Ask mode changes nothing for another provider.
      if (!ai.needsGesture(plugin, chat)) { gesture = true; if (token !== undefined) opts = { mode: 'ask' }; } // not Claude Code: a grant is ignored and not charged
      else if (token !== undefined) {
        // Claude Code with a grant: one unit, in the call's own turn, by the holder only; a refusal has no fallback to the plugin's own credit (a press in its
        // own page is not this ask's act). An accepted turn runs in ask mode and frees the grant's open turn when the stream ends.
        const r = (grants ?? noGrants).spend(plugin, token);
        if (r.ok) { gesture = true; opts = { mode: 'ask', onEnd: r.release }; } else { gesture = false; opts = { refused: r.why }; }
      } else gesture = gestures.consume(plugin); // spent here, in the call's own turn (a credit lasts 1 s)
      try { ai.start(plugin, chat, sink, gesture, opts); } catch {
        // Defensive: AiService.start throws only on the two checks made above in this same turn, so this does not run today. Should start ever
        // throw for another reason, the grant's open turn must not stay open (every later turn of the ask would be `busy`); CCS-grant-start-throws pins it.
        opts.onEnd?.();
        throw ai.hasOpen(plugin, req.id) ? bad('id is already used by an open request') : fail('rate_limited', `at most ${AI_LIMITS.maxOpenPerPlugin} open streams`);
      }
      // start() delivers nothing before it returns, so the id is tracked before the first `end` can be seen.
      (started.get(key) ?? started.set(key, new Set()).get(key)!).add(req.id);
      return true as const;
    },
  });
  d.register({
    name: 'ai.abort', feature: 'ai',
    pick(raw) {
      const p = only(raw, ['id'], 'params');
      if (typeof p.id !== 'string' || !ID.test(p.id)) throw bad('id must be 1 to 64 characters of A-Z a-z 0-9 _ -');
      return { id: p.id };
    },
    async run(ctx, p) { return ai.abort(ctx.manifest.id, p.id); },
  });
  return {
    forgetPage(pluginId, pageKey) {
      const key = `${pluginId}#${pageKey}`;
      const ids = started.get(key);
      if (!ids) return;
      started.delete(key);
      for (const id of ids) ai.abort(pluginId, id);
    },
  };
}
