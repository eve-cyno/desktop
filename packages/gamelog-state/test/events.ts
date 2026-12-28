// Builders for synthetic game events. Every event has key `K` and arrives `lag` ms after its log time (default 800).
import type { GameEvent } from '../src/types.js';

export const K = 'k0';
type Opt = { lag?: number };

function ev(t: number, kind: GameEvent['kind'], o: Opt | undefined, rest: Partial<GameEvent> = {}): GameEvent {
  return { key: K, t, rx: t + (o?.lag ?? 800), kind, ...rest };
}

export const yieldAt = (t: number, units: number, o?: Opt): GameEvent => ev(t, 'MiningYield', o, { amount: units });
export const critAt = (t: number, units: number, o?: Opt): GameEvent => ev(t, 'MiningYield', o, { amount: units, crit: true });
export const residueAt = (t: number, units: number, o?: Opt): GameEvent => ev(t, 'MiningResidue', o, { amount: units });
/** An in-space compression (API 1.35.0): `units` compressed units made from `ore`. */
export const compressAt = (t: number, ore: string, units: number, o?: Opt): GameEvent => ev(t, 'MiningCompress', o, { ore, amount: units });
export const stopAt = (t: number, reason: NonNullable<GameEvent['stop']>, o?: Opt): GameEvent => ev(t, 'MiningStop', o, { stop: reason });
export function dmgIn(t: number, amount: number, o?: { player?: boolean; ref?: number; lag?: number }): GameEvent {
  return ev(t, 'DamageIn', o, { amount, direction: 'in', entityIsPlayer: o?.player ?? false, entityRef: o?.ref ?? 1 });
}
export const missIn = (t: number, o?: Opt): GameEvent => ev(t, 'MissIn', o, { direction: 'in' });
export const repIn = (t: number, amount: number, resource: NonNullable<GameEvent['resource']>, ref: number, o?: Opt): GameEvent =>
  ev(t, 'RepIn', o, { amount, resource, direction: 'in', entityRef: ref });
export const ewarIn = (t: number, ewar: NonNullable<GameEvent['ewar']>, o?: Opt): GameEvent => ev(t, 'Ewar', o, { ewar, direction: 'in' });
export const neutIn = (t: number, amount: number, o?: Opt): GameEvent => ev(t, 'NeutIn', o, { amount, direction: 'in' });
export const noticeAt = (t: number, notice: NonNullable<GameEvent['notice']>, o?: Opt): GameEvent => ev(t, 'Notice', o, { notice });
