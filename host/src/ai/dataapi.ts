// The host side of Product A (data.eve-cyno.dev), behind `eveCyno.dataapi` (API 1.4.0). The plugin never fetches that origin and never sees the user's
// data key: it asks the host for a tool call, the host adds `X-API-Key` (from the vault, read for this one request and dropped after) and hands back a
// fixed shape. Whatever the server sends is checked before the plugin sees any of it: the 200 envelope is rebuilt field by field, an error becomes one of
// six reasons with a sentence the host wrote (server text goes nowhere, not even the log), and a body over 1 MiB, a bad reply or a timeout is `unavailable`.
// Limits per plugin: 60 calls a minute (a sliding window) and 4 at a time, then the coded error `rate_limited` and nothing is sent. Pure (no Electron).
//
// MCP handshake, checked once against the real endpoint (2026-10-30, one keyless request): `POST /v1/mcp` with a bare JSON-RPC `tools/list`
// (`Accept: application/json, text/event-stream`, no `initialize`, no session) answers 200 `application/json` with
// `{"jsonrpc":"2.0","id":1,"result":{"ttlMs":0,"cacheScope":"public","tools":[{"annotations":{...},"description":"...","inputSchema":{...},"name":"..."}]}}`.
// So the server is stateless, a plain JSON body (not an SSE stream) comes back, and no `initialize` is sent. The fake server (fakeai.ts) does the same.
import type { DataApiAttribution, DataApiReason, DataApiResult, DataApiTool } from '@eve-cyno/plugin-api';
import { TEST_BUILD } from '../buildinfo';
import { coded } from '../errors';
import { requestStream, StreamFailure } from '../fetchbounded';
import { checkJson } from '../jsonvalue';
import { USER_AGENT } from './providers/common';
import type { VaultSecrets } from './secrets';
import { AI_MAX_TOOLS } from './types';
import type { AiSettingsStore } from './settings';

export const DATAAPI_ORIGIN = 'https://data.eve-cyno.dev';
export const DATAAPI_LIMITS = { perMinute: 60, inFlight: 4, argsBytes: 64 * 1024, resultBytes: 1024 * 1024, timeoutMs: 30_000, toolsTtlMs: 6 * 3_600_000 };

// MAX_TOOLS is what ai.chat accepts (AI_MAX_TOOLS): a longer list from the server is cut to its first 64 valid tools, so a plugin that offers them all never has every message refused.
const TOOL = /^[a-z0-9_]{1,64}$/;
const MAX_TOOLS = AI_MAX_TOOLS, MAX_ATTRIBUTION = 32, MAX_NAME = 256, MAX_URL = 2048;
const WINDOW_MS = 60_000;
const RETRY_AFTER_MAX = 3600;
const MIN_EXACT_KEY = 4; // the same rule as AiService: a one- or two-character "key" would match anything

// The sentences a plugin may see. None holds a key, a URL, a vault text or a word of the server.
const MSG = {
  quota: 'Product A quota reached.',
  addKey: 'Add a free data key in Settings > AI.',
  key_required: 'This tool needs a data key. Add a free data key in Settings > AI.',
  key_rejected: 'The data key was rejected. Check it in Settings > AI.',
  not_found: 'The data API has no such tool.',
  bad_arguments: 'The data API refused the arguments.',
  unavailable: 'The data API is not available right now.',
  locked: 'The OS keychain is locked, so the data key cannot be read. Unlock it and try again.',
  unreadable: 'The data key could not be read.',
  noKey: 'The data key is missing. Add it in Settings > AI.',
  tools: 'The data API tool list is not available right now.',
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const tok = (s: string): string => s.slice(0, 128).replace(/[^\x21-\x7e]/g, '_'); // one log token: no space, no line break
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' && /^\w{1,40}$/.test(c) ? c : 'error'; };
/** Whether a reply holds the key that was sent (as the server wrote it, or decoded): a server that echoes it must not hand it to a plugin. */
function echoes(key: string | null, raw: string, parsed: unknown): boolean {
  if (key === null || key.length < MIN_EXACT_KEY) return false;
  return raw.includes(key) || JSON.stringify(parsed)?.includes(key) === true;
}
const no = (reason: DataApiReason, message: string, retryAfterSec?: number): DataApiResult =>
  ({ ok: false, reason, message, ...(retryAfterSec !== undefined ? { retryAfterSec } : {}) });

/** What one plugin has used: when its recent calls started, how many calls are open, and the abort handles of its requests (calls and a tool-list fetch). */
type PluginState = { times: number[]; calls: number; ctls: Set<AbortController> };
/** What came back from one request: a whole 2xx body, a non-2xx status (with the start of its body and its Retry-After), or why there was none. */
type Reply =
  | { kind: 'body'; status: number; text: string }
  | { kind: 'http'; status: number; text: string; retryAfter: string | undefined }
  | { kind: 'error'; code: string };
/** The result with what the log line says about it: the HTTP status, or a short code when there was none. */
type Outcome = { result: DataApiResult; status: string };

/** The `error.code` / `error` / `code` of a Product A error body, when it is a short snake_case word; '' otherwise. */
function errorCode(text: string | undefined): string {
  let v: unknown;
  try { v = JSON.parse(text ?? ''); } catch { return ''; }
  if (!isObj(v)) return '';
  const c = isObj(v.error) ? v.error.code : typeof v.error === 'string' ? v.error : v.code;
  return typeof c === 'string' && /^[a-z_]{1,40}$/.test(c) ? c : '';
}

/** Only a whole number of seconds counts (no date, no sign, no fraction); 1 to 3600. */
function retryAfter(h: string | undefined): number | undefined {
  if (h === undefined || !/^\d{1,9}$/.test(h)) return undefined;
  return Math.min(RETRY_AFTER_MAX, Math.max(1, Number(h)));
}

/** The 200 envelope `{ tool, version, result: { text, data }, attribution }`, rebuilt from the fields the plugin may see; null when it is not one. */
function envelope(v: unknown, tool: string): DataApiResult | null {
  if (!isObj(v) || !isObj(v.result) || typeof v.result.text !== 'string' || !Array.isArray(v.attribution) || v.attribution.length > MAX_ATTRIBUTION) return null;
  const attribution: DataApiAttribution[] = [];
  for (const a of v.attribution as unknown[]) {
    // A link a plugin may show: http(s) only (never a javascript: or data: URL from a server).
    if (!isObj(a) || typeof a.name !== 'string' || typeof a.url !== 'string' || typeof a.license !== 'string') return null;
    if (a.name.length > MAX_NAME || a.license.length > MAX_NAME || a.url.length > MAX_URL || !/^https?:\/\//i.test(a.url)) return null;
    attribution.push({ name: a.name, url: a.url, license: a.license });
  }
  const data = v.result.data;
  if (data !== undefined && !checkJson(data, DATAAPI_LIMITS.resultBytes).ok) return null; // plain JSON only (no own __proto__ key, nothing too deep)
  return { ok: true, tool, text: v.result.text, data: data === undefined ? null : data, attribution };
}

/** The `tools` of a JSON-RPC `tools/list` result as { name, description, inputSchema } and nothing else; null when it is not one. An entry that is not a tool is left out. */
function toolList(v: unknown, onCut?: () => void): DataApiTool[] | null {
  if (!isObj(v) || !isObj(v.result) || !Array.isArray(v.result.tools)) return null;
  const out: DataApiTool[] = [];
  for (const t of v.result.tools as unknown[]) {
    if (out.length >= MAX_TOOLS) { onCut?.(); break; }
    if (!isObj(t) || typeof t.name !== 'string' || !TOOL.test(t.name) || typeof t.description !== 'string' || !isObj(t.inputSchema)) continue;
    if (!checkJson(t.inputSchema, DATAAPI_LIMITS.resultBytes).ok) continue;
    out.push({ name: t.name, description: t.description, inputSchema: t.inputSchema });
  }
  return out;
}

export class DataApiBroker {
  private readonly base: string;
  private readonly now: () => number;
  private readonly plugins = new Map<string, PluginState>();
  private cache: { at: number; list: DataApiTool[] } | null = null; // the tool list, for all plugins
  private pending: Promise<DataApiTool[]> | null = null;            // the one tool-list request in flight

  constructor(private readonly o: {
    base: string; secrets: VaultSecrets; settings: AiSettingsStore; log: (line: string) => void; now?: () => number;
    testCa?: Buffer; // test builds only (requestStream ignores it elsewhere): the fake server's certificate
  }) {
    // The product always talks to the real origin: a base other than DATAAPI_ORIGIN exists in test builds only (main.ts takes it from the test environment there).
    this.base = (TEST_BUILD ? o.base : DATAAPI_ORIGIN).replace(/\/+$/, '');
    this.now = o.now ?? (() => performance.now()); // monotonic: setting the system clock back must not lock a plugin out of its minute
  }

  /** The tools of the data API (MCP `tools/list`), one request for all plugins and kept 6 h. A failed fetch is `unavailable` and is not kept. */
  async tools(pluginId: string): Promise<DataApiTool[]> {
    const age = this.cache ? this.now() - this.cache.at : -1;
    if (this.cache && age >= 0 && age < DATAAPI_LIMITS.toolsTtlMs) return structuredClone(this.cache.list); // a negative age is a clock that went back: ask again
    if (this.pending) return structuredClone(await this.pending); // a concurrent first call shares the request (it was paid for by the first)
    const st = this.state(pluginId);
    this.takeMinute(st);
    const ctl = new AbortController();
    st.ctls.add(ctl);
    // If the plugin that started the fetch stops, the fetch is aborted with it; whoever shared it gets `unavailable` and asks again.
    const p = (async () => {
      try {
        const list = await this.fetchTools(pluginId, ctl.signal);
        if (list.length > 0) this.cache = { at: this.now(), list }; // a list with no tool at all is returned, not kept: the next call asks again
        return list;
      } finally { st.ctls.delete(ctl); this.pending = null; }
    })();
    this.pending = p;
    return structuredClone(await p);
  }

  /** One tool call. Shape errors are `bad_params` and the limits `rate_limited` (both thrown, nothing sent); everything the server does is a DataApiResult. */
  async call(pluginId: string, tool: string, args: Record<string, unknown>): Promise<DataApiResult> {
    if (typeof tool !== 'string' || !TOOL.test(tool)) throw coded('bad_params', 'tool must be 1 to 64 characters of a-z 0-9 _');
    if (typeof args !== 'object' || args === null || Array.isArray(args)) throw coded('bad_params', 'arguments must be an object');
    const c = checkJson(args, DATAAPI_LIMITS.argsBytes);
    // What goes upstream is the JSON text, and the copy parsed back from it is checked as well: the text is what was measured and what is sent.
    if (!c.ok || !checkJson(JSON.parse(c.text), DATAAPI_LIMITS.argsBytes).ok) throw coded('bad_params', 'arguments must be plain JSON of at most 64 KiB');
    const st = this.state(pluginId);
    if (st.calls >= DATAAPI_LIMITS.inFlight) throw coded('rate_limited', `at most ${DATAAPI_LIMITS.inFlight} data API calls at a time`);
    this.takeMinute(st);
    const ctl = new AbortController();
    st.ctls.add(ctl);
    st.calls++;
    const t0 = Date.now();
    let out: Outcome;
    try { out = await this.exchange(tool, c.text, ctl.signal); } catch { out = { result: no('unavailable', MSG.unavailable), status: 'error' }; } finally { st.calls--; st.ctls.delete(ctl); }
    this.log(pluginId, tool, out.status, t0);
    return out.result;
  }

  status(): { keyed: boolean } { return { keyed: this.o.settings.get().dataKeySet }; }

  /** The page of this plugin went away (a crash, a new document): its requests close; its minute keeps counting. */
  abortAll(pluginId: string): void {
    for (const ctl of this.plugins.get(pluginId)?.ctls ?? []) ctl.abort();
  }

  /** The plugin was stopped or reloaded: its requests close and its rate state goes. */
  forget(pluginId: string): void {
    const st = this.plugins.get(pluginId);
    if (!st) return;
    this.plugins.delete(pluginId);
    for (const ctl of st.ctls) ctl.abort();
  }

  // ---- limits ----

  private state(pluginId: string): PluginState {
    let st = this.plugins.get(pluginId);
    if (!st) { st = { times: [], calls: 0, ctls: new Set() }; this.plugins.set(pluginId, st); }
    return st;
  }

  /** Takes one of the 60 calls of the last minute; the coded error when none is left. */
  private takeMinute(st: PluginState): void {
    const t = this.now();
    st.times = st.times.filter(x => x <= t && x > t - WINDOW_MS); // out of the minute, or from a clock that has since gone back
    if (st.times.length >= DATAAPI_LIMITS.perMinute) throw coded('rate_limited', `at most ${DATAAPI_LIMITS.perMinute} data API calls a minute`);
    st.times.push(t);
  }

  // ---- requests ----

  /** The key for this request, read from the vault now (never kept); `key: null` when no data key is set. A key that cannot be read is the Outcome to hand back. */
  private async readKey(): Promise<{ key: string | null } | { fail: Outcome }> {
    if (!this.o.settings.get().dataKeySet) return { key: null };
    let key: string | null;
    try { key = await this.o.secrets.get('producta', 'default'); } catch (e) {
      return { fail: codeOf(e) === 'keychain_unavailable' ? { result: no('unavailable', MSG.locked), status: 'locked' } : { result: no('unavailable', MSG.unreadable), status: 'key' } };
    }
    return key === null || key === '' ? { fail: { result: no('key_required', MSG.noKey), status: 'nokey' } } : { key };
  }

  private async fetchTools(pluginId: string, signal: AbortSignal): Promise<DataApiTool[]> {
    const t0 = Date.now();
    // The key goes with the request when one is set (the keyless trial is per address and may be used up; the list is public and the same for every plugin, so it is
    // shared). A key that cannot be read is not a reason to lose the tools: the fetch goes out keyless.
    let key: string | null = null;
    try {
      const k = await this.readKey();
      key = 'key' in k ? k.key : null;
      const listBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      let r = await this.post('/v1/mcp', listBody, key, signal);
      // The list is public: a wrong key (401/403) must not read as "no data API". Retry once keyless; the call itself then answers key_rejected.
      if (key !== null && r.kind === 'http' && (r.status === 401 || r.status === 403)) { key = null; r = await this.post('/v1/mcp', listBody, null, signal); }
      let list: DataApiTool[] | null = null, echoed = false;
      if (r.kind === 'body' && r.status === 200) {
        try { const v: unknown = JSON.parse(r.text); echoed = echoes(key, r.text, v); list = echoed ? null : toolList(v, () => this.log(pluginId, 'tools/list', 'cut64', t0)); } catch { list = null; }
      }
      this.log(pluginId, 'tools/list', r.kind === 'error' ? r.code : echoed ? 'echo' : r.kind === 'body' && r.status === 200 && !list ? 'invalid' : String(r.status), t0);
      if (!list) throw coded('unavailable', MSG.tools);
      return list;
    } finally { key = null; }
  }

  /** One tool call upstream, with the key read now and dropped after. Returns the result and what the log says; a server's behaviour never throws. */
  private async exchange(tool: string, body: string, signal: AbortSignal): Promise<Outcome> {
    let key: string | null = null;
    try {
      const k = await this.readKey();
      if ('fail' in k) return k.fail;
      key = k.key;
      const r = await this.post(`/v1/tool/${tool}`, body, key, signal);
      if (r.kind === 'error') return { result: no('unavailable', MSG.unavailable), status: r.code };
      if (r.kind === 'http') return { result: this.fromStatus(r.status, r.text, r.retryAfter, key !== null), status: String(r.status) };
      let result: DataApiResult | null = null;
      if (r.status === 200) {
        try {
          const v: unknown = JSON.parse(r.text);
          if (echoes(key, r.text, v)) return { result: no('unavailable', MSG.unavailable), status: 'echo' };
          result = envelope(v, tool);
        } catch { result = null; }
      }
      return result ? { result, status: '200' } : { result: no('unavailable', MSG.unavailable), status: r.status === 200 ? 'invalid' : String(r.status) };
    } finally { key = null; }
  }

  /** The reason of an HTTP error status. The server's `error.code` only chooses between the two 401s and the two 403s; its text is never used. */
  private fromStatus(status: number, text: string, retryAfterHeader: string | undefined, keyed: boolean): DataApiResult {
    const code = errorCode(text);
    switch (status) {
      case 429: return no('quota', keyed ? MSG.quota : `${MSG.quota} ${MSG.addKey}`, retryAfter(retryAfterHeader));
      case 401:
        if (code === 'api_key_required') return no('key_required', MSG.key_required);
        if (code === 'invalid_api_key') return no('key_rejected', MSG.key_rejected);
        return keyed ? no('key_rejected', MSG.key_rejected) : no('key_required', MSG.key_required); // an unknown 401: by what this request carried
      case 403:
        if (code === 'key_not_permitted') return no('key_rejected', MSG.key_rejected);
        if (code === 'tool_disabled') return no('not_found', MSG.not_found);
        return no('unavailable', MSG.unavailable);
      case 404: return no('not_found', MSG.not_found);
      case 400: case 422: return no('bad_arguments', MSG.bad_arguments);
      default: return no('unavailable', MSG.unavailable); // 5xx, a redirect, anything else
    }
  }

  /** POST `body` as JSON to `path` of the base. Never `trusted`: `http:` (test builds' fake server) only reaches a local address, so a key never crosses the network in clear. */
  private async post(path: string, body: string, key: string | null, signal: AbortSignal): Promise<Reply> {
    const { timeoutMs, resultBytes } = DATAAPI_LIMITS;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (key !== null) headers['X-API-Key'] = key;
    const r = await requestStream({ url: this.base + path, method: 'POST', headers, body, userAgent: USER_AGENT, maxBytes: resultBytes, firstByteMs: timeoutMs, idleMs: timeoutMs / 2, totalMs: timeoutMs, signal, trusted: false, testCa: this.o.testCa });
    if (!r.ok) return r.error === 'http_status' && r.status !== undefined ? { kind: 'http', status: r.status, text: r.text ?? '', retryAfter: r.headers?.['retry-after'] } : { kind: 'error', code: r.error };
    const parts: Buffer[] = [];
    try { for await (const c of r.body) parts.push(c); } catch (e) { return { kind: 'error', code: e instanceof StreamFailure ? e.code : 'offline' }; }
    return { kind: 'body', status: r.status, text: Buffer.concat(parts).toString('utf8') };
  }

  private log(pluginId: string, tool: string, status: string, t0: number): void {
    try { this.o.log(`dataapi: plugin=${tok(pluginId)} tool=${tok(tool)} status=${tok(status)} ms=${Math.max(0, Date.now() - t0)}`); } catch { /* a logger must not stop a request */ }
  }
}
