// The blueprint sync kinds: `blueprints` (a character's own list, `esi-characters.read_blueprints.v1`) and `corp_blueprints` (the list of the corporation
// its reader reads, `esi-corporations.read_blueprints.v1`, role Director: logic/corp.ts CORP_ROLES).
//
// Both read every page (page count from the answer, as the contracts run), upsert each page as it arrives (store/queries-blueprints.ts) and, once the whole list is read, delete the
// stored blueprints of that holder the list did not name: a failed or partial read never removes one. The timer is ESI's cache age, 3600 s (scheduler TIMER_S); calls go through the
// engine's gate and pacer like every other run. A character without the scope is refused locally (`scope_missing`, no request): the Blueprints tab then falls back to its asset rows.
// A corporation kind follows the reader rules of sync/corp-run.ts (readerRunner): roles first (`No role` without a call), a 403 is `no_role` and hands the corporation to the next
// Director, a reader that is not the reader any more drops its row; the reader's rows are the only ones kept (the stale delete also removes other owners' rows of the corporation).
import { TIMER_S } from '../logic/scheduler.js';
import { blueprintIdsQuery, blueprintStaleDeletes, blueprintUpserts, type BlueprintRec } from '../store/queries-blueprints.js';
import { concludeMarketPaged, getPatiently, malformed, rowsOf, writeAll } from './market-run.js';
import { readPages, readerRunner } from './corp-run.js';
import { RunAborted, type RunContext, type RunResult, type Runner } from './runners.js';

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** One ESI blueprint, or null when malformed (nothing of a bad answer is written). */
export function blueprintOf(r: Record<string, unknown>): BlueprintRec | null {
  if (!isInt(r.item_id) || !isInt(r.type_id) || !isInt(r.location_id) || typeof r.location_flag !== 'string' || !isInt(r.quantity)
    || !isInt(r.material_efficiency) || !isInt(r.time_efficiency) || !isInt(r.runs)) return null;
  return { itemId: r.item_id, typeId: r.type_id, locationId: r.location_id, locationFlag: r.location_flag, quantity: r.quantity, me: r.material_efficiency, te: r.time_efficiency, runs: r.runs };
}

/** The stored ids of the holder that the complete read did not list, deleted in one write (the other owners' rows of a corporation go with them). */
async function dropStale(ctx: RunContext, kind: 'char' | 'corp', holder: number, seen: ReadonlySet<number>): Promise<void> {
  if (ctx.shouldAbort()) throw new RunAborted();
  const owner = ctx.job.ownerCharId;
  const stored = (await ctx.store.all(blueprintIdsQuery(owner, kind, holder))).rows.map((r) => Number(r[0]));
  const stale = stored.filter((id) => !seen.has(id));
  const statements = stale.length > 0 ? blueprintStaleDeletes(owner, kind, holder, stale).statements : [];
  if (kind === 'corp') statements.push({ sql: "DELETE FROM blueprint WHERE holder_kind = 'corp' AND holder_id = ?1 AND owner_char_id <> ?2", params: [holder, owner] });
  if (statements.length > 0) await ctx.store.write('blueprint.stale', statements);
}

export const blueprintsRunner: Runner = {
  kind: 'blueprints', timerS: TIMER_S.blueprints ?? 3600, scope: 'character', subjectOf: (o) => o, optionalScope: true,
  async run(ctx) {
    const owner = ctx.job.ownerCharId;
    const path = `/characters/${owner}/blueprints`;
    const seen = new Set<number>();
    let gap = false;
    const p1 = await getPatiently(ctx, { characterId: owner, path, query: { page: 1 } });
    if (p1.outcome.kind !== 'ok') {
      // The scope is gone: the data leaves with the access (the rows of this character's own list; a corporation's rows are the corporation's), and the tab falls back to the asset rows.
      // tested directly: classify() draws ctx.rand on other failures and would shift the engine's random sequence
      if (p1.outcome.kind === 'reject' && p1.outcome.code === 'not_permitted' && /has not granted/.test(p1.outcome.message ?? '')) {
        await ctx.store.write('blueprint.scopeGone', [{ sql: "DELETE FROM blueprint WHERE owner_char_id = ?1 AND holder_kind = 'char'", params: [owner] }]);
      }
      return { status: 'failed', outcome: p1.outcome };
    }
    const rows1 = rowsOf(p1.body, blueprintOf);
    if (!rows1) return { status: 'failed', outcome: malformed('blueprints page') };
    const n = Math.max(1, p1.meta?.pages ?? 1);
    ctx.events.emit({ type: 'page', job: ctx.job, k: 1, n }); // `blueprints page 1 of 3` in the status line
    await writeAll(ctx, [blueprintUpserts(owner, 'char', owner, rows1)]);
    rows1.forEach((r) => seen.add(r.itemId));
    for (let k = 2; k <= n; k++) {
      if (ctx.shouldAbort()) return { status: 'aborted' };
      const r = await getPatiently(ctx, { characterId: owner, path, query: { page: k } });
      // (a 404 past page 1 ends `ok` with `pages: n` though fewer pages were read; the stale delete is skipped, so a list that 404s every run never prunes until a complete read)
      if (r.outcome.kind === 'http' && r.outcome.status === 404) { gap = true; break; } // the list lost a page since page 1 named the count: the read is partial
      // a failure after page 1 keeps the pages read and is persisted as `incomplete` (`page <k> of <n>`); the next run reads every page
      if (r.outcome.kind !== 'ok') return concludeMarketPaged(ctx, 'blueprints', k, n, { outcome: r.outcome });
      const rows = rowsOf(r.body, blueprintOf);
      if (!rows) return concludeMarketPaged(ctx, 'blueprints', k, n, { outcome: malformed('blueprints page') });
      try {
        await writeAll(ctx, [blueprintUpserts(owner, 'char', owner, rows)]);
      } catch (e) {
        if (e instanceof RunAborted) throw e;
        return concludeMarketPaged(ctx, 'blueprints', k, n, { store: e });
      }
      ctx.events.emit({ type: 'page', job: ctx.job, k, n });
      rows.forEach((x) => seen.add(x.itemId));
    }
    if (!gap) await dropStale(ctx, 'char', owner, seen); // a partial read (a page lost to a 404) never deletes: the rows of the pages not read stay until a complete read
    return { status: 'ok', fetchedAt: p1.outcome.fetchedAt, expiresAt: p1.meta?.expiresAt ?? null, pages: n };
  },
};

export const corpBlueprintsRunner: Runner = readerRunner('corp_blueprints', 'blueprints', TIMER_S.corp_blueprints, async (ctx, corp) => {
  const owner = ctx.job.ownerCharId;
  const seen = new Set<number>();
  let gap = false;
  const got = await readPages(ctx, `/corporations/${corp}/blueprints`, {}, async (body) => {
    const page = rowsOf(body, blueprintOf);
    if (!page) return false;
    await writeAll(ctx, [blueprintUpserts(owner, 'corp', corp, page)]);
    page.forEach((r) => seen.add(r.itemId));
    return true;
  }, () => { gap = true; });
  if ('status' in got) return got as RunResult;
  if (!gap) await dropStale(ctx, 'corp', corp, seen);
  return { status: 'ok', ...got };
});

/** The registry lines of the blueprint kinds (sync/runners.ts builtinRunners). */
export function blueprintRunners(): Runner[] { return [blueprintsRunner, corpBlueprintsRunner]; }
