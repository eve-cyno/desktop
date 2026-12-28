// Where the user is: the selected characters that are online, by ESI, and the home systems from the settings. The page keeps a location in memory (cynod's ESI cache holds the answer as it holds any): it never reaches a marker or a Data API call, and the map gets it only as the start of a route the user clicked.
import type { Universe } from '../data/universe.js';

const ONLINE_MS = 60_000;
const LOCATION_MS = 10_000;
const LIST_MS = 60_000;
const STALE_MS = 60_000;      // ESI failing this long: the last place is no longer trusted
const PER_POLL = 10;          // one location call per poll for each 10 online characters: a poll a second gives each character one call in 10 s

export interface Reference { label: string; system: number; kind: 'character' | 'home' }
export type ProblemReason = 'offline' | 'stale' | 'unknown-system' | 'reauth';
export interface CharacterAt { id: number; label: string; system: number }
export interface LocationProblem { label: string; reason: ProblemReason }
type EsiGet = (id: number, path: string) => Promise<{ status: number; body: any }>;

interface Tracked {
  id: number; name: string;
  online: boolean;
  system: number;              // index, -1: not known
  onlineDue: number; locationDue: number;
  okAt: number;                // the last answer that settled where the character is: a place, or offline
  problem: ProblemReason | null;
}

const failed = Symbol('failed');

export class LocationTracker {
  private chars = new Map<number, Tracked>();
  private homes: Reference[] = [];
  private listDue = -Infinity;
  private running = false;

  constructor(private o: { esiGet: EsiGet; characters: () => Promise<{ id: number; name: string }[]>; u: Universe; now: () => number; onChange: (moved: Reference[]) => void }) {}

  /** Runs what is due. The page calls it once a second; a poll that overlaps a running one does nothing. */
  async poll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.list();
      const now = this.o.now();
      const all = [...this.chars.values()];
      await Promise.all(all.filter(c => c.onlineDue <= now).map(c => this.checkOnline(c)));
      const online = all.filter(c => c.online && c.problem !== 'reauth');
      const budget = Math.ceil(online.length / PER_POLL);
      const due = online.filter(c => c.locationDue <= now).sort((a, b) => a.locationDue - b.locationDue).slice(0, budget);
      const moved = (await Promise.all(due.map(c => this.checkLocation(c)))).filter((r): r is Reference => r !== null);
      if (moved.length > 0) this.o.onChange(moved);
    } finally { this.running = false; }
  }

  /** One name per line, in any case. A name the table does not hold comes back in `unknown`. */
  setHomes(text: string): { unknown: string[] } {
    const homes = new Map<number, Reference>(), unknown: string[] = [];
    for (const raw of text.split(/\r?\n/)) {
      const name = raw.trim();
      if (name === '') continue;
      const i = this.o.u.byName.get(name.toLowerCase());
      if (i === undefined) { if (!unknown.includes(name)) unknown.push(name); continue; }
      homes.set(i, { label: this.o.u.names[i], system: i, kind: 'home' });
    }
    this.homes = [...homes.values()];
    return { unknown };
  }

  references(): Reference[] {
    const out: Reference[] = [];
    for (const c of this.chars.values()) if (c.online && c.system >= 0) out.push(this.ref(c));
    return [...out, ...this.homes];
  }

  /** The online characters with a usable location, and their ids: what a route starts from and a waypoint goes to. */
  characters(): CharacterAt[] {
    const out: CharacterAt[] = [];
    for (const c of this.chars.values()) if (c.online && c.system >= 0) out.push({ id: c.id, label: c.name, system: c.system });
    return out;
  }

  problems(): LocationProblem[] {
    const out: LocationProblem[] = [];
    for (const c of this.chars.values()) if (c.problem !== null) out.push({ label: c.name, reason: c.problem });
    return out;
  }

  private ref(c: Tracked): Reference { return { label: c.name, system: c.system, kind: 'character' }; }

  /** The character list is read at most once a minute; a list that cannot be read keeps what is known. */
  private async list(): Promise<void> {
    const now = this.o.now();
    if (now < this.listDue) return;
    this.listDue = now + LIST_MS;
    let list: { id: number; name: string }[];
    try { list = await this.o.characters(); } catch { return; }
    const ids = new Set(list.map(c => c.id));
    for (const id of this.chars.keys()) if (!ids.has(id)) this.chars.delete(id);
    for (const c of list) {
      const known = this.chars.get(c.id);
      if (known) known.name = c.name;
      else this.chars.set(c.id, { id: c.id, name: c.name, online: false, system: -1, onlineDue: now, locationDue: now, okAt: now, problem: null });
    }
  }

  private async get(c: Tracked, kind: 'online' | 'location'): Promise<unknown> {
    try {
      const r = await this.o.esiGet(c.id, `/characters/${c.id}/${kind}`);
      if (r.status === 200) return r.body;
      if (r.status === 401 || r.status === 403) this.reauth(c);
      else this.failure(c);
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown } | null;
      if (err?.code === 'not_permitted' || (err?.code === 'unavailable' && typeof err.message === 'string' && err.message.includes('re-authorization'))) this.reauth(c);
      else this.failure(c);
    }
    return failed;
  }

  private reauth(c: Tracked): void { c.problem = 'reauth'; c.system = -1; }

  private failure(c: Tracked): void {
    if (this.o.now() - c.okAt < STALE_MS) return;
    c.problem = 'stale';
    c.system = -1;
  }

  private async checkOnline(c: Tracked): Promise<void> {
    c.onlineDue = this.o.now() + ONLINE_MS;
    const body = await this.get(c, 'online');
    if (body === failed) return;
    const on = (body as { online?: unknown } | null)?.online;
    if (typeof on !== 'boolean') { this.failure(c); return; }
    if (c.problem === 'reauth') c.problem = null;
    if (on && !c.online) { c.locationDue = this.o.now(); c.okAt = this.o.now(); }
    c.online = on;
    if (!on) { c.okAt = this.o.now(); c.system = -1; c.problem = 'offline'; } else if (c.problem === 'offline') c.problem = null;
  }

  /** The reference when it changed: a move, or the first place after logging in. */
  private async checkLocation(c: Tracked): Promise<Reference | null> {
    c.locationDue = this.o.now() + LOCATION_MS;
    const body = await this.get(c, 'location');
    if (body === failed || !c.online) return null;
    const id = (body as { solar_system_id?: unknown } | null)?.solar_system_id;
    if (typeof id !== 'number') { this.failure(c); return null; }
    c.okAt = this.o.now();
    const system = this.o.u.byId.get(id) ?? -1;
    c.problem = system < 0 ? 'unknown-system' : null;
    if (system === c.system) return null;
    c.system = system;
    return system < 0 ? null : this.ref(c);
  }
}
