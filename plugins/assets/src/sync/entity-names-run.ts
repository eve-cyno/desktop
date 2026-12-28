// Names of other parties (`entity_name`, job kind `names`): journal first and second parties, transaction clients, contract
// issuers, assignees and acceptors, through the public POST /universe/names.
//
// One `names` job per character (subject = the character). Its candidates are the party ids of the owner's own journal, txn and contract rows, minus
//   own characters (their names come from characters.list() and are never stored: a row that names one, stored before it became own, is deleted),
//   minus ids the owner already has an `entity_name` row for (an empty row too: only new ids are asked), minus 0 and NULL (no party). Every row
//   it writes is owned by the job's character, the one whose rows named the id, so a per-owner delete removes it with the rest of that character's data.
// Lookups: at most 1000 unique ids each (logic/names.ts toBatches), as the first character of characters.list() (the call is public: the character
//   is only the identity the host needs). A 400 or 404 bisects the batch down to single ids; a single id that still fails gets a row with
//   an empty name and category (the column is NOT NULL) and is never asked again. An id missing from a 200 answer is treated the same. Any other
//   status, or a rejection, fails the run with nothing of that batch written; the engine classifies the outcome.
// ESI error budget: a run takes at most NAMES_MAX_404 answers of 400 or 404 (the broker pauses the whole plugin at 30 errors in 60 s). At the cap
//   it makes no further lookup: the names found so far and the empty rows of the single ids already settled are written, every other id is left
//   without a row and stays a candidate. Such a run ends `ok` and is due again after NAMES_CAPPED_MS.
// Queued: queuesNames() wraps the journal, transactions and contracts runners; after such a run, if the owner has more candidates in that kind's own
//   party columns than before it (the run stored new party ids), the owner's names job is made due now. Otherwise the job runs daily.
// Pause, an engine stop or the owner leaving abort between lookups and before every write.
import { bisect, toBatches } from '../logic/names.js';
import { pageErrorAction } from '../logic/pages.js';
import { jitterMs } from '../logic/scheduler.js';
import type { Outcome } from '../logic/backoff.js';
import type { EsiCall } from './esi.js';
import { RunAborted, type RunContext, type RunResult, type Runner } from './runners.js';

/** The job's own period (a sweep for candidates no history run queued). */
export const NAMES_RETRY_MS = 24 * 3_600_000;
/** At most this many 400 or 404 answers per run (the ESI error budget, broker budget.go: 30 errors in 60 s pause the plugin). */
export const NAMES_MAX_404 = 10;
/** A run that hit NAMES_MAX_404 is due again after this, for the ids it left. */
export const NAMES_CAPPED_MS = 5 * 60_000;

/** The party columns of each history kind (?1 = the owner). */
const PARTIES = {
  journal: ['SELECT first_party_id AS id FROM journal WHERE owner_char_id = ?1', 'SELECT second_party_id FROM journal WHERE owner_char_id = ?1'],
  transactions: ['SELECT client_id AS id FROM txn WHERE owner_char_id = ?1'],
  contracts: [
    'SELECT issuer_id AS id FROM contract WHERE owner_char_id = ?1', 'SELECT issuer_corporation_id FROM contract WHERE owner_char_id = ?1', 'SELECT assignee_id FROM contract WHERE owner_char_id = ?1',
    'SELECT acceptor_id FROM contract WHERE owner_char_id = ?1',
  ],
} as const;
/** The corporation of the owner's link has an `entity_name` row of its own (category `corporation`), owned by the character whose public page named it. The NPC range is never asked (isNpcCorporation: the scope menu lists no NPC corporation). */
const CORPORATIONS = ['SELECT corporation_id AS id FROM corp_link WHERE owner_char_id = ?1 AND corporation_id NOT BETWEEN 1000000 AND 1999999'] as const;
type HistoryKind = keyof typeof PARTIES;
/** The party ids of `selects` that need a name: no `entity_name` row of the owner, empty or not (?1 = the owner). */
const candidatesOf = (selects: readonly string[]): string => `SELECT p.id AS id FROM (
  ${selects.join('\n  UNION ')}
) AS p WHERE p.id > 0 AND NOT EXISTS (SELECT 1 FROM entity_name AS n WHERE n.owner_char_id = ?1 AND n.entity_id = p.id)`;
/** The owner's party ids that need a name, over the three history kinds (?1 = the owner). */
export const ENTITY_CANDIDATES_SQL = candidatesOf([...PARTIES.journal, ...PARTIES.transactions, ...PARTIES.contracts, ...CORPORATIONS]);
/** The count of one kind's candidates (queuesNames): only that kind's own party columns, never the other kinds' history. */
const COUNT_SQL: Record<HistoryKind, string> = {
  journal: `SELECT count(*) AS n FROM (${candidatesOf(PARTIES.journal)})`,
  transactions: `SELECT count(*) AS n FROM (${candidatesOf(PARTIES.transactions)})`,
  contracts: `SELECT count(*) AS n FROM (${candidatesOf(PARTIES.contracts)})`,
};
const UPSERT_SQL = 'INSERT OR REPLACE INTO entity_name (owner_char_id, entity_id, category, name, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5)';

interface Named { name: string; category: string }

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The WHERE clause (and its params) of the owner's rows that name an own character; null when there are no characters. */
function ownRowsSql(owner: number, own: readonly number[]): { where: string; params: number[] } | null {
  if (own.length === 0) return null;
  return { where: `owner_char_id = ?1 AND entity_id IN (${own.map((_, i) => `?${i + 2}`).join(', ')})`, params: [owner, ...own] };
}

/** One lookup; a share refusal is waited out on the same request (logic/pages.ts pageErrorAction). Throws RunAborted when the run must stop. */
async function lookupPatiently(ctx: RunContext, asker: number, ids: number[]): Promise<EsiCall> {
  for (let attempt = 0; ; attempt++) {
    const r = await ctx.esi.lookup({ kind: 'universe_names', characterId: asker, ids });
    if (r.outcome.kind === 'ok') return r;
    const a = pageErrorAction(r.outcome, attempt);
    if (a.action === 'fail') return r;
    await new Promise<void>(resolve => { ctx.clock.setTimeout(() => resolve(), a.waitMs); });
    if (ctx.shouldAbort()) throw new RunAborted();
  }
}

/** What a batch settled: `found` names, ids that get an empty row (`unknown`), and whether the run's 400/404 budget ran out. */
interface Settled { found: Map<number, Named>; unknown: Set<number>; capped: boolean }

/**
 * Names of one batch, bisecting a 400 or 404 while `budget.left` allows: each 400 or 404 answer takes one. Once the budget is spent no
 * further lookup is made; the ids not settled by then are in neither set. Returns what was settled, or the outcome that fails the run.
 */
async function resolveBatch(ctx: RunContext, asker: number, ids: number[], budget: { left: number }): Promise<Settled | { failed: Outcome }> {
  const found = new Map<number, Named>();
  const unknown = new Set<number>();
  const go = async (batch: number[]): Promise<Outcome | null> => {
    if (budget.left <= 0) return null; // the cap: this part stays unasked
    if (ctx.shouldAbort()) throw new RunAborted();
    const r = await lookupPatiently(ctx, asker, batch);
    if (r.outcome.kind === 'ok') {
      const want = new Set(batch);
      if (Array.isArray(r.body)) {
        for (const e of r.body as unknown[]) {
          const x = e as { id?: unknown; name?: unknown; category?: unknown } | null;
          if (x && isId(x.id) && want.has(x.id) && typeof x.name === 'string' && x.name !== '' && typeof x.category === 'string') {
            found.set(x.id, { name: x.name, category: x.category });
          }
        }
      }
      for (const id of batch) if (!found.has(id)) unknown.add(id); // missing from a 200 answer: an empty row
      return null;
    }
    if (r.outcome.kind === 'http' && (r.outcome.status === 404 || r.outcome.status === 400)) {
      budget.left--;
      const halves = bisect(batch);
      if (!halves) { unknown.add(batch[0]!); return null; } // one id ESI cannot resolve: an empty row
      return (await go(halves[0])) ?? (await go(halves[1]));
    }
    return r.outcome;
  };
  const failed = await go(ids);
  return failed ? { failed } : { found, unknown, capped: budget.left <= 0 };
}

async function runEntityNames(ctx: RunContext): Promise<RunResult> {
  const asker = ctx.characters[0];
  if (asker === undefined) return { status: 'aborted' };
  const owner = ctx.job.ownerCharId;
  const own = ownRowsSql(owner, ctx.characters);
  if (own) {
    const stale = await ctx.store.all({ name: 'entity-names.own', sql: `SELECT entity_id FROM entity_name WHERE ${own.where}`, params: own.params });
    if (stale.rows.length > 0) {
      if (ctx.shouldAbort()) return { status: 'aborted' };
      await ctx.store.write('entity-names.own', [{ sql: `DELETE FROM entity_name WHERE ${own.where}`, params: own.params }]);
    }
  }
  const mine = new Set(ctx.characters);
  const res = await ctx.store.all({ name: 'entity-names.candidates', sql: ENTITY_CANDIDATES_SQL, params: [owner], keyset: ['id'] });
  const ids = res.rows.map(r => Number(r[0])).filter(id => isId(id) && !mine.has(id));
  const budget = { left: NAMES_MAX_404 };
  let capped = false;
  for (const batch of toBatches(ids)) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    await ctx.waitForCalls();
    const got = await resolveBatch(ctx, asker, batch, budget);
    if ('failed' in got) return { status: 'failed', outcome: got.failed };
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const at = ctx.clock.now();
    const rows = batch.filter(id => got.found.has(id) || got.unknown.has(id)).map(id => {
      const n = got.found.get(id);
      return { sql: UPSERT_SQL, params: [owner, id, n?.category ?? '', n?.name ?? '', at] };
    });
    if (rows.length > 0) await ctx.store.write('entity-names.upsert', rows);
    if (got.capped) { capped = true; break; } // the rest stay candidates for the next run
  }
  const end = ctx.clock.now();
  return { status: 'ok', fetchedAt: end, nextDueAt: end + (capped ? NAMES_CAPPED_MS : NAMES_RETRY_MS) + jitterMs(ctx.rand) };
}

export const entityNamesRunner: Runner = { kind: 'names', timerS: null, scope: 'character', subjectOf: o => o, run: runEntityNames };

async function countCandidates(ctx: RunContext, kind: HistoryKind): Promise<number> {
  const r = await ctx.store.all({ name: 'entity-names.count', sql: COUNT_SQL[kind], params: [ctx.job.ownerCharId] });
  return Number(r.rows[0]?.[0] ?? 0);
}

/**
 * The history runner `r` (journal, transactions, contracts), which also queues the owner's names job when its run stored new party ids: the owner
 * has more candidates in `r`'s own party columns after the run than before it (another kind's run in between does not move this count). A failed
 * count never fails or changes the history run.
 */
export function queuesNames(r: Runner): Runner {
  if (!(r.kind in PARTIES)) throw new Error(`queuesNames: ${r.kind} has no party columns`);
  const kind = r.kind as HistoryKind;
  return {
    ...r,
    async run(ctx) {
      const before = await countCandidates(ctx, kind).catch(() => null);
      const res = await r.run(ctx);
      if (res.status === 'aborted' || before === null || ctx.shouldAbort()) return res;
      try {
        if (await countCandidates(ctx, kind) > before) await ctx.queueDueNow('names', ctx.job.ownerCharId, ctx.job.ownerCharId);
      } catch { /* the history run stands; the names job runs at its own time */ }
      return res;
    },
  };
}
