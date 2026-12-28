// Price book runner: GET /markets/prices, all-or-nothing parse, staged in 'prices.stage' writes, then one 'prices.replace' swap write.
// next_due_at comes from the caller (timer / backoff ladder live in logic/scheduler and logic/backoff).
import type { EsiPort, SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import { parseBook } from '../logic/prices.js';
import { PRICES_PATH, isShareRefusal } from './esi.js';
import { takeValuePointsForAll } from './valuepoint.js';

export const PRICE_CHUNK = 500;
/** A stage write stays under this many measured bytes: well under the store's write cap (WRITE_MAX_BYTES), which the store checks again. */
export const STAGE_BATCH_BYTES = 1_000_000;

export interface PricesRunDeps {
  esi: Pick<EsiPort, 'get'>;
  store: Pick<Store, 'all' | 'write'>;
  /** The first `characters.list()` id. */
  characterId: number;
  now: number;
  /** `fails` before this run. */
  fails: number;
  nextDueOk: (expiresAt: number | null) => number;
  nextDueFail: (fails: number) => number;
  /** Asked before a failure is recorded: true leaves price_book alone (the caller tries another character and records the last try only). */
  skipFail?: () => boolean;
}

export type PricesOutcome = { kind: 'replaced'; entries: number } | { kind: 'unchanged' } | { kind: 'failed'; errorCode: string };

export async function runPrices(d: PricesRunDeps): Promise<PricesOutcome> {
  let res;
  try {
    res = await d.esi.get({ characterId: d.characterId, path: PRICES_PATH });
  } catch (e) {
    // Decision 2: a share refusal asked nothing; it is not a failure of the book. The error goes to the engine, which waits 1 s and runs the job again.
    if (isShareRefusal(e)) throw e;
    const code = (e as { code?: unknown }).code;
    return fail(d, typeof code === 'string' ? code : 'internal');
  }
  if (res.status === 304 || (res.status === 200 && res.fromCache)) {
    // "Unchanged" only for the book that is stored: its ETag is written in the same transaction as the rows, so a failed replace leaves it empty or old.
    // Otherwise a cached 200 still carries the whole book and goes the replace way below; a 304 has no body to replace with, so it is a failure to retry.
    const b = await d.store.all({ name: 'prices.stored', sql: 'SELECT etag FROM price_book WHERE id = 1', params: [] });
    const stored = b.rows[0]?.[0];
    if (typeof stored === 'string' && stored === res.etag) {
      await d.store.write('prices.touch', [{
        sql: 'UPDATE price_book SET fetched_at = ?1, next_due_at = ?2, last_try_at = ?1, fails = 0, error_code = NULL WHERE id = 1',
        params: [d.now, d.nextDueOk(res.expiresAt)],
      }]);
      return { kind: 'unchanged' };
    }
    if (res.status === 304) return fail(d, 'http_304');
  }
  if (res.status !== 200) return fail(d, `http_${res.status}`);
  const book = parseBook(res.body);
  if (!book.ok) return fail(d, 'bad_book');
  // Stage the book across several writes, each measured under the store's cap (never assumed from the entry count), then swap it in with one small
  // write: `price` and the book row still change all-or-nothing. The first stage write clears what an earlier failed run left.
  let batch: { sql: string; params: SqlValue[] }[] = [{ sql: 'DELETE FROM price_stage', params: [] }];
  let bytes = batch[0]!.sql.length;
  for (let i = 0; i < book.entries.length; i += PRICE_CHUNK) {
    const chunk = book.entries.slice(i, i + PRICE_CHUNK);
    const st = {
      sql: `INSERT INTO price_stage (type_id, average, adjusted) VALUES ${chunk.map((_, k) => `(?${k * 3 + 1}, ?${k * 3 + 2}, ?${k * 3 + 3})`).join(', ')}`,
      params: chunk.flatMap(e => [e.typeId, e.average, e.adjusted] as SqlValue[]),
    };
    const size = st.sql.length + JSON.stringify(st.params).length;
    if (batch.length > 0 && bytes + size > STAGE_BATCH_BYTES) {
      await d.store.write('prices.stage', batch);
      batch = [];
      bytes = 0;
    }
    batch.push(st);
    bytes += size;
  }
  if (batch.length > 0) await d.store.write('prices.stage', batch);
  const statements: { sql: string; params: SqlValue[] }[] = [
    { sql: 'DELETE FROM price', params: [] },
    { sql: 'INSERT INTO price (type_id, average, adjusted) SELECT type_id, average, adjusted FROM price_stage', params: [] },
    {
      sql: `UPDATE price_book SET fetched_at = ?1, data_as_of = ?2, etag = ?3, entries = ?4, next_due_at = ?5, last_try_at = ?1, fails = 0, error_code = NULL WHERE id = 1`,
      params: [d.now, res.lastModified, res.etag, book.entries.length, d.nextDueOk(res.expiresAt)],
    },
    { sql: 'DELETE FROM price_stage', params: [] },
  ];
  // The first book: every holder that already has a snapshot gets its first point now. A failed read takes no points: never a wrong first.
  let first = false;
  try {
    const prior = await d.store.all({ name: 'prices.prior', sql: 'SELECT fetched_at FROM price_book WHERE id = 1', params: [] });
    first = (prior.rows[0]?.[0] ?? null) === null;
  } catch { /* the book is replaced all the same */ }
  await d.store.write('prices.replace', statements);
  if (first) await takeValuePointsForAll(d.store, d.now);
  return { kind: 'replaced', entries: book.entries.length };
}

async function fail(d: PricesRunDeps, errorCode: string): Promise<PricesOutcome> {
  if (d.skipFail?.()) return { kind: 'failed', errorCode };
  await d.store.write('prices.fail', [{
    sql: 'UPDATE price_book SET error_code = ?1, fails = fails + 1, last_try_at = ?2, next_due_at = ?3 WHERE id = 1',
    params: [errorCode, d.now, d.nextDueFail(d.fails + 1)],
  }]);
  return { kind: 'failed', errorCode };
}
