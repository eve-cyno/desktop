// The host's presence service: online, location, ship, wallet and skill queue of the user's own characters, read through
// cynod's ESI broker as the reserved id `eve-cyno.host.presence`. One queue of due calls, one timer, one call at a time at least
// MIN_GAP_MS apart. It polls only between start() and stop() (a consumer is visible). Pure: the clock, the timers and the ESI call are
// injected. Never logs a character name, id or value.
import type { VaultCharacter } from './vaultservice';
import type { EsiGet, NameCache } from './presencenames';
import { readFailure } from './presencefmt';
import {
  FIELD_KEYS, type FieldKey, type LocationV, type OnlineV, type PresenceData, type PresenceRaw, type PresenceSnapshot,
  type QueueEntry, type ReadFailure, type Stamped,
} from './presencesnap';

export type { EsiGet } from './presencenames';
export type { FieldKey, PresenceRaw, PresenceData, QueueEntry } from './presencesnap';

export const HOST_ESI_ID = 'eve-cyno.host.presence';
export const ONLINE_SCOPE = 'esi-location.read_online.v1';
export const PRESENCE_SCOPES = [
  ONLINE_SCOPE, 'esi-location.read_location.v1', 'esi-location.read_ship_type.v1',
  'esi-wallet.read_character_wallet.v1', 'esi-skills.read_skillqueue.v1',
] as const;
export const ONLINE_EVERY_MS = 60_000;
export const PLACE_EVERY_MS = 60_000;
export const SLOW_EVERY_MS = 300_000;
export const MIN_GAP_MS = 1_000;
export const STALE_FACTOR = 3;
/** The longest one call may hold the gate: above cynod.ts ESI_GET_HOST_LIMIT_MS (30 s), so cynod's own `timeout` answers first. */
export const CALL_HOLD_MS = 35_000;
/** A failing read is asked again after its interval, then twice as long each time, never more than this apart. */
export const MAX_BACKOFF_MS = 15 * 60_000;
const NAME_RETRY_MS = 10 * 60_000;
const PAUSE_FALLBACK_MS = 60_000;
/** cynod codes the page shows through a state of their own (not shared, re-authorise, unavailable): no "Could not read" for them. */
const OWN_STATE = new Set(['scope_missing', 'invalid_grant', 'invalid_token', 'sidecar_down', 'keychain_unavailable']);

type Timers = { set(fn: () => void, ms: number): unknown; clear(t: unknown): void };
const ROUTES: Record<FieldKey, { path: (id: number) => string; scope: string; every: number }> = {
  online: { path: id => `/characters/${id}/online`, scope: PRESENCE_SCOPES[0], every: ONLINE_EVERY_MS },
  location: { path: id => `/characters/${id}/location`, scope: PRESENCE_SCOPES[1], every: PLACE_EVERY_MS },
  ship: { path: id => `/characters/${id}/ship`, scope: PRESENCE_SCOPES[2], every: PLACE_EVERY_MS },
  wallet: { path: id => `/characters/${id}/wallet`, scope: PRESENCE_SCOPES[3], every: SLOW_EVERY_MS },
  queue: { path: id => `/characters/${id}/skillqueue`, scope: PRESENCE_SCOPES[4], every: SLOW_EVERY_MS },
};
const PLACE: FieldKey[] = ['location', 'ship'];
const SLOW: FieldKey[] = ['wallet', 'queue'];

/**
 * Spaces calls at least `gap` ms apart, in order. Shared with the name cache so every host call keeps the same pace. A call that has not
 * ended after CALL_HOLD_MS fails with code `timeout` and frees the gate: one call that never answers must not hold every later one.
 */
export class CallGate {
  private last = -Infinity;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly now: () => number, private readonly timers: Timers, private readonly gap = MIN_GAP_MS, private readonly hold = CALL_HOLD_MS) {}
  run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(async () => {
      const wait = this.last + this.gap - this.now();
      if (wait > 0) await new Promise<void>(r => this.timers.set(r, wait));
      const prev = this.last;
      this.last = this.now();
      try {
        const out = await this.bounded(fn());
        if (out === undefined) this.last = prev; // no call went out: the slot is free again
        return out;
      } catch (e) { if ((e as { code?: unknown })?.code === 'paused') this.last = prev; throw e; }
    });
    this.chain = p.then(() => undefined, () => undefined);
    return p;
  }
  private bounded<T>(p: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const t = this.timers.set(() => reject({ code: 'timeout' }), this.hold);
      p.then(v => { this.timers.clear(t); resolve(v); }, e => { this.timers.clear(t); reject(e); });
    });
  }
}

/** The host's ESI call over cynod's `esi.get`: the reserved id, the app version and the five presence scopes; public paths carry no character. */
export function hostEsiGet(call: (method: string, params: object) => Promise<unknown>, version: string): EsiGet {
  return async (characterId, p) => {
    const r = await call('esi.get', {
      ...(characterId === null ? {} : { characterId }), path: p, granted: [...PRESENCE_SCOPES], pluginId: HOST_ESI_ID, pluginVersion: version, compatDate: '',
    }) as { status?: unknown; body?: unknown } | null;
    return { status: typeof r?.status === 'number' ? r.status : 0, body: r?.body }; // cache and error-limit metadata stay in cynod
  };
}

/** The name cache's ESI call: paced by the shared gate, and refused (code `paused`) while the service is stopped or paused. */
export function nameEsiGet(gate: CallGate, esiGet: EsiGet, allows: () => boolean): EsiGet {
  return (c, p) => gate.run(async () => {
    if (!allows()) throw { code: 'paused' };
    return esiGet(c, p);
  });
}

type CharState = {
  data: PresenceData;
  due: Record<FieldKey, number>;
  fetched: Set<FieldKey>;       // place fields read since start (offline characters are read once)
  missing: Set<FieldKey>;       // an answer scope_missing: not called until the vault list changes
  reauth: boolean;              // an answer unavailable: needs re-authorisation until the vault list changes
  online: boolean | undefined;  // the latest online answer
  sig: string | undefined;      // the vault's view of the character when the marks were set: they clear only when it changes
  failed: Partial<Record<FieldKey, ReadFailure & { n: number }>>; // the latest failed read per field until an answer replaces it; n: failures in a row
};

const sigOf = (c: VaultCharacter): string => `${[...c.scopes].sort().join(' ')}|${c.needsReauth ? 1 : 0}|${c.refreshedAt}`;
const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const rec = (x: unknown): Record<string, unknown> | undefined => (typeof x === 'object' && x !== null && !Array.isArray(x) ? x as Record<string, unknown> : undefined);
const str = (x: unknown): string | undefined => (typeof x === 'string' && x.length <= 64 ? x : undefined);
const codeOf = (e: unknown): string => (typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : 'error');

function parseField(key: FieldKey, body: unknown): unknown | undefined {
  const r = rec(body);
  switch (key) {
    case 'online': return r && typeof r.online === 'boolean' ? { online: r.online, lastLogin: str(r.last_login), lastLogout: str(r.last_logout) } satisfies OnlineV : undefined;
    case 'location': return r && isId(r.solar_system_id)
      ? { systemId: r.solar_system_id, stationId: isId(r.station_id) ? r.station_id : undefined, structureId: isId(r.structure_id) ? r.structure_id : undefined } satisfies LocationV : undefined;
    case 'ship': return r && isId(r.ship_type_id) ? { typeId: r.ship_type_id } : undefined;
    case 'wallet': return typeof body === 'number' && Number.isFinite(body) ? body : undefined;
    case 'queue': {
      if (!Array.isArray(body) || body.length > 200) return undefined;
      const q: { e: QueueEntry; pos: number }[] = [];
      for (const [i, x] of body.entries()) {
        const o = rec(x);
        if (!o || !isId(o.skill_id) || typeof o.finished_level !== 'number') return undefined;
        q.push({ e: { skillId: o.skill_id, level: o.finished_level, start: str(o.start_date), finish: str(o.finish_date) }, pos: typeof o.queue_position === 'number' ? o.queue_position : i });
      }
      return q.sort((a, b) => a.pos - b.pos).map(x => x.e); // ESI's array order is not promised
    }
  }
}

export type PresenceDeps = {
  esiGet: EsiGet;
  characters: () => VaultCharacter[];
  names: NameCache;
  now: () => number;
  timers: Timers;
  onChange: () => void;
  snapshot: PresenceSnapshot;
  /** Subscribes to the vault's character list refresh (`VaultService.onList`); returns the unsubscribe. */
  onList: (fn: () => void) => () => void;
  /** Shared pacing; one is made when absent. */
  gate?: CallGate;
  /** One line when a field starts failing (the field and the reason; never an id, a name or a value). */
  log?: (s: string) => void;
};

export class PresenceService {
  private readonly chars = new Map<number, CharState>();
  private readonly gate: CallGate;
  private running = false;
  private busy = false;
  private gen = 0;
  private timer: unknown;
  private pausedUntil = 0;
  private down = false;
  private pauseOpen = false; // a pause ended or is running: the names are asked again when calls are allowed
  private lastState: 'ok' | 'paused' | 'unavailable' = 'ok';
  /** The characters whose names were asked for since the last full rewarm (a list that adds one asks for that one). */
  private readonly warmed = new Set<number>();
  /** A name lookup failed: the names are asked for again after NAME_RETRY_MS (an offline character is read once, so nothing else would). */
  private nameRetry: unknown;
  /** A call got no answer in time and no call has been answered since: a character with nothing to show yet shows that, not the loading form. */
  private stalledAt: number | undefined;
  /** `<field>:<reason>` already logged; a field's entries go once no character's read of it fails any more. */
  private readonly logged = new Set<string>();

  constructor(private readonly d: PresenceDeps) {
    this.gate = d.gate ?? new CallGate(d.now, d.timers);
    for (const [id, data] of d.snapshot.load()) {
      const st = this.fresh();
      for (const k of FIELD_KEYS) { const f = data[k]; if (f) (st.data as Record<string, unknown>)[k] = { ...f, snap: true }; }
      this.chars.set(id, st);
    }
    d.onList(() => this.vaultChanged());
  }

  // ---- control ------------------------------------------------------------------------------------------------------------
  start(): void {
    if (this.running) return;
    this.running = true;
    this.gen++;
    this.memo = undefined;
    this.stalledAt = undefined; // a new run asks again
    const now = this.d.now();
    for (const c of this.d.characters()) { const st = this.stateOf(c.id); st.sig = sigOf(c); this.initDue(st, c, now); }
    this.arm();
    this.rewarm(); // lookups refused while stopped; cached names cost no call
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.gen++;
    if (this.timer !== undefined) { this.d.timers.clear(this.timer); this.timer = undefined; }
    if (this.nameRetry !== undefined) { this.d.timers.clear(this.nameRetry); this.nameRetry = undefined; }
    this.d.snapshot.flush();
    this.d.names.flush();
    this.d.onChange?.(); // the top bar's ESI row drops its failing state: nothing is read now
  }

  /** True while a call may go out: started and not inside a pause. The name lookups ask this too. */
  allowsCalls(): boolean { return this.running && this.d.now() >= this.pausedUntil; }

  /** One refresh now (the overview opened): one character, or all. */
  refresh(characterId?: number): void {
    const now = this.d.now();
    for (const c of this.d.characters()) {
      if (characterId !== undefined && c.id !== characterId) continue;
      const st = this.stateOf(c.id);
      st.due.online = now;
      for (const k of SLOW) st.due[k] = now;
      for (const k of PLACE) if (st.online === true || !st.fetched.has(k)) st.due[k] = now;
    }
    if (this.running) this.arm();
  }

  /** An `esi.paused` for the host id: no calls until `until` (epoch ms); the values stay. */
  paused(until: number): void {
    if (!Number.isFinite(until)) return;
    this.pausedUntil = Math.max(this.pausedUntil, until);
    this.pauseOpen = true;
    this.changed();
    if (this.running) this.arm();
  }

  /** When the pause ends (epoch ms), or null while no pause is on. */
  pauseEnd(): number | null { return this.d.now() < this.pausedUntil ? this.pausedUntil : null; }

  state(): 'ok' | 'paused' | 'unavailable' {
    if (this.down) return 'unavailable';
    return this.d.now() < this.pausedUntil ? 'paused' : 'ok';
  }

  /**
   * The reads that fail now, for the top bar: how many (a field of a character), for how many characters, and the plain reasons (distinct,
   * "not found (404)"). No id, no name. A read leaves it with its next answer; nothing runs while the service is stopped, so nothing fails.
   */
  failing(): { reads: number; characters: number; reasons: string[] } {
    const out = { reads: 0, characters: 0, reasons: [] as string[] };
    if (!this.running) return out;
    const byId = this.byId();
    for (const [id, st] of this.chars) {
      const c = byId.get(id);
      if (!c) continue;
      let any = false;
      for (const k of FIELD_KEYS) {
        const f = st.failed[k];
        if (!f || !this.eligible(c, st, k)) continue; // a field no longer read (scope gone, needs re-authorising, scope missing) is not failing
        out.reads++; any = true;
        const why = readFailure(f);
        if (!out.reasons.includes(why)) out.reasons.push(why);
      }
      if (any) out.characters++;
    }
    return out;
  }

  /**
   * The last values with their times, the fields the character does not share, whether it needs re-authorising, and the latest failed read no
   * answer has replaced (its own, or `timeout` while ESI answers no call at all).
   */
  raw(characterId: number): PresenceRaw {
    const st = this.chars.get(characterId);
    const c = this.byId().get(characterId);
    const out: PresenceRaw = { notShared: [], reauth: false };
    if (c) {
      out.reauth = c.needsReauth || (st?.reauth ?? false);
      out.notShared = FIELD_KEYS.filter(k => !c.scopes.includes(ROUTES[k].scope) || (st?.missing.has(k) ?? false));
    }
    if (st) for (const k of FIELD_KEYS) {
      const f = st.data[k];
      if (f && (!c || c.scopes.includes(ROUTES[k].scope))) (out as Record<string, unknown>)[k] = structuredClone(f); // a field whose scope is gone is not shown
    }
    let last: ReadFailure | undefined;
    if (st) for (const k of FIELD_KEYS) {
      const f = st.failed[k];
      if (f && !out.notShared.includes(k) && (!last || f.at >= last.at)) last = f;
    }
    if (!last && this.stalledAt !== undefined) last = { code: 'timeout', at: this.stalledAt };
    if (last) out.failure = { code: last.code, ...(last.status !== undefined ? { status: last.status } : {}), at: last.at };
    return out;
  }

  /** A value is stale when it came from the snapshot and no poll replaced it yet, or is older than 3x its interval. */
  stale(characterId: number, key: FieldKey): boolean {
    const st = this.chars.get(characterId);
    const f = st?.data[key];
    if (!f) return false;
    if (f.snap === true) return true;
    if (PLACE.includes(key) && st!.online === false) return false; // an offline character is read once: its age shows as "last seen"
    return this.d.now() - f.at > STALE_FACTOR * ROUTES[key].every;
  }

  // ---- vault list ---------------------------------------------------------------------------------------------------------
  private vaultChanged(): void {
    this.memo = undefined;
    const list = this.d.characters();
    const ids = new Set(list.map(c => c.id));
    for (const id of [...this.chars.keys()]) if (!ids.has(id)) this.chars.delete(id);
    this.d.snapshot.keep(ids);
    for (const id of [...this.warmed]) if (!ids.has(id)) this.warmed.delete(id);
    const now = this.d.now();
    for (const c of list) {
      const st = this.stateOf(c.id);
      const sig = sigOf(c);
      if (st.sig !== undefined && st.sig !== sig) { // the scopes or the sign-in changed: a failing read is asked again now, without its back-off
        st.missing.clear(); st.reauth = false;
        for (const k of FIELD_KEYS) { const f = st.failed[k]; if (f) { f.n = 0; if (st.due[k] !== Infinity) st.due[k] = now; } }
      }
      st.sig = sig;
      let dropped = false;
      for (const k of FIELD_KEYS) if (st.data[k] && !c.scopes.includes(ROUTES[k].scope)) { delete st.data[k]; dropped = true; } // revoked: not shared any more
      if (dropped) this.d.snapshot.put(c.id, st.data);
      if (this.running) this.initDue(st, c, now, true);
    }
    this.changed();
    if (this.running) {
      this.arm();
      const fresh = new Set(list.filter(c => !this.warmed.has(c.id)).map(c => c.id));
      if (fresh.size > 0) this.rewarm(fresh); // the first list, or a character added: their names
    }
  }

  // ---- scheduling ---------------------------------------------------------------------------------------------------------
  private fresh(): CharState {
    return { data: {}, due: { online: Infinity, location: Infinity, ship: Infinity, wallet: Infinity, queue: Infinity }, fetched: new Set(), missing: new Set(), reauth: false, online: undefined, sig: undefined, failed: {} };
  }
  private stateOf(id: number): CharState {
    let st = this.chars.get(id);
    if (!st) { st = this.fresh(); this.chars.set(id, st); }
    return st;
  }
  private eligible(c: VaultCharacter, st: CharState, key: FieldKey): boolean {
    return !c.needsReauth && !st.reauth && c.scopes.includes(ROUTES[key].scope) && !st.missing.has(key);
  }

  /** Due times at start (and for a character the list just changed). `keep` leaves times that are already set. */
  private initDue(st: CharState, c: VaultCharacter, now: number, keep = false): void {
    if (!keep || st.due.online === Infinity) st.due.online = now;
    for (const k of SLOW) {
      if (keep && st.due[k] !== Infinity) continue;
      const at = st.data[k]?.at;
      st.due[k] = at !== undefined && !st.data[k]?.snap ? at + ROUTES[k].every : now;
    }
    // Place fields wait for the online answer; without the online scope the answer never comes, so they are read once.
    if (!keep) for (const k of PLACE) { const at = st.data[k]?.at; st.due[k] = st.online === true ? (at !== undefined && !st.data[k]?.snap ? at + ROUTES[k].every : now) : Infinity; }
    if (!this.eligible(c, st, 'online')) for (const k of PLACE) if (!st.fetched.has(k) && st.due[k] === Infinity) st.due[k] = now;
  }

  private memo: Map<number, VaultCharacter> | undefined;
  /** The vault's list by id, built once per turn (the vault rebuilds every row on each `characters()`). */
  private byId(): Map<number, VaultCharacter> {
    if (!this.memo) { this.memo = new Map(this.d.characters().map(c => [c.id, c])); queueMicrotask(() => { this.memo = undefined; }); }
    return this.memo;
  }

  private nextDue(now: number, onlyDue: boolean): { c: VaultCharacter; key: FieldKey; due: number } | undefined {
    let best: { c: VaultCharacter; key: FieldKey; due: number } | undefined;
    for (const c of this.byId().values()) {
      const st = this.chars.get(c.id);
      if (!st) continue;
      for (const k of FIELD_KEYS) {
        const due = st.due[k];
        if (due === Infinity || (onlyDue && due > now) || !this.eligible(c, st, k)) continue;
        if (!best || due < best.due) best = { c, key: k, due };
      }
    }
    return best;
  }

  private arm(): void {
    if (this.timer !== undefined) { this.d.timers.clear(this.timer); this.timer = undefined; }
    if (!this.running) return;
    const now = this.d.now();
    const next = this.nextDue(now, false);
    const paused = this.pausedUntil > now;
    if (!next && !paused) return;
    const at = Math.max(next?.due ?? 0, this.pausedUntil);
    this.timer = this.d.timers.set(() => void this.wake(), Math.max(0, at - now));
  }

  private async wake(): Promise<void> {
    this.timer = undefined;
    if (!this.running) return;
    if (this.state() !== this.lastState) this.changed(); // the end of a pause
    if (this.busy) return; // the running call re-arms when it ends
    const now = this.d.now();
    if (now < this.pausedUntil) { this.arm(); return; }
    if (this.pauseOpen) { this.pauseOpen = false; this.rewarm(); } // lookups refused during the pause
    const task = this.nextDue(now, true);
    if (!task) { this.arm(); return; }
    this.busy = true;
    try { await this.call(task.c, task.key); }
    finally { this.busy = false; if (this.running) this.arm(); }
  }

  private async call(c: VaultCharacter, key: FieldKey): Promise<void> {
    const gen = this.gen;
    const st = this.chars.get(c.id);
    if (!st) return;
    const route = ROUTES[key];
    const asked = this.d.now();
    st.due[key] = asked + route.every; // the normal cadence; a failure moves it later (back-off), never into a loop
    let res: { status: number; body: unknown } | undefined;
    let err: unknown;
    try {
      res = await this.gate.run(async () => {
        // The gate may have held this call for seconds: look again right before it goes out.
        if (gen !== this.gen || !this.running) return undefined;
        const cur = this.byId().get(c.id);
        if (!cur || this.chars.get(c.id) !== st || !this.eligible(cur, st, key)) return undefined;
        if (this.d.now() < this.pausedUntil) { st.due[key] = this.pausedUntil; return undefined; }
        return this.d.esiGet(c.id, route.path(c.id));
      });
    } catch (e) { err = e; }
    if (gen !== this.gen || !this.running) return; // stopped meanwhile: nothing is recorded
    if (this.chars.get(c.id) !== st) return; // removed (or replaced) while the call was in flight: the answer is dropped
    const cur = this.byId().get(c.id) ?? c;
    const now = this.d.now();
    if (err !== undefined) {
      const code = codeOf(err);
      this.fail(cur, st, key, code, now);
      if (code === 'timeout') this.stalledAt ??= now; // ESI answers nothing: every character still waiting says so
      if (!OWN_STATE.has(code)) this.readFailed(st, key, { code, at: now }, asked);
      this.changed();
      return;
    }
    if (!res) return;
    this.down = false;
    this.stalledAt = undefined;
    const v = res.status === 200 ? parseField(key, res.body) : undefined;
    if (v === undefined) { // any other failure keeps the last value (it turns stale after 3x the interval); with none, the view shows why
      this.readFailed(st, key, res.status === 200 || res.status === 0 ? { code: 'unreadable', at: now } : { code: 'status', status: res.status, at: now }, asked);
      this.changed();
      return;
    }
    if (st.failed[key]) {
      delete st.failed[key];
      if (![...this.chars.values()].some(s => s.failed[key])) for (const t of [...this.logged]) if (t.startsWith(`${key}:`)) this.logged.delete(t); // a later failure is news again
    }
    (st.data as Record<string, Stamped<unknown>>)[key] = { v, at: now };
    this.after(st, key, v, now);
    this.d.snapshot.put(c.id, st.data);
    this.warm(key, v, now);
    this.changed();
  }

  /** cynod's own codes (the plugin API renames them, the host sees them raw). */
  private fail(c: VaultCharacter, st: CharState, key: FieldKey, code: string, now: number): void {
    if (code === 'scope_missing') { st.missing.add(key); st.sig = sigOf(c); st.due[key] = Infinity; if (key === 'online') this.initDue(st, c, now, true); }
    else if (code === 'invalid_grant' || code === 'invalid_token') { st.reauth = true; st.sig = sigOf(c); for (const k of FIELD_KEYS) st.due[k] = Infinity; }
    else if (code === 'rate_limited') { this.pausedUntil = Math.max(this.pausedUntil, now + PAUSE_FALLBACK_MS); this.pauseOpen = true; } // its end asks for the names refused meanwhile
    else if (code === 'sidecar_down' || code === 'keychain_unavailable') this.down = true;
  }

  /**
   * A read failed (the last value stays). The failure is kept until an answer replaces it, the read is asked again later and later
   * (its interval, doubled each time, at most MAX_BACKOFF_MS), and one log line says so the first time (the field and the reason only).
   */
  private readFailed(st: CharState, key: FieldKey, f: ReadFailure, asked: number): void {
    const n = (st.failed[key]?.n ?? 0) + 1;
    st.failed[key] = { ...f, n };
    if (st.due[key] !== Infinity) st.due[key] = asked + Math.min(ROUTES[key].every * 2 ** (n - 1), MAX_BACKOFF_MS);
    // the place fields wait for the online answer; when it fails they are read once, as without the online scope
    if (key === 'online') for (const k of PLACE) if (!st.fetched.has(k) && st.due[k] === Infinity) st.due[k] = asked;
    const why = f.code === 'status' ? String(f.status) : f.code;
    if (!this.logged.has(`${key}:${why}`)) { this.logged.add(`${key}:${why}`); this.d.log?.(`presence: ${key} read failed (${why})`); }
  }

  /** Reschedules the place fields after an answer. */
  private after(st: CharState, key: FieldKey, v: unknown, now: number): void {
    if (key === 'online') {
      const on = (v as OnlineV).online;
      st.online = on;
      for (const k of PLACE) {
        if (on) { if (st.due[k] === Infinity) st.due[k] = now; }
        else if (!st.fetched.has(k)) { if (st.due[k] === Infinity) st.due[k] = now; }
        else st.due[k] = Infinity;
      }
    } else if (PLACE.includes(key)) {
      st.fetched.add(key);
      st.due[key] = st.online === true ? now + ROUTES[key].every : Infinity;
    }
  }

  /** Asks again for the names of every held value (a lookup may have been refused by a stop or a pause, or failed). */
  private rewarm(only?: Set<number>): void {
    const now = this.d.now();
    if (!only) this.warmed.clear();
    // Only characters in the vault's list: a snapshot character the vault no longer holds gets no lookups, and before the first list there is nobody.
    for (const c of this.byId().values()) {
      if (only && !only.has(c.id)) continue;
      this.warmed.add(c.id);
      const st = this.chars.get(c.id);
      if (st) for (const k of ['location', 'ship', 'queue'] as const) { const f = st.data[k]; if (f) this.warm(k, f.v, now); }
    }
  }

  /** The name lookups failed: ask again later, once. */
  private scheduleNameRetry(): void {
    if (!this.running || this.nameRetry !== undefined) return;
    this.nameRetry = this.d.timers.set(() => { this.nameRetry = undefined; if (this.running) this.rewarm(); }, NAME_RETRY_MS);
  }

  /** Asks the name cache for the names this value needs; the views redraw when they arrive. */
  private warm(key: FieldKey, v: unknown, now: number): void {
    const done = () => this.changed();
    const ask = (p: Promise<unknown>) => { void p.then(r => { if (r === null) this.scheduleNameRetry(); done(); }, () => {}); };
    if (key === 'location') {
      const l = v as LocationV;
      ask(this.d.names.system(l.systemId));
      if (l.stationId !== undefined) ask(this.d.names.station(l.stationId));
    } else if (key === 'ship') ask(this.d.names.type((v as { typeId: number }).typeId));
    else if (key === 'queue') {
      const cur = (v as QueueEntry[]).find(e => e.finish !== undefined && Date.parse(e.finish) > now);
      if (cur) ask(this.d.names.type(cur.skillId));
    }
  }

  private changed(): void {
    this.lastState = this.state();
    try { this.d.onChange(); } catch { /* a view's failure must not stop the polling */ }
  }
}

