// Where the character thumbnails stand on the map. Pure: screen rectangles in, screen rectangles out.
// A group of characters at one system is placed above the node first, then below, then left, then above and to the right; each try is checked against every taken
// rectangle (system labels, border marks, the thumbnails already placed) with a 5 px margin. Labels and marks never move. A group that fits nowhere is clamped
// into the stage at its first spot.
export interface Rect { x: number; y: number; w: number; h: number }
export interface PlaceIn { key: number; x: number; y: number; count: number; follow: boolean }
export interface Placed { key: number; rc: Rect; shown: number; rest: number; stem: string; dir: 'u' | 'd' | 'l' }

export const THUMB = 24;        // css px, the map thumbnail
export const STEP = 16;         // px between thumbnails of one group (they overlap)
export const MORE_W = 30;       // the "+N" button
export const SHOWN_MAX = 3;
const MARGIN = 5, EDGE = 4;

const hit = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Followed groups first, then top to bottom, left to right: the placement order and the keyboard order. */
export function placeThumbs(items: readonly PlaceIn[], taken: readonly Rect[], width: number, height: number): Placed[] {
  const order = [...items].sort((a, b) => Number(b.follow) - Number(a.follow) || a.y - b.y || a.x - b.x);
  const used: Rect[] = [...taken];
  const out: Placed[] = [];
  for (const it of order) {
    const shown = Math.min(SHOWN_MAX, it.count), rest = it.count - shown;
    const w = (shown - 1) * STEP + THUMB + (rest > 0 ? MORE_W : 0);
    const cand: [number, number, Placed['dir']][] = [[it.x - 12, it.y - 40, 'u'], [it.x - 12, it.y + 16, 'd'], [it.x - w - 12, it.y - 12, 'l'], [it.x + 14, it.y - 40, 'u']];
    let rc: Rect | null = null, dir: Placed['dir'] = 'u';
    for (const [x, y, d] of cand) {
      if (x < EDGE || y < EDGE || x + w > width - EDGE || y + THUMB > height - EDGE) continue;
      const probe: Rect = { x: x - MARGIN, y: y - MARGIN, w: w + 2 * MARGIN, h: THUMB + 2 * MARGIN };
      if (used.some(b => hit(probe, b))) continue;
      rc = { x, y, w, h: THUMB }; dir = d; break;
    }
    if (rc === null) rc = { x: Math.max(EDGE, Math.min(width - EDGE - w, cand[0][0])), y: Math.max(EDGE, cand[0][1]), w, h: THUMB };
    used.push(rc);
    const cx = Math.max(rc.x + THUMB / 2, Math.min(rc.x + w - THUMB / 2, it.x));
    let stem: string;
    if (dir === 'l') stem = `M${rc.x + w} ${rc.y + THUMB / 2}L${it.x - 5} ${it.y}`;
    else if (rc.y > it.y) stem = `M${cx} ${rc.y}L${it.x} ${it.y + 5}`;
    else stem = `M${cx} ${rc.y + THUMB}L${it.x} ${it.y - 5}`;
    out.push({ key: it.key, rc, shown, rest, stem, dir });
  }
  return out;
}
