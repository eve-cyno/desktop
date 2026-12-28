// --test=ui-home (test builds only): the home page of the main window (plugin icons and the cursor map; the scrolling, the
// rail "More" menu and tile reordering extend it). The product starts on the test seams with temp copies of fixture `ui` under fake names:
// twelve with assorted icons (one unknown), and the seven of the design's tiles (Intel, Fleets, Abyss, Multi-client, JF Transport, AI Chat,
// Fitting) in design order. Nothing here prints a character name or id.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { FIXTURE, booted, centerOf, clearWindowSpots, click as clickIn, crashPlugin, frameState, framesRunning, loaded, mouse, page, reporter, until } from './testmode-ui';
import { screen } from 'electron';
import type { StartProduct } from './testmode-tray';
import type { ViewState } from '../shared/hostui';
import { CARD_OVERFLOW } from './testmode-overflow';
import { allowAll, copyPlugin, done } from './testmodes';

const onPrimary = <T extends { x: number; y: number }>(b: T): T => { const wa = screen.getPrimaryDisplay().workArea; return { ...b, x: wa.x + b.x, y: wa.y + b.y }; }; // spots on the primary display, not the empty corner of a multi-monitor desktop
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

type Fx = { id: string; name: string; icon?: string; color: string };
/** The many-plugin set: `starmap` is not a host icon (the generic one shows), the rest cover the new names. */
export const MANY: Fx[] = [
  { id: 'dev.evecyno.test.home-starmap', name: 'Starmap Notes', icon: 'starmap', color: '#ff7aa8' },
  { id: 'dev.evecyno.test.home-ledger', name: 'Mining Ledger', icon: 'asteroid', color: '#7d8bff' },
  { id: 'dev.evecyno.test.home-planner', name: 'PI Planner', icon: 'planet', color: '#cbb94c' },
  { id: 'dev.evecyno.test.home-works', name: 'Works Board', icon: 'factory', color: '#5fd0a8' },
  { id: 'dev.evecyno.test.home-compass', name: 'Route Compass', icon: 'compass', color: '#b6d957' },
  { id: 'dev.evecyno.test.home-notebook', name: 'Field Notebook', icon: 'book', color: '#e07ad0' },
  { id: 'dev.evecyno.test.home-timer', name: 'Cooldown Timer', icon: 'clock', color: '#bc98f9' },
  { id: 'dev.evecyno.test.home-crates', name: 'Crate Counter', icon: 'box', color: '#ff8c3d' },
  { id: 'dev.evecyno.test.home-scanner', name: 'Probe Scanner', icon: 'satellite', color: '#7d8bff' },
  { id: 'dev.evecyno.test.home-launch', name: 'Launch Pad', icon: 'rocket', color: '#5fd0a8' },
  { id: 'dev.evecyno.test.home-tools', name: 'Fit Tools', icon: 'wrench', color: '#cbb94c' },
  { id: 'dev.evecyno.test.home-stats', name: 'Stat Charts', icon: 'chart', color: '#b6d957' },
];
/** The design's seven tiles, in design order. */
export const BOARD: Fx[] = [
  { id: 'dev.evecyno.test.ro-intel', name: 'Intel', icon: 'radar', color: '#ff8c3d' },
  { id: 'dev.evecyno.test.ro-fleets', name: 'Fleets', icon: 'flag', color: '#7d8bff' },
  { id: 'dev.evecyno.test.ro-abyss', name: 'Abyss', icon: 'vortex', color: '#5fd0a8' },
  { id: 'dev.evecyno.test.ro-multi', name: 'Multi-client', icon: 'grid', color: '#b6d957' },
  { id: 'dev.evecyno.test.ro-jf', name: 'JF Transport', icon: 'truck', color: '#e07ad0' },
  { id: 'dev.evecyno.test.ro-ai', name: 'AI Chat', icon: 'spark', color: '#bc98f9' },
  { id: 'dev.evecyno.test.ro-fit', name: 'Fitting', icon: 'cpu', color: '#cbb94c' },
];

/** A temp installed copy of fixture `ui` under a new id, name, icon and colour; returns the directory that holds it (a plugin root). */
export function copyFixture(f: Fx): string {
  const dst = copyPlugin(FIXTURE, f.id);
  const file = path.join(dst, 'plugin.json');
  const m = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  m.name = f.name;
  m.color = f.color;
  if (f.icon) m.icon = f.icon; else delete m.icon;
  fs.writeFileSync(file, JSON.stringify(m, null, 2));
  return path.dirname(dst);
}

export async function runUiHomeTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const report = reporter(failed);
  const check = (name: string, ok: boolean, extra = ''): void => report(name, ok, extra);
  const timer = setTimeout(() => done(false, 'timeout'), 300_000);
  try {
    clearWindowSpots();
    const roots = [...BOARD, ...MANY].map(copyFixture);
    const h = await start({ hidden: false, dirs: roots, prompter: allowAll() });
    const J = JSON.stringify;
    const click = (sel: string) => clickIn(h, sel);
    const q = <T>(js: string) => page<T>(h, js);
    h.host.prefs.setOrder([...BOARD.map(f => f.id), MANY[0].id]); // the test profile outlives a run: the design's order first (so the seven keep their ordinals), then Starmap Notes (8th, on the rail at 1280x900), then the others
    h.main()!.setBounds(onPrimary({ x: 100, y: 100, width: 1280, height: 900 }));

    check('UI-load', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)));
    for (const f of [...BOARD, ...MANY]) await h.host.registry.setEnabled(f.id, true); // the test profile outlives a run (and a run that stopped midway left plugins switched off)
    const total = BOARD.length + MANY.length;
    check('UI-home-many', await until(20_000, async () => (await q<number>(`document.querySelectorAll('.tile[data-id]').length`)) === total), String(await q<number>(`document.querySelectorAll('.tile[data-id]').length`)));
    // UI-tile-body: no tile has an empty body. A plugin that has no summary yet gets the host's placeholder in the body's own `.tt`; a plugin's own empty state is kept.
    check('UI-tile-body-all', await q<boolean>(`[...document.querySelectorAll('.tile[data-id]')].every(t => !!t.querySelector('.skel') || (t.querySelector('.tt')?.textContent ?? '').trim() !== '' || (t.querySelector('.tl')?.textContent ?? '').trim() !== '')`));
    const bodyOf = (item: string) => q<{ tt: string; tl: number; sev: boolean; asof: boolean; last: boolean }>(`import('./js/home.js').then(m => { const t = m.buildTile(Object.assign({ id: 'x.y', name: 'X', version: '1', colorClass: 'c-intel', icon: 'plugin', popped: false, permCount: 0, muted: false, canNotify: false }, ${item}), { open() {} }); return { tt: t.querySelector('.tt')?.textContent ?? null, tl: t.querySelectorAll('.tl li').length, sev: !!t.querySelector('.skel'), asof: !!t.querySelector('.asof'), last: !!t.querySelector('.sev') }; })`);
    const states = ['running', 'suspended', 'stopped', 'crashed', 'disabled', 'needsConsent', 'revoked'];
    const texts = new Set<string>();
    let allShow = true;
    for (const st of states) { const b = await bodyOf(`{ state: '${st}' }`); allShow = allShow && !!b.tt && b.tt.trim() !== ''; if (b.tt) texts.add(b.tt); }
    // one line, not cut: no placeholder tile in the grid (seven or more tiles) shows an ellipsis
    check('UI-tile-body-fits', await q<boolean>(`import('./js/home.js').then(m => { const ph = new Set(Object.values(m.PLACEHOLDERS)); const tt = [...document.querySelectorAll('.tile[data-id] .tt')].filter(e => ph.has(e.textContent.trim())); return tt.every(e => e.scrollWidth <= e.clientWidth) && [...ph].every(t => t.length <= 24); })`));
    check('UI-tile-body-states', allShow && texts.size >= 5, J([...texts]));
    check('UI-tile-body-popped', ((await bodyOf(`{ state: 'running', popped: true }`)).tt ?? '').includes('own window'));
    check('UI-tile-body-starting', (await bodyOf(`{ state: 'starting' }`)).sev);
    const own = await bodyOf(`{ state: 'running', tile: { title: 'Nothing open', lines: [], severity: 'normal', asOf: '2026-11-01T10:00:00Z' } }`);
    check('UI-tile-body-own-empty-kept', own.tt === 'Nothing open' && own.tl === 0, J(own));
    const bare = await bodyOf(`{ state: 'running', tile: { title: '', lines: [], severity: 'normal', asOf: '2026-11-01T10:00:00Z' } }`);
    check('UI-tile-body-empty-summary', !!bare.tt && bare.tt.trim() !== '' && bare.tt !== 'Nothing open', J(bare));
    // a summary with no title and no lines is no summary: no age either (a plugin clears its tile with {lines: []}); a summary with content keeps its age
    check('UI-tile-empty-summary-no-age', !bare.asof && own.asof, J({ bare, own }));
    // a disabled tile holding an empty summary shows no "Last: <severity>" without an age; one with content keeps both
    const offEmpty = await bodyOf(`{ state: 'disabled', tile: { title: '', lines: [], severity: 'normal', asOf: '2026-11-01T10:00:00Z' } }`);
    const offFull = await bodyOf(`{ state: 'disabled', tile: { title: 'X', lines: ['y'], severity: 'normal', asOf: '2026-11-01T10:00:00Z' } }`);
    const revEmpty = await bodyOf(`{ state: 'revoked', tile: { title: '', lines: [], severity: 'normal', asOf: '2026-11-01T10:00:00Z' } }`);
    const revFull = await bodyOf(`{ state: 'revoked', tile: { title: 'X', lines: ['y'], severity: 'normal', asOf: '2026-11-01T10:00:00Z' } }`);
    check('UI-tile-empty-summary-no-last', !offEmpty.last && !offEmpty.asof && offFull.last && !revEmpty.last && !revEmpty.asof && revFull.last, J({ offEmpty, offFull, revEmpty, revFull }));
    const star = MANY[0].id;
    // A synthetic `market.changed` (the page believes the host): a verified list held (visible) or none. The Update buttons follow `gate`.
    const MV = (visible: boolean, gate = visible ? 'open' : 'none') => ({
      visible, gate, checksOn: true, categories: [], cards: [],
      state: visible ? { phase: 'ok', held: { generated: '2026-10-01T00:00:00Z', expires: '2026-12-01T00:00:00Z', verifiedAt: 1 }, checkedAt: 1 } : { phase: 'idle', held: null },
    }) as never;
    const setMarket = (visible: boolean, gate?: string): void => h.server.emit('market.changed', MV(visible, gate), 'main');
    const gq = <T>(js: string): Promise<T> => { const w = h.mainWindow.hostView()?.webContents; return w ? w.executeJavaScript(js, true) as Promise<T> : Promise.reject(new Error('no host page')); }; // with a user activation: a real click
    const addTile = `document.querySelector('.tscroll .tile.add')`;
    const entryShown = (sel: string) => `(() => { const e = document.querySelector(${J(sel)}); return !!e && !e.hidden && e.getBoundingClientRect().width > 0; })()`;
    // UI-entry-hidden: before any verified list every entry point is out of sight and takes no room.
    check('UI-entry-hidden', await q<boolean>(`[${addTile}, document.querySelector('.top .ib[title="Marketplace"]'), document.querySelector('.rail .ri.host[title="Marketplace"]')].every(e => !!e && e.hidden && e.getBoundingClientRect().width === 0)`));
    const useOf = (sel: string) => q<string | null>(`document.querySelector(${J(sel)})?.getAttribute('href') ?? null`);

    // ---- UI-icon-places: an unknown manifest icon reads #i-plugin on the tile, the rail and the full view header; known names read their own ------------------------
    check('UI-icon-places-tile', (await useOf(`.tile[data-id="${star}"] .ti use`)) === '#i-plugin');
    check('UI-icon-places-rail', (await useOf(`.rail .ri[data-id="${star}"] use`)) === '#i-plugin', J(await q(`[...document.querySelectorAll('.rail .ri')].length`)));
    check('UI-icon-known-tiles', J(await q(`[...document.querySelectorAll('.tile[data-id] .ti use')].map(u => u.getAttribute('href'))`).then(v => (v as string[]).filter(x => x !== '#i-plugin').sort()))
      === J([...BOARD, ...MANY].filter(f => f.icon !== 'starmap').map(f => `#i-${f.icon}`).sort()));
    check('UI-icon-places-header', await q<boolean>(`(() => { const t = document.querySelector('.tile[data-id="${star}"]'); if (!t) return false; t.click(); return true; })()`)
      && await until(8_000, () => q<boolean>(`!!document.querySelector('.fh .pd + svg use')`)));
    check('UI-icon-header-href', (await useOf('.fh .pd + svg use')) === '#i-plugin');
    check('UI-icon-header-colour', await q<boolean>(`(() => { const fh = document.querySelector('.fh'), svg = fh.querySelector('.pd + svg');
      const probe = document.createElement('i'); probe.setAttribute('data-repo-only', 'true'); probe.style.color = 'var(--pc)'; fh.append(probe);
      const want = getComputedStyle(probe).color; probe.remove(); const got = getComputedStyle(svg).color; return want !== '' && want === got && want !== getComputedStyle(fh.querySelector('.pname')).color; })()`),
      await q<string>(`getComputedStyle(document.querySelector('.fh .pd + svg')).color`));
    await q(`document.querySelector('.fh .btn')?.click(); true`);
    await until(5_000, () => q<boolean>(`!document.querySelector('.fh')`));

    // ---- UI-cursor-table: one sample per row; classes no page has yet are test-injected elements (a scratch node, removed after) -------------------------------
    const table = await q<Record<string, string>>(`(() => {
      const d = document, cur = e => getComputedStyle(e).cursor, out = {};
      const box = d.createElement('div'); box.setAttribute('data-repo-only', 'true'); d.body.append(box);
      const mk = (tag, cls, attrs = {}, parent = box) => { const e = d.createElement(tag); if (cls) e.className = cls; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent.append(e); return e; };
      const pointer = {
        btn: mk('div', 'btn'), ib: mk('div', 'ib'), qa: mk('div', 'qa'), ri: mk('div', 'ri'), chip: mk('div', 'chip'), si: mk('div', 'si', {}, mk('div', 'snav')),
        tab: mk('span', '', {}, mk('div', 'stabs')), mi: mk('div', 'mi'), pr: mk('div', 'pr', {}, mk('div', 'pal')), lk: mk('div', 'lk'), lnk: mk('div', 'lnk'),
        a: mk('a', '', { href: '#x' }), tog: mk('div', 'tog'), rad: mk('div', 'rad'), opt: mk('div', 'opt'), role: mk('div', '', { role: 'button' }),
        check: mk('div', '', { role: 'checkbox' }), button: mk('button'), tbb: mk('div', 'tb-b', {}, mk('div', 'tb')),
      };
      for (const [k, e] of Object.entries(pointer)) out['pointer ' + k] = cur(e);
      out['tile'] = cur(mk('div', 'tile'));
      out['grab .tgrip'] = cur(mk('div', 'tgrip'));
      const drag = mk('div', 'btn');
      d.documentElement.setAttribute('data-tile-drag', ''); out['grabbing html'] = cur(d.documentElement); out['grabbing child'] = cur(drag); out['grabbing tile'] = cur(mk('div', 'tile'));
      d.documentElement.removeAttribute('data-tile-drag'); out['after drag'] = cur(drag);
      out['not-allowed .btn.dis'] = cur(mk('div', 'btn dis')); out['not-allowed .opt.dis'] = cur(mk('div', 'opt dis')); out['not-allowed .dis'] = cur(mk('div', 'dis'));
      out['not-allowed [disabled]'] = cur(mk('button', '', { disabled: '' })); out['not-allowed [aria-disabled]'] = cur(mk('div', '', { 'aria-disabled': 'true' }));
      out['text input'] = cur(mk('input')); out['text textarea'] = cur(mk('textarea')); out['text .inp'] = cur(mk('div', 'inp'));
      out['text contenteditable'] = cur(mk('div', '', { contenteditable: 'true' })); out['static p'] = cur(mk('p'));
      out['tile.dis body'] = cur(mk('div', 'tile dis')); out['tile.consent body'] = cur(mk('div', 'tile consent'));
      const cons = mk('div', 'tile consent'); out['tile.consent Review'] = cur(mk('span', 'btn sm g', {}, mk('div', 'sbox', {}, cons)));
      out['main empty'] = cur(d.querySelector('.main'));
      box.remove(); return out; })()`);
    const bad = Object.entries(table).filter(([k, v]) => {
      if (k.startsWith('pointer ') || k === 'tile' || k === 'tile.consent Review') return v !== 'pointer';
      if (k === 'grab .tgrip') return v !== 'grab';
      if (k.startsWith('grabbing')) return v !== 'grabbing';
      if (k === 'after drag') return v !== 'pointer';
      if (k.startsWith('not-allowed')) return v !== 'not-allowed';
      if (k.startsWith('text ')) return v !== 'text';
      if (k === 'tile.consent body') return v !== 'default';
      return v !== 'default'; // a disabled tile's body, an empty .main area and static text: the system arrow (glue sets `cursor: default` on :root)
    }).map(([k, v]) => `${k}=${v}`);
    check('UI-cursor-table', bad.length === 0 && Object.keys(table).length === 39, bad.join(' ') || String(Object.keys(table).length));

    // ---- the grid scrolls under its header  ----------------------------------------------------------------------------------------------------
    const winMode = () => q<string>(`document.querySelector('.win').dataset.mode`);
    const sizeTo = async (width: number, height: number, mode: string): Promise<boolean> => {
      h.main()!.setBounds(onPrimary({ x: 100, y: 100, width, height }));
      return until(10_000, async () => (await winMode()) === mode && (await q<boolean>(`!!document.querySelector('.main .tscroll .tiles')`)));
    };
    // A scroll event is dispatched in the next rendered frame, before that frame's requestAnimationFrame callbacks: the scroll waits for one (2 s at
    // most, so a page that renders no frame falls through to the check, which then fails on its own terms).
    const scrollTo = async (top: number | 'end'): Promise<void> => {
      await q(`new Promise(r => { const t = document.querySelector('.main .tscroll'); t.scrollTop = ${top === 'end' ? 't.scrollHeight' : top}; requestAnimationFrame(() => r(true)); setTimeout(() => r(false), 2000); })`);
      await sleep(120);
    };
    check('UI-scroll-size', await sizeTo(1280, 800, 'g3'));
    {
      const g = await q<{ cls: string; tilesCls: string; over: boolean; style: string | null; phTop: number }>(`(() => { const t = document.querySelector('.main .tscroll'), g = t.querySelector(':scope > .tiles');
        return { cls: t.className, tilesCls: g.className, over: t.scrollHeight > t.clientHeight, style: g.getAttribute('style'), phTop: document.querySelector('.main > .mo-page > .ph').getBoundingClientRect().top }; })()`);
      check('UI-scroll-ph-padding', await q<string>(`getComputedStyle(document.querySelector('.main > .mo-page > .ph')).paddingBottom`) === '12px' && await q<string>(`document.querySelector('.main > .mo-page > .ph').getAttribute('style')`) === 'padding-bottom:12px'); // Scrolling the grid
      check('UI-scroll-grid', g.cls.split(' ').includes('tscroll') && g.cls.split(' ').includes('scroll') && g.tilesCls.startsWith('tiles g3') && g.over && g.style === null, J(g));
      check('UI-scroll-no-sc-at-top', !g.cls.split(' ').includes('sc'));
      await framesRunning(h, 'UI-scroll-sc'); // `.sc` follows the scroll event, which only a rendered frame delivers
      await scrollTo(200);
      const mid = await q<{ sc: boolean; phTop: number; top: number }>(`(() => { const t = document.querySelector('.main .tscroll'); return { sc: t.classList.contains('sc'), phTop: document.querySelector('.main > .mo-page > .ph').getBoundingClientRect().top, top: t.scrollTop }; })()`);
      const midOk = mid.sc && mid.phTop === g.phTop && mid.top > 0;
      check('UI-scroll-sc', midOk, midOk ? J(mid) : J({ ...mid, ...await frameState(h) }));
      await scrollTo(0);
      check('UI-scroll-sc-off', !(await q<boolean>(`document.querySelector('.main .tscroll').classList.contains('sc')`)));
      await scrollTo('end');
      const end = await q<{ addLast: boolean; fits: boolean; slack: number }>(`(() => { const t = document.querySelector('.main .tscroll'), g = t.querySelector(':scope > .tiles'), kids = [...g.children];
        const last = kids.filter(k => !k.hidden).pop().getBoundingClientRect(), box = t.getBoundingClientRect();
        return { addLast: kids[kids.length - 1].classList.contains('add'), fits: last.bottom <= box.bottom + 0.5 && last.top >= box.top, slack: Math.round(box.bottom - last.bottom) }; })()`);
      check('UI-scroll-end', end.addLast && end.fits && end.slack >= 10, J(end)); // "Add plugin" is the last child; it stays hidden until the marketplace, so the last drawn tile must be in full view with the grid's bottom padding
      await scrollTo(0);
    }
    check('UI-scroll-narrow-size', await sizeTo(960, 600, 'narrow'));
    {
      const n = await q<{ cls: string; over: boolean; sc: boolean }>(`(() => { const t = document.querySelector('.main .tscroll'); return { cls: t.querySelector(':scope > .tiles').className, over: t.scrollHeight > t.clientHeight, sc: t.classList.contains('sc') }; })()`);
      check('UI-scroll-ph-padding-narrow', await q<string>(`getComputedStyle(document.querySelector('.main > .mo-page > .ph.c')).paddingBottom`) === '8px' && await q<string>(`document.querySelector('.main > .mo-page > .ph.c').getAttribute('style')`) === 'padding-bottom:8px'); // The rail with many plugins
      check('UI-scroll-narrow', n.cls.startsWith('tiles g2 cmp') && n.over && !n.sc, J(n));
      await scrollTo('end');
      const end = await q<{ fits: boolean; sc: boolean }>(`(() => { const t = document.querySelector('.main .tscroll'), kids = [...t.querySelector(':scope > .tiles').children];
        const last = kids.filter(k => !k.hidden).pop().getBoundingClientRect(), box = t.getBoundingClientRect(); return { fits: last.bottom <= box.bottom + 0.5 && last.top >= box.top, sc: t.classList.contains('sc') }; })()`);
      check('UI-scroll-narrow-end', end.fits && end.sc, J(end));
      await scrollTo(0);
    }

    // ---- the expandable rail ---------------------------------------------------------------------------------------------------------------------------
    const railView = () => q<{ open: boolean; w: number; title: string; aria: string | null; use: string; name: string; last: boolean; bottom: number; names: boolean[]; heights: number[]; ariaOk: boolean; mainLeft: number }>(`(() => {
      const rail = document.querySelector('.rail'), t = rail.querySelector('.ri.rail-toggle'), items = [...rail.querySelectorAll('.ri')].filter(i => !i.hidden);
      const shown = i => { const n = i.querySelector('.rname'); return !!n && getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().width > 0 && n.textContent.trim() !== ''; };
      return { open: rail.classList.contains('open'), w: Math.round(rail.getBoundingClientRect().width), title: t.title, aria: t.getAttribute('aria-label'), use: t.querySelector('use').getAttribute('href'),
        name: t.querySelector('.rname').textContent, last: rail.lastElementChild === t, bottom: Math.round(rail.getBoundingClientRect().bottom - t.getBoundingClientRect().bottom),
        names: items.map(shown), heights: items.map(i => i.offsetHeight), ariaOk: items.every(i => i.getAttribute('aria-label') === i.title), mainLeft: Math.round(document.querySelector('.main').getBoundingClientRect().left) };
    })()`);
    const railIsOpen = () => q<boolean>(`document.querySelector('.rail').classList.contains('open')`);
    const toggleRail = async (open: boolean): Promise<boolean> => { await click('.rail .ri.rail-toggle'); return until(5_000, async () => (await railIsOpen()) === open); };
    // nothing in the main area scrolls or reaches sideways
    const sideways = () => q<string[]>(`(() => { const main = document.querySelector('.main'), bad = [];
      if (document.documentElement.scrollWidth > innerWidth) bad.push('page ' + document.documentElement.scrollWidth + '>' + innerWidth);
      for (const e of [main, ...main.querySelectorAll('*')]) if (['auto', 'scroll'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1) bad.push(e.className + ' ' + e.scrollWidth + '>' + e.clientWidth);
      const edge = main.getBoundingClientRect().right + 1;
      for (const e of main.querySelectorAll('.btn, .inp, .sel, .tile, .tog, .snav, .stabs, .fh, .ph')) { const r = e.getBoundingClientRect(); if (r.width > 0 && r.right > edge) bad.push(e.className + ' right ' + Math.round(r.right) + '>' + Math.round(edge)); }
      return bad.slice(0, 6); })()`);

    // ---- the rail's More item: twelve enabled plugins at 960x600 (the seven design plugins are switched off for the run) ----------------------------------
    for (const f of BOARD) await h.host.registry.setEnabled(f.id, false);
    const railState = () => q<{ plugins: number; more: string | null; moreUse: string | null; sepBottomOk: boolean; overlap: boolean; tall: boolean; titles: string[] }>(`(() => {
      const rail = document.querySelector('.rail'), sep = rail.querySelector('.rsep').getBoundingClientRect(), items = [...rail.querySelectorAll('.ri:not(.host)')];
      const more = items.find(i => /^\\d+ more plugins$/.test(i.title));
      const plugins = items.filter(i => i.dataset.id);
      return { plugins: plugins.length, more: more ? more.title : null, moreUse: more ? more.querySelector('use').getAttribute('href') : null,
        sepBottomOk: items.every(i => i.getBoundingClientRect().bottom <= sep.top), overlap: items.some(i => i.getBoundingClientRect().bottom > sep.top), tall: [...rail.querySelectorAll('.ri')].filter(i => !i.hidden).every(i => i.offsetHeight === 36), titles: plugins.map(i => i.title) }; })()`);
    check('UI-rail-twelve', await until(10_000, async () => (await q<number>(`document.querySelectorAll('.tile[data-id]:not(.dis)').length`)) === MANY.length) && await until(10_000, async () => (await railState()).more !== null));
    {
      const r = await railState();
      const hidden = MANY.length - r.plugins;
      check('UI-rail-more', r.plugins >= 1 && hidden >= 1 && r.more === `${hidden} more plugins` && r.moreUse === '#i-more' && !r.overlap && r.sepBottomOk && r.tall, J(r)); // an overfull rail would shrink its items (35 px), so every item keeps its 36 px
      // the More item is the last plugin slot (directly before the separator)
      check('UI-rail-more-last', await q<boolean>(`(() => { const rail = document.querySelector('.rail'), sep = rail.querySelector('.rsep'); const p = sep.previousElementSibling; return !!p && /more plugins$/.test(p.title); })()`));
      // UI-rail-fit-market: the Marketplace item takes a slot only while it is shown; the More rule counts it then, and not before.
      check('UI-rail-fit-market-hidden', r.plugins === 6 && (await q<number>(`document.querySelectorAll('.rail .ri.host[hidden]').length`)) === 1, J(r)); // hidden, the Marketplace item takes no slot
      setMarket(true);
      const fitOn = await until(8_000, async () => { const x = await railState(); return x.plugins === 5 && x.more === `${MANY.length - x.plugins} more plugins`; }); // The design draws five plugins and More with the Marketplace item in the rail
      const rOn = await railState();
      check('UI-rail-fit-market', fitOn && await q<boolean>(entryShown('.rail .ri.host[title="Marketplace"]')) && !rOn.overlap && rOn.sepBottomOk && rOn.tall, J(rOn));
      setMarket(false);
      check('UI-rail-fit-market-back', await until(8_000, async () => { const x = await railState(); return x.plugins === 6 && x.more === r.more; }) && !(await q<boolean>(entryShown('.rail .ri.host[title="Marketplace"]'))), J(await railState()));
      const n = hidden;
      check('UI-rail-more-slots', r.plugins === 5 + (await q<number>(`document.querySelectorAll('.rail .ri.host[hidden]').length`)) && n === MANY.length - r.plugins, `${r.plugins} shown ${await q<string>(`[innerHeight, document.querySelector('.rail').clientHeight, document.querySelector('.rail').scrollHeight, document.querySelector('.tb').offsetHeight, document.querySelector('.top').offsetHeight, getComputedStyle(document.querySelector('.rail')).rowGap, [...document.querySelectorAll('.rail > *')].map(e => e.className.split(' ')[0] + ':' + e.offsetHeight).join(',')].join('/')`)}`); // The design draws six plugins and More at 960x600
      {
        const closedPlugins = r.plugins;
        const opened = await toggleRail(true);
        const v = await railView(), o = await railState();
        const more = await q<{ name: string; title: string }>(`(() => { const m = document.querySelector('.rail .ri[data-more]'); return { name: m.querySelector('.rname').textContent, title: m.title }; })()`);
        check('UI-rail-open-more', opened && v.w === 200 && v.ariaOk && v.names.every(Boolean) && v.heights.every(x => x === 36) && o.plugins === closedPlugins && !o.overlap && o.sepBottomOk
          && more.name === `${hidden} more` && more.title === `${hidden} more plugins`, J({ v, o, more }));
        check('UI-rail-open-more-menu', await click('.rail .ri[title$="more plugins"]') && await until(5_000, () => q<boolean>(`!!document.querySelector('.win > .menu')`))
          && await q<boolean>(`(() => { const r = document.querySelector('.win > .menu').getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; })()`));
        await q(`document.querySelector('.main').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 })); true`);
        await until(5_000, () => q<boolean>(`!document.querySelector('.win > .menu')`));
        await toggleRail(false);
      }
      check('UI-rail-more-open', await click('.rail .ri[title$="more plugins"]') && await until(5_000, () => q<boolean>(`!!document.querySelector('.win > .menu')`)));
      const m = await q<{ head: string; names: string[]; icons: boolean; cls: string[]; scroll: boolean; mh: string }>(`(() => { const menu = document.querySelector('.win > .menu'); return { head: menu.querySelector('.mh').textContent.trim(), names: [...menu.querySelectorAll('.mi')].map(i => i.textContent.trim()),
        icons: [...menu.querySelectorAll('.mi')].every(i => i.querySelector('svg use')), cls: [...menu.querySelectorAll('.mi')].map(i => i.className), scroll: menu.classList.contains('scroll'), mh: menu.style.maxHeight }; })()`);
      const homeOrder = (await q<string[]>(`window.evecyno.call('home.list', {}).then(l => l.filter(i => i.state !== 'disabled' && i.state !== 'needsConsent').map(i => i.name))`)).slice(r.plugins);
      check('UI-rail-more-menu', m.head === 'More plugins' && J(m.names) === J(homeOrder) && m.names.length === n && m.icons && !m.scroll && m.mh === '', J(m)); // a short list has no scrollbar gutter
      const cur = await q<{ x: number; y: number }>(`(() => { const r = document.querySelector('.win > .menu').getBoundingClientRect(); return { x: r.right, y: r.bottom }; })()`);
      check('UI-rail-more-in-window', cur.x <= 960 && cur.y <= 600);
      check('UI-rail-more-pick', await click('.win > .menu .mi:last-child') && await until(8_000, () => q<boolean>(`!!document.querySelector('.fh')`)) && await q<boolean>(`!document.querySelector('.win > .menu')`));
      check('UI-rail-more-on', await until(5_000, () => q<boolean>(`document.querySelector('.rail .ri[title$="more plugins"]').classList.contains('on')`)));
      // with a plugin view open, the menu is a host-layer popup over the view's snapshot, and the view comes back on close
      { const t0 = Date.now(); const c = await click('.rail .ri[title$="more plugins"]'); const mn = c && await until(5_000, () => q<boolean>(`!!document.querySelector('.win > .menu')`)); const t1 = Date.now() - t0; const im = mn && await until(5_000, () => q<boolean>(`!!document.querySelector('.pv > img')`));
        check('UI-rail-more-over-view', c && mn && im, `click=${c} menu=${mn} img=${im} t=${t1}/${Date.now() - t0}ms ${await q<string>(`JSON.stringify({menu: !!document.querySelector('.win > .menu'), img: !!document.querySelector('.pv > img'), pv: !!document.querySelector('.pv'), on: document.querySelector('.rail .ri[title$="more plugins"]')?.className})`).catch(() => '?')}`); }
      await q(`document.querySelector('.main').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 })); true`);
      check('UI-rail-more-view-back', await until(5_000, async () => (await q<boolean>(`!document.querySelector('.win > .menu') && !document.querySelector('.pv > img')`))));
      await q(`document.querySelector('.fh .btn')?.click(); true`);
      await until(5_000, () => q<boolean>(`!document.querySelector('.fh')`));
      // a list taller than the window scrolls inside the menu (class and max-height only then)
      const big = await q<{ scroll: boolean; mh: string; fits: boolean; over: boolean }>(`import('./js/menus.js').then(async m => { const list = await window.evecyno.call('home.list', {});
        const many = Array.from({ length: 30 }, (_, i) => ({ ...list[i % list.length], id: 'x.' + i })); const opener = document.querySelector('.rail .ri[title$="more plugins"]');
        await m.openMoreMenu(many, opener, () => {}); const menu = document.querySelector('.win > .menu');
        const res = { scroll: menu.classList.contains('scroll'), mh: menu.style.maxHeight, fits: menu.getBoundingClientRect().bottom <= innerHeight, over: menu.scrollHeight > menu.clientHeight };
        document.querySelector('.main').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 })); return res; })`);
      check('UI-rail-more-menu-tall', big.scroll && big.mh !== '' && big.fits && big.over, J(big));
      await until(3_000, () => q<boolean>(`!document.querySelector('.win > .menu')`));
      // the keyboard: Tab reaches More, Enter opens the menu, Escape closes it and the focus is back on More
      const wc = h.mainWindow.hostView()!.webContents;
      const key = async (keyCode: string): Promise<void> => { wc.sendInputEvent({ type: 'keyDown', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode }); await sleep(150); };
      const onMore = () => q<boolean>(`document.activeElement === document.querySelector('.rail .ri[title$="more plugins"]')`);
      wc.focus();
      await q(`[...document.querySelectorAll('.rail .ri[data-id]')].pop().focus(); true`);
      await key('Tab');
      check('UI-rail-more-key-tab', await onMore());
      await key('Return');
      check('UI-rail-more-key-enter', await until(3_000, () => q<boolean>(`!!document.querySelector('.win > .menu')`)));
      await key('Escape');
      check('UI-rail-more-key-escape', await until(3_000, () => q<boolean>(`!document.querySelector('.win > .menu')`)) && await onMore());
      // a crashed plugin inside More lights the More item's pip (a real crash: three automatic restarts, then it sticks)
      const lastId = (await q<{ id: string }[]>(`window.evecyno.call('home.list', {}).then(l => l.filter(i => i.state !== 'disabled' && i.state !== 'needsConsent'))`)).pop()!.id;
      const states: ViewState[] = [];
      h.host.onView(e => { if (e.pluginId === lastId) states.push(e.state); });
      for (let i = 1; i <= 4; i++) { await crashPlugin(h.host, lastId, states); if (i < 4) await until(15_000, () => states[states.length - 1] === 'ready' && h.host.isReady(lastId)); }
      const pipOf = () => q<string>(`document.querySelector('.rail .ri[title$="more plugins"] .pip')?.className ?? 'none'`);
      check('UI-rail-more-pip', await until(8_000, async () => (await pipOf()) === 'pip crashed'), await pipOf());
      check('UI-rail-open-pip', await toggleRail(true) && await q<boolean>(`(() => { const m = document.querySelector('.rail .ri[data-more]'), p = m.querySelector('.pip.crashed'); if (!p) return false;
        const a = p.getBoundingClientRect(), b = m.getBoundingClientRect(); return a.width > 0 && a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom; })()`), await pipOf());
      await toggleRail(false);
      await h.host.restart(lastId);
      check('UI-rail-more-pip-gone', await until(10_000, async () => (await pipOf()) === 'none'), await pipOf());
      // a refit closes an open More menu; the focus goes back to More, or to the first rail item when More is gone
      check('UI-rail-more-stale-open', await click('.rail .ri[title$="more plugins"]') && await until(5_000, () => q<boolean>(`!!document.querySelector('.win > .menu')`)));
      await h.host.registry.setEnabled(lastId, false); // the hidden set changes
      check('UI-rail-more-stale-set', await until(5_000, () => q<boolean>(`!document.querySelector('.win > .menu')`)) && await onMore());
      await h.host.registry.setEnabled(lastId, true);
      await until(5_000, async () => (await railState()).more !== null);
      { // let the rail settle (a refit while the menu opens closes it): the same rail twice, 250 ms apart
        let prev = '';
        await until(8_000, async () => { const cur = J(await railState()); const same = cur === prev; prev = cur; if (!same) await sleep(250); return same; });
      }
      check('UI-rail-more-stale-reopen', await click('.rail .ri[title$="more plugins"]') && await until(5_000, () => q<boolean>(`!!document.querySelector('.win > .menu')`)));
      // a refit while the menu is still opening (closeMoreMenu before openMoreMenu resolves) leaves no menu behind and no stuck layer
      await key('Escape');
      await until(3_000, () => q<boolean>(`!document.querySelector('.win > .menu')`));
      check('UI-rail-more-stale-opening', await q<boolean>(`import('./js/menus.js').then(async m => { const list = await window.evecyno.call('home.list', {});
        const p = m.openMoreMenu(list.slice(0, 2), document.querySelector('.rail .ri[title$="more plugins"]'), () => {}); m.closeMoreMenu(); await p.catch(() => {});
        await new Promise(r => setTimeout(r, 300)); return !document.querySelector('.win > .menu'); })`)
        && await until(3_000, () => q<boolean>(`!document.querySelector('.pv > img')`)));
      // No plugin item left while More has the focus (one render with an empty list): the focus falls back to the Home rail item. The rail is then
      // rendered again from the real list, with actions that do what the page's do (a tile click opens the plugin).
      const gone = await q<{ ok: boolean; dbg: unknown }>(`import('./js/menus.js').then(menus => import('./js/rail.js').then(async r => {
        const list = await window.evecyno.call('home.list', {}), rail = document.querySelector('.rail');
        const acts = { open: id => { window.__stubOpen = id; document.querySelector('.tile[data-id="' + id + '"]')?.click(); }, more: (hidden, opener) => { void menus.openMoreMenu(hidden, opener, acts.open); } };
        document.querySelector('.rail .ri[title$="more plugins"]').focus();
        r.renderRail(rail, [], null, acts);
        const ok = !rail.querySelector('.ri[data-id]') && document.activeElement === rail.querySelector('.ri.host[title="Home"]');
        const dbg = { items: rail.querySelectorAll('.ri[data-id]').length, active: document.activeElement?.className + '/' + document.activeElement?.title, focused: document.hasFocus() };
        r.renderRail(rail, list, null, acts);
        return { ok, dbg }; }))`);
      check('UI-rail-more-gone-focus-home', gone.ok, J(gone.dbg));
      await until(8_000, async () => (await railState()).more !== null);
      // the rail items outlive that render: a real render (a plugin switched off and on) leaves them with the page's own actions, which open the plugin
      await q(`document.querySelectorAll('.rail .ri[data-id]').forEach(e => { e.dataset.built = 'stub'; }); true`); // these items were built under the stub's actions
      // (each step waits for the page's own render of it: Starmap Notes leaves the rail and comes back; the items that stay were built under the stub, and one of them is clicked)
      const starRail = `!!document.querySelector('.rail .ri[data-id="${MANY[0].id}"]')`;
      await h.host.registry.setEnabled(MANY[0].id, false);
      await until(8_000, () => q<boolean>(`!(${starRail})`));
      await h.host.registry.setEnabled(MANY[0].id, true);
      await until(8_000, () => q<boolean>(starRail));
      await until(8_000, async () => (await railState()).more !== null);
      // the test stub's open leaves `__stubOpen` behind (the page's never does), so a stale action set would show here
      check('UI-rail-actions-real', await click('.rail .ri[data-built="stub"]') && await until(8_000, () => q<boolean>(`!!document.querySelector('.fh')`)) && await q<boolean>(`window.__stubOpen === undefined`));
      await q(`document.querySelector('.fh .btn')?.click(); true`);
      await until(8_000, () => q<boolean>(`!document.querySelector('.fh')`));
      // More activated twice while its menu opens still leaves one open menu
      check('UI-rail-more-double-open', await q<boolean>(`import('./js/menus.js').then(async m => { const list = await window.evecyno.call('home.list', {}), more = document.querySelector('.rail .ri[title$="more plugins"]');
        await Promise.all([m.openMoreMenu(list.slice(0, 2), more, () => {}), m.openMoreMenu(list.slice(0, 2), more, () => {})]); await new Promise(r => setTimeout(r, 300));
        const n = document.querySelectorAll('.win > .menu').length; m.closeMoreMenu(); return n === 1; })`) && await until(3_000, () => q<boolean>(`!document.querySelector('.win > .menu')`)));
      await q(`document.querySelector('.rail .ri[title$="more plugins"]').focus(); true`); // the resize below takes More away while it has the focus
    }
    check('UI-rail-no-more-size', await sizeTo(1280, 800, 'g3'), `${await winMode()} ${await q<string>(`document.querySelector('.main').dataset.route + ':' + !!document.querySelector('.fh') + ':' + !!document.querySelector('.menu')`)}`);
    // waits for the page's own render of the resize (a single read raced it in full runs on 2026-11-18, laptop and PC; alone it passed)
    check('UI-rail-more-stale-resize', await until(3_000, () => q<boolean>(`!document.querySelector('.win > .menu') && !document.querySelector('.rail .ri[title$="more plugins"]') && document.activeElement === document.querySelector('.rail .ri[data-id]')`)),
      await q<string>(`'menu:' + !!document.querySelector('.win > .menu') + ' more:' + !!document.querySelector('.rail .ri[title$="more plugins"]') + ' active:' + (document.activeElement?.className ?? '') + '/' + (document.activeElement?.getAttribute('title') ?? '')`));
    check('UI-rail-no-more', await until(8_000, async () => { const r = await railState(); return r.plugins === MANY.length && r.more === null; }), J(await railState()));
    for (const f of BOARD) await h.host.registry.setEnabled(f.id, true);
    await until(8_000, async () => (await q<number>(`document.querySelectorAll('.tile[data-id]:not(.dis)').length`)) === BOARD.length + MANY.length);

    // ---- the expandable rail: state, keys, main mode, plugin view slot, host items, overflow, reload ------------------------------------------------------------------
    {
      h.host.prefs.setRailOpen(false); // the test profile outlives a run
      check('UI-rail-size', await sizeTo(1280, 800, 'g3'));
      const c = await railView();
      check('UI-rail-closed-default', !c.open && c.w === 52 && c.title === 'Expand sidebar' && c.aria === 'Expand sidebar' && c.use === '#i-chr' && c.name === 'Expand sidebar'
        && c.last && c.bottom <= 12 && c.ariaOk && c.names.every(x => !x), J(c));
      const tilesCls = () => q<string>(`document.querySelector('.main .tscroll > .tiles')?.className ?? ''`);
      check('UI-rail-closed-main-mode', (await tilesCls()).startsWith('tiles g3'), await tilesCls());
      const clicked = await toggleRail(true);
      const o = await railView();
      check('UI-rail-open-click', clicked && o.w === 200 && o.title === 'Collapse sidebar' && o.aria === 'Collapse sidebar' && o.use === '#i-chl' && o.name === 'Collapse sidebar' && o.last && o.bottom <= 12
        && o.mainLeft === c.mainLeft + 148, J(o));
      check('UI-rail-open-names', o.ariaOk && o.names.length > 4 && o.names.every(Boolean) && o.heights.every(x => x === 36), J(o));
      check('UI-rail-open-stored', await until(5_000, async () => h.host.prefs.railOpen()));
      // the window is 1280 wide (g3), but what is left beside the open rail is narrow
      check('UI-rail-open-main-mode', await until(5_000, async () => (await tilesCls()).startsWith('tiles g2 cmp')) && (await winMode()) === 'g3', `${await tilesCls()} ${await winMode()}`);
      // a long name is cut with an ellipsis, the title keeps it whole
      const long = await q<{ clipped: boolean; ell: string; w: number; h: number }>(`(() => { const i = document.querySelector('.rail .ri[data-id]'), n = i.querySelector('.rname'), was = n.textContent;
        n.textContent = 'A plugin name far too long for the sidebar to show in full';
        const out = { clipped: n.scrollWidth > n.clientWidth, ell: getComputedStyle(n).textOverflow, w: Math.round(i.getBoundingClientRect().width), h: i.offsetHeight };
        n.textContent = was; return out; })()`);
      check('UI-rail-long-name', long.clipped && long.ell === 'ellipsis' && long.w < 200 && long.h === 36, J(long));
      // the keyboard: Enter closes, Space opens, the focus stays on the toggle
      const wc = h.mainWindow.hostView()!.webContents;
      const key = async (keyCode: string): Promise<void> => { wc.sendInputEvent({ type: 'keyDown', keyCode }); if (keyCode === 'Space') wc.sendInputEvent({ type: 'char', keyCode: ' ' }); wc.sendInputEvent({ type: 'keyUp', keyCode }); await sleep(150); };
      const onToggle = () => q<boolean>(`document.activeElement === document.querySelector('.rail .ri.rail-toggle')`);
      wc.focus();
      await q(`document.querySelector('.rail .ri.rail-toggle').focus(); true`);
      await key('Return');
      check('UI-rail-key-enter', await until(5_000, async () => !(await railIsOpen())) && await onToggle() && await until(5_000, async () => !h.host.prefs.railOpen()));
      await key('Space');
      check('UI-rail-key-space', await until(5_000, railIsOpen) && await onToggle() && await until(5_000, async () => h.host.prefs.railOpen()));
      // the host items still navigate, and no page scrolls sideways
      const route = () => q<string>(`document.querySelector('.main').dataset.route ?? ''`);
      const go = async (title: string, want: string): Promise<boolean> => { await click(`.rail .ri.host[title="${title}"]`); return until(8_000, async () => (await route()).startsWith(want)); };
      check('UI-rail-open-overflow-home', (await sideways()).length === 0, J(await sideways()));
      check('UI-rail-open-nav-characters', await go('Characters', 'characters') && await railIsOpen());
      await sleep(300);
      check('UI-rail-open-overflow-characters', (await sideways()).length === 0, J(await sideways()));
      check('UI-rail-open-nav-settings', await go('Settings', 'settings:'));
      {
        const bad: string[] = [];
        const pages = await q<number>(`document.querySelectorAll('.main .snav .si, .main .stabs > *').length`);
        for (let i = 0; i < pages; i++) {
          await q(`document.querySelectorAll('.main .snav .si, .main .stabs > *')[${i}].click(); true`);
          await sleep(400);
          const b = await sideways();
          if (b.length) bad.push(`${await route()}: ${b.join('; ')}`);
        }
        check('UI-rail-open-overflow-settings', pages >= 4 && bad.length === 0, `${pages} ${J(bad)}`);
      }
      check('UI-rail-open-nav-home', await go('Home', 'home'));
      // the plugin view's slot moves with the rail
      const id = MANY[0].id;
      check('UI-rail-view-open', await click(`.tile[data-id="${id}"]`) && await until(15_000, () => Promise.resolve(h.host.isViewShown(id))));
      const boundsX = () => h.host.viewOf(id)!.getBounds();
      await sleep(500);
      const wide = boundsX();
      await toggleRail(false);
      check('UI-rail-view-slot-closed', await until(8_000, async () => boundsX().x === wide.x - 148 && boundsX().width === wide.width + 148), J({ wide, now: boundsX() }));
      await toggleRail(true);
      check('UI-rail-view-slot-open', await until(8_000, async () => J(boundsX()) === J(wide)), J({ wide, now: boundsX() }));
      check('UI-rail-view-header', (await sideways()).length === 0, J(await sideways()));
      await q(`document.querySelector('.fh .btn')?.click(); true`);
      await until(8_000, () => q<boolean>(`!document.querySelector('.fh')`));
      // after a reload the rail is open before the page says it has booted
      const dom = new Promise<void>(r => wc.once('dom-ready', () => r()));
      wc.reload();
      await dom;
      const atBoot = await q<{ w: number; early: boolean }>(`new Promise(r => { const width = () => Math.round(document.querySelector('.rail').getBoundingClientRect().width);
        if (document.body.dataset.booted === 'true') { r({ w: width(), early: false }); return; }
        const first = width();
        new MutationObserver((_, o) => { if (document.body.dataset.booted === 'true') { o.disconnect(); r({ w: first, early: true }); } }).observe(document.body, { attributes: true }); })`);
      check('UI-rail-reload-open', atBoot.early && atBoot.w === 200 && await until(15_000, () => booted(h)) && (await railView()).title === 'Collapse sidebar', J(atBoot));
      check('UI-rail-reload-main-mode', await until(8_000, async () => (await tilesCls()).startsWith('tiles g2 cmp')), await tilesCls());
      check('UI-rail-close-again', await toggleRail(false) && (await railView()).w === 52 && await until(5_000, async () => !h.host.prefs.railOpen()) && await until(5_000, async () => (await tilesCls()).startsWith('tiles g3')), await tilesCls());
    }

    // ---- rail open: no control leaves its card, at the smallest window and 1200 wide ---------------------------------------------------------------------------
    {
      h.host.prefs.setRailOpen(false);
      const route = () => q<string>(`document.querySelector('.main').dataset.route ?? ''`);
      const go = async (title: string, want: string): Promise<boolean> => { await click(`.rail .ri.host[title="${title}"]`); return until(8_000, async () => (await route()).startsWith(want)); };
      const section = async (id: string): Promise<boolean> => { const ok = await click(`.main [data-page="${id}"]`); await sleep(400); return ok; };
      const resize = async (width: number, height: number): Promise<void> => { h.main()!.setBounds(onPrimary({ x: 100, y: 100, width, height })); await sleep(700); };
      check('UI-rail-cards-open', await toggleRail(true));
      for (const [width, height] of [[960, 600], [1200, 800]] as const) {
        await resize(width, height);
        const bad: string[] = [];
        const look = async (): Promise<void> => { const b = await q<string[]>(CARD_OVERFLOW); if (b.length) bad.push(`${await route()}: ${b.join('; ')}`); };
        await go('Home', 'home'); await sleep(300); await look();
        await go('Characters', 'characters'); await sleep(300); await look();
        await go('Settings', 'settings:');
        const sections = await q<string[]>(`[...document.querySelectorAll('.main [data-page]')].filter(e => !e.hidden).map(e => e.dataset.page)`);
        for (const id of sections) { await section(id); await look(); }
        await go('Home', 'home');
        const id = MANY[0].id;
        check(`UI-rail-cards-plugin-${width}`, await click(`.tile[data-id="${id}"]`) && await until(15_000, () => Promise.resolve(h.host.isViewShown(id))));
        await look();
        await q(`document.querySelector('.fh .btn')?.click(); true`);
        await until(8_000, () => q<boolean>(`!document.querySelector('.fh')`));
        check(`UI-rail-cards-${width}`, sections.length >= 8 && bad.length === 0, `${sections.length} ${J(bad)}`);
      }

      // ---- a rail toggle that changes the main mode keeps what is typed and not saved (fake values) -----------------------------------------------------------
      await resize(1280, 800);
      check('UI-rail-typed-setup', await toggleRail(false) && await go('Settings', 'settings:') && await section('ai'));
      const typeIn = (sel: string, v: string) => q<boolean>(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      const values = (sels: string[]) => q<(string | null)[]>(`${J(sels)}.map(s => document.querySelector(s)?.value ?? null)`);
      const cross = async (open: boolean): Promise<boolean> => (await toggleRail(open)) && until(5_000, () => q<boolean>(`!!document.querySelector('.main ${open ? '.stabs' : '.snav'}')`));
      const has = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
      const keeps = async (name: string, fields: [string, string][], also: () => Promise<boolean> = () => Promise.resolve(true)): Promise<void> => {
        const sels = fields.map(f => f[0]), typed = J(fields.map(f => f[1]));
        let present = await until(5_000, () => has(sels[0]!));
        for (const [sel, v] of fields) present = (await typeIn(sel, v)) && present;
        const narrowed = await cross(true), inNarrow = J(await values(sels)) === typed, alsoNarrow = await also();
        const widened = await cross(false), inWide = J(await values(sels)) === typed, alsoWide = await also();
        const got = { present, narrowed, inNarrow, alsoNarrow, widened, inWide, alsoWide };
        check(name, Object.values(got).every(Boolean), J(got));
      };
      await click('[data-focus="new-openai-compatible"]');
      await keeps('UI-rail-typed-provider-form', [['[data-focus="name"]', 'Rail test'], ['[data-focus="url"]', 'https://rail.example/v1'], ['[data-focus="key"]', 'fake-rail-key']],
        () => q<boolean>(`document.querySelector('.spage').dataset.t === 'ai-form' && [...document.querySelectorAll('.spage > h1')].length === 1 && document.querySelector('.spage > h1').hidden
          && [...document.querySelectorAll('.spage .slab .fld')].every(f => f.style.gridTemplateColumns === (document.querySelector('.main .stabs') ? '180px minmax(0px, 1fr)' : ''))`));
      await click('[data-focus="form-back"]');
      check('UI-rail-typed-form-back', await until(5_000, () => has('[data-focus="new-openai-compatible"]')) && await q<boolean>(`!document.querySelector('.spage > h1').hidden`));
      await keeps('UI-rail-typed-data-key', [['[data-focus="dk-input"]', 'fake-data-key']]);
      const saved = await q<boolean>(`window.evecyno.call('ai.provider.save', { entry: { kind: 'anthropic', name: 'Rail prices', baseUrl: 'http://127.0.0.1:9', models: [], defaultModel: null, trusted: false }, key: null }).then(r => r.ok, () => false)`);
      check('UI-rail-typed-provider-saved', saved && await until(5_000, () => has('[data-focus="price-add"]')));
      await click('[data-focus="price-add"]');
      await keeps('UI-rail-typed-price-row', [['[data-t="ai-price-prefix"] input', 'rail-model'], ['[data-t="ai-price-in"] input', '1.25'], ['[data-t="ai-price-out"] input', '6.5']]);
      await click('[data-focus^="price-edit-"]');
      await keeps('UI-rail-typed-price-edit', [['[data-focus="price-in"]', '7.75'], ['[data-focus="price-out"]', '8.25']]);
      check('UI-rail-typed-provider-removed', await q<boolean>(`window.evecyno.call('ai.get', {}).then(v => Promise.all(v.providers.filter(p => p.name === 'Rail prices').map(p => window.evecyno.call('ai.provider.remove', { id: p.id })))).then(r => r.length === 1 && window.evecyno.call('ai.get', {}).then(v => !v.providers.some(p => p.name === 'Rail prices')))`));
      check('UI-rail-typed-hotkeys-page', await section('hotkeys'));
      await keeps('UI-rail-typed-window-class', [['[data-focus="class-input"]', 'eve-rail-test']]);
      check('UI-rail-typed-characters-page', await section('characters'));
      await click('[data-focus="newgroup"]');
      await keeps('UI-rail-typed-group-name', [['.spage input[aria-label="Group name"]', 'Rail group']]);
      check('UI-rail-typed-one-head', await section('about') && await q<boolean>(`document.querySelectorAll('.spage > h1').length === 1 && document.querySelectorAll('.spage').length === 1`));
      check('UI-rail-typed-end', await go('Home', 'home'));

      // ---- a refused home.rail keeps the rail as shown and says so in the console ------------------------------------------------------------------------------
      const prefs = h.host.prefs as unknown as { setRailOpen(open: boolean): void };
      const real = prefs.setRailOpen.bind(prefs);
      const logs: string[] = [];
      const wc3 = h.mainWindow.hostView()!.webContents;
      const onLog = (...a: unknown[]): void => { logs.push(a.map(x => (typeof x === 'string' ? x : (x as { message?: string } | null)?.message ?? '')).join(' ')); };
      wc3.on('console-message', onLog);
      prefs.setRailOpen = () => { throw new Error('refused'); };
      try {
        const opened = await toggleRail(true);
        const said = await until(5_000, async () => logs.some(l => l.includes('rail state not saved')));
        check('UI-rail-refused', opened && said && await railIsOpen() && !h.host.prefs.railOpen(), J({ opened, said }));
      } finally {
        prefs.setRailOpen = real;
        wc3.removeListener('console-message', onLog);
      }
      await toggleRail(false);
      check('UI-rail-after-refused', await until(5_000, async () => !(await railIsOpen())) && !h.host.prefs.railOpen() && await sizeTo(1280, 800, 'g3'));
    }

    // ---- the tile reorder: real mouse and key input; checks run before UI-consent-tile, which leaves a made-up home ----------------------------
    {
      const rid = (n: string): string => BOARD.find(f => f.name === n)!.id;
      const boardIds = BOARD.map(f => f.id);
      const gripC = (n: string) => centerOf(h, `.tile[data-id="${rid(n)}"] .tgrip`);
      const tileC = (n: string) => centerOf(h, `.tile[data-id="${rid(n)}"]`);
      const orderNow = () => q<string[]>(`[...document.querySelectorAll('.tile[data-id]')].map(t => t.dataset.id)`);
      const railOrder = () => q<string[]>(`[...document.querySelectorAll('.rail .ri[data-id]')].map(i => i.dataset.id)`);
      const hintTxt = () => q<string>(`document.querySelector('.main > .mo-page > .ph .hint')?.textContent ?? ''`);
      const dragging = () => q<{ slot: number; lifted: number; mark: number; attr: boolean }>(`({ slot: document.querySelectorAll('.tile.slot').length, lifted: document.querySelectorAll('.tile.lifted').length, mark: document.querySelectorAll('.dmark').length, attr: document.documentElement.hasAttribute('data-tile-drag') })`);
      const calls = { n: 0 };
      const prefs = h.host.prefs as unknown as { setOrder(ids: string[]): void };
      const setOrder = prefs.setOrder.bind(prefs);
      const refuse = { on: false };
      prefs.setOrder = (ids: string[]) => { calls.n++; if (refuse.on) throw new Error('refused'); setOrder(ids); }; // every home.reorder ends here
      const resetOrder = async (ids: string[]): Promise<boolean> => {
        setOrder(ids);
        return until(8_000, async () => { const o = await orderNow(); return ids.every((x, i) => o[i] === x); });
      };
      const wc2 = h.mainWindow.hostView()!.webContents;
      wc2.focus();
      const press = async (keyCode: string, modifiers: ('alt')[] = []): Promise<void> => { wc2.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); wc2.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await sleep(150); };

      // UI-ro-autoscroll: twelve plugins and the design's seven (nineteen tiles): holding the pointer 20 px above the scroller's bottom scrolls it
      check('UI-ro-size', await sizeTo(1280, 800, 'g3') && await resetOrder([...boardIds, ...MANY.map(f => f.id)]));
      {
        const g = (await gripC('Intel'))!;
        const box = await q<{ x: number; bottom: number }>(`(() => { const r = document.querySelector('.main .tscroll').getBoundingClientRect(); return { x: r.left + r.width / 2, bottom: r.bottom }; })()`);
        await scrollTo(0);
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, box.x, box.bottom - 20);
        await sleep(700);
        const top = await q<number>(`document.querySelector('.main .tscroll').scrollTop`);
        check('UI-ro-autoscroll', top > 0 && (await dragging()).attr, `${top} ${JSON.stringify(await dragging())}`);
        const before = calls.n;
        await press('Escape');
        await mouse.up(h, box.x, box.bottom - 20);
        check('UI-ro-autoscroll-esc', JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false }) && calls.n === before);
        await scrollTo(0);
      }
      // the rest runs with the design's seven only: the other twelve are switched off (the hint counts the tiles that are on)
      for (const f of MANY) await h.host.registry.setEnabled(f.id, false);
      check('UI-ro-seven', await until(10_000, async () => (await q<number>(`document.querySelectorAll('.tile[data-id]:not(.dis)').length`)) === 7) && await resetOrder([...boardIds, ...MANY.map(f => f.id)]));

      check('UI-ro-no-native-drag', await q<boolean>(`document.querySelectorAll('.tile[draggable], [draggable="true"]').length === 0 && document.querySelectorAll('.tile').length > 0`));
      check('UI-ro-grips', await q<boolean>(`[...document.querySelectorAll('.tile[data-id]')].every(t => t.querySelector(':scope > .tgrip[title="Drag to reorder"]')) && !document.querySelector('.tile.add .tgrip')`));

      // UI-ro-grip-hover: hovering Fleets makes its grip opaque; Add plugin has none
      {
        const f = (await tileC('Fleets'))!, a = (await tileC('Abyss'))!;
        await mouse.move(h, f.x, f.y);
        const op = (n: string) => q<string>(`getComputedStyle(document.querySelector('.tile[data-id="${rid(n)}"] .tgrip')).opacity`);
        check('UI-ro-grip-hover', await until(3_000, async () => (await op('Fleets')) === '1') && (await op('Abyss')) === '0', `${await op('Fleets')} ${await op('Abyss')}`);
        await mouse.move(h, a.x, a.y);
        check('UI-ro-grip-hover-off', await until(3_000, async () => (await op('Fleets')) === '0'));
      }
      // UI-ro-body-click-opens: a real click on the body opens the plugin and starts no drag
      {
        const f = (await centerOf(h, `.tile[data-id="${rid('Fleets')}"] .pn`))!;
        await mouse.move(h, f.x, f.y); await mouse.down(h, f.x, f.y); await mouse.up(h, f.x, f.y);
        check('UI-ro-body-click-opens', await until(8_000, () => q<boolean>(`!!document.querySelector('.fh')`)) && (await dragging()).lifted === 0 && !(await dragging()).attr);
        await q(`document.querySelector('.fh .btn')?.click(); true`);
        await until(8_000, () => q<boolean>(`!document.querySelector('.fh') && !!document.querySelector('.main .tscroll')`));
      }

      // UI-ro-drag (with UI-cursor-drag): Abyss by its grip to the gap between Multi-client and JF Transport
      {
        const g = (await gripC('Abyss'))!, jf = await q<{ x: number; y: number }>(`(() => { const r = document.querySelector('.tile[data-id="${rid('JF Transport')}"]').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y);
        check('UI-ro-drag-not-yet', (await dragging()).lifted === 0); // pressed, not moved: no drag yet
        await mouse.glide(h, g.x, g.y, jf.x, jf.y);
        const d = await dragging();
        const jfMark = await q<boolean>(`!!document.querySelector('.tile[data-id="${rid('JF Transport')}"] > .dmark')`);
        check('UI-ro-drag', d.slot === 1 && d.lifted === 1 && d.attr && jfMark && await q<boolean>(`document.querySelector('.tile[data-id="${rid('Abyss')}"]').classList.contains('slot')`), JSON.stringify(d));
        check('UI-ro-drag-hint', (await hintTxt()) === 'Drop to place Abyss 4th of 7. Esc puts it back' && await q<boolean>(`document.querySelector('.main > .mo-page > .ph .hint').getAttribute('style') === 'color:var(--c-ice)'`), await hintTxt());
        check('UI-ro-drag-lifted', await q<boolean>(`(() => { const l = document.querySelector('.tile.lifted'); return !l.hasAttribute('data-id') && !!l.querySelector('.tgrip') && getComputedStyle(l).position === 'absolute' && l.style.width !== '' && getComputedStyle(l).pointerEvents === 'none' && l.inert === true; })()`));
        {
          const topOf = () => q<number>(`document.querySelector('.tile.lifted').getBoundingClientRect().top`);
          const t0 = await topOf();
          await q(`document.querySelector('.main .tscroll').scrollTop += 60; true`);
          await sleep(150);
          check('UI-ro-drag-wheel', Math.abs((await topOf()) - t0) <= 2, `${t0} ${await topOf()}`); // the lifted tile stays under the pointer when the grid scrolls
        }
        // UI-cursor-drag: the root, a tile, a button and the needs-consent Review button (the strongest design rule, desktop-host.css:~400) all show `grabbing`
        const cur = await q<Record<string, string>>(`(() => { const d = document, cur = e => getComputedStyle(e).cursor, box = d.createElement('div'); box.setAttribute('data-repo-only', 'true'); d.body.append(box);
          const mk = (cls, parent) => { const e = d.createElement('div'); e.className = cls; parent.append(e); return e; };
          const cons = mk('tile consent', box), btn = mk('btn sm g', mk('sbox', cons)); const out = { root: cur(d.documentElement), tile: cur(d.querySelector('.tile[data-id]')), grip: cur(d.querySelector('.tgrip')), 'consent Review': cur(btn), 'consent tile': cur(cons) };
          box.remove(); return out; })()`);
        check('UI-cursor-drag', Object.values(cur).every(v => v === 'grabbing'), JSON.stringify(cur));
        const before = calls.n;
        await mouse.up(h, jf.x, jf.y);
        const want = [rid('Intel'), rid('Fleets'), rid('Multi-client'), rid('Abyss'), rid('JF Transport'), rid('AI Chat'), rid('Fitting')];
        check('UI-ro-drag-drop', await until(8_000, async () => JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(want)) && calls.n === before + 1, JSON.stringify((await orderNow()).map(x => x.slice(-6))));
        check('UI-ro-drag-clean', JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false }) && (await hintTxt()) === 'Drag tiles to reorder' && await q<boolean>(`!document.querySelector('.fh')`)); // no click after the drop opens the plugin
        check('UI-ro-drag-rail', await until(8_000, async () => JSON.stringify((await railOrder()).slice(0, 7)) === JSON.stringify(want)));
        const wcr = h.mainWindow.hostView()!.webContents;
        const reloaded = new Promise<void>(r => wcr.once('did-finish-load', () => r()));
        wcr.reload();
        await reloaded;
        check('UI-ro-drag-reload', await until(15_000, async () => (await booted(h)) && JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(want)));
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
      }
      // UI-ro-swallow and the press checks: the click swallow after a drop ends one task after the release
      {
        const inSettings = () => q<boolean>(`(document.querySelector('.main')?.dataset.route ?? '').startsWith('settings')`);
        const backHome = async (): Promise<boolean> => { await q(`document.querySelector('.rail .ri.host[title="Home"]').click(); true`); return until(8_000, async () => !(await inSettings()) && (await q<boolean>(`!!document.querySelector('.main .tscroll')`))); };
        // A plain press and release on an unchanged grip opens nothing (no redraw in between, so the grip's own click guard is what holds)
        const g0 = (await gripC('Abyss'))!;
        await mouse.move(h, g0.x, g0.y); await mouse.down(h, g0.x, g0.y); await mouse.up(h, g0.x, g0.y);
        await sleep(300);
        check('UI-ro-press-plain-opens-nothing', await q<boolean>(`!document.querySelector('.fh')`) && JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false }));
        const dropAbyssFirst = async (): Promise<void> => {
          const g = (await gripC('Abyss'))!, i0 = await q<{ x: number; y: number }>(`(() => { const r = document.querySelector('.tile[data-id="${rid('Intel')}"]').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
          await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, i0.x, i0.y); await mouse.up(h, i0.x, i0.y);
          await until(8_000, async () => (await orderNow())[0] === rid('Abyss'));
        };
        // after a reordering drop (Chromium sends no click then) a click made later with no press before it is not eaten
        await dropAbyssFirst();
        await sleep(150);
        await q(`document.querySelector('.rail .ri.host[title="Settings"]').click(); true`);
        check('UI-ro-swallow-ends-click', await until(5_000, inSettings));
        await backHome();
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
        // ... and Enter on a button after such a drop is not eaten
        await dropAbyssFirst();
        await q(`document.querySelector('.rail .ri.host[title="Settings"]').focus(); true`);
        await press('Enter');
        check('UI-ro-swallow-ends-enter', await until(5_000, inSettings));
        await backHome();
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
        // the pointer of another device does not end this drag (the document pointerup safety net looks at the pointer id)
        {
          const g = (await gripC('Abyss'))!, f = (await tileC('Fleets'))!;
          await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, f.x, f.y);
          await q(`document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 77, bubbles: true })); true`);
          check('UI-ro-other-pointer-up', (await dragging()).lifted === 1, JSON.stringify(await dragging()));
          await press('Escape');
          await mouse.up(h, f.x, f.y);
          await sleep(300);
          await q(`document.querySelector('.fh') && document.querySelector('.fh .btn')?.click(); true`);
          await until(5_000, () => q<boolean>(`!document.querySelector('.fh')`));
        }
      }
      // UI-ro-esc: Esc mid-drag puts the tile back, no reorder
      {
        const g = (await gripC('Abyss'))!, f = (await tileC('Fleets'))!;
        const before = calls.n;
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, f.x - 60, f.y);
        const mid = await dragging();
        await press('Escape');
        await mouse.glide(h, f.x - 60, f.y, g.x, g.y);
        await sleep(800); // a release long after Esc, over the original tile, opens nothing
        await mouse.up(h, g.x, g.y);
        await sleep(300);
        check('UI-ro-esc-late-release', await q<boolean>(`!document.querySelector('.fh')`));
        await q(`document.querySelector('.rail .ri.host[title="Settings"]').click(); true`); // The swallow ended with that release
        check('UI-ro-esc-swallow-ends', await until(5_000, () => q<boolean>(`(document.querySelector('.main')?.dataset.route ?? '').startsWith('settings')`)));
        await q(`document.querySelector('.rail .ri.host[title="Home"]').click(); true`);
        await until(8_000, () => q<boolean>(`!(document.querySelector('.main')?.dataset.route ?? '').startsWith('settings') && !!document.querySelector('.main .tscroll')`));
        check('UI-ro-esc', mid.lifted === 1 && JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false }) && JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(boardIds) && calls.n === before && (await hintTxt()) === 'Drag tiles to reorder');
      }
      // UI-ro-add-last: a drop past the last tile (where Add plugin sits) puts the tile last, before Add plugin
      {
        const g = (await gripC('Intel'))!;
        const end = await q<{ x: number; y: number }>(`(() => { const t = [...document.querySelectorAll('.tile[data-id]')].pop().getBoundingClientRect(); return { x: t.right + 40, y: t.bottom + 30 }; })()`); // the last tile of the list (the twelve that are off follow the seven)
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, end.x, end.y);
        const hint = await hintTxt();
        await mouse.up(h, end.x, end.y);
        const want = [...boardIds.slice(1), ...MANY.map(f => f.id), rid('Intel')];
        check('UI-ro-add-last', await until(8_000, async () => JSON.stringify(await orderNow()) === JSON.stringify(want)) && hint === 'Drop to place Intel 7th of 7. Esc puts it back' && await q<boolean>(`document.querySelector('.tiles').lastElementChild.classList.contains('add')`), hint);
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
      }
      // UI-ro-add-last-below: the grid scrolled to its end, the second-to-last tile dropped under the last row at the last tile's left edge: last place (not before the last tile)
      {
        await scrollTo('end');
        const ids = await orderNow();
        const mover = ids[ids.length - 2];
        const g = (await centerOf(h, `.tile[data-id="${mover}"] .tgrip`))!;
        const end = await q<{ x: number; y: number }>(`(() => { const t = [...document.querySelectorAll('.tile[data-id]')].pop().getBoundingClientRect(), s = document.querySelector('.main .tscroll').getBoundingClientRect(); return { x: t.left + 10, y: Math.min(t.bottom + 8, s.bottom - 3) }; })()`);
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, end.x, end.y);
        await sleep(150);
        await mouse.up(h, end.x, end.y);
        const want = [...ids.slice(0, -2), ids[ids.length - 1], mover];
        check('UI-ro-add-last-below', await until(8_000, async () => JSON.stringify(await orderNow()) === JSON.stringify(want)), JSON.stringify((await orderNow()).slice(-3).map(x => x.slice(-6))));
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
        await scrollTo(0);
      }
      // UI-ro-press-rerender: a press on the grip that has not moved yet, then its tile is redrawn (a summary update): the press ends with it; a mouse drag and Alt + an arrow still work
      {
        const probe = `Press probe ${Date.now()}`;
        const g = (await gripC('Abyss'))!;
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y);
        h.host.contributions.setSummary(rid('Abyss'), { title: probe, lines: ['x'], severity: 'normal' });
        check('UI-ro-press-rerender-redrawn', await until(8_000, async () => (await q<string>(`document.querySelector('.tile[data-id="${rid('Abyss')}"] .tt')?.textContent ?? ''`)) === probe));
        await mouse.up(h, g.x, g.y);
        check('UI-ro-press-nothing-opens', await q<boolean>(`!document.querySelector('.fh')`) && JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false })); // a press without movement opens nothing
        const g2 = (await gripC('Abyss'))!, i0 = await q<{ x: number; y: number }>(`(() => { const r = document.querySelector('.tile[data-id="${rid('Intel')}"]').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
        await mouse.move(h, g2.x, g2.y); await mouse.down(h, g2.x, g2.y); await mouse.glide(h, g2.x, g2.y, i0.x, i0.y); await mouse.up(h, i0.x, i0.y);
        const want = [rid('Abyss'), rid('Intel'), rid('Fleets'), ...boardIds.slice(3)];
        check('UI-ro-press-rerender-drag', await until(8_000, async () => JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(want)), JSON.stringify((await orderNow()).slice(0, 4).map(x => x.slice(-6))));
        await q(`document.querySelector('.tile[data-id="${rid('Abyss')}"]').focus(); true`);
        await press('Right', ['alt']);
        check('UI-ro-press-rerender-key', await until(8_000, async () => (await orderNow())[1] === rid('Abyss')));
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
      }
      // UI-ro-lost-release: a move with no button down ends the drag (the release never arrived); a window blur ends it too
      {
        const g = (await gripC('Abyss'))!, f = (await tileC('Fleets'))!;
        const before = calls.n;
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, f.x, f.y);
        const live = (await dragging()).lifted === 1;
        await mouse.move(h, f.x + 5, f.y + 5); // no button
        check('UI-ro-buttonless-move-ends', live && JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false }) && calls.n === before);
        await mouse.up(h, f.x + 5, f.y + 5);
        await sleep(200);
        await q(`document.querySelector('.fh') && document.querySelector('.fh .btn')?.click(); true`);
        await until(5_000, () => q<boolean>(`!document.querySelector('.fh')`));
        const g3 = (await gripC('Abyss'))!;
        await mouse.move(h, g3.x, g3.y); await mouse.down(h, g3.x, g3.y); await mouse.glide(h, g3.x, g3.y, f.x, f.y);
        const live2 = (await dragging()).lifted === 1;
        await q(`window.dispatchEvent(new Event('blur')); true`);
        check('UI-ro-blur-cancels', live2 && JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false }) && calls.n === before);
        await mouse.up(h, f.x, f.y);
        await sleep(200);
        await q(`document.querySelector('.fh') && document.querySelector('.fh .btn')?.click(); true`);
        await until(5_000, () => q<boolean>(`!document.querySelector('.fh')`));
      }
      // UI-ro-refused: main refuses the order (a stale id after a plugin left, here a refusing store): the page and the rail return to main's order
      {
        const g = (await gripC('Abyss'))!, jf = await q<{ x: number; y: number }>(`(() => { const r = document.querySelector('.tile[data-id="${rid('JF Transport')}"]').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
        const before = calls.n;
        refuse.on = true;
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, jf.x, jf.y); await mouse.up(h, jf.x, jf.y);
        check('UI-ro-refused', await until(8_000, async () => calls.n === before + 1 && JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(boardIds) && JSON.stringify((await railOrder()).slice(0, 7)) === JSON.stringify(boardIds)), JSON.stringify((await orderNow()).slice(0, 7).map(x => x.slice(-6))));
        // a refused keyboard move says nothing of "moved to" and the focus stays on the tile
        {
          const tile = `.tile[data-id="${rid('Intel')}"]`;
          await q(`document.querySelector('${tile}').focus(); true`);
          const b2 = calls.n;
          await press('Right', ['alt']);
          const back = await until(8_000, async () => calls.n === b2 + 1 && JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(boardIds));
          await sleep(200);
          check('UI-ro-refused-key', back && await q<boolean>(`!document.querySelector('.main > .mo-page > .stl')?.textContent.includes('moved to') && document.activeElement === document.querySelector('${tile}')`), await q<string>(`(document.querySelector('.main > .mo-page > .stl')?.textContent ?? '') + '|' + document.activeElement?.className`));
        }
        refuse.on = false;
        await q(`document.activeElement?.blur(); true`);
      }
      // UI-ro-keyboard: Alt + Right moves the focused tile; at the end it does nothing and the line says so
      {
        const line = () => q<string>(`document.querySelector('.main > .mo-page > .stl')?.textContent ?? ''`);
        check('UI-ro-live-empty', await q<boolean>(`(() => { const l = document.querySelector('.main > .mo-page > .stl'); return !!l && l.getAttribute('role') === 'status' && l.textContent === '' && !l.querySelector('svg'); })()`)); // the region is there before the first message
        const keep = await q<unknown>(`(document.querySelector('.main > .mo-page > .stl').__keep = true)`);
        // the keyboard reaches the first tile with real Tab presses (from the last rail item before the grid)
        await q(`document.querySelector('.rail .ri.host[title="Settings"]').focus(); true`);
        for (let i = 0; i < 6 && !(await q<boolean>(`!!document.activeElement?.matches('.tile[data-id]')`)); i++) await press('Tab');
        check('UI-ro-keyboard-tab-in', await q<boolean>(`document.activeElement === document.querySelector('.tile[data-id="${rid('Intel')}"]')`), String(keep));
        check('UI-ro-keyboard-hint', await q<boolean>(`(() => { const h = document.querySelector('.main > .mo-page > .ph .hint'); return h.textContent === 'Move withAlt+ arrow keys' && h.querySelector('.kbd')?.textContent === 'Alt'; })()`), await hintTxt());
        const before = calls.n;
        await press('Right', ['alt']);
        const want = [rid('Fleets'), rid('Intel'), ...boardIds.slice(2)];
        check('UI-ro-keyboard-move', await until(8_000, async () => JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(want)) && calls.n === before + 1
          && await until(3_000, async () => (await line()) === 'Intel moved to 2 of 7. The rail follows the same order.') && await q<boolean>(`document.querySelector('.main > .mo-page > .stl').getAttribute('role') === 'status' && document.activeElement === document.querySelector('.tile[data-id="${rid('Intel')}"]')`), await line());
        check('UI-ro-keyboard-rail', await until(8_000, async () => JSON.stringify((await railOrder()).slice(0, 7)) === JSON.stringify(want)));
        check('UI-ro-live-same-node', await q<boolean>(`document.querySelector('.main > .mo-page > .stl').__keep === true`)); // the line was filled, not recreated
        for (let i = 0; i < 5 && !(await q<boolean>(`document.activeElement === document.querySelector('.tile[data-id="${rid('Abyss')}"]')`)); i++) await press('Tab'); // real Tab presses (through the tile's own quick action) to the next tile keep the line and the hint
        check('UI-ro-keyboard-tab-keeps', (await line()) === 'Intel moved to 2 of 7. The rail follows the same order.' && await q<boolean>(`document.activeElement === document.querySelector('.tile[data-id="${rid('Abyss')}"]') && document.querySelector('.main > .mo-page > .ph .hint').textContent === 'Move withAlt+ arrow keys'`), await line());
        const lastTile = await q<{ id: string; name: string }>(`(() => { const t = [...document.querySelectorAll('.tile[data-id]')].pop(); return { id: t.dataset.id, name: t.querySelector('.pn').textContent }; })()`); // the last plugin of the list
        await q(`document.querySelector('.tile[data-id="${lastTile.id}"]').focus(); true`);
        const calls2 = calls.n, whole = await orderNow();
        await press('Right', ['alt']);
        check('UI-ro-keyboard-end', (await line()) === `Intel moved to 2 of 7. The rail follows the same order. Add plugin stays last: Alt + Right on ${lastTile.name} does nothing.` && calls.n === calls2 && JSON.stringify(await orderNow()) === JSON.stringify(whole), await line());
        await q(`document.querySelector('.tile[data-id="${rid('Fitting')}"]').focus(); true`);
        await press('Left', ['alt']); // Fitting moves one earlier
        check('UI-ro-keyboard-left', await until(8_000, async () => (await orderNow())[5] === rid('Fitting')) && (await line()) === 'Fitting moved to 6 of 7. The rail follows the same order.', await line());
        await q(`document.activeElement.blur(); document.body.focus(); true`);
        check('UI-ro-keyboard-blur', await until(3_000, async () => (await hintTxt()) === 'Drag tiles to reorder' && (await line()) === '') && await q<boolean>(`document.querySelector('.main > .mo-page > .stl').__keep === true && !document.querySelector('.main > .mo-page > .stl svg')`)); // emptied, not removed
        // one list place whatever the neighbour's state: three switched-off tiles in a row, Alt + Right on the first swaps it with the second
        await resetOrder([MANY[0].id, MANY[1].id, MANY[2].id, ...boardIds, ...MANY.slice(3).map(f => f.id)]);
        await q(`document.querySelector('.tile[data-id="${MANY[0].id}"]').focus(); true`);
        await press('Right', ['alt']);
        check('UI-ro-keyboard-one-place', await until(8_000, async () => JSON.stringify((await orderNow()).slice(0, 3)) === JSON.stringify([MANY[1].id, MANY[0].id, MANY[2].id])), JSON.stringify((await orderNow()).slice(0, 4).map(x => x.slice(-6))));
        // an on tile with a switched-off neighbour behind it moves past it by one place too
        await resetOrder([rid('Intel'), MANY[0].id, ...boardIds.slice(1), ...MANY.slice(1).map(f => f.id)]);
        await q(`document.querySelector('.tile[data-id="${rid('Intel')}"]').focus(); true`);
        await press('Right', ['alt']);
        check('UI-ro-keyboard-next-off', await until(8_000, async () => JSON.stringify((await orderNow()).slice(0, 3)) === JSON.stringify([MANY[0].id, rid('Intel'), rid('Fleets')])), JSON.stringify((await orderNow()).slice(0, 3).map(x => x.slice(-6))));
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
      }
      // UI-ro-rerender-mid-drag: a tile summary update during a drag keeps the drag; it shows after the drop
      {
        await scrollTo(0); // the keyboard test's focus scrolled the grid
        const g = (await gripC('Intel'))!, f = (await tileC('Fleets'))!;
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, f.x + 40, f.y);
        const probe = `Reorder probe ${Date.now()}`; // the profile outlives a run: the text is new each time
        h.host.contributions.setSummary(rid('Abyss'), { title: probe, lines: ['x'], severity: 'normal' });
        const d0 = JSON.stringify(await dragging());
        await sleep(3_000);
        const during = await q<string>(`document.querySelector('.tile[data-id="${rid('Abyss')}"] .tt')?.textContent ?? ''`);
        const alive = await dragging();
        await mouse.up(h, f.x + 40, f.y);
        const want = [rid('Fleets'), rid('Intel'), ...boardIds.slice(2)];
        check('UI-ro-rerender-mid-drag', during !== probe && alive.lifted === 1 && alive.slot === 1 && await until(8_000, async () => (await q<string>(`document.querySelector('.tile[data-id="${rid('Abyss')}"] .tt')?.textContent ?? ''`)) === probe)
          && JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(want), `${d0} ${JSON.stringify(alive)} ${JSON.stringify((await orderNow()).slice(0, 3))}`);
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
      }
      // UI-ro-mode-change-cancels: crossing 1200 DIP mid-drag cancels the drag, no reorder
      {
        const g = (await gripC('Abyss'))!, f = (await tileC('Fleets'))!;
        const before = calls.n;
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, f.x, f.y);
        const live = (await dragging()).lifted === 1;
        const gone = await sizeTo(960, 600, 'narrow');
        await mouse.up(h, f.x, f.y);
        check('UI-ro-mode-change-cancels', live && gone && JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false }) && calls.n === before && JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(boardIds));
      }
      // UI-ro-narrow: two columns, the hint has no "of n"
      {
        await scrollTo(0);
        const g = (await gripC('Abyss'))!, f = await q<{ x: number; y: number }>(`(() => { const r = document.querySelector('.tile[data-id="${rid('Fleets')}"]').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, f.x, f.y);
        check('UI-ro-narrow', (await hintTxt()) === 'Drop to place Abyss 2nd. Esc puts it back' && (await dragging()).lifted === 1, await hintTxt());
        await press('Escape');
        await mouse.up(h, f.x, f.y);
        check('UI-ro-narrow-clean', JSON.stringify(await dragging()) === JSON.stringify({ slot: 0, lifted: 0, mark: 0, attr: false }) && await q<boolean>(`!document.querySelector('.main > .mo-page > .ph .hint')`));
      }
      // UI-ro-crashed-moves: a crashed tile drags like the others
      {
        check('UI-ro-crashed-size', await sizeTo(1280, 800, 'g3'));
        const abyss = rid('Abyss');
        const states: ViewState[] = [];
        h.host.onView(e => { if (e.pluginId === abyss) states.push(e.state); });
        for (let i = 1; i <= 4; i++) { await crashPlugin(h.host, abyss, states); if (i < 4) await until(15_000, () => states[states.length - 1] === 'ready' && h.host.isReady(abyss)); }
        check('UI-ro-crashed-tile', await until(8_000, () => q<boolean>(`!!document.querySelector('.tile[data-id="${abyss}"] .sbox.bad')`)));
        const g = (await gripC('Abyss'))!, i0 = await q<{ x: number; y: number }>(`(() => { const r = document.querySelector('.tile[data-id="${rid('Intel')}"]').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
        await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, i0.x, i0.y);
        const mid = await dragging();
        await mouse.up(h, i0.x, i0.y);
        const want = [abyss, ...boardIds.filter(x => x !== abyss)];
        check('UI-ro-crashed-moves', mid.lifted === 1 && mid.slot === 1 && await until(8_000, async () => JSON.stringify((await orderNow()).slice(0, 7)) === JSON.stringify(want)));
        await h.host.restart(abyss);
        await resetOrder([...boardIds, ...MANY.map(f => f.id)]);
      }
      prefs.setOrder = setOrder;
      for (const f of MANY) await h.host.registry.setEnabled(f.id, true);
      await until(10_000, async () => (await q<number>(`document.querySelectorAll('.tile[data-id]:not(.dis)').length`)) === BOARD.length + MANY.length);
    }

    // ---- UI-consent-tile: the needs-consent tile has .consent (no .stale); its body is default and opens nothing, its Review button is a pointer ----------------------------
    const consent = await q<{ cls: string; body: string; review: string; opened: string[]; stale: boolean }>(`window.evecyno.call('home.list', {}).then(list => import('./js/home.js').then(m => {
      const win = document.querySelector('.win'), main = win.querySelector('.main'), opened = [];
      const base = { version: '0.0.1', colorClass: 'c-jf', icon: 'truck', popped: false, permCount: 2 };
      m.renderHome(main, [...list, { ...base, id: 'x.review', name: 'Fleet Helper', state: 'needsConsent' }], win.dataset.mode ?? 'g3', { open: id => opened.push(id) });
      const t = document.querySelector('.tile[data-id="x.review"]');
      t.querySelector('.tt')?.click(); t.querySelector('.th')?.click(); t.click();
      const cur = e => getComputedStyle(e).cursor;
      const res = { cls: t.className, body: cur(t.querySelector('.th')), review: cur(t.querySelector('.sbox .btn')), opened, stale: t.classList.contains('stale') };
      return res;
    }))`);
    check('UI-consent-tile', consent.cls.split(' ').includes('consent') && !consent.stale && consent.body === 'default' && consent.review === 'pointer' && consent.opened.length === 0, J(consent));

    // ---- UI-entry-visible (home side): a verified list shows the Add plugin tile; the empty Home's button follows it; losing the list hides both ----------------------------
    const handlers = (h.server as unknown as { handlers: Map<string, (p: unknown, w: number, s: number, meta: { gesture: boolean }) => unknown> }).handlers;
    const attempts: { m: string; gesture: boolean; id: string }[] = [];
    for (const m of ['market.update']) {
      const fn = handlers.get(m);
      handlers.set(m, (p, w, s, meta) => { attempts.push({ m, gesture: meta.gesture, id: String((p as { id?: unknown })?.id) }); return fn ? fn(p, w, s, meta) : undefined; });
    }
    const draw = (items: string) => `window.evecyno.call('home.list', {}).then(list => Promise.all([import('./js/home.js'), import('./js/menus.js')]).then(([m, mm]) => {
      const win = document.querySelector('.win'), main = win.querySelector('.main');
      const base = { version: '1.0.0', colorClass: 'c-jf', icon: 'truck', popped: false, permCount: 2, muted: false, canNotify: false };
      window.__nav = [];
      m.renderHome(main, [...list.slice(0, 1), ...${items}.map(x => ({ ...base, ...x }))], win.dataset.mode ?? 'g3', { open: id => window.__nav.push('open:' + id), market: () => window.__nav.push('market'), uninstall: id => window.__nav.push('uninstall:' + id),
        menu: (it, x, y, opener) => { void mm.openTileMenu(it, x, y, opener, { settings() {}, permissions() {}, uninstall: id => window.__nav.push('uninstall:' + id) }); } });
      return true;
    }))`;
    setMarket(true);
    await q(draw('[]'));
    check('UI-entry-visible-add-tile', await until(5_000, () => q<boolean>(entryShown('.tscroll .tile.add'))));
    check('UI-entry-visible-top-rail', await q<boolean>(`${entryShown('.top .ib[title="Marketplace"]')} && ${entryShown('.rail .ri.host[title="Marketplace"]')}`));
    setMarket(false);
    check('UI-entry-hidden-again', await until(5_000, () => q<boolean>(`[${addTile}, document.querySelector('.top .ib[title="Marketplace"]'), document.querySelector('.rail .ri.host[title="Marketplace"]')].every(e => e.hidden)`)));

    // ---- UI-tile-update (H:11): an update on offer; Review where it asks for more; off with the reason while the host's gate is closed ----------------------------------
    // The page redraws Home from its own list when the market state changes: the made-up tiles are drawn again after each change.
    const UPD = `[{ id: 'x.upd', name: 'Market Watch', state: 'running', update: { version: '1.2.0', review: false } }, { id: 'x.rev', name: 'Fleet Helper', state: 'running', update: { version: '2.0.0', review: true } }]`;
    const setAndDraw = async (visible: boolean, gate: string, items: string): Promise<void> => { setMarket(visible, gate); await sleep(400); await q(draw(items)); };
    await setAndDraw(true, 'open', UPD);
    const tileOf = (id: string) => `document.querySelector('.tile[data-id="${id}"]')`;
    const upd = await q<{ lead: string; btn: string; cls: string; dis: boolean; rev: string; stale: boolean }>(`(() => { const t = ${tileOf('x.upd')}, b = t.querySelector('.sbox .btn'); return { lead: t.querySelector('.sbox').textContent.trim(), btn: b.textContent.trim(), cls: b.className, dis: b.classList.contains('dis'), rev: ${tileOf('x.rev')}.querySelector('.sbox .btn').textContent.trim(), stale: t.classList.contains('stale') }; })()`);
    check('UI-tile-update', upd.lead.startsWith('Update 1.2.0') && upd.btn === 'Update' && upd.rev === 'Review' && !upd.dis && !upd.stale, J(upd));
    const before = attempts.length;
    check('UI-tile-update-needs-click', attempts.length === before && await gq<boolean>(`(() => { ${tileOf('x.upd')}.querySelector('.sbox .btn').click(); return true; })()`) && await until(5_000, () => Promise.resolve(attempts.length === before + 1)) && attempts[before].m === 'market.update' && attempts[before].gesture && attempts[before].id === 'x.upd' && await q<boolean>(`window.__nav.length === 0`), J(attempts.slice(before)));
    // a held key's repeat starts nothing (as the Marketplace's buttons); one Enter press does (the positive control)
    const before1 = attempts.length;
    const keyUpd = (repeat: boolean) => gq<boolean>(`(() => { ${tileOf('x.upd')}.querySelector('.sbox .btn').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: ${repeat}, bubbles: true, cancelable: true })); return true; })()`);
    check('UI-tile-update-key-repeat', await keyUpd(true) && await keyUpd(true) && (await sleep(300), attempts.length === before1) && await keyUpd(false)
      && await until(5_000, () => Promise.resolve(attempts.length === before1 + 1 && attempts[before1].id === 'x.upd')), J(attempts.slice(before1)));
    await setAndDraw(true, 'stale', UPD);
    const off = await until(5_000, () => q<boolean>(`${tileOf('x.upd')}.querySelector('.sbox .btn').classList.contains('dis')`))
      && await q<boolean>(`(() => { const b = ${tileOf('x.upd')}.querySelector('.sbox .btn'); return b.getAttribute('aria-disabled') === 'true' && !b.classList.contains('g') && b.title === 'Updating is off: the plugin list is out of date'; })()`);
    const before2 = attempts.length;
    await gq(`${tileOf('x.upd')}.querySelector('.sbox .btn').click(); true`);
    await sleep(300);
    check('UI-tile-update-off', off && attempts.length === before2 && await q<boolean>(`window.__nav.length === 0`), J(attempts.slice(before2)));

    // ---- UI-tile-revoked: never enabled or healthy -----------------------------------------------------------------------------------------------
    await q(draw(`[{ id: 'x.revoked', name: 'Old Intel', state: 'revoked', tile: { badge: '3', severity: 'alert', title: 'Hostiles in range', lines: ['Jita'], asOf: '2026-10-01T10:00:00Z' }, update: { version: '1.0.1', review: false } }]`));
    const rv = await q<{ cls: string; bdg: boolean; sbox: string; btns: string; alert: boolean; opened: string[]; sev: string; up: boolean }>(`(() => { const t = ${tileOf('x.revoked')}; t.click(); t.querySelector('.th')?.click();
      return { cls: t.className, bdg: !!t.querySelector('.bdg'), sbox: t.querySelector('.sbox')?.textContent.trim() ?? '', btns: [...t.querySelectorAll('.btn')].filter(b => !b.hidden).map(b => b.textContent.trim()).join(), alert: /alert|attention/.test(t.className),
        opened: window.__nav.slice(), sev: t.querySelector('.sev')?.textContent.trim() ?? '', up: !!t.querySelector('.sbox.ice') }; })()`);
    // .consent (the default cursor, the summary dimmed); with a fix listed the label is "Revoked" and the room goes to Update to <version> (Remove follows the host's `removable`)
    check('UI-tile-revoked', rv.cls.split(' ').includes('stale') && rv.cls.split(' ').includes('consent') && !rv.bdg && !rv.alert && rv.sbox.startsWith('Revoked') && !rv.sbox.includes('by the marketplace') && rv.btns === 'Update to 1.0.1'
      && !rv.up && rv.opened.length === 0 && !rv.btns.includes('Pause') && !rv.btns.includes('Disable'), J(rv));
    // Copy only: a private source's revocation names the source in the status box (at most 15 characters: a longer name is cut to 14 and "…")
    // and, whole, in the empty body's placeholder; "its source" when the host has no name for it; the marketplace's keeps the design's words; the
    // fix form reads "Revoked" whoever revoked it.
    const byTile = (by: string | null, fix = false) => q<{ lead: string; tt: string }>(`import('./js/home.js').then(m => { const t = m.buildTile(Object.assign({ id: 'x.by', name: 'X', version: '1', colorClass: 'c-intel', icon: 'plugin', popped: false, permCount: 0, muted: false, canNotify: false, state: 'revoked' }, ${by === null ? '{}' : `{ revokedBy: ${J(by)} }`}, ${fix ? `{ update: { version: '1.0.1', review: false } }` : '{}'}), { open() {} });
      const s = t.querySelector('.sbox'); return { lead: [...s.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim(), tt: t.querySelector('.tt')?.textContent ?? '' }; })`);
    const by = { named: await byTile('Brask Logistics'), long: await byTile('Corvane Holdings'), none: await byTile(''), fix: await byTile('Brask Logistics', true), market: await byTile(null) };
    check('UI-tile-revoked-by-source', by.named.lead === 'Revoked by Brask Logistics' && by.named.tt === 'Revoked by Brask Logistics.'
      && by.long.lead === 'Revoked by Corvane Holdin…' && by.long.tt === 'Revoked by Corvane Holdings.' && by.none.lead === 'Revoked by its source' && by.none.tt === 'Revoked by its source.'
      && by.fix.lead === 'Revoked' && by.market.lead === 'Revoked by the marketplace' && by.market.tt === 'Revoked by marketplace.'
      && [by.named, by.long, by.none, by.market].every(b => b.lead.length <= 'Revoked by the marketplace'.length), J(by));
    {
      const fixTile = (id: string, v: string, review: boolean) => draw(`[{ id: ${J(id)}, name: 'Old Intel', state: 'revoked', update: { version: ${J(v)}, review: ${review} } }]`);
      const fx = () => q<{ lead: string; btns: string[]; dis: boolean[]; cursor: string; btnCursor: string }>(`(() => { const t = ${tileOf('x.fx')}; const bs = [...t.querySelectorAll('.sbox .btn')].filter(b => !b.hidden);
        return { lead: t.querySelector('.sbox').firstChild.nextSibling.textContent.trim(), btns: bs.map(b => b.textContent.trim()), dis: bs.map(b => b.classList.contains('dis')), cursor: getComputedStyle(t).cursor, btnCursor: getComputedStyle(bs[0]).cursor }; })()`);
      setMarket(true, 'open'); await sleep(400);
      await q(fixTile('x.fx', '1.2.1', false));
      const plain = await fx();
      check('UI-r5-tile-revoked-fix', plain.lead === 'Revoked' && J(plain.btns) === J(['Update to 1.2.1']) && !plain.dis[0] && plain.cursor === 'default' && plain.btnCursor === 'pointer', J(plain));
      await q(fixTile('x.fx', '1.3.0', true));
      check('UI-r5-tile-revoked-review', J((await fx()).btns) === J(['Review']), J(await fx()));
      // a press is the host's Update (a gesture, this plugin's id) and opens nothing
      await q(fixTile('x.fx', '1.2.1', false));
      const b4 = attempts.length;
      check('UI-r5-tile-revoked-click', await gq<boolean>(`(() => { ${tileOf('x.fx')}.querySelector('.sbox .btn').click(); return true; })()`) && await until(5_000, () => Promise.resolve(attempts.length === b4 + 1)) && attempts[b4].m === 'market.update'
        && attempts[b4].gesture && attempts[b4].id === 'x.fx' && await q<boolean>(`window.__nav.length === 0`), J(attempts.slice(b4)));
      // updating off: the button is drawn off like the offer's, with the reason as its title (and takes the pointer to show it), the click does nothing
      setMarket(true, 'stale'); await sleep(400); await q(fixTile('x.fx', '1.2.1', false));
      const offB = await q<{ dis: boolean; aria: string | null; title: string; pe: string; cur: string }>(`(() => { const b = ${tileOf('x.fx')}.querySelector('.sbox .btn'), cs = getComputedStyle(b); return { dis: b.classList.contains('dis'), aria: b.getAttribute('aria-disabled'), title: b.title, pe: cs.pointerEvents, cur: cs.cursor }; })()`);
      const b5 = attempts.length;
      await gq(`${tileOf('x.fx')}.querySelector('.sbox .btn').click(); true`);
      await sleep(300);
      check('UI-r5-tile-revoked-fix-off', offB.dis && offB.aria === 'true' && offB.title === 'Updating is off: the plugin list is out of date' && offB.pe === 'auto' && offB.cur === 'default' && attempts.length === b5, J(offB));
      setMarket(true, 'open'); await sleep(400);
    }
    // ---- UI-tile-staged: an update copy that is ready; "Update now" is the host's Update, off with the reason while the gate is closed -------------------------------
    {
      const setRows = (rows: unknown[]): void => h.server.emit('market.updates.changed', { index: { phase: 'idle', held: null }, auto: true, rows, upToDate: 0 } as never, 'main');
      const row = (id: string, phase: string) => ({ id, type: 'plugin', name: 'AI Chat', colorClass: 'c-ai', from: '1.2.0', to: '1.3.0', review: false, skipped: false, phase });
      const STG = `[{ id: 'x.stg', name: 'AI Chat', state: 'running', update: { version: '1.3.0', review: false } }, { id: 'x.avail', name: 'Fleet Helper', state: 'running', update: { version: '1.3.0', review: false } }, { id: 'x.stop', name: 'Old Intel', state: 'crashed', update: { version: '1.3.0', review: false } },
        { id: 'x.srev', name: 'Review Me', state: 'running', update: { version: '1.3.0', review: true } }, { id: 'x.sto', name: 'Newer Copy', state: 'running', update: { version: '1.3.0', review: false } }]`;
      // A staged copy that asks for more is still a Review (the host opens the prompt on Update); "ready" names the staged row's version
      setRows([row('x.stg', 'staged'), row('x.avail', 'available'), row('x.stop', 'staged'), { ...row('x.srev', 'staged'), review: true }, { ...row('x.sto', 'staged'), to: '1.4.0' }]);
      await setAndDraw(true, 'open', STG);
      const sbox = (id: string) => q<{ t: string; btn: string; icon: string | null; g: boolean; dis: boolean }>(`(() => { const s = ${tileOf(id)}.querySelector('.sbox.ice'); const b = s?.querySelector('.btn'); return s ? { t: s.textContent.trim(), btn: b.textContent.trim(), icon: s.querySelector('use')?.getAttribute('href') ?? null, g: b.classList.contains('g'), dis: b.classList.contains('dis') } : null; })()`);
      const stg = await sbox('x.stg'), avail = await sbox('x.avail');
      check('UI-r5-tile-staged', !!stg && stg.t === '1.3.0 readyUpdate now' && stg.btn === 'Update now' && stg.icon === '#i-clock' && stg.g && !stg.dis && !!avail && avail.btn === 'Update' && avail.t.startsWith('Update 1.3.0') && !(await q<boolean>(`!!${tileOf('x.stop')}.querySelector('.sbox.ice')`)), J([stg, avail]));
      const srev = await sbox('x.srev'), sto = await sbox('x.sto');
      check('UI-r5-tile-staged-review', !!srev && srev.t === 'Update 1.3.0Review' && srev.btn === 'Review' && srev.icon === '#i-down' && !srev.dis, J(srev));
      check('UI-r5-tile-staged-row-version', !!sto && sto.t === '1.4.0 readyUpdate now' && sto.btn === 'Update now', J(sto));
      const b6 = attempts.length;
      check('UI-r5-tile-staged-click', await gq<boolean>(`(() => { ${tileOf('x.stg')}.querySelector('.sbox .btn').click(); return true; })()`) && await until(5_000, () => Promise.resolve(attempts.length === b6 + 1)) && attempts[b6].m === 'market.update' && attempts[b6].gesture && attempts[b6].id === 'x.stg'
        && await q<boolean>(`window.__nav.length === 0`), J(attempts.slice(b6)));
      await setAndDraw(true, 'stale', STG);
      const stgOff = await q<{ dis: boolean; aria: string | null; title: string }>(`(() => { const b = ${tileOf('x.stg')}.querySelector('.sbox .btn'); return { dis: b.classList.contains('dis'), aria: b.getAttribute('aria-disabled'), title: b.title }; })()`);
      check('UI-r5-tile-staged-off', stgOff.dis && stgOff.aria === 'true' && stgOff.title === 'Updating is off: the plugin list is out of date', J(stgOff));
      setRows([]);
      await setAndDraw(true, 'open', STG);
      check('UI-r5-tile-staged-gone', (await q<string>(`${tileOf('x.stg')}.querySelector('.sbox.ice').textContent.trim()`)).startsWith('Update 1.3.0'));
      // the page follows the host's rows by itself: a real plugin's offer turns into "Update now" (and back) when the row says staged, with no redraw from here
      const base0 = await q<{ id: string }[]>(`window.evecyno.call('home.list', {})`);
      const first = base0[0].id;
      h.server.emit('home.changed', base0.map((i, n) => (n === 0 ? { ...i, update: { version: '1.3.0', review: false } } : i)) as never, 'main');
      const sboxOf = () => q<string>(`document.querySelector('.tile[data-id="${first}"] .sbox.ice')?.textContent.trim() ?? ''`);
      check('UI-r5-tile-live-offer', await until(5_000, async () => (await sboxOf()) === 'Update 1.3.0Update'), await sboxOf());
      setRows([row(first, 'staged')]);
      check('UI-r5-tile-live-staged', await until(5_000, async () => (await sboxOf()) === '1.3.0 readyUpdate now'), await sboxOf());
      setRows([]);
      check('UI-r5-tile-live-back', await until(5_000, async () => (await sboxOf()) === 'Update 1.3.0Update'), await sboxOf());
      h.server.emit('home.changed', base0 as never, 'main');
      await sleep(300);
    }
    // Remove follows the host's `removable` for a REGISTERED plugin: one the app cannot remove has none; the same id once the host says
    // it can be removed has it (the positive control; the host's answer is made up here)
    const realRows = (await q<{ id: string; removable: boolean }[]>(`window.evecyno.call('plugins.list', {})`));
    const homeIds = (await q<string[]>(`window.evecyno.call('home.list', {}).then(l => l.map(i => i.id))`));
    const fixed = realRows.find(r => !r.removable && r.id !== homeIds[0])?.id ?? '';
    // a new name per draw: renderHome keeps a tile whose item did not change, and with it the first answer about its Remove
    let drawn = 0;
    const revTile = (id: string) => draw(`[{ id: ${J(id)}, name: 'Old Intel ${++drawn}', state: 'revoked' }]`);
    // The made-up revoked tile, drawn again until it is still there once the host's answer is in (the page redraws Home from its own list when a
    // plugin's summary changes): null when it never stayed, else whether its Remove shows.
    const removeShown = async (id: string): Promise<boolean | null> => {
      for (let i = 0; i < 8; i++) {
        await q(revTile(id));
        const r = await q<boolean | null>(`(async () => { await new Promise(r => setTimeout(r, 400)); const t = ${tileOf(id)}; if (!t || !t.classList.contains('stale') || !t.textContent.includes('Revoked by the marketplace')) return null;
          return [...t.querySelectorAll('.btn')].some(b => !b.hidden && b.textContent.trim() === 'Remove'); })()`);
        if (r !== null) return r;
      }
      return null;
    };
    const noRemove = fixed !== '' && (await removeShown(fixed)) === false;
    const realList = handlers.get('plugins.list')!;
    handlers.set('plugins.list', (p, w, s, meta) => Promise.resolve(realList(p, w, s, meta)).then(rows => (rows as { id: string }[]).map(r => (r.id === fixed ? { ...r, removable: true } : r))));
    const withRemove = (await removeShown(fixed)) === true;
    handlers.set('plugins.list', realList);
    check('UI-tile-revoked-no-remove-bundled', noRemove && withRemove, J({ fixed, noRemove, withRemove }));
    // The tile's context menu offers no Disable, Enable, Pop out or Mute for a revoked plugin (a running tile's menu, the positive control, does).
    const menuOf = async (id: string): Promise<string> => {
      await q(`${tileOf(id)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 })); true`);
      await until(5_000, () => q<boolean>(`!!document.querySelector('.menu .mi')`));
      const items = await q<string>(`[...document.querySelectorAll('.menu .mi')].filter(i => !i.hidden).map(i => i.textContent.trim()).join('|')`);
      await q(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
      await until(3_000, () => q<boolean>(`!document.querySelector('.menu')`));
      return items;
    };
    await q(draw(`[{ id: 'x.run', name: 'Fleet Helper', state: 'running', canNotify: true }, { id: 'x.revoked', name: 'Old Intel', state: 'revoked', canNotify: true }]`));
    const runMenu = await menuOf('x.run'), revMenu = await menuOf('x.revoked');
    check('UI-tile-revoked-menu', /Disable/.test(runMenu) && /own window/.test(runMenu) && /Mute/.test(runMenu) && revMenu !== '' && !/Disable|Enable|own window|Mute/.test(revMenu), J({ runMenu, revMenu }));
    check('UI-tile-revoked-rail', await q<boolean>(`import('./js/rail.js').then(m => { const rail = document.querySelector('.rail'); const base = { version: '1.0.0', colorClass: 'c-jf', icon: 'truck', popped: false, permCount: 2, muted: false, canNotify: false }; m.renderRail(rail, [{ ...base, id: 'x.revoked', name: 'Old Intel', state: 'revoked' }], null, { open() {} }, 'home'); return !rail.querySelector('.ri[data-id="x.revoked"]'); })`));

    // ---- The tile of a plugin whose private source is gone: "Source removed" / "Source not known", Add the source again, Uninstall --------------------------
    const srcDraw = (items: string) => `window.evecyno.call('home.list', {}).then(list => import('./js/home.js').then(m => {
      const win = document.querySelector('.win'), main = win.querySelector('.main');
      const base = { version: '1.0.0', colorClass: 'c-jf', icon: 'truck', popped: false, permCount: 2, muted: false, canNotify: false };
      window.__nav = [];
      m.renderHome(main, [...list.slice(0, 1), ...${items}.map(x => ({ ...base, ...x }))], win.dataset.mode ?? 'g3', { open: id => window.__nav.push('open:' + id), uninstall: id => window.__nav.push('uninstall:' + id), again: a => window.__nav.push('again:' + a) });
      return true;
    }))`;
    // the made-up plugins answer the host's `removable` as a plugin installed from a source does
    const realPlugins = handlers.get('plugins.list')!;
    handlers.set('plugins.list', (p, w, s, meta) => Promise.resolve(realPlugins(p, w, s, meta)).then(rows => [...(rows as object[]), ...['x.gone', 'x.unk'].map(id => ({ id, removable: true }))]));
    const SUMMARY = { severity: 'normal', title: '2 contracts expire soon', lines: ['Jita IV to 1DQ1-A'], asOf: '2026-11-18T13:55:00Z' };
    await q(srcDraw(`[{ id: 'x.gone', name: 'JF Transport', state: 'stopped', tile: ${J(SUMMARY)}, source: { off: 'removed', address: 'plugins.brask.example/eve-cyno' } },
      { id: 'x.unk', name: 'Moon Planner', colorClass: 'c-intel', state: 'stopped', tile: ${J({ ...SUMMARY, title: 'Plan for 14 October' })}, source: { off: 'unknown', address: 'plugins.brask.example/eve-cyno' } },
      { id: 'x.priv', name: 'Fleet Helper', state: 'running', source: { id: 'abcdef0123456789', name: 'Brask Logistics' } }]`));
    const tl = (id: string) => `document.querySelector('.tile[data-id="${id}"]')`;
    const goneT = await q<{ cls: string; box: string; boxCls: string; btns: string[]; foot: string; badge: boolean }>(`(() => { const t = ${tl('x.gone')}, b = t.querySelector('.sbox'); return { cls: t.className, box: b.textContent.trim(), boxCls: b.className, btns: [...b.querySelectorAll('.btn')].map(x => x.textContent.trim() + (x.hidden ? '(hidden)' : '')), foot: t.querySelector('.tf').textContent.trim(), badge: !!t.querySelector('.bdg') }; })()`);
    check('UI-src-tile-removed', ['stale', 'consent', 'dis'].every(c => goneT.cls.split(' ').includes(c)) && goneT.boxCls === 'sbox warn' && goneT.box.startsWith('Source removed') && goneT.foot.startsWith('Last update') && !goneT.badge, J(goneT));
    check('UI-src-tile-removed-buttons', await until(5_000, async () => J(await q<string[]>(`[...${tl('x.gone')}.querySelectorAll('.sbox .btn')].filter(b => !b.hidden).map(b => b.textContent.trim())`)) === J(['Add the source again', 'Uninstall'])));
    const unkT = await q<{ box: string; foot: string; title: string }>(`(() => { const t = ${tl('x.unk')}; return { box: t.querySelector('.sbox').textContent.trim(), foot: t.querySelector('.tf .sev').textContent + '|' + t.querySelector('.tf .asof').textContent, title: t.querySelector('.tf .asof').title }; })()`);
    check('UI-src-tile-unknown', unkT.box.startsWith('Source not known') && unkT.foot === 'Source|plugins.brask.example/eve-cyno' && unkT.title === 'plugins.brask.example/eve-cyno', J(unkT));
    check('UI-src-tile-private-normal', await q<boolean>(`(() => { const t = ${tl('x.priv')}; return !!t && !t.classList.contains('dis') && !t.classList.contains('stale') && !t.querySelector('.sbox'); })()`));
    check('UI-src-tile-header-tags', await q<string>(`[...document.querySelectorAll('.ph .meta .tag.warn')].map(t => t.textContent.trim()).join('|')`) === '1 off: source removed|1 off: source not known');
    // the buttons ask for their page (Add the source again with the address, Uninstall with the plugin), the tile itself opens nothing
    await gq(`${tl('x.gone')}.click(); ${tl('x.gone')}.querySelector('.th').click(); true`);
    await gq(`[...${tl('x.gone')}.querySelectorAll('.sbox .btn')].find(b => b.textContent.trim() === 'Add the source again').click(); true`);
    await gq(`[...${tl('x.gone')}.querySelectorAll('.sbox .btn')].find(b => b.textContent.trim() === 'Uninstall').click(); true`);
    check('UI-src-tile-actions', J(await q<string[]>(`window.__nav`)) === J(['again:plugins.brask.example/eve-cyno', 'uninstall:x.gone']), J(await q<string[]>(`window.__nav`)));
    handlers.set('plugins.list', realPlugins);
    check('UI-src-tile-opens-nothing', !(await q<string[]>(`window.__nav`)).some(x => x.startsWith('open:')));
    {
      const shots = path.join(__dirname, '..', '..', 'tmp', 'ui-src-shots');
      fs.mkdirSync(shots, { recursive: true });
      await sleep(400);
      const img = await h.mainWindow.hostView()!.webContents.capturePage();
      const sz = img.getSize();
      fs.writeFileSync(path.join(shots, `s8-home-${sz.width}x${sz.height}.png`), img.toPNG());
    }
  } catch (e) { check('UI-home-run', false, String((e as Error)?.stack ?? e).slice(0, 400)); }
  await sleep(50);
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}
