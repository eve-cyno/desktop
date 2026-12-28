// The one-second tick of the main page and the gate for what it posts (performance rules). Pure: the timers come in through a port.
import type { ToOverlay } from './bus.js';
import type { RowState } from './rows.js';

export interface Timers {
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
}

/** Rows that show a seconds counter (the cycle clock moves with the log clock). */
const COUNTING: ReadonlySet<RowState> = new Set<RowState>(['mining', 'learning', 'stalled']);

/** The tick runs only while the overlay is visible and at least one row shows a seconds counter. */
export function wantsTick(rows: readonly { readonly state: RowState }[], visible: boolean): boolean {
  return visible && rows.some((r) => COUNTING.has(r.state));
}

/** One interval of one second, never two; `set(false)` clears it. */
export class Tick {
  private id: number | null = null;
  constructor(private readonly timers: Timers, private readonly fire: () => void) {}
  set(on: boolean): void {
    if (on) { if (this.id === null) this.id = this.timers.setInterval(this.fire, 1000); return; }
    if (this.id !== null) { this.timers.clearInterval(this.id); this.id = null; }
  }
}

/** What the main page posts to the overlay: nothing but the `state` message while the overlay is not visible. */
export class Feed {
  private visible = true;
  private told: boolean | null = null;
  constructor(private readonly send: (m: ToOverlay) => void) {}
  setVisible(v: boolean): void {
    this.visible = v;
    if (this.told !== !v && !(this.told === null && v)) this.send({ t: 'state', hidden: !v });
    this.told = !v;
  }
  post(m: ToOverlay): void {
    if (this.visible || m.t === 'state') this.send(m);
  }
}
