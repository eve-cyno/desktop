// What stands around a system: one mark per reported enemy, a symbol of its class when the ship is known, a dot when it is not. Pure geometry, drawn by `drawOverlay`.
// The numbers, the symbols and their order come from the board plugins/map/design/board-dots-2026-11-01b.html.
import { SHIP_CLASSES } from '../contract/types.js';
import type { ShipClass } from '../contract/types.js';

export const DOT_R = 1.5, DOT_PITCH = 4, DOT_MAX = 24, DOT_GAP = 3;
export const SYM_PAD = 2, SYM_MAX = 8, SYM_GAP = 2, SYM_W = 1.25, LABEL_GAP_DEG = 50;
const LABEL_GAP = LABEL_GAP_DEG * Math.PI / 180;

/** As they stand on the board: points in px around the mark's centre, y down. `z` closes a path, `|` starts another. A cruiser is 8 px wide. */
export const SYMBOL_LINES: Readonly<Record<ShipClass, string>> = {
  dreadnought: 'z 0,-6.1 6.6,0.8 6.6,3.4 2.1,3.4 0,6.1 -2.1,3.4 -6.6,3.4 -6.6,0.8',
  carrier: 'z 0,-6.6 5.7,0 0,6.6 -5.7,0',
  battleship: 'z -4,4.8 -4,-0.5 0,-4.8 4,-0.5 4,4.8 0,0.5',
  battlecruiser: 'z -3.8,2.7 -3.8,-0.3 0,-4.3 3.8,-0.3 3.8,2.7 | -4,4.3 4,4.3',
  cruiser: 'z -4,3.5 -4,0.6 0,-3.5 4,0.6 4,3.5',
  destroyer: 'z -3.8,1.1 0,-2.6 3.8,1.1 | -4.1,2.6 4.1,2.6',
  frigate: 'z -3.8,1.9 0,-1.9 3.8,1.9',
  corvette: '-3.7,1.7 0,-1.7 3.7,1.7',
  shuttle: '-6.3,1.8 -3.1,1.8 0,-1.8 3.1,1.8 6.3,1.8',
  freighter: 'z -6.1,2.6 -6.1,-4.1 -3.9,-6.7 3.9,-6.7 6.1,-4.1 6.1,2.6 3.5,-0.5 -3.5,-0.5 | z -5,4.2 -2.7,1.7 2.7,1.7 5,4.2 2.7,6.7 -2.7,6.7',
  industrialcommand: 'z -6.1,4.6 -6.1,-1.8 -3.7,-4.6 3.7,-4.6 6.1,-1.8 6.1,4.6 3.1,1.3 -3.1,1.3',
  hauler: 'z -5.2,2.5 -5.2,-1.6 -2.7,-4.4 2.7,-4.4 5.2,-1.6 5.2,2.5 | -5.2,4.4 5.2,4.4',
  mining: 'z -5.1,3.4 -5.1,-0.6 -2.7,-3.4 2.7,-3.4 5.1,-0.6 5.1,3.4',
};

interface SymbolPath { closed: boolean; pts: readonly (readonly [number, number])[] }
interface ShipSymbol { paths: readonly SymbolPath[]; size: number }

function parseSymbol(line: string): ShipSymbol {
  const paths = line.split(' | ').map((part): SymbolPath => {
    const words = part.split(' '), closed = words[0] === 'z';
    return { closed, pts: (closed ? words.slice(1) : words).map(w => { const [x, y] = w.split(',').map(Number); return [x, y] as const; }) };
  });
  const all = paths.flatMap(p => p.pts), xs = all.map(q => q[0]), ys = all.map(q => q[1]);
  return { paths, size: Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) };
}
const SYMBOLS = Object.fromEntries(SHIP_CLASSES.map(c => [c, parseSymbol(SYMBOL_LINES[c])])) as Record<ShipClass, ShipSymbol>;

export const symbolSize = (c: ShipClass): number => SYMBOLS[c].size;

/** A class, or null for a dot. */
export type Mark = ShipClass | null;
export interface PlacedMark { mark: Mark; x: number; y: number }   // x, y from the system's node

/** The heaviest ships first, as symbols up to SYM_MAX, then dots, DOT_MAX marks at most. The badge carries the rest. */
export function marksOf(enemies: number, classes?: ReadonlyMap<ShipClass, number>): Mark[] {
  const marks: Mark[] = [], total = Math.min(enemies, DOT_MAX), symbols = Math.min(total, SYM_MAX);
  if (classes) for (const c of SHIP_CLASSES) for (let n = classes.get(c) ?? 0; n > 0 && marks.length < symbols; n--) marks.push(c);
  while (marks.length < total) marks.push(null);
  return marks;
}

const pitch = (m: Mark): number => (m === null ? DOT_PITCH : SYMBOLS[m].size + SYM_PAD);

/** The circle the marks sit on and their places, clockwise from 12 o'clock. It clears the marker ring of radius `rr` and grows with what is on it. With `named` it keeps the name's place around 3 o'clock free. */
export function placeMarks(rr: number, marks: readonly Mark[], named: boolean): { r: number; at: PlacedMark[] } {
  let arc = 0, big = 0;
  for (const m of marks) { arc += pitch(m); if (m !== null) big = Math.max(big, SYMBOLS[m].size); }
  const free = 2 * Math.PI - (named ? LABEL_GAP : 0);
  const r = Math.max(big > 0 ? rr + SYM_GAP + big / 2 : rr + DOT_GAP, arc / free);
  const stretch = free / arc, first = pitch(marks[0]), at: PlacedMark[] = [];
  let walked = 0;
  for (const mark of marks) {
    const p = pitch(mark);
    let a = -Math.PI / 2 + (walked + p / 2 - first / 2) * stretch;
    if (named && a > -LABEL_GAP / 2) a += LABEL_GAP;
    at.push({ mark, x: r * Math.cos(a), y: r * Math.sin(a) });
    walked += p;
  }
  return { r, at };
}

/** Adds the class's outline to the current path. */
export function traceSymbol(ctx: CanvasRenderingContext2D, c: ShipClass, x: number, y: number): void {
  for (const p of SYMBOLS[c].paths) {
    p.pts.forEach(([px, py], k) => { if (k === 0) ctx.moveTo(x + px, y + py); else ctx.lineTo(x + px, y + py); });
    if (p.closed) ctx.closePath();
  }
}

// The follow ring (board desktop-motion.html 1112-1122): one ring leaves the follow brackets, radius 16 to 42 px on a cubic ease-out, alpha 0.85 to 0, over 480 ms (--dur-cue).
export const RING_MS = 480, RING_R0 = 16, RING_R1 = 42, RING_ALPHA = 0.85;
/** The ring at progress `k` (0 to 1, clamped): its radius in px and its alpha. */
export function ringAt(k: number): { r: number; a: number } {
  const t = Math.max(0, Math.min(1, k)), o = 1 - (1 - t) ** 3;
  return { r: RING_R0 + o * (RING_R1 - RING_R0), a: RING_ALPHA * (1 - t) };
}
