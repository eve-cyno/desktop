// Structure markets: the orders at one player structure, read from authenticated ESI `/markets/structures/{id}`
// through the gateway on lane 3, before the hub books that wait there, with a per-character bucket (the broker counts authenticated routes per character, not against the
// plugin's public share). One read of a structure lists every type sold or bought there, so one read set serves every type the UI
// asks about (`cell` builds the type's ladders with `stationDepth`, the structure id standing for the station).
//   - Page 1 goes first, without `page`, and names the page count; the others follow in order, at most PAGES_IN_FLIGHT of a read out at
//     once, each with a token of the character's bucket (as the broker counts them: 20 at once, then 1 a second). Past MAX_STRUCTURE_PAGES
//     the structure is `too_large` with no ladder (a partial ladder would be cheaper than the market), held until page 1 expires. A page
//     that fails, a body that is not an array of orders each with a positive whole `type_id` (`bad_body`), or a later page that names
//     another page count (`page_drift`) fails the whole read. The first page that ends a read is its answer, at once: a page that still
//     waits for a slot or a token is not sent, and one still out only settles its slot.
//   - ESI may write the market anew between two pages of one read, and an unchanged page count hides it: an order that moved to another
//     page is then read twice or not at all. Pages read together leave less time for that than pages read in turn. An order id counts once
//     (depth.ts), as on the lower page, whatever order the pages land in; a missed order cannot be seen.
//   - Who reads: the characters the plugin may use, in their order, that are not blocked for this structure. No grant of the
//     optional scope (`STRUCTURE_MARKETS_SCOPE`) gives `no_scope`, an empty character list `no_character`, both with no request.
//     A character the host refuses (`not_permitted`: its token lacks the scope; `not_found`: the vault no longer holds it;
//     `unavailable` "re-authorization needed": its refresh token is dead) is skipped; when every one is skipped the result is
//     `no_character`. Any other `unavailable` (the sidecar, the keychain or SSO is down) fails the read.
//   - A 403 blocks the (structure, character) pair for NO_ACCESS_MS and ends the read with `no_access` (page 1 goes alone, so a
//     refused character costs one 403; one refused between two pages, at most PAGES_IN_FLIGHT); the next read tries the next character.
//     The broker pauses the whole plugin at its 20th 403 in 60 s over /universe/structures and /markets/structures together
//     (cynod budget.go StructureDenyBudget) and at its 30th other non-2xx answer (ErrorBudget), so every page request first takes a slot in the window of failed answers that the facilities readers share
//     (src/facilities/budget.ts, at most FAILED_MAX in FAILED_WINDOW_MS over every reader); a request still out holds its slot, so
//     reads in flight at once cannot pass it. A 2xx answer gives the slot back; any other answer, or a throw, keeps it (a character
//     the host refuses without asking ESI gives it back). The market reader itself holds at most STRUCTURE_FAILED_SHARE slots of
//     the window, its requests still out and its failed answers still in the window together, so the facilities readers always
//     find the rest, even while many market reads run at once. A read that finds the share full only because other reads of this
//     reader are still out, or the whole window full while one of them is, waits for one of them to settle (a healthy market is never
//     paused by its siblings, nor by its own pages); a share or a window full without them refuses. With `no_access` and a character
//     still open, `retryAt` is when the share and the whole window both have room again; a read with no slot (its share full of failed
//     answers, or the whole window full, and none of this reader's requests out) asks nothing more and is `failed` `deny_limit`
//     with the time a slot frees as `retryAt` (a pause, not an error).
//     A 404 on page 1 marks the structure `gone` for STRUCTURE_GONE_MS, even when the read itself is dropped because the
//     character list changed (a 404 does not depend on the character). These are the Assets plugin's values (assets
//     logic/backoff.ts NO_ROLE_MS, logic/structures.ts GONE_MS).
//   - A read set is fresh until the earliest page `Expires`, STRUCTURE_FRESH_MS when none is named, never less than MIN_EXPIRY_MS.
//     Any other failure is held STRUCTURE_RETRY_MS and keeps the orders read before, as a station's book is kept. Nothing polls and nothing runs on a timer: a read happens only on `request`.
//   - Memory only, bounded: at most MAX_HELD_STRUCTURES read sets (least recently asked dropped first), MAX_BLOCKS blocked pairs
//     and gone structures, MAX_CHARACTER_BUCKETS character buckets.
//   - A result is kept only for the character list it was read for: a read whose list changed, or whose reader was disposed, asks
//     no further page (a read waiting for a slot checks after each wake and sends nothing; a page waiting for a token may still go) and is
//     dropped (not stored, not emitted), and `cell` hides a held result once the list differs.
//   - `cell` caches a type's depth only for a type with orders in the read set; any other type is built again on each call.
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { TokenBucket } from './bucket.js';
import type { Clock } from './bucket.js';
import { DEFAULT_EXPIRY_MS, expiryOf, stationDepth } from './depth.js';
import type { BookOrder, Depth, DepthResult } from './depth.js';
import type { Lane } from './gateway.js';
import { FAILED_WINDOW_MS, closeSlot, freeSlot, monotonic, takeSlot, windowWait } from '../facilities/budget.js';
import type { Slot } from '../facilities/budget.js';

export const STRUCTURE_MARKETS_SCOPE = 'esi-markets.structure_markets.v1';
export const MAX_STRUCTURE_PAGES = 30;
/**
 * How many pages of one structure are out at once after page 1. One less than the gateway's MAX_IN_FLIGHT, so a call stays free for the
 * hub books: with all of them taken the books' own share would stand full and unused. A long market is as fast, the character's share holds it.
 */
export const PAGES_IN_FLIGHT = 3;
export const STRUCTURE_FRESH_MS = DEFAULT_EXPIRY_MS;
export const NO_ACCESS_MS = 6 * 3600_000;
export const STRUCTURE_GONE_MS = 24 * 3600_000;
export const STRUCTURE_RETRY_MS = 60_000;
export const MAX_HELD_STRUCTURES = 8;
export const MAX_BLOCKS = 256;
export const MAX_CHARACTER_BUCKETS = 64;
/** The most failed answers of the shared window (src/facilities/budget.ts) the market reader keeps at once; the rest is the facilities readers'. */
export const STRUCTURE_FAILED_SHARE = 5;

/**
 * `ok`: a read set is held. `no_scope`: the plugin lacks the optional scope. `no_character`: no character, or none the host lets
 * read. `no_access`: every character asked got a 403 (blocked for NO_ACCESS_MS). `gone`: a 404. `too_large`: over
 * MAX_STRUCTURE_PAGES pages. `failed`: any other failure, with `error`; `failed` with `deny_limit` is a pause (the reader-wide
 * 403 limit is reached), not an error.
 */
export type StructureState = 'ok' | 'no_scope' | 'no_character' | 'no_access' | 'gone' | 'too_large' | 'failed';

/** The gateway as the structure reader uses it (src/prices/gateway.ts `EsiGateway.get` with a job bucket). */
export interface StructureLane { get(lane: Lane, p: EsiGetParams, o?: { bucket?: TokenBucket; first?: boolean; signal?: AbortSignal }): Promise<EsiResult> }

export interface StructureDeps {
  gateway: StructureLane;
  clock: Clock;
  /** Whether the plugin holds STRUCTURE_MARKETS_SCOPE (the host's permissions grant); asked on every read. */
  granted(): Promise<boolean>;
  /** The characters that may read, in the order they are tried; asked on every read and every `cell`. */
  characters(): readonly number[];
  /** The shared window's clock in ms; monotonic by default (performance.now). Pass one only in tests; `clock` stays the epoch clock. */
  windowNow?: () => number;
}

/**
 * One type at one structure. `state` is absent while nothing is known yet. `depth` with `ok`, and with `failed` when an earlier read brought orders (it may be past its expiresAt).
 * `error` with `failed` (`deny_limit` is a pause, not an error). `retryAt`: the time before which a request asks nothing again
 * (no_access, gone, too_large, failed); with `no_access` it is either the end of the earliest block or, when a character is
 * still open, the time the reader-wide 403 window frees.
 */
export interface StructureCell {
  structureId: number;
  typeId: number;
  pending: boolean;
  state?: StructureState;
  depth?: Depth;
  error?: { code: string; at: string };
  retryAt?: string;
  /** With `no_access`: the character the structure refused last. */
  deniedCharacterId?: number;
}

export type StructureChanged = (structureId: number, typeIds: readonly number[]) => void;

/** A read as it landed. `key`: the character list it was read for. `until`: epoch ms before which it is not read again. */
interface Read {
  key: string;
  state: StructureState;
  at: number;
  until: number;
  error?: string;
  denied?: number;
  set?: { byType: Map<number, BookOrder[]>; fetchedAt: string; expiresAt: string; pages: number; depths: Map<number, DepthResult> };
}

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const codeOf = (e: unknown): string => {
  const c = isRec(e) || e instanceof Error ? (e as { code?: unknown }).code : undefined;
  return typeof c === 'string' && c !== '' ? c : 'esi_error';
};
/**
 * The host refuses the character without asking ESI: skip it and try the next. `unavailable` only with the host's dead-token text
 * (host/src/hostapi/registry.ts toApiError; the Assets plugin reads it the same way); a down sidecar or keychain says "service unavailable".
 */
const skips = (e: unknown, code: string): boolean => {
  if (code === 'not_permitted' || code === 'not_found') return true;
  const msg = isRec(e) || e instanceof Error ? (e as { message?: unknown }).message : undefined;
  return code === 'unavailable' && typeof msg === 'string' && /re-authorization needed/.test(msg);
};

/** Puts `k` last (most recent) and drops the oldest entries past `max`. */
function touch<K, V>(m: Map<K, V>, k: K, v: V, max: number): void {
  m.delete(k);
  m.set(k, v);
  while (m.size > max) m.delete(m.keys().next().value as K);
}

export class StructureMarkets {
  private readonly listeners = new Set<StructureChanged>();
  private readonly reads = new Map<number, Read>();
  private readonly flights = new Map<string, Promise<Read | null>>();
  private readonly blocks = new Map<string, number>();
  private readonly gone = new Map<number, number>();
  private readonly buckets = new Map<number, TokenBucket>();
  /** The slots of the shared window this reader took and has not given back (open, or failed and maybe still in the window). */
  private mine: Slot[] = [];
  /** Reads waiting for one of `mine` still out to settle (the share is full of this reader's own requests). */
  private waiters: Array<() => void> = [];
  private disposed = false;

  constructor(private readonly deps: StructureDeps) {}

  on(fn: StructureChanged): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /** Stops the reader: reads out now are dropped when they land, later requests ask nothing, cells are empty. */
  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.reads.clear();
    this.flights.clear();
    this.wake();
  }

  /** Reads the structure unless a read for the current characters is held and due later. Resolves when it landed. Never rejects. */
  async request(structureId: number, typeIds: readonly number[]): Promise<void> {
    if (this.disposed || !isId(structureId)) return;
    const types = [...new Set(typeIds.filter(isId))];
    if (!types.length) return;
    const key = this.key();
    const held = this.reads.get(structureId);
    if (held && held.key === key) {
      touch(this.reads, structureId, held, MAX_HELD_STRUCTURES);
      if (this.deps.clock.now() < held.until) return;
    }
    const fk = `${structureId}|${key}`;
    let flight = this.flights.get(fk);
    if (!flight) {
      flight = this.read(structureId, key).catch(() => null).then((r) => {
        if (this.flights.get(fk) === flight) this.flights.delete(fk);
        if (!r || this.disposed || this.key() !== key) return null;
        const was = this.reads.get(structureId);
        // A read that only failed says nothing about the market: the orders read before stay.
        const kept = r.state === 'failed' && was?.key === key && was.set !== undefined ? { ...r, set: was.set } : r;
        touch(this.reads, structureId, kept, MAX_HELD_STRUCTURES);
        return kept;
      });
      this.flights.set(fk, flight);
    }
    const r = await flight;
    if (r && !this.disposed) this.emit(structureId, types);
  }

  /** A snapshot of one type at one structure for the current characters, or undefined when none is held or being read. */
  cell(structureId: number, typeId: number): StructureCell | undefined {
    if (this.disposed || !isId(structureId) || !isId(typeId)) return undefined;
    const key = this.key();
    const pending = this.flights.has(`${structureId}|${key}`);
    const r = this.reads.get(structureId);
    if (!r || r.key !== key) return pending ? { structureId, typeId, pending } : undefined;
    const cell: StructureCell = { structureId, typeId, pending, state: r.state };
    const at = new Date(r.at).toISOString();
    if (r.set) {
      let d = r.set.depths.get(typeId);
      if (!d) {
        const { byType, fetchedAt, expiresAt, pages } = r.set;
        const orders = byType.get(typeId);
        d = stationDepth({ orders: orders ?? [], fetchedAt, expiresAt, pages }, structureId);
        if (orders) r.set.depths.set(typeId, d);
      }
      if (d.ok) cell.depth = d.depth;
      else {
        cell.state = 'failed';
        cell.error = { code: 'error' in d ? d.error : 'bad_body', at };
      }
    }
    if (r.error) cell.error = { code: r.error, at };
    if (r.denied !== undefined) cell.deniedCharacterId = r.denied;
    if (r.state !== 'ok' && r.until > r.at) cell.retryAt = new Date(r.until).toISOString();
    return cell;
  }

  private emit(structureId: number, typeIds: readonly number[]): void {
    for (const fn of this.listeners) {
      try { fn(structureId, typeIds); } catch { /* a listener's fault stays with the listener */ }
    }
  }

  private chars(): number[] { return [...new Set(this.deps.characters().filter(isId))]; }
  private key(): string { return this.chars().join(','); }

  private bucket(c: number): TokenBucket {
    const b = this.buckets.get(c) ?? new TokenBucket(this.deps.clock);
    touch(this.buckets, c, b, MAX_CHARACTER_BUCKETS);
    return b;
  }

  /** Records a dated entry, first dropping the expired ones, then the oldest past MAX_BLOCKS. */
  private mark<K>(m: Map<K, number>, k: K, until: number): void {
    const now = this.deps.clock.now();
    for (const [x, u] of m) if (u <= now) m.delete(x);
    touch(m, k, until, MAX_BLOCKS);
  }

  private windowNow(): number { return (this.deps.windowNow ?? monotonic)(); }

  /**
   * This reader's share on the window clock: `wait` 0 when it has room for one more slot now. It counts the slots still out and the
   * failed ones still in the window. When it is full, `open` says whether a slot is still out (a caller then waits for it to settle);
   * with none out, `wait` is the ms until enough failed ones leave the window.
   */
  private share(w: number): { wait: number; open: boolean } {
    // As budget.ts does: a slot ahead of a clock that jumped back is held one full window from now.
    for (const s of this.mine) if (s.at > w) s.at = w;
    this.mine = this.mine.filter((s) => s.open || s.at > w - FAILED_WINDOW_MS);
    const n = this.mine.length;
    if (n < STRUCTURE_FAILED_SHARE) return { wait: 0, open: false };
    if (this.mine.some((s) => s.open)) return { wait: FAILED_WINDOW_MS, open: true };
    const failed = this.mine.map((s) => s.at).sort((a, b) => a - b);
    return { wait: Math.max(1, Math.ceil(failed[n - STRUCTURE_FAILED_SHARE]! + FAILED_WINDOW_MS - w)), open: false };
  }

  /**
   * Epoch ms when this reader may risk another failure, or 0 when it may now: the later of its share's failed answers leaving and the
   * shared window freeing a slot. Slots still out count as settling soon (a read then waits for them).
   */
  private denyFreeAt(): number {
    const w = this.windowNow();
    const own = this.share(w);
    const wait = Math.max(own.open ? 0 : own.wait, windowWait(w));
    return wait > 0 ? this.deps.clock.now() + wait : 0;
  }

  /**
   * Takes a slot of the shared window for one request, or answers the epoch ms when one frees (nothing may be sent then). While this
   * reader's share or the shared window is full and requests of this reader are still out (pages and reads in parallel), it waits for one
   * of them to settle instead of refusing: a healthy market is never paused by its own siblings.
   */
  private async take(stale: () => boolean): Promise<Slot | { retryAt: number } | null> {
    for (;;) {
      if (stale()) return null;
      const w = this.windowNow();
      const own = this.share(w);
      if (own.open) { await new Promise<void>((res) => this.waiters.push(res)); continue; }
      if (own.wait > 0) return { retryAt: this.deps.clock.now() + own.wait };
      const t = takeSlot(w);
      if (!('open' in t) && this.mine.some((s) => s.open)) { await new Promise<void>((res) => this.waiters.push(res)); continue; }
      if (!('open' in t)) return { retryAt: this.deps.clock.now() + t.waitMs };
      this.mine.push(t);
      return t;
    }
  }

  /** Wakes the reads waiting for a slot of this reader to settle. */
  private wake(): void {
    const ws = this.waiters;
    this.waiters = [];
    for (const res of ws) res();
  }

  private close(s: Slot): void {
    closeSlot(s, this.windowNow());
    this.wake();
  }

  private give(s: Slot): void {
    freeSlot(s);
    this.mine = this.mine.filter((x) => x !== s);
    this.wake();
  }

  private blockedUntil(s: number, c: number): number {
    const u = this.blocks.get(`${s}:${c}`) ?? 0;
    return u > this.deps.clock.now() ? u : 0;
  }

  /**
   * One page, under a slot of the shared window; `retryAt` (epoch ms) when no slot is free and nothing was asked; null when the read went
   * stale (disposed, the character list changed, or another page ended the read) before a slot was found, checked after each wake: nothing
   * was asked then either. `signal` withdraws a page that waits for its token; it gives its slot back.
   */
  private async page(s: number, c: number, n: number, stale: () => boolean, signal?: AbortSignal): Promise<EsiResult | { retryAt: number } | null> {
    const slot = await this.take(stale);
    if (slot === null) return null;
    if (!('open' in slot)) return slot;
    const p: EsiGetParams = { characterId: c, path: `/markets/structures/${s}`, ...(n > 1 ? { query: { page: n } } : {}) };
    let r: EsiResult;
    try { r = await this.deps.gateway.get(3, p, { bucket: this.bucket(c), first: true, ...(signal ? { signal } : {}) }); } catch (e) {
      if (skips(e, codeOf(e)) || codeOf(e) === 'withdrawn') this.give(slot); else this.close(slot);
      throw e;
    }
    if ((r.status >= 200 && r.status < 300) || r.status === 304) this.give(slot); else this.close(slot);
    return r;
  }

  /** One read of the structure; null when the reader was disposed meanwhile (the read stops asking). */
  private async read(s: number, key: string): Promise<Read | null> {
    const now = (): number => this.deps.clock.now();
    const done = (state: StructureState, until: number, error?: string): Read =>
      ({ key, state, at: now(), until, ...(error ? { error } : {}) });
    const goneUntil = this.gone.get(s) ?? 0;
    if (goneUntil > now()) return done('gone', goneUntil);
    let granted: boolean;
    const stale = (): boolean => this.disposed || this.key() !== key;
    try { granted = await this.deps.granted(); } catch (e) { return done('failed', now() + STRUCTURE_RETRY_MS, codeOf(e)); }
    if (stale()) return null;
    if (!granted) return done('no_scope', now());
    const chars = this.chars();
    if (!chars.length) return done('no_character', now());
    const open = chars.filter((c) => !this.blockedUntil(s, c));
    const noAccess = (denied: number): Read => {
      const left = chars.map((c) => this.blockedUntil(s, c));
      return { ...done('no_access', left.some((u) => u === 0) ? Math.max(now(), this.denyFreeAt()) : Math.min(...left)), denied };
    };
    // Every character is blocked: name the one refused last, whose block ends last.
    if (!open.length) return noAccess(chars.reduce((a, b) => (this.blockedUntil(s, b) >= this.blockedUntil(s, a) ? b : a)));
    const block = (c: number): Read => {
      this.mark(this.blocks, `${s}:${c}`, now() + NO_ACCESS_MS);
      return noAccess(c);
    };
    for (const c of open) {
      let first: EsiResult | { retryAt: number } | null;
      try { first = await this.page(s, c, 1, stale); } catch (e) {
        if (stale()) return null;
        const code = codeOf(e);
        if (skips(e, code)) continue;
        return done('failed', now() + STRUCTURE_RETRY_MS, code);
      }
      if (first === null || this.disposed) return null;
      if (!('status' in first)) return done('failed', first.retryAt, 'deny_limit');
      if (first.status === 403) return block(c);
      // A 404 does not depend on the character: keep it even when the list changed meanwhile.
      if (first.status === 404) this.mark(this.gone, s, now() + STRUCTURE_GONE_MS);
      if (stale()) return null;
      if (first.status === 404) return done('gone', now() + STRUCTURE_GONE_MS);
      if (first.status !== 200) return done('failed', now() + STRUCTURE_RETRY_MS, `esi_${first.status}`);
      return this.rest(s, c, first, done, block, stale);
    }
    return done('no_character', now() + STRUCTURE_RETRY_MS);
  }

  /** The pages after page 1, at most PAGES_IN_FLIGHT out at once, and the read set. */
  private async rest(
    s: number, c: number, first: EsiResult,
    done: (state: StructureState, until: number, error?: string) => Read, block: (c: number) => Read, stale: () => boolean,
  ): Promise<Read | null> {
    const now = (): number => this.deps.clock.now();
    const fail = (code: string): Read => done('failed', now() + STRUCTURE_RETRY_MS, code);
    const pages = first.pages === null ? 1 : first.pages;
    if (!Number.isSafeInteger(pages) || pages < 1) return fail('bad_body');
    if (pages > MAX_STRUCTURE_PAGES) return done('too_large', Date.parse(expiryOf([first], now())));
    const wellFormed = (a: EsiResult): boolean => Array.isArray(a.body) && (a.body as unknown[]).every((o) => isRec(o) && isId(o.type_id));
    if (!wellFormed(first)) return fail('bad_body');
    /** By page, not by arrival: `stationDepth` keeps the first copy of an order id. */
    const answers: EsiResult[] = [first];
    const stop = new AbortController();
    const halted = (): boolean => stop.signal.aborted || stale();
    /** What page `n` ends the read with, or undefined when it is good. */
    const ask = async (n: number): Promise<Read | null | undefined> => {
      let a: EsiResult | { retryAt: number } | null;
      try { a = await this.page(s, c, n, halted, stop.signal); } catch (e) { return halted() ? null : fail(codeOf(e)); }
      // A refusal counts also when another page has ended the read: this character is not asked again.
      const refused = a !== null && 'status' in a && a.status === 403 ? block(c) : undefined;
      // Another page ended the read: this answer says nothing more about it (`page` settled its slot).
      if (a === null || this.disposed || stop.signal.aborted) return null;
      if (!('status' in a)) return done('failed', a.retryAt, 'deny_limit');
      if (refused !== undefined) return refused;
      if (stale()) return null;
      if (a.status !== 200) return fail(`esi_${a.status}`);
      if (a.pages !== first.pages) return fail('page_drift');
      if (!wellFormed(a)) return fail('bad_body');
      answers[n - 1] = a;
      return undefined;
    };
    let next = 2;
    const ended = await new Promise<Read | null | undefined>((resolve, reject) => {
      const line = async (): Promise<void> => {
        while (next <= pages && !stop.signal.aborted) {
          const end = await ask(next++);
          if (end === undefined) continue;
          if (stop.signal.aborted) return;
          stop.abort(); // withdraws the pages waiting for a token
          this.wake(); // and lets those waiting for a slot see it
          resolve(end);
          return;
        }
      };
      Promise.all(Array.from({ length: Math.min(PAGES_IN_FLIGHT, pages - 1) }, line)).then(() => resolve(undefined), reject);
    });
    if (ended !== undefined) return ended;
    const byType = new Map<number, BookOrder[]>();
    for (const a of answers) {
      for (const o of a.body as Array<Record<string, unknown>>) {
        const type = o.type_id as number;
        let list = byType.get(type);
        if (!list) byType.set(type, (list = []));
        list.push({ location: o.location_id, buy: o.is_buy_order, price: o.price, qty: o.volume_remain, id: o.order_id });
      }
    }
    const at = now();
    const expiresAt = expiryOf(answers, at);
    return {
      ...done('ok', Date.parse(expiresAt)),
      set: { byType, fetchedAt: new Date(at).toISOString(), expiresAt, pages, depths: new Map() },
    };
  }
}
