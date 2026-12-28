// The tab bar on top of the Intel page (board-intel-p2-2026-11-14e): Feed and the other views. Only the selected tab's view is open; the app starts on Feed.
import { button, el } from './dom.js';

export const HOOKS = ['views', 'view-feed', 'view-camps', 'view-route', 'view-roam'];
export const CLASSES = ['in-views', 'in-view'];

export interface Tab { id: 'feed' | 'camps' | 'route' | 'roam'; label: string }

/** The bar. `select` runs when the user picks a tab other than the current one. */
export function mountTabs(tabs: Tab[], select: (id: Tab['id']) => void): { bar: HTMLElement; set(id: Tab['id']): void } {
  const bar = el('div', { cls: 'in-views', t: 'views' });
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', 'Intel views');
  const buttons = new Map<Tab['id'], HTMLButtonElement>();
  let current: Tab['id'] = tabs[0].id;
  const set = (id: Tab['id']): void => {
    current = id;
    for (const [k, b] of buttons) b.setAttribute('aria-selected', k === id ? 'true' : 'false');
  };
  for (const t of tabs) {
    const b = button({ cls: 'in-view', t: `view-${t.id}`, text: t.label });
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => { if (t.id === current) return; set(t.id); select(t.id); });
    buttons.set(t.id, b);
    bar.append(b);
  }
  set(current);
  return { bar, set };
}

/** A tab switch: the new view opens before the others close, so the controller never sees "no view on" in between (that would stop it and drop a request in flight). `feed` opens nothing. */
export function openOnly(views: Record<string, { open(on: boolean): void }>, id: string): void {
  views[id]?.open(true);
  for (const [k, v] of Object.entries(views)) if (k !== id) v.open(false);
}
