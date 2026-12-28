// Every SQL text of the corporation area: the link of a character to its corporation, the reader flag, the
// division names and corporation wallets, and the deletes of a corporation's rows in every holder table.
//
// A corporation holder is `holder_id` = the corporation id of a `corp_link` row of the owner. Tables with a `holder_kind` (`asset`, `asset_stage`,
// `value_point`) say `corp`; `item_name`, `node_total`, `market_order`, `industry_job`, `wallet` and `corp_division` have none, so a corporation row is told from
// a personal one by `holder_id <> owner_char_id` (a personal row is `holder_id = owner_char_id`). Corporation ids and character ids do not overlap in practice.
// Every INSERT carries the owner-exists guard (queries.ts ownerLive).
import type { SqlValue } from '../ports.js';
import { ownerLive, type NamedQuery, type Statement, type WriteBatch } from './queries.js';

/** The job kinds of a reader's corporation reads (their `sync_state` rows carry the corporation id as `subject_id`). */
export const CORP_JOB_KINDS = ['corp_assets', 'corp_asset_names', 'corp_divisions', 'corp_orders', 'corp_jobs', 'corp_wallets', 'corp_blueprints'] as const;
const CORP_JOB_KINDS_SQL = CORP_JOB_KINDS.map((k) => `'${k}'`).join(', ');

/**
 * The deletes of a corporation's rows in every holder table. `exceptOwner`: keep that owner's rows (a reader's run replaces the other
 * owners'); null: any owner (Clear its data, a revoke of the reader). The `asset_stage` rows of the corporation go too.
 */
export function corpHolderDeletes(corporationId: number, exceptOwner: number | null, onlyIf = ''): Statement[] {
  const keep = (exceptOwner === null ? '' : ' AND owner_char_id <> ?2') + onlyIf;
  const params: SqlValue[] = exceptOwner === null ? [corporationId] : [corporationId, exceptOwner];
  const byKind = (table: string): Statement => ({ sql: `DELETE FROM ${table} WHERE holder_kind = 'corp' AND holder_id = ?1${keep}`, params });
  const byId = (table: string): Statement => ({ sql: `DELETE FROM ${table} WHERE holder_id = ?1 AND holder_id <> owner_char_id${keep}`, params });
  return [
    byKind('asset'), byKind('asset_stage'), byKind('value_point'), byKind('blueprint'),
    byId('item_name'), byId('node_total'), byId('market_order'), byId('industry_job'), byId('wallet'),
    { sql: `DELETE FROM corp_division WHERE corporation_id = ?1${keep}`, params },
  ];
}

/**
 * The `sync_state` rows of the corporation kinds of a corporation, of any owner but `exceptOwner` (null: all). A `no_role` row is kept when `keepNoRole` (it is the 6 h
 * memory of a 403). `protect`: one more row to keep, the job that is running and about to record its own 403.
 */
export function corpJobRowDeletes(corporationId: number, exceptOwner: number | null, keepNoRole: boolean, protect?: { owner: number; kind: string }, onlyIf = ''): Statement {
  const params: SqlValue[] = exceptOwner === null ? [corporationId] : [corporationId, exceptOwner];
  const keep = exceptOwner === null ? '' : ' AND owner_char_id <> ?2';
  const role = keepNoRole ? " AND state <> 'no_role'" : '';
  let prot = '';
  if (protect) { params.push(protect.owner, protect.kind); prot = ` AND NOT (owner_char_id = ?${params.length - 1} AND kind = ?${params.length})`; }
  return { sql: `DELETE FROM sync_state WHERE kind IN (${CORP_JOB_KINDS_SQL}) AND subject_id = ?1${keep}${role}${prot}${onlyIf}`, params };
}

/** The deletes of one owner's rows of a corporation, in every holder table, with that owner's corporation jobs: the corporation a character left (its link names another). */
export function corpOwnerDeletes(owner: number, corporationId: number): Statement[] {
  const params: SqlValue[] = [corporationId, owner];
  const byKind = (table: string): Statement => ({ sql: `DELETE FROM ${table} WHERE holder_kind = 'corp' AND holder_id = ?1 AND owner_char_id = ?2`, params });
  const byId = (table: string): Statement => ({ sql: `DELETE FROM ${table} WHERE holder_id = ?1 AND holder_id <> owner_char_id AND owner_char_id = ?2`, params });
  return [
    byKind('asset'), byKind('asset_stage'), byKind('value_point'), byKind('blueprint'),
    byId('item_name'), byId('node_total'), byId('market_order'), byId('industry_job'), byId('wallet'),
    { sql: 'DELETE FROM corp_division WHERE corporation_id = ?1 AND owner_char_id = ?2', params },
    { sql: `DELETE FROM sync_state WHERE kind IN (${CORP_JOB_KINDS_SQL}) AND subject_id = ?1 AND owner_char_id = ?2`, params },
  ];
}

/**
 * `corp.clear` (Clear its data): one write that deletes a corporation's rows in every holder table and its corporation job rows (`no_role` memory included),
 * whoever owns them. The links (`corp_link`) are the characters' own and stay; the next `roles` run of an enabled character gives the reader its jobs again.
 */
export function corpClear(corporationId: number): WriteBatch {
  return { name: 'corp.clear', statements: [...corpHolderDeletes(corporationId, null), corpJobRowDeletes(corporationId, null, false)] };
}

/** `corp.refused`: the (corporation, owner) pairs whose corporation read answered a real 403 and whose `no_role` row is still within its window (`subject` null: every corporation). A `no_role` from the roles alone (error_code `roles`) is no refusal. */
export function refusedQuery(subject: number | null, now: number): NamedQuery {
  return {
    name: 'corp.refused',
    sql: `SELECT DISTINCT subject_id, owner_char_id FROM sync_state WHERE kind IN (${CORP_JOB_KINDS_SQL}) AND state = 'no_role' AND error_code = '403' AND next_due_at > ?1${subject === null ? '' : ' AND subject_id = ?2'}`,
    params: subject === null ? [now] : [now, subject], keyset: ['subject_id', 'owner_char_id'],
  };
}

/** `corp.rolesStates`: the state of every character's `roles` job, read from `sync_state` itself (a character with no link still has one). */
export function rolesStatesQuery(): NamedQuery {
  return { name: 'corp.rolesStates', sql: "SELECT owner_char_id, state FROM sync_state WHERE kind = 'roles' AND subject_id = owner_char_id", params: [], keyset: ['owner_char_id'] };
}

// ---- the link (char_public) and the roles (roles)
export interface LinkRow { ownerCharId: number; corporationId: number; isReader: boolean; roles: string[] | null; rolesState: string }

/** `corp.links`: every link with the state of its owner's `roles` job (a character without a `roles` row reads `never`). */
export function linksQuery(): NamedQuery {
  return {
    name: 'corp.links',
    sql: `SELECT l.owner_char_id, l.corporation_id, l.is_reader, l.roles, COALESCE(s.state, 'never')
 FROM corp_link l LEFT JOIN sync_state s ON s.owner_char_id = l.owner_char_id AND s.kind = 'roles' AND s.subject_id = l.owner_char_id`,
    params: [], keyset: ['owner_char_id', 'corporation_id'],
  };
}

/** One row of `corp.links`; unparsable roles read as null (not known). */
export function linkFromRow(r: readonly SqlValue[]): LinkRow {
  let roles: string[] | null = null;
  if (typeof r[3] === 'string') {
    try {
      const v: unknown = JSON.parse(r[3]);
      if (Array.isArray(v) && v.every((x) => typeof x === 'string')) roles = v as string[];
    } catch { /* not known */ }
  }
  return { ownerCharId: Number(r[0]), corporationId: Number(r[1]), isReader: Number(r[2]) !== 0, roles, rolesState: String(r[4]) };
}

/**
 * `corp.link`: the character's corporation. A link to another corporation is removed (a character is in one corporation); the same corporation keeps its roles
 * and reader flag. The corporation the character left loses the character's rows (it may have been the reader): the caller clears them (queries-corp clearOwnerCorp).
 */
export function linkWrite(owner: number, corporationId: number): WriteBatch {
  return {
    name: 'corp.link',
    statements: [
      { sql: 'DELETE FROM corp_link WHERE owner_char_id = ?1 AND corporation_id <> ?2', params: [owner, corporationId] },
      { sql: `INSERT INTO corp_link (owner_char_id, corporation_id) SELECT ?1, ?2 WHERE ${ownerLive('?1')} ON CONFLICT (owner_char_id, corporation_id) DO NOTHING`, params: [owner, corporationId] },
    ],
  };
}

/** `corp.roles`: the roles of the character as ESI sent them (JSON), when they were read. */
export function rolesWrite(owner: number, roles: readonly string[], at: number): WriteBatch {
  return {
    name: 'corp.roles',
    statements: [{ sql: 'UPDATE corp_link SET roles = ?1, roles_checked_at = ?2 WHERE owner_char_id = ?3', params: [JSON.stringify(roles), at, owner] }],
  };
}

/**
 * The corporation holders an owner has rows for, in any holder table or in its corporation job rows, that its links no longer name (it left the corporation):
 * (owner, corporation) pairs to clear. A reader whose roles hold no asset right (an Accountant, a Trader, a Factory_Manager) has no `asset` rows, so every table counts.
 */
export function orphanHoldersQuery(): NamedQuery {
  const kinded = ['asset', 'asset_stage', 'value_point', 'blueprint'].map((t) => `SELECT owner_char_id, holder_id FROM ${t} WHERE holder_kind = 'corp'`);
  const plain = ['item_name', 'node_total', 'market_order', 'industry_job', 'wallet'].map((t) => `SELECT owner_char_id, holder_id FROM ${t} WHERE holder_id <> owner_char_id`);
  const sources = [
    ...kinded, ...plain, 'SELECT owner_char_id, corporation_id AS holder_id FROM corp_division',
    `SELECT owner_char_id, subject_id AS holder_id FROM sync_state WHERE kind IN (${CORP_JOB_KINDS_SQL})`,
  ];
  return {
    name: 'corp.orphans',
    sql: `SELECT DISTINCT o.owner_char_id, o.holder_id FROM (${sources.join(' UNION ')}) o
 WHERE NOT EXISTS (SELECT 1 FROM corp_link l WHERE l.owner_char_id = o.owner_char_id AND l.corporation_id = o.holder_id)`,
    params: [], keyset: ['owner_char_id', 'holder_id'],
  };
}

/**
 * `corp.reconcile`: the reader flags of a corporation and the sync rows of its reader. `reader` null leaves the flags alone. The reader gets one `sync_state` row per
 * corporation kind (`INSERT OR IGNORE`, due at `now`); other owners' rows of these kinds go, except a `no_role` row (the memory of a 403).
 * `expected`: the reader the caller read before choosing (null: none). The write applies only while the stored reader is still that one, so a hand-over made
 * meanwhile by another run (a failover) is never overwritten with the older choice; every statement after the flag update also needs the flag to be set for `reader`.
 */
export function readerWrite(corporationId: number, reader: number | null, now: number, protect?: { owner: number; kind: string }, expected?: number | null): WriteBatch {
  const statements: Statement[] = [];
  if (reader !== null) {
    const id = (n: number): number => Math.trunc(Number(n));
    const cond = expected === undefined ? '' : ` AND COALESCE((SELECT owner_char_id FROM corp_link WHERE corporation_id = ?1 AND is_reader = 1), 0) = ${expected === null ? 0 : id(expected)}`;
    statements.push({ sql: `UPDATE corp_link SET is_reader = CASE WHEN owner_char_id = ?2 THEN 1 ELSE 0 END WHERE corporation_id = ?1${cond}`, params: [corporationId, reader] });
    const set = `EXISTS (SELECT 1 FROM corp_link WHERE corporation_id = ${id(corporationId)} AND owner_char_id = ${id(reader)} AND is_reader = 1)`;
    for (const kind of CORP_JOB_KINDS) {
      statements.push({
        sql: `INSERT OR IGNORE INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) SELECT ?1, ?2, ?3, 'never', ?4 WHERE ${ownerLive('?1')} AND ${set}`,
        params: [reader, kind, corporationId, now],
      });
    }
    statements.push(corpJobRowDeletes(corporationId, reader, true, protect, expected === undefined ? '' : ` AND ${set}`));
    // A change of reader deletes the other owners' rows in every holder table, so a new reader that gets no_role for a kind leaves nothing of the old one's behind
    statements.push(...corpHolderDeletes(corporationId, reader, expected === undefined ? '' : ` AND ${set}`));
  }
  return { name: 'corp.reconcile', statements };
}

// ---- divisions and wallets
export interface DivisionRec { kind: 'hangar' | 'wallet'; division: number; name: string | null }

/** `corp.divisions`: the divisions of a corporation replace what was stored, in one write; other owners' rows go. */
export function divisionsReplace(owner: number, corporationId: number, rows: readonly DivisionRec[]): WriteBatch {
  const statements: Statement[] = [
    { sql: 'DELETE FROM corp_division WHERE corporation_id = ?1', params: [corporationId] },
  ];
  for (const r of rows) {
    statements.push({
      sql: `INSERT INTO corp_division (owner_char_id, corporation_id, kind, division, name) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${ownerLive('?1')}`,
      params: [owner, corporationId, r.kind, r.division, r.name],
    });
  }
  return { name: 'corp.divisions', statements };
}

export interface WalletRec { division: number; balance: number }

/** `corp.wallets`: the wallet divisions of a corporation (`wallet`, holder = the corporation); a division ESI no longer lists goes; other owners' rows go. */
export function walletsReplace(owner: number, corporationId: number, rows: readonly WalletRec[], asOf: number): WriteBatch {
  const statements: Statement[] = [
    { sql: 'DELETE FROM wallet WHERE holder_id = ?1 AND holder_id <> owner_char_id AND owner_char_id <> ?2', params: [corporationId, owner] },
    { sql: 'DELETE FROM wallet WHERE owner_char_id = ?1 AND holder_id = ?2 AND division NOT IN (SELECT value FROM json_each(?3))', params: [owner, corporationId, JSON.stringify(rows.map((r) => r.division))] },
  ];
  for (const r of rows) {
    statements.push({
      sql: `INSERT INTO wallet (owner_char_id, holder_id, division, balance, as_of) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${ownerLive('?1')}
 ON CONFLICT (owner_char_id, holder_id, division) DO UPDATE SET balance = excluded.balance, as_of = excluded.as_of`,
      params: [owner, corporationId, r.division, r.balance, asOf],
    });
  }
  return { name: 'corp.wallets', statements };
}

/** One holder table's rows of a corporation owned by anyone but `owner` (a reader's run replaces them). `market_order` and `industry_job` have no holder kind. */
export function corpOthersDelete(table: 'market_order' | 'industry_job', corporationId: number, owner: number): Statement {
  return { sql: `DELETE FROM ${table} WHERE holder_id = ?1 AND holder_id <> owner_char_id AND owner_char_id <> ?2`, params: [corporationId, owner] };
}

// ---- reads of the views: names, divisions and the time of the last good read, per corporation
/** `corp.names`: the name of every corporation an owner has a row for (`entity_name`, category `corporation`); several owners may hold the same id. */
export function corpNamesQuery(): NamedQuery {
  return { name: 'corp.names', sql: "SELECT entity_id, owner_char_id, name FROM entity_name WHERE category = 'corporation'", params: [], keyset: ['entity_id', 'owner_char_id'] };
}

/** `corp.dataAt`: the corporation kinds that have read once: (corporation, owner, kind, time of the last good read, state of the row now). */
export function corpDataQuery(): NamedQuery {
  return {
    name: 'corp.dataAt',
    sql: `SELECT subject_id, owner_char_id, kind, last_ok_at, state FROM sync_state WHERE kind IN (${CORP_JOB_KINDS_SQL}) AND last_ok_at IS NOT NULL`,
    params: [], keyset: ['subject_id', 'owner_char_id', 'kind'],
  };
}

/** `corp.divisionNames`: every division of every corporation: (corporation, kind, division, name or null). The reader's rows are the only ones left. */
export function divisionNamesQuery(): NamedQuery {
  return { name: 'corp.divisionNames', sql: 'SELECT corporation_id, kind, division, name, owner_char_id FROM corp_division', params: [], keyset: ['corporation_id', 'owner_char_id', 'kind', 'division'] };
}
