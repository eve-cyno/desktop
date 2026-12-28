// Undo of the last preview edit (row 42): a one-step record, kept in memory by MainApp, gone after use (no redo). Pure: it only builds the record
// and its label. A dock or undock (row 40) is a layout record that also carries `regionBefore` (the overlay's region id before the drop, null = none) and the region's name.
import type { CharKey, OverlayKey, Rect } from './types.js';

export type UndoRecord =
  | { kind: 'layout'; scope: 'flat' | CharKey; before: Record<OverlayKey, Rect | null>; regionBefore?: Record<OverlayKey, string | null>; dockOrder?: OverlayKey[]; region?: string; label: string; name?: string; count?: number }
  | { kind: 'skip'; key: CharKey; label: string; name?: string };

/** Whether the record has to do with `key` (a thumbnail that closes takes only its own record with it). */
export function undoInvolves(rec: UndoRecord, key: OverlayKey): boolean {
  return rec.kind === 'skip' ? rec.key === key : Object.prototype.hasOwnProperty.call(rec.before, key);
}

/** What the Undo row says, as data: the settings text builds the sentence ("moved Test Pilot 2", "moved 3 thumbnails"). `count` is set for a group edit, `name` for a single one that has a name. */
export interface UndoDescription { kind: 'move' | 'resize' | 'skip' | 'unskip' | 'dock' | 'undock'; name?: string; count?: number; region?: string }

const copy = (r: Rect): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });

/** The record of a move or resize of `key`: `before` is the rect it had (null = the app knew none: undo deletes the entry). Null when nothing changed. */
export function layoutRecord(scope: 'flat' | CharKey, key: OverlayKey, before: Rect | null, after: Rect, name?: string): UndoRecord | null {
  if (before !== null && before.x === after.x && before.y === after.y && before.width === after.width && before.height === after.height) return null;
  const resized = before !== null && (before.width !== after.width || before.height !== after.height);
  return { kind: 'layout', scope, before: { [key]: before === null ? null : copy(before) }, label: resized ? 'Resize' : 'Move', ...(name === undefined ? {} : { name }) };
}

/** The record of a group move or resize (row 41): ONE record for every thumbnail in it. `before` maps each key to the rect it had (null = none known). Null when nothing changed. */
export function groupRecord(scope: 'flat' | CharKey, before: ReadonlyMap<OverlayKey, Rect | null>, after: ReadonlyMap<OverlayKey, Rect>): UndoRecord | null {
  const out: Record<OverlayKey, Rect | null> = {};
  let resized = false;
  for (const [k, b] of before) {
    const a = after.get(k);
    if (a === undefined) continue;
    const same = b !== null && b.x === a.x && b.y === a.y && b.width === a.width && b.height === a.height;
    if (same) continue;
    if (b !== null && (b.width !== a.width || b.height !== a.height)) resized = true;
    out[k] = b === null ? null : copy(b);
  }
  const n = Object.keys(out).length;
  if (n === 0) return null;
  return { kind: 'layout', scope, before: out, label: resized ? 'Resize' : 'Move', ...(n > 1 ? { count: n } : {}) };
}

/**
 * The record of a dock or undock by drop (row 40): ONE record for the dropped overlay and every thumbnail the re-tiling moved. `before` maps each of them to the rect it
 * had (null = none known); `was` is the region id of `key` before the drop (null = none). `region` is the name of the region docked into, or left by an undock. `dockOrder` is the dock order (all docked keys) before, so an undo puts the overlay back at its place in it.
 * Unlike a move record it is kept even when no rect changed: the assignment itself is the edit.
 */
export function dockRecord(scope: 'flat' | CharKey, before: ReadonlyMap<OverlayKey, Rect | null>, key: OverlayKey, was: string | null, docked: boolean, region?: string, name?: string, dockOrder?: readonly OverlayKey[]): UndoRecord {
  const out: Record<OverlayKey, Rect | null> = {};
  for (const [k, b] of before) out[k] = b === null ? null : copy(b);
  return { kind: 'layout', scope, before: out, regionBefore: { [key]: was }, ...(dockOrder === undefined ? {} : { dockOrder: [...dockOrder] }), label: docked ? 'Dock' : 'Undock', ...(region === undefined ? {} : { region }), ...(name === undefined ? {} : { name }) };
}

/** The record of a skip toggle; `nowSkipped` is the state after the toggle. */
export function skipRecord(key: CharKey, nowSkipped: boolean, name?: string): UndoRecord { return { kind: 'skip', key, label: nowSkipped ? 'Skip' : 'Unskip', ...(name === undefined ? {} : { name }) }; }

/** The structured form of the label (see UndoDescription). */
export function undoDescription(rec: UndoRecord): UndoDescription {
  const kind = rec.kind === 'skip' ? (rec.label === 'Skip' ? 'skip' : 'unskip')
    : rec.label === 'Dock' ? 'dock' : rec.label === 'Undock' ? 'undock' : rec.label === 'Resize' ? 'resize' : 'move';
  return { kind, ...(rec.name === undefined ? {} : { name: rec.name }), ...(rec.kind === 'layout' && rec.count !== undefined ? { count: rec.count } : {}), ...(rec.kind === 'layout' && rec.region !== undefined ? { region: rec.region } : {}) };
}
