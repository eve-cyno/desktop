// The kernel every Assets service shares: the check order, the refusals, the counted characters, the size guard and the one log line.
// `assets.owned` (service/owned.ts) and, `assets.stock` (service/stock.ts) and `assets.industry` run every method through
// `serviceKernel(...).method(...)`, so the order below holds for all of them.
//
// Every method runs these checks in this order; the first that fails decides the answer:
//   1. no `ctx` (the host did not attest the call); no switch is read before it                  -> bad_params  `the host did not attest the caller`
//   2a. the accept rule refuses (service/accept.ts)                                                 -> unavailable `Assets answers built-in plugins only`
//   2b. the service's sharing setting is off (`gate` says no; only the boolean true is on)            -> unavailable `sharing is off in Assets`
//      The accept rule runs before any setting or store read, so a refused consumer's answer is one constant whatever the switch or the store
//      says. The two texts differ on purpose: Industry tells a refused install from a switch that is off by the text.
//   3. the store is not open: `storeReady` resolves null, rejects, or is still pending after STORE_WAIT_MS of the clock; or the store answers `unavailable`
//      to the sync_state read of the method's kind                                                  -> unavailable `Assets cannot open its data`
//   4. params (`parse`; the handler never trusts the broker)                                         -> bad_params with the service's own fixed text
//   5. the method's reads (`body`): a store `unavailable` is step 3's text, any other failure        -> internal    `query failed`
//   6. the size guard: the answer's JSON is more than ANSWER_MAX_BYTES UTF-8 bytes                    -> the method's own code and fixed text
// No message holds a digit. The log gets exactly one line per call: `<iface>.<method> ok` or `<iface>.<method> <code>`, nothing else.
import type { CharactersPort, Clock, PermissionsPort, ServiceContext, SettingsPort, SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import { syncedOwnersQuery } from '../store/queries-owned.js';
import { ALLOWED_CONSUMERS, acceptsCaller } from './accept.js';

/**
 * The size guard: an answer whose JSON is more than this many UTF-8 bytes is refused before the broker's own check (Buffer.byteLength of the JSON against
 * 256 KiB, host/src/jsonvalue.ts) would turn it into internal. Bytes, not characters: a place name may hold multi-byte characters.
 */
export const ANSWER_MAX_BYTES = 245_760;
/** How long a handler waits for a store that is still opening, inside the broker's 30 s. */
export const STORE_WAIT_MS = 20_000;

/**
 * The refusal texts every service shares (steps 1, 2, 3 and 5). None holds a digit. A refused consumer gets `notOfficial` whatever the switch or the
 * store says; an accepted consumer with the switch off gets `sharingOff`. `notOfficial` is a wire contract: Industry matches it byte for byte
 * (plugins/industry/src/assets/client.ts), so a rename takes two steps (Industry accepts old and new, then Assets switches).
 */
export const SERVICE_MESSAGES = {
  sharingOff: 'sharing is off in Assets',
  notAttested: 'the host did not attest the caller',
  notOfficial: 'Assets answers built-in plugins only',
  noData: 'Assets cannot open its data',
  queryFailed: 'query failed',
} as const;

/** A refusal as the broker passes it on: `{ code, message }`. */
export type ServiceCode = 'bad_params' | 'unavailable' | 'not_found' | 'internal';
export type ServiceError = Error & { code: ServiceCode };

// ---- refusals: only errors made here pass with their own code and text; any other error is a failed read (step 5) or a store that is down (step 3).
const refusals = new WeakSet<object>();
/** A refusal with a fixed text. The text must hold no digit. */
export function refusal(code: ServiceCode, message: string): ServiceError {
  const e = Object.assign(new Error(message), { code }) as ServiceError;
  refusals.add(e);
  return e;
}
export const isRefusal = (e: unknown): e is ServiceError => typeof e === 'object' && e !== null && refusals.has(e);
/** A store error: `unavailable` (the database is down) is step 3, anything else a failed query (step 5). The store's own text never passes. */
export function storeFailure(e: unknown): ServiceError {
  if (isRefusal(e)) return e;
  return (e as { code?: unknown } | null)?.code === 'unavailable' ? refusal('unavailable', SERVICE_MESSAGES.noData) : refusal('internal', SERVICE_MESSAGES.queryFailed);
}

/** The size guard (step 6): `answer` as is, or the refusal `code` with `message` when its JSON is more than ANSWER_MAX_BYTES UTF-8 bytes. Never a cut answer. */
export function guardSize<T>(answer: T, message: string, code: ServiceCode = 'unavailable'): T {
  if (new TextEncoder().encode(JSON.stringify(answer)).length > ANSWER_MAX_BYTES) throw refusal(code, message);
  return answer;
}

// ---- the sync_state of one kind, and the counted characters

const num = (v: SqlValue | undefined): number => Number(v);
const minOf = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

/** Per owner with a sync_state row of a kind: whether every such row has a snapshot, the oldest `data_as_of` and the oldest `last_ok_at` among them. */
export interface Synced { snapshot: boolean; asOf: number | null; lastOkAt: number | null }

/** Every owner with a sync_state row of `kind`, folded over its subjects. */
export async function readSynced(store: Pick<Store, 'all'>, kind: string): Promise<Map<number, Synced>> {
  const out = new Map<number, Synced>();
  for (const r of (await store.all(syncedOwnersQuery(kind))).rows) {
    const owner = num(r[0]);
    const snapshot = r[2] !== null;
    const lastOkAt = snapshot ? num(r[2]) : null;
    const asOf = snapshot && r[3] !== null ? num(r[3]) : null;
    const had = out.get(owner);
    out.set(owner, had === undefined ? { snapshot, asOf, lastOkAt }
      : { snapshot: had.snapshot && snapshot, asOf: minOf(had.asOf, asOf), lastOkAt: minOf(had.lastOkAt, lastOkAt) });
  }
  return out;
}

/**
 * C, the counted characters: ctx.characterIds ∩ characters.list() (read now) ∩ owners with a sync_state row of the method's kind
 * (`synced`), then ∩ `filter` when given. A filter narrows and never widens; an unknown id is dropped without a word. Sorted ascending.
 */
export async function countedCharacters(synced: ReadonlyMap<number, unknown>, characters: CharactersPort, ctx: ServiceContext, filter: readonly number[] | null = null): Promise<number[]> {
  const attested = new Set(ctx.characterIds);
  // The host's character list is no store: its failure, whatever its code, is a failed read (internal), never step 3's `unavailable`.
  const list = await characters.list().catch(() => { throw refusal('internal', SERVICE_MESSAGES.queryFailed); });
  const listed = new Set(list.map((c) => c.id));
  const asked = filter === null ? null : new Set(filter);
  return [...synced.keys()].filter((id) => attested.has(id) && listed.has(id) && (asked === null || asked.has(id))).sort((a, b) => a - b);
}

// ---- the kernel

export interface ServiceDeps {
  /** The store the page opens. Resolves null when the page will not open one or opening failed. A handler waits for it at most STORE_WAIT_MS of `clock`. */
  storeReady: Promise<Store | null>;
  /** Read on every call: a character the host no longer lists is left out at once. */
  characters: CharactersPort;
  /** The service's sharing setting is read on every call; nothing is cached. */
  settings: SettingsPort;
  clock: Clock;
  /**
   * The plugin-level ESI grants (`permissions`, API 1.17.0): corporation rows need the corporation scopes granted (corp-scope.ts). Read once
   * per call, only for a call that asks for corporation rows with `shareCorp` on. Absent (a host without the namespace): no corporation scope is granted.
   */
  permissions?: Pick<PermissionsPort, 'get'>;
  /** The consumer allowlist. Default ALLOWED_CONSUMERS (service/accept.ts). */
  allowed?: readonly string[];
  /** Where the one line per call goes. Default `console.info`. */
  log?: (line: string) => void;
}

/** A handler as the host calls it: the params as received, the attested consumer id and the attested context (absent when the host sent none). */
export type Handler<R> = (params: unknown, consumer: string, ctx: ServiceContext | undefined) => Promise<R>;

/** What a method's body gets once checks 1 to 4 have passed. */
export interface Checked<P> {
  store: Store;
  ctx: ServiceContext;
  consumer: string;
  p: P;
  /** The sync_state of the method's kind, read in step 3. */
  synced: ReadonlyMap<number, Synced>;
  /** The settings as step 2 read them: a body that needs another switch (`shareCorp`) reads it here, never a second time. */
  settings: Readonly<Record<string, unknown>>;
}

export interface MethodSpec<P, R> {
  /** Step 2b, after the accept rule: whether the service's sharing setting lets the call on. */
  gate(settings: Readonly<Record<string, unknown>>): boolean;
  /** The sync_state kind whose owners can be counted (`assets`, `blueprints`, `jobs`). */
  kind: string;
  /** Step 4: the params, or a `refusal('bad_params', ...)`. */
  parse(params: unknown): P;
  /** Step 5: the answer, from fixed keys only. */
  body(c: Checked<P>): R | Promise<R>;
  /** Step 6: the refusal of an answer above ANSWER_MAX_BYTES. */
  tooLarge: { code: ServiceCode; message: string };
}

export interface ServiceKernel {
  /** One method of the service: checks 1 to 6 in order around `spec.body`, and exactly one log line per call. */
  method<P, R>(name: string, spec: MethodSpec<P, R>): Handler<R>;
}

/** The kernel of the service `iface` over `deps`. Nothing runs until a call arrives; the store wait is shared by its methods. */
export function serviceKernel(iface: string, deps: ServiceDeps): ServiceKernel {
  const allowed = deps.allowed ?? ALLOWED_CONSUMERS;
  const log = deps.log ?? ((line: string) => { console.info(line); });
  // A store that fails to open is a store that is not there (step 3). The handler is attached at once, so a rejection is never unhandled.
  const ready = deps.storeReady.then((s) => s ?? null, () => null);
  let opened: { store: Store | null } | null = null;
  void ready.then((store) => { opened = { store }; });

  /** The store, or null when it will not open or is still opening after STORE_WAIT_MS of the clock. */
  function waitStore(): Promise<Store | null> {
    if (opened !== null) return Promise.resolve(opened.store);
    return new Promise((resolve) => {
      const timer = deps.clock.setTimeout(() => resolve(null), STORE_WAIT_MS);
      void ready.then((store) => { deps.clock.clearTimeout(timer); resolve(store); });
    });
  }

  async function checked<P, R>(spec: MethodSpec<P, R>, params: unknown, consumer: string, ctx: ServiceContext | undefined): Promise<R> {
    // 1. attestation, before any switch is read
    if (typeof ctx !== 'object' || ctx === null || !Array.isArray(ctx.characterIds)) throw refusal('bad_params', SERVICE_MESSAGES.notAttested);
    // 2a. the accept rule (built in or first party, on the list, egress reviewed), before any setting or store read: a refused answer is one constant
    if (!acceptsCaller(ctx, consumer, allowed)) throw refusal('unavailable', SERVICE_MESSAGES.notOfficial);
    // 2b. sharing (read on every call)
    const settings = await deps.settings.get();
    if (!spec.gate(settings)) throw refusal('unavailable', SERVICE_MESSAGES.sharingOff);
    // 3. the store: open, and answering (the sync_state read every method needs)
    const store = await waitStore();
    if (store === null) throw refusal('unavailable', SERVICE_MESSAGES.noData);
    const synced = await readSynced(store, spec.kind).catch((e: unknown) => { throw storeFailure(e); });
    // 4. params
    const p = spec.parse(params);
    // 5. the method's reads
    let result: R;
    try { result = await spec.body({ store, ctx, consumer, p, synced, settings }); } catch (e) { throw storeFailure(e); }
    // 6. the size guard, below the broker's 256 KiB
    return guardSize(result, spec.tooLarge.message, spec.tooLarge.code);
  }

  return {
    method<P, R>(name: string, spec: MethodSpec<P, R>): Handler<R> {
      return async (params, consumer, ctx) => {
        try {
          const r = await checked(spec, params, consumer, ctx);
          log(`${iface}.${name} ok`);
          return r;
        } catch (e) {
          const err = isRefusal(e) ? e : refusal('internal', SERVICE_MESSAGES.queryFailed);
          log(`${iface}.${name} ${err.code}`);
          throw err;
        }
      };
    },
  };
}
