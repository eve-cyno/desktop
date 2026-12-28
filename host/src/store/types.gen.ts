// GENERATED from host/../packages/store-core/src/types.ts by scripts/sync-shared.mjs: do not edit.
// The `db` namespace types of plugin API 1.12.0. A local copy until packages/plugin-api carries them.
export type DbValue = null | number | string | Uint8Array;
export type DbParams = DbValue[] | Record<string, DbValue>;
export interface DbStatement { sql: string; params?: DbParams }
export interface DbOwned { table: string; column: string }
export type DbErrorCode = 'not_permitted' | 'bad_params' | 'not_found' | 'unavailable' | 'timeout' | 'rate_limited' | 'too_large' | 'service_conflict' | 'internal';
export interface MigrateParams { version: number; statements: (string | DbStatement)[]; owned: DbOwned[] }
export interface QueryParams { sql: string; params?: DbParams; limit?: number; keyset?: string[]; cursor?: string }
export interface WriteParams { statements: DbStatement[] }
export interface MigrateResult { ran: boolean; from: number; to: number }
export interface QueryResult { columns: string[]; rows: DbValue[][]; more: boolean; cursor: string | null }
export interface WriteResult { changes: number[]; lastInsertRowid: number | null }
export interface UsageResult { bytes: number; quotaBytes: number; fileBytes: number; quarantinedAt: number | null }
export interface DbNamespace {
  migrate(p: MigrateParams): Promise<MigrateResult>;
  query(p: QueryParams): Promise<QueryResult>;
  write(p: WriteParams): Promise<WriteResult>;
  usage(): Promise<UsageResult>;
}
