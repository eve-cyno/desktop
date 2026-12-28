// --test=industry-consent-shots (test builds only): the permission dialog the host shows when an installed
// Industry meets a manifest that adds the optional scope esi-markets.structure_markets.v1. A profile whose Industry record was granted
// without that scope (seeded through ensureGrant) starts the real product with the built plugin and the product's own permission prompt;
// the dialog is checked and shot, answered "Not now", and the record is checked: the plugin keeps what it had and the scope is declined.
// No character, no sign-in, no ESI answer. Needs a build of the plugin (the npm script test:industry-consent makes it). grants.json is
// written only into the profile the app uses (app.getPath('userData'): the --test= throwaway profile, or EVECYNO_TEST_USER_DATA when
// profileFor accepted it); when profileFor refused that variable the mode aborts before any write (testmode-industry-seed.ts).
// Not a test.sh step; run it under scripts/headless.sh.
// Scope: the seeded record is a bundled, built-in one (source 'bundled', builtIn), so the dialog is the start-up ask of a bundled plugin.
// It does not exercise the marketplace update dialog path (a staged, reviewed update with recordDeny false), which may differ.
//   EVECYNO_IND_SHOTS  the directory for <name>.png and <name>.txt (default tmp/industry-consent-shots)
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { GrantStore } from './grants';
import { parseManifest } from './manifest';
import type { StartProduct } from './testmode-tray';
import { seedEarlierGrant } from './testmode-industry-seed';
import { done, mkTemp } from './testmodes';
import { booted, loaded, page, pageG, until } from './testmode-ui';

const ID = 'dev.evecyno.industry';
const SCOPE = 'esi-markets.structure_markets.v1';
const ROW = 'Read markets in structures';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

export async function runIndustryConsentShotsTest(start: StartProduct): Promise<void> {
  const timer = setTimeout(() => done(false, 'timeout'), 180_000);
  const failed: string[] = [];
  const check = (name: string, ok: boolean, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ': ' + extra : ''}`); if (!ok) failed.push(name); };
  const finish = (why = '') => { clearTimeout(timer); return done(failed.length === 0 && why === '', why || failed.join(' ')); };
  // The profile the app uses, never the variable: a refused variable names a folder the app does not use (it may be the product's).
  const userData = app.getPath('userData');
  const given = process.env.EVECYNO_TEST_USER_DATA;
  if (given && path.resolve(given) !== path.resolve(userData)) return finish('EVECYNO_TEST_USER_DATA was refused; nothing written');
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'industry', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return finish('plugin not built (node plugins/industry/scripts/build.mjs)');
  const SHOTS = process.env.EVECYNO_IND_SHOTS ?? path.resolve(__dirname, '..', '..', 'tmp', 'industry-consent-shots');
  fs.mkdirSync(SHOTS, { recursive: true });
  const installed = mkTemp('evecyno-installed-');
  fs.cpSync(src, path.join(installed, ID), { recursive: true });

  // the earlier profile: the shipped manifest without the new scope, everything of it allowed
  const base = JSON.parse(fs.readFileSync(path.join(src, 'plugin.json'), 'utf8')) as { permissions: { optional?: { esi?: string[] } } };
  const optional = base.permissions.optional ?? {};
  const before = parseManifest({ ...base, permissions: { ...base.permissions, optional: { ...optional, esi: (optional.esi ?? []).filter(s => s !== SCOPE) } } });
  const sown = await seedEarlierGrant(given, userData, before);
  if (!sown.ok) return finish(sown.why);
  const grantsFile = sown.file, seeded = sown.record;

  const h = await start({ hidden: false, dirs: [installed], openExternal: async () => undefined, esiGet: async () => ({ status: 404, body: null }) });
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  async function shot(name: string): Promise<void> {
    await sleep(500);
    const wc = h.mainWindow.hostView()?.webContents;
    if (!wc) throw new Error('no host page');
    for (let i = 0; i < 20; i++) {
      try {
        const img = await wc.capturePage();
        if (!img.isEmpty()) { fs.writeFileSync(path.join(SHOTS, `${name}.png`), img.toPNG()); fs.writeFileSync(path.join(SHOTS, `${name}.txt`), await q<string>('document.body.innerText')); console.log(`SHOT ${name} ${img.getSize().width}x${img.getSize().height}`); return; }
      } catch { /* a surface is re-created */ }
      await sleep(150);
    }
    throw new Error('empty capture');
  }
  try {
    if (!(await until(20_000, () => loaded(h))) || !(await until(10_000, () => booted(h)))) return finish('the main page did not load');
    const up = await until(30_000, () => exists('.scrim .dlg'));
    check('IND-consent-asked: the manifest with the new optional scope raises a permission dialog for the earlier profile', up);
    if (!up) { await shot('ind-consent-none'); return finish(); }
    await sleep(900); // past the dialog's arming delay
    const text = await q<string>(`document.querySelector('.scrim .dlg').innerText`);
    const buttons = await q<string[]>(`[...document.querySelectorAll('.scrim .dlg .dlg-f .btn')].map(b => b.textContent.trim())`);
    console.log(`DIALOG ${J(text)}`);
    console.log(`BUTTONS ${J(buttons)}`);
    await shot('ind-consent-01-structure-markets');
    check(`IND-consent-row: the dialog contains "${ROW}" and its scope`, text.includes(ROW) && text.includes(SCOPE), J(text));
    check('IND-consent-not-now: the refusal is "Not now", never "Keep <version>" or "Deny"', buttons.includes('Not now') && !buttons.some(b => b === 'Deny' || b.startsWith('Keep ')), J(buttons));
    const clicked = await pageG<boolean>(h, `(() => { const b = [...document.querySelectorAll('.scrim .dlg .dlg-f .btn')].find(x => x.textContent.trim() === 'Not now'); if (!b) return false; b.click(); return true; })()`);
    const closed = clicked && await until(10_000, async () => !(await exists('.scrim .dlg')));
    const record = () => { const s = new GrantStore(grantsFile); s.load(); return s.get(ID); };
    await until(5_000, () => (record()?.declined?.esi ?? []).includes(SCOPE));
    const after = record();
    check('IND-consent-declined: Not now closes the dialog; the scope is declined, the earlier grant is unchanged and no version is denied',
      closed && J(after?.declined) === J({ esi: [SCOPE] }) && J(after?.granted) === J(seeded.granted) && after?.deniedVersion === undefined,
      J({ closed, declined: after?.declined, same: J(after?.granted) === J(seeded.granted), denied: after?.deniedVersion }));
  } catch (e) {
    return finish(String((e as Error)?.message ?? e).slice(0, 300));
  }
  return finish();
}
