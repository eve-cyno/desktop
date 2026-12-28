// --test=store: the plugin database end to end in the real utility process: the `db` namespace for a built-in plugin only, the reply port
// to a sandboxed page with rows and blobs through contextBridge, main's event loop under a flood of 1 MiB pages, the process environment and working
// directory, a write killed mid-statement, a 100 000-row swap, a 1-byte view over 64 MiB stopped at the preload, a damaged file set aside, and main killed
// during a running statement leaving no orphan (a second app, --test=store-orphan, started and killed here). Checks run in order and the first failure ends the run:
// `TEST_FAIL <check>: <why>`. No path is printed. Linux reads /proc for the process environment and working directory; Windows runs a probe process started the same way and kills main with taskkill.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BaseWindow, app, utilityProcess } from 'electron';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { sharedPlugin } from './paths';
import { storageFor } from './storage';
import { emptyGranted } from './grants';
import { storeDbDir, storeProcEnv } from './storepath';
import { allowAll, copyPlugin, done } from './testmodes';

const PROBE = 'dev.evecyno.store-probe', EXT = 'dev.evecyno.store-probe-ext';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const BOUNDS = { x: 0, y: 0, width: 300, height: 200 };
const SCHEMA = ['CREATE TABLE t (id INTEGER PRIMARY KEY, a INTEGER NOT NULL, b BLOB) STRICT',
  'CREATE TABLE big (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER, c INTEGER, d INTEGER, e INTEGER, f INTEGER) STRICT'];
const FILL_BIG = 'INSERT INTO big SELECT x, x, x*2, x*3, x*4, x*5, x*6 FROM (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 100000) SELECT x FROM c)';
const BURN = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 3000000000) SELECT count(*) FROM c';
const wrap = (expr: string) => `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code) + ': ' + (e && e.message); } })()`;
const show = (v: unknown) => String(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 120);

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ok()) return; await sleep(25); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

/** The pids of the database processes (Linux: every process whose environment holds EVECYNO_STORE=1), with their working directory. */
export function storeProcs(): { pid: number; ppid: number; cwd: string; env: string[] }[] {
  const out: { pid: number; ppid: number; cwd: string; env: string[] }[] = [];
  if (process.platform !== 'linux') return out;
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const env = fs.readFileSync(`/proc/${d}/environ`, 'utf8').split('\0').filter(Boolean);
      if (env.includes('EVECYNO_STORE=1')) out.push({ pid: Number(d), ppid: Number(/^\d+ \(.*\) \S (\d+) /.exec(fs.readFileSync(`/proc/${d}/stat`, 'utf8'))?.[1] ?? 0), cwd: fs.readlinkSync(`/proc/${d}/cwd`), env: env.map(e => e.split('=')[0] as string) });
    } catch { /* another user's process or one that ended */ }
  }
  return out;
}
// A zombie (killed, not yet reaped by whoever adopted it) is gone for this check; /proc tells (Linux only, elsewhere kill(pid, 0) decides).
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; }
};

/** The pid of a plugin's database process: Linux by its environment (/proc), elsewhere by the utility process name StoreHost gives it (`EVE-Cyno database: <id>`). */
export function storePidOf(pluginId: string, dbDir?: string): number | undefined {
  if (process.platform === 'linux') return storeProcs().find(p => (dbDir ? fs.realpathSync(p.cwd) === fs.realpathSync(dbDir) : p.ppid === process.pid && fs.realpathSync(p.cwd).includes(path.join('plugins', pluginId, 'db'))))?.pid;
  return app.getAppMetrics().find(m => m.type === 'Utility' && m.name === `EVE-Cyno database: ${pluginId}`)?.pid;
}

function setup(cynod: Cynod, probeSrc: string): { host: PluginHost; dir: string } {
  fs.rmSync(path.join(app.getPath('userData'), 'plugins', PROBE), { recursive: true, force: true }); // the profile may hold an earlier run's database
  const win = new BaseWindow({ width: 400, height: 300, title: 'EVE-Cyno store' });
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll(), isBuiltIn: id => id === PROBE });
  return { host, dir: copyPlugin(probeSrc, PROBE) };
}

/** On Windows: a probe forked with the options of a plugin's database process reports its environment keys (exactly EVECYNO_STORE, SystemRoot, windir) and its working directory. */
async function winEnvProbe(dbDir: string): Promise<void> {
  const cwd = storeDbDir(app.getPath('userData'), PROBE);
  const p = utilityProcess.fork(path.join(__dirname, 'testmode-store-envprobe.js'), [], { serviceName: 'EVE-Cyno store probe', stdio: 'pipe', env: storeProcEnv(), cwd });
  try {
    const r = await new Promise<{ keys: string[]; cwd: string }>((res, rej) => { const t = setTimeout(() => rej(new Error('the probe did not answer')), 15_000); p.once('message', m => { clearTimeout(t); res(m as { keys: string[]; cwd: string }); }); });
    const want = ['EVECYNO_STORE', 'SystemRoot', 'windir'];
    if (r.keys.join() !== want.slice().sort().join()) throw new Error(`the process has environment keys ${r.keys.join()}`);
    if (fs.realpathSync(r.cwd).toLowerCase() !== fs.realpathSync(dbDir).toLowerCase()) throw new Error('the process working directory is not the plugin\'s db directory');
  } finally { p.kill(); }
}

export async function runStoreTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 240_000); // armed first: nothing below may hang the run
  const { host: h, dir } = setup(cynod, sharedPlugin(PROBE));
  const ud = app.getPath('userData');
  const opened = await Promise.all([h.open(dir, BOUNDS), h.open(copyPlugin(sharedPlugin(PROBE), EXT), { x: 300, y: 250, width: 10, height: 10 })]);
  if (opened.some(o => o === null)) return done(false, 'fixture plugin did not load');
  const call = (id: string, expr: string): Promise<unknown> => h.evalIn(id, wrap(expr));
  const db = (expr: string): Promise<unknown> => call(PROBE, `eveCyno.db.${expr}`);
  const dbDir = path.join(ud, 'plugins', PROBE, 'db');
  const out = ud;

  /** A check that cannot run returns `{ skip: why }`: the runner prints `SKIP <name>: <why>` and never a PASS for it. */
  type Outcome = void | { skip: string };
  const checks: [string, () => Promise<Outcome>][] = [
    ['ST-P10-db-only-for-a-built-in-plugin', async () => {
      const keys = await h.evalIn(PROBE, 'Object.keys(eveCyno.db || {}).sort().join()');
      if (keys !== 'backup,migrate,query,restore,usage,write') throw new Error(`the built-in probe has db ${show(keys)}`);
      if ((await call(PROBE, 'eveCyno.host.capabilities().then(c => c.features.db)')) !== true) throw new Error('features.db is not true for the built-in probe');
      if ((await h.evalIn(EXT, 'typeof eveCyno.db')) !== 'undefined') throw new Error('a plugin that is not built in has eveCyno.db');
      if ((await call(EXT, 'eveCyno.host.capabilities().then(c => c.features.db)')) !== false) throw new Error('features.db is not false for it');
    }],
    ['ST-migrate-write-query-and-blobs-through-the-reply-port', async () => {
      const m = await db(`migrate({ version: 1, statements: ${JSON.stringify(SCHEMA)}, owned: [] })`);
      if (JSON.stringify(m) !== '{"ran":true,"from":0,"to":1}') throw new Error(`migrate gave ${show(m)}`);
      const w = await db(`write({ statements: [{ sql: 'insert into t(a, b) values (?, ?)', params: [7, new Uint8Array([1, 2])] }, { sql: 'insert into t(a, b) values (:x, null)', params: { x: 8 } }] })`);
      if (JSON.stringify(w) !== '{"changes":[1,1],"lastInsertRowid":2}') throw new Error(`write gave ${show(w)}`);
      // a blob arrives as an exact-size Uint8Array (a view keeps its whole buffer through structured clone)
      const q = await call(PROBE, `eveCyno.db.query({ sql: 'select a, b from t order by id' }).then(r => ({ columns: r.columns, rows: r.rows.map(x => [x[0], x[1] === null ? null : [Object.prototype.toString.call(x[1]), x[1].byteLength, x[1].buffer.byteLength, Array.from(x[1])]]), more: r.more, cursor: r.cursor }))`);
      if (JSON.stringify(q) !== '{"columns":["a","b"],"rows":[[7,["[object Uint8Array]",2,2,[1,2]]],[8,null]],"more":false,"cursor":null}') throw new Error(`query gave ${show(q)}`);
      const u = await call(PROBE, 'eveCyno.db.usage()') as { bytes?: number; quotaBytes?: number; fileBytes?: number; quarantinedAt?: unknown };
      if (u.quotaBytes !== 32 * 1024 * 1024 || !(u.bytes! > 0) || !(u.fileBytes! > 0) || u.quarantinedAt !== null) throw new Error(`usage gave ${show(u)}`);
      const g = await db(`query({ sql: 'attach database \\'x\\' as y' })`);
      if (typeof g !== 'string' || !g.startsWith('ERR bad_params:')) throw new Error(`a refused statement gave ${show(g)}`);
    }],
    ['ST-C10-the-process-environment-and-working-directory', async () => {
      if (process.platform === 'win32') { await winEnvProbe(dbDir); return; }
      if (process.platform !== 'linux') return { skip: 'no process-environment reader on this platform' };
      const mine = storeProcs().filter(p => fs.realpathSync(p.cwd) === fs.realpathSync(dbDir));
      if (mine.length !== 1) throw new Error(`${mine.length} database processes with the plugin's db directory as working directory`);
      const extra = mine[0]!.env.filter(k => !['EVECYNO_STORE', 'DBUS_SESSION_BUS_ADDRESS', 'SystemRoot', 'windir'].includes(k));
      if (extra.length > 0) throw new Error(`the process has environment keys ${extra.join()}`);
    }],
    ['ST-P6b-a-1-byte-view-over-64-MiB-is-too_large-before-it-reaches-main', async () => {
      const before = process.memoryUsage().arrayBuffers;
      const r = await db(`write({ statements: [{ sql: 'select ?', params: [new Uint8Array(new ArrayBuffer(64 * 1024 * 1024), 0, 1)] }] })`);
      if (r !== 'ERR too_large: params larger than 2 MiB') throw new Error(`write gave ${show(r)}`);
      const grew = process.memoryUsage().arrayBuffers - before;
      if (grew > 16 * 1024 * 1024) throw new Error(`main's array buffers grew by ${grew} bytes`);
    }],
    ['ST-P6b-an-Error-of-64-MiB-is-too_large-before-it-reaches-main', async () => {
      // An Error has no enumerable keys but structured clone sends its message and stack
      const before = process.memoryUsage().rss;
      const r = await db(`write({ statements: [{ sql: 'select ?', params: [new Error('x'.repeat(64 * 1024 * 1024))] }] })`);
      if (r !== 'ERR too_large: params larger than 2 MiB') throw new Error(`write gave ${show(r)}`);
      const grew = process.memoryUsage().rss - before;
      if (grew > 16 * 1024 * 1024) throw new Error(`main's RSS grew by ${grew} bytes`);
    }],
    ['ST-P6b-BigInts-and-a-64-MiB-boxed-String-are-too_large-before-they-reach-main', async () => {
      // a BigInt is cloned in full (not 8 bytes); a boxed String of 64M characters made the walk throw
      for (const params of ['(() => { const b = 1n << (8n * 8n * 1024n * 1024n); return [b, b, b, b]; })()', "new String('x'.repeat(64 * 1024 * 1024))"]) {
        const before = process.memoryUsage().rss;
        const r = await db(`write({ statements: [{ sql: 'select ?', params: [${params}] }] })`);
        if (r !== 'ERR too_large: params larger than 2 MiB') throw new Error(`write gave ${show(r)} for ${params.slice(0, 30)}`);
        const grew = process.memoryUsage().rss - before;
        if (grew > 16 * 1024 * 1024) throw new Error(`main's RSS grew by ${grew} bytes`);
      }
    }],
    ['ST-S1-swap-of-100000-rows-and-K7-keyset-paging', async () => {
      let t0 = Date.now();
      const f = await db(`write({ statements: [{ sql: ${JSON.stringify(FILL_BIG)} }] })`);
      if (typeof f === 'string') throw new Error(`filling gave ${f}`);
      const fill = Date.now() - t0; t0 = Date.now();
      const s = await db(`write({ statements: [{ sql: 'delete from big' }, { sql: ${JSON.stringify(FILL_BIG)} }] })`);
      const swap = Date.now() - t0;
      if (typeof s === 'string') throw new Error(`the swap gave ${s}`);
      if (swap > 30_000) throw new Error(`the swap took ${swap} ms (the write cap is 30 s)`);
      t0 = Date.now();
      const p = await call(PROBE, `(async () => { let cursor, n = 0, pages = 0; do { const r = await eveCyno.db.query({ sql: 'select id, a from big', keyset: ['id'], ...(cursor ? { cursor } : {}) }); n += r.rows.length; pages++; cursor = r.cursor; } while (cursor); return { n, pages }; })()`) as { n?: number; pages?: number };
      if (p.n !== 100_000) throw new Error(`keyset paging read ${show(p)}`);
      console.log(`INFO ST-S1: fill ${fill} ms, swap ${swap} ms (target under 3000); K7: 100000 rows in ${p.pages} pages, ${Date.now() - t0} ms`);
    }],
    ['ST-K8-main-event-loop-lag-stays-under-50-ms-during-a-40-page-flood', async () => {
      let max = 0, last = performance.now();
      const timer = setInterval(() => { const now = performance.now(); max = Math.max(max, now - last - 10); last = now; }, 10);
      const t0 = Date.now();
      const r = await call(PROBE, `(async () => { let rows = 0; for (let i = 0; i < 40; i++) { const r = await eveCyno.db.query({ sql: 'select a, b, c, d, e, f from big', limit: 100000 }); rows += r.rows.length; } return rows; })()`);
      clearInterval(timer);
      if (typeof r !== 'number' || r < 40 * 10_000) throw new Error(`the flood read ${show(r)} rows`);
      console.log(`INFO ST-K8: 40 pages (${r} rows) in ${Date.now() - t0} ms, main's longest event-loop stall ${Math.round(max)} ms`);
      if (max > 50) throw new Error(`main's event loop stalled for ${Math.round(max)} ms (the limit is 50)`);
    }],
    ['ST-C2-a-write-killed-mid-statement-is-unavailable-and-leaves-the-data-as-it-was', async () => {
      const before = await db(`query({ sql: 'select count(*) from t' })`) as { rows?: number[][] };
      const n0 = before.rows?.[0]?.[0];
      const pending = db(`write({ statements: [{ sql: 'insert into t(a) values (99)' }, { sql: ${JSON.stringify(BURN)} }] })`);
      await waitFor('the write running in the process', 5000, () => h.store.inFlight(PROBE));
      await sleep(300);
      const pid = storePidOf(PROBE, dbDir);
      if (pid === undefined) throw new Error('no database process to kill');
      process.kill(pid, 'SIGKILL');
      const r = await pending;
      if (typeof r !== 'string' || !r.startsWith('ERR unavailable:')) throw new Error(`the killed write gave ${show(r)}`);
      const after = await db(`query({ sql: 'select count(*) from t' })`) as { rows?: number[][] };
      if (after.rows?.[0]?.[0] !== n0) throw new Error(`the row count moved from ${n0} to ${after.rows?.[0]?.[0]}`);
    }],
    ['ST-C11-a-page-reload-during-a-call-drops-the-result-and-the-next-call-works', async () => {
      const slow = h.evalIn(PROBE, wrap(`eveCyno.db.query({ sql: ${JSON.stringify(BURN.replace('3000000000', '20000000'))} })`)).catch(() => 'gone');
      await waitFor('the query running in the process', 5000, () => h.store.inFlight(PROBE));
      await h.evalIn(PROBE, 'location.reload(); 0');
      await Promise.race([slow, sleep(1500)]); // a reload may leave the evaluation without an answer
      await waitFor('the reloaded page', 15_000, async () => { try { return (await h.evalIn(PROBE, 'typeof eveCyno.db')) === 'object'; } catch { return false; } });
      const q = await db(`query({ sql: 'select 41 + 1' })`) as { rows?: number[][] };
      if (q.rows?.[0]?.[0] !== 42) throw new Error(`the call after the reload gave ${show(q)}`);
    }],
    ['ST-R1-a-damaged-file-is-set-aside-and-the-plugin-starts-again', async () => {
      await h.store.close(PROBE);
      const file = path.join(dbDir, 'main.sqlite');
      for (const s of ['-wal', '-shm']) fs.rmSync(file + s, { force: true });
      const fd = fs.openSync(file, 'r+'); fs.writeSync(fd, Buffer.alloc(200, 0x78), 0, 200, 0); fs.closeSync(fd);
      const first = await db(`query({ sql: 'select count(*) from t' })`);
      if (typeof first !== 'string' || !first.startsWith('ERR unavailable: the database was damaged and was replaced')) throw new Error(`the call that met the damage gave ${show(first)}`);
      const u = await call(PROBE, 'eveCyno.db.usage()') as { quarantinedAt?: unknown };
      if (typeof u.quarantinedAt !== 'number') throw new Error(`usage gave ${show(u)}`);
      if (!fs.readdirSync(dbDir).some(f => f.startsWith('main.sqlite.corrupt-'))) throw new Error('no kept copy of the damaged file');
      const m = await db(`migrate({ version: 1, statements: ${JSON.stringify(SCHEMA)}, owned: [] })`);
      if (JSON.stringify(m) !== '{"ran":true,"from":0,"to":1}') throw new Error(`migrate after the quarantine gave ${show(m)}`);
    }],
    // The restore check of a backup above the page cache (about 12 MiB) in the real utility process, with the production environment (storeProcEnv: no TMP or TEMP on Windows).
    // A plain VACUUM there needed a temp file and the restore came back as "bad backup"; the check now vacuums into a sibling file. Linux: no etilqs_ temp file is open either.
    // The backup is made by the plugin's own database process (3000 rows of 4000-byte blobs written through the reply port, then StoreHost.backupTo): the engine and the guard
    // run only in the store process, and main never loads them, not even in a test mode (PK-store-not-in-main). The rows are deleted before the restore, so 3000 rows after it are the backup's.
    ['ST-HP-I1-a-12-MiB-backup-restores-through-the-real-process', async () => {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-store-bk-'));
      try {
        const fill = await db(`write({ statements: [{ sql: 'delete from t' }, { sql: 'INSERT INTO t(a, b) SELECT 1, randomblob(4000) FROM (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 3000) SELECT x FROM c)' }] })`) as { changes?: number[] } | string;
        if (typeof fill === 'string' || fill.changes?.[1] !== 3000) throw new Error(`harness: filling the table gave ${show(fill)}`);
        const bk = path.join(work, 'backup.sqlite');
        await h.store.backupTo(PROBE, 32, bk);
        if (fs.statSync(bk).size < 10 * 1024 * 1024) throw new Error(`harness: the backup is only ${fs.statSync(bk).size} bytes`);
        const gone = await db(`write({ statements: [{ sql: 'delete from t' }] })`) as { changes?: number[] } | string;
        if (typeof gone === 'string' || gone.changes?.[0] !== 3000) throw new Error(`harness: emptying the table gave ${show(gone)}`);
        let spill = '';
        const timer = setInterval(() => {
          if (process.platform !== 'linux') return;
          for (const p of storeProcs()) { try { for (const fd of fs.readdirSync(`/proc/${p.pid}/fd`)) { const l = fs.readlinkSync(`/proc/${p.pid}/fd/${fd}`); if (l.includes('etilqs_')) spill = l; } } catch { /* gone */ } }
        }, 5);
        try { await h.store.restoreFile(PROBE, 32, bk); } finally { clearInterval(timer); }
        if (spill) throw new Error('the database process opened a SQLite temp file during the restore check');
        const n = await db(`query({ sql: 'select count(*) from t' })`) as { rows?: number[][] } | string;
        if (typeof n === 'string' || n.rows?.[0]?.[0] !== 3000) throw new Error(`the restored table has ${show(n)}`);
        if (fs.readdirSync(dbDir).some(f => f.startsWith('restore.'))) throw new Error(`the restore left ${fs.readdirSync(dbDir).filter(f => f.startsWith('restore.')).join()}`);
      } finally { fs.rmSync(work, { recursive: true, force: true }); }
    }],
    // The plugin reset and a Characters revoke clear `storage.json`, the partition and the host texts; the prompt says "its stored data is cleared", so the reset must also
    // delete plugins/<id>/db/ (WipeDeps `database(pluginId)`: close the store, then delete the database). 
    ['ST-RH3-the-A5-reset-and-a-Characters-revoke-delete-the-plugin-database', async () => {
      const m = await db(`migrate({ version: 1, statements: ${JSON.stringify(SCHEMA)}, owned: [] })`);
      if (typeof m === 'string' && !m.startsWith('ERR')) throw new Error(`migrate gave ${show(m)}`);
      const w = await db(`write({ statements: [{ sql: 'insert into t(a) values (41)' }] })`);
      if (typeof w === 'string') throw new Error(`the write gave ${show(w)}`);
      if (!fs.existsSync(path.join(dbDir, 'main.sqlite'))) throw new Error('harness: no database file before the reset');
      await (h as unknown as { resetPlugin(id: string, prompted: boolean, userData: string): Promise<void> }).resetPlugin(PROBE, true, ud);   // the reset, as an update that lets a name-seeing plugin send data out runs it
      const left = fs.existsSync(dbDir) ? fs.readdirSync(dbDir).filter(f => f.startsWith('main.sqlite')) : [];
      if (left.length > 0) throw new Error(`the reset left ${left.join()} in the plugin's db directory`);
    }],
    // The Fit manager's privacy contract on the REAL host: its stores are the plugin database (rows owned by a character id: `runs`, the library;
    // NULL-owner rows: drafts and the "Conversion results" folder, which carry no character) and plugin storage `ui:v1` (damage pattern, last character id, expanded keys).
    // The probe stands in with the Fit manager's table shapes (owner column declared in `migrate`) and the same storage key. Characters removal: the owner-delete layer
    // (`removeCharacter`, the vault stubbed in) deletes the character's owned rows and prunes the selection; the plugin reset (`resetPlugin`) deletes the database file and
    // wipes storage to `__settings`. Reports (not asserts as a defect) that `ui:v1` is not touched by a character removal: the page drops absent ids at its next start.
    ['ST-FM-privacy-character-removal-and-reset-reach-the-fit-manager-stores', async () => {
      const fm = ['CREATE TABLE runs (id TEXT PRIMARY KEY, owner INTEGER, data TEXT NOT NULL) STRICT', 'CREATE INDEX runs_owner ON runs (owner)',
        'CREATE TABLE fits (id TEXT PRIMARY KEY, owner INTEGER, name TEXT NOT NULL) STRICT', 'CREATE INDEX fits_owner ON fits (owner)',
        'CREATE TABLE folders (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT'];
      const owned = [{ table: 'runs', column: 'owner' }, { table: 'fits', column: 'owner' }];
      if ((await h.evalIn(PROBE, '1').catch(() => null)) !== 1 && (await h.open(dir, BOUNDS)) === null) throw new Error('the probe did not load');   // an earlier check may have left it stopped
      const m = await db(`migrate({ version: 1, statements: ${JSON.stringify(fm)}, owned: ${JSON.stringify(owned)} })`);
      if (typeof m === 'string' && m.startsWith('ERR')) throw new Error(`migrate gave ${show(m)}`);
      const ins = (sql: string, ...params: unknown[]) => ({ sql, params });
      const w = await db(`write({ statements: ${JSON.stringify([
        ins('insert into runs(id, owner, data) values (?, ?, ?)', 'job-a', 7, '{"pairs":2,"read":[["ref1",585]]}'),
        ins('insert into runs(id, owner, data) values (?, ?, ?)', 'job-b', 8, '{"pairs":1,"read":[]}'),
        ins('insert into fits(id, owner, name) values (?, ?, ?)', 'f-esi-7', 7, 'In-game fit of 7'),
        ins('insert into fits(id, owner, name) values (?, ?, ?)', 'f-draft', null, 'Draft (converted)'),
        ins('insert into folders(id, data) values (?, ?)', 'results', '{"name":"Conversion results 2026-11-10"}'),
      ])} })`);
      if (typeof w === 'string') throw new Error(`the write gave ${show(w)}`);
      const count = async (sql: string): Promise<number> => {
        const r = await db(`query({ sql: ${JSON.stringify(sql)} })`) as { rows?: number[][] } | string;
        if (typeof r === 'string') throw new Error(`query ${sql}: ${show(r)}`);
        return r.rows?.[0]?.[0] ?? -1;
      };
      const mf = h.registry.manifestOf(PROBE);
      if (!mf) throw new Error('harness: the probe is not registered');
      const st = storageFor(ud, mf, emptyGranted());
      st.set('ui:v1', { lastFit: 'f-draft', expanded: ['owner:char:7'], picks: [], lastCharacter: 7, damagePattern: 'em' });
      st.setInternal('__settings', { communitySearch: false });
      st.flush();
      // Character 7 leaves (the vault is stubbed: this host has none).
      (h as unknown as { vaultService: unknown }).vaultService = { remove: async () => undefined, trustedIds: async () => [8] };
      try { await h.ownerDeletes.removeCharacter(7); } catch (e) { throw new Error(`removeCharacter: ${String((e as Error).message)}`); }
      if ((await h.open(dir, BOUNDS)) === null) throw new Error('the probe did not load again after the removal');   // the owner-delete layer stopped it; the test host does not restart pages it opened itself
      if ((await count('select count(*) from runs where owner = 7')) !== 0) throw new Error('character 7 left a run row');
      if ((await count('select count(*) from fits where owner = 7')) !== 0) throw new Error('character 7 left a fit row');
      if ((await count('select count(*) from runs where owner = 8')) !== 1) throw new Error('another character\'s run went with it');
      if ((await count('select count(*) from fits where owner is null')) !== 1 || (await count('select count(*) from folders')) !== 1) throw new Error('NULL-owner rows (draft, results folder) must stay: they hold no character');
      const ui = storageFor(ud, mf, emptyGranted()).get('ui:v1') as { lastCharacter?: number; damagePattern?: string } | undefined;
      console.log(`INFO ST-FM: after the removal ui:v1 still holds lastCharacter ${String(ui?.lastCharacter)} and damagePattern ${String(ui?.damagePattern)} (host does not touch plugin storage on a removal; the page's dropAbsentCharacters clears the id at its next start)`);
      // Plugin reset: the database file and every storage key but __settings go.
      await (h as unknown as { resetPlugin(id: string, prompted: boolean, userData: string): Promise<void> }).resetPlugin(PROBE, true, ud);
      const left = fs.existsSync(dbDir) ? fs.readdirSync(dbDir).filter(f => f.startsWith('main.sqlite')) : [];
      if (left.length > 0) throw new Error(`the reset left ${left.join()} in the db directory`);
      const after = storageFor(ud, mf, emptyGranted()).snapshot();
      if (Object.keys(after).sort().join() !== '__settings') throw new Error(`the reset left storage keys ${Object.keys(after).join()}`);
    }],
    ['ST-C7-main-killed-during-a-running-statement-leaves-no-orphan', async () => {
      if (process.platform !== 'linux' && process.platform !== 'win32') return { skip: 'no kill-main check on this platform' };
      const argv = process.argv.slice(1).map(a => (a === '--test=store' ? '--test=store-orphan' : a));
      const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-store-orphan-')); // its own profile: the first app holds the single-instance lock of this one
      const child = spawn(process.execPath, argv, { env: { ...process.env, EVECYNO_TEST_USER_DATA: path.join(prof, 'electron'), CYNOD_DATA_DIR: path.join(prof, 'cynod') }, stdio: ['ignore', 'pipe', 'pipe'] });
      let pid = 0, buf = '';
      child.stdout.on('data', d => { buf += String(d); const m = /STORE_ORPHAN_PID (\d+)/.exec(buf); if (m) pid = Number(m[1]); });
      child.stderr.on('data', () => {});
      try {
        await waitFor('the second app\'s database process running a statement', 90_000, () => pid > 0);
        if (!alive(pid)) throw new Error('the database process was not alive before main was killed');
        if (process.platform === 'win32') spawnSync('taskkill.exe', ['/F', '/PID', String(child.pid)], { stdio: 'ignore' }); // /F without /T: only main dies, the database process must follow on its own
        else child.kill('SIGKILL');
        await waitFor('the database process ending with main', 5000, () => !alive(pid)).catch(e => { let st = ''; try { st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').slice(0, 80); } catch { /* gone */ } throw new Error(`${e.message} (${st}; child ${child.pid} alive ${child.pid ? alive(child.pid) : '?'}; me ${process.pid})`); });
      } finally { try { child.kill('SIGKILL'); } catch { /* already gone */ } if (pid > 0 && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } fs.rmSync(prof, { recursive: true, force: true }); }
    }],
  ];
  for (const [name, run] of checks) {
    try { const r = await run(); console.log(r && r.skip ? `SKIP ${name}: ${r.skip}` : `PASS ${name}`); }
    catch (e) { return done(false, `${name}: ${String((e as Error)?.message ?? e).split(out).join('<tmp>')}`); }
  }
  done(true);
}

/** --test=store-orphan: the second app of the orphan check. It starts a long query in its database process, prints the process's pid, and waits to be killed. */
export async function runStoreOrphanChild(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 120_000);
  const { host: h, dir } = setup(cynod, sharedPlugin(PROBE));
  if ((await h.open(dir, BOUNDS)) === null) return done(false, 'fixture plugin did not load');
  const mig = await h.evalIn(PROBE, wrap(`eveCyno.db.migrate({ version: 1, statements: ${JSON.stringify(SCHEMA)}, owned: [] })`));
  if (typeof mig === 'string') return done(false, `migrate gave ${mig}`);
  void h.evalIn(PROBE, wrap(`eveCyno.db.write({ statements: [{ sql: ${JSON.stringify(BURN)} }] })`)); // runs until the 30 s cap: main is killed long before
  await waitFor('the write in flight', 10_000, () => h.store.inFlight(PROBE)).catch(() => undefined);
  await sleep(500);
  const pid = storePidOf(PROBE); // not the first app's process: Linux by parent pid, Windows by this app's own metrics
  if (pid === undefined) return done(false, 'no database process found');
  console.log(`STORE_ORPHAN_PID ${pid}`);
  await sleep(60_000);
  done(false, 'not killed');
}
