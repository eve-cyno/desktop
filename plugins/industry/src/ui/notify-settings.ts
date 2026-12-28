// The Notifications settings panel, as the Projects board draws it (notify-settings): the master switch with its five permission states
// and one switch per kind (settings.notifications). The plugin asks the host for the grant only from the switch's click; opening the panel only reads it.
// The host cannot tell "never asked" from "declined" on a read, so both start as Off; a refusal on a click shows Declined. A grant cannot be taken back
// from the plugin, so the switch does nothing while On (the text says where to change it). A kind not set yet counts as on once granted, as `notify()` does.
import type { Settings } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { askNotifications, notificationsStatus } from '../track/notify.js';
import type { NotifyApi } from '../track/notify.js';
import { el } from './dom.js';

export const HOOKS = ['notify-settings', 'notify-toggle', 'notify-permission', 'notify-event'];
export const CLASSES = ['in-panel', 'in-mg', 'in-sw', 'in-evts', 'in-note', 'in-ms'];
export const STATES = ['off', 'requesting', 'on', 'declined', 'unavailable'];

export type PermState = 'off' | 'requesting' | 'on' | 'declined' | 'unavailable';
export interface NotifyDeps {
  api: NotifyApi;
  store: Pick<Store, 'getSettings' | 'setSettings'>;
}
export interface NotifyPanel {
  /** The section; the host places it (the Projects page puts it before the tabs). */
  el: HTMLElement;
  /** Resolves once the permission has been read and drawn. */
  ready: Promise<void>;
}

const TEXT: Record<PermState, string> = {
  off: 'Off: alerts show in this page only. Switch on to ask the host for desktop notifications.',
  requesting: 'Asking for permission… Until the answer comes, alerts show in this page.',
  on: 'On: desktop notifications for the kinds ticked below.',
  declined: "Notifications were declined. Alerts stay in this page. Allow them in the host's plugin permissions.",
  unavailable: 'Not available: this host has no notifications for plugins. Alerts stay in this page.',
};
const EVENTS: ReadonlyArray<readonly [string, keyof NonNullable<Settings['notifications']>, string, string]> = [
  ['job-finished', 'jobFinished', 'Job ready', 'an ESI job of a project is ready to deliver'],
  ['step-unblocked', 'stepUnblocked', 'Step unblocked', 'a blocked step can start'],
  ['stock-short', 'stockShort', 'Stock short', 'a running plan needs more than free stock holds'],
];

export function mountNotify(d: NotifyDeps): NotifyPanel {
  const root = el('section', { cls: 'in-panel in-mg', t: 'notify-settings' });
  root.setAttribute('aria-label', 'Notifications');
  let state: PermState = 'off';
  let failed = false;
  /** Why the last read or ask of the grant was refused by the host; shown under the state. */
  let reason: string | undefined;

  /** The redraw replaces the focused control; the same one gets focus back. */
  function draw(): void {
    const at = document.activeElement as HTMLElement | null;
    const hadFocus = at !== null && root.contains(at) ? [at.getAttribute('data-t'), at.getAttribute('data-id')] as const : null;
    const sw = el('button', { cls: 'in-sw', t: 'notify-toggle' });
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(state === 'on' || state === 'requesting'));
    if (state === 'requesting') sw.setAttribute('aria-busy', 'true');
    if (state === 'unavailable') sw.setAttribute('disabled', '');
    else sw.addEventListener('click', () => { void toggle(); });
    sw.append(document.createElement('i'), el('span', { text: 'Desktop notifications' }));
    const note = el('p', { cls: 'in-note', t: 'notify-permission', text: reason === undefined ? TEXT[state] : `${TEXT[state]} The host did not allow it.` });
    note.setAttribute('data-s', state);
    if (state === 'declined') note.setAttribute('data-k', 'warn');
    note.setAttribute('role', 'status');
    const evts = el('div', { cls: 'in-evts' });
    evts.setAttribute('role', 'group');
    evts.setAttribute('aria-label', 'Events');
    const cur = d.store.getSettings().notifications;
    for (const [id, key, label, sub] of EVENTS) {
      const row = el('label', { t: 'notify-event' });
      row.setAttribute('data-id', id);
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = cur?.[key] !== false;
      if (state !== 'on') box.setAttribute('disabled', '');
      box.addEventListener('change', () => { void setKind(key, box.checked); });
      const text = el('span', { text: `${label} ` });
      text.append(el('span', { cls: 'in-ms', text: sub }));
      row.append(box, text);
      evts.append(row);
    }
    const kids: HTMLElement[] = [el('h3', { text: 'Notifications' }), sw, note, evts];
    if (failed) kids.push(el('p', { cls: 'in-note', text: 'Could not save the switch.' }));
    kids.push(el('p', { cls: 'in-note', text: state === 'on' ? 'Alerts are on. At most 3 at once, then one every 10 s. Switch off above.' : 'Off by default. At most 3 at once, then one every 10 s.' }));
    root.replaceChildren(...kids);
    if (hadFocus !== null) {
      const back = Array.from(root.querySelectorAll('[data-t]')).find((n) => n.getAttribute('data-t') === hadFocus[0] && n.getAttribute('data-id') === hadFocus[1]) as HTMLElement | undefined;
      back?.focus();
    }
  }

  async function toggle(): Promise<void> {
    if (state !== 'off' && state !== 'declined') return;
    state = 'requesting';
    draw();
    reason = undefined;
    const a = await askNotifications(d.api);
    reason = a.reason;
    state = a.state;
    draw();
  }

  async function setKind(key: keyof NonNullable<Settings['notifications']>, on: boolean): Promise<void> {
    const cur = d.store.getSettings();
    failed = false;
    try { await d.store.setSettings({ ...cur, notifications: { ...cur.notifications, [key]: on } }); } catch { failed = true; }
    draw();
  }

  draw();
  const ready = notificationsStatus(d.api).then((s) => { reason = s.reason; state = s.state === 'declined' ? 'off' : s.state; draw(); });
  return { el: root, ready };
}
