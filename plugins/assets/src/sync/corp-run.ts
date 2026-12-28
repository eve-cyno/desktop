// The corporation sync kinds: `char_public`, `roles`, `corp_divisions`, `corp_wallets`, `corp_orders`, `corp_jobs`,
// `corp_assets` (the paged snapshot of sync/assets-run.ts) and `corp_asset_names`.
//
// Who reads. `char_public` and `roles` are each character's own jobs (subject = the character); they exist only while the plugin holds the corporation scopes
// (EngineDeps.corporations). `roles` answers whether the character is enabled: a token without the scopes is refused locally (`scope_missing`, no ESI
// request, no guard failure). After either of them the reader of each corporation is chosen (logic/corp.ts chooseReader) and the reader gets one job per corporation
// kind, `subject_id` = the corporation (queries-corp readerWrite). A corporation job of a character that is not the reader deletes its own row and ends.
// Roles first. A kind the reader's roles do not allow is `no_role` with no ESI call. A 403 of a kind the roles allowed is `no_role` too (the engine records it:
// classify, 6 h) and the next standby that holds the role becomes the reader (`failover`); a standby that was refused the kind itself is not asked again within the window.
// Rows. The reader owns every corporation row; a run replaces the corporation's rows of every other owner: the asset swap does it in its
// transaction, the orders, jobs, wallets and divisions writes beside their own rows.
import type { Outcome } from '../logic/backoff.js';
import { classify } from '../logic/backoff.js';
import { chooseReader, corporationsOf, failover, mayRead, type CorpKind, type CorpMember } from '../logic/corp.js';
import type { JobState } from '../logic/backoff.js';
import { TIMER_S, type JobKind } from '../logic/scheduler.js';
import {
  CORP_JOB_KINDS, corpOthersDelete, corpOwnerDeletes, divisionsReplace, linkFromRow, linkWrite, linksQuery, orphanHoldersQuery, readerWrite, refusedQuery, rolesStatesQuery, rolesWrite, walletsReplace,
  type DivisionRec, type LinkRow, type WalletRec,
} from '../store/queries-corp.js';
import { queueStationBooks } from './stationbook-queue.js';
import { jobUpserts, ordersReplace, type OrderRec } from '../store/queries-market.js';
import type { Store } from '../store/store.js';
import type { Clock } from '../ports.js';
import { CORP_CALL } from './esi.js';
import type { EventBus } from './events.js';
import { runCorpAssets } from './assets-run.js';
import { getPatiently, jobOf, malformed, orderOf, rowsOf, writeAll } from './market-run.js';
import { runNames } from './names-run.js';
import { RunAborted, type RunContext, type RunResult, type Runner } from './runners.js';

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const HOUR = 3_600_000;

/** The outcome a corporation kind records when the roles say no: the same `no_role` a 403 gives, with no request behind it. */
const NO_ROLE: Outcome = { kind: 'http', status: 403, corp: true };

// ---- members and reconcile

const toMember = (l: LinkRow, state?: JobState): CorpMember => ({
  charId: l.ownerCharId, corporationId: l.corporationId, roles: l.roles, rolesState: state ?? (l.rolesState as JobState), isReader: l.isReader,
});

async function loadLinks(store: Pick<Store, 'all'>): Promise<LinkRow[]> {
  return (await store.all(linksQuery())).rows.map(linkFromRow);
}

export interface ReconcileDeps { store: Pick<Store, 'all' | 'write'>; clock: Clock; events: EventBus; characters: readonly number[]; job: RunContext['job'] }

/**
 * Chooses the reader of every corporation the listed characters are linked to and gives it its jobs (6.11). `override`: the state of a `roles` job the engine has not
 * recorded yet (the run in progress). A corporation with no enabled character is left as it is. The reader-change event (the status line's "lost the role") is the failover's alone: a replacement here has other causes (a missing scope, a lost token).
 */
export async function reconcileCorporations(d: ReconcileDeps, override: ReadonlyMap<number, JobState> = new Map()): Promise<void> {
  await dropOrphans(d.store);
  const present = new Set(d.characters);
  const links = (await loadLinks(d.store)).filter((l) => present.has(l.ownerCharId));
  const members = links.map((l) => toMember(l, override.get(l.ownerCharId)));
  // The first reader is chosen once every listed character has answered `roles` (or failed to): "the first enabled character in list order" must not be
  // whichever answered first. A reader that is already stored stays without waiting. The state is read from `sync_state` itself: a character whose public
  // page keeps failing never gets a link, and its failed `roles` job still counts as an answer.
  const rolesStates = new Map((await d.store.all(rolesStatesQuery())).rows.map((r) => [Number(r[0]), String(r[1])]));
  const unresolved = d.characters.some((id) => (override.get(id) ?? rolesStates.get(id) ?? 'never') === 'never');
  const refused = new Map<number, Set<number>>();
  for (const r of (await d.store.all(refusedQuery(null, d.clock.now()))).rows) {
    const set = refused.get(Number(r[0])) ?? new Set<number>();
    set.add(Number(r[1]));
    refused.set(Number(r[0]), set);
  }
  for (const corp of corporationsOf(members, d.characters)) {
    const mine = members.filter((m) => m.corporationId === corp);
    const before = mine.find((m) => m.isReader)?.charId ?? null;
    if (before === null && unresolved) continue;
    const reader = chooseReader(mine, d.characters, refused.get(corp));
    if (reader === null) continue;
    // Conditional on the reader read above: a failover that handed the corporation over meanwhile is not overwritten.
    const b = readerWrite(corp, reader, d.clock.now(), undefined, before);
    await d.store.write(b.name, b.statements);
  }
}

/**
 * A corporation holder of a character whose link no longer names the corporation (it left, or the link was replaced): the character's rows of it go, in every
 * holder table, with its corporation jobs (6.11: corporation rows are owned by the reader and stay only while it is a member).
 */
async function dropOrphans(store: Pick<Store, 'all' | 'write'>): Promise<void> {
  for (const r of (await store.all(orphanHoldersQuery())).rows) await store.write('corp.orphan', corpOwnerDeletes(Number(r[0]), Number(r[1])));
}

/** A failed reconcile never fails the run that asked for it: the next `roles` run does it again. */
async function reconcileSafe(ctx: RunContext, override?: ReadonlyMap<number, JobState>): Promise<void> {
  try {
    await reconcileCorporations({ store: ctx.store, clock: ctx.clock, events: ctx.events, characters: ctx.characters, job: ctx.job }, override);
  } catch (e) {
    if (e instanceof RunAborted) throw e;
  }
}

// ---- char_public

const fail = (outcome: Outcome): RunResult => ({ status: 'failed', outcome });

/** Reads the character's public page and stores its corporation. Returns the failure, or null once the link is stored. */
async function readLink(ctx: RunContext): Promise<{ failed: RunResult } | { fetchedAt: number; expiresAt: number | null }> {
  const owner = ctx.job.ownerCharId;
  const r = await getPatiently(ctx, { characterId: owner, path: `/characters/${owner}` });
  if (r.outcome.kind !== 'ok') return { failed: fail(r.outcome) };
  const id = (r.body as { corporation_id?: unknown } | null)?.corporation_id;
  if (!isInt(id) || id <= 0) return { failed: fail(malformed('character')) };
  if (ctx.shouldAbort()) throw new RunAborted();
  const b = linkWrite(owner, id);
  await ctx.store.write(b.name, b.statements);
  try { await ctx.queueDueNow('names', owner, owner); } catch { /* the names job runs at its own time */ }
  return { fetchedAt: r.outcome.fetchedAt, expiresAt: r.meta?.expiresAt ?? null };
}

export const charPublicRunner: Runner = {
  kind: 'char_public', timerS: TIMER_S.char_public, scope: 'character', corp: { lazy: false, always: true }, subjectOf: (o) => o,
  async run(ctx) {
    const got = await readLink(ctx);
    if ('failed' in got) return got.failed;
    // with the grant off the link is stored and nothing is created from it; a corporation the character left still goes (a local delete, no ESI call)
    if (ctx.corporationsOn !== false) await reconcileSafe(ctx);
    else await dropOrphans(ctx.store).catch((e: unknown) => { if (e instanceof RunAborted) throw e; });
    return { status: 'ok', fetchedAt: got.fetchedAt, expiresAt: got.expiresAt };
  },
};

// ---- roles

const rolesOf = (body: unknown): string[] | null => {
  const roles = (body as { roles?: unknown } | null)?.roles;
  return Array.isArray(roles) && roles.every((x) => typeof x === 'string') ? (roles as string[]) : null;
};

export const rolesRunner: Runner = {
  kind: 'roles', timerS: TIMER_S.roles, scope: 'character', corp: { lazy: false }, subjectOf: (o) => o,
  async run(ctx) {
    const owner = ctx.job.ownerCharId;
    // The roles belong to the link: a character with no link yet reads its public page first (the `char_public` job may not have run).
    if (!(await loadLinks(ctx.store)).some((l) => l.ownerCharId === owner)) {
      const got = await readLink(ctx);
      if ('failed' in got) return got.failed;
    }
    const r = await getPatiently(ctx, { characterId: owner, path: `/characters/${owner}/roles` });
    if (r.outcome.kind !== 'ok') {
      // A token without the scopes (or a dead one) is no longer enabled: the reader is chosen again without it.
      const st = classify(r.outcome, { kind: 'roles', timerS: TIMER_S.roles ?? 3600 }, 0, { now: ctx.clock.now(), rand: ctx.rand }).state;
      if (st === 'scope_missing' || st === 'reauth') await reconcileSafe(ctx, new Map([[owner, st]]));
      return fail(r.outcome);
    }
    const roles = rolesOf(r.body);
    if (roles === null) return fail(malformed('roles'));
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const before = (await loadLinks(ctx.store)).find((l) => l.ownerCharId === owner)?.roles ?? null;
    const b = rolesWrite(owner, roles, r.outcome.fetchedAt);
    await ctx.store.write(b.name, b.statements);
    if (before === null || before.join('\n') !== roles.join('\n')) {
      // Changed roles can lift a `no_role`: its kinds are asked again now instead of at the 6 h mark.
      await ctx.store.write('corp.roles.wake', [{
        sql: `UPDATE sync_state SET next_due_at = MIN(next_due_at, ?2) WHERE owner_char_id = ?1 AND state = 'no_role' AND kind IN (${CORP_JOB_KINDS.map((k) => `'${k}'`).join(', ')})`,
        params: [owner, ctx.clock.now()],
      }]);
    }
    await reconcileSafe(ctx, new Map([[owner, 'ok']]));
    return { status: 'ok', fetchedAt: r.outcome.fetchedAt, expiresAt: r.meta?.expiresAt ?? null };
  },
};

// ---- the reader's jobs

/** The corporation of this job, its link rows, and whether the job's owner is the reader. */
async function readerView(ctx: RunContext): Promise<{ members: CorpMember[]; isReader: boolean }> {
  const corp = ctx.job.subjectId;
  const rows = (await loadLinks(ctx.store)).filter((l) => l.corporationId === corp);
  return { members: rows.map((l) => toMember(l)), isReader: rows.some((l) => l.ownerCharId === ctx.job.ownerCharId && l.isReader) };
}

/**
 * The characters whose read of this corporation answered 403 (any kind) and whose `no_role` row is still within its window: not made reader again. A refusal of one
 * kind counts for all: with a single reader per corporation, handing it back and forth between two characters who are each refused something would never settle.
 */
async function refusedFor(ctx: RunContext): Promise<Set<number>> {
  const r = await ctx.store.all(refusedQuery(ctx.job.subjectId, ctx.clock.now()));
  return new Set(r.rows.map((x) => Number(x[1])));
}

/** A 403 of a kind the roles allowed (6.11 Failover): the next standby that holds the role becomes the reader. */
async function failoverAfter403(ctx: RunContext, what: CorpKind): Promise<void> {
  const corp = ctx.job.subjectId;
  const owner = ctx.job.ownerCharId;
  const { members, isReader } = await readerView(ctx);
  if (!isReader) return; // another run of this reader already handed the corporation over
  const refused = await refusedFor(ctx);
  refused.add(owner);
  const next = failover(members, ctx.characters, owner, what, refused);
  if (next === null) return;
  // The refused job keeps its row: the engine records its `no_role` after this run, and that row is the 6 h memory.
  const b = readerWrite(corp, next, ctx.clock.now(), { owner, kind: ctx.job.kind }, owner);
  await ctx.store.write(b.name, b.statements);
  ctx.events.emit({ type: 'reader-change', job: { ownerCharId: next, kind: ctx.job.kind, subjectId: corp }, from: owner, to: next });
}

/** Wraps the body of a corporation kind with the reader check, the roles-first rule and the failover. */
export function readerRunner(kind: JobKind, what: CorpKind, timerS: number | null, body: (ctx: RunContext, corp: number) => Promise<RunResult>): Runner {
  return {
    kind, timerS, scope: 'character', corp: { lazy: true }, subjectOf: () => 0,
    async run(ctx) {
      const corp = ctx.job.subjectId;
      const { members, isReader } = await readerView(ctx);
      if (!isReader) {
        // Not the reader (any more): its row goes. A `no_role` row of a former reader is kept only until it runs once more, which is here.
        await ctx.store.write('corp.drop', [{
          sql: 'DELETE FROM sync_state WHERE owner_char_id = ?1 AND kind = ?2 AND subject_id = ?3', params: [ctx.job.ownerCharId, kind, corp],
        }]);
        return { status: 'aborted' };
      }
      if (!mayRead(members, ctx.job.ownerCharId, what)) return { status: 'failed', outcome: NO_ROLE, note: 'roles' };
      const res = await body(ctx, corp);
      if (res.status === 'failed' && res.outcome.kind === 'http' && res.outcome.status === 403) await failoverAfter403(ctx, what);
      return res;
    },
  };
}

const okAt = (r: { outcome: Outcome; meta: { expiresAt: number | null } | null }): { fetchedAt: number; expiresAt: number | null } =>
  ({ fetchedAt: r.outcome.kind === 'ok' ? r.outcome.fetchedAt : 0, expiresAt: r.meta?.expiresAt ?? null });

function divisionsOf(body: unknown): DivisionRec[] | null {
  const b = body as { hangar?: unknown; wallet?: unknown } | null;
  if (!b || !Array.isArray(b.hangar) || !Array.isArray(b.wallet)) return null;
  const out: DivisionRec[] = [];
  for (const [kind, list] of [['hangar', b.hangar], ['wallet', b.wallet]] as const) {
    for (const x of list as unknown[]) {
      const r = x as { division?: unknown; name?: unknown } | null;
      if (!r || !isInt(r.division) || r.division < 1 || r.division > 7 || (r.name !== undefined && typeof r.name !== 'string')) return null;
      const name = typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : null;
      out.push({ kind, division: r.division, name });
    }
  }
  return out;
}

const divisionsRunner = readerRunner('corp_divisions', 'divisions', TIMER_S.corp_divisions, async (ctx, corp) => {
  const owner = ctx.job.ownerCharId;
  const r = await getPatiently(ctx, { characterId: owner, path: `/corporations/${corp}/divisions` }, CORP_CALL);
  if (r.outcome.kind !== 'ok') return fail(r.outcome);
  const rows = divisionsOf(r.body);
  if (!rows) return fail(malformed('divisions'));
  const b = divisionsReplace(owner, corp, rows);
  await writeAll(ctx, [b]);
  return { status: 'ok', ...okAt(r) };
});

function walletsOf(body: unknown): WalletRec[] | null {
  if (!Array.isArray(body)) return null;
  const out: WalletRec[] = [];
  for (const x of body) {
    const r = x as { division?: unknown; balance?: unknown } | null;
    if (!r || !isInt(r.division) || r.division < 1 || r.division > 7 || typeof r.balance !== 'number' || !Number.isFinite(r.balance)) return null;
    out.push({ division: r.division, balance: r.balance });
  }
  return out;
}

const walletsRunner = readerRunner('corp_wallets', 'wallets', TIMER_S.corp_wallets, async (ctx, corp) => {
  const owner = ctx.job.ownerCharId;
  const r = await getPatiently(ctx, { characterId: owner, path: `/corporations/${corp}/wallets` }, CORP_CALL);
  if (r.outcome.kind !== 'ok') return fail(r.outcome);
  const rows = walletsOf(r.body);
  if (!rows) return fail(malformed('wallets'));
  const asOf = r.meta?.lastModified ?? r.outcome.fetchedAt;
  await writeAll(ctx, [walletsReplace(owner, corp, rows, asOf)]);
  return { status: 'ok', ...okAt(r) };
});

/** Every page of a paged corporation route, in page order: the rows of each page, or the failure. A 404 past page 1 ends the list there (`onGap` is called: the read is partial). */
export async function readPages(ctx: RunContext, path: string, query: Record<string, string | number | boolean>, onPage: (body: unknown, k: number) => Promise<boolean>, onGap?: () => void): Promise<RunResult | { fetchedAt: number; expiresAt: number | null }> {
  const owner = ctx.job.ownerCharId;
  const p1 = await getPatiently(ctx, { characterId: owner, path, query: { ...query, page: 1 } }, CORP_CALL);
  if (p1.outcome.kind !== 'ok') return fail(p1.outcome);
  if (!(await onPage(p1.body, 1))) return fail(malformed('page'));
  const n = Math.max(1, p1.meta?.pages ?? 1);
  for (let k = 2; k <= n; k++) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const r = await getPatiently(ctx, { characterId: owner, path, query: { ...query, page: k } }, CORP_CALL);
    if (r.outcome.kind === 'http' && r.outcome.status === 404) { onGap?.(); break; } // the list lost a page since page 1 named the count
    if (r.outcome.kind !== 'ok') return fail(r.outcome);
    if (!(await onPage(r.body, k))) return fail(malformed('page'));
  }
  return okAt(p1);
}

const ordersRunner = readerRunner('corp_orders', 'orders', TIMER_S.corp_orders, async (ctx, corp) => {
  const owner = ctx.job.ownerCharId;
  const rows: OrderRec[] = [];
  const got = await readPages(ctx, `/corporations/${corp}/orders`, {}, async (body) => {
    const page = rowsOf(body, corpOrderOf);
    if (!page) return false;
    rows.push(...page);
    return true;
  });
  if ('status' in got) return got;
  if (ctx.shouldAbort()) return { status: 'aborted' };
  // One complete read is one write: a failed or partial read never marks an order gone (6.3).
  const b = ordersReplace(owner, rows, got.fetchedAt, [], [corpOthersDelete('market_order', corp, owner)], corp);
  await writeAll(ctx, [b]);
  await queueStationBooks(ctx); // the watched stations' books are read right after each orders sync
  return { status: 'ok', ...got };
});

/** A corporation order (ESI sends no `is_corporation` here): always the corporation's. */
function corpOrderOf(r: Record<string, unknown>): OrderRec | null {
  const o = orderOf({ ...r, is_corporation: true });
  return typeof o === 'object' && o !== null ? o : null;
}

const jobsRunner = readerRunner('corp_jobs', 'jobs', TIMER_S.corp_jobs, async (ctx, corp) => {
  const owner = ctx.job.ownerCharId;
  let first = true;
  const got = await readPages(ctx, `/corporations/${corp}/industry/jobs`, { include_completed: true }, async (body) => {
    const page = rowsOf(body, jobOf);
    if (!page) return false;
    const batches = jobUpserts(owner, page, corp);
    if (first) { batches.push({ name: 'corp.others', statements: [corpOthersDelete('industry_job', corp, owner)] }); first = false; }
    await writeAll(ctx, batches); // each page is upserted as it arrives; an upsert deletes nothing (6.3)
    return true;
  });
  if ('status' in got) return got;
  return { status: 'ok', ...got };
});

const assetsRunner = readerRunner('corp_assets', 'assets', TIMER_S.corp_assets, (ctx) => runCorpAssets(ctx));

const namesRunner = readerRunner('corp_asset_names', 'assets', null, async (ctx, corp) => {
  const pack = await ctx.pack();
  const owner = ctx.job.ownerCharId;
  await ctx.waitForCalls();
  try {
    await runNames({
      esi: ctx.esiPort, store: ctx.store, characterId: owner, ownerCharId: owner, holderId: corp, corporationId: corp, now: ctx.clock.now(),
      shipOrContainer: pack.shipOrContainer, typeNameOf: pack.typeNameOf,
    });
  } catch (e) {
    // The lookup throws its answer; a 403 here is the corporation's `no_role` (6.4) like on the other corporation routes, not a plain error: the failover follows.
    if ((e as { status?: unknown } | null)?.status === 403) return fail({ kind: 'http', status: 403, corp: true });
    throw e;
  }
  return { status: 'ok', fetchedAt: ctx.clock.now(), nextDueAt: ctx.clock.now() + 24 * HOUR + Math.floor(ctx.rand() * 60_001) };
});

/** The registry lines of the corporation kinds (sync/runners.ts builtinRunners). */
export function corpRunners(): Runner[] {
  return [charPublicRunner, rolesRunner, assetsRunner, namesRunner, divisionsRunner, ordersRunner, jobsRunner, walletsRunner];
}
