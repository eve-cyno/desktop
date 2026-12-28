// The five Abyssal weathers and the tier ranges (CC BY-SA 4.0, condensed from the EVE University Wiki page Abyssal Deadspace).
// The SDE has no weather numbers. The wording is the design board's, as of 2026-11-23.
import type { Weather } from '../logic/settings.js';

export const TIER_NAMES: readonly string[] = ['Tranquil', 'Calm', 'Agitated', 'Fierce', 'Raging', 'Chaotic', 'Cataclysmic'];

const NAMES: Readonly<Record<Weather, string>> = { electrical: 'Electrical', dark: 'Dark', exotic: 'Exotic', firestorm: 'Firestorm', gamma: 'Gamma' };
const RESIST: Readonly<Record<Exclude<Weather, 'dark'>, string>> = { electrical: 'EM', exotic: 'kinetic', firestorm: 'thermal', gamma: 'explosive' };
const SIDE: Readonly<Record<Exclude<Weather, 'dark'>, string>> = {
  electrical: '-50 % capacitor recharge time',
  exotic: '+50 % scan resolution',
  firestorm: '+50 % armor HP',
  gamma: '+50 % shield HP',
};

/** The size of the effect: tiers 0 to 3 "30 or 50", tiers 4 to 6 "50 or 70", no tier "30 to 70". */
export function tierRange(tier: number | null): string {
  if (tier === null) return '30 to 70';
  return tier >= 4 ? '50 or 70' : '30 or 50';
}

/** The HUD weather line. */
export function weatherLine(w: Weather, tier: number | null): string {
  const r = tierRange(tier);
  if (w === 'dark') return `Dark: turret range -${r} % for everyone. No resist hole: hit each NPC's weak type.`;
  return `${NAMES[w]}: ${RESIST[w]} resist -${r} % for everyone. Deal ${RESIST[w]} damage.`;
}

/** One row of the main page weather table. */
export function weatherRow(w: Weather, tier: number | null): string {
  const r = tierRange(tier);
  if (w === 'dark') return `Dark: turret optimal and falloff -${r} %; +50 % maximum velocity; deal: the NPC's weak type`;
  return `${NAMES[w]}: ${RESIST[w]} resist -${r} %; ${SIDE[w]}; deal: ${RESIST[w]}`;
}

/** The header chip: "T4 Raging, Firestorm", "T3 Fierce, weather not set", "Tier not set, Exotic", "Tier and weather not set". */
export function chipText(tier: number | null, weather: Weather | null): { text: string; set: boolean } {
  if (tier === null && weather === null) return { text: 'Tier and weather not set', set: false };
  const t = tier === null ? 'Tier not set' : `T${String(tier)} ${TIER_NAMES[tier] ?? ''}`.trimEnd();
  const w = weather === null ? 'weather not set' : NAMES[weather];
  return { text: `${t}, ${w}`, set: true };
}
