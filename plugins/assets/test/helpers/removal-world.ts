// Shared by the privacy and removal proofs. Two characters are synced in full on the fakes (assets, item names, places, the
// business kinds, entity names, prices, value points) by the booted page over a Worker double; the local rows whose UI is not built yet (saved filters,
// saved scopes, custom prices, place names, UI state) are seeded by hand in the stored form (owner references live in `owner_ref`, never in
// the JSON). Scans read every table cell, so a table added later is scanned without a change here.
import assert from 'node:assert/strict';
import { boot, type App } from '../../src/pages/main.js';
import type { SqlValue } from '../../src/ports.js';
import { LOCAL_TABLES, OWNED_TABLES } from '../../src/store/schema.js';
import { openStore } from '../../src/store/store.js';
import { createOwnedService } from '../../src/service/owned.js';
import { fakeHost, type FakeHost } from '../fakes/host.js';
import {
  SCOPE_ASSETS, SCOPE_BLUEPRINTS, SCOPE_CONTRACTS, SCOPE_JOBS, SCOPE_ORDERS, SCOPE_STRUCTURES, SCOPE_WALLET, type EsiAssetRow, type EsiBlueprintRow,
} from '../fakes/esi.js';
import { makeDom, byClass, type FakeNode } from '../fakes/dom.js';
import { FakeServices, type ServiceCtx } from '../fakes/services.js';
import { characterA, generate } from '../fixtures/assets.js';
import { NOW, THIRD_PARTY, businessWorld } from '../fixtures/business.js';
import { T } from '../fixtures/packs.js';
import { FakeWorker } from './fake-worker.js';
import { pressStart } from './rig.js';

export const A = 9001, B = 9002;
export const NAMES: Record<number, string> = { [A]: 'Aria Vex', [B]: 'Borin Kade' };
export const MIN = 60_000;
export const T_START = NOW;
/** A's hand-fixture item ids (1, 2, 1001, ...) are moved up, so a small number in a local cell (a count, a type id) is not mistaken for one. */
const SHIFT = 5_000_000_000_000;
export const STRUCTURE = 1020000000001;
export const JITA = 60003760;
export const SCOPES = [SCOPE_ASSETS, SCOPE_STRUCTURES, SCOPE_WALLET, SCOPE_ORDERS, SCOPE_JOBS, SCOPE_CONTRACTS, SCOPE_BLUEPRINTS];
export const CONSUMER = 'dev.evecyno.testconsumer';
/** The item names ESI gives (owned `item_name` rows): none may reach a local cell. */
export const ITEM_NAMES = { a: 'Aria Hauler', b: 'Borin Box' } as const;

export function fixtureAssets(): { a: EsiAssetRow[]; b: EsiAssetRow[] } {
  const hand = characterA();
  const inList = new Set(hand.map((r) => r.item_id));
  const a = hand.map((r) => ({ ...r, item_id: r.item_id + SHIFT, location_id: r.location_type === 'item' && inList.has(r.location_id) ? r.location_id + SHIFT : r.location_id }));
  return { a: a as EsiAssetRow[], b: generate(300, 7) as EsiAssetRow[] };
}

export interface Synced {
  h: FakeHost; app: App; dom: { root: FakeNode }; workers: FakeWorker[];
  /** Every item id the fake ESI gave, per character. */
  items: Record<number, Set<number>>;
  services: FakeServices; logs: string[];
}

/** Boots the page (the first-sync path: Start pressed, the engine runs, the list mounts) with both characters and runs virtual time until everything synced. */
export async function syncedWorld(): Promise<Synced> {
  const h = fakeHost({
    start: T_START, characters: [A, B].map((id) => ({ id, name: NAMES[id]! })), esi: { pageSize: 50 },
    settings: { hourlyDays: 90, syncPaused: false, shareOwned: true },
  });
  const fx = fixtureAssets();
  const biz = businessWorld();
  // Each character also holds blueprints (the SCOPES grant the blueprint scope), so the first sync reads that kind and the removal proofs cover its rows
  const bps = (own: number): EsiBlueprintRow[] => [
    { item_id: own * 10 + 1, type_id: T.drakeBpc, location_id: JITA, location_flag: 'Hangar', quantity: -1, material_efficiency: 10, time_efficiency: 20, runs: -1 },
    { item_id: own * 10 + 2, type_id: T.drakeBpc, location_id: JITA, location_flag: 'Hangar', quantity: -2, material_efficiency: 5, time_efficiency: 10, runs: 3 },
  ];
  h.esi.account(A, { scopes: SCOPES, assets: fx.a, business: { ...biz[A]!, blueprints: bps(A) } });
  h.esi.account(B, { scopes: SCOPES, assets: fx.b, business: { ...biz[B]!, blueprints: bps(B) } });
  const shipA = fx.a.find((r) => r.type_id === T.mammoth)!.item_id;
  const boxB = fx.b.find((r) => r.is_singleton)!.item_id; // generate(300, 7) holds one singleton (a ship), the only name candidate of B
  h.esi.names(A, { [shipA]: ITEM_NAMES.a });
  h.esi.names(B, { [boxB]: ITEM_NAMES.b });
  h.esi.structure(STRUCTURE, { name: 'Keepstar', access: 'ok' });
  h.esi.universe(THIRD_PARTY, 'Third Party Pilot', 'character');
  h.esi.prices([T.tritanium, T.pyerite, T.drake, T.mammoth, T.shieldExtender].map((type_id, i) => ({ type_id, average_price: 5 + i, adjusted_price: 6 + i })));
  await openStore(h.db);
  await pressStart(h);
  const services = new FakeServices();
  const logs: string[] = [];
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app = await bootPage(h, dom, workers);
  registerService(h, services, logs);
  const synced = (): boolean => {
    const r = h.db.raw.prepare(`SELECT count(*) AS n, sum(last_ok_at IS NOT NULL) AS ok FROM sync_state WHERE owner_char_id IN (${A}, ${B})`).get() as { n: number; ok: number };
    const points = (h.db.raw.prepare('SELECT count(DISTINCT owner_char_id) AS n FROM value_point').get() as { n: number }).n;
    const names = (h.db.raw.prepare('SELECT count(*) AS n FROM item_name WHERE name IS NOT NULL').get() as { n: number }).n;
    return r.n > 0 && r.n === r.ok && points === 2 && names >= 2 && app.engine?.snapshot().running === 0;
  };
  for (let t = 0; t < 20 * MIN && !synced(); t += 1000) await h.clock.advance(1000);
  assert.ok(synced(), 'precondition: the first sync of both characters ended (every job ok, a value point each, the item names stored)');
  return { h, app, dom, workers, items: { [A]: new Set(fx.a.map((r) => r.item_id)), [B]: new Set(fx.b.map((r) => r.item_id)) }, services, logs };
}

/** The page as the host loads it (a reload is a new boot on the same database). */
export async function bootPage(h: FakeHost, dom: { doc?: unknown; root: FakeNode }, workers: FakeWorker[] = []): Promise<App> {
  const d = dom.doc ? dom as ReturnType<typeof makeDom> : makeDom();
  return boot(h, d.doc, d.root, { list: { createWorker: () => { const w = new FakeWorker(); workers.push(w); return w; } } });
}

/** `assets.owned` on the host's ports, with a test consumer on its own allowlist (not on ALLOWED_CONSUMERS). */
export function registerService(h: FakeHost, services: FakeServices, logs: string[]): void {
  createOwnedService({ storeReady: openStore(h.db), characters: h.characters, settings: h.settings, clock: h.clock, allowed: [CONSUMER], log: (l) => { logs.push(l); } })
    .register(services);
}

export const ctxOf = (ids: number[]): ServiceCtx => ({ characterIds: [...ids], builtIn: true, egress: [] });
/** One consumer call; the ctx names both characters (a consumer may still be attested for a character that just left). */
export function ask(s: Pick<Synced, 'services'>, method: 'status' | 'owned' | 'worth', params: unknown = {}, ids: number[] = [A, B]): Promise<any> {
  return s.services.call({ consumer: CONSUMER, ctx: ctxOf(ids), method, params });
}

// ---- local rows (their UI is not built yet: seeded in the stored form)

export const LOCAL_SEED = { filterId: 7, scopeId: 3, customType: T.drake, placeId: JITA } as const;

/** A saved filter "Owner is one of A, B", a saved scope of A and B, the Items tab scoped to A and B, a custom price, a place name; owner refs in owner_ref. */
export function seedLocal(h: FakeHost): void {
  const at = h.clock.now();
  const raw = h.db.raw;
  const spec = JSON.stringify({ all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'trit' } }, { col: 'owner', cond: { type: 'owner', op: 'oneOf', ref: `filter:saved:${LOCAL_SEED.filterId}`, n: 2 } }] });
  raw.prepare('INSERT INTO saved_filter (id, view, name, spec, updated_at) VALUES (?, ?, ?, ?, ?)').run(LOCAL_SEED.filterId, 'items', 'Minerals of the pair', spec, at);
  raw.prepare('INSERT INTO saved_scope (id, name, updated_at) VALUES (?, ?, ?)').run(LOCAL_SEED.scopeId, 'The pair', at);
  raw.prepare("INSERT INTO custom_price (type_id, variant, isk, set_at) VALUES (?, 'item', 123456.5, ?)").run(LOCAL_SEED.customType, at);
  raw.prepare('INSERT INTO place_name (location_id, name, system_id, set_at) VALUES (?, ?, 30000142, ?)').run(LOCAL_SEED.placeId, 'Home market', at);
  raw.prepare("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('scope:items', 'custom')").run();
  raw.prepare("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('filter:items', ?)").run(spec.replace(`filter:saved:${LOCAL_SEED.filterId}`, 'filter:live:items'));
  const ref = raw.prepare("INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?, ?, 'char', ?)");
  for (const id of [A, B]) {
    for (const r of [`filter:saved:${LOCAL_SEED.filterId}`, `scope:saved:${LOCAL_SEED.scopeId}`, 'scope:tab:items', 'filter:live:items']) ref.run(id, r, id);
  }
}

// ---- owned rows by hand, and the host's own deletes

/** CHECK-constrained columns get a valid value; every other column a placeholder of its type. Integers are far from any fixture id. */
const CHECKED: Record<string, Record<string, SqlValue>> = {
  structure: { state: 'ok' }, node_total: { node_kind: 'root' }, value_point: { tier: 'hour' }, corp_division: { kind: 'hangar' },
};
/**
 * One row of `owner` in every owned table where it has none yet (the tables a sync leaves empty: the stage, the node totals, ...), as a late write or a
 * future runner would leave it. Works on any schema version: the columns are read from the table.
 */
export function fillOwned(h: Pick<FakeHost, 'db'>, owner: number, tables: readonly string[] = OWNED_TABLES): void {
  for (const t of tables) {
    if (countOf(h, t, owner) > 0) continue;
    const cols = h.db.raw.prepare(`PRAGMA table_info(${t})`).all() as { cid: number; name: string; type: string }[];
    const vals = cols.map((c): SqlValue => {
      if (c.name === 'owner_char_id') return owner;
      if (c.name === 'holder_kind') return 'char';
      const fixed = CHECKED[t]?.[c.name];
      if (fixed !== undefined) return fixed;
      return c.type === 'TEXT' ? 'x' : c.type === 'REAL' ? 1.5 : 4_000_000_000_000 + c.cid;
    });
    h.db.raw.prepare(`INSERT INTO ${t} (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...vals);
  }
}

/** The host's owner deletes of store-core that the fake does not expose (it has `deleteOwner` only): the restore's drop and the revoke's wipe (keep none). */
export function hostOps(db: FakeHost['db']): { ownerKeep(keep: number[]): void; ownedWipe(): void } {
  return (db as unknown as { eng: { ownerKeep(keep: number[]): void; ownedWipe(): void } }).eng;
}

// ---- scans

export type Row = Record<string, SqlValue>;
export const rowsOf = (h: Pick<FakeHost, 'db'>, table: string, where = ''): Row[] => h.db.raw.prepare(`SELECT * FROM ${table} ${where}`).all() as Row[];
export const countOf = (h: Pick<FakeHost, 'db'>, table: string, owner: number): number =>
  Number((h.db.raw.prepare(`SELECT count(*) AS n FROM ${table} WHERE owner_char_id = ?`).get(owner) as { n: number }).n);

/** Every table the plugin holds (not sqlite_* or the host's evecyno_*). */
/** The sync report's index map (owner_ref rows `q20:c<n>`, owned): the character id of each index, in index order. */
export const q20Ids = (h: Pick<FakeHost, 'db'>): number[] =>
  (h.db.raw.prepare("SELECT owner_char_id FROM owner_ref WHERE ref LIKE 'q20:c%' ORDER BY CAST(substr(ref, 6) AS INTEGER)").all() as Row[]).map((r) => Number(r.owner_char_id));

export function allTables(h: Pick<FakeHost, 'db'>): string[] {
  return (h.db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'evecyno_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
}

/** The owned tables that hold a row of `owner`, with their counts. Empty: nothing of it is left. */
export function ownedLeft(h: Pick<FakeHost, 'db'>, owner: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of OWNED_TABLES) { const n = countOf(h, t, owner); if (n > 0) out[t] = n; }
  return out;
}

/** The local tables as rows (a snapshot to compare before and after a removal). `skip`: ui_state keys left out (their change is asserted on its own). */
export function localSnapshot(h: Pick<FakeHost, 'db'>, skip: readonly string[] = []): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const t of LOCAL_TABLES) {
    if (!h.db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) continue; // a table of a later version (price_stage, v4) on an old file
    out[t] = rowsOf(h, t, 'ORDER BY 1').filter((r) => !(t === 'ui_state' && skip.includes(String(r.key)))).map((r) => ({ ...r }));
  }
  return out;
}

export interface Needles { ids: ReadonlySet<number>; names: readonly string[] }
/**
 * Every cell of `tables` checked against `needles`: an integer cell equal to an id; a text cell that holds an id as a whole number (digits not part of a longer
 * number) or a name (case ignored). Returns the hits as `table.column[key]: what`.
 */
export function scanCells(h: Pick<FakeHost, 'db'>, tables: readonly string[], needles: Needles): string[] {
  const hits: string[] = [];
  const lowerNames = needles.names.map((n) => n.toLowerCase());
  for (const t of tables) {
    for (const r of rowsOf(h, t)) {
      const key = String(Object.values(r)[0]);
      for (const [col, v] of Object.entries(r)) {
        if (typeof v === 'number' || typeof v === 'bigint') {
          if (Number.isInteger(Number(v)) && needles.ids.has(Number(v))) hits.push(`${t}.${col}[${key}]: id ${v}`);
        } else if (typeof v === 'string') {
          for (const m of v.matchAll(/\d+/g)) if (needles.ids.has(Number(m[0]))) hits.push(`${t}.${col}[${key}]: id ${m[0]} in text`);
          const low = v.toLowerCase();
          lowerNames.forEach((n, i) => { if (low.includes(n)) hits.push(`${t}.${col}[${key}]: name ${needles.names[i]}`); });
        }
      }
    }
  }
  return hits;
}

/** The list page's count line ("<n> items"), or null before the list mounts. */
export function listCount(root: FakeNode): number | null {
  const m = /^(\d+) items$/.exec((byClass(root, 'as-count')[0]?.textContent ?? '').trim());
  return m ? Number(m[1]) : null;
}
/** The total of the count line ("<n> items" or "<m> of <n> items": a filter is on), or null before the list mounts. */
export function listTotal(root: FakeNode): number | null {
  const m = /^(?:[\d,]+ of )?([\d,]+) items$/.exec((byClass(root, 'as-count')[0]?.textContent ?? '').trim());
  return m ? Number(m[1]!.replace(/,/g, '')) : null;
}
/** The chips of the filter bar, in order. */
export const chipTexts = (root: FakeNode): string[] => byClass(root, 'as-chip').map((c) => c.textContent);
/** Opens the Load menu of the filter bar and answers its entry names (Rename and Delete left out); the menu stays open. */
export async function savedMenu(h: FakeHost, root: FakeNode): Promise<{ names: string[]; node: FakeNode }> {
  const load = [...walkEls(root)].find((n) => n.tagName === 'button' && n.textContent === 'Load');
  assert.ok(load, 'the Load button is on the page');
  load.click();
  await h.clock.advance(1000); // the menu reads the saved filters first
  const node = byClass(root, 'as-sfm')[0]!;
  return { node, names: byClass(node, 'as-mi').map((n) => n.textContent) };
}
function* walkEls(n: FakeNode): Generator<FakeNode> { for (const k of n.childNodes) { if (k.nodeType === 1) { yield k; yield* walkEls(k); } } }
/** Every text of the page. */
export const pageText = (root: FakeNode): string => root.textContent;

export async function advance(h: FakeHost, ms: number, step = 1000): Promise<void> { for (let t = 0; t < ms; t += step) await h.clock.advance(step); }
