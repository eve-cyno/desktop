// The words of the status chip: word, detail, icon, tooltip. The copy is the design board 'Status chip copy'
// (design/plugin-multiclient-overlay-html-2026-10-31.html); a change goes to the board first.
//
// Time: `Chip.since`, `until` and `lastVolley` are LOG time (the clock of the EVE log). Everything here compares them with `nowMs` on
// THIS PC's clock, so the caller (the engine) converts them with `CharacterState.toPc` BEFORE it builds a `BusStatus`; the bus carries PC times.
// `since` of `miningStalled` is the stall deadline, not the start of the silence: the stalled clock counts from `lastVolley`.
import type { BusStatus } from '../bus.js';
import type { Density } from './overlayview.js';
import { QUIET_MS } from '../vendor/gamelog-state/index.js';
import type { Chip, ChipId } from '../vendor/gamelog-state/index.js';

const ICON: Readonly<Record<ChipId, string>> = {
  tackled: 'mc-i-tackle', attack: 'mc-i-attack', jammed: 'mc-i-jam', miningStopped: 'mc-i-stop', miningStalled: 'mc-i-pause',
  repaired: 'mc-i-rep', miningActive: 'mc-i-mine', quiet: 'mc-i-quiet', unsupported: 'mc-i-unread',
};
const WORD: Readonly<Record<ChipId, string>> = {
  tackled: 'Tackled', attack: 'Under attack', jammed: 'Jammed', miningStopped: 'Mining stopped', miningStalled: 'Mining stalled',
  repaired: 'Being repaired', miningActive: 'Mining', quiet: 'Quiet', unsupported: 'Log not readable',
};
const STOP_DETAIL = { HoldFull: 'hold full', AsteroidDepleted: 'asteroid depleted', TargetLost: 'target lost' } as const;
const STOP_TITLE = {
  HoldFull: 'Mining stopped: the ore hold is full.',
  AsteroidDepleted: 'Mining stopped: the asteroid is depleted.',
  TargetLost: 'Mining stopped: the target was lost.',
} as const;
const STALL_TAIL = 'It may have stopped on purpose.';

/** `m:ss`; minutes keep counting past 59. Negative and non-finite values read 0:00. */
export function formatClock(ms: number): string {
  const s = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const chipIcon = (id: ChipId): string => ICON[id];
export const chipWord = (id: ChipId): string => WORD[id];

const rate = (n: number | undefined): number => (n !== undefined && Number.isFinite(n) ? Math.round(n) : 0);
const seconds = (ms: number | undefined): number | null => (ms !== undefined && Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : null);
/** The stalled clock: since the last mining volley (`since` when the volley is unknown). */
const stalledFor = (c: Chip, nowMs: number): number => nowMs - (c.lastVolley ?? c.since);
/** The whole silence of a quiet chip in minutes: `since` is where it reached QUIET_MS. Never below the threshold. */
const silentMin = (c: Chip, nowMs: number): number => Math.floor((QUIET_MS + Math.max(0, nowMs - c.since)) / 60_000);

/** The small text after the word (normal density, 260 px or wider); '' when the chip has none. */
export function chipDetail(c: Chip, nowMs: number): string {
  switch (c.id) {
    case 'tackled': return c.tackle ?? '';
    case 'attack': {
      const rep = rate(c.repIn);
      return `${rate(c.dpsIn)} in${rep > 0 ? ` / ${rep} rep` : ''}`;
    }
    case 'miningStopped': return c.reason ? STOP_DETAIL[c.reason] : '';
    case 'miningStalled': return formatClock(stalledFor(c, nowMs));
    case 'repaired': return `${rate(c.repIn)} rep`;
    case 'miningActive': { const s = seconds(c.expectedMs); return s === null ? '' : `${s} s cycle`; }
    case 'quiet': return `${silentMin(c, nowMs)} min`;
    default: return '';
  }
}

/** The visible text: the word, plus the detail in normal density. Compact shows the word alone. */
export function chipText(c: Chip, nowMs: number, density: Density): string {
  const d = density === 'compact' ? '' : chipDetail(c, nowMs);
  return d === '' ? WORD[c.id] : `${WORD[c.id]} ${d}`;
}

/** The accessible name: the word, then `, detail`; Mining stalled is the word alone (its clock would be read out every second). */
export function chipAria(c: Chip, nowMs: number): string {
  const d = c.id === 'miningStalled' ? '' : chipDetail(c, nowMs);
  return d === '' ? WORD[c.id] : `${WORD[c.id]}, ${d}`;
}

function tooltip(c: Chip, nowMs: number, late: boolean): string {
  switch (c.id) {
    case 'tackled': return c.tackle === 'disruption' ? 'Warp disrupted. This ship cannot warp.' : 'Warp scrambled. This ship cannot warp or use a microwarpdrive.';
    case 'attack': {
      const rep = rate(c.repIn);
      return `Taking ${rate(c.dpsIn)} HP/s of damage${rep > 0 ? ` and receiving ${rep} HP/s of remote repairs` : ''}.`;
    }
    case 'jammed': return 'Jammed by electronic warfare. This ship cannot lock targets.';
    case 'miningStopped': return c.reason ? STOP_TITLE[c.reason] : 'Mining stopped.';
    case 'miningStalled': {
      const s = seconds(c.expectedMs);
      return `No mining cycle for ${formatClock(stalledFor(c, nowMs))}${s === null ? '.' : `; the usual cycle is ${s} s.`} ${STALL_TAIL}`;
    }
    case 'repaired': return `Receiving ${rate(c.repIn)} HP/s of remote repairs.`;
    case 'miningActive': {
      const s = seconds(c.expectedMs);
      return (s === null ? 'Mining. Still learning the cycle time.' : `Mining, one cycle every ${s} s.`) + (late ? ' The next cycle is late.' : '');
    }
    case 'quiet': return `No log line for ${silentMin(c, nowMs)} minutes. The client may be idle.`;
    case 'unsupported': return 'Most lines in this log are not recognised. The game may be running in a language other than English.';
  }
}

/** The tooltip of the chip, plus a second line `Also: <words of the other chips>.` when there are others. '' without a chip. */
export function chipTitle(v: BusStatus, nowMs: number): string {
  if (v.chip === null) return '';
  const first = tooltip(v.chip, nowMs, v.late);
  return v.more.length === 0 ? first : `${first}\nAlso: ${v.more.map((id) => WORD[id]).join(', ')}.`;
}

const BAD_NAME_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
const TITLE_MAX = 60;
const TITLE_TAIL: Readonly<Partial<Record<ChipId, string>>> = {
  tackled: ' is tackled', attack: ' is under attack', jammed: ' is jammed', miningStopped: ' stopped mining',
  miningStalled: ' may have stopped mining', repaired: ' is being repaired',
};
const STOP_BODY = { HoldFull: 'The ore hold is full.', AsteroidDepleted: 'The asteroid is depleted.', TargetLost: 'The target was lost.' } as const;

/**
 * The notification for a chip that started: `{ title, body }` from the board 'Final copy', or null when the chip has none (mining, quiet, log not
 * readable) or the name is empty. `name` is the character's OWN name and the only name in the text (never another player's). The host refuses control,
 * bidi and zero-width characters and cuts a title past 60 characters, so the name is cleaned and, if the title would be longer, cut with "…".
 * `c` has PC times (as for chipTitle) and `nowMs` is the PC clock: the stalled clock counts from the last volley.
 */
export function notifyText(name: string, c: Chip, nowMs: number): { title: string; body: string } | null {
  const tail = TITLE_TAIL[c.id];
  const clean = name.replace(BAD_NAME_CHARS, ' ').replace(/\s+/g, ' ').trim();
  if (tail === undefined || clean === '') return null;
  const room = TITLE_MAX - Array.from(tail).length;
  const letters = Array.from(clean);
  const who = letters.length <= room ? clean : `${letters.slice(0, room - 1).join('').trimEnd()}…`;
  const body = c.id === 'jammed' ? 'Electronic warfare is blocking target locks.'
    : c.id === 'miningStopped' ? (c.reason ? STOP_BODY[c.reason] : 'Mining stopped.')
    : tooltip(c, nowMs, false);
  return { title: `${who}${tail}`, body };
}
