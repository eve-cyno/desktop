// The busy slot's state: says what the step is working on, without flicker. Foreground work (the plan the player waits for) is a
// text, one at a time by priority; the finish dates that follow in the background are a note, shown only while there is no text.
// A line appears once its work has run for showMs and then stays at least holdMs. Pure: no DOM, the clock and the timers come in.

export const BUSY_SHOW_MS = 400;
export const BUSY_HOLD_MS = 500;

/** Foreground work, highest priority first. */
export const BUSY_WORDS = {
  settings: 'Planning with the new setting…',
  plan: 'Updating the plan…',
  reprice: 'New prices are in. Updating the plan…',
  tree: 'Drawing the tree…',
} as const;
export type BusyId = keyof typeof BUSY_WORDS;
const ORDER = Object.keys(BUSY_WORDS) as BusyId[];

export const finishNote = (done: number, total: number): string => `Working out finish dates… ${done} of ${total}`;

export interface BusyDeps { now(): number; setTimer(fn: () => void, ms: number): unknown; clearTimer(h: unknown): void; showMs?: number; holdMs?: number }

export interface BusyView { text: string; note: string; shown: boolean }

export interface Busy {
  /** The work runs. Starting it again while it runs changes nothing: neither the clock nor the text. */
  start(id: BusyId): void;
  end(id: BusyId): void;
  /** The background progress line, null when there is none. A new text of a running note does not wait again. */
  note(text: string | null): void;
  view(): BusyView;
  /** Calls back after each change of view(). Returns the function that removes the listener. */
  on(cb: () => void): () => void;
  /** Empties the slot for good, without a call back. */
  dispose(): void;
}

export function busy(d: BusyDeps): Busy {
  const showMs = d.showMs ?? BUSY_SHOW_MS, holdMs = d.holdMs ?? BUSY_HOLD_MS;
  const active = new Set<BusyId>();
  const listeners = new Set<() => void>();
  let noteText: string | null = null;
  let workSince = 0, noteSince = 0; // when the current run of foreground work / of notes began
  let text = '', textAt = 0;        // the shown text and when it appeared
  let note = '', noteAt = 0;        // the shown note (kept under a text) and when it appeared
  let timer: unknown = null;
  let dead = false;

  const view = (): BusyView => ({ text, note: text === '' ? note : '', shown: text !== '' || note !== '' });

  function update(): void {
    if (dead) return;
    const t = d.now(), before = view();
    let due = Infinity;
    const wait = (at: number): boolean => { if (t >= at) return false; due = Math.min(due, at); return true; };

    const top = ORDER.find((id) => active.has(id));
    let ended = false;
    if (top !== undefined) {
      if (text !== '') text = BUSY_WORDS[top];
      else if (!wait(workSince + showMs)) { text = BUSY_WORDS[top]; textAt = t; }
    } else if (text !== '' && !wait(textAt + holdMs)) { text = ''; ended = true; }

    if (noteText !== null) {
      // Right after a text the note needs no wait of its own: the slot is already in use.
      if (note !== '') note = noteText;
      else if (ended || !wait(noteSince + showMs)) { note = noteText; noteAt = t; }
    } else if (note !== '') {
      // Work that has not shown yet keeps the old note: a blank gap before its text, or before the next note, would blink.
      if (text !== '') note = '';
      else if (top === undefined && !wait(noteAt + holdMs)) note = '';
    }
    if (ended && note !== '') noteAt = t;

    if (timer !== null) { d.clearTimer(timer); timer = null; }
    if (due < Infinity) timer = d.setTimer(() => { timer = null; update(); }, due - t);
    const after = view();
    if (after.text !== before.text || after.note !== before.note) for (const cb of [...listeners]) cb();
  }

  return {
    start(id) { if (active.size === 0) workSince = d.now(); active.add(id); update(); },
    end(id) { if (active.delete(id)) update(); },
    note(next) { if (next !== null && noteText === null) noteSince = d.now(); noteText = next; update(); },
    view,
    on(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    dispose() {
      dead = true; active.clear(); listeners.clear(); noteText = null; text = ''; note = '';
      if (timer !== null) { d.clearTimer(timer); timer = null; }
    },
  };
}
