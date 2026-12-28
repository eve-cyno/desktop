// Host method registry and dispatcher (no Electron). Every plugin call goes through Dispatcher.dispatch: it rate limits,
// refuses what the plugin was not granted with the SAME reply as an unknown method, and turns every failure into a
// coded error. Plugin input reaches a method only through that method's own `pick`, which builds a fresh object.
import type { ErrorCode, Feature, Namespace } from '@eve-cyno/plugin-api';
import { coded, isHostError } from '../errors';
import type { ApiErrorCode } from '../errors';
import type { ManifestV1 } from '../manifest';
import type { Granted } from '../grants';
import { IMPLEMENTED, namespacesFor } from '../namespaces';
import { MAX_INBOUND_BYTES, exceedsBytes } from '../sizecap';
import { TokenBuckets } from '../tokenbucket';
import { scrubRefusal } from '../logfile';

/** A page of a plugin: its main page (`key: 'main'`) or, later, an overlay page. */
export type PageRef = { key: string; overlayId?: number };

export type CallCtx = {
  manifest: ManifestV1;
  granted: Granted;
  cynod: { call<T>(method: string, params?: unknown): Promise<T> };
  /** Sends an event to this plugin page only. */
  emit(event: string, data: unknown): void;
  /** The page the call came from (default: the main page). */
  page?: PageRef;
  /** The page connection's number (plugins.ts): the store's reply port belongs to it. Absent in selftests. */
  storePage?: number;
  /** The preload's id of this call; set by `dispatch`. */
  callId?: number;
};

/**
 * A method's result that means "answered through another channel": `dispatch` returns a reply with `direct` set and the caller posts nothing.
 * `db.*` answers over the page's reply port (store-proc.ts), so main never copies the rows; an error still takes the ordinary reply.
 */
export const DIRECT: unique symbol = Symbol('direct');

/** `feature` is the namespace the grant must cover: a Feature, or `host`, which every plugin has. */
export type MethodDef<P, R> = {
  name: string;
  /** `host`: every plugin. `test`: fixtures of a test build only. */
  feature: Feature | 'host' | 'test';
  /**
   * Not counted against the plugin's request bucket. Only for a method whose volume is bounded by something the host issued
   * (`services.result`: one reply per host-issued callId, unknown ids dropped before any work).
   */
  exemptRate?: boolean;
  pick(raw: unknown): P;
  run(ctx: CallCtx, p: P): Promise<R>;
};

export type Reply = { id: number; result?: unknown; error?: { code: ErrorCode; message: string; retryAt?: number }; direct?: true };

export const RATE_PER_SECOND = 100;
const API_CODES: ReadonlySet<string> = new Set<ErrorCode>(
  ['not_permitted', 'bad_params', 'not_found', 'unavailable', 'timeout', 'rate_limited', 'too_large', 'service_conflict', 'internal']);
// Codes of the sidecar (and its transport) that are not API codes, and what a plugin sees instead.
const FROM_SIDECAR: Record<string, ErrorCode> = {
  scope_missing: 'not_permitted', unknown_character: 'not_found',
  sidecar_down: 'unavailable', unsupported: 'unavailable', keychain_unavailable: 'unavailable', sso_unavailable: 'unavailable',
  invalid_grant: 'unavailable', invalid_token: 'unavailable', // a dead refresh token: the user has to sign the character in again
};
const MAX_NAME = 64;
const REFUSAL_WINDOW_MS = 60_000;
const REFUSAL_LINES_PER_MIN = 30;
const MAX_REFUSAL_KEYS = 256;
const MAX_MESSAGE = 200;

/** A failure raised by the host itself, with an API code and a message that is safe to show a plugin. One helper with `coded`. */
export const fail = (code: ApiErrorCode, message: string): Error & { code: ApiErrorCode } => coded(code, message) as Error & { code: ApiErrorCode };

/**
 * API 1.27.0: a host `unavailable` error that names the earliest time (epoch ms) the host downloads again (`HostError.retryAt`; the `market.hubs` back-off while no copy is
 * held). The reply passes `retryAt` on only for a host error with the code `unavailable` and a whole number of at least 0; every other error replies `{ code, message }`.
 */
export const unavailableUntil = (message: string, retryAt: number): Error & { code: ApiErrorCode; retryAt: number } =>
  Object.assign(fail('unavailable', message), { retryAt });
const retryAtOf = (err: unknown, code: ErrorCode): number | undefined => {
  if (code !== 'unavailable' || !isHostError(err)) return undefined;
  const at = (err as { retryAt?: unknown }).retryAt;
  return typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 ? at : undefined;
};

// Errors whose whole message a plugin sees, "field: reason" prefix included (the fit bridge: its texts name the field). Only `keepWhole` adds to it.
const wholeMessage = new WeakSet<object>();
/** Marks a host error so `toApiError` keeps its message whole (still capped at MAX_MESSAGE). Used by the fit bridge only. */
export const keepWhole = <E extends object>(e: E): E => { wholeMessage.add(e); return e; };

// What a plugin sees of a failure. Sidecar text (paths, panics, character ids) never passes verbatim: only the text of
// bad_params, not_permitted and scope_missing does, minus any "code: " prefix and capped. Everything else is a fixed message.
function toApiError(err: unknown): { code: ErrorCode; message: string; raw: string } {
  const e = err as { code?: unknown; message?: unknown } | null;
  const raw = typeof e?.code === 'string' ? e.code : '';
  const code: ErrorCode = API_CODES.has(raw) ? raw as ErrorCode : FROM_SIDECAR[raw] ?? 'internal';
  const own = isHostError(err);
  // The database's refusals keep the layer that made them (`guard: ...`, `sql: ...`, `cursor: ...`, `owned: ...`): the plugin API README promises that text and createFakeDb throws it.
  const keep = own && typeof e?.message === 'string' && (/^(guard|sql|cursor|owned): /.test(e.message) || wholeMessage.has(err as object));
  const text = typeof e?.message === 'string' ? (keep ? e.message : e.message.replace(/^[a-z_]+: /, '')).slice(0, MAX_MESSAGE) : '';
  let message: string;
  if (own) message = text;                                   // written by the host
  else if (raw === 'unknown_character') message = 'character'; // the same words as the host's own not_found
  else if (code === 'bad_params' || code === 'not_permitted' || code === 'rate_limited') message = text || code; // the sidecar's rate_limited texts are fixed strings
  else if (raw === 'invalid_grant' || raw === 'invalid_token') message = 're-authorization needed';
  else if (code === 'unavailable') message = 'service unavailable';
  else if (code === 'timeout') message = 'timed out';
  else if (code === 'not_found') message = 'not found';
  else message = 'internal error';
  return { code: message === 'internal error' ? 'internal' : code, message, raw };
}

export class Dispatcher {
  private defs = new Map<string, MethodDef<unknown, unknown>>();
  private buckets: TokenBuckets;
  private implemented: ReadonlySet<Namespace>;
  private now: () => number;
  private testFixture: (pluginId: string) => boolean;
  private builtIn: (pluginId: string) => boolean;
  private firstPartyExempt: (pluginId: string) => boolean;

  /**
   * `builtIn`: whether the plugin was loaded from the built-in source (namespaces.ts `data`); without it no plugin is built-in. `firstPartyExempt`:
   * the registry's first-party verdict (namespaces.ts `chat` and `data`); without it no plugin is exempt.
   */
  constructor(opts: { implemented?: ReadonlySet<Namespace>; now?: () => number; testFixture?: (pluginId: string) => boolean; builtIn?: (pluginId: string) => boolean; firstPartyExempt?: (pluginId: string) => boolean } = {}) {
    this.testFixture = opts.testFixture ?? (() => false);
    this.builtIn = opts.builtIn ?? (() => false);
    this.firstPartyExempt = opts.firstPartyExempt ?? (() => false);
    this.implemented = opts.implemented ?? IMPLEMENTED;
    this.now = opts.now ?? Date.now;
    this.buckets = new TokenBuckets(RATE_PER_SECOND, this.now);
  }

  register<P, R>(def: MethodDef<P, R>): void {
    if (this.defs.has(def.name)) throw new Error(`method ${def.name} is registered twice`);
    this.defs.set(def.name, def as MethodDef<unknown, unknown>);
  }

  /** Drops a plugin's rate bucket (the plugin was unloaded). */
  forget(pluginId: string): void {
    this.buckets.delete(pluginId);
    this.lineWindows.delete(pluginId);
    for (const [k, v] of this.refusals) if (v.pluginId === pluginId) this.refusals.delete(k);
  }

  // Token bucket: 100 tokens, refilled at 100 per second, per plugin.
  private take(pluginId: string): boolean { return this.buckets.take(pluginId); }

  // One line per plugin + method + code (+ raw code) per minute; the lines it held back are counted on the next one (or, when the key expires or is evicted, added to the plugin's suppressed count).
  // A plugin logs at most REFUSAL_LINES_PER_MIN lines a minute; the rest are counted and reported as
  // `(suppressed N)` on its first line of the next minute. The message goes through scrubRefusal: the broker's texts carry the ESI path with
  // a character id. Bounded: 256 keys; at the limit the expired ones go first, then the oldest.
  private refusals = new Map<string, { at: number; held: number; pluginId: string }>();
  private lineWindows = new Map<string, { at: number; lines: number; suppressed: number }>();
  private logRefusal(pluginId: string, method: string, code: ErrorCode, message: string, raw: string | null): void {
    const now = this.now();
    const rawTag = raw === null ? '' : ` raw=${/^[A-Za-z_]{1,40}$/.test(raw) ? raw : 'uncoded'}`;
    const key = `${pluginId}\n${method}\n${code}${rawTag}`;
    const prev = this.refusals.get(key);
    if (prev && now - prev.at < REFUSAL_WINDOW_MS) { prev.held++; return; }
    if (prev) this.refusals.delete(key); // re-added below as the newest
    else if (this.refusals.size >= MAX_REFUSAL_KEYS) this.evictRefusals(now);
    this.refusals.set(key, { at: now, held: 0, pluginId });
    const who = scrubRefusal(pluginId);
    let w = this.lineWindows.get(pluginId);
    if (w && now - w.at >= REFUSAL_WINDOW_MS) {
      if (w.suppressed > 0) console.warn(`host method refused: plugin=${who} (suppressed ${w.suppressed})`);
      w = undefined;
    }
    if (!w) { w = { at: now, lines: 0, suppressed: 0 }; this.lineWindows.set(pluginId, w); }
    if (w.lines >= REFUSAL_LINES_PER_MIN) { w.suppressed += 1 + (prev?.held ?? 0); return; }
    w.lines++;
    const more = prev && prev.held > 0 ? ` (${prev.held} more since the last line)` : '';
    console.warn(`host method refused: ${scrubRefusal(method)} plugin=${who} code=${code}${rawTag} message=${scrubRefusal(message)}${more}`);
  }
  /** Makes room: drops the expired keys, or the oldest when none expired. The lines they held back are not logged here (that would bypass
   *  the per-plugin cap); each is added to its plugin's `suppressed` count, reported on that plugin's first line of the next minute. */
  private evictRefusals(now: number): void {
    let gone = 0;
    const drop = (k: string, v: { held: number; pluginId: string }): void => {
      gone++; this.refusals.delete(k);
      const w = this.lineWindows.get(v.pluginId);
      if (w && v.held > 0) w.suppressed += v.held;
    };
    for (const [k, v] of this.refusals) if (now - v.at >= REFUSAL_WINDOW_MS) drop(k, v);
    if (gone === 0) { const oldest = this.refusals.entries().next(); if (!oldest.done) drop(oldest.value[0], oldest.value[1]); }
  }

  async dispatch(ctx: CallCtx, msg: { id: number; method: string; params?: unknown }): Promise<Reply> {
    const id = msg.id;
    const name = typeof msg.method === 'string' ? msg.method.slice(0, MAX_NAME) : '';
    const err = (code: ErrorCode, message: string, raw: string | null = null, retryAt?: number): Reply => {
      this.logRefusal(ctx.manifest.id, name || '<none>', code, message, raw);
      return { id, error: retryAt === undefined ? { code, message } : { code, message, retryAt } };
    };
    const def = this.defs.get(name);
    // Unknown and not granted are one reply, so a plugin cannot probe which methods or permissions exist. That includes the rate
    // exemption: it applies only to a method the plugin is granted, so an ungranted `services.result` costs a token like any
    // unknown method and cannot be told apart from one by its rate behaviour.
    const known = def !== undefined && typeof msg.method === 'string' && msg.method.length <= MAX_NAME &&
      (def.feature === 'test' ? this.testFixture(ctx.manifest.id) : namespacesFor(ctx.granted, this.implemented, ctx.manifest, this.builtIn(ctx.manifest.id), this.firstPartyExempt(ctx.manifest.id)).includes(def.feature));
    if (!known || def.exemptRate !== true) {
      if (!this.take(ctx.manifest.id)) return err('rate_limited', name);
    }
    if (!known) return err('not_permitted', name);
    // Before `pick` and before any JSON or clone-heavy work: a bounded walk that stops at the cap (the preload refuses these
    // calls already; this is the host's own check of whatever arrives on the port).
    let tooLarge = true; // a walk that throws cannot prove the size: refuse, never reject dispatch
    try { tooLarge = exceedsBytes(msg.params, MAX_INBOUND_BYTES); } catch { /* stays true */ }
    if (tooLarge) return err('too_large', 'params larger than 2 MiB');
    try {
      const p = def.pick(msg.params);
      const result = await def.run({ ...ctx, callId: id }, p);
      return result === DIRECT ? { id, direct: true } : { id, result };
    } catch (e) {
      const a = toApiError(e);
      // The raw sidecar code is logged for the failures that hide it from the plugin (the plugin sees only 'internal error' etc.).
      return err(a.code, a.message, a.code === 'internal' || a.code === 'unavailable' || a.code === 'timeout' ? (a.raw || 'uncoded') : null, retryAtOf(e, a.code));
    }
  }
}
