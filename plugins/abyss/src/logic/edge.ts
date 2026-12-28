// The event edge: the only code that sees a GameEvent (privacy). It reads `key`, `t`, `kind`, `entity`, `entityIsPlayer` and
// `notice`, and never `weapon`, `quality`, `amount`, `resource` or `characterId`. An NPC name becomes its type id here; any other
// entity (a player, a structure, a wreck, a cache) is counted and dropped. The entity string never leaves this module: not in a
// returned value, a counter, an error or a log call. Counters are numbers only.
import type { GameEvent, GameEventBatch } from '@eve-cyno/plugin-api';
import { ALIAS_NAMES, aliasIdByName, npcByName } from '../tables/tables.js';

/** An NPC line: the NPC's type id, and whether it is a weapon line (`DamageIn`, `MissIn`), the only lines that count and split rooms. */
export interface LineInput { kind: 'line'; key: string; t: number; typeId: number; weapon: boolean }
/** `Jump`, `Dock` or `Undock`: the run ends (DR8). */
export interface EndInput { kind: 'end'; key: string; t: number }
/** Reserved for a later version (DR7): a room boundary at log time `t`. No event maps to it in v1 (`markerOf` is null). */
export interface MarkerInput { kind: 'marker'; key: string; t: number }
/** A line from an NPC the tables do not know (a number only: no name, no type). The detector counts it per run, after the run's first known NPC line. */
export interface UnknownInput { kind: 'unknown'; key: string; t: number }
export type Input = LineInput | EndInput | MarkerInput | UnknownInput;

/**
 * Events the edge dropped: lines with a player, and every other line that is not an NPC line, an end or a marker. `unknownNpc` is part
 * of `other`: incoming fire (`DamageIn`, `MissIn`) from a name that is neither a table NPC nor a player, a number only (never the name).
 */
export interface Counters { players: number; other: number; unknownNpc: number }

export function newCounters(): Counters {
  return { players: 0, other: 0, unknownNpc: 0 };
}

const END: ReadonlySet<unknown> = new Set(['Jump', 'Dock', 'Undock']);
/** Lines an NPC writes when it fires at us: they count (CR1) and can open a room (DR4). */
const WEAPON: ReadonlySet<unknown> = new Set(['DamageIn', 'MissIn']);
/** Lines that only show an NPC is there (DR5): our fire at it, neut, nos and ewar in either direction. NPCs never appear in repairs. */
const PRESENCE: ReadonlySet<unknown> = new Set(['DamageOut', 'MissOut', 'NeutIn', 'NeutOut', 'NosIn', 'NosOut', 'Ewar']);

/**
 * The log time `t` of the room marker a `Notice` (other than Jump, Dock or Undock) stands for, or null when it is not a marker. Null in
 * v1: the seam for markers. Adding them edits only this function and its test; it picks the marker's `t` and reads no event field beyond what it needs.
 */
export function markerOf(_e: GameEvent): number | null {
  return null;
}

type Drop = 'player' | 'other' | 'unknown';

/** What the log may put after a name it takes for a player's: a ticker "[ABC]", a ship "(Ship)", or both. Nothing before the name, no space. */
const SUFFIX = /^(?:\[[^\]\n]{1,5}\])?(?:\([^\n]{0,80}\))?$/;

/**
 * Two NPCs are named after a character, so the parser may call them a player when the log adds a corporation ticker or a ship. Only these
 * two exact names (plain, "Name[ABC]", "Name(Ship)" or "Name[ABC](Ship)") pass; every other player name stays dropped (privacy).
 */
function aliasOf(entity: string): number | undefined {
  if (entity.length > 200) return undefined;
  const plain = aliasIdByName(entity);
  if (plain !== undefined) return plain;
  for (const name of ALIAS_NAMES) {
    if (entity.startsWith(name) && SUFFIX.test(entity.slice(name.length))) return aliasIdByName(name);
  }
  return undefined;
}

function classify(e: GameEvent): Input | Drop {
  if (typeof e !== 'object' || e === null) return 'other';
  const key = e.key;
  const t = e.t;
  if (e.entityIsPlayer === true) {
    // A player, unless it is one of the two alias NPCs on a line that could be an NPC line.
    const who = e.entity;
    const alias = typeof who === 'string' ? aliasOf(who) : undefined;
    const k = e.kind;
    if (alias === undefined || typeof key !== 'string' || key === '' || typeof t !== 'number' || !Number.isFinite(t)) return 'player';
    const w = WEAPON.has(k);
    return w || PRESENCE.has(k) ? { kind: 'line', key, t, typeId: alias, weapon: w } : 'player';
  }
  if (typeof key !== 'string' || key === '' || typeof t !== 'number' || !Number.isFinite(t)) return 'other';
  const kind = e.kind;
  if (kind === 'Notice') {
    if (END.has(e.notice)) return { kind: 'end', key, t };
    const mt = markerOf(e);
    return mt === null ? 'other' : { kind: 'marker', key, t: mt };
  }
  const weapon = WEAPON.has(kind);
  if (!weapon && !PRESENCE.has(kind)) return 'other';
  const entity = e.entity;
  if (typeof entity !== 'string') return 'other';
  // Exact equality: the host already splits "Name - Module - Quality" off the log line.
  const alias = aliasOf(entity);
  if (alias !== undefined) return { kind: 'line', key, t, typeId: alias, weapon };
  const npc = npcByName(entity);
  if (npc !== undefined) return { kind: 'line', key, t, typeId: npc.typeId, weapon };
  return entity !== '' && (kind === 'DamageIn' || kind === 'MissIn') ? 'unknown' : 'other';
}

/**
 * One event to one input, or null. A player adds 1 to `players`; any other null adds 1 to `other`. Never throws: an event that fails
 * while it is read gives null and `other`, and the error (which could quote the event) is dropped.
 */
export function toInput(e: GameEvent, counters: Counters): Input | null {
  let r: Input | Drop;
  try {
    r = classify(e);
  } catch {
    r = 'other';
  }
  if (r === 'player') { counters.players++; return null; }
  if (r === 'other') { counters.other++; return null; }
  if (r === 'unknown') { counters.other++; counters.unknownNpc++; return null; }
  return r;
}

export interface BatchInputs {
  /** The batch's inputs in event order, nulls left out. */
  inputs: Input[];
  /** `dropped > 0`: the host lost events in this window, so the subject's current room is marked partial (its counts may be low). */
  partial: boolean;
}

/**
 * A host batch through the edge. Never throws, even for a hostile array (throwing getter, iterator or Proxy; the error, which could
 * quote an entity, is dropped): a batch with no event list reads as empty, an unreadable element counts once as other, and only a
 * finite number above 0 sets `partial`.
 */
export function fromBatch(b: GameEventBatch, counters: Counters): BatchInputs {
  let events: unknown;
  let dropped: unknown;
  try {
    events = b.events;
    dropped = b.dropped;
  } catch {
    return { inputs: [], partial: false };
  }
  const inputs: Input[] = [];
  let isList = false;
  let n = 0;
  try {
    isList = Array.isArray(events);
    if (isList) n = (events as unknown[]).length;
  } catch {
    isList = false;
  }
  if (isList && Number.isSafeInteger(n) && n > 0) {
    for (let i = 0; i < n; i++) {
      let e: unknown;
      try {
        e = (events as unknown[])[i];
      } catch {
        counters.other++;
        continue;
      }
      const before = counters.unknownNpc;
      const r = toInput(e as GameEvent, counters);
      if (r !== null) inputs.push(r);
      else if (counters.unknownNpc > before) {
        try {
          const { key, t } = e as GameEvent;
          if (typeof key === 'string' && key !== '' && typeof t === 'number' && Number.isFinite(t)) inputs.push({ kind: 'unknown', key, t });
        } catch { /* a hostile event: counted, not placed */ }
      }
    }
  }
  return { inputs, partial: typeof dropped === 'number' && Number.isFinite(dropped) && dropped > 0 };
}
