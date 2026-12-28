// The host methods of the `data` namespace (API 1.3.0). Same rules as methods.ts: `pick` builds a fresh object from type-checked fields.
// Two locks: the dispatcher exposes the feature only to an allowlisted id that declares the pack AND comes from the built-in source or is the
// first-party exempt install (firstpartyallow.ts; namespaces.ts), and `run` checks the requested pack against the manifest again (a plugin cannot read a pack it did not declare).
import type { CallCtx, Dispatcher } from './registry';
import { fail } from './registry';
import { isPackId, mayReadPack } from '../dataallow';
import type { PackId } from '../dataallow';
import type { DataPacks } from '../datapacks';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function pickId(raw: unknown): { id: PackId } {
  if (!isObj(raw)) throw fail('bad_params', 'params must be an object');
  const id = raw.id;
  if (!isPackId(id)) throw fail('bad_params', 'id must name a data pack');
  return { id };
}

// The words of an ungranted method (registry.ts: unknown and not granted are one reply).
function allowed(ctx: CallCtx, id: PackId, method: string): void {
  if (!mayReadPack(ctx.manifest, id)) throw fail('not_permitted', method);
}

// API 1.27.0: `data.refreshPack` takes a downloaded pack only, `market.hubs` or (API 1.37.0) `market.depth` (any other id is `bad_params`), and the caller must be allowed it like getPack:
// an allowlisted plugin, built-in or the first-party exempt install (firstpartyallow.ts), that declares the pack (for `market.depth` the one it comes with, dataallow.ts), else `not_permitted` before anything is read or sent.
function pickDownloaded(raw: unknown): { id: 'market.hubs' | 'market.depth' } {
  if (!isObj(raw)) throw fail('bad_params', 'params must be an object');
  const id = raw.id;
  if (id !== 'market.hubs' && id !== 'market.depth') throw fail('bad_params', 'id must name a data pack that can be refreshed');
  return { id };
}

export function registerDataMethods(d: Dispatcher, packs: DataPacks): void {
  d.register({
    name: 'data.getPack', feature: 'data', pick: pickId,
    run: async (ctx, p) => { allowed(ctx, p.id, 'data.getPack'); return packs.get(p.id); },
  });
  d.register({
    name: 'data.packVersion', feature: 'data', pick: pickId,
    run: async (ctx, p) => { allowed(ctx, p.id, 'data.packVersion'); return packs.info(p.id); },
  });
  d.register({
    name: 'data.refreshPack', feature: 'data', pick: pickDownloaded,
    run: async (ctx, p) => { allowed(ctx, p.id, 'data.refreshPack'); return packs.refresh(p.id); },
  });
}
