// What the main page knows of the Marketplace's state, kept from the host's word alone: `market.view` once at the start, then every
// `market.changed`. The entry points (the top bar button, the rail item, the Add plugin tile, the palette rows, the empty Home button) show only
// while `visible` holds, so nothing shows before the first answer; the Update buttons of the tiles, the Plugins rows and the Marketplace page are
// off whenever the host's install gate is closed (the page never offers what the host refuses; whatever it leaves on, the host still decides).
import { call, on } from './bridge.js';
import type { MarketView, PluginUpdateRow, PluginUpdatesView } from '../shared/hostui';
import { updateKind } from './identity.js';

// The four reasons an Install or an Update is off: the line, its tone and its icon.
export type Off = 'offline' | 'unverified' | 'stale' | 'older';
export const OFF: Record<Off, { tone: 'bad' | 'warn'; icon: string; why: string }> = {
  unverified: { tone: 'bad', icon: 'shieldx', why: 'the plugin list could not be verified' },
  offline: { tone: 'warn', icon: 'wifioff', why: 'the marketplace is not reachable' },
  stale: { tone: 'warn', icon: 'clock', why: 'the plugin list is out of date' },
  older: { tone: 'bad', icon: 'shieldx', why: 'the plugin list is older than one seen before' },
};
export const offLine = (o: Off): string => `Install is off: ${OFF[o].why}`;
/**
 * Why a private source's list is not good enough, as the title of a disabled Install or Update and as the update row's "waits:" words. The source's name is
 * the user's text: it goes inside curly quotes with its own quote marks turned into closing quotes.
 */
/** The official index's name where a page names a source (board copy; the host sends no name for it). */
export const OFFICIAL_NAME = 'EVE-Cyno Marketplace';
export const quotedName = (name: string): string => `\u201c${name.replace(/["\u201c]/g, '\u201d')}\u201d`;
export const srcOffTitle = (o: Off, name: string, verb: 'Installing' | 'Updating'): string => {
  const q = quotedName(name);
  if (o === 'stale') return `Plugin list out of date. ${verb} is off until ${q} is up to date again.`;
  if (o === 'offline') return `Plugin list not reachable. ${verb} is off until ${q} is reachable again.`;
  return `Plugin list not verified. ${verb} is off until ${q} verifies again.`;
};
export const srcWaits = (o: Off, name: string): string => `waits: ${quotedName(name)} is ${o === 'stale' ? 'out of date' : o === 'offline' ? 'not reachable' : 'not verified'}`;
/** The state of the private source `id` in the Marketplace view, and why it holds installs back (null: it does not). */
export const sourceOff = (v: Pick<MarketView, 'sources'> | null, id: string | undefined): Off | null => {
  const s = id === undefined ? undefined : v?.sources?.find(x => x.id === id);
  return s ? offOf(s) : null;
};
export const updLine = (o: Off): string => `Updating is off: ${OFF[o].why}`;

/**
 * Why Install and Update are off, or null (they stay on: the gate is open and the last check ended well, is running, could not save the
 * list, or did not run because update checks are off). The host's gate comes first (a failed verify, a broken or oversized list or a
 * rollback kept across a restart reads as unverified even with checks off; an expired head as expired), then the index state (not
 * reachable is unreachable; verify_failed, bad_index, too_large are unverified, also while the host's gate is open: the page fails closed).
 */
export function offOf(v: Pick<MarketView, 'state' | 'gate'>): Off | null {
  const s = v.state;
  if (v.gate === 'verify_failed' || v.gate === 'bad_index' || v.gate === 'too_large') return 'unverified';
  if (v.gate === 'rollback') return 'older';
  if (s.phase === 'error') {
    switch (s.reason) {
      case 'offline': case 'unavailable': return 'offline';
      case 'rollback': return 'older';
      case 'verify_failed': case 'bad_index': case 'too_large': return 'unverified';
      default: break; // disk, unconfigured
    }
  }
  if (v.gate === 'stale' || s.phase === 'stale') return 'stale';
  if (v.gate !== 'open') return 'unverified'; // `none`: no verified list (the page is hidden; fail closed meanwhile)
  return null;
}

let view: MarketView | null = null;
const listeners = new Set<() => void>();

/** The host's last answer, or null before the first. */
export const marketView = (): MarketView | null => view;
/** The entry points show only while a verified list is held; no answer yet is not visible. */
export const marketVisible = (): boolean => view?.visible === true;
/**
 * Why Update is off: the line ("Updating is off: <reason>", also the title of a disabled button) with its tone and icon (the update row's reason line), or
 * null while Update may be pressed. No answer yet: off (fail closed).
 */
export function updateOffInfo(): { line: string; tone: 'bad' | 'warn'; icon: string } | null {
  if (view === null) return { line: 'Updating is off: the marketplace has not answered yet', tone: 'warn', icon: 'wifioff' };
  const why = offOf(view);
  return why === null ? null : { line: updLine(why), tone: OFF[why].tone, icon: OFF[why].icon };
}
/** The title of a disabled Update ("Updating is off: <reason>"), or null while Update may be pressed. */
export const updateOff = (): string | null => updateOffInfo()?.line ?? null;
// The host's update rows: what only they know. A Home tile and a Plugins row learn from `plugins.list` and `home.list` that an update is on offer; the rows
// say that its copy is already staged ("Update now") and why it waits for the user (looks alike, changed or needs review). Kept from the host's word alone.
let rows = new Map<string, PluginUpdateRow>();
/** The host's update row of a plugin, or undefined (none is on offer, or the host has not answered yet). */
export const updateRow = (id: string): PluginUpdateRow | undefined => rows.get(id);

/** What the page's entry points, Update buttons and update tags follow: redrawing is needed only when this changes. */
const signature = (): string => `${marketVisible()}|${updateOff()}|${[...rows.values()].map(r => `${r.id}:${r.to}:${r.phase === 'staged'}:${updateKind(r)}`).sort().join(',')}`;

/** `fn` runs when the entry points' visibility or the Update buttons' state changed. Returns the unsubscribe function. */
export function onMarketChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function set(v: MarketView): void {
  const before = signature();
  view = v;
  if (signature() === before) return;
  for (const fn of [...listeners]) { try { fn(); } catch { /* a listener must not stop the others */ } }
}

function setRows(u: PluginUpdatesView): void {
  const before = signature();
  rows = new Map(u.rows.map(r => [r.id, r]));
  if (signature() === before) return;
  for (const fn of [...listeners]) { try { fn(); } catch { /* a listener must not stop the others */ } }
}

let started = false;
/**
 * Follows the host's `market.changed` and asks `market.view` once; resolves when that first answer is in (or failed: the entry points then stay
 * hidden and Update stays off until an event comes). An event that arrives before the answer is the newer word and is kept.
 */
export function initMarketGate(): Promise<void> {
  if (started) return Promise.resolve();
  started = true;
  on('market.changed', v => set(v));
  let heard = false; // an event that arrives before the answer is the newer word
  on('market.updates.changed', u => { heard = true; setRows(u); });
  void call('market.updates', {}).then(u => { if (!heard) setRows(u); }, () => {});
  return call('market.view', {}).then(v => { if (view === null) set(v); }, () => {});
}
