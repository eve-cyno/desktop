// --test=ui-updates (test builds only): Settings > Updates through the real main window. The product starts on the test seams; the
// app updater and the plugin updates behind `updates.*` and `market.updates` / `market.update` / `market.setAutoPlugins` are scripted stand-ins registered
// through the product's own registration functions (hostui/updates.ts registerUpdatesUi, hostui/market.ts registerMarketUpdates: the gesture, the main-window
// and the argument checks are the real ones), and `market.view` is a scripted gate. The page under test is the real renderer (settings-updates.ts). Nothing
// here contacts a network host; the fake pilots and plugin names are made up (UI-up-*).
import { app } from 'electron';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { registerMarketUpdates } from './hostui/market';
import { registerUpdatesUi } from './hostui/updates';
import type { PluginUpdates } from './market/updates';
import { Updater, type UpdateState } from './updater/updater';
import { appImageStaged, nodeUpdaterFs } from './updater/apply';
import { downloadVerified, fetchBounded } from './fetchbounded';
import { trustedKeys } from './trustkeys';
import { TEST_BUILD } from './buildinfo';
import { startFake } from './testmode-updater';
import type { AppUpdateView, IndexState, MarketGate, MarketView, PluginUpdateRow, SourceStateView } from '../shared/hostui';
import type { StartProduct } from './testmode-tray';
import { done, mkTemp } from './testmodes';
import { booted, clearWindowSpots, cursorJs, cursorOk, loaded, page, reporter, until } from './testmode-ui';
import type { CursorReport } from './testmode-ui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const MB = 1_048_576;
/** > 0 while a stand-in or the script itself emits: the product's own emitters (a real updater, real plugin updates, a real market) run outside it and are dropped. */
let scripted = 0;
const scriptedly = <T>(fn: () => T): T => { scripted++; try { return fn(); } finally { scripted--; } };

type InfoOf = ReturnType<Updater['info']>;
/** The app updater stand-in: the view is whatever the test sets; the setters do what a real updater does unless `refuse` is on. */
class FakeUpdater {
  view: AppUpdateView;
  calls: string[] = [];
  refuse = false;        // the setters change nothing (the host refuses): the page must not draw the switch from its click
  restartHold: Promise<void> | null = null; // the answer to `restartNow` waits for this (a host that is slow to answer)
  private fns = new Set<(s: UpdateState) => void>();
  constructor(v: AppUpdateView) { this.view = v; }
  state(): UpdateState { return { ...this.view.state } as UpdateState; }
  info(): InfoOf { const { version, kind, auto, check, latest, unread } = this.view; return { version, kind, auto, check, latest, ...(unread === true ? { unread } : {}) }; }
  onChange(fn: (s: UpdateState) => void): () => void { this.fns.add(fn); return () => { this.fns.delete(fn); }; }
  set(p: Partial<AppUpdateView>): void { this.view = { ...this.view, ...p }; scriptedly(() => { for (const f of [...this.fns]) f(this.state()); }); }
  async checkNow(): Promise<UpdateState> {
    this.calls.push('checkNow');
    this.set({ state: { phase: 'checking' } });
    await sleep(400);
    this.set({ state: { phase: 'current', checkedAt: Date.now() } });
    return this.state();
  }
  setAuto(on: boolean): void { this.calls.push(`setAuto:${on}`); if (!this.refuse) this.set({ auto: on }); }
  setCheck(on: boolean): void { this.calls.push(`setCheck:${on}`); if (!this.refuse) this.set({ check: on }); }
  async restartNow(): Promise<boolean> { this.calls.push('restartNow'); if (this.restartHold) await this.restartHold; return this.view.state.phase === 'ready'; }
  downloadHold: Promise<void> | null = null; // the download behind `downloadNow` lasts until this settles
  /** As the real one: only in `available` with checks on (else the view as it is); a download, then ready. */
  async downloadNow(): Promise<UpdateState> {
    this.calls.push('downloadNow');
    const s = this.view.state;
    if (s.phase !== 'available' || !this.view.check) return this.state();
    this.set({ state: { phase: 'downloading', version: s.version, received: 0, total: 118 * MB } });
    if (this.downloadHold) await this.downloadHold;
    this.set({ state: { phase: 'ready', version: s.version } });
    return this.state();
  }
}

type PuView = ReturnType<PluginUpdates['view']>;
/** The plugin updates stand-in (`market.update` answers the row as it stands, or `not_allowed` while its gate is closed). */
class FakePlugins {
  v: PuView = { index: { phase: 'idle', held: null }, auto: true, rows: [], upToDate: 6 };
  calls: { id: string; force: boolean }[] = [];
  autoCalls: boolean[] = [];
  refuseAuto = false;
  gateOpen = true;
  hold: Promise<void> | null = null; // the answer to `update` waits for this (a slow install)
  failNext = false;                  // the next `update` rejects (the call itself fails)
  private fns = new Set<() => void>();
  view(): PuView { return this.v; }
  async update(id: string, o: { force?: boolean } = {}): Promise<never> {
    this.calls.push({ id, force: o.force === true });
    if (this.hold) await this.hold;
    if (this.failNext) { this.failNext = false; throw new Error('scripted failure'); }
    const r = this.v.rows.find(x => x.id === id);
    if (!this.gateOpen) { // as the real host does (market/updates.ts failed): the track fails with not_allowed, the row's view changes and the change is announced
      const f = { ...(r ?? plugin(id, id)), phase: 'failed', error: 'not_allowed' } as PluginUpdateRow;
      this.set({ rows: this.v.rows.map(x => (x.id === id ? f : x)) });
      return f as never;
    }
    return (r ?? { id, phase: 'updated', version: '9.9.9' }) as never;
  }
  setAuto(on: boolean): void { this.autoCalls.push(on); if (!this.refuseAuto) this.set({ auto: on }); }
  onChange(fn: () => void): () => void { this.fns.add(fn); return () => { this.fns.delete(fn); }; }
  set(p: Partial<PuView>): void { this.v = { ...this.v, ...p }; scriptedly(() => { for (const f of [...this.fns]) f(); }); }
}

const plugin = (id: string, name: string, o: Partial<PluginUpdateRow> = {}): PluginUpdateRow =>
  ({ id, type: 'plugin', name, colorClass: 'c-fleets', from: '1.1.0', to: '1.2.0', review: false, skipped: false, phase: 'available', ...o });
const held = (verifiedAt: number) => ({ generated: '2026-10-27T00:00:00Z', expires: '2026-12-26T00:00:00Z', verifiedAt, catalogSha256: 'ab'.repeat(32), catalogSize: 1234 });
const pad2 = (n: number): string => String(n).padStart(2, '0');
const clock = (ms: number): string => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

export async function runUiUpdatesTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const ck = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 300_000);
  try {
    clearWindowSpots();
    const opened: string[] = [];
    const h = await start({ hidden: false, dirs: [], openExternal: async (url: string) => { opened.push(url); } });
    const q = <T>(js: string) => page<T>(h, js);
    const gq = <T>(js: string): Promise<T> => { const wc = h.mainWindow.hostView()?.webContents; return wc ? wc.executeJavaScript(js, true) as Promise<T> : Promise.reject(new Error('no host page')); }; // with a user activation: a real click
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const click0 = (sel: string, nth = 0) => q<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const clickG = (sel: string, nth = 0) => gq<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    /** A key press on the first match with a user activation (`repeat`: a held key's repeat). */
    const keyG = (sel: string, key: string, repeat = false) => gq<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(key)}, repeat: ${repeat}, bubbles: true, cancelable: true })); return true; })()`);
    const sizeTo = async (w: number, hh: number, mode: string): Promise<boolean> => {
      h.main()!.setBounds({ x: 100, y: 100, width: w, height: hh });
      return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win').dataset.mode`)) === mode);
    };

    // ---- the stand-ins: registered through the product's own registration functions, over the product's handlers ---------------------------------------------
    const handlers = (h.server as unknown as { handlers: Map<string, (p: unknown, w: number, s: number, meta: { gesture: boolean }) => unknown> }).handlers;
    const UPDATES_CALLS = ['updates.app', 'updates.checkNow', 'updates.downloadNow', 'updates.setAuto', 'updates.setCheck', 'updates.restartNow'];
    for (const m of [...UPDATES_CALLS, 'market.updates', 'market.update', 'market.setAutoPlugins', 'market.view']) handlers.delete(m);
    // The product's own emitters stay registered (a real updater and real plugin updates behind these events, a real market): a real index check or a real update
    // state would overwrite the scripted gate in the middle of a run. Their events are dropped; the stand-ins and the script emit inside `scriptedly`.
    const emitReal = h.server.emit.bind(h.server);
    const SCRIPTED_ONLY = new Set<string>(['updates.app.changed', 'market.updates.changed', 'market.changed']);
    (h.server as unknown as { emit: (event: string, data: unknown, to?: unknown) => void }).emit = (event, data, to) => { if (scripted > 0 || !SCRIPTED_ONLY.has(event)) (emitReal as (e: string, d: unknown, t?: unknown) => void)(event, data, to); };
    const NOW = Date.now();
    const V0: AppUpdateView = { version: '0.9.0', kind: 'appimage', auto: true, check: true, latest: { version: '0.9.0', released: '2026-10-20T12:00:00Z' }, state: { phase: 'current', checkedAt: NOW - 12 * 60_000 - 5_000 }, channel: 'stable' };
    const up = new FakeUpdater(V0);
    let quits = 0;
    registerUpdatesUi(h.server, { updater: up, quit: () => { quits++; } });
    const pu = new FakePlugins();
    // the private sources of the scripted rows and their index lines, set by the private-sources block below
    let srcStates: SourceStateView[] = [];
    const srcOfRow = new Map<string, { id: string; name: string }>();
    registerMarketUpdates(h.server, { updates: pu, sources: { sourceOf: id => srcOfRow.get(id), states: () => srcStates } });
    let gate: MarketGate = 'open';
    let idx: IndexState = { phase: 'ok', held: { generated: '2026-10-27T00:00:00Z', expires: '2026-12-26T00:00:00Z', verifiedAt: NOW - 2 * 60_000 }, checkedAt: NOW - 2 * 60_000 };
    const mv = (): MarketView => ({ visible: true, state: idx, gate, checksOn: up.view.check, categories: [], cards: [] });
    h.server.register('market.view', () => mv());
    const setGate = (g: MarketGate, state?: IndexState): void => { gate = g; if (state) idx = state; pu.gateOpen = g === 'open' && !(idx.phase === 'error' || idx.phase === 'stale'); scriptedly(() => h.server.emit('market.changed', mv(), 'main')); };
    /** An update-row view with the index state of `idx` and the rows given. */
    const rows = (r: PluginUpdateRow[], more: Partial<PuView> = {}): void => { pu.set({ rows: r, index: { ...idx, held: idx.held ? held(idx.held.verifiedAt) : null } as never, ...more }); };

    // ---- the page ---------------------------------------------------------------------------------------------------------------------------------------------
    ck('UI-load', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)));
    await sizeTo(1280, 800, 'g3');
    rows([]);
    scriptedly(() => h.server.emit('market.changed', mv(), 'main'));
    const nav = () => texts('.snav .si:not([hidden])');
    const openUpdates = async (): Promise<boolean> => {
      await click0('.rail .ri.host[title="Settings"]');
      await until(5_000, () => exists('.snav'));
      const at = (await texts('.snav .si')).indexOf('Updates');
      return at >= 0 && await click0('.snav .si', at) && await until(5_000, async () => (await route()) === 'settings:updates' && (await exists('.g2c .slab')));
    };

    // UI-up-nav: the Updates item shows (it was hidden until now), opens the page, and the shell's sentence is "App and plugin updates."
    await click0('.rail .ri.host[title="Settings"]');
    await until(5_000, () => exists('.snav'));
    ck('UI-up-nav', J(await nav()) === J(['Characters', 'AI', 'Hotkeys and thumbnails', 'Notifications', 'Privacy', 'Plugins', 'Appearance', 'Updates', 'About']) && await openUpdates()
      && (await text1('.spage h1')) === 'Updates' && (await text1('.spage > p')) === 'App and plugin updates.', J(await nav()));

    const VER = '.spage .g2c > .slab:first-child';
    const PL0 = '.spage .g2c > .slab:nth-child(2)';
    // UI-up-stray: the product's own emitters (a real updater, real plugin updates, a real market) are not the scripted state; their events never reach the page
    {
      const snap = () => q<string>(`JSON.stringify({ v: [...document.querySelectorAll(${J(`${VER} .gr > :not(b)`)})].map(e => e.textContent.trim()), line: !!document.querySelector(${J(`${PL0} > .stl`)}), rows: document.querySelectorAll(${J(`${PL0} .hr[data-plugin]`)}).length })`);
      const before = await snap();
      h.server.emit('market.changed', { ...mv(), gate: 'verify_failed' }, 'main');
      h.server.emit('updates.app.changed', { ...V0, state: { phase: 'ready', version: '8.8.8' } }, 'main');
      h.server.emit('market.updates.changed', { index: { phase: 'idle', held: null } as never, auto: true, rows: [plugin('stray.row', 'Stray')], upToDate: 0 }, 'main');
      await sleep(400);
      ck('UI-up-stray-emits-silent', (await snap()) === before, `${before} <> ${await snap()}`);
    }
    const PL = '.spage .g2c > .slab:nth-child(2)';
    const verRow = `${VER} > .hr:nth-child(2)`;
    const verTexts = () => texts(`${verRow} .gr > :not(b)`);
    const verStl = () => q<{ cls: string; icon: string; text: string; spin: boolean } | null>(`(() => { const e = document.querySelector(${J(`${verRow} .gr > .stl`)}); return e ? { cls: e.className.trim(), icon: e.querySelector('use').getAttribute('href'), text: e.textContent.trim(), spin: e.querySelector('svg').classList.contains('spin') } : null; })()`);
    const verBtn = () => q<{ t: string; cls: string; aria: string | null } | null>(`(() => { const b = document.querySelector(${J(`${verRow} > .btn`)}); return b ? { t: b.textContent.trim(), cls: b.className.trim(), aria: b.getAttribute('aria-disabled') } : null; })()`);
    const togOn = (key: string) => q<string | null>(`document.querySelector('[data-focus=${J(key)}]')?.getAttribute('aria-checked') ?? null`);
    const setApp = async (p: Partial<AppUpdateView>, until_: () => Promise<boolean>): Promise<boolean> => { up.set(p); return until(5_000, until_); };
    const verHas = (s: string) => async (): Promise<boolean> => (await verTexts()).includes(s);

    // ---- UI-up-current --------------------------------------------------------------------------------------------------------------------------
    ck('UI-up-current', (await text1(`${verRow} .gr b`)) === 'Version 0.9.0' && J(await verTexts()) === J(['Up to date, checked 12 minutes ago', 'Latest release 0.9.0, 2026-10-20'])
      && (await text1(`${VER} > .hr:nth-child(5) .num`)) === 'stable' && (await text1(`${VER} > h4`)) === 'EVE-Cyno' && J(await verBtn()) === J({ t: 'Check now', cls: 'btn sm', aria: null })
      && (await togOn('sw-check')) === 'true' && (await togOn('sw-auto')) === 'true' && (await text1(`${VER} > .hr:nth-child(3) .sub`)).startsWith('EVE-Cyno asks downloads.eve-cyno.dev and plugins.eve-cyno.dev'),
      J({ v: await verTexts(), b: await verBtn() }));

    ck('UI-up-a11y-sub-live', (await q<string | null>(`document.querySelector(${J(`${verRow} .gr > .sub`)})?.getAttribute('aria-live') ?? null`)) === 'polite');

    // ---- UI-up-ago: the relative time moves on by itself (a timer at the next whole minute of its age) ----------------------------------------------------------
    up.set({ state: { phase: 'current', checkedAt: Date.now() - 11 * 60_000 - 57_000 } });
    ck('UI-up-ago-11', await until(3_000, verHas('Up to date, checked 11 minutes ago')), J(await verTexts()));
    ck('UI-up-ago-refresh', await until(8_000, verHas('Up to date, checked 12 minutes ago')), J(await verTexts())); // 3 s later, with no event and no click

    // ---- UI-up-checking, UI-up-downloading ----------------------------------------------------------------------------------------------------------
    up.calls.length = 0;
    ck('UI-up-checking', await setApp({ state: { phase: 'checking' } }, async () => (await verStl())?.text === 'Checking for updates…'));
    const st = await verStl(), vb = await verBtn();
    ck('UI-up-checking-line', st?.cls === 'stl' && st.icon === '#i-refresh' && st.spin === true && vb?.cls === 'btn sm dis' && vb.aria === 'true', J({ st, vb }));
    ck('UI-up-a11y-state-live', (await q<string | null>(`document.querySelector(${J(`${verRow} .gr > .stl`)})?.getAttribute('aria-live') ?? null`)) === 'polite'
      && (await q<string | null>(`document.querySelector(${J(`${verRow} > .btn`)})?.getAttribute('role') ?? null`)) === 'button', J(await verBtn()));
    await click0(`${verRow} > .btn`);
    await keyG(`${verRow} > .btn`, 'Enter');
    await sleep(150);
    ck('UI-up-checking-check-off', up.calls.length === 0, up.calls.join());
    ck('UI-up-downloading', await setApp({ state: { phase: 'downloading', version: '0.9.1', received: 34 * MB, total: 118 * MB } }, async () => (await text1(`${verRow} .upd .stl span`)) === 'Downloading 0.9.1: 34 of 118 MB')
      && (await q<string>(`document.querySelector(${J(`${verRow} .upd .meter i`)}).style.width`)) === '29%' && (await verBtn())?.cls === 'btn sm dis');
    ck('UI-up-a11y-progressbar', J(await q(`(() => { const m = document.querySelector(${J(`${verRow} .upd .meter`)}); return m && ['role', 'aria-valuenow', 'aria-valuemin', 'aria-valuemax', 'aria-label'].map(a => m.getAttribute(a)); })()`)) === J(['progressbar', '29', '0', '100', 'Downloading 0.9.1'])
      && (await q<string | null>(`document.querySelector(${J(`${verRow} .upd .stl`)})?.getAttribute('aria-live') ?? null`)) === null, 'the progress text is no live region: it would be read at every step');

    // ---- UI-up-available-auto-off -----------------------------------------------------------------------------------------------------------------
    const NOTES = '- Plugin updates show here.\n- <img src=x onerror="window.__xss=1"> and <b>bold</b> stay text.\n- Smaller fixes.';
    up.set({ auto: false });
    // The line says how to get it, and the What's new row holds Download now (the primary small button
    // with the down icon); there is no Discord button (that one is for the manual states only).
    const dlBtn = () => q<{ t: string; cls: string; icon: string | null; aria: string | null } | null>(`(() => { const b = document.querySelector(${J(`${verRow} .gr .btn`)}); return b ? { t: b.textContent.trim(), cls: b.className.trim(), icon: b.querySelector('use')?.getAttribute('href') ?? null, aria: b.getAttribute('aria-disabled') } : null; })()`);
    const verHtml = () => q<string>(`document.querySelector(${J(verRow)})?.textContent ?? ''`);
    const AVAIL: UpdateState = { phase: 'available', version: '0.9.1', notes: NOTES, checkedAt: Date.now() };
    ck('UI-up-available-auto-off', await setApp({ state: AVAIL }, async () => (await verStl())?.text === 'EVE-Cyno 0.9.1 is out.')
      && (await verStl())?.cls === 'stl ice' && (await verStl())?.icon === '#i-down' && (await verTexts()).includes('Update automatically is off. Download it now; it installs when you quit EVE-Cyno.')
      && J(await texts(`${verRow} .gr > div:nth-last-child(1) > *`)) === J(["What's new", 'Download now']) && J(await dlBtn()) === J({ t: 'Download now', cls: 'btn sm p', icon: '#i-down', aria: null })
      && !(await verHtml()).includes('Discord') && !(await exists(`${verRow} .relnotes`)) && (await togOn('sw-auto')) === 'false', J({ v: await verTexts(), b: await dlBtn() }));
    ck('UI-up-notes-open', await click0(`${verRow} .lnk`) && await until(3_000, () => exists(`${verRow} .relnotes`)) && (await text1(`${verRow} .relnotes`)) === NOTES.trim()
      && !(await exists(`${verRow} .relnotes img`)) && !(await exists(`${verRow} .relnotes b`)) && !(await q<boolean>('window.__xss === 1'))
      && (await q<string>(`getComputedStyle(document.querySelector(${J(`${verRow} .relnotes`)})).overflowY`)) === 'scroll' && (await exists(`${verRow} .relnotes.scroll`)), await text1(`${verRow} .relnotes`));
    ck('UI-up-a11y-relnotes-name', (await q<string | null>(`document.querySelector(${J(`${verRow} .relnotes`)})?.getAttribute('aria-label') ?? null`)) === 'Release notes' && (await q<number>(`document.querySelector(${J(`${verRow} .relnotes`)}).tabIndex`)) === 0);
    // The open notes are readable at any scale: a box of 208 px at 13 px (it was 84 px at 12 px, three lines and a half, hardly readable on a Windows PC), and it grows past the first fix's 168 px when the notes are long.
    ck('UI-up-notes-readable', J(await q<unknown>(`(() => { const e = document.querySelector(${J(`${verRow} .relnotes`)}), c = getComputedStyle(e); return { max: c.maxHeight, size: c.fontSize, tall: e.scrollHeight <= 168 || e.clientHeight > 168 }; })()`)) === J({ max: '208px', size: '13px', tall: true }));
    ck('UI-up-notes-close', await click0(`${verRow} .lnk`) && await until(3_000, async () => !(await exists(`${verRow} .relnotes`))));
    // The fade marks text past the box, never a short note (seen 2026-10-28: "Test 0.0.2", one line, was covered by it and looked missing).
    const fade = (): Promise<unknown> => q<unknown>(`(() => { const e = document.querySelector(${J(`${verRow} .relnotes`)}); return e ? { fit: e.hasAttribute('data-fit'), after: getComputedStyle(e, '::after').content } : null; })()`);
    const openNotes = async (text: string): Promise<unknown> => {
      await setApp({ state: { ...AVAIL, notes: text } }, async () => (await verStl())?.text === 'EVE-Cyno 0.9.1 is out.');
      await click0(`${verRow} .lnk`);
      await until(3_000, () => exists(`${verRow} .relnotes`));
      const r = await fade();
      await click0(`${verRow} .lnk`);
      await until(3_000, async () => !(await exists(`${verRow} .relnotes`)));
      return r;
    };
    const LONG = Array.from({ length: 14 }, (_, n) => `- Line ${n + 1} of a long release note.`).join('\n');
    const shortFade = await openNotes('Test 0.0.2'), longFade = await openNotes(LONG);
    ck('UI-up-notes-fade-short', J(shortFade) === J({ fit: true, after: 'none' }), J(shortFade));
    ck('UI-up-notes-fade-long', J(longFade) === J({ fit: false, after: '""' }), J(longFade));
    // Scrolled to its end, the long note's last line is not under the fade.
    await setApp({ state: { ...AVAIL, notes: LONG } }, async () => (await verStl())?.text === 'EVE-Cyno 0.9.1 is out.');
    await click0(`${verRow} .lnk`); await until(3_000, () => exists(`${verRow} .relnotes`));
    await q<unknown>(`(() => { const e = document.querySelector(${J(`${verRow} .relnotes`)}); e.scrollTop = e.scrollHeight; })()`);
    await until(2_000, async () => (J(await fade()) === J({ fit: true, after: 'none' })));
    ck('UI-up-notes-fade-at-end', J(await fade()) === J({ fit: true, after: 'none' }), J(await fade()));
    await click0(`${verRow} .lnk`); await until(3_000, async () => !(await exists(`${verRow} .relnotes`)));
    await setApp({ state: AVAIL }, async () => (await verStl())?.text === 'EVE-Cyno 0.9.1 is out.');
    // ---- UI-up-download-now: one call until the host answers (two clicks and a key), the progress row while it downloads, then "is ready" with
    // Restart now. Nothing opens Discord. (The host's gesture rule is HU-updates-download-now's: a click here may fall in an earlier click's activation window.)
    up.calls.length = 0;
    {
      let open: () => void = () => {};
      up.downloadHold = new Promise<void>(r => { open = r; });
      await q('window.__db = document.querySelector(".spage .g2c > .slab:first-child > .hr:nth-child(2) .gr .btn"); true');
      const pressed = await gq<boolean>('(() => { const b = window.__db; if (!b) return false; b.click(); b.click(); b.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); return true; })()');
      const progress = await until(3_000, async () => (await text1(`${verRow} .upd .stl span`)).startsWith('Downloading 0.9.1'));
      await sleep(200);
      ck('UI-up-download-now-once', pressed && progress && J(up.calls) === J(['downloadNow']) && (await verBtn())?.cls === 'btn sm dis' && !(await exists(`${verRow} .gr .btn`)), `${up.calls.join()} ${J(await verBtn())}`);
      up.downloadHold = null;
      open();
      ck('UI-up-download-now-ready', await until(5_000, async () => (await verStl())?.text === 'EVE-Cyno 0.9.1 is ready. It installs when you quit EVE-Cyno.')
        && J(await verBtn()) === J({ t: 'Restart now', cls: 'btn sm p', aria: null }) && J(up.calls) === J(['downloadNow']) && opened.length === 0, `${up.calls.join()} ${J(await verBtn())} ${opened.join()}`);
      // the old button, pressed once no release is `available`, asks nothing
      ck('UI-up-download-now-guard', await gq<boolean>('(() => { if (!window.__db) return false; window.__db.click(); return true; })()') && (await sleep(250), J(up.calls) === J(['downloadNow'])), up.calls.join());
    }
    ck('UI-up-download-back', await setApp({ state: { ...AVAIL, checkedAt: Date.now() } }, async () => (await dlBtn())?.t === 'Download now'));
    // "Update automatically" on: the page asks the host and draws the host's answer; the line changes and Download now goes (the release downloads by itself)
    up.calls.length = 0;
    ck('UI-up-available-auto-on', await clickG('[data-focus="sw-auto"]') && await until(5_000, async () => (await togOn('sw-auto')) === 'true') && J(up.calls) === J(['setAuto:true'])
      && (await verTexts()).includes('It downloads in the background and installs when you quit EVE-Cyno.') && !(await exists(`${verRow} .gr .btn`)));

    // ---- UI-up-ready and the Restart now risks ------------------------------------------------------------------------------------------------------------
    up.calls.length = 0;
    ck('UI-up-ready', await setApp({ state: { phase: 'ready', version: '0.9.1' } }, async () => (await verStl())?.cls === 'stl ok') && (await verStl())?.text === 'EVE-Cyno 0.9.1 is ready. It installs when you quit EVE-Cyno.'
      && (await verStl())?.icon === '#i-check' && J(await verBtn()) === J({ t: 'Restart now', cls: 'btn sm p', aria: null }) && (await count(`${verRow} > .btn`)) === 1, J(await verBtn()));
    await q('window.__rb = document.querySelector(".btn.p"); true');
    ck('UI-up-restart-repeat', await keyG('.btn.p', 'Enter', true) && await keyG('.btn.p', ' ', true) && (await sleep(200), up.calls.length === 0 && quits === 0), up.calls.join());
    ck('UI-up-restart-now', await clickG('.btn.p') && await until(3_000, () => Promise.resolve(quits === 1)) && J(up.calls) === J(['restartNow']), `${quits} ${up.calls.join()}`);
    ck('UI-up-restart-key', await keyG('.btn.p', 'Enter') && await until(3_000, () => Promise.resolve(quits === 2)) && J(up.calls) === J(['restartNow', 'restartNow']), `${quits} ${up.calls.join()}`);
    // final-fix-B 3: until the host answers, Restart now makes one call, whatever presses it (two clicks and a key)
    {
      up.calls.length = 0;
      let open: () => void = () => {};
      up.restartHold = new Promise<void>(r => { open = r; });
      const pressed = await gq<boolean>(`(() => { const b = document.querySelector('.btn.p'); if (!b) return false; b.click(); b.click(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
      await sleep(300);
      ck('UI-up-restart-once', pressed && J(up.calls) === J(['restartNow']) && quits === 2, `${quits} ${up.calls.join()}`);
      up.restartHold = null;
      open();
      ck('UI-up-restart-once-answered', await until(3_000, () => Promise.resolve(quits === 3)), String(quits));
    }
    // no update ready any more: the button is gone, and the old button does nothing even when it is pressed
    up.calls.length = 0;
    ck('UI-up-restart-gone', await setApp({ state: { phase: 'current', checkedAt: Date.now() } }, async () => !(await exists('.btn.p'))));
    ck('UI-up-restart-guard', await gq<boolean>('(() => { window.__rb.click(); return true; })()') && (await sleep(250), up.calls.length === 0 && quits === 3), `${quits} ${up.calls.join()}`);
    ck('UI-up-restart-only-when-ready', (await count('.btn.p')) === 0);
    up.calls.length = 0;

    // ---- UI-up-check-now: a press asks the host; the page shows the checking state, then the result ---------------------------------------------------------------
    ck('UI-up-check-now', await gq<boolean>(`(() => { const b = document.querySelector(${J(`${verRow} > .btn`)}); b.click(); b.click(); return true; })()`) && await until(3_000, async () => (await verStl())?.text === 'Checking for updates…') && await until(5_000, verHas('Up to date, checked a moment ago')) && J(up.calls) === J(['checkNow']), up.calls.join());

    // ---- UI-up-check-focus: the redraw keeps keyboard focus on Check now, in the disabled form and when the check ends ---------------------------------------
    {
      const active = () => q<{ focus: string | null; dis: boolean; tab: number; text: string } | null>(`(() => { const a = document.activeElement; return a && a !== document.body ? { focus: a.dataset?.focus ?? null, dis: a.classList.contains('dis'), tab: a.tabIndex, text: a.textContent.trim() } : null; })()`);
      await until(5_000, async () => (await verBtn())?.cls === 'btn sm');
      await q(`document.querySelector(${J(`${verRow} > .btn`)}).focus(); true`);
      const start = await active();
      up.calls.length = 0;
      await keyG(`${verRow} > .btn`, 'Enter');
      const checking = await until(3_000, async () => (await verStl())?.text === 'Checking for updates…');
      const mid = await active();
      const ended = await until(5_000, async () => (await verBtn())?.cls === 'btn sm' && (await verStl()) === null);
      const end = await active();
      ck('UI-up-check-focus-start', start?.focus === 'check' && start.text === 'Check now', J(start));
      ck('UI-up-check-focus-during', checking && J(up.calls) === J(['checkNow']) && mid?.focus === 'check' && mid.dis && mid.tab === 0 && mid.text === 'Check now', J(mid));
      ck('UI-up-check-focus-after', ended && end?.focus === 'check' && !end.dis && end.text === 'Check now', J(end));
      // a second press from the keyboard works with no new focus step
      up.calls.length = 0;
      await keyG(`${verRow} > .btn`, ' ');
      ck('UI-up-check-focus-again', await until(3_000, () => Promise.resolve(up.calls.length === 1)) && await until(5_000, async () => (await verBtn())?.cls === 'btn sm' && (await active())?.focus === 'check'), up.calls.join());
    }

    // ---- UI-up-problems: every UpdateState of an error and the manual reasons ------------------------------------------------------------------------------
    const T0 = Date.now() - 30 * 60_000;
    type Prob = { name: string; state: UpdateState; patch?: Partial<AppUpdateView>; cls: string; icon: string; text: string; btn: string | null };
    const LATEST = { version: '0.9.1', released: '2026-10-20T12:00:00Z' };
    const PROB: Prob[] = [
      { name: 'manual-portable', state: { phase: 'manual', version: '0.9.1', reason: 'portable' }, cls: 'stl warn', icon: '#i-down', text: 'EVE-Cyno 0.9.1 is out. This copy cannot update itself (it is not an installed copy).', btn: 'Download it from Discord' },
      { name: 'manual-dev', state: { phase: 'manual', version: '0.9.1', reason: 'dev' }, cls: 'stl warn', icon: '#i-down', text: 'EVE-Cyno 0.9.1 is out. This copy cannot update itself (it runs from a development build).', btn: 'Download it from Discord' },
      { name: 'manual-not-writable', state: { phase: 'manual', version: '0.9.1', reason: 'not_writable' }, cls: 'stl warn', icon: '#i-down', text: 'EVE-Cyno 0.9.1 is out. This copy cannot update itself (its folder cannot be written).', btn: 'Download it from Discord' },
      { name: 'manual-unsupported', state: { phase: 'manual', version: '0.9.1', reason: 'unsupported' }, cls: 'stl warn', icon: '#i-down', text: 'EVE-Cyno 0.9.1 is out. This copy cannot update itself (this system is not supported).', btn: 'Download it from Discord' },
      { name: 'verify-failed', state: { phase: 'error', reason: 'verify_failed', checkedAt: T0 }, cls: 'stl bad', icon: '#i-shieldx', text: 'The update could not be verified. Nothing was installed; EVE-Cyno tries again later.', btn: null },
      { name: 'bad-manifest', state: { phase: 'error', reason: 'bad_manifest', checkedAt: T0 }, cls: 'stl bad', icon: '#i-shieldx', text: 'The update could not be verified. Nothing was installed; EVE-Cyno tries again later.', btn: null },
      { name: 'offline', state: { phase: 'error', reason: 'offline', checkedAt: T0 }, cls: 'stl warn', icon: '#i-wifioff', text: `The update server could not be reached (checked ${clock(T0)}).`, btn: 'Check now' },
      { name: 'unavailable', state: { phase: 'error', reason: 'unavailable', checkedAt: T0 }, cls: 'stl warn', icon: '#i-server', text: `The update server did not answer (checked ${clock(T0)}).`, btn: 'Check now' },
      { name: 'unconfigured', state: { phase: 'error', reason: 'unconfigured', checkedAt: null }, cls: 'stl', icon: '#i-info', text: 'Update checks are not set up in this build.', btn: null },
      { name: 'install-failed', state: { phase: 'error', reason: 'install_failed', checkedAt: T0 }, patch: { latest: LATEST }, cls: 'stl bad', icon: '#i-warn', text: 'The update to 0.9.1 did not install. Check now to try again.', btn: 'Check now' },
      { name: 'rollback', state: { phase: 'error', reason: 'rollback', checkedAt: T0 }, patch: { latest: LATEST }, cls: 'stl bad', icon: '#i-shieldx', text: 'The update server offers an older release than one seen before (0.9.1 on 2026-10-20). Nothing was installed.', btn: 'Check now' },
      { name: 'download-hash', state: { phase: 'error', reason: 'hash_mismatch', checkedAt: T0 }, cls: 'stl warn', icon: '#i-warn', text: 'The update could not be downloaded (the download does not match the signed list). EVE-Cyno tries again later.', btn: 'Check now' },
      { name: 'download-size', state: { phase: 'error', reason: 'too_large', checkedAt: T0 }, cls: 'stl warn', icon: '#i-warn', text: 'The update could not be downloaded (the download is too large). EVE-Cyno tries again later.', btn: 'Check now' },
      { name: 'download-disk', state: { phase: 'error', reason: 'disk', checkedAt: T0 }, cls: 'stl warn', icon: '#i-warn', text: 'The update could not be downloaded (not enough disk space, or the folder cannot be written). EVE-Cyno tries again later.', btn: 'Check now' },
    ];
    const bad: string[] = [];
    for (const p of PROB) {
      up.set({ latest: V0.latest, ...p.patch, state: p.state });
      const ok = await until(4_000, async () => (await verStl())?.text === p.text);
      const s = await verStl();
      const b = await verBtn();
      const gotBtn = b ? b.t : null;
      if (!ok || s?.cls !== p.cls || s.icon !== p.icon || gotBtn !== p.btn || (b && b.cls.includes('dis'))) bad.push(`${p.name}: ${J({ s, b })}`);
    }
    ck('UI-up-problems', bad.length === 0, bad.join(' | ').slice(0, 480));
    // The Discord button is the manual states' (a copy that cannot apply a download), and it opens the invite; there is no Download now there.
    up.set({ latest: V0.latest, state: { phase: 'manual', version: '0.9.1', reason: 'not_writable' } });
    ck('UI-up-discord', await until(4_000, async () => (await verBtn())?.t === 'Download it from Discord') && !(await exists(`${verRow} .gr .btn`)) && await clickG(`${verRow} > .btn`)
      && await until(3_000, () => Promise.resolve(opened.length === 1)) && opened[0].startsWith('https://discord.gg/'), opened.join());
    opened.length = 0;
    // checks off: the state line says so, and there is no Check now
    up.set({ latest: V0.latest, check: false, state: { phase: 'current', checkedAt: Date.now() } });
    ck('UI-up-checks-off', await until(4_000, async () => (await verStl())?.text === 'Update checks are off.') && (await verStl())?.icon === '#i-power' && (await verBtn()) === null && (await togOn('sw-check')) === 'false');
    up.set({ check: true });
    await until(4_000, async () => (await togOn('sw-check')) === 'true');

    // ---- UI-up-switches: drawn from the host's event, not from the click -------------------------------------------------------------------------------------------
    up.set({ state: { phase: 'current', checkedAt: Date.now() }, auto: true });
    await until(3_000, async () => (await togOn('sw-auto')) === 'true');
    up.calls.length = 0;
    ck('UI-up-switch-check', await clickG('[data-focus="sw-check"]') && await until(4_000, async () => (await togOn('sw-check')) === 'false') && J(up.calls) === J(['setCheck:false'])
      && (await verStl())?.text === 'Update checks are off.', up.calls.join());
    ck('UI-up-switch-check-back', await clickG('[data-focus="sw-check"]') && await until(4_000, async () => (await togOn('sw-check')) === 'true') && J(up.calls) === J(['setCheck:false', 'setCheck:true']));
    ck('UI-up-switch-auto', await clickG('[data-focus="sw-auto"]') && await until(4_000, async () => (await togOn('sw-auto')) === 'false') && up.calls.at(-1) === 'setAuto:false'
      && await clickG('[data-focus="sw-auto"]') && await until(4_000, async () => (await togOn('sw-auto')) === 'true') && up.calls.at(-1) === 'setAuto:true', up.calls.join());
    // the host refuses: the press reaches it, the switch stays as the host's last word; when the host's view moves on by itself, the page follows
    up.refuse = true;
    up.calls.length = 0;
    await clickG('[data-focus="sw-check"]');
    await clickG('[data-focus="sw-auto"]');
    await sleep(500);
    ck('UI-up-switch-not-local', J(up.calls) === J(['setCheck:false', 'setAuto:false']) && (await togOn('sw-check')) === 'true' && (await togOn('sw-auto')) === 'true' && (await exists('[data-focus="sw-check"].on')), up.calls.join());
    up.refuse = false;
    up.set({ check: false, auto: false });
    ck('UI-up-switch-follows-host', await until(4_000, async () => (await togOn('sw-check')) === 'false' && (await togOn('sw-auto')) === 'false'));
    up.set({ check: true, auto: true });
    await until(4_000, async () => (await togOn('sw-check')) === 'true');
    // a held key's repeat presses nothing again
    up.calls.length = 0;
    await keyG('[data-focus="sw-check"]', 'Enter', true);
    await keyG('[data-focus="sw-auto"]', ' ', true);
    await sleep(250);
    ck('UI-up-switch-repeat', up.calls.length === 0, up.calls.join());
    ck('UI-up-switch-key', await keyG('[data-focus="sw-auto"]', ' ') && await until(3_000, async () => up.calls.at(-1) === 'setAuto:false'), up.calls.join());
    up.set({ auto: true });
    await until(3_000, async () => (await togOn('sw-auto')) === 'true');

    // ---- UI-up-plugins: the rows, their buttons and the index lines ----------------------------------------------------------------------------------
    const HTML_NAME = '<b>Bold</b> <img src=x onerror="window.__xss=2">';
    const ROWS: PluginUpdateRow[] = [
      plugin('p.fleets', 'Fleets'),
      plugin('p.abyss', 'Abyss', { colorClass: 'c-abyss', from: '0.9.4', to: '1.0.0', review: true, newPermissions: true }),
      plugin('p.intel', 'Intel', { colorClass: 'c-intel', from: '1.3.2', to: '1.4.0', skipped: true }),
      plugin('p.multi', 'Multi-client', { colorClass: 'c-multi', from: '1.0.3', to: '1.0.4', phase: 'downloading', progress: { received: Math.round(1.2 * MB), total: Math.round(3.4 * MB) } }),
      plugin('p.watch', 'Market Watch', { colorClass: 'c-fit', from: '1.0.2', to: '1.0.3', phase: 'staged' }),
      plugin('p.moon', 'Moon Planner', { from: '0.6.0', to: '0.6.1', phase: 'applying' }),
      plugin('p.jf', 'JF Transport', { colorClass: 'c-jf', from: '0.8.1', to: '0.9.0', phase: 'failed', error: 'hash_mismatch' }),
      plugin('p.html', HTML_NAME, { from: '2.0.0', to: '2.0.1' }),
    ];
    rows(ROWS);
    const rowSel = (id: string) => `${PL} .hr[data-plugin="${id}"]`;
    const rowInfo = (id: string) => q<{ name: string; mid: string; btn: string | null; cls: string | null; title: string | null; aria: string | null; spin: boolean; w: string | null; kids: number } | null>(`(() => {
      const r = document.querySelector(${J(rowSel(id))}); if (!r) return null; const b = r.querySelector(':scope > .btn'); const mid = r.querySelector('.gr');
      return { name: r.querySelector('.pn2').textContent.trim(), mid: mid.textContent.trim(), btn: b ? b.textContent.trim() : null, cls: b ? b.className.trim() : null, title: b ? b.title : null, aria: b ? b.getAttribute('aria-disabled') : null,
        spin: !!r.querySelector('.stl .spin'), w: r.querySelector('.meter i')?.style.width ?? null, kids: r.querySelector('.pn2').children.length }; })()`);
    ck('UI-up-plugins-rows', await until(5_000, async () => (await count(`${PL} .hr[data-plugin]`)) === ROWS.length) && J(await texts(`${PL} > h4`)) === J(['Plugins']), String(await count(`${PL} .hr[data-plugin]`)));
    const exp: Record<string, { mid: string; btn: string | null; cls: string | null }> = {
      'p.fleets': { mid: '1.1.0 to 1.2.0', btn: 'Update', cls: 'btn sm g' },
      'p.abyss': { mid: '0.9.4 to 1.0.0 · asks for new permissions', btn: 'Review', cls: 'btn sm g' },
      'p.intel': { mid: '1.3.2 to 1.4.0 · skipped', btn: 'Update anyway', cls: 'btn sm' },
      'p.multi': { mid: 'Downloading 1.0.4: 1.2 of 3.4 MB', btn: null, cls: null },
      'p.watch': { mid: '1.0.2 to 1.0.3 · ready; it applies when Market Watch stops or at the next start', btn: 'Update now', cls: 'btn sm g' },
      'p.moon': { mid: 'Applying 0.6.1…', btn: null, cls: null },
      'p.jf': { mid: 'Could not update to 0.9.0: the download does not match the signed list.', btn: 'Retry', cls: 'btn sm g' },
    };
    const rowBad: string[] = [];
    for (const [id, e] of Object.entries(exp)) { const r = await rowInfo(id); if (!r || r.mid !== e.mid || r.btn !== e.btn || r.cls !== e.cls) rowBad.push(`${id}: ${J(r)}`); }
    ck('UI-up-plugins-phases', rowBad.length === 0, rowBad.join(' | ').slice(0, 480));
    const dl = await rowInfo('p.multi');
    const ap = await rowInfo('p.moon');
    ck('UI-up-plugins-progress', dl?.w === '35%' && ap?.spin === true && (await exists(`${PL} .note`)), J({ dl, ap }));
    ck('UI-up-a11y-row-progress', J(await q(`(() => { const m = document.querySelector(${J(`${rowSel('p.multi')} .meter`)}); return m && ['role', 'aria-valuenow', 'aria-valuemin', 'aria-valuemax', 'aria-label'].map(a => m.getAttribute(a)); })()`)) === J(['progressbar', '35', '0', '100', 'Downloading Multi-client 1.0.4'])
      && (await q<string[]>(`['p.moon', 'p.jf'].map(id => document.querySelector('.hr[data-plugin="' + id + '"] .stl')?.getAttribute('aria-live'))`)).every(x => x === 'polite'));
    ck('UI-up-plugins-staged-title', (await rowInfo('p.watch'))?.title === 'Restarts Market Watch to apply 1.0.3');
    const hn = await rowInfo('p.html');
    ck('UI-up-plugins-text-only', hn?.name === HTML_NAME && hn.kids === 1 && (await count(`${PL} img`)) === 0 && (await count(`${PL} b`)) === 1 && !(await q<boolean>('window.__xss === 2')), J(hn)); // the one <b> is the "Update plugins automatically" label
    ck('UI-up-plugins-no-keep', !(await q<boolean>(`/\\bKeep\\b/.test(document.querySelector('.spage').textContent)`)));
    // the buttons call the host: Update, Review, Update now and Retry plainly, Update anyway with force
    pu.calls.length = 0;
    const press = async (id: string) => clickG(`${rowSel(id)} > .btn`);
    ck('UI-up-plugins-calls', await press('p.fleets') && await press('p.abyss') && await press('p.watch') && await press('p.jf') && await press('p.intel') && await until(3_000, () => Promise.resolve(pu.calls.length === 5))
      && J(pu.calls) === J([{ id: 'p.fleets', force: false }, { id: 'p.abyss', force: false }, { id: 'p.watch', force: false }, { id: 'p.jf', force: false }, { id: 'p.intel', force: true }]), J(pu.calls));
    // a held key's repeat does not press Update again; one press does
    pu.calls.length = 0;
    ck('UI-up-plugins-repeat', await keyG(`${rowSel('p.fleets')} > .btn`, 'Enter', true) && await keyG(`${rowSel('p.abyss')} > .btn`, ' ', true) && (await sleep(250), pu.calls.length === 0), J(pu.calls));
    ck('UI-up-plugins-key', await keyG(`${rowSel('p.fleets')} > .btn`, 'Enter') && await until(3_000, () => Promise.resolve(pu.calls.length === 1)) && pu.calls[0].id === 'p.fleets', J(pu.calls));
    // One press, one call, until the host answers or fails (Update, Review, Update now, Retry, Update anyway); a redraw in between does not reset it
    {
      const ids = ['p.fleets', 'p.abyss', 'p.watch', 'p.jf', 'p.intel'];
      const dbl = (id: string) => gq<boolean>(`(() => { const b = document.querySelector(${J(`${rowSel(id)} > .btn`)}); if (!b) return false; b.click(); b.click(); return true; })()`);
      const once = (id: string) => clickG(`${rowSel(id)} > .btn`);
      let release: () => void = () => {};
      pu.hold = new Promise<void>(r => { release = r; });
      pu.calls.length = 0;
      for (const id of ids) await dbl(id);
      await until(3_000, () => Promise.resolve(pu.calls.length >= 5));
      await sleep(200);
      ck('UI-up-inflight-double', J(pu.calls.map(c => c.id)) === J(ids), J(pu.calls));
      rows(ROWS); // the host's word moves on: the page draws again (new buttons)
      await sleep(250);
      for (const id of ids) await once(id);
      await sleep(300);
      ck('UI-up-inflight-redraw', pu.calls.length === 5, J(pu.calls));
      pu.hold = null; release();
      await sleep(400);
      pu.calls.length = 0;
      await once('p.fleets');
      ck('UI-up-inflight-clears', await until(3_000, () => Promise.resolve(pu.calls.length === 1)), J(pu.calls));
      await sleep(300);
      pu.failNext = true;
      await once('p.abyss');
      await until(3_000, () => Promise.resolve(pu.calls.length === 2));
      await sleep(300);
      await once('p.abyss');
      ck('UI-up-inflight-clears-on-failure', await until(3_000, () => Promise.resolve(pu.calls.length === 3)), J(pu.calls));
      await sleep(300);
    }
    // the identity sub-lines
    rows([
      plugin('p.watch2', 'Market Watch', { from: '1.0.2', to: '1.0.3', review: true, identity: { manual: false, author: { from: 'A', to: 'B' } } }),
      plugin('p.moon2', 'Moon Planner', { from: '0.6.0', to: '0.6.1', review: true, identity: { manual: true } }),
      plugin('p.board', 'Fleet Board', { from: '0.8.0', to: '0.8.1', review: true, identity: { manual: true, name: { from: 'Fleet Board', to: 'Fleet B0ard', lookalike: true } } }),
      plugin('p.both', 'Both', { from: '1.0.0', to: '1.0.1', review: true, identity: { manual: false, author: { from: 'A', to: 'B' }, name: { from: 'X', to: 'Y' } } }),
      plugin('p.rev', 'Review Only', { from: '1.0.0', to: '1.0.1', review: true }),
      // A copy installed by hand whose author or name also changed reads both (the tag keeps its precedence: "changed")
      plugin('p.ma', 'Hand Author', { from: '1.0.0', to: '1.0.1', review: true, identity: { manual: true, author: { from: 'A', to: 'B' } } }),
      plugin('p.mn', 'Hand Name', { from: '1.0.0', to: '1.0.1', review: true, identity: { manual: true, name: { from: 'X', to: 'Y' } } }),
      plugin('p.man', 'Hand Both', { from: '1.0.0', to: '1.0.1', review: true, identity: { manual: true, author: { from: 'A', to: 'B' }, name: { from: 'X', to: 'Y' } } }),
      plugin('p.map', 'Hand Perms', { from: '1.0.0', to: '1.0.1', review: true, newPermissions: true, identity: { manual: true, author: { from: 'A', to: 'B' } } }),
    ]);
    ck('UI-up-plugins-identity', await until(4_000, async () => (await count(`${PL} .hr[data-plugin]`)) === 9)
      && J((await Promise.all(['p.watch2', 'p.moon2', 'p.board', 'p.both', 'p.rev', 'p.ma', 'p.mn', 'p.man', 'p.map'].map(async id => (await rowInfo(id))?.mid)))) === J([
        '1.0.2 to 1.0.3 · author changed', '0.6.0 to 0.6.1 · changed (installed by hand)', '0.8.0 to 0.8.1 · looks alike', '1.0.0 to 1.0.1 · author and name changed', '1.0.0 to 1.0.1 · needs review',
        '1.0.0 to 1.0.1 · changed (installed by hand) · author changed', '1.0.0 to 1.0.1 · changed (installed by hand) · name changed',
        '1.0.0 to 1.0.1 · changed (installed by hand) · author and name changed', '1.0.0 to 1.0.1 · changed (installed by hand) · author changed · asks for new permissions']),
      J(await Promise.all(['p.ma', 'p.mn', 'p.man', 'p.map'].map(async id => (await rowInfo(id))?.mid))));
    ck('UI-up-plugins-no-keep-identity', !(await q<boolean>(`/\\bKeep\\b/.test(document.querySelector('.spage').textContent)`))); // a row that changes who made the plugin never offers Keep: only the prompt the host opens can
    // A failed row offers Retry only where a retry can succeed, and keeps what the row said before (who changed, new permissions)
    {
      const fl = (id: string, name: string, error: PluginUpdateRow['error'], o: Partial<PluginUpdateRow> = {}) => plugin(id, name, { phase: 'failed', error, ...o });
      rows([
        fl('f.rev', 'F Revoked', 'revoked'), fl('f.bi', 'F Built-in', 'built_in'), fl('f.nf', 'F Not found', 'not_found'),
        fl('f.ref', 'F Refused', 'refused'), fl('f.busy', 'F Busy', 'busy'), fl('f.off', 'F Off', 'not_allowed'),
        fl('f.perm', 'F Perms', 'disk', { review: true, newPermissions: true }),
        fl('f.id', 'F Identity', 'hash_mismatch', { review: true, identity: { manual: false, author: { from: 'A', to: 'B' } } }),
        fl('f.plain', 'F Plain', 'hash_mismatch'),
      ]);
      const FID = ['f.rev', 'f.bi', 'f.nf', 'f.ref', 'f.busy', 'f.off', 'f.perm', 'f.id', 'f.plain'];
      await until(4_000, async () => (await count(`${PL} .hr[data-plugin]`)) === FID.length);
      const subOf = (id: string) => q<string | null>(`document.querySelector(${J(`${rowSel(id)} .gr > .sub`)})?.textContent.trim() ?? null`);
      const stlOf = (id: string) => text1(`${rowSel(id)} .gr > .stl`);
      ck('UI-up-failed-retry-only-when-useful', J(await Promise.all(FID.map(async id => (await rowInfo(id))?.btn))) === J([null, null, null, 'Retry', 'Retry', 'Retry', 'Retry', 'Retry', 'Retry']), J(await Promise.all(FID.map(async id => (await rowInfo(id))?.btn))));
      ck('UI-up-failed-reasons', J(await Promise.all(['f.rev', 'f.bi', 'f.nf', 'f.ref', 'f.busy', 'f.off'].map(stlOf))) === J([
        'Could not update to 1.2.0: that version was revoked.', 'Could not update to 1.2.0: a bundled plugin updates with EVE-Cyno.', 'Could not update to 1.2.0: it is no longer listed.',
        'Could not update to 1.2.0: the app could not load the new version.', 'Could not update to 1.2.0: another install is running.', 'Could not update to 1.2.0: updating is off.']));
      ck('UI-up-failed-keeps-sub', J(await Promise.all(['f.perm', 'f.id', 'f.plain', 'f.rev'].map(subOf))) === J(['1.1.0 to 1.2.0 · asks for new permissions', '1.1.0 to 1.2.0 · author changed', null, null])
        && (await stlOf('f.perm')) === 'Could not update to 1.2.0: not enough disk space, or the folder cannot be written.', J(await Promise.all(['f.perm', 'f.id', 'f.plain', 'f.rev'].map(subOf))));
    }
    // 12-fix test gap: a prerelease is written in full wherever the Updates page names a version (a cut at the first hyphen belongs to the Plugins page's Status tag only)
    {
      const B1 = '1.0.0-beta.1', B2 = '1.0.0-beta.2';
      const pb = (id: string, name: string, o: Partial<PluginUpdateRow> = {}) => plugin(id, name, { from: B1, to: B2, ...o });
      rows([
        pb('b.up', 'Beta Plain'), pb('b.rev', 'Beta Review', { review: true }), pb('b.skip', 'Beta Skipped', { skipped: true }), pb('b.stage', 'Beta Staged', { phase: 'staged' }),
        pb('b.dl', 'Beta Download', { phase: 'downloading' }), pb('b.dlp', 'Beta Progress', { phase: 'downloading', progress: { received: MB, total: 4 * MB } }),
        pb('b.ap', 'Beta Applying', { phase: 'applying' }), pb('b.fail', 'Beta Failed', { phase: 'failed', error: 'hash_mismatch' }),
      ]);
      await until(4_000, async () => (await count(`${PL} .hr[data-plugin]`)) === 8);
      const info = await Promise.all(['b.up', 'b.rev', 'b.skip', 'b.stage', 'b.dl', 'b.dlp', 'b.ap', 'b.fail'].map(rowInfo));
      const aria = await q<(string | null)[]>(`['b.up', 'b.rev', 'b.skip', 'b.stage'].map(id => document.querySelector('.hr[data-plugin="' + id + '"] > .btn')?.getAttribute('aria-label') ?? null)`);
      ck('UI-up-prerelease-rows', J(info.map(i => i?.mid)) === J([
        `${B1} to ${B2}`, `${B1} to ${B2} · needs review`, `${B1} to ${B2} · skipped`, `${B1} to ${B2} · ready; it applies when Beta Staged stops or at the next start`,
        `Downloading ${B2}…`, `Downloading ${B2}: 1.0 of 4.0 MB`, `Applying ${B2}…`, `Could not update to ${B2}: the download does not match the signed list.`]), J(info.map(i => i?.mid)));
      ck('UI-up-prerelease-labels', J(aria) === J([`Update Beta Plain to ${B2}`, `Review Beta Review to ${B2}`, `Update anyway Beta Skipped to ${B2}`, `Update now Beta Staged to ${B2}`]) && info[3]?.title === `Restarts Beta Staged to apply ${B2}`, J({ aria, t: info[3]?.title }));
    }
    // the index line in its seven variants
    const idxLine = () => text1(`${PL} > .hr:nth-last-child(2) .gr`);
    const at = Date.now();
    const lines: [string, Partial<PuView>, boolean][] = [
      ['6 plugins are up to date. Signed index verified, 2 minutes ago.', { index: { phase: 'ok', held: held(at - 2 * 60_000), checkedAt: at } as never, upToDate: 6 }, true],
      ['1 plugin is up to date. Signed index verified, 2 minutes ago.', { upToDate: 1 }, true],
      ['Checking the plugin list…', { index: { phase: 'checking', held: held(at - 2 * 60_000) } as never }, true],
      ['Plugin list not reachable, last verified 3 days ago.', { index: { phase: 'error', reason: 'offline', held: held(at - 3 * 86_400_000), checkedAt: at } as never }, true],
      ['Plugin list not reachable.', { index: { phase: 'error', reason: 'unavailable', held: null, checkedAt: at } as never }, true],
      ['Plugin list not verified.', { index: { phase: 'error', reason: 'verify_failed', held: null, checkedAt: at } as never }, true],
      ['Plugin list out of date.', { index: { phase: 'stale', held: held(at - 70 * 86_400_000), checkedAt: at } as never }, true],
      ['Plugin list not saved, last verified 3 days ago.', { index: { phase: 'error', reason: 'disk', held: held(at - 3 * 86_400_000), checkedAt: at } as never }, true],
      ['Update checks are off.', { index: { phase: 'ok', held: held(at - 2 * 60_000), checkedAt: at } as never }, false],
    ];
    const lineBad: string[] = [];
    for (const [text, patch, checks] of lines) {
      if (!checks) up.set({ check: false });
      pu.set(patch);
      if (!(await until(4_000, async () => (await idxLine()) === text))) lineBad.push(`${text} <> ${await idxLine()}`);
    }
    ck('UI-up-plugins-index', lineBad.length === 0, lineBad.join(' | ').slice(0, 480));
    // The update settings could not be read yet: the plugin part says so too, not "off".
    up.set({ check: false, unread: true });
    pu.set({ index: { phase: 'ok', held: held(at - 2 * 60_000), checkedAt: at } as never });
    ck('UI-up-plugins-index-unread-is-not-off', await until(4_000, async () => (await idxLine()) === 'The update settings could not be read yet. EVE-Cyno tries again.'), String(await idxLine()));
    up.set({ check: true, unread: undefined });
    ck('UI-up-a11y-index-live', (await q<string | null>(`document.querySelector(${J(`${PL} > .hr:nth-last-child(2) .gr`)})?.getAttribute('aria-live') ?? null`)) === 'polite');
    up.set({ check: true });
    pu.set({ index: { phase: 'ok', held: held(at - 2 * 60_000), checkedAt: at } as never, upToDate: 6 });
    // "Update plugins automatically": drawn from the host's answer, with its explanation sentence
    const autoSel = `${PL} [data-focus="sw-plugins"]`;
    ck('UI-up-plugins-auto', (await q<string>(`document.querySelector(${J(autoSel)}).getAttribute('aria-checked')`)) === 'true'
      && (await text1(`${PL} > .hr:last-child .sub`)) === 'Updates that ask for new permissions, change who made the plugin or replace a copy installed by hand wait for you to review them');
    pu.autoCalls.length = 0;
    ck('UI-up-plugins-auto-off', await clickG(autoSel) && await until(4_000, async () => (await q<string>(`document.querySelector(${J(autoSel)}).getAttribute('aria-checked')`)) === 'false') && J(pu.autoCalls) === J([false]));
    pu.refuseAuto = true;
    await clickG(autoSel);
    await sleep(400);
    ck('UI-up-plugins-auto-not-local', J(pu.autoCalls) === J([false, true]) && (await q<string>(`document.querySelector(${J(autoSel)}).getAttribute('aria-checked')`)) === 'false');
    pu.refuseAuto = false;
    pu.set({ auto: true });
    ck('UI-up-plugins-auto-follows', await until(4_000, async () => (await q<string>(`document.querySelector(${J(autoSel)}).getAttribute('aria-checked')`)) === 'true'));

    // ---- UI-up-gate: while the install gate is closed Update, Review, Update anyway, Update now and Retry are the .dis form with the reason ------------------
    rows(ROWS.filter(r => r.id !== 'p.html'));
    await until(3_000, async () => (await count(`${PL} .hr[data-plugin]`)) === ROWS.length - 1);
    const WHY = 'Updating is off: the plugin list could not be verified';
    pu.calls.length = 0;
    setGate('verify_failed', { phase: 'error', reason: 'verify_failed', held: null, checkedAt: at });
    const btns = () => q<{ id: string; t: string; cls: string; title: string; aria: string | null; role: string | null; tab: number }[]>(`[...document.querySelectorAll(${J(`${PL} .hr[data-plugin] > .btn`)})].map(b => ({ id: b.parentElement.dataset.plugin, t: b.textContent.trim(), cls: b.className.trim(), title: b.title, aria: b.getAttribute('aria-disabled'), role: b.getAttribute('role'), tab: b.tabIndex }))`);
    ck('UI-up-gate-closed', await until(4_000, async () => (await btns()).length === 5 && (await btns()).every(b => b.cls === 'btn sm dis')), J(await btns()));
    const gb = await btns();
    ck('UI-up-gate-reason', gb.every(b => b.aria === 'true' && b.title === WHY && !b.cls.split(' ').includes('g')) && J(gb.map(b => b.t)) === J(['Update', 'Review', 'Update anyway', 'Update now', 'Retry']), J(gb));
    const line = await q<{ cls: string; icon: string; text: string } | null>(`(() => { const e = document.querySelector(${J(`${PL} > .stl`)}); return e ? { cls: e.className.trim(), icon: e.querySelector('use').getAttribute('href'), text: e.textContent.trim() } : null; })()`);
    ck('UI-up-gate-line', J(line) === J({ cls: 'stl bad', icon: '#i-shieldx', text: WHY }), J(line));
    ck('UI-up-a11y-dis-buttons', gb.every(b => b.role === 'button' && b.tab === 0) && (await q<string | null>(`document.querySelector(${J(`${PL} > .stl`)})?.getAttribute('aria-live') ?? null`)) === 'polite', J(gb));
    for (const id of ['p.fleets', 'p.abyss', 'p.intel', 'p.watch', 'p.jf']) { await clickG(`${rowSel(id)} > .btn`); await keyG(`${rowSel(id)} > .btn`, 'Enter'); await keyG(`${rowSel(id)} > .btn`, ' '); }
    await sleep(300);
    ck('UI-up-gate-no-calls', pu.calls.length === 0, J(pu.calls));
    { const r = await q<CursorReport>(cursorJs(['.spage .tog', '.spage .btn.dis[title]', '.snav .si'])); ck('UI-cursor', cursorOk(r, true), J(r)); }
    // the other reasons: a warning (offline, stale) or the older-list one
    setGate('open', { phase: 'error', reason: 'offline', held: null, checkedAt: at });
    ck('UI-up-gate-offline', await until(4_000, async () => (await text1(`${PL} > .stl`)) === 'Updating is off: the marketplace is not reachable') && (await exists(`${PL} > .stl.warn`)) && (await q<string>(`document.querySelector(${J(`${PL} > .stl use`)}).getAttribute('href')`)) === '#i-wifioff');
    setGate('stale', { phase: 'stale', held: held(at - 70 * 86_400_000), checkedAt: at } as never);
    ck('UI-up-gate-stale', await until(4_000, async () => (await text1(`${PL} > .stl`)) === 'Updating is off: the plugin list is out of date') && (await exists(`${PL} > .stl.warn`)));
    // the gate opens again: the buttons are on, the line goes
    setGate('open', { phase: 'ok', held: held(at - 2 * 60_000), checkedAt: at } as never);
    ck('UI-up-gate-open', await until(4_000, async () => !(await exists(`${PL} > .stl`)) && (await count(`${PL} .hr[data-plugin] > .btn.dis`)) === 0 && (await count(`${PL} .hr[data-plugin] > .btn`)) === 5));
    // a page that still thinks the gate is open while the host's is closed: the host answers `not_allowed`, the page survives and keeps what the host says
    pu.gateOpen = false;
    pu.calls.length = 0;
    // (the stand-in does what the real host does: the row's track fails with `not_allowed`, the view changes and is announced; the page then draws that word)
    ck('UI-up-gate-host-refuses', await clickG(`${rowSel('p.fleets')} > .btn`) && await until(3_000, () => Promise.resolve(pu.calls.length === 1))
      && await until(3_000, async () => (await text1(`${rowSel('p.fleets')} .gr > .stl`)) === 'Could not update to 1.2.0: updating is off.')
      && (await rowInfo('p.fleets'))?.btn === 'Retry' && (await count(`${PL} .hr[data-plugin]`)) === ROWS.length - 1, J(await rowInfo('p.fleets')));
    pu.gateOpen = true;
    rows(ROWS.filter(r => r.id !== 'p.html'));

    // ---- UI-up-destroy: leaving the page removes its host-event listeners (the bridge counts the live ones) and its "N minutes ago" timer (`setTimeout` is wrapped in the page) ------
    {
      await q<boolean>(`(() => {
        if (window.__spy) return true;
        const S = window.__spy = { live: new Map() };
        const st = window.setTimeout.bind(window), ct = window.clearTimeout.bind(window);
        window.setTimeout = (fn, ms, ...a) => { const mine = typeof fn === 'function' && String(fn).includes('up-page'); const id = st((...b) => { S.live.delete(id); return fn(...b); }, ms, ...a); if (mine) S.live.set(id, ms); return id; };
        window.clearTimeout = id => { S.live.delete(id); return ct(id); };
        return true;
      })()`);
      const seen = () => q<{ app: number; plug: number; timers: number }>(`import('./js/bridge.js').then(m => { const s = m.subscriptions(); return { app: s['updates.app.changed'] ?? 0, plug: s['market.updates.changed'] ?? 0, timers: window.__spy.live.size }; })`);
      up.set({ state: { phase: 'current', checkedAt: Date.now() - 90_000 } });
      const toCharacters = async (): Promise<boolean> => { await click0('.snav .si', 0); return until(5_000, async () => (await route()) === 'settings:characters'); };
      const toUpdates = async (): Promise<boolean> => { await click0('.snav .si', (await texts('.snav .si')).indexOf('Updates')); return until(5_000, async () => (await route()) === 'settings:updates' && (await exists('.g2c .slab'))); };
      await toCharacters(); // the page leaves
      const away = await seen();
      // away.app is what stays when the page is gone: only the title bar's busy.ts subscriber (permanent on every host page since the motion work), so the page's own count is relative to it
      ck('UI-up-destroy-baseline', away.app === 1 && away.timers === 0, J(away));
      await toUpdates();
      await until(3_000, async () => (await seen()).timers > 0);
      const here = await seen();
      ck('UI-up-destroy-mounted', here.app === away.app + 1 && here.plug === away.plug + 1 && here.timers === 1, J({ away, here }));
      await toCharacters();
      const gone = await seen();
      ck('UI-up-destroy-listeners', gone.app === away.app && gone.plug === away.plug, J({ away, gone }));
      ck('UI-up-destroy-timer', gone.timers === 0, J(gone));
      await toUpdates();
    }

    // ---- UI-up-seq: an answer asked before a newer event never overwrites it (the Marketplace page's viewSeq) ------------------------------------------------------
    let holdApp: Promise<void> | null = null, releaseApp: () => void = () => {};
    let holdPlug: Promise<void> | null = null, releasePlug: () => void = () => {};
    const origApp = handlers.get('updates.app')!, origPlug = handlers.get('market.updates')!;
    handlers.set('updates.app', async (p, w, s, m) => { const r = await origApp(p, w, s, m); if (holdApp) await holdApp; return r; });
    handlers.set('market.updates', async (p, w, s, m) => { const r = await origPlug(p, w, s, m); if (holdPlug) await holdPlug; return r; });
    up.set({ state: { phase: 'current', checkedAt: Date.now() } });
    rows([plugin('p.old', 'Old Row')]);
    await until(3_000, async () => (await exists(rowSel('p.old'))));
    holdApp = new Promise<void>(r => { releaseApp = r; });
    holdPlug = new Promise<void>(r => { releasePlug = r; });
    await click0('.snav .si', 0); // Characters: the Updates page goes
    await until(5_000, async () => (await route()) === 'settings:characters');
    await click0('.snav .si', (await texts('.snav .si')).indexOf('Updates')); // back: the page asks again, and the answers are held
    await until(5_000, async () => (await route()) === 'settings:updates');
    await sleep(200);
    up.set({ state: { phase: 'ready', version: '0.9.7' } }); // the newer word, by event
    rows([plugin('p.new', 'New Row')]);
    ck('UI-up-seq-event', await until(4_000, async () => (await exists('.btn.p')) && (await exists(rowSel('p.new')))));
    releaseApp(); releasePlug(); // the older answers arrive now
    await sleep(500);
    ck('UI-up-seq-app', await exists('.btn.p') && (await verStl())?.text === 'EVE-Cyno 0.9.7 is ready. It installs when you quit EVE-Cyno.', J(await verTexts()));
    ck('UI-up-seq-plugins', await exists(rowSel('p.new')) && !(await exists(rowSel('p.old'))));
    holdApp = null; holdPlug = null;
    handlers.set('updates.app', origApp); handlers.set('market.updates', origPlug);
    up.set({ state: { phase: 'current', checkedAt: Date.now() } });
    rows(ROWS.filter(r => r.id !== 'p.html'));
    await until(3_000, async () => !(await exists('.btn.p')));

    // ---- UI-up-narrow -----------------------------------------------------------------------------------------------------------------------------
    up.set({ state: { phase: 'ready', version: '0.9.1' } });
    ck('UI-up-narrow', await sizeTo(960, 600, 'narrow') && await until(5_000, () => exists('.spage.n1 .g2c')) && !(await exists('.snav'))
      && (await texts('.stabs span:not([hidden])')).includes('Updates') && (await text1('.stabs span.on')) === 'Updates' && (await text1('.spage h1')) === 'Updates'
      && await until(5_000, () => exists('.spage.n1 .btn.p')) && (await count('.spage.n1 .g2c > .slab')) === 2 && (await q<string>(`document.querySelector('.spage .g2c').style.gridTemplateColumns`)).startsWith('1fr')
      && (await count('.spage.n1 .hr[data-plugin]')) === ROWS.length - 1, J(await texts('.stabs span')));
    ck('UI-up-narrow-tab', await click0('.stabs span', (await texts('.stabs span')).indexOf('About')) && await until(4_000, async () => (await route()) === 'settings:about')
      && await click0('.stabs span', (await texts('.stabs span')).indexOf('Updates')) && await until(4_000, async () => (await route()) === 'settings:updates' && (await exists('.spage.n1 .g2c .slab'))));
    { const r = await q<CursorReport>(cursorJs(['.stabs span', '.spage .tog', '.spage .btn'])); ck('UI-cursor-narrow', cursorOk(r), J(r)); }
    up.set({ state: { phase: 'current', checkedAt: Date.now() } });
    await sizeTo(1280, 800, 'g3');
    ck('UI-up-wide-again', await until(5_000, () => exists('.snav')) && (await text1('.snav .si.on')) === 'Updates' && await until(5_000, () => exists('.spage .g2c .slab')));

    // ---- UI-up-palette: the host row "Settings, Updates"; the typed text is a value, never markup ---------------------------------------------------------------
    await click0('.rail .ri.host[title="Home"]');
    await until(5_000, async () => (await route()) === 'home');
    const palette = async (): Promise<boolean> => { await q(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true })); true`); return until(5_000, () => exists('.pal input')); };
    const palType = (t: string) => q<boolean>(`(() => { const i = document.querySelector('.pal input'); i.value = ${J(t)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const palRows = () => texts('.pal .pr b');
    ck('UI-up-palette-row', await palette() && await until(3_000, async () => (await palRows()).includes('Settings, Updates')), J(await palRows()));
    await palType('updat');
    ck('UI-up-palette-find', await until(3_000, async () => J(await palRows()) === J(['Settings, Updates'])), J(await palRows()));
    await q(`document.querySelector('.pal input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); true`);
    ck('UI-up-palette-run', await until(5_000, async () => (await route()) === 'settings:updates' && (await exists('.spage .g2c .slab'))) && await until(3_000, async () => !(await exists('.pal'))), String(await route()));
    await click0('.rail .ri.host[title="Home"]');
    await until(5_000, async () => (await route()) === 'home');
    const EVIL = '<img src=x onerror=window.__xss=3>';
    ck('UI-up-palette-text-only', await palette() && await palType(EVIL) && await until(3_000, async () => (await count('.pal .pr')) === 0) && (await count('.pal img')) === 0 && (await count('img')) === 0 && !(await q<boolean>('window.__xss === 3')));
    await q(`document.querySelector('.scrim')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); true`);

    // ---- UI-up-dn-real: the same page over a real Updater against the fake release server (test/fake-release/server.mjs, signed with the
    // TEST release key, on 127.0.0.1): "Update automatically" off, Download now from a click, the verified download's progress row, "is ready" with Restart now, and the
    // install at quit swaps the stand-in AppImage. The updater's own events reach the page through `scriptedly`, as the stand-ins' do.
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) console.log('SKIP UI-up-dn-real: the fake release server is not here (a packaged run)');
    else {
      const f = await startFake();
      const dir = mkTemp('evecyno-upd-');
      let real: Updater | null = null;
      try {
        const mnt = path.join(dir, 'mnt'), apps = path.join(dir, 'apps'), user = path.join(dir, 'user');
        for (const d of [mnt, apps, user]) fs.mkdirSync(d, { recursive: true });
        const target = path.join(apps, 'EVE-Cyno-test.AppImage');
        fs.writeFileSync(target, Buffer.from('#!/bin/sh\necho old\n'), { mode: 0o755 });
        fs.writeFileSync(path.join(user, 'updates.json'), JSON.stringify({ auto: false }));
        const NEW = crypto.randomBytes(1536 * 1024);
        const file = '/desktop/0.9.1/EVE-Cyno-test.AppImage';
        const sha = crypto.createHash('sha256').update(NEW).digest('hex');
        await f.control({ manifest: { schema: 1, channel: 'stable', version: '0.9.1', released: '2026-10-28T00:00:00Z', notes: 'Test 0.9.1', files: { 'linux-x64': { url: f.base + file, sha256: sha, size: NEW.length } } },
          files: { [file]: { data: NEW.toString('base64'), mode: 'slow' } } });
        const spawned: string[] = [];
        const u = new Updater({
          version: '0.9.0', productName: 'EVE-Cyno Test', platform: 'linux', arch: 'x64', env: { APPIMAGE: target, APPDIR: mnt }, execPath: path.join(mnt, 'eve'), userData: user, sessionType: undefined,
          keys: trustedKeys('release', TEST_BUILD), manifestUrl: f.url, allowLoopbackHttp: true, fetch: fetchBounded, download: downloadVerified, fs: nodeUpdaterFs,
          spawn: file_ => { spawned.push(file_); return { unref() {}, on() { return undefined; } }; }, now: Date.now, later: () => () => {}, notice: () => {},
        });
        real = u;
        const s0 = await u.checkNow();
        await f.clear();
        for (const m of UPDATES_CALLS) handlers.delete(m);
        let realQuits = 0;
        registerUpdatesUi(h.server, {
          updater: { state: () => u.state(), info: () => u.info(), onChange: fn => u.onChange(s => scriptedly(() => fn(s))), checkNow: () => u.checkNow(), downloadNow: () => u.downloadNow(),
            setAuto: on => u.setAuto(on), setCheck: on => u.setCheck(on), restartNow: () => u.restartNow() },
          quit: () => { realQuits++; },
        });
        const shown = await openUpdates() && await until(5_000, async () => (await verStl())?.text === 'EVE-Cyno 0.9.1 is out.');
        ck('UI-up-dn-real-available', s0.phase === 'available' && shown && J(await dlBtn()) === J({ t: 'Download now', cls: 'btn sm p', icon: '#i-down', aria: null }) && !(await verHtml()).includes('Discord')
          && (await togOn('sw-auto')) === 'false', `${J(s0)} ${J(await verTexts())}`);
        const clicked = await clickG(`${verRow} .gr .btn`);
        const progress = await until(15_000, async () => (await text1(`${verRow} .upd .stl span`)).startsWith('Downloading 0.9.1'));
        const ready = await until(30_000, async () => (await verStl())?.text === 'EVE-Cyno 0.9.1 is ready. It installs when you quit EVE-Cyno.');
        const reqs = (await f.log()).filter(r => (r as { event?: string }).event === undefined);
        const files = reqs.filter(r => r.path === file).length, manifests = reqs.filter(r => r.path === '/desktop/stable/latest.json').length;
        const staged = fs.existsSync(appImageStaged(target)) && fs.readFileSync(appImageStaged(target)).equals(NEW);
        ck('UI-up-dn-real-download', clicked && progress && ready && J(await verBtn()) === J({ t: 'Restart now', cls: 'btn sm p', aria: null }) && files === 1 && manifests === 1 && staged && !u.auto(),
          `clicked=${clicked} progress=${progress} ready=${ready} files=${files} manifests=${manifests} staged=${staged} ${J(u.state())}`);
        // Restart now: the host says the install at quit will run (auto off, but the file is Download now's), and the quit follows; the install swaps the stand-in.
        const restarted = await clickG(`${verRow} > .btn`) && await until(5_000, () => Promise.resolve(realQuits === 1));
        const installed = u.installOnQuit();
        ck('UI-up-dn-real-restart', restarted && installed && fs.readFileSync(target).equals(NEW) && J(spawned) === J(['/bin/sh']), `restarted=${restarted} installed=${installed} ${J(spawned)}`);
      } catch (e) { ck('UI-up-dn-real', false, String((e as Error)?.stack ?? e)); }
      finally { real?.stop(); f.stop(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    }

    // ---- The source on each update row, "waits" for a source whose list is not good enough, one index line per source ----------------------------------
    {
      const st = (phase: 'ok' | 'stale' | 'error', extra: Record<string, unknown> = {}): IndexState => ({ phase, held: { generated: '2026-10-27T00:00:00Z', expires: '2026-12-26T00:00:00Z', verifiedAt: NOW - 38 * 60_000 }, checkedAt: NOW - 38 * 60_000, ...extra } as never);
      const srcs = [
        { id: 'a000000000000001', name: 'Brask Logistics', state: st('ok'), gate: 'open' },
        { id: 'a000000000000002', name: 'Vael Industries', state: st('stale'), gate: 'stale' },
        { id: 'a000000000000003', name: 'Corvane Group', state: st('error', { reason: 'verify_failed' }), gate: 'verify_failed' },
        { id: 'a000000000000004', name: 'Ostrel Works', state: st('error', { reason: 'offline' }), gate: 'open' },
        { id: 'a000000000000005', name: 'Rennick Ward', state: { phase: 'checking', held: null } as never, gate: 'open' },
      ] as const;
      srcStates = [...srcs];
      for (const [id, k] of [['p.jf', 0], ['p.mw', 1], ['p.cw', 2]] as const) srcOfRow.set(id, { id: srcs[k].id, name: srcs[k].name });
      await sizeTo(1280, 800, 'g3');
      setGate('open', { phase: 'ok', held: { generated: '2026-10-27T00:00:00Z', expires: '2026-12-26T00:00:00Z', verifiedAt: NOW - 2 * 60_000 }, checkedAt: NOW - 2 * 60_000 } as never);
      rows([plugin('p.fleets', 'Fleets'), plugin('p.jf', 'JF Transport', { colorClass: 'c-jf', from: '0.8.1', to: '0.9.0', review: true, newPermissions: true }),
        plugin('p.mw', 'Market Watch', { colorClass: 'c-rose', from: '1.0.2', to: '1.0.3' }),
        plugin('p.cw', 'Corp Wallet Digest', { colorClass: '', from: '0.9.0', to: '0.9.1' })], { upToDate: 6 });
      await openUpdates();
      const row = (id: string) => `.spage .hr[data-plugin="${id}"]`;
      ck('UI-src-up-source-lines', await until(5_000, async () => (await texts(`${PL0} .hr[data-plugin] .num`)).length === 4) && J(await texts(`${PL0} .hr[data-plugin] .num`)) === J(['EVE-Cyno Marketplace', 'Brask Logistics', 'Vael Industries', 'Corvane Group']), J(await texts(`${PL0} .hr[data-plugin] .num`)));
      ck('UI-src-up-row-open', J(await texts(`${row('p.jf')} .gr.sub`)) === J(['0.8.1 to 0.9.0 · asks for new permissions']) && (await text1(`${row('p.jf')} > .btn`)) === 'Review' && !(await q<boolean>(`document.querySelector(${J(row('p.jf') + ' > .btn')}).classList.contains('dis')`)));
      const waits = await q<{ sub: string; dis: boolean; title: string }[]>(`['p.mw', 'p.cw'].map(id => { const r = document.querySelector('.spage .hr[data-plugin="' + id + '"]'), b = r.querySelector(':scope > .btn'); return { sub: r.querySelector('.gr.sub').textContent.trim(), dis: b.classList.contains('dis'), title: b.title }; })`);
      ck('UI-src-up-waits', J(waits) === J([
        { sub: '1.0.2 to 1.0.3 · waits: “Vael Industries” is out of date', dis: true, title: 'Plugin list out of date. Updating is off until “Vael Industries” is up to date again.' },
        { sub: '0.9.0 to 0.9.1 · waits: “Corvane Group” is not verified', dis: true, title: 'Plugin list not verified. Updating is off until “Corvane Group” verifies again.' }]), J(waits));
      const lines = await q<{ name: string; title: string; sub: string; tag: string }[]>(`[...document.querySelectorAll('.spage .g2c > .slab:nth-child(3) .hr')].map(r => ({ name: r.querySelector('.lbl')?.textContent.trim() ?? '', title: r.querySelector('.lbl span')?.title ?? '', sub: r.querySelector('.gr.sub')?.textContent.trim() ?? '', tag: r.querySelector('.tag')?.textContent.trim() ?? '' }))`);
      ck('UI-src-up-index-lines', (await text1('.spage .g2c > .slab:nth-child(3) h4')) === 'Plugins, the index lines' && J(lines.map(l => [l.name, l.tag])) === J([['EVE-Cyno Marketplace', 'Up to date'], ['Brask Logistics', 'Up to date'], ['Vael Industries', 'Out of date'], ['Corvane Group', 'Not verified'], ['Ostrel Works', 'Not reachable'], ['Rennick Ward', 'Checking']])
        && lines[0].sub === 'Signed index verified, 2 minutes ago.' && lines[1].sub === 'Plugin list verified, 38 minutes ago.' && lines[2].sub.startsWith('Plugin list out of date. Installs and updates from it are off') && lines[4].sub === 'Plugin list not reachable, last verified 38 minutes ago.' && lines.every(l => l.title === l.name || l.name === ''), J(lines));
      ck('UI-src-up-index-single-gone', !(await exists(`${PL0} .hr .gr.sub[aria-live]`)) && (await texts(`${PL0} .hr`)).every(t => !t.startsWith('6 plugins are up to date')));
      await q('window.scrollTo(0, 0); true');
      const img = await h.mainWindow.hostView()!.webContents.capturePage();
      fs.mkdirSync(path.join(__dirname, '..', '..', 'tmp', 'ui-src-shots'), { recursive: true });
      fs.writeFileSync(path.join(__dirname, '..', '..', 'tmp', 'ui-src-shots', `s9-updates-${img.getSize().width}x${img.getSize().height}.png`), img.toPNG());
      // update checks off: one line for every source
      up.set({ check: false });
      scriptedly(() => h.server.emit('market.changed', mv(), 'main'));
      rows([plugin('p.fleets', 'Fleets')]);
      ck('UI-src-up-checks-off', await until(5_000, async () => (await texts('.spage .g2c > .slab:nth-child(3) .hr')).length === 1) && (await text1('.spage .g2c > .slab:nth-child(3) .hr')) === 'Checks offUpdate checks are off. This applies to every source.');
      up.set({ check: true });
      scriptedly(() => h.server.emit('market.changed', mv(), 'main'));
      // no private source: the page is the earlier one (no source line, the one index line)
      srcStates = [];
      rows([plugin('p.fleets', 'Fleets')]);
      ck('UI-src-up-none-unchanged', await until(5_000, async () => (await texts(`${PL0} .hr`)).some(t => t.startsWith('6 plugins are up to date'))) && !(await exists(`${PL0} .hr[data-plugin] .num`)) && !(await exists('.spage .g2c > .slab:nth-child(3)')));
    }

    // ---- the page closes cleanly ---------------------------------------------------------------------------------------------------------------------------------
    ck('UI-up-no-stray-open', opened.length === 0, opened.join());
    clearTimeout(timer);
    done(failed.length === 0, failed.join(', '));
  } catch (e) {
    clearTimeout(timer);
    console.log('FAIL UI-updates-run:', String((e as Error)?.stack ?? e).slice(0, 400));
    done(false, 'crashed');
  }
}

