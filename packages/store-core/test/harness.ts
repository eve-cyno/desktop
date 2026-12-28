// Test harness shared by guard.test.ts, engine.test.ts and parity.test.ts. A Target is one store behind the DbNamespace calls, as the fake
// (system Node) or the engine (a real file) provides it; both report errors as an API code plus a message.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createFakeDb } from '../src/fake.js';
import { StoreError, openEngine, reasonCode } from '../src/engine.js';
import type { Engine } from '../src/engine.js';
import type { DbErrorCode, DbNamespace, DbOwned } from '../src/types.js';

export type Kind = 'migrate' | 'query' | 'write' | 'usage';
export type Out = { ok: true; result: any } | { ok: false; code: DbErrorCode; message: string };

export interface Target {
  readonly name: 'fake' | 'engine';
  readonly dir: string | null;
  call(kind: Kind, p?: unknown): Promise<Out>;
  close(): Promise<void>;
}

const outOf = async (run: () => Promise<unknown>, map: (e: unknown) => { code: DbErrorCode; message: string }): Promise<Out> => {
  try { return { ok: true, result: await run() }; } catch (e) { return { ok: false, ...map(e) }; }
};
const dispatch = (ns: DbNamespace, kind: Kind, p: unknown): Promise<unknown> =>
  kind === 'usage' ? ns.usage() : (ns[kind] as (x: unknown) => Promise<unknown>)(p);

export const MiB = 1024 * 1024;

export function makeFake(quotaMB = 8): Target {
  const db = createFakeDb({ quotaMB });
  return {
    name: 'fake', dir: null, close: async () => undefined,
    call: (kind, p) => outOf(() => dispatch(db, kind, p), e => ({ code: (e as { code: DbErrorCode }).code, message: String((e as { message?: string }).message ?? '') })),
  };
}

export interface EngineTarget extends Target {
  readonly file: string;
  /** The cause codes the engine reported through onQuarantine, in order. */
  readonly causes: string[];
  /** The engine behind the calls (for the host operations: ownerDelete, ownerKeep, checkpoint). */
  engine(): Engine;
  /** Closes the engine and opens a new one on the same file (a process restart). */
  reopen(o?: { firstInSession?: boolean; quotaMB?: number; quarantinedAt?: number | null }): Promise<void>;
}
export function makeEngine(o: { quotaMB?: number; dir?: string; firstInSession?: boolean } = {}): EngineTarget {
  const dir = o.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-'));
  const file = path.join(dir, 'main.sqlite');
  let quotaMB = o.quotaMB ?? 8;
  const open = (first: boolean, quarantinedAt?: number | null) => openEngine({ DatabaseSync, file, pluginId: 'dev.evecyno.test', quotaPages: quotaMB * 256, firstInSession: first, onQuarantine: (_at, cause) => { causes.push(cause); }, ...(quarantinedAt !== undefined ? { quarantinedAt } : {}) });
  const causes: string[] = [];
  let eng = open(o.firstInSession ?? true);
  const map = (e: unknown) => {
    if (e instanceof StoreError) return { code: reasonCode(e.reason), message: e.detail ?? e.reason };
    throw e;   // anything but a StoreError is a bug in the engine, not an API error
  };
  return {
    name: 'engine', dir, file, causes,
    call: (kind, p) => outOf(() => dispatch(eng, kind, p), map),
    engine: () => eng,
    async reopen(r = {}) { eng.close(); if (r.quotaMB) quotaMB = r.quotaMB; eng = open(r.firstInSession ?? false, r.quarantinedAt); },
    async close() { try { eng.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); } },
  };
}

/** The schema every row starts from (schema v1 of the assets spec in miniature): two owned tables, a local table, a view, an FTS5 table. */
export const BASE_STATEMENTS: string[] = [
  'CREATE TABLE asset (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, item_id INTEGER NOT NULL, type_id INTEGER NOT NULL, qty INTEGER NOT NULL, note BLOB, PRIMARY KEY (owner_char_id, holder_id, item_id)) STRICT',
  'CREATE TABLE fit (id INTEGER PRIMARY KEY, owner INTEGER, name TEXT, data BLOB) STRICT',
  'CREATE INDEX fit_owner ON fit(owner)',
  'CREATE TABLE local_t (id INTEGER PRIMARY KEY, v TEXT)',
  'CREATE VIEW v_asset AS SELECT item_id, qty FROM asset',
  'CREATE VIRTUAL TABLE doc USING fts5(body)',
  'CREATE TABLE seq_t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)',   // makes sqlite_sequence exist (G10)
];
export const BASE_OWNED: DbOwned[] = [{ table: 'asset', column: 'owner_char_id' }, { table: 'fit', column: 'owner' }];

export async function seedBase(t: { call(kind: Kind, p?: unknown): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> }): Promise<void> {
  const r = await t.call('migrate', { version: 1, statements: BASE_STATEMENTS, owned: BASE_OWNED });
  if (!r.ok) throw new Error(`seed failed: ${r.code} ${r.message}`);
}
