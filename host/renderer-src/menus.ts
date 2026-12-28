// Host menus: the tile context menu (right-click on a tile), the full view's header menu, and the permission badge list. They sit over
// the plugin's slot, so each opens through the host layer (layer.ts). Escape and a click outside close a menu; closing returns focus to
// the opener. The entries come from the board's templates. Plugin settings, Permissions and Uninstall go to Settings (`MenuNav`); Uninstall is
// offered only for an installed copy (the host says which: `plugins.list`).
import { call } from './bridge.js';
import { $, tpl } from './dom.js';
import { press, setColor, setIcon, setLabel } from './common.js';
import { dropPopup, pushPopup, releaseLayer, topPopup, withLayer } from './layer.js';
import { risen } from './slot.js';
import type { Popup } from './layer.js';
import type { HomeItem, PermLine, PluginRow } from '../shared/hostui';

/** Where the entries that leave the menu go: the Settings pages (the main page owns the route). */
export type MenuNav = { settings(id: string): void; permissions(id: string): void; uninstall(id: string): void };

type Entry = { label: string; act: string };
// The board's entries, by their label.
const TILE: readonly Entry[] = [
  { label: 'Open in its own window', act: 'popout' },
  { label: 'Plugin settings', act: 'settings' },
  { label: 'Permissions', act: 'permissions' },
  { label: 'Mute notifications', act: 'mute' },
  { label: 'Disable', act: 'disable' },
  { label: 'Uninstall', act: 'uninstall' },
];
const HEAD: readonly Entry[] = [
  { label: 'Plugin settings', act: 'settings' },
  { label: 'Permissions', act: 'permissions' },
  { label: 'Reload', act: 'reload' },
  { label: 'Disable', act: 'disable' },
];

const fire = (p: Promise<unknown>): void => { p.catch(() => {}); };
const root = (): HTMLElement => $(document, '.win');

/** Applies `entries` to the `.mi` items of `menu`: act names, hidden ones, the separator, the keyboard highlight. */
function configure(menu: HTMLElement, entries: readonly Entry[], on: HomeItem, removable: boolean): void {
  const consent = on.state === 'needsConsent'; // what the tile offers: Review
  const revoked = on.state === 'revoked'; // it can be neither disabled nor enabled, popped out or muted (enabling is refused); it can still be reset or removed
  const off = on.state === 'disabled' || consent || revoked;
  for (const mi of menu.querySelectorAll<HTMLElement>('.mi')) {
    const e = entries.find(x => x.label === (mi.textContent ?? '').trim());
    if (!e) { mi.hidden = true; continue; }
    mi.dataset.act = e.act === 'disable' && off ? (consent ? 'review' : 'enable') : e.act;
    if (e.act === 'disable' && off) setLabel(mi, consent ? 'Review' : 'Enable');
    mi.hidden = ((e.act === 'popout' || e.act === 'mute') && off) || (e.act === 'disable' && revoked) || (e.act === 'mute' && !on.canNotify) || (e.act === 'uninstall' && !removable); // a plugin that is off has no window to open and no notifications to mute; one without the grant cannot notify; a fixture or bundled plugin cannot be uninstalled
    mi.classList.remove('on');
    if (e.act === 'mute') setLabel(mi, on.muted ? 'Unmute notifications' : 'Mute notifications');
  }
  // A separator stays only between two visible groups.
  for (const ms of menu.querySelectorAll<HTMLElement>('.ms')) {
    let before = false, after = false;
    for (let n = ms.previousElementSibling; n; n = n.previousElementSibling) if (n.classList.contains('mi') && !(n as HTMLElement).hidden) before = true;
    for (let n = ms.nextElementSibling; n; n = n.nextElementSibling) if (n.classList.contains('mi') && !(n as HTMLElement).hidden) after = true;
    ms.hidden = !(before && after);
  }
  setLabel($(menu, '.mh'), on.name);
}

/** Moves the highlight (`.on`) to the visible item at `i` (clamped). */
function highlight(items: HTMLElement[], i: number): void {
  const at = Math.max(0, Math.min(items.length - 1, i));
  items.forEach((m, k) => m.classList.toggle('on', k === at));
}

/**
 * Opens `menu` as a popup: through the layer, placed by `place`, focused. `run` gets the act of the chosen item (the menu is already
 * closed). Returns the popup when the menu is up (undefined when a second click found it already opening). `opener` gets the focus back on close.
 */
const opening = new WeakSet<HTMLElement>(); // openers with a menu open or opening: a second click on one opens nothing

export async function present(menu: HTMLElement, opener: HTMLElement | null, place: (menu: HTMLElement) => void, run: (act: string) => void): Promise<Popup | undefined> {
  if (opener) { if (opening.has(opener)) return undefined; opening.add(opener); }
  let closed = false;
  let swallow: ((e: Event) => void) | undefined;
  const items = (): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>('.mi')].filter(m => !m.hidden);
  const popup: Popup = {
    close: () => {
      if (closed) return;
      closed = true;
      if (opener) opening.delete(opener);
      document.removeEventListener('pointerdown', outside, true);
      menu.remove();
      dropPopup(popup);
      releaseLayer();
      if (opener?.isConnected) opener.focus();
    },
  };
  // A press outside closes the topmost menu and the click that follows it reaches nothing (it would open the tile or the button again).
  function outside(e: Event): void {
    if (closed || topPopup() !== popup || menu.contains(e.target as Node)) return;
    popup.close();
    if ((e as PointerEvent).button === 0) {
      const eat = (c: Event): void => { c.stopPropagation(); c.preventDefault(); window.removeEventListener('click', eat, true); swallow = undefined; };
      swallow = eat;
      window.addEventListener('click', eat, true);
      setTimeout(() => { if (swallow === eat) window.removeEventListener('click', eat, true); }, 1_000);
    }
  }
  menu.tabIndex = -1;
  menu.addEventListener('keydown', e => {
    const list = items();
    const at = list.findIndex(m => m.classList.contains('on'));
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight(list, at < 0 ? 0 : (at + 1) % list.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(list, at < 0 ? list.length - 1 : (at - 1 + list.length) % list.length); }
    else if (e.key === 'Tab') { e.preventDefault(); highlight(list, e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at + 1) % Math.max(1, list.length)); } // focus stays in the menu
    else if (e.key === 'Home') { e.preventDefault(); highlight(list, 0); }
    else if (e.key === 'End') { e.preventDefault(); highlight(list, list.length - 1); }
    else if ((e.key === 'Enter' || e.key === ' ') && at >= 0) { e.preventDefault(); const act = list[at].dataset.act; popup.close(); if (act) run(act); }
  });
  for (const mi of menu.querySelectorAll<HTMLElement>('.mi')) {
    mi.addEventListener('click', () => { const act = mi.dataset.act; popup.close(); if (act) run(act); });
    mi.addEventListener('mousemove', () => highlight(items(), items().indexOf(mi)));
  }
  try {
    await withLayer(() => {
    root().append(menu);
    place(menu);
    pushPopup(popup);
    document.addEventListener('pointerdown', outside, true);
    const list = items();
    if (list.length > 0) highlight(list, 0);
    menu.focus();
    });
  } catch (e) {
    if (opener) opening.delete(opener);
    throw e;
  }
  return popup;
}

/**
 * The box a surface will have once it has finished opening, in window coordinates. `mo-pop` scales a menu to 96 % in its first frame, so
 * `getBoundingClientRect()` right after it opens is smaller and shifted; the offset box is not transformed.
 */
export function untransformed(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  const p = el.offsetParent as HTMLElement | null;
  const o = p ? p.getBoundingClientRect() : { left: 0, top: 0 };
  return { left: o.left + (p?.clientLeft ?? 0) + el.offsetLeft, top: o.top + (p?.clientTop ?? 0) + el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
}

/**
 * Keeps the menu inside the window (4 DIP margin) after `place` set its anchor. `place` callbacks write window coordinates into `style.left/top`, but those
 * are relative to the padding box of the offset parent (`.win` has a 2 px top border), so the position is read as window coordinates (the style value when
 * set, else the rendered box), clamped, and written back minus the offset parent's origin.
 */
export function clamp(menu: HTMLElement): void {
  const w = window.innerWidth, h = window.innerHeight, r = untransformed(menu);
  const px = (v: string, d: number): number => { const n = v.endsWith('px') ? parseFloat(v) : NaN; return Number.isFinite(n) ? n : d; };
  const wantL = px(menu.style.left, r.left), wantT = px(menu.style.top, r.top);
  const left = Math.max(4, Math.min(wantL, w - r.width - 4));
  const top = Math.max(4, Math.min(wantT, h - r.height - 4));
  if (Math.abs(left - r.left) < 0.01 && Math.abs(top - r.top) < 0.01) return;
  const p = menu.offsetParent as HTMLElement | null, o = p ? p.getBoundingClientRect() : { left: 0, top: 0 };
  menu.style.right = '';
  menu.style.left = `${left - o.left - (p?.clientLeft ?? 0)}px`;
  menu.style.top = `${top - o.top - (p?.clientTop ?? 0)}px`;
}

/** Anchors the menu under `opener`, its right edge on the opener's. */
function under(opener: HTMLElement): (menu: HTMLElement) => void {
  return menu => {
    // The opener's box without the shift of a rising page (`mo-rise` moves it up to 8 px in its first frames), as the plugin slot is measured: the menu stands where the opener ends up.
    const r = opener.getBoundingClientRect(), s = risen(opener);
    menu.style.left = '';
    menu.style.right = `${Math.max(4, window.innerWidth - (r.right - s.x))}px`;
    menu.style.top = `${r.bottom - s.y + 4}px`;
    menu.style.setProperty('--mo-origin', '100% 0'); // grows from the opener's right edge, under it
    clamp(menu);
  };
}

const act = (it: HomeItem, nav: MenuNav) => (a: string): void => {
  if (a === 'disable') fire(call('plugin.enable', { id: it.id, on: false }));
  else if (a === 'enable') fire(call('plugin.enable', { id: it.id, on: true }));
  else if (a === 'review') fire(call('plugin.review', { id: it.id }));
  else if (a === 'reload') fire(call('plugin.reload', { id: it.id }));
  else if (a === 'popout') fire(call('plugin.popout', { id: it.id }));
  else if (a === 'mute') fire(call('notify.mute', { pluginId: it.id, on: !it.muted }));
  else if (a === 'settings') nav.settings(it.id);
  else if (a === 'permissions') nav.permissions(it.id);
  else if (a === 'uninstall') nav.uninstall(it.id);
};

/** Whether the host would uninstall the plugin (an installed copy); a list that cannot be read offers nothing. */
export const removableOf = async (id: string): Promise<boolean> => {
  try { return (await call('plugins.list', {})).some((r: PluginRow) => r.id === id && r.removable && r.uninstall === undefined); } catch { return false; }
};

/** The tile context menu at (x, y). */
export async function openTileMenu(it: HomeItem, x: number, y: number, opener: HTMLElement, nav: MenuNav): Promise<void> {
  const menu = $(tpl('menu-tile'), '.menu');
  configure(menu, TILE, it, await removableOf(it.id));
  return present(menu, opener, m => {
    m.style.right = ''; m.style.left = `${x}px`; m.style.top = `${y}px`; clamp(m);
    const b = untransformed(m); // the corner at the pointer: the menu grows away from it, so one clamped to the left or above grows from the other side
    m.style.setProperty('--mo-origin', `${b.left < x ? '100%' : '0'} ${b.top < y ? '100%' : '0'}`);
  }, act(it, nav)).then(() => undefined);
}

/** The full view's header menu, under the Menu button. */
export function openHeaderMenu(it: HomeItem, opener: HTMLElement, nav: MenuNav): Promise<void> {
  const menu = $(tpl('menu-head'), '.menu');
  configure(menu, HEAD, it, false); // the board's header menu has no Uninstall entry
  return present(menu, opener, under(opener), act(it, nav)).then(() => undefined);
}

/**
 * The rail's More menu: a `.menu` with one `.mi` per plugin that did not fit, in home order, its icon in its colour. It opens beside
 * the More item; `open` gets the chosen plugin's id. A long list scrolls inside the menu.
 */
let moreMenu: Popup | undefined; // the open More menu, so a refit of the rail can close it
let moreGen = 0; // bumped by every close: a menu that was still opening when it changed is stale and closes as soon as it is up
/** Closes the More menu if it is open or opening (the rail refitted, so its list, size and place are stale). */
export function closeMoreMenu(): void { moreGen++; const p = moreMenu; moreMenu = undefined; p?.close(); }

export async function openMoreMenu(list: HomeItem[], opener: HTMLElement, open: (id: string) => void): Promise<void> {
  if (opening.has(opener)) return; // a second activation while the menu opens: the first call owns it (and the generation stays)
  closeMoreMenu();
  const gen = moreGen;
  const menu = $(tpl('menu-more'), '.menu');
  const proto = $(menu, '.mi');
  menu.replaceChildren($(menu, '.mh'), ...list.map(it => {
    const mi = proto.cloneNode(true) as HTMLElement;
    setColor(mi, it.colorClass);
    setIcon(mi, it.icon);
    setLabel(mi, it.name);
    mi.dataset.act = it.id;
    return mi;
  }));
  menu.setAttribute('aria-label', 'More plugins');
  const popup = await present(menu, opener, m => {
    // A list taller than the window scrolls inside the menu with the host bar; a short one has neither (the board's menu has no gutter).
    const cap = Math.max(120, window.innerHeight - 16);
    if (m.offsetHeight > cap) { m.classList.add('scroll'); m.style.maxHeight = `${cap}px`; }
    const r = opener.getBoundingClientRect();
    m.style.right = '';
    m.style.left = `${r.right + 6}px`;
    m.style.top = `${r.top}px`;
    clamp(m);
    m.style.setProperty('--mo-origin', `0 ${untransformed(m).top < r.top ? '100%' : '0'}`); // beside the More item, growing right from its top edge
  }, open);
  if (!popup) return; // More was activated again while its menu opened: the first call owns it
  if (gen !== moreGen) { popup.close(); return; } // the rail refitted while it opened: its list is stale
  moreMenu = popup;
}

// The badge list's rows: which permission kinds each row shows. A row with no line says "None" (the AI row "Off").
type Row = { label: string; kinds: readonly PermLine['kind'][] };
const ROWS: readonly Row[] = [
  { label: 'Characters', kinds: ['characters'] },
  { label: 'Permissions', kinds: ['esi'] },
  { label: 'Hosts', kinds: ['network'] },
  { label: 'AI', kinds: ['ai'] },
];

function lineBreaks(el: HTMLElement, lines: string[]): void {
  el.replaceChildren();
  lines.forEach((l, i) => { if (i > 0) el.append(document.createElement('br')); el.append(document.createTextNode(l)); });
}

/** Fills the template's rows from the plugin's permission lines. Every string goes in as text. */
function fillPerms(menu: HTMLElement, name: string, lines: PermLine[]): void {
  setLabel($(menu, '.mh'), `What ${name} can see`);
  const used = new Set<PermLine['kind']>();
  for (const row of menu.querySelectorAll<HTMLElement>('.pr')) {
    const label = (row.querySelector('.lbl')?.textContent ?? '').trim();
    const value = row.querySelector<HTMLElement>(':scope > span:not(.lbl)');
    if (!value) continue;
    const def = ROWS.find(r => r.label === label);
    const mine = def ? lines.filter(l => def.kinds.includes(l.kind)) : lines.filter(l => !ROWS.some(r => r.kinds.includes(l.kind)));
    if (def) for (const k of def.kinds) used.add(k);
    if (label === 'Characters') {
      value.replaceChildren();
      if (mine.length === 0) value.append(document.createTextNode('None'));
      for (const l of mine) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = l.title; value.append(t); }
    } else if (label === 'Hosts') {
      lineBreaks(value, mine.flatMap(l => l.mono).length > 0 ? mine.flatMap(l => l.mono) : ['None']);
    } else {
      lineBreaks(value, mine.length > 0 ? mine.map(l => l.title) : [label === 'AI' ? 'Off' : 'None']);
    }
  }
}

/** The permission badge list under `opener` (the full view's `.perm`). */
export async function openPermMenu(it: HomeItem, opener: HTMLElement, manage: (id: string) => void): Promise<void> {
  let lines: PermLine[] = [];
  try { lines = await call('plugin.permissions', { id: it.id }); } catch { lines = []; }
  const menu = $(tpl('menu-perm'), '.menu');
  fillPerms(menu, it.name, lines);
  press($(menu, '.btn'), () => manage(it.id)); // "Manage in Settings": Privacy, at this plugin (the route closes every popup)
  return present(menu, opener, under(opener), () => {}).then(() => undefined);
}
