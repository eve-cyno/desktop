// Who a menu or shortcut send goes to: one character, a host group's members, or every character with an EVE window open.
// The host takes MAX_TARGETS characters per call, so a longer list is cut in the submenu order and the rest is offered as "Send to the other n". Pure.
import type { MenuContext } from './menu.js';
import { MAX_TARGETS } from './sendflow.js';

export interface TargetSet {
  /** The first batch: at most MAX_TARGETS ids, in the order given. */
  ids: number[];
  /** The characters left for the next click. */
  rest: number[];
  /** Everyone asked for: `ids` plus `rest`. */
  total: number;
  /** Group members left out because they are offline (only when the window list is known); a group send reports them. */
  offline?: number[];
}

/** "20 of 23 at a time" for a list the host takes in batches; null when one call does it. */
export function atATime(total: number): string | null { return total > MAX_TARGETS ? `${MAX_TARGETS} of ${total} at a time` : null; }

/** The first MAX_TARGETS distinct ids and the rest. */
export function takeBatch(all: readonly number[]): TargetSet {
  const ids = [...new Set(all)];
  return { ids: ids.slice(0, MAX_TARGETS), rest: ids.slice(MAX_TARGETS), total: ids.length };
}
export function characterTarget(id: number): TargetSet { return takeBatch([id]); }
/** A host group's online members the map knows, in the group's order, and the offline ones as `offline`; null when the group is gone. Without the window list nobody is offline. */
export function groupTarget(c: Pick<MenuContext, 'send' | 'grants'>, groupId: string): TargetSet | null {
  const g = c.send.groups.find(x => x.id === groupId);
  if (!g) return null;
  const byId = new Map(c.send.characters.map(x => [x.id, x] as const));
  const members = [...new Set(g.characterIds)].filter(id => byId.has(id));
  const isOff = (id: number): boolean => c.grants.windows && !byId.get(id)!.online;
  return { ...takeBatch(members.filter(id => !isOff(id))), offline: members.filter(isOff) };
}
/** Every character with an EVE window open, in the submenu order; without the window list (`grants.windows` off) every character. */
export function allTarget(c: Pick<MenuContext, 'send' | 'grants'>): TargetSet {
  return takeBatch(c.send.characters.filter(x => !c.grants.windows || x.online).map(x => x.id));
}
