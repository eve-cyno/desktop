// The only place the plugin touches the host: the eveCyno global the host injects. Types only come from the API package.
//   api() / hasHost()     the raw global
//   realHost()            adapts the real namespaces to the HostPort the plugin codes against
//   probeFeatures()       which of the host features the plugin needs are missing
import type { RefreshPackResult, CharactersNamespace, DbNamespace, FilesNamespace, PermissionsNamespace, ServicesNamespace, StatusNamespace, TileNamespace } from '@eve-cyno/plugin-api';
import type {
  CharactersPort, CommandsPort, DataPort, DbPort, EsiPort, FilesPort, HostPort, HubTablePort, PermissionsPort, SaveStreamPort, ServicesPort, SettingsPort, StatusPort, TilePort,
} from './ports.js';
import { isHostRefusal, pacedHost } from './pace.js';

export const api: () => import('@eve-cyno/plugin-api').EveCyno = () => (globalThis as unknown as { eveCyno: import('@eve-cyno/plugin-api').EveCyno }).eveCyno;
/** True when the host injected the global (a page opened outside the host has none). */
export const hasHost = (): boolean => (globalThis as unknown as { eveCyno?: unknown }).eveCyno !== undefined;

/** The host features the plugin needs, in the order the screen lists them. `large file saving` (stream save, API 1.13) is for the export. */
export type HostFeature = 'the database' | 'paged ESI reads' | 'the item data pack' | 'large file saving';

/** What the plugin reads of `eveCyno`. The `db`, `files`, `services`, `tile`, `status` and `characters` namespaces are the API's own (1.13.0, `packages/plugin-api`). */
interface HostApi {
  host?: { capabilities?(): Promise<{ api?: string; features?: Record<string, boolean> }> };
  db?: Partial<DbNamespace>;
  esi?: { get?: unknown; lookup?: unknown } & Partial<EsiPort>;
  data?: Partial<DataPort> & {
    packVersion?(p: { id: string }): Promise<unknown>;
    getPack?(p: { id: string }): Promise<{ version: string; bytes: Uint8Array; retryAt?: number }>;
    refreshPack?(p: { id: 'market.hubs' }): Promise<RefreshPackResult>;
  };
  characters?: Partial<CharactersNamespace>;
  settings?: SettingsPort;
  commands?: CommandsPort;
  files?: Partial<FilesNamespace>;
  services?: Partial<ServicesNamespace>;
  tile?: Partial<TileNamespace>;
  status?: Partial<StatusNamespace>;
  permissions?: Partial<PermissionsNamespace>;
}

/** `1.12.0` >= `1.10`? Numeric per part, so `1.100` is above `1.11`. An unreadable version is null. */
function atLeast(version: string | undefined, min: [number, number]): boolean | null {
  const m = /^(\d+)\.(\d+)/.exec(version ?? '');
  if (!m) return null;
  const [maj, mino] = [Number(m[1]), Number(m[2])];
  return maj > min[0] || (maj === min[0] && mino >= min[1]);
}

/**
 * The hub features (the `market.hubs` pack, `data.refreshPack`, `retryAt`) need API 1.27.0. Assets ships built in with its host, and its manifest lists `market.hubs` in
 * `permissions.data`, so a host below 1.27 refuses the whole manifest at its schema: the plugin never runs there, and `engines` (`^1.17`) does not decide it. This gate is
 * defence for a host that parses the manifest but has no 1.27 pack API (`capabilities()` below 1.27, or a method missing): the hub features then stay off.
 */
export const HUB_PACK_API: [number, number] = [1, 27];
/** True when the host has the hub pack: API >= 1.27 from `host.capabilities()` (not readable: no), and `getPack`, `packVersion` and `refreshPack` present. */
export async function hubPackSupported(eve: unknown = (globalThis as unknown as { eveCyno?: unknown }).eveCyno): Promise<boolean> {
  try { return (await hubPackProbe(eve)) === true; } catch { return false; }
}
/**
 * As `hubPackSupported`, but null when `capabilities()` rejected: a transient failure, not an answer (the port asks again). A refusal of the host's own limits
 * (pace.ts isHostRefusal: nothing ran) is thrown as it came, so the pacer sends the call again.
 */
async function hubPackProbe(eve: unknown): Promise<boolean | null> {
  const h = (eve ?? {}) as HostApi;
  let version: string | undefined;
  try { version = (await h.host?.capabilities?.())?.api; } catch (e) { if (isHostRefusal(e)) throw e; return null; }
  return atLeast(version, HUB_PACK_API) === true && isFn(h.data?.getPack) && isFn(h.data?.packVersion) && isFn(h.data?.refreshPack);
}

const HUB_PACK = 'market.hubs' as const;
const retryAtOf = (e: unknown): number | undefined => {
  const t = (e as { retryAt?: unknown } | null)?.retryAt;
  return typeof t === 'number' && Number.isFinite(t) ? t : undefined;
};
/**
 * The hub table port over the host's `market.hubs` pack (API 1.27.0). Every call passes `{ id }` and nothing else. `retryAt()` is `packVersion`, which never
 * downloads; `refresh()` is `refreshPack`, which does, and is the Refresh button only.
 * A refusal of the host's own limits (pace.ts isHostRefusal: `rate_limited` with the method's name, nothing ran) is thrown from all three, from `capabilities()`
 * too, so the pacer sends the call again after its short waits; `get()` and `retryAt()` turn every other rejection into an answer, `refresh()` lets it through.
 */
export function hostHubTablePort(eve: unknown = api()): HubTablePort {
  const data = (eve as { data: NonNullable<HostApi['data']> }).data;
  // The API version is read on first use (realHost is synchronous and the page registers its service before any await): a host below 1.27 is never asked.
  // Only a resolved answer is kept; a `capabilities()` rejection is asked again at the next call (it must not turn the hub pack off for the session).
  let ok: boolean | null = null;
  const supported = async (): Promise<boolean> => {
    if (ok !== null) return ok;
    const v = await hubPackProbe(eve);
    if (v !== null) ok = v;
    return v === true;
  };
  return {
    async get() {
      if (!(await supported())) return { ok: false, reason: 'unavailable' };
      try {
        const p = await data.getPack!({ id: HUB_PACK });
        let body: unknown = null;
        try { body = JSON.parse(new TextDecoder().decode(p.bytes)) as unknown; } catch { body = null; } // not JSON: the parse refuses it
        return { ok: true, version: p.version, body, ...(p.retryAt !== undefined ? { retryAt: p.retryAt } : {}) };
      } catch (e) {
        if (isHostRefusal(e)) throw e;
        const at = retryAtOf(e);
        return { ok: false, reason: 'unavailable', ...(at !== undefined ? { retryAt: at } : {}) };
      }
    },
    async retryAt() {
      if (!(await supported())) return null;
      try { return retryAtOf(await data.packVersion!({ id: HUB_PACK })) ?? null; } catch (e) { if (isHostRefusal(e)) throw e; return retryAtOf(e) ?? null; }
    },
    async refresh() {
      if (!(await supported())) return { ok: false, reason: 'unavailable' };
      const r = await data.refreshPack!({ id: HUB_PACK });
      return r.ok ? { ok: true } : r;
    },
  };
}

const isFn = (x: unknown): boolean => typeof x === 'function';
/** Stream save is usable only with all four methods (API 1.13.0). */
const hasStream = (f: Partial<FilesNamespace> | undefined): boolean => !!f && isFn(f.beginSave) && isFn(f.writeChunk) && isFn(f.endSave) && isFn(f.abortSave);

/**
 * The host features the plugin needs and this host lacks, in the order the screen lists them: the database (the `db` namespace, from the manifest's
 * `permissions.database`), paged ESI reads (`esi.lookup` and the result metadata, API >= 1.10), the item data pack (`data.getPack` with `sde.types`, API >= 1.11)
 * and large file saving (`files.beginSave`, `writeChunk`, `endSave`, `abortSave`, API >= 1.13; used by the export).
 * A namespace is present only when the user granted it AND the host implements it, so presence is the test. The API version is read from `host.capabilities()`;
 * when that fails the present namespaces decide alone. `eve` defaults to the global; `undefined` (no host) lacks all four.
 */
export async function probeFeatures(eve: unknown = (globalThis as unknown as { eveCyno?: unknown }).eveCyno): Promise<HostFeature[]> {
  const h = (eve ?? {}) as HostApi;
  let version: string | undefined;
  try { version = (await h.host?.capabilities?.())?.api; } catch { version = undefined; }
  const missing: HostFeature[] = [];

  const db = h.db;
  if (!db || !isFn(db.migrate) || !isFn(db.query) || !isFn(db.write) || !isFn(db.usage)) missing.push('the database');

  if (!isFn(h.esi?.lookup) || atLeast(version, [1, 10]) === false) missing.push('paged ESI reads');

  let pack = isFn(h.data?.getPack) && atLeast(version, [1, 11]) !== false;
  if (pack && isFn(h.data?.packVersion)) {
    // The pack must exist on this host: a removed or refused `sde.types` rejects (the missing-features path).
    try { await h.data!.packVersion!({ id: 'sde.types' }); } catch { pack = false; }
  }
  if (!pack) missing.push('the item data pack');

  if (!hasStream(h.files) || atLeast(version, [1, 13]) === false) missing.push('large file saving');
  return missing;
}

/**
 * The real host as the plugin's ports. Everything is passed through: the API results already have the shapes of the ports. An optional port
 * or method (stream save, services, tile, status, characters.groups, db.backup and db.restore) is set only when the host has it, never as a stub.
 */
export function realHost(eve: unknown = api()): HostPort {
  const h = eve as { [K in keyof HostApi]-?: NonNullable<HostApi[K]> };
  const commands: CommandsPort | undefined = isFn(h.commands?.onCommand) ? { onCommand: (f) => h.commands.onCommand(f) } : undefined;
  const stream: SaveStreamPort | undefined = hasStream(h.files) ? {
    beginSave: (p) => h.files.beginSave!(p),
    writeChunk: (p) => h.files.writeChunk!(p),
    endSave: () => h.files.endSave!(),
    abortSave: () => h.files.abortSave!(),
  } : undefined;
  const files: FilesPort | undefined = isFn(h.files?.saveText) ? { saveText: (p) => h.files.saveText!(p), ...stream } : undefined;
  // The host attests `ctx`; the port types it as possibly absent so the handler checks it.
  const services: ServicesPort | undefined = isFn(h.services?.handle)
    ? { handle: (iface, method, f) => h.services.handle!(iface, method, (params, consumer, ctx) => f(params, consumer, ctx)) } : undefined;
  const tile: TilePort | undefined = isFn(h.tile?.setSummary) ? { setSummary: (p) => h.tile.setSummary!(p) } : undefined;
  const status: StatusPort | undefined = isFn(h.status?.set) ? { set: (p) => h.status.set!(p) } : undefined;
  const esi: EsiPort = {
    get: (p) => (h.esi.get as EsiPort['get'])(p),
    lookup: (p) => (h.esi.lookup as EsiPort['lookup'])(p),
  };
  // The plugin stores no blobs, so the rows it reads are SqlValues; the API types allow a Uint8Array too.
  const db: DbPort = {
    migrate: (p) => h.db.migrate!(p),
    query: async (p) => (await h.db.query!(p)) as Awaited<ReturnType<DbPort['query']>>,
    write: (p) => h.db.write!(p), // the second argument (the write's name) is the plugin's own label: the host accepts `statements` only
    usage: () => h.db.usage!(),
    ...(isFn(h.db?.backup) ? { backup: () => h.db.backup!() } : {}),
    ...(isFn(h.db?.restore) ? { restore: () => h.db.restore!() } : {}),
  };
  const data: DataPort = { getPack: (p) => (h.data.getPack as DataPort['getPack'])(p) };
  const characters: CharactersPort = {
    list: async () => (await h.characters.list!()).map((c) => ({ id: c.id, name: c.name })),
    ...(isFn(h.characters?.groups)
      ? { groups: async () => (await h.characters.groups!()).map((g) => ({ id: g.id, name: g.name, characterIds: [...g.characterIds] })) } : {}),
    ...(isFn(h.characters?.open) ? { open: (p) => h.characters.open!(p) } : {}),
  };
  // 1.17.0, present when the manifest lists optional items: set only when the host has both methods.
  const permissions: PermissionsPort | undefined = isFn(h.permissions?.get) && isFn(h.permissions?.request) ? {
    get: async () => { const r = await h.permissions.get!(); return { granted: { ...(r.granted.esi ? { esi: [...r.granted.esi] } : {}) }, declined: { ...(r.declined.esi ? { esi: [...r.declined.esi] } : {}) } }; },
    request: (p) => h.permissions.request!(p),
  } : undefined;
  const settings: SettingsPort = { get: () => h.settings.get(), onChanged: (f) => h.settings.onChanged(f) };
  // Every call through one pacer under the host's 100 calls a second, refusals of the host's own limits sent again (pace.ts).
  return pacedHost({
    esi, db, data, characters, settings,
    hubTable: hostHubTablePort(eve),
    ...(commands ? { commands } : {}), ...(files ? { files } : {}),
    ...(services ? { services } : {}), ...(tile ? { tile } : {}), ...(status ? { status } : {}), ...(permissions ? { permissions } : {}),
    clock: {
      now: () => Date.now(),
      setTimeout: (f, ms) => setTimeout(f, ms),
      clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    rand: () => Math.random(),
  });
}
