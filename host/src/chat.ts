// The chat hub (API 1.5.0, namespace `eveCyno.chat`): cynod's `chat.line` events become per-page batches of `ChatLine`. Pure (no Electron). This is the one
// place that decides, for each page of each plugin:
//   - which lines it gets: only the channels its plugin picked, whatever the picks of another plugin keep open;
//   - whether it gets anything: `allowed` is read for every batch and fails closed;
//   - the batching (`Batcher`, as `gamelog`: 250 ms windows, at most 4 batches per second, the newest 500 lines, the rest counted in `dropped`).
// cynod has one client, the host, and one list: `chat.stream {channels}` carries the union of the picks of the plugins with a subscribed page. It is sent when
// the union changes and again after `cynod.started`, as the tail count does (taillease.ts).
// A line is never logged here: a failure carries a code and no name, no channel and no text.
//
// Known blind spot: cynod's sink queue is bounded and logs its overflow; `dropped` counts only the host's own batch cap.
import type { ChatBatch, ChatChannelState, ChatLine } from '@eve-cyno/plugin-api';
import { coded } from './errors';
import type { Answer } from './grants';
import { Batcher, REAL_TIMERS } from './gamelog';
import type { Timers } from './gamelog';

type Events = { on(event: string, fn: (data: unknown) => void): unknown };
type Source = { call<T>(method: string, params?: unknown): Promise<T> };
type Emit = (event: string, data: unknown) => void;
/** `<plugin id>#<page key>`, as the logs path spells it. */
export type PageKey = string;

export type ChatHubDeps = {
  events: Events;
  cynod: () => Source | undefined;
  /** The user's picks for a plugin; the host holds them, nothing a plugin says changes them. */
  picks: (pluginId: string) => string[];
  timers?: Timers;
  log?: (code: string) => void;
};

type Page = { pluginId: string; emit: Emit; allowed: () => boolean; picks: ReadonlySet<string>; batcher: Batcher<ChatLine, ChatBatch> };

// cynod counts characters and these count UTF-16 units, so a bound here is twice cynod's: one character is at most two units.
const CHANNEL_MAX = 200;
const SPEAKER_MAX = 256;
const TEXT_MAX = 2048;
const STATE_MAX = 4096;
const SEEN_MAX = 2000;
const MAX_TIME = 8.64e15; // the largest Date
const LINE_KEYS = 4;

const isName = (v: unknown, max: number): v is string => typeof v === 'string' && v !== '' && v.length <= max;
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_TIME;

/** Checks one `chat.line` from cynod and rebuilds it field by field. Null for anything else, extra keys included. */
export function pickLine(raw: unknown): ChatLine | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const { channel, at, speaker, text } = r;
  if (Object.keys(r).length !== LINE_KEYS || !isName(channel, CHANNEL_MAX) || !isName(speaker, SPEAKER_MAX) || !isTime(at)) return null;
  if (typeof text !== 'string' || text.length > TEXT_MAX) return null;
  return { channel, at, speaker, text };
}

function pickState(raw: unknown): ChatChannelState | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { channel, following, lastLineAt } = raw as Record<string, unknown>;
  if (!isName(channel, CHANNEL_MAX) || typeof following !== 'boolean') return null;
  if (lastLineAt !== null && lastLineAt !== undefined && !isTime(lastLineAt)) return null;
  return { channel, following, lastLineAt: lastLineAt ?? null };
}

/** Opens the picker and answers with the user's choice. */
export type ChannelAsk = (pluginId: string, seen: string[], picked: string[]) => Promise<Answer>;
const noGesture = () => coded('not_permitted', 'no user gesture');

/**
 * `chat.pickChannels`, in the order of `FilesService.withDialog`: the page, a credit held, a picker already up (`rate_limited`, the credit is kept), the credit spent, the
 * dialog. Only the host's dialog sees the channels seen in the logs, and the plugin learns the picks that result. A cancelled picker writes nothing and answers the current picks.
 */
export class ChannelPicker {
  private open = new Set<string>();

  constructor(private d: {
    credits: { has(pluginId: string): boolean; consume(pluginId: string): boolean };
    ask: ChannelAsk;
    cynod: () => Source | undefined;
    picks: (pluginId: string) => string[];
    save: (pluginId: string, list: string[]) => Promise<void>;
  }) {}

  /** A picker of the plugin is up or waiting: the plugin is not suspended under it. */
  busy(pluginId: string): boolean { return this.open.has(pluginId); }

  async pick(pluginId: string, page: 'main' | 'overlay'): Promise<string[]> {
    if (page !== 'main') throw coded('not_permitted', 'the picker belongs to the main page');
    if (!this.d.credits.has(pluginId)) throw noGesture();
    if (this.open.has(pluginId)) throw coded('rate_limited', 'the channel picker is already open');
    if (!this.d.credits.consume(pluginId)) throw noGesture();
    this.open.add(pluginId);
    try {
      const a = await this.d.ask(pluginId, await this.seen(), this.d.picks(pluginId));
      if (a.decision === 'allow' && a.channels !== undefined) await this.d.save(pluginId, a.channels);
      return this.d.picks(pluginId);
    } finally { this.open.delete(pluginId); }
  }

  /** A failed listing leaves the list empty: the user can still type a name. */
  private async seen(): Promise<string[]> {
    try {
      const raw = await this.d.cynod()?.call<unknown>('chat.channels');
      return Array.isArray(raw) ? raw.slice(0, SEEN_MAX).filter((n): n is string => isName(n, CHANNEL_MAX)) : [];
    } catch { return []; }
  }
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export class ChatHub {
  private pages = new Map<PageKey, Page>();
  private timers: Timers;
  /** What cynod is known to stream. A fresh (or restarted) cynod streams nothing. */
  private sent: string[] = [];
  private generation = 0;
  private busy = false;
  private waiters: (() => void)[] = [];

  constructor(private d: ChatHubDeps) {
    this.timers = d.timers ?? REAL_TIMERS;
    d.events.on('chat.line', data => { try { this.onLine(data); } catch { /* one bad line never stops the stream (and carries no name) */ } });
    d.events.on('cynod.started', () => {
      this.generation++; // a send that was in flight reached the old process or none
      this.sent = [];
      void this.sync();
    });
  }

  /**
   * Starts (or replaces) delivery to `page`. `allowed` is read for every batch. The page holds the plugin awake from here, also with no picks: the user can pick
   * later. Resolves once cynod has the union, or once the send failed or cynod is absent; it never rejects for that (retried on the next change or restart).
   */
  subscribe(page: PageKey, pluginId: string, emit: Emit, allowed: () => boolean): Promise<void> {
    if (!page.startsWith(pluginId + '#')) throw coded('bad_params', 'page key');
    this.pages.get(page)?.batcher.stop();
    const st: Page = {
      pluginId, emit, allowed, picks: new Set(this.picksOf(pluginId)),
      batcher: new Batcher(b => this.deliver(st, b), this.timers, (lines, dropped) => ({ lines, dropped })),
    };
    this.pages.set(page, st);
    return this.sync();
  }

  holds(pluginId: string): boolean {
    for (const st of this.pages.values()) if (st.pluginId === pluginId) return true;
    return false;
  }

  /** The page went away: what is pending is discarded. Idempotent. */
  forgetPage(page: PageKey): void {
    const st = this.pages.get(page);
    if (!st) return;
    st.batcher.stop();
    this.pages.delete(page);
    void this.sync();
  }

  /** The plugin stopped, was unloaded or lost its grant: every page of it ends. Idempotent. */
  forget(pluginId: string): void {
    let any = false;
    for (const [page, st] of [...this.pages]) {
      if (st.pluginId !== pluginId) continue;
      st.batcher.stop();
      this.pages.delete(page);
      any = true;
    }
    if (any) void this.sync();
  }

  /** The user changed the picks: pages read them again at once, cynod gets the new union, and only then do pages hear about it, so a `state()` they call in answer knows the new picks. */
  picksChanged(pluginId: string): void {
    const picks = this.picksOf(pluginId);
    const pages = [...this.pages.values()].filter(st => st.pluginId === pluginId);
    for (const st of pages) st.picks = new Set(picks);
    void this.sync().then(() => {
      for (const st of pages) {
        if (![...this.pages.values()].includes(st)) continue;   // the page ended while cynod answered
        try { st.emit('chat.channelsChanged', [...picks]); } catch { /* a dead page must not stop the others */ }
      }
    });
  }

  /** One entry per pick of the plugin, whatever else cynod streams. A pick cynod has no entry for is not followed. */
  async state(pluginId: string): Promise<ChatChannelState[]> {
    const picks = this.picksOf(pluginId);
    if (picks.length === 0) return [];
    const c = this.d.cynod();
    if (!c) throw coded('unavailable', 'chat is not available');
    await this.sync();   // a page asks every so often, and a union that failed to reach cynod is sent again here
    const raw = await c.call<unknown>('chat.state');
    const known = new Map<string, ChatChannelState>();
    for (const it of Array.isArray(raw) ? raw.slice(0, STATE_MAX) : []) {
      const s = pickState(it);
      if (s) known.set(s.channel, s);
    }
    return picks.map(channel => known.get(channel) ?? { channel, following: false, lastLineAt: null });
  }

  /** A picks source that fails means no picks. */
  private picksOf(pluginId: string): string[] {
    try { return [...this.d.picks(pluginId)]; } catch { return []; }
  }

  private onLine(data: unknown): void {
    if (this.pages.size === 0) return;
    const l = pickLine(data);
    if (!l) return;
    for (const st of this.pages.values()) if (st.picks.has(l.channel)) st.batcher.push(l);
  }

  /** The last gate: the access rule of this moment and the picks of this moment. A batch that fails either leaves nothing behind. */
  private deliver(st: Page, b: ChatBatch): void {
    let ok = false;
    try { ok = st.allowed() === true; } catch { /* fails closed */ }
    if (!ok) return;
    const lines = b.lines.filter(l => st.picks.has(l.channel));
    if (lines.length === 0) return;
    try { st.emit('chat.lines', { lines, dropped: b.dropped }); } catch { /* a dead page must not stop the others */ }
  }

  private union(): string[] {
    const all = new Set<string>();
    const seen = new Set<string>();
    for (const st of this.pages.values()) {
      if (seen.has(st.pluginId)) continue;
      seen.add(st.pluginId);
      for (const p of st.picks) all.add(p);
    }
    return [...all].sort();
  }

  // One loop at a time, as TailLease: sends are serial, and a change made during a send goes out after it.
  private sync(): Promise<void> {
    return new Promise<void>(resolve => {
      this.waiters.push(resolve);
      if (!this.busy) { this.busy = true; void this.loop(); }
    });
  }

  private async loop(): Promise<void> {
    try {
      for (;;) {
        const u = this.union();
        if (sameList(u, this.sent)) return;
        const c = this.d.cynod();
        if (!c) { this.fail('unavailable'); return; }
        const gen = this.generation;
        try {
          await c.call<unknown>('chat.stream', { channels: u });
        } catch (e) {
          const code = (e as { code?: unknown } | null)?.code;
          this.fail(typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : 'error');
          return;
        }
        if (gen === this.generation) this.sent = u; // a restart meanwhile reset what cynod has: keep the reset
      }
    } finally {
      this.busy = false;
      const w = this.waiters;
      this.waiters = [];
      for (const f of w) f();
    }
  }

  private fail(code: string): void {
    try { this.d.log?.(code); } catch { /* a logger must not break the hub */ }
  }
}
