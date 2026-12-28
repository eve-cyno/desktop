// --test=assets-shots (test builds only): the owner-eye check of the Assets plugin. The SHIPPED Assets plugin (plugins/assets/dist/dev.evecyno.assets, built by
// `node plugins/assets/scripts/build.mjs`) runs in the real PluginHost with the real cynod test sidecar (its broker, vault, ESI cache and error budget are the product's),
// the host's own store process and data packs (sde.types, sde.universe). Only the world is fake: the fake SSO (tools/fake-sso) signs two pilots in through the vault's own
// add round, and a fake ESI with a realistic world (tools/fake-assets-esi) answers the broker. Nothing here reaches the network; no token is real.
//
// The mode drives the page like a user (clicks on its own elements) and saves a PNG of the plugin view plus a text dump (innerText) of every screen and state:
//   EVECYNO_AS_SHOTS   the directory for <name>.png and <name>.txt (default tmp/assets-shots)
//   EVECYNO_AS_LIVE=1  stage 2: no fake control and no scripted failures. The profile and cynod come from EVECYNO_TEST_USER_DATA / CYNOD_DATA_DIR as given (the characters are
//                      the ones already signed in there; no add round, no fake ESI/SSO needed); the mode only waits for the first sync and shoots the plain screens.
// tools/fake-assets-esi/run-shots.sh starts both fakes with a throwaway profile and runs this mode under Xvfb and a memory cap.
// A scene that fails is printed (`SCENE_FAIL <name>: <why>`) and the run goes on, so one broken screen does not hide the others; the exit code is 1 when any scene failed.
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow, clipboard } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { allowAll, copyPlugin, done } from './testmodes';
import { ScriptedPrompter } from './grants';
import { LAYOUT_KIT } from './testmode-layout-rules';

const ID = 'dev.evecyno.assets';
const THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full', radius: 2,
  colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' },
  fonts: { display: '"Space Grotesk", system-ui, sans-serif', body: '"Space Grotesk", system-ui, sans-serif', mono: '"JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace' },
};
/** EVECYNO_AS_SCHEME=light: Catppuccin Latte tokens (the values of the plugin designs' light frames). */
const LIGHT: ThemeInfo = { ...THEME, id: 'latte', name: 'Latte', scheme: 'light', colors: { window: '#dce0e8', background: '#eff1f5', surface: '#e6e9ef', raised: '#ccd0da', line: '#acb0be', text: '#4c4f69', textMuted: '#5c5f77', textDim: '#6c6f85', ok: '#40a02b', warn: '#df8e1d', bad: '#d20f39', own: '#1e66f5' } };
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const ONE = 90000101, TWO = 90000102;
/** The six optional corporation scopes of the Assets manifest. */
const CORP_SCOPES = ['esi-assets.read_corporation_assets.v1', 'esi-characters.read_corporation_roles.v1', 'esi-corporations.read_divisions.v1', 'esi-industry.read_corporation_jobs.v1', 'esi-markets.read_corporation_orders.v1', 'esi-wallet.read_corporation_wallets.v1'];

/** A year of value points for both pilots, as SQL for the plugin's own eveCyno.db.write: hourly for 90 days, daily before; pilot Two has a 5 h gap (hours 40 to 44 back). Shared by the m2 and the narrow walks. */
function historySeedSql(): string {
  return `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2160 + 275),
 base AS (SELECT * FROM value_point WHERE rowid IN (SELECT max(rowid) FROM value_point GROUP BY owner_char_id, holder_kind, holder_id)),
 pt AS (SELECT b.*, n.i AS i, CASE WHEN n.i <= 2160 THEN (b.taken_at / 3600000 * 3600000) - n.i * 3600000
   ELSE (b.taken_at / 86400000 * 86400000) + 43200000 - (90 + n.i - 2160) * 86400000 END AS at,
   0.55 + 0.45 * (1.0 - n.i / 2435.0) + ((n.i * 7919) % 101) / 1500.0 AS f FROM base b, n WHERE NOT (b.owner_char_id = 90000102 AND n.i BETWEEN 40 AND 44))
 INSERT OR IGNORE INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk, contracts_isk, items, priced, price_as_of, sell_items, sell_priced, null_lines, contract_items, contract_priced)
 SELECT owner_char_id, holder_kind, holder_id, at, CASE WHEN i <= 2160 THEN 'hour' ELSE 'day' END, items_isk * f, wallet_isk * (0.6 + 0.4 * f), sell_orders_isk * f, escrow_isk * f, contracts_isk * f,
  CAST(items * (0.8 + 0.2 * f) AS INTEGER), CAST(priced * (0.8 + 0.2 * f) AS INTEGER), price_as_of, sell_items, sell_priced, null_lines, contract_items, contract_priced FROM pt`;
}

export async function runAssetsShotsTest(cynod: Cynod): Promise<void> {
  const live = process.env.EVECYNO_AS_LIVE === '1';
  const SHOTS = process.env.EVECYNO_AS_SHOTS ?? path.resolve(__dirname, '..', '..', 'tmp', 'assets-shots');
  const failed: string[] = [];
  let current = 'setup';
  // The whole run's limit. A live sync waits for the driver's .go file, so it gets a longer default; its wait stays inside the limit.
  const timeoutS = Number(process.env.EVECYNO_AS_TIMEOUT_S ?? (live ? 1500 : 900));
  setTimeout(() => done(false, `timeout in ${current}`), timeoutS * 1000);
  // Live: at 85 % of the limit the walk stops starting new scenes, so the History restore, the store scene and the summary (all quick) still run before the limit.
  let softStop = false;
  if (live) setTimeout(() => { softStop = true; }, timeoutS * 850);
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'assets', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/assets/scripts/build.mjs)');
  fs.mkdirSync(SHOTS, { recursive: true });

  const fakeEsi = process.env.EVECYNO_TEST_ESI_BASE_URL ?? '';
  const sso = process.env.EVECYNO_TEST_SSO_METADATA_URL ? new URL(process.env.EVECYNO_TEST_SSO_METADATA_URL).origin : '';
  if (!live && (!/^http:\/\/127\.0\.0\.1:\d+$/.test(fakeEsi) || sso === '')) return done(false, 'EVECYNO_TEST_ESI_BASE_URL / EVECYNO_TEST_SSO_METADATA_URL are not set (tools/fake-assets-esi/run-shots.sh sets them)');
  const ssoControl = async (body: object): Promise<void> => { if (!live) await fetch(`${sso}/__control`, { method: 'POST', body: J(body) }); };
  const control = async (body: object): Promise<void> => { if (!live) await fetch(`${fakeEsi}/__control`, { method: 'POST', body: J(body) }); };

  // EVECYNO_AS_WIDTH narrows the window (round 7: the export result line below 900 px)
  const WIDTH = Math.max(360, Math.min(1400, Number(process.env.EVECYNO_AS_WIDTH) || 1280));
  /** EVECYNO_AS_HEIGHT: the window height (a tall pop-out or a maximised window on a tall screen); the Xvfb screen must be as tall (run-shots.sh EVECYNO_AS_SCREEN_H). */
  const HEIGHT = Math.max(400, Math.min(2400, Number(process.env.EVECYNO_AS_HEIGHT) || 800));
  const win = new BaseWindow({ width: WIDTH, height: HEIGHT, title: 'EVE-Cyno Assets (B4)' });
  const exportDir = path.join(SHOTS, 'exports');
  fs.mkdirSync(exportDir, { recursive: true });
  let saveName = '';
  const host = new PluginHost(win, cynod, () => undefined, {
    // m3-declined: the first ask (the install) switches the six corporation scopes off; the later ask (the action Allow corporation data) allows what it names.
    prompter: process.env.EVECYNO_AS_SCENARIO === 'm3-declined' ? new ScriptedPrompter([{ decision: 'allow', declined: { esi: [...CORP_SCOPES] } }, { decision: 'allow' }]) : allowAll(), isBuiltIn: id => id === ID,
    fileDialogs: {
      save: async o => { saveName = o.defaultName; return path.join(exportDir, o.defaultName); },
      open: async () => null,
      confirm: async () => true,
    },
  });
  host.themeFor = () => (process.env.EVECYNO_AS_SCHEME === 'light' ? LIGHT : THEME);
  const js = async <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;
  const text = (): Promise<string> => js<string>('document.body.innerText');

  // ---- helpers
  const log: string[] = [];
  async function shot(name0: string, note = ''): Promise<void> {
    const name = process.env.EVECYNO_AS_SCENARIO === 'errors' && !name0.startsWith('er-') ? `er-${name0}` : name0;
    let last: unknown;
    for (let i = 0; i < 30; i++) {
      try {
        const img = await host.viewOf(ID)!.webContents.capturePage();
        if (!img.isEmpty()) {
          fs.writeFileSync(path.join(SHOTS, `${name}.png`), img.toPNG());
          const t = await text().catch(() => '');
          fs.writeFileSync(path.join(SHOTS, `${name}.txt`), t);
          console.log(`SHOT ${name} ${img.getSize().width}x${img.getSize().height}${note ? ' ' + note : ''}`);
          log.push(name);
          return;
        }
        last = new Error('empty capture');
      } catch (e) { last = e; }
      await sleep(100);
    }
    throw last;
  }
  async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
    const end = Date.now() + ms;
    for (;;) {
      try { if (await ok()) return; } catch { /* the page may be reloading */ }
      if (Date.now() >= end) break;
      await sleep(100);
    }
    throw new Error(`${what}: not within ${ms} ms`);
  }
  const has = (sel: string): Promise<boolean> => js<boolean>(`document.querySelector(${J(sel)}) !== null`);
  const hasText = (re: string): Promise<boolean> => js<boolean>(`new RegExp(${J(re)}).test(document.body.innerText)`);
  /** Clicks the first visible, enabled element of SEL whose text (or aria-label) matches RE. */
  const click = (sel: string, re: string): Promise<boolean> => js<boolean>(`(() => { const r = new RegExp(${J(re)}); const e = [...document.querySelectorAll(${J(sel)})].find(x => (r.test((x.textContent || '').trim()) || r.test(x.getAttribute('aria-label') || '') || r.test(x.getAttribute('title') || '')) && !x.disabled && x.getAttribute('aria-disabled') !== 'true' && x.getClientRects().length > 0); if (!e) return false; e.click(); return true; })()`);
  const mustClick = async (sel: string, re: string, ms = 8000): Promise<void> => waitFor(`click ${sel} /${re}/`, ms, () => click(sel, re));
  /** A real mouse click (with the user activation the host's gesture checks need: files.beginSave refuses a script click) on the first element of SEL whose text matches RE. */
  const realClick = async (sel: string, re: string): Promise<void> => {
    const at = await js<{ x: number; y: number } | null>(`(() => { const r = new RegExp(${J(re)}); const e = [...document.querySelectorAll(${J(sel)})].find(x => r.test((x.textContent || '').trim()) && x.getClientRects().length > 0); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
    if (!at) throw new Error(`realClick: no ${sel} /${re}/`);
    const wc = host.viewOf(ID)!.webContents;
    wc.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y }); await sleep(80);
    wc.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await sleep(500);
  };
  const key = async (k: string, mods: { ctrl?: boolean; shift?: boolean } = {}): Promise<void> => {
    const wc = host.viewOf(ID)!.webContents;
    const m: ('control' | 'shift')[] = [...(mods.ctrl ? ['control' as const] : []), ...(mods.shift ? ['shift' as const] : [])];
    wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m });
    wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m });
    await sleep(150);
  };
  const type = async (sel: string, value: string): Promise<void> => {
    await js(`(() => { const e = document.querySelector(${J(sel)}); e.focus(); e.value = ${J(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(500);
  };
  /** Fails the scene when the page scrolls sideways; names the widest offender. With a chart tooltip open, it must sit inside the chart box. */
  const noOverflow = async (what: string): Promise<void> => {
    const r = await js<{ sw: number; cw: number; worst: string; tip: string }>(`(() => { const d = document.scrollingElement; let worst = '', w = 0; for (const e of document.querySelectorAll('body *')) { const b = e.getBoundingClientRect(); if (b.right > d.clientWidth + 0.5 && b.right > w) { w = b.right; worst = e.tagName + '.' + String(e.className).slice(0, 60) + ' right=' + Math.round(b.right); } } const c = document.querySelector('.as-chart'), t = document.querySelector('.as-chart-tip, [role="tooltip"]'); let tip = ''; if (c && t && t.getClientRects().length) { const cb = c.getBoundingClientRect(), tb = t.getBoundingClientRect(); if (tb.left < cb.left - 0.5 || tb.right > cb.right + 0.5) tip = 'tooltip ' + Math.round(tb.left) + '..' + Math.round(tb.right) + ' outside chart ' + Math.round(cb.left) + '..' + Math.round(cb.right); } return { sw: d.scrollWidth, cw: d.clientWidth, worst, tip }; })()`);
    if (r.sw > r.cw) throw new Error(`${what}: horizontal overflow scrollWidth ${r.sw} > clientWidth ${r.cw}; widest ${r.worst}`);
    if (r.tip) throw new Error(`${what}: ${r.tip}`);
  };
  const tab = async (id: string): Promise<void> => { await mustClick('[role="tab"]', `^${id}$`); await sleep(700); };
  async function scene(name: string, f: () => Promise<void>): Promise<void> {
    current = name;
    try { await f(); console.log(`SCENE_OK ${name}`); } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 300);
      console.log(`SCENE_FAIL ${name}: ${msg}`); failed.push(name);
      try { await shot(`zz-fail-${name}`, 'failure'); } catch { /* the page is gone */ }
    }
  }
  const esiStats = async (): Promise<Record<string, number>> => live ? {} : (await (await fetch(`${fakeEsi}/__stats`)).json()) as Record<string, number>;

  try {
    // ---- sign in the two pilots through the vault's own add round (the fake SSO is the browser's other end)
    if (!live) {
      const manifest0 = (JSON.parse(fs.readFileSync(path.join(src, 'plugin.json'), 'utf8')) as { permissions: { esi: string[]; optional?: { esi?: string[] } } }).permissions;
      const scopes = manifest0.esi;
      const scenario0 = process.env.EVECYNO_AS_SCENARIO ?? 'main';
      // Pilot One holds the six corporation scopes (turned on in Settings > Characters in the product); Pilot Two does not (corporation data off for it).
      const withCorp = scenario0 === 'm3' || scenario0 === 'm3-declined';
      await ssoControl({ accessTtl: scenario0 === 'reauth' ? 10 : 90 }); // short-lived access tokens: a refresh (and so a revoked sign-in) shows soon
      for (const pilot of [ONE, TWO]) {
        await fetch(`${sso}/__control`, { method: 'POST', body: J({ next: pilot }) });
        const begun = await cynod.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', { scopes: withCorp && pilot === ONE ? [...scopes, ...(manifest0.optional?.esi ?? [])] : scopes });
        const u = new URL(begun.authorizeUrl);
        const redirect = await fetch(new URL(u.pathname + u.search, sso), { redirect: 'manual' });
        await (await fetch(redirect.headers.get('location') ?? '')).text();
        const round = await cynod.call<{ code?: string; character?: { id: number } }>('vault.wait', { attemptId: begun.attemptId });
        if (round.character?.id !== pilot) throw new Error(`sign-in of ${pilot}: ${round.code ?? 'no character'}`);
      }
      console.log('INFO two pilots signed in');
      // the first sync is held, so its in-progress state can be seen. m2-states also holds every contract items read, so the loading and the error state can be opened before the pacer has read them all.
      if (withCorp) await control({ identityExpiresIn: 20 }); // A changed role or corporation shows at the next Sync now (the broker answers from its cache until the answer expires)
      await control({ delay: scenario0 === 'm2-states' ? [{ match: '/assets$', ms: 6000 }, { match: '/items$', ms: 45_000 }] : { match: '/assets$', ms: 6000 } });
    }

    const pluginDir = copyPlugin(src, ID);
    // m2 prune scene: EVECYNO_AS_QUOTA_MB lowers the quota in the throwaway COPY of the manifest (never the shipped one) so the 80 % question can be reached with a small store.
    // Never in live mode: a lower quota would reach the owner's grants.json and make the store refuse writes.
    const quotaMb = live ? 0 : Number(process.env.EVECYNO_AS_QUOTA_MB ?? 0);
    if (quotaMb > 0) {
      const mf = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
      mf.permissions.database.quotaMB = quotaMb;
      fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(mf, null, 2));
    }
    // Live summary (EVECYNO_AS_LIVE=1): the plugin store's schema version before the page migrates it, read from the 4-byte `user_version` of the SQLite header (offset 60) of the
    // plugin's own `main.sqlite` under the profile dir (EVECYNO_AS_PROFILE, else the user-data dir); null when it cannot be found or read (a WAL not yet checkpointed may hide a newer value).
    const profileDir = process.env.EVECYNO_AS_PROFILE ?? process.env.EVECYNO_TEST_USER_DATA ?? '';
    const filesUnder = (dir: string, depth = 7): string[] => {
      if (dir === '' || depth < 0) return [];
      let out: string[] = [];
      try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) out = out.concat(filesUnder(f, depth - 1)); else if (e.isFile()) out.push(f); } } catch { /* unreadable: skipped */ }
      return out;
    };
    const userVersionOf = (file: string): number | null => {
      try { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 60); return b.readUInt32BE(0); } finally { fs.closeSync(fd); } } catch { return null; }
    };
    const pluginDbFile = (): string | null => filesUnder(profileDir).find((f) => path.basename(f) === 'main.sqlite' && f.includes(ID)) ?? null;
    const schemaBefore = live ? (() => { const f = pluginDbFile(); return f === null ? null : userVersionOf(f); })() : null;
    if ((await host.open(pluginDir, { x: 0, y: 0, width: WIDTH, height: HEIGHT })) === null) return done(false, 'the Assets plugin did not load');
    await waitFor('page ready', 30_000, () => host.isReady(ID));
    await sleep(1500);

    // ---- scenes: the walk through the first screens (EVECYNO_AS_SCENARIO: main (default), first-error, reauth, errors)
    const scenario = process.env.EVECYNO_AS_SCENARIO ?? 'main';
    const pre = scenario === 'main' || scenario === 'm2' || scenario === 'm2-states' || scenario === 'm3' || scenario === 'm3-declined' || scenario === 'narrow' || scenario === 'tall' || scenario === 'ot3' ? '' : scenario === 'first-error' ? 'fe-' : scenario === 'errors' ? 'er-' : 'ra-';
    const S = (n: string): string => `${pre}${n}`;
    const finding = (what: string): void => console.log(`FINDING ${what}`);
    /** The first element matching SEL, as HTML in shots/dom/<name>.html (a dialog's markup, to write the next script from). */
    const dump = async (name: string, sel: string): Promise<void> => {
      const h = await js<string>(`(() => { const e = document.querySelector(${J(sel)}); return e ? e.outerHTML : 'NO ELEMENT ' + ${J(sel)}; })()`);
      fs.mkdirSync(path.join(SHOTS, 'dom'), { recursive: true }); fs.writeFileSync(path.join(SHOTS, 'dom', `${S(name)}.html`), h);
    };
    const esc = async (): Promise<void> => { await key('Escape'); await sleep(400); };
    const setFail = (f: object | null): Promise<void> => control({ fail: f });
    const clickStart = async (): Promise<void> => { if (!live) await mustClick('button', 'Start first sync'); };

    await scene('first-run', async () => {
      if (live) { await shot('00-start-state'); return; }
      await waitFor('first-run screen', 15_000, () => hasText('Start first sync'));
      await shot(S('01-first-run'));
    });

    // The read-only walk of the live run (and, with EVECYNO_AS_LIVE_M2_CHECK=1, of the fake-world run, to check its selectors).
    const runLiveM2 = async (): Promise<void> => {
      // ---- Live: the history and stockpile screens of real data. No clipboard, no Sync now, no stockpile write (the Stockpiles tab is only looked at), no create, edit, delete, backup or restore.
      // What the walk DOES write, exactly:
      //  - `ui_state` rows `history:range` and `history:view` (UI preferences of the History tab): the Range radios and the table/chart swap save them. They are read before the walk
      //    and put back at its end by clicking the stored choice again. A key that was never stored comes back as its default value (30 days, chart), which reads the same.
      //  - the items of a contract that is opened (Contracts, first row of each sub-tab): an unread contract makes the plugin ask ESI for its items (one GET with the plugin's own scopes)
      //    and store them; the plugin's pacer would read the same contract later, so this changes the order of a read, not its kind.
      // Each scene shoots `live-m2-*` (PNG and text dump) and adds counts and flags to `live-m2-summary.json`: no names, ids, item names or ISK.
      const histBefore = await js<Record<string, string>>(`eveCyno.db.query({ sql: "SELECT key, value FROM ui_state WHERE key IN ('history:range', 'history:view')" }).then((r) => Object.fromEntries((r.rows || []).map((x) => [String(x[0]), String(x[1])])), () => ({}))`).catch(() => ({} as Record<string, string>));
      const RANGE_LABEL: Record<string, string> = { '7d': '7 days', '30d': '30 days', '90d': '90 days', '1y': '1 year', all: 'All' };
      const summary: Record<string, unknown> = { scenes: {} as Record<string, unknown> };
      const scenes = summary.scenes as Record<string, unknown>;
      const stats = (): Promise<Record<string, unknown>> => js<Record<string, unknown>>(`(() => { const t = document.body.innerText; return {
        rows: document.querySelectorAll('[role="row"]').length,
        hasBadText: /NaN|undefined|\\[object/.test(t),
        errorBanner: !!document.querySelector('.as-banner[data-tone="bad"], .as-banner[data-tone="warn"], .as-st[data-tone="warn"], .as-err, .as-sline[data-tone="bad"]'),
        historyPoints: [...document.querySelectorAll('polyline.as-cl')].reduce((n, p) => n + (p.getAttribute('points') || '').trim().split(/\\s+/).filter(Boolean).length, 0),
        historyMarks: document.querySelectorAll('circle.as-cp').length,
        tooShort: !!document.querySelector('.as-hist .as-empty'),
      }; })()`);
      const liveM2 = async (name: string, f: () => Promise<void>): Promise<void> => {
        if (softStop) { scenes[name] = { failed: true, skipped: 'time' }; return; }
        await scene(name, async () => { await f(); await sleep(400); scenes[name] = await stats(); });
        if (!(name in scenes)) scenes[name] = { failed: true };
      };
      // The view swap button names the OTHER view, so a click is made only when the page is not in the wanted view already.
      // (hasText tests the whole page text, where ^ and $ anchor to its ends and never match a button: look at the buttons the way click does.)
      const setView = async (v: 'chart' | 'table'): Promise<void> => {
        const re = v === 'table' ? '^Show as table$' : '^Show as chart$';
        const offered = await js<boolean>(`(() => { const r = new RegExp(${J(re)}); return [...document.querySelectorAll('button')].some(x => (r.test((x.textContent || '').trim()) || r.test(x.getAttribute('aria-label') || '') || r.test(x.getAttribute('title') || '')) && !x.disabled && x.getClientRects().length > 0); })()`);
        if (offered) await mustClick('button', re);
      };
      const hist = async (re: string, n: string): Promise<void> => { await mustClick('[role="radio"]', re); await sleep(1800); await shot(n); };
      await liveM2('live-m2-history', async () => {
        await tab('History'); await sleep(1500);
        await hist('^7 days$', 'live-m2-01-history-7d');
        await hist('^90 days$', 'live-m2-02-history-90d');
        await hist('^1 year$', 'live-m2-03-history-1y');
        await hist('^All$', 'live-m2-04-history-all');
        await setView('table'); await sleep(1500); await shot('live-m2-05-history-table');
        await setView('chart'); await sleep(800);
      });
      await liveM2('live-m2-orders', async () => {
        await tab('Orders'); await sleep(1200);
        await mustClick('[role="radio"]', '^Closed$'); await sleep(1500); await shot('live-m2-06-orders-closed');
        await mustClick('[role="radio"]', '^All open$').catch(() => undefined); await sleep(500); // no stored state (the radios keep none)
      });
      const openFirstContract = async (shotName: string): Promise<void> => {
        const opened = await js<boolean>(`(() => { const r = [...document.querySelectorAll('[role="grid"] [role="row"]')].filter((x) => !x.querySelector('[role="columnheader"]'))[0]; if (!r) return false; const c = r.querySelector('[role="gridcell"]') || r; c.click(); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
        if (!opened) { console.log('INFO live contracts: no row to open'); return; }
        await sleep(1200);
        await waitFor('the items read', 60_000, async () => !(await hasText('Loading items')));
        await shot(shotName);
        await esc();
      };
      await liveM2('live-m2-contracts', async () => {
        await tab('Contracts'); await sleep(1500);
        await mustClick('[role="tab"]', '^Characters$'); await sleep(800); await shot('live-m2-07-contracts-characters');
        await openFirstContract('live-m2-08-contract-items-characters');
        await mustClick('[role="tab"]', '^Corporation$'); await sleep(1200); await shot('live-m2-09-contracts-corporation');
        await openFirstContract('live-m2-10-contract-items-corporation');
        await mustClick('[role="tab"]', '^Characters$').catch(() => undefined); await sleep(500);
      });
      await liveM2('live-m2-stockpiles', async () => { await tab('Stockpiles'); await sleep(1500); await shot('live-m2-11-stockpiles'); }); // looked at only
      await liveM2('live-m2-worth', async () => { await tab('Worth'); await sleep(4000); await shot('live-m2-12-worth'); });
      await liveM2('live-m2-items', async () => { await tab('Items'); await sleep(1500); await shot('live-m2-13-items'); });
      // Put the History choices back (the walk clicked all four ranges and both views): the stored range and view, or the default for a key that was never stored.
      await scene('live-m2-restore-history', async () => {
        await tab('History'); await sleep(1200);
        await mustClick('[role="radio"]', `^${RANGE_LABEL[histBefore['history:range'] ?? ''] ?? RANGE_LABEL['30d']}$`); await sleep(600);
        await setView(histBefore['history:view'] === 'table' ? 'table' : 'chart'); await sleep(600);
        const now = await js<Record<string, string>>(`eveCyno.db.query({ sql: "SELECT key, value FROM ui_state WHERE key IN ('history:range', 'history:view')" }).then((r) => Object.fromEntries((r.rows || []).map((x) => [String(x[0]), String(x[1])])), () => ({}))`).catch(() => ({} as Record<string, string>));
        // flags only: whether the stored choices are what they were (a key that was never stored may now hold its default)
        summary.historyPrefsRestored = { range: (now['history:range'] ?? '30d') === (histBefore['history:range'] ?? '30d'), view: (now['history:view'] ?? 'chart') === (histBefore['history:view'] ?? 'chart') };
      });
      // the plugin store after the run: schema version (before: the file header read before the page started), sync_state error codes as a histogram, the backup files of the profile (names and sizes)
      await scene('live-m2-store', async () => {
        const after = await js<number | null>(`eveCyno.db.query({ sql: 'PRAGMA user_version' }).then((r) => Number(r.rows?.[0]?.[0] ?? null), () => null)`).catch(() => null);
        const codes = await js<Record<string, number>>(`eveCyno.db.query({ sql: "SELECT COALESCE(error_code, '-') AS c, COUNT(*) FROM sync_state GROUP BY 1" }).then((r) => Object.fromEntries((r.rows || []).map((x) => [String(x[0]), Number(x[1])])), () => ({}))`).catch(() => ({}));
        const backups = filesUnder(profileDir).filter((f) => /backup|pre-?migrat|\.bak$/i.test(path.basename(f))).map((f) => ({ name: path.basename(f), bytes: (() => { try { return fs.statSync(f).size; } catch { return null; } })() }));
        summary.schema = { before: schemaBefore, after };
        summary.syncStateErrorCodes = codes;
        summary.backupFiles = backups;
        summary.preMigrationBackupExists = backups.length > 0;
      });
      fs.writeFileSync(path.join(SHOTS, 'live-m2-summary.json'), JSON.stringify(summary, null, 2));
      console.log('INFO wrote live-m2-summary.json');
    };
    if (live) {
      // Live: press the plugin's own "Start first sync" when it is offered (a local store sync, read-only ESI routes), wait for <shots>/.go (written by the driver
      // once the plugin DB's sync_state is settled), then shoot the plain tabs. Nothing else is clicked: no menus, dialogs, backup, delete or clipboard; the history walk below says exactly what it writes.
      await scene('live-start', async () => { if (await hasText('Start first sync')) { await mustClick('button', 'Start first sync'); await sleep(1500); await shot('01-live-after-start'); } });
      await scene('live-wait', async () => {
        await waitFor('driver .go file', Math.max(60, timeoutS - 400) * 1000, async () => fs.existsSync(path.join(SHOTS, '.go')));
        await shot('02-live-after-sync');
      });
      for (const [t, n] of [['Items', '10-items'], ['Tree', '20-tree'], ['Worth', '30-worth'], ['Orders', '40-orders'], ['Jobs', '50-jobs'], ['Wallet', '60-wallet'], ['Contracts', '70-contracts']] as const) {
        if (!softStop) await scene(n, async () => { await tab(t); await sleep(1500); await shot(n); });
      }
      await runLiveM2();
    } else if (scenario === 'first-error') {
      await scene('first-sync-error', async () => {
        await control({ delay: null, fail: { match: '/assets$', status: 500 } });
        await clickStart();
        await waitFor('assets error line', 120_000, () => hasText('Assets: error'));
        await sleep(1500);
        await shot(S('02-first-sync-assets-error'));
        await dump('first-sync-error', '.as, body');
        await waitFor('Try again button', 20_000, () => has('button.as-btn, button'));
        await control({ fail: null });
        await mustClick('button', '^Try again$');
        await sleep(800);
        await shot(S('03-first-sync-try-again-clicked'));
        await waitFor('assets done', 150_000, () => hasText('Assets: done'));
        await shot(S('04-first-sync-recovered'));
      });
      await scene('first-error-open', async () => {
        await waitFor('Open Assets', 120_000, () => js<boolean>(`[...document.querySelectorAll('button')].some(b => /Open Assets/.test(b.textContent) && !b.disabled && b.getAttribute('aria-disabled') !== 'true')`));
        await sleep(20_000);
        await shot(S('05-first-sync-after-recovery'));
      });
    } else if (scenario === 'reauth') {
      await scene('first-sync-reauth', async () => {
        await control({ delay: null });
        await ssoControl({ revoke: [TWO] });          // Ąśka's sign-in is revoked: her next token refresh answers invalid_grant
        await sleep(14_000);                           // her access token (10 s) has run out
        await clickStart();
        await sleep(30_000);
        await shot(S('02-first-sync-one-needs-reauth'));
        await sleep(40_000);
        await shot(S('03-first-sync-one-needs-reauth-later'));
        await dump('first-sync-reauth', '.as, body');
      });
      await scene('reauth-open', async () => {
        await mustClick('button', 'Open Assets', 120_000);
        await sleep(8000);
        await shot(S('10-items-with-reauth-banner'));
        await mustClick('button', '^Details$').catch(() => undefined);
        await sleep(1000);
        await shot(S('11-sync-details-reauth'));
      });
    } else {
      await scene('first-sync-progress', async () => {
        await clickStart();
        await sleep(1500);
        await shot('02-first-sync-in-progress');
        await sleep(2500);
        await shot('03-first-sync-in-progress-later');
      });
      await scene('first-sync-done', async () => {
        await waitFor('Open Assets enabled', 150_000, () => js<boolean>(`[...document.querySelectorAll('button')].some(b => /Open Assets/.test(b.textContent) && !b.disabled && b.getAttribute('aria-disabled') !== 'true')`));
        await shot('04-first-sync-one-done');
        await waitFor('both characters done', 150_000, () => js<boolean>(`(document.body.innerText.match(/Assets: done/g) || []).length >= 2`));
        await sleep(1000);
        await shot('05-first-sync-all-done');
      });
      await scene('first-sync-settle', async () => {
        if (scenario === 'errors') return;
        // The screen is left by the user pressing Open Assets; how long until every line says done is a finding when it never does.
        const t0 = Date.now();
        try { await waitFor('business 6 of 6 for both', 120_000, () => js<boolean>(`(document.body.innerText.match(/contracts: 6 of 6/g) || []).length >= 2`)); console.log(`INFO business lines complete after ${Math.round((Date.now() - t0) / 1000)} s`); }
        catch { finding('first-sync screen: "Wallet, orders, jobs, contracts: 6 of 6" never shown for both characters within 120 s'); }
        await shot('06-first-sync-after-settle-wait');
        fs.writeFileSync(path.join(SHOTS, 'esi-stats-after-first-sync.json'), J(await esiStats(), null, 1));
      });
      await scene('open-items', async () => {
        await mustClick('button', 'Open Assets');
        await sleep(2500);
        await shot('10a-items-right-after-open');
        for (let i = 0; i < 8; i++) {
          if (!(await hasText('Could not read your items'))) break;
          finding(`Items list: "Could not read your items (rate_limited)" after Open Assets (try ${i + 1})`);
          await sleep(3000);
          if (!(await click('button', '^Try again$'))) break;
          await sleep(2500);
        }
        await waitFor('items grid', 30_000, () => has('[role="grid"] [role="row"]'));
        await sleep(1500);
        await shot('10-items-flat-list');
      });
      for (const [t, n] of [['Tree', '20-tree'], ['Worth', '30-worth'], ['Orders', '40-orders'], ['Jobs', '50-jobs'], ['Wallet', '60-wallet'], ['Contracts', '70-contracts']] as const) {
        await scene(n, async () => { await tab(t); await sleep(1500); await shot(n); });
      }
      if (scenario === 'errors') {
      const attention = 'need attention|needs attention|need re-authoris|needs re-authoris|not answering|[Ee]rror|failed|[Tt]rying again|paused';
      const statusText = (): Promise<string> => js<string>(`(document.querySelector('.as-status') || {}).innerText || ''`);
      await scene('error-after-sync', async () => {
        await tab('Items');
        await control({ fail: { match: '/wallet$', status: 503 } }); // the wallet is read every 2 minutes: the next read fails
        const t0 = Date.now();
        await waitFor('an error line in the status area', 230_000, async () => new RegExp(attention).test(await statusText()));
        console.log(`INFO error visible after ${Math.round((Date.now() - t0) / 1000)} s: ${J((await statusText()).slice(0, 200))}`);
        await sleep(1500); await shot('81-after-wallet-failure');
        await dump('status-after-failure', '.as-status');
        if (await click('button', '^Details$')) { await sleep(1000); await shot('82-sync-window-wallet-failure'); await dump('sync-window', '[role="dialog"]'); await esc(); }
        else finding('after a failing wallet sync no Details link opens the sync window');
        await control({ fail: null });
      });
      await scene('reauth-after-sync', async () => {
        await ssoControl({ revoke: [TWO] });
        const t0 = Date.now();
        await waitFor('reauth attention', 260_000, async () => /re-authoris|need attention/.test(await statusText() + await js<string>(`document.body.innerText`)));
        console.log(`INFO reauth visible after ${Math.round((Date.now() - t0) / 1000)} s`);
        await sleep(1500); await shot('83-reauth-banner-items');
        if (await click('button', '^Details$')) { await sleep(1000); await shot('84-sync-window-reauth'); await dump('sync-window-reauth', '[role="dialog"]'); await esc(); }
        await tab('Worth'); await sleep(1500); await shot('85-worth-with-reauth');
        await tab('Wallet'); await sleep(1200); await shot('86-wallet-with-reauth');
        await ssoControl({ revoke: [] });
      });
      } else if (scenario === 'm3' || scenario === 'm3-declined') {
      // ---- Corporation data walk (EVECYNO_AS_SCENARIO=m3 or m3-declined): the two SYNTHETIC corporations of tools/fake-assets-esi (Testcorp Alpha read by Pilot One, Testcorp Beta whose only
      // character, Pilot Two, has corporation data off), shot as a user sees them: the corporation data page in every state, the Worth switch, the tree's offices and divisions, the wallet divisions, corporation
      // orders and jobs, and the sync details. m3-declined: the grant of the six scopes is switched off at the install; that page offers `Allow corporation data` and one click makes it read.
      // Every shot name starts with m3-. The text dump of each shot is the evidence that no real name or id is on screen: the fake world holds only invented ones.
      const menuText = (): Promise<string> => js<string>(`(document.querySelector('.as-menu') || {}).innerText || ''`);
      const openScope = async (): Promise<void> => { await mustClick('.as-scope', '.'); await waitFor('scope menu', 5_000, () => has('.as-menu')); await sleep(400); };
      /** Opens the scope menu, tests its text against RE, and closes it again. */
      const menuHas = async (re: string): Promise<boolean> => { await openScope(); const t = await menuText(); await esc(); return new RegExp(re).test(t); };
      /** Waits for the scope menu to match RE; presses Sync now every 70 s (the engine marks only jobs tried more than 60 s ago) when `again` is set. */
      let lastSync = 0;
      const waitMenu = (what: string, re: string, ms: number, again = false): Promise<void> => waitFor(what, ms, async () => {
        const ok = await menuHas(re);
        if (!ok) { if (again && Date.now() - lastSync > 70_000) { lastSync = Date.now(); await click('button', '^Sync now$'); } await sleep(3000); }
        return ok;
      });
      const scopeLabel = (): Promise<string> => js<string>(`(document.querySelector('.as-scope') || {}).innerText || ''`);
      const pickScope = async (re: string): Promise<void> => {
        for (let k = 0; k < 3; k++) {
          await openScope(); await mustClick('[role="menuitemradio"]', re); await sleep(1500);
          if (new RegExp(re).test(await scopeLabel())) return;
        }
        throw new Error(`the scope button never read /${re}/: ${J(await scopeLabel())}`);
      };
      const allScope = async (): Promise<void> => { await openScope(); await mustClick('[role="menuitemradio"]', '^All characters'); await sleep(1500); };
      /** The scope menu open, shot, closed. */
      const menuShot = async (name: string): Promise<void> => { await openScope(); await shot(name); await esc(); };
      /** Sync now asks every job again (the engine's own timers are hours long): a changed fake world shows at once. A press while it runs is fine. */
      const syncNow = async (): Promise<void> => { await click('button', '^Sync now$'); await sleep(1500); };
      /** Waits until the status area no longer says Syncing (a Sync now keeps jobs running for a while). */
      const settled = (): Promise<void> => waitFor('status settled', 90_000, async () => !/Syncing/.test(await js<string>(`(document.querySelector('.as-status') || {}).innerText || ''`))).catch(() => undefined);
      const radio = async (re: string): Promise<void> => { await mustClick('[role="radio"], [role="tab"], button', re); await sleep(1500); };

      if (scenario === 'm3-declined') {
        await scene('m3d-declined', async () => {
          await tab('Items'); await sleep(1000);
          // char_public runs while the grant is declined, so the corporations are known (and listed, off) and the menu offers the action
          await waitMenu('S22 with the declined action', 'Allow corporation data', 150_000);
          await menuShot('m3d-01-s22-declined');
          await openScope(); await esc();
        });
        await scene('m3d-allow', async () => {
          await openScope();
          await realClick('[role="menuitem"]', '^Allow corporation data$'); // a real mouse click: permissions.request needs the user's gesture
          await waitFor('the action is gone and Alpha is read', 240_000, async () => { const ok = await menuHas('Corp: Testcorp Alpha\\s*·\\s*read by Pilot One'); if (!ok) await sleep(3000); return ok; });
          await menuShot('m3d-02-s22-after-allow');
          const t = await text();
          fs.writeFileSync(path.join(SHOTS, 'm3d-02-after-allow-page.txt'), t);
        });
      } else {
        await scene('m3-wait-corp', async () => {
          await tab('Items'); await sleep(1000);
          await waitMenu('S22 with Alpha read by Pilot One', 'Corp: Testcorp Alpha\\s*·\\s*read by Pilot One', 240_000);
          // the corporation assets, wallets and orders arrive after the reader is chosen
          await sleep(20_000);
        });
        await scene('m3-s22', async () => {
          await menuShot('m3-01-s22-enabled-and-off');
          await openScope();
          // Read with: the submenu of the entry the reader chooses for; Alpha has one enabled character, so the chevron may be absent: the shot shows what is on screen
          await js(`(() => { const e = [...document.querySelectorAll('[role="menuitemradio"]')].find(x => /Testcorp Alpha/.test(x.textContent)); if (e) { e.focus(); e.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); } })()`);
          await sleep(500); await shot('m3-02-s22-read-with'); await esc(); await esc();
        });
        await scene('m3-corp-scope-items', async () => {
          await pickScope('Testcorp Alpha');
          await tab('Items'); await sleep(2500);
          await shot('m3-03-items-corp-scope');
          await allScope();
          await tab('Items'); await sleep(1500);
          await shot('m3-04-items-all-characters-and-corporations');
        });
        await scene('m3-worth', async () => {
          await tab('Worth'); await sleep(4000);
          await shot('m3-10-worth-both');
          await radio('^Personal$'); await shot('m3-11-worth-personal');
          await radio('^Corporation$'); await shot('m3-12-worth-corporation');
          await radio('^Both$'); await sleep(800);
          if (await click('[role="tab"], button', '^By owner$')) { await sleep(1500); await shot('m3-13-worth-by-owner'); }
          else finding('Worth: no "By owner" control found');
          await click('[role="tab"], button', '^By place$'); await sleep(1000);
        });
        await scene('m3-tree', async () => {
          // the corporation's own scope puts its offices first: Office of <corporation>, then its division folders and what they hold
          await tab('Tree'); await sleep(1000);
          await pickScope('Testcorp Alpha'); await sleep(1500);
          await shot('m3-20-tree-corporation-collapsed');
          await mustClick('button', '^Expand all$'); await sleep(2500); await shot('m3-21-tree-by-place-offices-divisions');
          await mustClick('button', '^Owner$'); await sleep(1000); await mustClick('button', '^Expand all$'); await sleep(2000); await shot('m3-22-tree-by-owner');
          await mustClick('button', '^Place$'); await sleep(800);
          await allScope();
          await tab('Tree'); await sleep(1500); await mustClick('button', '^Owner$'); await sleep(1000); await mustClick('button', '^Expand all$'); await sleep(2000); await shot('m3-23-tree-by-owner-all'); await mustClick('button', '^Place$'); await sleep(500);
        });
        await scene('m3-business', async () => {
          await tab('Orders'); await sleep(1500); await shot('m3-30-orders-with-corporation');
          await tab('Jobs'); await sleep(1500); await shot('m3-31-jobs-with-corporation');
          await tab('Wallet'); await sleep(1800); await shot('m3-40-wallet-divisions');
          await pickScope('Testcorp Alpha'); await tab('Wallet'); await sleep(1500); await shot('m3-41-wallet-corporation-scope');
          await radio('^Journal$').catch(() => undefined); await shot('m3-42-wallet-journal-corporation-scope');
          await allScope();
        });
        await scene('m3-sync-details', async () => {
          // The Details link shows while some line needs attention: the wallet read fails once (503), the corporation rows beside it are healthy
          await control({ fail: { match: '/wallet$', status: 503 } });
          await tab('Items'); await syncNow();
          await waitFor('the Details link', 150_000, async () => { const ok = await has('.as-status .as-link'); if (!ok) await sleep(2000); return ok; });
          await settled();
          await click('.as-status .as-link', '^Details$'); await sleep(1500);
          await shot('m3-50-sync-details-corporation-rows'); await dump('m3-sync-details', '[role="dialog"]'); await esc();
          await control({ fail: null });
        });
        await scene('m3-no-role', async () => {
          // Pilot One loses its roles: its `roles` read (Expires 6 s) answers an empty list; Alpha needs a Director and every corporation kind says No role
          await control({ accounts: { [ONE]: { roles: [] } } });
          await syncNow();
          await waitMenu('S22 needs a Director', 'Testcorp Alpha\\s*·\\s*needs a character with the Director role', 240_000, true);
          await menuShot('m3-60-s22-no-role');
          await tab('Items'); await sleep(500);
          await control({ fail: { match: '/wallet$', status: 503 } }); await syncNow();
          await waitFor('the Details link', 240_000, async () => {
            const ok = await has('.as-status .as-link');
            if (!ok) { if (Date.now() - lastSync > 70_000) { lastSync = Date.now(); await click('button', '^Sync now$'); } await sleep(2000); }
            return ok;
          });
          await settled();
          await click('.as-status .as-link', '^Details$'); await sleep(1500);
          await shot('m3-61-sync-details-no-role'); await dump('m3-sync-details-no-role', '[role="dialog"]'); await esc();
        });
        await scene('m3-no-corporation', async () => {
          // Both pilots now belong to NPC corporations: no player corporation is left, and the Corporations section is not drawn
          await control({ fail: null, accounts: { [ONE]: { corporationId: 1000127, roles: [] }, [TWO]: { corporationId: 1000127, roles: [] } } });
          await syncNow();
          await waitFor('no Corporations section', 240_000, async () => {
            const ok = !(await menuHas('Corporations|Testcorp'));
            if (!ok) { if (Date.now() - lastSync > 70_000) { lastSync = Date.now(); await click('button', '^Sync now$'); } await sleep(3000); }
            return ok;
          });
          await menuShot('m3-70-s22-no-corporation');
          await tab('Worth'); await sleep(2500); await shot('m3-71-worth-no-corporation');
          await tab('Items'); await sleep(2500); await shot('m3-72-items-after-corporation-left');
        });
      }
      } else if (scenario === 'm2' || scenario === 'm2-states') {
      // ---- History walk (EVECYNO_AS_SCENARIO=m2): history, closed orders, contracts with items, ship view, stockpiles, business filters, prune, real-host copy
      const dlgSelect = (nth: number, value: string): Promise<unknown> => js(`(() => { const e = document.querySelectorAll('[role="dialog"] select')[${nth}]; e.value = ${J(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      const dlgInput = async (value: string): Promise<void> => { await js(`(() => { const e = document.querySelector('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])'); e.focus(); e.value = ${J(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(300); };
      /** A real click on the first element of SEL whose text matches RE, scrolled into view first (rows of a virtual list). CLICKS 2: a double click. */
      const rowClick = async (sel: string, re: string, clicks = 1): Promise<void> => {
        const at = await js<{ x: number; y: number } | null>(`(() => { const r = new RegExp(${J(re)}); const e = [...document.querySelectorAll(${J(sel)})].find(x => r.test(x.textContent || '') && x.getClientRects().length > 0 && x.querySelector('[role="columnheader"]') === null); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + Math.min(60, b.width / 2)), y: Math.round(b.top + b.height / 2) }; })()`);
        if (!at) throw new Error(`rowClick: no ${sel} /${re}/`);
        await sleep(200);
        const wc = host.viewOf(ID)!.webContents;
        wc.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y }); await sleep(60);
        for (let c = 1; c <= clicks; c++) { wc.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: c }); wc.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: c }); }
        await sleep(500);
      };
      /** The scope menu: the Nth character (0 based) or All characters (null). */
      const setScope = async (nth: number | null): Promise<string> => {
        await mustClick('.as-scope', '.'); await sleep(400);
        const label = await js<string>(`(() => { const all = [...document.querySelectorAll('[role="menuitemradio"]')]; const pick = ${nth === null ? 'all.find(r => /^All characters/.test(r.textContent.trim()))' : `all.filter(r => !/^All characters|^Group:/.test(r.textContent.trim()))[${nth}]`}; if (!pick) return ''; pick.click(); return pick.textContent.trim(); })()`);
        if (label === '') throw new Error(`scope item ${nth} not found`);
        await sleep(1500); return label;
      };
      const addFilter = async (col: string, op: string, value: string): Promise<void> => {
        await mustClick('button', '^\\+ Filter$'); await sleep(500);
        await dlgSelect(0, col); await sleep(200); await dlgSelect(1, op); await sleep(200); await dlgInput(value);
      };
      const applyFilter = async (): Promise<void> => { await mustClick('[role="dialog"] button', '^Apply$'); await sleep(1200); };
      const clearFilters = async (): Promise<void> => { await click('button', '^Clear$'); await sleep(800); };

      if (scenario === 'm2-states') {
        // Every contract items read is held 45 s (the plugin's own call limit is shorter): the first opened contract ends in the error state (a timeout), the next one is still
        // being read while the panel shows "Loading items…".
        await scene('m2-contract-error', async () => {
          await tab('Contracts'); await sleep(1500);
          await rowClick('[role="row"]', 'M2 exchange outstanding'); await key('Enter');
          await waitFor('items could not be read', 90_000, () => hasText('could not be read')); await sleep(500);
          await shot('m2-09-contract-error'); await esc();
        });
        await scene('m2-contract-loading', async () => {
          await rowClick('[role="row"]', 'M2 courier outstanding'); await key('Enter'); await sleep(1200);
          if (!(await hasText('Loading items'))) throw new Error('the panel does not show Loading items');
          await shot('m2-08-contract-loading'); await esc();
        });
      } else {
      await scene('m2-history-short', async () => { await tab('History'); await sleep(1500); await shot('m2-01-history-too-short'); });
      await scene('m2-usage', async () => {
        const u = await js<{ bytes: number; quotaBytes: number }>(`eveCyno.db.usage()`);
        console.log(`INFO db usage before seeding ${u.bytes} of ${u.quotaBytes} bytes`);
      });
      await scene('m2-seed', async () => {
        // A year of points for both pilots, written through the plugin's own eveCyno.db.write: hourly for 90 days, daily before; pilot Two has a 5 h gap (hours 40 to 44 back).
        const sql = historySeedSql();
        const r = await js<{ changes: number[] }>(`eveCyno.db.write({ statements: [{ sql: ${J(sql)} }] }, 'm2.seed')`);
        console.log(`INFO seeded value points: ${J(r.changes)}`);
        await tab('Items'); await sleep(500);
      });
      await scene('m2-history', async () => {
        await tab('History'); await sleep(2500);
        await mustClick('[role="radio"]', '^90 days$'); await sleep(1500); await shot('m2-02-history-90d-hourly'); await noOverflow('m2-02-history-90d-hourly');
        await mustClick('[role="radio"]', '^30 days$'); await sleep(1500); await shot('m2-02b-history-30d'); await noOverflow('m2-02b-history-30d');
        const who = await setScope(1); console.log(`INFO history scope narrowed to ${who}`);
        await mustClick('[role="radio"]', '^7 days$'); await sleep(1500); await shot('m2-02c-history-7d-one-pilot-gap'); await noOverflow('m2-02c-history-7d-one-pilot-gap');
        await mustClick('[role="radio"]', '^1 year$'); await sleep(1800); await shot('m2-03-history-1y-one-pilot'); await noOverflow('m2-03-history-1y-one-pilot');
        await setScope(null);
        await mustClick('[role="radio"]', '^1 year$'); await sleep(1800);
        await js(`document.querySelector('.as-chart').focus()`); await key('End'); await key('ArrowLeft'); await key('ArrowLeft'); await key('ArrowLeft'); await sleep(500);
        await shot('m2-03b-history-1y-focus-daily-point'); await noOverflow('m2-03b-history-1y-focus-daily-point');
        await key('Home'); await key('ArrowRight'); await sleep(500); await shot('m2-03d-history-1y-focus-left-edge'); await noOverflow('m2-03d-history-1y-focus-left-edge');
        await mustClick('[role="radio"]', '^All$'); await sleep(1800); await shot('m2-03c-history-all'); await noOverflow('m2-03c-history-all');
        await mustClick('button', '^Show as table$'); await sleep(1500); await shot('m2-04-history-table'); await noOverflow('m2-04-history-table');
        await mustClick('button', '^Show as chart$'); await sleep(800);
      });
      await scene('m2-orders', async () => {
        await tab('Orders'); await mustClick('[role="radio"]', '^Closed$'); await sleep(1500); await shot('m2-05-orders-closed');
        await addFilter('issued', 'lastDays', '7'); await shot('m2-06a-orders-filter-dialog'); await applyFilter(); await shot('m2-06-filter-orders-issued-7d');
        const who = await setScope(0); console.log(`INFO orders scope narrowed to ${who}`); await shot('m2-06b-orders-closed-filter-scope-one-pilot');
        await clearFilters(); await setScope(null);
        await mustClick('[role="radio"]', '^All open$').catch(() => undefined);
      });
      await scene('m2-contracts', async () => {
        await tab('Contracts'); await sleep(1000);
        await mustClick('[role="tab"]', '^Characters$'); await sleep(800); await shot('m2-07a-contracts-characters');
        await rowClick('[role="row"]', 'M2 exchange outstanding'); await key('Enter'); await waitFor('contract items panel', 30_000, () => hasText('You give|You ask for|YOU GIVE|YOU ASK FOR')); await sleep(800);
        await shot('m2-07-contract-items-characters'); await esc();
        await rowClick('[role="row"]', 'M2 items 404'); await key('Enter'); await sleep(2500); await shot('m2-10-contract-gone'); await esc();
        await mustClick('[role="tab"]', '^Corporation$'); await sleep(1000); await shot('m2-07b-contracts-corporation');
        await rowClick('[role="row"]', 'M2 for corporation'); await key('Enter'); await waitFor('corp contract panel', 30_000, () => has('aside.as-detail')); await sleep(2500);
        await shot('m2-07c-contract-items-corporation'); await esc();
        await mustClick('[role="tab"]', '^Characters$'); await sleep(500);
      });
      await scene('m2-ship', async () => {
        await tab('Items'); await type('.as-search input', 'fitted modules'); await sleep(1800);
        await rowClick('[role="grid"] [role="row"]', 'fitted modules'); await key('Enter'); await sleep(1200);
        await shot('m2-11-ship-details'); await dump('m2-ship-details', 'aside.as-detail'); await esc();
        await type('.as-search input', '');
      });
      await scene('m2-stockpiles', async () => {
        await tab('Stockpiles'); await sleep(1200); await shot('m2-12-stockpiles-empty');
        await mustClick('button', '^\\+ New stockpile$'); await sleep(800);
        await type('[role="dialog"] input.bd-fw', 'Shields and missiles');
        await type('[role="dialog"] input[aria-label="Add a place, system or region"]', 'Jita 4'); await sleep(800); await shot('m2-13a-stockpile-editor-places-picker');
        await mustClick('[role="dialog"] [role="option"]', 'Caldari Navy Assembly Plant'); await sleep(500);
        await shot('m2-13-stockpile-editor'); await dump('m2-stockpile-editor', '[role="dialog"]');
        await realClick('[role="dialog"] button', '^Save$'); await sleep(1200);
        await shot('m2-12b-stockpile-saved-empty');
      });
      // The editor's four error frames on the real page (name missing, name taken, multiplier, percentage). Nothing is saved: Esc closes the editor.
      await scene('m2-stockpile-editor-errors', async () => {
        await tab('Stockpiles'); await sleep(800);
        await mustClick('button', '^\\+ New stockpile$'); await sleep(800);
        await realClick('[role="dialog"] button', '^Save$'); await sleep(500);
        await shot('m2-12c-stockpile-editor-error-name-missing');
        await type('[role="dialog"] input.bd-fw', 'Shields and missiles'); // the stockpile saved by the scene before
        await realClick('[role="dialog"] button', '^Save$'); await sleep(500);
        await shot('m2-12d-stockpile-editor-error-name-taken');
        await type('[role="dialog"] input.bd-fw', 'Armor');
        await type('[role="dialog"] input[inputmode="decimal"]', '0');
        await type('[role="dialog"] input[inputmode="numeric"]', '150');
        await realClick('[role="dialog"] button', '^Save$'); await sleep(500);
        await shot('m2-12e-stockpile-editor-error-multiplier-and-percentage');
        await type('[role="dialog"] input[inputmode="decimal"]', '1');
        await type('[role="dialog"] input[inputmode="numeric"]', '0');
        await realClick('[role="dialog"] button', '^Save$'); await sleep(500);
        await shot('m2-12f-stockpile-editor-error-percentage-zero');
        await esc();
      });
      const addViaDialog = async (target: string): Promise<void> => {
        await waitFor('add dialog', 8000, () => has('[role="dialog"]')); await sleep(400);
        if (await has('[role="dialog"] [role="radiogroup"] input[type="radio"]')) await mustClick('[role="dialog"] label.as-check', 'Shields and missiles');
        await type('[role="dialog"] input[inputmode="numeric"]', target); await shot(`m2-14-add-item-dialog-${target}`);
        await realClick('[role="dialog"] button', '^Add$'); await sleep(1200);
      };
      await scene('m2-add-via-menu', async () => {
        await tab('Items'); await type('.as-search input', 'Shield Extender'); await sleep(1800);
        await js(`(() => { const e = [...document.querySelectorAll('[role="grid"] [role="row"]')].find(x => /Large Shield Extender II/.test(x.textContent)); if (!e) throw new Error('no extender row'); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 80, clientY: b.top + 10 })); })()`);
        await sleep(600); await shot('m2-14a-items-row-menu');
        await mustClick('[role="menuitem"]', 'Add to stockpile'); await addViaDialog('50');
        await shot('m2-14b-after-add-status');
        await type('.as-search input', '');
      });
      await scene('m2-add-via-details', async () => {
        await type('.as-search input', 'Scourge'); await sleep(1800);
        await rowClick('[role="grid"] [role="row"]', 'Scourge'); await key('Enter'); await sleep(900); await shot('m2-14c-details-with-add-button');
        await mustClick('aside.as-detail button', 'Add to stockpile'); await addViaDialog('20000');
        await esc(); await type('.as-search input', '');
      });
      await scene('m2-stockpile-table', async () => {
        await tab('Stockpiles'); await sleep(1500); await shot('m2-15-stockpile-table');
        await rowClick('[role="row"]', 'Scourge|Shield'); await key('F2'); await sleep(500); await shot('m2-15b-stockpile-f2-target-edit'); await esc();
      });
      await scene('m2-shopping-list', async () => {
        await clipboard.writeText('SENTINEL-before-shopping-list');
        await realClick('button', '^Copy shopping list$'); await sleep(1200);
        await shot('m2-16-shopping-list-copied');
        const t = await text();
        const said = /Shopping list copied: ([\d,]+) lines?/.exec(t);
        const clip = await clipboard.readText();
        fs.writeFileSync(path.join(SHOTS, 'm2-16-shopping-list-clipboard.txt'), clip);
        const lines = clip === '' ? 0 : clip.split('\n').length;
        console.log(`INFO shopping list: page says ${said ? said[1] : 'nothing'}, clipboard has ${lines} line(s)`);
        // At 420 px the stockpile detail column overflowed and the button was clipped; the narrow split now stacks the list above the pane, so the page says it at every width.
        if (!said) throw new Error('the page did not say the shopping list was copied');
        if (clip.startsWith('SENTINEL')) throw new Error('the clipboard still holds the sentinel: the page copy was refused');
        if (lines !== Number(said[1].replace(/,/g, ''))) throw new Error(`clipboard has ${lines} lines, page said ${said[1]}`);
        console.log('CLIPBOARD_OK shopping list');
      });
      await scene('m2-business-filters', async () => {
        await tab('Wallet'); await sleep(1200);
        await addFilter('time', 'lastDays', '3'); await applyFilter(); await shot('m2-17-wallet-journal-filter-3d');
        await setScope(1); await shot('m2-17b-wallet-filter-scope-pilot-two'); await clearFilters(); await setScope(null);
        await mustClick('[role="tab"], button', '^Transactions$'); await sleep(1000);
        await addFilter('total', '≥', '1000000'); await applyFilter(); await shot('m2-17c-wallet-transactions-filter'); await clearFilters();
        await tab('Jobs'); await sleep(800); await mustClick('button', 'Show finished').catch(() => undefined); await sleep(600);
        await addFilter('status', 'is', 'Delivered'); await applyFilter(); await shot('m2-17d-jobs-filter'); await clearFilters();
      });
      await scene('m2-data-dialog', async () => {
        await tab('Items'); await mustClick('button', '^More$'); await sleep(300); await mustClick('[role="menuitem"]', 'Data and backup'); await sleep(900);
        await shot('m2-18-data-and-backup-dialog'); await esc();
      });
      await scene('m2-copy-items', async () => {
        // The real-host check of the clipboard risk: Ctrl+C awaits Worker windows of 80 rows before it asks for the clipboard. Select all, copy, read the host clipboard.
        await tab('Items'); await type('.as-search input', ''); await setScope(null); await sleep(1500);
        await rowClick('[role="grid"] [role="row"]', '.'); await key('a', { ctrl: true }); await sleep(800);
        const before = await text();
        const sel = /([\d,]+) selected/.exec(before);
        const total = /([\d,]+) items/.exec(before);
        console.log(`INFO items table: ${total ? total[1] : '?'} items, ${sel ? sel[1] : '?'} selected`);
        if (!sel) throw new Error('Ctrl+A selected nothing the count line shows');
        const want = Number(sel[1].replace(/,/g, ''));
        await clipboard.writeText('SENTINEL-before-ctrl-c');
        const t0 = Date.now();
        await key('c', { ctrl: true });
        await waitFor('the clipboard to change', 60_000, async () => (await clipboard.readText()) !== 'SENTINEL-before-ctrl-c');
        const ms = Date.now() - t0;
        const clip = await clipboard.readText();
        const lines = clip.split('\n').length;
        await sleep(500); await shot('m2-19-items-select-all-copied');
        if (!(await hasText(`Copied ${want.toLocaleString('en-US')} rows?\\.`))) throw new Error('the visible `Copied n rows.` line is missing after the Ctrl+C of the large selection');
        if (!(await js<boolean>(`document.querySelector('.as-status [data-x="overlay"]') !== null`))) throw new Error('the copy line is not in the status overlay');
        console.log(`COPY_CHECK selected=${want} clipboardLines=${lines} chars=${clip.length} after ${ms} ms; first line: ${J(clip.split('\n')[0]!.slice(0, 120))}`);
        if (lines !== want) throw new Error(`Ctrl+C: clipboard has ${lines} rows, ${want} were selected`);
        console.log(`CLIPBOARD_OK ctrl-c ${want} rows`);
      });
      await scene('m2-prune', async () => {
        const u = await js<{ bytes: number; quotaBytes: number }>(`eveCyno.db.usage()`);
        console.log(`INFO db usage at the end ${u.bytes} of ${u.quotaBytes} bytes (${Math.round(u.bytes / u.quotaBytes * 1000) / 10} %); suggested EVECYNO_AS_QUOTA_MB=${Math.ceil(u.bytes * 1.15 / 1048576)}`);
        if (quotaMb <= 0) { console.log('INFO prune banner skipped: set EVECYNO_AS_QUOTA_MB (small quota in the manifest copy) to reach 80 %'); return; }
        // The store is small: pad `meta` with one text row until the file is at 85 % of the quota, so the question appears (the padding is the test's, in its own throwaway store).
        const need = Math.floor(u.quotaBytes * 0.85) - u.bytes;
        if (need > 0) await js(`eveCyno.db.write({ statements: [{ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('m2.pad', ?)", params: [${J('x'.repeat(Math.ceil(need)))}] }] }, 'm2.pad')`);
        const u2 = await js<{ bytes: number; quotaBytes: number }>(`eveCyno.db.usage()`);
        console.log(`INFO db usage after padding ${u2.bytes} of ${u2.quotaBytes} bytes (${Math.round(u2.bytes / u2.quotaBytes * 1000) / 10} %)`);
        host.viewOf(ID)!.webContents.reload(); await sleep(2500);
        await waitFor('page ready', 30_000, () => host.isReady(ID));
        await waitFor('prune banner', 40_000, () => hasText('Delete history older than')); await sleep(800);
        await shot('m2-20-prune-banner');
        await mustClick('[role="radio"]', '^6 months$'); await sleep(300); await shot('m2-20b-prune-banner-6-months');
        await mustClick('button', '^Delete$'); await sleep(2500); await shot('m2-20c-prune-after-delete');
        await tab('Wallet'); await sleep(1000); await shot('m2-20d-wallet-after-prune');
      });
      if (process.env.EVECYNO_AS_LIVE_M2_CHECK === '1') await runLiveM2();
      // The stockpile frames for removed characters. Pilot two is removed through the vault, the page starts again, and the removal guard hides her; one stockpile
      // lists her with the other pilot (`Characters: 1 (1 removed)`), one lists her alone (the one-time line `has no characters left`). Last scene: she is gone for good.
      await scene('m2-removed-characters', async () => {
        await tab('Stockpiles'); await sleep(800);
        const mk = async (name: string, boxes: number[]): Promise<void> => {
          await mustClick('button', '^\\+ New stockpile$'); await sleep(800);
          await type('[role="dialog"] input.bd-fw', name);
          await mustClick('[role="dialog"] button', '^Select none$');
          for (const i of boxes) await js(`(() => { const e = document.querySelectorAll('[role="dialog"] [aria-label="Characters"] .as-checks input[type="checkbox"]')[${i}]; if (!e) throw new Error('no character box ${i}'); e.click(); })()`);
          await shot(`m2-21-editor-${name.replace(/\W+/g, '-').toLowerCase()}`);
          await realClick('[role="dialog"] button', '^Save$'); await sleep(1200);
        };
        await mk('Both pilots', [0, 1]);
        await mk('Second pilot only', [1]);
        await shot('m2-21a-stockpiles-before-removal');
        await cynod.call('vault.remove', { characterId: TWO });
        host.viewOf(ID)!.webContents.reload(); await sleep(2500);
        await waitFor('page ready', 30_000, () => host.isReady(ID));
        await waitFor('stockpiles tab', 30_000, () => has('[role="tab"]')); await sleep(1500);
        await tab('Stockpiles'); await sleep(1500);
        await shot('m2-21b-stockpiles-after-removal-line');
        await mustClick('.as-pli', 'Both pilots'); await sleep(800); await shot('m2-21c-stockpile-both-pilots-one-removed');
      });
      }
      } else if (scenario === 'ot3') {
      // ---- Search and load walk (EVECYNO_AS_SCENARIO=ot3; EVECYNO_AS_WIDTH, EVECYNO_AS_SCHEME=light): the Worth line and the Items without a price dialog, tree search with
      // toggles, the Load menu, the pattern hint and the chip title. Fake world only (the pilots are the fake SSO's).
      const hold = async (what: string, ok: () => Promise<boolean>): Promise<void> => { if (!(await ok())) throw new Error(`ot3: ${what}`); };
      const sw = (n: string): string => `${process.env.EVECYNO_AS_SCHEME === 'light' ? 'light' : 'dark'}-${WIDTH}-${n}`;
      const q = async <T>(code: string): Promise<T> => js<T>(code);
      await scene('ot3-worth', async () => {
        await tab('Worth'); await sleep(2500);
        await shot(sw('a1-worth-line'));
        const cov = await q<string>(`(document.querySelector('.as-cov') || {}).textContent || ''`);
        console.log(`INFO coverage line: ${cov}`);
        await hold('the coverage line says Pricing done', async () => /^Pricing done: /.test(cov));
        await hold('the unpriced button exists', () => has('.as-cov button.as-link'));
        await mustClick('.as-cov button.as-link', 'without a price'); await sleep(700);
        await hold('the dialog is open', () => has('.as-scrim .as-dlg[aria-label="Items without a price"]'));
        await shot(sw('a1-unpriced-dialog'));
        await dump(sw('a1-unpriced-dialog'), '.as-scrim');
        await esc(); await sleep(400);
        await hold('the dialog closed', async () => !(await has('.as-scrim')));
        await hold('the focus is back on the button', () => js<boolean>(`document.activeElement && document.activeElement.classList.contains('as-link') && document.activeElement.closest('.as-cov') !== null`));
        await shot(sw('a1-worth-after-close'));
      });
      await scene('ot3-tree-search', async () => {
        await tab('Tree'); await sleep(1500);
        await mustClick('button', '^Collapse all$'); await sleep(800);
        // narrow: the search is an icon until pressed; a real user opens the box first (owner-eye finding: the box stays open while it has text)
        if (await has('.as-search-open') && !(await js<boolean>(`getComputedStyle(document.querySelector('.as-search')).display !== 'none'`))) { await realClick('.as-search-open', '.*'); await sleep(400); }
        await type('input[type="search"]', 'Tritanium'); await sleep(1500);
        await shot(sw('a2-tree-search'));
        await hold('the Tree tab shows the match count', () => js<boolean>(`/^\\d+ of [\\d,]+ items$/.test((document.querySelector('.as-viewbar.as-fixed .as-count') || {}).textContent || '')`));
        const open1 = await q<number>(`document.querySelectorAll('.as-tree .as-row .as-chev[aria-expanded="true"], .as-tree [aria-expanded="true"]').length`);
        console.log(`INFO open folders while searching: ${open1}`);
        await mustClick('button', '^Collapse all$'); await sleep(900);
        await shot(sw('a2-tree-search-collapsed'));
        await mustClick('button', '^Expand all$'); await sleep(1200);
        await shot(sw('a2-tree-search-expanded'));
        await mustClick('button', '^Collapse all$'); await sleep(700);
        await q(`(() => { const c = document.querySelector('.as-tree .as-row .as-chev'); if (c) c.click(); })()`); await sleep(900);
        await shot(sw('a2-tree-search-one-opened'));
        await type('input[type="search"]', ''); await sleep(1200);
        await shot(sw('a2-tree-search-cleared'));
      });
      await scene('ot3-load-menu', async () => {
        await tab('Items'); await sleep(1500);
        await mustClick('button', '^Load$'); await sleep(600);
        await hold('the Load menu is open', () => has('.as-menu'));
        await shot(sw('a4-load-menu-open'));
        await q(`document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))`);
        await realClick('.as-title, .as-lab, [role="grid"] .as-head', '.*'); await sleep(500);
        await hold('the Load menu closed on an outside press', async () => !(await has('.as-menu')));
        await shot(sw('a4-load-menu-closed-outside'));
        await mustClick('button', '^Load$'); await sleep(500);
        await key('Escape'); await sleep(400);
        await hold('the Load menu closed on Esc', async () => !(await has('.as-menu')));
      });
      await scene('ot3-pattern', async () => {
        await tab('Items'); await sleep(800);
        await mustClick('button', '^\\+ Filter$'); await sleep(700);
        await q(`(() => { const sel = [...document.querySelectorAll('.as-dlg select')]; const pick = (s, t) => { const o = [...s.options].find((x) => x.textContent.trim() === t); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); }; pick(sel[0], 'Item'); pick(sel[1], 'matches pattern'); })()`);
        await sleep(500);
        await type('.as-dlg input[type="text"]', '(?=.*large).*shield'); await sleep(300);
        await hold('the pattern hint is shown', () => hasText('A pattern is tested on one column at a time'));
        await shot(sw('pt1-pattern-dialog'));
        await mustClick('.as-dlg button', '^Apply$'); await sleep(1200);
        const title = await q<string>(`(document.querySelector('.as-filters .as-chip') || { getAttribute: () => '' }).getAttribute('title') || ''`);
        console.log(`INFO chip title: ${title}`);
        await hold('the chip title carries the hint', async () => title.startsWith('A pattern is tested on one column at a time'));
        await shot(sw('pt2-pattern-chip'));
        await mustClick('button', '^Clear$'); await sleep(600);
      });
      } else if (scenario === 'narrow' || scenario === 'tall') {
      // ---- Narrow walk (EVECYNO_AS_SCENARIO=narrow with EVECYNO_AS_WIDTH=420 or 360; fake world, throwaway profile): every tab and the dialogs once, with an overflow report.
      // Every shot is also an assertion (a scene that tolerates a visible defect is not a fix). `fits` fails the scene when, at this width, an interactive element
      // (button, input, select, tab, radio, menu item, link) of the plugin or of an open dialog: is wider than its own box (its text is clipped: scrollWidth > clientWidth), or sticks out of the plugin root or of
      // any ancestor that clips or scrolls sideways (getBoundingClientRect against the ancestor); or a toolbar / dialog footer / dialog body scrolls sideways; or the plugin root itself scrolls sideways. Tree totals
      // (`.as-tmeta`) must not be clipped either, and a tree row with action buttons must show its whole name and its buttons whole (r3b): the value after the last dot is the figure the row exists for. The OVERFLOW line names the first offenders; the shot is the evidence.
      const W = `${WIDTH}`;
      const bad: string[] = [];
      // `fits` has no silent skips: an element with no box at all (display:none) is not drawn and is not checked; a drawn control of zero size is a problem.
      // A cut tree name is accepted in one case only, named here: the name stands alone on its full-width line (a station row) and its `title` holds the whole label (a two-line clamp would be the other choice). A cut name that shares a line with the row's buttons or totals fails whatever its title says.
      const fits = async (name: string, expect: { treeFolderButtons?: boolean; contractHeads?: string[]; contractFields?: number; staleNote?: boolean; treeRowsRemain?: boolean } = {}): Promise<void> => {
        const o = await js<{ n: number; sample: string[] }>(`((expect) => {
          const root = document.querySelector('.as'); const out = [];
          // the control and sideways checks are the shared ones (testmode-layout-rules.ts); the tree and contract checks below are Assets'
          const kit = ${LAYOUT_KIT}; const { label, drawn } = kit;
          for (const p of kit.controls(root)) out.push(p.msg);
          for (const p of kit.boxesSideways(root, '.as-viewbar, .as-side-h, .as-dlg, .as-dlg-b, .as-dlg-f, .as-bar, .as-status, .as-foot')) out.push(p.msg);
          // any scroller that scrolls sideways at this width (review r3 M3): the Contracts table before its narrow rule, and any future table
          for (const p of kit.scrollersSideways(root)) out.push(p.msg);
          const withButtons = [];
          for (const r of root.querySelectorAll('.as-row')) {
            const btns = [...r.querySelectorAll('.as-ract .as-btn')].filter(drawn); if (!btns.length) continue;
            withButtons.push(r);
            for (const b of btns) if (b.getBoundingClientRect().bottom > r.getBoundingClientRect().bottom + 1) out.push('tree button below its row: ' + label(b));
          }
          for (const n of root.querySelectorAll('.as-tname')) {
            if (!drawn(n) || n.scrollWidth <= n.clientWidth + 1) continue;
            // a cut name that shares a line with its buttons or its totals is the r3b defect: the title never excuses it (re-review R3R-L4)
            const nr = n.getBoundingClientRect();
            const mate = [...n.closest('.as-row').querySelectorAll('.as-ract, .as-tmeta, .as-ract .as-btn')].find((x) => { if (!drawn(x)) return false; const xr = x.getBoundingClientRect(); return xr.top < nr.bottom - 1 && xr.bottom > nr.top + 1; });
            if (mate) out.push('tree name cut while it shares a line with ' + (mate.className || mate.tagName) + ': ' + label(n));
            else if (n.getAttribute('title') !== n.textContent) out.push('tree name cut and not whole in its title: ' + label(n));
          }
          for (const e of root.querySelectorAll('.as-tmeta')) if (drawn(e) && e.scrollWidth > e.clientWidth + 1) out.push('tree value clipped: ' + label(e));
          // no blank band below the last drawn tree row while more rows exist (r4 L3): the rows are drawn by index, a window sized for tall rows leaves a gap under short ones
          const trows = [...root.querySelectorAll('.as-tree [role="row"]')].filter((e) => drawn(e) && e.getAttribute('aria-rowindex'));
          const tgrid = root.querySelector('.as-tree'); let remain = false;
          if (tgrid && drawn(tgrid) && trows.length) {
            const lastRow = trows[trows.length - 1]; const total = Number(tgrid.getAttribute('aria-rowcount'));
            remain = Number(lastRow.getAttribute('aria-rowindex')) < total;
            const vb = tgrid.querySelector('.as-vp').getBoundingClientRect().bottom; // the rows' own scroller
            if (remain && lastRow.getBoundingClientRect().bottom < vb - 3) out.push('blank band below the last tree row: row ' + lastRow.getAttribute('aria-rowindex') + ' of ' + total + ' ends at ' + Math.round(lastRow.getBoundingClientRect().bottom) + ' of ' + Math.round(vb));
          }
          if (expect.treeRowsRemain && !remain) out.push('expected a tree with more rows than are drawn: none');
          for (const p of kit.rootSideways(root)) out.push(p.msg);
          // positive assertions: the checks above must have had something to look at
          if (expect.treeFolderButtons && withButtons.length === 0) out.push('expected folder rows with buttons: none drawn');
          if (expect.contractHeads) { const heads = [...root.querySelectorAll('.as-head [role="columnheader"]')].filter(drawn).map((e) => e.textContent.trim()); if (heads.join('|') !== expect.contractHeads.join('|')) out.push('Contracts headings ' + heads.join('|') + ' expected ' + expect.contractHeads.join('|')); }
          if (expect.staleNote && ![...root.querySelectorAll('.as-tmeta')].some((e) => drawn(e) && /data from/.test(e.textContent))) out.push('expected an owner row with the data-from note: none drawn');
          if (expect.contractFields !== undefined) { const n = root.querySelectorAll('.as-cfields dt').length; if (n !== expect.contractFields) out.push('contract sheet fields ' + n + ' expected ' + expect.contractFields); }
          return { n: out.length, sample: [...new Set(out)].slice(0, 6) };
        })(${J(expect)})`);
        console.log(`OVERFLOW ${W}px ${name}: ${o.n} problem(s)${o.n ? ' [' + o.sample.join(' | ') + ']' : ''}`);
        if (o.n) bad.push(`${name}: ${o.sample.slice(0, 3).join(' | ')}`);
      };
      const verdict = (): void => { if (bad.length) { const m = bad.splice(0).join(' ;; '); throw new Error(`clipped or overflowing at ${W}px: ${m}`); } };
      const nshot = async (n: string, expect: Parameters<typeof fits>[1] = {}): Promise<void> => { await sleep(500); await shot(`nw${W}-${n}`); await fits(n, expect); };
      /** A narrow scene: starts with no entry of an earlier scene and ends with the verdict. */
      const nscene = (name: string, f: () => Promise<void>): Promise<void> => scenario === 'tall' && name !== 'tall-tree' ? Promise.resolve() : scene(name, async () => { bad.length = 0; await f(); verdict(); });
      /** Opens or closes the tree row with this name (a click on its chevron), then waits for the redraw. */
      const toggleRow = async (nameRe: string): Promise<void> => {
        const ok = await js<boolean>(`(() => { const r = new RegExp(${J(nameRe)}); const row = [...document.querySelectorAll('.as-tree .as-row')].find((x) => { const n = x.querySelector('.as-tname'); return n && r.test((n.textContent || '').trim()); }); if (!row) return false; row.querySelector('.as-chev').click(); return true; })()`);
        if (!ok) throw new Error(`no tree row /${nameRe}/`);
        await sleep(900);
      };
      /** Opens the first row of the grid whose text matches RE with a real click and Enter. */
      const openRow = async (re: string): Promise<void> => { await realClick('[role="grid"] .as-row:not(.as-head)', re); await key('Enter'); await waitFor('the details sheet', 30_000, () => has('aside.as-detail')); await sleep(2500); };
      await nscene('narrow-tabs', async () => {
        await tab('Items'); await sleep(1500); await nshot('01-items');
        await openRow('Drake|Hurricane|Raven|Orca'); await nshot('01b-item-sheet'); await esc();
        await tab('Tree'); await sleep(1500); await nshot('02-tree', { treeFolderButtons: true });
        // the long station names of the trade hubs: Collapse all, then open The Forge > Jita and Sinq Laison > Dodixie before `fits` looks
        await mustClick('button', '^Collapse all$'); await sleep(800);
        await toggleRow('^The Forge$'); await toggleRow('^Jita$');
        await toggleRow('^Sinq Laison$'); await toggleRow('^Dodixie$');
        await nshot('02c-tree-stations', { treeFolderButtons: true });
        await mustClick('button', '^Collapse all$'); await sleep(800);
        await mustClick('button', '^Expand all$'); await sleep(2000); await nshot('02b-tree-expanded', { treeFolderButtons: true });
        await mustClick('button', '^Collapse all$'); await sleep(800);
        await mustClick('[role="radio"]', '^Owner$'); await sleep(1500); await nshot('02d-tree-owner', { treeFolderButtons: true });
        await mustClick('[role="radio"]', '^Place$'); await sleep(1500);
        await mustClick('.as-ract button', '^Name this place'); await sleep(800); await nshot('02e-name-this-place'); await esc();
        for (const [t, n] of [['Worth', '03-worth'], ['History', '04-history'], ['Orders', '05-orders'], ['Jobs', '06-jobs'], ['Wallet', '07-wallet']] as const) { await tab(t); await sleep(1500); await nshot(n); }
        await mustClick('[role="tab"], button', '^Transactions$'); await sleep(1000); await nshot('07b-wallet-transactions');
        await tab('Contracts'); await sleep(1500);
        await nshot('08-contracts-characters', { contractHeads: ['Type', 'Status', 'Title'] });
        await openRow('M2 exchange outstanding'); await nshot('08c-contract-sheet-characters', { contractFields: 11 }); await esc();
        await mustClick('[role="tab"]', '^Corporation$'); await sleep(1000); await nshot('08b-contracts-corporation', { contractHeads: ['Type', 'Status', 'Title'] });
        await openRow('M2 for corporation'); await nshot('08d-contract-sheet-corporation', { contractFields: 11 }); await esc();
        await mustClick('[role="tab"]', '^Characters$'); await sleep(600);
      });
      await nscene('narrow-history', async () => {
        // a year of points (the same seed as the m2 walk) so the Range radios, the chart and Show as table are seen at this width
        const r = await js<{ changes: number[] }>(`eveCyno.db.write({ statements: [{ sql: ${J(historySeedSql())} }] }, 'narrow.seed')`);
        console.log(`INFO seeded value points: ${J(r.changes)}`);
        await tab('Items'); await sleep(500); await tab('History'); await sleep(2500); await nshot('04b-history-chart');
        await mustClick('[role="radio"]', '^90 days$'); await sleep(1500); await nshot('04c-history-90d');
        await mustClick('button', '^Show as table$'); await sleep(1500); await nshot('04d-history-table');
        await mustClick('button', '^Show as chart$'); await sleep(800);
      });
      await nscene('narrow-stale-owner', async () => {
        // Owner mode with the stale-data note: every owner's snapshot is a day and two hours older than the fake world made it, so the totals line ends in `data from <time>`
        await js(`eveCyno.db.write({ statements: [{ sql: "UPDATE sync_state SET data_as_of = data_as_of - 93600000 WHERE kind = 'assets' AND data_as_of IS NOT NULL" }] }, 'narrow.stale')`);
        host.viewOf(ID)!.webContents.reload(); await sleep(2500);
        await waitFor('page ready', 30_000, () => host.isReady(ID));
        await waitFor('tabs', 30_000, () => has('[role="tab"]')); await sleep(1500);
        await tab('Tree'); await sleep(1500);
        await mustClick('[role="radio"]', '^Owner$'); await sleep(1500);
        await mustClick('button', '^Collapse all$'); await sleep(800);
        await nshot('02f-tree-owner-stale', { treeFolderButtons: true, staleNote: true });
      });
      await nscene('tall-tree', async () => {
        // The tree at the window's own height (EVECYNO_AS_HEIGHT; 360 x 1400 pop-out, 1280 x 1400 maximised): open every folder, so there are more rows than the panel shows; the last drawn row reaches the bottom
        await tab('Tree'); await sleep(1500);
        await mustClick('button', '^Collapse all$'); await sleep(800);
        await mustClick('button', '^Expand all$'); await sleep(2500); await nshot('30-tall-tree-expanded', { treeRowsRemain: true });
        // down into the long run of 40 px leaf rows: a window sized for the 78 px folder rows would end short of the bottom here
        await js(`document.querySelector('.as-tree [tabindex="0"]').focus()`); for (let i = 0; i < 6; i++) await key('PageDown');
        await sleep(1200); await nshot('30c-tall-tree-scrolled', { treeRowsRemain: true });
        await mustClick('[role="radio"]', '^Owner$'); await sleep(1500);
        await mustClick('button', '^Expand all$'); await sleep(2500); await nshot('30b-tall-tree-owner', { treeRowsRemain: true });
        await mustClick('[role="radio"]', '^Place$'); await sleep(1500);
      });
      await nscene('narrow-stockpiles', async () => {
        await tab('Stockpiles'); await sleep(1200); await nshot('09-stockpiles-empty');
        await mustClick('button', '^\\+ New stockpile$'); await sleep(800); await nshot('10-stockpile-editor');
        await type('[role="dialog"] input.bd-fw', 'Narrow kit');
        await realClick('[role="dialog"] button', '^Save$'); await sleep(1500); await nshot('11-stockpiles-one');
        await mustClick('button', '^\\+ Add item$'); await sleep(900); await nshot('12-add-item-dialog');
        await type('[role="dialog"] .as-tokens input', 'Scourge'); await sleep(900);
        await mustClick('[role="dialog"] [role="option"]', 'Scourge'); await sleep(500);
        await type('[role="dialog"] input[inputmode="numeric"]', '50000'); await nshot('12b-add-item-filled');
        await realClick('[role="dialog"] button', '^Add$'); await sleep(1500); await nshot('12c-stockpile-with-item');
        // the toolbar buttons with an item in the stockpile: Copy shopping list is enabled, so it is clicked for real
        await clipboard.writeText('SENTINEL-before-shopping-list');
        await realClick('button', '^Copy shopping list$'); await sleep(1200); await nshot('12d-shopping-list-copied');
        if (!(await hasText('Shopping list copied'))) throw new Error('the page did not say the shopping list was copied');
        if ((await clipboard.readText()).startsWith('SENTINEL')) throw new Error('the clipboard still holds the sentinel');
        await mustClick('button', '^Delete stockpile$'); await sleep(700); await nshot('12e-delete-confirm'); await esc();
        await mustClick('button', '^Edit stockpile$'); await sleep(700); await nshot('12f-edit-stockpile'); await esc();
      });
      await nscene('narrow-dialogs', async () => {
        await tab('Items'); await sleep(800);
        await mustClick('button', '^\\+ Filter$'); await sleep(600); await nshot('13-filter-dialog'); await esc();
        await mustClick('button', '^More$'); await sleep(300); await mustClick('[role="menuitem"]', 'Data and backup'); await sleep(900); await nshot('14-data-dialog'); await esc();
        for (const [item, n] of [['Columns', '15-columns-dialog'], ['Keyboard shortcuts', '16-shortcuts-dialog']] as const) {
          await mustClick('button', '^More$'); await sleep(300); await mustClick('[role="menuitem"]', item); await sleep(800); await nshot(n); await esc();
        }
        await mustClick('button', '^Export$'); await sleep(500); await nshot('17-export-menu'); await esc();
        await mustClick('button', '^Load$'); await sleep(500); await nshot('18-saved-filters-menu'); await esc();
        await mustClick('button', 'All characters'); await sleep(500); await nshot('19-scope-menu');
        await mustClick('[role="menuitem"]', '^Choose…$'); await sleep(800); await nshot('20-scope-choose-dialog'); await esc();
      });
      } else {
      // ---- menus, dialogs, details
      const menuItem = async (menu: string, item: string): Promise<void> => { await mustClick('button', `^${menu}$`); await sleep(300); await mustClick('[role="menuitem"]', item); await sleep(800); };
      const dlgSelect = (nth: number, value: string): Promise<unknown> => js(`(() => { const e = document.querySelectorAll('[role="dialog"] select')[${nth}]; e.value = ${J(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      const dlgInput = async (value: string): Promise<void> => { await js(`(() => { const e = document.querySelector('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])'); e.focus(); e.value = ${J(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(300); };
      const rowCount = (): Promise<string> => js<string>(`(document.querySelector('.as-count, .as-list-count') || {}).textContent || (document.body.innerText.match(/[\\d,]+ (of [\\d,]+ )?items/) || [''])[0]`);
      await scene('menus', async () => {
        await tab('Items');
        await mustClick('button', '^Load$'); await sleep(600); await shot('13-saved-filters-menu-empty'); await esc();
        await mustClick('button', 'All characters'); await sleep(600); await shot('14-scope-menu'); await esc();
        await mustClick('button', '^Export$'); await sleep(600); await shot('15-export-menu'); await esc();
        await mustClick('button', '^More$'); await sleep(600); await shot('16-more-menu'); await esc();
        await menuItem('More', 'Columns'); await shot('17-columns-dialog'); await esc();
        await menuItem('More', 'Keyboard shortcuts'); await shot('19-keyboard-shortcuts'); await esc();
      });
      await scene('data-dialog', async () => {
        await menuItem('More', 'Data and backup'); await shot('18-data-and-backup');
        await realClick('[role="dialog"] button', 'Back up'); await sleep(3000); await shot('18b-data-backup-done');
        await esc();
      });
      await scene('item-details', async () => {
        const at = await js<{ x: number; y: number }>(`(() => { const r = [...document.querySelectorAll('[role="grid"] [role="row"]')].filter(x => /Drake|Hurricane|Raven|Orca/.test(x.textContent))[0]; if (!r) throw new Error('no ship row'); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { x: Math.round(b.left + 60), y: Math.round(b.top + b.height / 2) }; })()`);
        const wc = host.viewOf(ID)!.webContents;
        wc.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
        await sleep(500); await key('Enter'); await sleep(900);
        await shot('21-item-details'); await dump('details', '[role="complementary"], .as-dp, .as-details, aside'); await esc();
      });
      await scene('search', async () => {
        await type('.as-search input', 'drake'); await sleep(2000); await shot('22-search-drake'); log.push(`count ${await rowCount()}`);
        await type('.as-search input', 'zzzzqq'); await sleep(2000); await shot('23-search-no-match');
        await type('.as-search input', 'Jita'); await sleep(2000); await shot('24-search-place-jita');
        await type('.as-search input', '');
      });
      await scene('filters', async () => {
        await tab('Items');
        await mustClick('button', '^\\+ Filter$'); await sleep(500);
        await dlgSelect(0, 'name'); await dlgInput('Hurricane'); await sleep(300); await shot('25-filter-dialog-filled');
        await mustClick('[role="dialog"] button', '^Apply$'); await sleep(1200); await shot('26-filter-applied-chip');
        await mustClick('button', '^Save…$'); await sleep(600); await shot('27-save-filter-dialog'); await dump('save-filter', '[role="dialog"]');
        await js(`(() => { const e = document.querySelector('[role="dialog"] input'); e.focus(); e.value = 'My hurricanes'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await mustClick('[role="dialog"] button', '^Save$'); await sleep(900); await shot('28-filter-saved');
        await mustClick('button', '^Clear$'); await sleep(900); await shot('29-filter-cleared');
        await mustClick('button', '^Load$'); await sleep(500); await shot('29b-saved-filters-menu'); await mustClick('[role="menuitem"]', 'My hurricanes'); await sleep(1000); await shot('29c-saved-filter-loaded');
        await mustClick('button', '^\\+ Any of$').catch(() => undefined); await sleep(500); await shot('29d-any-of-dialog'); await esc();
        await mustClick('button', '^Clear$').catch(() => undefined); await sleep(600);
        await mustClick('button', '^\\+ Filter$'); await sleep(400); await dlgSelect(0, 'name'); await dlgInput('zzzzqq'); await mustClick('[role="dialog"] button', '^Apply$'); await sleep(1200); await shot('29e-filter-no-match');
        await mustClick('button', '^Clear filters$').catch(() => mustClick('button', '^Clear$')); await sleep(800);
      });
      await scene('scope', async () => {
        await mustClick('button', 'All characters'); await sleep(400); await mustClick('[role="menuitemradio"]', '^Pilot One$'); await sleep(1500); await shot('31-scope-pilot-one');
        await mustClick('button', 'Pilot One'); await sleep(400); await mustClick('[role="menuitem"]', '^Choose…$'); await sleep(800); await shot('32-scope-choose-dialog'); await dump('scope-choose', '[role="dialog"]'); await esc();
        await mustClick('button', 'Pilot One'); await sleep(400); await mustClick('[role="menuitemradio"]', '^All characters$'); await sleep(1200);
      });
      await scene('export', async () => {
        await realClick('button', '^Export$'); await sleep(400); await realClick('[role="menuitem"]', 'This view as CSV'); await sleep(4000); await shot('33-export-csv-done');
        log.push(`export file ${saveName}`);
      });
      await scene('tree-views', async () => {
        await tab('Tree');
        await mustClick('button', '^Expand all$'); await sleep(2500); await shot('34-tree-expanded');
        await mustClick('button', '^Owner$'); await sleep(1500); await shot('35-tree-by-owner');
        await mustClick('button', '^Place$'); await sleep(800);
      });
      await scene('worth-views', async () => {
        await tab('Worth');
        await mustClick('[role="tab"], button', '^By place$'); await sleep(1200); await shot('36-worth-by-place');
        await mustClick('[role="tab"], button', '^By category$'); await sleep(1200); await shot('37-worth-by-category');
      });
      await scene('business-views', async () => {
        await tab('Orders'); await mustClick('button', '^Open buy$'); await sleep(900); await shot('41-orders-open-buy');
        await mustClick('button', '^Open sell$'); await sleep(900); await shot('42-orders-open-sell');
        await tab('Jobs'); await mustClick('button', 'Show finished'); await sleep(900); await shot('51-jobs-with-finished');
        await tab('Wallet'); await mustClick('[role="tab"], button', '^Transactions$'); await sleep(1200); await shot('61-wallet-transactions');
        await tab('Contracts'); await mustClick('button', '^Finished$'); await sleep(900); await shot('71-contracts-finished'); await mustClick('button', '^All$'); await sleep(900); await shot('72-contracts-all');
      });
      }
    }
  } catch (e) {
    console.log(`FATAL ${String((e as Error)?.stack ?? e).slice(0, 600)}`);
    failed.push('fatal');
  }
  console.log(`SCENES ${log.length} shots, ${failed.length} failed scene(s): ${failed.join(',')}`);
  void esiStats;
  done(failed.length === 0, failed.join(' | '));
}
