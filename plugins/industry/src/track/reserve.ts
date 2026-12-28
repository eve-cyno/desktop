// Reservations between projects. Projects run in order (order.ts); each active project whose stored input has
// `reserve.reserve` true adds its open claims (TrackResult.claimsOpen) to the reserved sum, and every later project sees the live
// stock less that sum, floored at 0 per (place, type). The same sum goes to the engine as `reservedElsewhere`, which it reads only to
// name a blocked reason. Pure: every function returns a new value; nothing here is stored.
import type { ProjectEntry, StockClaim } from '../store/schema.js';

/** The units reserved per place and type, and the projects that reserved each line, in the order they reserved (priority order). */
export interface Reserved {
  readonly units: ReadonlyMap<number, ReadonlyMap<number, number>>;
  readonly by: ReadonlyMap<string, readonly string[]>;
}

export const emptyReserved = (): Reserved => ({ units: new Map(), by: new Map() });

const lineKey = (place: number, type: number): string => `${place}:${type}`;

/** Whether a project reserves stock for itself: active, with `reserve.reserve` true in its stored input. */
export function reservesStock(entry: Pick<ProjectEntry, 'status'>, input: Readonly<Record<string, unknown>>): boolean {
  const r = input.reserve as { reserve?: unknown } | undefined;
  return entry.status === 'active' && typeof r === 'object' && r !== null && r.reserve === true;
}

/** The reserved sum with one more project's open claims added. */
export function addClaims(reserved: Reserved, claimsOpen: readonly StockClaim[], projectId: string): Reserved {
  const units = new Map([...reserved.units].map(([p, m]) => [p, new Map(m)]));
  const by = new Map(reserved.by);
  for (const c of claimsOpen) {
    if (c.quantity <= 0) continue;
    const at = units.get(c.place) ?? new Map<number, number>();
    units.set(c.place, at);
    at.set(c.typeId, (at.get(c.typeId) ?? 0) + c.quantity);
    const k = lineKey(c.place, c.typeId);
    const who = by.get(k) ?? [];
    if (!who.includes(projectId)) by.set(k, [...who, projectId]);
  }
  return { units, by };
}

/** The projects that reserved a (place, type), highest priority first, for "reserved by <project>"; [] when none did. */
export const reservedBy = (reserved: Reserved, place: number, type: number): string[] => [...(reserved.by.get(lineKey(place, type)) ?? [])];

/** The snapshot stock (place -> type -> units) less the reserved sum, floored at 0; a line reserved to 0 stays, as 0. */
export function freeStock(stock: Readonly<Record<number, Readonly<Record<number, number>>>>, reserved: Reserved): Record<number, Record<number, number>> {
  const out: Record<number, Record<number, number>> = {};
  for (const [place, types] of Object.entries(stock)) {
    const r = reserved.units.get(Number(place));
    const at: Record<number, number> = {};
    for (const [type, q] of Object.entries(types)) at[Number(type)] = Math.max(0, q - (r?.get(Number(type)) ?? 0));
    out[Number(place)] = at;
  }
  return out;
}

/** The engine's `reservedElsewhere` (place -> type -> units), or undefined when nothing is reserved. */
export function reservedWire(reserved: Reserved): Record<number, Record<number, number>> | undefined {
  if (reserved.units.size === 0) return undefined;
  const out: Record<number, Record<number, number>> = {};
  for (const [place, m] of reserved.units) out[place] = Object.fromEntries(m);
  return out;
}

/** The number of (place, type) lines reserved. */
export const reservedLines = (reserved: Reserved): number => [...reserved.units.values()].reduce((n, m) => n + m.size, 0);
