// The permission reset rules, pure. A plugin that could see names (its windows, hotkeys or overlays gave it character names; game events and chat lines gave it
// other players' names) is kept from sending anything out; when an update or a new provider lets it send data out, what it stored may hold names, so it is cleared. The
// partition clear is the caller's (it needs Electron); here are the decision and the storage filter.
import type { Granted } from './grants';
import type { RevokeKind } from '../shared/hostui';
import { canSendOut } from './windowsview';

/**
 * The grant lets the plugin see names, and it has no way to send data out: window thumbnails, hotkeys or overlays (character names), game
 * events (other players' names) or chat channels (the authors and what they wrote). `revoked`: the parts the user took back. A revoked
 * `gameEvents` or `chatlogs` grant still counts, because the plugin saw names while it held it and what it stored may hold them; the revoke does not
 * clear that, a later way out does. A built-in plugin with a way out reads chat by the `chat` rule and is not sealed, so it is not covered here.
 */
export const couldSeeNames = (g: Granted, provides: boolean, revoked: readonly RevokeKind[] = []): boolean =>
  (g.flags.windows || g.flags.windowThumbnails || g.flags.hotkeys || g.flags.overlays || g.gameEvents.length > 0 || revoked.includes('gameEvents') || g.logs.includes('chatlogs') || revoked.includes('chatlogs')) && !canSendOut(g, provides);

/**
 * True when the previous state could see names and the next one can send data out. No previous state: nothing to clear. `sawNames` carries the first half
 * across updates: a version that drops the kind leaves what the plugin stored where it was, so a later way out must still clear it.
 */
export function needsReset(prev: { g: Granted; provides: boolean; revoked?: readonly RevokeKind[]; sawNames?: boolean } | undefined, next: { g: Granted; provides: boolean }): boolean {
  return prev !== undefined && (prev.sawNames === true || couldSeeNames(prev.g, prev.provides, prev.revoked)) && canSendOut(next.g, next.provides);
}

/**
 * What survives the wipe: `__settings` (only the user writes it) and the `__overlays` pairs whose key the host issued to the plugin as a
 * character key. Every other key goes.
 */
export function filterStorage(data: Record<string, unknown>, issued: ReadonlySet<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (Object.hasOwn(data, '__settings')) out.__settings = data.__settings;
  const ov = data.__overlays;
  if (Array.isArray(ov)) {
    const kept = ov.filter(p => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && issued.has(p[0]));
    if (kept.length > 0) out.__overlays = kept;
  }
  return out;
}

export type WipeDeps = {
  /** The plugin's storage (reads everything, replaces everything). */
  storage: (pluginId: string) => { snapshot(): Record<string, unknown>; replaceAll(data: Record<string, unknown>): void };
  /** The character keys the host issued to the plugin. */
  issued: (pluginId: string) => ReadonlySet<string>;
  /** Clears the plugin's web data (`persist:plugin-<id>`): storage data and cache. */
  clearPartition: (pluginId: string) => Promise<void>;
  /** Drops the texts the host holds for the plugin (tile summary, status items, tile context, its notifications): they may carry a name it saw. */
  clearHostTexts?: (pluginId: string) => void;
  /** Drops the plugin's fit jobs (a job result carries skill-derived data and must not outlive the consent). */
  dropJobs?: (pluginId: string) => void;
  /** A wipe without a prompt tells the user (a host notice). */
  notice: (pluginId: string) => void;
  /** The wipe failed (storage or partition): the user is told; the error still reaches the caller. */
  failed?: (pluginId: string) => void;
  /** The permission reset deletes the plugin's whole database file (close the store, then remove `db/`); a throw is a failed wipe (the old grant stays). */
  database?: (pluginId: string) => Promise<void>;
};

/** `reset`: the permission reset (the database file goes too). `revoke`: a Characters revoke, whose database delete (owned rows or the file, by the checkbox) is the owner-delete layer's own step. */
export type WipeMode = 'reset' | 'revoke';

/**
 * The reset wipe: storage keeps `__settings` and the overlay positions saved under host-issued keys, everything else goes, and the
 * partition is cleared, and the database file goes through the owner-delete layer (`database`). Logs the token only (never the plugin id). A throw means the plugin was not wiped: the caller does not start it.
 */
export async function wipePlugin(d: WipeDeps, pluginId: string, prompted: boolean, mode: WipeMode = 'reset'): Promise<void> {
  try {
    if (mode === 'reset') await d.database?.(pluginId);   // the whole database file first; a failure is a failed wipe and the old grant stays
    const st = d.storage(pluginId);
    st.replaceAll(filterStorage(st.snapshot(), d.issued(pluginId)));
    await d.clearPartition(pluginId);
    d.clearHostTexts?.(pluginId);
    d.dropJobs?.(pluginId);
  } catch (e) {
    console.warn('PLUGIN_RESET_FAILED');
    try { d.failed?.(pluginId); } catch { /* the notice must not hide the error */ }
    throw e;
  }
  console.warn('PLUGIN_RESET');
  if (!prompted) d.notice(pluginId);
}
