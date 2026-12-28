// The host UI side of Settings > Notifications: `toastpos.*`. Every call answers the main window only and builds its arguments from
// picked, type-checked fields. The monitors' names are display labels; nothing here logs a name.
import { coded } from '../errors';
import { monitorsView } from '../monitors.gen';
import { TOAST_CORNERS, TOAST_SCREENS, type OsSettingsData } from '../ossettings';
import type { ScreenDisplay } from '../toastanchor';
import type { Corner, HostCalls, MonitorView, Rect, ToastPosView, WindowId } from '../../shared/hostui';
import { mainOnly } from './characters';
import type { HostUiServer } from './server';

export type ToastPosDeps = {
  /** The OS settings (the three toast fields live there). */
  settings: { get(): OsSettingsData; set(p: Partial<OsSettingsData>): void; onChange(fn: (s: OsSettingsData) => void): void };
  /** The displays now, with their labels. */
  displays: () => ScreenDisplay[];
  /** Tells when the displays change (the same signal the toasts use); the handler pushes a new view. */
  onDisplays: (fn: () => void) => void;
  /** Shows the sample toast; resolves with the work area it uses once the toast is placed. */
  sample: () => Promise<Rect>;
  /** The stack moved: place the open toasts again. */
  relayout: () => void;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (m: string) => coded('bad_params', m);

/** What the Notifications page shows: the settings, the monitors and which one is chosen or missing. */
export function toastPosView(s: OsSettingsData, displays: ScreenDisplay[]): ToastPosView {
  const monitors: MonitorView[] = monitorsView(displays);
  const m = s.toastMonitor;
  const found = m ? monitors.find(v => v.id === m.id) ?? monitors.find(v => v.name === m.label && v.width === m.width && v.height === m.height) : undefined;
  return {
    screen: s.toastScreen, corner: s.toastCorner, monitors, chosen: found?.n ?? null,
    missing: s.toastScreen === 'monitor' && m !== null && !found ? { n: m.n ?? null, name: m.label } : null,
  };
}

/** Registers `toastpos.get|set|test` and pushes `toastpos.changed` on a set (any settings change) and on display changes. */
export function registerToastPos(server: HostUiServer, d: ToastPosDeps): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from) => fn(p, from));
  const view = (): ToastPosView => toastPosView(d.settings.get(), d.displays());

  reg('toastpos.get', (_p, from) => { mainOnly(from); return view(); });
  reg('toastpos.set', (p, from) => {
    mainOnly(from);
    if (!isObj(p)) throw bad('params');
    const patch: Partial<OsSettingsData> = {};
    if (p.screen !== undefined) {
      if (typeof p.screen !== 'string' || !(TOAST_SCREENS as readonly string[]).includes(p.screen)) throw bad('screen');
      patch.toastScreen = p.screen as OsSettingsData['toastScreen'];
    }
    if (p.corner !== undefined) {
      if (typeof p.corner !== 'string' || !(TOAST_CORNERS as readonly string[]).includes(p.corner)) throw bad('corner');
      patch.toastCorner = p.corner as Corner;
    }
    const monitors = monitorsView(d.displays());
    if (p.monitor !== undefined) {
      if (typeof p.monitor !== 'number' || !Number.isInteger(p.monitor)) throw bad('monitor');
      const v = monitors.find(x => x.n === p.monitor);
      if (!v) throw coded('not_found', 'monitor');
      patch.toastMonitor = { id: v.id, label: v.name, width: v.width, height: v.height, n: v.n };
    }
    // "A chosen monitor" with none picked yet starts on the primary one.
    const next = patch.toastScreen ?? d.settings.get().toastScreen;
    if (next === 'monitor' && patch.toastMonitor === undefined && d.settings.get().toastMonitor === null) {
      const v = monitors.find(x => x.primary) ?? monitors[0];
      if (v) patch.toastMonitor = { id: v.id, label: v.name, width: v.width, height: v.height, n: v.n };
    }
    d.settings.set(patch);
  });
  reg('toastpos.test', async (_p, from) => {
    mainOnly(from);
    const area = await d.sample();
    const monitors = monitorsView(d.displays());
    const on = d.displays().find(x => x.workArea === area || (x.workArea.x === area.x && x.workArea.y === area.y && x.workArea.width === area.width && x.workArea.height === area.height));
    const v = on ? monitors.find(x => x.id === on.id) : monitors.find(x => x.primary);
    return { monitor: v ? `${v.n} ${v.name}` : '', corner: d.settings.get().toastCorner };
  });

  const push = (): void => { d.relayout(); server.emit('toastpos.changed', view(), 'main'); };
  const sig = (s: OsSettingsData): string => JSON.stringify([s.toastScreen, s.toastCorner, s.toastMonitor]);
  let last = sig(d.settings.get());
  d.settings.onChange(s => { const now = sig(s); if (now !== last) { last = now; push(); } }); // another setting moved: nothing to say
  d.onDisplays(push);
}
