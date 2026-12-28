// Entry of a pop-out page (popout.html?id=<plugin id>): the plugin's own window. The title bar shows its dot, name and context with the
// window buttons; below it the slot `.pv` holds the plugin's view while the plugin runs, a host panel while it starts or after it crashed.
// The view is the plugin's existing one: the host moves it here from the main window and back without reloading it.
import './theme.js';
import { on, call } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { initChrome, setTitle } from './chrome.js';
import { initPrompt } from './prompt.js';
import { guardDrops, setColor } from './common.js';
import { watchSlot } from './slot.js';
import { fillPanel, wake } from './panel.js';
import type { PanelKind } from './panel.js';
import type { HomeItem } from '../shared/hostui';

guardDrops();
const win = $(document.body, '.win');
const tb = $(win, '.tb');
const pv = $(win, '.pv');
const id = new URLSearchParams(location.search).get('id') ?? '';

type Body = 'live' | PanelKind;
let body: Body | undefined;
let stop: (() => void) | undefined;

const bodyOf = (it: HomeItem): Body => (it.state === 'running' ? 'live' : it.state === 'crashed' ? 'crashed' : 'loading');

function draw(items: HomeItem[]): void {
  const it = items.find(i => i.id === id);
  if (!it) return; // the host closes the window when its plugin goes away
  setColor(win, it.colorClass);
  setColor(pv, it.colorClass);
  setTitle(win, it.name, it.context ?? '');
  const kind = bodyOf(it);
  wake(it);
  if (kind === body) { if (kind !== 'live') fillPanel(pv, it, kind); return; }
  body = kind;
  stop?.();
  stop = undefined;
  pv.replaceChildren();
  pv.classList.remove('one');
  if (kind === 'live') { stop = watchSlot(pv, it.id); return; }
  pv.classList.add('one');
  pv.append($(tpl(kind === 'loading' ? 'panel-loading' : 'panel-crashed'), '.pv-host'));
  fillPanel(pv, it, kind);
}

function render(items: HomeItem[]): void {
  try { draw(items); } catch (e) { console.error('render failed', String((e as Error)?.stack ?? e).slice(0, 400)); }
}

async function boot(): Promise<void> {
  await initChrome(win);
  initPrompt(win);
  on('home.changed', list => render(list));
  let items: HomeItem[] = [];
  try { items = await call('home.list', {}); } catch { items = []; }
  render(items);
}

void boot().then(() => { document.body.dataset.booted = 'true'; });
