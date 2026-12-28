// Builders for synthetic game events. Keys, character ids and names are invented ("Pilot Alpha"); never a real one. Every event
// arrives `lag` ms after its log time (default 800) unless `rx` is given.
import type { GameEvent } from '@eve-cyno/plugin-api';

/** A whole second, far from any real session. */
export const T0 = 1_800_000_000_000;
/** Log time of second `s` of a test session. */
export const at = (s: number): number => T0 + s * 1000;

export const KEY_A = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
export const KEY_B = 'f9e8d7c6b5a4938271605f4e3d2c1b0a';
export const NAME_A = 'Pilot Alpha';
export const ID_A = 90_000_001;

/** Type ids of the hull table (build 3687575): Retriever 27,500 m3, Venture 5,000 m3. */
export const RETRIEVER = 17478;
export const VENTURE = 32880;

type Opt = { key?: string; lag?: number; rx?: number; replay?: boolean; characterId?: number; entity?: string };

function ev(t: number, kind: GameEvent['kind'], o: Opt | undefined, rest: Partial<GameEvent>): GameEvent {
  const e: GameEvent = { key: o?.key ?? KEY_A, t, rx: o?.rx ?? t + (o?.lag ?? 800), kind, ...rest };
  if (o?.replay) e.replay = true;
  if (o?.characterId !== undefined) e.characterId = o.characterId;
  if (o?.entity !== undefined) e.entity = o.entity;
  return e;
}

/** A yield of `units` of `ore` (Veldspar: 0.1 m3 per unit, so 100 units are 10 m3); `ore` null: a yield that names no ore. */
export const yieldAt = (t: number, units = 100, ore: string | null = 'Veldspar', o?: Opt): GameEvent =>
  ev(t, 'MiningYield', o, ore === null ? { amount: units } : { amount: units, ore });
export const critAt = (t: number, units = 10, ore = 'Veldspar', o?: Opt): GameEvent => ev(t, 'MiningYield', o, { amount: units, ore, crit: true });
export const residueAt = (t: number, units: number, o?: Opt): GameEvent => ev(t, 'MiningResidue', o, { amount: units });
/** An in-space compression of `ore` into `units` compressed units (Blue Ice: 1,000 m3 raw, 100 m3 compressed, so 900 m3 freed a unit). */
export const compressAt = (t: number, units: number, ore = 'Blue Ice', o?: Opt): GameEvent => ev(t, 'MiningCompress', o, { amount: units, ore });
export const stopAt = (t: number, stop: NonNullable<GameEvent['stop']>, o?: Opt): GameEvent => ev(t, 'MiningStop', o, { stop });
export const noticeAt = (t: number, notice: NonNullable<GameEvent['notice']>, o?: Opt): GameEvent => ev(t, 'Notice', o, { notice });

/** `n` seconds, `gap` apart, the first at `from`. */
export const run = (from: number, n: number, gap: number): number[] => Array.from({ length: n }, (_, i) => from + i * gap);
/** One 100-unit Veldspar yield (10 m3) at each listed second. */
export const volleys = (secs: readonly number[], o?: Opt): GameEvent[] => secs.map((s) => yieldAt(at(s), 100, 'Veldspar', o));
