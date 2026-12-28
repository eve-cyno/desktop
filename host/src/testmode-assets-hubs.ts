// --test=assets-hubs: the Assets plugin's hub price Refresh through the real host, headless. The SHIPPED plugin
// (plugins/assets/dist/dev.evecyno.assets, `node plugins/assets/scripts/build.mjs`) runs in the real PluginHost with the real test cynod; the world is fake:
// the fake SSO and the fake assets ESI (test.sh step `assets-hubs` starts both and sets the same environment as tools/fake-assets-esi/run-shots.sh), and the data API's hub route,
// which this mode serves from `startFakeAi()` (the market-hubs.json table of fakeai.ts) through a `DatasetBroker` on a clock the run can move, the pattern of testmode-intel.ts.
// It drives the page like a user: Start first sync, the Basis menu (Hub best sell), the Refresh button of the hub line. Checks run in order and the first failure
// ends the run: `TEST_FAIL <check>: <why>`. Only test.sh (step `assets-hubs`, assets_hubs_check) runs it: it needs the two fakes and their environment, so `npm run test:assets-hubs` alone fails at the first check.
//   AH-fetch    choosing the hub basis downloads the table (one GET), the stored Jita price (`hub_price`) is table 0's and the hub line says `Prices: Jita best sell`
//   AH-refresh  Refresh after the floor: one more GET, table 1 is stored (the stored price moves), the hub line stays and its table time changes (10 min later), and the page re-priced exactly once (the fix:
//               the runner re-prices when a table was written, the Refresh handler no longer does it again)
//   AH-held     Refresh again after the floor with a 304: one more GET, the table is the same and the page did not re-price
//   AH-fresh    Refresh inside the floor: no GET, the plain line `Hub prices are up to date`, no re-price
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { DatasetBroker } from './ai/datasets';
import type { Cynod } from './cynod';
import { marketHubsEtag, marketHubsNotModifiedReply, marketHubsPath, marketHubsReply, marketHubsTable, startFakeAi } from './fakeai';
import { PluginHost } from './plugins';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { waitVaultUsable } from './vaultwait';

const ID = 'dev.evecyno.assets';
const ONE = 90000101;
const MIN = 60_000;
const THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full', radius: 2,
  colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' },
  fonts: { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' },
};
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const utc = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export async function runAssetsHubsTest(cynod: Cynod): Promise<void> {
  setTimeout(() => done(false, 'timeout'), 170_000); // armed first: nothing below may hang the run
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'assets', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/assets/scripts/build.mjs)');
  const sso = process.env.EVECYNO_TEST_SSO_METADATA_URL ? new URL(process.env.EVECYNO_TEST_SSO_METADATA_URL).origin : '';
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.EVECYNO_TEST_ESI_BASE_URL ?? '') || sso === '') return done(false, 'EVECYNO_TEST_ESI_BASE_URL / EVECYNO_TEST_SSO_METADATA_URL are not set (test.sh step assets-hubs sets them)');

  // The hub route on a local server, the dataset cache in a folder of its own on a clock the run can move: the floor passes when the run says so.
  const fake = await startFakeAi();
  const clock = { skew: 0 };
  const now = (): number => Date.now() + clock.skew;
  const datasets = new DatasetBroker({ base: fake.base, dir: mkTemp('evecyno-assets-hubs-'), now, userAgent: 'EVE-Cyno/test' });
  // Both tables are two days old by the page's clock: the hub line then says `stale` and shows the Refresh button (the button is drawn for no table, a failed download or a stale one only).
  const t0 = Math.floor(Date.now() / 1000) * 1000 - 48 * 60 * MIN;
  const built = [t0, t0 + 10 * MIN];                    // builtAt of table 0 and table 1; each period is 10 min
  const table = (i: number): Record<string, unknown> => marketHubsTable({ builtAt: utc(built[i]!), nextBuildAt: utc(built[i]! + 10 * MIN), tag: i });
  const t1 = table(1);
  fake.script('GET', marketHubsPath, marketHubsReply(table(0)));
  fake.script('GET', marketHubsPath, marketHubsReply(t1));
  fake.script('GET', marketHubsPath, marketHubsNotModifiedReply(marketHubsEtag(JSON.stringify(t1))));
  const gets = (): number => fake.requests.filter(r => r.method === 'GET' && r.path === marketHubsPath).length;

  const win = new BaseWindow({ width: 1280, height: 800, title: 'EVE-Cyno Assets hubs' });
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll(), isBuiltIn: id => id === ID, datasets });
  host.themeFor = () => THEME;
  const js = async <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;
  async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
    const end = Date.now() + ms;
    for (;;) {
      try { if (await ok()) return; } catch { /* the page may be reloading */ }
      if (Date.now() >= end) break;
      await sleep(100);
    }
    throw new Error(`${what}: not within ${ms} ms`);
  }
  /** Clicks the first visible, enabled element of SEL whose text matches RE. */
  const click = (sel: string, re: string): Promise<boolean> => js<boolean>(`(() => { const r = new RegExp(${J(re)}); const e = [...document.querySelectorAll(${J(sel)})].find(x => r.test((x.textContent || '').trim()) && !x.disabled && x.getAttribute('aria-disabled') !== 'true' && x.getClientRects().length > 0); if (!e) return false; e.click(); return true; })()`);
  const mustClick = (sel: string, re: string, ms = 10_000): Promise<void> => waitFor(`click ${sel} /${re}/`, ms, () => click(sel, re));
  const lines = (): Promise<string[]> => js<string[]>(`[...document.querySelectorAll('.as-sline')].map(e => e.innerText)`);
  const lineHas = async (re: RegExp): Promise<boolean> => (await lines()).some(l => re.test(l));
  /** The Tritanium sell price of Jita and its table time in the plugin's store (the stored hub price the cells are priced from; the rendered line is checked separately). */
  const jita = (): Promise<{ sell: number | null; asOf: number | null }> => js(`eveCyno.db.query({ sql: "SELECT sell, as_of FROM hub_price WHERE hub = 'jita' AND type_id = 34" }).then(r => ({ sell: r.rows.length ? Number(r.rows[0][0]) : null, asOf: r.rows.length ? Number(r.rows[0][1]) : null }))`);
  const prices = (): Promise<number> => js<number>('window.__pricesPosted || 0');
  const settle = (): Promise<void> => sleep(3_000);
  const fail = (check: string, why: string): void => done(false, `${check}: ${why}`);

  try {
    // ---- sign one pilot in through the vault's own add round (the fake SSO is the browser's other end), as testmode-assets-shots does
    const manifest = (JSON.parse(fs.readFileSync(path.join(src, 'plugin.json'), 'utf8')) as { permissions: { esi: string[] } }).permissions;
    await fetch(`${sso}/__control`, { method: 'POST', body: J({ next: ONE, accessTtl: 90 }) });
    // Windows opens its credential store later than Linux: beginAdd before that answers keychain_unavailable.
    const usable = await waitVaultUsable(m => cynod.call(m), Date.now, ms => new Promise<void>(r => setTimeout(r, ms)), 20_000);
    if (!usable.ok) return fail('vault', `not usable: ${usable.reason}`);
    const begun = await cynod.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', { scopes: manifest.esi });
    const u = new URL(begun.authorizeUrl);
    const redirect = await fetch(new URL(u.pathname + u.search, sso), { redirect: 'manual' });
    await (await fetch(redirect.headers.get('location') ?? '')).text();
    const round = await cynod.call<{ code?: string; character?: { id: number } }>('vault.wait', { attemptId: begun.attemptId });
    if (round.character?.id !== ONE) return fail('sign-in', round.code ?? 'no character');

    if ((await host.open(copyPlugin(src, ID), { x: 0, y: 0, width: 1280, height: 800 })) === null) return fail('open', 'the Assets plugin did not load');
    await waitFor('page ready', 30_000, () => host.isReady(ID));
    await waitFor('first-run screen', 15_000, async () => js<boolean>(`/Start first sync/.test(document.body.innerText)`));
    await mustClick('button', '^Start first sync$');
    await mustClick('button', 'Open Assets', 150_000); // the first sync's screen ends when the user opens the plugin
    await waitFor('the tabs', 30_000, () => js<boolean>(`document.querySelector('[role="tab"]') !== null`));
    // Count what the page posts to its Worker: a `prices` message is one re-pricing. Patched on the page's own Worker class, before any basis is chosen.
    // the first sync's price download ends with a re-price too: wait for it, so no such message lands between the counts below
    await waitFor('the ESI price book', 60_000, () => js<boolean>(`eveCyno.db.query({ sql: 'SELECT fetched_at FROM price_book WHERE id = 1' }).then(r => r.rows.length > 0 && r.rows[0][0] !== null)`));
    await sleep(3_000);
    await js(`(() => { window.__pricesPosted = 0; const post = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m, ...a) { if (m && m.type === 'prices') window.__pricesPosted++; return post.call(this, m, ...a); }; })()`);
    if (gets() !== 0) return fail('AH-fetch', `${gets()} hub request(s) with the ESI basis: the table must be asked for only after a hub basis is chosen`);

    // ---- AH-fetch: Basis > Hub best sell
    await mustClick('.as-btn[aria-haspopup="menu"]', '^(ESI average|Hub best sell|Hub best buy)');
    await mustClick('.as-mi', '^Hub best sell');
    await waitFor('the table is downloaded', 20_000, async () => (await jita()).asOf !== null);
    const a = await jita();
    if (gets() !== 1 || a.asOf !== built[0]! / 1000 || a.sell !== 4.2) return fail('AH-fetch', `GETs ${gets()}, Jita Tritanium ${J(a)} (want 1, table 0: as_of ${built[0]! / 1000}, sell 4.2)`);
    await waitFor('the hub line', 10_000, () => lineHas(/Prices: Jita best sell/));
    await settle();
    const hubLine = async (): Promise<string> => (await lines()).find(l => /Prices:/.test(l))?.replace(/\s+/g, ' ').trim() ?? '';
    const line0 = await hubLine();
    console.log(`AH-E AH-fetch: one GET, stored Jita Tritanium sell ${a.sell}; hub line "${line0}"`);

    // ---- AH-refresh: past the floor, a newer table
    clock.skew = 11 * MIN;
    const p1 = await prices();
    await mustClick('.as-sline .as-btn', '^Refresh$');
    await waitFor('the second table is stored', 20_000, async () => (await jita()).asOf === built[1]! / 1000);
    await settle();
    const b = await jita(), p2 = await prices();
    if (gets() !== 2 || b.sell !== 5.2) return fail('AH-refresh', `GETs ${gets()}, Jita Tritanium ${J(b)} (want 2 GETs, sell 5.2)`);
    if (!(await lineHas(/Prices: Jita best sell/))) return fail('AH-refresh', `the hub line is gone: ${J(await lines())}`);
    const line1 = await hubLine();
    if (line1 === line0) return fail('AH-refresh', `the hub line did not follow the new table: "${line1}"`);
    if (p2 - p1 !== 1) return fail('AH-refresh', `${p2 - p1} re-prices after a Refresh that stored a new table (want exactly 1)`);
    console.log(`AH-E AH-refresh: two GETs, the stored price moved ${a.sell} > ${b.sell}, hub line "${line1}", one re-price`);

    // ---- AH-held: past the floor again, the server answers 304 (the held table is the current one)
    clock.skew = 22 * MIN;
    await mustClick('.as-sline .as-btn', '^Refresh$');
    await waitFor('the third request', 20_000, () => gets() === 3);
    await settle();
    const c = await jita(), p3 = await prices();
    if (c.asOf !== b.asOf || c.sell !== b.sell) return fail('AH-held', `the table changed on a 304: ${J(c)}`);
    if (p3 !== p2) return fail('AH-held', `${p3 - p2} re-price(s) after a Refresh that pulled the held table (want 0)`);
    console.log('AH-E AH-held: a 304, the same table, no re-price');

    // ---- AH-fresh: inside the floor, nothing is asked
    await mustClick('.as-sline .as-btn', '^Refresh$');
    await waitFor('the up-to-date line', 10_000, () => lineHas(/Hub prices are up to date/));
    await settle();
    if (gets() !== 3 || (await prices()) !== p3) return fail('AH-fresh', `GETs ${gets()} (want 3), re-prices ${(await prices()) - p3} (want 0)`);
    console.log('AH-E AH-fresh: no request, "Hub prices are up to date", no re-price');
    done(true);
  } catch (e) {
    done(false, (e as Error).message);
  }
}
