// Backup: the stand-in store saves chunked EFT files (at most 1 MiB each) plus a JSON index. The index holds rows, bodies without their fit,
// collections and folders and says which chunk and position holds each fit; chunks are saved first, the index last. In-game (owned) rows are never in a backup.
import { trackDigest } from './inflight.js';
import { renderName } from './format.js';
import type { EngineFit, ParsedFit } from '../engine/types.js';
import type { ImplantSet } from './implantsets.js';
import type { Collection, Draft, FitBody, Folder, LibraryRow } from './model.js';

export const MAX_FILE_BYTES = 1048576;
export const INDEX_NAME = 'fitmanager-index.json';
// Index version 2 records the SHA-256 of every chunk text, so restore finds each file by its content (any order, a wrong file is named). Version 1 (no digests) is still read:
// its chunks are taken in the order given and each fit's name must match the index entry (the files cannot be told apart otherwise).
// Version 3 adds `implantSets` (the custom implant sets: type ids and a name, no owner); versions 1 and 2 have none and still restore.
const VERSION = 3;
const READABLE = [1, 2, 3];
const LONG_NAME = 256;   // a longer name stays out of the index (it is in the chunk header)

const utf8 = (s: string): number => new TextEncoder().encode(s).length;
async function sha256(text: string): Promise<string> {
  const buf = await trackDigest(globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const tooLarge = (what: string): Error => Object.assign(new Error(`${what} is over 1 MiB`), { code: 'too_large' });

type BodyNoFit = Omit<FitBody, 'fit' | 'name'> & { name?: string } & Partial<Omit<Draft, keyof FitBody>>;
export interface BackupEntry { row: Omit<LibraryRow, 'name'> & { name?: string }; body: BodyNoFit; chunk: number; pos: number }
export interface BackupIndex {
  version: number; createdAt: string; collections: Collection[]; folders: Folder[];
  /** Version 3; absent in older backups. */
  implantSets?: ImplantSet[];
  chunks: Array<{ name: string; count: number; sha256?: string }>; entries: BackupEntry[];
}
export interface BackupFile { name: string; text: string }

export async function buildBackup(
  items: Array<{ row: LibraryRow; body: FitBody | Draft; owner?: number | null }>,
  ctx: { engine: { render(fit: EngineFit, name: string): Promise<string> }; collections: Collection[]; folders: Folder[]; implantSets?: ImplantSet[]; createdAt: string },
): Promise<{ chunks: BackupFile[]; index: BackupFile }> {
  const kept = items.filter((i) => (i.owner ?? null) === null && i.row.provenance.source !== 'esi');
  const texts: string[][] = []; const counts: number[] = []; const entries: BackupEntry[] = [];
  let cur: string[] = []; let size = 0;
  const flush = (): void => { if (cur.length) { texts.push(cur); counts.push(cur.length); cur = []; size = 0; } };
  for (const it of kept) {
    const raw = await ctx.engine.render(it.body.fit, renderName(it.body.name));
    const text = raw.endsWith('\n') ? raw : `${raw}\n`;
    const n = utf8(text);
    if (n > MAX_FILE_BYTES) throw tooLarge(`"${it.body.name.slice(0, 40)}"`);
    if (cur.length && size + n + 1 > MAX_FILE_BYTES) flush();
    entries.push({ row: slim(it.row, it.row.name === it.body.name), body: slimBody(it.body, it.row.name === it.body.name), chunk: texts.length, pos: cur.length });
    size += n + (cur.length ? 1 : 0); cur.push(text);
  }
  flush();
  const chunks = texts.map((parts, i) => ({ name: `fitmanager-fits-${String(i + 1).padStart(3, '0')}.txt`, text: parts.join('\n') }));
  const index: BackupIndex = { version: VERSION, createdAt: ctx.createdAt, collections: ctx.collections, folders: ctx.folders, implantSets: ctx.implantSets ?? [], chunks: await Promise.all(chunks.map(async (c, i) => ({ name: c.name, count: counts[i]!, sha256: await sha256(c.text) }))), entries };
  const indexText = JSON.stringify(index);
  if (utf8(indexText) > MAX_FILE_BYTES) throw tooLarge('the backup index');
  return { chunks, index: { name: INDEX_NAME, text: indexText } };
}

function slim(row: LibraryRow, same: boolean): BackupEntry['row'] {
  const { name, ...rest } = row;
  return same && utf8(name) > LONG_NAME ? rest : row;
}
function slimBody(body: FitBody | Draft, same: boolean): BodyNoFit {
  const { fit: _fit, name, ...rest } = body;
  void _fit;
  return same && utf8(name) > LONG_NAME ? rest : { ...rest, name };
}

export function parseBackupIndex(text: string): BackupIndex {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Error('the backup index is not valid JSON'); }
  const o = v as Partial<BackupIndex> | null;
  if (!o || typeof o !== 'object' || !READABLE.includes(o.version as number)) throw new Error('the backup index has an unknown version');
  if (!Array.isArray(o.entries) || !Array.isArray(o.chunks) || !Array.isArray(o.collections) || !Array.isArray(o.folders)) throw new Error('the backup index is incomplete');
  if (o.implantSets !== undefined && !Array.isArray(o.implantSets)) throw new Error('the backup index is incomplete');
  return o as BackupIndex;
}

export async function restoreEntries(
  index: BackupIndex, chunkTexts: string[], engine: { parse(text: string): Promise<{ fits: ParsedFit[] }> },
): Promise<{ entries: Array<{ row: LibraryRow; body: FitBody | Draft; owner: null }>; collections: Collection[]; folders: Folder[]; implantSets: unknown[] }> {
  if (chunkTexts.length !== index.chunks.length) throw new Error(`the backup needs ${index.chunks.length} fit files, got ${chunkTexts.length}`);
  const ordered = await inIndexOrder(index, chunkTexts);
  const parsed: ParsedFit[][] = [];
  for (let i = 0; i < ordered.length; i++) {
    const fits = (await engine.parse(ordered[i]!)).fits;
    if (fits.length !== index.chunks[i]!.count) throw new Error(`fit file ${index.chunks[i]!.name} does not hold ${index.chunks[i]!.count} fits`);
    parsed.push(fits);
  }
  const entries = index.entries.map((e) => {
    const p = parsed[e.chunk]?.[e.pos];
    if (!p) throw new Error('the backup index points at a missing fit');
    const name = e.row.name ?? p.name;
    if (index.chunks[e.chunk]!.sha256 === undefined) {          // version 1: the only identity left is the fit's own name
      const known = e.body.name ?? e.row.name;
      if (known !== undefined && known.trim() !== p.name.trim()) throw new Error(`fit file ${index.chunks[e.chunk]!.name} is not the one the index expects (fit "${known}" is not in it)`);
    }
    const folderId = typeof e.row.folderId === 'string' && e.row.folderId !== '' ? e.row.folderId : null;   // an old '' or missing folder id is no folder; a real one stays
    return { row: { ...e.row, name, folderId } as LibraryRow, body: { ...e.body, name: e.body.name ?? p.name, fit: p.fit } as FitBody | Draft, owner: null };
  });
  return { entries, collections: index.collections, folders: index.folders, implantSets: index.implantSets ?? [] };
}

/** Version 2: each text is matched to its chunk by digest, in any order; a text that belongs to no chunk (or twice) is named. Version 1: the order given. */
async function inIndexOrder(index: BackupIndex, texts: string[]): Promise<string[]> {
  if (index.chunks.some((c) => c.sha256 === undefined)) return texts;
  const byHash = new Map<string, string>();
  for (const text of texts) {
    const h = await sha256(text);
    if (byHash.has(h)) throw new Error('the same fit file was chosen twice');
    byHash.set(h, text);
  }
  return index.chunks.map((c) => {
    const text = byHash.get(c.sha256!);
    if (text === undefined) throw new Error(`fit file ${c.name} is missing, or it is not the file of this backup`);
    return text;
  });
}

/** Whole days since the last backup; due at or past the reminder. */
export function backupDue(lastBackup: string | null, now: Date, reminderDays: number): { due: boolean; days: number | null } {
  if (lastBackup === null) return { due: true, days: null };
  const days = Math.floor((now.getTime() - new Date(lastBackup).getTime()) / 86400000);
  return { due: days >= reminderDays, days };
}
