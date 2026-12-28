// The HUD view model. Pure data, no DOM: the overlay page only draws it. It holds type ids, numbers and strings that come from the
// bundled NPC table and the board's wording; never an entity name, a key, a weapon text or any event string (privacy).
import { advise, compareRows, type BandInfo, type Chip, type ResistType } from './advice.js';
import { roomCounts } from './counts.js';
import type { Detector, Room, Run } from './detector.js';
import type { Weather } from './settings.js';
import type { Band } from '../tables/npcs.generated.js';
import { npcFor } from '../tables/tables.js';
import { chipText, weatherLine } from '../tables/weather.js';

export type HudState = 'nolog' | 'norun' | 'waiting' | 'room';

export interface HudRow {
  typeId: number;
  name: string;
  state: 'active' | 'quiet';
  band: BandInfo;
  count: { shown: number; max: number; text: string };
  chips: Chip[];
  /** "deals EM + thermal, 28 dps". */
  damage: string;
  /** "weak: EM" or "even resists"; `type` is null for even resists. */
  weak: { text: string; type: ResistType | null };
  ramp: string | null;
}

export interface HudModel {
  state: HudState;
  /** The current room, or null with no run. */
  room: { n: number; mode: 'auto' | 'manual' } | null;
  tierChip: { text: string; set: boolean };
  /** The weather line, or null: no weather picked, or wording that is not approved. */
  weatherLine: string | null;
  /** The strip text when a batch dropped lines; shown only with a room. */
  partial: string | null;
  /** The empty-state copy for nolog, norun and waiting. */
  empty: { title: string; body: string } | null;
  rows: HudRow[];
}

export interface HudInput {
  logFound: boolean;
  tier: number | null;
  weather: Weather | null;
  /** A batch dropped lines in the subject's current room. */
  partial: boolean;
  /** The subject's run. */
  run: Run | null;
}

const PARTIAL_TEXT = 'Some log lines were dropped. Counts may be low.';

/** "xN", or "xN of M" when the shown count is below the highest count seen. */
function countText(shown: number, max: number): string {
  return shown < max ? `x${String(shown)} of ${String(max)}` : `x${String(shown)}`;
}

function rowsOf(room: Room, tier: number | null): HudRow[] {
  const out: Array<{ row: HudRow; sk: { name: string; band: Band; score: number } }> = [];
  for (const c of roomCounts(room)) {
    const n = npcFor(c.typeId, tier);
    if (n === undefined) continue;
    const a = advise(n);
    out.push({
      sk: { name: n.name, band: n.priority.band, score: n.priority.score },
      row: {
        typeId: c.typeId,
        name: a.name,
        state: c.quiet ? 'quiet' : 'active',
        band: a.band,
        count: { shown: c.shown, max: c.max, text: countText(c.shown, c.max) },
        chips: a.chips,
        damage: a.damageText,
        weak: { text: a.weakText, type: a.weakType },
        ramp: a.ramp,
      },
    });
  }
  out.sort((x, y) => compareRows(x.sk, y.sk));
  return out.map((x) => x.row);
}

export function hudModel(i: HudInput): HudModel {
  const chip = chipText(i.tier, i.weather);
  const wl = i.weather === null ? null : weatherLine(i.weather, i.tier);
  const head = { tierChip: chip, weatherLine: wl };
  if (!i.logFound) {
    return { state: 'nolog', room: null, ...head, partial: null, rows: [],
      empty: { title: 'No game log found', body: 'Abyss Overlay reads the EVE game log folder. Check that the client writes game logs, then fire a weapon.' } };
  }
  const cur = i.run === null || i.run.ended ? undefined : i.run.rooms[i.run.rooms.length - 1];
  if (cur === undefined) {
    return { state: 'norun', room: null, ...head, partial: null, rows: [],
      empty: { title: 'No Abyssal run yet', body: 'A room appears when Abyssal NPCs open fire on you. Nothing is read from the screen.' } };
  }
  const room = { n: cur.n, mode: cur.manual ? ('manual' as const) : ('auto' as const) };
  const rows = rowsOf(cur, i.tier);
  const partial = i.partial ? PARTIAL_TEXT : null;
  if (rows.length === 0) {
    return { state: 'waiting', room, ...head, partial, rows,
      empty: { title: 'Waiting for the first volley', body: cur.manual ? `Room ${String(cur.n)} was started by you. The first NPC that fires fills it.` : `Room ${String(cur.n)}: waiting for the first volley` } };
  }
  return { state: 'room', room, ...head, partial, rows, empty: null };
}

type Keyed = Pick<Detector, 'run'>;

/**
 * The key the HUD shows and the New room press acts on: among keys with a live run (an ended run counts only when no run is live), the
 * one whose current room opened last; a tie goes to the newest line, then to the smaller key. Null when no key has a room.
 */
export function pickSubject(keys: ReadonlyMap<string, Keyed>): string | null {
  type Cand = { key: string; live: boolean; opened: number; last: number };
  const better = (c: Cand, b: Cand): boolean =>
    c.live !== b.live ? c.live
    : c.opened !== b.opened ? c.opened > b.opened
    : c.last !== b.last ? c.last > b.last
    : c.key < b.key;
  let best: Cand | null = null;
  for (const [key, d] of keys) {
    const run = d.run;
    const room = run?.rooms[run.rooms.length - 1];
    if (run === null || run === undefined || room === undefined) continue;
    const c = { key, live: !run.ended, opened: room.openedT, last: run.lastT };
    if (best === null || better(c, best)) best = c;
  }
  return best === null ? null : best.key;
}

/** The New room button or hotkey: opens the next room on the subject only. Returns the subject's key, or null when there is none. */
export function pressNewRoom(keys: ReadonlyMap<string, Detector>, t: number): string | null {
  const key = pickSubject(keys);
  if (key === null) return null;
  keys.get(key)!.push({ kind: 'manual', key, t });
  return key;
}
