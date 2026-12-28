// The yield of the reprocessing panel, kept in meta `reprocess_yield`: the four values and the ore preset the user picked. The plugin's own
// local data. A stored value that does not read back whole is the defaults and counts as not saved (the panel then says `Best-case defaults.`).
//
// The preset is stored beside the value because one decimal collides (13 pairs of presets) and so does the full value (no rig + 2 % implant and the
// high-sec Athanor with a T1 rig and no implant are both 72.38583): on reopen the stored preset wins while it still gives the stored ore value, and only without
// one (or when it no longer gives it) the exact `matchOrePreset` is asked.
import { DEFAULT_YIELDS, matchOrePreset, orePresetYield, type Implant, type OrePreset, type Place, type Rig, type Structure, type Yields } from '../logic/reprocess-presets.js';
import type { NamedQuery, WriteBatch } from './queries.js';

export const REPROCESS_KEY = 'reprocess_yield';
export const yieldQuery: NamedQuery = { name: 'reprocess.yield', sql: `SELECT value FROM meta WHERE key = '${REPROCESS_KEY}'`, params: [] };

/** What the panel and the dialog keep: the four values (percent) and the picked ore preset, null for a typed ore value. */
export interface StoredYield { yields: Yields; preset: OrePreset | null }
export interface YieldState extends StoredYield { /** True when a yield was saved (the panel drops `Best-case defaults.`). */ saved: boolean }

/** The best-case preset of the defaults: null-sec Tatara, T2 rig, 4 % implant. */
export const DEFAULT_PRESET: OrePreset = { place: 'null', structure: 'tatara', rig: 't2', implant: 4 };

/** Two values are the same yield when they differ by less than the `clean` step of the preset formula. */
export const sameYield = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;

const PLACES: readonly Place[] = ['npc', 'high', 'low', 'null'];
const STRUCTURES: readonly Structure[] = ['athanor', 'tatara'];
const RIGS: readonly Rig[] = ['none', 't1', 't2'];
const IMPLANTS: readonly Implant[] = [0, 1, 2, 4];
const pct = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100;

/** A stored preset that is whole and reachable from the picker, or null. */
export function parsePreset(x: unknown): OrePreset | null {
  if (typeof x !== 'object' || x === null) return null;
  const o = x as Record<string, unknown>;
  if (!PLACES.includes(o.place as Place) || !IMPLANTS.includes(o.implant as Implant)) return null;
  if (o.place === 'npc') return { place: 'npc', implant: o.implant as Implant };
  if (!STRUCTURES.includes(o.structure as Structure) || !RIGS.includes(o.rig as Rig)) return null;
  return { place: o.place as Place, structure: o.structure as Structure, rig: o.rig as Rig, implant: o.implant as Implant };
}

/** The preset the dialog opens on for `ore`: the stored one while it still gives that value, else the exact match, else null (`Custom`). */
export function presetFor(ore: number, stored: OrePreset | null): OrePreset | null {
  if (stored !== null && sameYield(orePresetYield(stored), ore)) return stored;
  return matchOrePreset(ore);
}

/** The state from the stored text (the first cell of the `yieldQuery` row, or undefined for no row). */
export function parseYield(text: unknown): YieldState {
  const none: YieldState = { yields: { ...DEFAULT_YIELDS }, preset: DEFAULT_PRESET, saved: false };
  if (typeof text !== 'string') return none;
  let j: unknown;
  try { j = JSON.parse(text); } catch { return none; }
  if (typeof j !== 'object' || j === null) return none;
  const o = j as Record<string, unknown>;
  if (!pct(o.ore) || !pct(o.gas) || !pct(o.other) || !pct(o.tax)) return none;
  const yields: Yields = { ore: o.ore, gas: o.gas, other: o.other, tax: o.tax };
  return { yields, preset: presetFor(yields.ore, parsePreset(o.preset)), saved: true };
}

/** One write that stores the four values and the preset (null for a typed ore value). */
export function setYieldBatch(s: StoredYield): WriteBatch {
  const { ore, gas, other, tax } = s.yields;
  return { name: 'reprocess.setYield', statements: [{ sql: `INSERT OR REPLACE INTO meta (key, value) VALUES ('${REPROCESS_KEY}', ?1)`, params: [JSON.stringify({ ore, gas, other, tax, preset: s.preset })] }] };
}
