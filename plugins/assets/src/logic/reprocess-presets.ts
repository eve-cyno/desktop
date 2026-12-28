// Reprocessing yield presets and the yield input parser. Pure.
//
// Every constant below was read from the SDE build 3682781_20261110 (`eve-cyno-data/data/sde/sde.sqlite`, read only) with the
// query named next to it. `dgmTypeAttributes ta join dgmAttributeTypes a using(attributeID)` is written `dgm` in the query notes. "Skills at V" and the
// implant are the stated assumptions of the preset picker (the Janice approach); nothing here reads a character.

/** Percent, 0 to 100, as the user types it and as the data repo's GetReprocessingYield takes it. */
export interface Yields { ore: number; gas: number; other: number; tax: number }

export type Place = 'npc' | 'high' | 'low' | 'null';
export type Structure = 'athanor' | 'tatara';
export type Rig = 'none' | 't1' | 't2';
export type Implant = 0 | 1 | 2 | 4;
/** An ore preset: `npc` has no structure and no rig; a structure place names the refinery and the rig (both set then). */
export interface OrePreset { place: Place; structure?: Structure; rig?: Rig; implant: Implant }

export const SDE_CONSTANTS = {
  /** `strRefiningYieldBonus` (attributeID 2722, percent) of the refineries. Query: select t.typeName, ta.valueFloat from dgm join invTypes t using(typeID) where attributeID = 2722 and typeID in (35835, 35836): Athanor 2.0, Tatara 5.5. The NPC station has none. */
  structureBonusPct: { athanor: 2.0, tatara: 5.5 },
  /** `refiningYieldMultiplier` (717) of the reprocessing rigs. Query: the same on typeID in (46639, 46640) (Standup L-Set Reprocessing Monitor I and II; the XL-Set rigs 46641 and 46642 carry the same values): Tech I 0.51, Tech II 0.53. */
  rigMultiplier: { t1: 0.51, t2: 0.53 },
  /** `hiSecModifier` (2355), `lowSecModifier` (2356), `nullSecModifier` (2357) of the same rigs: 1.0, 1.06, 1.12. */
  securityModifier: { high: 1.0, low: 1.06, null: 1.12 },
  /**
   * `refiningYieldMutator` (379), percent per level. Query: select typeID, typeName, valueFloat from dgm join invTypes using(typeID) where attributeID = 379:
   * 3385 Reprocessing 3.0; 3389 Reprocessing Efficiency 2.0; 12196 Scrapmetal Processing 2.0; every ore, ice and moon ore processing skill (12180 Arkonor ... 18025 Ice,
   * 46153-46156 moon ore, 60378-60381) 2.0, so "the ore's own skill" is the same 2.0 whichever it is.
   */
  skillPctPerLevel: { reprocessing: 3, efficiency: 2, oreProcessing: 2, scrapmetal: 2 },
  /** `refiningYieldMutator` (379) of the Zainou 'Beancounter' implants. Query: the same, typeName like 'Zainou%Reprocessing RX-%': RX-801 (27175) 1.0, RX-802 (27169) 2.0, RX-804 (27174) 4.0. */
  implantPct: { 0: 0, 1: 1, 2: 2, 4: 4 },
  /** 50 %: the yield of reprocessing without a rig (the game's base, and the 50 % of the NPC station); a rig gives 100 x `refiningYieldMultiplier` x the security modifier instead. */
  rigBase: 50,
  /**
   * Gas (group 4168 Compressed Gas): `gasDecompressionBaseEfficiency` (3262) 0.8 of the Standup Reprocessing Facility I (35899); `GasDecompressionEfficiencyBonus` (3260) 1.0 per level of
   * 62452 Gas Decompression Efficiency; `structureGasDecompressionEfficiencyBonus` (3261) of the refineries: Athanor (35835) 0.04, Tatara (35836) 0.1.
   * Query: select typeID, typeName, attributeName, valueFloat from dgm join invTypes using(typeID) where attributeID in (3260, 3261, 3262). The SDE gives the three terms, not how they
   * combine; they are summed (in percentage points), which gives the expected 95 % for the Tatara at skill V (80 + 5 + 10).
   */
  gas: { basePct: 80, perLevelPct: 1, structurePct: { athanor: 4, tatara: 10 } },
  /** Reprocessing, Reprocessing Efficiency and the ore skill are assumed at level V. */
  skillLevel: 5,
} as const;

const SECURITY = SDE_CONSTANTS.securityModifier;
const SKILL = SDE_CONSTANTS.skillPctPerLevel;
const V = SDE_CONSTANTS.skillLevel;
/** Six decimals: the products of the formula carry float noise (50 x 1.1 = 55.00000000000001), none of it is data. */
const clean = (x: number): number => Math.round(x * 1e6) / 1e6;
/** One decimal, for display only (the stored and used value is never rounded to it). */
export const roundOne = (x: number): number => Math.round(x * 10) / 10;

/**
 * The ore yield of a preset, in percent: base x (1 + structure bonus) x (1 + 3 % x V) x (1 + 2 % x V) x (1 + 2 % x V) x (1 + implant), where base = 50 without a rig (and in an NPC
 * station) and 100 x rig multiplier x security modifier with one. The security band counts only with a rig.
 */
export function orePresetYield(p: OrePreset): number {
  const structure = p.place === 'npc' ? 0 : SDE_CONSTANTS.structureBonusPct[p.structure!] / 100;
  const base = p.place === 'npc' || p.rig === 'none' || p.rig === undefined ? SDE_CONSTANTS.rigBase : 100 * SDE_CONSTANTS.rigMultiplier[p.rig] * SECURITY[p.place];
  return clean(base * (1 + structure) * (1 + SKILL.reprocessing * V / 100) * (1 + SKILL.efficiency * V / 100) * (1 + SKILL.oreProcessing * V / 100) * (1 + SDE_CONSTANTS.implantPct[p.implant] / 100));
}

/** Every preset the picker can reach, in picker order: the NPC station, then place, structure, rig, implant. */
export function allOrePresets(): OrePreset[] {
  const out: OrePreset[] = [];
  const implants: Implant[] = [0, 1, 2, 4];
  for (const implant of implants) out.push({ place: 'npc', implant });
  for (const place of ['high', 'low', 'null'] as const) for (const structure of ['athanor', 'tatara'] as const) for (const rig of ['none', 't1', 't2'] as const) for (const implant of implants) out.push({ place, structure, rig, implant });
  return out;
}

/**
 * The first preset whose yield equals `value` (within 1e-6, the `clean` step), or null: the field then reads `Custom`. Exact, never by one-decimal rounding: 13 pairs of
 * presets collide at one decimal (72.4 is both the NPC station with the 4 % implant, 72.358, and the high-sec Athanor with a T1 rig, 72.386), so a value typed with one
 * decimal would take the wrong one. This is a fallback only: a preset fills the field with its exact value, and the caller keeps the picked preset beside the value.
 * Skills (SDE `refiningYieldMutator` 379, percent per level): Reprocessing 3385 at 3, Reprocessing Efficiency 3389 at 2 (text "ore and ice"), Scrapmetal Processing 12196 at 2
 * (text "(but not ore and ice)": it is the skill of `other` only, the ore skills are not applied to it).
 */
export function matchOrePreset(value: number): OrePreset | null {
  return allOrePresets().find(p => Math.abs(orePresetYield(p) - value) < 1e-6) ?? null;
}

/** Gas at the skill-V maximum: the Tatara (the best refinery), 80 + 1 x 5 + 10 = 95 %. */
export const GAS_MAX_YIELD: number = SDE_CONSTANTS.gas.basePct + SDE_CONSTANTS.gas.perLevelPct * V + SDE_CONSTANTS.gas.structurePct.tatara;
/** Everything else at the Scrapmetal Processing skill V: 50 x (1 + 2 % x 5) = 55 % (the maximum; the other skills are not applied to it). */
export const OTHER_MAX_YIELD: number = clean(SDE_CONSTANTS.rigBase * (1 + SKILL.scrapmetal * V / 100));

/** The best-case defaults of the panel: null-sec Tatara, T2 rig, 4 % implant; gas and scrap at their maximum; no tax. */
export const DEFAULT_YIELDS: Readonly<Yields> = Object.freeze({
  ore: orePresetYield({ place: 'null', structure: 'tatara', rig: 't2', implant: 4 }), gas: GAS_MAX_YIELD, other: OTHER_MAX_YIELD, tax: 0,
});

export type YieldParse = { ok: true; value: number } | { ok: false };
/** A typed yield or tax: a number from 0 to 100, the comma accepted as the decimal mark (`88,5`); anything else is an error (`88x`, `1e2`, `88%`, an empty field). */
export function parseYieldInput(text: string): YieldParse {
  const t = text.trim();
  if (!/^\d+(?:[.,]\d+)?$/.test(t)) return { ok: false };
  const v = Number(t.replace(',', '.'));
  return Number.isFinite(v) && v >= 0 && v <= 100 ? { ok: true, value: v } : { ok: false };
}
