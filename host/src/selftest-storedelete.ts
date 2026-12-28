// Self-test of the owner-delete protocol.
// Run on the SHIPPED runtime (the real engine needs node:sqlite): ELECTRON_RUN_AS_NODE=1 electron dist/selftest-storedelete.js.
// Two rigs: a fake world (fake store, vault, pending file, plugins: the protocol and its order) and a real one (real StoreHost over a forked store-proc and real files).
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { coded } from './errors';
import { GrantStore, ScriptedPrompter, allowGrant, emptyGranted, ensureGrant, revokeGrant } from './grants';
import type { GrantHooks, GrantRecord } from './grants';
import { HostUiServer } from './hostui/server';
import { registerPrivacyUi } from './hostui/settings-privacy';
import type { ManifestV1, PermissionsV1 } from './manifest';
import { FilePendingStore, OwnerDeletes, mergeItem } from './ownerdelete';
import type { OwnerDeleteDeps, PendingItem, PendingStore } from './ownerdelete';
import { wipePlugin } from './reset';
import type { WipeDeps } from './reset';
import { StoreHost } from './storehost';
import type { StoreOps } from './storehost';
import { openEngine } from './store/engine.gen';
import { Uninstaller } from './uninstall';
import type { UninstallDeps, UninstallState } from './uninstall';
import { existingDbDir, storeDbDir } from './storepath';
import { GestureCredits } from './gesture';
import { FilesService } from './files';
import type { FileDialogs } from './files';
import { DbBackup } from './dbbackup';
import { trySymlink } from './symlinktest';
import { selftest } from './selfcheck';

const suite = selftest('storedelete');
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => { const w = console.warn, e = console.error; console.warn = () => {}; console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.error = e; } };
const run = async (label: string, fn: () => string | Promise<string>) => {
  let r: string;
  try { r = await fn(); } catch (e) { r = `threw: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`; }
  console.log(`${r === '' ? 'PASS' : 'FAIL'} ${label}${r ? `: ${r}` : ''}`);
  suite.count(r === '');
};
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-storedelete-'));
let tn = 0;
const fresh = (): string => { const d = path.join(tmpRoot, `t${tn++}`); fs.mkdirSync(d, { recursive: true }); return d; };
const sha = (f: string): string => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'ok'; } catch (e) { return (e as { code?: string }).code ?? (e as Error).message; } };

// ---- the fake world ----------------------------------------------------------------------------------------------------------------------------
type FakeDb = { rows: { owner: number | null }[]; corrupt: string[]; newer?: boolean; damagedAgain?: boolean };
class MemPending implements PendingStore {
  items: Record<string, PendingItem> = {};
  failSave = false;
  failWhen?: (items: Record<string, PendingItem>) => boolean;
  saves = 0;
  load(): Record<string, PendingItem> { return structuredClone(this.items); }
  save(items: Record<string, PendingItem>): void { this.saves++; if (this.failSave || this.failWhen?.(items)) throw coded('unavailable', 'pending file'); this.items = structuredClone(items); }
}
const tick = (): Promise<void> => new Promise<void>(r => setImmediate(r));

function world(over: { plugins?: string[]; running?: string[]; orphans?: string[]; vault?: number[] } = {}) {
  const trust = { on: true };   // false: vault.list answers null (the keychain is closed)
  const ud = fresh();
  const log: string[] = [];
  const dbs = new Map<string, FakeDb>();
  const backups = new Map<string, FakeDb>();
  const registered = over.plugins ?? ['dev.test.a', 'dev.test.b'];
  for (const id of [...registered, ...(over.orphans ?? [])]) dbs.set(id, { rows: [{ owner: 1 }, { owner: 2 }, { owner: null }], corrupt: [] });
  const running = new Set(over.running ?? []);
  const vault = new Set(over.vault ?? [1, 2, 3]);
  const faults = new Map<string, Error>();            // 'ownerDelete:dev.test.a' | 'deleteFiles:dev.test.a' | 'vault.remove'
  const open = new Map<string, number>();
  let maxOpen = 0;
  const quotas: Record<string, number> = {};
  const fault = (k: string): void => { const e = faults.get(k); if (e) throw e; };
  const ops = (id: string): StoreOps => {
    const db = dbs.get(id)!;
    return {
      ownerDelete: async ids => { log.push(`ownerDelete:${id}:${ids.join('+')}`); await tick(); fault(`ownerDelete:${id}`); if (db.newer) throw coded('unavailable', 'newer_file'); if (db.damagedAgain) throw coded('unavailable', 'damaged_again'); db.rows = db.rows.filter(r => r.owner === null || !ids.includes(r.owner)); },
      ownerKeep: async keep => { log.push(`ownerKeep:${id}:${keep.join('+')}`); await tick(); fault(`ownerDelete:${id}`); if (db.newer) throw coded('unavailable', 'newer_file'); if (db.damagedAgain) throw coded('unavailable', 'damaged_again'); db.rows = db.rows.filter(r => r.owner === null || keep.includes(r.owner)); },
      ownedWipe: async () => { log.push(`ownedWipe:${id}`); await tick(); fault(`ownedWipe:${id}`); db.rows = db.rows.filter(r => r.owner === null); },
      wipeAll: async () => { log.push(`wipeAll:${id}`); db.rows = []; },
      sweep: async allowed => { log.push(`sweep:${id}`); await tick(); fault(`ownerDelete:${id}`); db.rows = db.rows.filter(r => r.owner === null || allowed.includes(r.owner)); },
      removeQuarantined: async () => { log.push(`removeQuarantined:${id}`); db.corrupt = []; },
      backup: async () => { log.push(`backup:${id}`); },
      verifyBackup: async () => { log.push(`verifyBackup:${id}`); },
    };
  };
  const store = {
    close: async (id: string) => { log.push(`close:${id}`); },
    whileOpen: async <T>(id: string, quotaMB: number, fn: (o: StoreOps) => Promise<T>): Promise<T> => {
      if (!dbs.has(id)) throw coded('not_found', 'no database');
      quotas[id] = quotaMB;
      const n = (open.get(id) ?? 0) + 1; open.set(id, n); maxOpen = Math.max(maxOpen, n);
      log.push(`open:${id}`);
      try { return await fn(ops(id)); } finally { open.set(id, (open.get(id) ?? 1) - 1); log.push(`shut:${id}`); }
    },
    restoreFile: async (id: string, quotaMB: number, src: string, after?: (o: StoreOps) => Promise<void>) => {
      log.push(`restoreFile:${id}`); quotas[id] = quotaMB; await tick(); fault(`restore:${id}`);
      const db = dbs.get(id); if (!db) throw coded('not_found', 'no database');
      const file = backups.get(src); if (!file) throw coded('unavailable', 'bad_backup');
      db.rows = structuredClone(file.rows);
      if (after) { try { await after(ops(id)); } catch (e) { throw Object.assign(e as Error, { swapped: true }); } }
    },
    deleteFiles: async (id: string) => { log.push(`deleteFiles:${id}`); await tick(); fault(`deleteFiles:${id}`); const db = dbs.get(id); if (db?.newer) return; dbs.delete(id); },
  } as unknown as OwnerDeleteDeps['store'];
  const pending = new MemPending();
  const grantOf = new Map<string, 'all' | 'none' | number[]>();
  const pruned: number[] = [], notices: string[] = [], lines: string[] = [], whys: string[] = [];
  const timers: { f: () => void; ms: number }[] = [];   // the retry timer of a failed sweep: a case fires it by hand (`fire`)
  const clock = {
    log: (m: string): void => { lines.push(m); },
    timers: { setTimeout: (f: () => void, ms: number): unknown => { const t = { f, ms }; timers.push(t); return t; }, clearTimeout: (t: unknown): void => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); } },
  };
  /** Runs the pending timers and lets the retry finish; returns their delays. */
  const fire = async (): Promise<string> => { const due = timers.splice(0); for (const t of due) t.f(); for (let i = 0; i < 50; i++) await tick(); return due.map(t => t.ms).join(); };
  const build = (): OwnerDeletes => new OwnerDeletes({
    userData: ud, pending, store,
    plugins: {
      withDb: () => registered.map(id => ({ id, quotaMB: 8 })), isRunning: id => running.has(id),
      stop: async id => { log.push(`stop:${id}`); fault('stop'); running.delete(id); }, start: async (id, why) => { log.push(`start:${id}`); whys.push(`${id}:${why ?? ''}`); running.add(id); },
    },
    ...clock,
    vault: {
      remove: async id => { log.push(`vault.remove:${id}`); await tick(); fault('vault.remove'); vault.delete(id); fault('after:vault.remove'); },
      list: async () => (trust.on ? [...vault] : null),
    },
    granted: id => grantOf.get(id) ?? 'all', pruneSelected: id => { pruned.push(id); }, failedNotice: id => { notices.push(id); },
  });
  const ownersOf = (id: string): string => (dbs.get(id)?.rows ?? []).map(r => r.owner ?? 'n').join();
  return { trust, ud, log, dbs, backups, grantOf, running, vault, faults, pending, pruned, notices, lines, whys, timers, fire, registered, build, od: build(), ownersOf, quotas, maxOpen: () => maxOpen };
}
/** Runs an owner-delete call and records a throw as a finding, so the assertions after it still run. */
const attempt = async (bad: string[], label: string, fn: () => Promise<unknown>): Promise<void> => { try { await quiet(fn); } catch (e) { bad.push(`${label}: ${(e as Error).message}`); } };
const at = (log: string[], e: string): number => log.indexOf(e);

// ---- the real rig (a forked store-proc over real files) ---------------------------------------------------------------------------------------
const MARK = 'ZZMARKER-owner-one-secret';
async function makeDb(ud: string, id: string, o: { corruptCopy?: boolean } = {}): Promise<string> {
  const dir = storeDbDir(ud, id), file = path.join(dir, 'main.sqlite');
  const eng = openEngine({ DatabaseSync, file, pluginId: id, quotaPages: 8 * 256, firstInSession: true });
  const m = await eng.migrate({ version: 1, statements: ['CREATE TABLE asset (id INTEGER PRIMARY KEY, owner INTEGER, v TEXT) STRICT', 'CREATE INDEX asset_owner ON asset(owner)', 'CREATE TABLE loc (id INTEGER PRIMARY KEY, v TEXT) STRICT',
    'CREATE VIRTUAL TABLE note USING fts5(o UNINDEXED, body)'], owned: [{ table: 'asset', column: 'owner' }, { table: 'note', column: 'o' }] } as never);
  void m;
  const w = (sql: string, params: unknown[]) => eng.write({ statements: [{ sql, params }] } as never);
  for (const [owner, text] of [[1, MARK], [2, 'other-owner'], [null, 'local-row']] as const) {
    await w('INSERT INTO asset(owner, v) VALUES (?, ?)', [owner, text]);
    await w('INSERT INTO note(o, body) VALUES (?, ?)', [owner, text]);
  }
  await w('INSERT INTO loc(v) VALUES (?)', ['plugin-local-text']);   // plugin-local text: it stays
  eng.close();
  if (o.corruptCopy) { fs.copyFileSync(file, `${file}.corrupt-1700000000`); }
  return file;
}
function realStore(ud: string, withDir = false, notices?: string[]): StoreHost {
  return new StoreHost({
    ...(withDir ? { dbDir: (id: string) => existingDbDir(ud, id) } : {}),
    spawn: id => {
      const c = fork(path.join(__dirname, 'store-proc.js'), [], { cwd: path.join(ud, 'plugins', id, 'db'), execPath: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1', EVECYNO_STORE: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      c.on('error', () => undefined);
      return { postMessage: (m: unknown) => { c.send(m as never); }, on: (ev: string, fn: (...a: any[]) => void) => { c.on(ev, fn); }, kill: () => c.kill() };
    },
    timers: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t as NodeJS.Timeout) }, now: () => Date.now(),
    makePorts: () => ({ forProc: null, forPreload: null }), sendToPage: () => undefined, notice: (id, kind) => { notices?.push(`${id}:${kind}`); }, log: () => undefined,
  });
}
const count = (file: string, sql: string, ...p: number[]): number => { const d = new DatabaseSync(file); try { return (d.prepare(sql).get(...p) as { c: number }).c; } finally { d.close(); } };
const hasBytes = (file: string, s: string): boolean => fs.existsSync(file) && fs.readFileSync(file).includes(Buffer.from(s));

async function main(): Promise<void> {
  await run('A4-E1-every-db', async () => {
    const w = world({ plugins: ['dev.test.a', 'dev.test.b'], running: ['dev.test.a'] });
    const ud = fresh();
    const fa = await makeDb(ud, 'dev.test.a'), fb = await makeDb(ud, 'dev.test.b'), fc = await makeDb(ud, 'dev.test.orphan', { corruptCopy: true });
    const host = realStore(ud);
    const running = new Set(['dev.test.a']), started: string[] = [];
    const od = new OwnerDeletes({
      userData: ud, pending: w.pending, store: host,
      plugins: { withDb: () => [{ id: 'dev.test.a', quotaMB: 8 }, { id: 'dev.test.b', quotaMB: 8 }], isRunning: id => running.has(id), stop: async id => { running.delete(id); await host.close(id); }, start: async id => { started.push(id); running.add(id); } },
      vault: { remove: async () => undefined, list: async () => [2, 3] }, granted: () => 'all', pruneSelected: id => { w.pruned.push(id); }, failedNotice: () => undefined,
    });
    try {
      await od.removeCharacter(1);
      const bad: string[] = [];
      for (const f of [fa, fb, fc]) {
        const tag = path.basename(path.dirname(path.dirname(f)));
        if (!fs.existsSync(f)) bad.push(`${tag} file gone`);
        if (count(f, 'select count(*) c from asset where owner = ?', 1) !== 0) bad.push(`${tag} asset rows of 1 remain`);
        if (count(f, 'select count(*) c from note where o = ?', 1) !== 0) bad.push(`${tag} fts5 rows of 1 remain`);
        if (count(f, 'select count(*) c from asset where owner = ?', 2) !== 1) bad.push(`${tag} rows of 2 changed`);
        if (count(f, 'select count(*) c from asset where owner is null') !== 1) bad.push(`${tag} local row changed`);
        if (count(f, 'select count(*) c from loc') !== 1) bad.push(`${tag} local table changed`);
      }
      if (fs.readdirSync(path.dirname(fc)).some(n => n.includes('.corrupt-'))) bad.push('the orphan .corrupt-* copy remains');
      if (Object.keys(w.pending.items).length !== 0) bad.push('the pending record was not cleared');
      if (!w.pruned.includes(1)) bad.push('grants.selected not pruned');
      if (started.join() !== 'dev.test.a') bad.push(`restarted ${started.join() || 'nothing'}, want only the plugin that ran`);
      return bad.join('; ');
    } finally { await host.stopAll(); }
  });

  await run('A4-E1-vault-fails', async () => {
    const a = world({ running: ['dev.test.a'] });
    a.faults.set('vault.remove', coded('unavailable', 'keychain_unavailable'));
    const code = await codeOf(a.od.removeCharacter(1));
    const bad: string[] = [];
    if (code === 'ok') bad.push('a failed vault.remove resolved');
    if (a.ownersOf('dev.test.a') !== '1,2,n' || a.ownersOf('dev.test.b') !== '1,2,n') bad.push('rows were deleted although vault.remove failed with the id still listed');
    if (Object.keys(a.pending.items).length !== 0) bad.push('the record was not cleared');
    if (!a.running.has('dev.test.a')) bad.push('the running plugin was not restarted');
    const b = world();
    b.faults.set('vault.remove', coded('internal', 'index write'));
    b.vault.delete(1);                                      // the character is already out of vault.list when the error arrives
    const code2 = await codeOf(b.od.removeCharacter(1));
    if (code2 !== 'ok') bad.push(`an index-write error with the id gone gave ${code2}, want removed`);
    if (b.ownersOf('dev.test.a') !== '2,n') bad.push(`rows of the gone id remain: ${b.ownersOf('dev.test.a')}`);
    return bad.join('; ');
  });

  await run('A4-E1-delete-fails-holds', async () => {
    const w = world({ running: ['dev.test.a'] });
    w.faults.set('ownerDelete:dev.test.a', coded('unavailable', 'busy'));
    const bad: string[] = [];
    if (await codeOf(w.od.removeCharacter(1)) !== 'ok') bad.push('a failed delete undid the removal');
    if (w.vault.has(1)) bad.push('the character is still in the vault');
    const rec = w.pending.items['dev.test.a'];
    if (!rec || !(Array.isArray(rec.owned) ? rec.owned.includes(1) : rec.owned === 'all' || rec.file)) bad.push('no record kept for dev.test.a');
    if (w.pending.items['dev.test.b']) bad.push('dev.test.b still has a record');
    if (w.log.includes('start:dev.test.a')) bad.push('dev.test.a was restarted with its delete owed');
    if (!w.od.blocked('dev.test.a') || w.od.blocked('dev.test.b')) bad.push('the start gate does not hold exactly dev.test.a');
    if (!w.od.owing().includes('dev.test.a')) bad.push('no Retry row for dev.test.a');
    w.faults.delete('ownerDelete:dev.test.a');
    await w.build().replay();
    if (w.ownersOf('dev.test.a') !== '2,n') bad.push(`replay did not delete: ${w.ownersOf('dev.test.a')}`);
    if (Object.keys(w.pending.items).length !== 0) bad.push('replay left a record');
    if (!w.log.includes('start:dev.test.a')) bad.push('replay did not start dev.test.a');
    const n = world();
    n.dbs.get('dev.test.a')!.newer = true;
    await n.od.removeCharacter(1);
    if (!n.dbs.has('dev.test.a') || n.log.includes('deleteFiles:dev.test.a')) bad.push('a newer_file was deleted');
    if (!n.pending.items['dev.test.a'] || n.vault.has(1)) bad.push('newer_file: the record is not kept or the vault removal was blocked');
    return bad.join('; ');
  });

  await run('A4-E1-no-resync', async () => {
    const w = world({ running: ['dev.test.a', 'dev.test.b'] });
    await w.od.removeCharacter(1);
    const L = w.log;
    const rm = at(L, 'vault.remove:1');
    const bad: string[] = [];
    for (const id of ['dev.test.a', 'dev.test.b']) {
      const del = at(L, `ownerDelete:${id}:1`);
      if (!(at(L, `stop:${id}`) >= 0 && at(L, `stop:${id}`) < rm && rm < del)) bad.push(`${id}: want stop < vault.remove < delete, got ${L.join(' ')}`);
      if (at(L, `start:${id}`) >= 0 && at(L, `start:${id}`) < del) bad.push(`${id} started before its delete`);
    }
    if (L.filter(e => e.startsWith('start:')).some(e => at(L, e) < rm)) bad.push('a plugin started before the vault removal (it could read the character again)');
    return bad.join('; ');
  });

  const mf = (permissions: PermissionsV1, version = '1.0.0'): ManifestV1 => ({ id: 'acme.demo', name: 'Demo', version, engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: ['onStartup'], permissions: { storage: { quotaMB: 5 }, ...permissions }, contributes: {} });
  const grantStore = (rec: Partial<GrantRecord> & { granted: ReturnType<typeof emptyGranted> }): GrantStore => {
    const s = new GrantStore(path.join(fresh(), 'g.json')); s.load();
    s.set({ pluginId: 'acme.demo', version: '1.0.0', decidedAt: 'x', ...rec });
    return s;
  };
  await run('A4-E2-narrow-prompt', async () => {
    const bad: string[] = [];
    const s = grantStore({ granted: { ...emptyGranted(), characters: 'selected', selected: [1, 2] } });
    const seen: { keep: unknown; sel: number[] }[] = [];
    const hooks: GrantHooks = { narrow: keep => { seen.push({ keep, sel: [...(s.get('acme.demo')?.granted.selected ?? [])] }); } };
    const g = await ensureGrant(s, new ScriptedPrompter([{ decision: 'allow', selected: [2] }]), mf({ characters: 'selected', esi: ['esi-skills.read_skills.v1'] }, '1.1.0'), {}, hooks);
    if (g === null || g.selected.join() !== '2') bad.push(`the grant was ${JSON.stringify(g?.selected)}`);
    if (seen.length !== 1 || JSON.stringify(seen[0]?.keep) !== '[2]') bad.push(`narrow called ${seen.length} times with ${JSON.stringify(seen[0]?.keep)}, want once with [2]`);
    else if (seen[0]!.sel.join() !== '1,2') bad.push('narrow ran after the record changed');
    const s2 = grantStore({ granted: { ...emptyGranted(), characters: 'selected', selected: [1, 2] } });
    const g2 = await quiet(() => ensureGrant(s2, new ScriptedPrompter([{ decision: 'allow', selected: [2] }]), mf({ characters: 'selected', esi: ['esi-skills.read_skills.v1'] }, '1.1.0'), {}, { narrow: () => { throw coded('unavailable', 'delete'); } }));
    if (g2 !== null || s2.get('acme.demo')?.granted.selected.join() !== '1,2') bad.push('a failed narrow did not keep the old grant (N1)');
    return bad.join('; ');
  });
  await run('A4-E2-narrow-allow', async () => {
    const bad: string[] = [];
    // a record that still lists [1, 2] while `characters` is revoked (an older record): Allow with the pick [2] shrinks the selection
    const s = grantStore({ granted: { ...emptyGranted(), characters: 'selected', selected: [1, 2] }, revoked: ['characters'] });
    const seen: unknown[] = [];
    await allowGrant(s, new ScriptedPrompter([{ decision: 'allow', selected: [2] }]), mf({ characters: 'selected' }), {}, ['characters'], { narrow: keep => { seen.push(keep); } });
    if (JSON.stringify(seen) !== '[[2]]') bad.push(`narrow saw ${JSON.stringify(seen)}, want [[2]]`);
    // the owner-delete step itself: a running plugin is stopped first, started after; a failed delete rejects and restarts it
    const w = world({ running: ['dev.test.a'] });
    await attempt(bad, 'narrow', () => w.od.narrow('dev.test.a', [2]));
    // the delete is "every owner not in the keep list" (ownerKeep): the host does not list the owners of the plugin's database
    if (at(w.log, 'stop:dev.test.a') < 0 || at(w.log, 'stop:dev.test.a') > at(w.log, 'ownerKeep:dev.test.a:2') || at(w.log, 'start:dev.test.a') < at(w.log, 'ownerKeep:dev.test.a:2')) bad.push(`order: ${w.log.join(' ')}`);
    if (w.ownersOf('dev.test.a') !== '2,n') bad.push(`rows after the narrow: ${w.ownersOf('dev.test.a')}`);
    const f = world({ running: ['dev.test.a'] });
    f.faults.set('ownerDelete:dev.test.a', coded('unavailable', 'busy'));
    const code = await quiet(() => codeOf(f.od.narrow('dev.test.a', [2])));
    if (code === 'ok') bad.push('a failed narrow delete resolved');
    if (!f.running.has('dev.test.a')) bad.push('the plugin was not restarted after the failed narrow (N1)');
    return bad.join('; ');
  });

  await run('A4-E2-update-narrow', async () => {
    const bad: string[] = [];
    const calls = async (rec: Parameters<typeof grantStore>[0], m: ManifestV1, ask?: { selected: number[] }, o?: Parameters<typeof ensureGrant>[5]): Promise<unknown[]> => {
      const s = grantStore(rec); const seen: unknown[] = [];
      await quiet(() => ensureGrant(s, new ScriptedPrompter([ask ? { decision: 'allow', selected: ask.selected } : { decision: 'allow' }]), m, {}, { narrow: keep => { seen.push(keep); } }, o));
      return seen;
    };
    const none = await calls({ granted: { ...emptyGranted(), characters: 'all' } }, mf({}, '1.1.0'));
    if (JSON.stringify(none) !== '["none"]') bad.push(`all -> none: ${JSON.stringify(none)}, want ["none"]`);
    const sel = await calls({ granted: { ...emptyGranted(), characters: 'all' } }, mf({ characters: 'selected' }, '1.1.0'));
    if (!(sel.length === 1 && (sel[0] === 'none' || (Array.isArray(sel[0]) && sel[0].length === 0)))) bad.push(`all -> selected with no record of a narrowing: ${JSON.stringify(sel)}, want none or []`);
    const fresh3 = await calls({ granted: { ...emptyGranted(), characters: 'selected', selected: [1, 2] } }, mf({ characters: 'selected' }, '1.0.0'), { selected: [3] }, { recordDeny: false, fresh: true });
    if (JSON.stringify(fresh3) !== '[[3]]') bad.push(`fresh ask over a stale record: ${JSON.stringify(fresh3)}, want [[3]]`);
    return bad.join('; ');
  });

  const privacyRig = () => {
    const man = mf({ characters: 'all' });
    const rec: GrantRecord = { pluginId: 'acme.demo', version: '1.0.0', decidedAt: 'x', granted: { ...emptyGranted(), characters: 'all' } };
    const revokes: { id: string; kind: string; opts: unknown }[] = [];
    const hs = new Map<string, (...a: any[]) => unknown>();
    const server = new HostUiServer({ handle: (ch: string, fn: (...a: any[]) => unknown) => { hs.set(ch, fn); } } as never);
    server.attach({ id: 1, send: () => {} } as never, 'main');
    registerPrivacyUi(server, {
      registry: { list: () => [{ id: 'acme.demo' }], manifestOf: id => (id === 'acme.demo' ? man : undefined), revoke: async (id, kind, opts) => { revokes.push({ id, kind, opts }); }, allow: async () => 'granted', allowOptional: async () => 'granted', declineOptional: async () => {}, reconsider: async () => {}, onState: () => {}, onDropped: () => {} },
      grants: { get: () => rec, onChange: () => {} }, clipboard: { isEnabled: () => false, setEnabled: () => {}, paused: () => false, onWatchingChange: () => {} },
      colorClass: () => 'c-x', characters: () => [], onCharacters: () => {},
    });
    const call = (p: unknown) => hs.get('host:call')!({ sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'privacy.revoke', p, false) as Promise<{ ok: boolean; error?: { code?: string } }>;
    return { revokes, call };
  };
  await run('A4-E3-revoke-box-off', async () => {
    const bad: string[] = [];
    const { revokes, call } = privacyRig();
    await call({ pluginId: 'acme.demo', kind: 'characters' });
    await call({ pluginId: 'acme.demo', kind: 'characters', deleteOwn: false });
    for (const r of revokes) if ((r.opts as { deleteOwn?: boolean } | undefined)?.deleteOwn === true) bad.push('box off reached the registry as on');
    if (revokes.length !== 2 || revokes.some(r => (r.opts as { deleteOwn?: unknown } | undefined)?.deleteOwn !== false)) bad.push(`the registry must get an explicit deleteOwn false for box off: ${JSON.stringify(revokes.map(r => r.opts))}`);
    // the grant layer: box off deletes the owned rows only, once, after the page is stopped and before the record changes
    const s = grantStore({ granted: { ...emptyGranted(), characters: 'all' } });
    const L: string[] = [];
    await revokeGrant(s, mf({ characters: 'all' }), 'characters', { beforeWipe: () => { L.push('stop'); }, wipe: () => { L.push('wipe'); }, ownerDelete: mode => { L.push(`delete:${mode}`); } });
    if (L.join() !== 'stop,delete:rows,wipe' && L.join() !== 'stop,wipe,delete:rows') bad.push(`revoke with the box off ran ${L.join() || 'no owner delete'}, want one delete:rows after stop`);
    if (!s.get('acme.demo')?.revoked?.includes('characters')) bad.push('the revoke was not recorded');
    return bad.join('; ');
  });
  await run('A4-E4-revoke-box-on', async () => {
    const bad: string[] = [];
    const { revokes, call } = privacyRig();
    await call({ pluginId: 'acme.demo', kind: 'characters', deleteOwn: true });
    if ((revokes[0]?.opts as { deleteOwn?: boolean } | undefined)?.deleteOwn !== true) bad.push('deleteOwn true did not reach the registry');
    const wrong = await call({ pluginId: 'acme.demo', kind: 'characters', deleteOwn: 'yes' });
    if (wrong.ok || wrong.error?.code !== 'bad_params') bad.push(`a non-boolean deleteOwn gave ${JSON.stringify(wrong)}, want bad_params`);
    const s = grantStore({ granted: { ...emptyGranted(), characters: 'all' } });
    const L: string[] = [];
    await revokeGrant(s, mf({ characters: 'all' }), 'characters', { beforeWipe: () => { L.push('stop'); }, wipe: () => { L.push('wipe'); }, ownerDelete: mode => { L.push(`delete:${mode}`); } }, { deleteOwn: true });
    if (!L.includes('delete:file') || L.includes('delete:rows')) bad.push(`revoke with the box on ran ${L.join()}, want delete:file only`);
    // the file path: the database file goes, never the whole data dir (storage.json follows the data reset filter)
    const w = world();
    await attempt(bad, 'revoke(file)', () => w.od.revoke('dev.test.a', true));
    if (!w.log.includes('deleteFiles:dev.test.a') || w.log.includes('ownedWipe:dev.test.a')) bad.push(`OwnerDeletes.revoke(file) ran ${w.log.join(' ')}`);
    const r = world();
    await attempt(bad, 'revoke(rows)', () => r.od.revoke('dev.test.a', false));
    if (!r.log.includes('ownedWipe:dev.test.a') || r.log.includes('deleteFiles:dev.test.a') || r.ownersOf('dev.test.a') !== 'n') bad.push(`OwnerDeletes.revoke(rows) ran ${r.log.join(' ')}`);
    return bad.join('; ');
  });

  await run('A4-E5-three-entries', async () => {
    const bad: string[] = [];
    const wipeDeps = (over: Partial<WipeDeps>, hits: string[]): WipeDeps => ({
      storage: () => ({ snapshot: () => ({}), replaceAll: () => {} }), issued: () => new Set(), clearPartition: async () => {}, notice: id => { hits.push(`notice:${id}`); },
      failed: id => { hits.push(`failed:${id}`); }, database: async id => { hits.push(`database:${id}`); }, ...over,
    });
    // the three entries (a prompt, a start, a staged install) all end in wipePlugin
    for (const [entry, prompted] of [['prompt', true], ['start', false], ['resetStaged', false]] as const) {
      const hits: string[] = [];
      await quiet(() => wipePlugin(wipeDeps({}, hits), 'acme.demo', prompted));
      if (!hits.includes('database:acme.demo')) bad.push(`${entry}: wipePlugin did not delete the database`);
    }
    // a failed delete is a failed wipe: the notice, the error, and (in the grant layer) the old grant
    const hits: string[] = [];
    const err = await quiet(() => wipePlugin(wipeDeps({ database: async () => { throw coded('unavailable', 'busy'); } }, hits), 'acme.demo', true).then(() => 'resolved', () => 'threw'));
    if (err !== 'threw' || !hits.includes('failed:acme.demo')) bad.push(`a failed database delete gave ${err} and ${JSON.stringify(hits)}, want a throw and the wipeFailedNotice hook`);
    // no db/ is made for a plugin that has none
    const w = world({ plugins: ['dev.test.a'] });
    w.dbs.delete('dev.test.a');
    await attempt(bad, 'resetFile', () => w.od.resetFile('dev.test.a'));
    if (w.log.some(e => e.startsWith('open:')) || fs.existsSync(path.join(w.ud, 'plugins', 'dev.test.a', 'db'))) bad.push('resetFile created or opened a database that did not exist');
    // A reset whose grant record could not be saved must not leave the plugin running on an unsaved state
    const file = path.join(fresh(), 'g.json');
    let failWrites = false;
    const gs = new GrantStore(file, { write: (f: string, d: string) => { if (failWrites) throw new Error('disk'); fs.writeFileSync(f, d); } } as never); gs.load();
    gs.set({ pluginId: 'acme.demo', version: '1.0.0', decidedAt: 'x', granted: { ...emptyGranted(), flags: { ...emptyGranted().flags, windows: true } } });
    failWrites = true;
    let wipes = 0;
    const out = await quiet(() => ensureGrant(gs, new ScriptedPrompter([{ decision: 'allow' }]), mf({ windows: true, network: ['https://x.example'] }, '1.1.0'), {}, { wipe: () => { wipes++; } }).then(g => g, () => null));
    if (wipes !== 1) bad.push(`the A5 wipe ran ${wipes} times, want 1`);
    if (out !== null) bad.push('the plugin was granted and started although its reset state could not be saved (a restart would delete again)');
    return bad.join('; ');
  });

  await run('A4-E6-uninstall', async () => {
    const bad: string[] = [];
    const ID = 'dev.evecyno.x';
    const calls: string[] = [], states: UninstallState[] = [];
    const dir = path.join(fresh(), ID); fs.mkdirSync(dir);
    let busy = true;
    const gone = new Set<string>();
    const rec = (n: string) => (id?: string) => { calls.push(`${n}:${id ?? ''}`); };
    const deps: UninstallDeps = {
      info: id => (id === ID && !gone.has(id) ? { name: 'Xray', version: '1.0.0', colorClass: 'c', icon: 'plugin', dir } : undefined), removable: () => true, bundled: () => false, pluginDir: () => dir,
      closePopout: rec('closePopout'), unregister: async id => { calls.push(`unregister:${id}`); gone.add(id); }, forgetClipboardSubs: rec('forgetClipboardSubs'),
      forgetStorage: rec('forgetStorage'), disposeStorage: rec('disposeStorage'),
      removeDatabase: async id => { calls.push(`removeDatabase:${id}`); if (busy) throw Object.assign(new Error('x'), { code: 'EBUSY' }); },
      removeDataDir: rec('removeDataDir'), clearPartition: async () => {}, forgetEsi: async () => {},
      forgetTile: rec('forgetTile'), clearTexts: rec('clearTexts'), forgetLostSettings: rec('forgetLostSettings'), dropNotifications: rec('dropNotifications'), forgetPrefs: rec('forgetPrefs'), forgetAi: rec('forgetAi'), revokeGrant: rec('revokeGrant'),
      forgetIssuedKeys: rec('forgetIssuedKeys'), dropClipboardFlag: rec('dropClipboardFlag'), forgetPopout: rec('forgetPopout'), flushStores: () => {}, removeFiles: rec('removeFiles'), onState: s => { states.push(s); },
    };
    const u = new Uninstaller(deps);
    const first = await quiet(() => u.run(ID));
    if (!calls.some(c => c.startsWith('removeDatabase'))) bad.push('step 2 never called removeDatabase');
    if (first.phase !== 'failed' || first.step !== 2) bad.push(`a busy database gave ${first.phase} step ${first.step}, want failed at step 2`);
    if (calls.some(c => c.startsWith('removeDataDir') || c.startsWith('forgetTile'))) bad.push('the run went on after the database delete failed');
    busy = false;
    const second = await quiet(() => u.run(ID)).catch((e: Error) => ({ phase: `threw ${(e as { code?: string }).code ?? e.message}` }));
    if (second.phase !== 'done') bad.push(`the retry gave ${second.phase}`);
    if (calls.filter(c => c.startsWith('unregister')).length !== 1) bad.push('step 1 repeated on the retry');
    if (calls.filter(c => c.startsWith('removeDatabase')).length !== 2) bad.push('the retry did not resume at removeDatabase');
    if (!(calls.indexOf(`unregister:${ID}`) < calls.indexOf(`removeDatabase:${ID}`) && calls.indexOf(`removeDatabase:${ID}`) < calls.indexOf(`removeDataDir:${ID}`))) bad.push('the order is not unregister, removeDatabase, removeDataDir');
    // the data of the step through the protocol: a pending record of the same id merges or drops
    const w = world({ plugins: ['dev.test.a'] });
    w.pending.items['dev.test.a'] = { owned: [1], at: 1, tries: 0 };
    await attempt(bad, 'uninstallData', () => w.od.uninstallData('dev.test.a'));
    if (w.pending.items['dev.test.a'] && !w.pending.items['dev.test.a']!.file) bad.push('uninstall left a rows-only record for a deleted plugin');
    if (w.dbs.has('dev.test.a')) bad.push('uninstallData left the database');
    return bad.join('; ');
  });

  await run('A4-E7-fresh-id', async () => {
    const bad: string[] = [];
    const a = world({ plugins: ['dev.test.a'] });
    await a.od.freshInstall('dev.test.a', false);
    if (a.dbs.has('dev.test.a') || !a.log.includes('deleteFiles:dev.test.a')) bad.push('a fresh ask over a leftover database did not delete it');
    if (a.log.includes('start:dev.test.a')) bad.push('the plugin started before the delete');
    const b = world({ plugins: ['dev.test.a'] });
    await b.od.freshInstall('dev.test.a', true);
    if (!b.dbs.has('dev.test.a') || b.log.some(e => e.startsWith('deleteFiles') || e.startsWith('ownedWipe'))) bad.push('a reload of the same folder deleted the database');
    const c = world({ plugins: ['dev.test.a'] });
    c.dbs.delete('dev.test.a');
    await c.od.freshInstall('dev.test.a', false);
    if (c.log.some(e => e.startsWith('open:')) || fs.existsSync(path.join(c.ud, 'plugins', 'dev.test.a', 'db'))) bad.push('a fresh id with no database got one made');
    return bad.join('; ');
  });

  // The trusted sweep
  await run('A4-sweep-trusted-only', async () => {
    const bad: string[] = [];
    // untrusted list (probing, keychain_unavailable, vault_corrupt all end as list() === null): nothing is deleted, nothing stays owed, no plugin is stopped
    const u = world({ running: ['dev.test.a'], vault: [] });
    u.trust.on = false;
    await attempt(bad, 'sweep untrusted', () => u.od.sweep());
    if (u.ownersOf('dev.test.a') !== '1,2,n' || u.ownersOf('dev.test.b') !== '1,2,n') bad.push(`an untrusted sweep deleted rows: ${u.ownersOf('dev.test.a')} | ${u.ownersOf('dev.test.b')}`);
    if (u.log.some(e => e.startsWith('open:') || e.startsWith('stop:'))) bad.push('an untrusted sweep opened a database or stopped a plugin');
    if (Object.keys(u.pending.items).length !== 0 || u.od.blocked('dev.test.a')) bad.push('an untrusted sweep left a record');
    // the start replay is the same: marked, then dropped without a delete
    const r = world({ vault: [] }); r.trust.on = false;
    await attempt(bad, 'replay untrusted', () => r.od.replay());
    if (r.ownersOf('dev.test.a') !== '1,2,n' || Object.keys(r.pending.items).length !== 0) bad.push('an untrusted start replay deleted rows or kept a mark');
    // a sweep that did not run against a trusted list leaves sweepOnce due; the first trusted state then runs it
    r.vault.add(1); r.trust.on = true;
    await attempt(bad, 'sweepOnce', () => r.od.sweepOnce());
    if (r.ownersOf('dev.test.a') !== '1,n' || r.ownersOf('dev.test.b') !== '1,n') bad.push(`the first trusted state did not sweep: ${r.ownersOf('dev.test.a')} | ${r.ownersOf('dev.test.b')}`);
    const opens = r.log.filter(e => e === 'open:dev.test.a').length;
    await attempt(bad, 'sweepOnce again', () => r.od.sweepOnce());
    if (r.log.filter(e => e === 'open:dev.test.a').length !== opens) bad.push('sweepOnce ran again after a trusted sweep');
    // trusted list: owners the vault does not hold go (a cynod CLI removal), local rows stay; a running plugin is stopped and started again
    const t = world({ running: ['dev.test.a'], vault: [2] });
    await attempt(bad, 'sweep trusted', () => t.od.sweep());
    if (t.ownersOf('dev.test.a') !== '2,n' || t.ownersOf('dev.test.b') !== '2,n') bad.push(`a trusted sweep: ${t.ownersOf('dev.test.a')} | ${t.ownersOf('dev.test.b')}`);
    if (!t.log.includes('sweep:dev.test.a') || !t.running.has('dev.test.a') || t.log.indexOf('stop:dev.test.a') > t.log.indexOf('open:dev.test.a')) bad.push('the running plugin was not stopped before and started after the sweep');
    if (Object.keys(t.pending.items).length !== 0) bad.push('a trusted sweep left a record');
    // setAside: a trusted EMPTY list deletes every owned row and keeps the local ones
    const e = world({ vault: [] });
    await attempt(bad, 'sweep after set-aside', () => e.od.sweepAfterSetAside());
    if (e.ownersOf('dev.test.a') !== 'n' || e.ownersOf('dev.test.b') !== 'n') bad.push(`set-aside with an empty trusted list: ${e.ownersOf('dev.test.a')} | ${e.ownersOf('dev.test.b')}`);
    // a failed delete holds the plugin and stays owed
    const f = world({ vault: [2] });
    f.faults.set('ownerDelete:dev.test.a', coded('unavailable', 'busy'));
    await quiet(() => f.od.sweep());
    if (!f.od.blocked('dev.test.a') || f.pending.items['dev.test.a']?.sweep !== true) bad.push('a failed sweep did not stay owed');
    return bad.join('; ');
  });

  // A start sweep that failed once held the plugin for the whole session (nothing ran it again)
  await run('A4-sweep-retry', async () => {
    const bad: string[] = [];
    const A = 'dev.test.a', B = 'dev.test.b';
    const w = world({ vault: [2] });
    w.faults.set(`ownerDelete:${A}`, Object.assign(coded('unavailable', 'the database process stopped'), { reason: 'stopped' }));
    await attempt(bad, 'replay', () => w.od.replay());
    if (!w.od.blocked(A) || w.running.has(A)) bad.push('the plugin was not held after the failed sweep');
    if (w.od.blocked(B) || !w.running.has(B)) bad.push('the plugin whose sweep went through was not started');
    if (w.lines.join() !== `STORE_DELETE_FAILED ${A} stopped`) bad.push(`the reason was not logged: [${w.lines.join()}]`);
    w.faults.clear();
    const first = await w.fire();
    if (first !== '5000') bad.push(`the first retry is due after [${first}] ms, not 5000`);
    if (w.ownersOf(A) !== '2,n') bad.push(`the retry did not sweep: ${w.ownersOf(A)}`);
    if (w.od.blocked(A) || !w.running.has(A)) bad.push('the plugin was not released after the second sweep');
    if (!w.whys.includes(`${A}:replay`)) bad.push(`the held plugin was not started as a replay: ${w.whys.join()}`);
    if (w.log.includes(`stop:${B}`) || w.log.filter(e => e === `open:${B}`).length !== 1) bad.push('the retry touched the plugin that owed nothing');
    if (w.timers.length !== 0) bad.push('a retry is still armed after the success');
    const opens = w.log.filter(e => e.startsWith('open:')).length;
    await attempt(bad, 'sweepOnce after success', () => w.od.sweepOnce());
    if (w.log.filter(e => e.startsWith('open:')).length !== opens) bad.push('sweepOnce ran again after the sweep went through');
    // it goes on failing: bounded backoff that never ends, held all the time, each reason logged, one notice
    const n = world({ vault: [2] });
    n.faults.set(`ownerDelete:${A}`, coded('unavailable', '/home/someone/secret path: broken'));
    await attempt(bad, 'replay 2', () => n.od.replay());
    const delays: string[] = [];
    for (let i = 0; i < 6; i++) { delays.push(await n.fire()); if (!n.od.blocked(A) || n.running.has(A)) bad.push(`released while owed (${i})`); }
    if (delays.join() !== '5000,30000,120000,600000,600000,600000') bad.push(`backoff: [${delays.join()}]`);
    if (n.lines.length !== 7 || n.lines.some(l => l !== `STORE_DELETE_FAILED ${A} unavailable`)) bad.push(`log lines: ${n.lines.join(' | ')}`);   // free text (a path) never reaches the log
    if (n.notices.join() !== A) bad.push(`notices: ${n.notices.join()}`);
    // the next vault state runs the owed sweep at once, and only that
    n.faults.clear();
    await attempt(bad, 'sweepOnce while owed', () => n.od.sweepOnce());
    if (n.od.blocked(A) || !n.running.has(A) || n.timers.length !== 0 || n.log.includes(`stop:${B}`)) bad.push('a vault state did not finish the owed sweep alone');
    // a later failure starts the backoff again; the plugin that ran before it is started as one that ran
    n.faults.set(`ownerDelete:${A}`, coded('unavailable', 'busy'));
    await attempt(bad, 'sweep 2', () => n.od.sweep());
    n.faults.clear(); n.whys.length = 0;
    const again = await n.fire();
    if (again !== '5000' || n.whys.join() !== `${A}:`) bad.push(`after a new failure: ${again} ms, started [${n.whys.join()}]`);
    return bad.join('; ');
  });

  // the same retries never delete twice at once, after the quit, without a trusted list, or start a plugin that is gone
  await run('A4-sweep-retry-safe', async () => {
    const bad: string[] = [];
    const A = 'dev.test.a';
    const held = async (over: Parameters<typeof world>[0] = {}) => {
      const w = world({ plugins: [A], vault: [2], ...over });
      w.faults.set(`ownerDelete:${A}`, coded('unavailable', 'busy'));
      await attempt(bad, 'replay', () => w.od.replay());
      w.faults.clear(); w.log.length = 0;
      if (w.timers.length !== 1) bad.push(`armed timers: ${w.timers.length}`);
      return w;
    };
    const sweeps = (w: { log: string[] }): number => w.log.filter(e => e === `sweep:${A}`).length;
    // the timer, two vault states and a whole sweep at the same moment: one delete at a time, one start
    const c = await held();
    const both = Promise.all([c.od.sweepOnce(), c.od.sweepOnce()]);
    await c.fire(); await both;
    if (sweeps(c) !== 1 || c.maxOpen() !== 1 || c.log.filter(e => e === `start:${A}`).length !== 1) bad.push(`concurrent retries: ${c.log.join()}`);
    const c2 = await held();
    const f2 = c2.fire(); await Promise.all([f2, c2.od.sweep()]);
    if (c2.maxOpen() !== 1 || c2.od.blocked(A) || !c2.running.has(A)) bad.push(`a retry beside a whole sweep: ${c2.log.join()}`);
    // the quit: no timer stays, one that fires late does nothing, one in flight neither deletes nor starts
    const q = await held();
    const late = q.timers[0];
    q.od.stopRetries();
    if (q.timers.length !== 0) bad.push('the quit left a retry armed');
    late?.f(); for (let i = 0; i < 50; i++) await tick();
    await attempt(bad, 'sweepOnce after quit', () => q.od.sweepOnce());
    if (q.log.length !== 0 || q.timers.length !== 0) bad.push(`a retry ran after the quit: ${q.log.join()}`);
    const q2 = await held();
    q2.timers[0]?.f(); q2.od.stopRetries();
    for (let i = 0; i < 50; i++) await tick();
    if (sweeps(q2) !== 0 || q2.running.has(A) || q2.pending.items[A]?.sweep !== true) bad.push(`a retry in flight went on after the quit: ${q2.log.join()}`);
    const q3 = await held();
    q3.faults.set(`ownerDelete:${A}`, coded('unavailable', 'stopped'));
    const inOp = q3.od.sweepOnce(); while (sweeps(q3) === 0) await tick();
    q3.od.stopRetries(); await inOp;
    if (q3.timers.length !== 0) bad.push('a retry that failed during the quit armed another');
    // the keychain closed since: the sweep stays owed and the plugin held; the next trusted state finishes it
    const u = await held(); u.trust.on = false;
    await u.fire();
    if (!u.od.blocked(A) || u.running.has(A) || sweeps(u) !== 0 || u.timers.length !== 1) bad.push('an untrusted retry released the plugin or gave up');
    u.trust.on = true; await u.od.sweepOnce();
    if (u.od.blocked(A) || u.ownersOf(A) !== '2,n') bad.push('the next trusted state did not finish the sweep');
    // the same while another delete of the plugin runs: that delete is done, the sweep is still owed
    const o = await held(); o.trust.on = false;
    await attempt(bad, 'removeCharacter', () => o.od.removeCharacter(1));
    for (let i = 0; i < 50; i++) await tick();
    if (o.ownersOf(A) !== '2,n' || o.pending.items[A]?.sweep !== true || !o.od.blocked(A) || o.running.has(A)) bad.push(`another delete dropped the owed sweep: ${o.ownersOf(A)} ${JSON.stringify(o.pending.items)}`);
    // the keychain closes between two plugins of one sweep: the one that was skipped is swept at the next trusted state
    const h = world({ vault: [2] }); let asked = 0;
    Object.defineProperty(h.trust, 'on', { get: () => asked++ !== 1 });
    await attempt(bad, 'replay half', () => h.od.replay());
    if (h.ownersOf(A) !== '2,n' || h.ownersOf('dev.test.b') !== '1,2,n') bad.push('the half sweep did not go as the case needs');
    await h.od.sweepOnce();
    if (h.ownersOf('dev.test.b') !== '2,n') bad.push('a plugin skipped by a half sweep counted as swept');
    // removed since, its database gone or kept: the record ends, nothing is started
    const g = await held(); g.registered.length = 0; g.dbs.delete(A);
    await g.fire();
    if (g.log.length !== 0 || g.running.size !== 0 || g.pending.items[A] !== undefined || g.timers.length !== 0) bad.push(`a removed plugin: ${g.log.join()}`);
    const k = await held(); k.registered.length = 0;
    await k.fire();
    if (k.ownersOf(A) !== '2,n' || k.running.size !== 0 || k.pending.items[A] !== undefined) bad.push('a removed plugin with a kept database: not swept, or started');
    // the record cannot be read when the retry is due (a lock): held, and tried again
    const l = await held();
    const load = l.pending.load.bind(l.pending); let locked = true;
    Object.assign(l.pending, { load: () => (locked ? {} : load()), unreadable: () => locked });
    await l.fire();
    if (!l.od.blocked(A) || l.running.has(A) || sweeps(l) !== 0 || l.timers.length !== 1) bad.push('an unreadable record released the plugin or ended the retries');
    locked = false; await l.fire();
    if (l.od.blocked(A) || !l.running.has(A) || l.ownersOf(A) !== '2,n') bad.push('the retry after the lock did not finish the sweep');
    // its record was finished by another call (an uninstall): the retry deletes nothing
    const d = await held(); await d.od.uninstallData(A); d.log.length = 0; d.dbs.set(A, { rows: [{ owner: 1 }], corrupt: [] });   // installed again
    await d.fire();
    if (d.log.some(e => e.startsWith('open:') || e.startsWith('deleteFiles:')) || d.ownersOf(A) !== '1' || d.timers.length !== 0) bad.push(`a retry after an uninstall and an install: ${d.log.join()}`);
    return bad.join('; ');
  });

  // an unattended sweep never removes a file whole: after a first damage in the session the `.corrupt-*` copy may be the only copy of the plugin's local rows
  await run('A4-sweep-damaged-again-keeps', async () => {
    const bad: string[] = [];
    const A = 'dev.test.a';
    const again = (): Error => Object.assign(coded('unavailable', 'the database is damaged again'), { reason: 'damaged_again' });
    const w = world({ plugins: [A], vault: [2] });
    w.dbs.get(A)!.corrupt = ['main.sqlite.corrupt-1'];   // the first sweep set the damaged file aside, then failed
    w.faults.set(`ownerDelete:${A}`, coded('unavailable', 'busy'));
    await attempt(bad, 'replay', () => w.od.replay());
    w.faults.set(`ownerDelete:${A}`, again());
    await w.fire();
    if (w.log.includes(`deleteFiles:${A}`) || w.dbs.get(A)?.corrupt.length !== 1) bad.push(`the retry deleted the files: ${w.log.join()}`);
    if (!w.od.blocked(A) || w.running.has(A) || w.pending.items[A]?.sweep !== true || w.timers.length !== 1) bad.push('the sweep is not owed any more, or the plugin was released');
    if (w.lines.at(-1) !== `STORE_DELETE_FAILED ${A} damaged_again`) bad.push(`log: ${w.lines.join(' | ')}`);
    // a delete the user asked for still removes a file that is damaged twice
    await attempt(bad, 'removeCharacter', () => w.od.removeCharacter(1));
    if (w.dbs.has(A) || w.od.blocked(A)) bad.push('a named delete no longer removes a damaged_again file');
    const n = world({ plugins: [A] });
    n.dbs.get(A)!.damagedAgain = true;
    await attempt(bad, 'narrow', () => n.od.narrow(A, [2]));
    if (n.dbs.has(A) || n.od.blocked(A)) bad.push('a smaller selection no longer removes a damaged_again file');
    const r = world({ plugins: [A] });
    r.dbs.get(A)!.damagedAgain = true; r.pending.items[A] = { at: 1, tries: 0, restore: true };
    await attempt(bad, 'replay of a restore', () => r.od.replay());
    if (r.dbs.has(A) || r.od.blocked(A)) bad.push('an owed restore no longer removes a damaged_again file');
    return bad.join('; ');
  });

  // The session counts as swept only when no plugin was skipped for an untrusted list
  await run('A4-sweep-skipped-is-not-swept', async () => {
    const bad: string[] = [];
    const A = 'dev.test.a', B = 'dev.test.b';
    const half = async (owed?: PendingItem) => {   // A meets an untrusted list, B a trusted one
      const w = world({ vault: [2] }); let asked = 0;
      if (owed) w.pending.items[A] = owed;
      Object.defineProperty(w.trust, 'on', { get: () => asked++ !== 0 });
      await attempt(bad, 'replay', () => w.od.replay());
      if (!w.ownersOf(A).includes('1') || w.ownersOf(B) !== '2,n') bad.push(`the half sweep did not go as the case needs: ${w.ownersOf(A)} | ${w.ownersOf(B)}`);
      return w;
    };
    const w = await half();
    await w.od.sweepOnce();
    if (w.ownersOf(A) !== '2,n') bad.push('the skipped plugin kept the rows of a deleted owner');
    const n = w.log.length;
    await w.od.sweepOnce();
    if (w.log.length !== n) bad.push('swept again with nothing skipped');
    // the same when the skipped plugin had another delete to do in that step
    const o = await half({ at: 1, tries: 0, owned: [3] });
    await o.od.sweepOnce();
    if (o.ownersOf(A) !== '2,n') bad.push('a sweep dropped beside another delete counted as swept');
    // the skipped plugin is removed: later vault states do not sweep the others for it
    const g = await half();
    g.registered.splice(g.registered.indexOf(A), 1); g.dbs.delete(A); g.log.length = 0;
    await g.od.sweepOnce();
    if (g.log.length !== 0) bad.push(`a removed plugin keeps the session unswept: ${g.log.join()}`);
    return bad.join('; ');
  });

  // a plugin whose failed sweep another call finished is started, whatever finds out
  await run('A4-sweep-freed-is-started', async () => {
    const bad: string[] = [];
    const A = 'dev.test.a', B = 'dev.test.b';
    const held = async () => {
      const w = world({ vault: [2] });
      for (const id of [A, B]) w.faults.set(`ownerDelete:${id}`, coded('unavailable', 'busy'));
      await attempt(bad, 'replay', () => w.od.replay());
      return w;
    };
    const s = await held();
    await attempt(bad, 'revoke', () => s.od.revoke(A, true));
    await s.od.sweepOnce();
    if (!s.running.has(A) || s.running.has(B) || s.whys.join() !== `${A}:replay`) bad.push(`a vault state after the revoke: started [${s.whys.join()}]`);
    // freed while the retry of the next plugin runs, after its own step failed again
    const m = await held();
    const open = m.od.deps.store.whileOpen.bind(m.od.deps.store); let once = true;
    Object.assign(m.od.deps.store, { whileOpen: async (id: string, q: number, fn: (o: StoreOps) => Promise<unknown>) => { if (id === B && once) { once = false; await m.od.revoke(A, true); } return open(id, q, fn); } });
    await m.fire();
    if (!m.running.has(A) || m.whys.join() !== `${A}:replay`) bad.push(`freed during a retry: started [${m.whys.join()}]`);
    if (m.running.has(B) || !m.od.blocked(B) || m.timers.length !== 1) bad.push('the plugin that still owes its sweep was released or is not retried');
    // a full sweep that could carry out only the other delete (the list is not trusted now) leaves the failed sweep to the retry
    const p = await held();
    p.faults.clear(); p.trust.on = false; p.pending.items[A]!.owned = [3];
    await p.od.sweep();
    if (p.pending.items[A]?.sweep !== true || p.running.has(A)) bad.push('the failed sweep was dropped with the other delete');
    p.trust.on = true;
    await p.fire();
    if (!p.running.has(A) || !p.running.has(B) || p.od.blocked(A)) bad.push(`the retry did not finish the sweep: started [${p.whys.join()}]`);
    // a full sweep that finished a failed one starts the plugin itself, and the retry does not start it again after a stop
    const d = await held();
    d.faults.clear();
    await d.od.sweep();
    d.running.clear(); d.whys.length = 0;
    if (d.timers.length > 0) await d.fire();
    if (d.whys.length > 0) bad.push(`started again after a stop: ${d.whys.join()}`);
    return bad.join('; ');
  });

  // the log names the plugin in each failure line and passes a file system code, never free text
  await run('A4-sweep-log-codes', async () => {
    const bad: string[] = [];
    for (const code of ['EBUSY', 'EACCES', 'ENOSPC']) {
      const w = world({ plugins: ['dev.test.a'] });
      w.faults.set('ownerDelete:dev.test.a', Object.assign(new Error(`${code}: failed, open '/home/someone/x'`), { code }));
      await attempt(bad, 'replay', () => w.od.replay());
      if (w.lines.join() !== `STORE_DELETE_FAILED dev.test.a ${code}`) bad.push(`${code}: ${w.lines.join(' | ')}`);
      w.trust.on = false; w.lines.length = 0;
      await w.fire();
      if (w.lines.join() !== 'STORE_DELETE_FAILED dev.test.a vault_untrusted') bad.push(`untrusted: ${w.lines.join(' | ')}`);
    }
    const n = world({ plugins: ['dev.test.a'] });
    n.dbs.get('dev.test.a')!.newer = true; n.pending.items['dev.test.a'] = { at: 1, tries: 0, owned: [1] };
    await attempt(bad, 'replay', () => n.od.replay());
    if (n.lines.join() !== 'STORE_DELETE_FAILED dev.test.a newer_file') bad.push(`newer: ${n.lines.join(' | ')}`);
    return bad.join('; ');
  });

  // A guard: it must stay green; it exercises the real store host and the grant layer
  await run('A4-no-delete', async () => {
    const ud = fresh();
    const file = await makeDb(ud, 'dev.test.a');
    const before = sha(file);
    const host = realStore(ud, true);
    const bad: string[] = [];
    const rows = (): string => `${count(file, 'select count(*) c from asset')},${count(file, 'select count(*) c from note')},${count(file, 'select count(*) c from loc')}`;
    const same = (what: string): void => { if (!fs.existsSync(file)) bad.push(`${what}: the database file is gone`); else if (rows() !== '3,3,1') bad.push(`${what}: rows ${rows()}, want 3,3,1`); };
    const pending = new MemPending();
    const gone = { n: 0 };
    const od = new OwnerDeletes({
      userData: ud, pending, store: host,
      plugins: { withDb: () => [{ id: 'dev.test.a', quotaMB: 8 }], isRunning: () => false, stop: async () => undefined, start: async () => undefined },
      vault: { remove: async () => { gone.n++; }, list: async () => [1, 2] }, granted: () => 'all', pruneSelected: () => undefined, failedNotice: () => undefined,
    });
    try {
      const call = (kind: 'usage' | 'query', p?: unknown) => host.call({ pluginId: 'dev.test.a', quotaMB: 8, page: 1, id: 1, kind, p, bytes: 10 }).then(() => 'ok', (e: { code?: string }) => e.code ?? 'err');
      if (await call('usage') !== 'ok') bad.push('the database did not open');
      host.idleTick(true);                              // idle close under memory pressure
      await host.close('dev.test.a');                   // disable, suspend, update swap, dev unload and revocation all stop the plugin: a close
      same('close');
      if (await call('usage') !== 'ok') bad.push('the database did not reopen after a close');
      await host.close('dev.test.a');
      // the start replay and the start sweep with the vault holding every owner: nothing is owed, nothing goes
      await od.replay();
      same('start replay');
      await od.sweepOnce();
      same('sweep');
      if (Object.keys(pending.items).length !== 0 || gone.n !== 0) bad.push('a start with nothing owed left a record or removed a character');
      await host.stopAll();
    } finally { await host.stopAll(); }
    // a revoke of any part but Characters never reaches the delete layer (ESI, network, AI, game logs, chat logs, game events, background)
    const hits: string[] = [];
    const hooks = { narrow: () => { hits.push('narrow'); }, ownerDelete: () => { hits.push('ownerDelete'); }, wipe: () => { hits.push('wipe'); } };
    for (const kind of ['esi', 'network', 'ai', 'gamelogs', 'chatlogs', 'gameEvents', 'background'] as const) {
      const s = grantStore({ granted: { ...emptyGranted(), characters: 'all', esi: ['esi-skills.read_skills.v1'], network: ['https://a.example'], logs: ['gamelogs', 'chatlogs'], gameEvents: ['combat'], flags: { ...emptyGranted().flags, ai: true } } });
      await revokeGrant(s, { ...mf({ characters: 'all', esi: ['esi-skills.read_skills.v1'], network: ['https://a.example'], ai: true, logs: ['gamelogs', 'chatlogs'], gameEvents: ['combat'] } as PermissionsV1), background: true }, kind, hooks, { builtIn: true }); // the Intel shape is built-in: a non-built-in plugin with network has no chatlogs kind
    }
    if (hits.length > 0) bad.push(`a revoke of a part other than Characters ran ${hits.join()}`);
    same('revokes');
    if (sha(file) !== before && !fs.existsSync(file)) bad.push('the database changed');
    return bad.join('; ');
  });

  await run('A4-orphan-scan', async () => {
    const bad: string[] = [];
    const w = world({ plugins: ['dev.test.a'], orphans: ['dev.test.orphan'] });
    for (const id of ['dev.test.a', 'dev.test.orphan', 'installed', 'Not A Valid Id']) fs.mkdirSync(path.join(w.ud, 'plugins', id, 'db'), { recursive: true });
    const found = w.od.orphans();
    if (found.join() !== 'dev.test.orphan') bad.push(`the scan found ${found.join() || 'nothing'}, want only dev.test.orphan (not the registered, not installed, not an invalid id)`);
    await w.od.removeCharacter(1);
    if (w.ownersOf('dev.test.orphan') !== '2,n') bad.push(`orphan rows: ${w.ownersOf('dev.test.orphan')}`);
    if (!(w.quotas['dev.test.orphan'] >= 1)) bad.push('the orphan was opened with no quota');
    if (!fs.existsSync(path.join(w.ud, 'plugins', 'dev.test.orphan')) || w.log.includes('deleteFiles:dev.test.orphan')) bad.push('the orphan directory or file was removed');
    return bad.join('; ');
  });

  // A crash after each step, then a restart (a new OwnerDeletes over the same pending file, vault and databases) and the replay
  type W = ReturnType<typeof world>;
  for (const [name, setup] of [
    ['after-step-1', (w: W) => { w.faults.set('stop', new Error('crash')); }],
    ['mid-transaction', (w: W) => { w.faults.set('ownerDelete:dev.test.a', new Error('crash')); }],
    ['after-step-3', (w: W) => { w.faults.set('after:vault.remove', new Error('crash')); }],
    ['after-step-4', (w: W) => { w.pending.failWhen = items => Object.keys(items).length === 0; }],
  ] as const) {
    await run(`A4-crash-${name}`, async () => {
      const w = world({ running: ['dev.test.a'] });
      setup(w);
      await quiet(() => w.od.removeCharacter(1).catch(() => undefined));
      if (name === 'after-step-1' && Object.keys(w.pending.items).length === 0) return 'no record was written before the plugins were stopped (step 1)';
      w.faults.clear(); w.pending.failWhen = undefined; w.running.clear();
      const od2 = w.build();
      await quiet(() => od2.replay());
      const bad: string[] = [];
      if (w.vault.has(1)) bad.push('the character is still in the vault after the replay');
      if (w.ownersOf('dev.test.a') !== '2,n' || w.ownersOf('dev.test.b') !== '2,n') bad.push(`rows after the replay: ${w.ownersOf('dev.test.a')} | ${w.ownersOf('dev.test.b')}`);
      if (Object.keys(w.pending.items).length !== 0) bad.push('the record is still there');
      if (od2.blocked('dev.test.a')) bad.push('dev.test.a is still blocked');
      return bad.join('; ');
    });
  }

  await run('A4-concurrent', async () => {
    const w = world({ running: ['dev.test.a'] });
    w.faults.set('ownerDelete:dev.test.a', coded('unavailable', 'busy'));
    const od = w.od;
    await Promise.all([od.removeCharacter(1).catch(() => undefined), od.removeCharacter(2).catch(() => undefined), od.revoke('dev.test.b', false).catch(() => undefined)]);
    const bad: string[] = [];
    if (w.maxOpen() > 1) bad.push(`${w.maxOpen()} store processes open on one plugin at once`);
    const rec = w.pending.items['dev.test.a'];
    const owed = rec ? (rec.owned === 'all' ? [1, 2] : rec.owned ?? []) : [];
    if (!owed.includes(1) || !owed.includes(2)) bad.push(`the record of dev.test.a lost an update: ${JSON.stringify(rec)}`);
    if (w.pending.items['dev.test.b']) bad.push('dev.test.b kept a record after a successful delete');
    return bad.join('; ');
  });

  await run('A4-quarantine', async () => {
    const bad: string[] = [];
    const w = world({ plugins: ['dev.test.a', 'dev.test.b', 'dev.test.c'] });
    w.dbs.get('dev.test.a')!.corrupt = ['main.sqlite.corrupt-1', 'main.sqlite.corrupt-1-wal'];
    w.dbs.get('dev.test.b')!.damagedAgain = true;
    w.dbs.get('dev.test.c')!.newer = true;
    await w.od.removeCharacter(1);
    if (w.dbs.get('dev.test.a')!.corrupt.length !== 0) bad.push('the kept .corrupt-* copy and its -wal remain');
    if (w.dbs.has('dev.test.b') || !w.log.includes('deleteFiles:dev.test.b')) bad.push('a damaged_again file was not deleted whole');
    if (!w.dbs.has('dev.test.c') || w.log.includes('deleteFiles:dev.test.c')) bad.push('a newer_file was deleted');
    if (!w.pending.items['dev.test.c'] || w.pending.items['dev.test.a'] || w.pending.items['dev.test.b']) bad.push(`records: ${JSON.stringify(Object.keys(w.pending.items))}, want only dev.test.c`);
    if (w.vault.has(1)) bad.push('newer_file blocked the vault removal');
    return bad.join('; ');
  });

  await run('A4-scrub', async () => {
    const ud = fresh();
    const file = await makeDb(ud, 'dev.test.a');
    const bad: string[] = [];
    if (!hasBytes(file, MARK)) return 'harness: the marker is not in the file before the delete';
    const host = realStore(ud);
    const od = new OwnerDeletes({
      userData: ud, pending: new MemPending(), store: host,
      plugins: { withDb: () => [{ id: 'dev.test.a', quotaMB: 8 }], isRunning: () => false, stop: async () => undefined, start: async () => undefined },
      vault: { remove: async () => undefined, list: async () => [2] }, granted: () => 'all', pruneSelected: () => undefined, failedNotice: () => undefined,
    });
    try {
      await od.removeCharacter(1);
      const wal = `${file}-wal`;
      if (fs.existsSync(wal) && fs.statSync(wal).size !== 0) bad.push('the -wal file is not empty (no wal_checkpoint(TRUNCATE) with busy=0)');
      if (hasBytes(file, MARK)) bad.push('the owner text is still in main.sqlite');
      if (hasBytes(wal, MARK)) bad.push('the owner text is still in the -wal file');
      if (count(file, 'select count(*) c from asset where owner = 1') !== 0) bad.push('owner rows remain');
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });

  // The store layer on its own: the process ops, the non-creating paths, the file removal and the pending file.
  await run('A4-store-ops', async () => {
    const ud = fresh();
    const fa = await makeDb(ud, 'dev.test.a'), fb = await makeDb(ud, 'dev.test.b');
    const host = realStore(ud, true);
    const bad: string[] = [];
    try {
      await host.whileOpen('dev.test.a', 8, async ops => { await ops.ownedWipe(); });
      if (count(fa, 'select count(*) c from asset where owner is not null') !== 0 || count(fa, 'select count(*) c from asset where owner is null') !== 1) bad.push('ownedWipe: owned rows remain or the local row went');
      if (count(fa, 'select count(*) c from note') !== 1) bad.push('ownedWipe: the fts5 table is wrong');
      if (hasBytes(fa, MARK)) bad.push('ownedWipe: the owner text is still in the file');
      await host.whileOpen('dev.test.b', 8, async ops => { await ops.wipeAll(); });
      if (count(fb, 'select count(*) c from asset') !== 0 || count(fb, 'select count(*) c from loc') !== 0 || count(fb, 'select count(*) c from note') !== 0) bad.push('wipeAll: rows remain');
      if (count(fb, "select count(*) c from sqlite_master where name = 'asset'") !== 1) bad.push('wipeAll: the schema went');
      if (fs.existsSync(`${fb}-wal`) && fs.statSync(`${fb}-wal`).size !== 0) bad.push('wipeAll: the -wal file is not empty');
      const second = await host.whileOpen('dev.test.a', 8, async ops => { await ops.ownerDelete([2]); await ops.ownerDelete([]); return 'ran'; }).catch((e: Error) => e.message);
      if (second !== 'ran') bad.push(`two ops in one open: ${second}`);
      if (count(fa, 'select count(*) c from asset where owner = 2') !== 0) bad.push('ownerDelete([2]) left rows');
      if (host.running().length !== 0) bad.push('a process is still up after whileOpen');
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });
  await run('A4-store-never-creates', async () => {
    const ud = fresh();
    const host = realStore(ud, true);
    const bad: string[] = [];
    try {
      const e1 = await host.whileOpen('dev.test.none', 8, async () => 'ran').catch((e: { code?: string }) => e.code ?? 'err');
      if (e1 !== 'not_found') bad.push(`whileOpen with no database gave ${e1}, want not_found`);
      await host.deleteFiles('dev.test.none');
      if (fs.existsSync(path.join(ud, 'plugins'))) bad.push('a plugins/ directory was made');
      fs.mkdirSync(path.join(ud, 'plugins', 'dev.test.empty', 'db'), { recursive: true });
      const e2 = await host.whileOpen('dev.test.empty', 8, async () => 'ran').catch((e: { code?: string }) => e.code ?? 'err');
      if (e2 !== 'not_found' || fs.existsSync(path.join(ud, 'plugins', 'dev.test.empty', 'db', 'main.sqlite'))) bad.push(`an empty db dir: ${e2}, or a database file was made`);
      if (existingDbDir(ud, 'dev.test.nothere') !== undefined) bad.push('existingDbDir of a missing dir');
      if (await codeOf(Promise.resolve().then(() => existingDbDir(ud, '../x')))  !== 'unavailable') bad.push('existingDbDir accepted a bad id');
    } catch (e) { bad.push(`threw ${(e as Error).message}`); } finally { await host.stopAll(); }
    return bad.join('; ');
  });
  await run('A4-store-deleteFiles', async () => {
    const ud = fresh();
    const f = await makeDb(ud, 'dev.test.a', { corruptCopy: true });
    fs.copyFileSync(f, `${f}.corrupt-1700000000-wal`);
    const outside = path.join(ud, 'outside.txt'); fs.writeFileSync(outside, 'keep');
    trySymlink(outside, `${f}.corrupt-1700000001`, 'A4-store-deleteFiles the link to a file outside');
    const dir = path.dirname(f);
    fs.writeFileSync(path.join(dir, 'other.txt'), 'x');
    const host = realStore(ud, true);
    const bad: string[] = [];
    try {
      await host.call({ pluginId: 'dev.test.a', quotaMB: 8, page: 1, id: 1, kind: 'usage', p: undefined, bytes: 1 });
      await host.deleteFiles('dev.test.a');
      const left = fs.readdirSync(dir);
      if (left.join() !== 'other.txt') bad.push(`left ${left.join()}, want only other.txt`);
      if (fs.readFileSync(outside, 'utf8') !== 'keep') bad.push('a link was followed');
      if (host.running().length !== 0) bad.push('the process was not closed');
      fs.rmSync(path.join(dir, 'other.txt'));
      await host.deleteFiles('dev.test.a');   // nothing left: done, and the empty db/ goes
      if (fs.existsSync(dir)) bad.push('the empty db dir remains');
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });
  await run('A4-pending-file', async () => {
    const d = fresh(), file = path.join(d, 'pending-store-deletes.json');
    const st = new FilePendingStore(file);
    const bad: string[] = [];
    if (Object.keys(st.load()).length !== 0) bad.push('a missing file is not empty');
    st.save({ 'dev.test.a': { owned: [1, 2], vault: [1], at: 5, tries: 2 }, 'dev.test.b': { file: true, at: 6, tries: 0 } });
    const back = st.load();
    if (JSON.stringify(back['dev.test.a']) !== JSON.stringify({ at: 5, tries: 2, owned: [1, 2], vault: [1] }) || !back['dev.test.b']?.file) bad.push(`round trip: ${JSON.stringify(back)}`);
    fs.writeFileSync(file, JSON.stringify({ version: 1, items: { 'Not A Valid Id': { owned: [1], at: 0, tries: 0 }, 'dev.test.c': { owned: ['x'], at: 0, tries: 0 }, 'dev.test.d': { owned: 'all', at: 1, tries: 0 } } }));
    const dropped = Object.keys(await quiet(async () => st.load()));
    if (dropped.join() !== 'dev.test.d') bad.push(`invalid entries kept: ${dropped.join()}`);
    fs.writeFileSync(file, '{not json');
    st.load();
    if ((await codeOf(Promise.resolve().then(() => st.save({})))) !== 'unavailable') bad.push('a save over an unreadable file was allowed');
    fs.writeFileSync(file, JSON.stringify({ version: 1, items: {} }));
    const huge: Record<string, PendingItem> = {};
    huge['dev.test.a'] = { owned: Array.from({ length: 1000 }, (_, i) => i * 1e9 + 1), at: 0, tries: 0 };
    if (await codeOf(Promise.resolve().then(() => st.save(huge))) !== 'ok') bad.push('a 1000-id item should fit');
    // merge rules
    const m1 = mergeItem({ owned: [1], at: 1, tries: 3 }, { owned: [2] }, 9);
    const m2 = mergeItem(m1, { owned: 'all' }, 9), m3 = mergeItem(m2, { owned: [4] }, 9), m4 = mergeItem(m3, { file: true }, 9), m5 = mergeItem(m4, { owned: [7] }, 9);
    if (m1.owned?.toString() !== '1,2' || m1.tries !== 3 || m1.at !== 1) bad.push(`union: ${JSON.stringify(m1)}`);
    if (m2.owned !== 'all' || m3.owned !== 'all') bad.push("'all' does not cover a list");
    if (!m4.file || m4.owned !== undefined || !m5.file || m5.owned !== undefined) bad.push('file does not cover owned');
    return bad.join('; ');
  });


  // A4-E13-restore (db.restore: backup and restore). The fake world checks the order and the record; the real rig checks the file.
  await run('A4-E13-restore-fake-order', async () => {
    const w = world({ plugins: ['dev.test.a'], running: ['dev.test.a'], vault: [2, 3] });
    w.grantOf.set('dev.test.a', [2, 9]);   // 9 is not in the vault
    w.backups.set('/b.sqlite', { rows: [{ owner: 1 }, { owner: 2 }, { owner: 9 }, { owner: null }], corrupt: [] });
    const bad: string[] = [];
    await attempt(bad, 'restore', () => w.od.restore('dev.test.a', '/b.sqlite'));
    if (w.ownersOf('dev.test.a') !== '2,n') bad.push(`rows after the drop: ${w.ownersOf('dev.test.a')} (want only the selected owner that is in the vault, and the local row)`);
    if (w.log.some(e => e === 'stop:dev.test.a')) bad.push('the plugin page was stopped (it asked for the restore)');
    if (Object.keys(w.pending.items).length !== 0) bad.push('the record was not cleared');
    if (w.pending.saves < 2) bad.push('no record was written before the swap');
    // Characters revoked / none: every owned row goes
    const n = world({ plugins: ['dev.test.a'], vault: [1, 2] });
    n.grantOf.set('dev.test.a', 'none');
    n.backups.set('/b.sqlite', { rows: [{ owner: 1 }, { owner: null }], corrupt: [] });
    await attempt(bad, 'restore none', () => n.od.restore('dev.test.a', '/b.sqlite'));
    if (n.ownersOf('dev.test.a') !== 'n') bad.push(`a plugin that sees nobody keeps owned rows: ${n.ownersOf('dev.test.a')}`);
    return bad.join('; ');
  });

  await run('A4-E13-restore-refused-changes-nothing', async () => {
    const w = world({ plugins: ['dev.test.a'], running: ['dev.test.a'] });
    const before = w.ownersOf('dev.test.a');
    const bad: string[] = [];
    const code = await codeOf(w.od.restore('dev.test.a', '/missing.sqlite'));
    if (code !== 'unavailable') bad.push(`a refused file gave ${code}`);
    if (w.ownersOf('dev.test.a') !== before) bad.push('a refused restore changed the database');
    if (Object.keys(w.pending.items).length !== 0) bad.push('a refused restore left its record');
    if (!w.running.has('dev.test.a')) bad.push('the plugin was stopped');
    return bad.join('; ');
  });

  await run('A4-crash-restore-replays', async () => {
    const w = world({ plugins: ['dev.test.a'], vault: [2] });
    w.grantOf.set('dev.test.a', 'all');
    w.backups.set('/b.sqlite', { rows: [{ owner: 1 }, { owner: 2 }, { owner: null }], corrupt: [] });
    w.faults.set('ownerDelete:dev.test.a', coded('unavailable', 'busy'));   // the drop (ownerKeep) fails after the swap: the process "dies"
    const bad: string[] = [];
    const code = await codeOf(w.od.restore('dev.test.a', '/b.sqlite'));
    if (code === 'ok') bad.push('a failed drop resolved');
    if (w.ownersOf('dev.test.a') !== '1,2,n') bad.push(`harness: the swap did not happen (${w.ownersOf('dev.test.a')})`);
    if (w.pending.items['dev.test.a']?.restore !== true) bad.push(`the record is gone: ${JSON.stringify(w.pending.items)}`);
    if (!w.od.blocked('dev.test.a')) bad.push('the plugin may start with rows of owners it cannot see');
    if (!w.notices.includes('dev.test.a')) bad.push('no notice for a delete that did not finish');
    // "restart": a new instance over the same record, the fault gone
    w.faults.clear();
    const od2 = w.build();
    await attempt(bad, 'replay', () => od2.replay());
    if (w.ownersOf('dev.test.a') !== '2,n') bad.push(`after the replay: ${w.ownersOf('dev.test.a')}`);
    if (Object.keys(w.pending.items).length !== 0) bad.push('the replay did not clear the record');
    if (w.log.filter(e => e === 'restoreFile:dev.test.a').length !== 1) bad.push('the replay swapped the file again');
    return bad.join('; ');
  });

  await run('A4-E13-restore-real-files', async () => {
    const ud = fresh();
    const id = 'dev.test.a';
    const live = await makeDb(ud, id);
    const dir = path.dirname(live);
    const host = realStore(ud, true);
    const pending = new MemPending();
    const od = new OwnerDeletes({
      userData: ud, pending, store: host,
      plugins: { withDb: () => [{ id, quotaMB: 8 }], isRunning: () => false, stop: async () => undefined, start: async () => undefined },
      vault: { remove: async () => undefined, list: async () => [2, 3] }, granted: () => [2, 3], pruneSelected: () => undefined, failedNotice: () => undefined,
    });
    const out = fresh();
    const bad: string[] = [];
    try {
      // backup: the file holds every owned row (the user's own copy) and passes for a backup of this plugin; nothing is left beside the database or the target
      const bk = path.join(out, 'mine.sqlite');
      await host.backupTo(id, 8, bk);
      if (count(bk, 'select count(*) c from asset where owner = ?', 1) !== 1 || count(bk, 'select count(*) c from asset where owner = ?', 2) !== 1) bad.push('the backup lacks owned rows');
      if (!hasBytes(bk, MARK)) bad.push('harness: the marker is not in the backup');
      if (fs.readdirSync(out).join() !== 'mine.sqlite') bad.push(`files beside the backup: ${fs.readdirSync(out)}`);
      if (fs.existsSync(path.join(dir, 'backup.tmp'))) bad.push('backup.tmp was left in the database directory');
      // the live database changes after the backup (a character leaves): restore brings the old state back, minus rows of owners the plugin cannot see
      const lw = new DatabaseSync(live); lw.exec('delete from asset where owner = 2'); lw.close();
      await od.restore(id, bk);
      if (count(live, 'select count(*) c from asset where owner = ?', 1) !== 0) bad.push('rows of owner 1 (not in the vault) survived the restore');
      if (count(live, 'select count(*) c from note where o = ?', 1) !== 0) bad.push('fts5 rows of owner 1 survived the restore');
      if (count(live, 'select count(*) c from asset where owner = ?', 2) !== 1) bad.push('the rows of the visible owner 2 are not back');
      if (count(live, 'select count(*) c from asset where owner is null') !== 1 || count(live, 'select count(*) c from loc') !== 1) bad.push('local rows changed');
      if (hasBytes(live, MARK) || hasBytes(`${live}-wal`, MARK)) bad.push('the owner-1 text is still in the restored database or its log');
      const left = fs.readdirSync(dir).filter(n => n !== 'main.sqlite' && !n.startsWith('main.sqlite-'));
      if (left.length > 0) bad.push(`left in the database directory: ${left}`);
      if (Object.keys(pending.items).length !== 0) bad.push('the record was not cleared');
      // refusals leave the database untouched: a trigger, another plugin's id, junk, a directory
      const hash = sha(live);
      const mk = (name: string, edit: (d: DatabaseSync) => void): string => { const f = path.join(out, name); fs.copyFileSync(bk, f); const d = new DatabaseSync(f); try { edit(d); } finally { d.close(); } return f; };
      const refuse: [string, string][] = [
        ['a trigger', mk('trig.sqlite', d => d.exec('CREATE TRIGGER t AFTER INSERT ON loc BEGIN UPDATE loc SET v = 1; END'))],
        ['another plugin', mk('other.sqlite', d => d.exec("UPDATE evecyno_meta SET value = 'dev.other.x' WHERE key = 'plugin_id'"))],
        ['junk', (() => { const f = path.join(out, 'junk.sqlite'); fs.writeFileSync(f, Buffer.alloc(9000, 5)); return f; })()],
        ['a directory', out],
      ];
      for (const [what, f] of refuse) {
        const c = await codeOf(od.restore(id, f));
        if (c !== 'unavailable') bad.push(`${what}: ${c}`);
        if (sha(live) !== hash) bad.push(`${what}: the database changed`);
        if (fs.existsSync(path.join(dir, 'restore.tmp'))) bad.push(`${what}: restore.tmp left`);
        if (Object.keys(pending.items).length !== 0) bad.push(`${what}: a record was left`);
      }
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });

  // The restore check vacuums into a sibling file, so a backup above the page cache (about 2 MiB) needs no temp directory; a stale or failed vacuum copy never stays.
  await run('A4-E13-restore-large-real-files', async () => {
    const ud = fresh();
    const id = 'dev.test.a';
    const live = await makeDb(ud, id);
    const dir = path.dirname(live);
    const host = realStore(ud, true);
    const od = new OwnerDeletes({
      userData: ud, pending: new MemPending(), store: host,
      plugins: { withDb: () => [{ id, quotaMB: 32 }], isRunning: () => false, stop: async () => undefined, start: async () => undefined },
      vault: { remove: async () => undefined, list: async () => [2, 3] }, granted: () => [2, 3], pruneSelected: () => undefined, failedNotice: () => undefined,
    });
    const out = fresh();
    const bad: string[] = [];
    try {
      const big = new DatabaseSync(live);
      try { big.exec("INSERT INTO loc(v) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000) SELECT hex(zeroblob(2000)) FROM n"); } finally { big.close(); }
      const bk = path.join(out, 'big.sqlite');
      await host.backupTo(id, 32, bk);
      if (fs.statSync(bk).size < 8 * 1024 * 1024) bad.push(`harness: the backup is only ${fs.statSync(bk).size} bytes`);
      const lw = new DatabaseSync(live); lw.exec('delete from loc'); lw.close();
      fs.writeFileSync(path.join(dir, 'restore.tmp.vac'), 'STALE');   // left by a crashed check
      await od.restore(id, bk);
      if (count(live, 'select count(*) c from loc') !== 3001) bad.push(`the rows are not back: ${count(live, 'select count(*) c from loc')}`);
      const junk = path.join(out, 'junk.sqlite'); fs.writeFileSync(junk, Buffer.alloc(9000, 5));
      fs.writeFileSync(path.join(dir, 'restore.tmp.vac'), 'STALE');
      const c = await codeOf(od.restore(id, junk));
      if (c !== 'unavailable') bad.push(`junk: ${c}`);
      const left = fs.readdirSync(dir).filter(n => n !== 'main.sqlite' && !n.startsWith('main.sqlite-'));
      if (left.length > 0) bad.push(`left in the database directory: ${left}`);
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });

  await run('A4-E13-restore-crash-real-replay', async () => {
    const ud = fresh();
    const id = 'dev.test.a';
    const live = await makeDb(ud, id);   // owners 1, 2 and a local row, as if a restore swapped this file in and the process died before the drop
    const host = realStore(ud, true);
    const pending = new MemPending();
    pending.items[id] = { restore: true, at: 1, tries: 0 };
    const od = new OwnerDeletes({
      userData: ud, pending, store: host,
      plugins: { withDb: () => [{ id, quotaMB: 8 }], isRunning: () => false, stop: async () => undefined, start: async () => undefined },
      vault: { remove: async () => undefined, list: async () => [2] }, granted: () => 'all', pruneSelected: () => undefined, failedNotice: () => undefined,
    });
    const bad: string[] = [];
    try {
      if (!od.blocked(id)) bad.push('a pending restore does not hold the plugin');
      await od.replay();
      if (count(live, 'select count(*) c from asset where owner = 1') !== 0 || count(live, 'select count(*) c from asset where owner = 2') !== 1) bad.push('the replay did not drop the rows of owners outside the vault');
      if (od.blocked(id)) bad.push('the record is still there');
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });

  await run('A4-E13-db-backup-api-gates', async () => {
    const calls: string[] = [];
    let clock = 10_000;
    const credits = new GestureCredits(() => clock);
    let saveTo: string | null = null, openFrom: string | null = null, yes = true;
    const dialogs: FileDialogs = {
      async save() { calls.push('save'); return saveTo; }, async open() { calls.push('open'); return openFrom; },
      async confirm() { calls.push('confirm'); return yes; },
    };
    const files = new FilesService({ dialogs, mainCredits: credits, overlays: { hideAll: () => {}, restoreAll: () => {} }, nameOf: () => 'Gate Test', log: () => {} });
    const api = new DbBackup({
      files, store: { backupTo: async (id: string, q: number, dest: string) => { calls.push(`backupTo:${q}:${path.basename(dest)}`); } } as never,
      ownerDeletes: { restore: async (id: string, src: string) => { calls.push(`restore:${path.basename(src)}`); } } as never, quotaMB: () => 8, nameOf: () => 'Gate Test',
    }, () => new Date('2026-11-04T10:00:00Z'));
    const gesture = (): void => { clock += 1001; credits.grant('dev.test.a'); };
    const bad: string[] = [];
    if (await codeOf(api.backup('dev.test.a', 'main')) !== 'not_permitted' || calls.length !== 0) bad.push('backup without a gesture');
    if (await codeOf(api.restore('dev.test.a', 'main')) !== 'not_permitted' || calls.length !== 0) bad.push('restore without a gesture');
    gesture(); if (await codeOf(api.backup('dev.test.a', 'overlay')) !== 'not_permitted' || calls.length !== 0) bad.push('backup from an overlay');
    gesture(); saveTo = null;
    if (await api.backup('dev.test.a', 'main') !== false || calls.join() !== 'save') bad.push(`a cancelled save dialog: ${calls}`);
    calls.length = 0; gesture(); saveTo = path.join(os.tmpdir(), 'x.sqlite');
    if (await api.backup('dev.test.a', 'main') !== true || calls.join() !== 'save,backupTo:8:x.sqlite') bad.push(`backup: ${calls}`);
    calls.length = 0;
    if (await codeOf(api.backup('dev.test.a', 'main')) !== 'not_permitted') bad.push('one gesture served two backups');
    gesture(); openFrom = path.join(os.tmpdir(), 'y.sqlite'); yes = false;
    if (await api.restore('dev.test.a', 'main') !== false || calls.join() !== 'open,confirm') bad.push(`a refused question must not restore: ${calls}`);
    calls.length = 0; gesture(); yes = true;
    if (await api.restore('dev.test.a', 'main') !== true || calls.join() !== 'open,confirm,restore:y.sqlite') bad.push(`restore: ${calls}`);
    calls.length = 0; gesture(); openFrom = null;
    if (await api.restore('dev.test.a', 'main') !== false || calls.join() !== 'open') bad.push(`a cancelled open dialog: ${calls}`);
    const noAsk = new FilesService({ dialogs: { save: async () => null, open: async () => '/y.sqlite' }, mainCredits: credits, overlays: { hideAll: () => {}, restoreAll: () => {} }, nameOf: () => 'x', log: () => {} });
    gesture();
    const api2 = new DbBackup({ files: noAsk, store: {} as never, ownerDeletes: { restore: async () => { calls.push('restore!'); } } as never, quotaMB: () => 8, nameOf: () => 'x' });
    if (await codeOf(api2.restore('dev.test.a', 'main')) !== 'unavailable' || calls.includes('restore!')) bad.push('a host that cannot ask must not restore');
    return bad.join('; ');
  });

  // A sweep that opens a damaged database sets it aside; the copy is the user's only record of their local rows, so it stays, and the user is told.
  await run('A4-sweep-keeps-damaged-copy', async () => {
    const ud = fresh(), id = 'dev.test.a';
    const file = await makeDb(ud, id);
    const dir = path.dirname(file);
    { const d = new DatabaseSync(file); try { for (let i = 0; i < 300; i++) d.prepare('INSERT INTO loc(v) VALUES (?)').run(`local-${i}-${'x'.repeat(200)}`); d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { d.close(); } }
    const buf = fs.readFileSync(file);
    const victim = Math.floor(buf.length / 4096 / 2) * 4096;
    for (let i = victim + 100; i < victim + 600; i++) buf[i] = 0x5a;
    fs.writeFileSync(file, buf);
    const notices: string[] = [];
    const host = realStore(ud, true, notices);
    let items: Record<string, PendingItem> = {};
    const od = new OwnerDeletes({
      userData: ud, pending: { load: () => structuredClone(items), save: it => { items = structuredClone(it); } }, store: host,
      plugins: { withDb: () => [{ id, quotaMB: 8 }], isRunning: () => false, stop: async () => undefined, start: async () => undefined },
      vault: { remove: async () => undefined, list: async () => [1, 2] }, granted: () => 'all', pruneSelected: () => undefined, failedNotice: () => undefined,
    });
    const bad: string[] = [];
    try {
      await od.replay();
      if (!fs.readdirSync(dir).some(n => n.startsWith('main.sqlite.corrupt-') && !n.endsWith('-wal') && !n.endsWith('-shm'))) bad.push(`the damaged copy was removed by a sweep: ${fs.readdirSync(dir)}`);
      if (!notices.includes(`${id}:damaged`)) bad.push('no damaged notice was sent');
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });

  // A restore whose drop fails after the swap holds the plugin in the store host too, so a call cannot reopen the restored file (foreign owners' rows) before the replay drops them.
  await run('A4-E13-restore-drop-fails-holds', async () => {
    const ud = fresh(), id = 'dev.test.a';
    const live = await makeDb(ud, id);
    const host = realStore(ud, true);
    const bk = path.join(fresh(), 'b.sqlite');
    await host.backupTo(id, 8, bk);
    let failDrop = true;
    const store = {
      close: (i: string) => host.close(i), whileOpen: host.whileOpen.bind(host), deleteFiles: host.deleteFiles.bind(host), release: host.release.bind(host),
      restoreFile: (i: string, q: number, src: string, after?: (o: StoreOps) => Promise<void>) => host.restoreFile(i, q, src, after && (async o => { if (failDrop) throw coded('unavailable', 'busy'); await after(o); })),
    } as unknown as OwnerDeleteDeps['store'];
    const pending = new MemPending();
    const od = new OwnerDeletes({
      userData: ud, pending, store,
      plugins: { withDb: () => [{ id, quotaMB: 8 }], isRunning: () => false, stop: async () => undefined, start: async () => undefined },
      vault: { remove: async () => undefined, list: async () => [2] }, granted: () => 'all', pruneSelected: () => undefined, failedNotice: () => undefined,
    });
    const call = (): Promise<string> => host.call({ pluginId: id, quotaMB: 8, page: 1, id: 1, kind: 'usage', p: undefined, bytes: 10 }).then(() => 'ok', (e: { code?: string }) => e.code ?? 'err');
    const bad: string[] = [];
    try {
      if (await codeOf(od.restore(id, bk)) === 'ok') bad.push('a failed drop resolved');
      if (pending.items[id]?.restore !== true) bad.push('the restore stays owed');
      if (await call() === 'ok') bad.push('a call reached the restored file with foreign owners\' rows before the drop');
      if (count(live, 'select count(*) c from asset where owner = 1') !== 1) bad.push('harness: the restored file does not hold owner 1');
      failDrop = false;
      await od.replay();
      if (count(live, 'select count(*) c from asset where owner = 1') !== 0) bad.push('the replay did not drop owner 1');
      if (await call() !== 'ok') bad.push('the plugin is still held after the replay');
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });

  // The drop of a restore is decided from the vault's trusted list. Untrusted and the plugin may see characters: refused before the swap. 'none' needs no list.
  await run('A4-E13-restore-untrusted', async () => {
    const bad: string[] = [];
    const u = world({ plugins: ['dev.test.a'], vault: [2] });
    u.trust.on = false;
    u.backups.set('/b.sqlite', { rows: [{ owner: 1 }, { owner: 2 }, { owner: null }], corrupt: [] });
    u.grantOf.set('dev.test.a', 'all');
    const code = await codeOf(u.od.restore('dev.test.a', '/b.sqlite'));
    if (code !== 'unavailable') bad.push(`an untrusted vault gave ${code}, want unavailable`);
    if (u.log.includes('restoreFile:dev.test.a')) bad.push('the file was swapped with no list to drop by');
    if (u.ownersOf('dev.test.a') !== '1,2,n') bad.push(`the database changed: ${u.ownersOf('dev.test.a')}`);
    if (Object.keys(u.pending.items).length !== 0) bad.push('the refused restore left its record');
    // grant 'none': no vault needed, every owned row goes
    u.grantOf.set('dev.test.a', 'none');
    await attempt(bad, 'restore none untrusted', () => u.od.restore('dev.test.a', '/b.sqlite'));
    if (u.ownersOf('dev.test.a') !== 'n') bad.push(`none, untrusted: ${u.ownersOf('dev.test.a')}`);
    // a restore owed at the start stays owed while the list is untrusted (the plugin stays off), and the first trusted state drops and starts it
    const r = world({ plugins: ['dev.test.a'], vault: [2] });
    r.trust.on = false;
    r.pending.items['dev.test.a'] = { restore: true, at: 1, tries: 0 };
    await attempt(bad, 'replay untrusted', () => r.od.replay());
    if (r.pending.items['dev.test.a']?.restore !== true || !r.od.blocked('dev.test.a')) bad.push('an untrusted replay cleared the owed restore');
    if (r.log.includes('start:dev.test.a')) bad.push('the plugin started with its restore drop owed');
    if (r.ownersOf('dev.test.a') !== '1,2,n') bad.push('an untrusted replay dropped rows');
    r.trust.on = true;
    await attempt(bad, 'sweepOnce', () => r.od.sweepOnce());
    if (r.ownersOf('dev.test.a') !== '2,n') bad.push(`the trusted drop did not run: ${r.ownersOf('dev.test.a')}`);
    if (Object.keys(r.pending.items).length !== 0 || !r.log.includes('start:dev.test.a')) bad.push('the plugin was not released after the trusted drop');
    // A step that did a restore drop and a keep clears both
    const k = world({ plugins: ['dev.test.a'], vault: [1, 2] });
    k.pending.items['dev.test.a'] = { restore: true, keep: [2], at: 1, tries: 0 };
    await attempt(bad, 'replay restore+keep', () => k.od.replay());
    if (Object.keys(k.pending.items).length !== 0) bad.push(`a restore step kept its keep debt: ${JSON.stringify(k.pending.items)}`);
    return bad.join('; ');
  });

  // An unreadable delete record (torn, locked, too big) owes unknown deletes: the start gate holds every plugin with a database instead of letting them start.
  await run('A4-gate-fails-closed', async () => {
    const bad: string[] = [];
    const w = world({ plugins: ['dev.test.a'] });
    const f = path.join(fresh(), 'pending-store-deletes.json');
    const od = new OwnerDeletes({ ...(w.od as unknown as { deps: OwnerDeleteDeps }).deps, pending: new FilePendingStore(f) });
    if (od.blocked('dev.test.a')) bad.push('a missing record blocks');
    fs.writeFileSync(f, '{"version":1,"items":{"dev.test.a":{"owned":[1]');   // torn
    if (!(await quiet(async () => od.blocked('dev.test.a')))) bad.push('a torn record does not hold a plugin with a database');
    if (od.blocked('dev.test.nodb')) bad.push('a plugin with no database is held');
    fs.writeFileSync(f, JSON.stringify({ version: 1, items: {}, pad: 'x'.repeat(300 * 1024) }));
    if (!(await quiet(async () => od.blocked('dev.test.a')))) bad.push('an oversize record does not hold');
    fs.writeFileSync(f, JSON.stringify({ version: 1, items: {} }));
    if (od.blocked('dev.test.a')) bad.push('a readable empty record still holds');
    return bad.join('; ');
  });

  // A pending file that cannot be parsed (torn, oversize, wrong version or shape) is set aside, a notice says so, and every plugin with a database gets a safe rebuild (restore + sweep).
  await run('A4-pending-bad-self-heals', async () => {
    const bad: string[] = [];
    const variants: [string, string][] = [
      ['torn', '{"version":1,"items":{"dev.test.a":{"owned":[1]'],
      ['oversize', JSON.stringify({ version: 1, items: {}, pad: 'x'.repeat(300 * 1024) })],
      ['version', JSON.stringify({ version: 9, items: {} })],
      ['shape', JSON.stringify({ version: 1, items: 'nope' })],
    ];
    for (const [label, text] of variants) {
      const w = world({ plugins: ['dev.test.a', 'dev.test.b'], vault: [1] });
      const dir = fresh(), f = path.join(dir, 'pending-store-deletes.json');
      fs.writeFileSync(f, text);
      let lost = 0;
      const od = new OwnerDeletes({ ...(w.od as unknown as { deps: OwnerDeleteDeps }).deps, pending: new FilePendingStore(f), lostNotice: () => { lost++; } });
      await attempt(bad, `${label} replay`, () => od.replay());
      const aside = fs.readdirSync(dir).filter(n => n.startsWith('pending-store-deletes.json.bad-'));
      if (aside.length !== 1 || (aside[0] && fs.readFileSync(path.join(dir, aside[0]), 'utf8') !== text)) bad.push(`${label}: the bad file was not set aside whole: ${aside.join()}`);
      if (lost !== 1) bad.push(`${label}: ${lost} notices, want 1`);
      if (od.blocked('dev.test.a') || od.blocked('dev.test.b')) bad.push(`${label}: still blocked after the rebuild ran`);
      if (w.ownersOf('dev.test.a') !== '1,n' || w.ownersOf('dev.test.b') !== '1,n') bad.push(`${label}: the rebuild did not sweep: ${w.ownersOf('dev.test.a')} | ${w.ownersOf('dev.test.b')}`);
      if (!w.log.includes('start:dev.test.a')) bad.push(`${label}: the plugin did not start after the rebuild`);
    }
    // a locked file (not a parse failure) is not set aside
    const w = world({ plugins: ['dev.test.a'] });
    const dir = fresh(), f = path.join(dir, 'pending-store-deletes.json');
    fs.mkdirSync(f);   // reading a directory fails with EISDIR: unreadable, not broken
    let lost = 0;
    const od = new OwnerDeletes({ ...(w.od as unknown as { deps: OwnerDeleteDeps }).deps, pending: new FilePendingStore(f), lostNotice: () => { lost++; } });
    await attempt(bad, 'locked replay', () => od.replay());
    if (lost !== 0 || fs.readdirSync(dir).length !== 1) bad.push('a file that is only locked was set aside');
    return bad.join('; ');
  });

  // A replayed removal whose vault.remove fails keeps the rows of that character (it is still in the vault); the first trusted state retries it, then the rows go and the plugins start.
  await run('A4-replay-vault-remove-fails', async () => {
    const bad: string[] = [];
    const w = world({ vault: [1, 2, 3] });
    for (const id of ['dev.test.a', 'dev.test.b']) w.pending.items[id] = { owned: [1], vault: [1], at: 1, tries: 0 };
    w.faults.set('vault.remove', coded('unavailable', 'keychain_unavailable'));
    await attempt(bad, 'replay', () => w.od.replay());
    if (w.ownersOf('dev.test.a') !== '1,2,n' || w.ownersOf('dev.test.b') !== '1,2,n') bad.push(`rows of a character still in the vault were deleted: ${w.ownersOf('dev.test.a')} | ${w.ownersOf('dev.test.b')}`);
    if (!w.vault.has(1)) bad.push('harness: the vault lost the character');
    if (!w.pending.items['dev.test.a']?.vault || !w.od.blocked('dev.test.a')) bad.push('the owed removal was not kept');
    if (w.log.some(e => e.startsWith('start:'))) bad.push('a plugin started with a removal owed');
    w.faults.clear();
    await attempt(bad, 'sweepOnce', () => w.od.sweepOnce());
    if (w.vault.has(1)) bad.push('the first trusted state did not retry the vault removal');
    if (w.ownersOf('dev.test.a') !== '2,n' || w.ownersOf('dev.test.b') !== '2,n') bad.push(`rows after the retry: ${w.ownersOf('dev.test.a')} | ${w.ownersOf('dev.test.b')}`);
    if (Object.keys(w.pending.items).length !== 0) bad.push(`records left: ${JSON.stringify(w.pending.items)}`);
    if (!w.log.includes('start:dev.test.a') || !w.log.includes('start:dev.test.b')) bad.push('the plugins did not start after the retry');
    return bad.join('; ');
  });

  // The old database file and its -wal are set aside, not deleted, before the new file is renamed in: a rename that fails puts both back.
  await run('A4-restore-rename-fails-keeps-wal', async () => {
    const bad: string[] = [];
    const dir = path.join(fresh(), 'db'); fs.mkdirSync(dir, { recursive: true });
    const src = path.join(fresh(), 'src.sqlite'); fs.writeFileSync(src, 'NEWFILE');
    const put = (): void => { fs.writeFileSync(path.join(dir, 'main.sqlite'), 'OLDFILE'); fs.writeFileSync(path.join(dir, 'main.sqlite-wal'), 'OLDWAL-committed-rows'); };
    put();
    // a scripted process: opens, accepts verifyBackup, closes
    const spawn = (): never => {
      const c = new EventEmitter() as EventEmitter & { postMessage(m: { op: string; n?: number }): void; kill(): boolean };
      c.postMessage = m => { queueMicrotask(() => { if (m.op === 'open') c.emit('message', { op: 'opened' }); else if (m.op === 'verifyBackup') c.emit('message', { op: 'done', n: m.n }); else if (m.op === 'close') c.emit('exit', 0); }); };
      c.kill = () => { queueMicrotask(() => c.emit('exit', null)); return true; };
      return c as never;
    };
    let failRename = true;
    const host = new StoreHost({
      dbDir: () => dir, spawn, timers: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t as NodeJS.Timeout) }, now: () => Date.now(),
      makePorts: () => ({ forProc: null, forPreload: null }), sendToPage: () => undefined, notice: () => undefined, log: () => undefined,
      rename: async (from, to) => { if (failRename) throw coded('unavailable', 'EBUSY'); fs.renameSync(from, to); },
    });
    try {
      const code = await codeOf(host.restoreFile('dev.test.a', 8, src, async () => undefined));
      if (code !== 'unavailable') bad.push(`a failed rename gave ${code}`);
      if (fs.readFileSync(path.join(dir, 'main.sqlite'), 'utf8') !== 'OLDFILE') bad.push('the old database file is not back');
      if (!fs.existsSync(path.join(dir, 'main.sqlite-wal')) || fs.readFileSync(path.join(dir, 'main.sqlite-wal'), 'utf8') !== 'OLDWAL-committed-rows') bad.push('the old -wal was deleted or changed (committed rows lost)');
      const left = fs.readdirSync(dir).filter(n => !n.startsWith('main.sqlite')).join();
      if (left) bad.push(`files left beside the database: ${left}`);
      failRename = false;
      await host.restoreFile('dev.test.a', 8, src, async () => undefined);
      if (fs.readFileSync(path.join(dir, 'main.sqlite'), 'utf8') !== 'NEWFILE' || fs.existsSync(path.join(dir, 'main.sqlite-wal'))) bad.push('the restore did not replace the file and its log');
      if (fs.readdirSync(dir).join() !== 'main.sqlite') bad.push(`files left after a restore: ${fs.readdirSync(dir)}`);
    } finally { await host.stopAll(); }
    return bad.join('; ');
  });

  // main.sqlite never goes missing during a restore swap (the old file is linked aside, the stage is renamed over it in one step), and a crash that left it missing (restore.old only) is recovered before anything opens.
  await run('A4-restore-rename-window', async () => {
    const bad: string[] = [];
    const scripted = (): never => {
      const c = new EventEmitter() as EventEmitter & { postMessage(m: { op: string; n?: number }): void; kill(): boolean };
      c.postMessage = m => { queueMicrotask(() => { if (m.op === 'open') c.emit('message', { op: 'opened' }); else if (m.op === 'verifyBackup') c.emit('message', { op: 'done', n: m.n }); else if (m.op === 'close') c.emit('exit', 0); }); };
      c.kill = () => { queueMicrotask(() => c.emit('exit', null)); return true; };
      return c as never;
    };
    const mk = (dir: string, rename?: (a: string, b: string) => Promise<void>): StoreHost => new StoreHost({
      dbDir: () => dir, spawn: scripted, timers: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t as NodeJS.Timeout) }, now: () => Date.now(),
      makePorts: () => ({ forProc: null, forPreload: null }), sendToPage: () => undefined, notice: () => undefined, log: () => undefined, ...(rename ? { rename } : {}),
    });
    const rd = (dir: string, n: string): string | null => { try { return fs.readFileSync(path.join(dir, n), 'utf8'); } catch { return null; } };
    // 1 the swap itself: main.sqlite exists at every step, including the moment the stage is renamed over it
    {
      const dir = path.join(fresh(), 'db'); fs.mkdirSync(dir, { recursive: true });
      const src = path.join(fresh(), 'src.sqlite'); fs.writeFileSync(src, 'NEWFILE');
      fs.writeFileSync(path.join(dir, 'main.sqlite'), 'OLDFILE'); fs.writeFileSync(path.join(dir, 'main.sqlite-wal'), 'OLDWAL');
      const seen: boolean[] = [];
      const host = mk(dir, async (from, to) => { seen.push(fs.existsSync(path.join(dir, 'main.sqlite'))); fs.renameSync(from, to); });
      try { await host.restoreFile('dev.test.a', 8, src, async () => undefined); } finally { await host.stopAll(); }
      if (seen.length === 0 || seen.includes(false)) bad.push(`main.sqlite was missing during the swap: ${seen.join()}`);
      if (rd(dir, 'main.sqlite') !== 'NEWFILE' || fs.readdirSync(dir).join() !== 'main.sqlite') bad.push(`after a restore: ${fs.readdirSync(dir).join()}`);
    }
    // 2 a crash left main.sqlite missing: whileOpen puts the old file and its log back before it looks for the database
    {
      const dir = path.join(fresh(), 'db'); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'restore.old'), 'OLDFILE'); fs.writeFileSync(path.join(dir, 'restore.old-wal'), 'OLDWAL'); fs.writeFileSync(path.join(dir, 'restore.tmp'), 'NEWFILE');
      const host = mk(dir);
      try { await host.whileOpen('dev.test.a', 8, async () => undefined); } catch (e) { bad.push(`whileOpen after a crash: ${(e as Error).message}`); } finally { await host.stopAll(); }
      if (rd(dir, 'main.sqlite') !== 'OLDFILE' || rd(dir, 'main.sqlite-wal') !== 'OLDWAL') bad.push(`the old file was not put back: ${rd(dir, 'main.sqlite')} ${rd(dir, 'main.sqlite-wal')}`);
      if (fs.existsSync(path.join(dir, 'restore.old'))) bad.push('restore.old was left beside a standing main.sqlite');
    }
    // 3 the same crash, then the user restores again: the old file is back first, then replaced
    {
      const dir = path.join(fresh(), 'db'); fs.mkdirSync(dir, { recursive: true });
      const src = path.join(fresh(), 'src.sqlite'); fs.writeFileSync(src, 'NEWFILE');
      fs.writeFileSync(path.join(dir, 'restore.old'), 'OLDFILE');
      const host = mk(dir);
      try { await host.restoreFile('dev.test.a', 8, src, async () => undefined); } catch (e) { bad.push(`restoreFile after a crash: ${(e as Error).message}`); } finally { await host.stopAll(); }
      if (rd(dir, 'main.sqlite') !== 'NEWFILE') bad.push(`restore after a crash: ${rd(dir, 'main.sqlite')}`);
    }
    return bad.join('; ');
  });

  // A revoke that fails takes back its own debt only; a concurrent character removal on the same plugin still deletes its rows (the failed 'all' is never carried out by the other call's step).
  await run('A4-concurrent-revoke-fail-vs-E1', async () => {
    const bad: string[] = [];
    const w = world({ plugins: ['dev.test.a'], vault: [1, 2, 3] });
    w.faults.set('ownedWipe:dev.test.a', coded('unavailable', 'busy'));
    const [rv] = await Promise.all([codeOf(w.od.revoke('dev.test.a', false)), codeOf(w.od.removeCharacter(1))]);
    if (rv === 'ok') bad.push('the failing revoke resolved');
    if (w.ownersOf('dev.test.a') !== '2,n') bad.push(`rows: ${w.ownersOf('dev.test.a')}, want 2,n (owner 1 deleted by the removal, owner 2 and local kept by the failed revoke)`);
    if (Object.keys(w.pending.items).length !== 0) bad.push(`records left: ${JSON.stringify(w.pending.items)}`);
    if (w.vault.has(1)) bad.push('the character is still in the vault');
    // the other order: the removal holds a failing debt, the revoke succeeds and carries out its own all
    const x = world({ plugins: ['dev.test.a'], vault: [1, 2, 3] });
    x.faults.set('ownerDelete:dev.test.a', coded('unavailable', 'busy'));
    await Promise.all([codeOf(x.od.removeCharacter(1)), codeOf(x.od.revoke('dev.test.a', false))]);
    if (x.ownersOf('dev.test.a') !== 'n') bad.push(`revoke after a failing removal: ${x.ownersOf('dev.test.a')}`);
    return bad.join('; ');
  });

  // A character removal whose vault.remove fails retracts under the plugin locks; a concurrent narrow that fails and retracts re-adds the removal's debt, so the order of the two retracts must not leave owned/vault behind.
  await run('A4-concurrent-retract-order', async () => {
    const bad: string[] = [];
    const w = world({ plugins: ['dev.test.b'], vault: [1, 9] });
    const gate = () => { let open!: () => void; const p = new Promise<void>(r => { open = r; }); return { p, open }; };
    const g1 = gate(), g2 = gate(), inKeep = gate();
    const deps = (w.od as unknown as { deps: OwnerDeleteDeps }).deps;
    deps.vault.remove = async () => { await g1.p; throw coded('unavailable', 'cynod refused'); };
    const ow = deps.store.whileOpen.bind(deps.store);
    deps.store.whileOpen = ((id: string, q: number, fn: (o: StoreOps) => Promise<unknown>) => ow(id, q, ops => fn({ ...ops, ownerKeep: async () => { inKeep.open(); await g2.p; throw coded('unavailable', 'busy'); } }))) as typeof deps.store.whileOpen;
    const e1 = codeOf(w.od.removeCharacter(9));
    while (!w.pending.items['dev.test.b']) await tick();   // the removal's add stands
    const nr = codeOf(w.od.narrow('dev.test.b', [1]));
    await inKeep.p;                                        // narrow added (before = the removal's debt) and is in its step
    g1.open(); await tick(); await tick();                 // the removal fails now; its retract must wait for narrow's lock
    g2.open();
    const [r1, r2] = await Promise.all([e1, nr]);
    if (r1 === 'ok' || r2 === 'ok') bad.push(`both must fail: ${r1} ${r2}`);
    if (Object.keys(w.pending.items).length !== 0) bad.push(`records left: ${JSON.stringify(w.pending.items)}`);
    if (!w.vault.has(9)) bad.push('the character left the vault');
    return bad.join('; ');
  });

  // The Go part is cynod/cmd/cynod (vault.remove forgets the ESI cache); ST-RH3 lives in testmode-store.ts
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  suite.end();
  process.exit();
}
void main();
