// The price basis controls, ported from design/board-m4-prices-2026-11-14.html; test/design-m4-prices.test.ts compares them.
//
//   div.as-prefs[role=group aria-label="Price basis"]
//     div.as-pref   span.as-lab "Basis", button.as-btn.sm[aria-haspopup=menu aria-expanded], and while open
//                   div.as-menu[role=menu aria-label="Basis"] > div.as-menu-h[aria-hidden], button.as-mi.as-mi-2l[role=menuitemradio aria-checked tabindex=-1] + small
//     div.as-pref[hidden when the basis is the ESI average: then only the label is drawn]
//                   span.as-lab "Hub", button.as-btn.sm, and while open div.as-menu "Hub" > button.as-mi[role=menuitemradio] + span.as-misub (the hub's age)
//
// The same view sits in the Worth header and in the Items toolbar; both are painted from one state (pages/price-basis.ts). Keys, as the scope menu: Down,
// Enter and Space open a menu with the focus on the checked item; Up, Down, Home and End move (Up and Down wrap), Enter and Space pick, Esc and Tab close and the focus
// is on the button again (Tab goes on from there), a press outside closes. A pick closes the menu, calls `onChoose`, and the focus stays on the button.
import { el, icon, clear, dismissOnLeave, type DocLike } from './dom.js';
import { rovingIndex } from './keys.js';
import { fmtAge } from '../logic/format.js';
import { HUB_KEYS, PRICE_BASES, type HubKey, type PriceBasis } from '../logic/prices.js';
import { S49 } from '../strings.js';

export interface PrefsState { basis: PriceBasis; hub: HubKey; ages: Readonly<Record<HubKey, number | null>> }
export interface PrefsOpts {
  /** A pick of the Basis menu or the Hub menu: the new pair. */
  onChoose(basis: PriceBasis, hub: HubKey): void;
  /** The clock for the ages of the Hub menu. */
  now(): number;
}
export interface PricePrefs {
  /** `.as-prefs`. */
  root: any;
  /** The two buttons by name (the Hub one is null while the ESI basis hides it). */
  basisButton(): any;
  hubButton(): any | null;
  /** The open menu's name, or null. */
  openMenu(): 'basis' | 'hub' | null;
  close(): void;
  render(s: PrefsState): void;
}

export function createPricePrefs<D extends DocLike>(doc: D, o: PrefsOpts): PricePrefs {
  let state: PrefsState = { basis: 'esi_average', hub: 'jita', ages: { jita: null, amarr: null, dodixie: null, rens: null, hek: null } };
  let open: { which: 'basis' | 'hub'; menu: any; items: any[]; stop: () => void } | null = null;
  const prefBasis = el(doc, 'div', { class: 'as-pref' });
  const prefHub = el(doc, 'div', { class: 'as-pref' });
  const root = el(doc, 'div', { class: 'as-prefs', role: 'group', 'aria-label': S49.group }, [prefBasis, prefHub]);
  let bBtn: any = null, hBtn: any = null;

  function close(focus = true): void {
    if (!open) return;
    const x = open;
    open = null;
    x.stop();
    x.menu.remove();
    (x.which === 'basis' ? bBtn : hBtn)?.setAttribute('aria-expanded', 'false');
    if (focus) (x.which === 'basis' ? bBtn : hBtn)?.focus?.();
  }

  function pick(which: 'basis' | 'hub', i: number): void {
    const next = which === 'basis' ? { basis: PRICE_BASES[i]!, hub: state.hub } : { basis: state.basis, hub: HUB_KEYS[i]! };
    close();
    o.onChoose(next.basis, next.hub);
  }

  function openMenu(which: 'basis' | 'hub'): void {
    close(false);
    const btn = which === 'basis' ? bBtn : hBtn, host = which === 'basis' ? prefBasis : prefHub;
    const checked = which === 'basis' ? PRICE_BASES.indexOf(state.basis) : HUB_KEYS.indexOf(state.hub);
    const label = which === 'basis' ? S49.basis : S49.hub;
    const items: any[] = (which === 'basis' ? PRICE_BASES : HUB_KEYS).map((k, i) => {
      const on = i === checked;
      const age = which === 'hub' ? state.ages[k as HubKey] : null;
      const kids = which === 'basis'
        ? [S49.options[k as PriceBasis].name, el(doc, 'small', {}, [S49.options[k as PriceBasis].hint])]
        : [S49.hubs[k as HubKey], age === null ? null : el(doc, 'span', { class: 'as-misub' }, [S49.hubAge(fmtAge(age, o.now()))])];
      const b = el(doc, 'button', {
        type: 'button', class: which === 'basis' ? 'as-mi as-mi-2l' : 'as-mi', role: 'menuitemradio', 'aria-checked': String(on), tabindex: '-1',
        onclick: () => pick(which, i),
      }, kids);
      b.addEventListener('keydown', (e: any) => onKey(e, i));
      return b;
    });
    const menu = el(doc, 'div', { class: 'as-menu', role: 'menu', 'aria-label': label }, [el(doc, 'div', { class: 'as-menu-h', 'aria-hidden': 'true' }, [label]), ...items]);
    host.appendChild(menu);
    btn.setAttribute('aria-expanded', 'true');
    const stop = dismissOnLeave(doc, menu, [btn], () => open !== null, (focus) => close(focus));
    open = { which, menu, items, stop };
    items[checked]?.focus?.();
  }

  function onKey(e: any, i: number): void {
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); close(); return; }
    if (e.key === 'Tab') return; // dismissOnLeave closes and puts the focus on the button
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault?.(); pick(open.which, i); return; }
    const to = rovingIndex(e.key, i, open.items.length);
    if (to === null) return;
    e.preventDefault?.();
    open.items[to].focus?.();
  }

  function button(which: 'basis' | 'hub', text: string): any {
    const b = el(doc, 'button', {
      type: 'button', class: 'as-btn sm', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => { if (open?.which === which) close(); else openMenu(which); },
      onkeydown: (e: any) => { if (e.key === 'ArrowDown' && open?.which !== which) { e.preventDefault?.(); openMenu(which); } },
    }, [text, icon(doc, 'down')]);
    return b;
  }

  function render(s: PrefsState): void {
    // a repaint takes the buttons out and puts new ones in: the button that had the focus gets it back (a pick: the Hub button appears and the Basis one keeps it)
    const act = (doc as any).activeElement;
    const focused: 'basis' | 'hub' | null = act != null && act === bBtn ? 'basis' : act != null && act === hBtn ? 'hub' : null;
    close(false);
    state = s;
    clear(prefBasis); clear(prefHub);
    bBtn = button('basis', S49.options[s.basis].name);
    prefBasis.appendChild(el(doc, 'span', { class: 'as-lab' }, [S49.basis]));
    prefBasis.appendChild(bBtn);
    prefHub.appendChild(el(doc, 'span', { class: 'as-lab' }, [S49.hub]));
    if (s.basis === 'esi_average') { prefHub.setAttribute('hidden', ''); hBtn = null; } else {
      prefHub.removeAttribute('hidden');
      hBtn = button('hub', S49.hubs[s.hub]);
      prefHub.appendChild(hBtn);
    }
    if (focused === 'basis') bBtn.focus?.(); else if (focused === 'hub') (hBtn ?? bBtn).focus?.();
  }
  render(state);

  return { root, basisButton: () => bBtn, hubButton: () => hBtn, openMenu: () => open?.which ?? null, close: () => close(), render };
}
