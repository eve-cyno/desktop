// The station search of the Stations dialog (NPC stations) and the region of a station. Pure: the packs go in. The five hub stations never appear (their book is the
// hub table, and the store refuses them), nor do stations that are watched already.
import { HUB_STATION_IDS } from './hubtable.js';

export interface StationPacks {
  types: { stationIds(): Set<number>; station(id: number): { name: string; systemId: number } | undefined };
  universe: { system(id: number): { name: string; regionId: number } | undefined; regionName(id: number): string | undefined };
}
export interface StationHit { id: number; name: string; sub: string }

/** `Udoven · Example Expanse`: the system and the region of a station, or null when the universe pack does not know its system. */
export function stationPlace(p: StationPacks, id: number): { name: string; sub: string; regionId: number } | null {
  const st = p.types.station(id);
  const sys = st ? p.universe.system(st.systemId) : undefined;
  if (!st || !sys) return null;
  return { name: st.name, sub: `${sys.name} · ${p.universe.regionName(sys.regionId) ?? sys.regionId}`, regionId: sys.regionId };
}

const fold = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();
/** 0 name starts with the text, 1 a word starts with it, 2 it is inside, null no match. */
function rank(n: string, q: string): number | null {
  const i = n.indexOf(q);
  if (i < 0) return null;
  if (i === 0) return 0;
  return /[\s\-(]/.test(n[i - 1]!) ? 1 : 2;
}
const names = new WeakMap<object, Array<{ id: number; name: string; lower: string }>>();
export function searchStations(p: StationPacks, text: string, exclude: ReadonlySet<number>, limit = 8): StationHit[] {
  const q = fold(text);
  if (q === '') return [];
  let all = names.get(p.types);
  if (!all) {
    all = [];
    for (const id of p.types.stationIds()) { const s = p.types.station(id); if (s) all.push({ id, name: s.name, lower: s.name.toLowerCase() }); }
    names.set(p.types, all);
  }
  const hits: Array<{ id: number; name: string; r: number }> = [];
  for (const s of all) {
    if (HUB_STATION_IDS.has(s.id) || exclude.has(s.id)) continue;
    const r = rank(s.lower, q);
    if (r !== null) hits.push({ id: s.id, name: s.name, r });
  }
  hits.sort((a, b) => a.r - b.r || a.name.localeCompare(b.name, undefined, { numeric: true }) || a.id - b.id);
  return hits.slice(0, limit).flatMap((h) => { const pl = stationPlace(p, h.id); return pl ? [{ id: h.id, name: h.name, sub: pl.sub }] : []; });
}
