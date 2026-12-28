// Node-only self-test of the thumbnail slot rules (no Electron): geometry, the permission rule, and the manager with a fake surface,
// fake windows, a fake overlay lookup and a fake clock.
// node dist/selftest-thumbnails.js
import fs from 'node:fs';
import path from 'node:path';
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import { GestureCredits } from './gesture';
import { serveHostPages, serveThumbPages, thumbHandler } from './hostscheme';
import { MAX_SLOTS, THUMB_CSP, afterLoad, checkSlotRect, drawRect, dwmState, isThumbPage, loadErrorOf, onceOk, slotRectPx, thumbFileOf, thumbPageUrl, thumbPermission, windowIdOfSource } from './thumbgeom';
import { REATTACH_DEBOUNCE_MS, REATTACH_MAX_MS, ThumbnailManager, reattachTrigger } from './thumbmanager';
import type { SlotSurface, SurfaceFactory } from './thumbmanager';
import type { Snapshot, SnapWindow } from './windowsview';
import { selftest } from './selfcheck';

const suite = selftest('thumbnails');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);
const code = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'other'; } };

const OV = { width: 384, height: 216 };
const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const win = (id: number): SnapWindow => ({ id, kind: 'client', title: '', character: '', x: 0, y: 0, w: 1600, h: 900, minimized: false });

class FakeSurface implements SlotSurface {
  calls: string[] = [];
  closed = false;
  /** The window size the surface draws against, as the manager last gave it. */
  size: { w: number; h: number } | null = null;
  constructor(public wcId: number, public o: { windowId: number; rect: Rect; opacity: number; fps: number }, public press: () => void = () => undefined, public usesDwm = false) {}
  setWindowSize(s: { w: number; h: number } | null) { this.calls.push('setWindowSize'); this.size = s && { ...s }; }
  setBounds(r: Rect) { this.calls.push('setBounds'); this.o.rect = r; }
  setOpacity(o: number) { this.calls.push('setOpacity'); this.o.opacity = o; }
  setFps(f: number) { this.calls.push('setFps'); this.o.fps = f; }
  start() { this.calls.push('start'); this.onStart?.(); }
  onStart: (() => void) | null = null;
  stop() { this.calls.push('stop'); }
  close() { this.calls.push('close'); this.closed = true; }
  n(c: string) { return this.calls.filter(x => x === c).length; }
}

const DISP: DisplayInfo = { id: 1, bounds: R(0, 0, 1920, 1080), workArea: R(0, 0, 1920, 1040), scaleFactor: 1, primary: true };

function rig(opts: { windows?: number[]; owner?: string; shown?: boolean; deferred?: boolean; scale?: number; winSize?: { w: number; h: number; cw?: number; ch?: number; minimized?: boolean }; dwm?: boolean } = {}) {
  let t = 0;
  const surfaces: FakeSurface[] = [];
  let wc = 100;
  const ctl = { fail: false, startFails: new Set<number>() }; // startFails: window ids whose new surfaces report unavailable when started (a failed DWM registration)
  const factory: SurfaceFactory = o => {
    if (ctl.fail) throw new Error('no view');
    const s = new FakeSurface(++wc, { windowId: o.windowId, rect: o.rect, opacity: o.opacity, fps: o.fps }, o.onGesture, opts.dwm === true);
    s.size = o.size ? { ...o.size } : null;
    if (ctl.startFails.has(o.windowId)) s.onStart = () => m.state(s.wcId, 'unavailable');
    surfaces.push(s);
    return s;
  };
  const timers: { at: number; fn: () => void }[] = [];
  const schedule = (fn: () => void, ms: number) => { const e = { at: t + ms, fn }; timers.push(e); return () => { const i = timers.indexOf(e); if (i >= 0) timers.splice(i, 1); }; };
  const later: (() => void)[] = [];
  const defer = (fn: () => void) => { if (opts.deferred) later.push(fn); else fn(); };
  const sized = (id: number): SnapWindow => ({ ...win(id), ...(opts.winSize ?? {}) });
  let snap: Snapshot = { windows: (opts.windows ?? [11, 22]).map(sized), active: 0 };
  const subs = new Set<(s: Snapshot) => void>();
  const windows = {
    latest: () => snap,
    addInternal: (fn: (s: Snapshot) => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
  };
  const ovBounds: Record<number, Rect> = { 1: R(0, 0, OV.width, OV.height), 2: R(0, 0, OV.width, OV.height) };
  const shownDisplays = { v: [DISP] };
  const overlays = {
    windowOf: (id: number) => (id === 1 || id === 2 ? { getBounds: () => ovBounds[id], scaleFactor: () => opts.scale ?? shownDisplays.v[0]?.scaleFactor ?? 1 } : undefined),
    ownerOf: (id: number) => (id === 1 ? (opts.owner ?? 'p1') : id === 2 ? 'p2' : undefined),
    isShown: () => opts.shown !== false,
  };
  const credits = new GestureCredits(() => t);
  const m = new ThumbnailManager({ factory, overlays: overlays as never, windows, credits, displays: () => shownDisplays.v, now: () => t, schedule, defer });
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const emit = (event: string, data: unknown) => { events.push({ event, data: data as Record<string, unknown> }); };
  const give = (windowsNow: number[]) => { snap = { windows: windowsNow.map(sized), active: 0 }; for (const f of [...subs]) f(snap); };
  const giveWins = (ws: SnapWindow[]) => { snap = { windows: ws, active: 0 }; for (const f of [...subs]) f(snap); };
  const attach = (o: Partial<{ overlayId: number; windowId: number; rect: Rect; opacity: number; fps: number }> = {}, plugin = 'p1', page = 'p1#main') =>
    m.attach(plugin, page, emit, { overlayId: 1, windowId: 11, rect: R(2, 2, 380, 194), ...o });
  // Advances the fake clock 1 ms at a time and runs the timers that fall due.
  const advance = (ms: number) => {
    for (let i = 0; i < ms; i++) {
      t += 1;
      for (const e of timers.filter(x => x.at <= t)) { timers.splice(timers.indexOf(e), 1); e.fn(); }
    }
  };
  const flush = () => { while (later.length) later.shift()!(); };
  const setSnap = (s: Snapshot) => { snap = s; };
  const states = () => events.filter(e => e.event === 'thumbnail.state').map(e => e.data);
  return { m, setSnap, ovBounds, shownDisplays, surfaces, events, states, give, giveWins, attach, credits, subs, advance, flush, ctl, now: () => t };
}

async function main() {
  // ---- geometry ---------------------------------------------------------------------------------------------------------------
  {
    const c = async (r: unknown) => code(() => checkSlotRect(r, OV));
    check('T-rect-bounds', await c(R(0, 0, 400, 100)) === 'bad_params' && await c(R(-1, 0, 100, 100)) === 'bad_params' && await c(R(0, 0, 15, 9)) === 'bad_params' &&
      await c(R(0, 0, 16, 8)) === 'bad_params' && await c(R(0, 0, 16, 9)) === 'ok' && await c(R(0, 0, 384, 216)) === 'ok' && await c(R(1, 0, 384, 216)) === 'bad_params' &&
      await c(null) === 'bad_params' && await c({ x: 'a', y: 0, width: 50, height: 50 }) === 'bad_params' && await c({ x: NaN, y: 0, width: 50, height: 50 }) === 'bad_params');
    check('T-rect-scale', j(slotRectPx(R(2, 2, 380, 196), 1.25)) === j({ left: 3, top: 3, right: 478, bottom: 248 }), j(slotRectPx(R(2, 2, 380, 196), 1.25)));
    check('T-source-id', windowIdOfSource('window:12345:0') === 12345 && windowIdOfSource('screen:0:0') === null && windowIdOfSource('window:x:0') === null &&
      windowIdOfSource('xwindow:12:0') === null && windowIdOfSource('') === null);
    const slots = new Set([7]);
    const U = 'eve-host://thumbs/thumb.html?mode=capture';
    // Electron 45: screen capture asks for `display-capture` with mediaTypes exactly ['video']; `media` means camera or microphone only.
    const V = ['video'];
    check('T-perm', thumbPermission('display-capture', 7, V, slots, U) === true && thumbPermission('media', 7, [], slots, U) === false &&
      thumbPermission('media', 7, V, slots, U) === false && thumbPermission('media', 7, ['audio'], slots, U) === false &&
      thumbPermission('display-capture', 7, ['audio'], slots, U) === false && thumbPermission('display-capture', 7, ['video', 'audio'], slots, U) === false &&
      thumbPermission('display-capture', 7, ['audio', 'video'], slots, U) === false && thumbPermission('display-capture', 7, ['video', 'video'], slots, U) === false &&
      thumbPermission('display-capture', 7, [], slots, U) === false && thumbPermission('display-capture', 7, undefined as never, slots, U) === false &&
      thumbPermission('display-capture', 7, 'video' as never, slots, U) === false && thumbPermission('display-capture', 8, V, slots, U) === false &&
      thumbPermission('display-capture', 7, V, [7], U) === true && thumbPermission('display-capture', 8, V, [7], U) === false &&
      thumbPermission('notifications', 7, V, slots, U) === false && thumbPermission('notifications', 7, [], slots, U) === false);
    check('T-perm-url', thumbPermission('display-capture', 7, V, slots, 'https://example.com/renderer/thumb.html') === false &&
      thumbPermission('display-capture', 7, V, slots, 'eve-host://thumbs/other.html') === false && thumbPermission('display-capture', 7, V, slots, '') === false &&
      thumbPermission('display-capture', 7, V, slots, 'file:///opt/app/dist/renderer/thumb.html?mode=capture') === false && // packaged builds have file:// off
      thumbPermission('display-capture', 7, V, slots, 'eve-host://app/thumb.html?mode=capture') === false && // a host page is never a slot page
      thumbPermission('display-capture', 7, V, slots, thumbPageUrl('input')) === true && thumbPermission('display-capture', 7, V, slots, 'eve-host://thumbs/thumb.html') === false &&
      thumbPermission('display-capture', 7, V, slots, 'eve-host://thumbs/thumb.html?mode=capture&x=1') === false);
    check('T-is-thumb-page', isThumbPage(thumbPageUrl('capture')) && isThumbPage(thumbPageUrl('input')) && !isThumbPage('eve-host://thumbs/thumb.html') &&
      !isThumbPage('eve-host://thumbs/thumb.html?mode=capture&x=1') && !isThumbPage('eve-host://thumbs/thumb.html?mode=other') && !isThumbPage('eve-host://thumbs/thumb.html?') &&
      !isThumbPage('eve-host://thumbs/thumb.html#x') && !isThumbPage('eve-host://thumbs/thumb.js') && !isThumbPage(undefined));
    // The session setup counts as done only after it succeeded; a throw propagates and the next call runs the whole setup again.
    let runs = 0, boom = true;
    const setup = onceOk(() => { runs++; if (boom) throw new Error('setup'); });
    const first = await code(() => setup());
    boom = false;
    setup(); setup();
    check('T-session-fails-closed', first === 'other' && runs === 2, `first=${first} runs=${runs}`);
    // A Windows slot is `live` only when its input page loaded.
    check('T-dwm-state', dwmState(null) === 'live' && dwmState('ERR_FILE_NOT_FOUND') === 'unavailable' && dwmState('ERR_LOAD') === 'unavailable');
  }

  // ---- the slot page's scheme (eve-host://thumbs, the `thumbs` session only) -------------------------------------------------
  {
    const root = path.join(__dirname, 'renderer'); // dist/renderer: thumb.html, thumb.js, host/
    const reads: string[] = [];
    const h = thumbHandler(root, async f => { reads.push(f); return fs.promises.readFile(f); });
    const get = (url: string, method = 'GET') => h(new Request(url, method === 'POST' || method === 'PUT' ? { method, body: 'x' } : { method }));
    const page = await get(thumbPageUrl('capture')), js = await get('eve-host://thumbs/thumb.js'), inp = await get(thumbPageUrl('input'));
    const pageBody = Buffer.from(await page.arrayBuffer()).toString('utf8');
    check('T-scheme-serves', page.status === 200 && inp.status === 200 && js.status === 200 &&
      page.headers.get('content-type') === 'text/html; charset=utf-8' && js.headers.get('content-type') === 'text/javascript; charset=utf-8' &&
      page.headers.get('content-security-policy') === THUMB_CSP && page.headers.get('x-content-type-options') === 'nosniff' &&
      pageBody === fs.readFileSync(path.join(root, 'thumb.html'), 'utf8') && reads.length === 3 && reads.every(f => path.dirname(f) === root),
      `${page.status} ${js.status} ${inp.status} ${j(reads.map(f => path.basename(f)))}`);
    // The page's own meta CSP is the header's string: one policy, no network.
    check('T-scheme-csp', pageBody.includes(`content="${THUMB_CSP}"`) && !/connect-src|https?:/.test(THUMB_CSP));
    reads.length = 0;
    const bad = [
      'eve-host://thumbs/thumb.html', 'eve-host://thumbs/thumb.html?mode=other', 'eve-host://thumbs/thumb.html?mode=capture&x=1',
      'eve-host://thumbs/thumb.js?mode=capture', 'eve-host://thumbs/', 'eve-host://thumbs/tray.png', 'eve-host://thumbs/host/index.html',
      'eve-host://thumbs/../host/index.html', 'eve-host://thumbs/%2e%2e/host/index.html', 'eve-host://thumbs/..%2fhost%2findex.html',
      'eve-host://thumbs/%2e%2e%2f%2e%2e%2fpackage.json', 'eve-host://thumbs/..%5c..%5cpackage.json', 'eve-host://thumbs/thumb%2ejs',
      'eve-host://thumbs/thumb.js%00', 'eve-host://thumbs//thumb.js', 'eve-host://thumbs/THUMB.JS', 'eve-host://thumbs/preload-thumb.js',
      'eve-host://thumbs:1/thumb.js', 'eve-host://THUMBS/thumb.js', 'eve-host://app/thumb.js', 'eve-host://app/index.html',
      'eve-host://thumbs.example/thumb.js', 'eve-plugin://thumbs/thumb.js', 'file:///etc/passwd', `file://${root}/thumb.js`,
    ];
    const badStatus = await Promise.all(bad.map(async u => (await get(u)).status));
    const methods = ['HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'];
    const methodStatus = await Promise.all(methods.map(async m => (await get(thumbPageUrl('capture'), m)).status));
    check('T-scheme-refuses', badStatus.every(st => st === 404) && methodStatus.every(st => st === 405) && reads.length === 0 &&
      thumbFileOf('GET', 'eve-host://u@thumbs/thumb.js') === null && thumbFileOf('GET', 'eve-host://thumbs/thumb.js') === 'thumb.js' &&
      thumbFileOf('get', 'eve-host://thumbs/thumb.js') === null, `${j(badStatus)} ${j(methodStatus)} reads=${reads.length}`);
    // A read that fails is a 404, never the error text.
    const broken = await thumbHandler(root, async () => { throw new Error('/secret/path'); })(new Request('eve-host://thumbs/thumb.js'));
    check('T-scheme-read-fails', broken.status === 404 && (await broken.text()) === '');
    // Registration: the thumb handler goes on the session it is given, never on the default session's protocol; the default session's
    // handler is the host-page one as before (it serves eve-host://app/ from renderer/host and refuses the `thumbs` host and the slot files).
    const defaultProto: { scheme: string; h: (req: Request) => Promise<Response> }[] = [];
    const thumbProto: typeof defaultProto = [];
    serveHostPages(path.join(root, 'host'), {}, { handle: (scheme, hh) => { defaultProto.push({ scheme, h: hh }); } });
    serveThumbPages({ protocol: { handle: (scheme, hh) => { thumbProto.push({ scheme, h: hh }); } } }, root);
    const dh = defaultProto[0]?.h;
    const ds = dh ? await Promise.all(['eve-host://app/index.html', thumbPageUrl('capture'), 'eve-host://thumbs/thumb.js', 'eve-host://app/thumb.html?mode=capture',
      'eve-host://app/thumb.js', 'eve-host://app/../thumb.js', 'eve-host://thumbs/index.html'].map(async u => (await dh(new Request(u))).status)) : [];
    const ts = thumbProto[0] ? (await thumbProto[0].h(new Request('eve-host://app/index.html'))).status : 0;
    check('T-scheme-sessions', defaultProto.length === 1 && defaultProto[0].scheme === 'eve-host' && thumbProto.length === 1 &&
      thumbProto[0].scheme === 'eve-host' && j(ds) === j([200, 404, 404, 404, 404, 404, 404]) && ts === 404, `${j(ds)} ${ts}`);
  }

  // ---- the slot page's load error is kept, not swallowed ------------------------------------------------------------------------
  {
    const err = (code?: unknown) => Object.assign(new Error(`${String(code)} (-6) loading 'eve-host://thumbs/thumb.html?mode=capture'`), { code });
    const codes = await Promise.all([loadErrorOf(Promise.resolve()), loadErrorOf(Promise.reject(err('ERR_FILE_NOT_FOUND'))),
      loadErrorOf(Promise.reject(err(undefined))), loadErrorOf(Promise.reject(err('/home/x'))), loadErrorOf(Promise.reject(null))]);
    check('T-load-error-code', j(codes) === j([null, 'ERR_FILE_NOT_FOUND', 'ERR_LOAD', 'ERR_LOAD', 'ERR_LOAD']), j(codes));
    let ran = false;
    const failedLoad = await afterLoad(loadErrorOf(Promise.reject(err('ERR_FILE_NOT_FOUND'))), async () => { ran = true; return 1; })
      .then(() => 'resolved', (e: Error) => e.message);
    const okLoad = await afterLoad(loadErrorOf(Promise.resolve()), async () => 7);
    check('T-load-error-surfaces', failedLoad === 'the slot page did not load: ERR_FILE_NOT_FOUND' && !ran && okLoad === 7, failedLoad);
  }

  // ---- attach checks ----------------------------------------------------------------------------------------------------------
  {
    const r = rig({ windows: Array.from({ length: 40 }, (_, i) => i + 1) });
    for (let i = 0; i < MAX_SLOTS; i++) await r.attach({ windowId: i + 1 });
    check('T-cap', await code(() => r.attach({ windowId: 33 })) === 'too_large' && r.m.count('p1') === MAX_SLOTS);
  }
  {
    const r = rig();
    check('T-not-owner', await code(() => r.attach({ overlayId: 2 })) === 'not_found' && await code(() => r.attach({ overlayId: 99 })) === 'not_found' && r.m.count('p1') === 0);
    check('T-unlisted-window', await code(() => r.attach({ windowId: 999 })) === 'not_found' && r.surfaces.length === 0);
    check('T-bad-params', await code(() => r.attach({ rect: R(0, 0, 15, 9) })) === 'bad_params' && await code(() => r.attach({ opacity: 0.1 })) === 'bad_params' &&
      await code(() => r.attach({ opacity: 1.1 })) === 'bad_params' && await code(() => r.attach({ fps: 0 })) === 'bad_params' && await code(() => r.attach({ fps: 31 })) === 'bad_params' &&
      r.surfaces.length === 0);
    const ok = await r.attach({ opacity: 0.5, fps: 5 });
    const s = r.surfaces[0];
    check('T-attach-ok', typeof ok.slotId === 'number' && s.o.opacity === 0.5 && s.o.fps === 5 && s.n('start') === 1 && r.subs.size === 1);
    const d = await r.attach({});
    check('T-defaults', r.surfaces[1].o.opacity === 1 && r.surfaces[1].o.fps === 15 && d.slotId !== ok.slotId);
    check('T-detach', await code(() => r.m.detach('p2', ok.slotId)) === 'not_found' && await code(() => r.m.detach('p1', ok.slotId)) === 'ok' && s.closed &&
      await code(() => r.m.detach('p1', ok.slotId)) === 'not_found' && r.m.count('p1') === 1 && r.subs.size === 1);
    await r.m.detach('p1', d.slotId);
    check('T-subscription-released', r.subs.size === 0 && r.m.count('p1') === 0);
  }

  // ---- lifecycle --------------------------------------------------------------------------------------------------------------
  {
    // The source window leaves the snapshot
    const r = rig();
    const { slotId } = await r.attach();
    const s1 = r.surfaces[0];
    r.m.state(s1.wcId, 'live');
    check('T-live-once', r.events.filter(e => e.event === 'thumbnail.state').length === 1 && j(r.events[0].data) === j({ slotId, state: 'live' }));
    r.m.state(s1.wcId, 'live');
    check('T-live-dedupe', r.events.length === 1);
    r.events.length = 0;
    r.give([22]);
    r.give([22]);
    r.give([22, 33]);
    const closed = r.events.filter(e => e.event === 'thumbnail.state' && e.data.state === 'closed');
    check('T-source-gone', closed.length === 1 && closed[0].data.slotId === slotId && s1.n('stop') >= 1 && r.m.count('p1') === 1, j(r.events));
    r.m.state(s1.wcId, 'live'); // a late report of the stopped surface is ignored
    check('T-closed-ignores-late-report', r.events.filter(e => e.event === 'thumbnail.state').length === 1);
    r.events.length = 0;
    check('T-update-unlisted', await code(() => r.m.update('p1', { slotId, windowId: 11 })) === 'not_found');
    r.give([11, 22]);
    await r.m.update('p1', { slotId, windowId: 11 });
    const s2 = r.surfaces[r.surfaces.length - 1];
    check('T-update-retargets', s2 !== s1 && s1.closed && s2.o.windowId === 11 && s2.n('start') === 1 && r.events.length === 0);
    r.m.state(s2.wcId, 'live');
    check('T-source-back-live', r.events.length === 1 && j(r.events[0].data) === j({ slotId, state: 'live' }), j(r.events));
    // a window that goes away again reports closed again (once per loss)
    r.events.length = 0;
    r.give([22]);
    check('T-source-gone-again', r.events.length === 1 && r.events[0].data.state === 'closed');
  }
  {
    const r = rig();
    const { slotId } = await r.attach();
    const s = r.surfaces[0];
    r.m.state(s.wcId, 'unavailable');
    check('T-unavailable', r.events.length === 1 && r.events[0].data.state === 'unavailable');
    await r.m.update('p1', { slotId, windowId: 11 });
    check('T-update-retries-unavailable', r.surfaces.length === 2 && s.closed);
    await r.m.update('p1', { slotId, rect: R(4, 4, 100, 60), opacity: 0.7, fps: 3 });
    const s2 = r.surfaces[1];
    check('T-update-fields', s2.n('setBounds') === 1 && s2.n('setOpacity') === 1 && s2.n('setFps') === 1 && s2.o.fps === 3 &&
      await code(() => r.m.update('p1', { slotId, rect: R(0, 0, 500, 60) })) === 'bad_params' && await code(() => r.m.update('p2', { slotId })) === 'not_found');
    r.m.state(s2.wcId, 'bogus');
    r.m.state(s2.wcId, { state: 'live' });
    check('T-state-junk', r.events.length === 1);
  }
  {
    const r = rig();
    await r.attach();
    const s = r.surfaces[0];
    r.m.overlayVisibility(1, false);
    check('T-hidden-stops', s.n('stop') === 1);
    r.m.overlayVisibility(1, true);
    check('T-shown-starts', s.n('start') === 2);
    r.m.overlayVisibility(2, false); // another overlay: nothing happens
    check('T-visibility-scoped', s.n('stop') === 1 && s.n('start') === 2);
    // an attach while the overlay is hidden does not start capture
    r.m.overlayVisibility(1, false);
    await r.attach({ windowId: 22 });
    const h = r.surfaces[1];
    check('T-hidden-attach-idle', h.n('start') === 0);
    r.m.overlayVisibility(1, true);
    check('T-hidden-attach-starts-when-shown', h.n('start') === 1);
    // a closed slot is not restarted by showing the overlay
    r.give([22]);
    const starts = s.n('start');
    r.m.overlayVisibility(1, false);
    r.m.overlayVisibility(1, true);
    check('T-closed-stays-stopped', s.n('start') === starts && s.n('stop') >= 1, `${s.n('start')} ${s.n('stop')}`);
  }
  {
    const r = rig();
    await r.attach();
    await r.attach({ windowId: 22 });
    r.m.overlayClosed(1);
    check('T-overlay-closed', r.surfaces.every(s => s.closed) && r.m.count('p1') === 0 && r.subs.size === 0 && r.events.length === 0);
  }
  {
    const r = rig();
    await r.attach();
    await r.attach({ windowId: 22 });
    r.m.forgetPlugin('p2');
    check('T-reset-other', r.surfaces.every(s => !s.closed));
    r.m.forgetPlugin('p1');
    check('T-reset', r.surfaces.every(s => s.closed) && r.m.count('p1') === 0 && r.subs.size === 0 && r.events.length === 0);
    const q = rig();
    await q.attach({}, 'p1', 'p1#overlay:1');
    await q.attach({ windowId: 22 }, 'p1', 'p1#main');
    q.m.pageGone('p1#overlay:1');
    check('T-page-gone', q.surfaces[0].closed && !q.surfaces[1].closed && q.m.count('p1') === 1);
  }

  // ---- input ------------------------------------------------------------------------------------------------------------------
  {
    const r = rig();
    const { slotId } = await r.attach();
    const wc = r.surfaces[0].wcId;
    const ev = (type: string, extra: Record<string, unknown> = {}) => ({ type, button: 0, buttons: 1, x: 5, y: 6, screenX: 105, screenY: 206, ctrl: false, shift: true, alt: false, meta: false, ...extra });
    r.m.pointer(wc, ev('move'));
    check('T-pointer-move-no-credit', !r.credits.has('p1'));
    r.surfaces[0].press(); // the view's own input-event saw the press
    r.m.pointer(wc, ev('down'));
    const first = r.credits.consume('p1'), second = r.credits.consume('p1');
    check('T-pointer-credit', first === true && second === false);
    r.m.pointer(wc, ev('down')); // a message with no press behind it earns nothing, but the payload still goes
    check('T-pointer-no-press-no-credit', !r.credits.has('p1') && r.events.filter(e => e.data.type === 'down').length === 2);
    r.surfaces[0].press(); r.surfaces[0].press();
    r.m.pointer(wc, ev('down'));
    check('T-press-one-to-one', r.credits.consume('p1') === true && r.credits.consume('p1') === false);
    r.m.pointer(wc, ev('down')); // the second press is still waiting: it pays for the next message
    check('T-press-kept', r.credits.consume('p1') === true);
    r.surfaces[0].press();
    r.advance(1500);
    r.m.pointer(wc, ev('down'));
    check('T-press-expires', !r.credits.has('p1'));
    const down = r.events.find(e => e.event === 'thumbnail.pointer' && e.data.type === 'down');
    check('T-pointer-shape', !!down && j(down.data) === j({ slotId, type: 'down', button: 0, buttons: 1, x: 5, y: 6, screenX: 105, screenY: 206, ctrl: false, shift: true, alt: false, meta: false }), j(down?.data));
    r.m.pointer(wc, ev('enter'));
    r.m.pointer(wc, ev('wheel', { deltaY: 120 }));
    r.m.pointer(wc, ev('leave'));
    check('T-pointer-others-no-credit', !r.credits.has('p1'));
    const wheel = r.events.find(e => e.data.type === 'wheel');
    check('T-pointer-wheel', wheel?.data.deltaY === 120);
    r.surfaces[0].press();
    r.give([22]); // the window is gone: a press on the closed slot still reaches the plugin but earns no credit
    r.events.length = 0;
    r.m.pointer(wc, ev('down'));
    check('T-closed-no-credit', !r.credits.has('p1') && r.events.length === 1 && r.events[0].data.type === 'down');
    const before = r.events.length;
    r.m.pointer(wc, ev('bogus'));
    r.m.pointer(wc, ev('down', { x: 'a' }));
    r.m.pointer(wc, ev('down', { x: NaN }));
    r.m.pointer(wc, null);
    r.m.pointer(wc, 'down');
    check('T-pointer-junk', r.events.length === before && !r.credits.has('p1'));
  }
  {
    const r = rig();
    await r.attach();
    r.m.pointer(9999, { type: 'down', button: 0, buttons: 1, x: 1, y: 1, screenX: 1, screenY: 1, ctrl: false, shift: false, alt: false, meta: false });
    r.m.state(9999, 'live');
    check('T-sender-check', r.events.length === 0 && !r.credits.has('p1'));
  }
  {
    const r = rig();
    await r.attach();
    const wc = r.surfaces[0].wcId;
    const mv = (n: number) => ({ type: 'move', button: -1, buttons: 0, x: n, y: 0, screenX: n, screenY: 0, ctrl: false, shift: false, alt: false, meta: false });
    for (let i = 0; i < 200; i++) { r.m.pointer(wc, mv(i)); r.advance(5); } // 200 moves in 1 s
    r.advance(50);
    const moves = r.events.filter(e => e.data.type === 'move').length;
    check('T-move-coalesce', moves <= 62 && moves >= 50, String(moves));
    // the last dropped move is delivered before an up, so a drag ends where it ended
    r.advance(2000);
    r.events.length = 0;
    for (let i = 0; i < 100; i++) r.m.pointer(wc, mv(1000 + i)); // all at one instant
    r.m.pointer(wc, { ...mv(1099), type: 'up', button: 0 });
    const tail = r.events.slice(-2).map(e => `${e.data.type}:${e.data.x}`);
    check('T-move-last-before-up', j(tail) === j(['move:1099', 'up:1099']) && r.events.filter(e => e.data.type === 'move').length === 2, j(tail));
  }
  {
    // a 144 Hz device for 2 s: evenly spaced, no long gap, never more than 60 per second, and the last move is always delivered
    const r = rig();
    await r.attach();
    const wc = r.surfaces[0].wcId;
    const rec = r.events;
    let n = 0, next = 0;
    const mv = (x: number) => ({ type: 'move', button: -1, buttons: 0, x, y: 0, screenX: x, screenY: 0, ctrl: false, shift: false, alt: false, meta: false });
    for (let t = 0; t < 2000; t++) {
      if (t >= next) { r.m.pointer(wc, mv(++n)); next += 1000 / 144; }
      r.advance(1);
    }
    r.advance(100);
    const moves = rec.filter(e => e.data.type === 'move');
    check('T-move-144hz-count', moves.length <= 121 && moves.length >= 100, String(moves.length));
    check('T-move-144hz-last', moves[moves.length - 1].data.x === n, `${String(moves[moves.length - 1].data.x)} of ${n}`);
  }
  {
    // gap check with real timestamps: wrap emit to stamp the fake clock
    const r = rig();
    await r.attach();
    const wc = r.surfaces[0].wcId;
    const stamps: number[] = [];
    let seen = 0;
    const mv = (x: number) => ({ type: 'move', button: -1, buttons: 0, x, y: 0, screenX: x, screenY: 0, ctrl: false, shift: false, alt: false, meta: false });
    let next = 0, n = 0;
    for (let t = 0; t <= 2000; t++) {
      if (t >= next) { r.m.pointer(wc, mv(++n)); next += 1000 / 144; }
      while (seen < r.events.length) { if (r.events[seen].data.type === 'move') stamps.push(r.now()); seen++; }
      r.advance(1);
      while (seen < r.events.length) { if (r.events[seen].data.type === 'move') stamps.push(r.now()); seen++; }
    }
    let gap = 0;
    for (let i = 1; i < stamps.length; i++) gap = Math.max(gap, stamps[i] - stamps[i - 1]);
    check('T-move-144hz-gap', gap <= 35, `max gap ${gap} ms over ${stamps.length} moves`);
  }
  {
    // a state report made while the slot starts must follow the attach reply, never overtake it
    const r = rig({ deferred: true });
    const p = r.attach();
    r.surfaces[0].onStart = () => r.m.state(r.surfaces[0].wcId, 'live');
    const { slotId } = await p;
    check('T-state-after-reply', r.events.length === 0 && r.surfaces[0].n('start') === 0);
    r.flush();
    check('T-state-after-reply-live', r.events.length === 1 && j(r.events[0].data) === j({ slotId, state: 'live' }));
    // a slot detached before the deferred start never starts
    const q = rig({ deferred: true });
    const { slotId: id2 } = await q.attach();
    await q.m.detach('p1', id2);
    q.flush();
    check('T-detach-before-start', q.surfaces[0].n('start') === 0 && q.surfaces[0].closed);
    // an update that points the slot at a window is started after its reply too
    const u = rig({ deferred: true });
    const { slotId: id3 } = await u.attach();
    u.flush();
    u.m.state(u.surfaces[0].wcId, 'unavailable');
    u.events.length = 0;
    await u.m.update('p1', { slotId: id3, windowId: 11 });
    u.surfaces[1].onStart = () => u.m.state(u.surfaces[1].wcId, 'live');
    check('T-update-start-deferred', u.surfaces[1].n('start') === 0 && u.events.length === 0);
    u.flush();
    check('T-update-start-then-live', u.surfaces[1].n('start') === 1 && u.events.length === 1 && u.events[0].data.state === 'live');
  }
  {
    // an overlay made while the host hides every overlay captures nothing until it is shown
    const r = rig({ shown: false });
    await r.attach();
    check('T-created-hidden-idle', r.surfaces[0].n('start') === 0);
    r.m.overlayVisibility(1, true);
    check('T-created-hidden-starts-when-shown', r.surfaces[0].n('start') === 1);
  }

  // ---- FC: no cropped or magnified view of a client ---------------------------------------------------------------
  {
    // magnification: a slot is never larger than its window (physical pixels), at attach and at update
    const r = rig({ winSize: { w: 300, h: 200 } });
    check('T-magnify-attach-refused', await code(() => r.attach({ rect: R(0, 0, 380, 194) })) === 'bad_params' && await code(() => r.attach({ rect: R(0, 0, 301, 100) })) === 'bad_params' &&
      await code(() => r.attach({ rect: R(0, 0, 100, 201) })) === 'bad_params' && r.surfaces.length === 0);
    const a = await r.attach({ rect: R(0, 0, 300, 200) });
    check('T-magnify-1to1-and-below', typeof a.slotId === 'number' && await code(() => r.attach({ rect: R(0, 0, 150, 100) })) === 'ok');
    check('T-magnify-update-refused', await code(() => r.m.update('p1', { slotId: a.slotId, rect: R(0, 0, 310, 200) })) === 'bad_params' && j(r.surfaces[0].o.rect) === j(R(0, 0, 300, 200)) &&
      await code(() => r.m.update('p1', { slotId: a.slotId, rect: R(0, 0, 200, 100) })) === 'ok');
    // the display scale counts: 1.5x makes a 250 DIP slot 375 px, larger than a 300 px window
    const sc = rig({ winSize: { w: 300, h: 200 }, scale: 1.5 });
    check('T-magnify-scale', await code(() => sc.attach({ rect: R(0, 0, 250, 100) })) === 'bad_params' && await code(() => sc.attach({ rect: R(0, 0, 200, 100) })) === 'ok');
    // retargeting a slot at a smaller window re-checks the kept rect; pointing it at a window that is big enough works
    const t = rig({ windows: [11, 22, 33] });
    const big = await t.attach({ rect: R(0, 0, 380, 194) });
    t.setSnap({ windows: [win(11), { ...win(22), w: 200, h: 100 }, win(33)], active: 0 });
    const toSmall = await code(() => t.m.update('p1', { slotId: big.slotId, windowId: 22 })), n1 = t.surfaces.length;
    const toBig = await code(() => t.m.update('p1', { slotId: big.slotId, windowId: 33 }));
    check('T-magnify-retarget', toSmall === 'bad_params' && n1 === 1 && toBig === 'ok' && t.surfaces.length === 2);
    check('T-magnify-retarget-with-rect', await code(() => t.m.update('p1', { slotId: big.slotId, windowId: 22, rect: R(0, 0, 200, 100) })) === 'ok');
  }
  {
    // a minimized source shows whole whatever size it reports (about 160x28 on Windows): no crop, so attach and update succeed
    const r = rig({ winSize: { w: 160, h: 28, minimized: true } });
    const a = await r.attach({ rect: R(0, 0, 380, 194) });
    check('T-minimized-source-ok', typeof a.slotId === 'number' && await code(() => r.m.update('p1', { slotId: a.slotId, rect: R(0, 0, 300, 100) })) === 'ok' &&
      await code(() => r.m.update('p1', { slotId: a.slotId, windowId: 22 })) === 'ok');
    // DPI: a kept slot is applied again whenever its overlay is placed (a stale physical rectangle crops the picture)
    const d = rig();
    await d.attach({ rect: R(2, 2, 380, 194) });
    const s0 = d.surfaces[0], n0 = s0.n('setBounds');
    d.m.overlayResized(1, R(500, 300, 384, 216)); // moved, or its display's scale changed in place
    check('T-reapply-on-resized', s0.n('setBounds') === n0 + 1 && j(s0.o.rect) === j(R(2, 2, 380, 194)) && d.m.count('p1') === 1);
    // a move by the host to a display with a larger scale keeps the slot and draws the window at most 1:1; the plugin's own
    // setBounds is still refused (wouldMagnify); a smaller scale only re-applies
    const m = rig({ winSize: { w: 600, h: 300 } });
    const ma = await m.attach({ rect: R(0, 0, 380, 194) });
    m.m.state(m.surfaces[0].wcId, 'live');
    m.events.length = 0;
    m.shownDisplays.v = [{ ...DISP, scaleFactor: 2 }];
    check('T-would-magnify-on-bigger-scale', m.m.wouldMagnify(1, R(0, 0, 384, 216)) === true);
    const nm = m.surfaces[0].n('setBounds');
    m.m.overlayResized(1, R(0, 0, 384, 216));
    check('T-magnifying-move-clamps: kept, drawn at most 1:1 (600x300 px is 300x150 DIP at 2x), told once with clamped, never unavailable',
      m.m.count('p1') === 1 && !m.surfaces[0].closed && m.surfaces[0].n('setBounds') === nm + 1 && j(m.surfaces[0].size) === j({ w: 600, h: 300 }) &&
      j(m.states()) === j([{ slotId: ma.slotId, state: 'live', clamped: { width: 300, height: 150 } }]), j(m.states()));
    const k = rig({ winSize: { w: 600, h: 300 } });
    await k.attach({ rect: R(0, 0, 380, 194) });
    k.shownDisplays.v = [{ ...DISP, scaleFactor: 1.5 }]; // 570 x 291 px: still within the window
    const nk = k.surfaces[0].n('setBounds');
    k.m.overlayResized(1, R(0, 0, 384, 216));
    check('T-smaller-scale-reapplies', k.m.wouldMagnify(1, R(0, 0, 384, 216)) === false && k.m.count('p1') === 1 && k.surfaces[0].n('setBounds') === nk + 1);
  }
  {
    // an overlay that holds a slot lies fully on one display (attach), and a slot never leaves its overlay (overlayResized)
    const r = rig();
    r.ovBounds[1] = R(1000, 0, 1100, 500); // sticks out of the display by 180 DIP
    check('T-attach-offscreen-refused', await code(() => r.attach({ rect: R(0, 0, 300, 200) })) === 'bad_params' && r.surfaces.length === 0);
    r.ovBounds[1] = R(-4000, 0, 4096, 1000); // oversized, mostly off-screen
    check('T-attach-oversized-refused', await code(() => r.attach({ rect: R(0, 0, 300, 200) })) === 'bad_params');
    r.ovBounds[1] = R(0, 0, 1920, 1080);
    check('T-attach-fills-display', await code(() => r.attach({ rect: R(0, 0, 300, 200) })) === 'ok');
    r.shownDisplays.v = [];
    check('T-attach-no-display-refused', await code(() => r.attach({ rect: R(0, 0, 300, 200) })) === 'bad_params');
  }
  {
    const r = rig();
    const a = await r.attach({ rect: R(2, 2, 380, 194) });
    const b = await r.attach({ rect: R(0, 0, 100, 50) });
    check('T-holds-fits', r.m.holdsSlots(1) && !r.m.holdsSlots(2) && r.m.fitsOverlay(1, R(5, 5, 384, 216)) && !r.m.fitsOverlay(1, R(0, 0, 300, 216)) && !r.m.fitsOverlay(1, R(0, 0, 384, 150)) &&
      r.m.fitsOverlay(2, R(0, 0, 1, 1)));
    r.events.length = 0;
    r.m.overlayResized(1, R(10, 10, 384, 216)); // moved only: nothing changes
    check('T-resized-move-keeps', r.m.count('p1') === 2 && r.events.length === 0);
    r.m.overlayResized(1, R(0, 0, 200, 100)); // the 380x194 slot no longer fits; the 100x50 one does
    check('T-resized-detaches-clipped', r.m.count('p1') === 1 && r.events.length === 1 && j(r.events[0].data) === j({ slotId: a.slotId, state: 'unavailable' }) &&
      r.surfaces[0].closed && !r.surfaces[1].closed, j(r.events));
    r.events.length = 0;
    r.m.overlayResized(1, null); // no spot keeps the slots: the rest goes
    check('T-resized-null-detaches-all', r.m.count('p1') === 0 && r.surfaces[1].closed && r.events.length === 1 && j(r.events[0].data) === j({ slotId: b.slotId, state: 'unavailable' }) && r.subs.size === 0);
    check('T-resized-detached-slot-gone', await code(() => r.m.update('p1', { slotId: a.slotId, opacity: 0.5 })) === 'not_found');
  }

  // ---- At most 1:1 at runtime; the client area; re-attach --------------------------------------------------------
  {
    check('TG-drawrect-fit: a 400x225 slot over a 320x180 window draws 320x180, centred, offsets floored',
      j(drawRect(R(0, 0, 400, 225), 1, { w: 320, h: 180 })) === j({ left: 40, top: 22, right: 360, bottom: 202 }), j(drawRect(R(0, 0, 400, 225), 1, { w: 320, h: 180 })));
    check('TG-drawrect-none: a slot at most as large as its window in each dimension is not clamped',
      drawRect(R(0, 0, 320, 180), 1, { w: 320, h: 180 }) === null && drawRect(R(2, 2, 380, 194), 1, { w: 1920, h: 1080 }) === null && drawRect(R(5, 5, 16, 9), 1, { w: 16, h: 9 }) === null);
    check('TG-drawrect-one-axis: each dimension on its own (never larger than 1:1, never cropped)',
      j(drawRect(R(10, 10, 400, 100), 1, { w: 320, h: 180 })) === j({ left: 50, top: 10, right: 370, bottom: 110 }) &&
      j(drawRect(R(0, 0, 100, 300), 1, { w: 320, h: 181 })) === j({ left: 0, top: 59, right: 100, bottom: 240 }), j(drawRect(R(0, 0, 100, 300), 1, { w: 320, h: 181 })));
    check('TG-drawrect-scale: at 1.25 the comparison is in physical pixels',
      drawRect(R(0, 0, 320, 180), 1.25, { w: 400, h: 225 }) === null && drawRect(R(0, 0, 320, 180), 1, { w: 399, h: 225 }) === null &&
      j(drawRect(R(0, 0, 320, 180), 1.25, { w: 399, h: 225 })) === j({ left: 0, top: 0, right: 399, bottom: 225 }) &&
      j(drawRect(R(2, 2, 380, 196), 1.25, { w: 400, h: 225 })) === j({ left: 40, top: 13, right: 440, bottom: 238 }), j(drawRect(R(2, 2, 380, 196), 1.25, { w: 400, h: 225 })));
  }
  {
    // The 1:1 limit is the client area (DWM paints only that), not the outer rectangle with the frame and the caption
    const r = rig({ winSize: { w: 1936, h: 1119, cw: 1920, ch: 1080 } });
    r.shownDisplays.v = [{ ...DISP, bounds: R(0, 0, 2560, 1440), workArea: R(0, 0, 2560, 1400) }];
    r.ovBounds[1] = R(0, 0, 2000, 1100);
    const ok = await code(() => r.attach({ rect: R(0, 0, 1920, 1080) }));
    const wide = await code(() => r.attach({ rect: R(0, 0, 1921, 1080) })), tall = await code(() => r.attach({ rect: R(0, 0, 1920, 1081) }));
    const a = await r.attach({ rect: R(0, 0, 100, 100) });
    const upd = await code(() => r.m.update('p1', { slotId: a.slotId, rect: R(0, 0, 1921, 1080) }));
    check('TM-client-size-windows: {w: 1936, h: 1119, cw: 1920, ch: 1080} accepts 1920x1080 and refuses 1921x1080',
      ok === 'ok' && wide === 'bad_params' && tall === 'bad_params' && upd === 'bad_params' && r.m.count('p1') === 2 && j(r.surfaces[0].size) === j({ w: 1920, h: 1080 }), `${ok} ${wide} ${tall} ${upd}`);
  }
  {
    // Shrink, the same snapshot again, then grow: exactly two events, the first with clamped
    const r = rig({ winSize: { w: 1936, h: 1119, cw: 1920, ch: 1080 } });
    const { slotId } = await r.attach({ rect: R(2, 2, 380, 194) });
    const s = r.surfaces[0];
    r.m.state(s.wcId, 'live');
    r.events.length = 0;
    const small: SnapWindow = { ...win(11), w: 336, h: 219, cw: 320, ch: 180 };
    r.giveWins([small, win(22)]);
    const shrunk = s.size;
    r.giveWins([small, win(22)]);
    r.giveWins([{ ...win(11), w: 1936, h: 1119, cw: 1920, ch: 1080 }, win(22)]);
    check('TM-clamp-event-once: shrink, the same snapshot again, then grow emits exactly two events, the first with clamped',
      j(r.states()) === j([{ slotId, state: 'live', clamped: { width: 320, height: 180 } }, { slotId, state: 'live' }]) &&
      j(shrunk) === j({ w: 320, h: 180 }) && j(s.size) === j({ w: 1920, h: 1080 }) && s.n('setWindowSize') === 2 && !s.closed && s.n('start') === 1, j(r.states()));
  }
  {
    // A clamp is kept while the slot is not live and comes with its next live; a minimized window changes nothing; a rect the window
    // holds again ends the clamp
    const r = rig({ winSize: { w: 900, h: 600 } });
    const { slotId } = await r.attach({ rect: R(2, 2, 380, 194) });
    const s = r.surfaces[0];
    const small: SnapWindow = { ...win(11), w: 300, h: 150 };
    r.giveWins([small, win(22)]); // pending: no event yet
    const pendingEvents = r.states().length;
    r.m.state(s.wcId, 'live');
    r.m.state(s.wcId, 'unavailable');
    r.giveWins([{ ...small, w: 160, h: 28, minimized: true }, win(22)]); // minimized: the last size stays
    r.giveWins([{ ...small, cw: 0, ch: 0 }, win(22)]); // no client area (a hidden or cloaked window): the last size stays too
    r.m.state(s.wcId, 'live');
    const minimizedSize = s.size;
    r.giveWins([small, win(22)]);
    const afterRestore = r.states().length;
    await r.m.update('p1', { slotId, rect: R(2, 2, 300, 150) });
    check('TM-clamp-carried: the clamp waits for live, comes with every live, survives a minimize and an empty client area, ends when the slot fits',
      pendingEvents === 0 && j(r.states()) === j([
        { slotId, state: 'live', clamped: { width: 300, height: 150 } }, { slotId, state: 'unavailable' },
        { slotId, state: 'live', clamped: { width: 300, height: 150 } }, { slotId, state: 'live' },
      ]) && afterRestore === 3 && j(minimizedSize) === j({ w: 300, h: 150 }), j(r.states()));
  }
  {
    // Across a DPI change: the clamp is computed again at the new scale (physical pixels), and reported in DIP
    const r = rig({ winSize: { w: 320, h: 180 } });
    const { slotId } = await r.attach({ rect: R(2, 2, 300, 150) });
    const s = r.surfaces[0];
    r.m.state(s.wcId, 'live');
    r.giveWins([{ ...win(11), w: 320, h: 180 }]);
    const before = r.states().length;
    r.shownDisplays.v = [{ ...DISP, scaleFactor: 1.5 }]; // 450x225 px over a 320x180 window
    r.m.overlayResized(1, R(0, 0, 384, 216));
    r.giveWins([{ ...win(11), w: 320, h: 180 }]); // the next snapshot agrees
    r.shownDisplays.v = [DISP];
    r.m.overlayResized(1, R(0, 0, 384, 216));
    check('TM-clamp-scale: a DPI change computes the clamp again and reports it in DIP; back at 1x the slot fits',
      before === 1 && j(r.states().slice(1)) === j([{ slotId, state: 'live', clamped: { width: 213, height: 120 } }, { slotId, state: 'live' }]) && r.m.count('p1') === 1, j(r.states()));
  }
  {
    // After a resume every live DWM surface is disposed and made again once, at the same window, rectangle, opacity and fps; a
    // detached slot, a slot that is not live and a slot of a capture surface (Linux) are untouched; no event while it stays live
    const r = rig({ dwm: true, windows: [11, 22, 33] });
    const a = await r.attach({ rect: R(2, 2, 200, 100), opacity: 0.6, fps: 5 });
    const b = await r.attach({ windowId: 22, rect: R(10, 10, 150, 80) });
    const c = await r.attach({ windowId: 33 });
    const d = await r.attach({ windowId: 33, rect: R(0, 0, 50, 30) });
    const [sa, sb, sc, sd] = r.surfaces;
    for (const x of [sa, sb, sc]) r.m.state(x.wcId, 'live');
    r.m.state(sd.wcId, 'unavailable');
    await r.m.detach('p1', c.slotId);
    r.events.length = 0;
    const made = r.surfaces.length;
    r.m.reattachAll('resume');
    const fresh = r.surfaces.slice(made);
    for (const x of fresh) r.m.state(x.wcId, 'live'); // each new DWM thumbnail reports live: the plugin heard live already
    r.m.state(sa.wcId, 'unavailable'); // the old view is no longer believed
    check('TM-reattach-on-resume: each live DWM surface is disposed and created once, and a detached slot is untouched',
      fresh.length === 2 && sa.n('close') === 1 && sb.n('close') === 1 && sc.n('close') === 1 && !sd.closed && sd.n('start') === 1 &&
      fresh.every(x => x.n('start') === 1 && !x.closed) && j(fresh.map(x => x.o)) === j([
        { windowId: 11, rect: R(2, 2, 200, 100), opacity: 0.6, fps: 5 }, { windowId: 22, rect: R(10, 10, 150, 80), opacity: 1, fps: 15 },
      ]) && r.m.wcIdOf(a.slotId) === fresh[0]?.wcId && r.m.wcIdOf(b.slotId) === fresh[1]?.wcId && r.m.wcIdOf(d.slotId) === sd.wcId &&
      r.states().length === 0 && r.m.count('p1') === 3, `${fresh.length} ${j(r.states())}`);
    // display changes re-attach the same way; a factory that fails reports unavailable once and keeps the slot
    r.ctl.fail = true;
    r.m.reattachAll('display');
    const failed = r.states();
    r.ctl.fail = false;
    const lin = rig({ windows: [11] });
    await lin.attach();
    lin.m.state(lin.surfaces[0].wcId, 'live');
    lin.m.reattachAll('resume');
    check('TM-reattach-fails-unavailable-and-linux-untouched',
      j(failed) === j([{ slotId: a.slotId, state: 'unavailable' }, { slotId: b.slotId, state: 'unavailable' }]) && r.m.count('p1') === 3 &&
      fresh.every(x => !x.closed && x.n('stop') === 1) && lin.surfaces.length === 1 && !lin.surfaces[0].closed, j(failed));
  }
  {
    // A re-attached surface gets the clamp of its slot, and a hidden overlay's slot is made again without starting
    const r = rig({ dwm: true, winSize: { w: 300, h: 150 } });
    await r.attach({ rect: R(0, 0, 300, 150) });
    r.m.state(r.surfaces[0].wcId, 'live');
    r.giveWins([{ ...win(11), w: 200, h: 100 }, win(22)]);
    r.m.overlayVisibility(1, false);
    r.m.reattachAll('resume');
    const n = r.surfaces[1];
    const startsHidden = n?.n('start');
    r.m.overlayVisibility(1, true);
    check('TM-reattach-keeps-clamp-and-hidden', r.surfaces.length === 2 && j(n?.size) === j({ w: 200, h: 100 }) && startsHidden === 0 && n.n('start') === 1, j(n?.calls));
  }
  {
    // A DWM registration that fails in the deferred start of a re-attach counts as failed in the log line (it reported
    // unavailable), not as a re-attached slot; the line comes once, after the starts
    const r = rig({ dwm: true, deferred: true });
    const a = await r.attach();
    await r.attach({ windowId: 22, rect: R(10, 10, 150, 80) });
    r.flush();
    for (const x of r.surfaces) r.m.state(x.wcId, 'live');
    r.events.length = 0;
    r.ctl.startFails.add(11);
    const lines: string[] = [];
    const log = console.log;
    console.log = (...v: unknown[]) => { lines.push(v.join(' ')); };
    let before: string[] = [];
    try { r.m.reattachAll('resume'); before = [...lines]; r.flush(); } finally { console.log = log; }
    check('TM-reattach-counts-late-failure', before.length === 0 && j(lines) === j(['THUMBNAILS reattach resume slots=1 failed=1']) &&
      j(r.states()) === j([{ slotId: a.slotId, state: 'unavailable' }]), j(lines));
  }
  {
    // A listed, not minimized window without a client area (0x0: hidden or cloaked) has no usable size anywhere: attach and
    // update take any slot (it is clamped once the window has a size), and setBounds is not refused for it
    const z = rig({ winSize: { w: 1600, h: 900, cw: 0, ch: 0 } });
    let slot = -1;
    const at = await code(async () => { slot = (await z.attach({ rect: R(2, 2, 380, 194) })).slotId; });
    const up = await code(() => z.m.update('p1', { slotId: slot, rect: R(0, 0, 384, 216) }));
    check('TM-zero-client-attach-and-update', at === 'ok' && up === 'ok' && z.surfaces[0]?.size === null, `${at} ${up}`);
    // a window that had a size and lost it: the plugin's setBounds check (wouldMagnify) and update follow the same rule
    const k = rig({ winSize: { w: 400, h: 220 } });
    const ka = await k.attach({ rect: R(2, 2, 380, 194) });
    const wasMagnify = k.m.wouldMagnify(1, R(0, 0, 384, 216));
    k.giveWins([{ ...win(11), w: 400, h: 220, cw: 0, ch: 0 }, win(22)]);
    check('TM-zero-client-would-not-magnify', !wasMagnify && k.m.wouldMagnify(1, R(0, 0, 384, 216)) === false &&
      await code(() => k.m.update('p1', { slotId: ka.slotId, rect: R(0, 0, 384, 216) })) === 'ok');
    // control: the same slot against a window that is really smaller is still refused
    k.giveWins([{ ...win(11), w: 300, h: 150 }, win(22)]);
    check('TM-zero-client-control', await code(() => k.m.update('p1', { slotId: ka.slotId, rect: R(0, 0, 384, 216) })) === 'bad_params');
  }
  {
    // Resume and display events become one re-attach per burst, REATTACH_DEBOUNCE_MS after the last one; a burst with a resume
    // is a resume; a work-area-only change re-attaches nothing
    let t = 0;
    const timers: { at: number; fn: () => void; dead: boolean }[] = [];
    const sched = (fn: () => void, ms: number) => { const e = { at: t + ms, fn, dead: false }; timers.push(e); return () => { e.dead = true; }; };
    const advance = (ms: number) => { for (let i = 0; i < ms; i++) { t++; for (const e of timers.filter(x => !x.dead && x.at <= t)) { e.dead = true; e.fn(); } } };
    const calls: string[] = [];
    const trig = reattachTrigger(reason => { calls.push(reason); }, sched);
    trig.display(['workArea']);
    advance(2 * REATTACH_DEBOUNCE_MS);
    const afterWorkArea = calls.length;
    trig.resume(); advance(100);
    trig.display(['bounds', 'workArea']); advance(100);
    trig.display(['scaleFactor']); advance(REATTACH_DEBOUNCE_MS - 1);
    const beforeQuiet = calls.length;
    advance(1);
    const burst = [...calls];
    trig.display(['bounds']); advance(REATTACH_DEBOUNCE_MS);
    check('TM-reattach-trigger: work area alone ignored, one resume per burst after the quiet time, then one display',
      REATTACH_DEBOUNCE_MS === 500 && afterWorkArea === 0 && beforeQuiet === 0 && j(burst) === j(['resume']) && j(calls) === j(['resume', 'display']), j(calls));
    // main.ts sends both events through the trigger, never straight to reattachAll
    const mainTs = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    // a stream of events never quieter than the debounce still re-attaches once, REATTACH_MAX_MS after the first event of the burst
    const calls2: string[] = [];
    const t0 = t;
    const trig2 = reattachTrigger(reason => { calls2.push(`${reason}@${t - t0}`); }, sched, REATTACH_DEBOUNCE_MS, () => t);
    for (let i = 0; i < 40; i++) { trig2.display(['bounds']); advance(REATTACH_DEBOUNCE_MS - 100); }
    advance(REATTACH_DEBOUNCE_MS);
    check('TM-reattach-max-delay: a never-quiet burst re-attaches at the cap, the next burst counts from its own first event',
      REATTACH_MAX_MS === 3000 && calls2.length >= 2 && calls2[0] === `display@${REATTACH_MAX_MS}` && Number(calls2[1].split('@')[1]) - REATTACH_MAX_MS <= REATTACH_MAX_MS + REATTACH_DEBOUNCE_MS, j(calls2));
    check('TM-reattach-wired: main.ts routes resume and display-metrics-changed through reattachTrigger',
      /powerMonitor\.on\('resume', \(\) => reattach\.resume\(\)\);/.test(mainTs) && /eScreen\.on\('display-metrics-changed', \(_e, _d, changed\) => reattach\.display\(changed\)\);/.test(mainTs) &&
      (mainTs.match(/reattachAll\(/g) ?? []).length === 1 && /reattachTrigger\(reason => host\.os\.thumbnails\.reattachAll\(reason\)\)/.test(mainTs));
  }

  suite.end();
  process.exit();
}
void main();
