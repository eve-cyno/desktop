// Which plugin may read which host data pack (API 1.3.0, `eveCyno.data`). The manifest key `permissions.data` exists for every plugin id
// (uniform model), but parseManifest refuses it unless the id is listed here; the namespace exists only for a listed id that declares the pack.
// Pure (no Electron).
export const PACK_IDS = ['sde.universe', 'sde.types', 'market.hubs'] as const; // market.hubs (API 1.27.0): downloaded by the host (datapacks.ts DYNAMIC_PACKS)
/** A pack a manifest can declare (`permissions.data`). */
export type DeclaredPackId = typeof PACK_IDS[number];
/** A pack a plugin can read: a declared one, or one that comes with it (COMPANION_PACKS). */
export type PackId = DeclaredPackId | 'market.depth';

/** The plugin ids that may read a pack, and which; the namespace also needs the plugin built-in or the first-party exempt install (namespaces.ts, firstpartyallow.ts). Public read-only data: no consent (the hub price table too: no `network` for Assets). */
export const DATA_ALLOWLIST: ReadonlyMap<string, readonly DeclaredPackId[]> = new Map<string, readonly DeclaredPackId[]>([['dev.evecyno.map', ['sde.universe']], ['dev.evecyno.intel', ['sde.universe']], ['dev.evecyno.assets', ['sde.universe', 'sde.types', 'market.hubs']], ['dev.evecyno.industry', ['market.hubs']]]);

/** The packs a manifest declares that its id is allowed (declared ∩ allowlisted), in PACK_IDS order. */
export function allowedPacks(m: { id: string; permissions: { data?: readonly string[] } }): DeclaredPackId[] {
  const allowed = DATA_ALLOWLIST.get(m.id) ?? [];
  const declared = m.permissions.data ?? [];
  return PACK_IDS.filter(p => allowed.includes(p) && declared.includes(p));
}

/**
 * The packs no manifest declares (API 1.37.0): a plugin of `ids` reads one when it may read the declared pack `with`. A manifest that names `market.depth` is refused
 * like any unknown pack, so a plugin that wants it still loads on an older host, which answers `bad_params` for it.
 */
export const COMPANION_PACKS: ReadonlyMap<PackId, { with: DeclaredPackId; ids: readonly string[] }> = new Map<PackId, { with: DeclaredPackId; ids: readonly string[] }>([
  ['market.depth', { with: 'market.hubs', ids: ['dev.evecyno.industry'] }],
]);

export const isPackId = (v: unknown): v is PackId => typeof v === 'string' && ((PACK_IDS as readonly string[]).includes(v) || (COMPANION_PACKS as ReadonlyMap<string, unknown>).has(v));

/** Whether the plugin of manifest `m` may read pack `id`: declared and allowlisted, or the companion of such a pack. */
export function mayReadPack(m: { id: string; permissions: { data?: readonly string[] } }, id: PackId): boolean {
  const c = COMPANION_PACKS.get(id);
  return (allowedPacks(m) as readonly PackId[]).includes(c ? c.with : id) && (!c || c.ids.includes(m.id));
}
