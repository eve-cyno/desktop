// A fake of the host namespaces the labels and the ESI ship type use: `characters` (list, open), `windows` (list), `esi` (get) and
// `permissions` (get, request), in the API 1.29.0 shapes. No live ESI: every answer is the test's. Every call is recorded in order;
// a call can be held open (the test settles it) or made to throw a host-style coded error. Names, ids and ship names are invented.
import type { CharacterInfo, EsiGetParams, EsiResult, OptionalSet, WindowInfo } from '@eve-cyno/plugin-api';

export const SCOPE = 'esi-location.read_ship_type.v1';
/** The player's own ship name and the ship's item id: what the plugin must drop at the edge. */
export const SHIP_NAME = 'Rock Muncher of Pilot Alpha';
export const SHIP_ITEM_ID = 1_029_384_756_101;

export const coded = (code: string, message = `fake ${code}`): Error => Object.assign(new Error(message), { code });

/** A 200 answer of GET /characters/{id}/ship as the broker hands it over. */
export function shipAnswer(typeId: unknown, o: { expiresAt?: number | null; status?: unknown; body?: unknown } = {}): EsiResult {
  return {
    status: (o.status ?? 200) as number,
    body: o.body !== undefined ? o.body : { ship_type_id: typeId, ship_name: SHIP_NAME, ship_item_id: SHIP_ITEM_ID },
    pages: null, lastModified: null, etag: null, expiresAt: o.expiresAt === undefined ? null : o.expiresAt, fromCache: false,
  };
}

export type Call =
  | { ns: 'esi'; m: 'get'; p: EsiGetParams }
  | { ns: 'permissions'; m: 'get' }
  | { ns: 'permissions'; m: 'request'; p: OptionalSet }
  | { ns: 'characters'; m: 'list' }
  | { ns: 'characters'; m: 'open'; p: unknown }
  | { ns: 'windows'; m: 'list' };

type Answer<T> = T | { throws: string; message?: string } | 'hold';
interface Held { resolve(v: unknown): void; reject(e: unknown): void }

/** A timer set the tests advance by hand (multi-client's test clock, with this PC's clock beside it). */
export function clock(start = 1_800_000_000_000) {
  let now = start; let seq = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const delays: number[] = [];
  return {
    set: (fn: () => void, ms: number): number => { const id = seq++; delays.push(ms); timers.set(id, { at: now + ms, fn }); return id; },
    clear: (id: unknown): void => { timers.delete(id as number); },
    advance: (ms: number): void => {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; timers.delete(next[0]); next[1].fn();
      }
      now = end;
    },
    now: (): number => now,
    pending: (): number => timers.size,
    /** The delays the timers were set with, in order. */
    delays,
  };
}

export class FakeHost {
  readonly calls: Call[] = [];
  /** permissions.get(): the optional items granted now and the declined ones. */
  grant: Answer<{ granted: OptionalSet; declined: OptionalSet }> = { granted: { esi: [SCOPE] }, declined: {} };
  /** permissions.request(): the answer; 'hold' stands for an Allow, which restarts the page (the promise never settles). */
  request: Answer<'granted' | 'declined'> = 'declined';
  /** Run when permissions.request is called (before it answers): a test reads what storage holds at that moment. */
  onRequest: (() => void) | null = null;
  vault: Answer<unknown> = [];
  windowList: Answer<unknown> = [];
  open: Answer<true> = true;
  /** ESI answers per character id, taken in turn (the last one repeats); a character with none answers not_found. */
  readonly ship = new Map<number, Array<Answer<unknown>>>();
  readonly held: Held[] = [];

  private answer<T>(a: Answer<T>): Promise<T> {
    if (a === 'hold') return new Promise<T>((resolve, reject) => { this.held.push({ resolve: resolve as (v: unknown) => void, reject }); });
    if (typeof a === 'object' && a !== null && 'throws' in a && typeof (a as { throws: unknown }).throws === 'string') {
      const t = a as { throws: string; message?: string };
      return Promise.reject(coded(t.throws, t.message));
    }
    return Promise.resolve(a as T);
  }

  esiCalls(): EsiGetParams[] { return this.calls.flatMap((c) => (c.ns === 'esi' ? [c.p] : [])); }
  count(ns: Call['ns'], m: Call['m']): number { return this.calls.filter((c) => c.ns === ns && c.m === m).length; }

  readonly esi = {
    get: (p: EsiGetParams): Promise<EsiResult> => {
      this.calls.push({ ns: 'esi', m: 'get', p });
      const list = this.ship.get(p.characterId);
      if (list === undefined || list.length === 0) return Promise.reject(coded('not_found'));
      const a = list.length > 1 ? list.shift()! : list[0]!;
      return this.answer(a) as Promise<EsiResult>;
    },
  };

  readonly permissions = {
    get: (): Promise<{ granted: OptionalSet; declined: OptionalSet }> => {
      this.calls.push({ ns: 'permissions', m: 'get' });
      return this.answer(this.grant);
    },
    request: (p: OptionalSet): Promise<'granted' | 'declined'> => {
      this.calls.push({ ns: 'permissions', m: 'request', p });
      this.onRequest?.();
      return this.answer(this.request);
    },
  };

  readonly characters = {
    list: (): Promise<CharacterInfo[]> => { this.calls.push({ ns: 'characters', m: 'list' }); return this.answer(this.vault) as Promise<CharacterInfo[]>; },
    open: (p?: { characterId?: number; reauth?: boolean }): Promise<true> => { this.calls.push({ ns: 'characters', m: 'open', p }); return this.answer(this.open); },
  };

  readonly windows = {
    list: (): Promise<WindowInfo[]> => { this.calls.push({ ns: 'windows', m: 'list' }); return this.answer(this.windowList) as Promise<WindowInfo[]>; },
  };
}

/** A client window of the host's list (bounds and flags are filler). */
export function clientWindow(id: number, key: string | null, character?: string, kind: WindowInfo['kind'] = 'client'): WindowInfo {
  const w: WindowInfo = { id, kind, key, active: false, minimized: false, bounds: { x: 0, y: 0, width: 800, height: 600 } };
  if (character !== undefined) w.character = character;
  return w;
}

/** Lets every queued promise job run (the host answers, the store writes). */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => { setImmediate(r); });
}

/** Every string and number reachable from `root` (own fields, Map and Set entries, arrays), for the "dropped at the edge" checks. */
export function reachable(root: unknown): { strings: Set<string>; numbers: Set<number> } {
  const strings = new Set<string>(), numbers = new Set<number>(), seen = new Set<object>();
  const walk = (x: unknown): void => {
    if (typeof x === 'string') { strings.add(x); return; }
    if (typeof x === 'number') { numbers.add(x); return; }
    if (typeof x !== 'object' || x === null || seen.has(x)) return;
    seen.add(x);
    if (x instanceof Map) { for (const [k, v] of x) { walk(k); walk(v); } return; }
    if (x instanceof Set) { for (const v of x) walk(v); return; }
    for (const k of Reflect.ownKeys(x)) { if (typeof k === 'string') strings.add(k); walk((x as Record<string | symbol, unknown>)[k]); }
  };
  walk(root);
  return { strings, numbers };
}

const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'] as const;
/** Replaces the console methods with a recorder for the length of `fn`; returns what was printed (every argument, as text). */
export async function consoleSpy(fn: () => Promise<void>): Promise<string[]> {
  const printed: string[] = [];
  const saved = CONSOLE.map((m) => [m, console[m]] as const);
  for (const m of CONSOLE) (console as unknown as Record<string, unknown>)[m] = (...a: unknown[]): void => { printed.push(`${m}: ${a.map((x) => { try { return typeof x === 'string' ? x : JSON.stringify(x); } catch { return String(x); } }).join(' ')}`); };
  try { await fn(); } finally { for (const [m, f] of saved) (console as unknown as Record<string, unknown>)[m] = f; }
  return printed;
}
