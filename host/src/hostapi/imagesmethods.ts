// The host method of the `images` namespace (API 1.34.0): `images.typeIcon` gives an item picture by type id as a data: URL, or null.
// Every plugin has the namespace (namespaces.ts ALWAYS_GRANTED): the host alone talks to images.evetech.net, for a published type id only, and only
// while the user's global "Item images" switch (os-settings.json `itemImages`, default on) is on; off, a picture already saved is still served and
// no request is made (typeicons.ts). The switch itself is a host UI call (hostui/settings-os.ts), never a plugin method.
import type { Dispatcher } from './registry';
import { TypeIcons, parseTypeIconParams, typeIdsFromPack } from '../typeicons';
import type { TypeIconDeps } from '../typeicons';

/** What answers `images.typeIcon`: TypeIcons, or a fake in the selftests. */
export type TypeIconSource = { get(pluginId: string, params: unknown): Promise<string | null> };

/** `icons` null (a host built without the fetcher deps): every call answers null. The host passes the caller's own id, never a parameter. */
export function registerImagesMethods(d: Dispatcher, icons: TypeIconSource | null): void {
  d.register({
    name: 'images.typeIcon', feature: 'images', pick: parseTypeIconParams,
    run: async (ctx, p) => (icons ? await icons.get(ctx.manifest.id, p) : null),
  });
}

/** TypeIcons on the host's own data: the type ids of the verified `sde.types` pack, and the "Item images" switch read at every call. */
export function wireTypeIcons(base: Omit<TypeIconDeps, 'typeIds' | 'enabled'>, packs: { get(id: 'sde.types'): Promise<{ bytes: Uint8Array }> },
  settings: { get(): { itemImages: boolean } }): TypeIcons {
  return new TypeIcons({ ...base, typeIds: typeIdsFromPack(() => packs.get('sde.types')), enabled: () => settings.get().itemImages });
}
