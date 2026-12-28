// The engine's `Snapshots.Indices` for the profiles chosen in Where.
//
// A cost index belongs to a system and an activity, so a profile's `costIndexE4` override replaces the live ESI value of its system for
// that activity. Two profiles on one system whose valid overrides differ for one activity are refused with a message naming both
// labels; overrides for different activities, or equal ones, do not conflict. Otherwise the rows are src/prices/fees.ts buildIndices.
import { ACTIVITY_IDS, buildIndices } from '../prices/fees.js';
import type { CostIndices, FeeRead } from '../prices/fees.js';
import type { ActivityId } from '../store/schema.js';

export interface IndexProfile { readonly label: string; readonly systemId: number; readonly costIndexE4?: Partial<Record<ActivityId, number>> }
export interface IndicesResult {
  /** System id to activity id to the index times 10000; empty when anything is refused. */
  indices: Record<number, Record<number, number>>;
  /** One named message per disagreement. */
  refused: string[];
  /** The live read failed with this code: only the overrides are in `indices`. */
  error?: string;
}

const ACTIVITY_NAME: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(ACTIVITY_IDS).map(([name, id]) => [id, name.replaceAll('_', ' ')]));
const validOverride = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 10000;

/** The indices of `profiles` over the live `esi` indices (undefined when unread), or the refusals. */
export function mergeIndices(profiles: readonly IndexProfile[], esi: CostIndices | undefined): IndicesResult {
  const first = new Map<string, { label: string; value: number }>();
  const refused: string[] = [];
  const seen = new Set<string>();
  for (const p of profiles) {
    for (const [a, v] of Object.entries(p.costIndexE4 ?? {})) {
      if (!validOverride(v)) continue;
      const key = `${p.systemId}:${a}`;
      const had = first.get(key);
      if (had === undefined) { first.set(key, { label: p.label, value: v }); continue; }
      if (had.value === v || seen.has(`${key}:${p.label}`)) continue;
      seen.add(`${key}:${p.label}`);
      refused.push(`Profiles "${had.label}" and "${p.label}" in the same system set different ${ACTIVITY_NAME[a] ?? `activity ${a}`} cost indices `
        + `(${had.value / 100}% and ${v / 100}%). A system has one cost index for each activity: make them equal, or use only one of the profiles.`);
    }
  }
  return refused.length > 0 ? { indices: {}, refused } : { indices: buildIndices(esi, profiles), refused };
}

/** mergeIndices over the fee source's live indices; a failed read keeps the overrides and names its error code. */
export async function indicesFor(profiles: readonly IndexProfile[], fees: { costIndices(): Promise<FeeRead<CostIndices>> }): Promise<IndicesResult> {
  const read = await fees.costIndices();
  const r = mergeIndices(profiles, read.ok ? read.data : undefined);
  return read.ok ? r : { ...r, error: read.error.code };
}
