// The map menu's context builder and the header sub-line. Pure: it reads what is already in memory
// (the panel's inputs, the characters feed rows, the follow state) and fills a MenuContext; nothing here touches the host or the DOM.
import type { CharacterGroup } from '@eve-cyno/plugin-api';
import type { CharRow } from '../app/characters.js';
import type { ViewKind } from '../app/prefs.js';
import type { RouteMode } from '../contract/types.js';
import type { Universe } from '../data/universe.js';
import { indexOf } from '../data/universe.js';
import { boxOrder, type FollowView } from './follow.js';
import type { CharRef, MenuContext, MenuTarget } from './menu.js';
import { findDrawnRoute, rulesChangeRoute, type BridgeMap } from './route.js';
import { count } from './sendresult.js';
import { everyLimitNote, MAX_WAYPOINTS, waypointPlan } from './waypoints.js';

export interface ContextInput {
  universe: Universe;
  target: MenuTarget; view: ViewKind; via: 'pointer' | 'keyboard'; at: { x: number; y: number };
  /** The panel's inputs (`RouteView.inputs()`: `from` is a system index, `avoid` system ids) and its every-jump switch (`SendModel.every`). */
  route: { from: number | null; mode: RouteMode; avoid: readonly number[]; useJb: boolean; every: boolean; throughZarzakh?: boolean };
  /** The loaded jump-bridge network (`app.bridges.adj`); used only when `route.useJb` is on and it is not empty. */
  bridges: BridgeMap | undefined;
  send: {
    available: boolean; busy: boolean;
    /** The characters feed rows (`CharactersFeed.rows()`): they carry the online state and the portrait. */
    rows: readonly CharRow[];
    groups: readonly CharacterGroup[];
    lastFail: ReadonlyMap<number, 'reauth'>;
  };
  follow: FollowView;
  grants: MenuContext['grants'];
  shortcutsOn: boolean;
}

export type EveryFallback = { reason: 'no_route' | 'too_long' | 'too_many'; note: string | null };

/** Why every-jump cannot apply to `path` for `targets` characters (null: it can). Notes are the panel's strings (`SendModel.everyNote`); no route has none. */
export function everyFallback(u: Universe, path: readonly number[] | null, targets: number): EveryFallback | null {
  if (!path) return { reason: 'no_route', note: null };
  const plan = waypointPlan(u, path, 'every'), jumps = path.length - 1;
  if (!plan.ok) return plan.reason === 'too_long' ? { reason: 'too_long', note: everyLimitNote(jumps, targets) } : { reason: 'no_route', note: null };
  const note = everyLimitNote(jumps, targets);
  return note === null ? null : { reason: 'too_many', note };
}

function routeBlock(i: ContextInput): MenuContext['route'] {
  const u = i.universe, r = i.route, t = i.target;
  const out: MenuContext['route'] = { start: r.from, path: null, why: null, every: r.every, everyNote: null, forced: false, avoided: false };
  if (t.kind !== 'system') return out;
  out.avoided = r.avoid.includes(t.id);
  if (r.from === null) { out.why = 'no_start'; return out; }
  if (r.from === t.idx) { out.why = 'is_start'; return out; }
  const avoid = new Set<number>();
  for (const id of r.avoid) { const k = indexOf(u, id); if (k >= 0) avoid.add(k); }
  const jb = r.useJb && i.bridges && i.bridges.size > 0 ? i.bridges : undefined;
  const through = r.throughZarzakh === true;
  avoid.delete(r.from); avoid.delete(t.idx);   // the pilot's own ends are never avoided
  const path = findDrawnRoute(u, r.from, t.idx, r.mode, avoid, jb, through);   // the panel's rule: an undrawn end is no route
  if (path) out.path = path;
  else out.why = avoid.size > 0 || (!through && findDrawnRoute(u, r.from, t.idx, r.mode, new Set(), jb, true)) ? 'avoided' : 'none';
  out.forced = path !== null && rulesChangeRoute(u, r.from, t.idx, r.mode, avoid, jb, through);
  out.every = r.every || out.forced;
  if (out.every) out.everyNote = everyFallback(u, out.path, 1)?.note ?? null;
  return out;
}

function sendBlock(i: ContextInput): MenuContext['send'] {
  const followedId = i.follow.characterId;
  const characters: CharRef[] = boxOrder([...i.send.rows], followedId).map(r => {
    const c: CharRef = { id: r.id, name: r.name, online: r.online };
    if (r.portrait !== undefined) c.portrait = r.portrait;
    return c;
  });
  const known = new Set(characters.map(c => c.id));
  const groups = i.send.groups.map(g => ({ id: g.id, name: g.name, characterIds: g.characterIds.filter(id => known.has(id)) }));
  const f = i.follow;
  let shortcutId: number | null = null, shortcutWhy: MenuContext['send']['shortcutWhy'] = null;
  if (f.source === null) shortcutWhy = 'none_followed';
  else if (f.source.kind === 'active' && (f.characterId === null || f.note === 'active-no-character')) shortcutWhy = 'active_no_char';
  else shortcutId = f.characterId;
  return { available: i.send.available, busy: i.send.busy, characters, groups, shortcutId, shortcutWhy, lastFail: i.send.lastFail };
}

export function buildContext(i: ContextInput): MenuContext {
  const t = i.target;
  return {
    target: t, targetName: t.kind === 'system' ? i.universe.names[t.idx] : '', view: i.view, via: i.via, at: i.at,
    route: routeBlock(i), send: sendBlock(i), grants: i.grants, shortcutsOn: i.shortcutsOn,
  };
}

const DOT = ' · ';

/** The menu header's sub-line, or null: not a system, or no route with nothing avoided (`why: 'none'`: no element, no text). */
export function menuSubline(c: MenuContext, u: Universe): string | null {
  if (c.target.kind !== 'system') return null;
  const r = c.route;
  switch (r.why) {
    case 'no_start': return 'No start: EVE routes each character from where it is';
    case 'is_start': return `${c.targetName} is the start${DOT}destination only`;
    case 'none': return null;
    case 'avoided': return r.start === null ? null : `From ${u.names[r.start]}${DOT}no route without your avoided systems or Zarzakh`;
    default: break;
  }
  if (r.start === null || !r.path) return null;
  const jumps = r.path.length - 1, head = `From ${u.names[r.start]}${DOT}${count(jumps, 'jump')}${DOT}`;
  if (!r.every) return `${head}destination only`;
  if (jumps > MAX_WAYPOINTS) return `${head}destination only (every jump: ${MAX_WAYPOINTS} at most)`;
  return `${head}every jump (${count(jumps, 'waypoint')})`;
}
