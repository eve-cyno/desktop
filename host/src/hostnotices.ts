// Host notices and host status rows: the mapping from sidecar and vault events to what the user sees. Pure (no Electron).
// The copy is neutral: an ESI outage counts against every plugin, so a pause says nothing about which plugin "caused" it.
import type { StatusRow } from '../shared/hostui';
import type { VaultState } from './vaultservice';
import { HOST_ESI_ID } from './presence';
import { DISCORD_URL } from './hostui/home';

export const PAUSE_MERGE_MS = 60_000;
/** A pause that starts within this long after the earlier ones ended belongs to the same outage: its notice is updated, not repeated. */
export const OUTAGE_GAP_MS = 10 * 60_000;
/** A revoke or an Allow reset whose wipe failed: the plugin was stopped for it and runs again under the grant it had. */
export const wipeFailedNotice = (name: string): { title: string; body: string } => ({
  title: `${name} could not be reset`,
  body: 'Its stored data could not be cleared, so its permissions were not changed. Try again.',
});
/** A delete of the plugin's saved character data did not finish (a file in use, a newer database); it is tried again at the next start. */
export const ownerDeleteOwedNotice = (name: string): { title: string; body: string } => ({
  title: `${name}: some data is not deleted yet`,
  body: `The delete did not finish. EVE-Cyno tries again the next time it starts, and ${name} may stay off until then.`,
});
/** The record of owed plugin-data deletes could not be read and was set aside. */
export const pendingDeletesLostNotice = (): { title: string; body: string } => ({
  title: 'Some pending deletes could not be read',
  body: 'The file that lists deletes still to do was damaged, so it was set aside. EVE-Cyno checks every plugin database again and removes the rows of characters that are gone. A request to delete a whole database file cannot be rebuilt: repeat it if you need it.',
});
/** A revoke the permissions file could not keep: it was refused, and the plugin runs under the grant it had. */
export const revokeNotSavedNotice = (name: string): { title: string; body: string } => ({
  title: `${name}'s permission could not be revoked`,
  body: 'The permissions file could not be saved, so its permissions were not changed. Try again.',
});
/**
 * A private source's name inside a sentence: the user's text in curly quotes, its own quote marks turned into closing ones, so it can neither
 * close the quotes early nor read as the host's words (a source named "the marketplace": names.ts reserves only the exact words). The rule of
 * the renderer's quotedName (renderer-src/marketgate.ts).
 */
const quotedName = (name: string): string => `“${name.replace(/["“]/g, '”')}”`;
/**
 * A plugin an index revoked was disabled at once; nothing of its data was removed. Posted once per id and version. `source`:
 * the private source that revoked it, by its name in quotes ('' when it has none now: "its source"); absent, the marketplace.
 */
export const revokedNotice = (name: string, source?: string): { title: string; body: string } => ({
  title: `${name} was revoked by ${source === undefined ? 'the marketplace' : source === '' ? 'its source' : quotedName(source)} and disabled`,
  body: 'Its data stays on this computer. Remove it, or keep it disabled until a fixed version is published.',
});
/** A plain plugin (or theme package) update was applied by itself: it asks for nothing new. One notice per update. */
export const pluginUpdatedNotice = (name: string, version: string): { title: string; body: string } => ({
  title: `${name} updated to ${version}`,
  body: 'No new permissions.',
});
export const VAULT_NOTICE_AFTER_MS = 60_000;
const MAX_NAMES = 3;
const MAX_NAME = 24;

/** A plugin's database was damaged and set aside (store service): one notice per plugin per app session. The name is shortened like every notice's. */
export const databaseDamagedNotice = (name: string): { title: string; body: string } => ({
  title: `${short(name)}'s database was damaged`,
  body: `EVE-Cyno set the damaged file aside and started an empty one. ${short(name)} starts again from the beginning.`,
});

/**
 * A plugin's storage.json was damaged and set aside (storage.ts quarantine). `kept` is the file name it was kept as, in the plugin's
 * own folder; only the file name is shown, never a path (a path carries the user's home). undefined: the file could not be moved aside.
 */
export const storageDamagedNotice = (name: string, kept: string | undefined): { title: string; body: string } => {
  if (kept === undefined) return { title: `${short(name)}'s saved data was damaged`, body: `It could not be set aside, so ${short(name)} started with empty saved data and will replace it on its next save.` };
  return { title: `${short(name)}'s saved data was damaged and set aside`, body: `The old file is kept as ${kept.replace(/^.*[\\/]/, '')} in its folder. ${short(name)} started with empty saved data.` };
};
/**
 * The host's listener for a quarantined plugin store: posts storageDamagedNotice once per plugin per app session (however often its store is
 * opened again and found damaged). `manifestOf` gives the display name ("A plugin" when the plugin is not registered); `post` is the notification centre's.
 */
export function storageDamagedPoster(
  manifestOf: (id: string) => { readonly name?: string } | undefined,
  post: (src: { kind: 'host' }, n: { title: string; body: string; severity: 'attention' }) => unknown,
): (pluginId: string, kept: string | undefined) => void {
  const seen = new Set<string>();
  return (pluginId, kept) => {
    if (seen.has(pluginId)) return;
    seen.add(pluginId);
    post({ kind: 'host' }, { ...storageDamagedNotice(manifestOf(pluginId)?.name ?? 'A plugin', kept), severity: 'attention' });
  };
}

/** A plugin's own files are missing (most often removed or quarantined by antivirus software). One notice per plugin per session; the name is shortened like every notice's. */
export const pluginFilesMissingNotice = (name: string): { title: string; body: string } => ({
  title: `${short(name)} is missing some of its files`,
  body: 'Some of its files could not be found. Antivirus software may have removed or quarantined them. Restore them from the antivirus quarantine, or reinstall or update the plugin or EVE-Cyno.',
});

export type PausedPlugin = { pluginId: string; until: number };

const pad = (n: number): string => String(n).padStart(2, '0');
const clock = (ms: number): string => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const short = (s: string): string => { const c = Array.from(s); return c.length <= MAX_NAME ? s : c.slice(0, MAX_NAME - 1).join('') + '…'; };

/** "A", "A and B", "A, B and C", "A, B, C and 2 more". */
function nameList(names: string[]): string {
  const shown = names.slice(0, MAX_NAMES).map(short);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length <= 1 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** One notice for the pauses that are still running at `now` (null when none is). `until` is epoch milliseconds. */
export function esiPausedNotice(paused: PausedPlugin[], names: (id: string) => string, now: number): { title: string; body: string } | null {
  const live = paused.filter(p => p.until > now);
  if (live.length === 0) return null;
  const until = Math.max(...live.map(p => p.until));
  const who = nameList([...new Set(live.map(p => (p.pluginId === HOST_ESI_ID ? 'EVE-Cyno' : names(p.pluginId))))]); // the host's own id reads EVE-Cyno, never "A plugin"
  return {
    title: 'ESI requests paused',
    body: `${who} paused until ${clock(until)} after many failed ESI requests. An ESI outage counts against every plugin, so several can pause at once.`,
  };
}

export const GAVE_UP_NOTICE = {
  title: "EVE-Cyno's background service stopped",
  body: 'Characters, ESI, hotkeys and game logs are off until you restart EVE-Cyno.',
} as const;
export const LOCKED_NOTICE = {
  title: "EVE-Cyno's background service is already running",
  body: 'Another EVE-Cyno background service (cynod) still holds your data. Characters, ESI, hotkeys and game logs are off until it ends. Close any other EVE-Cyno window or command, or restart your computer, then start EVE-Cyno again.',
} as const;
/** A data wipe without a prompt (an update that only adds a provided service): the plugin's stored data was cleared. */
export const resetNotice = (name: string): { title: string; body: string } => ({
  title: `${name} was reset`,
  body: 'It could see character names and can now send data out, so its stored data was cleared.',
});
export const VAULT_NOTICE = {
  title: 'Your keychain is locked',
  body: 'Unlock it to use your characters. Thumbnails, hotkeys and logs keep working.',
} as const;

/** The app updater: a verified update is staged and installs at the next quit. Posted once per version. */
export const UPDATE_READY = (version: string): { title: string; body: string } => ({
  title: `EVE-Cyno ${version} is ready`,
  body: 'It installs when you quit EVE-Cyno.',
});
/**
 * A verified newer release this copy cannot install itself (portable, dev, read-only AppImage, no file for this platform): the updater's
 * `manual` state. Posted once per version (updates.json `notified.manual`, shared with UPDATE_AVAILABLE: one of the two per version).
 */
export const UPDATE_MANUAL = (version: string): { title: string; body: string } => ({
  title: `EVE-Cyno ${version} is out`,
  body: `Download it from Discord: ${DISCORD_URL}`,
});
/** A verified newer release that waits because "Update automatically" is off (`available`): Settings > Updates has Download now. */
export const UPDATE_AVAILABLE = (version: string): { title: string; body: string } => ({
  title: `EVE-Cyno ${version} is out`,
  body: 'Download it in Settings > Updates.',
});

/**
 * Follows `esi.paused` events. A pause lasts 60 s: pauses that overlap belong to one outage and share one notice, which is updated in
 * place; a pause that starts after the earlier ones ended is a new notice. `post` returns the id of the notice it made; `update` rewrites it.
 */
export class EsiPauseNotices {
  private active = new Map<string, number>(); // plugin id -> end of its pause
  private noticeId: string | undefined;
  private lastEnd = -Infinity; // the latest end of any pause seen
  constructor(private readonly d: {
    now: () => number;
    names: (id: string) => string;
    post: (n: { title: string; body: string }) => string;
    /** Rewrites the notice; false when it is gone (then a new one is posted). */
    update: (id: string, n: { title: string; body: string }) => boolean;
  }) {}

  /** The number of plugins that are paused now (the `ESI paused · N` row). */
  count(): number { this.prune(); return this.active.size; }

  /** The earliest end among the running pauses (epoch ms), or undefined when none runs: when the row has to be looked at again. */
  nextEnd(): number | undefined { this.prune(); return this.active.size === 0 ? undefined : Math.min(...this.active.values()); }

  paused(p: PausedPlugin): void {
    const now = this.d.now();
    this.prune();
    const sameOutage = this.noticeId !== undefined && (this.active.size > 0 || now - this.lastEnd < OUTAGE_GAP_MS);
    this.active.set(p.pluginId, p.until);
    this.lastEnd = Math.max(this.lastEnd, p.until);
    const n = esiPausedNotice([...this.active].map(([pluginId, until]) => ({ pluginId, until })), this.d.names, now);
    if (!n) return; // already over
    if (sameOutage && this.d.update(this.noticeId!, n)) return;
    this.noticeId = this.d.post(n);
  }

  private prune(): void {
    const now = this.d.now();
    for (const [id, until] of [...this.active]) if (until <= now) this.active.delete(id);
  }
}

/**
 * The vault notice is posted once per session, when `keychain_unavailable` has lasted 60 s without a break. `later` runs `fn` after `ms`
 * and returns a cancel function.
 */
export class VaultNotice {
  private cancel: (() => void) | undefined;
  private posted = false;
  constructor(private readonly d: { later: (fn: () => void, ms: number) => () => void; post: () => void }) {}

  state(s: VaultState): void {
    const locked = !s.available && s.reason === 'keychain_unavailable';
    if (!locked) { this.cancel?.(); this.cancel = undefined; return; }
    if (this.posted || this.cancel) return;
    this.cancel = this.d.later(() => { this.cancel = undefined; if (this.posted) return; this.posted = true; this.d.post(); }, VAULT_NOTICE_AFTER_MS);
  }
}

export const REAUTH_ROW_ID = 'vault.reauth';

/** The host's own ESI reads that fail now (PresenceService.failing): counts and plain reasons, never an id or a name. */
export type EsiFailing = { reads: number; characters: number; reasons: string[] };

/** The `ESI` row: a pause wins; then failing reads (a warn row, counts and reasons in the tooltip); else ok. */
function esiRow(s: { esiPaused: number; esiFailing?: EsiFailing }): Pick<StatusRow, 'id' | 'text' | 'tone' | 'tooltip'> {
  if (s.esiPaused > 0) return { id: 'host:esi', text: `ESI paused · ${s.esiPaused}`, tone: 'warn' };
  const f = s.esiFailing;
  if (f && f.reads > 0) {
    const reads = `${f.reads} ESI ${f.reads === 1 ? 'read' : 'reads'} failing for ${f.characters} ${f.characters === 1 ? 'character' : 'characters'}`;
    return { id: 'host:esi', text: 'ESI: some reads failing', tone: 'warn', tooltip: `${reads}: ${f.reasons.join(', ')}. Retrying.` };
  }
  return { id: 'host:esi', text: 'ESI ok', tone: 'ok' };
}

/**
 * The host's own status rows: ESI, the vault, the re-authorisation queue, the sidecar and the clipboard indicator.
 * `watching` holds display names; `reauth` is the number of characters waiting to sign in again (0 or absent: no row).
 */
export function hostStatus(s: { esiPaused: number; vault: VaultState; sidecarDown: boolean; watching: string[]; reauth?: number; clipboardPaused?: boolean; esiFailing?: EsiFailing }): Pick<StatusRow, 'id' | 'text' | 'tone' | 'narrow' | 'clickable' | 'tooltip'>[] {
  const rows: Pick<StatusRow, 'id' | 'text' | 'tone' | 'narrow' | 'clickable' | 'tooltip'>[] = [];
  rows.push(esiRow(s));
  if (!s.vault.available) {
    if (s.vault.reason === 'keychain_unavailable') rows.push({ id: 'host:vault', text: 'Vault locked', tone: 'warn' });
    else if (s.vault.reason === 'sso_unavailable') rows.push({ id: 'host:vault', text: 'Sign-in down', tone: 'warn' });
  }
  if ((s.reauth ?? 0) > 0) rows.push({ id: REAUTH_ROW_ID, text: `Re-authorise ${s.reauth}`, tone: 'attention', narrow: 'Re-auth', clickable: true });
  if (s.sidecarDown) rows.push({ id: 'host:sidecar', text: 'Service stopped', tone: 'bad' });
  // One watcher is "Clipboard", several "Clipboard · <n>" (the names are in the tooltip), and a sign-in round that holds the clipboard
  // is "Clipboard paused" in tone `warn`. The names go to the tooltip only, never to the text.
  if (s.watching.length > 0) {
    const tooltip = s.watching.join(', ');
    if (s.clipboardPaused === true) rows.push({ id: 'host:clipboard', text: 'Clipboard paused', tone: 'warn', tooltip });
    else rows.push({ id: 'host:clipboard', text: s.watching.length === 1 ? 'Clipboard' : `Clipboard · ${s.watching.length}`, tone: 'ok', tooltip });
  }
  return rows;
}
