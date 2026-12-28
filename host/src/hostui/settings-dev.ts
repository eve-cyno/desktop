// The host UI side of Settings > Plugins > Developer: `dev.state`, `dev.setOn`, `dev.pickFolder` and `dev.reload` answer the main
// window only, and `dev.changed` goes to the main window. These are host page calls: the plugin API has no `dev.*` method. The folder path
// goes to the page only; no path reaches a log line.
import { coded } from '../errors';
import type { DevPluginLoader } from '../devfolder';
import type { HostCalls, WindowId } from '../../shared/hostui';
import { mainOnly } from './characters';
import type { CallMeta, HostUiServer } from './server';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Registers the Developer calls; pushes `dev.changed` when the view changed. */
export function registerDevUi(server: HostUiServer, dev: Pick<DevPluginLoader, 'view' | 'setOn' | 'pickFolder' | 'reloadNow' | 'onChange'>): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId, meta: CallMeta) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from, _wc, meta) => fn(p, from, meta));
  // A call that turns the loader on, opens the folder picker or reloads (loads code) needs the user's gesture; turning off needs none.
  const gesture = (meta: CallMeta, what: string): void => { if (!meta.gesture) throw coded('not_permitted', `${what} needs a user gesture`); };

  reg('dev.state', (_p, from) => { mainOnly(from); return dev.view(); });
  reg('dev.setOn', (p, from, meta) => {
    mainOnly(from);
    const on = isObj(p) ? p.on : undefined;
    if (typeof on !== 'boolean') throw coded('bad_params', 'on');
    if (on) gesture(meta, 'Turning developer mode on');
    return dev.setOn(on);
  });
  reg('dev.pickFolder', (_p, from, meta) => { mainOnly(from); gesture(meta, 'Choosing a folder'); return dev.pickFolder(); });
  reg('dev.reload', (_p, from, meta) => { mainOnly(from); gesture(meta, 'Reloading the plugin'); return dev.reloadNow(); });

  let last = JSON.stringify(dev.view());
  dev.onChange(() => { const v = dev.view(), now = JSON.stringify(v); if (now !== last) { last = now; server.emit('dev.changed', v, 'main'); } });
}
