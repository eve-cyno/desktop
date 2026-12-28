// The Assist proposals of a tracked project.
//
// The Assist call plans on the re-plan base (replanBase) with the input the live plan ends with (planLivePasses): the head's input with its
// stored pins rebased to now, its default decisions dropped (keptDecisions), and the jobs the plan placed itself placed again on the
// slots free now, so only the pins the user accepted are kept as stored. Its finish is the live plan's makespan. The snapshots of the head's Track input (slot totals, busyUntil, each character's skills) moved onto
// the engine's replanBase (onEngineBase: its stock, stockPlaces and WIP).
// Accepting a proposal re-plans on the same base with the pin added (accept.ts) and places the plan's own jobs around it.
// No call is made unless Settings.assist is on. Nothing here writes: a proposal is only ever applied by acceptOne or acceptAll.
//
// One answer is cached per Store and project, keyed by the head revision, the facts mark, the stock snapshot's time, the free-slot
// fingerprint and the characters offered. A slot that frees changes the fingerprint, so the next read proposes again; time passing
// alone does not, so a cached answer is read relative to `at`. An error is not cached.
import { savedText } from '../plan/job-guard.js';
import { assistCall, assistEnabled, poolsOfPlan, toView } from '../plan/assist.js';
import type { JobRow } from '../assets/types.js';
import type { AssistCharacter, AssistClient, AssistNames, AssistResult, AssistView } from '../plan/assist.js';
import type { Snapshots } from '../plan/snapshots.js';
import type { ProjectEntry } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { canonicalJson } from '../plan/canonical.js';
import { poolOfActivity, SLOT_HOLDING_STATUSES } from '../plan/slots.js';
import { factsMark } from './facts.js';
import { TrackRefusal, liveFor, ownBusy } from './input.js';
import type { TrackCtx, TrackLive } from './input.js';
import { engineBase, onEngineBase, planLivePasses, replanBase } from './replan.js';
import type { ReplanClient } from './replan.js';

export interface ProposalsClient extends Pick<ReplanClient, 'track' | 'plan'>, AssistClient {}

export interface Proposals extends AssistView {
  /** The live `now` the proposals were computed at (ms); finish times are seconds after it. */
  readonly at: number;
  readonly headRev: number;
  /** The cache key; a change means the proposals were computed again. */
  readonly key: string;
}
export type ProposalsResult = Proposals | { error: string };

export const PROPOSALS_NO_CHARACTERS = 'No character is offered to Assist: share at least one character\'s skills and slots in Assets.';
const PROPOSALS_SKILLS_UNREAD = 'Assist has no character to propose: your characters\' skills could not be read. Track reads them again at its next update.';

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});

/**
 * The free-slot fingerprint of the live sources: per counted character (one with slot totals), its totals and when each of its
 * slot-holding jobs frees, as busyUntil reads them but in absolute time (an active job its end, a ready one `r`, a paused one its
 * duration), so it does not change while time passes.
 */
export function slotFingerprint(live: Pick<TrackLive, 'slots' | 'jobs'>): string {
  const parts: string[] = [];
  const chars = [...(live.slots ?? new Map())].sort(([a], [b]) => a - b);
  for (const [c, s] of chars) {
    const owner = String(c);
    const rows: string[] = [];
    for (const j of live.jobs ?? [] as readonly JobRow[]) {
      if (j.holder !== 'char' || j.ownerKey !== owner || !SLOT_HOLDING_STATUSES.includes(j.status)) continue;
      const pool = poolOfActivity(j.activity);
      if (pool === null) continue;
      let at = 'r';
      if (j.status === 'active' && j.endAt !== null) at = `a${j.endAt}`;
      else if (j.status === 'paused' && j.endAt !== null && j.startAt !== null) at = `p${j.endAt - j.startAt}`;
      rows.push(`${pool[0]}${at}`);
    }
    rows.sort();
    parts.push(`${c}:${s.manufacturing}/${s.science}/${s.reactions}:${rows.join(',')}`);
  }
  return parts.join(';');
}

/** The cache key of a project's proposals on these live sources and characters. */
export function proposalsKey(
  store: Store, project: Pick<ProjectEntry, 'id'>, live: TrackLive, characters: readonly AssistCharacter[], ctx: TrackCtx,
): string {
  const headRev = store.getProjectIndex().find((e) => e.id === project.id)?.headRev ?? 0;
  const chars = [...characters].map((c) => `${c.characterId}=${c.member}`).sort().join(',');
  return `${headRev}|${factsMark(store.getFacts(project.id))}|${live.stockAsOf ?? ''}|${slotFingerprint(live)}|${chars}|${inputsMark(live, ctx)}`;
}

/** A short stable digest of the skills, the blueprints, each character's skills and other projects' reservations: a change of any proposes again. */
function inputsMark(live: TrackLive, ctx: TrackCtx): string {
  const byKey = <V>(m: ReadonlyMap<number, V>): [number, V][] => [...m].sort((a, b) => a[0] - b[0]);
  const units = ctx.reserved === undefined ? [] : byKey(ctx.reserved.units).map(([place, t]) => [place, byKey(t)]);
  const text = canonicalJson({ skills: live.skills, blueprints: live.blueprints ?? null, charSkills: live.charSkills === undefined ? [] : byKey(live.charSkills), levels: live.levels === undefined ? [] : byKey(live.levels).map(([c, l]) => [c, byKey(l)]), units });
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

async function compute(
  store: Store, client: ProposalsClient, id: string, live: TrackLive, ctx: TrackCtx, characters: readonly AssistCharacter[],
  names: AssistNames | undefined, key: string,
): Promise<ProposalsResult> {
  try {
    const b = await replanBase(store, client, { id }, { ok: true, value: live }, ctx);
    if (!b.ok) return { error: b.message };
    const { head, ti, track } = b.base;
    // The engine's re-plan base and the input the live plan ends with, job pins included, with `frozen: {}` as
    // planOnBase sends it. The stored job pins would answer for the slots of the day they were made.
    const passes = await planLivePasses(client, b.base, live);
    const on = onEngineBase(passes.input, ti.snapshots, engineBase(track));
    const call = assistCall(on.input, liveFor(head, live), characters, {
      snapshots: on.snapshots as Snapshots, pools: poolsOfPlan(rec(track.plan)), frozen: true,
      ...(head.assume?.slotLimits === undefined ? {} : { slotLimits: head.assume.slotLimits, ownBusy: ownBusy(live, store.getFacts(id)) }),
    });
    const r = await client.assist(call.params) as AssistResult;
    const view = toView(r, { leftOut: call.leftOut, ...(names === undefined ? {} : { names }) });
    return { ...view, at: live.now, headRev: head.rev, key };
  } catch (e) {
    if (e instanceof TrackRefusal) return { error: e.message };
    return { error: savedText(e, 'Assist could not propose.') };
  }
}

interface Cached { key: string; result: Promise<ProposalsResult> }
const cache = new WeakMap<Store, Map<string, Cached>>();

/**
 * The project's Assist proposals; null when Settings.assist is off (no call is made). Cached by head revision, facts mark, stock time,
 * free-slot fingerprint, characters, skills and other projects' reservations; an error is not cached.
 */
export function proposals(
  store: Store, client: ProposalsClient, project: Pick<ProjectEntry, 'id'>, live: TrackLive, ctx: TrackCtx,
  o: { characters: readonly AssistCharacter[]; names?: AssistNames },
): Promise<ProposalsResult> | null {
  if (!assistEnabled(store.getSettings())) return null;
  if (o.characters.length === 0) return Promise.resolve({ error: live.skillsFailed === true ? PROPOSALS_SKILLS_UNREAD : PROPOSALS_NO_CHARACTERS });
  let m = cache.get(store);
  if (m === undefined) { m = new Map(); cache.set(store, m); }
  const key = proposalsKey(store, project, live, o.characters, ctx);
  const hit = m.get(project.id);
  if (hit !== undefined && hit.key === key) return hit.result;
  const result = compute(store, client, project.id, live, ctx, o.characters, o.names, key);
  const mine: Cached = { key, result };
  m.set(project.id, mine);
  void result.then((r) => {
    if ('error' in r && m.get(project.id) === mine) m.delete(project.id);
  });
  return result;
}

/** Forgets the project's cached proposals, so the next read computes them again. */
export function dropProposals(store: Store, project: Pick<ProjectEntry, 'id'>): void {
  cache.get(store)?.delete(project.id);
}
