// Root classification and labels. Pure.
import { PLACE_TEXT, S06, YOUR_NAME_SUFFIX } from '../strings.js';

export type PlaceKind = 'station' | 'system' | 'structure' | 'no_access' | 'named' | 'unknown';
export interface PlaceRoot { id: number; rootType: string }
export interface StructureInfo { state: 'ok' | 'forbidden' | 'gone' | 'error'; name: string | null; systemId: number | null }
export interface PlaceContext {
  /** NPC stations from the sde.types pack. */
  stations: ReadonlyMap<number, { name: string; systemId: number }>;
  /** System ids from the sde.universe pack. */
  systems: ReadonlySet<number>;
  /** One merged entry per structure id (an `ok` row of any character wins). */
  structures: ReadonlyMap<number, StructureInfo>;
  /** The user's own place names. */
  placeNames: ReadonlyMap<number, { name: string; systemId: number | null }>;
  /** The name of a system (sde.universe pack); absent or undefined: the system is not named in a label. */
  systemName?: (id: number) => string | undefined;
}
export interface Place { id: number; kind: PlaceKind; label: string; systemId: number | null }

/** Order: station, system, ok structure, structure candidate (item or other), otherwise unknown. */
export function classifyRoot(root: PlaceRoot, ctx: PlaceContext): Place {
  const { id } = root;
  const st = ctx.stations.get(id);
  if (st) return { id, kind: 'station', label: st.name, systemId: st.systemId };
  if (ctx.systems.has(id)) return { id, kind: 'system', label: PLACE_TEXT.inSpace, systemId: id };
  const s = ctx.structures.get(id);
  if (s && s.state === 'ok' && s.name) return { id, kind: 'structure', label: s.name, systemId: s.systemId };
  const mine = ctx.placeNames.get(id);
  if (mine) return { id, kind: 'named', label: `${mine.name}${YOUR_NAME_SUFFIX}`, systemId: mine.systemId };
  if (s && s.state === 'forbidden') return { id, kind: 'no_access', label: PLACE_TEXT.noAccess(id, s.systemId === null ? undefined : ctx.systemName?.(s.systemId)), systemId: s.systemId };
  return { id, kind: 'unknown', label: S06.cell.unknownPlace(id), systemId: null };
}
