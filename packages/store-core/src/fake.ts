// The plugin-test fake: the engine of engine.ts over `:memory:` with the same guard, caps, keyset, owned-shape rules and
// error codes. Differences (README): one connection, with `query_only` set during a query in place of the read-only file; no time cap (the `slow()`
// hook makes the next call fail `timeout`); no real WAL; no reply port.
import { DatabaseSync } from 'node:sqlite';
import { StoreError, openEngine, reasonCode } from './engine.js';
import type { Engine } from './engine.js';
import type { DbErrorCode, DbNamespace, MigrateParams, QueryParams, UsageResult, WriteParams } from './types.js';

export interface FakeDb extends DbNamespace {
  /** Deletes the rows of the given owners from every owned table, foreign keys off, FTS5 predicate included. */
  ownerDelete(ids: number[]): Promise<void>;
  ownerKeep(keep: number[]): Promise<void>;
  ownedWipe(): Promise<void>;
  /** The next call fails `unavailable`, then the database is empty and `quarantinedAt` is set. */
  damage(): void;
  /** How often the plugin called `backup()` and `restore()`: the fake has no dialog and no file, so both resolve `true` and change nothing. */
  backup(): Promise<boolean>;
  restore(): Promise<boolean>;
  readonly backups: { backup: number; restore: number };
  /** The next `n` calls fail `unavailable`. */
  down(n: number): void;
  /** The next call fails `timeout`. */
  slow(): void;
}

const fail = (code: DbErrorCode, message: string): Error => Object.assign(new Error(message), { code });

export function createFakeDb(o: { quotaMB: number; now?: () => number }): FakeDb {
  if (typeof (DatabaseSync.prototype as { setAuthorizer?: unknown }).setAuthorizer !== 'function') {
    throw new Error('store fake needs Node 24 with node:sqlite setAuthorizer');
  }
  const now = o.now ?? Date.now;
  const open = (): Engine => openEngine({ DatabaseSync, file: ':memory:', pluginId: 'dev.evecyno.fake', quotaPages: o.quotaMB * 256, firstInSession: false, now });
  let eng = open();
  let downCalls = 0, damaged = false, slow = false;
  let quarantinedAt: number | null = null;
  const backups = { backup: 0, restore: 0 };

  const call = async <T>(fn: (e: Engine) => Promise<T> | T): Promise<T> => {
    if (damaged) { damaged = false; eng.close(); eng = open(); quarantinedAt = now(); throw fail('unavailable', 'the database was damaged and was replaced'); }
    if (downCalls > 0) { downCalls--; throw fail('unavailable', 'the database is not available'); }
    if (slow) { slow = false; throw fail('timeout', 'the statement ran longer than the time cap'); }
    try { return await fn(eng); } catch (e) {
      if (e instanceof StoreError) throw fail(reasonCode(e.reason), e.detail ?? e.reason);
      throw e;
    }
  };

  return {
    migrate: (p: MigrateParams) => call(e => e.migrate(p)),
    query: (p: QueryParams) => call(e => e.query(p)),
    write: (p: WriteParams) => call(e => e.write(p)),
    usage: () => call(async (e): Promise<UsageResult> => ({ ...(await e.usage()), quarantinedAt })),
    ownerDelete: ids => call(e => {
      if (!Array.isArray(ids) || ids.some(i => !Number.isSafeInteger(i))) throw new StoreError('bad_params', 'ownerDelete: character ids are safe integers');
      e.ownerDelete(ids);
    }),
    ownerKeep: keep => call(e => {
      if (!Array.isArray(keep) || keep.length === 0 || keep.some(i => !Number.isSafeInteger(i))) throw new StoreError('bad_params', 'ownerKeep: character ids are safe integers');
      e.ownerKeep(keep);
    }),
    ownedWipe: () => call(e => e.ownedWipe()),
    backup: () => call(() => { backups.backup++; return true; }),
    restore: () => call(() => { backups.restore++; return true; }),
    backups,
    damage: () => { damaged = true; },
    down: n => { downCalls = n; },
    slow: () => { slow = true; },
  };
}
