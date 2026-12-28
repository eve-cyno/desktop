// Ship and container names runner. Pure logic lives in logic/names.ts; this file reads the candidates,
// asks the batches and writes one 'names.upsert' per batch. Engine wiring (job state, events) is in sync/engine.ts.
import type { EsiPort } from '../ports.js';
import type { Store } from '../store/store.js';
import { nameCandidates, resolveNames, toBatches, type HeldItem } from '../logic/names.js';

export interface NamesRunDeps {
  esi: Pick<EsiPort, 'lookup'>;
  store: Pick<Store, 'all' | 'write'>;
  /** The character whose token asks (the holder's own character). */
  characterId: number;
  ownerCharId: number;
  holderId: number;
  /** The holder is this corporation; the names are asked as `corporation_asset_names` of the reader (`characterId`). */
  corporationId?: number;
  now: number;
  /** Type ids of ships and containers (PackIndex). */
  shipOrContainer: ReadonlySet<number>;
  typeNameOf: (typeId: number) => string;
  /** First sync: `Ship and container names: <done> of <total>`: names, not lookup batches (a thousand names go in one call). */
  onProgress?: (done: number, total: number) => void;
}

const HELD_SQL = `SELECT a.item_id, a.type_id, a.is_singleton, n.fetched_at FROM asset a
LEFT JOIN item_name n ON n.owner_char_id = a.owner_char_id AND n.holder_id = a.holder_id AND n.item_id = a.item_id
WHERE a.owner_char_id = ?1 AND a.holder_id = ?2 AND a.is_singleton = 1`;
/** A holder can have more singletons than one host page (10 000 rows): `item_id` is unique within the holder and never NULL. */
const HELD_KEYSET = ['item_id'];

/** Returns the number of names stored. A rejection or a 5xx propagates for the engine to classify. */
export async function runNames(d: NamesRunDeps): Promise<number> {
  const held = await d.store.all({ name: 'names.held', sql: HELD_SQL, params: [d.ownerCharId, d.holderId], keyset: HELD_KEYSET });
  const items: HeldItem[] = [];
  const fetchedAt = new Map<number, number>();
  const typeOf = new Map<number, number>();
  for (const r of held.rows) {
    const itemId = Number(r[0]);
    const typeId = Number(r[1]);
    items.push({ itemId, typeId, isSingleton: Number(r[2]) === 1 });
    typeOf.set(itemId, typeId);
    if (r[3] !== null) fetchedAt.set(itemId, Number(r[3]));
  }
  const batches = toBatches(nameCandidates({ items, fetchedAt, shipOrContainer: d.shipOrContainer, now: d.now }));
  const total = batches.reduce((n, b) => n + b.length, 0);
  d.onProgress?.(0, total);
  let stored = 0;
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]!;
    const got = await resolveNames(
      batch,
      ids => d.esi.lookup(d.corporationId === undefined
        ? { kind: 'character_asset_names', characterId: d.characterId, ids }
        : { kind: 'corporation_asset_names', characterId: d.characterId, corporationId: d.corporationId, ids }),
      id => d.typeNameOf(typeOf.get(id) ?? 0),
    );
    await d.store.write('names.upsert', batch.map(id => ({
      sql: 'INSERT OR REPLACE INTO item_name (owner_char_id, holder_id, item_id, name, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5)',
      params: [d.ownerCharId, d.holderId, id, got.get(id) ?? null, d.now],
    })));
    stored += batch.length;
    d.onProgress?.(stored, total);
  }
  return stored;
}
