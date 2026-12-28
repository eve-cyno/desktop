// A generator of synthetic EVE Gamelog lines for the live multiclient checks (testmode-mcplugin.ts, MCP-live-*). It writes nothing itself: lines go through a sink
// (the fake EVE's control file, `log <pilot> <body>`, which stamps the EVE time when it appends them). The line shapes are the ones cynod parses, copied from the
// verified fixtures (cynod/internal/gamelog/testdata/Gamelogs and parse_test.go); the NPC and the other pilot are made up ("Test Pilot 9" is nobody).
// Streams run on an absolute schedule (no drift) and share one batched writer, so ten clients do not fight over the control file.
import { setTimeout as sleep } from 'node:timers/promises';

const NPC = 'Anchoring Testbug';
const OTHER_PILOT = 'Garmur // Test Pilot 9 FAKE.CO /';
const ORE = 'Veldspar';

/** One body per game event; the category prefix is part of the body, the timestamp is the writer's. */
export const line = {
  /** Incoming damage from an NPC. */
  npcHit: (hp: number, quality = 'Hits'): string => `(combat) ${Math.round(hp)} from ${NPC} - ${quality}`,
  /** Incoming damage from another player (the " // " form that cynod reads as a player). */
  playerHit: (hp: number, quality = 'Hits'): string => `(combat) ${Math.round(hp)} from ${OTHER_PILOT} - ${quality}`,
  scramble: (): string => `(combat) Warp scramble attempt from ${NPC} to you!`,
  disruption: (): string => `(combat) Warp disruption attempt from ${NPC} to you!`,
  /** One mining cycle's yield. */
  mined: (units = 63): string => `(mining) You mined <b>${units}</b> units of <b>${ORE}</b>`,
  crit: (extra = 21): string => `(mining) Critical mining success! You mined an additional ${extra} units of ${ORE}`,
  residue: (units = 12): string => `(mining) Additional ${units} units depleted from asteroid as residue`,
  cargoFull: (): string => `(notify) Your ORE Strip Miner has completed operations. Ship's cargo hold is full.`,
};

/** The seconds (from the first cycle at 0) at which `cycles` mining cycles end; after `shorten.after` cycles the period is `shorten.periodMs` (a boosted miner). Pure. */
export function cycleTimes(periodMs: number, cycles: number, shorten?: { after: number; periodMs: number }): number[] {
  const out: number[] = [];
  let t = 0;
  for (let n = 0; n < cycles; n++) {
    out.push(t);
    t += shorten !== undefined && n + 1 >= shorten.after ? shorten.periodMs : periodMs;
  }
  return out;
}

/** The damage of one volley when `hps` HP/s arrive in volleys `volleyMs` apart. Pure. */
export const volleyHp = (hps: number, volleyMs: number): number => (hps * volleyMs) / 1000;

export interface Stream { stop(): void; readonly sent: number }

export class LogFeeder {
  private queue: string[] = [];
  private streams = new Set<{ stop(): void }>();
  private chain: Promise<void> = Promise.resolve();
  private err: Error | null = null;
  private tick: NodeJS.Timeout | null = null;
  /** `sink` appends the control text (one `log <pilot> <body>` per line); `pilot(i)` is the name of client `i`. */
  constructor(private sink: (text: string) => Promise<void>, private pilot: (i: number) => string, private flushMs = 150) {}

  /** Queues one line for client `i`; it is written with the next batch. */
  put(i: number, body: string): void {
    this.queue.push(`log ${this.pilot(i)} ${body}\n`);
    this.arm();
  }

  private arm(): void {
    if (this.tick !== null) return;
    this.tick = setTimeout(() => { this.tick = null; this.flush(); }, this.flushMs);
  }

  private flush(): void {
    if (this.queue.length === 0) return;
    const text = this.queue.join('');
    this.queue = [];
    this.chain = this.chain.then(() => this.sink(text)).catch((e: Error) => { this.err ??= e; });
  }

  /** Lines for client `i` on an absolute schedule: `delayMs(n)` after line `n` comes line `n + 1`; `bodies(n)` lists what line `n` holds. Starts at once. */
  every(i: number, delayMs: (n: number) => number, bodies: (n: number) => string[], count = Infinity): Stream {
    let n = 0, at = Date.now(), live = true, timer: NodeJS.Timeout | null = null;
    const self: Stream & { stop(): void } = { stop: () => { live = false; if (timer !== null) clearTimeout(timer); this.streams.delete(self); }, get sent() { return n; } };
    const fire = (): void => {
      if (!live) return;
      for (const b of bodies(n)) this.put(i, b);
      n++;
      if (n >= count) { self.stop(); return; }
      at += delayMs(n - 1);
      timer = setTimeout(fire, Math.max(0, at - Date.now()));
    };
    this.streams.add(self);
    fire();
    return self;
  }

  /** Steady damage: `hps` HP/s in volleys `volleyMs` apart, from an NPC or (`player`) another pilot. */
  dps(i: number, hps: number, o: { volleyMs?: number; player?: boolean; count?: number } = {}): Stream {
    const v = o.volleyMs ?? 1000;
    const hp = volleyHp(hps, v);
    return this.every(i, () => v, () => [o.player === true ? line.playerHit(hp) : line.npcHit(hp)], o.count);
  }

  /** Mining: a yield each cycle (with a critical line every 4th and a residue line every 5th when asked, in the same second). */
  mining(i: number, periodMs: number, o: { shorten?: { after: number; periodMs: number }; extras?: boolean; cycles?: number } = {}): Stream {
    const period = (n: number): number => (o.shorten !== undefined && n + 1 >= o.shorten.after ? o.shorten.periodMs : periodMs);
    return this.every(i, period, (n) => {
      const b = [line.mined(60 + (n % 7))];
      if (o.extras === true && n % 4 === 3) b.push(line.crit());
      if (o.extras === true && n % 5 === 4) b.push(line.residue());
      return b;
    }, o.cycles);
  }

  /** Scramble (or disruption) lines every `everyMs`. */
  tackle(i: number, o: { everyMs?: number; disruption?: boolean; count?: number } = {}): Stream {
    return this.every(i, () => o.everyMs ?? 3000, () => [o.disruption === true ? line.disruption() : line.scramble()], o.count);
  }

  /** Stops every stream, writes what is queued and waits for the writer. A write that failed is thrown here. */
  async stopAll(): Promise<void> {
    for (const s of [...this.streams]) s.stop();
    if (this.tick !== null) { clearTimeout(this.tick); this.tick = null; }
    this.flush();
    await this.chain;
    await sleep(0);
    if (this.err !== null) { const e = this.err; this.err = null; throw e; }
  }
}
