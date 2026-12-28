// Gesture credits (FC rule: one press, one focus change). A user gesture in a plugin's own page earns that plugin one credit; a call
// that moves window focus spends one. A credit lasts 1000 ms and a plugin holds at most 4, so a plugin cannot save presses up or
// move focus on its own timer. Pure (no Electron).
import { randomBytes } from 'node:crypto';
import type { AskTurns } from '../shared/hostui';
export type { AskTurns };

export const GESTURE_MS = 1000;
export const MAX_CREDITS = 4;

export class GestureCredits {
  private credits = new Map<string, number[]>(); // plugin id -> grant times, oldest first

  constructor(private now: () => number = Date.now) {}

  private fresh(pluginId: string): number[] {
    const t = this.now();
    const l = (this.credits.get(pluginId) ?? []).filter(at => t - at <= GESTURE_MS);
    if (l.length === 0) this.credits.delete(pluginId); else this.credits.set(pluginId, l);
    return l;
  }

  grant(pluginId: string): void {
    const l = this.fresh(pluginId);
    l.push(this.now());
    while (l.length > MAX_CREDITS) l.shift();
    this.credits.set(pluginId, l);
  }

  /** True when a credit is held, without spending it (a call checks this before it does any work). */
  has(pluginId: string): boolean { return this.fresh(pluginId).length > 0; }

  /** Spends the oldest live credit of this plugin; false when it has none. */
  consume(pluginId: string): boolean {
    const l = this.fresh(pluginId);
    if (l.length === 0) return false;
    l.shift();
    if (l.length === 0) this.credits.delete(pluginId);
    return true;
  }

  forget(pluginId: string): void { this.credits.delete(pluginId); }
}

// ---- gesture grants (plugin API 1.23.0) ----
//
// A built-in consumer's `services.call` with `gesture: 'grant'`, made within 1 s of a real press in its main page, hands the provider an opaque grant with
// that one call. The provider spends it, one unit per turn, on a provider that needs a user act (Claude Code: `ai.chat` with `gesture`). The host binds
// the grant to (consumer, holder = the provider that received the call, interface, method), mints one only for the calls in GRANT_METHODS, and bounds it: at
// most the holder's turns per ask (a whole number 1 to 30, Settings > AI, 12 by default; fixed at the mint), one open at a time, within GRANT_LIFE_MS of the mint (wall and monotonic
// clock), by the holder only. Anything that ends it (a newer grant of the pair, a revoke, the consumer's window closing, either page going away, an AI settings
// change, its call failing) is final, and it also kills the ticket of an act still on its way to a mint (GrantTicket). Tokens are 128-bit random, compared
// exactly, kept in this process only; nothing here logs.

/**
 * The turns one grant may pay for (one `ai.chat` each, charged at its start): the user's "Turns per ask" of the holder (AiSettingsStore.askTurnsOf), a whole
 * number from ASK_TURNS_MIN to ASK_TURNS_MAX. It equals the ask loop's rounds of AI Chat; a reply in the same ask mints a new grant. Frozen: no code can add a value.
 */
export const ASK_TURNS_MIN = 1;
export const ASK_TURNS_MAX = 30;
/** The turns per ask when the user set none (an absent `askTurns`, a 0.1.0 profile) or the value is not a whole number from ASK_TURNS_MIN to ASK_TURNS_MAX. */
export const ASK_TURNS_DEFAULT: AskTurns = 12;
/** Whether `v` is a whole number from ASK_TURNS_MIN to ASK_TURNS_MAX (the number itself: `'12'`, 12.5, 0, 31 or NaN is not). */
export const isAskTurns = (v: unknown): v is AskTurns => typeof v === 'number' && Number.isInteger(v) && v >= ASK_TURNS_MIN && v <= ASK_TURNS_MAX;
/** A grant's absolute lifetime from its mint, checked at each spend (a turn started in time runs to its own end). */
export const GRANT_LIFE_MS = 900_000;
/** Live grants in all (one per consumer/holder pair); the oldest goes first. */
export const GRANT_MAX = 8;
/** How many ended tokens are remembered for the refusal code (`ended`, `expired`, `spent`, `holder`); an older one reads `unknown`, still refused. */
const ENDED_MAX = 64;
/** The shape of a grant token. Anything else is never looked up. */
export const GRANT_TOKEN = /^ug_[0-9a-f]{32}$/;
/**
 * The calls a grant is for (interface -> methods): Fit's Ask and its Reply to AI Chat. Any other interface or method gets no grant, and `services.call` spends
 * no credit for it. A new entry is a security change: it lets one more call pay for Claude Code turns.
 * Frozen at runtime (a null-prototype object of frozen lists, not a Map: `Map.prototype.set` works on a frozen Map), so no code in the process, a test
 * included, can add an entry; a write throws in strict mode.
 */
export const GRANT_METHODS: Readonly<Record<string, readonly string[]>> = Object.freeze(Object.assign(Object.create(null) as Record<string, readonly string[]>, {
  'evecyno.aichat': Object.freeze(['askStart', 'askReply']),
}));
/** Whether a grant may be minted for this interface and method (GRANT_METHODS; own entries only, so `__proto__` or `constructor` is never one). */
export const grantable = (iface: string, method: string): boolean => Object.hasOwn(GRANT_METHODS, iface) && (GRANT_METHODS[iface] as readonly string[]).includes(method);
/** Tickets waiting for their mint at once (one per credited call in flight; the in-flight cap is 8 per consumer); past it the oldest dies. */
const TICKET_MAX = 64;

/** Why a spend was refused: never minted (or forgotten), another plugin's spend, ended (revoked, replaced, window closed, page gone, settings), past its life, out of turns, a turn already open. */
export type GrantRefusal = 'unknown' | 'holder' | 'ended' | 'expired' | 'spent' | 'busy';
export type GrantSpend = { ok: true; release(): void } | { ok: false; why: GrantRefusal };
/** The counter seam (selftests and the GUI test read it); counts only, never a token. `waiting`: tickets not yet minted or dropped. */
export type GrantCounts = { minted: number; spent: number; refused: Record<GrantRefusal, number>; live: number; waiting: number };

/** `seq`: the place in time of the act that minted it (its ticket's). `turns`: how many turns it pays for, read once at the mint (useTurns) and never changed. */
type Grant = { token: string; consumer: string; holder: string; iface: string; method: string; at: number; atMono: number; used: number; turns: number; open: boolean; seq: number };

/**
 * A credited act on its way to a mint. `services.call` takes it in the act's own turn, before its first await, for the provider the interface
 * resolves to then (the holder). Whatever would end a grant of its consumer, of its holder, of its pair (by an older act only) or all of them kills it
 * meanwhile, and a dead ticket mints nothing: an end can never be outrun by a call still waiting on the vault or on the provider's start. `seq`: the act's
 * place in time (see `mark`).
 */
export type GrantTicket = { readonly consumer: string; readonly holder: string; readonly dead: boolean; readonly seq: number };
type Ticket = { consumer: string; holder: string; dead: boolean; seq: number };

export class GestureGrants {
  private readonly live = new Map<string, Grant>(); // token -> grant, oldest mint first
  private readonly ended = new Map<string, Exclude<GrantRefusal, 'unknown' | 'busy'>>(); // token -> why it ended, oldest first, at most ENDED_MAX
  private readonly tickets = new Set<Ticket>(); // waiting for their mint, oldest first, at most TICKET_MAX
  private seq = 0;
  private readonly n: Omit<GrantCounts, 'live' | 'waiting'> = { minted: 0, spent: 0, refused: { unknown: 0, holder: 0, ended: 0, expired: 0, spent: 0, busy: 0 } };
  private readonly now: () => number;
  private readonly mono: () => number;
  private readonly random: (bytes: number) => Buffer;
  private turnsOf: (holder: string) => unknown = () => ASK_TURNS_DEFAULT;

  /** `now`: the wall clock; `mono`: a clock that never goes back (a grant expires when either one says its life is over). */
  constructor(o: { now?: () => number; mono?: () => number; random?: (bytes: number) => Buffer } = {}) {
    this.now = o.now ?? Date.now;
    this.mono = o.mono ?? (() => performance.now());
    this.random = o.random ?? randomBytes;
  }

  /**
   * Where a grant's turns come from: `f(holder)`, the holder's "Turns per ask" (main.ts wires AiSettingsStore.askTurnsOf). Without it every grant pays for
   * ASK_TURNS_DEFAULT. A value that is not a valid turns count (isAskTurns), or an `f` that throws, counts as ASK_TURNS_DEFAULT.
   * The rule: `f` is read once per mint, never at a spend. A change of the setting applies to the next grant; a live grant keeps the turns it was
   * minted with, up or down. Settings > AI ends the holder's grants when its turns change (ai.plugin.set), so the next ask mints at the new number.
   */
  useTurns(f: (holder: string) => number): void { this.turnsOf = f; }

  /** The holder's turns for a grant minted now (see useTurns). */
  private turnsFor(holder: string): AskTurns {
    try { const v = this.turnsOf(holder); return isAskTurns(v) ? v : ASK_TURNS_DEFAULT; } catch { return ASK_TURNS_DEFAULT; }
  }

  /**
   * The place in time of an act (every act, a `revoke` and a `grant` without a press too, takes one in its own turn). An act's `endPair` ends only what
   * an older act made, so an act that reaches the broker late never ends a newer act's ticket or grant.
   */
  mark(): number { return ++this.seq; }

  /** A ticket for one credited act of `consumer` to `holder` (see GrantTicket), with its own mark. The caller drops it when the call ends; a mint uses it up. */
  reserve(consumer: string, holder: string): GrantTicket {
    while (this.tickets.size >= TICKET_MAX) this.kill(this.tickets.values().next().value as Ticket);
    const t: Ticket = { consumer, holder, dead: false, seq: this.mark() };
    this.tickets.add(t);
    return t;
  }

  /** The call is over: its ticket (if still waiting) is gone. Idempotent. */
  drop(ticket: GrantTicket): void { const t = this.own(ticket); if (t) this.kill(t); }

  /**
   * A new grant for the ticket's consumer and `holder`, for the call `iface`.`method`, or undefined (nothing minted) when the ticket is dead, used, not this
   * store's or for another holder (the interface moved to another provider meanwhile), or the method is not one a grant is for (GRANT_METHODS). The ticket is
   * used up either way. The pair's grant from an older act ends first, and the oldest live grant goes when GRANT_MAX are live. Throws only when the random
   * source repeats a known token (the caller then sends no grant).
   */
  mint(ticket: GrantTicket, holder: string, iface: string, method: string): string | undefined {
    const t = this.own(ticket); // a dead or used ticket is no longer this store's
    const ok = t !== undefined && !t.dead && t.holder === holder && grantable(iface, method);
    if (t) this.kill(t);
    if (!ok) return undefined;
    const consumer = t.consumer, seq = t.seq;
    this.endGrants(g => g.consumer === consumer && g.holder === holder && g.seq < seq);
    let token = '';
    for (let i = 0; i < 4 && (token === '' || this.live.has(token) || this.ended.has(token)); i++) token = 'ug_' + this.random(16).toString('hex');
    if (!GRANT_TOKEN.test(token) || this.live.has(token) || this.ended.has(token)) throw new Error('gesture grant: no fresh token');
    while (this.live.size >= GRANT_MAX) { const oldest = this.live.keys().next().value as string; this.retire(oldest, 'ended'); }
    this.live.set(token, { token, consumer, holder, iface, method, at: this.now(), atMono: this.mono(), used: 0, turns: this.turnsFor(holder), open: false, seq });
    this.n.minted++;
    return token;
  }

  /**
   * One turn of the grant, for `holder`. Refused (and nothing charged) when the token is not live, past its life or out of turns, or a turn of it is open; a
   * spend by a plugin other than the holder is refused and ends the grant (a tamper sign). Accepted: one unit is charged now and the grant is open until
   * `release` (idempotent), which the caller runs when the turn's stream ends.
   */
  spend(holder: string, token: string): GrantSpend {
    const g = typeof token === 'string' && GRANT_TOKEN.test(token) ? this.live.get(token) : undefined;
    if (!g) return this.refuse((typeof token === 'string' && this.ended.get(token)) || 'unknown');
    if (g.holder !== holder) { this.retire(token, 'holder'); return this.refuse('holder'); }
    if (this.now() - g.at > GRANT_LIFE_MS || this.mono() - g.atMono > GRANT_LIFE_MS) { this.retire(token, 'expired'); return this.refuse('expired'); } // a wall clock set back cannot stretch it
    if (g.used >= g.turns) { this.retire(token, 'spent'); return this.refuse('spent'); }
    if (g.open) return this.refuse('busy');
    g.used++;
    g.open = true;
    this.n.spent++;
    let done = false;
    return {
      ok: true,
      release: () => {
        if (done) return;
        done = true;
        g.open = false;
        if (g.used >= g.turns && this.live.get(token) === g) this.retire(token, 'spent'); // its last unit: nothing more to spend
      },
    };
  }

  /**
   * An act of `consumer` on `holder` (`before`: its mark) ends the pair's grant and tickets that an older act made; its own (the same mark) and a newer act's
   * live on, so an act that reaches the broker late (a revoke behind a slow vault read) never ends the newer Ask's. With no mark: everything of the pair.
   */
  endPair(consumer: string, holder: string, before = Infinity): void {
    this.endWhere(g => g.consumer === consumer && g.holder === holder && g.seq < before, t => t.consumer === consumer && t.holder === holder && t.seq < before);
  }
  /** The consumer's window closed: every grant it gave ends, and its waiting tickets die. */
  forgetConsumer(id: string): void { this.endWhere(g => g.consumer === id, t => t.consumer === id); }
  /** The plugin's main page stopped, crashed or reloaded: every grant it gave or holds ends, with its tickets as consumer or holder (no other plugin's). */
  forgetPlugin(id: string): void { this.endWhere(g => g.consumer === id || g.holder === id, t => t.consumer === id || t.holder === id); }
  /** The holder's AI policy changed: every grant it holds ends, with the tickets for it. */
  endHolder(id: string): void { this.endWhere(g => g.holder === id, t => t.holder === id); }
  /** Claude Code was removed, turned off or set up again: every grant ends, every ticket dies. */
  endAll(): void { this.endWhere(() => true, () => true); }
  /** Ends this one grant (its call failed after it was sent), nothing else. */
  end(token: string): void { if (typeof token === 'string' && this.live.has(token)) this.retire(token, 'ended'); }

  /** The counter seam: counts only. */
  counts(): GrantCounts { return { minted: this.n.minted, spent: this.n.spent, refused: { ...this.n.refused }, live: this.live.size, waiting: this.tickets.size }; }

  private endWhere(f: (g: Grant) => boolean, ft: (t: Ticket) => boolean): void {
    for (const t of [...this.tickets]) if (ft(t)) this.kill(t);
    this.endGrants(f);
  }

  private endGrants(f: (g: Grant) => boolean): void {
    for (const g of [...this.live.values()]) if (f(g)) this.retire(g.token, 'ended');
  }

  private own(ticket: GrantTicket): Ticket | undefined {
    const t = ticket as Ticket;
    return this.tickets.has(t) ? t : undefined;
  }

  private kill(t: Ticket): void {
    t.dead = true;
    this.tickets.delete(t);
  }

  private retire(token: string, why: Exclude<GrantRefusal, 'unknown' | 'busy'>): void {
    this.live.delete(token);
    this.ended.delete(token);
    this.ended.set(token, why);
    while (this.ended.size > ENDED_MAX) this.ended.delete(this.ended.keys().next().value as string);
  }

  private refuse(why: GrantRefusal): { ok: false; why: GrantRefusal } {
    this.n.refused[why]++;
    return { ok: false, why };
  }
}

const isRepeat = (e: { modifiers?: unknown }): boolean =>
  Array.isArray(e.modifiers) && e.modifiers.some(m => typeof m === 'string' && m.toLowerCase() === 'isautorepeat');

/**
 * Whether an Electron `input-event` is a user gesture by itself: `mouseDown`, or a `rawKeyDown` that is not auto-repeat (a repeat
 * carries the `isAutoRepeat` modifier; Electron's InputEvent has no such property). A `keyDown` is not decided here: one physical press
 * may arrive as both events, so `GestureSource` credits a `keyDown` only when no `rawKeyDown` came in the 50 ms before.
 */
export function isGesture(e: { type?: unknown; modifiers?: unknown } | null | undefined): boolean {
  if (!e) return false;
  if (e.type === 'mouseDown') return true;
  return e.type === 'rawKeyDown' && !isRepeat(e);
}

/** One physical press may reach `input-event` as `rawKeyDown` and as `keyDown`: a `keyDown` within this long of a `rawKeyDown` is the same press. */
export const KEYDOWN_DEDUP_MS = 50;

/** The credit source of one webContents: `isGesture`, plus a lone `keyDown` (no `rawKeyDown` in the last 50 ms) as one press. */
export class GestureSource {
  private lastRaw = -Infinity;
  constructor(private now: () => number = Date.now) {}

  accept(e: { type?: unknown; modifiers?: unknown } | null | undefined): boolean {
    if (!e) return false;
    const t = this.now();
    if (e.type === 'rawKeyDown') { this.lastRaw = t; return isGesture(e); } // a repeat also marks the press, so its keyDown is not a new one
    if (e.type === 'keyDown') return !isRepeat(e) && t - this.lastRaw > KEYDOWN_DEDUP_MS;
    return isGesture(e);
  }
}
