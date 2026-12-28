// The host methods of the `chat` namespace (API 1.5.0). The picks and the page of a call are the host's, never a param. `chat.channels` answers the
// plugin's picks: the names cynod has seen are for the host's picker only.
import type { CallCtx, Dispatcher } from './registry';
import type { ChannelPicker, ChatHub } from '../chat';
import { provides } from './osmethods';
import { canSendOut } from '../windowsview';

const none = (): Record<string, never> => ({});

const pageOf = (ctx: CallCtx): 'main' | 'overlay' => ((ctx.page?.key ?? 'main') === 'main' ? 'main' : 'overlay');

/**
 * `builtIn` is PluginHost.isBuiltIn; `firstPartyExempt` the registry's first-party verdict from the install record
 * (firstpartyallow.ts), its own input. The access rule is read again for every batch (`ChatHub`), and the hub fails closed on it.
 */
export function registerChatMethods(d: Dispatcher, hub: ChatHub, picks: (pluginId: string) => string[], builtIn: (pluginId: string) => boolean, picker: ChannelPicker,
  firstPartyExempt: (pluginId: string) => boolean = () => false): void {
  d.register({ name: 'chat.channels', feature: 'chat', pick: none, run: async (ctx: CallCtx) => [...picks(ctx.manifest.id)] });
  d.register({ name: 'chat.state', feature: 'chat', pick: none, run: (ctx: CallCtx) => hub.state(ctx.manifest.id) });
  d.register({ name: 'chat.pickChannels', feature: 'chat', pick: none, run: (ctx: CallCtx) => picker.pick(ctx.manifest.id, pageOf(ctx)) });
  d.register({
    name: 'chat.subscribe', feature: 'chat', pick: none,
    async run(ctx: CallCtx) {
      const id = ctx.manifest.id;
      await hub.subscribe(`${id}#${ctx.page?.key ?? 'main'}`, id, ctx.emit, () => builtIn(id) === true || firstPartyExempt(id) === true || canSendOut(ctx.granted, provides(ctx)) === false);
      return true as const;
    },
  });
}
