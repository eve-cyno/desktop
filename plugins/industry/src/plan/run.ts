// The Plan call.
//
// The params are the stored input without the carried fields (reserve, priceBasis: the engine reads neither; reserve gets a note, priceBasis
// none, since the plugin applies it to the snapshot prices), with the live skills and the live snapshots. Each character's own skills (snapshots.skills) go only when the input names a
// character (an assignment unit or an assist pin), since only a node with a character reads them and the engine warns input_not_used
// otherwise. planOnce is draft to stored input to call to answer; it does not store anything.
import { CARRIED_KEYS, fromDraft, withScienceSites } from './input.js';
import type { DraftLike, PlanInput } from './input.js';
import { buildSnapshots, withBasis, withSlotLimits } from './snapshots.js';
import type { Live } from './snapshots.js';
import type { SlotLimits } from '../store/schema.js';
import { freeStock } from '../track/reserve.js';
import type { Reserved } from '../track/reserve.js';

export const CARRIED_NOTE = 'kept with the plan but not sent to engine 2.2.0, which does not read it';

const nonEmpty = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : typeof v === 'object' && v !== null && Object.keys(v).length > 0);

/** Whether a node of the plan can have a character, so the engine reads snapshots.skills. */
export function namesCharacter(input: PlanInput): boolean {
  return nonEmpty(input.assignmentUnit) || nonEmpty(input.assistPins);
}

export interface PlanCall { params: Record<string, unknown>; notes: string[] }

/**
 * Call options: `frozen` asks the engine for the plan's frozen decisions; only a revision-making call sets it, a what-if never.
 * `reserved` is what the other active reserving projects hold (Runner.reservedAll): the stock goes out less those units, as Track nets it
 * (track/input.ts), so a new project plans on free stock. The Plan call has no `reservedElsewhere` field (engine PlanInput
 * decodes strictly), so only the stock is netted.
 */
export interface CallOptions { frozen?: boolean; slotLimits?: SlotLimits; reserved?: Reserved }

export function buildPlanCall(input: PlanInput, live: Live, o: CallOptions = {}): PlanCall {
  const carried = new Set<string>(CARRIED_KEYS);
  const params: Record<string, unknown> = {};
  const notes: string[] = [];
  // Science jobs run at the manufacturing facility: added to the params only, never to the stored input.
  for (const [k, v] of Object.entries(withScienceSites(input))) {
    // A stored input never holds `frozen`: the revision basis is its only source, so a stray one is never sent.
    if (v === undefined || k === 'frozen') continue;
    // The price basis is read by the plugin (prices/basis.ts), so it is carried without a note; reserve keeps its note.
    if (carried.has(k)) { if (k !== 'priceBasis') notes.push(`${k}: ${CARRIED_NOTE}`); continue; }
    params[k] = structuredClone(v);
  }
  params.skills = structuredClone(live.skills); // always the live skills, over any stored ones
  // The stored input's basis rules unless the caller passes one (a what-if picker); Live.market comes from the caller.
  const snapshots = buildSnapshots(withBasis(withSlotLimits(live, o.slotLimits), input));
  if (!namesCharacter(input)) delete snapshots.skills;
  if (snapshots.stock !== undefined && o.reserved !== undefined) {
    snapshots.stock = freeStock(snapshots.stock, o.reserved);
    if (Object.keys(snapshots.stock).length === 0) delete snapshots.stock;
  }
  if (Object.keys(snapshots).length > 0) params.snapshots = snapshots;
  if (o.frozen === true) params.frozen = {};
  return { params, notes };
}

export interface PlanClient { plan(params: Record<string, unknown>): Promise<unknown> }
export interface PlanOnce { input: PlanInput; params: Record<string, unknown>; notes: string[]; result: unknown }

export async function planOnce(client: PlanClient, draft: DraftLike, live: Live, o: CallOptions = {}): Promise<PlanOnce> {
  const input = fromDraft(draft);
  const { params, notes } = buildPlanCall(input, live, o);
  return { input, params, notes, result: await client.plan(params) };
}
