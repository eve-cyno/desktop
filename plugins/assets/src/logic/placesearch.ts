// Search for the places picker of the stockpile editor and the type search of the add-item dialog. Pure: the packs and the
// known structures go in, hits come out. A place is an NPC station or a structure the listed characters' lookups know (`ok` rows); a system and a region come from the
// universe pack. Each hit carries its kind word as the place chips do (`place`, `system`, `region`).
import { picVariant, type PicVariant } from './pictures.js';
import type { PlaceRef } from './stockpile.js';

export interface PlaceHit extends PlaceRef { name: string }
export interface TypeHit { id: number; name: string; group: string | null; variant?: PicVariant }

/** The parts of the packs the search reads (the real packs and a test's fakes both fit). */
export interface PlacePacks {
  types: { stationIds(): Set<number>; station(id: number): { name: string; systemId: number } | undefined };
  universe: { systemIds(): number[]; system(id: number): { name: string; regionId: number } | undefined; regionName(id: number): string | undefined };
}
export interface TypePack { typeIds(): number[]; type(id: number): { name: string; groupName: string | null; category?: number | null } | undefined }

/** Hits shown at most. */
export const MAX_HITS = 8;
const KIND_ORDER: Record<PlaceRef['kind'], number> = { place: 0, system: 1, region: 2 };

const fold = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();
/** `n` is the lower-cased name. 0 name starts with the text, 1 a word starts with it, 2 it is inside, null no match. */
function rank(n: string, q: string): number | null {
  const i = n.indexOf(q);
  if (i < 0) return null;
  if (i === 0) return 0;
  return /[\s\-(]/.test(n[i - 1]!) ? 1 : 2;
}

interface Entry { kind: PlaceRef['kind']; id: number; name: string; lower: string }
export interface PlaceIndex { search(text: string, limit?: number): PlaceHit[] }

const indexes = new WeakMap<object, Entry[]>();
function packEntries(p: PlacePacks): Entry[] {
  let e = indexes.get(p.types);
  if (!e) {
    e = [];
    for (const id of p.types.stationIds()) { const s = p.types.station(id); if (s) e.push({ kind: 'place', id, name: s.name, lower: s.name.toLowerCase() }); }
    const regions = new Set<number>();
    for (const id of p.universe.systemIds()) {
      const s = p.universe.system(id);
      if (!s) continue;
      e.push({ kind: 'system', id, name: s.name, lower: s.name.toLowerCase() });
      regions.add(s.regionId);
    }
    for (const id of regions) { const n = p.universe.regionName(id); if (n !== undefined) e.push({ kind: 'region', id, name: n, lower: n.toLowerCase() }); }
    indexes.set(p.types, e);
  }
  return e;
}

/** The index over the packs and the known structures (`name` null or empty rows are left out by the caller). */
export function buildPlaceIndex(packs: PlacePacks | null, structures: ReadonlyArray<{ id: number; name: string }>): PlaceIndex {
  const entries: Entry[] = [...(packs ? packEntries(packs) : [])];
  const seen = new Set(entries.filter((e) => e.kind === 'place').map((e) => e.id));
  for (const s of structures) if (!seen.has(s.id)) { seen.add(s.id); entries.push({ kind: 'place', id: s.id, name: s.name, lower: s.name.toLowerCase() }); }
  return {
    search(text, limit = MAX_HITS) {
      const q = fold(text);
      if (q === '') return [];
      const hits: Array<{ e: Entry; r: number }> = [];
      for (const e of entries) { const r = rank(e.lower, q); if (r !== null) hits.push({ e, r }); }
      hits.sort((a, b) => a.r - b.r || KIND_ORDER[a.e.kind] - KIND_ORDER[b.e.kind] || a.e.name.localeCompare(b.e.name, undefined, { numeric: true }) || a.e.id - b.e.id);
      return hits.slice(0, limit).map(({ e }) => ({ kind: e.kind, id: e.id, name: e.name }));
    },
  };
}

const typeNames = new WeakMap<object, Array<{ id: number; name: string; lower: string }>>();
/** Types whose name matches `text`: prefix first, then word prefix, then inside; ties by name. Empty text gives nothing. */
export function searchTypes(pack: TypePack, text: string, limit = MAX_HITS): TypeHit[] {
  const q = fold(text);
  if (q === '') return [];
  let all = typeNames.get(pack);
  if (!all) {
    all = [];
    for (const id of pack.typeIds()) { const t = pack.type(id); if (t) all.push({ id, name: t.name, lower: t.name.toLowerCase() }); }
    typeNames.set(pack, all);
  }
  const hits: Array<{ id: number; name: string; r: number }> = [];
  for (const t of all) { const r = rank(t.lower, q); if (r !== null) hits.push({ id: t.id, name: t.name, r }); }
  hits.sort((a, b) => a.r - b.r || a.name.localeCompare(b.name, undefined, { numeric: true }) || a.id - b.id);
  return hits.slice(0, limit).map((h) => ({ id: h.id, name: h.name, group: pack.type(h.id)?.groupName ?? null, variant: picVariant(pack.type(h.id)?.category) }));
}
