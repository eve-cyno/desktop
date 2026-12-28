// The host AI service: what `ai.chat` calls. It checks, in order and before any byte goes upstream, the provider, the model, the plugin's
// monthly token cap and the key; then it streams the provider client's events to the caller's sink (text deltas coalesced), records the
// usage and ends. Every failure after validation is an `error` event and then an `end` (error); an abort is a lone `end` (aborted).
// The key is a local of one request: read from the vault right before the request and handed to the client, never kept in a field, a map
// or a log line. Raw provider text and base URLs go to the host log only (`ai: detail ...`), never to a sink. Pure (no Electron).
import type { AiChatRequest, AiEndReason, AiEvent, AiLimits, AiModelInfo, AiProviderInfo } from '@eve-cyno/plugin-api';
import { redactSecrets } from '../logfile';
import { aiNumberApi } from '../manifest';
import { OpeningCounter } from './calltags.gen';
import { resolveHost, resolveWithin } from './localaddr';
import { costUsd, priceFor } from './prices';
import { clientFor, type ProviderClient, type STREAM_LIMITS } from './providers';
import type { VaultSecrets } from './secrets';
import type { AiSettingsStore } from './settings';
import { AI_MESSAGES, AiError, KEY_INSECURE, KEY_LOCKED, TOOL_EVENT_NAME, type AiErrorCode, type AiErrorInfo, type AiTestReason, type ProviderEntry, type ProviderKind, type UpstreamRequest } from './types';
import type { UsageStore } from './usage';

export const AI_LIMITS = { maxOpenPerPlugin: 2, maxTokens: 8192, defaultMaxTokens: 4096, coalesceMs: 50 };

/**
 * Plugin API 1.26.0: the turns per ask as a plugin typed against 1.24.0 or 1.25.0 reads them (`6 | 12 | 16`): the largest of the three that is not above `n`,
 * and 6 when `n` is below 6. It never answers more than `n` from 6 up, so such a plugin plans no more replies than the user set and than a grant minted at `n`
 * pays for. Below 6 no value of the old type fits; 6 is the smallest it knows. No grant is ever charged for such a plugin: only a built-in plugin gets Claude Code
   * pays for. Below 6 no value of the old type fits; 6 is the smallest it knows. No grant is ever charged for such a plugin: only a built-in plugin gets Claude Code,
   * the only provider that charges a grant, and every built-in plugin with `ai` declares 1.26 or later (selftest-manifest M-bundled-ai-1-26).
 */
export function olderTurns(n: number): 6 | 12 | 16 { return n >= 16 ? 16 : n >= 12 ? 12 : 6; }

// The no_provider cases that need their own sentence (the plugin shows it to the user; none holds a key, a URL or a provider's text).
const MSG = {
  noKey: 'This AI provider has no key stored. Add it in Settings > AI.',
  locked: KEY_LOCKED,
  unreadable: 'The AI provider key could not be read.',
  insecure: KEY_INSECURE,
};
const MIN_EXACT_KEY = 4; // redactSecrets replaces a key everywhere it occurs: a one- or two-character "key" would shred the line

/**
 * Why a request or a call failed: the code, the sentence a plugin may see, and the text for the host log only. `info` (the HTTP step's status
 * or network error) and `keyWhy` (which key problem) are for Test connection; a plugin never sees them.
 */
class Failure extends Error {
  constructor(readonly code: AiErrorCode, message: string, readonly detail?: string, readonly info?: AiErrorInfo, readonly keyWhy?: KeyWhy) { super(message); this.name = 'Failure'; }
}
type KeyWhy = 'locked' | 'no_key' | 'unreadable' | 'insecure';
const toFailure = (e: unknown): Failure =>
  e instanceof Failure ? e : e instanceof AiError ? new Failure(e.code, e.message, e.logDetail, e.info) : new Failure('provider_unreachable', AI_MESSAGES.provider_unreachable, 'unexpected error');

// The claude-cli probe's steps (providers/claudecli.ts pathError and probe) and the line each ends with. `cli_failed`: the file is there but --version does not run.
const CLI_WHY: Record<string, Exclude<AiTestReason, 'ok'>> = { missing: 'cli_missing', not_file: 'cli_missing', cli_failed: 'cli_missing', shim: 'cli_shim', cli_signed_out: 'cli_signed_out' };

/** The line Test connection ends with, from what the failure knew. A 401 or 403 is the key's fault only when the provider has a key; 404 on the list is "not an AI provider". */
function testReason(f: Failure, entry: ProviderEntry): Exclude<AiTestReason, 'ok'> {
  if (f.keyWhy) return f.keyWhy;
  const i = f.info;
  if (entry.kind === 'claude-cli' && i?.net !== undefined && i.net in CLI_WHY) return CLI_WHY[i.net]; // the program on this machine: which step of the probe failed
  if (i?.badList) return 'not_a_provider';
  if (i?.net === 'not_local') return 'not_local';
  const s = i?.status;
  if (s === undefined) return 'unreachable';
  if (s === 401 || s === 403) return entry.hasKey ? 'key_rejected' : 'rejected';
  if (s === 429 || s === 402) return 'rate_limited';
  if (s >= 500) return 'server_error';
  if (s === 404) return 'not_a_provider';
  return 'rejected';
}
export type ModelsResult = { ok: true; models: AiModelInfo[] } | { ok: false; code: AiErrorCode; why: Exclude<AiTestReason, 'ok'> };

type Outcome = { reason: AiEndReason; failure?: Failure };
/**
 * An open stream: the abort handle, and whether it may still write a usage row (not after its plugin was forgotten). `mode` (API 1.23.0): `ask` for a turn paid
 * by a gesture grant (claude-cli then runs with no tools and no MCP server); `refused` names why a grant was refused (the log line); `onEnd` runs once when the
 * stream is over (the grant's open turn is released).
 */
type Stream = { ctl: AbortController; record: boolean; gesture: boolean; provider: string | null; mode: StreamMode; refused?: string; onEnd?: () => void };
export type StreamMode = 'chat' | 'ask';
/** What `ai.chat` hands `start` besides the gesture (API 1.23.0). `refused`: a code word only (gesture.ts GrantRefusal), never a token. */
export type StartOpts = { mode?: StreamMode; onEnd?: () => void; refused?: string };
/** The sentence for a claude-cli turn that carried no gesture credit, or a gesture grant that was refused (guard 6, API 1.23.0). A credit is one of at most 4 the plugin holds, each valid 1 s: it comes from a real mouse or key press in the plugin's page, a global hotkey press of the plugin or a press on its thumbnail; the store is per plugin, one credit is spent per turn. So it limits loops from a hidden page; it does not prove that the user meant this very turn. */
export const NO_GESTURE_TEXT = 'Claude Code answers only when you act in the plugin, for example with the Send button. Press Send again.';
/** The one provider kind whose turns run one at a time (guard 6: a single local user, a single process of the user's own Claude Code). */
const SERIAL_KIND: ProviderKind = 'claude-cli';
const LANE_CLOSE_MS = 6_000; // the longest the lane waits for a finished turn's client to clean up (the client bounds its own wait at 5 s)
/** What one request has seen so far, for the usage row and the log line. */
type Tally = { closing: Promise<unknown> | null; entry: ProviderEntry | null; model: string | null; cap: number | null; events: number; sent: boolean; inChars: number; outChars: number; reported: { input: number; output: number } | null; blocks: OpeningCounter | null };

const tok = (s: string | null | undefined): string => (s ? s.slice(0, 128).replace(/[^\x21-\x7e]/g, '_') : '-'); // one log token: no space, no line break
const oneLine = (s: string): string => s.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').trim();
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' && /^\w{1,40}$/.test(c) ? c : 'error'; };
const estimate = (chars: number): number => Math.ceil(chars / 4);

/** The characters the request sends: system, message text (tool calls with their arguments as JSON), tool schemas as JSON. */
function requestChars(r: UpstreamRequest): number {
  let n = r.system?.length ?? 0;
  for (const m of r.messages) {
    n += m.content.length;
    if (m.role === 'assistant') for (const c of m.toolCalls ?? []) n += c.name.length + JSON.stringify(c.arguments ?? {}).length;
  }
  return n + (r.tools.length ? JSON.stringify(r.tools).length : 0);
}

/**
 * The events to one sink. Text deltas join for up to `ms` and go out before any other event, so the order is the provider's. A sink that
 * throws is dropped for good (`onSinkError` aborts the stream). `drop` discards what has not gone out; `close` is the end of the request:
 * nothing is sent after it and no timer is left.
 */
class Channel {
  private pending = '';
  private timer: NodeJS.Timeout | null = null;
  private open = true;
  constructor(private readonly id: string, private readonly sink: (e: AiEvent) => void, private readonly ms: number, private readonly onSinkError: (e: unknown) => void) {}

  text(delta: string): void {
    if (!this.open) return;
    this.pending += delta;
    this.timer ??= setTimeout(() => { this.timer = null; this.flush(); }, this.ms);
  }

  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.pending === '') return;
    const delta = this.pending;
    this.pending = '';
    this.send({ id: this.id, type: 'text', delta });
  }

  event(e: AiEvent): void { this.flush(); this.send(e); }

  drop(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.pending = '';
  }

  close(): void { this.drop(); this.open = false; }

  private send(e: AiEvent): void {
    if (!this.open) return;
    try { this.sink(e); } catch (err) { this.open = false; this.drop(); this.onSinkError(err); }
  }
}

export class AiService {
  private readonly open = new Map<string, Map<string, Stream>>(); // plugin id -> request id -> stream
  private readonly clients: (k: ProviderKind) => ProviderClient;
  private readonly limits: Partial<typeof STREAM_LIMITS> | undefined;
  private lane: Promise<void> = Promise.resolve(); // the claude-cli promise chain: each turn waits for the one before it to be over
  private stopped = false; // the app is quitting: every stream is aborted and a new one ends aborted at once

  constructor(private readonly o: {
    settings: AiSettingsStore; usage: UsageStore; secrets: VaultSecrets; log: (line: string) => void;
    notify: (pluginId: string) => void;                  // called when usage.takeWarning() is true
    builtIn: (pluginId: string) => boolean;              // The host's rule for a plugin that comes with the app; only such a plugin gets Claude Code
    clients?: (k: ProviderKind) => ProviderClient; limits?: Partial<typeof STREAM_LIMITS>;
    now?: () => Date;                                    // accepted for callers that share one clock; the stores keep their own
    resolve?: typeof resolveHost;                        // the address lookup of the key-over-http rule (a test seam)
  }) {
    this.clients = o.clients ?? clientFor;
    this.limits = o.limits;
  }

  /**
   * Claude Code answers only the plugins that come with the app. A plugin that is not built in never gets the claude-cli
   * entry, whatever its policy names (the policy is the user's, the plugin's own code is not reviewed). A rule that throws, or is missing in plain JS, counts as not built in.
   */
  private isBuiltIn(pluginId: string): boolean { try { return this.o.builtIn?.(pluginId) === true; } catch { return false; } }
  private allowed(pluginId: string): ProviderEntry[] {
    const list = this.o.settings.allowedFor(pluginId);
    return list.some(p => p.kind === SERIAL_KIND) && !this.isBuiltIn(pluginId) ? list.filter(p => p.kind !== SERIAL_KIND) : list;
  }

  /** What the plugin may use and see: name, models and the default flag. No key, no base URL, no trust flag. */
  providersFor(pluginId: string): AiProviderInfo[] {
    const def = this.defaultFor(pluginId);
    return this.allowed(pluginId).map(p => ({ id: p.id, name: p.name, isDefault: p.id === def, models: p.models.map(m => ({ id: m.id, tools: m.tools, maxContext: m.maxContext })), defaultModel: p.defaultModel }));
  }

  /**
   * Plugin API 1.24.0 `ai.limits()`: the user's limits for this plugin's AI use, read now (the plugin keeps the number for one ask). `apiRange` is the plugin's
   * `engines.eve-cyno-api`: from 1.26.0 on the answer is the saved number itself; a plugin whose range starts below 1.26.0 gets olderTurns of it (see there).
   */
  limitsFor(pluginId: string, apiRange?: unknown): AiLimits {
    const n = this.o.settings.askTurnsOf(pluginId);
    return { turnsPerAsk: aiNumberApi(apiRange) ? n : olderTurns(n) };
  }

  /** The plugin's default provider: the one its policy names when it names exactly one, else the user's default provider. */
  private defaultFor(pluginId: string): string | null {
    const snap = this.o.settings.get();
    const which = snap.plugins[pluginId]?.providers;
    return which !== undefined && which !== 'default' && which !== 'all' ? which : snap.defaultProvider;
  }

  openCount(pluginId: string): number { return this.open.get(pluginId)?.size ?? 0; }

  /** Whether this plugin has a stream open under `id` (start() refuses a reused id). */
  hasOpen(pluginId: string, id: string): boolean { return this.open.get(pluginId)?.has(id) ?? false; }

  /**
   * Opens a stream; `req` is already validated and the caller has checked `openCount` (a third open stream, or a reused id, throws: it
   * would mix two streams' events). The first event is never delivered before this returns. Nothing else throws.
   */
  start(pluginId: string, req: AiChatRequest, sink: (e: AiEvent) => void, gesture = true, opts: StartOpts = {}): void {
    const mine = this.open.get(pluginId) ?? new Map<string, Stream>();
    if (mine.size >= AI_LIMITS.maxOpenPerPlugin) throw new Error('ai: too many open streams');
    if (mine.has(req.id)) throw new Error('ai: stream id already open');
    const refused = typeof opts.refused === 'string' && /^\w{1,20}$/.test(opts.refused) ? opts.refused : undefined;
    const s: Stream = { ctl: new AbortController(), record: true, gesture, provider: null, mode: opts.mode === 'ask' ? 'ask' : 'chat', ...(refused ? { refused } : {}), ...(opts.onEnd ? { onEnd: opts.onEnd } : {}) };
    if (this.stopped) s.ctl.abort();
    mine.set(req.id, s);
    this.open.set(pluginId, mine);
    void this.run(pluginId, req, sink, s);
  }

  /** Whether this request would run on the claude-cli provider (the caller then needs a user gesture for it: guard 6). A provider the plugin may not use is not that provider. */
  needsGesture(pluginId: string, req: AiChatRequest): boolean {
    const wanted = req.provider ?? this.defaultFor(pluginId);
    return this.allowed(pluginId).some(p => p.id === wanted && p.kind === SERIAL_KIND);
  }

  /** Settings turned a provider off: its open streams end aborted (a claude-cli child dies with them). */
  abortProvider(providerId: string): void {
    for (const mine of this.open.values()) for (const s of mine.values()) if (s.provider === providerId) s.ctl.abort();
  }

  /** False when no stream with that id is open. The stream ends with `end` (aborted) as soon as the upstream request is closed. */
  abort(pluginId: string, id: string): boolean {
    const s = this.open.get(pluginId)?.get(id);
    if (!s) return false;
    s.ctl.abort();
    return true;
  }

  /** Plugin stop and reload. */
  abortAll(pluginId: string): void {
    for (const s of this.open.get(pluginId)?.values() ?? []) s.ctl.abort();
  }

  /** The app quits: every open stream of every plugin is aborted (a claude-cli child dies with it), and a stream started later ends aborted at once. */
  abortEverything(): void {
    this.stopped = true;
    for (const mine of this.open.values()) for (const s of mine.values()) s.ctl.abort();
    try { this.clients(SERIAL_KIND).shutdown?.(); } catch { /* no such client in this build */ } // the graceful stop above needs time the quit does not have: kill the groups now
  }

  /** Uninstall: the open streams are aborted (and write no usage row), then the policy and the usage rows go. */
  forgetPlugin(pluginId: string): void {
    for (const s of this.open.get(pluginId)?.values() ?? []) { s.record = false; s.ctl.abort(); }
    this.o.settings.forgetPlugin(pluginId);
    this.o.usage.forgetPlugin(pluginId);
  }

  /** `why` is the settings page's line for the outcome (types.ts AI_TEST_TEXT); an id that is not a provider is `unreachable` with the code no_provider (Settings checks the id first). */
  async testProvider(id: string): Promise<{ ok: true; models: number; why: 'ok' } | { ok: false; code: AiErrorCode; why: Exclude<AiTestReason, 'ok'> }> {
    const r = await this.listModels(id, true);
    return r.ok ? { ok: true, models: r.models.length, why: 'ok' } : r;
  }

  /** The model list of a saved provider, with its key read for this call. Bounded by the client's own list limits. */
  async listModels(id: string, probe = false): Promise<ModelsResult> {
    const entry = this.o.settings.get().providers.find(p => p.id === id);
    if (!entry) return { ok: false, code: 'no_provider', why: 'unreachable' };
    let key: string | null = null;
    try {
      key = await this.keyFor(entry);
      const client = this.clients(entry.kind), signal = new AbortController().signal;
      if (probe && client.probe) await client.probe(this.wireEntry(entry), signal); // Test connection only; a model list for Fetch list needs no sign-in check
      return { ok: true, models: await client.listModels(this.wireEntry(entry), key, signal) };
    } catch (e) {
      const f = toFailure(e);
      this.log(`ai: detail models ${tok(id)} ${f.code}${f.detail ? ' ' + this.redact(f.detail, key) : ''}`);
      return { ok: false, code: f.code, why: testReason(f, entry) };
    } finally { key = null; }
  }

  // ---- one request ----

  private async run(pluginId: string, req: AiChatRequest, sink: (e: AiEvent) => void, s: Stream): Promise<void> {
    const t: Tally = { closing: null, entry: null, model: null, cap: null, events: 0, sent: false, inChars: 0, outChars: 0, reported: null, blocks: null };
    const ch = new Channel(req.id, sink, AI_LIMITS.coalesceMs, err => { s.ctl.abort(); this.log(`ai: detail sink failed ${codeOf(err)}`); });
    let key: string | null = null;
    const lane: { release: (() => void) | null } = { release: null }; // set once this turn holds the claude-cli lane
    try {
      let outcome: Outcome;
      try {
        await null; // start() returns before the first event
        let model = this.preflight(pluginId, req, t, s);
        if (t.entry?.kind === SERIAL_KIND) {
          if (!(await this.takeLane(s.ctl.signal, done => { lane.release = done; }))) throw new Failure('provider_unreachable', AI_MESSAGES.provider_unreachable, 'aborted in the lane'); // aborted while waiting: the catch below turns it into end aborted
          model = this.preflight(pluginId, req, t, s); // the wait was long: the cap, the provider and the model are looked at again
        }
        key = await this.keyFor(t.entry as ProviderEntry, s.ctl.signal);
        if (s.mode === 'ask' && t.entry?.kind === SERIAL_KIND) t.blocks = new OpeningCounter();
        outcome = s.ctl.signal.aborted ? { reason: 'aborted' } : await this.exchange(t.entry as ProviderEntry, model, key, req, ch, s.ctl.signal, t, s.mode);
      } catch (e) {
        outcome = s.ctl.signal.aborted ? { reason: 'aborted' } : { reason: 'error', failure: toFailure(e) };
      }
      this.finish(pluginId, req.id, s, ch, t, outcome, key);
    } catch (e) {
      this.log(`ai: detail request failed ${codeOf(e)}`); // finish itself failed; the slot below is freed all the same
    } finally {
      key = null;
      ch.close();
      this.release(pluginId, req.id, s);
      try { s.onEnd?.(); } catch { /* the grant store is pure; a throw must not keep the lane */ } // API 1.23.0: the grant's open turn is over
      if (lane.release) { // the lane opens when the client has cleaned up (its child is gone), not when the last event went out
        const open = lane.release;
        void Promise.race([Promise.resolve(t.closing).catch(() => undefined), new Promise<void>(r => setTimeout(r, LANE_CLOSE_MS).unref())]).then(open, open);
      }
    }
  }

  /**
   * Waits for the turns before this one (the promise chain of SERIAL_KIND) and takes the lane; `give` gets the function that opens it for the next turn.
   * False when the stream was aborted while waiting (the lane is passed on at once, no process was started).
   */
  private async takeLane(signal: AbortSignal, give: (release: () => void) => void): Promise<boolean> {
    let open!: () => void;
    const mine = new Promise<void>(r => { open = r; });
    const before = this.lane;
    this.lane = before.then(() => mine);
    const gone = new Promise<'aborted'>(r => signal.addEventListener('abort', () => r('aborted'), { once: true }));
    const r = signal.aborted ? 'aborted' : await Promise.race([before.then(() => 'turn' as const), gone]);
    if (r === 'aborted' || signal.aborted) { open(); return false; }
    give(open);
    return true;
  }

  /** Provider, model and cap, in that order; throws a Failure. The model is the one to use. */
  private preflight(pluginId: string, req: AiChatRequest, t: Tally, s: Stream): AiModelInfo {
    const { settings, usage } = this.o;
    const snap = settings.get();
    const wanted = req.provider ?? this.defaultFor(pluginId); // a requested provider that is not allowed is no_provider, not the default
    const entry = settings.allowedFor(pluginId).find(p => p.id === wanted);
    if (!entry) throw new Failure('no_provider', AI_MESSAGES.no_provider);
    if (entry.kind === SERIAL_KIND && !this.isBuiltIn(pluginId)) { this.log('ai: claude-cli refused, plugin not built in'); throw new Failure('no_provider', AI_MESSAGES.no_provider); } // built-in plugins only (as allowed())
    t.entry = entry;
    s.provider = entry.id;
    if (entry.kind === SERIAL_KIND && !s.gesture) { this.log(s.refused ? `ai: claude-cli refused, grant ${s.refused}` : 'ai: claude-cli refused, no user gesture'); throw new Failure('provider_rejected', NO_GESTURE_TEXT); } // a refusal by code word only, never a token
    const want = req.model ?? entry.defaultModel;
    const model = want === null ? undefined : entry.models.find(m => m.id === want);
    if (!model) throw new Failure('model_unsupported', AI_MESSAGES.model_unsupported);
    t.model = model.id;
    t.cap = snap.plugins[pluginId]?.capTokens ?? null;
    if (t.cap !== null && usage.monthTokens(pluginId) >= t.cap) throw new Failure('cap_reached', AI_MESSAGES.cap_reached);
    return model;
  }

  /** The provider client's events to the channel. Returns how the stream ended; never delivers `error` or `end` itself. */
  private async exchange(entry: ProviderEntry, model: AiModelInfo, key: string | null, req: AiChatRequest, ch: Channel, signal: AbortSignal, t: Tally, mode: StreamMode): Promise<Outcome> {
    const up: UpstreamRequest = {
      model: model.id, system: req.system ?? null, messages: req.messages, tools: model.tools && entry.kind !== SERIAL_KIND ? req.tools ?? [] : [], // claude-cli runs its own tool loop through MCP: the plugin's list is dropped
      maxTokens: Math.min(AI_LIMITS.maxTokens, Math.max(1, Math.floor(req.maxTokens ?? AI_LIMITS.defaultMaxTokens))),
      providerTools: mode !== 'ask', // API 1.23.0: a turn paid by a gesture grant runs Claude Code with no tool and no MCP server (picked fields only: no grant reaches a client)
    };
    t.inChars = requestChars(up);
    const aborted: Outcome = { reason: 'aborted' };
    const gone = new Promise<'aborted'>(resolve => signal.addEventListener('abort', () => resolve('aborted'), { once: true }));
    t.sent = true; // from here the provider may be working on the prompt, even if no event ever comes back
    const it = this.clients(entry.kind).stream(this.wireEntry(entry), key, up, signal, this.limits)[Symbol.asyncIterator]();
    try {
      for (;;) {
        // The abort is raced, not waited for: a client that is slow to notice the signal must not hold the stream open.
        const next = it.next();
        next.catch(() => undefined); // a lost race must not become an unhandled rejection
        const r = await Promise.race([next, gone]);
        if (r === 'aborted' || signal.aborted) return aborted; // an event the client produced before the abort is dropped, not delivered
        if (r.done) return { reason: 'error', failure: new Failure('provider_unreachable', AI_MESSAGES.provider_unreachable, 'stream ended without an end event') };
        const e = r.value;
        t.events++;
        switch (e.type) {
          case 'text':
            t.outChars += e.delta.length; ch.text(e.delta);
            // An ask turn on Claude Code counts the call openings of the reply, `<tool_call>` and the native `<invoke name="...">` (the grammar AI Chat parses
            // with, calltags.gen.ts; a tag split across two deltas counts once); it reads nothing else of the reply and logs a count, never the text
            t.blocks?.push(e.delta);
            break;
          case 'tool_call':
            t.outChars += JSON.stringify(e.arguments ?? {}).length;
            ch.event({ id: req.id, type: 'tool_call', callId: e.callId, name: e.name, arguments: e.arguments });
            break;
          case 'tool': // plugin API 1.26.0: a tool the provider ran itself (claude-cli), a fixed shape with its name only; a name outside TOOL_EVENT_NAME is dropped. The text before it goes out first (Channel.event flushes)
            if (typeof e.name !== 'string' || !TOOL_EVENT_NAME.test(e.name)) break;
            t.outChars += e.name.length;
            ch.event({ id: req.id, type: 'tool', name: e.name });
            break;
          case 'usage':
            t.reported = { input: e.inputTokens, output: e.outputTokens };
            ch.event({ id: req.id, type: 'usage', inputTokens: e.inputTokens, outputTokens: e.outputTokens });
            break;
          case 'end': return { reason: e.reason };
        }
      }
    } catch (e) {
      return signal.aborted ? aborted : { reason: 'error', failure: toFailure(e) };
    } finally {
      try { t.closing = Promise.resolve(it.return?.()).catch(() => undefined); } catch { /* a client without return() */ }
    }
  }

  /** The last text, the error, the usage row and the 80 % check, the `end` event, the log. The slot is free before `end` goes out. */
  private finish(pluginId: string, id: string, s: Stream, ch: Channel, t: Tally, o: Outcome, key: string | null): void {
    if (o.reason === 'aborted') ch.drop(); else ch.flush();
    if (o.failure) ch.event({ id, type: 'error', code: o.failure.code, message: o.failure.message });
    const used = this.record(pluginId, s, t, o);
    this.release(pluginId, id, s);
    ch.event({ id, type: 'end', reason: o.reason });
    ch.close();
    this.log(`ai: plugin=${tok(pluginId)} provider=${tok(t.entry?.id)} model=${tok(t.model)} in=${used.input} out=${used.output} end=${o.reason}${o.failure ? ' code=' + o.failure.code : ''}${t.blocks !== null ? ' blocks=' + t.blocks.count : ''}`);
    if (o.failure?.detail) this.log(`ai: detail ${this.redact(o.failure.detail, key)}`);
  }

  /** The tokens of the request: the provider's own count, or an estimate marked as such. Nothing is recorded when the request never went upstream, or failed before the first event (the provider did no work); an abort after it went upstream counts. */
  private record(pluginId: string, s: Stream, t: Tally, o: Outcome): { input: number; output: number } {
    if (!t.entry || t.model === null || (t.events === 0 && !(o.reason === 'aborted' && t.sent))) return { input: 0, output: 0 };
    const tokens = t.reported ?? { input: estimate(t.inChars), output: estimate(t.outChars) };
    if (!s.record) return tokens; // the plugin was uninstalled meanwhile: no row for it
    try {
      const cost = costUsd(priceFor(t.entry.kind, t.model, this.o.settings.get().prices), tokens.input, tokens.output);
      // A claude-cli count is always an estimate for the usage row (Claude Code's own numbers are not the provider's billing count), reported or not.
      this.o.usage.record(pluginId, t.entry.id, t.model, { input: tokens.input, output: tokens.output, estimated: t.reported === null || t.entry.kind === SERIAL_KIND, cli: t.entry.kind === SERIAL_KIND }, cost);
      if (t.cap !== null && this.o.usage.takeWarning(pluginId, t.cap)) this.o.notify(pluginId);
    } catch (e) { this.log(`ai: detail usage failed ${codeOf(e)}`); }
    return tokens;
  }

  private release(pluginId: string, id: string, s: Stream): void {
    const mine = this.open.get(pluginId);
    if (mine?.get(id) !== s) return;
    mine.delete(id);
    if (mine.size === 0) this.open.delete(pluginId);
  }

  // ---- keys ----

  /**
   * The key of a provider entry, read from the vault now; null when the entry has none. The save-time rule is checked again here (the
   * entry may come from a hand-edited file or setHasKey): a key never goes over `http:` to a host that is not local, and then the vault is
   * not even asked. Every failure is a Failure with code no_provider.
   */
  private async keyFor(entry: ProviderEntry, signal?: AbortSignal): Promise<string | null> {
    if (!entry.hasKey) return null;
    if (!(await this.keySafe(entry, signal))) throw new Failure('no_provider', MSG.insecure, 'keyed provider over http to a non-local host', undefined, 'insecure');
    let key: string | null;
    try { key = await this.o.secrets.get('ai', entry.id); } catch (e) {
      const code = codeOf(e);
      throw code === 'keychain_unavailable' ? new Failure('no_provider', MSG.locked, undefined, undefined, 'locked') : new Failure('no_provider', MSG.unreadable, `key read failed ${code}`, undefined, 'unreadable');
    }
    if (!key) throw new Failure('no_provider', MSG.noKey, undefined, undefined, 'no_key');
    return key;
  }

  /** A lookup that hangs or is aborted is not "local": the key is not read (fail closed). */
  private async keySafe(entry: ProviderEntry, signal?: AbortSignal): Promise<boolean> {
    let u: URL;
    try { u = new URL(entry.baseUrl); } catch { return false; }
    if (u.protocol === 'https:') return true;
    if (u.protocol !== 'http:') return false;
    const h = await resolveWithin(this.o.resolve ?? resolveHost, u.hostname, undefined, signal);
    return h !== null && h.ok && h.local;
  }

  /** The entry as the client sees it: a keyed `http:` entry is never `trusted`, so the client's own address check (on the address it connects to) also holds. */
  private wireEntry(entry: ProviderEntry): ProviderEntry {
    return entry.hasKey && /^http:/i.test(entry.baseUrl) ? { ...entry, trusted: false } : entry;
  }

  private redact(text: string, key: string | null): string {
    return oneLine(redactSecrets(text, key !== null && key.length >= MIN_EXACT_KEY ? [key] : []));
  }

  private log(line: string): void {
    try { this.o.log(line); } catch { /* a logger must not stop a request */ }
  }
}
