// The Badges look as pure functions: which corner a chip sits in, how the badges of a corner group, which badge shows its word and detail, the font size.
// No DOM, no host. The words and accessible names come from statustext.ts (one source). The board is design/plugin-multiclient-overlay-html-2026-11-03.html.
import type { BusStatus } from '../bus.js';
import type { ChipId } from '../vendor/gamelog-state/index.js';
import type { Density } from './overlayview.js';
import { chipAria, chipWord } from './statustext.js';

export type Corner = 'tl' | 'tr' | 'bl' | 'br';
export const CORNERS: readonly Corner[] = ['tl', 'tr', 'bl', 'br'];

const CORNER: Readonly<Record<ChipId, Corner>> = {
  tackled: 'tl', attack: 'tl', jammed: 'tl',
  miningStopped: 'tr', miningStalled: 'tr', miningActive: 'tr',
  repaired: 'bl',
  quiet: 'br', unsupported: 'br',
};

export const cornerOf = (id: ChipId): Corner => CORNER[id];

export type CornerGroup = { corner: Corner; chips: ChipId[] };

/** The chips by corner, in the order tl, tr, bl, br; inside a corner they keep the order given (chip order, the most urgent first). Empty corners are absent. */
export function groupByCorner(chips: readonly ChipId[]): CornerGroup[] {
  const out: CornerGroup[] = [];
  for (const corner of CORNERS) {
    const own = chips.filter((id) => CORNER[id] === corner);
    if (own.length > 0) out.push({ corner, chips: own });
  }
  return out;
}

/** The badges of a status: the top chip, then the others. */
export const badgeChips = (view: BusStatus): ChipId[] => (view.chip === null ? [] : [view.chip.id, ...view.more]);

/** True when the client has something to show on a badge overlay: a chip (miningActive included). A view with no chip has none, also when its frame is `attention`
 *  (combat engaged): the badge shows chips and a frame-only state has none (decided 2026-11-04), so it opens no overlay; the thumbnail's frame shows it. */
export const hasStatus = (view: BusStatus | null): boolean => view !== null && view.chip !== null;

export const DETAIL_MIN_WIDTH = 260; // below it no detail at all
export const DETAIL_ALONE_WIDTH = 420; // below it the detail needs its corner and its edge to itself

/** What one badge shows besides its icon. The word: the first badge of a corner. The detail: only the top chip's badge (the bus carries details for the top chip only),
 *  normal density, a width of 260 px or more, and below 420 px only while that badge is alone in its corner and the other corner of its edge is unused. */
export function labelFor(groups: readonly CornerGroup[], id: ChipId, top: ChipId, density: Density, width: number): { word: boolean; detail: boolean } {
  const g = groups.find((x) => x.chips.includes(id));
  if (g === undefined) return { word: false, detail: false };
  const word = g.chips[0] === id;
  if (id !== top || !word || density !== 'normal' || !Number.isFinite(width) || width < DETAIL_MIN_WIDTH) return { word, detail: false };
  if (width >= DETAIL_ALONE_WIDTH) return { word, detail: true };
  const edge: Corner[] = g.corner.startsWith('t') ? ['tl', 'tr'] : ['bl', 'br'];
  const edgeShared = groups.some((x) => x.corner !== g.corner && edge.includes(x.corner));
  return { word, detail: g.chips.length === 1 && !edgeShared };
}

/** Text size in px with the overlay width: 11 to 15, growing with the width (the board: clamp(11px, 7px + 1.5cqw, 15px)). A bad width reads as the smallest. */
export function fontPx(width: number): number {
  if (!Number.isFinite(width)) return 11;
  return Math.min(15, Math.max(11, 7 + 0.015 * width));
}

/** The accessible name of a badge: the top chip's accessible name (word and detail), the word for the others. */
export function badgeAria(view: BusStatus, id: ChipId, nowMs: number): string {
  return view.chip !== null && view.chip.id === id ? chipAria(view.chip, nowMs) : chipWord(id);
}
