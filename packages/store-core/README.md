# store-core

Shared source of the plugin database ("store service", plugin API 1.12.0): the SQL guard (`src/guard.ts`), the engine (`src/engine.ts`) and the plugin-test fake (`src/fake.ts`). Facts about the process model, quota and Windows: `docs/platform-notes.md`, "Store service facts (API 1.12.0, 2026-11-04)".

The host wiring (store process, store host) is plugin API 1.12.0. Owner deletes, backup and restore are API 1.13.0; see `docs/platform-notes.md`, "Owner deletes facts (API 1.13.0, 2026-11-04)".

## Files

| File | Role |
|---|---|
| `src/guard.ts` | The guard: an authorizer policy by SQLite action code and mode (`query`, `write`, `migrate`, `host`; default deny), `runAs(mode)`, the function allow-list, the FTS5 option check, the small lexers (one statement per entry, trailing comments, leading byte order mark), and `PINNED`. No Electron or `node:sqlite` import, so it runs in the app's utility process and under the system Node. |
| `src/engine.ts` | The engine: open sequence (pragmas, quota, heap limits, `db.limits`), `migrate`, `query` (keyset cursor, 1 MiB cap), `write`, `usage`, quarantine, error mapping by primary code. Takes the `DatabaseSync` class as a parameter. |
| `src/fake.ts` | `createFakeDb({ quotaMB, now? })`: the engine over `:memory:` for plugin tests. |
| `src/types.ts` | Shared types. |
| `test/guard-table.ts` | The one guard table (G1-G20, with G21 as its own check). A row carries `minSqlite` when it needs a newer SQLite than the system Node has. |
| `test/guard-run.ts` | Runs the table against any target (the fake, the engine, the shipped host build). |
| `test/*.test.ts` | `guard`, `engine` (quota Q, keyset K, migrate M, recovery R rows) and `parity` (the fake and the engine disagree on no row, error prefixes included). |

The host does not import this package. `host/scripts/sync-shared.mjs` copies `guard.ts` and `engine.ts` into `host/src/store/*.gen.ts` (`--check` in the unit gate), so the shipped guard and the tested guard are one text. Edit the source here, never the `.gen.ts`.

## The guard layers

1. **Lexical refusals** before SQLite sees the text: `VACUUM` (by its first word) and `DROP TRIGGER`, more than one statement per entry, a trailing comment in keyset mode. The lexers skip what SQLite skips between tokens (a byte order mark, a vertical tab).
2. **Authorizer** by action code and mode, default deny. The mode belongs to each execution, not to the connection: every prepare and every step runs inside `runAs(mode)`, because SQLite also calls the authorizer while a statement runs (a pragma table function, a re-prepare after a schema change, FTS5 shadow tables). `READ` is an allow-list; names starting with `evecyno_` are the host's.
3. **Allow-lists:** functions (the pinned inventory minus the denied ones; `geopoly_*` and `rtree*` are out), FTS5 as the only virtual-table module (its `content`, `content_rowid`, `contentless_delete` and `contentless_unindexed` options refused), pragmas (introspection and a few read forms). A `DEFAULT` clause is prepared under the guard too, so a denied function cannot run from it.
4. **Connection settings:** a read-only second connection for `query`, `enableDefensive`, `trusted_schema=OFF`, `max_page_count` (the quota, set by the host at every open), and `db.limits`: `attach` 0, `length` 1 MiB, `column` 64, `sqlLength`, `vdbeOp` 500 000, `exprDepth` 200, `compoundSelect` 50, `functionArg` 64, `likePatternLength` 1000. A hard heap limit of 256 MiB and a soft one of 128 MiB are set once per process.
5. **Owned rows** at `migrate`: an owned ordinary table is `STRICT`, its owner column `INTEGER`, not generated, the first column of a non-partial index, and keeps its position; `UPDATE` of the owner column, `rowid`, `_rowid_` or `oid` is refused. The owned set lives in the host table `evecyno_owned`. `checkSchema()` also refuses triggers, foreign virtual tables and another plugin's id in a file.
6. **Refusals carry a prefix** the plugin sees in `message`: `guard:`, `sql:`, `statement:`, `cursor:`, `owned:`.

A refused statement is `bad_params`. A call past its time cap is `timeout` on the host: it kills the process, because `node:sqlite` has no interrupt. The fake has no time cap.

## Build and test

Run every test, build or stress command that can grow without bound in its own memory-capped scope:

    systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 <cmd>

Build (uses the app's TypeScript):

    node packages/store-core/scripts/build.mjs

System Node (the fake, plus the engine where its SQLite allows). Result on 2026-12-23: 103 tests, 102 pass, 1 skipped (G17):

    node --test 'packages/store-core/build/test/*.test.js'

Electron as Node, the shipped runtime (Electron 45.8.2, Node 24.24.0, SQLite 3.54.1). Result on 2026-12-23: 103 pass:

    ELECTRON_RUN_AS_NODE=1 host/node_modules/electron/dist/electron --test 'packages/store-core/build/test/*.test.js'

`host/src/selftest-store.ts` (`npm run test:selftest-store` in `host/`) runs the guard table and this suite on the shipped engine; `test.sh` and `test.ps1` build the package first. System Node 22 has no `setAuthorizer`, so `test.ps1` runs the suite under Electron as Node; the fake throws `store fake needs Node 24 with node:sqlite setAuthorizer` on a Node without it instead of running unguarded.

**Why Electron as Node.** The system Node's SQLite differs from the app's. G17 (an unindexed sort past the heap limit) needs a SQLite that counts its heap; the system Node builds it with `DEFAULT_MEMSTATUS=0`, where `hard_heap_limit` does nothing, so G17 is skipped there. G15 (`printf` under a 1 MiB length limit) needs 3.53.0. A row that needs a newer SQLite prints `SKIP`, never `PASS`.

## G21: the pin

`PINNED` in `src/guard.ts` holds `sqlite_version()`, `pragma_compile_options`, `pragma_module_list` and `pragma_function_list` of the shipped runtime. G21 compares them on the shipped engine and fails when they differ. It ignores the platform's mutex option (`MUTEX_PTHREADS` on Linux, `MUTEX_W32` on Windows). After an Electron update that changes SQLite:

1. Read the SQLite release notes and CVE list between the pinned and the new version.
2. Print the four inventories under Electron as Node and update `PINNED`.
3. Review every new function and module: a function is allowed unless the deny list names it, so decide on each one.
4. Run the suite and `--test=store` on both platforms.

## The fake

`createFakeDb` returns a `DbNamespace` over `new DatabaseSync(':memory:')` with the same guard, `runAs`, limits, caps, keyset, owned-shape rules, error codes and message prefixes. Differences from the host: one connection with `PRAGMA query_only=1` during `query` in place of the read-only file; no time cap (the `slow()` hook makes the next call fail `timeout`); no real WAL; no reply port. Test hooks: `ownerDelete(ids)` and `ownedWipe()` (foreign keys off and the FTS5 predicate), `damage()` (the next call is `unavailable`, then an empty database and `quarantinedAt`), `down(n)` (the next n calls are `unavailable`).

Plugin tests import it by relative path under their own Node 24 (SQLite 3.51.3 on Node 24.15 has the API it needs).

## Fuzzing

The fuzzer is a throwaway script outside the repo. It builds token-grammar SQL (the guard keywords included) in all three modes against the shipped engine under Electron as Node, in a capped scope, with a child that is respawned. Oracles after each statement: no file created outside the run's directory (`SQLITE_TMPDIR` watched, no `etilqs_` descriptor), no other plugin's file touched, the pragma state and the host tables unchanged, no trigger, virtual table or temp object in the schema, no write in `query` mode, no canary leak, no statement with a forbidden first keyword accepted, no throw that is not a `StoreError`, RSS and descriptor growth, and slow calls (a watchdog kills them and records them as slow). Each fix it produced has a row in the guard table. A cap kill is a finding, not noise.

## Known limits

The open check has known gaps (low severity). They apply only to database files that a hand-crafted `writable_schema` edit produced; no plugin can write such a file.
- A comment between the keywords (`CREATE/**/TABLE`, `CREATE--x` + newline + `TABLE`, `VIRTUAL/**/TABLE`) bypasses the open check, which reads the schema by regular expression.
- Tables named `sqlite_*` are skipped by the definition check, yet they are readable.
- The definitions of the host tables are not checked, only their column names.
- At the first open of a session `quick_check` runs before the schema check, so a crafted CHECK with a denied function is evaluated first.

Planned fix: read the table kind from `pragma_table_list.type`, check `sqlite_*` tables, compare the host tables' `sql` with the exact text, and run the schema check before `quick_check`.
