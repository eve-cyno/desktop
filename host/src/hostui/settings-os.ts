// The host UI side of Settings > Hotkeys and thumbnails: `os.*` and `hotkeys.*`. Every call answers the main window only and
// builds its arguments from picked, type-checked fields; unknown fields are dropped. No label, plugin name or chord reaches a log line.
import type { Rect } from '@eve-cyno/plugin-api';
import { coded } from '../errors';
import { hotkeyRows } from '../hotkeys';
import type { HotkeyInfo } from '../hotkeys';
import type { OsSettingsData } from '../ossettings';
import type { HostCalls, HotkeysView, OsView, SavedLayoutView, WindowId } from '../../shared/hostui';
import { characterKey } from '../windowsview';
import { mainOnly } from './characters';
import type { HostUiServer } from './server';

type Names = Map<string, { name: string; colorClass: string }>;

export type OsUiDeps = {
  settings: { get(): OsSettingsData; set(p: Partial<OsSettingsData>): void; onChange(fn: (s: OsSettingsData) => void): void };
  platform: NodeJS.Platform;
  hotkeys: { all(): HotkeyInfo[]; onChange(fn: () => void): void };
  /** Plugin id -> name and palette class, read when a view is built. */
  names: () => Names;
  probe: Pick<OsProbe, 'trayVisible' | 'portalVersion' | 'onChange' | 'refresh'>;
  /** Asks cynod to show the desktop portal's shortcut dialog. */
  configurePortal: () => Promise<void>;
  /** The saved thumbnail spots. Absent: no `overlays.*` calls. */
  overlays?: {
    /** The plugins granted `overlays`, in list order. */
    plugins: () => string[];
    saved: (pluginId: string) => { key: string; rect: Rect }[];
    forget: (pluginId: string, key?: string) => number;
    onChange: (fn: () => void) => void;
    /** `characterKey`'s secret, and the vault's character names: a saved key equal to a name's key for that plugin shows the name. */
    hostKey: Buffer;
    characterNames: () => string[];
  };
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (m: string) => coded('bad_params', m);
export const PORTAL_CONFIGURE_MIN = 2;
const REPROBE_MS = 1500;

export type ProbePort = { call<T>(method: string, params?: unknown): Promise<T> };

/**
 * The sidecar port the OS probe asks. While a `--test=` mode runs (a test build with a non-empty `testMode`) the test seams answer alone:
 * `trayWatcher` the tray (unknown without it) and `portalConfigure` stands for a portal of version 2 (version 0 without it), so a test
 * never reaches the owner's session bus. A product build, and a test build started without a mode, ask cynod.
 */
export function probePortFor(cynod: ProbePort, seams: { trayWatcher?: () => Promise<boolean>; portalConfigure?: () => Promise<boolean> }, testBuild: boolean, testMode: string): ProbePort {
  const seamed = testBuild && testMode !== '';
  return {
    call: <T>(method: string, params?: unknown): Promise<T> => {
      if (seamed && method === 'tray.watcher') return seams.trayWatcher ? seams.trayWatcher().then(present => ({ present }) as T) : Promise.reject(new Error('no tray seam'));
      if (seamed && method === 'hotkeys.portalInfo') return Promise.resolve({ version: seams.portalConfigure ? PORTAL_CONFIGURE_MIN : 0 } as T);
      return cynod.call<T>(method, params);
    },
  };
}

/** What cynod says about the desktop: whether a tray host is there and which version the portal's GlobalShortcuts has. Linux only. */
export class OsProbe {
  trayVisible: boolean | null = null;
  portalVersion = 0;
  private listeners: (() => void)[] = [];
  private seq = 0;

  constructor(private cynod: { call<T>(method: string, params?: unknown): Promise<T> }, private platform: NodeJS.Platform) {}

  onChange(fn: () => void): void { this.listeners.push(fn); }

  /** Asks again (at start and whenever cynod starts). Elsewhere, or when cynod does not answer, the tray is unknown and the portal has no dialog. */
  async refresh(): Promise<void> {
    if (this.platform !== 'linux') return;
    const mine = ++this.seq; // only the refresh started last may write: an older one finishing late holds an older answer
    let tray: boolean | null = null, version = 0;
    try {
      const r = await this.cynod.call<{ present?: unknown }>('tray.watcher', {});
      tray = typeof r?.present === 'boolean' ? r.present : null;
    } catch { /* unknown */ }
    try {
      const r = await this.cynod.call<{ version?: unknown }>('hotkeys.portalInfo', {});
      version = typeof r?.version === 'number' && Number.isInteger(r.version) && r.version >= 0 ? r.version : 0;
    } catch { /* no portal */ }
    if (mine !== this.seq) return;
    if (tray === this.trayVisible && version === this.portalVersion) return;
    this.trayVisible = tray; this.portalVersion = version;
    for (const f of this.listeners) f();
  }
}

export function osView(s: OsSettingsData, platform: NodeJS.Platform, probe: Pick<OsProbe, 'trayVisible' | 'portalVersion'>): OsView {
  const p: OsView['platform'] = platform === 'win32' || platform === 'darwin' ? platform : 'linux';
  return {
    closeToTray: s.closeToTray, startHidden: s.startHidden, hotkeyPath: s.hotkeyPath, extraWindowClasses: [...s.extraWindowClasses],
    platform: p, trayVisible: p === 'linux' ? probe.trayVisible : null, portalConfigure: p === 'linux' && probe.portalVersion >= PORTAL_CONFIGURE_MIN,
  };
}

/** Registers `os.get|set` and `hotkeys.list|configurePortal`; pushes `os.changed` and `hotkeys.changed` when what the page shows changed. */
export function registerOsUi(server: HostUiServer, d: OsUiDeps): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from) => fn(p, from));
  const os = (): OsView => osView(d.settings.get(), d.platform, d.probe);
  const hk = (): HotkeysView => hotkeyRows(d.hotkeys.all(), d.names());

  reg('os.get', async (_p, from) => {
    mainOnly(from);
    // A tray host may have registered since the last look (login autostart, a shell extension): ask again, but never hold the page long.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([d.probe.refresh().catch(() => {}), new Promise<void>(r => { timer = setTimeout(r, REPROBE_MS); })]);
    clearTimeout(timer);
    return os();
  });
  reg('os.set', (p, from) => {
    mainOnly(from);
    if (!isObj(p)) throw bad('params');
    const patch: Partial<OsSettingsData> = {};
    for (const k of ['closeToTray', 'startHidden'] as const) {
      if (p[k] === undefined) continue;
      if (typeof p[k] !== 'boolean') throw bad(k);
      patch[k] = p[k];
    }
    if (p.hotkeyPath !== undefined) {
      if (p.hotkeyPath !== 'auto' && p.hotkeyPath !== 'portal') throw bad('hotkeyPath'); // `x11` is never offered
      patch.hotkeyPath = p.hotkeyPath;
    }
    if (p.extraWindowClasses !== undefined) patch.extraWindowClasses = p.extraWindowClasses as string[]; // OsSettings checks the whole list
    d.settings.set(patch);
  });
  reg('hotkeys.list', (_p, from) => {
    mainOnly(from);
    if (d.platform !== 'linux' && d.platform !== 'win32') throw coded('unavailable', 'hotkeys are not available on this system');
    return hk();
  });
  reg('hotkeys.configurePortal', async (_p, from) => {
    mainOnly(from);
    if (d.platform !== 'linux' || d.probe.portalVersion < PORTAL_CONFIGURE_MIN) throw coded('unavailable', 'the desktop portal has no shortcut settings');
    await d.configurePortal();
  });
  // "Item images" (Settings > Privacy): whether the host fetches item pictures from images.evetech.net for `images.typeIcon`.
  // Its own calls, so os.set never carries it; the main window's host page only (the server refuses every other frame); a boolean only.
  reg('itemImages.get', (_p, from) => { mainOnly(from); return { on: d.settings.get().itemImages }; });
  reg('itemImages.set', (p, from) => {
    mainOnly(from);
    if (!isObj(p) || typeof p.on !== 'boolean') throw bad('on');
    d.settings.set({ itemImages: p.on });
  });

  if (d.overlays) {
    const ov = d.overlays;
    const known = (id: unknown): string => {
      if (typeof id !== 'string' || id === '') throw bad('pluginId');
      if (!d.names().has(id) || !ov.plugins().includes(id)) throw coded('not_found', 'plugin');
      return id;
    };
    const view = (): SavedLayoutView[] => {
      const names = d.names(), pilots = ov.characterNames();
      return ov.plugins().flatMap(id => {
        const n = names.get(id);
        if (!n) return [];
        const labels = new Map(pilots.map(p => [characterKey(ov.hostKey, id, p), p] as const));
        return [{
          pluginId: id, name: n.name, colorClass: n.colorClass,
          items: ov.saved(id).map(e => ({ key: e.key, label: labels.get(e.key) ?? e.key, width: e.rect.width, height: e.rect.height, x: e.rect.x, y: e.rect.y })),
        }];
      });
    };
    reg('overlays.saved', (_p, from) => { mainOnly(from); return view(); });
    reg('overlays.reset', (p, from) => {
      mainOnly(from);
      if (!isObj(p)) throw bad('params');
      const id = known(p.pluginId);
      if (p.key !== undefined && (typeof p.key !== 'string' || p.key === '')) throw bad('key');
      const n = ov.forget(id, p.key as string | undefined);
      if (n === 0 && p.key !== undefined) throw coded('not_found', 'saved spot'); // an unknown key
      console.info(`overlays: ${n} saved spot${n === 1 ? '' : 's'} forgotten`); // a count only: no plugin, key or pilot
      return { forgotten: n };
    });
    let lastOv = JSON.stringify(view());
    ov.onChange(() => { const v = view(), now = JSON.stringify(v); if (now !== lastOv) { lastOv = now; server.emit('overlays.changed', v, 'main'); } });
  }

  const osSig = (): string => JSON.stringify(os());
  let lastOs = osSig();
  const pushOs = (): void => { const now = osSig(); if (now !== lastOs) { lastOs = now; server.emit('os.changed', os(), 'main'); } };
  d.settings.onChange(pushOs);
  d.probe.onChange(pushOs);
  let lastHk = JSON.stringify(hk());
  const pushHk = (): void => { const v = hk(), now = JSON.stringify(v); if (now !== lastHk) { lastHk = now; server.emit('hotkeys.changed', v, 'main'); } };
  d.hotkeys.onChange(pushHk);
  d.settings.onChange(pushHk); // the path setting moves chords between the grab and the portal
  let lastImg = d.settings.get().itemImages;
  d.settings.onChange(s => { if (s.itemImages !== lastImg) { lastImg = s.itemImages; server.emit('itemImages.changed', { on: lastImg }, 'main'); } });
}

/** The `configurePortal` dependency over a cynod port. */
export function portalConfigurer(cynod: { call(method: string, params?: unknown): Promise<unknown> }): () => Promise<void> {
  return async () => {
    try { await cynod.call('hotkeys.portalConfigure', {}); }
    catch (e) { throw coded((e as { code?: string } | null)?.code === 'unsupported' ? 'unavailable' : 'internal', 'the desktop portal did not open its shortcut settings'); }
  };
}
