// Shared by the `assets.stock` tests: a service world over the real store engine, the broker fake with the manifest's
// `assets.stock` schemas and the fixture packs; asset seeding with parents, roots and flags; the stock log line and the stock answer scan.
import type { PermissionsPort, SqlValue } from '../../src/ports.js';
import { openStore, type Store } from '../../src/store/store.js';
import { decodeTypes } from '../../src/logic/typespack.js';
import { decodeUniverse } from '../../src/logic/universepack.js';
import type { Packs } from '../../src/pages/list-feed.js';
import { createStockService, type StockService } from '../../src/service/stock.js';
import { FakeCharacters } from '../fakes/characters.js';
import { FakeClock } from '../fakes/clock.js';
import { FakeDb } from '../fakes/db.js';
import { FakeServices, type ServiceCtx } from '../fakes/services.js';
import { FakeSettings } from '../fakes/settings.js';
import { FakePermissions } from '../fakes/permissions.js';
import { typesPackBytes, universePackBytes } from '../fixtures/packs.js';
import { CHAR_A, CHAR_B } from '../fixtures/worth.js';
import { CONSUMER, NOW, ctxOf, nameOf, seedSync } from './owned.js';

/** The log line every `assets.stock` call writes. */
export const STOCK_LOG_LINE = /^assets\.stock\.(stockAt|places) [a-z_]+$/;

export function fixturePacks(): Packs {
  const t = typesPackBytes(), u = universePackBytes();
  return { types: decodeTypes(t, 'test'), universe: decodeUniverse(u, 'test'), typesBytes: t, universeBytes: u };
}

export interface StockWorld {
  clock: FakeClock; db: FakeDb; store: Store; characters: FakeCharacters; settings: FakeSettings; services: FakeServices; svc: StockService; logs: string[];
  /** How often the service asked for the packs. */
  packCalls: () => number;
}
export interface StockWorldOptions {
  /** The ids `characters.list()` answers. Default A and B. */
  chars?: number[];
  /** Owners with an `assets` sync_state row (a snapshot at T0). Default A and B. */
  synced?: number[];
  /** The `permissions` namespace the service reads for the corporation scopes. Default: every corporation scope granted (CORP_GRANTED); `null`: no namespace. */
  permissions?: Pick<PermissionsPort, 'get'> | null;
  /** The settings. Default `{ shareStock: true }`; given, it replaces the default (so `{}` is the absent setting). */
  settings?: Record<string, unknown>;
  /** The allowlist. Default `[CONSUMER]`; `null` leaves it out (the module's ALLOWED_CONSUMERS). */
  allowed?: readonly string[] | null;
  /** 'none': the service gets no packs port; 'fail': the port rejects; 'throw': the port throws before it returns a promise. Default: the fixture packs. */
  packs?: 'none' | 'fail' | 'throw';
}

export async function stockWorld(o: StockWorldOptions = {}): Promise<StockWorld> {
  const clock = new FakeClock(NOW);
  const db = new FakeDb({ now: () => clock.now() });
  const store = await openStore(db);
  for (const id of o.synced ?? [CHAR_A, CHAR_B]) seedSync(db, id);
  const characters = new FakeCharacters((o.chars ?? [CHAR_A, CHAR_B]).map((id) => ({ id, name: nameOf(id) })));
  const settings = new FakeSettings(o.settings ?? { shareStock: true });
  const services = new FakeServices({ iface: 'assets.stock' });
  const logs: string[] = [];
  let calls = 0;
  const packs = o.packs === 'none' ? {}
    : { packs: () => {
      calls += 1;
      if (o.packs === 'throw') throw new Error('pack port broken');
      return o.packs === 'fail' ? Promise.reject(new Error('pack unavailable')) : Promise.resolve(fixturePacks());
    } };
  const svc = createStockService({
    storeReady: Promise.resolve(store), characters, settings, clock,
    ...(o.permissions === null ? {} : { permissions: o.permissions ?? corpPermissions() }),
    ...(o.allowed === null ? {} : { allowed: o.allowed ?? [CONSUMER] }),
    log: (l: string) => { logs.push(l); },
    ...packs,
  });
  svc.register(services);
  return { clock, db, store, characters, settings, services, svc, logs, packCalls: () => calls };
}

export type StockMethod = 'stockAt' | 'places';
/** A consumer's call through the broker fake. `ctx: null` = the host attested nothing. Default ctx: A and B, built in. */
export function stockCall(w: Pick<StockWorld, 'services'>, method: StockMethod, params: unknown = {}, o: { consumer?: string; ctx?: ServiceCtx | null } = {}): Promise<any> {
  return w.services.call({ consumer: o.consumer ?? CONSUMER, ctx: o.ctx === undefined ? ctxOf([CHAR_A, CHAR_B]) : o.ctx, method, params });
}

// ---- seeding

export interface StockSeed {
  item: number; type: number; qty: number;
  /** The root place (station, structure or system id). */
  root: number;
  /** `station` (default), `system`, `item` or `other`. */
  rootType?: string;
  /** Default `Hangar`. */
  flag?: string;
  /** The item id of the container or ship the item sits in (that row must be seeded too). */
  parent?: number;
  holderKind?: 'char' | 'corp'; holderId?: number;
}
/** Asset rows of one owner. A row with a parent is located in it (`location_type 'item'`, depth 1); one without sits at its root. */
export function seedStock(db: FakeDb, owner: number, rows: readonly StockSeed[]): void {
  const ins = db.raw.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag,
    is_singleton, is_copy, parent_item_id, root_id, root_type, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`);
  for (const r of rows) {
    const rt = r.rootType ?? 'station';
    ins.run(owner, r.holderKind ?? 'char', r.holderId ?? owner, r.item, r.type, r.qty, r.parent ?? r.root, r.parent === undefined ? rt : 'item', r.flag ?? 'Hangar',
      r.parent ?? null, r.root, rt, r.parent === undefined ? 0 : 1);
  }
}

/** Runs `fn` in one transaction (a large seed). */
export function inTransaction(db: FakeDb, fn: () => void): void {
  db.raw.exec('BEGIN');
  try { fn(); db.raw.exec('COMMIT'); } catch (e) { db.raw.exec('ROLLBACK'); throw e; }
}

/** Every item and parent id of the asset table: none may appear in an answer (no item ids). */
export function itemIds(db: FakeDb): Set<number> {
  const out = new Set<number>();
  for (const r of db.raw.prepare('SELECT item_id, parent_item_id FROM asset').all() as Record<string, SqlValue>[]) {
    for (const v of Object.values(r)) if (typeof v === 'number' || typeof v === 'bigint') out.add(Number(v));
  }
  return out;
}

const ROW_KEYS = ['typeId', 'placeId', 'holder', 'ownerKey', 'flagClass', 'quantity'];
const PLACE_KEYS = ['placeId', 'name', 'systemId', 'kind', 'holderKinds'];
const STRINGS: Record<string, RegExp> = {
  holder: /^(char|corp)$/, ownerKey: /^(\d+|corp-\d+)$/, flagClass: /^(hangar|container|ship|deliveries|corp-division-[1-7])$/,
  kind: /^(station|system|structure|no_access|named|unknown)$/,
};

/**
 * A scan of a `stockAt` or `places` answer: the top level is `asOf` and `rows` (or `places`) only, plus `asOfByOwner` on `stockAt` (1.1.0: owner keys
 * to a time or null), and the `corp` marker when it is one of its three values; every row has exactly the fixed keys; a string is only one of the fixed enums or an owner key (a place name only in `places`); no number is in
 * `forbidden`. Returns the violations as `path: reason`.
 */
export function scanStock(answer: unknown, method: StockMethod, forbidden: ReadonlySet<number>): string[] {
  const out: string[] = [];
  const a = answer as Record<string, unknown>;
  const list = method === 'stockAt' ? 'rows' : 'places';
  const keys = method === 'stockAt' ? ROW_KEYS : PLACE_KEYS;
  const top = ['asOf', list, ...(method === 'stockAt' ? ['asOfByOwner'] : []), ...('corp' in a ? ['corp'] : [])];
  if (JSON.stringify(Object.keys(a).sort()) !== JSON.stringify(top.sort())) out.push(`$: keys ${Object.keys(a).join(',')}`);
  if ('corp' in a && !['shared', 'sharing-off', 'none'].includes(a.corp as string)) out.push(`$.corp: ${JSON.stringify(a.corp)}`);
  if (a.asOf !== null && typeof a.asOf !== 'number') out.push('$.asOf: not a number or null');
  if (method === 'stockAt' && a.asOfByOwner !== null && typeof a.asOfByOwner === 'object' && !Array.isArray(a.asOfByOwner)) {
    for (const [k, v] of Object.entries(a.asOfByOwner as Record<string, unknown>)) {
      if (!STRINGS.ownerKey!.test(k)) out.push(`$.asOfByOwner: the key ${JSON.stringify(k)}`);
      if (v !== null && (typeof v !== 'number' || forbidden.has(v))) out.push(`$.asOfByOwner.${k}: ${JSON.stringify(v)}`);
    }
  } else if (method === 'stockAt') out.push('$.asOfByOwner: not an object');
  (a[list] as Record<string, unknown>[]).forEach((r, i) => {
    if (JSON.stringify(Object.keys(r).sort()) !== JSON.stringify([...keys].sort())) out.push(`$.${list}[${i}]: keys ${Object.keys(r).join(',')}`);
    for (const [k, v] of Object.entries(r)) {
      const at = `$.${list}[${i}].${k}`;
      if (typeof v === 'number') { if (forbidden.has(v)) out.push(`${at}: ${v} is an item id`); continue; }
      if (typeof v === 'string') { if (k === 'name' && method === 'places') continue; if (!STRINGS[k]?.test(v)) out.push(`${at}: the string ${JSON.stringify(v)}`); continue; }
      if (k === 'systemId' && v === null) continue;
      if (k === 'holderKinds' && Array.isArray(v) && v.every((x) => x === 'char' || x === 'corp')) continue;
      out.push(`${at}: a ${v === null ? 'null' : typeof v}`);
    }
  });
  return out;
}

/** Every corporation scope the stock and industry services check: the roles scope and the scope of each corporation kind. */
export const CORP_GRANTED: readonly string[] = [
  'esi-characters.read_corporation_roles.v1', 'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_blueprints.v1', 'esi-industry.read_corporation_jobs.v1',
];
/** A permissions fake whose optional items are CORP_GRANTED, granted as `granted` lists (default: all of them). */
export function corpPermissions(granted: readonly string[] = CORP_GRANTED): FakePermissions {
  return new FakePermissions({ optional: [...CORP_GRANTED], granted: [...granted] });
}
