// The watched stations and their order books. The plugin's own local data: `watch_station` rows, `station_book` rows, meta `outbid_on`.
// A station's book rows go with its `watch_station` row, in the same write (local tables declare no foreign key).
import { HUB_STATION_IDS } from '../logic/hubtable.js';
import type { NamedQuery, WriteBatch } from './queries.js';
import type { Store } from './store.js';

export const OUTBID_KEY = 'outbid_on';
/** Meta key: why the last station-book cycle stopped before it finished (`bad_params` = a host without the broker change); absent after a complete cycle. */
export const STATION_STOP_KEY = 'station_book_stop';
/** The job kind and its one subject: the runner's job row of the first enabled character. */
export const STATION_JOB_KIND = 'station_book';

export const outbidOnQuery: NamedQuery = { name: 'stations.outbidOn', sql: `SELECT value FROM meta WHERE key = '${OUTBID_KEY}'`, params: [] };
export const stationStopQuery: NamedQuery = { name: 'stations.stop', sql: `SELECT value FROM meta WHERE key = '${STATION_STOP_KEY}'`, params: [] };

export type WatchKind = 'station' | 'structure';
export interface WatchStation { locationId: number; kind: WatchKind; regionId: number; addedAt: number }
/** Why an add is refused: `hub` = one of the five hub stations (their book is the hub table, never a watched station); `invalid` = ids that are not whole numbers above 0. */
export type AddRefusal = 'hub' | 'invalid';
export type AddResult = { ok: true } | { ok: false; reason: AddRefusal };

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** `stations.outbid`: the marks switch (`1` = on). Absent or anything else: off. */
export function setOutbidBatch(on: boolean): WriteBatch {
  return { name: 'stations.outbid', statements: [{ sql: `INSERT OR REPLACE INTO meta (key, value) VALUES ('${OUTBID_KEY}', ?1)`, params: [on ? '1' : '0'] }] };
}

export async function outbidOn(store: Pick<Store, 'all'>): Promise<boolean> {
  const r = await store.all(outbidOnQuery);
  return r.rows[0]?.[0] === '1';
}

/**
 * Adds a watched station: the watch row only. A hub station is refused with `hub`: the hub table covers it, and a watched row would double the mark. Adding a
 * station already watched changes nothing. `regionId` comes from the caller (the `sde.universe` pack, through the station's system).
 * The station-book job is made due by the caller through the engine (Engine.nudge with STATION_JOB_KIND, subject 0, the first enabled character; the
 * runner also runs after a station is added): a write of next_due_at here would be put back by the outcome write of a cycle that is running.
 */
export async function addWatchStation(
  store: Pick<Store, 'write'>, p: { locationId: number; kind: WatchKind; regionId: number; now: number },
): Promise<AddResult> {
  if (!isId(p.locationId) || !isId(p.regionId) || (p.kind !== 'station' && p.kind !== 'structure')) return { ok: false, reason: 'invalid' };
  if (HUB_STATION_IDS.has(p.locationId)) return { ok: false, reason: 'hub' };
  await store.write('stations.add', [
    { sql: 'INSERT OR IGNORE INTO watch_station (location_id, kind, region_id, added_at) VALUES (?1, ?2, ?3, ?4)', params: [p.locationId, p.kind, p.regionId, Math.floor(p.now / 1000)] },
  ]);
  return { ok: true };
}

/**
 * Meta keys of the structure books. `structure_block:<structure>:<character>` = unix ms until which that pair is blocked after a 403 (6 h, per pair, kept
 * across a restart because meta is in the store); `structure_status:<structure>` = why a structure has no book: `no_scope` (no enabled character holds the group
 * `structure markets`), `no_access` (a character that holds it was refused), or `on:<character>` (a character read page 1; the book is not finished or not held yet).
 * `structure_gone:<structure>` = unix ms until which the structure is not asked again after ESI answered 404 on page 1 (destroyed or unanchored;
 * GONE_MS, 24 h, the wait for a lookup 404). Its own prefix, not a block: the deny window is seeded from the block values, and a 404 is not a 403.
 * All three go with the structure's `watch_station` row (the removal below, Delete my own data, the runner's tidy pass).
 */
/** The optional per-character scope of the group `structure markets` (plugin.json permissions.optional.esi). */
export const STRUCTURE_MARKETS_SCOPE = 'esi-markets.structure_markets.v1';
export const STRUCTURE_BLOCK_PREFIX = 'structure_block:';
export const STRUCTURE_STATUS_PREFIX = 'structure_status:';
export const STRUCTURE_GONE_PREFIX = 'structure_gone:';
export type StructureStatus = { kind: 'no_scope' } | { kind: 'no_access' } | { kind: 'on'; characterId: number };

export const structureStatusQuery: NamedQuery = {
  name: 'stations.structureStatus', sql: `SELECT key, value FROM meta WHERE key LIKE '${STRUCTURE_STATUS_PREFIX}%'`, params: [], keyset: ['key'],
};
export const structureBlockQuery: NamedQuery = {
  name: 'stations.structureBlocks', sql: `SELECT key, value FROM meta WHERE key LIKE '${STRUCTURE_BLOCK_PREFIX}%'`, params: [], keyset: ['key'],
};
export const structureGoneQuery: NamedQuery = {
  name: 'stations.structureGone', sql: `SELECT key, value FROM meta WHERE key LIKE '${STRUCTURE_GONE_PREFIX}%'`, params: [], keyset: ['key'],
};
export function parseStatus(v: unknown): StructureStatus | null {
  if (v === 'no_scope' || v === 'no_access') return { kind: v };
  const m = typeof v === 'string' ? /^on:(\d+)$/.exec(v) : null;
  return m ? { kind: 'on', characterId: Number(m[1]) } : null;
}
export const statusText = (s: StructureStatus): string => (s.kind === 'on' ? `on:${s.characterId}` : s.kind);
/** The held status of each structure that has one. */
export async function structureStatuses(store: Pick<Store, 'all'>): Promise<Map<number, StructureStatus>> {
  const out = new Map<number, StructureStatus>();
  for (const r of (await store.all(structureStatusQuery)).rows) {
    const st = parseStatus(r[1]);
    if (st) out.set(Number(String(r[0]).slice(STRUCTURE_STATUS_PREFIX.length)), st);
  }
  return out;
}
/** The blocks as `${structure}:${character}` -> until (unix ms); a block in the past is not listed. */
export async function structureBlocks(store: Pick<Store, 'all'>, now: number): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const r of (await store.all(structureBlockQuery)).rows) {
    const until = Number(r[1]);
    if (Number.isFinite(until) && until > now) out.set(String(r[0]).slice(STRUCTURE_BLOCK_PREFIX.length), until);
  }
  return out;
}
/** The 24 h waits after a 404 as structure -> until (unix ms); a wait in the past is not listed. */
export async function structureGone(store: Pick<Store, 'all'>, now: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const r of (await store.all(structureGoneQuery)).rows) {
    const until = Number(r[1]);
    if (Number.isFinite(until) && until > now) out.set(Number(String(r[0]).slice(STRUCTURE_GONE_PREFIX.length)), until);
  }
  return out;
}

/**
 * Removes a watched station and its book rows (and a structure's block, status and 404-wait rows) in one write. The Stations dialog has no Try again, so
 * removing a structure and adding it again is how the user asks again at once.
 */
export async function removeWatchStation(store: Pick<Store, 'write'>, locationId: number): Promise<void> {
  await store.write('stations.remove', [
    { sql: 'DELETE FROM station_book WHERE location_id = ?1', params: [locationId] },
    { sql: 'DELETE FROM watch_station WHERE location_id = ?1', params: [locationId] },
    {
      sql: `DELETE FROM meta WHERE key = '${STRUCTURE_STATUS_PREFIX}' || CAST(?1 AS INTEGER) OR key = '${STRUCTURE_GONE_PREFIX}' || CAST(?1 AS INTEGER)
 OR key LIKE '${STRUCTURE_BLOCK_PREFIX}' || CAST(?1 AS INTEGER) || ':%'`,
      params: [locationId],
    },
  ]);
}

export const watchedQuery: NamedQuery = {
  name: 'stations.watched', sql: 'SELECT location_id, kind, region_id, added_at FROM watch_station', params: [], keyset: ['location_id'],
};
export async function watchedStations(store: Pick<Store, 'all'>): Promise<WatchStation[]> {
  return (await store.all(watchedQuery)).rows.map(r => ({ locationId: Number(r[0]), kind: r[1] as WatchKind, regionId: Number(r[2]), addedAt: Number(r[3]) }));
}
