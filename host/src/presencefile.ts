// Reads one of the presence caches (presence.json, esi-names.json). Unlike the house reader a corrupt file is deleted, not moved aside:
// both are caches that ESI rebuilds, and presence.json holds the user's wallet and location, which must not linger in a copy.
// A Windows lock (EACCES/EBUSY/EPERM after 10 tries, 25 ms apart) leaves the file exactly where it is. Never throws. Pure Node.
import * as fs from 'node:fs';
import type { ReadIO } from './atomicfile';

export type CacheRead = { status: 'ok'; value: unknown } | { status: 'missing' | 'discarded' | 'busy' };

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? 'error';
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function readCache(file: string, accept: (v: unknown) => boolean, io?: ReadIO): CacheRead {
  const read = io?.readFileSync ?? ((f: string, enc: 'utf8') => fs.readFileSync(f, enc));
  const win = io?.win32 ?? process.platform === 'win32';
  const sleep = io?.sleep ?? sleepSync;
  const discard = (): CacheRead => { try { fs.unlinkSync(file); } catch { /* it stays; the next write replaces it */ } return { status: 'discarded' }; };
  let text: string;
  for (let i = 1; ; i++) {
    try { text = read(file, 'utf8'); break; }
    catch (e) {
      const c = codeOf(e);
      if (c === 'ENOENT') return { status: 'missing' };
      if (win && BUSY.has(c)) {
        if (i < 10) { sleep(25); continue; }
        return { status: 'busy' };
      }
      return discard();
    }
  }
  let v: unknown;
  try { v = JSON.parse(text); } catch { return discard(); }
  return accept(v) ? { status: 'ok', value: v } : discard();
}
