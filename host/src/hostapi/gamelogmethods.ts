// The host methods of the `gamelog` namespace (API 1.2.0). Same rules as methods.ts: `pick` builds a fresh object from type-checked fields.
// The page of the call is the caller's own (ctx.page), never a param; the grant, the manifest and the key come from the call, never the plugin.
import type { GameEventFamily } from '@eve-cyno/plugin-api';
import { GAME_EVENT_FAMILIES } from '../grants';
import type { CallCtx, Dispatcher } from './registry';
import { fail } from './registry';
import type { GamelogHub } from '../gamelog';
import { allows } from './methods';
import { provides } from './osmethods';
import { canSendOut } from '../windowsview';

const FAMILIES = GAME_EVENT_FAMILIES;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const none = (): Record<string, never> => ({});

/** `begin` lets `subscribe` see that its page went away while it waited for the tail (as `logs.subscribe`). */
export function registerGamelogMethods(d: Dispatcher, hub: GamelogHub, begin: (pluginId: string, pageId: string) => { stale(): boolean }): void {
  d.register({
    name: 'gamelog.subscribe', feature: 'gamelog',
    pick(raw) {
      if (!isObj(raw)) throw fail('bad_params', 'params must be an object');
      const f = raw.families;
      if (!Array.isArray(f) || f.length < 1 || f.length > FAMILIES.length) throw fail('bad_params', 'families must list 1 to 4 families');
      const families: GameEventFamily[] = [];
      for (const x of f as unknown[]) {
        const fam = FAMILIES.find(k => k === x);
        if (fam === undefined) throw fail('bad_params', 'unknown family');
        if (families.includes(fam)) throw fail('bad_params', 'families must be distinct');
        families.push(fam);
      }
      const r = raw.replay;
      if (r !== undefined && r !== 'none' && r !== 'session') throw fail('bad_params', 'replay must be "none" or "session"');
      const replay: 'none' | 'session' = r === 'session' ? 'session' : 'none';
      return { families, replay };
    },
    async run(ctx, p) {
      // A family the grant does not list is answered exactly like an unknown method.
      if (!p.families.every(f => ctx.granted.gameEvents.includes(f))) throw fail('not_permitted', 'gamelog.subscribe');
      const page = `${ctx.manifest.id}#${ctx.page?.key ?? 'main'}`;
      const live = begin(ctx.manifest.id, page);
      // sendsOut is a getter the hub reads for every event and fails closed on: defense in depth. ctx.granted is the page's own fixed copy;
      // every grant change reloads the plugin (loader revoke/allow -> restart -> runtime.stop -> gamelog.forget -> batcher.stop drops
      // pending batches), which ends this subscription.
      return hub.subscribe({
        page, pluginId: ctx.manifest.id, sendsOut: () => canSendOut(ctx.granted, provides(ctx)), allows: allows(ctx), emit: ctx.emit,
        stale: () => live.stale(),
      }, p);
    },
  });
  d.register({ name: 'gamelog.characters', feature: 'gamelog', pick: none, run: (ctx: CallCtx) => hub.characters(ctx.manifest.id, allows(ctx)) });
}
