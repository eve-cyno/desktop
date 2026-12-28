// Structure lookup runner. One call = one lookup; the engine paces calls with the window
// and refills the queue. Pure rules live in logic/structures.ts.
import type { EsiPort, SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import { SHARE_RETRY_MS } from '../logic/backoff.js';
import { isShareRefusal, structurePath } from './esi.js';
import {
  LookupWindow, WINDOW_MS, answerEffect, chooseAsker, forbidKey, type AnswerEffect, type RootHeld, type StructureAnswer, type StructureRow,
} from '../logic/structures.js';

const ROWS_SQL = 'SELECT owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at FROM structure';
const ROOTS_SQL = `SELECT root_id, root_type, COUNT(*) AS items FROM asset WHERE root_type IN ('item','other') GROUP BY root_id, root_type`;
// Both can pass one host page (10 000 rows): the keyset is the primary key of `structure`, and the GROUP BY of the roots.
const ROWS_KEYSET = ['owner_char_id', 'structure_id'];
const ROOTS_KEYSET = ['root_id', 'root_type'];

export async function loadStructureRows(store: Pick<Store, 'all'>): Promise<StructureRow[]> {
  const r = await store.all({ name: 'structures.rows', sql: ROWS_SQL, params: [], keyset: ROWS_KEYSET });
  return r.rows.map(x => ({
    ownerCharId: Number(x[0]), structureId: Number(x[1]), state: x[2] as StructureRow['state'], name: x[3] as string | null,
    systemId: x[4] === null ? null : Number(x[4]), typeId: x[5] === null ? null : Number(x[5]), fetchedAt: Number(x[6]), retryAt: Number(x[7]),
  }));
}

export async function loadRoots(store: Pick<Store, 'all'>): Promise<RootHeld[]> {
  const r = await store.all({ name: 'structures.roots', sql: ROOTS_SQL, params: [], keyset: ROOTS_KEYSET });
  return r.rows.map(x => ({ rootId: Number(x[0]), rootType: String(x[1]), items: Number(x[2]) }));
}

/**
 * Seeds the session's lookup window once, before its first lookup: every `structure` row is written at its lookup with fetched_at = the
 * lookup time, whatever the answer, so the rows fetched inside the last WINDOW_MS are the lookups the broker may still count (its window outlives a plugin
 * restart; WINDOW_MS is its ErrorWindow, pinned by structure-deny-pin.test.ts). Accepted undercount: a lookup that wrote no row (a lost token, or a
 * `not_permitted` "has not granted" answer: answerEffect writes no row for it; never a 403)
 * and the first of two lookups of one (character, structure) inside the window (its row was written over; a 403 row waits 6 h, so only after Try again).
 */
export async function seedLookupWindow(store: Pick<Store, 'all'>, session: { window: LookupWindow; seeded: Promise<void> | null }, now: number): Promise<void> {
  session.seeded ??= (async () => {
    const at = (await loadStructureRows(store)).map(r => r.fetchedAt).filter(t => Number.isFinite(t) && t > now - WINDOW_MS && t <= now).sort((a, b) => a - b);
    for (const t of at) session.window.record(t);
  })().catch((e: unknown) => { session.seeded = null; throw e; }); // a failed read seeds nothing: the next run tries again
  await session.seeded;
}

export function upsertRow(row: StructureRow): { sql: string; params: SqlValue[] } {
  return {
    sql: `INSERT OR REPLACE INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    params: [row.ownerCharId, row.structureId, row.state, row.name, row.systemId, row.typeId, row.fetchedAt, row.retryAt],
  };
}

export interface StructureLookupDeps {
  esi: Pick<EsiPort, 'get'>;
  store: Pick<Store, 'write'>;
  window: LookupWindow;
  /** (char, structure) keys that answered 403 this session; mutated. */
  forbiddenSession: Set<string>;
  charOrder: number[];
  scopeMissing: Set<number>;
  rows: StructureRow[];
  now: number;
}

export type LookupResult =
  | { asked: false; reason: 'no_asker' | 'window'; nextAt: number | null }
  | { asked: true; asker: number; effect: AnswerEffect };

/** Looks one structure up with the chosen asker. Returns the effect; `rows` (caller's copy) is updated in place. */
export async function lookupStructure(d: StructureLookupDeps, structureId: number, holderCharId: number): Promise<LookupResult> {
  const asker = chooseAsker({ structureId, holderCharId, charOrder: d.charOrder, rows: d.rows, scopeMissing: d.scopeMissing, forbiddenSession: d.forbiddenSession, now: d.now });
  if (asker === null) return { asked: false, reason: 'no_asker', nextAt: null };
  if (!d.window.canAsk(d.now)) return { asked: false, reason: 'window', nextAt: d.window.nextAt(d.now) };
  let answer: StructureAnswer;
  try {
    const r = await d.esi.get({ characterId: asker, path: structurePath(structureId) });
    answer = { kind: 'http', status: r.status, body: r.body };
  } catch (e) {
    // Decision 2: the broker's per-plugin share refused the call, so nothing was asked. No row (an `error` row would hold the place back 15 min), no window
    // slot, nothing counted. The runner reads `window` as "wait until nextAt" and stops: the job is due again in 1 s.
    if (isShareRefusal(e)) return { asked: false, reason: 'window', nextAt: d.now + SHARE_RETRY_MS };
    const err = e as { code?: unknown; message?: unknown };
    answer = { kind: 'reject', code: typeof err.code === 'string' ? err.code : 'internal', message: typeof err.message === 'string' ? err.message : undefined };
  }
  d.window.record(d.now);
  if (answer.kind === 'reject' && answer.code === 'unavailable' && /re-authorization needed/.test(answer.message ?? '')) {
    // A lost token is the character's state (its own jobs record `reauth`), not a fact about the structure: no row, and this character asks no more this run.
    d.scopeMissing.add(asker);
    return { asked: true, asker, effect: { row: null, scopeMissing: false, forbidInSession: false } };
  }
  const effect = answerEffect({ asker, structureId, answer, now: d.now });
  if (effect.scopeMissing) d.scopeMissing.add(asker);
  if (effect.forbidInSession) d.forbiddenSession.add(forbidKey(asker, structureId));
  if (effect.row) {
    await d.store.write('structures.upsert', [upsertRow(effect.row)]);
    const i = d.rows.findIndex(r => r.ownerCharId === asker && r.structureId === structureId);
    if (i >= 0) d.rows[i] = effect.row; else d.rows.push(effect.row);
  }
  return { asked: true, asker, effect };
}
