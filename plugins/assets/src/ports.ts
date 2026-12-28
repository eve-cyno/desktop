// Port types the plugin code depends on. host.ts adapts the real eveCyno API to these; tests pass fakes.
// A member that an older fake does not have is optional, and host.ts leaves it out when the host lacks it.
export type SqlValue = number | string | null;
/**
 * `db.usage()` (API 1.13.0): pages in use, the granted quota, the file on disk (database, WAL and a kept damaged copy) and when a damaged file was
 * set aside this session. The host always sends all four; older fakes send the first two, so the last two are optional here.
 */
export interface DbUsage { bytes: number; quotaBytes: number; fileBytes?: number; quarantinedAt?: number | null }
// The `db` namespace of API 1.13.0 (packages/plugin-api), narrowed to what the plugin uses: it stores no blobs, so a value is a SqlValue.
export interface DbPort {
  migrate(p: { version: number; statements: string[]; owned: { table: string; column: string }[] }): Promise<{ ran: boolean; from: number; to: number }>;
  /**
   * Read only. Without `keyset` the host answers at most `limit` rows (default 10 000) and 1 MiB, then says `more: true` with `cursor: null`:
   * a query that can return more than one page names a `keyset` (1 to 4 unique, non-NULL, ascending output columns) and follows `cursor`.
   */
  query(p: { sql: string; params?: SqlValue[]; limit?: number; keyset?: string[]; cursor?: string }): Promise<{ columns: string[]; rows: SqlValue[][]; more: boolean; cursor: string | null }>;
  /**
   * One transaction. The host accepts `statements` and nothing else (an unknown field is `bad_params`). `name` is the plugin's own label of the
   * write (store.ts passes it; the fake logs it and matches faults on it): host.ts never sends it.
   */
  write(p: { statements: { sql: string; params?: SqlValue[] }[] }, name?: string): Promise<{ changes: number[] }>;
  usage(): Promise<DbUsage>;
  /** 1.13.0: a copy of the database to a file the user picks (main page, one user gesture). True when written, false when the dialog was closed. */
  backup?(): Promise<boolean>;
  /** 1.13.0: replaces the database with a backup the user picks, after the host's own confirm. True when in place; run `migrate` again afterwards. */
  restore?(): Promise<boolean>;
}
// DbPort errors: { code, message } with the API codes; `bad_params` messages start with guard:, sql:, statement:, cursor: or owned: (store-core)

export interface EsiMeta { pages: number | null; lastModified: number | null; etag: string | null; expiresAt: number | null; fromCache: boolean }
export type LookupKind =
  | 'character_asset_names' | 'character_asset_locations' | 'corporation_asset_names' | 'corporation_asset_locations' | 'universe_names';
export interface EsiPort {
  get(p: { characterId: number; path: string; query?: Record<string, string | number | boolean> }): Promise<{ status: number; body: unknown } & EsiMeta>;
  /** `corporationId` is required for the two `corporation_*` kinds and refused for the others (API 1.10.0). */
  lookup(p: { kind: LookupKind; characterId: number; corporationId?: number; ids: number[] }): Promise<{ status: number; body: unknown }>;
}
export interface DataPort { getPack(p: { id: 'sde.types' | 'sde.universe' }): Promise<{ id: string; version: string; bytes: Uint8Array }> }
/** A character group of the host (`characters.groups()`): its member ids, in the host's order. */
export interface CharacterGroup { id: string; name: string; characterIds: number[] }
/**
 * `open` (API 1.17.0): the host's Characters page focused on a character, or with `reauth: true` its re-authorisation dialog (to add the scopes granted later).
 * Main page, one user gesture per call. Present only on a 1.17 host.
 */
export interface CharactersPort {
  list(): Promise<{ id: number; name: string }[]>; groups?(): Promise<CharacterGroup[]>;
  open?(p?: { characterId?: number; reauth?: boolean }): Promise<true>;
}
/**
 * The `permissions` namespace (API 1.17.0), narrowed to the optional ESI scopes the plugin uses (`permissions.optional.esi`): the granted ones, the declined ones,
 * and the ask (main page, one user gesture; an Allow restarts the page, so the promise does not settle then). Present only when the manifest lists optional items.
 */
export interface PermissionsPort {
  get(): Promise<{ granted: { esi?: string[] }; declined: { esi?: string[] } }>;
  request(p: { esi: string[] }): Promise<'granted' | 'declined'>;
}
export interface SettingsPort { get(): Promise<Record<string, unknown>>; onChanged(h: (c: { key: string }) => void): void }
export interface Clock { now(): number; setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void; timeZone?: string }

/** The `commands` namespace, receiving only (the command `sync-report`). */
export interface CommandsPort { onCommand(h: (c: { id: string }) => void): void }
/**
 * Stream save (API 1.13.0, `files.beginSave` and the rest): one open stream per plugin; `beginSave` shows the host's dialog (user gesture) and is true when
 * the stream is open; each `writeChunk` (at most 1 MiB, 512 MiB in all) is awaited before the next; nothing is at the picked path until `endSave` succeeds.
 */
export interface SaveStreamPort {
  beginSave(p: { suggestedName: string; extensions?: string[] }): Promise<boolean>;
  writeChunk(p: { data: Uint8Array }): Promise<void>;
  endSave(): Promise<void>;
  abortSave(): Promise<void>;
}
/**
 * The `files` namespace (permissions.files), save only: the host shows its own dialog and needs a user gesture. The stream methods are present
 * only together (host.ts gives all four or none); `probeFeatures` reports `large file saving` when they are missing.
 */
export interface FilesPort extends Partial<SaveStreamPort> { saveText(p: { suggestedName: string; text: string; extensions?: string[] }): Promise<boolean> }

/**
 * What the host attests about the consumer of a service call (API 1.13.0): the characters it may see and whether it is a bundled plugin; since API 1.32
 * also the registry's first-party verdict on it (`firstParty`, false for a built-in). An older host sends no `firstParty`: that counts as false.
 * Since API 1.33 also `egress`, the paths by which the consumer could send data out of the app, read from its declared manifest. It is typed
 * `unknown` here on purpose: an older or broken host may send none or a non-array, and the accept rule refuses both (service/accept.ts).
 */
export interface ServiceContext { characterIds: number[]; builtIn: boolean; firstParty?: boolean; egress?: unknown }
/**
 * The provider side of `services` (contributes.services): `handle` registers the answer to one method of one interface. `ctx` is typed as possibly
 * absent: a call without it is `bad_params`. A thrown `{ code, message }` reaches the caller for bad_params, not_found, unavailable and internal.
 */
export interface ServicesPort {
  handle(iface: string, method: string, h: (params: unknown, consumer: string, ctx: ServiceContext | undefined) => unknown): void;
}
/** The plugin's home tile (`tile.setSummary`): the host shows at most one update per 2 s and keeps the last across restarts. */
export interface TilePort { setSummary(p: { title?: string; lines?: string[]; severity?: 'normal' | 'attention' | 'alert'; badge?: string }): Promise<void> }
/** The plugin's status item (`status.set`). */
export interface StatusPort { set(p: { id: string; text: string; tooltip?: string; command?: string }): Promise<unknown> }

/**
 * What the plugin codes against: the five host namespaces, the clock and the random source. host.ts adapts the real ones; tests pass fakes.
 * `commands` and `files` are optional: a host without them (or a test) leaves the report command unanswered. `services`, `tile` and `status` are
 * optional the same way: host.ts sets each only when the host has it.
 */
export interface HostPort {
  esi: EsiPort; db: DbPort; data: DataPort; characters: CharactersPort; settings: SettingsPort; clock: Clock; rand: () => number;
  hubTable?: HubTablePort; commands?: CommandsPort; files?: FilesPort; services?: ServicesPort; tile?: TilePort; status?: StatusPort; permissions?: PermissionsPort;
}

/**
 * The market hub table, as the plugin asks for it. The production port over the host's `market.hubs` pack is `hostHubTablePort` (host.ts, API >= 1.27);
 * a host without it gets `unavailableHubTablePort`, which never calls the host. The body is the table as parsed JSON (null when the bytes are not JSON);
 * `logic/hubtable.ts` checks it in full before anything is stored. Every time is epoch ms.
 *   get()      `data.getPack({ id })`: the held copy, or a download first when the copy is past its `nextBuildAt`. `retryAt` is the held copy's, while its last download failed,
 *              or past `nextBuildAt` the host's earlier retry after the overrun the answer's `Date` shows (on `getPack` only): the runner calls again then.
 *   retryAt()  `data.packVersion({ id })`: never downloads; the retry time while the last download failed, else null ("trying again at").
 *   refresh()  `data.refreshPack({ id })`: the Refresh button only. `ok: true` means a fresh copy is held now (call `get()` for its body).
 */
export type HubTableAnswer = { ok: true; version: string; body: unknown; retryAt?: number } | { ok: false; reason: 'unavailable'; retryAt?: number };
export type HubRefreshAnswer =
  | { ok: true }
  | { ok: false; reason: 'fresh'; nextAt: number }
  | { ok: false; reason: 'retry_later'; retryAt: number }
  | { ok: false; reason: 'unavailable'; retryAt?: number };
export interface HubTablePort { get(): Promise<HubTableAnswer>; retryAt?(): Promise<number | null>; refresh?(): Promise<HubRefreshAnswer> }

/** The production port on a host without the hub pack: always unavailable, takes no host and makes no call. Test data lives under test/ and is never imported here. */
export const unavailableHubTablePort: HubTablePort = { async get() { return { ok: false, reason: 'unavailable' }; } };
