// The host panels that stand in for a plugin view that is not live: "Loading <plugin>" while it starts and the crash panel with Restart
// and the Discord link. Shared by the full view (main page) and the pop-out page; both clone `panel-loading` / `panel-crashed`.
import { call } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { press, setLabel } from './common.js';
import type { HomeItem } from '../shared/hostui';

export type PanelKind = 'loading' | 'crashed';

const fire = (p: Promise<unknown>): void => { p.catch(() => {}); };

/** Fills the panel below `root` with the plugin's name and state texts; the crash panel's buttons are wired once. */
export function fillPanel(root: ParentNode, it: HomeItem, kind: PanelKind): void {
  const hp = root.querySelector('.hp');
  if (!hp) return;
  // A plugin that waits for the user's answer is not starting: say so (copy only, divergence.md).
  const consent = kind === 'loading' && it.state === 'needsConsent';
  setLabel($(hp, '.hp-t'), consent ? `${it.name} needs permission` : kind === 'loading' ? `Loading ${it.name}` : `${it.name} stopped`);
  text($(hp, 'p'), consent
    ? 'Review its permission request in the EVE-Cyno main window. The tile keeps its last summary meanwhile.'
    : kind === 'loading'
      ? 'The plugin view is starting. The tile keeps its last summary meanwhile.'
      : 'The plugin view crashed. Other plugins are not affected.');
  if (kind === 'crashed' && !hp.hasAttribute('data-wired')) {
    hp.setAttribute('data-wired', 'true');
    const [restart, report] = [...hp.querySelectorAll<HTMLElement>('.hp-b .btn')];
    restart.addEventListener('click', () => fire(call('plugin.restart', { id: it.id })));
    report.addEventListener('click', () => fire(call('plugin.report', { id: it.id })));
  }
}

const asked = new Set<string>();        // plugins the host was already asked to start for the current suspended/stopped spell
const latest = new Map<string, HomeItem>(); // the newest item of each plugin a window showed as loading

// One listener for the page: when the window is shown, every plugin still waiting is woken from its LATEST state (an item captured earlier
// may be stale: the plugin can have been started by another path meanwhile).
document.addEventListener('visibilitychange', () => { for (const it of [...latest.values()]) wake(it); });

/**
 * A window that shows the loading panel for a suspended or stopped plugin asks the host to start it, once per spell and only while the
 * window is visible (a minimised window does not wake a suspended plugin; showing it does). A failed start comes back as `crashed`.
 */
export function wake(it: HomeItem): void {
  if (it.state !== 'suspended' && it.state !== 'stopped') { asked.delete(it.id); latest.delete(it.id); return; }
  latest.set(it.id, it);
  if (asked.has(it.id) || document.visibilityState !== 'visible') return;
  asked.add(it.id);
  fire(call('plugin.wake', { id: it.id }));
}

/**
 * The host panel for a vault that cannot be served: a locked keychain (Retry), an unreadable list (Retry and "Set it aside and
 * start empty") or a keychain still being probed (no button). Shared by the overview and Settings > Characters.
 */
export function vaultPanel(kind: 'locked' | 'corrupt' | 'probing'): HTMLElement {
  const wrap = tpl('ov-panel').firstElementChild as HTMLElement;
  const hp = $(wrap, '.hp');
  let busy = false; // a Retry or "Set it aside" call is on its way
  const act = (btn: HTMLElement, method: 'vault.retry' | 'vault.setAside'): void => {
    press(btn, () => { if (busy) return; busy = true; void call(method, {}).catch(() => {}).finally(() => { busy = false; }); });
  };
  if (kind === 'probing') {
    $(hp, '.hp-t use').setAttribute('href', '#i-load');
    setLabel($(hp, '.hp-t'), 'Checking your keychain');
    $(hp, 'p').textContent = 'EVE-Cyno is opening your character list. This takes a moment.';
    $(hp, '.hp-b').remove();
  } else if (kind === 'corrupt') {
    const bad = tpl('ov-panel-bad').firstElementChild as HTMLElement;
    $(bad, '.num').remove(); // the new file name carries a time the page does not know
    bad.style.removeProperty('width');
    hp.replaceWith(bad);
    const [retry, aside] = [...bad.querySelectorAll<HTMLElement>('.hp-b .btn')];
    act(retry, 'vault.retry');
    act(aside, 'vault.setAside');
  } else act($(hp, '.hp-b .btn'), 'vault.retry');
  return wrap;
}
