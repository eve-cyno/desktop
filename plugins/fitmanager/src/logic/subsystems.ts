// Strategic cruisers (T3): a hull has one subsystem slot per group (SDE subSystemSlot 125 Core, 126 Defensive, 127 Offensive, 128 Propulsion). Pure, no DOM.
// The engine's modules of group 'subsystem' carry an index; the plugin gives every kind a fixed one (Core 0, Defensive 1, Offensive 2, Propulsion 3, the order the ring draws
// them top to bottom). A module the game has no slot for (a second one of a kind, from an import) keeps an index from 4 on: it is flagged, never dropped.
import { t } from './strings.js';

export type SubsystemKind = 'core' | 'defensive' | 'offensive' | 'propulsion';
export const SUBSYSTEM_KINDS: readonly SubsystemKind[] = ['core', 'defensive', 'offensive', 'propulsion'];
/** The number of real subsystem slots: the indexes of the extras start here. */
export const SUBSYSTEM_SLOTS = SUBSYSTEM_KINDS.length;

const BY_GROUP: Record<string, SubsystemKind> = { 'Core Subsystem': 'core', 'Defensive Subsystem': 'defensive', 'Offensive Subsystem': 'offensive', 'Propulsion Subsystem': 'propulsion' };

/** The kind of a subsystem item from its ItemInfo.group ("Core Subsystem" and so on); null for any other group, or when the group is unknown. */
export function subsystemKind(group: string | undefined | null): SubsystemKind | null {
  return group === undefined || group === null ? null : BY_GROUP[group] ?? null;
}
/** The group string of a kind, the one the item search matches. */
export const subsystemGroup = (kind: SubsystemKind): string => `${kind[0]!.toUpperCase()}${kind.slice(1)} Subsystem`;
/** The fixed index of a kind's slot. */
export const subsystemIndex = (kind: SubsystemKind): number => SUBSYSTEM_KINDS.indexOf(kind);
/** The kind whose slot an index is, or null for an index past the four (an extra). */
export const kindAt = (index: number): SubsystemKind | null => SUBSYSTEM_KINDS[index] ?? null;

export const kindName = (kind: SubsystemKind): string => t(`fm.ring.sub.group.${kind}`, {});
export const kindCode = (kind: SubsystemKind): string => t(`fm.ring.sub.codes.${kind}`, {});
export const emptyText = (kind: SubsystemKind): string => t('fm.ring.sub.empty', { group: kindName(kind) });
export const filledText = (kind: SubsystemKind, module: string): string => t('fm.ring.sub.filled', { group: kindName(kind), module });
export const missingText = (kind: SubsystemKind): string => t('fm.ring.sub.missing', { group: kindName(kind) });
export const extraText = (kind: SubsystemKind): string => t('fm.ring.sub.extra', { group: kindName(kind) });
export const extraNameText = (module: string): string => t('fm.ring.sub.extraName', { module });
export const removeText = (): string => t('fm.ring.sub.remove');
export const removeLabel = (module: string): string => t('fm.ring.sub.removeLabel', { module });

interface Placed { group: string; index: number | null; typeId: number }

/**
 * Puts the subsystems of a module list where the game has them: the first module of a kind (lowest index first, an unindexed one last) takes its kind's slot,
 * any further one of that kind and any module of an unknown kind gets the next free index from 4 on. Changes the modules' indexes in place, never the list.
 * `kindOf` gives a type's kind (null when its group is not known).
 */
export function placeSubsystems<M extends Placed>(modules: M[], kindOf: (typeId: number) => SubsystemKind | null): void {
  const subs = modules.filter((m) => m.group === 'subsystem');
  if (subs.length === 0) return;
  if (subs.some((m) => kindOf(m.typeId) === null)) return;      // a kind that is not known yet (item info not read): leave the indexes as they are, never demote a module past the four
  const order = [...subs].sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));      // stable: equal indexes keep the list order
  const taken = new Set<SubsystemKind>();
  const extras: M[] = [];
  for (const m of order) {
    const k = kindOf(m.typeId);
    if (k !== null && !taken.has(k)) { taken.add(k); m.index = subsystemIndex(k); } else extras.push(m);
  }
  let next = SUBSYSTEM_SLOTS;
  for (const m of extras) m.index = next++;
}

export interface SubsystemSlot<M> { kind: SubsystemKind; index: number; module: M | null }
export interface SubsystemSet<M> {
  /** The four slots in the game order. */
  slots: Array<SubsystemSlot<M>>;
  /** Fitted subsystems the game has no slot for (index 4 on, or a second of a kind). */
  extras: M[];
  /** The kinds nothing is fitted for. */
  missing: SubsystemKind[];
  /** The kinds fitted more than once. */
  duplicated: SubsystemKind[];
}
/** The four slots of a hull, from its subsystem modules (any index): the module of a kind at its own index, the others are extras. */
export function subsystemSet<M extends { index: number; typeId: number }>(modules: readonly M[], kindOf: (typeId: number) => SubsystemKind | null): SubsystemSet<M> {
  const count = new Map<SubsystemKind, number>();
  for (const m of modules) { const k = kindOf(m.typeId); if (k !== null) count.set(k, (count.get(k) ?? 0) + 1); }
  const slots = SUBSYSTEM_KINDS.map((kind, index) => ({ kind, index, module: modules.find((m) => m.index === index && kindOf(m.typeId) === kind) ?? null }));
  const inSlot = new Set(slots.flatMap((s) => (s.module === null ? [] : [s.module])));
  const extras = modules.filter((m) => !inSlot.has(m)).sort((a, b) => a.index - b.index);
  const fitted = new Set(modules.map((m) => kindOf(m.typeId)));
  return { slots, extras, missing: SUBSYSTEM_KINDS.filter((k) => !fitted.has(k)), duplicated: SUBSYSTEM_KINDS.filter((k) => (count.get(k) ?? 0) > 1) };
}
