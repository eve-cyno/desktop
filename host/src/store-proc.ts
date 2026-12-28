// The plugin database process: one per plugin, started by StoreHost (storehost.ts) with utilityProcess.fork (a
// child_process.fork stand-in in tests). It holds the store engine and nothing else; plugin SQL runs only here, never in main. Its working
// directory is the plugin's `db` directory and it opens only `main.sqlite` there. It trusts only its parent and checks every message's shape.
// Messages (n: main's call number; page: main's page-connection number):
//   main -> here: {op:'open', file, pluginId, quotaPages, firstInSession, quarantinedAt, mainPid}, {op:'quota', quotaPages}, {op:'page', page} (+ one port),
//                 {op:'pageGone', page}, {op:'call', n, page, id, kind, p}, {op:'close'},
//                 the owner-delete ops (StoreHost.whileOpen): {op:'ownerDelete', n, characterIds}, {op:'ownerKeep', n, characterIds} (every owner not listed goes), {op:'ownedWipe', n}, {op:'wipeAll', n}, {op:'removeQuarantined', n},
//                 {op:'backup', n} (VACUUM INTO `backup.tmp` beside the database) and {op:'verifyBackup', n} (the restore check of the staged `restore.tmp`; neither ends with a checkpoint)
//                 each ends with wal_checkpoint(TRUNCATE) (busy must be 0) and answers {op:'done', n} or {op:'error', n, reason}
//   here -> main: {op:'opened', userVersion}, {op:'openFailed', reason}, {op:'done', n}, {op:'error', n, reason, detail?},
//                 {op:'quarantined', at, cause}, {op:'closed'}
//   here -> the page's preload, over its reply port: {id, result} only (main never copies rows)
// It installs no SIGTERM or SIGINT handler (utilityProcess.kill() sends SIGTERM, and a JS handler would wait for a running statement), and it writes
// reason codes to stderr, never a message, a path or SQL (stderr reaches main's log).
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { StoreError, openEngine, verifyBackup } from './store/engine.gen';
import type { Engine } from './store/engine.gen';
import { BACKUP_TMP, RESTORE_TMP, STORE_FILE } from './storehost';

type ReplyPort = { postMessage(m: unknown): void; close(): void; start?(): void };
type ParentPort = { on(ev: 'message', fn: (e: { data: unknown; ports?: ReplyPort[] }) => void): unknown; postMessage(m: unknown): void };
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort; // set in a utilityProcess, absent under fork

const send = (m: object): void => {
  try { if (parentPort) parentPort.postMessage(m); else process.send?.(m); } catch { /* main is gone: this process ends with it */ }
};
const code = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c.slice(0, 40) : e instanceof Error ? e.name.slice(0, 40) : 'error';
};
const log = (what: string, e?: unknown): void => { try { process.stderr.write(`STORE_PROC ${what}${e === undefined ? '' : ` ${code(e)}`}\n`); } catch { /* no stderr */ } };

let engine: Engine | undefined;
let pluginId = '';
let quotaPages = 0;
const ports = new Map<number, ReplyPort>();
let chain: Promise<void> = Promise.resolve(); // calls and the close run one after the other, in the order main sent them

const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= lo && v <= hi;
const KINDS = new Set(['migrate', 'query', 'write', 'usage']);
const MAX_PAGES_OF_QUOTA = 2048 * 256;

// Main killed during a running statement: the JS thread is busy inside SQLite and never sees the closed channel, so the process would run on as an
// orphan (measured, Linux, check ST-C7). A watchdog on its own thread polls main's pid and ends the process. It starts at the first `open`.
let watchdog: Worker | undefined;
function watchMain(pid: unknown): void {
  if (watchdog || !isInt(pid, 2, 2 ** 31 - 1)) return;
  const src = `const { workerData: pid } = require('node:worker_threads');
    setInterval(() => { try { process.kill(pid, 0); } catch (e) { if (e && e.code !== 'EPERM') process.kill(process.pid, 'SIGKILL'); } }, 500);`;
  try { watchdog = new Worker(src, { eval: true, workerData: pid }); watchdog.unref(); } catch (e) { log('watchdog failed', e); }
}

function open(m: Record<string, unknown>): void {
  if (engine) return;
  watchMain(m.mainPid);
  if (m.file !== STORE_FILE || typeof m.pluginId !== 'string' || m.pluginId.length === 0 || m.pluginId.length > 200 || !isInt(m.quotaPages, 256, MAX_PAGES_OF_QUOTA) || typeof m.firstInSession !== 'boolean' ||
    !(m.quarantinedAt === null || isInt(m.quarantinedAt, 0, Number.MAX_SAFE_INTEGER))) {
    send({ op: 'openFailed', reason: 'internal' }); return;
  }
  pluginId = m.pluginId;
  quotaPages = m.quotaPages as number;
  try {
    engine = openEngine({
      DatabaseSync, file: path.join(process.cwd(), STORE_FILE), pluginId, quotaPages: m.quotaPages, firstInSession: m.firstInSession, quarantinedAt: m.quarantinedAt,
      onQuarantine: (at, cause) => send({ op: 'quarantined', at, cause }),
    });
  } catch (e) {
    const reason = e instanceof StoreError ? e.reason : 'internal';
    log(`open failed ${reason}`, e instanceof StoreError ? undefined : e);
    send({ op: 'openFailed', reason });
    return;
  }
  send({ op: 'opened', userVersion: 0 });
}

async function call(m: Record<string, unknown>): Promise<void> {
  const n = m.n;
  if (!isInt(n, 1, Number.MAX_SAFE_INTEGER) || !isInt(m.page, 0, Number.MAX_SAFE_INTEGER) || !isInt(m.id, 0, Number.MAX_SAFE_INTEGER) || typeof m.kind !== 'string' || !KINDS.has(m.kind)) return;
  const fail = (reason: string, detail?: string): void => send({ op: 'error', n, reason, ...(detail !== undefined ? { detail } : {}) });
  const port = ports.get(m.page);
  if (!engine) { fail('stopped'); return; }
  if (!port && parentPort) { fail('page_gone'); return; } // under a utilityProcess a result without its page has nowhere to go
  try {
    const kind = m.kind as 'migrate' | 'query' | 'write' | 'usage';
    const result = kind === 'usage' ? await engine.usage() : await (engine[kind] as (p: never) => Promise<unknown>)(m.p as never);
    if (port) port.postMessage({ id: m.id, result }); // straight to the page's preload
    else send({ op: 'result', n, page: m.page, id: m.id, result }); // the fork stand-in of the tests has no reply ports
    send({ op: 'done', n });
  } catch (e) {
    if (e instanceof StoreError) fail(e.reason, e.detail);
    else { log('call failed', e); fail('internal'); }
  }
}

const HOST_OPS = new Set(['ownerDelete', 'ownerKeep', 'ownedWipe', 'wipeAll', 'removeQuarantined', 'backup', 'verifyBackup']);
const MAX_OWNER_IDS = 10_000;

/** The owner-delete ops: one transaction over all owned tables (all or nothing), then a checkpoint that truncates the log. Never opens or creates a database by itself. */
async function hostOp(m: Record<string, unknown>): Promise<void> {
  const n = m.n;
  if (!isInt(n, 1, Number.MAX_SAFE_INTEGER) || typeof m.op !== 'string' || !HOST_OPS.has(m.op)) return;
  const fail = (reason: string): void => send({ op: 'error', n, reason });
  if (!engine) { fail('stopped'); return; }
  try {
    switch (m.op) {
      case 'ownerDelete': {
        const ids = m.characterIds;
        if (!Array.isArray(ids) || ids.length > MAX_OWNER_IDS || !ids.every(i => isInt(i, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))) { fail('bad_params'); return; }
        engine.ownerDelete(ids as number[]);
        break;
      }
      case 'ownerKeep': {
        const keep = m.characterIds;
        if (!Array.isArray(keep) || keep.length === 0 || keep.length > MAX_OWNER_IDS || !keep.every(i => isInt(i, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))) { fail('bad_params'); return; }
        engine.ownerKeep(keep as number[]);
        break;
      }
      case 'ownedWipe': engine.ownedWipe(); break;
      case 'wipeAll': engine.wipeAll(); break;
      case 'backup': engine.backup(BACKUP_TMP); break;
      case 'verifyBackup': verifyBackup({ DatabaseSync, file: path.join(process.cwd(), RESTORE_TMP), pluginId, quotaPages }); break;
      default: removeQuarantined(); break;
    }
    if (m.op !== 'removeQuarantined' && m.op !== 'backup' && m.op !== 'verifyBackup' && engine.checkpoint() !== 0) { fail('busy'); return; }
    send({ op: 'done', n });
  } catch (e) {
    if (e instanceof StoreError) fail(e.reason);
    else { log('host op failed', e); fail('internal'); }
  }
}

/** Removes every `main.sqlite.corrupt-*` copy and its `-wal` / `-shm`; a link is unlinked, never followed. */
function removeQuarantined(): void {
  const prefix = `${STORE_FILE}.corrupt-`;
  for (const f of fs.readdirSync(process.cwd())) {
    if (f.startsWith(prefix)) fs.rmSync(path.join(process.cwd(), f), { force: true, maxRetries: 3, retryDelay: 100 });
  }
}

function close(): void {
  try { engine?.close(); } catch (e) { log('close failed', e); }
  engine = undefined;
  for (const p of ports.values()) { try { p.close(); } catch { /* already closed */ } }
  ports.clear();
  send({ op: 'closed' });
  process.exit(0);
}

function receive(m: unknown, got: ReplyPort[] | undefined): void {
  if (!m || typeof m !== 'object') return;
  const msg = m as Record<string, unknown>;
  switch (msg.op) {
    case 'open': open(msg); break;
    case 'quota': if (engine && isInt(msg.quotaPages, 256, MAX_PAGES_OF_QUOTA)) engine.setQuota(msg.quotaPages); break;
    case 'page': {
      const port = got?.[0];
      if (!port || !isInt(msg.page, 0, Number.MAX_SAFE_INTEGER)) break;
      ports.get(msg.page)?.close();
      ports.set(msg.page, port);
      port.start?.(); // the preload only receives; this end never reads
      break;
    }
    case 'pageGone': {
      if (!isInt(msg.page, 0, Number.MAX_SAFE_INTEGER)) break;
      const p = ports.get(msg.page);
      ports.delete(msg.page);
      try { p?.close(); } catch { /* already closed */ }
      break;
    }
    case 'call': chain = chain.then(() => call(msg)); break;
    case 'close': chain = chain.then(close); break;
    case 'ownerDelete': case 'ownerKeep': case 'ownedWipe': case 'wipeAll': case 'removeQuarantined': case 'backup': case 'verifyBackup': chain = chain.then(() => hostOp(msg)); break;
    default: break;
  }
}

process.on('uncaughtException', e => { log('uncaught', e); process.exit(1); });
process.on('unhandledRejection', e => { log('unhandled', e); process.exit(1); });

if (parentPort) parentPort.on('message', e => receive(e.data, e.ports));
else {
  process.on('message', m => receive(m, undefined));
  process.on('disconnect', () => process.exit(0)); // forked: main went away
}
