// Drawing: pure functions of (universe, scene, camera, style) onto a 2D context. `drawStatic` is the expensive layer (gates, stubs, nodes, labels) and is cached by the
// engine; `drawOverlay` is the cheap per-frame layer on top. The context transform is set here (css pixels, scaled by the camera's dpr), the caller owns the backing store.
import type { ShipClass } from '../contract/types.js';
import type { StoredAreas } from '../logic/layers.js';
import { band } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import { isDrawable, toScreen } from './camera.js';
import type { Camera } from './camera.js';
import { AREA, drawAreas, shadedSet } from './areas.js';
import { dotsVisible, labelsVisible } from './lod.js';
import { DOT_R, SYM_W, marksOf, placeMarks, symbolSize, traceSymbol } from './marks.js';
import type { PlacedMark } from './marks.js';
import { dotRadius, secToken } from './style.js';
import type { MapStyle } from './style.js';
import { sceneHas } from './views.js';
import type { Scene } from './views.js';

/** What rides on the map: a ring and count badge per system in `badges`, the consumers' routes, the user's own route, and the hover ring. */
export interface Overlay { badges: Map<number, number>; routes: number[][]; userRoute: number[] | null; hover: number;
  /** For the user's route: whether hop k (userRoute[k] to userRoute[k + 1]) is a jump bridge; drawn dashed in --map-jb. */
  userBridges?: readonly boolean[] | null;
  /** Reported enemies per system: the sum of `count ?? 1` of the shown `hostile` markers. A system here also has a ring from `badges`. */
  dots?: Map<number, number>;
  /** The known ships among them, per class. Never more in a system than `dots` says. */
  classes?: Map<number, Map<ShipClass, number>>,
  /** The followed character's system: four corner brackets. paused: dashed, offline: dotted. */
  follow?: { idx: number; state: 'online' | 'paused' | 'offline' } | null,
  /** The user's jump bridge network (the setting `jumpBridges`): a dashed arc in --map-jb for each bridge whose two ends this scene shows. */
  bridges?: readonly (readonly [number, number])[] | null;
  /** The areas of the shown sub-layers, in layer-panel order (system scope only): shaded under the gates by the static layer (render/areas.ts). Hidden sub-layers are not in the list. */
  areas?: readonly StoredAreas[];
  /** For the user's route: whether hop k is a wormhole hop (a Thera or Turnur leg); drawn dashed 6/4 in the route colour. */
  userWormholes?: readonly boolean[] | null;
  /** The usable wormhole connections of the shown sources (board map-connections, frame 1). */
  connections?: OverlayConnections | null,
  /** Systems a route goes around (the avoid list, and Zarzakh while its switch is off): a ring with one diagonal bar. */
  barred?: readonly number[] }

/** Exits (a badge "Thera XL" or "Turnur L \u00b7 EOL"), lines exit to the Turnur hub, the Turnur hub itself (a diamond) and the Thera jumps of the user's route (exit to exit, "via Thera"). */
export interface OverlayConnections {
  exits: readonly { idx: number; hub: 'thera' | 'turnur'; size: string; eol: boolean }[];
  lines: readonly { a: number; b: number; eol: boolean }[];
  turnur: number | null;
  vias: readonly (readonly [number, number])[];
}

// A gate that leaves the scene is a dashed line towards its neighbour that ends in a small dot, the neighbour (tried 2026-11-02, after the Rift map; the board
// drew a 14 px solid stub). A stub that a region link label names (`linked`, render/engine.ts setLinks) is drawn by the overlay instead, as long as its label needs.
export const STUB_LEN = 24;      // css px from the system's centre to the end dot (LINK_LEN in logic/markplace.ts)
export const STUB_DASH: readonly number[] = [4, 3];
export const STUB_DOT_R = 2;
/** The key of the stub from system `here` to system `there` in a `linked` set. */
export const stubKey = (here: number, there: number): number => here * 0x10000 + there;
const NO_LINKS: ReadonlySet<number> = new Set();
const NO_AREAS: readonly StoredAreas[] = [];
/** A region link drawn by the overlay: the stub from `here` towards `there`, `len` css px from the centre of `here` to its end dot. */
export interface Link { here: number; there: number; len: number }
export const DISC_R = 10;        // css px radius of a Distance node (it shows its jump count)
const CULL = 24;                 // css px beyond the pane that are still drawn
const MARK_CULL = 48;            // the same for a system: its marks reach about 41 px from the node

const BAND_TOKEN = { high: '--map-node-high', low: '--map-node-low', null: '--map-node-null' } as const;

export const nodeRadius = (s: Scene, st: MapStyle): number => (s.jumps ? DISC_R : st.nodeR);
/** The radius the dot is drawn with now (rings and the hover ring keep `nodeRadius`). */
export const dotRadiusNow = (s: Scene, c: Camera, st: MapStyle): number => (s.jumps ? DISC_R : dotRadius(s.medianNN * c.scale, st.nodeR));
const inView = (c: Camera, x: number, y: number, margin = CULL): boolean => x >= -margin && y >= -margin && x <= c.width + margin && y <= c.height + margin;

export function drawStatic(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, linked: ReadonlySet<number> = NO_LINKS, areas: readonly StoredAreas[] = NO_AREAS): void {
  const col = st.colors;
  ctx.setTransform(c.dpr, 0, 0, c.dpr, 0, 0);
  ctx.fillStyle = col['--map-ground'];
  ctx.fillRect(0, 0, c.width, c.height);
  if (!isDrawable(c) || s.nodes.length === 0) return;
  const labels = labelsVisible(s, c.scale, st.labelMin);

  // Areas: under the gates, stubs and nodes (board-map-areas: ground, areas, gate lines, routes, nodes, ...).
  drawAreas(ctx, u, s, c, st, areas);

  // Gates: one path. A gate with both ends beyond the same side of the pane is skipped.
  ctx.beginPath();
  for (let k = 0; k < s.edges.length; k += 2) {
    const [ax, ay] = toScreen(c, u.x2[s.edges[k]], u.y2[s.edges[k]]), [bx, by] = toScreen(c, u.x2[s.edges[k + 1]], u.y2[s.edges[k + 1]]);
    if ((ax < -CULL && bx < -CULL) || (ay < -CULL && by < -CULL) || (ax > c.width + CULL && bx > c.width + CULL) || (ay > c.height + CULL && by > c.height + CULL)) continue;
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
  }
  ctx.strokeStyle = col['--map-gate']; ctx.lineWidth = st.gateW; ctx.lineJoin = 'round'; ctx.stroke();

  // Stubs: a gate that leaves the scene is a dashed line towards its neighbour ending in a dot, with the neighbour's name when labels are on.
  const r = dotRadiusNow(s, c, st);   // the dot; rings and the hover ring keep nodeRadius (they must stay readable around a small dot)
  if (s.stubs.length) {
    const lay = layoutStubs(ctx, u, s, c, st, r, labels, linked);
    ctx.save(); ctx.setLineDash(STUB_DASH as number[]);   // the dash must not reach the name halos below
    ctx.beginPath();
    for (let k = 0; k < lay.segs.length; k += 4) { ctx.moveTo(lay.segs[k], lay.segs[k + 1]); ctx.lineTo(lay.segs[k + 2], lay.segs[k + 3]); }
    ctx.strokeStyle = col['--map-stub']; ctx.stroke();
    ctx.restore();
    if (lay.segs.length) {
      ctx.beginPath();
      for (let k = 0; k < lay.segs.length; k += 4) { const ex = lay.segs[k + 2], ey = lay.segs[k + 3]; ctx.moveTo(ex + STUB_DOT_R, ey); ctx.arc(ex, ey, STUB_DOT_R, 0, Math.PI * 2); }
      ctx.fillStyle = col['--map-stub']; ctx.fill();
    }
    if (lay.names.length) {
      ctx.font = `${st.labelSize}px ${st.font}`; ctx.textBaseline = 'middle'; ctx.fillStyle = col['--map-stub'];
      ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = col['--map-label-halo'];
      for (const { n, x, y } of lay.names) { ctx.strokeText(n, x, y); ctx.fillText(n, x, y); }
    }
  }

  // Nodes: one path per colour (band below label-min, display security at or above it).
  const buckets = new Map<string, number[]>();
  const shaded = areas.length ? shadedSet(u, areas) : null;
  if (shaded?.size) {   // a node inside an area gets a ring of area-halo px in the ground colour, so a red null-sec node stays visible on a heat disc
    ctx.beginPath();
    for (const i of shaded) {
      if (!sceneHas(s, i)) continue;
      const [x, y] = toScreen(c, u.x2[i], u.y2[i]);
      if (inView(c, x, y)) { ctx.moveTo(x + r + AREA.halo, y); ctx.arc(x, y, r + AREA.halo, 0, Math.PI * 2); }
    }
    ctx.fillStyle = col['--map-ground']; ctx.fill();
  }
  for (let k = 0; k < s.nodes.length; k++) {
    const i = s.nodes[k];
    const [x, y] = toScreen(c, u.x2[i], u.y2[i]);
    if (!inView(c, x, y)) continue;
    const token = labels ? secToken(u.security[i]) : BAND_TOKEN[band(u.security[i])];
    const list = buckets.get(token);
    if (list) list.push(i); else buckets.set(token, [i]);
  }
  for (const [token, list] of buckets) {
    ctx.beginPath();
    for (const i of list) { const [x, y] = toScreen(c, u.x2[i], u.y2[i]); ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
    ctx.fillStyle = col[token]; ctx.fill();
  }

  // Distance discs show the jump count; names go beside the node when labels are on.
  if (s.jumps || labels) {
    ctx.font = `${st.labelSize}px ${st.font}`; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    for (const list of buckets.values()) {
      for (const i of list) {
        const [x, y] = toScreen(c, u.x2[i], u.y2[i]);
        if (s.jumps) {
          ctx.textAlign = 'center'; ctx.fillStyle = col['--map-label-halo'];
          ctx.fillText(String(s.jumps.get(i) ?? ''), x, y + 0.5);
        }
        if (labels) {
          ctx.textAlign = 'left';
          ctx.lineWidth = 3; ctx.strokeStyle = col['--map-label-halo']; ctx.strokeText(u.names[i], x + r + 4, y + nameDy(st.labelSize));
          ctx.fillStyle = col['--map-label']; ctx.fillText(u.names[i], x + r + 4, y + nameDy(st.labelSize));
        }
      }
    }
    ctx.textAlign = 'left';
  }
}

/** A node's name sits right of the node and below its centre line, so a gate leaving east does not run through it and the marker ring (radius node-r + RING_GAP) is not under the first letters. Seen in the app 2026-11-01. */
export const nameDy = (labelSize: number): number => Math.round(labelSize * 0.65);
type Box = [number, number, number, number];
const hits = (a: Box, b: Box): boolean => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
function textWidth(ctx: CanvasRenderingContext2D, text: string, size: number): number {
  const m = typeof ctx.measureText === 'function' ? ctx.measureText(text) : null;
  return m && Number.isFinite(m.width) && m.width > 0 ? m.width : text.length * size * 0.56;
}
/** The stubs of a scene on screen that the canvas draws (not the `linked` ones): their segments (from the edge of the system's dot to the end dot: sx, sy, ex, ey, ...)
 *  and the neighbour names that fit (a name never sits on a node's name or on another stub's name). `nodeNames`: the node name boxes, when the caller has them. */
function layoutStubs(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, r: number, labels: boolean, linked: ReadonlySet<number>, nodeNames?: Box[]): { segs: number[]; names: { n: string; x: number; y: number; b: Box }[] } {
  const segs: number[] = [], names: { n: string; x: number; y: number; b: Box }[] = [];
  const taken: Box[] = labels ? [...(nodeNames ?? nodeNameBoxes(ctx, u, s, c, st, r))] : [];
  for (let k = 0; k < s.stubs.length; k += 2) {
    if (linked.size && linked.has(stubKey(s.stubs[k], s.stubs[k + 1]))) continue;
    const [ax, ay] = toScreen(c, u.x2[s.stubs[k]], u.y2[s.stubs[k]]), [bx, by] = toScreen(c, u.x2[s.stubs[k + 1]], u.y2[s.stubs[k + 1]]);
    if (!inView(c, ax, ay)) continue;
    const d = Math.hypot(bx - ax, by - ay);
    if (!(d > 0)) continue;
    const ux = (bx - ax) / d, uy = (by - ay) / d, ex = ax + ux * STUB_LEN, ey = ay + uy * STUB_LEN;
    segs.push(ax + ux * (r + 1), ay + uy * (r + 1), ex, ey);
    if (labels) {
      // The neighbour's name sits right of the end dot; when that place is taken (often by the system's own name, for a stub that leaves downwards)
      // it moves one line away from the system, then to the left of the end, so it is shown rather than dropped.
      const n = u.names[s.stubs[k + 1]], w = textWidth(ctx, n, st.labelSize), lh = st.labelSize * 1.2, away = by >= ay ? 1 : -1, g = STUB_DOT_R + 3;
      const tries: [number, number][] = [[ex + g, ey], [ex + g, ey + away * lh], [ex - g - w, ey], [ex - g - w, ey + away * lh]];
      for (const [bx0, cy] of tries) {
        const b: Box = [bx0, cy - st.labelSize * 0.6, w, lh];
        if (taken.some(t => hits(b, t))) continue;
        taken.push(b); names.push({ n, x: bx0, y: cy, b });
        break;
      }
    }
  }
  return { segs, names };
}

/** The boxes of the neighbour names the canvas stubs show now (a linked stub's name is in its label). */
export function stubNameBoxes(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, r: number, linked: ReadonlySet<number> = NO_LINKS): Box[] {
  return layoutStubs(ctx, u, s, c, st, r, true, linked).names.map(x => x.b);
}

export interface LinkRoom { boxes: Box[]; names: Box[]; lines: number[]; /** whether names are drawn at this scale */ labels: boolean }
/**
 * What a region link label keeps clear of, on screen now (css px, canvas origin): `boxes`, the dot of every system in view, the canvas stubs' end dots, the marker
 * rings with their count badges and the marks round them, and the follow mark; `names`, the node names and the canvas stubs' names (while labels are on);
 * `lines`, the canvas stubs (x1, y1, x2, y2, ...); `labels`, whether names are drawn at this scale. logic/markplace.ts says how each kind is kept clear of.
 */
export function linkRoom(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, ov: Overlay | null, linked: ReadonlySet<number>): LinkRoom {
  const boxes: Box[] = [];
  if (!isDrawable(c) || s.nodes.length === 0) return { boxes, names: [], lines: [], labels: false };
  const labels = labelsVisible(s, c.scale, st.labelMin), r = dotRadiusNow(s, c, st), rr = nodeRadius(s, st) + RING_GAP, rd = r + 2;
  for (let k = 0; k < s.nodes.length; k++) {
    const i = s.nodes[k], [x, y] = toScreen(c, u.x2[i], u.y2[i]);
    if (inView(c, x, y)) boxes.push([x - rd, y - rd, 2 * rd, 2 * rd]);   // the dot; a marker ring is added below, with the overlay
  }
  const nodeNames = labels ? nodeNameBoxes(ctx, u, s, c, st, r) : [];
  const lay = layoutStubs(ctx, u, s, c, st, r, labels, linked, nodeNames);
  const names = [...nodeNames, ...lay.names.map(x => x.b)];
  for (let k = 0; k < lay.segs.length; k += 4) boxes.push([lay.segs[k + 2] - STUB_DOT_R - 1, lay.segs[k + 3] - STUB_DOT_R - 1, 2 * STUB_DOT_R + 2, 2 * STUB_DOT_R + 2]);
  if (ov) {
    // The overlay's own marks: the count badge stands at the top right of the ring (or of the marks round it), as drawOverlay draws it.
    const dots = ov.dots && dotsVisible(s.medianNN, c.scale, rr - RING_GAP) ? ov.dots : null;
    for (const [i, n] of ov.badges) {
      if (!sceneHas(s, i)) continue;
      const [x, y] = toScreen(c, u.x2[i], u.y2[i]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !inView(c, x, y, MARK_CULL)) continue;
      const enemies = dots?.get(i) ?? 0, q = enemies > 0 ? placeMarks(rr, marksOf(enemies, ov.classes?.get(i)), labels) : null;
      const R = q ? Math.max(rr, ...q.at.map(m => Math.hypot(m.x, m.y) + (m.mark === null ? DOT_R : symbolSize(m.mark) / 2))) : rr + st.ringW / 2;
      boxes.push([x - R, y - R, 2 * R, 2 * R]);   // the marker ring, or the marks round it
      if (n > 0) { const br = q ? q.r : rr, w = Math.max(14, String(n).length * 7 + 8); boxes.push([x + br - 1, y - br - 9, w, 13]); }
    }
    if (ov.follow && sceneHas(s, ov.follow.idx)) { const [x, y] = toScreen(c, u.x2[ov.follow.idx], u.y2[ov.follow.idx]); boxes.push([x - FOLLOW_R - 1, y - FOLLOW_R - 1, 2 * FOLLOW_R + 2, 2 * FOLLOW_R + 2]); }
  }
  return { boxes, names, lines: lay.segs, labels };
}

/** The region links: each a dashed line from the edge of its system's dot towards the neighbour, `len` px from the centre, ending in a dot; as the canvas stubs. */
function drawLinks(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, links: readonly Link[]): void {
  const r = dotRadiusNow(s, c, st), ends: number[] = [], segs: number[] = [];
  for (const l of links) {
    if (!sceneHas(s, l.here)) continue;
    const [ax, ay] = toScreen(c, u.x2[l.here], u.y2[l.here]), [bx, by] = toScreen(c, u.x2[l.there], u.y2[l.there]), d = Math.hypot(bx - ax, by - ay);
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !inView(c, ax, ay, l.len + CULL)) continue;
    const ux = d > 0 ? (bx - ax) / d : 0, uy = d > 0 ? (by - ay) / d : -1;
    segs.push(ax + ux * (r + 1), ay + uy * (r + 1), ax + ux * l.len, ay + uy * l.len);
    ends.push(ax + ux * l.len, ay + uy * l.len);
  }
  if (!segs.length) return;
  ctx.save();
  // The overlay is above the names, a canvas stub is below them (their halo cuts it): a line leaves out the names near it, so a gate that leaves through its
  // system's own name passes under it as every gate does.
  if (labelsVisible(s, c.scale, st.labelMin)) {
    ctx.font = `${st.labelSize}px ${st.font}`;
    ctx.beginPath(); ctx.rect(-CULL, -CULL, c.width + 2 * CULL, c.height + 2 * CULL);
    const reach = Math.max(...links.map(l => l.len)) + 2 * CULL;
    for (let k = 0; k < s.nodes.length; k++) {
      const i = s.nodes[k], [x, y] = toScreen(c, u.x2[i], u.y2[i]);
      if (!inView(c, x, y)) continue;
      let near = false;
      for (let q = 0; q < segs.length && !near; q += 4) near = Math.abs(x - segs[q]) < reach + 80 && Math.abs(y - segs[q + 1]) < reach;
      if (near) ctx.rect(x + r + 4 - 1, y + nameDy(st.labelSize) - st.labelSize * 0.6 - 1, textWidth(ctx, u.names[i], st.labelSize) + 2, st.labelSize * 1.2 + 2);
    }
    ctx.clip('evenodd');
  }
  ctx.setLineDash(STUB_DASH as number[]); ctx.lineWidth = st.gateW; ctx.strokeStyle = st.colors['--map-stub'];
  ctx.beginPath();
  for (let q = 0; q < segs.length; q += 4) { ctx.moveTo(segs[q], segs[q + 1]); ctx.lineTo(segs[q + 2], segs[q + 3]); }
  ctx.stroke();
  ctx.restore();
  if (ends.length) {
    ctx.beginPath();
    for (let k = 0; k < ends.length; k += 2) { ctx.moveTo(ends[k] + STUB_DOT_R, ends[k + 1]); ctx.arc(ends[k], ends[k + 1], STUB_DOT_R, 0, Math.PI * 2); }
    ctx.fillStyle = st.colors['--map-stub']; ctx.fill();
  }
}

/** The boxes of the node names in view, as drawn below. */
export function nodeNameBoxes(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, r: number): Box[] {
  ctx.font = `${st.labelSize}px ${st.font}`;
  const out: Box[] = [];
  for (let k = 0; k < s.nodes.length; k++) {
    const i = s.nodes[k], [x, y] = toScreen(c, u.x2[i], u.y2[i]);
    if (!inView(c, x, y)) continue;
    out.push([x + r + 4, y + nameDy(st.labelSize) - st.labelSize * 0.6, textWidth(ctx, u.names[i], st.labelSize), st.labelSize * 1.2]);
  }
  return out;
}
const RING_GAP = 4;              // css px between a node and its marker ring
const ROUTE_W = 2.5, USER_ROUTE_W = 3.5, DASH = [7, 5], JB_DASH = [6, 5], WH_DASH = [6, 4], VIA_DASH = [5, 4], CONN_W = 1.5, CONN_EOL_W = 2.5;

function drawRoute(ctx: CanvasRenderingContext2D, u: Universe, c: Camera, idxs: number[], color: string, width: number, dash: number[]): void {
  ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.setLineDash(dash); ctx.beginPath();
  let pen = false;
  for (const i of idxs) {
    const [x, y] = toScreen(c, u.x2[i], u.y2[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) { pen = false; continue; }
    if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
  }
  ctx.stroke(); ctx.restore();
}

/** One bridge as an arc between its systems; ordered by index, so the arc bends to the same side whichever way a route crosses it. False when an end is off the pane's maths. */
function bridgeArc(ctx: CanvasRenderingContext2D, u: Universe, c: Camera, x: number, y: number): boolean {
  const a = Math.min(x, y), b = Math.max(x, y);
  const [ax, ay] = toScreen(c, u.x2[a], u.y2[a]), [bx, by] = toScreen(c, u.x2[b], u.y2[b]);
  if (!Number.isFinite(ax + ay + bx + by)) return false;
  const dx = bx - ax, dy = by - ay;
  ctx.moveTo(ax, ay); ctx.quadraticCurveTo((ax + bx) / 2 - dy * BRIDGE_BEND, (ay + by) / 2 + dx * BRIDGE_BEND, bx, by);
  return true;
}
const hopKey = (a: number, b: number): number => Math.min(a, b) * 0x10000 + Math.max(a, b);

/** The user's route with bridge hops: the gate hops as one solid path, each bridge hop on its own arc (the one the network shows) dashed in the route colour, both at the route width. */
function drawUserRoute(ctx: CanvasRenderingContext2D, u: Universe, c: Camera, idxs: number[], hops: readonly boolean[], col: Record<string, string>, wormholes: readonly boolean[] = []): void {
  const pts = idxs.map(i => toScreen(c, u.x2[i], u.y2[i]));
  const ok = (k: number): boolean => Number.isFinite(pts[k][0]) && Number.isFinite(pts[k][1]);
  const kindOf = (k: number): 'gate' | 'bridge' | 'wh' => (wormholes[k] === true ? 'wh' : hops[k] === true ? 'bridge' : 'gate');
  for (const kind of ['gate', 'bridge', 'wh'] as const) {
    const bridge = kind === 'bridge';
    if (kind !== 'gate' && !idxs.some((_, k) => k + 1 < idxs.length && kindOf(k) === kind)) continue;
    ctx.save(); ctx.strokeStyle = col['--map-route-user']; ctx.lineWidth = USER_ROUTE_W; ctx.lineJoin = 'round'; ctx.setLineDash(bridge ? JB_DASH : kind === 'wh' ? WH_DASH : []); ctx.beginPath();
    let pen = false;
    for (let k = 0; k + 1 < idxs.length; k++) {
      if (kindOf(k) !== kind || !ok(k) || !ok(k + 1)) { pen = false; continue; }
      if (bridge) { bridgeArc(ctx, u, c, idxs[k], idxs[k + 1]); continue; }
      if (!pen) ctx.moveTo(pts[k][0], pts[k][1]);
      ctx.lineTo(pts[k + 1][0], pts[k + 1][1]); pen = true;
    }
    ctx.stroke(); ctx.restore();
  }
}

/** Wormhole connections, as the board draws them: exit to hub lines (the hub's colour, EOL in warn and heavier), Thera jumps exit to exit dashed and labelled, the Turnur diamond and the exit badges. */
function drawConnections(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, cn: OverlayConnections): void {
  const cc = st.connColors, ground = st.colors['--map-ground'];
  const at = (i: number): [number, number] | null => {
    if (!sceneHas(s, i)) return null;
    const [x, y] = toScreen(c, u.x2[i], u.y2[i]);
    return Number.isFinite(x) && Number.isFinite(y) && inView(c, x, y, MARK_CULL) ? [x, y] : null;
  };
  const both = (a: number, b: number): [[number, number], [number, number]] | null => {
    if (!sceneHas(s, a) || !sceneHas(s, b)) return null;
    const [ax, ay] = toScreen(c, u.x2[a], u.y2[a]), [bx, by] = toScreen(c, u.x2[b], u.y2[b]);
    return Number.isFinite(ax + ay + bx + by) ? [[ax, ay], [bx, by]] : null;
  };
  const lines = cn.lines.filter(l => both(l.a, l.b)), vias = cn.vias.filter(([a, b]) => both(a, b)), exits = cn.exits.filter(e => at(e.idx)), turnur = cn.turnur !== null && at(cn.turnur) ? cn.turnur : null;
  if (!lines.length && !vias.length && !exits.length && turnur === null) return;   // nothing the scene shows: no state changes at all
  ctx.save(); ctx.lineCap = 'round';
  for (const eol of [false, true]) {
    ctx.strokeStyle = eol ? cc['--map-warn'] : cc['--map-conn-hub']; ctx.lineWidth = eol ? CONN_EOL_W : CONN_W; ctx.setLineDash([]); ctx.beginPath();
    for (const l of lines) { const p = l.eol === eol ? both(l.a, l.b) : null; if (p) { ctx.moveTo(p[0][0], p[0][1]); ctx.lineTo(p[1][0], p[1][1]); } }
    ctx.stroke();
  }
  ctx.strokeStyle = cc['--map-conn']; ctx.lineWidth = CONN_W; ctx.setLineDash(VIA_DASH); ctx.beginPath();
  const labels: [number, number][] = [];
  for (const [a, b] of vias) { const p = both(a, b); if (p) { ctx.moveTo(p[0][0], p[0][1]); ctx.lineTo(p[1][0], p[1][1]); labels.push([(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2]); } }
  ctx.stroke(); ctx.setLineDash([]);
  ctx.font = `600 11px ${st.font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = cc['--map-conn'];
  for (const [x, y] of labels) ctx.fillText('via Thera', x, y - 5);
  if (turnur !== null) {
    const p = at(turnur);
    if (p) {
      const [x, y] = p;
      ctx.beginPath(); ctx.moveTo(x, y - 9); ctx.lineTo(x + 9, y); ctx.lineTo(x, y + 9); ctx.lineTo(x - 9, y); ctx.closePath();
      ctx.fillStyle = ground; ctx.fill(); ctx.strokeStyle = cc['--map-conn-hub']; ctx.lineWidth = 2; ctx.stroke();
      ctx.font = `600 12px ${st.font}`; ctx.fillStyle = cc['--map-conn-hub']; ctx.fillText('Turnur', x, y - 13);
    }
  }
  ctx.font = `600 10px ${st.font}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineWidth = 1;
  for (const e of exits) {
    const p = at(e.idx); if (!p) continue;
    const t = `${e.hub === 'thera' ? 'Thera' : 'Turnur'} ${e.size}${e.eol ? ' \u00b7 EOL' : ''}`, w = ctx.measureText(t).width + 8, bx = p[0] + 8, by = p[1] + 4;
    ctx.beginPath(); ctx.roundRect(bx, by, w, 14, 3); ctx.fillStyle = ground; ctx.fill();
    ctx.strokeStyle = e.eol ? cc['--map-warn'] : cc['--map-conn-hub']; ctx.stroke();
    ctx.fillStyle = e.eol ? cc['--map-warn-text'] : cc['--map-conn-hub']; ctx.fillText(t, bx + 4, by + 8);
  }
  ctx.restore();
}

export const FOLLOW_R = 13, FOLLOW_ARM = 8, FOLLOW_W = 2;
const BRIDGE_W = 1.5, BRIDGE_DASH = [7, 5], BRIDGE_BEND = 0.18, BRIDGE_ALPHA = 0.85;
/** The user's jump bridges: one dashed arc per bridge whose two ends the scene shows (a bridge to a system the view leaves out is not drawn). A bridge the user's route crosses (`skip`) is left out: the route draws it, heavier and in its own colour, on the same arc. */
function drawBridges(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, edges: readonly (readonly [number, number])[], color: string, skip: ReadonlySet<number>): void {
  ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = BRIDGE_W; ctx.globalAlpha = BRIDGE_ALPHA; ctx.setLineDash(BRIDGE_DASH); ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [a, b] of edges) {
    if (!sceneHas(s, a) || !sceneHas(s, b) || skip.has(hopKey(a, b))) continue;
    const [ax, ay] = toScreen(c, u.x2[a], u.y2[a]), [bx, by] = toScreen(c, u.x2[b], u.y2[b]);
    if ((ax < -CULL && bx < -CULL) || (ay < -CULL && by < -CULL) || (ax > c.width + CULL && bx > c.width + CULL) || (ay > c.height + CULL && by > c.height + CULL)) continue;
    bridgeArc(ctx, u, c, a, b);
  }
  ctx.stroke(); ctx.restore();
}

/** The jump bridge network of `ov` (`ov.bridges`), minus the bridges the user's route crosses. 2000 dashed arcs cost tens of ms per frame, so the engine draws it with the static layer. */
export function drawBridgeNet(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, ov: Pick<Overlay, 'bridges' | 'userRoute' | 'userBridges'>): void {
  if (!ov.bridges?.length || !s.nodes.length || !isDrawable(c)) return;
  ctx.setTransform(c.dpr, 0, 0, c.dpr, 0, 0);
  drawBridges(ctx, u, s, c, ov.bridges, st.colors['--map-jb'], bridgeHopsOnRoute(ov));
}
/** The hops of the user's route that are bridges, as hopKey()s. */
export function bridgeHopsOnRoute(ov: Pick<Overlay, 'userRoute' | 'userBridges'>): Set<number> {
  const onRoute = new Set<number>();
  if (ov.userRoute && ov.userBridges) for (let k = 0; k + 1 < ov.userRoute.length; k++) if (ov.userBridges[k] === true) onRoute.add(hopKey(ov.userRoute[k], ov.userRoute[k + 1]));
  return onRoute;
}

/** Four corner brackets round a system, the board's follow mark (arms 8 px, radius 13, 2 px). */
function drawFollow(ctx: CanvasRenderingContext2D, x: number, y: number, state: 'online' | 'paused' | 'offline', col: Record<string, string>): void {
  const d = FOLLOW_R, e = FOLLOW_ARM;
  ctx.save();
  ctx.lineWidth = FOLLOW_W; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
  ctx.strokeStyle = state === 'paused' ? col['--map-text-muted'] : state === 'offline' ? col['--map-text-dim'] : col['--map-label'];
  ctx.setLineDash(state === 'paused' ? [3, 2] : state === 'offline' ? [1, 3] : []);
  ctx.beginPath();
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { ctx.moveTo(x + sx * d, y + sy * (d - e)); ctx.lineTo(x + sx * d, y + sy * d); ctx.lineTo(x + sx * (d - e), y + sy * d); }
  ctx.stroke();
  ctx.restore();
}

const BARRED_GAP = 4, BARRED_W = 1.5;
/** A ring with one bar from lower left to upper right round each system a route goes around (board map-zarzakh). */
function drawBarred(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, radius: number, barred: readonly number[], col: Record<string, string>): void {
  const d = radius * Math.SQRT1_2;
  ctx.save(); ctx.setLineDash([]); ctx.lineCap = 'butt';
  ctx.beginPath();
  for (const i of barred) {
    if (!sceneHas(s, i)) continue;
    const [x, y] = toScreen(c, u.x2[i], u.y2[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !inView(c, x, y)) continue;
    ctx.moveTo(x + radius, y); ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.moveTo(x - d, y + d); ctx.lineTo(x + d, y - d);
  }
  ctx.strokeStyle = col['--map-text-dim']; ctx.lineWidth = BARRED_W; ctx.stroke();
  ctx.restore();
}

/** Draws the overlay and returns how many marker rings it drew (the ones in view, in this scene): the headless busy-layer check reads it to know the frame had work. */
export function drawOverlay(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, ov: Overlay, links: readonly Link[] = []): number {
  let rings = 0;
  ctx.setTransform(c.dpr, 0, 0, c.dpr, 0, 0);
  if (!isDrawable(c)) return 0;
  const col = st.colors;
  if (links.length && s.nodes.length) drawLinks(ctx, u, s, c, st, links);   // below everything else on the overlay: a ring or a badge stays readable over a line
  drawBridgeNet(ctx, u, s, c, st, ov);   // the engine draws the network into its static cache instead and hands this function an overlay without `bridges`
  if (ov.connections && s.nodes.length) drawConnections(ctx, u, s, c, st, ov.connections);   // above the gate lines and the network, below the routes, nodes and labels
  if (ov.follow && sceneHas(s, ov.follow.idx)) { const [fx, fy] = toScreen(c, u.x2[ov.follow.idx], u.y2[ov.follow.idx]); if (inView(c, fx, fy)) drawFollow(ctx, fx, fy, ov.follow.state, col); }
  if (s.nodes.length) {
    for (const r of ov.routes) drawRoute(ctx, u, c, r, col['--map-route-consumer'], ROUTE_W, DASH);
    if (ov.userRoute) {
      if (ov.userBridges?.some(Boolean) || ov.userWormholes?.some(Boolean)) drawUserRoute(ctx, u, c, ov.userRoute, ov.userBridges ?? [], col, ov.userWormholes ?? []);
      else drawRoute(ctx, u, c, ov.userRoute, col['--map-route-user'], USER_ROUTE_W, []);
    }

    // Rings, marks and count badges: only for systems this scene shows.
    const rr = nodeRadius(s, st) + RING_GAP;
    const dots = ov.dots && dotsVisible(s.medianNN, c.scale, rr - RING_GAP) ? ov.dots : null;
    const named = labelsVisible(s, c.scale, st.labelMin);
    ctx.beginPath();
    const shown: [number, number, number, number][] = [], marked: [number, number, PlacedMark[]][] = [];
    for (const [i, n] of ov.badges) {
      if (!sceneHas(s, i)) continue;
      const [x, y] = toScreen(c, u.x2[i], u.y2[i]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !inView(c, x, y, MARK_CULL)) continue;
      ctx.moveTo(x + rr, y); ctx.arc(x, y, rr, 0, Math.PI * 2); rings++;
      const enemies = dots?.get(i) ?? 0, q = enemies > 0 ? placeMarks(rr, marksOf(enemies, ov.classes?.get(i)), named) : null;
      if (q) marked.push([x, y, q.at]);
      if (n > 0) shown.push([x, y, n, q ? q.r : rr]);   // a marker with count 0 has a ring and no badge; the badge stays clear of the marks
    }
    ctx.strokeStyle = col['--map-ring']; ctx.lineWidth = st.ringW; ctx.stroke();
    if (marked.length) {
      ctx.beginPath();
      for (const [x, y, at] of marked) {
        for (const m of at) if (m.mark === null) { ctx.moveTo(x + m.x + DOT_R, y + m.y); ctx.arc(x + m.x, y + m.y, DOT_R, 0, Math.PI * 2); }
      }
      ctx.fillStyle = col['--map-ring']; ctx.fill();
      ctx.beginPath();
      for (const [x, y, at] of marked) {
        for (const m of at) if (m.mark !== null) traceSymbol(ctx, m.mark, x + m.x, y + m.y);
      }
      ctx.strokeStyle = col['--map-label']; ctx.lineWidth = SYM_W; ctx.lineJoin = 'round'; ctx.stroke();
    }
    if (shown.length) {
      ctx.font = `700 10px ${st.mono}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const [x, y, n, r] of shown) {
        const t = String(n), w = Math.max(14, ctx.measureText(t).width + 8), bx = x + r - 1, by = y - r - 9;
        ctx.fillStyle = col['--map-badge']; ctx.beginPath(); ctx.roundRect(bx, by, w, 13, 6); ctx.fill();
        ctx.fillStyle = col['--map-badge-ink']; ctx.fillText(t, bx + w / 2, by + 7);
      }
      ctx.textAlign = 'left';
    }
    if (ov.barred?.length) drawBarred(ctx, u, s, c, nodeRadius(s, st) + BARRED_GAP, ov.barred, col);
  }
  if (ov.hover >= 0 && s.nodes.length) {
    const [x, y] = toScreen(c, u.x2[ov.hover], u.y2[ov.hover]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      ctx.beginPath(); ctx.arc(x, y, nodeRadius(s, st) + 3, 0, Math.PI * 2);
      ctx.strokeStyle = col['--map-hover']; ctx.lineWidth = st.ringW; ctx.stroke();
    }
  }
  return rings;
}
