// Order states. `open` and `gone` are the open list's own states: a read of the open orders opens a `gone` order again and
// marks an `open` one `gone`. Every other state (`expired`, `cancelled`, any word ESI's history adds) is final: it came from history and the
// cached open list must not undo it. Pure: no store.
import { writtenOut } from './format.js';

/** True unless the state is `open` or `gone`. */
export function isFinalState(state: string): boolean {
  return state !== 'open' && state !== 'gone';
}

/** The state as shown: `gone` reads `Closed`; any other ESI state is written out as a journal `ref_type` is. */
export function orderStateLabel(state: string): string {
  return state === 'gone' ? 'Closed' : writtenOut(state);
}
