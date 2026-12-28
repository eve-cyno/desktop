// The map menu's actions (the route menu design in docs/superpowers/specs): what a menu row or a click shortcut does. It builds the context from what is in memory, picks the targets,
// decides the hops, starts ONE `setWaypoints` call synchronously under the click and hands the outcome to `onOutcome` (the toast draws it). One user action is at most one host call: the
// rest of a long target list and a "Send again" are requests the toast offers as their own clicks (`resend`).
import type { ViewKind } from './prefs.js';
import type { CharRow } from './characters.js';
import type { Universe } from '../data/universe.js';
import type { FollowView } from '../logic/follow.js';
import { ENTRIES, type MenuActions, type MenuContext } from '../logic/menu.js';
import { buildContext, everyFallback, type EveryFallback } from '../logic/menuctx.js';
import type { BridgeMap } from '../logic/route.js';
import { BLOCKED_TEXT, sendError, SENT_UNSHOWN, type RouteSnapshot, type SendModel, type SendRoute, type SendToResult } from '../logic/sendflow.js';
import type { ResultLine } from '../logic/sendresult.js';
import { allTarget, characterTarget, groupTarget, takeBatch, type TargetSet } from '../logic/sendtargets.js';
import type { WaypointHops } from '../logic/waypoints.js';

/** One send, ready to start: the batch, what is left after it, the route and hops that were decided for it. */
export interface SendRequest {
  ids: number[]; rest: number[]; route: SendRoute; hops: WaypointHops; destination: string; fell: EveryFallback | null;
  /** Offline group members that were left out of this send (reported in the toast; never sent to). */
  left?: number[];
}

export type Outcome =
  | { kind: 'message'; text: string }
  | { kind: 'routed'; destination: string; from: string; jumps: number }
  | {
    kind: 'sent'; destination: string; from: string | null; hops: WaypointHops; waypoints: number;
    /** Every jump was asked for and could not apply (the reason and the panel's note); null otherwise. */
    fell: EveryFallback | null;
    tooLong?: true;
    total: number; attempted: number; okIds: number[]; okNames: string[]; lines: ResultLine[];
    /** Names of the offline group members left out of the send. */
    left?: string[];
    /** A whole-call failure in words. */
    error: string | null;
    /** The Undo number of this send (`SendModel.undoSeq`): the toast's Undo acts on this send only. Null: nothing went through. */
    seq: number | null;
    /** The characters whose result is not ok (partial ones too), same route and hops: "Send again (n)". */
    again: SendRequest | null;
    /** The next batch of the cut list: "Send to the other n". */
    rest: SendRequest | null; restCount: number;
  };

export const MSG = {
  busy: 'Still sending. Wait for the result.',
  noShortcutChar: 'Ctrl+click sends to the character you follow. Follow one in Characters.',
  activeNoChar: 'The active EVE window has no character yet.',
  nobodyOnline: 'No character has an EVE window open.',
  noStart: 'Set a start: type From in Route, or follow a character.',
};
const OFFLINE_TAIL = 'Log in first: the game ignores a route sent to an offline character.';
export const offlineChar = (name: string): string => `${name} is offline. ${OFFLINE_TAIL}`;
export const NONE_ONLINE = `None of those characters is online. ${OFFLINE_TAIL}`;
const GROUP_OFFLINE = `Nobody in that group is online. ${OFFLINE_TAIL}`;

export interface MenuDeps {
  model: SendModel;
  route: { routeTo(idx: number): RouteSnapshot | null; toggleAvoid(id: number): string | null; inputs(): { from: number | null; mode: SendRoute['mode']; avoid: number[]; useJb: boolean; throughZarzakh?: boolean } };
  /** The route the Route panel shows now (null: none). */
  shownRoute: () => RouteSnapshot | null;
  /** The Route panel is open: a "Route to" toast would repeat what it shows. */
  routePanelOpen: () => boolean;
  universe: () => Universe | null;
  rows: () => CharRow[];
  follow: () => FollowView;
  grants: () => { characters: boolean; esi: boolean; windows: boolean };
  bridges: () => BridgeMap | undefined;
  view: () => ViewKind;
  shortcutsOn: () => boolean;
  /** Reads the feed's window list and character list again (online state). */
  refreshFeed?: () => Promise<void>;
  onOutcome: (o: Outcome) => void;
}

/** Disabled reasons whose toast reads differently: the menu shows the short form under the row, the toast a sentence. */
const TOAST: Record<string, string> = {
  'Sending…': MSG.busy,
  'Set a start: type From in Route, or follow a character': MSG.noStart,
  'No character has an EVE window open': MSG.nobodyOnline,
};

export class MenuController implements MenuActions {
  constructor(private readonly d: MenuDeps) { d.model.isOffline = id => this.offline(id); }

  /** True when the window list is granted and no EVE window carries this character, read now from the feed (not from a menu context that may be old). */
  private offline(id: number): boolean {
    return this.d.grants().windows && this.d.rows().some(r => r.id === id && !r.online);
  }
  /** The context with the online state read again: window events after the menu opened must count at click time (in memory, synchronous). */
  private fresh(c: MenuContext): MenuContext {
    const now = new Map(this.d.rows().map(r => [r.id, r.online] as const));
    return { ...c, send: { ...c.send, characters: c.send.characters.map(x => now.has(x.id) ? { ...x, online: now.get(x.id)! } : x) } };
  }

  /** The context of a menu (or shortcut) on system `idx`, built from what is in memory. Null: no universe or no such system. */
  context(idx: number, via: 'pointer' | 'keyboard', at: { x: number; y: number }): MenuContext | null {
    const u = this.d.universe();
    if (!u || !Number.isInteger(idx) || idx < 0 || idx >= u.names.length) return null;
    const m = this.d.model;
    return buildContext({
      universe: u, target: { kind: 'system', idx, id: u.ids[idx], regionId: u.region[idx], markers: 0 }, view: this.d.view(), via, at,
      route: { ...this.d.route.inputs(), every: m.every }, bridges: this.d.bridges(),
      send: { available: m.available, busy: m.busy, rows: this.d.rows(), groups: m.groups, lastFail: m.lastFail },
      follow: this.d.follow(), grants: { ...this.d.grants(), clipboard: false }, shortcutsOn: this.d.shortcutsOn(),
    });
  }

  /** Reads the characters, the groups and the online state again: when the menu opens and when the map is shown again. Never throws. */
  async refresh(): Promise<void> {
    try { await Promise.all([this.d.model.refresh(), this.d.refreshFeed?.()]); } catch { /* what was read before stays */ }
  }

  /** A click shortcut on system `idx` (Shift: route.to, Ctrl: route.send.char, Ctrl+Shift: route.send.all). Everything it needs is in memory; the host call starts in this call. */
  runShortcut(idx: number, entryId: string): void {
    const c = this.context(idx, 'pointer', { x: 0, y: 0 });
    if (!c) return;
    if (entryId === 'route.to') this.routeTo(c);
    else if (entryId === 'route.send.all') this.sendAll(c);
    else if (entryId === 'route.send.char') {
      if (this.guard(entryId, c)) return;
      if (c.send.shortcutId === null) this.say(c.send.shortcutWhy === 'active_no_char' ? MSG.activeNoChar : MSG.noShortcutChar);
      else this.sendChar(c, c.send.shortcutId);
    }
  }

  routeTo(c: MenuContext): void {
    if (this.guard('route.to', c) || c.target.kind !== 'system') return;
    const u = this.d.universe(), snap = this.d.route.routeTo(c.target.idx);
    if (!u || !snap || c.route.start === null) { this.say('No route between these systems'); return; }
    if (this.d.routePanelOpen()) return;   // the panel already shows the route
    this.d.onOutcome({ kind: 'routed', destination: c.targetName, from: u.names[c.route.start], jumps: snap.path.length - 1 });
  }
  toggleAvoid(c: MenuContext): void {
    if (c.target.kind !== 'system') return;
    const refused = this.d.route.toggleAvoid(c.target.id);
    if (refused !== null && !this.d.routePanelOpen()) this.say(refused);   // the open panel says it under its avoid list
  }
  sendChar(c: MenuContext, characterId: number): void {
    c = this.fresh(c);
    if (this.guard('route.send.char', c)) return;
    const ch = c.send.characters.find(x => x.id === characterId);
    if (c.grants.windows && ch && !ch.online) { this.say(offlineChar(ch.name)); return; }   // the game ignores a route sent to an offline character
    this.launch(c, characterTarget(characterId));
  }
  sendGroup(c: MenuContext, groupId: string): void {
    c = this.fresh(c);
    if (this.guard('route.send.group', c)) return;
    const t = groupTarget(c, groupId);
    if (t !== null && t.ids.length === 0 && (t.offline?.length ?? 0) > 0) { this.say(GROUP_OFFLINE); return; }
    if (t === null || t.ids.length === 0) { void this.refresh(); return; }   // the group is gone or empty: read the lists again
    this.launch(c, t, t.offline);
  }
  sendAll(c: MenuContext): void { c = this.fresh(c); if (!this.guard('route.send.all', c)) this.launch(c, allTarget(c)); }

  /** "Send again" and "Send to the other n": a request the last outcome offered, started by its own click. */
  resend(req: SendRequest): void {
    if (this.d.model.busy) { this.say(MSG.busy); return; }
    // Under the avoid list and the Zarzakh switch of now, not of the click that made the request.
    const u = this.d.universe(), route = this.d.model.current(req.route);
    const fell = req.hops === 'every' && u ? everyFallback(u, route.path ?? null, req.ids.length) : null;
    req = { ...req, route, hops: fell === null ? req.hops : 'destination', fell: fell ?? req.fell };
    // Characters that logged out since the toast was drawn are left out (the game ignores a route sent to them).
    const gone = req.ids.filter(id => this.offline(id));
    if (gone.length === 0) { this.start({ ...req, left: [] }); return; }
    const ids = req.ids.filter(id => !gone.includes(id));
    if (ids.length === 0) { this.say(gone.length === 1 ? offlineChar(this.nameOf(gone[0])) : NONE_ONLINE); return; }
    this.start({ ...req, ids, left: gone });
  }
  private nameOf(id: number): string { return this.d.model.characters.find(c => c.id === id)?.name ?? 'A character'; }

  // ---- internals ------------------------------------------------------------------------------------------------------------------------
  private say(text: string): void { this.d.onOutcome({ kind: 'message', text }); }

  /** A disabled entry never runs; its reason is the toast. True: it was disabled. */
  private guard(entryId: string, c: MenuContext): boolean {
    const reason = ENTRIES.find(e => e.id === entryId)?.disabled?.(c) ?? null;
    if (reason === null) return false;
    this.say(TOAST[reason] ?? reason);
    return true;
  }

  /** Decides the hops, starts the one host call, then draws the route (destination only: call first; every jump: the path was found with the context, then the call). */
  private launch(c: MenuContext, set: TargetSet, left: number[] = []): void {
    const u = this.d.universe();
    if (!u || c.target.kind !== 'system' || set.ids.length === 0) return;
    if (this.d.model.busy) { this.say(MSG.busy); return; }
    const inp = this.d.route.inputs();
    const wantsEvery = c.route.every && c.route.why !== 'is_start';   // the start itself has no route to follow: its destination goes without a reason
    const fell = wantsEvery ? everyFallback(u, c.route.path, set.ids.length) : null;
    const route: SendRoute = { from: c.route.start !== null ? u.ids[c.route.start] : c.target.id, to: c.target.id, mode: inp.mode, avoid: inp.avoid, useJb: inp.useJb };
    if (c.route.path) route.path = c.route.path;
    this.start({ ids: set.ids, rest: set.rest, route, hops: wantsEvery && fell === null && !c.route.forced ? 'every' : 'destination', destination: c.targetName, fell, left });
    if (c.route.path) this.d.route.routeTo(c.target.idx);
  }

  /** Starts `sendTo` synchronously (the gesture credit) and reports the outcome when the host has answered. */
  private start(req: SendRequest): void {
    const p = this.d.model.sendTo(req.ids, req.route, req.hops);
    void p.then(r => {
      // The route on show ends at this destination: its result lines belong under the panel's Send to EVE.
      if (r.skipped === null && this.d.shownRoute()?.to === req.route.to) this.d.model.showResult(r.lines, r.error);
      this.d.onOutcome(this.outcome(req, r));
    }).catch((e: unknown) => {
      // The host call is done; a render failure must not leave the user without any answer.
      console.error('map menu: showing the send outcome failed', e);
      try { this.say(SENT_UNSHOWN); } catch (e2) { console.error('map menu: the fallback toast failed too', e2); }
    });
  }

  private outcome(req: SendRequest, r: SendToResult): Outcome {
    if (r.skipped === 'busy') return { kind: 'message', text: MSG.busy };
    if (r.skipped === 'blocked') return { kind: 'message', text: BLOCKED_TEXT };
    if (r.skipped !== null) return { kind: 'message', text: sendError(undefined, 'menu') };
    const u = this.d.universe(), nameOf = new Map(this.d.model.characters.map(c => [c.id, c.name] as const));
    const okIds = r.results.filter(x => x.ok).map(x => x.characterId), failed = r.results.filter(x => !x.ok).map(x => x.characterId);
    const next = takeBatch(req.rest);
    const idx = u ? u.byId.get(req.route.from) : undefined;
    return {
      kind: 'sent', destination: req.destination, from: req.route.from !== req.route.to && idx !== undefined && u ? u.names[idx] : null,
      hops: r.hops, waypoints: r.waypoints, fell: req.fell, total: req.ids.length + req.rest.length, attempted: req.ids.length, seq: r.seq,
      ...(r.tooLong ? { tooLong: true as const } : {}),
      okIds, okNames: okIds.map(id => nameOf.get(id) ?? 'A character'), left: (req.left ?? []).map(id => nameOf.get(id) ?? 'A character'), lines: r.lines, error: r.error,
      again: failed.length ? { ...req, ids: failed, rest: [], left: [] } : null,
      rest: req.rest.length ? { ...req, ids: next.ids, rest: next.rest, left: [] } : null, restCount: req.rest.length,
    };
  }
}
