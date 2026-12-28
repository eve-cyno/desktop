// The ask service AI Chat provides (`evecyno.aichat` 1.0.0). Only the Fit manager asks: the host attests the consumer, and the gate here
// refuses every other consumer. `askInfo` answers from the providers the app already reads and makes no model call. `askStart` answers `started` at once and the ask runs in
// the background through the tool loop with the Fit manager's tools and the two hub tools only: no data API tool is ever offered in an ask, `contextGet` is never called.
// Asks are page memory. They never touch the chat window's conversation, its history or its saves, and nothing of an ask (text, refs, answer) is stored or logged.
// Claude Code (`claude-cli`): a Claude Code turn needs the user's act. The Fit manager makes `askStart` and `askReply` in the task of a real press, and
// the host hands AI Chat a gesture grant with that one call (`ctx.gesture`, API 1.23.0). The ask keeps it in page memory and spends it, one unit per turn, as
// `AiChatRequest.gesture`; the reply's grant replaces the start's (it pays for the turns the setting gave at the reply, so the answering last round comes within
// them); cancel and the end of the ask drop it. Without a grant `askStart` answers `needs_gesture` (Fit shows
// that), and a turn is never opened without one: such a turn would run Claude Code with its own MCP tools. A turn that spends a grant runs Claude Code with no tool
// at all (the host's ask mode), so the ask's tools travel as prompt text and the calls come back as text blocks (textproto.ts); the same tools, the same
// share gate on the Fit side, the same bookkeeping of character results. The grant never reaches a push, askStatus, a log, IndexedDB or a prompt. Other providers ignore it.
// Pushes to the Fit manager (`askUpdate`) are best effort: one that fails never stops the run. AI Chat's start calls nothing on `evecyno.fit`. Nothing here logs.
import type { AiMessage, AiModelInfo, AiProviderInfo, ServiceCallContext, ServicesNamespace } from '@eve-cyno/plugin-api';
import type { AiStreams } from '../logic/stream.js';
import { ASK_ROUNDS_DEFAULT, runConversation } from '../logic/toolloop.js';
import type { FitCaller, Turn } from '../logic/toolloop.js';
import { ASK_COMPACT } from '../logic/compact.js';
import { textBytes, trimToContext } from '../logic/trim.js';
import { cleanLine, cleanMessage } from '../logic/sanitize.js';
import { ALREADY_ASKED, ANSWER_MAX, FALLBACK_NOTE, HUB_NAMES, HUB_TOOLS, askSystemPrompt, askUserMessage, checkPropose, checkQuestion, finalAnswer, parseAskStart, selectionLastNote, selectionOf, selectionTotal, stepFor } from '../logic/askrun.js';
import type { AskParams, AskState } from '../logic/askrun.js';
import { FIT_IFACE, FitTools } from './fittools.js';
import type { FitPort } from './fittools.js';

export const ASK_IFACE = 'evecyno.aichat';
export const ASK_METHODS = ['askInfo', 'askStart', 'askReply', 'askCancel', 'askStatus'] as const;
/** The one consumer of the ask service. */
export const FIT_ID = 'dev.evecyno.fitmanager';
/**
 * The host provider whose turns need the user's act (Claude Code, guard 6). An ask runs on it only with the gesture grant the host hands over with the Fit manager's
 * `askStart` (and, after a question, `askReply`), and under the text tool protocol. `askInfo` says `needsGesture: true` for it: "the ask must come with the click's grant".
 */
const GESTURE_PROVIDER = 'claude-cli';
/** The turns a Claude Code reply counts when ai.limits() fails at the reply: the smallest grant, since the host minted the grant with the real setting. */
const REPLY_FALLBACK = 1;
/** A grant as the host mints it (the preload passes no other shape; checked again here). */
const GRANT_RE = /^ug_[0-9a-f]{32}$/;
const grantOf = (ctx: ServiceCallContext): string | undefined => (typeof ctx.gesture === 'string' && GRANT_RE.test(ctx.gesture) ? ctx.gesture : undefined);

/** The part of the app the service reads. */
export interface AskHost {
  ready: boolean;
  providers: AiProviderInfo[];
  provider(): AiProviderInfo | null;
  model(): AiModelInfo | null;
  refreshProviders(): Promise<void>;
  /** The replies of one ask (a whole number 1 to 30), read from ai.limits(); `fallback` (12 by default) when that fails. */
  askRounds(fallback?: number): Promise<number>;
  /** The page's one stream router: an ask opens its streams here beside the chat's. */
  aiStreams: AiStreams;
}
export type AskInfo = { ready: boolean; reason?: 'no_provider' | 'off'; needsGesture: boolean };

const refuse = (code: string, message: string): Error => Object.assign(new Error(message), { code });

/** What a request keeps free for the answer (as the chat window does). */
const RESERVE = 4096;
/** How long a clarifying question waits for the user before the run goes on without an answer (nobody can tell AI Chat that the Fit window is gone). */
export const QUESTION_WAIT_MS = 10 * 60_000;
/** Finished asks kept for askStatus. */
const KEEP_FINISHED = 8;
// Reasons the Fit window shows in its failure line ("AI Chat could not finish: {reason}"): each reason ends with its own period, the frame has none. Anything else is mapped to FAILED_REASON.
const FIT_GONE = 'Fit manager tools are not available now.';
const FAILED_REASON = 'The request failed.';
const TOO_MANY_STEPS = 'Stopped after too many steps.';
const STOPPED_REASON = 'The request was stopped.';

export interface AskOptions {
  /** The Fit manager's tools (null: none). Production passes `servicesFitPort`. */
  fit?: FitPort | null;
  questionMs?: number;
  /** Pause between the tries of a push the Fit manager answers with unknown_ask (it may not have registered the ask yet). */
  retryMs?: number;
  now?: () => number;
  newId?: () => string;
}

/** An ask as the page holds it: while it runs it has its text and controller; when it is over only what askStatus tells. */
interface Ask {
  id: string;
  state: AskState;
  step?: string;
  question?: string;
  answer?: string;
  reason?: string;
  jobId?: string;
  p: AskParams | null;
  ctl: AbortController;
  cancelled: boolean;
  /** `ask_user` was used. */
  asked: boolean;
  waiting: ((text: string) => void) | null;
  /** A character-class result was seen in this ask; only ever set while the ask is not aborted. */
  charSeen: boolean;
  /** The Fit manager's session ref tokens in the calls that returned character data (at most 64, the first seen, plus up to 8 selection refs; `addCharRef`). A BONUS only: Fit records the pilots of every character-class call itself (a typed name leaves no token and a later token is dropped here), so this list never decides who a row is tied to. Tokens only: AI Chat holds no id or name. */
  charRefs: Set<string>;
  /** Pushes to the Fit manager, in order. */
  chain: Promise<unknown>;
  /** The ask runs on Claude Code: text tool protocol, and every turn spends `grant`. */
  cli: boolean;
  /** Claude Code only: the gesture grant of the user's latest act (askStart, then askReply). Page memory only: never pushed, stored, logged or put into a prompt. Dropped by cancel and at the end. */
  grant?: string;
  /** The ask's replies, read once from `ai.limits()` when the run starts (12 when that fails) and frozen for the ask's life: the prompt and the selection line count with it. */
  rounds: number;
  /** Claude Code only: the round the loop is in, and the last round the newest grant pays for (unset until a reply's grant; the loop caps it at `rounds`). */
  round: number;
  lastRound?: number;
  /** Claude Code only: the setting read again when a reply brought a grant (the host minted that grant with it); askUser takes it before the next round. */
  replyTurns?: Promise<number>;
  /** A selection ask: the selection's size from the latest page the Fit manager answered, for the last-round note; null before the first. */
  total: number | null;
}

type HubResult = { status: string; class: 'public'; data: unknown; notes?: string };
const hubInvalid = (notes: string): HubResult => ({ status: 'invalid_args', class: 'public', data: null, notes });
const idOf = (raw: unknown): string | null => {
  const id = raw !== null && typeof raw === 'object' ? (raw as { askId?: unknown }).askId : undefined;
  return typeof id === 'string' && id.length > 0 && id.length <= 64 ? id : null;
};
const MAX_CHAR_REFS = 64;
/** Selection refs (`s_`) kept ahead of the others: the Fit page holds at most 8 selections. */
const MAX_SELECTION_REFS = 8;
/**
 * Adds a session ref of a character-class call to the ask's list: the first 64 seen, except that a selection ref is kept even past them (at most 8), since Fit maps it to
 * every owner of the selection; `characterRefsOf` puts the selection refs first and sends 64 at most.
 */
function addCharRef(ask: Ask, r: string): void {
  if (ask.charRefs.has(r)) return;
  if (r.startsWith('s_')) { if ([...ask.charRefs].filter((x) => x.startsWith('s_')).length < MAX_SELECTION_REFS) ask.charRefs.add(r); return; }
  if (ask.charRefs.size < MAX_CHAR_REFS) ask.charRefs.add(r);
}
const characterRefsOf = (ask: Ask): string[] => {
  const all = [...ask.charRefs];
  return [...all.filter((x) => x.startsWith('s_')), ...all.filter((x) => !x.startsWith('s_'))].slice(0, MAX_CHAR_REFS);
};
const randomId = (): string => `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export class AskService {
  private services: ServicesNamespace | undefined;
  private fit: FitTools;
  private asks = new Map<string, Ask>();
  private active: Ask | null = null;
  private questionMs: number;
  private retryMs: number;
  private newId: () => string;

  constructor(private app: AskHost, o: AskOptions = {}) {
    this.fit = new FitTools(o.fit ?? null, o.now ?? Date.now);
    this.questionMs = o.questionMs ?? QUESTION_WAIT_MS;
    this.retryMs = o.retryMs ?? 200;
    this.newId = o.newId ?? randomId;
  }

  /** Registers the handlers; with no services namespace (not granted) nothing is registered. Call it at boot: a call waits only 2 s for its handler. */
  register(services: ServicesNamespace | undefined): void {
    if (services === undefined) return;
    this.services = services;
    const h = (name: (typeof ASK_METHODS)[number], fn: (params: unknown, ctx: ServiceCallContext) => unknown | Promise<unknown>): void => {
      services.handle(ASK_IFACE, name, (params, consumer, ctx) => { this.gate(consumer, ctx); return fn(params, ctx); });
    };
    h('askInfo', () => this.info());
    h('askStart', (params, ctx) => this.start(params, ctx));
    h('askReply', (params, ctx) => this.reply(params, ctx));
    h('askCancel', (params) => this.cancel(params));
    h('askStatus', (params) => this.status(params));
  }

  /** Built-in consumers only, and of those only the Fit manager. */
  private gate(consumer: string, ctx: ServiceCallContext): void {
    if (ctx.builtIn !== true || consumer !== FIT_ID) throw refuse('unavailable', 'unavailable');
  }

  /** providers() is a local call (no model, no network); the page reads it again on every ask call. The data API tools are never awaited here. */
  private settled(): Promise<void> { return this.app.refreshProviders(); }

  async info(): Promise<AskInfo> {
    await this.settled();
    const p = this.app.provider();
    const m = this.app.model();
    if (p === null || m === null) return { ready: false, reason: 'no_provider', needsGesture: false };
    // The default model has no tool support and the provider does not run the tools itself, so the Fit manager has no use for AI Chat.
    if (!m.tools) return { ready: false, reason: 'off', needsGesture: false };
    return { ready: true, needsGesture: p.id === GESTURE_PROVIDER };
  }

  /** True when a character-class result was seen in the ask (null: no such ask). */
  characterSeenOf(askId: string): boolean | null { return this.asks.get(askId)?.charSeen ?? null; }

  // ---- the five methods -----------------------------------------------------------------------------------------------------------------------------------
  private async start(raw: unknown, ctx: ServiceCallContext): Promise<{ status: string; askId?: string; reason?: string }> {
    const grant = grantOf(ctx); // read before the first await: nothing else holds it
    await this.settled();
    const provider = this.app.provider(), model = this.app.model();
    if (provider === null || model === null) return { status: 'no_provider' };
    if (!model.tools) return { status: 'no_provider', reason: 'off' };
    // A Claude Code turn needs the user's act. The Fit manager's call brings it as a grant; a call without one (the press was too old) runs nothing.
    const cli = provider.id === GESTURE_PROVIDER;
    if (cli && grant === undefined) return { status: 'needs_gesture' };
    const parsed = parseAskStart(raw);
    if (!parsed.ok) return { status: 'invalid', reason: parsed.reason };
    if (this.active !== null) return { status: 'busy' };
    // Another provider needs no act: a grant that came along is not kept.
    const ask: Ask = { id: this.newId(), state: 'running', p: parsed.p, ctl: new AbortController(), cancelled: false, asked: false, waiting: null, charSeen: false, charRefs: new Set(), chain: Promise.resolve(), cli, rounds: ASK_ROUNDS_DEFAULT, round: 0, total: null, ...(cli ? { grant } : {}) };
    this.asks.set(ask.id, ask);
    this.active = ask;
    void Promise.resolve().then(() => this.execute(ask, provider, model));
    return { status: 'started', askId: ask.id };
  }

  private reply(raw: unknown, ctx: ServiceCallContext): { status: 'ok' | 'unknown_ask' } {
    const ask = this.known(raw);
    if (ask === null || ask.waiting === null) return { status: 'unknown_ask' };
    // The reply is the user's newer act: its grant pays for the rest of the run. The host has ended the start's grant with this call, so a reply without one leaves
    // none, and the next turn ends the ask (failed) without opening a stream.
    // The host minted that grant with the setting of now, which may differ from the ask's: it is read again here, with the same failure rules.
    if (ask.cli) { const g = grantOf(ctx); if (g === undefined) delete ask.grant; else { ask.grant = g; ask.replyTurns = this.app.askRounds(REPLY_FALLBACK); } }
    const t = raw !== null && typeof raw === 'object' ? (raw as { text?: unknown }).text : undefined;
    ask.waiting(typeof t === 'string' ? cleanMessage(t).slice(0, ANSWER_MAX) : '');
    return { status: 'ok' };
  }

  private cancel(raw: unknown): { status: 'ok' | 'unknown_ask' } {
    const ask = this.known(raw);
    if (ask === null) return { status: 'unknown_ask' };
    if (ask.state === 'done' || ask.state === 'failed') return { status: 'ok' };
    // Arrived proposals stay in the Fit manager. Nothing is pushed: the Fit window knows it cancelled.
    ask.cancelled = true;
    delete ask.grant;
    this.end(ask, 'failed', { reason: 'cancelled' });
    ask.ctl.abort();
    return { status: 'ok' };
  }

  private status(raw: unknown): { state: AskState; step?: string; question?: string; answer?: string; reason?: string } {
    const ask = this.known(raw);
    if (ask === null) return { state: 'failed', reason: 'unknown_ask' };
    return {
      state: ask.state,
      ...(ask.step === undefined ? {} : { step: ask.step }), ...(ask.question === undefined ? {} : { question: ask.question }),
      ...(ask.answer === undefined ? {} : { answer: ask.answer }), ...(ask.reason === undefined ? {} : { reason: ask.reason }),
    };
  }

  private known(raw: unknown): Ask | null {
    const id = idOf(raw);
    return id === null ? null : this.asks.get(id) ?? null;
  }

  // ---- the run --------------------------------------------------------------------------------------------------------------------------------------------
  private async execute(ask: Ask, provider: AiProviderInfo, model: AiModelInfo): Promise<void> {
    const p = ask.p!;
    try {
      ask.rounds = await this.app.askRounds(ask.cli ? REPLY_FALLBACK : undefined); // once, before anything is built from it; Claude Code: a failed read gives the smallest grant (1), as the grant was minted with the real setting
      if (ask.cancelled) return;
      // Only the Fit manager's tools and the hub's own. The hub names are reserved, so a pack tool cannot take one.
      const load = await this.fit.load(new Set(HUB_NAMES));
      if (ask.cancelled) return;
      if (load.tools.length === 0) { this.finish(ask, 'failed', { reason: FIT_GONE }); return; }
      const tools = [...load.tools.slice(0, 64 - HUB_TOOLS.length), ...HUB_TOOLS];
      // Claude Code: the tools go into the system prompt (text tool protocol); the request itself carries none.
      const system = askSystemPrompt(load.domainNote, ask.cli ? tools : undefined, ask.rounds);
      const caller: FitCaller = { tools, call: (tool, args) => this.callTool(ask, tool, args) };
      const rounds = ask.rounds; // the user's turns per ask on every provider, the last one answers; the prompt and the selection line count with the same number
      const selection = selectionOf(p) !== null;
      const first: AiMessage[] = [{ role: 'user', content: askUserMessage(p, rounds, ask.cli) }]; // Claude Code: defused, as the tool results are
      const fixedBytes = textBytes(system) + textBytes(JSON.stringify(tools)) + textBytes(provider.id) + textBytes(model.id);
      const trimmed = trimToContext(first, model.maxContext, RESERVE, { fixedBytes });
      // old fit results are compacted past 192 KiB, or earlier for a model whose context is smaller (4 bytes a token at most, as trim.ts estimates).
      const atBytes = model.maxContext === null ? ASK_COMPACT.atBytes : Math.min(ASK_COMPACT.atBytes, Math.max(0, model.maxContext - RESERVE) * 4);
      let error: { code: string; message: string } | null = null;
      const result = await runConversation({
        streams: this.app.aiStreams, data: null, provider: provider.id, model, system, history: trimmed.messages, tools: [], fit: caller, fitFirst: true,
        askRounds: rounds,
        compact: { fixedBytes, atBytes },
        characterSeen: ask.charSeen, // the whole ask's state, whatever the trim dropped
        onCharacterSeen: (refs) => { if (ask.ctl.signal.aborted) return; ask.charSeen = true; for (const r of refs) addCharRef(ask, r); },
        onTurn: (t: Turn) => { if (t.kind === 'error' && !ask.ctl.signal.aborted) error = { code: t.code, message: t.message }; },
        signal: ask.ctl.signal,
        // The last request of a selection ask asks for the number of fits checked, with the total when a page gave it.
        ...(selection ? { lastNote: () => selectionLastNote(ask.total) } : {}),
        // Claude Code: every turn spends the ask's grant. With none left (cancelled, ended, a reply without one) the loop opens no stream (a getter with no grant
        // ends the run as not_started), so no Claude Code turn ever runs without the user's act (it would run with its own MCP tools); the run ends failed below.
        // `lastRound` notes the round and answers the last one the newest grant pays for (askUser sets it after a reply). Other providers keep `rounds`.
        ...(ask.cli ? { textTools: true, gesture: () => ask.grant, lastRound: (round: number) => { ask.round = round; return ask.lastRound ?? rounds; } } : {}),
      });
      if (ask.cancelled) return;
      if (result.end === 'stop' || result.end === 'max_tokens') {
        const answer = finalAnswer(result.messages);
        this.finish(ask, 'done', answer === undefined ? {} : { answer });
      } else if (result.end === 'error') {
        const e = error as { code: string; message: string } | null;
        this.finish(ask, 'failed', { reason: e !== null && e.code === 'cap_reached' ? 'cap_reached' : FAILED_REASON });
      } else if (result.end === 'tool_use') {
        this.finish(ask, 'failed', { reason: TOO_MANY_STEPS });
      } else {
        this.finish(ask, 'failed', { reason: STOPPED_REASON });
      }
    } catch {
      if (!ask.cancelled) this.finish(ask, 'failed', { reason: FAILED_REASON });
    }
  }

  /** One call of the model: the hub's two tools are answered here, every other goes to the Fit manager. */
  private async callTool(ask: Ask, tool: string, args: Record<string, unknown>): Promise<unknown> {
    if (tool === 'ask_user') return this.askUser(ask, args);
    if (tool === 'propose_fit') return this.propose(ask, args);
    const step = stepFor(tool, args);
    if (step !== null) { ask.step = step; this.push(ask, { state: 'running', step }); }
    const r = await this.fit.call(tool, args);
    if (tool === 'fit_evaluate_many' && typeof args.selectionRef === 'string') { const t = selectionTotal(r); if (t !== null) ask.total = t; }
    if (tool === 'fit_batch_start') {
      const d = r !== null && typeof r === 'object' ? (r as { data?: unknown }).data : undefined;
      const id = d !== null && typeof d === 'object' ? (d as { jobId?: unknown }).jobId : undefined;
      if (typeof id === 'string' && id !== '') {
        ask.jobId = cleanLine(id).slice(0, 64);
        // Cancelled while the start was in flight: the pack has no cancel tool, so the job id goes to the Fit manager, which owns the job and can stop it.
        if (ask.cancelled) this.push(ask, { state: 'failed', reason: 'cancelled' }, true);
        else this.push(ask, { state: 'running', ...(ask.step === undefined ? {} : { step: ask.step }) });
      }
    }
    return r;
  }

  private async propose(ask: Ask, args: Record<string, unknown>): Promise<HubResult> {
    if (ask.p === null) return hubInvalid('This request is over.');
    const c = checkPropose(args, ask.p.pilot, ask.id, ask.charSeen ? characterRefsOf(ask) : undefined);
    if (!c.ok) return hubInvalid(c.reason);
    if (this.services === undefined) throw refuse('unavailable', 'unavailable');
    const r = await this.services.call({ interface: FIT_IFACE, method: 'proposalSubmit', params: c.params });
    const o = r !== null && typeof r === 'object' ? (r as { status?: unknown; reason?: unknown }) : {};
    if (o.status === 'queued') return { status: 'ok', class: 'public', data: { queued: true } };
    return hubInvalid(typeof o.reason === 'string' && o.reason !== '' ? cleanLine(o.reason).slice(0, 200) : 'The proposal was not accepted.');
  }

  private async askUser(ask: Ask, args: Record<string, unknown>): Promise<HubResult> {
    const q = checkQuestion(args);
    if (!q.ok) return hubInvalid('A question is needed.');
    if (ask.asked) return hubInvalid(ALREADY_ASKED);
    ask.asked = true;
    ask.state = 'question'; ask.question = q.question; delete ask.step;
    const shown = await this.push(ask, { state: 'question', question: q.question });
    // A question the Fit window never got has nobody to answer it: go on at once.
    const reply = shown && !ask.cancelled ? await this.waitReply(ask) : '';
    if (ask.state === 'question') { ask.state = 'running'; delete ask.question; }
    if (!ask.cancelled) this.push(ask, { state: 'running' });
    // Claude Code: a reply's grant pays for as many turns as the setting said at the reply, from the next round on. The answering last round is
    // then at most this round plus those turns, so it still runs inside the grant. The loop takes the smaller of that and `rounds`, never more: the model was
    // told `rounds` and the prompt stays as it was, so a grant with more turns does not lengthen the ask.
    if (ask.replyTurns !== undefined) { const n = await ask.replyTurns; delete ask.replyTurns; ask.lastRound = ask.round + n; }
    const answer = reply.trim();
    return { status: 'ok', class: 'public', data: answer === '' ? { answer: '', note: FALLBACK_NOTE } : { answer } };
  }

  private waitReply(ask: Ask): Promise<string> {
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => settle(''), this.questionMs);
      const settle = (t: string): void => { clearTimeout(timer); ask.waiting = null; resolve(t); };
      ask.waiting = settle;
      ask.ctl.signal.addEventListener('abort', () => settle(''), { once: true });
    });
  }

  // ---- state and pushes -----------------------------------------------------------------------------------------------------------------------------------
  /** Sets the end state (no push). The ask is no longer active, so a new one may start; the text and the controller are dropped. */
  private end(ask: Ask, state: 'done' | 'failed', f: { answer?: string; reason?: string }): void {
    ask.state = state;
    delete ask.step; delete ask.question;
    if (f.answer !== undefined) ask.answer = f.answer;
    if (f.reason !== undefined) ask.reason = f.reason;
    ask.p = null;
    delete ask.grant;
    if (this.active === ask) this.active = null;
    // Finished asks are kept for askStatus, the newest few.
    const done = [...this.asks.values()].filter((a) => a.state === 'done' || a.state === 'failed');
    for (const old of done.slice(0, Math.max(0, done.length - KEEP_FINISHED))) this.asks.delete(old.id);
  }

  private finish(ask: Ask, state: 'done' | 'failed', f: { answer?: string; reason?: string }): void {
    this.end(ask, state, f);
    this.push(ask, { state, ...(f.answer === undefined ? {} : { answer: f.answer }), ...(f.reason === undefined ? {} : { reason: f.reason }) });
  }

  /** askUpdate to the Fit manager, in order, best effort. Resolves true when the Fit manager took it. A cancelled ask pushes nothing. */
  private push(ask: Ask, u: { state: AskState; step?: string; question?: string; answer?: string; reason?: string }, force = false): Promise<boolean> {
    const params = { askId: ask.id, ...u, ...((u.state === 'running' || force) && ask.jobId !== undefined ? { jobId: ask.jobId } : {}) };
    const sent = ask.chain.then(async () => {
      if ((ask.cancelled && !force) || this.services === undefined) return false;
      // unknown_ask: the Fit manager has not registered the ask yet (it does so after askStart answers), or has forgotten it. A few short tries, then it counts as not shown.
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt > 0) await new Promise<void>((r) => setTimeout(r, this.retryMs));
        if (ask.cancelled && !force) return false;
        try {
          const r = await this.services.call({ interface: FIT_IFACE, method: 'askUpdate', params });
          if ((r as { status?: unknown } | null)?.status !== 'unknown_ask') return true;
        } catch { return false; }
      }
      return false;
    });
    ask.chain = sent;
    return sent;
  }
}
