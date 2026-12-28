// The `assets.owned` service: what other plugins may learn from Assets. It answers totals only: how many of some types the
// counted characters own, and what they are worth by their latest value points. This is the only data that leaves the plugin to another plugin, so the
// contract below is the privacy contract; test/service-owned.test.ts, service-worth.test.ts, service-boot.test.ts and l6-owned.large.test.ts pin it.
//
// Every handler runs the shared check order of service/common.ts; the first that fails decides the answer:
//   1. no `ctx` (the host did not attest the call); no switch is read before it
//                                                                          -> bad_params  `the host did not attest the caller`
//   2a. the accept rule refuses (service/accept.ts: neither builtIn nor firstParty is true, the consumer is not on the list, or an attested egress path
//      is not reviewed for it or `egress` is not an array), before any setting or
//      store read, so the answer is one constant whatever the switch or the store says 
//                                                                          -> unavailable `Assets answers built-in plugins only` (OWNED_MESSAGES.notOfficial, the wire text of service/common.ts)
//   2b. settings `shareOwned !== true` (absent or not a boolean is off; only the boolean true is on)
//                                                                          -> unavailable `sharing is off in Assets`
//   3. the store is not open: `storeReady` resolves null, rejects, or is still pending after STORE_WAIT_MS of the clock; or the store answers `unavailable`
//                                                                          -> unavailable `Assets cannot open its data`
//   4. params the schema should have refused (the handler never trusts the broker): an unknown key, a wrong type, an id out of range, a duplicate id, more than
//      100 character ids or 1 000 type ids, more than OWNER_MAX_TYPES type ids with `by: 'owner'` -> bad_params with a fixed text of OWNED_MESSAGES
//   5. a query fails (any other store error)                               -> internal    `query failed`
//   6. the answer's JSON is more than ANSWER_MAX_BYTES UTF-8 bytes (240 KiB)  -> bad_params `answer too large; ask for fewer types`
// No message holds a digit. The log gets exactly one line per call: `assets.owned.<method> ok` or `assets.owned.<method> <code>`, nothing else.
//
// Characters counted (service/common.ts countedCharacters): C = ctx.characterIds ∩ characters.list() (read on every call) ∩ owners with an
// `assets` row in sync_state, then ∩ params.characterIds when given. A filter narrows and never widens; an unknown id is dropped without a word. Only
// `holder_kind = 'char'` rows and points count (corporation holdings are in no answer).
//
// Answers are built by the result constructors below, from fixed keys only: a row object can never reach the caller by a spread. Never in an answer: an
// item id, a location, a container, a flag, a name, a row, an order, a journal entry, a contract, a filter, a scope or a custom price.
// Assets keeps nothing per call or per consumer; there is no timer and no request: an answer is one store read.
import type { ServicesPort, SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import { latestPointsQuery, ownedSumsQuery } from '../store/queries-owned.js';
import { coveragePercent } from '../logic/coverage.js';
import {
  SERVICE_MESSAGES, countedCharacters, refusal, serviceKernel, type Checked, type Handler, type ServiceCode, type ServiceDeps, type ServiceError, type Synced,
} from './common.js';

export { ANSWER_MAX_BYTES, STORE_WAIT_MS } from './common.js';

/** The interface id in plugin.json `contributes.services`. */
export const OWNED_IFACE = 'assets.owned';
/** The three methods of OWNED_IFACE, in the order `register` hands them to the host. */
export const OWNED_METHODS = ['status', 'owned', 'worth'] as const;
export type OwnedMethod = typeof OWNED_METHODS[number];

/** `owned` with `by: 'owner'` takes at most this many type ids (not in the schema, so the handler checks it). */
export const OWNER_MAX_TYPES = 100;

/** The fixed texts of every refusal. None holds a digit. */
export const OWNED_MESSAGES = {
  sharingOff: SERVICE_MESSAGES.sharingOff,
  notAttested: SERVICE_MESSAGES.notAttested,
  notOfficial: SERVICE_MESSAGES.notOfficial,
  noData: SERVICE_MESSAGES.noData,
  badParams: 'params do not match the method',
  duplicateIds: 'ids must not repeat',
  ownerTypes: 'too many types for by owner; ask for fewer types',
  queryFailed: SERVICE_MESSAGES.queryFailed,
  tooLarge: 'answer too large; ask for fewer types',
} as const;

/** A refusal as the broker passes it on: `{ code, message }`. */
export type OwnedCode = Exclude<ServiceCode, 'not_found'>;
export type OwnedError = ServiceError;

// ---- results: named types from fixed keys only.
// `Fixed<T>` carries a brand that exists only in the type system (the symbol is never created, so JSON never sees it). Only the constructors below make
// a value of these types, and each copies its keys one by one: a handler that returns `{ ...row }` or a row object does not compile.
declare const fixedKeys: unique symbol;
type Fixed<T> = T & { readonly [fixedKeys]: true };

/** `status`: is there anything to answer? */
export type StatusResult = Fixed<{
  /** some counted character has a complete asset snapshot (`last_ok_at` set) */
  readonly ready: boolean;
  /** |C| */
  readonly characters: number;
  /** every counted character has a snapshot; false when no character is counted */
  readonly complete: boolean;
  /** the oldest `data_as_of` among counted characters with a snapshot; null when none has one */
  readonly asOf: number | null;
}>;
/** One owner of one asked type (`by: 'owner'` only). */
export type OwnedOwner = Fixed<{ readonly characterId: number; readonly quantity: number }>;
/** One asked type that some counted character owns. `owners` is present only with `by: 'owner'`: quantity desc, then character id asc, only owners with some. */
export type OwnedItem = Fixed<{ readonly typeId: number; readonly quantity: number; readonly owners?: readonly OwnedOwner[] }>;
/** `owned`: `asOf`, `characters` and `complete` as `status`; `items` only the asked types owned by someone in C, in the order asked. */
export type OwnedResult = Fixed<{
  readonly asOf: number | null;
  readonly characters: number;
  readonly complete: boolean;
  readonly items: readonly OwnedItem[];
}>;
/** One counted character with a value point (`by: 'owner'` only): its five lines summed, and its coverage rounded like the Worth tab's coverage. */
export type WorthOwner = Fixed<{ readonly characterId: number; readonly total: number; readonly coverage: number }>;
/** `worth`: the latest value point of each counted character, all five lines on. */
export type WorthResult = Fixed<{
  /** the oldest `taken_at` of the points used; null when none */
  readonly asOf: number | null;
  /** the oldest `price_as_of` of the points used; null when none */
  readonly priceAsOf: number | null;
  readonly characters: number;
  /** every counted character has a value point and no point used has a null line (`null_lines` 0); false when no character is counted */
  readonly complete: boolean;
  /** Σ of the five lines of the points used; null when no counted character has a point */
  readonly total: number | null;
  /** Σ priced / Σ items rounded like the Worth tab's coverage (0-100); null when no point or no item */
  readonly coverage: number | null;
  /** sorted by character id; present only with `by: 'owner'` */
  readonly owners?: readonly WorthOwner[];
}>;

export function statusResult(v: { ready: boolean; characters: number; complete: boolean; asOf: number | null }): StatusResult {
  return { ready: v.ready, characters: v.characters, complete: v.complete, asOf: v.asOf } as StatusResult;
}
export function ownedOwner(v: { characterId: number; quantity: number }): OwnedOwner {
  return { characterId: v.characterId, quantity: v.quantity } as OwnedOwner;
}
export function ownedItem(v: { typeId: number; quantity: number; owners?: readonly OwnedOwner[] }): OwnedItem {
  return (v.owners === undefined ? { typeId: v.typeId, quantity: v.quantity } : { typeId: v.typeId, quantity: v.quantity, owners: v.owners }) as OwnedItem;
}
export function ownedResult(v: { asOf: number | null; characters: number; complete: boolean; items: readonly OwnedItem[] }): OwnedResult {
  return { asOf: v.asOf, characters: v.characters, complete: v.complete, items: v.items } as OwnedResult;
}
export function worthOwner(v: { characterId: number; total: number; coverage: number }): WorthOwner {
  return { characterId: v.characterId, total: v.total, coverage: v.coverage } as WorthOwner;
}
export function worthResult(v: {
  asOf: number | null; priceAsOf: number | null; characters: number; complete: boolean; total: number | null; coverage: number | null; owners?: readonly WorthOwner[];
}): WorthResult {
  const base = { asOf: v.asOf, priceAsOf: v.priceAsOf, characters: v.characters, complete: v.complete, total: v.total, coverage: v.coverage };
  return (v.owners === undefined ? base : { ...base, owners: v.owners }) as WorthResult;
}

// ---- the service

/** The deps of the service: the shared ServiceDeps (service/common.ts); `settings.shareOwned` is read on every call. */
export type OwnedDeps = ServiceDeps;

/** A handler as the host calls it: the params as received, the attested consumer id and the attested context (absent when the host sent none). */
export type OwnedHandler<R> = Handler<R>;

export interface OwnedService {
  /** `{ characterIds? }` -> StatusResult. */
  status: OwnedHandler<StatusResult>;
  /** `{ characterIds?, typeIds, by? }` -> OwnedResult: one grouped query over `asset` (`holder_kind = 'char'`, index `asset_type`). */
  owned: OwnedHandler<OwnedResult>;
  /** `{ characterIds?, by? }` -> WorthResult: the latest `value_point` per counted character (`holder_kind = 'char'`). */
  worth: OwnedHandler<WorthResult>;
  /** Hands the three handlers to `services.handle` for OWNED_IFACE. The page calls it first in `startPage`, before any await. */
  register(services: ServicesPort): void;
}

// ---- params (step 4 of the check order): the schema's rules again, by hand; the handler never trusts the broker.
interface Params { characterIds: readonly number[] | null; typeIds: readonly number[]; by: 'total' | 'owner' }
const PARAM_KEYS: Record<OwnedMethod, readonly string[]> = { status: ['characterIds'], owned: ['characterIds', 'typeIds', 'by'], worth: ['characterIds', 'by'] };
const MAX_CHARACTER_IDS = 100;
const MAX_TYPE_IDS = 1000;

/** 1 to `max` ids (integers from 1 to 2^53 - 1), else null. */
function idList(v: unknown, max: number): number[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > max) return null;
  return v.every((x) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1) ? v as number[] : null;
}
function parseParams(method: OwnedMethod, params: unknown): Params {
  const bad = (): never => { throw refusal('bad_params', OWNED_MESSAGES.badParams); };
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return bad();
  const p = params as Record<string, unknown>;
  if (Object.keys(p).some((k) => !PARAM_KEYS[method].includes(k))) return bad();
  const characterIds = 'characterIds' in p ? idList(p.characterIds, MAX_CHARACTER_IDS) ?? bad() : null;
  const typeIds = method === 'owned' ? idList(p.typeIds, MAX_TYPE_IDS) ?? bad() : [];
  const by = p.by === undefined || p.by === 'total' ? 'total' : p.by === 'owner' ? 'owner' : bad();
  for (const list of [characterIds ?? [], typeIds]) if (new Set(list).size !== list.length) throw refusal('bad_params', OWNED_MESSAGES.duplicateIds);
  if (by === 'owner' && typeIds.length > OWNER_MAX_TYPES) throw refusal('bad_params', OWNED_MESSAGES.ownerTypes);
  return { characterIds, typeIds, by };
}

// ---- reads and sums (rows are read by position; a row object never leaves this file)

const num = (v: SqlValue | undefined): number => Number(v);
const minOf = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

/** `status` of a member set (`owned` repeats its asOf, characters and complete). */
function statusOf(members: readonly number[], synced: ReadonlyMap<number, Synced>): StatusResult {
  let withSnapshot = 0;
  let asOf: number | null = null;
  for (const id of members) {
    const s = synced.get(id);
    if (s?.snapshot !== true) continue;
    withSnapshot++;
    asOf = minOf(asOf, s.asOf);
  }
  return statusResult({ ready: withSnapshot > 0, characters: members.length, complete: members.length > 0 && withSnapshot === members.length, asOf });
}

async function ownedOf(store: Store, members: readonly number[], st: StatusResult, p: Params): Promise<OwnedResult> {
  const byType = new Map<number, { characterId: number; quantity: number }[]>();
  if (members.length > 0) {
    for (const r of (await store.all(ownedSumsQuery(members, p.typeIds))).rows) {
      const typeId = num(r[1]);
      const list = byType.get(typeId) ?? [];
      list.push({ characterId: num(r[0]), quantity: num(r[2]) });
      byType.set(typeId, list);
    }
  }
  const items: OwnedItem[] = [];
  for (const typeId of p.typeIds) {
    const owners = byType.get(typeId);
    if (owners === undefined) continue;
    const quantity = owners.reduce((n, o) => n + o.quantity, 0);
    if (p.by === 'total') { items.push(ownedItem({ typeId, quantity })); continue; }
    owners.sort((a, b) => b.quantity - a.quantity || a.characterId - b.characterId);
    items.push(ownedItem({ typeId, quantity, owners: owners.map((o) => ownedOwner(o)) }));
  }
  return ownedResult({ asOf: st.asOf, characters: st.characters, complete: st.complete, items });
}

/**
 * One member's latest points: the five lines summed (all on), the Items, sell-order and contract item rows together (schema v3 and v5). `nullLines`: some point used had
 * a line with no data (its 0 is no value), so the answer is not complete; the total stays the sum as stored.
 */
interface MemberWorth { total: number; rows: number; priced: number; takenAt: number; priceAsOf: number | null; nullLines: boolean }

async function worthOf(store: Store, members: readonly number[], p: Params): Promise<WorthResult> {
  const per = new Map<number, MemberWorth>();
  if (members.length > 0) {
    for (const r of (await store.all(latestPointsQuery(members))).rows) {
      const owner = num(r[0]);
      const m: MemberWorth = {
        total: num(r[3]) + num(r[4]) + num(r[5]) + num(r[6]) + num(r[7]), rows: num(r[8]) + num(r[10]) + num(r[14]), priced: num(r[9]) + num(r[11]) + num(r[15]),
        takenAt: num(r[2]), priceAsOf: r[12] === null ? null : num(r[12]), nullLines: num(r[13]) !== 0,
      };
      const had = per.get(owner);
      per.set(owner, had === undefined ? m : {
        total: had.total + m.total, rows: had.rows + m.rows, priced: had.priced + m.priced,
        takenAt: Math.min(had.takenAt, m.takenAt), priceAsOf: minOf(had.priceAsOf, m.priceAsOf), nullLines: had.nullLines || m.nullLines,
      });
    }
  }
  let total: number | null = null;
  let rows = 0, priced = 0;
  let asOf: number | null = null, priceAsOf: number | null = null;
  let nullLines = false;
  const owners: WorthOwner[] = [];
  for (const id of members) {
    const m = per.get(id);
    if (m === undefined) continue;
    total = (total ?? 0) + m.total;
    rows += m.rows;
    priced += m.priced;
    asOf = minOf(asOf, m.takenAt);
    priceAsOf = minOf(priceAsOf, m.priceAsOf);
    nullLines ||= m.nullLines;
    // the owners schema has no null coverage: a point that counts no row is fully priced 
    owners.push(worthOwner({ characterId: id, total: m.total, coverage: coveragePercent(m.rows, m.priced) ?? 100 }));
  }
  return worthResult({
    asOf, priceAsOf, characters: members.length, complete: members.length > 0 && per.size === members.length && !nullLines,
    total, coverage: coveragePercent(rows, priced), ...(p.by === 'owner' ? { owners } : {}),
  });
}

/** What every method's answer is built from, once checks 1 to 4 have passed and C is counted. */
interface Call { store: Store; members: readonly number[]; synced: ReadonlyMap<number, Synced>; p: Params }

/** Builds the three handlers over `deps`. Nothing runs until a call arrives. */
export function createOwnedService(deps: OwnedDeps): OwnedService {
  const kernel = serviceKernel(OWNED_IFACE, deps);

  /** One method: the shared checks 1 to 6, with C counted (step 5) before `body` reads. */
  function handler<R>(method: OwnedMethod, body: (c: Call) => R | Promise<R>): OwnedHandler<R> {
    return kernel.method(method, {
      gate: (s) => s.shareOwned === true,
      kind: 'assets',
      parse: (params) => parseParams(method, params),
      body: async (c: Checked<Params>) => body({ store: c.store, members: await countedCharacters(c.synced, deps.characters, c.ctx, c.p.characterIds), synced: c.synced, p: c.p }),
      tooLarge: { code: 'bad_params', message: OWNED_MESSAGES.tooLarge },
    });
  }

  const svc: OwnedService = {
    status: handler('status', (c) => statusOf(c.members, c.synced)),
    owned: handler('owned', (c) => ownedOf(c.store, c.members, statusOf(c.members, c.synced), c.p)),
    worth: handler('worth', (c) => worthOf(c.store, c.members, c.p)),
    register(services: ServicesPort): void {
      for (const m of OWNED_METHODS) services.handle(OWNED_IFACE, m, (params, consumer, ctx) => svc[m](params, consumer, ctx));
    },
  };
  return svc;
}
