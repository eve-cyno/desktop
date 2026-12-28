// The host methods of the `dataapi` namespace (API 1.4.0): Product A through the host. Same rules as methods.ts: `pick` builds a fresh object from
// type-checked fields (plugin input is never spread) and refuses a field it does not know. The plugin is the caller's own (ctx.manifest.id), never a
// param. The shape of the tool name and of the arguments (plain JSON, 64 KiB) is the broker's to check, in one place for every caller.
import type { DataApiBroker } from '../ai/dataapi';
import type { DatasetBroker } from '../ai/datasets';
import { fail } from './registry';
import type { Dispatcher } from './registry';
import { isObj, none, only } from './aimethods';

export function registerDataApiMethods(d: Dispatcher, b: DataApiBroker): void {
  d.register({ name: 'dataapi.tools', feature: 'dataapi', pick: none, run: ctx => b.tools(ctx.manifest.id) });
  d.register({
    name: 'dataapi.call', feature: 'dataapi',
    pick(raw) {
      const p = only(raw, ['tool', 'arguments'], 'params');
      if (typeof p.tool !== 'string') throw fail('bad_params', 'tool must be a string');
      if (!isObj(p.arguments)) throw fail('bad_params', 'arguments must be an object');
      return { tool: p.tool, arguments: p.arguments };
    },
    run: (ctx, p) => b.call(ctx.manifest.id, p.tool, p.arguments),
  });
  d.register({ name: 'dataapi.status', feature: 'dataapi', pick: none, run: async () => b.status() });
}

/**
 * `dataapi.dataset` (API 1.25.0), on the same `dataapi` feature. Its `pick` accepts `name` alone and refuses any other key with `bad_params`, like
 * every other dataapi method (the preload forwards the plugin's argument as it is): no plugin-supplied id, URL, origin, header or query can reach
 * the broker or the request. The name itself is the broker's to check (`bad_params` outside the fixed list).
 */
export function registerDatasetMethods(d: Dispatcher, b: DatasetBroker): void {
  d.register({
    name: 'dataapi.dataset', feature: 'dataapi',
    pick(raw) {
      const p = only(raw, ['name'], 'params');
      return { name: p.name };
    },
    run: (ctx, p) => b.dataset(ctx.manifest.id, p.name as string),
  });
}
