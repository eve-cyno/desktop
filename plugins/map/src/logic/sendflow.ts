// "Send to EVE": the state and the send itself, without a DOM (pages/send-view.ts draws it). The host call is one `esi.setWaypoints` under the click that called `send`:
// everything the call needs is in memory by then (the lists are read when the panel opens, never inside the click), because a gesture credit lasts one second.
import type { CharacterGroup, CharacterInfo, EsiWaypointsResult, EsiWaypointsParams } from '@eve-cyno/plugin-api';
import type { RouteMode } from '../contract/types.js';
import { findDrawnRoute, rulesChangeRoute, type BridgeMap } from './route.js';
import type { Universe } from '../data/universe.js';
import { forgetSent, parseSent, recordSent, type SentRoute, type SentRoutes } from './sentroutes.js';
import { resultLines, type ResultLine, TOO_LONG_TEXT } from './sendresult.js';
import { everyLimitNote, MAX_CALLS, routeLegs, waypointPlan, type WaypointHops } from './waypoints.js';

/** The leg options of a route that may carry wormhole hops, and the nodes of the leg it sends. */
const legOpts = (r: { wormholeHops?: readonly boolean[]; leg?: number }) => ({ wormholeHops: r.wormholeHops, leg: r.leg });
const legNodes = (r: { path?: readonly number[]; wormholeHops?: readonly boolean[]; leg?: number }): readonly number[] =>
  !r.path ? [] : r.wormholeHops?.some(Boolean) ? routeLegs(r.path, r.wormholeHops)[r.leg ?? 0] ?? [] : r.path;

export const SENT_KEY = 'sent:v1';
export const MAX_TARGETS = 20;   // the host's limit for one call
export { MAX_CALLS };            // and its limit on characters x waypoints (logic/waypoints.ts)
/** The route on show, as the panel found it: system indices from..to, and the inputs of the search. */
export interface RouteSnapshot { path: readonly number[]; from: number; to: number; mode: RouteMode; avoid: readonly number[]; useJb: boolean;
  /** Per hop of `path`: a wormhole jump (a connection route). The send covers one leg, `leg` (default 0): it stops at the wormhole entry. */
  wormholeHops?: readonly boolean[]; leg?: number }
export interface SendDeps {
  characters?: { list(): Promise<CharacterInfo[]>; groups(): Promise<CharacterGroup[]> };
  esi?: { setWaypoints?(p: EsiWaypointsParams): Promise<EsiWaypointsResult> };
  storage: { get(p: { key: string }): Promise<unknown>; set(p: { key: string; value: unknown }): Promise<unknown> };
  universe: () => Universe | null;
  now?: () => number;
  /** The Map's saved avoid list (system ids) and Zarzakh switch as they are now; absent: nothing is forced. */
  rules?: () => { avoid: readonly number[]; throughZarzakh?: boolean };
  /** The loaded jump-bridge network, as the route search takes it. */
  bridges?: () => BridgeMap | undefined;
}
/** What a menu or shortcut send needs about its route: the ends as system ids, the search inputs to store, and for every jump the path (system indices from..to). A `RouteSnapshot` fits. */
export interface SendRoute { from: number; to: number; mode: RouteMode; avoid: readonly number[]; useJb: boolean; path?: readonly number[]; wormholeHops?: readonly boolean[]; leg?: number }
export interface SendToResult {
  /** The undo sequence number of the send this call captured for Undo (`SendModel.undoSeq`), or null when it captured nothing. */
  seq: number | null;
  /** Why nothing was sent: the model is busy, the host cannot set waypoints, no targets, more than MAX_TARGETS (the caller cuts batches), or the plan does not fit. */
  skipped: 'busy' | 'unavailable' | 'no_targets' | 'too_many' | 'no_plan' | 'blocked' | null;
  /** The host's raw answer, one entry per target. */
  results: EsiWaypointsResult;
  /** The panel's per-character lines for it. */
  lines: ResultLine[];
  /** A whole-call failure in words (menu wording), or null. */
  error: string | null;
  /** Waypoints sent to each character. */
  waypoints: number;
  /** How they were sent: 'every' also when the avoid list or the Zarzakh switch upgraded a destination-only send. */
  hops: WaypointHops;
  /** Forced to every jump by the rules, but past the host's limits: the destination went. */
  tooLong?: true;
}
/** One Undo button: the characters that go back to one earlier route. `disabled`: why it cannot be used ("No route now"), or null. */
export interface UndoButton { label: string; characterIds: number[]; route: SentRoute; disabled: string | null }
/** What Undo can offer for the last send. `missing`: the line naming characters without an earlier map route, or null. */
export interface UndoOptions { heading: string; buttons: UndoButton[]; missing: string | null }
export type UndoOutcome =
  | { kind: 'none' }
  | { kind: 'chooser'; options: UndoOptions }
  /** Every character of the pressed button is offline: nothing was sent. */
  | { kind: 'offline'; names: string[] }
  /** `left`: names of characters skipped because they are offline (not sent to, still without their earlier route). */
  | { kind: 'restored'; count: number; result: SendToResult; left?: string[] };
/** Send hints for what the avoid list and the Zarzakh switch cannot do. */
export const BLOCKED_TEXT = 'No route without your avoided systems or Zarzakh. Not sent.';
export { TOO_LONG_TEXT };
export const UNDO_TEXT = { heading: 'Undo: send each character its earlier map route.', noRouteNow: 'No route now', offline: 'Offline. Log in first' };
export interface SentMenuRow { characterId: number; name: string; route: SentRoute }

export class SendModel {
  characters: CharacterInfo[] = [];
  groups: CharacterGroup[] = [];
  ticked = new Set<number>();
  every = false;
  busy = false;
  lines: ResultLine[] = [];
  /** A whole-call failure in words (the lines are for the per-character answers). */
  error: string | null = null;
  sent: SentRoutes = {};
  /** Characters whose last send said they need to sign in again (learned from the raw results of `send` and `sendTo`); the menu shows it on their row. */
  lastFail = new Map<number, 'reauth'>();
  /** The stored routes were read at least once: only then are they written back (a failed read must not make the next write drop the rest). */
  private sentRead = false;
  /** Bumped when the route changes: an answer that arrives for an older route shows no lines. */
  private gen = 0;
  private changed: (() => void)[] = [];
  private prefsCb: (p: { characterIds: number[]; every: boolean }) => void = () => {};

  constructor(private readonly d: SendDeps, init: { characterIds: number[]; every: boolean }) {
    this.ticked = new Set(init.characterIds); this.every = init.every;
  }
  onChange(fn: () => void): void { this.changed.push(fn); }
  onPrefs(fn: (p: { characterIds: number[]; every: boolean }) => void): void { this.prefsCb = fn; }
  private emit(): void { for (const f of this.changed) f(); }
  private savePrefs(): void { this.prefsCb({ characterIds: [...this.ticked], every: this.every }); }

  /** The host can set waypoints at all (the API is 1.8.0 and the manifest lists the scope). */
  get available(): boolean { return typeof this.d.esi?.setWaypoints === 'function' && this.d.characters !== undefined; }

  /** Reads the characters, the groups and the stored routes. Characters that are gone leave the selection and the store. Never throws. */
  async refresh(): Promise<void> {
    // A failed read (a sidecar still starting) changes nothing: the selection and the stored routes are not pruned or saved on an empty answer.
    let listed = false;
    try {
      const characters = (await this.d.characters?.list()) ?? [], groups = (await this.d.characters?.groups()) ?? [];
      this.characters = characters; this.groups = groups; listed = true;
    } catch { /* keep what was read before */ }
    try { this.sent = parseSent(await this.d.storage.get({ key: SENT_KEY })); this.sentRead = true; } catch { /* keep the stored routes in memory */ }
    if (!listed) { this.emit(); return; }
    const ids = new Set(this.characters.map(c => c.id));
    const before = this.ticked.size;
    this.ticked = new Set([...this.ticked].filter(id => ids.has(id)));
    this.sent = forgetSent(this.sent, ids);
    if (this.ticked.size !== before) this.savePrefs();
    this.emit();
  }

  private name(id: number): string { return this.characters.find(c => c.id === id)?.name ?? 'A character'; }

  toggle(id: number): void {
    if (!this.characters.some(c => c.id === id)) return;
    if (this.ticked.has(id)) this.ticked.delete(id); else if (this.ticked.size < MAX_TARGETS) this.ticked.add(id);
    this.afterPick();
  }
  /** A group ticks all its members, or unticks them when they are all ticked already. */
  toggleGroup(groupId: string): void {
    const g = this.groups.find(x => x.id === groupId); if (!g) return;
    const ids = g.characterIds.filter(id => this.characters.some(c => c.id === id));
    if (ids.every(id => this.ticked.has(id))) for (const id of ids) this.ticked.delete(id);
    else for (const id of ids) if (this.ticked.size < MAX_TARGETS) this.ticked.add(id);
    this.afterPick();
  }
  setEvery(on: boolean): void { this.every = on; this.lines = []; this.error = null; this.savePrefs(); this.emit(); }
  private afterPick(): void { this.lines = []; this.error = null; this.savePrefs(); this.emit(); }

  /** The group whose members are exactly the ticked ones, if any. */
  tickedGroup(): CharacterGroup | null {
    return this.groups.find(g => g.characterIds.length === this.ticked.size && g.characterIds.every(id => this.ticked.has(id))) ?? null;
  }
  /** "Send to EVE · Miners (3)" and the like. */
  label(): string {
    const n = this.ticked.size;
    if (n === 0) return 'Send to EVE';
    const g = this.tickedGroup();
    if (g) return `Send to EVE · ${g.name} (${n})`;
    if (n === 1) return `Send to EVE · ${this.name([...this.ticked][0])}`;
    return `Send to EVE · ${n} characters`;
  }

  private indices(u: Universe, ids: readonly number[]): Set<number> {
    const out = new Set<number>();
    for (const id of ids) { const k = u.byId.get(id); if (k !== undefined) out.add(k); }
    return out;
  }
  /** The avoid list as a search between the two sees it: the pilot's own ends (From, the chosen target) are never avoided. */
  private avoidBetween(u: Universe, ids: readonly number[], from: number, to: number): Set<number> {
    const out = this.indices(u, ids); out.delete(from); out.delete(to);
    return out;
  }
  private network(useJb: boolean): BridgeMap | undefined {
    const jb = useJb ? this.d.bridges?.() : undefined;
    return jb && jb.size > 0 ? jb : undefined;
  }
  /** The avoid list or the Zarzakh switch makes this route differ from the plain one, which is what the game would fly: send every jump. */
  private forced(route: SendRoute): boolean {
    const u = this.d.universe(), rules = this.d.rules?.(), nodes = legNodes(route);
    if (!u || !rules || nodes.length < 2) return false;
    return rulesChangeRoute(u, nodes[0], nodes[nodes.length - 1], route.mode, this.avoidBetween(u, rules.avoid, nodes[0], nodes[nodes.length - 1]), this.network(route.useJb), rules.throughZarzakh === true);
  }
  /** The avoid list or the Zarzakh switch leaves no route to the target: nothing may be sent, the game would fly through what the pilot keeps out. */
  blocked(route: SendRoute): boolean {
    const u = this.d.universe(), rules = this.d.rules?.();
    if (!u || !rules || route.wormholeHops?.some(Boolean)) return false;
    const a = u.byId.get(route.from), b = u.byId.get(route.to);
    if (a === undefined || b === undefined) return false;
    if (a === b) return false;   // a menu send with no start: there is no route to check
    const jb = this.network(route.useJb), avoid = this.avoidBetween(u, rules.avoid, a, b);
    return findDrawnRoute(u, a, b, route.mode, avoid, jb, rules.throughZarzakh === true) === null && findDrawnRoute(u, a, b, route.mode, new Set(), jb, true) !== null;
  }
  /** The every-jump switch is on because of the avoid list or Zarzakh: the pilot cannot turn it off. */
  everyForced(route: RouteSnapshot | null): boolean { return !!route && this.forced(route) && !this.tooLongForEvery(route); }
  /** A request made earlier, under the avoid list and the Zarzakh switch of now (a resend): the path is found again, or dropped when there is none. */
  current(route: SendRoute): SendRoute {
    const u = this.d.universe(), rules = this.d.rules?.();
    if (!u || !rules) return route;
    const out: SendRoute = { ...route, avoid: rules.avoid };
    if (!route.path || route.wormholeHops?.some(Boolean)) return out;
    const a = u.byId.get(route.from), b = u.byId.get(route.to);
    const path = a === undefined || b === undefined ? null : findDrawnRoute(u, a, b, route.mode, this.avoidBetween(u, rules.avoid, a, b), this.network(route.useJb), rules.throughZarzakh === true);
    if (path) out.path = path; else delete out.path;
    return out;
  }

  /** What the system the plan would send is, for the hint line, and whether the route can go the chosen way. */
  plan(route: RouteSnapshot | null): { ok: true; ids: number[] } | { ok: false; reason: 'no_route' | 'too_long' } {
    const u = this.d.universe();
    if (!route || !u) return { ok: false, reason: 'no_route' };
    return waypointPlan(u, route.path, this.everyFor(route) ? 'every' : 'destination', legOpts(route));
  }
  /** The switch as it acts on this route: a route over the host's limit goes as its destination, and the panel shows the switch off with the reason (as on the board). */
  everyFor(route: RouteSnapshot | null): boolean { return (this.every || (!!route && this.forced(route))) && !this.tooLongForEvery(route); }
  /** The every-jump switch cannot be on for this route: it has more systems than the host takes. */
  tooLongForEvery(route: RouteSnapshot | null): boolean {
    const u = this.d.universe();
    if (!route || !u || legNodes(route).length < 2) return false;
    const nodes = legNodes(route);
    return waypointPlan(u, route.path, 'every', legOpts(route)).ok === false || Math.max(1, this.ticked.size) * (nodes.length - 1) > MAX_CALLS;
  }
  hint(route: RouteSnapshot | null): { text: string; warn: boolean } {
    const u = this.d.universe();
    if (!this.available) return { text: 'This map cannot set waypoints. Update the plugin permissions in Plugins.', warn: true };
    if (this.characters.length === 0) return { text: 'Add a character in Characters to send a route.', warn: false };
    if (route && this.blocked(route)) return { text: BLOCKED_TEXT, warn: true };
    const p = this.plan(route);
    if (!p.ok || !u) return { text: '', warn: false };
    if (!this.everyFor(route) && this.forced(route!)) return { text: TOO_LONG_TEXT, warn: true };   // forced and still off: past the host's limits
    if (!this.everyFor(route)) return { text: `Sends ${u.names[legNodes(route!).at(-1)!]} to the autopilot. The game picks its own path.`, warn: false };
    if (!this.every && this.forced(route!)) return { text: 'Sends every jump: your avoid list or Zarzakh changes this route.', warn: false };
    return { text: `Sends ${p.ids.length} waypoints in order: ${p.ids.map(id => u.names[u.byId.get(id) ?? 0]).join(', ')}.`, warn: false };
  }
  /** Why the switch is off for this route, or null. */
  everyNote(route: RouteSnapshot | null): string | null {
    if (!this.every || !this.tooLongForEvery(route)) return null;
    return everyLimitNote(legNodes(route!).length - 1, this.ticked.size);
  }
  /** Ready to send: a route, someone ticked, and a plan. */
  canSend(route: RouteSnapshot | null): boolean { return this.available && !this.busy && this.ticked.size > 0 && this.plan(route).ok && !this.blocked(route!); }

  /** Call from the click handler, synchronously from the click. The `route` and the selection are already in memory. Resolves when the host has answered. */
  async send(route: RouteSnapshot): Promise<void> {
    const plan = this.plan(route);
    const setWaypoints = this.d.esi?.setWaypoints;
    if (!plan.ok || this.busy || this.ticked.size === 0 || !setWaypoints || this.blocked(route)) return;
    const gen = this.gen;
    const ids = [...this.ticked];
    const hops: WaypointHops = this.everyFor(route) ? 'every' : 'destination';
    const prev = this.previous(ids);
    try {
      this.busy = true; this.lines = []; this.error = null; this.emit();
      const res = await setWaypoints.call(this.d.esi, { characterIds: ids, destinationIds: plan.ids, clearOtherWaypoints: true });
      this.learn(res);
      const names = new Map(this.characters.map(c => [c.id, c.name] as const));
      if (gen === this.gen) this.lines = resultLines(res, names, plan.ids.length);
      const done = res.filter(r => r.ok).map(r => r.characterId);
      if (done.length) {
        this.undoSet = done.map(id => ({ id, prev: prev.get(id) ?? null })); this.undoSeq++;
        this.sent = recordSent(this.sent, done, { from: route.from, to: route.to, mode: route.mode, avoid: [...route.avoid], useJb: route.useJb, hops, at: (this.d.now ?? Date.now)() });
        if (this.sentRead) { try { await this.d.storage.set({ key: SENT_KEY, value: this.sent }); } catch { /* the route went to the game; only the memory of it is lost */ } }
      }
    } catch (e) {
      if (gen === this.gen) this.error = sendError(e);
      if ((e as { code?: unknown })?.code === 'not_found') void this.refresh();
    } finally { this.busy = false; this.emit(); }
  }

  /** A menu or shortcut send to explicit targets (at most MAX_TARGETS). It leaves `ticked`, the prefs, `lines` and `error` alone, records each success like `send`, and resolves when the host has
   *  answered. Call it from the click handler: the host call starts synchronously (the gesture credit lasts one second). Never throws. */
  sendTo(targetIds: readonly number[], route: SendRoute, hops: WaypointHops): Promise<SendToResult> { return this.run(targetIds, route, hops, true); }

  private async run(targetIds: readonly number[], route: SendRoute, hops: WaypointHops, capture: boolean): Promise<SendToResult> {
    const none = (skipped: NonNullable<SendToResult['skipped']>): SendToResult => ({ seq: null, skipped, results: [], lines: [], error: null, waypoints: 0, hops });
    const setWaypoints = this.d.esi?.setWaypoints, u = this.d.universe();
    if (!this.available || !setWaypoints) return none('unavailable');
    if (this.busy) return none('busy');
    const ids = [...new Set(targetIds)];
    if (ids.length === 0) return none('no_targets');
    if (ids.length > MAX_TARGETS) return none('too_many');
    if (this.blocked(route)) return none('blocked');
    let tooLong = false;
    if (hops === 'destination' && u && route.path && this.forced(route)) {
      const all = waypointPlan(u, route.path, 'every', legOpts(route));
      if (all.ok && ids.length * all.ids.length <= MAX_CALLS) hops = 'every';
      else tooLong = true;   // past the host's limits the destination goes and the game picks its way
    }
    let dests: number[] = [route.to];
    const legged = route.wormholeHops?.some(Boolean) === true;
    if (legged || hops === 'every') {
      const plan = u && route.path ? waypointPlan(u, route.path, hops, legOpts(route)) : null;
      if (!plan?.ok || (hops === 'every' && ids.length * plan.ids.length > MAX_CALLS)) return none('no_plan');
      dests = plan.ids;
    }
    const prev = this.previous(ids);
    try {
      this.busy = true; this.emit();
      const res = await setWaypoints.call(this.d.esi, { characterIds: ids, destinationIds: dests, clearOtherWaypoints: true });
      this.learn(res);
      const lines = resultLines(res, new Map(this.characters.map(c => [c.id, c.name] as const)), dests.length);
      const done = res.filter(r => r.ok).map(r => r.characterId);
      let seq: number | null = null;
      if (done.length) {
        if (capture) { this.undoSet = done.map(id => ({ id, prev: prev.get(id) ?? null })); seq = ++this.undoSeq; }
        this.sent = recordSent(this.sent, done, { from: route.from, to: route.to, mode: route.mode, avoid: [...route.avoid], useJb: route.useJb, hops, at: (this.d.now ?? Date.now)() });
        if (this.sentRead) { try { await this.d.storage.set({ key: SENT_KEY, value: this.sent }); } catch { /* the route went to the game; only the memory of it is lost */ } }
      }
      return { seq, skipped: null, results: res, lines, error: null, waypoints: dests.length, hops, ...(tooLong ? { tooLong: true as const } : {}) };
    } catch (e) {
      if ((e as { code?: unknown })?.code === 'not_found') void this.refresh();
      return { seq: null, skipped: null, results: [], lines: [], error: sendError(e, 'menu'), waypoints: dests.length, hops };
    } finally { this.busy = false; this.emit(); }
  }

  /** Remembers who needs to sign in again, from the raw results (`!ok && code === 'not_permitted'`); a success forgets it. */
  private learn(res: EsiWaypointsResult): void {
    for (const r of res) { if (r.ok) this.lastFail.delete(r.characterId); else if (r.code === 'not_permitted') this.lastFail.set(r.characterId, 'reauth'); }
  }

  /** Last send's targets that went through, each with the route it replaced (null: none). */
  private undoSet: { id: number; prev: SentRoute | null }[] = [];
  /** Bumped each time a send replaces the Undo set: a toast keeps the number of the send it shows, so its Undo cannot act on a later send. */
  undoSeq = 0;
  /** Something is left to undo (cheap: no route search). */
  canUndo(): boolean { return this.undoSet.length > 0; }
  private stale(seq?: number): boolean { return seq !== undefined && seq !== this.undoSeq; }
  /** The stored route of each id right now (read before a send replaces it). */
  private previous(ids: readonly number[]): Map<number, SentRoute | null> { return new Map(ids.map(id => [id, this.sent[String(id)] ?? null] as const)); }

  /** What Undo offers for the last send: the targets that went through grouped by the route they had before, one button per distinct route (most characters first), and the characters
   *  that had none. Null: nothing to undo. */
  undoOptions(bridges?: BridgeMap, seq?: number): UndoOptions | null {
    if (this.undoSet.length === 0 || this.stale(seq)) return null;
    const u = this.d.universe();
    const groups = new Map<string, { route: SentRoute; ids: number[] }>(), none: number[] = [];
    for (const { id, prev } of this.undoSet) {
      if (!prev) { none.push(id); continue; }
      // A destination-only route is just its destination: the other inputs do not tell two such sends apart.
      const k = JSON.stringify(prev.hops === 'destination' ? [prev.to, 'destination'] : [prev.from, prev.to, prev.mode, prev.avoid, prev.useJb, prev.hops]);
      const g = groups.get(k); if (g) g.ids.push(id); else groups.set(k, { route: prev, ids: [id] });
    }
    const buttons = [...groups.values()].sort((a, b) => b.ids.length - a.ids.length).map(g => {
      const di = u ? u.byId.get(g.route.to) : undefined;
      const prep = this.undoRoute(g.route, g.ids.length, bridges);
      return { label: `Back to ${u && di !== undefined ? u.names[di] : 'the earlier destination'} (${g.ids.length})`, characterIds: g.ids, route: g.route, disabled: !prep ? UNDO_TEXT.noRouteNow : g.ids.every(id => this.isOffline(id)) ? UNDO_TEXT.offline : null };
    });
    return { heading: UNDO_TEXT.heading, buttons, missing: none.length ? `No earlier map route for ${none.map(id => this.name(id)).join(', ')}.` : null };
  }

  /** The route to send for an earlier stored one: an every-jump one is found again from its inputs. Null: no path now (or it does not fit for `targets`). */
  private undoRoute(r: SentRoute, targets: number, bridges?: BridgeMap): SendRoute | null {
    const rules = this.d.rules?.();
    const base: SendRoute = { from: r.from, to: r.to, mode: r.mode, avoid: rules?.avoid ?? r.avoid, useJb: r.useJb };
    const u = this.d.universe();
    const a = u?.byId.get(r.from), b = u?.byId.get(r.to);
    if (!u || a === undefined || b === undefined) return r.hops === 'every' ? null : base;
    if (this.blocked(base)) return null;
    const path = findDrawnRoute(u, a, b, r.mode, this.avoidBetween(u, base.avoid, a, b), r.useJb && bridges && bridges.size > 0 ? bridges : undefined, rules?.throughZarzakh === true);
    if (r.hops !== 'every') return path && rules ? { ...base, path } : base;   // with a path, the send can still go every jump
    const plan = path ? waypointPlan(u, path, 'every') : null;
    if (!path || !plan?.ok || targets * plan.ids.length > MAX_CALLS) return null;
    return { ...base, path };
  }

  /** The Undo action. One earlier route for all targets: sends it now (one call). Otherwise no call: the chooser to show (`undoOptions`). Call from the click handler. */
  async undo(bridges?: BridgeMap, seq?: number): Promise<UndoOutcome> {
    const o = this.undoOptions(bridges, seq);
    if (!o) return { kind: 'none' };
    if (o.buttons.length === 1 && o.missing === null && o.buttons[0].disabled === null) return this.undoButton(o.buttons[0], bridges, seq);
    if (o.buttons.length === 1 && o.missing === null && o.buttons[0].disabled === UNDO_TEXT.offline) return { kind: 'offline', names: o.buttons[0].characterIds.map(id => this.name(id)) };   // one route, nobody on it online: say so, no chooser
    return { kind: 'chooser', options: o };
  }
  /** Set by the app: true for a character with no EVE window (window list granted). Undo skips those. */
  isOffline: (id: number) => boolean = () => false;
  /** A chooser button: sends that earlier route to its characters, one call per click. The characters that went back leave the Undo set. */
  async undoButton(b: UndoButton, bridges?: BridgeMap, seq?: number): Promise<UndoOutcome> {
    if (this.stale(seq)) return { kind: 'none' };
    const r = b.disabled === null ? this.undoRoute(b.route, b.characterIds.length, bridges) : null;
    if (!r) return { kind: 'none' };
    const ids = b.characterIds.filter(id => !this.isOffline(id));   // a character that logged out since would ignore the route
    const left = b.characterIds.filter(id => this.isOffline(id)).map(id => this.name(id));
    if (ids.length === 0) return { kind: 'offline', names: left };
    const res = await this.run(ids, r, b.route.hops, false);
    const ok = new Set(res.results.filter(x => x.ok).map(x => x.characterId));
    this.undoSet = this.undoSet.filter(e => !ok.has(e.id));
    if (this.undoSet.every(e => e.prev === null)) this.undoSet = [];
    return left.length ? { kind: 'restored', count: ok.size, result: res, left } : { kind: 'restored', count: ok.size, result: res };
  }

  /** Characters with a stored route, newest first. */
  menu(): SentMenuRow[] {
    return Object.entries(this.sent).map(([k, route]) => ({ characterId: Number(k), name: this.name(Number(k)), route }))
      .filter(r => this.characters.some(c => c.id === r.characterId)).sort((a, b) => b.route.at - a.route.at);
  }
  /** The result of a menu send, shown under the Route panel's Send to EVE (the panel's own `send` fills these itself). */
  showResult(lines: ResultLine[], error: string | null): void { this.lines = lines; this.error = error; this.emit(); }
  clearResult(): void { this.gen++; if (this.lines.length || this.error) { this.lines = []; this.error = null; this.emit(); } }
}

/** The toast when the host call went out but drawing its outcome threw: neutral, so the user does not send the route a second time. */
export const SENT_UNSHOWN = 'The route went to EVE; its result could not be shown.';

/** A whole-call failure in words the panel shows (as on the board); `menu`: the wording of the menu and shortcut toast for a lost gesture credit. */
export function sendError(e: unknown, surface: 'panel' | 'menu' = 'panel'): string {
  const c = e as { code?: unknown; message?: unknown } | null;
  if (c?.code === 'not_found') return 'A character is no longer available. Pick again.';
  if (c?.code === 'not_permitted' && typeof c.message === 'string' && c.message.startsWith('no user gesture')) return surface === 'menu' ? 'The click was held too long. Click again.' : 'Press the button again.';
  if (c?.code === 'not_permitted') return 'The host did not accept the request: this plugin may not set waypoints. Update the plugin permissions in Plugins.';
  if (c?.code === 'bad_params') return 'The host refused the request as written.';
  return 'The host could not send the route. Try again.';
}
