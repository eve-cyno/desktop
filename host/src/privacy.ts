// The rows of Settings > Privacy: per plugin, one row for each permission its manifest declares, in a fixed order, with the state of
// the grant. Pure (no Electron, no vault, no registry): the character names, the clipboard state and the plugin's identity are injected. Names
// leave this module only inside the rows built for the main window's page; nothing here logs.
import { idsByOrder } from './characters/order';
import { scopeLabel, shownHost } from './permtext';
import { GAME_EVENT_FAMILIES, declaredKinds, itemsIn } from './grants';
import { fromKeys, intersectSet, optionalKeys, optionalOf } from './optional';
import type { GrantRecord, RevokeKind } from './grants';
import type { ManifestV1 } from './manifest';
import type { PrivacyPlugin, PrivacyRow } from '../shared/hostui';
import type { GameEventFamily } from '@eve-cyno/plugin-api';

export type { PrivacyPlugin, PrivacyRow, RevokeKind };

export type RowKind = RevokeKind | 'clipboard' | 'notifications' | 'localNetwork';
/** The row labels (the page's label column is 84 px wide, and a card with a "Notifications" row widens it (renderer-src/settings-privacy.ts)). */
export const ROW_LABEL: Record<RowKind, string> = {
  characters: 'Characters', esi: 'Permissions', network: 'Hosts', ai: 'AI', gamelogs: 'Game logs', chatlogs: 'Chat logs', gameEvents: 'Game events', clipboard: 'Clipboard', notifications: 'Notifications', background: 'Background',
  services: 'Services', localNetwork: 'Local network',
};
/**
 * The order of the rows: Characters, Permissions, Hosts, Services, AI, Game logs, Chat logs, Game events, Clipboard, Background. Optional items have one row each after the
 * row of their kind; Notifications has no row of its own for a required permission, so only an optional one sits there, after Clipboard;
 * Local network likewise, after Hosts. Services
 * has a row while the grant holds a service with a provider (the providers' names, Revoke) and while it is revoked (by that Revoke, or by a
 * Deny in a bundled plugin's update; Allow asks for it). A service granted with no provider holds nothing (grants.ts holdsKind): no row, like none granted.
 */
const ORDER: readonly RowKind[] = ['characters', 'esi', 'network', 'localNetwork', 'services', 'ai', 'gamelogs', 'chatlogs', 'gameEvents', 'clipboard', 'notifications', 'background'];

const FAMILY_LABEL: Readonly<Record<GameEventFamily, string>> = { combat: 'Combat', ewar: 'EWAR', mining: 'Mining', notice: 'Jumps and docking' };

export type PrivacyInput = {
  id: string; name: string; colorClass: string;
  manifest: Pick<ManifestV1, 'permissions' | 'background' | 'version'> & Partial<Pick<ManifestV1, 'contributes'>>;
  /** Built-in by the host's own rule (a Chat logs row exists for a plugin that can send data out only then, grants.ts `requested`). */
  builtIn?: boolean;
  /** The registry's first-party verdict (the install record, firstpartyallow.ts); it draws that Chat logs row too, and nothing else. */
  firstPartyExempt?: boolean;
  record: GrantRecord | undefined;
  /** The name of a character id the vault knows (undefined: gone). */
  characterName: (id: number) => string | undefined;
  /** The user's order of the characters: a selected grant lists its characters in it. Absent: the grant's own order. */
  characterOrder?: readonly number[];
  /** How many characters are signed in (the "All <n>" of a plugin granted every character). */
  characterCount: number;
  /** The clipboard switch and whether a sign-in round holds the clipboard. */
  clipboard: { enabled: boolean; paused: boolean };
  /** The database files' size and the granted quota in MB: absent for a plugin without a granted database. */
  database?: { usedBytes: number; quotaMB: number };
  /** The name of an installed plugin (a Services row names its providers); undefined, or no resolver: the row shows the provider's id. */
  pluginName?: (id: string) => string | undefined;
};

/** The Privacy page's data for one plugin. */
export function privacyPlugin(i: PrivacyInput): PrivacyPlugin {
  const g = i.record?.granted;
  const revoked = new Set(i.record?.revoked ?? []);
  const declared = new Set<RowKind>(declaredKinds(i.manifest as ManifestV1, i.builtIn === true, i.firstPartyExempt === true));
  if (i.manifest.permissions.clipboard?.includes('read')) declared.add('clipboard');
  // Rule R-K: a kind row is its required items only; the optional ones have their own rows below. `declined` is read cut to the manifest's optional items.
  const optional = optionalOf(i.manifest);
  const declinedKeys = new Set(optionalKeys(intersectSet(i.record?.declined ?? {}, optional)));
  const reqEsi = (g?.esi ?? []).filter(x => !optional.esi?.includes(x)), reqNet = (g?.network ?? []).filter(x => !optional.network?.includes(x));
  // A record from before the background permission has no `background`: it counts as the manifest's own when the version is the same one.
  const bgGranted = i.record !== undefined && !revoked.has('background') && (i.record.background ?? (i.record.version === i.manifest.version && i.manifest.background === true));
  const has: Record<RevokeKind | 'clipboard', boolean> = {
    characters: g !== undefined && g.characters !== 'none', esi: reqEsi.length > 0, network: reqNet.length > 0, ai: g?.flags.ai === true,
    gamelogs: g?.logs.includes('gamelogs') === true, chatlogs: g?.logs.includes('chatlogs') === true, gameEvents: (g?.gameEvents.length ?? 0) > 0, clipboard: (g?.clipboard.length ?? 0) > 0, background: bgGranted,
    services: Object.values(g?.services ?? {}).some(s => s.provider !== null), // an entry with no provider gives nothing (grants.ts holdsKind)
  };
  // The providers of the held services, once each, in the grant's order, by name. A provider that is no longer installed keeps its id, as the permission prompt
  // names it (prompts.ts `providerNames`): no wording for it exists yet, so nothing else is put in its place.
  const providers = (): string[] => [...new Set(Object.values(g?.services ?? {}).flatMap(s => (s.provider === null ? [] : [s.provider])))].map(id => i.pluginName?.(id) ?? id);
  const p = i.manifest.permissions;
  const values = (k: RowKind): string[] => {
    switch (k) {
      case 'characters':
        if (!g || g.characters === 'none') return [];
        return g.characters === 'all' ? [`All ${i.characterCount}`] : idsByOrder(g.selected, i.characterOrder ?? []).flatMap(id => { const n = i.characterName(id); return n === undefined ? [] : [n]; });
      case 'esi': return (has.esi ? reqEsi : p.esi ?? []).map(scopeLabel);
      case 'network': return (has.network ? reqNet : p.network ?? []).map(shownHost);
      case 'chatlogs': return has.chatlogs ? [...(i.record?.chatChannels ?? [])] : [];
      case 'gameEvents': return GAME_EVENT_FAMILIES.filter(f => (has.gameEvents ? g!.gameEvents : p.gameEvents ?? []).includes(f)).map(f => FAMILY_LABEL[f]);
      case 'services': return has.services ? providers() : [];
      default: return [];
    }
  };
  const rows: PrivacyRow[] = [];
  // The rows of the optional items of a kind, in the set's order: the permission's own switch is the control (never revocable, no reset).
  const optionalRows = (kind: RowKind): PrivacyRow[] => {
    const set = kind === 'esi' ? { esi: optional.esi } : kind === 'network' ? { network: optional.network } : kind === 'clipboard' ? { clipboard: optional.clipboard } : kind === 'notifications' ? { notifications: optional.notifications } : kind === 'localNetwork' ? { localNetwork: optional.localNetwork } : {};
    return optionalKeys(set).flatMap((key): PrivacyRow[] => {
      const held = g !== undefined && optionalKeys(itemsIn(g, fromKeys([key]))).length > 0;
      const idle = kind === 'esi' && revoked.has('characters'); // the scope namespaces are absent without a character: a granted scope is not in use, and one that is off cannot be turned on
      const value = key.startsWith('esi:') ? scopeLabel(key.slice('esi:'.length)) : key.startsWith('network:') ? shownHost(key.slice('network:'.length)) : key === 'clipboard:read' ? 'Read the clipboard' : key === 'localNetwork' ? 'Allow access to this computer and your local network' : 'Show notifications';
      const item: PrivacyRow = {
        kind, label: ROW_LABEL[kind], values: [value], state: held ? 'granted' : declinedKeys.has(key) ? 'declined' : 'not_granted', revocable: false, resets: false, optional: { key },
        ...(idle ? { needsCharacters: true as const } : {}),
      };
      // A granted optional clipboard item is followed by the watch switch, on a row of its own (the item row is the permission, this one the watching).
      const watch: PrivacyRow[] = key === 'clipboard:read' && held
        ? [{ kind, label: ROW_LABEL[kind], values: [], state: 'granted', revocable: false, resets: false, watch: !i.clipboard.enabled ? 'off' : i.clipboard.paused ? 'paused' : 'on' }] : [];
      return [item, ...watch];
    });
  };
  for (const kind of ORDER) {
    if (!declared.has(kind)) { rows.push(...optionalRows(kind)); continue; } // a row exists only for what the manifest declares
    const state: PrivacyRow['state'] = kind !== 'clipboard' && kind !== 'notifications' && kind !== 'localNetwork' && revoked.has(kind) ? 'revoked' : has[kind as keyof typeof has] ? 'granted' : 'not_granted';
    if (kind === 'services' && state === 'not_granted') continue; // the design draws a Services row allowed (Revoke) or revoked (Allow) only
    // With Characters revoked the scope and game log namespaces are absent, so a granted row of them is not in use and offers no Revoke. Chat needs no character.
    const idle = state === 'granted' && revoked.has('characters') && (kind === 'esi' || kind === 'gamelogs');
    const row: PrivacyRow = {
      kind, label: ROW_LABEL[kind], values: values(kind), state,
      revocable: kind !== 'clipboard' && state === 'granted' && !idle, resets: kind === 'characters' && state === 'granted',
      ...(idle ? { needsCharacters: true as const } : {}),
    };
    if (kind === 'clipboard' && state === 'granted') row.watch = !i.clipboard.enabled ? 'off' : i.clipboard.paused ? 'paused' : 'on';
    rows.push(row, ...optionalRows(kind));
  }
  const db = i.database;
  const quotaBytes = db ? db.quotaMB * 1024 * 1024 : 0;
  return {
    id: i.id, name: i.name, colorClass: i.colorClass, rows, canEdit: rows.some(r => r.state !== 'granted' && !(r.optional !== undefined && r.state === 'declined')),
    ...(db && db.quotaMB > 0 ? { database: { usedMB: Math.round(db.usedBytes / (1024 * 1024)), quotaMB: db.quotaMB, near: db.usedBytes >= quotaBytes * 0.9 } } : {}),
  };
}
