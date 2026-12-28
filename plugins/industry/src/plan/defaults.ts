// What a new project copies from the plugin's defaults: the price side, Home, hauling and the slot limits. The reader
// takes the plugin store only; the host settings form holds no Industry defaults. The stored hauling values already are the
// fixed-point integers of `Haul`, so nothing is converted here.
import type { BasisFrom, Haul, StoredBasisV2 } from '../prices/basis.js';
import type { HubKey } from '../prices/hubs.js';
import type { Assume, MyMarket, Settings, SettingsDefaults } from '../store/schema.js';

export interface DefaultsSource { getSettings?(): Settings; getMarket?(): MyMarket | null }
export interface DefaultsRead { defaults: SettingsDefaults; market: MyMarket | null; hub: HubKey }
export interface ProjectCopy { priceBasis: StoredBasisV2; assume: Assume }

/** The defaults, my market and the Settings hub; null when the store has no settings (a test rig), so the caller keeps today's behaviour. */
export function readDefaults(store: DefaultsSource): DefaultsRead | null {
  if (store.getSettings === undefined) return null;
  const settings = store.getSettings();
  return { defaults: settings.defaults ?? {}, market: store.getMarket?.() ?? null, hub: settings.hub ?? 'jita' };
}

const isNum = (n: unknown): n is number => typeof n === 'number';

/** All four hauling values set and a max volume above 0; anything else is no hauling. */
export function haulFromDefaults(h: SettingsDefaults['haul']): Haul | undefined {
  if (h === undefined || !isNum(h.rateH) || !isNum(h.feeE4) || !isNum(h.maxM3E4) || !isNum(h.minRewardH) || !(h.maxM3E4 > 0)) return undefined;
  return { rateH: h.rateH, feeE4: h.feeE4, maxM3E4: h.maxM3E4, minRewardH: h.minRewardH };
}

/** The project's own copy of the defaults, every part marked as still following them. Deep copies: editing the result never changes the settings. */
export function copyFor(defaults: SettingsDefaults, market: MyMarket | null, hub: HubKey): ProjectCopy {
  const from: BasisFrom = { side: true, home: true, haul: true };
  const priceBasis: StoredBasisV2 = { v: 2, side: defaults.side === 'buy' ? 'buy' : 'sell', hub, from };
  if (market !== null) priceBasis.home = structuredClone(market);
  const haul = haulFromDefaults(defaults.haul);
  if (haul !== undefined) priceBasis.haul = haul;
  const assume: Assume = { longestJobS: 2_592_000, fromSlots: true };
  if (defaults.slotLimits !== undefined) assume.slotLimits = structuredClone(defaults.slotLimits);
  return { priceBasis, assume };
}
