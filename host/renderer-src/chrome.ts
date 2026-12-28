// The title bar: its buttons drive the window over window.control, and the pin button shows the window state.
import { call, on } from './bridge.js';
import { $, text } from './dom.js';
import type { WindowState } from '../shared/hostui';

const ACTIONS: Record<string, 'pin' | 'minimize' | 'maximize' | 'close' | 'back'> = {
  'Always on top': 'pin', 'Back to main window': 'back', 'Minimise': 'minimize', 'Maximise': 'maximize', 'Close': 'close',
};

// The title bar's request state: while a permission prompt shows in this window the bar is ice and says so. A pop-out's bar then names
// EVE-Cyno instead of the plugin, so a plugin's own name can never sit in the bar of its own consent. `real` is what the page last wanted
// to show (the plugin's name and context); it comes back when the request ends.
type Real = { name: string | undefined; ctx: string | undefined };
const real: Real = { name: undefined, ctx: undefined };
let requested: string | undefined;
let mark: HTMLElement | undefined;
let madeCtx = false;

// The request line keeps one line at any width: the host's words are never hidden by a plugin's name. "EVE-CYNO" never wraps; the request's
// words ("Permission request") and the separator never shrink, and the plugin's name is what gives way, ellipsized (`flex: 0 1 auto; min-width: 0`). Where the name would be
// cut the words take their short form ("Request", "Update"), and the line keeps room for one letter and the ellipsis; only where even that does not fit the
// bar do the words and the separator go together ("EVE-CYNO | NAME"), never the words alone. The line gives way before the window's buttons do. Inline glue (the stylesheet is the design's, verbatim); undone when the request ends. The text stays the host's one string
// (`requested`), split at its first " · " into three spans.
// `flex-shrink: 999`: the line gives way before the window's buttons (they keep their 42 px until the line is at its floor, then share what is left alike for any name)
const ONE_LINE: Record<string, string> = { display: 'flex', minWidth: '0', whiteSpace: 'nowrap', overflow: 'hidden', flexShrink: '999' };
const SHRINKS: Record<string, string> = { whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: '0', flex: '0 1 auto' };
const KEEPS: Record<string, string> = { whiteSpace: 'pre', flex: 'none' };
const NO_WRAP: Record<string, string> = { whiteSpace: 'nowrap', flex: 'none' };
/** The request's words in their short form, for a bar that has no room for the full ones. */
const SHORT: Record<string, string> = { 'Permission request': 'Request', 'Permission update': 'Update', 'Chat channels': 'Channels' };
const styled = (el: HTMLElement, st: Record<string, string>, on: boolean): void => {
  for (const [k, v] of Object.entries(st)) el.style.setProperty(k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`), on ? v : '');
};
type Line = { ctx: HTMLElement; head: HTMLElement | null; sep: HTMLElement | null; name: HTMLElement; words: string };
let line: Line | undefined;
function requestLine(ctx: HTMLElement, s: string): void {
  const at = s.indexOf(' \u00b7 ');
  const name = document.createElement('span');
  name.textContent = at < 0 ? s : s.slice(at + 3);
  styled(name, SHRINKS, true);
  if (at < 0) { ctx.replaceChildren(name); line = { ctx, head: null, sep: null, name, words: '' }; }
  else {
    const head = document.createElement('span'), sep = document.createElement('span');
    head.textContent = s.slice(0, at);
    sep.textContent = ' \u00b7 ';
    styled(head, KEEPS, true);
    styled(sep, KEEPS, true);
    ctx.replaceChildren(head, sep, name);
    line = { ctx, head, sep, name, words: s.slice(0, at) };
  }
  styled(ctx, ONE_LINE, true);
}

/** The width `el`'s text takes on one line, unshrunk (a hidden copy beside it, so it reads the bar's font). */
function natural(ctx: HTMLElement, el: HTMLElement | string): number {
  const k = typeof el === 'string' ? document.createElement('span') : el.cloneNode(true) as HTMLElement;
  if (typeof el === 'string') k.textContent = el;
  k.hidden = false;
  k.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;flex:none;max-width:none;min-width:0';
  ctx.append(k);
  const w = k.getBoundingClientRect().width;
  k.remove();
  return w;
}

/**
 * A bar that shows a request keeps a drag area of at least this wide: the pop-out is moved by its bar, and `.drag` is what is left once the
 * request line and the window's buttons have taken their room (inline `flex: 1 0 48px`). The order in which the bar gives way, for the narrowest windows: the plugin's name
 * (to one letter and the ellipsis, and the words to their short form), then the window's buttons, which share what is left while the bar's gaps tighten (10 px to 4 px,
 * inline `gap`, as soon as a button is under its 42 px), then the drag area's floor (given up only where the words would be hidden), and only then, if the buttons are
 * still pushed out, the words and the separator. The host's words never give way to the drag area or to the buttons' width.
 */
const DRAG_MIN = 48;
const TIGHT_GAP = '4px';
const BUTTON_W = 42;

/** Fits the request line to the bar, then the drag area and the gaps (see above). Runs on paint, resize and font load. */
function refit(): void {
  const tb = line?.ctx.parentElement, drag = tb?.querySelector<HTMLElement>('.drag');
  if (!tb || !drag) { fitLine(); return; }
  const fit = (tight: boolean, floor: boolean): boolean => {
    if (tight) tb.style.setProperty('gap', TIGHT_GAP); else tb.style.removeProperty('gap');
    if (floor) drag.style.setProperty('flex', `1 0 ${DRAG_MIN}px`); else drag.style.removeProperty('flex');
    return fitLine();
  };
  const squeezed = (): boolean => [...tb.querySelectorAll<HTMLElement>('.tb-b')].some(b => b.getBoundingClientRect().width < BUTTON_W - 0.5);
  // The gaps tighten as soon as a button is narrower than its 42 px, not only once one is pushed out (the buttons would otherwise shrink to their icons just before the gaps tighten)
  let hid = fit(false, true);
  if (hid || squeezed()) hid = fit(true, true);
  if (hid) fit(true, false);
}

/** Fits the request line to the bar: the full words, else their short form, else no words and no separator (see above). True when the words and the separator did not fit and were given up. */
function fitLine(): boolean {
  const l = line;
  if (!l?.head || !l.sep || !l.ctx.isConnected) return false;
  const { ctx, head, sep, name } = l;
  head.textContent = l.words; head.hidden = false; sep.hidden = false; ctx.style.minWidth = '0';
  if (ctx.getBoundingClientRect().width === 0) return false; // not laid out yet: the next resize fits it
  const nameNat = natural(ctx, name);
  if (name.getBoundingClientRect().width < nameNat - 0.5 && SHORT[l.words] !== undefined) head.textContent = SHORT[l.words];
  // The line's floor (its `min-width`): the words, the separator, and room for one letter with the ellipsis. The first letter is never ellipsized, so a name with less room
  // draws a cut letter and no ellipsis. The letter is the host's fixed reference "M", not the name's own first glyph: a wide glyph (U+FDFD) would widen the floor until it
  // pushed the buttons out and hid the host's words; it is clipped instead. Where the floor pushes the buttons out of the bar, the words and the separator go together.
  const cs = getComputedStyle(ctx);
  const box = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth); // border-box (tokens.css)
  const least = Math.min(nameNat, natural(ctx, 'M\u2026'));
  ctx.style.minWidth = `${Math.ceil(box + natural(ctx, head) + natural(ctx, sep) + least)}px`;
  const tb = ctx.parentElement, last = tb?.lastElementChild;
  if (tb && last && last.getBoundingClientRect().right > tb.getBoundingClientRect().right + 0.5) { head.hidden = true; sep.hidden = true; ctx.style.minWidth = `${Math.ceil(box + least)}px`; return true; }
  return false;
}

function paintTitle(win: HTMLElement): void {
  const tb = $(win, '.tb');
  const nm = tb.querySelector<HTMLElement>('.nm');
  const pd = tb.querySelector<HTMLElement>('.pd');
  const drag = tb.querySelector<HTMLElement>('.drag');
  let ctx = tb.querySelector<HTMLElement>('.ctx');
  if (requested !== undefined) {
    if (!ctx) { ctx = document.createElement('span'); ctx.className = 'ctx rq'; madeCtx = true; (nm ?? tb.firstElementChild)?.after(ctx); }
    ctx.classList.add('rq');
    ctx.hidden = false;
    requestLine(ctx, requested);
    if (nm && pd) { // a pop-out: the plugin's dot and name give way to the host mark
      pd.hidden = true;
      if (!mark) { mark = document.createElement('span'); mark.className = 'cyno-mark pulse'; pd.before(mark); }
      text(nm, 'EVE-CYNO');
      nm.classList.add('m');
      styled(nm, NO_WRAP, true);
    }
    drag?.style.setProperty('flex', `1 0 ${DRAG_MIN}px`); // the bar's drag area keeps its floor while a request shows
    refit();
  } else {
    line = undefined;
    drag?.style.removeProperty('flex');
    tb.style.removeProperty('gap');
    if (ctx) { ctx.classList.remove('rq'); styled(ctx, ONE_LINE, false); if (madeCtx) { ctx.remove(); madeCtx = false; } }
    if (nm) styled(nm, NO_WRAP, false);
    mark?.remove(); mark = undefined;
    if (pd) pd.hidden = false;
    if (nm && real.name !== undefined) { text(nm, real.name); if (pd) nm.classList.remove('m'); }
    const c2 = tb.querySelector<HTMLElement>('.ctx');
    if (c2 && real.ctx !== undefined) { c2.hidden = real.ctx === ''; text(c2, real.ctx); }
  }
  win.classList.toggle('wrq', requested !== undefined);
  tb.classList.toggle('rqs', requested !== undefined);
}

/** A pop-out page's title (plugin name, context): shown at once, or kept for later while a request owns the bar. */
export function setTitle(win: HTMLElement, name: string, ctx: string): void {
  real.name = name;
  real.ctx = ctx;
  if (requested === undefined) paintTitle(win);
}

// A window of the pin layer (KWin) is not moved by the window manager, so the host moves it while the pointer is down on the bar's
// drag area (glue.css turns the native drag region off for such a window). `dragging` is true between the pointer going down and up.
let dragging = false;
/** A host-driven title-bar drag runs: its Escape cancels the drag only, so a dialog that takes Escape (the ESI write confirmation) leaves it alone. */
export const hostDragging = (): boolean => dragging;
function endDrag(): void {
  if (!dragging) return;
  dragging = false;
  void call('window.drag', { phase: 'end' }).catch(() => {});
}

function wireHostDrag(win: HTMLElement): void {
  const area = win.querySelector<HTMLElement>('.tb .drag');
  if (!area) return;
  area.addEventListener('pointerdown', e => {
    if (e.button !== 0 || win.dataset.hostDrag !== '1') return;
    dragging = true;
    area.setPointerCapture(e.pointerId);
    void call('window.drag', { phase: 'start', x: e.screenX, y: e.screenY }).catch(() => { dragging = false; });
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) area.addEventListener(ev, endDrag);
  window.addEventListener('blur', endDrag);
  // Escape cancels the drag: the window goes back to where it started (a window manager's own move does the same).
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !dragging) return;
    dragging = false;
    void call('window.drag', { phase: 'cancel' }).catch(() => {});
  });
  // The native drag region maximises on a double click; the host-driven one does the same through the bar's Maximise button (main window only).
  area.addEventListener('dblclick', () => { if (win.dataset.hostDrag === '1') win.querySelector<HTMLElement>('.tb .tb-b[title="Maximise"]')?.click(); });
}

/** Applies a window state to the page: the pin button's `.on`, the width mode on the root (the layout tasks read it) and the request state of the bar. */
export function applyState(win: HTMLElement, s: WindowState): void {
  $(win, '.tb-b[title="Always on top"]').classList.toggle('on', s.pinned);
  win.dataset.mode = s.mode;
  if (s.hostDrag) win.dataset.hostDrag = '1';
  else { delete win.dataset.hostDrag; endDrag(); }
  if (s.request !== requested) { requested = s.request; paintTitle(win); }
  else if (requested !== undefined) paintTitle(win);
}

/** Wires the title bar, shows the first state and follows later ones. Resolves after the first state arrived. */
export async function initChrome(win: HTMLElement): Promise<void> {
  for (const b of win.querySelectorAll<HTMLElement>('.tb .tb-b')) {
    const action = ACTIONS[b.title];
    if (action) b.addEventListener('click', () => { void call('window.control', { action }); });
  }
  wireHostDrag(win);
  // The request line fits again when the bar's width changes (a resize) and once the fonts are in (the first fit may have measured a fallback font)
  const tb = win.querySelector<HTMLElement>('.tb');
  if (tb) new ResizeObserver(() => refit()).observe(tb);
  void document.fonts.ready.then(() => refit());
  document.fonts.addEventListener('loadingdone', () => refit());
  on('window.state', s => applyState(win, s));
  applyState(win, await call('window.state', {}));
}
