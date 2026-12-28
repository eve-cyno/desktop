// The index client and the installer in the product (main.ts): the client's configuration from the build kind, the real
// dependencies, the one "Check for updates" switch it follows from the app updater (UpdateCheckSwitch), the listing admission (reserved names, device names; admit.ts),
// and the source rule of an installed plugin that the registry's admit hook and its grant requests share. No Electron import:
// main.ts passes the app's values in.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { downloadVerified, fetchBounded } from '../fetchbounded';
import { trustedKeys } from '../trustkeys';
import type { MinisignKey } from '../minisign';
import { updaterStateDir } from '../updater/wire';
import { INDEX_URL, MARKET_URL_PREFIX } from './indexformat';
import type { Catalog, Revocation } from './indexformat';
import { listingAdmit } from './admit';
import { MarketStateFile } from './client';
import { MarketShots } from './shots';
import type { MarketClient, MarketClientDeps } from './client';
import { Installer } from './installer';
import type { InstallerDeps } from './installer';
import { nameAllowed } from './names';
import type { PluginSource } from './names';
import type { CopyOrigin } from '../firstpartyallow';
import { InstallRecords } from './records';
import { revocationAmong } from './revocation';
import { PluginUpdates } from './updates';
import type { PluginUpdatesDeps } from './updates';
import type { RevocationDeps, RevocationSources } from './revocation';
import { MarketSources, SourceStore, sourcesFile } from './sources';
import type { ThemePackages } from '../themes/packages';
import type { AppearanceService } from '../themes/service';

/**
 * A product build pins the product index keys (PRODUCT_KEYS.index: the primary and the standby) and asks INDEX_URL over HTTPS. A
 * test build holds only the test index key and asks only `EVECYNO_TEST_INDEX_URL`, exactly `http://127.0.0.1:<port>/v1/index.json`
 * (canonical, no query, fragment or credentials); without it the client is `unconfigured` and sends nothing, so a test build never asks
 * the real host. The prefix every URL of the index must start with is the folder of the index URL. A product build ignores the variable.
 * The release keys are never passed: an index verifies only with `index` keys.
 */
export function marketConfig(o: { testBuild: boolean; env: NodeJS.ProcessEnv }): { keys: readonly MinisignKey[]; indexUrl: string | null; prefix: string; allowLoopbackHttp: boolean } {
  if (!o.testBuild) return { keys: trustedKeys('index', false), indexUrl: INDEX_URL, prefix: MARKET_URL_PREFIX, allowLoopbackHttp: false };
  const raw = o.env.EVECYNO_TEST_INDEX_URL;
  let url: string | null = null;
  try {
    const u = new URL(raw ?? '');
    if (u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port !== '' && u.pathname === '/v1/index.json' && !u.search && !u.hash
      && !u.username && !u.password && u.href === raw) url = u.href;
  } catch { /* unset or not a URL: unconfigured */ }
  return { keys: trustedKeys('index', true), indexUrl: url, prefix: url !== null ? new URL('./', url).href : MARKET_URL_PREFIX, allowLoopbackHttp: url !== null };
}

/** The client's folder: the cached head, its signature, the catalog and state.json (the Persistence table). */
export const marketDir = (userData: string): string => path.join(userData, 'market');

/**
 * The switch as the updater persisted it, `check` in updates.json (default on, as the updater reads it). Read only: a missing file or
 * one that is not JSON is "on" and is left exactly as it is (the updater owns it and quarantines it itself). A file that is there but
 * cannot be read (held by another process, denied: EBUSY, EPERM, EACCES on Windows) is "off": the switch may be off, so nothing is sent.
 * The file is read again only when its mtime or size changed (the switch is asked per row and per progress tick), and
 * a read that fails after one succeeded keeps that value (a scanner holding the file for a moment must not flip the rows to "off").
 * UpdateCheckSwitch reads it until the updater sets the switch in this run.
 */
export function updatesCheckOn(stateDir: string, read: (file: string) => string = f => fs.readFileSync(f, 'utf8'),
  stat: (file: string) => { mtimeMs: number; size: number } = f => fs.statSync(f)): () => boolean {
  const file = path.join(stateDir, 'updates.json');
  let last: { key: string; on: boolean } | null = null;
  const failed = (e: unknown): boolean => {
    if ((e as { code?: unknown })?.code === 'ENOENT') { last = null; return true; }
    return last !== null ? last.on : false;
  };
  return () => {
    let key: string;
    try { const st = stat(file); key = `${st.mtimeMs}:${st.size}`; } catch (e) { return failed(e); }
    if (last !== null && last.key === key) return last.on;
    let text: string;
    try { text = read(file); } catch (e) { return failed(e); }
    let on = true;
    try { const v: unknown = JSON.parse(text); on = !(typeof v === 'object' && v !== null && (v as { check?: unknown }).check === false); } catch { /* not JSON: on */ }
    last = { key, on };
    return on;
  };
}

/**
 * The one "Check for updates" switch as the index client and the plugin updates read it. The app updater owns it:
 * Updater.setCheck is its only writer and updates.json `check` its persistence. Once the updater set it in this run (`follow`: every
 * setCheck reaches this through Updater.onCheck), on() is that value; before, and in a run without an updater (every --test= mode, whose
 * `updates.setCheck` answers `unavailable`), the persisted one (`read`: updatesCheckOn, a file it cannot read is off). A setCheck that
 * changes it reaches the onChange listeners at once (wireUpdateCheck: MarketClient.checkChanged and PluginUpdates.checkChanged).
 */
export class UpdateCheckSwitch {
  private mem: boolean | null = null;
  private readonly fns = new Set<(on: boolean) => void>();
  constructor(private readonly read: () => boolean) {}
  on(): boolean {
    if (this.mem !== null) return this.mem;
    try { return this.read() === true; } catch { return false; }
  }
  onChange(fn: (on: boolean) => void): () => void { this.fns.add(fn); return () => { this.fns.delete(fn); }; }
  /**
   * The first setCheck of the run always reaches the listeners: the file it was read from already holds the new value (the updater writes
   * before it tells), so what they acted on before cannot be told. After that, only a change.
   */
  follow(updater: { onCheck(fn: (on: boolean) => void): () => void }): () => void {
    return updater.onCheck(on => {
      const was = this.mem;
      this.mem = on === true;
      if (this.mem === was) return;
      for (const fn of [...this.fns]) { try { fn(this.mem); } catch { /* a listener must not break the switch */ } }
    });
  }
}

/** The product's switch: updates.json in the updater's state folder (wire.ts updaterStateDir: a test build's own test-updater/). */
export const appUpdateCheck = (userData: string, testBuild: boolean): UpdateCheckSwitch => new UpdateCheckSwitch(updatesCheckOn(updaterStateDir(userData, testBuild)));

/**
 * main.ts's wiring, once the updater exists (null: a run without one): the switch follows the updater, and each change reaches the index
 * client (off: its check in flight ends, its schedule stops; on: one check now) and the plugin updates (off: an automatic download ends,
 * nothing new is staged; on: a new look). Returns the unsubscribe.
 */
export function wireUpdateCheck(o: {
  check: UpdateCheckSwitch; updater: { onCheck(fn: (on: boolean) => void): () => void } | null;
  market: Pick<MarketClient, 'checkChanged'>; updates: Pick<PluginUpdates, 'checkChanged'> | null;
  /** The screenshot fetcher: its "Load screenshots" allowances are forgotten at once on a change. */
  shots?: Pick<MarketShots, 'checkChanged'>;
}): () => void {
  const offs = [o.check.onChange(() => { o.shots?.checkChanged(); /* first: a throw below must never leave screenshot allowances in place */ o.market.checkChanged(); o.updates?.checkChanged(); })];
  if (o.updater) offs.push(o.check.follow(o.updater));
  return () => { for (const f of offs) f(); };
}

/**
 * The product's dependencies: the build-kind config, the real fetch, the switch (`checkOn`; main.ts passes its UpdateCheckSwitch, without
 * it the persisted value alone) and unref'd timers.
 */
export function appMarketDeps(o: { version: string; userData: string; testBuild: boolean; env: NodeJS.ProcessEnv; checkOn?: () => boolean }): MarketClientDeps {
  return {
    dir: marketDir(o.userData), ...marketConfig({ testBuild: o.testBuild, env: o.env }), userAgent: `EVE-Cyno/${o.version}`, fetch: fetchBounded,
    checkOn: o.checkOn ?? updatesCheckOn(updaterStateDir(o.userData, o.testBuild)), now: Date.now,
    later: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, admit: listingAdmit,
  };
}

/**
 * The Marketplace screenshots' fetcher: the same build-kind config as appMarketDeps (a test build asks only the loopback index folder),
 * its files in `<market dir>/shots`, the live update-check switch, and the held official catalog (`catalog`; main.ts passes the client's).
 */
export function appMarketShots(o: { version: string; userData: string; testBuild: boolean; env: NodeJS.ProcessEnv; check: { on(): boolean }; catalog: () => Catalog | null }): MarketShots {
  const c = marketConfig({ testBuild: o.testBuild, env: o.env });
  return new MarketShots({
    fetch: fetchBounded, dir: path.join(marketDir(o.userData), 'shots'), now: Date.now, userAgent: `EVE-Cyno/${o.version}`, allowLoopbackHttp: c.allowLoopbackHttp,
    checkOn: () => o.check.on(), catalog: o.catalog, prefix: c.prefix,
  });
}

/** parseCatalog's `admit` lives in market/admit.ts (the index tools load it without this module); re-exported here. */
export { listingAdmit };

/**
 * The catalog's revocation of `id` at `version` ('*' or a version listed), or null. Versions match by semver equality (build metadata does
 * not count), as the catalog's own duplicate check compares them; a version that is not semver matches only '*'.
 */
export function revocationIn(c: Catalog | null, id: string, version: string): Revocation | null {
  return c ? revocationAmong(c.revoked, id, version) : null;
}

/**
 * The theme side of revocations of Revocations: the theme packages that were added (a bundled package is never revocable: values only, it changes with
 * the app; an added copy that shadows a bundled id is an added package) with their versions, and ThemeService.remove, which puts the stored
 * theme back to Cyno when it was in the package.
 */
export function revocationThemes(parts: () => { packages: Pick<ThemePackages, 'list'>; service: Pick<AppearanceService, 'remove'> }): RevocationDeps['themes'] {
  const added = () => parts().packages.list().filter(p => p.source === 'added');
  return {
    addedIds: () => added().map(p => p.id),
    versionOf: id => added().find(p => p.id === id)?.version ?? null,
    remove: id => parts().service.remove(id),
  };
}

/**
 * The Marketplace's theme side: the added theme package of `id` (the same `added` packages as revocationThemes: never a
 * bundled one), its version and its theme count, or null.
 */
export function marketThemeOf(parts: () => { packages: Pick<ThemePackages, 'list'> }): (id: string) => { version: string; themes: number } | null {
  return id => {
    const p = parts().packages.list().find(x => x.source === 'added' && x.id === id);
    return p ? { version: p.version, themes: p.themes.length } : null;
  };
}

/** `<userData>/market/installed.json`: the install records. */
export const installRecordsFile = (userData: string): string => path.join(marketDir(userData), 'installed.json');

/**
 * One rule for the registry's two hooks: a plugin outside the installed root (`strict` false) that is also built-in (`isBuiltIn`, when the caller passes it) is `bundled`; one inside is `market`
 * while its install record matches its folder and version (records.ts sourceOf), else `manual`. `admit` is the names rule with that
 * same source and the record's firstParty, so the hook that admits a plugin and the prompt's "signed" marker never disagree.
 * `originOf` is the same source with the record's facts for the first-party verdict (firstpartyallow.ts):
 * `official` a record without a private source, `firstParty` its mark, both false unless the source is `market`. For a strict plugin it compares the record
 * with `at`, the identity the scan took of the folder the registry serves (loader.ts Found dev/ino), not with an lstat of <installed>/<id> now
 * (the registry decides once per entry, and a transient lstat failure must not decide it). Device, inode and version only, as sourceOf.
 */
export function installedPluginRules(d: { records: Pick<InstallRecords, 'get' | 'sourceOf'>; installedDir: string; isBuiltIn?: (id: string) => boolean }): {
  sourceOf(id: string, manifest: { version: string }, strict: boolean): PluginSource;
  admit(id: string, manifest: { name: string; author?: string; version: string }, strict: boolean): 'reserved_name' | 'reserved_author' | null;
  originOf(id: string, manifest: { version: string }, at: { strict: boolean; dev: bigint; ino: bigint }): CopyOrigin;
} {
  const of = (id: string, version: string, strict: boolean): { source: PluginSource; firstParty: boolean } => {
    if (!strict) return { source: 'bundled', firstParty: false };
    const source = d.records.sourceOf(id, version, path.join(d.installedDir, id));
    return { source, firstParty: source === 'market' && d.records.get(id)?.firstParty === true };
  };
  // `bundled` also needs the host's own built-in rule (the id is in a scanned root that is not the installed one, a string compare that does not depend on realpath): a
  // plugin that is only "not strict" (the installed root could not be resolved) is `manual`, since `bundled` pre-grants Background (grants.ts basisOf).
  const sourceOf = (id: string, m: { version: string }, strict: boolean): PluginSource => { const s = of(id, m.version, strict).source; return s === 'bundled' && d.isBuiltIn !== undefined && !d.isBuiltIn(id) ? 'manual' : s; };
  return {
    sourceOf,
    admit: (id, m, strict) => {
      const s = of(id, m.version, strict);
      const ok = nameAllowed({ name: m.name, ...(m.author !== undefined ? { author: m.author } : {}) }, s.source, s.firstParty);
      return ok === true ? null : ok;
    },
    originOf: (id, m, at) => {
      if (at.strict !== true) return { source: sourceOf(id, m, false), official: false, firstParty: false };
      // The record names the folder as records.ts dirIdentity wrote it (decimal strings of the bigint lstat); no record, a busy file or another folder: manual.
      const r = d.records.get(id);
      const market = r !== undefined && r.version === m.version && r.dev === String(at.dev) && r.ino === String(at.ino);
      return { source: market ? 'market' : 'manual', official: market && r.source === undefined, firstParty: market && r.firstParty === true };
    },
  };
}

/** Free bytes for an unprivileged writer on the volume of `dir` (statfs; throws when it cannot tell, which the installer reads as room). */
export function freeBytesOf(dir: string): number {
  const st = fs.statfsSync(dir);
  return Number(st.bavail) * Number(st.bsize);
}

/**
 * The product's installer: the real download, statfs, the index client's catalog, the market config's loopback rule, and the revocations
 * (`revocationOf`: main.ts passes Revocations.revocationOf, the rule the registry applies; without it the catalog's own list).
 */
export function appInstaller(o: { version: string; userData: string; testBuild: boolean; env: NodeJS.ProcessEnv; client: Pick<MarketClient, 'catalog' | 'installGate'> }
  & Pick<InstallerDeps, 'installedDir' | 'registry' | 'grants' | 'prompter' | 'providersFor' | 'resetPlugin' | 'themes' | 'records' | 'isBuiltIn' | 'pendingUninstall'>
  & Partial<Pick<InstallerDeps, 'revocationOf' | 'ownerDeletes' | 'sources'>>): Installer {
  const { version, testBuild, env, revocationOf, ...rest } = o;
  return new Installer({
    ...rest, revocationOf: revocationOf ?? ((id, v) => revocationIn(o.client.catalog(), id, v)), download: downloadVerified, freeBytes: freeBytesOf,
    userAgent: `EVE-Cyno/${version}`, allowLoopbackHttp: marketConfig({ testBuild, env }).allowLoopbackHttp,
  });
}

/** The source ids the install records name, each once (SourceStore `inUse`). Throws coded `busy` while the records are held (not known). */
export function recordSourceIds(records: Pick<InstallRecords, 'entries'>): string[] {
  const all = records.entries();
  if (all === 'busy') throw Object.assign(new Error('install records: busy'), { code: 'busy' });
  return [...new Set(all.flatMap(([, r]) => (typeof r.source === 'string' ? [r.source] : [])))];
}

/**
 * The product's private sources. sources.json in <userData>/market (a damaged file is set aside and `onDamaged` gets the
 * one notice; the official prefix is the build kind's, as marketConfig gives it); one index client per source with the official client's
 * values (its User-Agent, the "Check for updates" switch, the clock, unref'd timers, the listing admission, the real fetch and download,
 * which MarketSources makes publicOnly); and the install records' binding for `id_taken`, where a held file throws (read as taken), and
 * their source ids, which a new source's id never takes (a held file refuses the add: busy).
 */
export function appMarketSources(o: {
  version: string; userData: string; testBuild: boolean; env: NodeJS.ProcessEnv; official: MarketClient; checkOn: () => boolean;
  records: Pick<InstallRecords, 'boundSource' | 'entries'>; onDamaged: (n: { title: string; body: string }) => void;
}): { store: SourceStore; sources: MarketSources } {
  const store = new SourceStore(sourcesFile(o.userData), {
    testBuild: o.testBuild, officialPrefix: marketConfig(o).prefix, onDamaged: o.onDamaged,
    inUse: () => recordSourceIds(o.records), // a new source's id is never one an install record names
  });
  const sources = new MarketSources({
    official: o.official, store, dir: marketDir(o.userData), testBuild: o.testBuild, userAgent: `EVE-Cyno/${o.version}`, checkOn: o.checkOn, now: Date.now,
    later: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, fetch: fetchBounded, download: downloadVerified, admit: listingAdmit,
    boundSource: id => {
      const b = o.records.boundSource(id);
      if (b === 'busy') throw Object.assign(new Error('install records: busy'), { code: 'busy' });
      return b;
    },
  });
  return { store, sources };
}

/** Revocations' private sources (revocation.ts RevocationSources): the clients of MarketSources, their names and the install records' binding. */
export function revocationSources(ms: Pick<MarketSources, 'sourceIds' | 'client' | 'stateFile' | 'onChange'> & Partial<Pick<MarketSources, 'source'>>, records: Pick<InstallRecords, 'boundSource'>): RevocationSources {
  return {
    sourceIds: () => ms.sourceIds(), client: sid => ms.client(sid), stateFile: sid => ms.stateFile(sid),
    onChange: fn => ms.onChange(sid => fn(sid)), boundSource: id => records.boundSource(id),
    name: sid => ms.source?.(sid)?.name, // the notice and the Home tile name the source that revoked a plugin
  };
}

/**
 * The product's plugin updates: market/state.json, the swap journal in the installer's staging folder (<userData>/plugins/staging, the
 * sibling of the installed root) and the app's "Check for updates" switch (`checkOn`: main.ts's UpdateCheckSwitch; off, no update is
 * fetched or applied by itself).
 */
export function appPluginUpdates(o: { userData: string; checkOn: () => boolean } & Omit<PluginUpdatesDeps, 'state' | 'journal' | 'checkOn' | 'fs'>): PluginUpdates {
  const { userData, checkOn, ...rest } = o;
  return new PluginUpdates({
    ...rest, state: new MarketStateFile(path.join(marketDir(userData), 'state.json')), journal: path.join(userData, 'plugins', 'staging', 'swap.json'), checkOn,
  });
}
