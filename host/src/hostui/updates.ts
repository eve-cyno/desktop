// The host UI side of Settings > Updates for the app: `updates.*` and the `updates.app.changed` event.
// Every call answers the main window only and takes one picked, type-checked field at most (`bad_params`). `updates.setAuto` and
// `updates.setCheck` with `on: true` need the user's gesture (as market.setAutoPlugins). `updates.restartNow` also needs
// the user's gesture, and quits (main.ts passes the same quitApp as the tray's Quit) only when the updater says the install will run.
// `updates.downloadNow` starts a download, so it needs the user's gesture too; it reads no field: the updater
// downloads the release it holds, never a version the page names.
// Nothing here logs: the view holds versions, a kind, two switches and the state, no path or URL.
import { coded } from '../errors';
import type { AppUpdateView as PageAppUpdateView, HostCalls, WindowId } from '../../shared/hostui';
import type { UpdateState, Updater } from '../updater/updater';
import { mainOnly } from './characters';
import type { CallMeta, HostUiServer } from './server';

export type AppUpdateView = ReturnType<Updater['info']> & { state: UpdateState; channel: 'stable' };
// shared/hostui.d.ts holds the page's copy of this type (it cannot import main-process code): the build stops when the two drift apart.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const viewTypesAgree: Same<AppUpdateView, PageAppUpdateView> = true;
void viewTypesAgree;

export type UpdatesUiDeps = {
  /** The app updater; null when this start runs none (a --test= mode): every call then answers `unavailable`. */
  updater: Pick<Updater, 'state' | 'info' | 'onChange' | 'checkNow' | 'downloadNow' | 'setAuto' | 'setCheck' | 'restartNow'> | null;
  /** The app's one quit path (main.ts: quitApp, as the tray's Quit). */
  quit: () => void;
};
type UpdaterPart = NonNullable<UpdatesUiDeps['updater']>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const pickOn = (p: unknown): boolean => {
  if (!isObj(p) || typeof p.on !== 'boolean') throw coded('bad_params', 'on');
  return p.on;
};

/** Registers the `updates.*` calls; pushes `updates.app.changed` to the main window whenever the view changed. */
export function registerUpdatesUi(server: HostUiServer, d: UpdatesUiDeps): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId, meta: CallMeta) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from, _wc, meta) => fn(p, from, meta));
  const u = d.updater;
  const need = (): UpdaterPart => { if (!u) throw coded('unavailable', 'the app updater does not run in this start'); return u; };
  const view = (x: UpdaterPart): AppUpdateView => ({ ...x.info(), state: x.state(), channel: 'stable' });
  let last = '';
  const push = (): void => {
    if (!u) return;
    const v = view(u), now = JSON.stringify(v);
    if (now !== last) { last = now; server.emit('updates.app.changed', v, 'main'); }
  };

  reg('updates.app', (_p, from) => { mainOnly(from); return view(need()); });
  reg('updates.checkNow', async (_p, from) => { mainOnly(from); const x = need(); await x.checkNow(); return view(x); });
  // As market.setAutoPlugins: ON needs the user's gesture (it starts downloads or requests); OFF needs none. The page's
  // switches call these from a click or a key, so it always has one.
  const onNeedsGesture = (on: boolean, meta: CallMeta, what: string): void => { if (on && !meta.gesture) throw coded('not_permitted', `turning ${what} on needs a user gesture`); };
  reg('updates.setAuto', (p, from, meta) => { mainOnly(from); const on = pickOn(p); onNeedsGesture(on, meta, 'automatic updates'); need().setAuto(on); push(); });
  reg('updates.setCheck', (p, from, meta) => { mainOnly(from); const on = pickOn(p); onNeedsGesture(on, meta, 'update checks'); need().setCheck(on); push(); });
  reg('updates.downloadNow', async (_p, from, meta) => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'Download now needs a user gesture');
    const x = need();
    await x.downloadNow(); // outside `available` (or with checks off) it changes nothing: the view comes back as it is
    return view(x);
  });
  reg('updates.restartNow', async (_p, from, meta) => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'Restart now needs a user gesture');
    const restarting = await need().restartNow();
    if (restarting) d.quit(); // the install at quit runs and starts the new version; with nothing ready the app stays
    return { restarting };
  });
  u?.onChange(() => push());
}
