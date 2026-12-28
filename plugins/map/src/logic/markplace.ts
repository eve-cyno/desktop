// Where a region link label ("Hophib / Aridia") stands on the stage, and how long the dashed line from its system runs. Pure geometry in screen px, y down.
// One label names both the neighbouring system and its region (as tried in the app on 2026-11-02, after the Rift map): the line leaves the system in the gate's direction and ends
// in a dot, the neighbour; the label stands just past that dot, on the line's prolongation, so the direction reads from the line and the label together. When that
// place is taken (a system's dot or name, a count badge, a stub's name, another label, a control of the map) the line grows along the same direction or the label
// turns round the dot, whichever costs less (CANDIDATES). A label never covers its own line, and never leaves the stage while some free place inside it exists;
// with none, it rather reaches past the stage's edge than covers a name or a dot.
// Measured on the real pack (test LK-all-regions): at fit and past label-min on 900 x 650 about 92 % of the labels find a free place; the rest are systems at the
// very edge of a panned view, whose gate leaves through that edge, and the densest regions at fit, where no gap between the dots is as tall as a label.
import type { Rect } from './thumbplace.js';

/** css px: the line's shortest length, the length of a stub drawn on the canvas (STUB_LEN in render/draw.ts). */
export const LINK_LEN = 24;
/** css px between the end dot's centre and the label. */
export const LINK_GAP = 4;
/** The lengths a line may take and the turns (degrees from the gate's direction, y down) of the label round the end dot. */
export const LINK_LENS: readonly number[] = [24, 30, 36, 42, 48, 54, 62, 70, 80, 90];
const TURNS = [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 105, -105, 120, -120, 135, -135];
/** A system at the stage's edge with its gate leaving outwards: the line is cut short so its end stays on the stage (tried last). */
const SHORT = 14;
/** Every place tried, cheapest first: 1 px more line costs as much as 2 degrees of turn, so a label rather turns 30 degrees than stands 15 px further out. */
const CANDIDATES: readonly (readonly [number, number])[] = [
  ...LINK_LENS.flatMap(l => TURNS.map(a => [l, a] as const)).sort((p, q) => (p[0] - LINK_LEN + Math.abs(p[1]) / 2) - (q[0] - LINK_LEN + Math.abs(q[1]) / 2) || Math.abs(p[1]) - Math.abs(q[1])),
  ...TURNS.map(a => [SHORT, a] as const),
];
const REACH = Math.max(...LINK_LENS) + LINK_GAP;
const EDGE = 2;   // css px a label keeps from the stage's border
const DOT_CLEAR = 3;   // css px round the end dot that nothing else may take

export interface LinkIn {
  /** The system on screen. */
  at: readonly [number, number];
  /** The neighbouring system on screen (any point in the gate's direction); null or the same point: the line goes up. */
  toward: readonly [number, number] | null;
  /** The label's size. */
  w: number; h: number;
}
export interface LinkOut {
  /** The line's length from the system's centre to the end dot, and the end dot. */
  len: number; ex: number; ey: number;
  /** The label's top-left corner. */
  x: number; y: number;
  /** False when no free place inside the stage was found: the label stands at the least crowded one, which may reach past the stage's edge (never more than half). */
  free: boolean;
}
/** What the labels keep clear of: `boxes` neither a label nor a line covers (dots, rings, badges, stub ends, controls); `names` a label never covers and a line crosses only
 *  when nothing better is free; `lines` (x1, y1, x2, y2, ...: the stubs) a label avoids when it can. */
export interface Room { boxes: readonly Rect[]; names?: readonly Rect[]; lines: readonly number[] }

const hit = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Whether the segment (x1, y1)-(x2, y2) runs through the box (Liang-Barsky). */
export function crosses(x1: number, y1: number, x2: number, y2: number, r: Rect): boolean {
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const edge = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  return edge(-dx, x1 - r.x) && edge(dx, r.x + r.w - x1) && edge(-dy, y1 - r.y) && edge(dy, r.y + r.h - y1) && t0 <= t1;
}

/** The unit direction from the system towards its neighbour; straight up when there is none. */
export function linkDir(it: Pick<LinkIn, 'at' | 'toward'>): [number, number] {
  const dx = it.toward ? it.toward[0] - it.at[0] : 0, dy = it.toward ? it.toward[1] - it.at[1] : 0, d = Math.hypot(dx, dy);
  return d > 0 ? [dx / d, dy / d] : [0, -1];
}

/** The label's box when it stands past the end (ex, ey) in the unit direction (vx, vy): the side of the box that faces the dot is LINK_GAP from it, the box slides
 *  along that side with the direction (straight on: the middle of the near side; diagonal: the near corner), so the dot is never under the label. */
export function labelBox(ex: number, ey: number, vx: number, vy: number, w: number, h: number): Rect {
  const m = Math.max(Math.abs(vx), Math.abs(vy));
  const cx = ex + vx * LINK_GAP + vx / m * w / 2, cy = ey + vy * LINK_GAP + vy / m * h / 2;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/**
 * Places the labels in order (an earlier one keeps its place). `room`: what is on the stage already; `width` x `height`: the stage.
 * Every line's first LINK_LEN px are known before any label is placed, so a label avoids another link's line as it avoids a stub.
 */
export function placeLinks(items: readonly LinkIn[], room: Room, width: number, height: number): LinkOut[] {
  const boxes: Rect[] = [...room.boxes], names = room.names ?? [], lines: number[] = [...room.lines];
  const dirs = items.map(linkDir);
  const base = lines.length;
  items.forEach((it, k) => lines.push(it.at[0], it.at[1], it.at[0] + dirs[k][0] * LINK_LEN, it.at[1] + dirs[k][1] * LINK_LEN));
  const out: LinkOut[] = [];
  items.forEach((it, k) => {
    const [ax, ay] = it.at, [dx, dy] = dirs[k], { w, h } = it;
    // only what the label or its line can reach is looked at
    const r = REACH + Math.hypot(w, h), near: Rect = { x: ax - r, y: ay - r, w: 2 * r, h: 2 * r };
    const nb = boxes.filter(t => hit(near, t)), nn = names.filter(t => hit(near, t)), nl: number[] = [];
    for (let q = 0; q < lines.length; q += 4) {
      if (q === base + k * 4) continue;   // its own line
      const x1 = lines[q], y1 = lines[q + 1], x2 = lines[q + 2], y2 = lines[q + 3];
      if (hit(near, { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) })) nl.push(x1, y1, x2, y2);
    }
    let pick: { len: number; b: Rect; s?: number } | null = null, fair: { len: number; b: Rect; n: number; s?: number } | null = null, least: { len: number; b: Rect; s: number } | null = null;
    for (const [len, deg] of CANDIDATES) {
      const ex = ax + dx * len, ey = ay + dy * len, a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      const b = labelBox(ex, ey, dx * c - dy * s, dx * s + dy * c, w, h);
      const off = w * h - overlap(b, { x: EDGE, y: EDGE, w: width - 2 * EDGE, h: height - 2 * EDGE });
      const inside = off <= 1e-6 && ex >= 0 && ey >= 0 && ex <= width && ey <= height;
      const pad: Rect = { x: b.x - 1, y: b.y - 1, w: w + 2, h: h + 2 };
      const ownLine = crosses(ax, ay, ex, ey, pad);
      // the part of the line past LINK_LEN is this link's own: it never runs through a dot, a badge or a label, and through a name only when nothing better is free
      const ext = len > LINK_LEN ? { x1: ax + dx * LINK_LEN, y1: ay + dy * LINK_LEN } : null;
      // the end dot, the neighbour, stands on no dot, and on a name only when nothing better is free (a line that leaves through its system's own name runs on past it)
      const dot: Rect = { x: ex - DOT_CLEAR, y: ey - DOT_CLEAR, w: 2 * DOT_CLEAR, h: 2 * DOT_CLEAR };
      let covered = 0, hard = ownLine, n = 0;
      for (const t of nb) {
        if (hit(pad, t)) { hard = true; covered += overlap(pad, t); }
        else if (hit(dot, t) || (ext && crosses(ext.x1, ext.y1, ex, ey, t))) { hard = true; covered += 20; }
      }
      for (const t of nn) {
        if (hit(pad, t)) { hard = true; covered += overlap(pad, t); }
        else if (hit(dot, t)) n += 2;   // the dot on a name: worse than a line through one, better than no place
        else if (ext && crosses(ext.x1, ext.y1, ex, ey, t)) n++;
      }
      for (let q = 0; q < nl.length; q += 4) if (crosses(nl[q], nl[q + 1], nl[q + 2], nl[q + 3], b)) n++;
      if (inside && !hard && n === 0) { pick = { len, b }; break; }
      if (inside && !hard && (!fair || n < fair.n)) fair = { len, b, n };
      // With no free place: the least covered. Covering a name or a dot costs more than reaching past the stage's edge (a system at the edge whose gate leaves
      // through it: its label is cut by the edge, as a name there is, and the user pans), but at least half the label stays on the stage.
      const score = covered * 3 + off + n * 20 + (ownLine ? 1000 : 0) + (off > w * h / 2 ? 1e6 : 0);
      if (!least || score < least.s) least = { len, b, s: score };
    }
    const got = pick ?? fair ?? least!;
    // a label more than half off the stage (no candidate kept half of it on) is moved inside
    const keep = got.s === undefined || got.s < 1e6;
    const x = keep ? got.b.x : Math.max(EDGE, Math.min(got.b.x, width - w - EDGE)), y = keep ? got.b.y : Math.max(EDGE, Math.min(got.b.y, height - h - EDGE));
    boxes.push({ x, y, w, h });
    if (got.len > LINK_LEN) lines.push(ax + dx * LINK_LEN, ay + dy * LINK_LEN, ax + dx * got.len, ay + dy * got.len);
    out.push({ len: got.len, ex: ax + dx * got.len, ey: ay + dy * got.len, x, y, free: !!(pick ?? fair) });
  });
  return out;
}
