// From a driver's view to the row the overlay draws (normal density). Pure: no DOM, no host. The row holds the character key and
// figures only: a name enters the overlay through the label module, never through a row.
import { MINING } from '../vendor/gamelog-state/mining.js';
import type { DriverView } from './driver.js';
import { DASH, ago, cycleClock, percent, rateText, toFull, type Unit } from './format.js';
import { rateFor } from './rate.js';

/** The row's data-state (the board's list). */
export type RowState = 'mining' | 'learning' | 'stalled' | 'stopped' | 'full' | 'nodata';

const WORD: Readonly<Record<RowState, string>> = {
  mining: 'Mining', learning: 'Learning', stalled: 'Stalled', stopped: 'Stopped', full: 'Hold full', nodata: 'No data',
};

export interface RowView {
  /** GameEvent.key: an HMAC per plugin and character, never the name. */
  key: string;
  state: RowState;
  /** The state word beside the icon. */
  word: string;
  /** The cycle cell text. */
  cycle: string;
  /** The cycle bar, 0 to 100. */
  cycleP: number;
  /** The tracker's `late`: a hint beside the cycle text, the row stays Mining. */
  late: boolean;
  /** The rate figure in the unit setting, without the unit. */
  rate: string;
  /** The hold share ("~88%"), empty when the row shows no share. */
  holdPct: string;
  /** Beside the share: time to full, "paused", "held", "full"; alone: "Hull not set" or a dash. */
  holdNote: string;
  /** The hold bar, 0 to 100. */
  holdP: number;
  /** False: no hull is set (data-hull="0"). */
  hull: boolean;
  /** A yield of an ore the table does not know: the fill leaves it out. */
  unknownOre: boolean;
}

/**
 * The row for one character. A full hold wins over every tracker state (it stays until an Undock, a Reset hold or the next cycle);
 * otherwise unknown and abandoned are No data, learning is Learning, active and late are Mining (late as a hint), stalled is Stalled
 * and stopped is Stopped.
 */
export function rowView(key: string, v: DriverView, unit: Unit): RowView {
  const s = v.snap, now = v.logNow, h = v.hold;
  const state: RowState = h.full ? 'full'
    : s.state === 'learning' ? 'learning'
    : s.state === 'active' || s.state === 'late' ? 'mining'
    : s.state === 'stalled' ? 'stalled'
    : s.state === 'stopped' ? 'stopped'
    : 'nodata';

  let cycle: string, cycleP = 0;
  if (state === 'full') cycle = `hold full ${ago(now - (h.fullT ?? now))} ago`;
  else if (state === 'stopped') cycle = `stopped ${ago(now - s.since)} ago`;
  else if (state === 'learning') cycle = `learning, ${Math.min(v.volleys.length, MINING.learnVolleys)} of ${MINING.learnVolleys}`;
  else if (state === 'mining' || state === 'stalled') {
    const since = now - (s.lastVolley ?? now), p = s.periodMs ?? 0;
    cycle = `${cycleClock(since)} / ${cycleClock(p)}`;
    cycleP = p > 0 ? Math.min(100, Math.round((since / p) * 100)) : 0;
  } else {
    // No data: silent once nothing was mined for the tracker's 10 minutes; before that (a Jump, Dock or Undock broke the run, or
    // nothing was ever mined) no cycle has been seen since.
    const silent = s.lastVolley !== null && now - s.lastVolley >= MINING.abandonMs;
    cycle = silent ? 'silent 10 min' : 'no cycle seen';
  }

  const rate = rateFor(state, v.volleys, now);
  let holdPct = '', holdNote = DASH, holdP = 0;
  if (state !== 'nodata') {
    if (v.capacity === null) holdNote = 'Hull not set';
    else {
      holdP = h.full ? 100 : percent(h.fill, v.capacity);
      holdPct = `~${holdP}%`;
      holdNote = state === 'full' ? 'full'
        : state === 'stalled' ? 'paused'
        : state === 'stopped' ? 'held'
        : rate !== null && rate > 0 ? toFull(Math.max(0, v.capacity - h.fill) / rate)
        : DASH;
    }
  }

  return {
    key, state, word: WORD[state], cycle, cycleP, late: state === 'mining' && s.state === 'late',
    rate: rateText(rate, unit), holdPct, holdNote, holdP, hull: v.capacity !== null, unknownOre: h.unknownOre,
  };
}
