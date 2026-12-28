// The prune delete: finished business rows older than the cutoff, in one transaction. Never value_point.
// Open orders, outstanding or in-progress contracts and unfinished jobs stay. contract_item goes with its contract, before it.
import type { Statement, WriteBatch } from './queries.js';

const CONTRACT_OLD = "status NOT IN ('outstanding','in_progress') AND COALESCE(completed_at, expires_at, issued_at) < ?1";

const statements: Statement[] = [
  'DELETE FROM journal WHERE at < ?1',
  'DELETE FROM txn WHERE at < ?1',
  "DELETE FROM market_order WHERE state <> 'open' AND COALESCE(issued_at, last_seen_at) < ?1",
  "DELETE FROM industry_job WHERE status IN ('delivered','cancelled','reverted') AND COALESCE(completed_at, end_at, start_at) < ?1",
  // Keyed by the full key: the same contract id can sit under two characters (one finished long ago, one still outstanding).
  `DELETE FROM contract_item WHERE EXISTS (SELECT 1 FROM contract c WHERE c.owner_char_id = contract_item.owner_char_id AND c.holder_id = contract_item.holder_id
    AND c.contract_id = contract_item.contract_id AND c.status NOT IN ('outstanding','in_progress') AND COALESCE(c.completed_at, c.expires_at, c.issued_at) < ?1)`,
  `DELETE FROM contract WHERE ${CONTRACT_OLD}`,
].map((sql) => ({ sql, params: [] as never[] }));

/** `history.prune`: the six deletes, in order, for rows older than `cutoff` (ms). The changes come back in the same order. */
export function pruneWrite(cutoff: number): WriteBatch {
  return { name: 'history.prune', statements: statements.map((s) => ({ sql: s.sql, params: [cutoff] })) };
}
