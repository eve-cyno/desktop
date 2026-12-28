// Accepting Assist proposals. An accepted pin is appended to the head's assistPins and the
// project is re-planned into one new revision; accept all puts every pin in that one revision. The stored pins are rebased to the
// accept's `now` first, so a pin's startAfter keeps meaning the same moment. Accept never writes assignmentUnit and never applies a
// proposal the user did not accept: it writes only the pins it is given.
import type { Avail } from '../assets/types.js';
import type { Digest } from '../plan/canonical.js';
import type { RepricePrices } from '../project/reprice-prices.js';
import { rebasePins } from '../plan/assist.js';
import { jobPinTargets } from '../plan/spread-pass.js';
import type { AssistPin } from '../plan/assist.js';
import type { ProjectEntry } from '../store/schema.js';
import { ASSIST_PINS_MAX } from '../store/validate.js';
import type { Store } from '../store/store.js';
import type { TrackCtx, TrackLive } from './input.js';
import { replan, replanRunning } from './replan.js';
import type { ReplanClient, ReplanResult } from './replan.js';

export const ACCEPT_NOTHING = 'There is no proposal to accept.';
export const ACCEPT_TOO_MANY = `The plan would hold more than ${ASSIST_PINS_MAX} accepted proposals; nothing was accepted.`;
export const ACCEPT_BUSY = 'The plan is being recomputed; accept again when it is done.';
/** The proposals were made on an older plan, facts, stock or slots than the live ones (their key no longer matches). */
export const ACCEPT_OFF = 'Assist is off; nothing was accepted.';
/** An AI flip was made on a plan that is no longer the head. */
export const ACCEPT_FLIP_STALE = 'The plan changed; this suggestion was dropped. Nothing was accepted.';
export const ACCEPT_STALE = 'These proposals were made before the plan or the slots changed; nothing was accepted. They are proposed again.';

/**
 * The input with `pins` accepted: the stored pins rebased from `fromMs` (the head's createdAt) to `toMs` (now), a stored pin of a target
 * that a new pin names dropped (the latest pin of a target wins), and the new pins appended in order. The given input is not changed;
 * with no pin left the key is omitted.
 */
export function withPins<T extends { assistPins?: unknown }>(input: T, fromMs: number, toMs: number, pins: readonly AssistPin[]): T {
  const out = structuredClone(input) as T & { assistPins?: AssistPin[] };
  const fresh = new Map<string, AssistPin>();
  for (const p of pins) { fresh.delete(p.target); fresh.set(p.target, structuredClone(p)); }
  const kept = rebasePins(input.assistPins as AssistPin[] | undefined, fromMs, toMs).filter((p) => !fresh.has(p.target));
  const all = [...kept, ...fresh.values()];
  if (all.length === 0) delete out.assistPins; else out.assistPins = all;
  return out;
}

/**
 * Accepts `pins` into one new revision of the project; refused, with nothing written, when there is nothing to do or it cannot be done.
 * With `prices` the new revision is priced once and the card keeps its cost (as replan.ts planReplan); without, it has none.
 */
async function acceptPins(
  store: Store, client: ReplanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx,
  pins: readonly AssistPin[], digest?: Digest, prices?: RepricePrices,
): Promise<ReplanResult> {
  if (pins.length === 0) return { ok: false, state: 'failed', message: ACCEPT_NOTHING };
  if (!live.ok) return { ok: false, state: live.state, message: live.message };
  const entry = store.getProjectIndex().find((e) => e.id === project.id);
  if (entry === undefined) return { ok: false, state: 'failed', message: 'The project is no longer stored.' };
  const head = store.getRev(project.id, entry.headRev);
  if (head === null) return { ok: false, state: 'failed', message: 'The project\'s plan could not be read.' };
  // A second replan() call would return the running re-plan's result, which holds none of these pins.
  if (replanRunning(store, project)) return { ok: false, state: 'failed', message: ACCEPT_BUSY };
  const input = withPins(head.input, head.createdAt, live.value.now, pins);
  if ((input.assistPins as unknown[] | undefined ?? []).length > ASSIST_PINS_MAX) return { ok: false, state: 'failed', message: ACCEPT_TOO_MANY };
  return replan(store, client, project, live, ctx, { input, pinsAt: live.value.now, own: jobPinTargets(pins) }, digest, prices);
}

/** Accept one proposal: its pin goes into one new revision. */
export function acceptOne(
  store: Store, client: ReplanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx, pin: AssistPin,
  digest?: Digest, prices?: RepricePrices,
): Promise<ReplanResult> {
  return acceptPins(store, client, project, live, ctx, [pin], digest, prices);
}

/** Accept all: every pin goes into one new revision, so the plan finishes at the Assist result's finishAll. */
export function acceptAll(
  store: Store, client: ReplanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx,
  pins: readonly AssistPin[], digest?: Digest, prices?: RepricePrices,
): Promise<ReplanResult> {
  return acceptPins(store, client, project, live, ctx, pins, digest, prices);
}

/** The quantity the head revision buys of one step by a split (buyQuantity), or undefined when the step has none. */
export function storedSplit(store: Pick<Store, 'getProjectIndex' | 'getRev'>, projectId: string, stepKey: string): number | undefined {
  const entry = store.getProjectIndex().find((e) => e.id === projectId);
  const d = entry === undefined ? null : (store.getRev(projectId, entry.headRev)?.input as { decisions?: Record<string, { buyQuantity?: unknown }> } | undefined)?.decisions?.[stepKey];
  const q = d?.buyQuantity;
  return typeof q === 'number' && Number.isSafeInteger(q) && q > 0 ? q : undefined;
}

/** One AI Chat build-or-buy flip: `rev` is the head revision it was made on. */
export interface FlipToAccept { readonly rev: number; readonly stepKey: string; readonly choice: 'build' | 'buy' }

/**
 * Accepts one AI flip into one new revision. The step's decision becomes `{ choice, decidedBy: 'assist' }`, replacing the old one whole: a split on the flipped step is cleared (the Assist pane says so; a bought
 * node cannot carry one, and a build flip means the whole item), while the other steps keep theirs. The other decisions and
 * the (rebased) pins are kept, and no assignment is written (a flip is a flip only). Refused, with nothing written, when Assist is off, when the
 * flip was made on a revision that is no longer the head, or while a re-plan runs. Only a click reaches this; "Accept all" never does.
 * With `prices` the card keeps the new revision's cost.
 */
export async function acceptFlip(
  store: Store, client: ReplanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx, flip: FlipToAccept, assistOn: boolean,
  digest?: Digest, prices?: RepricePrices,
): Promise<ReplanResult> {
  if (!assistOn) return { ok: false, state: 'failed', message: ACCEPT_OFF };
  if (!live.ok) return { ok: false, state: live.state, message: live.message };
  const entry = store.getProjectIndex().find((e) => e.id === project.id);
  if (entry === undefined) return { ok: false, state: 'failed', message: 'The project is no longer stored.' };
  if (entry.headRev !== flip.rev) return { ok: false, state: 'failed', message: ACCEPT_FLIP_STALE };
  const head = store.getRev(project.id, entry.headRev);
  if (head === null) return { ok: false, state: 'failed', message: 'The project\'s plan could not be read.' };
  if (replanRunning(store, project)) return { ok: false, state: 'failed', message: ACCEPT_BUSY };
  const input = withPins(head.input, head.createdAt, live.value.now, []) as typeof head.input & { decisions?: Record<string, unknown> };
  input.decisions = { ...(input.decisions ?? {}), [flip.stepKey]: { choice: flip.choice, decidedBy: 'assist' } };
  return replan(store, client, project, live, ctx, { input, pinsAt: live.value.now }, digest, prices);
}
