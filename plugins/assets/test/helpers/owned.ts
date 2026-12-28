// Shared by the `assets.owned` service tests: a service world over the real store engine and the services broker fake, value-point and
// asset seeding by hand, a refusal check, and the independent reference answers (straight SQL plus the coverage rules, written here without the handler).
import assert from 'node:assert/strict';
import type { SqlValue } from '../../src/ports.js';
import { openStore, type Store } from '../../src/store/store.js';
import { createOwnedService, type OwnedService } from '../../src/service/owned.js';
import { FakeCharacters } from '../fakes/characters.js';
import { FakeClock } from '../fakes/clock.js';
import { FakeDb } from '../fakes/db.js';
import { FakeServices, type ServiceCtx } from '../fakes/services.js';
import { FakeSettings } from '../fakes/settings.js';
import { BOOK_FETCHED_AT, CHAR_A, CHAR_B, EXPECT, HOUR, JITA, MIN, T0, seedWorth } from '../fixtures/worth.js';

/** The attested consumer the tests put on their own allowlist (`allowed`). It is not on ALLOWED_CONSUMERS. */
export const CONSUMER = 'dev.evecyno.testconsumer';
/** The one id on ALLOWED_CONSUMERS. */
export const INDUSTRY = 'dev.evecyno.industry';
export const NOW = T0 + HOUR;
/** Character names the fixtures give the host: none may appear in an answer or a log line. */
export const NAMES: Record<number, string> = { [CHAR_A]: 'Aria Vex', [CHAR_B]: 'Borin Kade', 9003: 'Cass Morrow', 9004: 'Dell Ruin', 9005: 'Esk Halloran' };
export const nameOf = (id: number): string => NAMES[id] ?? `Pilot ${id}`;
/** The log line every service call writes. */
export const LOG_LINE = /^assets\.owned\.(status|owned|worth) [a-z_]+$/;

/**
 * The attested context of a call. It always sets `firstParty`; a host older than API 1.32 sends no such key, which the older-host test and the acceptsCaller unit row
 * build by hand. A new service row in service-accept.test.ts keeps an older-host equivalent, so the absent key stays covered for every service.
 * It always sets `egress` (API 1.33), default none: today's Industry declares no network, AI or account and provides no service.
 */
export const ctxOf = (ids: number[], builtIn = true, firstParty = false, egress: readonly string[] = []): ServiceCtx =>
  ({ characterIds: [...ids], builtIn, firstParty, egress: [...egress] });

export interface World {
  clock: FakeClock; db: FakeDb; store: Store; characters: FakeCharacters; settings: FakeSettings; services: FakeServices; svc: OwnedService; logs: string[];
}
export interface WorldOptions {
  /** The ids `characters.list()` answers. Default A and B. */
  chars?: number[];
  /** Merged over `{ shareOwned: true }`. */
  settings?: Record<string, unknown>;
  /** The allowlist. Default `[CONSUMER]`; `null` leaves it out (the module's ALLOWED_CONSUMERS). */
  allowed?: readonly string[] | null;
  /** Seeds the worth fixture (A and B synced at T0, their rows). Default true. */
  worth?: boolean;
  /** What the handler gets as `storeReady`. Default: the opened store. */
  storeReady?: (store: Store, clock: FakeClock) => Promise<Store | null>;
  /** 'console': leave `log` out, so the module's default (console) is used. */
  log?: 'console';
  /** An existing database, clock or characters port (one test runs a first sync on a fake host first). */
  db?: FakeDb; clock?: FakeClock; characters?: FakeCharacters; settingsPort?: FakeSettings;
}

export async function world(o: WorldOptions = {}): Promise<World> {
  const clock = o.clock ?? new FakeClock(NOW);
  const db = o.db ?? new FakeDb({ now: () => clock.now() });
  const store = await openStore(db);
  if (o.worth ?? true) seedWorth(db);
  const characters = o.characters ?? new FakeCharacters((o.chars ?? [CHAR_A, CHAR_B]).map((id) => ({ id, name: nameOf(id) })));
  const settings = o.settingsPort ?? new FakeSettings({ shareOwned: true, ...o.settings });
  const services = new FakeServices();
  const logs: string[] = [];
  const svc = createOwnedService({
    storeReady: o.storeReady ? o.storeReady(store, clock) : Promise.resolve(store),
    characters, settings, clock,
    ...(o.allowed === null ? {} : { allowed: o.allowed ?? [CONSUMER] }),
    ...(o.log === 'console' ? {} : { log: (l: string) => { logs.push(l); } }),
  });
  svc.register(services);
  return { clock, db, store, characters, settings, services, svc, logs };
}

export type Method = 'status' | 'owned' | 'worth';
/** A consumer's call through the broker fake. `ctx: null` = the host attested nothing. Default ctx: A and B, built in. */
export function call(w: Pick<World, 'services'>, method: Method, params: unknown = {}, o: { consumer?: string; ctx?: ServiceCtx | null } = {}): Promise<any> {
  return w.services.call({ consumer: o.consumer ?? CONSUMER, ctx: o.ctx === undefined ? ctxOf([CHAR_A, CHAR_B]) : o.ctx, method, params });
}

/**
 * Awaits a refusal and checks its code (and its message when given). A message of the handler's own (given here) must hold no digit. The received code
 * and message are in the failure text, so a stub's `not implemented` shows.
 */
export async function refused(p: Promise<unknown>, code: string, message?: string): Promise<{ code: string; message: string }> {
  let err: { code?: unknown; message?: unknown } | undefined;
  let answered: unknown;
  try { answered = await p; } catch (e) { err = e as typeof err; }
  assert.ok(err, `expected ${code}, the call was answered: ${JSON.stringify(answered)}`);
  const got = { code: String(err.code), message: String(err.message) };
  if (message === undefined) assert.equal(got.code, code, `got ${got.code}: ${got.message}`);
  else assert.deepEqual(got, { code, message });
  if (message !== undefined) assert.doesNotMatch(got.message, /\d/, 'no refusal text holds a digit');
  return got;
}

// ---- seeding

export interface SyncRow { kind?: string; state?: string; lastOkAt?: number | null; dataAsOf?: number | null }
/** One sync_state row (default: an `assets` row with a snapshot at T0). */
export function seedSync(db: FakeDb, owner: number, s: SyncRow = {}): void {
  const okAt = s.lastOkAt === undefined ? T0 : s.lastOkAt;
  db.raw.prepare(`INSERT OR REPLACE INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, data_as_of, fails)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(owner, s.kind ?? 'assets', owner, s.state ?? (okAt === null ? 'never' : 'ok'), T0 + HOUR, okAt, okAt, s.dataAsOf === undefined ? okAt : s.dataAsOf);
}

export interface AssetSeed { item_id: number; type_id: number; quantity: number; location_id?: number; location_type?: string; location_flag?: string; is_copy?: number }
/** Asset rows of one owner as the swap leaves them (root and depth are not read by the service). */
export function seedAssets(db: FakeDb, owner: number, rows: AssetSeed[], holder: { kind?: string; id?: number } = {}): void {
  const ins = db.raw.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag,
    is_singleton, is_copy, parent_item_id, root_id, root_type, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?, 0)`);
  for (const r of rows) {
    const loc = r.location_id ?? JITA;
    const lt = r.location_type ?? 'station';
    ins.run(owner, holder.kind ?? 'char', holder.id ?? owner, r.item_id, r.type_id, r.quantity, loc, lt, r.location_flag ?? 'Hangar', r.is_copy ?? 0, loc, lt);
  }
}

export interface PointSeed {
  owner: number; takenAt: number; items_isk: number; wallet_isk: number; sell_orders_isk: number; escrow_isk: number; contracts_isk: number;
  items: number; priced: number; priceAsOf: number | null; holderKind?: string; holderId?: number; tier?: 'hour' | 'day';
  /** Schema v5: included contract item rows the point valued by items, and how many of them were priced (default 0). */
  contractItems?: number; contractPriced?: number;
}
export function seedPoint(db: FakeDb, p: PointSeed): void {
  db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk, contracts_isk,
    items, priced, price_as_of, contract_items, contract_priced) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(p.owner, p.holderKind ?? 'char', p.holderId ?? p.owner, p.takenAt, p.tier ?? 'hour',
    p.items_isk, p.wallet_isk, p.sell_orders_isk, p.escrow_isk, p.contracts_isk, p.items, p.priced, p.priceAsOf, p.contractItems ?? 0, p.contractPriced ?? 0);
}
/** A point with only an Items line: `isk` worth, `items`/`priced` counts. */
export const simplePoint = (owner: number, takenAt: number, isk: number, items: number, priced: number, priceAsOf: number | null = BOOK_FETCHED_AT): PointSeed => ({
  owner, takenAt, items_isk: isk, wallet_isk: 0, sell_orders_isk: 0, escrow_isk: 0, contracts_isk: 0, items, priced, priceAsOf,
});

/** The value points the value-point writer would write for the worth fixture at D_A = D_B = T0 (EXPECT, every line), A at T0 + 5 min, B at T0 + 2 min with an older book. */
export const POINT_A_AT = T0 + 5 * MIN;
export const POINT_B_AT = T0 + 2 * MIN;
export const PRICE_B_AS_OF = BOOK_FETCHED_AT - HOUR;
export function seedExpectPoints(db: FakeDb): void {
  seedPoint(db, {
    owner: CHAR_A, takenAt: POINT_A_AT, items_isk: EXPECT.A.items, wallet_isk: EXPECT.A.wallet, sell_orders_isk: EXPECT.A.sellOrders, escrow_isk: EXPECT.A.escrow,
    contracts_isk: EXPECT.A.contracts, items: EXPECT.A.count.items, priced: EXPECT.A.count.priced, priceAsOf: BOOK_FETCHED_AT,
  });
  seedPoint(db, {
    owner: CHAR_B, takenAt: POINT_B_AT, items_isk: EXPECT.B.items, wallet_isk: EXPECT.B.wallet, sell_orders_isk: EXPECT.B.sellOrders, escrow_isk: EXPECT.B.escrow,
    contracts_isk: EXPECT.B.contracts, items: EXPECT.B.count.items, priced: EXPECT.B.count.priced, priceAsOf: PRICE_B_AS_OF,
  });
}

// ---- reference answers (independent of the handler)

/** `owned` per 4.2 from a straight SQL sum over `holder_kind = 'char'` rows of the members of `members`. */
export function referenceItems(db: FakeDb, members: number[], typeIds: number[], by: 'total' | 'owner'): { typeId: number; quantity: number; owners?: { characterId: number; quantity: number }[] }[] {
  const sums = db.raw.prepare(`SELECT owner_char_id AS o, type_id AS t, SUM(quantity) AS q FROM asset WHERE holder_kind = 'char' GROUP BY owner_char_id, type_id`)
    .all() as { o: number; t: number; q: number }[];
  const keep = new Set(members);
  const out: { typeId: number; quantity: number; owners?: { characterId: number; quantity: number }[] }[] = [];
  for (const t of typeIds) {
    const owners = sums.filter((s) => s.t === t && keep.has(Number(s.o)) && Number(s.q) > 0)
      .map((s) => ({ characterId: Number(s.o), quantity: Number(s.q) }))
      .sort((a, b) => b.quantity - a.quantity || a.characterId - b.characterId);
    if (owners.length === 0) continue;
    const quantity = owners.reduce((n, x) => n + x.quantity, 0);
    out.push(by === 'owner' ? { typeId: t, quantity, owners } : { typeId: t, quantity });
  }
  return out;
}

/** `status` per 4.2 from `sync_state` for an already intersected member set. */
export function referenceStatus(db: FakeDb, members: number[]): { ready: boolean; characters: number; complete: boolean; asOf: number | null } {
  const rows = db.raw.prepare(`SELECT owner_char_id AS o, last_ok_at AS ok, data_as_of AS d FROM sync_state WHERE kind = 'assets'`).all() as { o: number; ok: number | null; d: number | null }[];
  const mine = rows.filter((r) => members.includes(Number(r.o)));
  const snap = mine.filter((r) => r.ok !== null);
  const asOf = snap.length === 0 ? null : Math.min(...snap.map((r) => Number(r.d)));
  return { ready: snap.length > 0, characters: members.length, complete: members.length > 0 && snap.length === members.length, asOf };
}

/** Every integer of the asset table that identifies a row or a place (item, location, parent, root ids): none may appear in an answer. */
export function placeAndItemIds(db: FakeDb): Set<number> {
  const out = new Set<number>();
  for (const r of db.raw.prepare('SELECT item_id, location_id, parent_item_id, root_id FROM asset').all() as Record<string, SqlValue>[]) {
    for (const v of Object.values(r)) if (typeof v === 'number' || typeof v === 'bigint') out.add(Number(v));
  }
  return out;
}

/** Every key 4.2 allows anywhere in an answer. */
export const ANSWER_KEYS: ReadonlySet<string> = new Set(['ready', 'characters', 'complete', 'asOf', 'priceAsOf', 'items', 'typeId', 'quantity', 'owners', 'characterId', 'total', 'coverage']);

/** A recursive scan: every key is in ANSWER_KEYS, no value is a string, no number is in `forbidden`. Returns the violations as `path: reason`. */
export function scanAnswer(v: unknown, forbidden: ReadonlySet<number>, path = '$'): string[] {
  if (v === null || typeof v === 'boolean') return [];
  if (typeof v === 'number') return forbidden.has(v) ? [`${path}: ${v} is an item, location or root id`] : [];
  if (typeof v === 'string') return [`${path}: a string`];
  if (Array.isArray(v)) return v.flatMap((x, i) => scanAnswer(x, forbidden, `${path}[${i}]`));
  if (typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => [
      ...(ANSWER_KEYS.has(k) ? [] : [`${path}.${k}: a key outside 4.2`]), ...scanAnswer(x, forbidden, `${path}.${k}`),
    ]);
  }
  return [`${path}: a ${typeof v}`];
}
