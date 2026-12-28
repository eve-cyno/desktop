// The map's right-click menu as data: groups, entries and one pure builder (the route menu design in docs/superpowers/specs).
// Entries read only the MenuContext; their `run` calls an injected MenuActions (implemented in app/menuactions.ts), so this file stays pure.
import type { ViewKind } from '../app/prefs.js';
import { count } from './sendresult.js';
import { atATime, groupTarget } from './sendtargets.js';
import { MAX_TARGETS } from './sendflow.js';

export type MenuTarget =
  | { kind: 'system'; idx: number; id: number; regionId: number; markers: number }
  | { kind: 'character'; characterId: number; idx: number | null }
  | { kind: 'link'; fromIdx: number; toIdx: number; regionId: number }
  | { kind: 'region'; regionId: number }
  | { kind: 'empty'; view: ViewKind; regionId: number | null };

export interface CharRef { id: number; name: string; online: boolean; portrait?: string | null }

export interface MenuContext {
  target: MenuTarget;
  /** The clicked system's name ("X" in "Route to X"). Not in the design's context list; the labels need it. Empty for targets without one. */
  targetName: string;
  view: ViewKind;
  via: 'pointer' | 'keyboard';
  at: { x: number; y: number };
  route: {
    start: number | null; path: number[] | null;
    why: 'no_start' | 'is_start' | 'avoided' | 'none' | null;
    every: boolean; everyNote: string | null;
    /** The avoid list or the Zarzakh switch changes this route: every jump is sent although the switch is off (`every` is on then). */
    forced?: boolean;
    /** The target is on the avoid list. */
    avoided?: boolean;
  };
  send: {
    available: boolean; busy: boolean;
    characters: CharRef[];
    groups: { id: string; name: string; characterIds: number[] }[];
    shortcutId: number | null; shortcutWhy: 'none_followed' | 'active_no_char' | null;
    lastFail: ReadonlyMap<number, 'reauth'>;
  };
  grants: { characters: boolean; esi: boolean; windows: boolean; clipboard: boolean };
  shortcutsOn: boolean;
}

/** What a menu row does. Implemented in app/menuactions.ts; every method starts its host call synchronously (gesture credit). */
export interface MenuActions {
  routeTo(c: MenuContext): void;
  sendChar(c: MenuContext, characterId: number): void;
  sendGroup(c: MenuContext, groupId: string): void;
  sendAll(c: MenuContext): void;
  toggleAvoid(c: MenuContext): void;
}

export interface MenuChild {
  id: string; label: string; detail?: string; warn?: boolean; tag?: string; portrait?: CharRef;
  disabled?: string | null;
  run(c: MenuContext, a: MenuActions): void;
}

/** A child as the view gets it: `run` is bound to the context. */
export interface MenuChildModel extends Omit<MenuChild, 'run'> { run(a: MenuActions): void }
const bind = (c: MenuContext, k: MenuChild): MenuChildModel => ({ ...k, run: a => k.run(c, a) });

export type ClickBinding = 'shift' | 'ctrl' | 'ctrl+shift';

export interface MenuEntry {
  id: string; group: string; order: number;
  targets: MenuTarget['kind'][];
  label(c: MenuContext): string;
  click?: ClickBinding;
  visible?(c: MenuContext): boolean;
  disabled?(c: MenuContext): string | null;
  /** A submenu (one level only); an entry with children has no `run`. */
  children?(c: MenuContext): MenuChild[];
  run?(c: MenuContext, a: MenuActions): void;
}

export interface MenuGroup { id: string; order: number; label: string; collapse: 'never' | 'auto' | 'always' }

export const COLLAPSE_AT = 4;   // `auto` collapses a group above this many visible entries
export const MAX_TOP_ROWS = 12; // top-level rows, entries plus collapsed groups

export const GROUPS: readonly MenuGroup[] = [
  { id: 'route', order: 10, label: 'Route', collapse: 'never' },
  { id: 'system', order: 20, label: 'System', collapse: 'auto' },
  { id: 'marks', order: 30, label: 'Marks', collapse: 'auto' },
];

// ---- v1 entries ---------- ----

const R_NO_CHAR = 'Add a character in Characters';
const R_NO_API = 'This map cannot set waypoints. Update the plugin permissions in Plugins.';
const R_BUSY = 'Sending…';
const R_OFFLINE = 'offline. Log in to send';   // the game ignores a route sent to an offline character, so the map never sends to one
const R_GROUP_OFFLINE = 'nobody in it is online';

function routeToReason(c: MenuContext): string | null {
  switch (c.route.why) {
    case 'no_start': return 'Set a start: type From in Route, or follow a character';
    case 'is_start': return `${c.targetName} is the start`;
    case 'avoided': return 'No route without your avoided systems or Zarzakh';
    case 'none': return 'No route between these systems';
    default: return null;
  }
}
function sendReason(c: MenuContext): string | null {
  if (c.send.characters.length === 0) return R_NO_CHAR;
  if (!c.send.available) return R_NO_API;
  if (c.send.busy) return R_BUSY;
  return null;
}
function onlineCount(c: MenuContext): number { return c.send.characters.filter(x => x.online).length; }

function charChildren(c: MenuContext): MenuChild[] {
  return c.send.characters.map(ch => {
    const kid: MenuChild = { id: `char:${ch.id}`, label: ch.name, portrait: ch, run: (cc, a) => a.sendChar(cc, ch.id) };
    if (ch.id === c.send.shortcutId && c.shortcutsOn) kid.detail = 'Ctrl+click';
    if (c.send.lastFail.get(ch.id) === 'reauth') { kid.tag = 'needs re-authorisation'; kid.warn = true; }
    // Without the window list every row reads online; the offline reason is not a warning.
    if (c.grants.windows && !ch.online) { kid.disabled = R_OFFLINE; delete kid.warn; }
    return kid;
  });
}
function groupChildren(c: MenuContext): MenuChild[] {
  return c.send.groups.filter(g => g.characterIds.length > 0).map(g => {   // a group whose members the map does not know has nobody to send to
    const n = g.characterIds.length, t = groupTarget(c, g.id);
    const on = t ? t.total : n, off = t?.offline?.length ?? 0;
    const kid: MenuChild = { id: `group:${g.id}`, label: g.name, detail: off > 0 ? `${on} of ${on + off} online${on > MAX_TARGETS ? `, ${MAX_TARGETS} at a time` : ''}` : atATime(n) ?? count(n, 'character'), run: (cc, a) => a.sendGroup(cc, g.id) };
    if (on === 0 && off > 0) kid.disabled = R_GROUP_OFFLINE;
    return kid;
  });
}

export const ENTRIES: readonly MenuEntry[] = [
  {
    id: 'route.avoid', group: 'route', order: 50, targets: ['system'],
    label: c => c.route.avoided ? `Stop avoiding ${c.targetName}` : `Avoid ${c.targetName}`,
    run: (c, a) => a.toggleAvoid(c),
  },
  {
    id: 'route.to', group: 'route', order: 10, targets: ['system'], click: 'shift',
    label: c => `Route to ${c.targetName}`,
    disabled: routeToReason,
    run: (c, a) => a.routeTo(c),
  },
  {
    id: 'route.send.char', group: 'route', order: 20, targets: ['system'], click: 'ctrl',
    label: () => 'Route and send to a character',
    disabled: sendReason,
    children: charChildren,
  },
  {
    id: 'route.send.group', group: 'route', order: 30, targets: ['system'],
    label: () => 'Route and send to a group',
    disabled: c => sendReason(c) ?? (c.send.groups.every(g => g.characterIds.length === 0) ? 'No groups yet. Make one in Settings, Characters.' : null),
    children: groupChildren,
  },
  {
    id: 'route.send.all', group: 'route', order: 40, targets: ['system'], click: 'ctrl+shift',
    label: c => c.grants.windows ? `Route and send to all online (${onlineCount(c)})` : `Route and send to all (${c.send.characters.length})`,
    disabled: c => sendReason(c) ?? (c.grants.windows && onlineCount(c) === 0 ? 'No character has an EVE window open' : null),
    run: (c, a) => a.sendAll(c),
  },
];

// ---- the model the view draws ----

export interface MenuRowModel {
  kind: 'row';
  id: string; label: string;
  /** Why the row is disabled; always set on a disabled row (accessible description). */
  reason: string | null;
  /** Draw the reason under the label: false on a row whose neighbour below has the same reason. */
  showReason: boolean;
  disabled: boolean;
  click: ClickBinding | null;
  /** A submenu; null on a plain or disabled row. */
  children: MenuChildModel[] | null;
  /** Null on a disabled row and on a row with children. */
  run: ((a: MenuActions) => void) | null;
}
export type MenuItem = MenuRowModel | { kind: 'sep' };
export interface MenuModel { items: MenuItem[] }

function rowOf(c: MenuContext, e: MenuEntry): MenuRowModel {
  const reason = e.disabled?.(c) ?? null;
  const kids = !reason && e.children ? e.children(c).map(k => bind(c, k)) : null;
  return {
    kind: 'row', id: e.id, label: e.label(c), reason, showReason: reason !== null, disabled: reason !== null,
    click: e.click ?? null, children: kids,
    run: !reason && !e.children && e.run ? a => e.run!(c, a) : null,
  };
}

/** A collapsed group is one row whose submenu holds its entries. Submenus are one level deep, so an entry with its own children cannot be a child and is left out. */
function groupRow(c: MenuContext, g: MenuGroup, entries: MenuEntry[]): MenuRowModel {
  const kids = entries.filter(e => !e.children).map(e => bind(c, {
    id: e.id, label: e.label(c), disabled: e.disabled?.(c) ?? null, run: (cc, a) => e.run?.(cc, a),
  }));
  return { kind: 'row', id: `group:${g.id}`, label: g.label, reason: null, showReason: false, disabled: false, click: null, children: kids, run: null };
}

/** The visibility rules of the menu. Null: no visible row, so no menu. */
export function buildMenu(c: MenuContext, groups: readonly MenuGroup[], entries: readonly MenuEntry[]): MenuModel | null {
  const items: MenuItem[] = [];
  for (const g of [...groups].sort((a, b) => a.order - b.order)) {
    const vis = entries
      .filter(e => e.group === g.id && e.targets.includes(c.target.kind) && (e.visible ? e.visible(c) : true))
      .sort((a, b) => a.order - b.order);
    if (vis.length === 0) continue;
    if (items.length > 0) items.push({ kind: 'sep' });
    if (g.collapse === 'always' || (g.collapse === 'auto' && vis.length > COLLAPSE_AT)) items.push(groupRow(c, g, vis));
    else for (const e of vis) items.push(rowOf(c, e));
  }
  if (items.length === 0) return null;
  // Equal reasons on neighbouring rows show once, under the last of them.
  for (let i = 0; i < items.length - 1; i++) {
    const a = items[i], b = items[i + 1];
    if (a.kind === 'row' && b.kind === 'row' && a.reason !== null && a.reason === b.reason) a.showReason = false;
  }
  return { items };
}
