// The Roam targets model: every system within some jumps of a start system, in the checked security bands, minus the systems with a camp or a fight on a gate, with the
// raw numbers of the latest ESI hour (NPC kills, ship and pod kills, jumps). No score and no top-N: the user sorts (no invented numbers).
// Nothing here leaves the device.
import type { Universe } from '../data/universe.js';
import { DEFAULT_AVOID_STATES, clean, secBand, stateRank, type Band } from './camps.js';
import { within } from './distance.js';
import type { GatesNow, HourSystem, SystemsHour } from './datasets.js';
import type { MapAreas, MapAreaItem } from './markers.js';

export const ROAM_LEGEND = 'Roam targets: NPC kills, last ESI hour';
/** The Map takes at most 256 area items per call and 2000 ids per item (plugins/map/README.md, service evecyno.map 1.2.0, `setLayer`). */
export const AREA_ITEMS_MAX = 256;
export const AREA_IDS_MAX = 2000;
export const BANDS: Band[] = ['high', 'low', 'null'];
export type SortKey = 'name' | 'sec' | 'away' | 'npc' | 'kills' | 'jumps';
export type SortDir = 'asc' | 'desc';
export interface SortPref { key: SortKey; dir: SortDir }
export const SORT_KEYS: SortKey[] = ['name', 'sec', 'away', 'npc', 'kills', 'jumps'];
export const DEFAULT_SORT: SortPref = { key: 'npc', dir: 'desc' };

export interface RoamRow {
  /** The system id. */
  system: number; name: string;
  /** Gates from the start system. */
  away: number;
  band: Band; sec: number;
  /** The latest ESI hour: NPC kills, ship kills plus pod kills, jumps through the system. 0 for a system the collected hour does not list. */
  npc: number; kills: number; jumps: number;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The jumps field: a whole number of 1 or more, as text (`1e3` is 1000). Anything else is null; the value is never clamped. */
export function parseJumps(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/** What storage holds for the bands (a JSON array of the checked ones, in order); anything else is all three. */
export function parseBands(v: unknown): Band[] {
  if (!Array.isArray(v) || v.some(b => !BANDS.includes(b as Band))) return [...BANDS];
  return BANDS.filter(b => (v as unknown[]).includes(b));
}
/** What storage holds for the jumps field: a valid whole number as text; anything else is empty, the first-run value. */
export const parseJumpsPref = (v: unknown): string => (typeof v === 'string' && parseJumps(v) !== null ? v.trim() : '');
/** What storage holds for the sort: `{key, dir}`; an unknown key or direction is the default. */
export function parseSortPref(v: unknown): SortPref {
  const o = v as { key?: unknown; dir?: unknown } | null;
  if (o === null || typeof o !== 'object' || !SORT_KEYS.includes(o.key as SortKey) || (o.dir !== 'asc' && o.dir !== 'desc')) return { ...DEFAULT_SORT };
  return { key: o.key as SortKey, dir: o.dir };
}

/** The hour file carries the kills and the jumps only when ESI gave both; a partial hour lists nothing. */
export function hourCollected(h: SystemsHour): boolean {
  const c = h.collected as { jumps?: unknown; kills?: unknown } | null | undefined;
  return c !== null && c !== undefined && c.jumps === true && c.kills === true;
}

/** The default order: NPC kills descending, then nearer, then by system id. */
const byDefault = (a: RoamRow, b: RoamRow): number => b.npc - a.npc || a.away - b.away || a.system - b.system;

/**
 * Every system within `maxJumps` gates of `start` (a universe index) in the checked bands, in the default order. A system the collected hour does not list has 0, 0, 0.
 * `leaveOut` is the set of gate states that take a system out (the picker; the default is all but `kills`). An empty set, or a snapshot that is out of date (the caller passes `[]`),
 * leaves out no system: the hour file is current, the camps are not.
 */
export function roamTargets(u: Universe, start: number, maxJumps: number, bands: Band[], h: SystemsHour, g: GatesNow, leaveOut: readonly string[] = DEFAULT_AVOID_STATES): RoamRow[] {
  if (!hourCollected(h)) return [];
  const camped = new Set<number>();
  // Whatever else a row in a left-out state holds, its system is no target; a row without a finite system_id says nothing.
  if (leaveOut.length > 0) for (const r of Array.isArray(g.gates) ? g.gates : []) if (r !== null && typeof r === 'object' && finite(r.system_id) && stateRank(r.state) > 0 && leaveOut.includes(r.state)) camped.add(r.system_id);
  const hour = new Map<number, HourSystem>();
  for (const s of Array.isArray(h.systems) ? h.systems : []) {
    if (s !== null && typeof s === 'object' && finite(s.system_id) && finite(s.npc_kills) && finite(s.ship_kills) && finite(s.pod_kills) && finite(s.jumps)) hour.set(s.system_id, s);
  }
  const rows: RoamRow[] = [];
  for (const [i, away] of within(u, [start], maxJumps)) {
    const id = u.ids[i], band = secBand(u.security[i]);
    if (camped.has(id) || !bands.includes(band)) continue;
    const a = hour.get(id);
    rows.push({ system: id, name: clean(u.names[i]), away, band, sec: u.security[i], npc: a?.npc_kills ?? 0, kills: (a?.ship_kills ?? 0) + (a?.pod_kills ?? 0), jumps: a?.jumps ?? 0 });
  }
  return rows.sort(byDefault);
}

/** The direction a first press on a column sorts in: names, security and distance ascending, the counts descending. */
export const firstDir = (key: SortKey): SortDir => (key === 'name' || key === 'sec' || key === 'away' ? 'asc' : 'desc');

/** The rows sorted by one column; ties always fall back to the default order. A new array. */
export function sortRoam(rows: readonly RoamRow[], key: SortKey, dir: SortDir): RoamRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  const primary = (a: RoamRow, b: RoamRow): number => (key === 'name' ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a[key] - b[key]);
  return [...rows].sort((a, b) => sign * primary(a, b) || byDefault(a, b));
}

/**
 * The heat layer: systems with the same NPC kills share one item (`scope: 'system'`, `value` the count, no label and no text; the Map's card names the system), id `n{npc}`,
 * a group over 2000 ids split into `n{npc}`, `n{npc}-1`, ... in list order. Highest NPC kills first. At most 256 items go; `sent` counts the ids of the items kept.
 */
export function roamAreas(rows: readonly RoamRow[]): { areas: MapAreas; sent: number } {
  const groups = new Map<number, number[]>();
  for (const r of [...rows].sort(byDefault)) { const g = groups.get(r.npc); if (g === undefined) groups.set(r.npc, [r.system]); else g.push(r.system); }
  const items: MapAreaItem[] = [];
  for (const v of [...groups.keys()].sort((a, b) => b - a)) {
    const ids = groups.get(v)!;
    for (let k = 0, n = 0; k < ids.length; k += AREA_IDS_MAX, n++) items.push({ id: n === 0 ? `n${v}` : `n${v}-${n}`, scope: 'system', ids: ids.slice(k, k + AREA_IDS_MAX), value: v });
  }
  const kept = items.slice(0, AREA_ITEMS_MAX);
  return { areas: { legend: ROAM_LEGEND, scale: 'heat', items: kept }, sent: kept.reduce((n, i) => n + i.ids.length, 0) };
}
