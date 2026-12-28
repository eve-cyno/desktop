// Which `eveCyno` namespaces a plugin gets. A namespace exists only when the user granted what it needs AND this host
// implements it; `features.X` in host.capabilities() follows the same rule. Pure (no Electron).
import type { Capabilities, Feature, Namespace } from '@eve-cyno/plugin-api';
import type { Granted } from './grants';
import { DATAAPI_ORIGIN } from './ai/dataapi';
import { HOST_API } from './manifest';
import type { ManifestV1 } from './manifest';
import { allowedPacks } from './dataallow';
import { canSendOut } from './windowsview';
import { isEmptySet, optionalOf } from './optional';

const FEATURES: readonly Feature[] = ['characters', 'esi', 'logs', 'storage', 'commands', 'settings', 'status', 'tile', 'services',
  'notifications', 'clipboard', 'windows', 'overlays', 'thumbnails', 'hotkeys', 'theme', 'ai', 'account', 'files', 'gamelog', 'data', 'dataapi', 'chat', 'db', 'fit', 'permissions', 'window', 'images'];

// Implemented so far (the rest of the namespaces come with later API 1.x releases).
export const IMPLEMENTED: ReadonlySet<Namespace> = new Set<Namespace>(['host', 'characters', 'esi', 'logs', 'storage', 'commands', 'settings', 'status', 'tile', 'services', 'notifications', 'clipboard', 'windows', 'overlays', 'thumbnails', 'hotkeys', 'theme', 'files', 'gamelog', 'data', 'ai', 'dataapi', 'chat', 'db', 'fit', 'permissions', 'window', 'images']);

// The log kinds `logs` streams. `chatlogs` is a valid permission (manifest, grant) that `logs` never delivers: it goes through `chat` (API 1.5.0),
// so a plugin granted only that kind gets no `logs` namespace, and `logs.subscribe` refuses a kind that is not both granted and here.
export const IMPLEMENTED_LOG_KINDS: ReadonlySet<string> = new Set(['gamelogs']);

// Needs no consent: every plugin has its own storage (default quota), commands, settings, a status item, a tile, the read-only host theme and (API 1.22.0)
// `window`, the events of its own window (`onClosed`): it tells a plugin nothing beyond its own window. `images` (API 1.34.0): item pictures by type id
// through the host, which alone talks to images.evetech.net and only while the user's global "Item images" switch is on; the plugin learns nothing new.
export const ALWAYS_GRANTED: readonly Feature[] = ['storage', 'commands', 'settings', 'status', 'tile', 'theme', 'window', 'images'];

// What the grant covers, before looking at what the host implements.
export function grantedNamespaces(g: Granted): Namespace[] {
  const out: Namespace[] = ['host', ...ALWAYS_GRANTED];
  if (g.characters !== 'none') out.push('characters');
  if (g.characters !== 'none' && g.esi.length > 0) out.push('esi');
  if (g.characters !== 'none' && g.logs.some(k => IMPLEMENTED_LOG_KINDS.has(k))) out.push('logs');
  // API 1.2.0: game events are input for every character on this computer, so `gamelog` needs no `characters` (and the log kinds do not give it).
  if (g.gameEvents.length > 0) out.push('gamelog');
  if (Object.keys(g.services).length > 0) out.push('services');
  if (g.flags.notifications) out.push('notifications');
  if (g.clipboard.length > 0) out.push('clipboard');
  // API 1.7.0: any of the three window features needs the window list; `windows` asks for the list alone (no pictures, no hotkeys, no overlays).
  if (g.flags.windows || g.flags.windowThumbnails || g.flags.hotkeys || g.flags.overlays) out.push('windows');
  if (g.flags.overlays) out.push('overlays');
  if (g.flags.windowThumbnails) out.push('thumbnails');
  if (g.flags.hotkeys) out.push('hotkeys');
  if (g.flags.ai) out.push('ai');
  if (g.flags.account) out.push('account');
  if (g.flags.files) out.push('files');
  if (g.flags.fit) out.push('fit'); // API 1.14.0: the fitting engine on this computer; no data leaves it
  // API 1.4.0: Product A through the host, for a plugin whose granted network holds its exact origin. That grant also lets the plugin fetch the origin itself through
  // the egress proxy (keyless, outside the broker's per-plugin rate); the broker only guarantees that the user's data key stays host-side.
  if (g.network.includes(DATAAPI_ORIGIN)) out.push('dataapi');
  if (g.databaseMB > 0) out.push('db');
  return out;
}

// `services` exists for a plugin that consumes services (a consented interface in the grant) OR provides them
// (`contributes.services` of its manifest: a provider-only plugin still needs `services.handle`). Pass the manifest to cover the latter.
//
// `data` (API 1.3.0) is not a grant: it needs BOTH an allowlisted manifest id that declares the pack (`allowedPacks`) AND `builtIn` (the plugin
// comes from the built-in source: not sideloaded, not the dev folder, not the installed-plugins root). The allowlist names an id, and an id is
// only a string a manifest claims; `builtIn` is the host's own knowledge of where the plugin was loaded from. `builtIn` defaults to false.
// `firstPartyExempt` stands in for `builtIn` there: the host's verdict that the plugin is the official first-party
// install of an id on firstpartyallow.ts FIRST_PARTY_ALLOWLIST (the registry reads the install record). The allowlist and the declared pack still decide.
//
// `chat` (API 1.5.0) needs `chatlogs` and a plugin that cannot send data out, or a built-in one, or the first-party exempt install (an id on FIRST_PARTY_ALLOWLIST; firstPartyExempt).
// Since 2026-11-20, also the first-party exempt one (`firstPartyExempt`, the same verdict), which may send data out.
// Only the manifest, the grant and those two verdicts decide it, and the host reads the rule again for every batch (hostapi/chatmethods.ts).
// `firstPartyExempt` reaches `chat` and `data` here (and the service attestation, services.ts), never `db`; it defaults to false.
export type NsManifest = Pick<ManifestV1, 'contributes'> & Partial<Pick<ManifestV1, 'id' | 'permissions'>>;
//
// `db` (API 1.12.0) needs the `database` grant AND `builtIn` (the database process is not sandboxed, so only reviewed SQL may reach it; the same flag
// keeps `permissions.database` out of the request of any other plugin, grants.ts `requested`). A built-in test fixture counts as built-in here (main.ts passes the rule). Remove the check to open `db` to every plugin.
//
// `permissions` (API 1.17.0) is no grant either: the manifest lists optional items (`optionalOf`, which leaves out an item the required part holds). It stays while
// every one of them is declined, so the plugin can read what it has and ask again; what it reads and asks is cut to the manifest's own optional items (permissionsmethods.ts).
export function namespacesFor(g: Granted, implemented: ReadonlySet<Namespace>, m?: NsManifest, builtIn = false, firstPartyExempt = false): Namespace[] {
  const out = grantedNamespaces(g).filter(n => n !== 'db' || builtIn);
  if ((m?.contributes?.services?.length ?? 0) > 0 && !out.includes('services')) out.push('services');
  if (m?.permissions !== undefined && !isEmptySet(optionalOf({ permissions: m.permissions }))) out.push('permissions');
  if ((builtIn || firstPartyExempt === true) && m?.id !== undefined && m.permissions !== undefined && allowedPacks({ id: m.id, permissions: m.permissions }).length > 0) out.push('data');
  if (g.logs.includes('chatlogs') && (builtIn || firstPartyExempt === true || !canSendOut(g, (m?.contributes?.services?.length ?? 0) > 0))) out.push('chat');
  return out.filter(n => implemented.has(n));
}

export function capabilities(g: Granted, implemented: ReadonlySet<Namespace>, services: Record<string, string>, m?: NsManifest, builtIn = false, firstPartyExempt = false): Capabilities {
  const ns = new Set(namespacesFor(g, implemented, m, builtIn, firstPartyExempt));
  const features = {} as Record<Feature, boolean>;
  for (const f of FEATURES) features[f] = ns.has(f);
  return { api: HOST_API.version, features, services: { ...services } };
}
