// Notifications: `permissions.optional.notifications`, requested only from the settings toggle's click.
// Without the grant the alerts stay in the page. The host allows 3 at once, then one per 10 s; an answer of `rate_limited` is dropped, never queued.
import type { NotificationsNamespace, PermissionsNamespace } from '@eve-cyno/plugin-api';
import type { Settings } from '../store/schema.js';

export type NotifyKind = 'jobReady' | 'stepUnblocked' | 'stockShort';
export interface NotifyChange { kind: NotifyKind; key: string; label: string }
/** What a Track run shows, by key: jobs ready to deliver, steps blocked, stock short. */
export interface NotifySnapshot { ready: readonly string[]; blocked: readonly string[]; short: readonly string[];
  /** Every job key of the run: a blocked key that is not here left the plan and is not "unblocked". Absent: not checked. */ present?: readonly string[] }

/** The part of the plugin API this module uses, typed from the d.ts (`show` only: `onOpened` is not used here); a namespace is absent when its grant is. */
export interface NotifyApi { notifications?: Pick<NotificationsNamespace, 'show'>; permissions?: PermissionsNamespace }

export interface NotifyResult { sent: number; dropped: number; skipped: number; reason: 'rate_limited' | 'no_grant' | null }

/** The host's burst size; more in one batch would only meet `rate_limited`. */
export const NOTIFY_BURST = 3;
const SWITCH: Record<NotifyKind, keyof NonNullable<Settings['notifications']>> = { jobReady: 'jobFinished', stepUnblocked: 'stepUnblocked', stockShort: 'stockShort' };
const TITLE: Record<NotifyKind, (l: string) => string> = {
  jobReady: (l) => `Ready to deliver: ${l}`,
  stepUnblocked: (l) => `Step unblocked: ${l}`,
  stockShort: (l) => `Stock short: ${l}`,
};
const BODY: Record<NotifyKind, string> = {
  jobReady: 'A job finished and waits for delivery.',
  stepUnblocked: 'A step that was blocked can start.',
  stockShort: 'A project needs more of this than the stock holds.',
};

const oneLine = (s: string, max: number): string => {
  const t = [...s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]+/g, ' ').trim()];
  return t.length <= max ? t.join('') : `${t.slice(0, max - 1).join('')}…`;
};

/** The changes between two snapshots, in the order job, step, stock. No previous snapshot: none (a restart never replays old alerts). */
export function diffChanges(prev: NotifySnapshot | null, next: NotifySnapshot): NotifyChange[] {
  if (prev === null) return [];
  const had = (a: readonly string[]) => new Set(a);
  const out: NotifyChange[] = [];
  const pr = had(prev.ready), ps = had(prev.short), nb = had(next.blocked), np = next.present === undefined ? null : had(next.present);
  for (const k of next.ready) if (!pr.has(k)) out.push({ kind: 'jobReady', key: k, label: k });
  for (const k of prev.blocked) if (!nb.has(k) && (np === null || np.has(k))) out.push({ kind: 'stepUnblocked', key: k, label: k });
  for (const k of next.short) if (!ps.has(k)) out.push({ kind: 'stockShort', key: k, label: k });
  return out;
}

/** Shows one notification per change whose switch is not off (a switch not set yet follows the master toggle: on). Never throws. */
export async function notify(changes: readonly NotifyChange[], settings: Settings['notifications'], api: NotifyApi): Promise<NotifyResult> {
  const wanted = changes.filter((c) => settings?.[SWITCH[c.kind]] !== false);
  const res: NotifyResult = { sent: 0, dropped: 0, skipped: changes.length - wanted.length, reason: null };
  const show = api.notifications?.show;
  if (show === undefined) return { ...res, skipped: changes.length, reason: 'no_grant' };
  for (let i = 0; i < wanted.length; i++) {
    if (res.sent >= NOTIFY_BURST || res.reason === 'rate_limited') { res.dropped += wanted.length - i; break; }
    const c = wanted[i]!;
    try {
      await show.call(api.notifications, { title: oneLine(TITLE[c.kind](c.label), 60), body: oneLine(BODY[c.kind], 200), severity: c.kind === 'stockShort' ? 'attention' : 'normal' });
      res.sent++;
    } catch (e) {
      res.dropped++;
      if ((e as { code?: unknown } | null)?.code === 'rate_limited') res.reason = 'rate_limited';
    }
  }
  return res;
}

export type NotificationsState = 'on' | 'declined' | 'unavailable';
/** A state and, when a host call was refused, why (the error's code, else its message, cut to 80 code points). */
export interface NotificationsStatus { state: NotificationsState; reason?: string }

const reasonOf = (e: unknown): string => {
  const o = e as { code?: unknown; message?: unknown } | null;
  const r = typeof o?.code === 'string' ? o.code : typeof o?.message === 'string' ? o.message : 'error';
  return oneLine(r, 80);
};

/**
 * What the toggle shows. Reads only; it never asks. `unavailable` only when the host has no `permissions` namespace; a refused read is
 * `declined` with the reason (the switch stays usable: the click may ask again).
 */
export async function notificationsStatus(api: NotifyApi): Promise<NotificationsStatus> {
  if (api.permissions === undefined) return { state: 'unavailable' };
  try { return { state: (await api.permissions.get()).granted.notifications === true ? 'on' : 'declined' }; } catch (e) { return { state: 'declined', reason: reasonOf(e) }; }
}
export async function notificationsState(api: NotifyApi): Promise<NotificationsState> { return (await notificationsStatus(api)).state; }

/**
 * The toggle's click handler body: the one place that asks. 'granted' with no question when it was granted already; an Allow restarts the
 * page, so the promise may never settle (read the state again after the restart). `unavailable` only without the namespace; a refused
 * call is `declined` with the reason.
 */
export async function askNotifications(api: NotifyApi): Promise<NotificationsStatus> {
  if (api.permissions === undefined) return { state: 'unavailable' };
  try { return { state: (await api.permissions.request({ notifications: true })) === 'granted' ? 'on' : 'declined' }; } catch (e) { return { state: 'declined', reason: reasonOf(e) }; }
}
export async function requestNotifications(api: NotifyApi): Promise<'granted' | 'declined' | 'unavailable'> {
  const r = await askNotifications(api);
  return r.state === 'on' ? 'granted' : r.state;
}
