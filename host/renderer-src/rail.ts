// The rail: one item per enabled plugin, in home order, before the separator; the host items (Home, ...) follow it.
import { $, tpl } from './dom.js';
import { isOn, setColor, setIcon } from './common.js';
import { railFit } from './rail-fit.gen.js';
import { closeMoreMenu } from './menus.js';
import type { HomeItem } from '../shared/hostui';

/** What the item's `.pip` and title say, strongest first: crashed, own window, alert, attention. */
function pipOf(it: HomeItem): 'crashed' | 'pop' | 'alert' | 'attention' | undefined {
  if (it.state === 'crashed') return 'crashed';
  if (it.popped) return 'pop';
  if (it.tile?.severity === 'alert') return 'alert';
  if (it.tile?.severity === 'attention') return 'attention';
  return undefined;
}

/** Gives the template's `.pip` its state class; false when there is no state to show. */
function setPip(pip: HTMLElement, kind: ReturnType<typeof pipOf>): boolean {
  if (kind === 'crashed') pip.className = 'pip crashed';
  else if (kind === 'pop') pip.className = 'pip pop';
  else if (kind === 'alert') pip.className = 'pip alert';
  else if (kind === 'attention') pip.className = 'pip attention';
  else return false;
  return true;
}

const items = new Map<string, { sig: string; el: HTMLElement }>(); // the plugin items on the rail
let lastSlots: number | undefined;
const PIP_RANK = ['crashed', 'pop', 'alert', 'attention'] as const;
let moreEl: HTMLElement | undefined; // the "More" item while some plugins do not fit
let moreKey = ''; // the ids behind it, to tell when the menu is stale
let moreHidden: HomeItem[] = []; // the plugins it stands for, in home order
type RailActions = { open(id: string): void; more?(hidden: HomeItem[], opener: HTMLElement): void };
let last: { rail: HTMLElement; all: HomeItem[]; current: string | null; actions: RailActions; host: 'home' | 'characters' | 'settings' | 'market' } | undefined;

/**
 * How many item places the rail has above the separator: its height, minus the padding and the separator with the host items under it,
 * in steps of one item and one gap (the rail never scrolls). 0 when the rail is not laid out (hidden window): the caller keeps what it had.
 */
function slotsOf(rail: HTMLElement): number | undefined {
  if (rail.clientHeight === 0) return undefined;
  const cs = getComputedStyle(rail);
  const gap = parseFloat(cs.rowGap) || 0;
  const inner = rail.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
  const hosts = [...rail.querySelectorAll<HTMLElement>('.ri.host')].filter(x => !x.hidden);
  const sep = rail.querySelector<HTMLElement>('.rsep');
  // The item height is measured on a probe outside the column: inside it an overfull rail shrinks its items (flex), which would hide the overflow.
  const probe = document.createElement('div');
  probe.className = 'ri';
  probe.setAttribute('data-repo-only', 'true');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  document.body.append(probe);
  const item = probe.offsetHeight || 36;
  probe.remove();
  const sc = sep ? getComputedStyle(sep) : undefined;
  const sepBox = sep ? sep.offsetHeight + (parseFloat(sc!.marginTop) || 0) + (parseFloat(sc!.marginBottom) || 0) : 0;
  const tail = gap + sepBox + gap + hosts.length * item + Math.max(0, hosts.length - 1) * gap; // gap, separator, then the host items
  return Math.floor((inner - tail + gap) / (item + gap));
}

function buildMore(actions: RailActions): HTMLElement {
  const el = $(tpl('rail-more'), '.ri');
  el.dataset.more = 'true';
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.setAttribute('aria-haspopup', 'menu');
  const go = (): void => (last?.actions ?? actions).more?.(moreHidden, el); // the newest actions: an item outlives the render that built it
  el.addEventListener('click', go);
  el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  return el;
}

function buildItem(it: HomeItem, kind: ReturnType<typeof pipOf>, actions: { open(id: string): void }): HTMLElement {
  const el = $(tpl('rail-item'), '.ri');
  setColor(el, it.colorClass);
  setIcon(el, it.icon);
  el.dataset.id = it.id;
  const pip = $(el, '.pip');
  if (!setPip(pip, kind)) pip.remove();
  el.title = kind === 'pop' ? `${it.name} (own window)` : kind ? `${it.name} (${kind})` : it.name;
  el.setAttribute('aria-label', el.title);
  $(el, '.rname').textContent = it.name;
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  const open = (): void => (last?.actions ?? actions).open(it.id);
  el.addEventListener('click', open);
  el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  return el;
}

/**
 * Updates the plugin items of `rail`; `current` is the plugin whose view is open (null: a host page is). `host` says which one: Home or
 * the character overview. An item is rebuilt only when what it shows changed.
 */
export function renderRail(rail: HTMLElement, all: HomeItem[], current: string | null, actions: RailActions, host: 'home' | 'characters' | 'settings' | 'market' = 'home'): void {
  last = { rail, all, current, actions, host };
  const sep = $(rail, '.rsep');
  const enabled = all.filter(isOn);
  // The plugins that do not fit above the separator go to the More item, in home order.
  const slots = slotsOf(rail) ?? lastSlots;
  lastSlots = slots;
  const fit = slots === undefined ? { shown: enabled.length, more: 0 } : railFit(enabled.length, slots);
  const list = enabled.slice(0, fit.shown);
  const rest = enabled.slice(fit.shown);
  const keep = new Set(list.map(i => i.id));
  for (const [id, x] of items) if (!keep.has(id) || !x.el.isConnected) { x.el.remove(); items.delete(id); }
  for (const it of list) {
    const kind = pipOf(it);
    const sig = JSON.stringify([it.name, it.colorClass, it.icon, kind]);
    let x = items.get(it.id);
    if (!x || x.sig !== sig) {
      const el = buildItem(it, kind, actions);
      if (x) x.el.replaceWith(el); else rail.insertBefore(el, sep);
      x = { sig, el };
      items.set(it.id, x);
    }
    x.el.classList.toggle('on', it.id === current);
  }
  // Order the items without touching those already in place.
  let ref: Element | null = rail.firstElementChild;
  for (const it of list) {
    const el = items.get(it.id)!.el;
    if (el === ref) ref = ref.nextElementSibling; else rail.insertBefore(el, ref);
  }
  // An open More menu is stale once the hidden set changes or More goes away: close it (the focus returns to More, which is still here).
  const restKey = rest.map(i => i.id).join('\n');
  if (restKey !== moreKey) closeMoreMenu();
  moreKey = restKey;
  if (rest.length === 0) {
    const hadFocus = !!moreEl?.contains(document.activeElement);
    moreEl?.remove();
    moreEl = undefined;
    if (hadFocus) (rail.querySelector<HTMLElement>('.ri[data-id]') ?? rail.querySelector<HTMLElement>('.ri.host[title="Home"]'))?.focus(); // More is gone: the first plugin item takes the focus, else Home
  }
  else {
    if (!moreEl || !moreEl.isConnected) moreEl = buildMore(actions);
    const el = moreEl;
    moreHidden = rest;
    el.title = `${rest.length} more plugins`;
    el.setAttribute('aria-label', el.title);
    $(el, '.rname').textContent = `${rest.length} more`;
    const kind = PIP_RANK.find(k => rest.some(it => pipOf(it) === k));
    el.querySelector('.pip')?.remove();
    if (kind) { const pip = $(tpl('rail-item'), '.pip'); if (setPip(pip, kind)) el.append(pip); }
    el.classList.toggle('on', rest.some(it => it.id === current));
    if (el.nextElementSibling !== sep) rail.insertBefore(el, sep);
  }
  const onHome = current === null && host === 'home', onChars = current === null && host === 'characters', onSettings = current === null && host === 'settings';
  $(rail, '.ri.host[title="Home"]').classList.toggle('on', onHome);
  $(rail, '.ri.host[title="Characters"]').classList.toggle('on', onChars);
  $(rail, '.ri.host[title="Settings"]').classList.toggle('on', onSettings);
  const onMarket = current === null && host === 'market';
  $(rail, '.ri.host[title="Marketplace"]').classList.toggle('on', onMarket); // hidden until the page shows it while a verified list is held
}

// A window resize changes the rail's height: refit (once per frame).
let queued = false;
window.addEventListener('resize', () => {
  closeMoreMenu(); // its place and size are stale
  if (queued || !last) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; if (last?.rail.isConnected) renderRail(last.rail, last.all, last.current, last.actions, last.host); });
});
