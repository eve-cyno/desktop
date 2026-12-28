// Re-pricing a created project: the project's price basis changes and the
// plan's costs follow, the jobs do not. It writes revision n+1 with
//   - the basis (claims, carried, frozen), the takenFacts and the jobFloors copied from the head as written, so Track keeps every link,
//     every claim and every match floor;
//   - the head's input plus the new `priceBasis` (absent for hub sell), its decisions written out (explicitDecisions), its assist pins
//     rebased to the new revision's time;
//   - a fresh inputsHash.
// No fact is written, and no Track call is made: nothing is linked or unlinked. Two plans, the head's input on Track's price-free view (what
// Track tracks) and the new one on the new basis's prices, must name the same job ids; if they do not the jobs would change, which is a
// re-plan and not a re-price, so nothing is written.
// The new basis's prices come from `prices` (reprice-prices.ts: the price cache, my market's cells, the fee reads). A type my market could
// not price (still reading, failed) refuses by name (track/input.ts market_unavailable), never a hub number under a market label. A plan
// whose cost is not complete drops the card's cost (shown as unknown), never the old basis's sum as if current.
// A re-price at the same side never makes the total worse: with more order books out than the stored total misses it is refused and nothing
// is written (ESI off for a while would turn a fully read total into an estimate). A switch of the side stores its total with the mark.
// A re-price that comes out as the stored one (same price basis, same total, same missing counts) writes no revision either and says so: the
// store keeps three revisions, and one more of the same would push out one to go back to. With any of them changed it is written, so a book
// that never answers does not hold a project's total for good.
import { PLAN_INCOMPLETE } from '../plan/basis.js';
import { logRefusal, savedText } from '../plan/job-guard.js';
import type { Avail, UnavailableState } from '../assets/types.js';
import { canonicalJson, inputsHash } from '../plan/canonical.js';
import type { Digest } from '../plan/canonical.js';
import type { PlanClient } from '../plan/run.js';
import { basisOf } from '../prices/basis.js';
import type { StoredBasis } from '../prices/basis.js';
import { completeCost } from './total.js';
import { booksOutText, sameText } from './reprice-prices.js';
import type { RepricePrices } from './reprice-prices.js';
import type { MyMarket, ProjectEntry, Revision } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { StoreError } from '../store/store.js';
import { STORE_FULL_TEXT } from '../store/budget.js';
import { projectFloor, TrackRefusal } from '../track/input.js';
import type { TrackCtx, TrackLive } from '../track/input.js';
import { engineTooLarge, pricedPlans, rebasedInput, REPLAN_ENGINE_TOO_LARGE, REPLAN_NO_BASIS } from '../track/replan.js';
import { explicitDecisions } from './create.js';

export type RepriceResult = { ok: true; rev: Revision; /** What the new total leaves out, in Review's words; absent when nothing. */ notes?: string[] } | { ok: false; state: UnavailableState; message: string };

export const REPRICE_CHANGES_JOBS = 'Re-pricing would change the jobs of this project, so nothing was changed. Re-plan the project instead.';

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** What names a market; its stored name and character do not. */
const placeOf = (m: MyMarket | undefined): string | number | undefined => (m === undefined ? undefined : m.kind === 'hub' ? m.hub : m.kind === 'station' ? m.stationId : m.structureId);

/** The same prices as before: one side, one hub, and for my market one market. Home and hauling do not make another side. */
function sameSide(was: { readonly priceBasis?: unknown }, next: { readonly priceBasis?: unknown }): boolean {
  const a = basisOf(was), b = basisOf(next);
  return a.side === b.side && a.hub === b.hub && placeOf(a.market) === placeOf(b.market);
}

/**
 * The stored total is better than the new one: the new one misses more order books, or an item has no price at all while some are out. A
 * total unknown for another reason (who owns a formula was not asked) is not the books' doing.
 */
const worse = (stored: ProjectEntry['summary'] | undefined, after: unknown, booksOut: number): boolean =>
  stored?.costTotal !== undefined && booksOut > (completeCost(after) === null ? 0 : stored.costLacks?.books ?? 0);

/** The new total is the stored one: the same price basis as the head's, the same sum (or none on both sides) and the same missing counts. */
const unchanged = (stored: ProjectEntry['summary'] | undefined, head: { readonly priceBasis?: unknown }, next: { readonly priceBasis?: unknown }, cost: string | null, lacks: ProjectEntry['summary']['costLacks']): boolean =>
  stored?.costTotal === (cost ?? undefined) && stored?.costLacks?.books === lacks?.books && stored?.costLacks?.formulas === lacks?.formulas
  && canonicalJson([head.priceBasis ?? null]) === canonicalJson([next.priceBasis ?? null]);

const running = new WeakMap<Store, Set<string>>();

/** The re-price of one project to `basis` (`undefined` is hub sell); one at a time per Store and project. */
export async function reprice(
  store: Store, client: PlanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, basis: StoredBasis | undefined,
  ctx: TrackCtx = {}, digest?: Digest, prices?: RepricePrices,
): Promise<RepriceResult> {
  let busy = running.get(store);
  if (busy === undefined) { busy = new Set(); running.set(store, busy); }
  if (busy.has(project.id)) return { ok: false, state: 'failed', message: 'This project is being re-priced already.' };
  busy.add(project.id);
  try { return await run(store, client, project.id, live, basis, ctx, digest, prices); } finally { busy.delete(project.id); }
}

async function run(
  store: Store, client: PlanClient, id: string, live: Avail<TrackLive>, basis: StoredBasis | undefined, ctx: TrackCtx, digest?: Digest,
  prices?: RepricePrices,
): Promise<RepriceResult> {
  try {
    const entry = store.getProjectIndex().find((e) => e.id === id);
    if (entry === undefined) return { ok: false, state: 'failed', message: 'The project is no longer stored.' };
    const head = store.getRev(id, entry.headRev);
    if (head === null) return { ok: false, state: 'failed', message: 'The project\'s plan could not be read.' };
    if (head.basis === null) return { ok: false, state: 'failed', message: REPLAN_NO_BASIS };
    if (!live.ok) return { ok: false, state: live.state, message: live.message };
    const now = live.value.now;

    // The new input: the head's, its pins at the same moments, the price basis set or cleared.
    const next = rebasedInput(head.input as { assistPins?: unknown }, head.createdAt, now) as Record<string, unknown>;
    if (basis === undefined) delete next.priceBasis; else next.priceBasis = structuredClone(basis);

    const facts = store.getFacts(id);
    const tctx: TrackCtx = { ...ctx, ...projectFloor(entry) };
    // The head's plan on Track's view (no prices, as Track's runner plans it) fixes the head's choices and the jobs Track tracks; the new
    // input is planned with those choices pinned on the new basis's prices (pricedPlans; without a source, the live read's own).
    const { after, sameJobs, total: cost, lacks, booksOut, notes } = await pricedPlans(client, head, next, facts, live.value, tctx, prices, { newer: true });
    if (!sameJobs) return { ok: false, state: 'failed', message: REPRICE_CHANGES_JOBS };
    if (sameSide(head.input, next) && worse(store.getProjectIndex().find((e) => e.id === id)?.summary, after, booksOut)) return { ok: false, state: 'failed', message: booksOutText(booksOut) };
    if (typeof rec(after).engineVersion !== 'string' || typeof rec(after).sdeBuild !== 'string') throw new Error(PLAN_INCOMPLETE);
    if (unchanged(store.getProjectIndex().find((e) => e.id === id)?.summary, head.input, next, cost, lacks)) {
      return { ok: false, state: 'failed', message: [sameText(booksOut, cost !== null), ...notes].join(' \u00b7 ') };
    }

    next.decisions = explicitDecisions(after, next.decisions);
    const rev: Revision = {
      id, rev: head.rev + 1, baseRev: head.rev, createdAt: now, basis: structuredClone(head.basis),
      sdeBuild: rec(after).sdeBuild as string, engineVersion: rec(after).engineVersion as string,
      inputsHash: await inputsHash(next, head.basis, digest), input: next,
    };
    if (head.takenFacts !== undefined) rev.takenFacts = [...head.takenFacts];
    if (head.jobFloors !== undefined) rev.jobFloors = { ...head.jobFloors };
    if (head.assume !== undefined) rev.assume = structuredClone(head.assume);

    // The card keeps its progress and finish (the jobs did not move); only its cost follows the new prices.
    // A plan with an unpriced part has no known sum: the card's cost is dropped (shown as unknown), never the old basis's sum as if current.
    // What the old sum missed (costLacks) goes with it; the new sum brings its own.
    // The rest is the entry's as it is at the write: the reads take up to minutes, and the project may be paused, renamed or tracked meanwhile.
    await store.addRevision((at) => {
      const { costTotal: _old, costLacks: _oldLacks, ...kept } = at.summary;
      return { ...at, headRev: rev.rev, summary: { ...kept, ...(cost !== null ? { costTotal: cost } : {}), ...(lacks !== undefined ? { costLacks: lacks } : {}) } };
    }, rev);
    return { ok: true, rev: store.getRev(id, rev.rev) ?? rev, ...(notes.length > 0 ? { notes } : {}) };
  } catch (e) {
    if (e instanceof StoreError && e.code === 'store_full') return { ok: false, state: 'failed', message: STORE_FULL_TEXT };
    if (e instanceof TrackRefusal) return { ok: false, state: 'failed', message: e.message };
    if (engineTooLarge(e)) { logRefusal(e); return { ok: false, state: 'failed', message: REPLAN_ENGINE_TOO_LARGE }; }
    return { ok: false, state: 'failed', message: savedText(e, 'The project could not be re-priced.') };
  }
}
