// The Facilities editor's rules, without a DOM. A profile keeps where each field came from (`source`): a field the user typed is 'user' and a
// prefill never touches it; a field a prefill wrote is 'esi' and the next prefill may replace it. Every function returns a new profile.
import type { FacilityField, FacilityProfile, Security } from './model.js';
import type { SystemInfo } from './prefill.js';
import type { ActivityId } from '../store/schema.js';

export type EditableValue = string | number | number[] | boolean | undefined;

/** A new, unsaved profile: a structure, system 0 (the store refuses it until the user names a system). */
export function blankProfile(id: string): FacilityProfile {
  return { id, label: '', kind: 'structure', systemId: 0, security: 'null', rigTypeIds: [], source: {} };
}

/** An NPC station has no rigs, no services and no tax of its own: the game sets them. Returns the profile without them. */
export function npcStation(p: FacilityProfile): FacilityProfile {
  if (p.kind !== 'npc') return p;
  const next: FacilityProfile = { ...p, rigTypeIds: [], source: { ...p.source } };
  const rec = next as unknown as Record<string, unknown>;
  for (const f of ['services', 'taxE4', 'activityTaxE4'] as const) { delete rec[f]; delete next.source[f]; }
  delete next.source.rigTypeIds;
  return next;
}

/** Sets a field the user edited (source 'user'); undefined clears it. A kind change drops the ids the other kind forbids. */
export function setField(p: FacilityProfile, field: FacilityField, value: EditableValue): FacilityProfile {
  const next: FacilityProfile = { ...p, source: { ...p.source } };
  const rec = next as unknown as Record<string, unknown>;
  const drop = (f: FacilityField): void => { delete rec[f]; delete next.source[f]; };
  if (value === undefined) drop(field);
  else { rec[field] = value; next.source[field] = 'user'; }
  if (field === 'kind' && value === 'npc') { drop('structureTypeId'); drop('structureId'); return npcStation(next); }
  if (field === 'kind' && value === 'structure') drop('stationId');
  return next;
}

/**
 * A system chosen from the name list: the system is the user's, the security class is the list's (source 'sde', so a later ESI read may
 * replace it). Another system drops the station, which belonged to the one before. The same system again keeps a class the user typed.
 */
export function pickSystem(p: FacilityProfile, systemId: number, security: Security): FacilityProfile {
  const next = setField(p, 'systemId', systemId);
  if (systemId !== p.systemId) { delete next.stationId; delete next.source.stationId; }
  if (systemId === p.systemId && p.source.security === 'user') return next;
  next.security = security;
  next.source.security = 'sde';
  return next;
}

/** Sets or clears one activity's entry of a per-activity field (the activity tax or the cost index override); the field goes when its last entry does. */
export function setActivityField(p: FacilityProfile, field: 'activityTaxE4' | 'costIndexE4', activity: ActivityId, value: number | undefined): FacilityProfile {
  const rec: Partial<Record<ActivityId, number>> = { ...p[field] };
  if (value === undefined) delete rec[activity]; else rec[activity] = value;
  const next: FacilityProfile = { ...p, source: { ...p.source } };
  if (Object.keys(rec).length === 0) { delete next[field]; delete next.source[field]; } else { next[field] = rec; next.source[field] = 'user'; }
  return next;
}

/**
 * Writes what ESI read: the security class, and for an NPC-station profile the first station. A field whose source is 'user' is skipped,
 * so a refresh never overwrites what the user set (the guard the GUI test proves).
 */
export function applyPrefill(p: FacilityProfile, info: SystemInfo, at: string): FacilityProfile {
  const next: FacilityProfile = { ...p, source: { ...p.source }, prefilledAt: at };
  const rec = next as unknown as Record<string, unknown>;
  const put = (f: FacilityField, v: unknown): void => { if (next.source[f] === 'user') return; rec[f] = v; next.source[f] = 'esi'; };
  put('security', info.security);
  const first = info.stations[0];
  if (p.kind === 'npc' && first !== undefined) put('stationId', first.stationId);
  return next;
}

/**
 * Writes what a structure read gave: the structure type and the system, source 'esi', and the read time. Only these two ids are taken (the
 * read's name is not a parameter, so it cannot reach the profile); a field whose source is 'user' is skipped, as in applyPrefill.
 */
export function applyStructure(p: FacilityProfile, s: { structureTypeId: number; systemId: number }, at: string): FacilityProfile {
  const next: FacilityProfile = { ...p, source: { ...p.source }, prefilledAt: at };
  if (next.source.structureTypeId !== 'user') { next.structureTypeId = s.structureTypeId; next.source.structureTypeId = 'esi'; }
  if (next.source.systemId !== 'user') { next.systemId = s.systemId; next.source.systemId = 'esi'; }
  return next;
}

/** JSON with the keys sorted, so the same profile edited and edited back compares equal. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

export const isDirty = (saved: FacilityProfile | null, draft: FacilityProfile): boolean => saved === null || canon(saved) !== canon(draft);
