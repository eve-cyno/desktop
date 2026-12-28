// The Facilities model: the profile the store keeps (src/store/schema.ts, reused as it is) and the shapes of the engine's FacilityTerms and
// Catalog answers as the client hands them over. The client parses an integer literal beyond 2^53 into a bigint and every other number into a
// number, so a field is `number | bigint`; format.ts converts with `big` and does all arithmetic in bigint.
export type { FacilityProfile, FacilityField, FieldSource, Security } from '../store/schema.js';
export { ESI_FIELDS } from '../store/schema.js';

/**
 * The facility tax of an NPC station in ten-thousandths (0.25%), set by the game, not by the player. It is the engine pack's `npc_tax` constant
 * (eve-cyno-data `internal/industrypack/format2.go`, `npc_tax`, 25 ten-thousandths), which the engine applies to every NPC-station
 * plan whatever tax the input carries. Shown on the NPC editor; never stored on a profile.
 */
export const NPC_TAX_E4 = 25;

export type Int = number | bigint;

/** Converts an engine integer to bigint; refuses a fraction or an unsafe number (that one was rounded before it reached us). */
export function big(v: Int): bigint {
  if (typeof v === 'bigint') return v;
  if (!Number.isSafeInteger(v)) throw new RangeError(`industry: ${String(v)} is not an exact integer`);
  return BigInt(v);
}

export type WarningSeverity = 'blocking' | 'warn' | 'info';
export type TermsWarning = { code: string; severity: WarningSeverity; typeId?: number; node?: string; detail?: string };

/** The `material` or `time` block of a FacilityTerms row (PlanJob.material / PlanJob.time). */
export type TermsBlock = {
  structureE4: Int;
  /** The rig security multiplier, informational: rigFactorsE10 already include it. */
  securityE4: Int;
  rigs: { typeId: number; bonusE4: Int }[];
  rigOverlap: string;
  rigFactorsE10: Int[];
  me?: number;
  te?: number;
  skillsE4?: Int[];
};

export type TermsRow = { groupId: number; typeId: number; material: TermsBlock; time: TermsBlock; canBuild: boolean; warnings: TermsWarning[] };
export type TermsResult = { rows: TermsRow[] };

export type CatalogStructure = { typeId: number; name: string; group: number; rigSize: number; materialE4: Int; costE4: Int; timeE4: Int; reactionTimeE4: Int };
export type CatalogFilter = { id: number; name: string; groups: number[]; categories: number[] };
/** A rig the engine knows: `size` is the hull rig size it fits (1 S, 2 M, 3 L, 4 XL), the same number as `CatalogStructure.rigSize`. */
export type CatalogRig = { typeId: number; name: string; size: number };
export type Catalog = { structures: CatalogStructure[]; filters: CatalogFilter[]; rigs?: CatalogRig[]; unknown?: number[] };

/** The two engine calls the Facilities screen makes; IndustryClient satisfies it, so does test/fakes/engine.ts. */
export type FacilityEngine = {
  facilityTerms(params: unknown): Promise<unknown>;
  catalog(params?: unknown): Promise<unknown>;
};
