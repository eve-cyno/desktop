// GENERATED from host/../packages/store-core/test/guard-run.ts by scripts/sync-shared.mjs: do not edit.
// Runs the guard table (guard-table.ts) against any Target-like factory and reports the rows whose code differs. Used by guard.test.ts
// (the fake and the engine under system Node) and, copied by sync-shared, by host/src/selftest-store.ts (the engine on the shipped runtime).
import { GUARD_ROWS, sqliteAtLeast } from './guard-table.gen';
import type { Row } from './guard-table.gen';

/** The part of a Target the runner needs (harness.ts has the full one; the host selftest brings its own engine target). */
export interface RunTarget {
  call(kind: 'migrate' | 'query' | 'write' | 'usage', p?: unknown): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }>;
  close(): Promise<void>;
}
/** True when a refusal text is the guard's: its own `guard:` prefix, or the authorizer's function denial. SQLite's bare `not authorized` (a disabled load_extension, say) is not the guard. */
export const isGuardRefusal = (msg: string): boolean => /^(statement \d+: )?guard:|not authorized to use function/.test(msg);
export interface Mismatch { id: string; mode: string; sql: string; want: string; got: string }

export async function runGroup(group: string, make: () => Promise<RunTarget>, sqliteVersion: string, seed: (t: RunTarget) => Promise<void>): Promise<Mismatch[]> {
  const bad: Mismatch[] = [];
  const t = await make();
  try {
    await seed(t);
    let version = 1;
    for (const row of GUARD_ROWS.filter(r => r.group === group && sqliteAtLeast(sqliteVersion, r.minSqlite))) {
      const out = await send(t, row, ++version);
      const got = out.ok ? 'ok' : out.code;
      const msg = out.ok ? '' : out.message;
      const wrongLayer = !out.ok && row.expect === 'bad_params' && row.layer === 'guard' && !isGuardRefusal(msg);
      if (got !== row.expect || wrongLayer) bad.push({ id: row.id, mode: row.mode, sql: row.sql.slice(0, 80), want: row.expect, got: out.ok ? 'ok' : `${out.code}${wrongLayer ? ' (not the guard)' : ''}: ${out.message.slice(0, 60)}` });
    }
  } finally { await t.close(); }
  return bad;
}

function send(t: RunTarget, row: Row, version: number) {
  if (row.mode === 'migrate') {
    const owned = [{ table: 'asset', column: 'owner_char_id' }, { table: 'fit', column: 'owner' }];
    return t.call('migrate', { version, statements: [row.sql], owned });
  }
  return t.call(row.mode, row.mode === 'query' ? { sql: row.sql, params: row.params } : { statements: [{ sql: row.sql, params: row.params }] });
}
