// Crash-safe small JSON files (grants, plugin storage). Pure Node, no Electron.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? 'error';
// Only the error code is ever logged: never file content, never an fs message (those carry paths).
const warn = (what: string, e: unknown) => console.warn(`atomicfile: ${what} failed (${codeOf(e)})`);

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** readJsonDetailed tries a held file this many times before it answers `busy`. */
export const READ_TRIES = 10;
const WIN_BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

// Windows refuses a rename over a file that an antivirus scanner or indexer has open for a moment: retry briefly.
export function renameWithRetry(from: string, to: string): void {
  const tries = process.platform === 'win32' ? 10 : 1;
  for (let i = 1; ; i++) {
    try { fs.renameSync(from, to); return; }
    catch (e) {
      if (i >= tries || !WIN_BUSY.has(codeOf(e))) throw e;
      sleepSync(25);
    }
  }
}

// Writes <file>.<pid>.<random>.tmp (mode 0600), fsyncs it, renames it over the target, then fsyncs the directory so the rename itself is
// durable. Windows cannot open a directory for fsync: skipped there; a directory-fsync error is ignored everywhere.
export function writeFileAtomic(file: string, data: string | Uint8Array): void {
  // A unique name opened with O_EXCL (never a planted symlink or a file another instance is writing).
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    renameWithRetry(tmp, file);
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* already gone */ } throw e; }
  if (process.platform === 'win32') return;
  try {
    const dfd = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
  } catch { /* the rename happened; durability of the directory entry is best effort */ }
}

export async function renameWithRetryAsync(from: string, to: string): Promise<void> {
  const tries = process.platform === 'win32' ? 10 : 1;
  for (let i = 1; ; i++) {
    try { await fs.promises.rename(from, to); return; }
    catch (e) {
      if (i >= tries || !WIN_BUSY.has(codeOf(e))) throw e;
      await new Promise<void>(r => setTimeout(r, 25));
    }
  }
}

// writeFileAtomic without blocking the main process: the same unique temp file (O_EXCL | O_NOFOLLOW, mode 0600), fsync, rename over the
// target (retried on Windows), directory fsync (not on Windows). For a target the user picked, which may sit on a slow or remote volume
// (a USB stick, an SMB share): a synchronous write there would freeze every window. The temp file is removed when a step fails.
export async function writeFileAtomicAsync(file: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fh = await fs.promises.open(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally { await fh.close(); }
    await renameWithRetryAsync(tmp, file);
  } catch (e) { await fs.promises.unlink(tmp).catch(() => undefined); throw e; }
  if (process.platform === 'win32') return;
  try {
    const dh = await fs.promises.open(path.dirname(file), 'r');
    try { await dh.sync(); } finally { await dh.close(); }
  } catch { /* the rename happened; durability of the directory entry is best effort */ }
}

// Renames file to <file>.corrupt-<epochMs>, adding -1, -2... when that name exists (an earlier copy is never overwritten).
// Returns the file name (no directory) it was kept as, or null when it could not be moved; the file is then left alone.
export function quarantine(file: string): string | null {
  const stamp = `${file}.corrupt-${Date.now()}`;
  for (let i = 0; i < 1000; i++) {
    const target = i === 0 ? stamp : `${stamp}-${i}`;
    if (fs.existsSync(target)) continue;
    try { fs.renameSync(file, target); return path.basename(target); }
    catch (e) { warn('quarantine', e); return null; }
  }
  return null;
}
// The quarantined result, with the kept file name when the move worked (a file name only: never a path, which carries the user's home).
const quarantined = (file: string): ReadResult => { const kept = quarantine(file); return kept === null ? { status: 'quarantined' } : { status: 'quarantined', kept }; };

// Test seam for the read path: a file reader, and the Windows switch and sleep so the retry can run on any platform.
export type ReadIO = { readFileSync(file: string, enc: 'utf8'): string; win32?: boolean; sleep?: (ms: number) => void };
export type ReadResult = { status: 'ok'; value: unknown } | { status: 'quarantined'; kept?: string } | { status: 'missing' | 'busy' };

// Never throws. Missing: no file. Quarantined: unparseable, wrong shape (`accept` said no) or unreadable and moved aside;
// a copy stays for inspection. Busy (Windows only: EACCES/EBUSY/EPERM still after 10 tries, 25 ms apart): the file is left
// exactly where it is, because a good file that is only locked for a moment must not be moved or overwritten.
export function readJsonDetailed(file: string, accept?: (v: unknown) => boolean, io?: ReadIO): ReadResult {
  const read = io?.readFileSync ?? ((f: string, enc: 'utf8') => fs.readFileSync(f, enc));
  const win = io?.win32 ?? process.platform === 'win32';
  const sleep = io?.sleep ?? sleepSync;
  let text: string;
  for (let i = 1; ; i++) {
    try { text = read(file, 'utf8'); break; }
    catch (e) {
      const c = codeOf(e);
      if (c === 'ENOENT') return { status: 'missing' };
      if (win && WIN_BUSY.has(c)) {
        if (i < READ_TRIES) { sleep(25); continue; }
        warn('read', e);
        return { status: 'busy' };
      }
      warn('read', e);
      return quarantined(file);
    }
  }
  let v: unknown;
  try { v = JSON.parse(text); }
  catch { return quarantined(file); }
  if (accept && !accept(v)) return quarantined(file);
  return { status: 'ok', value: v };
}
