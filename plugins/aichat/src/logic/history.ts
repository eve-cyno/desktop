// What the plugin keeps of a conversation, and the stores that keep it. Plugin data only: no ESI or character data is ever stored here.
// Data tool results live in `messages` as the model saw them, capped by the tool loop. Once a conversation has used a character-class result of the Fit manager, the
// history keeps none of it and nothing derived from it: that result and, from that turn on, the model's own text (messages and items) and its tool-call arguments are
// replaced by a fixed withheld text before saving (app.ts `snapshot`, toolloop.ts `withholdFrom`); the conversation carries a `characterSeen` flag instead.
// `items` carry only the tool NAME, ok flag and attribution.
import type { AiErrorCode, AiMessage, DataApiAttribution } from '@eve-cyno/plugin-api';
import type { Notice, StepReason } from './toolloop.js';

export type ChatItem = {
  role: 'user' | 'assistant'; text: string;
  /** One tool call. `reason`: why a failed step has no result (absent in older entries: they read "No result" only). `notRun`: the call never ran (see toolloop.ts). */
  tools: { tool: string; ok: boolean; reason?: StepReason; notRun?: true; attribution: DataApiAttribution[] }[];
  state: 'done' | 'stopped' | 'error';
  /** `not_started` is a request the host refused to open (see toolloop.ts). */
  error?: { code: AiErrorCode | 'not_started'; message: string };
  notices: Notice[];
};
export type Conversation = {
  id: string; title: string; createdAt: number; updatedAt: number; provider: string | null; model: string | null;
  items: ChatItem[]; messages: AiMessage[];
  /** True once a character-class fit result was in the conversation (a flag, no data): the data tools stay withheld for the rest of it, also after a reopen. */
  characterSeen?: true;
};
export type ConversationMeta = Pick<Conversation, 'id' | 'title' | 'updatedAt'>;

export interface HistoryStore {
  /** Newest first: `updatedAt` descending, equal ones by `id` descending. */
  list(): Promise<ConversationMeta[]>;
  get(id: string): Promise<Conversation | null>;
  /** Stores a copy. Beyond HISTORY_LIMITS.conversations the oldest by `updatedAt` (the one `list` would put last) are dropped, in the same step. */
  put(c: Conversation): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

export const HISTORY_LIMITS = { conversations: 200 };

/**
 * What a store rejects with. The message is one short fixed sentence (never the browser's own text).
 * `quota`: the browser has no room left; nothing was changed. The caller shows the message and may offer to delete old conversations.
 */
export class HistoryError extends Error {
  constructor(readonly code: 'quota' | 'failed', message: string) { super(message); this.name = 'HistoryError'; }
}

export const meta = (c: Conversation): ConversationMeta => ({ id: c.id, title: c.title, updatedAt: c.updatedAt });

/** The order of `list`: newest first. The reverse of this is the order in which `put` drops. */
export const newestFirst = (a: ConversationMeta, b: ConversationMeta): number => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

export class MemoryHistory implements HistoryStore {
  private rows = new Map<string, Conversation>();

  async list(): Promise<ConversationMeta[]> { return [...this.rows.values()].map(meta).sort(newestFirst); }
  async get(id: string): Promise<Conversation | null> { const c = this.rows.get(id); return c ? structuredClone(c) : null; }
  async put(c: Conversation): Promise<void> {
    this.rows.set(c.id, structuredClone(c));
    const excess = this.rows.size - HISTORY_LIMITS.conversations;
    if (excess > 0) for (const m of [...this.rows.values()].map(meta).sort(newestFirst).slice(-excess)) this.rows.delete(m.id);
  }
  async remove(id: string): Promise<void> { this.rows.delete(id); }
  async clear(): Promise<void> { this.rows.clear(); }
}

const TITLE_MAX = 60;
export const DEFAULT_TITLE = 'New conversation';

/** The first non-empty line, trimmed, at most 60 characters (a surrogate pair is never cut). */
export function titleFrom(firstUserText: string): string {
  const line = firstUserText.split(/\r\n|\r|\n/).map((l) => l.trim()).find((l) => l !== '');
  if (line === undefined) return DEFAULT_TITLE;
  if (line.length <= TITLE_MAX) return line;
  let cut = TITLE_MAX;
  const last = line.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut--;
  return line.slice(0, cut).trimEnd();
}
