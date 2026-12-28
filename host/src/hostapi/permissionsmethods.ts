// The host methods of the `permissions` namespace (API 1.17.0): what the plugin holds of its manifest's optional items, and a request
// for some of them. Same rules as methods.ts: `pick` builds a fresh object from type-checked fields and runs before any gesture check, so a bad param
// never costs a credit. Only the calling plugin's own optional items (optionalOf of its manifest) are read or asked. Who asked is the literal 'plugin',
// never a param: the prompt reads as the plugin asking, not as the user's own Privacy switch.
import { fail } from './registry';
import type { Dispatcher } from './registry';
import { grantPending, itemsIn } from '../grants';
import { exactOptional, isEmptySet, minusSet, optionalOf } from '../optional';
import type { OptionalSet } from '../optional';
import type { GestureCredits } from '../gesture';

export type PermissionsDeps = {
  /** The registry's ask (PluginRegistry.allowOptional): the optional-only prompt, then the restart of a live plugin whose grant changed. */
  allowOptional(id: string, items: OptionalSet, by: 'plugin'): Promise<'granted' | 'kept'>;
  /** Whether a permission question of the plugin is open or queued (plugins.ts: grants.grantPending, which every prompt of the plugin runs under). */
  asking(id: string): boolean;
  /** The main pages' gesture credits (OsServices.mainCredits). */
  mainCredits(): GestureCredits;
};

/**
 * The deps as the plugin host wires them (plugins.ts), in one place so the registry-level test (selftest-loader L-perm-request-*) runs the product's wiring:
 * the registry's ask, the main pages' credits, and an open question of the plugin: its grant queue (under which every permission prompt of it runs) or,
 * as a second guard, any prompt of the plugin in the host's prompt queue.
 */
export function permissionsDeps(o: {
  mainCredits: () => GestureCredits; grants: object; registry: { allowOptional(id: string, items: OptionalSet, by: 'plugin'): Promise<'granted' | 'kept'> };
  /** A prompt of the plugin on screen or queued (main.ts: the prompt queue). */
  promptOpen?: (id: string) => boolean;
}): PermissionsDeps {
  return {
    mainCredits: o.mainCredits,
    asking: id => grantPending(o.grants, id) || o.promptOpen?.(id) === true,
    allowOptional: (id, items, by) => o.registry.allowOptional(id, items, by),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const none = (raw: unknown): undefined => {
  if (raw !== undefined && raw !== null && !(isObj(raw) && Object.keys(raw).length === 0)) throw fail('bad_params', 'this method takes no params');
  return undefined;
};

export function registerPermissionsMethods(d: Dispatcher, deps: PermissionsDeps): void {
  // The items the page holds now (its grant; a change restarts the page), and every other optional item of the manifest as `declined`.
  d.register({
    name: 'permissions.get', feature: 'permissions', pick: none,
    run: async ctx => {
      const optional = optionalOf(ctx.manifest);
      const granted = itemsIn(ctx.granted, optional);
      return { granted, declined: minusSet(optional, granted) };
    },
  });

  // Main page only, one gesture per call: every refusal comes before the credit is spent (has first, consume last, as esi.setWaypoint).
  d.register({
    name: 'permissions.request', feature: 'permissions',
    pick(raw) {
      // Written exactly as permissions.get gives it: known kinds only, canonical origins, no duplicate, `notifications` only as true.
      const items = exactOptional(raw);
      if (items === null) throw fail('bad_params', 'items must be optional items written as permissions.get gives them');
      if (isEmptySet(items)) throw fail('bad_params', 'items is empty');
      return items;
    },
    async run(ctx, items) {
      const id = ctx.manifest.id;
      if ((ctx.page?.key ?? 'main') !== 'main') throw fail('not_permitted', 'permission requests belong to the main page');
      const optional = optionalOf(ctx.manifest);
      if (!isEmptySet(minusSet(items, optional))) throw fail('bad_params', 'every item must be an optional item of the manifest');
      const credits = deps.mainCredits();
      if (!credits.has(id)) throw fail('not_permitted', 'no user gesture');
      if (deps.asking(id)) throw fail('rate_limited', 'a permission question of this plugin is open');
      if (!credits.consume(id)) throw fail('not_permitted', 'no user gesture');
      if (isEmptySet(minusSet(items, itemsIn(ctx.granted, optional)))) return 'granted';
      // Called in this same tick as the checks above: the ask joins the plugin's grant queue at once, so a second call sees it (asking).
      return (await deps.allowOptional(id, items, 'plugin')) === 'granted' ? 'granted' : 'declined';
    },
  });
}
