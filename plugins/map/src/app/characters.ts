// The characters feed: the user's characters (names from characters.list()), which have an EVE window (online), the active window's character, and the location of the one
// followed character (ESI through the host broker). Everything the plugin APIs can refuse is optional here: a missing grant is a state, never an error.
// The followed character is polled fast; every other character slowly (OTHERS_POLL_MS per pass, one call at a time) so the Regions cards and the map can show where they are. Names reach the rows from characters.list() only, never from WindowInfo.character, which a service provider does not receive.
import { classifyLocation } from '../logic/location.js';
import type { EsiOutcome, LocationState } from '../logic/location.js';
import type { Universe } from '../data/universe.js';

export const FOLLOW_POLL_MS = 5000, REAUTH_RETRY_MS = 300_000;
/** One pass over the other characters takes this long (30 to 60 s); the calls are spaced OTHERS_POLL_MS / n apart, one at a time. */
export const OTHERS_POLL_MS = 45_000;
/** However many characters there are, two calls for the others are never closer than this (an outage must not burn the error budget). */
export const OTHERS_MIN_GAP_MS = 2000;
export const RETRY_MS = [5000, 15_000, 60_000] as const;

export interface Grants { characters: boolean; esi: boolean; windows: boolean }
/** `portrait`: a data:image/ URL, null (failed), or undefined (not asked yet or still loading; `wantPortrait` asks). */
export interface CharRow { id: number; name: string; online: boolean; location: LocationState; systemIdx: number | null; drawn: boolean; portrait?: string | null }

interface WinLite { id: number; kind: string; characterId?: number; active?: boolean }
export interface FeedApi {
  characters?: { list(): Promise<{ id: number; name: string }[]>; portrait?(p: { characterId: number }): Promise<string | null> };
  esi?: { get(p: { characterId: number; path: string }): Promise<{ status: number; body: unknown }> };
  windows?: { list(): Promise<WinLite[]>; subscribe(): Promise<unknown>; onChanged(h: (w: WinLite[]) => void): void; onActiveChanged(h: (e: { id: number | null }) => void): void };
}
export interface FeedDeps { api: FeedApi; now: () => number; schedule: (fn: () => void, ms: number) => () => void; universe: () => Universe | null }

interface Per { systemId: number | null; state: LocationState; step: number; holdUntil: number }

export class CharactersFeed {
  private chars: { id: number; name: string }[] = [];
  private wins: WinLite[] = [];
  /** False while the window list could not be read: then nobody is called offline (a failed read must not block sends). */
  private winsKnown = false;
  private per = new Map<number, Per>();
  private followId: number | null = null;
  private activeId: number | null = null;
  private activeNoChar = false;
  private listeners: (() => void)[] = [];
  private cancelPoll: (() => void) | null = null;
  private cancelList: (() => void) | null = null;
  private cancelOthers: (() => void) | null = null;
  private othersInflight = 0;
  private othersSeq = 0;
  private othersCursor = 0;
  private portraits = new Map<number, string | null | 'asking'>();
  private portraitQueue: number[] = [];
  private portraitBusy = false;
  private seq = 0;
  private asleep = false;
  private dead = false;
  private started: Promise<void>;

  constructor(private readonly d: FeedDeps) { this.started = this.start(); }

  grants(): Grants { const a = this.d.api; return { characters: !!a.characters, esi: !!a.esi, windows: !!a.windows }; }
  /** Resolves when the first list and window read have finished (tests and the view wait for it). */
  ready(): Promise<void> { return this.started; }
  onChange(fn: () => void): void { this.listeners.push(fn); }
  activeCharacterId(): number | null { return this.activeId; }
  /** True while the active EVE window has no character the vault knows (the character-selection screen). */
  activeWithoutCharacter(): boolean { return this.activeNoChar; }

  rows(): CharRow[] {
    const u = this.d.universe(), hasWin = !!this.d.api.windows;
    const online = new Set(this.wins.filter(w => w.kind === 'client' && typeof w.characterId === 'number').map(w => w.characterId as number));
    return this.chars.map(c => {
      const p = this.per.get(c.id);
      const idx = p?.systemId != null && u ? (u.byId.get(p.systemId) ?? null) : null;
      const pt = this.portraits.get(c.id);
      return { id: c.id, name: c.name, online: hasWin && this.winsKnown ? online.has(c.id) : true, location: p?.state ?? { kind: 'unknown' }, systemIdx: idx, drawn: idx !== null && !!u && u.drawn[idx] === 1,
        ...(pt === undefined || pt === 'asking' ? {} : { portrait: pt }) };
    });
  }

  /**
   * Asks for a character's portrait once (lazily, for every row the Characters box lists); one request is in flight at a time and the answer is cached until the vault changes.
   * Only a `data:image/` URL is kept; anything else counts as a failure (null), so no other string ever reaches an `img`.
   */
  wantPortrait(id: number): void {
    const ask = this.d.api.characters?.portrait;
    if (this.dead || !ask || this.portraits.has(id) || !this.chars.some(c => c.id === id)) return;
    this.portraits.set(id, 'asking'); this.portraitQueue.push(id);
    void this.drainPortraits();
  }

  private async drainPortraits(): Promise<void> {
    if (this.portraitBusy) return;
    this.portraitBusy = true;
    try {
      for (let id = this.portraitQueue.shift(); id !== undefined && !this.dead; id = this.portraitQueue.shift()) {
        let url: string | null = null;
        try { const r = await this.d.api.characters!.portrait!({ characterId: id }); url = typeof r === 'string' && r.startsWith('data:image/') ? r : null; } catch { url = null; }
        if (this.dead) break;
        this.portraits.set(id, url);
        this.emit();
      }
    } finally { this.portraitBusy = false; }
  }

  /** Reads the window list and the character list again (the menu opens, the map is shown again). The window events keep the online state current; this closes a gap after a missed one. Never throws. */
  async refresh(): Promise<void> {
    if (this.dead) return;
    const w = this.d.api.windows;
    if (w) { try { this.wins = await w.list(); this.winsKnown = true; this.fromList(); } catch { /* keep the window list read before */ } }
    await this.readList();
    if (!this.dead) this.emit();
  }

  follow(id: number | null): void {
    if (this.dead) return;
    if (id !== null && !this.chars.some(c => c.id === id)) id = null;
    this.seq++;   // an answer in flight for the previous character is stale now
    this.cancelPoll?.(); this.cancelPoll = null;
    this.followId = id;
    if (id !== null) { const p = this.slot(id); p.step = 0; p.holdUntil = 0; void this.poll(); }
    this.emit();
  }

  suspend(): void { this.asleep = true; this.seq++; this.othersSeq++; this.cancelPoll?.(); this.cancelPoll = null; this.cancelOthers?.(); this.cancelOthers = null; }
  resume(): void { if (!this.asleep) return; this.asleep = false; void this.poll(); this.scheduleOthers(); }
  dispose(): void { this.dead = true; this.seq++; this.othersSeq++; this.cancelPoll?.(); this.cancelList?.(); this.cancelOthers?.(); this.cancelPoll = this.cancelList = this.cancelOthers = null; this.listeners = []; }

  // ---- internals ----------------------------------------------------------------------------------------------------------------------
  private slot(id: number): Per { let p = this.per.get(id); if (!p) { p = { systemId: null, state: { kind: 'unknown' }, step: 0, holdUntil: 0 }; this.per.set(id, p); } return p; }
  private emit(): void { for (const f of this.listeners) f(); }

  private async start(): Promise<void> {
    const { characters, windows } = this.d.api;
    if (windows) {
      try {
        windows.onChanged(w => { this.wins = w; this.winsKnown = true; this.fromList(); this.windowsChanged(); });
        windows.onActiveChanged(e => this.onActive(e.id));
        await windows.subscribe();
        this.wins = await windows.list(); this.winsKnown = true;
      } catch { if (!this.winsKnown) this.wins = []; }   // an event that arrived while the read was failing already made the list known
    }
    if (characters) await this.readList();
    this.fromList();   // the window that is active now: the host sends activeChanged only for a later change
    this.scheduleOthers();
    this.emit();
  }

  private async readList(): Promise<void> {
    const c = this.d.api.characters; if (!c || this.dead) return;
    try {
      const next = await c.list();
      if (this.dead) return;
      const changed = next.length !== this.chars.length || next.some((n, i) => this.chars[i]?.id !== n.id);
      this.chars = next.map(n => ({ id: n.id, name: n.name }));
      if (changed) { for (const p of this.per.values()) p.holdUntil = 0; for (const [id, v] of this.portraits) if (v === null) this.portraits.delete(id); }   // a vault change may mean a fresh token, and a failed portrait may succeed now
      if (this.followId !== null && !this.chars.some(x => x.id === this.followId)) this.follow(null);
      else if (changed && this.followId !== null) void this.poll();
    } catch { /* the list stays as it was */ }
    if (this.dead) return;
    this.cancelList?.();
    this.cancelList = this.d.schedule(() => { this.cancelList = null; void this.readList().then(() => this.emit()); }, REAUTH_RETRY_MS);
  }

  private windowsChanged(): void {
    const known = new Set(this.chars.map(c => c.id));
    if (this.wins.some(w => w.kind === 'client' && typeof w.characterId === 'number' && !known.has(w.characterId))) void this.readList().then(() => this.emit());
    this.emit();
  }

  /** The active window as the list reports it (the host sends activeChanged only for a change after the subscription). */
  private fromList(): void { const a = this.wins.find(w => w.active === true); if (a) this.onActive(a.id); }

  private onActive(winId: number | null): void {
    if (winId === null) { this.activeNoChar = false; this.emit(); return; }   // another application: keep the last character
    const w = this.wins.find(x => x.id === winId);
    if (w && w.kind === 'client' && typeof w.characterId === 'number' && this.chars.some(c => c.id === w.characterId)) { this.activeId = w.characterId; this.activeNoChar = false; }
    else if (w) this.activeNoChar = true;   // an EVE window with no character in the vault
    this.emit();
  }

  private async poll(): Promise<void> {
    const id = this.followId, esi = this.d.api.esi;
    if (id === null || !esi || this.dead || this.asleep) return;
    const p = this.slot(id), now = this.d.now();
    if (p.holdUntil > now) { this.schedulePoll(p.holdUntil - now); return; }
    const mine = ++this.seq;
    let out: EsiOutcome;
    try { out = { ok: await esi.get({ characterId: id, path: `/characters/${id}/location` }) }; }
    catch (e) { out = { err: { code: typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : undefined } }; }
    if (mine !== this.seq || id !== this.followId || this.dead || this.asleep) return;   // stale: the character changed, the page slept or the feed ended
    const st = classifyLocation(out);
    p.state = st;
    let wait = FOLLOW_POLL_MS;
    if (st.kind === 'at') { p.systemId = st.systemId; p.step = 0; }
    else if (st.kind === 'reauth') { p.holdUntil = this.d.now() + REAUTH_RETRY_MS; wait = REAUTH_RETRY_MS; }
    else if (st.kind === 'retry') { wait = RETRY_MS[Math.min(p.step, RETRY_MS.length - 1)]; p.step++; }
    else wait = RETRY_MS[RETRY_MS.length - 1];
    this.schedulePoll(wait);
    this.emit();
  }

  private schedulePoll(ms: number): void {
    this.cancelPoll?.();
    this.cancelPoll = this.d.schedule(() => { this.cancelPoll = null; void this.poll(); }, ms);
  }

  // ---- the other characters, slowly -----------------------------------------------------------------------------------------------------
  private scheduleOthers(): void {
    if (this.dead || this.asleep || !this.d.api.esi) return;
    this.cancelOthers?.();
    this.cancelOthers = this.d.schedule(() => { this.cancelOthers = null; void this.pollOther(); }, Math.max(OTHERS_MIN_GAP_MS, Math.round(OTHERS_POLL_MS / Math.max(1, this.chars.length))));
  }

  /** Reads the location of the next character that is not followed and not waiting for a sign-in; at most one call is in flight. */
  private async pollOther(): Promise<void> {
    const esi = this.d.api.esi;
    if (this.dead || this.asleep || !esi) return;
    if (this.othersInflight > 0) { this.scheduleOthers(); return; }
    const others = this.chars.filter(c => c.id !== this.followId), now = this.d.now();
    let pick: { id: number } | null = null;
    for (let i = 0; i < others.length; i++) {
      const c = others[(this.othersCursor + i) % others.length];
      if ((this.per.get(c.id)?.holdUntil ?? 0) <= now) { pick = c; this.othersCursor = (this.othersCursor + i + 1) % others.length; break; }
    }
    if (!pick) { this.scheduleOthers(); return; }
    const id = pick.id, mine = this.othersSeq;
    this.othersInflight++;
    let out: EsiOutcome;
    try { out = { ok: await esi.get({ characterId: id, path: `/characters/${id}/location` }) }; }
    catch (e) { out = { err: { code: typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : undefined } }; }
    finally { this.othersInflight--; }
    if (mine !== this.othersSeq || this.dead || this.asleep) return;   // the page slept or the feed ended meanwhile
    const p = this.slot(id), st = classifyLocation(out);
    if (id !== this.followId) {   // the fast loop owns the followed character's state
      p.state = st;
      if (st.kind === 'at') p.systemId = st.systemId;
      else if (st.kind === 'reauth') p.holdUntil = this.d.now() + REAUTH_RETRY_MS;
      else if (st.kind === 'retry') { p.holdUntil = this.d.now() + RETRY_MS[Math.min(p.step, RETRY_MS.length - 1)]; p.step++; }   // back off like the fast loop
      if (st.kind === 'at') p.step = 0;
    }
    this.scheduleOthers();
    this.emit();
  }
}
