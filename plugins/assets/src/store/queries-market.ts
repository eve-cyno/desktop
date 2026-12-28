// Every SQL text of the market area: the character's orders, industry jobs and contracts (`market_order`, `industry_job`,
// `contract`; v2 `market_order.is_corporation`) and the failure write of the paged contracts run.
// holder = owner (a character's own business); orders and jobs take a holder, the corporation of a reader (`holder` defaults to the owner). Nothing here deletes: finished jobs and contracts ESI no longer lists are kept.
// Every INSERT carries the owner-exists guard (queries.ts ownerLive): a run that ends after its owner was deleted writes nothing back.
import type { SqlValue } from '../ports.js';
import { ownerLive, type Statement, type WriteBatch } from './queries.js';

/** Rows per statement: a contracts page of ESI's 1000 rows goes in two writes, each well under the store's write cap. */
export const MARKET_CHUNK = 500;

export interface OrderRec {
  orderId: number; typeId: number; locationId: number; regionId: number | null; price: number; isBuy: boolean; volumeRemain: number; volumeTotal: number;
  minVolume: number | null; range: string | null; duration: number | null; issuedAt: number; escrow: number | null; isCorporation: boolean;
}
/** A row of the order history: an order plus the final state ESI gives it (`expired`, `cancelled`, or any other word). */
export interface OrderHistoryRec extends OrderRec { state: string }
export interface JobRec {
  jobId: number; activityId: number; status: string; blueprintId: number | null; blueprintTypeId: number | null; blueprintLocationId: number | null;
  outputLocationId: number | null; facilityId: number | null; stationId: number | null; installerId: number | null; runs: number | null;
  licensedRuns: number | null; productTypeId: number | null; cost: number | null; probability: number | null; startAt: number | null; endAt: number | null;
  pauseAt: number | null; completedAt: number | null; successfulRuns: number | null;
}
export interface ContractRec {
  contractId: number; type: string; status: string; availability: string | null; issuerId: number | null; issuerCorporationId: number | null;
  assigneeId: number | null; acceptorId: number | null; forCorporation: boolean; issuedAt: number; expiresAt: number | null; acceptedAt: number | null;
  completedAt: number | null; price: number | null; reward: number | null; collateral: number | null; buyout: number | null; volume: number | null;
  title: string | null; startLocationId: number | null; endLocationId: number | null; daysToComplete: number | null;
}

const marks = (n: number): string => `(${Array(n).fill('?').join(',')})`;
const bit = (b: boolean): number => (b ? 1 : 0);
function chunks<T>(rows: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += MARKET_CHUNK) out.push(rows.slice(i, i + MARKET_CHUNK));
  return out;
}

const ORDER_COLS = 19;
/**
 * `market.orders`: one complete read of the holder's open orders, in ONE write (one transaction): every row upserted as `open` (first_seen_at kept,
 * last_seen_at = `seenAt`), then the holder's open orders the read did not list become `gone` with the last_seen_at they had. A failed or aborted
 * run never reaches this write, so a partial read never marks an order gone. `skipped`: ids the read listed but whose row was not applied (no
 * boolean is_corporation): they count as seen, so their stored rows stay as they were. A stored final state (neither `open` nor `gone`: `expired`,
 * `cancelled`, set by the history sync) is never reopened by the open list and keeps all its fields as history wrote them; a `gone` order listed again is `open`. `extra` statements join the same transaction.
 */
export function ordersReplace(
  owner: number, rows: readonly OrderRec[], seenAt: number, skipped: readonly number[] = [], extra: readonly Statement[] = [], holder: number = owner,
): WriteBatch {
  const statements: Statement[] = [];
  for (const chunk of chunks(rows)) {
    const params: SqlValue[] = [];
    for (const r of chunk) {
      params.push(owner, holder, r.orderId, r.typeId, r.locationId, r.regionId, r.price, bit(r.isBuy), r.volumeRemain, r.volumeTotal, r.minVolume, r.range,
        r.duration, r.issuedAt, r.escrow, 'open', seenAt, seenAt, bit(r.isCorporation));
    }
    statements.push({
      sql: `INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total,
  min_volume, order_range, duration, issued_at, escrow, state, first_seen_at, last_seen_at, is_corporation)
 SELECT * FROM (VALUES ${Array(chunk.length).fill(marks(ORDER_COLS)).join(',')}) WHERE ${ownerLive('?')}
 ON CONFLICT (owner_char_id, holder_id, order_id) DO UPDATE SET type_id = excluded.type_id, location_id = excluded.location_id,
  region_id = excluded.region_id, price = excluded.price, is_buy = excluded.is_buy, volume_remain = excluded.volume_remain,
  volume_total = excluded.volume_total, min_volume = excluded.min_volume, order_range = excluded.order_range, duration = excluded.duration,
  issued_at = excluded.issued_at, escrow = excluded.escrow,
  state = CASE WHEN market_order.state NOT IN ('open','gone') THEN market_order.state ELSE 'open' END, last_seen_at = excluded.last_seen_at, is_corporation = excluded.is_corporation
  WHERE market_order.state IN ('open','gone')`,
      params: [...params, owner], // the last ?: the owner of ownerLive
    });
  }
  statements.push({
    sql: `UPDATE market_order SET state = 'gone' WHERE owner_char_id = ?1 AND holder_id = ?3 AND state = 'open'
  AND order_id NOT IN (SELECT value FROM json_each(?2))`,
    params: [owner, JSON.stringify([...rows.map(r => r.orderId), ...skipped]), holder],
  });
  return { name: 'market.orders', statements: [...statements, ...extra] };
}

/**
 * The `ok` row of a run that skipped rows (no ownership boolean), written by the runner instead of the engine so that `error_note` keeps the
 * note. The rest is what the engine writes for an ok run; `pages` only when given.
 */
export function okWithNote(p: {
  owner: number; kind: 'orders' | 'contracts' | 'orders_history'; fetchedAt: number; nextDueAt: number; note: string; pages?: number;
}): Statement {
  return {
    sql: `UPDATE sync_state SET state = 'ok', last_ok_at = ?1, last_try_at = ?1, next_due_at = ?2, fails = 0, error_code = NULL, error_note = ?3,
  pages = COALESCE(?4, pages) WHERE owner_char_id = ?5 AND kind = ?6 AND subject_id = ?5`,
    params: [p.fetchedAt, p.nextDueAt, p.note, p.pages ?? null, p.owner, p.kind],
  };
}

const JOB_COLS = 22;
/** `market.jobs`: the upsert of industry jobs, one write per MARKET_CHUNK rows. A job ESI no longer lists (past 90 days) is kept. */
export function jobUpserts(owner: number, rows: readonly JobRec[], holder: number = owner): WriteBatch[] {
  return chunks(rows).map(chunk => {
    const params: SqlValue[] = [];
    for (const r of chunk) {
      params.push(owner, holder, r.jobId, r.activityId, r.status, r.blueprintId, r.blueprintTypeId, r.blueprintLocationId, r.outputLocationId, r.facilityId,
        r.stationId, r.installerId, r.runs, r.licensedRuns, r.productTypeId, r.cost, r.probability, r.startAt, r.endAt, r.pauseAt, r.completedAt, r.successfulRuns);
    }
    return {
      name: 'market.jobs',
      statements: [{
        sql: `INSERT INTO industry_job (owner_char_id, holder_id, job_id, activity_id, status, blueprint_id, blueprint_type_id, blueprint_location_id,
  output_location_id, facility_id, station_id, installer_id, runs, licensed_runs, product_type_id, cost, probability, start_at, end_at, pause_at,
  completed_at, successful_runs) SELECT * FROM (VALUES ${Array(chunk.length).fill(marks(JOB_COLS)).join(',')}) WHERE ${ownerLive('?')}
 ON CONFLICT (owner_char_id, holder_id, job_id) DO UPDATE SET activity_id = excluded.activity_id, status = excluded.status,
  blueprint_id = excluded.blueprint_id, blueprint_type_id = excluded.blueprint_type_id, blueprint_location_id = excluded.blueprint_location_id,
  output_location_id = excluded.output_location_id, facility_id = excluded.facility_id, station_id = excluded.station_id,
  installer_id = excluded.installer_id, runs = excluded.runs, licensed_runs = excluded.licensed_runs, product_type_id = excluded.product_type_id,
  cost = excluded.cost, probability = excluded.probability, start_at = excluded.start_at, end_at = excluded.end_at, pause_at = excluded.pause_at,
  completed_at = excluded.completed_at, successful_runs = excluded.successful_runs`,
        params: [...params, owner], // the last ?: the owner of ownerLive
      }],
    };
  });
}

const CONTRACT_COLS = 25;
/**
 * `market.contracts`: the upsert of one contracts page, one write per MARKET_CHUNK rows. `items_state` (the item reads) is never overwritten; a
 * contract ESI no longer lists (past 30 days) is kept.
 */
export function contractUpserts(owner: number, rows: readonly ContractRec[]): WriteBatch[] {
  return chunks(rows).map(chunk => {
    const params: SqlValue[] = [];
    for (const r of chunk) {
      params.push(owner, owner, r.contractId, r.type, r.status, r.availability, r.issuerId, r.issuerCorporationId, r.assigneeId, r.acceptorId,
        bit(r.forCorporation), r.issuedAt, r.expiresAt, r.acceptedAt, r.completedAt, r.price, r.reward, r.collateral, r.buyout, r.volume, r.title,
        r.startLocationId, r.endLocationId, r.daysToComplete, 'none');
    }
    return {
      name: 'market.contracts',
      statements: [{
        sql: `INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, availability, issuer_id, issuer_corporation_id,
  assignee_id, acceptor_id, for_corporation, issued_at, expires_at, accepted_at, completed_at, price, reward, collateral, buyout, volume, title,
  start_location_id, end_location_id, days_to_complete, items_state) SELECT * FROM (VALUES ${Array(chunk.length).fill(marks(CONTRACT_COLS)).join(',')})
 WHERE ${ownerLive('?')}
 ON CONFLICT (owner_char_id, holder_id, contract_id) DO UPDATE SET contract_type = excluded.contract_type, status = excluded.status,
  availability = excluded.availability, issuer_id = excluded.issuer_id, issuer_corporation_id = excluded.issuer_corporation_id,
  assignee_id = excluded.assignee_id, acceptor_id = excluded.acceptor_id, for_corporation = excluded.for_corporation, issued_at = excluded.issued_at,
  expires_at = excluded.expires_at, accepted_at = excluded.accepted_at, completed_at = excluded.completed_at, price = excluded.price,
  reward = excluded.reward, collateral = excluded.collateral, buyout = excluded.buyout, volume = excluded.volume, title = excluded.title,
  start_location_id = excluded.start_location_id, end_location_id = excluded.end_location_id, days_to_complete = excluded.days_to_complete`,
        params: [...params, owner], // the last ?: the owner of ownerLive
      }],
    };
  });
}

/**
 * `market.fail`: a contracts run that failed after its first page, persisted by the runner (the engine's own failure write is for page 1). Leaves
 * last_ok_at, data_as_of, pages and cursor alone. With `reauth`, the character's other kinds get the state too, due together.
 */
export function marketPagedFail(p: {
  owner: number; kind: 'contracts' | 'orders_history' | 'blueprints'; state: string; now: number; nextDueAt: number | null; errorCode: string; errorNote: string | null; fails: number;
  reauth: boolean;
}): WriteBatch {
  const statements: Statement[] = [{
    sql: `UPDATE sync_state SET state = ?1, last_try_at = ?2, next_due_at = COALESCE(?3, next_due_at), error_code = ?4, error_note = ?5, fails = ?6
 WHERE owner_char_id = ?7 AND kind = ?8 AND subject_id = ?7`,
    params: [p.state, p.now, p.nextDueAt, p.errorCode, p.errorNote, p.fails, p.owner, p.kind],
  }];
  if (p.reauth && p.nextDueAt !== null) {
    statements.push({
      sql: 'UPDATE sync_state SET state = ?1, next_due_at = ?2, error_code = ?3 WHERE owner_char_id = ?4 AND NOT (kind = ?5 AND subject_id = ?4)',
      params: [p.state, p.nextDueAt, p.errorCode, p.owner, p.kind],
    });
  }
  return { name: 'market.fail', statements };
}

/**
 * `market.orders_history`: the upsert of closed orders, one write per MARKET_CHUNK rows. History wins: ESI's fields and `state` replace what is
 * stored (a row the open list left `open` or `gone` becomes `expired` or `cancelled`). `first_seen_at` is kept, `last_seen_at` never goes backwards.
 * Rows go in only while the owner has a sync_state row. Nothing is deleted, nothing is marked gone.
 */
export function ordersHistoryUpserts(owner: number, rows: readonly OrderHistoryRec[], fetchedAt: number): WriteBatch[] {
  return chunks(rows).map(chunk => {
    const params: SqlValue[] = [];
    for (const r of chunk) {
      params.push(owner, owner, r.orderId, r.typeId, r.locationId, r.regionId, r.price, bit(r.isBuy), r.volumeRemain, r.volumeTotal, r.minVolume, r.range,
        r.duration, r.issuedAt, r.escrow, r.state, fetchedAt, fetchedAt, bit(r.isCorporation));
    }
    return {
      name: 'market.orders_history',
      statements: [{
        sql: `INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total,
  min_volume, order_range, duration, issued_at, escrow, state, first_seen_at, last_seen_at, is_corporation)
 SELECT * FROM (VALUES ${Array(chunk.length).fill(marks(ORDER_COLS)).join(',')}) WHERE ${ownerLive('?')}
 ON CONFLICT (owner_char_id, holder_id, order_id) DO UPDATE SET type_id = excluded.type_id, location_id = excluded.location_id,
  region_id = excluded.region_id, price = excluded.price, is_buy = excluded.is_buy, volume_remain = excluded.volume_remain,
  volume_total = excluded.volume_total, min_volume = excluded.min_volume, order_range = excluded.order_range, duration = excluded.duration,
  issued_at = excluded.issued_at, escrow = excluded.escrow, state = excluded.state,
  last_seen_at = max(market_order.last_seen_at, excluded.last_seen_at), is_corporation = excluded.is_corporation`,
        params: [...params, owner],
      }],
    };
  });
}
