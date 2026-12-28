// The main window's title bar mark pulses only while the host works (desktop motion board): `.busy` on `.tb` while a sign-in round is
// shown, the app update downloads or installs, or a plugin view is starting or restarting. Nothing else runs a loop in the idle window.
// Pop-out and Characters title bars never get `.busy`: they rest.
import { call, on } from './bridge.js';
import { $ } from './dom.js';
import type { HomeItem } from '../shared/hostui';

/** Wires `.busy` on the main window's title bar. Resolves after the first state is read (a failed read counts as not working). */
export async function initBusy(win: HTMLElement): Promise<void> {
  const tb = $(win, '.tb');
  let round = false;
  let update = false;
  const views = new Set<string>(); // plugins whose view is starting or restarting
  const paint = (): void => { tb.classList.toggle('busy', round || update || views.size > 0); };
  // `installing` is the host's word for the last step of an app update; the view type lists only the phases the page draws today.
  const working = (phase: string): boolean => phase === 'downloading' || phase === 'installing';
  on('round.state', d => { round = d.round !== null; paint(); });
  on('updates.app.changed', v => { update = working(v.state.phase); paint(); });
  on('view.state', d => { if (d.state === 'starting' || d.state === 'restarting') views.add(d.pluginId); else views.delete(d.pluginId); paint(); });
  // The list is the truth about which views are starting: a plugin that left it, or that is ready by now, is not working. Rebuilt whole, so a ready event that came
  // before the first list was read cannot leave a plugin in the set.
  const fromList = (list: HomeItem[]): void => { views.clear(); for (const i of list) if (i.state === 'starting') views.add(i.id); };
  on('home.changed', (list: HomeItem[]) => { fromList(list); paint(); });
  const [r, u, l] = await Promise.all([
    call('round.current', {}).catch(() => null),
    call('updates.app', {}).catch(() => null),
    call('home.list', {}).catch(() => [] as HomeItem[]),
  ]);
  round = r !== null;
  update = u !== null && working(u.state.phase);
  fromList(l);
  paint();
}
