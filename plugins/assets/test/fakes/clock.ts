import type { Clock } from '../../src/ports.js';

interface Timer { id: number; due: number; seq: number; f: () => void }

// Virtual clock. advance() moves time and fires due timers in (due, creation) order, letting the code under test settle between them.
// jump() moves the wall clock only and fires nothing: a machine sleep. Timers that are due fire on the next advance().
export class FakeClock implements Clock {
  private t: number;
  private seq = 0;
  private timers = new Map<number, Timer>();
  timeZone?: string;

  constructor(start = 0, timeZone?: string) {
    this.t = start;
    this.timeZone = timeZone;
  }

  now(): number { return this.t; }

  setTimeout(f: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.timers.set(id, { id, due: this.t + Math.max(0, ms), seq: id, f });
    return id;
  }

  clearTimeout(h: unknown): void { this.timers.delete(h as number); }

  jump(ms: number): void { this.t += ms; }

  get pending(): number { return this.timers.size; }

  async advance(ms: number): Promise<void> {
    const target = this.t + ms;
    await settle();
    for (;;) {
      let next: Timer | undefined;
      for (const x of this.timers.values()) if (x.due <= target && (!next || x.due < next.due || (x.due === next.due && x.seq < next.seq))) next = x;
      if (!next) break;
      this.timers.delete(next.id);
      if (next.due > this.t) this.t = next.due;
      next.f();
      await settle();
    }
    if (target > this.t) this.t = target;
  }
}

// A real macrotask turn: Node runs every queued microtask (and the promise chains they start) before the next setImmediate callback, so the
// code under test settles whatever its await depth. Tests no longer depend on how many microtask hops a call takes.
function settle(): Promise<void> { return new Promise(resolve => setImmediate(resolve)); }
