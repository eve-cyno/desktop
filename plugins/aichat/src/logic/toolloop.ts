// One user turn against the model: stream a round, run the tools it asks for through the data API, feed the results back, repeat.
// Pure: it talks to the AiStreams and DataApiNamespace it is given. The caller shows the Turns and keeps the returned messages.
// Turn `error` has one code beyond AiErrorCode: `not_started`, the host refused to open the stream at all (no `error` event exists for that).
// Turn `tool` has `notRun: true` for a call that never reached the data API: the 5th or later call of a round, and a call the host's rate limit refused.
// A call refused because the request was stopped is not `notRun` (the caller ignores late Turns after Stop).
// The tools of the Fit manager (`fit`) are routed beside the data tools: a call by a fit tool's name goes to `fit.call`, the answer is read as { status, class, data, notes,
// truncated } and given to the model as that JSON, cut at toolResultChars. A status other than ok is a failed step whose reason is `not_shared`, `busy`, `timeout` or `fit_other`.
// The model reads the fields as received (the Fit manager marks user and third-party text `untrusted`); this file never opens them. At most 64 tools are offered.
// After a step limit the returned messages end with `tool` messages and nothing is appended: all three provider adapters accept a user
// message after them. A call the model made with an empty, over-long or already used callId is given `call_<n>` here (unique in the conversation) so it can be answered and paired.
// `textTools` is the text tool protocol (textproto.ts) for a provider that runs no plugin tools (Claude Code): the request carries no `tools` (the caller's
// system prompt holds the tool section), the calls are the `<tool_call>` blocks of the model's own reply (native tool_call events are ignored), every result goes
// back defused, and no data tool is offered or run (a fixed system prompt cannot withdraw one after a character result). `gesture` is read once per round and
// sent as that round's AiChatRequest.gesture (API 1.23.0); a round whose getter gives no string (or throws) opens no stream and ends the run as not_started. Without both, every request is as without text mode.
// Text mode also reads the native `<invoke>` form (textproto.ts); a reply with call markup but no call it could read gets CALL_MARKUP_NOTE as a user message and one
// more round, at most CALL_MARKUP_FIXES times per run.
// Plugin API 1.26.0: a `tool` event (Claude Code ran one of the EVE tools itself) becomes a done `tool` Turn with the name only (no attribution: the provider's
// "Sources:" line in the text carries it): nothing runs, nothing is answered and nothing goes into the messages. A name that is empty or over CALL_LIMITS.name is dropped.
// `compact` (asks only) compacts the history before every request from the second round on (compact.ts): old fit results become stubs once the request passes the
// budget, and the loop keeps the compacted list, so a stub stays a stub. Without it (a chat) no request is compacted.
import type { AiEvent, AiEndReason, AiErrorCode, AiMessage, AiModelInfo, AiTool, AiToolCall, DataApiAttribution, DataApiNamespace, DataApiReason } from '@eve-cyno/plugin-api';
import type { AiStreams } from './stream.js';
import { compactAsk } from './compact.js';
import { defuse, looksLikeCall, parseCalls, stripCalls, typeCall } from './textproto.js';

// The host's per-field limits on a tool call it receives back (hostapi/aimethods.ts): a model's call is clamped to them before it is stored.
export const CALL_LIMITS = { callId: 256, name: 128, calls: 64, jsonDepth: 64 };
export const BAD_NAME = 'invalid_tool';
const withinDepth = (v: unknown, depth = 0): boolean => {
  if (depth > CALL_LIMITS.jsonDepth) return false;
  if (v === null || typeof v !== 'object') return true;
  for (const x of Array.isArray(v) ? v : Object.values(v)) if (!withinDepth(x, depth + 1)) return false;
  return true;
};

export const LOOP = { maxRounds: 6, maxCallsPerRound: 4, recordedCalls: 8, toolResultChars: 16_000, maxTools: 64 };
/** The replies of an ask when the setting is not read (12, the setting's default); the ask's own number comes from `ai.limits()` (a whole number 1 to 30). The last one answers (`askRounds` in runConversation). An AI Chat chat keeps LOOP.maxRounds. */
export const ASK_ROUNDS_DEFAULT = 12;
/** What the model reads before the last round of an ask. Fixed text, not stored in the history. */
export const LAST_ROUND_NOTE = 'This is your last reply: no tool call will run. Answer now, in a few sentences, with what you have, and say what you could not check.';

/**
 * Text mode: what the model reads after a reply that holds call markup (`looksLikeCall`) but no call the parser could read. Fixed text, sent as a user message;
 * at most CALL_MARKUP_FIXES times per run, each costs a round.
 */
export const CALL_MARKUP_NOTE = 'Your last reply held tool call markup that could not be read, so no tool ran. To call a tool, end your reply with blocks written exactly as <tool_call>{"name": "...", "arguments": {...}}</tool_call>. If you are done, reply with your short answer and no markup.';
export const CALL_MARKUP_FIXES = 2;

export type Notice = 'step_limit' | 'quota' | 'no_tools' | 'trimmed' | 'max_tokens' | 'fit_unavailable' | 'industry_unavailable' | 'claude_cli_refused';
/** Why a fit tool step has no result: the Fit manager's status (`not_shared`, `busy`, `timeout`) or `fit_other` for every other failure. */
export type IndustryStatus = 'not_found' | 'stale' | 'assist_off' | 'busy' | 'limit' | 'no_project' | 'no_engine';
/** An Industry call's failed step: `industry_<status>` for its seven statuses, `industry_timeout`, `industry_other` for unavailable, rate limited, refused and unknown. */
export type IndustryReason = `industry_${IndustryStatus}` | 'industry_timeout' | 'industry_other';
export type FitReason = 'not_shared' | 'busy' | 'timeout' | 'fit_other' | IndustryReason;
export type StepReason = DataApiReason | FitReason;
/** The Fit manager as the loop sees it: the tools it offers (already checked) and a call. `call` may throw `{ code }` (the host's service codes). */
export interface FitCaller { tools: AiTool[]; call(tool: string, args: Record<string, unknown>): Promise<unknown> }
/**
 * A tool pack's caller beside the Fit manager's: the same wire, routed by tool name. `libraryOnly`: a result whose class is not exactly `library` is refused
 * before the model sees it (Industry only ever answers library). `unavailable`: the notice and the fixed text for a gone service (Fit's by default).
 */
export interface PackCaller extends FitCaller { libraryOnly?: boolean; unavailable?: { notice: Notice; text: string } }
export type Turn =
  | { kind: 'text'; delta: string }
  | { kind: 'tool'; tool: string; ok: boolean; reason?: StepReason; notRun?: true; attribution: DataApiAttribution[] }
  | { kind: 'notice'; code: Notice }
  | { kind: 'error'; code: AiErrorCode | 'not_started'; message: string }
  | { kind: 'usage'; inputTokens: number; outputTokens: number };

const TRUNCATED = '[truncated]';

// What the model reads when a tool gives no result. Fixed per reason: nothing the host or the server said reaches the model.
const REASON_TEXT: Record<DataApiReason, string> = {
  quota: 'The data service quota is used up for now.',
  key_required: 'This tool needs a data key, which is not set.',
  key_rejected: 'The data key was not accepted for this tool.',
  not_found: 'No such tool.',
  bad_arguments: 'The arguments were refused.',
  unavailable: 'The data service is not available right now.',
};
const RATE_LIMITED = 'Too many data requests at once. Try again shortly.';
const FAILED = 'The tool call failed.';
const TOO_MANY = 'Too many tool calls in one step; this one was not run.';
const BAD_ARGS_JSON = 'The arguments were not valid JSON.';
const STOPPED = 'The request was stopped before this tool ran.';
// A refused start (`not_started`), by the host's code. bad_params is a request over the host's limits (200 messages, 512 KiB of text).
export const TOO_LONG = 'The conversation is too long for one request. Start a new conversation.';
const START_FAILED: Record<string, string> = {
  bad_params: TOO_LONG,
  rate_limited: 'The previous answer is still closing. Try again in a moment.',
};
export const START_FAILED_OTHER = 'The request could not be started.';

/** What the model is told when it calls a data tool after a character-class result. The call is not run. */
export const NOT_AVAILABLE_HERE = 'This tool is not available in this conversation.';
/** What the history keeps in place of a character-class fit result. */
export const WITHHELD_CONTENT = JSON.stringify({ withheld: 'Character data is not kept in the history.' });
// A fit result starts `{"status":…,"class":…` (runFitCall builds it so, and a cut at toolResultChars keeps the start); a data result starts `{"text":` or `{"error":`.
const FIT_CONTENT = /^\{"status":"[a-z_]+","class":"([^"]*)"/;
/** True for the content of a fit tool result of class `character` (anything but `public` and `library`), or the withheld text that stands for one. */
export function isCharacterContent(content: string): boolean {
  if (content === WITHHELD_CONTENT) return true;
  const m = FIT_CONTENT.exec(content);
  return m !== null && m[1] !== 'public' && m[1] !== 'library';
}
/** The Fit manager's session ref tokens (fit, group, character, draft, selection: a prefix and 16 hex digits) in the arguments and the result of a character-class call. They are random tokens of the Fit page, never ids or names. */
export function sessionRefsIn(...texts: string[]): string[] {
  return [...new Set(texts.flatMap((t) => t.match(/\b[fgcdsnp]_[0-9a-f]{16}\b/g) ?? []))]; // s: a selection, which Fit maps to every owner in it
}
/** True once a tool message holds a character-class result (or its withheld stand-in): from then on the conversation offers no data tool. */
export const characterSeen = (messages: readonly AiMessage[]): boolean => messages.some((m) => m.role === 'tool' && isCharacterContent(m.content));
/** What the history keeps in place of the model's own words once the conversation has used character data. */
export const WITHHELD_TEXT = 'Character data is not kept in the history.';
const userCount = (messages: readonly AiMessage[], upTo = messages.length): number => messages.slice(0, upTo).filter((m) => m.role === 'user').length;
/**
 * The ordinal (0-based, among the user messages) of the first turn that used character data: the turn of the first character-class tool result or withheld marker, else, with
 * the flag set and no marker (a Stop dropped the round), the last turn. null: no such turn.
 */
export function firstCharacterTurn(messages: readonly AiMessage[], flag: boolean): number | null {
  const at = messages.findIndex((m) => (m.role === 'tool' && isCharacterContent(m.content)) || (m.role === 'assistant' && m.content === WITHHELD_TEXT));
  if (at >= 0) return Math.max(0, userCount(messages, at + 1) - 1);
  return flag && userCount(messages) > 0 ? userCount(messages) - 1 : null;
}
/**
 * The messages as the history may keep them once a turn `from` used character data: in that turn and every later one the model's text and tool-call arguments are
 * replaced by the withheld text, a character-class tool result by the withheld content, and in later turns every tool result too. The user's own messages stay.
 */
export function withholdFrom(messages: AiMessage[], from: number): AiMessage[] {
  let turn = -1;
  let after = false; // a character result was met in turn `from`: every tool result after it goes too (a public result can echo the model's own EFT header)
  return messages.map((m) => {
    if (m.role === 'user') { turn++; return m; }
    if (turn < from) return m;
    if (m.role === 'assistant') return { ...m, content: m.content === '' ? '' : WITHHELD_TEXT, ...(m.toolCalls ? { toolCalls: m.toolCalls.map((c) => ({ ...c, arguments: c.arguments === null ? null : {} })) } : {}) };
    if (isCharacterContent(m.content)) after = true;
    return turn > from || after ? { ...m, content: WITHHELD_CONTENT } : m;
  });
}
/** The messages as the history may keep them: a character-class tool result is replaced by the withheld text; everything else is shared as is. */
export const withholdCharacter = (messages: AiMessage[]): AiMessage[] => messages.map((m) => (m.role === 'tool' && isCharacterContent(m.content) && m.content !== WITHHELD_CONTENT ? { ...m, content: WITHHELD_CONTENT } : m));

const FIT_UNAVAILABLE = 'Fit manager tools are not available now.';
/** What the model reads in place of a result of a library-only pack that did not say `library` (the result itself is dropped). */
export const REFUSED_CONTENT = JSON.stringify({ status: 'refused', class: 'library' });
const FIT_RATE_LIMITED = 'Too many requests at once. Try again shortly.';
const FIT_TIMEOUT = 'Fit manager took too long to answer.';
const INDUSTRY_TIMEOUT = 'Industry took too long to answer.';

const errorResult = (message: string): string => JSON.stringify({ error: message });

/** `{"text":…,"data":…}`, at most `toolResultChars` long: a longer one is cut and ends with `[truncated]`. */
function resultContent(text: string, data: unknown): string {
  let json: string;
  try { json = JSON.stringify({ text, data }); } catch { return errorResult(FAILED); }
  return cutResult(json);
}
function cutResult(json: string): string {
  if (json.length <= LOOP.toolResultChars) return json;
  let cut = LOOP.toolResultChars - TRUNCATED.length;
  const last = json.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut--; // never leave half of a surrogate pair before the marker
  return json.slice(0, cut) + TRUNCATED;
}

const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' ? c : ''; };

type Outcome = { content: string; turn: Turn; quota: boolean; goneNotice?: Notice };

const FIT_STATUSES = new Set(['ok', 'not_shared', 'invalid_args', 'no_engine', 'not_found', 'too_large', 'busy', 'timeout']);
const INDUSTRY_STATUSES = new Set<string>(['ok', 'timeout', 'not_found', 'stale', 'assist_off', 'busy', 'limit', 'no_project', 'no_engine']);
const FIT_CLASSES = new Set(['public', 'library', 'character']);
const fitReason = (status: string): FitReason => (status === 'not_shared' || status === 'busy' || status === 'timeout' ? status : 'fit_other');
const industryReason = (status: string): FitReason => (status === 'timeout' ? 'industry_timeout' : INDUSTRY_STATUSES.has(status) && status !== 'ok' ? (`industry_${status}` as IndustryReason) : 'industry_other');

/** Runs one call of a fit tool. Never throws. An answer that is not { status } with a known status is a failed step with a fixed text. */
async function runFitCall(fit: PackCaller, call: AiToolCall, args: Record<string, unknown>): Promise<Outcome> {
  const gone = fit.unavailable ?? { notice: 'fit_unavailable' as const, text: FIT_UNAVAILABLE };
  const ind = fit.libraryOnly === true;
  const fail = (message: string, fitReasonCode: FitReason, extra: { notRun?: true; fitGone?: true } = {}): Outcome => ({
    content: errorResult(message), turn: { kind: 'tool', tool: call.name, ok: false, reason: ind && fitReasonCode === 'fit_other' ? 'industry_other' : fitReasonCode, ...(extra.notRun ? { notRun: true as const } : {}), attribution: [] }, quota: false, ...(extra.fitGone ? { goneNotice: gone.notice } : {}),
  });
  let r: unknown;
  try { r = await fit.call(call.name, args); } catch (e) {
    const code = codeOf(e);
    if (code === 'unavailable') return fail(gone.text, 'fit_other', { fitGone: true });
    if (code === 'rate_limited') return fail(FIT_RATE_LIMITED, 'fit_other', { notRun: true });
    if (code === 'timeout') return ind ? fail(INDUSTRY_TIMEOUT, 'industry_timeout') : fail(FIT_TIMEOUT, 'timeout');
    return fail(FAILED, 'fit_other');
  }
  const o = r !== null && typeof r === 'object' && !Array.isArray(r) ? (r as Record<string, unknown>) : null;
  if (o === null || typeof o.status !== 'string' || !(ind ? INDUSTRY_STATUSES : FIT_STATUSES).has(o.status)) return fail(FAILED, 'fit_other');
  // A class the Fit manager did not state, or one this version does not know, reads as the most private one.
  const cls = typeof o.class === 'string' && FIT_CLASSES.has(o.class) ? o.class : 'character';
  // A library-only pack (Industry) that states any other class, or none, is refused whole: nothing of the result reaches the model or sets the character flag.
  if (fit.libraryOnly === true && o.class !== 'library') return { content: REFUSED_CONTENT, turn: { kind: 'tool', tool: call.name, ok: false, reason: 'industry_other', attribution: [] }, quota: false };
  let content: string;
  // An Industry result that is not ok is a status line only: data, notes and truncated are dropped even when the provider sends them.
  const bare = ind && o.status !== 'ok';
  try { content = cutResult(JSON.stringify(bare ? { status: o.status, class: cls } : { status: o.status, class: cls, data: o.data, notes: o.notes, truncated: o.truncated })); } catch { return fail(FAILED, 'fit_other'); }
  const ok = o.status === 'ok';
  return { content, turn: { kind: 'tool', tool: call.name, ok, ...(ok ? {} : { reason: ind ? industryReason(o.status) : fitReason(o.status) }), attribution: [] }, quota: false };
}

/** Runs one call of the model. Never throws: every way it can fail is a result the model reads. */
async function runCall(data: DataApiNamespace, call: AiToolCall, args: Record<string, unknown>): Promise<Outcome> {
  try {
    const r = await data.call({ tool: call.name, arguments: args });
    if (r.ok) return { content: resultContent(r.text, r.data), turn: { kind: 'tool', tool: call.name, ok: true, attribution: r.attribution }, quota: false };
    return { content: errorResult(REASON_TEXT[r.reason] ?? FAILED), turn: { kind: 'tool', tool: call.name, ok: false, reason: r.reason, attribution: [] }, quota: r.reason === 'quota' };
  } catch (e) {
    // The host refused the call itself (rate_limited, bad_params, a permission error): the Turn gets the nearest DataApiReason.
    const code = codeOf(e);
    const reason: DataApiReason = code === 'bad_params' ? 'bad_arguments' : 'unavailable';
    const notRun = code === 'rate_limited'; // the call never left the host: a step that did not run
    return { content: errorResult(notRun ? RATE_LIMITED : code === 'bad_params' ? REASON_TEXT.bad_arguments : FAILED), turn: { kind: 'tool', tool: call.name, ok: false, reason, ...(notRun ? { notRun: true as const } : {}), attribution: [] }, quota: false };
  }
}

function skipped(call: AiToolCall, message: string, reason: StepReason, notRun = false): Outcome {
  return { content: errorResult(message), turn: { kind: 'tool', tool: call.name, ok: false, reason, ...(notRun ? { notRun: true as const } : {}), attribution: [] }, quota: false };
}

/**
 * A conversation stored before call ids were made unique can hold the same id twice (Ollama restarts at call_1 in every answer), and Anthropic
 * refuses a repeated tool_use id. The first use of an id is kept; a repeat gets a fresh id, and the result that follows it gets the same one.
 */
function renumberRepeatedIds(history: AiMessage[], freshId: () => string): AiMessage[] {
  const seen = new Set<string>();
  const out: AiMessage[] = [];
  let pending = new Map<string, string[]>(); // original id -> the ids of its calls still waiting for their result, in order
  for (const m of history) {
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      pending = new Map();
      const toolCalls = m.toolCalls.map((c) => {
        const keep = !seen.has(c.callId);
        const id = keep ? c.callId : freshId();
        seen.add(id);
        pending.set(c.callId, [...(pending.get(c.callId) ?? []), id]);
        return keep ? c : { ...c, callId: id };
      });
      out.push({ ...m, toolCalls });
    } else if (m.role === 'tool') {
      const q = pending.get(m.callId);
      const id = q?.shift();
      out.push(id === undefined ? m : { ...m, callId: id });
    } else {
      pending = new Map();
      out.push(m);
    }
  }
  return out;
}

export async function runConversation(o: {
  streams: AiStreams; data: DataApiNamespace | null; provider: string; model: AiModelInfo;
  system: string; history: AiMessage[]; tools: AiTool[]; providerRunsTools?: boolean; fit?: FitCaller | null; packs?: PackCaller[]; fitFirst?: boolean; characterSeen?: boolean; onCharacterSeen?: (refs: string[]) => void; onTurn: (t: Turn) => void; signal: AbortSignal;
  textTools?: boolean; gesture?: () => string | undefined; askRounds?: number;
  /**
   * Asks only: read before every round with that round's number; the last round becomes the smaller of the running last round (`askRounds` at first) and the answer, never one before this
   * round, so a later call with a larger number cannot move it later (a number that is not whole changes nothing). A Claude Code ask passes the last turn its newest grant pays for, so the answering round stays inside the grant.
   */
  lastRound?: (round: number) => number;
  /** Asks only: the note of the last round (LAST_ROUND_NOTE without it). A selection ask adds the count of fits checked. */
  lastNote?: () => string;
  /** Asks only: compact the history past the budget (compact.ts). `fixedBytes`: what the request carries besides the messages; `atBytes`: the budget (ASK_COMPACT by default). */
  compact?: { fixedBytes: number; atBytes?: number };
}): Promise<{ messages: AiMessage[]; end: AiEndReason }> {
  const { streams, data, signal, onTurn } = o;
  const fit = o.model.tools ? o.fit ?? null : null;
  let messages: AiMessage[] = [...o.history];
  const textMode = o.textTools === true;
  const dataTools = o.model.tools && data !== null && !textMode ? o.tools : [];
  // Every pack caller, the Fit manager's first; a call goes to the caller that offers its name (the first one when two do).
  const callers: PackCaller[] = [...(fit !== null ? [fit] : []), ...(o.model.tools ? o.packs ?? [] : [])];
  const fitTools = callers.flatMap((c) => c.tools);
  // Once a character-class fit result is in the conversation, no data tool is offered or run (the fit tools' EFT text must not reach the data API).
  let charSeen = o.characterSeen === true || characterSeen(messages); // the caller passes the whole conversation's state: `messages` may be trimmed
  const offeredNow = (): AiTool[] => (o.fitFirst === true ? [...fitTools, ...(charSeen ? [] : dataTools)] : [...(charSeen ? [] : dataTools), ...fitTools]).slice(0, LOOP.maxTools);
  if (!(o.model.tools && (data !== null || callers.length > 0 || o.providerRunsTools === true))) onTurn({ kind: 'notice', code: 'no_tools' });
  const names = new Set((o.fitFirst === true ? [...fitTools, ...dataTools] : [...dataTools, ...fitTools]).slice(0, LOOP.maxTools).map((t) => t.name));
  const fitNames = new Set(fitTools.map((t) => t.name));
  const callerOf = new Map<string, PackCaller>();
  for (const c of callers) for (const t of c.tools) if (!callerOf.has(t.name)) callerOf.set(t.name, c);
  const fitOnly = new Set((fit?.tools ?? []).map((t) => t.name)); // the character flag and the Fit pilot logic are the Fit manager's alone
  const noticed = new Set<Notice>();
  const used = new Set<string>(o.history.flatMap((m) => (m.role === 'assistant' ? (m.toolCalls ?? []).map((c) => c.callId) : [])));
  let synthetic = 0;
  const freshId = (): string => { let id: string; do { id = `call_${++synthetic}`; } while (used.has(id)); used.add(id); return id; };
  messages = renumberRepeatedIds(messages, freshId);
  let quotaNoticed = false; // one quota notice per conversation, however many calls hit it
  let markupFixes = 0; // text mode: the corrections sent after unreadable call markup (CALL_MARKUP_FIXES at most)

  // Asks only: `askRounds` sets the number of rounds, and the last round answers: it carries LAST_ROUND_NOTE, its calls are not run, its text is the answer.
  // `lastRound` can bring the last round earlier (never later, since it is the minimum with the running last round), and `lastNote` replaces the note's text.
  let maxRounds = o.askRounds ?? LOOP.maxRounds;
  for (let round = 1; round <= maxRounds; round++) {
    if (o.askRounds !== undefined && o.lastRound !== undefined) {
      const cap = o.lastRound(round);
      if (Number.isInteger(cap)) maxRounds = Math.max(round, Math.min(maxRounds, cap));
    }
    const last = o.askRounds !== undefined && round === maxRounds;
    if (signal.aborted) return { messages, end: 'aborted' };
    const offered = offeredNow();
    // A grant getter means every turn must carry a grant (a Claude Code ask): when it has none (or throws), no stream is opened, since a turn without the field
    // would run as an ordinary claude-cli chat turn. The run ends as a refused start.
    let grant: string | undefined;
    if (o.gesture !== undefined) {
      try { const g = o.gesture(); grant = typeof g === 'string' ? g : undefined; } catch { grant = undefined; }
      if (grant === undefined) { onTurn({ kind: 'error', code: 'not_started', message: START_FAILED_OTHER }); return { messages, end: 'error' }; }
    }
    // The first round sends the caller's history as it is (the caller trimmed it); later ones send the compacted list, and the loop goes on with it.
    if (o.compact !== undefined && round > 1) messages = compactAsk(messages, o.compact.fixedBytes, fitNames, o.compact.atBytes);
    const stream = streams.open({ provider: o.provider, model: o.model.id, system: o.system, messages: last ? [...messages, { role: 'user', content: o.lastNote?.() ?? LAST_ROUND_NOTE }] : messages, ...(offered.length > 0 && !textMode ? { tools: offered } : {}), ...(typeof grant === 'string' ? { gesture: grant } : {}) });
    let content = '';
    const calls: AiToolCall[] = [];
    let end: AiEndReason | null = null;
    let failed = false;
    // Manual iteration: only what comes from `chat` or the iterator is caught; an exception from `onTurn` is the caller's and propagates.
    const it = stream.events[Symbol.asyncIterator]();
    let wake: () => void = () => {};
    const stopped = new Promise<'stopped'>((r) => { wake = () => r('stopped'); });
    const onAbort = () => { void stream.abort(); wake(); };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        if (signal.aborted) break;
        let r: IteratorResult<AiEvent> | 'stopped';
        const next = it.next();
        next.catch(() => {}); // if the abort wins the race, a later failure of this next() has no reader
        try { r = await Promise.race([next, stopped]); } catch (e) {
          // `chat` itself was refused: no `error` event will come. `not_started` says so; the text is fixed per host code.
          failed = true;
          onTurn({ kind: 'error', code: 'not_started', message: START_FAILED[codeOf(e)] ?? START_FAILED_OTHER });
          break;
        }
        if (r === 'stopped' || r.done) break; // a host that never answers an abort must not hold the loop
        const e = r.value;
        if (signal.aborted) break; // Promise.race favours a next() that had already settled when the signal fired: that event must not become a Turn
        switch (e.type) {
          case 'text': content += e.delta; onTurn({ kind: 'text', delta: e.delta }); break;
          case 'tool_call': {
            if (textMode) break; // in text mode a call is a block of the reply's text, nothing else
            if (calls.length >= LOOP.recordedCalls) break; // the surplus is dropped: the calls over the round's limit of 4 are answered as notRun steps up to LOOP.recordedCalls, the rest are not recorded, so a reply of 64 calls cannot grow the history
            // The id stays unique in the whole conversation: Ollama restarts at call_1 in every answer, and Anthropic refuses a repeated tool_use id.
            const keep = e.callId !== '' && e.callId.length <= CALL_LIMITS.callId && !used.has(e.callId);
            const callId = keep ? e.callId : freshId();
            used.add(callId);
            const name = e.name !== '' && e.name.length <= CALL_LIMITS.name ? e.name : BAD_NAME; // not offered, so it is answered not_found
            let args: Record<string, unknown> | null;
            try { args = e.arguments !== null && withinDepth(e.arguments) ? e.arguments : null; } catch { args = null; }
            calls.push(typeCall({ callId, name, arguments: args }, offered));
            break;
          }
          case 'tool': // a step the provider ran itself, shown as done; never a call of this loop
            if (typeof e.name === 'string' && e.name !== '' && e.name.length <= CALL_LIMITS.name) onTurn({ kind: 'tool', tool: e.name, ok: true, attribution: [] });
            break;
          case 'usage': onTurn({ kind: 'usage', inputTokens: e.inputTokens, outputTokens: e.outputTokens }); break;
          case 'error': failed = true; onTurn({ kind: 'error', code: e.code, message: e.message }); break;
          case 'end': end = e.reason; break;
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      void it.return?.().catch(() => {}); // not awaited: it queues behind a pending next(); closing it aborts the stream if the host has not ended it
    }

    // Partial text is kept (an answer cut short is still what the user saw); calls without their results are not, a history needs them paired.
    if (signal.aborted) { if (content !== '') messages.push({ role: 'assistant', content }); return { messages, end: 'aborted' }; }
    if (failed || end === null || end === 'error') { if (content !== '') messages.push({ role: 'assistant', content }); return { messages, end: 'error' }; }
    if (last && (end === 'stop' || end === 'tool_use')) {
      // The last round of an ask: no call in the reply is parsed or run, whatever else it holds. Its text (blocks removed) is the answer; with none, the old step limit.
      if (content !== '') messages.push({ role: 'assistant', content });
      if (stripCalls(content).trim() !== '') return { messages, end: 'stop' };
      onTurn({ kind: 'notice', code: 'step_limit' });
      return { messages, end: 'tool_use' };
    }
    if (textMode && (end === 'stop' || end === 'tool_use')) {
      // The model's own reply, and only it, is parsed. The blocks stay in `content`: the next turn shows the model what it called (Claude Code reads no toolCalls).
      calls.push(...parseCalls(content, freshId).map((c) => typeCall(c, offered)));
      end = calls.length > 0 ? 'tool_use' : 'stop';
      // Call markup the parser could not read (single quotes, a wrapper, a stray tag): the model meant a call. It is told how to write one and the run goes
      // on in the next round, at most CALL_MARKUP_FIXES times per run; the last round of an ask never gets here (it answers, see above).
      if (calls.length === 0 && markupFixes < CALL_MARKUP_FIXES && round < maxRounds && looksLikeCall(content)) {
        markupFixes++;
        messages.push({ role: 'assistant', content }, { role: 'user', content: CALL_MARKUP_NOTE });
        continue;
      }
    }
    if (end !== 'tool_use' || calls.length === 0) {
      if (content !== '') messages.push({ role: 'assistant', content });
      if (end === 'max_tokens') onTurn({ kind: 'notice', code: 'max_tokens' }); // the answer was cut at the length limit
      return { messages, end: end === 'tool_use' ? 'stop' : end };
    }

    // A tool round. Every call is answered, in order, or the next request would be refused; only the first maxCallsPerRound reach the data API.
    // Text mode: the arguments are already in `content` (the blocks) and Claude Code reads no toolCalls; {} keeps the pairing (callId, name) without counting them twice against the host's 512 KiB.
    messages.push({ role: 'assistant', content, toolCalls: textMode ? calls.map((c) => ({ ...c, arguments: {} })) : calls });
    let ran = 0;
    for (const call of calls) {
      let out: Outcome;
      if (signal.aborted) out = { content: errorResult(STOPPED), turn: { kind: 'tool', tool: call.name, ok: false, reason: 'unavailable', attribution: [] }, quota: false };
      else if (ran >= LOOP.maxCallsPerRound) out = skipped(call, TOO_MANY, 'unavailable', true);
      else if (textMode && call.name === BAD_NAME) out = skipped(call, BAD_ARGS_JSON, 'bad_arguments'); // a block that was not JSON with a name
      else if (!names.has(call.name)) out = skipped(call, REASON_TEXT.not_found, 'not_found');
      else if (charSeen && !fitNames.has(call.name)) out = skipped(call, NOT_AVAILABLE_HERE, 'not_found', true);
      else if (call.arguments === null) out = skipped(call, BAD_ARGS_JSON, fitNames.has(call.name) ? 'fit_other' : 'bad_arguments');
      else if (callerOf.has(call.name)) { ran++; out = await runFitCall(callerOf.get(call.name)!, call, call.arguments); }
      else if (data !== null) { ran++; out = await runCall(data, call, call.arguments); }
      else out = skipped(call, REASON_TEXT.not_found, 'not_found');
      messages.push({ role: 'tool', callId: call.callId, name: call.name, content: textMode ? defuse(out.content) : out.content });
      if (fitOnly.has(call.name) && isCharacterContent(out.content)) { charSeen = true; o.onCharacterSeen?.(sessionRefsIn(JSON.stringify(call.arguments), out.content)); }
      if (!signal.aborted || out.turn.kind === 'tool') onTurn(out.turn);
      if (out.quota && !quotaNoticed) { quotaNoticed = true; onTurn({ kind: 'notice', code: 'quota' }); }
      if (out.goneNotice !== undefined && !noticed.has(out.goneNotice)) { noticed.add(out.goneNotice); onTurn({ kind: 'notice', code: out.goneNotice }); }
    }
    if (signal.aborted) return { messages, end: 'aborted' };
  }

  onTurn({ kind: 'notice', code: 'step_limit' });
  return { messages, end: 'tool_use' };
}
