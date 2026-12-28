// Every SQL text of the contract items area (`contract_item`, `contract.items_*`). Owned rows: the owner guard (queries.ts ownerLive)
// is on every INSERT, so a run that ends after its owner was deleted writes nothing back. A contract's items are replaced in ONE write.
import type { SqlValue } from '../ports.js';
import { MARKET_CHUNK } from './queries-market.js';
import { ownerLive, type NamedQuery, type Statement, type WriteBatch } from './queries.js';

/** One item of GET /characters/{id}/contracts/{cid}/items as the runner keeps it. `rawQuantity` -2 is a blueprint copy. */
export interface EsiContractItem {
  recordId: number; typeId: number; quantity: number; isIncluded: boolean; isSingleton: boolean | null; rawQuantity: number | null;
}

/** A blueprint copy: ESI's `raw_quantity` is -2. */
export const isCopyItem = (rawQuantity: number | null): boolean => rawQuantity === -2;

const ITEM_COLS = 9;
const marks = (n: number): string => `(${Array(n).fill('?').join(',')})`;

/** The contracts of the owner that may be read now (corporation contracts too): item exchange, auction or courier, items `none`, or `error` whose retry time has come. */
export function contractItemCandidatesQuery(owner: number, now: number): NamedQuery {
  return {
    name: 'contracts.item-candidates',
    sql: `SELECT contract_id, holder_id, contract_type, status, issuer_id, issued_at, COALESCE(for_corporation, 0) FROM contract
 WHERE owner_char_id = ?1 AND contract_type IN ('item_exchange','auction','courier')
  AND (items_state = 'none' OR (items_state = 'error' AND COALESCE(items_retry_at, 0) <= ?2))`,
    params: [owner, now], keyset: ['holder_id', 'contract_id'],
  };
}

/** How many of the owner's contracts wait for their items for the first time (`none`): the count a contracts run is compared by. */
export function contractItemsPendingQuery(owner: number): NamedQuery {
  return {
    name: 'contracts.item-pending',
    sql: "SELECT count(*) FROM contract WHERE owner_char_id = ?1 AND contract_type IN ('item_exchange','auction','courier') AND items_state = 'none'",
    params: [owner],
  };
}

/** The tries counted for the pacer: `items_tried_at` of the owner's contracts after `since` (one per contract: its latest try). */
export function contractTriedQuery(owner: number, since: number): NamedQuery {
  return {
    name: 'contracts.item-tried',
    sql: 'SELECT contract_id, holder_id, items_tried_at FROM contract WHERE owner_char_id = ?1 AND items_tried_at > ?2',
    params: [owner, since], keyset: ['holder_id', 'contract_id'],
  };
}

/** `items_tried_at` of the owner's newest `gone` contracts after `since`, newest first, at most `limit` (the cooling of contract-items-run.ts reads it). */
export function contractGoneTriesQuery(owner: number, since: number, limit: number): NamedQuery {
  return {
    name: 'contracts.item-gone-tries',
    sql: "SELECT items_tried_at FROM contract WHERE owner_char_id = ?1 AND items_state = 'gone' AND items_tried_at > ?2 ORDER BY items_tried_at DESC LIMIT ?3",
    params: [owner, since, limit],
  };
}

/** The earliest retry time among the owner's failed reads that is still ahead (null: none). */
export function contractRetryAtQuery(owner: number, now: number): NamedQuery {
  return {
    name: 'contracts.item-retry',
    sql: "SELECT min(items_retry_at) FROM contract WHERE owner_char_id = ?1 AND items_state = 'error' AND items_retry_at > ?2",
    params: [owner, now],
  };
}

/**
 * `contracts.items`: the items of one contract replace what was stored, and the contract becomes `ok` (note and retry time cleared), in one write. Rows
 * go in only while the owner has a sync_state row and the contract row exists. `now` is the try time the pacer counts.
 */
export function contractItemsReplace(owner: number, holder: number, contractId: number, items: readonly EsiContractItem[], now: number): WriteBatch {
  const statements: Statement[] = [{
    sql: 'DELETE FROM contract_item WHERE owner_char_id = ?1 AND holder_id = ?2 AND contract_id = ?3', params: [owner, holder, contractId],
  }];
  for (let i = 0; i < items.length; i += MARKET_CHUNK) {
    const chunk = items.slice(i, i + MARKET_CHUNK);
    const params: SqlValue[] = [];
    for (const it of chunk) {
      params.push(owner, holder, contractId, it.recordId, it.typeId, it.quantity, it.rawQuantity, it.isIncluded ? 1 : 0, it.isSingleton === null ? null : it.isSingleton ? 1 : 0);
    }
    statements.push({
      sql: `INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton)
 SELECT * FROM (VALUES ${Array(chunk.length).fill(marks(ITEM_COLS)).join(',')})
 WHERE ${ownerLive('?')} AND EXISTS (SELECT 1 FROM contract WHERE owner_char_id = ? AND holder_id = ? AND contract_id = ?)`,
      params: [...params, owner, owner, holder, contractId],
    });
  }
  statements.push({
    sql: `UPDATE contract SET items_state = 'ok', items_note = NULL, items_retry_at = NULL, items_tried_at = ?4
 WHERE owner_char_id = ?1 AND holder_id = ?2 AND contract_id = ?3 AND ${ownerLive('?1')}`,
    params: [owner, holder, contractId, now],
  });
  return { name: 'contracts.items', statements };
}

/**
 * `contracts.items.failed`: a read that did not give items. `gone` (403, 404): never asked again; `error` (5xx, timeout): asked again at `retryAt`.
 * The try counts for the pacer. Items stored earlier stay.
 */
export function contractItemsFailed(
  owner: number, holder: number, contractId: number, f: { state: 'error' | 'gone'; note: string; retryAt: number | null; now: number },
): WriteBatch {
  return {
    name: 'contracts.items.failed',
    statements: [{
      sql: `UPDATE contract SET items_state = ?4, items_note = ?5, items_retry_at = ?6, items_tried_at = ?7
 WHERE owner_char_id = ?1 AND holder_id = ?2 AND contract_id = ?3 AND ${ownerLive('?1')}`,
      params: [owner, holder, contractId, f.state, f.note, f.retryAt, f.now],
    }],
  };
}

/** The items of a contract: the rows of the first listed owner whose read is `ok` (a contract two of the user's characters see is stored for each). */
export function contractItemsOfQuery(owners: readonly number[], contractId: number): NamedQuery {
  return {
    name: 'contracts.items-of',
    sql: `SELECT i.owner_char_id, i.record_id, i.type_id, i.quantity, i.raw_quantity, i.is_included, i.is_singleton
 FROM contract_item i JOIN contract c ON c.owner_char_id = i.owner_char_id AND c.holder_id = i.holder_id AND c.contract_id = i.contract_id
 WHERE i.contract_id = ?1 AND c.items_state = 'ok' AND i.owner_char_id = (
  SELECT o.value FROM json_each(?2) o WHERE EXISTS (
   SELECT 1 FROM contract c2 WHERE c2.owner_char_id = o.value AND c2.contract_id = ?1 AND c2.items_state = 'ok') ORDER BY o.key LIMIT 1)
 ORDER BY i.record_id`,
    params: [contractId, JSON.stringify(owners)], keyset: ['owner_char_id', 'record_id'],
  };
}

/** What each listed owner's row of a contract says about its items (state and the note of a failed read, and who issued and who was assigned the contract): the Contracts detail picks the line to show. */
export function contractItemStatesQuery(owners: readonly number[], contractId: number): NamedQuery {
  return {
    name: 'contracts.item-states',
    sql: `SELECT owner_char_id, holder_id, items_state, items_note, issuer_id, assignee_id FROM contract
 WHERE contract_id = ?1 AND owner_char_id IN (SELECT value FROM json_each(?2))`,
    params: [contractId, JSON.stringify([...owners])], keyset: ['owner_char_id', 'holder_id'],
  };
}
