// The on-disk snapshot of the presence service: the last raw values per character, with their times, in <userData>/presence.json.
// It holds the user's own wallet and location: never logged, never sent anywhere. Written at most once per 30 s, atomically. A corrupt file is
// deleted (a cache ESI rebuilds, and a copy would keep wallet and location data); a file that stays locked (Windows) means memory only
// for the session. Pure Node (no Electron).
import { writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';
import { readCache } from './presencefile';

export type FieldKey = 'online' | 'location' | 'ship' | 'wallet' | 'queue';
export const FIELD_KEYS: readonly FieldKey[] = ['online', 'location', 'ship', 'wallet', 'queue'];
/** A value and when it was read (epoch ms). `snap` marks a value that came from the file and has not been replaced by a poll yet. */
export type Stamped<T> = { v: T; at: number; snap?: true };
export type OnlineV = { online: boolean; lastLogin?: string; lastLogout?: string };
export type LocationV = { systemId: number; stationId?: number; structureId?: number };
export type ShipV = { typeId: number };
/** One skill queue entry; the dates are ESI's ISO strings (absent while the queue is paused). */
export type QueueEntry = { skillId: number; level: number; start?: string; finish?: string };
export type PresenceData = {
  online?: Stamped<OnlineV>; location?: Stamped<LocationV>; ship?: Stamped<ShipV>; wallet?: Stamped<number>; queue?: Stamped<QueueEntry[]>;
};
/**
 * Why the latest read failed: `status` (ESI answered `status`, not 200), `unreadable` (a 200 of the wrong shape) or cynod's own code (`timeout`,
 * `bad_params`, `internal` for a network error, ...). Never stored in the snapshot.
 */
export type ReadFailure = { code: string; status?: number; at: number };
/**
 * What a view reads: the values plus the fields that are not shared (scope missing), whether the character needs re-authorising, and the
 * latest failed read that no answer has replaced yet (a call of its own, or ESI not answering any call).
 */
export type PresenceRaw = PresenceData & { notShared: FieldKey[]; reauth: boolean; failure?: ReadFailure };

export const SNAPSHOT_EVERY_MS = 30_000;
const MAX_QUEUE = 200;

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const isStr = (x: unknown): x is string => typeof x === 'string' && x.length <= 64;
const rec = (x: unknown): Record<string, unknown> | undefined => (typeof x === 'object' && x !== null && !Array.isArray(x) ? x as Record<string, unknown> : undefined);

function stamped<T>(x: unknown, v: (x: unknown) => T | undefined): Stamped<T> | undefined {
  const o = rec(x);
  if (!o || !isNum(o.at)) return undefined;
  const value = v(o.v);
  return value === undefined ? undefined : { v: value, at: o.at };
}
const optStr = (x: unknown): string | undefined => (isStr(x) ? x : undefined);

/** Keeps only well-formed fields of a stored entry. */
export function sanitize(raw: unknown): PresenceData {
  const o = rec(raw) ?? {};
  const out: PresenceData = {};
  const online = stamped(o.online, x => { const r = rec(x); return r && typeof r.online === 'boolean' ? { online: r.online, lastLogin: optStr(r.lastLogin), lastLogout: optStr(r.lastLogout) } : undefined; });
  if (online) out.online = online;
  const location = stamped(o.location, x => { const r = rec(x); return r && isId(r.systemId) ? { systemId: r.systemId, stationId: isId(r.stationId) ? r.stationId : undefined, structureId: isId(r.structureId) ? r.structureId : undefined } : undefined; });
  if (location) out.location = location;
  const ship = stamped(o.ship, x => { const r = rec(x); return r && isId(r.typeId) ? { typeId: r.typeId } : undefined; });
  if (ship) out.ship = ship;
  const wallet = stamped(o.wallet, x => (isNum(x) ? x : undefined));
  if (wallet) out.wallet = wallet;
  const queue = stamped(o.queue, x => {
    if (!Array.isArray(x) || x.length > MAX_QUEUE) return undefined;
    const q: QueueEntry[] = [];
    for (const e of x) { const r = rec(e); if (!r || !isId(r.skillId) || !isNum(r.level)) return undefined; q.push({ skillId: r.skillId, level: r.level, start: optStr(r.start), finish: optStr(r.finish) }); }
    return q;
  });
  if (queue) out.queue = queue;
  return out;
}

const dataOf = (raw: PresenceData): PresenceData => {
  const out: PresenceData = {};
  for (const k of FIELD_KEYS) { const f = raw[k]; if (f) (out as Record<string, unknown>)[k] = { v: f.v, at: f.at }; }
  return out;
};
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? 'error';

export class PresenceSnapshot {
  private map = new Map<number, PresenceData>();
  private dirty = false;
  private lastWrite = -Infinity;
  private locked = false;
  private warned = false;
  constructor(private readonly file: string, private readonly now: () => number, private readonly write: (file: string, data: string) => void = writeFileAtomic, private readonly io?: ReadIO) {}

  /** Reads the file (once is enough: the service calls it at construction). A missing or corrupt (deleted) file is empty; a locked one is left alone. */
  load(): Map<number, PresenceData> {
    this.map = new Map();
    const r = readCache(this.file, v => rec(v) !== undefined, this.io);
    if (r.status === 'busy') { this.locked = true; console.warn('presence: snapshot locked, memory only'); return new Map(); }
    if (r.status !== 'ok') return new Map(); // missing, or corrupt and deleted
    const chars = rec(rec(r.value)?.characters);
    if (!chars) return new Map();
    for (const [k, v] of Object.entries(chars)) {
      const id = Number(k);
      if (!isId(id)) continue;
      const d = sanitize(v);
      if (Object.keys(d).length > 0) this.map.set(id, d);
    }
    return new Map(this.map);
  }

  put(characterId: number, raw: PresenceData): void {
    this.map.set(characterId, dataOf(raw));
    this.dirty = true;
    this.maybeWrite();
  }

  /** Drops every character not in `ids`; the file follows on the next write. */
  keep(ids: Set<number>): void {
    for (const id of [...this.map.keys()]) if (!ids.has(id)) { this.map.delete(id); this.dirty = true; }
  }

  flush(): void { if (this.dirty) this.writeNow(); }

  private maybeWrite(): void { if (this.now() - this.lastWrite >= SNAPSHOT_EVERY_MS) this.writeNow(); }

  private writeNow(): void {
    if (this.locked) return;
    this.lastWrite = this.now();
    const characters: Record<string, PresenceData> = {};
    for (const [id, d] of this.map) characters[String(id)] = d;
    try { this.write(this.file, JSON.stringify({ version: 1, characters })); this.dirty = false; }
    catch (e) {
      if (!this.warned) { this.warned = true; console.warn(`presence: snapshot not saved (${codeOf(e)}), memory only`); }
    }
  }
}
