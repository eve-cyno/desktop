// Counts per room and type (rules CR1-CR4). Pure: no host, no DOM, no clock; time is the `t` of the lines.
// The count is a lower bound: an NPC that did not shoot is not seen, and a type that stops firing is not removed (silence is not a kill).
import type { Room, WeaponLine } from './detector.js';

/** CR4: a type with no line for this long, judged on the room's newest `t`, is `quiet`. */
export const QUIET_S = 15;

export interface TypeCount {
  typeId: number;
  /** The count to show (CR2-CR4). */
  shown: number;
  /** The highest per-second count seen in the room (CR3). */
  max: number;
  /** No line of this type for QUIET_S: dim it, keep the count. */
  quiet: boolean;
}

/** `c` per type per log second (CR1): the number of weapon lines (`DamageIn` plus `MissIn`), in time order. */
function perSecond(weapons: readonly WeaponLine[]): Map<number, Array<{ sec: number; c: number }>> {
  const byType = new Map<number, Array<{ sec: number; c: number }>>();
  for (const w of weapons) {
    const sec = Math.floor(w.t / 1000);
    let a = byType.get(w.typeId);
    if (a === undefined) byType.set(w.typeId, (a = []));
    const last = a[a.length - 1];
    if (last !== undefined && last.sec === sec) last.c++;
    else a.push({ sec, c: 1 });
  }
  return byType;
}

/**
 * The counts of one room, one entry per type that fired a weapon line, in order of first fire. A second closes when a line with a later
 * `t` arrives (`room.lastT`); the first second of a type shows at once (CR2).
 */
export function roomCounts(room: Pick<Room, 'weapons' | 'lastT' | 'seenT'>): TypeCount[] {
  const closedBefore = Math.floor(room.lastT / 1000);
  const out: TypeCount[] = [];
  for (const [typeId, secs] of perSecond(room.weapons)) {
    let shown = secs[0]!.c; // CR2
    let max = shown;
    let low: number | null = null; // the previous closed second that was below `shown` (CR4)
    for (let k = 1; k < secs.length; k++) {
      const { sec, c } = secs[k]!;
      if (sec >= closedBefore) break; // still open
      if (c > max) max = c;
      if (c > shown) { shown = c; low = null; } // CR3
      else if (c < shown) {
        if (low !== null) { shown = Math.max(low, c); low = null; } // CR4: two low seconds in a row
        else low = c;
      } else low = null;
    }
    const seen = room.seenT[typeId];
    out.push({ typeId, shown, max, quiet: seen !== undefined && room.lastT - seen >= QUIET_S * 1000 });
  }
  return out;
}
