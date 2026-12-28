/**
 * The world the Industry GUI walks and steps share: the pilots signed in through the fake SSO, the shipped plugin in the real PluginHost with its brokers, the fake
 * Assets plugin, the helpers that drive the page, the main seed and the plan helpers. It needs EVECYNO_TEST_ESI_BASE_URL (tools/industry-eye in front of tools/fake-sso).
 */
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { DataApiBroker } from './ai/dataapi';
import { DatasetBroker } from './ai/datasets';
import type { VaultSecrets } from './ai/secrets';
import type { AiSettingsStore } from './ai/settings';
import type { PermissionPrompter } from './grants';
import type { OptionalSet } from './optional';
import { PluginHost } from './plugins';
import { waitVaultUsable } from './vaultwait';
import { mkTemp } from './testmodes';
import { fakeOrigin, waitFor } from './testmode-fitmanager';

export const ID = 'dev.evecyno.industry';
export const ASSETS = 'dev.evecyno.assets';
export const J = JSON.stringify;
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const FONTS_DARK = { display: '"Space Grotesk", system-ui, sans-serif', body: '"Space Grotesk", system-ui, sans-serif', mono: '"JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace' };
const FONTS_LIGHT = { display: '"Figtree", system-ui, sans-serif', body: '"Figtree", system-ui, sans-serif', mono: FONTS_DARK.mono };
/** The two palettes of the design boards, both at the compact density (the same as the fit walk). */
const THEMES: Record<'dark' | 'light', ThemeInfo> = {
  dark: { id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'compact', motion: 'full', radius: 2, fonts: FONTS_DARK,
    colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' } },
  light: { id: 'cyno', name: 'Cyno', scheme: 'light', density: 'compact', motion: 'full', radius: 6, fonts: FONTS_LIGHT,
    colors: { window: '#dce0e8', background: '#eff1f5', surface: '#e6e9ef', raised: '#ccd0da', line: '#acb0be', text: '#4c4f69', textMuted: '#5c5f77', textDim: '#6c6f85', ok: '#40a02b', warn: '#df8e1d', bad: '#d20f39', own: '#1e66f5' } },
};

const SCOPES = ['publicData', 'esi-skills.read_skills.v1', 'esi-universe.read_structures.v1', 'esi-corporations.read_structures.v1', 'esi-assets.read_corporation_assets.v1', 'esi-markets.structure_markets.v1'];
export const AVATAR = 11567;
export const PARTS_TYPE = 21037; // Capital Construction Parts
const ARMOR_PLATES = 21017; // Capital Armor Plates
export const JITA_STATION = 60003760;
export const SOTIYO_PLACE = 1045000000001;
export const TATARA_PLACE = 1045000000002;

/** The fake Assets plugin: the two services Industry reads, answering from window.__data in window.__mode. */
function writeFakeAssets(): string {
  const real = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'plugins', 'assets', 'plugin.json'), 'utf8'));
  const dir = path.join(mkTemp('industry-eye-assets'), ASSETS);
  fs.mkdirSync(dir, { recursive: true });
  const services = real.contributes.services.filter((s: { interface?: string; id?: string }) => ['assets.stock', 'assets.industry'].includes(s.interface ?? s.id ?? ''));
  fs.writeFileSync(path.join(dir, 'plugin.json'), J({ id: ASSETS, name: 'Assets (fake)', version: '0.0.1', engines: real.engines, main: 'main.html', activationEvents: ['onStartup'], background: true, permissions: {}, contributes: { services } }, null, 2));
  fs.writeFileSync(path.join(dir, 'main.html'), '<!doctype html><html><head><meta charset="utf-8"><title>fake assets</title></head><body><script src="main.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, 'main.js'), `
window.__mode = 'ok';
window.__data = { stock: [], places: [], blueprints: [], jobs: [] };
const MIN = 60000;
const calls = [['assets.stock', 'stockAt', () => ({ asOf: Date.now() - 41 * MIN, rows: window.__data.stock })],
  ['assets.stock', 'places', () => ({ asOf: Date.now() - 41 * MIN, places: window.__data.places })],
  ['assets.industry', 'blueprints', () => ({ asOf: Date.now() - 41 * MIN, rows: window.__data.blueprints })],
  ['assets.industry', 'jobs', () => ({ asOf: Date.now() - 3 * MIN, rows: window.__data.jobs })]];
for (const [iface, method, f] of calls) window.eveCyno.services.handle(iface, method, async () => {
  if (window.__mode === 'slow') await new Promise(r => setTimeout(r, 6000));
  if (window.__mode === 'off') throw Object.assign(new Error('sharing is off in Assets'), { code: 'unavailable' });
  if (window.__mode === 'jobsfail' && method === 'jobs') throw Object.assign(new Error('the job read failed'), { code: 'internal' });
  return f();
});
`);
  return dir;
}

/** An ISK figure of a title or a tile ("1,234 ISK") as a number; null stays null. */
export const isk = (t: string | null | undefined) => (t == null ? null : Number(t.replace(/ ISK$/, '').replace(/,/g, '')));

export interface IndustryWorldOptions {
  /** The fake SSO pilots to sign in, in this order. */
  pilots: number[];
  /** Skills per pilot id, set in the fake before the plugin loads; a pilot without an entry keeps the fake SSO's own. */
  skills?: Record<string, Array<[number, number]>>;
  /** The window's size; 1280x800 by default. */
  width?: number;
  height?: number;
  /** Where an export of the plugin is saved. */
  out: string;
  log: (line: string) => void;
  /** The dataset broker's clock: a caller moves it to open the hub table's floor again. */
  now?: () => number;
  /** An uncaught error in the plugin page, or a gone renderer. */
  onUncaught?: () => void;
  /** Every new view of the plugin, before the page's console is listened to. */
  onView?: (wc: Electron.WebContents) => void;
  /** Called by reload() before the page that is open ends. */
  beforeReload?: () => void;
}

export async function openIndustryWorld(cynod: Cynod, opts: IndustryWorldOptions) {
  const { pilots, out, log } = opts;
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'industry', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json')) || fs.existsSync(path.join(src, 'engine', 'fake.js'))) throw new Error('the shipped Industry build is missing or holds the fake engine');
  const shim = (process.env.EVECYNO_TEST_ESI_BASE_URL ?? '').replace(/\/$/, '');
  if (shim === '') throw new Error('EVECYNO_TEST_ESI_BASE_URL is not set');
const eye = async (body: object): Promise<void> => {
  const r = await fetch(`${shim}/__eye`, { method: 'POST', body: J(body) });
  if (!r.ok) throw new Error(`the shim refused ${J(body)} (${r.status})`);
};
  const usable = await waitVaultUsable(m => cynod.call(m), Date.now, sleep, 20_000);
  if (!usable.ok) throw new Error(`the vault is not usable: ${usable.reason}`);
  const signInAt = Date.now();
  for (const id of pilots) {
    const sso = fakeOrigin();
    await (await fetch(`${sso}/__control`, { method: 'POST', body: J({ next: id }) })).text();
    const begun = await cynod.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', { scopes: SCOPES });
    const u = new URL(begun.authorizeUrl);
    const waiting = cynod.call<{ code?: string; character?: { id: number } }>('vault.wait', { attemptId: begun.attemptId });
    const a = await fetch(new URL(u.pathname + u.search, sso), { redirect: 'manual' });
    const loc = a.headers.get('location');
    if (a.status !== 302 || loc === null) throw new Error(`the fake authorize answered ${a.status}`);
    await (await fetch(new URL(loc))).text();
    const res = await waiting;
    if (res.code || res.character?.id !== id) throw new Error(`the sign-in of pilot ${id} ended with ${res.code ?? 'another character'}`);
  }
  log(`SIGNIN ${pilots.length} pilots in ${((Date.now() - signInAt) / 1000).toFixed(1)} s`);
  if (opts.skills) await eye({ skills: opts.skills });

  let scheme: 'dark' | 'light' = 'dark';
  /** The size of the last resize(); the same array for the whole run. */
  const size: [number, number] = [opts.width ?? 1280, opts.height ?? 800];
  const win = new BaseWindow({ width: size[0], height: size[1], title: 'EVE-Cyno industry eye' });
  const broker = new DataApiBroker({ base: shim, secrets: {} as VaultSecrets, settings: { get: () => ({ dataKeySet: false }) } as unknown as AiSettingsStore, log: l => log('DATAAPI ' + l) });
  const datasets = new DatasetBroker({ base: shim, now: opts.now ?? Date.now, dir: mkTemp('industry-eye-datasets'), userAgent: 'EVE-Cyno/eye', log: l => log('DATASET ' + l) });
  const assetsDir = writeFakeAssets();
  const builtIn = (id: string) => id === ID || id === ASSETS;
  // Allow for everything, but the two corporation scopes start declined, so the consent question of the import is reachable.
  const answer: { declined?: OptionalSet } = { declined: { esi: ['esi-corporations.read_structures.v1', 'esi-assets.read_corporation_assets.v1'] } };
  const prompter: PermissionPrompter = { async ask() { return { decision: 'allow' as const, ...(answer.declined !== undefined ? { declined: answer.declined } : {}) }; } };
  const host = new PluginHost(win, cynod, () => undefined, {
    prompter, isBuiltIn: builtIn, sourceOfPlugin: () => 'bundled', dataApi: broker, datasets,
    clipboardPort: { readText: async () => '', hasHint: async () => false },
    fileDialogs: { open: async () => null, save: async o => path.join(out, String((o as { defaultName?: string }).defaultName ?? 'export.txt')) },
  });
  host.themeFor = () => THEMES[scheme];
  for (const id of [ID, ASSETS]) host.grants.revoke(id);

  const page = <T>(expr: string): Promise<T> => host.evalIn(ID, expr) as Promise<T>;
  const q = <T>(expr: string): Promise<T | null> => page<T | null>(`(() => { try { return (${expr}); } catch { return null; } })()`);
  const text = async () => String(await q<string>('document.body.innerText') ?? '');
  const inner = async (sel: string) => String(await q<string>(`[...document.querySelectorAll(${J(sel)})].map(n => n.textContent).join(' | ')`) ?? '').slice(0, 600);
  const has = async (sel: string) => (await q<boolean>(`!!document.querySelector(${J(sel)})`)) === true;
  const says = async (...needles: string[]) => { const t = (await text()).toLowerCase(); return needles.every(n => t.includes(n.toLowerCase())); };
  const hooks = () => q<string>(`[...new Set([...document.querySelectorAll('[data-t]')].map(e => e.getAttribute('data-t')))].join(' ')`);
  const see = (what: string, ms: number, sel: string, ...needles: string[]) => waitFor(what, ms, async () => (sel === '' || await has(sel)) && await says(...needles));
  const click = async (sel: string, label = '', ms = 15_000) => {
    await waitFor(`click ${sel} ${label}`, ms, async () => (await q<boolean>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => !x.disabled && x.getAttribute('aria-disabled') !== 'true' && x.textContent.includes(${J(label)})); if (!e) return false; e.click(); return true; })()`)) === true);
    await sleep(150);
  };
  const setValue = async (sel: string, value: string, ev = 'input') => {
    await waitFor(`field ${sel}`, 15_000, async () => (await q<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.focus(); e.value = ${J(value)}; e.dispatchEvent(new Event(${J(ev)}, { bubbles: true })); return true; })()`)) === true);
  };
  /** A trusted press in the plugin's view: a permission request needs a user gesture, which a script click does not give. */
  const realClick = async (sel: string) => {
    const pt = await q<{ x: number; y: number }>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    if (!pt) throw new Error(`no element to press ${sel}`);
    const wc = host.viewOf(ID)!.webContents;
    wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
    wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await sleep(300);
  };
  // above: px left above the target, taken back from its nearest scrolled ancestor, so a picture cropped from the top shows the target whole.
  const scrollTo = (sel: string, above = 0) => q<boolean>(`(() => { for (const e of document.querySelectorAll('*')) if (e.scrollTop) e.scrollTop = 0; const t = ${J(sel)} === '' ? null : document.querySelector(${J(sel)}); if (t) { t.scrollIntoView({ block: 'start' }); for (let e = t.parentElement; ${above} > 0 && e; e = e.parentElement) if (e.scrollTop > 0) { e.scrollTop = Math.max(0, e.scrollTop - ${above}); break; } } return true; })()`);

  let watched: unknown = null;
  const watch = () => {
    const wc = host.viewOf(ID)?.webContents;
    if (!wc || wc === watched) return;
    watched = wc;
    opts.onView?.(wc);
    wc.on('console-message', (...args: unknown[]) => {
      const e = args[0] as { level?: unknown; message?: string };
      const level = typeof args[1] === 'number' ? args[1] : e.level;
      const message = typeof args[2] === 'string' ? args[2] : String(e.message ?? '');
      if (level !== 3 && level !== 'error') return;
      if (/Uncaught/i.test(message)) opts.onUncaught?.();
      log(`PAGE-ERROR ${message.slice(0, 300)}`);
    });
    wc.on('render-process-gone', () => { opts.onUncaught?.(); log('UNCAUGHT the plugin renderer is gone'); });
  };
  const resize = async (w: number, h: number) => {
    size[0] = w;
    size[1] = h;
    win.setContentSize(w, h);
    host.viewOf(ID)!.setBounds({ x: 0, y: 0, width: w, height: h });
    await waitFor(`width ${w}`, 10_000, async () => (await q<number>('window.innerWidth')) === w);
    await sleep(350);
  };
  const setScheme = async (s: 'dark' | 'light') => {
    scheme = s;
    host.broadcast('theme.changed', id => host.themeOf(id));
    await waitFor(`the ${s} scheme`, 10_000, async () => (await q<string>(`document.querySelector('#in-root')?.getAttribute('data-scheme')`)) === s);
    await sleep(250);
  };

  const rect = { x: 0, y: 0, width: size[0], height: size[1] };
  if ((await host.open(src, rect)) === null) throw new Error('Industry did not load');
  const ready = async () => {
    await waitFor('the Industry shell', 60_000, async () => host.isReady(ID) && await has('[data-t="nav"]'));
    watch();
    await setScheme(scheme);
  };
  /** A fresh page: empty caches, the Projects home. */
  const reload = async () => {
      opts.beforeReload?.();
    host.unload(ID);
    await host.restart(ID);
    await ready();
    host.viewOf(ID)!.setBounds(rect);
  };
  await ready();
  const assetsDo = (code: string) => host.evalIn(ASSETS, code) as Promise<unknown>;

  const home = async () => {
    for (let i = 0; i < 4; i++) {
      if (await has('[data-t="nav"]')) break;
      if (await has('[data-t="back"]')) await click('[data-t="back"]'); else if (await has('[data-t="cancel"]')) await click('[data-t="cancel"]'); else break;
      await sleep(300);
    }
    if (!await has('[data-t="nav"]')) await reload();
    await click('[data-t="nav-projects"]');
  };
  const tab = async (t: 'active' | 'planned' | 'done') => { await home(); await click(`[data-t="tab-${t}"]`); };
  const openProject = async (name: string, nav?: string) => {
    await home();
    // Polled: just after a reload the tabs are there before the cards are.
    await waitFor(`the ${name} card`, 30_000, async () => {
      for (const t of ['active', 'planned', 'done']) {
        await click(`[data-t="tab-${t}"]`);
        await sleep(200);
        if (await q<boolean>(`(() => { const e = [...document.querySelectorAll('[data-t="card-title"]')].find(x => x.textContent.trim() === ${J(name)}); if (!e) return false; e.click(); return true; })()`)) return true;
      }
      return false;
    });
    await waitFor(`the ${name} page`, 30_000, () => has('[data-t="proj-nav"]'));
    if (nav) await click(`[data-t="proj-nav-${nav}"]`);
    await sleep(500);
  };

  const newProject = async () => {
    await home();
    await click('[data-t="new-project"]');
    await waitFor('the wizard', 20_000, () => has('[data-t="stepper"]'));
    if (await has('[data-t="draft-discard"]')) await click('[data-t="draft-discard"]');
  };
  const next = async (n: number) => {
    await click('[data-t="next"]', '', 90_000);
    await waitFor(`step ${n}`, 60_000, () => has(`[data-t="step-body"][data-id="${n}"]`));
  };
  const pickTarget = async (name: string, typeId: number) => {
    await setValue('[data-t="target-search"]', name);
    await click(`[data-t="target-row"][data-id="${typeId}"]`, '', 90_000);
  };

  // ---- plan helpers ------------------------------------------------------------------------------------------------
  // The engine client is a singleton: wrap its plan() once per page, so each plan's raw jobs can be summed per pilot (not on screen).
  // `final` marks the plan the panel draws: a decided call (it names pilots for the jobs, or carries the slot snapshot). Helper calls (planNodes, inventsOf) carry neither. `types` are every type id the plan touches (the probe prices them).
  const tap = () => page<string>(`(async () => { const { engine } = await import('./engine.js'); const c = await engine(); if (!c.__tap) { const o = c.plan.bind(c); c.__tap = true; window.__plans = []; const ids = (v, out, d) => { if (!v || typeof v !== 'object' || d > 6) return; for (const [k, x] of Object.entries(v)) { if (/^(typeId|productTypeId|materialTypeId|blueprintTypeId)$/.test(k) && Number.isInteger(x)) out.add(x); else ids(x, out, d + 1); } }; const filled = (x) => !!x && (typeof x !== 'object' || Object.keys(x).length > 0); c.plan = async (p) => { const r = await o(p); const t = new Set(); ids(r, t, 0); const S = (v) => (v === undefined || v === null ? null : String(v)); const ind = p?.snapshots?.indices ?? {}; window.__plans.push({ final: filled(p?.assignmentUnit) || filled(p?.snapshots?.slots), slots: p?.snapshots?.slots ?? null, jobs: r.jobs ?? [], types: [...t], buy: S(r.totals?.cost?.buy), fees: S(r.totals?.cost?.fees), total: S(r.totals?.cost?.total), incomplete: r.totals?.incomplete ?? null, warns: (r.warnings ?? []).map((w) => ({ code: S(w.code), typeId: S(w.typeId), jobId: S(w.jobId), node: S(w.node), detail: S(w.detail) })), noFee: (r.jobs ?? []).filter((j) => j.fee === undefined || j.fee === null).map((j) => S(j.id ?? j.jobId) + ':a' + S(j.activity) + ':s' + S(j.systemId ?? j.facilitySystemId ?? '')), indexMap: Object.fromEntries(Object.entries(ind).map(([k, v]) => [k, Object.keys(v ?? {})])) }); return r; }; } return 'tap'; })()`);
  // The page is settled once the Assumptions section is not busy (a change in flight drops a second press) and no loading line is left.
  const settle = async () => { await sleep(2500); const t0 = Date.now(); while (Date.now() - t0 < 60_000 && (await has('[data-t="msg-loading"]') || await has('.in-m1[aria-busy="true"]'))) await sleep(1000); await sleep(1500); };
  const buyTotalIsk = async () => isk(await q<string | null>(`document.querySelector('[data-t="total-buy"] b')?.getAttribute('title') ?? null`));
  const reviewTileIsk = async (label: string) => isk(await q<string | null>(`(() => { for (const b of document.querySelectorAll('[data-t="review-summary"] .in-big')) { if ((b.parentElement?.textContent ?? '').includes(${J(label)})) return b.getAttribute('title') ?? b.textContent; } return null; })()`));
  const toReview = async () => { await next(7); await see('review', 150_000, '[data-t="review-summary"]'); await sleep(2000); };
  const toBuild = async (name: string, typeId: number, qty?: string) => {
    await newProject(); await pickTarget(name, typeId);
    if (qty !== undefined) await setValue('[data-t="qty"]', qty, 'input');
    await sleep(800);
    for (const n of [2, 3, 4]) await next(n);
    if (qty !== undefined) log(`S0 ${name} qty field now "${await q<string>('document.querySelector(\'[data-t="qty"]\')?.value ?? null')}"`);
    await next(5); await next(6);
    await see('plan', 150_000, '[data-t="decision-row"]');
    await settle();
    await tap();
  };

  /** The main seed: the facilities and the projects (Avatar first) through the plugin's own store, and the fake Assets answers that go with the Avatar plan. */
  const seedS1 = async (opts: { manyTargets?: boolean } = {}) => {
    const seeded = await page<{ ok: boolean; log: string[]; ids: Record<string, string>; fac: Record<string, string>; a: { nodes: Array<{ key: string; kind: string; typeId: number; activity: number; runs: number; demand: number }>; jobs: Array<{ id: string; blueprintTypeId: number; runs: number }> } | null; types: number[]; stock: Array<{ typeId: number; placeId: number; quantity: number }> }>(`(async () => {
      const out = { ok: true, log: [], ids: {}, fac: {}, a: null, types: [], stock: [] };
      try {
        const { engine } = await import('./engine.js');
        const { Store } = await import('./store/store.js');
        const { createFromDraft } = await import('./project/create.js');
        const { ZERO_SKILLS } = await import('./ui/wizard-steps.js');
        const { uuid7 } = await import('./store/uuid7.js');
        const client = await engine();
        const store = await Store.open(window.eveCyno.storage);
        const user = { label: 'user', systemId: 'user', structureTypeId: 'user', security: 'user' };
        const fac = async (key, p) => { const id = uuid7(); await store.putFacility({ id, security: 'null', rigTypeIds: [], source: user, ...p }); out.fac[key] = id; };
        await fac('sotiyo', { label: '0-HDC8 - Fixture Sotiyo', kind: 'structure', structureTypeId: 35827, structureId: ${SOTIYO_PLACE}, systemId: 30004756, rigTypeIds: [37180] });
        await fac('tatara', { label: '0-HDC8 - Fixture Tatara', kind: 'structure', structureTypeId: 35836, structureId: ${TATARA_PLACE}, systemId: 30004756 });
        await fac('bare', { label: 'Bare Raitaru', kind: 'structure', structureTypeId: 35825, systemId: 30004756 });
        await fac('jita', { label: 'Jita IV - Moon 4', kind: 'npc', stationId: ${JITA_STATION}, systemId: 30000142, security: 'high' });
        const facilities = {
          [out.fac.sotiyo]: { structureTypeId: 35827, rigTypeIds: [37180], security: 'null', systemId: 30004756, placeId: ${SOTIYO_PLACE} },
          [out.fac.tatara]: { structureTypeId: 35836, rigTypeIds: [], security: 'null', systemId: 30004756, placeId: ${TATARA_PLACE} },
        };
        const input = (typeId, quantity, more = []) => ({ targets: [typeId, ...more].map((t) => ({ typeId: t, quantity, goal: 'build' })), pi: 'bought', me: 0, te: 0, split: { maxProductionLimit: false, thirtyDays: false },
          facilities, assign: { 'activity:1': out.fac.sotiyo, 'activity:11': out.fac.tatara }, stockPlaces: ${J([SOTIYO_PLACE, TATARA_PLACE, JITA_STATION].sort((x, y) => x - y))}, reserve: { reserve: true } });
        const { planOnce } = await import('./plan/run.js');
        // A revision's stock claims come from the stock its own plan took, so the stock is built from a dry plan and passed to every create.
        const dry = await planOnce(client, { input: input(${AVATAR}, 1) }, { now: Date.now(), skills: ZERO_SKILLS });
        // Stock for about half the bought inputs. Project B is so large that what Avatar leaves does not cover it, so it holds some of a type Avatar reserves and still buys it: the shortfall case.
        const mineral = (t) => t >= 34 && t <= 40;
        const places = ${J([SOTIYO_PLACE, TATARA_PLACE, JITA_STATION])};
        out.stock = ((dry.result.result ?? dry.result).nodes ?? []).filter(n => n.kind !== 'job' && n.kind !== 'build' && n.demand > 0).filter((n, i) => i % 2 === 0 || mineral(n.typeId))
          .map((n, i) => ({ typeId: n.typeId, placeId: places[i % 3], holder: 'char', ownerKey: ${J(String(pilots[0]))}, flagClass: 'hangar', quantity: mineral(n.typeId) ? n.demand + 1 : Math.max(1, Math.floor(n.demand / (i % 3 === 0 ? 1 : 2))) }));
        const then = Date.now() - 48 * 3600000; // created two days ago, so the running jobs below can match (the match floor is the creation time)
        let last = null;
        let made = 0;
        const wrapped = new Proxy(client, { get: (t, k) => k === 'plan' ? async (p) => { const r = await t.plan(p); last = r.result ?? r; return r; } : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
        const make = async (key, name, typeId, qty, status, more) => {
          // A distinct creation time each, so the priority order is the creation order (Avatar above Parts), not the ids' random tails.
          const createdAt = then + (made++) * 1000;
          const r = await createFromDraft({ name, input: input(typeId, qty, more) }, { store, client: wrapped, live: { now: Date.now(), skills: ZERO_SKILLS, stock: out.stock, stockAsOf: Date.now() - 41 * 60000 }, clock: { now: () => createdAt } });
          if (!r.ok) { out.ok = false; out.log.push(key + ': ' + r.text); return; }
          out.ids[key] = r.id;
          if (status !== 'active') await store.setStatus(r.id, status);
        };
        await make('A', 'Avatar', ${AVATAR}, 1, 'active');
        const plan = last;
        out.a = { nodes: (plan.nodes ?? []).map(n => ({ key: n.key, kind: n.kind, typeId: n.typeId, activity: n.activity, runs: n.runs, demand: n.demand })), jobs: (plan.jobs ?? []).map(j => ({ id: j.id, blueprintTypeId: j.blueprintTypeId, runs: j.runs })) };
        await make('B', 'Capital Construction Parts', ${PARTS_TYPE}, 200000, 'active');
        await make('C', 'Paused parts', ${PARTS_TYPE}, 2, 'paused');
        await make('D', 'Delivered parts', ${PARTS_TYPE}, 1, 'done');
        await make('E', 'Archived parts', ${PARTS_TYPE}, 1, 'archived');
        for (let i = 1; i <= 10; i++) await make('F' + i, 'Finished batch ' + i, ${PARTS_TYPE}, i, i % 2 ? 'done' : 'archived');
        // Several targets, so its card has no item: the layout step's card check. Paused, so it claims nothing.
        if (${opts.manyTargets === true}) await make('M', 'Self-Harmonizing Enhancer Stabilizer and spare parts', ${PARTS_TYPE}, 1, 'paused', [${ARMOR_PLATES}]);
        await store.setSettings({ ...(store.getSettings?.() ?? {}), assist: true });
        out.types = [...new Set(out.a.nodes.map(n => n.typeId))];
      } catch (e) { out.ok = false; out.log.push(String(e && e.stack || e)); }
      return out;
    })()`);
    log(`SEED ok=${seeded.ok} projects=${Object.keys(seeded.ids).length} types=${seeded.types.length} jobs=${seeded.a?.jobs.length ?? 0} ${seeded.log.join(' | ').slice(0, 600)}`);
    if (!seeded.a) throw new Error('the S1 seed failed');
    log(`SEED-SAMPLE ${J(seeded.a.nodes.slice(0, 3))} ${J(seeded.a.jobs.slice(0, 3))}`);

    // The fake Assets answers, built from the Avatar plan: stock for about half the bought inputs, blueprints with two
    // missing, jobs for chain products (running, one ready, one matching nothing).
    const nodes = seeded.a.nodes;
    const places = [
      { placeId: SOTIYO_PLACE, name: '0-HDC8 - Fixture Sotiyo', systemId: 30004756, kind: 'structure', holderKinds: ['char'] },
      { placeId: TATARA_PLACE, name: '0-HDC8 - Fixture Tatara', systemId: 30004756, kind: 'structure', holderKinds: ['char'] },
      { placeId: JITA_STATION, name: 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', systemId: 30000142, kind: 'station', holderKinds: ['char'] },
    ];
    const stock = seeded.stock;
    const jobNodes = new Map<number, { typeId: number; activity: number }>();
    for (const j of seeded.a.jobs) { const [t, a] = String(j.id).split(':'); if (!jobNodes.has(j.blueprintTypeId)) jobNodes.set(j.blueprintTypeId, { typeId: Number(t), activity: Number(a) }); }
    const bpIds = [...jobNodes.keys()].filter(Boolean);
    const blueprints = bpIds.slice(0, Math.max(0, bpIds.length - 2)).map((id, i) => ({ typeId: id, kind: i % 3 === 0 ? 'copy' : 'original', quantity: 1, me: 10 - (i % 4), te: 20 - (i % 5) * 2, runs: null, placeId: SOTIYO_PLACE, holder: 'char', ownerKey: String(pilots[0]!), itemKey: `bp${i}` }));
    const H = 3_600_000;
    const now = Date.now();
    // One row whose runs differ from its only plan job: the engine cannot link it by itself and asks ("Is this your job?").
    // The Avatar job itself is not running (a running or ready root leaves nothing to plan, so Assist and the Timeline would have no unstarted step); every other chain step is.
    const running = seeded.a.jobs.filter(j => !String(j.id).startsWith(`${AVATAR}:`)).filter((_, i) => i % 2 === 0).slice(0, 24);
    const odd = running.findIndex((j, i) => i > 1 && seeded.a!.jobs.filter(o => o.blueprintTypeId === j.blueprintTypeId).length === 1);
    const jobs = running.map((j, i) => {
      const n = jobNodes.get(j.blueprintTypeId)!;
      const place = n.activity === 11 ? TATARA_PLACE : SOTIYO_PLACE;
      const end = i === 0 ? now - H : now + (i === 1 ? 5 * H : (i + 2) * 9 * H);
      return { jobId: 700000 + i, activity: n.activity === 11 ? 11 : 1, blueprintTypeId: j.blueprintTypeId, productTypeId: n.typeId, runs: (j.runs || 1) + (i === odd ? 1 : 0), licensedRuns: (j.runs || 1) + (i === odd ? 1 : 0), status: i === 0 ? 'ready' : 'active', startAt: now - 20 * H, endAt: end, facilityId: place, placeId: place, holder: 'char', ownerKey: String(pilots[i % Math.min(3, pilots.length)]), installedByCountedCharacter: true };
    });
    jobs.push({ jobId: 799999, activity: 1, blueprintTypeId: 691, productTypeId: 587, runs: 10, licensedRuns: 10, status: 'active', startAt: now - H, endAt: now + 2 * H, facilityId: JITA_STATION, placeId: JITA_STATION, holder: 'char', ownerKey: String(pilots[1 % pilots.length]), installedByCountedCharacter: true });
    log(`ASSETS stock=${stock.length} blueprints=${blueprints.length}/${bpIds.length} jobs=${jobs.length}`);
    return { seeded, nodes, stock, places, blueprints, jobs };
  };

  return {
    shim, eye, win, host, assetsDir, answer, rect, size,
    page, q, text, inner, has, says, hooks, see, click, setValue, realClick, scrollTo, resize, setScheme,
    ready, reload, assetsDo, home, tab, openProject, newProject, next, pickTarget,
    tap, settle, toBuild, toReview, buyTotalIsk, reviewTileIsk, seedS1,
  };
}
