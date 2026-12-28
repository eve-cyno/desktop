/**
 * Screenshot walk of the Thera plugin (`scripts/owner-eye.sh thera [out-dir]`, not a test.sh step).
 *
 * The SHIPPED plugin (no --dev) and the shipped Map run in the real PluginHost with the real cynod. SSO and the ESI location call are
 * tools/fake-sso, the Data API is tools/thera-eye (one tool, get_thera_connections; scenes switched through POST /__control).
 * Every state is captured in both schemes (compact density) into out-dir, with index.md (what each screen must show, or why it was not
 * reached) and log.txt. The page never asks again within 5 minutes, so each scene reloads the plugin.
 */
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow, app } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { DataApiBroker } from './ai/dataapi';
import type { VaultSecrets } from './ai/secrets';
import type { AiSettingsStore } from './ai/settings';
import type { PermissionPrompter } from './grants';
import type { OptionalSet } from './optional';
import { PluginHost } from './plugins';
import { waitVaultUsable } from './vaultwait';
import { done } from './testmodes';
import { fakeOrigin, waitFor } from './testmode-fitmanager';

const ID = 'dev.evecyno.thera';
const MAP = 'dev.evecyno.map';
const LOC = 'esi-location.read_location.v1';
const J = JSON.stringify;
const EYE_SIZE: [number, number] = [1280, 800];
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const FONTS_DARK = { display: '"Space Grotesk", system-ui, sans-serif', body: '"Space Grotesk", system-ui, sans-serif', mono: '"JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace' };
const FONTS_LIGHT = { display: '"Figtree", system-ui, sans-serif', body: '"Figtree", system-ui, sans-serif', mono: FONTS_DARK.mono };
/** The two palettes of the design boards, both at the compact density (the same as the Industry walk). */
const THEMES: Record<'dark' | 'light', ThemeInfo> = {
  dark: { id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'compact', motion: 'full', radius: 2, fonts: FONTS_DARK,
    colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' } },
  light: { id: 'cyno', name: 'Cyno', scheme: 'light', density: 'compact', motion: 'full', radius: 6, fonts: FONTS_LIGHT,
    colors: { window: '#dce0e8', background: '#eff1f5', surface: '#e6e9ef', raised: '#ccd0da', line: '#acb0be', text: '#4c4f69', textMuted: '#5c5f77', textDim: '#6c6f85', ok: '#40a02b', warn: '#df8e1d', bad: '#d20f39', own: '#1e66f5' } },
};
const PILOT = 90000101;

const STATES: Array<[string, string]> = [
  ['T-01-first-start', 'the band reads loading while the first answer is on its way; no rows, no error'],
  ['T-02-loaded', 'band with age, count and Refresh; rows sorted by jumps; filters; no location, so the location note'],
  ['T-03-eol', 'End of life: lifetimes under 4 h in words and colour, a 2 min row'],
  ['T-04-wh-exit', 'wormhole exits (C5 Turnur, C2, C1): class labels, jumps unknown, sort last'],
  ['T-05-stale', 'a copy older than 30 min: band says stale, the rows stay'],
  ['T-06-quota', 'quota with a copy: band "Out of free data calls", retry seconds; rows stay'],
  ['T-07-filters', 'Turnur hub, Null space, Fits my ship at Capital: shown count and the filtered message when nothing matches'],
  ['T-08-narrow', 'the loaded list at 560 px, nothing clipped'],
  ['T-09-no-location-permission', 'location permission left off: the note with the type-a-system field'],
  ['T-10-location-granted', 'location permission on: jumps filled from the pilot system'],
  ['T-11-quota-first', 'quota on first start (no copy): the full error message'],
  ['T-12-key', 'data key needed'],
  ['T-13-down', 'service unavailable on first start'],
  ['T-14-empty', 'no open connections'],
  ['T-15-cut', '"N rows cut" note with 50 rows'],
  ['T-16-location-unreadable', 'location permission on but no character selected: the note says why and offers the type-a-system field'],
];

export async function runTheraEyeTest(cynod: Cynod) {
  const out = path.resolve(process.env.EVECYNO_OWNER_EYE_OUT || path.join(__dirname, '..', 'tmp', 'owner-eye-thera'));
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) if (/^(\d+-|fail-).*\.png$/.test(f) || f === 'index.md' || f === 'log.txt') fs.rmSync(path.join(out, f));
  const log = (l: string) => { fs.appendFileSync(path.join(out, 'log.txt'), l + '\n'); console.log('EYE ' + l); };
  const rows = new Map<string, { files: string[]; reached: boolean; note: string }>();
  let seq = 0, uncaught = 0, finished = false;
  let scheme: 'dark' | 'light' = 'dark';
  const probes: string[] = [];

  const finish = (ok: boolean, why: string) => {
    if (finished) return;
    finished = true;
    const lines = ['# Thera owner-eye walk', '', '| State | Must show | Files | Reached live | Note |', '| --- | --- | --- | --- | --- |'];
    let unexplained = 0;
    for (const [id, must] of STATES) {
      const r = rows.get(id);
      if (!r?.reached && !r?.note) unexplained++;
      lines.push(`| ${id} | ${must} | ${r?.files.join('<br>') ?? ''} | ${r?.reached ? 'yes' : 'no'} | ${r?.note || (r?.reached ? '' : 'not run')} |`);
    }
    fs.writeFileSync(path.join(out, 'index.md'), [...lines, ...probes].join('\n') + '\n');
    log(`COVERAGE states=${STATES.length} reached=${[...rows.values()].filter(r => r.reached).length} pngs=${fs.readdirSync(out).filter(f => /^\d+-.*\.png$/.test(f)).length} uncaught=${uncaught}`);
    done(ok && uncaught === 0 && unexplained === 0, why || (uncaught ? `${uncaught} uncaught errors` : unexplained ? `${unexplained} states without a reason` : ''));
  };
  const limit = setTimeout(() => { log('TIMEOUT'); finish(false, 'the walk hit its time limit'); }, 1_500_000);
  process.on('uncaughtException', e => { uncaught++; log(`UNCAUGHT main ${e.stack ?? e}`); });
  process.on('unhandledRejection', e => { uncaught++; log(`UNCAUGHT main-rejection ${e instanceof Error ? e.stack : String(e)}`); });

  const dist = (name: string, id: string) => path.resolve(__dirname, '..', '..', 'plugins', name, 'dist', id);
  const src = dist('thera', ID), mapSrc = dist('map', MAP);
  if (!fs.existsSync(path.join(src, 'plugin.json')) || fs.existsSync(path.join(src, 'engine', 'fake.js'))) return finish(false, 'the shipped Thera build is missing');
  if (!fs.existsSync(path.join(mapSrc, 'plugin.json'))) return finish(false, 'the shipped Map build is missing');
  const api = (process.env.EVECYNO_TEST_DATAAPI_BASE ?? '').replace(/\/$/, '');
  if (api === '') return finish(false, 'EVECYNO_TEST_DATAAPI_BASE is not set');
  const scene = async (body: object): Promise<void> => {
    const r = await fetch(`${api}/__control`, { method: 'POST', body: J(body) });
    if (!r.ok) throw new Error(`the fake refused ${J(body)} (${r.status})`);
  };

  try {
    const usable = await waitVaultUsable(m => cynod.call(m), Date.now, sleep, 20_000);
    if (!usable.ok) return finish(false, `the vault is not usable: ${usable.reason}`);
    const sso = fakeOrigin();
    await (await fetch(`${sso}/__control`, { method: 'POST', body: J({ next: PILOT }) })).text();
    const begun = await cynod.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', { scopes: ['publicData', LOC] });
    const u = new URL(begun.authorizeUrl);
    const waiting = cynod.call<{ code?: string; character?: { id: number } }>('vault.wait', { attemptId: begun.attemptId });
    const a = await fetch(new URL(u.pathname + u.search, sso), { redirect: 'manual' });
    const loc = a.headers.get('location');
    if (a.status !== 302 || loc === null) throw new Error(`the fake authorize answered ${a.status}`);
    await (await fetch(new URL(loc))).text();
    const res = await waiting;
    if (res.code || res.character?.id !== PILOT) throw new Error(`the sign-in ended with ${res.code ?? 'another character'}`);
    log('SIGNIN pilot');

    const win = new BaseWindow({ width: EYE_SIZE[0], height: EYE_SIZE[1], title: 'EVE-Cyno thera eye' });
    const broker = new DataApiBroker({ base: api, secrets: {} as VaultSecrets, settings: { get: () => ({ dataKeySet: false }) } as unknown as AiSettingsStore, log: l => log('DATAAPI ' + l) });
    const answer: { declined?: OptionalSet } = { declined: { esi: [LOC] } };
    const prompter: PermissionPrompter = { async ask() { return { decision: 'allow' as const, ...(answer.declined !== undefined ? { declined: answer.declined } : {}) }; } };
    const host = new PluginHost(win, cynod, () => undefined, {
      prompter, isBuiltIn: id => id === ID || id === MAP, sourceOfPlugin: () => 'bundled', dataApi: broker,
      clipboardPort: { readText: async () => '', hasHint: async () => false },
    });
    host.themeFor = () => THEMES[scheme];
    for (const id of [ID, MAP]) host.grants.revoke(id);

    const page = <T>(expr: string): Promise<T> => host.evalIn(ID, expr) as Promise<T>;
    const q = <T>(expr: string): Promise<T | null> => page<T | null>(`(() => { try { return (${expr}); } catch { return null; } })()`);
    const text = async () => String(await q<string>('document.body.innerText') ?? '');
    const has = async (sel: string) => (await q<boolean>(`!!document.querySelector(${J(sel)})`)) === true;
    const state = () => q<string>(`document.querySelector('[data-t="band-age"]')?.getAttribute('data-state')`);
    const nrows = async () => (await q<number>(`document.querySelectorAll('[data-t="row"]').length`)) ?? 0;
    const hooks = () => q<string>(`[...new Set([...document.querySelectorAll('[data-t]')].map(e => e.getAttribute('data-t')))].join(' ')`);
    const setSel = (sel: string, v: string) => q<boolean>(`(() => { const e = document.querySelector(${J(sel)}); e.value = ${J(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const setFits = (on: boolean) => q<boolean>(`(() => { const e = document.querySelector('[data-t="filter-fits"]'); e.checked = ${on}; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);

    let watched: unknown = null;
    const watch = () => {
      const wc = host.viewOf(ID)?.webContents;
      if (!wc || wc === watched) return;
      watched = wc;
      wc.on('console-message', (...args: unknown[]) => {
        const e = args[0] as { level?: unknown; message?: string };
        const level = typeof args[1] === 'number' ? args[1] : e.level;
        const message = typeof args[2] === 'string' ? args[2] : String(e.message ?? '');
        if (level !== 3 && level !== 'error') return;
        if (/Uncaught/i.test(message)) uncaught++;
        log(`PAGE-ERROR ${message.slice(0, 300)}`);
      });
      wc.on('render-process-gone', () => { uncaught++; log('UNCAUGHT the plugin renderer is gone'); });
    };
    const resize = async (w: number, h: number) => {
      win.setContentSize(w, h);
      host.viewOf(ID)!.setBounds({ x: 0, y: 0, width: w, height: h });
      await waitFor(`width ${w}`, 10_000, async () => (await q<number>('window.innerWidth')) === w);
      await sleep(350);
    };
    const setScheme = async (s: 'dark' | 'light') => {
      scheme = s;
      host.broadcast('theme.changed', id => host.themeOf(id));
      await waitFor(`the ${s} scheme`, 10_000, async () => (await q<string>(`document.querySelector('#th-root')?.getAttribute('data-scheme')`)) === s);
      await sleep(250);
    };
    const grab = async (file: string) => {
      for (let i = 0; i < 20; i++) {
        const img = await host.viewOf(ID)!.webContents.capturePage();
        if (!img.isEmpty()) { fs.writeFileSync(path.join(out, file), img.toPNG()); return; }
        await sleep(100);
      }
      throw new Error(`no picture for ${file}`);
    };
    const shoot = async (id: string, suffix = '') => {
      const nn = String(++seq).padStart(2, '0');
      const files: string[] = [];
      for (const s of ['dark', 'light'] as const) {
        await setScheme(s);
        const file = `${nn}-${id}${suffix}-${s}.png`;
        await grab(file);
        files.push(file);
      }
      await setScheme('dark');
      return files;
    };
    /** One state: drive to it, wait for its check, shoot it. A state whose check never holds is logged with the page text and a fail shot. */
    const step = async (id: string, act: () => Promise<void>, o: { narrow?: boolean; note?: string; dump?: boolean } = {}) => {
      try {
        await act();
        await sleep(400);
        const files = await shoot(id);
        if (o.narrow) {
          await resize(560, 760);
          files.push(...await shoot(id, '@narrow'));
          const over = await q<number>('document.documentElement.scrollWidth - window.innerWidth');
          log(`WIDTH ${id} 560px overflow=${over}`);
          await resize(EYE_SIZE[0], EYE_SIZE[1]);
        }
        rows.set(id, { files, reached: true, note: o.note ?? '' });
        const t = (await text()).replace(/\s+/g, ' ').slice(0, 900);
        log(`SHOT ${id}${o.dump ? ' ' + t : ''}`);
        probes.push(`${id} text: ${t.replace(/\|/g, '/')}`);
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        log(`MISS ${id}: ${why}`);
        log(`PAGE ${(await text()).replace(/\s+/g, ' ').slice(0, 700)}`);
        log(`HOOKS ${await hooks()}`);
        try { await grab(`fail-${id}.png`); } catch { /* the log has the text */ }
        rows.set(id, { files: [], reached: false, note: why.replace(/\|/g, '/').slice(0, 200) });
        if ((await q<number>('window.innerWidth')) !== EYE_SIZE[0]) await resize(EYE_SIZE[0], EYE_SIZE[1]).catch(() => undefined);
      }
    };

    const rect = { x: 0, y: 0, width: EYE_SIZE[0], height: EYE_SIZE[1] };
    if ((await host.open(mapSrc, rect)) === null) return finish(false, 'Map did not load');
    if ((await host.open(src, rect)) === null) return finish(false, 'Thera did not load');
    const ready = async (until: 'rows' | 'state') => {
      await waitFor('the Thera page', 60_000, async () => host.isReady(ID) && await has('[data-t="band"]'));
      watch();
      await setScheme(scheme);
      await waitFor('an answer', 30_000, async () => until === 'rows' ? (await nrows()) > 0 : (await state()) !== 'loading' && (await state()) !== null);
    };
    /** A fresh page on the given scene (the page asks on open, never again within 5 minutes). */
    const reload = async (s: string, until: 'rows' | 'state' = 'rows', extra: object = {}) => {
      await scene({ scene: s, delayMs: 0, ...extra });
      host.unload(ID);
      await host.restart(ID);
      await ready(until);
      host.viewOf(ID)!.setBounds(rect);
    };
    await waitFor('the first load', 60_000, async () => host.isReady(ID));

    // First start: the answer is held back, so the loading band is visible.
    await step('T-01-first-start', async () => {
      await scene({ scene: 'normal', delayMs: 6000 });
      host.unload(ID);
      await host.restart(ID);
      await waitFor('the band', 60_000, async () => host.isReady(ID) && await has('[data-t="band"]'));
      watch();
      await setScheme(scheme);
      if ((await state()) !== 'loading') throw new Error(`band state is ${await state()}, not loading`);
      await sleep(100);
      // the shoot() below takes ~2 s; the answer is due 6 s after the ask
    }, { dump: true });
    await waitFor('the held answer', 30_000, async () => (await nrows()) > 0);

    // The location permission is declined: the note with the type-a-system field.
    await step('T-09-no-location-permission', async () => {
      await reload('normal');
      if (!(await has('[data-t="loc-note"]'))) throw new Error('no location note on a page without the permission');
    }, { dump: true });

    await step('T-02-loaded', async () => { await reload('normal'); }, { narrow: true, dump: true });
    {
      // The loaded list's narrow shot is of the loaded list, taken above as @narrow; indexed as its own row.
      const r = rows.get('T-02-loaded');
      if (r?.reached) rows.set('T-08-narrow', { files: r.files.filter(f => f.includes('@narrow')), reached: true, note: 'shots of T-02 at 560 px' });
    }
    await step('T-03-eol', async () => { await reload('eol'); }, { narrow: true, dump: true });
    await step('T-04-wh-exit', async () => { await reload('wh'); }, { dump: true });

    await step('T-05-stale', async () => {
      await reload('normal');
      await scene({ scene: 'down' });
      await page<boolean>(`(() => { const o = Date.now.bind(Date); Date.now = () => o() + 31 * 60000; document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
      await waitFor('the stale band', 20_000, async () => (await state()) === 'stale');
    }, { dump: true });

    await step('T-06-quota', async () => {
      await reload('normal');
      await scene({ scene: 'quota', retryAfter: 90 });
      await page<boolean>(`(() => { const o = Date.now.bind(Date); Date.now = () => o() + 6 * 60000; document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
      await waitFor('the quota band', 20_000, async () => (await state()) === 'quota');
    }, { dump: true });

    await step('T-07-filters', async () => {
      await reload('wh');
      await setSel('[data-t="filter-hub"]', 'turnur');
      await sleep(250);
      await grab(`probe-filter-turnur.png`);
      probes.push(`probe turnur: ${(await text()).replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 500)}`);
      await setSel('[data-t="filter-hub"]', 'all');
      await setSel('[data-t="filter-space"]', 'null');
      await setFits(true);
      await setSel('[data-t="filter-ship"]', 'capital');
      await sleep(250);
      probes.push(`probe null+capital: ${(await text()).replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 500)}`);
      await grab(`probe-filter-nullcapital.png`);
      if (!(await has('[data-t="state-filtered"]'))) probes.push('note: null space + fits capital did not reach the filtered message');
    }, { dump: true });

    await step('T-11-quota-first', async () => { await reload('quota', 'state', { retryAfter: 90 }); }, { dump: true });
    await step('T-12-key', async () => { await reload('key', 'state'); }, { dump: true });
    await step('T-13-down', async () => { await reload('down', 'state'); }, { dump: true });
    await step('T-14-empty', async () => { await reload('empty', 'state'); }, { dump: true });
    await step('T-15-cut', async () => { await reload('cut'); }, { dump: true });

    // The location permission is granted: jumps from the pilot's system.
    await step('T-10-location-granted', async () => {
      // The user switches the optional location permission on (the Privacy switch); the registry restarts the plugin with it.
      answer.declined = undefined;
      await scene({ scene: 'normal', delayMs: 0 });
      const r = await host.registry.allowOptional(ID, { esi: [LOC] }, 'user');
      if (r !== 'granted') throw new Error(`allowOptional answered ${r}`);
      await ready('rows');
      // The install prompt has the user pick the characters ("selected"); the test prompter picks none, so the walk picks the pilot here and reloads.
      const rec = host.grants.get(ID)!;
      host.grants.setSaved({ ...rec, granted: { ...rec.granted, selected: [PILOT] } });
      host.unload(ID);
      await host.restart(ID);
      await ready('rows');
      await waitFor('jumps in a row', 40_000, async () => (await q<boolean>(`[...document.querySelectorAll('[data-t="row-jumps"]')].some(e => /\\d/.test(e.textContent))`)) === true);
    }, { dump: true });

    // The permission is on but no character is selected: the location cannot be read, and the page says so.
    await step('T-16-location-unreadable', async () => {
      const rec = host.grants.get(ID)!;
      host.grants.setSaved({ ...rec, granted: { ...rec.granted, selected: [] } });
      await reload('normal');
      if (!(await has('[data-t="loc-note"]'))) throw new Error('no location note when the location cannot be read');
    }, { dump: true });

    clearTimeout(limit);
    finish(true, '');
  } catch (e) {
    log(`ERROR ${e instanceof Error ? e.stack : String(e)}`);
    clearTimeout(limit);
    finish(false, e instanceof Error ? e.message : String(e));
  }
  void app;
}
