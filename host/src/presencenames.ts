// Universe names for the presence display: systems (through their constellation to the region), types and stations, from public ESI
// GETs, kept in <userData>/esi-names.json (universe names only, never character data): at most 5000 entries, least recently used dropped
// first, written at most once per 5 s. Structures are never looked up. Pure Node (no Electron).
import { writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';
import { readCache } from './presencefile';

export type EsiGet = (characterId: number | null, path: string) => Promise<{ status: number; body: unknown }>;
export type SystemName = { name: string; regionName?: string; security: number };
/** The synchronous view the formatters read: undefined while a name is not known yet. */
export type NameView = {
  system(id: number): SystemName | undefined;
  type(id: number): string | undefined;
  station(id: number): string | undefined;
};

export const NAMES_MAX = 5000;
export const NAME_MAX_CHARS = 100;
/** Failures of the path to ESI, not of the name: no back-off, the next ask tries again. */
const TRANSIENT = new Set(['rate_limited', 'paused', 'sidecar_down', 'keychain_unavailable', 'timeout']);
export const NAMES_WRITE_EVERY_MS = 5000;
const FAIL_RETRY_MS = 5 * 60_000;
/** Station ids are below 1e9; structure ids start at 1e12 and need a scope the bundle does not hold. */
const STRUCTURE_MIN = 1_000_000_000_000;

type Entry = { name?: string; security?: number; constellationId?: number; regionId?: number };
const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const rec = (x: unknown): Record<string, unknown> | undefined => (typeof x === 'object' && x !== null && !Array.isArray(x) ? x as Record<string, unknown> : undefined);
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? 'error';

export class NameCache {
  private map = new Map<string, Entry>(); // insertion order = least recently used first
  private inflight = new Map<string, Promise<Entry | null>>();
  private failedAt = new Map<string, number>();
  private dirty = false;
  private lastWrite = -Infinity;
  private locked = false;
  private warned = false;

  constructor(private readonly file: string, private readonly esiGet: EsiGet, private readonly now: () => number,
    private readonly write: (file: string, data: string) => void = writeFileAtomic, io?: ReadIO) { this.load(io); }

  size(): number { return this.map.size; }

  view(): NameView {
    return {
      system: id => this.peekSystem(id),
      type: id => this.get(`t:${id}`)?.name,
      station: id => this.get(`a:${id}`)?.name,
    };
  }

  async system(id: number): Promise<SystemName | null> {
    if (!isId(id)) return null;
    const sys = await this.fetch(`s:${id}`, `/universe/systems/${id}`, b => {
      const r = rec(b);
      return r && typeof r.name === 'string' && typeof r.security_status === 'number' && isId(r.constellation_id)
        ? { name: r.name.slice(0, NAME_MAX_CHARS), security: r.security_status, constellationId: r.constellation_id } : undefined;
    });
    if (!sys) return null;
    const con = await this.fetch(`c:${sys.constellationId}`, `/universe/constellations/${sys.constellationId}`, b => {
      const r = rec(b);
      return r && isId(r.region_id) ? { name: typeof r.name === 'string' ? r.name.slice(0, NAME_MAX_CHARS) : undefined, regionId: r.region_id } : undefined;
    });
    if (!con) return null;
    const reg = await this.fetch(`r:${con.regionId}`, `/universe/regions/${con.regionId}`, b => {
      const r = rec(b);
      return r && typeof r.name === 'string' ? { name: r.name.slice(0, NAME_MAX_CHARS) } : undefined;
    });
    if (!reg) return null;
    return { name: sys.name!, regionName: reg.name, security: sys.security! };
  }

  async type(id: number): Promise<string | null> {
    if (!isId(id)) return null;
    return (await this.fetch(`t:${id}`, `/universe/types/${id}`, nameOnly))?.name ?? null;
  }

  async station(id: number): Promise<string | null> {
    if (!isId(id) || id >= STRUCTURE_MIN) return null; // a structure: no call
    return (await this.fetch(`a:${id}`, `/universe/stations/${id}`, nameOnly))?.name ?? null;
  }

  /** Writes the file now when something changed. */
  flush(): void { if (this.dirty) this.writeNow(); }

  private peekSystem(id: number): SystemName | undefined {
    const s = this.get(`s:${id}`);
    if (!s || s.name === undefined || s.security === undefined) return undefined;
    const con = s.constellationId === undefined ? undefined : this.get(`c:${s.constellationId}`);
    const reg = con?.regionId === undefined ? undefined : this.get(`r:${con.regionId}`);
    return { name: s.name, security: s.security, ...(reg?.name === undefined ? {} : { regionName: reg.name }) };
  }

  /** A read counts as a use: the entry moves to the recent end. */
  private get(key: string): Entry | undefined {
    const e = this.map.get(key);
    if (e) { this.map.delete(key); this.map.set(key, e); }
    return e;
  }

  private async fetch(key: string, path: string, parse: (body: unknown) => Entry | undefined): Promise<Entry | null> {
    const hit = this.get(key);
    if (hit) return hit;
    const bad = this.failedAt.get(key);
    if (bad !== undefined && this.now() - bad < FAIL_RETRY_MS) return null;
    let p = this.inflight.get(key);
    if (!p) {
      p = (async () => {
        await null; // the entry is in `inflight` before anything below can finish
        try {
          const r = await this.esiGet(null, path);
          const e = r.status === 200 ? parse(r.body) : undefined;
          if (!e) { this.failedAt.set(key, this.now()); return null; }
          this.failedAt.delete(key);
          this.put(key, e);
          return e;
        } catch (e) {
          if (!TRANSIENT.has((e as { code?: unknown })?.code as string)) this.failedAt.set(key, this.now());
          return null;
        }
        finally { this.inflight.delete(key); }
      })();
      this.inflight.set(key, p);
    }
    return p;
  }

  private put(key: string, e: Entry): void {
    this.map.delete(key);
    this.map.set(key, e);
    while (this.map.size > NAMES_MAX) this.map.delete(this.map.keys().next().value as string);
    this.dirty = true;
    if (this.now() - this.lastWrite >= NAMES_WRITE_EVERY_MS) this.writeNow();
  }

  private load(io?: ReadIO): void {
    const r = readCache(this.file, v => rec(v) !== undefined, io);
    if (r.status === 'busy') { this.locked = true; console.warn('presence: names file locked, memory only'); return; }
    if (r.status !== 'ok') return; // missing, or corrupt and deleted: start empty
    const list = rec(r.value)?.entries;
    if (!Array.isArray(list)) return;
    for (const item of list.slice(-NAMES_MAX)) {
      if (!Array.isArray(item) || typeof item[0] !== 'string' || !/^[sctra]:\d+$/.test(item[0])) continue;
      const v = rec(item[1]);
      if (!v) continue;
      const e: Entry = {};
      if (typeof v.name === 'string') e.name = v.name.slice(0, NAME_MAX_CHARS);
      if (typeof v.security === 'number' && Number.isFinite(v.security)) e.security = v.security;
      if (isId(v.constellationId)) e.constellationId = v.constellationId;
      if (isId(v.regionId)) e.regionId = v.regionId;
      this.map.set(item[0], e);
    }
  }

  private writeNow(): void {
    if (this.locked) return;
    this.lastWrite = this.now();
    try { this.write(this.file, JSON.stringify({ version: 1, entries: [...this.map] })); this.dirty = false; }
    catch (e) { if (!this.warned) { this.warned = true; console.warn(`presence: names not saved (${codeOf(e)}), memory only`); } }
  }
}

const nameOnly = (b: unknown): Entry | undefined => { const r = rec(b); return r && typeof r.name === 'string' ? { name: r.name.slice(0, NAME_MAX_CHARS) } : undefined; };
