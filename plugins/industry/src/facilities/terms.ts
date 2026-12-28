// Builds the FacilityTerms requests of one profile. The Facilities screen shows the bonuses "before blueprint and skills", so every request
// carries me 0, te 0 and no skills; rigOverlap is the profile's (default "multiply").
import type { FacilityEngine, FacilityProfile, TermsResult } from './model.js';

/** The activities the engine's FacilityTerms takes: 1 manufacturing, 11 reactions. */
export type TermsActivity = 1 | 11;

export type FacilityTermsRequest = {
  /** Exactly one of filterId and productTypeId (the engine refuses both or neither). */
  filterId?: number;
  productTypeId?: number;
  activity: TermsActivity;
  me: 0;
  te: 0;
  rigOverlap: 'multiply' | 'sum' | 'strongest';
  facility: {
    structureTypeId: number;
    rigTypeIds: number[];
    security: 'high' | 'low' | 'null';
    services?: number[];
    sovUpgradeConfirmed?: boolean;
  };
};

/** One request per product filter of the activity. A profile without a structure type cannot be asked: the engine needs the hull. */
export function forProfile(profile: FacilityProfile, activity: TermsActivity, filterIds: readonly number[]): FacilityTermsRequest[] {
  if (profile.structureTypeId === undefined) throw new Error('This facility has no structure type, so its bonuses cannot be shown. Choose its structure type in Facilities.');
  const facility: FacilityTermsRequest['facility'] = {
    structureTypeId: profile.structureTypeId,
    rigTypeIds: [...profile.rigTypeIds],
    security: profile.security,
  };
  if (profile.services !== undefined) facility.services = [...profile.services];
  if (profile.sovUpgradeConfirmed !== undefined) facility.sovUpgradeConfirmed = profile.sovUpgradeConfirmed;
  return filterIds.map((filterId) => ({
    filterId, activity, me: 0, te: 0, rigOverlap: profile.rigOverlap ?? 'multiply',
    facility: { ...facility, rigTypeIds: [...facility.rigTypeIds], ...(facility.services ? { services: [...facility.services] } : {}) },
  }));
}

/** The request for a group no catalog filter lists (titans, supercarriers): the terms by one product type of the group. */
export function forProduct(profile: FacilityProfile, activity: TermsActivity, productTypeId: number): FacilityTermsRequest {
  const { filterId: _f, ...rest } = forProfile(profile, activity, [0])[0]!;
  return { ...rest, productTypeId };
}

/** Sends the requests of forProfile one after the other and returns the answers in filter order. */
export async function termsFor(engine: FacilityEngine, profile: FacilityProfile, activity: TermsActivity, filterIds: readonly number[]): Promise<TermsResult[]> {
  const out: TermsResult[] = [];
  for (const req of forProfile(profile, activity, filterIds)) out.push((await engine.facilityTerms(req)) as TermsResult);
  return out;
}

/** Asks the terms of one profile by product type; the answer has the row of the product's group. */
export async function termsForProduct(engine: FacilityEngine, profile: FacilityProfile, activity: TermsActivity, productTypeId: number): Promise<TermsResult> {
  return (await engine.facilityTerms(forProduct(profile, activity, productTypeId))) as TermsResult;
}
