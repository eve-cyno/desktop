// Settings > Notifications: where toasts show. The page clones the templates `nt-*` (board fragments of
// desktop-host-settings-notifications.html) and binds `toastpos.get` / `toastpos.changed`. Screen: Follow the game, By the EVE-Cyno window, A
// chosen monitor (a picker of the monitors by number, name, size and place, with the layout drawn below and Identify); with one monitor the
// choice collapses. Corner: the four corners and Test notification. The page keeps no setting of its own: every click is a
// `toastpos.set` and the page draws what the host says.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { press } from './common.js';
import { previewBoxes } from './monitors.gen.js';
import type { Corner, MonitorView, ToastPosView } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';

const SCREENS = ['game', 'main', 'monitor'] as const;
const CORNERS: readonly Corner[] = ['tl', 'tr', 'bl', 'br'];
const WORDS: Record<Corner, string> = { tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right' };
const TITLES: Record<Corner, string> = { tl: 'Top left', tr: 'Top right', bl: 'Bottom left', br: 'Bottom right' };
const IDENTIFY_MS = 3000;
// The select's inline looks, from the boards: picker open, monitor not connected. Closed and connected has none of its own.
const SEL_CLOSED = 'flex:1;height:30px';
const SEL_OPEN = 'flex:1;height:30px;border-color:var(--c-ice);color:var(--c-fg)';
const SEL_WARN = 'flex:1;height:30px;border-color:color-mix(in srgb, var(--c-warn) 55%, var(--c-line));color:var(--c-warn-text)';
const GAP_INSET = 2; // the boards leave 4 px between two monitor boxes: each box is drawn 2 px inside its share
const GONE = { w: 64, h: 30, top: 6, reserve: 40 }; // the box of the monitor that is gone sits above the layout
const REFUSED = 'The notification position could not be saved. Try again.'; // a choice the host refused (copy the boards do not draw: divergence.md)

const monLine = (m: MonitorView): string => `${m.n} · ${m.name} · ${m.width} x ${m.height} · ${m.where}`;

/** Replaces the text of `el` that sits beside its element children (an icon), keeping them. */
function setText(el: Element, s: string): void {
  for (const n of [...el.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
  el.append(document.createTextNode(s));
}

export function mountNotificationsPage(page: HTMLElement, ctx: PageContext): PageHandle {
  let gone = false;
  let view: ToastPosView | null = null;
  let menuOpen = false;
  let sent: string | null = null; // the "test sent" line, until a setting changes
  let refused: 'screen' | 'corner' | null = null; // the slab whose choice the host refused (its settings file could not be written), until the next choice
  let identify = false;
  let idTimer: ReturnType<typeof setTimeout> | undefined;
  let resize: ResizeObserver | undefined;

  const grid = $(tpl('nt-page'), '.g2c');
  page.append(grid);
  let label: HTMLElement | undefined; // the wide board's "Notification position" above the two slabs; the narrow board says it in their titles
  const title = (slab: Element | undefined, what: 'screen' | 'corner'): void => {
    const h = slab?.querySelector('h4');
    if (h) setText(h, ctx.narrow() ? `Notification position · ${what}` : $(tpl(`nt-${what}`), 'h4').textContent);
  };
  /** Puts the page into the arrangement of the width in use. */
  function fit(): void {
    label?.remove();
    label = ctx.narrow() ? undefined : $(tpl('nt-page'), '.lbl');
    if (label) grid.before(label);
    title(grid.children[0], 'screen');
    title(grid.children[1], 'corner');
  }
  fit();

  // A refusal other than a monitor that is gone (`not_found`, which only re-reads the view) keeps the choice as it was and says so under its slab.
  const set = (p: { screen?: 'game' | 'main' | 'monitor'; corner?: Corner; monitor?: number }): void => {
    sent = null;
    refused = null;
    menuOpen = false;
    const where = p.corner !== undefined ? 'corner' : 'screen';
    void call('toastpos.set', p).then(() => {}, e => { if ((e as { code?: string })?.code !== 'not_found') refused = where; }).then(refresh);
  };
  /** NT's warn line (the template of the not-connected line) with the refusal. */
  const refusedLine = (): HTMLElement => { const w = $(tpl('nt-missing'), '.stl'); setText(w, REFUSED); return w; };
  const refresh = (): Promise<void> => call('toastpos.get', {}).then(v => { if (!gone) { view = v; render(); } }).catch(() => {});

  /** Draws the layout into `.mons`: every box 2 px inside its share (the board's 4 px gap), the gone monitor's dashed box above the rest. */
  function layoutMons(mons: HTMLElement, v: ToastPosView): void {
    const boxes = [...mons.querySelectorAll<HTMLElement>(':scope > .mon')];
    const w = mons.clientWidth || 396, full = mons.clientHeight || 102;
    const lost = v.missing !== null;
    const rects = previewBoxes(v.monitors, w, lost ? full - GONE.reserve : full);
    rects.forEach((r, i) => {
      const b = boxes[i];
      if (!b) return;
      b.style.left = `${r.left + GAP_INSET}px`;
      b.style.top = `${r.top + GAP_INSET + (lost ? GONE.reserve : 0)}px`;
      b.style.width = `${Math.max(6, r.width - 2 * GAP_INSET)}px`;
      b.style.height = `${Math.max(6, r.height - 2 * GAP_INSET)}px`;
    });
    const ghost = mons.querySelector<HTMLElement>(':scope > .mon.gone');
    if (ghost && rects.length > 0) {
      const mid = (Math.min(...rects.map(r => r.left)) + Math.max(...rects.map(r => r.left + r.width))) / 2;
      ghost.style.left = `${Math.round(mid - GONE.w / 2)}px`;
      ghost.style.top = `${GONE.top}px`;
      ghost.style.width = `${GONE.w}px`;
      ghost.style.height = `${GONE.h}px`;
    }
  }

  function render(): void {
    const v = view;
    if (!v) return;
    let held = document.activeElement instanceof HTMLElement && page.contains(document.activeElement) ? document.activeElement.dataset.focus ?? null : null;
    if (held !== null && held !== 'monitor-sel' && held.startsWith('monitor-') && !menuOpen) held = 'monitor-sel'; // the picker closed under a focused item
    resize?.disconnect();
    resize = undefined;
    grid.replaceChildren(screenSlab(v), cornerSlab(v));
    if (held !== null) page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    const mons = grid.querySelector<HTMLElement>('.mons');
    if (mons && typeof ResizeObserver !== 'undefined') {
      resize = new ResizeObserver(() => { if (view) layoutMons(mons, view); });
      resize.observe(mons);
    }
  }

  function screenSlab(v: ToastPosView): HTMLElement {
    const slab = $(tpl('nt-screen'), '.slab');
    title(slab, 'screen');
    if (v.monitors.length <= 1) { // one monitor, nothing to choose (an unplugged chosen monitor reads this way too: the toast goes to the one that is left)
      slab.replaceChildren($(slab, 'h4'), $(tpl('nt-one'), '.hr'));
      return slab;
    }
    const opts = [...slab.querySelectorAll<HTMLElement>(':scope > .opt')];
    opts.forEach((o, i) => {
      const id = SCREENS[i], on = v.screen === id;
      o.classList.toggle('on', on);
      $(o, '.rad').classList.toggle('on', on);
      o.dataset.screen = id;
      o.dataset.focus = `screen-${id}`;
      o.setAttribute('aria-pressed', String(on));
      press(o, () => set({ screen: id }));
    });
    const note = slab.querySelector<HTMLElement>(':scope > .note');
    if (note && v.screen !== 'game') note.remove(); // the boards draw the note under "Follow the game" only
    if (v.screen === 'monitor') monitorOpt(opts[2], v);
    if (refused === 'screen') slab.append(refusedLine());
    return slab;
  }

  /** The chosen-monitor option with its picker, Identify and the layout. */
  function monitorOpt(opt: HTMLElement, v: ToastPosView): void {
    const body = opt.querySelector<HTMLElement>(':scope > div')!;
    body.style.cssText = 'flex:1;min-width:0';
    const row = $(tpl('nt-opt-monitor'), 'div');
    body.addEventListener('click', e => e.stopPropagation()); // the picker, the layout and the lines are inside the radio option: their clicks are not the option's (keys still bubble: Escape and Ctrl+K)
    const sel = $(row, '.sel');
    const menu = $(row, '.menu');
    const [mh] = [...menu.children];
    const tag = $(menu, '.mi .tag'), check = $(menu, '.mi.on svg');
    const lost = v.missing !== null;
    const chosen = v.monitors.find(m => m.n === v.chosen);
    // the gone monitor's own number only while no connected monitor has it (the others are numbered afresh on every change)
    const goneN = lost && v.missing!.n !== null && v.missing!.n > v.monitors.length ? v.missing!.n : null;
    setText(sel, lost ? `${goneN !== null ? `${goneN} · ` : ''}${v.missing!.name} · not connected` : chosen ? monLine(chosen) : 'Choose a monitor');
    sel.style.cssText = lost ? SEL_WARN : menuOpen ? SEL_OPEN : SEL_CLOSED;
    $(sel, 'svg').style.transform = menuOpen ? 'rotate(180deg)' : '';
    sel.dataset.focus = 'monitor-sel';
    sel.setAttribute('aria-haspopup', 'listbox');
    sel.setAttribute('aria-expanded', String(menuOpen));
    press(sel, () => { menuOpen = !menuOpen; render(); });
    const identifyBtn = $(row, '.btn');
    identifyBtn.dataset.focus = 'identify';
    press(identifyBtn, () => {
      identify = true;
      clearTimeout(idTimer);
      idTimer = setTimeout(() => { identify = false; if (!gone) render(); }, IDENTIFY_MS);
      render();
    });
    if (menuOpen) {
      menu.replaceChildren(mh, ...v.monitors.map(m => {
        const mi = document.createElement('div');
        mi.className = m.n === v.chosen ? 'mi on' : 'mi';
        mi.dataset.n = String(m.n);
        mi.dataset.focus = `monitor-${m.n}`;
        mi.append(document.createTextNode(monLine(m)));
        if (m.primary) mi.append(tag.cloneNode(true));
        if (m.n === v.chosen) {
          const c = check.cloneNode(true) as HTMLElement;
          if (m.primary) c.style.marginLeft = '0'; // the tag before it already takes the free space (a primary that is also chosen: the board never draws one)
          mi.append(c);
        }
        press(mi, () => set({ monitor: m.n }));
        return mi;
      }));
    } else menu.remove();
    body.append(row);
    // the layout: one box per monitor (the chosen one lit; the primary while the chosen one is gone), then the gone one dashed
    const mons = $(tpl('nt-monitors'), '.mons');
    const protoBox = $(mons, '.mon');
    mons.replaceChildren(...v.monitors.map(m => {
      const b = protoBox.cloneNode(false) as HTMLElement;
      b.className = 'mon';
      if (lost ? m.primary : m.n === v.chosen) b.classList.add('on');
      b.dataset.n = String(m.n);
      b.append(document.createTextNode(`${m.n} ${m.name}`));
      if (m.primary) { b.append(document.createElement('br'), document.createTextNode('primary')); }
      if (identify) b.classList.add('idf');
      return b;
    }));
    if (lost) {
      const g = protoBox.cloneNode(false) as HTMLElement;
      g.className = 'mon gone';
      g.append(document.createTextNode(`${goneN !== null ? `${goneN} ` : ''}${v.missing!.name}`));
      mons.append(g);
    }
    body.append(mons);
    if (lost) {
      const w = $(tpl('nt-missing'), '.stl');
      setText(w, `${v.missing!.name} is not connected. Notifications use the primary monitor until it is back.`);
      row.after(w);
    }
    if (identify) {
      const line = $(tpl('nt-idline'), '.stl');
      setText(line, 'Each number matches its screen in the layout above.');
      mons.after(line);
    }
    queueMicrotask(() => { if (!gone) layoutMons(mons, v); });
  }

  function cornerSlab(v: ToastPosView): HTMLElement {
    const slab = $(tpl('nt-corner'), '.slab');
    title(slab, 'corner');
    for (const c of CORNERS) {
      const b = $(slab, `.cn-${c}`);
      b.classList.toggle('on', v.corner === c);
      b.dataset.focus = `corner-${c}`;
      b.setAttribute('aria-pressed', String(v.corner === c));
      b.setAttribute('aria-label', TITLES[c]);
      press(b, () => set({ corner: c }));
    }
    const label = $(slab, '.cpk + div');
    $(label, 'b').textContent = TITLES[v.corner];
    const tag = label.querySelector<HTMLElement>('.tag');
    if (v.corner !== 'br') tag?.remove(); // "Default" marks the default corner only
    if (refused === 'corner') label.parentElement!.after(refusedLine());
    const sub = $(label, '.sub');
    sub.textContent = v.corner === 'br'
      ? 'Click a corner. New notifications stack away from it, inside the screen\'s work area.'
      : `New notifications stack ${v.corner.startsWith('t') ? 'downwards' : 'upwards'} from the ${WORDS[v.corner]}.`;
    const testBtn = $(slab, '.hr .btn');
    testBtn.dataset.focus = 'test';
    press(testBtn, () => {
      void call('toastpos.test', {}).then(r => { sent = `Sample shown on ${r.monitor}, ${WORDS[r.corner]}.`; }, () => { sent = null; }).then(() => { if (!gone) render(); });
    });
    if (sent !== null) {
      const line = $(tpl('nt-sent'), '.stl');
      setText(line, sent);
      $(slab, '.hr .note2').replaceWith(line);
    }
    return slab;
  }

  const off = on('toastpos.changed', v => { if (gone) return; view = v; render(); });
  const outside = (e: Event): void => {
    if (!menuOpen || !(e.target instanceof Node)) return;
    if (e.target instanceof Element && e.target.closest('.menu, .sel')) return;
    // close in place: the slabs are not redrawn under the pointer, so the click that follows lands on what the user pressed
    menuOpen = false;
    grid.querySelector('.menu')?.remove();
    const sel = grid.querySelector<HTMLElement>('.sel');
    if (sel) {
      if (!view?.missing) sel.style.cssText = SEL_CLOSED;
      sel.setAttribute('aria-expanded', 'false');
      const chevron = sel.querySelector<SVGElement>('svg');
      if (chevron) chevron.style.transform = '';
    }
  };
  const escape = (e: KeyboardEvent): void => { if (menuOpen && e.key === 'Escape') { e.preventDefault(); menuOpen = false; render(); } };
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', escape);
  void refresh();

  return {
    relayout: fit,
    destroy(): void {
      gone = true;
      off();
      clearTimeout(idTimer);
      resize?.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    },
  };
}
