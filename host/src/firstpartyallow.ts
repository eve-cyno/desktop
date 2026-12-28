// The first-party exemption. One check, pure (no Electron, no I/O of its own):
// an id on a fixed list, installed from the official index as first-party. It counts in exactly three host rules, as its own input next to the
// built-in one (it never widens `builtIn`, main.ts isBuiltInPlugin or PluginHost.isBuiltIn):
//  - Chat logs: such a plugin keeps `chatlogs` in its request and gets `chat` although it can send data out (grants.ts
//    `requested`, namespaces.ts, hostapi/chatmethods.ts);
//  - `data` (API 1.3.0): it is the second half of the data condition in place of `builtIn`; the pack allowlist stays dataallow.ts DATA_ALLOWLIST;
//  - the service attestation (API 1.32.0): `ServiceAttest.firstParty` (services.ts, set in hostapi/methods.ts `services.call`); the provider decides
//    what it unlocks.
// The scope is `chat`, `data` and the service attestation. It never covers `db`, `windows.setBounds`, Claude Code, the gesture credits or the pre-granted Background: those stay built-in only.
//
// Where the facts come from (the caller passes them as a thunk, read only for a listed id):
//  - at prompt time, the listing: the official index (no private source) and its `firstParty` mark (market/installer.ts firstPartyOf; market/updates.ts
//    the listing an update comes from; hostui/market.ts the card and the detail lines);
//  - at run time, the install record (loader.ts PluginRegistry.firstPartyExempt over market/wire.ts installedPluginRules.originOf), decided once per registry
//    entry when it is registered: `market` while the record names the folder the scan saw (its device and inode, loader.ts Found) at the recorded version,
//    a record without a private source, `firstParty` true. No later read lstats the folder.
// It fails closed: no record, an unreadable or busy one, a thunk that throws, or anything but exactly these facts answers no.
// LIMIT: the record check is the folder's device, inode and version only (the identity records.ts dirIdentity writes). It is not a verification of the
// installed folder at start: a file edited inside the recorded folder at the same version still reads as the official install, and a folder deleted and
// copied again at the same version can keep its identity on some file systems (a freed inode given again) (docs/platform-notes.md).

import type { PluginSource } from './market/names';

/** The ids the exemption can apply to. Nothing else, ever, without an explicit decision. */
export const FIRST_PARTY_ALLOWLIST: ReadonlySet<string> = new Set(['dev.evecyno.intel', 'dev.evecyno.industry', 'dev.evecyno.thera']);

/** Where the copy of a plugin comes from: its kind, whether that is the official index, and whether the official index marks it first-party. */
export type CopyOrigin = { source: PluginSource; official: boolean; firstParty: boolean };

/** True only for an id on FIRST_PARTY_ALLOWLIST whose origin is `market`, the official index and first-party. `origin` is read only for a listed id. */
export function isFirstPartyExempt(id: unknown, origin: () => CopyOrigin | null | undefined): boolean {
  if (typeof id !== 'string' || !FIRST_PARTY_ALLOWLIST.has(id)) return false;
  let o: CopyOrigin | null | undefined;
  try { o = origin(); } catch { return false; }
  return typeof o === 'object' && o !== null && o.source === 'market' && o.official === true && o.firstParty === true;
}
