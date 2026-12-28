// Shared by the integration tests: the item-data index the names and structures runners read, the Start flag, and a small spy for the ESI port.
import type { EsiPort } from '../../src/ports.js';
import type { PackIndex } from '../../src/sync/runners.js';
import { typesPackBytes, universePackBytes } from '../fixtures/packs.js';
import type { FakeHost } from '../fakes/host.js';

export const T0 = 1_800_000_000_000;
export const HOUR = 3_600_000;

/** What the Worker will send the page, decoded here straight from the fake pack bytes. */
export function testPack(): PackIndex {
  const types = JSON.parse(new TextDecoder().decode(typesPackBytes())) as {
    groups: { id: number[]; category: number[] }; containerGroups: number[]; types: { id: number[]; name: string[]; group: number[] }; stations: { id: number[] };
  };
  const universe = JSON.parse(new TextDecoder().decode(universePackBytes())) as { systems: { id: number[] } };
  const category = new Map(types.groups.id.map((g, i) => [g, types.groups.category[i]!]));
  const containers = new Set(types.containerGroups);
  const names = new Map<number, string>();
  const shipOrContainer = new Set<number>();
  types.types.id.forEach((id, i) => {
    names.set(id, types.types.name[i]!);
    const g = types.types.group[i]!;
    if (category.get(g) === 6 || containers.has(g)) shipOrContainer.add(id);
  });
  return { shipOrContainer, npcStations: new Set(types.stations.id), systems: new Set(universe.systems.id), typeNameOf: id => names.get(id) ?? '' };
}

/** Start was pressed: `meta.first_run_done_at` is set. */
export async function pressStart(h: FakeHost): Promise<void> {
  await h.db.write({ statements: [{ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_run_done_at', ?1)", params: [String(h.clock.now())] }] });
}

/** An EsiPort that records every call start with its virtual time and counts calls in flight (all kinds, and asset pages). */
export class SpyEsi implements EsiPort {
  calls: { at: number; kind: 'get' | 'lookup'; characterId: number; path: string }[] = [];
  inflight = 0; maxInflight = 0; assetInflight = 0; maxAssetInflight = 0;
  /** Runs at the start of every call, before it reaches the fake. */
  onCall: ((c: { kind: 'get' | 'lookup'; characterId: number; path: string; page: number | null }) => void) | null = null;
  constructor(protected readonly h: FakeHost) {}
  async get(p: Parameters<EsiPort['get']>[0]): ReturnType<EsiPort['get']> {
    const page = typeof p.query?.page === 'number' ? p.query.page : null;
    this.onCall?.({ kind: 'get', characterId: p.characterId, path: p.path, page });
    this.calls.push({ at: this.h.clock.now(), kind: 'get', characterId: p.characterId, path: p.path });
    const asset = /\/assets$/.test(p.path);
    this.inflight++; this.maxInflight = Math.max(this.maxInflight, this.inflight);
    if (asset) { this.assetInflight++; this.maxAssetInflight = Math.max(this.maxAssetInflight, this.assetInflight); }
    try { return await this.h.esi.get(p); } finally { this.inflight--; if (asset) this.assetInflight--; }
  }
  async lookup(p: Parameters<EsiPort['lookup']>[0]): ReturnType<EsiPort['lookup']> {
    this.onCall?.({ kind: 'lookup', characterId: p.characterId, path: `lookup:${p.kind}`, page: null });
    this.calls.push({ at: this.h.clock.now(), kind: 'lookup', characterId: p.characterId, path: `lookup:${p.kind}` });
    this.inflight++; this.maxInflight = Math.max(this.maxInflight, this.inflight);
    try { return await this.h.esi.lookup(p); } finally { this.inflight--; }
  }
}

/** Cheap checksum of the `asset` table for per-step comparisons (the full hash of store-util.ts is for single checks). */
export function assetChecksum(h: FakeHost): string {
  const r = h.db.raw.prepare(`SELECT count(*) AS n,
    total((item_id % 1000003) * 7919 + (type_id % 9973) * 31 + (quantity % 100003) * 17 + (location_id % 1000033) * 13 + (root_id % 1000037) * 11 + depth * 3
      + unicode(location_flag) + unicode(root_type) + is_singleton * 5 + is_copy * 7 + (coalesce(parent_item_id, 0) % 1000039) * 19 + owner_char_id) AS s FROM asset`).get() as { n: number; s: number };
  return `${r.n}:${r.s}`;
}
