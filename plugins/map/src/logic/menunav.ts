// Keyboard focus model of the route menu. Pure: the view feeds keys, draws `state`, runs `action`.
// Positions: `top` is an index into MenuModel.items (always a row). `open` is the items index of the open submenu row, `sub` the focused child
// (-1: the Back row of a drill-in). Disabled rows and children are focusable but never activate; separators are skipped.
import type { MenuChildModel, MenuModel, MenuRowModel } from './menu.js';

export const SUB_SCROLL_ABOVE = 10; // a submenu list scrolls above this many rows (the view sets the flag, no layout here)

export interface NavState { top: number; open: number | null; sub: number | null }
export interface NavKey { key: string; shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean }
export type NavAction =
  | { type: 'none' }
  | { type: 'close' }
  | { type: 'run'; item: MenuRowModel | MenuChildModel };
/** `handled`: the view calls preventDefault (and stops propagation on `close`). Unhandled keys are left to the page. */
export interface NavResult { state: NavState; action: NavAction; handled: boolean }

const NONE: NavAction = { type: 'none' };

/** Items indices of the rows, in order. */
export function navRows(m: MenuModel): number[] {
  const out: number[] = [];
  m.items.forEach((it, i) => { if (it.kind === 'row') out.push(i); });
  return out;
}
const rowAt = (m: MenuModel, i: number): MenuRowModel => m.items[i] as MenuRowModel;

/** Initial state: focus on the first row (disabled included). */
export function navOpen(m: MenuModel): NavState {
  return { top: navRows(m)[0] ?? 0, open: null, sub: null };
}

function step(pos: number, count: number, delta: number): number {
  return (pos + delta + count) % count;
}

/** `drill`: the stage is too narrow for two menus; the submenu replaces the body and has a Back row above its children. */
export function navPress(m: MenuModel, s: NavState, k: NavKey, drill: boolean): NavResult {
  const rows = navRows(m);
  const reply = (state: NavState, action: NavAction = NONE, handled = true): NavResult => ({ state, action, handled });
  if (rows.length === 0) return reply(s, k.key === 'Escape' ? { type: 'close' } : NONE);

  const kids = s.open !== null ? rowAt(m, s.open).children ?? [] : null;
  const inSub = kids !== null && s.sub !== null;
  const back = (): NavState => ({ top: s.open ?? s.top, open: null, sub: null });

  // Positions of the current list: top rows, or [Back?] + children.
  let positions: number[];
  let at: number;
  if (inSub) {
    positions = kids.map((_, i) => i);
    if (drill) positions.unshift(-1);
    at = positions.indexOf(s.sub as number);
  } else {
    positions = rows;
    at = rows.indexOf(s.top);
  }
  if (at < 0) at = 0;
  const moveTo = (p: number): NavResult => reply(inSub ? { ...s, sub: p } : { ...s, top: p });
  const labelOf = (p: number): string => inSub ? (kids[p]?.label ?? '') : rowAt(m, p).label;

  switch (k.key) {
    case 'ArrowDown': return moveTo(positions[step(at, positions.length, 1)]);
    case 'ArrowUp': return moveTo(positions[step(at, positions.length, -1)]);
    case 'Tab': return moveTo(positions[step(at, positions.length, k.shift ? -1 : 1)]);
    case 'Home': return moveTo(positions[0]);
    case 'End': return moveTo(positions[positions.length - 1]);
    case 'Escape':
      if (inSub) return reply(back());
      return reply(s, { type: 'close' });
    case 'ArrowLeft':
      return inSub ? reply(back()) : reply(s, NONE, false);
    case 'ArrowRight': case 'Enter': case ' ': {
      if (inSub) {
        if (s.sub === -1) return k.key === 'ArrowRight' ? reply(s) : reply(back());
        if (k.key === 'ArrowRight') return reply(s, NONE, false);
        const kid = kids[s.sub as number];
        return !kid || kid.disabled ? reply(s) : reply(s, { type: 'run', item: kid });
      }
      const r = rowAt(m, s.top);
      if (r.children && !r.disabled) return reply({ top: s.top, open: s.top, sub: r.children.length > 0 ? 0 : (drill ? -1 : null) });
      if (k.key === 'ArrowRight') return reply(s, NONE, false);
      if (r.disabled || !r.run) return reply(s);
      return reply(s, { type: 'run', item: r });
    }
    default: {
      if (k.key.length !== 1 || k.ctrl || k.alt || k.meta) return reply(s, NONE, false);
      // Letter type-ahead: the next row after the current one whose label starts with the letter; cycles; no buffer.
      const ch = k.key.toLowerCase();
      for (let n = 1; n <= positions.length; n++) {
        const p = positions[(at + n) % positions.length];
        if (p >= 0 && labelOf(p).toLowerCase().startsWith(ch)) return moveTo(p);
      }
      return reply(s);
    }
  }
}
