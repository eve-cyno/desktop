// The route proposal: the Map computes the gate route and the connection route itself and offers the second one only when it saves enough.
// Pure; the panel glue is pages/route-view.ts. The proposal never sends a waypoint: this module has no way to.
import type { RouteMode } from '../contract/types.js';
import { band, type Universe } from '../data/universe.js';
import { THERA_SECURITY, findDrawnRouteDetailed, type BridgeMap, type DetailedRoute } from './route.js';
import type { ConnectionStore } from './connections.js';

const STEP = 1_000_000;   // the same weight the safest search gives one entered system below high-sec (route.ts)

export interface Proposal {
  hub: string; gatePlain: number; cxPlain: number; holes: number; asOf: number; consumer: string; credit: string;
  /** The connection route, the one that is drawn and listed once the user presses Show. */
  cx: DetailedRoute;
  /** True when there is no gate route at all: the line then says so and the saving rule does not apply (`gatePlain` is 0). */
  gateless?: boolean;
}

/** The numbers the decision rests on. `gatePlain`/`cxPlain` are plain jump counts; each wormhole hop costs `penalty` more than a jump. */
export interface SavingInput { gatePlain: number; cxPlain: number; penalties: number; minSaving: number }
/** gatePlain - (cxPlain + penalties) >= minSaving. */
export function savesEnough(i: SavingInput): boolean { return i.gatePlain - (i.cxPlain + i.penalties) >= i.minSaving; }

/** The safest search's cost of a path: STEP per entered system below high-sec, one per jump. The virtual Thera node (index u.count) counts as null-sec. */
export function safestCost(u: Universe, path: readonly number[]): number {
  let c = 0;
  for (let k = 1; k < path.length; k++) { const i = path[k]; c += 1 + (band(i >= u.count ? THERA_SECURITY : u.security[i]) !== 'high' ? STEP : 0); }
  return c;
}

/** "21:40 UTC" from a clock in milliseconds. */
export function utcClock(ms: number): string {
  const d = new Date(ms), p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}
/** The one line: "Via Thera: 9 jumps instead of 27 (wormholes, as of 21:40 UTC)." The counts are plain jumps, never the penalised cost. */
export function proposalLine(p: Pick<Proposal, 'hub' | 'cxPlain' | 'gatePlain' | 'asOf'> & { gateless?: boolean }): string {
  if (p.gateless) return `No gate route. Via ${p.hub}: ${p.cxPlain} jumps (wormholes, as of ${utcClock(p.asOf)}).`;
  return `Via ${p.hub}: ${p.cxPlain} jumps instead of ${p.gatePlain} (wormholes, as of ${utcClock(p.asOf)}).`;
}

export interface ProposeArgs { from: number; to: number; mode: RouteMode; avoid: ReadonlySet<number>; jb?: BridgeMap; hidden: ReadonlySet<string>; through?: boolean }
export interface ProposeOutcome { gate: DetailedRoute | null; proposal: Proposal | null }

/** Both routes and the decision. Only sources that push `propose: true`, are not hidden in the Layers panel and are not stale feed the connection route.
 *  Without such a source, or without a wormhole hop in the connection route, there is no proposal. */
export function propose(u: Universe, conns: ConnectionStore | null, a: ProposeArgs): ProposeOutcome {
  const gate = findDrawnRouteDetailed(u, a.from, a.to, a.mode, a.avoid, a.jb, undefined, undefined, a.through);
  if (!conns) return { gate, proposal: null };
  const hidden = new Set(a.hidden);
  for (const s of conns.sources()) if (!conns.policy(s.consumer).propose) hidden.add(s.consumer);
  const cx = findDrawnRouteDetailed(u, a.from, a.to, a.mode, a.avoid, a.jb, conns.usable({ hidden }), conns.time(), a.through);
  const hops = cx?.wormholeHops;
  if (!cx || !hops?.some(Boolean)) return { gate, proposal: null };
  const edges = (cx.wormholeEdges ?? []).filter((e): e is NonNullable<typeof e> => e !== null);
  const consumers = new Set(edges.map(e => e.consumer));
  if (!gate) {   // no gate route: the connection route is the only way, so it is offered without the saving rule
    const first = edges[0], src = conns.sources().find(s => s.consumer === first.consumer)!;
    return { gate: null, proposal: { hub: first.hub === 'thera' ? 'Thera' : 'Turnur', gatePlain: 0, cxPlain: cx.plain ?? cx.path.length - 1, holes: edges.length, asOf: src.asOf, consumer: src.consumer, credit: src.credit, cx, gateless: true } };
  }
  const minSaving = Math.max(...[...consumers].map(c => conns.policy(c).minSaving));
  const penalties = edges.reduce((n, e) => n + e.penalty, 0);
  const gatePlain = gate.path.length - 1, cxPlain = cx.plain ?? cx.path.length - 1;
  if (!savesEnough({ gatePlain, cxPlain, penalties, minSaving })) return { gate, proposal: null };
  if (a.mode === 'safest' && !(safestCost(u, cx.path) + penalties < safestCost(u, gate.path))) return { gate, proposal: null };
  const first = edges[0], src = conns.sources().find(s => s.consumer === first.consumer)!;
  return { gate, proposal: { hub: first.hub === 'thera' ? 'Thera' : 'Turnur', gatePlain, cxPlain, holes: edges.length, asOf: src.asOf, consumer: src.consumer, credit: src.credit, cx } };
}

export type ProposalView = 'none' | 'offer' | 'showing' | 'dismissed';

/** The bold head of the empty panel: "No gate route" once the offer of a connection route was put away, else "No route". */
export function noRouteHead(view: ProposalView, p: Pick<Proposal, 'gateless'> | null): string { return p?.gateless && view === 'dismissed' ? 'No gate route' : 'No route'; }

/** What the panel shows of a proposal. [Not now] and [Show] last until the route's from, to or mode changes (the key), then the offer starts again. */
export class ProposalState {
  private key = ''; private dismissed = false; private shown = false;
  /** The route being searched: a different key forgets Show and Not now. */
  sync(key: string): void { if (key !== this.key) { this.key = key; this.dismissed = false; this.shown = false; } }
  view(p: Proposal | null): ProposalView {
    if (!p) { this.shown = false; return 'none'; }
    return this.dismissed ? 'dismissed' : this.shown ? 'showing' : 'offer';
  }
  show(): void { this.shown = true; this.dismissed = false; }
  /** Back to the offer from the showing state. */
  hideRoute(): void { this.shown = false; }
  notNow(): void { this.dismissed = true; this.shown = false; }
  undo(): void { this.dismissed = false; }
}
