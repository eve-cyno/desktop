// Settings > Appearance through the real main page: the checks `UI-app-*` that `--test=ui-themes` runs after its host-call checks.
// The packages are the test fixtures (copied into the profile's themes folder by the host calls) and the bundled Catppuccin package. A "click" is a
// synthetic click on the element unless the check needs the page's user activation (Add theme…): that one is a real mouse input at the element.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { WebContents } from 'electron';
import { centerOf, click, clickArmed, cursorJs, cursorOk, early, mouse, page, pointerInput, pressEarly, until, type CursorReport } from './testmode-ui';
import type { ProductHandle } from './testmode-tray';
import { SAVE_FAILED_MESSAGE } from './themes/appearancestore';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const CAT = 'dev.evecyno.theme.catppuccin';
const CAT_KEY = (flavour: string) => `pkg:${CAT}/${flavour}`;
const LIGHT_ID = 'dev.evecyno.test.light';
const LIGHT_KEY = `pkg:${LIGHT_ID}/day`;
const COLLIDES_ID = 'dev.evecyno.test.icecollides';

export type AppearanceCtx = {
  h: ProductHandle;
  check: (name: string, ok: boolean, extra?: string) => void;
  /** `host/test/fixtures/themes`. */
  fixtures: string;
  /** The profile's folder of added packages. */
  themesDir: string;
  /** What the theme file picker answers next. */
  setPick(f: () => Promise<string | null>): void;
  /** Every host page that is open (main, pop-out, overview), for "every page follows". */
  pages(): (WebContents | undefined)[];
};

export async function appearancePageChecks(c: AppearanceCtx): Promise<void> {
  const { h, check } = c;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
  const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
  const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
  const root = (name: string) => q<string | null>(`document.documentElement.getAttribute(${J(name)})`);
  const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
  const sizeTo = async (w: number, mode: string): Promise<boolean> => {
    h.main()!.setBounds({ ...h.main()!.getBounds(), width: w, height: 760 });
    return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win')?.dataset.mode`)) === mode);
  };
  const open = async (): Promise<boolean> => {
    if ((await route()) !== 'settings:appearance') {
      if (!(await exists('.snav .si[data-page="appearance"]'))) await click(h, '.rail .ri.host[title="Settings"]');
      if (!(await until(5_000, () => exists('.snav .si[data-page="appearance"], .stabs span[data-page="appearance"]')))) return false;
      await click(h, '.snav .si[data-page="appearance"], .stabs span[data-page="appearance"]');
    }
    return until(5_000, () => exists('.spage .thm-grid .thm'));
  };
  const leave = async (): Promise<void> => { await click(h, '.snav .si[data-page="characters"], .stabs span[data-page="characters"]'); await until(3_000, async () => !(await exists('.spage .thm-grid'))); };
  const restart = async (): Promise<boolean> => {
    h.restartAppearance();
    await sleep(300);
    return await until(15_000, async () => { const wc = h.mainWindow.hostView()?.webContents; return !!wc && !wc.isLoading() && wc.getURL().startsWith('eve-host://app/'); })
      && await until(10_000, async () => (await q<string | undefined>('document.body.dataset.booted')) === 'true');
  };
  const card = (key: string) => `.spage .thm[data-pick="${key}"]`;
  const pagesTheme = async (key: string) => (await Promise.all(c.pages().map(w => (w ? w.executeJavaScript(`document.documentElement.getAttribute('data-theme')`).catch(() => 'ERR') : Promise.resolve('MISSING'))))).every(v => v === key);
  /** A real mouse click at the centre of an element: the page gets its user activation. */
  const realClick = async (sel: string): Promise<boolean> => {
    const p = await centerOf(h, sel);
    if (!p) return false;
    await mouse.move(h, p.x, p.y);
    await mouse.down(h, p.x, p.y);
    await mouse.up(h, p.x, p.y);
    return true;
  };
  const dlgOpen = () => until(5_000, () => exists('.scrim .dlg'));
  const dlgGone = () => until(5_000, async () => !(await exists('.scrim .dlg')));

  // A clean slate: no package, Cyno, the Settings page at the wide layout.
  for (const p of c.h.themes.list()) await c.h.appearance.remove(p.id);
  await c.h.appearance.set({ theme: 'cyno' });
  check('UI-app-size', await sizeTo(1280, 'g3'));

  // ---- UI-app-nav ------------------------------------------------------------------------------------------------------------------------------
  // "Exactly Characters, Appearance and About" predates the later pages: the shown set is now every mounted section, in the sidebar's order.
  const SHOWN = ['Characters', 'AI', 'Hotkeys and thumbnails', 'Notifications', 'Privacy', 'Plugins', 'Appearance', 'Updates', 'About'];
  await click(h, '.rail .ri.host[title="Settings"]');
  await until(5_000, () => exists('.snav'));
  check('UI-app-nav', J(await texts('.snav .si:not([hidden])')) === J(SHOWN) && !(await q<boolean>(`document.querySelector('.snav .si[data-page="appearance"]').hidden`))
    && (await q<string>(`document.querySelector('.snav .si[data-page="appearance"] use').getAttribute('href')`)) === '#i-theme', J(await texts('.snav .si:not([hidden])')));
  check('UI-app-open', await open() && (await text1('.snav .si.on')) === 'Appearance' && (await text1('.spage h1')) === 'Appearance' && (await route()) === 'settings:appearance');
  check('UI-app-nav-narrow', await sizeTo(960, 'narrow') && await until(5_000, async () => J(await texts('.stabs span:not([hidden])')) === J(SHOWN.map(t => (t === 'Hotkeys and thumbnails' ? 'Hotkeys' : t))))
    && (await text1('.stabs span.on')) === 'Appearance' && await until(5_000, () => exists('.spage.n1 .thm-grid')), J(await texts('.stabs span:not([hidden])')));
  check('UI-app-narrow-one-column', await q<boolean>(`getComputedStyle(document.querySelector('.spage .g2c')).gridTemplateColumns.trim().split(/\\s+/).length === 1`));
  await sizeTo(1280, 'g3');
  await until(5_000, () => exists('.snav'));
  await open();

  // ---- UI-app-offer: a fresh profile -----------------------------------------------------------------------------------------------------------
  check('UI-app-offer-fresh', await until(3_000, () => exists('[data-offer]')) && (await count('.spage [data-offer]')) === 1 && (await text1('[data-offer] b')) === 'Catppuccin themes'
    && (await text1('[data-offer] .btn')) === 'Add' && (await count('.spage [data-pkg]')) === 0 && (await count('.spage .thm')) === 1 && (await count('.spage .thm-gh')) === 1
    && (await text1('.spage .thm.on .tn')) === 'CynoDefault', await text1('[data-offer]'));
  check('UI-app-offer-add', await click(h, '[data-offer] .btn') && await until(5_000, () => exists('.spage [data-pkg]')), '');
  check('UI-app-offer-group', (await text1('.spage [data-pkg] b')) === 'Catppuccin themes' && (await text1('.spage [data-pkg] .sub')) === 'by Catppuccin · v1.0.0 · 4 themes'
    && (await text1('.spage .thm-gh b')) === 'Catppuccin themes' && (await count('.spage .thm:not([data-pick="cyno"])')) === 4
    && J(await texts('.spage .thm:not([data-pick="cyno"]) .tn')) === J(['Latte', 'Frappé', 'Macchiato', 'Mocha']) && !(await exists('.spage [data-offer]')), J(await texts('.spage .thm .tn')));
  check('UI-app-offer-previews', await q<boolean>(`[...document.querySelectorAll('.spage .thm')].every(t => t.querySelector('.thm-pv').getAttribute('data-theme') === t.dataset.pick && t.querySelector('.thm-pv .tp-tb'))`)
    && J(await texts('.spage .thm:not([data-pick="cyno"]) .ts')) === J(['Light · 6 px corners', 'Dark · 6 px corners', 'Dark · 6 px corners', 'Dark · 6 px corners']));
  // a nested preview names its accent: the theme's default (the open theme here is Cyno), so Latte draws mauve and not its low-contrast base sky.
  const pvAccents = () => q<(string | null)[]>(`[...document.querySelectorAll('.spage .thm')].map(t => t.querySelector('.thm-pv').getAttribute('data-accent'))`);
  const pvIce = (key: string) => q<string>(`getComputedStyle(document.querySelector('.spage .thm[data-pick="${key}"] .thm-pv')).getPropertyValue('--c-ice').trim().toLowerCase()`);
  check('UI-app-offer-previews-accent', J(await pvAccents()) === J([null, 'mauve', 'sky', 'sky', 'sky']) && (await pvIce(CAT_KEY('latte'))) === '#8839ef' && (await pvIce(CAT_KEY('mocha'))) === '#89dceb',
    J(await pvAccents()) + ' ' + await pvIce(CAT_KEY('latte')));
  check('UI-app-density-hidden', await q<boolean>(`document.querySelector('[data-density-slab]')?.hidden === true`));

  // ---- UI-app-pick -----------------------------------------------------------------------------------------------------------------------------
  const mocha = CAT_KEY('mocha'), latte = CAT_KEY('latte');
  check('UI-app-pick', await click(h, card(mocha)) && await until(5_000, async () => (await root('data-theme')) === mocha) && (await root('data-accent')) === 'sky'
    && await until(3_000, async () => (await texts('.spage .thm.on')).length === 1 && (await q<string>(`document.querySelector('.spage .thm.on').dataset.pick`)) === mocha)
    && (await count('.spage .thm-grid .rad.on')) === 1 && (await q<boolean>(`document.querySelector('.spage .thm.on .rad').classList.contains('on')`))
    && await pagesTheme(mocha), `${await root('data-theme')} ${await root('data-accent')}`);
  check('UI-app-pick-restart', await restart() && (await root('data-theme')) === mocha && (await root('data-accent')) === 'sky' && await open()
    && (await q<string>(`document.querySelector('.spage .thm.on').dataset.pick`)) === mocha && (await count('.spage .thm-grid .rad.on')) === 1);

  // ---- UI-app-accents --------------------------------------------------------------------------------------------------------------------------
  check('UI-app-accents-mocha', (await count('.spage .acc')) === 14 && (await text1('[data-acc-slab] h4')) === 'Accent · Mocha variants' && (await q<string>(`document.querySelector('.spage .acc.on').dataset.accent`)) === 'sky'
    && (await count('.spage .acc.lc')) === 0 && !(await exists('[data-acc-lc]')));
  check('UI-app-accent-pick', await click(h, '.spage .acc[data-accent="mauve"]') && await until(5_000, async () => (await root('data-accent')) === 'mauve')
    && await until(3_000, async () => (await q<string>(`document.querySelector('.spage .acc.on')?.dataset.accent ?? ''`)) === 'mauve')
    && await until(3_000, async () => (await q<string>(`getComputedStyle(document.documentElement).getPropertyValue('--c-pal-violet').trim().toLowerCase()`)) === '#89dceb'),
  await q<string>(`getComputedStyle(document.documentElement).getPropertyValue('--c-pal-violet')`));
  // The open theme's own card shows the user's accent; the other cards keep their defaults.
  check('UI-app-previews-accent', await until(3_000, async () => J(await pvAccents()) === J([null, 'mauve', 'sky', 'sky', 'mauve'])) && (await pvIce(mocha)) === '#cba6f7' && (await pvIce(CAT_KEY('latte'))) === '#8839ef',
    J(await pvAccents()) + ' ' + await pvIce(mocha));
  // On Latte these nine are under 3:1 as text (only mauve, red, blue, maroon and teal pass on the window; maroon and teal fail the request bar)
  const LATTE_LOW = ['rosewater', 'flamingo', 'pink', 'peach', 'yellow', 'green', 'sky', 'sapphire', 'lavender'];
  check('UI-app-accents-latte', await click(h, card(latte)) && await until(5_000, async () => (await root('data-theme')) === latte && (await count('.spage .acc.lc')) === 9) && (await count('.spage .acc')) === 14
    && (await exists('[data-acc-lc]')) && J(await q<string[]>(`[...document.querySelectorAll('.spage .acc.lc')].map(a => a.dataset.accent)`)) === J(LATTE_LOW), J(await q<string[]>(`[...document.querySelectorAll('.spage .acc.lc')].map(a => a.dataset.accent)`)));
  check('UI-app-accents-cyno', await click(h, card('cyno')) && await until(5_000, async () => (await root('data-theme')) === 'cyno' && !(await exists('[data-acc-slab]'))) && (await count('.spage .acc')) === 0
    && await pagesTheme('cyno'));

  // ---- UI-app-fonts ----------------------------------------------------------------------------------------------------------------------------
  await click(h, card(mocha));
  await until(5_000, async () => (await root('data-theme')) === mocha);
  check('UI-app-fonts-rows', J(await texts('.spage [data-font-slab] .hr[data-role] .lbl')) === J(['Display', 'Body', 'Mono']) && J(await texts('.spage [data-font-slab] [data-src]')) === J(['Theme', 'Theme', 'Theme'])
    && (await q<boolean>(`document.querySelector('[data-reset]').getAttribute('aria-disabled') === 'true'`)) && (await text1('[data-fnote]')) === 'All three follow the theme.');
  check('UI-app-fonts-menu', await click(h, '.spage [data-role="display"] .sel') && await until(5_000, () => exists('.menu .mi'))
    && J(await q<string[]>(`[...document.querySelectorAll('.menu .mi')].map(m => m.querySelector('span').textContent)`)) === J(['Space Grotesk', 'Figtree', 'JetBrains Mono', 'System default'])
    && J(await q<boolean[]>(`[...document.querySelectorAll('.menu .mi')].map(m => !m.querySelector('.tag').hidden)`)) === J([false, true, false, false])
    && (await text1('.menu .mh')) === 'Display font');
  check('UI-app-fonts-menu-current', J(await q<boolean[]>(`[...document.querySelectorAll('.menu .mi')].map(m => !m.querySelector('svg').hasAttribute('hidden'))`)) === J([false, true, false, false])
    && J(await q<boolean[]>(`[...document.querySelectorAll('.menu .mi')].map(m => m.classList.contains('on'))`)) === J([false, true, false, false]));
  check('UI-app-fonts-pick', await click(h, '.menu .mi[data-act="space-grotesk"]') && await until(5_000, async () => (await root('data-font-display')) === 'space-grotesk')
    && await until(3_000, async () => (await text1('.spage [data-role="display"] [data-src]')) === 'Yours') && (await text1('.spage [data-role="body"] [data-src]')) === 'Theme'
    && (await root('data-font-body')) === null && !(await q<boolean>(`document.querySelector('[data-reset]').getAttribute('aria-disabled') === 'true'`))
    && (await text1('[data-fnote]')).startsWith('Theme suggests Display: Figtree'));
  for (const [role, key] of [['body', 'jetbrains-mono'], ['mono', 'figtree']] as const) {
    await click(h, `.spage [data-role="${role}"] .sel`);
    await until(5_000, () => exists('.menu .mi'));
    await click(h, `.menu .mi[data-act="${key}"]`);
    await until(5_000, async () => (await root(`data-font-${role}`)) === key);
  }
  check('UI-app-fonts-all-three', (await root('data-font-display')) === 'space-grotesk' && (await root('data-font-body')) === 'jetbrains-mono' && (await root('data-font-mono')) === 'figtree'
    && J(await texts('.spage [data-font-slab] [data-src]')) === J(['Yours', 'Yours', 'Yours']));
  check('UI-app-fonts-reset', await click(h, '[data-reset]') && await until(5_000, async () => (await root('data-font-display')) === null)
    && (await root('data-font-body')) === null && (await root('data-font-mono')) === null
    && await until(3_000, async () => (await q<boolean>(`document.querySelector('[data-reset]').getAttribute('aria-disabled') === 'true'`)) && (await text1('.spage [data-role="display"] [data-src]')) === 'Theme'));
  await click(h, card('cyno'));
  await until(5_000, async () => (await root('data-theme')) === 'cyno');

  // ---- UI-app-add-file: a real click, the seam answers the file -----------------------------------------------------------------------------------
  const lightFile = path.join(c.fixtures, LIGHT_ID, 'theme.json');
  const before = c.h.themes.list().map(p => p.id).sort();
  c.setPick(async () => lightFile);
  check('UI-app-add-file', await realClick('[data-focus="add"]') && await until(8_000, () => exists(`.spage [data-pkg="${LIGHT_ID}"]`)) && (await exists(card(LIGHT_KEY)))
    && (await text1('.spage [data-pkg-note] .tag')) === 'Added' && (await text1(`.spage [data-pkg="${LIGHT_ID}"] b`)) === 'Test light'
    && (await text1('.spage [data-pkg-note] .gr')) === 'Test light v1.0.0 by EVE-Cyno test: 1 theme added. Pick one above.', await text1('.spage [data-pkg-note]'));
  // The design tints the added package's row
  check('UI-app-add-file-tint', await q<boolean>(`(() => { const r = document.querySelector('.spage [data-pkg="${LIGHT_ID}"]'); return r.style.background.includes('color-mix') && getComputedStyle(r).backgroundColor !== 'rgba(0, 0, 0, 0)'; })()`));
  const withLight = c.h.themes.list().map(p => p.id).sort();
  c.setPick(async () => path.join(c.fixtures, 'dev.evecyno.test.badsyntax', 'theme.json'));
  check('UI-app-add-file-bad', await realClick('[data-focus="add"]') && await until(8_000, async () => (await text1('.spage [data-pkg-note] .tag')) === 'Not added')
    && (await text1('.spage [data-pkg-note] .gr')).includes('themes[0].roles.--c-fg') && J(c.h.themes.list().map(p => p.id).sort()) === J(withLight) && withLight.length === before.length + 1,
  await text1('.spage [data-pkg-note]'));
  check('UI-app-add-file-bad-clears', await click(h, card('cyno')) && await until(3_000, async () => (await text1('.spage [data-pkg-note] .tag')) === '' && (await text1('.spage [data-pkg-note]')).startsWith('A theme package is')));
  c.setPick(async () => null);
  check('UI-app-add-file-cancel', await realClick('[data-focus="add"]') && (await sleep(400), (await text1('.spage [data-pkg-note] .tag')) === ''));

  // ---- UI-app-details-license -------------------------------------------------------------------------------------------------------------------
  check('UI-app-details-license', await click(h, `.spage [data-pkg="${LIGHT_ID}"] .lk`) && await dlgOpen() && (await text1('.scrim .dlg h2')) === 'Test light'
    && (await text1('.scrim .dlg .lead')) === 'LICENSE from the theme package · by EVE-Cyno test · v1.0.0 · MIT'
    && (await text1('.scrim .dlg pre')).includes('MIT License') && (await text1('.scrim .dlg pre')).includes('<b>Not bold</b>') && (await count('.scrim .dlg pre b')) === 0 && (await count('.scrim .dlg b')) === 0
    && (await count('.scrim .dlg script')) === 0 && (await q<number>('window.__lic ?? 0')) === 0 && (await count('.scrim .dlg .dlg-b .hr')) === 0, await text1('.scrim .dlg .lead'));
  await click(h, '.scrim .dlg .dlg-f .btn');
  check('UI-app-details-close', await dlgGone() && (await q<boolean>(`document.activeElement?.dataset?.focus === ${J('lic-' + LIGHT_ID)}`)));
  c.setPick(async () => path.join(c.fixtures, COLLIDES_ID, 'theme.json'));
  await realClick('[data-focus="add"]');
  check('UI-app-details-refusals', await until(8_000, () => exists(`.spage [data-pkg="${COLLIDES_ID}"]`)) && (await text1('.spage [data-pkg-note] .tag')) === 'Added' && (await text1('.spage [data-pkg-note] .gr')).includes('left out')
    && await click(h, `.spage [data-pkg="${COLLIDES_ID}"] .lk`) && await dlgOpen()
    && J(await texts('.scrim .dlg .dlg-b .hr .gr')) === J(['day / clash: the accent is the same colour as the blue plugin colour']), J(await texts('.scrim .dlg .dlg-b .hr .gr')));
  await q<boolean>(`(document.querySelector('.scrim .dlg').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
  check('UI-app-details-escape', await dlgGone());

  // Many refusals scroll with the licence and never squeeze it away. The package is generated in a temp folder: 3 themes x 15 refused variants.
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-ui-thm-ref-'));
    try {
      const base = JSON.parse(fs.readFileSync(path.join(c.fixtures, COLLIDES_ID, 'theme.json'), 'utf8')) as { id: string; name: string; themes: { id: string; name: string; accents: { default: string; variants: Record<string, Record<string, string>> } }[] };
      const day = base.themes[0];
      const variants: Record<string, Record<string, string>> = { mauve: { '--c-ice': '#8839ef' } };
      for (let i = 1; i <= 15; i++) variants[`c${i}`] = { '--c-ice': '#1e66f5' };
      const MANY = 'dev.evecyno.test.manyrefusals';
      const pkg = { ...base, id: MANY, name: 'Many refusals', themes: [1, 2, 3].map(n => ({ ...day, id: `day${n}`, name: `Day ${n}`, accents: { default: 'mauve', variants } })) };
      fs.writeFileSync(path.join(tmp, 'theme.json'), J(pkg));
      fs.copyFileSync(path.join(c.fixtures, COLLIDES_ID, 'LICENSE'), path.join(tmp, 'LICENSE'));
      c.setPick(async () => path.join(tmp, 'theme.json'));
      await realClick('[data-focus="add"]');
      await until(8_000, () => exists(`.spage [data-pkg="${MANY}"]`));
      check('UI-app-refusals-many-open', await click(h, `.spage [data-pkg="${MANY}"] .lk`) && await dlgOpen() && (await count('.scrim .dlg .dlg-l .in .hr')) === 45 && (await count('.scrim .dlg .dlg-b > .hr')) === 0);
      const geo = await q<{ listH: number; preH: number }>(`({ listH: document.querySelector('.scrim .dlg .dlg-l').clientHeight, preH: document.querySelector('.scrim .dlg .dlg-l pre').offsetHeight })`);
      check('UI-app-refusals-many-licence-kept', geo.listH > 100 && geo.preH > 0, J(geo));
      // the last refusal comes into view by scrolling the list (keyboard), and the licence text is reachable too
      const lastVisible = () => q<boolean>(`(() => { const l = document.querySelector('.scrim .dlg .dlg-l'), r = [...l.querySelectorAll('.in .hr')].pop(), a = l.getBoundingClientRect(), b = r.getBoundingClientRect(); return b.top >= a.top - 1 && b.bottom <= a.bottom + 1; })()`);
      let seen = false;
      for (let i = 0; i < 80 && !seen; i++) {
        await q<boolean>(`(document.querySelector('.scrim .dlg .dlg-l').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })), true)`);
        seen = await lastVisible();
      }
      check('UI-app-refusals-many-reachable', seen);
      {
        // The scrollbar thumb drags with a real mouse (the list is moved by `.in`, not natively scrolled).
        const innerTop = () => q<number>(`(() => { const i = document.querySelector('.scrim .dlg .dlg-l .in'); return i ? parseFloat(i.style.top || '0') : NaN; })()`);
        await q<boolean>(`(document.querySelector('.scrim .dlg .dlg-l').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })), true)`);
        const t0 = await centerOf(h, '.scrim .dlg .dlg-l .thumb');
        let moved = NaN;
        if (t0) { await pointerInput.move(h, t0.x, t0.y); await pointerInput.down(h, t0.x, t0.y); await pointerInput.glide(h, t0.x, t0.y, t0.x, t0.y + 24); await pointerInput.up(h, t0.x, t0.y + 24); moved = await innerTop(); }
        check('UI-app-licence-thumb-drag', moved < 0, String(moved));
        const t1 = await centerOf(h, '.scrim .dlg .dlg-l .thumb');
        let back = NaN;
        if (t1) { await pointerInput.move(h, t1.x, t1.y); await pointerInput.down(h, t1.x, t1.y); await pointerInput.glide(h, t1.x, t1.y, t1.x, t1.y - 200); await pointerInput.up(h, t1.x, t1.y - 200); back = await innerTop(); }
        check('UI-app-licence-thumb-drag-back', back === 0, String(back));
      }
      await q<boolean>(`(document.querySelector('.scrim .dlg').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
      await dlgGone();
      await c.h.appearance.remove(MANY);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  // ---- UI-app-remove ---------------------------------------------------------------------------------------------------------------------------
  await click(h, card(LIGHT_KEY));
  await until(5_000, async () => (await root('data-theme')) === LIGHT_KEY);
  // Two quick clicks open one dialog and it stays open.
  await q<boolean>(`(() => { const b = document.querySelector('.spage [data-pkg="${LIGHT_ID}"] .btn'); b.click(); b.click(); return true; })()`);
  await sleep(1_500);
  check('UI-app-remove-double-click', (await count('.scrim .dlg')) === 1 && (await count('.scrim')) === 1 && (await text1('.scrim .dlg h2')) === 'Remove Test light?');
  await click(h, '.scrim .dlg .dlg-f .btn:not(.g)');
  await dlgGone();
  await q<boolean>(`(() => { const b = document.querySelector('.spage [data-pkg="${LIGHT_ID}"] .lk'); b.click(); b.click(); return true; })()`);
  await sleep(1_500);
  check('UI-app-licence-double-click', (await count('.scrim .dlg')) === 1 && (await count('.scrim')) === 1 && (await text1('.scrim .dlg h2')) === 'Test light');
  await click(h, '.scrim .dlg .dlg-f .btn');
  await dlgGone();
  check('UI-app-remove-ask', await click(h, `.spage [data-pkg="${LIGHT_ID}"] .btn`) && await dlgOpen() && (await text1('.scrim .dlg h2')) === 'Remove Test light?' && (await text1('.scrim .dlg .lead')).startsWith('It is the theme in use'));
  await click(h, '.scrim .dlg .dlg-f .btn:not(.g)');
  check('UI-app-remove-cancel', await dlgGone() && (await exists(`.spage [data-pkg="${LIGHT_ID}"]`)) && (await root('data-theme')) === LIGHT_KEY && c.h.themes.list().some(p => p.id === LIGHT_ID));
  // Escape closes the Remove dialog at once, inside the 500 ms in which Remove is not armed yet
  const thmEscAt = await pressEarly(h, `document.querySelector(${J(`.spage [data-pkg="${LIGHT_ID}"] .btn`)}).click()`, '.scrim .dlg .dlg-f .btn:not(.g)', `b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));`);
  check('UI-app-remove-escape-at-once', early(thmEscAt) && await dlgGone() && c.h.themes.list().some(p => p.id === LIGHT_ID) && (await root('data-theme')) === LIGHT_KEY, String(thmEscAt));
  // Remove is armed 500 ms after the dialog shows: a click, Enter or Space before that does nothing; after it the package goes
  const thmEarly = await pressEarly(h, `document.querySelector(${J(`.spage [data-pkg="${LIGHT_ID}"] .btn`)}).click()`, '.scrim .dlg .dlg-f .btn.g');
  await sleep(150);
  check('UI-app-remove-armed-early', early(thmEarly) && (await exists('.scrim .dlg')) && (await text1('.scrim .dlg h2')) === 'Remove Test light?' && c.h.themes.list().some(p => p.id === LIGHT_ID) && (await root('data-theme')) === LIGHT_KEY, String(thmEarly));
  await clickArmed(h, '.scrim .dlg .dlg-f .btn.g');
  check('UI-app-remove', await dlgGone() && await until(5_000, async () => !(await exists(`.spage [data-pkg="${LIGHT_ID}"]`))) && !(await exists(card(LIGHT_KEY)))
    && await until(3_000, async () => (await q<string>(`document.querySelector('.spage .thm.on')?.dataset.pick ?? ''`)) === 'cyno') && (await count('.spage .thm-grid .rad.on')) === 1
    && await until(3_000, () => pagesTheme('cyno')) && !c.h.themes.list().some(p => p.id === LIGHT_ID), await root('data-theme') ?? '');
  await c.h.appearance.remove(COLLIDES_ID);

  // ---- UI-app-fallback: the chosen theme's package is gone at the next start ---------------------------------------------------------------------------
  c.setPick(async () => lightFile);
  await realClick('[data-focus="add"]');
  await until(8_000, () => exists(card(LIGHT_KEY)));
  await click(h, card(LIGHT_KEY));
  await until(5_000, async () => (await root('data-theme')) === LIGHT_KEY);
  fs.rmSync(path.join(c.themesDir, LIGHT_ID), { recursive: true, force: true });
  check('UI-app-fallback', await restart() && await open() && (await root('data-theme')) === 'cyno' && (await q<string>(`document.querySelector('.spage .thm.on')?.dataset.pick ?? ''`)) === 'cyno'
    && (await exists('.spage .note[data-note="fallback"]')) && (await text1('.spage .note[data-note="fallback"] span')).startsWith('The theme you chose is not available') && !(await exists('.spage .note[data-note="locked"]')));
  fs.cpSync(path.join(c.fixtures, LIGHT_ID), path.join(c.themesDir, LIGHT_ID), { recursive: true });
  check('UI-app-fallback-restored', await restart() && await open() && (await root('data-theme')) === LIGHT_KEY && !(await exists('.spage .note[data-note="fallback"]'))
    && (await q<string>(`document.querySelector('.spage .thm.on')?.dataset.pick ?? ''`)) === LIGHT_KEY);
  await c.h.appearance.remove(LIGHT_ID);
  await c.h.appearance.set({ theme: 'cyno' });
  await sleep(200);

  // ---- The host refuses the state-changing calls from a pop-out ------------------------------------------------------------------------------
  {
    const pop = c.pages()[1];
    if (pop) {
      // with a user gesture: only the main-window guard can refuse these (without one, the gesture check would refuse addFile too)
      const code = async (m: string, p: unknown) => pop.executeJavaScript(`window.evecyno.call(${J(m)}, ${J(p)}).then(() => 'ok', e => e && e.code)`, true) as Promise<string>;
      const gesture = await pop.executeJavaScript('navigator.userActivation.isActive', true) as boolean;
      const codes = [await code('appearance.addFile', {}), await code('appearance.addBundled', { id: CAT }), await code('appearance.remove', { id: CAT })];
      check('UI-app-main-only', gesture === true && codes.every(x => x === 'not_permitted'), J([gesture, ...codes]));
    } else check('UI-app-main-only', false, 'no pop-out page');
  }

  // ---- a full list (16 packages) has copy of its own; a package with no usable theme is listed, with Licence and Remove, and no group ---------------
  {
    const clone = (n: number) => { const j = JSON.parse(fs.readFileSync(lightFile, 'utf8')) as Record<string, unknown>; return Buffer.from(J({ ...j, id: `dev.evecyno.test.fill${n}`, name: `Fill ${n}` })); };
    const fill = 16 - c.h.themes.list().length; // the bundled package counts
    for (let n = 0; n < fill; n++) await c.h.themes.addBytes(clone(n), null);
    await leave();
    await open();
    c.setPick(async () => lightFile);
    await realClick('[data-focus="add"]');
    check('UI-app-too-large', await until(8_000, async () => (await text1('.spage [data-pkg-note] .tag')) === 'Not added') && (await text1('.spage [data-pkg-note] .gr')) === 'EVE-Cyno holds at most 16 theme packages. Remove one first.'
      && (await count('.spage [data-pkg]')) === 16, await text1('.spage [data-pkg-note]'));
    // the bundled offer answers the same: turn the bundled package off (its offer row shows), top the list up to 16 added packages, press Add
    if (c.h.themes.list().some(p => p.id === CAT)) await c.h.appearance.remove(CAT);
    for (let n = fill; c.h.themes.list().length < 16; n++) await c.h.themes.addBytes(clone(n), null);
    await leave();
    await open();
    check('UI-app-too-large-offer', await until(5_000, () => exists('[data-offer] .btn')) && await click(h, '[data-offer] .btn')
      && await until(8_000, async () => (await text1('.spage [data-pkg-note] .tag')) === 'Not added') && (await text1('.spage [data-pkg-note] .gr')) === 'EVE-Cyno holds at most 16 theme packages. Remove one first.'
      && (await exists('[data-offer]')), await text1('.spage [data-pkg-note]'));
    for (const p of c.h.themes.list().filter(p => p.id.startsWith('dev.evecyno.test.fill'))) await c.h.appearance.remove(p.id);
    // a package whose only theme the rules refuse: written by hand into the folder, as an update of the rules would leave it
    const LOW = 'dev.evecyno.test.lowbase';
    const lowJson = JSON.parse(fs.readFileSync(path.join(c.fixtures, LOW, 'theme.json'), 'utf8')) as { themes: unknown[] };
    fs.mkdirSync(path.join(c.themesDir, LOW), { recursive: true });
    fs.writeFileSync(path.join(c.themesDir, LOW, 'theme.json'), J({ ...lowJson, themes: [lowJson.themes[1]] }));
    if (fs.existsSync(path.join(c.fixtures, LOW, 'LICENSE'))) fs.copyFileSync(path.join(c.fixtures, LOW, 'LICENSE'), path.join(c.themesDir, LOW, 'LICENSE'));
    check('UI-app-zero-theme-restart', await restart() && await open());
    check('UI-app-zero-theme', await until(5_000, () => exists(`.spage [data-pkg="${LOW}"]`)) && (await text1(`.spage [data-pkg="${LOW}"] .sub`)) === 'by EVE-Cyno test · v1.0.0 · 0 themes'
      && (await exists(`.spage [data-pkg="${LOW}"] .lk`)) && (await exists(`.spage [data-pkg="${LOW}"] .btn`)) && !(await texts('.spage .thm-gh b')).includes('Low base') && (await count(`.spage .thm[data-pick^="pkg:${LOW}/"]`)) === 0, await text1(`.spage [data-pkg="${LOW}"]`));
    check('UI-app-zero-theme-licence', await click(h, `.spage [data-pkg="${LOW}"] .lk`) && await dlgOpen() && (await count('.scrim .dlg .dlg-l .in .hr')) >= 1, J(await texts('.scrim .dlg .dlg-l .in .hr .gr')));
    await q<boolean>(`(document.querySelector('.scrim .dlg').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
    await dlgGone();
    await click(h, `.spage [data-pkg="${LOW}"] .btn`);
    await dlgOpen();
    await clickArmed(h, '.scrim .dlg .dlg-f .btn.g');
    check('UI-app-zero-theme-remove', await dlgGone() && await until(5_000, async () => !(await exists(`.spage [data-pkg="${LOW}"]`))) && !fs.existsSync(path.join(c.themesDir, LOW)));
  }

  // ---- UI-cursor and UI-app-readonly -----------------------------------------------------------------------------------------------------------
  if (!c.h.themes.list().some(p => p.id === CAT)) c.h.appearance.addBundled(CAT);
  c.h.appearance.set({ theme: mocha });
  await leave();
  await open();
  { const r = await q<CursorReport>(cursorJs(['.snav .si', '.spage .thm', '.spage .acc', '.spage .sel', '.spage .lk', '.spage .btn'])); check('UI-cursor', cursorOk(r), J(r)); }
  const store = (c.h.appearance as unknown as { store: { readOnly: boolean } }).store;
  // a switch and a remove the host refuses show on the result line (the page still thinks the profile is live: the lock came after it drew)
  store.readOnly = true;
  try {
    await click(h, card(latte));
    check('UI-app-set-fails', await until(5_000, async () => (await text1('.spage [data-pkg-note] .tag')) === 'Not changed') && (await text1('.spage [data-pkg-note] .gr')) === 'The change was not saved: another program holds appearance.json.'
      && (await root('data-theme')) === mocha, await text1('.spage [data-pkg-note]'));
  } finally { store.readOnly = false; }
  await leave();
  await open();
  store.readOnly = true;
  try {
    await click(h, `.spage [data-pkg="${CAT}"] .btn`);
    await dlgOpen();
    await clickArmed(h, '.scrim .dlg .dlg-f .btn.g');
    check('UI-app-remove-fails', await dlgGone() && await until(5_000, async () => (await text1('.spage [data-pkg-note] .tag')) === 'Not removed') && (await text1('.spage [data-pkg-note] .gr')) === 'The change was not saved: another program holds appearance.json.'
      && c.h.themes.list().some(p => p.id === CAT), await text1('.spage [data-pkg-note]'));
  } finally { store.readOnly = false; }
  // a remove of an ADDED package that fails (a busy folder; here the folder cannot be renamed) names the package's files, not appearance.json
  {
    await c.h.themes.addBytes(fs.readFileSync(lightFile), null);
    await leave();
    await open();
    const dir = c.themesDir;
    const mode = fs.statSync(dir).mode & 0o777;
    fs.chmodSync(dir, 0o555);
    try {
      const refused = (() => { try { fs.mkdirSync(path.join(dir, '.probe')); fs.rmdirSync(path.join(dir, '.probe')); return false; } catch { return true; } })();
      if (refused) {
        await click(h, `.spage [data-pkg="${LIGHT_ID}"] .btn`);
        await dlgOpen();
        await clickArmed(h, '.scrim .dlg .dlg-f .btn.g');
        check('UI-app-remove-fails-added', await dlgGone() && await until(5_000, async () => (await text1('.spage [data-pkg-note] .tag')) === 'Not removed')
          && (await text1('.spage [data-pkg-note] .gr')) === 'The theme package could not be removed: a program may be using a file in its folder.'
          && c.h.themes.list().some(p => p.id === LIGHT_ID) && fs.existsSync(path.join(dir, LIGHT_ID)), await text1('.spage [data-pkg-note]'));
      } else console.log('SKIP UI-app-remove-fails-added: the folder stays writable (running as root)');
    } finally { fs.chmodSync(dir, mode); }
    // The other failure of a remove, a settings file that cannot be saved, blames the settings and leaves the package alone
    {
      const st = (c.h.appearance as unknown as { store: { forgetPackage: (...a: unknown[]) => void } }).store;
      const real = st.forgetPackage.bind(st);
      st.forgetPackage = () => { throw Object.assign(new Error(SAVE_FAILED_MESSAGE), { code: 'unavailable' }); };
      try {
        await leave();
        await open();
        await click(h, `.spage [data-pkg="${LIGHT_ID}"] .btn`);
        await dlgOpen();
        await clickArmed(h, '.scrim .dlg .dlg-f .btn.g');
        check('UI-app-remove-fails-save-added', await dlgGone() && await until(5_000, async () => (await text1('.spage [data-pkg-note] .tag')) === 'Not removed')
          && (await text1('.spage [data-pkg-note] .gr')) === 'The change was not saved: another program holds appearance.json.' && c.h.themes.list().some(p => p.id === LIGHT_ID), await text1('.spage [data-pkg-note]'));
      } finally { st.forgetPackage = real; }
    }
    await c.h.appearance.remove(LIGHT_ID);
  }
  await leave();
  await open();
  store.readOnly = true;
  try {
    await leave();
    check('UI-app-readonly', await open() && (await exists('.spage .note[data-note="locked"]'))
      && (await text1('.spage .note[data-note="locked"] span')).startsWith('Appearance settings cannot be changed: another program holds appearance.json')
      && !(await text1('.spage .note[data-note="locked"] span')).includes('window')
      && (await q<boolean>(`[...document.querySelectorAll('.spage .thm, .spage .acc, .spage .sel, .spage [data-focus="add"], .spage [data-pkg] .btn')].every(e => e.getAttribute('aria-disabled') === 'true' && e.classList.contains('dis'))`))
      && (await q<boolean>(`document.querySelector('[data-reset]').getAttribute('aria-disabled') === 'true'`)));
    const before2 = await root('data-theme');
    await click(h, card('cyno'));
    await click(h, '.spage .acc[data-accent="red"]');
    await sleep(400);
    check('UI-app-readonly-inert', (await root('data-theme')) === before2 && c.h.appearance.effective().key === before2 && !(await exists('.menu')));
    { const r = await q<CursorReport>(cursorJs(['.snav .si'])); check('UI-cursor-disabled', cursorOk(r, true), J(r)); }
  } finally { store.readOnly = false; }
  await leave();
  check('UI-app-readonly-unlocked', await open() && !(await exists('.spage .note[data-note="locked"]')) && !(await q<boolean>(`document.querySelector('.spage .thm').getAttribute('aria-disabled') === 'true'`)));

  // ---- leave the profile as the later checks expect it -----------------------------------------------------------------------------------------
  for (const p of c.h.themes.list()) await c.h.appearance.remove(p.id);
  await c.h.appearance.set({ theme: 'cyno' });
  await leave();
}
