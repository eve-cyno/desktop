// What the page remembers between sessions, under the storage key `ui:v1`. Character ids sit in two places: lastCharacter and the expanded tree keys
// (`owner:char:<id>`, `grp:owner:char:<id>:...`). The app drops every id characters.list() no longer returns at start (dropAbsentCharacters), also when the
// library cannot be opened. Reads never throw: a missing or odd value is the default.
import type { FitDamagePatternId, StorageNamespace } from '@eve-cyno/plugin-api';

/** The damage patterns of the picker, in menu order (the engine's FitDamagePatternId: 29 ids, the same order as the data repo). */
export const DAMAGE_PATTERNS: readonly FitDamagePatternId[] = [
  'uniform', 'em', 'thermal', 'kinetic', 'explosive', 'angel', 'blood', 'guristas', 'sansha', 'serpentis', 'rogueDrones',
  'abyssTriglavian', 'abyssDrifters', 'abyssSleepers', 'abyssRogueDrones', 'abyssOvermind', 'abyssSansha', 'abyssAngel', 'abyssConcord', 'abyssEdencom',
  'pvpMultifrequency', 'pvpScorch', 'pvpAntimatter', 'pvpVoid', 'pvpEmp', 'pvpPhasedPlasma', 'pvpFusion', 'pvpBarrage', 'pvpBaryon',
];
/** The tab a preset sits on (the data repo's category of it). */
export const DAMAGE_CATEGORY: Readonly<Record<FitDamagePatternId, 'general' | 'pve' | 'abyss' | 'pvp'>> = {
  uniform: 'general', em: 'general', thermal: 'general', kinetic: 'general', explosive: 'general',
  angel: 'pve', blood: 'pve', guristas: 'pve', sansha: 'pve', serpentis: 'pve', rogueDrones: 'pve',
  abyssTriglavian: 'abyss', abyssDrifters: 'abyss', abyssSleepers: 'abyss', abyssRogueDrones: 'abyss', abyssOvermind: 'abyss', abyssSansha: 'abyss', abyssAngel: 'abyss', abyssConcord: 'abyss', abyssEdencom: 'abyss',
  pvpMultifrequency: 'pvp', pvpScorch: 'pvp', pvpAntimatter: 'pvp', pvpVoid: 'pvp', pvpEmp: 'pvp', pvpPhasedPlasma: 'pvp', pvpFusion: 'pvp', pvpBarrage: 'pvp', pvpBaryon: 'pvp',
};
/** What the picker stores as the pick: a preset id, or `custom` (the four shares of `damageCustom`). */
export type DamagePick = FitDamagePatternId | 'custom';
/** The four shares of the custom split: EM, thermal, kinetic, explosive. */
export type Shares = readonly [number, number, number, number];
export const DEFAULT_CUSTOM: Shares = [25, 25, 25, 25];
/** A custom split the app may apply: four whole numbers from 0 to 100 that add up to 100. */
export function validShares(v: unknown): v is Shares {
  return Array.isArray(v) && v.length === 4 && v.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 100) && v.reduce((a: number, b: number) => a + b, 0) === 100;
}
const isPick = (v: unknown): v is DamagePick => v === 'custom' || DAMAGE_PATTERNS.some((d) => d === v);
const sharesOf = (v: unknown): Shares => (validShares(v) ? [v[0], v[1], v[2], v[3]] : DEFAULT_CUSTOM);
const sameShares = (a: Shares, b: Shares): boolean => a.every((x, i) => x === b[i]);

/**
 * damagePattern: the damage the EHP figure assumes, a preset id or `custom`. Plugin-owned, not a host setting: one value for every window and restart.
 * damageCustom: the shares of `custom`; kept when a preset is picked, so the Custom tab shows the last split. On disk it exists only while it differs from 25/25/25/25 (the 0.1.0 shape of an untouched profile).
 */
export interface Prefs {
  lastFit: string | null; expanded: string[]; picks: string[]; lastCharacter: number | null; damagePattern: DamagePick; damageCustom: Shares;
  /** Keep open (the proposals dock). Additive: a 0.1.0 `ui:v1` has none (read as false), and the key exists only while it is true (loadPrefs and savePrefs leave it out otherwise), so a profile that never pinned keeps its 0.1.0 shape. */
  dockPinned?: boolean;
}
export const PREFS_KEY = 'ui:v1';

const strings = (v: unknown): string[] => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : []);

export const defaultPrefs = (): Prefs => ({ lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', damageCustom: DEFAULT_CUSTOM });

export async function loadPrefs(storage?: Pick<StorageNamespace, 'get'>): Promise<Prefs> {
  if (!storage) return defaultPrefs();
  let v: Partial<Record<keyof Prefs, unknown>> | null;
  try { v = (await storage.get({ key: PREFS_KEY })) as typeof v; } catch { return defaultPrefs(); }
  if (!v || typeof v !== 'object') return defaultPrefs();
  return {
    lastFit: typeof v.lastFit === 'string' ? v.lastFit : null,
    expanded: strings(v.expanded), picks: strings(v.picks),
    lastCharacter: typeof v.lastCharacter === 'number' ? v.lastCharacter : null,
    damagePattern: isPick(v.damagePattern) ? v.damagePattern : 'uniform', damageCustom: sharesOf(v.damageCustom),
    ...(v.dockPinned === true ? { dockPinned: true } : {}),
  };
}

/**
 * Writes ui:v1. Any other save reads the stored object first and keeps the stored damagePattern, so a window that loaded an older value can never write it back over a
 * newer pick of another window. A pick (`pattern: true`) is the reverse: it reads the stored object and changes ONLY damagePattern, so what another window stored under the
 * other keys stays; with nothing stored it writes the whole object. A pin (`pin: true`, Keep open) does the same for dockPinned alone. Every other save keeps the STORED pin
 * (a window that never touched the pin must not unpin another window's), and with nothing stored writes the pin this window holds.
 */
export function savePrefs(storage: Pick<StorageNamespace, 'get' | 'set'> | undefined, prefs: Prefs, o: { pattern?: boolean; pin?: boolean } = {}): Promise<void> {
  if (!storage) return Promise.resolve();
  // One window, one queue: a save reads the stored object and writes it back, so two overlapping saves could write the old damagePattern over a pick that landed between.
  const next = (chains.get(storage) ?? Promise.resolve()).then(() => write(storage, prefs, o));
  chains.set(storage, next);
  return next;
}
const chains = new WeakMap<object, Promise<void>>();

async function write(storage: Pick<StorageNamespace, 'get' | 'set'>, prefs: Prefs, o: { pattern?: boolean; pin?: boolean }): Promise<void> {
  try {
    let value: Record<string, unknown> = { ...prefs };
    if (prefs.dockPinned !== true) delete value.dockPinned;
    if (sameShares(prefs.damageCustom, DEFAULT_CUSTOM)) delete value.damageCustom;
    let stored: unknown = null;
    try { stored = await storage.get({ key: PREFS_KEY }); } catch { stored = null; }
    const storedObj = stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : null;
    if (o.pattern === true) {
      if (storedObj !== null) {                                                           // a preset changes only damagePattern; a custom pick also writes its shares
        value = { ...storedObj, damagePattern: prefs.damagePattern };
        if (prefs.damagePattern === 'custom') { if (sameShares(prefs.damageCustom, DEFAULT_CUSTOM)) delete value.damageCustom; else value.damageCustom = prefs.damageCustom; }
      }
    } else if (o.pin === true) {
      if (storedObj !== null) { value = { ...storedObj }; if (prefs.dockPinned === true) value.dockPinned = true; else delete value.dockPinned; }
    } else {
      if (isPick(storedObj?.damagePattern)) value.damagePattern = storedObj!.damagePattern;
      else delete value.damagePattern;
      if (validShares(storedObj?.damageCustom) && !sameShares(storedObj!.damageCustom, DEFAULT_CUSTOM)) value.damageCustom = storedObj!.damageCustom;
      else delete value.damageCustom;
      if (storedObj !== null) { if (storedObj.dockPinned === true) value.dockPinned = true; else delete value.dockPinned; }
    }
    await storage.set({ key: PREFS_KEY, value });
  } catch { /* a preference is never worth an error */ }
}

/** Prefs without any character id that is not in `present`: lastCharacter and every expanded key that names such a character. */
export function dropAbsentCharacters(p: Prefs, present: readonly number[]): Prefs {
  const names = (key: string): number[] => [...key.matchAll(/char:(\d+)/g)].map((m) => Number(m[1]));
  return {
    ...p,
    expanded: p.expanded.filter((k) => names(k).every((id) => present.includes(id))),
    lastCharacter: p.lastCharacter !== null && present.includes(p.lastCharacter) ? p.lastCharacter : null,
  };
}
