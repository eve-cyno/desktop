// The read of the fitted-ship view: the direct children of one item, by the `asset_parent` index (holder_id, parent_item_id).
import type { SqlValue } from '../ports.js';
import type { ShipChild } from '../logic/shipview.js';
import type { NamedQuery } from './queries.js';

/** `ship.children`: type, quantity, flag and copy bit of the items directly inside item `itemId` of holder `holder`, of character `owner`. */
export function shipChildrenQuery(owner: number, holder: number, itemId: number): NamedQuery {
  return {
    name: 'ship.children', keyset: ['item_id'], params: [owner, holder, itemId],
    sql: 'SELECT item_id, type_id, quantity, location_flag, is_copy FROM asset WHERE holder_id = ?2 AND parent_item_id = ?3 AND owner_char_id = ?1',
  };
}

/** A row of `ship.children` as a ShipChild. */
export function shipChildOfRow(r: readonly SqlValue[]): ShipChild {
  return { typeId: Number(r[1]), quantity: Number(r[2]), flag: String(r[3]), isCopy: Number(r[4]) !== 0 };
}
