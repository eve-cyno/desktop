// Entry of a toast window (toast.html?id=<notification id>): one notification drawn from the board's `.toast`. The buttons are the host's:
// Open (the plugin's view, or the main window for a notice of EVE-Cyno), Mute <plugin> and Dismiss. The pointer over the toast pauses its timer.
import './theme.js';
import { call, on } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { guardDrops, setColor, setLabel } from './common.js';
import type { NotificationItem } from '../shared/hostui';

guardDrops();
const params = new URLSearchParams(location.search);
const id = params.get('id') ?? '';
const MARGIN = 28; // the board's 20 DIP below the toast, and 8 above it for the glow

// The window is created hidden, where requestAnimationFrame never fires: wait for the fonts and one task, then measure (a forced layout needs no frame).
const settled = async (): Promise<void> => { await document.fonts.ready; await new Promise<void>(r => setTimeout(r, 0)); };

function fill(el: HTMLElement, n: NotificationItem): void {
  const bd = $(el, '.bd');
  const [open, mute, dismiss] = [...bd.querySelectorAll<HTMLElement>('.btn')];
  const head = $(el, '.th3');
  const from = $(bd, '.from');
  const lines = [...bd.querySelectorAll<HTMLElement>(':scope > b, :scope > span:not(.from)')]; // the title and the body, before `from` is swapped
  if (n.source === 'host') {
    el.classList.remove('c-intel');
    for (const t of [...head.childNodes]) if (t.nodeType === Node.TEXT_NODE) t.nodeValue = 'Notice from EVE-Cyno';
    from.replaceWith($(tpl('from-host'), '.tag'));
    mute.hidden = true; // host notices are never muted
  } else {
    setColor(el, n.source.colorClass);
    setLabel(from, n.source.name);
    setLabel(mute, `Mute ${n.source.name}`);
  }
  if (n.sample) open.hidden = true; // the test notification is not in the list: there is nothing to open
  text(lines[0], n.title);
  if (n.body === '') lines[1].hidden = true; else text(lines[1], n.body);
  const settle = (p: Promise<unknown>): void => { void p.catch(() => {}).then(() => call('toast.dismiss', { id }).catch(() => {})); };
  for (const b of [open, mute, dismiss]) { b.tabIndex = 0; b.setAttribute('role', 'button'); }
  open.addEventListener('click', () => settle(call('notify.open', { id })));
  if (n.source !== 'host') { const pid = n.source.pluginId; mute.addEventListener('click', () => settle(call('notify.mute', { pluginId: pid, on: true }))); }
  dismiss.addEventListener('click', () => settle(Promise.resolve()));
  el.addEventListener('mouseenter', () => { void call('toast.hover', { id, on: true }).catch(() => {}); });
  el.addEventListener('mouseleave', () => { void call('toast.hover', { id, on: false }).catch(() => {}); });
}

async function boot(): Promise<void> {
  const n = await call('toast.item', { id });
  const el = $(tpl('toast'), '.toast');
  fill(el, n);
  if (params.get('edge') === 'top') el.dataset.edge = 'top'; // a toast at a top corner comes down from its edge
  document.body.append(el);
  on('toast.leave', d => { if (d.id === id) el.classList.add('mo-leave'); }); // the host closes the window 150 ms later
  await settled();
  await call('toast.size', { id, height: el.getBoundingClientRect().height + MARGIN });
}

void boot().then(() => { document.body.dataset.booted = 'true'; }).catch(() => { void call('toast.dismiss', { id }).catch(() => {}); });
