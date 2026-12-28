// The route menu (board-route-menu-2026-11-03.html: markup and class names byte for byte; behaviour: the route menu design in docs/superpowers/specs).
// Glue only: the rows come from logic/menu.ts (`buildMenu`), the keys from logic/menunav.ts (`navPress`), the header sub-line from logic/menuctx.ts, the actions from app/menuactions.ts.
// Names of characters and systems reach the DOM through textContent or setAttribute only. The board's own script is demo scaffolding and is not ported.
import type { Universe } from '../data/universe.js';
import { displaySecurity } from '../data/universe.js';
import { buildMenu, ENTRIES, GROUPS } from '../logic/menu.js';
import type { ClickBinding, MenuActions, MenuChildModel, MenuContext, MenuEntry, MenuGroup, MenuModel, MenuRowModel } from '../logic/menu.js';
import { menuSubline } from '../logic/menuctx.js';
import { navOpen, navPress } from '../logic/menunav.js';
import type { NavState } from '../logic/menunav.js';
import { secKey } from '../render/style.js';
import { initialsOf } from './thumbs.js';

const SVG = 'http://www.w3.org/2000/svg';
export const EDGE = 8;           // the card's margin to the stage edge (placeCard)
export const DRILL_BELOW = 540;  // a stage narrower than two menus shows a submenu in place (about 540 px)
const KEY: Record<ClickBinding, string> = { shift: 'Shift+click', ctrl: 'Ctrl+click', 'ctrl+shift': 'Ctrl+Shift+click' };

/** What the view reads from the menu controller (app/menuactions.ts `MenuController`). */
export interface MenuSource {
  /** The context of a menu on system `idx`; null: no such system. */
  context(idx: number, via: 'pointer' | 'keyboard', at: { x: number; y: number }): MenuContext | null;
  /** Reads the characters, groups and online state again (the menu opens). Never rejects. */
  refresh(): Promise<void>;
}
export interface MenuHooks {
  /** The controller; null before the page has made it (no menu then). */
  source(): (MenuSource & MenuActions) | null;
  universe(): Universe | null;
  /** Where the focus goes when the opener is gone (the canvas). */
  fallbackFocus(): HTMLElement | null;
  /** The menu closed, whatever the reason (the pinned card comes back). */
  onClose?(): void;
  /** Test seam: starts a timer and returns its cancel function; the real setTimeout by default. */
  setTimer?(fn: () => void, ms: number): () => void;
  /** The groups and entries the menu is built from; the tables of logic/menu.ts by default. */
  tables?: { groups: readonly MenuGroup[]; entries: readonly MenuEntry[] };
}
export interface MenuView {
  /** Opens the menu for system `idx` at a point of the stage (keyboard: the system's screen point). False: nothing to show. A menu already open is replaced. */
  open(idx: number, via: 'pointer' | 'keyboard', at: { x: number; y: number }): boolean;
  close(): void;
  isOpen(): boolean;
  /** Closes the menu when the universe it was opened on is gone (a new universe). Cheap; the page calls it on every data change. */
  sync(): void;
  dispose(): void;
}

// ---- placement (pure) ----------------------------------------------------------------------------------------------------------

/** At the pointer, flipped to the other side of it when it would leave the stage, never nearer than EDGE to the stage's top-left. */
export function placeMenu(size: { w: number; h: number }, stage: { w: number; h: number }, at: { x: number; y: number }): { left: number; top: number } {
  let x = at.x, y = at.y;
  if (x + size.w > stage.w - EDGE) x = at.x - size.w;
  if (y + size.h > stage.h - EDGE) y = at.y - size.h;
  return { left: Math.max(EDGE, x), top: Math.max(EDGE, y) };
}
/** A submenu beside its menu: to the right, else to the left; level with its row, pulled up to stay above the bottom margin. All numbers are stage coordinates. */
export function placeSub(size: { w: number; h: number }, stage: { w: number; h: number }, root: { left: number; right: number }, row: { top: number }): { left: number; top: number } {
  let x = root.right;
  if (x + size.w > stage.w - EDGE) x = root.left - size.w;
  const y = Math.min(row.top, stage.h - EDGE - size.h);
  return { left: Math.max(EDGE, x), top: Math.max(EDGE, y) };
}

// ---- the view ------------------------------------------------------------------------------------------------------------------

interface Open {
  idx: number; ctx: MenuContext; model: MenuModel; u: Universe; nav: NavState; drill: boolean; opener: HTMLElement | null;
  root: HTMLElement; body: HTMLElement; sub: HTMLElement | null;
  rows: Map<number, HTMLElement>; kids: HTMLElement[]; back: HTMLElement | null;
  prefix: string;
}

let serial = 0;

export function mountMenu(stage: HTMLElement, hooks: MenuHooks): MenuView {
  const d = stage.ownerDocument, win = d.defaultView;
  const tables = hooks.tables ?? { groups: GROUPS, entries: ENTRIES };
  let cur: Open | null = null;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = d.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const hook = (e: HTMLElement, name: string): void => e.setAttribute('data-t', name);
  const icon = (name: string, cls?: string): SVGSVGElement => {
    const svg = d.createElementNS(SVG, 'svg'), use = d.createElementNS(SVG, 'use');
    svg.setAttribute('class', cls ? `map-ico ${cls}` : 'map-ico'); svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', `#map-i-${name}`); svg.appendChild(use);
    return svg;
  };
  const size = (e: HTMLElement): { w: number; h: number } => ({ w: e.offsetWidth, h: e.offsetHeight });
  const stageSize = (): { w: number; h: number } => ({ w: stage.clientWidth, h: stage.clientHeight });

  // ---- markup -------------------------------------------------------------------------------------------------------------------

  /** The label of the group a row belongs to (the board's `role="group" aria-label`). */
  function groupLabel(row: MenuRowModel): string {
    if (row.id.startsWith('group:')) return row.label;
    const e = tables.entries.find(x => x.id === row.id);
    return tables.groups.find(g => g.id === e?.group)?.label ?? row.label;
  }
  const hasSub = (row: MenuRowModel): boolean => row.children !== null || tables.entries.find(e => e.id === row.id)?.children !== undefined;

  function why(text: string, warn: boolean, id: string): HTMLElement {
    const w = el('span', 'map-cm-why', text); w.id = id;
    if (warn) w.setAttribute('data-warn', '1');
    return w;
  }
  const describe = (b: HTMLElement, ids: (string | null)[]): void => { const l = ids.filter((x): x is string => !!x); if (l.length) b.setAttribute('aria-describedby', l.join(' ')); };

  function rowButton(o: Open, row: MenuRowModel, i: number, whyId: string | null): HTMLElement {
    const b = el('button'); b.setAttribute('type', 'button'); b.setAttribute('role', 'menuitem'); b.setAttribute('tabindex', '-1');
    hook(b, 'menu-row'); b.setAttribute('data-id', row.id);
    if (hasSub(row)) { b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', String(o.nav.open === i)); }
    if (row.disabled) b.setAttribute('aria-disabled', 'true');
    const text = el('span', undefined, row.label);
    b.append(text);
    let keyId: string | null = null;
    if (hasSub(row)) b.append(icon('next', 'map-cm-more'));
    else if (row.click && o.ctx.shortcutsOn) {
      const k = el('kbd', 'map-key', KEY[row.click]); k.setAttribute('aria-hidden', 'true'); b.append(k);
    } else b.append(el('span'));
    if (row.click && o.ctx.shortcutsOn) {
      const s = el('span', undefined, `Shortcut: ${KEY[row.click]}`); s.id = `${o.prefix}-key-${i}`; s.hidden = true; b.append(s); keyId = s.id;
    }
    if (row.showReason && row.reason !== null) b.append(why(row.reason, false, whyId!));
    describe(b, [row.reason !== null ? whyId : null, keyId]);
    return b;
  }

  function childButton(o: Open, k: MenuChildModel, i: number): HTMLElement {
    const b = el('button'); b.setAttribute('type', 'button'); b.setAttribute('role', 'menuitem'); b.setAttribute('tabindex', '-1');
    hook(b, 'menu-child'); b.setAttribute('data-id', k.id);
    const p = k.portrait;
    if (p) b.className = 'map-cm-ch';
    if (k.disabled) b.setAttribute('aria-disabled', 'true');
    let keyId: string | null = null;
    if (p) {
      const pt = el('span', 'map-pt'); pt.setAttribute('aria-hidden', 'true'); pt.setAttribute('data-follow', o.ctx.send.shortcutId === p.id ? '1' : '0');
      if (!p.online) pt.setAttribute('data-state', 'off');
      const im = el('span', 'im');
      if (typeof p.portrait === 'string' && p.portrait.startsWith('data:image/')) { const img = el('img'); img.setAttribute('alt', ''); img.setAttribute('src', p.portrait); img.setAttribute('width', '22'); img.setAttribute('height', '22'); im.append(img); }
      else im.append(el('span', 'ini', initialsOf(k.label)));
      pt.append(im);
      const name = el('span', undefined, k.label); name.setAttribute('title', k.label);
      b.append(pt, name);
      if (k.detail) { const kb = el('kbd', 'map-key', k.detail); kb.id = `${o.prefix}-ck-${i}`; b.append(kb); keyId = kb.id; } else b.append(el('span'));
    } else {
      const name = el('span', undefined, k.label); name.setAttribute('title', k.label);
      b.append(name);
      if (k.detail) b.append(el('small', undefined, k.detail)); else b.append(el('span'));
    }
    const reason = k.disabled ?? k.tag ?? null;
    let whyId: string | null = null;
    if (reason !== null) { whyId = `${o.prefix}-cw-${i}`; b.append(why(reason, k.warn === true, whyId)); }
    describe(b, [whyId, keyId]);
    return b;
  }

  /** The id of the `.map-cm-why` that describes a disabled row: its own, or that of the neighbour below with the same reason (the board shows it once, under the last). */
  function whyIds(o: Open): Map<number, string> {
    const out = new Map<number, string>(), items = o.model.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind !== 'row' || it.reason === null) continue;
      out.set(i, it.showReason ? `${o.prefix}-why-${i}` : out.get(i + 1) ?? `${o.prefix}-why-${i}`);
    }
    return out;
  }

  function group(label: string, kids: HTMLElement[]): HTMLElement {
    const g = el('div'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', label); g.append(...kids);
    return g;
  }
  const sep = (): HTMLElement => { const s = el('div', 'map-cm-sep'); s.setAttribute('role', 'separator'); return s; };

  /** The top-level rows in groups with separators, as the board's MENU() lays them out. */
  function topBody(o: Open): HTMLElement[] {
    o.rows.clear();
    const parts: HTMLElement[] = [], ids = whyIds(o);
    let run: HTMLElement[] = [], label = '';
    const flush = (): void => { if (run.length) parts.push(group(label, run)); run = []; };
    o.model.items.forEach((it, i) => {
      if (it.kind === 'sep') { flush(); parts.push(sep()); return; }
      if (run.length === 0) label = groupLabel(it);
      const b = rowButton(o, it, i, ids.get(i) ?? null);
      b.addEventListener('click', () => clickRow(i));
      b.addEventListener('pointerenter', () => hoverRow(i));
      o.rows.set(i, b); run.push(b);
    });
    flush();
    return parts;
  }

  function kidLabel(row: MenuRowModel): string {
    const k = row.children?.[0];
    return k?.id.startsWith('char:') ? 'Characters' : k?.id.startsWith('group:') ? 'Groups' : row.label;
  }
  function kidButtons(o: Open, row: MenuRowModel): HTMLElement[] {
    o.kids = (row.children ?? []).map((k, i) => {
      const b = childButton(o, k, i);
      b.addEventListener('click', () => clickKid(i));
      b.addEventListener('pointerenter', () => hoverKid(i));
      return b;
    });
    return o.kids;
  }
  const openRow = (o: Open): MenuRowModel | null => (o.nav.open === null ? null : (o.model.items[o.nav.open] as MenuRowModel));

  /** The submenu list: beside the menu (its own `.map-cm`), or in place with a Back row when the stage is too narrow for two menus. */
  function subBody(o: Open, row: MenuRowModel): HTMLElement[] {
    const kids = kidButtons(o, row), g = group(kidLabel(row), kids);
    if (!o.drill) return [g];
    const back = el('button', 'map-cm-back'); back.setAttribute('type', 'button'); back.setAttribute('role', 'menuitem'); back.setAttribute('tabindex', '-1'); hook(back, 'menu-back');
    back.append(icon('back'), el('span', undefined, row.label));
    back.addEventListener('click', () => apply({ top: o.nav.open ?? o.nav.top, open: null, sub: null }));
    back.addEventListener('pointerenter', () => { if (o.nav.sub !== -1) apply({ ...o.nav, sub: -1 }); });
    o.back = back;
    return [back, g];
  }

  function buildHeader(o: Open): HTMLElement | null {
    const c = o.ctx, t = c.target;
    if (t.kind !== 'system') return null;
    const u = o.u, h = el('div', 'map-cm-h'); h.setAttribute('aria-hidden', 'true'); hook(h, 'menu-head');
    const name = el('span', 'map-cm-name', c.targetName); name.setAttribute('title', c.targetName);
    const sec = el('span', 'map-sec', displaySecurity(u.security[t.idx]).toFixed(1)); sec.setAttribute('data-s', secKey(u.security[t.idx]));
    const region = u.regions.get(u.region[t.idx])?.name ?? '';
    h.append(name, sec, el('span', 'map-cm-reg', region));
    const sub = menuSubline(c, u);
    if (sub !== null) {
      const s = el('span', 'map-cm-sub', sub); s.id = `${o.prefix}-sub`; hook(s, 'menu-subline'); h.append(s);
      o.root.setAttribute('aria-describedby', s.id);
    }
    o.root.setAttribute('aria-label', `Actions for ${c.targetName}, ${sec.textContent}, ${region}`);
    return h;
  }

  /** (Re)draws the menu element from `o.model`; the submenu, when `o.nav.open` is set. */
  function draw(o: Open): void {
    removeSub(o);
    o.root.replaceChildren(); o.back = null; o.kids = [];
    o.root.removeAttribute('aria-describedby');
    const head = buildHeader(o);
    o.body = el('div', 'map-cm-body');
    const row = openRow(o);
    o.body.append(...(o.drill && row ? subBody(o, row) : topBody(o)));
    o.root.append(...(head ? [head, o.body] : [o.body]));
    if (row && !o.drill) mountSub(o, row);
    watch(o.root);
  }
  /** Puts the menu at its anchor, flipped by its current size: after the first draw, a redraw that changed its size, and a drill-in. */
  function place(o: Open): void {
    const p = placeMenu(size(o.root), stageSize(), o.ctx.at);
    o.root.style.left = `${p.left}px`; o.root.style.top = `${p.top}px`;
  }
  function markExpanded(o: Open): void { for (const [i, b] of o.rows) if (b.hasAttribute('aria-expanded')) b.setAttribute('aria-expanded', String(o.nav.open === i)); }

  function mountSub(o: Open, row: MenuRowModel): void {
    const s = el('div', 'map-menu map-cm'); s.setAttribute('role', 'menu'); s.setAttribute('aria-label', row.label); hook(s, 'menu-submenu');
    const body = el('div', 'map-cm-body');
    body.append(...subBody(o, row)); s.append(body); stage.append(s); o.sub = s;
    const sr = stage.getBoundingClientRect(), rr = o.root.getBoundingClientRect(), br = o.rows.get(o.nav.open!)?.getBoundingClientRect();
    const p = placeSub(size(s), stageSize(), { left: rr.left - sr.left, right: rr.right - sr.left }, { top: (br?.top ?? rr.top) - sr.top });
    s.style.left = `${p.left}px`; s.style.top = `${p.top}px`;
    watch(s);
  }
  function removeSub(o: Open): void { if (o.sub) { o.sub.remove(); o.sub = null; } }

  // ---- behaviour ----------------------------------------------------------------------------------------------------------------

  const listened = new WeakSet<HTMLElement>();
  /** One keydown listener per menu element; it reads the open menu at the time of the key. */
  function watch(e: HTMLElement): void {
    if (listened.has(e)) return;
    listened.add(e);
    e.addEventListener('keydown', onKey);
  }

  function focusNow(o: Open): void {
    const n = o.nav;
    const target = n.open !== null && n.sub !== null ? (n.sub === -1 ? o.back : o.kids[n.sub]) : o.rows.get(n.top);
    if (!target) return;
    target.focus();
    target.scrollIntoView?.({ block: 'nearest' });
  }

  /** Moves to a new navigation state: draws the submenu when it opened or closed, marks `aria-expanded`, moves the focus. */
  function apply(next: NavState): void {
    const o = cur; if (!o) return;
    const was = o.nav;
    o.nav = next;
    if (was.open !== next.open) {
      if (o.drill) { draw(o); place(o); }   // the body is replaced by the submenu, or back: its size changed
      else { removeSub(o); o.kids = []; const row = openRow(o); if (row) mountSub(o, row); markExpanded(o); }
    } else markExpanded(o);
    focusNow(o);
  }

  function run(item: MenuRowModel | MenuChildModel): void {
    const o = cur, act = hooks.source();
    if (!o || !act || item.disabled || !item.run) return;
    item.run(act);   // started synchronously from the press (the gesture credit lasts one second)
    close();
  }
  function clickRow(i: number): void {
    const o = cur; if (!o) return;
    const row = o.model.items[i] as MenuRowModel;
    if (row.disabled) { apply({ top: i, open: null, sub: null }); return; }   // focusable, never runs
    if (row.children) { apply({ top: i, open: i, sub: row.children.length > 0 ? 0 : (o.drill ? -1 : null) }); return; }
    o.nav = { top: i, open: null, sub: null };
    run(row);
  }
  function clickKid(i: number): void {
    const o = cur, row = o ? openRow(o) : null; if (!o || !row) return;
    const kid = row.children?.[i]; if (!kid) return;
    if (kid.disabled) { apply({ ...o.nav, sub: i }); return; }
    run(kid);
  }
  function hoverRow(i: number): void {
    const o = cur; if (!o) return;
    const row = o.model.items[i] as MenuRowModel, open = row.children && !o.drill ? i : null;
    if (o.nav.top === i && o.nav.open === open && o.nav.sub === null) return;
    apply({ top: i, open, sub: null });
  }
  function hoverKid(i: number): void { const o = cur; if (o && o.nav.sub !== i) apply({ ...o.nav, sub: i }); }

  function onKey(e: KeyboardEvent): void {
    const o = cur; if (!o) return;
    const r = navPress(o.model, o.nav, { key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey }, o.drill);
    if (!r.handled) return;   // left to the page
    e.preventDefault(); e.stopPropagation();   // Escape must not also unpin (tabs-view onKey)
    if (r.action.type === 'close') { close(); return; }
    if (r.action.type === 'run') { run(r.action.item); return; }
    apply(r.state);
  }

  /** A press outside the menu closes it and is swallowed: it picks nothing and unpins nothing. */
  const onDown = (e: Event): void => {
    const o = cur; if (!o) return;
    const t = e.target as Node | null;
    if (t && (o.root.contains(t) || (o.sub !== null && o.sub.contains(t)))) return;
    e.preventDefault(); e.stopPropagation();
    close();
    if ((e as PointerEvent).button === 0) eatNextClick();
  };
  /** The click that follows the press reaches nothing (a portrait, a link mark, Recenter or a toast button would act on it): one capture-phase eater, gone after one click or one second. */
  let swallow: ((c: Event) => void) | undefined;
  function eatNextClick(): void {
    if (!win) return;
    const eat = (c: Event): void => { c.stopPropagation(); c.preventDefault(); win.removeEventListener('click', eat, true); cancel(); swallow = undefined; };
    const start = hooks.setTimer ?? ((fn, ms) => { const h = setTimeout(fn, ms); return () => clearTimeout(h); });
    const cancel = start(() => { win.removeEventListener('click', eat, true); if (swallow === eat) swallow = undefined; }, 1_000);
    swallow = eat;
    win.addEventListener('click', eat, true);
  }
  const onBlur = (): void => close();

  function signature(m: MenuModel): string {
    return JSON.stringify(m.items.map(it => it.kind === 'sep' ? '-' : [it.id, it.label, it.reason, it.showReason, it.children?.map(k => [k.id, k.label, k.detail, k.tag, k.disabled, k.portrait?.online])]));
  }
  /** The lists were read again: draw the rows again when they changed, keeping the place when it still exists. */
  function refreshed(o: Open): void {
    const src = hooks.source(), u = hooks.universe();
    if (cur !== o || !src || !u || u !== o.u) return;
    const c = src.context(o.idx, o.ctx.via, o.ctx.at), m = c ? buildMenu(c, tables.groups, tables.entries) : null;
    if (!c || !m) { close(); return; }
    if (signature(m) === signature(o.model)) return;
    o.ctx = c; o.model = m;
    const keep = m.items[o.nav.top]?.kind === 'row' && (o.nav.open === null || m.items[o.nav.open]?.kind === 'row');
    o.nav = keep ? o.nav : navOpen(m);
    if (o.nav.open !== null && !(m.items[o.nav.open] as MenuRowModel).children) o.nav = { top: o.nav.top, open: null, sub: null };
    draw(o); place(o);
    if (o.sub) { removeSub(o); mountSub(o, openRow(o)!); }   // draw() mounted the submenu against the old root position: place() may have moved the root (a flip)
    focusNow(o);
  }

  function close(): void {
    const o = cur; if (!o) return;
    cur = null;
    d.removeEventListener('pointerdown', onDown, true); win?.removeEventListener('blur', onBlur);
    o.root.remove(); removeSub(o);
    const back = o.opener && o.opener.isConnected ? o.opener : hooks.fallbackFocus();
    back?.focus();
    hooks.onClose?.();
  }

  function open(idx: number, via: 'pointer' | 'keyboard', at: { x: number; y: number }): boolean {
    const src = hooks.source(), u = hooks.universe();
    if (!src || !u) return false;
    const c = src.context(idx, via, at), m = c ? buildMenu(c, tables.groups, tables.entries) : null;
    if (!c || !m) return false;
    const opener = d.activeElement as HTMLElement | null;
    close();   // a menu already open is replaced
    const root = el('div', 'map-menu map-cm'); root.setAttribute('role', 'menu'); hook(root, 'menu');
    const o: Open = { idx, ctx: c, model: m, u, nav: navOpen(m), drill: stage.clientWidth < DRILL_BELOW, opener: opener && opener !== d.body ? opener : null,
      root, body: root, sub: null, rows: new Map(), kids: [], back: null, prefix: `map-cm-${++serial}` };
    cur = o;
    draw(o);
    stage.append(root);
    place(o);
    d.addEventListener('pointerdown', onDown, true); win?.addEventListener('blur', onBlur);
    focusNow(o);
    void src.refresh().then(() => refreshed(o));
    return true;
  }

  return {
    open,
    close,
    isOpen: () => cur !== null,
    sync(): void { if (cur && hooks.universe() !== cur.u) close(); },
    dispose(): void { close(); },
  };
}
