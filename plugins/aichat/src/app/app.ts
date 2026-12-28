// The brain of the chat page: the open conversation, the list, the providers, one answer at a time. It draws nothing (pages/chatview.ts does) and keeps
// no ESI or character data: a conversation holds the user's text, the answers, tool names and sources, and the tool results as the model saw them.
//
// Rules this file keeps (from the board):
//  - Stop releases the item at once. The stopped loop is left to finish on its own: a per-run token makes every late Turn and its returned messages
//    count for nothing, so it can never overwrite the history after the next turn started.
//  - The stored messages after Stop are those up to and including the item's user message, plus one assistant message with the text shown.
//  - providers() is read again at start, when the page is shown or focused, before Try again, after a no_provider or model_unsupported error and on Check again.
//  - "No data API" is: eveCyno.dataapi absent, or tools() rejected or returned no tool. The tool loop then gets data = null.
//  - A failed save keeps the conversation in memory, also after the user leaves it (open, New, delete of another one). With quota it is saved again as soon
//    as a delete succeeds; after any other failure with the next save. It then appears in the list.
import type { AiMessage, AiModelInfo, AiNamespace, AiProviderInfo, AiTool, DataApiNamespace } from '@eve-cyno/plugin-api';
import { AiStreams } from '../logic/stream.js';
import { ASK_ROUNDS_DEFAULT, START_FAILED_OTHER, TOO_LONG, WITHHELD_TEXT, characterSeen, firstCharacterTurn, runConversation, withholdCharacter, withholdFrom } from '../logic/toolloop.js';
import type { Notice, PackCaller, Turn } from '../logic/toolloop.js';
import { DEFAULT_TITLE, HistoryError, newestFirst, titleFrom, HISTORY_LIMITS, meta } from '../logic/history.js';
import type { ChatItem, Conversation, ConversationMeta, HistoryStore } from '../logic/history.js';
import { systemPrompt } from '../logic/prompt.js';
import { HUB_NAMES } from '../logic/askrun.js';
import { FitTools } from './fittools.js';
import type { FitPort } from './fittools.js';
import { IndustryTools } from './industrytools.js';
import type { IndustryPort } from './industrytools.js';
import { textBytes, trimToContext } from '../logic/trim.js';
import { TextCleaner, cleanLine, cleanMessage } from '../logic/sanitize.js';
import { W } from '../logic/words.js';
import type { HistOp } from '../logic/words.js';

/** `fitService`: the Fit manager's service, null when the page has none. The app never calls it before the first turn that offers tools. */
export type AppEve = { ai: AiNamespace; dataapi: DataApiNamespace | null; storage: unknown; fitService?: FitPort | null; industryService?: IndustryPort | null };
/** A chat item as the page holds it: `rev` changes with every edit (the view redraws what changed); `streaming` and `live` are states of the page, never stored. */
export type VItem = { item: ChatItem; rev: number; streaming: boolean; live: boolean; loaded?: true };
/** A history failure the user reads: `quota` (the browser has no room) or `failed`, by the operation. */
export type Fault = { state: 'quota' | 'failed'; op: HistOp; message: string };
/** `limitsMs`: how long `askRounds` waits for `ai.limits()` (LIMITS_MS by default; tests pass a short one). */
export type AppOptions = { now?: () => number; newId?: () => string; streams?: AiStreams; limitsMs?: number };

/**
 * The longest wait for `ai.limits()`. The host answers it from memory at once; a host that never answers (a page whose port is gone, a host
 * without the method that drops the call) must not hold an ask: after this long the ask runs with the fallback, as for a failed call.
 */
export const LIMITS_MS = 2000;

/** What a request keeps free for the answer: the host's default maxTokens. */
const RESERVE = 4096;
/** The id of the host provider that runs the EVE tools itself through MCP (the host's fixed claude-cli entry id; the plugin API has no provider kind). */
const TOOLS_OF_PROVIDER = 'claude-cli';

type Run = { id: number; ctl: AbortController; v: VItem; cleaner: TextCleaner };

const randomId = (): string => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
function fault(e: unknown, op: HistOp): Fault {
  if (e instanceof HistoryError) return { state: e.code, op, message: e.message };
  return { state: 'failed', op, message: op === 'read' ? 'The history could not be read.' : op === 'save' ? 'The history could not be saved.' : 'The history could not be changed.' };
}

export class MainApp {
  private streams: AiStreams;
  /**
   * The replies of one ask, from `ai.limits()` (Settings > AI). A host without it, a failed call or an unknown value gives `fallback` (12 by default).
   * A Claude Code reply passes 1 (the setting is any whole number 1 to 30), the smallest grant the host mints, so a failed read never counts more turns than the reply grant pays for.
   * The read is bounded (`limitsMs`, LIMITS_MS by default): no answer in that time is a failed read.
   */
  async askRounds(fallback: number = ASK_ROUNDS_DEFAULT): Promise<number> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_res, rej) => { timer = setTimeout(() => rej(new Error('ai.limits() did not answer')), this.limitsMs); });
      const r = await Promise.race([this.eve.ai.limits(), late]);
      const n = r !== null && typeof r === 'object' ? (r as { turnsPerAsk?: unknown }).turnsPerAsk : undefined;
      return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 30 ? n : fallback;
    } catch { return fallback; } finally { clearTimeout(timer); }
  }
  private readonly limitsMs: number;
  /** The page's stream router, for the ask runner (it opens streams of its own beside the chat's). */
  get aiStreams(): AiStreams { return this.streams; }
  private now: () => number;
  private newId: () => string;
  private listeners = new Set<() => void>();
  private conv: Conversation;
  private run: Run | null = null;
  private runSeq = 0;
  private saving: Promise<void> = Promise.resolve();
  /** Conversations a save failed for, by id: the newest version in memory and why. They survive leaving the conversation and are saved again later. */
  private unsaved = new Map<string, { conv: Conversation; fault: Fault }>();
  /** Ids deleted or cleared: a save queued before the delete must not bring them back. Ids are fresh, so an id never comes back; a failed delete takes its ids out again. */
  private gone = new Set<string>();
  private openSeq = 0;
  private refreshing: Promise<void> | null = null;
  private fit: FitTools;
  private industry: IndustryTools;
  /** Per conversation id: the ordinal of the user message of the turn that first used character data in this page (the stored form is found from its markers). */
  private charFrom = new Map<string, number>();
  /** Per conversation, every pilot that was shared while the page held character results. A pilot that leaves this set later takes the earlier character results out of what the next turns send, and they stay out. */
  private charPilots = new Map<string, Set<string>>();
  private charDropped = new Set<string>();
  /** True after a switch to Claude Code was refused, until the conversation changes. */
  private cliAttempt = false;
  /** Counts refused switches to Claude Code: the picker is drawn again each time, so the native select shows the provider that stays. */
  refusals = 0;

  vitems: VItem[] = [];
  list: ConversationMeta[] = [];
  listFault: Fault | null = null;
  providers: AiProviderInfo[] = [];
  /** The tools of the data API; null: none (no data API, tools() rejected, or an empty list). */
  tools: AiTool[] | null = null;
  /** dataapi.status().keyed; null: unknown (no data API, or the call failed). */
  keyed: boolean | null = null;
  /** Why the open conversation is not saved (the banner above the input); null when it is, or has nothing to save. */
  get saveFault(): Fault | null { return this.conv.items.length === 0 ? null : this.unsaved.get(this.conv.id)?.fault ?? null; }
  /** True once providers() has answered (or failed) at least once; before it the page does not claim "no provider". */
  ready = false;
  /** The text of the visually hidden status line. */
  status = '';
  private pick: { provider: string | null; model: string | null } = { provider: null, model: null };

  constructor(private eve: AppEve, private history: HistoryStore, o: AppOptions = {}) {
    this.streams = o.streams ?? new AiStreams(eve.ai);
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomId;
    this.limitsMs = o.limitsMs !== undefined && Number.isFinite(o.limitsMs) && o.limitsMs > 0 ? o.limitsMs : LIMITS_MS;
    this.fit = new FitTools(eve.fitService ?? null, this.now);
    this.industry = new IndustryTools(eve.industryService ?? null, this.now);
    this.conv = this.blank();
  }

  // ---- change notices -------------------------------------------------------------------------------------------------------------------------------------
  onChange(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit(): void { for (const fn of [...this.listeners]) fn(); }
  private touch(v: VItem): void { v.rev++; this.emit(); }

  // ---- what the view reads --------------------------------------------------------------------------------------------------------------------------------
  get running(): boolean { return this.run !== null; }
  get title(): string { return this.conv.items.length === 0 ? DEFAULT_TITLE : cleanLine(this.conv.title) || DEFAULT_TITLE; }
  get currentId(): string | null { return this.conv.items.length === 0 ? null : this.conv.id; }
  get noProvider(): boolean { return this.ready && this.providers.length === 0; }
  /** The provider that runs the EVE tools itself (Claude Code against the MCP endpoint): the page offers it no tool list and does not wait for the data API. */
  private ownTools(p: AiProviderInfo | null, m: AiModelInfo | null): boolean { return p !== null && p.id === TOOLS_OF_PROVIDER && m !== null && m.tools; }
  provider(): AiProviderInfo | null {
    const p = this.providers;
    return p.find((x) => x.id === this.pick.provider) ?? p.find((x) => x.isDefault) ?? p[0] ?? null;
  }
  model(): AiModelInfo | null {
    const p = this.provider();
    if (p === null) return null;
    return p.models.find((m) => m.id === this.pick.model) ?? p.models.find((m) => m.id === p.defaultModel) ?? p.models[0] ?? null;
  }
  /** "No data API": the namespace is absent, or tools() rejected or gave no tool. Not claimed before the first answer of the host. */
  get noData(): boolean { return this.ready && (this.eve.dataapi === null || this.tools === null); }
  /** The warning under the pickers: the model has no tools, else the session has no data API. */
  warning(): 'no_tools' | 'no_data' | null {
    const m = this.model();
    if (m !== null && !m.tools) return 'no_tools';
    if (this.ownTools(this.provider(), m)) return null;
    return this.noData ? 'no_data' : null;
  }
  /** The conversation used character data and must not go to Claude Code (which runs its own tools and cannot be kept from the data API): the notice shows. */
  get usedCharacterData(): boolean { return this.conv.characterSeen === true || characterSeen(this.conv.messages); }
  get cliRefused(): boolean { return this.usedCharacterData && (this.provider()?.id === TOOLS_OF_PROVIDER || this.cliAttempt); }
  canSend(text: string): boolean { return this.run === null && text.trim() !== '' && this.model() !== null && !(this.usedCharacterData && this.provider()?.id === TOOLS_OF_PROVIDER); }
  canNew(): boolean { return this.run === null && this.conv.items.length > 0; }
  canClear(): boolean { return this.run === null && this.list.length > 0; }
  /** Try again: on the last item only, when it is a failed answer (not "too long") or a user message that never got an answer. */
  canRetry(): boolean {
    if (this.run !== null || this.model() === null || (this.usedCharacterData && this.provider()?.id === TOOLS_OF_PROVIDER)) return false;
    const last = this.vitems.at(-1)?.item;
    if (last === undefined) return false;
    if (last.role === 'user') return true;
    return last.state === 'error' && !(last.error?.code === 'not_started' && last.error.message === TOO_LONG);
  }

  // ---- start and the host's state -------------------------------------------------------------------------------------------------------------------------
  async start(): Promise<void> {
    await Promise.all([this.reloadList(), this.refreshEnvironment()]);
  }

  /** providers(), the tools and the key state again. Called at start, when the page is shown or focused, before Try again and on Check again. */
  refreshEnvironment(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const p = this.doRefresh().finally(() => { this.refreshing = null; });
    this.refreshing = p;
    return p;
  }
  /** providers() alone (local IPC): for the ask service, which must not wait for the data API. A failed read keeps the last answer. */
  async refreshProviders(): Promise<void> {
    const providers = await this.eve.ai.providers().then((x) => x, () => undefined);
    if (providers !== undefined) this.providers = providers;
    this.ready = true;
    this.reconcilePick();
    this.emit();
  }
  private async doRefresh(): Promise<void> {
    const d = this.eve.dataapi;
    const [providers, tools, keyed] = await Promise.all([
      this.eve.ai.providers().then((x) => x, () => undefined),
      d === null ? Promise.resolve(null) : d.tools().then((x) => x, () => null),
      d === null ? Promise.resolve(null) : d.status().then((s) => s.keyed, () => null),
    ]);
    if (providers !== undefined) this.providers = providers;
    this.tools = tools !== null && tools.length > 0 ? tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) : null;
    this.keyed = keyed;
    this.ready = true;
    this.reconcilePick();
    this.emit();
  }
  private reconcilePick(): void {
    const p = this.provider(), m = this.model();
    this.pick = { provider: p?.id ?? null, model: m?.id ?? null };
  }
  setProvider(id: string): void {
    if (this.run !== null || !this.providers.some((p) => p.id === id)) return;
    if (id === TOOLS_OF_PROVIDER && this.usedCharacterData) { this.cliAttempt = true; this.refusals++; this.emit(); return; }
    this.cliAttempt = false;
    this.pick = { provider: id, model: null };
    this.reconcilePick();
    this.emit();
  }
  setModel(id: string): void {
    if (this.run !== null) return;
    this.pick = { provider: this.pick.provider, model: id };
    this.reconcilePick();
    this.emit();
  }
  /** Writes the status line (the view announces Copied here). */
  announce(text: string): void { this.status = text; this.emit(); }

  // ---- the list -------------------------------------------------------------------------------------------------------------------------------------------
  async reloadList(): Promise<void> {
    try { this.list = await this.history.list(); this.listFault = null; } catch (e) { this.listFault = fault(e, 'read'); }
    this.emit();
  }

  async open(id: string): Promise<void> {
    if (this.run !== null) return;
    if (id === this.conv.id && this.unsaved.has(id)) return; // the screen already holds the newest version; the kept copy may be older while a save runs
    const seq = ++this.openSeq; // only the latest open (or a later New / delete) may apply
    const kept = this.unsaved.get(id);
    let c: Conversation | null;
    if (kept !== undefined) c = structuredClone(kept.conv); // a conversation that could not be saved: the memory holds the newest version
    else {
      try { c = await this.history.get(id); } catch (e) { if (seq === this.openSeq) { this.listFault = fault(e, 'read'); this.emit(); } return; }
    }
    if (seq !== this.openSeq || this.run !== null) return;
    if (c === null) { await this.reloadList(); return; }
    this.cliAttempt = false;
    this.conv = c;
    this.vitems = c.items.map((item) => ({ item, rev: 0, streaming: false, live: false, loaded: true }));
    this.pick = { provider: c.provider, model: c.model }; // if either is no longer offered, the defaults show
    this.reconcilePick();
    this.status = '';
    this.emit();
  }

  newConversation(): void {
    if (!this.canNew()) return;
    this.reset();
    this.emit();
  }

  /** Deletes one conversation; true when it is gone. A delete that succeeds saves a conversation that was waiting for room. */
  async deleteConversation(id: string): Promise<boolean> {
    if (this.run !== null) return false;
    const was = this.unsaved.get(id);
    this.unsaved.delete(id); // before the await: a queued retry must not save it again
    this.gone.add(id);
    try { await this.saving; await this.history.remove(id); } catch (e) { // saves already running finish first, so none lands after the delete
      this.gone.delete(id);
      if (was !== undefined && !this.unsaved.has(id)) this.unsaved.set(id, was); // nothing was deleted
      this.listFault = fault(e, 'change'); this.emit(); return false; }
    this.listFault = null;
    this.list = this.list.filter((m) => m.id !== id);
    if (this.conv.id === id) this.reset();
    await this.retryUnsaved('quota'); // the delete made room
    this.emit();
    return true;
  }

  async clearAll(): Promise<boolean> {
    if (this.run !== null) return false;
    const was = new Map(this.unsaved);
    const ids = [...was.keys(), ...this.list.map((m) => m.id), this.conv.id].filter((id) => !this.gone.has(id));
    for (const id of ids) this.gone.add(id);
    this.unsaved.clear();
    try { await this.saving; await this.history.clear(); } catch (e) { // saves already running finish first, so none lands after the clear
      for (const id of ids) this.gone.delete(id);
      for (const [id, u] of was) if (!this.unsaved.has(id)) this.unsaved.set(id, u); // nothing was cleared
      this.listFault = fault(e, 'change'); this.emit(); return false; }
    this.listFault = null;
    this.list = [];
    this.reset();
    this.emit();
    return true;
  }

  /** Saves again the conversations waiting in memory for the given reason: `quota` after a delete made room, `failed` with the next save. */
  private retryUnsaved(only: 'quota' | 'failed', except?: string): Promise<void> {
    const ids = [...this.unsaved].filter(([id, u]) => u.fault.state === only && id !== except).map(([id]) => id);
    if (ids.length === 0) return this.saving;
    this.saving = this.saving.then(async () => {
      for (const id of ids) {
        const u = this.unsaved.get(id);
        if (u !== undefined) await this.persist(id === this.conv.id && this.conv.items.length > 0 ? this.snapshot() : u.conv);
      }
    });
    return this.saving;
  }

  // ---- the open conversation ------------------------------------------------------------------------------------------------------------------------------
  private blank(): Conversation {
    const t = this.now();
    return { id: this.newId(), title: DEFAULT_TITLE, createdAt: t, updatedAt: t, provider: null, model: null, items: [], messages: [] };
  }
  private reset(): void { this.cliAttempt = false; this.openSeq++; this.conv = this.blank(); this.vitems = []; this.status = ''; }

  /** What is stored: the items that have an answer or are the user's, never the answer being written. */
  private snapshot(): Conversation {
    const live = this.run?.v.item;
    const c = this.conv;
    // A character-class fit result, and from that turn on the model's own words, stay in this page's memory and never reach the history.
    const items = c.items.filter((i) => i !== live);
    const found = firstCharacterTurn(c.messages, c.characterSeen === true);
    const mem = this.charFrom.get(c.id);
    const from = found === null ? mem ?? null : mem === undefined ? found : Math.min(found, mem);
    if (from !== null) this.charFrom.set(c.id, from); // the boundary stays where it was first decided, also when it came from the flag alone
    if (from === null) return structuredClone({ ...c, items, messages: withholdCharacter(c.messages) });
    let users = -1;
    const kept = items.map((i) => {
      if (i.role === 'user') { users++; return i; }
      return users >= from && i.text !== '' ? { ...i, text: WITHHELD_TEXT } : i;
    });
    return structuredClone({ ...c, characterSeen: true as const, items: kept, messages: withholdFrom(c.messages, from) });
  }
  private queueSave(): Promise<void> {
    if (this.conv.items.length === 0) return this.saving;
    const snap = this.snapshot();
    this.saving = this.saving.then(() => this.persist(snap));
    void this.retryUnsaved('failed', snap.id); // a conversation left behind by a failed save gets another try with this one
    return this.saving;
  }
  private async persist(c: Conversation): Promise<void> {
    if (this.gone.has(c.id)) return; // deleted after this save was queued
    try {
      await this.history.put(c);
      this.unsaved.delete(c.id);
      this.list = [...this.list.filter((m) => m.id !== c.id), meta(c)].sort(newestFirst).slice(0, HISTORY_LIMITS.conversations);
    } catch (e) {
      this.unsaved.set(c.id, { conv: c, fault: fault(e, 'save') });
    }
    this.emit();
  }
  /** Resolves when every save queued so far has finished. */
  idle(): Promise<void> { return this.saving; }

  // ---- sending --------------------------------------------------------------------------------------------------------------------------------------------
  /** Sends a message. `started` is false when nothing was sent (empty text, no model, an answer is being written). `done` resolves when the answer is over and saved. */
  send(text: string): { started: boolean; done: Promise<void> } {
    const content = cleanMessage(text).trim();
    if (!this.canSend(content)) return { started: false, done: Promise.resolve() };
    const c = this.conv;
    if (c.items.length === 0) {
      c.createdAt = this.now();
      c.title = cleanLine(titleFrom(content)) || DEFAULT_TITLE;
    }
    const user: ChatItem = { role: 'user', text: content, tools: [], state: 'done', notices: [] };
    c.items.push(user);
    this.vitems.push({ item: user, rev: 0, streaming: false, live: false });
    c.messages.push({ role: 'user', content });
    return { started: true, done: this.begin() };
  }

  /** Try again: the providers are read again first, the failed answer is dropped, the messages are cut back to the last user message and the answer is asked again. */
  async retry(): Promise<void> {
    if (!this.canRetry()) return;
    const open = this.conv;
    const m0 = this.model();
    if (m0 !== null && (!m0.tools || this.ownTools(this.provider(), m0))) void this.refreshEnvironment(); else await this.refreshEnvironment(); // a model without tools does not wait for the data API (the click's gesture credit lasts 1 s)
    if (this.conv !== open || !this.canRetry()) return; // another conversation was opened meanwhile
    const last = this.conv.items.at(-1)!;
    if (last.role === 'assistant') { this.conv.items.pop(); this.vitems.pop(); }
    const user = this.conv.items.at(-1)!; // always a user item: an assistant item follows one
    let at = -1;
    for (let i = this.conv.messages.length - 1; i >= 0; i--) if (this.conv.messages[i].role === 'user') { at = i; break; }
    this.conv.messages = at < 0 ? [{ role: 'user', content: user.text }] : this.conv.messages.slice(0, at + 1);
    this.emit();
    await this.begin();
  }

  /** Starts the answer for the last user item. */
  private begin(): Promise<void> {
    const provider = this.provider()!, model = this.model()!;
    const c = this.conv;
    for (const v of this.vitems) v.live = false; // a newer item ends the alert of an older one
    c.provider = provider.id; c.model = model.id;
    c.updatedAt = this.now();
    const item: ChatItem = { role: 'assistant', text: '', tools: [], state: 'done', notices: [] };
    const v: VItem = { item, rev: 0, streaming: true, live: false };
    c.items.push(item);
    this.vitems.push(v);
    const run: Run = { id: ++this.runSeq, ctl: new AbortController(), v, cleaner: new TextCleaner() };
    this.run = run;
    this.status = W.writingStatus;
    void this.queueSave(); // the user's message is stored at once; the answer follows when it is over
    this.emit();
    return this.drive(run, provider, model);
  }

  private async drive(run: Run, provider: AiProviderInfo, model: AiModelInfo): Promise<void> {
    const { v } = run, item = v.item, c = this.conv;
    // The list may have failed before; the host caches a good one. A model without tools never uses it, so it is not waited for (the data API can take 30 s, and a Claude Code turn
    // needs the click's gesture credit, which lasts 1 s): the refresh runs on its own.
    const own = this.ownTools(provider, model);
    if (this.tools === null && this.eve.dataapi !== null) { if (model.tools && !own) await this.refreshEnvironment(); else void this.refreshEnvironment(); }
    if (this.run !== run) return; // stopped while waiting
    const data = this.eve.dataapi !== null && this.tools !== null ? this.eve.dataapi : null;
    // The Fit manager's tools, fetched now and not at start. Claude Code runs tools of its own (the Fit tools are not offered to it yet); a model without tools offers none.
    const fitLoad = model.tools && !own && this.fit.present ? await this.fit.load(new Set([...(this.tools ?? []).map((t) => t.name), ...HUB_NAMES])) : null;
    if (this.run !== run) return; // stopped while the pack was loading
    if (fitLoad?.notice === true) this.addNotice(item, 'fit_unavailable');
    const fitTools = fitLoad?.tools ?? [];
    const convId = c.id;
    const fit = fitTools.length > 0 ? { tools: fitTools, call: (tool: string, args: Record<string, unknown>) => this.fitCall(convId, tool, args) } : null;
    // Industry's tools, the same way (not under Claude Code either, like Fit's). Its names may not take a data, hub or Fit tool's name.
    const industryLoad = model.tools && !own && this.industry.present ? await this.industry.load(new Set([...(this.tools ?? []).map((t) => t.name), ...HUB_NAMES, ...fitTools.map((t) => t.name)])) : null;
    if (this.run !== run) return; // stopped while the pack was loading
    if (industryLoad?.notice === true) this.addNotice(item, 'industry_unavailable');
    const industryTools = industryLoad?.tools ?? [];
    const industry: PackCaller | null = industryTools.length > 0
      ? { tools: industryTools, call: (tool, args) => this.industry.call(tool, args), libraryOnly: true, unavailable: { notice: 'industry_unavailable', text: 'Industry tools are not available now.' } } : null;
    const useTools = model.tools && (data !== null || own || fit !== null || industry !== null);
    // Claude Code gets the cached overview as quoted data. Never awaited: the click's gesture credit lasts 1 s.
    if (own) void this.fit.prefetchContext();
    const system = systemPrompt({ tools: useTools, fit: fit !== null ? { domainNote: fitLoad!.domainNote } : null, industry: industry !== null ? { domainNote: industryLoad!.domainNote } : null, overview: own ? this.fit.contextText() : null });
    const offered = useTools && !own ? [...(data !== null ? this.tools! : []), ...fitTools, ...industryTools] : [];
    const fixedBytes = textBytes(system) + textBytes(JSON.stringify(offered)) + textBytes(provider.id) + textBytes(model.id);
    if (characterSeen(c.messages)) c.characterSeen = true;
    const base = c.messages;
    // A share that ended while the page held character results: they are not sent again, the withheld stand-ins go in their place (as after a reopen). The page keeps its copy.
    let sendable = base;
    let withholdNow = false;
    if (c.characterSeen !== true && fit !== null) {
      // The pilots shared when the turn starts are the ones whose data this turn may read: remember them, so a switch-off after it is seen.
      const now = await this.fit.sharedRefs();
      const seen = this.charPilots.get(c.id) ?? new Set<string>();
      for (const r of now) seen.add(r);
      this.charPilots.set(c.id, seen);
      if (this.run !== run) return;
    }
    if (c.characterSeen === true) {
      // Switching a pilot off takes that pilot's earlier results out of the turns that follow (privacy first): the results do not say which pilot they came from, so every
      // character result before the switch goes (as it does when nobody is shared), and they stay out when the pilot is switched on again.
      const now = await this.fit.sharedRefs();
      const seen = this.charPilots.get(c.id) ?? new Set<string>();
      if (now.length === 0 || [...seen].some((r) => !now.includes(r))) this.charDropped.add(c.id);
      for (const r of now) seen.add(r);
      this.charPilots.set(c.id, seen);
      withholdNow = this.charDropped.has(c.id);
    }
    if (c.characterSeen === true && withholdNow) {
      if (this.run !== run) return;
      const found = firstCharacterTurn(base, true), mem = this.charFrom.get(c.id);
      const from = found === null ? mem ?? null : mem === undefined ? found : Math.min(found, mem);
      if (from !== null) { this.charFrom.set(c.id, from); sendable = withholdFrom(base, from); }
    }
    if (this.run !== run) return;
    const trimmed = trimToContext(sendable, model.maxContext, RESERVE, { fixedBytes });
    if (trimmed.dropped > 0) this.addNotice(item, 'trimmed');
    this.touch(v);

    let result: { messages: AiMessage[]; end: string } | null = null;
    try {
      result = await runConversation({
        streams: this.streams, data, provider: provider.id, model, system, history: trimmed.messages, tools: own ? [] : this.tools ?? [], providerRunsTools: own, fit, packs: industry !== null ? [industry] : [], characterSeen: c.characterSeen === true, onCharacterSeen: () => { // also fires for a result that arrives after Stop: fail-safe, the flag only ever makes the conversation stricter
         c.characterSeen = true; if (!this.charFrom.has(c.id)) this.charFrom.set(c.id, Math.max(0, c.messages.filter((m) => m.role === 'user').length - 1)); },
        onTurn: (t) => { if (this.run === run) this.onTurn(run, t); }, signal: run.ctl.signal,
      });
    } catch { result = null; }
    if (this.run !== run) return; // Stop released this item: the loop's messages count for nothing
    // The pilots shared when the turn ends are added to the set too: one that was switched on during the turn (the share gate) may have been read in it.
    if (c.characterSeen === true && fit !== null) {
      const endShared = await this.fit.sharedRefs();
      const seenNow = this.charPilots.get(c.id) ?? new Set<string>();
      for (const r of endShared) seenNow.add(r);
      this.charPilots.set(c.id, seenNow);
      if (this.run !== run) return;
    }

    const tail = run.cleaner.end();
    if (tail !== '') item.text += tail;
    if (result === null || (result.end === 'error' && item.error === undefined)) item.error = { code: 'not_started', message: START_FAILED_OTHER };
    // The model's own words go back to it as the page shows them: cleaned, like the text of a stopped answer.
    if (result !== null) c.messages = [...base, ...result.messages.slice(trimmed.messages.length).map((m) => (m.role === 'assistant' ? { ...m, content: cleanMessage(m.content) } : m))];
    item.state = item.error !== undefined ? 'error' : result?.end === 'aborted' ? 'stopped' : 'done';
    v.streaming = false;
    v.live = item.state === 'error';
    this.run = null;
    this.status = item.state === 'error' ? '' : W.finished;
    c.updatedAt = this.now();
    this.touch(v);
    const code = item.error?.code;
    if (code === 'no_provider' || code === 'model_unsupported') void this.refreshEnvironment();
    await this.queueSave();
  }

  /** Adds the pilots shared now to the conversation's set. No Fit, a refusal, a failure or an odd answer reads as nothing shared: nothing is added. */
  private async notePilots(convId: string): Promise<void> {
    const now = await this.fit.sharedRefs();
    if (now.length === 0) return;
    const seen = this.charPilots.get(convId) ?? new Set<string>();
    for (const r of now) seen.add(r);
    this.charPilots.set(convId, seen);
  }

  /**
   * One Fit tool call of a turn. A pilot shared while the tool runs may be read by it, so the pilots shared just before the call and when it answers join the
   * conversation's set: also when the turn then ends by Stop, when the answer comes after Stop, and when the pilot is switched on and off again within the turn.
   */
  private async fitCall(convId: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
    await this.notePilots(convId);
    try { return await this.fit.call(tool, args); } finally { await this.notePilots(convId); }
  }

  private addNotice(item: ChatItem, code: Notice): void { if (!item.notices.includes(code)) item.notices.push(code); }

  private onTurn(run: Run, t: Turn): void {
    const { v } = run, item = v.item;
    switch (t.kind) {
      case 'text': item.text += run.cleaner.push(t.delta); break;
      case 'tool': item.tools.push({ tool: t.tool, ok: t.ok, ...(t.reason !== undefined ? { reason: t.reason } : {}), ...(t.notRun ? { notRun: true as const } : {}), attribution: t.attribution }); break;
      case 'notice': this.addNotice(item, t.code); if (t.code === 'quota') void this.refreshKeyed(); break;
      case 'error': item.error = { code: t.code, message: t.message }; break;
      case 'usage': return; // no token counts or costs in the chat
    }
    this.touch(v);
  }
  private async refreshKeyed(): Promise<void> {
    const d = this.eve.dataapi;
    if (d === null) return;
    try { this.keyed = (await d.status()).keyed; this.emit(); } catch { /* the notice keeps the text for an unknown key state */ }
  }

  /** Stop: the item is released at once and keeps its text and steps; the composer is usable at once. */
  stop(): void {
    const run = this.run;
    if (run === null) return;
    this.run = null; // from here every Turn and the return of the stopped loop are ignored
    run.ctl.abort();
    const { v } = run, item = v.item;
    const tail = run.cleaner.end();
    if (tail !== '') item.text += tail;
    item.state = 'stopped';
    v.streaming = false;
    v.live = false;
    const c = this.conv;
    if (c.characterSeen === true) void this.notePilots(c.id);   // the end-of-turn union that a stopped turn skips (drive returns before it)
    c.messages = item.text === '' ? c.messages : [...c.messages, { role: 'assistant', content: item.text }];
    c.updatedAt = this.now();
    this.status = W.stoppedStatus;
    this.touch(v);
    void this.queueSave();
  }
}
