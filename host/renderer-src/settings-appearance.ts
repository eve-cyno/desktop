// Settings > Appearance (board desktop-host-themes.html, the Appearance page and its states): the theme cards (Cyno, then the themes of every active
// package, grouped by package), the accent variants of the effective theme, the font role rows with their menu, Reset, the installed packages (Licence
// and details, Remove with a confirmation, the bundled offer, Add theme…) and the density slab (`hidden` until the density routing is ported). The page clones the templates
// `app-*`, `thm-*`, `acc*`, `font-*`, `pkg-*` and `dlg-remove-pkg` and binds `appearance.view` / `appearance.applied`. It keeps no theme state of its own:
// every click is a host call and the page draws what the host says. Everything a package supplies (names, authors, licence text, refusal reasons) goes
// in through textContent.
import { call, on } from './bridge.js';
import { $, setMore, tpl, leaveScrim } from './dom.js';
import { press, pressArmed, setLabel } from './common.js';
import { closeAllPopups, releaseLayer, withLayer } from './layer.js';
import { holdInert, trap } from './prompt.js';
import { dragThumb } from './scrolldrag.js';
import { clamp, present } from './menus.js';
import type { AddReply, AppearanceView, FontKey, HostCalls, ThemeCard, ThemePackageView } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';
import { TS_KEEPS, TS_LOCKED, TS_WHAT, paintTextSize, viewReader, wireTextSize } from './textsize-control.js';

type Role = 'display' | 'body' | 'mono';
const ROLES: readonly { role: Role; label: string }[] = [{ role: 'display', label: 'Display' }, { role: 'body', label: 'Body' }, { role: 'mono', label: 'Mono' }];
// The font choices of the board's menu (name, key, the family variable of tokens.css); the names are the host's FONT_NAMES.
const FONTS: readonly { key: FontKey; name: string; family: string }[] = [
  { key: 'space-grotesk', name: 'Space Grotesk', family: '--font-space-grotesk' },
  { key: 'figtree', name: 'Figtree', family: '--font-figtree' },
  { key: 'jetbrains-mono', name: 'JetBrains Mono', family: '--font-jetbrains-mono' },
  { key: 'system', name: 'System default', family: '--font-system' },
];
const FALLBACK = 'The theme you chose is not available (its package was removed, or it no longer passes the checks). Cyno is shown. Your choice is kept and comes back with the package.';
const NOT_ADDED = 'The theme file could not be added.';
const TOO_MANY = 'EVE-Cyno holds at most 16 theme packages. Remove one first.';
const NOT_SAVED = 'The change was not saved: another program holds appearance.json.';
const FAILED = 'The change could not be made.';
const NOT_REMOVED = 'The theme package could not be removed: a program may be using a file in its folder.';
const OK_TINT = 'color-mix(in srgb, var(--c-ok) 8%, transparent)'; // the board tints the added package's row

/** `reply`: a package was added, updated or found already installed; its line is built at draw time from the package the host now lists. */
type Result = { tone: 'ok' | 'bad' | 'warn'; tag: string; text?: string; reply?: { kind: 'added' | 'updated' | 'already'; id: string; name: string; n: number; left: number } };
// class-from-table: the board's tones of the result line
const TONES = ['ok', 'bad', 'warn'] as const;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const codeOf = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;
/** The line for a refused add: the host's message names the field (bad_params); a full list and a busy picker have copy of their own. */
function addError(e: unknown): Result {
  const code = codeOf(e);
  if (code === 'too_large') return { tone: 'bad', tag: 'Not added', text: TOO_MANY };
  if (code === 'busy') return { tone: 'warn', tag: 'Not added', text: 'A theme file is already being added.' };
  return { tone: 'bad', tag: 'Not added', text: msgOf(e) };
}
/** The line for a failed switch or remove: no raw host message. The host's own message names the cause (a locked or unsaved settings file, a package folder it could not remove); any other failure is told neutrally. */
function changeError(e: unknown, tag: string): Result {
  const msg = msgOrEmpty(e);
  const text = codeOf(e) !== 'unavailable' ? FAILED : msg.startsWith('appearance settings ') ? NOT_SAVED : msg.startsWith('could not remove the theme package') ? NOT_REMOVED : FAILED;
  return { tone: 'bad', tag, text };
}
const msgOrEmpty = (e: unknown): string => { const m = (e as { message?: unknown } | null)?.message; return typeof m === 'string' ? m : ''; };
const msgOf = (e: unknown): string => { const m = (e as { message?: unknown } | null)?.message; return typeof m === 'string' && m !== '' ? m : NOT_ADDED; };

type Dlg = { scrim?: HTMLElement };

export function mountAppearancePage(page: HTMLElement, _ctx: PageContext): PageHandle {
  const win = $(document, '.win');
  let gone = false;
  let view: AppearanceView | null = null;
  let nodes: Node[] = [];
  let result: Result | null = null;
  let adding = false;
  let dlg: Dlg | undefined; // the dialog this page opened or is opening
  let opener: HTMLElement | null = null;

  const refresh = viewReader(() => call('appearance.view', {}), v => { view = v; render(); }, () => gone);
  const set = (p: HostCalls['appearance.set']['params']): void => {
    result = null;
    void call('appearance.set', p).catch((e: unknown) => { result = changeError(e, 'Not changed'); }).then(() => { if (!gone) void refresh(); });
  };
  const live = (): boolean => view !== null && !view.readOnly;
  /** A control that does something: a button, or (locked profile) a disabled one. */
  function control(el: HTMLElement, label: string, key: string, fn: () => void): void {
    el.dataset.focus = key;
    el.setAttribute('aria-label', label);
    press(el, () => { if (live()) fn(); });
    if (!live()) { el.classList.add('dis'); el.setAttribute('aria-disabled', 'true'); } // as the unavailable overview draws it
  }

  // ---- the theme slab -------------------------------------------------------------------------------------------------------------------------------

  function card(c: ThemeCard, v: AppearanceView): HTMLElement {
    const el = $(tpl('thm-card'), '.thm');
    el.dataset.pick = c.key;
    const pv = $(el, '.thm-pv');
    pv.dataset.theme = c.key;
    // A nested preview names its accent (a scope without one draws the theme's base, Latte's low-contrast sky): the open theme shows the user's.
    if (c.defaultAccent !== null) pv.dataset.accent = c.key === v.theme ? v.accent ?? c.defaultAccent : c.defaultAccent;
    pv.append(...tpl('thm-pv').childNodes);
    const tn = $(el, '.tn');
    tn.childNodes[1].nodeValue = c.name; // the text node between the radio and the tag
    if (c.key !== 'cyno') $(tn, '.tag').remove();
    $(el, '.ts').textContent = `${c.scheme === 'light' ? 'Light' : 'Dark'} · ${c.radius} px corners`;
    const on_ = c.key === v.theme;
    el.classList.toggle('on', on_);
    $(el, '.rad').classList.toggle('on', on_);
    control(el, `${c.name} theme`, `card-${c.key}`, () => { if (c.key !== v.theme || v.fallback) set({ theme: c.key }); else { result = null; render(); } });
    el.setAttribute('aria-pressed', String(on_));
    return el;
  }

  function pkgRow(p: ThemePackageView): HTMLElement {
    const row = $(tpl('pkg-row'), '.hr');
    row.dataset.pkg = p.id;
    $(row, 'b').textContent = p.name;
    $(row, '.sub').textContent = `by ${p.author} · v${p.version} · ${plural(p.themes, 'theme', 'themes')}`;
    const lic = $(row, '.lk');
    lic.dataset.focus = `lic-${p.id}`;
    press(lic, () => { void openDetails(p, lic); });
    const rm = $(row, '.btn');
    control(rm, `Remove ${p.name}`, `rm-${p.id}`, () => { openRemove(p, rm); });
    return row;
  }

  function offerRow(o: AppearanceView['offers'][number]): HTMLElement {
    const row = $(tpl('pkg-offer'), '.hr');
    row.dataset.offer = o.id;
    $(row, 'b').textContent = o.name;
    $(row, '.sub').textContent = `Bundled · v${o.version} · ${plural(o.themes, 'theme', 'themes')}`;
    const add = $(row, '.btn');
    control(add, `Add ${o.name}`, `offer-${o.id}`, () => {
      result = null;
      void call('appearance.addBundled', { id: o.id }).then(r => { result = replyOf(r); }, e => { result = addError(e); })
        .then(() => { if (!gone) void refresh(); });
    });
    return row;
  }

  function replyOf(r: AddReply): Result | null {
    if (r.result === 'cancelled') return null;
    const reply = { kind: r.result, id: r.id ?? '', name: r.name ?? 'The package', n: r.themes ?? 0, left: r.refused?.length ?? 0 };
    return { tone: r.result === 'already' ? 'warn' : 'ok', tag: r.result === 'already' ? 'Already installed' : r.result === 'updated' ? 'Updated' : 'Added', reply };
  }

  /** The board's lines: "<name> v<version> by <author>: <n> themes added. Pick one above." and "<name> v<version> is already installed." */
  function replyText(rp: NonNullable<Result['reply']>, v: AppearanceView): string {
    const p = v.packages.find(x => x.id === rp.id);
    const head = p ? `${p.name} v${p.version}` : rp.name;
    const by = p ? `${head} by ${p.author}` : head;
    if (rp.kind === 'already') return `${head} is already installed.`;
    const tail = rp.left > 0 ? ` ${plural(rp.left, 'item was', 'items were')} left out: see Licence.` : '';
    return rp.kind === 'updated' ? `${by}: updated, ${plural(rp.n, 'theme', 'themes')}.${tail}` : `${by}: ${plural(rp.n, 'theme', 'themes')} added. Pick one above.${tail}`;
  }

  function addTheme(): void {
    if (adding) return;
    adding = true;
    result = null;
    void call('appearance.addFile', {}).then(r => { result = replyOf(r); }, e => {
      result = addError(e);
    }).then(() => { adding = false; if (!gone) void refresh(); });
  }

  function resultLine(r: Result): HTMLElement {
    const line = $(tpl('app-error'), '.hr');
    const tag = $(line, '.tag');
    for (const t of TONES) tag.classList.toggle(t, t === r.tone); // class-from-table
    tag.textContent = r.tag;
    $(line, '.gr').textContent = r.text ?? (r.reply ? replyText(r.reply, view!) : '');
    line.setAttribute('role', 'status');
    return line;
  }

  function themeSlab(v: AppearanceView): HTMLElement {
    const slab = $(tpl('app-page'), '.slab');
    const add = $(slab, '.hr .btn');
    control(add, 'Add theme', 'add', addTheme);
    const grid = $(slab, '.thm-grid');
    grid.append($(tpl('thm-gh'), '.thm-gh'));
    const byPkg = new Map<string, ThemeCard[]>();
    for (const c of v.themes) if (c.packageId !== null) byPkg.set(c.packageId, [...(byPkg.get(c.packageId) ?? []), c]);
    const groups = v.packages.filter(p => (byPkg.get(p.id)?.length ?? 0) > 0);
    const heads = groups.map((p, i) => {
      const gh = $(tpl('thm-gh-pkg'), '.thm-gh');
      gh.querySelector('b')!.textContent = p.name;
      if (i > 0) gh.style.gridColumn = '1 / -1'; // the board's header sits beside "Built in"; a later package starts its own row
      return gh;
    });
    if (heads[0]) grid.append(heads[0]);
    grid.append(card(v.themes[0], v));
    groups.forEach((p, i) => {
      if (i > 0) grid.append(heads[i]);
      for (const c of byPkg.get(p.id)!) grid.append(card(c, v));
    });
    for (const p of v.packages) {
      const row = pkgRow(p);
      if (result?.tone === 'ok' && result.reply?.id === p.id) row.style.background = OK_TINT;
      slab.append(row);
    }
    for (const o of v.offers) slab.append(offerRow(o));
    slab.append(result ? resultLine(result) : $(tpl('pkg-note'), '.hr'));
    return slab;
  }

  // ---- the motion slab ------------------------------------------------------------------------------------------------------------------------------

  /** The board's texts (desktop-motion.html line 875 `DESC`, line 750 the note); `PAR-mo-slab` pins them byte for byte. */
  const MO_DESC: Record<'full' | 'reduced' | 'off', string> = { full: 'Surfaces fade and move a few pixels. The Map eases to a system.', reduced: 'Changes fade in place. Nothing travels, nothing loops.', off: 'Every change is instant.' };
  const MO_NOTE = 'Reduced shows every change by colour and a short fade in place: nothing travels, nothing loops. Off makes every change instant. The Map has its own switch in Settings, Plugins, Map.';
  const MO_LABEL = { full: 'Full motion', reduced: 'Reduced motion', off: 'Motion off' } as const;

  function motionSlab(v: AppearanceView): HTMLElement {
    const slab = $(tpl('mo-slab'), '.slab');
    const { level, choice, systemReduce } = v.motion;
    for (const el of slab.querySelectorAll<HTMLElement>('.seg2 [data-mo-set]')) {
      const want = el.dataset.moSet as 'full' | 'reduced' | 'off';
      el.classList.toggle('on', want === level);
      control(el, MO_LABEL[want], `mo-${want}`, () => { if (want !== choice) set({ motion: want }); });
      el.setAttribute('aria-pressed', String(want === level));
    }
    const tag = $(slab, '[data-mo-src]');
    tag.textContent = choice === null ? 'System' : 'Yours';
    tag.classList.toggle('ice', choice !== null);
    const tail = choice === null ? (systemReduce ? ' Your system asks for reduced motion.' : ' Follows your system.')
      : level === 'full' && systemReduce ? ' Your system asks for reduced motion; your choice here wins in EVE-Cyno.' : '';
    $(slab, '[data-mo-desc]').textContent = MO_DESC[level] + tail;
    const follow = $(slab, '.btn[data-mo-set="system"]');
    follow.dataset.focus = 'mo-system';
    if (choice !== null) { follow.classList.remove('dis'); control(follow, 'Follow the system', 'mo-system', () => { set({ motion: null }); }); }
    else { follow.classList.add('dis'); follow.setAttribute('aria-disabled', 'true'); }
    const note = slab.querySelectorAll<HTMLElement>('.hr .gr.sub');
    note[note.length - 1].textContent = MO_NOTE;
    return slab;
  }

  // ---- the text size slab ---------------------------------------------------------------------------------------------------------------------------

  /** The slab is `textsize-control.ts` (shared with the wizard's Text size step); this page rebuilds it on every render and keeps its note. */
  function textSlab(v: AppearanceView): HTMLElement {
    const slab = $(tpl('ts-slab'), '.slab');
    wireTextSize(slab, () => view, pct => { set({ textSize: pct }); });
    const tail = paintTextSize(slab, v);
    $(slab, '[data-ts-note]').textContent = `${TS_WHAT} ${TS_KEEPS}${tail}`;
    return slab;
  }

  // ---- accents and fonts ----------------------------------------------------------------------------------------------------------------------

  function accentSlab(v: AppearanceView, c: ThemeCard): HTMLElement {
    const slab = $(tpl('acc-slab'), '.slab');
    $(slab, 'h4').textContent = `Accent · ${c.name} variants`;
    const grid = $(slab, '.acc-grid');
    const current = v.accent ?? c.defaultAccent;
    for (const a of c.accents) {
      const el = $(tpl('acc'), '.acc');
      el.dataset.accent = a.id;
      el.childNodes[1].nodeValue = a.name; // the text node after the swatch
      el.classList.toggle('on', a.id === current);
      el.classList.toggle('lc', a.low);
      control(el, `${a.name} accent`, `acc-${a.id}`, () => { set({ accent: a.id }); });
      el.setAttribute('aria-pressed', String(a.id === current));
      grid.append(el);
    }
    if (c.accents.some(a => a.low)) {
      const lc = $(tpl('acc-lc'), '.hr');
      lc.querySelector('.gr')!.textContent = `Dashed: under 3:1 as text on ${c.name}. Still selectable.`;
      slab.append(lc);
    }
    slab.append($(tpl('acc-foot'), '.hr'));
    return slab;
  }

  function fontMenu(role: Role, label: string, v: AppearanceView, c: ThemeCard, from: HTMLElement): void {
    const menu = $(tpl('font-menu'), '.menu');
    setLabel($(menu, '.mh'), `${label} font`);
    const current = v.resolvedFonts[role];
    for (const f of FONTS) {
      const mi = $(tpl('font-item'), '.mi');
      mi.dataset.act = f.key;
      const nm = $(mi, 'span');
      nm.textContent = f.name;
      nm.style.fontFamily = `var(${f.family})`;
      const [theme, check] = [$(mi, '.tag'), $(mi, 'svg')];
      theme.hidden = f.name !== c.suggests[role];
      check.toggleAttribute('hidden', f.name !== current); // an SVG element has no `hidden` property
      if (!theme.hidden) check.style.marginLeft = '8px'; // the tag already pushes right
      menu.append(mi);
    }
    void present(menu, from, m => {
      const b = from.getBoundingClientRect();
      m.style.right = '';
      m.style.left = `${b.left}px`;
      m.style.top = `${b.bottom + 4}px`;
      m.style.minWidth = `${b.width}px`;
      clamp(m);
    }, act => { set({ fonts: { [role]: act as FontKey } }); }).then(() => {
      // the board marks the current font (`.mi.on`); present() starts the keyboard highlight on the first item
      const cur = menu.querySelector('.mi svg:not([hidden])')?.parentElement;
      for (const mi of menu.querySelectorAll<HTMLElement>('.mi')) mi.classList.toggle('on', mi === cur);
    }).catch(() => {});
  }

  function fontSlab(v: AppearanceView, c: ThemeCard): HTMLElement {
    const slab = $(tpl('font-slab'), '.slab');
    for (const { role, label } of ROLES) {
      const row = $(tpl('font-row'), '.hr');
      row.dataset.role = role;
      $(row, '.lbl').textContent = label;
      const fv = $(row, '[data-fv]');
      fv.textContent = v.resolvedFonts[role];
      fv.style.fontFamily = `var(--f-${role})`;
      fv.style.fontSize = '12.5px';
      const own = v.fonts[role] !== null;
      const src = $(row, '[data-src]');
      src.textContent = own ? 'Yours' : 'Theme';
      src.classList.toggle('ice', own);
      if (own) row.title = `Theme suggests ${c.suggests[role]}`;
      const sel = $(row, '.sel');
      control(sel, `${label} font`, `font-${role}`, () => { fontMenu(role, label, v, c, sel); });
      slab.append(row);
    }
    const foot = $(tpl('font-foot'), '.hr');
    const any = ROLES.some(r => v.fonts[r.role] !== null);
    $(foot, '[data-fnote]').textContent = any
      ? `Theme suggests ${ROLES.filter(r => v.fonts[r.role] !== null).map(r => `${r.label}: ${c.suggests[r.role]}`).join(', ')}.`
      : 'All three follow the theme.';
    const reset = $(foot, '[data-reset]');
    reset.dataset.focus = 'reset';
    if (any) control(reset, "Reset to the theme's fonts", 'reset', () => { set({ fonts: { display: null, body: null, mono: null } }); });
    else { reset.classList.add('dis'); reset.setAttribute('aria-disabled', 'true'); }
    slab.append(foot);
    return slab;
  }

  // ---- dialogs (the Licence view, Remove) ------------------------------------------------------------------------------------------------------

  async function openDialog(build: () => HTMLElement, from: HTMLElement | null, first: (el: HTMLElement) => HTMLElement): Promise<void> {
    if (dlg) return;
    const mine: Dlg = {}; // claimed before any await: a second click while the layer is raised opens nothing
    dlg = mine;
    opener = from;
    closeAllPopups();
    try {
      await withLayer(() => {
        if (gone || dlg !== mine) throw new Error('page gone');
        const scrim = $(tpl('scrim-below'), '.scrim');
        mine.scrim = scrim;
        win.append(scrim);
        holdInert(win, true);
        const el = build();
        el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDialog(); } });
        scrim.replaceChildren(el);
        trap(el);
        first(el).focus({ preventScroll: true });
      });
    } catch { if (dlg === mine) { if (mine.scrim) closeDialog(); else { dlg = undefined; opener = null; } } }
  }

  function closeDialog(): void {
    const d = dlg;
    if (!d) return;
    dlg = undefined;
    if (!d.scrim) return; // claimed but never shown: the layer was not held
    leaveScrim(d.scrim);
    holdInert(win, false);
    releaseLayer();
    const back = opener?.isConnected ? opener : document.querySelector<HTMLElement>('[data-focus="add"], .snav .si.on, .stabs .on');
    back?.focus({ preventScroll: true });
    opener = null;
  }

  function openRemove(p: ThemePackageView, from: HTMLElement): void {
    void openDialog(() => {
      const el = $(tpl('dlg-remove-pkg'), '.dlg');
      $(el, 'h2').textContent = `Remove ${p.name}?`;
      const inUse = view !== null && view.themes.some(c => c.key === view!.theme && c.packageId === p.id);
      if (inUse) $(el, '.lead').textContent = 'It is the theme in use: EVE-Cyno goes back to Cyno. Its themes are no longer available.';
      const [cancel, go] = [...el.querySelectorAll<HTMLElement>('.dlg-f .btn')];
      press(cancel, closeDialog);
      pressArmed(go, () => {
        closeDialog();
        result = null;
        void call('appearance.remove', { id: p.id }).catch((e: unknown) => { result = changeError(e, 'Not removed'); }).then(() => { if (!gone) void refresh(); });
      });
      return el;
    }, from, el => el.querySelectorAll<HTMLElement>('.dlg-f .btn')[0]); // Cancel holds the keyboard on a question
  }

  /** The licence list scrolls by moving `.in` (the board's `.dlg-l` clips it), with `.end` at the bottom. */
  function scrollList(list: HTMLElement, inner: HTMLElement): void {
    const max = Math.max(0, inner.offsetHeight - list.clientHeight);
    const thumb = list.querySelector<HTMLElement>('.thumb');
    if (max <= 2) { list.classList.add('end'); setMore(list, false); thumb?.remove(); return; }
    let off = 0;
    list.tabIndex = 0;
    list.setAttribute('role', 'region');
    list.setAttribute('aria-label', 'Licence text');
    const to = (v: number): void => {
      off = Math.max(0, Math.min(max, Math.round(v)));
      const end = max - off <= 2;
      list.classList.toggle('end', end);
      setMore(list, !end);
      inner.style.top = end ? '' : `${-off}px`;
      if (thumb) {
        const h = Math.max(24, Math.round((list.clientHeight / (inner.offsetHeight || 1)) * list.clientHeight));
        thumb.style.height = `${h}px`;
        thumb.style.top = end ? '' : `${4 + Math.round((off / max) * (list.clientHeight - h - 8))}px`;
      }
    };
    list.addEventListener('wheel', e => { e.preventDefault(); to(off + e.deltaY); }, { passive: false });
    list.addEventListener('keydown', e => {
      const pageStep = Math.max(40, list.clientHeight - 24);
      const next = e.key === 'End' ? max : e.key === 'Home' ? 0 : e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey) ? off + pageStep
        : e.key === 'PageUp' || (e.key === ' ' && e.shiftKey) ? off - pageStep : e.key === 'ArrowDown' ? off + 40 : e.key === 'ArrowUp' ? off - 40 : null;
      if (next === null) return;
      e.preventDefault();
      to(next);
    });
    // The scrollbar drags: the list is not natively scrollable (`.in` moves), so its thumb needs its own pointer drag (as the permission review gate does).
    dragThumb(list, { thumb: () => thumb, max: () => max, off: () => off, to });
    to(0);
  }

  let fetching = false; // the licence is being read: a second click opens nothing
  async function openDetails(p: ThemePackageView, from: HTMLElement): Promise<void> {
    if (dlg || fetching) return;
    fetching = true;
    try { await showDetails(p, from); } finally { fetching = false; }
  }

  async function showDetails(p: ThemePackageView, from: HTMLElement): Promise<void> {
    let text: string | null = null;
    let spdx: string | null = p.license;
    try { const l = await call('appearance.license', { id: p.id }); text = l.text; spdx = l.spdx ?? spdx; } catch { /* the package may have been removed meanwhile: the dialog says there is no text */ }
    if (gone) return;
    await openDialog(() => {
      const el = $(tpl('pkg-details'), '.dlg');
      $(el, 'h2').textContent = p.name;
      $(el, '.lead').textContent = `LICENSE from the theme package · by ${p.author} · v${p.version}${spdx ? ` · ${spdx}` : ''}`;
      const list = $(el, '.dlg-l');
      const inner = $(list, '.in');
      // The refusals scroll with the licence text (a package can have dozens; the dialog body is a fixed-height, clipped column).
      for (const r of p.refused) {
        const row = $(tpl('pkg-refusal'), '.hr');
        $(row, '.gr').textContent = `${r.theme}${r.variant ? ` / ${r.variant}` : ''}: ${r.reason}`;
        inner.append(row);
      }
      const pre = $(tpl('pkg-lic'), 'pre');
      pre.textContent = text ?? 'This package has no LICENSE file.';
      inner.append(pre);
      press($(el, '.dlg-f .btn'), closeDialog);
      queueMicrotask(() => { if (dlg) scrollList(list, $(list, '.in')); });
      return el;
    }, from, el => el.querySelector<HTMLElement>('.dlg-f .btn')!);
  }

  // ---- the page -------------------------------------------------------------------------------------------------------------------------------------

  function render(): void {
    const v = view;
    if (!v || gone) return;
    const a = document.activeElement;
    const held = a instanceof HTMLElement && page.contains(a) ? a.dataset.focus ?? null : null;
    const next: Node[] = [];
    const note = (s: string, key: string): void => {
      const n = $(tpl('app-note'), '.note');
      n.dataset.note = key;
      $(n, 'span').textContent = s;
      next.push(n);
    };
    if (v.readOnly) note(TS_LOCKED, 'locked');
    if (v.fallback) note(FALLBACK, 'fallback');
    const eff = v.themes.find(c => c.key === v.theme) ?? v.themes[0];
    next.push(themeSlab(v));
    const lower = $(tpl('app-lower'), '.g2c');
    if (eff.accents.length > 0) lower.append(accentSlab(v, eff));
    lower.append(fontSlab(v, eff));
    next.push(lower);
    const density = $(tpl('density-slab'), '.slab');
    density.hidden = true; // the slab ships hidden; show it once the density routing is ported
    next.push(density);
    next.push(textSlab(v));
    next.push(motionSlab(v));
    for (const n of nodes) (n as ChildNode).remove();
    page.append(...next);
    nodes = next;
    if (held !== null) page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
  }

  const off = on('appearance.applied', () => { if (!gone) void refresh(); });
  // With a stored choice a change of the system setting moves no level, so the host emits nothing and the slab's system line would stay stale:
  // the page redraws on its own media change, after it has told the host (the same call theme.ts makes; it is idempotent).
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const onSystem = (): void => { void call('appearance.systemMotion', { reduce: mq!.matches }).catch(() => {}).then(() => { if (!gone) void refresh(); }); };
  mq?.addEventListener('change', onSystem);
  void refresh();

  return {
    destroy(): void {
      gone = true;
      off();
      mq?.removeEventListener('change', onSystem);
      closeDialog();
    },
  };
}
