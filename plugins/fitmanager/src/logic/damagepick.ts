// The pure part of the damage pattern picker: which tab holds a pick, the items of a tab, the button label and the custom split checks.
import type { FitDamageWeights } from '@eve-cyno/plugin-api';
import { DAMAGE_CATEGORY, DAMAGE_PATTERNS, DEFAULT_CUSTOM, validShares, type DamagePick, type Shares } from '../app/prefs.js';
import { t, type StringId } from './strings.js';

export { DAMAGE_CATEGORY, DEFAULT_CUSTOM, validShares };
export type { DamagePick, Shares };

export const DAMAGE_TABS = ['general', 'pve', 'abyss', 'pvp', 'custom'] as const;
export type DamageTab = (typeof DAMAGE_TABS)[number];

/** The tab that holds a pick: its category, or Custom. */
export function tabOf(pick: DamagePick): DamageTab { return pick === 'custom' ? 'custom' : DAMAGE_CATEGORY[pick]; }

/** The items of a tab, in the board order (the order of DAMAGE_PATTERNS inside the category); the Custom tab holds the one item `custom`. */
export function itemsOf(tab: DamageTab): readonly DamagePick[] {
  return tab === 'custom' ? ['custom'] : DAMAGE_PATTERNS.filter((id) => DAMAGE_CATEGORY[id] === tab);
}

/** The name of a pick as the menu shows it. */
export const nameOf = (pick: DamagePick): string => t(`fm.rail.dp.${pick}` as StringId);
/** The name on the button: the menu name without its bracket (PvP: "EMP (projectiles)" is "EMP"). */
export const shortName = (pick: DamagePick): string => nameOf(pick).replace(/ \(.*\)$/, '');

/** The picker button label: General keeps the plain name, Custom shows its four numbers, the others are "{tab} · {name}". */
export function buttonLabel(pick: DamagePick, custom: Shares): string {
  if (pick === 'custom') return t('fm.rail.dp.lbl.custom', { em: custom[0], th: custom[1], ki: custom[2], ex: custom[3] });
  const tab = tabOf(pick);
  return tab === 'general' ? nameOf(pick) : t('fm.rail.dp.lbl.tab', { tab: t(`fm.rail.dp.tab.${tab}` as StringId), name: shortName(pick) });
}

const finite = (n: number): number => (Number.isFinite(n) ? n : 0);
const sumOf = (v: readonly number[]): number => v.reduce((a, b) => a + finite(b), 0);

/** A field that is a number but not a whole number from 0 to 100. A field that is not a number (an empty or garbled input) counts as 0 and is no range problem. */
const outOfRange = (n: number): boolean => !Number.isNaN(n) && !(Number.isInteger(n) && n >= 0 && n <= 100);

/** A custom edit: the shares when they are a valid split, else the sum the four fields show (a field that is not a number counts as 0) and the reason: `range` when any field is not a whole number from 0 to 100, else `sum`. */
export function checkCustom(v: readonly number[]): { ok: true; shares: Shares } | { ok: false; sum: number; reason: 'sum' | 'range' } {
  if (validShares(v)) return { ok: true, shares: [v[0], v[1], v[2], v[3]] };
  return { ok: false, sum: sumOf(v), reason: v.some(outOfRange) ? 'range' : 'sum' };
}

/** The preview bar and its label: the four shares (a negative one counts as 0, so no bar gets a negative width) normalised by their sum and rounded; a sum of 0 gives all 0. */
export function previewOf(v: readonly number[]): [number, number, number, number] {
  const share = (i: number): number => Math.max(0, finite(v[i] ?? 0));
  const sum = share(0) + share(1) + share(2) + share(3);
  const at = (i: number): number => (sum > 0 ? Math.round((share(i) / sum) * 100) : 0);
  return [at(0), at(1), at(2), at(3)];
}

/** The engine form of a valid split. */
export const weightsOf = (s: Shares): FitDamageWeights => ({ em: s[0], thermal: s[1], kinetic: s[2], explosive: s[3] });
