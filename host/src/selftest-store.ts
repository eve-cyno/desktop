// Self-test of the plugin database engine on the SHIPPED runtime:
//   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron dist/selftest-store.js        (npm run test:selftest-store)
// The engine and guard run here as the host's copies (store/*.gen.ts, from packages/store-core); the app's SQLite is newer than the system
// Node's, so G21 (the pinned inventories) and the engine areas Q, K, M and R are judged on this runtime. System Node runs only the fake.
// The G17 heap check needs a SQLite with memory accounting, so it runs here (and is skipped under system Node).
import { fork, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HOST_API } from './manifest';
import { PINNED } from './store/guard.gen';
import { StoreError, openEngine, reasonCode } from './store/engine.gen';
import { GROUPS } from './store/guard-table.gen';
import { runGroup } from './store/guard-run.gen';
import type { RunTarget } from './store/guard-run.gen';
import { StoreHost } from './storehost';
import { selftest } from './selfcheck';

const BASE = [
  'CREATE TABLE asset (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, item_id INTEGER NOT NULL, type_id INTEGER NOT NULL, qty INTEGER NOT NULL, note BLOB, PRIMARY KEY (owner_char_id, holder_id, item_id)) STRICT',
  'CREATE TABLE fit (id INTEGER PRIMARY KEY, owner INTEGER, name TEXT, data BLOB) STRICT', 'CREATE INDEX fit_owner ON fit(owner)',
  'CREATE TABLE local_t (id INTEGER PRIMARY KEY, v TEXT)', 'CREATE VIEW v_asset AS SELECT item_id, qty FROM asset', 'CREATE VIRTUAL TABLE doc USING fts5(body)',
  'CREATE TABLE seq_t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)',
];
const OWNED = [{ table: 'asset', column: 'owner_char_id' }, { table: 'fit', column: 'owner' }];

/** An engine on a temporary file, as RunTarget: errors are the API code the engine's reason maps to. */
function engineTarget(): RunTarget {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selftest-store-'));
  const eng = openEngine({ DatabaseSync, file: path.join(dir, 'main.sqlite'), pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
  return {
    async call(kind, p) {
      try { return { ok: true, result: await (kind === 'usage' ? eng.usage() : (eng[kind] as (x: unknown) => Promise<unknown>)(p)) }; } catch (e) {
        if (e instanceof StoreError) return { ok: false, code: reasonCode(e.reason), message: e.detail ?? e.reason };
        throw e;
      }
    },
    async close() { try { eng.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); } },
  };
}
const seed = async (t: RunTarget): Promise<void> => {
  const r = await t.call('migrate', { version: 1, statements: BASE, owned: OWNED });
  if (!r.ok) throw new Error(`seed: ${r.code} ${r.message}`);
};

/** G21 compile-option compare: the options that name the platform's mutex or OS layer are left out of both sides; every other option stays pinned. */
function sameCompileOptions(pinned: readonly string[], actual: readonly string[]): boolean {
  const platform = (o: string): boolean => /^MUTEX_(PTHREADS|W32|NOOP|UNIX|OTHERS)$/.test(o);   // Windows reports MUTEX_W32, Linux MUTEX_PTHREADS
  const a = pinned.filter(o => !platform(o)).sort(), b = actual.filter(o => !platform(o)).sort();
  return a.length === b.length && a.every((x, i) => x === b[i]);
}


/**
 * StoreHost over the real store-proc, forked as a plain child (the stand-in for the utility process: no reply ports, so the process answers main with
 * `{op:'result'}`). A damaged file is set aside, the process ends, main starts another, and a second damage must close the store and leave the first kept copy.
 */
async function quarantineAcrossRespawn(): Promise<string> {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'selftest-store-proc-'));
  const id = 'dev.evecyno.q', db = path.join(ud, 'plugins', id, 'db');
  fs.mkdirSync(db, { recursive: true });
  const logs: string[] = [], notices: string[] = [];
  const results: unknown[] = [];
  const host = new StoreHost({
    spawn: () => {
      const c = fork(path.join(__dirname, 'store-proc.js'), [], { cwd: db, execPath: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1', EVECYNO_STORE: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      c.on('error', () => undefined);
      c.on('message', m => { const r = m as { op?: string; result?: unknown }; if (r.op === 'result') results.push(r.result); });
      return { postMessage: (m: unknown) => { c.send(m as never); }, on: (ev: string, fn: (...a: any[]) => void) => { c.on(ev, fn); }, kill: () => c.kill() };
    },
    timers: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t as NodeJS.Timeout) }, now: () => Date.now(),
    makePorts: () => ({ forProc: null, forPreload: null }), sendToPage: () => undefined, notice: (_id, k) => { notices.push(k); }, log: c => { logs.push(c); },
  });
  let n = 0;
  const call = (kind: 'migrate' | 'query' | 'usage', p?: unknown): Promise<string> =>
    host.call({ pluginId: id, quotaMB: 8, page: 1, id: ++n, kind, p, bytes: 10 }).then(() => 'ok', (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
  const corrupt = (): void => { const f = path.join(db, 'main.sqlite'); for (const x of ['-wal', '-shm']) fs.rmSync(f + x, { force: true }); const fd = fs.openSync(f, 'r+'); fs.writeSync(fd, Buffer.alloc(200, 0x78), 0, 200, 0); fs.closeSync(fd); };
  const kept = (): string[] => fs.readdirSync(db).filter(f => f.includes('.corrupt-') && !f.endsWith('-wal')).sort();
  const MIGRATE = { version: 1, statements: [{ sql: 'CREATE TABLE t (a INTEGER) STRICT' }], owned: [] };
  try {
    if (await call('migrate', MIGRATE) !== 'ok') return 'the first migrate failed';
    await host.close(id);
    corrupt();
    const first = await call('query', { sql: 'select count(*) from t' });
    if (!/unavailable: .*damaged and was replaced/.test(first)) return `the first damage gave ${first}`;
    const copy = kept();
    if (copy.length !== 1) return `${copy.length} kept copies after the first damage`;
    await host.close(id);                                  // idle close, a crash or a stop: another process comes
    if (await call('usage') !== 'ok' || (results.at(-1) as { quarantinedAt?: unknown } | undefined)?.quarantinedAt === null) return 'usage after the respawn does not report the quarantine';
    if (await call('migrate', MIGRATE) !== 'ok') return 'the second migrate failed';
    await host.close(id);
    await new Promise(r => setTimeout(r, 1100));           // a second copy would carry another stamp
    corrupt();
    const second = await call('query', { sql: 'select count(*) from t' });
    if (!/unavailable: .*damaged again/.test(second)) return `the second damage gave ${second}`;
    if (kept().join() !== copy.join()) return `the kept copy changed: ${copy.join()} -> ${kept().join()}`;
    if (logs.filter(l => l.startsWith('STORE_QUARANTINED')).length !== 1) return 'main did not see exactly one quarantine';
    return '';
  } finally { await host.stopAll(); fs.rmSync(ud, { recursive: true, force: true }); }
}

/** The skip count of a node:test run: TAP prints `# skipped N`, the spec reporter `<symbol> skipped N`; the symbol is any non-space token. ANSI colour codes (FORCE_COLOR in the inherited env) are stripped first. 0 when there is no summary line. */
export function skipCount(stdout: string): number {
  const m = /^\S+[ \t]+skip(?:ped)?[ \t]+(\d+)[ \t]*$/m.exec(stdout.replace(/\x1b\[[0-9;]*m/g, ''));
  return m ? Number(m[1]) : 0;
}
/** Who the log must not name: the home directory and the account name. Defaults to this machine; a seam for the self-test. */
export interface Who { home: string; user: string }
function thisUser(): Who {
  let user = '';
  try { user = os.userInfo().username; } catch { /* no passwd entry: the home directory still covers it */ }
  return { home: os.homedir(), user };
}
const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Reduces a gate-log line to what is safe to show: the home directory becomes `~`, the account name `<user>`, a /home/<name>, /Users/<name> or C:\Users\<name> prefix `~`,
 *  and every other absolute path (POSIX, Windows, or Windows with the doubled backslashes TAP prints; at least two separators, so `a/b/c` stays) its basename. */
export function scrubPaths(s: string, who: Who = thisUser()): string {
  // A file:// URL (Windows ESM stack frames) carries the path percent-encoded, so no later rule sees the user name: reduce it to the decoded basename first.
  let out = s.replace(/file:\/\/[^\s'"()<>]+/g, m => {
    let d = m.slice('file://'.length);
    try { d = decodeURIComponent(d); } catch { /* malformed escape: the raw text is reduced as it is */ }
    return d.split('/').filter(Boolean).pop() ?? m;
  });
  if (who.home.length > 1) {
    const h = who.home.replace(/[\\/]+$/, '');
    const fwd = h.replace(/\\/g, '/'), back = h.replace(/\//g, '\\');
    for (const v of new Set([back.replace(/\\/g, '\\\\'), back, fwd, h])) out = out.split(v).join('~');
  }
  if (who.user.length > 1) out = out.replace(new RegExp(`(?<![\\w])${escRe(who.user)}(?![\\w])`, 'g'), '<user>');
  const B = String.raw`(?<![\w.~\\/:-])`;
  out = out.replace(new RegExp(String.raw`${B}(?:/home|/Users)/[^\s'"():\\/]+`, 'g'), '~');
  const W = String.raw`\\{1,2}`, seg = String.raw`[^\s\\/'"():<>|]+`, inner = String.raw`(?:[^\\/'"\n:()<>|]+(?=\\)|${seg})`;
  out = out.replace(new RegExp(String.raw`(?<![\w.~\\/:-])[A-Za-z]:${W}Users${W}(?:[^\\/'"\n:()<>|]+(?=\\)|[^\s\\/'"():<>|]+)`, 'g'), '~');
  const base = (m: string): string => m.split(/[\\/]+/).filter(Boolean).pop() ?? m;
  out = out.replace(new RegExp(String.raw`${B}(?:~(?:/${seg})+|(?:/${seg}){2,})`, 'g'), base);
  out = out.replace(new RegExp(String.raw`(?<![\w.\\/:-])(?:~(?:${W}${inner})+|(?:[A-Za-z]:|\\\\)(?:${W}${inner}){2,})`, 'g'), base);
  return out;
}
interface Failure { name: string; err: string; indent: number; suite: boolean }
const SUBTESTS = /^\d+ subtests? failed$/;
const GLYPH = /^\s*[\u2716\u2714\u25b6\u2139\ufe63\u26a0]/;
/** The failing tests of a node:test run, as `name: first error line` (at most 5, each trimmed to 200 chars, home directory and paths scrubbed), plus a `+N more` tail when there are more.
 *  Reads the spec reporter (`✖ name (1ms)`, then the error indented deeper unless the next line is a status glyph; Node 24 prints the error only in the final `failing tests:` block) and the TAP reporter
 *  (`not ok N - name`, then `error: ...` in the YAML block); ANSI colours are stripped first. TAP `# SKIP` and `# TODO` are not failures.
 *  A suite whose children failed (no error of its own, or `N subtests failed`) is left out. A failed test without an error line is still listed by name. [] when nothing failed. */
export function failedTests(stdout: string, who?: Who): string[] {
  const lines = stdout.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const all: Failure[] = [];
  let open: Failure[] = [];   // failures not yet claimed by a parent suite
  const note = (name: string, err: string, indent: number): void => {
    const kids = open.filter(f => f.indent > indent);
    open = open.filter(f => f.indent <= indent);
    const f: Failure = { name, err, indent, suite: kids.length > 0 };
    all.push(f); open.push(f);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const spec = /^(\s*)\u2716\s+(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?\s*$/.exec(line);
    const tap = /^(\s*)not ok \d+ - (.+?)\s*$/.exec(line);
    if (spec) {
      if (/^failing tests:?$/.test(spec[2]!)) { open = []; continue; }
      if (/\s#\s*(?:SKIP|TODO)\b/i.test(spec[2]!)) continue;
      const next = lines[i + 1] ?? '', ind = (s: string): number => /^\s*/.exec(s)![0].length;
      const err = next.trim() !== '' && ind(next) > spec[1]!.length && !GLYPH.test(next) ? next.trim() : '';
      note(spec[2]!, err, spec[1]!.length);
    } else if (tap) {
      if (/\s#\s*(?:SKIP|TODO)\b/i.test(tap[2]!)) continue;
      const name = tap[2]!.replace(/\s+#.*$/, '');
      let err = '';
      for (let j = i + 1; j < lines.length && !/^\s*(?:not )?ok \d+/.test(lines[j]!) && !/^\s*\.\.\.\s*$/.test(lines[j]!); j++) {
        const e = /^\s*error:\s*(.*)$/.exec(lines[j]!);
        if (!e) continue;
        err = /^[|>][-+]?$/.test(e[1]!.trim()) ? (lines.slice(j + 1).find(l => l.trim() !== '') ?? '').trim() : e[1]!.trim().replace(/^'(.*)'$/, '$1');
        break;
      }
      note(name, err, tap[1]!.length);
    }
  }
  const seen = new Set<string>(), shown: string[] = [];
  const named = new Set(all.filter(f => f.err).map(f => f.name));
  const leaves = all.filter(f => !(f.suite && (!f.err || SUBTESTS.test(f.err))));
  const real = leaves.some(f => !SUBTESTS.test(f.err));
  for (const f of leaves) {
    if (!f.err && named.has(f.name)) continue;   // the inline line of a test whose error the summary block gives
    if (real && SUBTESTS.test(f.err)) continue;
    const text = scrubPaths(f.err ? `${f.name}: ${f.err}` : f.name, who);
    if (seen.has(text)) continue;
    seen.add(text); shown.push(text);
  }
  const out = shown.slice(0, 5).map(t => t.slice(0, 200));
  if (shown.length > 5) out.push(`+${shown.length - 5} more`);
  return out;
}
/** The fix-round fixtures of failedTests, shaped on real Electron 44 / Node 24 output; returns what is wrong ([] when all hold). `f` is a seam so the fixtures can be run against another implementation. */
export function checkFailedTests(f: (stdout: string, who?: Who) => string[]): string[] {
  const who: Who = { home: 'C:\\Users\\John Smith', user: 'John Smith' };
  const posix: Who = { home: '/home/me', user: 'me' };
  const bad: string[] = [];
  const eq = (label: string, got: string[], want: string[]): void => { if (got.join('|') !== want.join('|')) bad.push(`${label}: ${JSON.stringify(got)}`); };
  // a skipped sibling after the failing test is not its error
  eq('skipped sibling', f('\u25b6 s\n  \u2716 inner boom (0.5ms)\n  \ufe63 skipme (0.067487ms) # SKIP\n  \u26a0 todo (0.1ms) # TODO\n\u2716 s (1ms)\n'), ['inner boom']);
  // Node 24: no inline error, the error comes from the failing-tests summary
  eq('summary error', f('\u2716 boom (0.5ms)\n\u2139 fail 1\n\n\u2716 failing tests:\n\ntest at x.test.js:1:1\n\u2716 boom (0.5ms)\n  Error: kaput\n'), ['boom: Error: kaput']);
  eq('inline error indented deeper', f('\u2716 boom (0.5ms)\n  Error: kaput\n'), ['boom: Error: kaput']);
  // TAP Windows path with doubled backslashes, and a user name with a space
  eq('tap doubled backslashes', f("not ok 1 - a\n  ---\n  error: 'open C:\\\\Users\\\\someone\\\\y.js failed'\n  ...\n"), ['a: open y.js failed']);
  eq('home with a space', f("not ok 1 - a\n  ---\n  error: 'open C:\\\\Users\\\\John Smith\\\\AppData\\\\x.db'\n  ...\n", who), ['a: open x.db']);
  eq('home with a space, single backslashes', f('\u2716 a (1ms)\n  open C:\\Users\\John Smith\\AppData\\x.db\n', who), ['a: open x.db']);
  eq('unknown windows user with a space', f('\u2716 a (1ms)\n  open C:\\Users\\Jane Roe\\AppData\\x.db\n', posix), ['a: open x.db']);
  eq('user name alone', f('\u2716 a (1ms)\n  hello John Smith\n', who), ['a: hello <user>']);
  eq('bare home dir', f("\u2716 a (1ms)\n  mkdir '/home/someone'\n", posix), ["a: mkdir '~'"]);
  eq('own home dir', f('\u2716 a (1ms)\n  at /home/me/work/y.js\n', posix), ['a: at y.js']);
  // a Windows ESM URL: the percent-encoded user name must not survive
  eq('file url, windows, encoded space', f('\u2716 a (1ms)\n  import file:///C:/Users/John%20Smith/x.js failed\n', posix), ['a: import x.js failed']);
  eq('file url, posix, with a position', f('\u2716 a (1ms)\n  at file:///home/me/work/y.js:3:5\n', posix), ['a: at y.js:3:5']);
  // non-path text with slashes stays
  eq('text with slashes', f('\u2716 a (1ms)\n  reads a/b/c and 1/2\n'), ['a: reads a/b/c and 1/2']);
  eq('url', f('\u2716 a (1ms)\n  GET http://host/x/y failed\n'), ['a: GET http://host/x/y failed']);
  // same name in two suites keeps both
  eq('same name twice', f('\u25b6 s1\n  \u2716 dup (1ms)\n    Error: one\n\u2716 s1 (1ms)\n\u25b6 s2\n  \u2716 dup (1ms)\n    Error: two\n\u2716 s2 (1ms)\n'), ['dup: Error: one', 'dup: Error: two']);
  // empty error stays listed and counts
  eq('empty error', f("not ok 1 - quiet\n  ---\n  error: ''\n  ...\n"), ['quiet']);
  eq('empty error next to an error', f("not ok 1 - quiet\n  ---\n  error: ''\n  ...\nnot ok 2 - loud\n  ---\n  error: 'bang'\n  ...\n"), ['quiet', 'loud: bang']);
  eq('empty error counted in +N more', f(Array.from({ length: 7 }, (_, i) => `not ok ${i + 1} - t${i}\n  ---\n  error: ''\n  ...\n`).join('')).slice(-1), ['+2 more']);
  // TODO and SKIP are not failures
  eq('todo', f('not ok 1 - later # TODO not done\nnot ok 2 - skipped # SKIP why\nok 3 - fine\n'), []);
  return bad;
}
/** Why a finished child run counts as a failure beyond its exit code: a timeout or a signal, '' for an ordinary non-zero exit. */
export function endReason(r: { status: number | null; signal?: string | null; error?: object | null }): string {
  if ((r.error as { code?: string } | null | undefined)?.code === 'ETIMEDOUT') return 'timed out';
  if (r.signal) return `killed by ${r.signal}`;
  return r.status === null && r.error ? 'did not finish' : '';
}
/** The one SKIP line for the package suite, or '' when nothing was skipped (the check passes either way; the runner repeats the line as info). */
export function skipLine(n: number): string {
  return n > 0 ? `SKIP ST-package-suite-on-shipped-runtime: ${n} skipped` : '';
}
/** The *.test.js files of the suite dir; `names` is a seam for the listing. An empty list is an error: `node --test` with no files would discover tests from the cwd. */
export function suiteFiles(dir: string, names?: string[]): { files: string[]; error: string } {
  const files = (names ?? fs.readdirSync(dir)).filter(f => f.endsWith('.test.js')).map(f => path.join(dir, f));
  return { files, error: files.length ? '' : 'no *.test.js in build/test' };
}

async function main(): Promise<void> {
  const suite = selftest('store');
  const run = async (label: string, fn: () => boolean | string | Promise<boolean | string>) => {
    let r: boolean | string;
    try { r = await fn(); } catch (e) { r = (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? 'threw'; }
    const ok = r === true || r === '';
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${typeof r === 'string' && r ? `: ${r}` : ''}`);
    suite.count(ok);
  };
  const have = (new DatabaseSync(':memory:').prepare('select sqlite_version() v').get() as { v: string }).v;
  console.log(`runtime: electron ${process.versions.electron ?? '(none: system Node)'}, node ${process.versions.node}, sqlite ${have}`);

  // G: the one guard table, every group, on the engine copy
  for (const g of GROUPS) {
    await run(`ST-guard-${g}`, async () => {
      const bad = await runGroup(g, async () => engineTarget(), have, seed);
      return bad.length === 0 ? true : bad.slice(0, 3).map(b => `${b.id} ${b.mode} want ${b.want} got ${b.got} [${b.sql}]`).join(' | ');
    });
  }
  // G21: the Windows build differs from the pinned (Linux) options only by the mutex layer; any other difference must still fail
  await run('ST-G21-compile-options-platform-independent', () => {
    const pinned = [...PINNED.compileOptions];
    const win = pinned.map(o => (o === 'MUTEX_PTHREADS' ? 'MUTEX_W32' : o));
    const bad = [sameCompileOptions(pinned, win) ? '' : 'the Windows mutex variant is judged different',
      sameCompileOptions(pinned, [...pinned, 'ENABLE_EXTRA']) ? 'an extra option passes' : '',
      sameCompileOptions(pinned, pinned.slice(1)) ? 'a missing option passes' : ''].filter(Boolean);
    return bad.join('; ');
  });
  // G21: the pinned inventories equal this runtime's
  await run('ST-G21-inventories', () => {
    if (!PINNED) return 'guard.gen.ts exports no PINNED inventories';
    const db = new DatabaseSync(':memory:');
    const names = (sql: string): string[] => (db.prepare(sql).all() as { name: string }[]).map(r => r.name).sort();
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
    const modules = names('select name from pragma_module_list');   // first: SQLite registers json_each and json_tree on first use of the JSON functions
    const bad = [PINNED.sqliteVersion === have ? '' : `sqlite ${have} != pinned ${PINNED.sqliteVersion}`,
      same(names('select name from pragma_function_list'), [...PINNED.functions].sort()) ? '' : 'pragma_function_list differs',
      same(modules, [...PINNED.modules].sort()) ? '' : 'pragma_module_list differs',
      sameCompileOptions(PINNED.compileOptions, (db.prepare('select compile_options as name from pragma_compile_options').all() as { name: string }[]).map(r => r.name)) ? '' : 'pragma_compile_options differs'].filter(Boolean);
    return bad.join('; ');
  });
  await run('ST-RH2-the-quarantine-state-survives-a-respawn-over-the-real-store-proc', quarantineAcrossRespawn);
  // The skip count of the child suite and the empty-suite guard, on samples
  // wipeAll empties an ordinary table named <fts5 table>_<word>; only the real shadow tables are left to FTS5
  await run('ST-wipeAll-keeps-no-prefix-lookalike', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selftest-store-wipe-'));
    const eng = openEngine({ DatabaseSync, file: path.join(dir, 'main.sqlite'), pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
    try {
      await eng.migrate({ version: 1, statements: ['CREATE VIRTUAL TABLE notes USING fts5(o UNINDEXED, body)', 'CREATE TABLE notes_meta (id INTEGER PRIMARY KEY, v TEXT) STRICT'], owned: [{ table: 'notes', column: 'o' }] } as never);
      await eng.write({ statements: [{ sql: 'INSERT INTO notes(o, body) VALUES (1, ?)', params: ['x'] }, { sql: 'INSERT INTO notes_meta(v) VALUES (?)', params: ['x'] }] } as never);
      eng.wipeAll();
      const c = async (t: string): Promise<number> => ((await eng.query({ sql: `SELECT count(*) FROM ${t}` } as never)) as { rows: number[][] }).rows[0]![0]!;
      const meta = await c('notes_meta'), notes = await c('notes');
      return meta === 0 && notes === 0 ? true : `notes_meta ${meta}, notes ${notes} after wipeAll`;
    } finally { eng.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
  await run('ST-skip-count-parsed-from-tap-and-spec-output', () => {
    const bad = [skipCount('# tests 9\n# pass 7\n# fail 0\n# cancelled 0\n# skipped 2\n# todo 0\n') === 2 ? '' : 'TAP skipped 2 not read',
      skipCount('# skip 2\n') === 2 ? '' : 'TAP skip 2 not read',
      skipCount('\u2139 tests 9\n\u2139 pass 8\n\u2139 fail 0\n\u2139 cancelled 0\n\u2139 skipped 1\n') === 1 ? '' : 'spec skipped 1 not read',
      skipCount('# tests 9\n# pass 9\n# fail 0\n# skipped 0\n') === 0 ? '' : 'skip 0 not read as 0',
      skipCount('\u001b[34m\u2139 tests 9\u001b[39m\n\u001b[34m\u2139 skipped 2\u001b[39m\n') === 2 ? '' : 'coloured spec skipped 2 not read',
      skipCount('no summary') === 0 ? '' : 'no summary not read as 0',
      skipLine(0) === '' ? '' : 'skip 0 prints a SKIP line',
      skipLine(2) === 'SKIP ST-package-suite-on-shipped-runtime: 2 skipped' ? '' : `skip line is ${skipLine(2)}`].filter(Boolean);
    return bad.join('; ');
  });
  await run('ST-failed-tests-named-from-tap-and-spec-output', () => {
    const spec = '\u25b6 s\n  \u2716 inner boom (0.7ms)\n\u2716 s (1ms)\n\u2716 crash (0.05ms)\n\u2714 ok (0.05ms)\n\u2139 fail 2\n\n\u2716 failing tests:\n\ntest at ../x.test.js:2:27\n\u2716 inner boom (0.7ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  \n  1 !== 2\n\ntest at ../x.test.js:3:3\n\u2716 crash (0.05ms)\n  Error: kaput at /home/someone/x/y.js\n      at foo (/home/someone/x.js:1:1)\n';
    const tap = '# Subtest: s\n    not ok 1 - inner boom\n      ---\n      error: |-\n        Expected values to be strictly equal:\n        \n      code: \'ERR_ASSERTION\'\n      ...\nnot ok 1 - s\n  ---\n  error: \'1 subtest failed\'\n  ...\nnot ok 2 - crash\n  ---\n  error: \'kaput at C:\\Users\\someone\\y.js\'\n  ...\nok 3 - fine\n';
    const many = Array.from({ length: 7 }, (_, i) => `not ok ${i + 1} - t${i}\n  ---\n  error: 'e${i}'\n  ...\n`).join('');
    const s = failedTests(spec), t = failedTests(tap), c = failedTests(spec.replace(/^/gm, '\u001b[31m').replace(/$/gm, '\u001b[39m')), m = failedTests(many);
    const bad = [s.join('|') === 'inner boom: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:|crash: Error: kaput at y.js' ? '' : `spec gives ${JSON.stringify(s)}`,
      t.join('|') === 'inner boom: Expected values to be strictly equal:|crash: kaput at y.js' ? '' : `tap gives ${JSON.stringify(t)}`,
      c.join('|') === s.join('|') ? '' : `coloured spec gives ${JSON.stringify(c)}`,
      failedTests('\u2139 tests 3\n\u2139 fail 0\n# fail 0\nok 1 - a\n').length === 0 ? '' : 'no failures not empty',
      m.length === 6 && m[5] === '+2 more' && m[0] === 't0: e0' ? '' : `7 failures give ${JSON.stringify(m)}`,
      failedTests('not ok 1 - ' + 'n'.repeat(400))[0]!.length === 200 ? '' : 'long line not capped'].filter(Boolean);
    return bad.join('; ');
  });
  await run('ST-failed-tests-edge-cases', () => {
    const bad = checkFailedTests(failedTests);
    const t = endReason({ status: null, signal: 'SIGTERM', error: { code: 'ETIMEDOUT' } }), k = endReason({ status: null, signal: 'SIGKILL' });
    if (t !== 'timed out') bad.push(`timeout reason is "${t}"`);
    if (k !== 'killed by SIGKILL') bad.push(`signal reason is "${k}"`);
    if (endReason({ status: 1 }) !== '') bad.push('a plain exit gets a reason');
    return bad.join('; ');
  });
  await run('ST-empty-suite-dir-is-refused', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selftest-store-empty-'));
    try {
      fs.writeFileSync(path.join(dir, 'readme.txt'), 'x');
      const e = suiteFiles(dir), ok = suiteFiles(dir, ['a.test.js']);
      return e.error === 'no *.test.js in build/test' && e.files.length === 0 && !ok.error && ok.files.length === 1 ? '' : `empty dir gives ${JSON.stringify(e)}`;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  // Q, K, M, R: the package's node:test suite, run on this runtime (needs: node packages/store-core/scripts/build.mjs)
  await run('ST-package-suite-on-shipped-runtime', () => {
    const build = path.resolve(__dirname, '..', '..', 'packages', 'store-core', 'build', 'test');
    if (!fs.existsSync(build)) return `no build at ${build}: run node packages/store-core/scripts/build.mjs`;
    const { files, error } = suiteFiles(build);
    if (error) return error;
    const r = spawnSync(process.execPath, ['--test', ...files], { env: process.env, encoding: 'utf8', timeout: 280_000 });
    const m = /(?:# |ℹ )fail (\d+)/.exec(r.stdout);
    if (r.status !== 0) {
      let names = failedTests(r.stdout);
      if (!names.length) names = [scrubPaths(((r.stderr ?? '').split(/\r?\n/).find(l => l.trim() !== '') ?? (r.error ? String(r.error.message) : 'no output')).trim()).slice(0, 200)];
      const why = endReason(r);
      return `the package suite fails on this runtime (${m ? m[1] : '?'} failing${why ? `, ${why}` : ''}): ${names.join('; ')}`;
    }
    const line = skipLine(skipCount(r.stdout));
    if (line) console.log(line);   // a skipped test (engine.test.ts skips on win32 EPERM) must not pass unseen
    return true;
  });

  // A new plugin database records the host API it was created under; store-core cannot import the manifest, so the two are compared here.
  // It runs here, not in selftest-freeze: the engine needs DatabaseSync.setAuthorizer, which plain Node 22 (the Windows test machine) lacks.
  await run('PA-version-store-stamp', () => {
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'selftest-store-stamp-'));
    try {
      const file = path.join(dbDir, 'main.sqlite');
      openEngine({ DatabaseSync, file, pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true }).close();
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        const row = db.prepare("SELECT value FROM evecyno_meta WHERE key = 'host_api'").get() as { value: string } | undefined;
        return row?.value === HOST_API.version ? true : `evecyno_meta.host_api ${row?.value} host ${HOST_API.version}`;
      } finally { db.close(); }
    } finally { fs.rmSync(dbDir, { recursive: true, force: true }); }
  });

  suite.end();
  process.exit();
}
void main();
