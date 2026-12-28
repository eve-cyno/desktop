// The compact-density texts of the overlay. The rows carry the normal texts of logic/rows.ts; these functions shorten them.
// Pure: no DOM, no host. A text they do not know stays as it is.
import type { RowState } from './rows.js';

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));
/** "2 m 40 s" or "38 s" (logic/format.ts cycleClock) as seconds, or null. */
function seconds(m: string | undefined, s: string | undefined): number | null {
  const sec = Number(s), min = m === undefined ? 0 : Number(m);
  return Number.isFinite(sec) && Number.isFinite(min) ? min * 60 + sec : null;
}
const clock = (total: number): string => `${Math.floor(total / 60)}:${pad2(total % 60)}`;
const CLOCKS = /^(?:(\d+) m )?(\d+) s \/ (.+)$/;

/** The cycle cell: "38 / 61 s" while mining, "2:40" when stalled, "2 of 3" while learning, a single word otherwise. */
export function compactCycle(state: RowState, text: string): string {
  switch (state) {
    case 'mining': {
      const m = CLOCKS.exec(text), since = m === null ? null : seconds(m[1], m[2]);
      return m === null || since === null ? text : `${since < 120 ? String(since) : clock(since)} / ${m[3]}`;
    }
    case 'stalled': {
      const m = CLOCKS.exec(text), since = m === null ? null : seconds(m[1], m[2]);
      return since === null ? text : clock(since);
    }
    case 'learning': return text.startsWith('learning, ') ? text.slice('learning, '.length) : text;
    case 'stopped': return 'stopped';
    case 'full': return 'full';
    case 'nodata': return text.startsWith('silent') ? 'silent' : text === 'no cycle seen' ? 'no cycle' : text;
  }
}

/** The hold note: "~2 h 08 min" shortens to "~2 h 08"; "~41 min" and the words stay. */
export function compactNote(note: string): string {
  const m = /^(~\d+ h \d{2}) min$/.exec(note);
  return m === null ? note : m[1]!;
}
