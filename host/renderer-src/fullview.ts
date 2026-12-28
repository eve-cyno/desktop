// The full plugin view: the header (back, name, version and context, permission count) and the `.pv` frame the plugin's view sits
// on. While the plugin starts the frame holds a host panel; when it crashed, a panel with Restart and a Discord link. The
// slot is reported only while the plugin runs (the main side places the view over it) and is released (null) on every other path.
import { call } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { setColor, setIcon, setLabel } from './common.js';
import { watchSlot } from './slot.js';
import { fillPanel, wake } from './panel.js';
import { openHeaderMenu, openPermMenu } from './menus.js';
import type { MenuNav } from './menus.js';
import type { HomeItem } from '../shared/hostui';

type Body = 'live' | 'loading' | 'crashed';
export const bodyOf = (it: HomeItem): Body => (it.state === 'running' ? 'live' : it.state === 'crashed' ? 'crashed' : 'loading');
const fire = (p: Promise<unknown>): void => { p.catch(() => {}); };

export class FullView {
  private id: string | undefined;
  private body: Body | undefined;
  private stop: (() => void) | undefined;
  private item: HomeItem | undefined; // the plugin as the header last showed it (the menus read it)
  private page: HTMLElement | undefined; // the `div.mo-page` of this view: the header and the frame rise with it

  constructor(private readonly main: HTMLElement, private readonly actions: { home(): void; /** "Manage in Settings" of the badge list: Settings > Privacy at this plugin. */ manage(id: string): void; /** The header menu's entries that go to Settings. */ nav: MenuNav }) {}

  /** The plugin whose view is open. */
  get open(): string | undefined { return this.id; }

  /** Opens the view of `it` (or redraws it when it is already open). */
  show(it: HomeItem): void {
    this.release();
    this.id = it.id;
    this.body = undefined;
    const head = $(tpl('fullview-head'), '.fh');
    setColor(head, it.colorClass);
    $(head, '.btn').addEventListener('click', () => this.actions.home());
    this.item = it;
    const popBtn = $(head, '.ib[title="Open in its own window"]');
    this.press(popBtn, () => { if (this.item) fire(call('plugin.popout', { id: this.item.id })); });
    const menuBtn = $(head, '.ib[title="Menu"]');
    const perm = $(head, '.perm');
    this.press(menuBtn, () => { if (this.item) void openHeaderMenu(this.item, menuBtn, this.actions.nav).catch(() => {}); });
    this.press(perm, () => { if (this.item) void openPermMenu(this.item, perm, id => this.actions.manage(id)).catch(() => {}); });
    const frame = tpl('pv').firstElementChild as HTMLElement;
    // The header and the frame are in one `.mo-page`, as the board draws the plugin page. The plugin's own view is native and is placed at its final box at
    // once (slot.ts reports the box without the page's rise), so only the host's frame moves.
    const page = document.createElement('div');
    page.className = 'mo-page';
    setColor(page, it.colorClass);
    page.append(head, frame);
    this.page = page;
    this.main.replaceChildren(page);
    this.update(it);
  }

  /** Follows a change of the open plugin: header texts always, the frame only when its kind changes. */
  update(it: HomeItem): void {
    if (this.id !== it.id) return;
    this.item = it;
    const page = this.page!;
    const head = $(page, '.fh');
    setIcon($(head, '.pd + svg'), it.icon); // the generic plugin icon for an unknown name
    text($(head, '.pname'), it.name);
    text($(head, '.psub'), it.context ? `v${it.version} · ${it.context}` : `v${it.version}`);
    setLabel($(head, '.perm'), `${it.permCount} ${it.permCount === 1 ? 'permission' : 'permissions'}`);
    // The pop-out button and the menu button are live; the template holds no other.
    const kind = bodyOf(it);
    wake(it);
    if (kind === this.body) { if (kind !== 'live') fillPanel(page, it, kind); return; }
    this.body = kind;
    this.stop?.();
    this.stop = undefined;
    const frame = $(page, ':scope > div:not(.fh)');
    setColor(frame, it.colorClass);
    const pv = $(frame, '.pv');
    setColor(pv, it.colorClass);
    pv.replaceChildren();
    pv.classList.remove('one');
    if (kind === 'live') { this.stop = watchSlot(pv, it.id); return; }
    pv.classList.add('one');
    pv.append($(tpl(kind === 'loading' ? 'panel-loading' : 'panel-crashed'), '.pv-host'));
    fillPanel(page, it, kind);
  }

  /** Makes a header control a keyboard-reachable button. */
  private press(el: HTMLElement, fn: () => void): void {
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.addEventListener('click', fn);
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
  }

  /** Leaves the view: the slot is released, which parks the plugin's view (it stays loaded). */
  close(): void {
    this.release();
    this.id = undefined;
    this.body = undefined;
    this.item = undefined;
    this.page = undefined;
  }

  private release(): void {
    this.stop?.();
    this.stop = undefined;
  }
}
