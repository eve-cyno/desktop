import { applyEvent, type LedgerEvent, type Session } from '../src/ledger.js';

// Helpers take t in seconds; the event carries milliseconds.
export function y(key: string, tSec: number, ore = 'Veldspar', units = 63): LedgerEvent {
  return { key, t: tSec * 1000, kind: 'MiningYield', ore, amount: units };
}
export function crit(key: string, tSec: number, ore = 'Veldspar', units = 21): LedgerEvent {
  return { key, t: tSec * 1000, kind: 'MiningYield', ore, amount: units, crit: true };
}
export function residue(key: string, tSec: number, units = 5): LedgerEvent {
  return { key, t: tSec * 1000, kind: 'MiningResidue', amount: units };
}
export function stop(key: string, tSec: number, reason: 'HoldFull' | 'AsteroidDepleted' | 'TargetLost' = 'HoldFull'): LedgerEvent {
  return { key, t: tSec * 1000, kind: 'MiningStop', stop: reason };
}

/** Plain yields of one key: `n` cycles of `cycleSec`, one yield per module offset (seconds) in each cycle. */
export function cycles(key: string, n: number, cycleSec: number, offsetsSec: readonly number[], startSec = 0): LedgerEvent[] {
  const out: LedgerEvent[] = [];
  for (let k = 0; k < n; k++) for (const o of offsetsSec) out.push(y(key, startSec + k * cycleSec + o));
  return out;
}

/** Applies the events in order and returns the session. */
export function applyAll(s: Session, events: readonly LedgerEvent[]): Session {
  for (const e of events) applyEvent(s, e);
  return s;
}

function lcg(seed: number): () => number {
  let x = seed;
  return () => (x = (x * 1103515245 + 12345) % 2147483648);
}

/** A seeded interleave of per-key streams: the order across keys is mixed, each stream keeps its own order. */
export function interleave(streams: readonly (readonly LedgerEvent[])[], seed: number): LedgerEvent[] {
  const next = lcg(seed);
  const idx = streams.map(() => 0);
  const total = streams.reduce((n, s) => n + s.length, 0);
  const out: LedgerEvent[] = [];
  while (out.length < total) {
    const live = streams.map((_, i) => i).filter((i) => idx[i]! < streams[i]!.length);
    const i = live[next() % live.length]!;
    out.push(streams[i]![idx[i]!++]!);
  }
  return out;
}

/** A seeded full shuffle (Fisher-Yates): no order kept, not even inside one key. */
export function shuffle<T>(xs: readonly T[], seed: number): T[] {
  const next = lcg(seed);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The whole Session as JSON, Maps as key-sorted entry lists and object keys sorted, so two equal sessions give equal strings. */
export function snapshot(s: Session): string {
  const byKey = ([a]: [string, unknown], [b]: [string, unknown]): number => (a < b ? -1 : a > b ? 1 : 0);
  return JSON.stringify(s, (_k, v: unknown) => {
    if (v instanceof Map) return [...(v as Map<string, unknown>).entries()].sort(byKey);
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).sort(byKey));
    return v;
  });
}

// The three mining lines of the live check's synthetic Gamelog (host/src/testmode-gamelog-gen.ts), hand-copied; feeder-shape.test.ts pins them.
export const FEEDER_MINED = (units: number): string => `(mining) You mined <b>${units}</b> units of <b>Veldspar</b>`;
export const FEEDER_CRIT = (extra: number): string => `(mining) Critical mining success! You mined an additional ${extra} units of Veldspar`;
export const FEEDER_RESIDUE = (units: number): string => `(mining) Additional ${units} units depleted from asteroid as residue`;
