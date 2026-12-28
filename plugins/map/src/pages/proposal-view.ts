// The proposal line and the step list of the Map route panel (board board-map-connections-2026-12-19). Builders only: the decision is logic/proposal.ts,
// the panel glue is pages/route-view.ts. Every text is textContent (names, credit and signature are data). Nothing here sends a waypoint: the only way out is the
// `sendNext` hook, called by the one [Send next leg] button under the step list (one action per leg); the steps themselves have no button.
import type { Universe } from '../data/universe.js';
import type { DetailedRoute } from '../logic/route.js';
import type { RouteRow, WhInfo } from '../logic/routerows.js';
import { routeLegs } from '../logic/waypoints.js';
import { proposalLine, type Proposal, type ProposalView } from '../logic/proposal.js';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, hook?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (hook) e.setAttribute('data-t', hook);
  return e;
}
const button = (cls: string, text: string, hook: string): HTMLButtonElement => { const b = el('button', cls, text, hook); b.type = 'button'; return b; };

export interface ProposalHooks { show(): void; notNow(): void; undo(): void }

/** `div.map-prop` for the view (null for 'none'): the line, the source (credit and plugin id) and [Show] [Not now]; showing: pressed [Showing] and no [Not now]; dismissed: one muted line with Undo. */
export function buildProposal(view: ProposalView, p: Proposal | null, hooks: ProposalHooks): HTMLElement | null {
  if (view === 'none' || !p) return null;
  const box = el('div', 'map-prop', undefined, 'proposal'); box.setAttribute('data-state', view);
  if (view === 'dismissed') {
    const undo = button('map-prop-undo', 'Undo', 'proposal-undo'); undo.addEventListener('click', () => hooks.undo());
    box.append(el('span', undefined, 'Proposal hidden for this route.'), undo);
    return box;
  }
  const src = el('p', 'map-prop-src', undefined, 'proposal-src'); src.append(`${p.credit} \u00b7 `, el('code', undefined, p.consumer));
  const actions = el('div', 'map-prop-actions');
  const show = button('map-prop-show', view === 'showing' ? 'Showing' : 'Show', 'proposal-show'); show.setAttribute('aria-pressed', String(view === 'showing'));
  show.addEventListener('click', () => hooks.show());
  actions.append(show);
  if (view === 'offer') { const no = button('map-prop-no', 'Not now', 'proposal-no'); no.addEventListener('click', () => hooks.notNow()); actions.append(no); }
  box.append(el('p', 'map-prop-text', proposalLine(p)), src, actions);
  return box;
}

export interface StepHooks { copy(sig: string): void }
export interface SendNextHooks {
  /** [Send next leg] on route leg `leg` (an index into routeLegs): the caller sends that one leg to the ticked characters. */
  sendNext(leg: number): void;
}

/** The step list of a proposed route: gates to the entry, warp to the signature and jump (once per wormhole hop), gates to the destination.
 *  `leg`: the route leg that holds the pilot (0 at the start); earlier steps are done, the one at the pilot is next. `rows`: the route's rows, whose wormhole rows carry the leg data. */
export function buildSteps(u: Universe, route: DetailedRoute, rows: readonly RouteRow[], leg: number, hooks: StepHooks): HTMLOListElement {
  const ol = el('ol', 'map-steps', undefined, 'steps');
  const legs = routeLegs(route.path, route.wormholeHops);
  const name = (i: number): string => i >= u.count ? 'Thera' : u.names[i];
  const whAt = new Map<number, WhInfo>(); for (const r of rows) if (r.wh) whAt.set(r.pi, r.wh);
  let hop = -1, n = 0;
  const add = (state: string, body: (b: HTMLElement) => void, meta?: HTMLElement): void => {
    const li = el('li', 'map-step', undefined, 'step'); li.setAttribute('data-state', state);
    const b = el('span', 'map-step-body'); body(b);
    li.append(el('span', 'map-step-n', String(++n)), b); if (meta) li.append(meta);
    ol.append(li);
  };
  legs.forEach((nodes, j) => {
    hop += nodes.length;   // the index of the hop that ends this leg
    const gate = nodes.length >= 2 && nodes.every(i => i < u.count);
    if (gate) {
      const what = j === 0 ? 'Gates to the entry' : j === legs.length - 1 ? 'Gates to the destination' : 'Gates';
      const state = j < leg ? 'done' : j === leg ? 'next' : 'todo';
      add(state, b => { b.textContent = `${what}: ${name(nodes[0])} to ${name(nodes[nodes.length - 1])}, ${nodes.length - 1} ${nodes.length === 2 ? 'jump' : 'jumps'}`; });
    }
    const wh = whAt.get(hop);
    if (j < legs.length - 1 && wh) {
      const from = route.path[hop], to = route.path[hop + 1];
      const state = leg > j ? 'done' : leg === j && !gate ? 'next' : 'todo';
      const meta = el('div', 'map-step-meta');
      meta.append(el('span', undefined, `${wh.hub}, ${wh.size}`), el('span', undefined, wh.life), el('span', undefined, wh.age), el('span', undefined, wh.mass));
      add(state, b => {
        b.append(wh.sig ? 'Warp to signature ' : 'Warp to the signature ', ...(wh.sig ? [el('b', undefined, wh.sig)] : []), ` in ${name(from)} and jump ${to >= u.count ? 'into' : 'to'} ${name(to)}`);
        if (wh.sig) { const sig = wh.sig; const c = button('map-wh-sig', 'Copy', 'wh-sig'); c.setAttribute('aria-label', `Copy signature ${sig}`); c.addEventListener('click', () => hooks.copy(sig)); b.append(' ', c); }
      }, meta);
    }
  });
  return ol;
}

const gateRun = (u: Universe, nodes: readonly number[]): boolean => nodes.length >= 2 && nodes.every(i => i < u.count);
const jumps = (n: number): string => `${n} ${n === 1 ? 'jump' : 'jumps'}`;

/** The one send action under the step list: `[Send next leg]` and the line that says why waypoints stop at the wormhole entry. On a gate leg the button sends that leg and its sub-line names where it ends;
 *  while the pilot's step is a wormhole (or the leg is not a gate run) the button is disabled and says where the pilot must be. Nothing to send past the last gate leg: no elements. */
export function buildSendNext(u: Universe, route: DetailedRoute, leg: number, hooks: SendNextHooks): HTMLElement[] {
  const legs = routeLegs(route.path, route.wormholeHops);
  const name = (i: number): string => i >= u.count ? 'Thera' : u.names[i];
  let k = leg; while (k < legs.length && !gateRun(u, legs[k])) k++;
  if (k >= legs.length) return [];
  const nodes = legs[k], ready = k === leg;
  const b = button('map-go map-send', 'Send next leg', 'step-send-next');
  b.append(el('span', 'map-send-sub', ready ? `Gates to ${name(nodes[nodes.length - 1])}, ${jumps(nodes.length - 1)}` : `Available when you are in ${name(nodes[0])}`));
  if (ready) b.addEventListener('click', () => hooks.sendNext(k)); else b.setAttribute('disabled', '');
  return [b, el('p', 'map-prop-reason', 'Waypoints stop at the wormhole entry: the game cannot route through a wormhole.')];
}
