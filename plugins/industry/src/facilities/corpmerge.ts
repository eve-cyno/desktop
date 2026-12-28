// The corporation structures merge. Pure: the stored profiles and what corp.ts read go in,
// the profiles to write and a report come out; the caller writes. It never deletes a profile and never writes one validateFacility refuses.
//
// What a put keeps of an authenticated answer: the structure id, its type, its system, its name as the
// label, the rig type ids and the service module type ids. Each is copied field by field from the read, so nothing else of a row or a
// fitting (online state, fuel, timers, roles) can reach a profile. The security class is the bundled list's (source 'sde').
//
// Where rigs and services come from, per structure:
//   - The corporation assets were read (`fittings` is a map) and hold the structure's slots: rigs and services from the fittings. They win
//     over the structures answer: they list the fitted service modules whatever their online state, by type id, while the structures
//     answer lists only online services, by a name the table in corp.ts maps (UNVERIFIED strings).
//   - The assets were not read for a permission reason (`'denied'`), or the map lacks the structure, or it shows no slot row while the
//     structures answer lists a service entry of any state (slotRows 0: its slots were not read, not "nothing fitted"): rigs are not
//     written, and services come from the structures answer (the second source), only when at least one name maps to a type id, so an unmapped
//     list erases nothing.
//   - The partial guard (`'partial'`): no rig and no service is written.
// Rigs are written only when each one is a catalog rig of the hull's size (the share rule of share.ts), so every profile written can be shared.
//
// Labels: an ESI name another profile already holds (by label.ts labelKey, any source) takes the first free "<name> (n)", the way a share
// import names its profiles (label.ts freeLabel). A re-import matches by structure id and keeps a stored 'esi' label that is the name or
// one of its suffixed forms, so labels never churn; a renamed structure takes its new name, suffixed when it clashes.
import type { FacilityField, FacilityProfile, FieldSource } from './model.js';
import type { CorpFitting, CorpStructureRow } from './corp.js';
import { applyStructure, isDirty } from './editor.js';
import { freeLabel, labelKey, labelProblem, suffixed } from './label.js';
import { upwellHull } from './hulls.js';
import { isService, SERVICES } from './services.js';
import { standInLabel } from './share.js';
import type { ShareCatalog } from './share.js';
import { validateFacility } from '../store/validate.js';

/**
 * One corporation's read: its structures rows, and its fittings (readCorpFittings `byStructure`), `'denied'` when the assets were not read
 * for a permission reason (no Director role, the scope declined, corporation data off), or `'partial'` when the partial guard tripped.
 */
export type CorpMergeBatch = { rows: readonly CorpStructureRow[]; fittings: ReadonlyMap<number, CorpFitting> | 'denied' | 'partial' };
/** Added: new profiles. Updated: stored profiles changed. Unchanged: stored profiles the read left as they were. Skipped: refused writes. */
export type MergeReport = { added: number; updated: number; unchanged: number; skipped: number };
/** `catalog` gives the hull and rig sizes and the names of the stand-in label; `newId` the id of a new profile. */
export type MergeOptions = { catalog: ShareCatalog; newId: () => string };
/** What became of one structure read. Several profiles of one structure: a write wins over a skip, a skip over unchanged. */
export type MergeOutcome = 'added' | 'updated' | 'unchanged' | 'skipped';
export type MergeResult = { puts: FacilityProfile[]; report: MergeReport; outcomes: Map<number, MergeOutcome> };
const RANK: Record<MergeOutcome, number> = { unchanged: 0, skipped: 1, added: 2, updated: 2 };

/** The store's bound on rigs (store/validate.ts facilityShape). */
const RIGS_MAX = 3;

/** What a merge takes of one structure: ids and the name only. Null rigs or services: not read, so not written. */
type Read = {
  structureId: number; structureTypeId: number; systemId: number; security: FacilityProfile['security']; name: string | null;
  rigs: number[] | null; services: number[] | null;
};

/** Known service ids, each once; anything else is no list. */
function serviceList(ids: readonly number[]): number[] | null {
  if (ids.length > SERVICES.length || !ids.every((id, i) => isService(id) && ids.indexOf(id) === i)) return null;
  return [...ids];
}

function readOf(row: CorpStructureRow, fittings: CorpMergeBatch['fittings']): Read {
  const base = { structureId: row.structureId, structureTypeId: row.structureTypeId, systemId: row.systemId, security: row.security, name: row.name };
  if (fittings === 'partial') return { ...base, rigs: null, services: null };
  // The online services of the structures answer, only when a name mapped.
  const listed = row.services.length > 0 ? serviceList(row.services) : null;
  const f = fittings === 'denied' ? undefined : fittings.get(row.structureId);
  // listedServices counts offline entries too: a structure whose services are all offline still has slots the assets did not show.
  const notRead = f === undefined || (f.slotRows === 0 && row.listedServices > 0);
  if (notRead) return { ...base, rigs: null, services: listed };
  return { ...base, rigs: [...f.rigTypeIds], services: serviceList(f.services) };
}

/** Every rig is a catalog rig of the hull's size (share.ts shareRule). */
function rigsFit(rigs: readonly number[], structureTypeId: number | undefined, catalog: ShareCatalog): boolean {
  if (rigs.length > RIGS_MAX || structureTypeId === undefined) return false;
  const size = catalog.structures.find((s) => s.typeId === structureTypeId)?.rigSize ?? upwellHull(structureTypeId)?.rigSize;
  return size !== undefined && rigs.every((r) => catalog.rigs?.find((x) => x.typeId === r)?.size === size);
}

/** The label a profile takes for an ESI name: `p.label` when it is the name or one of its suffixed forms (not for a new profile), else free. */
type LabelFor = (p: FacilityProfile, name: string, fresh: boolean) => string;

/** `p.label` is `name` or `name (n)` for some n from 2, as label.ts suffixed writes it. */
function nameForm(label: string, name: string): boolean {
  if (label === name) return true;
  const m = / \((\d+)\)$/.exec(label);
  if (m === null) return false;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n >= 2 && suffixed(name, n) === label;
}

/**
 * The profile with the read written into every field whose source is not 'user'. `fresh`: a new profile, whose label is always the read's.
 * `labelFor` picks the label for the ESI name.
 */
function apply(p: FacilityProfile, r: Read, now: string, catalog: ShareCatalog, fresh: boolean, labelFor: LabelFor): FacilityProfile {
  const next = applyStructure(p, { structureTypeId: r.structureTypeId, systemId: r.systemId }, now);
  const rec = next as unknown as Record<string, unknown>;
  const put = (f: FacilityField, v: unknown, s: FieldSource): void => { if (next.source[f] === 'user') return; rec[f] = v; next.source[f] = s; };
  put('structureId', r.structureId, 'esi');
  // The class belongs to the read's system: a system the user chose keeps its own. An older prefill's 'esi' class becomes 'sde' (an update).
  if (next.systemId === r.systemId) put('security', r.security, 'sde');
  if (r.rigs !== null && rigsFit(r.rigs, next.structureTypeId, catalog)) put('rigTypeIds', [...r.rigs], 'esi');
  if (r.services !== null) put('services', [...r.services], 'esi');
  // The label follows ESI while ESI wrote it, or while it is still the profile's stand-in (no source). A 'user' label, or another
  // text with no source, is kept. A stand-in is not a name from ESI, so it never takes the 'esi' source.
  if (fresh || next.source.label === 'esi' || (next.source.label === undefined && p.label === standInLabel(p, catalog))) {
    if (r.name !== null && labelProblem(r.name) === null) { next.label = labelFor(p, r.name, fresh); next.source.label = 'esi'; }
    else { next.label = standInLabel(next, catalog); delete next.source.label; }
  }
  return next;
}

/**
 * Merges the corporation structures read into the stored profiles, by structure id. A stored profile of a structure read is updated (all of
 * them when several share the id, in store order); a structure no profile holds becomes a new one. A structure listed twice is merged once,
 * the first time. Nothing is deleted. Every put passes validateFacility; a refused one, or a new id that is not free, is skipped and counted.
 */
export function mergeStructures(existing: readonly FacilityProfile[], incoming: readonly CorpMergeBatch[], now: string, o: MergeOptions): MergeResult {
  const report: MergeReport = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
  const puts: FacilityProfile[] = [];
  const ids = new Set(existing.map((p) => p.id));
  const seen = new Set<number>();
  const valid = (p: FacilityProfile): boolean => validateFacility(p, p.id).length === 0;
  const outcomes = new Map<number, MergeOutcome>();
  const count = (structureId: number, outcome: MergeOutcome): void => {
    report[outcome]++;
    const had = outcomes.get(structureId);
    if (had === undefined || RANK[outcome] > RANK[had]) outcomes.set(structureId, outcome);
  };
  // Label keys by profile id, and the ids holding each key: the stored profiles, then each put as it is made.
  const keyOf = new Map<string, string>();
  const holders = new Map<string, Set<string>>();
  const hold = (id: string, label: string): void => {
    const old = keyOf.get(id);
    if (old !== undefined) holders.get(old)?.delete(id);
    const key = labelKey(label);
    keyOf.set(id, key);
    let set = holders.get(key);
    if (set === undefined) holders.set(key, (set = new Set()));
    set.add(id);
  };
  for (const p of existing) hold(p.id, p.label);
  const labelFor: LabelFor = (p, name, fresh) => {
    if (!fresh && nameForm(p.label, name)) return p.label;
    return freeLabel(name, (key) => [...(holders.get(key) ?? [])].some((id) => id !== p.id));
  };
  for (const batch of incoming) {
    for (const row of batch.rows) {
      if (seen.has(row.structureId)) continue;
      seen.add(row.structureId);
      const r = readOf(row, batch.fittings);
      const matched = existing.filter((p) => p.structureId === r.structureId);
      for (const p of matched) {
        const next = apply(p, r, now, o.catalog, false, labelFor);
        if (!isDirty(p, { ...next, prefilledAt: p.prefilledAt })) { count(r.structureId, 'unchanged'); continue; }
        if (!valid(next)) { count(r.structureId, 'skipped'); continue; }
        puts.push(next);
        hold(next.id, next.label);
        count(r.structureId, 'updated');
      }
      if (matched.length > 0) continue;
      let id: string;
      try { id = o.newId(); } catch { count(r.structureId, 'skipped'); continue; }
      if (typeof id !== 'string' || ids.has(id)) { count(r.structureId, 'skipped'); continue; }
      const blank: FacilityProfile = { id, label: '', kind: 'structure', systemId: r.systemId, security: r.security, rigTypeIds: [], source: {} };
      const next = apply(blank, r, now, o.catalog, true, labelFor);
      if (!valid(next)) { count(r.structureId, 'skipped'); continue; }
      ids.add(id);
      puts.push(next);
      hold(next.id, next.label);
      count(r.structureId, 'added');
    }
  }
  return { puts, report, outcomes };
}
