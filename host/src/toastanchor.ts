// Where the toast stack sits. Pure functions: no Electron, no logging. The snapshot carries window titles and character names;
// nothing here reads or returns them.
import type { DisplayInfo } from '@eve-cyno/plugin-api';
import type { Rect } from '../shared/hostui';
import type { WindowSnapshot } from './windows';
import type { PxRect } from './windowsview';
import { monitorsView } from './monitors.gen';

/** The rectangle (DIP) of the active EVE client, or null: no snapshot, nothing active, the active window is a `login` or `other` window, or it is minimised. */
export function activeClientRect(snap: WindowSnapshot | null, toDip: (r: PxRect) => Rect): Rect | null {
  if (!snap) return null;
  const w = snap.windows.find(x => x.id === snap.active);
  if (!w || w.kind !== 'client' || w.minimized || w.w <= 0 || w.h <= 0) return null;
  return toDip({ x: w.x, y: w.y, width: w.w, height: w.h });
}

const overlap = (a: Rect, b: Rect): number => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x), h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

/** The display that holds most of the rectangle (the first on a tie); null when it touches none. */
export function displayHolding(r: Rect, displays: DisplayInfo[]): DisplayInfo | null {
  let best: DisplayInfo | null = null, area = 0;
  for (const d of displays) { const o = overlap(r, d.bounds); if (o > area) { best = d; area = o; } }
  return best;
}

/** A display with its label (Electron's `label`; empty when the platform has none). */
export type ScreenDisplay = DisplayInfo & { label?: string };

export type AnchorInput = {
  displays: ScreenDisplay[];
  /** The main window's bounds (its last ones while it is hidden or minimised), or null: it never had any. Only the display it is on counts. */
  main: Rect | null;
  /** The active EVE client's rectangle in DIP (activeClientRect), or null. */
  client: Rect | null;
  /** The bounds of the EVE-Cyno window (main or a pop-out) that has the focus, or null: it counts like an active client when none is. */
  host?: Rect | null;
  /** The window of a shown permission prompt, or null. */
  avoid: Rect | null;
  /** Width and height of the toast column that must be clear of the prompt's window: the live stack (`stackHeight` of the open toasts, at least that of a full stack of first-size toasts). */
  column: { width: number; height: number };
};

export type Corner = 'tl' | 'tr' | 'bl' | 'br';
/** The user's choice: `monitor` is the monitor picked for `screen: 'monitor'`, remembered by id and by name and size. */
export type ToastPos = { screen: 'game' | 'main' | 'monitor'; corner: Corner; monitor: { id: number; label: string; width: number; height: number } | null };

/** The stack: toast width, offsets from the area's edges (side, top, bottom) and the gap between toasts, in DIP. */
export const STACK = { width: 420, side: 40, top: 40, bottom: 50, gap: 12 } as const;
const FALLBACK_AREA: Rect = { x: 0, y: 0, width: 1920, height: 1080 }; // no display at all (cannot happen on a running desktop)

/** The height of a stack of toasts with `heights`: their sum plus the gaps between them. */
export function stackHeight(heights: number[]): number { return heights.reduce((a, b) => a + b, 0) + Math.max(0, heights.length - 1) * STACK.gap; }

/** The toast column that must be clear of a prompt: the live stack (`heights` of the open toasts), at least a full stack of `max` first-size toasts. */
export function toastColumn(heights: number[], max: number, first: number): { width: number; height: number } {
  return { width: STACK.width, height: Math.max(stackHeight(new Array<number>(max).fill(first)), stackHeight(heights)) };
}

/** The upper-left corner of a column of `col` at `corner` of `area`. */
function columnAt(area: Rect, corner: Corner, col: { width: number; height: number }): Rect {
  const left = corner === 'tl' || corner === 'bl', top = corner === 'tl' || corner === 'tr';
  return {
    x: left ? area.x + STACK.side : area.x + area.width - STACK.side - col.width,
    y: top ? area.y + STACK.top : area.y + area.height - STACK.bottom - col.height,
    width: col.width, height: col.height,
  };
}

/**
 * The work area the stack uses, and whether the chosen monitor is gone.
 * - `game`: the display holding most of the active EVE client, else of the focused EVE-Cyno window, else of the main window, else the primary.
 * - `main`: the main window's display, else the primary.
 * - `monitor`: the display with the chosen id, else the one with the same name and size, else the primary (`missing`).
 * With a prompt showing, the first area in that order (then every display, the primary first) whose column at the corner is clear of the prompt's
 * window wins; none: the primary.
 */
export function toastArea(i: AnchorInput & { pos: ToastPos }): { area: Rect; missing: boolean } {
  const primary = i.displays.find(x => x.primary) ?? i.displays[0];
  const fallback = primary ? primary.workArea : FALLBACK_AREA;
  const holding = (r: Rect | null | undefined): ScreenDisplay | null => (r ? displayHolding(r, i.displays) : null);
  let chain: (ScreenDisplay | null)[];
  let missing = false;
  if (i.pos.screen === 'game') chain = [holding(i.client), holding(i.host), holding(i.main)];
  else if (i.pos.screen === 'main') chain = [holding(i.main)];
  else {
    const m = i.pos.monitor;
    const names = new Map(monitorsView(i.displays).map(v => [v.id, v.name]));
    const found = m ? i.displays.find(d => d.id === m.id) ?? i.displays.find(d => names.get(d.id) === m.label && d.bounds.width === m.width && d.bounds.height === m.height) ?? null : null;
    missing = m !== null && found === null;
    chain = [found];
  }
  const areas: Rect[] = [];
  for (const d of [...chain, ...[...i.displays].sort((x, y) => Number(y.primary) - Number(x.primary))]) if (d && !areas.includes(d.workArea)) areas.push(d.workArea);
  const first = chain.find(d => d !== null)?.workArea ?? fallback;
  if (!i.avoid) return { area: first, missing };
  const avoid = i.avoid;
  const clear = (r: Rect): boolean => {
    const c = columnAt(r, i.pos.corner, i.column);
    return !(c.x < avoid.x + avoid.width && avoid.x < c.x + c.width && c.y < avoid.y + avoid.height && avoid.y < c.y + c.height);
  };
  // the chain's own areas first (in its order), then the displays; `first` leads
  const ordered = [first, ...areas.filter(a => a !== first)];
  return { area: ordered.find(clear) ?? fallback, missing };
}

/**
 * The rectangles of the open toasts at `corner` of `area`: `heights` are newest first, and so are the results. The newest sits at the corner,
 * older ones stack away from it with 12 DIP between. A stack that would leave the area is held inside it: at the top edge for a bottom corner, at the bottom edge for a top corner.
 */
export function stackRects(area: Rect, corner: Corner, heights: number[]): Rect[] {
  const left = corner === 'tl' || corner === 'bl', top = corner === 'tl' || corner === 'tr';
  const x = left ? area.x + STACK.side : area.x + area.width - STACK.side - STACK.width;
  const out: Rect[] = [];
  let edge = top ? area.y + STACK.top : area.y + area.height - STACK.bottom; // where the next toast starts (top) or ends (bottom)
  for (const h of heights) {
    const y = top ? Math.max(area.y, Math.min(edge, area.y + area.height - h)) : Math.max(area.y, edge - h);
    out.push({ x, y, width: STACK.width, height: h });
    edge = top ? edge + h + STACK.gap : edge - h - STACK.gap;
  }
  return out;
}

export type SnapshotSource = () => Promise<WindowSnapshot | null>;
export type SnapshotCounts = { real: number; standIn: number };

/**
 * The window snapshot source of the toasts. Null (no call at all) while the sidecar is down, and in a test run (`standIn`): a `--test` run never
 * reads the real window list, which carries the user's titles and character names. `counts` shows which path ran.
 */
export function snapshotSource(o: { down: () => boolean; standIn: boolean; real: () => Promise<WindowSnapshot>; counts: SnapshotCounts }): SnapshotSource {
  return () => {
    if (o.down()) return Promise.resolve(null);
    if (o.standIn) { o.counts.standIn++; return Promise.resolve(null); }
    o.counts.real++;
    return o.real();
  };
}
