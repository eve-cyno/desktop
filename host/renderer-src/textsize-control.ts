// The text size control: one implementation for Settings > Appearance (the `ts-slab` template) and the first-run wizard's Text size step. Both pages hold the
// board's markup (desktop-text-size.html, desktop-onboarding-text-size.html) with repo-only hooks: `data-ts-set` on each of the five segments (the
// segment group is their parent), `data-ts-src` (the "Default" / "Yours" tag), `data-ts-desc` (the one-line description) and, on Settings only,
// `data-ts-reset`. `wireTextSize` binds the events once per element; `paintTextSize` draws a view onto the same nodes and may run any number of times
// (the wizard repaints in place on `appearance.applied`, so focus and the dialog's trap stay): it sets every class and attribute both ways, so a repaint
// after a display change un-greys a step as well as greying one. The pages keep their own note line and their own call to `appearance.view`/`appearance.set`.
import type { AppearanceView, TextSizePct } from '../shared/hostui';
import { press } from './common.js';

/** What the control needs of a view: the three fields the host's `appearance.view` carries for the text size. */
export type TextSizeView = Pick<AppearanceView, 'textSize' | 'textSizes' | 'readOnly'>;

/** The board's row descriptions (frames 1, 2 and 4, with their own wording for 90 and 150 %); `PAR-ts-slab` pins them. */
export const TS_DESC: Record<TextSizePct, string> = { 90: '10 % smaller than the default.', 100: 'The default size.', 110: '10 % larger than the default.', 125: '25 % larger than the default.', 150: '50 % larger than the default.' };
/** The first sentence of Settings' note; the wizard's note starts at `TS_KEEPS`. */
export const TS_WHAT = 'Makes text and controls in EVE-Cyno and its plugins larger or smaller.';
export const TS_KEEPS = 'Overlays, live thumbnails and notifications keep their size. Ctrl+= and Ctrl+- change it, Ctrl+0 resets it.';
/** A locked profile (another program holds appearance.json): Settings shows it as its own note, the wizard ends its line with it. */
export const TS_LOCKED = 'Appearance settings cannot be changed: another program holds appearance.json, so changes are not saved in this session.';
/** The wizard's note ends here (the Settings page has no such line). */
export const TS_POINTER = ' Change it any time in Settings > Appearance.';
/** Added at every step above 100 %: the window's minimum grows with the text (from 110 %). */
export const TS_GROWS = " The window's smallest size grows with the text.";
/** In place of the growth line when the selected step does not fit this display (a size kept from a larger screen): the window's minimum stops at the screen. */
export const TS_CAPPED = (pct: number): string => ` This display is too small for ${pct} %, so the window is capped at the screen size.`;
/** The other steps this display cannot hold, named once in one sentence ('125 % and 150 %'); after the capped line of the selected step it reads 'It is also too small for ...'. */
export const TS_TOO_SMALL = (pcts: number[], also: boolean): string => pcts.length === 0 ? '' : `${also ? ' It is also' : ' This display is'} too small for ${pcts.length === 1 ? `${pcts[0]} %` : `${pcts.slice(0, -1).map(p => `${p} %`).join(', ')} and ${pcts[pcts.length - 1]} %`}.`;

const SEGS = '[data-ts-set]';
const fitsIn = (v: TextSizeView, pct: number): boolean => v.textSizes.find(s => s.pct === pct)?.fits ?? true;
const segs = (root: ParentNode): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(SEGS)];

/**
 * Binds the five segments (and Reset, when the page has it) once: a click or Enter/Space picks, Left/Right/Home/End move focus along the group (a pick
 * is never made by an arrow; every segment stays a tab stop, a greyed one too, so its reason is reachable). A press reads the view through `getView` at
 * the time of the press, never one captured at draw time: a locked profile, the current step and a step the display cannot hold pick nothing. While the
 * view is unknown (`null`, a failed `appearance.view`) every segment is pickable, because the page cannot tell which step is current.
 */
export function wireTextSize(root: ParentNode, getView: () => TextSizeView | null, pick: (pct: TextSizePct) => void): void {
  const all = segs(root);
  const group = all[0]?.parentElement;
  if (group) { group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Text size'); }
  for (const el of all) {
    const want = Number(el.dataset.tsSet) as TextSizePct;
    el.dataset.focus = `ts-${want}`;
    press(el, (e?: MouseEvent) => {
      const v = getView();
      if (v !== null && (v.readOnly || want === v.textSize || !fitsIn(v, want))) return;
      // A pick zooms the page under the pointer (and Settings redraws the slab), so the second click of a double click lands on another segment. That click carries
      // click count 2 on whatever element it lands on: it picks nothing. Stateless on purpose (a rebuilt slab has no memory). A slow second click has count 1 and picks; keys have no count.
      if (e && e.detail >= 2) return;
      pick(want);
    });
    el.addEventListener('keydown', e => {
      if (e.target !== el || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const at = all.indexOf(el);
      const to = e.key === 'ArrowLeft' ? at - 1 : e.key === 'ArrowRight' ? at + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
      if (to === null) return;
      e.preventDefault();
      all[Math.max(0, Math.min(to, all.length - 1))].focus(); // the ends stop the move
    });
  }
  const reset = root.querySelector<HTMLElement>('[data-ts-reset]');
  if (reset) {
    reset.dataset.focus = 'ts-reset';
    reset.setAttribute('aria-label', 'Reset to 100 %');
    reset.addEventListener('click', () => resetPick(getView, pick));
    reset.addEventListener('keydown', e => {
      if (e.target !== reset || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      if (!e.repeat) resetPick(getView, pick);
    });
  }
}
function resetPick(getView: () => TextSizeView | null, pick: (pct: TextSizePct) => void): void {
  const v = getView();
  if (v !== null && !v.readOnly && v.textSize !== 100) pick(100);
}

/**
 * Draws `view` onto the nodes of `root`, idempotently: every call sets the selected segment (`on`, `aria-pressed`), the greyed ones (`dis`,
 * `aria-disabled`, the reason as `title`, the label that names the reason) and the tag, the description and Reset, and takes each back when it no
 * longer applies. A locked profile greys every segment and Reset. `null` (no view yet, or a failed one) selects nothing and greys nothing.
 * Returns the tail of the page's note: the growth line, or the capped line of a selected step the display cannot hold, then the other steps it cannot hold.
 */
export function paintTextSize(root: ParentNode, view: TextSizeView | null): string {
  const cur = view?.textSize ?? null;
  const tooSmall: number[] = [];
  for (const el of segs(root)) {
    const want = Number(el.dataset.tsSet);
    const sel = view !== null && want === cur;
    const noFit = view !== null && !sel && !fitsIn(view, want);
    const off = noFit || (view?.readOnly ?? false);
    if (noFit) tooSmall.push(want);
    el.classList.toggle('on', sel);
    el.setAttribute('aria-pressed', String(sel));
    el.classList.toggle('dis', off);
    if (off) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');
    if (noFit) el.setAttribute('title', `This display is too small for ${want} %.`); else el.removeAttribute('title');
    el.setAttribute('aria-label', noFit ? `${want} %, too large for this display` : `${want} %`);
  }
  const tag = root.querySelector<HTMLElement>('[data-ts-src]');
  if (tag) { tag.textContent = cur === null ? '' : cur === 100 ? 'Default' : 'Yours'; tag.classList.toggle('ice', cur !== null && cur !== 100); }
  const desc = root.querySelector<HTMLElement>('[data-ts-desc]');
  if (desc) desc.textContent = cur === null ? '' : TS_DESC[cur];
  const reset = root.querySelector<HTMLElement>('[data-ts-reset]');
  if (reset) {
    const off = cur === null || cur === 100 || view!.readOnly;
    reset.classList.toggle('dis', off);
    // At 100 % (or no view) Reset is no tab stop; a locked profile at another step keeps it focusable, greyed with aria-disabled (as before the shared control).
    const stop = cur !== null && cur !== 100;
    if (off) { reset.setAttribute('aria-disabled', 'true'); if (stop) { reset.tabIndex = 0; reset.setAttribute('role', 'button'); } else { reset.removeAttribute('tabindex'); reset.removeAttribute('role'); } }
    else { reset.removeAttribute('aria-disabled'); reset.tabIndex = 0; reset.setAttribute('role', 'button'); }
  }
  if (view === null || cur === null) return '';
  const capped = !fitsIn(view, cur);
  return (capped ? TS_CAPPED(cur) : cur > 100 ? TS_GROWS : '') + TS_TOO_SMALL(tooSmall, capped);
}

/**
 * The page's read of `appearance.view` with a sequence guard: only the newest read draws, so a slow answer that comes back after a newer one (a pick's
 * re-read, an `appearance.applied`) is dropped, and nothing draws once the page is gone. A failed read draws nothing and leaves the last view in place; `failed`, when given, is told (for the newest read only), so a page can draw its own "unknown".
 */
export function viewReader(read: () => Promise<AppearanceView>, draw: (v: AppearanceView) => void, gone: () => boolean, failed?: () => void): () => Promise<void> {
  let seq = 0;
  return () => {
    const mine = ++seq;
    return read().then(v => { if (!gone() && mine === seq) draw(v); }, () => { if (!gone() && mine === seq) failed?.(); }).catch(() => {});
  };
}
