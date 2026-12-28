// Every SQL text of the wallet area: the balance, the journal and the transactions (`wallet`, `journal`, `txn`) and the
// failure writes of the paged runs. The history skip counter is in memory (sync/valuepoint.ts noteHistorySkip).
// A character's own wallet is holder = owner, division 1 (the corporation divisions are a later holder kind).
// Every INSERT carries the owner-exists guard (queries.ts ownerLive): a run that ends after its owner was deleted writes nothing back.
import type { SqlValue } from '../ports.js';
import { ownerLive, type NamedQuery, type Statement, type WriteBatch } from './queries.js';

export const OWN_DIVISION = 1;
/** Rows per write: a page of ESI's 2500 rows goes in several writes, each well under the store's write cap. An upsert needs no transaction across them. */
export const HISTORY_CHUNK = 500;

export interface JournalRow {
  id: number; at: number; refType: string; amount: number | null; balance: number | null; description: string | null; reason: string | null;
  contextId: number | null; contextType: string | null; firstPartyId: number | null; secondPartyId: number | null; tax: number | null; taxReceiverId: number | null;
}
export interface TxnRow {
  id: number; at: number; typeId: number; quantity: number; unitPrice: number; clientId: number | null; locationId: number | null;
  isBuy: boolean; isPersonal: boolean | null; journalRefId: number | null;
}

/** `wallet.balance`: the balance upsert; `asOf` is the answer's Last-Modified (else its fetch time). */
export function walletUpsert(owner: number, balance: number, asOf: number): WriteBatch {
  return {
    name: 'wallet.balance',
    statements: [{
      sql: `INSERT INTO wallet (owner_char_id, holder_id, division, balance, as_of) SELECT ?1, ?1, ?2, ?3, ?4 WHERE ${ownerLive('?1')}
 ON CONFLICT (owner_char_id, holder_id, division) DO UPDATE SET balance = excluded.balance, as_of = excluded.as_of`,
      params: [owner, OWN_DIVISION, balance, asOf],
    }],
  };
}

const JOURNAL_COLS = 16;
const TXN_COLS = 13;
const marks = (n: number): string => `(${Array(n).fill('?').join(',')})`;

/** `wallet.journal`: the upsert of journal rows, one write per HISTORY_CHUNK rows. */
export function journalUpserts(owner: number, rows: JournalRow[]): WriteBatch[] {
  const out: WriteBatch[] = [];
  for (let i = 0; i < rows.length; i += HISTORY_CHUNK) {
    const chunk = rows.slice(i, i + HISTORY_CHUNK);
    const params: SqlValue[] = [];
    for (const r of chunk) {
      params.push(owner, owner, OWN_DIVISION, r.id, r.at, r.refType, r.amount, r.balance, r.description, r.reason, r.contextId, r.contextType,
        r.firstPartyId, r.secondPartyId, r.tax, r.taxReceiverId);
    }
    out.push({
      name: 'wallet.journal',
      statements: [{
        sql: `INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type, amount, balance, description, reason, context_id, context_type,
  first_party_id, second_party_id, tax, tax_receiver_id) SELECT * FROM (VALUES ${Array(chunk.length).fill(marks(JOURNAL_COLS)).join(',')})
 WHERE ${ownerLive('?')}
 ON CONFLICT (owner_char_id, holder_id, division, id) DO UPDATE SET at = excluded.at, ref_type = excluded.ref_type, amount = excluded.amount,
  balance = excluded.balance, description = excluded.description, reason = excluded.reason, context_id = excluded.context_id,
  context_type = excluded.context_type, first_party_id = excluded.first_party_id, second_party_id = excluded.second_party_id, tax = excluded.tax,
  tax_receiver_id = excluded.tax_receiver_id`,
        params: [...params, owner], // the last ?: the owner of ownerLive
      }],
    });
  }
  return out;
}

/**
 * `wallet.txn`: the upsert of transaction rows, one write per HISTORY_CHUNK rows. Every write also sets `sync_state.cursor` of the job to
 * `resumeFrom` (the from_id the walk goes on with): a cursor that is not NULL says a walk has not reached its end.
 */
export function txnUpserts(owner: number, rows: TxnRow[], resumeFrom: number): WriteBatch[] {
  const out: WriteBatch[] = [];
  for (let i = 0; i < rows.length; i += HISTORY_CHUNK) {
    const chunk = rows.slice(i, i + HISTORY_CHUNK);
    const params: SqlValue[] = [];
    for (const r of chunk) {
      params.push(owner, owner, OWN_DIVISION, r.id, r.at, r.typeId, r.quantity, r.unitPrice, r.clientId, r.locationId, r.isBuy ? 1 : 0,
        r.isPersonal === null ? null : r.isPersonal ? 1 : 0, r.journalRefId);
    }
    out.push({
      name: 'wallet.txn',
      statements: [
        {
          sql: `INSERT INTO txn (owner_char_id, holder_id, division, id, at, type_id, quantity, unit_price, client_id, location_id, is_buy, is_personal,
  journal_ref_id) SELECT * FROM (VALUES ${Array(chunk.length).fill(marks(TXN_COLS)).join(',')}) WHERE ${ownerLive('?')}
 ON CONFLICT (owner_char_id, holder_id, division, id) DO UPDATE SET at = excluded.at, type_id = excluded.type_id, quantity = excluded.quantity,
  unit_price = excluded.unit_price, client_id = excluded.client_id, location_id = excluded.location_id, is_buy = excluded.is_buy,
  is_personal = excluded.is_personal, journal_ref_id = excluded.journal_ref_id`,
          params: [...params, owner], // the last ?: the owner of ownerLive
        },
        {
          sql: "UPDATE sync_state SET cursor = ?1 WHERE owner_char_id = ?2 AND kind = 'transactions' AND subject_id = ?2",
          params: [resumeFrom, owner],
        },
      ],
    });
  }
  return out;
}

/** `wallet.txn.known`: how many of `ids` are stored (one row, one column). The ids travel as one JSON array. */
export function knownTxnCount(owner: number, ids: number[]): NamedQuery {
  return {
    name: 'wallet.txn.known',
    sql: `SELECT count(*) FROM txn WHERE owner_char_id = ?1 AND holder_id = ?1 AND division = ?2 AND id IN (SELECT value FROM json_each(?3))`,
    params: [owner, OWN_DIVISION, JSON.stringify(ids)],
  };
}

/**
 * `wallet.fail`: a paged run (journal, transactions) that failed after its first page, persisted by the runner (the engine's own failure write is
 * for page 1). Leaves last_ok_at, data_as_of, pages and cursor alone. With `reauth`, the character's other kinds get the state too, due together.
 */
export function pagedFail(p: {
  owner: number; kind: 'journal' | 'transactions'; state: string; now: number; nextDueAt: number | null; errorCode: string; errorNote: string | null; fails: number;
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
  return { name: 'wallet.fail', statements };
}
