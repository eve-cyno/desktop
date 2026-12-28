// The stored plan input from the wizard's draft.
//
// The stored input holds the engine's PlanInput keys only (store/schema.ts PLAN_INPUT_KEYS), never `skills`: skills are live and come
// with each Plan call. The carried fields (reserve, priceBasis) are stored with the revision but not sent (run.ts buildPlanCall
// strips them); assignmentUnit and assistPins are read by engine 2.2.0 and sent. Each facility profile used by the plan
// becomes an engine Facility under its profile id.
import { PLAN_INPUT_KEYS } from '../store/schema.js';
import type { FacilityProfile, WizardDraft } from '../store/schema.js';

export type RefusalCode = 'isk_out_of_range' | 'no_structure_type' | 'not_input' | 'quantity_out_of_range' | 'too_many_blueprints';

/** A plan the builder will not send, with a named reason. */
export class PlanRefusal extends Error {
  constructor(readonly code: RefusalCode, message: string) {
    super(message);
    this.name = 'PlanRefusal';
  }
}

/** Stored with the plan, not sent to the engine (engine 2.2.0 reads neither). */
export const CARRIED_KEYS = ['reserve', 'priceBasis'] as const;

/** The engine's Facility (eve-cyno-data industry/facility.go); structureTypeId 0 is the NPC station baseline. */
export interface EngineFacility {
  structureTypeId: number;
  rigTypeIds: number[];
  security: string;
  placeId?: number;
  systemId?: number;
  taxE4?: number;
  activityTaxE4?: Record<string, number>;
  services?: number[];
  exordium?: boolean;
  sovUpgradeConfirmed?: boolean;
}

export type PlanInput = Record<string, unknown>;
/**
 * The wizard's draft as far as the builder reads it: a stored WizardDraft (store/schema.ts) passes as is, with the facility profiles
 * its `assign` names. The input is typed wider than DraftInput so the builder can name a key that is not a plan input.
 */
export interface DraftLike { readonly input: Readonly<WizardDraft['input']> | Readonly<Record<string, unknown>>; readonly profiles?: readonly FacilityProfile[] }

export function facilityOf(p: FacilityProfile): EngineFacility {
  let structureTypeId = p.structureTypeId;
  if (structureTypeId === undefined) {
    if (p.kind !== 'npc') throw new PlanRefusal('no_structure_type', `The facility "${p.label}" has no structure type, so nothing can be planned there. Choose its structure type in Facilities.`);
    structureTypeId = 0;
  }
  // An NPC station has no rigs, no services and no tax of its own (the game sets them), even in a profile stored that still holds them.
  const npc = p.kind === 'npc';
  const f: EngineFacility = { structureTypeId, rigTypeIds: npc ? [] : [...p.rigTypeIds], security: p.security };
  const placeId = p.structureId ?? p.stationId;
  if (placeId !== undefined) f.placeId = placeId;
  f.systemId = p.systemId;
  if (!npc && p.taxE4 !== undefined) f.taxE4 = p.taxE4;
  if (!npc && p.activityTaxE4 !== undefined) f.activityTaxE4 = { ...p.activityTaxE4 } as Record<string, number>;
  if (!npc && p.services !== undefined) f.services = [...p.services];
  if (p.exordium !== undefined) f.exordium = p.exordium;
  if (p.sovUpgradeConfirmed !== undefined) f.sovUpgradeConfirmed = p.sovUpgradeConfirmed;
  return f;
}

const INPUT_KEYS = new Set<string>(PLAN_INPUT_KEYS);

/** The input to store: a clone of the draft's PlanInput keys without `skills`, with one engine Facility per profile. */
export function fromDraft(draft: DraftLike): PlanInput {
  const out: PlanInput = {};
  for (const [k, v] of Object.entries(draft.input)) {
    if (!INPUT_KEYS.has(k)) throw new PlanRefusal('not_input', `This project was saved with a setting that this version of Industry does not know. Update Industry, or start the project again.`);
    if (k === 'frozen') throw new PlanRefusal('not_input', 'This project was not saved correctly. Start the project again.');
    if (k === 'skills' || v === undefined) continue;
    out[k] = structuredClone(v);
  }
  if (draft.profiles !== undefined && draft.profiles.length > 0) {
    const facilities = { ...(out.facilities as Record<string, unknown> | undefined) };
    const assign = out.assign;
    const used = new Set<unknown>(typeof assign === 'object' && assign !== null ? Object.values(assign) : []);
    for (const p of draft.profiles) if (used.has(p.id)) facilities[p.id] = facilityOf(p);
    if (Object.keys(facilities).length > 0) out.facilities = facilities;
  }
  return out;
}

/**
 * Science jobs at the project's manufacturing facility. The engine's default facility for every
 * activity but 11 is the top-level `manufacturing` profile (eve-cyno-data industry/doc.go, facility rules); the Where step writes only
 * `group:<id>` and `activity:1` selectors, so invention, copy and research jobs (activities 3, 4, 5, 8) fell to an empty default in
 * system 0 and the plan warned `index_missing`.
 *
 * Rule: when the input has no top-level `manufacturing`, the profile named by most manufacturing selectors (`activity:1` and every
 * `group:<id>`; `activity:11`, `node:` and science selectors do not count; a tie goes to the profile met first in `assign` key order)
 * is added as `activity:3|4|5|8`, only the keys that are absent. Without a manufacturing selector the input is returned as is.
 * The result is a new object for the Plan call only; nothing is stored. Known edge: a stored reaction `group:` selector (an MCP
 * caller's) would be counted as a manufacturing one.
 */
export function withScienceSites(input: PlanInput): PlanInput {
  if (input.manufacturing !== undefined) return input;
  const assign = input.assign;
  if (typeof assign !== 'object' || assign === null) return input;
  const counts = new Map<string, number>();
  for (const [sel, id] of Object.entries(assign as Record<string, unknown>)) {
    if (typeof id !== 'string' || !(sel === 'activity:1' || sel.startsWith('group:'))) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestN = 0;
  for (const [id, n] of counts) if (n > bestN) { best = id; bestN = n; }
  if (best === undefined) return input;
  const next: Record<string, unknown> = { ...(assign as Record<string, unknown>) };
  for (const k of ['activity:3', 'activity:4', 'activity:5', 'activity:8']) if (!(k in next)) next[k] = best;
  return { ...input, assign: next };
}
