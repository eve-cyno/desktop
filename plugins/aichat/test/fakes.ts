// Fakes of the two host namespaces the logic talks to. They behave like the host: `chat` resolves true at once, events arrive later and one by one
// (never inside the call), a reused id rejects bad_params, a third open stream rejects rate_limited, `abort` ends the stream with `end` (aborted).
import type { AiChatRequest, AiLimits, AiEvent, AiNamespace, AiProviderInfo, DataApiNamespace, DataApiResult, DataApiTool, DatasetResult, ServiceCallContext } from '@eve-cyno/plugin-api';
import { HOST_LIMITS, requestBytes, textBytes } from '../src/logic/trim.js';
import { SELECTION_STEP } from '../src/logic/askrun.js';

/** The bytes the host charges for a request (hostapi/aimethods.ts pickChat): provider, model, system, every message, every tool. The gesture is not charged. */
export const hostBytes = (req: AiChatRequest): number => textBytes(req.provider ?? '') + textBytes(req.model ?? '') + textBytes(req.system ?? '') + requestBytes(req.messages)
  + (req.tools ?? []).reduce((n, t) => n + textBytes(t.name) + textBytes(t.description) + textBytes(JSON.stringify(t.inputSchema)), 0);
/** True when the host would refuse the request as too large (bad_params): over 200 messages or 512 KiB of text. */
export const overHostLimits = (req: AiChatRequest): boolean => req.messages.length > HOST_LIMITS.messages || hostBytes(req) > HOST_LIMITS.bytes;

/** An event as a script writes it: the fake adds the `id` of the request. */
export type Scripted = AiEvent extends infer E ? (E extends unknown ? Omit<E, 'id'> : never) : never;

export const text = (delta: string): Scripted => ({ type: 'text', delta });
export const end = (reason: 'stop' | 'tool_use' | 'max_tokens' | 'aborted' | 'error'): Scripted => ({ type: 'end', reason });
export const toolCall = (callId: string, name: string, args: Record<string, unknown> | null = {}): Scripted => ({ type: 'tool_call', callId, name, arguments: args });

export const rejection = (code: string, message = 'refused'): Error => Object.assign(new Error(message), { code });

const tick = () => new Promise<void>((r) => setImmediate(r));

export type Rounds = Scripted[][] | ((req: AiChatRequest, n: number) => Scripted[] | Error);

export const ANTHROPIC: AiProviderInfo = {
  id: 'anthropic', name: 'Anthropic', isDefault: true, defaultModel: 'sonnet',
  models: [{ id: 'sonnet', tools: true, maxContext: 200_000 }, { id: 'opus', tools: true, maxContext: null }],
};
export const OLLAMA: AiProviderInfo = { id: 'ollama', name: 'Local Ollama', isDefault: false, defaultModel: 'llama3.2', models: [{ id: 'llama3.2', tools: false, maxContext: 32_000 }] };

/** The host's Claude Code provider (id `claude-cli`): its models say tools true because Claude Code runs the EVE tools itself through MCP. */
export const CLAUDE_CLI: AiProviderInfo = { id: 'claude-cli', name: 'Claude Code (your own install)', isDefault: false, defaultModel: 'sonnet', models: [{ id: 'sonnet', tools: true, maxContext: 200_000 }] };

export class FakeAi implements AiNamespace {
  /** What `providers()` answers (an Error is thrown), and how many times it was asked. */
  providerList: AiProviderInfo[] | Error = [ANTHROPIC];
  providerCalls = 0;
  async providers(): Promise<AiProviderInfo[]> { this.providerCalls++; if (this.providerList instanceof Error) throw this.providerList; return structuredClone(this.providerList); }
  /** What `limits()` answers (an Error is thrown), and how many times it was asked. Settable per test; it can change during an ask. */
  // any whole number 1 to 30 (plugin API 1.26.0 types it as a number).
  turnsPerAsk: number | Error = 12;
  limitCalls = 0;
  async limits(): Promise<AiLimits> { this.limitCalls++; if (this.turnsPerAsk instanceof Error) throw this.turnsPerAsk; return { turnsPerAsk: this.turnsPerAsk }; }
  /**
   * The host's gesture grants (gesture.ts): the turns a test says each grant was minted with (the setting at the user's act). A request whose grant has used them
   * all plays the host's refusal (an `error` provider_rejected, then `end` error) and `refusals` records `spent`. A grant not listed here is not counted.
   */
  readonly grantTurns = new Map<string, number>();
  readonly refusals: string[] = [];
  private grantUsed = new Map<string, number>();
  readonly requests: AiChatRequest[] = [];
  readonly aborts: string[] = [];
  /** What `abort` does after it closes the stream: `end` (the host), `late` (one more text first), `silent` (nothing, a host that lost the stream). */
  afterAbort: 'end' | 'late' | 'silent' = 'end';
  /** True: a request over the host's limits (200 messages, 512 KiB) is refused with bad_params, as the host refuses it (it is still recorded). */
  hostLimits = false;
  private handlers: ((e: AiEvent) => void)[] = [];
  private open = new Set<string>();
  /** `rounds[n]` plays for the n-th chat call; a function gets the request and the call number. A script without `end` leaves the stream open. */
  constructor(private rounds: Rounds) {}

  onEvent(handler: (e: AiEvent) => void): void { this.handlers.push(handler); }

  /** Delivers a raw event to the page, whatever its id. */
  emit(e: AiEvent): void { for (const h of this.handlers) h(e); }

  async chat(req: AiChatRequest): Promise<true> {
    const n = this.requests.length;
    this.requests.push(JSON.parse(JSON.stringify(req)) as AiChatRequest); // the host copies the request; a later push on the caller's array must not show here
    // Anthropic refuses tool_use / tool_result blocks in the history when the request defines no tools (not so under Claude Code's text protocol).
    if (req.provider !== 'claude-cli' && (req.tools === undefined || req.tools.length === 0) && req.messages.some((m) => m.role === 'tool' || (m.role === 'assistant' && (m.toolCalls?.length ?? 0) > 0))) throw rejection('bad_params');
    if (this.open.has(req.id)) throw rejection('bad_params');
    if (this.hostLimits && overHostLimits(req)) throw rejection('bad_params');
    if (this.open.size >= 2) throw rejection('rate_limited');
    const turns = typeof req.gesture === 'string' ? this.grantTurns.get(req.gesture) : undefined;
    if (turns !== undefined) {
      const used = this.grantUsed.get(req.gesture!) ?? 0;
      if (used >= turns) {
        this.refusals.push('spent');
        this.open.add(req.id);
        void this.play(req.id, [{ type: 'error', code: 'provider_rejected', message: 'Claude Code answers only when you act in the plugin, for example with the Send button. Press Send again.' }, end('error')]);
        return true;
      }
      this.grantUsed.set(req.gesture!, used + 1);
    }
    const script = typeof this.rounds === 'function' ? this.rounds(req, n) : this.rounds[n];
    if (script instanceof Error) throw script;
    if (script === undefined) throw new Error(`no script for chat call ${n}`);
    this.open.add(req.id);
    void this.play(req.id, script);
    return true;
  }

  private async play(id: string, script: Scripted[]): Promise<void> {
    for (const s of script) {
      await tick();
      if (!this.open.has(id)) return;
      if (s.type === 'end') this.open.delete(id);
      this.emit({ ...s, id } as AiEvent);
    }
  }

  async abort(p: { id: string }): Promise<boolean> {
    this.aborts.push(p.id);
    if (!this.open.has(p.id)) return false;
    this.open.delete(p.id);
    if (this.afterAbort === 'silent') return true;
    void tick().then(() => {
      if (this.afterAbort === 'late') this.emit({ id: p.id, type: 'text', delta: 'late' });
      this.emit({ id: p.id, type: 'end', reason: 'aborted' });
    });
    return true;
  }
}

export const okResult = (tool: string, extra: Partial<Extract<DataApiResult, { ok: true }>> = {}): DataApiResult => ({
  ok: true, tool, text: `result of ${tool}`, data: { n: 1 }, attribution: [{ name: 'Fuzzwork', url: 'https://www.fuzzwork.co.uk', license: 'CC0' }], ...extra,
});

export class FakeData implements DataApiNamespace {
  readonly calls: { tool: string; arguments: Record<string, unknown> }[] = [];
  /** The answer to one call; it may throw (the host rejects with rate_limited, bad_params or a permission error). */
  constructor(private answer: (tool: string, args: Record<string, unknown>, n: number) => DataApiResult | Promise<DataApiResult> = (t) => okResult(t)) {}
  /** What `tools()` answers (an Error is thrown). */
  toolList: DataApiTool[] | Error = [{ name: 'market_price', description: 'Price', inputSchema: { type: 'object' } }, { name: 'system_info', description: 'System', inputSchema: { type: 'object' } }];
  keyed = false;
  async tools() { if (this.toolList instanceof Error) throw this.toolList; return this.toolList; }
  async status() { return { keyed: this.keyed }; }
  /** 1.25.0: the AI Chat plugin does not read datasets. */
  async dataset(): Promise<DatasetResult> { return { ok: false, reason: 'unavailable', message: 'not used by this plugin' }; }
  async call(p: { tool: string; arguments: Record<string, unknown> }): Promise<DataApiResult> {
    this.calls.push(p);
    return this.answer(p.tool, p.arguments, this.calls.length - 1);
  }
}

/** The services namespace: records the handlers a provider registers and every call a consumer makes. `invoke` plays the host: a call from a consumer to a handler. */
export class FakeServices {
  readonly calls: { interface: string; method: string; params?: unknown }[] = [];
  readonly handlers = new Map<string, (params: unknown, consumer: string, ctx: ServiceCallContext) => unknown | Promise<unknown>>();
  async call(p: { interface: string; method: string; params?: unknown }): Promise<unknown> { this.calls.push(p); return {}; }
  handle(iface: string, method: string, handler: (params: unknown, consumer: string, ctx: ServiceCallContext) => unknown | Promise<unknown>): void { this.handlers.set(`${iface}.${method}`, handler); }
  invoke(method: string, params: unknown, consumer = 'dev.evecyno.fitmanager', ctx: Omit<ServiceCallContext, 'canSendOut' | 'egress'> & Partial<ServiceCallContext> = { characterIds: [], builtIn: true, firstParty: false }): Promise<unknown> {
    const h = this.handlers.get(`evecyno.aichat.${method}`);
    if (h === undefined) return Promise.reject(Object.assign(new Error('no handler'), { code: 'not_found' }));
    // 1.33.0 fields: these tests do not read them, so the consumer is one that cannot send data out.
    return Promise.resolve().then(() => h(params, consumer, { canSendOut: false, egress: [], ...ctx }));
  }
}

/** A valid pack of the Fit manager, small: one library tool and one character tool. */
export const fitPack = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  packVersion: 1, interface: 'evecyno.fit', provider: 'dev.evecyno.fitmanager', domainNote: 'These tools compute fits with the game engine.',
  tools: [
    { name: 'fit_list', description: 'List fits of the library.', privacy: 'library', inputSchema: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer' } } } },
    { name: 'character_skill_gaps', description: 'Missing skills of one fit.', privacy: 'character', inputSchema: { type: 'object', properties: { characterRef: { type: 'string' }, fitRef: { type: 'string' } } } },
  ],
  templates: [], ...extra,
});

/** The selection ref of a 2,000-fit ask. */
export const SELECTION = 's_0123456789abcdef';
/** The Fit manager's page budget (tools-read.ts LIST_BUDGET): a page of a selection is cut where the next row would pass 12,000 characters. */
export const FIT_LIST_BUDGET = 12_000;
/**
 * A page of a selection as the Fit manager answers `fit_evaluate_many` with `selectionRef` (tools-read.ts manyBySelection): up to 50 rows from `offset`, each under an
 * `f_` ref, cut by the same 12,000-character budget, the same way: `nextOffset` is the first row left out (absent on the last page) and a cut page is `truncated`.
 * An offset at or past the total is an empty page. Names are 16 characters: 44 rows a page, as the real one with 40-character names (selectionCap counts 44).
 * `wide`: every name is 60 three-byte characters (the Fit manager cuts a name at 60), the most bytes a page can hold: 37 rows, about 16 KB. Another ref is a gone selection.
 */
export function selectionPage(args: Record<string, unknown>, o: { cls?: string; wide?: boolean; total?: number } = {}): unknown {
  if (args.selectionRef !== SELECTION) return { status: 'not_found', class: 'public', notes: 'That selection is gone. Ask again from the Fit window.' };
  const total = o.total ?? 2000;
  const offset = typeof args.offset === 'number' ? args.offset : 0;
  const name = o.wide === true ? '€'.repeat(60) : 'x'.repeat(16);
  const rows: unknown[] = []; let size = 40; let cut = false;
  for (let i = offset; i < Math.min(offset + 50, total); i++) {
    const row = {
      ref: `f_${i.toString(16).padStart(16, '0')}`, name: { untrusted: true, value: name }, hull: 'Rifter', shipClass: 'Frigate', fits: true,
      dps: { applied: 987.6, total: 1234.5 }, ehp: 54321, speed: 3500, sig: 35, lockRange: 45000, capStable: false, capSeconds: 120, warnings: 0,
    };
    const n = JSON.stringify(row).length + 1;
    if (size + n > FIT_LIST_BUDGET && rows.length > 0) { cut = true; break; }
    rows.push(row); size += n;
  }
  const next = offset + rows.length;
  return { status: 'ok', class: o.cls ?? 'character', data: { pilot: { untrusted: true, value: 'P' }, rows, total, ...(next < total ? { nextOffset: next } : {}) }, ...(cut ? { truncated: true } : {}) };
}

/**
 * A model that reads a selection the way the ask prompt says (askrun.ts selectionLine), from the pages the fake Fit answered: each reply puts up to 4 calls, the first at
 * the first fit not read yet, the others SELECTION_STEP apart, or as far apart as the fewest fits a page held (nextOffset minus offset) when that is fewer.
 */
export class SelectionReader {
  readonly pages: { offset: number; rows: number; next?: number }[] = [];
  total: number | null = null;
  /** The fake Fit's answer to a page (selectionPage), recorded. */
  page(args: Record<string, unknown>, o: Parameters<typeof selectionPage>[1] = {}): unknown {
    const r = selectionPage(args, o) as { status: string; data?: { rows: unknown[]; total: number; nextOffset?: number } };
    if (r.status === 'ok' && r.data !== undefined) {
      this.pages.push({ offset: typeof args.offset === 'number' ? args.offset : 0, rows: r.data.rows.length, ...(r.data.nextOffset === undefined ? {} : { next: r.data.nextOffset }) });
      this.total = r.data.total;
    }
    return r;
  }
  private read(): boolean[] {
    const seen = Array.from({ length: this.total ?? 0 }, () => false);
    for (const p of this.pages) for (let i = p.offset; i < p.offset + p.rows; i++) seen[i] = true;
    return seen;
  }
  /** The fits read so far, each once. */
  checked(): number { return this.read().filter(Boolean).length; }
  /** The first fit not read yet: 0 before any page, the total when every fit is read. */
  firstUnread(): number { const i = this.read().indexOf(false); return this.total === null ? 0 : i === -1 ? this.total : i; }
  /** The distance between the calls of one reply. */
  step(): number { return Math.min(SELECTION_STEP, ...this.pages.flatMap((p) => (p.next === undefined ? [] : [p.next - p.offset]))); }
  /** The offsets of the next reply's calls (none when every fit is read). */
  next(calls = 4): number[] {
    const from = this.firstUnread(), step = this.step(), total = this.total ?? Infinity;
    return Array.from({ length: calls }, (_, k) => from + k * step).filter((x) => x < total);
  }
}

/** The Fit side as AI Chat sees it (evecyno.fit): what the capability check says, the pack, and the answer to every tool call. */
export class FakeFit {
  listed = true;
  pack: unknown | Error = fitPack();
  packCalls = 0;
  availableCalls = 0;
  readonly calls: { tool: string; args: Record<string, unknown> }[] = [];
  contextCalls: Record<string, unknown>[] = [];
  /** What `contextGet` answers (an Error is thrown); a promise lets a test hold it. */
  context: unknown | Error | Promise<unknown> = { status: 'ok', text: 'Library overview: 3 fits.', data: {} };
  async contextGet(params: Record<string, unknown>): Promise<unknown> { this.contextCalls.push(params); const c = await this.context; if (c instanceof Error) throw c; return c; }
  answer: (tool: string, args: Record<string, unknown>, n: number) => unknown = () => ({ status: 'ok', class: 'library', data: { rows: [] } });
  /** What `sharedCharacters` answers (an Error is thrown). Default: one character is shared. */
  shared: unknown | Error = { characters: [{ ref: 'r1', label: 'L1' }] };
  sharedCalls = 0;
  async sharedCharacters(): Promise<unknown> { this.sharedCalls++; if (this.shared instanceof Error) throw this.shared; return this.shared; }
  async available(): Promise<boolean> { this.availableCalls++; return this.listed; }
  async packGet(): Promise<unknown> { this.packCalls++; if (this.pack instanceof Error) throw this.pack; return structuredClone(this.pack); }
  async toolsCall(tool: string, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ tool, args });
    const r = this.answer(tool, args, this.calls.length - 1);
    if (r instanceof Error) throw r;
    return r;
  }
}

/** A valid pack of Industry, small (library tools, `industry_` names). */
export const industryPack = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  packVersion: 1, interface: 'evecyno.industry', provider: 'dev.evecyno.industry', domainNote: 'Industry plans manufacturing.',
  tools: [
    { name: 'industry_plan_summary', description: 'Summary of one project.', privacy: 'library', inputSchema: { type: 'object', additionalProperties: false, properties: { projectRef: { type: 'string' } } } },
    { name: 'industry_explain_job', description: 'Per-run factors of one step.', privacy: 'library', inputSchema: { type: 'object', properties: { stepRef: { type: 'string' } } } },
  ],
  templates: [], ...extra,
});

/** The Industry side as AI Chat sees it (evecyno.industry): what the capability check says, the pack, and the answer to every tool call. */
export class FakeIndustry {
  listed = true;
  pack: unknown | Error = industryPack();
  packCalls = 0;
  availableCalls = 0;
  readonly calls: { tool: string; args: Record<string, unknown> }[] = [];
  answer: (tool: string, args: Record<string, unknown>, n: number) => unknown = () => ({ status: 'ok', class: 'library', data: { ref: 'p_0123456789abcdef', name: 'Plan' } });
  async available(): Promise<boolean> { this.availableCalls++; return this.listed; }
  async packGet(): Promise<unknown> { this.packCalls++; if (this.pack instanceof Error) throw this.pack; return structuredClone(this.pack); }
  async toolsCall(tool: string, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ tool, args });
    const r = this.answer(tool, args, this.calls.length - 1);
    if (r instanceof Error) throw r;
    return r;
  }
}
