// The bell and the notification panel. The bell (`.ib` "Notifications") shows `.n` with the unread count; it opens the board's `.npanel`
// through the host layer, so the panel never sits under a plugin view. Items come from the board's `.ni` markup: a plugin's with its colour
// and name, the host's with the ice "EVE-Cyno" tag. Every string goes in as text. A click on an item opens what it is about.
import { call, on } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { press, setColor, setLabel } from './common.js';
import { dropPopup, pushPopup, releaseLayer, topPopup, withLayer } from './layer.js';
import type { Popup } from './layer.js';
import type { NotificationItem } from '../shared/hostui';

let items: NotificationItem[] = [];
let bell: HTMLElement;
let badge: HTMLElement | undefined;
let panel: HTMLElement | undefined;
let current: Popup | undefined;
let opening = false;
let closedByBellAt = -Infinity;
let toSettings: (page: string) => void = () => {}; // the main page's route to a Settings page

const unread = (): number => items.reduce((c, n) => c + (n.read ? 0 : 1), 0);
const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function drawBell(): void {
  const n = unread();
  if (!badge) { badge = document.createElement('span'); badge.className = 'n'; bell.append(badge); }
  badge.hidden = n === 0;
  text(badge, n > 99 ? '99+' : String(n));
}

function drawPanel(): void {
  if (!panel) return;
  const nh = $(panel, '.nh');
  text(nh.lastElementChild as HTMLElement, `${unread()} unread`);
  const foot = panel.lastElementChild as HTMLElement; // "Mark all read" row
  for (const el of [...panel.children]) if (el.classList.contains('ni') && el !== foot) el.remove();
  const list = items.length === 0 ? [undefined] : items;
  for (const n of list) {
    const el = $(tpl(n === undefined || n.source === 'host' ? 'ni-host' : 'ni-plugin'), '.ni');
    if (n === undefined) {
      // Nothing yet: the host item's title line alone.
      el.querySelector('.top2')?.remove();
      el.querySelector(':scope > span')?.remove();
      text($(el, 'b'), 'No notifications yet');
    } else {
      if (n.source !== 'host') {
        setColor(el, n.source.colorClass);
        setLabel($(el, '.from'), n.source.name);
      }
      el.classList.toggle('un', !n.read);
      text($(el, '.tm'), clock(n.at));
      text($(el, 'b'), n.title);
      const body = el.querySelector<HTMLElement>(':scope > span');
      if (body) { if (n.body === '') body.hidden = true; else text(body, n.body); }
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      const open = (): void => { current?.close(); void call('notify.open', { id: n.id }).catch(() => {}); };
      el.addEventListener('click', open);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    }
    panel.insertBefore(el, foot);
  }
}

async function openPanel(): Promise<void> {
  if (opening || current) return;
  opening = true;
  try {
    const frag = tpl('npanel');
    const p = $(frag, '.npanel');
    // The board's sample items go; the "Mark all read" row stays.
    const foot = p.lastElementChild as HTMLElement;
    for (const el of [...p.children]) if (el.classList.contains('ni') && el !== foot) el.remove();
    const btns = [...foot.querySelectorAll<HTMLElement>('.btn')];
    const markAll = btns[0];
    if (btns[1]) { const mute = btns[1]; press(mute, () => { current?.close(); toSettings('plugins'); }); } // "Mute a plugin in Settings": the Plugins page
    press(markAll, () => { void call('notify.markRead', {}).catch(() => {}); items = items.map(n => ({ ...n, read: true })); drawBell(); drawPanel(); });
    const r = bell.getBoundingClientRect();
    p.style.top = `${Math.round(r.bottom + 6)}px`;
    p.classList.add('scroll'); // many notifications scroll inside the panel
    p.style.maxHeight = `${Math.max(160, Math.round(window.innerHeight - r.bottom - 6 - 12))}px`;
    panel = p;
    p.tabIndex = -1;
    const popup: Popup = {
      floating: true,
      close: () => {
        if (closed) return;
        closed = true;
        document.removeEventListener('pointerdown', outside, true);
        p.remove();
        if (panel === p) panel = undefined;
        dropPopup(popup);
        current = undefined;
        releaseLayer();
        if (bell.isConnected) bell.focus();
      },
    };
    let closed = false;
    function outside(e: Event): void {
      if (closed || topPopup() !== popup || p.contains(e.target as Node)) return;
      if (bell.contains(e.target as Node)) closedByBellAt = performance.now();
      popup.close();
    }
    drawPanel();
    await withLayer(() => {
      $(document, '.win').append(p);
      pushPopup(popup);
      current = popup;
      document.addEventListener('pointerdown', outside, true);
      p.focus();
    });
  } catch (e) {
    panel = undefined;
    throw e;
  } finally {
    opening = false;
  }
}

/** Wires the bell and follows `notify.added` / `notify.changed`. The listeners are up before the list is asked for. */
export async function initNotify(win: HTMLElement, settings: (page: string) => void): Promise<void> {
  toSettings = settings;
  bell = $(win, '.top .ib[title="Notifications"]');
  bell.tabIndex = 0;
  bell.setAttribute('role', 'button');
  const toggle = (): void => {
    if (current) { current.close(); return; }
    if (performance.now() - closedByBellAt < 400) return; // the press that closed the panel is this click: it must not open it again
    void openPanel().catch(() => {});
  };
  bell.addEventListener('click', toggle);
  bell.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  let heard = false;
  on('notify.added', n => {
    heard = true;
    const at = items.findIndex(x => x.id === n.id); // an updated notice keeps its place, as the centre keeps it
    items = at >= 0 ? items.map((x, i) => (i === at ? n : x)) : [n, ...items].slice(0, 50);
    drawBell(); drawPanel();
  });
  on('notify.changed', list => { heard = true; items = list; drawBell(); drawPanel(); });
  try { const list = await call('notify.list', {}); if (!heard) items = list; } catch { /* the bell stays empty */ }
  drawBell();
}
