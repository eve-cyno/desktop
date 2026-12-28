// The game-event hub (API 1.2.0, namespace `eveCyno.gamelog`): cynod's typed events (`gamelog.event`) become per-page batches of
// `GameEvent`. Pure (no Electron). This is the one place that decides, for each page of each plugin:
//   - the `key` (the per-plugin HMAC of the Listener name, the function the windows view uses) and the `characterId` (the windows rule:
//     a vault character the plugin's grant allows, and only if the wire's id and name agree);
//   - which events a page gets (its subscribed families) and which names it never sees (a plugin that can send data out gets no
//     `entity`; `entityIsPlayer` stays, `entityRef` is a per-page counter);
//   - the batching (250 ms windows, at most 4 batches per second, the newest 500 events of a window, the rest counted in `dropped`).
// Nothing of the wire (`v`, `f`, `listener`) and nothing of a log line is ever forwarded: `toPluginEvent` builds a fresh object field by
// field. Failures here never carry a name: a bad event is dropped without a message.
//
// Known blind spot: cynod's sink queue is bounded and drops live events silently on overflow; the hub cannot know. `dropped` counts only
// the host's own batch-cap overflow.
// Replay (`subscribe(..., { replay: 'session' })`): cynod's own RPC for the one page that asked. The page's live events are held
// until the replay is over, so history comes first and a live event that the replay has too (before the cut) is not delivered twice.
// The replay is paced (a batch of at most 500 every 250 ms) and lossless; only the live events after it are subject to the 500 cap.
// Known edges: a session file that rotated out between the subscribe and cynod's cut is in neither the replay nor the live events;
// `Replay.queue` is unbounded by design (lossless; worst case the last 32 MiB of each session file as events);
// cynod's own sink drops live events silently on overflow (also during a replay); `replayEnd` therefore never promises complete history.
import { randomBytes } from 'node:crypto';
import type { GameEvent, GameEventBatch, GameEventFamily, GameEventKind, GamelogCharacter } from '@eve-cyno/plugin-api';
import { coded } from './errors';
import type { TailLease } from './taillease';
import type { VaultCache } from './vaultcache';
import { characterKey } from './windowsview';

/** The JSON v1 event cynod emits (cynod/internal/gamelog/wire.go). Go omits `amount` 0, `entityIsPlayer` false and `crit` false. */
export type WireEvent = {
  v: 1; f: number; listener: string; characterId: number; t: number; rx: number; kind: GameEventKind;
  amount?: number; resource?: string; entity?: string; entityIsPlayer?: boolean; weapon?: string; quality?: string; ore?: string;
  crit?: boolean; stop?: string; ewar?: string; direction?: string; notice?: string;
};

/** Which family each kind belongs to. */
export const FAMILY_OF: Readonly<Record<GameEventKind, GameEventFamily>> = {
  DamageIn: 'combat', DamageOut: 'combat', MissIn: 'combat', MissOut: 'combat', RepIn: 'combat', RepOut: 'combat',
  Ewar: 'ewar', NeutIn: 'ewar', NeutOut: 'ewar', NosIn: 'ewar', NosOut: 'ewar',
  MiningYield: 'mining', MiningResidue: 'mining', MiningCompress: 'mining', MiningStop: 'mining',
  Notice: 'notice',
};
const FAMILIES: ReadonlySet<string> = new Set(Object.values(FAMILY_OF));

// Kinds that always carry an amount: the wire omits a zero, so an absent amount on these means 0.
const AMOUNT_KINDS: ReadonlySet<string> = new Set(['DamageIn', 'DamageOut', 'RepIn', 'RepOut', 'NeutIn', 'NeutOut', 'NosIn', 'NosOut', 'MiningYield', 'MiningResidue', 'MiningCompress']);

const STR_MAX = 128;
const WIRE_KEYS: ReadonlySet<string> = new Set(['v', 'f', 'listener', 'characterId', 't', 'rx', 'kind', 'amount', 'resource', 'entity', 'entityIsPlayer', 'weapon', 'quality', 'ore', 'crit', 'stop', 'ewar', 'direction', 'notice']);
const ENUMS: Readonly<Record<'resource' | 'stop' | 'ewar' | 'direction' | 'notice', readonly string[]>> = {
  resource: ['armor', 'shield', 'hull', 'structure', 'capacitor'],
  stop: ['HoldFull', 'AsteroidDepleted', 'TargetLost'],
  ewar: ['scramble', 'disruption', 'jam'],
  direction: ['in', 'out'],
  notice: ['Jump', 'Dock', 'Undock'],
};
const MAX_TIME = 8.64e15; // the largest Date

const isInt = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length <= STR_MAX;

/**
 * Checks one `gamelog.event` from cynod and rebuilds it field by field. Every field is typed and bounded (strings at most 128),
 * unknown kinds, unknown enum values and extra keys are refused (null). The result shares nothing with the input.
 */
export function pickWire(raw: unknown): WireEvent | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!WIRE_KEYS.has(k)) return null;
  const { v, f, listener, characterId, t, rx, kind } = r;
  if (v !== 1 || !isInt(f, 1e6) || !isStr(listener) || !isInt(characterId, Number.MAX_SAFE_INTEGER) || !isInt(t, MAX_TIME) || !isInt(rx, MAX_TIME)) return null;
  if (typeof kind !== 'string' || !Object.hasOwn(FAMILY_OF, kind)) return null; // hasOwn: 'toString' is not a kind
  const w: WireEvent = { v: 1, f, listener, characterId, t, rx, kind: kind as GameEventKind };
  if (r.amount !== undefined) { if (!isInt(r.amount, 1e12)) return null; w.amount = r.amount; }
  if (r.entityIsPlayer !== undefined) { if (typeof r.entityIsPlayer !== 'boolean') return null; w.entityIsPlayer = r.entityIsPlayer; }
  if (r.crit !== undefined) { if (typeof r.crit !== 'boolean') return null; w.crit = r.crit; }
  for (const k of ['entity', 'weapon', 'quality', 'ore'] as const) {
    if (r[k] === undefined) continue;
    if (!isStr(r[k])) return null;
    w[k] = r[k];
  }
  for (const k of ['resource', 'stop', 'ewar', 'direction', 'notice'] as const) {
    if (r[k] === undefined) continue;
    if (typeof r[k] !== 'string' || !ENUMS[k].includes(r[k])) return null;
    w[k] = r[k];
  }
  return w;
}

export type Timers = { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void; now(): number };
export const REAL_TIMERS: Timers = {
  setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h; },
  clearTimeout: h => clearTimeout(h as NodeJS.Timeout),
  now: () => Date.now(),
};

export const BATCH_MS = 250;
export const BATCH_MAX = 500;
export const REPLAY_TIMEOUT_MS = 60_000; // cynod's replay has this long to end, else the hub ends it with what it has
export const AFTER_CUT_MAX = 20_000; // live events kept while a replay runs; the oldest beyond it are counted in `dropped`

/**
 * One window at a time: the first item starts a 250 ms timer, the batch leaves when it fires. A new window can only start with a later
 * item, so two batches are never closer than 250 ms (at most 4 per second); nothing is sent for an empty window. When a window gets more
 * than 500 items the newest 500 are kept and `dropped` counts the rest. `stop` discards what is pending. `build` gives the batch its
 * shape: game events and chat lines share everything else.
 */
export class Batcher<T, B> {
  private items: T[] = [];
  private dropped = 0;
  private timer: unknown = undefined;

  constructor(private emit: (b: B) => void, private timers: Timers, private build: (items: T[], dropped: number) => B) {}

  push(e: T): void {
    this.items.push(e);
    if (this.items.length >= 2 * BATCH_MAX) this.trim(); // bounded memory under a burst
    if (this.timer === undefined) {
      this.timer = this.timers.setTimeout(() => this.flush(), BATCH_MS); // spacing: the timer starts at a later push, so never from the clock
    }
  }

  /**
   * Counts events that never got here (the replay's live overflow). The count rides on the next live push: with no further live events a
   * non-zero loss is not reported.
   */
  addDropped(n: number): void { this.dropped += n; }

  stop(): void {
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
    this.items = [];
    this.dropped = 0;
  }

  private trim(): void {
    const extra = this.items.length - BATCH_MAX;
    if (extra <= 0) return;
    this.items.splice(0, extra);
    this.dropped += extra;
  }

  private flush(): void {
    this.timer = undefined;
    this.trim();
    const items = this.items, dropped = this.dropped;
    this.items = [];
    this.dropped = 0;
    if (items.length === 0) return;
    this.emit(this.build(items, dropped));
  }
}

export const gameBatch = (events: GameEvent[], dropped: number): GameEventBatch => ({ events, dropped });

export type PageSub = {
  /** The page's unique key `<plugin id>#<page key>` (what the logs path calls `pageKeyOf`). */
  page: string;
  pluginId: string;
  /**
   * `canSendOut(granted, providesServices)`: true means no other party's name for this page. A function is read for EVERY event as defense in depth:
   * `ctx.granted` is the page's own fixed copy and every grant change reloads the plugin (loader revoke/allow -> restart -> runtime.stop ->
   * gamelog.forget -> batcher.stop drops pending batches). Fail closed: a throw, or anything that
   * is not exactly `false`, means "sends out".
   */
  sendsOut: boolean | (() => boolean);
  /** The windows rule's grant half: may this plugin see this vault character id? */
  allows: (characterId: number) => boolean;
  emit: (event: string, data: unknown) => void;
  /** The page went away meanwhile (`begin(...).stale()`): a subscribe that finds it true after waiting for the tail registers nothing. */
  stale?: () => boolean;
};

/**
 * Turns a checked wire event into what a page gets. A fresh object, field by field: `v`, `f` and `listener` do not exist here.
 * `ref` hands out the page's counter number for an entity; it is called only when the entity is withheld. `sendsOut` (a value or a getter,
 * read once per event) withholds the entity unless it is exactly `false` (a throw withholds too: fail closed). `entityIsPlayer` is
 * explicit whenever there is an entity (the wire omits false). A Notice never carries an entity, entityIsPlayer or entityRef.
 */
export function toPluginEvent(w: WireEvent, o: { key: string; characterId?: number; sendsOut: boolean | (() => boolean); ref: (entity: string) => number; replay: boolean }): GameEvent {
  const e: GameEvent = { key: o.key, ...(o.characterId !== undefined ? { characterId: o.characterId } : {}), t: w.t, rx: w.rx, kind: w.kind };
  if (w.amount !== undefined) e.amount = w.amount;
  else if (AMOUNT_KINDS.has(w.kind)) e.amount = 0;
  if (w.resource !== undefined) e.resource = w.resource as GameEvent['resource'];
  if (w.entity !== undefined && w.kind !== 'Notice') {
    const named = namesAllowed(o.sendsOut);
    if (named) e.entity = w.entity;
    e.entityIsPlayer = w.entityIsPlayer === true;
    if (!named) e.entityRef = o.ref(w.entity);
  }
  if (w.weapon !== undefined) e.weapon = w.weapon;
  if (w.quality !== undefined) e.quality = w.quality;
  if (w.ore !== undefined) e.ore = w.ore;
  if (w.crit === true) e.crit = true;
  if (w.stop !== undefined) e.stop = w.stop as GameEvent['stop'];
  if (w.ewar !== undefined) e.ewar = w.ewar as GameEvent['ewar'];
  if (w.direction !== undefined) e.direction = w.direction as GameEvent['direction'];
  if (w.notice !== undefined) e.notice = w.notice as GameEvent['notice'];
  if (o.replay) e.replay = true;
  return e;
}

/** True only when `sendsOut` says exactly `false`; a getter that throws, or any other answer, means the names stay back. */
function namesAllowed(sendsOut: boolean | (() => boolean)): boolean {
  try { return (typeof sendsOut === 'function' ? sendsOut() : sendsOut) === false; } catch { return false; }
}

const REF_CAP = 10_000; // distinct entities remembered per page; past it the table is cleared, numbers are never reused
const CHARACTERS_MAX = 500;

/** A live or replayed wire event with the key and character id its page gets; the event itself is built when it leaves (names rule read last). */
type Rec = { w: WireEvent; key: string; characterId?: number };

/**
 * One replay of one page. `pending` is every live event since the page was marked replaying, in arrival order: `held` (its folder has no
 * cut yet: the replay will contain it, so a cut drops it) and `after` (its folder is cut, or the replay is over: delivered after the
 * history). When cynod's end, the timeout or a failure comes, the held events of folders without a cut simply stay as they are.
 */
type Replay = {
  id: string;
  phase: 'waiting' | 'draining';
  cuts: Set<number>;
  pending: Rec[];
  /** Events evicted from `pending` by AFTER_CUT_MAX: per folder those that were still held (a later cut forgives them), and the rest. */
  lostHeld: Map<number, number>;
  lostAfter: number;
  /** The replayed events in order, `pos` of them already sent. */
  queue: Rec[];
  pos: number;
  timer?: unknown;
};

type PageState = {
  sub: PageSub;
  families: ReadonlySet<GameEventFamily>;
  batcher: Batcher<GameEvent, GameEventBatch>;
  /** entityRef counter: one number per distinct entity string since this subscription (resets with it). */
  refs: Map<string, number>;
  next: number;
  ref: (entity: string) => number;
  replay?: Replay;
};

type CynodSource = { call<T>(method: string, params?: unknown): Promise<T> };

export class GamelogHub {
  private pages = new Map<string, PageState>();
  private timers: Timers;
  /** Replays cynod may still be running, by id (one per page at a time: each reads up to 32 MiB per folder). Outlives the page's state. */
  private cynodReplays = new Map<string, { page: string; done: Promise<void>; finish: () => void }>();

  constructor(private d: {
    events: { on(event: string, fn: (data: unknown) => void): unknown };
    hostKey: () => Buffer; vault: VaultCache; lease: TailLease; cynod: () => CynodSource | undefined; timers?: Timers;
  }) {
    this.timers = d.timers ?? REAL_TIMERS;
    d.events.on('gamelog.event', data => { try { this.onWire(data); } catch { /* one bad event never stops the stream (and carries no name) */ } });
    d.events.on('gamelog.replayCut', data => { try { this.onReplayCut(data); } catch { /* see above */ } });
    d.events.on('gamelog.replayEvents', data => { try { this.onReplayEvents(data); } catch { /* see above */ } });
    d.events.on('gamelog.replayEnd', data => { try { this.onReplayEnd(data); } catch { /* see above */ } });
  }

  /**
   * Starts (or replaces) the page's subscription. The caller has checked the families against the grant. A second call for the same page
   * is a reload: new families, a new batcher, a new entity counter. Resolves once cynod has the tail; it never rejects for a failed send
   * (the lease retries) but throws `unavailable` when `s.stale()` says the page went away while waiting, after removing only its own state.
   * With `replay: 'session'` the page is marked replaying (fresh 16-hex id) before cynod is asked; see the file header and `onReplay*`.
   * The replay runs on its own: this resolves without waiting for it, and a failed replay ends as an empty one (`replayEnd`).
   */
  async subscribe(s: PageSub, p: { families: GameEventFamily[]; replay: 'none' | 'session' }): Promise<{ families: GameEventFamily[] }> {
    if (typeof s.page !== 'string' || !s.page.startsWith(s.pluginId + '#')) throw coded('bad_params', 'page key');
    const families = [...new Set(p.families.filter(f => FAMILIES.has(f)))];
    if (families.length === 0) { this.forgetPage(s.page); return { families }; }
    const old = this.pages.get(s.page);
    if (old) { old.batcher.stop(); this.stopReplay(old); }
    const st: PageState = {
      sub: s, families: new Set(families), refs: new Map(), next: 0,
      batcher: new Batcher(b => { try { s.emit('gamelog.events', b); } catch { /* a dead page must not stop the others */ } }, this.timers, gameBatch),
      ref: entity => this.refOf(st, entity),
    };
    if (p.replay === 'session') {
      st.replay = { id: randomBytes(8).toString('hex'), phase: 'waiting', cuts: new Set(), pending: [], lostHeld: new Map(), lostAfter: 0, queue: [], pos: 0 };
    }
    this.pages.set(s.page, st);
    this.d.vault.ensure(); // listener-less events and ids need the vault
    await this.d.lease.want('gamelog:' + s.page, { lines: false, events: true });
    if (s.stale?.() === true) {
      if (this.pages.get(s.page) === st) this.forgetPage(s.page); // only our own registration: a newer load of the page stays
      throw coded('unavailable', 'page was reloaded');
    }
    if (st.replay && this.pages.get(s.page) === st) void this.runReplay(st, st.replay);
    return { families };
  }

  /**
   * The characters with a log, keyed for `pluginId` (no Listener name leaves here). A character with neither a Listener nor a vault
   * name is left out. `allows` is the grant half of the windows rule for `characterId`.
   */
  async characters(pluginId: string, allows: (id: number) => boolean): Promise<GamelogCharacter[]> {
    const c = this.d.cynod();
    if (!c) throw coded('unavailable', 'game events are not available');
    await this.d.vault.settled();
    const raw = await c.call<unknown>('gamelog.characters');
    if (!Array.isArray(raw)) return [];
    const out: GamelogCharacter[] = [];
    for (const it of raw.slice(0, CHARACTERS_MAX)) {
      const r = (it !== null && typeof it === 'object' ? it : {}) as Record<string, unknown>;
      if (!isInt(r.characterId, Number.MAX_SAFE_INTEGER) || !isStr(r.listener) || !isInt(r.lastLineAt, MAX_TIME) || !isInt(r.eventLines, 1000)) continue;
      if (typeof r.parsedShare !== 'number' || !(r.parsedShare >= 0 && r.parsedShare <= 1)) continue;
      const name = this.nameOf(r.listener, r.characterId);
      if (name === undefined) continue;
      const id = this.vaultIdOf(name, r.characterId);
      out.push({
        key: characterKey(this.d.hostKey(), pluginId, name),
        ...(id !== undefined && allowed(allows, id) ? { characterId: id } : {}),
        lastLineAt: r.lastLineAt, parsedShare: r.parsedShare, eventLines: r.eventLines,
      });
    }
    return out;
  }

  /** The page went away: its batcher stops (pending events are discarded) and its tail want ends. Idempotent. */
  forgetPage(page: string): void {
    const st = this.pages.get(page);
    if (st) { st.batcher.stop(); this.stopReplay(st); this.pages.delete(page); }
    this.d.lease.drop('gamelog:' + page);
  }

  /** The plugin is stopped, unloaded or lost its grant: every page of it ends. Idempotent. */
  forget(pluginId: string): void {
    for (const [page, st] of [...this.pages]) {
      if (st.sub.pluginId !== pluginId) continue;
      st.batcher.stop();
      this.stopReplay(st);
      this.pages.delete(page);
    }
    this.d.lease.dropPlugin(pluginId);
  }

  holds(pluginId: string): boolean {
    for (const st of this.pages.values()) if (st.sub.pluginId === pluginId) return true;
    return false;
  }

  /** Replays not yet ended (history still being sent, or waiting for cynod). */
  pendingReplays(): number {
    let n = 0;
    for (const st of this.pages.values()) if (st.replay) n++;
    return n;
  }

  private refOf(st: PageState, entity: string): number {
    let n = st.refs.get(entity);
    if (n === undefined) {
      if (st.refs.size >= REF_CAP) st.refs.clear();
      n = ++st.next;
      st.refs.set(entity, n);
    }
    return n;
  }

  /** The key name: the trimmed Listener, else the vault's name of the character id; undefined means the event has no name and is dropped. */
  private nameOf(listener: string, characterId: number): string | undefined {
    const n = listener.trim();
    if (n !== '') return n;
    if (characterId <= 0) return undefined;
    const byName = this.d.vault.idByName();
    if (!byName) { this.d.vault.ensure(); return undefined; }
    for (const [name, id] of byName) if (id === characterId) return name;
    return undefined;
  }

  /**
   * The windows rule's vault half: the character's vault id, or undefined. The wire's id (0 = unknown) and the vault's id for the name
   * must agree when both exist; the vault must be known and hold the id (fail closed).
   */
  private vaultIdOf(name: string, wireId: number): number | undefined {
    const ids = this.d.vault.ids(), byName = this.d.vault.idByName();
    if (!ids || !byName) { this.d.vault.ensure(); return undefined; }
    const named = byName.get(name);
    const id = wireId > 0 ? wireId : named;
    if (id === undefined || (named !== undefined && named !== id)) return undefined;
    return ids.has(id) ? id : undefined;
  }

  private onWire(data: unknown): void {
    if (this.pages.size === 0) return;
    const w = pickWire(data);
    if (!w) return;
    const family = FAMILY_OF[w.kind];
    let wanted = false;
    for (const st of this.pages.values()) if (st.families.has(family)) { wanted = true; break; }
    if (!wanted) return;
    const name = this.nameOf(w.listener, w.characterId);
    if (name === undefined) return; // no name: dropped for every page
    const vaultId = this.vaultIdOf(name, w.characterId);
    const keys = new Map<string, string>();
    for (const st of this.pages.values()) {
      if (!st.families.has(family)) continue;
      const plugin = st.sub.pluginId;
      let key = keys.get(plugin);
      if (key === undefined) { key = characterKey(this.d.hostKey(), plugin, name); keys.set(plugin, key); }
      const characterId = vaultId !== undefined && allowed(st.sub.allows, vaultId) ? vaultId : undefined;
      const rec: Rec = { w, key, characterId };
      if (st.replay) this.hold(st.replay, rec);
      else st.batcher.push(this.build(st, rec, false));
    }
  }

  private build(st: PageState, r: Rec, replay: boolean): GameEvent {
    return toPluginEvent(r.w, { key: r.key, characterId: r.characterId, sendsOut: st.sub.sendsOut, ref: st.ref, replay });
  }

  private emitBatch(st: PageState, b: GameEventBatch): void {
    try { st.sub.emit('gamelog.events', b); } catch { /* a dead page must not stop the others */ }
  }

  private stopReplay(st: PageState): void {
    const rp = st.replay;
    if (!rp) return;
    if (rp.timer !== undefined) this.timers.clearTimeout(rp.timer);
    st.replay = undefined;
  }

  /** A live event while the page replays: it waits in arrival order; the oldest go when `pending` outgrows AFTER_CUT_MAX (bounded memory). */
  private hold(rp: Replay, r: Rec): void {
    rp.pending.push(r);
    if (rp.pending.length >= 2 * AFTER_CUT_MAX) this.evict(rp);
  }

  private evict(rp: Replay): void {
    const extra = rp.pending.length - AFTER_CUT_MAX;
    if (extra <= 0) return;
    for (const r of rp.pending.splice(0, extra)) {
      const f = r.w.f;
      if (rp.phase === 'waiting' && !rp.cuts.has(f)) rp.lostHeld.set(f, (rp.lostHeld.get(f) ?? 0) + 1); // the replay may still have it
      else rp.lostAfter++;
    }
  }

  private replayOf(id: unknown): { st: PageState; rp: Replay } | undefined {
    if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return undefined;
    for (const st of this.pages.values()) if (st.replay?.id === id) return { st, rp: st.replay };
    return undefined;
  }

  /** The tail is on and cynod is asked once; one cynod replay per page at a time. Any failure ends the replay as an empty one. */
  private async runReplay(st: PageState, rp: Replay): Promise<void> {
    const page = st.sub.page, id = rp.id;
    const mine = (): boolean => this.pages.get(page) === st && st.replay === rp;
    try {
      const prev = [...this.cynodReplays.values()].find(r => r.page === page);
      if (prev) await prev.done;
      if (!mine()) return;
      const c = this.d.cynod();
      if (!c) { this.endReplay(st, rp); return; }
      let finish!: () => void;
      const done = new Promise<void>(r => { finish = r; });
      const timer = this.timers.setTimeout(() => {
        this.cynodReplays.delete(id); finish();
        if (mine()) this.endReplay(st, rp);
      }, REPLAY_TIMEOUT_MS);
      this.cynodReplays.set(id, { page, done, finish: () => { this.timers.clearTimeout(timer); this.cynodReplays.delete(id); finish(); } });
      try { await c.call('gamelog.replay', { replayId: id }); } catch {
        this.cynodReplays.get(id)?.finish(); // `unsupported` (the stream is off), a dead cynod, a timeout: no history, live goes on
        if (mine()) this.endReplay(st, rp);
      }
    } catch { /* nothing here carries a name; the replay then ends by its timeout or the page going away */ }
  }

  /** cynod snapshotted folder `f`: the held live events of `f` are in the replay, so they are dropped; later ones are `after`. */
  private onReplayCut(data: unknown): void {
    const m = (data !== null && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const hit = this.replayOf(m.replayId);
    if (!hit || hit.rp.phase !== 'waiting' || !isInt(m.f, 1e6)) return;
    const { rp } = hit, f = m.f;
    if (rp.cuts.has(f)) return;
    rp.cuts.add(f);
    rp.pending = rp.pending.filter(r => r.w.f !== f);
    rp.lostHeld.delete(f);
  }

  private onReplayEvents(data: unknown): void {
    const m = (data !== null && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const hit = this.replayOf(m.replayId);
    if (!hit || hit.rp.phase !== 'waiting' || !Array.isArray(m.events)) return;
    const { st, rp } = hit, plugin = st.sub.pluginId;
    const keys = new Map<string, string>();
    for (const raw of m.events) {
      const w = pickWire(raw);
      if (!w || !st.families.has(FAMILY_OF[w.kind])) continue;
      if (!rp.cuts.has(w.f)) continue; // no cut yet: its held live events are not dropped, so this would deliver them twice (cynod sends the cut first)
      const name = this.nameOf(w.listener, w.characterId);
      if (name === undefined) continue;
      let key = keys.get(name);
      if (key === undefined) { key = characterKey(this.d.hostKey(), plugin, name); keys.set(name, key); }
      const vaultId = this.vaultIdOf(name, w.characterId);
      rp.queue.push({ w, key, characterId: vaultId !== undefined && allowed(st.sub.allows, vaultId) ? vaultId : undefined });
    }
  }

  private onReplayEnd(data: unknown): void {
    const m = (data !== null && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (typeof m.replayId === 'string') this.cynodReplays.get(m.replayId)?.finish();
    const hit = this.replayOf(m.replayId);
    if (hit) this.endReplay(hit.st, hit.rp);
  }

  /** The history is complete (or as complete as it will get): from now every live event is `after`, and the queue leaves, paced. */
  private endReplay(st: PageState, rp: Replay): void {
    if (st.replay !== rp || rp.phase !== 'waiting') return;
    rp.phase = 'draining';
    this.drain(st, rp);
  }

  /** One replay batch (at most 500), the next 250 ms later; the last one carries `replayEnd` and hands the `after` events to the batcher. */
  private drain(st: PageState, rp: Replay): void {
    rp.timer = undefined;
    if (st.replay !== rp) return;
    const chunk = rp.queue.slice(rp.pos, rp.pos + BATCH_MAX);
    rp.pos += chunk.length;
    const last = rp.pos >= rp.queue.length;
    this.emitBatch(st, { events: chunk.map(r => this.build(st, r, true)), dropped: 0, ...(last ? { replayEnd: true as const } : {}) });
    if (!last) { rp.timer = this.timers.setTimeout(() => this.drain(st, rp), BATCH_MS); return; }
    st.replay = undefined;
    this.evict(rp);
    let lost = rp.lostAfter;
    for (const n of rp.lostHeld.values()) lost += n;
    st.batcher.addDropped(lost);
    for (const r of rp.pending) st.batcher.push(this.build(st, r, false));
  }
}

function allowed(allows: (id: number) => boolean, id: number): boolean {
  try { return allows(id) === true; } catch { return false; }
}
