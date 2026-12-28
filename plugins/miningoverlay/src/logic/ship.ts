// The ESI ship type (labels and ship type). The scope esi-location.read_ship_type.v1 is a
// standard sign-in scope, so the host asks this optional item once for the plugin; the plugin reads the ship type only for the
// characters the user turned on (the `esi` switch of the character's stored record) and whose events carry a characterId.
//
// The route is the broker's GET /characters/{character_id}/ship. It is read on the first event of a key in this page's life, after
// each live Undock (a replayed one is history), and when the user turns the switch on; one call per character at a time, and never
// again before the last answer's `expiresAt` (a trigger before it waits for it). The answer is reduced at the edge to `ship_type_id`:
// the ship name (the player's own name for the ship) and the ship item id are never kept, stored, shown or printed. A type in the hull
// table sets the hull; any other type gives no hull ("Hull not set"). A failure keeps only the host's error code, never its message.
//
// Pure: no DOM, no eveCyno; the host namespaces, the store and the timers come in through the constructor. Character ids live in
// memory only. While the switch is on (and the item granted) the hull is the ESI one and the user's pick is not used.
import type { CharactersNamespace, EsiNamespace, GameEvent, PermissionsNamespace } from '@eve-cyno/plugin-api';
import { hull } from '../tables/tables.js';
import { codeOf, isCharKey, type Store } from './store.js';

export const SHIP_SCOPE = 'esi-location.read_ship_type.v1';
/** The broker route for a character (no trailing slash, no query). */
export const shipPath = (characterId: number): string => `/characters/${characterId}/ship`;

/** The longest delay a timer takes (2^31 - 1 ms); a longer wait is armed again in steps of it. */
const MAX_TIMER_MS = 2_147_483_647;
/** The fields of the route's answer. Any other field makes the answer one this plugin does not read. */
const FIELDS: ReadonlySet<string> = new Set(['ship_type_id', 'ship_name', 'ship_item_id']);

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === 'object' && x !== null && !Array.isArray(x);
const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;

/**
 * The route's answer reduced to the ship type id: `{ typeId }` for a 200 whose body is the route's shape with a whole positive
 * `ship_type_id`; `{ code: 'failed' }` for any other status; `{ code: 'bad_answer' }` for anything else (an extra field, a field of
 * the wrong type, a body or answer that is no object, a member that throws). Only the types of the name and item id are looked at.
 */
export function shipTypeOf(result: unknown): { typeId: number } | { code: 'failed' | 'bad_answer' } {
  try {
    if (!isRec(result)) return { code: 'bad_answer' };
    if (result['status'] !== 200) return { code: 'failed' };
    const body = result['body'];
    if (!isRec(body)) return { code: 'bad_answer' };
    const keys = Object.keys(body);
    if (!keys.every((k) => FIELDS.has(k)) || !Object.hasOwn(body, 'ship_type_id')) return { code: 'bad_answer' };
    const typeId = body['ship_type_id'];
    if (!isId(typeId)) return { code: 'bad_answer' };
    if (Object.hasOwn(body, 'ship_name') && typeof body['ship_name'] !== 'string') return { code: 'bad_answer' };
    if (Object.hasOwn(body, 'ship_item_id') && !(typeof body['ship_item_id'] === 'number' && Number.isInteger(body['ship_item_id']) && body['ship_item_id'] > 0)) {
      return { code: 'bad_answer' };
    }
    return { typeId };
  } catch {
    return { code: 'bad_answer' };
  }
}

/** The answer's expiry (this PC's clock, ms); null when there is none or it is no finite number. */
function expiryOf(result: unknown): number | null {
  try {
    const e = isRec(result) ? result['expiresAt'] : null;
    return typeof e === 'number' && Number.isFinite(e) ? e : null;
  } catch {
    return null;
  }
}

/**
 * `off`: the switch is off or the character has no characterId (the pick applies). `declined`: the switch is on but the optional item
 * is not granted (the pick applies). `reading`: a read is out or waits for the last answer's expiry, or the grant is not read yet.
 * `ok`: answered (hull null: a type outside the hull table). `reauth`: the character's token lacks the scope (re-authorise it).
 * `error`: another failure, `code` says which.
 */
export type ShipStatus = 'off' | 'declined' | 'reading' | 'ok' | 'reauth' | 'error';

export interface ShipView {
  readonly status: ShipStatus;
  /** The hull from ESI: a type id of the hull table, or null. */
  readonly hull: number | null;
  /** The host's error code (or `failed`, `bad_answer`), null when there is none. */
  readonly code: string | null;
}

export interface ShipPorts {
  esi?: Pick<EsiNamespace, 'get'>;
  permissions?: Pick<PermissionsNamespace, 'get' | 'request'>;
  characters?: Pick<CharactersNamespace, 'open'>;
}

export type ShipStore = Pick<Store, 'char' | 'setEsi' | 'flush'>;

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface ShipOptions {
  /** This PC's clock (ms): `expiresAt` is on it. */
  now?: () => number;
  timers?: Timers;
  /** Called with a key whose view changed. */
  onChange?: (key: string) => void;
}

/** What turnOn did: `on` (reading), `declined` (Not now: the switch is off again), `no_character` (nothing written), or an error code. */
export type TurnOn = 'on' | 'declined' | 'no_character' | string;

interface KeyState {
  status: 'idle' | 'reading' | 'ok' | 'reauth' | 'error';
  hull: number | null;
  code: string | null;
  /** No read before this (PC ms): the last answer's expiry. */
  notBefore: number;
  busy: boolean;
  /** A trigger came while the read was out: read again after it. */
  again: boolean;
  timer: unknown;
}

const OFF: ShipView = Object.freeze({ status: 'off', hull: null, code: null });
const DECLINED: ShipView = Object.freeze({ status: 'declined', hull: null, code: null });

export class ShipTypes {
  /** Key -> characterId, from the events (memory only). */
  private readonly ids = new Map<string, number>();
  /** Keys whose first event came before the grant was known. */
  private readonly wanted = new Set<string>();
  private readonly st = new Map<string, KeyState>();
  private grant: boolean | null = null;
  private startRun: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly onChange: (key: string) => void;

  constructor(private readonly ports: ShipPorts, private readonly store: ShipStore, o: ShipOptions = {}) {
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>); } };
    this.onChange = o.onChange ?? ((): void => {});
  }

  /** Reads `permissions.get()` once (a grant change restarts the page); a later call gets the same promise. Never rejects. */
  start(): Promise<void> {
    this.startRun ??= this.readGrant();
    return this.startRun;
  }

  /** The optional item is granted (and the esi namespace there); null until start() has read it. */
  granted(): boolean | null { return this.grant; }

  /** The key's events carry a characterId: the ESI switch can be offered (a character outside the vault gets the pick only). */
  hasCharacter(key: string): boolean { return this.ids.has(key); }

  /**
   * One game event of the main page's subscription (any family): it gives the key's characterId and the first-event and Undock
   * triggers. The store is loaded before the first event, so the switch it reads is the stored one.
   */
  event(e: GameEvent): void {
    const key = e.key;
    if (!isCharKey(key)) return;
    const first = !this.ids.has(key);
    if (isId(e.characterId)) this.ids.set(key, e.characterId);
    if (!this.ids.has(key)) return;
    if (first) {
      if (this.grant === null) this.wanted.add(key);
      this.read(key);
    } else if (e.kind === 'Notice' && e.notice === 'Undock' && e.replay !== true) {
      this.read(key);
    }
  }

  /** The key's ESI state. */
  view(key: string): ShipView {
    if (this.store.char(key).esi !== true || !this.ids.has(key)) return OFF;
    if (this.grant === false) return DECLINED;
    const s = this.st.get(key);
    if (this.grant === null || s === undefined || s.status === 'idle') return { status: 'reading', hull: s?.hull ?? null, code: null };
    return { status: s.status, hull: s.hull, code: s.code };
  }

  /** The hull the key's driver uses: the ESI hull while ESI is in use for it, else the user's pick. */
  hullFor(key: string): number | null {
    if (this.active(key)) return this.st.get(key)?.hull ?? null;
    return this.store.char(key).hull ?? null;
  }

  /**
   * The user turned the switch on (main page, under the gesture). With the item granted: the switch is written and the ship read.
   * Without it: the switch is written to storage first, then the item is asked (an Allow restarts the page, which reads the stored
   * switch); Not now or a refused request takes the switch back.
   */
  async turnOn(key: string): Promise<TurnOn> {
    if (!isCharKey(key) || !this.ids.has(key)) return 'no_character';
    await this.start();
    if (this.grant === true) {
      this.store.setEsi(key, true);
      this.changed(key);
      this.read(key);
      return 'on';
    }
    const p = this.ports.permissions;
    if (p === undefined) return 'not_permitted';
    this.store.setEsi(key, true);
    await this.store.flush();
    let answer: unknown;
    try {
      answer = await p.request({ esi: [SHIP_SCOPE] });
    } catch (e) {
      this.store.setEsi(key, false);
      return codeOf(e);
    }
    if (answer === 'granted' && this.ports.esi !== undefined) {
      this.grant = true;
      this.changed(key);
      this.read(key);
      return 'on';
    }
    this.store.setEsi(key, false);
    return 'declined';
  }

  /** The user turned the switch off: the switch is deleted (the pick stays), a waiting read is dropped, the ESI hull forgotten. */
  turnOff(key: string): void {
    this.store.setEsi(key, false);
    const s = this.st.get(key);
    if (s !== undefined) {
      if (s.timer !== null) { this.timers.clear(s.timer); s.timer = null; }
      s.again = false;
      s.status = 'idle';
      s.hull = null;
      s.code = null;
    }
    this.changed(key);
  }

  /** Opens the host's re-authorise dialog for the key's character (main page, under a gesture). null when the host took it, else a code. */
  async reauthorise(key: string): Promise<string | null> {
    const id = this.ids.get(key), c = this.ports.characters;
    if (id === undefined || c === undefined) return 'not_found';
    try {
      await c.open({ characterId: id, reauth: true });
      return null;
    } catch (e) {
      return codeOf(e);
    }
  }

  private active(key: string): boolean {
    return this.grant === true && this.store.char(key).esi === true && this.ids.has(key);
  }

  private state(key: string): KeyState {
    let s = this.st.get(key);
    if (s === undefined) {
      s = { status: 'idle', hull: null, code: null, notBefore: -Infinity, busy: false, again: false, timer: null };
      this.st.set(key, s);
    }
    return s;
  }

  private changed(key: string): void {
    try { this.onChange(key); } catch { /* the listener's own failure is not this module's */ }
  }

  private async readGrant(): Promise<void> {
    let ok = false;
    try {
      const p = this.ports.permissions;
      if (p !== undefined && this.ports.esi !== undefined) {
        const g: unknown = await p.get();
        const esi = isRec(g) && isRec(g['granted']) ? g['granted']['esi'] : undefined;
        ok = Array.isArray(esi) && esi.includes(SHIP_SCOPE);
      }
    } catch {
      ok = false;
    }
    this.grant = ok;
    const keys = [...this.wanted];
    this.wanted.clear();
    for (const key of keys) { this.changed(key); this.read(key); }
  }

  /** A trigger: read now, or after the last answer's expiry, or after the read that is out. Nothing unless ESI is in use for the key. */
  private read(key: string): void {
    if (!this.active(key)) return;
    const s = this.state(key);
    if (s.busy) { s.again = true; return; }
    const wait = s.notBefore - this.now();
    if (wait > 0) {
      if (s.timer === null) {
        s.timer = this.timers.set(() => { s.timer = null; this.read(key); }, Math.min(wait, MAX_TIMER_MS));
        if (s.status === 'ok') { s.status = 'reading'; this.changed(key); }
      }
      return;
    }
    const id = this.ids.get(key)!, esi = this.ports.esi!;
    s.busy = true;
    if (s.status !== 'reading') { s.status = 'reading'; this.changed(key); }
    let call: Promise<unknown>;
    try { call = esi.get({ characterId: id, path: shipPath(id) }); } catch (e) { call = Promise.reject(e); }
    call.then((r) => {
      const exp = expiryOf(r);
      if (exp !== null) s.notBefore = exp;
      this.answered(key, s, shipTypeOf(r));
    }, (e: unknown) => {
      this.answered(key, s, { code: codeOf(e) });
    });
  }

  private answered(key: string, s: KeyState, a: { typeId: number } | { code: string }): void {
    s.busy = false;
    if (!this.active(key)) return; // turned off while the read was out: the answer is not used
    if ('typeId' in a) {
      s.status = 'ok';
      s.hull = hull(a.typeId) === undefined ? null : a.typeId;
      s.code = null;
    } else {
      s.status = a.code === 'not_permitted' ? 'reauth' : 'error';
      if (a.code === 'bad_answer') s.hull = null; // a 200 that is not the route's shape gives no hull; a failed call keeps the last one
      s.code = a.code;
    }
    this.changed(key);
    if (s.again) { s.again = false; this.read(key); }
  }
}
