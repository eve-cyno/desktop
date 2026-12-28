// Node-only self-test of namespace exposure (no Electron): node dist/selftest-namespaces.js
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { ALWAYS_GRANTED, IMPLEMENTED, capabilities, grantedNamespaces, namespacesFor } from './namespaces';
import type { NsManifest } from './namespaces';
import { emptyGranted } from './grants';
import { installNameGuard } from './nameguard';
import { HOST_API } from './manifest';
import type { Granted } from './grants';
import { Dispatcher } from './hostapi/registry';
import type { MethodDef } from './hostapi/registry';
import { registerCoreMethods } from './hostapi/methods';
import { registerOsMethods } from './hostapi/osmethods';
import { registerFilesMethods } from './hostapi/filesmethods';
import { registerGamelogMethods } from './hostapi/gamelogmethods';
import { registerChatMethods } from './hostapi/chatmethods';
import type { ChannelPicker, ChatHub } from './chat';
import { registerDataMethods } from './hostapi/datamethods';
import type { DataPacks } from './datapacks';
import { allowedPacks } from './dataallow';
import { FIRST_PARTY_ALLOWLIST, isFirstPartyExempt } from './firstpartyallow';
import type { CopyOrigin } from './firstpartyallow';
import { parsePermissions } from './manifest';
import { registerAiMethods } from './hostapi/aimethods';
import { registerFitMethods } from './hostapi/fitmethods';
import type { FitEngineLike } from './fitengine';
import { registerDataApiMethods, registerDatasetMethods } from './hostapi/dataapimethods';
import type { DatasetBroker } from './ai/datasets';
import { registerDbMethods } from './hostapi/dbmethods';
import { registerPermissionsMethods } from './hostapi/permissionsmethods';
import type { PermissionsDeps } from './hostapi/permissionsmethods';
import { registerEsiWrite } from './hostapi/esiwrite';
import { registerImagesMethods, wireTypeIcons } from './hostapi/imagesmethods';
import type { FetchResult } from './fetchbounded';
import type { EsiWriteDeps } from './hostapi/esiwrite';
import type { StoreHost } from './storehost';
import type { DbBackup } from './dbbackup';
import type { GamelogHub } from './gamelog';
import { Contributions } from './contributions';
import type { ServiceBroker } from './services';
import type { OsServices } from './os';
import type { FilesService } from './files';
import type { AiService } from './ai/service';
import type { DataApiBroker } from './ai/dataapi';
import { selftest } from './selfcheck';

const nameLeaks = installNameGuard();
const suite = selftest('namespaces');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const g = (over: Partial<Granted> = {}): Granted => ({ ...emptyGranted(), ...over });

const none = namespacesFor(g(), IMPLEMENTED);
check('N-none', !none.includes('esi') && !none.includes('characters') && !none.includes('logs'), none.join());
check('N-host-and-always-granted', none.join() === 'host,storage,commands,settings,status,tile,theme,window,images', none.join());

const full = namespacesFor(g({ characters: 'all', esi: ['s'], logs: ['gamelogs'] }), IMPLEMENTED);
check('N-granted', ['host', 'characters', 'esi', 'logs'].every(n => full.includes(n as never)), full.join());
check('N-esi-needs-characters', !namespacesFor(g({ esi: ['s'], logs: ['gamelogs'] }), IMPLEMENTED).some(n => n === 'esi' || n === 'logs'));
// One granted scope of any kind opens `esi` (the public market-orders route needs no market scope;
// cynod broker TestGet_PublicMarketOrdersWithOneUnrelatedScope pins the other half).
check('N-esi-one-scope', grantedNamespaces(g({ characters: 'selected', esi: ['esi-skills.read_skills.v1'] })).includes('esi') &&
  !grantedNamespaces(g({ characters: 'selected', esi: [] })).includes('esi') &&
  !grantedNamespaces(g({ characters: 'none', esi: ['esi-skills.read_skills.v1'] })).includes('esi'));
// API 1.2.0: `gameEvents` alone grants `gamelog` (no `characters`); the log kinds and a characters grant do not.
check('N-gamelog-granted', grantedNamespaces(g({ gameEvents: ['mining'] })).includes('gamelog') &&
  !grantedNamespaces(g({ characters: 'all', logs: ['gamelogs'] })).includes('gamelog') && !grantedNamespaces(g()).includes('gamelog'));
check('N-logs-chatlogs-only', !namespacesFor(g({ characters: 'all', logs: ['chatlogs'] }), IMPLEMENTED).includes('logs') &&
  namespacesFor(g({ characters: 'all', logs: ['chatlogs', 'gamelogs'] }), IMPLEMENTED).includes('logs'));
check('N-implemented-exact', [...IMPLEMENTED].sort().join() === 'ai,characters,chat,clipboard,commands,data,dataapi,db,esi,files,fit,gamelog,host,hotkeys,images,logs,notifications,overlays,permissions,services,settings,status,storage,theme,thumbnails,tile,window,windows');

// API 1.17.0 `permissions`: the manifest decides it (any optional item, granted or declined), never the grant; built-in or not does not matter.
{
  const IMG = 'https://images.evetech.net';
  const withOpt = { contributes: {}, permissions: { optional: { network: [IMG] } } };
  const flagOpt = { contributes: {}, permissions: { optional: { notifications: true } } };
  const has = (x: Granted, m?: Parameters<typeof namespacesFor>[2], builtIn = false) => (namespacesFor(x, IMPLEMENTED, m, builtIn) as string[]).includes('permissions');
  check('N-permissions-with-optional: a manifest with optional items has the namespace, whatever is granted of them',
    has(g(), withOpt) && has(g({ network: [IMG] }), withOpt) && has(g(), flagOpt) && has(g(), withOpt, true) && has(g({ characters: 'all' }), { contributes: {}, permissions: { characters: 'all', optional: { esi: ['esi-skills.read_skills.v1'] } } }));
  check('N-permissions-absent-without: no manifest, no optional key, an empty set, or items the required part holds give none',
    !has(g()) && !has(g(), { contributes: {} }) && !has(g(), { contributes: {}, permissions: {} }) && !has(g(), { contributes: {}, permissions: { optional: {} } })
      && !has(g({ network: [IMG] }), { contributes: {}, permissions: { network: [IMG], optional: { network: [IMG] } } }) && !has(g(), { contributes: {}, permissions: { optional: { notifications: false } } })
      && !has(g({ network: [IMG] }), { contributes: {}, permissions: { network: [IMG] } }) && !(namespacesFor(g(), new Set(['host']), withOpt) as string[]).includes('permissions'));
  const f = (m?: Parameters<typeof capabilities>[3]) => (capabilities(g(), IMPLEMENTED, {}, m).features as Record<string, boolean>).permissions;
  check('N-permissions-capabilities: features.permissions follows the namespace', f(withOpt) === true && f(flagOpt) === true && f({ contributes: {} }) === false && f() === false);
}
// API 1.1.0: `files` exists exactly when the grant holds the flag (no other permission brings it, and it brings no other namespace).
{
  const withFiles = g({ flags: { ...emptyGranted().flags, files: true } });
  check('N-files-ns', namespacesFor(withFiles, IMPLEMENTED).includes('files') && !namespacesFor(g(), IMPLEMENTED).includes('files') &&
    capabilities(withFiles, IMPLEMENTED, {}).features.files === true && capabilities(g(), IMPLEMENTED, {}).features.files === false &&
    !namespacesFor(withFiles, IMPLEMENTED).includes('windows') &&
    !namespacesFor(g({ characters: 'all', network: ['https://x.example'], flags: { ...emptyGranted().flags, overlays: true, hotkeys: true, windowThumbnails: true, notifications: true } }), IMPLEMENTED).includes('files'));
}
check('N-notifications', namespacesFor(g({ flags: { ...emptyGranted().flags, notifications: true } }), IMPLEMENTED).includes('notifications') &&
  capabilities(g({ flags: { ...emptyGranted().flags, notifications: true } }), IMPLEMENTED, {}).features.notifications === true &&
  !namespacesFor(g(), IMPLEMENTED).includes('notifications') && capabilities(g(), IMPLEMENTED, {}).features.notifications === false);

// API 1.4.0: `ai` exists exactly when the grant holds the flag, and it brings no other namespace (no network, no characters).
{
  const withAi = g({ flags: { ...emptyGranted().flags, ai: true } });
  check('N-ai-ns', namespacesFor(withAi, IMPLEMENTED).includes('ai') && capabilities(withAi, IMPLEMENTED, {}).features.ai === true &&
    !namespacesFor(g(), IMPLEMENTED).includes('ai') && capabilities(g(), IMPLEMENTED, {}).features.ai === false &&
    namespacesFor(withAi, IMPLEMENTED).join() === 'host,storage,commands,settings,status,tile,theme,window,images,ai' &&
    !namespacesFor(g({ characters: 'all', network: ['https://x.example'], flags: { ...emptyGranted().flags, overlays: true, hotkeys: true, windowThumbnails: true, notifications: true, files: true } }), IMPLEMENTED).includes('ai'),
    namespacesFor(withAi, IMPLEMENTED).join());
}
// API 1.4.0: `dataapi` exists exactly when the granted network holds https://data.eve-cyno.dev (the exact origin), and it brings nothing else.
{
  const withData = g({ network: ['https://data.eve-cyno.dev'] });
  const others = [g(), g({ network: ['https://other.example'] }), g({ network: ['https://data.eve-cyno.dev/'] }), g({ network: ['http://data.eve-cyno.dev'] }), g({ network: ['https://data.eve-cyno.dev:8443'] }), g({ network: ['https://evil.data.eve-cyno.dev'] })];
  check('N-dataapi-ns', namespacesFor(withData, IMPLEMENTED).includes('dataapi') && capabilities(withData, IMPLEMENTED, {}).features.dataapi === true &&
    namespacesFor(withData, IMPLEMENTED).join() === 'host,storage,commands,settings,status,tile,theme,window,images,dataapi' &&
    others.every(o => !namespacesFor(o, IMPLEMENTED).includes('dataapi') && capabilities(o, IMPLEMENTED, {}).features.dataapi === false) &&
    namespacesFor(g({ network: ['https://data.eve-cyno.dev', 'https://other.example'] }), IMPLEMENTED).includes('dataapi') &&
    !namespacesFor(g({ characters: 'all', flags: { ...emptyGranted().flags, ai: true, files: true, overlays: true, hotkeys: true, windowThumbnails: true, notifications: true } }), IMPLEMENTED).includes('dataapi'),
    namespacesFor(withData, IMPLEMENTED).join());
}
// API 1.25.0: `dataapi.dataset` has no gate of its own. The method is in the dataapi namespace, which exists exactly when the granted network holds the data API origin, for a built-in
// and for a non-built-in manifest alike (DS-non-builtin): no built-in-only gate.
{
  const origin = 'https://data.eve-cyno.dev';
  const row = /dataapi: \{ methods: \[([^\]]*)\]/.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'preload-plugin.ts'), 'utf8'))?.[1] ?? '';
  const man = { id: 'dev.example.intel', contributes: {}, permissions: { network: [origin] } };
  const featureOf = (x: Granted, builtIn: boolean) => capabilities(x, IMPLEMENTED, {}, { contributes: {} }, builtIn).features.dataapi;
  check('DS-preload-row: the dataapi row lists dataset', /'dataset'/.test(row), row);
  check('DS-non-builtin: dataapi (and so dataset) for a granted data API origin, built-in or not; never without it',
    [false, true].every(b => namespacesFor(g({ network: [origin] }), IMPLEMENTED, man, b).includes('dataapi') && featureOf(g({ network: [origin] }), b) === true &&
      !namespacesFor(g(), IMPLEMENTED, man, b).includes('dataapi') && !namespacesFor(g({ network: ['https://other.example'] }), IMPLEMENTED, man, b).includes('dataapi') && featureOf(g(), b) === false));
}
// API 1.14.0: `fit` exists exactly when the grant holds the flag; no other permission brings it, and it brings no other namespace.
// (The flag is set through a cast: the `fit` key of `Flags` is what this check waits for.)
{
  const withFit = g({ flags: { ...emptyGranted().flags, fit: true } as Granted['flags'] });
  const features = (x: Granted) => capabilities(x, IMPLEMENTED, {}).features as Record<string, boolean>;
  check('N-fit-ns', namespacesFor(withFit, IMPLEMENTED).includes('fit' as never) && features(withFit).fit === true &&
    !namespacesFor(g(), IMPLEMENTED).includes('fit' as never) && features(g()).fit === false &&
    namespacesFor(withFit, IMPLEMENTED).join() === 'host,storage,commands,settings,status,tile,theme,window,images,fit' &&
    !namespacesFor(g({ characters: 'all', network: ['https://data.eve-cyno.dev'], flags: { ...emptyGranted().flags, ai: true, files: true, overlays: true, hotkeys: true, windowThumbnails: true, notifications: true } }), IMPLEMENTED).includes('fit' as never) &&
    !namespacesFor(withFit, new Set(['host'])).includes('fit' as never), namespacesFor(withFit, IMPLEMENTED).join());
}
// A namespace that is granted but not implemented here gets nothing (and `features.X` stays false).
const unimpl = g({ flags: { ...emptyGranted().flags, account: true } });
check('N-unimplemented', !namespacesFor(unimpl, IMPLEMENTED).includes('account') &&
  grantedNamespaces(unimpl).includes('account') && capabilities(unimpl, IMPLEMENTED, {}).features.account === false);
check('N-overlays', namespacesFor(g({ flags: { ...emptyGranted().flags, overlays: true } }), IMPLEMENTED).includes('overlays') &&
  capabilities(g({ flags: { ...emptyGranted().flags, overlays: true } }), IMPLEMENTED, {}).features.overlays === true &&
  !namespacesFor(g(), IMPLEMENTED).includes('overlays'));
check('N-thumbnails', namespacesFor(g({ flags: { ...emptyGranted().flags, windowThumbnails: true } }), IMPLEMENTED).includes('thumbnails') &&
  capabilities(g({ flags: { ...emptyGranted().flags, windowThumbnails: true } }), IMPLEMENTED, {}).features.thumbnails === true &&
  !namespacesFor(g({ flags: { ...emptyGranted().flags, overlays: true } }), IMPLEMENTED).includes('thumbnails') && !namespacesFor(g(), IMPLEMENTED).includes('thumbnails'));

// `windows` exists when any one of the three window features is granted, and only then.
{
  const flag = (k: 'overlays' | 'hotkeys' | 'windowThumbnails' | 'windows') => g({ flags: { ...emptyGranted().flags, [k]: true } });
  const has = (gr: Granted) => namespacesFor(gr, IMPLEMENTED).includes('windows') && capabilities(gr, IMPLEMENTED, {}).features.windows === true;
  const lacks = (gr: Granted) => !namespacesFor(gr, IMPLEMENTED).includes('windows') && capabilities(gr, IMPLEMENTED, {}).features.windows === false;
  check('N-windows-mapping', has(flag('overlays')) && has(flag('hotkeys')) && has(flag('windowThumbnails')) && has(flag('windows')) && lacks(g()) &&
    lacks(g({ characters: 'all', network: ['https://x.example'], flags: { ...emptyGranted().flags, notifications: true } })) &&
    !namespacesFor(flag('hotkeys'), new Set(['host'])).includes('windows'));
  const only = namespacesFor(flag('windows'), IMPLEMENTED);
  check('N-windows-list-only: the windows flag gives the list and nothing else of the three features', only.includes('windows') && !only.includes('thumbnails') && !only.includes('hotkeys') && !only.includes('overlays'), only.join());
}

// The eight namespaces every plugin is entitled to are granted and, as the host implements them all, exposed (`window`: API 1.22.0; `images`: API 1.34.0).
const alwaysGranted = grantedNamespaces(g());
check('N-always', ['storage', 'commands', 'settings', 'status', 'tile', 'theme', 'window', 'images'].every(n => alwaysGranted.includes(n as never)) &&
  ALWAYS_GRANTED.length === 8 && ALWAYS_GRANTED.every(n => namespacesFor(g(), IMPLEMENTED).includes(n)));
const before = new Set([...IMPLEMENTED].filter(n => n === 'host'));
check('N-always-only-when-implemented', ALWAYS_GRANTED.every(n => !namespacesFor(g(), before).includes(n)));
check('N-capabilities-contributions', (() => { const f = capabilities(g(), IMPLEMENTED, {}).features; return f.commands && f.settings && f.status && f.tile && f.storage && f.theme && !f.services; })());

check('NS-theme-always', ALWAYS_GRANTED.includes('theme') && IMPLEMENTED.has('theme') && capabilities(g(), IMPLEMENTED, {}).features.theme === true);
// API 1.22.0 `window` (the plugin's own window: `onClosed`): every plugin, no permission (it tells a plugin about its own window only), whatever it was granted.
check('NS-window-always: no permission, every plugin, features.window', ALWAYS_GRANTED.includes('window' as never) && IMPLEMENTED.has('window' as never)
  && (namespacesFor(g(), IMPLEMENTED) as string[]).includes('window') && (namespacesFor(g({ characters: 'all', esi: ['esi-skills.read_skills.v1'] }), IMPLEMENTED) as string[]).includes('window')
  && (capabilities(g(), IMPLEMENTED, {}).features as Record<string, boolean>).window === true);
const caps = capabilities(g({ characters: 'all' }), IMPLEMENTED, { 'a.b': '1.0.0' });
check('N-capabilities', caps.features.characters && !caps.features.esi && !caps.features.windows && caps.services['a.b'] === '1.0.0' &&
  Object.keys(caps.features).length === 28 && (caps.api as string) === '1.37.0' && caps.features.images === true && caps.api === HOST_API.version && caps.features.files === false && caps.features.gamelog === false &&
  caps.features.data === false && caps.features.dataapi === false);

const provides = { contributes: { services: [{ id: 'a.b', version: '1.0.0', methods: {} }] } };
check('N-services-consumer', namespacesFor(g({ services: { 'a.b': { range: '^1', provider: 'x.y' } } }), IMPLEMENTED).includes('services'));
check('N-services-provider-only', !namespacesFor(g(), IMPLEMENTED).includes('services') && namespacesFor(g(), IMPLEMENTED, provides).includes('services') &&
  capabilities(g(), IMPLEMENTED, {}, provides).features.services &&
  namespacesFor(g({ services: { 'a.b': { range: '^1', provider: null } } }), IMPLEMENTED, provides).filter(n => n === 'services').length === 1);

// API 1.3.0 `data`: an allowlisted id that declares the pack AND comes from the built-in source (the 4th argument). Neither alone is enough.
{
  const mapManifest = { id: 'dev.evecyno.map', contributes: {}, permissions: { data: ['sde.universe'] } };
  const mapNoData = { id: 'dev.evecyno.map', contributes: {}, permissions: {} };
  const otherWithData = { id: 'dev.example.other', contributes: {}, permissions: { data: ['sde.universe'] } };
  check('N-data-map', namespacesFor(g(), IMPLEMENTED, mapManifest, true).includes('data') && capabilities(g(), IMPLEMENTED, {}, mapManifest, true).features.data === true);
  check('N-data-others', !namespacesFor(g(), IMPLEMENTED, otherWithData, true).includes('data') && capabilities(g(), IMPLEMENTED, {}, otherWithData, true).features.data === false);
  // The allowlist names an id and a manifest only claims one. The same id from a source that is not built-in (sideloaded, the dev
  // folder, the installed root) gets no `data`; so does a call that says nothing about the source (default false).
  check('N-data-not-builtin', !namespacesFor(g(), IMPLEMENTED, mapManifest, false).includes('data') && !namespacesFor(g(), IMPLEMENTED, mapManifest).includes('data') &&
    capabilities(g(), IMPLEMENTED, {}, mapManifest).features.data === false && capabilities(g(), IMPLEMENTED, {}, mapManifest, false).features.data === false);
  check('N-data-needs-declaration', !namespacesFor(g(), IMPLEMENTED, mapNoData, true).includes('data') && !namespacesFor(g(), IMPLEMENTED, undefined, true).includes('data') &&
    !namespacesFor(g(), IMPLEMENTED, { contributes: {} }, true).includes('data'));
  check('N-data-no-grant-needed', namespacesFor(g(), IMPLEMENTED, mapManifest, true).includes('data') && !grantedNamespaces(g()).includes('data' as never));
  check('N-data-unimplemented', !namespacesFor(g(), new Set(['host']), mapManifest, true).includes('data'));
  // A permissions object that came through the market index (indexformat.ts parsePermissions) carries `data` for any id; the grant still follows the id.
  const viaIndex = parsePermissions({ data: ['sde.universe'] });
  check('N-data-market-index', viaIndex.data?.join() === 'sde.universe' && allowedPacks({ id: 'dev.example.other', permissions: viaIndex }).length === 0 &&
    !namespacesFor(g(), IMPLEMENTED, { id: 'dev.example.other', contributes: {}, permissions: viaIndex }, true).includes('data') &&
    namespacesFor(g(), IMPLEMENTED, { id: 'dev.evecyno.map', contributes: {}, permissions: viaIndex }, true).includes('data'));
  check('N-data-allowed-no-key', allowedPacks({ id: 'dev.evecyno.map', permissions: {} }).length === 0);
}

// The first-party exemption (firstpartyallow.ts). One id on a fixed list, installed from the
// official index as first-party, gets `chat` although it can send data out, and that same check is the second half of the `data` condition
// (the id list stays in dataallow.ts). Nothing else: never `db`, never another id, never a copy that is not the official first-party install.
const INTEL = 'dev.evecyno.intel';
{
  const official: CopyOrigin = { source: 'market', official: true, firstParty: true };
  const no = (id: unknown, o: () => CopyOrigin | null | undefined): boolean => isFirstPartyExempt(id, o) === false;
  check('N-first-party-list-exact: the list is dev.evecyno.intel, dev.evecyno.industry and dev.evecyno.thera and nothing else',
    [...FIRST_PARTY_ALLOWLIST].sort().join() === 'dev.evecyno.industry,dev.evecyno.intel,dev.evecyno.thera', [...FIRST_PARTY_ALLOWLIST].join());
  check('N-first-party-rule-yes: the listed id, from the official index, first-party', isFirstPartyExempt(INTEL, () => official));
  check('N-first-party-rule-other-ids: another id with the same origin is never exempt',
    no('dev.evecyno.map', () => official) && no('dev.evecyno.intel2', () => official) && no('dev.evecyno', () => official) && no('Dev.evecyno.intel', () => official) &&
    no('dev.evecyno.industry2', () => official) && no('Dev.evecyno.industry', () => official) && no('dev.evecyno.thera2', () => official) && no('Dev.evecyno.thera', () => official) &&
    no(` ${INTEL}`, () => official) && no(undefined, () => official) && no(null, () => official) && no(42, () => official) && no([INTEL], () => official) && no({ id: INTEL }, () => official));
  check('N-first-party-rule-origin: a private source, an official copy that is not first-party, a manual copy, a bundled one, none, an unreadable one: no',
    no(INTEL, () => ({ ...official, official: false })) && no(INTEL, () => ({ ...official, firstParty: false })) && no(INTEL, () => ({ ...official, source: 'manual' })) &&
    no(INTEL, () => ({ ...official, source: 'bundled' })) && no(INTEL, () => null) && no(INTEL, () => undefined) && no(INTEL, () => { throw new Error('busy'); }) &&
    no(INTEL, () => ({ source: 'market', official: 'yes', firstParty: 1 }) as unknown as CopyOrigin) && no(INTEL, () => 'market' as unknown as CopyOrigin));
  // The second id on the list, under the same origin rule.
  const IND = 'dev.evecyno.industry';
  check('N-first-party-rule-industry: Industry from the official index, first-party, is exempt; every origin refused for Intel is refused for it',
    isFirstPartyExempt(IND, () => official) &&
    no(IND, () => ({ ...official, official: false })) && no(IND, () => ({ ...official, firstParty: false })) && no(IND, () => ({ ...official, source: 'manual' })) &&
    no(IND, () => ({ ...official, source: 'bundled' })) && no(IND, () => null) && no(IND, () => undefined) && no(IND, () => { throw new Error('busy'); }) &&
    no(IND, () => ({ source: 'market', official: 'yes', firstParty: 1 }) as unknown as CopyOrigin) && no(IND, () => 'market' as unknown as CopyOrigin));
  let asked = 0;
  const counted = (): CopyOrigin => { asked++; return official; };
  isFirstPartyExempt('dev.evecyno.map', counted); isFirstPartyExempt(undefined, counted);
  check('N-first-party-origin-lazy: the origin is read only for an id on the list', asked === 0, `${asked}`);

  // N-chat-first-party: an Intel-shaped plugin (chatlogs, a network origin, a consumed service: it can send data out) gets `chat` with the exemption only.
  const im = { id: INTEL, contributes: {}, permissions: { logs: ['chatlogs' as const], data: ['sde.universe'], network: ['https://data.eve-cyno.dev'], services: { 'evecyno.map': '^1' } } };
  const ig = g({ characters: 'selected', logs: ['chatlogs'], network: ['https://data.eve-cyno.dev'], services: { 'evecyno.map': { range: '^1', provider: 'dev.evecyno.map' } } });
  const ns = (x: Granted, m: NsManifest, exempt?: boolean): string[] => namespacesFor(x, IMPLEMENTED, m, false, exempt) as string[];
  check('N-chat-first-party: the exempt plugin gets chat although it can send data out', ns(ig, im, true).includes('chat') &&
    capabilities(ig, IMPLEMENTED, {}, im, false, true).features.chat === true);
  check('N-chat-first-party-default: without the verdict (default and false) HT-M1 holds', !ns(ig, im).includes('chat') && !ns(ig, im, false).includes('chat') &&
    capabilities(ig, IMPLEMENTED, {}, im).features.chat === false && capabilities(ig, IMPLEMENTED, {}, im, false, false).features.chat === false);
  check('N-chat-first-party-needs-chatlogs: the exemption is no grant', !ns(g({ network: ['https://data.eve-cyno.dev'] }), im, true).includes('chat') && !ns(g(), im, true).includes('chat') &&
    !ns(g({ characters: 'all', logs: ['gamelogs'] }), im, true).includes('chat'));
  check('N-chat-first-party-unimplemented', !(namespacesFor(ig, new Set(['host']), im, false, true) as string[]).includes('chat'));

  // N-data-first-party: the verdict stands in for `builtIn` in the data condition; the allowlist and the declared pack still decide.
  check('N-data-first-party: the exempt plugin gets data', ns(g(), im, true).includes('data') && capabilities(g(), IMPLEMENTED, {}, im, false, true).features.data === true);
  check('N-data-first-party-default: without the verdict an installed Intel gets no data', !ns(g(), im).includes('data') && !ns(g(), im, false).includes('data'));
  check('N-data-first-party-needs-declaration', !ns(g(), { ...im, permissions: { logs: ['chatlogs'] } }, true).includes('data') &&
    !(namespacesFor(g(), IMPLEMENTED, undefined, false, true) as string[]).includes('data'));
  check('N-data-first-party-allowlist: a verdict for an id off DATA_ALLOWLIST gets no data',
    !ns(g(), { ...im, id: 'dev.example.other' }, true).includes('data') && !ns(g(), { ...im, id: 'dev.evecyno.intel2' }, true).includes('data'));

  // N-first-party-not-db: `db` stays for built-in plugins only; the exemption never reaches it.
  const gdb = g({ databaseMB: 8 } as Partial<Granted>);
  check('N-first-party-not-db', !ns(gdb, im, true).includes('db') && (capabilities(gdb, IMPLEMENTED, {}, im, false, true).features as Record<string, boolean>).db === false &&
    (namespacesFor(gdb, IMPLEMENTED, im, true) as string[]).includes('db'));
}

// The compiled preload in a `vm` context (a stubbed `electron`, a fake port) with every implemented namespace listed in --evecyno-ns: the
// namespaces it exposes, each with the methods a call of its functions posts to the host (event hooks post nothing).
async function preloadMethods(ns: string[]): Promise<Record<string, string[]>> {
  const posted: string[] = [];
  let onPort: (e: { ports: unknown[] }) => void = () => {};
  let api: Record<string, Record<string, unknown>> = {};
  const port = { onmessage: undefined as unknown, postMessage(m: { method?: unknown }) { if (typeof m.method === 'string') posted.push(m.method); } };
  const electron = {
    ipcRenderer: { on: (ch: string, fn: typeof onPort) => { if (ch === 'eve-cyno:port') onPort = fn; } },
    contextBridge: { exposeInMainWorld: (_n: string, a: typeof api) => { api = a; }, executeInMainWorld: () => {} },
  };
  const code = `(function (require, exports, process, setTimeout, clearTimeout) {${fs.readFileSync(path.join(__dirname, 'preload-plugin.js'), 'utf8')}\n})`;
  (vm.runInNewContext(code) as (...a: unknown[]) => void)((m: string) => { if (m === 'electron') return electron; throw new Error(`unexpected require ${m}`); }, {},
    { argv: ['x', `--evecyno-ns=${ns.join(',')}`] }, () => 0, () => {});
  onPort({ ports: [port] });
  const out: Record<string, string[]> = {};
  for (const [name, obj] of Object.entries(api)) {
    const before = posted.length;
    for (const f of Object.values(obj)) { try { const r = (f as (p?: unknown) => unknown)(); if (r instanceof Object && 'catch' in r) (r as Promise<unknown>).catch(() => {}); } catch { /* services.handle() without arguments */ } }
    for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r));
    out[name] = posted.slice(before).map(m => m.slice(name.length + 1));
  }
  return out;
}

// One plugin page: the compiled preload in a `vm` context with `ns` listed, and a way to deliver a host message to its port.
function preloadPage(ns: string[]): { api: Record<string, Record<string, unknown>>; deliver: (m: object) => void } {
  let onPort: (e: { ports: unknown[] }) => void = () => {};
  let api: Record<string, Record<string, unknown>> = {};
  const port = { onmessage: undefined as undefined | ((m: { data: object }) => void), postMessage() {} };
  const electron = {
    ipcRenderer: { on: (ch: string, fn: typeof onPort) => { if (ch === 'eve-cyno:port') onPort = fn; } },
    contextBridge: { exposeInMainWorld: (_n: string, a: typeof api) => { api = a; }, executeInMainWorld: () => {} },
  };
  const code = `(function (require, exports, process, setTimeout, clearTimeout) {${fs.readFileSync(path.join(__dirname, 'preload-plugin.js'), 'utf8')}\n})`;
  (vm.runInNewContext(code) as (...a: unknown[]) => void)((m: string) => { if (m === 'electron') return electron; throw new Error(`unexpected require ${m}`); }, {},
    { argv: ['x', `--evecyno-ns=${ns.join(',')}`] }, () => 0, () => {});
  onPort({ ports: [port] });
  return { api, deliver: m => port.onmessage?.({ data: m }) };
}

// N-implemented-wired: every namespace in IMPLEMENTED (but `host`, the preload's default) is wired end to end. The preload's own table
// (preload-plugin.ts NAMESPACES) exposes it, and the dispatcher has at least one method of it, through the register functions PluginHost
// calls on its dispatcher (plugins.ts, checked below). A namespace listed as implemented with either side missing fails here.
async function wiring(): Promise<void> {
  const names: string[] = [];
  class Recorder extends Dispatcher { override register<P, R>(def: MethodDef<P, R>): void { names.push(def.name); super.register(def); } }
  const rd = new Recorder();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-ns-'));
  try {
    registerCoreMethods(rd, { testBuild: false, onReport: () => {}, cynodEvents: new EventEmitter(), userData, contributions: new Contributions({ storage: () => { throw new Error('unused'); } }), services: {} as ServiceBroker });
    registerOsMethods(rd, new Proxy({}, { get: () => ({}) }) as unknown as OsServices);
    registerFilesMethods(rd, {} as FilesService);
    registerGamelogMethods(rd, {} as GamelogHub, () => ({ stale: () => false }));
    registerChatMethods(rd, {} as ChatHub, () => [], () => false, {} as ChannelPicker);
    registerDataMethods(rd, {} as DataPacks);
    registerAiMethods(rd, {} as AiService, { consume: () => false });
    registerDataApiMethods(rd, {} as DataApiBroker);
    registerDatasetMethods(rd, {} as DatasetBroker); // dataapi.dataset (API 1.25.0)
    registerFitMethods(rd, {} as FitEngineLike);
    registerDbMethods(rd, {} as StoreHost, {} as DbBackup);
    registerPermissionsMethods(rd, {} as PermissionsDeps);
    registerEsiWrite(rd, {} as EsiWriteDeps); // esi.saveFitting, esi.deleteFitting (API 1.24.0)
    registerImagesMethods(rd, null); // images.typeIcon (API 1.34.0)
  } finally { fs.rmSync(userData, { recursive: true, force: true }); }
  const exposed = await preloadMethods([...IMPLEMENTED]);
  // `window` (API 1.22.0) has one event and no method: its host side is the event the registry sends (N-window-event below), not the dispatcher.
  const EVENTS_ONLY = new Set(['window']);
  const missing = [...IMPLEMENTED].filter(n => n !== 'host' && !EVENTS_ONLY.has(n) && (!(exposed[n]?.length > 0) || !names.some(m => m.startsWith(`${n}.`))));
  check('N-implemented-wired', missing.length === 0 && Object.keys(exposed).length === IMPLEMENTED.size,
    missing.length > 0 ? `not wired: ${missing.join()}` : '');
  // Every method the preload posts for an implemented namespace is one the dispatcher knows (else the plugin sees not_permitted forever).
  const unknown = Object.entries(exposed).flatMap(([n, ms]) => ms.map(m => `${n}.${m}`)).filter(m => !names.includes(m));
  check('N-preload-methods-registered', unknown.length === 0, unknown.join());
  // API 1.25.0: the DatasetBroker's method is on the dispatcher, so the preload's `dataset` reaches a host method (no method of the preload is pending).
  check('N-dataapi-dataset-registered', names.includes('dataapi.dataset') && (exposed.dataapi ?? []).includes('dataset'), names.filter(m => m.startsWith('dataapi.')).join());
  // And the other way for ESI, the namespace with the one write: a dispatcher method the preload does not post is a method no plugin can call.
  const esiHost = names.filter(m => m.startsWith('esi.')).map(m => m.slice(4)).sort(), esiPre = [...(exposed.esi ?? [])].sort();
  check('N-preload-esi-complete', JSON.stringify(esiHost) === JSON.stringify(esiPre), `host ${esiHost.join()} preload ${esiPre.join()}`);
  // The control: a namespace the preload does not know is not exposed (the check above can fail).
  check('N-preload-unknown-absent', !('account' in await preloadMethods(['host', 'account'])));
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'plugins.ts'), 'utf8');
  check('N-plugin-host-registers', ['registerCoreMethods', 'registerOsMethods', 'registerFilesMethods', 'registerGamelogMethods', 'registerDataMethods', 'registerAiMethods', 'registerDataApiMethods', 'registerDatasetMethods', 'registerPermissionsMethods', 'registerEsiWrite', 'registerImagesMethods'].every(f => new RegExp(`\\b${f}\\(this\\.dispatcher\\b`).test(src)));
  // The ESI fitting writes are wired with the real deps: the main-page credits, the per-character scope list, the engine's names, the host's
  // confirmation (an absent one is `unavailable`, never a write) and the page epoch; a page reset answers its open confirmation cancel. The preload posts both.
  const esiw = /registerEsiWrite\(this\.dispatcher, \{[\s\S]*?\n    \}\);/.exec(src)?.[0] ?? '';
  check('N-esiwrite-wired: PluginHost registers the ESI writes with mainCredits, PER_CHARACTER_SCOPES, engineItemNames, the host confirmation and OsServices.begin',
    esiw.includes('mainCredits: () => this.os.mainCredits') && esiw.includes('perCharacter: s => PER_CHARACTER_SCOPES.has(s)') && esiw.includes('itemNames: ids => engineItemNames(opts.fit, ids)')
    && /confirm: req => \{ if \(!esiConfirm\) throw coded\('unavailable'/.test(esiw) && esiw.includes('return esiConfirm.confirm(req);') && esiw.includes('begin: id => this.os.begin(id)')
    && src.includes('if (esiConfirm) this.os.onReset(id => esiConfirm.cancelPlugin(id));'), esiw.slice(0, 120));
  check('N-esiwrite-preload: the preload posts esi.saveFitting and esi.deleteFitting', ['saveFitting', 'deleteFitting'].every(m => (exposed.esi ?? []).includes(m)));
  const mainSrcEsi = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
  check('N-esiwrite-main: main.ts gives the host its EsiConfirms over the prompt queue, feeds PromptUi, cancels on a grant change, and keeps confirmations out of the permission questions',
    /new EsiConfirms\(\{\s*queue: prompts,/.test(mainSrcEsi) && mainSrcEsi.includes('esiConfirm: esiConfirms,') && mainSrcEsi.includes('esi: esiConfirms,') && mainSrcEsi.includes("wc.on('input-event', onInput);")
    && mainSrcEsi.includes('host.grants.onChange(id => esiConfirms.cancelPlugin(id));') && mainSrcEsi.includes('promptOpen: id => questions.has(id)') && mainSrcEsi.includes('consentPending: id => questions.has(id) ||')
    && (mainSrcEsi.match(/prompts: questions/g) ?? []).length === 2 && !/\bprompts\.has\(id\)/.test(mainSrcEsi) && mainSrcEsi.includes('prompts.has(id, isQuestion)'));
  // The built-in source rule (API 1.3.0 `data`): every place that decides a namespace asks PluginHost.isBuiltIn, and that is the caller's rule AND the registry's record.
  check('N-builtin-source-wired', /new Dispatcher\(\{[^}]*builtIn: id => this\.isBuiltIn\(id\)/.test(src) && /registerCoreMethods\(this\.dispatcher, \{[^\n]*builtIn: id => this\.isBuiltIn\(id\)/.test(src) &&
    /namespacesFor\(granted, IMPLEMENTED, m, this\.isBuiltIn\(m\.id\), this\.firstPartyExempt\(m\.id\)\)/.test(src) &&
    /private isBuiltIn\(id: string\): boolean \{ return this\.builtInRule\(id\) === true && this\.registry\.fromBundledRoot\(id\); \}/.test(src));
  // N-first-party-wired: every place that decides a namespace also asks the registry's first-party verdict (the install record), through
  // its own input: the built-in rule never learns of it (isBuiltIn above, main.ts isBuiltInPlugin and aiBuiltIn below), so `db`, setBounds, Claude Code,
  // the gesture credits and Background stay built-in only.
  const mainFp = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
  const lineOf = (s: string, at: string): string => { const i = s.indexOf(at); return i < 0 ? '' : s.slice(i, s.indexOf('\n', i)); };
  check('N-first-party-wired: PluginHost passes the registry verdict to the dispatcher, the capabilities, the chat rule and the page namespaces; main.ts gives the registry the install records',
    /new Dispatcher\(\{[^}]*firstPartyExempt: id => this\.firstPartyExempt\(id\)/.test(src) && /registerCoreMethods\(this\.dispatcher, \{[^\n]*firstPartyExempt: id => this\.firstPartyExempt\(id\)/.test(src) &&
    /private firstPartyExempt\(id: string\): boolean \{ return this\.registry\.firstPartyExempt\(id\); \}/.test(src) && /new PluginRegistry\(\{\s*\n[^\n]*sourceOf: opts\.sourceOfPlugin, originOf: opts\.originOfPlugin,/.test(src) &&
    mainFp.includes('originOfPlugin: installedRules.originOf,') && mainFp.includes('requested(m, isBuiltInPlugin(id), host.registry.firstPartyExempt(id))') &&
    mainFp.includes('firstPartyExempt: id => host.registry.firstPartyExempt(id),') &&
    lineOf(mainFp, 'const isBuiltInPlugin = ') !== '' && !/firstParty/i.test(lineOf(mainFp, 'const isBuiltInPlugin = ')) &&
    lineOf(mainFp, 'const aiBuiltIn = ') !== '' && !/firstParty/i.test(lineOf(mainFp, 'const aiBuiltIn = ')) && !/firstParty/i.test(lineOf(src, 'private isBuiltIn(id: string)')) &&
    !/firstParty/i.test(lineOf(src, 'registerOsMethods(this.dispatcher, this.os,')));
  // The gamelog wiring in PluginHost: the idle hold, the stop path, the stale-page check, and the page-change points.
  const stopBody = src.slice(src.indexOf('this.core.forget(id);'), src.indexOf('this.core.forget(id);') + 200);
  check('N-gamelog-wired-in-host', /this\.gamelog\.holds\(id\)/.test(src.slice(src.indexOf('isHeld(id: string'), src.indexOf('isHeld(id: string') + 300)) &&
    /this\.gamelog\.forget\(id\)/.test(stopBody) && /registerGamelogMethods\(this\.dispatcher, this\.gamelog, \(id, pageId\) => this\.os\.begin\(id, pageId\)\)/.test(src) &&
    (src.match(/this\.gamelog\.forgetPage\(/g) ?? []).length === (src.match(/this\.core\.forgetPage\(/g) ?? []).length);
  // The chat wiring: the idle hold, the stop path, every page-change point, and the event names on both sides.
  check('N-chat-wired-in-host', /this\.chat\.holds\(id\)/.test(src.slice(src.indexOf('isHeld(id: string'), src.indexOf('isHeld(id: string') + 300)) &&
    /this\.chat\.forget\(id\)/.test(stopBody) && /registerChatMethods\(this\.dispatcher, this\.chat, chatPicks, id => this\.isBuiltIn\(id\), this\.picker, id => this\.firstPartyExempt\(id\)\)/.test(src) && /this\.picker\.busy\(id\)/.test(src) &&
    (src.match(/this\.chat\.forgetPage\(/g) ?? []).length === (src.match(/this\.core\.forgetPage\(/g) ?? []).length);
  // The preload's event hook is the event the hub emits (a rename on one side alone would silence the stream).
  const hub = fs.readFileSync(path.join(__dirname, '..', 'src', 'gamelog.ts'), 'utf8');
  const pre = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload-plugin.ts'), 'utf8');
  check('N-gamelog-event-name', /gamelog: \{[^}]*onEvents: 'gamelog\.events'/.test(pre) && hub.includes("'gamelog.events'"));
  // `ai`: the stop path and both main-page departures (a reload, a crash) abort the plugin's streams; the event name is one on both sides.
  const aiSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'hostapi', 'aimethods.ts'), 'utf8');
  const stopAt = src.indexOf('this.dispatcher.forget(id);');
  check('N-ai-wired-in-host', /this\.ai\?\.abortAll\(id\)/.test(src.slice(stopAt - 120, stopAt + 60)) && /registerAiMethods\(this\.dispatcher, /.test(src) &&
    (src.match(/this\.ai\?\.abortAll\(m\.id\)/g) ?? []).length === 2, `${(src.match(/this\.ai\?\.abortAll\(/g) ?? []).length} abortAll calls`);
  // Guard 6 wiring: the AI methods get the plugin's gesture credits (the store os.* spends) and the grant store (API 1.23.0: the one store the
  // service broker mints into and os.* holds), and the app's exits stop the claude children and name their one working folder.
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
  check('N-ai-gesture-and-exit-wiring', /registerAiMethods\(this\.dispatcher, opts\.ai, this\.os\.credits, this\.os\.grants\)/.test(src)
    && /new ServiceBroker\(\{[^\n]*grants: gestureGrants,/.test(src) && /vault, grants: gestureGrants,/.test(src)
    // the registry's window close reaches the real store (the field is required; a no-op store would still compile)
    && /^\s*gestureGrants: this\.os\.grants, \/\/ a closed window ends/m.test(src)
    && /^\s*forgetPresses: id => this\.os\.forgetPresses\(id\), /m.test(src) // the closing press is no credit
    && /const exitApp = [^\n]*aiRef\?\.abortEverything\(\)/.test(mainSrc) && /setClaudeCwd\(path\.join\(app\.getPath\('userData'\), 'claude-cli-cwd'\)\)/.test(mainSrc));
  // The three exits of an overlay page (crash, a new document, the overlay closing) each call forgetPage right after the gamelog one.
  const exits = src.split('\n').flatMap((l, i, a) => (/this\.gamelog\.forgetPage\(`\$\{[\w.]+\}#\$\{page\.key\}`\)/.test(l) ? [a[i + 1] ?? ''] : []));
  check('N-ai-overlay-exits', exits.length === 3 && exits.every(l => /this\.aiPages\?\.forgetPage\(\w+(\.id)?, page\.key\)/.test(l)) && /this\.aiPages = registerAiMethods\(this\.dispatcher, /.test(src), exits.join(' | '));
  // `dataapi`: the stop and the reload of the plugin forget its rate state and abort its calls; a crash or a new document only abort them; the preload row is the method list.
  check('N-dataapi-wired-in-host', /this\.dataApi\?\.forget\(id\)/.test(src.slice(stopAt, stopAt + 200)) && /registerDataApiMethods\(this\.dispatcher, opts\.dataApi\)/.test(src) &&
    (src.match(/this\.dataApi\?\.abortAll\(m\.id\)/g) ?? []).length === 2 && /dataapi: \{ methods: \['tools', 'call', 'status', 'dataset'\]/.test(pre), `${(src.match(/this\.dataApi\?\./g) ?? []).length} dataApi calls`);
  check('N-ai-event-name', /ai: \{[^}]*onEvent: 'ai\.event'/.test(pre) && aiSrc.includes("'ai.event'") && /ai: \{ methods: \['providers', 'chat', 'abort', 'limits'\]/.test(pre));
  // `window` (API 1.22.0): the preload's hook is the event the registry sends and the namespace posts no method. PopoutManager calls registry.windowClosed itself:
  // selftest-popouts PW-closed-* drives that call through the real PopoutManager and HostFrame.
  const loaderSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'loader.ts'), 'utf8');
  check('N-window-event', /window: \{ methods: \[\], events: \{ onClosed: 'window\.closed' \} \}/.test(pre) && loaderSrc.includes("'window.closed'") && exposed.window !== undefined && exposed.window.length === 0);
  // The page side: `onClosed` hears every `window.closed` sent after it registered (a reopened and closed window again), only that event, and nothing before it registered.
  const page = preloadPage(['host', 'window']);
  const heard: string[] = [];
  page.deliver({ event: 'window.closed', data: {} }); // no listener yet: dropped (not held)
  const onClosed = page.api.window?.onClosed as ((fn: (d: unknown) => void) => void) | undefined;
  onClosed?.(d => heard.push(`a:${JSON.stringify(d)}`));
  page.deliver({ event: 'window.closed', data: {} });
  page.deliver({ event: 'overlays.closed', data: { id: 1, reason: 'closed' } });
  onClosed?.(d => heard.push(`b:${JSON.stringify(d)}`)); // a listener registered after the window was reopened
  page.deliver({ event: 'window.closed', data: {} });
  check('N-window-page: onClosed hears each window.closed after it registered, a later listener the next one; nothing else, nothing before',
    typeof onClosed === 'function' && JSON.stringify(heard) === '["a:{}","a:{}","b:{}"]' && Object.keys(page.api.window ?? {}).join() === 'onClosed', JSON.stringify(heard));
}

{ // `db` only with a grant, and only for built-in plugins (test fixtures are admitted by plugins.ts, which passes builtIn for them)
  const gdb = g({ databaseMB: 8 } as Partial<Granted>);
  const ns = (x: Granted, builtIn: boolean) => namespacesFor(x, IMPLEMENTED, { contributes: {} }, builtIn) as string[];
  const feat = (x: Granted, builtIn: boolean) => (capabilities(x, IMPLEMENTED, {}, { contributes: {} }, builtIn).features as Record<string, boolean>).db;
  check('P3-db-only-with-a-grant', ns(gdb, true).includes('db') && !ns(g(), true).includes('db') && feat(gdb, true) === true && feat(g(), true) === false);
  check('P10-O1-gate: a plugin that is not built-in gets no db, whatever it declares', !ns(gdb, false).includes('db') && feat(gdb, false) === false);
  check('P3-db-in-IMPLEMENTED-and-HOST_API-1.37.0', (IMPLEMENTED as ReadonlySet<string>).has('db') && (HOST_API.version as string) === '1.37.0', HOST_API.version);
}

// N-chat-first-party-dispatch: through the dispatcher and the chat methods, the exemption opens `chat` for the listed id only, and the hub's per-batch rule reads
// the verdict again (a verdict that changes, as a new registry entry brings it, ends the stream at the next batch).
async function firstPartyDispatch(): Promise<void> {
  let exempt = true;
  const d = new Dispatcher({ firstPartyExempt: id => exempt && id === INTEL });
  const rules: (() => boolean)[] = [];
  const hub = { subscribe: async (_key: string, _id: string, _emit: unknown, rule: () => boolean) => { rules.push(rule); } } as unknown as ChatHub;
  registerChatMethods(d, hub, () => ['Alpha Intel'], () => false, {} as ChannelPicker, id => exempt && id === INTEL);
  const granted = g({ logs: ['chatlogs'], network: ['https://data.eve-cyno.dev'] });
  const ctx = (id: string) => ({ manifest: { id, permissions: { logs: ['chatlogs'] }, contributes: {} } as never, granted, cynod: { call: async () => undefined as never }, emit: () => {} });
  const ch = await d.dispatch(ctx(INTEL), { id: 1, method: 'chat.channels' });
  const other = await d.dispatch(ctx('dev.evecyno.map'), { id: 2, method: 'chat.channels' });
  const sub = await d.dispatch(ctx(INTEL), { id: 3, method: 'chat.subscribe' });
  const ruleNow = rules.length === 1 && rules[0]() === true;
  exempt = false;
  const ruleAfter = rules.length === 1 && rules[0]() === false;
  const refused = await d.dispatch(ctx(INTEL), { id: 4, method: 'chat.channels' });
  check('N-chat-first-party-dispatch', JSON.stringify(ch.result) === '["Alpha Intel"]' && other.error?.code === 'not_permitted' && sub.result === true && ruleNow && ruleAfter &&
    refused.error?.code === 'not_permitted', JSON.stringify({ ch, other, sub, ruleNow, ruleAfter, refused }));
}

// N-capabilities-first-party: host.capabilities, registered by registerCoreMethods, hands the deps' first-party verdict to
// capabilities(): the exempt Intel install reads chat and data there, and the same plugin without the verdict (or another id with it) reads neither.
async function firstPartyCapabilities(): Promise<void> {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-ns-cap-'));
  try {
    const manifest = { id: INTEL, contributes: {}, permissions: { logs: ['chatlogs'], data: ['sde.universe'], network: ['https://data.eve-cyno.dev'], services: { 'evecyno.map': '^1' } } };
    const granted = g({ characters: 'selected', logs: ['chatlogs'], network: ['https://data.eve-cyno.dev'], services: { 'evecyno.map': { range: '^1', provider: 'dev.evecyno.map' } } });
    const features = async (exempt: (id: string) => boolean, id = INTEL): Promise<Record<string, boolean> | string> => {
      const d = new Dispatcher();
      registerCoreMethods(d, { testBuild: false, onReport: () => {}, cynodEvents: new EventEmitter(), userData, contributions: new Contributions({ storage: () => { throw new Error('unused'); } }),
        services: { available: () => ({}) } as unknown as ServiceBroker, builtIn: () => false, firstPartyExempt: exempt });
      const r = await d.dispatch({ manifest: { ...manifest, id } as never, granted, cynod: { call: async () => undefined as never }, emit: () => {} }, { id: 1, method: 'host.capabilities' });
      return (r.result as { features?: Record<string, boolean> } | undefined)?.features ?? JSON.stringify(r);
    };
    const yes = await features(id => id === INTEL), no = await features(() => false), other = await features(id => id === INTEL, 'dev.evecyno.map');
    const both = (f: Record<string, boolean> | string): string => typeof f === 'string' ? f : `${f.chat}/${f.data}`;
    check('N-capabilities-first-party: host.capabilities reads the first-party verdict (chat and data for the exempt Intel install only)',
      both(yes) === 'true/true' && both(no) === 'false/false' && both(other) === 'false/false', `${both(yes)} | ${both(no)} | ${both(other)}`);
  } finally { fs.rmSync(userData, { recursive: true, force: true }); }
}

// N-images (API 1.34.0): `images` needs no grant, so a plugin with no permission at all calls images.typeIcon; the host passes its own
// id (never a parameter) and checks the params before the fetcher sees them. The host's switch "Item images" is a host UI call, never a plugin method.
// The wiring reads the setting at every call: off, no request is made.
async function images(): Promise<void> {
  const seen: string[] = [];
  const d = new Dispatcher();
  registerImagesMethods(d, { get: async (pluginId, p) => { seen.push(`${pluginId}:${JSON.stringify(p)}`); return 'data:image/png;base64,AA=='; } });
  const ctx = (id: string) => ({ manifest: { id, contributes: {} } as never, granted: g(), cynod: { call: async () => undefined as never }, emit: () => {} });
  const ok = await d.dispatch(ctx('acme.none'), { id: 1, method: 'images.typeIcon', params: { typeId: 34, pluginId: 'other' } });
  const bad = await d.dispatch(ctx('acme.none'), { id: 2, method: 'images.typeIcon', params: { typeId: 'x' } });
  check('N-images-no-grant: a plugin with no permission calls images.typeIcon; the host passes its own id and the checked params',
    ok.result === 'data:image/png;base64,AA==' && seen.join('|') === 'acme.none:{"typeId":34,"variant":"icon","size":64}' && bad.error?.code === 'bad_params', JSON.stringify({ ok, bad, seen }));
  const none = new Dispatcher();
  registerImagesMethods(none, null);
  const off = await none.dispatch(ctx('acme.none'), { id: 3, method: 'images.typeIcon', params: { typeId: 34 } });
  check('N-images-no-fetcher: without a fetcher the answer is null', off.result === null && off.error === undefined, JSON.stringify(off));
  const old = new Dispatcher({ implemented: new Set([...IMPLEMENTED].filter(n => n !== 'images')) });
  registerImagesMethods(old, null);
  check('N-images-gated-by-implemented: a host without the namespace refuses it', (await old.dispatch(ctx('acme.none'), { id: 4, method: 'images.typeIcon', params: { typeId: 34 } })).error?.code === 'not_permitted');
  for (const m of ['itemImages.set', 'itemImages.get', 'images.setEnabled', 'os.set']) {
    const r = await d.dispatch(ctx('acme.none'), { id: 5, method: m, params: { on: false } });
    check(`N-images-switch-not-a-plugin-method: ${m} is not_permitted for a plugin`, r.error?.code === 'not_permitted', JSON.stringify(r));
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-ns-img-'));
  const inRoot = (sub: string): string => { const p = path.resolve(root, sub); if (!p.startsWith(root + path.sep)) throw new Error('outside the test dir'); return p; };
  try {
    const calls: string[] = [], packIds: string[] = [];
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const settings = { on: false, get() { return { itemImages: this.on }; } };
    const packs = { get: async (id: string) => { packIds.push(id); return { bytes: new Uint8Array(Buffer.from(JSON.stringify({ types: { id: [34, 35] } }))) }; } };
    const icons = wireTypeIcons({ fetch: async (url): Promise<FetchResult> => { calls.push(url); return { ok: true, status: 200, body: PNG, etag: null }; }, dir: inRoot('icons'), now: () => 1_800_000_000_000 }, packs, settings);
    const r0 = await icons.get('acme.none', { typeId: 34 });
    check('N-images-wired-off: the setting off makes no request', r0 === null && calls.length === 0, `${r0} ${calls.length}`);
    settings.on = true;
    const r1 = await icons.get('acme.none', { typeId: 34 });
    check('N-images-wired-on: the setting on fetches once from the sde.types id set', typeof r1 === 'string' && r1.startsWith('data:image/png;base64,') && calls.length === 1 && packIds.join() === 'sde.types', `${calls.length} ${packIds.join()}`);
    const r2 = await icons.get('acme.none', { typeId: 99 });
    check('N-images-wired-unknown: an id outside the pack makes no request', r2 === null && calls.length === 1);
  } finally { fs.rmSync(inRoot('icons'), { recursive: true, force: true }); fs.rmdirSync(root); }
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'plugins.ts'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
  check('N-images-host-wired: PluginHost reads the setting and the sde.types pack of its own DataPacks; main.ts passes the fetcher deps',
    /registerImagesMethods\(this\.dispatcher, opts\.typeIcons \? wireTypeIcons\(opts\.typeIcons, packs, this\.os\.settings\) : null\)/.test(src) && /registerDataMethods\(this\.dispatcher, packs\)/.test(src)
    && /const typeIcons = \{ fetch: fetchBounded, dir: path\.join\(app\.getPath\('userData'\), 'type-icons'\)/.test(mainSrc) && /\bportraits, typeIcons,/.test(mainSrc));
}

void wiring().then(() => firstPartyDispatch()).then(() => firstPartyCapabilities()).then(() => images()).catch(e => { suite.count(false); console.log(`FAIL N-wiring threw: ${String((e as Error)?.message ?? e)}`); }).then(() => {
  check('NO-NAMES-IN-OUTPUT', nameLeaks().length === 0, nameLeaks().join(' | '));
  suite.end();
  if (process.exitCode) process.exit();
});
