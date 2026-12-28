// The Electron side of a thumbnail slot: a host-owned, transparent WebContentsView added to the overlay window after the plugin's
// own view, so it sits on top at the slot rectangle. thumbmanager.ts holds the rules; this adapter only does what a view does.
// The view's page is eve-host://thumbs/thumb.html, served on the `thumbs` session only (hostscheme.serveThumbPages): packaged builds
// have file:// off. A page that fails to load reports `unavailable` and keeps its load error for the test hooks.
//   Linux:   the view plays a getDisplayMedia video of the window (renderer/thumb.js, mode=capture). The pixels stay in this view's
//            renderer; the plugin gets pointer events and a state, never a stream.
//   Windows: DWM paints the window into the overlay's HWND at the slot rectangle (rcSource is never set), and the transparent view
//            (mode=input) on top catches the input.
// A slot larger than its window is drawn at drawRect: the whole window at most 1:1, centred; the input area stays the whole slot.
import { WebContentsView, desktopCapturer, ipcMain, session, webContents } from 'electron';
import path from 'node:path';
import type { Rect } from '@eve-cyno/plugin-api';
import { TEST_BUILD } from './buildinfo';
import { ElectronOverlayWindow } from './overlaywin';
import { serveThumbPages } from './hostscheme';
import { afterLoad, drawBoxDip, drawRect, dwmState, loadErrorOf, onceOk, slotRectPx, thumbFileOf, thumbPageUrl, thumbPermission, windowIdOfSource } from './thumbgeom';
import type { PxBox, WinSize } from './thumbgeom';
import type { SlotSurface, SlotTestState, SurfaceFactory } from './thumbmanager';

const PARTITION = 'thumbs';
const capturing = new Map<number, number>(); // slot view webContents id -> the window id it may capture
let sink: { pointer(wcId: number, raw: unknown): void; state(wcId: number, raw: unknown): void } | null = null;

/** The `thumbs` session: the slot page's two files; display capture only for a registered slot view and only of its own window; no other permission; no network. */
const setupSession = onceOk((): void => {
  // Fails closed: the flag is set only when everything below ran (onceOk), and the scheme handler goes last, so a throw never leaves a
  // session that can load the page without the permission handlers and the egress filter.
  const ses = session.fromPartition(PARTITION);
  // Electron 45+: Chromium asks for `display-capture` with mediaTypes ['video'] before the display-media handler runs; a refusal is
  // NotAllowedError. `media` means camera or microphone only and is refused.
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    const d = details as { mediaTypes?: string[]; requestingUrl?: string };
    cb(thumbPermission(permission, wc.id, d.mediaTypes, new Set(capturing.keys()), d.requestingUrl ?? ''));
  });
  ses.setPermissionCheckHandler(() => false);
  ses.setDisplayMediaRequestHandler((req, cb) => {
    void (async () => {
      try {
        const wc = req.frame ? webContents.fromFrame(req.frame) : null;
        const windowId = wc ? capturing.get(wc.id) : undefined;
        if (windowId === undefined) return cb({});
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
        const s = sources.find(x => windowIdOfSource(x.id) === windowId);
        if (s) cb({ video: s }); else cb({});
      } catch {
        cb({});
      }
    })();
  });
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => cb({ cancel: thumbFileOf(d.method, d.url) === null }));
  serveThumbPages(ses, path.join(__dirname, 'renderer'));
});

/** Routes the slot views' IPC to the manager. The manager accepts a message only from a registered view's id. */
export function installThumbIpc(m: { pointer(wcId: number, raw: unknown): void; state(wcId: number, raw: unknown): void }): void {
  sink = m;
  ipcMain.removeAllListeners('thumb:pointer');
  ipcMain.removeAllListeners('thumb:state');
  ipcMain.on('thumb:pointer', (e, raw) => m.pointer(e.sender.id, raw));
  ipcMain.on('thumb:state', (e, raw) => m.state(e.sender.id, raw));
}

type Opts = { overlay: unknown; windowId: number; rect: Rect; opacity: number; fps: number; size: WinSize | null; onGesture: () => void };

class ElectronSlotSurface implements SlotSurface {
  readonly wcId: number;
  private view: WebContentsView;
  private win: ElectronOverlayWindow;
  private ready: Promise<string | null>; // the load error, or null once the page has loaded
  private dwm: bigint | null = null;
  private closed = false;
  private failed = false;
  private size: WinSize | null;
  readonly usesDwm = process.platform === 'win32';

  constructor(private o: Opts) {
    if (!(o.overlay instanceof ElectronOverlayWindow)) throw new Error('not an Electron overlay window');
    this.size = o.size && { ...o.size };
    setupSession();
    this.win = o.overlay;
    this.view = new WebContentsView({ webPreferences: {
      partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false,
      preload: path.join(__dirname, 'preload-thumb.js'),
    } });
    this.view.setBackgroundColor('#00000000');
    this.win.addView(this.view); // added after the plugin's page view: on top of it
    this.view.setBounds({ ...o.rect });
    const wc = this.view.webContents;
    this.wcId = wc.id;
    capturing.set(this.wcId, o.windowId);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', ev => ev.preventDefault());
    // The view's own sight of a real mouse press: the manager credits the pointer message of that press (one press, one credit).
    wc.on('input-event', (_ev, input) => { if (input.type === 'mouseDown') o.onGesture(); });
    // A crashed slot view cannot show anything: the plugin hears `unavailable` and can `update` the slot to start a new view.
    wc.on('render-process-gone', () => { if (!this.closed) this.report('unavailable'); });
    this.ready = loadErrorOf(wc.loadURL(thumbPageUrl(process.platform === 'win32' ? 'input' : 'capture')));
    void this.ready.then(err => {
      if (err === null || this.closed) return; // a slot closed while its page loaded aborts that load: nothing to report
      console.log(`thumbnail slot page failed to load: ${err}`); // a Chromium error code only
      this.report('unavailable');
    });
    if (this.size) this.applyDraw();
    if (TEST_BUILD) {
      // A page that did not load fails these with its load error, never with a script error from an error page.
      this.testState = () => afterLoad(this.ready, () => wc.executeJavaScript('thumbTestState()') as Promise<SlotTestState>);
      this.testEndTrack = () => afterLoad(this.ready, async () => (await wc.executeJavaScript('thumbTestEndTrack()')) === true);
    }
  }

  testState?: () => Promise<SlotTestState>;
  testEndTrack?: () => Promise<boolean>;

  private report(state: 'live' | 'unavailable'): void { sink?.state(this.wcId, state); }

  /** Runs `js` in the slot's page once it has loaded. Not awaited by anything else: a pending capture request must not block a stop. */
  private js(js: string): void {
    void this.ready.then(err => {
      const wc = this.view.webContents;
      if (err !== null || this.closed || wc.isDestroyed()) return;
      return wc.executeJavaScript(js, true).catch(() => undefined);
    });
  }

  setBounds(r: Rect): void {
    this.o.rect = { ...r };
    if (this.closed) return;
    this.view.setBounds({ ...r });
    this.applyDraw();
  }

  setWindowSize(size: WinSize | null): void {
    this.size = size && { ...size };
    if (!this.closed) this.applyDraw();
  }

  /** Where the window is drawn, in physical pixels of the overlay: the clamp, else the whole slot. Computed at the current scale. */
  private dest(): PxBox {
    const scale = this.win.scaleFactor();
    return (this.size && drawRect(this.o.rect, scale, this.size)) ?? slotRectPx(this.o.rect, scale);
  }

  /** Windows: the DWM rectangle; Linux: the video's box in the slot page (CSS px, relative to the slot). */
  private applyDraw(): void {
    if (process.platform === 'win32') return this.dwmMove();
    const b = this.size ? drawBoxDip(this.o.rect, this.win.scaleFactor(), this.size) : null;
    this.js(`setDraw(${JSON.stringify(b)})`); // numbers only
  }

  setOpacity(o: number): void {
    this.o.opacity = o;
    this.js(`setOpacity(${o})`);
    this.dwmMove();
  }

  setFps(f: number): void { this.o.fps = f; this.js(`setFps(${f})`); }

  start(): void {
    if (this.closed) return;
    if (process.platform === 'win32') return this.dwmStart();
    this.js(`startThumb(${this.o.fps}, ${this.o.opacity})`);
  }

  stop(): void {
    if (process.platform === 'win32') return this.dwmStop();
    this.js('stopThumb()'); // every track is stopped
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    capturing.delete(this.wcId);
    this.dwmStop();
    const wc = this.view.webContents;
    try { this.win.base.contentView.removeChildView(this.view); } catch { /* the window is closing */ }
    if (!wc.isDestroyed()) wc.close();
  }

  // ---- Windows: DWM ---------------------------------------------------------------------------------------------------------------

  private dwmStart(): void {
    if (this.dwm !== null || this.closed) return;
    try {
      const w32 = require('./win32') as typeof import('./win32');
      this.dwm = w32.dwmShow(w32.hwndOf(this.win.handle()), w32.hwndFromId(this.o.windowId), this.dest(), Math.round(this.o.opacity * 255));
      this.failed = false;
      // The page's load decides: a failed load was already reported `unavailable` by the constructor.
      void this.ready.then(err => { if (!this.closed && this.dwm !== null) this.report(dwmState(err)); });
    } catch (e) {
      if (!this.failed) console.log(`DWM thumbnail failed for window ${this.o.windowId}: ${(e as Error).message}`); // ids only
      this.failed = true;
      this.report('unavailable');
    }
  }

  private dwmMove(): void {
    if (this.dwm === null) return;
    try {
      const w32 = require('./win32') as typeof import('./win32');
      w32.dwmMove(this.dwm, this.dest(), Math.round(this.o.opacity * 255));
    } catch (e) {
      console.log(`DWM thumbnail move failed for window ${this.o.windowId}: ${(e as Error).message}`);
    }
  }

  private dwmStop(): void {
    if (this.dwm === null) return;
    const id = this.dwm;
    this.dwm = null;
    try { (require('./win32') as typeof import('./win32')).dwmHide(id); } catch { /* the window or the thumbnail is already gone */ }
  }
}

export const electronSurfaceFactory: SurfaceFactory = o => new ElectronSlotSurface(o);
