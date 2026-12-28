// The pure parts of a plugin's database process launch (how it starts): its environment and the checked directory of its files. No Electron import,
// so selftest-storehost runs them. plugins.ts `spawnStoreProc` uses both.
import fs from 'node:fs';
import path from 'node:path';
import { coded } from './errors';
import { isPluginId } from './manifest';

/**
 * The environment of a plugin's database process: never main's own, which is the user's whole session. A non-empty object replaces it
 * (Chromium adds only DBUS_SESSION_BUS_ADDRESS); `{}` would give the child main's environment, so it is never empty. Windows needs its system root.
 * PK-store-spawn-env pins the keys.
 */
export function storeProcEnv(): Record<string, string> {
  const env: Record<string, string> = { EVECYNO_STORE: '1' };
  if (process.platform === 'win32') for (const k of ['SystemRoot', 'windir']) { const v = process.env[k]; if (v) env[k] = v; }
  return env;
}

/**
 * The directory of a plugin's database (`<userData>/plugins/<id>/db`), after these checks: the id passes `isPluginId` (no plugin input
 * reaches a path), `plugins/<id>` and `db` are real directories (made mode 0700), neither they nor an existing database file, `-wal` or `-shm` is a link,
 * and the real path of `db` is where it should be. Throws `unavailable` (no path in the message) when a check fails.
 */
export function storeDbDir(userData: string, id: string): string { return checkedDbDir(userData, id, true)!; }

/**
 * The same checks without making anything (deletes never create a database): the directory, or undefined when `plugins/<id>/db` does not exist. A link, a
 * non-directory or a path that resolves elsewhere throws `unavailable`, as in `storeDbDir`.
 */
export function existingDbDir(userData: string, id: string): string | undefined { return checkedDbDir(userData, id, false); }

function checkedDbDir(userData: string, id: string, create: boolean): string | undefined {
  const bad = (): Error => coded('unavailable', 'the database location is not usable');
  if (!isPluginId(id)) throw bad();
  const plugins = path.join(userData, 'plugins'), dir = path.join(plugins, id), db = path.join(dir, 'db');
  try {
    if (create) fs.mkdirSync(db, { recursive: true, mode: 0o700 });
    else {
      try { fs.lstatSync(db); } catch (e) { if ((e as { code?: unknown }).code === 'ENOENT') return undefined; throw e; }
    }
    for (const d of [dir, db]) { const st = fs.lstatSync(d); if (st.isSymbolicLink() || !st.isDirectory()) throw bad(); }
    for (const f of ['main.sqlite', 'main.sqlite-wal', 'main.sqlite-shm']) {
      try { if (fs.lstatSync(path.join(db, f)).isSymbolicLink()) throw bad(); } catch (e) { if ((e as { code?: unknown }).code !== 'ENOENT') throw bad(); }
    }
    if (fs.realpathSync(db) !== path.join(fs.realpathSync(userData), 'plugins', id, 'db')) throw bad();
  } catch { throw bad(); }
  return db;
}

/** The bytes the database files of a plugin take (`main.sqlite` and its `-wal`), for the Privacy row. Never creates anything; 0 when there is no database or the location is not usable. */
export function dbFileBytes(userData: string, id: string): number {
  let dir: string | undefined;
  try { dir = existingDbDir(userData, id); } catch { return 0; }
  if (dir === undefined) return 0;
  let total = 0;
  for (const f of ['main.sqlite', 'main.sqlite-wal']) { try { total += fs.statSync(path.join(dir, f)).size; } catch { /* not there */ } }
  return total;
}
