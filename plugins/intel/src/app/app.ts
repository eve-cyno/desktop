// The Intel app: lines in, feed rows and map markers out. No DOM and no host: the page injects both. Feed rows live in memory only; storage gets region counts (here) and the view choices (the Show and left-out state sets, the three map switches, the Roam targets form; pages/main.ts), nothing else.
import type { DataApiResult } from '@eve-cyno/plugin-api';
import type { Universe } from '../data/universe.js';
import type { ShipTable } from '../data/ships.js';
import { DETECT_DSCAN, DETECT_LOCAL, detect, splitChat, type DetectOptions } from '../logic/detect.js';
import { nearestTo } from '../logic/distance.js';
import { ACTIVITY_TOOL, KILLS_TOOL, NO_CHARACTER, readActivity, readKills, type KillsView } from '../logic/kills.js';
import type { CharacterAt } from '../logic/location.js';
import { killMarker, markerId, toMarker, type MapMarker } from '../logic/markers.js';
import { parseLine, type ParsedLine } from '../logic/parse.js';
import type { ChannelRegions } from '../logic/regions.js';
import { resolveWord } from '../logic/resolve.js';
import { trustedTime, type StateChange, type SystemState } from '../logic/state.js';

const FEED_MAX = 2000;
const FOLLOW_MS = 120_000;    // a speaker's system stands this long for lines that name none
const SAVE_MS = 60_000;
const NAME_WORDS_MAX = 3;     // a run of more leftover words is no pilot
const SYSTEM_SPEAKER = 'EVE System';
const NO_REGIONS: ReadonlySet<number> = new Set();
const KILLS_TTL_MS = 60 * 60_000;   // the list covers the last hour, so the mark is about as good
const ROUTE_TTL_MS = 60 * 60_000;
const NO_DATA: KillsView = { state: 'refused', message: 'The data API is not available right now.' };
const NO_MAP = 'The map did not answer: no route drawn.';

/** `at` is the log time, never in the future (what the row shows and what follow-ups compare). `heard` is the time state goes by. */
export interface FeedRow { id: number; at: number; heard: number; channel: string | null; speaker: string; line: string; parsed: ParsedLine }
export interface IntakeSource { channel: string | null; speaker: string; at: number }
export type IntakeResult =
  | { kind: 'other' }
  | { kind: 'read'; lines: number; reports: number }
  | { kind: 'local'; count: number; system: number /* -1: the page has to ask */ };
export interface MapOutput { put(m: MapMarker): void; remove(id: string): void; setAll(markers: () => MapMarker[]): void; state(): 'ok' | 'missing' }
/** What a click reaches. Nothing else in the app talks to the network or sets anything in the game. */
export interface OnDemand {
  tools(): Promise<{ name: string }[]>;
  call(p: { tool: string; arguments: Record<string, unknown> }): Promise<DataApiResult>;
  map(method: string, params: unknown): Promise<any>;
  setWaypoint(p: { characterId: number; destinationId: number }): Promise<true>;
  characters(): CharacterAt[];
}
export interface AppDeps {
  universe: Universe; ships: ShipTable; state: SystemState; writer: MapOutput; regions: ChannelRegions;
  now: () => number; saveRegions: (json: unknown) => void; detect?: DetectOptions;
  demand?: OnDemand; killsLayer?: MapOutput;
}

/** Any word can be a system's name: `bar`, `reset`, `006`. Pasted or copied text with no surer name is intel only if the rest of it reads so. */
const readsLikeIntel = (p: ParsedLine): boolean =>
  (p.kind === 'clear' || p.ships.length > 0 || p.plus !== null || p.flags.some(f => f !== 'link')) && p.pilots.every(n => n.split(' ').length <= NAME_WORDS_MAX);

export class App {
  private feed: FeedRow[] = [];
  private nextId = 1;
  private last = new Map<string, { system: number; at: number; seen: number }>();   // per channel and speaker; `at` is log time, `seen` the PC clock
  private dirty = false;
  private savedAt = -Infinity;
  private listener: () => void = () => undefined;
  private reported: (c: StateChange) => void = () => undefined;
  private killMarks = new Map<number, MapMarker>();   // per system id
  private killsDrawn = false;

  constructor(private d: AppDeps) {}

  async start(): Promise<void> { this.d.writer.setAll(() => this.d.state.open().map(e => toMarker(e, this.d.universe))); }

  onChange(fn: () => void): void { this.listener = fn; }
  /** Every change a line or a click made. The alarm reads them; a paste or a click arrives marked silent. */
  onReport(fn: (c: StateChange) => void): void { this.reported = fn; }
  /** Something the page shows changed outside the feed. */
  touch(): void { this.listener(); }
  /** Newest first. */
  rows(): FeedRow[] { return [...this.feed].reverse(); }
  openCount(): number { return this.d.state.open().length; }

  /** A channel line is read as it is. Pasted text goes through the detector first, and what it refuses is dropped here, never kept. */
  intake(text: string, source: IntakeSource): IntakeResult {
    if (source.channel !== null) return this.read([text], 1, source);
    const found = detect(text, this.d.detect ?? { local: DETECT_LOCAL, dscan: DETECT_DSCAN });
    if (found.kind === 'local') return this.local(found.lines, source.at);
    if (found.kind !== 'intel') return { kind: 'other' };
    return this.read(found.lines, found.total, source);
  }

  /** A batch of channel lines: one refresh, however many came. */
  intakeBatch(lines: (IntakeSource & { text: string })[]): void {
    for (const l of lines) if (l.speaker !== SYSTEM_SPEAKER) this.readLine(l.text, l);
    this.listener();
  }

  /** The newest row on a system, for a click on its notification. */
  rowOf(system: number): FeedRow | undefined { return this.rows().find(r => r.parsed.system === system); }

  /** The user chose a system for an uncertain line. It writes the report, which stays silent: a click never alarms. */
  pickCandidate(rowId: number, system: number): void {
    const row = this.feed.find(r => r.id === rowId);
    if (row === undefined || row.parsed.confidence !== 'ambiguous' || !row.parsed.candidates.includes(system)) return;
    row.parsed = { ...row.parsed, system, confidence: 'exact', candidates: [system] };
    if (!this.d.state.stale(row.heard) && !this.d.state.outdated(row.heard, system)) this.publish(this.d.state.apply(row.parsed, row.heard, true));
    this.remember(row, row.parsed);
    this.listener();
  }

  /** A Local list once its system is known. */
  addLocal(system: number, count: number, at: number): void {
    this.publish(this.d.state.applyLocal(system, count, at));
    this.listener();
  }

  /** The online characters a route can start from and a waypoint can go to. */
  characters(): CharacterAt[] { return this.d.demand?.characters() ?? []; }

  /** On a click. Only the system's name leaves: no character, no location, no line. */
  async kills(system: number): Promise<KillsView> {
    const d = this.d.demand, name = this.d.universe.names[system];
    if (d === undefined || name === undefined) return NO_DATA;
    try {
      const tools = await d.tools();
      const view = tools.some(t => t.name === KILLS_TOOL)
        ? answered(await d.call({ tool: KILLS_TOOL, arguments: { system: name } }), readKills)
        : answered(await d.call({ tool: ACTIVITY_TOOL, arguments: { systems: [name] } }), readActivity);
      if (view.state === 'ready' || view.state === 'empty') this.markKills(system, view.state === 'ready' ? view.kills.length : 0);
      return view;
    } catch (e) {
      return codeOf(e) === 'rate_limited' ? { state: 'quota', retryAfterSec: null } : NO_DATA;
    }
  }

  /** On a click: the nearest online selected character to the system, with the user's bridges, drawn in `routes`. The start goes to the map and nowhere else. */
  async route(system: number): Promise<string> {
    const u = this.d.universe, d = this.d.demand, name = u.names[system];
    if (d === undefined || name === undefined) return NO_MAP;
    const from = nearestTo(u, system, d.characters());
    if (from === null) return NO_CHARACTER;
    if (from.system === system) return `${from.label} is already in ${name}.`;
    try {
      const r = await d.map('route', { from: u.ids[from.system], to: u.ids[system], type: 'gate', useJumpBridges: true });
      const legs: number[] = Array.isArray(r?.legs) ? r.legs.map((l: { id?: unknown }) => l?.id).filter((id: unknown): id is number => typeof id === 'number') : [];
      if (r?.found !== true || legs.length < 2) return `No route from ${from.label} to ${name}.`;
      const drawn = await d.map('setLayer', { layerId: 'routes', label: 'Route', routes: [{ id: 'route', type: 'gate', legs, label: `To ${name}`, expiresAt: this.d.now() + ROUTE_TTL_MS }] });
      if ((drawn?.skippedCount ?? 0) > 0) return NO_MAP;
      const jumps = legs.length - 1;
      return `Route on the map: ${jumps} ${jumps === 1 ? 'jump' : 'jumps'} from ${from.label}.`;
    } catch {
      return NO_MAP;
    }
  }

  /** On a click, one waypoint per click: the host spends the click's gesture. */
  async waypoint(system: number, characterId: number): Promise<string> {
    const u = this.d.universe, d = this.d.demand, name = u.names[system];
    if (d === undefined || name === undefined) return NOT_SET;
    const who = d.characters().find(c => c.id === characterId)?.label ?? 'That character';
    try {
      await d.setWaypoint({ characterId, destinationId: u.ids[system] });
      return `Waypoint set for ${who}: ${name}.`;
    } catch (e) {
      return refusedWaypoint(e, who);
    }
  }

  /** Runs once a second: what expired leaves the map, and the region counts are saved at most every SAVE_MS. */
  tick(): void {
    const now = this.d.now();
    for (const c of this.d.state.tick()) this.d.writer.remove(markerId(this.d.universe.ids[c.entry.system]));
    for (const [k, v] of this.last) if (now - v.seen > FOLLOW_MS) this.last.delete(k);
    if (this.dirty && now - this.savedAt >= SAVE_MS) {
      this.dirty = false; this.savedAt = now;
      this.d.saveRegions(this.d.regions.toJSON());
    }
    this.listener();
  }

  private read(lines: string[], total: number, source: IntakeSource): IntakeResult {
    let reports = 0;
    for (const raw of lines) {
      const chat = source.channel === null ? splitChat(raw) : { speaker: source.speaker, text: raw, at: null };
      if (chat.speaker === SYSTEM_SPEAKER) continue;
      if (this.readLine(chat.text, { ...source, speaker: chat.speaker || source.speaker, at: chat.at ?? source.at })) reports++;
    }
    this.listener();
    return source.channel === null && reports === 0 ? { kind: 'other' } : { kind: 'read', lines: total, reports };
  }

  /** True when the line says something the feed lists. Chatter and questions leave no trace. */
  private readLine(text: string, s: IntakeSource): boolean {
    // With no speaker no line follows another: a copied `clear` is not about the last paste.
    const known = s.speaker === '' ? undefined : this.last.get(key(s.channel, s.speaker));
    const lastSystem = known !== undefined && Math.abs(s.at - known.at) <= FOLLOW_MS ? known.system : -1;
    const trusted = s.channel === null ? NO_REGIONS : this.d.regions.trusted(s.channel);
    const parsed = parseLine(text, { u: this.d.universe, ships: this.d.ships, trusted, lastSystem });
    if (s.channel !== null && parsed.fromLast !== true && parsed.candidates.length === 1) {
      this.d.regions.observe(s.channel, parsed.candidates[0]);   // plain-word names count too, while they are still uncertain
      this.dirty = true;
    }
    if (s.channel === null && parsed.confidence === 'ambiguous' && !readsLikeIntel(parsed)) return false;
    const stale = parsed.system >= 0 && (s.channel === null ? this.d.state.stale(s.at) || this.d.state.outdated(s.at, parsed.system) : this.d.state.cleared(s.at, parsed.system));   // an old line pasted: the feed shows it, the map has no use for it
    const change = stale ? null : this.d.state.apply(parsed, s.at, s.channel === null);
    this.publish(change);
    this.remember(s, parsed);
    if (change === null && !stale && parsed.confidence !== 'ambiguous') return false;
    const now = this.d.now();
    const at = Math.min(s.at, now);
    this.feed.push({ id: this.nextId++, at, heard: s.channel === null ? at : trustedTime(s.at, now), channel: s.channel, speaker: s.speaker, line: text, parsed });
    if (this.feed.length > FEED_MAX) this.feed.shift();
    return true;
  }

  private local(lines: string[], at: number): IntakeResult {
    const u = this.d.universe;
    const named = lines.map(l => resolveWord(u, l.toLowerCase(), NO_REGIONS)).find(r => r?.confidence === 'exact');
    if (named == null) return { kind: 'local', count: lines.length, system: -1 };
    const count = lines.length - 1;
    this.addLocal(named.index, count, at);
    return { kind: 'local', count, system: named.index };
  }

  /** The first mark also creates the sub-layer; it does not exist before a click. A quiet hour takes the old mark off. */
  private markKills(system: number, count: number): void {
    const layer = this.d.killsLayer;
    if (layer === undefined) return;
    const id = this.d.universe.ids[system], now = this.d.now();
    const first = this.killMarks.size === 0 && !this.killsDrawn;
    for (const [k, m] of this.killMarks) if (m.expiresAt <= now) this.killMarks.delete(k);
    if (count === 0) {
      if (this.killMarks.delete(id)) layer.remove(`k${id}`);
      return;
    }
    const m = killMarker(id, count, now, now + KILLS_TTL_MS);
    this.killMarks.set(id, m);
    this.killsDrawn = true;
    if (first) layer.setAll(() => [...this.killMarks.values()].filter(k => k.expiresAt > this.d.now())); else layer.put(m);
  }

  private publish(change: StateChange | null): void {
    if (change === null) return;
    if (change.entry.closed) this.d.writer.remove(markerId(this.d.universe.ids[change.entry.system]));
    else this.d.writer.put(toMarker(change.entry, this.d.universe));
    this.reported(change);
  }

  private remember(s: { channel: string | null; speaker: string; at: number }, p: ParsedLine): void {
    if (p.system >= 0 && p.fromLast !== true && s.speaker !== '') this.last.set(key(s.channel, s.speaker), { system: p.system, at: s.at, seen: this.d.now() });
  }
}

const key = (channel: string | null, speaker: string): string => JSON.stringify([channel, speaker]);

const NOT_SET = 'The waypoint was not set.';
const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code;

/** `quota` is a normal state with its wait. Every other reason carries a sentence the host wrote. */
function answered(r: DataApiResult, read: (data: unknown, attribution: Extract<DataApiResult, { ok: true }>['attribution']) => KillsView | null): KillsView {
  if (!r.ok) return r.reason === 'quota' ? { state: 'quota', retryAfterSec: r.retryAfterSec ?? null } : { state: 'refused', message: r.message };
  return read(r.data, r.attribution) ?? NO_DATA;
}

/** The host says `not_permitted` for a click that came too late, and for a token without the scope: only that message says to re-authorise. */
function refusedWaypoint(e: unknown, who: string): string {
  const code = codeOf(e), message = (e as { message?: unknown } | null)?.message;
  if (code === 'not_permitted') {
    return typeof message === 'string' && /re-?authori[sz]e/i.test(message)
      ? `${who} has not allowed waypoints. Re-authorise the character in Settings, Characters.`
      : 'The click came too late. Click again.';
  }
  if (code === 'not_found') return `${who} is not selected for Intel any more.`;
  if (code === 'rate_limited') return 'ESI is busy. Try again in a minute.';
  return NOT_SET;
}
